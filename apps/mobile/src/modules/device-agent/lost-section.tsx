// 详情 · 查找设备 · 丢失模式：
// - MarkLostSection：没有案件时的入口（要 LostMode），按钮只打开标记弹层；
// - LostCaseSection：有开着的案件时放在页签最上面：状态、重新联网提醒、案件内容、操作、平板执行情况、轨迹、时间线。
// 摘要随设备列表返回（View），能看查找设备的人都看得到丢没丢；案件详情要 LostMode 才请求，轨迹另要 ViewLocation，
// 看解锁 PIN 只认 ViewLostPin（没有 LostMode 也能看，用摘要里的案件号）。已结案的案件在网页端看。
import { useState } from "react";
import { ActivityIndicator, Alert, StyleSheet, View } from "react-native";
import { Text } from "react-native-paper";
import { StatusTag } from "@/components/device-management/primitives";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import type { useAppTranslation } from "@/shared/i18n/use-app-translation";
import type { DeviceAgentAccess } from "./access";
import {
  useDeviceAgentAcknowledgeLostCase,
  useDeviceAgentLostAutoPhoto,
  useDeviceAgentLostCase,
  useDeviceAgentLostTrack,
} from "./hooks";
import { DEVICE_AGENT_TRACK_PAGE_SIZE, openDeviceAgentMaps, TrackList } from "./location-parts";
import { findLatestDeviceAgentFix, getDeviceAgentAge, isDeviceAgentLostReconnectAlert, resolveDeviceAgentErrorKey } from "./logic";
import { EditLostCaseSheet, LostForceCloseSheet, LostFoundSheet } from "./lost-case-sheets";
import {
  canExtendDeviceAgentLostAutoPhoto,
  getDeviceAgentLostAutoPhotoState,
  getDeviceAgentLostPhase,
  getDeviceAgentLostUnavailableReason,
} from "./lost-logic";
import { MarkLostSheet } from "./lost-mark-sheet";
import { LostPinSheet } from "./lost-pin-sheet";
import {
  describeDeviceAgentLostAgent,
  describeDeviceAgentLostEvent,
  DEVICE_AGENT_LOST_PHASE_TONES,
  formatDeviceAgentLostAutoPhoto,
  formatDeviceAgentLostFoundReason,
  formatDeviceAgentLostReason,
} from "./lost-presentation";
import { DEVICE_AGENT_ERROR_KEYS, formatDeviceAgentAge, formatDeviceAgentDateTime } from "./presentation";
import type {
  DeviceAgentDevice,
  DeviceAgentLostAutoPhotoAction,
  DeviceAgentLostCaseDetail,
  DeviceAgentLostCaseSummary,
  DeviceAgentLostEvent,
} from "./types";
import { ActionButton, DeviceAgentBanner, HintText, InfoRows, SectionCard, deviceAgentStyles } from "./ui";

type Translate = ReturnType<typeof useAppTranslation>["t"];

// 时间线一次先列这么多条（接口最多给 500 条），往下点「再显示」。
const TIMELINE_PAGE_SIZE = 20;

interface LostSectionProps {
  device: DeviceAgentDevice;
  access: DeviceAgentAccess;
  t: Translate;
  onMessage: (message: string) => void;
}

// ───────────────────────── 没有案件：标记入口 ─────────────────────────

export function MarkLostSection({ device, access, t, onMessage }: LostSectionProps) {
  const [sheetOpen, setSheetOpen] = useState(false);
  // 已吊销的平板收不到任何指令，入口整个不显示（与远程指令一致）。
  if (!access.canManageLost || device.revokedAtUtc) return null;
  const reason = device.canMarkLost ? null : t(`lost.unavailable.${getDeviceAgentLostUnavailableReason(device.lostUnavailableReason)}`);
  return (
    <SectionCard title={t("lost.title")}>
      <HintText>{t("lost.mark.intro")}</HintText>
      <ActionButton
        label={t("lost.mark.action")}
        icon="map-marker-alert-outline"
        variant="danger"
        disabled={reason !== null}
        accessibilityHint={reason ?? undefined}
        onPress={() => setSheetOpen(true)}
      />
      {reason ? <HintText tone="warn">{reason}</HintText> : null}
      <MarkLostSheet
        visible={sheetOpen}
        device={device}
        canTakePhoto={access.canTakePhoto}
        t={t}
        onDismiss={() => setSheetOpen(false)}
        onSubmitted={() => {
          // 先关弹层再提示：页面的 Snackbar 会被弹层的原生 Modal 压住。
          setSheetOpen(false);
          onMessage(t("lost.mark.success"));
        }}
      />
    </SectionCard>
  );
}

