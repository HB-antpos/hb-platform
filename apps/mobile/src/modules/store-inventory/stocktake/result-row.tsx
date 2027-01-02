// 盘到的和系统差多少。提交前核对页、单张页共用。
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { Text } from "react-native-paper";
import { PACK_COLORS, packStyles } from "@/modules/packing/components/pack-ui";
import { formatQuantity, formatSigned, formatStock } from "../logic";
import { otherAreaNotes } from "./labels";
import { SlotRow } from "./slot-row";
import { useStocktakeText } from "./text";
import type { CountLine, CountTotals } from "./types";

/** 一致几个、多几个、少几个。没有库存数据的没得比，单独一句。 */
export function TotalsCard({ totals }: { totals: CountTotals }) {
  const { t } = useStocktakeText();
  return (
    <View style={packStyles.card}>
      <View style={styles.totals}>
        <Total value={totals.matchedCount} label={t("result.matched")} />
        <Total
          value={totals.overCount}
          label={t("result.over")}
          note={totals.overCount > 0 && t("result.overPieces", { quantity: formatQuantity(totals.overQuantity) })}
          style={styles.over}
        />
        <Total
          value={totals.shortCount}
          label={t("result.short")}
          note={totals.shortCount > 0 && t("result.shortPieces", { quantity: formatQuantity(totals.shortQuantity) })}
          style={styles.short}
        />
      </View>
      {totals.noDataCount > 0 ? <Text style={[packStyles.muted, styles.noData]}>{t("result.noData", { count: totals.noDataCount })}</Text> : null}
    </View>
  );
}

function Total({ value, label, note, style }: { value: number; label: string; note?: string | false; style?: { color: string } }) {
  return (
    <View style={styles.total}>
      <Text style={[styles.totalValue, value > 0 ? style : null]}>{formatQuantity(value)}</Text>
      <Text style={packStyles.muted}>{label}</Text>
      {note ? <Text style={packStyles.muted}>{note}</Text> : null}
    </View>
  );
}

/** 还没提交的单没有对比，只写盘到几件。 */
export function ResultRow({ line, today, action }: { line: CountLine; today: string; action?: ReactNode }) {
  const { t, tr } = useStocktakeText();
  const { result, shelfQuantity, boxQuantity } = line;
  const counted = formatQuantity(result?.countedQuantity ?? shelfQuantity + boxQuantity);
  const difference = result?.difference;
  return (
    <SlotRow
      slot={line}
      notes={[
        result && (result.systemQuantity === undefined
          ? t("result.firstCount", { counted })
          : t("result.compared", { system: formatStock(result.systemSource, result.systemQuantity), counted })),
        boxQuantity !== 0 && t("count.parts", { shelf: formatQuantity(shelfQuantity), boxes: formatQuantity(boxQuantity) }),
        line.isZeroFill && t("result.zeroFill"),
        ...otherAreaNotes(result?.otherAreas ?? [], today, t, tr),
      ]}
      warning={line.isInvalid ? t("result.invalid") : null}
      right={(
        <>
          <Text style={[styles.difference, (difference ?? 0) > 0 ? styles.over : (difference ?? 0) < 0 ? styles.short : null]}>
            {result ? (difference === undefined ? "" : formatSigned(difference)) : counted}
          </Text>
          {action}
        </>
      )}
    />
  );
}

const styles = StyleSheet.create({
  totals: { flexDirection: "row" },
  total: { flex: 1, alignItems: "center" },
  totalValue: { fontSize: 24, lineHeight: 30, fontWeight: "700", color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  noData: { marginTop: 8, textAlign: "center" },
  over: { color: PACK_COLORS.success },
  short: { color: PACK_COLORS.danger },
  difference: { minWidth: 34, textAlign: "right", fontSize: 17, lineHeight: 23, fontWeight: "700", color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
});
