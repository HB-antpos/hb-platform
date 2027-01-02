// 断网暂存和补传：录了就不能丢，也不能多算；什么时候传、传不上怎么办、换了人怎么办。
import assert from "node:assert/strict";
import test from "node:test";
import { problemEntries, refusedUnclaimed, replay, rowKeyOf, slotOf, waitingCount } from "./draft";
import { createStocktakeSession, type NewEntry, type SessionDeps } from "./session";
import { childOf, countDetailOf, countOf, productOf } from "./test-data";
import { createClock, createTestServer, networkError, rejection } from "./test-server";
import type { EntryInput } from "./types";

/** 一个商品两个码。 */
const MUG = productOf("P1", { barcode: "111", codes: ["111", "222", "KI-P1"], storedQuantity: 24 });
const TOWEL = productOf("P2", { barcode: "333" });
const SET = productOf("P3", { barcode: "500", children: [childOf("s1", { codes: ["501"] }), childOf("s2", { codes: ["502"] })] });
const PRODUCTS = [MUG, TOWEL, SET];

/** 每轮的随机数固定，失败了能照着轮次重来。 */
function randomOf(seed: number) {
  let value = seed;
  return () => {
    value = (value + 0x6d2b79f5) | 0;
    let mixed = Math.imul(value ^ (value >>> 15), 1 | value);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** 等到后台那边走到某一步。 */
async function until(isReady: () => boolean) {
  while (!isReady()) await new Promise((resolve) => setImmediate(resolve));
}

/** 一台手机：存储留着，App 可以反复杀掉（kill）重开（open）。 */
function createPhone(products = PRODUCTS, expected = [{ product: MUG, setCodeIds: [""] }]) {
  const clock = createClock();
  const { server, api } = createTestServer(clock, products, expected);
  const disk = new Map<string, string>();
  const login = { owner: "emma" };
  /** 手机的钟比服务器的快多少毫秒；中途改它，就是手机的钟被对准、被拨了 */
  const watch = { fast: 0 };
  const removedPhotos: string[] = [];
  let id = 0;
  let app = { isKilled: false };
  const open = (owner = login.owner, overrides: Partial<SessionDeps> = {}) => {
    const mine = app;
    /** 杀掉之后，旧的那份写到一半的也停在那里。 */
    const write = (run: () => void) => (mine.isKilled ? new Promise<void>(() => undefined) : Promise.resolve(run()));
    return createStocktakeSession({
      owner,
      storage: {
        getString: async (key) => disk.get(key) ?? null,
        setString: (key, value) => write(() => void disk.set(key, value)),
        removeItem: (key) => write(() => void disk.delete(key)),
      },
      api,
      photos: { read: async (file) => new TextEncoder().encode(file).buffer as ArrayBuffer, remove: (file) => void removedPhotos.push(file) },
      now: () => clock.now + watch.fast,
      newId: () => `id-${++id}`,
      later: () => undefined,
      isCurrent: () => login.owner === owner && !mine.isKilled,
      ...overrides,
    });
  };
  /** 已经发出去的请求拦不住，照样会到服务器。 */
  const kill = () => {
    app.isKilled = true;
    app = { isKilled: false };
  };
  return { clock, server, api, disk, login, watch, removedPhotos, open, kill };
}

const add = (quantity: number, product = MUG, setCodeId = ""): NewEntry => ({ mode: "add", quantity, slot: slotOf(product, setCodeId) });
const recount = (quantity: number): NewEntry => ({ ...add(quantity), mode: "set" });
type Session = ReturnType<typeof createStocktakeSession>;
const rowsOf = (session: Session, countGuid = "c1") => {
  const { sheet, draft } = session.getState().counts[countGuid];
  return Object.fromEntries(replay(sheet?.lines ?? [], draft.entries).map((row) => [row.key, row.shelfQuantity]));
};
const serverRows = (phone: ReturnType<typeof createPhone>) => Object.fromEntries(phone.server.lines().map((line) => [`${line.productCode}/${line.setCodeId}`, line.shelfQuantity]));
const waitingOf = (session: Session) => waitingCount(session.getState().counts.c1.draft);
const offline = () => { throw networkError(); };

/** 开一张单并取到整张单。 */
async function startCounting(phone: ReturnType<typeof createPhone>) {
  const session = phone.open();
  await session.start(countDetailOf({ expected: [{ product: MUG, setCodeIds: [""] }] }));
  return session;
}

test("两个不同的码是同一个商品，各录 10 和 8，合计 18；重数覆盖；删掉再录从 0 开始", async () => {
  const phone = createPhone();
  const session = await startCounting(phone);
  for (const [code, quantity] of [["111", 10], ["222", 8]] as const) {
    const found = await session.lookup("c1", code);
    await session.record("c1", { mode: "add", quantity, slot: slotOf(found!.product!, found!.setCodeId!) });
  }
  assert.deepEqual(rowsOf(session), { "P1/": 18 }, "不等网络，界面上已经是 18");
  await session.retry();
  assert.deepEqual([rowsOf(session), serverRows(phone), waitingOf(session)], [{ "P1/": 18 }, { "P1/": 18 }, 0]);
  assert.deepEqual(
    phone.server.requests.map((request) => request.path).filter((path) => path.startsWith("lookup")),
    ["lookup 111", "lookup 222"],
    "手机认得的，联网时也问一遍服务器",
  );

  await session.record("c1", { mode: "set", quantity: 7, slot: slotOf(MUG, "") });
  assert.deepEqual(rowsOf(session), { "P1/": 7 });
  await session.retry();
  await session.record("c1", { mode: "remove", quantity: 0, slot: slotOf(MUG, "") });
  assert.deepEqual(rowsOf(session), {});
  await session.record("c1", add(3));
  await session.retry();
  assert.deepEqual([rowsOf(session), serverRows(phone)], [{ "P1/": 3 }, { "P1/": 3 }]);
});

test("响应丢了：服务器已经记下、手机没收到，重传同一个编号，结果不重复", async () => {
  const phone = createPhone();
  const session = await startCounting(phone);
  phone.server.after = (path) => { if (path === "entries") offline(); };
  await session.record("c1", add(10));
  await session.retry();
  assert.deepEqual([rowsOf(session), serverRows(phone), waitingOf(session)], [{ "P1/": 10 }, { "P1/": 10 }, 1]);
  assert.equal(session.getState().counts.c1.failure?.kind, "offline");

  phone.server.after = () => undefined;
  await session.tick("c1");
  const [first, ...later] = phone.server.batches();
  assert.ok(later.length > 0);
  assert.ok(later.every((batch) => batch[0].entryId === first[0].entryId), "每次重传都是同一个编号");
  assert.deepEqual([rowsOf(session), serverRows(phone), waitingOf(session)], [{ "P1/": 10 }, { "P1/": 10 }, 0]);
  assert.equal(session.getState().counts.c1.failure, null);
});

test("断网录 3 条 → 杀掉重开 → 联网补传：一条不丢，隔了几秒对得上", async () => {
  const phone = createPhone();
  const before = await startCounting(phone);
  phone.server.before = offline;
  await before.record("c1", add(10));
  phone.clock.advance(20_000);
  await before.record("c1", { mode: "add", quantity: 2, code: "955" });
  phone.clock.advance(15_500);
  await before.record("c1", add(5, TOWEL));
  await before.retry();
  assert.equal(waitingOf(before), 3);

  phone.clock.advance(3_600_000);
  const after = phone.open();
  await after.retry();
  assert.deepEqual(rowsOf(after), { "P1/": 10, "code:955": 2, "P2/": 5 }, "重开之后还没联网，录过的都在");
  const first = phone.server.batches().length;
  phone.server.before = () => undefined;
  await after.tick();
  const [batch] = phone.server.batches().slice(first);
  assert.deepEqual(
    batch.map((entry) => [entry.code ?? entry.productCode, entry.secondsAgo]),
    [["P1", 3635], ["955", 3615], ["P2", 3600]],
    "一小时零 35.5 秒、零 15.5 秒、整一小时之前录的",
  );
  assert.deepEqual([rowsOf(after), serverRows(phone)], [{ "P1/": 10, "P2/": 5 }, { "P1/": 10, "P2/": 5 }]);
  const [problem] = problemEntries(after.getState().counts.c1.draft);
  assert.deepEqual([problem.code, problem.problem?.status], ["955", "not-found"], "不认识的留着等人处理");
});

test("一次最多 100 条，多的分批接着传", async () => {
  const products = Array.from({ length: 230 }, (_, index) => productOf(`P${index}`));
  const phone = createPhone(products);
  const session = await startCounting(phone);
  phone.server.before = offline;
  for (const product of products) await session.record("c1", add(1, product));
  await session.retry();
  const failed = phone.server.batches().length;
  phone.server.before = () => undefined;
  await session.retry();
  assert.deepEqual(phone.server.batches().slice(failed).map((batch) => batch.length), [100, 100, 30]);
  assert.deepEqual([Object.keys(serverRows(phone)).length, waitingOf(session)], [230, 0]);
});

test("传的时候又录：接着下一批传，不丢也不重", async () => {
  const phone = createPhone();
  const session = await startCounting(phone);
  let release = () => undefined as void;
  phone.server.hold = new Promise((resolve) => { release = resolve; });
  await session.record("c1", add(10));
  const first = session.retry();
  await session.record("c1", add(8));
  await session.record("c1", add(2, TOWEL));
  assert.deepEqual(rowsOf(session), { "P1/": 18, "P2/": 2 });
  phone.server.hold = null;
  release();
  await first;
  assert.deepEqual(phone.server.batches().map((batch) => batch.map((entry) => entry.quantity)), [[10], [8, 2]]);
  assert.deepEqual([rowsOf(session), serverRows(phone), waitingOf(session)], [{ "P1/": 18, "P2/": 2 }, { "P1/": 18, "P2/": 2 }, 0]);
});

test("前一条传得慢，马上又重数：服务器上也是重数的数，不会因为先后颠倒变成累加", async () => {
  for (const isLost of [false, true]) {
    const phone = createPhone();
    const session = await startCounting(phone);
    let release = () => undefined as void;
    phone.server.hold = new Promise((resolve) => { release = resolve; });
    await session.record("c1", add(10));
    const first = session.retry();
    phone.clock.advance(3_000);
    await session.record("c1", recount(8));
    // 头一条 6 秒之后才轮到，后面的都很快：服务器倒推出来，头一条反而比重数那条晚。
    phone.server.latency = 6_000;
    phone.server.after = () => {
      phone.server.latency = 0;
      phone.server.after = () => undefined;
      if (isLost) offline();
    };
    phone.server.hold = null;
    release();
    await first;
    await session.retry();
    assert.deepEqual([rowsOf(session), serverRows(phone)], [{ "P1/": 8 }, { "P1/": 8 }], isLost ? "响应丢了" : "响应收到了");
  }
});

test("网络慢，同一格连录三次，每次都在前一条还没得到答复时录的：录 10、重数成 8、再加 3，最后是 11", async () => {
  const phone = createPhone();
  const session = await startCounting(phone);
  phone.server.latency = 5_000;
  let release = () => undefined as void;
  const holdNext = () => { phone.server.hold = new Promise((resolve) => { release = resolve; }); };
  holdNext();
  await session.record("c1", add(10));
  await until(() => phone.server.batches().length === 1);
  phone.clock.advance(1_000);
  await session.record("c1", recount(8));
  const letFirstGo = release;
  holdNext();
  letFirstGo();
  await until(() => phone.server.batches().length === 2);
  phone.clock.advance(500);
  await session.record("c1", add(3));
  phone.server.hold = null;
  release();
  await session.retry();
  assert.deepEqual([rowsOf(session), serverRows(phone), waitingOf(session)], [{ "P1/": 11 }, { "P1/": 11 }, 0]);
});

test("手机上存的草稿退回去过（突然没电、重装后从备份恢复）：再录的照样排在已经传上去的后面", async () => {
  const phone = createPhone();
  const first = await startCounting(phone);
  await first.record("c1", add(1));
  await first.retry();
  const backup = [...phone.disk];
  for (const quantity of [10, 5]) await first.record("c1", add(quantity));
  await first.retry();
  phone.kill();
  phone.disk.clear();
  for (const [key, value] of backup) phone.disk.set(key, value);

  phone.clock.advance(60_000);
  const second = phone.open();
  await second.record("c1", recount(8));
  await second.retry();
  assert.deepEqual([rowsOf(second), serverRows(phone), waitingOf(second)], [{ "P1/": 8 }, { "P1/": 8 }, 0]);
});

test("没信号时录 10、马上重数成 8：手机早就放弃的那一次，信号回来才迟到，服务器上还是 8", async () => {
  const phone = createPhone();
  const session = await startCounting(phone);
  phone.server.before = offline;
  await session.record("c1", add(10));
  await session.retry();
  phone.clock.advance(5_000);
  await session.record("c1", recount(8));
  await session.retry();

  phone.clock.advance(200_000);
  phone.server.before = () => undefined;
  const [givenUp] = phone.server.batches();
  await phone.api.saveEntries("c1", givenUp);
  assert.deepEqual(serverRows(phone), { "P1/": 10 }, "迟到的先到了，服务器按刚录的记");
  await session.retry();
  assert.deepEqual([rowsOf(session), serverRows(phone), waitingOf(session)], [{ "P1/": 8 }, { "P1/": 8 }, 0]);
});

test("头一条还在路上 App 就被强行关掉，重开之后它才到：后录的重数还是排在后面", async () => {
  const phone = createPhone();
  const before = await startCounting(phone);
  phone.server.hold = new Promise(() => undefined);
  await before.record("c1", add(10));
  await until(() => phone.server.batches().length === 1);
  phone.clock.advance(3_000);
  await before.record("c1", recount(8));

  phone.kill();
  phone.server.hold = null;
  phone.clock.advance(5_000);
  const after = phone.open();
  await phone.api.saveEntries("c1", phone.server.batches()[0]);
  await after.retry();
  assert.deepEqual([rowsOf(after), serverRows(phone), waitingOf(after)], [{ "P1/": 8 }, { "P1/": 8 }, 0]);
});

test("录 10 已经存上，断网重数成 8；补传之前手机慢了的钟往前对准，服务器上也还是 8，App 重开过也一样", async () => {
  for (const isReopened of [false, true]) {
    const phone = createPhone();
    phone.watch.fast = -60_000;
    let session = await startCounting(phone);
    await session.record("c1", add(10));
    await session.retry();
    if (isReopened) {
      phone.kill();
      session = phone.open();
    }
    phone.clock.advance(30_000);
    phone.server.before = offline;
    await session.record("c1", recount(8));
    await session.retry();

    phone.watch.fast = 0;
    phone.server.before = () => undefined;
    await session.retry();
    assert.equal(phone.server.batches().at(-1)![0].secondsAgo, 60, "倒推出来比录 10 还早");
    assert.deepEqual([rowsOf(session), serverRows(phone), waitingOf(session)], [{ "P1/": 8 }, { "P1/": 8 }, 0]);
  }
});

test("录完就锁屏，半小时后才知道头一条没传成：补传上去，两条都还按原来录的时刻算", async () => {
  const phone = createPhone();
  const session = await startCounting(phone);
  let release = () => undefined as void;
  phone.server.hold = new Promise((resolve) => { release = resolve; });
  await session.record("c1", add(10));
  const first = session.retry();
  await until(() => phone.server.batches().length === 1);
  phone.clock.advance(5_000);
  await session.record("c1", recount(8));
  phone.server.before = () => {
    phone.server.before = offline;
    phone.clock.advance(1_795_000);
    offline();
  };
  phone.server.hold = null;
  release();
  await first;

  phone.server.before = () => undefined;
  await session.retry();
  assert.deepEqual(phone.server.batches().at(-1)!.map((entry) => entry.secondsAgo), [1_800, 1_795]);
  assert.deepEqual([rowsOf(session), serverRows(phone)], [{ "P1/": 8 }, { "P1/": 8 }]);
});

/** 断网时扫套装的主码，只按条码记了 10、5 秒后重数成 8；一分钟后连上了。 */
async function countSetOffline(phone: ReturnType<typeof createPhone>) {
  const session = await startCounting(phone);
  phone.server.before = offline;
  await session.record("c1", { mode: "add", quantity: 10, code: "500" });
  phone.clock.advance(5_000);
  await session.record("c1", { mode: "set", quantity: 8, code: "500" });
  await session.retry();
  phone.clock.advance(60_000);
  phone.server.before = () => undefined;
  await session.retry();
  /** 人选好子项。takes：这一次请求在路上走多久 */
  const choose = async (setCodeId: string, takes = 0) => {
    const [problem] = problemEntries(session.getState().counts.c1.draft);
    phone.server.before = () => {
      phone.server.before = () => undefined;
      phone.clock.advance(takes);
    };
    await session.resolve("c1", problem.entryId, slotOf(SET, setCodeId));
    await session.retry();
  };
  return { session, choose };
}

test("套装主码断网时录 10、重数成 8：先录的没选好子项，后录的不先传；选好的那次传得再慢，最后也是 8", async () => {
  const phone = createPhone();
  const { session, choose } = await countSetOffline(phone);
  assert.deepEqual(problemEntries(session.getState().counts.c1.draft).map((entry) => entry.quantity), [10], "一条一条来，先问先录的");
  assert.equal(waitingOf(session), 1);
  await choose("s2", 8_000);
  await choose("s2");
  assert.deepEqual([rowsOf(session), serverRows(phone), waitingOf(session)], [{ "P3/s2": 8 }, { "P3/s2": 8 }, 0]);
});

test("后录的在等人给先录的选子项：不空着重传，照样看得到别人录的、别人提交了", async () => {
  const phone = createPhone();
  const planned: (() => void)[] = [];
  const session = phone.open(undefined, { later: (task) => void planned.push(task) });
  await session.start(countDetailOf({ expected: [] }));
  phone.server.before = offline;
  await session.record("c1", { mode: "add", quantity: 10, code: "500" });
  await session.record("c1", { mode: "set", quantity: 8, code: "500" });
  await session.retry();
  assert.equal(planned.length, 1, "没连上，过一会儿再传");
  phone.server.before = () => undefined;
  planned.pop()!();
  await session.retry();
  assert.deepEqual([problemEntries(session.getState().counts.c1.draft).length, waitingOf(session), planned.length], [1, 1, 0]);

  const sent = phone.server.batches().length;
  await phone.api.saveEntries("c1", [{ entryId: "other-phone", productCode: "P2", setCodeId: "", mode: "add", quantity: 5, secondsAgo: 0 }]);
  await session.refresh("c1");
  assert.deepEqual(rowsOf(session), { "code:500": 8, "P2/": 5 });
  // 断过网的，隔一会儿看一眼恢复了没有。
  phone.server.before = offline;
  await session.refresh("c1");
  assert.equal(session.getState().counts.c1.failure?.kind, "offline");
  phone.server.before = () => undefined;
  await session.tick("c1");
  assert.equal(session.getState().counts.c1.failure, null);
  assert.equal(phone.server.batches().length, sent + 1, "只有别的手机那一次");
});

test("先录的没选子项就删掉了：等着它的那条接着传，不用等人再点", async () => {
  const phone = createPhone();
  const { session, choose } = await countSetOffline(phone);
  const [first] = problemEntries(session.getState().counts.c1.draft);
  const sent = phone.server.batches().length;
  await session.discard("c1", first.entryId);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(phone.server.batches().length, sent + 1);
  await session.retry();
  await choose("s1");
  assert.deepEqual([rowsOf(session), serverRows(phone)], [{ "P3/s1": 8 }, { "P3/s1": 8 }]);
});

test("断网时只记了条码，连上之后认出来了、马上重数：只记了条码的那次后来才到，也排在重数前面", async () => {
  const phone = createPhone();
  const session = await startCounting(phone);
  await phone.api.saveEntries("c1", [{ entryId: "other-phone", productCode: "P2", setCodeId: "", mode: "add", quantity: 5, secondsAgo: 0 }]);
  phone.server.before = offline;
  await session.record("c1", { mode: "add", quantity: 10, code: "333" });
  await session.retry();
  const [givenUp] = phone.server.batches().slice(-1);
  phone.clock.advance(20_000);
  phone.server.before = () => undefined;
  const found = await session.lookup("c1", "333");
  phone.server.before = offline;
  await session.record("c1", { mode: "set", quantity: 15, slot: slotOf(found!.product!, "") });
  await session.retry();

  phone.clock.advance(5_000);
  phone.server.before = () => undefined;
  await phone.api.saveEntries("c1", givenUp);
  await session.retry();
  assert.deepEqual([rowsOf(session), serverRows(phone), waitingOf(session)], [{ "P2/": 15 }, { "P2/": 15 }, 0]);
});

test("随便怎么折腾 400 轮：请求丢了、慢了、放弃之后才迟到、手机的钟被拨来拨去、App 被杀掉重开，断网只记了条码的乱着顺序选，屏幕上和服务器上都和照着顺序录的一样", async () => {
  const [left, right] = [productOf("P4", { codes: ["700"] }), productOf("P5", { codes: ["700"] })];
  const slots = [[MUG, ""], [MUG, ""], [TOWEL, ""], [SET, "s1"], [SET, "s2"], [left, ""]] as const;
  for (let seed = 1; seed <= 400; seed++) {
    const random = randomOf(seed);
    const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)];
    const phone = createPhone([...PRODUCTS, left, right]);
    /** 录过的，按先后。slot 是最后记到哪一格；认不出来、删掉了的没有 */
    const history = new Map<string, { mode: NewEntry["mode"]; quantity: number; slot?: string }>();
    const nextId = () => `e${history.size + 1}`;
    const open = () => phone.open(undefined, { newId: nextId });
    let session = open();
    await session.start(countDetailOf({ expected: [] }));
    /** 照着顺序录，屏幕上现在该是多少。没传上去的按手机上存的归，还在等人处理的不算。 */
    const truth = () => {
      const local = new Map(session.getState().counts.c1.draft.entries.map((entry) => [entry.entryId, entry]));
      const rows: Record<string, number> = {};
      for (const [id, { mode, quantity, slot }] of history) {
        const entry = local.get(id);
        const key = entry ? !entry.problem && rowKeyOf(entry) : slot;
        if (!key) continue;
        if (mode === "remove") delete rows[key];
        else rows[key] = (mode === "add" ? rows[key] ?? 0 : 0) + quantity;
      }
      return rows;
    };
    const recording: Promise<void>[] = [];
    const record = () => {
      phone.clock.advance(random() * 6_000);
      if (random() < 0.2) phone.watch.fast = (random() - 0.5) * 120_000;
      const quantity = 1 + Math.floor(random() * 50);
      const id = nextId();
      // 333 认得出来，500 要选子项，700 要选商品，999 认不出来。
      const code = random() < 0.35 ? pick(["333", "500", "500", "700", "999"]) : undefined;
      const mode = random() < 0.55 ? "add" : random() < 0.75 || code ? "set" : "remove";
      const [product, setCodeId] = pick(slots);
      const entry: NewEntry = { mode, quantity: mode === "remove" ? 0 : quantity, ...(code ? { code } : { slot: slotOf(product, setCodeId) }) };
      recording.push(session.record("c1", entry));
      history.set(id, { mode, quantity, slot: code ? (code === "333" ? "P2/" : undefined) : `${product.productCode}/${setCodeId}` });
    };
    /** 人随便挑一条来处理：选子项、选商品，偶尔删掉。 */
    const settle = async () => {
      await until(() => session.getState().isLoaded);
      const problem = pick(problemEntries(session.getState().counts.c1.draft));
      if (!problem) return;
      const choices = { "choose-child": [[SET, "s1"], [SET, "s2"]], "choose-product": [[left, ""], [right, ""]] } as const;
      const status = problem.problem!.status;
      if ((status !== "choose-child" && status !== "choose-product") || random() < 0.15) {
        await session.discard("c1", problem.entryId);
        history.get(problem.entryId)!.slot = undefined;
        return;
      }
      const [product, setCodeId] = pick<readonly [typeof SET, string]>(choices[status]);
      await session.resolve("c1", problem.entryId, slotOf(product, setCodeId));
      history.get(problem.entryId)!.slot = `${product.productCode}/${setCodeId}`;
    };
    /** 手机早就放弃了、还在路上的 */
    const late: EntryInput[][] = [];
    const deliverLate = async () => { for (const batch of late.splice(0)) await phone.api.saveEntries("c1", batch); };
    const calm = { before: () => undefined, after: () => undefined };
    const rough = {
      before: () => {
        if (random() < 0.4) record();
        phone.clock.advance(random() * 8_000);
        const fate = random();
        if (fate > 0.4) return;
        if (fate > 0.2) late.push(phone.server.batches().at(-1)!);
        phone.clock.advance(random() * 30_000);
        offline();
      },
      after: () => {
        phone.clock.advance(random() * 8_000);
        if (random() < 0.4) record();
        if (random() < 0.2) offline();
      },
    };
    let wasKilled = false;
    for (let step = 0; step < 8; step++) {
      record();
      Object.assign(phone.server, rough);
      if (random() < 0.5) await settle();
      await session.retry();
      Object.assign(phone.server, calm);
      await Promise.all(recording.splice(0));
      // 正好杀在写完底稿、没写草稿的时候，重开以后那几条会多算一遍，传上去才对：杀过的不看屏幕。
      if (!wasKilled) assert.deepEqual(rowsOf(session), truth(), `第 ${seed} 轮第 ${step + 1} 步，屏幕上`);
      if (random() < 0.4) await deliverLate();
      if (random() < 0.2) {
        phone.kill();
        session = open();
        wasKilled = true;
      }
    }
    await deliverLate();
    do {
      await settle();
      await session.retry();
    } while (problemEntries(session.getState().counts.c1.draft).length > 0);
    assert.deepEqual([rowsOf(session), serverRows(phone), waitingOf(session)], [truth(), truth(), 0], `第 ${seed} 轮`);
  }
});

