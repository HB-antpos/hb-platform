import assert from "node:assert/strict";
import {
  acceptSavedPermissionDraft,
  applyMenuPermissionChange,
  buildRoleMenuPreview,
  createPermissionDraft,
  filterPermissionCategories,
  getRoleCapabilities,
  expandPermissionAliases,
  isImplicitAllRole,
  isPermissionDraftDirty,
  isRoleDraftVerified,
  isUncertainRoleWrite,
  reconcilePermissionDraft,
  resolveRolePreviewCodes,
  togglePermission,
  togglePermissionCategory,
  validateRoleDraft,
  type RoleMenuDefinition,
} from "./role-logic";
import { getRoleMenuDefinitions } from "./role-menu-catalog";

assert.deepEqual(validateRoleDraft({ roleName: " ", description: "", isActive: true }), { roleName: "required" });
assert.deepEqual(validateRoleDraft({ roleName: "A", description: "", isActive: true }), { roleName: "tooShort" });
assert.deepEqual(validateRoleDraft({ roleName: "Admin", description: "x".repeat(201), isActive: true }), { description: "tooLong" });
assert.equal(isRoleDraftVerified({ roleName: " Staff ", description: " ", isActive: true }, { roleName: "Staff", isActive: true }), true);
assert.equal(isRoleDraftVerified({ roleName: "Staff", description: "", isActive: true }, { roleName: "Staff", isActive: false }), false);
assert.equal(isUncertainRoleWrite(Object.assign(new Error("timeout"), { status: 408 })), true);
assert.equal(isUncertainRoleWrite({ response: { status: 503 } }), true);
assert.equal(isUncertainRoleWrite({ response: { status: 400 } }), false);
assert.equal(isUncertainRoleWrite({ apiBusinessError: true, code: "ROLE_EXISTS" }), false);

const reader = getRoleCapabilities({
  isDeviceMode: false,
  isAdmin: false,
  hasPermission: (code) => code === "Roles.View",
});
assert.equal(reader.canView, true);
assert.equal(reader.canEdit, false);
const nonAdminWriter = getRoleCapabilities({ isDeviceMode: false, isAdmin: false, hasPermission: () => true });
assert.equal(nonAdminWriter.canView, true);
assert.equal(nonAdminWriter.canCreate || nonAdminWriter.canEdit || nonAdminWriter.canManagePermissions || nonAdminWriter.canManageUsers, false);
assert.equal(getRoleCapabilities({ isDeviceMode: true, isAdmin: true, hasPermission: () => true }).canView, false);
assert.equal(isImplicitAllRole({ roleName: "Admin", isSuperAdmin: false, implicitAllPermissions: false }, ["Admin"]), true);
assert.equal(isImplicitAllRole({ roleName: "Custom", isSuperAdmin: false, implicitAllPermissions: true }, []), true);
assert.deepEqual(expandPermissionAliases(["Reports.View"], [{ canonicalCode: "Reports.ProductMovement.View", aliasCodes: ["Reports.View"] }]), ["Reports.ProductMovement.View", "Reports.View"]);
assert.deepEqual(resolveRolePreviewCodes({
  selectedCodes: [],
  aliases: [],
}), []);

let draft = createPermissionDraft(["Users.View"]);
draft = togglePermission(draft, "Roles.View");
assert.equal(isPermissionDraftDirty(draft), true);
assert.deepEqual(reconcilePermissionDraft(draft, ["Orders.View"]).selected, ["Roles.View", "Users.View"]);
draft = togglePermissionCategory(draft, ["Users.View", "Roles.View"]);
assert.deepEqual(draft.selected, []);
draft = acceptSavedPermissionDraft(draft);
assert.equal(isPermissionDraftDirty(draft), false);

const filtered = filterPermissionCategories([
  { category: "users", displayName: "Users", permissions: [{ name: "Users.View", displayName: "View users" }] },
  { category: "orders", displayName: "Orders", permissions: [{ name: "Orders.Edit", displayName: "Edit orders" }] },
], "view");
assert.deepEqual(filtered.map((category) => category.category), ["users"]);

