import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useEffect, useRef, useState } from "react";
import { ScrollView, Text, View } from "react-native";

import type { BalloonBookingText } from "../balloon-booking-copy";
import { beginBalloonBookingEditing } from "../balloon-booking-editing";
import {
  appendNotePhrase,
  applyTextKey,
  BALLOON_BOOKING_PHONE_LENGTH,
  formatPhone,
  isCustomerNameValid,
  isPhoneValid,
  normalizeSingleLine,
} from "../balloon-booking-form";
import {
  initialPickupSelection,
  isPickupSubmittable,
  selectionToMs,
} from "../balloon-booking-pickup";
import {
  splitInflationItems,
  type BalloonBookingPrintOutcome,
  type BalloonBookingRuntimeService,
} from "../balloon-booking-runtime";
import {
  formatDayClock,
  type BalloonBookingLocale,
} from "../balloon-booking-time";
import {
  BALLOON_BOOKING_MAX_NAME_LENGTH,
  BALLOON_BOOKING_MAX_NOTE_LENGTH,
  type BalloonBooking,
  type BalloonBookingOrder,
} from "../balloon-booking-types";

import {
  BalloonBookingNumberPad,
  BalloonBookingTextKeyboard,
} from "./balloon-booking-keyboard";
import { PickupTimePicker, pickupHint } from "./pickup-time-picker";
import { useBalloonBookingText, useServerNow } from "./use-balloon-booking";

import { reportSwallowedError } from "@/core/logging/swallowed-error-log";
import { formatAud } from "@/features/sales/ui/sales-presenter";
import { PosButton, type PosIconName } from "@/ui/controls/pos-button";
import { PosPill } from "@/ui/controls/pos-pill";
import { PosPressable } from "@/ui/controls/pos-pressable";
import { PosPageHeader, PosScreenFrame } from "@/ui/shell/pos-screen-frame";
import {
  createPosStyles,
  posColors,
  posRadius,
  posTouch,
  usePosThemeVersion,
} from "@/ui/theme";

type Field = "pickup" | "name" | "phone" | "note";

/** 备注印在小票上，打印机只保证印得出英文，所以常用短语固定用英文。 */
const NOTE_PHRASES = [
  "Tie together",
  "Separate bunches",
  "Add weight",
  "Pink ribbon",
  "Blue ribbon",
  "Call when ready",
] as const;

const PHONE_PREFIX = /^0?[23478]?/u;

type Phase =
  | Readonly<{ kind: "editing" }>
  | Readonly<{ kind: "saving" }>
  | Readonly<{ kind: "printing"; booking: BalloonBooking }>
  /** 已存好但没打出来：留在这一页让店员决定再打还是算了。 */
  | Readonly<{
      kind: "not-printed";
      booking: BalloonBooking;
      outcome: Exclude<BalloonBookingPrintOutcome, "printed">;
      synced: boolean;
    }>;

export type BalloonBookingRegisterScreenProps = Readonly<{
  cashierName: string;
  locale: BalloonBookingLocale;
  onBack(): void;
  /** 存好并处理完打印。 */
  onDone(booking: BalloonBooking): void;
  order: BalloonBookingOrder;
  service: BalloonBookingRuntimeService;
}>;

