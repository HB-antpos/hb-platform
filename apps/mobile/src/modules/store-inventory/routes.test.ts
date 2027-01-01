// 各页的路径和参数，以及 app 目录里对应的路由文件。
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { TAB_PATHS } from "../navigation/default-route";
import { shouldHidePrimaryTabBar } from "../navigation/primary-navigation";
import {
  firstParam,
  movementsHref,
  parseDocumentType,
  productHref,
  receiptHref,
  receiptsHref,
  STORE_INVENTORY_ROUTE_NAME,
  STORE_INVENTORY_ROUTES,
  stocksHref,
} from "./routes";

const routeDir = resolve(dirname(fileURLToPath(import.meta.url)), "../../../app/(shell)/store-inventory");

test("参数都编码，空的不写进地址", () => {
  assert.equal(stocksHref("1013"), "/store-inventory/stocks?storeCode=1013");
  assert.equal(stocksHref("1013", "low"), "/store-inventory/stocks?storeCode=1013&filter=low");
  assert.equal(productHref("1013", "A&B 1"), "/store-inventory/product?storeCode=1013&productCode=A%26B%201");
  assert.equal(productHref("1013", "P", "c1", true), "/store-inventory/product?storeCode=1013&productCode=P&setCodeId=c1&fromSet=1");
  assert.equal(movementsHref("1013", "P", ""), "/store-inventory/movements?storeCode=1013&productCode=P");
  assert.equal(receiptsHref("1013"), "/store-inventory/receipts?storeCode=1013");
  assert.equal(
    receiptHref("1013", "order", "{guid}/1"),
    "/store-inventory/receipt?storeCode=1013&documentType=order&documentGuid=%7Bguid%7D%2F1",
  );
});

test("路由参数：数组取第一个，不认识的单据类型当没有", () => {
  assert.equal(firstParam(["a", "b"]), "a");
  assert.equal(firstParam(undefined), "");
  assert.equal(parseDocumentType("invoice"), "invoice");
  assert.equal(parseDocumentType(["order"]), "order");
  assert.equal(parseDocumentType("transfer"), null);
  assert.equal(parseDocumentType(undefined), null);
});

test("每个路径都有路由文件，而且只做转发", () => {
  const expected = Object.values(STORE_INVENTORY_ROUTES).map((path) => `${path.split("/")[2] ?? "index"}.tsx`);
  assert.deepEqual(readdirSync(routeDir).sort(), ["_layout.tsx", ...expected].sort());
  for (const name of expected) {
    assert.equal(existsSync(join(routeDir, name)), true, `缺少路由文件 ${name}`);
    const source = readFileSync(join(routeDir, name), "utf8");
    assert.ok(source.split("\n").length <= 8, `${name} 应只做转发`);
    assert.match(source, /from "@\/modules\/store-inventory\//, `${name} 应转发到库存模块`);
  }
});

test("菜单名和入口路径对得上；只有核对实收那页不显示底栏", () => {
  assert.equal(TAB_PATHS[STORE_INVENTORY_ROUTE_NAME], "/(shell)/store-inventory");
  for (const path of Object.values(STORE_INVENTORY_ROUTES)) {
    assert.equal(shouldHidePrimaryTabBar(path), path === STORE_INVENTORY_ROUTES.receipt, path);
  }
});
