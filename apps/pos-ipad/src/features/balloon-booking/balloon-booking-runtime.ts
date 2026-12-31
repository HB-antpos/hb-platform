import type {
  BalloonBookingSearchInput,
  BalloonBookingSearchResult,
} from "./balloon-booking-api";
import type {
  BalloonBookingRegisterInput,
  BalloonBookingRegisterResult,
  BalloonBookingRescheduleResult,
  BalloonBookingSnapshot,
} from "./balloon-booking-service";
import type {
  BalloonBooking,
  BalloonBookingCancelReason,
  BalloonBookingItem,
  BalloonBookingOrder,
  BalloonBookingRecord,
} from "./balloon-booking-types";

/** 这几个操作要记下是谁做的：没人登录（锁屏、刚换班）时不做，界面提示先登录。 */
export type BalloonBookingCashierRequired = Readonly<{ status: "cashier-required" }>;

export type BalloonBookingOrderLookup =
  | Readonly<{ status: "found"; order: BalloonBookingOrder }>
  | Readonly<{ status: "not-found" }>
  /** 本机没有这张单，又连不上服务器：可能是别的收银机收的。 */
  | Readonly<{ status: "offline" }>;

/** skipped = 本机没启用或没配置打印机；对店员同样按「没打印出来」提示。 */
export type BalloonBookingPrintOutcome = "printed" | "failed" | "skipped";

export type BalloonBookingPrintInput = Readonly<{
  booking: BalloonBooking;
  /** 原订单的付款时间；不传时到本机订单里找，找不到就不印。 */
  soldAtMs?: number;
  reprint: boolean;
}>;

/**
 * 界面看到的充气预定：开关、列表、操作、找订单、打印都从这里走。
 * 门店、设备和收银员由组合根绑定，界面传不进来。
 */
export type BalloonBookingRuntimeService = Readonly<{
  /** 总部按店下发的开关，默认关：关着时不出现按钮、不拉预定、不弹提醒。 */
  isEnabled(): boolean;
  subscribeEnabled(listener: () => void): () => void;

  getSnapshot(): BalloonBookingSnapshot;
  subscribe(listener: () => void): () => void;
  dismissNotice(): void;
  serverNow(): number;
  isInflationItem(productCode: string): boolean;
  findByOrder(orderGuid: string): BalloonBookingRecord | null;
  search(input: BalloonBookingSearchInput): Promise<BalloonBookingSearchResult>;

  register(
    input: Omit<BalloonBookingRegisterInput, "cashier">,
  ): Promise<BalloonBookingRegisterResult | BalloonBookingCashierRequired>;
  complete(booking: BalloonBooking): Promise<void>;
  snooze(booking: BalloonBooking, snoozedUntilMs: number): Promise<void>;
  reopen(booking: BalloonBooking): Promise<void>;
  cancel(
    booking: BalloonBooking,
    reason: BalloonBookingCancelReason,
  ): Promise<Readonly<{ status: "saved" }> | BalloonBookingCashierRequired>;
  reschedule(
    booking: BalloonBooking,
    pickupAtMs: number,
  ): Promise<BalloonBookingRescheduleResult | BalloonBookingCashierRequired>;

  /** 刚在本机收完的那一单。 */
  loadOrder(orderGuid: string): Promise<BalloonBookingOrder | null>;
  /** 本机今天有充气商品的订单，最近的在前。 */
  listTodayOrders(): Promise<readonly BalloonBookingOrder[]>;
  /** 扫小票条码：先找本机，再找全店。 */
  findOrderByReceiptCode(code: string): Promise<BalloonBookingOrderLookup>;

  /** 打印两联；失败不影响已经存好的预定。 */
  print(input: BalloonBookingPrintInput): Promise<BalloonBookingPrintOutcome>;

  /** 收银屏消息轮询带回来的预定；bookings 为 null 表示这次没有新列表。 */
  acceptServerList(
    bookings: readonly BalloonBooking[] | null,
    requestedAtMs: number,
    serverTimeMs: number | null,
  ): Promise<void>;
  /** 每次轮询成功后顺带做：补传没传的操作，到点了核一次充气商品清单。 */
  syncInBackground(): void;
}>;

/**
 * 要充气的商品和其他商品分开。
 * 扫小票登记的订单可能一件都不在清单里（清单还没更新）：这时全部当作要充气的，不能写「要充 0 件」。
 */
export function splitInflationItems(
  items: readonly BalloonBookingItem[],
  isInflationItem: (productCode: string) => boolean,
): Readonly<{
  inflation: readonly BalloonBookingItem[];
  others: readonly BalloonBookingItem[];
}> {
  const inflation = items.filter((item) => isInflationItem(item.productCode));
  return inflation.length === 0
    ? { inflation: items, others: [] }
    : {
        inflation,
        others: items.filter((item) => !isInflationItem(item.productCode)),
      };
}

export function inflationQuantity(items: readonly BalloonBookingItem[]): number {
  const total = items.reduce((sum, item) => sum + item.quantity, 0);
  return Math.round(total * 1000) / 1000;
}
