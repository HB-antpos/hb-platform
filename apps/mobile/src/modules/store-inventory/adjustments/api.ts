// 自用、损耗、其它出入库的接口。请求封装和数组兜底沿用第 1 批的 ../api.ts；这里不改任何数字。
import { arrayOf, get, post, withChildren } from "../api";
import type { AdjustmentKind } from "../types";
import type { Adjustment, AdjustmentInput, AdjustmentLookup, AdjustmentPage, AdjustmentResult } from "./types";

function toAdjustment(raw: Adjustment): Adjustment {
  return { ...raw, photoUrls: arrayOf(raw.photoUrls) };
}

function toResult(raw: AdjustmentResult): AdjustmentResult {
  return { adjustments: arrayOf(raw.adjustments).map(toAdjustment), stock: raw.stock && withChildren(raw.stock) };
}

/** 认一个商品：扫到、输入的码，或者从别的页面带过来的商品。 */
export async function lookupAdjustmentProduct(
  query: { storeCode: string; code: string } | { storeCode: string; productCode: string },
  signal?: AbortSignal,
): Promise<AdjustmentLookup> {
  const raw = await get<AdjustmentLookup>("adjustments/lookup", query, signal);
  return { ...raw, product: raw.product && withChildren(raw.product), candidates: arrayOf(raw.candidates).map(withChildren) };
}

export async function createAdjustment(input: AdjustmentInput): Promise<AdjustmentResult> {
  return toResult(await post<AdjustmentResult>("adjustments", input));
}

export async function undoAdjustment(adjustmentGuid: string): Promise<AdjustmentResult> {
  return toResult(await post<AdjustmentResult>(`adjustments/${encodeURIComponent(adjustmentGuid)}/undo`, undefined));
}

/** 某一天登记的，撤销了的也在。 */
export async function fetchAdjustments(
  query: { storeCode: string; kinds: readonly AdjustmentKind[]; date: string; page: number; pageSize: number },
  signal?: AbortSignal,
): Promise<AdjustmentPage> {
  const { kinds, date, ...rest } = query;
  const raw = await get<AdjustmentPage>("adjustments", { ...rest, kinds: kinds.join(","), from: date, to: date }, signal);
  return { ...raw, items: arrayOf(raw.items).map(toAdjustment) };
}
