// 消息列表和群列表的计算：补缺、合并、撤回、已读、未读数。
import assert from "node:assert/strict";
import test from "node:test";
import {
  applyMyRead,
  applyNewMessage,
  applyRecallToList,
  filterConversations,
  mentionedCount,
  mergeConversations,
  sortConversations,
  totalUnread,
  unreadCountOf,
} from "./conversations";
import {
  appendMessage,
  applyOthersRead,
  applyRecall,
  combineRooms,
  prependOlder,
  syncRoomMessages,
  visiblePending,
  type FetchMessagePage,
  type RoomMessages,
} from "./messages";
import { BEN, ME, conversationOf, messageOf, pendingOf } from "./test-data";

const roomOf = (from: number, to: number, hasOlder = false): RoomMessages => ({
  items: Array.from({ length: to - from + 1 }, (_, index) => messageOf(from + index)),
  hasOlder,
});
const seqs = (room: RoomMessages | null) => room?.items.map((message) => message.seq);
const RECALL = { seq: 2, recalledAt: "2026-12-14T01:01:00Z", recalledBy: BEN };

/** 假的服务端：一共 total 条，按接口规则分页。 */
function serverOf(total: number) {
  const calls: Parameters<FetchMessagePage>[0][] = [];
  const all = roomOf(1, total).items;
  const fetchPage: FetchMessagePage = async (query) => {
    calls.push(query);
    if (query.afterSeq !== undefined) {
      const rest = all.filter((message) => message.seq > query.afterSeq!);
      return { items: rest.slice(0, query.limit), hasMore: rest.length > query.limit };
    }
    const before = all.filter((message) => message.seq < (query.beforeSeq ?? Infinity));
    return { items: before.slice(-query.limit), hasMore: before.length > query.limit };
  };
  return { calls, fetchPage };
}

test("新消息：接得上就加，重复的不加两遍，缺了中间的要重新同步", () => {
  assert.deepEqual(seqs(appendMessage(roomOf(1, 3), messageOf(4))), [1, 2, 3, 4]);
  assert.deepEqual(seqs(appendMessage(roomOf(1, 3), messageOf(3))), [1, 2, 3]);
  assert.equal(appendMessage(roomOf(1, 3), messageOf(5)), null);
  assert.deepEqual(seqs(appendMessage(roomOf(10, 12), messageOf(4))), [10, 11, 12], "还没翻到的旧消息不硬插进来");
  assert.deepEqual(seqs(appendMessage({ items: [], hasOlder: false }, messageOf(1))), [1], "空群的第一条");
});

test("同一条消息的两份：撤回不会变回来，已读人数不会变少", () => {
  const recalled = applyRecall(roomOf(1, 3), RECALL);
  assert.equal(appendMessage(recalled, messageOf(2))?.items[1].recalledAt, RECALL.recalledAt);
  const counted: RoomMessages = { items: [messageOf(1, { readCount: 4 })], hasOlder: false };
  assert.equal(appendMessage(counted, messageOf(1, { readCount: 0 }))?.items[0].readCount, 4);
});

test("重新同步：从已显示的第一条重取到最新，太旧时只取最新一页", async () => {
  const server = serverOf(130);
  const synced = await syncRoomMessages(server.fetchPage, roomOf(10, 20, true));
  assert.equal(synced.items[0].seq, 10);
  assert.equal(synced.items[synced.items.length - 1].seq, 130);
  assert.equal(synced.hasOlder, true);
  assert.deepEqual(server.calls.map((call) => call.afterSeq), [9, 109]);

  const far = serverOf(2000);
  const latest = await syncRoomMessages(far.fetchPage, roomOf(1, 5));
  assert.equal(latest.items[0].seq, 1951);
  assert.equal(latest.hasOlder, true);

  const first = serverOf(60);
  assert.equal((await syncRoomMessages(first.fetchPage, undefined)).items.length, 50);
});

test("同步期间又有变化：两边合起来；接不上时以刚取到的为准", () => {
  assert.deepEqual(seqs(combineRooms(roomOf(1, 6), roomOf(3, 5))), [1, 2, 3, 4, 5, 6]);
  assert.equal(combineRooms(roomOf(1, 6, false), roomOf(3, 5, true)).hasOlder, false, "往前翻过的，以翻到最前的那份为准");
  assert.deepEqual(seqs(combineRooms(roomOf(1, 5), roomOf(50, 52))), [50, 51, 52]);
  assert.deepEqual(seqs(prependOlder(roomOf(5, 6, true), { items: roomOf(3, 4).items, hasMore: false })), [3, 4, 5, 6]);
});

