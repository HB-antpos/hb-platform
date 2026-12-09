import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEVICE_AGENT_PERMISSIONS, resolveDeviceAgentAccess } from "./access";
import {
  buildDeviceAgentDetailHref,
  buildDeviceAgentListHref,
  buildDeviceAgentPolicyCategoryHref,
  buildDeviceManagementHref,
  DEFAULT_DEVICE_AGENT_DETAIL_TAB,
  DEVICE_AGENT_DETAIL_TABS,
  DEVICE_AGENT_LOST_NOTIFICATION_TYPES,
  DEVICE_AGENT_NOTIFICATION_TYPE_BATTERY_ALERT,
  DEVICE_AGENT_NOTIFICATION_TYPE_BATTERY_DAILY,
  DEVICE_AGENT_ROUTES,
  deviceAgentKeys,
  firstParam,
  normalizeDeviceAgentDeviceId,
  parseDeviceAgentDetailTab,
} from "./routes";
import { IOS_REVIEW_EXCLUDED_ROUTE_NAMES } from "../ios-review/menu";
import { TAB_PATHS, getVisibleTabRouteNames } from "../navigation/default-route";
import { buildWorkbenchSections } from "../navigation/workbench";
import { getRoleMenuDefinitions } from "../identity-admin/role-menu-catalog";
import { buildAccess } from "../../shared/utils/access";

const here = dirname(fileURLToPath(import.meta.url));
const mobileRoot = resolve(here, "../../..");
const repoRoot = resolve(mobileRoot, "../..");
const readJson = (path: string) => JSON.parse(readFileSync(resolve(mobileRoot, path), "utf8"));
const readText = (path: string) => readFileSync(resolve(mobileRoot, path), "utf8");

