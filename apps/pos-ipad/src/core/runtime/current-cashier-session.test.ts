import assert from "node:assert/strict";
import test from "node:test";

import {
  CurrentCashierSession,
  CurrentCashierSessionError,
} from "./current-cashier-session";

import type { CashierLoginResult } from "@/core/security/cashier-authentication";

test("只返回脱敏冻结投影，权限复制去重且原始票据不会进入可信会话", () => {
  const registry = new CurrentCashierSession();
  const permissions = [
    "Permissions.PosTerminal.Sell",
    " Permissions.PosTerminal.Sell ",
    "Permissions.PosTerminal.CashDrawer.Open",
  ];
  const summary = registry.activate(
    registry.beginAuthentication(),
    loginResult({ permissionCodes: permissions }),
    { storeCode: "S1", deviceCode: "IPAD-1" },
  );
  permissions.push("Permissions.PosTerminal.Admin");

  assert.deepEqual(summary.permissions, [
    "Permissions.PosTerminal.CashDrawer.Open",
    "Permissions.PosTerminal.Sell",
  ]);
  assert.equal(Object.isFrozen(summary), true);
  assert.equal(Object.isFrozen(summary.permissions), true);
  assert.doesNotMatch(
    JSON.stringify({ summary, trusted: registry.require() }),
    /authorization-secret|emergency-grant/i,
  );
});

test("界面显示名按昵称、名、cashierName 依次兜底，不改订单用的 cashierName", () => {
  const cases = [
    { nickname: " 小艾 ", givenName: "Amy", expected: "小艾" },
    { nickname: "   ", givenName: " Amy ", expected: "Amy" },
    { nickname: "", givenName: null, expected: "Amy Lee" },
    { nickname: null, givenName: "  ", expected: "Amy Lee" },
    { nickname: undefined, givenName: undefined, expected: "Amy Lee" },
    { nickname: "Big\n  Amy", givenName: "Amy", expected: "Big Amy" },
  ] as const;
  for (const { expected, ...names } of cases) {
    const registry = new CurrentCashierSession();
    const summary = registry.activate(
      registry.beginAuthentication(),
      loginResult({ cashierName: "Amy Lee", ...names }),
      { storeCode: "S1", deviceCode: "IPAD-1" },
    );
    assert.equal(summary.displayName, expected);
    assert.equal(summary.cashierName, "Amy Lee");
  }
});

test("cashierName 是邮箱账号时只显示 @ 前面的部分，@ 前为空则原样显示", () => {
  for (const [cashierName, expected] of [
    ["amy.lee@example.com", "amy.lee"],
    ["@example.com", "@example.com"],
  ] as const) {
    const registry = new CurrentCashierSession();
    const summary = registry.activate(
      registry.beginAuthentication(),
      loginResult({ cashierName }),
      { storeCode: "S1", deviceCode: "IPAD-1" },
    );
    assert.equal(summary.displayName, expected);
    assert.equal(summary.cashierName, cashierName);
  }
});

test("门店设备不匹配时不激活，旧 epoch 和 clear 后 lease 全部失效", () => {
  const registry = new CurrentCashierSession();
  const invalidEpoch = registry.beginAuthentication();
  assert.throws(
    () =>
      registry.activate(invalidEpoch, loginResult({ storeCode: "OTHER" }), {
        storeCode: "S1",
        deviceCode: "IPAD-1",
      }),
    hasCode("CASHIER_SESSION_IDENTITY_INVALID"),
  );
  assert.throws(
    () => registry.require(),
    hasCode("CURRENT_CASHIER_REQUIRED"),
  );

  const superseded = registry.beginAuthentication();
  const current = registry.beginAuthentication();
  assert.throws(
    () =>
      registry.activate(superseded, loginResult(), {
        storeCode: "S1",
        deviceCode: "IPAD-1",
      }),
    hasCode("CASHIER_AUTHENTICATION_SUPERSEDED"),
  );
  registry.activate(current, loginResult(), {
    storeCode: "S1",
    deviceCode: "IPAD-1",
  });
  const lease = registry.createLease();
  assert.equal(lease.get().cashierId, "cashier-1");
  registry.clear();
  assert.throws(
    () => lease.get(),
    hasCode("CURRENT_CASHIER_REQUIRED"),
  );
});

test("紧急登录只按可信单调有效期保留 lease，墙钟回拨不能延长且过期立即失效", () => {
  let systemUptimeMs = 10_000;
  let expiryNotifications = 0;
  const registry = new CurrentCashierSession(
    () => systemUptimeMs,
    () => {
      expiryNotifications += 1;
    },
  );
  const summary = registry.activate(
    registry.beginAuthentication(),
    {
      ...loginResult({
        isEmergencyOverride: true,
        authorizationExpiresAtUtc: "2026-07-28T10:01:00.000Z",
        emergencyGrantId: "10000000-0000-4000-8000-000000000001",
      }),
      emergencyTiming: {
        systemUptimeMs: 10_000,
        trustedNowEpochMs: Date.parse(
          "2026-07-28T10:00:00.000Z",
        ),
      },
      source: "emergency-override",
    },
    { storeCode: "S1", deviceCode: "IPAD-1" },
  );
  const lease = registry.createLease();

  assert.equal(summary.source, "emergency-override");
  assert.equal(lease.get().isEmergencyOverride, true);
  systemUptimeMs = 70_000;
  assert.throws(
    () => lease.get(),
    hasCode("CURRENT_CASHIER_REQUIRED"),
  );
  assert.throws(
    () => registry.require(),
    hasCode("CURRENT_CASHIER_REQUIRED"),
  );
  assert.equal(expiryNotifications, 1);
});

function loginResult(
  overrides: Readonly<Record<string, unknown>> = {},
): CashierLoginResult {
  return {
    source: "online",
    session: {
      authorizationToken: "authorization-secret",
      authorizationExpiresAtUtc: "2026-07-29T00:00:00.000Z",
      emergencyGrantId: "emergency-grant-secret",
      cashierId: "cashier-1",
      userGuid: "user-1",
      cashierName: "Cashier",
      storeCode: "S1",
      deviceCode: "IPAD-1",
      permissionCodes: ["Permissions.PosTerminal.Sell"],
      ...overrides,
    },
  };
}

function hasCode(
  code: CurrentCashierSessionError["code"],
): (error: unknown) => boolean {
  return (error) =>
    error instanceof CurrentCashierSessionError && error.code === code;
}
