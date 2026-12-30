// 策略总览：有几台已套用当前版本，7 个分类各自开没开、管几家店；改过的标「改 N」，有问题的标红色数字。
import { useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { useRouter, type Href } from "expo-router";
import { Icon, Text } from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { StatusTag } from "@/components/device-management/primitives";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { useMinuteClock } from "./hooks";
import { useDeviceAgentPolicyEditor } from "./policy-draft";
import { isPolicyDraftStale } from "./policy-draft-state";
import { getPolicyProgress } from "./policy-impact";
import { countByPolicyCategory } from "./policy-logic";
import { DEVICE_AGENT_POLICY_CATEGORY_GROUPS } from "./policy-model";
import { DEVICE_AGENT_POLICY_CATEGORY_ICONS, getPolicyCategorySummary } from "./policy-presentation";
import type { DeviceAgentPolicyCategory } from "./policy-types";
import { PolicyCard, PolicySaveBar, PolicySectionTitle, PolicyTopNotices } from "./policy-ui";
import { formatDeviceAgentDateTime, formatDeviceAgentTitle, getDeviceAgentConnectivityTag } from "./presentation";
import { buildDeviceAgentDetailHref, buildDeviceAgentPolicyCategoryHref, DEVICE_AGENT_ROUTES } from "./routes";
import type { DeviceAgentDevice } from "./types";
import { DeviceAgentBanner, DeviceAgentHeader, DeviceAgentLoading, DeviceAgentMessage, deviceAgentStyles } from "./ui";

export function DeviceAgentPolicyOverviewScreen() {
  const router = useRouter();
  const { t } = useAppTranslation(["deviceAgentPolicy", "deviceAgent", "common"]);
  const { canView, draft, changes, issues, devices, devicesFailed, loadFailed, refreshing, refresh, notice } = useDeviceAgentPolicyEditor();

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace(DEVICE_AGENT_ROUTES.home as Href);
  };
  if (!canView) {
    return (
      <SafeAreaView style={deviceAgentStyles.screen} edges={["top", "left", "right"]}>
        <DeviceAgentHeader title={t("title")} onBack={goBack} />
        <DeviceAgentMessage text={t("deviceAgent:states.notAllowed")} />
      </SafeAreaView>
    );
  }

  const base = draft?.base;
  const subtitle = !base
    ? null
    : base.policyVersion === 0
      ? t("neverSaved.title")
      : t("savedLine", {
        version: base.policyVersion,
        by: base.updatedBy || t("unknownUser"),
        at: formatDeviceAgentDateTime(base.updatedAtUtc),
      });
  const changeCounts = countByPolicyCategory(changes);
  const issueCounts = countByPolicyCategory(issues);

  return (
    <SafeAreaView style={deviceAgentStyles.screen} edges={["top", "left", "right"]}>
      <DeviceAgentHeader title={t("title")} subtitle={subtitle} onBack={goBack} onRefresh={refresh} refreshing={refreshing} />
      {!draft || !base ? (
        loadFailed
          ? <DeviceAgentMessage text={t("states.loadFailed")} actionLabel={t("common:actions.refresh")} onAction={refresh} />
          : <DeviceAgentLoading />
      ) : (
        <>
          <ScrollView
            contentContainerStyle={deviceAgentStyles.scrollContent}
            refreshControl={<RefreshControl refreshing={false} onRefresh={refresh} />}
          >
            {notice?.kind === "saved" ? (
              <DeviceAgentBanner tone="ok" title={t("saved.title", { version: notice.version })} lines={[t("saved.content")]} />
            ) : notice ? (
              <DeviceAgentBanner tone="info" title={t("saved.unchangedTitle", { version: notice.version })} />
            ) : null}
            <PolicyTopNotices />
            {base.policyVersion === 0 ? (
              <DeviceAgentBanner tone="info" title={t("neverSaved.title")} lines={[t("neverSaved.content")]} />
            ) : null}
            {draft.latest.problems.length > 0 ? (
              <DeviceAgentBanner tone="danger" title={t("problemsTitle")} lines={draft.latest.problems} />
            ) : null}
            {/* 有新版时进度说的是哪一版会混淆，先把新版处理掉再看。 */}
            {base.policyVersion > 0 && !isPolicyDraftStale(draft) ? (
              <ProgressCard version={base.policyVersion} devices={devices} failed={devicesFailed} />
            ) : null}
            {DEVICE_AGENT_POLICY_CATEGORY_GROUPS.map((group) => (
              <View key={group.key} style={styles.group}>
                <PolicySectionTitle title={t(`categoryGroups.${group.key}`)} />
                <PolicyCard>
                  {group.categories.map((category) => (
                    <CategoryRow
                      key={category}
                      category={category}
                      summary={getPolicyCategorySummary(category, draft.document, t)}
                      changes={changeCounts[category] ?? 0}
                      issues={issueCounts[category] ?? 0}
                      onPress={() => router.push(buildDeviceAgentPolicyCategoryHref(category) as Href)}
                    />
                  ))}
                </PolicyCard>
              </View>
            ))}
          </ScrollView>
          <PolicySaveBar />
        </>
      )}
    </SafeAreaView>
  );
}

