import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  Easing,
  Text,
} from "react-native";

import { PosPressable } from "@/ui/controls/pos-pressable";
import {
  createPosStyles,
  posColors,
  posRadius,
  posTouch,
  usePosThemeVersion,
} from "@/ui/theme";

/** 必须按住这么久才算确认。 */
export const SCREEN_MESSAGE_HOLD_MS = 2_000;

export type HoldToConfirmButtonProps = Readonly<{
  /** 平时的文字：「按住 2 秒，确认已看到」。 */
  label: string;
  /** 按住过程中的文字：「继续按住…」。 */
  holdingLabel: string;
  /** 已按满、请求在路上时的文字。 */
  busyLabel: string;
  /** 请求在路上：禁用并显示转圈。 */
  busy?: boolean;
  /** 按满 2 秒时调用一次。 */
  onConfirmed(): void;
  testID?: string;
}>;

/**
 * 「按住 2 秒确认」按钮。
 *
 * 只认「按下并一直按到满 2 秒」：按下开始计时并显示进度，提前松手（或手指滑出按钮）回到初始状态。
 * 没有接 onPress，所以单击、实体键盘回车、扫码枪末尾的回车都触发不了；
 * 也不参与键盘焦点（focusable={false}），扫码枪按键落不到它上面。
 * 计时用定时器说了算，进度条只是画面；系统开了「减少动态效果」时不画进度动画，计时照旧。
 */
export function HoldToConfirmButton({
  busy = false,
  busyLabel,
  holdingLabel,
  label,
  onConfirmed,
  testID = "screen-message-hold",
}: HoldToConfirmButtonProps) {
  usePosThemeVersion();
  const reduceMotion = useReduceMotion();
  const progress = useRef(new Animated.Value(0)).current;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [holding, setHolding] = useState(false);
  const onConfirmedRef = useRef(onConfirmed);
  onConfirmedRef.current = onConfirmed;

  const reset = useCallback(() => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    progress.stopAnimation();
    progress.setValue(0);
    setHolding(false);
  }, [progress]);

  const begin = useCallback(() => {
    if (busy || timer.current !== null) return;
    setHolding(true);
    progress.setValue(0);
    if (!reduceMotion) {
      Animated.timing(progress, {
        duration: SCREEN_MESSAGE_HOLD_MS,
        easing: Easing.linear,
        toValue: 1,
        // 动的是宽度，原生驱动不支持布局属性。
        useNativeDriver: false,
      }).start();
    }
    timer.current = setTimeout(() => {
      // 走满了：先复位画面，再通知外面发确认。之后的松手不再有任何效果。
      timer.current = null;
      progress.stopAnimation();
      progress.setValue(0);
      setHolding(false);
      onConfirmedRef.current();
    }, SCREEN_MESSAGE_HOLD_MS);
  }, [busy, progress, reduceMotion]);

  // 卸载（卡片被撤掉、变成消息条）时丢掉还没走完的计时，不能在看不见的地方发出确认。
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
    },
    [],
  );

  const text = busy ? busyLabel : holding ? holdingLabel : label;

  return (
    <PosPressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={busy ? { busy: true, disabled: true } : {}}
      disabled={busy}
      focusable={false}
      onPressIn={begin}
      onPressOut={reset}
      sound={false}
      style={[styles.button, busy && styles.busy]}
      testID={testID}
    >
      <Animated.View
        pointerEvents="none"
        style={[
          styles.progress,
          {
            width: progress.interpolate({
              inputRange: [0, 1],
              outputRange: ["0%", "100%"],
            }),
          },
        ]}
        testID={`${testID}-progress`}
      />
      {busy ? (
        <ActivityIndicator color={posColors.onAccent} />
      ) : (
        <MaterialCommunityIcons
          accessible={false}
          color={posColors.onAccent}
          name="gesture-tap-hold"
          size={32}
        />
      )}
      <Text
        adjustsFontSizeToFit
        minimumFontScale={0.7}
        numberOfLines={2}
        style={styles.label}
        testID={`${testID}-label`}
      >
        {text}
      </Text>
    </PosPressable>
  );
}

/** 系统是否开了「减少动态效果」。读不到按没开处理。 */
function useReduceMotion(): boolean {
  const [reduceMotion, setReduceMotion] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (!cancelled) setReduceMotion(enabled === true);
      })
      .catch(() => undefined);
    const subscription = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      (enabled) => setReduceMotion(enabled === true),
    );
    return () => {
      cancelled = true;
      subscription?.remove?.();
    };
  }, []);
  return reduceMotion;
}

const styles = createPosStyles((colors) => ({
  button: {
    alignItems: "center",
    backgroundColor: colors.accent,
    // 底边加厚成「台阶」，和别处每屏唯一的主按钮同一个做法。
    borderBottomColor: colors.accentPressed,
    borderBottomWidth: 4,
    borderRadius: posRadius.large,
    flex: 1,
    flexDirection: "row",
    gap: 12,
    justifyContent: "center",
    minHeight: posTouch.primary,
    overflow: "hidden",
    paddingHorizontal: 18,
  },
  busy: { opacity: 0.72 },
  // 按住时从左往右铺开的深色进度。
  progress: {
    backgroundColor: colors.accentPressed,
    bottom: 0,
    left: 0,
    position: "absolute",
    top: 0,
  },
  label: {
    color: colors.onAccent,
    flexShrink: 1,
    fontSize: 25,
    fontWeight: "800",
    textAlign: "center",
  },
}));
