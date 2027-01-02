// 门店群顶上排班那一行，和点开以后的弹层。数据怎么算在 roster.ts，这里只管摆。
import { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { Button } from "react-native-paper";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { describeRoomTime } from "./display";
import { isSameUser } from "./messages";
import {
  describeRosterRange,
  initialSelectionOf,
  monthDayOf,
  sheetWeeksOf,
  shiftKeyOf,
  shiftsOn,
  weekdayOf,
  type RosterChange,
  type RosterDay,
  type RosterLine,
  type RosterTarget,
  type RosterView,
} from "./roster";
import { CHAT_COLORS, ChatTag, PersonAvatar } from "./ui";

const HIGHLIGHT_BACKGROUND = "#EAF2FF";
const MINE_BACKGROUND = "#FFF4E5";

/**
 * 顶上那一行，放在聊天页那张卡片里、置顶栏的上面。有没看过的变化时蓝色加粗，改到我的班多一个橘色标记。
 * 排班卡片收起来、还没发布时都是这一行。onExpand：卡片是自己收起来的，右边换成向下的箭头，点它展开。
 */
export function RosterRow({ line, onPress, onExpand }: { line: RosterLine; onPress: () => void; onExpand?: () => void }) {
  const { t } = useAppTranslation("chat");
  return (
    <View style={styles.row}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={line.mine ? `${line.text}${t("listSeparator")}${t("roster.line.mine")}` : line.text}
        onPress={onPress}
        style={({ pressed }) => [styles.rowMain, pressed && styles.pressed]}
      >
        <MaterialCommunityIcons name="calendar-clock" size={18} color={line.tone === "muted" ? HB_COLORS.textSecondary : HB_COLORS.action} />
        <Text style={[styles.rowText, line.tone === "update" && styles.rowTextUpdate, line.tone === "muted" && styles.rowTextMuted]} numberOfLines={1}>
          {line.text}
        </Text>
        {line.mine ? (
          <View style={styles.mineTag}>
            <Text style={styles.mineTagText} numberOfLines={1}>{t("roster.line.mine")}</Text>
          </View>
        ) : null}
        {onExpand ? null : <MaterialCommunityIcons name="chevron-right" size={18} color={HB_COLORS.textSecondary} />}
      </Pressable>
      {onExpand ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("roster.card.expand")}
          hitSlop={10}
          onPress={onExpand}
          style={({ pressed }) => [styles.rowExpand, pressed && styles.pressed]}
        >
          <MaterialCommunityIcons name="chevron-down" size={20} color={HB_COLORS.textSecondary} />
        </Pressable>
      ) : null}
    </View>
  );
}

/**
 * 点开以后：切本周 / 下周，一排七天（格子里是我自己那天的班），点哪天下面列那天全店谁几点到几点。
 * changes 是点开那一刻的：点开就算看过了，但红点和「已改」要留到关掉为止。
 */
