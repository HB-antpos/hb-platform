/**
 * 收银页结算条「应收」大字的字号：按应收列的实际宽度，在几档字号里挑能放下的最大一档。
 *
 * 不用 Text 的 adjustsFontSizeToFit：RN 0.81 安卓端
 * 1. 收不到 minimumFontScale（只认 minimumFontSize），下限退成 4dp；
 * 2. 缩字号每一步都在已缩过的字号上再乘一次比例，一缩就缩过头；
 * 3. 只在文字变化时缩一次、直接改写正在显示的文本，之后列变宽也不再放大。
 * 安卓平板三栏下 AU$10.00 刚好放不下 34 号字时，被缩成约 10 号字，金额换了才恢复。
 *
 * 自己挑字号就要按「实际画出来的宽度」估，否则金额会被截成「…」：
 * - 系统字号倍率（iOS 动态字体 / 安卓字体大小）会放大 fontSize，字距不放大
 *   （iPad 13 寸 1.235 倍时 34 号实际约 42pt，曾显示成「AU$0....」）；
 * - iOS 的 SF Pro Black 比安卓的 Roboto Black 宽，两端分开取字宽。
 */
export const CHECKOUT_TOTAL_FONT_SIZES = [34, 30, 26, 22, 18] as const;

/** 与 styles.checkoutTotalAmount 的 letterSpacing 保持一致。 */
export const CHECKOUT_TOTAL_LETTER_SPACING = -0.5;

/**
 * 应收最多跟随系统字号放大到 1.353 倍（iOS 非辅助功能档的上限），再大整行也放不下长金额。
 * 应收 Text 的 maxFontSizeMultiplier 必须用同一个值。
 */
export const CHECKOUT_TOTAL_MAX_FONT_SIZE_MULTIPLIER = 1.353;

/** 应收和小计 / 折扣同一行时至少要放得下的字号；列更窄就让应收换到独占一行。 */
export const CHECKOUT_TOTAL_MIN_INLINE_FONT_SIZE = 22;

/** 应收用的系统粗黑体：iOS 是 SF Pro，安卓是 Roboto。 */
export type CheckoutTotalTypeface = "roboto" | "sf-pro";

export type CheckoutTotalFontOptions = Readonly<{
  /** 系统字号倍率（useWindowDimensions().fontScale）。 */
  fontScale?: number;
  typeface?: CheckoutTotalTypeface;
}>;

/**
 * 粗黑体（fontWeight 900、等宽数字）下每类字符的字宽上限，单位 em。
 * 取值比实际字宽略大：宁可小一档，也不能让金额被截成「…」。
 * SF Pro 一列按 iOS 26.5 模拟器 18～34 号实测取值（数字和 $ 约 0.69～0.70em，小数点最宽约 0.37em）。
 */
function glyphWidthEm(char: string, typeface: CheckoutTotalTypeface): number {
  const sfPro = typeface === "sf-pro";
  if (char >= "0" && char <= "9") return sfPro ? 0.71 : 0.66;
  if (char === "." || char === ",") return sfPro ? 0.37 : 0.3;
  if (char === " " || char === " " || char === " ") return 0.3;
  if (char === "$" || char === "−") return sfPro ? 0.71 : 0.66;
  if (char === "-") return sfPro ? 0.48 : 0.66;
  return sfPro ? 0.77 : 0.75;
}

/**
 * 估算金额文字在给定字号下的宽度（pt），含字距。fontSize 传实际画出来的字号（已乘系统倍率）。
 * 购物车行金额没有负字距，传 0。
 */
export function estimateCheckoutTotalWidth(
  text: string,
  fontSize: number,
  letterSpacing: number = CHECKOUT_TOTAL_LETTER_SPACING,
  typeface: CheckoutTotalTypeface = "roboto",
): number {
  const chars = Array.from(text);
  if (chars.length === 0) return 0;
  const glyphs = chars.reduce((sum, char) => sum + glyphWidthEm(char, typeface), 0);
  return glyphs * fontSize + letterSpacing * (chars.length - 1);
}

/** 金额类文字实际生效的系统字号倍率（上限同 CHECKOUT_TOTAL_MAX_FONT_SIZE_MULTIPLIER）。 */
export function cappedCheckoutFontScale(fontScale: number): number {
  return fontScale > 0
    ? Math.min(fontScale, CHECKOUT_TOTAL_MAX_FONT_SIZE_MULTIPLIER)
    : 1;
}

/** 样式字号为 size 时，应收实际画出来的估算宽度。 */
function renderedTotalWidth(
  text: string,
  size: number,
  { fontScale = 1, typeface = "roboto" }: CheckoutTotalFontOptions,
): number {
  return estimateCheckoutTotalWidth(
    text,
    size * cappedCheckoutFontScale(fontScale),
    CHECKOUT_TOTAL_LETTER_SPACING,
    typeface,
  );
}

/** 应收列的最小同行宽度：结算条剩余宽度小于它时，应收换到独占一行。 */
export function checkoutTotalMinInlineWidth(
  text: string,
  options: CheckoutTotalFontOptions = {},
): number {
  return Math.ceil(
    renderedTotalWidth(text, CHECKOUT_TOTAL_MIN_INLINE_FONT_SIZE, options),
  );
}

/**
 * 挑字号：从大到小找第一档放得下的；列宽还没量出来时先用最大档。
 * 返回的是样式里的 fontSize（系统倍率由 React Native 另外乘上）。
 * 最小一档也放不下时仍用最小档：结算条放不下时应收独占一行，正常列宽都放得下。
 */
export function pickCheckoutTotalFontSize(
  text: string,
  availableWidth: number | null,
  options: CheckoutTotalFontOptions = {},
): number {
  const largest = CHECKOUT_TOTAL_FONT_SIZES[0];
  if (availableWidth === null || !(availableWidth > 0)) return largest;
  for (const size of CHECKOUT_TOTAL_FONT_SIZES) {
    if (renderedTotalWidth(text, size, options) <= availableWidth) return size;
  }
  return CHECKOUT_TOTAL_FONT_SIZES[CHECKOUT_TOTAL_FONT_SIZES.length - 1] ?? largest;
}
