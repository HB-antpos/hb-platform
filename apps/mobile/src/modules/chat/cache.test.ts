// 实时事件怎么写进缓存，以及发送队列。用真的 QueryClient，事件用服务端的原始格式。
import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { createChatCache } from "./cache";
import { ChatError } from "./errors";
import type { RoomMessages } from "./messages";
import { chatKeys } from "./routes";
import { createChatSender } from "./sender";
import { BEN, ME, ROOM_ID, conversationOf, messageOf } from "./test-data";
import type { ChatMessage, ConversationSummary, PendingMessage, SendTextRequest } from "./types";

const listKey = chatKeys.conversations(ME.userGuid);
const roomKey = chatKeys.messages(ME.userGuid, ROOM_ID);
const detailKey = chatKeys.detail(ME.userGuid, ROOM_ID);
const outboxKey = chatKeys.outbox(ME.userGuid, ROOM_ID);

function setup({ lastSeq = 3 } = {}) {
  const client = new QueryClient();
  client.setQueryData<ConversationSummary[]>(listKey, [conversationOf({ lastSeq, lastReadSeq: lastSeq })]);
  client.setQueryData<RoomMessages>(roomKey, {
    items: Array.from({ length: lastSeq }, (_, index) => messageOf(index + 1)),
    hasOlder: false,
  });
  client.setQueryData(detailKey, "群信息");
  const isStale = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated === true;
  return {
    client,
    cache: createChatCache(client, ME.userGuid),
    isStale,
    conversation: () => client.getQueryData<ConversationSummary[]>(listKey)![0],
    seqs: () => client.getQueryData<RoomMessages>(roomKey)!.items.map((message) => message.seq),
    items: () => client.getQueryData<RoomMessages>(roomKey)!.items,
    pending: () => client.getQueryData<PendingMessage[]>(outboxKey) ?? [],
    done: () => client.clear(),
  };
}

test("新消息：列表和聊天页一起更新", () => {
  const run = setup();
  run.cache.handleEvent("message", messageOf(4));
  assert.deepEqual(run.seqs(), [1, 2, 3, 4]);
  assert.equal(run.conversation().lastSeq, 4);
  assert.equal(run.isStale(roomKey) || run.isStale(listKey), false);
  run.done();
});

test("中间缺了消息：聊天页标成过期去重新同步，不硬接", () => {
  const run = setup();
  run.cache.handleEvent("message", messageOf(6));
  assert.deepEqual(run.seqs(), [1, 2, 3]);
  assert.equal(run.isStale(roomKey), true);
  run.done();
});

test("刚被拉进的群：重新取列表", () => {
  const run = setup();
  run.cache.handleEvent("message", messageOf(1, { conversationId: "22222222-2222-2222-2222-222222222222" }));
  assert.equal(run.isStale(listKey), true);
  run.done();
});

test("撤回：聊天页和列表都变；撤回的是 @我 的那条时重取列表", () => {
  const run = setup();
  const event = { conversationId: ROOM_ID, seq: 2, recalledAt: "2026-12-14T01:01:00Z", recalledBy: BEN };
  run.cache.handleEvent("messageRecalled", event);
  assert.equal(run.items()[1].body, null);
  assert.equal(run.isStale(listKey), false);
  run.cache.handleEvent("message", messageOf(4, { mentions: [ME] }));
  run.cache.handleEvent("messageRecalled", { ...event, seq: 4 });
  assert.equal(run.conversation().lastMessage?.body, null);
  assert.equal(run.isStale(listKey), true);
  run.done();
});

test("已读：自己在别的手机上读的改未读数，别人读的改已读人数", () => {
  const run = setup();
  run.cache.handleEvent("message", messageOf(4));
  run.cache.handleEvent("message", messageOf(5, { sender: ME }));
  assert.equal(run.items()[4].readCount, 0, "实时事件不带已读人数，自己发的从 0 开始");
  run.cache.handleEvent("read", { conversationId: ROOM_ID, userGuid: BEN.userGuid, fromSeq: 4, toSeq: 5 });
  assert.equal(run.items()[4].readCount, 1);
  run.cache.handleEvent("message", messageOf(6));
  run.cache.handleEvent("read", { conversationId: ROOM_ID, userGuid: ME.userGuid.toLowerCase(), fromSeq: 5, toSeq: 6 });
  assert.equal(run.conversation().lastReadSeq, 6);
  run.done();
});