const menu: RoleMenuDefinition[] = [
  { key: "users", title: "Users", platform: "web", permissionCodes: ["Users.View"] },
  { key: "settings", title: "Settings", platform: "mobile", permissionCodes: [], fixed: true },
  { key: "settlements", title: "Settlements", platform: "web", permissionCodes: [], requireAdmin: true },
];
const preview = buildRoleMenuPreview(menu, [], { isSuperAdmin: false, implicitAllPermissions: false });
assert.equal(preview[0].visible, false);
assert.equal(preview[1].visible, true);
assert.equal(preview[2].visible, false);
assert.deepEqual(applyMenuPermissionChange([], preview[0], true), ["Users.View"]);
assert.deepEqual(applyMenuPermissionChange(["Users.View"], { ...preview[0], visible: true }, false), []);
assert.deepEqual(applyMenuPermissionChange(
  ["Reports.View", "Users.View"],
  { ...preview[0], permissionCodes: ["Reports.ProductMovement.View"], visible: true },
  false,
  [{ canonicalCode: "Reports.ProductMovement.View", aliasCodes: ["Reports.View"] }],
), ["Users.View"]);
assert.deepEqual(applyMenuPermissionChange([], { ...preview[0], permissionCodes: ["Orders.View", "Orders.Edit"] }, true), ["Orders.View"]);
assert.deepEqual(applyMenuPermissionChange([], { ...preview[0], permissionCodes: ["OrderFront", "Orders.View"] }, true, [], ["Orders.View"]), ["Orders.View"]);
assert.equal(buildRoleMenuPreview(menu, [], { isSuperAdmin: true, implicitAllPermissions: true }).every((item) => item.visible && item.readOnly), true);
const implicitPreview = buildRoleMenuPreview(menu, [], { isSuperAdmin: false, implicitAllPermissions: true });
assert.equal(implicitPreview[0].visible && implicitPreview[0].readOnly, true);
assert.equal(implicitPreview[2].visible, false);

