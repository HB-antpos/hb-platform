// 聊天记录存在手机上的规则：用 Node 自带的 SQLite 和真的 AES-GCM 跑，只有密钥的存放换成了假的。
import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import type { SqliteConnectionPort, SqlValue } from "@/shared/db/types";
import { createChatCache } from "./cache";
import { LocalHistory, LocalHistoryStore, type HistoryCipher } from "./local-history";
import { ChatError } from "./errors";
import { startHistorySync } from "./local-history-sync";
import type { RoomMessages } from "./messages";
import { loadOlderMessages, roomMessagesOptions } from "./room-loading";
import { chatKeys } from "./routes";
import { BEN, conversationOf, ME, messageOf, ROOM_ID } from "./test-data";
import type { ChatMessage, ConversationSummary, MessageChanges, MessagePage } from "./types";

const OTHER_ID = "22222222-2222-2222-2222-222222222222";
const NOW = new Date("2026-12-27T00:00:00Z");
const CURSOR = "2026-12-26T00:00:00Z";
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
/** 反复检查到通过为止，一直不过才失败。加解密多久做完要看机器忙不忙，不能等一段固定的时间就下结论。 */
async function until(check: () => unknown, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await check();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
    }
    await settle();
  }
}

const portOf = (db: DatabaseSync): SqliteConnectionPort => ({
  exec: async (sql) => db.exec(sql),
  run: async (sql, args: readonly SqlValue[] = []) => {
    const result = db.prepare(sql).run(...(args as SQLInputValue[]));
    return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
  },
  getFirst: async <T extends object>(sql: string, args: readonly SqlValue[] = []) =>
    (db.prepare(sql).get(...(args as SQLInputValue[])) as T | undefined) ?? null,
  getAll: async <T extends object>(sql: string, args: readonly SqlValue[] = []) => db.prepare(sql).all(...(args as SQLInputValue[])) as T[],
  withExclusiveTransaction: () => Promise.reject(new Error("没用到")),
  close: async () => db.close(),
});

async function cipherOf(): Promise<HistoryCipher> {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const encode = (text: string) => new TextEncoder().encode(text);
  return {
    async seal(text, context) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encode(context) }, key, encode(text));
      return new Uint8Array([...iv, ...new Uint8Array(sealed)]);
    },
    async open(sealed, context) {
      const options = { name: "AES-GCM", iv: sealed.slice(0, 12), additionalData: encode(context) };
      return new TextDecoder().decode(await crypto.subtle.decrypt(options, key, sealed.slice(12)));
    },
  };
}

/** 每条隔一分钟，最后一条在 NOW 前一天。 */
const at = (minutesBefore: number) => new Date(NOW.getTime() - 86_400_000 - minutesBefore * 60_000).toISOString();
const rangeOf = (from: number, to: number, change: (seq: number) => Partial<ChatMessage> = () => ({})) =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index).map((seq) => messageOf(seq, { createdAt: at(1000 - seq), ...change(seq) }));
const changesOf = (change: Partial<MessageChanges["conversations"][number]> = {}, ids = [ROOM_ID]): MessageChanges => ({
  cursor: CURSOR,
  conversations: ids.map((conversationId) => ({ conversationId, visibleAfterSeq: 0, recalled: [], ...change })),
});
const seqsOf = (page: { items: ChatMessage[] } | null) => (page ? [page.items[0].seq, page.items[page.items.length - 1].seq, page.items.length] : null);

async function setup({ ready = true } = {}) {
  const db = new DatabaseSync(":memory:");
  const cipher = await cipherOf();
  let now = NOW;
  const open = () => LocalHistoryStore.open(portOf(db), cipher, () => now);
  const store = await open();
  if (ready) await store.applyChanges(changesOf({}, [ROOM_ID, OTHER_ID]));
  return { db, cipher, store, open, setNow: (next: Date) => { now = next; } };
}

