import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";

import type { RemoteOrderHistoryDetails } from "@hb/pos-domain/core/contracts/remote-history";
import type {
  SqliteConnectionPort,
  SqlRunResult,
  SqlValue,
} from "@hb/pos-db/core/db/types";

import type { BalloonBookingApiPort } from "../../features/balloon-booking/balloon-booking-api";
import { createBalloonBookingPolling } from "../../features/balloon-booking/balloon-booking-polling";
import {
  inflationQuantity,
  splitInflationItems,
} from "../../features/balloon-booking/balloon-booking-runtime";
import type { BalloonBooking } from "../../features/balloon-booking/balloon-booking-types";
import { applyMigrations } from "../db/migrations";
import { SqliteBalloonBookingOrders } from "../db/sqlite-balloon-booking-orders";
import { SqliteBalloonBookingRepository } from "../db/sqlite-balloon-booking-repository";

import {
  createProductionBalloonBooking,
  type BalloonBookingPrinterSettings,
  type BalloonBookingRemoteOrdersPort,
} from "./production-balloon-booking";

const NOW = Date.parse("2027-01-02T00:30:00Z"); // 昆士兰 10:30 AM
const LOCAL_ORDER = "11111111-0000-4000-8000-0000aaaa0001";
const PLAIN_ORDER = "11111111-0000-4000-8000-0000aaaa0002";
const YESTERDAY_ORDER = "11111111-0000-4000-8000-0000aaaa0003";
const UNPAID_ORDER = "11111111-0000-4000-8000-0000aaaa0004";
const REMOTE_ORDER = "22222222-0000-4000-8000-0000bbbb0001";

class TestConnection implements SqliteConnectionPort {
  public constructor(private readonly database: DatabaseSync) {}
  public async exec(sql: string) {
    this.database.exec(sql);
  }
  public async run(sql: string, parameters: readonly SqlValue[] = []): Promise<SqlRunResult> {
    const result = this.database.prepare(sql).run(...(parameters as SQLInputValue[]));
    return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
  }
  public async getFirst<T extends object>(sql: string, parameters: readonly SqlValue[] = []) {
    return (this.database.prepare(sql).get(...(parameters as SQLInputValue[])) as T | undefined) ?? null;
  }
  public async getAll<T extends object>(sql: string, parameters: readonly SqlValue[] = []) {
    return this.database.prepare(sql).all(...(parameters as SQLInputValue[])) as unknown as readonly T[];
  }
  public async withExclusiveTransaction<T>(operation: (transaction: SqliteConnectionPort) => Promise<T>) {
    this.database.exec("BEGIN IMMEDIATE;");
    try {
      const result = await operation(this);
      this.database.exec("COMMIT;");
      return result;
    } catch (error) {
      this.database.exec("ROLLBACK;");
      throw error;
    }
  }
  public async close() {
    this.database.close();
  }
}

let orderSequence = 0;
async function insertOrder(
  db: TestConnection,
  orderGuid: string,
  soldAtIso: string,
  lines: readonly Readonly<{ code: string; name: string; quantity: string; cents: number; kind?: string }>[],
  state = "Synced",
) {
  orderSequence += 1;
  const total = lines.reduce((sum, line) => sum + line.cents, 0);
  await db.run(
    `INSERT INTO local_orders (order_guid, local_sequence, store_code, device_code, cashier_id, cashier_name,
       sold_at_iso, state, total_cents, discount_cents, actual_amount_cents, original_order_guid, created_at_iso, updated_at_iso)
     VALUES (?, ?, '1042', 'POS_1', 'c1', 'Amy', ?, ?, ?, 0, ?, NULL, ?, ?)`,
    [orderGuid, orderSequence, soldAtIso, state, total, total, soldAtIso, soldAtIso],
  );
  for (const [index, line] of lines.entries()) {
    await db.run(
      `INSERT INTO local_order_lines (line_id, order_guid, line_sequence, product_code, item_number, lookup_code,
         display_name, quantity, unit_price_cents, discount_cents, actual_amount_cents, price_source, line_kind, sync_price_source)
       VALUES (?, ?, ?, ?, NULL, 'X', ?, ?, ?, 0, ?, 'catalog', ?, 0)`,
      [`${orderGuid}:${index}`, orderGuid, index + 1, line.code, line.name, line.quantity, line.cents, line.cents, line.kind ?? "sale"],
    );
  }
}

