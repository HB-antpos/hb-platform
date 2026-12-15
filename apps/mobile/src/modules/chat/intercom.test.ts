// 对讲：数据整理、状态条显示什么、原生层和服务端怎么对、文案齐不齐、和群聊服务的约定。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { QueryClient } from "@tanstack/react-query";
import { createInstance } from "i18next";
import en from "@/locales/en/screens/chat.json";
import zh from "@/locales/zh/screens/chat.json";
import { createChatApi } from "./api";
import type { ChatRequest } from "./http";
import {
  INTERCOM_MAX_TALK_MS,
  applyIntercomPresence,
  closeReasonKey,
  closedIntercomState,
  describeIntercomBar,
  describeTalkPhase,
  formatTalkClock,
  intercomBarOnlineCount,
  intercomErrorKey,
  intercomOnlineCountOf,
  isIntercomOpenHere,
  normalizeIntercomChanged,
  normalizeIntercomMembers,
  normalizeIntercomOpened,
  normalizeIntercomPresence,
  normalizeIntercomState,
  normalizeIntercomTalk,
  normalizeIntercomTalkEnded,
  planNativeSync,
  remainingTalkSeconds,
  talkRejectKey,
  targetAfterTalk,
  toLiveTalk,
  type IntercomState,
} from "./intercom";
import { refreshIntercomAfterPunch } from "./intercom-refresh";
import { chatKeys } from "./routes";
import { BEN, conversationOf, ME, ROOM_ID } from "./test-data";

const moduleDir = dirname(fileURLToPath(import.meta.url));
const mobileRoot = resolve(moduleDir, "../../..");
const read = (path: string) => readFileSync(path, "utf8");
const server = (name: string) => read(join(mobileRoot, "../../services/backend/BlazorApp.Chat", name));

const SESSION = "22222222-2222-2222-2222-222222222222";
const TALK = "33333333-3333-3333-3333-333333333333";
const PHONE = "phone-a";
const rawTalk = { talkId: TALK, conversationId: ROOM_ID, speaker: BEN, startedAt: "2026-12-15T01:00:00Z", endsAt: "2026-12-15T01:00:30Z" };
const rawOpen = {
  available: true,
  reason: null,
  storeCode: "1042",
  storeName: "Kotara",
  conversationId: ROOM_ID,
  isOpen: true,
  sessionId: SESSION,
  deviceId: PHONE,
  shouldPrompt: false,
  onlineCount: 4,
  talk: null,
};
const stateOf = (
  change: Omit<Partial<typeof rawOpen>, "talk"> & { talk?: unknown; manual?: unknown; otherGroups?: unknown } = {},
): IntercomState => normalizeIntercomState({ ...rawOpen, ...change });
const storeGroup = conversationOf({ kind: "store" });

function translateOf(lng: "zh" | "en") {
  const i18n = createInstance();
  void i18n.init({ lng, resources: { zh: { chat: zh }, en: { chat: en } }, ns: ["chat"], defaultNS: "chat", interpolation: { escapeValue: false } });
  return (key: string, options?: Record<string, unknown>) => i18n.t(key, options) as string;
}

test("状态：开着、没开、不可用", () => {
  assert.deepEqual(stateOf(), {
    available: true,
    reason: null,
    storeName: "Kotara",
    conversationId: ROOM_ID,
    isOpen: true,
    sessionId: SESSION,
    deviceId: PHONE,
    shouldPrompt: false,
    onlineCount: 4,
    talk: null,
    manual: false,
    otherGroups: [],
  });
  const closed = stateOf({ isOpen: false, sessionId: null as unknown as string, deviceId: null as unknown as string, shouldPrompt: true });
  assert.equal(closed.isOpen, false);
  assert.equal(closed.shouldPrompt, true);
  // 说开着却没有会话编号：当作没开，不然原生层拿不到这一次。
  assert.equal(stateOf({ sessionId: "" }).isOpen, false);
  assert.equal(stateOf({ sessionId: "" }).deviceId, null);

  const offDuty = normalizeIntercomState({ available: false, reason: "clockedOut", isOpen: true, sessionId: SESSION, onlineCount: 3 });
  assert.deepEqual(
    [offDuty.available, offDuty.reason, offDuty.isOpen, offDuty.sessionId, offDuty.onlineCount, offDuty.shouldPrompt],
    [false, "clockedOut", false, null, 0, false],
  );
  // 说可用却没有门店群：没法显示在哪个群里，当作不可用。
  assert.equal(normalizeIntercomState({ ...rawOpen, conversationId: null }).available, false);
  for (const junk of [null, undefined, "x", [], 3]) assert.equal(normalizeIntercomState(junk).available, false);
  assert.equal(stateOf({ onlineCount: -2 }).onlineCount, 0);
  assert.equal(stateOf({ onlineCount: "5" as unknown as number }).onlineCount, 0);
});

