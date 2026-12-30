// 设备管家页面共用的小组件：顶栏、下划线页签、分区卡片、键值行、提示条、动作按钮、加载 / 提示状态。
// 视觉沿用设备管理页（device-management/primitives 的 StatusTag、CARD_STYLE）与 HB 令牌，不引入新风格。
import type { ReactNode } from "react";
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { Button, Icon, IconButton, Text } from "react-native-paper";
import { TONE_COLORS } from "@/components/device-management/primitives";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import type { DeviceAgentTone } from "./presentation";

/** 顶栏：返回 + 标题（可带一行副标题）+ 刷新；right 给了就放在右侧代替刷新（如开通页的「完成」）。 */
export function DeviceAgentHeader({
  title,
  subtitle,
  onBack,
  onRefresh,
  refreshing,
  right,
}: {
  title: string;
  subtitle?: string | null;
  onBack: () => void;
  onRefresh?: () => void;
  refreshing?: boolean;
  right?: ReactNode;
}) {
  const { t } = useAppTranslation("common");
  return (
    <View style={styles.header}>
      <IconButton icon="arrow-left" size={24} accessibilityLabel={t("actions.back")} onPress={onBack} style={styles.headerIcon} />
      <View style={styles.headerText}>
        <Text style={styles.headerTitle} numberOfLines={1} accessibilityRole="header">{title}</Text>
        {subtitle ? <Text style={styles.headerSubtitle} numberOfLines={1}>{subtitle}</Text> : null}
      </View>
      {right ? (
        right
      ) : onRefresh ? (
        <IconButton
          icon="refresh"
          size={22}
          accessibilityLabel={t("actions.refresh")}
          disabled={refreshing}
          onPress={onRefresh}
          style={styles.headerIcon}
        />
      ) : (
        <View style={styles.headerSpacer} />
      )}
    </View>
  );
}

/** 等宽下划线页签（四个页签在手机宽度下正好放得下；更窄时横向滚动，不截断文字）。 */
export function UnderlineTabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <View style={styles.tabsBar}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabsContent}>
        {tabs.map((tab) => {
          const selected = tab.value === value;
          return (
            <Pressable
              key={tab.value}
              accessibilityRole="tab"
              accessibilityState={{ selected }}
              onPress={() => onChange(tab.value)}
              style={({ pressed }) => [styles.tab, selected && styles.tabSelected, pressed && styles.pressed]}
            >
              <Text style={[styles.tabText, selected && styles.tabTextSelected]} numberOfLines={1}>{tab.label}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

/** 白底分区卡片；title 可选，右侧可放标签或按钮。accent：蓝色描边，表示这一块正处在特别的状态。 */
export function SectionCard({ title, right, children, padded = true, accent }: { title?: string; right?: ReactNode; children: ReactNode; padded?: boolean; accent?: boolean }) {
  return (
    <View style={[styles.card, accent && styles.cardAccent]}>
      {title || right ? (
        <View style={styles.cardHeader}>
          {title ? <Text style={styles.cardTitle} numberOfLines={1}>{title}</Text> : <View />}
          {right}
        </View>
      ) : null}
      <View style={padded ? styles.cardBody : undefined}>{children}</View>
    </View>
  );
}

/** 左标签、右内容的键值行（标签列定宽，内容可换行）。 */
export function InfoRows({ items }: { items: { label: string; value: ReactNode; mono?: boolean; key?: string }[] }) {
  return (
    <View style={styles.infoRows}>
      {items.map((item) => (
        <View key={item.key ?? item.label} style={styles.infoRow}>
          <Text style={styles.infoLabel}>{item.label}</Text>
          {typeof item.value === "string" || typeof item.value === "number" ? (
            <Text style={[styles.infoValue, item.mono && styles.mono]} selectable>{item.value}</Text>
          ) : (
            <View style={styles.infoValueWrap}>{item.value}</View>
          )}
        </View>
      ))}
    </View>
  );
}

const BANNER_ICONS: Record<DeviceAgentTone, string> = {
  ok: "check-circle-outline",
  warn: "alert-outline",
  info: "information-outline",
  muted: "information-outline",
  danger: "alert-circle-outline",
};

/** 浅底提示条：一行粗体结论 + 若干行说明。 */
export function DeviceAgentBanner({ tone, title, lines = [] }: { tone: DeviceAgentTone; title?: string; lines?: (string | null | undefined)[] }) {
  const colors = TONE_COLORS[tone];
  const visibleLines = lines.filter((line): line is string => Boolean(line));
  return (
    <View style={[styles.banner, { backgroundColor: colors.bg }]} accessible accessibilityRole="text">
      <Icon source={BANNER_ICONS[tone]} size={18} color={colors.fg} />
      <View style={styles.bannerBody}>
        {title ? <Text style={[styles.bannerTitle, { color: tone === "muted" ? HB_COLORS.textPrimary : colors.fg }]}>{title}</Text> : null}
        {visibleLines.map((line) => (
          <Text key={line} style={styles.bannerText}>{line}</Text>
        ))}
      </View>
    </View>
  );
}

export type DeviceAgentButtonVariant = "primary" | "ring" | "outline" | "danger";

/** 页面里的动作按钮：主操作蓝底、响铃橙色描边、次要白底描边、危险红字描边。 */
export function ActionButton({
  label,
  icon,
  variant = "outline",
  disabled,
  loading,
  onPress,
  accessibilityHint,
}: {
  label: string;
  icon?: string;
  variant?: DeviceAgentButtonVariant;
  disabled?: boolean;
  loading?: boolean;
  onPress: () => void;
  accessibilityHint?: string;
}) {
  const palette = BUTTON_VARIANTS[variant];
  const inactive = Boolean(disabled || loading);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: inactive, busy: Boolean(loading) }}
      disabled={inactive}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: palette.bg, borderColor: palette.border },
        disabled && !loading && styles.buttonDisabled,
        pressed && styles.pressed,
      ]}
    >
      {loading ? (
        <ActivityIndicator size="small" color={palette.fg} />
      ) : icon ? (
        <Icon source={icon} size={18} color={palette.fg} />
      ) : null}
      <Text style={[styles.buttonText, { color: palette.fg }]} numberOfLines={1}>{label}</Text>
    </Pressable>
  );
}