test("存了能读回来，重新打开也在；一次给最新的 50 条，再往前接着给", async () => {
  const run = await setup();
  await run.store.save(ROOM_ID, rangeOf(1, 120));
  const reopened = await run.open();
  assert.equal(reopened.getCursor(), CURSOR);
  const latest = await reopened.latest(ROOM_ID);
  assert.deepEqual(seqsOf(latest), [71, 120, 50]);
  assert.equal(latest!.hasOlder, true);
  assert.equal(latest!.items[49].body, "第 120 条");
  assert.deepEqual(seqsOf(await reopened.older(ROOM_ID, 71)), [21, 70, 50]);
  const last = await reopened.older(ROOM_ID, 21);
  assert.deepEqual([seqsOf(last), last!.hasMore], [[1, 20, 20], false]);
  assert.equal(await reopened.older(ROOM_ID, 1), null);
  assert.equal(await reopened.latest(OTHER_ID), null);
});

test("库文件里看不到明文；挪到别的会话、别的段就解不开", async () => {
  const run = await setup();
  await run.store.save(ROOM_ID, [messageOf(1, { createdAt: at(1), body: "salary 5000", sender: BEN })]);
  const dump = Buffer.concat(
    run.db.prepare("SELECT * FROM history_segment").all().flatMap((row) => Object.values(row).map((value) => Buffer.from(value instanceof Uint8Array ? value : String(value)))),
  ).toString("latin1");
  for (const text of ["salary", "Ben", "bbbb-2"]) assert.equal(dump.includes(text), false, text);
  run.db.exec(`UPDATE history_segment SET conversation_id = '${OTHER_ID}'`);
  await assert.rejects(run.store.latest(OTHER_ID));
});

test("中间断开的不会硬接：只给连着的，接不上就让调用方问服务器", async () => {
  const run = await setup();
  await run.store.save(ROOM_ID, [...rangeOf(1, 40), ...rangeOf(60, 65)]);
  assert.deepEqual(seqsOf(await run.store.latest(ROOM_ID)), [60, 65, 6]);
  assert.equal(await run.store.older(ROOM_ID, 60), null);
  assert.deepEqual(seqsOf(await run.store.older(ROOM_ID, 41)), [1, 40, 40]);
});

test("改了排班：打卡卡片用原来的序号再存一次，换成新内容，不多一条", async () => {
  const run = await setup();
  const card = (rosterEnd: string) =>
    messageOf(60, { createdAt: new Date(Date.parse(CURSOR) + 60_000).toISOString(), kind: "punch", sender: null, body: null, payload: { day: { key: "k", rosterEnd } } });
  await run.store.save(ROOM_ID, [...rangeOf(1, 59), card("19:00"), messageOf(61, { createdAt: NOW.toISOString() })]);
  await run.store.save(ROOM_ID, [card("17:30")]);
  const latest = (await (await run.open()).latest(ROOM_ID))!;
  assert.deepEqual([seqsOf(latest), latest.items[48].payload], [[12, 61, 50], { day: { key: "k", rosterEnd: "17:30" } }]);
});

test("撤回：原文和别人引用里的原文都清掉；晚到的旧内容不会把它变回来", async () => {
  const run = await setup();
  const quote = { seq: 10, kind: "text" as const, sender: BEN, text: "第 10 条", recalled: false };
  const messages = rangeOf(1, 120, (seq) => (seq === 110 ? { replyTo: quote } : {}));
  await run.store.save(ROOM_ID, messages);
  const recalled = [{ seq: 10, recalledAt: NOW.toISOString(), recalledBy: BEN }];
  await run.store.recall(ROOM_ID, recalled);
  await run.store.save(ROOM_ID, messages.slice(0, 20));
  const old = (await run.store.older(ROOM_ID, 21))!.items[9];
  assert.deepEqual([old.seq, old.body, old.recalledBy?.userGuid], [10, null, BEN.userGuid]);
  const reply = (await run.store.latest(ROOM_ID))!.items.find((message) => message.seq === 110)!.replyTo!;
  assert.deepEqual([reply.text, reply.recalled], [null, true]);
});

