import type {
  BalloonBooking,
  BalloonBookingCancelReason,
  BalloonBookingCashier,
  BalloonBookingSyncState,
} from "./balloon-booking-types";

/** 本机存的一条预定。booking 是屏幕上看到的样子，已经包含还没传上去的操作。 */
export type BalloonBookingRow = Readonly<{
  storeCode: string;
  booking: BalloonBooking;
  /**
   * 服务器最后一次确认过的版本号；null = 服务器还没收到登记。
   * 补传只用它，不用本机估计的版本：对不上就说明别的收银机先处理了。
   */
  serverRevision: number | null;
  sync: BalloonBookingSyncState;
  /** 最后一次由服务器确认的本机时间；轮询结果比它旧就不能拿来删这一条。 */
  confirmedAtMs: number | null;
}>;

export type BalloonBookingActionPayload =
  | Readonly<{ kind: "create"; registeredAtMs: number; cashier: BalloonBookingCashier }>
  | Readonly<{ kind: "complete"; cashier: BalloonBookingCashier | null }>
  | Readonly<{ kind: "reopen"; cashier: BalloonBookingCashier | null }>
  | Readonly<{
      kind: "snooze";
      snoozedUntilMs: number;
      cashier: BalloonBookingCashier | null;
    }>
  | Readonly<{
      kind: "cancel";
      reason: BalloonBookingCancelReason;
      cashier: BalloonBookingCashier;
    }>
  | Readonly<{ kind: "reprint"; cashier: BalloonBookingCashier | null }>;

/** 一次还没传上去的操作，按 seq 从小到大逐个补传。 */
export type BalloonBookingQueuedAction = Readonly<{
  seq: number;
  storeCode: string;
  bookingGuid: string;
  /** 每次点击生成一个，重发不变：服务器靠它认出「这一次其实已经成功了」。 */
  actionGuid: string;
  payload: BalloonBookingActionPayload;
}>;

/** 一次原子改动：要么全写进去，要么全不写。 */
export type BalloonBookingChange = Readonly<{
  upsert?: readonly BalloonBookingRow[];
  /** 删除预定，连同它没传的操作。 */
  remove?: readonly string[];
  enqueue?: readonly BalloonBookingQueuedAction[];
  dequeue?: readonly number[];
}>;

export type BalloonInflationItemSnapshot = Readonly<{
  hash: string;
  productCodes: readonly string[];
  /** 服务器给的门店时区，以及它是哪家店的：清单全部门店共用，时区不是，换店后要重新拿。 */
  timeZone: Readonly<{ storeCode: string; id: string }> | null;
}>;

export interface BalloonBookingStorePort {
  load(storeCode: string): Promise<
    Readonly<{
      rows: readonly BalloonBookingRow[];
      actions: readonly BalloonBookingQueuedAction[];
      /** 全部门店里用过的最大序号：换过店的平板上，旧店没传的操作还占着号。 */
      lastSeq: number;
    }>
  >;
  apply(change: BalloonBookingChange): Promise<void>;
  /** 清掉取货时间早于这一刻的预定：姓名、电话不在本机长期保留。 */
  purgeBefore(pickupBeforeMs: number): Promise<void>;
  loadInflationItems(): Promise<BalloonInflationItemSnapshot | null>;
  saveInflationItems(snapshot: BalloonInflationItemSnapshot): Promise<void>;
}
