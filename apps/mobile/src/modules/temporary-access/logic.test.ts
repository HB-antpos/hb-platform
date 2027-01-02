import assert from "node:assert/strict";
import test from "node:test";
import { PERMISSIONS } from "@/shared/utils/access";
import {
  activeTemporaryStoreCodes,
  canChangeExpiry,
  canUseFeatureAtStore,
  findLostTemporaryRoutes,
  findRouteForPath,
  formatExpiryDate,
  isOnShiftRoute,
  mayUseTemporaryAccess,
  resolveGrantRowMode,
  resolveLostReason,
  resolveTemporaryStoreScope,
  summarizeGrants,
  summarizeTemporaryAccess,
  temporaryAccessErrorKey,
  temporaryRouteLabelKey,
  temporaryRouteNames,
} from "./logic";
import {
  TEMPORARY_ACCESS_FEATURE_KEYS,
  type StoreUserTemporaryAccess,
  type StoreUserTemporaryAccessFeature,
  type TemporaryAccessItem,
  type TemporaryAccessStatus,
} from "./types";

function item(
  featureKey: TemporaryAccessItem["featureKey"],
  status: TemporaryAccessStatus,
  storeCode = "1002",
  overrides: Partial<TemporaryAccessItem> = {},
): TemporaryAccessItem {
  return {
    featureKey,
    routeName: featureKey,
    storeCode,
    storeName: `店${storeCode}`,
    status,
    expiresOn: "2026-12-07",
    expiresToday: true,
    ...overrides,
  };
}

const store = (storeCode: string) => ({ storeCode, storeName: `店${storeCode}` });

test("全部功能都有正式权限的人不参与自动刷新；缺任意一个或已有授权才参与", () => {
  const base = { isAuthenticated: true, isReviewSession: false, items: [] };
  assert.equal(mayUseTemporaryAccess({ ...base, hasPermission: () => true }), false);
  assert.equal(mayUseTemporaryAccess({ ...base, hasPermission: () => false }), true);
  assert.equal(
    mayUseTemporaryAccess({ ...base, hasPermission: (code) => code !== PERMISSIONS.StorePacking.Use }),
    true,
  );
  const inventory: readonly string[] = [PERMISSIONS.Inventory.View, PERMISSIONS.Inventory.Manage];
  assert.equal(
    mayUseTemporaryAccess({ ...base, hasPermission: (code) => !inventory.includes(code) }),
    true,
    "没有库存的正式权限：打卡后会自动出现，同样要核对",
  );
  assert.equal(
    mayUseTemporaryAccess({ ...base, hasPermission: (code) => code !== PERMISSIONS.Inventory.View }),
    false,
    "只有「管库存设置」的账号也看得到库存，不用靠打卡",
  );
  const reorder: readonly string[] = [PERMISSIONS.Inventory.Reorder, PERMISSIONS.Inventory.Manage];
  assert.equal(
    mayUseTemporaryAccess({ ...base, hasPermission: (code) => !reorder.includes(code) }),
    true,
    "没有订货推荐的正式权限：打卡后会自动出现，同样要核对",
  );
  assert.equal(
    mayUseTemporaryAccess({ ...base, hasPermission: (code) => code !== PERMISSIONS.Inventory.Reorder }),
    false,
    "只有「管库存设置」的账号也看得到订货推荐，不用靠打卡",
  );
  assert.equal(
    mayUseTemporaryAccess({ ...base, hasPermission: () => true, items: [item("packing", "active")] }),
    true,
  );
  // 设备模式没有账号，iOS 审核没有这组接口。
  assert.equal(mayUseTemporaryAccess({ ...base, isAuthenticated: false, hasPermission: () => false }), false);
  assert.equal(mayUseTemporaryAccess({ ...base, isReviewSession: true, hasPermission: () => false }), false);
});

test("某家店能不能用某个功能：正式权限不看分店，临时授权只在生效的那家店", () => {
  const items = [
    item("price-updates", "active", "1002"),
    item("price-updates", "clockedOut", "1003"),
    item("product-query", "active", "1014"),
  ];
  const can = (storeCode: string | null, permissions: string[] = []) =>
    canUseFeatureAtStore({
      hasPermission: (code) => permissions.includes(code),
      items,
      featureKey: "price-updates",
      storeCode,
    });
  assert.equal(can("1002"), true);
  assert.equal(can("1003"), false, "已下班");
  assert.equal(can("1014"), false, "只授了扫码查询");
  assert.equal(can(null), false);
  assert.equal(can("1014", [PERMISSIONS.StoreProducts.PriceUpdates]), true);
  assert.equal(can("1014", [PERMISSIONS.StoreProducts.View]), false);
});