test("正在说话的人、开启的回答、在线名单、事件", () => {
  assert.deepEqual(normalizeIntercomTalk(rawTalk), {
    talkId: TALK,
    conversationId: ROOM_ID,
    speakerGuid: BEN.userGuid,
    speakerName: "Ben",
    directed: false,
    recipientName: "",
  });
  const toMe = normalizeIntercomTalk({ ...rawTalk, recipient: { userGuid: "me", displayName: "Amy" } });
  assert.deepEqual([toMe?.directed, toMe?.recipientName], [true, "Amy"]);
  assert.equal(normalizeIntercomTalk({ ...rawTalk, speaker: null }), null);
  assert.equal(normalizeIntercomTalk({ ...rawTalk, talkId: "" }), null);
  assert.equal(stateOf({ talk: rawTalk }).talk?.speakerName, "Ben");

  assert.equal(normalizeIntercomOpened({ state: rawOpen, sessionToken: "tok" })?.sessionToken, "tok");
  assert.equal(normalizeIntercomOpened({ state: rawOpen }), null, "没有令牌的回答不能用");
  assert.equal(normalizeIntercomOpened({ state: { ...rawOpen, isOpen: false }, sessionToken: "tok" }), null);

  assert.deepEqual(
    normalizeIntercomMembers([
      { userGuid: "u1", displayName: "Mia", intercomOn: true, isSpeaking: true },
      { userGuid: "u2", displayName: "Chloe", intercomOn: false },
      { displayName: "没有编号" },
    ]),
    [
      { userGuid: "u1", displayName: "Mia", intercomOn: true, isSpeaking: true },
      { userGuid: "u2", displayName: "Chloe", intercomOn: false, isSpeaking: false },
    ],
  );
  assert.deepEqual(normalizeIntercomMembers(null), []);

  assert.deepEqual(normalizeIntercomChanged({ sessionId: SESSION, reason: "replaced" }), { sessionId: SESSION, reason: "replaced" });
  assert.deepEqual(normalizeIntercomChanged({}), { sessionId: null, reason: null });
  assert.deepEqual(normalizeIntercomPresence({ conversationId: ROOM_ID, onlineCount: 2 }), { conversationId: ROOM_ID, onlineCount: 2 });
  assert.equal(normalizeIntercomPresence({ conversationId: ROOM_ID }), null);
  assert.equal(normalizeIntercomTalkEnded({ conversationId: ROOM_ID, talkId: TALK, reason: "released" }), TALK);
  assert.equal(normalizeIntercomTalkEnded({}), null);

  assert.equal(applyIntercomPresence(stateOf(), { conversationId: ROOM_ID.toUpperCase(), onlineCount: 7 }).onlineCount, 7);
  assert.equal(applyIntercomPresence(stateOf(), { conversationId: "别的群", onlineCount: 7 }).onlineCount, 4);
  const afterClose = closedIntercomState(stateOf({ shouldPrompt: true, talk: rawTalk }));
  assert.deepEqual(
    [afterClose.available, afterClose.isOpen, afterClose.sessionId, afterClose.shouldPrompt, afterClose.talk],
    [true, false, null, false, null],
    "自己关了以后同一张上班卡不再弹提示",
  );
});