// ───────── 权限：按接口逐个对应；前提都是能看列表（View）；审核模式 / 未登录一律不可用 ─────────
const has = (...codes: string[]) => (code: string) => codes.includes(code);
assert.deepEqual(DEVICE_AGENT_PERMISSIONS, {
  view: "DeviceRegistration.View",
  manage: "DeviceRegistration.Manage",
  viewLocation: "DeviceRegistration.DeviceAgent.ViewLocation",
  findDevice: "DeviceRegistration.DeviceAgent.FindDevice",
  resetLockPassword: "DeviceRegistration.DeviceAgent.ResetLockPassword",
  takePhoto: "DeviceRegistration.DeviceAgent.TakePhoto",
  viewPhoto: "DeviceRegistration.DeviceAgent.ViewPhoto",
  lostMode: "DeviceRegistration.DeviceAgent.LostMode",
  viewLostPin: "DeviceRegistration.DeviceAgent.ViewLostPin",
});
const ALL_DEVICE_AGENT_ACCESS = {
  canView: true,
  canViewLocation: true,
  canFindDevice: true,
  canResetLockPassword: true,
  canCreateUnlockCode: true,
  canCreateEnrollmentToken: true,
  canSetKioskOverride: true,
  canEditPolicy: true,
  canTakePhoto: true,
  canViewPhoto: true,
  canManageLost: true,
  canViewLostPin: true,
};
assert.deepEqual(resolveDeviceAgentAccess(true, has("DeviceRegistration.View"), false), {
  canView: true,
  canViewLocation: false,
  canFindDevice: false,
  canResetLockPassword: false,
  canCreateUnlockCode: false,
  canCreateEnrollmentToken: false,
  canSetKioskOverride: false,
  canEditPolicy: false,
  canTakePhoto: false,
  canViewPhoto: false,
  canManageLost: false,
  canViewLostPin: false,
});
assert.deepEqual(
  resolveDeviceAgentAccess(
    true,
    has(
      "DeviceRegistration.View",
      "DeviceRegistration.Manage",
      "DeviceRegistration.DeviceAgent.ViewLocation",
      "DeviceRegistration.DeviceAgent.FindDevice",
      "DeviceRegistration.DeviceAgent.ResetLockPassword",
      "DeviceRegistration.DeviceAgent.TakePhoto",
      "DeviceRegistration.DeviceAgent.ViewPhoto",
      "DeviceRegistration.DeviceAgent.LostMode",
      "DeviceRegistration.DeviceAgent.ViewLostPin",
    ),
    false,
  ),
  ALL_DEVICE_AGENT_ACCESS,
);
{
  // 拍照与看照片分开授权：能拍不等于能看，能看不等于能拍；都要先能看列表。
  const takeOnly = resolveDeviceAgentAccess(true, has("DeviceRegistration.View", "DeviceRegistration.DeviceAgent.TakePhoto"), false);
  assert.equal(takeOnly.canTakePhoto, true);
  assert.equal(takeOnly.canViewPhoto, false);
  assert.equal(takeOnly.canFindDevice, false, "拍照权限不顺带定位 / 响铃");
  const viewOnly = resolveDeviceAgentAccess(true, has("DeviceRegistration.View", "DeviceRegistration.DeviceAgent.ViewPhoto"), false);
  assert.equal(viewOnly.canViewPhoto, true);
  assert.equal(viewOnly.canTakePhoto, false);
  const noView = resolveDeviceAgentAccess(true, has("DeviceRegistration.DeviceAgent.TakePhoto", "DeviceRegistration.DeviceAgent.ViewPhoto"), false);
  assert.equal(noView.canTakePhoto || noView.canViewPhoto, false, "没有 View 拍照、看照片都用不上");
  assert.equal(resolveDeviceAgentAccess(true, () => true, true).canViewPhoto, false, "iOS 审核离线会话不可用");
}
{
  // 标记丢失与看解锁 PIN 分开授权：能标记不等于能看 PIN；都不顺带看位置、拍照；都要先能看列表。
  const lostOnly = resolveDeviceAgentAccess(true, has("DeviceRegistration.View", "DeviceRegistration.DeviceAgent.LostMode"), false);
  assert.equal(lostOnly.canManageLost, true);
  assert.equal(lostOnly.canViewLostPin || lostOnly.canViewLocation || lostOnly.canTakePhoto, false);
  const pinOnly = resolveDeviceAgentAccess(true, has("DeviceRegistration.View", "DeviceRegistration.DeviceAgent.ViewLostPin"), false);
  assert.equal(pinOnly.canViewLostPin, true);
  assert.equal(pinOnly.canManageLost, false);
  const noView = resolveDeviceAgentAccess(true, has("DeviceRegistration.DeviceAgent.LostMode", "DeviceRegistration.DeviceAgent.ViewLostPin"), false);
  assert.equal(noView.canManageLost || noView.canViewLostPin, false, "没有 View 拿不到设备编号，用不上");
  const review = resolveDeviceAgentAccess(true, () => true, true);
  assert.equal(review.canManageLost || review.canViewLostPin, false, "iOS 审核离线会话不可用");
}
{
  // 本机锁机设置：改要 Manage（与应答码同一个码，判定完全相同），看随设备列表返回（View）；不新增权限码。
  const manage = resolveDeviceAgentAccess(true, has("DeviceRegistration.View", "DeviceRegistration.Manage"), false);
  assert.equal(manage.canSetKioskOverride, true);
  assert.equal(manage.canCreateUnlockCode, true);
  assert.equal(manage.canResetLockPassword || manage.canFindDevice || manage.canTakePhoto, false, "Manage 不顺带别的设备管家权限");
  const matrix = [
    [],
    ["DeviceRegistration.View"],
    ["DeviceRegistration.Manage"],
    ["DeviceRegistration.View", "DeviceRegistration.Manage"],
    ["DeviceRegistration.View", "DeviceRegistration.DeviceAgent.ResetLockPassword", "DeviceRegistration.DeviceAgent.FindDevice"],
  ];
  for (const codes of matrix) {
    for (const [isAuthenticated, isReview] of [[true, false], [false, false], [true, true]] as const) {
      const access = resolveDeviceAgentAccess(isAuthenticated, has(...codes), isReview);
      assert.equal(access.canSetKioskOverride, access.canCreateUnlockCode, `canSetKioskOverride 判定同 canCreateUnlockCode：${codes.join(",")}`);
    }
  }
  assert.equal(
    resolveDeviceAgentAccess(true, has("DeviceRegistration.Manage"), false).canSetKioskOverride,
    false,
    "没有 View 拿不到设备编号，改不了",
  );
  assert.equal(resolveDeviceAgentAccess(true, () => true, true).canSetKioskOverride, false, "iOS 审核离线会话不可用");
}
{
  // 策略：看要 View，改要 Manage（主后台 PUT policy 同一个码），不新增权限码；只有 View 时策略页只读。
  assert.equal(resolveDeviceAgentAccess(true, has("DeviceRegistration.View"), false).canEditPolicy, false);
  assert.equal(resolveDeviceAgentAccess(true, has("DeviceRegistration.View", "DeviceRegistration.Manage"), false).canEditPolicy, true);
  assert.equal(resolveDeviceAgentAccess(true, has("DeviceRegistration.Manage"), false).canEditPolicy, false, "没有 View 读不到策略，也改不了");
  assert.equal(resolveDeviceAgentAccess(true, () => true, true).canEditPolicy, false, "iOS 审核离线会话不可用");
  const controller = readFileSync(
    resolve(repoRoot, "services/backend/BlazorApp.Api/Controllers/DeviceAgentAdminController.cs"),
    "utf8",
  );
  assert.ok(/\[HttpGet\("policy"\)\]\s*\[Authorize\(Policy = Permissions\.DeviceRegistration\.View\)\]/.test(controller), "主后台看策略仍是 View");
  assert.ok(/\[HttpPut\("policy"\)\]\s*\[Authorize\(Policy = Permissions\.DeviceRegistration\.Manage\)\]/.test(controller), "主后台改策略仍是 Manage");
}
{
  // 开通新平板（生成开通码）：要 View + Manage，与主后台 POST enrollment-tokens 同一个码；不新增权限码。
  assert.equal(resolveDeviceAgentAccess(true, has("DeviceRegistration.View", "DeviceRegistration.Manage"), false).canCreateEnrollmentToken, true);
  assert.equal(resolveDeviceAgentAccess(true, has("DeviceRegistration.View"), false).canCreateEnrollmentToken, false, "只能看列表的店长看不到入口");
  assert.equal(resolveDeviceAgentAccess(true, has("DeviceRegistration.Manage"), false).canCreateEnrollmentToken, false, "没有 View 进不了设备管家");
  assert.equal(resolveDeviceAgentAccess(false, () => true, false).canCreateEnrollmentToken, false, "没登录不可用");
  assert.equal(resolveDeviceAgentAccess(true, () => true, true).canCreateEnrollmentToken, false, "iOS 审核离线会话不可用");
  const controller = readFileSync(
    resolve(repoRoot, "services/backend/BlazorApp.Api/Controllers/DeviceAgentAdminController.cs"),
    "utf8",
  );
  assert.ok(
    /\[HttpPost\("enrollment-tokens"\)\]\s*\[Authorize\(Policy = Permissions\.DeviceRegistration\.Manage\)\]/.test(controller),
    "主后台生成开通码仍是 Manage",
  );
  assert.equal(DEVICE_AGENT_ROUTES.enroll, "/device-agent/enroll");
  assert.ok(existsSync(resolve(mobileRoot, "app/(shell)/device-agent/enroll.tsx")), "开通页有对应路由文件");
}
{
  // 只有位置权限、没有下指令权限：看得到位置，按钮不显示（设计稿：两个权限分开）。
  const locationOnly = resolveDeviceAgentAccess(true, has("DeviceRegistration.View", "DeviceRegistration.DeviceAgent.ViewLocation"), false);
  assert.equal(locationOnly.canViewLocation, true);
  assert.equal(locationOnly.canFindDevice, false);
}
assert.equal(
  resolveDeviceAgentAccess(true, has("DeviceRegistration.DeviceAgent.FindDevice", "DeviceRegistration.Manage"), false).canFindDevice,
  false,
  "没有 View 拿不到设备编号，其余权限都用不上",
);
assert.equal(
  resolveDeviceAgentAccess(true, has("DeviceRegistration.ActivationCodes.Manage"), false).canView,
  false,
  "菜单把开通码权限当作 View 的等价，但列表接口只认 View：页面按 View 本身判断",
);
assert.equal(resolveDeviceAgentAccess(false, has("DeviceRegistration.View"), false).canView, false, "未登录不可用");
assert.equal(resolveDeviceAgentAccess(true, () => true, true).canFindDevice, false, "iOS 审核离线会话不可用");
// 生产上 Admin 角色名下没有任何授权行，靠角色名放行：用 buildAccess 的 hasPermission 判断，管理员要看到全部按钮。
for (const role of ["Admin", "管理员", "SuperAdmin", "超级管理员"]) {
  const access = buildAccess({
    userGUID: "admin",
    userGuid: "admin",
    stores: [],
    username: "admin",
    email: "",
    storeNames: [],
    roleNames: [role],
    permissions: [],
  });
  assert.deepEqual(
    resolveDeviceAgentAccess(true, access.hasPermission, false),
    ALL_DEVICE_AGENT_ACCESS,
    `${role} 没有授权行也要看到设备管家全部按钮（含拍照、看照片：方案拍板第 4 条照现状接受）`,
  );
}
{
  const storeManager = buildAccess({
    userGUID: "manager",
    userGuid: "manager",
    stores: [],
    username: "manager",
    email: "",
    storeNames: [],
    roleNames: ["StoreManager"],
    permissions: ["DeviceRegistration.View", "DeviceRegistration.DeviceAgent.ViewLocation"],
  });
  assert.deepEqual(
    resolveDeviceAgentAccess(true, storeManager.hasPermission, false),
    {
      canView: true,
      canViewLocation: true,
      canFindDevice: false,
      canResetLockPassword: false,
      canCreateUnlockCode: false,
      canCreateEnrollmentToken: false,
      canSetKioskOverride: false,
      canEditPolicy: false,
      canTakePhoto: false,
      canViewPhoto: false,
      canManageLost: false,
      canViewLostPin: false,
    },
    "非管理员按授权行逐项判断",
  );
}
assert.ok(
  readText("src/modules/device-agent/hooks.ts").includes("useAuthStore((state) => state.access.hasPermission)"),
  "入口与按钮统一用 auth-store 里 buildAccess 的 hasPermission，不自己比对 permissions 列表",
);