/** 登记页：左边是订单和四项内容，右边是当前这一项的输入。 */
export function BalloonBookingRegisterScreen({
  cashierName,
  locale,
  onBack,
  onDone,
  order,
  service,
}: BalloonBookingRegisterScreenProps) {
  usePosThemeVersion();
  const t = useBalloonBookingText(locale);
  const nowMs = useServerNow(service);
  const { timeZoneId } = service.getSnapshot();
  const [field, setField] = useState<Field>("pickup");
  const [selection, setSelection] = useState(() =>
    initialPickupSelection(service.serverNow(), timeZoneId),
  );
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [note, setNote] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "editing" });
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // 填到一半时来了提醒只出提示条，不弹窗。
  useEffect(() => beginBalloonBookingEditing(), []);

  const pickupAtMs = selectionToMs(selection, timeZoneId);
  const nameReady = isCustomerNameValid(name);
  const phoneReady = isPhoneValid(phone);
  const editing = phase.kind === "editing";
  const ready = pickupAtMs !== null && nameReady && phoneReady;

  const print = async (booking: BalloonBooking, synced: boolean) => {
    setPhase({ kind: "printing", booking });
    const outcome = await service.print({
      booking,
      reprint: false,
      soldAtMs: order.soldAtMs,
    });
    if (!mounted.current) return;
    if (outcome === "printed") onDone(booking);
    else setPhase({ kind: "not-printed", booking, outcome, synced });
  };

  const confirm = async () => {
    if (!editing || !ready) return;
    setError(null);
    if (!isPickupSubmittable(pickupAtMs, service.serverNow())) {
      setField("pickup");
      setSelection(initialPickupSelection(service.serverNow(), timeZoneId));
      setError(t("pickup.tooSoon"));
      return;
    }
    setPhase({ kind: "saving" });
    try {
      const result = await service.register({
        customerName: normalizeSingleLine(name),
        customerPhone: phone,
        note: normalizeSingleLine(note),
        order,
        pickupAtMs,
      });
      if (!mounted.current) return;
      if (result.status === "saved") {
        await print(result.booking, result.synced);
        return;
      }
      setPhase({ kind: "editing" });
      setError(
        result.status === "cashier-required"
          ? t("error.cashierRequired")
          : result.status === "rejected"
            ? t("error.rejected")
            : result.booking
              ? t("error.alreadyBooked", {
                  name: result.booking.customerName,
                  pickup: formatDayClock(
                    result.booking.pickupAtMs, service.serverNow(), timeZoneId, locale,
                  ),
                })
              : t("error.alreadyBookedUnknown"),
      );
    } catch (failure) {
      reportSwallowedError({
        area: "balloon-booking",
        action: "register",
        error: failure,
        context: { orderGuid: order.orderGuid },
      });
      if (!mounted.current) return;
      setPhase({ kind: "editing" });
      setError(t("error.unexpected"));
    }
  };

  return (
    <PosScreenFrame
      active="none"
      header={
        <PosPageHeader
          backDisabled={!editing}
          backLabel={t("back")}
          backTestID="balloon-register-back"
          onBack={onBack}
          subtitle={t("new.by", { name: cashierName })}
          title={t("new.title")}
        />
      }
      testID="balloon-register-screen"
    >
      {phase.kind === "not-printed" ? (
        <NotPrinted
          booking={phase.booking}
          locale={locale}
          nowMs={nowMs}
          onDone={() => onDone(phase.booking)}
          onRetry={() => void print(phase.booking, phase.synced)}
          outcome={phase.outcome}
          synced={phase.synced}
          t={t}
        />
      ) : (
        <View style={styles.page}>
          <View style={styles.side}>
            <OrderCard isInflationItem={service.isInflationItem} locale={locale} order={order} t={t} />
            <FieldCard
              active={field === "pickup"}
              disabled={!editing}
              done={pickupAtMs !== null}
              icon="calendar-clock"
              label={t("field.pickup")}
              onPress={() => setField("pickup")}
              placeholder={t("field.pickup.empty")}
              testID="balloon-field-pickup"
              value={
                pickupAtMs === null
                  ? ""
                  : formatDayClock(pickupAtMs, nowMs, timeZoneId, locale)
              }
            />
            <FieldCard
              active={field === "name"}
              disabled={!editing}
              done={nameReady}
              icon="account-outline"
              label={t("field.name")}
              onPress={() => setField("name")}
              placeholder={t("required")}
              testID="balloon-field-name"
              value={name}
            />
            <FieldCard
              active={field === "phone"}
              disabled={!editing}
              done={phoneReady}
              icon="phone-outline"
              label={t("field.phone")}
              onPress={() => setField("phone")}
              placeholder={t("required")}
              testID="balloon-field-phone"
              value={formatPhone(phone)}
            />
            <FieldCard
              active={field === "note"}
              disabled={!editing}
              done={normalizeSingleLine(note).length > 0}
              icon="note-text-outline"
              label={t("field.note")}
              onPress={() => setField("note")}
              placeholder={t("field.note.empty")}
              testID="balloon-field-note"
              value={note}
            />
            <View style={styles.sideSpacer} />
            {error ? (
              <Text
                accessibilityRole="alert"
                style={styles.error}
                testID="balloon-register-error"
              >
                {error}
              </Text>
            ) : null}
            <PosButton
              disabled={!ready}
              icon="printer-outline"
              label={t(
                phase.kind === "saving"
                  ? "new.saving"
                  : phase.kind === "printing"
                    ? "new.printing"
                    : "new.confirm",
              )}
              loading={!editing}
              onPress={() => void confirm()}
              size="large"
              testID="balloon-register-confirm"
              tone="primary"
            />
          </View>

          <View
            pointerEvents={editing ? "auto" : "none"}
            style={[styles.panel, !editing && styles.panelBusy]}
          >
            {field === "pickup" ? (
              <>
                <PickupTimePicker
                  locale={locale}
                  nowMs={nowMs}
                  onChange={(next) => {
                    setError(null);
                    setSelection(next);
                  }}
                  selection={selection}
                  t={t}
                  timeZone={timeZoneId}
                />
                <PanelFooter
                  disabled={pickupAtMs === null}
                  hint={pickupHint(selection, nowMs, timeZoneId, locale, t)}
                  next={t("next.name")}
                  onNext={() => setField("name")}
                />
              </>
            ) : field === "phone" ? (
              <>
                <PhoneEntry onChange={setPhone} phone={phone} ready={phoneReady} t={t} />
                <PanelFooter
                  disabled={!phoneReady}
                  hint={t("phone.hint")}
                  next={t("next.note")}
                  onNext={() => setField("note")}
                />
              </>
            ) : field === "name" ? (
              <>
                <TextValue label={t("field.name")} value={name} />
                <BalloonBookingTextKeyboard
                  field="name"
                  onKey={(key) =>
                    setName((current) =>
                      applyTextKey(current, key, BALLOON_BOOKING_MAX_NAME_LENGTH),
                    )
                  }
                  t={t}
                  value={name}
                />
                <PanelFooter
                  disabled={!nameReady}
                  hint={t("name.hint")}
                  next={t("next.phone")}
                  onNext={() => setField("phone")}
                />
              </>
            ) : (
              <>
                <TextValue
                  counter={`${note.length} / ${BALLOON_BOOKING_MAX_NOTE_LENGTH}`}
                  label={t("field.note")}
                  value={note}
                />
                <Text style={styles.panelLabel}>{t("note.phrases")}</Text>
                <View style={styles.phrases}>
                  {NOTE_PHRASES.map((phrase) => (
                    <PosButton
                      accessibilityState={{ selected: hasPhrase(note, phrase) }}
                      fill
                      key={phrase}
                      label={phrase}
                      onPress={() =>
                        setNote((current) => appendNotePhrase(current, phrase))
                      }
                      size="medium"
                      style={[
                        styles.phrase,
                        hasPhrase(note, phrase) && styles.phraseSelected,
                      ]}
                      testID={`balloon-phrase-${phrase}`}
                      tone="quiet"
                    />
                  ))}
                </View>
                <BalloonBookingTextKeyboard
                  field="note"
                  onKey={(key) =>
                    setNote((current) =>
                      applyTextKey(current, key, BALLOON_BOOKING_MAX_NOTE_LENGTH),
                    )
                  }
                  t={t}
                  value={note}
                />
                <PanelFooter hint={t("note.hint")} />
              </>
            )}
          </View>
        </View>
      )}
    </PosScreenFrame>
  );
}

