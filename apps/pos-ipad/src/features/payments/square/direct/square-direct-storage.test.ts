import assert from "node:assert/strict";
import test from "node:test";

import type { SqliteConnectionPort, SqlRunResult, SqlValue } from "@hb/pos-db/core/db/types";

import type { SecureStorePort, SecureStoreWriteOptions } from "@/core/security/secure-storage";

import {
  clearSquareDirectCredentials,
  clearSquareDirectCredentialsIfLocked,
  SQUARE_DIRECT_CREDENTIAL_MAX_AGE_MS,
  SquareDirectCredentialStore,
} from "./square-direct-credential-store";
import { createSquareDirectHttpClient } from "./square-direct-http";
import { toSquareDirectLogDraft } from "./square-direct-log";
import {
  DEFAULT_SQUARE_DIRECT_SETTINGS,
  SquareDirectStateRepository,
  type SquareDirectPendingCheckout,
  type SquareDirectPendingClaim,
} from "./square-direct-state-repository";
import { SQUARE_API_VERSION } from "./square-direct-wire";

const device = { storeCode: "1042", deviceCode: "POS_1042_0047" };
const PRODUCTION_KEY = "hbpos.ipad.square-direct-credential.production.v1";
const HOUR = 60 * 60_000;

test("令牌只写进系统加密存储并限定本机；重启后同一设备能读回，有效期最多 12 小时", async () => {
  const secure = new MemorySecureStore();
  const clock = { now: 1_000_000 };
  const store = new SquareDirectCredentialStore(secure, device, () => clock.now);

  assert.equal(await store.load("Production"), null);
  assert.equal(await store.save("Production", "test-token", clock.now + 48 * HOUR), true);
  assert.deepEqual(secure.options, [{ requireThisDeviceOnly: true }]);
  assert.deepEqual([...secure.values.keys()], [PRODUCTION_KEY]);

  const restarted = new SquareDirectCredentialStore(secure, device, () => clock.now);
  const loaded = await restarted.load("Production");
  assert.equal(loaded?.accessToken, "test-token");
  assert.equal(loaded.validUntilMs, clock.now + SQUARE_DIRECT_CREDENTIAL_MAX_AGE_MS);
  assert.equal(await restarted.load("Sandbox"), null);

  clock.now += SQUARE_DIRECT_CREDENTIAL_MAX_AGE_MS;
  assert.equal(await restarted.load("Production"), null);
  assert.equal(secure.values.size, 0);
});

test("时间被调早、换了门店或设备、内容损坏：读到就删", async () => {
  const save = async (secure: MemorySecureStore) => {
    const store = new SquareDirectCredentialStore(secure, device, () => 10 * HOUR);
    assert.equal(await store.save("Production", "test-token", 20 * HOUR), true);
  };
  const cases = [
    ["时间调早", device, 9 * HOUR],
    ["换门店", { ...device, storeCode: "1013" }, 10 * HOUR],
    ["换设备号", { ...device, deviceCode: "POS_1042_0099" }, 10 * HOUR],
    ["没注册", null, 10 * HOUR],
  ] as const;
  for (const [label, current, now] of cases) {
    const secure = new MemorySecureStore();
    await save(secure);
    const store = new SquareDirectCredentialStore(secure, current, () => now);
    assert.equal(await store.load("Production"), null, label);
    assert.equal(secure.values.size, 0, label);
  }

  // 系统对时造成的 1 分钟内小幅回拨不算。
  const adjusted = new MemorySecureStore();
  await save(adjusted);
  const store = new SquareDirectCredentialStore(adjusted, device, () => 10 * HOUR - 30_000);
  assert.equal((await store.load("Production"))?.accessToken, "test-token");

  for (const raw of ["{", "[]", "null", JSON.stringify({ version: 2, accessToken: "x" })]) {
    const secure = new MemorySecureStore();
    secure.values.set(PRODUCTION_KEY, raw);
    assert.equal(
      await new SquareDirectCredentialStore(secure, device, () => 0).load("Production"),
      null,
      raw,
    );
    assert.equal(secure.values.size, 0, raw);
  }
});