// ───────── 路径与缓存键 ─────────
assert.equal(buildDeviceAgentDetailHref("a/b c"), "/device-agent/detail?deviceId=a%2Fb%20c");
// 电池：收件箱点电池告警带 tab=battery；列表的「电池异常」筛选用 filter=battery
assert.equal(buildDeviceAgentDetailHref("d-1", "battery"), "/device-agent/detail?deviceId=d-1&tab=battery");
assert.equal(buildDeviceAgentListHref(), "/device-agent");
assert.equal(buildDeviceAgentListHref("battery"), "/device-agent?filter=battery");
assert.equal(buildDeviceAgentPolicyCategoryHref("findDevice"), "/device-agent/policy/findDevice");
assert.equal(buildDeviceManagementHref("POS_1042 0713&x"), "/device-management?keyword=POS_1042%200713%26x");
assert.equal(parseDeviceAgentDetailTab(undefined), "find", "缺 tab 参数退回默认页签");
assert.equal(parseDeviceAgentDetailTab("Battery"), "find", "大小写不同不认");
{
  // 电池通知类型与后端 AppNotificationTypes 一致（去向判定在 notifications/logic.ts 与 push/push-routing.ts，各自有测试）
  const types = readFileSync(resolve(repoRoot, "services/backend/BlazorApp.Shared/Models/HBweb/AppNotification.cs"), "utf8");
  assert.equal(DEVICE_AGENT_NOTIFICATION_TYPE_BATTERY_ALERT, "device-agent.battery-alert");
  assert.equal(DEVICE_AGENT_NOTIFICATION_TYPE_BATTERY_DAILY, "device-agent.battery-daily");
  assert.ok(types.includes(`DeviceAgentBatteryAlert = "${DEVICE_AGENT_NOTIFICATION_TYPE_BATTERY_ALERT}"`), "与后端电池告警类型一致");
  assert.ok(types.includes(`DeviceAgentBatteryDaily = "${DEVICE_AGENT_NOTIFICATION_TYPE_BATTERY_DAILY}"`), "与后端电池汇总类型一致");
  // 丢失模式三种通知：锁好了、重新联网、自动拍的照片传回来了
  assert.deepEqual([...DEVICE_AGENT_LOST_NOTIFICATION_TYPES], ["device-agent.lost-locked", "device-agent.lost-reconnected", "device-agent.lost-photo-uploaded"]);
  for (const type of DEVICE_AGENT_LOST_NOTIFICATION_TYPES) assert.ok(types.includes(`"${type}"`), `后端没有通知类型 ${type}`);
}
// 可选 tab：不传时地址与原来完全一样（列表页点进来照旧停在默认页签），传了才追加
assert.equal(buildDeviceAgentDetailHref("a/b c", undefined), "/device-agent/detail?deviceId=a%2Fb%20c");
assert.equal(buildDeviceAgentDetailHref("d-1", "find"), "/device-agent/detail?deviceId=d-1&tab=find");
assert.equal(buildDeviceAgentDetailHref("d-1", "commands"), "/device-agent/detail?deviceId=d-1&tab=commands");
assert.deepEqual([...DEVICE_AGENT_DETAIL_TABS], ["find", "status", "battery", "lock", "commands"], "页签顺序即页面顺序，电池放在状态之后");
assert.equal(DEFAULT_DEVICE_AGENT_DETAIL_TAB, "find", "默认停在查找设备（远程照片也在这一页）");
for (const tab of DEVICE_AGENT_DETAIL_TABS) assert.equal(parseDeviceAgentDetailTab(tab), tab);
for (const bad of ["", "FIND", "photos", " find", "find ", "toString", "__proto__"]) {
  assert.equal(parseDeviceAgentDetailTab(bad), "find", `tab=${JSON.stringify(bad)} 退回默认页签`);
}
{
  // 详情页的初始页签取自 tab 参数（只在进入时取一次），没有就是默认页签
  const detail = readText("src/modules/device-agent/detail-screen.tsx");
  assert.ok(detail.includes("useState<DetailTab>(() => parseDeviceAgentDetailTab(firstParam(params.tab)))"), "详情页按 tab 参数决定初始页签");
  assert.ok(detail.includes("const TABS: readonly DetailTab[] = DEVICE_AGENT_DETAIL_TABS;"), "详情页的页签与路由白名单同一份");
}
// 设备编号：与主后台 DeviceAgentCredentials.IsDeviceIdShapeValid 同口径（32 位小写十六进制；查询前 Trim + 转小写）
{
  const id = "0123456789abcdef0123456789abcdef";
  assert.equal(normalizeDeviceAgentDeviceId(id), id);
  assert.equal(normalizeDeviceAgentDeviceId(` ${id.toUpperCase()} `), id, "去空白、转小写");
  for (const bad of [undefined, null, 42, {}, "", "  ", id.slice(1), `${id}0`, `${id.slice(0, 31)}g`, "01234567-89ab-cdef-0123-456789abcdef", "../x", "HB-1042"]) {
    assert.equal(normalizeDeviceAgentDeviceId(bad), null, `${JSON.stringify(bad)} 不是合法设备编号`);
  }
  const support = readFileSync(resolve(repoRoot, "services/backend/BlazorApp.Api/Services/DeviceAgent/DeviceAgentSupport.cs"), "utf8");
  assert.ok(support.includes('Guid.NewGuid().ToString("N")'), "主后台设备编号仍是 Guid N 格式（改了要同步 normalizeDeviceAgentDeviceId）");
  assert.ok(support.includes("deviceId is { Length: 32 }"), "主后台设备编号仍是 32 位（改了要同步 normalizeDeviceAgentDeviceId）");
}
assert.equal(firstParam(["x", "y"]), "x");
assert.equal(firstParam(undefined), "");
assert.deepEqual(deviceAgentKeys.locations("d-1", 7).slice(0, 3), [...deviceAgentKeys.all, "locations", "d-1"], "刷新按前缀让这台的位置记录失效");
assert.deepEqual(deviceAgentKeys.photos("d-1", 30).slice(0, 3), [...deviceAgentKeys.all, "photos", "d-1"], "刷新、拍照后按前缀让这台的照片列表失效");
assert.ok(
  readText("src/modules/device-agent/detail-screen.tsx").includes('queryKey: [...deviceAgentKeys.all, "photos", deviceId]'),
  "详情页刷新要连照片列表一起重读",
);
for (const key of [deviceAgentKeys.lostCase("d-1", 42), deviceAgentKeys.lostTrack("d-1", 42)]) {
  assert.deepEqual(key.slice(0, 3), [...deviceAgentKeys.all, "lost", "d-1"], "刷新、操作后按前缀让这台的案件和轨迹失效");
}
assert.ok(
  readText("src/modules/device-agent/detail-screen.tsx").includes('queryKey: [...deviceAgentKeys.all, "lost", deviceId]'),
  "详情页刷新要连丢失案件一起重读",
);
assert.ok(!Object.keys(deviceAgentKeys).some((name) => /pin/i.test(name)), "解锁 PIN 没有查询键：不进查询缓存");

