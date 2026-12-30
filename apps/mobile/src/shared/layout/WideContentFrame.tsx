import type { ComponentType, ReactNode } from "react";
import { Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import { HB_COLORS } from "@/shared/theme/tokens";
import { resolveContentWidth, WIDE_CONTENT_MAX_WIDTH } from "./wide-content";

/**
 * 只在「原生运行的 iPad」上限宽。
 * Platform.isPad 在 iPad 按 iPhone 兼容模式运行时为 false（旧原生包就是这种情况），
 * 所以这段逻辑随热更新发到旧包上不会有任何效果；iPhone 和安卓始终保持原样。
 */
export const IS_WIDE_CONTENT_DEVICE = Platform.OS === "ios" && Platform.isPad;

/** 当前页面内容栏的宽度：iPad 上不超过内容栏上限，其余设备等于窗口宽度。 */
export function useContentWidth(): number {
  const { width } = useWindowDimensions();
  return resolveContentWidth(width, IS_WIDE_CONTENT_DEVICE);
}

/** 内容栏的限宽样式：给需要与页面内容栏对齐的条状控件（如底部导航）复用。 */
export const wideContentColumnStyle = IS_WIDE_CONTENT_DEVICE
  ? ({ width: "100%", maxWidth: WIDE_CONTENT_MAX_WIDTH } as const)
  : null;

interface WideContentFrameProps {
  children: ReactNode;
}

/**
 * 页面外框：iPad 上把内容居中成一条内容栏，两侧留白用页面底色；
 * 其余设备只是一个撑满的容器，与原来的布局完全一致。
 */
export function WideContentFrame({ children }: WideContentFrameProps) {
  if (!IS_WIDE_CONTENT_DEVICE) {
    return <View style={styles.fill}>{children}</View>;
  }

  return (
    <View style={styles.gutter}>
      <View style={styles.column}>{children}</View>
    </View>
  );
}

/**
 * 给不在壳层里的整页（隐私政策、网络测试、改密、重置密码）套上内容栏。
 * 非 iPad 直接返回原组件，渲染树不多任何一层。
 */
export function withWideContentFrame<P extends object>(Screen: ComponentType<P>): ComponentType<P> {
  if (!IS_WIDE_CONTENT_DEVICE) {
    return Screen;
  }

  function WideContentScreen(props: P) {
    return (
      <WideContentFrame>
        <Screen {...props} />
      </WideContentFrame>
    );
  }
  WideContentScreen.displayName = `WideContent(${Screen.displayName ?? Screen.name ?? "Screen"})`;
  return WideContentScreen;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  gutter: {
    flex: 1,
    alignItems: "center",
    backgroundColor: HB_COLORS.background,
  },
  // 左右各一条细线：有些页面顶栏 / 底栏是白色或深色通栏，细线让内容栏读起来是一块完整的面板，而不是被截断。
  column: {
    flex: 1,
    width: "100%",
    maxWidth: WIDE_CONTENT_MAX_WIDTH,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderColor: HB_COLORS.outlineMuted,
  },
});
