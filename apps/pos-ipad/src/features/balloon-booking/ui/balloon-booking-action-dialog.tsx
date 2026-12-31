import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";

import type { BalloonBookingText } from "../balloon-booking-copy";
import {
  isPickupAllowed,
  selectionOf,
  selectionToMs,
  type PickupSelection,
} from "../balloon-booking-pickup";
import {
  BALLOON_BOOKING_SNOOZE_MINUTES,
  canSnoozeUntil,
  nextBalloonBookingReminder,
} from "../balloon-booking-reminders";
import type {
  BalloonBookingPrintOutcome,
  BalloonBookingRuntimeService,
} from "../balloon-booking-runtime";
import {
  dateKeyOf,
  formatClock,
  formatDayClock,
  type BalloonBookingLocale,
} from "../balloon-booking-time";
import {
  BALLOON_BOOKING_CANCEL_REASONS,
  type BalloonBooking,
  type BalloonBookingCancelReason,
} from "../balloon-booking-types";

import {
  BalloonBookingDialog,
  BalloonBookingDialogButton,
  BalloonBookingDialogHeader,
  balloonBookingDialogStyles as shared,
} from "./balloon-booking-dialog";
import { PickupTimePicker, pickupHint } from "./pickup-time-picker";
import { useBalloonBookingText } from "./use-balloon-booking";

import { reportSwallowedError } from "@/core/logging/swallowed-error-log";
import { PosButton } from "@/ui/controls/pos-button";
import { createPosStyles, usePosThemeVersion } from "@/ui/theme";

export type BalloonBookingActionKind = "snooze" | "cancel" | "reschedule";

export type BalloonBookingActionDialogProps = Readonly<{
  booking: BalloonBooking;
  /** 取消和改取货时间要记下是谁做的；没人登录时不能点。 */
  cashierSignedIn: boolean;
  kind: BalloonBookingActionKind;
  locale: BalloonBookingLocale;
  nowMs: number;
  onChangeKind(kind: BalloonBookingActionKind): void;
  /** 做完了，或者没做就返回。 */
  onClose(): void;
  service: BalloonBookingRuntimeService;
}>;

type PanelProps = Omit<BalloonBookingActionDialogProps, "kind"> &
  Readonly<{ t: BalloonBookingText }>;

/** 延后、取消、改取货时间：提醒弹窗和预定列表共用。 */
export function BalloonBookingActionDialog({
  kind,
  ...props
}: BalloonBookingActionDialogProps) {
  usePosThemeVersion();
  const t = useBalloonBookingText(props.locale);
  return (
    <BalloonBookingDialog testID={`balloon-${kind}-dialog`}>
      {kind === "snooze" ? (
        <SnoozePanel {...props} t={t} />
      ) : kind === "cancel" ? (
        <CancelPanel {...props} t={t} />
      ) : (
        <ReschedulePanel {...props} t={t} />
      )}
    </BalloonBookingDialog>
  );
}

/** 同一时间只做一件事；存不上时留在原地说明，不当作已经做完。 */
function useSubmit(t: BalloonBookingText, bookingGuid: string) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const submit = async (action: string, run: () => Promise<string | null>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    let failure: string | null;
    try {
      failure = await run();
    } catch (reason) {
      reportSwallowedError({
        area: "balloon-booking",
        action,
        error: reason,
        context: { bookingGuid },
      });
      failure = t("error.unexpected");
    }
    inFlight.current = false;
    if (!mounted.current) return;
    setBusy(false);
    setError(failure);
  };
  return { busy, error, submit };
}

function ErrorLine({ text }: Readonly<{ text: string | null }>) {
  return text ? (
    <Text accessibilityRole="alert" style={shared.error} testID="balloon-dialog-error">
      {text}
    </Text>
  ) : null;
}