// ───────── 路由与菜单登记（移动端部分） ─────────
assert.equal(TAB_PATHS["device-agent"], "/(shell)/device-agent");
assert.ok(IOS_REVIEW_EXCLUDED_ROUTE_NAMES.includes("device-agent" as never), "iOS 审核模式必须排除设备管家");
assert.equal(
  getVisibleTabRouteNames({ routeNames: ["device-agent"], isDeviceMode: true }).includes("device-agent"),
  false,
  "收银机设备模式不展示设备管家",
);
assert.equal(getVisibleTabRouteNames({ routeNames: ["device-agent"], isDeviceMode: false }).includes("device-agent"), true);
{
  // 工作台：「人员与管理」分组里紧跟设备管理。
  const sections = buildWorkbenchSections(["device-management", "device-agent", "pos-settings"]);
  const items = sections.flatMap((section) => section.items);
  assert.deepEqual(items.map((item) => item.routeName), ["device-management", "device-agent", "pos-settings"]);
  const entry = items.find((item) => item.routeName === "device-agent");
  assert.equal(entry?.icon, "cellphone-lock");
  assert.equal(entry?.labelKey, "routes.deviceAgent");
}
assert.deepEqual(
  getRoleMenuDefinitions("zh").find((item) => item.platform === "mobile" && item.key === "device-agent")?.permissionCodes,
  ["DeviceRegistration.View"],
);
for (const file of ["_layout.tsx", "index.tsx", "detail.tsx", "policy/_layout.tsx", "policy/index.tsx", "policy/[category].tsx"]) {
  assert.ok(existsSync(resolve(mobileRoot, "app/(shell)/device-agent", file)), `缺少路由文件 ${file}`);
}

