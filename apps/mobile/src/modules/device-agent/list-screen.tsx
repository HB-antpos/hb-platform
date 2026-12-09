// 设备管家 · 受管平板列表：最上面是「策略」入口（看和改在 policy-*.tsx），下面的计数可点（等于筛选，含「电池异常」）、门店筛选、按收银端 ID 或序列号搜索、平板卡片（含收银端、电池各一行）。
// 丢失的平板带红标签、排最前；重新联网还没人处理的整张卡片标红。「丢失」计数只在有丢失平板时出现，平时不占位置。
// 搜索参数 filter 可直接打开某个筛选（电池每日汇总推送带 filter=battery）。
// 有「设备管理」权限的账号在策略入口下面多一行「开通新平板」（生成开通码，见 enroll-screen.tsx）；吊销、改门店留在网页端（底部有提示）。
import { useEffect, useMemo, useState } from "react";
import { FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, TextInput as NativeTextInput, View } from "react-native";
import { useLocalSearchParams, useRouter, type Href } from "expo-router";
import { Icon, Text } from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { StatusTag } from "@/components/device-management/primitives";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { useDeviceAgentAccess, useDeviceAgentDevices, useMinuteClock } from "./hooks";
import {
  countDeviceAgentListFilters,
  filterDeviceAgentDevices,
  getDeviceAgentDeviceStatus,
  isDeviceAgentPolicyBehind,
  listDeviceAgentStoreCodes,
  parseDeviceAgentListFilter,
  type DeviceAgentListFilter,
} from "./logic";
import { getDeviceAgentLostCard } from "./lost-presentation";
import { DeviceAgentPolicyEntry } from "./policy-entry";
import { useDeviceAgentPolicy } from "./policy-hooks";
import {
  formatDeviceAgentDate,
  formatDeviceAgentTitle,
  getDeviceAgentBatteryAlertTag,
  getDeviceAgentBatteryLine,
  getDeviceAgentConnectivityTag,
  getDeviceAgentFindTag,
  getDeviceAgentKioskOverrideTag,
  getDeviceAgentKioskTag,
  getDeviceAgentRegisterCard,
} from "./presentation";
import { buildDeviceAgentDetailHref, DEVICE_AGENT_ROUTES, firstParam } from "./routes";
import type { DeviceAgentDevice } from "./types";
import { DeviceAgentHeader, DeviceAgentLoading, DeviceAgentMessage, deviceAgentStyles } from "./ui";

type Translate = ReturnType<typeof useAppTranslation>["t"];

const FILTERS: { value: DeviceAgentListFilter; color: string }[] = [
  { value: "all", color: HB_COLORS.textPrimary },
  { value: "lost", color: HB_COLORS.danger },
  { value: "online", color: HB_COLORS.success },
  { value: "offline", color: HB_COLORS.warning },
  { value: "locked", color: HB_COLORS.action },
  { value: "battery", color: HB_COLORS.danger },
];

const EMPTY_FILTER_KEYS: Partial<Record<DeviceAgentListFilter, string>> = {
  lost: "states.emptyLost",
  battery: "states.emptyBattery",
};

