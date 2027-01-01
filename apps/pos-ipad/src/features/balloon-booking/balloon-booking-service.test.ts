import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";

import type {
  SqliteConnectionPort,
  SqlRunResult,
  SqlValue,
} from "@hb/pos-db/core/db/types";

import type {
  BalloonBookingActionInput,
  BalloonBookingApiPort,
  BalloonBookingApiResult,
  BalloonBookingCreateInput,
} from "./balloon-booking-api";
import {
  BALLOON_INFLATION_ITEMS_INTERVAL_MS,
  BalloonBookingService,
  type BalloonBookingRegisterInput,
} from "./balloon-booking-service";
import type { BalloonBooking } from "./balloon-booking-types";

import { applyMigrations } from "@/core/db/migrations";
import { SqliteBalloonBookingRepository } from "@/core/db/sqlite-balloon-booking-repository";

/**
 * 真实迁移 + 真实 SQLite + 一个按服务端规则写的假服务器：
 * 先认重发、再比版本和状态、最后看内容，和 BalloonBookingService.cs 同一个次序。
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.parse("2027-01-02T00:00:00Z");
const AMY = { id: "c1", name: "Amy" };

class FakeServer implements BalloonBookingApiPort {
  public readonly bookings = new Map<string, BalloonBooking>();
  public readonly calls: string[] = [];
  public offline = false;
  /** 处理了但响应丢在路上：服务器已经改了，客户端只看到断网。 */
  public loseNextResponse = false;
  public productCodes: readonly string[] = ["P-BALLOON"];
  public timeZoneId: string | null = "Australia/Sydney";
  private readonly actions = new Set<string>();

  public constructor(private readonly clock: { now: number }) {}

  public list(): readonly BalloonBooking[] {
    return [...this.bookings.values()].filter(
      (booking) =>
        booking.status === "Pending" &&
        booking.pickupAtMs <= this.clock.now + 48 * HOUR,
    );
  }

  public create(input: BalloonBookingCreateInput) {
    return this.reply("create", (): BalloonBookingApiResult => {
      const same = this.bookings.get(input.bookingGuid);
      if (same) return { ok: true, booking: same };
      const booked = [...this.bookings.values()].find(
        (booking) =>
          booking.orderGuid === input.orderGuid && booking.status !== "Cancelled",
      );
      if (booked) return fail("order-already-booked", booked);
      const registered = Math.min(input.registeredAtMs, this.clock.now);
      if (input.pickupAtMs < registered + 25 * MINUTE) {
        return fail("pickup-time-invalid", null);
      }
      const booking: BalloonBooking = {
        ...input,
        status: "Pending",
        timeZoneId: "Australia/Brisbane",
        scheduledAtMs: registered,
        snoozedUntilMs: null,
        cancelReason: null,
        revision: 1,
        createdAtMs: this.clock.now,
        createdByDeviceCode: "SERVER",
        createdByCashierName: input.cashier.name,
        updatedAtMs: this.clock.now,
        updatedByDeviceCode: "SERVER",
        updatedByCashierName: input.cashier.name,
      };
      this.bookings.set(booking.bookingGuid, booking);
      return { ok: true, booking };
    });
  }

  public complete(input: BalloonBookingActionInput) {
    return this.apply("complete", input, "Pending", { status: "Completed" });
  }
  public reopen(input: BalloonBookingActionInput) {
    return this.apply("reopen", input, "Completed", { status: "Pending" });
  }
  public snooze(input: BalloonBookingActionInput & { snoozedUntilMs: number }) {
    return this.apply(
      "snooze",
      input,
      "Pending",
      { snoozedUntilMs: input.snoozedUntilMs },
      input.snoozedUntilMs > this.clock.now ? null : "snooze-time-invalid",
    );
  }
  public reschedule(input: BalloonBookingActionInput & { pickupAtMs: number }) {
    return this.apply(
      "reschedule",
      input,
      "Pending",
      { pickupAtMs: input.pickupAtMs, scheduledAtMs: this.clock.now, snoozedUntilMs: null },
      input.pickupAtMs >= this.clock.now + 25 * MINUTE ? null : "pickup-time-invalid",
    );
  }
  public cancel(input: BalloonBookingActionInput & { reason: string }) {
    return this.apply("cancel", input, "Pending", {
      status: "Cancelled", cancelReason: input.reason,
    });
  }
  public reprint(input: Omit<BalloonBookingActionInput, "revision">) {
    return this.reply("reprint", (): BalloonBookingApiResult => {
      const booking = this.bookings.get(input.bookingGuid);
      return booking ? { ok: true, booking } : fail("not-found", null);
    });
  }
  public async search() {
    if (this.offline) throw new Error("offline");
    return { bookings: [...this.bookings.values()], hasMore: false, serverTimeMs: this.clock.now };
  }
  public async fetchInflationItems(knownHash: string) {
    this.calls.push("inflation-items");
    const hash = this.productCodes.join(",");
    return knownHash === hash
      ? { changed: false, hash, productCodes: null, timeZoneId: this.timeZoneId }
      : { changed: true, hash, productCodes: this.productCodes, timeZoneId: this.timeZoneId };
  }

  private apply(
    name: string,
    input: BalloonBookingActionInput,
    required: BalloonBooking["status"],
    patch: Partial<BalloonBooking>,
    invalid: "snooze-time-invalid" | "pickup-time-invalid" | null = null,
  ) {
    return this.reply(name, (): BalloonBookingApiResult => {
      const current = this.bookings.get(input.bookingGuid);
      if (!current) return fail("not-found", null);
      if (current.revision !== input.revision || current.status !== required) {
        return this.actions.has(input.actionGuid)
          ? { ok: true, booking: current }
          : fail("conflict", current);
      }
      if (invalid) return fail(invalid, current);
      const next = {
        ...current,
        ...patch,
        revision: current.revision + 1,
        updatedByCashierName: input.cashier?.name ?? null,
      };
      this.actions.add(input.actionGuid);
      this.bookings.set(next.bookingGuid, next);
      return { ok: true, booking: next };
    });
  }

  private async reply(name: string, run: () => BalloonBookingApiResult) {
    this.calls.push(name);
    if (this.offline) throw new Error("offline");
    const result = run();
    if (this.loseNextResponse) {
      this.loseNextResponse = false;
      throw new Error("timeout");
    }
    return result;
  }
}

