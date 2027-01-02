// 各页的路径和参数，以及 app 目录里对应的路由文件。
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { TAB_PATHS } from "../navigation/default-route";
import { shouldHidePrimaryTabBar } from "../navigation/primary-navigation";
import {
  adjustHref,
  countHref,
  countRecordHref,
  countRecordsHref,
  countReviewHref,
  firstParam,
  movementsHref,
  nextSingleCountHref,
  parseDocumentType,
  productHref,
  receiptHref,
  receiptsHref,
  STORE_INVENTORY_ROUTE_NAME,
  STORE_INVENTORY_ROUTES,
  stocksHref,
  stocktakeHref,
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

test("盘点和登记的路径：带商品进来直接选中；重数要说明是重数", () => {
  assert.equal(stocktakeHref("1013"), "/store-inventory/stocktake?storeCode=1013");
  assert.equal(countHref("1013"), "/store-inventory/count?storeCode=1013");
  assert.equal(countHref("1013", undefined, { productCode: "P", setCodeId: "c1" }), "/store-inventory/count?storeCode=1013&productCode=P&setCodeId=c1");
  assert.equal(
    countHref("1013", "g1", { productCode: "P", setCodeId: "", recount: true }),
    "/store-inventory/count?storeCode=1013&countGuid=g1&productCode=P&mode=set",
  );
  assert.equal(nextSingleCountHref("1013", "g1"), "/store-inventory/count?storeCode=1013&submitted=g1");
  assert.equal(countReviewHref("1013", "g1"), "/store-inventory/count-review?storeCode=1013&countGuid=g1");
  assert.equal(countRecordsHref("1013"), "/store-inventory/count-records?storeCode=1013");
  assert.equal(countRecordHref("1013", "g1"), "/store-inventory/count-record?storeCode=1013&countGuid=g1");
  assert.equal(adjustHref("1013", "other-in"), "/store-inventory/adjust?storeCode=1013&kind=other-in");
  assert.equal(adjustHref("1013", "write-off", "P", "c1"), "/store-inventory/adjust?storeCode=1013&kind=write-off&productCode=P&setCodeId=c1");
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

test("菜单名和入口路径对得上；底部有固定操作栏的几页不显示底栏", () => {
  assert.equal(TAB_PATHS[STORE_INVENTORY_ROUTE_NAME], "/(shell)/store-inventory");
  const { receipt, count, countReview, adjust } = STORE_INVENTORY_ROUTES;
  const hidden = Object.values(STORE_INVENTORY_ROUTES).filter((path) => shouldHidePrimaryTabBar(path));
  assert.deepEqual(hidden.sort(), [receipt, count, countReview, adjust].sort());
});
