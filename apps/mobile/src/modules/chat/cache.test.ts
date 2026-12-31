// 实时事件怎么写进缓存，以及发送队列。用真的 QueryClient，事件用服务端的原始格式。
import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { createChatCache } from "./cache";
import { NO_HISTORY } from "./local-history";
import { ChatError } from "./errors";
import type { RoomMessages, RoomWindow } from "./messages";
import { chatKeys } from "./routes";
import { createChatSender } from "./sender";
import { BEN, ME, ROOM_ID, conversationOf, detailOf, directOf, messageOf, pendingOf, pinOf } from "./test-data";
import type { AttachmentFile, ChatMessage, ConversationDetail, ConversationSummary, PendingMessage, SendMessageRequest } from "./types";

const listKey = chatKeys.conversations(ME.userGuid);
const roomKey = chatKeys.messages(ME.userGuid, ROOM_ID);
const detailKey = chatKeys.detail(ME.userGuid, ROOM_ID);
const outboxKey = chatKeys.outbox(ME.userGuid, ROOM_ID);
const historyKey = chatKeys.history(ME.userGuid, ROOM_ID);
const OTHER_ID = "22222222-2222-2222-2222-222222222222";

/** 当作聊天页开着：只占着这份消息，不真的去取。返回关掉它的函数。 */
const openRoom = (client: QueryClient) =>
  new QueryObserver(client, { queryKey: roomKey, enabled: false }).subscribe(() => undefined);