function fail(
  failure: Extract<BalloonBookingApiResult, { ok: false }>["failure"],
  booking: BalloonBooking | null,
): BalloonBookingApiResult {
  return { ok: false, failure, booking, message: "" };
}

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

let sequence = 0;
const nextId = () => {
  sequence += 1;
  return `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`;
};

async function register(
  server: FakeServer,
  clock: { now: number },
  deviceCode: string,
  connection?: TestConnection,
) {
  const db = connection ?? new TestConnection(new DatabaseSync(":memory:"));
  await applyMigrations(db, () => "2027-01-02T00:00:00.000Z");
  const repository = new SqliteBalloonBookingRepository(db, () => "2027-01-02T00:00:00.000Z");
  const scope = { storeCode: "1042", deviceCode };
  const timers: (() => void)[] = [];
  const service = new BalloonBookingService({
    api: server,
    store: repository,
    scope: () => scope,
    fallbackTimeZoneId: "Australia/Brisbane",
    now: () => clock.now,
    createId: nextId,
    setTimeout: (callback) => timers.push(callback),
    clearTimeout: () => undefined,
  });
  await service.load();
  const poll = async (requestedAtMs = clock.now) =>
    service.acceptServerList(server.offline ? null : server.list(), requestedAtMs, clock.now);
  return { db, repository, scope, service, poll, timers };
}

const order = (orderGuid = nextId()): BalloonBookingRegisterInput["order"] => ({
  orderGuid,
  orderNo: "6E0F13AB",
  soldAtMs: START,
  totalCents: 4497,
  items: [{ productCode: "P-BALLOON", itemNumber: "L301", name: "Bouquet", quantity: 2, lineTotalCents: 3998 }],
});

