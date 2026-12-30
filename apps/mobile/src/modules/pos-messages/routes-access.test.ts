import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { POS_MESSAGES_PERMISSIONS, resolvePosMessagesAccess } from "./access";
import {
  buildPosMessageComposeHref,
  buildPosMessageDetailHref,
  firstParam,
  normalizePosMessageId,
  POS_MESSAGE_NOTIFICATION_TYPE_ACKNOWLEDGED,
  POS_MESSAGES_ROUTES,
  posMessageKeys,
} from "./routes";
import { IOS_REVIEW_EXCLUDED_ROUTE_NAMES } from "../ios-review/menu";
import { TAB_PATHS, getVisibleTabRouteNames } from "../navigation/default-route";
import { shouldHidePrimaryTabBar } from "../navigation/primary-navigation";
import { buildWorkbenchSections } from "../navigation/workbench";
import { getRoleMenuDefinitions } from "../identity-admin/role-menu-catalog";
import { buildAccess, PERMISSIONS } from "../../shared/utils/access";

const here = dirname(fileURLToPath(import.meta.url));
const mobileRoot = resolve(here, "../../..");
const repoRoot = resolve(mobileRoot, "../..");
const readJson = (path: string) => JSON.parse(readFileSync(resolve(mobileRoot, path), "utf8"));
const readText = (path: string) => readFileSync(resolve(mobileRoot, path), "utf8");
const readRepo = (path: string) => readFileSync(resolve(repoRoot, path), "utf8");
const CJK = /[一-鿿]/;

// ───────── 权限：看要 View；发送 / 撤回另看 Send（前提是能看）；未登录、iOS 审核离线会话一律不可用 ─────────
const has = (...codes: string[]) => (code: string) => codes.includes(code);
assert.deepEqual(POS_MESSAGES_PERMISSIONS, { view: "PosMessages.View", send: "PosMessages.Send" });
assert.deepEqual(PERMISSIONS.PosMessages, { View: "PosMessages.View", Send: "PosMessages.Send" }, "共用权限表里也登记了同样两个码");
assert.deepEqual(resolvePosMessagesAccess(true, has("PosMessages.View"), false), { canView: true, canSend: false });
assert.deepEqual(resolvePosMessagesAccess(true, has("PosMessages.View", "PosMessages.Send"), false), { canView: true, canSend: true });
assert.deepEqual(
  resolvePosMessagesAccess(true, has("PosMessages.Send"), false),
  { canView: false, canSend: false },
  "只有 Send 没有 View：列表、详情接口都读不了，整页按没有权限处理",
);
assert.deepEqual(resolvePosMessagesAccess(false, () => true, false), { canView: false, canSend: false }, "未登录不可用");
assert.deepEqual(resolvePosMessagesAccess(true, () => true, true), { canView: false, canSend: false }, "iOS 审核离线会话不可用");
assert.deepEqual(resolvePosMessagesAccess(true, has("PosSettings.View", "PosSettings.Manage"), false), { canView: false, canSend: false }, "收银端设置的权限不顺带收银屏消息");
// 生产上 Admin 角色名下没有授权行，靠角色名放行：用 buildAccess 的 hasPermission 判断。
for (const role of ["Admin", "管理员"]) {
  const access = buildAccess({ userGUID: "admin", userGuid: "admin", stores: [], username: "admin", email: "", storeNames: [], roleNames: [role], permissions: [] });
  assert.deepEqual(resolvePosMessagesAccess(true, access.hasPermission, false), { canView: true, canSend: true }, `${role} 没有授权行也能看、能发`);
}
assert.ok(
  readText("src/modules/pos-messages/hooks.ts").includes("useAuthStore((state) => state.access.hasPermission)"),
  "入口与按钮统一用 auth-store 里 buildAccess 的 hasPermission",
);
{
  // 与主后台接口的权限逐个对应（接口改了权限要同步 access.ts）。
  const controller = readRepo("services/backend/BlazorApp.Api/Controllers/React/PosMessagesController.cs");
  assert.ok(controller.includes('[Route("api/react/v1/pos-messages")]'), "接口前缀");
  const policyOf = (attribute: string) => {
    const index = controller.indexOf(attribute);
    assert.ok(index >= 0, `主后台没有 ${attribute}`);
    return /Permissions\.PosMessages\.(View|Send)/.exec(controller.slice(index, index + 200))?.[1];
  };
  for (const attribute of ['[HttpGet("stores")]', '[HttpGet("devices")]', '[HttpGet("")]', '[HttpGet("{id}")]']) assert.equal(policyOf(attribute), "View", attribute);
  for (const attribute of ['[HttpPost("upload-signature")]', '[HttpPost("")]', '[HttpPost("{id}/revoke")]']) assert.equal(policyOf(attribute), "Send", attribute);
}

