import { afterEach, describe, expect, test } from "@jest/globals";
import { act, render } from "@testing-library/react-native";
import { Platform, StyleSheet, Text } from "react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";

import {
  POS_FIT_LAYOUT_HEIGHT,
  POS_FIT_LAYOUT_WIDTH,
  PosViewportFit,
  resolveInsetCompensation,
  resolvePosViewport,
  usePosViewport,
} from "./pos-viewport-fit";

const INSETS = { bottom: 20, left: 0, right: 0, top: 24 };

function Probe() {
  const viewport = usePosViewport();
  return (
    <Text testID="probe">
      {`${Math.round(viewport.width)}x${Math.round(viewport.height)}@${viewport.scale.toFixed(3)}`}
    </Text>
  );
}

function renderFit() {
  return render(
    <SafeAreaInsetsContext.Provider value={INSETS}>
      <PosViewportFit>
        <Probe />
      </PosViewportFit>
    </SafeAreaInsetsContext.Provider>,
  );
}

type Rendered = Awaited<ReturnType<typeof render>>;

/** 模拟系统把外层容器排成指定大小（转屏、拖窗口大小时原生层会回调）。 */
async function layout(rendered: Rendered, width: number, height: number) {
  await act(async () => {
    rendered.getByTestId("pos-viewport-fit").props.onLayout({
      nativeEvent: { layout: { height, width, x: 0, y: 0 } },
    });
  });
}

describe("resolvePosViewport", () => {
  test("横屏 iPad（含最小的 iPad mini 和经典 1024 宽）不缩放", () => {
    for (const [width, height] of [
      [1366, 1024],
      [1180, 820],
      [1133, 744],
      [1080, 810],
      [1024, 768],
    ] as const) {
      expect(resolvePosViewport(width, height)).toEqual({
        height,
        scale: 1,
        width,
      });
    }
  });

  test("iPad 竖屏按 1180 宽排版再等比缩小，缩完正好铺满窗口", () => {
    const viewport = resolvePosViewport(820, 1180);
    expect(viewport.width).toBe(POS_FIT_LAYOUT_WIDTH);
    expect(viewport.scale).toBeCloseTo(820 / 1180, 6);
    expect(viewport.width * viewport.scale).toBeCloseTo(820, 6);
    expect(viewport.height * viewport.scale).toBeCloseTo(1180, 6);
  });

  test("窗口够宽但太矮时按高度缩小，排版高度不小于 744", () => {
    const viewport = resolvePosViewport(1200, 500);
    expect(viewport.scale).toBeCloseTo(500 / POS_FIT_LAYOUT_HEIGHT, 6);
    expect(viewport.height).toBeCloseTo(POS_FIT_LAYOUT_HEIGHT, 6);
    expect(viewport.width).toBeGreaterThan(1200);
  });

  test("又窄又矮时取更小的倍率，宽高都不小于排版尺寸", () => {
    const viewport = resolvePosViewport(600, 400);
    expect(viewport.width).toBeGreaterThanOrEqual(POS_FIT_LAYOUT_WIDTH - 1e-6);
    expect(viewport.height).toBeGreaterThanOrEqual(POS_FIT_LAYOUT_HEIGHT - 1e-6);
  });

  test("关闭（安卓平板）或尺寸无效时原样返回", () => {
    expect(resolvePosViewport(820, 1180, false)).toEqual({
      height: 1180,
      scale: 1,
      width: 820,
    });
    expect(resolvePosViewport(0, 0).scale).toBe(1);
    expect(resolvePosViewport(Number.NaN, 800).scale).toBe(1);
  });
});

describe("resolveInsetCompensation", () => {
  test("不缩放时不补；缩放时补到缩完仍是原来的真实点数", () => {
    expect(resolveInsetCompensation(24, 1)).toBe(0);
    expect(resolveInsetCompensation(0, 0.5)).toBe(0);
    const scale = 820 / 1180;
    // 页面自己留 24，画布再补差额，合计缩小后应等于 24。
    expect((24 + resolveInsetCompensation(24, scale)) * scale).toBeCloseTo(24, 6);
  });
});

describe("PosViewportFit", () => {
  const originalOs = Platform.OS;
  afterEach(() => {
    Object.defineProperty(Platform, "OS", { configurable: true, value: originalOs });
  });

  test("iPad 竖屏：画布按 1180 宽渲染并缩小，页面读到的是缩放前的尺寸", async () => {
    Object.defineProperty(Platform, "OS", { configurable: true, value: "ios" });
    const rendered = await renderFit();
    await layout(rendered, 820, 1180);

    const scale = 820 / 1180;
    const canvas = StyleSheet.flatten(
      rendered.getByTestId("pos-viewport-canvas").props.style,
    );
    expect(canvas.width).toBe(1180);
    expect(canvas.height).toBeCloseTo(1180 / scale, 4);
    expect(canvas.transform).toEqual([{ scale }]);
    expect(canvas.left).toBeCloseTo(0, 6);
    expect(canvas.paddingTop).toBeCloseTo(24 / scale - 24, 4);
    expect(rendered.getByTestId("probe").props.children).toBe(
      `1180x${Math.round(1180 / scale)}@${scale.toFixed(3)}`,
    );
  });

  test("转回横屏：同一个画布节点恢复成容器本身的宽高、倍率 1，子页面不重建", async () => {
    Object.defineProperty(Platform, "OS", { configurable: true, value: "ios" });
    const rendered = await renderFit();
    await layout(rendered, 820, 1180);
    const probeBefore = rendered.getByTestId("probe");
    await layout(rendered, 1180, 820);

    const canvas = StyleSheet.flatten(
      rendered.getByTestId("pos-viewport-canvas").props.style,
    );
    expect(canvas.width).toBe(1180);
    expect(canvas.height).toBe(820);
    expect(canvas.transform).toEqual([{ scale: 1 }]);
    expect(canvas.paddingTop).toBe(0);
    expect(rendered.getByTestId("probe").props.children).toBe("1180x820@1.000");
    // 同一个节点实例：说明转屏没有把页面卸载重建（购物车等状态不会丢）。
    expect(rendered.getByTestId("probe")).toBe(probeBefore);
  });

  test("安卓平板：不量尺寸、不缩放，没有画布节点", async () => {
    Object.defineProperty(Platform, "OS", { configurable: true, value: "android" });
    const rendered = await renderFit();
    expect(rendered.getByTestId("pos-viewport-fit").props.onLayout).toBeUndefined();
    expect(rendered.queryByTestId("pos-viewport-canvas")).toBeNull();
    expect(rendered.getByTestId("probe").props.children).toMatch(/@1\.000$/);
  });
});

test("没有 PosViewportFit 时 usePosViewport 回退到窗口尺寸", async () => {
  const rendered = await render(<Probe />);
  expect(rendered.getByTestId("probe").props.children).toMatch(/@1\.000$/);
});