test("套装主码断网时先记下，联网后要选子项：选完用同一个编号、原来的录入时刻再传", async () => {
  const phone = createPhone();
  const session = await startCounting(phone);
  phone.server.before = offline;
  assert.equal(await session.lookup("c1", "500"), null, "问不到服务器，由页面按原始条码记");
  await session.record("c1", { mode: "add", quantity: 6, code: "500" });
  await session.retry();
  phone.server.before = () => undefined;
  await session.retry();
  const [waiting] = problemEntries(session.getState().counts.c1.draft);
  assert.deepEqual([waiting.problem?.status, waiting.problem?.product?.children.map((child) => child.setCodeId)], ["choose-child", ["s1", "s2"]]);
  assert.deepEqual(rowsOf(session), {}, "没处理好之前不算进数里");
  const sent = phone.server.batches().length;
  await session.tick("c1");
  assert.equal(phone.server.batches().length, sent, "要人处理的不自己再传");

  phone.clock.advance(60_000);
  await session.resolve("c1", waiting.entryId, slotOf(SET, "s2"));
  await session.retry();
  const [[again]] = phone.server.batches().slice(sent);
  assert.deepEqual([again.entryId, again.productCode, again.setCodeId, again.code, again.secondsAgo], [waiting.entryId, "P3", "s2", undefined, 60]);
  assert.deepEqual([rowsOf(session), serverRows(phone)], [{ "P3/s2": 6 }, { "P3/s2": 6 }]);
});

