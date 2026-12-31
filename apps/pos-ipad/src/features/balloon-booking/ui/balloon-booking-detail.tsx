import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useEffect, useRef, useState } from "react";
import { ScrollView, Text, View } from "react-native";

import type { BalloonBookingText } from "../balloon-booking-copy";
import { formatPhone } from "../balloon-booking-form";
import { nextBalloonBookingReminder } from "../balloon-booking-reminders";
import {
  splitInflationItems,
  type BalloonBookingRuntimeService,
} from "../balloon-booking-runtime";
import {
  formatClock,
  formatDateClock,
  formatDay,
  formatDayClock,
  type BalloonBookingLocale,
} from "../balloon-booking-time";
import {
  BALLOON_BOOKING_CANCEL_REASONS,
  type BalloonBookingRecord,
} from "../balloon-booking-types";

import type { BalloonBookingActionKind } from "./balloon-booking-action-dialog";
import { BalloonBookingStatePill } from "./balloon-booking-state-pill";

import { reportSwallowedError } from "@/core/logging/swallowed-error-log";
import { formatAud } from "@/features/sales/ui/sales-presenter";
import { HoldToConfirmButton } from "@/features/screen-messages/hold-to-confirm-button";
import { PosButton } from "@/ui/controls/pos-button";
import { createPosStyles, posColors, usePosThemeVersion } from "@/ui/theme";

type Feedback = Readonly<{ text: string; tone: "good" | "bad" }>;

/** 列表右侧：一个预定的全部信息和能做的操作。换一个预定时由外面重新挂载。 */
export function BalloonBookingDetail({
  locale,
  nowMs,
  onAction,
  record,
  service,
  t,
}: Readonly<{
  locale: BalloonBookingLocale;
  nowMs: number;
  onAction(kind: BalloonBookingActionKind): void;
  record: BalloonBookingRecord;
  service: BalloonBookingRuntimeService;
  t: BalloonBookingText;
}>) {
  usePosThemeVersion();
  const { booking } = record;
  const zone = booking.timeZoneId;
  const [busy, setBusy] = useState<"print" | "save" | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const run = async (
    kind: "print" | "save",
    work: () => Promise<Feedback | null>,
  ) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(kind);
    setFeedback(null);
    let result: Feedback | null;
    try {
      result = await work();
    } catch (error) {
      reportSwallowedError({
        area: "balloon-booking",
        action: `list-${kind}`,
        error,
        context: { bookingGuid: booking.bookingGuid },
      });
      result = { text: t("reminder.failed"), tone: "bad" };
    }
    inFlight.current = false;
    if (!mounted.current) return;
    setBusy(null);
    setFeedback(result);
  };
  const reprint = () =>
    void run("print", async () => {
      const outcome = await service.print({ booking, reprint: true });
      return {
        text: t(`print.${outcome}`),
        tone: outcome === "printed" ? "good" : "bad",
      };
    });
  const save = (work: () => Promise<void>) =>
    void run("save", async () => {
      await work();
      return null;
    });

  const { inflation, others } = splitInflationItems(
    booking.items,
    (productCode) => service.isInflationItem(productCode),
  );
  const next = nextBalloonBookingReminder(booking, nowMs);
  const pending = booking.status === "Pending";
  const reason = BALLOON_BOOKING_CANCEL_REASONS.find(
    (code) => code === booking.cancelReason,
  );
  const joined = (...parts: readonly (string | null)[]) =>
    parts.filter(Boolean).join(" · ");

  return (
    <View style={styles.detail} testID="balloon-detail">
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.head}>
          <View style={styles.customer}>
            <Text style={styles.name} testID="balloon-detail-name">
              {booking.customerName || t("detail.purged")}
            </Text>
            {booking.customerPhone ? (
              <View style={styles.phoneRow}>
                <MaterialCommunityIcons
                  accessible={false}
                  color={posColors.mutedInk}
                  name="phone"
                  size={18}
                />
                <Text style={styles.phone}>{formatPhone(booking.customerPhone)}</Text>
              </View>
            ) : null}
          </View>
          <View style={styles.pickup}>
            <Text style={styles.clock}>{formatClock(booking.pickupAtMs, zone)}</Text>
            <Text style={styles.day}>
              {formatDay(booking.pickupAtMs, nowMs, zone, locale)}
            </Text>
            {/* 标签自己固定靠左，包一层才能跟着这一列靠右。 */}
            <View>
              <BalloonBookingStatePill locale={locale} nowMs={nowMs} record={record} t={t} />
            </View>
          </View>
        </View>
        {booking.note ? (
          <View style={styles.note}>
            <MaterialCommunityIcons
              accessible={false}
              color={posColors.yellowInk}
              name="note-text-outline"
              size={20}
            />
            <Text style={styles.noteText}>{booking.note}</Text>
          </View>
        ) : null}
        <View>
          {[...inflation, ...others].map((item, index) => {
            const other = index >= inflation.length;
            return (
              <View key={`${item.productCode}:${index}`} style={styles.item}>
                <Text style={[styles.quantity, other && styles.muted]}>
                  {`×${item.quantity}`}
                </Text>
                <Text style={[styles.itemName, other && styles.muted]}>
                  {item.name}
                </Text>
              </View>
            );
          })}
        </View>
        <View>
          <Fact
            label={t("detail.order")}
            value={joined(
              booking.orderNo,
              booking.orderTotalCents === null
                ? null
                : formatAud(booking.orderTotalCents, locale),
            )}
          />
          <Fact
            label={t("detail.booked")}
            value={joined(
              formatDateClock(booking.createdAtMs, zone, locale),
              booking.createdByCashierName,
              booking.createdByDeviceCode,
            )}
          />
          {booking.updatedAtMs !== booking.createdAtMs ? (
            <Fact
              label={t("detail.updated")}
              value={joined(
                formatDateClock(booking.updatedAtMs, zone, locale),
                booking.updatedByCashierName,
                booking.updatedByDeviceCode,
              )}
            />
          ) : null}
          {pending && next !== null ? (
            <Fact
              label={t("detail.nextReminder")}
              value={
                next === booking.snoozedUntilMs
                  ? t("detail.snoozedUntil", {
                      time: formatDayClock(next, nowMs, zone, locale),
                    })
                  : formatDayClock(next, nowMs, zone, locale)
              }
            />
          ) : null}
          {booking.status === "Cancelled" && booking.cancelReason ? (
            <Fact
              label={t("detail.cancelReason")}
              value={reason ? t(`cancel.reason.${reason}`) : booking.cancelReason}
            />
          ) : null}
        </View>
      </ScrollView>
      <View style={styles.actions}>
        {feedback ? (
          <Text
            accessibilityRole="alert"
            style={[styles.feedback, feedback.tone === "bad" && styles.feedbackBad]}
            testID="balloon-detail-feedback"
          >
            {feedback.text}
          </Text>
        ) : null}
        {booking.status === "Cancelled" ? null : (
          <View style={styles.row}>
            {pending ? (
              <PosButton
                disabled={busy !== null}
                fill
                icon="calendar-edit"
                label={t("action.changeTime")}
                onPress={() => onAction("reschedule")}
                size="medium"
                sound="navigate"
                testID="balloon-detail-reschedule"
              />
            ) : (
              <PosButton
                disabled={busy !== null}
                fill
                icon="undo-variant"
                label={t("action.reopen")}
                onPress={() => save(() => service.reopen(booking))}
                size="medium"
                testID="balloon-detail-reopen"
              />
            )}
            <PosButton
              disabled={busy !== null}
              fill
              icon="printer-outline"
              label={t(busy === "print" ? "print.printing" : "action.reprint")}
              onPress={reprint}
              size="medium"
              testID="balloon-detail-reprint"
            />
            {pending ? (
              <PosButton
                disabled={busy !== null}
                fill
                label={t("action.cancel")}
                onPress={() => onAction("cancel")}
                size="medium"
                sound="navigate"
                testID="balloon-detail-cancel"
                tone="danger"
              />
            ) : null}
          </View>
        )}
        {pending ? (
          <View style={styles.row}>
            <HoldToConfirmButton
              busy={busy === "save"}
              busyLabel={t("action.saving")}
              holdingLabel={t("action.holding")}
              label={t("action.done")}
              onConfirmed={() => save(() => service.complete(booking))}
              testID="balloon-detail-done"
            />
          </View>
        ) : null}
      </View>
    </View>
  );
}