function hasPhrase(note: string, phrase: string): boolean {
  return note.toLowerCase().includes(phrase.toLowerCase());
}

function OrderCard({
  isInflationItem,
  locale,
  order,
  t,
}: Readonly<{
  isInflationItem(productCode: string): boolean;
  locale: BalloonBookingLocale;
  order: BalloonBookingOrder;
  t: BalloonBookingText;
}>) {
  const { inflation, others } = splitInflationItems(order.items, isInflationItem);
  const row = (item: (typeof order.items)[number], index: number, inflate: boolean) => (
    <View key={`${inflate}-${index}`} style={styles.orderItem}>
      <View style={styles.orderItemIcon}>
        {inflate ? (
          <MaterialCommunityIcons
            accessible={false}
            color={posColors.accent}
            name="balloon"
            size={18}
          />
        ) : null}
      </View>
      <Text
        numberOfLines={2}
        style={[styles.orderItemName, !inflate && styles.orderItemMuted]}
      >
        {item.name}
      </Text>
      <Text style={[styles.orderItemQuantity, !inflate && styles.orderItemMuted]}>
        ×{item.quantity}
      </Text>
    </View>
  );
  return (
    <View style={styles.order} testID="balloon-register-order">
      <View style={styles.orderHead}>
        <Text numberOfLines={1} style={styles.orderNo}>
          {t("order", { orderNo: order.orderNo })}
        </Text>
        <PosPill
          label={t("paid", { amount: formatAud(order.totalCents, locale) })}
          tone="good"
        />
      </View>
      <ScrollView focusable={false} style={styles.orderItems}>
        {inflation.map((item, index) => row(item, index, true))}
        {others.map((item, index) => row(item, index, false))}
      </ScrollView>
    </View>
  );
}

