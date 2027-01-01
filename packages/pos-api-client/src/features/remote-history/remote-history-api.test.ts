import assert from "node:assert/strict";
import test from "node:test";

import { HbposRemoteHistoryApi } from "./remote-history-api";

import type { HbposTransport, HbposTransportRequest, HbposTransportResponse } from "../../transport";

class QueueTransport implements HbposTransport {
  public readonly requests: HbposTransportRequest[] = [];

  public constructor(private readonly responses: unknown[]) {}

  public async request<T>(
    request: HbposTransportRequest,
  ): Promise<HbposTransportResponse<T>> {
    this.requests.push(request);
    if (this.responses.length === 0) throw new Error("Missing fake response.");
    return { status: 200, data: this.responses.shift() as T };
  }
}

const query = {
  storeCode: "UNTRUSTED",
  deviceCode: " IPAD-2 ",
  soldFromIso: "2026-07-27T00:00:00+10:00",
  soldToIso: "2026-07-27T23:59:59.999+10:00",
  keyword: " 930001 ",
  take: 100 as const,
};

test("list 固定可信门店和 take=100，并严格转为整数分", async () => {
  const transport = new QueueTransport([
    {
      success: true,
      data: {
        orders: [
          {
            orderGuid: "10000000-0000-4000-8000-000000000001",
            storeCode: "S1",
            deviceCode: "IPAD-2",
            cashierName: "Alice",
            soldAt: "2026-07-27T01:02:03Z",
            totalAmount: 12.34,
            discountAmount: 0.35,
            actualAmount: 11.99,
            lineCount: 2,
            paymentSummary: "Cash",
            statusLabel: "Synced",
          },
        ],
      },
    },
  ]);
  const api = new HbposRemoteHistoryApi(transport, " S1 ");

  const rows = await api.list(query);

  assert.deepEqual(transport.requests, [
    {
      method: "GET",
      url: "/api/v1/orders/history",
      params: {
        storeCode: "S1",
        deviceCode: "IPAD-2",
        soldFrom: "2026-07-26T14:00:00.000Z",
        soldTo: "2026-07-27T13:59:59.999Z",
        keyword: "930001",
        take: 100,
      },
    },
  ]);
  assert.deepEqual(rows, [
    {
      orderGuid: "10000000-0000-4000-8000-000000000001",
      storeCode: "S1",
      deviceCode: "IPAD-2",
      cashierName: "Alice",
      soldAtIso: "2026-07-27T01:02:03.000Z",
      totalCents: 1234,
      discountCents: 35,
      actualAmountCents: 1199,
      lineCount: 2,
      paymentSummary: "Cash",
      statusLabel: "Synced",
    },
  ]);
});

test("list 未指定终端时不附加有效终端筛选", async () => {
  const transport = new QueueTransport([
    {
      success: true,
      data: { orders: [] },
    },
  ]);
  const api = new HbposRemoteHistoryApi(transport, "S1");

  await api.list({
    ...query,
    deviceCode: null,
  });

  assert.equal(transport.requests[0]?.params?.storeCode, "S1");
  assert.equal(transport.requests[0]?.params?.deviceCode, undefined);
});

test("历史订单里商品名称、货号带换行时换成空格，整单仍能打开", async () => {
  const transport = new QueueTransport([
    {
      success: true,
      data: {
        orderGuid: "10000000-0000-4000-8000-000000000001",
        storeCode: "S1",
        deviceCode: "POS-2",
        cashierName: "Alice",
        soldAt: "2026-07-27T01:02:03Z",
        totalAmount: 4.99,
        discountAmount: 0,
        actualAmount: 4.99,
        lines: [
          {
            orderLineGuid: "20000000-0000-4000-8000-000000000001",
            productCode: "P1",
            referenceCode: null,
            displayName: "Fringe Door Curtain\n1*2M Gold",
            lookupCode: "930001",
            itemNumber: "YM1751-\n*NFD*",
            quantity: 1,
            unitPrice: 4.99,
            discountAmount: 0,
            actualAmount: 4.99,
            kind: 1,
          },
        ],
        payments: [],
      },
    },
  ]);

  const details = await new HbposRemoteHistoryApi(transport, "S1").getDetails(
    "10000000-0000-4000-8000-000000000001",
  );

  assert.equal(details?.lines[0]?.displayName, "Fringe Door Curtain 1*2M Gold");
  assert.equal(details?.lines[0]?.itemNumber, "YM1751- *NFD*");
});