function Fact({ label, value }: Readonly<{ label: string; value: string }>) {
  return (
    <View style={styles.fact}>
      <Text style={styles.factLabel}>{label}</Text>
      <Text style={styles.factValue}>{value}</Text>
    </View>
  );
}

const styles = createPosStyles((colors) => ({
  detail: { flex: 1 },
  content: { gap: 14, padding: 20 },
  head: { flexDirection: "row", gap: 16, justifyContent: "space-between" },
  customer: { flex: 1, gap: 4, minWidth: 0 },
  name: { color: colors.ink, fontSize: 27, fontWeight: "900", lineHeight: 34 },
  phoneRow: { alignItems: "center", flexDirection: "row", gap: 8 },
  phone: {
    color: colors.ink,
    fontSize: 20,
    fontVariant: ["tabular-nums"],
    fontWeight: "700",
  },
  pickup: { alignItems: "flex-end", gap: 4 },
  clock: {
    color: colors.ink,
    fontSize: 27,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
  },
  day: { color: colors.mutedInk, fontSize: 15, fontWeight: "700" },
  note: {
    alignItems: "flex-start",
    backgroundColor: colors.yellowSoft,
    borderColor: colors.yellowBorder,
    borderRadius: 10,
    borderWidth: 1,
    flexDirection: "row",
    gap: 10,
    padding: 12,
  },
  noteText: {
    color: colors.yellowInk,
    flex: 1,
    fontSize: 16,
    fontWeight: "700",
    lineHeight: 22,
  },
  item: {
    borderTopColor: colors.border,
    borderTopWidth: 1,
    flexDirection: "row",
    gap: 14,
    paddingVertical: 11,
  },
  quantity: {
    color: colors.accent,
    fontSize: 18,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
    minWidth: 36,
  },
  itemName: { color: colors.ink, flex: 1, fontSize: 16, fontWeight: "700", lineHeight: 22 },
  muted: { color: colors.mutedInk, fontWeight: "600" },
  fact: {
    borderTopColor: colors.border,
    borderTopWidth: 1,
    flexDirection: "row",
    gap: 14,
    paddingVertical: 9,
  },
  factLabel: { color: colors.mutedInk, fontSize: 15, width: 96 },
  factValue: { color: colors.ink, flex: 1, fontSize: 15, fontWeight: "700", lineHeight: 21 },
  actions: {
    borderTopColor: colors.border,
    borderTopWidth: 1,
    gap: 12,
    padding: 16,
  },
  row: { flexDirection: "row", gap: 10 },
  feedback: { color: colors.green, fontSize: 15, fontWeight: "700", lineHeight: 21 },
  feedbackBad: { color: colors.red },
}));
