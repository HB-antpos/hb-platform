import type { BalloonBookingRuntimeService } from "./balloon-booking-runtime";
import type { BalloonBookingSnapshot } from "./balloon-booking-service";
import type { BalloonBooking, BalloonBookingRecord } from "./balloon-booking-types";

/** 只给界面测试用的假服务：操作只改内存，时间跟着测试里的假时钟走。 */
export const TEST_TIME_ZONE = "Australia/Sydney";

export function testBooking(overrides: Partial<BalloonBooking> = {}): BalloonBooking {
  const now = Date.now();
  return {
    bookingGuid: "booking-1",
    cancelReason: null,
    createdAtMs: now - 86_400_000,
    createdByCashierName: "Mia",
    createdByDeviceCode: "POS_1042_0001",
    customerName: "Sarah Chen",
    customerPhone: "0412345678",
    items: [
      { itemNumber: "B86", lineTotalCents: 1600, name: "86CM NUMBER FOIL", productCode: "foil", quantity: 2 },
      { itemNumber: "P20", lineTotalCents: 350, name: "PARTY PLATES", productCode: "plates", quantity: 1 },
    ],
    note: "Numbers 3 and 0",
    orderGuid: "order-1",
    orderNo: "8F2C41D7",
    orderTotalCents: 1950,
    pickupAtMs: now + 57 * 60_000,
    revision: 1,
    scheduledAtMs: now - 86_400_000,
    snoozedUntilMs: null,
    status: "Pending",
    timeZoneId: TEST_TIME_ZONE,
    updatedAtMs: now - 86_400_000,
    updatedByCashierName: "Mia",
    updatedByDeviceCode: "POS_1042_0001",
    ...overrides,
  };
}

export function createTestBalloonBookingService(
  bookings: readonly BalloonBooking[] = [],
  overrides: Partial<BalloonBookingRuntimeService> = {},
) {
  const listeners = new Set<() => void>();
  let enabled = true;
  let snapshot: BalloonBookingSnapshot = {
    clockOffsetMs: 0,
    notice: null,
    records: bookings.map((booking): BalloonBookingRecord => ({ booking, sync: "synced" })),
    timeZoneId: TEST_TIME_ZONE,
  };
  const publish = (next: Partial<BalloonBookingSnapshot>) => {
    snapshot = { ...snapshot, ...next };
    for (const listener of [...listeners]) listener();
  };
  const patch = (bookingGuid: string, change: Partial<BalloonBooking>) =>
    publish({
      records: snapshot.records.map((record) =>
        record.booking.bookingGuid === bookingGuid
          ? { ...record, booking: { ...record.booking, ...change } }
          : record,
      ),
    });
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const service: BalloonBookingRuntimeService = {
    acceptServerList: async () => undefined,
    cancel: async (booking, cancelReason) => {
      patch(booking.bookingGuid, { cancelReason, status: "Cancelled" });
      return { status: "saved" };
    },
    complete: async (booking) => patch(booking.bookingGuid, { status: "Completed" }),
    dismissNotice: () => publish({ notice: null }),
    findByOrder: (orderGuid) =>
      snapshot.records.find(
        ({ booking }) =>
          booking.orderGuid === orderGuid && booking.status !== "Cancelled",
      ) ?? null,
    findOrderByReceiptCode: async () => ({ status: "not-found" }),
    getSnapshot: () => snapshot,
    isEnabled: () => enabled,
    isInflationItem: (productCode) => productCode === "foil",
    listTodayOrders: async () => [],
    loadOrder: async () => null,
    print: async () => "printed",
    register: async () => ({ status: "cashier-required" }),
    reopen: async (booking) => patch(booking.bookingGuid, { status: "Pending" }),
    reschedule: async (booking, pickupAtMs) => {
      const change = { pickupAtMs, scheduledAtMs: Date.now(), snoozedUntilMs: null };
      patch(booking.bookingGuid, change);
      return { status: "saved", booking: { ...booking, ...change } };
    },
    search: async () => ({ bookings: [], hasMore: false, serverTimeMs: Date.now() }),
    serverNow: () => Date.now(),
    snooze: async (booking, snoozedUntilMs) =>
      patch(booking.bookingGuid, { snoozedUntilMs }),
    subscribe,
    subscribeEnabled: subscribe,
    syncInBackground: () => undefined,
    ...overrides,
  };
  return {
    patch,
    publish,
    service,
    setEnabled(next: boolean) {
      enabled = next;
      for (const listener of [...listeners]) listener();
    },
  };
}
