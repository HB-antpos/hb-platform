import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEVICE_AGENT_PERMISSIONS, resolveDeviceAgentAccess } from "./access";
import {
  buildDeviceAgentDetailHref,
  buildDeviceAgentListHref,
  DEVICE_AGENT_DEFAULT_DETAIL_TAB,
  DEVICE_AGENT_DETAIL_TABS,
  DEVICE_AGENT_NOTIFICATION_TYPE_BATTERY_ALERT,
  DEVICE_AGENT_NOTIFICATION_TYPE_BATTERY_DAILY,
  deviceAgentKeys,
  firstParam,
  parseDeviceAgentDetailTab,
  readDeviceAgentNotificationDeviceId,
  resolveDeviceAgentNotificationHref,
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
});
assert.deepEqual(resolveDeviceAgentAccess(true, has("DeviceRegistration.View"), false), {
  canView: true,
  canViewLocation: false,
  canFindDevice: false,
  canResetLockPassword: false,
  canCreateUnlockCode: false,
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
    ),
    false,
  ),
  { canView: true, canViewLocation: true, canFindDevice: true, canResetLockPassword: true, canCreateUnlockCode: true },
);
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
    { canView: true, canViewLocation: true, canFindDevice: true, canResetLockPassword: true, canCreateUnlockCode: true },
    `${role} 没有授权行也要看到设备管家全部按钮`,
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
    { canView: true, canViewLocation: true, canFindDevice: false, canResetLockPassword: false, canCreateUnlockCode: false },
    "非管理员按授权行逐项判断",
  );
}
assert.ok(
  readText("src/modules/device-agent/hooks.ts").includes("useAuthStore((state) => state.access.hasPermission)"),
  "入口与按钮统一用 auth-store 里 buildAccess 的 hasPermission，不自己比对 permissions 列表",
);

// ───────── 路径与缓存键 ─────────
assert.equal(buildDeviceAgentDetailHref("a/b c"), "/device-agent/detail?deviceId=a%2Fb%20c");
assert.equal(buildDeviceAgentDetailHref("d-1", "battery"), "/device-agent/detail?deviceId=d-1&tab=battery");
assert.equal(buildDeviceAgentListHref(), "/device-agent");
assert.equal(buildDeviceAgentListHref("battery"), "/device-agent?filter=battery");
// 页签：五个，电池放在状态之后；默认仍是「查找设备」，认不出的 tab 参数回到默认
assert.deepEqual([...DEVICE_AGENT_DETAIL_TABS], ["find", "status", "battery", "lock", "commands"]);
assert.equal(DEVICE_AGENT_DEFAULT_DETAIL_TAB, "find");
assert.equal(parseDeviceAgentDetailTab("battery"), "battery");
assert.equal(parseDeviceAgentDetailTab("lock"), "lock");
assert.equal(parseDeviceAgentDetailTab(""), "find");
assert.equal(parseDeviceAgentDetailTab("Battery"), "find");
assert.equal(parseDeviceAgentDetailTab(undefined), "find");

// 推送 / 收件箱的去向：电池告警带合法 deviceId → 详情「电池」页签，否则列表；每日汇总 → 列表「电池异常」
{
  const deviceId = "0f3c2a9b8d7e6f5a4b3c2d1e0f9a8b7c";
  assert.equal(DEVICE_AGENT_NOTIFICATION_TYPE_BATTERY_ALERT, "device-agent.battery-alert", "与后端通知类型一致");
  assert.equal(DEVICE_AGENT_NOTIFICATION_TYPE_BATTERY_DAILY, "device-agent.battery-daily", "与后端通知类型一致");
  assert.equal(
    resolveDeviceAgentNotificationHref("device-agent.battery-alert", { deviceId, storeCode: "1042", alertType: "OVERHEAT" }),
    `/device-agent/detail?deviceId=${deviceId}&tab=battery`,
  );
  for (const bad of [undefined, null, "", deviceId.toUpperCase(), `${deviceId}0`, deviceId.slice(1), "../../x", 42, ["x"]]) {
    assert.equal(readDeviceAgentNotificationDeviceId({ deviceId: bad }), null, `deviceId=${JSON.stringify(bad)} 当没有`);
    assert.equal(resolveDeviceAgentNotificationHref("device-agent.battery-alert", { deviceId: bad }), "/device-agent", "没有合法 deviceId 进列表");
  }
  assert.equal(resolveDeviceAgentNotificationHref("device-agent.battery-alert", undefined), "/device-agent");
  assert.equal(resolveDeviceAgentNotificationHref("device-agent.battery-alert", [deviceId]), "/device-agent");
  assert.equal(resolveDeviceAgentNotificationHref("device-agent.battery-daily", { date: "2026-12-06" }), "/device-agent?filter=battery");
  assert.equal(resolveDeviceAgentNotificationHref("device-agent.battery-daily", { deviceId }), "/device-agent?filter=battery", "每日汇总不看 deviceId");
  for (const type of ["face.unwelcome-hit", "device-agent.something-new", "DEVICE-AGENT.BATTERY-ALERT", ""]) {
    assert.equal(resolveDeviceAgentNotificationHref(type, { deviceId }), null, `${type || "(空)"} 不是设备管家电池通知`);
  }
}
assert.equal(firstParam(["x", "y"]), "x");
assert.equal(firstParam(undefined), "");
assert.deepEqual(deviceAgentKeys.locations("d-1", 7).slice(0, 3), [...deviceAgentKeys.all, "locations", "d-1"], "刷新按前缀让这台的位置记录失效");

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
for (const file of ["_layout.tsx", "index.tsx", "detail.tsx"]) {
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
assert.ok(readText("src/shared/i18n/i18n.ts").includes('"deviceAgent"'), "i18n ns 列表必须包含 deviceAgent");

// ───────── 源码契约：只走 OTA 能带上的依赖；响铃、重置锁屏密码先确认；应答码不进缓存 ─────────
{
  const moduleDir = "src/modules/device-agent";
  const sources = ["list-screen.tsx", "detail-screen.tsx", "find-device-tab.tsx", "osm-map.tsx", "lock-tab.tsx", "unlock-code-sheet.tsx", "status-tab.tsx", "battery-tab.tsx", "commands-tab.tsx", "ui.tsx"]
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
  const unlock = readText(`${moduleDir}/unlock-code-sheet.tsx`);
  assert.ok(!unlock.includes("useQuery") && !unlock.includes("setQueryData"), "应答码不进查询缓存");
  assert.equal(readJson("src/locales/zh/screens/deviceAgent.json").find.attribution, "© OpenStreetMap", "地图必须标注 OSM 版权");
  assert.ok(find.includes("showMap ? ("), "地图点了才加载");
}

console.log("device-agent routes-access ok");
