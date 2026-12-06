// 详情 · 电池：未结告警（类型、级别、开始时间、主后台写好的证据）、当前状态（来自列表里的心跳原文）、估算健康度。
// 不画曲线（曲线在网页端）。规则照网页端 BatterySection；电池数据来自平板上报，只当文本显示。
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { Text } from "react-native-paper";
import { StatusTag, TONE_COLORS } from "@/components/device-management/primitives";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import type { useAppTranslation } from "@/shared/i18n/use-app-translation";
import {
  formatDeviceAgentBatteryCapacity,
  formatDeviceAgentBatteryPercent,
  formatDeviceAgentBatteryTemperature,
  formatDeviceAgentBatteryVoltage,
  getDeviceAgentBatteryCellState,
  getDeviceAgentBatteryFieldState,
  getDeviceAgentOpenBatteryAlerts,
  isDeviceAgentBatteryHealthAbnormal,
  isDeviceAgentThermalStatusAbnormal,
  type DeviceAgentBatteryNumericField,
} from "./battery-logic";
import {
  DEVICE_AGENT_BATTERY_SEVERITY_TONES,
  formatDeviceAgentBatteryAlertType,
  formatDeviceAgentBatteryCode,
  formatDeviceAgentDateTime,
  formatDeviceAgentPlugType,
} from "./presentation";
import type { DeviceAgentBatteryAlert, DeviceAgentBatteryHealth, DeviceAgentDevice, DeviceAgentHeartbeatBattery } from "./types";
import { DeviceAgentBanner, HintText, InfoRows, SectionCard } from "./ui";

type Translate = ReturnType<typeof useAppTranslation>["t"];

export function BatteryTab({ device, now, t }: { device: DeviceAgentDevice; now: number; t: Translate }) {
  const alerts = getDeviceAgentOpenBatteryAlerts(device);
  const topTone = alerts[0] ? DEVICE_AGENT_BATTERY_SEVERITY_TONES[alerts[0].severity] : null;
  const nowDate = new Date(now);

  return (
    <View style={styles.stack}>
      {device.revokedAtUtc ? <DeviceAgentBanner tone="muted" lines={[t("battery.revokedNote")]} /> : null}
      <SectionCard
        title={t("battery.alertsTitle")}
        right={topTone ? <StatusTag tone={topTone} label={String(alerts.length)} icon="battery-alert-variant-outline" /> : null}
      >
        {alerts.length === 0 ? (
          <HintText>{t("battery.alertsNone")}</HintText>
        ) : (
          alerts.map((alert, index) => <AlertRow key={alert.id} alert={alert} first={index === 0} nowDate={nowDate} t={t} />)
        )}
      </SectionCard>
      <SectionCard title={t("battery.currentTitle")}>
        <CurrentState device={device} nowDate={nowDate} t={t} />
      </SectionCard>
      <SectionCard title={t("battery.healthTitle")}>
        <HealthEstimate health={device.batteryHealth} t={t} />
        <HintText>{t("battery.healthNote")}</HintText>
      </SectionCard>
      <HintText>{t("battery.chartOnWeb")}</HintText>
    </View>
  );
}

/** 一条未结告警：类型标签（颜色按级别）+ 级别文字，下面是时间和主后台写好的证据原文。 */
function AlertRow({ alert, first, nowDate, t }: { alert: DeviceAgentBatteryAlert; first: boolean; nowDate: Date; t: Translate }) {
  const tone = DEVICE_AGENT_BATTERY_SEVERITY_TONES[alert.severity];
  return (
    <View style={[styles.alert, !first && styles.alertBorder]}>
      <View style={styles.inline}>
        <StatusTag tone={tone} label={formatDeviceAgentBatteryAlertType(alert.alertType, t)} />
        <Text style={[styles.severity, { color: TONE_COLORS[tone].fg }]}>{t(`battery.severity.${alert.severity}`)}</Text>
      </View>
      <HintText>
        {t("battery.alertTime", {
          opened: formatDeviceAgentDateTime(alert.openedAtUtc, nowDate),
          lastSeen: formatDeviceAgentDateTime(alert.lastSeenAtUtc, nowDate),
        })}
      </HintText>
      {/* 主后台写好的证据说明，原样当文本显示。 */}
      {alert.detail ? <Text style={styles.value} selectable>{alert.detail}</Text> : null}
    </View>
  );
}

