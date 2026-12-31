// 本机锁机设置（底部弹层）：三选一（跟随策略 / 强制锁机 / 强制不锁）+ 选填备注（≤200 字）→ 系统 Alert 确认 → 保存。
// 写法照 unlock-code-sheet / photo-sheet：弹层关掉即卸载，下次打开从当前设置重新选；规则与网页端平板详情一致：
// 备注框每次从空开始（填的是「这次修改」的备注），没改动（见 buildDeviceAgentKioskOverrideRequest）不能保存。
// 确认用系统 Alert：原生弹窗盖得住 BusinessSheet 的原生 Modal（Paper 的确认框 / Snackbar 会被压在下面）。
// 权限 Manage（与应答码同一个码），调用方只在有权限且平板没吊销时打开；主后台还会再拦一遍。
import { useState } from "react";
import { Alert, Pressable, StyleSheet, View } from "react-native";
import { HelperText, Icon, Text, TextInput } from "react-native-paper";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import type { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { useDeviceAgentSetKioskOverride } from "./hooks";
import {
  buildDeviceAgentKioskOverrideRequest,
  DEVICE_AGENT_KIOSK_OVERRIDE_MODES,
  DEVICE_AGENT_KIOSK_OVERRIDE_NOTE_MAX_LENGTH,
  getDeviceAgentErrorCode,
  resolveDeviceAgentErrorKey,
} from "./logic";
import { DEVICE_AGENT_ERROR_KEYS, formatDeviceAgentTitle } from "./presentation";
import type { DeviceAgentDevice, DeviceAgentKioskOverrideMode, DeviceAgentKioskOverrideRequest } from "./types";
import { ActionButton, HintText } from "./ui";

type Translate = ReturnType<typeof useAppTranslation>["t"];

export function KioskOverrideSheet({
  visible,
  device,
  t,
  onDismiss,
  onSaved,
}: {
  visible: boolean;
  device: DeviceAgentDevice;
  t: Translate;
  onDismiss: () => void;
  /** 已保存：由调用方关弹层并提示（modeChanged = false 表示只改了备注）。 */
  onSaved: (modeChanged: boolean) => void;
}) {
  const name = device.serialNumber || formatDeviceAgentTitle(device);
  return (
    <BusinessSheet
      visible={visible}
      title={t("kioskOverride.title")}
      subtitle={t("kioskOverride.sheet.subtitle", { store: device.storeCode, device: name })}
      onDismiss={onDismiss}
    >
      <KioskOverrideForm device={device} t={t} onSaved={onSaved} />
    </BusinessSheet>
  );
}

function KioskOverrideForm({
  device,
  t,
  onSaved,
}: {
  device: DeviceAgentDevice;
  t: Translate;
  onSaved: (modeChanged: boolean) => void;
}) {
  const save = useDeviceAgentSetKioskOverride(device.deviceId);
  const [mode, setMode] = useState<DeviceAgentKioskOverrideMode>(device.kioskOverride);
  // 备注从空开始：主后台每次保存整体替换备注，换了模式不填就清掉旧备注（不让过时的说明跟着新设置）。
  const [note, setNote] = useState("");
  const [submitError, setSubmitError] = useState<string | null>(null);

  const form = buildDeviceAgentKioskOverrideRequest(device, { mode, note });
  const policyOff = device.kioskEffectiveSource === "policyOff";
  const canSave = form.ok && form.changed && !save.isPending;
  const name = device.serialNumber || formatDeviceAgentTitle(device);

  const submit = (request: DeviceAgentKioskOverrideRequest, modeChanged: boolean) => {
    setSubmitError(null);
    save.mutate(request, {
      onSuccess: () => onSaved(modeChanged),
      // 失败后 hooks 会重读列表（刚被吊销、别人刚改过）。设置 / 备注不合规单独提示（同应答码弹层），
      // 其余按错误码（含可重试的 DEVICE_AGENT_KIOSK_OVERRIDE_SAVE_FAILED），最后回退到通用失败。
      onError: (error) =>
        setSubmitError(
          getDeviceAgentErrorCode(error) === "DEVICE_AGENT_INVALID_REQUEST"
            ? t("kioskOverride.invalidRequest")
            : t(resolveDeviceAgentErrorKey(error, "deviceAgent:kioskOverride.failed", DEVICE_AGENT_ERROR_KEYS)),
        ),
    });
  };

  // 保存前确认：说清从什么改成什么、多久生效；强制锁机要提醒锁上后店里得向总部要应答码。
  const confirmSave = () => {
    if (!form.ok || !form.changed || save.isPending) return;
    const { request, modeChanged } = form;
    const lines = modeChanged
      ? [
        t("kioskOverride.confirmContent", {
          store: device.storeCode,
          device: name,
          from: t(`kioskOverride.mode.${device.kioskOverride}`),
          to: t(`kioskOverride.mode.${request.mode}`),
        }),
        request.note ? t("kioskOverride.confirmNoteLine", { note: request.note }) : null,
        t(`kioskOverride.confirmEffect.${request.mode}`),
        // 平板正用应答码「解除锁机」（最长 24 小时）或崩溃自救解除了锁机时，改成强制锁机不会让它马上锁上。
        request.mode === "lock" && device.kioskState === "SUSPENDED" ? t("kioskOverride.confirmSuspended") : null,
        request.mode === "lock" && device.kioskState === "SELF_RELEASED" ? t("kioskOverride.confirmSelfReleased") : null,
        policyOff ? t("kioskOverride.policyOffHint") : null,
      ]
      : [
        t("kioskOverride.confirmNoteOnly", { store: device.storeCode, device: name, mode: t(`kioskOverride.mode.${request.mode}`) }),
        request.note ? t("kioskOverride.confirmNoteLine", { note: request.note }) : null,
      ];
    Alert.alert(t("kioskOverride.confirmTitle"), lines.filter(Boolean).join("\n\n"), [
      { text: t("actions.cancel"), style: "cancel" },
      { text: t("kioskOverride.confirmOk"), onPress: () => submit(request, modeChanged) },
    ]);
  };

  return (
    <View style={styles.body}>
      <Text style={styles.intro}>{t("kioskOverride.sheet.intro")}</Text>
      {policyOff ? <HintText tone="warn">{t("kioskOverride.policyOffHint")}</HintText> : null}

      <Text style={styles.label}>{t("kioskOverride.sheet.modeLabel")}</Text>
      <View style={styles.options} accessibilityRole="radiogroup">
        {DEVICE_AGENT_KIOSK_OVERRIDE_MODES.map((option) => {
          const selected = option === mode;
          const current = option === device.kioskOverride;
          return (
            <Pressable
              key={option}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              onPress={() => {
                setMode(option);
                setSubmitError(null);
              }}
              style={({ pressed }) => [styles.option, selected && styles.optionSelected, pressed && styles.pressed]}
            >
              <Icon
                source={selected ? "radiobox-marked" : "radiobox-blank"}
                size={20}
                color={selected ? HB_COLORS.action : HB_COLORS.textSecondary}
              />
              <View style={styles.optionBody}>
                <View style={styles.optionTitleRow}>
                  <Text style={[styles.optionText, selected && styles.optionTextSelected]}>{t(`kioskOverride.mode.${option}`)}</Text>
                  {current ? <Text style={styles.current}>{t("kioskOverride.sheet.current")}</Text> : null}
                </View>
                <Text style={styles.optionHint}>{t(`kioskOverride.modeHint.${option}`)}</Text>
              </View>
            </Pressable>
          );
        })}
      </View>

      <Text style={styles.label}>{t("kioskOverride.sheet.noteLabel")}</Text>
      <TextInput
        mode="outlined"
        value={note}
        onChangeText={(value) => {
          setNote(value);
          setSubmitError(null);
        }}
        placeholder={t("kioskOverride.sheet.notePlaceholder")}
        multiline
        maxLength={DEVICE_AGENT_KIOSK_OVERRIDE_NOTE_MAX_LENGTH}
        error={!form.ok}
        accessibilityLabel={t("kioskOverride.sheet.noteLabel")}
        contentStyle={styles.noteInput}
      />
      <View style={styles.noteMeta}>
        <View style={styles.flex}>
          {!form.ok ? (
            <HelperText type="error" visible padding="none">
              {t("kioskOverride.sheet.noteTooLong", { max: DEVICE_AGENT_KIOSK_OVERRIDE_NOTE_MAX_LENGTH })}
            </HelperText>
          ) : form.changed ? null : (
            // 保存按钮灰着时说明原因：和当前设置一样，没有要保存的。
            <HintText>{t("kioskOverride.sheet.unchanged")}</HintText>
          )}
        </View>
        <Text style={styles.counter}>
          {t("kioskOverride.sheet.noteCount", { count: note.trim().length, max: DEVICE_AGENT_KIOSK_OVERRIDE_NOTE_MAX_LENGTH })}
        </Text>
      </View>

      {submitError ? <HintText tone="danger">{submitError}</HintText> : null}
      <ActionButton
        label={t("kioskOverride.sheet.save")}
        icon="content-save-outline"
        variant="primary"
        disabled={!canSave}
        loading={save.isPending}
        onPress={confirmSave}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.72 },
  flex: { flex: 1 },
  body: { gap: HB_SPACING.xs, paddingBottom: HB_SPACING.sm },
  intro: { fontSize: 14, lineHeight: 21, color: HB_COLORS.textPrimary },
  label: { marginTop: HB_SPACING.xs, fontSize: 13, lineHeight: 18, fontWeight: "600", color: HB_COLORS.textPrimary },
  options: { gap: HB_SPACING.xxs },
  option: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: HB_SPACING.xs,
    paddingHorizontal: HB_SPACING.sm,
    paddingVertical: HB_SPACING.xs,
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    borderRadius: HB_RADIUS.control,
    backgroundColor: HB_COLORS.white,
  },
  optionSelected: { borderWidth: 1.5, borderColor: HB_COLORS.action, backgroundColor: "#EAF2FF" },
  optionBody: { flex: 1, gap: 2 },
  optionTitleRow: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs },
  optionText: { flexShrink: 1, fontSize: 14, lineHeight: 20, color: HB_COLORS.textPrimary },
  optionTextSelected: { color: HB_COLORS.action, fontWeight: "700" },
  optionHint: { fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary },
  current: {
    paddingHorizontal: 6,
    borderRadius: 4,
    overflow: "hidden",
    fontSize: 11.5,
    lineHeight: 17,
    color: HB_COLORS.textSecondary,
    backgroundColor: HB_COLORS.surfaceMuted,
  },
  noteInput: { minHeight: 72, fontSize: 14, lineHeight: 20 },
  noteMeta: { flexDirection: "row", alignItems: "flex-start", gap: HB_SPACING.xs },
  counter: { fontSize: 12, lineHeight: 18, color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
});
