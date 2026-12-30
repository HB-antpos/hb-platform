import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import { Text, View, type StyleProp, type ViewStyle } from "react-native";
import {
  SafeAreaInsetsContext,
  SafeAreaView,
} from "react-native-safe-area-context";

import { PosAppRail, type PosNavModel } from "./pos-app-rail";
import type { PosActiveDestination } from "./pos-navigation";
import { usePosNavigation } from "./pos-navigation-context";
import { usePosScreenFocused, usePosShellHost } from "./pos-shell-host";
import { PosStatusStrip } from "./status-strip";
import { useStableSafeAreaProps } from "./system-taskbar";

import { PosButton, type PosIconName } from "@/ui/controls/pos-button";
import { createPosStyles, posTouch, usePosThemeVersion } from "@/ui/theme";

const EDGES_ALL = ["top", "left", "right", "bottom"] as const;
const EDGES_WITHOUT_TOP = ["left", "right", "bottom"] as const;

export type PosScreenFrameProps = Readonly<{
  children: ReactNode;
  /** 侧栏高亮哪一项；不属于任何入口的页面传 "none"。 */
  active?: PosActiveDestination;
  /**
   * 左侧栏来源：
   * - "auto"（默认）：用路由层提供的导航模型；没有 Provider 时不显示。
   * - "none"：这一页不显示左侧栏（登录、注册、付款等不允许中途跳走的页面）。
   * - 传入模型：由页面自己提供入口（收银页）。
   */
  rail?: "auto" | "none" | PosNavModel;
  /** 页面正在处理不能中断的操作时锁住侧栏跳转。 */
  navigationLocked?: boolean;
  /** 页头，通常是 <PosPageHeader />。 */
  header?: ReactNode;
  /** 贴在内容区底部的固定面板（如 App 内键盘）；内容区会相应收窄，不会被盖住。 */
  footer?: ReactNode;
  /** 顶栏；默认显示。传 false 隐藏，或传入自定义节点。 */
  topBar?: ReactNode | false;
  language?: string;
  onSwitchLanguage?: () => void;
  appVersionLabel?: string | null;
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
  testID?: string;
  accessibilityRole?: "alert";
}>;

/**
 * 页面外壳：顶栏 + 左侧栏 + 页头 + 内容区。
 * 所有页面套同一副骨架，状态、导航、返回键的位置保持一致。
 *
 * 在常驻外壳（app/(pos)/_layout.tsx 的 PosShellHost）里时：顶栏和左侧栏由外壳常驻渲染，
 * 这里只渲染页头 + 内容，并在本页获得焦点时把外壳配置登记给外壳。
 */
export function PosScreenFrame({
  accessibilityRole,
  active = "none",
  appVersionLabel,
  children,
  contentStyle,
  footer,
  header,
  language,
  navigationLocked = false,
  onSwitchLanguage,
  rail = "auto",
  style,
  testID,
  topBar,
}: PosScreenFrameProps) {
  usePosThemeVersion();
  // 没有 SafeAreaProvider 时（单独渲染、测试）取到 null，按 0 处理。
  const topInset = useContext(SafeAreaInsetsContext)?.top ?? 0;
  const showTopInsetFill = topBar !== false && topInset > 0;
  const safeArea = useStableSafeAreaProps(
    showTopInsetFill ? EDGES_WITHOUT_TOP : EDGES_ALL,
  );
  const navigation = usePosNavigation();
  const model =
    rail === "none" ? null : rail === "auto" ? (navigation?.model ?? null) : rail;
  const switchLanguage = onSwitchLanguage ?? navigation?.switchLanguage;
  const resolvedLanguage = language ?? navigation?.language;
  const versionLabel =
    appVersionLabel === undefined
      ? (navigation?.appVersionLabel ?? null)
      : appVersionLabel;

  const host = usePosShellHost();
  const focused = usePosScreenFocused();
  const ownerRef = useRef<symbol | null>(null);
  ownerRef.current ??= Symbol("pos-screen-frame");
  // 每次渲染都登记（只在获得焦点时）：侧栏模型里的回调每次渲染都是新的，必须跟着更新；
  // 登记只会让外壳的顶栏 / 侧栏出口重绘，不会让本页再渲染。
  useLayoutEffect(() => {
    if (!host || !focused) return;
    host.publish(ownerRef.current!, {
      active,
      appVersionLabel: versionLabel,
      language: resolvedLanguage,
      model,
      navigationLocked,
      onSwitchLanguage: switchLanguage,
      topBar,
    });
  });
  useEffect(() => {
    if (!host) return undefined;
    const owner = ownerRef.current!;
    return () => host.release(owner);
  }, [host]);

  if (host) {
    return (
      <View
        accessibilityRole={accessibilityRole}
        style={[styles.frame, style, styles.content, contentStyle]}
        testID={testID}
      >
        {header}
        {children}
        {footer}
      </View>
    );
  }

  // 顶栏是深色底、状态栏文字是浅色：把顶部安全区也铺成顶栏颜色，
  // 否则系统时间和电量会落在浅色页面底上看不清。
  // 这块深色用普通流式布局放在 SafeAreaView 外面（SafeAreaView 只处理左右下），
  // 不用绝对定位：原生 SafeAreaView 的内边距会让绝对定位的填充层落不到屏幕最顶端。
  return (
    <View style={styles.root}>
      {showTopInsetFill ? (
        <View
          pointerEvents="none"
          style={[styles.topInsetFill, { height: topInset }]}
          testID="pos-top-inset-fill"
        />
      ) : null}
    <SafeAreaView
      accessibilityRole={accessibilityRole}
      edges={safeArea.edges}
      style={[styles.frame, style, safeArea.reservedStyle]}
      testID={testID}
    >
      {topBar === false
        ? null
        : (topBar ?? (
            <PosStatusStrip
              appVersionLabel={versionLabel}
              showBrand
              showTerminalIdentity
              showThemeSwitch
              {...(resolvedLanguage ? { language: resolvedLanguage } : {})}
              {...(switchLanguage ? { onSwitchLanguage: switchLanguage } : {})}
            />
          ))}
      <View style={styles.body}>
        {/* 功能导航栏放在右侧：收银员右手操作，和收银页右侧的键盘、功能键在同一边。 */}
        <View style={[styles.content, contentStyle]}>
          {header}
          {children}
          {footer}
        </View>
        {model ? (
          <PosAppRail
            active={active}
            language={resolvedLanguage}
            locked={navigationLocked}
            model={model}
          />
        ) : null}
      </View>
    </SafeAreaView>
    </View>
  );
}