const BUTTON_VARIANTS: Record<DeviceAgentButtonVariant, { bg: string; fg: string; border: string }> = {
  primary: { bg: HB_COLORS.action, fg: HB_COLORS.white, border: HB_COLORS.action },
  ring: { bg: "#FFF4E5", fg: HB_COLORS.warning, border: "#F7C77A" },
  outline: { bg: HB_COLORS.white, fg: HB_COLORS.textPrimary, border: HB_COLORS.outline },
  danger: { bg: HB_COLORS.white, fg: HB_COLORS.danger, border: "#FDA29B" },
};

/** 带图标、可点的一整行（锁机页的「生成应答码」「重置锁屏密码」）。 */
export function ActionRow({
  icon,
  label,
  right,
  onPress,
  disabled,
  first,
}: {
  icon: string;
  label: string;
  right?: ReactNode;
  onPress?: () => void;
  disabled?: boolean;
  first?: boolean;
}) {
  const content = (
    <>
      <Icon source={icon} size={22} color={disabled ? HB_COLORS.textSecondary : HB_COLORS.action} />
      <Text style={[styles.actionRowLabel, disabled && styles.actionRowLabelDisabled]} numberOfLines={1}>{label}</Text>
      {right}
      {onPress ? <Icon source="chevron-right" size={22} color={HB_COLORS.textSecondary} /> : null}
    </>
  );
  if (!onPress) {
    return <View style={[styles.actionRow, !first && styles.actionRowBorder]}>{content}</View>;
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.actionRow, !first && styles.actionRowBorder, pressed && styles.pressedRow]}
    >
      {content}
    </Pressable>
  );
}

export function DeviceAgentLoading() {
  return (
    <View style={styles.center}>
      <ActivityIndicator color={HB_COLORS.action} />
    </View>
  );
}

export function DeviceAgentMessage({ text, actionLabel, onAction }: { text: string; actionLabel?: string; onAction?: () => void }) {
  return (
    <View style={styles.center}>
      <Text style={styles.message}>{text}</Text>
      {actionLabel && onAction ? <Button mode="outlined" onPress={onAction}>{actionLabel}</Button> : null}
    </View>
  );
}

/** 卡片里的小字说明（灰色）。 */
export function HintText({ children, tone }: { children: ReactNode; tone?: DeviceAgentTone }) {
  return (
    <Text style={[styles.hint, tone && tone !== "muted" ? { color: TONE_COLORS[tone].fg } : null]}>{children}</Text>
  );
}

