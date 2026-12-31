import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, ScrollView, Text, View } from "react-native";

import {
  splitInflationItems,
  type BalloonBookingRuntimeService,
} from "../balloon-booking-runtime";
import {
  formatClock,
  formatDayClock,
  type BalloonBookingLocale,
} from "../balloon-booking-time";
import type { BalloonBookingOrder } from "../balloon-booking-types";

import {
  useBalloonBookingSnapshot,
  useBalloonBookingText,
} from "./use-balloon-booking";

import { reportSwallowedError } from "@/core/logging/swallowed-error-log";
import { formatAud } from "@/features/sales/ui/sales-presenter";
import { PosPill } from "@/ui/controls/pos-pill";
import { PosPressable } from "@/ui/controls/pos-pressable";
import { RouteHidScannerCapture } from "@/ui/scanner/scanner-route-bridge";
import { PosPageHeader, PosScreenFrame } from "@/ui/shell/pos-screen-frame";
import {
  createPosStyles,
  posColors,
  posRadius,
  posTouch,
  usePosThemeVersion,
} from "@/ui/theme";

export const BALLOON_BOOKING_NEW_PATH = "/balloon-booking-new";

/** 从特殊商品页或预定列表进来登记：扫顾客小票，或从这台今天的订单里选一张。 */
export function BalloonBookingOrderPickerScreen({
  locale,
  onBack,
  onPick,
  service,
}: Readonly<{
  locale: BalloonBookingLocale;
  onBack(): void;
  onPick(order: BalloonBookingOrder): void;
  service: BalloonBookingRuntimeService;
}>) {
  usePosThemeVersion();
  const t = useBalloonBookingText(locale);
  // 别的收银机刚登记的也要马上置灰。
  const { timeZoneId } = useBalloonBookingSnapshot(service);
  const [orders, setOrders] = useState<readonly BalloonBookingOrder[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const mounted = useRef(true);
  const lookup = useRef(0);

  useEffect(() => {
    mounted.current = true;
    service.listTodayOrders().then(
      (next) => {
        if (mounted.current) setOrders(next);
      },
      (error: unknown) => {
        reportSwallowedError({ area: "balloon-booking", action: "list-today-orders", error });
        // 读不出来仍然可以扫小票。
        if (mounted.current) setOrders([]);
      },
    );
    return () => {
      mounted.current = false;
    };
  }, [service]);

  const handleScan = useCallback(
    (code: string) => {
      // 连扫两张时只认最后一张。
      const current = ++lookup.current;
      const settle = (next: string | null) => {
        if (!mounted.current || current !== lookup.current) return;
        setSearching(false);
        setMessage(next);
      };
      setSearching(true);
      setMessage(null);
      service.findOrderByReceiptCode(code).then(
        (result) => {
          if (!mounted.current || current !== lookup.current) return;
          if (result.status !== "found") {
            settle(t(result.status === "offline" ? "picker.offline" : "picker.notFound"));
            return;
          }
          const booked = service.findByOrder(result.order.orderGuid)?.booking;
          if (booked) {
            settle(
              t("error.alreadyBooked", {
                name: booked.customerName,
                pickup: formatDayClock(
                  booked.pickupAtMs, service.serverNow(), timeZoneId, locale,
                ),
              }),
            );
            return;
          }
          settle(null);
          onPick(result.order);
        },
        (error: unknown) => {
          reportSwallowedError({ area: "balloon-booking", action: "find-receipt", error });
          settle(t("picker.notFound"));
        },
      );
    },
    [locale, onPick, service, t, timeZoneId],
  );

  return (
    <PosScreenFrame
      active="none"
      header={
        <PosPageHeader
          backLabel={t("back")}
          backTestID="balloon-picker-back"
          onBack={onBack}
          subtitle={t("picker.subtitle")}
          title={t("picker.title")}
        />
      }
      testID="balloon-picker-screen"
    >
      <RouteHidScannerCapture
        context="product"
        onScan={handleScan}
        path={BALLOON_BOOKING_NEW_PATH}
      />
      <ScrollView contentContainerStyle={styles.content} focusable={false}>
        <View style={styles.scan} testID="balloon-picker-scan">
          {searching ? (
            <ActivityIndicator color={posColors.accent} size="large" />
          ) : (
            <MaterialCommunityIcons
              accessible={false}
              color={posColors.accent}
              name="barcode-scan"
              size={40}
            />
          )}
          <Text style={styles.scanText}>
            {t(searching ? "picker.scanning" : "picker.scan")}
          </Text>
        </View>
        {message ? (
          <Text
            accessibilityRole="alert"
            style={styles.message}
            testID="balloon-picker-message"
          >
            {message}
          </Text>
        ) : null}
        <Text style={styles.label}>{t("picker.recent")}</Text>
        {orders === null || orders.length === 0 ? (
          <Text style={styles.empty} testID="balloon-picker-empty">
            {t(orders === null ? "picker.loading" : "picker.empty")}
          </Text>
        ) : (
          <View style={styles.list}>
            {orders.map((order) => {
              const booked = service.findByOrder(order.orderGuid) !== null;
              const { inflation } = splitInflationItems(
                order.items,
                service.isInflationItem,
              );
              return (
                <PosPressable
                  accessibilityLabel={t("order", { orderNo: order.orderNo })}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: booked }}
                  disabled={booked}
                  key={order.orderGuid}
                  onPress={() => onPick(order)}
                  sound="navigate"
                  style={({ pressed }) => [
                    styles.row,
                    booked && styles.rowBooked,
                    pressed && !booked && styles.rowPressed,
                  ]}
                  testID={`balloon-picker-order-${order.orderNo}`}
                >
                  <View style={styles.rowHead}>
                    <Text style={[styles.orderNo, booked && styles.muted]}>
                      {order.orderNo}
                    </Text>
                    <Text style={styles.time}>
                      {formatClock(order.soldAtMs, timeZoneId)}
                    </Text>
                  </View>
                  <Text
                    numberOfLines={2}
                    style={[styles.items, booked && styles.muted]}
                  >
                    {inflation.map((item) => `${item.name} ×${item.quantity}`).join(" · ")}
                  </Text>
                  <Text style={[styles.amount, booked && styles.muted]}>
                    {formatAud(order.totalCents, locale)}
                  </Text>
                  {booked ? (
                    <PosPill label={t("picker.booked")} tone="good" />
                  ) : (
                    <MaterialCommunityIcons
                      accessible={false}
                      color={posColors.ink}
                      name="chevron-right"
                      size={26}
                    />
                  )}
                </PosPressable>
              );
            })}
          </View>
        )}
      </ScrollView>
    </PosScreenFrame>
  );
}