const input = (overrides: Partial<BalloonBookingRegisterInput> = {}): BalloonBookingRegisterInput => ({
  order: order(),
  pickupAtMs: START + 3 * HOUR,
  customerName: " Test  Customer ",
  customerPhone: "0400 000 000",
  note: "",
  cashier: AMY,
  ...overrides,
});

async function saved(service: BalloonBookingService, overrides: Partial<BalloonBookingRegisterInput> = {}) {
  const result = await service.register(input(overrides));
  assert.ok(result.status === "saved");
  return result;
}

test("联网登记：传到服务器，另一台下一轮就看到；在另一台充好，这一台也收起", async () => {
  const clock = { now: START };
  const server = new FakeServer(clock);
  const till1 = await register(server, clock, "POS_1");
  const till2 = await register(server, clock, "POS_2");
  const { booking, synced } = await saved(till1.service);
  assert.equal(synced, true);
  assert.equal(booking.customerName, "Test Customer");
  assert.equal(booking.customerPhone, "0400000000");
  assert.equal(booking.revision, 1);

  await till2.poll();
  assert.equal(till2.service.getSnapshot().records[0]?.sync, "synced");
  clock.now += MINUTE;
  await till2.service.complete(booking, null);
  assert.equal(till2.service.find(booking.bookingGuid)?.booking.status, "Completed");
  await till2.service.flush();
  // 处理完并同步好的不在本机多留顾客信息。
  assert.deepEqual(till2.service.getSnapshot().records, []);
  await till1.poll();
  assert.deepEqual(till1.service.getSnapshot().records, []);
});

test("断网登记：照样存好可以打印，重启后还在，联网后补传并按登记那一刻算 30 分钟", async () => {
  const clock = { now: START };
  const server = new FakeServer(clock);
  server.offline = true;
  const till = await register(server, clock, "POS_1");
  const { booking, synced } = await saved(till.service, { pickupAtMs: START + 40 * MINUTE });
  assert.equal(synced, false);
  assert.equal(till.service.getSnapshot().records[0]?.sync, "pending");

  // App 重启：从本机库读回来。
  const restarted = await register(server, clock, "POS_1", till.db);
  assert.equal(restarted.service.getSnapshot().records.length, 1);
  clock.now += 20 * MINUTE;
  server.offline = false;
  await restarted.service.flush();
  assert.equal(server.bookings.get(booking.bookingGuid)?.scheduledAtMs, START);
  assert.equal(restarted.service.getSnapshot().records[0]?.sync, "synced");
});

test("断网时登记、延后、充好一连串操作：联网后按先后逐个传，版本依次往上", async () => {
  const clock = { now: START };
  const server = new FakeServer(clock);
  server.offline = true;
  const till = await register(server, clock, "POS_1");
  const { booking } = await saved(till.service);
  await till.service.snooze(booking, START + HOUR, null);
  await till.service.complete(booking, AMY);
  await till.service.flush();
  server.offline = false;
  server.calls.length = 0;
  await till.service.flush();
  assert.deepEqual(server.calls, ["create", "snooze", "complete"]);
  assert.equal(server.bookings.get(booking.bookingGuid)?.status, "Completed");
  assert.equal(server.bookings.get(booking.bookingGuid)?.revision, 3);
  assert.deepEqual(till.service.getSnapshot().records, []);
  assert.equal(till.service.getSnapshot().notice, null);
});

test("响应丢在路上：重发同一次操作，服务器认得出来，不会误报「已被别人处理」", async () => {
  const clock = { now: START };
  const server = new FakeServer(clock);
  const till = await register(server, clock, "POS_1");
  const { booking } = await saved(till.service);
  server.loseNextResponse = true;
  await till.service.complete(booking, AMY);
  await till.service.flush();
  await till.service.flush();
  assert.equal(server.calls.filter((call) => call === "complete").length, 2);
  assert.equal(till.service.getSnapshot().notice, null);
  assert.deepEqual(till.service.getSnapshot().records, []);

  server.loseNextResponse = true;
  const again = await saved(till.service, { order: order() });
  assert.equal(again.synced, false);
  await till.service.flush();
  assert.equal(till.service.getSnapshot().records[0]?.sync, "synced");
  assert.equal(server.bookings.size, 2);
});