test("撤回先到、旧内容后到：没存过的、引用里的，都不会把原文存进来", async () => {
  const run = await setup();
  const quote = { seq: 10, kind: "text" as const, sender: BEN, text: "第 10 条", recalled: false };
  const messages = rangeOf(1, 20, (seq) => (seq === 15 ? { replyTo: quote } : {}));
  await run.store.save(ROOM_ID, messages.slice(12));
  await run.store.recall(ROOM_ID, [{ seq: 10, recalledAt: NOW.toISOString(), recalledBy: BEN }]);
  await run.store.save(ROOM_ID, messages);
  const { items } = (await run.store.latest(ROOM_ID))!;
  assert.deepEqual([items[9].body, items[14].replyTo?.text, items[14].replyTo?.recalled], [null, null, true]);
});

test("离开期间的变化：撤回的清空，不在的会话删掉，看不到的那段删掉，重新能看到时再补", async () => {
  const run = await setup();
  await run.store.save(ROOM_ID, rangeOf(1, 120));
  await run.store.save(OTHER_ID, rangeOf(1, 5));
  await run.store.applyChanges(changesOf({ visibleAfterSeq: 60, recalled: [{ seq: 100, recalledAt: NOW.toISOString(), recalledBy: null }] }));
  assert.equal(await run.store.latest(OTHER_ID), null);
  const latest = await run.store.latest(ROOM_ID);
  assert.equal(latest!.items.find((message) => message.seq === 100)!.body, null);
  const first = await run.store.older(ROOM_ID, 71);
  assert.deepEqual([seqsOf(first), first!.hasMore], [[61, 70, 10], false]);
  assert.equal(await run.store.nextGap(ROOM_ID, 120), null);
  // 看不到的不会又存进来。
  await run.store.save(ROOM_ID, rangeOf(55, 61));
  assert.equal(await run.store.older(ROOM_ID, 61), null);
  await run.store.applyChanges(changesOf());
  assert.equal(await run.store.nextGap(ROOM_ID, 120), 101);
});

test("满 6 个月的删掉，一段里只到期一部分也拆开删；删掉的不会又去补", async () => {
  const run = await setup();
  const old = (seq: number) => ({ createdAt: new Date(Date.UTC(2026, 5, seq)).toISOString() });
  await run.store.save(ROOM_ID, rangeOf(1, 30, old));
  // 6 月 27 日零点以前的一开始就不存。
  assert.deepEqual(seqsOf(await run.store.latest(ROOM_ID)), [27, 30, 4]);
  run.setNow(new Date("2026-12-29T00:00:00Z"));
  await run.store.expire();
  assert.deepEqual(seqsOf(await run.store.latest(ROOM_ID)), [29, 30, 2]);
  assert.equal(await run.store.nextGap(ROOM_ID, 30), null);
  assert.equal((await run.store.latest(ROOM_ID))!.hasOlder, true, "更早的服务器上还有，往上翻要能接着翻");
  run.setNow(new Date("2027-07-01T00:00:00Z"));
  await run.store.expire();
  assert.equal(await run.store.latest(ROOM_ID), null);
  assert.equal(await run.store.size(), 0);
});

/** 偶数条是打卡卡片；before 之前（含）的发生在这个账号开始存之前。 */
const punchesOf = (from: number, to: number, before: number) =>
  rangeOf(from, to, (seq) => ({
    ...(seq % 2 ? {} : { kind: "punch" as const, body: null, payload: { name: "Ben punched" } }),
    createdAt: new Date(Date.parse(CURSOR) + (seq - before - 1) * 60_000).toISOString(),
  }));

