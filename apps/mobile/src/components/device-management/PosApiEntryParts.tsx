// 「收银入口」「线路用量」两个视图共用的小部件：线路配色、说明条、汇总格、首选切换、备用顺序、分布条。
import { Fragment, type ReactNode } from "react";
import { Pressable, StyleSheet, View, type StyleProp, type TextStyle, type ViewStyle } from "react-native";
import { Icon, Text } from "react-native-paper";
import type { Translate } from "@/components/device-management/primitives";
import {
  POS_API_ENTRY_MODES,
  getEntrySegments,
  type EntrySegment,
  type PosApiEntryStoreItem,
} from "@/modules/device-management/pos-api-entry-logic";
import type { PosApiEntryMode } from "@/modules/device-management/runtime-presentation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";

/**
 * 线路配色，取值与 Web 设备管理页一致（EdgeOne 蓝 / AWS 紫 / 直连绿，回退琥珀，未知 / 不支持灰），
 * 两端对着同一张图说的是同一种颜色。solid 用于色点与图表，soft + text 用于浅底标签。
 */
export const ROUTE_COLORS = {
  edge: { solid: "#2F6FDE", soft: "#E8F0FD", text: "#1F5BC4" },
  aws: { solid: "#6B4FD8", soft: "#F0ECFD", text: "#5A3FC4" },
  direct: { solid: "#13A37F", soft: "#E3F6EF", text: "#0B6E55" },
  fallback: { solid: "#FAAD14", soft: "#FFF3D6", text: "#AD6800" },
  neutral: { solid: "#CFD4DB", soft: "#F1F3F6", text: "#5B6472" },
} as const;

export type RouteColorKey = keyof typeof ROUTE_COLORS;

/** 线路全称（EdgeOne / AWS 悉尼 / 直连）；键写成字面量，文案测试才能扫描到。 */
export function getEntryModeLabel(mode: PosApiEntryMode, t: Translate): string {
  if (mode === "aws") return t("deviceManagement:route.modes.aws");
  if (mode === "direct") return t("deviceManagement:route.modes.direct");
  return t("deviceManagement:route.modes.edge");
}

/** 备用顺序小标签里的简称（AWS 悉尼简写为 AWS）。 */
export function getEntryModeShortLabel(mode: PosApiEntryMode, t: Translate): string {
  if (mode === "aws") return t("deviceManagement:apiEntry.modesShort.aws");
  if (mode === "direct") return t("deviceManagement:apiEntry.modesShort.direct");
  return t("deviceManagement:apiEntry.modesShort.edge");
}

export function RouteDot({ color }: { color: RouteColorKey }) {
  return <View style={[styles.dot, { backgroundColor: ROUTE_COLORS[color].solid }]} />;
}

/** 把文案里的 <b>…</b> 渲染成加粗（与 Web 用同一种标记，文案可以直接对照）。 */
export function RichText({ text, style }: { text: string; style?: StyleProp<TextStyle> }) {
  return (
    <Text style={style}>
      {text.split(/<b>(.*?)<\/b>/g).map((part, index) =>
        index % 2 === 1 ? <Text key={index} style={styles.bold}>{part}</Text> : <Fragment key={index}>{part}</Fragment>,
      )}
    </Text>
  );
}

/** 视图顶部的说明条。 */
export function EntryNote({ text }: { text: string }) {
  return (
    <View style={styles.note} accessibilityRole="text">
      <Icon source="information" size={18} color={HB_COLORS.action} />
      <RichText text={text} style={styles.noteText} />
    </View>
  );
}

/** 汇总格：标签（可带色点）+ 大数字 + 单位 / 占比小字 + 一行提示。 */
export function StatTile({
  label,
  dot,
  value,
  unit,
  hint,
  style,
}: {
  label: string;
  dot?: RouteColorKey;
  value: string;
  unit?: string;
  hint?: string;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.statTile, style]}>
      <View style={styles.statLabelRow}>
        {dot ? <RouteDot color={dot} /> : null}
        <Text style={styles.statLabel} numberOfLines={2}>{label}</Text>
      </View>
      <Text style={styles.statValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
        {value}
        {unit ? <Text style={styles.statUnit}>{` ${unit}`}</Text> : null}
      </Text>
      {hint ? <Text style={styles.statHint}>{hint}</Text> : null}
    </View>
  );
}

