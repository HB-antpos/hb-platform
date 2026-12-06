// 详情 · 查找设备：能否查找的结论、位置（地图 + 最新一条 + 最近 N 天轨迹）、立即定位 / 响铃 / 停止、远程拍照。
// 看位置要 ViewLocation，下指令要 FindDevice，拍照要 TakePhoto，看照片要 ViewPhoto，各自分开判断：没有的那一块不显示。
// 最近一次拍照的状态随设备行返回，能看查找设备的人都能看到。
import { useState } from "react";
import { ActivityIndicator, Alert, Platform, StyleSheet, View } from "react-native";
import * as Linking from "expo-linking";
import { Text } from "react-native-paper";
import { StatusTag } from "@/components/device-management/primitives";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import type { useAppTranslation } from "@/shared/i18n/use-app-translation";
import type { DeviceAgentAccess } from "./access";
import { DEVICE_AGENT_DEFAULT_LOCATION_DAYS } from "./api";
import { DeviceAgentCommandSummary } from "./command-summary";
import { useDeviceAgentFindCommand, useDeviceAgentLocations } from "./hooks";
import {
  buildDeviceAgentMapLinks,
  DEVICE_AGENT_DND_VALUES,
  DEVICE_AGENT_LOCATION_REASONS,
  DEVICE_AGENT_RING_END_REASONS,
  findLatestDeviceAgentFix,
  getDeviceAgentCommandDelivery,
  getDeviceAgentFindActionBlocker,
  getDeviceAgentFindCommandType,
  getDeviceAgentFindDeviceStatus,
  getDeviceAgentKnownValue,
  getDeviceAgentLocationError,
  getDeviceAgentLocationTime,
  getDeviceAgentNoCoordinatesReason,
  getDeviceAgentPhotoBlocker,
  getDeviceAgentRingState,
  isDeviceAgentSilentDnd,
  resolveDeviceAgentErrorKey,
  type DeviceAgentFindDeviceStatus,
  type DeviceAgentPhotoBlocker,
} from "./logic";
import { OsmMap } from "./osm-map";
import { PhotoListSection, PhotoStatusCard, shouldShowDeviceAgentPhoto } from "./photo-section";
import { TakePhotoSheet } from "./photo-sheet";
import { DEVICE_AGENT_ERROR_KEYS, formatDeviceAgentDateTime, formatDeviceAgentTitle, type DeviceAgentTone } from "./presentation";
import type { DeviceAgentDevice, DeviceAgentFindCommandType, DeviceAgentHeartbeatSound, DeviceAgentLocation } from "./types";
import { ActionButton, DeviceAgentBanner, HintText, InfoRows, SectionCard, deviceAgentStyles } from "./ui";

type Translate = ReturnType<typeof useAppTranslation>["t"];

// 轨迹列表一次最多画这么多条（接口最多给 2000 条），够用且不拖慢滚动。
const TRACK_LIMIT = 50;

const FIND_STATUS_TONES: Record<DeviceAgentFindDeviceStatus, DeviceAgentTone> = {
  ready: "ok",
  waitingReport: "info",
  notInScope: "muted",
  unavailable: "warn",
  revoked: "muted",
};

const FIND_ACTION_ICONS: Record<DeviceAgentFindCommandType, string> = {
  locate: "crosshairs-gps",
  ring: "volume-high",
  stop_ring: "volume-off",
};

