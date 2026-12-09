// 设备管家列表最上面的「策略」入口：第几版、几台已套用、谁在什么时候保存的。策略没读到也能点进去（里面可以重试）。
import { Pressable, StyleSheet, View } from "react-native";
import { useRouter, type Href } from "expo-router";
import { Icon, Text } from "react-native-paper";
import { StatusTag } from "@/components/device-management/primitives";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { getPolicyProgress } from "./policy-impact";
import type { DeviceAgentPolicy } from "./policy-types";
import { formatDeviceAgentDateTime } from "./presentation";
import { DEVICE_AGENT_ROUTES } from "./routes";
import type { DeviceAgentDevice } from "./types";

export function DeviceAgentPolicyEntry({
  policy,
  failed,
  devices,
  grouped = false,
}: {
  policy: DeviceAgentPolicy | null;
  failed: boolean;
  devices: readonly DeviceAgentDevice[];
  /** 和「开通新平板」放在同一张卡片里时为 true：边框、圆角由外面的卡片给，这一行只管内容。 */
  grouped?: boolean;
}) {
  const router = useRouter();
  const { t } = useAppTranslation("deviceAgentPolicy");
  const detail = () => {
    if (!policy) return t(failed ? "entry.failed" : "entry.loading");
    if (policy.policyVersion === 0) return t("entry.neverSaved");
    const progress = getPolicyProgress(policy.policyVersion, devices);
    return [
      progress.total > 0 ? t("entry.progress", { total: progress.total, applied: progress.applied }) : null,
      `${policy.updatedBy || t("unknownUser")} ${formatDeviceAgentDateTime(policy.updatedAtUtc)}`,
    ].filter(Boolean).join(" · ");
  };
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.push(DEVICE_AGENT_ROUTES.policy as Href)}
      style={({ pressed }) => [styles.card, grouped && styles.grouped, pressed && styles.pressed]}
    >
      <View style={styles.iconBox}>
        <Icon source="file-cog-outline" size={22} color={HB_COLORS.action} />
      </View>
      <View style={styles.text}>
        <View style={styles.titleRow}>
          <Text style={styles.title}>{t("title")}</Text>
          {policy && policy.policyVersion > 0 ? <StatusTag tone="info" label={t("version", { version: policy.policyVersion })} /> : null}
        </View>
        <Text style={styles.detail} numberOfLines={1}>{detail()}</Text>
      </View>
      <Icon source="chevron-right" size={22} color={HB_COLORS.textSecondary} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.72 },
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.sm,
    paddingVertical: HB_SPACING.sm,
    paddingHorizontal: 14,
    backgroundColor: HB_COLORS.white,
    borderWidth: 1,
    borderColor: HB_COLORS.outlineMuted,
    borderRadius: HB_RADIUS.surface,
  },
  grouped: { borderWidth: 0, borderRadius: 0 },
  iconBox: { width: 40, height: 40, alignItems: "center", justifyContent: "center", borderRadius: HB_RADIUS.control, backgroundColor: "#EAF2FF" },
  text: { flex: 1, minWidth: 0, gap: 2 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs },
  title: { fontSize: 16, lineHeight: 22, fontWeight: "700", color: HB_COLORS.textPrimary },
  detail: { fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary },
});
