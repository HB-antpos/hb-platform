// 审核模式里自用、损耗、其它出入库的演示数据。登记和撤销直接改 store-inventory-routes.ts 里那份库存。
import type { Adjustment, AdjustmentInput, AdjustmentLookup, AdjustmentResult } from "../store-inventory/adjustments/types";
import { createIosReviewImagePreview } from "./helpers";
import {
  BASE_PATH,
  itemOf,
  OPERATOR,
  paged,
  ReviewRejection,
  STORE_CODE,
  STORE_NAME,
  type InventoryRoute,
  type Product,
  type ReviewState,
  type Unit,
  type UnitAdjustment,
} from "./store-inventory-routes";
import { lookupCode, slotIn } from "./store-stocktake-routes";

interface Booked {
  product: Product;
  unit: Unit;
  adjustment: UnitAdjustment;
}

/** 登记过的，新的在前。 */
function bookedIn(state: ReviewState): Booked[] {
  return state.products
    .flatMap((product) => product.units.flatMap((unit) => unit.adjustments.map((adjustment) => ({ product, unit, adjustment }))))
    .sort((a, b) => b.adjustment.order - a.adjustment.order);
}

function adjustmentOf({ product, unit, adjustment }: Booked): Adjustment {
  const { adjustmentGuid, kind, quantity, reason, note, photoUrls, at, undoneAt } = adjustment;
  return {
    adjustmentGuid, kind, productCode: product.productCode, setCodeId: unit.setCodeId, itemNumber: product.itemNumber,
    childItemNumber: product.units.length > 1 ? unit.itemNumber : undefined, productName: product.productName,
    quantity: Math.abs(quantity), reason, note, photoUrls, occurredAt: at, operatorName: OPERATOR, isReversed: undoneAt !== undefined,
  };
}

function resultOf(state: ReviewState, booked: readonly Booked[]): AdjustmentResult {
  return { adjustments: booked.map(adjustmentOf), stock: itemOf(state, booked[0].product) };
}

export function registerStoreAdjustmentRoutes(route: InventoryRoute) {
  route("GET", "adjustments/lookup", (state, { query }): AdjustmentLookup => {
    const { status, product, setCodeId, isCaseCode } = lookupCode(state, query.get("productCode") ?? query.get("code") ?? "");
    const owner = state.products.find((item) => item.productCode === product?.productCode);
    return { status, product: owner && itemOf(state, owner), setCodeId, isCaseCode, candidates: [] };
  });
  route("POST", "adjustments", (state, { body }): AdjustmentResult => {
    const { requestId, kind, productCode, items, reason, note, photoKeys } = body as AdjustmentInput;
    const existing = bookedIn(state).filter((item) => item.adjustment.requestId === requestId);
    if (existing.length > 0) return resultOf(state, existing);
    const event = state.happen(0);
    const booked = items.map(({ setCodeId, quantity }): Booked => {
      const slot = slotIn(state, productCode, setCodeId);
      const adjustment: UnitAdjustment = {
        ...event, adjustmentGuid: `review-adjustment-${event.order}-${setCodeId}`, requestId, kind, reason, note,
        quantity: kind === "other-in" ? quantity : -quantity, photoUrls: photoKeys.map(() => createIosReviewImagePreview().uri),
      };
      slot.unit.adjustments.push(adjustment);
      return { ...slot, adjustment };
    });
    return resultOf(state, booked);
  });
  route("POST", new RegExp(`^${BASE_PATH}/adjustments/([^/]+)/undo$`), (state, { match }): AdjustmentResult => {
    const booked = bookedIn(state).find((item) => item.adjustment.adjustmentGuid === match?.[1]);
    if (!booked) throw new ReviewRejection("ADJUSTMENT_NOT_FOUND", "找不到这笔登记");
    booked.adjustment.undoneAt ??= state.nowText;
    return resultOf(state, [booked]);
  });
  route("GET", "adjustments", (state, { query }) => {
    const kinds = (query.get("kinds") ?? "").split(",");
    const [from, to] = [query.get("from") ?? "", query.get("to") ?? "~"];
    return paged(bookedIn(state).map(adjustmentOf).filter(({ kind, occurredAt }) =>
      kinds.includes(kind) && occurredAt.slice(0, 10) >= from && occurredAt.slice(0, 10) <= to), query);
  });
  // 一行 = 类型 × 原因，几笔、几件；撤销的不算。
  route("GET", "adjustments/summary", (state) => {
    const rows = new Map<string, { kind: string; reason: string; count: number; quantity: number }>();
    bookedIn(state).map(adjustmentOf).filter((item) => !item.isReversed).forEach(({ kind, reason, quantity }) => {
      const row = rows.get(`${kind}/${reason}`) ?? { kind, reason, count: 0, quantity: 0 };
      rows.set(`${kind}/${reason}`, { ...row, count: row.count + 1, quantity: row.quantity + quantity });
    });
    return {
      from: `${state.day(0).slice(0, 8)}01`, to: state.day(0),
      rows: [...rows.values()].map((row) => ({ storeCode: STORE_CODE, storeName: STORE_NAME, ...row, missingCostCount: 0 })),
    };
  });
  route("POST", "photos", (state) => ({ photoKey: `store-inventory/${STORE_CODE}/review-${state.happen(0).order}.jpg` }));
}
