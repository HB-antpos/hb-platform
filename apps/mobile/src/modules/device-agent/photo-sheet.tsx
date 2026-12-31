// 远程拍照（底部弹层）：系统 Alert 填不了理由，所以照 unlock-code-sheet 用底部弹层。
// 打开时先做拍照前检查（能不能拍、24 小时内还剩几次、有没有指令在等、平板在不在门店），检查通过、选了理由、
// 勾了知情确认才能下指令。规则与网页端确认框一致，主后台还会再拦一遍（错误码见 DEVICE_AGENT_ERROR_KEYS）。
import { useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { HelperText, Icon, Text, TextInput } from "react-native-paper";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import type { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { useDeviceAgentPhotoPrecheck, useDeviceAgentTakePhoto } from "./hooks";
import {
  buildDeviceAgentPhotoRequest,
  DEVICE_AGENT_PHOTO_NOTE_MAX_LENGTH,
  DEVICE_AGENT_PHOTO_NOTE_MIN_LENGTH,
  DEVICE_AGENT_PHOTO_REASON_CODES,
  getDeviceAgentCommandDelivery,
  getDeviceAgentPhotoPrecheckBlocker,
  getDeviceAgentPhotoUnavailableReason,
  resolveDeviceAgentErrorKey,
  type DeviceAgentPhotoFormError,
} from "./logic";
import { DEVICE_AGENT_ERROR_KEYS, formatDeviceAgentDateTime, formatDeviceAgentTitle } from "./presentation";
import type { DeviceAgentDevice, DeviceAgentPhotoPrecheck, DeviceAgentPhotoReasonCode } from "./types";
import { ActionButton, HintText } from "./ui";

type Translate = ReturnType<typeof useAppTranslation>["t"];

export function TakePhotoSheet({
  visible,
  device,
  t,
  onDismiss,
  onSubmitted,
}: {
  visible: boolean;
  device: DeviceAgentDevice;
  t: Translate;
  onDismiss: () => void;
  /** 指令已下达：由调用方关弹层并提示。 */
  onSubmitted: () => void;
}) {
  const name = device.serialNumber || formatDeviceAgentTitle(device);
  return (
    <BusinessSheet
      visible={visible}
      title={t("photo.title")}
      subtitle={t("photo.sheet.subtitle", { store: device.storeCode, device: name })}
      onDismiss={onDismiss}
    >
      {/* 弹层关掉即卸载：下次打开重新检查，填过的理由不保留。 */}
      <TakePhotoForm device={device} t={t} onSubmitted={onSubmitted} />
    </BusinessSheet>
  );
}

function TakePhotoForm({ device, t, onSubmitted }: { device: DeviceAgentDevice; t: Translate; onSubmitted: () => void }) {
  const precheckQuery = useDeviceAgentPhotoPrecheck(device.deviceId, true);
  const takePhoto = useDeviceAgentTakePhoto(device.deviceId);
  const [reasonCode, setReasonCode] = useState<DeviceAgentPhotoReasonCode | null>(null);
  const [note, setNote] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [errors, setErrors] = useState<DeviceAgentPhotoFormError[]>([]);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const precheck = precheckQuery.data ?? null;
  const blocker = precheck ? getDeviceAgentPhotoPrecheckBlocker(precheck) : null;
  const delivery = getDeviceAgentCommandDelivery(device.lastHeartbeat?.wakeChannel);
  // 检查没通过（含检查本身失败）不能提交：不在门店的红字提醒必须先让人看到。
  const canSubmit = precheck !== null && blocker === null && !precheckQuery.isFetching;

  const clearError = (error: DeviceAgentPhotoFormError) => {
    if (errors.includes(error)) setErrors((current) => current.filter((item) => item !== error));
  };

  const submit = async () => {
    const result = buildDeviceAgentPhotoRequest({ reasonCode, reasonNote: note, acknowledged });
    if (!result.ok) {
      setErrors(result.errors);
      return;
    }
    setErrors([]);
    setSubmitError(null);
    try {
      await takePhoto.mutateAsync(result.request);
      onSubmitted();
    } catch (error) {
      // 失败后 hooks 会重读设备行和检查结果（次数、是否在等随之更新）；这里按错误码给提示。
      setSubmitError(t(resolveDeviceAgentErrorKey(error, "deviceAgent:photo.failed", DEVICE_AGENT_ERROR_KEYS)));
    }
  };

  const noteLength = note.trim().length;
  const noteRequired = reasonCode === "OTHER";

  return (
    <View style={styles.body}>
      <Text style={styles.intro}>{t("photo.sheet.intro")}</Text>
      <HintText>{t(delivery === "instant" ? "photo.sheet.deliveryInstant" : "photo.sheet.deliveryNextSync")}</HintText>

      <View style={styles.precheck}>
        {precheckQuery.isLoading ? (
          <View style={styles.checkingRow}>
            <ActivityIndicator size="small" color={HB_COLORS.action} />
            <HintText>{t("photo.sheet.checking")}</HintText>
          </View>
        ) : precheckQuery.isError || !precheck ? (
          <View style={styles.checkingRow}>
            <View style={styles.flex}>
              <HintText tone="danger">{t("photo.sheet.precheckFailed")}</HintText>
            </View>
            <Pressable accessibilityRole="button" onPress={() => void precheckQuery.refetch()} hitSlop={8}>
              <Text style={styles.link}>{t("photo.sheet.retry")}</Text>
            </Pressable>
          </View>
        ) : (
          <PrecheckSummary precheck={precheck} t={t} />
        )}
      </View>

      <Text style={styles.label}>{t("photo.sheet.reason")}</Text>
      <View style={styles.options} accessibilityRole="radiogroup">
        {DEVICE_AGENT_PHOTO_REASON_CODES.map((option) => {
          const selected = option === reasonCode;
          return (
            <Pressable
              key={option}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              onPress={() => {
                setReasonCode(option);
                clearError("reasonRequired");
                // 只有「其它」要求至少 10 个字：换成别的理由就不再提示太短。
                if (option !== "OTHER") clearError("noteTooShort");
              }}
              style={({ pressed }) => [styles.option, selected && styles.optionSelected, pressed && styles.pressed]}
            >
              <Icon source={selected ? "radiobox-marked" : "radiobox-blank"} size={20} color={selected ? HB_COLORS.action : HB_COLORS.textSecondary} />
              <Text style={[styles.optionText, selected && styles.optionTextSelected]}>{t(`photo.reasons.${option}`)}</Text>
            </Pressable>
          );
        })}
      </View>
      {errors.includes("reasonRequired") ? <HelperText type="error" visible padding="none">{t("photo.sheet.errors.reasonRequired")}</HelperText> : null}

      {/* 说明：选「其它」时必填（至少 10 个字），其余理由选填（例如报警事件号）；任何时候最多 200 字。与网页端一致。 */}
      <Text style={styles.label}>{t(noteRequired ? "photo.sheet.note" : "photo.sheet.noteOptional")}</Text>
      <TextInput
        mode="outlined"
        value={note}
        onChangeText={(value) => {
          setNote(value);
          clearError("noteTooShort");
          clearError("noteTooLong");
        }}
        placeholder={t("photo.sheet.notePlaceholder")}
        multiline
        maxLength={DEVICE_AGENT_PHOTO_NOTE_MAX_LENGTH}
        error={errors.includes("noteTooShort") || errors.includes("noteTooLong")}
        accessibilityLabel={t(noteRequired ? "photo.sheet.note" : "photo.sheet.noteOptional")}
        contentStyle={styles.noteInput}
      />
      <View style={styles.noteMeta}>
        <View style={styles.flex}>
          {errors.includes("noteTooShort") ? (
            <HelperText type="error" visible padding="none">
              {t("photo.sheet.errors.noteTooShort", { min: DEVICE_AGENT_PHOTO_NOTE_MIN_LENGTH })}
            </HelperText>
          ) : errors.includes("noteTooLong") ? (
            <HelperText type="error" visible padding="none">
              {t("photo.sheet.errors.noteTooLong", { max: DEVICE_AGENT_PHOTO_NOTE_MAX_LENGTH })}
            </HelperText>
          ) : noteRequired ? (
            <HintText>{t("photo.sheet.noteRequiredHint", { min: DEVICE_AGENT_PHOTO_NOTE_MIN_LENGTH })}</HintText>
          ) : null}
        </View>
        <Text style={styles.counter}>{t("photo.sheet.noteCount", { count: noteLength, max: DEVICE_AGENT_PHOTO_NOTE_MAX_LENGTH })}</Text>
      </View>

      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: acknowledged }}
        onPress={() => {
          setAcknowledged((value) => !value);
          clearError("acknowledgeRequired");
        }}
        style={({ pressed }) => [styles.acknowledge, pressed && styles.pressed]}
      >
        <Icon
          source={acknowledged ? "checkbox-marked" : "checkbox-blank-outline"}
          size={22}
          color={acknowledged ? HB_COLORS.action : HB_COLORS.textSecondary}
        />
        <Text style={styles.acknowledgeText}>{t("photo.sheet.acknowledge")}</Text>
      </Pressable>
      {errors.includes("acknowledgeRequired") ? (
        <HelperText type="error" visible padding="none">{t("photo.sheet.errors.acknowledgeRequired")}</HelperText>
      ) : null}

      {submitError ? <HintText tone="danger">{submitError}</HintText> : null}
      <ActionButton
        label={t("photo.sheet.submit")}
        icon="camera-outline"
        variant="primary"
        disabled={!canSubmit}
        loading={takePhoto.isPending}
        onPress={() => void submit()}
      />
    </View>
  );
}

