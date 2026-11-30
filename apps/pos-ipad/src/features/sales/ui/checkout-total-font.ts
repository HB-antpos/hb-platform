/**
 * 收银页结算条「应收」大字的字号：按应收列的实际宽度，在几档字号里挑能放下的最大一档。
 *
 * 不用 Text 的 adjustsFontSizeToFit：RN 0.81 安卓端
 * 1. 收不到 minimumFontScale（只认 minimumFontSize），下限退成 4dp；
 * 2. 缩字号每一步都在已缩过的字号上再乘一次比例，一缩就缩过头；
 * 3. 只在文字变化时缩一次、直接改写正在显示的文本，之后列变宽也不再放大。
 * 安卓平板三栏下 AU$10.00 刚好放不下 34 号字时，被缩成约 10 号字，金额换了才恢复。
 */
export const CHECKOUT_TOTAL_FONT_SIZES = [34, 30, 26, 22, 18] as const;

/** 与 styles.checkoutTotalAmount 的 letterSpacing 保持一致。 */
export const CHECKOUT_TOTAL_LETTER_SPACING = -0.5;

/**
 * 粗黑体（fontWeight 900、等宽数字）下每类字符的字宽上限，单位 em。
 * 取值比 Roboto Black / SF Pro Heavy 的实际字宽略大：宁可小一档，也不能让金额被截成「…」。
 */
function glyphWidthEm(char: string): number {
  if (char >= "0" && char <= "9") return 0.66;
  if (char === "." || char === ",") return 0.3;
  if (char === " " || char === " " || char === " ") return 0.3;
  if (char === "$") return 0.66;
  if (char === "-" || char === "−") return 0.66;
  return 0.75;
}

/** 估算金额文字在给定字号下的宽度（pt），含字距。购物车行金额没有负字距，传 0。 */
export function estimateCheckoutTotalWidth(
  text: string,
  fontSize: number,
  letterSpacing: number = CHECKOUT_TOTAL_LETTER_SPACING,
): number {
  const chars = Array.from(text);
  if (chars.length === 0) return 0;
  const glyphs = chars.reduce((sum, char) => sum + glyphWidthEm(char), 0);
  return glyphs * fontSize + letterSpacing * (chars.length - 1);
}

/**
 * 挑字号：从大到小找第一档放得下的；列宽还没量出来时先用最大档。
 * 最小一档也放不下时仍用最小档（18 号下 AU$99,999.99 约 130pt，正常列宽都放得下）。
 */
export function pickCheckoutTotalFontSize(
  text: string,
  availableWidth: number | null,
): number {
  const largest = CHECKOUT_TOTAL_FONT_SIZES[0];
  if (availableWidth === null || !(availableWidth > 0)) return largest;
  for (const size of CHECKOUT_TOTAL_FONT_SIZES) {
    if (estimateCheckoutTotalWidth(text, size) <= availableWidth) return size;
  }
  return CHECKOUT_TOTAL_FONT_SIZES[CHECKOUT_TOTAL_FONT_SIZES.length - 1] ?? largest;
}
