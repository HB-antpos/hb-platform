import { getCaseCodeItemBarcode } from "@/modules/scanner/barcode-variants";

/** 数字键盘的输入状态：pristine = 还是预填的数，按下第一个数字就整个换掉，不用先删。 */
export interface QuantityPadState {
  text: string;
  pristine: boolean;
}

export type QuantityPadKey = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "clear" | "backspace";

/** 与后端单商品件数上限（100000）的位数一致，再长一定超范围。 */
const MAX_DIGITS = 6;

export function createQuantityPadState(initial: number | null): QuantityPadState {
  return initial != null && initial > 0 ? { text: String(initial), pristine: true } : { text: "", pristine: false };
}

export function pressQuantityPadKey(state: QuantityPadState, key: QuantityPadKey): QuantityPadState {
  if (key === "clear") return { text: "", pristine: false };
  // 预填的数按退格是「不要这个数」，整个清掉；自己输的才逐位删。
  if (key === "backspace") return { text: state.pristine ? "" : state.text.slice(0, -1), pristine: false };
  const base = state.pristine ? "" : state.text;
  if (base.length >= MAX_DIGITS) return state;
  const text = `${base}${key}`.replace(/^0+/, "");
  return { text, pristine: false };
}

export function quantityPadValue(state: QuantityPadState): number | null {
  const value = Number.parseInt(state.text, 10);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** 像外箱箱码（14 位且校验位正确）。只是「像」：它也可能本身就登记成了某个商品的条码，要以查询结果为准。 */
export function looksLikeCaseCode(code: string): boolean {
  return getCaseCodeItemBarcode(code.trim()) !== null;
}
