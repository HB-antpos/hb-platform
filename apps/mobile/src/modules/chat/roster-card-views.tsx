// 排班的两张卡片怎么摆：聊天页顶上置顶的那一张，和发布、更新时群里出的那一张。写什么在 roster-card.ts 里算。
import { Pressable, StyleSheet, Text, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import type { ChatTranslate } from "./display";
import { punchCardFrame } from "./punch-card";
import { describeRosterRange, monthDayOf } from "./roster";
import type { RosterMessageCard, RosterPinCard, RosterPinCell } from "./roster-card";
import { CHAT_COLORS, ChatTag } from "./ui";

const SOFT_BLUE = "#EAF2FF";

/**
 * 聊天页顶上的排班卡片：一周七格是我自己每天的班，下面一行写今天几人上班、谁什么时候改的。
 * 点格子、点「全店排班」都打开排班弹层（点格子直接停在那一天）；右上角收成一行。
 */
export function RosterPinCardView({ card, onOpen, onPickWeek, onFold }: {
  card: RosterPinCard;
  onOpen: (date?: string) => void;
  /** 切到本周（"this"）或下周（"next"）。 */
  onPickWeek: (which: "this" | "next") => void;
  onFold: () => void;
}) {
  const { t } = useAppTranslation("chat");
  const range = describeRosterRange(t, card.weekStart);
  const title = card.switchable ? t("roster.card.title") : t(card.which === "this" ? "roster.card.thisWeekTitle" : "roster.card.nextWeekTitle");
  const badge = card.badge === "published" ? t("roster.card.newTag") : card.badge === "updated" ? t("roster.card.updatedTag") : null;
  // 标记和切换都在的时候一行放不下，日期让出来：格子里本来就写着几号。
  const showsRange = !(card.switchable && card.mine);
  return (
    <View style={styles.pin}>
      <View style={styles.pinHead}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={[title, range, badge, card.mine ? t("roster.line.mine") : null, card.footer].filter(Boolean).join(t("listSeparator"))}
          onPress={() => onOpen()}
          style={({ pressed }) => [styles.pinTitleLine, pressed && styles.pressed]}
        >
          <MaterialCommunityIcons name="calendar-clock" size={18} color={HB_COLORS.action} />
          <Text style={styles.pinTitle} numberOfLines={1} maxFontSizeMultiplier={1.2}>{title}</Text>
          {showsRange ? <Text style={styles.pinRange} numberOfLines={1} maxFontSizeMultiplier={1.2}>{range}</Text> : null}
          {badge ? <ChatTag tone="store" label={badge} /> : null}
          {card.mine ? <ChatTag tone="notice" label={t("roster.line.mine")} /> : null}
        </Pressable>
        {card.switchable ? (
          <View style={styles.switch} accessibilityRole="tablist">
            {(["this", "next"] as const).map((which) => {
              const selected = card.which === which;
              return (
                <Pressable
                  key={which}
                  accessibilityRole="tab"
                  accessibilityState={{ selected }}
                  accessibilityLabel={t(which === "this" ? "roster.sheet.thisWeek" : "roster.sheet.nextWeek")}
                  hitSlop={{ top: 8, bottom: 8 }}
                  onPress={() => onPickWeek(which)}
                  style={[styles.switchItem, selected && styles.switchItemSelected]}
                >
                  <Text allowFontScaling={false} style={[styles.switchText, selected && styles.switchTextSelected]}>
                    {t(which === "this" ? "roster.card.switchThis" : "roster.card.switchNext")}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("roster.card.fold")}
          hitSlop={10}
          onPress={onFold}
          style={({ pressed }) => [styles.fold, pressed && styles.pressed]}
        >
          <MaterialCommunityIcons name="chevron-up" size={20} color={HB_COLORS.textSecondary} />
        </Pressable>
      </View>

      <View style={styles.cells}>
        {card.cells.map((cell) => (
          <PinCell key={cell.date} t={t} cell={cell} rostered={card.rostered} onPress={() => onOpen(cell.date)} />
        ))}
      </View>

      <View style={styles.pinFoot}>
        <Text style={styles.pinFootText} numberOfLines={1} maxFontSizeMultiplier={1.2}>{card.footer}</Text>
        <Pressable
          accessibilityRole="button"
          hitSlop={8}
          onPress={() => onOpen()}
          style={({ pressed }) => [styles.link, pressed && styles.pressed]}
        >
          <Text style={styles.linkText} maxFontSizeMultiplier={1.2}>{t("roster.card.all")}</Text>
          <MaterialCommunityIcons name="chevron-right" size={16} color={HB_COLORS.action} />
        </Pressable>
      </View>
    </View>
  );
}

/** 一天的格子：周几、几号、我那天的班（上下两行）或「休」；自己在这家店没有班的人，写这一天几人上班。今天是蓝底。 */
function PinCell({ t, cell, rostered, onPress }: { t: ChatTranslate; cell: RosterPinCell; rostered: boolean; onPress: () => void }) {
  const weekday = t(`time.weekdays.${cell.weekday}`);
  const mine = cell.mine.map((shift) => `${shift.start}–${shift.end}`).join(t("listSeparator"));
  const people = t("roster.sheet.working", { count: cell.count });
  const [first] = cell.mine;
  const tint = cell.isToday ? styles.onToday : null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[
        `${weekday} ${t("roster.date", monthDayOf(cell.date))}`,
        rostered ? mine || t("roster.sheet.off") : people,
      ].join(t("listSeparator"))}
      onPress={onPress}
      style={({ pressed }) => [styles.cell, cell.isToday && styles.cellToday, pressed && styles.pressed]}
    >
      <Text allowFontScaling={false} style={[styles.cellWeekday, tint]}>{weekday}</Text>
      <Text allowFontScaling={false} style={[styles.cellNumber, tint]}>{Number(cell.date.slice(8, 10))}</Text>
      {!rostered ? (
        <Text allowFontScaling={false} style={[styles.cellCount, tint]}>{t("roster.card.people", { count: cell.count })}</Text>
      ) : first ? (
        <>
          <Text allowFontScaling={false} style={[styles.cellTime, tint, cell.isToday && styles.strong]}>{first.start}</Text>
          {/* 一天两个班：格子里放不下，第二行写到最后一个班的下班时间，完整的点开看。 */}
          <Text allowFontScaling={false} style={[styles.cellTime, tint, cell.isToday && styles.strong]}>{cell.mine[cell.mine.length - 1].end}</Text>
        </>
      ) : (
        <Text allowFontScaling={false} style={[styles.cellOff, tint]}>{t("roster.sheet.off")}</Text>
      )}
      {cell.changed ? <View style={styles.cellDot} /> : null}
    </Pressable>
  );
}

/**
 * 群里的排班卡片。发布的那张写每天几人上班、我这周几天班；更新的那张列出改了谁、哪天、从几点改到几点。
 * 同一周只有最新的一张画成卡片，前面的收成一行灰字（见 room-rows.ts）。
 */
export function RosterMessageCardView({ card, onOpen }: {
  card: RosterMessageCard;
  /** 点「查看排班」。顶上已经看不到这一周时为空，不给这个按钮。 */
  onOpen?: () => void;
}) {
  const { t } = useAppTranslation("chat");
  const spoken = [
    card.title,
    card.mine ? t("roster.line.mine") : null,
    card.subtitle,
    card.myLine ? `${t("roster.card.myShifts")} ${card.myLine}` : null,
    ...card.rows.map((row) => [row.day, row.name, row.now, row.note].filter(Boolean).join(" ")),
    card.more > 0 ? t("roster.card.more", { count: card.more }) : null,
  ].filter(Boolean).join(", ");
  return (
    <View style={punchCardFrame.row}>
      <View style={styles.card} accessible={!onOpen} accessibilityLabel={spoken}>
        <View style={styles.cardHead}>
          <View style={styles.cardIcon}>
            <MaterialCommunityIcons
              name={card.kind === "published" ? "calendar-check-outline" : "calendar-edit"}
              size={20}
              color={HB_COLORS.action}
            />
          </View>
          <View style={styles.cardTexts}>
            <View style={styles.cardTitleLine}>
              <Text style={styles.cardTitle} numberOfLines={1} maxFontSizeMultiplier={1.3}>{card.title}</Text>
              {card.mine ? <ChatTag tone="notice" label={t("roster.line.mine")} /> : null}
            </View>
            <Text style={styles.cardSubtitle} numberOfLines={1} maxFontSizeMultiplier={1.3}>{card.subtitle}</Text>
          </View>
        </View>

        {card.counts ? (
          <View style={styles.counts}>
            {card.counts.map((day, index) => (
              <View key={index} style={styles.count}>
                <Text allowFontScaling={false} style={styles.countWeekday}>{t(`time.weekdays.${day.weekday}`)}</Text>
                <Text allowFontScaling={false} style={styles.countNumber}>{day.count}</Text>
              </View>
            ))}
          </View>
        ) : null}
        {card.myLine ? (
          <View style={styles.mine}>
            <Text style={styles.mineLabel} maxFontSizeMultiplier={1.3}>{t("roster.card.myShifts")}</Text>
            <Text style={styles.mineText} numberOfLines={1} maxFontSizeMultiplier={1.3}>{card.myLine}</Text>
          </View>
        ) : null}

        {card.rows.map((row, index) => (
          <View key={row.key} style={[styles.change, index > 0 && styles.changeNext]}>
            <Text style={styles.changeDay} maxFontSizeMultiplier={1.2}>{row.day}</Text>
            <Text style={[styles.changeName, row.mine && styles.strong]} numberOfLines={1} maxFontSizeMultiplier={1.2}>{row.name}</Text>
            <View style={styles.changeTimes}>
              <Text style={styles.changeNow} maxFontSizeMultiplier={1.2}>{row.now}</Text>
              {row.was ? <Text style={styles.changeWas} maxFontSizeMultiplier={1.2}>{row.was}</Text> : null}
              {row.note ? <Text style={styles.changeNote} maxFontSizeMultiplier={1.2}>{row.note}</Text> : null}
            </View>
          </View>
        ))}

        {card.pinned || card.more > 0 || onOpen ? (
          <View style={styles.cardFoot}>
            {card.pinned ? (
              <View style={styles.pinnedMark}>
                <MaterialCommunityIcons name="pin" size={14} color={HB_COLORS.warning} />
                <Text style={styles.cardFootText} maxFontSizeMultiplier={1.2}>{t("pins.pinned")}</Text>
              </View>
            ) : (
              <Text style={styles.cardFootText} maxFontSizeMultiplier={1.2}>{card.more > 0 ? t("roster.card.more", { count: card.more }) : ""}</Text>
            )}
            {onOpen ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${spoken}, ${t("roster.card.view")}`}
                hitSlop={10}
                onPress={onOpen}
                style={({ pressed }) => [styles.link, pressed && styles.pressed]}
              >
                <Text style={styles.linkText} maxFontSizeMultiplier={1.2}>{t("roster.card.view")}</Text>
                <MaterialCommunityIcons name="chevron-right" size={16} color={HB_COLORS.action} />
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.6 },
  strong: { fontWeight: "700" },
  link: { flexDirection: "row", alignItems: "center", flexShrink: 0 },
  linkText: { fontSize: 13, lineHeight: 18, fontWeight: "600", color: HB_COLORS.action },

  // ---- 顶上那一张。外框（白底、描边）由聊天页画，这里只管里面。
  pin: { paddingHorizontal: 10, paddingTop: 6, paddingBottom: HB_SPACING.xs, gap: 6 },
  pinHead: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 32 },
  pinTitleLine: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6, overflow: "hidden" },
  pinTitle: { flexShrink: 0, fontSize: 14, lineHeight: 20, fontWeight: "700", color: HB_COLORS.textPrimary },
  pinRange: { flexShrink: 1, fontSize: 13, lineHeight: 20, color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  switch: { flexDirection: "row", padding: 2, borderRadius: 7, backgroundColor: HB_COLORS.surfaceMuted, flexShrink: 0 },
  switchItem: { minWidth: 40, height: 24, paddingHorizontal: 8, alignItems: "center", justifyContent: "center", borderRadius: 5 },
  switchItemSelected: { backgroundColor: HB_COLORS.white },
  switchText: { fontSize: 12, lineHeight: 16, color: HB_COLORS.textSecondary },
  switchTextSelected: { color: HB_COLORS.textPrimary, fontWeight: "700" },
  fold: { width: 24, height: 28, alignItems: "center", justifyContent: "center", flexShrink: 0 },
  cells: { flexDirection: "row", gap: 4 },
  // 七格平分；字号固定不跟系统放大，否则小屏手机上时间会折行。
  cell: {
    flex: 1,
    minHeight: 66,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 4,
    borderRadius: HB_RADIUS.control,
    borderWidth: 1,
    borderColor: HB_COLORS.outlineMuted,
    backgroundColor: HB_COLORS.white,
  },
  cellToday: { borderColor: HB_COLORS.action, borderWidth: 1.5, backgroundColor: SOFT_BLUE },
  onToday: { color: HB_COLORS.action },
  cellWeekday: { fontSize: 10.5, lineHeight: 13, color: HB_COLORS.textSecondary },
  cellNumber: { fontSize: 15, lineHeight: 19, fontWeight: "700", color: HB_COLORS.textPrimary, fontVariant: ["tabular-nums"] },
  cellTime: { fontSize: 10, lineHeight: 12.5, color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  cellOff: { fontSize: 10.5, lineHeight: 25, color: HB_COLORS.textSecondary },
  cellCount: { fontSize: 11, lineHeight: 25, color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  // 红点压在格子的右上角外面一点，带一圈白边：不盖住「周六」两个字。
  cellDot: {
    position: "absolute",
    top: -3,
    right: -3,
    width: 10,
    height: 10,
    borderRadius: 5,
    borderWidth: 1.5,
    borderColor: HB_COLORS.white,
    backgroundColor: CHAT_COLORS.unread,
  },
  pinFoot: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs, minHeight: 20 },
  pinFootText: { flex: 1, minWidth: 0, fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },

  // ---- 群里那一张。宽度、描边和打卡卡片一样。
  card: {
    width: "100%",
    maxWidth: 322,
    paddingHorizontal: 12,
    paddingTop: 12,
    paddingBottom: 10,
    borderWidth: 1,
    borderColor: HB_COLORS.outlineMuted,
    borderRadius: HB_RADIUS.surface,
    backgroundColor: HB_COLORS.white,
  },
  cardHead: { flexDirection: "row", alignItems: "center", gap: 10 },
  cardIcon: { width: 34, height: 34, alignItems: "center", justifyContent: "center", borderRadius: 9, backgroundColor: SOFT_BLUE },
  cardTexts: { flex: 1, minWidth: 0, gap: 1 },
  cardTitleLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  cardTitle: { flexShrink: 1, fontSize: 15.5, lineHeight: 20, fontWeight: "700", color: HB_COLORS.textPrimary },
  cardSubtitle: { fontSize: 12.5, lineHeight: 17, color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  counts: { flexDirection: "row", marginTop: 10, paddingVertical: 6, borderRadius: 9, backgroundColor: HB_COLORS.surfaceMuted },
  count: { flex: 1, alignItems: "center" },
  countWeekday: { fontSize: 10.5, lineHeight: 14, color: HB_COLORS.textSecondary },
  countNumber: { fontSize: 15, lineHeight: 20, fontWeight: "700", color: HB_COLORS.textPrimary, fontVariant: ["tabular-nums"] },
  mine: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs, marginTop: 6, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 9, backgroundColor: SOFT_BLUE },
  mineLabel: { fontSize: 13, lineHeight: 18, fontWeight: "700", color: HB_COLORS.action },
  mineText: { flex: 1, minWidth: 0, fontSize: 13, lineHeight: 18, color: HB_COLORS.action, fontVariant: ["tabular-nums"] },
  change: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs, minHeight: 40, marginTop: 6, paddingVertical: 2 },
  changeNext: { marginTop: 0, borderTopWidth: 1, borderTopColor: HB_COLORS.outlineMuted },
  changeDay: { width: 62, fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  changeName: { flex: 1, minWidth: 0, fontSize: 14.5, lineHeight: 20, color: HB_COLORS.textPrimary },
  // 放不下时换行：时间不能截断。
  changeTimes: { alignItems: "flex-end", flexShrink: 0, maxWidth: 130 },
  changeNow: { fontSize: 14.5, lineHeight: 20, fontWeight: "700", color: HB_COLORS.textPrimary, fontVariant: ["tabular-nums"], textAlign: "right" },
  changeWas: { fontSize: 12, lineHeight: 16, color: HB_COLORS.textSecondary, textDecorationLine: "line-through", fontVariant: ["tabular-nums"], textAlign: "right" },
  changeNote: { fontSize: 12, lineHeight: 16, color: HB_COLORS.textSecondary, textAlign: "right" },
  cardFoot: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: HB_SPACING.xs,
    marginTop: HB_SPACING.xs,
    paddingTop: HB_SPACING.xs,
    borderTopWidth: 1,
    borderTopColor: HB_COLORS.outlineMuted,
  },
  pinnedMark: { flexDirection: "row", alignItems: "center", gap: 4 },
  cardFootText: { fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary },
});
