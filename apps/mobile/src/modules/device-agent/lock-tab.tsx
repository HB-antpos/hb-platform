// 详情 · 锁机：锁机状态与原因、生成应答码（Manage）、本机锁机设置（看：View；改：Manage，已吊销不能改）、
// 重置锁屏密码（ResetLockPassword，带确认与前置检查）。
import { useState } from "react";
import { Alert, StyleSheet, View } from "react-native";
import { StatusTag } from "@/components/device-management/primitives";
import { HB_SPACING } from "@/shared/theme/tokens";
import type { useAppTranslation } from "@/shared/i18n/use-app-translation";
import type { DeviceAgentAccess } from "./access";
import { DeviceAgentCommandSummary } from "./command-summary";
import { useDeviceAgentLockReset } from "./hooks";
import { KioskOverrideSheet } from "./kiosk-override-sheet";
import {
  DEVICE_AGENT_KIOSK_CHANGE_REASONS,
  getDeviceAgentKnownValue,
  getDeviceAgentLockResetBlocker,
  isDeviceAgentKioskOverrideInactive,
  isDeviceAgentKioskPausedByLostMode,
  resolveDeviceAgentErrorKey,
} from "./logic";
import {
  DEVICE_AGENT_ERROR_KEYS,
  formatDeviceAgentDateTime,
  formatDeviceAgentKioskEffective,
  formatDeviceAgentTitle,
  getDeviceAgentKioskOverrideModeTag,
  getDeviceAgentKioskTag,
} from "./presentation";
import type { DeviceAgentDevice } from "./types";
import { ActionRow, HintText, InfoRows, SectionCard } from "./ui";
import { UnlockCodeSheet } from "./unlock-code-sheet";

type Translate = ReturnType<typeof useAppTranslation>["t"];

