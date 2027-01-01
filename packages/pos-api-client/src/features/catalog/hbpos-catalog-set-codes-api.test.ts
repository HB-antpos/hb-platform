import assert from "node:assert/strict";
import test from "node:test";

import { HbposApiError, type HbposTransport, type HbposTransportRequest } from "../../transport";

import { HbposCatalogSetCodesApi } from "./hbpos-catalog-set-codes-api";

test("第一次拉不带版本；空字段统一成 null，货号整理成一行", async () => {
  const { api, requests } = apiReturning({
    storeCode: "1042",
    version: "v1",
    changed: true,
    items: [
      { lookupCode: "930001", productCode: "P-SET", setCodeId: "C1", setItemNumber: "KI-\n01 " },
      { lookupCode: "930000", productCode: "P-SET", referenceCode: "R1", setChildCount: 3 },
      { lookupCode: "930009", productCode: "P-SET", setItemNumber: " ", setChildCount: null },
    ],
  });

  const result = await api.getSetCodes({ storeCode: "1042", knownVersion: null });

  assert.deepEqual(requests, [
    {
      method: "GET",
      url: "/api/v1/catalog/sellable-items/set-codes",
      params: { storeCode: "1042" },
      timeoutMs: 60_000,
    },
  ]);
  const empty = { referenceCode: null, setCodeId: null, setItemNumber: null, setChildCount: null };
  assert.deepEqual(result, {
    storeCode: "1042",
    version: "v1",
    changed: true,
    items: [
      { ...empty, lookupCode: "930001", productCode: "P-SET", setCodeId: "C1", setItemNumber: "KI- 01" },
      { ...empty, lookupCode: "930000", productCode: "P-SET", referenceCode: "R1", setChildCount: 3 },
      { ...empty, lookupCode: "930009", productCode: "P-SET" },
    ],
  });
});

test("本机有一份就带上版本，没变时返回空列表", async () => {
  const { api, requests } = apiReturning({
    storeCode: "1042",
    version: "v1",
    changed: false,
    items: [],
  });
  const { signal } = new AbortController();

  const result = await api.getSetCodes({ storeCode: "1042", knownVersion: "v1", signal });

  assert.deepEqual(requests[0]?.params, { storeCode: "1042", knownVersion: "v1" });
  assert.equal(requests[0]?.signal, signal);
  assert.equal(result.changed, false);
  assert.deepEqual(result.items, []);
});

test("门店对不上、字段类型不对：整份不要", async () => {
  const valid = { storeCode: "1042", version: "v1", changed: true, items: [] };
  const code = { lookupCode: "930001", productCode: "P-SET" };
  const cases: unknown[] = [
    { ...valid, storeCode: "1013" },
    { ...valid, version: " " },
    { ...valid, changed: undefined },
    { ...valid, items: null },
    { ...valid, items: [{ ...code, lookupCode: "" }] },
    { ...valid, items: [{ ...code, productCode: null }] },
    { ...valid, items: [{ ...code, setCodeId: 7 }] },
    { ...valid, items: [{ ...code, setChildCount: 0 }] },
    { ...valid, items: [{ ...code, setChildCount: "3" }] },
  ];
  for (const body of cases) {
    await assert.rejects(
      apiReturning(body).api.getSetCodes({ storeCode: "1042", knownVersion: null }),
      (error: unknown) =>
        error instanceof HbposApiError &&
        error.code === "CATALOG_SET_CODES_RESPONSE_INVALID",
      JSON.stringify(body),
    );
  }
});

function apiReturning(data: unknown) {
  const requests: HbposTransportRequest[] = [];
  const transport: HbposTransport = {
    async request<T>(request: HbposTransportRequest) {
      requests.push(request);
      return { status: 200, data: { success: true, data } as T };
    },
  };
  return { api: new HbposCatalogSetCodesApi(transport), requests };
}
