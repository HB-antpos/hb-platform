// 打卡卡片：系统发的，居中显示，不挂在某个人的气泡上。这里是一次打卡一张的旧样式，给以前的消息用；
// 带着当天全部打卡的新消息用 punch-day-card.tsx。
import { StyleSheet, Text, View } from "react-native";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import type { PunchCardText, PunchTone } from "./punch";
import { PersonAvatar } from "./ui";

/** 新旧两种卡片共用。迟到和没来的用实色，一屏卡片里一眼看得到；正常的用浅底。 */
export const PUNCH_COLORS: Record<PunchTone, { backgroundColor: string; color: string }> = {
  onTime: { backgroundColor: "#D7F5E3", color: HB_COLORS.success },
  late: { backgroundColor: "#C75000", color: HB_COLORS.white },
  veryLate: { backgroundColor: "#C4161C", color: HB_COLORS.white },
  missing: { backgroundColor: "#FFD21F", color: "#3D2B00" },
  meal: { backgroundColor: "#DCE9FF", color: HB_COLORS.action },
  neutral: { backgroundColor: "#EEF0F3", color: "#344054" },
};

/** joined：紧挨着上一张卡片，间距小一点，看起来是一组。 */
export function PunchCardView({ card, joined }: { card: PunchCardText; joined: boolean }) {
  const { backgroundColor, color } = PUNCH_COLORS[card.tone];
  return (
    <View style={[punchCardFrame.row, joined && punchCardFrame.rowJoined]}>
      <View style={punchCardFrame.card} accessible accessibilityLabel={[card.name, card.action, card.value, card.detail].filter(Boolean).join(", ")}>
        <PersonAvatar muted userGuid={card.userGuid} name={card.name} />
        <View style={styles.texts}>
          <View style={styles.nameLine}>
            <Text style={styles.name} numberOfLines={1} maxFontSizeMultiplier={1.3}>{card.name}</Text>
            {card.action ? <Text style={styles.action} maxFontSizeMultiplier={1.3}>{card.action}</Text> : null}
          </View>
          {/* 放不下就换行：时间不能截断。 */}
          {card.detail ? <Text style={styles.detail} maxFontSizeMultiplier={1.3}>{card.detail}</Text> : null}
        </View>
        <View style={[styles.value, { backgroundColor }]}>
          <Text style={[card.isTime ? styles.time : styles.label, { color }]} maxFontSizeMultiplier={1.2}>{card.value}</Text>
        </View>
      </View>
    </View>
  );
}

/** 卡片的外框，新旧两种一样宽。 */
export const punchCardFrame = StyleSheet.create({
  row: { alignItems: "center", paddingHorizontal: HB_SPACING.sm, paddingTop: 12 },
  rowJoined: { paddingTop: 6 },
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    width: "100%",
    maxWidth: 322,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: HB_COLORS.outlineMuted,
    borderRadius: HB_RADIUS.surface,
    backgroundColor: HB_COLORS.white,
  },
});

const styles = StyleSheet.create({
  texts: { flex: 1, minWidth: 0, gap: 1 },
  nameLine: { flexDirection: "row", alignItems: "baseline", gap: 6 },
  name: { flexShrink: 1, fontSize: 15.5, lineHeight: 20, fontWeight: "700", color: HB_COLORS.textPrimary },
  action: { fontSize: 13, lineHeight: 20, fontWeight: "500", color: HB_COLORS.textSecondary },
  detail: { fontSize: 12.5, lineHeight: 17, color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  value: { minHeight: 34, justifyContent: "center", paddingHorizontal: 10, borderRadius: 9 },
  time: { fontSize: 20, lineHeight: 26, fontWeight: "700", letterSpacing: -0.3, fontVariant: ["tabular-nums"] },
  label: { fontSize: 14, lineHeight: 20, fontWeight: "700" },
});
