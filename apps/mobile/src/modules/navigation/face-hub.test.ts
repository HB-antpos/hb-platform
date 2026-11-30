// 「人脸比对」合并入口（face-hub）的纯逻辑与登记契约测试：
// 权限 → 页签、红色数字挂哪个页签、路由参数白名单、旧入口别名、红色数字的取数条件；
// 以及 _layout / 导航上下文 / 工作台 / 角色菜单目录 / 审核模式里的接线（源码契约）。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FACE_MATCH_PERMISSIONS } from "../face-match/constants";
import {
  FACE_HUB_ACCESS_PERMISSIONS,
  FACE_HUB_ROUTE_NAME,
  LEGACY_FACE_ROUTE_NAMES,
  buildFaceHubRoute,
  canViewFaceHub,
  filterLegacyFaceRouteNames,
  isLegacyFaceRouteName,
  parseFaceHubParams,
  resolveFaceHubActiveTab,
  resolveFaceHubBadgeTab,
  resolveFaceHubTabs,
  resolveLegacyFaceRedirectParams,
  shouldFetchFaceHitUnread,
  type FaceHitUnreadQueryGate,
} from "./face-hub";

const P = FACE_MATCH_PERMISSIONS;
const holding = (...codes: string[]) => (permission: string) => codes.includes(permission);

// ───────── 入口：八个码任一 + 已登录 + 非审核（不含 FaceMatch.Manage） ─────────
assert.equal(FACE_HUB_ROUTE_NAME, "face-hub");
assert.deepEqual([...LEGACY_FACE_ROUTE_NAMES], ["face-unwelcome", "face-match-settings", "face-capture-results"]);
assert.equal(FACE_HUB_ACCESS_PERMISSIONS.length, 8);
assert.deepEqual(
  [...FACE_HUB_ACCESS_PERMISSIONS].sort(),
  [P.imagesView, P.hitsView, P.hitsNotify, P.unwelcomeManage, P.unwelcomeApprove, P.unwelcomeReview, P.settingsManage, P.camerasManage].sort(),
  "入口 any-of 恰好是契约里的八个码",
);
assert.equal((FACE_HUB_ACCESS_PERMISSIONS as readonly string[]).includes(P.manage), false, "FaceMatch.Manage 只管员工登记，手机上没有界面，不点亮入口");
assert.equal(canViewFaceHub(true, holding(P.manage), false), false, "只有 FaceMatch.Manage：不可见（进来会是空页）");
for (const code of FACE_HUB_ACCESS_PERMISSIONS) {
  assert.equal(canViewFaceHub(true, holding(code), false), true, `${code} 单独持有就能看到入口`);
  assert.equal(canViewFaceHub(false, holding(code), false), false, `${code}：未登录不可见`);
  assert.equal(canViewFaceHub(true, holding(code), true), false, `${code}：iOS 审核离线会话不可见`);
}
assert.equal(canViewFaceHub(true, holding("Orders.View", "Users.View", "StoreTraffic.View"), false), false, "不持有八个码任何一个（含只有客流统计）：不可见");
assert.equal(canViewFaceHub(true, holding(), false), false);