test("群信息变了重取；被移出群时从列表去掉，并让打开着的聊天页发现", () => {
  const run = setup();
  run.cache.handleEvent("conversationChanged", { conversationId: ROOM_ID });
  assert.equal(run.isStale(detailKey) && run.isStale(listKey), true);
  run.cache.handleEvent("conversationRemoved", { conversationId: ROOM_ID });
  assert.deepEqual(run.client.getQueryData(listKey), []);
  run.done();
});

test("看不懂的事件不影响已有数据", () => {
  const run = setup();
  for (const payload of [null, "x", {}, { conversationId: ROOM_ID }, { seq: 4 }]) {
    for (const name of ["message", "messageRecalled", "read"] as const) run.cache.handleEvent(name, payload);
  }
  assert.deepEqual(run.seqs(), [1, 2, 3]);
  run.done();
});

test("退出登录清空缓存以后，迟到的事件不会把数据写回去", () => {
  const run = setup();
  run.client.clear();
  run.cache.handleEvent("message", messageOf(4));
  run.cache.handleEvent("messageRecalled", { conversationId: ROOM_ID, seq: 1, recalledAt: "2026-12-14T01:01:00Z" });
  assert.equal(run.client.getQueryData(listKey), undefined);
  assert.equal(run.client.getQueryData(roomKey), undefined);
});

test("发送：先显示发送中，成功后换成正式消息；引用和 @ 一起带上", async () => {
  const run = setup();
  const requests: SendTextRequest[] = [];
  const sender = createChatSender({
    api: {
      sendText: async (_id, request) => {
        requests.push(request);
        assert.equal(run.pending()[0].status, "sending");
        return messageOf(4, { sender: ME, clientMessageId: request.clientMessageId });
      },
    },
    cache: run.cache,
    createId: () => "c1",
    now: () => new Date("2026-12-14T01:00:30Z"),
  });
  const replyTo = { seq: 2, kind: "text" as const, sender: BEN, text: "第 2 条", recalled: false };
  await sender.send(ROOM_ID, { body: "@Ben 好的", replyTo, mentions: [BEN] });
  assert.deepEqual(requests, [{ clientMessageId: "c1", body: "@Ben 好的", replyToSeq: 2, mentions: [BEN.userGuid] }]);
  assert.deepEqual(run.pending(), []);
  assert.deepEqual(run.seqs(), [1, 2, 3, 4]);
  assert.equal(run.conversation().lastReadSeq, 4);
  run.done();
});

test("发送：按顺序一条一条发；失败的留着，重发时编号不变，也可以删掉", async () => {
  const run = setup();
  const order: string[] = [];
  const replies: (() => ChatMessage)[] = [
    () => {
      throw new ChatError("CHAT_NETWORK");
    },
    () => messageOf(4, { sender: ME, clientMessageId: "c2" }),
    () => messageOf(5, { sender: ME, clientMessageId: "c1" }),
  ];
  let next = 0;
  const sender = createChatSender({
    api: {
      sendText: async (_id, request) => {
        order.push(`开始 ${request.clientMessageId}`);
        await new Promise((resolve) => setTimeout(resolve, 5));
        order.push(`结束 ${request.clientMessageId}`);
        return replies.shift()!();
      },
    },
    cache: run.cache,
    createId: () => `c${(next += 1)}`,
    now: () => new Date("2026-12-14T01:00:30Z"),
  });
  const draft = (body: string) => ({ body, replyTo: null, mentions: [] });
  await Promise.all([sender.send(ROOM_ID, draft("一")), sender.send(ROOM_ID, draft("二"))]);
  assert.deepEqual(order, ["开始 c1", "结束 c1", "开始 c2", "结束 c2"]);
  assert.deepEqual(run.pending().map(({ clientMessageId, status, errorCode }) => [clientMessageId, status, errorCode]), [["c1", "failed", "CHAT_NETWORK"]]);

  const retried = sender.retry(ROOM_ID, run.pending()[0]);
  assert.equal(run.pending()[0].status, "sending");
  await retried;
  assert.equal(order[4], "开始 c1");
  assert.deepEqual(run.pending(), []);
  assert.deepEqual(run.seqs(), [1, 2, 3, 4, 5]);

  run.cache.setPending(ROOM_ID, () => [{ ...draft("三"), clientMessageId: "c9", createdAt: "", status: "failed", errorCode: null }]);
  sender.discard(ROOM_ID, run.pending()[0]);
  assert.deepEqual(run.pending(), []);
  run.done();
});