function CategoryRow({
  category,
  summary,
  changes,
  issues,
  onPress,
}: {
  category: DeviceAgentPolicyCategory;
  summary: ReturnType<typeof getPolicyCategorySummary>;
  changes: number;
  issues: number;
  onPress: () => void;
}) {
  const { t } = useAppTranslation("deviceAgentPolicy");
  const badge = issues > 0 ? t("badges.issues", { count: issues }) : changes > 0 ? t("badges.changed", { count: changes }) : null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[t(`categories.${category}`), summary.text, badge].filter(Boolean).join("，")}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      <View style={styles.iconBox}>
        <Icon source={DEVICE_AGENT_POLICY_CATEGORY_ICONS[category]} size={21} color={HB_COLORS.action} />
      </View>
      <View style={styles.rowText}>
        <Text style={styles.rowTitle} numberOfLines={1}>{t(`categories.${category}`)}</Text>
        <View style={styles.summary}>
          {summary.enabled === null ? null : <View style={[styles.dot, summary.enabled && styles.dotOn]} />}
          <Text style={styles.summaryText} numberOfLines={1}>{summary.text}</Text>
        </View>
      </View>
      {issues > 0 ? (
        <View style={styles.issueBadge}><Text style={styles.issueBadgeText}>{issues}</Text></View>
      ) : changes > 0 ? (
        // StatusTag 自带 alignSelf: flex-start，外面包一层才会跟着这一行垂直居中。
        <View><StatusTag tone="warn" label={t("badges.changed", { count: changes })} /></View>
      ) : null}
      <Icon source="chevron-right" size={22} color={HB_COLORS.textSecondary} />
    </Pressable>
  );
}

// ───────────────────────── 套用进度 ─────────────────────────