test("撤回：原消息清空，引用它的也看不到原文", () => {
  const reply = { seq: 2, kind: "text" as const, sender: BEN, text: "第 2 条", recalled: false };
  const room = applyRecall({ items: [messageOf(2), messageOf(3, { replyTo: reply })], hasOlder: false }, RECALL);
  assert.equal(room.items[0].body, null);
  assert.equal(room.items[0].recalledBy, BEN);
  assert.deepEqual(room.items[1].replyTo, { ...reply, text: null, recalled: true });
});

test("别人已读：只加到自己发的、落在这一段里的消息", () => {
  const items = [messageOf(1, { readCount: 1 }), messageOf(2, { readCount: 0 }), messageOf(3), messageOf(4, { readCount: 0 })];
  const room = applyOthersRead({ items, hasOlder: false }, { conversationId: "", userGuid: "", fromSeq: 1, toSeq: 3 });
  assert.deepEqual(room.items.map((message) => message.readCount), [1, 1, null, 0]);
});

test("别人已读：同一事件收到两遍只算一次，换个人或读到更后面照常加", () => {
  const counts = (room: RoomMessages) => room.items.map((message) => message.readCount);
  const start: RoomMessages = { items: [messageOf(1, { readCount: 0 }), messageOf(2, { readCount: 0 })], hasOlder: true };
  const mia = { conversationId: "", userGuid: "AA", fromSeq: 0, toSeq: 1 };
  const once = applyOthersRead(start, mia);
  assert.deepEqual(counts(applyOthersRead(once, { ...mia, userGuid: "aa" })), [1, 0]);
  assert.deepEqual(counts(applyOthersRead(once, { ...mia, userGuid: "bb" })), [2, 0]);
  assert.deepEqual(counts(applyOthersRead(once, { ...mia, toSeq: 2 })), [1, 1]);
  // 重新同步、往前翻页以后也要记得。
  const synced = combineRooms(once, { items: once.items, hasOlder: true });
  const older = prependOlder(synced, { items: [], hasMore: false });
  assert.deepEqual(counts(applyOthersRead(older, mia)), [1, 0]);
});

test("实时事件比发送接口先到时，不同时显示两条", () => {
  const pending = [pendingOf("c1"), pendingOf("c2")];
  assert.deepEqual(visiblePending(pending, [messageOf(1, { clientMessageId: "c1" })]).map((item) => item.clientMessageId), ["c2"]);
});

test("群列表：新消息改最后一条和未读，自己发的不算未读", () => {
  const list = [conversationOf()];
  const other = applyNewMessage(list, messageOf(6), ME.userGuid)![0];
  assert.equal(unreadCountOf(other), 1);
  assert.equal(other.lastMessage?.seq, 6);
  const mine = applyNewMessage([other], messageOf(7, { sender: { ...ME, userGuid: ME.userGuid.toLowerCase() } }), ME.userGuid)![0];
  assert.equal(unreadCountOf(mine), 0, "发消息等于读过前面的；编号不分大小写");
  assert.equal(applyNewMessage(list, messageOf(5), ME.userGuid)![0].lastSeq, 5, "旧消息不改列表");
  assert.equal(applyNewMessage([], messageOf(6), ME.userGuid), null, "不认识的群要重新取列表");
});

test("群列表：改群名的人自己没有未读，别人有", () => {
  const renamed = messageOf(6, { kind: "system", sender: null, payload: { event: "renamed", actor: ME } });
  assert.equal(unreadCountOf(applyNewMessage([conversationOf()], renamed, ME.userGuid)![0]), 0);
  assert.equal(unreadCountOf(applyNewMessage([conversationOf()], renamed, BEN.userGuid)![0]), 1);
  assert.equal(unreadCountOf(applyNewMessage([conversationOf({ lastReadSeq: 3 })], renamed, ME.userGuid)![0]), 3, "前面还有没读的，不能跳过");
});

