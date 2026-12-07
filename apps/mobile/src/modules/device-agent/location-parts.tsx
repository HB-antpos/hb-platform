// 位置记录的公共部件：最近 N 天的位置（find-device-tab）与丢失案件的轨迹（lost-section）共用同一套写法。
import { Platform, StyleSheet, View } from "react-native";
import * as Linking from "expo-linking";
import { Text } from "react-native-paper";
import { StatusTag } from "@/components/device-management/primitives";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import type { useAppTranslation } from "@/shared/i18n/use-app-translation";
import {
  buildDeviceAgentMapLinks,
  DEVICE_AGENT_LOCATION_REASONS,
  getDeviceAgentKnownValue,
  getDeviceAgentLocationError,
  getDeviceAgentLocationTime,
} from "./logic";
import { formatDeviceAgentDateTime } from "./presentation";
import type { DeviceAgentLocation } from "./types";
import { HintText, InfoRows } from "./ui";

type Translate = ReturnType<typeof useAppTranslation>["t"];

/** 轨迹列表一次最多画这么多条。 */
export const DEVICE_AGENT_TRACK_PAGE_SIZE = 50;

/** 用地图 App 打开一个坐标；打不开系统地图就退回网页地图，都打不开返回 false（由调用方提示）。 */
export async function openDeviceAgentMaps(latitude: number, longitude: number): Promise<boolean> {
  const links = buildDeviceAgentMapLinks(Platform.OS, latitude, longitude);
  for (const url of [links.primary, links.fallback]) {
    try {
      await Linking.openURL(url);
      return true;
    } catch {
      // 换下一个地址。
    }
  }
  return false;
}

export function locationErrorText(code: string | null, t: Translate): string | null {
  const error = getDeviceAgentLocationError(code);
  if (!error) return null;
  return t(`findDevice.location.error.${error}`, { code });
}

function batteryText(location: DeviceAgentLocation, t: Translate): string {
  if (location.batteryPercent === null) return "—";
  return t(location.charging ? "findDevice.location.batteryCharging" : "findDevice.location.batteryValue", {
    percent: location.batteryPercent,
  });
}

/** 一条位置的来源 / Wi-Fi / 公网 IP / 电量。 */
export function LocationRows({ location, t }: { location: DeviceAgentLocation; t: Translate }) {
  const reason = getDeviceAgentKnownValue(location.reason, DEVICE_AGENT_LOCATION_REASONS);
  const reasonText = reason ? t(`findDevice.location.reason.${reason}`) : location.reason;
  const provider = [location.provider, reasonText ? `（${reasonText}）` : null].filter(Boolean).join("");
  return (
    <InfoRows
      items={[
        { label: t("findDevice.location.provider"), value: provider || "—" },
        { label: t("findDevice.location.wifi"), value: location.wifiSsid || t("findDevice.location.wifiNone") },
        { label: t("findDevice.location.clientIp"), value: location.clientIp || "—", mono: true },
        { label: t("findDevice.location.battery"), value: batteryText(location, t) },
      ]}
    />
  );
}

/**
 * 轨迹：新的在前，一条一行（时间、坐标与精度或取不到的原因、Wi-Fi / 公网 IP、电量）。
 * 一次最多画 limit 条（接口最多给几千条，全画会拖慢滚动），超出的写一句「只列最近 N 条」。
 */
export function TrackList({ items, t, limit = DEVICE_AGENT_TRACK_PAGE_SIZE }: { items: DeviceAgentLocation[]; t: Translate; limit?: number }) {
  const shown = items.slice(0, limit);
  return (
    <View style={styles.track}>
      {shown.map((item) => {
        const hasFix = item.latitude !== null && item.longitude !== null;
        const position = hasFix
          ? [
            `${item.latitude?.toFixed(5)}, ${item.longitude?.toFixed(5)}`,
            item.accuracyMeters !== null ? t("findDevice.location.accuracyValue", { meters: Math.round(item.accuracyMeters) }) : null,
          ].filter(Boolean).join(" · ")
          : locationErrorText(item.errorCode, t) ?? t("findDevice.location.noCoordinates");
        return (
          <View key={item.id} style={styles.trackRow}>
            <View style={styles.trackHead}>
              <Text style={styles.trackTime}>{formatDeviceAgentDateTime(getDeviceAgentLocationTime(item))}</Text>
              {item.isStale ? <StatusTag tone="warn" label={t("findDevice.location.stale")} /> : null}
              <Text style={styles.trackBattery}>{batteryText(item, t)}</Text>
            </View>
            <Text style={[styles.trackText, !hasFix && styles.trackError]} selectable>{position}</Text>
            <Text style={styles.trackMeta} numberOfLines={1}>
              {[item.wifiSsid || t("findDevice.location.wifiNone"), item.clientIp].filter(Boolean).join(" · ")}
            </Text>
          </View>
        );
      })}
      {items.length > limit ? <HintText>{t("find.trackLimited", { count: limit })}</HintText> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  track: { borderTopWidth: 1, borderTopColor: HB_COLORS.outlineMuted },
  trackRow: { gap: 2, paddingVertical: HB_SPACING.xs, borderBottomWidth: 1, borderBottomColor: HB_COLORS.outlineMuted },
  trackHead: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs },
  trackTime: { flex: 1, fontSize: 13, lineHeight: 19, fontWeight: "600", color: HB_COLORS.textPrimary, fontVariant: ["tabular-nums"] },
  trackBattery: { fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary },
  trackText: { fontSize: 13, lineHeight: 19, color: HB_COLORS.textPrimary, fontVariant: ["tabular-nums"] },
  trackError: { color: HB_COLORS.warning },
  trackMeta: { fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary },
});