test("两台同时操作：先到服务器的为准，另一台换成最新状态并提示", async () => {
  const clock = { now: START };
  const server = new FakeServer(clock);
  const till1 = await register(server, clock, "POS_1");
  const till2 = await register(server, clock, "POS_2");
  const { booking } = await saved(till1.service);
  await till2.poll();
  await till1.service.snooze(booking, START + HOUR, AMY);
  await till1.service.flush();

  // 第二台还没收到新状态就点了取消。
  await till2.service.cancel(booking, "Other", { id: "c2", name: "Ben" });
  await till2.service.flush();
  const { notice, records } = till2.service.getSnapshot();
  assert.equal(notice?.kind, "conflict");
  assert.equal(notice?.booking?.updatedByCashierName, "Amy");
  assert.equal(records[0]?.booking.status, "Pending");
  assert.equal(records[0]?.booking.snoozedUntilMs, START + HOUR);
  assert.equal(server.bookings.get(booking.bookingGuid)?.status, "Pending");
  till2.service.dismissNotice();
  assert.equal(till2.service.getSnapshot().notice, null);
});

test("有操作没传时，轮询带回别人的新版本也不采用，补传后由服务器判先后", async () => {
  const clock = { now: START };
  const server = new FakeServer(clock);
  const till1 = await register(server, clock, "POS_1");
  const till2 = await register(server, clock, "POS_2");
  const { booking } = await saved(till1.service);
  await till2.poll();
  server.offline = true;
  await till2.service.complete(booking, null);
  await till2.service.flush();
  server.offline = false;
  await till1.service.snooze(booking, START + HOUR, AMY);
  await till1.service.flush();
  await till2.poll();
  assert.equal(till2.service.getSnapshot().records[0]?.booking.status, "Completed");
  await till2.service.flush();
  // 第一台的延后先到：第二台的「已充好」作废，不能悄悄盖掉。
  assert.equal(server.bookings.get(booking.bookingGuid)?.status, "Pending");
  assert.equal(till2.service.getSnapshot().notice?.kind, "conflict");
});

test("同一张单登记两次：联网时当场告诉店员是哪一个，不留重复的", async () => {
  const clock = { now: START };
  const server = new FakeServer(clock);
  const till1 = await register(server, clock, "POS_1");
  const till2 = await register(server, clock, "POS_2");
  const sale = order();
  const first = await saved(till1.service, { order: sale });
  const second = await till2.service.register(input({ order: sale }));
  assert.ok(second.status === "already-booked");
  assert.equal(second.booking?.bookingGuid, first.booking.bookingGuid);
  // 换成对方那一个，这台也能提醒。
  assert.deepEqual(
    till2.service.getSnapshot().records.map(({ booking }) => booking.bookingGuid),
    [first.booking.bookingGuid],
  );
  assert.equal(till2.service.getSnapshot().notice, null);
  // 本机已经知道有了：不用再问服务器。
  server.calls.length = 0;
  assert.equal((await till1.service.register(input({ order: sale }))).status, "already-booked");
  assert.deepEqual(server.calls, []);
});

test("断网时在两台各登记了一次：后传的那台撤掉自己的，并提示", async () => {
  const clock = { now: START };
  const server = new FakeServer(clock);
  const till1 = await register(server, clock, "POS_1");
  const till2 = await register(server, clock, "POS_2");
  const sale = order();
  server.offline = true;
  await saved(till1.service, { order: sale });
  await saved(till2.service, { order: sale });
  server.offline = false;
  await till1.service.flush();
  await till2.service.flush();
  assert.equal(server.bookings.size, 1);
  assert.equal(till2.service.getSnapshot().notice?.kind, "order-already-booked");
  assert.equal(till2.service.getSnapshot().records.length, 1);
});