export function RosterSheet({ view, changes, target, myGuid, onDismiss, onOpenFull }: {
  view: RosterView;
  changes: readonly RosterChange[];
  /** 从卡片点进来的：先看这一周（这一天）。 */
  target?: RosterTarget;
  myGuid: string;
  onDismiss: () => void;
  /** 去完整的排班页。没有考勤页权限的人不给这个按钮。 */
  onOpenFull?: () => void;
}) {
  const { t } = useAppTranslation("chat");
  const weeks = useMemo(() => sheetWeeksOf(view, changes, myGuid), [view, changes, myGuid]);
  const [selection, setSelection] = useState(() => initialSelectionOf(view, changes, target));
  const week = weeks.find((item) => item.weekStart === selection?.weekStart) ?? weeks[0];
  if (!week || !selection) return null;

  // 开着弹层时正好换周（周一零点）：选中的那天不在了，回到这一周的第一天。
  const day = week.days.find((item) => item.date === selection.date) ?? week.days[0];
  const shifts = shiftsOn(week.week, day.date);
  const changedKeys = changes.find((item) => item.weekStart === week.weekStart)?.shiftKeys;
  const changedBy = week.week?.changedBy;
  const changedAt = week.week?.changedAt ? describeRoomTime(t, week.week.changedAt, new Date()) : "";
  const updated = !week.published || !changedAt
    ? ""
    : changedBy?.displayName
      ? t("roster.sheet.updatedBy", { name: changedBy.displayName, time: changedAt })
      : t("roster.sheet.updatedAt", { time: changedAt });
  const pickWeek = (weekStart: string) => {
    const target = weeks.find((item) => item.weekStart === weekStart);
    if (!target) return;
    // 换到另一周：有今天就停在今天，否则先看有变化的那天，再不然是周一。
    const next = target.days.find((item) => item.isToday) ?? target.days.find((item) => item.changed) ?? target.days[0];
    setSelection({ weekStart, date: next.date });
  };

  return (
    <BusinessSheet
      visible
      title={t("roster.sheet.title")}
      subtitle={[describeRosterRange(t, week.weekStart), updated].filter(Boolean).join(" · ")}
      onDismiss={onDismiss}
      footer={onOpenFull ? <Button mode="contained" onPress={onOpenFull}>{t("roster.sheet.open")}</Button> : undefined}
    >
      <View style={styles.weekTabs} accessibilityRole="tablist">
        {weeks.map((item, index) => {
          const selected = item.weekStart === week.weekStart;
          return (
            <Pressable
              key={item.weekStart}
              accessibilityRole="tab"
              accessibilityState={{ selected }}
              onPress={() => pickWeek(item.weekStart)}
              style={[styles.weekTab, selected && styles.weekTabSelected]}
            >
              <Text style={[styles.weekTabText, selected && styles.weekTabTextSelected]}>
                {index === 0 ? t("roster.sheet.thisWeek") : t("roster.sheet.nextWeek")}
              </Text>
              {changes.some((change) => change.weekStart === item.weekStart) ? <View style={styles.tabDot} /> : null}
            </Pressable>
          );
        })}
      </View>

      {week.published ? (
        <>
          <View style={styles.days}>
            {week.days.map((item) => (
              <DayCell key={item.date} day={item} selected={item.date === day.date} onPress={() => setSelection({ weekStart: week.weekStart, date: item.date })} />
            ))}
          </View>
          <View style={styles.dayHeader}>
            <Text style={styles.dayTitle}>{`${t(`time.weekdays.${weekdayOf(day.date)}`)} ${t("roster.date", monthDayOf(day.date))}`}</Text>
            <Text style={styles.dayCount}>{t("roster.sheet.working", { count: new Set(shifts.map((shift) => shift.userGuid.toLowerCase())).size })}</Text>
          </View>
          {shifts.length === 0 ? <Text style={styles.empty}>{t("roster.sheet.nobody")}</Text> : null}
          {shifts.map((shift) => {
            const mine = isSameUser(shift.userGuid, myGuid);
            const name = shift.displayName || t("unknownPerson");
            return (
              <View key={shiftKeyOf(shift)} style={[styles.shift, mine && styles.shiftMine]}>
                <PersonAvatar userGuid={shift.userGuid} name={name} mine={mine} />
                <View style={styles.nameLine}>
                  <Text style={[styles.name, mine && styles.strong]} numberOfLines={1}>{mine ? t("roster.sheet.me", { name }) : name}</Text>
                  {changedKeys?.has(shiftKeyOf(shift)) ? <ChatTag tone="store" label={t("roster.sheet.changed")} /> : null}
                </View>
                <Text style={[styles.time, mine && styles.strong]}>{`${shift.start}–${shift.end}`}</Text>
              </View>
            );
          })}
        </>
      ) : (
        <Text style={styles.empty}>{week === weeks[0] ? t("roster.line.unpublished") : t("roster.sheet.nextUnpublished")}</Text>
      )}
    </BusinessSheet>
  );
}

