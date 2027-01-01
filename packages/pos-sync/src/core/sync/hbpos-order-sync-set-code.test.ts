import assert from "node:assert/strict";
import test from "node:test";

import type { HbposTransport } from "@hb/pos-api-client/transport";
import type { CartLine } from "@hb/pos-domain/core/contracts/cart";
import type { LocalOrder } from "@hb/pos-domain/core/contracts/order";
import type { OrderRepositoryPort } from "@hb/pos-domain/core/contracts/repositories";

import { HbposOrderSyncAdapter, type OrderSetCodePort } from "./hbpos-sync-adapters";

const orderGuid = "018f1b9b-47c5-7c1b-9f8e-39c5cb3b9d01";

type UploadedLine = Readonly<Record<string, unknown>>;

async function upload(
  lines: readonly CartLine[],
  setCodes: OrderSetCodePort | null,
): Promise<Readonly<{ result: unknown; lines: readonly UploadedLine[] }>> {
  let uploaded: readonly UploadedLine[] = [];
  const transport: HbposTransport = {
    async request<T>(request: unknown) {
      uploaded = (request as { data: { lines: readonly UploadedLine[] } }).data.lines;
      return {
        status: 200,
        data: { success: true, data: { orderGuid, accepted: true, alreadySynced: false } } as T,
      };
    },
  };
  const order = localOrder(lines);
  const orders = {
    getByGuid: async (guid: string) => (guid === orderGuid ? order : null),
  } as OrderRepositoryPort;
  const result = await new HbposOrderSyncAdapter(
    transport,
    orders,
    null,
    null,
    null,
    null,
    setCodes,
  ).sync(orderGuid, JSON.stringify({ orderGuid }));
  return { result, lines: uploaded };
}

test("卖子项的行带上子项编号，别的行不出现这个字段；查的是这一行的店、码、商品、引用号和改没改过价", async () => {
  const asked: unknown[] = [];
  const { result, lines } = await upload(
    [
      line(1, { lookupCode: "930002", productCode: "P-SET", referenceCode: "R-2" }),
      line(2, { lookupCode: "930000", productCode: "P-SET", referenceCode: null, priceSource: "manual" }),
      line(3, { lookupCode: "930003", productCode: "P-SET", referenceCode: null, kind: "return" }),
    ],
    {
      setCodeIdForLine: async (key) => {
        asked.push(key);
        return key.lookupCode === "930000" ? null : `child-of-${key.lookupCode}`;
      },
    },
  );

  assert.deepEqual(result, { kind: "synced", alreadySynced: false });
  assert.deepEqual(asked, [
    { storeCode: "1042", lookupCode: "930002", productCode: "P-SET", referenceCode: "R-2", manualPrice: false },
    { storeCode: "1042", lookupCode: "930000", productCode: "P-SET", referenceCode: null, manualPrice: true },
    { storeCode: "1042", lookupCode: "930003", productCode: "P-SET", referenceCode: null, manualPrice: false },
  ]);
  assert.equal(lines[0]?.setCodeId, "child-of-930002");
  assert.equal("setCodeId" in lines[1]!, false);
  assert.equal(lines[2]?.setCodeId, "child-of-930003");
});

test("不注入、查不到、抛错：订单照常上传，行和原来一样", async () => {
  const lines = [line(1, { lookupCode: "930002", productCode: "P-SET", referenceCode: null })];
  const before = await upload(lines, null);
  const ports: readonly OrderSetCodePort[] = [
    { setCodeIdForLine: async () => null },
    { setCodeIdForLine: async () => Promise.reject(new Error("db locked")) },
  ];

  assert.equal("setCodeId" in before.lines[0]!, false);
  for (const port of ports) {
    assert.deepEqual(await upload(lines, port), before);
  }
});

function line(
  index: number,
  fields: Readonly<{
    lookupCode: string;
    productCode: string;
    referenceCode: string | null;
    kind?: "sale" | "return";
    priceSource?: CartLine["priceSource"];
  }>,
): CartLine {
  const amount = { currency: "AUD" as const, cents: fields.kind === "return" ? -400 : 400 };
  return {
    lineId: `018f1b9b-47c5-7c1b-9f8e-39c5cb3b9e0${index}`,
    productCode: fields.productCode,
    itemNumber: null,
    lookupCode: fields.lookupCode,
    displayName: "WATER BOTTLE 3 COLOURS",
    quantity: fields.kind === "return" ? "-1" : "1",
    unitPrice: { currency: "AUD", cents: 400 },
    discount: { currency: "AUD", cents: 0 },
    actualAmount: amount,
    priceSource: fields.priceSource ?? "catalog",
    syncProvenance: { referenceCode: fields.referenceCode, priceSource: 1 },
    kind: fields.kind ?? "sale",
    returnSourceKey: null,
    originalOrderGuid: null,
    originalOrderDetailGuid: null,
  };
}

function localOrder(lines: readonly CartLine[]): LocalOrder {
  const cents = lines.reduce((sum, item) => sum + item.actualAmount.cents, 0);
  return {
    orderGuid,
    localSequence: 1,
    storeCode: "1042",
    deviceCode: "POS_1042_01",
    cashierId: "cashier-1",
    cashierName: "Cashier",
    soldAtIso: "2027-01-02T00:00:00.000Z",
    state: "PendingSync",
    total: { currency: "AUD", cents },
    discount: { currency: "AUD", cents: 0 },
    actualAmount: { currency: "AUD", cents },
    originalOrderGuid: null,
    lines,
    tenders: [
      {
        tenderGuid: "018f1b9b-47c5-7c1b-9f8e-39c5cb3b9d03",
        method: "cash",
        amount: { currency: "AUD", cents },
        reference: null,
        reservationToken: null,
      },
    ],
  };
}
