import assert from "node:assert/strict";
import test from "node:test";

import {
  observeReturnPort,
  reportReturnDiagnostic,
  toReturnDiagnosticLogDraft,
  type ReturnDiagnosticEvent,
} from "./return-diagnostics";

class SecretPort {
  readonly #name = "ledger-1";
  public label = "plain";

  public name(): string {
    return this.#name;
  }

  public async boom(_input: unknown): Promise<never> {
    throw Object.assign(new Error("db locked"), { code: "SQLITE_BUSY" });
  }

  public syncBoom(): never {
    throw new RangeError("sync failure");
  }

  public async outcome(_input: unknown): Promise<{ status: string }> {
    return { status: "unknown" };
  }

  public async fine(_input: unknown): Promise<{ status: string }> {
    return { status: "completed" };
  }
}

function collect(): { events: ReturnDiagnosticEvent[]; report(e: ReturnDiagnosticEvent): void } {
  const events: ReturnDiagnosticEvent[] = [];
  return { events, report: (event) => { events.push(event); } };
}

test("端口抛错：先上报原始异常与白名单上下文，再原样抛出同一个异常", async () => {
  const { events, report } = collect();
  const port = observeReturnPort("cashRefund", new SecretPort(), report);
  const input = {
    actionId: "action-1",
    allocationId: "alloc-1",
    // 下面三项不在白名单里，绝不能进诊断
    amountCents: 700,
    protectedRecoveryKey: "SECRET-KEY",
    cardNumber: "4111111111111111",
  };
  let thrown: unknown;
  try {
    await port.boom(input);
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown instanceof Error);
  assert.equal((thrown as Error).message, "db locked");
  assert.equal(events.length, 1);
  assert.equal(events[0]?.stage, "cashRefund.boom");
  assert.equal(events[0]?.error, thrown);
  assert.deepEqual(events[0]?.context, { actionId: "action-1", allocationId: "alloc-1" });
  assert.equal(JSON.stringify(events[0]).includes("SECRET-KEY"), false);
  assert.equal(JSON.stringify(events[0]).includes("4111"), false);
});

test("同步抛错同样上报并原样抛出；正常返回不上报；私有字段与普通属性照常工作", async () => {
  const { events, report } = collect();
  const port = observeReturnPort("ledger", new SecretPort(), report);
  assert.throws(() => port.syncBoom(), RangeError);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.stage, "ledger.syncBoom");

  assert.equal(port.name(), "ledger-1");
  assert.equal(port.label, "plain");
  assert.deepEqual(await port.fine({ actionId: "a" }), { status: "completed" });
  assert.equal(events.length, 1);
});

test("watchOutcome：端口没抛错但返回 unknown 也记一笔；completed 不记；未开启时不记", async () => {
  const watched = collect();
  const port = observeReturnPort("onlineRefund", new SecretPort(), watched.report, {
    watchOutcome: true,
  });
  assert.deepEqual(await port.outcome({ actionId: "a1", status: "submitted" }), { status: "unknown" });
  await port.fine({ actionId: "a1" });
  assert.equal(watched.events.length, 1);
  assert.equal(watched.events[0]?.outcomeStatus, "unknown");
  assert.equal(watched.events[0]?.error, undefined);
  assert.deepEqual(watched.events[0]?.context, { actionId: "a1", status: "submitted" });

  const quiet = collect();
  await observeReturnPort("ledger", new SecretPort(), quiet.report).outcome({});
  assert.equal(quiet.events.length, 0);
});

test("没有上报器时原样返回端口；上报器自己抛错不影响退货流程", async () => {
  const raw = new SecretPort();
  assert.equal(observeReturnPort("ledger", raw, undefined), raw);

  const port = observeReturnPort("ledger", new SecretPort(), () => {
    throw new Error("log down");
  });
  await assert.rejects(() => port.boom({}), /db locked/);
  assert.doesNotThrow(() =>
    reportReturnDiagnostic(() => { throw new Error("x"); }, { stage: "s", context: {} }),
  );
});

test("日志草稿：异常写 error 与类型 / 自带错误码；结果类不带 error；类别固定为 return.diagnostic", () => {
  const failed = toReturnDiagnosticLogDraft({
    stage: "ledger.recordAllocationOutcome",
    error: Object.assign(new TypeError("constraint failed"), { code: "SQLITE_CONSTRAINT" }),
    context: { actionId: "a1" },
  });
  assert.equal(failed.category, "return.diagnostic");
  assert.equal(failed.level, "Warning");
  assert.equal(failed.message, "Return ledger.recordAllocationOutcome failed.");
  assert.ok(failed.error instanceof TypeError);
  assert.deepEqual(failed.properties, {
    stage: "ledger.recordAllocationOutcome",
    outcomeStatus: "none",
    errorName: "TypeError",
    errorOwnCode: "SQLITE_CONSTRAINT",
    actionId: "a1",
  });

  const outcome = toReturnDiagnosticLogDraft({
    stage: "cashRefund.submit",
    outcomeStatus: "unknown",
    context: {},
  });
  assert.equal(outcome.message, "Return cashRefund.submit returned unknown.");
  assert.equal("error" in outcome, false);
  assert.equal(outcome.properties?.errorName, "none");
});
