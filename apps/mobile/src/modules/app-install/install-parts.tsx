import type { ComponentProps, ReactNode } from "react";
import { Platform, Pressable, StyleSheet, View } from "react-native";
import { Text } from "react-native-paper";
import QRCode from "react-native-qrcode-svg";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { Panel, ui } from "@/modules/app-downloads/ui";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import type { AppInstallTarget } from "./logic";

type IconName = ComponentProps<typeof MaterialCommunityIcons>["name"];

// 选中色沿用版本发布中心「终端」切换的选中样式；提醒色沿用 Pill 的 warning 底色。
const BRAND_SOFT = "#EEF4FF";
const BRAND_BORDER = "#B2CCFF";
const WARNING_SOFT = "#FFFAEB";
const WARNING_BORDER = "#FEDF89";
const MONO_FONT = Platform.select({ ios: "Menlo", default: "monospace" });

export interface TargetOption {
  value: AppInstallTarget;
  icon: IconName;
  name: string;
  device: string;
}

/** 「装到哪种设备」三选一。窄屏或系统大字号时名称单行缩小，不换行撑高。 */
export function DeviceTargetPicker({
  options,
  value,
  onChange,
  label,
}: {
  options: TargetOption[];
  value: AppInstallTarget;
  onChange: (value: AppInstallTarget) => void;
  label: string;
}) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.picker}>
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityState={{ selected, checked: selected }}
            accessibilityLabel={`${option.name} ${option.device}`}
            onPress={() => onChange(option.value)}
            style={({ pressed }) => [
              styles.tile,
              selected && styles.tileSelected,
              pressed && !selected && styles.tilePressed,
            ]}
          >
            <MaterialCommunityIcons
              name={option.icon}
              size={26}
              color={selected ? HB_COLORS.action : HB_COLORS.textSecondary}
            />
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.7}
              style={[styles.tileName, selected && styles.tileNameSelected]}
            >
              {option.name}
            </Text>
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.7}
              style={styles.tileDevice}
            >
              {option.device}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function PanelHead({
  icon,
  source,
  badge,
}: {
  icon: IconName;
  source: string;
  badge?: string;
}) {
  return (
    <View style={styles.headRow}>
      <MaterialCommunityIcons name={icon} size={22} color={HB_COLORS.action} />
      <Text style={styles.source}>{source}</Text>
      {badge ? (
        <View style={styles.badge}>
          <Text style={styles.badgeLabel}>{badge}</Text>
        </View>
      ) : null}
    </View>
  );
}

/** 扫码安装卡片：员工 App 与安卓平板 POS 共用；按钮、步骤由调用方放进 children。 */
export function QrInstallPanel({
  icon,
  source,
  badge,
  url,
  qrSize,
  version,
  build,
  meta,
  hint,
  children,
}: {
  icon: IconName;
  source: string;
  badge?: string;
  url: string;
  qrSize: number;
  version: string;
  build: string | null;
  meta: string[];
  hint: string;
  children: ReactNode;
}) {
  return (
    <Panel>
      <View style={[ui.cardBody, styles.cardBody]}>
        <PanelHead icon={icon} source={source} badge={badge} />
        <View style={styles.qrBox} accessibilityLabel={url}>
          <QRCode value={url} size={qrSize} backgroundColor="#FFFFFF" color="#101828" />
        </View>
        <View style={styles.versionBlock}>
          <Text style={styles.version}>{version}</Text>
          {build ? <Text style={ui.muted}>{build}</Text> : null}
          {meta.map((line) => (
            <Text key={line} style={ui.caption}>
              {line}
            </Text>
          ))}
        </View>
        <Text style={styles.hint}>{hint}</Text>
        {children}
      </View>
    </Panel>
  );
}

/** 「装好之后」编号步骤。 */
export function InstallSteps({ title, items }: { title: string; items: string[] }) {
  return (
    <View style={styles.steps}>
      <Text style={styles.stepsTitle}>{title}</Text>
      {items.map((item, index) => (
        <View key={item} style={styles.step}>
          <View style={styles.stepNumber}>
            <Text style={styles.stepNumberLabel}>{index + 1}</Text>
          </View>
          <Text style={styles.stepText}>{item}</Text>
        </View>
      ))}
    </View>
  );
}

/**
 * WPF 收银端卡片：电脑一般不能扫码，主角是能在电脑浏览器手输的短地址；
 * 没有短地址（连本机调试后端）时只保留下方的复制 / 发送按钮。
 */
