import assert from "node:assert/strict";
import test from "node:test";

import {
  CART_LINE_TOTAL_FONT_SIZES,
  CART_LINE_TOTAL_LARGE_WIDTH,
  estimateCartLineTotalWidth,
  pickCartLineTotalFontSize,
} from "./cart-line-total-font";

test("常见金额用最大字号 26", () => {
  for (const text of ["AU$2.50", "AU$10.00", "AU$99.99", "-AU$2.50"]) {
    assert.equal(pickCartLineTotalFontSize(text), 26, text);
  }
});

test("金额越长字号逐档降低，但不低于最小档", () => {
  assert.equal(pickCartLineTotalFontSize("AU$100.00"), 22);
  assert.equal(pickCartLineTotalFontSize("AU$1,234.50"), 19);
  assert.equal(pickCartLineTotalFontSize("AU$1,234,567.89"), 16);
});

test("挑出的字号估算宽度放得下，且不会错过更大的一档", () => {
  const sizes: readonly number[] = CART_LINE_TOTAL_FONT_SIZES;
  for (const text of ["AU$0.00", "AU$10.00", "AU$123.45", "AU$9,999.99"]) {
    const size = pickCartLineTotalFontSize(text);
    if (size !== sizes[sizes.length - 1]) {
      assert.ok(
        estimateCartLineTotalWidth(text, size) <= CART_LINE_TOTAL_LARGE_WIDTH,
        `${text} 选了 ${size} 号却放不下`,
      );
    }
    const bigger = sizes[sizes.indexOf(size) - 1];
    if (bigger !== undefined) {
      assert.ok(
        estimateCartLineTotalWidth(text, bigger) > CART_LINE_TOTAL_LARGE_WIDTH,
        `${text} 本可用 ${bigger} 号`,
      );
    }
  }
});
