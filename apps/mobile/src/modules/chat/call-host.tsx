// 通话的外层，挂在最外面的布局里：不管在哪一页、登没登录（锁屏接听时 App 刚启动），通话页都盖得住。
// 全屏时盖住整个 App，缩小后是一个能拖的小窗。
import { useEffect, useState, type ReactNode } from "react";
import { Keyboard, Modal, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import { FullWindowOverlay } from "react-native-screens";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS } from "@/shared/theme/tokens";
import { CALL_COLORS, CallVideo, Draggable, MAX_FONT_SCALE } from "./call-parts";
import { dismissCall, expandCall, hangUpCall, minimizeCall } from "./call-runtime";
import { CallScreen, describeCall } from "./call-screen";
import { useCallStore, type LiveCall } from "./call-store";
import { PersonAvatar } from "./ui";
import { useSecondClock } from "./use-call";

const MINI_SIZE = { width: 116, height: 164 };
const TOAST_MS = 3_000;

export function CallHost() {
  const live = useCallStore((state) => state.live);
  const mini = useCallStore((state) => state.mini);
  const curtain = useCallStore((state) => state.curtain);
  const [adding, setAdding] = useState(false);
  const full = curtain || (live !== null && !mini);

  useEffect(() => {
    if (full) Keyboard.dismiss();
    else setAdding(false);
  }, [full]);

  if (full) {
    const back = () => {
      if (adding) setAdding(false);
      else if (live?.stage === "over") dismissCall();
      else if (live) minimizeCall();
    };
    return (
      <FullLayer onBack={back}>
        <StatusBar style="light" />
        {live ? <CallScreen live={live} adding={adding} onAdding={setAdding} /> : <View style={styles.curtain} />}
        <CallToast />
      </FullLayer>
    );
  }
  return (
    <FloatingLayer>
      {live ? <MiniCall live={live} /> : null}
      <CallToast />
    </FloatingLayer>
  );
}

/**
 * 盖住一切的那一层。苹果用系统窗口最上面的一层；安卓用 Modal，后开的在最上面，
 * 这样接起来时正开着的弹层不会露在通话页外面（锁着屏时那就是泄露）。
 */
function FullLayer({ onBack, children }: { onBack: () => void; children: ReactNode }) {
  if (Platform.OS === "ios") {
    return (
      <FullWindowOverlay key="full">
        <View style={styles.fill} accessibilityViewIsModal>{children}</View>
      </FullWindowOverlay>
    );
  }
  return (
    <Modal visible animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={onBack}>
      {children}
    </Modal>
  );
}

/** 小窗和提示：除了它们自己，其余地方照常点得到底下的页面。 */
function FloatingLayer({ children }: { children: ReactNode }) {
  const layer = <View style={StyleSheet.absoluteFill} pointerEvents="box-none">{children}</View>;
  return Platform.OS === "ios" ? <FullWindowOverlay key="floating">{layer}</FullWindowOverlay> : layer;
}

/** 一句话的提示，几秒后自己消失。 */
function CallToast() {
  const { t } = useAppTranslation("chat");
  const insets = useSafeAreaInsets();
  const toast = useCallStore((state) => state.toast);
  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => {
      if (useCallStore.getState().toast === toast) useCallStore.setState({ toast: null });
    }, TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);
  return toast ? (
    <View style={[styles.toastLine, { bottom: insets.bottom + 128 }]} pointerEvents="none">
      <Text style={styles.toast} accessibilityRole="alert">{t(toast.key, toast.params)}</Text>
    </View>
  ) : null;
}

/** 小窗：有画面放画面，没有放头像。点一下回到通话页。 */
function MiniCall({ live }: { live: LiveCall }) {
  const { t } = useAppTranslation("chat");
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const now = useSecondClock(true);
  const { seats, status } = describeCall(t, live, now);
  // 几个人一起时放正在说话的那个，没人说话放第一个有画面的。
  const shown = seats.find((seat) => seat.tile?.speaking && seat.tile.video) ?? seats.find((seat) => seat.tile?.video) ?? seats[0];
  const right = width - MINI_SIZE.width - 12;
  // 让开输入栏和底部导航。
  const bottom = height - insets.bottom - 84 - MINI_SIZE.height;
  return (
    <Draggable range={{ left: 12, right, top: insets.top + 56, bottom }} start={{ x: right, y: bottom }} style={styles.mini}>
      <Pressable
        style={styles.miniBody}
        accessibilityRole="button"
        accessibilityLabel={`${t("call.actions.expand")}, ${shown?.displayName ?? ""}, ${status}`}
        onPress={expandCall}
      >
        {shown?.tile?.video ? (
          <CallVideo tile={shown.tile} front />
        ) : shown ? (
          <PersonAvatar userGuid={shown.userGuid} name={shown.displayName} size={56} />
        ) : null}
      </Pressable>
      <Text style={styles.miniTime} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_SCALE} pointerEvents="none">{status}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("call.actions.hangUp")}
        hitSlop={4}
        onPress={hangUpCall}
        style={({ pressed }) => [styles.miniHangUp, pressed && styles.pressed]}
      >
        <MaterialCommunityIcons name="phone-hangup" size={20} color={HB_COLORS.white} />
      </Pressable>
    </Draggable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  curtain: { flex: 1, backgroundColor: CALL_COLORS.background },
  toastLine: { position: "absolute", left: 24, right: 24, alignItems: "center" },
  toast: {
    overflow: "hidden",
    maxWidth: 420,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 10,
    fontSize: 14,
    lineHeight: 20,
    color: HB_COLORS.white,
    textAlign: "center",
    backgroundColor: "rgba(16,24,40,0.92)",
  },
  mini: { ...MINI_SIZE, borderRadius: 14, borderWidth: 2, borderColor: HB_COLORS.white, backgroundColor: CALL_COLORS.background },
  miniBody: { flex: 1, alignItems: "center", justifyContent: "center", paddingBottom: 12 },
  miniTime: {
    position: "absolute",
    left: 6,
    top: 6,
    maxWidth: MINI_SIZE.width - 16,
    overflow: "hidden",
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 7,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "600",
    color: HB_COLORS.white,
    backgroundColor: CALL_COLORS.label,
    fontVariant: ["tabular-nums"],
  },
  miniHangUp: {
    position: "absolute",
    right: 6,
    bottom: 6,
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: CALL_COLORS.hangUp,
  },
  pressed: { opacity: 0.7 },
});