function SnoozePanel({
  booking,
  cashierSignedIn,
  locale,
  nowMs,
  onChangeKind,
  onClose,
  service,
  t,
}: PanelProps) {
  const { busy, error, submit } = useSubmit(t, booking.bookingGuid);
  const overdue = nowMs >= booking.pickupAtMs;
  const next = nextBalloonBookingReminder(booking, nowMs);
  // 点下去那一刻再算一次时间：弹窗可能已经开了几分钟。
  const snooze = (untilOf: (now: number) => number | null) =>
    void submit("snooze", async () => {
      const now = service.serverNow();
      const until = untilOf(now);
      if (until === null || !canSnoozeUntil(booking, until, now)) {
        return t("reminder.failed");
      }
      await service.snooze(booking, until);
      onClose();
      return null;
    });
  return (
    <>
      <BalloonBookingDialogHeader
        booking={booking}
        icon="alarm-snooze"
        locale={locale}
        nowMs={nowMs}
        subtitle={t("snooze.subtitle")}
        t={t}
        title={t("snooze.title", { name: booking.customerName })}
      />
      <View style={shared.body}>
        <Text style={shared.label}>{t("snooze.label")}</Text>
        <View style={shared.actions}>
          {next !== null ? (
            <BalloonBookingDialogButton
              disabled={busy}
              flex={1.35}
              hint={formatClock(next, booking.timeZoneId)}
              label={t("snooze.next")}
              onPress={() =>
                snooze((now) => nextBalloonBookingReminder(booking, now))
              }
              testID="balloon-snooze-next"
              tone="primary"
            />
          ) : null}
          {BALLOON_BOOKING_SNOOZE_MINUTES.map((minutes) => {
            const until = nowMs + minutes * 60_000;
            return (
              <BalloonBookingDialogButton
                disabled={busy || !canSnoozeUntil(booking, until, nowMs)}
                hint={formatClock(until, booking.timeZoneId)}
                key={minutes}
                label={t("snooze.minutes", { minutes })}
                onPress={() => snooze((now) => now + minutes * 60_000)}
                testID={`balloon-snooze-${minutes}`}
                tone="soft"
              />
            );
          })}
        </View>
        <View style={styles.divider} />
        <View style={styles.change}>
          <View style={styles.changeCopy}>
            <Text style={shared.strong}>{t("snooze.change")}</Text>
            <Text style={shared.label}>
              {t(cashierSignedIn ? "snooze.changeHint" : "error.cashierRequired")}
            </Text>
          </View>
          <PosButton
            disabled={busy || !cashierSignedIn}
            focusable={false}
            icon="calendar-edit"
            label={t("snooze.changeButton")}
            onPress={() => onChangeKind("reschedule")}
            sound="navigate"
            testID="balloon-snooze-reschedule"
          />
        </View>
      </View>
      <View style={shared.footer}>
        <ErrorLine text={error} />
        <View style={[shared.actions, styles.centered]}>
          <View style={styles.back}>
            <BalloonBookingDialogButton
              disabled={busy}
              label={t("back")}
              onPress={onClose}
              testID="balloon-dialog-back"
              tone="quiet"
            />
          </View>
          <Text style={shared.note}>
            {overdue
              ? t("snooze.overdueNote")
              : t("snooze.note", {
                  pickup: formatClock(booking.pickupAtMs, booking.timeZoneId),
                })}
          </Text>
        </View>
      </View>
    </>
  );
}

function CancelPanel({
  booking,
  cashierSignedIn,
  locale,
  nowMs,
  onClose,
  service,
  t,
}: PanelProps) {
  const { busy, error, submit } = useSubmit(t, booking.bookingGuid);
  const [reason, setReason] = useState<BalloonBookingCancelReason | null>(null);
  return (
    <>
      <BalloonBookingDialogHeader
        booking={booking}
        icon="calendar-remove"
        locale={locale}
        nowMs={nowMs}
        subtitle={booking.items.map((item) => `${item.name} ×${item.quantity}`).join(" · ")}
        t={t}
        title={t("cancel.title", { name: booking.customerName })}
      />
      <View style={shared.body}>
        <Text style={shared.label}>{t("cancel.reason")}</Text>
        <View style={shared.actions}>
          {BALLOON_BOOKING_CANCEL_REASONS.map((code) => (
            <BalloonBookingDialogButton
              disabled={busy}
              key={code}
              label={t(`cancel.reason.${code}`)}
              onPress={() => setReason(code)}
              testID={`balloon-cancel-reason-${code}`}
              tone={reason === code ? "soft" : "quiet"}
            />
          ))}
        </View>
        <Text style={styles.cancelNote}>{t("cancel.note")}</Text>
      </View>
      <View style={shared.footer}>
        <ErrorLine text={error ?? (cashierSignedIn ? null : t("error.cashierRequired"))} />
        <View style={shared.actions}>
          <BalloonBookingDialogButton
            disabled={busy}
            label={t("cancel.keep")}
            onPress={onClose}
            testID="balloon-dialog-back"
            tone="quiet"
          />
          <BalloonBookingDialogButton
            disabled={busy || reason === null || !cashierSignedIn}
            label={t("cancel.confirm")}
            onPress={() => {
              if (reason === null) return;
              void submit("cancel", async () => {
                const result = await service.cancel(booking, reason);
                if (result.status === "cashier-required") {
                  return t("error.cashierRequired");
                }
                onClose();
                return null;
              });
            }}
            testID="balloon-cancel-confirm"
            tone="danger"
          />
        </View>
      </View>
    </>
  );
}

