import assert from "node:assert/strict";
import test from "node:test";

import {
  groupBalloonBookingsByDay,
  mergeBalloonBookingList,
} from "./balloon-booking-list";
import type { BalloonBooking, BalloonBookingRecord } from "./balloon-booking-types";

// 悉尼时间 2027-01-02 14:30。
const NOW = Date.parse("2027-01-02T03:30:00Z");
const HOUR = 3_600_000;

const booking = (bookingGuid: string, change: Partial<BalloonBooking> = {}) =>
  ({
    bookingGuid,
    customerName: "Sarah Chen",
    customerPhone: "0412345678",
    orderNo: "8F2C41D7",
    pickupAtMs: NOW + HOUR,
    revision: 1,
    status: "Pending",
    ...change,
  }) as BalloonBooking;
const local = (
  value: BalloonBooking,
  sync: BalloonBookingRecord["sync"] = "synced",
): BalloonBookingRecord => ({ booking: value, sync });
const pending = { keyword: "", status: "Pending" } as const;
const ids = (records: readonly BalloonBookingRecord[]) =>
  records.map((record) => `${record.booking.bookingGuid}:${record.sync}`);

test("以服务器为准：本机没有变化的旧数据不会多出来，也不会盖掉新的", () => {
  assert.deepEqual(
    ids(
      mergeBalloonBookingList(
        [booking("b", { pickupAtMs: NOW + 2 * HOUR }), booking("a", { revision: 3 })],
        // gone：别的收银机已经处理掉，本机还没收到。
        [local(booking("gone")), local(booking("a", { status: "Completed", revision: 2 }))],
        pending,
      ),
    ),
    ["a:synced", "b:synced"],
  );
});

test("本机刚操作、还没传上去或查询结果还是旧的：以本机为准", () => {
  const server = [booking("done"), booking("synced-done"), booking("kept")];
  const records = [
    local(booking("done", { status: "Completed" }), "pending"),
    local(booking("synced-done", { status: "Completed", revision: 2 })),
    local(booking("new", { revision: 0 }), "pending"),
  ];
  assert.deepEqual(ids(mergeBalloonBookingList(server, records, pending)), [
    "kept:synced",
    "new:pending",
  ]);
  assert.deepEqual(
    ids(mergeBalloonBookingList([], records, { keyword: "", status: "Completed" })),
    ["done:pending"],
  );
});

test("断网：只有本机存着的；姓名、订单号、电话都能搜，电话少于 3 位不算", () => {
  const records = [
    local(booking("sarah")),
    local(booking("tom", { customerName: "Tom", customerPhone: "0499000321", orderNo: "AA11BB22" })),
  ];
  const search = (keyword: string) =>
    ids(mergeBalloonBookingList(null, records, { keyword, status: "Pending" }));
  assert.deepEqual(search(""), ["sarah:synced", "tom:synced"]);
  assert.deepEqual(search(" sar "), ["sarah:synced"]);
  assert.deepEqual(search("aa11"), ["tom:synced"]);
  assert.deepEqual(search("0412 345"), ["sarah:synced"]);
  assert.deepEqual(search("04"), []);
});

test("已充好和已取消的：最近的排前面", () => {
  assert.deepEqual(
    ids(
      mergeBalloonBookingList(
        [
          booking("old", { pickupAtMs: NOW - 5 * HOUR, status: "Completed" }),
          booking("recent", { pickupAtMs: NOW - HOUR, status: "Completed" }),
        ],
        [],
        { keyword: "", status: "Completed" },
      ),
    ),
    ["recent:synced", "old:synced"],
  );
});

test("按门店当地日期分组：昨天没处理的单独一组，空的组不出现", () => {
  const groups = (records: readonly BalloonBookingRecord[]) =>
    groupBalloonBookingsByDay(records, NOW, "Australia/Sydney").map(
      ({ group, records: items }) => [group, items.map((item) => item.booking.bookingGuid)],
    );
  assert.deepEqual(
    groups([
      local(booking("yesterday", { pickupAtMs: NOW - 15 * HOUR })),
      local(booking("this-morning", { pickupAtMs: NOW - 5 * HOUR })),
      local(booking("tonight", { pickupAtMs: NOW + 9 * HOUR })),
      local(booking("tomorrow", { pickupAtMs: NOW + 10 * HOUR })),
    ]),
    [
      ["earlier", ["yesterday"]],
      ["today", ["this-morning", "tonight"]],
      ["later", ["tomorrow"]],
    ],
  );
  assert.deepEqual(groups([]), []);
});
