// 报错：错误码从两种返回里取；中文直接用后端的说明，英文换成自己的说法。
import assert from "node:assert/strict";
import test from "node:test";
import { AxiosError, type AxiosResponse } from "axios";
import en from "@/locales/en/screens/storeInventory.json";
import zh from "@/locales/zh/screens/storeInventory.json";
import { inventoryErrorCode, inventoryErrorMessage, isChangedElsewhere } from "./errors";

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
  assert.equal(isChangedElsewhere(rejected(403, "INVENTORY_STORE_NOT_ALLOWED", "x")), false);
  assert.equal(isChangedElsewhere(new Error("x")), false);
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
    "ORDER_NOT_COMPLETED", "NOTHING_TO_RECEIVE",
  ];
  for (const code of codes) {
    const key = inventoryErrorMessage(rejected(409, code, ""), t, "en").replace("storeInventory:errors.", "");
    assert.equal(typeof zh.errors[key as keyof typeof zh.errors], "string", `zh 缺少 ${code}`);
    assert.equal(typeof en.errors[key as keyof typeof en.errors], "string", `en 缺少 ${code}`);
  }
});