// 后端菜单与移动端登记同口径：路由名、标题键、图标、权限一致。
{
  const navigation = readFileSync(resolve(repoRoot, "services/backend/BlazorApp.Api/Services/NavigationService.cs"), "utf8");
  const block = navigation.slice(navigation.indexOf('RouteName = "device-agent"'), navigation.indexOf('RouteName = "device-agent"') + 300);
  assert.ok(block.includes('TitleKey = "tabs.deviceAgent"'), "后端菜单标题键");
  assert.ok(block.includes('Icon = "cellphone-lock"'), "后端菜单图标");
  assert.ok(block.includes("Permission = Permissions.DeviceRegistration.View"), "后端菜单权限");
}

// ───────── 文案：入口名称；deviceAgent 命名空间中英文键完全一致；与网页端共用的文案逐字一致 ─────────
assert.equal(readJson("src/locales/zh/common.json").tabs.deviceAgent, "设备管家");
assert.equal(readJson("src/locales/en/common.json").tabs.deviceAgent, "Device Agent");
assert.equal(readJson("src/locales/zh/screens/workbench.json").routes.deviceAgent, "设备管家");
assert.equal(readJson("src/locales/en/screens/workbench.json").routes.deviceAgent, "Device Agent");
{
  const flatten = (value: unknown, prefix = ""): string[] =>
    value && typeof value === "object"
      ? Object.entries(value as Record<string, unknown>).flatMap(([key, child]) => flatten(child, prefix ? `${prefix}.${key}` : key))
      : [prefix];
  const zh = readJson("src/locales/zh/screens/deviceAgent.json");
  const en = readJson("src/locales/en/screens/deviceAgent.json");
  assert.deepEqual(flatten(zh).sort(), flatten(en).sort(), "deviceAgent 中英文键必须一致");

  // 响铃确认、重置锁屏密码确认、错误提示等要与网页端逐字一致（改网页那边要同步这里）。
  for (const language of ["zh", "en"] as const) {
    const web = JSON.parse(readFileSync(resolve(repoRoot, `apps/web/src/pages/PosAdmin/DeviceAgent/deviceAgentMessages.${language}.json`), "utf8"));
    const mobile = language === "zh" ? zh : en;
    for (const group of ["findDevice", "lockReset", "unlock", "kiosk", "errors", "status", "statusHint", "age"]) {
      assert.deepEqual(mobile[group], web.deviceAgent[group], `${language} 的 ${group} 文案与网页端不一致`);
    }
  }
}
assert.ok(readText("src/shared/i18n/i18n.ts").includes("deviceAgent: deviceAgentZh"), "i18n 必须注册 deviceAgent 命名空间");

// 新权限码「接收受管平板电池提醒」：名称 / 描述与主后台种子数据逐字一致（中文），英文不含中文。
{
  const code = "DeviceRegistration.DeviceAgent.BatteryAlert";
  assert.deepEqual(readJson("src/locales/zh/accessPermissions.json").permissions[code], {
    name: "接收受管平板电池提醒",
    description: "移动端推送与通知中心 - 接收受管安卓平板的电池异常每日汇总与告警推送（只发总部，默认不授给任何角色）",
  });
  assert.deepEqual(readJson("src/locales/en/accessPermissions.json").permissions[code], {
    name: "Receive managed tablet battery alerts",
    description: "Receive the daily summary and urgent push alerts about managed Android tablet batteries (Device agent).",
  });
}
// 丢失模式两个新权限码：中文名称 / 描述与主后台种子数据逐字一致，英文不含中文。
for (const name of ["LostMode", "ViewLostPin"]) {
  const code = `DeviceRegistration.DeviceAgent.${name}`;
  const seed = readFileSync(resolve(repoRoot, "services/backend/BlazorApp.Shared/Constants/PermissionSeedData.cs"), "utf8");
  const row = new RegExp(`new\\(Permissions\\.DeviceRegistration\\.DeviceAgent\\.${name}, "([^"]+)", "[^"]+", "([^"]+)"\\)`).exec(seed);
  assert.ok(row, `种子数据里没有 ${code}`);
  assert.deepEqual(readJson("src/locales/zh/accessPermissions.json").permissions[code], { name: row[1], description: row[2] });
  const english = readJson("src/locales/en/accessPermissions.json").permissions[code];
  assert.ok(english.name && english.description && !/[\u4e00-\u9fff]/.test(english.name + english.description), `${code} 的英文文案`);
}
assert.ok(readText("src/shared/i18n/i18n.ts").includes('"deviceAgent"'), "i18n ns 列表必须包含 deviceAgent");