// ───────── 页签：各按各自的码（命中放第一个） ─────────
assert.deepEqual(
  resolveFaceHubTabs(holding(P.imagesView, P.unwelcomeReview, P.settingsManage)),
  ["hits", "capture", "list", "settings"],
  "店长：四个页签，命中在第一个",
);
assert.deepEqual(resolveFaceHubTabs(holding(P.unwelcomeReview)), ["hits", "list"], "只做复核的人：命中 + 名单（Review 隐含查看命中）");
assert.deepEqual(resolveFaceHubTabs(holding(P.imagesView)), ["hits", "capture"], "看全部抓拍的人：命中 + 抓拍（Images.View 自然能看命中）");
assert.deepEqual(resolveFaceHubTabs(holding(P.hitsView)), ["hits"], "只读看命中的店员：只有命中");
assert.deepEqual(resolveFaceHubTabs(holding(P.hitsNotify)), ["hits"], "只收命中通知的店员：只有命中（Notify 隐含查看命中）");
assert.deepEqual(resolveFaceHubTabs(holding(P.camerasManage)), ["settings"], "管摄像头的人：只有设置");
assert.deepEqual(resolveFaceHubTabs(holding(P.settingsManage)), ["settings"], "管门店档案的人：只有设置");
assert.deepEqual(resolveFaceHubTabs(holding(P.manage)), [], "FaceMatch.Manage 拆分后不再产生设置页签");
assert.deepEqual(resolveFaceHubTabs(holding(P.unwelcomeManage)), ["list"], "名单维护不隐含查看命中");
assert.deepEqual(resolveFaceHubTabs(holding(P.unwelcomeApprove)), ["list"]);
assert.deepEqual(resolveFaceHubTabs(holding("StoreTraffic.View")), [], "客流统计与人脸比对页无关");
assert.deepEqual(resolveFaceHubTabs(holding()), [], "一个页签都没有：显示无权限提示");
// 入口可见 ⇔ 至少有一个页签（两处的权限口径不会漂移）
for (const code of FACE_HUB_ACCESS_PERMISSIONS) assert.ok(resolveFaceHubTabs(holding(code)).length > 0, `${code} 至少对应一个页签`);

// ───────── 红色数字只挂在「命中」页签 ─────────
assert.equal(resolveFaceHubBadgeTab(["hits", "capture", "list", "settings"]), "hits");
assert.equal(resolveFaceHubBadgeTab(["hits"]), "hits");
assert.equal(resolveFaceHubBadgeTab(["capture", "list", "settings"]), null, "没有命中页签：不挂（抓拍 / 名单不再挂）");
assert.equal(resolveFaceHubBadgeTab(["list"]), null);
assert.equal(resolveFaceHubBadgeTab(["settings"]), null, "只有设置页签：不挂");
assert.equal(resolveFaceHubBadgeTab([]), null);
// 收通知的人一定看得到挂数字的页签（Notify 隐含查看命中）
assert.equal(resolveFaceHubBadgeTab(resolveFaceHubTabs(holding(P.hitsNotify))), "hits");

// ───────── 当前页签：请求的可见就用，否则退回第一个 ─────────
assert.equal(resolveFaceHubActiveTab(["capture", "list"], "list"), "list");
assert.equal(resolveFaceHubActiveTab(["list", "settings"], "capture"), "list", "请求的页签没权限：退回第一个可见页签");
assert.equal(resolveFaceHubActiveTab(["settings"], null), "settings");
assert.equal(resolveFaceHubActiveTab(["capture", "list"], undefined), "capture");
assert.equal(resolveFaceHubActiveTab(["hits", "capture", "list"], undefined), "hits", "不指定页签时落在第一个（命中）");
assert.equal(resolveFaceHubActiveTab(["list"], "hits"), "list", "没有命中页签：退回第一个可见页签");
assert.equal(resolveFaceHubActiveTab([], "capture"), null);

