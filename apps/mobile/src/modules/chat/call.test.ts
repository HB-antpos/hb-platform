// 视频 / 语音通话：纯判断、和群聊服务的约定、来电界面的字、接线位置。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import en from "@/locales/en/screens/chat.json";
import zh from "@/locales/zh/screens/chat.json";
import {
  callErrorKey,
  canPick,
  describeRecord,
  formatDuration,
  goneSince,
  isLastMinute,
  isMissed,
  isOverForMe,
  leftSince,
  newerCall,
  normalizeCall,
  normalizeCallInvite,
  normalizeCallJoined,
  normalizeCallPeople,
  normalizeCallRecords,
  othersIn,
  outcomeOf,
  personNoteKey,
  rowsOf,
  seatsLeft,
  seatsOf,
  talkedMs,
  titleOfPeople,
  unseenMissed,
  userGuidOfTicket,
  type CallInfo,
  type CallRecord,
  type ParticipantState,
} from "./call";

const moduleDir = dirname(fileURLToPath(import.meta.url));
const mobileRoot = resolve(moduleDir, "../../..");
const read = (path: string) => readFileSync(join(mobileRoot, path), "utf8");
const server = (path: string) => read(`../../services/backend/BlazorApp.Chat/${path}`);

const ME = "AAAA-me";
const T0 = Date.parse("2026-12-16T01:00:00.000Z");
const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();
/** 把键和参数原样拼出来，好看出用了哪一句。 */
const t = (key: string, params?: Record<string, unknown>) => (params ? `${key}(${Object.values(params).join(",")})` : key);

const person = (userGuid: string, state: ParticipantState) => ({ userGuid, displayName: userGuid, state });

function callOf(people: Record<string, ParticipantState>, change: Record<string, unknown> = {}): CallInfo {
  const call = normalizeCall({
    id: "call-1",
    conversationId: "room-1",
    conversationName: "Kotara",
    kind: "video",
    startedBy: { userGuid: ME, displayName: "Me" },
    startedAt: at(0),
    answeredAt: null,
    endsAt: at(3600),
    ringUntil: at(45),
    endedAt: null,
    endReason: null,
    maxParticipants: 6,
    participants: Object.entries(people).map(([guid, state]) => person(guid, state)),
    serverTime: at(10),
    ...change,
  });
  assert.ok(call);
  return call;
}

test("服务端的数据按不可信处理", () => {
  for (const bad of [null, "x", [], {}, { id: "call-1" }]) assert.equal(normalizeCall(bad), null);
  const call = callOf({ [ME]: "joined", noah: "ringing" });
  assert.equal(call.ringUntil, T0 + 45_000);
  assert.deepEqual(call.participants.map((item) => item.state), ["joined", "ringing"]);
  assert.equal(normalizeCallInvite({ call: {}, ticket: "x" }), null);
  // 少了进房令牌就不算进去了。
  const raw = { call: { id: "call-1", conversationId: "r", startedBy: { userGuid: ME }, startedAt: at(0), endsAt: at(1), serverTime: at(0) }, ticket: "x" };
  assert.ok(normalizeCallInvite(raw));
  assert.equal(normalizeCallJoined({ ...raw, mediaUrl: "wss://x" }), null);
  // 以后新加的状态这个版本不认识：不能选。
  const [unknown, inCall] = normalizeCallPeople([{ userGuid: "a", state: "onHoliday" }, { userGuid: "b", state: "inCall" }, { state: "available" }]);
  assert.equal(canPick(unknown), false);
  assert.equal(canPick(inCall), true);
  assert.equal(personNoteKey("available"), null);
  assert.deepEqual(normalizeCallRecords(null), { items: [], hasMore: false });
});

test("事件和查询谁先回来都只认新的", () => {
  const older = callOf({ [ME]: "joined", noah: "ringing" });
  const newer = callOf({ [ME]: "joined", noah: "joined" }, { serverTime: at(20) });
  assert.equal(newerCall(newer, older), newer);
  assert.equal(newerCall(older, newer), newer);
  assert.equal(newerCall(null, older), older);
});