test("不认识的码可以转成待认领：先传照片再传记录，传完删掉手机上的照片；照片不收也不拦记录", async () => {
  const phone = createPhone();
  const session = await startCounting(phone);
  await session.record("c1", { mode: "add", quantity: 3, code: "955" });
  await session.retry();
  const [unknown] = problemEntries(session.getState().counts.c1.draft);
  phone.server.before = offline;
  await session.addUnclaimed("c1", { code: "955", quantity: 3, photoFile: "a.jpg" }, unknown.entryId);
  await session.retry();
  assert.deepEqual([waitingOf(session), problemEntries(session.getState().counts.c1.draft).length, phone.removedPhotos], [1, 0, []], "断网时留着，照片也留着");

  phone.server.before = () => undefined;
  await session.retry();
  assert.deepEqual(phone.server.unclaimed.map(({ entryId, code, quantity, photoKey }) => [entryId, code, quantity, photoKey]), [[unknown.entryId, "955", 3, "key-1"]]);
  assert.deepEqual([phone.removedPhotos, waitingOf(session)], [["a.jpg"], 0]);
  assert.deepEqual(session.getState().counts.c1.sheet?.unclaimed.map((item) => item.code), ["955"]);

  phone.server.before = (path) => { if (path.startsWith("photo")) throw rejection(400, "PHOTO_INVALID"); };
  await session.addUnclaimed("c1", { code: "966", photoFile: "b.heic" });
  await session.retry();
  assert.deepEqual(phone.server.unclaimed.map((item) => [item.code, item.photoKey]), [["955", "key-1"], ["966", undefined]]);
  assert.deepEqual(phone.removedPhotos, ["a.jpg", "b.heic"]);
});