function FieldCard({
  active,
  disabled,
  done,
  icon,
  label,
  onPress,
  placeholder,
  testID,
  value,
}: Readonly<{
  active: boolean;
  disabled: boolean;
  done: boolean;
  icon: PosIconName;
  label: string;
  onPress(): void;
  placeholder: string;
  testID: string;
  value: string;
}>) {
  return (
    <PosPressable
      accessibilityLabel={`${label}: ${value || placeholder}`}
      accessibilityRole="button"
      accessibilityState={{ disabled, selected: active }}
      disabled={disabled}
      onPress={onPress}
      sound="navigate"
      style={({ pressed }) => [
        styles.field,
        active && styles.fieldActive,
        pressed && !disabled && styles.fieldPressed,
      ]}
      testID={testID}
    >
      <MaterialCommunityIcons
        accessible={false}
        color={active ? posColors.accent : posColors.mutedInk}
        name={icon}
        size={24}
      />
      <View style={styles.fieldCopy}>
        <Text style={styles.fieldLabel}>{label}</Text>
        <Text
          numberOfLines={1}
          style={[styles.fieldValue, value === "" && styles.fieldEmpty]}
        >
          {value || placeholder}
        </Text>
      </View>
      {active ? (
        <MaterialCommunityIcons
          accessible={false}
          color={posColors.accent}
          name="chevron-right"
          size={24}
        />
      ) : done ? (
        <MaterialCommunityIcons
          accessible={false}
          color={posColors.green}
          name="check-circle"
          size={22}
          testID={`${testID}-done`}
        />
      ) : null}
    </PosPressable>
  );
}

function TextValue({
  counter,
  label,
  value,
}: Readonly<{ counter?: string; label: string; value: string }>) {
  return (
    <View style={styles.textValue}>
      <View style={styles.textValueHead}>
        <Text style={styles.panelLabel}>{label}</Text>
        {counter ? <PosPill label={counter} tone="neutral" /> : null}
      </View>
      <Text
        adjustsFontSizeToFit
        minimumFontScale={0.6}
        numberOfLines={1}
        style={styles.panelValue}
        testID="balloon-text-value"
      >
        {value}
        <Text style={styles.caret}>|</Text>
      </Text>
    </View>
  );
}

