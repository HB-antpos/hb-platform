import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import { StyleSheet, View } from "react-native";

import {
  dueBalloonReminders,
  EMPTY_BALLOON_REMINDER_BOARD,
  reduceBalloonReminders,
  type BalloonReminderEvent,
} from "./balloon-booking-board-state";
import type { BalloonBookingText } from "./balloon-booking-copy";
import {
  isBalloonBookingEditing,
  subscribeBalloonBookingEditing,
} from "./balloon-booking-editing";
import {
  inflationQuantity,
  splitInflationItems,
  type BalloonBookingRuntimeService,
} from "./balloon-booking-runtime";
import type { BalloonBookingNotice } from "./balloon-booking-service";
import { formatClock, type BalloonBookingLocale } from "./balloon-booking-time";
import type { BalloonBooking } from "./balloon-booking-types";
import {
  BalloonBookingActionDialog,
  type BalloonBookingActionKind,
} from "./ui/balloon-booking-action-dialog";
import { itemSummary, pickupState } from "./ui/balloon-booking-format";
import { BalloonBookingReminderCard } from "./ui/balloon-booking-reminder-card";
import { BalloonBookingStrip } from "./ui/balloon-booking-strip";
import {
  useBalloonBookingSnapshot,
  useBalloonBookingText,
  useServerNow,
} from "./ui/use-balloon-booking";

import type { ScreenMessageCompletedSale } from "@/features/screen-messages/screen-message-completed-sale-bar";
import { SCREEN_MESSAGE_LAYER_Z_INDEX } from "@/features/screen-messages/screen-message-host";
import { useFloatingBoardSlot } from "@/ui/shell/floating-board-slot";
import { usePosThemeVersion } from "@/ui/theme";

/** 多久核一次有没有到点的预定；弹窗开着时也按它核是否开始收银。 */
export const BALLOON_REMINDER_TICK_MS = 1_000;
/** 只有提示条时，读一次收银状态要查本机账本，放慢到 3 秒；收完单会立刻重读，不靠它。 */
export const BALLOON_REMINDER_STRIP_SAMPLE_MS = 3_000;

export type BalloonBookingReminderHostProps = Readonly<{
  cashier: Readonly<{ name: string }> | null;
  completedSale: ScreenMessageCompletedSale | null;
  deviceCode: string | null;
  locale: BalloonBookingLocale;
  playChime(): void;
  /**
   * 是不是正在收银。引用变化（切到付款页、刚收完一单）时立刻重读，所以付款一完成就能弹。
   * 抛错时沿用上一次的结果；一次都没读到过，按正在收银处理。
   */
  readSelling(): Promise<boolean>;
  service: BalloonBookingRuntimeService;
}>;

/**
 * 充气提醒的宿主：看有没有到点的、采样是否在收银、推进状态机，画出大弹窗或提示条。
 * 只在开关打开、设备已认证时挂载；卸载就什么都不显示。
 */