test("分店范围：只认该功能正在生效的店，不沿用别的功能或别的店", () => {
  const items = [
    item("product-query", "active", "1002"),
    item("product-query", "clockedOut", "1003"),
    item("packing", "active", "1014"),
  ];
  assert.deepEqual(activeTemporaryStoreCodes(items, "product-query"), ["1002"]);

  const stores = [store("1003"), store("1002"), store("1014")];
  const scoped = resolveTemporaryStoreScope({
    temporary: true,
    stores,
    selectedStore: stores[0],
    items,
    featureKey: "product-query",
  });
  assert.deepEqual(scoped.stores, [store("1002")]);
  // 全局选的是没授权的 1003：改用授权的那家。
  assert.deepEqual(scoped.selectedStore, store("1002"));

  // 没有任何店生效时选不到店，不能退回全局选中的店。
  assert.deepEqual(
    resolveTemporaryStoreScope({ temporary: true, stores, selectedStore: stores[0], items: [], featureKey: "product-query" }),
    { stores: [], selectedStore: null },
  );
  // 正式权限原样返回（同一个引用，不引起重渲染）。
  const permanent = resolveTemporaryStoreScope({
    temporary: false,
    stores,
    selectedStore: stores[0],
    items,
    featureKey: "product-query",
  });
  assert.equal(permanent.stores, stores);
  assert.equal(permanent.selectedStore, stores[0]);
});

test("页面失效：从菜单消失才算，转成正式权限不算", () => {
  const before = temporaryRouteNames([
    { routeName: "product-query", temporary: true },
    { routeName: "packing", temporary: true },
    { routeName: "attendance" },
  ]);
  assert.deepEqual(before, ["product-query", "packing"]);
  assert.deepEqual(findLostTemporaryRoutes(before, [{ routeName: "product-query" }, { routeName: "attendance" }]), ["packing"]);
  assert.deepEqual(findLostTemporaryRoutes([], [{ routeName: "attendance" }]), []);
});

test("子页归到所属页面，名字相近的别的页面不误伤", () => {
  assert.equal(findRouteForPath("/packing", ["packing"]), "packing");
  assert.equal(findRouteForPath("/packing/boxes/1", ["packing"]), "packing");
  assert.equal(findRouteForPath("/(shell)/packing", ["packing"]), "packing");
  assert.equal(findRouteForPath("/packing-reports", ["packing"]), null);
  assert.equal(findRouteForPath("/", ["packing"]), null);
});

test("失效原因按服务端状态说；没有记录就是到期或被收回", () => {
  assert.equal(resolveLostReason([item("packing", "clockedOut")], "packing"), "clockedOut");
  assert.equal(resolveLostReason([item("packing", "storeClosed")], "packing"), "storeClosed");
  assert.equal(resolveLostReason([item("packing", "waitingClockIn")], "packing"), "waitingClockIn");
  assert.equal(resolveLostReason([item("product-query", "clockedOut")], "packing"), "ended");
  assert.equal(resolveLostReason([], "packing"), "ended");
  // 库存管理打卡就能用，账号数据里没有记录，不能说成「到期或被收回」。
  assert.equal(resolveLostReason([], "store-inventory"), "offShift");
  assert.equal(resolveLostReason([item("packing", "clockedOut")], "store-inventory"), "offShift");
  // 订货推荐同样是打卡就能用。
  assert.equal(resolveLostReason([], "store-reorder"), "offShift");
});

test("打卡就能用的页面单独登记：有名字，但不在店长能授予的清单里", () => {
  assert.equal(isOnShiftRoute("store-inventory"), true);
  assert.equal(isOnShiftRoute("packing"), false);
  assert.equal((TEMPORARY_ACCESS_FEATURE_KEYS as readonly string[]).includes("store-inventory"), false);
  assert.equal(temporaryRouteLabelKey("store-inventory"), "workbench:routes.storeInventory");
  assert.equal(isOnShiftRoute("store-reorder"), true);
  assert.equal((TEMPORARY_ACCESS_FEATURE_KEYS as readonly string[]).includes("store-reorder"), false);
  assert.equal(temporaryRouteLabelKey("store-reorder"), "workbench:routes.storeReorder");
  assert.equal(temporaryRouteLabelKey("packing"), "workbench:routes.packing");
  assert.equal(temporaryRouteLabelKey("settings"), null);
});

