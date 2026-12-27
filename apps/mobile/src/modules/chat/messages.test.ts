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
  appendNewer,
  applyOthersRead,
  applyRecall,
  combineRooms,
  keepLatestPage,
  openWindowFromLoaded,
  openWindowFromPage,
  prependOlder,
  syncRoomMessages,
  takeNewerFromLive,
  visiblePending,
  type FetchMessagePage,
  type RoomMessages,
  type RoomWindow,
} from "./messages";
import { BEN, ME, conversationOf, messageOf, pendingOf } from "./test-data";

const roomOf = (from: number, to: number, hasOlder = false): RoomMessages => ({
  items: Array.from({ length: to - from + 1 }, (_, index) => messageOf(from + index)),
  hasOlder,
});
const seqs = (room: RoomMessages | null) => room?.items.map((message) => message.seq);
const lastOf = (room: RoomMessages | null) => room?.items[room.items.length - 1]?.seq;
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
  // 往前翻过、不止一页的：一页页补齐，正在看的位置不丢。
  const server = serverOf(180);
  const synced = await syncRoomMessages(server.fetchPage, roomOf(10, 80, true));
  assert.deepEqual([synced.items[0].seq, lastOf(synced), synced.hasOlder], [10, 180, true]);
  assert.deepEqual(server.calls.map((call) => call.afterSeq), [9, 109]);

  // 只有一页、又缺得多的：最多两次来回就看到最新的。
  const behind = serverOf(460);
  const jumped = await syncRoomMessages(behind.fetchPage, roomOf(1, 50));
  assert.deepEqual([jumped.items[0].seq, lastOf(jumped), jumped.hasOlder], [411, 460, true]);
  assert.deepEqual(behind.calls.map((call) => call.afterSeq), [0, undefined]);

  const far = serverOf(2000);
  const latest = await syncRoomMessages(far.fetchPage, roomOf(1, 5));
  assert.equal(latest.items[0].seq, 1951);
  assert.equal(latest.hasOlder, true);

  const first = serverOf(60);
  assert.equal((await syncRoomMessages(first.fetchPage, undefined)).items.length, 50);
});

test("在另一台手机上删了私聊记录：核对时发现前面的看不到了，本机的也丢掉", async () => {
  /** 前 visibleAfter 条已经看不到。 */
  const trimmed = (total: number, visibleAfter: number): FetchMessagePage => {
    const server = serverOf(total);
    return (query) => server.fetchPage(query.afterSeq === undefined ? query : { ...query, afterSeq: Math.max(query.afterSeq, visibleAfter) });
  };
  const shown = roomOf(1, 50, true);
  const synced = await syncRoomMessages(trimmed(51, 50), shown);
  const merged = combineRooms(shown, synced);
  assert.deepEqual([seqs(merged), merged.hasOlder], [[51], false]);
  assert.equal("visibleFrom" in merged, false);

  // 一条都不剩；请求期间刚到的那条要留下。
  const empty = await syncRoomMessages(trimmed(50, 50), shown);
  assert.deepEqual(seqs(combineRooms(shown, empty)), []);
  assert.deepEqual(seqs(combineRooms(roomOf(1, 51), empty)), [51]);
});

test("断线轮询：翻出来再多也只核对最近一页，前面的留着，不出现断开", async () => {
  const server = serverOf(603);
  const shown = roomOf(1, 600);
  const recent = await syncRoomMessages(server.fetchPage, shown, true);
  assert.deepEqual(server.calls.map((call) => call.afterSeq), [550], "一次请求，从最近 50 条的第一条取起");
  assert.deepEqual([recent.items[0].seq, lastOf(recent), recent.hasOlder], [551, 603, true]);
  const merged = combineRooms(shown, recent);
  assert.deepEqual([merged.items.length, lastOf(merged), merged.hasOlder], [603, 603, false], "已经翻到最前的，仍然是最前");

  const few = serverOf(12);
  assert.equal((await syncRoomMessages(few.fetchPage, roomOf(1, 10), true)).hasOlder, false, "不满一页时和完整核对一样");
  assert.deepEqual(few.calls.map((call) => call.afterSeq), [0]);
});