test("照片是好的、服务器那边没存上：过一会儿再传；连着三次都不行，才不带照片记下", async () => {
  for (const failures of [1, 5]) {
    const phone = createPhone();
    const session = await startCounting(phone);
    let left = failures;
    phone.server.before = (path) => { if (path.startsWith("photo") && left-- > 0) throw rejection(503, "PHOTO_STORAGE_FAILED"); };
    await session.addUnclaimed("c1", { code: "955", quantity: 3, photoFile: "a.jpg" });
    await until(() => session.getState().counts.c1.failure?.kind === "busy");
    assert.deepEqual([waitingOf(session), phone.removedPhotos], [1, []], "还没放弃之前，记录和照片都留着");
    while (waitingOf(session) > 0) await session.tick("c1");
    const tries = phone.server.requests.filter((request) => request.path.startsWith("photo")).length;
    assert.deepEqual(
      [tries, phone.server.unclaimed.map(({ code, quantity, photoKey }) => [code, quantity, photoKey]), phone.removedPhotos],
      failures === 1 ? [2, [["955", 3, "key-1"]], ["a.jpg"]] : [3, [["955", 3, undefined]], ["a.jpg"]],
    );
  }
});

test("传照片的工夫换了账号：记录不能用别人的身份传；换回来接着传，照片不用再传一遍", async () => {
  const phone = createPhone();
  const session = await startCounting(phone);
  phone.server.after = (path) => { if (path.startsWith("photo")) phone.login.owner = "jack"; };
  await session.addUnclaimed("c1", { code: "955", photoFile: "a.jpg" });
  await session.retry();
  assert.deepEqual([phone.server.photos.length, phone.server.unclaimed.length, waitingOf(session)], [1, 0, 1]);
  phone.login.owner = "emma";
  await session.retry();
  assert.deepEqual([phone.server.photos.length, phone.server.unclaimed[0].photoKey], [1, "key-1"]);
});