// ───────────────────────── 有案件 ─────────────────────────

export function LostCaseSection({
  device,
  summary,
  access,
  now,
  t,
  onMessage,
}: LostSectionProps & { summary: DeviceAgentLostCaseSummary; now: number }) {
  const caseQuery = useDeviceAgentLostCase(device.deviceId, access.canManageLost ? summary.caseId : null);
  const acknowledge = useDeviceAgentAcknowledgeLostCase(device.deviceId, summary.caseId);
  const [pinOpen, setPinOpen] = useState(false);
  const detail = caseQuery.data ?? null;
  const phase = getDeviceAgentLostPhase(detail ?? summary);
  // 没有 LostMode 的人拿不到 pinAvailable：先给按钮，PIN 已清掉时由接口回「已清除」。
  const showPin = access.canViewLostPin && (detail?.pinAvailable ?? true);

  const submitAcknowledge = async () => {
    try {
      await acknowledge.mutateAsync();
      onMessage(t("lost.reconnect.acknowledged"));
    } catch (error) {
      onMessage(t(resolveDeviceAgentErrorKey(error, "deviceAgent:lost.reconnect.failed", DEVICE_AGENT_ERROR_KEYS)));
    }
  };

  return (
    <View style={styles.stack}>
      {isDeviceAgentLostReconnectAlert(device) ? (
        <View style={styles.reconnect}>
          <DeviceAgentBanner
            tone="danger"
            title={t("lost.reconnect.title")}
            lines={[
              t("lost.reconnect.hint", {
                age: formatDeviceAgentAge(getDeviceAgentAge(summary.lastReconnectAtUtc, now), t),
                at: formatDeviceAgentDateTime(summary.lastReconnectAtUtc),
              }),
            ]}
          />
          {access.canManageLost ? (
            <ActionButton
              label={t("lost.reconnect.acknowledge")}
              icon="check"
              loading={acknowledge.isPending}
              onPress={() => void submitAcknowledge()}
            />
          ) : null}
        </View>
      ) : null}

      <SectionCard title={t("lost.title")} right={<StatusTag tone={DEVICE_AGENT_LOST_PHASE_TONES[phase]} label={t(`lost.phase.${phase}`)} />}>
        <HintText>{t(`lost.phaseHint.${phase}`, { at: formatDeviceAgentDateTime((detail ?? summary).lockedAtUtc) })}</HintText>
        <InfoRows items={summaryRows(summary, detail, t, now)} />
        {showPin ? <ActionButton label={t("lost.actions.viewPin")} icon="key-outline" onPress={() => setPinOpen(true)} /> : null}
        {!access.canManageLost ? (
          <HintText>{t("lost.noPermission")}</HintText>
        ) : detail ? (
          <LostCaseActions device={device} lostCase={detail} canTakePhoto={access.canTakePhoto} now={now} t={t} onMessage={onMessage} />
        ) : caseQuery.isError ? (
          <>
            <HintText tone="warn">{t("lost.loadFailed")}</HintText>
            <ActionButton label={t("lost.actions.retry")} icon="refresh" loading={caseQuery.isFetching} onPress={() => void caseQuery.refetch()} />
          </>
        ) : (
          <ActivityIndicator color={HB_COLORS.action} />
        )}
      </SectionCard>

      {detail ? <LostAgentCard device={device} lostCase={detail} now={now} t={t} /> : null}
      {access.canViewLocation ? (
        <LostTrackCard deviceId={device.deviceId} caseId={summary.caseId} notTracked={detail ? !detail.trackLocation : summary.reasonCode === "NOT_RETURNED"} t={t} onMessage={onMessage} />
      ) : null}
      {detail ? <LostTimelineCard events={detail.events} t={t} /> : null}

      {showPin ? (
        <LostPinSheet visible={pinOpen} device={device} caseId={summary.caseId} t={t} onDismiss={() => setPinOpen(false)} />
      ) : null}
    </View>
  );
}

