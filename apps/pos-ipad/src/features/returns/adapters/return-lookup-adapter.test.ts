import assert from "node:assert/strict";
import test from "node:test";

import { ReturnFeatureError } from "@hb/pos-domain/features/returns/return-domain";

import {
  ReturnLookupAdapter,
  buildVoucherFundedBasis,
  decimalAmountToCents,
  type LocalReceiptReturnSnapshot,
  type LocalReturnCatalogItem,
  type LocalReturnCatalogPort,
  type LocalReturnOrderLookupPort,
  type ProtectedReturnCapacityHandle,
  type ReturnCapacityVaultInput,
  type ReturnCapacityVaultPort,
  type ReturnHistoryApiPort,
  type ReturnHistorySearchInput,
  type SquareOfflineRefundPort,
} from "./return-lookup-adapter";

import type {
  LocalReturnRecord,
  LocalReturnRecordReader,
} from "@hb/pos-db/core/db/sqlite-local-return-records";
import { HbposApiError } from "@/core/api/hbpos-api";
import type { ApplicationLogDraft } from "@/core/logging/application-log";
import { installSwallowedErrorSink } from "@/core/logging/swallowed-error-log";
import type { components } from "@hb/pos-api-client/openapi";

type OrderHistoryQueryResponse =
  components["schemas"]["OrderHistoryQueryResponse"];
type OrderReturnContextDto =
  components["schemas"]["OrderReturnContextDto"];

const orderGuid = "11111111-1111-4111-8111-111111111111";
const lineGuid = "22222222-2222-4222-8222-222222222222";

test("金额按 API decimal 精确转换为分，拒绝半分和非有限值", () => {
  assert.equal(decimalAmountToCents(10.01), 1_001);
  assert.equal(decimalAmountToCents(-2.35), -235);
  assert.equal(decimalAmountToCents(0.1 + 0.2), 30);
  assert.throws(
    () => decimalAmountToCents(1.005),
    hasReturnCode("RETURN_SOURCE_MISMATCH"),
  );
  assert.throws(
    () => decimalAmountToCents(Number.NaN),
    hasReturnCode("RETURN_SOURCE_MISMATCH"),
  );
});

test("关键字严格走 history → 同门店 orderGuid → return-context，并先封存 provider 引用", async () => {
  const remote = new FakeHistoryApi();
  remote.searchResult = {
    orders: [
      {
        orderGuid,
        storeCode: "S01",
      },
    ],
  };
  remote.contextResult = remoteContext();
  const vault = new RecordingVault();
  const adapter = createAdapter({ historyApi: remote, capacityVault: vault });

  const context = await adapter.lookupReceipt("receipt-9001");

  assert.deepEqual(remote.searchInputs, [
    { storeCode: "S01", keyword: "receipt-9001", take: 1 },
  ]);
  assert.deepEqual(remote.contextInputs, [orderGuid]);
  assert.equal(vault.inputs.length, 1);
  assert.equal(
    vault.inputs[0]?.capacities[1]?.protectedProviderMaterial.reference,
    "SQ:payment-secret",
  );
  assert.equal(context?.loadedFrom, "remote");
  assert.equal(context?.returnRecordsMayBeStale, false);
  assert.equal(context?.lines[0]?.availableQuantity, 2);
  assert.equal(context?.lines[0]?.unitRefundCents, 334);
  assert.equal(context?.lines[0]?.remainingAmountCents, 667);
  assert.deepEqual(
    Reflect.get(context?.lines[0] ?? {}, "syncProvenance"),
    {
      referenceCode: "REMOTE-REF",
      priceSource: 0,
    },
  );
  assert.deepEqual(
    context?.tenderCapacities.map((capacity) => ({
      method: capacity.method,
      capacityId: capacity.capacityId,
      evidence: capacity.offlineCashProof?.evidenceId ?? null,
    })),
    [
      {
        method: "cash",
        capacityId: "opaque-remote-capacity:0",
        evidence: "cash-proof-remote-capacity:0",
      },
      {
        method: "card",
        capacityId: "opaque-remote-capacity:1",
        evidence: null,
      },
    ],
  );
  const publicJson = JSON.stringify(context);
  assert.equal(publicJson.includes("SQ:payment-secret"), false);
  assert.equal(publicJson.includes("AUTH-SECRET"), false);
  assert.equal(publicJson.includes("411111"), false);
});

test("代金券占比按原单各支付原始付款额计算，已退完的券容量仍计入占比", async () => {
  const remote = new FakeHistoryApi();
  const base = remoteContext();
  remote.contextResult = {
    ...base,
    paymentCapacities: [
      ...(base.paymentCapacities ?? []),
      {
        // 券付款已全部退回（剩余 0）：不产出可退容量，但原单代金券占比仍按原始付款额计入。
        method: 3,
        originalAmount: 4,
        refundedAmount: 4,
        remainingAmount: 0,
        originalOrderGuid: orderGuid,
      },
      {
        method: 3,
        originalAmount: 1,
        refundedAmount: 0,
        remainingAmount: 1,
        originalOrderGuid: orderGuid,
      },
    ],
  };
  const vault = new RecordingVault();
  const adapter = createAdapter({ historyApi: remote, capacityVault: vault });

  const context = await adapter.lookupReceipt(orderGuid);

  assert.deepEqual(context?.voucherFundedBasis, {
    voucherOriginalCents: 500,
    paidOriginalCents: 1_501,
  });
  assert.deepEqual(
    context?.tenderCapacities.map((capacity) => capacity.method),
    ["cash", "card", "voucher"],
  );
  assert.equal(vault.inputs[0]?.capacities.length, 3);
});

