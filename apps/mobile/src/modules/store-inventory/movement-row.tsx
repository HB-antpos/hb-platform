import type { ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Text } from "react-native-paper";
import { PACK_COLORS } from "@/modules/packing/components/pack-ui";
import { dateLabel, dayLabel, joinParts, movementDocumentLabel, movementLabel, movementOperatorLabel, undoReasonLabel } from "./labels";
import { formatSigned, isSaleMovement, timeOf } from "./logic";
import type { StockMovement } from "./types";
import { useInventoryText } from "./ui";

/** 流水的一行：左边哪天，中间怎么回事，右边进出几件。商品页只看，流水页可以点开（单据、当天的小票）。 */
export function MovementRow({ movement, today, right, onPress, expanded }: {
  movement: StockMovement;
  today: string;
  right?: ReactNode;
  onPress?: () => void;
  /** 能展开的行（销售）才传 */
  expanded?: boolean;
}) {
  const { t } = useInventoryText();
  // 销售是一整天合计，启用前的单据只有日期，都没有几点。
  const hasTime = !isSaleMovement(movement) && !movement.isBeforeEnabled;
  const isUndone = movement.isReversed || movement.isReversal;
  const details = [
    movementDocumentLabel(movement),
    movementOperatorLabel(movement, t),
    movement.isBeforeEnabled && t("movements.beforeEnabled"),
    movement.effectiveDate && t("movements.effectiveFrom", { date: dateLabel(movement.effectiveDate, today, t) }),
    movement.reason && joinParts(undoReasonLabel(movement.reason, t), movement.note),
  ].filter((line): line is string => Boolean(line));
  const content = (
    <>
      <View style={styles.when}>
        <Text style={styles.day}>{dayLabel(movement.at, today, t)}</Text>
        {hasTime ? <Text style={styles.detail}>{timeOf(movement.at)}</Text> : null}
      </View>
      <View style={styles.what}>
        <Text style={[styles.label, isUndone ? styles.undone : null]}>
          {movementLabel(movement, t)}
          {movement.isReversed ? <Text style={styles.detail}>{`  ${t("movements.reversed")}`}</Text> : null}
        </Text>
        {details.map((line, index) => <Text key={index} style={styles.detail}>{line}</Text>)}
      </View>
      <Text style={[styles.quantity, isUndone ? styles.undone : movement.quantity > 0 ? styles.positive : null]}>
        {formatSigned(movement.quantity)}
      </Text>
      {right}
    </>
  );
  return onPress ? (
    <Pressable
      accessibilityRole="button"
      accessibilityState={expanded === undefined ? undefined : { expanded }}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed ? styles.pressed : null]}
    >
      {content}
    </Pressable>
  ) : (
    <View style={styles.row}>{content}</View>
  );
}

const styles = StyleSheet.create({
  // 只有一行字时正好 44 高、上下居中；多行时从第一行对齐。
  row: { flexDirection: "row", alignItems: "flex-start", gap: 10, paddingVertical: 12 },
  pressed: { opacity: 0.6 },
  when: { width: 54 },
  day: { fontSize: 13.5, lineHeight: 20, color: PACK_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  what: { flex: 1, minWidth: 0 },
  label: { fontSize: 13.5, lineHeight: 20, color: PACK_COLORS.ink },
  detail: { fontSize: 12, lineHeight: 17, color: PACK_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  quantity: { fontSize: 14, lineHeight: 20, fontWeight: "700", color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  positive: { color: PACK_COLORS.success },
  undone: { color: PACK_COLORS.textSecondary, fontWeight: "400" },
});
