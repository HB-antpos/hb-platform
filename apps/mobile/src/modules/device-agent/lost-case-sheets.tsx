// 丢失案件的几个小弹层：改锁屏留言与电话、已找回 / 误标、强制结案。
import { useState } from "react";
import { View } from "react-native";
import { Text } from "react-native-paper";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import type { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { useDeviceAgentEditLostCase, useDeviceAgentLostForceClose, useDeviceAgentLostFound } from "./hooks";
import { resolveDeviceAgentErrorKey } from "./logic";
import { CheckRow, ContactFields, CountedTextField, DangerNote, FieldError, FieldLabel, lostFormStyles, RadioOptions } from "./lost-form";
import {
  buildDeviceAgentEditLostCaseRequest,
  buildDeviceAgentLostForceCloseRequest,
  buildDeviceAgentLostFoundRequest,
  DEVICE_AGENT_LOST_FOUND_REASONS,
  DEVICE_AGENT_LOST_NOTE_MAX_LENGTH,
  type DeviceAgentLostContactError,
  type DeviceAgentLostForceCloseFormError,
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

export function LostForceCloseSheet({ visible, onDismiss, ...form }: LostCaseSheetProps) {
  return (
    <BusinessSheet visible={visible} title={form.t("lost.forceClose.title")} onDismiss={onDismiss}>
      <LostForceCloseForm {...form} />
    </BusinessSheet>
  );
}

/** 强制结案会删掉解锁 PIN：平板还锁着又连不上总部的话，之后没有别的办法解锁，所以先用红底说清楚，再勾一次。 */
function LostForceCloseForm({ deviceId, lostCase, t, onSubmitted }: Omit<LostCaseSheetProps, "visible" | "onDismiss">) {
  const forceClose = useDeviceAgentLostForceClose(deviceId, lostCase.caseId);
  const [note, setNote] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [errors, setErrors] = useState<DeviceAgentLostForceCloseFormError[]>([]);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const submit = async () => {
    const result = buildDeviceAgentLostForceCloseRequest({ note, acknowledged });
    if (!result.ok) {
      setErrors(result.errors);
      return;
    }
    setSubmitError(null);
    try {
      await forceClose.mutateAsync(result.request);
      onSubmitted();
    } catch (error) {
      setSubmitError(t(resolveDeviceAgentErrorKey(error, "deviceAgent:lost.forceClose.failed", DEVICE_AGENT_ERROR_KEYS)));
    }
  };
  const noteError = errors.includes("noteRequired")
    ? t("lost.forceClose.noteRequired")
    : errors.includes("noteTooLong")
      ? t("lost.sheet.errors.noteTooLong", { max: DEVICE_AGENT_LOST_NOTE_MAX_LENGTH })
      : null;

  return (
    <View style={lostFormStyles.body}>
      <Text style={lostFormStyles.intro}>{t("lost.forceClose.intro")}</Text>
      <DangerNote>{t("lost.forceClose.pinWarning")}</DangerNote>
      <CountedTextField
        label={t("lost.forceClose.note")}
        value={note}
        maxLength={DEVICE_AGENT_LOST_NOTE_MAX_LENGTH}
        placeholder={t("lost.forceClose.notePlaceholder")}
        error={noteError}
        countText={t("lost.sheet.count", { count: note.trim().length, max: DEVICE_AGENT_LOST_NOTE_MAX_LENGTH })}
        onChange={(value) => {
          setNote(value);
          setErrors((current) => current.filter((error) => error === "acknowledgeRequired"));
        }}
      />
      <CheckRow
        label={t("lost.forceClose.acknowledge")}
        checked={acknowledged}
        onToggle={() => {
          setAcknowledged((value) => !value);
          setErrors((current) => current.filter((error) => error !== "acknowledgeRequired"));
        }}
      />
      {errors.includes("acknowledgeRequired") ? <FieldError>{t("lost.sheet.errors.acknowledgeRequired")}</FieldError> : null}
      {submitError ? <HintText tone="danger">{submitError}</HintText> : null}
      <ActionButton label={t("lost.forceClose.submit")} variant="danger" loading={forceClose.isPending} onPress={() => void submit()} />
    </View>
  );
}
