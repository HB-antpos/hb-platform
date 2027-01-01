import assert from "node:assert/strict";
import { PRICE_UPDATES_PATH, buildPriceUpdatesRoute, buildTaskProductQueryRoute, isOpenedFromPriceUpdates, isPriceUpdatesPath, parsePriceUpdatesParams } from "./navigation";

assert.equal(PRICE_UPDATES_PATH, "/(shell)/price-updates");

assert.deepEqual(buildPriceUpdatesRoute(), { pathname: "/(shell)/price-updates", params: {} });
assert.deepEqual(buildPriceUpdatesRoute({ storeCode: "1004", overdueOnly: true }), {
  pathname: "/(shell)/price-updates",
  params: { storeCode: "1004", filter: "overdue" },
});
assert.deepEqual(buildPriceUpdatesRoute({ storeCode: null, overdueOnly: false }).params, {}, "空值不写进参数");

// 构造与解析互为逆运算
const route = buildPriceUpdatesRoute({ storeCode: "1004", overdueOnly: true });
assert.deepEqual(parsePriceUpdatesParams(route.params), { storeCode: "1004", overdueOnly: true });
assert.deepEqual(parsePriceUpdatesParams({}), { storeCode: null, overdueOnly: false });
assert.deepEqual(parsePriceUpdatesParams({ storeCode: ["1005", "1006"], filter: ["overdue"] }), {
  storeCode: "1005",
  overdueOnly: true,
}, "expo-router 的参数可能是数组，取第一个");
assert.deepEqual(parsePriceUpdatesParams({ storeCode: "  ", filter: "other" }), { storeCode: null, overdueOnly: false });

assert.equal(isPriceUpdatesPath("/price-updates"), true);
assert.equal(isPriceUpdatesPath("/(shell)/price-updates"), true);
assert.equal(isPriceUpdatesPath("/price-updates/"), true);
assert.equal(isPriceUpdatesPath("/reports"), false);
assert.equal(isPriceUpdatesPath("/price-updates-old"), false);
assert.equal(isPriceUpdatesPath(null), false);

// 任务卡片「查看商品」带来源标记，商品查询页靠它显示「返回价格和标签」；别处进来的不显示
const productRoute = buildTaskProductQueryRoute({ productCode: "P-1", storeCode: "1004" });
assert.deepEqual(productRoute, {
  pathname: "/(shell)/product-query",
  params: { productCode: "P-1", storeCode: "1004", source: "price-updates" },
});
assert.equal(isOpenedFromPriceUpdates(productRoute.params.source), true);
assert.equal(isOpenedFromPriceUpdates(["price-updates"]), true, "expo-router 的参数可能是数组，取第一个");
assert.equal(isOpenedFromPriceUpdates(undefined), false);
assert.equal(isOpenedFromPriceUpdates("container-new-products"), false);
assert.equal(isOpenedFromPriceUpdates("local-supplier-invoices"), false);

console.log("price-updates/navigation.test.ts: ok");