// ───────── 源码契约：只走 OTA 能带上的依赖；响铃、重置锁屏密码先确认；应答码不进缓存 ─────────
{
  const moduleDir = "src/modules/device-agent";
  const sources = [
    "list-screen.tsx",
    "detail-screen.tsx",
    "find-device-tab.tsx",
    "osm-map.tsx",
    "lock-tab.tsx",
    "unlock-code-sheet.tsx",
    "status-tab.tsx",
    "battery-tab.tsx",
    "commands-tab.tsx",
    "ui.tsx",
    "photo-sheet.tsx",
    "photo-section.tsx",
    "kiosk-override-sheet.tsx",
    "location-parts.tsx",
    "lost-section.tsx",
    "lost-mark-sheet.tsx",
    "lost-case-sheets.tsx",
    "lost-pin-sheet.tsx",
    "lost-form.tsx",
    "policy-entry.tsx",
    "policy-shell.tsx",
    "policy-draft.tsx",
    "policy-hooks.ts",
    "policy-overview-screen.tsx",
    "policy-category-screen.tsx",
    "policy-category-forms.tsx",
    "policy-ui.tsx",
    "policy-sheet-parts.tsx",
    "policy-choice-sheets.tsx",
    "policy-value-sheets.tsx",
    "policy-save-sheets.tsx",
  ]
    .map((file) => readText(`${moduleDir}/${file}`))
    .join("\n");
  const imported = [...sources.matchAll(/from "([^"]+)"/g)]
    .map((match) => match[1])
    .filter((name) => !name.startsWith(".") && !name.startsWith("@/"));
  const allowed = new Set([
    "react",
    "react-native",
    "react-native-paper",
    "react-native-safe-area-context",
    "expo-router",
    // 旧线（SDK 54）没有 expo-router/react-navigation，离开守卫从 @react-navigation/native 引（旧线已有依赖）。
    "@react-navigation/native",
    "expo-linking",
    "expo-clipboard",
    "@tanstack/react-query",
  ]);
  for (const name of imported) {
    assert.ok(allowed.has(name), `设备管家页面不能引入新的原生依赖：${name}`);
  }
  const packageJson = readJson("package.json");
  for (const name of ["expo-linking", "expo-clipboard"]) {
    assert.ok(packageJson.dependencies[name], `${name} 必须已在员工 App 依赖里（已有原生模块，才能走 OTA）`);
  }

  const find = readText(`${moduleDir}/find-device-tab.tsx`);
  assert.ok(/confirmRing[\s\S]*Alert\.alert[\s\S]*ringConfirmTitle/.test(find), "响铃前必须弹确认");
  assert.ok(find.includes('action === "ring" ? confirmRing()'), "响铃按钮只能打开确认，不能直接下指令");
  const lock = readText(`${moduleDir}/lock-tab.tsx`);
  assert.ok(/confirmReset[\s\S]*if \(blocker\)[\s\S]*Alert\.alert[\s\S]*confirmTitle/.test(lock), "重置锁屏密码先过前置检查再确认");
  // 本机锁机设置：有 Manage 且平板没吊销才给入口；保存按钮只打开确认，确认后才提交；改完写回设备缓存，失败重读列表。
  assert.ok(lock.includes("const canEditOverride = access.canSetKioskOverride && !revoked;"), "已吊销的平板不显示修改入口");
  assert.ok(/\{canEditOverride \? \(\s*<ActionRow[^>]*kioskOverride\.action/.test(lock), "修改入口只在 canEditOverride 时显示");
  assert.ok(/\{canEditOverride \? \(\s*<KioskOverrideSheet/.test(lock), "选择面板只在 canEditOverride 时挂载");
  const overrideSheet = readText(`${moduleDir}/kiosk-override-sheet.tsx`);
  assert.ok(
    /const confirmSave = \(\) => \{[\s\S]*Alert\.alert\(t\("kioskOverride\.confirmTitle"\)[\s\S]*onPress: \(\) => submit\(request, modeChanged\)/.test(overrideSheet),
    "保存前必须弹确认，确认后才提交",
  );
  assert.ok(overrideSheet.includes("onPress={confirmSave}"), "保存按钮只能打开确认");
  assert.ok(overrideSheet.includes("disabled={!canSave}") && overrideSheet.includes("const canSave = form.ok && form.changed && !save.isPending;"), "没改动不能保存");
  assert.ok(/request\.mode === "lock" && device\.kioskState === "SUSPENDED"/.test(overrideSheet), "强制锁机时提醒应答码解除不会提前结束");
  assert.ok(!overrideSheet.includes("useQuery") && !overrideSheet.includes("setQueryData"), "选择面板不自己碰缓存，统一走 hooks");
  assert.ok(
    readText(`${moduleDir}/api.ts`).includes('apiClient.put(buildDeviceAgentDevicePath(deviceId, "kiosk-override"), request)'),
    "改本机锁机设置走 PUT devices/{id}/kiosk-override",
  );
  assert.ok(
    /useDeviceAgentSetKioskOverride[\s\S]*?onSuccess: replace,[\s\S]*?invalidateQueries\(\{ queryKey: deviceAgentKeys\.devices\(\) \}\)/.test(readText(`${moduleDir}/hooks.ts`)),
    "改完把返回的这一行写回列表缓存；失败重读列表",
  );
  assert.ok(readText(`${moduleDir}/list-screen.tsx`).includes("getDeviceAgentKioskOverrideTag(device, t)"), "列表卡片在锁机状态旁标「本机强制」");

  // 策略编辑：保存只有一个出口（核对弹层里的按钮）；远程拍照原来关着时开关点不动；离开守卫等拦截解除后再放行。
  const policySave = readText(`${moduleDir}/policy-save-sheets.tsx`);
  const policyForms = readText(`${moduleDir}/policy-category-forms.tsx`);
  const policyShell = readText(`${moduleDir}/policy-shell.tsx`);
  assert.equal((policySave.match(/void save\(\)/g) ?? []).length, 1, "保存只能从核对弹层的按钮发出");
  for (const file of ["policy-ui.tsx", "policy-overview-screen.tsx", "policy-category-screen.tsx", "policy-category-forms.tsx", "policy-shell.tsx"]) {
    assert.ok(!/\bsave\(/.test(readText(`${moduleDir}/${file}`)), `${file} 不能绕过核对直接保存`);
  }
  assert.ok(policySave.includes("disabled={remaining > 0 || impactUnknown || changes.length === 0}"), "没逐条确认完、算不出影响几台都不能保存");
  assert.ok(policyForms.includes("disabled={!photoWasOn && !photo.enabled}"), "手机上不能打开远程拍照（要先法务确认、提前 14 天书面告知）");
  assert.ok(
    /if \(guarded \|\| !action\) return;[\s\S]*navigation\.dispatch\(\{ \.\.\.action, source: action\.source \}\)/.test(policyShell),
    "拦截还在时不能重发离开动作（SDK 58 会再拦一次）；重发要显式写回 source，否则从底部导航离开会走不掉",
  );

  const unlock = readText(`${moduleDir}/unlock-code-sheet.tsx`);
  assert.ok(!unlock.includes("useQuery") && !unlock.includes("setQueryData"), "应答码不进查询缓存");
  assert.equal(readJson("src/locales/zh/screens/deviceAgent.json").find.attribution, "© OpenStreetMap", "地图必须标注 OSM 版权");
  assert.ok(find.includes("showMap ? ("), "地图点了才加载");

  // 远程拍照：按钮只打开弹层（理由、知情确认在弹层里），弹层先做拍照前检查；照片只看不存。
  assert.ok(find.includes("onPress={() => setPhotoSheetOpen(true)}"), "拍照按钮只能打开弹层，不能直接下指令");
  assert.ok(/access\.canTakePhoto \? \(\s*\/\/[^\n]*\n\s*<PhotoCommandButton/.test(find), "没有拍照权限不显示拍照按钮");
  assert.ok(find.includes("access.canViewPhoto ? <PhotoListSection"), "没有看照片权限不请求、不显示远程照片");
  const sheet = readText(`${moduleDir}/photo-sheet.tsx`);
  assert.ok(sheet.includes("useDeviceAgentPhotoPrecheck(device.deviceId, true)"), "打开弹层先做拍照前检查");
  assert.ok(sheet.includes("buildDeviceAgentPhotoRequest({ reasonCode, reasonNote: note, acknowledged })"), "提交前按同一口径校验理由与知情确认");
  assert.ok(sheet.includes('precheck.network === "AWAY"'), "平板不在门店时要红字提醒");
  const section = readText(`${moduleDir}/photo-section.tsx`);
  const api = readText(`${moduleDir}/api.ts`);
  for (const forbidden of ["expo-file-system", "expo-media-library", "expo-sharing", "Share.share", "CameraRoll", "download=1", "headers:"]) {
    assert.ok(!section.includes(forbidden), `远程照片在手机上只能看：photo-section.tsx 不能出现 ${forbidden}`);
  }
  assert.ok(!api.includes("download"), "员工 App 不走下载接口");
  assert.ok(section.includes("fetchDeviceAgentPhotoDataUri(photoId, signal)"), "照片只经带令牌取字节的接口取，不把带鉴权的地址交给 <Image>");
  assert.ok(section.includes("createReviewImageScrubber()") && section.includes("scrubber.release()"), "iOS 取图后清系统 HTTP 缓存，离开页面再清一遍");
  assert.ok(/responseType: "arraybuffer"[\s\S]*"X-Skip-Center-Log": "1"/.test(api), "取图按字节取、不进中心日志");
  assert.ok(!section.includes("useQuery") && !section.includes("setQueryData"), "照片字节不进查询缓存");

  // 远程拍照文案：两份 key 一致（上面已校验整个命名空间），这里校验关键文案逐字与方案一致。
  const zhPhoto = readJson("src/locales/zh/screens/deviceAgent.json").photo;
  assert.equal(zhPhoto.sheet.intro, "前后摄像头各拍一张，约 10 秒后可看。平板上会出现相机指示点，拍完后会提示店员。");
  assert.equal(zhPhoto.sheet.acknowledge, "我知道照片可能拍到员工或顾客，只用于查找这台平板。");
  assert.deepEqual(Object.keys(zhPhoto.reasons), ["NOT_FOUND_IN_STORE", "SUSPECTED_STOLEN", "OTHER"]);
  for (const language of ["zh", "en"] as const) {
    const messages = readJson(`src/locales/${language}/screens/deviceAgent.json`);
    for (const reason of ["REVOKED", "NOT_IN_SCOPE", "NOT_REPORTING", "PERMISSION_NOT_GRANTED", "CAMERA_DISABLED", "NO_CAMERA", "other"]) {
      assert.ok(messages.photo.unavailable[reason], `${language} 缺少不能拍的原因 ${reason}`);
    }
    // 拍照的错误提示与网页端同在 errors.*（上面已校验 errors 与网页端逐字一致）。
    for (const code of ["DEVICE_AGENT_PHOTO_UNAVAILABLE", "DEVICE_AGENT_PHOTO_QUOTA_EXCEEDED", "DEVICE_AGENT_PHOTO_STORAGE_UNAVAILABLE", "DEVICE_AGENT_PHOTO_NOT_FOUND"]) {
      assert.ok(messages.errors[code], `${language} 缺少错误提示 ${code}`);
    }
    assert.ok(messages.errors.DEVICE_AGENT_KIOSK_OVERRIDE_SAVE_FAILED, `${language} 缺少错误提示 DEVICE_AGENT_KIOSK_OVERRIDE_SAVE_FAILED`);
  }

  // 丢失模式：标记按钮只打开弹层；自动拍照续期 / 停止先确认；轨迹、案件按权限才请求；PIN 只在内存里、进后台就清。
  const lostSection = readText(`${moduleDir}/lost-section.tsx`);
  assert.ok(lostSection.includes("if (!access.canManageLost || device.revokedAtUtc) return null;"), "没有丢失模式权限或已吊销：不显示标记入口");
  assert.ok(lostSection.includes("onPress={() => setSheetOpen(true)}") && !lostSection.includes("useDeviceAgentMarkLost"), "标记按钮只能打开弹层");
  assert.ok(lostSection.includes("access.canManageLost ? summary.caseId : null"), "没有丢失模式权限不请求案件");
  assert.ok(/\{access\.canViewLocation \? \(\s*<LostTrackCard/.test(lostSection), "没有看位置权限不显示、不请求轨迹");
  assert.ok(lostSection.includes("open && !notTracked)"), "轨迹点开才请求");
  assert.ok(lostSection.includes("access.canViewLostPin &&"), "看解锁 PIN 只认 ViewLostPin");
  assert.ok(/confirmAutoPhoto[\s\S]*Alert\.alert\([\s\S]*lost\.sheet\.autoPhotoAcknowledge[\s\S]*onPress: \(\) => void submitAutoPhoto\(action\)/.test(lostSection), "自动拍照续期、停止先确认再提交");
  assert.equal(lostSection.split("submitAutoPhoto(").length - 1, 1, "只有确认框能提交自动拍照");
  const markSheet = readText(`${moduleDir}/lost-mark-sheet.tsx`);
  assert.ok(markSheet.includes("useDeviceAgentLostPrecheck(device.deviceId)") && markSheet.includes("disabled={!canSubmit}"), "标记前先检查，检查没通过不能提交");
  assert.ok(markSheet.includes("const [autoPhoto, setAutoPhoto] = useState(false);"), "自动拍照默认不勾");
  const pinSheet = readText(`${moduleDir}/lost-pin-sheet.tsx`);
  for (const forbidden of ["useQuery", "useMutation", "setQueryData", "expo-clipboard", "console.", "AsyncStorage", "SecureStore", " selectable"]) {
    assert.ok(!pinSheet.includes(forbidden), `解锁 PIN 只在内存里：lost-pin-sheet.tsx 不能出现 ${forbidden}`);
  }
  assert.ok(/AppState\.addEventListener\("change", \(next\) => \{\s*if \(next !== "active"\) viewer\.hide\(\);/.test(pinSheet), "App 进后台立刻清 PIN");
  assert.ok(pinSheet.includes("viewer.dispose();"), "离开页面清 PIN");
  assert.ok(!readText(`${moduleDir}/hooks.ts`).includes("fetchDeviceAgentLostPin"), "取 PIN 不走查询缓存");
  assert.ok(/fetchDeviceAgentLostPin[\s\S]*?"X-Skip-Center-Log": "1"/.test(api), "取 PIN 不进中心日志");
  // 理由、找回原因与网页端逐字一致：同一个案件两边看到的说法要一样。
  for (const language of ["zh", "en"] as const) {
    const mobile = readJson(`src/locales/${language}/screens/deviceAgent.json`);
    const web = JSON.parse(readFileSync(resolve(repoRoot, `apps/web/src/pages/PosAdmin/DeviceAgent/deviceAgentMessages.${language}.json`), "utf8")).deviceAgent;
    for (const key of ["reasons", "foundReasons"]) assert.deepEqual(mobile.lost[key], web.lost[key], `${language} 的 lost.${key} 与网页端不一致`);
    for (const key of ["autoRequester", "autoReason"]) assert.equal(mobile.photo[key], web.photo[key], `${language} 的 photo.${key} 与网页端不一致`);
    assert.ok(Object.keys(mobile.errors).filter((code) => code.startsWith("DEVICE_AGENT_LOST_")).length === 7, `${language} 丢失模式 7 个错误提示`);
  }

  // 本机锁机设置：三种模式、生效来源齐全；与网页端共用的说法逐字一致（键名按员工 App 版式另取的不比）。
  for (const language of ["zh", "en"] as const) {
    const mobile = readJson(`src/locales/${language}/screens/deviceAgent.json`).kioskOverride;
    const web = JSON.parse(readFileSync(resolve(repoRoot, `apps/web/src/pages/PosAdmin/DeviceAgent/deviceAgentMessages.${language}.json`), "utf8"))
      .deviceAgent.kioskOverride;
    assert.deepEqual(Object.keys(mobile.mode), ["follow", "lock", "unlock"]);
    assert.deepEqual(Object.keys(mobile.confirmEffect), ["follow", "lock", "unlock"]);
    assert.deepEqual(Object.keys(mobile.source).sort(), ["device", "policyOff", "store"]);
    for (const key of [
      "mode",
      "modeHint",
      "tag",
      "effective",
      "effectiveValue",
      "source",
      "inactive",
      "revokedNote",
      "never",
      "confirmTitle",
      "confirmEffect",
      "confirmSuspended",
      "confirmSelfReleased",
      "success",
      "failed",
      "invalidRequest",
    ]) {
      assert.deepEqual(mobile[key], web[key], `${language} 的 kioskOverride.${key} 与网页端不一致`);
    }
  }
}

console.log("device-agent routes-access ok");