test("断网录完就走开：不靠页面开着，过一会儿自己再传；没权限停下来的、换了账号的不传", async () => {
  const phone = createPhone();
  const planned: (() => void)[] = [];
  const session = phone.open("emma", { later: (task) => void planned.push(task) });
  await session.start(countDetailOf());
  phone.server.before = offline;
  await session.record("c1", add(10));
  await session.record("c1", add(5, TOWEL));
  await session.retry();
  assert.equal(planned.length, 1, "不会越排越多");
  planned.shift()!();
  await until(() => planned.length === 1);
  phone.server.before = () => undefined;
  planned.shift()!();
  await until(() => waitingOf(session) === 0);
  await session.retry();
  assert.deepEqual([serverRows(phone), planned.length], [{ "P1/": 10, "P2/": 5 }, 0], "传完就不再排");

  phone.server.before = () => { throw rejection(403, "INVENTORY_NOT_ALLOWED"); };
  await session.record("c1", add(1));
  await session.retry();
  assert.equal(planned.length, 0, "下班了，等人回到页面再试");

  phone.server.before = offline;
  await session.retry();
  assert.equal(planned.length, 1);
  phone.server.before = () => undefined;
  phone.login.owner = "jack";
  const sent = phone.server.requests.length;
  planned.shift()!();
  await session.tick();
  assert.deepEqual([phone.server.requests.length, planned.length], [sent, 0]);
});