test("换账号以后，之前的打卡卡片不存；文字照样连着往前翻，不会反复去补；之后的新卡片照常存", async () => {
  const run = await setup();
  await run.store.save(ROOM_ID, punchesOf(1, 300, 200));
  const latest = await run.store.latest(ROOM_ID);
  assert.deepEqual([seqsOf(latest), latest!.items.some((message) => message.kind === "punch")], [[251, 300, 50], true]);
  assert.equal(await run.store.nextGap(ROOM_ID, 300), null);
  const older = await run.store.older(ROOM_ID, 201);
  assert.deepEqual([seqsOf(older), older!.items.every((message) => message.kind === "text"), older!.hasMore], [[101, 199, 50], true, true]);
  assert.deepEqual(seqsOf(await run.store.older(ROOM_ID, 101)), [1, 99, 50]);
  // 看的时候从服务器取回来的也一样不存；重新打开 App，起点不变。
  const reopened = await run.open();
  await reopened.applyChanges({ ...changesOf({}, [ROOM_ID]), cursor: NOW.toISOString() });
  await reopened.save(ROOM_ID, [...punchesOf(190, 200, 200), ...punchesOf(301, 302, 200)]);
  assert.equal((await reopened.older(ROOM_ID, 201))!.items.some((message) => message.kind === "punch"), false);
  assert.equal((await reopened.latest(ROOM_ID))!.items[49].kind, "punch");
});

test("前面全是以前的打卡卡片：当作手机上没有，去问服务器", async () => {
  const run = await setup();
  const cards = punchesOf(1, 160, 160).map((message) => ({ ...message, kind: "punch" as const }));
  await run.store.save(ROOM_ID, cards);
  assert.deepEqual([await run.store.latest(ROOM_ID), await run.store.older(ROOM_ID, 161), await run.store.nextGap(ROOM_ID, 160)], [null, null, null]);
});

test("还没问过撤回之前什么都不存", async () => {
  const run = await setup({ ready: false });
  await run.store.save(ROOM_ID, rangeOf(1, 5));
  assert.equal(await run.store.latest(ROOM_ID), null);
  assert.equal(await run.store.nextGap(ROOM_ID, 5), null);
});

test("别的版本留下的库打不开，由外面删掉重建", async () => {
  const run = await setup();
  run.db.exec("PRAGMA user_version = 99");
  await assert.rejects(run.open());
});

// ------------------------------------------------------------------ 聊天各处用的入口

async function setupFacade(open?: () => Promise<LocalHistoryStore | null>) {
  const run = await setup();
  let destroyed = 0;
  const history = new LocalHistory({ open: open ?? (async () => run.store), destroy: async () => { destroyed += 1; } });
  return { ...run, history, destroyed: () => destroyed };
}

test("删之前就发出去的请求，回来以后不存：被移出群、删了私聊、断网期间被移出", async () => {
  for (const remove of [
    (history: LocalHistory) => history.forget(ROOM_ID),
    (history: LocalHistory) => history.keepOnly([OTHER_ID]),
    (history: LocalHistory) => history.applyChanges(changesOf({}, [OTHER_ID])),
  ]) {
    const { history } = await setupFacade();
    const before = history.writer(ROOM_ID);
    await before.save(rangeOf(1, 5));
    void remove(history);
    await before.save(rangeOf(1, 5));
    assert.equal(await history.latest(ROOM_ID), null);
    await history.writer(ROOM_ID).save(rangeOf(6, 7));
    assert.deepEqual(seqsOf(await history.latest(ROOM_ID)), [6, 7, 2]);
  }
});

test("库坏了、空间不够：整个删掉，聊天照常，不抛错", async () => {
  const run = await setupFacade();
  await run.history.writer(ROOM_ID).save(rangeOf(1, 5));
  run.db.exec("UPDATE history_segment SET sealed = zeroblob(40)");
  assert.equal(await run.history.latest(ROOM_ID), null);
  assert.deepEqual([run.destroyed(), run.history.isOff], [1, true]);
  await run.history.writer(ROOM_ID).save(rangeOf(1, 5));
  assert.equal(await run.history.size(), 0);

  const broken = await setupFacade(() => Promise.reject(new Error("打不开")));
  assert.equal(await broken.history.latest(ROOM_ID), null);
  assert.equal(broken.destroyed(), 1);
});

test("锁着屏读不到密钥：不删，下次再试", async () => {
  let locked = true;
  const run = await setup();
  await run.store.save(ROOM_ID, rangeOf(1, 5));
  const { history, destroyed } = await setupFacade(async () => (locked ? null : run.store));
  assert.equal(await history.latest(ROOM_ID), null);
  locked = false;
  assert.deepEqual(seqsOf(await history.latest(ROOM_ID)), [1, 5, 5]);
  assert.equal(destroyed(), 0);
});