function PhoneEntry({
  onChange,
  phone,
  ready,
  t,
}: Readonly<{
  onChange(update: (current: string) => string): void;
  phone: string;
  ready: boolean;
  t: BalloonBookingText;
}>) {
  // 前两位就不对，或填满 10 位仍不对，马上提示，不等点「下一项」。
  const invalid =
    !ready &&
    phone.length > 0 &&
    (phone.length === BALLOON_BOOKING_PHONE_LENGTH ||
      (PHONE_PREFIX.exec(phone)?.[0].length ?? 0) < Math.min(phone.length, 2));
  return (
    <View style={styles.phone}>
      <View style={styles.textValueHead}>
        <Text style={styles.panelLabel}>{t("field.phone")}</Text>
        {ready || invalid ? (
          <PosPill
            label={t(ready ? "phone.valid" : "phone.invalid")}
            testID="balloon-phone-state"
            tone={ready ? "good" : "danger"}
          />
        ) : null}
      </View>
      <Text numberOfLines={1} style={styles.phoneValue} testID="balloon-phone-value">
        {formatPhone(phone)}
        <Text style={styles.caret}>|</Text>
      </Text>
      <View style={styles.phonePad}>
        <BalloonBookingNumberPad
          onKey={(key) =>
            onChange((current) =>
              key === "clear"
                ? ""
                : key === "backspace"
                  ? current.slice(0, -1)
                  : current.length >= BALLOON_BOOKING_PHONE_LENGTH
                    ? current
                    : `${current}${key}`,
            )
          }
          t={t}
          testIDPrefix="balloon-phone-pad"
        />
      </View>
    </View>
  );
}

function PanelFooter({
  disabled = false,
  hint,
  next,
  onNext,
}: Readonly<{
  disabled?: boolean;
  hint: string;
  next?: string;
  onNext?(): void;
}>) {
  return (
    <View style={styles.panelFooter}>
      <Text style={styles.hint} testID="balloon-panel-hint">
        {hint}
      </Text>
      {next && onNext ? (
        <PosButton
          disabled={disabled}
          label={next}
          labelStyle={disabled ? undefined : styles.nextLabel}
          onPress={onNext}
          sound="navigate"
          style={disabled ? undefined : styles.next}
          testID="balloon-register-next"
          tone="quiet"
          trailingIcon="arrow-right"
        />
      ) : null}
    </View>
  );
}

function NotPrinted({
  booking,
  locale,
  nowMs,
  onDone,
  onRetry,
  outcome,
  synced,
  t,
}: Readonly<{
  booking: BalloonBooking;
  locale: BalloonBookingLocale;
  nowMs: number;
  onDone(): void;
  onRetry(): void;
  outcome: "failed" | "skipped";
  synced: boolean;
  t: BalloonBookingText;
}>) {
  return (
    <View style={styles.result} testID="balloon-register-not-printed">
      <View style={styles.resultCard}>
        <MaterialCommunityIcons
          accessible={false}
          color={posColors.yellowInk}
          name="printer-alert"
          size={48}
        />
        <Text accessibilityRole="alert" style={styles.resultTitle}>
          {t("result.savedNotPrinted")}
        </Text>
        <Text style={styles.resultBooking}>
          {`${formatDayClock(booking.pickupAtMs, nowMs, booking.timeZoneId, locale)} · ${booking.customerName}`}
        </Text>
        <Text style={styles.resultHint}>
          {t(outcome === "skipped" ? "result.printSkipped" : "result.printFailed")}
        </Text>
        {synced ? null : (
          <Text style={styles.resultHint}>{t("result.offline")}</Text>
        )}
        <View style={styles.resultActions}>
          <PosButton
            fill
            label={t("result.done")}
            onPress={onDone}
            size="large"
            testID="balloon-register-skip-print"
          />
          <PosButton
            fill
            icon="printer-outline"
            label={t("result.printAgain")}
            onPress={onRetry}
            size="large"
            testID="balloon-register-print-again"
            tone="primary"
          />
        </View>
      </View>
    </View>
  );
}

