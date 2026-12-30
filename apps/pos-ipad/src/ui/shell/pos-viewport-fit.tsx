import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type PropsWithChildren,
} from "react";
import {
  Platform,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { createPosStyles, usePosThemeVersion } from "@/ui/theme";

/**
 * 收银界面只按横屏设计。iPadOS 不再让支持多任务的 App 只锁横屏（而不声明全屏才能用外接客显），
 * 所以 iPad 竖着拿、或 iPadOS 26 起把 App 拖成小窗口时，窗口会比任何一台横屏 iPad 都窄 / 都矮。
 * 这时不按真实尺寸硬挤，而是按门店实际在用的横屏尺寸排版，再整体等比缩小铺进窗口。
 *
 * - 触发线取「比最小的横屏 iPad 还小」：宽 < 1024（经典 iPad 横屏宽）或高 < 680（iPad mini 横屏高 744）。
 *   正常横屏的 iPad 一律不缩放，现有门店设备不受影响。
 * - 排版尺寸取 iPad Air 横屏（1180 × 820 里的宽，和 iPad mini 横屏的高 744）：这是门店长期在用、各页都验证过的尺寸。
 */
export const POS_FIT_TRIGGER_WIDTH = 1024;
export const POS_FIT_TRIGGER_HEIGHT = 680;
export const POS_FIT_LAYOUT_WIDTH = 1180;
export const POS_FIT_LAYOUT_HEIGHT = 744;

export type PosViewport = Readonly<{
  /** 页面排版用的宽高（缩放前）。不缩放时就是窗口本身的宽高。 */
  width: number;
  height: number;
  /** 画面缩放倍率：1 表示没缩放，小于 1 表示窗口太小、整体缩小了。 */
  scale: number;
}>;

/** 纯计算，方便单测：给定窗口宽高，算出排版宽高和缩放倍率。 */
export function resolvePosViewport(
  windowWidth: number,
  windowHeight: number,
  enabled = true,
): PosViewport {
  const unscaled = { width: windowWidth, height: windowHeight, scale: 1 };
  if (
    !enabled ||
    !Number.isFinite(windowWidth) ||
    !Number.isFinite(windowHeight) ||
    windowWidth <= 0 ||
    windowHeight <= 0
  ) {
    return unscaled;
  }
  // 宽、高各算一个倍率，取更小的那个：缩完以后宽和高都不小于排版尺寸。
  const scale = Math.min(
    windowWidth < POS_FIT_TRIGGER_WIDTH ? windowWidth / POS_FIT_LAYOUT_WIDTH : 1,
    windowHeight < POS_FIT_TRIGGER_HEIGHT ? windowHeight / POS_FIT_LAYOUT_HEIGHT : 1,
  );
  if (scale >= 1) return unscaled;
  return {
    width: windowWidth / scale,
    height: windowHeight / scale,
    scale,
  };
}

/**
 * 安全区补偿：画布里的页面（含原生 SafeAreaView）留出的安全区是按真实点数算的，
 * 跟着画布一起缩小后就不够了。这里算出还差多少（缩放前的尺寸），由画布自己补上。
 */
export function resolveInsetCompensation(inset: number, scale: number): number {
  if (!(scale > 0) || scale >= 1 || !(inset > 0)) return 0;
  return inset / scale - inset;
}

const PosViewportContext = createContext<PosViewport | null>(null);

/**
 * 页面里按宽度分档排版时用它代替 useWindowDimensions：窄窗口下拿到的是缩放前的排版宽高，
 * 分档结果才和实际排版一致。弹窗（Modal）不在缩放画布里，弹窗内部仍用 useWindowDimensions。
 */
export function usePosViewport(): PosViewport {
  const window = useWindowDimensions();
  const fitted = useContext(PosViewportContext);
  return fitted ?? { width: window.width, height: window.height, scale: 1 };
}

/**
 * 包在所有页面和顶层浮层外面：窗口太小时把整套界面按横屏排版尺寸渲染，再等比缩小铺进窗口。
 *
 * 中文注释：
 * 1. 无论缩不缩放都渲染同一棵树，只换样式：转屏时路由栈不会被卸载重建，购物车等页面状态不丢。
 * 2. 缩放后页面自己留的安全区会变小，差额由画布补：顶部补深色（和顶栏同色，状态栏文字是浅色），
 *    左右下补页面底色。
 * 3. 系统弹窗（Modal）是独立窗口，不在画布里，仍按真实窗口尺寸显示。
 */
export function PosViewportFit({ children }: PropsWithChildren) {
  usePosThemeVersion();
  // 安卓平板在系统层就锁了横屏，各机型也按真实尺寸调过版，保持原样：不量尺寸、不缩放。
  const enabled = Platform.OS === "ios";
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  // 以外层容器实际量到的尺寸为准（转屏、拖窗口大小时系统会重新排版并回调）；
  // 第一帧还没量到时先用窗口尺寸顶上。
  const [measured, setMeasured] = useState<Readonly<{
    width: number;
    height: number;
  }> | null>(null);
  const onHostLayout = useCallback((event: LayoutChangeEvent) => {
    const { height, width } = event.nativeEvent.layout;
    setMeasured((current) =>
      current && current.width === width && current.height === height
        ? current
        : { height, width },
    );
  }, []);
  const hostWidth = measured?.width ?? window.width;
  const hostHeight = measured?.height ?? window.height;
  const viewport = useMemo(
    () => resolvePosViewport(hostWidth, hostHeight, enabled),
    [enabled, hostHeight, hostWidth],
  );

  if (!enabled) {
    return (
      <PosViewportContext.Provider value={viewport}>
        <View style={styles.fill} testID="pos-viewport-fit">
          {children}
        </View>
      </PosViewportContext.Provider>
    );
  }

  const { scale } = viewport;
  return (
    <PosViewportContext.Provider value={viewport}>
      <View onLayout={onHostLayout} style={styles.host} testID="pos-viewport-fit">
        {/*
          缩不缩放都给同一组样式（宽、高、位移、缩放），只是数值不同：
          不缩放时宽高就是容器本身、倍率为 1。这样从竖屏转回横屏时不会留下上一次的宽高。
        */}
        <View
          style={[
            styles.canvas,
            {
              height: viewport.height,
              // 缩完比容器窄时（只因为太矮才缩放）居中，两侧露出外层底色。
              left: (hostWidth - viewport.width * scale) / 2,
              paddingTop: resolveInsetCompensation(insets.top, scale),
              transform: [{ scale }],
              transformOrigin: "top left",
              width: viewport.width,
            },
          ]}
          testID="pos-viewport-canvas"
        >
          <View
            style={[
              styles.page,
              {
                paddingBottom: resolveInsetCompensation(insets.bottom, scale),
                paddingLeft: resolveInsetCompensation(insets.left, scale),
                paddingRight: resolveInsetCompensation(insets.right, scale),
              },
            ]}
          >
            {children}
          </View>
        </View>
      </View>
    </PosViewportContext.Provider>
  );
}

const styles = createPosStyles((colors) => ({
  host: { backgroundColor: colors.chrome, flex: 1, overflow: "hidden" },
  fill: { flex: 1 },
  // 顶部补的那一条跟顶栏同色。
  canvas: { backgroundColor: colors.chrome },
  page: { backgroundColor: colors.canvas, flex: 1 },
}));
