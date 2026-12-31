import assert from "node:assert/strict";
import test from "node:test";

import {
  CHECKOUT_TOTAL_FONT_SIZES,
  CHECKOUT_TOTAL_MAX_FONT_SIZE_MULTIPLIER,
  checkoutTotalMinInlineWidth,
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

test("安卓（Roboto）字宽取值不变，默认就是它", () => {
  // A、U 0.75em，$ 与 4 个数字 0.66em，小数点 0.3em，共 5.1em；7 段字距各 -0.5。
  const expected = 5.1 * 30 - 3.5;
  assert.ok(Math.abs(estimateCheckoutTotalWidth("AU$10.00", 30) - expected) < 1e-6);
  assert.ok(Math.abs(estimateCheckoutTotalWidth("AU$10.00", 30, -0.5, "roboto") - expected) < 1e-6);
});

test("iOS 字宽估算不小于 SF Pro Black 实测排版宽度（否则选中的字号会被截成「…」）", () => {
  // 12-01 在 iPad Air 13 寸模拟器（iOS 26.5）用原生 Text 量到的宽度（pt，900 字重、等宽数字）。
  const measured: readonly (readonly [string, number, Readonly<Record<number, number>>])[] = [
    ["AU$0.00", -0.5, { 34: 151, 30: 133.5, 26: 115, 22: 96.5, 18: 80 }],
    ["AU$12,345.67", 0, { 34: 259.5, 30: 229.5, 26: 199, 22: 168, 18: 139.5 }],
    ["AU$888,888.88", 0, { 34: 283, 30: 250.5, 26: 217, 22: 183, 18: 152 }],
    ["$12,345.67", 0, { 34: 209.5, 30: 185.5, 26: 160.5, 22: 135.5, 18: 112.5 }],
    ["-AU$12.50", 0, { 34: 193.5, 30: 171, 26: 148, 22: 125, 18: 103.5 }],
  ];
  for (const [text, letterSpacing, widths] of measured) {
    for (const size of CHECKOUT_TOTAL_FONT_SIZES) {
      const actual = widths[size]!;
      const estimated = estimateCheckoutTotalWidth(text, size, letterSpacing, "sf-pro");
      assert.ok(estimated >= actual, `${text} ${size} 号估 ${estimated}，实测 ${actual}`);
      // 余量也不能太大，否则平白少用一档。
      assert.ok(estimated <= actual * 1.08, `${text} ${size} 号估得过宽：${estimated} / ${actual}`);
    }
  }
});

test("系统字号放大时按放大后的宽度挑档（真机 iPad 13 寸 1.235 倍、应收列 176pt）", () => {
  // 12-01 现象：不算倍率时选 34 号，实际画出约 186pt，列只有 176pt → 「AU$0....」。
  const options = { fontScale: 1.235, typeface: "sf-pro" } as const;
  const size = pickCheckoutTotalFontSize("AU$0.00", 176, options);
  assert.equal(size, 30);
  assert.ok(estimateCheckoutTotalWidth("AU$0.00", size * 1.235, -0.5, "sf-pro") <= 176);
  // 系统字号缩小时同样按实际倍率放大可用档位。
  assert.equal(pickCheckoutTotalFontSize("AU$0.00", 140, { fontScale: 0.823, typeface: "sf-pro" }), 34);
});

test("辅助功能超大字号按应收的上限倍率计算（Text 同时设 maxFontSizeMultiplier）", () => {
  for (const width of [150, 213, 300]) {
    assert.equal(
      pickCheckoutTotalFontSize("AU$1,234.50", width, { fontScale: 3.571, typeface: "sf-pro" }),
      pickCheckoutTotalFontSize("AU$1,234.50", width, {
        fontScale: CHECKOUT_TOTAL_MAX_FONT_SIZE_MULTIPLIER,
        typeface: "sf-pro",
      }),
    );
  }
});

test("应收列最小同行宽度按 22 号（含系统倍率）估算：达到它就至少能用 22 号", () => {
  for (const fontScale of [1, 1.235, CHECKOUT_TOTAL_MAX_FONT_SIZE_MULTIPLIER]) {
    for (const text of ["AU$0.00", "AU$999.99", "AU$12,345.67"]) {
      const options = { fontScale, typeface: "sf-pro" } as const;
      const minWidth = checkoutTotalMinInlineWidth(text, options);
      assert.equal(
        minWidth,
        Math.ceil(estimateCheckoutTotalWidth(text, 22 * fontScale, -0.5, "sf-pro")),
      );
      assert.ok(pickCheckoutTotalFontSize(text, minWidth, options) >= 22);
    }
  }
});

test("10.2 寸两栏换行后整行实测 204pt：AU$12,345.67 在默认 / 放大 / 上限字号下都放得下", () => {
  for (const fontScale of [1, 1.235, CHECKOUT_TOTAL_MAX_FONT_SIZE_MULTIPLIER]) {
    const size = pickCheckoutTotalFontSize("AU$12,345.67", 204, { fontScale, typeface: "sf-pro" });
    assert.ok(
      estimateCheckoutTotalWidth("AU$12,345.67", size * fontScale, -0.5, "sf-pro") <= 204,
      `倍率 ${fontScale} 选了 ${size} 号放不下`,
    );
  }
});