function CurrentState({ device, nowDate, t }: { device: DeviceAgentDevice; nowDate: Date; t: Translate }) {
  const battery = device.lastHeartbeat?.battery ?? null;
  const current = battery?.current ?? null;
  if (!battery || !current) {
    const state = getDeviceAgentBatteryCellState(device);
    const key = state === "unreadable" ? "battery.unreadable" : state === "notReporting" ? "battery.notReported" : "battery.neverReported";
    return <HintText>{t(key)}</HintText>;
  }

  const plugType = formatDeviceAgentPlugType(current.plugged, t);
  const rows = [
    { label: t("battery.fields.level"), value: fieldValue(battery, "level", t, (value) => formatDeviceAgentBatteryPercent(value)) },
    {
      label: t("battery.fields.status"),
      value: fieldValue(battery, "status", t, (value) => formatDeviceAgentBatteryCode("status", value, t)),
    },
    { label: t("battery.fields.plugged"), value: plugType ?? <Unavailable text={t("battery.unavailable.NOT_REPORTED")} /> },
    {
      label: t("battery.fields.temperature"),
      value: fieldValue(battery, "temperatureDeciC", t, (value) => formatDeviceAgentBatteryTemperature(value)),
    },
    { label: t("battery.fields.voltage"), value: fieldValue(battery, "voltageMv", t, (value) => formatDeviceAgentBatteryVoltage(value)) },
    {
      label: t("battery.fields.health"),
      value: fieldValue(battery, "health", t, (value) => (
        <Text style={[styles.value, isDeviceAgentBatteryHealthAbnormal(value) && styles.danger]}>
          {formatDeviceAgentBatteryCode("health", value, t)}
        </Text>
      )),
    },
    { label: t("battery.fields.cycleCount"), value: fieldValue(battery, "cycleCount", t, (value) => String(value)) },
    {
      label: t("battery.fields.thermalStatus"),
      value: fieldValue(battery, "thermalStatus", t, (value) => (
        <Text style={[styles.value, isDeviceAgentThermalStatusAbnormal(value) && styles.danger]}>
          {formatDeviceAgentBatteryCode("thermalStatus", value, t)}
        </Text>
      )),
    },
    { label: t("battery.fields.sampledAt"), value: formatDeviceAgentDateTime(current.atMs, nowDate) },
  ];
  return <InfoRows items={rows} />;
}

/** 一个字段：有值按 format 显示；没有值写管家给的原因，没写原因的按「本机型不提供」。 */
function fieldValue(
  battery: DeviceAgentHeartbeatBattery,
  field: DeviceAgentBatteryNumericField,
  t: Translate,
  format: (value: number) => ReactNode,
): ReactNode {
  const state = getDeviceAgentBatteryFieldState(battery, field);
  if (state.kind === "value") return format(state.value) ?? "—";
  return <Unavailable text={t(`battery.unavailable.${state.reason}`)} />;
}

function Unavailable({ text }: { text: string }) {
  return <Text style={styles.secondary}>{text}</Text>;
}

/** 估算健康度：来自某天的每日汇总；没有标称容量的机型只给估算容量，算不出健康度。 */
function HealthEstimate({ health, t }: { health: DeviceAgentBatteryHealth | null; t: Translate }) {
  if (!health) return <HintText>{t("battery.healthNone")}</HintText>;
  const nominal = formatDeviceAgentBatteryCapacity(health.nominalCapacityMah);
  const percent = formatDeviceAgentBatteryPercent(health.healthPercent);
  return (
    <InfoRows
      items={[
        { label: t("battery.healthFields.estimated"), value: formatDeviceAgentBatteryCapacity(health.estimatedCapacityMah) ?? "—" },
        { label: t("battery.healthFields.nominal"), value: nominal ?? <Unavailable text={t("battery.nominalUnknown")} /> },
        { label: t("battery.healthFields.percent"), value: percent ?? <Unavailable text={t("battery.percentUnknown")} /> },
        { label: t("battery.healthFields.date"), value: health.statDate ? t("battery.healthDate", { date: health.statDate }) : "—" },
      ]}
    />
  );
}

const styles = StyleSheet.create({
  stack: { gap: HB_SPACING.sm },
  inline: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 },
  alert: { gap: 4 },
  alertBorder: { paddingTop: HB_SPACING.sm, borderTopWidth: 1, borderTopColor: HB_COLORS.outlineMuted },
  severity: { fontSize: 13, lineHeight: 19, fontWeight: "600" },
  value: { fontSize: 13, lineHeight: 19, color: HB_COLORS.textPrimary },
  danger: { color: HB_COLORS.danger, fontWeight: "600" },
  secondary: { fontSize: 13, lineHeight: 19, color: HB_COLORS.textSecondary },
});
