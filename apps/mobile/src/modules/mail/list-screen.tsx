// 邮件 · 收件箱：顶部切换邮箱（自己的几个工作邮箱 / 各分店邮箱），文件夹页签，搜索，信件列表，底部「写邮件」。
// - 分店邮箱有两个以上时收成一个下拉：管理员看得到全部分店，一家一个按钮会占掉半屏。
// - 自己建的文件夹（Gmail 标签、公司邮箱的文件夹，个人和分店邮箱都有）收进搜索框右边的「分类文件夹」下拉：
//   可能有几十个，放进页签会挤掉系统文件夹。
// - 没有可用邮箱：有个人邮箱权限的引导「接入我的工作邮箱」；只有分店权限的提示联系总部。
// - 有个人邮箱权限的，切换条末尾一直有「添加邮箱」，可以接多个；选中自己的邮箱时地址旁边有「移除」。
// - 邮箱登录失败（密码被改）：个人邮箱就地重新输入密码；分店邮箱提示联系总部更新。
// - 回到本页（读完信、发完信）会重读列表和文件夹未读数，也可以下拉刷新。
import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, FlatList, Linking, Pressable, RefreshControl, ScrollView, StyleSheet, TextInput as NativeTextInput, View } from "react-native";
import { useFocusEffect, useRouter, type Href } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { Icon, Text } from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { OptionPickerSheet } from "@/components/ui/OptionPickerSheet";
import { ActionButton, DeviceAgentBanner, DeviceAgentHeader, DeviceAgentLoading, DeviceAgentMessage, UnderlineTabs, deviceAgentStyles } from "@/modules/device-agent/ui";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { connectPersonalMailbox, disconnectPersonalMailbox } from "./api";
import { isMailAddressUnsupported, isMailAuthFailed, resolveMailErrorMessage } from "./errors";
import { useMailAccess, useMailAccounts, useMailFolders, useMailList } from "./hooks";
import { describeMailAccount, describeMailFolder, displayMailSender, formatMailTime, GMAIL_APP_PASSWORD_URL, isGmailAddress, isGmailAppPassword, shortMailFolderName, splitMailAccounts, splitMailFolders } from "./logic";
import { buildMailComposeHref, buildMailReadHref, mailKeys } from "./routes";
import type { MailAccount, MailSummary } from "./types";

const DEFAULT_FOLDERS = [
  { key: "inbox", name: "inbox", total: 0, unread: 0 },
];