test("登录过期只关上不删；退出登录全部删掉，关上以后再退出也一样删", async () => {
  const closed = await setupFacade();
  await closed.history.writer(ROOM_ID).save(rangeOf(1, 5));
  await closed.history.close();
  assert.equal(await closed.history.latest(ROOM_ID), null);
  assert.equal(closed.destroyed(), 0);
  await closed.history.wipe();
  assert.equal(closed.destroyed(), 1);

  // 正在打开时退出：等开完再删，不会删了又被建出来。
  const steps: string[] = [];
  const run = await setup();
  const history = new LocalHistory({
    open: async () => { await settle(); steps.push("开"); return run.store; },
    destroy: async () => { steps.push("删"); },
  });
  const reading = history.latest(ROOM_ID);
  await history.wipe();
  assert.equal(await reading, null);
  assert.deepEqual(steps, ["开", "删"]);
});

// ------------------------------------------------------------------ 跟服务器核对、慢慢补齐

async function setupSync({ total = 230, error, pageError }: { total?: number; error?: Error; pageError?: Error } = {}) {
  const run = await setupFacade();
  const requests: string[] = [];
  const recalled: MessageChanges["conversations"][] = [];
  let busy = 0;
  const api = {
    messageChanges: async (since: string | null) => {
      requests.push(`变化 ${since}`);
      if (error) throw error;
      return changesOf({}, [ROOM_ID, OTHER_ID]);
    },
    messages: async (id: string, query: { beforeSeq?: number; limit: number }) => {
      requests.push(`${id === ROOM_ID ? "甲" : "乙"} ${query.beforeSeq}`);
      if (id === ROOM_ID && pageError) throw pageError;
      const from = Math.max(1, query.beforeSeq! - query.limit);
      return { items: rangeOf(from, query.beforeSeq! - 1), hasMore: from > 1 };
    },
  };
  const rooms = [
    conversationOf({ lastSeq: total }),
    conversationOf({ id: OTHER_ID, lastSeq: 3, lastActivityAt: "2026-12-01T00:00:00Z" }),
    conversationOf({ id: "outside", lastSeq: 9, isMember: false }),
  ];
  const start = () =>
    startHistorySync({
      history: run.history,
      api,
      loadConversations: async () => rooms,
      onRecalled: (changes) => recalled.push(changes),
      isBusy: () => busy-- > 0,
      wait: () => settle().then(() => undefined),
    });
  /** 等到请求正好是这些，再看一会儿，确认没有多出来的。 */
  const expectRequests = async (expected: string[]) => {
    await until(() => assert.deepEqual(requests, expected));
    await finish();
    assert.deepEqual(requests.splice(0), expected);
  };
  return { ...run, start, requests, expectRequests, recalled, setBusy: (times: number) => { busy = times; } };
}
/** 只用来看「没有多出来的」；要等某件事发生，用 until。 */
const finish = () => new Promise((resolve) => setTimeout(resolve, 150));

test("先问变化，再给每个会话补最新的，再往深处补；总部不在的群不碰；第二次连上不重复下载", async () => {
  const run = await setupSync();
  run.setBusy(3);
  run.start();
  await run.expectRequests([`变化 ${CURSOR}`, "甲 231", "乙 4", "甲 151", "甲 51"]);
  assert.equal(run.recalled.length, 1);
  assert.equal(await run.store.nextGap(ROOM_ID, 230), null);
  run.start();
  await run.expectRequests([`变化 ${CURSOR}`]);
});

test("停下以后不再请求，下次从缺的地方接着补", async () => {
  const run = await setupSync();
  const stop = run.start();
  while (run.requests.length < 2) await settle();
  stop();
  await finish();
  assert.ok(run.requests.length <= 2);
  run.start();
  await until(async () => assert.equal(await run.store.nextGap(ROOM_ID, 230), null));
});