function setup({ lastSeq = 3 } = {}) {
  const client = new QueryClient();
  client.setQueryData<ConversationSummary[]>(listKey, [conversationOf({ lastSeq, lastReadSeq: lastSeq })]);
  client.setQueryData<RoomMessages>(roomKey, {
    items: Array.from({ length: lastSeq }, (_, index) => messageOf(index + 1)),
    hasOlder: false,
  });
  client.setQueryData(detailKey, detailOf());
  const isStale = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated === true;
  return {
    client,
    cache: createChatCache(client, ME.userGuid, NO_HISTORY),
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

test("改了排班：打卡卡片用原来的序号再来一次，聊天页、另开的那一段、列表都就地换掉，不多一条、不算未读", () => {
  const run = setup();
  const card = (seq: number, rosterEnd: string) =>
    messageOf(seq, { kind: "punch", sender: null, body: null, payload: { event: "clock_in", day: { key: "k", rosterEnd } } });
  run.client.setQueryData<RoomWindow>(historyKey, { items: [messageOf(3), card(4, "19:00")], hasOlder: true, hasNewer: true });
  for (const message of [card(4, "19:00"), card(4, "17:30")]) run.cache.handleEvent("message", message);
  const endOf = (message: ChatMessage | null) => (message?.payload?.day as { rosterEnd: string }).rosterEnd;
  assert.deepEqual([run.seqs(), endOf(run.items()[3])], [[1, 2, 3, 4], "17:30"]);
  const past = run.client.getQueryData<RoomWindow>(historyKey)!;
  assert.deepEqual([past.items.map((message) => message.seq), endOf(past.items[1]), past.hasNewer], [[3, 4], "17:30", true]);
  assert.deepEqual([run.conversation().lastSeq, run.conversation().unreadCount, endOf(run.conversation().lastMessage)], [4, 0, "17:30"]);

  // 后面已经有新消息：只换那一张，列表最后一行还是新消息；没在另开那一段里的，不往里加。
  run.cache.handleEvent("message", messageOf(5));
  run.cache.handleEvent("message", card(4, "18:00"));
  assert.deepEqual([run.seqs(), endOf(run.items()[3]), run.conversation().lastMessage?.seq], [[1, 2, 3, 4, 5], "18:00", 5]);
  assert.deepEqual(run.client.getQueryData<RoomWindow>(historyKey)!.items.map((message) => message.seq), [3, 4]);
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

test("私聊删除了自己这边的记录：本机的旧消息和没发出去的一起清掉，对方再发来时只有新的", async () => {
  const run = setup();
  run.client.setQueryData(listKey, [directOf({ lastSeq: 3, lastReadSeq: 3 })]);
  run.client.setQueryData(historyKey, { items: [messageOf(1)], hasOlder: false });
  run.cache.setPending(ROOM_ID, () => [pendingOf("p1")]);
  run.cache.handleEvent("conversationRemoved", { conversationId: ROOM_ID });
  assert.deepEqual(run.client.getQueryData(listKey), []);
  assert.equal(run.client.getQueryData(roomKey), undefined);
  assert.equal(run.client.getQueryData(historyKey), undefined);
  assert.deepEqual(run.pending(), []);
  await run.cache.addMessage(messageOf(4));
  assert.equal(run.client.getQueryData(roomKey), undefined, "旧消息不会跟着新消息回来");
  assert.equal(run.isStale(listKey), true, "重新取列表，聊天重新出现");
  run.done();
});

test("私聊不在列表里（还没说过话、列表没取回来）时，也认得出是私聊并清掉", () => {
  const run = setup();
  run.client.setQueryData(listKey, []);
  run.client.setQueryData(detailKey, detailOf({ conversation: directOf() }));
  run.cache.handleEvent("conversationRemoved", { conversationId: ROOM_ID });
  assert.equal(run.client.getQueryData(roomKey), undefined);
  run.done();
});

test("被移出群：没开着的聊天页，消息和群信息一起清掉；别的群不动", () => {
  const run = setup();
  const otherKey = chatKeys.messages(ME.userGuid, OTHER_ID);
  run.client.setQueryData<RoomMessages>(otherKey, { items: [messageOf(1)], hasOlder: false });
  run.cache.handleEvent("conversationRemoved", { conversationId: ROOM_ID });
  assert.equal(run.client.getQueryData(roomKey), undefined);
  assert.equal(run.client.getQueryData(detailKey), undefined);
  assert.ok(run.client.getQueryData(otherKey));
  run.done();
});

test("被移出群：正开着的聊天页先留着内容，由重取的结果提示；离开时再清掉", () => {
  const run = setup();
  const close = openRoom(run.client);
  run.cache.handleEvent("conversationRemoved", { conversationId: ROOM_ID });
  assert.deepEqual(run.seqs(), [1, 2, 3]);
  close();
  run.cache.trimMessages(ROOM_ID);
  assert.equal(run.client.getQueryData(roomKey), undefined);
  assert.equal(run.client.getQueryData(detailKey), undefined);
  run.done();
});

test("断网期间被移出群：重新取到列表后，不在列表里的清掉；正开着的不动，没发出去的留着", () => {
  const run = setup();
  run.cache.setPending(ROOM_ID, () => [pendingOf("p1")]);
  run.cache.dropUnlisted([conversationOf()]);
  assert.deepEqual(run.seqs(), [1, 2, 3], "还在列表里的留着");

  const close = openRoom(run.client);
  run.cache.dropUnlisted([]);
  assert.deepEqual(run.seqs(), [1, 2, 3]);
  close();
  run.cache.dropUnlisted([]);
  assert.equal(run.client.getQueryData(roomKey), undefined);
  assert.equal(run.client.getQueryData(detailKey), undefined);
  assert.equal(run.pending().length, 1);
  run.done();
});

test("没开着的聊天页：一直来新消息也只留最新 50 条", () => {
  const run = setup({ lastSeq: 50 });
  run.cache.handleEvent("message", messageOf(51));
  assert.deepEqual([run.seqs()[0], run.seqs().length], [2, 50]);
  const close = openRoom(run.client);
  run.cache.handleEvent("message", messageOf(52));
  assert.equal(run.seqs().length, 51, "正开着的不裁");
  close();
  run.done();
});

test("排班变了：只重取这个群的排班，别的不动", () => {
  const run = setup();
  const rosterKey = chatKeys.roster(ME.userGuid, ROOM_ID);
  const otherKey = chatKeys.roster(ME.userGuid, "22222222-2222-2222-2222-222222222222");
  run.client.setQueryData(rosterKey, { today: "2026-12-17", weeks: [] });
  run.client.setQueryData(otherKey, { today: "2026-12-17", weeks: [] });
  run.cache.handleEvent("rosterChanged", { conversationId: ROOM_ID });
  assert.equal(run.isStale(rosterKey), true);
  assert.equal(run.isStale(otherKey) || run.isStale(detailKey) || run.isStale(listKey), false);
  // 看不懂的不处理。
  run.cache.handleEvent("rosterChanged", null);
  assert.equal(run.isStale(otherKey), false);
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

/** 只发文字，用不到上传。 */
const noFiles = { upload: async () => assert.fail("不该上传"), releaseFile: () => assert.fail("没有文件") };

test("发送：先显示发送中，成功后换成正式消息；引用和 @ 一起带上", async () => {
  const run = setup();
  const requests: SendMessageRequest[] = [];
  const sender = createChatSender({
    api: {
      send: async (_id, request) => {
        requests.push(request);
        assert.equal(run.pending()[0].status, "sending");
        return messageOf(4, { sender: ME, clientMessageId: request.clientMessageId });
      },
    },
    cache: run.cache,
    ...noFiles,
    createId: () => "c1",
    now: () => new Date("2026-12-14T01:00:30Z"),
  });
  const replyTo = { seq: 2, kind: "text" as const, sender: BEN, text: "第 2 条", recalled: false };
  await sender.send(ROOM_ID, { body: "@Ben 好的", replyTo, mentions: [BEN] });
  assert.deepEqual(requests, [{ clientMessageId: "c1", kind: "text", body: "@Ben 好的", attachmentId: null, replyToSeq: 2, mentions: [BEN.userGuid] }]);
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
      send: async (_id, request) => {
        order.push(`开始 ${request.clientMessageId}`);
        await new Promise((resolve) => setTimeout(resolve, 5));
        order.push(`结束 ${request.clientMessageId}`);
        return replies.shift()!();
      },
    },
    cache: run.cache,
    ...noFiles,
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

  run.cache.setPending(ROOM_ID, () => [pendingOf("c9", { status: "failed" })]);
  sender.discard(ROOM_ID, run.pending()[0]);
  assert.deepEqual(run.pending(), []);
  run.done();
});

test("发图片：先传文件再发消息；传好了没发成的，重发不再传；服务端不认这个文件时重新传", async () => {
  const run = setup();
  const photo: AttachmentFile = { kind: "image", uri: "file:///cache/a.jpg", width: 800, height: 600, durationMs: null };
  const steps: string[] = [];
  const failures: (ChatError | null)[] = [new ChatError("CHAT_NETWORK"), new ChatError("CHAT_INVALID_REQUEST", 400), null];
  let uploads = 0;
  const sender = createChatSender({
    api: {
      send: async (_id, request) => {
        steps.push(`发 ${request.kind} ${request.attachmentId} ${request.body}`);
        const failure = failures.shift();
        if (failure) throw failure;
        return messageOf(4, { kind: "image", body: null, sender: ME, clientMessageId: request.clientMessageId });
      },
    },
    cache: run.cache,
    upload: async (_id, file) => {
      steps.push(`传 ${file.uri}`);
      return `f${(uploads += 1)}`;
    },
    releaseFile: (file, attachmentId) => steps.push(`放开 ${file.uri} ${attachmentId}`),
    createId: () => "c1",
    now: () => new Date("2026-12-14T01:00:30Z"),
  });
  await sender.sendFile(ROOM_ID, photo);
  assert.deepEqual(run.pending().map((item) => [item.status, item.attachmentId]), [["failed", "f1"]]);
  await sender.retry(ROOM_ID, run.pending()[0]);
  assert.deepEqual(run.pending().map((item) => [item.status, item.attachmentId]), [["failed", null]]);
  await sender.retry(ROOM_ID, run.pending()[0]);
  assert.deepEqual(steps, [
    "传 file:///cache/a.jpg",
    "发 image f1 null",
    "发 image f1 null",
    "传 file:///cache/a.jpg",
    "发 image f2 null",
    "放开 file:///cache/a.jpg f2",
  ]);
  assert.deepEqual(run.pending(), []);
  assert.deepEqual(run.seqs(), [1, 2, 3, 4]);
  run.done();
});

test("免打扰、置顶、退群：列表马上跟着变", () => {
  const run = setup();
  run.client.setQueryData(detailKey, { conversation: conversationOf() });
  run.cache.patchConversation(ROOM_ID, { pinned: true });
  assert.equal(run.conversation().pinned, true);
  assert.equal(run.client.getQueryData<ConversationDetail>(detailKey)?.conversation.pinned, true);
  run.cache.removeConversation(ROOM_ID);
  assert.deepEqual(run.client.getQueryData(listKey), []);
  run.done();
});

test("撤回的是置顶消息：本机马上从置顶里去掉，不等重取群信息", () => {
  const run = setup();
  const pins = () => run.client.getQueryData<ConversationDetail>(detailKey)!.pins.map((pin) => pin.message.seq);
  run.client.setQueryData(detailKey, detailOf({ pins: [pinOf(3), pinOf(2)] }));
  const before = run.client.getQueryData(detailKey);
  run.cache.handleEvent("messageRecalled", { conversationId: ROOM_ID, seq: 1, recalledAt: "2026-12-14T01:01:00Z", recalledBy: BEN });
  assert.equal(run.client.getQueryData(detailKey), before, "撤回的不是置顶消息：群信息原样不动");
  run.cache.handleEvent("messageRecalled", { conversationId: ROOM_ID, seq: 2, recalledAt: "2026-12-14T01:01:00Z", recalledBy: BEN });
  assert.deepEqual(pins(), [3]);
  // 自己撤回走的是接口，也一样。
  run.cache.markRecalled({ conversationId: ROOM_ID, seq: 3, recalledAt: "2026-12-14T01:02:00Z", recalledBy: null });
  assert.deepEqual(pins(), []);
  run.done();
});

test("正在看以前的一段时：撤回、已读也改到那一段；新消息只进连到最新的那份", () => {
  const run = setup({ lastSeq: 5 });
  const opened = () => run.client.getQueryData<RoomWindow>(historyKey)!;
  run.cache.handleEvent("messageRecalled", { conversationId: ROOM_ID, seq: 1, recalledAt: "2026-12-14T01:01:00Z", recalledBy: BEN });
  assert.equal(run.client.getQueryData(historyKey), undefined, "没在看以前的消息：不凭空多出一份");

  run.client.setQueryData<RoomWindow>(historyKey, { items: [messageOf(2), messageOf(3, { sender: ME, readCount: 0 })], hasOlder: true, hasNewer: true });
  run.cache.handleEvent("messageRecalled", { conversationId: ROOM_ID, seq: 2, recalledAt: "2026-12-14T01:01:00Z", recalledBy: BEN });
  run.cache.handleEvent("read", { conversationId: ROOM_ID, userGuid: BEN.userGuid, fromSeq: 0, toSeq: 3 });
  assert.deepEqual([opened().items[0].body, opened().items[1].readCount, opened().hasNewer], [null, 1, true]);
  assert.equal(run.items()[1].body, null, "连到最新的那份照常改");

  run.cache.handleEvent("message", messageOf(6));
  assert.deepEqual(opened().items.map((message) => message.seq), [2, 3]);
  assert.deepEqual(run.seqs(), [1, 2, 3, 4, 5, 6]);
  // 回到最新时聊天页把这一段清掉（setQueryData 成 null），之后的事件不会再把它写回来。
  run.client.setQueryData<RoomWindow | null>(historyKey, null);
  run.cache.handleEvent("read", { conversationId: ROOM_ID, userGuid: BEN.userGuid, fromSeq: 3, toSeq: 6 });
  assert.equal(run.client.getQueryData(historyKey), null);
  run.done();
});

test("离开聊天页：只留最新 50 条；同一个群还开着另一页时不动", () => {
  const run = setup({ lastSeq: 120 });
  // 只看有没有人开着，不真的去取。
  const close = new QueryObserver(run.client, { queryKey: roomKey, enabled: false }).subscribe(() => undefined);
  run.cache.trimMessages(ROOM_ID);
  assert.equal(run.seqs().length, 120);

  close();
  run.cache.trimMessages(ROOM_ID);
  assert.deepEqual([run.seqs()[0], run.seqs().length], [71, 50]);
  assert.equal(run.client.getQueryData<RoomMessages>(roomKey)?.hasOlder, true, "裁掉的还能再翻");
  // 裁完照常接新消息，仍然只留 50 条。
  run.cache.handleEvent("message", messageOf(121));
  assert.deepEqual([run.seqs()[0], run.seqs().at(-1)], [72, 121]);

  run.cache.trimMessages("22222222-2222-2222-2222-222222222222");
  assert.equal(run.client.getQueryData(chatKeys.messages(ME.userGuid, "22222222-2222-2222-2222-222222222222")), undefined, "没打开过的群不凭空多出一份");
  run.done();
});

test("撤回后，查找聊天记录里的结果要重取；没打开过的不动", () => {
  const run = setup({ lastSeq: 5 });
  const lookupKey = [...chatKeys.lookup(ME.userGuid, ROOM_ID), "results"];
  run.client.setQueryData(lookupKey, { pages: [] });
  assert.equal(run.client.getQueryState(lookupKey)?.isInvalidated, false);
  run.cache.handleEvent("messageRecalled", { conversationId: ROOM_ID, seq: 2, recalledAt: "2026-12-14T01:01:00Z", recalledBy: BEN });
  assert.equal(run.client.getQueryState(lookupKey)?.isInvalidated, true);
  // 删掉私聊记录：找到的消息一起清掉。
  run.cache.forgetMessages(ROOM_ID);
  assert.equal(run.client.getQueryData(lookupKey), undefined);
  run.done();
});
