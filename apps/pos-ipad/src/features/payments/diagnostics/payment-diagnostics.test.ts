import assert from "node:assert/strict";
import { test } from "node:test";

import {
  reportPaymentDiagnostic,
  toPaymentDiagnosticLogDraft,
  toPaymentRecoveryCenterLogDraft,
  type PaymentDiagnosticEvent,
} from "./payment-diagnostics";

const baseEvent: PaymentDiagnosticEvent = {
  stage: "recover-attempt",
  errorCode: "PAYMENT_RECOVERY_FAILED",
  orderGuid: "c98e427a-aa40-4000-8000-000000000001",
  attemptId: "attempt-1",
  provider: "manual-card",
  attemptState: "Created",
  error: Object.assign(new Error("Payment attempt changed during recovery."), {
    name: "PaymentAttemptStateError",
    code: "PAYMENT_ATTEMPT_CAS_CONFLICT",
  }),
};

test("恢复失败的诊断保留阶段、错误码、尝试状态与原始异常", () => {
  const draft = toPaymentDiagnosticLogDraft(baseEvent);
  assert.equal(draft.level, "Warning");
  assert.equal(draft.category, "payment.diagnostic");
  assert.equal(draft.message, "Payment recover-attempt failed.");
  assert.equal(draft.error, baseEvent.error, "原始异常交给中心日志统一脱敏");
  assert.deepEqual(draft.properties, {
    stage: "recover-attempt",
    errorCode: "PAYMENT_RECOVERY_FAILED",
    orderGuid: "c98e427a-aa40-4000-8000-000000000001",
    attemptId: "attempt-1",
    provider: "manual-card",
    attemptState: "Created",
    errorName: "PaymentAttemptStateError",
    errorOwnCode: "PAYMENT_ATTEMPT_CAS_CONFLICT",
  });
});

test("缺失的字段用固定占位，非 Error 异常也能描述", () => {
  const draft = toPaymentDiagnosticLogDraft({
    ...baseEvent,
    stage: "start-attempt",
    errorCode: null,
    attemptId: null,
    provider: null,
    attemptState: null,
    error: "boom",
  });
  assert.deepEqual(draft.properties, {
    stage: "start-attempt",
    errorCode: "none",
    orderGuid: baseEvent.orderGuid,
    attemptId: "none",
    provider: "unknown",
    attemptState: "unknown",
    errorName: "string",
    errorOwnCode: "none",
  });
  assert.equal(
    (toPaymentDiagnosticLogDraft({ ...baseEvent, error: null }).properties as Record<string, unknown>)
      .errorName,
    "null",
  );
});

test("付款页动作诊断带动作名；尚未建单时订单号记 none", () => {
  const draft = toPaymentDiagnosticLogDraft({
    ...baseEvent,
    stage: "presenter-action",
    action: "submit-selected",
    errorCode: "PAYMENT_CHECKOUT_FAILED",
    orderGuid: null,
    attemptId: null,
    provider: "cash",
    attemptState: "ready",
  });
  assert.equal(draft.message, "Payment presenter-action failed.");
  assert.deepEqual(draft.properties, {
    stage: "presenter-action",
    errorCode: "PAYMENT_CHECKOUT_FAILED",
    orderGuid: "none",
    action: "submit-selected",
    attemptId: "none",
    provider: "cash",
    attemptState: "ready",
    errorName: "PaymentAttemptStateError",
    errorOwnCode: "PAYMENT_ATTEMPT_CAS_CONFLICT",
  });
});

test("恢复中心入口诊断：请求记 Information，被送走与移交失败记 Warning 并带原始异常", () => {
  const opened = toPaymentRecoveryCenterLogDraft("open-requested");
  assert.equal(opened.level, "Information");
  assert.equal(opened.category, "payment.recovery-center");
  assert.equal("error" in opened, false, "没有异常时不带 error 字段");
  assert.deepEqual(opened.properties, {
    reason: "open-requested",
    errorName: "none",
    errorOwnCode: "none",
  });

  const denied = toPaymentRecoveryCenterLogDraft("missing-payment-view-permission");
  assert.equal(denied.level, "Warning");
  assert.equal(denied.message, "Payment recovery center: missing-payment-view-permission.");

  const parkError = Object.assign(new Error("lease mismatch"), {
    code: "PAYMENT_RECOVERY_PARKED_LEASE_MISMATCH",
  });
  const parked = toPaymentRecoveryCenterLogDraft("initial-park-failed", parkError);
  assert.equal(parked.error, parkError);
  assert.deepEqual(parked.properties, {
    reason: "initial-park-failed",
    errorName: "Error",
    errorOwnCode: "PAYMENT_RECOVERY_PARKED_LEASE_MISMATCH",
  });
});

test("上报器抛错不会影响付款流程；未配置上报器时静默", () => {
  assert.doesNotThrow(() =>
    reportPaymentDiagnostic(() => {
      throw new Error("log store full");
    }, baseEvent),
  );
  assert.doesNotThrow(() => reportPaymentDiagnostic(undefined, baseEvent));
  const seen: PaymentDiagnosticEvent[] = [];
  reportPaymentDiagnostic((event) => seen.push(event), baseEvent);
  assert.deepEqual(seen, [baseEvent]);
});
