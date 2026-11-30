import assert from "node:assert/strict";
import test from "node:test";

import {
  CHECKOUT_TOTAL_FONT_SIZES,
  estimateCheckoutTotalWidth,
  pickCheckoutTotalFontSize,
} from "./checkout-total-font";

test("列宽还没量出来时用最大字号", () => {
  assert.equal(pickCheckoutTotalFontSize("AU$10.00", null), 34);
  assert.equal(pickCheckoutTotalFontSize("AU$10.00", 0), 34);
});

test("安卓平板三栏应收列约 160pt：AU$7.50 保持 34 号，AU$10.00 只降一档到 30 号", () => {
  assert.equal(pickCheckoutTotalFontSize("AU$7.50", 160), 34);
  assert.equal(pickCheckoutTotalFontSize("AU$10.00", 160), 30);
});

test("金额越长字号逐档降低，但不低于最小档", () => {
  assert.equal(pickCheckoutTotalFontSize("AU$1,234.50", 160), 22);
  assert.equal(pickCheckoutTotalFontSize("AU$1,234,567.89", 60), 18);
});

test("选中的字号估算宽度一定放得下列宽", () => {
  const sizes: readonly number[] = CHECKOUT_TOTAL_FONT_SIZES;
  const samples = ["$0.00", "AU$9.99", "AU$10.00", "AU$123.45", "AU$9,999.99", "-AU$12.50"];
  for (const text of samples) {
    for (let width = 120; width <= 400; width += 7) {
      const size = pickCheckoutTotalFontSize(text, width);
      const isSmallest = size === sizes[sizes.length - 1];
      assert.ok(
        isSmallest || estimateCheckoutTotalWidth(text, size) <= width,
        `${text} @ ${width}pt 选了 ${size} 号却放不下`,
      );
      // 能放下更大一档时不应选小档。
      const bigger = sizes[sizes.indexOf(size) - 1];
      if (bigger !== undefined) {
        assert.ok(estimateCheckoutTotalWidth(text, bigger) > width, `${text} @ ${width}pt 本可用 ${bigger} 号`);
      }
    }
  }
});

test("宽度估算随字号线性增长，空串为 0", () => {
  assert.equal(estimateCheckoutTotalWidth("", 34), 0);
  assert.ok(estimateCheckoutTotalWidth("AU$10.00", 34) > estimateCheckoutTotalWidth("AU$10.00", 30));
});
