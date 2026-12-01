import assert from "node:assert/strict";
import test from "node:test";

import {
  CHECKOUT_BUTTON_AMOUNT_FONT_SIZES,
  pickCheckoutButtonAmountFontSize,
} from "./checkout-button-font";
import {
  CHECKOUT_TOTAL_MAX_FONT_SIZE_MULTIPLIER,
  estimateCheckoutTotalWidth,
} from "./checkout-total-font";

// iPad Air 三栏支付键宽 236，扣掉左右内边距、描边、图标和间距后，文字区约 161。
const COMPACT_LABEL_WIDTH = 161;
const sfPro = (fontScale: number) =>
  ({ fontScale, typeface: "sf-pro" }) as const;

test("列宽还没量出来时用最大字号 26", () => {
  assert.equal(pickCheckoutButtonAmountFontSize("AU$12,345.67", null), 26);
  assert.equal(pickCheckoutButtonAmountFontSize("AU$12,345.67", 0), 26);
});

test("按系统字号放大后的宽度挑档（真机问题：放大字号后第二行金额整行不见）", () => {
  const pick = (text: string, fontScale: number) =>
    pickCheckoutButtonAmountFontSize(text, COMPACT_LABEL_WIDTH, sfPro(fontScale));
  assert.equal(pick("AU$100.00", 1), 26);
  assert.equal(pick("AU$100.00", 1.235), 20);
  assert.equal(pick("AU$100.00", 1.353), 18);
  assert.equal(pick("AU$12,345.67", 1), 20);
  assert.equal(pick("AU$12,345.67", 1.235), 16);
  assert.equal(pick("AU$12,345.67", 1.353), 14);
});

test("超过应收上限倍率的超大字号按上限计算（Text 同时设 maxFontSizeMultiplier）", () => {
  assert.equal(
    pickCheckoutButtonAmountFontSize(
      "AU$12,345.67",
      COMPACT_LABEL_WIDTH,
      sfPro(3),
    ),
    pickCheckoutButtonAmountFontSize(
      "AU$12,345.67",
      COMPACT_LABEL_WIDTH,
      sfPro(CHECKOUT_TOTAL_MAX_FONT_SIZE_MULTIPLIER),
    ),
  );
});

test("挑出的字号估算宽度放得下，且不会错过更大的一档", () => {
  const sizes: readonly number[] = CHECKOUT_BUTTON_AMOUNT_FONT_SIZES;
  for (const typeface of ["roboto", "sf-pro"] as const) {
    for (const fontScale of [1, 1.235, 1.353]) {
      for (const width of [153, 161, 177, 217]) {
        for (const text of ["AU$0.00", "AU$100.00", "AU$12,345.67"]) {
          const options = { fontScale, typeface };
          const size = pickCheckoutButtonAmountFontSize(text, width, options);
          const rendered = (candidate: number) =>
            estimateCheckoutTotalWidth(
              text,
              candidate * fontScale,
              0,
              typeface,
            );
          const label = `${typeface} ${fontScale} ${width} ${text} → ${size}`;
          assert.ok(rendered(size) <= width, `${label} 放不下`);
          const bigger = sizes[sizes.indexOf(size) - 1];
          if (bigger !== undefined) {
            assert.ok(rendered(bigger) > width, `${label} 本可用 ${bigger}`);
          }
        }
      }
    }
  }
});

test("极窄时落到最小档而不是返回空值", () => {
  assert.equal(
    pickCheckoutButtonAmountFontSize("AU$12,345.67", 10),
    CHECKOUT_BUTTON_AMOUNT_FONT_SIZES.at(-1),
  );
});