/** 摘要里有的先显示；留言、电话、说明、操作人在案件详情里（要 LostMode），取到后补上。 */
function summaryRows(summary: DeviceAgentLostCaseSummary, detail: DeviceAgentLostCaseDetail | null, t: Translate, now: number) {
  const lostCase = detail ?? summary;
  const markedAt = formatDeviceAgentDateTime(lostCase.markedAtUtc);
  const rows = [
    { label: t("lost.rows.case"), value: t("lost.rows.caseValue", { id: lostCase.caseId, reason: formatDeviceAgentLostReason(lostCase.reasonCode, t) }) },
    { label: t("lost.rows.marked"), value: detail?.markedBy ? t("lost.rows.markedValue", { by: detail.markedBy, at: markedAt }) : markedAt },
    {
      label: t("lost.rows.lastContact"),
      value: lostCase.lastContactAtUtc ? formatDeviceAgentAge(getDeviceAgentAge(lostCase.lastContactAtUtc, now), t) : t("lost.rows.never"),
    },
  ];
  if (!detail) return rows;
  if (detail.reconnectCount > 0) {
    rows.push({
      label: t("lost.rows.reconnects"),
      value: t("lost.rows.reconnectsValue", { count: detail.reconnectCount, at: formatDeviceAgentDateTime(detail.lastReconnectAtUtc) }),
    });
  }
  if (detail.reasonNote) rows.push({ label: t("lost.rows.note"), value: detail.reasonNote });
  rows.push(
    { label: t("lost.rows.phone"), value: detail.contactPhone || "—" },
    { label: t("lost.rows.message"), value: detail.message || "—" },
    { label: t("lost.rows.autoPhoto"), value: formatDeviceAgentLostAutoPhoto(detail, t, now) },
  );
  if (detail.foundAtUtc) {
    const reason = formatDeviceAgentLostFoundReason(detail.foundReason, t);
    rows.push({
      label: t("lost.rows.found"),
      value: t("lost.rows.foundValue", {
        by: detail.foundBy || "—",
        at: formatDeviceAgentDateTime(detail.foundAtUtc),
        reason: detail.foundNote ? t("lost.timeline.reasonWithNote", { reason, note: detail.foundNote }) : reason,
      }),
    });
  }
  return rows;
}