test("只留最新一页：裁掉的还能再翻，不满一页的原样不动", () => {
  const kept = keepLatestPage(roomOf(1, 120));
  assert.deepEqual([kept.items[0].seq, lastOf(kept), kept.items.length, kept.hasOlder], [71, 120, 50, true]);
  const short = roomOf(1, 50);
  assert.equal(keepLatestPage(short), short);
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

test("跳到以前的消息：已经加载的一段里有，就截到那条为止，不用再取", () => {
  const opened = openWindowFromLoaded(roomOf(10, 20, true), 15);
  // 倒序列表第一行在最下面：截到目标为止，目标就是最下面那一行。
  assert.deepEqual(seqs(opened), [10, 11, 12, 13, 14, 15]);
  assert.deepEqual([opened?.hasOlder, opened?.hasNewer], [true, true]);
  assert.equal(openWindowFromLoaded(roomOf(10, 20, true), 9), null, "比已加载的还早");
  assert.equal(openWindowFromLoaded(roomOf(10, 20), 21), null);
  assert.equal(openWindowFromLoaded(undefined, 5), null);
  assert.equal(openWindowFromLoaded({ items: [], hasOlder: false }, 5), null);
});

test("跳到以前的消息：没加载过的另取一页；取回来最后一条不是它，就是看不到了", async () => {
  const server = serverOf(130);
  const page = await server.fetchPage({ beforeSeq: 31, limit: 20 });
  const opened = openWindowFromPage(page, 30);
  assert.deepEqual([opened?.items[0].seq, lastOf(opened), opened?.hasOlder, opened?.hasNewer], [11, 30, true, true]);
  assert.equal(openWindowFromPage(page, 31), null, "消息已经不在了，或者是进群之前的");
  assert.equal(openWindowFromPage({ items: [], hasMore: false }, 31), null);
  assert.equal(openWindowFromPage(await server.fetchPage({ beforeSeq: 6, limit: 20 }), 5)?.hasOlder, false, "前面没有了");
});

test("窗口往后接：连到最新的那份里有就直接拿，隔着没加载的才去取；接到头就没有更新的了", async () => {
  const server = serverOf(130);
  const live = roomOf(81, 130, true);
  let opened: RoomWindow = openWindowFromPage(await server.fetchPage({ beforeSeq: 31, limit: 20 }), 30)!;

  assert.equal(takeNewerFromLive(live, 30, 50), null, "中间还隔着 31 到 80");
  opened = appendNewer(opened, await server.fetchPage({ afterSeq: 30, limit: 50 }));
  assert.deepEqual([opened.items[0].seq, lastOf(opened), opened.hasNewer], [11, 80, true]);

  // 正好接得上：一页一页从本机拿。
  const first = takeNewerFromLive(live, 80, 20)!;
  assert.deepEqual([first.items[0].seq, first.items.length, first.hasMore], [81, 20, true]);
  opened = appendNewer(opened, takeNewerFromLive(live, 80, 50)!);
  assert.deepEqual([lastOf(opened), opened.hasNewer, opened.items.length], [130, false, 120]);
  // 已经到最新：什么都没有，聊天页据此换回连到最新的那份。
  assert.deepEqual(takeNewerFromLive(live, 130, 50), { items: [], hasMore: false });
  // 窗口和连到最新的那份有重叠：只拿后面的，不重复。
  assert.deepEqual(takeNewerFromLive(live, 100, 50)?.items.map((message) => message.seq)[0], 101);
  assert.equal(appendNewer(opened, { items: roomOf(125, 130).items, hasMore: false }).items.length, 120);
  assert.equal(takeNewerFromLive(undefined, 5, 50), null);
  assert.equal(takeNewerFromLive({ items: [], hasOlder: false }, 5, 50), null);
});

test("窗口里往上翻、撤回、已读：照常改，「后面还有」不丢", () => {
  const opened: RoomWindow = { items: [messageOf(2), messageOf(3, { sender: ME, readCount: 0 })], hasOlder: true, hasNewer: true };
  const older = prependOlder(opened, { items: [messageOf(1)], hasMore: false });
  assert.deepEqual([seqs(older), older.hasOlder, older.hasNewer], [[1, 2, 3], false, true]);
  const recalled = applyRecall(opened, RECALL);
  assert.deepEqual([recalled.items[0].body, recalled.hasNewer], [null, true]);
  const read = applyOthersRead(opened, { conversationId: "c", userGuid: BEN.userGuid, fromSeq: 0, toSeq: 3 });
  assert.deepEqual([read.items[1].readCount, read.hasNewer], [1, true]);
});