// ───────── 路由参数：白名单解析 ─────────
assert.deepEqual(parseFaceHubParams({ tab: "hits", hitStatus: "unread" }), { tab: "hits", hitStatus: "unread" });
assert.deepEqual(parseFaceHubParams({ tab: "hits" }), { tab: "hits" });
assert.deepEqual(parseFaceHubParams({ tab: "capture" }), { tab: "capture" }, "不带黑名单筛选的抓拍页签保持抓拍");
assert.deepEqual(parseFaceHubParams({ tab: "capture", filter: "all" }), { tab: "capture" }, "filter 不进解析结果");
// 旧深链兼容：抓拍页签里的「黑名单」筛选（命中流）改落「命中」页签，hitStatus 原样带上
assert.deepEqual(parseFaceHubParams({ tab: "capture", filter: "blacklist", hitStatus: "unread" }), { tab: "hits", hitStatus: "unread" });
assert.deepEqual(parseFaceHubParams({ tab: "capture", filter: "blacklist" }), { tab: "hits" });
assert.deepEqual(parseFaceHubParams({ filter: "blacklist", hitStatus: "pending" }), { tab: "hits", hitStatus: "pending" }, "旧链接不带 tab 也改落命中");
assert.deepEqual(parseFaceHubParams({ tab: "capture", hitStatus: "confirmed" }), { tab: "hits", hitStatus: "confirmed" }, "抓拍页签带命中状态的旧链接也改落命中");
assert.deepEqual(
  parseFaceHubParams({ tab: "capture", filter: "blacklist", hitStatus: "unread", sub: "review" }),
  { tab: "hits", hitStatus: "unread", sub: "review" },
  "旧版推送参数（含 sub=review 兜底）",
);
assert.deepEqual(parseFaceHubParams({ tab: "list", filter: "blacklist" }), { tab: "list" }, "其他页签上的旧 filter 直接丢弃，不改页签");
assert.deepEqual(parseFaceHubParams({ tab: "capture", filter: "blacklist", hitStatus: "bogus" }), { tab: "hits" }, "未知命中状态丢弃");
assert.deepEqual(parseFaceHubParams({ tab: "list", sub: "review" }), { tab: "list", sub: "review" });
assert.deepEqual(parseFaceHubParams({ tab: "settings" }), { tab: "settings" });
assert.deepEqual(parseFaceHubParams({}), {});
assert.deepEqual(parseFaceHubParams({ tab: ["list", "capture"], sub: ["entries"] }), { tab: "list", sub: "entries" }, "数组参数取第一个");
for (const hitStatus of ["all", "unread", "pending", "autoConfirmed", "confirmed", "dismissed"]) {
  assert.equal(parseFaceHubParams({ hitStatus }).hitStatus, hitStatus);
}
assert.deepEqual(
  parseFaceHubParams({ tab: "admin", sub: "all", filter: "staff", hitStatus: "bogus" }),
  {},
  "未知值一律丢弃，不会把页面带进未定义状态",
);
assert.deepEqual(parseFaceHubParams({ tab: "CAPTURE", hitStatus: "Unread" }), {}, "大小写敏感");
assert.deepEqual(parseFaceHubParams({ tab: "HITS" }), {});

assert.deepEqual(buildFaceHubRoute(), { pathname: "/(shell)/face-hub", params: {} });
assert.deepEqual(buildFaceHubRoute({ tab: "list", sub: "review" }), { pathname: "/(shell)/face-hub", params: { tab: "list", sub: "review" } });
assert.deepEqual(
  buildFaceHubRoute({ tab: "hits", hitStatus: "unread" }),
  { pathname: "/(shell)/face-hub", params: { tab: "hits", hitStatus: "unread" } },
);
// 生成的路由经解析往返不丢参数
for (const params of [{ tab: "hits", hitStatus: "unread" }, { tab: "list", sub: "review" }, { tab: "capture" }, { tab: "settings" }] as const) {
  assert.deepEqual(parseFaceHubParams(buildFaceHubRoute(params).params), params);
}

// ───────── 旧入口：别名、过滤、重定向目标 ─────────
for (const name of LEGACY_FACE_ROUTE_NAMES) assert.equal(isLegacyFaceRouteName(name), true);
for (const name of ["face-hub", "notifications", "", undefined, "face-unwelcome/entry-new"]) {
  assert.equal(isLegacyFaceRouteName(name), false, `${String(name)} 不是旧入口`);
}
assert.deepEqual(
  filterLegacyFaceRouteNames(["home", "face-unwelcome", "face-hub", "face-match-settings", "face-capture-results", "notifications"]),
  ["home", "face-hub", "notifications"],
  "只去掉旧三项，其余顺序不变",
);
assert.deepEqual(resolveLegacyFaceRedirectParams("face-capture-results"), { tab: "capture" }, "旧「抓拍与比对」路由仍落抓拍页签");
assert.deepEqual(resolveLegacyFaceRedirectParams("face-unwelcome"), { tab: "list" });
assert.deepEqual(resolveLegacyFaceRedirectParams("face-match-settings"), { tab: "settings" });

