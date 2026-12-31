import assert from "node:assert/strict";
import test from "node:test";

import { classifyScreenMessageEnvironment } from "./screen-message-environment";
import {
  formatScreenMessageClock,
  isPaymentPath,
  toSingleLine,
} from "./screen-message-format";

const SAFE = { canRestart: true, reason: null } as const;

test("空闲 = 可以安全装更新，并且不在付款页", () => {
  assert.deepEqual(classifyScreenMessageEnvironment(SAFE, false), {
    idle: true,
    cardBusy: false,
    selling: false,
  });
  assert.deepEqual(classifyScreenMessageEnvironment(SAFE, true), {
    idle: false,
    cardBusy: true,
    selling: true,
  });
});

test("购物车有商品、付款或恢复在进行都不算空闲", () => {
  for (const reason of [
    "active-cart",
    "unresolved-payment",
    "pending-durable-write",
    "recovery-required",
    "fulfilment-in-flight",
    "invalid-safety-snapshot",
  ] as const) {
    assert.equal(
      classifyScreenMessageEnvironment({ canRestart: false, reason }, false)
        .idle,
      false,
      reason,
    );
  }
});

test("只是后台在同步 / 更新目录：仍算空闲", () => {
  for (const reason of [
    "catalog-refresh-in-flight",
    "sync-audit-in-flight",
  ] as const) {
    assert.deepEqual(
      classifyScreenMessageEnvironment({ canRestart: false, reason }, false),
      { idle: true, cardBusy: false, selling: false },
      reason,
    );
  }
});

test("刷卡进行中 = 在付款页或有没结清的付款；移交恢复中心的分期不算", () => {
  assert.equal(
    classifyScreenMessageEnvironment(
      { canRestart: false, reason: "unresolved-payment" },
      false,
    ).cardBusy,
    true,
  );
  assert.equal(
    classifyScreenMessageEnvironment(
      {
        canRestart: false,
        reason: "unresolved-payment",
        detail: "payment-linkly-ack",
      },
      false,
    ).cardBusy,
    true,
  );
  assert.equal(
    classifyScreenMessageEnvironment(
      {
        canRestart: false,
        reason: "unresolved-payment",
        detail: "installment-parked",
      },
      false,
    ).cardBusy,
    false,
  );
  assert.equal(
    classifyScreenMessageEnvironment(
      { canRestart: false, reason: "active-cart" },
      false,
    ).cardBusy,
    false,
  );
  assert.equal(
    classifyScreenMessageEnvironment(
      { canRestart: false, reason: "active-cart" },
      true,
    ).cardBusy,
    true,
  );
});

test("在收银 = 购物车有商品、在付款页或付款没结清；后台写库、打印、恢复不算", () => {
  const selling = (reason: string, detail?: string) =>
    classifyScreenMessageEnvironment(
      { canRestart: false, reason, detail } as Parameters<
        typeof classifyScreenMessageEnvironment
      >[0],
      false,
    ).selling;
  assert.equal(selling("active-cart"), true);
  assert.equal(selling("unresolved-payment"), true);
  assert.equal(selling("unresolved-payment", "installment-parked"), false);
  for (const reason of [
    "pending-durable-write",
    "fulfilment-in-flight",
    "recovery-required",
    "catalog-refresh-in-flight",
  ]) {
    assert.equal(selling(reason), false, reason);
  }
});

test("刚收完一单：小票在打、本机在落盘、挂着的分期都不拦；购物车有商品、付款没结清、要恢复的照样拦", () => {
  const idle = (reason: string, detail?: string, onPaymentPage = false) =>
    classifyScreenMessageEnvironment(
      { canRestart: false, reason, detail } as Parameters<
        typeof classifyScreenMessageEnvironment
      >[0],
      onPaymentPage,
      true,
    ).idle;
  assert.equal(idle("fulfilment-in-flight"), true);
  assert.equal(idle("pending-durable-write"), true);
  assert.equal(idle("unresolved-payment", "installment-parked"), true);
  assert.equal(idle("active-cart"), false);
  assert.equal(idle("unresolved-payment"), false);
  assert.equal(idle("recovery-required"), false);
  assert.equal(idle("fulfilment-in-flight", undefined, true), false);
});

test("付款页判定：付款页与支付恢复页，其他页面都不是", () => {
  assert.equal(isPaymentPath("/payment"), true);
  assert.equal(isPaymentPath("/payment/"), true);
  assert.equal(isPaymentPath("/payment-recovery"), true);
  for (const path of ["/", "/sales", "/login", "/ordering", "/settings", "", null]) {
    assert.equal(isPaymentPath(path), false, String(path));
  }
});

test("发送时间按本机时区显示成 HH:mm，消息条正文压成一行", () => {
  const local = new Date(2026, 11, 9, 14, 5, 30).getTime();
  assert.equal(formatScreenMessageClock(local), "14:05");
  assert.equal(
    formatScreenMessageClock(new Date(2026, 11, 9, 0, 7).getTime()),
    "00:07",
  );
  assert.equal(formatScreenMessageClock(Number.NaN), "--:--");
  assert.equal(toSingleLine("第一行\n\n  第二行\t结尾 "), "第一行 第二行 结尾");
});