export const deviceAgentStyles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: HB_COLORS.background },
  scrollContent: { padding: HB_SPACING.sm, gap: HB_SPACING.sm, paddingBottom: HB_SPACING.xl },
  buttonRow: { flexDirection: "row", gap: HB_SPACING.xs },
  buttonCell: { flex: 1 },
  mono: { fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }) },
});

const styles = StyleSheet.create({
  pressed: { opacity: 0.72 },
  pressedRow: { backgroundColor: HB_COLORS.surfaceMuted },
  header: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 56,
    paddingHorizontal: HB_SPACING.xxs,
    backgroundColor: HB_COLORS.white,
    borderBottomWidth: 1,
    borderBottomColor: HB_COLORS.outlineMuted,
  },
  headerIcon: { margin: 0 },
  headerText: { flex: 1, minWidth: 0, paddingHorizontal: HB_SPACING.xxs },
  headerTitle: { fontSize: 18, lineHeight: 24, fontWeight: "700", color: HB_COLORS.textPrimary },
  headerSubtitle: { fontSize: 12, lineHeight: 16, color: HB_COLORS.textSecondary },
  headerSpacer: { width: 48 },
  tabsBar: { backgroundColor: HB_COLORS.white, borderBottomWidth: 1, borderBottomColor: HB_COLORS.outlineMuted },
  tabsContent: { flexGrow: 1 },
  tab: {
    flexGrow: 1,
    minWidth: 76,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: HB_SPACING.sm,
    borderBottomWidth: 2.5,
    borderBottomColor: "transparent",
  },
  tabSelected: { borderBottomColor: HB_COLORS.action },
  tabText: { fontSize: 14, lineHeight: 20, color: HB_COLORS.textSecondary },
  tabTextSelected: { color: HB_COLORS.action, fontWeight: "700" },
  card: {
    backgroundColor: HB_COLORS.white,
    borderWidth: 1,
    borderColor: HB_COLORS.outlineMuted,
    borderRadius: HB_RADIUS.surface,
    overflow: "hidden",
  },
  cardAccent: { borderColor: HB_COLORS.brand },
  cardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: HB_SPACING.xs,
    paddingHorizontal: HB_SPACING.md,
    paddingTop: HB_SPACING.sm,
  },
  cardTitle: { flexShrink: 1, fontSize: 15, lineHeight: 22, fontWeight: "700", color: HB_COLORS.textPrimary },
  cardBody: { padding: HB_SPACING.md, paddingTop: HB_SPACING.sm, gap: HB_SPACING.sm },
  infoRows: { gap: 7 },
  infoRow: { flexDirection: "row", alignItems: "flex-start", gap: HB_SPACING.sm },
  infoLabel: { width: 84, fontSize: 13, lineHeight: 19, color: HB_COLORS.textSecondary },
  infoValue: { flex: 1, fontSize: 13, lineHeight: 19, color: HB_COLORS.textPrimary },
  infoValueWrap: { flex: 1, gap: 4, alignItems: "flex-start" },
  mono: { fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }), fontSize: 12 },
  banner: { flexDirection: "row", alignItems: "flex-start", gap: HB_SPACING.xs, borderRadius: 10, paddingVertical: 9, paddingHorizontal: 11 },
  bannerBody: { flex: 1, gap: 2 },
  bannerTitle: { fontSize: 13, lineHeight: 19, fontWeight: "700" },
  bannerText: { fontSize: 13, lineHeight: 19, color: HB_COLORS.textPrimary },
  button: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: HB_SPACING.xs,
    borderRadius: HB_RADIUS.control,
    borderWidth: 1,
  },
  buttonDisabled: { opacity: 0.45 },
  buttonText: { fontSize: 15, lineHeight: 20, fontWeight: "600", flexShrink: 1 },
  actionRow: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.sm, minHeight: 52, paddingHorizontal: HB_SPACING.md },
  actionRowBorder: { borderTopWidth: 1, borderTopColor: HB_COLORS.outlineMuted },
  actionRowLabel: { flex: 1, fontSize: 15, lineHeight: 20, fontWeight: "500", color: HB_COLORS.textPrimary },
  actionRowLabelDisabled: { color: HB_COLORS.textSecondary },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: HB_SPACING.sm, padding: HB_SPACING.lg },
  message: { fontSize: 14, lineHeight: 21, color: HB_COLORS.textPrimary, textAlign: "center" },
  hint: { fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary },
});
