// 人员管理顶上的「头像待审核 N · 缺头像 N」，点进审核页。没有审核权限、没开放、都没有时不显示。
import { Pressable, StyleSheet } from "react-native";
import { useRouter, type Href } from "expo-router";
import { Icon, Text } from "react-native-paper";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { useAvatarReviewSummary } from "./hooks";
import { AVATAR_ROUTES } from "./routes";
import type { AvatarReviewSummary } from "./types";

export function useAvatarReviewCounts(): AvatarReviewSummary | null {
  const { data } = useAvatarReviewSummary();
  return data?.enabled && data.pendingCount + data.missingCount > 0 ? data : null;
}

export function AvatarReviewStrip({ counts }: { counts: AvatarReviewSummary }) {
  const { t } = useAppTranslation("employeeAvatar");
  const router = useRouter();
  const waiting = counts.pendingCount > 0;
  const color = waiting ? HB_COLORS.warning : HB_COLORS.textSecondary;
  return (
    <Pressable accessibilityRole="button" style={[styles.strip, waiting && styles.waiting]} onPress={() => router.push(AVATAR_ROUTES.reviews as Href)}>
      <Icon source="account-box-outline" size={20} color={color} />
      <Text style={[styles.text, { color }]}>
        {[waiting && t("strip.pending", { count: counts.pendingCount }), counts.missingCount > 0 && t("strip.missing", { count: counts.missingCount })]
          .filter(Boolean)
          .join(" · ")}
      </Text>
      <Icon source="chevron-right" size={20} color={color} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  strip: { alignItems: "center", backgroundColor: HB_COLORS.surfaceMuted, borderRadius: 10, flexDirection: "row", gap: HB_SPACING.xs, marginTop: HB_SPACING.xs, minHeight: 44, paddingHorizontal: 12 },
  waiting: { backgroundColor: "#FFFAEB" },
  text: { flex: 1, fontSize: 14, fontWeight: "700" },
});
