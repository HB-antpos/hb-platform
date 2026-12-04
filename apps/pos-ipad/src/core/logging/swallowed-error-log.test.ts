import assert from "node:assert/strict";
import { test } from "node:test";

import type { ApplicationLogDraft } from "./application-log";
import {
  installSwallowedErrorSink,
  reportSwallowedError,
  toSwallowedErrorLogDraft,
} from "./swallowed-error-log";

test("被吞异常转成 <区域>.diagnostic 日志，带动作、错误码、原始异常与带前缀的上下文", () => {
  const error = Object.assign(new Error("lease mismatch"), { code: "LEASE_MISMATCH" });
  const draft = toSwallowedErrorLogDraft({
    area: "Held-Order",
    action: "recall",
    errorCode: "HELD_ORDER_RECALL_FAILED",
    error,
    level: "Error",
    context: { orderGuid: "o-1", attempt: 2, online: false, skipped: undefined, empty: null },
  });
  assert.equal(draft.level, "Error");
  assert.equal(draft.category, "held-order.diagnostic");
  assert.equal(draft.message, "POS held-order recall failed.");
  assert.equal(draft.error, error, "原始异常交给中心日志统一脱敏");
  assert.deepEqual(draft.properties, {
    area: "held-order",
    action: "recall",
    errorCode: "HELD_ORDER_RECALL_FAILED",
    errorName: "Error",
    errorOwnCode: "LEASE_MISMATCH",
    "ctx.orderGuid": "o-1",
    "ctx.attempt": 2,
    "ctx.online": false,
  });
});

test("缺省级别为 Warning，非 Error 异常与空区域也能描述", () => {
  const draft = toSwallowedErrorLogDraft({ area: "  ", action: "load", error: "boom" });
  assert.equal(draft.level, "Warning");
  assert.equal(draft.category, "pos.diagnostic");
  assert.deepEqual(draft.properties, {
    area: "pos",
    action: "load",
    errorCode: "none",
    errorName: "string",
    errorOwnCode: "none",
  });
});

test("未安装出口时静默；出口抛错不外泄；卸载只拆自己装的出口", () => {
  assert.doesNotThrow(() => reportSwallowedError({ area: "sales", action: "x", error: null }));

  const seen: ApplicationLogDraft[] = [];
  const uninstallFirst = installSwallowedErrorSink((draft) => seen.push(draft));
  reportSwallowedError({ area: "sales", action: "add-line", error: new Error("a") });
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.category, "sales.diagnostic");

  const uninstallThrowing = installSwallowedErrorSink(() => {
    throw new Error("log store full");
  });
  assert.doesNotThrow(() => reportSwallowedError({ area: "sales", action: "y", error: null }));

  // 旧出口卸载不能拆掉后装的出口。
  uninstallFirst();
  const later: ApplicationLogDraft[] = [];
  uninstallThrowing();
  const uninstallLater = installSwallowedErrorSink((draft) => later.push(draft));
  uninstallFirst();
  reportSwallowedError({ area: "sales", action: "z", error: null });
  assert.equal(later.length, 1);
  uninstallLater();
  reportSwallowedError({ area: "sales", action: "after", error: null });
  assert.equal(later.length, 1);
});