test("代金券占比：无券付款为 0 占比；原始付款额缺失、非法或合计 ≤0 时不约束", async () => {
  const remote = new FakeHistoryApi();
  const adapter = createAdapter({ historyApi: remote });

  remote.contextResult = remoteContext();
  assert.deepEqual((await adapter.lookupReceipt(orderGuid))?.voucherFundedBasis, {
    voucherOriginalCents: 0,
    paidOriginalCents: 1_001,
  });

  const base = remoteContext();
  remote.contextResult = {
    ...base,
    paymentCapacities: (base.paymentCapacities ?? []).map((capacity, index) => {
      if (index !== 0) return capacity;
      const { originalAmount: _missing, ...withoutOriginalAmount } = capacity;
      return withoutOriginalAmount;
    }),
  };
  assert.equal((await adapter.lookupReceipt(orderGuid))?.voucherFundedBasis, null);

  remote.contextResult = {
    ...base,
    paymentCapacities: (base.paymentCapacities ?? []).map((capacity, index) =>
      index === 0 ? { ...capacity, originalAmount: 1.005 } : capacity),
  };
  assert.equal((await adapter.lookupReceipt(orderGuid))?.voucherFundedBasis, null);

  assert.equal(
    buildVoucherFundedBasis([
      { isVoucher: true, originalCents: 0 },
      { isVoucher: false, originalCents: -100 },
    ]),
    null,
  );
  assert.deepEqual(
    buildVoucherFundedBasis([
      { isVoucher: true, originalCents: 300 },
      { isVoucher: false, originalCents: 700 },
      { isVoucher: false, originalCents: 0 },
    ]),
    { voucherOriginalCents: 300, paidOriginalCents: 1_000 },
  );
  assert.equal(
    buildVoucherFundedBasis([{ isVoucher: true, originalCents: 0.5 }]),
    null,
  );
});

test("本地回退原样透传快照的代金券占比，缺省为 null", async () => {
  const remote = new FakeHistoryApi();
  remote.searchError = new HbposApiError("offline", { kind: "transport" });
  const local = new FakeLocalOrders();
  const adapter = createAdapter({ historyApi: remote, localOrders: local });

  local.result = {
    ...localSnapshot(),
    voucherFundedBasis: { voucherOriginalCents: 200, paidOriginalCents: 700 },
  };
  assert.deepEqual(
    (await adapter.lookupReceipt("receipt-local"))?.voucherFundedBasis,
    { voucherOriginalCents: 200, paidOriginalCents: 700 },
  );

  local.result = localSnapshot();
  assert.equal(
    (await adapter.lookupReceipt("receipt-local"))?.voucherFundedBasis,
    null,
  );
});

test("远端稳定拒绝或跨门店结果绝不回退本地订单", async () => {
  const remote = new FakeHistoryApi();
  const local = new FakeLocalOrders();
  remote.searchError = new HbposApiError("forbidden", {
    kind: "http",
    status: 403,
  });
  const adapter = createAdapter({ historyApi: remote, localOrders: local });

  await assert.rejects(() => adapter.lookupReceipt("abc"), /forbidden/u);
  assert.equal(local.calls.length, 0);

  remote.searchError = null;
  remote.searchResult = {
    orders: [{ orderGuid, storeCode: "OTHER" }],
  };
  assert.equal(await adapter.lookupReceipt("abc"), null);
  assert.equal(local.calls.length, 0);

  remote.searchResult = {
    orders: [{ orderGuid, storeCode: "S01" }],
  };
  remote.contextResult = {
    ...remoteContext(),
    order: {
      ...remoteContext().order,
      storeCode: "OTHER",
    },
  };
  await assert.rejects(
    () => adapter.lookupReceipt("abc"),
    hasReturnCode("RETURN_SOURCE_MISMATCH"),
  );
  assert.equal(local.calls.length, 0);
});

test("公开退款上下文使用 Vault 复用后余额及现金证明余额", async () => {
  const remote = new FakeHistoryApi();
  remote.contextResult = remoteContext();
  const adapter = createAdapter({
    historyApi: remote,
    capacityVault: {
      async protect(input) {
        return input.capacities.map((capacity) => ({
          sourceKey: capacity.sourceKey,
          capacityId: `opaque-${capacity.sourceKey}`,
          remainingCents: 0,
          offlineCashEvidenceId: capacity.method === "cash" ? `proof-${capacity.sourceKey}` : null,
        }));
      },
    },
  });
  const context = await adapter.lookupReceipt(orderGuid);
  assert.deepEqual(context?.tenderCapacities.map((capacity) => capacity.remainingCents), [0, 0]);
  assert.equal(context?.tenderCapacities[0]?.offlineCashProof?.remainingCents, 0);
});

