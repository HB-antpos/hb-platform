// 登记页填的东西：选了什么商品、几件、还缺什么、提交后库存剩几件。纯函数，方便测。
import { childName } from "../labels";
import { ADJUSTMENT_REASONS, parseReceived, round2 } from "../logic";
import type { AdjustmentKind, AdjustmentReason, StockFigures, StockItem } from "../types";
import type { Adjustment, AdjustmentInput } from "./types";

/** 一笔登记最多几张照片，后端同一个数。 */
export const MAX_PHOTOS = 3;

export interface DraftPhoto {
  /** 压好之后在手机上的地址 */
  uri: string;
  /** 传上去之后的编号；还没有 = 正在传，或者没传上 */
  photoKey?: string;
  isFailed?: boolean;
}

export interface AdjustDraft {
  product: StockItem | null;
  /** 每一格填的字，按 setCodeId；不是套装的只有空串那一格 */
  quantities: Readonly<Record<string, string>>;
  reason: AdjustmentReason | null;
  note: string;
  photos: readonly DraftPhoto[];
}

export const EMPTY_DRAFT: AdjustDraft = { product: null, quantities: {}, reason: null, note: "", photos: [] };

const KIND_GROUPS: readonly (readonly AdjustmentKind[])[] = [["store-use", "write-off"], ["other-in", "other-out"]];

/** 一页里能来回切的两种：自用和损耗，其它入库和其它出库。地址里写的不认识就当自用。 */
export function parseKind(value: string): { kind: AdjustmentKind; kinds: readonly AdjustmentKind[] } {
  const kinds = KIND_GROUPS.find((group) => group.some((kind) => kind === value)) ?? KIND_GROUPS[0];
  return { kind: kinds.find((kind) => kind === value) ?? kinds[0], kinds };
}

/** 库存是加还是减。 */
export function signOf(kind: AdjustmentKind): 1 | -1 {
  return kind === "other-in" ? 1 : -1;
}

export interface AdjustUnit {
  setCodeId: string;
  /** 套装的子项才有 */
  name: string | null;
  figures: StockFigures;
}

/** 要填数量的每一格：套装一个子项一格，停用了的不能登记。 */
export function unitsOf(product: StockItem): AdjustUnit[] {
  if (product.children.length === 0) return [{ setCodeId: "", name: null, figures: product }];
  return product.children
    .filter((child) => child.isActive)
    .map((child) => ({ setCodeId: child.setCodeId, name: childName(child), figures: child }));
}

export function stepped(draft: AdjustDraft, setCodeId: string, change: number): AdjustDraft {
  const quantity = Math.max(0, (parseReceived(draft.quantities[setCodeId]) ?? 0) + change);
  return { ...draft, quantities: { ...draft.quantities, [setCodeId]: String(quantity) } };
}

/** 扫到一个商品：先填 1 件；同一个再扫一次就再加 1。套装没扫到具体哪个子项的都空着，不替人猜。 */
export function withProduct(draft: AdjustDraft, product: StockItem, setCodeId: string): AdjustDraft {
  // 换了商品，备注和照片说的就不是它了；原因常常连着几个都一样，留着。
  const base = draft.product?.productCode === product.productCode ? draft : { ...EMPTY_DRAFT, reason: draft.reason };
  const next = { ...base, product };
  return product.children.length > 0 && !setCodeId ? next : stepped(next, setCodeId, 1);
}

/** 换一种登记：这一种没有的原因去掉。 */
export function withKind(draft: AdjustDraft, kind: AdjustmentKind): AdjustDraft {
  return draft.reason && !ADJUSTMENT_REASONS[kind].includes(draft.reason) ? { ...draft, reason: null } : draft;
}

export function itemsOf({ quantities }: AdjustDraft): AdjustmentInput["items"] {
  return Object.entries(quantities).flatMap(([setCodeId, text]) => {
    const quantity = parseReceived(text);
    return quantity ? [{ setCodeId, quantity }] : [];
  });
}

/** 填过东西，离开、换商品之前要问一句。只剩上一笔留下的原因不算。 */
export function isFilled(draft: AdjustDraft): boolean {
  return itemsOf(draft).length > 0 || draft.note.trim() !== "" || draft.photos.length > 0;
}

export type Missing = "product" | "quantity" | "reason" | "photos" | "failed-photos";

/** 还差什么不能提交；齐了是空。 */
export function missingOf(draft: AdjustDraft): Missing | null {
  const { product, quantities, reason, photos } = draft;
  if (!product) return "product";
  const isUnreadable = Object.values(quantities).some((text) => text.trim() !== "" && parseReceived(text) === null);
  if (isUnreadable || itemsOf(draft).length === 0) return "quantity";
  if (!reason) return "reason";
  if (photos.some((photo) => photo.isFailed)) return "failed-photos";
  return photos.some((photo) => !photo.photoKey) ? "photos" : null;
}

export type Outcome =
  /** 记下的就是刚填的这一份 */
  | "recorded"
  /** 上一次其实记上了、只是没收到答复，之后又改过（换了原因、补了照片）：记的还是早先那份 */
  | "earlier"
  /** 上一次记上的那笔后来撤销了，这次什么也没记 */
  | "undone";

/** 提交成功，到底记下了什么。同一个编号服务器只记一次，返回的可能是早先那笔。照片的地址和编号对不上号，只能比张数。 */
export function outcomeOf(
  saved: readonly Adjustment[],
  { items, reason, note = "", photoKeys }: Pick<AdjustmentInput, "items" | "reason" | "note" | "photoKeys">,
): Outcome {
  const kept = saved.filter((adjustment) => !adjustment.isReversed);
  if (kept.length === 0) return "undone";
  const isSame = kept.length === items.length
    && kept.every((adjustment) =>
      adjustment.reason === reason && (adjustment.note ?? "") === note && adjustment.photoUrls.length === photoKeys.length)
    && items.every(({ setCodeId, quantity }) => kept.some((adjustment) => adjustment.setCodeId === setCodeId && adjustment.quantity === quantity));
  return isSame ? "recorded" : "earlier";
}

/** 提交之后这一格的库存；没有库存数据的是空。 */
export function stockAfter({ quantity }: StockFigures, text: string | undefined, kind: AdjustmentKind): number | null {
  return quantity === undefined ? null : round2(quantity + signOf(kind) * (parseReceived(text) ?? 0));
}