test("工作台说明：同店同状态合并，使用中排最前，功能按固定顺序", () => {
  const rows = summarizeTemporaryAccess([
    item("packing", "waitingClockIn", "1003"),
    item("packing", "active", "1002"),
    item("product-query", "active", "1002", { expiresOn: "2026-12-10", expiresToday: false }),
  ]);
  assert.deepEqual(
    rows.map((row) => [row.storeCode, row.status, row.features.map((feature) => feature.featureKey)]),
    [
      ["1002", "active", ["product-query", "packing"]],
      ["1003", "waitingClockIn", ["packing"]],
    ],
  );
  assert.deepEqual(rows[0].features[0], { featureKey: "product-query", expiresOn: "2026-12-10", expiresToday: false });
});

test("到期日期按字面日期显示，跨年才带年份", () => {
  assert.equal(formatExpiryDate("2026-12-10", "en-AU", "2026-12-07"), "10 Dec");
  assert.match(formatExpiryDate("2027-01-02", "en-AU", "2026-12-07"), /2 Jan 2027/);
  assert.equal(formatExpiryDate("2026-12-10", "zh-CN", "2026-12-07"), "12月10日");
  assert.equal(formatExpiryDate("bad", "en-AU", "2026-12-07"), "bad");
});

function feature(overrides: Partial<StoreUserTemporaryAccessFeature> = {}): StoreUserTemporaryAccessFeature {
  return { featureKey: "packing", hasPermanentAccess: false, canGrant: true, grant: null, ...overrides };
}
const grant = { status: "active" as const, expiresOn: "2026-12-07", expiresToday: true, grantedByName: "Amy", grantedAtUtc: null };

test("授权弹层每一行：能授才给开关，已有授权永远能关掉", () => {
  assert.equal(resolveGrantRowMode({ enabled: true }, feature()), "off");
  assert.equal(resolveGrantRowMode({ enabled: true }, feature({ hasPermanentAccess: true })), "permanent");
  assert.equal(resolveGrantRowMode({ enabled: true }, feature({ canGrant: false })), "notOwned");
  assert.equal(resolveGrantRowMode({ enabled: false }, feature()), "disabled");
  for (const enabled of [true, false]) {
    for (const canGrant of [true, false]) {
      assert.equal(resolveGrantRowMode({ enabled }, feature({ canGrant, grant })), "on");
    }
  }
});

test("改期限等于重新授予：总开关关着、自己没有该功能、员工已有正式权限时只能收回", () => {
  assert.equal(canChangeExpiry({ enabled: true }, feature({ grant })), true);
  assert.equal(canChangeExpiry({ enabled: false }, feature({ grant })), false);
  assert.equal(canChangeExpiry({ enabled: true }, feature({ grant, canGrant: false })), false);
  assert.equal(canChangeExpiry({ enabled: true }, feature({ grant, hasPermanentAccess: true })), false);
  assert.equal(canChangeExpiry({ enabled: true }, feature()), false);
});

test("人员详情摘要：分别数已授和使用中", () => {
  const access: StoreUserTemporaryAccess = {
    enabled: true,
    storeCode: "1002",
    storeToday: "2026-12-07",
    maxExpiresOn: "2027-12-07",
    features: [feature({ grant }), feature({ grant: { ...grant, status: "waitingClockIn" } }), feature()],
  };
  assert.deepEqual(summarizeGrants(access), { granted: 2, active: 1 });
});

test("业务错误码对应专门文案，不认识的交给通用提示", () => {
  assert.equal(temporaryAccessErrorKey({ code: "TEMPORARY_ACCESS_FEATURE_NOT_OWNED" }), "featureNotOwned");
  assert.equal(temporaryAccessErrorKey({ code: "SOMETHING_ELSE" }), null);
  assert.equal(temporaryAccessErrorKey(new Error("x")), null);
  assert.equal(temporaryAccessErrorKey(null), null);
});