test("还有谁、还能加几个、打了多久", () => {
  const call = callOf({ [ME]: "joined", noah: "joined", ava: "ringing", liam: "missed", mia: "left" }, { answeredAt: at(5) });
  assert.deepEqual(othersIn(call, ME.toLowerCase()).map((item) => item.userGuid), ["noah", "ava"]);
  assert.equal(seatsLeft(call), 3);
  // 手机的钟慢了 100 秒也算得对。
  assert.equal(talkedMs(call, T0 - 100_000 + 15_000, 100_000), 10_000);
  assert.equal(talkedMs(callOf({ [ME]: "joined" }), T0 + 15_000, 0), 0);
  assert.equal(isLastMinute(call, T0 + 3_539_000, 0), false);
  assert.equal(isLastMinute(call, T0 + 3_541_000, 0), true);
  assert.deepEqual([0, 8_900, 750_000, 3_723_000].map(formatDuration), ["0:00", "0:08", "12:30", "1:02:03"]);
});

test("电话没了写哪句话", () => {
  const ended = (endReason: string, change: Record<string, unknown> = {}) => callOf({ [ME]: "left", noah: "missed" }, { endedAt: at(50), endReason, ...change });
  assert.deepEqual(outcomeOf(ended("noAnswer"), ME), { stay: true, key: "call.outcome.noAnswer" });
  assert.deepEqual(outcomeOf(ended("declined"), ME), { stay: true, key: "call.outcome.declined" });
  assert.deepEqual(outcomeOf(ended("busy"), ME), { stay: true, key: "call.outcome.busy" });
  assert.deepEqual(outcomeOf(ended("timeLimit", { answeredAt: at(5) }), ME), { stay: false, key: "call.outcome.timeLimit" });
  // 正常打完、别人打给我没接到，都不用说什么。
  assert.equal(outcomeOf(ended("completed", { answeredAt: at(5) }), ME), null);
  assert.equal(outcomeOf(ended("noAnswer", { startedBy: { userGuid: "noah" } }), ME), null);
  // 电话还在，我被移出了群。
  const removed = callOf({ [ME]: "left", noah: "joined" }, { answeredAt: at(5) });
  assert.equal(isOverForMe(removed, ME), true);
  assert.deepEqual(outcomeOf(removed, ME), { stay: false, key: "call.outcome.removed" });
  assert.equal(isOverForMe(callOf({ [ME]: "joined" }), ME), false);
});

test("多人通话时没接的人只算一次，走了的人另外说", () => {
  const before = callOf({ [ME]: "joined", noah: "joined", ava: "ringing", liam: "ringing" }, { answeredAt: at(5) });
  const after = callOf({ [ME]: "joined", noah: "left", ava: "missed", liam: "declined" }, { answeredAt: at(5) });
  assert.deepEqual(goneSince(before, after, ME).map((item) => [item.userGuid, item.noteKey]), [
    ["ava", "call.outcome.noAnswer"],
    ["liam", "call.outcome.declined"],
  ]);
  assert.deepEqual(goneSince(after, after, ME), []);
  assert.deepEqual(leftSince(before, after, ME).map((item) => item.userGuid), ["noah"]);
  assert.deepEqual(leftSince(after, after, ME), []);
  // 我刚打出去，有人正忙：要说。中途进来的，之前没接的人不用说。
  assert.equal(goneSince(null, callOf({ [ME]: "joined", noah: "ringing", ava: "busy" }), ME).length, 1);
  assert.equal(goneSince(null, after, ME).length, 0);
  // 重新叫没接的人，又没接：再说一次。
  assert.equal(goneSince(callOf({ [ME]: "joined", ava: "ringing" }), callOf({ [ME]: "joined", ava: "missed" }), ME).length, 1);
});

