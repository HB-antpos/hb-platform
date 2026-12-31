import assert from "node:assert/strict";
import test from "node:test";

import {
  autoParkInterruptedRecovery,
  autoParkReasonOf,
  type AutoParkOutcome,
  type AutoParkParticipant,
} from "./interrupted-recovery-auto-park";

import type { ApplicationLogDraft } from "@/core/logging/application-log";
import { toAutoParkLogDraft } from "@/core/logging/auto-park-log";
import { installSwallowedErrorSink } from "@/core/logging/swallowed-error-log";

/**
 * 自动暂存：编排器纯逻辑（先付款后分期、幂等、失败即回落、会话失效上抛）。
 * 真实 SQLite 场景见 production-payment-runtime.auto-park.test.ts / production-installment-runtime.auto-park.test.ts。
 */

function participant(
  name: string,
  trace: string[],
  options: Readonly<{
    blocking: boolean;
    park?: () => Promise<AutoParkOutcome>;
    /** 移交成功后探针是否仍报告阻断（模拟现金 / 券未结没有移交路径）。 */
    stillBlockingAfterPark?: boolean;
    probeError?: unknown;
    noPark?: boolean;
  }>,
): AutoParkParticipant {
  let blocking = options.blocking;
  return {
    async hasRecoveryRequired() {
      trace.push(`${name}:probe`);
      if (options.probeError) throw options.probeError;
      return blocking;
    },
    ...(options.noPark
      ? {}
      : {
          async autoParkInterrupted() {
            trace.push(`${name}:park`);
            const outcome = options.park
              ? await options.park()
              : { parked: true, kind: name as "payment" | "installment" };
            if (outcome.parked && !options.stillBlockingAfterPark) blocking = false;
            return outcome;
          },
        }),
  };
}

test("自动暂存：先付款后分期，两类都阻断时依次移交并各自复核", async () => {
  const trace: string[] = [];
  const result = await autoParkInterruptedRecovery({
    payments: participant("payment", trace, { blocking: true }),
    installments: participant("installment", trace, { blocking: true }),
  });
  assert.equal(result.parked, true);
  assert.deepEqual(result.parkedKinds, ["payment", "installment"]);
  assert.deepEqual(trace, [
    "payment:probe", "payment:park", "payment:probe",
    "installment:probe", "installment:park", "installment:probe",
  ]);
});

test("自动暂存：幂等——没有阻断时什么都不做，仍视为可继续", async () => {
  const trace: string[] = [];
  const result = await autoParkInterruptedRecovery({
    payments: participant("payment", trace, { blocking: false }),
    installments: participant("installment", trace, { blocking: false }),
  });
  assert.deepEqual({ parked: result.parked, kinds: result.parkedKinds }, { parked: true, kinds: [] });
  assert.deepEqual(trace, ["payment:probe", "installment:probe"]);
});

test("自动暂存：付款移交失败即回落，分期完全不碰（先付款稳定之前不动分期账本）", async () => {
  const trace: string[] = [];
  const result = await autoParkInterruptedRecovery({
    payments: participant("payment", trace, {
      blocking: true,
      park: async () => ({ parked: false, kind: "payment", reason: "PAYMENT_AUTO_PARK_ACTION_IN_FLIGHT" }),
    }),
    installments: participant("installment", trace, { blocking: true }),
  });
  assert.equal(result.parked, false);
  assert.equal(result.kind, "payment");
  assert.equal(result.stage, "park");
  assert.equal(result.reason, "PAYMENT_AUTO_PARK_ACTION_IN_FLIGHT");
  assert.deepEqual(trace, ["payment:probe", "payment:park"]);
});

test("自动暂存：付款已移交但分期是 create（必须保持阻塞）→ 整体回落，并记下已移交的付款", async () => {
  const trace: string[] = [];
  const result = await autoParkInterruptedRecovery({
    payments: participant("payment", trace, { blocking: true }),
    installments: participant("installment", trace, {
      blocking: true,
      park: async () => ({ parked: false, kind: "installment", reason: "INSTALLMENT_PARK_CREATE_NOT_ALLOWED" }),
    }),
  });
  assert.equal(result.parked, false);
  assert.equal(result.kind, "installment");
  assert.equal(result.reason, "INSTALLMENT_PARK_CREATE_NOT_ALLOWED");
  assert.deepEqual(result.parkedKinds, ["payment"]);
});

test("自动暂存：已知提示——分期阻断时付款刚探测过无阻断，直接跳过付款，不重复探测", async () => {
  const trace: string[] = [];
  const result = await autoParkInterruptedRecovery(
    {
      payments: participant("payment", trace, { blocking: false }),
      installments: participant("installment", trace, { blocking: true }),
    },
    "installment",
  );
  assert.equal(result.parked, true);
  assert.deepEqual(trace, ["installment:park", "installment:probe"]);
});

