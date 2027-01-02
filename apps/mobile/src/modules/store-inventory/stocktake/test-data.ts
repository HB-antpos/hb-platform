// 盘点各测试共用的样例：只写和用例有关的字段，其余给中性的默认值。
import type { CountDetail, CountLine, CountProduct, CountProductChild, CountSummary } from "./types";

export function productOf(productCode: string, patch: Partial<CountProduct> = {}): CountProduct {
  const { itemNumber = `KI-${productCode}`, barcode = `93000000${productCode.slice(-4).padStart(5, "0")}` } = patch;
  return {
    productCode,
    itemNumber,
    barcode,
    productName: `商品 ${productCode}`,
    codes: [barcode, itemNumber, productCode],
    storedCartonCount: 0,
    storedQuantity: 0,
    children: [],
    ...patch,
  };
}

export function childOf(setCodeId: string, patch: Partial<CountProductChild> = {}): CountProductChild {
  return { setCodeId, codes: [], storedCartonCount: 0, storedQuantity: 0, ...patch };
}

export function countOf(patch: Partial<CountSummary> = {}): CountSummary {
  return {
    countGuid: "c1",
    storeCode: "1013",
    areaGuid: "a3",
    areaName: "过道 3",
    status: "in-progress",
    startedAt: "2027-01-01T13:50:00",
    counterName: "Emma",
    lineCount: 0,
    ...patch,
  };
}

export function countLineOf(productCode: string, shelfQuantity: number, patch: Partial<CountLine> = {}): CountLine {
  return {
    lineGuid: `line-${productCode}-${patch.setCodeId ?? ""}`,
    productCode,
    setCodeId: "",
    itemNumber: `KI-${productCode}`,
    shelfQuantity,
    boxQuantity: 0,
    boxCount: 0,
    countedAt: "2027-01-01T14:00:00",
    countedByName: "Emma",
    isZeroFill: false,
    isInvalid: false,
    ...patch,
  };
}

export function countDetailOf(patch: Partial<CountDetail> = {}): CountDetail {
  const lines = patch.lines ?? [];
  return { count: countOf({ lineCount: lines.length }), lines, expected: [], unclaimed: [], ...patch };
}