test("状态条：只有本店门店群有，开关只在能用时出现", () => {
  const bar = (state: IntercomState | undefined, change: Partial<Parameters<typeof describeIntercomBar>[0]> = {}) =>
    describeIntercomBar({ state, conversation: storeGroup, deviceId: PHONE, talk: null, closedReason: null, ...change });

  assert.deepEqual(bar(stateOf()), { kind: "on", onlineCount: 4 });
  assert.deepEqual(bar(undefined), { kind: "hidden" }, "旧包、没权限、还没取到都不显示");
  assert.deepEqual(bar(stateOf(), { conversation: conversationOf({ kind: "group" }) }), { kind: "hidden" });
  assert.deepEqual(bar(stateOf(), { conversation: conversationOf({ kind: "store", isMember: false }) }), { kind: "hidden" });
  assert.deepEqual(bar(stateOf(), { conversation: conversationOf({ kind: "store", id: "44444444-4444-4444-4444-444444444444" }) }), {
    kind: "hidden",
  }, "自己还在的别家门店群不显示");

  // 没打卡：写「打卡上班后可用」，没有开关；群聊照常能看能发。旧的服务端不给人数，也就不能点开看。
  for (const reason of ["waitingClockIn", "clockedOut"]) {
    assert.deepEqual(bar(normalizeIntercomState({ available: false, reason })), { kind: "offDuty", onlineCount: null });
  }
  assert.deepEqual(bar(normalizeIntercomState({ available: false, reason: "storeClosed" })), { kind: "storeClosed", onlineCount: null });
  for (const reason of ["noPermission", "noStoreGroup", "accountDisabled", "groupUnavailable", null]) {
    assert.deepEqual(bar(normalizeIntercomState({ available: false, reason })), { kind: "hidden" }, String(reason));
  }

  const off = stateOf({ isOpen: false });
  assert.deepEqual(bar(off), { kind: "off", onlineCount: 4, elsewhere: false, reason: null });
  assert.deepEqual(bar(off, { closedReason: "replaced" }), { kind: "off", onlineCount: 4, elsewhere: false, reason: "replaced" });
  // 在另一台手机上开着：这台显示关着，拨开关就顶过来。
  assert.deepEqual(bar(stateOf({ deviceId: "phone-b" }), { closedReason: "replaced" }), {
    kind: "off",
    onlineCount: 4,
    elsewhere: true,
    reason: null,
  });

  const mine = toLiveTalk(normalizeIntercomTalk({ ...rawTalk, speaker: ME })!, ME.userGuid.toLowerCase(), 1_000);
  const theirs = toLiveTalk(normalizeIntercomTalk(rawTalk)!, ME.userGuid, 1_000);
  assert.equal(mine.mine, true);
  assert.equal(theirs.mine, false);
  assert.deepEqual(bar(stateOf(), { talk: theirs }), { kind: "talking", talk: theirs });
  assert.equal(bar(off, { talk: theirs }).kind, "off", "关着的时候听不到，不显示谁在说");
  assert.equal(isIntercomOpenHere(stateOf({ deviceId: PHONE.toUpperCase() }), PHONE), true);
  assert.equal(isIntercomOpenHere(stateOf(), null), false);
  assert.equal(isIntercomOpenHere(undefined, PHONE), false);

  assert.equal(describeTalkPhase(null, false), "idle");
  assert.equal(describeTalkPhase(null, true), "connecting");
  assert.equal(describeTalkPhase(mine, true), "mine");
  assert.equal(describeTalkPhase(theirs, true), "other", "按着的时候别人先抢到了");
});

