import assert from "node:assert/strict";
import test from "node:test";

import {
  HbposBalloonBookingApi,
  normalizeBalloonBooking,
  normalizeBalloonBookings,
} from "./balloon-booking-api";

import {
  HbposApiError,
  type HbposTransport,
  type HbposTransportRequest,
} from "@/core/api/hbpos-api";

const DTO = {
  bookingGuid: "AAAAAAAA-0000-4000-8000-000000000001",
  orderGuid: "BBBBBBBB-0000-4000-8000-000000000001",
  orderNo: "6E0F13AB",
  pickupAtUtc: "2027-01-02T05:30:00+00:00",
  timeZoneId: "Australia/Brisbane",
  customerName: "Test Customer",
  customerPhone: "0400000000",
  note: null,
  items: [
    { productCode: "P1", itemNumber: "L301", name: "Bouquet", quantity: 2, lineTotal: 39.98 },
    { productCode: "P2", name: "", quantity: 1 },
  ],
  orderTotal: 44.97,
  status: "Pending",
  scheduledAtUtc: "2027-01-01T00:00:00+00:00",
  snoozedUntilUtc: null,
  cancelReason: null,
  revision: 3,
  createdAtUtc: "2027-01-01T00:00:01+00:00",
  createdByDeviceCode: "POS_1",
  createdByCashierName: "Amy",
  updatedAtUtc: "2027-01-01T00:00:01+00:00",
  updatedByDeviceCode: "POS_1",
  updatedByCashierName: null,
};

function apiWith(respond: (request: HbposTransportRequest) => { status: number; data: unknown }) {
  const requests: HbposTransportRequest[] = [];
  const transport: HbposTransport = {
    request: async <T,>(request: HbposTransportRequest) => {
      requests.push(request);
      const { data, status } = respond(request);
      return { status, data: data as T };
    },
  };
  return { api: new HbposBalloonBookingApi(transport), requests };
}

const ACTION = {
  bookingGuid: "aaaaaaaa-0000-4000-8000-000000000001",
  actionGuid: "cccccccc-0000-4000-8000-000000000001",
  revision: 3,
  cashier: null,
};

test("返回值整理：金额换成分、编号转小写、坏的商品行丢掉", () => {
  const booking = normalizeBalloonBooking(DTO);
  assert.equal(booking?.bookingGuid, "aaaaaaaa-0000-4000-8000-000000000001");
  assert.equal(booking?.orderTotalCents, 4497);
  assert.deepEqual(booking?.items, [
    { productCode: "P1", itemNumber: "L301", name: "Bouquet", quantity: 2, lineTotalCents: 3998 },
  ]);
  assert.equal(booking?.pickupAtMs, Date.parse("2027-01-02T05:30:00Z"));
});

test("返回值整理：没有列表是 null（保留本机的），坏的一条只丢它自己", () => {
  assert.equal(normalizeBalloonBookings(null), null);
  assert.equal(normalizeBalloonBookings(undefined), null);
  assert.deepEqual(normalizeBalloonBookings([]), []);
  assert.equal(
    normalizeBalloonBookings([DTO, { ...DTO, revision: 0 }, { ...DTO, status: "Lost" }, null])?.length,
    1,
  );
});

test("409 带着最新的那一条，分清「别人先处理」和「这张单已登记」", async () => {
  const conflict = apiWith(() => ({
    status: 409,
    data: { success: false, errorCode: "BALLOON_BOOKING_CONFLICT", data: { ...DTO, status: "Completed", revision: 4 } },
  }));
  const result = await conflict.api.complete(ACTION);
  assert.equal(result.ok, false);
  assert.ok(!result.ok);
  assert.equal(result.failure, "conflict");
  assert.equal(result.booking?.status, "Completed");
  assert.deepEqual(conflict.requests[0]?.data, {
    actionGuid: ACTION.actionGuid, revision: 3, cashierId: null, cashierName: null,
  });
  assert.match(conflict.requests[0]?.url ?? "", /\/aaaaaaaa-0000-4000-8000-000000000001\/complete$/u);

  const booked = apiWith(() => ({
    status: 409,
    data: { success: false, errorCode: "BALLOON_BOOKING_ORDER_ALREADY_BOOKED", data: DTO },
  }));
  const again = await booked.api.create({
    bookingGuid: "x", orderGuid: "y", orderNo: "6E0F13AB", pickupAtMs: 0,
    customerName: "Test Customer", customerPhone: "0400000000", note: null,
    items: [{ productCode: "P1", itemNumber: null, name: "Bouquet", quantity: 1, lineTotalCents: 1999 }],
    orderTotalCents: null, registeredAtMs: 0, cashier: { id: "1", name: "Amy" },
  });
  assert.ok(!again.ok);
  assert.equal(again.failure, "order-already-booked");
  const body = booked.requests[0]?.data as { items: { lineTotal: number }[]; orderTotal: null };
  assert.equal(body.items[0]?.lineTotal, 19.99);
  assert.equal(body.orderTotal, null);
});

test("网关或认证页回的 404 / 400 不算服务器的结论：抛错，稍后重试", async () => {
  const { api } = apiWith(() => ({ status: 404, data: "<html>blocked</html>" }));
  await assert.rejects(api.complete(ACTION), HbposApiError);
});

test("搜索的姓名、电话放在请求体里，不进网址", async () => {
  const { api, requests } = apiWith(() => ({
    status: 200,
    data: { success: true, data: { bookings: [DTO], hasMore: true, serverTimeUtc: "2027-01-01T00:00:00Z" } },
  }));
  const result = await api.search({ status: "Pending", keyword: " 0400 000 " });
  assert.equal(result.bookings.length, 1);
  assert.equal(result.hasMore, true);
  assert.equal(requests[0]?.method, "POST");
  assert.equal(requests[0]?.params, undefined);
  assert.doesNotMatch(requests[0]?.url ?? "", /0400/u);
  assert.equal((requests[0]?.data as { keyword: string }).keyword, "0400 000");
});

test("充气商品清单：没变只回指纹；说变了却没带清单按没变处理", async () => {
  const same = apiWith(() => ({ status: 200, data: { success: true, data: { changed: false, hash: "h1", productCodes: null, timeZoneId: "Australia/Brisbane" } } }));
  assert.deepEqual(await same.api.fetchInflationItems("h1"), {
    changed: false, hash: "h1", productCodes: null, timeZoneId: "Australia/Brisbane",
  });
  assert.deepEqual(same.requests[0]?.params, { knownHash: "h1" });
  const broken = apiWith(() => ({ status: 200, data: { success: true, data: { changed: true, hash: "h2" } } }));
  const result = await broken.api.fetchInflationItems("");
  assert.equal(result.changed, false);
  assert.equal(result.timeZoneId, null);
  assert.equal(broken.requests[0]?.params, undefined);
});