/** 一天的格子：周几、几号、我那天的班（上下两行）或「休」。选中是蓝底，今天是蓝框，有没看过的变化带红点。 */
function DayCell({ day, selected, onPress }: { day: RosterDay; selected: boolean; onPress: () => void }) {
  const { t } = useAppTranslation("chat");
  const weekday = t(`time.weekdays.${day.weekday}`);
  const mine = day.mine.map((shift) => `${shift.start}–${shift.end}`).join(t("listSeparator"));
  const [first] = day.mine;
  const color = selected ? styles.onSelected : null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={`${weekday} ${t("roster.date", monthDayOf(day.date))}${t("listSeparator")}${mine || t("roster.sheet.off")}`}
      onPress={onPress}
      style={[styles.day, day.isToday && styles.dayToday, selected && styles.daySelected]}
    >
      <Text allowFontScaling={false} style={[styles.dayWeekday, color]}>{weekday}</Text>
      <Text allowFontScaling={false} style={[styles.dayNumber, color]}>{Number(day.date.slice(8, 10))}</Text>
      {first ? (
        <>
          <Text allowFontScaling={false} style={[styles.dayTime, color]}>{first.start}</Text>
          {/* 一天两个班：格子里放不下，第二行写到最后一个班的下班时间，完整的在下面的名单里。 */}
          <Text allowFontScaling={false} style={[styles.dayTime, color]}>{day.mine[day.mine.length - 1].end}</Text>
        </>
      ) : (
        <Text allowFontScaling={false} style={[styles.dayOff, color]}>{t("roster.sheet.off")}</Text>
      )}
      {day.changed ? <View style={styles.dayDot} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", minHeight: 40, paddingHorizontal: 10 },
  rowMain: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs, minHeight: 40 },
  rowExpand: { width: 28, height: 40, alignItems: "center", justifyContent: "center", marginRight: -4 },
  pressed: { opacity: 0.6 },
  rowText: { flex: 1, minWidth: 0, fontSize: 14, lineHeight: 20, color: HB_COLORS.textPrimary, fontVariant: ["tabular-nums"] },
  rowTextUpdate: { color: HB_COLORS.action, fontWeight: "700" },
  rowTextMuted: { color: HB_COLORS.textSecondary },
  mineTag: { borderRadius: 4, paddingHorizontal: 6, paddingVertical: 1, backgroundColor: MINE_BACKGROUND, flexShrink: 0 },
  mineTagText: { fontSize: 11, lineHeight: 16, fontWeight: "600", color: HB_COLORS.warning },

  weekTabs: { flexDirection: "row", padding: 3, borderRadius: HB_RADIUS.control, backgroundColor: HB_COLORS.surfaceMuted },
  weekTab: { flex: 1, minHeight: 36, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, borderRadius: 6 },
  weekTabSelected: { backgroundColor: HB_COLORS.white },
  weekTabText: { fontSize: 14, lineHeight: 20, color: HB_COLORS.textSecondary },
  weekTabTextSelected: { color: HB_COLORS.textPrimary, fontWeight: "700" },
  tabDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: CHAT_COLORS.unread },

  days: { flexDirection: "row", gap: 4 },
  // 七格平分；字号固定不跟系统放大，否则小屏手机上时间会折行。
  day: {
    flex: 1,
    minHeight: 84,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 6,
    borderRadius: HB_RADIUS.control,
    borderWidth: 1,
    borderColor: HB_COLORS.outlineMuted,
    backgroundColor: HB_COLORS.white,
  },
  dayToday: { borderColor: HB_COLORS.action, borderWidth: 1.5 },
  daySelected: { borderColor: HB_COLORS.action, backgroundColor: HB_COLORS.action },
  onSelected: { color: HB_COLORS.white },
  dayWeekday: { fontSize: 11, lineHeight: 14, color: HB_COLORS.textSecondary },
  dayNumber: { fontSize: 16, lineHeight: 22, fontWeight: "700", color: HB_COLORS.textPrimary, fontVariant: ["tabular-nums"] },
  dayTime: { fontSize: 10, lineHeight: 13, color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  dayOff: { fontSize: 11, lineHeight: 26, color: HB_COLORS.textSecondary },
  dayDot: { position: "absolute", top: 4, right: 4, width: 7, height: 7, borderRadius: 4, backgroundColor: CHAT_COLORS.unread },

  dayHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: HB_SPACING.xxs },
  dayTitle: { fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary },
  dayCount: { fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  empty: { paddingVertical: HB_SPACING.lg, textAlign: "center", fontSize: 14, lineHeight: 20, color: HB_COLORS.textSecondary },
  shift: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.sm, minHeight: 48, marginHorizontal: -HB_SPACING.xs, paddingHorizontal: HB_SPACING.xs, borderRadius: HB_RADIUS.control },
  shiftMine: { backgroundColor: HIGHLIGHT_BACKGROUND },
  nameLine: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 },
  name: { flexShrink: 1, fontSize: 16, lineHeight: 22, color: HB_COLORS.textPrimary },
  time: { fontSize: 15, lineHeight: 22, color: HB_COLORS.textPrimary, fontVariant: ["tabular-nums"] },
  strong: { fontWeight: "700" },
});
