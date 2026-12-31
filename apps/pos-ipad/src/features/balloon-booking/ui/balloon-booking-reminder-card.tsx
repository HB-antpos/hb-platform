import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useEffect, useRef, useState } from "react";
import { ScrollView, Text, View } from "react-native";

import type { BalloonBookingText } from "../balloon-booking-copy";
import { formatPhone } from "../balloon-booking-form";
import {
  inflationQuantity,
  splitInflationItems,
  type BalloonBookingRuntimeService,
} from "../balloon-booking-runtime";
import { formatDateClock, type BalloonBookingLocale } from "../balloon-booking-time";
import type { BalloonBooking } from "../balloon-booking-types";

import type { BalloonBookingActionKind } from "./balloon-booking-action-dialog";
import {
  BalloonBookingDialog,
  BalloonBookingDialogButton,
  BalloonBookingDialogHeader,
  balloonBookingDialogStyles as shared,
} from "./balloon-booking-dialog";
import { pickupState } from "./balloon-booking-format";

import { reportSwallowedError } from "@/core/logging/swallowed-error-log";
import { HoldToConfirmButton } from "@/features/screen-messages/hold-to-confirm-button";
import {
  ScreenMessageCompletedSaleBar,
  type ScreenMessageCompletedSale,
} from "@/features/screen-messages/screen-message-completed-sale-bar";
import { PosPressable } from "@/ui/controls/pos-pressable";
import {
  createPosStyles,
  posColors,
  posRadius,
  posTouch,
  usePosThemeVersion,
} from "@/ui/theme";

export type BalloonBookingReminderCardProps = Readonly<{
  booking: BalloonBooking;
  cashierName: string | null;
  /** 刚收完的那一单：弹窗会盖住找零，所以放在最上面照样显示。 */
  completedSale: ScreenMessageCompletedSale | null;
  deviceCode: string | null;
  locale: BalloonBookingLocale;
  nowMs: number;
  onAction(kind: BalloonBookingActionKind): void;
  onCheckoutFirst(): void;
  onSelect(bookingGuid: string): void;
  /** 所有到点的预定，按取货时间排。 */
  queue: readonly string[];
  service: BalloonBookingRuntimeService;
  t: BalloonBookingText;
}>;

/** 到点提醒的大弹窗：谁、几点取、充什么，四个按钮就地处理。 */
export function BalloonBookingReminderCard({
  booking,
  cashierName,
  completedSale,
  deviceCode,
  locale,
  nowMs,
  onAction,
  onCheckoutFirst,
  onSelect,
  queue,
  service,
  t,
}: BalloonBookingReminderCardProps) {
  usePosThemeVersion();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const complete = () => {
    if (saving) return;
    setSaving(true);
    setFailed(false);
    service.complete(booking).catch((error: unknown) => {
      reportSwallowedError({
        area: "balloon-booking",
        action: "complete",
        error,
        context: { bookingGuid: booking.bookingGuid },
      });
      if (!mounted.current) return;
      setSaving(false);
      setFailed(true);
    });
  };

  const state = pickupState(booking.pickupAtMs, nowMs, locale, t);
  const { inflation, others } = splitInflationItems(
    booking.items,
    (productCode) => service.isInflationItem(productCode),
  );
  const position = queue.indexOf(booking.bookingGuid);

  return (
    <BalloonBookingDialog testID="balloon-reminder-card">
      {completedSale ? (
        <ScreenMessageCompletedSaleBar
          key={completedSale.orderGuid}
          sale={completedSale}
        />
      ) : null}
      <BalloonBookingDialogHeader
        accessory={
          queue.length > 1 ? (
            <Pager
              onSelect={onSelect}
              position={position}
              queue={queue}
              t={t}
            />
          ) : null
        }
        booking={booking}
        icon="balloon"
        locale={locale}
        nowMs={nowMs}
        overdue={state.overdue}
        subtitle={t(state.overdue ? "reminder.overdueHint" : "reminder.hint")}
        t={t}
        title={t("reminder.title", { state: state.label })}
      />
      <View style={[shared.body, styles.body]}>
        <View style={styles.customer}>
          <Text numberOfLines={2} style={styles.name} testID="balloon-reminder-name">
            {booking.customerName}
          </Text>
          <Text style={styles.phone}>{formatPhone(booking.customerPhone)}</Text>
          {booking.note ? (
            <Text style={styles.noteBox}>{booking.note}</Text>
          ) : null}
          <Text style={styles.bookedBy}>
            {t("reminder.bookedBy", {
              name: booking.createdByCashierName,
              orderNo: booking.orderNo,
              time: formatDateClock(booking.createdAtMs, booking.timeZoneId, locale),
            })}
          </Text>
        </View>
        <View style={styles.items}>
          <Text style={styles.itemsTitle}>
            {t("reminder.items", { count: inflationQuantity(inflation) })}
          </Text>
          {/* 商品多时在框里滚动，按钮始终看得见。 */}
          <ScrollView contentContainerStyle={styles.itemsContent}>
            {inflation.map((item, index) => (
              <View key={`${item.productCode}:${index}`} style={styles.item}>
                <Text style={styles.itemQuantity}>{`×${item.quantity}`}</Text>
                <Text style={styles.itemName}>{item.name}</Text>
              </View>
            ))}
            {others.map((item, index) => (
              <View key={`other:${item.productCode}:${index}`} style={styles.item}>
                <Text style={[styles.itemQuantity, styles.other]}>
                  {`×${item.quantity}`}
                </Text>
                <Text style={[styles.itemName, styles.other]}>{item.name}</Text>
              </View>
            ))}
          </ScrollView>
        </View>
      </View>
      <View style={shared.footer}>
        {failed ? (
          <Text accessibilityRole="alert" style={shared.error}>
            {t("reminder.failed")}
          </Text>
        ) : null}
        <View style={shared.actions}>
          <BalloonBookingDialogButton
            disabled={saving}
            hint={t("reminder.checkoutFirstHint")}
            label={t("reminder.checkoutFirst")}
            onPress={onCheckoutFirst}
            testID="balloon-reminder-checkout-first"
            tone="quiet"
          />
          <BalloonBookingDialogButton
            disabled={saving}
            label={t("reminder.cancel")}
            onPress={() => onAction("cancel")}
            testID="balloon-reminder-cancel"
            tone="danger"
          />
          <BalloonBookingDialogButton
            disabled={saving}
            hint={t("reminder.snoozeHint")}
            label={t("reminder.snooze")}
            onPress={() => onAction("snooze")}
            testID="balloon-reminder-snooze"
            tone="soft"
          />
          <View style={styles.done}>
            <HoldToConfirmButton
              busy={saving}
              busyLabel={t("action.saving")}
              holdingLabel={t("action.holding")}
              label={t("reminder.done")}
              onConfirmed={complete}
              testID="balloon-reminder-done"
            />
          </View>
        </View>
        <View style={styles.foot}>
          <Text numberOfLines={1} style={styles.footText}>
            {cashierName ? (
              <>
                {t("reminder.handledBy")}
                <Text style={styles.footStrong}>{cashierName}</Text>
                {deviceCode ? ` · ${deviceCode}` : ""}
              </>
            ) : (
              deviceCode
            )}
          </Text>
          <Text numberOfLines={1} style={styles.footText}>
            {t("reminder.shared")}
          </Text>
        </View>
      </View>
    </BalloonBookingDialog>
  );
}

