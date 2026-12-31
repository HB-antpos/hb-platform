// 私聊：列表和聊天页上写什么、选人页怎么分段、点头像能不能发消息、为什么发不了、旧版服务端不带这些字段时怎么办。
import assert from "node:assert/strict";
import test from "node:test";
import { createInstance } from "i18next";
import en from "@/locales/en/screens/chat.json";
import zh from "@/locales/zh/screens/chat.json";
import { createChatApi } from "./api";
import { filterConversations } from "./conversations";
import {
  buildPeopleRows,
  canFindAnyone,
  describeDirectBlock,
  describeStores,
  filtersByStore,
  messageNoteKey,
  messageStateOf,
  reachKeyOf,
  storesOfPeople,
} from "./direct";
import { describeLastMessage, titleOf } from "./display";
import type { ChatRequest } from "./http";
import { listMessageActions } from "./mute";
import { normalizeConversationDetail, normalizeConversationList, normalizeDirectPeople, normalizeMe } from "./normalize";
import { BEN, conversationOf, detailOf, directOf, ME, memberOf, messageOf, peerOf, ROOM_ID } from "./test-data";
import type { DirectBlock, DirectPerson } from "./types";

function translateOf(lng: "zh" | "en") {
  const i18n = createInstance();
  void i18n.init({ lng, resources: { zh: { chat: zh }, en: { chat: en } }, ns: ["chat"], defaultNS: "chat", interpolation: { escapeValue: false } });
  return (key: string, options?: Record<string, unknown>) => i18n.t(key, options) as string;
}
const t = translateOf("zh");
const tEn = translateOf("en");

const KOTARA = { storeCode: "1028", storeName: "Kotara" };
const GLENDALE = { storeCode: "1020", storeName: "Glendale" };
const WARNERS = { storeCode: "1019", storeName: "Warners Bay" };
const personOf = (userGuid: string, displayName: string, change: Partial<DirectPerson> = {}): DirectPerson => ({
  ...peerOf({ userGuid, displayName }),
  canMessage: true,
  ...change,
});
/** 把选人页的行写成一列文字，好比对。 */
const linesOf = (rows: ReturnType<typeof buildPeopleRows>) =>
  rows.map((row) =>
    row.type === "section" ? `# ${row.title}${row.count === null ? "" : ` ${row.count}`}` : [row.person.displayName, row.note].filter(Boolean).join(" | "),
  );
const STAFF = { isAdmin: false, canManageMembers: false, storeCodes: ["1028"] };
const MANAGER = { isAdmin: false, canManageMembers: true, storeCodes: ["1028"] };
const HEAD_OFFICE = { isAdmin: true, canManageMembers: true, storeCodes: [] };
const ALL = { storeCode: null, keyword: "" };

test("名字旁边的分店：一家写店名，好几家写第一家和总数，总部写总部", () => {
  assert.equal(describeStores(t, peerOf()), "Kotara");
  assert.equal(describeStores(t, peerOf({ stores: [KOTARA, GLENDALE, WARNERS] })), "Kotara 等 3 家店");
  assert.equal(describeStores(tEn, peerOf({ stores: [KOTARA, GLENDALE, WARNERS] })), "Kotara · 3 stores");
  assert.equal(describeStores(t, peerOf({ isAdmin: true, stores: [KOTARA, GLENDALE] })), "总部");
  assert.equal(describeStores(t, peerOf({ stores: [] })), "");
});

test("列表：标题是对方姓名；对方说的不带名字，自己说的写「你」；撤回照旧", () => {
  const line = (change: Parameters<typeof messageOf>[1]) => describeLastMessage(t, messageOf(1, change), ME.userGuid, true);
  assert.equal(titleOf(t, directOf()), "Ben");
  assert.equal(titleOf(t, directOf({ name: "" })), zh.unknownPerson);
  assert.equal(line({ body: "今晚能帮我顶到 8 点吗？" }), "今晚能帮我顶到 8 点吗？");
  assert.equal(line({ sender: ME, body: "好的" }), "你：好的");
  assert.equal(line({ kind: "image", body: null }), "[图片]");
  assert.equal(line({ body: null, recalledAt: "2026-12-14T01:01:00Z", recalledBy: BEN }), "Ben 撤回了一条消息");
  // 群里照旧带名字。
  assert.equal(describeLastMessage(t, messageOf(1, { body: "早" }), ME.userGuid), "Ben：早");
});

test("「私聊」筛选只留私聊", () => {
  const direct = directOf({ id: "d" });
  assert.deepEqual(filterConversations([conversationOf(), direct], "direct"), [direct]);
  assert.equal(filterConversations([conversationOf(), direct], "all").length, 2);
});