test("照片传上去了、记录没传成：下次只传记录，不把照片再传一遍", async () => {
  const phone = createPhone();
  const session = await startCounting(phone);
  phone.server.before = (path) => { if (path === "unclaimed") offline(); };
  await session.addUnclaimed("c1", { code: "955", photoFile: "a.jpg" });
  await session.retry();
  phone.server.before = () => undefined;
  await session.retry();
  assert.deepEqual([phone.server.photos.length, phone.server.unclaimed[0].photoKey], [1, "key-1"]);
});

test("单子已经被别人提交：列出哪几条没记进去，点「知道了」才清掉；已经记下过的不算没记进去", async () => {
  const phone = createPhone();
  const session = await startCounting(phone);
  phone.server.after = (path) => { if (path === "entries") offline(); };
  await session.record("c1", add(10));
  await session.retry();
  phone.server.after = () => undefined;
  phone.server.before = offline;
  await session.record("c1", add(5, TOWEL));
  await session.retry();
  phone.server.status = "submitted";
  phone.server.before = () => undefined;
  await session.retry();
  const count = session.getState().counts.c1;
  assert.deepEqual(problemEntries(count.draft).map((entry) => [entry.slot?.productCode, entry.quantity]), [["P2", 5]]);
  assert.deepEqual([count.sheet?.count.status, waitingCount(count.draft)], ["submitted", 0]);
  assert.ok([...phone.disk.keys()].some((key) => key.includes("c1")), "没点「知道了」之前，重开 App 还看得到");
  await session.forget("c1");
  assert.deepEqual([session.getState().counts.c1, [...phone.disk.keys()].filter((key) => key.includes("c1"))], [undefined, []]);
});

test("待认领：已经提交的单照样收；作废了的不收，留着不再传，顺便取到单子已经作废", async () => {
  const phone = createPhone();
  const session = await startCounting(phone);
  phone.server.status = "submitted";
  await session.addUnclaimed("c1", { code: "955" });
  await session.retry();
  assert.deepEqual([phone.server.unclaimed.length, waitingOf(session)], [1, 0]);

  phone.server.status = "voided";
  await session.addUnclaimed("c1", { code: "966", photoFile: "b.jpg" });
  await session.retry();
  const { draft, sheet } = session.getState().counts.c1;
  assert.deepEqual([refusedUnclaimed(draft).map((item) => item.code), waitingOf(session), sheet?.count.status], [["966"], 0, "voided"]);
  const sent = phone.server.requests.filter((request) => request.path === "unclaimed").length;
  await session.retry();
  assert.equal(phone.server.requests.filter((request) => request.path === "unclaimed").length, sent, "不收的不会一直传");
  assert.deepEqual(phone.removedPhotos, []);
  await session.discard("c1", refusedUnclaimed(draft)[0].entryId);
  assert.deepEqual([session.getState().counts.c1.draft.unclaimed, phone.removedPhotos], [[], ["b.jpg"]], "删掉它，照片也从手机上删");
});

test("下班后没权限（403）：录的还在手机上，不自己再试；回到页面、手动点才再试", async () => {
  const phone = createPhone();
  const session = await startCounting(phone);
  phone.server.before = () => { throw rejection(403, "INVENTORY_NOT_ALLOWED"); };
  await session.record("c1", add(10));
  await session.tick("c1");
  const count = () => session.getState().counts.c1;
  assert.deepEqual([count().failure?.kind, waitingOf(session)], ["denied", 1]);
  const sent = phone.server.requests.length;
  await session.tick("c1");
  await session.record("c1", add(1));
  await session.tick();
  assert.equal(phone.server.requests.length, sent, "停下来了");
  phone.server.before = () => undefined;
  await session.retry();
  assert.deepEqual([count().failure, rowsOf(session), serverRows(phone)], [null, { "P1/": 11 }, { "P1/": 11 }]);
});

test("看不到单子了（404，可能只是换了店上班）：没传的、等人处理的都留着等人清，什么都不剩的直接清掉", async () => {
  const phone = createPhone();
  const session = await startCounting(phone);
  await session.record("c1", { mode: "add", quantity: 3, code: "955" });
  await session.retry();
  phone.server.before = () => { throw rejection(404, "COUNT_NOT_FOUND"); };
  assert.equal((await session.refresh("c1"))?.kind, "gone");
  assert.deepEqual(problemEntries(session.getState().counts.c1.draft).map((entry) => entry.code), ["955"], "服务器没收下、还没处理的");
  await session.record("c1", add(10));
  assert.equal((await session.refresh("c1"))?.kind, "gone");
  assert.deepEqual([session.getState().counts.c1.failure?.kind, waitingOf(session)], ["gone", 1]);
  await session.forget("c1");

  await session.start(countDetailOf());
  assert.equal((await session.refresh("c1"))?.kind, "gone");
  assert.equal(session.getState().counts.c1, undefined);
});

