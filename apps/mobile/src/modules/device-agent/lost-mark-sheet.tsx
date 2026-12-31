// 标记丢失（底部弹层）。打开时先检查：能不能标记、能不能设锁屏 PIN、是不是很可能正在使用、能不能勾自动拍照。
// 防误标：理由、电话、留言、序列号后 4 位、知情确认都要有；很可能正在使用时多勾一项；自动拍照默认不勾，勾了再确认一句。
// 规则与网页端一致，主后台还会再拦一遍（错误码见 DEVICE_AGENT_ERROR_KEYS）。
import { useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { Text, TextInput } from "react-native-paper";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import type { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { useDeviceAgentLostPrecheck, useDeviceAgentMarkLost } from "./hooks";
import { getDeviceAgentAge, resolveDeviceAgentErrorKey } from "./logic";
import { CheckRow, ContactFields, CountedTextField, DangerNote, FieldError, FieldLabel, lostFormStyles, RadioOptions } from "./lost-form";
import {
  buildDeviceAgentMarkLostRequest,
  DEVICE_AGENT_LOST_CONFIRM_CODE_LENGTH,
  DEVICE_AGENT_LOST_NOTE_MAX_LENGTH,
  DEVICE_AGENT_LOST_NOTE_MIN_LENGTH,
  DEVICE_AGENT_LOST_REASON_CODES,
  getDeviceAgentLostAutoPhotoBlocker,
  getDeviceAgentLostUnavailableReason,
  type DeviceAgentMarkLostFormError,
} from "./lost-logic";
import { getDeviceAgentLostNoticeText } from "./lost-notice";
import { DEVICE_AGENT_ERROR_KEYS, formatDeviceAgentAge, formatDeviceAgentTitle } from "./presentation";
import type { DeviceAgentDevice, DeviceAgentLostPrecheck, DeviceAgentLostReasonCode } from "./types";
import { ActionButton, HintText } from "./ui";

type Translate = ReturnType<typeof useAppTranslation>["t"];

export function MarkLostSheet({
  visible,
  device,
  canTakePhoto,
  t,
  onDismiss,
  onSubmitted,
}: {
  visible: boolean;
  device: DeviceAgentDevice;
  canTakePhoto: boolean;
  t: Translate;
  onDismiss: () => void;
  /** 已标记：由调用方关弹层并提示。 */
  onSubmitted: () => void;
}) {
  return (
    <BusinessSheet
      visible={visible}
      title={t("lost.mark.action")}
      subtitle={t("lost.sheet.subtitle", { store: device.storeCode, device: device.serialNumber || formatDeviceAgentTitle(device) })}
      onDismiss={onDismiss}
    >
      {/* 弹层关掉即卸载：下次打开重新检查，填过的内容不保留。 */}
      <MarkLostForm device={device} canTakePhoto={canTakePhoto} t={t} onSubmitted={onSubmitted} />
    </BusinessSheet>
  );
}

function MarkLostForm({
  device,
  canTakePhoto,
  t,
  onSubmitted,
}: {
  device: DeviceAgentDevice;
  canTakePhoto: boolean;
  t: Translate;
  onSubmitted: () => void;
}) {
  const precheckQuery = useDeviceAgentLostPrecheck(device.deviceId);
  const markLost = useDeviceAgentMarkLost(device.deviceId);
  const [reasonCode, setReasonCode] = useState<DeviceAgentLostReasonCode | null>(null);
  const [note, setNote] = useState("");
  // null = 人还没动过：显示策略里设的默认电话和留言，留言跟着理由换；动过就只认人填的。
  const [phoneInput, setPhoneInput] = useState<string | null>(null);
  const [messageInput, setMessageInput] = useState<string | null>(null);
  const [autoPhoto, setAutoPhoto] = useState(false);
  const [acknowledgedAutoPhoto, setAcknowledgedAutoPhoto] = useState(false);
  const [confirmCode, setConfirmCode] = useState("");
  const [acknowledgedInStore, setAcknowledgedInStore] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [errors, setErrors] = useState<DeviceAgentMarkLostFormError[]>([]);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const precheck = precheckQuery.data ?? null;
  // 检查没通过（含检查本身失败）不能提交：红字提醒必须先让人看到。
  const canSubmit = precheck !== null && precheck.canMarkLost && !precheckQuery.isFetching;
  const autoPhotoBlocker = getDeviceAgentLostAutoPhotoBlocker({ canTakePhoto, reasonCode, precheck });
  const autoPhotoChecked = autoPhoto && autoPhotoBlocker === null;
  const bySerial = precheck?.confirmCodeSource !== "DEVICE_ID";
  const noticeText = precheck ? getDeviceAgentLostNoticeText(precheck.notice, reasonCode) : null;
  const phone = phoneInput ?? precheck?.notice.contactPhone ?? "";
  const message = messageInput ?? noticeText?.message ?? "";

  const clearErrors = (...items: DeviceAgentMarkLostFormError[]) => {
    setErrors((current) => (current.some((error) => items.includes(error)) ? current.filter((error) => !items.includes(error)) : current));
  };
  const errorText = (error: DeviceAgentMarkLostFormError) =>
    errors.includes(error)
      ? t(`lost.sheet.errors.${error}`, { min: DEVICE_AGENT_LOST_NOTE_MIN_LENGTH, max: DEVICE_AGENT_LOST_NOTE_MAX_LENGTH })
      : null;

  const submit = async () => {
    if (!precheck) return;
    const result = buildDeviceAgentMarkLostRequest(
      { reasonCode, reasonNote: note, contactPhone: phone, message, autoPhoto, acknowledgedAutoPhoto, confirmCode, acknowledged, acknowledgedInStore },
      { device, precheck, canTakePhoto },
    );
    if (!result.ok) {
      setErrors(result.errors);
      return;
    }
    setErrors([]);
    setSubmitError(null);
    try {
      await markLost.mutateAsync(result.request);
      onSubmitted();
    } catch (error) {
      // 失败后 hooks 会重查设备行和检查结果（例如平板刚回到门店网络，要多勾一项）；这里按错误码给提示。
      setSubmitError(t(resolveDeviceAgentErrorKey(error, "deviceAgent:lost.mark.failed", DEVICE_AGENT_ERROR_KEYS)));
    }
  };

  const noteRequired = reasonCode === "OTHER";
  const reasonError = errorText("reasonRequired");
  const confirmError = errorText("confirmCodeInvalid");
  const confirmLabel = t(bySerial ? "lost.sheet.confirmSerial" : "lost.sheet.confirmDeviceId");

  return (
    <View style={lostFormStyles.body}>
      <Text style={lostFormStyles.intro}>{t("lost.sheet.intro")}</Text>

      <View style={styles.precheck}>
        {precheckQuery.isLoading ? (
          <View style={styles.checkingRow}>
            <ActivityIndicator size="small" color={HB_COLORS.action} />
            <HintText>{t("lost.sheet.checking")}</HintText>
          </View>
        ) : precheckQuery.isError || !precheck ? (
          <View style={styles.checkingRow}>
            <View style={styles.flex}>
              <HintText tone="danger">{t("lost.sheet.precheckFailed")}</HintText>
            </View>
            <Pressable accessibilityRole="button" onPress={() => void precheckQuery.refetch()} hitSlop={8}>
              <Text style={styles.link}>{t("lost.sheet.retry")}</Text>
            </Pressable>
          </View>
        ) : (
          <PrecheckSummary precheck={precheck} notReturned={reasonCode === "NOT_RETURNED"} t={t} />
        )}
      </View>

      <FieldLabel>{t("lost.sheet.reason")}</FieldLabel>
      <RadioOptions
        options={DEVICE_AGENT_LOST_REASON_CODES.map((value) => ({
          value,
          label: t(`lost.reasons.${value}`),
          hint: value === "NOT_RETURNED" ? t("lost.sheet.notReturnedHint") : undefined,
        }))}
        value={reasonCode}
        onChange={(value) => {
          setReasonCode(value);
          // 只有「其它」要求至少 10 个字：换成别的理由就不再提示太短。
          clearErrors("reasonRequired", "noteTooShort");
        }}
      />
      {reasonError ? <FieldError>{reasonError}</FieldError> : null}

      <CountedTextField
        label={t(noteRequired ? "lost.sheet.note" : "lost.sheet.noteOptional")}
        value={note}
        maxLength={DEVICE_AGENT_LOST_NOTE_MAX_LENGTH}
        placeholder={t("lost.sheet.notePlaceholder")}
        error={errorText("noteTooShort") ?? errorText("noteTooLong")}
        hint={noteRequired ? t("lost.sheet.noteRequiredHint", { min: DEVICE_AGENT_LOST_NOTE_MIN_LENGTH }) : null}
        countText={t("lost.sheet.count", { count: note.trim().length, max: DEVICE_AGENT_LOST_NOTE_MAX_LENGTH })}
        onChange={(value) => {
          setNote(value);
          clearErrors("noteTooShort", "noteTooLong");
        }}
      />

      <ContactFields
        phone={phone}
        message={message}
        messageHint={noticeText ? t("lost.sheet.titleHint", { titleEn: noticeText.titleEn, titleZh: noticeText.titleZh }) : undefined}
        errors={errors}
        t={t}
        onPhoneChange={(value) => {
          setPhoneInput(value);
          clearErrors("phoneRequired", "phoneInvalid");
        }}
        onMessageChange={(value) => {
          setMessageInput(value);
          clearErrors("messageRequired", "messageTooLong");
        }}
      />

      <View style={styles.autoPhoto}>
        <CheckRow
          label={t("lost.sheet.autoPhoto")}
          checked={autoPhotoChecked}
          disabled={autoPhotoBlocker !== null}
          onToggle={() => {
            setAutoPhoto((value) => !value);
            // 再勾上要重新确认，不沿用上一次的。
            setAcknowledgedAutoPhoto(false);
            clearErrors("autoPhotoAcknowledgeRequired");
          }}
        />
        <HintText>{t(autoPhotoBlocker ? `lost.sheet.autoPhotoBlocked.${autoPhotoBlocker}` : "lost.sheet.autoPhotoHint")}</HintText>
        {autoPhotoChecked ? (
          <CheckRow
            label={t("lost.sheet.autoPhotoAcknowledge")}
            checked={acknowledgedAutoPhoto}
            onToggle={() => {
              setAcknowledgedAutoPhoto((value) => !value);
              clearErrors("autoPhotoAcknowledgeRequired");
            }}
          />
        ) : null}
        {autoPhotoChecked && errors.includes("autoPhotoAcknowledgeRequired") ? (
          <FieldError>{errorText("autoPhotoAcknowledgeRequired")}</FieldError>
        ) : null}
      </View>

      <FieldLabel>{confirmLabel}</FieldLabel>
      <TextInput
        mode="outlined"
        value={confirmCode}
        onChangeText={(value) => {
          setConfirmCode(value);
          clearErrors("confirmCodeInvalid");
        }}
        autoCapitalize={bySerial ? "characters" : "none"}
        autoCorrect={false}
        autoComplete="off"
        maxLength={DEVICE_AGENT_LOST_CONFIRM_CODE_LENGTH}
        error={Boolean(confirmError)}
        accessibilityLabel={confirmLabel}
      />
      {confirmError ? <FieldError>{confirmError}</FieldError> : null}
      <HintText>
        {bySerial
          ? t("lost.sheet.confirmSerialHint", { value: device.serialNumber || "—" })
          : t("lost.sheet.confirmDeviceIdHint", { value: device.deviceId })}
      </HintText>

      {precheck?.likelyInUse ? (
        <>
          <CheckRow
            strong
            label={t("lost.sheet.inStoreAcknowledge")}
            checked={acknowledgedInStore}
            onToggle={() => {
              setAcknowledgedInStore((value) => !value);
              clearErrors("inStoreAcknowledgeRequired");
            }}
          />
          {errors.includes("inStoreAcknowledgeRequired") ? <FieldError>{errorText("inStoreAcknowledgeRequired")}</FieldError> : null}
        </>
      ) : null}
      <CheckRow
        label={t("lost.sheet.acknowledge")}
        checked={acknowledged}
        onToggle={() => {
          setAcknowledged((value) => !value);
          clearErrors("acknowledgeRequired");
        }}
      />
      {errors.includes("acknowledgeRequired") ? <FieldError>{errorText("acknowledgeRequired")}</FieldError> : null}

      {submitError ? <HintText tone="danger">{submitError}</HintText> : null}
      <ActionButton
        label={t("lost.sheet.submit")}
        icon="map-marker-alert-outline"
        variant="danger"
        disabled={!canSubmit}
        loading={markLost.isPending}
        onPress={() => void submit()}
      />
    </View>
  );
}

/** 检查结果：不能标记的原因；能标记时写最近联系、在不在门店，以及两条红字（很可能正在使用、设不了 PIN）。 */
function PrecheckSummary({ precheck, notReturned, t }: { precheck: DeviceAgentLostPrecheck; notReturned: boolean; t: Translate }) {
  if (!precheck.canMarkLost) {
    return <HintText tone="danger">{t(`lost.unavailable.${getDeviceAgentLostUnavailableReason(precheck.unavailableReason)}`)}</HintText>;
  }
  return (
    <View style={styles.precheckLines}>
      <Text style={styles.contact}>
        {t("lost.sheet.lastContact", { age: formatDeviceAgentAge(getDeviceAgentAge(precheck.lastContactAtUtc), t) })}
      </Text>
      {precheck.likelyInUse
        ? <DangerNote>{t("lost.sheet.likelyInUse")}</DangerNote>
        : <HintText>{t(`lost.sheet.network.${precheck.network}`)}</HintText>}
      {precheck.canSetPin ? null : (
        <DangerNote>{t(notReturned ? "lost.sheet.cannotSetPinNotReturned" : "lost.sheet.cannotSetPin")}</DangerNote>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  precheck: {
    marginTop: HB_SPACING.xxs,
    padding: HB_SPACING.sm,
    borderRadius: HB_RADIUS.control,
    backgroundColor: HB_COLORS.surfaceMuted,
  },
  precheckLines: { gap: 6 },
  checkingRow: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs },
  link: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.action },
  contact: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.textPrimary },
  autoPhoto: { marginTop: HB_SPACING.xs },
});
