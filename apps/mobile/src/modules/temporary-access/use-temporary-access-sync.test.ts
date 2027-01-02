import assert from "node:assert/strict";
import Module from "node:module";
import React, { act } from "react";

// 外壳 hook 的真实执行：什么时候刷新、页面失效时怎么退出。只替换原生、路由、账号仓库和刷新动作。
async function run() {
  Object.assign(globalThis, { __DEV__: false, IS_REACT_ACT_ENVIRONMENT: true, React });
  const mockModule = (name: string, exports: object) => {
    const filename = require.resolve(name);
    const module = new Module(filename);
    module.filename = filename;
    module.loaded = true;
    module.exports = exports;
    require.cache[filename] = module;
  };
  const rendererReactFilename = require.resolve("react", { paths: [require.resolve("test-renderer")] });
  if (rendererReactFilename !== require.resolve("react")) mockModule(rendererReactFilename, React);

  const alerts: string[] = [];
  const exits: string[] = [];
  const refreshes: (number | undefined)[] = [];
  const t = (key: string, options?: Record<string, unknown>) => (options?.name ? `${key}(${String(options.name)})` : key);
  const router = { dismissTo: (path: string) => exits.push(path) };
  let auth: Record<string, unknown> = {};
  mockModule("react-native", { Alert: { alert: (title: string, message: string) => alerts.push(`${title}|${message}`) } });
  mockModule("expo-router", { useRouter: () => router });
  mockModule(require.resolve("../../shared/i18n/use-app-translation"), { useAppTranslation: () => ({ t, language: "zh" }) });
  mockModule(require.resolve("../../store/auth-store"), {
    useAuthStore: (selector: (state: unknown) => unknown) => selector(auth),
  });
  mockModule(require.resolve("./refresh"), {
    refreshTemporaryAccess: async (options?: { minIntervalMs?: number }) => { refreshes.push(options?.minIntervalMs); },
  });

  const { createRoot } = await import("test-renderer");
  const { useTemporaryAccessSync } = await import("./use-temporary-access-sync");
  const { emitApiForbidden } = require("../../shared/api/forbidden-events") as typeof import("../../shared/api/forbidden-events");

  const item = (featureKey: string, status: string) => ({
    featureKey, routeName: featureKey, storeCode: "1002", storeName: "Glendale", status, expiresOn: "2026-12-07", expiresToday: true,
  });
  const menu = (...routes: string[]) =>
    routes.map((name) => ({ routeName: name.replace("*", ""), titleKey: "", icon: "", permission: null, order: 1, ...(name.endsWith("*") ? { temporary: true } : {}) }));
  const staff = (items: object[], userGUID = "u1", hasPermission: (code: string) => boolean = () => false) => ({
    isAuthenticated: true, user: { userGUID, temporaryAccess: items }, access: { hasPermission },
  });

  let props = { appActive: true, pathname: "/workbench", menuItems: menu(), menuReady: true, isReviewSession: false };
  const Harness = (input: typeof props) => {
    useTemporaryAccessSync(input as Parameters<typeof useTemporaryAccessSync>[0]);
    return null;
  };
  let root = createRoot();
  const update = (next: Partial<typeof props>) => {
    props = { ...props, ...next };
    return act(async () => root.render(React.createElement(Harness, props)));
  };
  const restart = async (next: Partial<typeof props>) => {
    await act(async () => root.unmount());
    root = createRoot();
    alerts.length = exits.length = refreshes.length = 0;
    props = { appActive: true, pathname: "/workbench", menuItems: menu(), menuReady: true, isReviewSession: false };
    await update(next);
  };

  const active = [item("packing", "active"), item("product-query", "active")];
  const withTemporary = menu("attendance", "packing*", "product-query*");

  // ───────────── 停在失效页面：说明原因并退回工作台，只提示一次 ─────────────
  auth = staff(active);
  await update({ pathname: "/product-query", menuItems: withTemporary });
  assert.deepEqual([alerts, exits, refreshes], [[], [], []], "正常使用时什么都不做");
  auth = staff([item("packing", "clockedOut"), item("product-query", "clockedOut")]);
  await update({ menuItems: menu("attendance") });
  assert.deepEqual(exits, ["/(shell)/workbench"]);
  assert.deepEqual(alerts, ["lost.title(workbench:routes.productQuery)|lost.reasons.clockedOut"]);
  // 退出动画期间菜单又刷新一次。
  await update({ menuItems: menu("attendance", "settings") });
  assert.equal(alerts.length, 1);
  // 退回工作台后，再从深链进另一个失效页面的子页，同样退出。
  await update({ pathname: "/workbench" });
  await update({ pathname: "/packing/boxes/1" });
  assert.equal(exits.length, 2);
  assert.match(alerts[1], /^lost\.title\(workbench:routes\.packing\)/);

  // ───────────── 不该提示的情况 ─────────────
  auth = staff(active);
  await restart({ pathname: "/attendance", menuItems: withTemporary });
  auth = staff([item("packing", "storeClosed")]);
  await update({ menuItems: menu("attendance") });
  assert.deepEqual([alerts, exits], [[], []], "没停在失效页面时不打扰");

  auth = staff(active);
  await restart({ pathname: "/product-query", menuItems: withTemporary });
  await update({ menuItems: menu("attendance", "product-query") });
  assert.deepEqual([alerts, exits], [[], []], "转成正式权限不算失效");

  await restart({ pathname: "/product-query", menuItems: withTemporary });
  auth = staff([], "u2");
  await update({ menuItems: menu("attendance") });
  assert.deepEqual([alerts, exits], [[], []], "换账号后不拿上一个人的记录来提示");

  // ───────────── 刷新时机 ─────────────
  auth = staff(active);
  await restart({ menuItems: withTemporary });
  await update({ appActive: false });
  assert.deepEqual(refreshes, []);
  await update({ appActive: true });
  assert.deepEqual(refreshes.splice(0), [60_000], "回到前台核对一次");
  emitApiForbidden();
  assert.deepEqual(refreshes.splice(0), [10_000], "403 后核对");

  // 菜单先于账号恢复：补拉账号，否则页面不知道能操作哪家店。
  auth = staff([]);
  await restart({ menuItems: withTemporary });
  assert.deepEqual(refreshes, [60_000]);

  // 全部功能都有正式权限的人，任何时机都不多发请求。
  auth = staff([], "boss", () => true);
  await restart({ menuItems: menu("attendance", "packing", "product-query"), appActive: false });
  await update({ appActive: true });
  emitApiForbidden();
  assert.deepEqual(refreshes, []);

  // ───────────── 库存管理：打卡就出现，账号数据里没有授权记录，只看菜单 ─────────────
  const intervals: (number | undefined)[] = [];
  const realSetInterval = globalThis.setInterval;
  globalThis.setInterval = ((handler: () => void, ms?: number) => {
    intervals.push(ms);
    return realSetInterval(handler, ms);
  }) as typeof setInterval;
  auth = staff([]);
  await restart({ pathname: "/store-inventory/receipt", menuItems: menu("attendance", "store-inventory*") });
  assert.deepEqual(refreshes, [], "本来就没有授权记录，不用补拉账号");
  assert.deepEqual(intervals, [5 * 60_000], "闭店只能靠定时核对发现");
  emitApiForbidden();
  assert.deepEqual(refreshes.splice(0), [10_000], "闭店后接口先报 403，随即核对");
  await update({ menuItems: menu("attendance") });
  assert.deepEqual(exits, ["/(shell)/workbench"]);
  assert.deepEqual(alerts, ["lost.title(workbench:routes.storeInventory)|lost.reasons.offShift"]);
  // 同时有店长授的功能：那一个照旧要补拉账号。
  await restart({ menuItems: menu("packing*", "store-inventory*") });
  assert.deepEqual(refreshes.splice(0), [60_000]);
  // 订货推荐同样打卡就出现：停在供应商明细页时闭店，退回工作台并说清原因；也不用补拉账号。
  await restart({ pathname: "/store-reorder/supplier", menuItems: menu("attendance", "store-reorder*") });
  assert.deepEqual(refreshes, [], "订货推荐也没有授权记录，不用补拉账号");
  await update({ menuItems: menu("attendance") });
  assert.deepEqual(exits, ["/(shell)/workbench"]);
  assert.deepEqual(alerts, ["lost.title(workbench:routes.storeReorder)|lost.reasons.offShift"]);
  // 菜单里没有临时页面的，不定时核对。
  intervals.length = 0;
  await restart({ menuItems: menu("attendance") });
  assert.deepEqual([refreshes, intervals], [[], []]);
  globalThis.setInterval = realSetInterval;

  await act(async () => root.unmount());
  emitApiForbidden();
  assert.deepEqual(refreshes, [], "卸载后退订");
  console.log("use-temporary-access-sync.test.ts: ok");
}

void run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