test("管理员和店长没打卡也有开关；群里的人都能看谁开着对讲", () => {
  const OTHER = "44444444-4444-4444-4444-444444444444";
  const otherGroup = conversationOf({ kind: "store", id: OTHER });
  const bar = (state: IntercomState, conversation = storeGroup, closedReason: string | null = null) =>
    describeIntercomBar({ state, conversation, deviceId: PHONE, talk: null, closedReason });
  // 编号大小写可能和群聊列表里的不一样。
  const groups = (canOpen: boolean) => [{ conversationId: ROOM_ID.toUpperCase(), storeName: "Kotara", onlineCount: 2, canOpen }];

  // 店长（主分店）、管理员没打卡：这个门店群照样有开关，开的时候带上群编号。
  const manager = normalizeIntercomState({ available: false, reason: "waitingClockIn", otherGroups: groups(true) });
  assert.deepEqual(manager.otherGroups, groups(true));
  assert.deepEqual(bar(manager), { kind: "off", onlineCount: 2, elsewhere: false, reason: null });
  assert.deepEqual(bar(manager, storeGroup, "manualExpired"), { kind: "off", onlineCount: 2, elsewhere: false, reason: "manualExpired" });
  assert.deepEqual(bar(normalizeIntercomState({ available: false, reason: "storeClosed", otherGroups: groups(true) })).kind, "off", "日结以后也能手动开");

  // 店员没打卡：没有开关，但看得到几个人开着，能点开看是谁。
  const staff = normalizeIntercomState({ available: false, reason: "clockedOut", otherGroups: groups(false) });
  assert.deepEqual(bar(staff), { kind: "offDuty", onlineCount: 2 });
  assert.deepEqual(bar(normalizeIntercomState({ available: false, reason: "storeClosed", otherGroups: groups(false) })), {
    kind: "storeClosed",
    onlineCount: 2,
  });
  assert.deepEqual(bar(staff, otherGroup), { kind: "offDuty", onlineCount: null }, "服务端没提到的群不知道人数");
  // 今天在别的店上班的店员：这个群只能看。
  const elsewhere = stateOf({ conversationId: OTHER, isOpen: false, otherGroups: groups(false) });
  assert.deepEqual(bar(elsewhere), { kind: "watch", onlineCount: 2 });
  assert.deepEqual(bar(stateOf({ conversationId: OTHER })), { kind: "hidden" }, "旧的服务端：别家门店群照旧不显示");

  // 管理员手动开着另一家店：那家显示开着，这家显示关着、可以切过来；一个账号同时只在一家店的频道里。
  const manual = stateOf({ conversationId: OTHER, manual: true, otherGroups: groups(true) });
  assert.equal(manual.manual, true);
  assert.equal(stateOf({ manual: true, isOpen: false }).manual, false, "没开着就谈不上手动开着");
  assert.deepEqual(bar(manual, otherGroup), { kind: "on", onlineCount: 4 });
  assert.deepEqual(bar(manual), { kind: "off", onlineCount: 2, elsewhere: false, reason: null });
  assert.deepEqual(bar(manual, storeGroup, "replaced"), bar(manual), "另一家还开着，这一家不写「被关掉」");

  // 能不能点开看、点开前显示几个人。
  assert.deepEqual(
    [bar(manager), bar(staff), bar(elsewhere), bar(manual, otherGroup), bar(staff, otherGroup), bar(stateOf({ deviceId: "phone-b" }))]
      .map(intercomBarOnlineCount),
    [2, 2, 2, 4, null, null],
  );
  assert.equal(intercomBarOnlineCount({ kind: "hidden" }), null);

  // 列表里「对讲 N 人」和实时的人数变化：其它门店群也算。
  assert.deepEqual([intercomOnlineCountOf(manual, OTHER), intercomOnlineCountOf(manual, ROOM_ID), intercomOnlineCountOf(staff, ROOM_ID)], [4, 2, 2]);
  assert.deepEqual([intercomOnlineCountOf(undefined, ROOM_ID), intercomOnlineCountOf(staff, OTHER)], [0, 0]);
  const moved = applyIntercomPresence(staff, { conversationId: ROOM_ID, onlineCount: 5 });
  assert.equal(moved.otherGroups[0].onlineCount, 5);
  assert.equal(applyIntercomPresence(staff, { conversationId: OTHER, onlineCount: 9 }), staff);

  // 不认识的内容不要。
  assert.deepEqual(
    normalizeIntercomState({ available: false, otherGroups: [null, { storeName: "x" }, { conversationId: OTHER, onlineCount: -1, canOpen: "yes" }] }).otherGroups,
    [{ conversationId: OTHER, storeName: "", onlineCount: 0, canOpen: false }],
  );
  assert.deepEqual(normalizeIntercomState({ available: false, otherGroups: "x" }).otherGroups, []);

  const t = translateOf("zh");
  assert.equal(t("intercom.bar.offDutyOnline", { count: 2 }), "对讲 2 人在线 · 打卡上班后可用");
  assert.equal(translateOf("en")("intercom.bar.watch", { count: 2 }), "Intercom · 2 online");
});

