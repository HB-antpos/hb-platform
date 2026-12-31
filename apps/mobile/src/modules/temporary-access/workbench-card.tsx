import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useMemo } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Surface, Text } from "react-native-paper";
import { resolveLocaleTag } from "@/shared/i18n/types";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { TEMPORARY_ACCESS_LABEL_KEYS, formatExpiryDate, summarizeTemporaryAccess } from "./logic";
import type { TemporaryAccessItem, TemporaryAccessStatus } from "./types";

const STATUS_ICONS: Record<TemporaryAccessStatus, keyof typeof MaterialCommunityIcons.glyphMap> = {
  active: "clock-check-outline",
  waitingClockIn: "clock-outline",
  clockedOut: "clock-remove-outline",
  storeClosed: "store-off-outline",
};

/** 工作台上的临时权限说明：哪些功能、在哪家店、什么时候能用、什么时候收回。没有授权时不显示。 */
export function TemporaryAccessCard({
  items,
  onClockIn,
}: {
  items: readonly TemporaryAccessItem[];
  /** 去个人考勤打卡；账号没有考勤入口时不传，就不显示按钮。 */
  onClockIn?: () => void;
}) {
  const { t, language } = useAppTranslation(["temporaryAccess", "workbench"]);
  const locale = resolveLocaleTag(language);
  const rows = useMemo(() => summarizeTemporaryAccess(items), [items]);
  if (rows.length === 0) return null;

  return (
    <Surface style={styles.card} elevation={0}>
      <Text variant="labelMedium" style={styles.title}>{t("card.title")}</Text>
      {rows.map((row) => {
        const canClockIn = Boolean(onClockIn) && (row.status === "waitingClockIn" || row.status === "clockedOut");
        const names = row.features
          .map((feature) => {
            const name = t(TEMPORARY_ACCESS_LABEL_KEYS[feature.featureKey]);
            return feature.expiresToday || !feature.expiresOn
              ? name
              : t("card.featureUntil", { name, date: formatExpiryDate(feature.expiresOn, locale) });
          })
          .join(t("separator"));
        return (
          <View key={row.key} style={styles.row}>
            <MaterialCommunityIcons
              name={STATUS_ICONS[row.status]}
              size={20}
              color={row.status === "active" ? HB_COLORS.success : HB_COLORS.textSecondary}
            />
            <View style={styles.copy}>
              <Text variant="bodyMedium" style={styles.names}>{names}</Text>
              <Text variant="bodySmall" style={styles.hint}>
                {`${row.storeName} · ${t(`card.status.${row.status}`)}`}
              </Text>
            </View>
            {canClockIn ? (
              <Pressable accessibilityRole="button" onPress={onClockIn} hitSlop={10} style={styles.action}>
                <Text variant="labelLarge" style={styles.actionText}>{t("card.goClockIn")}</Text>
              </Pressable>
            ) : null}
          </View>
        );
      })}
    </Surface>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: HB_SPACING.xs,
    paddingHorizontal: HB_SPACING.md,
    paddingVertical: HB_SPACING.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: HB_COLORS.outline,
    borderRadius: HB_RADIUS.surface,
    backgroundColor: HB_COLORS.surface,
  },
  title: { color: HB_COLORS.textSecondary, fontWeight: "600" },
  row: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.sm },
  copy: { flex: 1, minWidth: 0, gap: 2 },
  names: { color: HB_COLORS.textPrimary, fontWeight: "600" },
  hint: { color: HB_COLORS.textSecondary },
  action: { minHeight: 44, justifyContent: "center", paddingLeft: HB_SPACING.xs },
  actionText: { color: HB_COLORS.action, fontWeight: "700" },
});
