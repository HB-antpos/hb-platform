// 「我的」页顶上的提醒：还没有合格头像的人才看得到。
import { Pressable, StyleSheet, View } from "react-native";
import { useRouter, type Href } from "expo-router";
import { Button, Text } from "react-native-paper";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { useAvatarDates, useAvatarReminder } from "./hooks";
import { AVATAR_ROUTES } from "./routes";
import { Notice } from "./ui";

export function AvatarReminderCard() {
  const { t } = useAppTranslation("employeeAvatar");
  const router = useRouter();
  const dates = useAvatarDates();
  const { reminder, snooze } = useAvatarReminder();
  if (!reminder) return null;
  const overdue = reminder.kind === "overdue";
  const body =
    reminder.kind === "rejected"
      ? t("reminder.rejected")
      : reminder.dueAt
        ? t(`reminder.${reminder.kind}`, { date: dates.day(reminder.dueAt) })
        : t("reminder.noDeadline");
  // 被退回的先去个人信息看原因，其余直接去拍。
  const target = reminder.kind === "rejected" ? AVATAR_ROUTES.profile : AVATAR_ROUTES.capture;
  return (
    <Notice
      tone={overdue || reminder.kind === "rejected" ? "red" : "amber"}
      icon={overdue ? "alert-circle-outline" : "camera-account"}
      title={t(`reminder.${reminder.kind}Title`)}
      body={body}
    >
      <View style={styles.actions}>
        <Button compact mode="contained" onPress={() => router.push(target as Href)}>
          {t(reminder.kind === "rejected" ? "reminder.seeReason" : "reminder.shootNow")}
        </Button>
        {overdue ? null : (
          <Pressable accessibilityRole="button" onPress={snooze} hitSlop={12}>
            <Text style={styles.later}>{t("reminder.later")}</Text>
          </Pressable>
        )}
      </View>
    </Notice>
  );
}

const styles = StyleSheet.create({
  actions: { alignItems: "center", flexDirection: "row", gap: HB_SPACING.md, marginTop: HB_SPACING.xs },
  later: { color: HB_COLORS.textSecondary, fontSize: 14, fontWeight: "600" },
});