// ───────── 路径、参数与缓存键 ─────────
assert.deepEqual(POS_MESSAGES_ROUTES, { home: "/pos-messages", compose: "/pos-messages/new", detail: "/pos-messages/detail" });
const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
assert.equal(buildPosMessageDetailHref(ID), `/pos-messages/detail?id=${ID}`);
assert.equal(buildPosMessageDetailHref("a/b c"), "/pos-messages/detail?id=a%2Fb%20c", "参数一律转义");
assert.equal(buildPosMessageComposeHref(), "/pos-messages/new");
assert.equal(buildPosMessageComposeHref(null), "/pos-messages/new");
assert.equal(buildPosMessageComposeHref(ID), `/pos-messages/new?from=${ID}`);
assert.equal(normalizePosMessageId(ID), ID);
assert.equal(normalizePosMessageId(` ${ID.toUpperCase()} `), ID, "去空白、转小写");
for (const bad of [undefined, null, 42, {}, "", "  ", ID.slice(1), `${ID}0`, ID.replace(/-/g, ""), `${ID.slice(0, 35)}g`, "../revoke", `${ID}/revoke`]) {
  assert.equal(normalizePosMessageId(bad), null, `${JSON.stringify(bad)} 不是合法消息编号`);
}
assert.equal(firstParam(["x", "y"]), "x");
assert.equal(firstParam(undefined), "");
assert.deepEqual(posMessageKeys.list("active").slice(0, 2), [...posMessageKeys.lists()], "发送 / 撤回后按前缀让两个页签的列表一起失效");
assert.deepEqual(posMessageKeys.list("ended"), ["pos-messages", "list", "ended"]);
for (const key of [posMessageKeys.stores(), posMessageKeys.devices("1013"), posMessageKeys.lists(), posMessageKeys.detail(ID)]) {
  assert.deepEqual(key.slice(0, 1), [...posMessageKeys.all]);
}
{
  // 通知类型与后端 AppNotificationTypes 一致（去向判定在 notifications/logic.ts 与 push/push-routing.ts，各自有测试）。
  assert.equal(POS_MESSAGE_NOTIFICATION_TYPE_ACKNOWLEDGED, "pos-message.acknowledged");
  const types = readRepo("services/backend/BlazorApp.Shared/Models/HBweb/AppNotification.cs");
  assert.ok(types.includes(`PosMessageAcknowledged = "${POS_MESSAGE_NOTIFICATION_TYPE_ACKNOWLEDGED}"`), "与后端通知类型一致");
  // 推送要带 messageId 才能直达详情：这个类型不能落进后端的敏感前缀（敏感类型的推送 data 只剩 notificationId 与 type）。
  const pushOptions = readRepo("services/backend/BlazorApp.Api/Features/Notifications/ExpoPushOptions.cs");
  const prefixes = /DefaultSensitiveTypePrefixes\s*=\s*\[([^\]]*)\]/.exec(pushOptions)?.[1] ?? "";
  const sensitive = [...prefixes.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  assert.ok(sensitive.length > 0, "读不到后端的敏感前缀表");
  assert.equal(sensitive.some((prefix) => POS_MESSAGE_NOTIFICATION_TYPE_ACKNOWLEDGED.startsWith(prefix)), false, "收银屏消息确认不是敏感类型，推送 data 带 messageId");
}