test("Zeller 原付款：本机启用着 Zeller 且有原交易号时默认退回原卡，否则只允许现金或代金券代替", async () => {
  const zellerCapacities = async (
    zellerOriginalRefundAvailable: (() => boolean) | undefined,
  ) => {
    const remote = new FakeHistoryApi();
    const base = remoteContext();
    remote.contextResult = {
      ...base,
      paymentCapacities: [
        {
          method: 2,
          originalAmount: 2.5,
          refundedAmount: 0,
          remainingAmount: 2.5,
          originalOrderGuid: orderGuid,
          reference:
            "ZELLER:HBZ-0d4c2c7e9a8b4f7c8e6a5b4c3d2e1f00:3f2b8c1e-5d4a-4b7e-9c10-0a1b2c3d4e5f",
          cardTransactions: [{ processor: "Zeller" }],
        },
        {
          // 主管确认、没有交易号的未核实格式：没有原交易号，永远只能代替。
          method: 2,
          originalAmount: 1.5,
          refundedAmount: 0,
          remainingAmount: 1.5,
          originalOrderGuid: orderGuid,
          reference: "ZELLER:HBZ-0d4c2c7e9a8b4f7c8e6a5b4c3d2e1f01",
          cardTransactions: [],
        },
      ],
    };
    const adapter = createAdapter({
      historyApi: remote,
      zellerOriginalRefundAvailable,
      capacityVault: {
        async protect(input) {
          return input.capacities.map((capacity) => ({
            sourceKey: capacity.sourceKey,
            capacityId: `opaque-${capacity.sourceKey}`,
            remainingCents: capacity.remainingCents,
            offlineCashEvidenceId: null,
          }));
        },
      },
    });
    const context = await adapter.lookupReceipt(orderGuid);
    return context?.tenderCapacities.map((capacity) => [
      capacity.remainingCents,
      capacity.substituteOnly === true,
    ]);
  };

  // 本机启用着 Zeller：有原交易号的那笔可以原路退（不标 substituteOnly，退货页默认原路退）。
  assert.deepEqual(await zellerCapacities(() => true), [[250, false], [150, true]]);
  // 本机没有启用 Zeller、没接这个判断，或读状态时出错：都只能代替。
  assert.deepEqual(await zellerCapacities(() => false), [[250, true], [150, true]]);
  assert.deepEqual(await zellerCapacities(undefined), [[250, true], [150, true]]);
  assert.deepEqual(
    await zellerCapacities(() => {
      throw new Error("settings unavailable");
    }),
    [[250, true], [150, true]],
  );
});

test("Zeller 原付款可查出，额度只允许现金或代金券代替；Square 与现金额度不受影响", async () => {
  const remote = new FakeHistoryApi();
  const base = remoteContext();
  const zellerReference =
    "ZELLER:HBZ-0d4c2c7e9a8b4f7c8e6a5b4c3d2e1f00:3f2b8c1e-5d4a-4b7e-9c10-0a1b2c3d4e5f";
  remote.contextResult = {
    ...base,
    paymentCapacities: [
      ...(base.paymentCapacities ?? []),
      {
        method: 2,
        originalAmount: 2.5,
        refundedAmount: 0,
        remainingAmount: 2.5,
        originalOrderGuid: orderGuid,
        reference: zellerReference,
        cardTransactions: [{ processor: "Zeller" }],
      },
      {
        // 主管确认、没有交易号的未核实格式：仍然只能代替。
        method: 2,
        originalAmount: 1.5,
        refundedAmount: 0,
        remainingAmount: 1.5,
        originalOrderGuid: orderGuid,
        reference: "ZELLER:HBZ-0d4c2c7e9a8b4f7c8e6a5b4c3d2e1f01",
        cardTransactions: [],
      },
    ],
  };
  const adapter = createAdapter({
    historyApi: remote,
    capacityVault: {
      async protect(input) {
        return input.capacities.map((capacity) => ({
          sourceKey: capacity.sourceKey,
          capacityId: `opaque-${capacity.sourceKey}`,
          remainingCents: capacity.remainingCents,
          offlineCashEvidenceId: capacity.method === "cash" ? `proof-${capacity.sourceKey}` : null,
        }));
      },
    },
  });
  const context = await adapter.lookupReceipt(orderGuid);
  assert.deepEqual(
    context?.tenderCapacities.map((capacity) => [
      capacity.method,
      capacity.remainingCents,
      capacity.substituteOnly === true,
    ]),
    [
      ["cash", 500, false],
      ["card", 501, false],
      ["card", 250, true],
      ["card", 150, true],
    ],
  );
});

test("手工刷卡原付款可查出，额度只允许现金代替；集成刷卡与现金额度不受影响", async () => {
  const remote = new FakeHistoryApi();
  const base = remoteContext();
  remote.contextResult = {
    ...base,
    paymentCapacities: [
      ...(base.paymentCapacities ?? []),
      {
        method: 2,
        originalAmount: 2.5,
        refundedAmount: 0,
        remainingAmount: 2.5,
        originalOrderGuid: orderGuid,
        reference: "MANUAL:0d4c2c7e9a8b4f7c8e6a5b4c3d2e1f00",
        cardTransactions: [{ processor: "Manual" }],
      },
    ],
  };
  const adapter = createAdapter({
    historyApi: remote,
    capacityVault: {
      async protect(input) {
        return input.capacities.map((capacity) => ({
          sourceKey: capacity.sourceKey,
          capacityId: `opaque-${capacity.sourceKey}`,
          remainingCents: capacity.remainingCents,
          offlineCashEvidenceId: capacity.method === "cash" ? `proof-${capacity.sourceKey}` : null,
        }));
      },
    },
  });
  const context = await adapter.lookupReceipt(orderGuid);
  assert.deepEqual(
    context?.tenderCapacities.map((capacity) => [
      capacity.method,
      capacity.remainingCents,
      capacity.substituteOnly === true,
    ]),
    [
      ["cash", 500, false],
      ["card", 501, false],
      ["card", 250, true],
    ],
  );
});

test("只有传输失败才回退同门店本地订单，并始终标记 stale", async () => {
  const remote = new FakeHistoryApi();
  remote.searchError = new HbposApiError("offline", { kind: "transport" });
  const local = new FakeLocalOrders();
  local.result = localSnapshot();
  const vault = new RecordingVault();
  const adapter = createAdapter({
    historyApi: remote,
    localOrders: local,
    capacityVault: vault,
  });

  const context = await adapter.lookupReceipt("receipt-local");

  assert.deepEqual(local.calls, [
    { storeCode: "S01", query: "receipt-local" },
  ]);
  assert.equal(context?.loadedFrom, "local");
  assert.equal(context?.returnRecordsMayBeStale, true);
  assert.equal(vault.inputs[0]?.loadedFrom, "local");
  assert.deepEqual(
    Reflect.get(context?.lines[0] ?? {}, "syncProvenance"),
    {
      referenceCode: "LOCAL-REF",
      priceSource: 2,
    },
  );

  local.result = { ...localSnapshot(), storeCode: "OTHER" };
  await assert.rejects(
    () => adapter.lookupReceipt("receipt-local"),
    hasReturnCode("RETURN_SOURCE_MISMATCH"),
  );

  local.result = null;
  await assert.rejects(() => adapter.lookupReceipt("receipt-local"), /offline/u);
});