const styles = createPosStyles((colors) => ({
  content: { alignSelf: "center", gap: 14, maxWidth: 900, padding: 18, width: "100%" },
  scan: {
    alignItems: "center",
    backgroundColor: colors.accentSoft,
    borderColor: colors.accent,
    borderRadius: posRadius.large,
    borderStyle: "dashed",
    borderWidth: 2,
    flexDirection: "row",
    gap: 16,
    justifyContent: "center",
    minHeight: 112,
    padding: 18,
  },
  scanText: { color: colors.accent, flexShrink: 1, fontSize: 22, fontWeight: "900" },
  message: { color: colors.red, fontSize: 16, fontWeight: "700", lineHeight: 23 },
  label: { color: colors.mutedInk, fontSize: 15, fontWeight: "700" },
  empty: { color: colors.mutedInk, fontSize: 16, fontWeight: "600", paddingVertical: 12 },
  list: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.large,
    borderWidth: 1,
    overflow: "hidden",
  },
  row: {
    alignItems: "center",
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: 16,
    minHeight: posTouch.large,
    paddingHorizontal: 18,
    paddingVertical: 10,
  },
  rowBooked: { backgroundColor: colors.surfaceAlt },
  rowPressed: { backgroundColor: colors.selectedSurface },
  rowHead: { width: 120 },
  orderNo: { color: colors.ink, fontSize: 18, fontWeight: "900" },
  time: { color: colors.mutedInk, fontSize: 14, fontWeight: "600" },
  items: { color: colors.ink, flex: 1, fontSize: 16, fontWeight: "700", minWidth: 0 },
  amount: {
    color: colors.ink,
    fontSize: 18,
    fontVariant: ["tabular-nums"],
    fontWeight: "800",
  },
  muted: { color: colors.mutedInk },
}));