async function setup(options: Readonly<{
  cashier?: boolean;
  printer?: Partial<BalloonBookingPrinterSettings & { printEnabled: boolean }>;
  printStatus?: "printed" | "unknown";
  remote?: BalloonBookingRemoteOrdersPort | null;
}> = {}) {
  const db = new TestConnection(new DatabaseSync(":memory:"));
  await applyMigrations(db, () => "2027-01-02T00:00:00.000Z");
  const balloon = { code: "p-balloon", name: "NUMBER FOIL", quantity: "2", cents: 1600 };
  const plates = { code: "P-PLATES", name: "PLATES", quantity: "1", cents: 350 };
  await insertOrder(db, YESTERDAY_ORDER, "2027-01-01T13:59:00.000Z", [balloon]);
  await insertOrder(db, LOCAL_ORDER, "2027-01-01T14:01:00.000Z", [
    plates, balloon, { ...balloon, quantity: "-1", cents: -800, kind: "return" },
  ]);
  await insertOrder(db, PLAIN_ORDER, "2027-01-02T00:10:00.000Z", [plates]);
  await insertOrder(db, UNPAID_ORDER, "2027-01-02T00:20:00.000Z", [balloon], "Draft");
  const calls: string[] = [];
  const errors: string[] = [];
  const printed: { jobId: string; text: string }[] = [];
  const state = { enabled: false, cashier: options.cashier ?? true };
  const unreachable = async () => { throw new Error("offline"); };
  const api = {
    create: unreachable, complete: unreachable, reopen: unreachable, snooze: unreachable,
    reschedule: unreachable, cancel: unreachable, search: unreachable,
    reprint: async () => { calls.push("reprint"); throw new Error("offline"); },
    fetchInflationItems: async () => {
      calls.push("inflation-items");
      return { changed: true, hash: "h", productCodes: ["P-BALLOON"], timeZoneId: "Australia/Brisbane" };
    },
  } as unknown as BalloonBookingApiPort;
  let id = 0;
  const balloonBooking = createProductionBalloonBooking({
    api,
    store: new SqliteBalloonBookingRepository(db, () => "2027-01-02T00:00:00.000Z"),
    scope: () => ({ storeCode: "1042", deviceCode: "POS_1" }),
    cashier: () => (state.cashier ? { id: "c1", name: "Amy" } : null),
    fallbackTimeZoneId: "Australia/Sydney",
    localSwitch: {
      load: async () => state.enabled,
      save: async (next) => { state.enabled = next; },
    },
    localOrders: () => new SqliteBalloonBookingOrders(db, { storeCode: "1042", deviceCode: "POS_1" }),
    remoteOrders: () => options.remote ?? null,
    now: () => NOW,
    createId: () => `id-${++id}`,
    setTimeout: () => 0,
    clearTimeout: () => undefined,
    readPrinterSettings: async () => ({
      peripheralId: "printer-1", paper: "80mm",
      brandName: "", storeName: "TEST STORE", phone: "07 0000 0000", ...options.printer,
    }),
    printer: {
      connect: async () => { calls.push("connect"); },
      print: async (jobId, bytes) => {
        printed.push({ jobId, text: new TextDecoder("latin1").decode(bytes) });
        return { status: options.printStatus ?? "printed" } as Awaited<ReturnType<Parameters<typeof createProductionBalloonBooking>[0]["printer"]["print"]>>;
      },
    },
    reportError: (action) => errors.push(action),
  });
  await balloonBooking.initialize();
  return { ...balloonBooking, db, calls, errors, printed, state };
}

const REMOTE_DETAILS = {
  orderGuid: REMOTE_ORDER, storeCode: "1042", deviceCode: "POS_2", cashierName: "Ben",
  soldAtIso: "2027-01-01T05:00:00.000Z", totalCents: 1950, discountCents: 0, actualAmountCents: 1950,
  lines: [
    { orderLineGuid: "x", productCode: "P-BALLOON", referenceCode: null, displayName: "NUMBER FOIL", lookupCode: null,
      itemNumber: "F86", quantity: "2", unitPriceCents: 800, discountCents: 0, actualAmountCents: 1600, kind: "sale" },
    { orderLineGuid: "y", productCode: "P-BALLOON", referenceCode: null, displayName: "NUMBER FOIL", lookupCode: null,
      itemNumber: "F86", quantity: "1", unitPriceCents: 800, discountCents: 0, actualAmountCents: -800, kind: "return" },
  ],
  payments: [], cashTenderedCents: null, cashChangeCents: null,
} as unknown as RemoteOrderHistoryDetails;

