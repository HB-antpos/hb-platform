// 合并后的打卡卡片：一个人一天一张。上面是谁和排班，下面两格是上班和下班；一天两个班就分两段。
import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import type { ChatTranslate } from "./display";
import { PUNCH_COLORS, punchCardFrame } from "./punch-card";
import { describePunchDay, type PunchCell, type PunchCellTone } from "./punch-day";
import type { ChatMessage } from "./types";
import { PersonAvatar } from "./ui";

/** 「上班中」和「–」不是打卡结果，用白底描边，和实色的分开。 */
const PLAIN = { backgroundColor: HB_COLORS.white, color: HB_COLORS.textSecondary };
const CELL_COLORS: Record<PunchCellTone, { backgroundColor: string; color: string }> = { ...PUNCH_COLORS, working: PLAIN, none: PLAIN };

export function PunchDayCardView({ t, message, partial, joined }: {
  t: ChatTranslate;
  message: ChatMessage;
  partial: boolean;
  joined: boolean;
}) {
  const [, redraw] = useState(0);
  const card = describePunchDay(t, message, Date.now(), partial);
  const changesAt = card?.changesAt ?? null;
  useEffect(() => {
    if (changesAt === null) return;
    // 晚 1 秒：正好卡在那一刻时，定时器可能早到几毫秒。
    const timer = setTimeout(() => redraw((count) => count + 1), Math.max(0, changesAt - Date.now()) + 1000);
    return () => clearTimeout(timer);
  }, [changesAt]);
  if (!card) return null;

  const [only, ...others] = card.shifts;
  const single = others.length === 0;
  const extras = card.extras.map((text) => <Text key={text} style={styles.detail} maxFontSizeMultiplier={1.3}>{text}</Text>);
  const spoken = [
    card.name,
    ...card.shifts.flatMap(({ roster, clockIn, clockOut }) => [roster, speak(clockIn), speak(clockOut)]),
    ...card.extras,
  ].join(", ");
  return (
    <View style={[punchCardFrame.row, joined && punchCardFrame.rowJoined]}>
      <View style={[punchCardFrame.card, styles.card]} accessible accessibilityLabel={spoken}>
        <View style={styles.top}>
          <PersonAvatar muted userGuid={card.userGuid} name={card.name} />
          <View style={styles.texts}>
            <Text style={styles.name} numberOfLines={1} maxFontSizeMultiplier={1.3}>{card.name}</Text>
            {single ? (
              <View style={styles.details}>
                <Text style={styles.detail} maxFontSizeMultiplier={1.3}>{only.roster}</Text>
                {extras}
              </View>
            ) : null}
          </View>
        </View>
        {single ? (
          <Cells clockIn={only.clockIn} clockOut={only.clockOut} />
        ) : (
          card.shifts.map((shift, index) => (
            <View key={index} style={index > 0 ? styles.nextShift : styles.firstShift}>
              <Text style={styles.detail} maxFontSizeMultiplier={1.3}>{shift.roster}</Text>
              <Cells clockIn={shift.clockIn} clockOut={shift.clockOut} />
            </View>
          ))
        )}
        {!single && extras.length > 0 ? <View style={[styles.details, styles.detailsBelow]}>{extras}</View> : null}
      </View>
    </View>
  );
}

const speak = (cell: PunchCell) => [cell.label, cell.value, cell.note].filter(Boolean).join(" ");

function Cells({ clockIn, clockOut }: { clockIn: PunchCell; clockOut: PunchCell }) {
  return (
    <View style={styles.cells}>
      <Cell cell={clockIn} />
      <Cell cell={clockOut} />
    </View>
  );
}

function Cell({ cell }: { cell: PunchCell }) {
  const { backgroundColor, color } = CELL_COLORS[cell.tone];
  const plain = cell.tone === "working" || cell.tone === "none";
  return (
    <View style={[styles.cell, { backgroundColor }, plain && styles.cellPlain]}>
      {cell.label ? <Text style={[styles.label, { color }]} maxFontSizeMultiplier={1.2}>{cell.label}</Text> : null}
      {cell.tone === "working" ? <View style={styles.dot} /> : null}
      <Text
        style={[cell.isTime ? styles.time : styles.word, { color: cell.tone === "working" ? HB_COLORS.textPrimary : color }]}
        maxFontSizeMultiplier={1.2}
      >
        {cell.value}
      </Text>
      {cell.note ? (
        <Text style={[styles.label, { color }]} maxFontSizeMultiplier={1.2}>{cell.note}</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { flexDirection: "column", alignItems: "stretch", gap: 0 },
  top: { flexDirection: "row", alignItems: "center", gap: 10 },
  texts: { flex: 1, minWidth: 0, gap: 1 },
  name: { fontSize: 15.5, lineHeight: 20, fontWeight: "700", color: HB_COLORS.textPrimary },
  details: { flexDirection: "row", flexWrap: "wrap", columnGap: 10 },
  detailsBelow: { marginTop: 7 },
  detail: { fontSize: 12.5, lineHeight: 17, color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  firstShift: { marginTop: HB_SPACING.xs },
  nextShift: { marginTop: 10, paddingTop: 9, borderTopWidth: 1, borderTopColor: HB_COLORS.outlineMuted },
  cells: { flexDirection: "row", gap: 6, marginTop: HB_SPACING.xs },
  // 放不下时用餐开始的时间换到第二行，不截断。
  cell: {
    flex: 1,
    minWidth: 0,
    minHeight: 34,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 5,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 9,
  },
  cellPlain: { borderWidth: 1, borderColor: HB_COLORS.outline, paddingHorizontal: 7, paddingVertical: 3 },
  label: { fontSize: 12.5, lineHeight: 18, fontWeight: "500" },
  time: { fontSize: 18, lineHeight: 24, fontWeight: "700", letterSpacing: -0.3, fontVariant: ["tabular-nums"] },
  word: { fontSize: 14, lineHeight: 20, fontWeight: "700" },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: "#12B76A" },
});