export function DeviceAgentListScreen() {
  const router = useRouter();
  const { t } = useAppTranslation("deviceAgent");
  const params = useLocalSearchParams<{ filter?: string | string[] }>();
  const requestedFilter = parseDeviceAgentListFilter(firstParam(params.filter));
  const access = useDeviceAgentAccess();
  const devicesQuery = useDeviceAgentDevices(access.canView);
  const policyQuery = useDeviceAgentPolicy(access.canView);
  const now = useMinuteClock();
  const [filter, setFilter] = useState<DeviceAgentListFilter>(requestedFilter ?? "all");
  // 页面没卸载、只换了搜索参数（如停在列表上又点了一条每日汇总推送）时，跟着切到参数指定的筛选。
  useEffect(() => {
    if (requestedFilter) setFilter(requestedFilter);
  }, [requestedFilter]);
  const [storeCode, setStoreCode] = useState<string | null>(null);
  const [keyword, setKeyword] = useState("");
  const [storeSheetOpen, setStoreSheetOpen] = useState(false);

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/(shell)/workbench");
  };
  const refresh = () => {
    void devicesQuery.refetch();
    void policyQuery.refetch();
  };

  const devices = useMemo(() => devicesQuery.data ?? [], [devicesQuery.data]);
  // 计数按门店 + 搜索词筛过之后算：数字和点进去看到的条数一致。
  const scoped = useMemo(
    () => filterDeviceAgentDevices(devices, { filter: "all", storeCode, keyword }, now),
    [devices, storeCode, keyword, now],
  );
  const counts = useMemo(() => countDeviceAgentListFilters(scoped, now), [scoped, now]);
  const visible = useMemo(
    () => filterDeviceAgentDevices(devices, { filter, storeCode, keyword }, now),
    [devices, filter, storeCode, keyword, now],
  );
  const storeCodes = useMemo(() => listDeviceAgentStoreCodes(devices), [devices]);

  if (!access.canView) {
    return (
      <SafeAreaView style={deviceAgentStyles.screen} edges={["top", "left", "right"]}>
        <DeviceAgentHeader title={t("title")} onBack={goBack} />
        <DeviceAgentMessage text={t("states.notAllowed")} />
      </SafeAreaView>
    );
  }

  const showLost = counts.lost > 0 || filter === "lost";
  const header = (
    <View style={styles.listHeader}>
      {access.canCreateEnrollmentToken ? (
        // 策略与开通新平板同在一张卡片里：都是管理入口，不占两张卡片的高度。
        <View style={styles.entryCard}>
          <DeviceAgentPolicyEntry policy={policyQuery.data ?? null} failed={policyQuery.isError} devices={devices} grouped />
          <EnrollEntry t={t} onPress={() => router.push(DEVICE_AGENT_ROUTES.enroll as Href)} />
        </View>
      ) : (
        <DeviceAgentPolicyEntry policy={policyQuery.data ?? null} failed={policyQuery.isError} devices={devices} />
      )}
      <View style={[styles.stats, showLost && styles.statsTight]}>
        {FILTERS.filter((item) => item.value !== "lost" || showLost).map((item) => {
          const selected = filter === item.value;
          return (
            <Pressable
              key={item.value}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              accessibilityLabel={`${t(`counts.${item.value}`)} ${counts[item.value]}`}
              onPress={() => setFilter(item.value)}
              style={({ pressed }) => [styles.stat, selected && styles.statSelected, pressed && styles.pressed]}
            >
              <Text style={[styles.statValue, { color: item.color }]}>{counts[item.value]}</Text>
              <Text style={styles.statLabel} numberOfLines={1}>{t(`counts.${item.value}`)}</Text>
            </Pressable>
          );
        })}
      </View>
      <View style={styles.filterRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={storeCode ?? t("filters.allStores")}
          onPress={() => setStoreSheetOpen(true)}
          style={({ pressed }) => [styles.storeChip, storeCode && styles.storeChipActive, pressed && styles.pressed]}
        >
          <Icon source="storefront-outline" size={16} color={storeCode ? HB_COLORS.action : HB_COLORS.textSecondary} />
          <Text style={[styles.chipText, storeCode && styles.chipTextActive]} numberOfLines={1}>{storeCode ?? t("filters.allStores")}</Text>
          <Icon source="menu-down" size={18} color={storeCode ? HB_COLORS.action : HB_COLORS.textSecondary} />
        </Pressable>
        <View style={styles.search}>
          <Icon source="magnify" size={16} color={HB_COLORS.textSecondary} />
          <NativeTextInput
            value={keyword}
            onChangeText={setKeyword}
            placeholder={t("filters.searchPlaceholder")}
            placeholderTextColor={HB_COLORS.textSecondary}
            autoCapitalize="characters"
            autoCorrect={false}
            returnKeyType="search"
            accessibilityLabel={t("filters.searchPlaceholder")}
            style={styles.searchInput}
          />
          {keyword ? (
            <Pressable accessibilityRole="button" accessibilityLabel={t("common:actions.clear")} hitSlop={8} onPress={() => setKeyword("")}>
              <Icon source="close-circle" size={16} color={HB_COLORS.textSecondary} />
            </Pressable>
          ) : null}
        </View>
      </View>
    </View>
  );

  const renderBody = () => {
    if (devicesQuery.isLoading) return <DeviceAgentLoading />;
    if (devicesQuery.isError && !devicesQuery.data) {
      return <DeviceAgentMessage text={t("states.loadFailed")} actionLabel={t("actions.refresh")} onAction={refresh} />;
    }
    return (
      <FlatList
        data={visible}
        keyExtractor={(device) => device.deviceId}
        renderItem={({ item }) => (
          <DeviceAgentCard
            device={item}
            policyVersion={policyQuery.data?.policyVersion ?? null}
            now={now}
            t={t}
            onPress={() => router.push(buildDeviceAgentDetailHref(item.deviceId) as Href)}
          />
        )}
        ListHeaderComponent={header}
        ListEmptyComponent={
          <Text style={styles.empty}>
            {devices.length === 0
              ? t(access.canCreateEnrollmentToken ? "states.emptyCanEnroll" : "states.empty")
              : t(EMPTY_FILTER_KEYS[filter] ?? "states.emptyFiltered")}
          </Text>
        }
        ListFooterComponent={<Text style={styles.footer}>{t(access.canCreateEnrollmentToken ? "webOnlyNoteCanEnroll" : "webOnlyNote")}</Text>}
        contentContainerStyle={deviceAgentStyles.scrollContent}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={devicesQuery.isRefetching} onRefresh={refresh} />}
      />
    );
  };

  return (
    <SafeAreaView style={deviceAgentStyles.screen} edges={["top", "left", "right"]}>
      <DeviceAgentHeader title={t("title")} onBack={goBack} onRefresh={refresh} refreshing={devicesQuery.isFetching} />
      {renderBody()}
      <BusinessSheet visible={storeSheetOpen} title={t("filters.storeSheetTitle")} onDismiss={() => setStoreSheetOpen(false)}>
        <ScrollView style={styles.storeList}>
          {[null, ...storeCodes].map((code) => {
            const selected = storeCode === code;
            return (
              <Pressable
                key={code ?? "__all__"}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                onPress={() => {
                  setStoreCode(code);
                  setStoreSheetOpen(false);
                }}
                style={({ pressed }) => [styles.storeOption, pressed && styles.pressed]}
              >
                <Text style={[styles.storeOptionText, selected && styles.chipTextActive]}>{code ?? t("filters.allStores")}</Text>
                {selected ? <Icon source="check" size={20} color={HB_COLORS.action} /> : null}
              </Pressable>
            );
          })}
        </ScrollView>
      </BusinessSheet>
    </SafeAreaView>
  );
}