/** 备用顺序：「备用 AWS → 直连」。 */
export function FallbackOrderLine({ order, t }: { order: readonly PosApiEntryMode[]; t: Translate }) {
  return (
    <View style={styles.orderRow}>
      <Text style={styles.orderPrefix}>{t("deviceManagement:apiEntry.fallbackOrderPrefix")}</Text>
      {order.map((mode, index) => (
        <Fragment key={mode}>
          {index > 0 ? <Text style={styles.orderArrow} accessibilityElementsHidden importantForAccessibility="no">→</Text> : null}
          <View style={[styles.orderTag, { backgroundColor: ROUTE_COLORS[mode].soft }]}>
            <Text style={[styles.orderTagText, { color: ROUTE_COLORS[mode].text }]}>{getEntryModeShortLabel(mode, t)}</Text>
          </View>
        </Fragment>
      ))}
    </View>
  );
}

/**
 * 首选线路三段切换。点击不直接保存，由调用方打开确认弹层（与批量修改走同一流程）。
 * 没有 onSelect（只读账号）时渲染成纯展示，不带任何可点击的控件。
 */
export function RouteSwitch({
  value,
  onSelect,
  disabled,
  accessibilityLabel,
  t,
}: {
  value: PosApiEntryMode;
  onSelect?: (mode: PosApiEntryMode) => void;
  disabled?: boolean;
  accessibilityLabel: string;
  t: Translate;
}) {
  return (
    <View accessibilityRole={onSelect ? "radiogroup" : undefined} accessibilityLabel={accessibilityLabel} style={styles.switchTrack}>
      {POS_API_ENTRY_MODES.map((mode) => {
        const selected = mode === value;
        const label = (
          <Text
            numberOfLines={1}
            style={[styles.switchLabel, selected && { color: ROUTE_COLORS[mode].text, fontWeight: "700" }]}
          >
            {getEntryModeLabel(mode, t)}
          </Text>
        );
        const optionStyle = [styles.switchOption, selected && { backgroundColor: ROUTE_COLORS[mode].soft, borderColor: ROUTE_COLORS[mode].solid }];
        if (!onSelect) {
          return <View key={mode} style={optionStyle}>{label}</View>;
        }
        return (
          <Pressable
            key={mode}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected, disabled }}
            disabled={disabled}
            onPress={() => onSelect(mode)}
            style={({ pressed }) => [optionStyle, pressed && styles.pressed]}
          >
            {label}
          </Pressable>
        );
      })}
    </View>
  );
}

function segmentColor(segment: EntrySegment): RouteColorKey {
  if (segment.kind === "preferred" && segment.entry) return segment.entry;
  return segment.kind === "fallback" ? "fallback" : "neutral";
}

function describeSegment(segment: EntrySegment, t: Translate): string {
  const count = segment.count;
  if (segment.kind === "preferred" && segment.entry) {
    return t("deviceManagement:apiEntry.legend.preferred", { route: getEntryModeLabel(segment.entry, t), count });
  }
  if (segment.kind === "fallback" && segment.entry) {
    return t("deviceManagement:apiEntry.legend.fallback", { route: getEntryModeLabel(segment.entry, t), count });
  }
  return segment.kind === "unsupported"
    ? t("deviceManagement:apiEntry.legend.unsupported", { count })
    : t("deviceManagement:apiEntry.legend.unknown", { count });
}

