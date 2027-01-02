// 报错：错误码从两种返回里取；中文直接用后端的说明，英文换成自己的说法。
import assert from "node:assert/strict";
import test from "node:test";
import { AxiosError, type AxiosResponse } from "axios";
import en from "@/locales/en/screens/storeReorder.json";
import zh from "@/locales/zh/screens/storeReorder.json";
import { isChangedElsewhere, isRefused, reorderErrorCode, reorderErrorMessage } from "./errors";

/** HTTP 4xx：错误码在 response.data.errorCode。 */
const rejected = (status: number, errorCode: string | undefined, message: string) =>
  new AxiosError("Request failed", "ERR_BAD_REQUEST", undefined, undefined, { status, data: { success: false, errorCode, message } } as AxiosResponse);

const t = (key: string) => key;

const CODES = [
  "INVALID_REQUEST", "INVENTORY_NOT_ALLOWED", "INVENTORY_STORE_NOT_ALLOWED", "INVENTORY_NOT_ENABLED", "INVENTORY_BUSY", "PRODUCT_NOT_FOUND",
  "REORDER_STOCK_NOT_READY", "REORDER_SALES_REFRESHING", "REORDER_JUST_REFRESHED", "REORDER_WAREHOUSE_SUPPLIER",
  "REORDER_ORDER_NOT_FOUND", "REORDER_ORDER_CLOSED", "REORDER_OPPORTUNITY_NOT_FOUND", "REORDER_EXCLUSION_NOT_FOUND",
];

test("错误码：4xx 和 success=false 两种都认，不是订货推荐接口的不认", () => {
  assert.equal(reorderErrorCode(rejected(409, "REORDER_ORDER_CLOSED", "x")), "REORDER_ORDER_CLOSED");
  assert.equal(reorderErrorCode(Object.assign(new Error("x"), { code: "REORDER_OPPORTUNITY_NOT_FOUND" })), "REORDER_OPPORTUNITY_NOT_FOUND");
  assert.equal(reorderErrorCode(rejected(409, "DOCUMENT_CHANGED", "x")), null);
  assert.equal(reorderErrorCode(new AxiosError("Network Error", "ERR_NETWORK")), null);
  assert.equal(reorderErrorCode(undefined), null);
  for (const code of CODES) assert.equal(reorderErrorCode(rejected(409, code, "x")), code);
});

test("屏幕上这份已经不对了的要重新取；正忙、没权限、填错的不用", () => {
  for (const code of ["INVENTORY_NOT_ENABLED", "PRODUCT_NOT_FOUND", "REORDER_ORDER_NOT_FOUND", "REORDER_ORDER_CLOSED", "REORDER_OPPORTUNITY_NOT_FOUND"]) {
    assert.equal(isChangedElsewhere(rejected(409, code, "x")), true, code);
  }
  for (const code of ["INVENTORY_BUSY", "INVENTORY_STORE_NOT_ALLOWED", "INVALID_REQUEST", "REORDER_WAREHOUSE_SUPPLIER", "REORDER_STOCK_NOT_READY"]) {
    assert.equal(isChangedElsewhere(rejected(409, code, "x")), false, code);
  }
  assert.equal(isChangedElsewhere(new Error("x")), false);
});

test("账号做不了这件事：没登录、没权限；别的失败可以接着试下一个", () => {
  assert.deepEqual([isRefused(rejected(401, undefined, "x")), isRefused(rejected(403, undefined, "x"))], [true, true]);
  assert.deepEqual([isRefused(rejected(400, undefined, "x")), isRefused(rejected(500, undefined, "x"))], [false, false]);
  assert.deepEqual([isRefused(new AxiosError("Network Error", "ERR_NETWORK")), isRefused(new Error("x")), isRefused(null)], [false, false, false]);
});

test("中文显示后端的说明，英文显示自己的说法，后端没给说明时中文也用自己的", () => {
  // 后端的说明里可能带着具体的分钟数、商品：中文原样显示。
  const error = rejected(409, "REORDER_JUST_REFRESHED", " 这家店刚重新计算过，请 4 分钟后再试 ");
  assert.equal(reorderErrorMessage(error, t, "zh"), "这家店刚重新计算过，请 4 分钟后再试");
  assert.equal(reorderErrorMessage(error, t, "zh-CN"), "这家店刚重新计算过，请 4 分钟后再试");
  assert.equal(reorderErrorMessage(error, t, "en"), "storeReorder:errors.justRefreshed");
  assert.equal(reorderErrorMessage(rejected(409, "REORDER_JUST_REFRESHED", ""), t, "zh"), "storeReorder:errors.justRefreshed");
  // HTTP 200、success=false：错误码和说明直接在错误对象上。
  const business = Object.assign(new Error("这笔订货已经到货、失效或取消了"), { code: "REORDER_ORDER_CLOSED", apiBusinessError: true });
  assert.equal(reorderErrorMessage(business, t, "zh"), "这笔订货已经到货、失效或取消了");
  assert.equal(reorderErrorMessage(business, t, "en"), "storeReorder:errors.orderClosed");
});

test("断网这类通用错误用公用的说法；购物车接口的失败没有错误码，中文用它的说明，英文用兜底的一句", () => {
  assert.match(reorderErrorMessage(new AxiosError("Network Error", "ERR_NETWORK"), t, "zh"), /^common:/);
  assert.match(reorderErrorMessage(rejected(403, undefined, "x"), t, "en"), /^common:/);
  const cart = rejected(400, undefined, "商品不存在或已下架");
  assert.equal(reorderErrorMessage(cart, t, "zh"), "商品不存在或已下架");
  assert.equal(reorderErrorMessage(cart, t, "en"), "storeReorder:errors.unknown");
});

test("每个错误码的说法中英文都有", () => {
  for (const code of CODES) {
    const key = reorderErrorMessage(rejected(409, code, ""), t, "en").replace("storeReorder:errors.", "");
    assert.equal(typeof zh.errors[key as keyof typeof zh.errors], "string", `zh 缺少 ${code}`);
    assert.equal(typeof en.errors[key as keyof typeof en.errors], "string", `en 缺少 ${code}`);
  }
  assert.equal(typeof zh.errors.unknown, "string");
  assert.equal(typeof en.errors.unknown, "string");
});
