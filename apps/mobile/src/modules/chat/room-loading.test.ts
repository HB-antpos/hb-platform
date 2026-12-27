// 在列表页提前取消息：取哪些、什么时候停，以及点进去时能不能直接显示。用真的 QueryClient，接口换成会延迟的假接口。
import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { createChatCache } from "./cache";
import { NO_HISTORY } from "./local-history";
import type { RoomMessages } from "./messages";
import { createRoomLoader, createRoomWarmer, roomMessagesOptions, WARM_ROOM_LIMIT } from "./room-loading";
import { chatKeys } from "./routes";
import { conversationOf, detailOf, ME, messageOf, ROOM_ID } from "./test-data";
import type { ConversationSummary } from "./types";

const settle = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
/** 第 1 个最新，往后越来越旧。 */
const roomsOf = (count: number, change: Partial<ConversationSummary> = {}) =>
  Array.from({ length: count }, (_, index) =>
    conversationOf({ id: `r${index + 1}`, lastActivityAt: new Date(Date.UTC(2026, 11, 14, 1, 0, 59 - index)).toISOString(), ...change }),
  );

/** 手动放行的假加载，用来看同时有几个在取。 */
function setupWarmer(loaded: Record<string, number> = {}) {
  const started: string[] = [];
  const waiting: { resolve: () => void; reject: (error: Error) => void }[] = [];
  const warmer = createRoomWarmer({
    loadedSeq: (id) => loaded[id] ?? null,
    load: (id) => {
      started.push(id);
      return new Promise<void>((resolve, reject) => waiting.push({ resolve, reject }));
    },
  });
  return {
    warmer,
    started,
    finish: async (error?: Error) => {
      const next = waiting.shift()!;
      if (error) next.reject(error);
      else next.resolve();
      await settle();
    },
    waiting,
  };
}

test("按列表顺序取前 10 个，同时最多 2 个", async () => {
  const run = setupWarmer();
  // 列表顺序：置顶在前，其余按最后活动时间；传进来的先后不算数。
  const rooms = roomsOf(WARM_ROOM_LIMIT + 3);
  rooms[11] = { ...rooms[11], pinned: true };
  run.warmer.update([...rooms].reverse());
  assert.deepEqual(run.started, ["r12", "r1"]);
  while (run.waiting.length) {
    assert.ok(run.waiting.length <= 2);
    await run.finish();
  }
  assert.deepEqual(run.started, ["r12", "r1", "r2", "r3", "r4", "r5", "r6", "r7", "r8", "r9"]);
});

test("总部不在的群不提前取（会留查看记录），按到那一行也不取", () => {
  const run = setupWarmer();
  const [outside] = roomsOf(1, { isMember: false });
  run.warmer.update([outside]);
  run.warmer.press(outside);
  assert.deepEqual(run.started, []);
});

test("已经是最新的不取；列表里有更新的消息时才补；取失败的不反复重试", async () => {
  const run = setupWarmer({ r1: 5, r2: 4 });
  const rooms = roomsOf(3);
  run.warmer.update(rooms);
  assert.deepEqual(run.started, ["r2", "r3"], "r1 已经有第 5 条了");
  await run.finish(new Error("网络不通"));
  await run.finish();
  run.warmer.update(rooms.map((room) => ({ ...room })));
  assert.equal(run.started.length, 2, "列表重画、别的群来消息时不重来");
  run.warmer.update([{ ...rooms[1], lastSeq: 6 }]);
  assert.deepEqual(run.started, ["r2", "r3", "r2"]);
});

test("手指按下时马上取，不排队；已经在取的不重复；离开列表页后不再开始新的", async () => {
  const run = setupWarmer();
  const rooms = roomsOf(5);
  run.warmer.update(rooms);
  run.warmer.press(rooms[4]);
  run.warmer.press(rooms[0]);
  assert.deepEqual(run.started, ["r1", "r2", "r5"]);
  run.warmer.stop();
  await run.finish();
  await run.finish();
  run.warmer.update(rooms);
  run.warmer.press(rooms[3]);
  assert.deepEqual(run.started, ["r1", "r2", "r5"]);
});