test("服务器不收的登记：登记页还在等就退回去改；断网补传才被拒的留在列表里标出来", async () => {
  const clock = { now: START };
  const server = new FakeServer(clock);
  const till = await register(server, clock, "POS_1");
  const refused = await till.service.register(input({ pickupAtMs: START + 10 * MINUTE }));
  assert.deepEqual(refused, { status: "rejected", failure: "pickup-time-invalid" });
  assert.deepEqual(till.service.getSnapshot().records, []);

  server.offline = true;
  const { booking } = await saved(till.service, { pickupAtMs: START + 10 * MINUTE });
  server.offline = false;
  await till.service.flush();
  assert.equal(till.service.getSnapshot().records[0]?.sync, "rejected");
  assert.equal(till.service.getSnapshot().notice?.kind, "rejected");
  // 下一轮轮询不会把它当成「被别人处理了」删掉。
  clock.now += MINUTE;
  await till.poll();
  assert.equal(till.service.getSnapshot().records.length, 1);
  // 店员处理完就删，不再往服务器发。
  server.calls.length = 0;
  await till.service.complete(booking, null);
  assert.deepEqual(till.service.getSnapshot().records, []);
  assert.deepEqual(server.calls, []);
});

test("服务器太慢：等 6 秒就先当存好了打印，之后传上去照样变成已同步", async () => {
  const clock = { now: START };
  const server = new FakeServer(clock);
  const till = await register(server, clock, "POS_1");
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const create = server.create.bind(server);
  server.create = async (request) => {
    await gate;
    return create(request);
  };
  const pending = till.service.register(input());
  while (till.timers.length === 0) await Promise.resolve();
  till.timers[0]?.();
  const result = await pending;
  assert.ok(result.status === "saved");
  assert.equal(result.synced, false);
  release();
  await till.service.flush();
  assert.equal(till.service.getSnapshot().records[0]?.sync, "synced");
});

test("合并：没查到（null）保留本机；48 小时以后的不在列表里也不删；刚登记的不被旧列表删掉", async () => {
  const clock = { now: START };
  const server = new FakeServer(clock);
  const till = await register(server, clock, "POS_1");
  const requestedAtMs = clock.now;
  const beforeRegister = server.list();
  clock.now += 1_000;
  await saved(till.service);
  await saved(till.service, { pickupAtMs: START + 72 * HOUR });
  await till.service.acceptServerList(beforeRegister, requestedAtMs, clock.now);
  assert.equal(till.service.getSnapshot().records.length, 2);
  clock.now += MINUTE;
  await till.service.acceptServerList(null, clock.now, clock.now);
  assert.equal(till.service.getSnapshot().records.length, 2);
  await till.poll();
  assert.equal(till.service.getSnapshot().records.length, 2);
  // 别处取消了 72 小时后那个：进了 48 小时范围还没出现，才删掉。
  const far = till.service.getSnapshot().records[1];
  assert.ok(far);
  server.bookings.delete(far.booking.bookingGuid);
  await till.poll();
  assert.equal(till.service.getSnapshot().records.length, 2);
  clock.now += 30 * HOUR;
  await till.poll();
  assert.equal(till.service.find(far.booking.bookingGuid), null);
});

test("补传时延后的时间已经过了：这一次作废，后面的操作照传，不打扰店员", async () => {
  const clock = { now: START };
  const server = new FakeServer(clock);
  const till = await register(server, clock, "POS_1");
  const { booking } = await saved(till.service);
  server.offline = true;
  await till.service.snooze(booking, START + 5 * MINUTE, null);
  await till.service.flush();
  clock.now += 20 * MINUTE;
  server.offline = false;
  await till.service.flush();
  assert.equal(till.service.getSnapshot().records[0]?.sync, "synced");
  assert.equal(till.service.getSnapshot().records[0]?.booking.snoozedUntilMs, null);
  assert.equal(till.service.getSnapshot().notice, null);
});

