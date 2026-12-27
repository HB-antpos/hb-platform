// 群聊模块的契约：和群聊服务的路径、事件、错误码、权限码一致；不落盘不写日志；文案齐全；菜单和页签登记一致。
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import en from "@/locales/en/screens/chat.json";
import zh from "@/locales/zh/screens/chat.json";
import { getRoleMenuDefinitions } from "../identity-admin/role-menu-catalog";
import { IOS_REVIEW_EXCLUDED_ROUTE_NAMES } from "../ios-review/menu";
import { getVisibleTabRouteNames, SUPPORTED_APP_MENU_ROUTE_NAMES } from "../navigation/default-route";
import { buildPrimaryNavigation } from "../navigation/primary-navigation";
import { CHAT_USE_PERMISSION, canUseChat, filterChatRoutes, isChatPackageVersion } from "./access";
import { ATTACHMENT_CONTENT_TYPES } from "./attachments";
import { chatErrorKeyOfCode } from "./errors";
import { GROUP_ICON_COLORS, GROUP_ICON_SYMBOLS, MAX_ICON_TEXT } from "./group-icon";
import { MUTE_DURATIONS, RECALL_WINDOW_MS } from "./mute";
import { normalizeConversationDetail } from "./normalize";
import { CHAT_EVENTS } from "./realtime";
import { buildChatRoomAtHref, buildChatRoomHref, CHAT_ROUTE_NAME, CHAT_ROUTES, chatKeys, MAX_NAME_LENGTH, MAX_NOTICE_LENGTH, normalizeConversationId, normalizeSeq } from "./routes";
import { MAX_BODY_LENGTH } from "./sender";
import { conversationOf, ROOM_ID } from "./test-data";
import { MAX_TRANSLATE_LENGTH } from "./translation";

const moduleDir = dirname(fileURLToPath(import.meta.url));
const mobileRoot = resolve(moduleDir, "../../..");
const backendRoot = resolve(mobileRoot, "../../services/backend");
const read = (path: string) => readFileSync(path, "utf8");
const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const sources = readdirSync(moduleDir)
  .filter((name) => /\.tsx?$/.test(name) && !/\.test\.ts$/.test(name) && name !== "test-data.ts")
  .map((name) => ({ name, code: stripComments(read(join(moduleDir, name))) }));
const allCode = sources.map((source) => source.code).join("\n");
const backend = (path: string) => read(join(backendRoot, path));

const flatten = (value: object, prefix = ""): [string, string][] =>
  Object.entries(value).flatMap(([key, item]) =>
    typeof item === "string" ? [[prefix + key, item] as [string, string]] : flatten(item as object, `${prefix}${key}.`),
  );

test("消息内容和令牌不落盘、不进日志", () => {
  for (const { name, code } of sources) {
    // 落盘的只有「哪些语音听过了」（消息编号）、对讲的本机设置（手机编号、底部停在哪）
    // 「排班上次看到的样子」（每个班的短摘要，读不出谁几点上班）、「上次打开通话记录的时间」
    // 和翻译的设置（哪几个聊天开着、说明看过没有），没有内容和令牌。译文也是内容，只能在内存里。
    // 聊天文字只有 local-history-runtime.ts 能存，下一个测试管着它：先加密，密钥只限本机。
    if (name === "local-history-runtime.ts") {
      for (const term of ["console.", "reportApplicationLog", "SecureStorage.set", "FileSystem", "AsyncStorage"]) assert.equal(code.includes(term), false, term);
      continue;
    }
    const banned = ["console.", "reportApplicationLog", "SecureStore", "SecureStorage.set", "FileSystem", "AsyncStorage", "expo-sqlite", "@/shared/db/expo"];
    for (const term of ["heard-voices.ts", "intercom-prefs.ts", "roster-seen.ts", "call-seen.ts", "translate-prefs.ts"].includes(name) ? banned.filter((item) => item !== "AsyncStorage") : banned) {
      assert.equal(code.includes(term), false, `${name} 不应出现 ${term}`);
    }
  }
  assert.ok(allCode.includes("configureLogging(LogLevel.None)"), "SignalR 自己的日志也要关掉");
});