/** 设备实际线路分布条 + 图例；没有任何设备记录时显示「—」。 */
export function EntryDistribution({ store, t }: { store: PosApiEntryStoreItem; t: Translate }) {
  const segments = getEntrySegments(store);
  if (segments.length === 0) return <Text style={styles.faint}>—</Text>;
  const descriptions = segments.map((segment) => describeSegment(segment, t));
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={t("deviceManagement:apiEntry.distributionAria", {
        store: store.storeName || store.storeCode,
        summary: descriptions.join(t("deviceManagement:apiEntry.listSeparator")),
      })}
      style={styles.distribution}
    >
      <View style={styles.bar}>
        {segments.map((segment) => (
          // flex 按台数分配宽度，等价于 Web 的百分比宽度
          <View key={`${segment.kind}-${segment.entry ?? ""}`} style={{ flex: segment.count, backgroundColor: ROUTE_COLORS[segmentColor(segment)].solid }} />
        ))}
      </View>
      <View style={styles.legend}>
        {segments.map((segment, index) => (
          <View key={`${segment.kind}-${segment.entry ?? ""}`} style={styles.legendItem}>
            <RouteDot color={segmentColor(segment)} />
            <Text style={styles.legendText}>{descriptions[index]}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

/** 卡片里的小节标题（如「设备实际线路」「需要关注」）。 */
export function FieldLabel({ children }: { children: ReactNode }) {
  return <Text style={styles.fieldLabel}>{children}</Text>;
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.7 },
  bold: { fontWeight: "700", color: HB_COLORS.textPrimary },
  faint: { fontSize: 13, color: HB_COLORS.textSecondary },
  dot: { width: 8, height: 8, borderRadius: 4 },
  note: { flexDirection: "row", gap: HB_SPACING.xs, padding: HB_SPACING.sm, borderRadius: 10, backgroundColor: "#EAF2FF", borderWidth: 1, borderColor: "#B2CCFF" },
  noteText: { flex: 1, fontSize: 12.5, lineHeight: 19, color: HB_COLORS.textSecondary },
  statTile: { flexBasis: "47%", flexGrow: 1, gap: 2, padding: HB_SPACING.sm, backgroundColor: HB_COLORS.white, borderWidth: 1, borderColor: HB_COLORS.outlineMuted, borderRadius: HB_RADIUS.surface },
  statLabelRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  statLabel: { flexShrink: 1, fontSize: 11, lineHeight: 16, color: HB_COLORS.textSecondary },
  statValue: { fontSize: 20, lineHeight: 26, fontWeight: "700", color: HB_COLORS.textPrimary, fontVariant: ["tabular-nums"] },
  statUnit: { fontSize: 12, fontWeight: "500", color: HB_COLORS.textSecondary },
  statHint: { fontSize: 11, lineHeight: 16, color: HB_COLORS.textSecondary },
  orderRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 4 },
  orderPrefix: { fontSize: 11, lineHeight: 16, color: HB_COLORS.textSecondary },
  orderArrow: { fontSize: 11, lineHeight: 16, color: HB_COLORS.textSecondary },
  orderTag: { paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4 },
  orderTagText: { fontSize: 11, lineHeight: 16, fontWeight: "600" },
  switchTrack: { flexDirection: "row", gap: 6 },
  switchOption: { flex: 1, minHeight: 40, paddingHorizontal: 6, alignItems: "center", justifyContent: "center", borderRadius: HB_RADIUS.control, borderWidth: 1, borderColor: HB_COLORS.outline, backgroundColor: HB_COLORS.white },
  switchLabel: { fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary },
  distribution: { gap: 6 },
  bar: { flexDirection: "row", height: 8, borderRadius: 4, overflow: "hidden", backgroundColor: ROUTE_COLORS.neutral.soft },
  legend: { flexDirection: "row", flexWrap: "wrap", columnGap: HB_SPACING.sm, rowGap: 2 },
  legendItem: { flexDirection: "row", alignItems: "center", gap: 5 },
  legendText: { fontSize: 12, lineHeight: 18, color: HB_COLORS.textSecondary },
  fieldLabel: { fontSize: 11, lineHeight: 16, color: HB_COLORS.textSecondary },
});