test("改取货时间：联网才行；重试用同一个编号；提醒从改的那一刻重新算", async () => {
  const clock = { now: START };
  const server = new FakeServer(clock);
  const till = await register(server, clock, "POS_1");
  const { booking } = await saved(till.service);
  clock.now += HOUR;
  server.loseNextResponse = true;
  assert.deepEqual(await till.service.reschedule(booking, START + 5 * HOUR, AMY), { status: "offline" });
  const retried = await till.service.reschedule(booking, START + 5 * HOUR, AMY);
  assert.ok(retried.status === "saved");
  assert.equal(retried.booking.revision, 2);
  assert.equal(till.service.getSnapshot().records[0]?.booking.scheduledAtMs, START + HOUR);

  assert.deepEqual(
    await till.service.reschedule(retried.booking, clock.now + 10 * MINUTE, AMY),
    { status: "rejected", failure: "pickup-time-invalid" },
  );
  // 还有没传的操作、又连不上：不能改。
  server.offline = true;
  await till.service.snooze(retried.booking, START + 2 * HOUR, null);
  assert.deepEqual(await till.service.reschedule(retried.booking, START + 6 * HOUR, AMY), { status: "offline" });
  server.offline = false;
  const latest = await till.service.reschedule(retried.booking, START + 6 * HOUR, AMY);
  assert.ok(latest.status === "saved");
  assert.equal(latest.booking.revision, 4);
});

test("充好点错了改回来：列表里搜出来、本机没存的也行", async () => {
  const clock = { now: START };
  const server = new FakeServer(clock);
  const till = await register(server, clock, "POS_1");
  const { booking } = await saved(till.service);
  await till.service.complete(booking, AMY);
  await till.service.flush();
  const [completed] = (await till.service.search({ status: "Completed" })).bookings;
  assert.ok(completed);
  await till.service.reopen(completed, null);
  await till.service.flush();
  assert.equal(till.service.getSnapshot().records[0]?.booking.status, "Pending");
  assert.equal(till.service.getSnapshot().records[0]?.sync, "synced");
});

test("补打只留记录：传不上去、预定已被处理都不提示，也不替别人的新版本背书", async () => {
  const clock = { now: START };
  const server = new FakeServer(clock);
  const till1 = await register(server, clock, "POS_1");
  const till2 = await register(server, clock, "POS_2");
  const { booking } = await saved(till1.service);
  await till2.poll();
  server.offline = true;
  await till2.service.recordReprint(booking, null);
  await till2.service.complete(booking, null);
  await till2.service.flush();
  server.offline = false;
  await till1.service.snooze(booking, START + HOUR, AMY);
  await till1.service.flush();
  await till2.service.flush();
  // 补打返回的是别人延后过的版本：不能拿它让后面的「已充好」蒙混过去。
  assert.equal(server.bookings.get(booking.bookingGuid)?.status, "Pending");
  assert.equal(till2.service.getSnapshot().notice?.kind, "conflict");
});

test("换了门店：旧门店的预定不显示、不上传，换回来还在", async () => {
  const clock = { now: START };
  const server = new FakeServer(clock);
  const till = await register(server, clock, "POS_1");
  server.offline = true;
  await saved(till.service);
  till.scope.storeCode = "1013";
  await till.service.load();
  assert.deepEqual(till.service.getSnapshot().records, []);
  server.offline = false;
  server.calls.length = 0;
  await till.service.flush();
  assert.deepEqual(server.calls, []);
  // 新门店登记不能和旧门店没传的操作撞序号。
  await saved(till.service);
  till.scope.storeCode = "1042";
  await till.service.load();
  assert.equal(till.service.getSnapshot().records.length, 1);
});