function Pager({
  onSelect,
  position,
  queue,
  t,
}: Readonly<{
  onSelect(bookingGuid: string): void;
  position: number;
  queue: readonly string[];
  t: BalloonBookingText;
}>) {
  const arrow = (
    target: string | undefined,
    icon: "chevron-left" | "chevron-right",
    label: string,
    testID: string,
  ) => (
    <PosPressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled: target === undefined }}
      disabled={target === undefined}
      focusable={false}
      onPress={() => {
        if (target !== undefined) onSelect(target);
      }}
      sound="tap"
      style={styles.arrow}
      testID={testID}
    >
      <MaterialCommunityIcons
        accessible={false}
        color={target === undefined ? posColors.disabledInk : posColors.ink}
        name={icon}
        size={26}
      />
    </PosPressable>
  );
  return (
    <View style={styles.pager}>
      {arrow(
        queue[position - 1],
        "chevron-left",
        t("reminder.previous"),
        "balloon-reminder-previous",
      )}
      <Text style={styles.pagerText} testID="balloon-reminder-position">
        {t("reminder.position", { position: position + 1, total: queue.length })}
      </Text>
      {arrow(
        queue[position + 1],
        "chevron-right",
        t("reminder.next"),
        "balloon-reminder-next",
      )}
    </View>
  );
}

const styles = createPosStyles((colors) => ({
  body: { flexDirection: "row", gap: 24 },
  customer: { flex: 1.1, gap: 6, minWidth: 0 },
  name: { color: colors.ink, fontSize: 34, fontWeight: "900", lineHeight: 41 },
  phone: {
    color: colors.ink,
    fontSize: 24,
    fontVariant: ["tabular-nums"],
    fontWeight: "700",
  },
  noteBox: {
    backgroundColor: colors.yellowSoft,
    borderColor: colors.yellowBorder,
    borderRadius: 10,
    borderWidth: 1,
    color: colors.yellowInk,
    fontSize: 18,
    fontWeight: "700",
    lineHeight: 25,
    marginTop: 6,
    overflow: "hidden",
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  bookedBy: { color: colors.mutedInk, fontSize: 14.5, lineHeight: 20, marginTop: 6 },
  items: {
    backgroundColor: colors.surfaceSunken,
    borderRadius: posRadius.large,
    flex: 1,
    flexShrink: 1,
    gap: 8,
    maxHeight: 250,
    minWidth: 0,
    paddingHorizontal: 18,
    paddingVertical: 14,
  },
  itemsTitle: { color: colors.mutedInk, fontSize: 15, fontWeight: "800" },
  itemsContent: { gap: 10 },
  item: { alignItems: "flex-start", flexDirection: "row", gap: 12 },
  itemQuantity: {
    color: colors.accent,
    fontSize: 20,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
    minWidth: 36,
  },
  itemName: {
    color: colors.ink,
    flex: 1,
    fontSize: 18,
    fontWeight: "700",
    lineHeight: 24,
  },
  // 不用充气的（纸盘、彩带）排在后面、灰一点，拿货时顺手核对。
  other: { color: colors.mutedInk, fontSize: 16, fontWeight: "600" },
  done: { flex: 2.1, flexDirection: "row" },
  foot: { flexDirection: "row", gap: 16, justifyContent: "space-between" },
  footText: { color: colors.mutedInk, flexShrink: 1, fontSize: 14 },
  footStrong: { color: colors.ink, fontWeight: "700" },
  pager: {
    alignItems: "center",
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.large,
    borderWidth: 1,
    flexDirection: "row",
    flexShrink: 0,
  },
  arrow: {
    alignItems: "center",
    height: posTouch.small,
    justifyContent: "center",
    width: posTouch.small,
  },
  pagerText: {
    color: colors.ink,
    fontSize: 16,
    fontVariant: ["tabular-nums"],
    fontWeight: "800",
  },
}));