test("加密存储写不进、读不出、删不掉：都当没有令牌，不抛异常，本进程也不再读回来", async () => {
  const secure = new MemorySecureStore();
  const store = new SquareDirectCredentialStore(secure, device, () => 0);
  secure.failSet = true;
  assert.equal(await store.save("Production", "test-token", HOUR), false);
  assert.equal(await store.load("Production"), null);

  secure.failSet = false;
  assert.equal(await store.save("Production", "test-token", HOUR), true);
  secure.failRemove = true;
  await store.removeAll();
  assert.equal(secure.values.size, 1, "系统存储确实没删掉");
  assert.equal(await store.load("Production"), null);

  secure.failGet = true;
  const restarted = new SquareDirectCredentialStore(secure, device, () => 0);
  assert.equal(await restarted.load("Production"), null);
  for (const [token, validUntil] of [["", HOUR], ["  ", HOUR], ["test-token", -1], ["test-token", Number.NaN]] as const) {
    assert.equal(await restarted.save("Production", token, validUntil), false);
  }
});

test("注销设备时两个环境的令牌都清掉，清不掉要让注销流程知道", async () => {
  const secure = new MemorySecureStore();
  const store = new SquareDirectCredentialStore(secure, device, () => 0);
  await store.save("Production", "test-token", HOUR);
  await store.save("Sandbox", "test-token", HOUR);
  secure.values.set("hbpos.ipad.other", "keep");
  await clearSquareDirectCredentials(secure);
  assert.deepEqual([...secure.values.keys()], ["hbpos.ipad.other"]);
  secure.failRemove = true;
  await assert.rejects(clearSquareDirectCredentials(secure));
});

test("本机开关默认关；损坏按关闭处理；待登记清单坏一条只丢一条", async () => {
  const db = new FakeAppSettings();
  const repository = new SquareDirectStateRepository(db, () => "2026-12-07T00:00:00.000Z");
  assert.deepEqual(await repository.loadSettings(), DEFAULT_SQUARE_DIRECT_SETTINGS);
  assert.deepEqual(await repository.loadPending(), []);

  const settings = {
    enabled: true,
    serverState: "enabled",
    serverCheckedAtIso: "2026-12-07T00:00:00.000Z",
  } as const;
  await repository.saveSettings(settings);
  assert.deepEqual(await repository.loadSettings(), settings);

  const item: SquareDirectPendingCheckout = {
    environment: "Production",
    checkoutId: "checkout-1",
    paymentId: null,
    needsOrigin: true,
    needsPaymentLink: false,
    ...device,
    createdAtIso: "2026-12-07T00:00:00.000Z",
  };
  await repository.savePending([item]);
  assert.deepEqual(await repository.loadPending(), [item]);
  assert.deepEqual([...db.rows.keys()], ["square_direct_v1", "square_direct_pending_v1"]);

  db.rows.set("square_direct_pending_v1", JSON.stringify([{ ...item, checkoutId: "" }, 1, item]));
  assert.deepEqual(await repository.loadPending(), [item]);
  for (const raw of ["{", "[]", JSON.stringify({ enabled: "true" })]) {
    db.rows.set("square_direct_v1", raw);
    assert.equal((await repository.loadSettings()).enabled, false, raw);
  }
});

test("待认领的退款单独存；坏一条只丢一条，金额读不懂的不留", async () => {
  const db = new FakeAppSettings();
  const repository = new SquareDirectStateRepository(db, () => "2026-12-07T00:00:00.000Z");
  assert.deepEqual(await repository.loadClaims(), []);
  const claim: SquareDirectPendingClaim = {
    environment: "Production",
    refundId: "refund-1",
    paymentId: "payment-1",
    amountCents: 250,
    currency: "AUD",
    cashierId: "cashier-1",
    ...device,
    createdAtIso: "2026-12-07T00:00:00.000Z",
  };
  const withoutCashier = { ...claim, refundId: "refund-2", cashierId: null };
  await repository.saveClaims([claim, withoutCashier]);
  assert.deepEqual(await repository.loadClaims(), [claim, withoutCashier]);
  assert.deepEqual([...db.rows.keys()], ["square_direct_claims_v1"]);

  db.rows.set(
    "square_direct_claims_v1",
    JSON.stringify([
      1,
      { ...claim, refundId: "" },
      { ...claim, environment: "Other" },
      { ...claim, amountCents: 0 },
      { ...claim, amountCents: "250" },
      { ...claim, createdAtIso: "昨天" },
      claim,
    ]),
  );
  assert.deepEqual(await repository.loadClaims(), [claim]);
  for (const raw of ["{", "{}", "null"]) {
    db.rows.set("square_direct_claims_v1", raw);
    assert.deepEqual(await repository.loadClaims(), [], raw);
  }
});