/** 列表顶部「开通新平板」一行：进开通页生成开通码（只有能生成的账号看得到）。 */
function EnrollEntry({ t, onPress }: { t: Translate; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${t("enroll.entryTitle")}，${t("enroll.entryHint")}`}
      onPress={onPress}
      style={({ pressed }) => [styles.enrollEntry, pressed && styles.pressed]}
    >
      <View style={styles.enrollIcon}>
        <Icon source="qrcode-plus" size={22} color={HB_COLORS.action} />
      </View>
      <View style={styles.enrollText}>
        <Text style={styles.enrollTitle}>{t("enroll.entryTitle")}</Text>
        <Text style={styles.enrollHint} numberOfLines={1}>{t("enroll.entryHint")}</Text>
      </View>
      <Icon source="chevron-right" size={22} color={HB_COLORS.textSecondary} />
    </Pressable>
  );
}

/** 一台平板的卡片。已吊销的只留标题、吊销前报的收银端和吊销日期，整体置灰；丢失标签不受吊销影响。 */
function DeviceAgentCard({
  device,
  policyVersion,
  now,
  t,
  onPress,
}: {
  device: DeviceAgentDevice;
  policyVersion: number | null;
  now: number;
  t: Translate;
  onPress: () => void;
}) {
  const revoked = Boolean(device.revokedAtUtc);
  const connectivity = getDeviceAgentConnectivityTag(device, t, now);
  const kiosk = getDeviceAgentKioskTag(device, t);
  // 本机强制锁机 / 强制不锁时，紧跟锁机状态标出来（跟随策略不标）。
  const kioskOverride = getDeviceAgentKioskOverrideTag(device, t);
  const find = getDeviceAgentFindTag(device, t);
  const register = getDeviceAgentRegisterCard(device, t, now);
  const lost = getDeviceAgentLostCard(device, t, now);
  const batteryLine = getDeviceAgentBatteryLine(device, t);
  const batteryAlert = getDeviceAgentBatteryAlertTag(device, t);
  const status = getDeviceAgentDeviceStatus(device, now);
  const policyBehind = isDeviceAgentPolicyBehind(device, policyVersion);
  const serial = device.serialNumber || "—";
  const dateLine = revoked
    ? t("card.revokedOn", { date: formatDeviceAgentDate(device.revokedAtUtc) })
    : t("card.enrolledOn", { date: formatDeviceAgentDate(device.enrolledAtUtc) });

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[
        formatDeviceAgentTitle(device),
        register ? [register.deviceCode, register.text].filter(Boolean).join(" ") : null,
        lost ? `${lost.tag.label} ${lost.line}` : null,
        connectivity.label,
        batteryAlert?.label,
      ].filter(Boolean).join("，")}
      onPress={onPress}
      style={({ pressed }) => [styles.card, revoked && !lost && styles.cardRevoked, lost?.alert && styles.cardAlert, pressed && styles.pressed]}
    >
      <View style={styles.cardTitleRow}>
        <Text style={styles.cardTitle} numberOfLines={1}>{formatDeviceAgentTitle(device)}</Text>
        <StatusTag tone={connectivity.tone} label={connectivity.label} icon={connectivity.icon} />
      </View>
      {register ? (
        // 门店最常拿收银端 ID 对平板，排在序列号上面；英文状态较长时换到下一行，不截断 ID。
        <View style={styles.register}>
          {register.deviceCode ? <Text style={styles.registerCode}>{register.deviceCode}</Text> : null}
          {register.tone === "warning" ? (
            <StatusTag tone="warn" label={register.text} />
          ) : (
            <View style={styles.registerState}>
              {register.tone === "online" ? <View style={styles.registerDot} /> : null}
              <Text style={styles.cardSub}>{register.text}</Text>
            </View>
          )}
        </View>
      ) : null}
      <Text style={styles.cardSub} numberOfLines={1}>{`${t("card.serial", { serial })} · ${dateLine}`}</Text>
      {lost ? (
        <View style={styles.lost}>
          <StatusTag tone={lost.tag.tone} label={lost.tag.label} icon={lost.tag.icon} />
          <Text style={[styles.lostText, lost.alert && styles.lostTextAlert]}>{lost.line}</Text>
        </View>
      ) : null}
      {revoked ? null : (
        <>
          <View style={styles.tags}>
            {kiosk ? (
              <StatusTag tone={kiosk.tone} label={kiosk.label} icon={kiosk.icon} />
            ) : (
              <StatusTag tone="muted" label={t("card.noKiosk")} icon="lock-question" />
            )}
            {kioskOverride ? <StatusTag tone={kioskOverride.tone} label={kioskOverride.label} icon={kioskOverride.icon} /> : null}
            {find ? <StatusTag tone={find.tone} label={find.label} icon={find.icon} /> : null}
            {device.agentVersionName ? <StatusTag tone="muted" label={t("card.agent", { version: device.agentVersionName })} /> : null}
            {status === "attention" || status === "notOwner" ? (
              <StatusTag tone="danger" label={t(`status.${status}`)} icon="alert-circle-outline" />
            ) : null}
          </View>
          {batteryLine || batteryAlert ? (
            <View style={styles.meta}>
              <Icon source={batteryLine?.icon ?? "battery-unknown"} size={15} color={HB_COLORS.textSecondary} />
              {batteryLine ? (
                <Text style={[styles.metaText, styles.batteryText, !batteryLine.muted && styles.batteryTextStrong]} numberOfLines={1}>
                  {batteryLine.text}
                </Text>
              ) : null}
              {batteryAlert ? <StatusTag tone={batteryAlert.tone} label={batteryAlert.label} icon={batteryAlert.icon} /> : null}
            </View>
          ) : null}
          {device.appliedPolicyVersion ? (
            <View style={styles.meta}>
              <Icon source="file-cog-outline" size={15} color={HB_COLORS.textSecondary} />
              <Text style={styles.metaText}>{t("policyVersion", { version: device.appliedPolicyVersion })}</Text>
              {policyBehind ? <StatusTag tone="warn" label={t("policyLag")} /> : null}
            </View>
          ) : null}
        </>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.72 },
  listHeader: { gap: HB_SPACING.xs },
  entryCard: {
    overflow: "hidden",
    backgroundColor: HB_COLORS.white,
    borderWidth: 1,
    borderColor: HB_COLORS.outlineMuted,
    borderRadius: HB_RADIUS.surface,
  },
  // 与策略那一行同样的内边距和图标框（policy-entry.tsx），中间一条分隔线。
  enrollEntry: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.sm,
    paddingVertical: HB_SPACING.sm,
    paddingHorizontal: 14,
    borderTopWidth: 1,
    borderTopColor: HB_COLORS.outlineMuted,
    backgroundColor: HB_COLORS.white,
  },
  enrollIcon: { width: 40, height: 40, alignItems: "center", justifyContent: "center", borderRadius: HB_RADIUS.control, backgroundColor: "#EAF2FF" },
  enrollText: { flex: 1, minWidth: 0, gap: 2 },
  enrollTitle: { fontSize: 16, lineHeight: 22, fontWeight: "700", color: HB_COLORS.textPrimary },
  enrollHint: { fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary },
  stats: { flexDirection: "row", gap: HB_SPACING.xs },
  // 多了「丢失」是六格：收窄间距，360 宽的手机上「电池异常」才不会被截断。
  statsTight: { gap: 4 },
  stat: {
    flex: 1,
    alignItems: "center",
    paddingVertical: 10,
    backgroundColor: HB_COLORS.white,
    borderWidth: 1,
    borderColor: HB_COLORS.outlineMuted,
    borderRadius: HB_RADIUS.surface,
  },
  statSelected: { borderColor: HB_COLORS.action, backgroundColor: "#EAF2FF" },
  statValue: { fontSize: 22, lineHeight: 28, fontWeight: "700", fontVariant: ["tabular-nums"] },
  statLabel: { fontSize: 12, lineHeight: 16, color: HB_COLORS.textSecondary },
  filterRow: { flexDirection: "row", gap: HB_SPACING.xs, alignItems: "center" },
  storeChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    height: 36,
    maxWidth: "45%",
    paddingHorizontal: HB_SPACING.sm,
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    borderRadius: HB_RADIUS.control,
    backgroundColor: HB_COLORS.white,
  },
  storeChipActive: { borderColor: "#84ADFF", backgroundColor: "#EAF2FF" },
  chipText: { fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary, flexShrink: 1 },
  chipTextActive: { color: HB_COLORS.action, fontWeight: "700" },
  search: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 36,
    paddingHorizontal: HB_SPACING.sm,
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    borderRadius: HB_RADIUS.control,
    backgroundColor: HB_COLORS.white,
  },
  searchInput: { flex: 1, height: 36, paddingVertical: 0, fontSize: 13, color: HB_COLORS.textPrimary },
  card: {
    gap: 4,
    paddingVertical: HB_SPACING.sm,
    paddingHorizontal: 14,
    backgroundColor: HB_COLORS.white,
    borderWidth: 1,
    borderColor: HB_COLORS.outlineMuted,
    borderRadius: HB_RADIUS.surface,
  },
  cardRevoked: { opacity: 0.72 },
  // 丢失平板重新联网、还没人处理：整张卡片浅红底 + 红边，一眼能看到。
  cardAlert: { borderColor: HB_COLORS.danger, backgroundColor: "#FEF3F2" },
  lost: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 4 },
  lostText: { flex: 1, fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary },
  lostTextAlert: { color: HB_COLORS.danger, fontWeight: "700" },
  cardTitleRow: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs },
  cardTitle: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: "700", color: HB_COLORS.textPrimary },
  register: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 2 },
  registerCode: { fontSize: 14, lineHeight: 20, fontWeight: "700", color: HB_COLORS.textPrimary },
  registerState: { flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 1 },
  registerDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: HB_COLORS.success },
  cardSub: { fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary },
  tags: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 6 },
  meta: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 6 },
  metaText: { fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary },
  batteryText: { flexShrink: 1, fontVariant: ["tabular-nums"] },
  batteryTextStrong: { color: HB_COLORS.textPrimary },
  empty: { paddingVertical: HB_SPACING.xl, textAlign: "center", fontSize: 14, lineHeight: 21, color: HB_COLORS.textSecondary },
  footer: { paddingVertical: HB_SPACING.xs, paddingHorizontal: HB_SPACING.sm, textAlign: "center", fontSize: 12.5, lineHeight: 19, color: HB_COLORS.textSecondary },
  storeList: { maxHeight: 420 },
  storeOption: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 48,
    paddingHorizontal: HB_SPACING.xs,
    borderBottomWidth: 1,
    borderBottomColor: HB_COLORS.outlineMuted,
  },
  storeOptionText: { fontSize: 15, lineHeight: 20, color: HB_COLORS.textPrimary },
});