const fullMenus = getRoleMenuDefinitions("en");
// Web 菜单目录按页签登记：52 = 原 50 项 + 节日销售报告（#1155）+ 商品陈列图（/pos-admin/planograms，Planogram.View，Web「仓库管理」下的独立菜单项）。
assert.equal(fullMenus.filter((item) => item.platform === "web").length, 56); // +1 分店库存（Web，/pos-admin/store-inventory） +1 分店打包（Web，/packing） +1 收银端设置下发（Web） +1 仓库打包（Web，/warehouse/packing） +1 分店客流统计（/pos-admin/store-traffic）
assert.equal(fullMenus.filter((item) => item.platform === "mobile").length, 55); // +1 订货推荐（移动端） +1 库存管理（移动端） +1 邮件（移动端） +1 群聊（移动端） +1 分店打包（移动端） +1 收银端设置下发（移动端） +1 仓库打包（移动端） +1 订货助手（移动端） +1 设备管家（移动端） +1 收银屏消息（移动端）
// 「人脸比对」合并入口：与后端 FullAppMenu 的 any-of 一致，八个码任一即可见（不含 FaceMatch.Manage）；旧三项目录项保留（旧版 App 兼容）
assert.deepEqual(
  fullMenus.find((item) => item.platform === "mobile" && item.key === "face-hub")?.permissionCodes,
  [
    "FaceCapture.Images.View", "FaceMatch.Unwelcome.Hits.View", "FaceMatch.Unwelcome.Notify",
    "FaceMatch.Unwelcome.Manage", "FaceMatch.Unwelcome.Approve", "FaceMatch.Unwelcome.Review",
    "FaceMatch.Settings.Manage", "FaceCapture.Cameras.Manage",
  ]
);
// 客流统计改认 StoreTraffic.View（移动端 traffic-stats 与 Web /pos-admin/store-traffic），已下线的 FaceMatch.Traffic.View 不再出现在目录里
assert.deepEqual(fullMenus.find((item) => item.platform === "mobile" && item.key === "traffic-stats")?.permissionCodes, ["StoreTraffic.View"]);
assert.deepEqual(fullMenus.find((item) => item.platform === "web" && item.key === "/pos-admin/store-traffic")?.permissionCodes, ["StoreTraffic.View"]);
assert.equal(fullMenus.some((item) => item.permissionCodes.includes("FaceMatch.Traffic.View")), false);
for (const legacyKey of ["face-unwelcome", "face-match-settings", "face-capture-results"]) {
  assert.ok(fullMenus.some((item) => item.platform === "mobile" && item.key === legacyKey), `旧入口 ${legacyKey} 的目录项保留`);
}
assert.deepEqual(
  fullMenus.find((item) => item.platform === "mobile" && item.key === "app-install")?.permissionCodes,
  ["System.ViewMobileAppInstallLinks"]
);
assert.deepEqual(
  fullMenus.find((item) => item.platform === "mobile" && item.key === "container-new-products")?.permissionCodes,
  ["Container.MobileNewProductsView"]
);
// 订单拣货与后端菜单同口径：拣货专用权限或两个仓库管理权限任一即可见。
assert.deepEqual(
  fullMenus.find((item) => item.platform === "mobile" && item.key === "warehouse-picking")?.permissionCodes,
  ["Warehouse.Picking", "Warehouse.Manage", "Warehouse.ManageOrders"]
);
// 打包拆成两个入口：仓库打包认仓库打包权限或两个仓库管理权限；分店打包只认分店打包权限。
assert.deepEqual(
  fullMenus.find((item) => item.platform === "mobile" && item.key === "warehouse-packing")?.permissionCodes,
  ["Warehouse.Packing", "Warehouse.Manage", "Warehouse.ManageOrders"]
);
assert.deepEqual(
  fullMenus.find((item) => item.platform === "mobile" && item.key === "packing")?.permissionCodes,
  ["StorePacking.Use"]
);
// Web 侧两个入口同口径：仓库打包在仓库组，分店打包在收银管理组。
assert.deepEqual(
  fullMenus.find((item) => item.platform === "web" && item.key === "/warehouse/packing")?.permissionCodes,
  ["Warehouse.Packing", "Warehouse.Manage", "Warehouse.ManageOrders"]
);
assert.deepEqual(
  fullMenus.find((item) => item.platform === "web" && item.key === "/packing")?.permissionCodes,
  ["StorePacking.Use"]
);
// 季节商品查询会展示其他分店库存，只认独立权限，不复用商品查询的 StoreProducts.View。
assert.deepEqual(
  fullMenus.find((item) => item.platform === "mobile" && item.key === "seasonal-product-insights")?.permissionCodes,
  ["SeasonalProductInsights.View"]
);
// 移动端收银用户条码入口只认独立的管理/打印权限，不复用 Web 的 Store.ManageOperations。
assert.deepEqual(
  fullMenus.find((item) => item.platform === "mobile" && item.key === "cash-register-users")?.permissionCodes,
  ["CashRegisterUsers.MobileManage", "CashRegisterUsers.MobilePrint"]
);
// 现金入口只认独立的 Cash.Overview.View，与后端 FullAppMenu 的 store-cash 同口径。
assert.deepEqual(
  fullMenus.find((item) => item.platform === "mobile" && item.key === "store-cash")?.permissionCodes,
  ["Cash.Overview.View"]
);
// 收银端设置入口只认 PosSettings.View（Manage 只决定页面里能不能改），与后端 FullAppMenu 的 pos-settings 同口径。
assert.deepEqual(
  fullMenus.find((item) => item.platform === "mobile" && item.key === "pos-settings")?.permissionCodes,
  ["PosSettings.View"]
);
// Web「现金管理」与移动端「现金」共用 Cash.Overview.View，与后端 FullMenu 的 /pos-admin/store-cash 同口径。
assert.deepEqual(
  fullMenus.find((item) => item.platform === "web" && item.key === "/pos-admin/store-cash")?.permissionCodes,
  ["Cash.Overview.View"]
);
// Web 与移动端日结记录入口同一个独立权限码（后端 FullMenu 的 /pos-admin/daily-closes 与 FullAppMenu 的 daily-closes）。
assert.deepEqual(
  fullMenus.find((item) => item.platform === "web" && item.key === "/pos-admin/daily-closes")?.permissionCodes,
  ["DailyCloseRecords.View"]
);
// 日结记录只认独立的 DailyCloseRecords.View，与后端 FullAppMenu 的 daily-closes 同口径（收银机日结权限、员工操作日志权限都不能打开）。
assert.deepEqual(
  fullMenus.find((item) => item.platform === "mobile" && item.key === "daily-closes")?.permissionCodes,
  ["DailyCloseRecords.View"]
);
assert.equal(new Set(fullMenus.map((item) => `${item.platform}:${item.key}`)).size, fullMenus.length);
assert.deepEqual(fullMenus.find((item) => item.key === "/system/roles")?.permissionCodes, ["Roles.View"]);
assert.equal(fullMenus.find((item) => item.key === "settings")?.fixed, true);

console.log("role-logic.test.ts: ok");
