// 通话页和小窗共用的零件：一个人的画面、圆按钮、能拖走的小画面。通话页一律深底，颜色照设计稿（docs/design/mobile-chat-call-20261216）。
import { useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { Animated, PanResponder, Platform, Pressable, StyleSheet, Text, View, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { HB_COLORS } from "@/shared/theme/tokens";
import { getVideoView, type CallTile } from "./call-media";

export type IconName = ComponentProps<typeof MaterialCommunityIcons>["name"];

export const CALL_COLORS = {
  background: "#1D2939",
  tile: "#344054",
  accept: "#12A15A",
  hangUp: "#D92D20",
  speaking: "#53B1FD",
  secondary: "#D0D5DD",
  muted: "#FDA29B",
  warning: "#FEC84B",
  label: "rgba(16,24,40,0.66)",
  tip: "rgba(16,24,40,0.78)",
  button: "rgba(255,255,255,0.18)",
} as const;

/** 通话页的按钮和格子都是按尺寸排好的，系统字再大也只放大到这里，不然会挤出屏幕。 */
export const MAX_FONT_SCALE = 1.2;

/** 底下那排按钮离屏幕底边多远。安卓有三个虚拟按键时，安全区刚好到导航条的边，要再多留一点，不然会按错。 */
export function useBottomGap(): number {
  const { bottom } = useSafeAreaInsets();
  return Platform.OS === "android" ? bottom + 12 : Math.max(bottom, 14);
}

/** 一个人的画面，铺满外面那一格。front：小画面叠在大画面上面时要传，不然安卓上会被盖住。 */
export function CallVideo({ tile, mirror = false, front = false }: { tile: CallTile; mirror?: boolean; front?: boolean }) {
  const VideoView = getVideoView();
  return tile.video ? (
    <VideoView
      // 换了一路画面要重新挂，LiveKit 按挂上时的那一路报大小。
      key={tile.video.publication.trackSid}
      trackRef={tile.video}
      style={StyleSheet.absoluteFill as ViewStyle}
      objectFit="cover"
      mirror={mirror}
      zOrder={front ? 1 : 0}
    />
  ) : null;
}

/** 底下那排圆按钮。active 是白底深字：静音了、摄像头关着、免提开着。 */
export function CallButton({ icon, label, tone = "normal", active = false, disabled = false, onPress }: {
  icon: IconName;
  label: string;
  tone?: "normal" | "hangUp" | "accept";
  active?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, selected: active }}
      disabled={disabled}
      hitSlop={4}
      onPress={onPress}
      style={({ pressed }) => [styles.button, pressed && styles.pressed, disabled && styles.disabled]}
    >
      <View
        style={[
          styles.circle,
          active && styles.circleActive,
          tone === "hangUp" && styles.circleHangUp,
          tone === "accept" && styles.circleAccept,
        ]}
      >
        <MaterialCommunityIcons name={icon} size={25} color={active ? HB_COLORS.textPrimary : HB_COLORS.white} />
      </View>
      <Text style={styles.buttonText} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_SCALE}>{label}</Text>
    </Pressable>
  );
}

/** 「···」轮流亮，表示还在响。 */
export function RingingDots() {
  const [step, setStep] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setStep((current) => (current + 1) % 3), 400);
    return () => clearInterval(timer);
  }, []);
  return (
    <View style={styles.dots} accessible={false} importantForAccessibility="no-hide-descendants">
      {[0, 1, 2].map((index) => (
        <View key={index} style={[styles.dot, index === step && styles.dotOn]} />
      ))}
    </View>
  );
}

/** 手指挪动超过这么多才算拖，不然是点。 */
const DRAG_SLOP = 6;

/**
 * 能拖走的小画面：停在范围里靠左或靠右的一边。range 是左上角能到的地方。
 * 里面照常放按钮：没挪动时点得到。
 */
export function Draggable({ range, start, style, children }: {
  range: { left: number; right: number; top: number; bottom: number };
  start: { x: number; y: number };
  style: ViewStyle;
  children: ReactNode;
}) {
  const place = useRef({ ...start });
  const [offset] = useState(() => new Animated.ValueXY(start));
  const latest = useRef(range);
  latest.current = range;

  const settle = useMemo(
    () => (x: number, y: number) => {
      const { left, right, top, bottom } = latest.current;
      place.current = { x: x < (left + right) / 2 ? left : right, y: Math.min(Math.max(y, top), Math.max(top, bottom)) };
      Animated.spring(offset, { toValue: place.current, useNativeDriver: false, bounciness: 0 }).start();
    },
    [offset],
  );

  // 横竖屏、分屏变了大小，别留在屏幕外面。
  const { left, right, top, bottom } = range;
  useEffect(() => settle(place.current.x, place.current.y), [bottom, left, right, settle, top]);

  const responder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_event, move) => Math.abs(move.dx) + Math.abs(move.dy) > DRAG_SLOP,
        onMoveShouldSetPanResponderCapture: (_event, move) => Math.abs(move.dx) + Math.abs(move.dy) > DRAG_SLOP,
        onPanResponderMove: (_event, move) => offset.setValue({ x: place.current.x + move.dx, y: place.current.y + move.dy }),
        onPanResponderRelease: (_event, move) => settle(place.current.x + move.dx, place.current.y + move.dy),
        onPanResponderTerminate: () => settle(place.current.x, place.current.y),
      }),
    [offset, settle],
  );

  return (
    <Animated.View style={[styles.floating, style, { transform: offset.getTranslateTransform() }]} {...responder.panHandlers}>
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  button: { width: 68, alignItems: "center", gap: 6 },
  circle: { width: 54, height: 54, borderRadius: 27, alignItems: "center", justifyContent: "center", backgroundColor: CALL_COLORS.button },
  circleActive: { backgroundColor: HB_COLORS.white },
  circleHangUp: { backgroundColor: CALL_COLORS.hangUp },
  circleAccept: { backgroundColor: CALL_COLORS.accept },
  buttonText: { fontSize: 12, lineHeight: 16, color: HB_COLORS.white },
  pressed: { opacity: 0.7 },
  disabled: { opacity: 0.4 },
  dots: { flexDirection: "row", gap: 4 },
  dot: { width: 5, height: 5, borderRadius: 3, backgroundColor: CALL_COLORS.secondary, opacity: 0.35 },
  dotOn: { opacity: 1 },
  floating: { position: "absolute", left: 0, top: 0, overflow: "hidden" },
});
