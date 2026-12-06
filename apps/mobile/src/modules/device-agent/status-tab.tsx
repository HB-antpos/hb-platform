// 详情 · 状态：总体结论、平板基本信息、受管应用、平板上报的策略问题。规则照网页端 DeviceDetailDrawer / cells。
import { StyleSheet, View } from "react-native";
import { Text } from "react-native-paper";
import { StatusTag } from "@/components/device-management/primitives";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import type { useAppTranslation } from "@/shared/i18n/use-app-translation";
import {
  DEVICE_AGENT_APP_OUTCOMES,
  DEVICE_AGENT_MANAGED_APPS,
  findDeviceAgentApp,
  formatDeviceAgentMinutes,
  formatDeviceAgentModel,
  getDeviceAgentAge,
  getDeviceAgentAppState,
  getDeviceAgentDeviceStatus,
  getDeviceAgentKnownValue,
  isDeviceAgentPolicyBehind,
  type DeviceAgentDeviceStatus,
} from "./logic";
import { formatDeviceAgentAge, formatDeviceAgentDateTime, type DeviceAgentTone } from "./presentation";
import type { DeviceAgentDevice, DeviceAgentHeartbeatApp } from "./types";
import { DeviceAgentBanner, HintText, InfoRows, SectionCard } from "./ui";

type Translate = ReturnType<typeof useAppTranslation>["t"];

const STATUS_TONES: Record<DeviceAgentDeviceStatus, DeviceAgentTone> = {
  healthy: "ok",
  attention: "danger",
  notOwner: "danger",
  stale: "warn",
  neverReported: "muted",
  revoked: "muted",
};

export function StatusTab({
  device,
  policyVersion,
  now,
  t,
}: {
  device: DeviceAgentDevice;
  policyVersion: number | null;
  now: number;
  t: Translate;
}) {
  const status = getDeviceAgentDeviceStatus(device, now);
  const heartbeat = device.lastHeartbeat;
  const cashier = heartbeat?.cashier ?? null;
  const policyBehind = isDeviceAgentPolicyBehind(device, policyVersion);
  const ownerText = device.isDeviceOwner === null ? t("detail.unknown") : t(device.isDeviceOwner ? "detail.yes" : "detail.no");
  const heartbeatAge = formatDeviceAgentAge(getDeviceAgentAge(device.lastHeartbeatAtUtc, now), t);
  const agentVersion = device.agentVersionName
    ? `${device.agentVersionName}${device.agentVersionCode !== null ? ` (${device.agentVersionCode})` : ""}`
    : device.agentVersionCode !== null ? String(device.agentVersionCode) : "—";

  const rows = [
    { label: t("detail.store"), value: device.storeCode || "—" },
    { label: t("detail.model"), value: formatDeviceAgentModel(device) || "—" },
    { label: t("detail.serial"), value: device.serialNumber || "—", mono: true },
    { label: t("detail.android"), value: device.androidRelease || "—" },
    { label: t("detail.securityPatch"), value: device.securityPatch || "—" },
    { label: t("detail.agentVersion"), value: agentVersion },
    { label: t("detail.deviceOwner"), value: ownerText },
    {
      label: t("detail.appliedPolicy"),
      value: device.appliedPolicyVersion ? (
        <>
          <View style={styles.inline}>
            <Text style={styles.value}>{t("policyVersion", { version: device.appliedPolicyVersion })}</Text>
            {policyBehind ? <StatusTag tone="warn" label={t("policyLag")} /> : null}
          </View>
          {policyBehind ? (
            <HintText>{t("policyLagHint", { current: policyVersion, applied: device.appliedPolicyVersion })}</HintText>
          ) : null}
        </>
      ) : "—",
    },
    {
      label: t("detail.cashier"),
      value: cashier ? (
        <>
          <Text style={styles.value}>{t("detail.cashierValue", { deviceCode: cashier.deviceCode, storeCode: cashier.storeCode })}</Text>
          {cashier.storeCode !== device.storeCode ? <HintText tone="warn">{t("detail.cashierStoreMismatch")}</HintText> : null}
        </>
      ) : (
        <HintText>{t("detail.cashierNone")}</HintText>
      ),
    },
    { label: t("detail.enrolledAt"), value: formatDeviceAgentDateTime(device.enrolledAtUtc, new Date(now)) },
    {
      label: t("detail.lastHeartbeat"),
      value: device.lastHeartbeatAtUtc
        ? `${formatDeviceAgentDateTime(device.lastHeartbeatAtUtc, new Date(now))}（${heartbeatAge}）`
        : t("age.never"),
    },
    ...(device.revokedAtUtc
      ? [
        { label: t("detail.revokedAt"), value: formatDeviceAgentDateTime(device.revokedAtUtc, new Date(now)) },
        { label: t("detail.revokedBy"), value: device.revokedBy || "—" },
      ]
      : []),
  ];

  return (
    <View style={styles.stack}>
      <DeviceAgentBanner tone={STATUS_TONES[status]} title={t(`status.${status}`)} lines={[t(`statusHint.${status}`)]} />
      {heartbeat && heartbeat.policyProblems.length > 0 ? (
        <DeviceAgentBanner tone="danger" title={t("detail.problems")} lines={heartbeat.policyProblems} />
      ) : null}
      <SectionCard>
        <InfoRows items={rows} />
      </SectionCard>
      <SectionCard title={t("detail.apps")}>
        {!heartbeat ? (
          <HintText>{t("detail.noHeartbeat")}</HintText>
        ) : heartbeat.apps.length === 0 ? (
          <HintText>{t("detail.noApps")}</HintText>
        ) : (
          <InfoRows
            items={DEVICE_AGENT_MANAGED_APPS.map((app) => ({
              key: app.packageName,
              label: t(app.labelKey),
              value: <AppCell app={findDeviceAgentApp(device, app.packageName)} t={t} />,
            }))}
          />
        )}
      </SectionCard>
      <HintText>{t("detail.reportedNote")}</HintText>
    </View>
  );
}