test("本地小票回退拒绝缺失交易行同步来源，绝不查询当前目录补猜", async () => {
  const remote = new FakeHistoryApi();
  remote.searchError = new HbposApiError("offline", {
    kind: "transport",
  });
  const local = new FakeLocalOrders();
  const snapshot = localSnapshot();
  local.result = {
    ...snapshot,
    lines: [
      {
        ...snapshot.lines[0]!,
        syncProvenance: undefined,
      },
    ],
  } as unknown as LocalReceiptReturnSnapshot;
  const adapter = createAdapter({
    historyApi: remote,
    localOrders: local,
  });

  await assert.rejects(
    () => adapter.lookupReceipt("receipt-local"),
    hasReturnCode("RETURN_SOURCE_MISMATCH"),
  );
});

test("商品名称、货号带换行：按小票查单和无小票查商品都整理成一行，后续退款建单不会被拒", async () => {
  const remote = new FakeHistoryApi();
  remote.searchResult = { orders: [{ orderGuid, storeCode: "S01" }] };
  const source = remoteContext();
  remote.contextResult = {
    ...source,
    order: {
      ...source.order!,
      lines: source.order!.lines!.map((line) => ({
        ...line,
        displayName: "Fringe Door Curtain\n1*2M Gold",
        itemNumber: "YM1751-\n*NFD*",
      })),
    },
  };
  const catalog = new FakeCatalog();
  catalog.exact = [];
  catalog.searchResult = [catalogItem({
    displayName: "Deluxe Latex\r\nGloves",
    itemNumber: "YM1751-\n*NFD*",
  })];
  const adapter = createAdapter({ historyApi: remote, localCatalog: catalog });

  const receipt = await adapter.lookupReceipt("receipt-9001");
  assert.equal(receipt?.lines[0]?.displayName, "Fringe Door Curtain 1*2M Gold");
  assert.equal(receipt?.lines[0]?.itemNumber, "YM1751- *NFD*");

  const item = await adapter.lookupNoReceiptProduct("gloves");
  assert.equal(item?.displayName, "Deluxe Latex Gloves");
  assert.equal(item?.itemNumber, "YM1751- *NFD*");
});

test("无小票商品只查同门店本地目录，OPENITEM 必须走唯一专用映射", async () => {
  const catalog = new FakeCatalog();
  catalog.exact = [];
  catalog.searchResult = [catalogItem()];
  let nextId = 0;
  const adapter = createAdapter({
    localCatalog: catalog,
    createOpaqueId: (kind) => `${kind}-${++nextId}`,
  });

  const item = await adapter.lookupNoReceiptProduct("milk");
  assert.equal(item?.productCode, "P100");
  assert.equal(item?.sourceKind, "no-receipt-product");
  assert.deepEqual(
    Reflect.get(item ?? {}, "syncProvenance"),
    {
      referenceCode: "CATALOG-REF",
      priceSource: 3,
    },
  );
  assert.deepEqual(catalog.searchInputs, [
    { storeCode: "S01", query: "milk", limit: 8 },
  ]);

  catalog.exact = [catalogItem({ lookupCode: "OPENITEM" })];
  const open = await adapter.createNoReceiptOpenItem({
    displayName: " Damaged item ",
    unitRefundCents: 1_299,
  });
  assert.equal(open?.sourceKind, "no-receipt-open-item");
  assert.equal(open?.lookupCode, "OPENITEM");
  assert.equal(open?.displayName, "Damaged item");
  assert.equal(open?.unitRefundCents, 1_299);
  assert.deepEqual(
    Reflect.get(open ?? {}, "syncProvenance"),
    {
      referenceCode: "CATALOG-REF",
      priceSource: 3,
    },
  );

  catalog.exact = [
    catalogItem({ lookupCode: "OPENITEM" }),
    catalogItem({ lookupCode: "OPENITEM", productCode: "P-OPEN-2" }),
  ];
  await assert.rejects(
    () =>
      adapter.createNoReceiptOpenItem({
        displayName: "duplicate",
        unitRefundCents: 100,
      }),
    hasReturnCode("RETURN_OPEN_ITEM_INVALID"),
  );

  catalog.exact = [
    catalogItem({ storeCode: "OTHER", lookupCode: "OPENITEM" }),
  ];
  await assert.rejects(
    () =>
      adapter.createNoReceiptOpenItem({
        displayName: "cross-store",
        unitRefundCents: 100,
      }),
    hasReturnCode("RETURN_SOURCE_MISMATCH"),
  );
});

test("Vault 未原子提交或返回敏感值作为 capacityId 时不产出公开上下文", async () => {
  const remote = new FakeHistoryApi();
  remote.searchResult = {
    orders: [{ orderGuid, storeCode: "S01" }],
  };
  remote.contextResult = remoteContext();
  const vault: ReturnCapacityVaultPort = {
    protect: async () => [
      {
        sourceKey: "remote-capacity:0",
        capacityId: "opaque-cash",
        remainingCents: 0,
        offlineCashEvidenceId: "proof",
      },
      {
        sourceKey: "remote-capacity:1",
        capacityId: "SQ:payment-secret",
        remainingCents: 0,
        offlineCashEvidenceId: null,
      },
    ],
  };
  const adapter = createAdapter({ historyApi: remote, capacityVault: vault });

  await assert.rejects(
    () => adapter.lookupReceipt("abc"),
    hasReturnCode("RETURN_SOURCE_MISMATCH"),
  );
});