test("每一格是谁", () => {
  const tile = (userGuid: string, mine = false) => ({ userGuid, name: `${userGuid}!`, mine });
  const info = callOf({ [ME]: "joined", noah: "joined", ava: "ringing" });
  const seats = seatsOf({
    info,
    myGuid: ME,
    tiles: [tile("NOAH"), tile("mia"), tile(ME, true)],
    gone: [{ userGuid: "liam", displayName: "Liam", noteKey: "call.outcome.noAnswer" }],
  });
  assert.deepEqual(
    seats.map((seat) => [seat.displayName, seat.ringing, seat.noteKey, seat.tile?.userGuid ?? null]),
    [
      ["noah", false, null, "NOAH"],
      ["ava", true, null, null],
      // 服务端名单还没更新，通话服务器上已经有了。
      ["mia!", false, null, "mia"],
      ["Liam", false, "call.outcome.noAnswer", null],
    ],
  );
  // 已经连上了，服务端那边还写着在响：按连上了显示。
  assert.equal(seatsOf({ info, myGuid: ME, tiles: [tile("ava")], gone: [] }).find((seat) => seat.userGuid === "ava")?.ringing, false);
  // 刚点了打电话，服务端还没回来。
  assert.deepEqual(seatsOf({ info: null, myGuid: ME, tiles: [], gone: [] }, [{ userGuid: "noah", displayName: "Noah" }]).map((seat) => seat.ringing), [true]);
  assert.deepEqual(rowsOf([1, 2, 3]), [[1, 2], [3]]);
  assert.deepEqual(rowsOf([1, 2, 3, 4, 5, 6]), [[1, 2], [3, 4], [5, 6]]);
});

test("通话记录的第二行和未看数字", () => {
  const record = (change: Partial<CallRecord>): CallRecord => ({
    id: "r",
    conversationId: "c",
    conversationName: "Kotara",
    kind: "video",
    outgoing: false,
    myState: "left",
    endReason: "completed",
    startedAt: at(0),
    endedAt: at(60),
    talkSeconds: 0,
    others: [{ userGuid: "a", displayName: "A" }],
    canJoin: false,
    ...change,
  });
  const sep = "call.records.separator";
  assert.deepEqual(describeRecord(t, record({ talkSeconds: 317 })), { text: "call.records.video call.records.minutes(5,17)", tone: "incoming" });
  assert.equal(describeRecord(t, record({ canJoin: true })).tone, "ongoing");
  assert.equal(describeRecord(t, record({ myState: "missed" })).text, ["call.records.missed", "call.records.video", "Kotara"].join(sep));
  assert.equal(describeRecord(t, record({ kind: "voice", outgoing: true, endReason: "noAnswer" })).text, `call.records.voice${sep}call.records.noAnswer`);
  assert.equal(describeRecord(t, record({ outgoing: true, endReason: "cancelled" })).text, `call.records.video${sep}call.records.cancelled`);
  assert.equal(describeRecord(t, record({ myState: "declined" })).text, `call.records.video${sep}call.records.iDeclined`);
  // 正在别的通话里没接到，也是未接。
  assert.equal(isMissed(record({ myState: "busy" })), true);
  const records = [record({ myState: "missed", startedAt: at(100) }), record({ myState: "missed" }), record({ myState: "left", startedAt: at(200) })];
  assert.equal(unseenMissed(records, at(50)), 1);
  assert.equal(unseenMissed(records, ""), 2);
});

test("标题写谁", () => {
  const people = ["Mia", "Noah", "Ava", "Liam"].map((displayName) => ({ userGuid: displayName, displayName }));
  assert.equal(titleOfPeople(t, people.slice(0, 1), "Kotara"), "Mia");
  assert.equal(titleOfPeople(t, people.slice(0, 2), "Kotara"), "MialistSeparatorNoah");
  assert.equal(titleOfPeople(t, people, "Kotara"), "call.namesAndMore(MialistSeparatorNoah,4)");
  assert.equal(titleOfPeople(t, [], "Kotara"), "Kotara");
});

test("通话令牌里带着我是谁，格式和服务端一致", () => {
  const encoded = Buffer.from("5F3C-user").toString("base64url");
  assert.equal(userGuidOfTicket(`payload.${encoded}.sign`), "5F3C-user");
  assert.equal(userGuidOfTicket("坏的"), "");
});

