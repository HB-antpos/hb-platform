import assert from "node:assert/strict";
import test from "node:test";

import type { HbposTransport } from "@hb/pos-api-client/transport";
import type { LocalOrder } from "@hb/pos-domain/core/contracts/order";
import type { OrderRepositoryPort } from "@hb/pos-domain/core/contracts/repositories";

import {
  HbposOrderSyncAdapter,
  type OrderCashSettlement,
  type OrderCashSettlementPort,
} from "./hbpos-sync-adapters";

const orderGuid = "018f1b9b-47c5-7c1b-9f8e-39c5cb3b9d01";
const lineGuid = "018f1b9b-47c5-7c1b-9f8e-39c5cb3b9d02";
const tenderGuid = "018f1b9b-47c5-7c1b-9f8e-39c5cb3b9d03";

type Uploaded = Readonly<Record<string, unknown>>;

async function upload(
  order: LocalOrder,
  port: OrderCashSettlementPort | null,
): Promise<Readonly<{ result: unknown; body: Uploaded; lookups: number }>> {
  let body: Uploaded = {};
  let lookups = 0;
  const transport: HbposTransport = {
    async request<T>(request: unknown) {
      body = (request as { data: Uploaded }).data;
      return {
        status: 200,
        data: { success: true, data: { orderGuid, accepted: true, alreadySynced: false } },
      } as T extends never ? never : { status: number; data: T };
    },
  };
  const counting: OrderCashSettlementPort | null = port && {
    settlementForOrder: (guid) => {
      lookups += 1;
      return port.settlementForOrder(guid);
    },
  };
  const result = await new HbposOrderSyncAdapter(
    transport,
    new Orders(order),
    null,
    null,
    null,
    counting,
  ).sync(orderGuid, JSON.stringify({ orderGuid }));
  return { result, body, lookups };
}

const settled = (settlement: OrderCashSettlement | null): OrderCashSettlementPort => ({
  settlementForOrder: async () => settlement,
});

test("现金单：本机存有实收与找零时随订单上传", async () => {
  // 应收 2.50，顾客给 5.00，找零 2.50。
  const { result, body } = await upload(
    localOrder(250, "cash"),
    settled({ cashChangeCents: 250, cashTenderedCents: 500 }),
  );

  assert.deepEqual(result, { kind: "synced", alreadySynced: false });
  assert.equal(body.cashTenderedAmount, 5);
  assert.equal(body.cashChangeAmount, 2.5);
});

test("刚好付清也带零找零；实收证明不了或小于找零时只带找零", async () => {
  const exact = await upload(
    localOrder(250, "cash"),
    settled({ cashChangeCents: 0, cashTenderedCents: 250 }),
  );
  const changeOnly = await upload(
    localOrder(250, "cash"),
    settled({ cashChangeCents: 250, cashTenderedCents: null }),
  );
  const tenderedBelowChange = await upload(
    localOrder(250, "cash"),
    settled({ cashChangeCents: 250, cashTenderedCents: 100 }),
  );

  assert.equal(exact.body.cashChangeAmount, 0);
  assert.equal(exact.body.cashTenderedAmount, 2.5);
  for (const { body } of [changeOnly, tenderedBelowChange]) {
    assert.equal(body.cashChangeAmount, 2.5);
    assert.equal("cashTenderedAmount" in body, false);
  }
});

test("不注入来源、取不到、抛错或找零不合法：不带这两个字段，订单照常上传", async () => {
  const cases: (OrderCashSettlementPort | null)[] = [
    null,
    settled(null),
    { settlementForOrder: async () => { throw new Error("db locked"); } },
    settled({ cashChangeCents: -1, cashTenderedCents: 500 }),
    settled({ cashChangeCents: 2.5, cashTenderedCents: 500 }),
  ];
  for (const port of cases) {
    const { result, body } = await upload(localOrder(250, "cash"), port);
    assert.deepEqual(result, { kind: "synced", alreadySynced: false });
    assert.equal("cashChangeAmount" in body, false);
    assert.equal("cashTenderedAmount" in body, false);
  }
});

test("纯刷卡单与退款单不读本机现金结算，也不带这两个字段", async () => {
  const port = settled({ cashChangeCents: 250, cashTenderedCents: 500 });
  // 退款单：现金付款为负，不存在找零。
  const refund = await upload(localOrder(-250, "cash"), port);
  // 没有现金付款的销售单（这里用零金额现金行代表「没有收到现金」）。
  const noCash = await upload(localOrder(250, "cash", 0), port);

  for (const { body, lookups } of [refund, noCash]) {
    assert.equal(lookups, 0);
    assert.equal("cashChangeAmount" in body, false);
    assert.equal("cashTenderedAmount" in body, false);
  }
});

class Orders implements OrderRepositoryPort {
  public constructor(private readonly order: LocalOrder) {}
  public nextLocalSequence(): Promise<number> {
    return Promise.resolve(1);
  }
  public saveDraft(): Promise<void> {
    return Promise.resolve();
  }
  public getByGuid(guid: string): Promise<LocalOrder | null> {
    return Promise.resolve(guid === orderGuid ? this.order : null);
  }
  public listLocal(): Promise<readonly LocalOrder[]> {
    return Promise.resolve([]);
  }
  public transition(): Promise<boolean> {
    return Promise.resolve(true);
  }
}

function localOrder(
  actualCents: number,
  method: "cash",
  tenderCents: number = actualCents,
): LocalOrder {
  return {
    orderGuid,
    localSequence: 1,
    storeCode: "1020",
    deviceCode: "POS_1020_0819",
    cashierId: "cashier-1",
    cashierName: "Cashier",
    soldAtIso: "2026-12-10T00:00:00.000Z",
    state: "PendingSync",
    total: { currency: "AUD", cents: actualCents },
    discount: { currency: "AUD", cents: 0 },
    actualAmount: { currency: "AUD", cents: actualCents },
    originalOrderGuid: null,
    lines: [
      {
        lineId: lineGuid,
        productCode: "P1",
        itemNumber: null,
        lookupCode: "P1",
        displayName: "Item",
        quantity: "1",
        unitPrice: { currency: "AUD", cents: Math.abs(actualCents) },
        discount: { currency: "AUD", cents: 0 },
        actualAmount: { currency: "AUD", cents: actualCents },
        priceSource: "catalog",
        syncProvenance: {
          referenceCode: null,
          priceSource: 1,
        },
        kind: "sale",
        returnSourceKey: null,
        originalOrderGuid: null,
        originalOrderDetailGuid: null,
      },
    ],
    tenders: [
      {
        tenderGuid,
        method,
        amount: { currency: "AUD", cents: tenderCents },
        reference: null,
        reservationToken: null,
      },
    ],
  };
}