export type PosPageHeaderProps = Readonly<{
  title: string;
  subtitle?: string | undefined;
  /** 标题上方的小字分类（例如「门店运营」）。 */
  eyebrow?: string | undefined;
  /** 返回按钮；不传 onBack 则不显示。 */
  onBack?: (() => void) | undefined;
  backLabel?: string | undefined;
  backDisabled?: boolean;
  backIcon?: PosIconName;
  backTestID?: string;
  /** 页头右侧的页面级操作（刷新、筛选分段等）。 */
  actions?: ReactNode;
  /** 紧跟标题的状态标签等。 */
  titleAccessory?: ReactNode;
  testID?: string;
  titleTestID?: string;
}>;

/** 页头：返回键 + 标题与副标题 + 右侧页面级操作，高度固定，所有页面一致。 */
export function PosPageHeader({
  actions,
  backDisabled = false,
  backIcon = "arrow-left",
  backLabel,
  backTestID,
  eyebrow,
  onBack,
  subtitle,
  testID,
  title,
  titleAccessory,
  titleTestID,
}: PosPageHeaderProps) {
  return (
    <View style={styles.header} testID={testID}>
      {onBack && backLabel ? (
        <PosButton
          disabled={backDisabled}
          icon={backIcon}
          label={backLabel}
          onPress={onBack}
          size="medium"
          sound="navigate"
          testID={backTestID}
        />
      ) : null}
      <View style={styles.headerCopy}>
        {eyebrow ? (
          <Text numberOfLines={1} style={styles.eyebrow}>
            {eyebrow}
          </Text>
        ) : null}
        <View style={styles.titleRow}>
          <Text
            accessibilityRole="header"
            numberOfLines={1}
            style={styles.title}
            testID={titleTestID}
          >
            {title}
          </Text>
          {titleAccessory}
        </View>
        {subtitle ? (
          <Text numberOfLines={1} style={styles.subtitle}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {actions ? <View style={styles.headerActions}>{actions}</View> : null}
    </View>
  );
}

const styles = createPosStyles((colors) => ({
  body: {
    flex: 1,
    flexDirection: "row",
    minHeight: 0,
  },
  content: {
    flex: 1,
    minHeight: 0,
    minWidth: 0,
  },
  eyebrow: {
    color: colors.accent,
    fontSize: 12,
    fontWeight: "900",
    letterSpacing: 1.5,
  },
  frame: {
    backgroundColor: colors.canvas,
    flex: 1,
  },
  root: {
    backgroundColor: colors.canvas,
    flex: 1,
  },
  topInsetFill: {
    backgroundColor: colors.chrome,
  },
  header: {
    alignItems: "center",
    backgroundColor: colors.surface,
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: 14,
    minHeight: posTouch.large,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  headerActions: {
    alignItems: "center",
    flexDirection: "row",
    flexShrink: 0,
    gap: 10,
  },
  headerCopy: {
    flex: 1,
    minWidth: 0,
  },
  subtitle: {
    color: colors.mutedInk,
    fontSize: 13,
    fontWeight: "600",
    marginTop: 2,
  },
  title: {
    color: colors.ink,
    flexShrink: 1,
    fontSize: 23,
    fontWeight: "900",
  },
  titleRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 10,
  },
}));