test("details 将数量转为十进制字符串，并只保留付款脱敏白名单", async () => {
  const transport = new QueueTransport([
    {
      success: true,
      data: {
        orderGuid: "10000000-0000-4000-8000-000000000001",
        storeCode: "S1",
        deviceCode: "IPAD-2",
        cashierName: "Alice",
        soldAt: "2026-07-27T01:02:03Z",
        totalAmount: 12.34,
        discountAmount: 0,
        actualAmount: 12.34,
        lines: [
          {
            orderLineGuid: "20000000-0000-4000-8000-000000000001",
            productCode: "P1",
            referenceCode: "PUBLIC-PRODUCT-REF",
            displayName: "Tea",
            lookupCode: "930001",
            itemNumber: "I1",
            quantity: 1.25e-7,
            unitPrice: 12.34,
            discountAmount: 0,
            actualAmount: 12.34,
            kind: 1,
          },
        ],
        payments: [
          {
            paymentGuid: "30000000-0000-4000-8000-000000000001",
            method: 2,
            amount: 12.34,
            reference: "provider-checkout-secret",
            cardTransactions: [
              {
                processor: "provider-id",
                txnRef: "txn-secret",
                authCode: "AUTH-SECRET",
                cardType: "VISA",
                cardBin: 411111,
                maskedCardNumber: "**** **** **** 1234",
                merchantId: "MERCHANT-SECRET",
                responseCode: "00",
                responseText: "APPROVED",
                stan: "123456",
                receiptText: "RAW RECEIPT SECRET",
                refundReference: "REFUND-SECRET",
              },
            ],
          },
        ],
      },
    },
  ]);
  const api = new HbposRemoteHistoryApi(transport, "S1");

  const details = await api.getDetails(
    "10000000-0000-4000-8000-000000000001",
  );

  assert.equal(details?.lines[0]?.quantity, "0.000000125");
  assert.deepEqual(details?.payments, [
    {
      paymentGuid: "30000000-0000-4000-8000-000000000001",
      method: "card",
      amountCents: 1234,
      displayReference: null,
      cardType: "VISA",
      maskedCardNumber: "**** **** **** 1234",
    },
  ]);
  const serialized = JSON.stringify(details);
  for (const secret of [
    "provider-checkout-secret",
    "provider-id",
    "txn-secret",
    "AUTH-SECRET",
    "411111",
    "MERCHANT-SECRET",
    "123456",
    "RAW RECEIPT SECRET",
    "REFUND-SECRET",
    "APPROVED",
  ]) {
    assert.equal(serialized.includes(secret), false);
  }
});

test("完整 PAN 即使来自 masked 字段也被丢弃", async () => {
  const transport = new QueueTransport([
    {
      success: true,
      data: {
        orderGuid: "10000000-0000-4000-8000-000000000001",
        storeCode: "S1",
        deviceCode: "IPAD-2",
        cashierName: "Alice",
        soldAt: "2026-07-27T01:02:03Z",
        totalAmount: 1,
        discountAmount: 0,
        actualAmount: 1,
        lines: [],
        payments: [
          {
            paymentGuid: "30000000-0000-4000-8000-000000000001",
            method: 2,
            amount: 1,
            reference: "ignore-me",
            cardTransactions: [
              {
                maskedCardNumber: "4111111111111111",
              },
            ],
          },
        ],
      },
    },
  ]);

  const details = await new HbposRemoteHistoryApi(
    transport,
    "S1",
  ).getDetails("10000000-0000-4000-8000-000000000001");

  assert.equal(details?.payments[0]?.maskedCardNumber, null);
});

test("details 带回服务端存下的现金实收与找零；缺失、不合法或实收小于找零时保守处理", async () => {
  const detailsWith = async (cash: Record<string, unknown>) =>
    new HbposRemoteHistoryApi(
      new QueueTransport([
        {
          success: true,
          data: {
            orderGuid: "10000000-0000-4000-8000-000000000001",
            storeCode: "S1",
            deviceCode: "POS-2",
            cashierName: "Alice",
            soldAt: "2026-07-27T01:02:03Z",
            totalAmount: 2.5,
            discountAmount: 0,
            actualAmount: 2.5,
            lines: [],
            payments: [],
            ...cash,
          },
        },
      ]),
      "S1",
    ).getDetails("10000000-0000-4000-8000-000000000001");
  const settlement = async (cash: Record<string, unknown>) => {
    const details = await detailsWith(cash);
    return [details?.cashTenderedCents, details?.cashChangeCents];
  };

  // 应收 2.50，顾客给 5.00，找零 2.50。
  assert.deepEqual(await settlement({ cashTenderedAmount: 5, cashChangeAmount: 2.5 }), [500, 250]);
  // 刚好付清：找零 0 也要带回。
  assert.deepEqual(await settlement({ cashTenderedAmount: 2.5, cashChangeAmount: 0 }), [250, 0]);
  // 旧服务端不返回这两个字段、旧订单返回 null：都当作没有。
  assert.deepEqual(await settlement({}), [null, null]);
  assert.deepEqual(await settlement({ cashTenderedAmount: null, cashChangeAmount: null }), [null, null]);
  // 没有找零就不信实收；找零不合法也当作没有，整张订单详情照常读出。
  assert.deepEqual(await settlement({ cashTenderedAmount: 5 }), [null, null]);
  assert.deepEqual(await settlement({ cashTenderedAmount: 5, cashChangeAmount: -1 }), [null, null]);
  assert.deepEqual(await settlement({ cashTenderedAmount: 5, cashChangeAmount: 2.505 }), [null, null]);
  assert.deepEqual(await settlement({ cashTenderedAmount: 5, cashChangeAmount: "2.5" }), [null, null]);
  // 实收缺失、不合法或小于找零：只留找零。
  assert.deepEqual(await settlement({ cashChangeAmount: 2.5 }), [null, 250]);
  assert.deepEqual(await settlement({ cashTenderedAmount: 1, cashChangeAmount: 2.5 }), [null, 250]);
  assert.deepEqual(await settlement({ cashTenderedAmount: 5.001, cashChangeAmount: 2.5 }), [null, 250]);
});

