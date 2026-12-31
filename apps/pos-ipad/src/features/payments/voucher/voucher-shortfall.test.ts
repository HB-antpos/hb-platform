import assert from "node:assert/strict";
import test from "node:test";

import {
  createVoucherBalanceLookup,
  previewVoucherShortfall,
  type VoucherBalanceQueryPort,
} from "./voucher-shortfall";

function api(voucher: Record<string, unknown> | null): VoucherBalanceQueryPort {
  return {
    query: async () =>
      ({ found: voucher !== null, voucher }) as Awaited<
        ReturnType<VoucherBalanceQueryPort["query"]>
      >,
  };
}

const usable = {
  voucherCode: "RFAB12",
  storeCode: "1042",
  status: "1",
  remainingAmount: 2,
};

test("查余额：只认本店、可用、金额合法的同一张券，其余返回 null", async () => {
  assert.equal(await createVoucherBalanceLookup(api(usable), "1042")("rfab12"), 200);
  assert.equal(
    await createVoucherBalanceLookup(api({ ...usable, remainingAmount: 0 }), "1042")("RFAB12"),
    0,
  );
  for (const voucher of [
    null,
    { ...usable, voucherCode: "OTHER" },
    { ...usable, storeCode: "1017" },
    { ...usable, status: "2" },
    { ...usable, remainingAmount: -1 },
    { ...usable, remainingAmount: 1.005 },
    { ...usable, remainingAmount: "2" },
  ]) {
    assert.equal(await createVoucherBalanceLookup(api(voucher), "1042")("RFAB12"), null);
  }
});

test("查余额：接口出错返回 null，不向外抛", async () => {
  const failing: VoucherBalanceQueryPort = {
    query: async () => {
      throw new Error("offline");
    },
  };
  assert.equal(await createVoucherBalanceLookup(failing, "1042")("RFAB12"), null);
});

const aud = (cents: number) => ({ currency: "AUD" as const, cents });

function preview(
  override: Partial<Parameters<typeof previewVoucherShortfall>[0]> = {},
) {
  return previewVoucherShortfall({
    lookup: async () => 200,
    readVoucherCode: () => "RFAB12",
    requested: aud(900),
    remaining: aud(900),
    isActive: () => true,
    ...override,
  });
}

test("预查：余额小于本次金额才判不足", async () => {
  assert.deepEqual(await preview(), {
    kind: "shortfall",
    requestedCents: 900,
    balanceCents: 200,
  });
  for (const lookup of [async () => 900, async () => 5_000, async () => null]) {
    assert.deepEqual(await preview({ lookup }), { kind: "proceed" });
  }
  assert.deepEqual(
    await preview({
      lookup: async () => {
        throw new Error("boom");
      },
    }),
    { kind: "proceed" },
  );
});

test("预查：缺券码 / 缺查询 / 金额超出剩余时不查，交给提交校验", async () => {
  let calls = 0;
  const lookup = async () => {
    calls += 1;
    return 0;
  };
  for (const override of [
    { readVoucherCode: () => "" },
    { requested: null },
    { requested: aud(0) },
    { requested: aud(901) },
  ]) {
    assert.deepEqual(await preview({ lookup, ...override }), { kind: "proceed" });
  }
  assert.deepEqual(await preview({ lookup: undefined }), { kind: "proceed" });
  assert.equal(calls, 0);
});

test("预查期间取消或换了券码：结果作废", async () => {
  let code = "RFAB12";
  assert.deepEqual(
    await preview({
      readVoucherCode: () => code,
      lookup: async () => {
        code = "";
        return 200;
      },
    }),
    { kind: "stale" },
  );
  assert.deepEqual(await preview({ isActive: () => false }), { kind: "stale" });
});