test("点了清掉，页面一换又来补传：说了不要的不会再传上去；没清成的照样留着接着传", async () => {
  const phone = createPhone();
  let isBroken = false;
  const session = phone.open("emma", {
    storage: {
      getString: async (key) => phone.disk.get(key) ?? null,
      setString: async (key, value) => void phone.disk.set(key, value),
      removeItem: async (key) => {
        if (isBroken) throw new Error("disk error");
        phone.disk.delete(key);
      },
    },
  });
  await session.start(countDetailOf());
  phone.server.before = () => { throw rejection(404, "COUNT_NOT_FOUND"); };
  await session.record("c1", add(10));
  await session.retry();
  phone.server.before = () => undefined;
  await Promise.all([session.forget("c1"), session.retry()]);
  assert.deepEqual([serverRows(phone), session.getState().counts], [{}, {}]);

  await session.start(countDetailOf());
  phone.server.before = offline;
  await session.record("c1", add(4));
  await session.retry();
  isBroken = true;
  await assert.rejects(session.forget("c1"), /disk error/);
  phone.server.before = () => undefined;
  await session.retry();
  assert.deepEqual(serverRows(phone), { "P1/": 4 });
});

/** 两张卡片印着同一个条码，上次盘到的只有其中一张。 */
const [CARD, OTHER_CARD] = [productOf("P4", { barcode: "777" }), productOf("P5", { barcode: "777" })];
async function startWithCard() {
  const phone = createPhone([CARD, OTHER_CARD]);
  const session = phone.open();
  await session.start(countDetailOf({ expected: [{ product: CARD, setCodeIds: [""] }] }));
  return { phone, session };
}

test("几个商品共用一个条码、手机上只有其中一个：联网时由服务器说，让人选；选的时候不抹掉录过的", async () => {
  const { phone, session } = await startWithCard();
  await session.record("c1", add(10, CARD));
  await session.retry();
  const found = await session.lookup("c1", "777");
  assert.deepEqual([found?.status, found?.candidates.map((product) => product.productCode)], ["choose-product", ["P4", "P5"]]);
  await session.choose("c1", []);
  assert.deepEqual(rowsOf(session), { "P4/": 10 });
  await session.record("c1", add(3, CARD));
  await session.retry();
  assert.deepEqual([rowsOf(session), serverRows(phone)], [{ "P4/": 13 }, { "P4/": 13 }]);

  phone.server.before = offline;
  assert.equal((await session.lookup("c1", "777"))?.status, "choose-product", "选过一次，断网也知道有两个");
});

test("断网：手机认得的直接用，知道断了就不再每扫一次等一回；认不出的由页面按条码记", async () => {
  const { phone, session } = await startWithCard();
  phone.server.before = offline;
  assert.equal((await session.lookup("c1", "777"))?.product?.productCode, "P4");
  assert.equal(session.getState().counts.c1.failure?.kind, "offline");
  const asked = phone.server.requests.length;
  assert.equal((await session.lookup("c1", "777"))?.product?.productCode, "P4");
  assert.equal(phone.server.requests.length, asked);
  assert.equal(await session.lookup("c1", "955"), null);
});

test("网络慢：手机认得的只等一会儿就用手机上的，也不说成断网；认不出的等久一点", async (context) => {
  const phone = createPhone();
  const signals: AbortSignal[] = [];
  const session = phone.open("emma", {
    // 掐不断的请求：也得到点就不等。
    api: { ...phone.api, lookupCode: (_countGuid, _code, signal) => { signals.push(signal); return new Promise(() => undefined); } },
  });
  await session.start(countDetailOf({ expected: [{ product: MUG, setCodeIds: [""] }] }));
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const known = session.lookup("c1", "111");
  context.mock.timers.tick(1_500);
  assert.equal((await known)?.product?.productCode, "P1");
  assert.equal(signals[0].aborted, true);
  assert.equal(session.getState().counts.c1.failure, null);

  const unknown = session.lookup("c1", "955");
  context.mock.timers.tick(7_999);
  assert.equal(session.getState().counts.c1.failure, null, "还在等");
  context.mock.timers.tick(1);
  assert.equal(await unknown, null);
  assert.equal(session.getState().counts.c1.failure?.kind, "offline");
});

test("认码顺便看到别人刚录的；问的工夫里自己那条得到了答复，就不拿更早的行盖掉它", async () => {
  const phone = createPhone();
  let gate: Promise<void> | null = null;
  const session = phone.open("emma", {
    api: {
      ...phone.api,
      lookupCode: async (...args) => {
        const found = await phone.api.lookupCode(...args);
        await gate;
        return found;
      },
    },
  });
  await session.start(countDetailOf());
  await phone.api.saveEntries("c1", [{ entryId: "jack-1", productCode: "P2", setCodeId: "", mode: "add", quantity: 4, secondsAgo: 0 }]);
  await session.lookup("c1", "333");
  await session.choose("c1", []);
  assert.deepEqual(rowsOf(session), { "P2/": 4 });

  let open = () => undefined as void;
  gate = new Promise((resolve) => { open = resolve; });
  const asking = session.lookup("c1", "111");
  await until(() => phone.server.requests.some((request) => request.path === "lookup 111"));
  await session.record("c1", add(10));
  await session.retry();
  open();
  await asking;
  await session.choose("c1", []);
  assert.deepEqual(rowsOf(session), { "P1/": 10, "P2/": 4 });
});