test("details 带回服务端认出来的套装子项；没有、认不得的当没有，整张单照常打开", async () => {
  const setSaleOf = async (fields: Record<string, unknown>) => {
    const line = {
      orderLineGuid: "20000000-0000-4000-8000-000000000001",
      productCode: "P1",
      displayName: "WATER BOTTLE 3 COLOURS",
      quantity: 1,
      unitPrice: 4,
      discountAmount: 0,
      actualAmount: 4,
      kind: 1,
      ...fields,
    };
    const details = await new HbposRemoteHistoryApi(
      new QueueTransport([
        {
          success: true,
          data: {
            orderGuid: "10000000-0000-4000-8000-000000000001",
            storeCode: "S1",
            deviceCode: "POS-2",
            cashierName: "Alice",
            soldAt: "2026-07-27T01:02:03Z",
            totalAmount: 4,
            discountAmount: 0,
            actualAmount: 4,
            lines: [line],
            payments: [],
          },
        },
      ]),
      "S1",
    ).getDetails("10000000-0000-4000-8000-000000000001");
    return details?.lines[0];
  };

  assert.deepEqual(
    (await setSaleOf({ setSaleKind: 1, setCodeId: "C1", setItemNumber: "KI093120-02" }))?.setSale,
    { kind: "child", itemNumber: "KI093120-02" },
  );
  assert.deepEqual((await setSaleOf({ setSaleKind: 1 }))?.setSale, {
    kind: "child",
    itemNumber: null,
  });
  assert.deepEqual((await setSaleOf({ setSaleKind: 2, setChildCount: 3 }))?.setSale, {
    kind: "whole-set",
    childCount: 3,
  });
  assert.deepEqual((await setSaleOf({ setSaleKind: 3, setChildCount: 3 }))?.setSale, {
    kind: "unknown",
  });
  // 旧服务端没有这个字段、不是套装返回 null、以后新加的值：行上都不出现 setSale。
  for (const fields of [{}, { setSaleKind: null }, { setSaleKind: 9 }]) {
    const line = await setSaleOf(fields);
    assert.ok(line);
    assert.equal("setSale" in line, false);
  }
});

test("details 的 200/null 保持 null", async () => {
  const transport = new QueueTransport([{ success: true, data: null }]);

  const details = await new HbposRemoteHistoryApi(
    transport,
    "S1",
  ).getDetails("10000000-0000-4000-8000-000000000001");

  assert.equal(details, null);
});

test("金额超过两位小数或响应门店越权时严格拒绝", async () => {
  const invalidMoney = new HbposRemoteHistoryApi(
    new QueueTransport([
      {
        success: true,
        data: {
          orders: [
            {
              orderGuid: "10000000-0000-4000-8000-000000000001",
              storeCode: "S1",
              deviceCode: "IPAD-2",
              cashierName: "Alice",
              soldAt: "2026-07-27T01:02:03Z",
              totalAmount: 1.001,
              discountAmount: 0,
              actualAmount: 1.001,
              lineCount: 1,
            },
          ],
        },
      },
    ]),
    "S1",
  );
  await assert.rejects(() => invalidMoney.list(query), /money/i);

  const wrongStore = new HbposRemoteHistoryApi(
    new QueueTransport([
      {
        success: true,
        data: {
          orders: [
            {
              orderGuid: "10000000-0000-4000-8000-000000000001",
              storeCode: "S2",
              deviceCode: "IPAD-2",
              cashierName: "Alice",
              soldAt: "2026-07-27T01:02:03Z",
              totalAmount: 1,
              discountAmount: 0,
              actualAmount: 1,
              lineCount: 1,
            },
          ],
        },
      },
    ]),
    "S1",
  );
  await assert.rejects(() => wrongStore.list(query), /store/i);
});