/** 检查结果：不能拍的原因；能拍时写剩余次数、是否有指令在等，以及平板在不在门店（不在时红字提醒）。 */
function PrecheckSummary({ precheck, t }: { precheck: DeviceAgentPhotoPrecheck; t: Translate }) {
  if (!precheck.canTakePhoto) {
    return <HintText tone="danger">{t(`photo.unavailable.${getDeviceAgentPhotoUnavailableReason(precheck.unavailableReason)}`)}</HintText>;
  }
  const quotaText = precheck.quotaRemaining > 0
    ? t("photo.sheet.quota", { remaining: precheck.quotaRemaining, limit: precheck.quotaLimit })
    : precheck.quotaNextSlotAtUtc
      ? t("photo.sheet.quotaExhausted", { limit: precheck.quotaLimit, at: formatDeviceAgentDateTime(precheck.quotaNextSlotAtUtc) })
      : t("photo.sheet.quotaExhaustedNoTime", { limit: precheck.quotaLimit });
  return (
    <View style={styles.precheckLines}>
      <Text style={[styles.quota, precheck.quotaRemaining <= 0 && styles.danger]}>{quotaText}</Text>
      {precheck.commandPending ? <HintText tone="warn">{t("photo.sheet.commandPending")}</HintText> : null}
      {precheck.network === "AWAY" ? (
        <View style={styles.awayBox} accessible accessibilityRole="alert">
          <Icon source="alert-circle-outline" size={18} color={HB_COLORS.danger} />
          <Text style={styles.awayText}>{t("photo.sheet.networkAway")}</Text>
        </View>
      ) : null}
      {precheck.network === "UNKNOWN" ? <HintText>{t("photo.sheet.networkUnknown")}</HintText> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.72 },
  flex: { flex: 1 },
  body: { gap: HB_SPACING.xs, paddingBottom: HB_SPACING.sm },
  intro: { fontSize: 14, lineHeight: 21, color: HB_COLORS.textPrimary },
  precheck: {
    marginTop: HB_SPACING.xxs,
    padding: HB_SPACING.sm,
    borderRadius: HB_RADIUS.control,
    backgroundColor: HB_COLORS.surfaceMuted,
  },
  precheckLines: { gap: 6 },
  checkingRow: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs },
  link: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.action },
  quota: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.textPrimary },
  danger: { color: HB_COLORS.danger },
  awayBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
    padding: HB_SPACING.xs,
    borderRadius: HB_RADIUS.control,
    backgroundColor: "#FEE4E2",
  },
  awayText: { flex: 1, fontSize: 13, lineHeight: 19, fontWeight: "600", color: HB_COLORS.danger },
  label: { marginTop: HB_SPACING.xs, fontSize: 13, lineHeight: 18, fontWeight: "600", color: HB_COLORS.textPrimary },
  options: { gap: HB_SPACING.xxs },
  option: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xs,
    paddingHorizontal: HB_SPACING.sm,
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    borderRadius: HB_RADIUS.control,
    backgroundColor: HB_COLORS.white,
  },
  optionSelected: { borderWidth: 1.5, borderColor: HB_COLORS.action, backgroundColor: "#EAF2FF" },
  optionText: { flex: 1, fontSize: 14, lineHeight: 20, color: HB_COLORS.textPrimary },
  optionTextSelected: { color: HB_COLORS.action, fontWeight: "700" },
  noteInput: { minHeight: 72, fontSize: 14, lineHeight: 20 },
  noteMeta: { flexDirection: "row", alignItems: "flex-start", gap: HB_SPACING.xs },
  counter: { fontSize: 12, lineHeight: 18, color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  acknowledge: {
    marginTop: HB_SPACING.xs,
    minHeight: 44,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: HB_SPACING.xs,
    paddingVertical: HB_SPACING.xxs,
  },
  acknowledgeText: { flex: 1, fontSize: 14, lineHeight: 21, color: HB_COLORS.textPrimary },
});