test("坏掉的本机数据当没有，不影响打开；索引坏了，再打开这张单时没传完的还找得回来", async (context) => {
  context.mock.method(console, "warn", () => undefined);
  const phone = createPhone();
  const before = await startCounting(phone);
  phone.server.before = offline;
  await before.record("c1", add(10));
  await before.retry();
  phone.server.before = () => undefined;
  const keyOf = (suffix: string) => [...phone.disk.keys()].find((key) => key.endsWith(suffix))!;

  phone.disk.set(keyOf(":sheet"), "{坏的");
  const draft = JSON.parse(phone.disk.get(keyOf(":draft"))!);
  phone.disk.set(keyOf(":draft"), JSON.stringify({ ...draft, lastOrder: { draftId: 7 }, entries: [null, { entryId: "x" }, ...draft.entries] }));
  const second = phone.open();
  await second.retry();
  assert.deepEqual([rowsOf(second), serverRows(phone)], [{ "P1/": 10 }, { "P1/": 10 }], "底稿坏了，没传完的照样传上去");

  phone.server.before = offline;
  await second.record("c1", add(1));
  await second.retry();
  const [{ entryId, draftId }] = second.getState().counts.c1.draft.entries;
  assert.equal(draftId, entryId, "编号坏了，当另一份草稿重新编");
  phone.disk.set(keyOf(":index"), "[1, 2");
  const third = phone.open();
  await third.retry();
  assert.deepEqual(third.getState().counts, {});
  phone.server.before = () => undefined;
  await third.refresh("c1");
  await third.retry();
  assert.deepEqual([rowsOf(third), serverRows(phone)], [{ "P1/": 11 }, { "P1/": 11 }]);
});

test("换账号登录：看不到别人的，也不替别人传；换回来接着传", async () => {
  const phone = createPhone();
  const emma = await startCounting(phone);
  phone.server.before = offline;
  await emma.record("c1", add(10));
  await emma.retry();
  phone.server.before = () => undefined;
  phone.login.owner = "jack";
  const sent = phone.server.requests.length;
  const jack = phone.open();
  await jack.retry();
  assert.deepEqual(jack.getState(), { isLoaded: true, counts: {} });
  await emma.tick("c1");
  await emma.retry();
  assert.equal(phone.server.requests.length, sent, "登录的已经不是 Emma，她的录入不能用 Jack 的身份传");

  phone.login.owner = "emma";
  await phone.open().retry();
  assert.deepEqual(serverRows(phone), { "P1/": 10 });
});

test("存不进手机就不算录上：抛出去让页面说明，界面上也不显示", async () => {
  const phone = createPhone();
  let isFull = false;
  const session = phone.open("emma", {
    storage: {
      getString: async () => null,
      setString: async () => { if (isFull) throw new Error("disk full"); },
      removeItem: async () => undefined,
    },
  });
  await session.start(countDetailOf());
  isFull = true;
  await assert.rejects(session.record("c1", add(10)), /disk full/);
  assert.deepEqual(rowsOf(session), {});
});

test("取最新的整张单：先把攒着的传掉；没传成的先不取，免得同一条算两遍；别人录的也看得到", async () => {
  const phone = createPhone();
  const session = await startCounting(phone);
  phone.server.after = (path) => { if (path === "entries") offline(); };
  await session.record("c1", add(10));
  await session.refresh("c1");
  assert.deepEqual(rowsOf(session), { "P1/": 10 });
  assert.equal(phone.server.requests.some((request) => request.path === "detail"), false);

  phone.server.after = () => undefined;
  await session.refresh("c1");
  // 别人用另一台手机录了一个。
  await phone.api.saveEntries("c1", [{ entryId: "jack-1", productCode: "P2", setCodeId: "", mode: "add", quantity: 4, secondsAgo: 0 }]);
  await session.record("c1", add(1));
  await session.retry();
  assert.deepEqual(rowsOf(session), { "P1/": 11 });
  await session.tick("c1");
  assert.deepEqual(rowsOf(session), { "P1/": 11, "P2/": 4 }, "行数对不上就取一次最新的");
  const requests = phone.server.requests.length;
  await session.tick("c1");
  assert.equal(phone.server.requests.length, requests, "没有变化就不再取");
});

test("没有要传的时候断了网：隔一会儿探一下，恢复了就把提示去掉", async () => {
  const phone = createPhone();
  const session = await startCounting(phone);
  phone.server.before = offline;
  assert.equal((await session.refresh("c1"))?.kind, "offline");
  await session.tick("c1");
  assert.equal(session.getState().counts.c1.failure?.kind, "offline");
  phone.server.before = () => undefined;
  await session.tick("c1");
  assert.equal(session.getState().counts.c1.failure, null);
});

test("认码：联网认过的记在手机上，断网也认得出；没权限照实说，不当成断网", async () => {
  const phone = createPhone();
  const session = await startCounting(phone);
  assert.equal((await session.lookup("c1", "333"))?.product?.productCode, "P2");
  assert.equal((await session.lookup("c1", "000"))?.status, "not-found");
  await session.retry();
  phone.server.before = offline;
  const reopened = phone.open();
  await reopened.retry();
  assert.equal((await reopened.lookup("c1", "333"))?.product?.productCode, "P2");
  assert.equal(await reopened.lookup("c1", "501"), null);
  assert.equal(reopened.getState().counts.c1.failure?.kind, "offline");
  phone.server.before = () => { throw rejection(500, "x"); };
  assert.equal(await reopened.lookup("c1", "501"), null, "服务器出错也先按原始条码记");
  phone.server.before = () => { throw rejection(403, "INVENTORY_NOT_ALLOWED"); };
  await assert.rejects(reopened.lookup("c1", "501"));
  phone.server.before = () => undefined;
  assert.equal((await reopened.lookup("c1", "501"))?.setCodeId, "s1");
  assert.equal(reopened.getState().counts.c1.failure, null, "认得出就是连上了");
});

test("核对时选过的存在手机上，提交之前一直留着；提交好的单不再存着", async () => {
  const phone = createPhone();
  const session = await startCounting(phone);
  await session.choose("c1", [{ productCode: "P1", setCodeId: "", action: "zero" }]);
  const reopened = phone.open();
  await reopened.retry();
  assert.deepEqual(reopened.getState().counts.c1.draft.choices, [{ productCode: "P1", setCodeId: "", action: "zero" }]);
  await reopened.start(countDetailOf({ count: countOf({ status: "submitted" }) }));
  assert.deepEqual([...phone.disk.keys()].filter((key) => key.includes("c1")), []);
  const again = phone.open();
  await again.retry();
  assert.deepEqual(again.getState().counts, {});
});

test("服务器一条都没答复：停下来，不空转", async () => {
  const phone = createPhone();
  const session = await startCounting(phone);
  const silent = phone.open("emma", { api: { ...phone.api, saveEntries: async () => ({ count: countOf(), results: [] }) } });
  await session.record("c1", add(1));
  await silent.retry();
  assert.deepEqual([silent.getState().counts.c1.failure?.kind, waitingOf(silent)], ["other", 1]);
});