test("存在手机上的聊天文字：只有一处能存，必须加密；退出、换账号删掉，登录过期只关上", () => {
  const runtime = sources.find((source) => source.name === "local-history-runtime.ts")!.code;
  assert.ok(runtime.includes("aesEncryptAsync(") && runtime.includes("WHEN_UNLOCKED_THIS_DEVICE_ONLY"));
  // 写库只有这一句，写进去的是加密后的内容。
  const store = sources.find((source) => source.name === "local-history.ts")!.code;
  assert.equal(store.match(/INTO history_segment/g)?.length, 1);
  assert.match(store, /const sealed = await this\.cipher\.seal\(JSON\.stringify\(messages\)/);
  const auth = stripComments(read(join(mobileRoot, "src/store/auth-store.ts")));
  const bodyOf = (name: string) => auth.slice(auth.indexOf(`async ${name}(`)).split("\n  },\n")[0];
  assert.match(bodyOf("logout"), /const chatHistoryWiped = wipeChatHistory\(\);[\s\S]*await chatHistoryWiped;[\s\S]*clearLocalSession/);
  assert.match(bodyOf("activateAccountSession"), /await wipeChatHistory\(\);[\s\S]*SecureStorage\.setToken/);
  assert.match(bodyOf("performLocalSessionClear"), /void closeChatHistory\(\)/);
  assert.equal(bodyOf("performLocalSessionClear").includes("wipeChatHistory"), false);
  assert.ok(read(join(mobileRoot, "app/(shell)/settings.tsx")).includes("<LocalHistorySetting />"));
});

test("接口路径、事件名、错误码、权限码和群聊服务一致", () => {
  const endpoints = backend("BlazorApp.Chat/ChatEndpoints.cs");
  for (const route of [
    'v1.MapGet("/me"',
    'v1.MapGet("/conversations"',
    'conversation.MapGet(""',
    'conversation.MapGet("/messages"',
    'conversation.MapGet("/roster"',
    'conversation.MapPost("/messages"',
    'conversation.MapPost("/read"',
    'v1.MapPost("/messages/{id:guid}/recall"',
    'v1.MapGet("/message-changes"',
    'v1.MapGet("/directory/users"',
    'v1.MapGet("/directory/stores"',
    'v1.MapPost("/conversations"',
    'conversation.MapPatch(""',
    'conversation.MapDelete(""',
    'conversation.MapPost("/members"',
    'conversation.MapDelete("/members/{userGuid}"',
    'conversation.MapPut("/members/{userGuid}/mute"',
    'conversation.MapDelete("/members/{userGuid}/mute"',
    'conversation.MapPost("/pins"',
    'conversation.MapDelete("/pins/{seq:long}"',
    'conversation.MapPost("/leave"',
    'conversation.MapPatch("/me"',
    'v1.MapPost("/attachments/presign"',
    'v1.MapGet("/attachments/{id:guid}/url"',
    'v1.MapGet("/direct/people"',
    'v1.MapPost("/direct"',
    'conversation.MapDelete("/my-messages"',
    'conversation.MapPut("/receiving"',
    'conversation.MapPost("/messages/{seq:long}/translation"',
    'conversation.MapPost("/notice/translation"',
    'conversation.MapPost("/draft-translation"',
  ]) {
    assert.ok(endpoints.includes(route), `群聊服务缺少 ${route}`);
  }
  const serverFiles = readdirSync(join(backendRoot, "BlazorApp.Chat"), { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".cs") && !/(^|\/)(bin|obj)\//.test(name))
    .map((name) => backend(`BlazorApp.Chat/${name}`))
    .join("\n");
  for (const event of CHAT_EVENTS) assert.ok(serverFiles.includes(`"${event}"`), `群聊服务没有事件 ${event}`);
  const codes = [...stripComments(read(join(moduleDir, "errors.ts"))).matchAll(/^\s+(CHAT_[A-Z_]+):/gm)].map((match) => match[1]);
  assert.ok(codes.length >= 8);
  for (const code of codes) {
    // 这一个是本机给 502 这类「不是群聊服务回答的」错误起的。
    if (code !== "CHAT_UNAVAILABLE") assert.ok(serverFiles.includes(`"${code}"`), `群聊服务没有错误码 ${code}`);
  }
  // 这两个不在通用的错误文案表里：置顶满了由聊天页自己提示，对讲被禁言走「说话被拒」那张表。
  for (const code of ["CHAT_PIN_LIMIT", "CHAT_INTERCOM_MUTED"]) {
    assert.ok(allCode.includes(`"${code}"`) || allCode.includes(`${code}:`), `App 不认识错误码 ${code}`);
    assert.ok(serverFiles.includes(`"${code}"`), `群聊服务没有错误码 ${code}`);
  }
  // 私聊：会话种类和四种发不了的原因。
  for (const value of ["direct", "peerDisabled", "peerNoAccess", "refusedByMe", "refusedByPeer"]) {
    assert.ok(serverFiles.includes(`"${value}"`) && allCode.includes(`"${value}"`), `两边的私聊取值不一致：${value}`);
  }
  // 禁言时长的四档写法、最多置顶几条（旧版服务端不带 pinLimit 时本机用的默认值）。
  for (const { value } of MUTE_DURATIONS) assert.ok(serverFiles.includes(`"${value}" =>`), `群聊服务不认禁言时长 ${value}`);
  assert.equal(normalizeConversationDetail({ conversation: conversationOf() }).pinLimit, 5);
  assert.match(serverFiles, /MaxPins = 5;/, "置顶上限变了，normalize.ts 的默认值要一起改");
  const systemEvents = [...read(join(moduleDir, "display.ts")).matchAll(/^\s+([a-z_]+): "system\./gm)].map((match) => match[1]);
  assert.equal(systemEvents.length, 12);
  for (const event of systemEvents) assert.ok(serverFiles.includes(`"${event}"`), `群聊服务没有系统消息 ${event}`);
  // 打卡卡片的种类和颜色：主后台发的、群聊服务收的、这里认的要是同一套。
  const sent = [...backend("BlazorApp.Api/Features/Chat/ChatPunchCardSender.cs").matchAll(/public const string \w+ = "([a-z_]+)";/g)].map((match) => match[1]);
  assert.equal(sent.length, 10);
  const punch = read(join(moduleDir, "punch.ts")) + read(join(moduleDir, "punch-day.ts"));
  const received = backend("BlazorApp.Chat/Messages/PunchCardService.cs");
  for (const value of sent) {
    assert.ok(received.includes(`"${value}"`), `群聊服务不收打卡卡片 ${value}`);
    assert.ok(punch.includes(`case "${value}":`) || punch.includes(`${value}: "`), `App 不认识打卡卡片 ${value}`);
  }
  assert.ok(backend("BlazorApp.Shared/Constants/Permissions.cs").includes(`"${CHAT_USE_PERMISSION}"`));
  // 撤回时限：服务端、长按菜单、中英文提示里的分钟数要是同一个。
  const recallMinutes = Number(serverFiles.match(/RecallWindow = TimeSpan\.FromMinutes\((\d+)\);/)?.[1]);
  assert.equal(RECALL_WINDOW_MS, recallMinutes * 60_000, "撤回时限和服务端不一致");
  for (const text of [zh.errors.recallExpired, en.errors.recallExpired]) assert.equal(Number(text.match(/\d+/)?.[0]), recallMinutes, text);
  assert.ok(serverFiles.includes(String(MAX_BODY_LENGTH)), "正文长度上限要和服务端一致");
  assert.ok(serverFiles.includes(`MaxNameLength = ${MAX_NAME_LENGTH}`) && serverFiles.includes(`MaxNoticeLength = ${MAX_NOTICE_LENGTH}`));
  // 开着翻译时中文最多打几个字：两边不一致的话，App 放行的字服务端会拒绝。
  assert.ok(serverFiles.includes(`MaxDraftLength = ${MAX_TRANSLATE_LENGTH}`), "翻译的字数上限要和服务端一致");
  for (const contentType of Object.values(ATTACHMENT_CONTENT_TYPES)) assert.ok(serverFiles.includes(`"${contentType}"`), contentType);
});

test("群图标的颜色、图案和群聊服务是同一份，每一个都有名称", () => {
  const server = backend("BlazorApp.Chat/Conversations/ConversationIcon.cs");
  const listOf = (name: string) => [...server.match(new RegExp(`${name} =\\s*\\[([^\\]]*)\\]`))![1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  const colors = GROUP_ICON_COLORS.map(({ name }) => name as string);
  assert.deepEqual(listOf("Colors"), colors);
  assert.deepEqual(listOf("Symbols"), [...GROUP_ICON_SYMBOLS]);
  assert.ok(server.includes(`MaxTextLength = ${MAX_ICON_TEXT};`));
  for (const { info } of [zh, en]) {
    assert.deepEqual(Object.keys(info.icon.colors), colors);
    assert.deepEqual(Object.keys(info.icon.symbols), [...GROUP_ICON_SYMBOLS]);
  }
});

test("页面不硬编码中文", () => {
  for (const { name, code } of sources) {
    assert.equal(/[㐀-鿿＀-￯]/.test(code.replace(/\\u3400-\\\\?u9fff/g, "")), false, `${name} 硬编码了中文`);
  }
});

test("文案：中英文键一致，占位符一致，用到的都有，没有多余的", () => {
  const zhEntries = flatten(zh);
  const enEntries = new Map(flatten(en));
  assert.deepEqual([...enEntries.keys()].sort(), zhEntries.map(([key]) => key).sort());
  const placeholders = (text: string) => [...text.matchAll(/{{(\w+)}}/g)].map((match) => match[1]).sort();
  for (const [key, text] of zhEntries) {
    assert.deepEqual(placeholders(enEntries.get(key)!), placeholders(text), `${key} 的占位符不一致`);
  }

  const keys = new Set(zhEntries.map(([key]) => key));
  const literal = [...allCode.matchAll(/"([a-zA-Z]+(?:\.[a-zA-Z0-9]+)*)"/g)].map((match) => match[1]).filter((key) => keys.has(key));
  const dynamic = [...allCode.matchAll(/t\(`([a-zA-Z.]+)\$\{/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(dynamic)].sort(), ["call.check.", "call.native.", "call.records.", "info.icon.colors.", "info.icon.symbols.", "kinds.", "list.filters.", "room.kinds.", "time.weekdays."]);
  const unused = [...keys].filter((key) => !literal.includes(key) && !dynamic.some((prefix) => key.startsWith(prefix)));
  assert.deepEqual(unused, [], "没有用到的文案");
  const called = [...allCode.matchAll(/\bt\(\s*"([a-zA-Z.]+)"/g)].map((match) => match[1]);
  assert.deepEqual(called.filter((key) => !keys.has(key) && !["actions.back", "actions.close", "actions.save"].includes(key)), [], "没有翻译的文案");
  for (const code of ["CHAT_NETWORK", "CHAT_UNAVAILABLE", "CHAT_RECALL_EXPIRED", "不认识的"]) assert.ok(keys.has(chatErrorKeyOfCode(code)));
});

test("谁能用群聊", () => {
  const allowed = {
    isAuthenticated: true,
    sessionKind: "account",
    isReviewGuard: false,
    hasPermission: (permission: string) => permission === "Chat.Use",
    isAvailable: true,
  };
  assert.equal(canUseChat(allowed), true);
  for (const change of [
    { isAuthenticated: false },
    { sessionKind: "device" },
    { sessionKind: "deviceAccount" },
    { sessionKind: "iosReview" },
    { isReviewGuard: true },
    { hasPermission: () => false },
    { isAvailable: false },
  ]) {
    assert.equal(canUseChat({ ...allowed, ...change }), false, JSON.stringify(change));
  }
  assert.equal(isChatPackageVersion("1.0.17"), true);
  assert.equal(isChatPackageVersion("1.1.0"), true);
  for (const version of ["1.0.16", "1.0.9", "", null, undefined]) assert.equal(isChatPackageVersion(version), false, String(version));
  assert.deepEqual(filterChatRoutes(["home", "chat"], false), ["home"]);
  assert.deepEqual(filterChatRoutes(["home", "chat"], true), ["home", "chat"]);
});

test("菜单、底部页签、设备模式、审核模式的登记", () => {
  assert.ok(SUPPORTED_APP_MENU_ROUTE_NAMES.has(CHAT_ROUTE_NAME));
  assert.ok(backend("BlazorApp.Api/Services/NavigationService.cs").includes('RouteName = "chat"'));
  const menu = getRoleMenuDefinitions("zh").find((item) => item.platform === "mobile" && item.key === CHAT_ROUTE_NAME);
  assert.deepEqual(menu?.permissionCodes, [CHAT_USE_PERMISSION]);
  assert.equal(getVisibleTabRouteNames({ routeNames: ["chat"] }).includes("chat"), true);
  assert.equal(getVisibleTabRouteNames({ routeNames: ["chat"], isDeviceMode: true }).includes("chat"), false);
  assert.equal((IOS_REVIEW_EXCLUDED_ROUTE_NAMES as readonly string[]).includes("chat"), true);
  const tabs = buildPrimaryNavigation({ activeRouteName: "chat", visibleRouteNames: ["attendance-personal", "chat", "reports"] });
  assert.deepEqual(tabs.map((tab) => tab.key), ["workbench", "attendance", "chat", "reports", "me"]);
  assert.equal(tabs.find((tab) => tab.active)?.key, "chat");
  for (const path of Object.values(CHAT_ROUTES)) {
    assert.ok(existsSync(join(mobileRoot, "app/(shell)", path === CHAT_ROUTES.list ? "chat/index.tsx" : `${path}.tsx`)), `${path} 没有页面文件`);
  }
  const layout = read(join(mobileRoot, "app/(shell)/_layout.tsx"));
  assert.ok(layout.includes("filterChatRoutes(") && layout.includes("useChatSession("), "外壳要筛掉不能用的群聊，并保持连接");
});

test("对讲按住说话：触摸只落在按钮外层，按下后换图标也收得到松手", () => {
  const views = sources.find((source) => source.name === "intercom-views.tsx")?.code ?? "";
  // RN 0.88 里，被按的视图在按住期间卸载，松手事件会丢，松开以后还在说。
  assert.match(views, /responder\.panHandlers\)\}\s+pointerEvents="box-only"/);
});

test("路由参数不可信：不是 guid 的不拼进请求", () => {
  assert.equal(normalizeConversationId(ROOM_ID.toUpperCase()), ROOM_ID);
  assert.equal(normalizeConversationId([ROOM_ID]), ROOM_ID);
  for (const value of [undefined, "", "../me", `${ROOM_ID}/read`]) assert.equal(normalizeConversationId(value), null);
  assert.equal(buildChatRoomHref(ROOM_ID), `/chat/room?id=${ROOM_ID}`);
  assert.equal(chatKeys.messages("u1", ROOM_ID)[1], "u1", "缓存键带账号编号");
  assert.equal(buildChatRoomAtHref(ROOM_ID, 7), `/chat/room?id=${ROOM_ID}&seq=7`);
  assert.equal(normalizeSeq("7"), 7);
  for (const value of [undefined, "", "0", "-1", "1.5", "abc"]) assert.equal(normalizeSeq(value), null, String(value));
});