/** 每个请求都慢 20 毫秒的假接口。 */
function setupLoader({ isCurrent = () => true }: { isCurrent?: () => boolean } = {}) {
  const client = new QueryClient();
  const calls: string[] = [];
  let last = 5;
  const api = {
    messages: async (_id: string, query: { afterSeq?: number }) => {
      calls.push(query.afterSeq === undefined ? "整页" : `从 ${query.afterSeq} 起核对`);
      await settle(20);
      const from = (query.afterSeq ?? 0) + 1;
      return { items: Array.from({ length: last - from + 1 }, (_, index) => messageOf(from + index)), hasMore: false };
    },
    detail: async () => {
      calls.push("群信息");
      await settle(20);
      return detailOf();
    },
  };
  const cache = createChatCache(client, ME.userGuid, NO_HISTORY);
  const deps = { queryClient: client, api, myGuid: ME.userGuid, isOffline: () => false, history: NO_HISTORY };
  const roomKey = chatKeys.messages(ME.userGuid, ROOM_ID);
  return {
    client,
    cache,
    calls,
    load: createRoomLoader({ ...deps, cache, isCurrent }),
    setLast: (seq: number) => { last = seq; },
    seqs: () => client.getQueryData<RoomMessages>(roomKey)?.items.map((message) => message.seq),
    /** 打开聊天页：返回刚打开那一刻的状态。 */
    open: () => {
      const observer = new QueryObserver<RoomMessages>(client, roomMessagesOptions(deps, ROOM_ID));
      const close = observer.subscribe(() => undefined);
      return { close, first: observer.getCurrentResult() };
    },
  };
}

test("提前取过的：点进去第一眼就有消息，不转圈；后台只核对，新消息和撤回照样带回来", async () => {
  const run = setupLoader();
  await run.load(ROOM_ID);
  assert.deepEqual(run.calls, ["整页", "群信息"], "先取消息，再取群信息；没有别的请求（不标已读）");
  run.setLast(6);
  const page = run.open();
  assert.equal(page.first.isLoading, false);
  assert.equal(page.first.data?.items.length, 5);
  await settle(40);
  assert.deepEqual(run.calls, ["整页", "群信息", "从 0 起核对"]);
  assert.deepEqual(run.seqs(), [1, 2, 3, 4, 5, 6]);
  page.close();
  run.client.clear();
});

test("还在路上就点进去：接着等同一个请求，不重发；群信息已经有了就不再取", async () => {
  const run = setupLoader();
  const loading = run.load(ROOM_ID);
  await settle(5);
  const page = run.open();
  assert.equal(page.first.isLoading, true);
  await loading;
  assert.deepEqual(run.calls, ["整页", "群信息"]);
  page.close();
  await run.load(ROOM_ID);
  assert.deepEqual(run.calls, ["整页", "群信息", "从 0 起核对"]);
  run.client.clear();
});

test("缺了一些再补上：没点进去的仍然只留 50 条", async () => {
  const run = setupLoader();
  run.setLast(50);
  await run.load(ROOM_ID);
  run.setLast(90);
  await run.load(ROOM_ID);
  assert.deepEqual([run.seqs()?.[0], run.seqs()?.length], [41, 50]);
  run.client.clear();
});

test("消息和群信息一直留在内存里，不再 5 分钟就丢", async () => {
  const run = setupLoader();
  await run.load(ROOM_ID);
  for (const key of [chatKeys.messages(ME.userGuid, ROOM_ID), chatKeys.detail(ME.userGuid, ROOM_ID)]) {
    assert.equal(run.client.getQueryCache().find({ queryKey: key })?.gcTime, Infinity);
  }
  run.client.clear();
});

test("退出登录、换账号：路上的作废，后面的不再取", async () => {
  let current = true;
  const run = setupLoader({ isCurrent: () => current });
  const loading = run.load(ROOM_ID).catch(() => undefined);
  await settle(5);
  current = false;
  run.client.clear();
  await loading;
  await settle(40);
  await run.load(ROOM_ID);
  assert.deepEqual(run.calls, ["整页"]);
  assert.equal(run.seqs(), undefined);
  run.client.clear();
});

test("提前取的路上被移出群：结果不留下来", async () => {
  const run = setupLoader();
  const { cache } = run;
  run.client.setQueryData(chatKeys.conversations(ME.userGuid), [conversationOf()]);
  const loading = run.load(ROOM_ID).catch(() => undefined);
  await settle(5);
  cache.handleEvent("conversationRemoved", { conversationId: ROOM_ID });
  await loading;
  await settle(40);
  assert.equal(run.seqs(), undefined);
  run.client.clear();
});