/** 丢失中的操作：改留言与电话、已找回、自动拍照续期 / 停止。已点「已找回」后都不能再改，只等平板确认；等不到的可以强制结案。 */
function LostCaseActions({
  device,
  lostCase,
  canTakePhoto,
  now,
  t,
  onMessage,
}: {
  device: DeviceAgentDevice;
  lostCase: DeviceAgentLostCaseDetail;
  canTakePhoto: boolean;
  now: number;
  t: Translate;
  onMessage: (message: string) => void;
}) {
  const [sheet, setSheet] = useState<"edit" | "found" | "forceClose" | null>(null);
  const autoPhoto = useDeviceAgentLostAutoPhoto(device.deviceId, lostCase.caseId);
  const submitted = (messageKey: string) => {
    // 先关弹层再提示：页面的 Snackbar 会被弹层的原生 Modal 压住。
    setSheet(null);
    onMessage(t(messageKey));
  };
  if (lostCase.status === "RELEASING") {
    return (
      <>
        <HintText>{t("lost.forceClose.hint")}</HintText>
        <ActionButton label={t("lost.actions.forceClose")} variant="danger" onPress={() => setSheet("forceClose")} />
        <LostForceCloseSheet
          visible={sheet === "forceClose"}
          deviceId={device.deviceId}
          lostCase={lostCase}
          t={t}
          onDismiss={() => setSheet(null)}
          onSubmitted={() => submitted("lost.forceClose.success")}
        />
      </>
    );
  }
  if (lostCase.status !== "OPEN") return null;
  const autoPhotoState = getDeviceAgentLostAutoPhotoState(lostCase, now);
  // 续期等于再拍 72 小时，要有拍照权限；停止是收手，能管丢失模式的人都能点。
  const canExtend = canTakePhoto && canExtendDeviceAgentLostAutoPhoto(autoPhotoState);
  const canStop = autoPhotoState === "active";

  const submitAutoPhoto = async (action: DeviceAgentLostAutoPhotoAction) => {
    try {
      await autoPhoto.mutateAsync(action);
      onMessage(t(action === "extend" ? "lost.autoPhoto.extended" : "lost.autoPhoto.stopped"));
    } catch (error) {
      onMessage(t(resolveDeviceAgentErrorKey(error, "deviceAgent:lost.autoPhoto.failed", DEVICE_AGENT_ERROR_KEYS)));
    }
  };
  // 续期要把「平板很可能已不在员工手里」再确认一次（与标记时勾的是同一句）；停止也先问一句，免得误点。
  const confirmAutoPhoto = (action: DeviceAgentLostAutoPhotoAction) => {
    const extend = action === "extend";
    Alert.alert(
      t(extend ? "lost.autoPhoto.extendTitle" : "lost.autoPhoto.stopTitle"),
      t(extend ? "lost.sheet.autoPhotoAcknowledge" : "lost.autoPhoto.stopContent"),
      [
        { text: t("actions.cancel"), style: "cancel" },
        { text: t(extend ? "lost.autoPhoto.extendOk" : "lost.autoPhoto.stopOk"), onPress: () => void submitAutoPhoto(action) },
      ],
    );
  };

  return (
    <>
      {canExtend || canStop ? (
        <View style={deviceAgentStyles.buttonRow}>
          {canExtend ? (
            <View style={deviceAgentStyles.buttonCell}>
              <ActionButton label={t("lost.actions.extendAutoPhoto")} disabled={autoPhoto.isPending} onPress={() => confirmAutoPhoto("extend")} />
            </View>
          ) : null}
          {canStop ? (
            <View style={deviceAgentStyles.buttonCell}>
              <ActionButton label={t("lost.actions.stopAutoPhoto")} disabled={autoPhoto.isPending} onPress={() => confirmAutoPhoto("stop")} />
            </View>
          ) : null}
        </View>
      ) : null}
      <View style={deviceAgentStyles.buttonRow}>
        <View style={deviceAgentStyles.buttonCell}>
          <ActionButton label={t("lost.actions.edit")} onPress={() => setSheet("edit")} />
        </View>
        <View style={deviceAgentStyles.buttonCell}>
          <ActionButton label={t("lost.actions.found")} icon="check" variant="primary" onPress={() => setSheet("found")} />
        </View>
      </View>
      <EditLostCaseSheet
        visible={sheet === "edit"}
        deviceId={device.deviceId}
        lostCase={lostCase}
        t={t}
        onDismiss={() => setSheet(null)}
        onSubmitted={() => submitted("lost.edit.success")}
      />
      <LostFoundSheet
        visible={sheet === "found"}
        deviceId={device.deviceId}
        lostCase={lostCase}
        t={t}
        onDismiss={() => setSheet(null)}
        onSubmitted={() => submitted("lost.found.success")}
      />
    </>
  );
}

function LostAgentCard({ device, lostCase, now, t }: { device: DeviceAgentDevice; lostCase: DeviceAgentLostCaseDetail; now: number; t: Translate }) {
  const { rows, warnings } = describeDeviceAgentLostAgent(lostCase, device, t, now);
  return (
    <SectionCard title={t("lost.agent.title")}>
      {rows.length > 0 ? <InfoRows items={rows} /> : <HintText>{t("lost.agent.notReported")}</HintText>}
      {warnings.map((warning) => (
        <HintText key={warning} tone="warn">{warning}</HintText>
      ))}
    </SectionCard>
  );
}