export function MailListScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { t, language } = useAppTranslation(["mail", "common"]);
  const access = useMailAccess();
  const accountsQuery = useMailAccounts(access.canView);
  const accounts = accountsQuery.data ?? [];
  const [selectedId, setSelectedId] = useState("");
  const [folder, setFolder] = useState("inbox");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [storePickerOpen, setStorePickerOpen] = useState(false);
  const [labelPickerOpen, setLabelPickerOpen] = useState(false);

  // 选中的邮箱：默认第一个（个人邮箱排在前面）；选中的邮箱被移除后回到第一个。
  const account: MailAccount | undefined = accounts.find((item) => item.id === selectedId) ?? accounts[0];
  const usable = account?.status === "active";
  const foldersQuery = useMailFolders(account?.id ?? "", usable);
  const listQuery = useMailList(account?.id ?? "", folder, search, usable);

  // 搜索框停手 0.5 秒再查，避免每敲一个字就连一次邮件服务器。
  useEffect(() => {
    const handle = setTimeout(() => setSearch(searchInput.trim()), 500);
    return () => clearTimeout(handle);
  }, [searchInput]);

  useFocusEffect(
    useCallback(() => {
      if (!access.canView || !account?.id) return;
      void queryClient.invalidateQueries({ queryKey: mailKeys.lists(account.id) }, { cancelRefetch: false });
      void queryClient.invalidateQueries({ queryKey: mailKeys.folders(account.id) }, { cancelRefetch: false });
    }, [access.canView, account?.id, queryClient]),
  );

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/(shell)/workbench");
  };
  const refresh = async () => {
    setRefreshing(true);
    try {
      await queryClient.invalidateQueries({ queryKey: mailKeys.all });
    } finally {
      setRefreshing(false);
    }
  };

  const selectAccount = (id: string) => {
    setSelectedId(id);
    setFolder("inbox");
    setAdding(false);
  };
  // 接入成功：先等邮箱列表读到新邮箱，再切过去，免得中间闪回第一个邮箱。
  const handleConnected = async (connected: MailAccount) => {
    await queryClient.invalidateQueries({ queryKey: mailKeys.accounts() });
    selectAccount(connected.id);
    void queryClient.invalidateQueries({ queryKey: mailKeys.lists(connected.id) });
    void queryClient.invalidateQueries({ queryKey: mailKeys.folders(connected.id) });
  };
  const confirmRemove = (target: MailAccount) => {
    Alert.alert(t("accounts.removeTitle"), t("accounts.removeMessage", { address: target.address }), [
      { text: t("common:actions.cancel"), style: "cancel" },
      {
        text: t("accounts.remove"),
        style: "destructive",
        onPress: async () => {
          setRemoving(true);
          try {
            await disconnectPersonalMailbox(target.id);
            await queryClient.invalidateQueries({ queryKey: mailKeys.accounts() });
            selectAccount("");
            // 移除后不在手机里留这个邮箱的信件缓存（各类键的第三段都是邮箱 id）。
            queryClient.removeQueries({ queryKey: mailKeys.all, predicate: (query) => query.queryKey[2] === target.id });
          } catch (error) {
            Alert.alert(t("accounts.removeFailed"), resolveMailErrorMessage(error, { t, language, fallbackKey: "mail:accounts.removeFailed" }));
          } finally {
            setRemoving(false);
          }
        },
      },
    ]);
  };

  const items = useMemo(() => {
    const seen = new Set<string>();
    const merged: MailSummary[] = [];
    for (const page of listQuery.data?.pages ?? []) {
      for (const item of page.items) {
        if (seen.has(item.uid)) continue;
        seen.add(item.uid);
        merged.push(item);
      }
    }
    return merged;
  }, [listQuery.data]);

  const header = <DeviceAgentHeader title={t("title")} onBack={goBack} onRefresh={() => void refresh()} refreshing={refreshing} />;

  if (!access.canView) {
    return (
      <SafeAreaView style={deviceAgentStyles.screen} edges={["top", "left", "right", "bottom"]}>
        {header}
        <DeviceAgentMessage text={t("states.noPermission")} />
      </SafeAreaView>
    );
  }
  if (accountsQuery.isPending) {
    return (
      <SafeAreaView style={deviceAgentStyles.screen} edges={["top", "left", "right", "bottom"]}>
        {header}
        <DeviceAgentLoading />
      </SafeAreaView>
    );
  }
  if (accountsQuery.isError) {
    return (
      <SafeAreaView style={deviceAgentStyles.screen} edges={["top", "left", "right", "bottom"]}>
        {header}
        <DeviceAgentMessage
          text={resolveMailErrorMessage(accountsQuery.error, { t, language })}
          actionLabel={t("actions.retry")}
          onAction={() => void accountsQuery.refetch()}
        />
      </SafeAreaView>
    );
  }
  if (accounts.length === 0) {
    return (
      <SafeAreaView style={deviceAgentStyles.screen} edges={["top", "left", "right", "bottom"]}>
        {header}
        {access.canUsePersonal ? (
          <ReconnectCard
            title={t("connect.title")}
            hint={t("connect.hint")}
            onConnected={handleConnected}
          />
        ) : (
          <DeviceAgentMessage text={t("states.noMailbox")} />
        )}
      </SafeAreaView>
    );
  }

  const { tabs: folders, custom: labels } = splitMailFolders(foldersQuery.data ?? DEFAULT_FOLDERS, language);
  // 正在看某个自建文件夹：页签都不选中，「分类文件夹」按钮变蓝并显示文件夹名。
  const currentLabel = labels.find((item) => item.key === folder);
  const folderTabs = folders.map((item) => ({
    value: item.key,
    label: describeMailFolder({ ...item, name: t(`folders.${item.key}`, { defaultValue: item.name }) }),
  }));

  const { buttons: buttonAccounts, menu: storeAccounts } = splitMailAccounts(accounts, language);
  // 正在看某家分店的邮箱时下拉上显示店名；在看自己的邮箱时显示「分店邮箱」。
  // 有下拉又有自己的邮箱时，「添加邮箱」只留加号：常见手机宽度下长店名也能排在一行，切换时下面的列表不会上下跳。
  const compactAdd = storeAccounts.length > 0 && buttonAccounts.length > 0;
  const currentStore = adding ? undefined : storeAccounts.find((item) => item.id === account?.id);

  return (
    <SafeAreaView style={deviceAgentStyles.screen} edges={["top", "left", "right", "bottom"]}>
      {header}
      {accounts.length > 1 || access.canUsePersonal ? (
        <View style={styles.accountBar}>
          {buttonAccounts.map((item) => {
            const active = !adding && item.id === account?.id;
            return (
              <Pressable
                key={item.id}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => selectAccount(item.id)}
                style={[styles.accountChip, active && styles.accountChipActive]}
              >
                <Text style={[styles.accountChipText, active && styles.accountChipTextActive]} numberOfLines={1} ellipsizeMode="middle">
                  {describeMailAccount(item, t("mine"), accounts)}
                </Text>
              </Pressable>
            );
          })}
          {storeAccounts.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={currentStore ? `${t("accounts.storeMailbox")} ${describeMailAccount(currentStore, t("mine"))}` : t("accounts.storeMailbox")}
              accessibilityState={{ selected: Boolean(currentStore), expanded: storePickerOpen }}
              onPress={() => setStorePickerOpen(true)}
              style={[styles.accountChip, styles.storeChip, currentStore && styles.accountChipActive]}
            >
              <Text style={[styles.accountChipText, styles.storeChipText, currentStore && styles.accountChipTextActive]} numberOfLines={1}>
                {currentStore ? describeMailAccount(currentStore, t("mine")) : t("accounts.storeMailbox")}
              </Text>
              <Icon source="chevron-down" size={16} color={currentStore ? HB_COLORS.white : HB_COLORS.textSecondary} />
            </Pressable>
          ) : null}
          {access.canUsePersonal ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("accounts.add")}
              accessibilityState={{ selected: adding }}
              onPress={() => setAdding(true)}
              style={[styles.accountChip, styles.addChip, adding && styles.accountChipActive]}
            >
              <Icon source="plus" size={16} color={adding ? HB_COLORS.white : HB_COLORS.action} />
              {compactAdd ? null : (
                <Text style={[styles.accountChipText, styles.addChipText, adding && styles.accountChipTextActive]} numberOfLines={1}>
                  {t("accounts.add")}
                </Text>
              )}
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {account && !adding ? (
        <View style={styles.addressRow}>
          <Text style={styles.addressLine} numberOfLines={1}>{account.address}</Text>
          {account.kind === "personal" ? (
            <Pressable accessibilityRole="button" disabled={removing} hitSlop={12} onPress={() => confirmRemove(account)}>
              <Text style={[styles.removeText, removing && styles.removeTextBusy]}>{t("accounts.remove")}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {adding ? (
        <ReconnectCard title={t("accounts.addTitle")} hint={t("connect.hint")} onConnected={handleConnected} onCancel={() => setAdding(false)} />
      ) : account && !usable ? (
        <AccountProblem key={account.id} account={account} onConnected={handleConnected} />
      ) : (
        <>
          <UnderlineTabs tabs={folderTabs} value={folder} onChange={setFolder} />
          <View style={styles.toolRow}>
            <View style={styles.searchRow}>
              <Icon source="magnify" size={18} color={HB_COLORS.textSecondary} />
              <NativeTextInput
                value={searchInput}
                onChangeText={setSearchInput}
                placeholder={t("search.placeholder")}
                placeholderTextColor={HB_COLORS.textSecondary}
                style={styles.searchInput}
                returnKeyType="search"
                autoCapitalize="none"
                autoCorrect={false}
              />
            </View>
            {labels.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={currentLabel ? `${t("folders.custom")} ${currentLabel.name}` : t("folders.custom")}
                accessibilityState={{ selected: Boolean(currentLabel), expanded: labelPickerOpen }}
                onPress={() => setLabelPickerOpen(true)}
                style={[styles.labelChip, currentLabel && styles.accountChipActive]}
              >
                <Icon source={currentLabel ? "folder" : "folder-outline"} size={16} color={currentLabel ? HB_COLORS.white : HB_COLORS.textSecondary} />
                <Text style={[styles.accountChipText, styles.storeChipText, currentLabel && styles.accountChipTextActive]} numberOfLines={1}>
                  {currentLabel ? shortMailFolderName(currentLabel.name) : t("folders.custom")}
                </Text>
                <Icon source="chevron-down" size={16} color={currentLabel ? HB_COLORS.white : HB_COLORS.textSecondary} />
              </Pressable>
            ) : null}
          </View>
          {listQuery.isPending ? (
            <DeviceAgentLoading />
          ) : listQuery.isError ? (
            <DeviceAgentMessage
              text={resolveMailErrorMessage(listQuery.error, { t, language })}
              actionLabel={t("actions.retry")}
              onAction={() => void listQuery.refetch()}
            />
          ) : (
            <FlatList
              data={items}
              keyExtractor={(item) => item.uid}
              contentContainerStyle={styles.listContent}
              refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
              onEndReachedThreshold={0.4}
              onEndReached={() => { if (listQuery.hasNextPage && !listQuery.isFetchingNextPage) void listQuery.fetchNextPage(); }}
              ListEmptyComponent={<Text style={styles.empty}>{search ? t("states.noResults") : t("states.emptyFolder")}</Text>}
              ListFooterComponent={listQuery.isFetchingNextPage ? <ActivityIndicator color={HB_COLORS.action} style={styles.footer} /> : undefined}
              renderItem={({ item }) => (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => router.push(buildMailReadHref(account!.id, item.folder || folder, item.uid) as Href)}
                  style={styles.row}
                >
                  <View style={[styles.dot, item.isRead && styles.dotRead]} />
                  <View style={styles.rowBody}>
                    <View style={styles.rowTop}>
                      <Text style={[styles.sender, !item.isRead && styles.unread]} numberOfLines={1}>
                        {displayMailSender(item.from, t("unknownSender"))}
                      </Text>
                      <Text style={styles.time}>{formatMailTime(item.dateUtc)}</Text>
                    </View>
                    <View style={styles.rowTop}>
                      <Text style={[styles.subject, !item.isRead && styles.unread]} numberOfLines={1}>
                        {item.subject || t("noSubject")}
                      </Text>
                      {item.hasAttachments ? <Icon source="paperclip" size={14} color={HB_COLORS.textSecondary} /> : null}
                    </View>
                    {item.preview ? <Text style={styles.preview} numberOfLines={1}>{item.preview}</Text> : null}
                  </View>
                </Pressable>
              )}
            />
          )}
          <View style={styles.bottomBar}>
            <ActionButton
              label={t("actions.compose")}
              icon="pencil-outline"
              variant="primary"
              onPress={() => router.push(buildMailComposeHref(account!.id, "new") as Href)}
            />
          </View>
        </>
      )}
      <OptionPickerSheet
        visible={storePickerOpen}
        title={t("accounts.storePickerTitle", { total: storeAccounts.length })}
        cancelLabel={t("common:actions.cancel")}
        options={storeAccounts.map((item) => ({ value: item.id, label: describeMailAccount(item, t("mine")) }))}
        selectedValue={currentStore?.id ?? null}
        onSelect={(id) => {
          setStorePickerOpen(false);
          selectAccount(id);
        }}
        onDismiss={() => setStorePickerOpen(false)}
      />
      <OptionPickerSheet
        visible={labelPickerOpen}
        title={t("folders.customTitle", { total: labels.length })}
        cancelLabel={t("common:actions.cancel")}
        // 未读数写明「未读」：文件夹名常带数字（Invoices 2026），只跟一个数字分不清。
        options={labels.map((item) => ({
          value: item.key,
          label: item.unread > 0 ? t("folders.customUnread", { name: item.name, count: item.unread }) : item.name,
          icon: "folder-outline",
        }))}
        selectedValue={currentLabel?.key ?? null}
        // 文件夹多的时候能搜；少的时候搜索框只占地方。
        searchable={labels.length > 8}
        searchPlaceholder={t("folders.customSearch")}
        onSelect={(key) => {
          setLabelPickerOpen(false);
          setFolder(key);
        }}
        onDismiss={() => setLabelPickerOpen(false)}
      />
    </SafeAreaView>
  );
}

/** 邮箱不能用的几种情况：停用 / 登录失败（个人邮箱可就地重新输入密码）。 */
function AccountProblem({ account, onConnected }: { account: MailAccount; onConnected: (account: MailAccount) => Promise<void> }) {
  const { t } = useAppTranslation("mail");
  if (account.status === "disabled") {
    return <DeviceAgentMessage text={t("states.disabled")} />;
  }
  if (account.kind === "personal") {
    return <ReconnectCard title={t("reconnect.title")} hint={t("reconnect.hint")} lockedAddress={account.address} onConnected={onConnected} />;
  }
  return (
    <View style={styles.problemBox}>
      <DeviceAgentBanner tone="danger" title={t("states.authFailedStore")} lines={[t("states.authFailedStoreHint")]} />
    </View>
  );
}

/**
 * 接入 / 重新输入个人邮箱密码：密码只由本人输入，保存前后端会先试登录。
 * 重新输入密码时地址锁住（lockedAddress）：改了地址就成了另外接一个，登录失败的那个还留着。
 */
function ReconnectCard({ title, hint, lockedAddress, onConnected, onCancel }: {
  title: string;
  hint: string;
  lockedAddress?: string;
  onConnected: (account: MailAccount) => Promise<void>;
  onCancel?: () => void;
}) {
  const { t, language } = useAppTranslation(["mail", "common"]);
  const [address, setAddress] = useState(lockedAddress ?? "");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isGmail = isGmailAddress(address);

  const submit = async () => {
    if (!address.trim() || !password) {
      setError(t("connect.required"));
      return;
    }
    if (isGmail && !isGmailAppPassword(password)) {
      setError(t("connect.gmailNotAppPassword"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const connected = await connectPersonalMailbox(address.trim(), password);
      setPassword("");
      await onConnected(connected);
    } catch (err) {
      if (isMailAuthFailed(err)) setError(t(isGmail ? "connect.gmailWrongPassword" : "connect.wrongPassword"));
      else if (isMailAddressUnsupported(err)) setError(t("connect.unsupported"));
      else setError(resolveMailErrorMessage(err, { t, language, fallbackKey: "mail:connect.failed" }));
    } finally {
      setBusy(false);
    }
  };

  return (
    // Gmail 的说明让卡片变高，小屏弹出键盘后要能滚到密码框和按钮。
    <ScrollView style={styles.connectScroll} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
      <View style={styles.connectCard}>
        <Text style={styles.connectTitle}>{title}</Text>
        <Text style={styles.connectHint}>{hint}</Text>
        <NativeTextInput
          value={address}
          onChangeText={setAddress}
          placeholder="name@hotbargain.com.au"
          placeholderTextColor={HB_COLORS.textSecondary}
          style={[styles.field, lockedAddress ? styles.fieldLocked : null]}
          editable={!lockedAddress}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="email-address"
          textContentType="emailAddress"
        />
        {isGmail ? (
          <View style={styles.gmailBox}>
            <Text style={styles.connectHint}>{t("connect.gmailHint")}</Text>
            <Pressable accessibilityRole="link" onPress={() => void Linking.openURL(GMAIL_APP_PASSWORD_URL)} hitSlop={8}>
              <Text style={styles.gmailLink}>{t("connect.gmailOpen")}</Text>
            </Pressable>
          </View>
        ) : null}
        <NativeTextInput
          value={password}
          onChangeText={setPassword}
          placeholder={t(isGmail ? "connect.gmailPassword" : "connect.password")}
          placeholderTextColor={HB_COLORS.textSecondary}
          style={styles.field}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          textContentType="password"
        />
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <ActionButton label={t("connect.submit")} variant="primary" loading={busy} onPress={() => void submit()} />
        {onCancel ? <ActionButton label={t("common:actions.cancel")} disabled={busy} onPress={onCancel} /> : null}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  accountBar: { flexDirection: "row", flexWrap: "wrap", gap: HB_SPACING.xs, paddingHorizontal: HB_SPACING.sm, paddingTop: HB_SPACING.sm },
  accountChip: { paddingHorizontal: HB_SPACING.sm, paddingVertical: 6, borderRadius: HB_RADIUS.surface, borderWidth: 1, borderColor: HB_COLORS.outlineMuted, backgroundColor: HB_COLORS.white, maxWidth: 160 },
  accountChipActive: { backgroundColor: HB_COLORS.action, borderColor: HB_COLORS.action },
  accountChipText: { fontSize: 13, color: HB_COLORS.textPrimary },
  accountChipTextActive: { color: HB_COLORS.white, fontWeight: "600" },
  storeChip: { flexDirection: "row", alignItems: "center", gap: 4, maxWidth: 220 },
  storeChipText: { flexShrink: 1 },
  addChip: { flexDirection: "row", alignItems: "center", gap: 4, borderStyle: "dashed", borderColor: HB_COLORS.action },
  addChipText: { color: HB_COLORS.action },
  addressRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: HB_SPACING.sm, paddingHorizontal: HB_SPACING.sm, paddingVertical: 6 },
  addressLine: { flexShrink: 1, fontSize: 12, color: HB_COLORS.textSecondary },
  removeText: { fontSize: 12, fontWeight: "600", color: HB_COLORS.danger },
  removeTextBusy: { opacity: 0.5 },
  toolRow: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs, marginHorizontal: HB_SPACING.sm, marginVertical: HB_SPACING.xs },
  searchRow: { flex: 1, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: HB_SPACING.sm, borderRadius: HB_RADIUS.surface, backgroundColor: HB_COLORS.white, borderWidth: 1, borderColor: HB_COLORS.outlineMuted },
  // 和搜索框一样高；选中长标签名时最多占四成宽，搜索框不会被挤没。
  labelChip: { flexDirection: "row", alignItems: "center", gap: 4, height: 40, maxWidth: "42%", paddingHorizontal: HB_SPACING.sm, borderRadius: HB_RADIUS.surface, borderWidth: 1, borderColor: HB_COLORS.outlineMuted, backgroundColor: HB_COLORS.white },
  searchInput: { flex: 1, height: 38, fontSize: 14, color: HB_COLORS.textPrimary },
  listContent: { paddingBottom: 96 },
  row: { flexDirection: "row", gap: HB_SPACING.xs, paddingHorizontal: HB_SPACING.sm, paddingVertical: HB_SPACING.sm, backgroundColor: HB_COLORS.white, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: HB_COLORS.outlineMuted },
  dot: { width: 8, height: 8, borderRadius: 4, marginTop: 6, backgroundColor: HB_COLORS.action },
  dotRead: { backgroundColor: "transparent" },
  rowBody: { flex: 1, gap: 2 },
  rowTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: HB_SPACING.xs },
  sender: { flex: 1, fontSize: 14, color: HB_COLORS.textPrimary },
  time: { fontSize: 12, color: HB_COLORS.textSecondary },
  subject: { flex: 1, fontSize: 13, color: HB_COLORS.textPrimary },
  unread: { fontWeight: "700" },
  preview: { fontSize: 12, color: HB_COLORS.textSecondary },
  empty: { textAlign: "center", color: HB_COLORS.textSecondary, paddingVertical: HB_SPACING.xl },
  footer: { paddingVertical: HB_SPACING.md },
  bottomBar: { position: "absolute", left: 0, right: 0, bottom: 0, padding: HB_SPACING.sm, backgroundColor: HB_COLORS.background, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: HB_COLORS.outlineMuted },
  problemBox: { padding: HB_SPACING.sm },
  connectScroll: { flex: 1 },
  connectCard: { margin: HB_SPACING.sm, padding: HB_SPACING.md, gap: HB_SPACING.sm, backgroundColor: HB_COLORS.white, borderRadius: HB_RADIUS.surface, borderWidth: 1, borderColor: HB_COLORS.outlineMuted },
  connectTitle: { fontSize: 16, fontWeight: "700", color: HB_COLORS.textPrimary },
  connectHint: { fontSize: 13, color: HB_COLORS.textSecondary },
  gmailBox: { gap: HB_SPACING.xs, padding: HB_SPACING.sm, borderRadius: HB_RADIUS.surface, backgroundColor: HB_COLORS.surfaceMuted },
  gmailLink: { fontSize: 14, fontWeight: "600", color: HB_COLORS.action },
  field: { height: 44, paddingHorizontal: HB_SPACING.sm, borderRadius: HB_RADIUS.surface, borderWidth: 1, borderColor: HB_COLORS.outlineMuted, fontSize: 15, color: HB_COLORS.textPrimary, backgroundColor: HB_COLORS.background },
  fieldLocked: { color: HB_COLORS.textSecondary },
  error: { color: HB_COLORS.danger, fontSize: 13 },
});