test("取货 90 天后本机也清掉", async () => {
  const clock = { now: START };
  const server = new FakeServer(clock);
  server.offline = true;
  const till = await register(server, clock, "POS_1");
  await saved(till.service);
  clock.now += 91 * 24 * HOUR;
  const later = await register(server, clock, "POS_1", till.db);
  assert.deepEqual(later.service.getSnapshot().records, []);
  const left = await till.db.getFirst<{ total: number }>(
    "SELECT (SELECT COUNT(*) FROM balloon_bookings) + (SELECT COUNT(*) FROM balloon_booking_actions) AS total",
  );
  assert.equal(left?.total, 0);
});

test("充气商品清单：存本机、不分大小写、5 分钟核一次；损坏就重新拉", async () => {
  const clock = { now: START };
  const server = new FakeServer(clock);
  const till = await register(server, clock, "POS_1");
  assert.equal(till.service.isInflationItem("P-BALLOON"), false);
  await till.service.refreshInflationItems();
  assert.equal(till.service.isInflationItem(" p-balloon "), true);
  // 这里直接写 5 分钟，不用常量：后台页面上写的就是这个数，改间隔时要让这条测试提醒一声。
  clock.now += 5 * MINUTE - 1_000;
  await till.service.refreshInflationItems();
  assert.equal(server.calls.filter((call) => call === "inflation-items").length, 1);
  clock.now += 1_000;
  server.productCodes = ["P-OTHER"];
  await till.service.refreshInflationItems();
  assert.equal(till.service.isInflationItem("P-BALLOON"), false);

  const restarted = await register(server, clock, "POS_1", till.db);
  assert.equal(restarted.service.isInflationItem("P-OTHER"), true);
  await till.db.run("UPDATE app_settings SET setting_value = '{broken' WHERE setting_key = 'balloon_inflation_items_v1'");
  assert.equal(await till.repository.loadInflationItems(), null);
});

test("门店时区由服务器给：清单没变也照样更新，换店后不沿用旧店的", async () => {
  const clock = { now: START };
  const server = new FakeServer(clock);
  const till = await register(server, clock, "POS_1");
  assert.equal(till.service.getSnapshot().timeZoneId, "Australia/Brisbane");
  await till.service.refreshInflationItems();
  assert.equal(till.service.getSnapshot().timeZoneId, "Australia/Sydney");
  const { booking } = await saved(till.service);
  assert.equal(booking.timeZoneId, "Australia/Brisbane", "服务器登记时按它自己查到的为准");

  // 重启后不用等联网就知道本店时区；清单内容没有丢。
  const restarted = await register(server, clock, "POS_1", till.db);
  assert.equal(restarted.service.getSnapshot().timeZoneId, "Australia/Sydney");
  assert.equal(restarted.service.isInflationItem("P-BALLOON"), true);

  restarted.scope.storeCode = "1013";
  await restarted.service.load();
  assert.equal(restarted.service.getSnapshot().timeZoneId, "Australia/Brisbane");
  server.timeZoneId = "Australia/Melbourne";
  await restarted.service.refreshInflationItems();
  assert.equal(restarted.service.getSnapshot().timeZoneId, "Australia/Melbourne");
  assert.equal(restarted.service.isInflationItem("P-BALLOON"), true);
  // 旧服务端没有这一项：保留手里的。
  server.timeZoneId = null;
  clock.now += BALLOON_INFLATION_ITEMS_INTERVAL_MS;
  await restarted.service.refreshInflationItems();
  assert.equal(restarted.service.getSnapshot().timeZoneId, "Australia/Melbourne");
});

test("平板时钟慢 10 分钟：提醒和登记时间都按服务器时间", async () => {
  const clock = { now: START };
  const server = new FakeServer(clock);
  const till = await register(server, clock, "POS_1");
  await till.service.acceptServerList([], clock.now, clock.now + 10 * MINUTE);
  assert.equal(till.service.getSnapshot().clockOffsetMs, 10 * MINUTE);
  assert.equal(till.service.serverNow(), START + 10 * MINUTE);
  const before = till.service.getSnapshot();
  await till.service.acceptServerList([], clock.now, clock.now + 10 * MINUTE + 300);
  // 网络抖动几百毫秒不触发重画。
  assert.equal(till.service.getSnapshot(), before);
});
