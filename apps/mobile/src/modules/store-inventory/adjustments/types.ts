import type { LookupStatus } from "../stocktake/types";
import type { AdjustmentKind, AdjustmentReason, StockItem } from "../types";

/**
 * 自用、损耗、其它出入库（/react/v1/store-inventory/adjustments）的数据结构，和后端 StockAdjustmentDtos.cs 一致。
 * 约定同第 1 批的 types.ts：空值字段整个不返回；时间是分店当地的字面值。
 */

export interface AdjustmentLookup {
  status: LookupStatus;
  /** 带现在的库存。没有库存数据的也能登记：其它入库之后就有数了，其余的只记进统计 */
  product?: StockItem;
  /** 扫到的是套装的哪个子项；不是套装是空串 */
  setCodeId?: string;
  isCaseCode: boolean;
  candidates: StockItem[];
}

export interface AdjustmentInput {
  storeCode: string;
  /** 一份草稿一个：连点、断网重试，同一个编号只记一次 */
  requestId: string;
  kind: AdjustmentKind;
  productCode: string;
  /** 填正数，是加还是减看 kind；套装一个子项一条，没动的不写 */
  items: { setCodeId: string; quantity: number }[];
  reason: AdjustmentReason;
  note?: string;
  photoKeys: string[];
}

/** 登记过的一笔；套装一个子项一笔。 */
export interface Adjustment {
  adjustmentGuid: string;
  kind: AdjustmentKind;
  productCode: string;
  setCodeId: string;
  itemNumber?: string;
  childItemNumber?: string;
  productName?: string;
  productImage?: string;
  quantity: number;
  reason: AdjustmentReason;
  note?: string;
  photoUrls: string[];
  occurredAt: string;
  operatorName?: string;
  isReversed: boolean;
}

export interface AdjustmentResult {
  adjustments: Adjustment[];
  /** 登记（或撤销）之后这个商品的库存 */
  stock?: StockItem;
}

export interface AdjustmentPage {
  items: Adjustment[];
  total: number;
  page: number;
  pageSize: number;
}