// ───────── 红色数字取数条件：导航就绪 + face-hub 可见 + 持有 Notify（原来是 Review） ─────────
{
  const base: FaceHitUnreadQueryGate = {
    navigationReady: true,
    isAuthenticated: true,
    isReviewSession: false,
    isDeviceMode: false,
    faceHubVisible: true,
    hasUnwelcomeNotify: true,
  };
  assert.equal(shouldFetchFaceHitUnread(base), true);
  assert.equal(shouldFetchFaceHitUnread({ ...base, navigationReady: false }), false, "导航没就绪不取");
  assert.equal(shouldFetchFaceHitUnread({ ...base, faceHubVisible: false }), false, "face-hub 不可见不取");
  assert.equal(shouldFetchFaceHitUnread({ ...base, hasUnwelcomeNotify: false }), false, "没有 Notify 的人收不到命中通知，不取（只有 Review / Hits.View 也不取）");
  assert.equal(shouldFetchFaceHitUnread({ ...base, isAuthenticated: false }), false);
  assert.equal(shouldFetchFaceHitUnread({ ...base, isReviewSession: true }), false, "审核离线会话不取");
  assert.equal(shouldFetchFaceHitUnread({ ...base, isDeviceMode: true }), false, "设备模式没有用户账号，不取");
}

// ───────── 源码契约：接线 ─────────
{
  const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
  const read = (relative: string) => readFileSync(resolve(mobileRoot, relative), "utf8");

  const layout = read("app/(shell)/_layout.tsx");
  assert.ok(layout.includes("queryKey: faceHitUnreadQueryKey(userGuid)"), "红色数字的缓存键带账号编号");
  assert.ok(layout.includes("getUnreadCount(FACE_HIT_NOTIFICATION_TYPE, signal)"), "按命中通知类型取未读数");
  assert.ok(layout.includes("shouldFetchFaceHitUnread({") && layout.includes("faceHubVisible: visibleRouteNames.has(FACE_HUB_ROUTE_NAME)"));
  assert.ok(layout.includes("FACE_MATCH_PERMISSIONS.hitsNotify"), "只有持 Notify 的人才取");
  assert.ok(layout.includes("hasUnwelcomeNotify: hasFaceUnwelcomeNotify"), "取数条件按 Notify");
  assert.equal(layout.includes("FACE_MATCH_PERMISSIONS.unwelcomeReview"), false, "红色数字不再按 Review 取");
  assert.ok(/staleTime:\s*FACE_HIT_UNREAD_STALE_MS/.test(layout) && /FACE_HIT_UNREAD_STALE_MS\s*=\s*30_000/.test(layout), "staleTime 30 秒");
  assert.ok(/FACE_HIT_UNREAD_REFETCH_INTERVAL_MS\s*=\s*60_000/.test(layout), "轮询 60 秒");
  assert.ok(/refetchInterval:\s*appActive \? FACE_HIT_UNREAD_REFETCH_INTERVAL_MS : false/.test(layout), "只在前台轮询");
  assert.ok(layout.includes("appActive && !wasActive && faceHitUnreadEnabled"), "回到前台时刷新");
  assert.ok(layout.includes("faceHitUnreadCount: faceHitUnreadEnabled ? (faceHitUnreadQuery.data ?? 0) : 0"), "失败时沿用上一次的数据（data 不被清空），没有权限时为 0");

  assert.ok(/faceHitUnreadCount:\s*number/.test(read("src/modules/navigation/access-context.tsx")));
  const workbench = read("src/modules/workbench/workbench-screen.tsx");
  assert.ok(/"face-hub":\s*faceHitUnreadCount/.test(workbench), "工作台「人脸比对」入口角标 = 命中未读数");
  assert.ok(read("src/components/navigation/PrimaryTabBar.tsx").includes("faceHitUnreadCount"));

  // 通知收件箱标记已读后红色数字同步（全部已读直接写回，单条已读重新取）
  const notifications = read("src/modules/notifications/use-notifications.ts");
  assert.ok(notifications.includes("writeFaceHitUnreadCount(queryClient, userGuid, 0)"));
  assert.ok(notifications.includes("invalidateQueries({ queryKey: faceHitUnreadQueryKey(userGuid) })"));
}

console.log("face-hub.test.ts: ok");
