import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useContext } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, Text, View } from "react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";

import { formatScreenMessageClock, toSingleLine } from "./screen-message-format";
import type { ScreenMessageView } from "./screen-message-state";

import { PosPressable } from "@/ui/controls/pos-pressable";
import { POS_TOP_BAR_HEIGHT } from "@/ui/shell/status-strip";
import { createPosStyles, posColors, usePosThemeVersion } from "@/ui/theme";

export type ScreenMessageStripProps = Readonly<{
  view: ScreenMessageView;
  /** 距发送过去了几分钟（已按服务器时间校正）。 */
  ageMinutes: number;
  /** 点消息条任意位置：展开成大卡片。 */
  onExpand(): void;
  /** 比对提醒但没人登录：提示条留着、点不开，登录后才显示照片。 */
  signInRequired?: boolean;
}>;

/**
 * 收起后的消息条：盖在顶栏那一行（高 52，全宽），每一页都在同一位置，不挡页面上的按钮。
 * 外层铺满全屏但不拦触摸（box-none），只有这一条能点；整条是一个按钮，点哪里都是展开。
 * 位置让开系统状态栏的安全区，和各页面顶栏对齐。
 */
export function ScreenMessageStrip({
  ageMinutes,
  onExpand,
  signInRequired = false,
  view,
}: ScreenMessageStripProps) {
  usePosThemeVersion();
  const { t } = useTranslation();
  // 没有 SafeAreaProvider 时（单独渲染、测试）取到 null，按 0 处理。
  const topInset = useContext(SafeAreaInsetsContext)?.top ?? 0;
  const { message } = view;
  // 比对提醒的提示条不写原因、不写照片张数：旁边可能站着顾客。
  const isFaceHit = message.faceHit !== undefined;
  const title = t(
    isFaceHit ? "screenMessage.faceHit.stripTitle" : "screenMessage.title",
  );
  const body = isFaceHit
    ? t("screenMessage.faceHit.stripBody")
    : toSingleLine(message.body);
  const sentAt = formatScreenMessageClock(message.createdAtMs);
  const unconfirmed =
    ageMinutes < 1
      ? t("screenMessage.strip.unconfirmedJustNow")
      : t("screenMessage.strip.unconfirmed", { minutes: ageMinutes });
  const meta =
    !isFaceHit && message.images.length > 0
      ? `${t("screenMessage.strip.images", { count: message.images.length })} · ${unconfirmed}`
      : unconfirmed;

  return (
    <View
      pointerEvents="box-none"
      style={styles.layer}
      testID="screen-message-strip-layer"
    >
      <PosPressable
        accessibilityHint={t("screenMessage.strip.hint")}
        accessibilityLabel={`${title}: ${body}`}
        accessibilityRole="button"
        disabled={signInRequired}
        focusable={false}
        onPress={onExpand}
        sound="navigate"
        style={[styles.strip, { top: topInset }]}
        testID="screen-message-strip"
      >
        <View style={[styles.lead, message.isUrgent && styles.leadUrgent]}>
          <MaterialCommunityIcons
            accessible={false}
            color={posColors.onAccent}
            name={
              isFaceHit
                ? "bell-outline"
                : message.isUrgent
                  ? "alarm-light-outline"
                  : "bullhorn-outline"
            }
            size={22}
          />
          <Text numberOfLines={1} style={styles.leadText}>
            {title}
          </Text>
        </View>
        <Text numberOfLines={1} style={styles.who} testID="screen-message-strip-who">
          {isFaceHit ? sentAt : `${message.senderName} ${sentAt}`}
        </Text>
        <Text numberOfLines={1} style={styles.body} testID="screen-message-strip-body">
          {body}
        </Text>
        <Text numberOfLines={1} style={styles.meta} testID="screen-message-strip-meta">
          {meta}
        </Text>
        <View style={styles.open}>
          <Text style={styles.openText}>
            {t(
              signInRequired
                ? "screenMessage.faceHit.signIn"
                : "screenMessage.strip.view",
            )}
          </Text>
          <MaterialCommunityIcons
            accessible={false}
            color={posColors.onInverse}
            name="chevron-right"
            size={20}
          />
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
  // 紧急消息：最左边这一块换成危险色。
  leadUrgent: { backgroundColor: colors.red },
  leadText: { color: colors.onAccent, fontSize: 16, fontWeight: "800" },
  who: {
    color: colors.yellowInk,
    flexShrink: 0,
    fontSize: 16,
    fontVariant: ["tabular-nums"],
    fontWeight: "700",
    maxWidth: 220,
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
    fontVariant: ["tabular-nums"],
    fontWeight: "600",
  },
  open: {
    alignItems: "center",
    backgroundColor: colors.inverseSurface,
    borderRadius: 8,
    flexDirection: "row",
    flexShrink: 0,
    gap: 4,
    height: 40,
    paddingHorizontal: 16,
  },
  openText: { color: colors.onInverse, fontSize: 15, fontWeight: "700" },
}));
