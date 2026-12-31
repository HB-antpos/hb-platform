// 整班没打卡、过了下班时间才扫码：不收卡，说明为什么、现在是什么状态、员工该怎么做。
import { StyleSheet, View } from "react-native";
import { Button, Icon, Text } from "react-native-paper";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { ApprovalDetailFrame, DetailCard, TypeTag } from "../approvals/approval-ui";
import { LeaveNotice } from "../leave/leave-ui";

export interface ShiftEndedInfo {
  /** 已结束的那个班；读不到时不显示这一行。 */
  schedule?: string;
  scannedAt: string;
}

export function ShiftEndedNotice({ info, onClose }: { info: ShiftEndedInfo; onClose: () => void }) {
  const { t } = useAppTranslation(["attendance", "common"]);
  const row = (label: string, value: string) => (
    <View style={styles.row}>
      <Text variant="bodyMedium" style={styles.muted}>{label}</Text>
      <Text variant="bodyMedium" style={styles.value}>{value}</Text>
    </View>
  );
  return (
    <ApprovalDetailFrame
      visible
      title={t("scanner.title")}
      onClose={onClose}
      footer={<Button mode="outlined" style={styles.button} onPress={onClose}>{t("shiftEnded.ok")}</Button>}
    >
      <View style={styles.hero}>
        <View style={styles.icon}><Icon source="clock-alert-outline" size={36} color={HB_COLORS.danger} /></View>
        <Text variant="titleLarge" style={styles.title} accessibilityRole="header">{t("messages.shiftEndedNoPunch")}</Text>
        <Text variant="bodyMedium" style={styles.description}>{t("shiftEnded.description")}</Text>
      </View>
      <DetailCard>
        {info.schedule ? row(t("shiftEnded.schedule"), info.schedule) : null}
        {row(t("shiftEnded.scannedAt"), info.scannedAt)}
        <View style={styles.row}>
          <Text variant="bodyMedium" style={styles.muted}>{t("shiftEnded.status")}</Text>
          <TypeTag label={t("shiftEnded.waiting")} tone="warning" />
        </View>
      </DetailCard>
      <LeaveNotice tone="info" text={t("shiftEnded.tellManager")} />
    </ApprovalDetailFrame>
  );
}

const styles = StyleSheet.create({
  button: { flex: 1 },
  description: { color: HB_COLORS.textSecondary, textAlign: "center" },
  hero: { alignItems: "center", gap: HB_SPACING.sm, paddingVertical: HB_SPACING.lg },
  icon: { alignItems: "center", backgroundColor: "#FEF3F2", borderRadius: 36, height: 72, justifyContent: "center", width: 72 },
  muted: { color: HB_COLORS.textSecondary },
  row: { alignItems: "center", flexDirection: "row", gap: HB_SPACING.sm, justifyContent: "space-between" },
  title: { color: HB_COLORS.textPrimary, fontWeight: "700", textAlign: "center" },
  value: { color: HB_COLORS.textPrimary, fontVariant: ["tabular-nums"], fontWeight: "600" },
});