function outcomeText(outcome: string | null, t: Translate): string | null {
  if (!outcome) return null;
  const known = getDeviceAgentKnownValue(outcome, DEVICE_AGENT_APP_OUTCOMES);
  return t(`outcome.${known ?? "unknown"}`);
}

/** 一个受管应用：已到位只写版本号；没到位写「已装 → 目标」并标出在等、等升级时间段，还是失败了（照网页端 DeviceAgentAppCell）。 */
function AppCell({ app, t }: { app: DeviceAgentHeartbeatApp | null; t: Translate }) {
  if (!app) return <Text style={styles.value}>—</Text>;
  const state = getDeviceAgentAppState(app);
  const installed = app.installedVersionCode === null ? t("app.notInstalled") : String(app.installedVersionCode);
  if (state === "unmanaged") {
    return (
      <View style={styles.inline}>
        <Text style={styles.value}>{installed}</Text>
        <Text style={styles.secondary}>{t("app.unmanaged")}</Text>
      </View>
    );
  }
  if (state === "upToDate") return <Text style={styles.value}>{installed}</Text>;

  const failed = state === "failed";
  const waitingWindow = state === "waitingWindow";
  const window = app.upgradeWindow
    ? `${formatDeviceAgentMinutes(app.upgradeWindow.startMinutes)}–${formatDeviceAgentMinutes(app.upgradeWindow.endMinutes)}`
    : null;
  let hint: string | null;
  if (failed) {
    // 失败原因是平板上报的原文，只当文本显示。
    hint = [outcomeText(app.lastOutcome, t), app.lastDetail, app.failures > 1 ? t("app.failuresHint", { count: app.failures }) : null]
      .filter(Boolean)
      .join(" · ") || null;
  } else if (waitingWindow) {
    hint = window ? t("app.waitingWindowHint", { window }) : t("app.waitingWindowHintNoWindow");
  } else {
    hint = outcomeText(app.lastOutcome, t);
  }
  return (
    <>
      <View style={styles.inline}>
        <Text style={styles.value}>{`${installed} → ${app.targetVersionCode}`}</Text>
        <StatusTag
          tone={failed ? "danger" : "info"}
          label={t(failed ? "app.failed" : waitingWindow ? "app.waitingWindow" : "app.pending")}
        />
      </View>
      {hint ? <HintText tone={failed ? "danger" : undefined}>{hint}</HintText> : null}
    </>
  );
}

const styles = StyleSheet.create({
  stack: { gap: HB_SPACING.sm },
  inline: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 },
  value: { fontSize: 13, lineHeight: 19, color: HB_COLORS.textPrimary },
  secondary: { fontSize: 12, lineHeight: 17, color: HB_COLORS.textSecondary },
});