/** 标记后的轨迹：点开才请求（坐标是敏感信息），导航到最近一个有坐标的点。 */
function LostTrackCard({
  deviceId,
  caseId,
  notTracked,
  t,
  onMessage,
}: {
  deviceId: string;
  caseId: number;
  notTracked: boolean;
  t: Translate;
  onMessage: (message: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(DEVICE_AGENT_TRACK_PAGE_SIZE);
  const trackQuery = useDeviceAgentLostTrack(deviceId, caseId, open && !notTracked);
  if (notTracked) {
    return (
      <SectionCard title={t("lost.track.title")}>
        <HintText>{t("lost.track.notTracked")}</HintText>
      </SectionCard>
    );
  }
  const track = open ? trackQuery.data ?? null : null;
  const items = track?.items ?? [];
  const latestFix = findLatestDeviceAgentFix(items);

  const openMaps = async () => {
    if (!latestFix || latestFix.latitude === null || latestFix.longitude === null) return;
    if (!(await openDeviceAgentMaps(latestFix.latitude, latestFix.longitude))) onMessage(t("find.navigateFailed"));
  };

  return (
    <SectionCard title={t("lost.track.title")}>
      {/* 各占一行：手机上半格宽放不下「用地图 App 导航」。 */}
      {latestFix ? <ActionButton label={t("find.navigate")} icon="navigation-variant-outline" onPress={() => void openMaps()} /> : null}
      <ActionButton
        label={t(open ? "lost.track.hide" : "lost.track.show")}
        icon="map-marker-path"
        loading={open && trackQuery.isLoading}
        onPress={() => {
          setOpen((value) => !value);
          setLimit(DEVICE_AGENT_TRACK_PAGE_SIZE);
        }}
      />
      {open && trackQuery.isError ? <HintText tone="warn">{t("lost.track.loadFailed")}</HintText> : null}
      {track ? (
        items.length === 0 ? (
          <HintText>{t("lost.track.empty")}</HintText>
        ) : (
          <>
            <HintText>{t(track.truncated ? "lost.track.truncated" : "lost.track.total", { count: items.length })}</HintText>
            <TrackList items={items} t={t} limit={limit} />
            {items.length > limit ? (
              <ActionButton
                label={t("lost.track.more", { count: Math.min(DEVICE_AGENT_TRACK_PAGE_SIZE, items.length - limit) })}
                icon="chevron-down"
                onPress={() => setLimit((value) => value + DEVICE_AGENT_TRACK_PAGE_SIZE)}
              />
            ) : null}
          </>
        )
      ) : null}
    </SectionCard>
  );
}

/** 时间线：谁在什么时候做了什么（含每次看 PIN），新的在前，点开才列。 */
function LostTimelineCard({ events, t }: { events: DeviceAgentLostEvent[]; t: Translate }) {
  // 0 = 收起。
  const [shown, setShown] = useState(0);
  if (events.length === 0) return null;
  return (
    <SectionCard title={t("lost.timeline.title")}>
      <ActionButton
        label={shown ? t("lost.timeline.hide") : t("lost.timeline.show", { count: events.length })}
        icon="history"
        onPress={() => setShown((value) => (value ? 0 : TIMELINE_PAGE_SIZE))}
      />
      {shown ? (
        <View style={styles.timeline}>
          {events.slice(0, shown).map((event) => {
            const model = describeDeviceAgentLostEvent(event, t);
            return (
              <View key={event.id} style={styles.event}>
                <Text style={styles.eventTitle}>{model.title}</Text>
                {model.detail ? <Text style={styles.eventDetail} selectable>{model.detail}</Text> : null}
                <Text style={styles.eventLine}>{model.line}</Text>
              </View>
            );
          })}
        </View>
      ) : null}
      {shown && events.length > shown ? (
        <ActionButton
          label={t("lost.timeline.more", { count: Math.min(TIMELINE_PAGE_SIZE, events.length - shown) })}
          icon="chevron-down"
          onPress={() => setShown((value) => value + TIMELINE_PAGE_SIZE)}
        />
      ) : null}
    </SectionCard>
  );
}

const styles = StyleSheet.create({
  stack: { gap: HB_SPACING.sm },
  reconnect: { gap: HB_SPACING.xs },
  timeline: { borderTopWidth: 1, borderTopColor: HB_COLORS.outlineMuted },
  event: { gap: 2, paddingVertical: HB_SPACING.xs, borderBottomWidth: 1, borderBottomColor: HB_COLORS.outlineMuted },
  eventTitle: { fontSize: 13, lineHeight: 19, fontWeight: "600", color: HB_COLORS.textPrimary },
  eventDetail: { fontSize: 13, lineHeight: 19, color: HB_COLORS.textPrimary },
  eventLine: { fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary },
});
