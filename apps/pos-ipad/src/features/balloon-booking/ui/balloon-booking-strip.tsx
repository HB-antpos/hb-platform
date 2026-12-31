import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useContext } from "react";
import { StyleSheet, Text, View } from "react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";

import type { PosIconName } from "@/ui/controls/pos-button";
import { PosPressable } from "@/ui/controls/pos-pressable";
import { POS_TOP_BAR_HEIGHT } from "@/ui/shell/status-strip";
import { createPosStyles, posColors, usePosThemeVersion } from "@/ui/theme";

/**
 * 盖在顶栏那一行的提示条，位置和收银屏消息的一样；整条是一个按钮。
 * 外层铺满全屏但不拦触摸，不挡页面上的按钮。
 */
export function BalloonBookingStrip({
  body,
  button,
  icon,
  lead,
  meta,
  onPress,
  testID,
  urgent = false,
  who,
}: Readonly<{
  body: string;
  button: string;
  icon: PosIconName;
  lead: string;
  meta?: string | null;
  onPress(): void;
  testID: string;
  /** 已经过了取货时间：最左边换成红色。 */
  urgent?: boolean;
  who?: string;
}>) {
  usePosThemeVersion();
  // 没有 SafeAreaProvider 时（单独渲染、测试）取到 null，按 0 处理。
  const topInset = useContext(SafeAreaInsetsContext)?.top ?? 0;
  return (
    <View pointerEvents="box-none" style={styles.layer}>
      <PosPressable
        accessibilityLabel={[lead, who, body].filter(Boolean).join(", ")}
        accessibilityRole="button"
        focusable={false}
        onPress={onPress}
        sound="navigate"
        style={[styles.strip, { top: topInset }]}
        testID={testID}
      >
        <View style={[styles.lead, urgent && styles.leadUrgent]}>
          <MaterialCommunityIcons
            accessible={false}
            color={posColors.onAccent}
            name={icon}
            size={22}
          />
          <Text numberOfLines={1} style={styles.leadText}>
            {lead}
          </Text>
        </View>
        {who ? (
          <Text numberOfLines={1} style={styles.who}>
            {who}
          </Text>
        ) : null}
        <Text numberOfLines={1} style={styles.body}>
          {body}
        </Text>
        {meta ? (
          <Text numberOfLines={1} style={styles.meta}>
            {meta}
          </Text>
        ) : null}
        <View style={styles.open}>
          <Text style={styles.openText}>{button}</Text>
        </View>
      </PosPressable>
    </View>
  );
}

const styles = createPosStyles((colors) => ({
  layer: { ...StyleSheet.absoluteFillObject },
  strip: {
    alignItems: "center",
    backgroundColor: colors.yellowSoft,
    borderBottomColor: colors.yellow,
    borderBottomWidth: 2,
    elevation: 6,
    flexDirection: "row",
    gap: 14,
    height: POS_TOP_BAR_HEIGHT,
    left: 0,
    paddingRight: 8,
    position: "absolute",
    right: 0,
    shadowColor: colors.shadow,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 8,
  },
  lead: {
    alignItems: "center",
    alignSelf: "stretch",
    backgroundColor: colors.accent,
    flexDirection: "row",
    flexShrink: 0,
    gap: 8,
    paddingHorizontal: 16,
  },
  leadUrgent: { backgroundColor: colors.red },
  leadText: { color: colors.onAccent, fontSize: 16, fontWeight: "800" },
  who: {
    color: colors.yellowInk,
    flexShrink: 0,
    fontSize: 16,
    fontVariant: ["tabular-nums"],
    fontWeight: "800",
    maxWidth: 280,
  },
  body: {
    color: colors.yellowInk,
    flex: 1,
    fontSize: 16,
    fontWeight: "500",
    minWidth: 0,
  },
  meta: {
    color: colors.yellowInk,
    flexShrink: 0,
    fontSize: 14,
    fontWeight: "700",
  },
  open: {
    alignItems: "center",
    backgroundColor: colors.inverseSurface,
    borderRadius: 8,
    flexShrink: 0,
    height: 40,
    justifyContent: "center",
    paddingHorizontal: 18,
  },
  openText: { color: colors.onInverse, fontSize: 15, fontWeight: "700" },
}));