test("店员选人：先是同店的，再是同群的，没开通的排最后并写明原因", () => {
  const people = [
    personOf("1", "Mia", { isManager: true }),
    personOf("2", "Noah"),
    personOf("3", "Oscar", { stores: [GLENDALE] }),
    personOf("4", "Ella", { canMessage: false }),
    personOf("5", "Zoe", { stores: [WARNERS, KOTARA] }),
  ];
  assert.deepEqual(linesOf(buildPeopleRows(t, people, STAFF, ALL)), [
    "# Kotara 3", "Mia", "Noah", "Zoe", "# 同在一个群 1", "Oscar | Glendale", "# 不能发消息", "Ella | 没开通群聊",
  ]);
  assert.deepEqual(linesOf(buildPeopleRows(t, people, STAFF, { storeCode: null, keyword: " OSC" })), ["# 同在一个群 1", "Oscar | Glendale"]);
  assert.deepEqual(buildPeopleRows(t, people, STAFF, { storeCode: null, keyword: "没有这个人" }), []);
});

test("店员自己挂两家店：每个人只在第一家共同的店里出现一次", () => {
  const people = [personOf("1", "Mia", { stores: [GLENDALE, KOTARA] }), personOf("2", "Noah", { stores: [GLENDALE] })];
  const rows = buildPeopleRows(t, people, { ...STAFF, storeCodes: ["1028", "1020"] }, ALL);
  assert.deepEqual(linesOf(rows), ["# Kotara 1", "Mia", "# Glendale 1", "Noah"]);
  assert.equal(new Set(rows.map((row) => row.key)).size, rows.length, "每一行的编号不能重复");
});

test("总部和店长选人：一份名单，能按分店筛；总部右边写分店，店长不写", () => {
  const people = [
    personOf("1", "Emma", { stores: [GLENDALE] }),
    personOf("2", "Emma"),
    personOf("3", "Emma", { isManager: true, stores: [WARNERS, KOTARA] }),
    personOf("4", "Grace", { isAdmin: true, stores: [] }),
    personOf("5", "Emma", { canMessage: false }),
  ];
  assert.deepEqual([HEAD_OFFICE, MANAGER, STAFF].map(canFindAnyone), [true, false, false]);
  assert.deepEqual([HEAD_OFFICE, MANAGER, STAFF].map(filtersByStore), [true, true, false]);
  assert.deepEqual(linesOf(buildPeopleRows(t, people, HEAD_OFFICE, { storeCode: null, keyword: "emma" })), [
    "Emma | Glendale", "Emma | Kotara", "Emma | Warners Bay 等 2 家店", "# 不能发消息", "Emma | Kotara · 没开通群聊",
  ]);
  assert.deepEqual(linesOf(buildPeopleRows(t, people, HEAD_OFFICE, { storeCode: "1020", keyword: "" })), ["Emma | Glendale"]);
  assert.deepEqual(linesOf(buildPeopleRows(t, people, MANAGER, ALL)), ["Emma", "Emma", "Emma", "Grace", "# 不能发消息", "Emma | 没开通群聊"]);
  assert.deepEqual(linesOf(buildPeopleRows(t, people, MANAGER, { storeCode: "1020", keyword: "" })), ["Emma"]);
  assert.deepEqual(storesOfPeople(people).map((store) => store.storeName), ["Glendale", "Kotara", "Warners Bay"]);
});

test("点头像能不能发消息：聊过的随时能进；名单没回来先让点；没开通、找不了的写明原因", () => {
  const people = [personOf("1", "Mia"), personOf("2", "Ella", { canMessage: false })];
  assert.equal(messageStateOf("1", people, []), "ok");
  assert.equal(messageStateOf("2", people, []), "noAccess");
  assert.equal(messageStateOf("9", people, []), "outOfReach");
  assert.equal(messageStateOf("9", undefined, undefined), "ok");
  // 对方调走以后不在名单里了，但以前聊过；编号大小写不同也是同一个人。
  assert.equal(messageStateOf(BEN.userGuid.toUpperCase(), people, [directOf()]), "ok");
  const note = (state: Parameters<typeof messageNoteKey>[0], me: typeof STAFF) => {
    const key = messageNoteKey(state, me);
    return key && t(key);
  };
  assert.equal(note("ok", STAFF), null);
  assert.equal(note("noAccess", MANAGER), "没开通群聊");
  // 店长和店员找不了的原因不一样，不能叫店长去「请店长帮忙」。
  assert.equal(note("outOfReach", STAFF), "只能找同店或同群的人。找别的店，请总部帮忙。");
  assert.equal(note("outOfReach", MANAGER), "只能找自己管理的分店或同群的人。找别的店，请总部帮忙。");
  assert.notEqual(tEn(reachKeyOf(MANAGER)), reachKeyOf(MANAGER));
});