export function LockTab({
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
  const [unlockOpen, setUnlockOpen] = useState(false);
  const [overrideOpen, setOverrideOpen] = useState(false);
  const lockReset = useDeviceAgentLockReset(device.deviceId);
  const kioskTag = getDeviceAgentKioskTag(device, t);
  const kiosk = device.lastHeartbeat?.kiosk ?? null;
  const pausedByLostMode = isDeviceAgentKioskPausedByLostMode(device);
  const blocker = getDeviceAgentLockResetBlocker(device);
  const changeReason = getDeviceAgentKnownValue(kiosk?.lastChangeReason, DEVICE_AGENT_KIOSK_CHANGE_REASONS);

  const kioskRows = kiosk
    ? [
      ...(kiosk.maintenanceUntilMs
        ? [{ label: t("kioskDetail.maintenanceUntil"), value: formatDeviceAgentDateTime(kiosk.maintenanceUntilMs) }]
        : []),
      {
        label: t("kioskDetail.lastChange"),
        value: [
          formatDeviceAgentDateTime(kiosk.lastChangeAtMs),
          kiosk.lastChangeReason ? (changeReason ? t(`kioskDetail.lastChangeReason.${changeReason}`) : kiosk.lastChangeReason) : null,
        ].filter(Boolean).join(" · "),
      },
      // 管家上报的原因原文，只当文本显示。
      ...(kiosk.detail && !pausedByLostMode ? [{ label: t("kioskDetail.detail"), value: kiosk.detail }] : []),
    ]
    : [];

  // 本机锁机设置：已吊销的平板取不到策略，主后台也不让改，所以不给修改入口。
  const revoked = Boolean(device.revokedAtUtc);
  const canEditOverride = access.canSetKioskOverride && !revoked;
  const overrideTag = getDeviceAgentKioskOverrideModeTag(device, t);
  const overrideRows = [
    { label: t("kioskOverride.effective"), value: formatDeviceAgentKioskEffective(device, t) },
    {
      label: t("kioskOverride.lastChange"),
      value: !device.kioskOverrideChangedAtUtc
        ? t("kioskOverride.never")
        : device.kioskOverrideChangedBy
          ? t("kioskOverride.lastChangeValue", {
            by: device.kioskOverrideChangedBy,
            at: formatDeviceAgentDateTime(device.kioskOverrideChangedAtUtc),
          })
          : formatDeviceAgentDateTime(device.kioskOverrideChangedAtUtc),
    },
    ...(device.kioskOverrideNote ? [{ label: t("kioskOverride.note"), value: device.kioskOverrideNote }] : []),
  ];

  // 清空锁屏密码后任何人不用密码就能进入：先过前置检查，再弹确认（文案与网页端一致）。
  const confirmReset = () => {
    if (blocker) {
      onMessage(t(`lockReset.blocked.${blocker}`));
      return;
    }
    Alert.alert(
      t("lockReset.confirmTitle"),
      [
        t("lockReset.confirmContent", { store: device.storeCode, device: device.serialNumber || formatDeviceAgentTitle(device) }),
        t("lockReset.confirmNote"),
      ].join("\n\n"),
      [
        { text: t("actions.cancel"), style: "cancel" },
        {
          text: t("lockReset.confirmOk"),
          style: "destructive",
          onPress: () => {
            lockReset.mutate(undefined, {
              onSuccess: () => onMessage(t("lockReset.success")),
              onError: (error) => onMessage(t(resolveDeviceAgentErrorKey(error, "deviceAgent:lockReset.failed", DEVICE_AGENT_ERROR_KEYS))),
            });
          },
        },
      ],
    );
  };

  return (
    <View style={styles.stack}>
      <SectionCard padded={false}>
        <ActionRow
          first
          icon="lock-outline"
          label={t("lock.stateRow")}
          right={kioskTag
            ? <StatusTag tone={kioskTag.tone} label={kioskTag.label} icon={kioskTag.icon} />
            : <StatusTag tone="muted" label={t("lock.notReportedTag")} />}
        />
        <View style={styles.details}>
          {device.kioskState ? <HintText>{t(pausedByLostMode ? "kiosk.lostPausedHint" : `kiosk.stateHint.${device.kioskState}`)}</HintText> : null}
          {kiosk ? null : <HintText>{t("kioskDetail.notReported")}</HintText>}
          {device.kioskNeedsAttention && device.kioskAttentionReason && !pausedByLostMode ? (
            <HintText tone="danger">{t(`kiosk.attention.${device.kioskAttentionReason}`)}</HintText>
          ) : null}
          {kioskRows.length > 0 ? <InfoRows items={kioskRows} /> : null}
        </View>
        {access.canCreateUnlockCode ? (
          <ActionRow icon="key-chain-variant" label={t("kioskDetail.unlockAction")} onPress={() => setUnlockOpen(true)} />
        ) : null}
        {access.canResetLockPassword ? (
          <ActionRow
            icon="lock-reset"
            label={t("lockReset.action")}
            onPress={confirmReset}
            // 丢失案件开着时直接置灰（原因写在下面「锁屏密码」卡片里）；其余原因点了会说明为什么不行。
            disabled={lockReset.isPending || blocker === "lostMode"}
          />
        ) : null}
      </SectionCard>

      <SectionCard padded={false}>
        <ActionRow
          first
          icon="cellphone-cog"
          label={t("kioskOverride.title")}
          right={<StatusTag tone={overrideTag.tone} label={overrideTag.label} icon={overrideTag.icon} />}
        />
        <View style={styles.details}>
          <HintText>{t(`kioskOverride.modeHint.${device.kioskOverride}`)}</HintText>
          {isDeviceAgentKioskOverrideInactive(device) ? (
            <HintText tone="warn">{t("kioskOverride.inactive", { mode: t(`kioskOverride.mode.${device.kioskOverride}`) })}</HintText>
          ) : null}
          <InfoRows items={overrideRows} />
          {revoked
            ? (access.canSetKioskOverride ? <HintText>{t("kioskOverride.revokedNote")}</HintText> : null)
            : <HintText>{t("kioskOverride.effectiveHint")}</HintText>}
        </View>
        {canEditOverride ? (
          <ActionRow icon="pencil-outline" label={t("kioskOverride.action")} onPress={() => setOverrideOpen(true)} />
        ) : null}
      </SectionCard>

      {access.canResetLockPassword ? (
        <SectionCard title={t("lockReset.title")}>
          <HintText tone={blocker && blocker !== "pending" ? "warn" : undefined}>
            {blocker ? t(`lockReset.blocked.${blocker}`) : t("lockReset.ready")}
          </HintText>
          {device.latestLockResetCommand ? (
            <DeviceAgentCommandSummary command={device.latestLockResetCommand} kind="lockReset" t={t} showType={false} />
          ) : (
            <HintText>{t("lockReset.none")}</HintText>
          )}
        </SectionCard>
      ) : null}

      {access.canCreateUnlockCode ? (
        <UnlockCodeSheet visible={unlockOpen} device={device} t={t} onDismiss={() => setUnlockOpen(false)} />
      ) : null}

      {canEditOverride ? (
        <KioskOverrideSheet
          visible={overrideOpen}
          device={device}
          t={t}
          onDismiss={() => setOverrideOpen(false)}
          onSaved={(modeChanged) => {
            // 先关弹层再提示：页面的 Snackbar 会被弹层的原生 Modal 压住。
            setOverrideOpen(false);
            onMessage(t(modeChanged ? "kioskOverride.success" : "kioskOverride.successNote"));
          }}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: HB_SPACING.sm },
  details: { gap: 6, paddingHorizontal: HB_SPACING.md, paddingBottom: HB_SPACING.sm },
});