test("错误码、接口和群聊服务一致", () => {
  const codes = [...read("src/modules/chat/call.ts").matchAll(/^\s+(CHAT_CALL_[A-Z_]+):/gm)].map((match) => match[1]);
  assert.equal(codes.length, 8);
  const responses = server("ChatResponse.cs");
  for (const code of codes) assert.ok(responses.includes(`"${code}"`), `群聊服务没有错误码 ${code}`);
  assert.equal(callErrorKey("CHAT_CALL_FULL", "x"), "call.errors.full");
  assert.equal(callErrorKey("CHAT_NETWORK", "errors.network"), "errors.network");
  assert.equal(callErrorKey(null, "errors.network"), "errors.network");
});

test("来电界面的字：两种语言都齐，原生层要替换的 {name}、{count}、{names} 一致", () => {
  const runtime = read("src/modules/chat/call-runtime.ts");
  const listed = [...runtime.slice(runtime.indexOf("const NATIVE_LABELS = ["), runtime.indexOf("] as const;")).matchAll(/"(\w+)"/g)].map((match) => match[1]);
  assert.deepEqual(Object.keys(zh.call.native).sort(), [...listed].sort());
  const holders = (text: string) => [...text.matchAll(/{\w+}/g)].map((match) => match[0]).sort();
  for (const key of listed as (keyof typeof zh.call.native)[]) {
    assert.deepEqual(holders(zh.call.native[key]), holders(en.call.native[key]), key);
  }
  // 原生层用到的字这里都要给。
  const native = ["ios/HBCallCenter.swift", "ios/HBCallSupport.swift"].map((name) => read(`modules/hb-intercom/${name}`)).join("\n")
    + ["HBCallService", "HBCallActivity", "HBCallWaitService", "HBCallCenter"]
      .map((name) => read(`modules/hb-intercom/android/src/main/java/expo/modules/hbintercom/${name}.kt`)).join("\n");
  const used = [...native.matchAll(/HBCallStore\.label\((?:\w+, )?"(\w+)"/g)].map((match) => match[1]);
  assert.ok(used.length > 10);
  assert.deepEqual([...new Set(used)].filter((key) => !listed.includes(key)), []);
});

test("没有界面时也接得上：入口先加载路由，再接通话的原生事件", () => {
  assert.equal(JSON.parse(read("package.json")).main, "index.js");
  const entry = read("index.js");
  assert.ok(entry.indexOf("expo-router/entry") < entry.indexOf("call-entry"));
  assert.match(read("src/modules/chat/call-entry.ts"), /attachCallNative\(\);/);
  // 通话页在更新拦截页和登录页外面。
  const layout = read("app/_layout.tsx");
  assert.ok(layout.indexOf("<CallHost />") > layout.indexOf("</PaperProvider>"));
});

test("退出登录、切换账号都要注销这台手机的来电", () => {
  const store = read("src/store/auth-store.ts");
  assert.ok(store.includes("runCallLogoutHook()") && store.includes("await callsClosed"));
  assert.ok(read("src/modules/account-switch/account-switch-service.ts").includes("runCallLogoutHook()"));
});

test("旧安装包没有通话的原生部分：LiveKit 只在打电话时才加载", () => {
  for (const name of ["call-runtime.ts", "call-host.tsx", "call-screen.tsx", "call-parts.tsx", "call.ts", "call-store.ts"]) {
    assert.doesNotMatch(read(`src/modules/chat/${name}`), /from "(@livekit\/|livekit-client)/, name);
  }
  const media = read("src/modules/chat/call-media.ts");
  assert.doesNotMatch(media, /^import (?!type)[^;]*from "(@livekit\/|livekit-client|\.\/call-livekit)/m);
  // 只能用 import 取，混用 require 会加载两份 livekit-client，画面一直停在最低清晰度（模拟器里实测过）。
  assert.doesNotMatch(media, /require\("(@livekit\/|livekit-client)/);
  // 收发合成一条连接时，安卓上自己一开摄像头，对方的画面就停住（模拟器里实测过）。
  assert.match(media, /singlePeerConnection: false/);
});
