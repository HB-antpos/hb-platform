import {
  cappedCheckoutFontScale,
  estimateCheckoutTotalWidth,
} from "./checkout-total-font";

/**
 * 放大版购物车行（安卓宽屏档）的行金额字号：按固定的金额列宽，在几档字号里挑能放下的最大一档。
 * 不用 Text 的 adjustsFontSizeToFit 的原因同结算条「应收」（见 checkout-total-font.ts）。
 */
export const CART_LINE_TOTAL_FONT_SIZES = [26, 22, 19, 16, 13] as const;

/** 金额列宽（pt），与 styles.cartLineTotalLarge 的 width 一致。默认字号下 AU$100 以内的金额都能用 26 号。 */
export const CART_LINE_TOTAL_LARGE_WIDTH = 136;

/** 估算行金额在给定字号下的宽度（pt）；字宽取值与应收大字共用，行金额没有字距。 */
export function estimateCartLineTotalWidth(
  text: string,
  fontSize: number,
): number {
  return estimateCheckoutTotalWidth(text, fontSize, 0);
}

/**
 * 从大到小挑第一档放得下的字号；最小一档也放不下时仍用最小档。
 * 返回的是样式里的 fontSize：fontScale 是系统字号倍率（useWindowDimensions().fontScale），
 * 金额列宽固定，挑档时要按放大后的宽度算，行金额 Text 的 maxFontSizeMultiplier 与应收用同一上限。
 */
export function pickCartLineTotalFontSize(
  text: string,
  availableWidth: number = CART_LINE_TOTAL_LARGE_WIDTH,
  fontScale: number = 1,
): number {
  const smallest =
    CART_LINE_TOTAL_FONT_SIZES[CART_LINE_TOTAL_FONT_SIZES.length - 1]!;
  const multiplier = cappedCheckoutFontScale(fontScale);
  return (
    CART_LINE_TOTAL_FONT_SIZES.find(
      (size) =>
        estimateCartLineTotalWidth(text, size * multiplier) <= availableWidth,
    ) ?? smallest
  );
}
