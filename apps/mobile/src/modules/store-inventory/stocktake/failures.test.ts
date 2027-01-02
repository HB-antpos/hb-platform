// 没传成之后怎么办：断网和服务器忙自己再试，没权限停下来，单子没了才让人清掉。
import assert from "node:assert/strict";
import test from "node:test";
import { AxiosError, type AxiosResponse } from "axios";
import { failureOf, isRetryable } from "./failures";

const rejected = (status: number, errorCode?: string) =>
  new AxiosError("x", "ERR_BAD_REQUEST", undefined, undefined, { status, data: errorCode ? { success: false, errorCode } : "<html>" } as AxiosResponse);
const kindOf = (error: unknown) => failureOf(error).kind;

test("没有响应、超时都算没连上；主动取消的不算", () => {
  for (const code of ["ERR_NETWORK", "ECONNABORTED", "ETIMEDOUT"]) assert.equal(kindOf(new AxiosError("x", code)), "offline", code);
  assert.equal(kindOf(Object.assign(new Error(), { code: "ETIMEDOUT" })), "offline");
  assert.equal(kindOf(new AxiosError("canceled", "ERR_CANCELED")), "other");
});

test("5xx、限流、库存正忙：过一会儿再试，不说成断网", () => {
  for (const error of [rejected(500), rejected(502), rejected(522), rejected(429), rejected(409, "INVENTORY_BUSY")]) {
    assert.equal(kindOf(error), "busy");
    assert.equal(isRetryable(failureOf(error)), true);
  }
});

test("没权限、登录失效：停下来，不自己再试", () => {
  for (const error of [rejected(401), rejected(403), rejected(403, "INVENTORY_NOT_ALLOWED"), Object.assign(new Error("x"), { code: "INVENTORY_STORE_NOT_ALLOWED" })]) {
    assert.equal(kindOf(error), "denied");
    assert.equal(isRetryable(failureOf(error)), false);
  }
});

test("明确说单子不存在才算没了；没带错误码的 404 不算，不能让人把录的清掉", () => {
  assert.equal(kindOf(rejected(404, "COUNT_NOT_FOUND")), "gone");
  assert.equal(kindOf(rejected(404)), "other");
  assert.equal(kindOf(rejected(409, "INVENTORY_NOT_ENABLED")), "other");
  assert.equal(kindOf(undefined), "other");
});