test("在线查单合并本机尚未同步的退货：数量与剩余金额都扣掉，服务端已有的退货单不重复计", async () => {
  const remote = new FakeHistoryApi();
  const base = remoteContext();
  const knownReturnOrder = "33333333-3333-4333-8333-333333333333";
  remote.contextResult = {
    ...base,
    returnRecords: [
      {
        returnOrderGuid: knownReturnOrder,
        originalOrderGuid: orderGuid,
        originalOrderDetailGuid: lineGuid,
        returnQuantity: 1,
        returnAmount: 3.34,
      },
    ],
  };
  const records = new FakeLocalReturnRecords([
    // 服务端已记录（上传成功但本机状态还没回写）：以服务端为准，不重复扣。
    localReturnRecord({ returnOrderGuid: knownReturnOrder }),
    localReturnRecord({
      returnOrderGuid: "44444444-4444-4444-8444-444444444444",
      returnQuantity: 1,
      returnAmountCents: 334,
    }),
  ]);
  const adapter = createAdapter({
    historyApi: remote,
    localReturnRecords: records,
  });

  const context = await adapter.lookupReceipt(orderGuid);

  assert.deepEqual(records.calls, [
    { originalOrderGuid: orderGuid, unsyncedOnly: true },
  ]);
  // 原单 3 件：服务端已退 1，本机未同步再退 1 → 只剩 1 件，金额 6.67-3.34。
  assert.equal(context?.lines[0]?.availableQuantity, 1);
  assert.equal(context?.lines[0]?.remainingAmountCents, 333);
  assert.equal(context?.returnRecordsMayBeStale, false);
});

test("在线查单：本机未同步退货把整行退完时，该行不再出现在可退列表", async () => {
  const remote = new FakeHistoryApi();
  remote.contextResult = remoteContext();
  const adapter = createAdapter({
    historyApi: remote,
    localReturnRecords: new FakeLocalReturnRecords([
      localReturnRecord({
        returnOrderGuid: "55555555-5555-4555-8555-555555555555",
        returnQuantity: 2,
        returnAmountCents: 667,
      }),
    ]),
  });

  const context = await adapter.lookupReceipt(orderGuid);

  assert.deepEqual(context?.lines, []);
});

test("在线查单：读不到本机退货时标记记录可能过期，但不让查单失败", async () => {
  const remote = new FakeHistoryApi();
  remote.contextResult = remoteContext();
  const records = new FakeLocalReturnRecords([]);
  records.error = new Error("db busy");
  const adapter = createAdapter({
    historyApi: remote,
    localReturnRecords: records,
  });

  const context = await adapter.lookupReceipt(orderGuid);

  assert.equal(context?.returnRecordsMayBeStale, true);
  assert.equal(context?.lines[0]?.availableQuantity, 2);
});

test("在线查单：读不到本机退货时把原始异常写进 return.diagnostic，查单结果不变", async () => {
  const drafts: ApplicationLogDraft[] = [];
  const uninstall = installSwallowedErrorSink((draft) => drafts.push(draft));
  try {
    const remote = new FakeHistoryApi();
    remote.contextResult = remoteContext();
    const records = new FakeLocalReturnRecords([]);
    const readError = new Error("db busy");
    records.error = readError;
    const adapter = createAdapter({ historyApi: remote, localReturnRecords: records });

    const context = await adapter.lookupReceipt(orderGuid);

    assert.equal(context?.returnRecordsMayBeStale, true);
    assert.ok(drafts.length >= 1);
    assert.equal(drafts[0]?.category, "return.diagnostic");
    assert.equal(drafts[0]?.error, readError);
    assert.equal(drafts[0]?.properties?.action, "read-local-return-records");
  } finally {
    uninstall();
  }
});

test("在线查单：读不到本机退货时，卡额度只能现金 / 代金券代替退款；读得到时仍可原路退卡", async () => {
  const cardCapacities = async (readError: unknown) => {
    const remote = new FakeHistoryApi();
    remote.contextResult = remoteContext();
    const records = new FakeLocalReturnRecords([]);
    records.error = readError;
    const adapter = createAdapter({
      historyApi: remote,
      localReturnRecords: records,
    });
    const context = await adapter.lookupReceipt(orderGuid);
    return context?.tenderCapacities.map((capacity) => [
      capacity.method,
      capacity.remainingCents,
      capacity.substituteOnly === true,
    ]);
  };

  // 读不到本机未同步的退货：其中可能已有退到同一张卡的记录，卡额度改为只能代替退款，现金不受影响。
  assert.deepEqual(await cardCapacities(new Error("db busy")), [
    ["cash", 500, false],
    ["card", 501, true],
  ]);
  // 对照：本机退货读取成功时，卡额度照常可以原路退回。
  assert.deepEqual(await cardCapacities(null), [
    ["cash", 500, false],
    ["card", 501, false],
  ]);
});

test("本地降级查单：卡额度只能现金 / 代金券代替退款，现金额度不受影响", async () => {
  const remote = new FakeHistoryApi();
  remote.searchError = new HbposApiError("offline", { kind: "transport" });
  const local = new FakeLocalOrders();
  const snapshot = localSnapshot();
  local.result = {
    ...snapshot,
    capacities: [
      ...snapshot.capacities,
      {
        sourceKey: "local-card",
        method: "card",
        originalOrderGuid: orderGuid,
        remainingCents: 400,
        protectedProviderMaterial: {
          reference: "SQ:payment-local",
          cardTransactions: [],
        },
      },
    ],
  };
  const adapter = createAdapter({ historyApi: remote, localOrders: local });

  const context = await adapter.lookupReceipt("receipt-local");

  assert.equal(context?.loadedFrom, "local");
  // 本机看不到服务端与其它设备的退货记录，同一笔卡付款可能已被退过，不能再原路退卡。
  assert.deepEqual(
    context?.tenderCapacities.map((capacity) => [
      capacity.method,
      capacity.remainingCents,
      capacity.substituteOnly === true,
    ]),
    [
      ["cash", 500, false],
      ["card", 400, true],
    ],
  );
});