test("发不了的原因：每一种都有自己的话；不认识的新原因也说明发不了", () => {
  const blocked = (block: DirectBlock | null, canSend = false) =>
    describeDirectBlock(t, detailOf({ conversation: directOf(), permissions: { ...detailOf().permissions, canSend }, direct: { block, receiving: true, canRefuse: true } }));
  assert.equal(blocked(null, true), null);
  assert.equal(blocked("peerDisabled"), "对方的账号已停用，不能再发消息");
  assert.equal(blocked("peerNoAccess"), "对方没有开通群聊，收不到消息");
  assert.equal(blocked("refusedByMe"), "你没有接收对方的消息");
  assert.equal(blocked("refusedByPeer"), "对方现在不接收消息");
  assert.equal(blocked(null), zh.errors.sendNotAllowed);
});

test("长按消息：私聊里没有 @、置顶、禁言；群里照旧有 @", () => {
  const now = new Date(messageOf(1).createdAt);
  const inRoom = (conversation = directOf()) => detailOf({ conversation, members: [memberOf(ME), memberOf(BEN)] });
  assert.deepEqual(listMessageActions(messageOf(1), inRoom(), ME.userGuid, now), ["reply", "copy"]);
  assert.deepEqual(listMessageActions(messageOf(1, { sender: ME }), inRoom(), ME.userGuid, now), ["reply", "copy", "recall"]);
  assert.ok(listMessageActions(messageOf(1), inRoom(conversationOf()), ME.userGuid, now).includes("mention"));
});

const RAW_PEER = { userGuid: BEN.userGuid, displayName: "Ben", isAdmin: false, isManager: true, stores: [KOTARA, { storeCode: "" }, { storeCode: "1020" }] };

test("整理服务端数据：对方、发不了的原因、能找的人", () => {
  const detail = normalizeConversationDetail({
    conversation: { id: ROOM_ID, kind: "direct", name: "Ben", peer: RAW_PEER },
    permissions: { canSend: false },
    direct: { block: "refusedByMe", receiving: false, canRefuse: true },
  });
  assert.equal(detail.conversation.kind, "direct");
  assert.deepEqual(detail.conversation.peer, {
    userGuid: BEN.userGuid, displayName: "Ben", isAdmin: false, isManager: true, stores: [KOTARA, { storeCode: "1020", storeName: "1020" }],
  });
  assert.deepEqual(detail.direct, { block: "refusedByMe", receiving: false, canRefuse: true });
  assert.equal(normalizeConversationDetail({ conversation: conversationOf(), direct: { block: "以后新加的" } }).direct?.block, null);
  const people = normalizeDirectPeople([{ ...RAW_PEER, canMessage: true }, { ...RAW_PEER, userGuid: "c" }, { displayName: "没有编号" }]);
  assert.deepEqual(people.map((person) => person.canMessage), [true, false]);
});

test("旧版服务端不带私聊的字段：当作没有这个功能，群照常", () => {
  const me = normalizeMe({ userGuid: ME.userGuid, displayName: "Amy" });
  assert.equal(me.canDirect, false);
  assert.deepEqual(me.storeCodes, []);
  const { peer: _peer, ...old } = conversationOf();
  const detail = normalizeConversationDetail({ conversation: old });
  assert.equal(detail.conversation.peer, null);
  assert.equal(detail.direct, null);
  assert.equal(normalizeConversationList([old])[0].peer, null);
});

test("四个私聊接口的写法", async () => {
  const sent: Pick<ChatRequest, "method" | "path" | "data">[] = [];
  const api = createChatApi(async ({ method, path, data }) => {
    sent.push({ method, path, ...(data === undefined ? {} : { data }) });
    return path === "/direct/people" ? [] : { conversation: { ...directOf(), peer: RAW_PEER } };
  });
  await api.directPeople();
  assert.equal((await api.openDirect(BEN.userGuid)).conversation.id, ROOM_ID);
  await api.setReceiving(ROOM_ID, false);
  await api.deleteMyMessages(ROOM_ID);
  assert.deepEqual(sent, [
    { method: "get", path: "/direct/people" },
    { method: "post", path: "/direct", data: { userGuid: BEN.userGuid } },
    { method: "put", path: `/conversations/${ROOM_ID}/receiving`, data: { receiving: false } },
    { method: "delete", path: `/conversations/${ROOM_ID}/my-messages` },
  ]);
});