test("开关：默认关；总部下发后马上通知界面；同样的值不重复通知", async () => {
  const { runtime, settingStore } = await setup();
  assert.equal(runtime.isEnabled(), false);
  let notified = 0;
  runtime.subscribeEnabled(() => { throw new Error("界面出错不影响保存"); });
  const unsubscribe = runtime.subscribeEnabled(() => { notified += 1; });
  await settingStore.save(true);
  await settingStore.save(true);
  assert.equal(runtime.isEnabled(), true);
  assert.equal(await settingStore.load(), true);
  assert.equal(notified, 1);
  unsubscribe();
  await settingStore.save(false);
  assert.equal(notified, 1);
});

test("今天的订单：按门店当地日期算今天，只列有充气商品、已付款的，退货行不算", async () => {
  const { runtime, settingStore } = await setup();
  await settingStore.save(true);
  runtime.syncInBackground();
  while (!runtime.isInflationItem("P-BALLOON")) await new Promise((resolve) => setImmediate(resolve));
  const orders = await runtime.listTodayOrders();
  assert.deepEqual(orders.map((order) => order.orderGuid), [LOCAL_ORDER]);
  assert.equal(orders[0]?.orderNo, "AAAA0001");
  assert.deepEqual(orders[0]?.items.map(({ name, quantity }) => [name, quantity]), [["PLATES", 1], ["NUMBER FOIL", 2]]);
  assert.equal(await runtime.loadOrder(UNPAID_ORDER), null);
  const { inflation, others } = splitInflationItems(orders[0]?.items ?? [], runtime.isInflationItem);
  assert.equal(inflationQuantity(inflation), 2);
  assert.equal(others.length, 1);
  // 一件都不在清单里：全部当作要充气的。
  assert.equal(splitInflationItems(others, runtime.isInflationItem).inflation.length, 1);
});

test("扫小票：先找本机；本机没有再找全店；连不上和确实没有分得清", async () => {
  const offline = await setup({
    remote: { search: async () => { throw new Error("offline"); }, getDetails: async () => null },
  });
  const local = await offline.runtime.findOrderByReceiptCode(" aaaa0001 ");
  assert.ok(local.status === "found");
  assert.equal(local.order.orderGuid, LOCAL_ORDER);
  assert.deepEqual(await offline.runtime.findOrderByReceiptCode("BBBB0001"), { status: "offline" });

  const searched: string[] = [];
  const online = await setup({
    remote: {
      // 搜索按片段匹配，会带回末 8 位不一样的单：不能拿错。
      search: async (keyword) => { searched.push(keyword); return ["33333333-0000-4000-8000-bbbb00010000", REMOTE_ORDER]; },
      getDetails: async (orderGuid) => (orderGuid === REMOTE_ORDER ? REMOTE_DETAILS : null),
    },
  });
  const remote = await online.runtime.findOrderByReceiptCode("BBBB0001");
  assert.ok(remote.status === "found");
  assert.deepEqual(searched, ["BBBB0001"]);
  assert.equal(remote.order.orderNo, "BBBB0001");
  assert.equal(remote.order.totalCents, 1950);
  assert.deepEqual(remote.order.items.map((item) => item.quantity), [2]);
  assert.deepEqual(await online.runtime.findOrderByReceiptCode("CCCC0001"), { status: "not-found" });
});

test("没人登录：登记、取消、改时间都不做；已充好和延后不用登录", async () => {
  const { runtime, state } = await setup();
  const order = await runtime.loadOrder(LOCAL_ORDER);
  assert.ok(order);
  const input = { order, pickupAtMs: NOW + 3 * 3_600_000, customerName: "Test", customerPhone: "0400000000", note: "" };
  state.cashier = false;
  assert.deepEqual(await runtime.register(input), { status: "cashier-required" });
  assert.equal(runtime.getSnapshot().records.length, 0);
  state.cashier = true;
  const saved = await runtime.register(input);
  assert.ok(saved.status === "saved");
  assert.equal(saved.booking.createdByCashierName, "Amy");
  state.cashier = false;
  assert.deepEqual(await runtime.cancel(saved.booking, "Other"), { status: "cashier-required" });
  assert.deepEqual(await runtime.reschedule(saved.booking, NOW), { status: "cashier-required" });
  assert.equal(runtime.findByOrder(LOCAL_ORDER)?.booking.status, "Pending");
  await runtime.snooze(saved.booking, NOW + 60_000);
  await runtime.complete(saved.booking);
  assert.equal(runtime.findByOrder(LOCAL_ORDER)?.booking.status, "Completed");
});