export function FindDeviceTab({
  device,
  access,
  t,
  onMessage,
}: {
  device: DeviceAgentDevice;
  access: DeviceAgentAccess;
  t: Translate;
  onMessage: (message: string) => void;
}) {
  const status = getDeviceAgentFindDeviceStatus(device);
  const heartbeat = device.lastHeartbeat;
  const sound = heartbeat?.sound ?? null;
  const delivery = getDeviceAgentCommandDelivery(heartbeat?.wakeChannel);
  const findCommand = useDeviceAgentFindCommand(device.deviceId);
  const [acting, setActing] = useState<DeviceAgentFindCommandType | null>(null);
  const [photoSheetOpen, setPhotoSheetOpen] = useState(false);

  const dnd = getDeviceAgentKnownValue(sound?.dnd, DEVICE_AGENT_DND_VALUES);
  const dndText = sound?.dnd ? (dnd ? t(`findDevice.dndValue.${dnd}`) : sound.dnd) : null;

  const bannerTitle = status === "ready"
    ? t(access.canFindDevice ? "findDevice.status.ready" : "findDevice.status.readyNoPermission")
    : t(`findDevice.status.${status}`);
  const bannerLines = status === "ready"
    ? [
      t(delivery === "instant" ? "findDevice.deliveryInstant" : "findDevice.deliveryNextSync"),
      dndText ? t("find.dndLine", { value: dndText }) : null,
      ringLine(sound, t),
    ]
    : [];

  const runCommand = async (action: DeviceAgentFindCommandType) => {
    setActing(action);
    try {
      await findCommand.mutateAsync(action);
      onMessage(t(`findDevice.success.${action}`));
    } catch (error) {
      onMessage(t(resolveDeviceAgentErrorKey(error, "deviceAgent:findDevice.failed", DEVICE_AGENT_ERROR_KEYS)));
    } finally {
      setActing(null);
    }
  };

  // 响铃会以最大音量响 60 秒并盖住收银页面：先弹确认（文案与网页端一致）。
  const confirmRing = () => {
    const store = device.storeCode;
    const name = device.serialNumber || formatDeviceAgentTitle(device);
    Alert.alert(
      t("findDevice.ringConfirmTitle"),
      [
        t("findDevice.ringConfirmContent", { store, device: name }),
        t("findDevice.ringConfirmCashier"),
        t("findDevice.ringConfirmStop"),
        t(delivery === "instant" ? "findDevice.ringConfirmInstant" : "findDevice.ringConfirmNextSync"),
      ].join("\n\n"),
      [
        { text: t("actions.cancel"), style: "cancel" },
        { text: t("findDevice.ringConfirmOk"), style: "destructive", onPress: () => void runCommand("ring") },
      ],
    );
  };

  const showCommands = (access.canFindDevice || access.canTakePhoto) && status !== "revoked";
  const photoBlocker = getDeviceAgentPhotoBlocker(device);
  const showPhoto = shouldShowDeviceAgentPhoto(device);
  const anyPending = (["locate", "ring", "stop_ring"] as const).some(
    (action) => getDeviceAgentFindActionBlocker(device, action) === "pending",
  );
  const latestFindCommand = device.latestFindCommand && getDeviceAgentFindCommandType(device.latestFindCommand)
    ? device.latestFindCommand
    : null;

  return (
    <View style={styles.stack}>
      <DeviceAgentBanner tone={FIND_STATUS_TONES[status]} title={bannerTitle} lines={bannerLines} />
      {status === "ready" && isDeviceAgentSilentDnd(sound) ? (
        <DeviceAgentBanner tone="warn" title={t("findDevice.dndSilentWarning")} />
      ) : null}

      {access.canViewLocation ? (
        <LocationSection device={device} t={t} onMessage={onMessage} />
      ) : (
        <SectionCard title={t("find.locationTitle")}>
          <HintText>{t("find.noLocationPermission")}</HintText>
        </SectionCard>
      )}

      {showCommands ? (
        <SectionCard title={t("find.commandTitle")}>
          {access.canFindDevice ? (
            <>
              <View style={deviceAgentStyles.buttonRow}>
                {(["locate", "ring", "stop_ring"] as const).map((action) => {
                  const blocker = getDeviceAgentFindActionBlocker(device, action);
                  return (
                    <View key={action} style={deviceAgentStyles.buttonCell}>
                      <ActionButton
                        label={action === "stop_ring" ? t("find.stop") : t(`findDevice.actions.${action}`)}
                        icon={FIND_ACTION_ICONS[action]}
                        variant={action === "locate" ? "primary" : action === "ring" ? "ring" : "outline"}
                        disabled={blocker !== null || (acting !== null && acting !== action)}
                        loading={acting === action}
                        accessibilityHint={blocker === "pending" ? t("findDevice.pendingHint") : undefined}
                        onPress={() => (action === "ring" ? confirmRing() : void runCommand(action))}
                      />
                    </View>
                  );
                })}
              </View>
              {anyPending ? <HintText>{t("findDevice.pendingHint")}</HintText> : null}
            </>
          ) : null}
          {access.canTakePhoto ? (
            // 手机宽度放不下四个按钮（文字会被截断），拍照单独占一行，仍在同一张「远程指令」卡片里。
            <PhotoCommandButton blocker={photoBlocker} t={t} onPress={() => setPhotoSheetOpen(true)} />
          ) : null}
          {access.canFindDevice ? (
            <>
              <View style={styles.divider} />
              {latestFindCommand ? (
                <DeviceAgentCommandSummary command={latestFindCommand} kind="find" t={t} />
              ) : (
                <HintText>{t("findDevice.none")}</HintText>
              )}
            </>
          ) : null}
        </SectionCard>
      ) : null}

      {showPhoto ? <PhotoStatusCard device={device} canViewPhoto={access.canViewPhoto} t={t} /> : null}
      {showPhoto && access.canViewPhoto ? <PhotoListSection device={device} t={t} /> : null}

      {access.canTakePhoto ? (
        <TakePhotoSheet
          visible={photoSheetOpen}
          device={device}
          t={t}
          onDismiss={() => setPhotoSheetOpen(false)}
          onSubmitted={() => {
            setPhotoSheetOpen(false);
            onMessage(t("photo.success"));
          }}
        />
      ) : null}
    </View>
  );
}