export function BalloonBookingReminderHost({
  cashier,
  completedSale,
  deviceCode,
  locale,
  playChime,
  readSelling,
  service,
}: BalloonBookingReminderHostProps) {
  usePosThemeVersion();
  const t = useBalloonBookingText(locale);
  const { notice, records } = useBalloonBookingSnapshot(service);
  const [board, setBoard] = useState(EMPTY_BALLOON_REMINDER_BOARD);
  const boardRef = useRef(board);
  const [action, setAction] = useState<Readonly<{
    booking: BalloonBooking;
    kind: BalloonBookingActionKind;
  }> | null>(null);
  const playChimeRef = useRef(playChime);
  playChimeRef.current = playChime;
  // 上一次读到的「在不在收银」；重读期间和读失败时沿用。
  const sellingRef = useRef(true);

  const dispatch = useCallback((event: BalloonReminderEvent) => {
    const { board: next, chime } = reduceBalloonReminders(boardRef.current, event);
    if (next !== boardRef.current) {
      boardRef.current = next;
      setBoard(next);
    }
    if (chime) playChimeRef.current();
  }, []);

  useEffect(() => {
    let cancelled = false;
    let sampling = false;
    let sampledAtMs: number | null = null;
    const due = () =>
      dueBalloonReminders(service.getSnapshot().records, service.serverNow());
    const tick = () =>
      dispatch({
        type: "tick",
        busy: sellingRef.current || isBalloonBookingEditing(),
        nowMs: Date.now(),
        reminders: due(),
      });
    const step = async () => {
      if (sampling) return;
      const sampleDue =
        boardRef.current.form !== "strip" ||
        sampledAtMs === null ||
        Date.now() - sampledAtMs >= BALLOON_REMINDER_STRIP_SAMPLE_MS;
      // 没有到点的就不去读收银状态：平时一天里绝大多数时间都是这样。
      if (sampleDue && due().length > 0) {
        sampling = true;
        sampledAtMs = Date.now();
        try {
          const selling = await readSelling();
          if (!cancelled) sellingRef.current = selling;
        } catch {
          // 沿用上一次的结果。
        } finally {
          sampling = false;
        }
        if (cancelled) return;
      }
      tick();
    };
    const run = () => void step();
    run();
    const timer = setInterval(run, BALLOON_REMINDER_TICK_MS);
    // 别的收银机处理了、本机点了「已充好」、开始或结束登记：马上反映，不等下一秒。
    const unsubscribe = [
      service.subscribe(run),
      subscribeBalloonBookingEditing(run),
    ];
    return () => {
      cancelled = true;
      clearInterval(timer);
      for (const stop of unsubscribe) stop();
    };
  }, [dispatch, readSelling, service]);

  const latest = (bookingGuid: string) =>
    records.find((record) => record.booking.bookingGuid === bookingGuid)?.booking;
  const selected = board.selectedGuid ? latest(board.selectedGuid) : undefined;

  // 延后 / 取消 / 改时间的面板单独记着：改完取货时间它就不再到点了，但还要等打印结果。
  const actionBooking = action
    ? (latest(action.booking.bookingGuid) ?? action.booking)
    : null;
  const actionStillDue =
    actionBooking !== null &&
    board.reminders.some(
      (reminder) => reminder.bookingGuid === actionBooking.bookingGuid,
    );
  const actionObsolete =
    actionBooking !== null &&
    // 别的收银机已经处理掉了；或者开始扫下一位顾客的商品，弹窗让出屏幕。
    (actionBooking.status !== "Pending" ||
      (board.form === "strip" && actionStillDue));
  useEffect(() => {
    if (actionObsolete) setAction(null);
  }, [actionObsolete]);
  const activeAction = actionObsolete ? null : action;

  const showCard = board.form === "card" && selected !== undefined;
  const form =
    activeAction || showCard
      ? "card"
      : notice || (board.form === "strip" && selected)
        ? "strip"
        : "none";
  // 收银屏消息正开着大卡片时先不出来，等它处理完。
  const visible = useFloatingBoardSlot("balloon", form);
  if (form === "none" || !visible) return null;

  return (
    <View pointerEvents="box-none" style={styles.layer} testID="balloon-reminder-layer">
      {activeAction && actionBooking ? (
        <ActionLayer
          booking={actionBooking}
          cashierSignedIn={cashier !== null}
          kind={activeAction.kind}
          locale={locale}
          onChangeKind={(kind) => setAction({ booking: actionBooking, kind })}
          onClose={() => setAction(null)}
          service={service}
        />
      ) : showCard ? (
        <CardLayer
          booking={selected}
          cashierName={cashier?.name ?? null}
          completedSale={completedSale}
          deviceCode={deviceCode}
          // 换了一个预定就重新挂载：按住进度和「正在保存」都从头开始。
          key={selected.bookingGuid}
          locale={locale}
          onAction={(kind) => setAction({ booking: selected, kind })}
          onCheckoutFirst={() =>
            dispatch({ type: "checkout-first", nowMs: Date.now() })
          }
          onSelect={(bookingGuid) => dispatch({ type: "select", bookingGuid })}
          queue={board.reminders.map((reminder) => reminder.bookingGuid)}
          service={service}
          t={t}
        />
      ) : notice ? (
        <BalloonBookingStrip
          body={noticeText(notice, t)}
          button={t("notice.dismiss")}
          icon="information-outline"
          lead={t("title")}
          onPress={service.dismissNotice}
          testID="balloon-notice-strip"
        />
      ) : selected ? (
        <StripLayer
          booking={selected}
          locale={locale}
          onOpen={() => dispatch({ type: "strip-pressed" })}
          opensAfterSale={board.reopenAfterSale}
          service={service}
          t={t}
          total={board.reminders.length}
        />
      ) : null}
    </View>
  );
}

export function noticeText(notice: BalloonBookingNotice, t: BalloonBookingText): string {
  return t(`notice.${notice.kind}`, {
    device: notice.booking?.updatedByDeviceCode ?? "",
    name: notice.booking?.customerName ?? "",
  });
}

// 「还有 57 分钟」要跟着走；只在真的显示时才计时。
function CardLayer(
  props: Omit<ComponentProps<typeof BalloonBookingReminderCard>, "nowMs">,
) {
  return (
    <BalloonBookingReminderCard {...props} nowMs={useServerNow(props.service)} />
  );
}

function ActionLayer(
  props: Omit<ComponentProps<typeof BalloonBookingActionDialog>, "nowMs">,
) {
  return (
    <BalloonBookingActionDialog {...props} nowMs={useServerNow(props.service)} />
  );
}

function StripLayer({
  booking,
  locale,
  onOpen,
  opensAfterSale,
  service,
  t,
  total,
}: Readonly<{
  booking: BalloonBooking;
  locale: BalloonBookingLocale;
  onOpen(): void;
  opensAfterSale: boolean;
  service: BalloonBookingRuntimeService;
  t: BalloonBookingText;
  total: number;
}>) {
  const nowMs = useServerNow(service);
  const state = pickupState(booking.pickupAtMs, nowMs, locale, t);
  const { inflation } = splitInflationItems(booking.items, (productCode) =>
    service.isInflationItem(productCode),
  );
  return (
    <BalloonBookingStrip
      body={t("strip.items", {
        count: inflationQuantity(inflation),
        items: itemSummary(inflation, locale),
        state: state.label,
      })}
      button={t("strip.open")}
      icon="balloon"
      lead={total > 1 ? `${t("title")} (${total})` : t("title")}
      meta={opensAfterSale ? t("strip.opensAfter") : null}
      onPress={onOpen}
      testID="balloon-reminder-strip"
      urgent={state.overdue}
      who={`${booking.customerName} · ${formatClock(booking.pickupAtMs, booking.timeZoneId)}`}
    />
  );
}

const styles = StyleSheet.create({
  // 和收银屏消息同一层（两块不会同时显示），低于更新提示；同样不设 elevation。
  layer: {
    ...StyleSheet.absoluteFillObject,
    zIndex: SCREEN_MESSAGE_LAYER_Z_INDEX,
  },
});