test("读秒", () => {
  assert.equal(formatTalkClock(0), "0:00");
  assert.equal(formatTalkClock(5_900), "0:05");
  assert.equal(formatTalkClock(INTERCOM_MAX_TALK_MS), "0:30");
  assert.equal(formatTalkClock(-50), "0:00");
  assert.equal(remainingTalkSeconds(0), 30);
  assert.equal(remainingTalkSeconds(12_000), 18);
  assert.equal(remainingTalkSeconds(29_700), 1, "剩 0.3 秒显示 1，不显示 0");
  assert.equal(remainingTalkSeconds(31_000), 0);
});

test("原生层和服务端对不上时怎么办", () => {
  const plan = (state: IntercomState, localSessionId: string | null, nativeSessionId: string | null) =>
    planNativeSync({ state, deviceId: PHONE, localSessionId, nativeSessionId });
  const open = stateOf();
  assert.equal(plan(open, SESSION, SESSION), "none");
  assert.equal(plan(open, SESSION.toUpperCase(), null), "none");
  assert.equal(plan(open, null, SESSION), "adopt", "App 重开后原生层还留着这一次，接着用");
  assert.equal(plan(open, null, null), "reopen", "被系统清掉了，按仍然开着重开");
  assert.equal(plan(open, null, "别的一次"), "reopen", "原生层手里是上一个账号的那一次");

  const closed = stateOf({ isOpen: false });
  assert.equal(plan(closed, null, null), "none");
  assert.equal(plan(closed, SESSION, SESSION), "stop", "服务端已经关了");
  assert.equal(plan(closed, null, SESSION), "stop");
  assert.equal(plan(stateOf({ deviceId: "phone-b" }), SESSION, SESSION), "stop", "改在另一台手机上开了");
  assert.equal(plan(normalizeIntercomState({ available: false, reason: "clockedOut" }), SESSION, SESSION), "stop", "下班了");
});

test("文案：每个关闭原因、每个错误码都有中英文", () => {
  const t = translateOf("zh");
  const tEn = translateOf("en");
  const has = (key: string) => t(key) !== key && tEn(key) !== key;

  // 服务端可能给出的原因：IntercomEndReasons 里「用不了」和「被关」两段，加上主后台的在班原因。
  const dtos = server("Intercom/IntercomDtos.cs");
  const reasons = [...dtos.split("// ---- 一次说话怎么结束的")[0].matchAll(/public const string \w+ = "(\w+)";/g)].map((match) => match[1]);
  assert.deepEqual(reasons.sort(), ["groupUnavailable", "manualExpired", "noPermission", "noStoreGroup", "replaced", "shiftChanged", "unverified", "user"]);
  for (const reason of [...reasons, "waitingClockIn", "clockedOut", "storeClosed", "accountDisabled"]) {
    const key = closeReasonKey(reason);
    // 自己关的不用另外说明。
    if (reason === "user") assert.equal(key, null);
    else assert.ok(key && has(key), `关闭原因 ${reason} 没有文案`);
  }
  assert.equal(closeReasonKey("以后新加的"), null);
  assert.equal(closeReasonKey("sessionEnded"), null);
  assert.equal(closeReasonKey(null), null);

  const serverCodes = server("ChatResponse.cs");
  for (const code of ["CHAT_INTERCOM_BUSY", "CHAT_INTERCOM_NOT_AVAILABLE", "CHAT_INTERCOM_SESSION_ENDED", "CHAT_INTERCOM_UNCONFIRMED", "CHAT_TOO_MANY_REQUESTS"]) {
    assert.ok(serverCodes.includes(`"${code}"`), `群聊服务没有错误码 ${code}`);
  }
  for (const code of ["CHAT_INTERCOM_BUSY", "CHAT_INTERCOM_MUTED", "CHAT_TOO_MANY_REQUESTS", "CHAT_INTERCOM_NATIVE_BLOCKED", "CHAT_INTERCOM_NATIVE_FAILED", "CHAT_INTERCOM_NOT_AVAILABLE", "CHAT_INTERCOM_SESSION_ENDED", "不认识的"]) {
    assert.ok(has(talkRejectKey(code)), `说话被拒 ${code} 没有文案`);
  }
  assert.equal(talkRejectKey("CHAT_INTERCOM_BUSY"), "intercom.errors.busy");
  assert.equal(intercomErrorKey("CHAT_INTERCOM_NOT_AVAILABLE", "errors.generic"), "intercom.errors.notAvailable");
  assert.equal(intercomErrorKey("CHAT_INTERCOM_UNCONFIRMED", "errors.generic"), "intercom.errors.unconfirmed");
  assert.equal(intercomErrorKey("CHAT_NETWORK", "errors.network"), "errors.network");
  assert.equal(intercomErrorKey(null, "errors.generic"), "errors.generic");

  assert.equal(t("intercom.bar.on", { count: 4 }), "对讲已开 · 4 人在线");
  assert.equal(t("intercom.bar.otherTalking", { name: "Mia", elapsed: "0:05" }), "Mia 正在说 0:05");
  assert.equal(tEn("intercom.panel.waitHint", { name: "Mia" }), "Wait for Mia to finish");
  // 安卓通知上的字交给原生层去替换，占位符是单层花括号，i18next 不能动它。
  assert.equal(t("intercom.notification.speaking"), "{name} 正在说");
  assert.equal(tEn("intercom.notification.speaking"), "{name} is talking");
  const service = read(join(mobileRoot, "modules/hb-intercom/android/src/main/java/expo/modules/hbintercom/HBIntercomService.kt"));
  assert.ok(service.includes('"{name}"'), "安卓原生层替换的占位符变了，文案要一起改");
});