const styles = createPosStyles((colors) => ({
  page: { flex: 1, flexDirection: "row", gap: 14, minHeight: 0, padding: 14 },
  side: { flex: 34, gap: 10, minHeight: 0, minWidth: 0 },
  // 屏幕矮时先压缩这块空白，再压缩订单明细（里面能滚动）。
  sideSpacer: { flex: 1 },
  order: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.large,
    borderWidth: 1,
    flexShrink: 1,
    minHeight: 96,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  orderHead: {
    alignItems: "center",
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: 8,
    paddingBottom: 8,
  },
  orderNo: { color: colors.ink, flex: 1, fontSize: 16, fontWeight: "800" },
  orderItems: { flexGrow: 0, flexShrink: 1, maxHeight: 132 },
  orderItem: {
    alignItems: "center",
    flexDirection: "row",
    gap: 6,
    paddingVertical: 7,
  },
  orderItemIcon: { alignItems: "center", width: 22 },
  orderItemName: { color: colors.ink, flex: 1, fontSize: 15, fontWeight: "700" },
  orderItemQuantity: { color: colors.ink, fontSize: 15, fontWeight: "800" },
  orderItemMuted: { color: colors.mutedInk, fontWeight: "500" },
  field: {
    alignItems: "center",
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.large,
    borderWidth: 1.5,
    flexDirection: "row",
    gap: 12,
    minHeight: 68,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  fieldActive: { backgroundColor: colors.accentSoft, borderColor: colors.accent },
  fieldPressed: { opacity: 0.72 },
  fieldCopy: { flex: 1, minWidth: 0 },
  fieldLabel: { color: colors.mutedInk, fontSize: 13, fontWeight: "700" },
  fieldValue: { color: colors.ink, fontSize: 20, fontWeight: "800" },
  fieldEmpty: { color: colors.placeholder },
  error: { color: colors.red, fontSize: 15, fontWeight: "700" },
  panel: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.large,
    borderWidth: 1,
    flex: 66,
    gap: 12,
    minHeight: 0,
    minWidth: 0,
    padding: 18,
  },
  panelBusy: { opacity: 0.5 },
  panelLabel: { color: colors.mutedInk, fontSize: 14, fontWeight: "700" },
  panelValue: { color: colors.ink, fontSize: 28, fontWeight: "900", lineHeight: 36 },
  caret: { color: colors.accent, fontWeight: "400" },
  textValue: { gap: 4 },
  textValueHead: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: 28,
  },
  phrases: { flexDirection: "row", gap: 8 },
  phrase: { paddingHorizontal: 6 },
  phraseSelected: { backgroundColor: colors.accentSoft, borderColor: colors.accent },
  phone: { gap: 8 },
  phoneValue: {
    color: colors.ink,
    fontSize: 40,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
    lineHeight: 50,
  },
  phonePad: { alignSelf: "center", maxWidth: 480, width: "100%" },
  panelFooter: {
    alignItems: "center",
    flexDirection: "row",
    gap: 16,
    marginTop: "auto",
    minHeight: posTouch.button,
  },
  hint: { color: colors.mutedInk, flex: 1, fontSize: 14, fontWeight: "600", lineHeight: 20 },
  next: { backgroundColor: colors.accentSoft, borderColor: colors.accent },
  nextLabel: { color: colors.accent },
  result: { alignItems: "center", flex: 1, justifyContent: "center", padding: 24 },
  resultCard: {
    alignItems: "center",
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.sheet,
    borderWidth: 1,
    gap: 12,
    maxWidth: 640,
    padding: 28,
    width: "100%",
  },
  resultTitle: { color: colors.ink, fontSize: 24, fontWeight: "900", textAlign: "center" },
  resultBooking: { color: colors.ink, fontSize: 19, fontWeight: "800", textAlign: "center" },
  resultHint: { color: colors.mutedInk, fontSize: 16, lineHeight: 23, textAlign: "center" },
  resultActions: { alignSelf: "stretch", flexDirection: "row", gap: 12, marginTop: 8 },
}));