test("直连请求只带 Square 需要的头，正文不是 JSON 时不抛", async () => {
  const calls: unknown[] = [];
  const http = createSquareDirectHttpClient(async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body, credentials: init.credentials });
    return { status: 502, text: async () => "<html>" };
  });
  const response = await http(
    { method: "GET", url: "https://connect.squareup.com/v2/payments/p-1", body: null },
    "test-token",
    new AbortController().signal,
  );
  assert.deepEqual(response, { status: 502, body: null });
  assert.deepEqual(calls, [
    {
      url: "https://connect.squareup.com/v2/payments/p-1",
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: "Bearer test-token",
        "Square-Version": SQUARE_API_VERSION,
        "Cache-Control": "no-cache",
      },
      body: undefined,
      credentials: "omit",
    },
  ]);
});

test("直连日志只有动作、结果、状态码和结账号或退款号", () => {
  assert.deepEqual(
    toSquareDirectLogDraft({
      operation: "claim",
      outcome: "succeeded",
      environment: "Production",
      refundId: "refund-1",
    }).properties,
    { operation: "claim", outcome: "succeeded", environment: "Production", refundId: "refund-1" },
  );
  assert.deepEqual(
    toSquareDirectLogDraft({
      operation: "create",
      outcome: "fallback",
      environment: "Production",
      reason: "http",
      httpStatus: 500,
      checkoutId: "checkout-1",
    }),
    {
      level: "Warning",
      message: "Square direct create fallback.",
      category: "payments.square-direct",
      properties: {
        operation: "create",
        outcome: "fallback",
        environment: "Production",
        reason: "http",
        httpStatus: 500,
        checkoutId: "checkout-1",
      },
    },
  );
});

test("总部停用设备后删掉令牌；设备正常时不动；安全存储出错不影响锁机", async () => {
  const secure = new MemorySecureStore();
  const store = new SquareDirectCredentialStore(secure, device, () => 10 * HOUR);
  assert.equal(await store.save("Production", "test-token", 20 * HOUR), true);
  await clearSquareDirectCredentialsIfLocked({ isLocked: async () => false }, secure);
  assert.equal(secure.values.size, 1);
  secure.failRemove = true;
  await clearSquareDirectCredentialsIfLocked({ isLocked: async () => true }, secure);
  secure.failRemove = false;
  await clearSquareDirectCredentialsIfLocked({ isLocked: async () => true }, secure);
  assert.equal(secure.values.size, 0);
});

class MemorySecureStore implements SecureStorePort {
  public readonly values = new Map<string, string>();
  public readonly options: SecureStoreWriteOptions[] = [];
  public failGet = false;
  public failSet = false;
  public failRemove = false;

  public async get(key: string): Promise<string | null> {
    if (this.failGet) throw new Error("keystore");
    return this.values.get(key) ?? null;
  }

  public async set(key: string, value: string, options: SecureStoreWriteOptions): Promise<void> {
    if (this.failSet) throw new Error("keystore");
    this.options.push(options);
    this.values.set(key, value);
  }

  public async remove(key: string): Promise<void> {
    if (this.failRemove) throw new Error("keystore");
    this.values.delete(key);
  }
}

class FakeAppSettings implements SqliteConnectionPort {
  public readonly rows = new Map<string, string>();

  public async exec(): Promise<void> {}

  public async run(sql: string, parameters: readonly SqlValue[] = []): Promise<SqlRunResult> {
    assert.match(sql, /^INSERT INTO app_settings/);
    this.rows.set(parameters[0] as string, parameters[1] as string);
    return { changes: 1, lastInsertRowId: 0 };
  }

  public async getFirst<T extends object>(_sql: string, parameters: readonly SqlValue[] = []): Promise<T | null> {
    const value = this.rows.get(parameters[0] as string);
    return value === undefined ? null : ({ setting_value: value } as T);
  }

  public async getAll<T extends object>(): Promise<readonly T[]> {
    return [];
  }

  public async withExclusiveTransaction<T>(
    operation: (transaction: SqliteConnectionPort) => Promise<T>,
  ): Promise<T> {
    return operation(this);
  }

  public async close(): Promise<void> {}
}
