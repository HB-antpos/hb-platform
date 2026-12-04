import assert from "node:assert/strict";
import { test } from "node:test";

import { observeRecoveryOperations, reportRecoveryError } from "./recovery-error-report";

import type { ApplicationLogDraft } from "@/core/logging/application-log";
import { installSwallowedErrorSink } from "@/core/logging/swallowed-error-log";

type Operations = {
  list(): Promise<readonly string[]>;
  recoverOriginalPayment(recordId: string): Promise<void | "completed">;
  submitManualVerification(input: Readonly<{ recordId: string; note: string }>): Promise<void>;
  listRefundSettlements?(): Promise<readonly string[]>;
};

test("恢复中心接口包装：失败先上报再原样抛出，成功返回值原样透传，可选方法缺省仍为 undefined", async () => {
  const drafts: ApplicationLogDraft[] = [];
  const uninstall = installSwallowedErrorSink((draft) => drafts.push(draft));
  try {
    const loadError = Object.assign(new Error("db locked"), { code: "SQLITE_BUSY" });
    const operations = observeRecoveryOperations<Operations>({
      list: async () => { throw loadError; },
      recoverOriginalPayment: async () => "completed",
      submitManualVerification: async () => {
        throw new Error("PAYMENT_RECOVERY_AUTHORIZATION_DENIED");
      },
    });

    await assert.rejects(operations.list(), (error) => error === loadError);
    assert.equal(await operations.recoverOriginalPayment("rec-1"), "completed");
    assert.equal(operations.listRefundSettlements, undefined);
    await assert.rejects(
      operations.submitManualVerification({ recordId: "rec-2", note: "secret note" }),
      /PAYMENT_RECOVERY_AUTHORIZATION_DENIED/u,
    );

    assert.equal(drafts.length, 2, "成功调用不上报");
    assert.equal(drafts[0]?.category, "payment-recovery.diagnostic");
    assert.equal(drafts[0]?.level, "Error");
    assert.equal(drafts[0]?.error, loadError);
    assert.equal(drafts[0]?.properties?.action, "operations.list");
    assert.equal(drafts[0]?.properties?.errorCode, "RECOVERY_LOAD_FAILED");
    assert.equal(drafts[0]?.properties?.errorOwnCode, "SQLITE_BUSY");
    assert.equal(drafts[1]?.properties?.action, "operations.submitManualVerification");
    assert.equal(drafts[1]?.properties?.["ctx.recordId"], "rec-2");
    assert.equal(
      JSON.stringify(drafts[1]?.properties).includes("secret note"),
      false,
      "核实备注不进上下文",
    );
  } finally {
    uninstall();
  }
});

test("页面处补报：接口包装已报过的同一异常不重复记，适配器自己抛的异常照常记", async () => {
  const drafts: ApplicationLogDraft[] = [];
  const uninstall = installSwallowedErrorSink((draft) => drafts.push(draft));
  try {
    const failure = new Error("provider offline");
    const operations = observeRecoveryOperations({
      checkRefundSettlements: async (): Promise<void> => { throw failure; },
    });
    await operations.checkRefundSettlements().catch((error: unknown) => {
      reportRecoveryError({ action: "check-refund-settlements", errorCode: "RECOVERY_ACTION_FAILED", error });
    });
    reportRecoveryError({ action: "check-refund-settlements", error: new Error("RECOVERY_BUSY") });

    assert.deepEqual(
      drafts.map((draft) => [draft.properties?.action, draft.level]),
      [
        ["operations.checkRefundSettlements", "Warning"],
        ["check-refund-settlements", "Warning"],
      ],
    );
  } finally {
    uninstall();
  }
});

test("未安装出口时包装照常透传，不抛额外错误", async () => {
  const operations = observeRecoveryOperations({
    parkCurrent: async (): Promise<void> => { throw new Error("ACTIVE_PRICING_CART_BUSY"); },
  });
  await assert.rejects(operations.parkCurrent(), /ACTIVE_PRICING_CART_BUSY/u);
});
