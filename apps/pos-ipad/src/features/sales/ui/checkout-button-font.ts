import {
  cappedCheckoutFontScale,
  estimateCheckoutTotalWidth,
  type CheckoutTotalFontOptions,
} from "./checkout-total-font";

/**
 * 支付键第二行金额的字号：按按钮文字区的实际宽度和系统字号挑能放下的最大一档。
 *
 * 不用 adjustsFontSizeToFit：原来「跳转支付\n金额」拼成一个两行 Text，金额放不下时系统缩字不起作用，
 * 第二行整行画不出来，按钮上只剩「跳转支付」（iOS 模拟器实测：13 寸 1.235 倍时 AU$100.00 起、
 * 默认字号下 AU$12,345.67）。安卓上它还会缩过头且不回弹（见 checkout-total-font.ts）。
 */
export const CHECKOUT_BUTTON_AMOUNT_FONT_SIZES = [
  26, 24, 22, 20, 18, 16, 14, 12,
] as const;

/**
 * 动作行（「跳转支付」/「Go to payment」）最多放大到 1.2 倍：再大时三栏窄按钮会把英文单词从中间折断，
 * 也会挤掉金额行的高度。动作 Text 的 maxFontSizeMultiplier 用这个值。
 */
export const CHECKOUT_BUTTON_ACTION_MAX_FONT_SIZE_MULTIPLIER = 1.2;

/**
 * 返回样式里的 fontSize（系统倍率由 React Native 另外乘上，金额 Text 须同时把
 * maxFontSizeMultiplier 设为应收的上限倍率）。宽度还没量出来时先用最大档。
 */
export function pickCheckoutButtonAmountFontSize(
  text: string,
  availableWidth: number | null,
  { fontScale = 1, typeface = "roboto" }: CheckoutTotalFontOptions = {},
): number {
  const largest = CHECKOUT_BUTTON_AMOUNT_FONT_SIZES[0];
  if (availableWidth === null || !(availableWidth > 0)) return largest;
  const multiplier = cappedCheckoutFontScale(fontScale);
  return (
    CHECKOUT_BUTTON_AMOUNT_FONT_SIZES.find(
      (size) =>
        // 按钮文字没有字距。
        estimateCheckoutTotalWidth(text, size * multiplier, 0, typeface) <=
        availableWidth,
    ) ?? CHECKOUT_BUTTON_AMOUNT_FONT_SIZES.at(-1)!
  );
}
