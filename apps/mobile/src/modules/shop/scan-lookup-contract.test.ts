import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const currentDirectory = dirname(fileURLToPath(import.meta.url));
const apiSource = readFileSync(
  resolve(currentDirectory, "./api.ts"),
  "utf8",
);
const orderTypesSource = readFileSync(
  resolve(currentDirectory, "../orders/types.ts"),
  "utf8",
);

for (const matchType of [
  "barcode",
  "fallback",
  "productBarcode",
  "itemNumber",
  "productCode",
  "locationBarcode",
  "locationCode",
  "caseCode",
]) {
  assert.match(
    orderTypesSource,
    new RegExp(`\\"${matchType}\\"`),
    `扫码类型应兼容 ${matchType}`,
  );
}

assert.match(orderTypesSource, /interface StoreOrderScanLookupResult[\s\S]*matchType\?:/);
assert.match(apiSource, /normalizeStoreOrderScanLookupResult/);
assert.match(apiSource, /matchType: getStringValue\(payload\.matchType, payload\.MatchType\)/);
assert.match(
  apiSource,
  /return normalizeStoreOrderScanLookupResult\(response\.data, barcode\)/,
  "扫码 API 必须把后端 matchType 交给统一 normalizer",
);

// 只有「先查、再问件数」的入口声明认箱码；查完直接加购的旧接口不能带，否则一箱会按起订量加进去。
const lookupSource = apiSource.slice(
  apiSource.indexOf("export async function lookupProductsByBarcode"),
  apiSource.indexOf("export async function scanLookupAndAddToCart"),
);
assert.match(lookupSource, /acceptCaseCode: true/);
assert.equal(apiSource.split("acceptCaseCode").length - 1, 1, "scan-lookup-add 不得声明 acceptCaseCode");

console.log("scan-lookup-contract.test.ts: ok");