test("群列表：打卡卡片换掉最后一条，但不算未读；读完归零，没读完先按多的算", () => {
  const punch = (seq: number) => messageOf(seq, { kind: "punch", sender: null, body: null });
  const one = applyNewMessage([conversationOf()], punch(6), ME.userGuid)!;
  assert.deepEqual([one[0].lastSeq, one[0].lastMessage?.seq, unreadCountOf(one[0])], [6, 6, 0]);
  const renamed = messageOf(7, { kind: "system", sender: null, payload: { event: "renamed", actor: ME } });
  assert.equal(unreadCountOf(applyNewMessage(one, renamed, ME.userGuid)![0]), 0, "前面只有打卡卡片没看，自己改群名仍不算未读");

  const mixed = applyNewMessage(applyNewMessage(one, messageOf(7), ME.userGuid)!, punch(8), ME.userGuid)!;
  assert.equal(unreadCountOf(mixed[0]), 1);
  assert.equal(unreadCountOf(applyMyRead(mixed, mixed[0].id, 6)[0]), 1);
  assert.equal(unreadCountOf(applyMyRead(mixed, mixed[0].id, 8)[0]), 0);
  assert.equal(unreadCountOf(mergeConversations(mixed, [conversationOf({ lastSeq: 8, unreadCount: 1 })])[0]), 1);
  assert.equal(
    unreadCountOf(mergeConversations(applyMyRead(mixed, mixed[0].id, 8), [conversationOf({ lastSeq: 8, unreadCount: 1 })])[0]), 0,
    "取列表期间读完了，不被旧结果变回未读");
});

test("@我：留着第一条，读过去才消失", () => {
  const first = applyNewMessage([conversationOf()], messageOf(6, { mentions: [ME] }), ME.userGuid)!;
  const second = applyNewMessage(first, messageOf(7, { mentions: [ME] }), ME.userGuid)!;
  assert.equal(second[0].firstUnreadMentionSeq, 6);
  assert.equal(mentionedCount(second), 1);
  assert.equal(applyMyRead(second, conversationOf().id, 5)[0].firstUnreadMentionSeq, 6);
  assert.equal(applyMyRead(second, conversationOf().id, 7)[0].firstUnreadMentionSeq, null);
});

test("已读位置只往前走", () => {
  const list = [conversationOf({ lastSeq: 8, lastReadSeq: 6 })];
  assert.equal(applyMyRead(list, list[0].id, 3)[0].lastReadSeq, 6);
  assert.equal(applyMyRead(list, list[0].id, 99)[0].lastReadSeq, 8);
});

test("未读数：不算免打扰的群，也不算自己不在的群", () => {
  const list = [
    conversationOf({ id: "a", lastSeq: 9 }),
    conversationOf({ id: "b", lastSeq: 7, notifyMuted: true }),
    conversationOf({ id: "c", lastSeq: 50, lastReadSeq: 0, isMember: false }),
  ];
  assert.equal(totalUnread(list), 4);
  assert.deepEqual(filterConversations(list, "unread").map((item) => item.id), ["a", "b"]);
  assert.equal(filterConversations(list, "all").length, 3);
});

test("排序：置顶在前，其余按最后活动时间", () => {
  const list = [
    conversationOf({ id: "old", lastActivityAt: "2026-12-01T00:00:00Z" }),
    conversationOf({ id: "pinned", lastActivityAt: "2026-11-01T00:00:00Z", pinned: true }),
    conversationOf({ id: "new", lastActivityAt: "2026-12-14T00:00:00Z" }),
  ];
  assert.deepEqual(sortConversations(list).map((item) => item.id), ["pinned", "new", "old"]);
});

test("撤回最后一条时列表跟着变", () => {
  const list = [conversationOf({ lastMessage: messageOf(5) })];
  const event = { ...RECALL, conversationId: list[0].id };
  assert.equal(applyRecallToList(list, { ...event, seq: 5 })[0].lastMessage?.body, null);
  assert.equal(applyRecallToList(list, { ...event, seq: 4 })[0].lastMessage?.body, "第 5 条");
});

test("取列表期间来了新消息：不被旧结果盖掉；已经不在的群去掉", () => {
  const latest = [conversationOf({ lastSeq: 8, lastReadSeq: 8, lastMessage: messageOf(8) }), conversationOf({ id: "left" })];
  const fetched = [conversationOf({ lastSeq: 7, lastReadSeq: 6, name: "新名字", firstUnreadMentionSeq: 7 }), conversationOf({ id: "joined" })];
  const merged = mergeConversations(latest, fetched);
  assert.deepEqual(merged.map((item) => item.id), [conversationOf().id, "joined"]);
  assert.deepEqual([merged[0].lastSeq, merged[0].lastReadSeq, merged[0].name, merged[0].lastMessage?.seq], [8, 8, "新名字", 8]);
  const readDuringFetch = mergeConversations([conversationOf({ lastSeq: 7, lastReadSeq: 7 })], fetched);
  assert.equal(readDuringFetch[0].firstUnreadMentionSeq, null, "已经读过的 @我 不再冒出来");
});