// ───────── 路由与菜单登记（移动端部分） ─────────
assert.equal(TAB_PATHS["pos-messages"], "/(shell)/pos-messages");
assert.ok(IOS_REVIEW_EXCLUDED_ROUTE_NAMES.includes("pos-messages" as never), "iOS 审核模式必须排除收银屏消息");
assert.equal(
  getVisibleTabRouteNames({ routeNames: ["pos-messages"], isDeviceMode: true }).includes("pos-messages"),
  false,
  "收银机设备模式不展示收银屏消息",
);
assert.equal(getVisibleTabRouteNames({ routeNames: ["pos-messages"], isDeviceMode: false }).includes("pos-messages"), true);
{
  // 工作台：与收银端设置同一组，紧跟其后。
  const sections = buildWorkbenchSections(["device-management", "pos-messages", "pos-settings"]);
  assert.equal(sections.length, 1, "与设备管理、收银端设置在同一个分组");
  assert.deepEqual(sections[0].items.map((item) => item.routeName), ["device-management", "pos-settings", "pos-messages"]);
  const entry = sections[0].items.find((item) => item.routeName === "pos-messages");
  assert.equal(entry?.icon, "bullhorn-outline");
  assert.equal(entry?.labelKey, "routes.posMessages");
}
{
  const definition = getRoleMenuDefinitions("zh").find((item) => item.platform === "mobile" && item.key === "pos-messages");
  assert.deepEqual(definition?.permissionCodes, ["PosMessages.View"]);
  assert.equal(definition?.title, "收银屏消息");
  assert.equal(getRoleMenuDefinitions("en").find((item) => item.platform === "mobile" && item.key === "pos-messages")?.title, "POS Screen Messages");
}
for (const file of ["_layout.tsx", "index.tsx", "new.tsx", "detail.tsx"]) {
  assert.ok(existsSync(resolve(mobileRoot, "app/(shell)/pos-messages", file)), `缺少路由文件 ${file}`);
}
assert.ok(readText("app/(shell)/pos-messages/_layout.tsx").includes('anchor: "index"'), "深链直达详情时，返回要能回到消息记录");
// 三个页面底部都是固定按钮，整个栈不显示全局底栏。
for (const path of Object.values(POS_MESSAGES_ROUTES)) assert.equal(shouldHidePrimaryTabBar(path), true, `${path} 不显示全局底栏`);

// 后端菜单与移动端登记同口径：路由名、标题键、图标、权限一致；紧跟 pos-settings。
{
  const navigation = readRepo("services/backend/BlazorApp.Api/Services/NavigationService.cs");
  const menu = navigation.slice(
    navigation.indexOf("private static readonly List<AppNavigationDefinition> FullAppMenu"),
    navigation.indexOf("private static readonly HashSet<string> DeviceBaseRouteNames"),
  );
  const start = menu.indexOf('RouteName = "pos-messages"');
  assert.ok(start >= 0, "后端 FullAppMenu 里没有 pos-messages");
  const block = menu.slice(start, menu.indexOf("new()", start));
  assert.ok(block.includes('TitleKey = "tabs.posMessages"'), "后端菜单标题键");
  assert.ok(block.includes('Icon = "bullhorn-outline"'), "后端菜单图标");
  assert.ok(block.includes("Permission = Permissions.PosMessages.View"), "后端菜单权限");
  const routeNames = [...menu.matchAll(/RouteName\s*=\s*"([^"]+)"/g)].map((match) => match[1]);
  assert.equal(routeNames[routeNames.indexOf("pos-messages") - 1], "pos-settings", "后端菜单里紧跟收银端设置");
  const deviceBase = navigation.slice(navigation.indexOf("private static readonly HashSet<string> DeviceBaseRouteNames"));
  assert.equal(deviceBase.slice(0, deviceBase.indexOf("};")).includes('"pos-messages"'), false, "设备会话的基础菜单里没有收银屏消息");
}

