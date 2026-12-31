/**
 * 气球充气预定的本机类型与常量。字段定义以
 * apps/pos-wpf/src/Hbpos.Contracts/BalloonBookings/BalloonBookingContracts.cs 为准；
 * 时间在本机一律用毫秒（UTC），金额一律用分，只在接口边界换算。
 */

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** 取货时间最早 30 分钟后；填表花了几分钟的，服务端放宽 5 分钟。 */
export const BALLOON_BOOKING_MIN_LEAD_MS = 30 * MINUTE_MS;
/** 取货时间最晚 14 天后。 */
export const BALLOON_BOOKING_MAX_LEAD_MS = 14 * DAY_MS;
/** 轮询只带「过点的和未来 48 小时内」的待充气预定。 */
export const BALLOON_BOOKING_PENDING_HORIZON_MS = 48 * HOUR_MS;
/** 已经过了取货时间的预定，一次最多延后 30 分钟。 */
export const BALLOON_BOOKING_MAX_OVERDUE_SNOOZE_MS = 30 * MINUTE_MS;
/** 姓名、电话在本机最多留到取货后 90 天，与服务端清空的口径一致。 */
export const BALLOON_BOOKING_RETENTION_MS = 90 * DAY_MS;

export const BALLOON_BOOKING_MAX_NAME_LENGTH = 40;
export const BALLOON_BOOKING_MAX_NOTE_LENGTH = 80;
export const BALLOON_BOOKING_MAX_ITEMS = 200;

export type BalloonBookingStatus = "Pending" | "Completed" | "Cancelled";

export const BALLOON_BOOKING_CANCEL_REASONS = [
  "CustomerDeclined",
  "WrongEntry",
  "Duplicate",
  "Other",
] as const;
export type BalloonBookingCancelReason =
  (typeof BALLOON_BOOKING_CANCEL_REASONS)[number];

export type BalloonBookingItem = Readonly<{
  productCode: string;
  itemNumber: string | null;
  name: string;
  quantity: number;
  lineTotalCents: number | null;
}>;

export type BalloonBooking = Readonly<{
  bookingGuid: string;
  orderGuid: string;
  orderNo: string;
  pickupAtMs: number;
  /** 门店所在时区（IANA）：显示和打印都按它换算，不按平板自己的时区。 */
  timeZoneId: string;
  /** 取货 90 天后服务端会清空，清空后是空串。 */
  customerName: string;
  customerPhone: string;
  note: string | null;
  items: readonly BalloonBookingItem[];
  orderTotalCents: number | null;
  status: BalloonBookingStatus;
  /** 取货时间是什么时候定下来的：登记，或最近一次改时间。 */
  scheduledAtMs: number;
  /** 全店一起延后到什么时候；这之前原定的提醒都跳过。 */
  snoozedUntilMs: number | null;
  cancelReason: string | null;
  /** 服务端版本号；0 = 服务器还没收到这个预定。 */
  revision: number;
  createdAtMs: number;
  createdByDeviceCode: string;
  createdByCashierName: string;
  updatedAtMs: number;
  updatedByDeviceCode: string;
  updatedByCashierName: string | null;
}>;

/** synced = 和服务器一致；pending = 有操作还没传上去；rejected = 服务器不收，需要店员处理。 */
export type BalloonBookingSyncState = "synced" | "pending" | "rejected";

/** 界面看到的一条预定。 */
export type BalloonBookingRecord = Readonly<{
  booking: BalloonBooking;
  sync: BalloonBookingSyncState;
}>;

export type BalloonBookingCashier = Readonly<{ id: string; name: string }>;

/** 可以登记充气的一张已付款订单。 */
export type BalloonBookingOrder = Readonly<{
  orderGuid: string;
  /** 小票条码上的 8 位短单号。 */
  orderNo: string;
  soldAtMs: number;
  totalCents: number;
  items: readonly BalloonBookingItem[];
}>;
