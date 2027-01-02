// 各页的路径和参数，app 目录里对应的路由文件，以及换了分店或供应商时缓存键跟着换。
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { TAB_PATHS } from "../navigation/default-route";
import { shouldHidePrimaryTabBar } from "../navigation/primary-navigation";
import { storeReorderKeys } from "./query-keys";
import { ORDER_CART_ROUTE_NAME, STORE_REORDER_ROUTE_NAME, STORE_REORDER_ROUTES, supplierHref } from "./routes";

const routeDir = resolve(dirname(fileURLToPath(import.meta.url)), "../../../app/(shell)/store-reorder");

test("参数都编码", () => {
  assert.equal(supplierHref("1013", "S1"), "/store-reorder/supplier?storeCode=1013&supplierCode=S1");
  assert.equal(supplierHref("10 13", "A&B/1"), "/store-reorder/supplier?storeCode=10%2013&supplierCode=A%26B%2F1");
});

test("每个路径都有路由文件，而且只做转发", () => {
  const expected = Object.values(STORE_REORDER_ROUTES).map((path) => `${path.split("/")[2] ?? "index"}.tsx`);
  assert.deepEqual(readdirSync(routeDir).sort(), ["_layout.tsx", ...expected].sort());
  for (const name of expected) {
    assert.equal(existsSync(join(routeDir, name)), true, `缺少路由文件 ${name}`);
    const source = readFileSync(join(routeDir, name), "utf8");
    assert.ok(source.split("\n").length <= 8, `${name} 应只做转发`);
    assert.match(source, /from "@\/modules\/store-reorder\//, `${name} 应转发到订货推荐模块`);
  }
});

test("菜单名和入口路径对得上；只有供应商明细不显示底栏；购物车的菜单名没有写错", () => {
  assert.equal(TAB_PATHS[STORE_REORDER_ROUTE_NAME], "/(shell)/store-reorder");
  for (const path of Object.values(STORE_REORDER_ROUTES)) {
    assert.equal(shouldHidePrimaryTabBar(path), path === STORE_REORDER_ROUTES.supplier, path);
  }
  assert.equal(TAB_PATHS[ORDER_CART_ROUTE_NAME], "/(shell)/cart");
});

test("缓存键都挂在一个前缀下，而且带着分店和供应商：换了一家不会拿到上一家的数据", () => {
  const keys = [
    storeReorderKeys.stores(),
    storeReorderKeys.overview("1013"),
    storeReorderKeys.items("1013", "S1"),
    storeReorderKeys.opportunities("1013", "S1"),
    storeReorderKeys.placedOrders("1013", "S1"),
    storeReorderKeys.cart("1013"),
  ];
  for (const key of keys) assert.equal(key[0], storeReorderKeys.all[0], key.join("/"));
  assert.equal(new Set(keys.map((key) => key.join("/"))).size, keys.length);
  assert.notDeepEqual(storeReorderKeys.overview("1013"), storeReorderKeys.overview("1042"));
  assert.notDeepEqual(storeReorderKeys.items("1013", "S1"), storeReorderKeys.items("1013", "S2"));
  assert.notDeepEqual(storeReorderKeys.items("1013", "S1"), storeReorderKeys.items("1042", "S1"));
  assert.notDeepEqual(storeReorderKeys.opportunities("1013", "S1"), storeReorderKeys.opportunities("1013", "S2"));
  assert.notDeepEqual(storeReorderKeys.opportunities("1013", "S1"), storeReorderKeys.opportunities("1042", "S1"));
  assert.notDeepEqual(storeReorderKeys.placedOrders("1013", "S1"), storeReorderKeys.placedOrders("1013", "S2"));
  assert.notDeepEqual(storeReorderKeys.cart("1013"), storeReorderKeys.cart("1042"));
});