// ───────── 文案：入口名称；权限文案（中文与后端种子逐字一致）；posMessages 命名空间中英文一致 ─────────
assert.equal(readJson("src/locales/zh/common.json").tabs.posMessages, "收银屏消息");
assert.equal(readJson("src/locales/en/common.json").tabs.posMessages, "POS Screen Messages");
assert.equal(readJson("src/locales/zh/screens/workbench.json").routes.posMessages, "收银屏消息");
assert.equal(readJson("src/locales/en/screens/workbench.json").routes.posMessages, "POS Screen Messages");
{
  const seed = readRepo("services/backend/BlazorApp.Shared/Constants/PermissionSeedData.cs");
  for (const name of ["View", "Send"]) {
    const code = `PosMessages.${name}`;
    const row = new RegExp(`new\\(Permissions\\.PosMessages\\.${name}, "([^"]+)", "([^"]+)", "([^"]+)"\\)`).exec(seed);
    assert.ok(row, `种子数据里没有 ${code}`);
    assert.equal(row[2], "POS 管理", `${code} 的分类`);
    assert.deepEqual(readJson("src/locales/zh/accessPermissions.json").permissions[code], { name: row[1], description: row[3] });
    const english = readJson("src/locales/en/accessPermissions.json").permissions[code];
    assert.ok(english?.name && english.description && !CJK.test(english.name + english.description), `${code} 的英文文案`);
  }
}
assert.ok(readText("src/shared/i18n/i18n.ts").includes("posMessages: posMessagesZh"), "i18n 必须注册 posMessages 命名空间（中文）");
assert.ok(readText("src/shared/i18n/i18n.ts").includes("posMessages: posMessagesEn"), "i18n 必须注册 posMessages 命名空间（英文）");
assert.ok(readText("src/shared/i18n/i18n.ts").includes('"posMessages"'), "i18n ns 列表必须包含 posMessages");

type Tree = { [key: string]: string | Tree };
const leaves = (tree: Tree, prefix = ""): [string, string][] =>
  Object.entries(tree).flatMap(([key, value]) => (typeof value === "string" ? [[`${prefix}${key}`, value] as [string, string]] : leaves(value, `${prefix}${key}.`)));
const placeholders = (text: string) => Array.from(text.matchAll(/\{\{(\w+)\}\}/g), (match) => match[1]).sort().join(",");
const zh = readJson("src/locales/zh/screens/posMessages.json") as Tree;
const en = readJson("src/locales/en/screens/posMessages.json") as Tree;
const zhLeaves = new Map(leaves(zh));
const enLeaves = new Map(leaves(en));
assert.deepEqual([...zhLeaves.keys()].sort(), [...enLeaves.keys()].sort(), "posMessages 中英文键必须一致");
for (const [key, value] of zhLeaves) {
  const other = enLeaves.get(key) as string;
  assert.ok(value.trim() && other.trim(), `${key} 不能是空文案`);
  assert.equal(placeholders(value), placeholders(other), `${key} 的插值参数中英文不一致`);
  assert.equal(CJK.test(other), false, `英文 ${key} 里含有中文`);
  // 术语：分店叫 Store、员工叫 staff；澳式拼写。
  assert.equal(/\b(branch|branches|people|employee|employees)\b/i.test(other), false, `英文 ${key} 用了不该用的词：${other}`);
  assert.equal(/\b(minimiz|recogniz|organiz|color\b|center\b|cancel(ed|ing)\b)/i.test(other), false, `英文 ${key} 不是澳式拼写：${other}`);
}
assert.equal(zhLeaves.get("title"), "收银屏消息");
assert.equal(enLeaves.get("title"), "POS Screen Messages");
// 设计图上的关键文案逐字核对。
assert.equal(zhLeaves.get("compose.sendTo_other"), "发送到 {{count}} 台设备");
assert.equal(enLeaves.get("compose.sendTo_one"), "Send to {{count}} device");
assert.equal(enLeaves.get("compose.sendTo_other"), "Send to {{count}} devices");
assert.equal(zhLeaves.get("tags.acked"), "已确认 {{acked}} / {{total}}");
assert.equal(zhLeaves.get("receipt.parts.ended.acked"), "{{heartbeat}}；已有人确认，上线后不再显示");
assert.equal(zhLeaves.get("compose.bodyHint"), "收银屏上用大字显示，建议 3 行以内");
assert.equal(zhLeaves.get("compose.urgentHint"), "没确认前每分钟响一次提示音");

