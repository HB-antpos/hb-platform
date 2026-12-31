// 邮件 · 收件箱：顶部切换邮箱（自己的几个工作邮箱 / 各分店邮箱），文件夹页签，搜索，信件列表，底部「写邮件」。
// - 分店邮箱有两个以上时收成一个下拉：管理员看得到全部分店，一家一个按钮会占掉半屏。
// - 自己建的文件夹（Gmail 标签、公司邮箱的文件夹，个人和分店邮箱都有）收进搜索框右边的「分类文件夹」下拉：
//   可能有几十个，放进页签会挤掉系统文件夹。
// - 没有可用邮箱：有个人邮箱权限的引导「接入我的工作邮箱」；只有分店权限的提示联系总部。
// - 有个人邮箱权限的，切换条末尾一直有「添加邮箱」，可以接多个；选中自己的邮箱时地址旁边有「移除」。
// - 邮箱登录失败（密码被改）：个人邮箱就地重新输入密码；分店邮箱提示联系总部更新。
// - 回到本页（读完信、发完信）会重读列表和文件夹未读数，也可以下拉刷新。
// - 搜索框右边的「筛选」：未读 / 已读 / 星标 / 带附件，在邮件服务器上筛，翻页跟着筛选走；切文件夹时筛选保留。
// - 多选：长按一封信、或点标题栏的多选按钮进入；底部换成「标为已读」「标为未读」。
//   换邮箱、文件夹、筛选或搜索词都会退出多选：编号只在同一个文件夹里有效。
import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, BackHandler, FlatList, Linking, Pressable, RefreshControl, ScrollView, StyleSheet, TextInput as NativeTextInput, View } from "react-native";
import { useFocusEffect, useRouter, type Href } from "expo-router";
import { useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { Icon, IconButton, Text } from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { OptionPickerSheet } from "@/components/ui/OptionPickerSheet";
import { ActionButton, DeviceAgentBanner, DeviceAgentHeader, DeviceAgentLoading, DeviceAgentMessage, UnderlineTabs, deviceAgentStyles } from "@/modules/device-agent/ui";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { connectPersonalMailbox, disconnectPersonalMailbox, markMailMessagesRead } from "./api";
import { isMailAddressUnsupported, isMailAuthFailed, resolveMailErrorMessage } from "./errors";
import { useMailAccess, useMailAccounts, useMailFolders, useMailList } from "./hooks";
import {
  applyMailReadState,
  describeMailAccount,
  describeMailFolder,
  displayMailSender,
  formatMailTime,
  GMAIL_APP_PASSWORD_URL,
  isGmailAddress,
  isGmailAppPassword,
  MAIL_LIST_FILTERS,
  shortMailFolderName,
  splitMailAccounts,
  splitMailFolders,
  summarizeMailSelection,
  toggleMailSelection,
} from "./logic";
import { buildMailComposeHref, buildMailReadHref, mailKeys } from "./routes";
import type { MailAccount, MailListFilter, MailPage, MailSummary } from "./types";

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
  const [filter, setFilter] = useState<MailListFilter>("all");
  const [filterPickerOpen, setFilterPickerOpen] = useState(false);
  // null = 没在多选；集合里是选中的信的编号。
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);

  // 选中的邮箱：默认第一个（个人邮箱排在前面）；选中的邮箱被移除后回到第一个。
  const account: MailAccount | undefined = accounts.find((item) => item.id === selectedId) ?? accounts[0];
  const usable = account?.status === "active";
  const foldersQuery = useMailFolders(account?.id ?? "", usable);
  const listQuery = useMailList(account?.id ?? "", folder, search, filter, usable);
  const selecting = selected !== null;

  // 搜索框停手 0.5 秒再查，避免每敲一个字就连一次邮件服务器。
  useEffect(() => {
    const handle = setTimeout(() => setSearch(searchInput.trim()), 500);
    return () => clearTimeout(handle);
  }, [searchInput]);

  // 换了邮箱 / 文件夹 / 筛选 / 搜索词，选中的编号就对不上了，退出多选。
  useEffect(() => {
    setSelected(null);
  }, [account?.id, folder, filter, search]);

  // 安卓返回键在多选时先退出多选，不直接离开页面。
  useEffect(() => {
    if (!selecting) return undefined;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      setSelected(null);
      return true;
    });
    return () => subscription.remove();
  }, [selecting]);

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

  const selection = useMemo(() => summarizeMailSelection(items, selected ?? new Set()), [items, selected]);
  const allSelected = selection.count > 0 && selection.count === items.length;

  /**
   * 把选中的信标成已读 / 未读：已经是这个状态的不发。成功后先改手机上的缓存（列表立刻变化），
   * 再重读文件夹未读数；正在按已读 / 未读筛选时，再重读列表，让标完的信从列表里消失。
   */
  const markSelected = async (read: boolean) => {
    if (!account || !selected) return;
    const uids = items.filter((item) => selected.has(item.uid) && item.isRead !== read).map((item) => item.uid);
    if (uids.length === 0) {
      setSelected(null);
      return;
    }
    setBulkBusy(true);
    try {
      await markMailMessagesRead(account.id, folder, uids, read);
      const changed = new Set(uids);
      // 编号只在同一个文件夹里有效，只改这个文件夹的列表缓存（各种搜索词、筛选下的都改）。
      queryClient.setQueriesData<InfiniteData<MailPage>>(
        { queryKey: [...mailKeys.lists(account.id), folder] },
        (data) => (data ? { ...data, pages: applyMailReadState(data.pages, changed, read) } : data),
      );
      setSelected(null);
      void queryClient.invalidateQueries({ queryKey: mailKeys.folders(account.id) });
      if (filter === "unread" || filter === "read") {
        void queryClient.invalidateQueries({ queryKey: mailKeys.list(account.id, folder, search, filter) });
      }
    } catch (error) {
      Alert.alert(t("select.failed"), resolveMailErrorMessage(error, { t, language, fallbackKey: "mail:select.failed" }));
    } finally {
      setBulkBusy(false);
    }
  };

  const canSelect = usable && !adding && items.length > 0;
  const header = selecting ? (
    <DeviceAgentHeader
      title={t("select.title", { count: selection.count })}
      onBack={() => setSelected(null)}
      right={
        <Pressable
          accessibilityRole="button"
          hitSlop={8}
          onPress={() => setSelected(allSelected ? new Set() : new Set(items.map((item) => item.uid)))}
          style={styles.headerAction}
        >
          <Text style={styles.headerActionText}>{allSelected ? t("select.none") : t("select.all")}</Text>
        </Pressable>
      }
    />
  ) : (
    <DeviceAgentHeader
      title={t("title")}
      onBack={goBack}
      right={
        <View style={styles.headerIcons}>
          {canSelect ? (
            <IconButton icon="checkbox-multiple-marked-outline" size={22} accessibilityLabel={t("select.enter")} onPress={() => setSelected(new Set())} />
          ) : null}
          <IconButton icon="refresh" size={22} accessibilityLabel={t("common:actions.refresh")} disabled={refreshing} onPress={() => void refresh()} />
        </View>
      }
    />
  );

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
  const filtering = filter !== "all";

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
            {/* 没筛选时只是一个图标，不和搜索框抢地方；筛选着时变蓝并写出筛的是什么。 */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={filtering ? `${t("filter.title")} ${t(`filter.${filter}`)}` : t("filter.title")}
              accessibilityState={{ selected: filtering, expanded: filterPickerOpen }}
              onPress={() => setFilterPickerOpen(true)}
              style={[styles.filterChip, filtering && styles.accountChipActive]}
            >
              <Icon source="filter-variant" size={18} color={filtering ? HB_COLORS.white : HB_COLORS.textSecondary} />
              {filtering ? (
                <Text style={[styles.accountChipText, styles.accountChipTextActive]} numberOfLines={1}>{t(`filter.short.${filter}`)}</Text>
              ) : null}
            </Pressable>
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
              ListEmptyComponent={
                filtering ? (
                  <View style={styles.emptyBox}>
                    <Text style={styles.empty}>{t("states.noFiltered", { filter: t(`filter.${filter}`) })}</Text>
                    <Pressable accessibilityRole="button" hitSlop={8} onPress={() => setFilter("all")}>
                      <Text style={styles.clearFilter}>{t("filter.clear")}</Text>
                    </Pressable>
                  </View>
                ) : (
                  <Text style={styles.empty}>{search ? t("states.noResults") : t("states.emptyFolder")}</Text>
                )
              }
              ListFooterComponent={listQuery.isFetchingNextPage ? <ActivityIndicator color={HB_COLORS.action} style={styles.footer} /> : undefined}
              extraData={selected}
              renderItem={({ item }) => {
                const checked = selected?.has(item.uid) ?? false;
                return (
                <Pressable
                  accessibilityRole={selecting ? "checkbox" : "button"}
                  accessibilityState={selecting ? { checked } : undefined}
                  // 多选时点一下是勾选 / 取消；平时点开读信，长按进入多选并选中这一封。
                  onPress={() =>
                    selecting
                      ? setSelected((current) => toggleMailSelection(current ?? new Set(), item.uid))
                      : router.push(buildMailReadHref(account!.id, item.folder || folder, item.uid) as Href)
                  }
                  onLongPress={selecting ? undefined : () => setSelected(new Set([item.uid]))}
                  delayLongPress={350}
                  style={[styles.row, checked && styles.rowChecked]}
                >
                  {selecting ? (
                    <Icon
                      source={checked ? "checkbox-marked-circle" : "checkbox-blank-circle-outline"}
                      size={22}
                      color={checked ? HB_COLORS.action : HB_COLORS.outline}
                    />
                  ) : (
                    <View style={[styles.dot, item.isRead && styles.dotRead]} />
                  )}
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
                      {item.isFlagged ? <Icon source="star" size={14} color={HB_COLORS.warning} /> : null}
                      {item.hasAttachments ? <Icon source="paperclip" size={14} color={HB_COLORS.textSecondary} /> : null}
                    </View>
                    {item.preview ? <Text style={styles.preview} numberOfLines={1}>{item.preview}</Text> : null}
                  </View>
                </Pressable>
                );
              }}
            />
          )}
          {selecting ? (
            // 选中的全是已读时「标为已读」置灰，全是未读时「标为未读」置灰；没选时两个都灰。
            <View style={[styles.bottomBar, styles.bulkBar]}>
              <View style={styles.bulkButton}>
                <ActionButton
                  label={t("select.markRead")}
                  icon="email-open-outline"
                  variant="primary"
                  loading={bulkBusy}
                  disabled={selection.unread === 0}
                  onPress={() => void markSelected(true)}
                />
              </View>
              <View style={styles.bulkButton}>
                <ActionButton
                  label={t("select.markUnread")}
                  icon="email-mark-as-unread"
                  disabled={bulkBusy || selection.read === 0}
                  onPress={() => void markSelected(false)}
                />
              </View>
            </View>
          ) : (
            <View style={styles.bottomBar}>
              <ActionButton
                label={t("actions.compose")}
                icon="pencil-outline"
                variant="primary"
                onPress={() => router.push(buildMailComposeHref(account!.id, "new") as Href)}
              />
            </View>
          )}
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
      <OptionPickerSheet
        visible={filterPickerOpen}
        title={t("filter.title")}
        cancelLabel={t("common:actions.cancel")}
        options={MAIL_LIST_FILTERS.map((item) => ({ value: item.value, label: t(`filter.${item.value}`), icon: item.icon }))}
        selectedValue={filter}
        onSelect={(value) => {
          setFilterPickerOpen(false);
          setFilter(value as MailListFilter);
        }}
        onDismiss={() => setFilterPickerOpen(false)}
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
  // 没筛选时是 40×40 的方块图标；筛选着时加上两三个字的名称。
  filterChip: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4, height: 40, minWidth: 40, paddingHorizontal: HB_SPACING.xs, borderRadius: HB_RADIUS.surface, borderWidth: 1, borderColor: HB_COLORS.outlineMuted, backgroundColor: HB_COLORS.white },
  searchInput: { flex: 1, height: 38, fontSize: 14, color: HB_COLORS.textPrimary },
  headerIcons: { flexDirection: "row", alignItems: "center" },
  headerAction: { paddingHorizontal: HB_SPACING.sm, paddingVertical: HB_SPACING.xs },
  headerActionText: { fontSize: 15, fontWeight: "600", color: HB_COLORS.action },
  listContent: { paddingBottom: 96 },
  row: { flexDirection: "row", gap: HB_SPACING.xs, paddingHorizontal: HB_SPACING.sm, paddingVertical: HB_SPACING.sm, backgroundColor: HB_COLORS.white, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: HB_COLORS.outlineMuted },
  rowChecked: { backgroundColor: "#EEF4FF" },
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
  emptyBox: { alignItems: "center" },
  clearFilter: { fontSize: 14, fontWeight: "600", color: HB_COLORS.action },
  footer: { paddingVertical: HB_SPACING.md },
  bottomBar: { position: "absolute", left: 0, right: 0, bottom: 0, padding: HB_SPACING.sm, backgroundColor: HB_COLORS.background, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: HB_COLORS.outlineMuted },
  bulkBar: { flexDirection: "row", gap: HB_SPACING.xs },
  bulkButton: { flex: 1 },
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