function ProgressCard({ version, devices, failed }: { version: number; devices: DeviceAgentDevice[] | null; failed: boolean }) {
  const router = useRouter();
  const { t } = useAppTranslation("deviceAgentPolicy");
  const now = useMinuteClock();
  const [open, setOpen] = useState(false);
  if (!devices) return failed ? <DeviceAgentBanner tone="muted" title={t("progress.devicesFailed")} /> : null;
  const progress = getPolicyProgress(version, devices);
  if (progress.total === 0) return <DeviceAgentBanner tone="muted" title={t("progress.noTablets")} />;

  const { pending } = progress;
  const title = t("progress.title", { total: progress.total, applied: progress.applied, version });
  const detail = pending.length === 0
    ? t("progress.allApplied")
    : pending.length === 1
      ? t("progress.pendingOne", { device: formatDeviceAgentTitle(pending[0]) })
      : t("progress.pendingMany", { count: pending.length });
  return (
    <>
      <Pressable
        accessibilityRole={pending.length > 0 ? "button" : undefined}
        accessibilityLabel={`${title}，${detail}`}
        disabled={pending.length === 0}
        onPress={() => setOpen(true)}
        style={({ pressed }) => [styles.progress, pressed && styles.pressed]}
      >
        <Text style={styles.progressTitle}>{title}</Text>
        <View style={styles.track}>
          <View style={[styles.fill, { width: `${Math.round((progress.applied / progress.total) * 100)}%` }]} />
        </View>
        <View style={styles.progressDetail}>
          <Text style={[styles.summaryText, styles.flex]} numberOfLines={1}>{detail}</Text>
          {pending.length > 0 ? <Icon source="chevron-right" size={20} color={HB_COLORS.textSecondary} /> : null}
        </View>
      </Pressable>
      <BusinessSheet
        visible={open && pending.length > 0}
        title={t("progress.sheetTitle", { version })}
        subtitle={t("progress.sheetSubtitle")}
        onDismiss={() => setOpen(false)}
      >
        {pending.map((device) => {
          const connectivity = getDeviceAgentConnectivityTag(device, t, now);
          return (
            <Pressable
              key={device.deviceId}
              accessibilityRole="button"
              onPress={() => {
                // 详情页盖在策略页上面，返回时草稿还在。
                setOpen(false);
                router.push(buildDeviceAgentDetailHref(device.deviceId) as Href);
              }}
              style={({ pressed }) => [styles.pendingRow, pressed && styles.pressed]}
            >
              <View style={styles.flex}>
                <Text style={styles.rowTitle} numberOfLines={1}>{formatDeviceAgentTitle(device)}</Text>
                <Text style={styles.summaryText} numberOfLines={1}>
                  {/* 同一家店常有好几台同型号的，带上序列号才分得出是哪台。 */}
                  {[
                    device.serialNumber,
                    device.appliedPolicyVersion ? t("progress.applied", { version: device.appliedPolicyVersion }) : t("progress.neverApplied"),
                  ].filter(Boolean).join(" · ")}
                </Text>
              </View>
              <View><StatusTag tone={connectivity.tone} label={connectivity.label} icon={connectivity.icon} /></View>
              <Icon source="chevron-right" size={20} color={HB_COLORS.textSecondary} />
            </Pressable>
          );
        })}
      </BusinessSheet>
    </>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.72 },
  flex: { flex: 1, minWidth: 0 },
  group: { gap: HB_SPACING.sm },
  row: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.sm, minHeight: 64, paddingHorizontal: 14, paddingVertical: 10 },
  iconBox: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: HB_RADIUS.control,
    backgroundColor: "#EAF2FF",
  },
  rowText: { flex: 1, minWidth: 0 },
  rowTitle: { fontSize: 15, lineHeight: 21, fontWeight: "600", color: HB_COLORS.textPrimary },
  summary: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: HB_COLORS.outline },
  dotOn: { backgroundColor: "#12B76A" },
  summaryText: { flexShrink: 1, fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary },
  issueBadge: { minWidth: 20, height: 20, paddingHorizontal: 5, alignItems: "center", justifyContent: "center", borderRadius: 10, backgroundColor: HB_COLORS.danger },
  issueBadgeText: { fontSize: 12, lineHeight: 16, fontWeight: "700", color: HB_COLORS.white },
  progress: {
    gap: HB_SPACING.xs,
    padding: 14,
    paddingBottom: 10,
    backgroundColor: HB_COLORS.white,
    borderWidth: 1,
    borderColor: HB_COLORS.outlineMuted,
    borderRadius: HB_RADIUS.surface,
  },
  progressTitle: { fontSize: 15, lineHeight: 21, fontWeight: "700", color: HB_COLORS.textPrimary },
  track: { height: 6, borderRadius: 3, overflow: "hidden", backgroundColor: HB_COLORS.outlineMuted },
  fill: { height: 6, borderRadius: 3, backgroundColor: "#12B76A" },
  progressDetail: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs, minHeight: 20 },
  pendingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xs,
    minHeight: 56,
    borderBottomWidth: 1,
    borderBottomColor: HB_COLORS.outlineMuted,
  },
});