// 代码里用到的每个文案键，语言包里都要有（漏键会直接把键名显示在界面上）。
{
  const moduleDir = "src/modules/pos-messages";
  const sources = ["logic.ts", "ui.tsx", "errors.ts", "list-screen.tsx", "detail-screen.tsx", "compose-screen.tsx"].map((file) => readText(`${moduleDir}/${file}`));
  const used = new Set<string>();
  for (const source of sources) {
    // t("a.b") / tr("a.b") / key: "a.b" / labelKey: "a.b" 以及 "posMessages:a.b"
    for (const match of source.matchAll(/(?:\bt\(|\btr\(|[kK]ey:\s*)\s*"((?:posMessages:)?[a-zA-Z0-9]+(?:\.[a-zA-Z0-9_]+)+)"/g)) used.add(match[1].replace(/^posMessages:/, ""));
    for (const match of source.matchAll(/"posMessages:([a-zA-Z0-9]+(?:\.[a-zA-Z0-9_]+)*)"/g)) used.add(match[1]);
  }
  assert.ok(used.size >= 60, `从源码里只找到 ${used.size} 个文案键，提取规则可能失效`);
  const hasKey = (key: string) => zhLeaves.has(key) || zhLeaves.has(`${key}_one`);
  const missing = [...used].filter((key) => !key.startsWith("common:") && !hasKey(key)).sort();
  assert.deepEqual(missing, [], "源码用到但语言包里没有的文案键");
}

// ───────── 源码契约 ─────────
{
  const moduleDir = "src/modules/pos-messages";
  const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  for (const file of ["ui.tsx", "list-screen.tsx", "detail-screen.tsx", "compose-screen.tsx"]) {
    const offending = stripComments(readText(`${moduleDir}/${file}`)).split("\n").find((line) => CJK.test(line));
    assert.equal(offending, undefined, `${file} 硬编码了中文：${offending?.trim()}`);
  }
  const compose = readText(`${moduleDir}/compose-screen.tsx`);
  assert.ok(compose.includes("createRuntimeClientRequestIdHolder"), "发送用 clientRequestId 防重复");
  assert.ok(
    compose.lastIndexOf("requestIdHolder.rotate()") > compose.indexOf("await sendPosMessage("),
    "发送成功后换新的 clientRequestId：原样重试用同一个",
  );
  assert.ok(
    compose.includes("attemptedSignatureRef.current !== signature) requestIdHolder.rotate()")
      && compose.indexOf("attemptedSignatureRef.current !== signature") < compose.indexOf("await sendPosMessage("),
    "失败后改了内容再发要先换新的 clientRequestId，改过的内容才不会被服务端当成重复提交丢掉",
  );
  assert.ok(compose.includes("usePreventRemove"), "写了内容再返回要先确认");
  assert.ok(compose.includes("POS_MESSAGE_MAX_IMAGES"), "图片张数上限用同一个常量");
  const detail = readText(`${moduleDir}/detail-screen.tsx`);
  assert.ok(detail.indexOf("Alert.alert(") >= 0 && detail.indexOf("Alert.alert(") < detail.indexOf("revoke.mutate"), "撤回前必须二次确认");
  assert.ok(detail.includes("canRevoke"), "撤回按钮以服务端的 canRevoke 为准");
  const hooks = readText(`${moduleDir}/hooks.ts`);
  assert.ok(hooks.includes("POS_MESSAGE_DETAIL_REFRESH_MS") && hooks.includes("focused"), "详情只在聚焦且消息没结束时自动刷新");
  // 复用现金模块的上传，但现金模块自己的文件不改：本模块只引用。
  const upload = readText(`${moduleDir}/photo-upload.ts`);
  assert.ok(upload.includes('from "../store-cash/photo-upload"'), "复用现金模块的单张上传流程");
  assert.ok(readText(`${moduleDir}/api.ts`).includes('path("upload-signature")'), "签名接口是收银屏消息自己的");
}

console.log("routes-access.test.ts: ok");