export function WpfInstallPanel({
  source,
  badge,
  shortLabel,
  typeInBrowser,
  autoDownload,
  copyLabel,
  onCopy,
  version,
  versionNote,
  rows,
  warning,
  children,
}: {
  source: string;
  badge: string;
  shortLabel: string | null;
  typeInBrowser: string;
  autoDownload: string;
  copyLabel: string;
  onCopy: () => void;
  version: string;
  versionNote: string;
  rows: { label: string; value: string }[];
  warning: string;
  children: ReactNode;
}) {
  return (
    <Panel>
      <View style={[ui.cardBody, styles.cardBody]}>
        <PanelHead icon="microsoft-windows" source={source} badge={badge} />
        {shortLabel ? (
          <View style={styles.addressBlock}>
            <View style={styles.addressLabelRow}>
              <MaterialCommunityIcons name="web" size={16} color={HB_COLORS.textSecondary} />
              <Text style={ui.caption}>{typeInBrowser}</Text>
            </View>
            <View style={styles.addressBox}>
              <Text selectable numberOfLines={1} adjustsFontSizeToFit style={styles.addressText}>
                {shortLabel}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={copyLabel}
                hitSlop={6}
                onPress={onCopy}
                style={({ pressed }) => [styles.addressCopy, pressed && styles.tilePressed]}
              >
                <MaterialCommunityIcons name="content-copy" size={20} color={HB_COLORS.action} />
              </Pressable>
            </View>
            <Text style={ui.caption}>{autoDownload}</Text>
          </View>
        ) : null}
        <View style={styles.versionBlock}>
          <Text style={styles.version}>{version}</Text>
          <Text style={ui.muted}>{versionNote}</Text>
        </View>
        <View style={styles.rows}>
          {rows.map((row) => (
            <View key={row.label} style={styles.row}>
              <Text style={ui.muted}>{row.label}</Text>
              <Text style={styles.rowValue}>{row.value}</Text>
            </View>
          ))}
        </View>
        <View style={styles.warning}>
          <MaterialCommunityIcons name="alert-outline" size={18} color={HB_COLORS.warning} />
          <Text style={styles.warningText}>{warning}</Text>
        </View>
        {children}
      </View>
    </Panel>
  );
}

const styles = StyleSheet.create({
  picker: { flexDirection: "row", gap: HB_SPACING.xs },
  tile: {
    flex: 1,
    minHeight: 84,
    paddingVertical: HB_SPACING.xs,
    paddingHorizontal: HB_SPACING.xxs,
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
    borderWidth: 1,
    borderColor: HB_COLORS.outlineMuted,
    borderRadius: 10,
    backgroundColor: HB_COLORS.white,
  },
  tileSelected: { backgroundColor: BRAND_SOFT, borderColor: BRAND_BORDER },
  tilePressed: { opacity: 0.7 },
  tileName: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "600",
    color: HB_COLORS.textPrimary,
    textAlign: "center",
  },
  tileNameSelected: { color: HB_COLORS.action },
  tileDevice: {
    fontSize: 12,
    lineHeight: 16,
    color: HB_COLORS.textSecondary,
    textAlign: "center",
  },
  cardBody: { gap: HB_SPACING.md },
  headRow: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs },
  source: {
    flex: 1,
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
    color: HB_COLORS.textPrimary,
  },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: HB_COLORS.surfaceMuted,
  },
  badgeLabel: {
    fontSize: 12,
    lineHeight: 18,
    fontWeight: "600",
    color: HB_COLORS.textSecondary,
  },
  qrBox: {
    alignSelf: "center",
    padding: 14,
    borderWidth: 1,
    borderColor: HB_COLORS.outlineMuted,
    borderRadius: HB_RADIUS.surface,
    backgroundColor: HB_COLORS.white,
  },
  versionBlock: { alignItems: "center", gap: 2 },
  version: { fontSize: 20, lineHeight: 28, fontWeight: "700", color: HB_COLORS.textPrimary },
  hint: {
    padding: HB_SPACING.sm,
    borderRadius: HB_RADIUS.control,
    backgroundColor: HB_COLORS.surfaceMuted,
    fontSize: 13,
    lineHeight: 20,
    color: HB_COLORS.textSecondary,
  },
  steps: { gap: 10 },
  stepsTitle: { fontSize: 13, lineHeight: 20, fontWeight: "600", color: HB_COLORS.textPrimary },
  step: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  stepNumber: {
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: BRAND_SOFT,
  },
  stepNumberLabel: { fontSize: 12, lineHeight: 16, fontWeight: "700", color: HB_COLORS.action },
  stepText: { flex: 1, fontSize: 13, lineHeight: 20, color: HB_COLORS.textSecondary },
  addressBlock: {
    gap: 6,
    padding: 14,
    paddingBottom: 12,
    borderRadius: 10,
    backgroundColor: HB_COLORS.surfaceMuted,
  },
  addressLabelRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  addressBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xs,
    paddingVertical: 8,
    paddingLeft: 14,
    paddingRight: 4,
    borderWidth: 1,
    borderColor: HB_COLORS.outlineMuted,
    borderRadius: HB_RADIUS.control,
    backgroundColor: HB_COLORS.white,
  },
  addressText: {
    flex: 1,
    fontFamily: MONO_FONT,
    fontSize: 20,
    lineHeight: 28,
    fontWeight: "600",
    color: HB_COLORS.textPrimary,
  },
  addressCopy: {
    width: 40,
    height: 40,
    borderRadius: HB_RADIUS.control,
    alignItems: "center",
    justifyContent: "center",
  },
  rows: { gap: 6 },
  row: { flexDirection: "row", justifyContent: "space-between", gap: HB_SPACING.sm },
  rowValue: { flexShrink: 1, fontSize: 13, lineHeight: 20, color: HB_COLORS.textPrimary, textAlign: "right" },
  warning: {
    flexDirection: "row",
    gap: HB_SPACING.xs,
    padding: HB_SPACING.sm,
    borderWidth: 1,
    borderColor: WARNING_BORDER,
    borderRadius: HB_RADIUS.control,
    backgroundColor: WARNING_SOFT,
  },
  warningText: { flex: 1, fontSize: 13, lineHeight: 20, color: HB_COLORS.warning },
});