test("本地降级查单：Square 直连打开并核对通过的付款可以原路退卡，别的卡付款不放开", async () => {
  const asked: unknown[] = [];
  const context = await lookupLocalSquare({
    isEnabled: () => true,
    async canRefundToCard(input) {
      asked.push(input);
      return input.paymentId === "payment-ok";
    },
  });

  // 只问还有余额的 Square 付款；Linkly、手工刷卡、现金和已退完的都不问。
  assert.deepEqual(asked, [
    { paymentId: "payment-ok", remainingCents: 400 },
    { paymentId: "payment-other-device", remainingCents: 300 },
  ]);
  assert.equal(context?.returnRecordsMayBeStale, true, "别的设备退过哪些商品仍然看不到");
  assert.deepEqual(substituteOnly(context), [
    ["cash", 500, false],
    ["card", 400, false],
    ["card", 300, true],
    ["card", 200, true],
    ["card", 0, true],
  ]);
});

test("本地降级查单：没打开直连、核对出错、本机退货记录读不出来，都不能原路退卡", async () => {
  let asked = 0;
  const allow = async () => {
    asked += 1;
    return true;
  };
  const locked = [
    ["cash", 500, false],
    ["card", 400, true],
    ["card", 300, true],
    ["card", 200, true],
    ["card", 0, true],
  ];
  assert.deepEqual(
    substituteOnly(await lookupLocalSquare({ isEnabled: () => false, canRefundToCard: allow })),
    locked,
    "没打开",
  );
  const unreadable = new FakeLocalReturnRecords([]);
  unreadable.error = new Error("disk I/O error");
  assert.deepEqual(
    substituteOnly(await lookupLocalSquare({ isEnabled: () => true, canRefundToCard: allow }, unreadable)),
    locked,
    "本机退过多少都不知道",
  );
  assert.equal(asked, 0);

  const logs: ApplicationLogDraft[] = [];
  const uninstall = installSwallowedErrorSink((draft) => {
    logs.push(draft);
  });
  try {
    const context = await lookupLocalSquare({
      isEnabled: () => true,
      async canRefundToCard() {
        throw new Error("database is locked");
      },
    });
    assert.deepEqual(substituteOnly(context), locked, "核对出错");
  } finally {
    uninstall();
  }
  assert.equal(logs.length, 2);
});

test("网关替 POS API 回的 5xx：Square 直连打开时改查本地订单，没打开时照旧报错；POS API 自己的拒绝不算断线", async () => {
  const gateway = new HbposApiError("bad gateway", { kind: "http", status: 502, apiEnvelope: false });
  const rejected = new HbposApiError("failed", {
    kind: "http",
    status: 500,
    code: "RETURN_CONTEXT_FAILED",
    apiEnvelope: true,
  });
  // POS API 自己出错时回的 500 没有格式。改查本地会绕过退货期限，也看不到别的设备退过的。
  const crashed = new HbposApiError("crashed", { kind: "http", status: 500, apiEnvelope: false });
  const port = (enabled: boolean): SquareOfflineRefundPort => ({
    isEnabled: () => enabled,
    canRefundToCard: async () => true,
  });
  const lookup = (error: HbposApiError, squareOfflineRefund?: SquareOfflineRefundPort) => {
    const remote = new FakeHistoryApi();
    remote.searchError = error;
    const local = new FakeLocalOrders();
    local.result = localSnapshot();
    return createAdapter({
      historyApi: remote,
      localOrders: local,
      ...(squareOfflineRefund ? { squareOfflineRefund } : {}),
    }).lookupReceipt("receipt-local");
  };

  assert.equal((await lookup(gateway, port(true)))?.loadedFrom, "local");
  await assert.rejects(lookup(gateway, port(false)), gateway);
  await assert.rejects(lookup(gateway), gateway);
  await assert.rejects(lookup(rejected, port(true)), rejected);
  await assert.rejects(lookup(crashed, port(true)), crashed);
});

test("本地降级查单扣掉本机全部已退数量（含已同步的），不再取原单全量", async () => {
  const remote = new FakeHistoryApi();
  remote.searchError = new HbposApiError("offline", { kind: "transport" });
  const local = new FakeLocalOrders();
  const snapshot = localSnapshot();
  local.result = {
    ...snapshot,
    lines: [
      { ...snapshot.lines[0]!, availableQuantity: 3, unitRefundCents: 500, remainingAmountCents: 1_500 },
    ],
  };
  const records = new FakeLocalReturnRecords([
    localReturnRecord({
      returnOrderGuid: "66666666-6666-4666-8666-666666666666",
      returnQuantity: 1,
      returnAmountCents: 500,
      synced: true,
    }),
    localReturnRecord({
      returnOrderGuid: "77777777-7777-4777-8777-777777777777",
      returnQuantity: 1,
      returnAmountCents: 500,
    }),
  ]);
  const adapter = createAdapter({
    historyApi: remote,
    localOrders: local,
    localReturnRecords: records,
  });

  const context = await adapter.lookupReceipt("receipt-local");

  assert.deepEqual(records.calls, [
    { originalOrderGuid: orderGuid, unsyncedOnly: false },
  ]);
  assert.equal(context?.returnRecordsMayBeStale, true);
  assert.equal(context?.lines[0]?.availableQuantity, 1);
  assert.equal(context?.lines[0]?.remainingAmountCents, 500);
});

