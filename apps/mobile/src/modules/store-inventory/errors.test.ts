// 报错：错误码从两种返回里取；中文直接用后端的说明，英文换成自己的说法。
import assert from "node:assert/strict";
import test from "node:test";
import { AxiosError, type AxiosResponse } from "axios";
import en from "@/locales/en/screens/storeInventory.json";
import zh from "@/locales/zh/screens/storeInventory.json";
import { inventoryErrorCode, inventoryErrorMessage, isChangedElsewhere, isUnanswered } from "./errors";

/** HTTP 4xx：错误码在 response.data.errorCode。 */
const rejected = (status: number, errorCode: string, message: string) =>
  new AxiosError("Request failed", "ERR_BAD_REQUEST", undefined, undefined, { status, data: { success: false, errorCode, message } } as AxiosResponse);

const t = (key: string) => key;

test("错误码：4xx 和 success=false 两种都认，不是库存接口的不认", () => {
  assert.equal(inventoryErrorCode(rejected(409, "INVENTORY_BUSY", "x")), "INVENTORY_BUSY");
  assert.equal(inventoryErrorCode(Object.assign(new Error("x"), { code: "DOCUMENT_NOT_FOUND" })), "DOCUMENT_NOT_FOUND");
  assert.equal(inventoryErrorCode(rejected(409, "SOMETHING_ELSE", "x")), null);
  assert.equal(inventoryErrorCode(new AxiosError("Network Error", "ERR_NETWORK")), null);
  assert.equal(inventoryErrorCode(undefined), null);
});

test("单据在别处被动过的要重新取；库存正忙、没权限的不用", () => {
  for (const code of ["DOCUMENT_ALREADY_RECEIVED", "DOCUMENT_CHANGED", "DOCUMENT_NOT_RECEIVED", "DOCUMENT_NOT_FOUND", "NOTHING_TO_RECEIVE", "INVENTORY_NOT_ENABLED"]) {
    assert.equal(isChangedElsewhere(rejected(409, code, "x")), true, code);
  }
  assert.equal(isChangedElsewhere(rejected(409, "INVENTORY_BUSY", "x")), false);
  assert.equal(isChangedElsewhere(rejected(409, "UNDO_DISPATCH_FIRST", "x")), false, "单据没变，换个原因就能撤");
  assert.equal(isChangedElsewhere(rejected(403, "INVENTORY_STORE_NOT_ALLOWED", "x")), false);
  assert.equal(isChangedElsewhere(new Error("x")), false);
});

test("没等到准话的才说不确定：断网、超时、网关报错；有错误码的、4xx 的是明确没成", () => {
  assert.equal(isUnanswered(new AxiosError("Network Error", "ERR_NETWORK")), true);
  assert.equal(isUnanswered(new AxiosError("timeout of 15000ms exceeded", "ECONNABORTED")), true);
  assert.equal(isUnanswered(rejected(502, "", "")), true);
  assert.equal(isUnanswered(rejected(503, "INVENTORY_BUSY", "x")), false);
  assert.equal(isUnanswered(rejected(400, "", "")), false);
  assert.equal(isUnanswered(Object.assign(new Error("x"), { apiBusinessError: true })), false, "200 但 success=false 的也是准话");
});

test("中文显示后端的说明，英文显示自己的说法，后端没给说明时中文也用自己的", () => {
  const error = rejected(409, "INVENTORY_BUSY", "库存正在更新，请稍后再试");
  assert.equal(inventoryErrorMessage(error, t, "zh"), "库存正在更新，请稍后再试");
  assert.equal(inventoryErrorMessage(error, t, "en"), "storeInventory:errors.busy");
  assert.equal(inventoryErrorMessage(rejected(409, "INVENTORY_BUSY", ""), t, "zh"), "storeInventory:errors.busy");
});

test("断网这类通用错误用公用的说法", () => {
  assert.match(inventoryErrorMessage(new AxiosError("Network Error", "ERR_NETWORK"), t, "zh"), /^common:/);
});

test("每个错误码的说法中英文都有", () => {
  const codes = [
    "INVALID_REQUEST", "INVENTORY_NOT_ALLOWED", "INVENTORY_STORE_NOT_ALLOWED", "INVENTORY_NOT_ENABLED", "INVENTORY_BUSY", "PRODUCT_NOT_FOUND",
    "DOCUMENT_NOT_FOUND", "DOCUMENT_BEFORE_ENABLED", "DOCUMENT_ALREADY_RECEIVED", "DOCUMENT_CHANGED", "DOCUMENT_NOT_RECEIVED",
    "ORDER_NOT_COMPLETED", "NOTHING_TO_RECEIVE", "UNDO_DISPATCH_FIRST",
    "INVENTORY_NOT_READY", "COUNT_AREA_NOT_FOUND", "COUNT_AREA_NAME_EXISTS", "COUNT_AREA_IN_USE", "COUNT_NOT_FOUND", "COUNT_NOT_OPEN",
    "COUNT_CHANGED", "COUNT_EMPTY", "COUNT_MISSING_UNDECIDED", "COUNT_LINE_INVALID",
    "ADJUSTMENT_NOT_FOUND", "ADJUSTMENT_CONFLICT", "PHOTO_INVALID", "PHOTO_STORAGE_FAILED",
  ];
  for (const code of codes) {
    const key = inventoryErrorMessage(rejected(409, code, ""), t, "en").replace("storeInventory:errors.", "");
    assert.equal(typeof zh.errors[key as keyof typeof zh.errors], "string", `zh 缺少 ${code}`);
    assert.equal(typeof en.errors[key as keyof typeof en.errors], "string", `en 缺少 ${code}`);
  }
});
