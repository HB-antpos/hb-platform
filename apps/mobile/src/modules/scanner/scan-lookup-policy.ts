import {
  rememberScanLookupProduct,
  type ScanLookupCache,
} from "./scan-lookup-cache";
import type { StoreOrderProductItem } from "@/modules/shop/types";

/** 后端靠外箱箱码换算才认出来的商品：不知道一箱几件。 */
export function isCaseCodeMatch(matchType?: string | null): boolean {
  return matchType?.trim().toLowerCase() === "casecode";
}

export function rememberScanLookupProductForMatch(
  cache: ScanLookupCache,
  storeCode: string | null | undefined,
  barcode: string,
  product: StoreOrderProductItem,
  now: number,
  matchType?: string | null,
) {
  const normalizedMatchType = matchType?.trim().toLowerCase();
  if (normalizedMatchType === "locationbarcode" || normalizedMatchType === "locationcode") {
    // 货位映射可能随绑定变化，不能把远端货位结果写入 60 秒商品扫码缓存。
    return;
  }
  if (isCaseCodeMatch(matchType)) {
    // 外箱箱码每次都要问一箱几件；写进缓存后下一枪会直接按起订量加购。
    return;
  }

  // 普通商品命中（含旧版 barcode/fallback）保持原有缓存行为。
  rememberScanLookupProduct(cache, storeCode, barcode, product, now);
}