test("退货摘要需要的售出时间与收银员：在线取原单 DTO，本地取本机订单，缺失为 null", async () => {
  const remote = new FakeHistoryApi();
  const base = remoteContext();
  remote.contextResult = {
    ...base,
    order: { ...base.order!, soldAt: "2026-10-09T07:30:00Z", cashierName: " Lucy " },
  };
  const online = await createAdapter({ historyApi: remote }).lookupReceipt(orderGuid);
  assert.equal(online?.soldAtIso, "2026-10-09T07:30:00Z");
  assert.equal(online?.cashierName, "Lucy");

  remote.contextResult = remoteContext();
  const bare = await createAdapter({ historyApi: remote }).lookupReceipt(orderGuid);
  assert.equal(bare?.soldAtIso, null);
  assert.equal(bare?.cashierName, "Cashier"); // 夹具里原单自带收银员，无售出时间

  const offline = new FakeHistoryApi();
  offline.searchError = new HbposApiError("offline", { kind: "transport" });
  const local = new FakeLocalOrders();
  local.result = { ...localSnapshot(), soldAtIso: "2026-10-09T07:30:00Z", cashierName: "Bob" };
  const fallback = await createAdapter({ historyApi: offline, localOrders: local }).lookupReceipt("receipt-local");
  assert.equal(fallback?.soldAtIso, "2026-10-09T07:30:00Z");
  assert.equal(fallback?.cashierName, "Bob");
});

/** 断线查本地订单：现金、两笔 Square、一笔 Linkly、一笔已退完的 Square。 */
async function lookupLocalSquare(
  squareOfflineRefund: SquareOfflineRefundPort,
  localReturnRecords: LocalReturnRecordReader = new FakeLocalReturnRecords([]),
) {
  const remote = new FakeHistoryApi();
  remote.searchError = new HbposApiError("offline", { kind: "transport" });
  const local = new FakeLocalOrders();
  const snapshot = localSnapshot();
  const card = (sourceKey: string, reference: string, remainingCents: number) => ({
    sourceKey,
    method: "card" as const,
    originalOrderGuid: orderGuid,
    remainingCents,
    protectedProviderMaterial: { reference, cardTransactions: [] },
  });
  local.result = {
    ...snapshot,
    capacities: [
      ...snapshot.capacities,
      card("square-ok", "SQ:payment-ok", 400),
      card("square-other", "SQ:payment-other-device", 300),
      card("linkly", "LINKLY:txn-1", 200),
      card("square-used", "SQ:payment-used", 100),
    ],
  };
  // 本机之前退过：金库只返回剩下的额度，最后一笔已经退完。
  const vault = new RecordingVault();
  const protect = vault.protect.bind(vault);
  vault.protect = async (input) =>
    (await protect(input)).map((handle) =>
      handle.sourceKey === "square-used" ? { ...handle, remainingCents: 0 } : handle,
    );
  return createAdapter({
    capacityVault: vault,
    historyApi: remote,
    localOrders: local,
    localReturnRecords,
    squareOfflineRefund,
  }).lookupReceipt("receipt-local");
}

function substituteOnly(context: Awaited<ReturnType<typeof lookupLocalSquare>>) {
  return context?.tenderCapacities.map((capacity) => [
    capacity.method,
    capacity.remainingCents,
    capacity.substituteOnly === true,
  ]);
}

function createAdapter(
  overrides: Partial<{
    historyApi: ReturnHistoryApiPort;
    localOrders: LocalReturnOrderLookupPort;
    localCatalog: LocalReturnCatalogPort;
    capacityVault: ReturnCapacityVaultPort;
    localReturnRecords: LocalReturnRecordReader;
    zellerOriginalRefundAvailable: (() => boolean) | undefined;
    squareOfflineRefund: SquareOfflineRefundPort;
    createOpaqueId(kind: "selection" | "source"): string;
  }> = {},
): ReturnLookupAdapter {
  return new ReturnLookupAdapter({
    storeCode: "S01",
    historyApi: overrides.historyApi ?? new FakeHistoryApi(),
    localOrders: overrides.localOrders ?? new FakeLocalOrders(),
    localCatalog: overrides.localCatalog ?? new FakeCatalog(),
    capacityVault: overrides.capacityVault ?? new RecordingVault(),
    localReturnRecords: overrides.localReturnRecords,
    zellerOriginalRefundAvailable: overrides.zellerOriginalRefundAvailable,
    squareOfflineRefund: overrides.squareOfflineRefund,
    createOpaqueId:
      overrides.createOpaqueId ?? ((kind) => `${kind}-opaque-default`),
  });
}

class FakeHistoryApi implements ReturnHistoryApiPort {
  public searchResult: OrderHistoryQueryResponse = { orders: [] };
  public contextResult: OrderReturnContextDto | null = null;
  public searchError: unknown = null;
  public readonly searchInputs: ReturnHistorySearchInput[] = [];
  public readonly contextInputs: string[] = [];

  public async search(
    input: ReturnHistorySearchInput,
  ): Promise<OrderHistoryQueryResponse> {
    this.searchInputs.push(input);
    if (this.searchError) throw this.searchError;
    return this.searchResult;
  }

  public async getReturnContext(
    input: string,
  ): Promise<OrderReturnContextDto | null> {
    this.contextInputs.push(input);
    if (this.searchError) throw this.searchError;
    return this.contextResult;
  }
}

class FakeLocalReturnRecords implements LocalReturnRecordReader {
  public error: unknown = null;
  public readonly calls: Readonly<{
    originalOrderGuid: string;
    unsyncedOnly: boolean;
  }>[] = [];

  public constructor(private readonly records: readonly LocalReturnRecord[]) {}

