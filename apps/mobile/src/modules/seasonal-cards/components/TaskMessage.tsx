import { StyleSheet, View } from "react-native";
import { Icon, Text } from "react-native-paper";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";

/** 后台发任务时写的留言；弹窗里限制行数，任务页完整显示。 */
export function TaskMessage({ text, maxLines }: { text: string; maxLines?: number }) {
  return (
    <View style={styles.box}>
      <View style={styles.icon}>
        <Icon source="message-text-outline" size={18} color={HB_COLORS.textSecondary} />
      </View>
      <Text style={styles.text} numberOfLines={maxLines}>
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    flexDirection: "row",
    gap: HB_SPACING.xs,
    borderRadius: HB_RADIUS.control,
    paddingHorizontal: HB_SPACING.sm,
    paddingVertical: 10,
    backgroundColor: HB_COLORS.surfaceMuted,
  },
  icon: { paddingTop: 1 },
  text: { flex: 1, fontSize: 14, lineHeight: 20, color: HB_COLORS.textSecondary },
});