test("和群聊服务的约定：接口路径、说话上限、在班原因", () => {
  const endpoints = server("Intercom/IntercomEndpoints.cs");
  for (const route of ['v1.MapGroup("/intercom")', 'intercom.MapGet("/state"', 'intercom.MapPost("/open"', 'intercom.MapPost("/close"', 'intercom.MapGet("/members"']) {
    assert.ok(endpoints.includes(route), `群聊服务缺少 ${route}`);
  }
  assert.ok(server("Intercom/TalkFloor.cs").includes(`MaxDuration = TimeSpan.FromSeconds(${INTERCOM_MAX_TALK_MS / 1000})`), "说话上限变了，读秒和文案要一起改");
  assert.ok(zh.intercom.panel.holdHint.includes(String(INTERCOM_MAX_TALK_MS / 1000)));
  const shared = read(join(mobileRoot, "../../services/backend/BlazorApp.Shared/DTOs/TemporaryAccessDtos.cs"));
  for (const reason of ["waitingClockIn", "clockedOut", "storeClosed"]) assert.ok(shared.includes(`"${reason}"`), reason);
});

test("接口：开启不换入口重发，状态键带账号编号", async () => {
  const requests: ChatRequest[] = [];
  const api = createChatApi(async (request) => {
    requests.push(request);
    if (request.path === "/intercom/open") return { state: rawOpen, sessionToken: "tok" };
    if (request.path === "/intercom/members") return [{ userGuid: "u1", displayName: "Mia", intercomOn: true, isSpeaking: false }];
    return request.path === "/intercom/state" ? rawOpen : null;
  });
  assert.equal((await api.intercomState()).onlineCount, 4);
  assert.equal((await api.openIntercom(PHONE, "ios", null))?.state.sessionId, SESSION);
  await api.closeIntercom();
  assert.equal((await api.intercomMembers(ROOM_ID)).length, 1);
  await api.openIntercom(PHONE, "android", ROOM_ID);
  assert.deepEqual(
    requests.map(({ method, path, params, data, once }) => ({ method, path, params, data, once })),
    [
      { method: "get", path: "/intercom/state", params: undefined, data: undefined, once: undefined },
      // 重发会再开一次，把刚拿到令牌的那一次顶掉。打卡后的提示不带群编号：开在班的那家店。
      { method: "post", path: "/intercom/open", params: undefined, data: { deviceId: PHONE, platform: "ios" }, once: true },
      { method: "post", path: "/intercom/close", params: undefined, data: undefined, once: undefined },
      // 看哪个门店群的：群里的人不用打卡也能看。
      { method: "get", path: "/intercom/members", params: { conversationId: ROOM_ID }, data: undefined, once: undefined },
      // 在门店群里点的开启带上群编号：管理员、店长没打卡时，服务端靠它知道开哪家。
      { method: "post", path: "/intercom/open", params: undefined, data: { deviceId: PHONE, platform: "android", conversationId: ROOM_ID }, once: true },
    ],
  );
  assert.deepEqual(chatKeys.intercom("u1"), ["chat", "u1", "intercom"]);
  assert.deepEqual(chatKeys.intercom("u1").slice(0, 2), chatKeys.all("u1"), "重新连上时跟着群聊一起重取");

  // 打卡页不知道是哪个账号：按键的形状找，只重取对讲状态这一条。
  let matches: ((query: { queryKey: readonly unknown[] }) => boolean) | undefined;
  refreshIntercomAfterPunch({
    invalidateQueries: (filters: { predicate: typeof matches }) => {
      matches = filters.predicate;
      return Promise.resolve();
    },
  } as unknown as QueryClient);
  assert.equal(matches?.({ queryKey: chatKeys.intercom("u1") }), true);
  assert.equal(matches?.({ queryKey: chatKeys.intercomMembers("u1") }), false);
  assert.equal(matches?.({ queryKey: chatKeys.all("u1") }), false);
  assert.equal(matches?.({ queryKey: chatKeys.messages("u1", ROOM_ID) }), false);
});

