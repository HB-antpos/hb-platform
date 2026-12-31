import assert from "node:assert/strict";
import test from "node:test";

import { createRecoveryCenterSummary } from "./recovery-center-pending-count";

test("恢复中心角标：付款（仅待恢复）+ 分期（移交 + 阻断）+ 退货合计", async () => {
  const summary = createRecoveryCenterSummary({
    payments: async () => [
      { status: "result-unknown" },
      { status: "charged-order-incomplete" },
      { status: "review-required" },
      // 已处理 / 明确失败的付款不计入待办。
      { status: "manual-paid" },
      { status: "manual-unpaid" },
      { status: "provider-recovered" },
      { status: "payment-failed" },
    ],
    installmentsParked: async () => [{}, {}],
    installmentsBlocking: async () => true,
    returns: async () => [{}],
  });
  assert.equal(await summary.countPending(), 3 + 2 + 1 + 1);
});

test("恢复中心角标：全部为空 / 来源缺省时为 0", async () => {
  assert.equal(await createRecoveryCenterSummary({}).countPending(), 0);
  assert.equal(
    await createRecoveryCenterSummary({
      payments: async () => [],
      installmentsParked: async () => [],
      installmentsBlocking: async () => false,
      returns: async () => [],
    }).countPending(),
    0,
  );
});

test("恢复中心角标：任一路读取失败即整体失败（调用方据此不显示角标），不返回偏小的数字", async () => {
  const summary = createRecoveryCenterSummary({
    payments: async () => [{ status: "result-unknown" }],
    returns: async () => {
      throw new Error("RETURN_RECOVERY_STATE_INVALID");
    },
  });
  await assert.rejects(summary.countPending(), /RETURN_RECOVERY_STATE_INVALID/);
});

test("恢复中心角标：每次调用都重新读取来源（处理后再读得到新数字）", async () => {
  let returnsOpen = 1;
  const summary = createRecoveryCenterSummary({
    returns: async () => (returnsOpen > 0 ? [{}] : []),
  });
  assert.equal(await summary.countPending(), 1);
  returnsOpen = 0;
  assert.equal(await summary.countPending(), 0);
});

test("恢复中心角标：迟到的批准计入待办；后台复核查到时能通知正停在销售页的角标", async () => {
  const listeners = new Set<() => void>();
  const summary = createRecoveryCenterSummary({
    returns: async () => [{}],
    lateApprovals: async () => [{}, {}],
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  assert.equal(await summary.countPending(), 3);
  let notified = 0;
  const unsubscribe = summary.subscribe!(() => {
    notified += 1;
  });
  listeners.forEach((listener) => listener());
  unsubscribe();
  listeners.forEach((listener) => listener());
  assert.equal(notified, 1);
  assert.equal(createRecoveryCenterSummary({}).subscribe, undefined);
});
