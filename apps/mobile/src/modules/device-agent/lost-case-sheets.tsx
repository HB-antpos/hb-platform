// 丢失案件的两个小弹层：改锁屏留言与电话、已找回 / 误标。
import { useState } from "react";
import { View } from "react-native";
import { Text } from "react-native-paper";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import type { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { useDeviceAgentEditLostCase, useDeviceAgentLostFound } from "./hooks";
import { resolveDeviceAgentErrorKey } from "./logic";
import { ContactFields, CountedTextField, FieldError, FieldLabel, lostFormStyles, RadioOptions } from "./lost-form";
import {
  buildDeviceAgentEditLostCaseRequest,
  buildDeviceAgentLostFoundRequest,
  DEVICE_AGENT_LOST_FOUND_REASONS,
  DEVICE_AGENT_LOST_NOTE_MAX_LENGTH,
  type DeviceAgentLostContactError,
  type DeviceAgentLostFoundFormError,
} from "./lost-logic";
import { DEVICE_AGENT_ERROR_KEYS } from "./presentation";
import type { DeviceAgentLostCase, DeviceAgentLostFoundReason } from "./types";
import { ActionButton, HintText } from "./ui";

type Translate = ReturnType<typeof useAppTranslation>["t"];

interface LostCaseSheetProps {
  visible: boolean;
  deviceId: string;
  lostCase: DeviceAgentLostCase;
  t: Translate;
  onDismiss: () => void;
  /** 已提交：由调用方关弹层并提示。 */
  onSubmitted: () => void;
}

export function EditLostCaseSheet({ visible, onDismiss, ...form }: LostCaseSheetProps) {
  return (
    <BusinessSheet visible={visible} title={form.t("lost.edit.title")} onDismiss={onDismiss}>
      <EditLostCaseForm {...form} />
    </BusinessSheet>
  );
}

function EditLostCaseForm({ deviceId, lostCase, t, onSubmitted }: Omit<LostCaseSheetProps, "visible" | "onDismiss">) {
  const edit = useDeviceAgentEditLostCase(deviceId, lostCase.caseId);
  // 只取打开那一刻的内容：后台重读案件时不能把正在改的字冲掉。
  const [initial] = useState({ contactPhone: lostCase.contactPhone, message: lostCase.message });
  const [phone, setPhone] = useState(initial.contactPhone);
  const [message, setMessage] = useState(initial.message);
  const [errors, setErrors] = useState<DeviceAgentLostContactError[]>([]);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const form = buildDeviceAgentEditLostCaseRequest({ contactPhone: phone, message }, initial);
  // 没改动不让存（每存一次平板都要重新同步）；填错了仍可点，点了才显示哪里不对。
  const unchanged = form.ok && !form.changed;

  const submit = async () => {
    if (!form.ok) {
      setErrors(form.errors);
      return;
    }
    setSubmitError(null);
    try {
      await edit.mutateAsync(form.request);
      onSubmitted();
    } catch (error) {
      setSubmitError(t(resolveDeviceAgentErrorKey(error, "deviceAgent:lost.edit.failed", DEVICE_AGENT_ERROR_KEYS)));
    }
  };

  return (
    <View style={lostFormStyles.body}>
      <Text style={lostFormStyles.intro}>{t("lost.edit.intro")}</Text>
      <ContactFields
        phone={phone}
        message={message}
        errors={errors}
        t={t}
        onPhoneChange={(value) => {
          setPhone(value);
          setErrors((current) => current.filter((error) => error !== "phoneRequired" && error !== "phoneInvalid"));
        }}
        onMessageChange={(value) => {
          setMessage(value);
          setErrors((current) => current.filter((error) => error !== "messageRequired" && error !== "messageTooLong"));
        }}
      />
      {submitError ? <HintText tone="danger">{submitError}</HintText> : null}
      <ActionButton label={t("lost.edit.save")} variant="primary" disabled={unchanged} loading={edit.isPending} onPress={() => void submit()} />
    </View>
  );
}

export function LostFoundSheet({ visible, onDismiss, ...form }: LostCaseSheetProps) {
  return (
    <BusinessSheet visible={visible} title={form.t("lost.found.title")} onDismiss={onDismiss}>
      <LostFoundForm {...form} />
    </BusinessSheet>
  );
}

function LostFoundForm({ deviceId, lostCase, t, onSubmitted }: Omit<LostCaseSheetProps, "visible" | "onDismiss">) {
  const found = useDeviceAgentLostFound(deviceId, lostCase.caseId);
  const [reasonCode, setReasonCode] = useState<DeviceAgentLostFoundReason | null>(null);
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<DeviceAgentLostFoundFormError[]>([]);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const submit = async () => {
    const result = buildDeviceAgentLostFoundRequest({ reasonCode, note });
    if (!result.ok) {
      setErrors(result.errors);
      return;
    }
    setSubmitError(null);
    try {
      await found.mutateAsync(result.request);
      onSubmitted();
    } catch (error) {
      setSubmitError(t(resolveDeviceAgentErrorKey(error, "deviceAgent:lost.found.failed", DEVICE_AGENT_ERROR_KEYS)));
    }
  };

  return (
    <View style={lostFormStyles.body}>
      <Text style={lostFormStyles.intro}>{t("lost.found.intro")}</Text>
      <FieldLabel>{t("lost.found.reason")}</FieldLabel>
      <RadioOptions
        options={DEVICE_AGENT_LOST_FOUND_REASONS.map((value) => ({
          value,
          label: t(`lost.foundReasons.${value}`),
          hint: t(`lost.found.reasonHint.${value}`),
        }))}
        value={reasonCode}
        onChange={(value) => {
          setReasonCode(value);
          setErrors((current) => current.filter((error) => error !== "reasonRequired"));
        }}
      />
      {errors.includes("reasonRequired") ? <FieldError>{t("lost.sheet.errors.reasonRequired")}</FieldError> : null}
      <CountedTextField
        label={t("lost.sheet.noteOptional")}
        value={note}
        maxLength={DEVICE_AGENT_LOST_NOTE_MAX_LENGTH}
        error={errors.includes("noteTooLong") ? t("lost.sheet.errors.noteTooLong", { max: DEVICE_AGENT_LOST_NOTE_MAX_LENGTH }) : null}
        countText={t("lost.sheet.count", { count: note.trim().length, max: DEVICE_AGENT_LOST_NOTE_MAX_LENGTH })}
        onChange={(value) => {
          setNote(value);
          setErrors((current) => current.filter((error) => error !== "noteTooLong"));
        }}
      />
      {submitError ? <HintText tone="danger">{submitError}</HintText> : null}
      <ActionButton label={t("lost.found.submit")} variant="primary" loading={found.isPending} onPress={() => void submit()} />
    </View>
  );
}