/** 「拍照」按钮：只是打开拍照弹层（理由、知情确认、次数都在弹层里），不能点时下面写原因。 */
function PhotoCommandButton({ blocker, t, onPress }: { blocker: DeviceAgentPhotoBlocker | null; t: Translate; onPress: () => void }) {
  const reason = blocker === null ? null : blocker === "pending" ? t("photo.pendingHint") : t(`photo.unavailable.${blocker}`);
  return (
    <View style={styles.photoRow}>
      <ActionButton
        label={t("photo.action")}
        icon="camera-outline"
        disabled={blocker !== null}
        accessibilityHint={reason ?? undefined}
        onPress={onPress}
      />
      {/* 不在拍照范围是常态（拍照先只在试点门店开）、上一条在等是正常过程：灰字；其余要人处理：黄字。 */}
      {reason ? <HintText tone={blocker === "pending" || blocker === "NOT_IN_SCOPE" ? undefined : "warn"}>{reason}</HintText> : null}
    </View>
  );
}

/** 响铃现状的一行：正在响 / 最近一次何时响起、怎么停的；还没响过或没上报不写。 */
function ringLine(sound: DeviceAgentHeartbeatSound | null, t: Translate): string | null {
  const state = getDeviceAgentRingState(sound);
  const lastRing = sound?.lastRing ?? null;
  if (state === "ringing") {
    return lastRing?.startedAtMs
      ? `${t("findDevice.ring.ringing")} · ${t("findDevice.ring.startedAt", { at: formatDeviceAgentDateTime(lastRing.startedAtMs) })}`
      : t("findDevice.ring.ringing");
  }
  if (state !== "ended") return null;
  const endedBy = getDeviceAgentKnownValue(lastRing?.endedBy, DEVICE_AGENT_RING_END_REASONS);
  return t("findDevice.ring.lastLine", {
    at: formatDeviceAgentDateTime(lastRing?.startedAtMs ?? null),
    endedBy: endedBy ? t(`findDevice.ring.endedBy.${endedBy}`) : lastRing?.endedBy || "—",
  });
}

