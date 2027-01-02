import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { Text } from "react-native-paper";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { lookupPartOptions, sameCode, setChildParts, type PackSetPart } from "../packing-logic";
import type { PackCartonItem, PackCartonLookup } from "../types";
import { Chip, MONO_FONT, PACK_COLORS, Stepper } from "./pack-ui";

/** 子项不超过这么多个时全部列出来；再多就先只列有件数的，其余点开再看，免得把下面的操作顶出屏幕。 */
const INLINE_CHILD_LIMIT = 4;
/** 和数字键盘弹层同一个界线：小屏扫码机上不单独占一行写标题，给键盘多留一点高度。 */
const COMPACT_HEIGHT = 720;

const samePart = (left: string | null, right: string | null) => (left == null ? right == null : sameCode(left, right));

/**
 * 输件数时选「这几件记在套装的哪个子项上」。只有启用了库存的分店装套装时才有子项，其余情况不渲染。
 * 横着排成一行、可以左右滑：子项再多也只占一行，数字键盘和确认按钮不会被顶出屏幕（小屏扫码机）。
 */
export function SetPartPicker({
  lookup,
  value,
  onChange,
  disabled = false,
}: {
  lookup: Pick<PackCartonLookup, "children" | "quantityInCarton" | "matchedSetCodeId">;
  /** 选中的子项编号；null = 整套（不分子项）。 */
  value: string | null;
  onChange: (setCodeId: string | null) => void;
  disabled?: boolean;
}) {
  const { t } = useAppTranslation("packing");
  const compact = useWindowDimensions().height < COMPACT_HEIGHT;
  const options = lookupPartOptions(lookup);
  if (options.length === 0) return null;
  return (
    <View style={styles.picker}>
      {compact ? null : <Text style={styles.pickerLabel}>{t("setChild.pick")}</Text>}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        accessibilityRole="radiogroup"
        accessibilityLabel={t("setChild.pick")}
        contentContainerStyle={styles.pickerChips}
      >
        {options.map((option) => {
          const name = option.label ?? t("setChild.whole");
          return (
            <Chip
              key={option.setCodeId ?? "whole"}
              // 箱里已经有的带上件数：选之前就知道是往哪一个上面加。
              label={option.quantity > 0 ? t("setChild.chipWithCount", { name, count: option.quantity }) : name}
              selected={samePart(option.setCodeId, value)}
              onPress={() => {
                if (!disabled) onChange(option.setCodeId);
              }}
            />
          );
        })}
      </ScrollView>
    </View>
  );
}

/**
 * 「刚扫入」卡片上套装的分布：每个子项、以及没分子项的整套各占一行，各自加减，点数字直接输。
 * 套装的合计由各行加出来，所以卡片上不再放改合计的加减键（改合计不知道该动哪个子项）。
 */
export function SetPartRows({
  item,
  activeSetCodeId,
  onStep,
  onPressValue,
}: {
  item: PackCartonItem;
  /** 刚扫入的那一枪记在了哪个子项上（加粗标出来）；undefined = 不标。 */
  activeSetCodeId?: string | null;
  /** 加一件 / 减一件：只给增减量，件数由上层排着队、按箱里最新的数算，连续点或换一行点都不会算错。 */
  onStep: (part: PackSetPart, delta: number) => void;
  onPressValue: (part: PackSetPart) => void;
}) {
  const { t } = useAppTranslation("packing");
  const [expanded, setExpanded] = useState(false);
  const collapsible = item.children.length > INLINE_CHILD_LIMIT;
  const parts = setChildParts(item, { includeEmpty: expanded || !collapsible });
  const hidden = setChildParts(item, { includeEmpty: true }).length - parts.length;
  return (
    <View style={styles.rows}>
      <Text style={styles.rowsTitle}>{t("setChild.rowsTitle", { count: item.quantity })}</Text>
      {parts.map((part, index) => {
        const name = part.label ?? t("setChild.wholeRow");
        const active = activeSetCodeId !== undefined && samePart(part.setCodeId, activeSetCodeId);
        return (
          <View key={part.setCodeId ?? "whole"} style={[styles.row, index > 0 ? styles.rowDivider : null]}>
            <Text numberOfLines={2} style={[part.label ? styles.rowCode : styles.rowWhole, active ? styles.rowActive : null]}>
              {name}
            </Text>
            <View style={styles.rowStepper}>
              <Stepper
                compact
                value={part.quantity}
                onDecrease={() => {
                  // 已经是 0 件的不再减。
                  if (part.quantity > 0) onStep(part, -1);
                }}
                onIncrease={() => onStep(part, 1)}
                onPressValue={() => onPressValue(part)}
                decreaseLabel={t("setChild.decrease", { name })}
                increaseLabel={t("setChild.increase", { name })}
                valueLabel={t("setChild.valueLabel", { name, count: part.quantity })}
              />
            </View>
          </View>
        );
      })}
      {collapsible && (expanded || hidden > 0) ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded((current) => !current)}
          style={[styles.expand, styles.rowDivider]}
        >
          <Text style={styles.expandText}>{expanded ? t("setChild.showAssigned") : t("setChild.showAll", { count: item.children.length })}</Text>
          <MaterialCommunityIcons name={expanded ? "chevron-up" : "chevron-down"} size={18} color={PACK_COLORS.action} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  picker: { gap: 6 },
  pickerLabel: { fontSize: 13, lineHeight: 18, color: PACK_COLORS.textSecondary },
  pickerChips: { gap: 8, paddingRight: 4 },
  rows: {
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: PACK_COLORS.outline,
    backgroundColor: PACK_COLORS.white,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  rowsTitle: { fontSize: 13, lineHeight: 18, fontWeight: "600", color: PACK_COLORS.textSecondary, paddingVertical: 4 },
  row: { minHeight: 48, flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 6 },
  rowDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: PACK_COLORS.outlineMuted },
  rowCode: { flex: 1, minWidth: 0, fontFamily: MONO_FONT, fontSize: 13, lineHeight: 18, color: PACK_COLORS.ink },
  rowWhole: { flex: 1, minWidth: 0, fontSize: 13, lineHeight: 18, color: PACK_COLORS.textSecondary },
  rowActive: { fontWeight: "700", color: PACK_COLORS.success },
  rowStepper: { flexShrink: 0 },
  expand: { minHeight: 44, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4 },
  expandText: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: PACK_COLORS.action },
});
