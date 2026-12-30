import type { ContainerNewProductItem } from "./types";

// 匹配时忽略空格和各种横杠：门店照着标签输货号常漏掉横杠，中文输入法、iOS 智能标点还会把它换成全角或长横杠
const IGNORED_CHARACTERS = /[\s\-‐-―−－]/;

function normalizeCharacters(value: string): { text: string; positions: number[] } {
  let text = "";
  const positions: number[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (IGNORED_CHARACTERS.test(character)) continue;
    text += character.toUpperCase();
    positions.push(index);
  }
  return { text, positions };
}

/** 有没有在按货号筛：只有空格或横杠时当作没输。 */
export function hasItemNumberKeyword(keyword: string): boolean {
  return normalizeCharacters(keyword).text.length > 0;
}

/**
 * 关键字在货号原文里的位置 [start, end)，用来高亮；不匹配或没输关键字时为 null。
 * 包含匹配，忽略大小写、空格和横杠；筛选与高亮共用这一处，不会出现「搜到了却没有高亮」。
 */
export function findItemNumberMatch(itemNumber: string | null, keyword: string): { start: number; end: number } | null {
  const target = normalizeCharacters(keyword).text;
  if (!itemNumber || !target) return null;
  const source = normalizeCharacters(itemNumber);
  const index = source.text.indexOf(target);
  if (index < 0) return null;
  return { start: source.positions[index], end: source.positions[index + target.length - 1] + 1 };
}

/** 没输关键字时全部通过；输了之后，没有 HB 货号的商品不显示（卡片上兜底显示的商品编码不参与匹配）。 */
export function matchesItemNumber(item: Pick<ContainerNewProductItem, "hbProductNo">, keyword: string): boolean {
  return !hasItemNumberKeyword(keyword) || findItemNumberMatch(item.hbProductNo, keyword) !== null;
}

export type ScannedItemNumber =
  | { kind: "found"; itemNumber: string }
  /** 同一条码挂在几个货号上：不替用户挑，提示后让其手动输入 */
  | { kind: "multiple"; itemNumbers: string[] }
  | { kind: "noItemNumber" }
  | { kind: "notFound" };

// 12 位 UPC 会被相机读成补 0 的 13 位 EAN，前导 0 不参与比较
function normalizeBarcode(value: string): string {
  return value.trim().toUpperCase().replace(/^0+/, "");
}

/** 扫到的条码 → 本期列表里对应商品的货号；同一商品分在几个货柜里只算一个货号。 */
export function resolveScannedItemNumber(
  items: readonly Pick<ContainerNewProductItem, "barcode" | "hbProductNo">[],
  barcode: string,
): ScannedItemNumber {
  const target = normalizeBarcode(barcode);
  const matched = target ? items.filter((item) => item.barcode !== null && normalizeBarcode(item.barcode) === target) : [];
  if (matched.length === 0) return { kind: "notFound" };
  const itemNumbers = new Map<string, string>();
  for (const { hbProductNo } of matched) {
    if (hbProductNo && !itemNumbers.has(hbProductNo.toUpperCase())) itemNumbers.set(hbProductNo.toUpperCase(), hbProductNo);
  }
  const unique = [...itemNumbers.values()];
  if (unique.length === 0) return { kind: "noItemNumber" };
  return unique.length === 1 ? { kind: "found", itemNumber: unique[0] } : { kind: "multiple", itemNumbers: unique };
}