function locationErrorText(code: string | null, t: Translate): string | null {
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

/** 位置：最新一条画在地图上（点了才加载瓦片），下面是来源 / Wi-Fi / 公网 IP / 电量，再往下可展开轨迹列表。 */
function LocationSection({ device, t, onMessage }: { device: DeviceAgentDevice; t: Translate; onMessage: (message: string) => void }) {
  const days = DEVICE_AGENT_DEFAULT_LOCATION_DAYS;
  const locationsQuery = useDeviceAgentLocations(device.deviceId, days, true);
  const [showMap, setShowMap] = useState(false);
  const [showTrack, setShowTrack] = useState(false);
  const title = t("find.locationTitle");

  if (locationsQuery.isLoading) {
    return (
      <SectionCard title={title}>
        <ActivityIndicator color={HB_COLORS.action} />
      </SectionCard>
    );
  }
  if (locationsQuery.isError || !locationsQuery.data) {
    return (
      <SectionCard title={title}>
        <HintText tone="warn">{t("findDevice.location.loadFailed")}</HintText>
      </SectionCard>
    );
  }

  const items = locationsQuery.data.items;
  if (items.length === 0) {
    return (
      <SectionCard title={title}>
        <Text style={styles.strong}>{t("findDevice.location.empty", { days })}</Text>
        <HintText>{t("findDevice.location.emptyHint")}</HintText>
      </SectionCard>
    );
  }

  const latestFix = findLatestDeviceAgentFix(items);
  const noCoordinatesReason = getDeviceAgentNoCoordinatesReason(items);
  const newest = items[0];
  // 最新一条没取到坐标（地图上画的是更早那条）：把原因说出来，免得以为是现在的位置。
  const newestError = newest !== latestFix ? locationErrorText(newest.errorCode, t) : null;

  const openMaps = async () => {
    if (!latestFix || latestFix.latitude === null || latestFix.longitude === null) return;
    const links = buildDeviceAgentMapLinks(Platform.OS, latestFix.latitude, latestFix.longitude);
    try {
      await Linking.openURL(links.primary);
    } catch {
      try {
        await Linking.openURL(links.fallback);
      } catch {
        onMessage(t("find.navigateFailed"));
      }
    }
  };

  return (
    <SectionCard title={title} padded={false}>
      {latestFix && latestFix.latitude !== null && latestFix.longitude !== null ? (
        <View style={styles.mapWrap}>
          {showMap ? (
            <OsmMap
              latitude={latestFix.latitude}
              longitude={latestFix.longitude}
              accuracyMeters={latestFix.accuracyMeters}
              label={[
                t("find.latestLine", { at: formatDeviceAgentDateTime(getDeviceAgentLocationTime(latestFix)) }),
                latestFix.accuracyMeters !== null
                  ? t("findDevice.location.accuracyValue", { meters: Math.round(latestFix.accuracyMeters) })
                  : null,
              ].filter(Boolean).join(" · ")}
              accessibilityLabel={t("findDevice.location.mapAria")}
              attribution={t("find.attribution")}
              tileErrorText={t("findDevice.location.mapTileLoadFailed")}
              loadErrorText={t("findDevice.location.mapLoadFailed")}
            />
          ) : (
            <View style={styles.mapPlaceholder}>
              <ActionButton label={t("findDevice.location.showMap")} icon="map-outline" onPress={() => setShowMap(true)} />
              <HintText>{t("findDevice.location.showMapHint")}</HintText>
            </View>
          )}
        </View>
      ) : (
        <View style={styles.padded}>
          <Text style={styles.strong}>{t("findDevice.location.noCoordinatesTitle")}</Text>
          <HintText>
            {noCoordinatesReason && noCoordinatesReason !== "noRecords"
              ? locationErrorText(newest.errorCode, t) ?? t("findDevice.location.noCoordinatesUnknown")
              : t("findDevice.location.noCoordinatesUnknown")}
          </HintText>
        </View>
      )}

      <View style={styles.padded}>
        <LocationRows location={latestFix ?? newest} t={t} />
        {latestFix?.isStale ? (
          <View style={styles.staleRow}>
            <StatusTag tone="warn" label={t("findDevice.location.stale")} />
            <HintText>{t("findDevice.location.staleHint")}</HintText>
          </View>
        ) : null}
        {newestError ? <HintText tone="warn">{`${t("find.latestLine", { at: formatDeviceAgentDateTime(getDeviceAgentLocationTime(newest)) })}：${newestError}`}</HintText> : null}
        <View style={deviceAgentStyles.buttonRow}>
          {latestFix ? (
            <View style={deviceAgentStyles.buttonCell}>
              <ActionButton label={t("find.navigate")} icon="navigation-variant-outline" onPress={() => void openMaps()} />
            </View>
          ) : null}
          <View style={deviceAgentStyles.buttonCell}>
            <ActionButton
              label={showTrack ? t("find.hideTrack") : t("find.track", { days })}
              icon="history"
              onPress={() => setShowTrack((value) => !value)}
            />
          </View>
        </View>
        {showTrack ? <TrackList items={items} t={t} /> : null}
      </View>
    </SectionCard>
  );
}

function LocationRows({ location, t }: { location: DeviceAgentLocation; t: Translate }) {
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

/** 最近 N 天的轨迹：新的在前，一条一行（时间、坐标与精度或取不到的原因、Wi-Fi / 公网 IP、电量）。 */
function TrackList({ items, t }: { items: DeviceAgentLocation[]; t: Translate }) {
  const shown = items.slice(0, TRACK_LIMIT);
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
      {items.length > TRACK_LIMIT ? <HintText>{t("find.trackLimited", { count: TRACK_LIMIT })}</HintText> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: HB_SPACING.sm },
  photoRow: { gap: 4 },
  divider: { height: 1, backgroundColor: HB_COLORS.outlineMuted },
  strong: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.textPrimary },
  mapWrap: { marginTop: HB_SPACING.xs },
  mapPlaceholder: {
    alignItems: "center",
    justifyContent: "center",
    gap: HB_SPACING.xs,
    minHeight: 120,
    paddingHorizontal: HB_SPACING.md,
    backgroundColor: "#EEF1EA",
  },
  padded: { padding: HB_SPACING.md, paddingTop: HB_SPACING.sm, gap: HB_SPACING.sm },
  staleRow: { gap: 4 },
  track: { borderTopWidth: 1, borderTopColor: HB_COLORS.outlineMuted },
  trackRow: { gap: 2, paddingVertical: HB_SPACING.xs, borderBottomWidth: 1, borderBottomColor: HB_COLORS.outlineMuted },
  trackHead: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs },
  trackTime: { flex: 1, fontSize: 13, lineHeight: 19, fontWeight: "600", color: HB_COLORS.textPrimary, fontVariant: ["tabular-nums"] },
  trackBattery: { fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary },
  trackText: { fontSize: 13, lineHeight: 19, color: HB_COLORS.textPrimary, fontVariant: ["tabular-nums"] },
  trackError: { color: HB_COLORS.warning },
  trackMeta: { fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary },
});