test("接线：外壳挂提示，打卡后重取，退出登录先关对讲，令牌不经过 JS 的存储", () => {
  const layout = read(join(mobileRoot, "app/(shell)/_layout.tsx"));
  assert.ok(layout.includes("<IntercomPrompt />"), "外壳要挂开启对讲的提示");
  const session = read(join(moduleDir, "session.ts"));
  assert.ok(session.includes("useIntercomRuntime(enabled)") && session.includes("handleIntercomEvent(name, payload)"));
  const attendance = read(join(mobileRoot, "src/components/attendance/AttendanceScreen.tsx"));
  assert.ok(attendance.includes("refreshIntercomAfterPunch(queryClient"), "打卡成功后要重取对讲状态");

  const auth = read(join(mobileRoot, "src/store/auth-store.ts"));
  const logout = auth.slice(auth.indexOf("async logout()"), auth.indexOf("async hydrateIosReviewSession()"));
  assert.ok(logout.includes("runIntercomLogoutHook()"));
  assert.ok(
    logout.indexOf("await intercomClosed") < logout.lastIndexOf("clearLocalSession()"),
    "清会话会删掉访问令牌，必须先等对讲关完",
  );

  const runtime = read(join(moduleDir, "intercom-runtime.ts"));
  assert.ok(runtime.includes("registerIntercomLogoutHook("));
  // 对讲令牌只交给原生层（钥匙串 / 本机存储由它管），不进 zustand、react-query 和本地存储。
  const prefs = read(join(moduleDir, "intercom-prefs.ts"));
  assert.equal(/token/i.test(prefs), false);
  assert.equal(/token/i.test(read(join(moduleDir, "intercom-store.ts"))), false);
  assert.equal(runtime.match(/sessionToken/g)?.length, 2, "令牌只在取出来和交给原生层这两处出现");
  // 关不成就什么都不动：先让服务端关，再停本机。
  const close = runtime.slice(runtime.indexOf("export async function closeIntercom"), runtime.indexOf("// ---- 按住说话"));
  assert.ok(close.indexOf("chatApi.closeIntercom()") < close.indexOf("HBIntercom?.stop()"));
});

test("被点名以后默认只回给对方，自己选了人的不动", () => {
  const talk = { talkId: TALK, conversationId: ROOM_ID, speakerGuid: BEN.userGuid, speakerName: "Ben", recipientName: "Amy", sinceMs: 0 };
  const reply = { userGuid: BEN.userGuid, displayName: "Ben", reply: true };
  const picked = { userGuid: "chloe", displayName: "Chloe", reply: false };
  assert.deepEqual(targetAfterTalk({ ...talk, directed: true, mine: false }, null), reply);
  assert.deepEqual(targetAfterTalk({ ...talk, directed: true, mine: false }, { ...picked, reply: true }), reply, "最近点名我的人优先");
  assert.equal(targetAfterTalk({ ...talk, directed: true, mine: false }, picked), picked);
  // 对全店说的、自己说的都不改说话对象。
  assert.equal(targetAfterTalk({ ...talk, directed: false, mine: false }, null), null);
  assert.equal(targetAfterTalk({ ...talk, directed: true, mine: true }, null), null);
  assert.equal(talkRejectKey("CHAT_INTERCOM_TARGET_OFFLINE"), "intercom.errors.targetOffline");
});