function ReschedulePanel({
  booking,
  cashierSignedIn,
  locale,
  nowMs,
  onClose,
  service,
  t,
}: PanelProps) {
  const zone = booking.timeZoneId;
  const { busy, error, submit } = useSubmit(t, booking.bookingGuid);
  const [selection, setSelection] = useState<PickupSelection>(() =>
    // 原来的时间还能选就从它开始调；已经过了的只保留今天，让店员重新选。
    isPickupAllowed(booking.pickupAtMs, nowMs)
      ? selectionOf(booking.pickupAtMs, zone)
      : { dateKey: dateKeyOf(nowMs, zone), hour: null, minute: null },
  );
  // 时间已经改好、只差打印。
  const [unprinted, setUnprinted] = useState<Readonly<{
    booking: BalloonBooking;
    outcome: Exclude<BalloonBookingPrintOutcome, "printed">;
  }> | null>(null);
  const pickupAtMs = selectionToMs(selection, zone);
  const ready =
    pickupAtMs !== null &&
    pickupAtMs !== booking.pickupAtMs &&
    isPickupAllowed(pickupAtMs, nowMs);

  const print = async (saved: BalloonBooking) => {
    const outcome = await service.print({ booking: saved, reprint: false });
    if (outcome === "printed") onClose();
    else setUnprinted({ booking: saved, outcome });
    return null;
  };

  if (unprinted) {
    return (
      <>
        <BalloonBookingDialogHeader
          booking={unprinted.booking}
          icon="printer-alert"
          locale={locale}
          nowMs={nowMs}
          subtitle={t(
            unprinted.outcome === "skipped"
              ? "result.printSkipped"
              : "result.printFailed",
          )}
          t={t}
          title={t("result.savedNotPrinted")}
        />
        <View style={shared.footer}>
          <View style={shared.actions}>
            <BalloonBookingDialogButton
              disabled={busy}
              label={t("result.done")}
              onPress={onClose}
              testID="balloon-dialog-skip-print"
              tone="quiet"
            />
            <BalloonBookingDialogButton
              disabled={busy}
              label={t(busy ? "print.printing" : "result.printAgain")}
              onPress={() => void submit("print", () => print(unprinted.booking))}
              testID="balloon-dialog-print-again"
              tone="primary"
            />
          </View>
        </View>
      </>
    );
  }

  return (
    <>
      <BalloonBookingDialogHeader
        booking={booking}
        icon="calendar-edit"
        locale={locale}
        nowMs={nowMs}
        subtitle={t("reschedule.current", {
          pickup: formatDayClock(booking.pickupAtMs, nowMs, zone, locale),
        })}
        t={t}
        title={t("reschedule.title", { name: booking.customerName })}
      />
      <View
        pointerEvents={busy ? "none" : "auto"}
        style={[shared.body, styles.picker]}
      >
        <PickupTimePicker
          locale={locale}
          nowMs={nowMs}
          onChange={setSelection}
          selection={selection}
          t={t}
          timeZone={zone}
        />
      </View>
      <View style={shared.footer}>
        <ErrorLine text={error ?? (cashierSignedIn ? null : t("error.cashierRequired"))} />
        <View style={[shared.actions, styles.centered]}>
          <PosButton
            disabled={busy}
            focusable={false}
            label={t("back")}
            onPress={onClose}
            size="large"
            sound="navigate"
            testID="balloon-dialog-back"
            tone="quiet"
          />
          <Text style={shared.note}>
            {pickupHint(selection, nowMs, zone, locale, t)}
          </Text>
          <PosButton
            disabled={!ready || !cashierSignedIn}
            focusable={false}
            icon="printer-outline"
            label={t(busy ? "new.saving" : "reschedule.confirm")}
            loading={busy}
            onPress={() => {
              if (pickupAtMs === null) return;
              void submit("reschedule", async () => {
                const result = await service.reschedule(booking, pickupAtMs);
                switch (result.status) {
                  case "saved":
                    return print(result.booking);
                  case "cashier-required":
                    return t("error.cashierRequired");
                  case "offline":
                    return t("reschedule.offline");
                  case "conflict":
                    return t("reschedule.conflict");
                  case "rejected":
                    return t("pickup.tooSoon");
                }
              });
            }}
            size="large"
            testID="balloon-reschedule-confirm"
            tone="primary"
          />
        </View>
      </View>
    </>
  );
}

const styles = createPosStyles((colors) => ({
  divider: { backgroundColor: colors.border, height: 1, marginVertical: 4 },
  change: { alignItems: "center", flexDirection: "row", gap: 16 },
  changeCopy: { flex: 1, gap: 2, minWidth: 0 },
  centered: { alignItems: "center" },
  back: { flexDirection: "row", width: 170 },
  cancelNote: {
    backgroundColor: colors.yellowSoft,
    borderColor: colors.yellowBorder,
    borderRadius: 10,
    borderWidth: 1,
    color: colors.yellowInk,
    fontSize: 16,
    fontWeight: "700",
    lineHeight: 23,
    overflow: "hidden",
    padding: 12,
  },
  // 选时间的格子高 462，加上下内边距正好放完（iPad mini 横屏 744 高也放得下）；再矮就由里面的滚动区收缩。
  picker: { flexBasis: 492, flexGrow: 0, flexShrink: 1, paddingVertical: 14 },
}));