test("群聊服务是旧版、账号停用：不存，已经存的删掉；断网时留着", async () => {
  for (const [status, destroyed] of [[404, 1], [403, 1], [null, 0], [502, 0]] as const) {
    const run = await setupSync({ error: new ChatError("X", status) });
    run.start();
    await finish();
    assert.equal(run.destroyed(), destroyed, String(status));
    assert.equal(run.requests.length, 1);
  }
});

test("一个会话取不了就跳过；补过还说缺的不会一直要", async () => {
  const run = await setupSync({ pageError: new ChatError("CHAT_CONVERSATION_NOT_FOUND", 404) });
  run.start();
  await run.expectRequests([`变化 ${CURSOR}`, "甲 231", "乙 4", "甲 231"]);
});

// ------------------------------------------------------------------ 接到聊天页上

/** 服务器上有 1～total 条；手机上存着 stored 这一段。接口要手动放行，才看得出先显示的是手机上的。 */
async function setupRoom({ stored, total, isMember = true }: { stored: [number, number] | null; total: number; isMember?: boolean }) {
  const run = await setupFacade();
  if (stored) await run.store.save(ROOM_ID, rangeOf(...stored));
  const client = new QueryClient();
  client.setQueryData<ConversationSummary[]>(chatKeys.conversations(ME.userGuid), [conversationOf({ lastSeq: total, isMember })]);
  const server = { from: 1, renamed: false };
  const waiting: ((error?: Error) => void)[] = [];
  const api = {
    messages: (_id: string, query: { beforeSeq?: number; afterSeq?: number; limit: number }) =>
      new Promise<MessagePage>((resolve, reject) =>
        waiting.push((error) => {
          if (error) return reject(error);
          const all = rangeOf(server.from, total, () => (server.renamed ? { sender: { ...BEN, displayName: "Benny" } } : {}));
          const wanted = all.filter((message) => message.seq < (query.beforeSeq ?? Infinity) && message.seq > (query.afterSeq ?? 0));
          const items = query.afterSeq === undefined ? wanted.slice(-query.limit) : wanted.slice(0, query.limit);
          resolve({ items, hasMore: items.length < wanted.length });
        }),
      ),
    detail: () => Promise.reject(new Error("没用到")),
  };
  const deps = { queryClient: client, api, myGuid: ME.userGuid, isOffline: () => false, history: run.history };
  const room = () => client.getQueryData<RoomMessages>(chatKeys.messages(ME.userGuid, ROOM_ID));
  return {
    ...run,
    server,
    cache: createChatCache(client, ME.userGuid, run.history),
    room,
    seqs: () => seqsOf(room() ?? null),
    open: () => {
      const observer = new QueryObserver<RoomMessages>(client, { ...roomMessagesOptions(deps, ROOM_ID), retry: false });
      return { observer, close: observer.subscribe(() => undefined) };
    },
    older: () => loadOlderMessages(deps, ROOM_ID),
    /** 放行一个请求。放行以后到写进内存，中间没有加解密，让出一轮就够，不用等条件。 */
    answer: async (error?: Error) => {
      while (!waiting.length) await settle();
      waiting.shift()!(error);
      await settle();
    },
    waiting,
    done: () => client.clear(),
  };
}

test("刚打开 App 点进去：不等网络先显示手机上的，核对完换成最新的，并存回手机", async () => {
  const run = await setupRoom({ stored: [1, 80], total: 85 });
  const { observer, close } = run.open();
  // 这时还没放行任何请求，能等到就说明显示的是手机上存的，不是服务器给的。
  await until(() => assert.deepEqual([run.seqs(), observer.getCurrentResult().isLoading], [[31, 80, 50], false]));
  assert.equal(run.waiting.length, 1, "显示的同时已经在核对");
  await run.answer();
  assert.deepEqual(run.seqs(), [31, 85, 55]);
  assert.deepEqual(seqsOf(await run.history.latest(ROOM_ID)), [36, 85, 50]);
  close();
  run.done();
});