test("打印：一次任务出两联；付款时间从本机订单里找；补打才留记录", async () => {
  const { calls, printed, runtime } = await setup();
  const order = await runtime.loadOrder(LOCAL_ORDER);
  assert.ok(order);
  const saved = await runtime.register({
    order, pickupAtMs: NOW + 3 * 3_600_000, customerName: "Test", customerPhone: "0400000000", note: "",
  });
  assert.ok(saved.status === "saved");
  assert.equal(await runtime.print({ booking: saved.booking, reprint: false }), "printed");
  assert.equal(printed.length, 1);
  assert.match(printed[0]?.text ?? "", /CUSTOMER COPY[\s\S]*STORE COPY/u);
  // 付款时间按预定里的时区（还没拿到门店时区，先用备用的悉尼）。
  assert.match(printed[0]?.text ?? "", /02\/01\/2027 1:01 AM/u);
  assert.match(printed[0]?.jobId ?? "", /^balloon-booking:[A-Za-z0-9._:-]+$/u);
  assert.equal(calls.includes("reprint"), false);
  assert.equal(await runtime.print({ booking: saved.booking, reprint: true }), "printed");
  assert.match(printed[1]?.text ?? "", /REPRINT/u);
});

test("没选打印机算跳过，打不出来算失败，都不抛错；「自动打印」关着照样出票", async () => {
  const booking = { bookingGuid: "b", orderGuid: "o", orderNo: "8F2C41D7", timeZoneId: "Australia/Brisbane",
    customerName: "T", customerPhone: "0400000000", items: [], pickupAtMs: NOW, createdAtMs: NOW,
    createdByCashierName: "Amy", note: null, orderTotalCents: null } as unknown as BalloonBooking;
  // 2027-01-01 1042 的 0915：小票能正常打，只是「自动打印」关着，预定单却说没有启用打印机。
  const manual = await setup({ printer: { printEnabled: false } });
  assert.equal(await manual.runtime.print({ booking, reprint: false }), "printed");
  assert.equal(await manual.runtime.print({ booking, reprint: true }), "printed");
  assert.equal(manual.printed.length, 2);
  const missing = await setup({ printer: { peripheralId: null } });
  assert.equal(await missing.runtime.print({ booking, reprint: false }), "skipped");
  const unknown = await setup({ printStatus: "unknown" });
  assert.equal(await unknown.runtime.print({ booking, reprint: false }), "failed");
});

test("轮询：开关关着不要预定；打开才要；存不进去就抛错，让收银屏消息保留旧指纹", async () => {
  const asked: boolean[] = [];
  const accepted: unknown[] = [];
  let enabled = false;
  let synced = 0;
  let failing = false;
  const fetchPending = createBalloonBookingPolling({
    fetchPending: async (_hash, input) => {
      asked.push(input.balloonBookings);
      return { changed: asked.length !== 3, hash: "h", messages: [], serverTimeMs: 5, balloonBookings: asked.length === 4 ? null : [] };
    },
    balloonBooking: {
      isEnabled: () => enabled,
      acceptServerList: async (...args) => { if (failing) throw new Error("db"); accepted.push(args); },
      syncInBackground: () => { synced += 1; },
    },
    now: () => 7,
  });
  await fetchPending("");
  assert.deepEqual(accepted, []);
  enabled = true;
  await fetchPending("");
  await fetchPending("h"); // 没变：只校准时钟，不动列表。
  await fetchPending("h"); // 服务端这次没查到预定：保留本机的。
  assert.deepEqual(accepted, [[[], 7, 5], [null, 7, 5], [null, 7, 5]]);
  assert.deepEqual(asked, [false, true, true, true]);
  assert.equal(synced, 4);
  failing = true;
  await assert.rejects(fetchPending("h"));
});