  public async listForOriginalOrder(input: Readonly<{
    originalOrderGuid: string;
    unsyncedOnly: boolean;
  }>): Promise<readonly LocalReturnRecord[]> {
    this.calls.push(input);
    if (this.error) throw this.error;
    return input.unsyncedOnly
      ? this.records.filter((record) => !record.synced)
      : this.records;
  }
}

function localReturnRecord(
  overrides: Partial<LocalReturnRecord> = {},
): LocalReturnRecord {
  return {
    returnOrderGuid: "88888888-8888-4888-8888-888888888888",
    originalOrderGuid: orderGuid,
    originalOrderDetailGuid: lineGuid,
    returnQuantity: 1,
    returnAmountCents: 334,
    synced: false,
    ...overrides,
  };
}

class FakeLocalOrders implements LocalReturnOrderLookupPort {
  public result: LocalReceiptReturnSnapshot | null = null;
  public readonly calls: Readonly<{ storeCode: string; query: string }>[] = [];

  public async findSameStore(input: Readonly<{
    storeCode: string;
    query: string;
  }>): Promise<LocalReceiptReturnSnapshot | null> {
    this.calls.push(input);
    return this.result;
  }
}

class FakeCatalog implements LocalReturnCatalogPort {
  public exact: readonly LocalReturnCatalogItem[] = [];
  public searchResult: readonly LocalReturnCatalogItem[] = [];
  public readonly searchInputs: Readonly<{
    storeCode: string;
    query: string;
    limit: number;
  }>[] = [];

  public async findExactMatches(): Promise<
    readonly LocalReturnCatalogItem[]
  > {
    return this.exact;
  }

  public async search(input: Readonly<{
    storeCode: string;
    query: string;
    limit: number;
  }>): Promise<readonly LocalReturnCatalogItem[]> {
    this.searchInputs.push(input);
    return this.searchResult;
  }
}

class RecordingVault implements ReturnCapacityVaultPort {
  public readonly inputs: ReturnCapacityVaultInput[] = [];

  public async protect(
    input: ReturnCapacityVaultInput,
  ): Promise<readonly ProtectedReturnCapacityHandle[]> {
    this.inputs.push(input);
    return input.capacities.map((capacity) => ({
      sourceKey: capacity.sourceKey,
      capacityId: `opaque-${capacity.sourceKey}`,
      remainingCents: capacity.remainingCents,
      offlineCashEvidenceId:
        capacity.method === "cash"
          ? `cash-proof-${capacity.sourceKey}`
          : null,
    }));
  }
}

function remoteContext(): OrderReturnContextDto {
  return {
    order: {
      orderGuid,
      storeCode: "S01",
      deviceCode: "POS-1",
      cashierName: "Cashier",
      actualAmount: 10.01,
      lines: [
        {
          orderLineGuid: lineGuid,
          productCode: "P100",
          displayName: "Milk",
          lookupCode: "9300001",
          itemNumber: "100",
          quantity: 3,
          actualAmount: 10.01,
          kind: 1,
          referenceCode: "  REMOTE-REF  ",
        },
      ],
      payments: [],
    },
    returnRecords: [
      {
        originalOrderGuid: orderGuid,
        originalOrderDetailGuid: lineGuid,
        returnQuantity: 1,
        returnAmount: 3.34,
      },
    ],
    lineCapacities: [
      {
        originalOrderLineGuid: lineGuid,
        originalAmount: 10.01,
        returnedAmount: 3.34,
        remainingAmount: 6.67,
      },
    ],
    paymentCapacities: [
      {
        method: 1,
        originalAmount: 5,
        refundedAmount: 0,
        remainingAmount: 5,
        originalOrderGuid: orderGuid,
      },
      {
        method: 2,
        originalAmount: 5.01,
        refundedAmount: 0,
        remainingAmount: 5.01,
        originalOrderGuid: orderGuid,
        reference: "SQ:payment-secret",
        cardTransactions: [
          {
            processor: "Square",
            authCode: "AUTH-SECRET",
            maskedCardNumber: "****411111",
          },
        ],
      },
    ],
  };
}

function localSnapshot(): LocalReceiptReturnSnapshot {
  return {
    storeCode: "S01",
    originalOrderGuid: orderGuid,
    receiptLabel: orderGuid,
    lines: [
      {
        selectionKey: `receipt-line:${lineGuid}`,
        originalOrderGuid: orderGuid,
        originalOrderDetailGuid: lineGuid,
        returnSourceKey: `receipt:${orderGuid}:${lineGuid}`,
        productCode: "P100",
        itemNumber: "100",
        lookupCode: "100",
        displayName: "Milk",
        availableQuantity: 1,
        unitRefundCents: 500,
        remainingAmountCents: 500,
        syncProvenance: {
          referenceCode: "LOCAL-REF",
          priceSource: 2,
        },
      },
    ],
    capacities: [
      {
        sourceKey: "local-cash",
        method: "cash",
        originalOrderGuid: orderGuid,
        remainingCents: 500,
        protectedProviderMaterial: {
          reference: null,
          cardTransactions: [],
        },
      },
    ],
  };
}

function catalogItem(
  overrides: Partial<LocalReturnCatalogItem> = {},
): LocalReturnCatalogItem {
  return {
    storeCode: "S01",
    productCode: "P100",
    itemNumber: "100",
    lookupCode: "9300001",
    displayName: "Milk",
    retailPriceCents: 500,
    syncProvenance: {
      referenceCode: "CATALOG-REF",
      priceSource: 3,
    },
    ...overrides,
  } as LocalReturnCatalogItem;
}

function hasReturnCode(
  code: ReturnFeatureError["code"],
): (error: unknown) => boolean {
  return (error) =>
    error instanceof ReturnFeatureError && error.code === code;
}