test("断网：手机上的照样显示、照样往前翻", async () => {
  const run = await setupRoom({ stored: [1, 80], total: 80 });
  const { observer, close } = run.open();
  await run.answer(new ChatError("CHAT_NETWORK"));
  assert.equal(observer.getCurrentResult().isError, true);
  assert.deepEqual(run.seqs(), [31, 80, 50]);
  await run.older();
  assert.deepEqual([run.seqs(), run.room()!.hasOlder], [[1, 80, 80], false]);
  await run.answer(new ChatError("CHAT_NETWORK"));
  assert.deepEqual(run.seqs(), [1, 80, 80], "核对失败不影响已经显示的");
  close();
  run.done();
});

test("往前翻：先显示手机上的，核对后改过的名字跟着变；手机上没有才等服务器，取回来也存下", async () => {
  const run = await setupRoom({ stored: [51, 130], total: 130 });
  const { close } = run.open();
  await run.answer();
  run.server.renamed = true;
  await run.older();
  assert.deepEqual(run.seqs(), [51, 130, 80]);
  await run.answer();
  assert.deepEqual([run.seqs(), run.room()!.items[29].sender?.displayName], [[31, 130, 100], "Benny"]);
  const loading = run.older();
  // 请求发出去了，说明手机上已经找过、确实没有。只等一小会儿的话，可能还没找完就检查，看不出问题。
  await until(() => assert.equal(run.waiting.length, 1));
  assert.deepEqual(run.seqs(), [31, 130, 100], "这一页手机上没有，要等");
  await run.answer();
  await loading;
  assert.deepEqual([run.seqs(), run.room()!.hasOlder], [[1, 130, 130], false]);
  assert.deepEqual(seqsOf(await run.history.older(ROOM_ID, 31)), [1, 30, 30]);
  close();
  run.done();
});

test("在别的手机上删过私聊：核对时发现看不到了，内存里和手机上存的都丢掉", async () => {
  const run = await setupRoom({ stored: [1, 80], total: 80 });
  const { close } = run.open();
  run.server.from = 76;
  await run.answer();
  assert.deepEqual([run.seqs(), run.room()!.hasOlder], [[76, 80, 5], false]);
  assert.deepEqual(seqsOf(await run.history.latest(ROOM_ID)), [76, 80, 5]);
  assert.equal(await run.history.older(ROOM_ID, 76), null);
  close();
  run.done();
});

test("总部看自己不在的群：不存", async () => {
  const run = await setupRoom({ stored: null, total: 5, isMember: false });
  const { close } = run.open();
  await run.answer();
  assert.deepEqual(run.seqs(), [1, 5, 5]);
  assert.equal(await run.history.latest(ROOM_ID), null);
  close();
  run.done();
});

test("实时来的：没打开的会话也存下；撤回、被移出、删私聊，手机上的跟着变", async () => {
  const run = await setupRoom({ stored: [1, 5], total: 5 });
  await run.cache.addMessage(messageOf(6, { createdAt: at(1) }));
  assert.deepEqual(seqsOf(await run.history.latest(ROOM_ID)), [1, 6, 6]);
  run.cache.handleEvent("messageRecalled", { conversationId: ROOM_ID, seq: 2, recalledAt: NOW.toISOString(), recalledBy: BEN });
  assert.equal((await run.history.latest(ROOM_ID))!.items[1].body, null);
  run.cache.handleEvent("conversationRemoved", { conversationId: ROOM_ID });
  assert.equal(await run.history.latest(ROOM_ID), null);

  const direct = await setupRoom({ stored: [1, 5], total: 5 });
  direct.cache.forgetMessages(ROOM_ID);
  assert.equal(await direct.history.latest(ROOM_ID), null);
  const unlisted = await setupRoom({ stored: [1, 5], total: 5 });
  unlisted.cache.dropUnlisted([]);
  assert.equal(await unlisted.history.latest(ROOM_ID), null);
});

test("重新连上补来的撤回：内存里还留着原文的也清掉", async () => {
  const run = await setupRoom({ stored: [1, 5], total: 5 });
  const { close } = run.open();
  await run.answer();
  run.cache.applyMissedRecalls(changesOf({ recalled: [{ seq: 3, recalledAt: NOW.toISOString(), recalledBy: BEN }] }).conversations);
  assert.equal(run.room()!.items[2].body, null);
  close();
  run.done();
});