test("自动暂存：移交返回成功但复核仍阻断（无移交路径的阻断）→ 回落 AUTO_PARK_STILL_BLOCKING", async () => {
  const trace: string[] = [];
  const result = await autoParkInterruptedRecovery({
    payments: participant("payment", trace, { blocking: true, stillBlockingAfterPark: true }),
    installments: null,
  });
  assert.equal(result.parked, false);
  assert.equal(result.stage, "recheck");
  assert.equal(result.reason, "AUTO_PARK_STILL_BLOCKING");
});

test("自动暂存：端口不支持自动移交（旧实现 / 手持）→ 回落 AUTO_PARK_UNSUPPORTED", async () => {
  const result = await autoParkInterruptedRecovery({
    payments: participant("payment", [], { blocking: true, noPark: true }),
    installments: null,
  });
  assert.deepEqual(
    { parked: result.parked, stage: result.stage, reason: result.reason },
    { parked: false, stage: "unsupported", reason: "AUTO_PARK_UNSUPPORTED" },
  );
});

test("自动暂存：探针 / 移交方法抛普通异常 → 返回回落原因而不是抛出；收银员会话失效则原样抛出", async () => {
  const probeFailed = await autoParkInterruptedRecovery({
    payments: participant("payment", [], { blocking: true, probeError: new Error("SQLITE_IOERR_SIMULATED") }),
    installments: null,
  });
  assert.deepEqual(
    { parked: probeFailed.parked, stage: probeFailed.stage, reason: probeFailed.reason },
    { parked: false, stage: "probe", reason: "SQLITE_IOERR_SIMULATED" },
  );
  const parkThrew = await autoParkInterruptedRecovery({
    payments: participant("payment", [], {
      blocking: true,
      park: async () => { throw Object.assign(new Error("boom"), { code: "SOME_CODE" }); },
    }),
    installments: null,
  });
  assert.equal(parkThrew.reason, "SOME_CODE");

  const sessionGone = Object.assign(new Error("CURRENT_CASHIER_REQUIRED"), { code: "CURRENT_CASHIER_REQUIRED" });
  await assert.rejects(
    () => autoParkInterruptedRecovery({
      payments: participant("payment", [], { blocking: true, park: async () => { throw sessionGone; } }),
      installments: null,
    }),
    (error: unknown) => error === sessionGone,
  );
});

test("自动暂存：原因归一化与日志草稿不含金额 / 凭据，键名不触发敏感键过滤", () => {
  assert.equal(autoParkReasonOf(Object.assign(new Error("x"), { code: "A_CODE" })), "A_CODE");
  assert.equal(autoParkReasonOf(new Error("SOME_STABLE_CODE")), "SOME_STABLE_CODE");
  assert.equal(autoParkReasonOf(new TypeError("free text with amount 1200 cents")), "TypeError");
  assert.equal(autoParkReasonOf("string"), "UNKNOWN_ERROR");

  const ok = toAutoParkLogDraft({ parked: true, kind: "payment", parkedKinds: ["payment"] });
  assert.equal(ok.level, "Information");
  assert.equal(ok.category, "recovery.auto-park");
  const warn = toAutoParkLogDraft({
    parked: false, kind: "installment", stage: "park", reason: "INSTALLMENT_PARK_CREATE_NOT_ALLOWED", parkedKinds: [],
  });
  assert.equal(warn.level, "Warning");
  assert.deepEqual(Object.keys(warn.properties ?? {}).sort(), ["kind", "parkedBefore", "reason", "stage"]);
  for (const key of [...Object.keys(ok.properties ?? {}), ...Object.keys(warn.properties ?? {})]) {
    assert.doesNotMatch(key.toLowerCase(), /authorization|token|password|pin|secret|apikey|credential|card|pan|cvv|voucher|cookie|header/u);
  }
});

test("自动暂存回落时把原始异常写进 payment-recovery.diagnostic；会话失效上抛时不记", async () => {
  const drafts: ApplicationLogDraft[] = [];
  const uninstall = installSwallowedErrorSink((draft) => drafts.push(draft));
  try {
    const probeError = new Error("SQLITE_IOERR_SIMULATED");
    const result = await autoParkInterruptedRecovery({
      payments: participant("payment", [], { blocking: true, probeError }),
      installments: null,
    });
    assert.equal(result.reason, "SQLITE_IOERR_SIMULATED", "回落结论不变");
    assert.equal(drafts.length, 1);
    assert.equal(drafts[0]?.category, "payment-recovery.diagnostic");
    assert.equal(drafts[0]?.error, probeError);
    assert.equal(drafts[0]?.properties?.action, "auto-park-probe");
    assert.equal(drafts[0]?.properties?.errorCode, "SQLITE_IOERR_SIMULATED");
    assert.equal(drafts[0]?.properties?.["ctx.kind"], "payment");

    const sessionGone = Object.assign(new Error("CURRENT_CASHIER_REQUIRED"), { code: "CURRENT_CASHIER_REQUIRED" });
    await assert.rejects(autoParkInterruptedRecovery({
      payments: participant("payment", [], { blocking: true, park: async () => { throw sessionGone; } }),
      installments: null,
    }));
    assert.equal(drafts.length, 1, "会话失效由销售页处理，不记诊断");
  } finally {
    uninstall();
  }
});
