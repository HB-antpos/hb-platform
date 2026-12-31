import { MaterialCommunityIcons } from "@expo/vector-icons";
import { ScrollView, Text, View } from "react-native";

import { dailyCloseText, type DailyCloseLocale } from "./daily-close-copy";
import {
  businessDateParts,
  money,
  savedTimeText,
  varianceText,
} from "./daily-close-format";
import type { DailyCloseChange, DailyCloseDay } from "./daily-close-history";
import type { DailyCloseState } from "./daily-close-presenter";

import type { DailyCloseSummary } from "@/core/contracts";
import { PosPill } from "@/ui/controls/pos-pill";
import { PosPressable } from "@/ui/controls/pos-pressable";
import {
  createPosStyles,
  posColors,
  posRadius,
  usePosThemeVersion,
} from "@/ui/theme";

type DailyCloseDayListProps = Readonly<{
  days: Readonly<{ today: DailyCloseDay; earlier: readonly DailyCloseDay[] }>;
  disabled: boolean;
  locale: DailyCloseLocale;
  /** 窄屏收窄一档，把宽度让给点钞和键盘。 */
  narrow: boolean;
  onSelect(businessDate: string): void;
  recentStatus: DailyCloseState["recentStatus"];
  selectedDate: string;
  /** 今天那份日结之后有没有变化；今天还没日结或还没读到时为 null。 */
  todayChange: DailyCloseChange | null;
  todaySummary: DailyCloseSummary | null;
}>;

/** 左侧日结记录：一个营业日一行，今天单独一组，点一行即打开那天。 */
export function DailyCloseDayList({
  days,
  disabled,
  locale,
  narrow,
  onSelect,
  recentStatus,
  selectedDate,
  todayChange,
  todaySummary,
}: DailyCloseDayListProps) {
  usePosThemeVersion();
  const todayTagText = todayTag({
    change: todayChange,
    closed: days.today.latest !== null,
    known: todaySummary !== null || recentStatus === "ready",
    locale,
  });
  return (
    <View
      style={[styles.panel, narrow && styles.panelNarrow]}
      testID="daily-close-day-list"
    >
      <View style={styles.header}>
        <Text numberOfLines={1} style={styles.title}>
          {dailyCloseText(locale, "list.title")}
        </Text>
        <Text numberOfLines={1} style={styles.scope}>
          {dailyCloseText(locale, "list.scope")}
        </Text>
      </View>
      <ScrollView contentContainerStyle={styles.rows} style={styles.scroll}>
        <GroupLabel
          amounts={days.today.latest !== null && todayTagText === null}
          label={dailyCloseText(locale, "list.today")}
          locale={locale}
        />
        <DayRow
          day={days.today}
          disabled={disabled}
          locale={locale}
          onSelect={onSelect}
          selected={days.today.businessDate === selectedDate}
          tag={todayTagText}
          todaySummary={todaySummary}
        />
        <GroupLabel
          amounts={days.earlier.length > 0}
          label={dailyCloseText(locale, "list.earlier")}
          locale={locale}
        />
        {days.earlier.map((day) => (
          <DayRow
            day={day}
            disabled={disabled}
            key={day.businessDate}
            locale={locale}
            onSelect={onSelect}
            selected={day.businessDate === selectedDate}
            tag={null}
            todaySummary={null}
          />
        ))}
        {recentStatus === "ready" && days.earlier.length > 0 ? null : (
          <EarlierNotice locale={locale} recentStatus={recentStatus} />
        )}
      </ScrollView>
    </View>
  );
}

/**
 * 组名；右侧的「实点」是下面各行金额的列名。
 * 不逐行写：英文的日期、星期、Counted 和金额放不进一行，会把星期截掉。
 */
function GroupLabel({
  amounts,
  label,
  locale,
}: Readonly<{ amounts: boolean; label: string; locale: DailyCloseLocale }>) {
  usePosThemeVersion();
  return (
    <View style={styles.groupHeader}>
      <Text style={styles.groupLabel}>{label}</Text>
      {amounts ? (
        <Text style={styles.groupLabel}>
          {dailyCloseText(locale, "list.counted")}
        </Text>
      ) : null}
    </View>
  );
}

function todayTag(input: {
  change: DailyCloseChange | null;
  closed: boolean;
  known: boolean;
  locale: DailyCloseLocale;
}): string | null {
  const { change, closed, known, locale } = input;
  if (!closed) return known ? dailyCloseText(locale, "list.notClosed") : null;
  if (change?.kind === "sales") return dailyCloseText(locale, "list.newSales");
  if (change?.kind === "cash-movement") {
    return dailyCloseText(locale, "list.newMovement");
  }
  return null;
}

function DayRow({
  day,
  disabled,
  locale,
  onSelect,
  selected,
  tag,
  todaySummary,
}: Readonly<{
  day: DailyCloseDay;
  disabled: boolean;
  locale: DailyCloseLocale;
  onSelect(businessDate: string): void;
  selected: boolean;
  /** 有标签时标签占金额的位置：还没日结 / 有新交易比实点金额更要紧。 */
  tag: string | null;
  todaySummary: DailyCloseSummary | null;
}>) {
  usePosThemeVersion();
  const { latest } = day;
  const date = businessDateParts(day.businessDate, locale);
  return (
    <PosPressable
      accessibilityRole="button"
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={() => onSelect(day.businessDate)}
      style={[styles.row, selected && styles.rowSelected]}
      testID={`daily-close-day-${day.businessDate}`}
    >
      <View style={styles.line}>
        <Text numberOfLines={1} style={styles.date}>
          {date.day} <Text style={styles.weekday}>{date.weekday}</Text>
        </Text>
        {tag ? (
          <PosPill
            label={tag}
            style={styles.tag}
            testID={`daily-close-day-tag-${day.businessDate}`}
            tone="warning"
          />
        ) : latest ? (
          <Text numberOfLines={1} style={styles.amount}>
            {money(latest.countedCashCents)}
          </Text>
        ) : null}
      </View>
      {latest ? (
        <View style={styles.line}>
          <Text numberOfLines={1} style={styles.meta}>
            {savedTimeText(latest, locale)} · {latest.savedCashierName}
          </Text>
          {/* 份数单独一格不参与压缩：名字长时截名字，不能截掉「共 2 份」。 */}
          {day.archiveCount !== null && day.archiveCount > 1 ? (
            <Text numberOfLines={1} style={styles.copies}>
              {dailyCloseText(locale, "list.copies", {
                count: day.archiveCount,
              })}
            </Text>
          ) : null}
          <Text
            numberOfLines={1}
            style={[
              styles.variance,
              latest.varianceCents === 0 ? styles.balanced : styles.different,
            ]}
          >
            {varianceText(locale, latest.varianceCents)}
          </Text>
        </View>
      ) : todaySummary ? (
        <View style={styles.line}>
          <Text numberOfLines={1} style={styles.meta}>
            {dailyCloseText(locale, "list.orders", {
              count: todaySummary.orderCount,
            })}
          </Text>
          <Text numberOfLines={1} style={styles.expected}>
            {dailyCloseText(locale, "list.expected", {
              amount: money(todaySummary.expectedCashCents),
            })}
          </Text>
        </View>
      ) : null}
    </PosPressable>
  );
}

function EarlierNotice({
  locale,
  recentStatus,
}: Readonly<{
  locale: DailyCloseLocale;
  recentStatus: DailyCloseState["recentStatus"];
}>) {
  usePosThemeVersion();
  return (
    <View
      style={styles.notice}
      testID={`daily-close-earlier-${recentStatus === "ready" ? "empty" : recentStatus}`}
    >
      {recentStatus === "loading" ? null : (
        <MaterialCommunityIcons
          accessible={false}
          color={posColors.mutedInk}
          name={
            recentStatus === "failed" ? "alert-circle-outline" : "calendar-blank"
          }
          size={28}
        />
      )}
      <Text style={styles.noticeText}>
        {dailyCloseText(
          locale,
          recentStatus === "loading"
            ? "list.loading"
            : recentStatus === "failed"
              ? "list.failed"
              : "list.empty",
        )}
      </Text>
    </View>
  );
}

const styles = createPosStyles((colors) => ({
  amount: {
    color: colors.ink,
    flexShrink: 0,
    fontSize: 17,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
  },
  balanced: {
    color: colors.green,
  },
  copies: {
    color: colors.ink,
    flexShrink: 0,
    fontSize: 13,
    fontWeight: "800",
  },
  date: {
    color: colors.ink,
    flex: 1,
    fontSize: 17,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
    minWidth: 0,
  },
  different: {
    color: colors.red,
  },
  expected: {
    color: colors.mutedInk,
    flexShrink: 0,
    fontSize: 13,
    fontVariant: ["tabular-nums"],
    fontWeight: "700",
  },
  groupHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 4,
    paddingLeft: 4,
    // 与下面各行金额的右边对齐。
    paddingRight: 14,
  },
  groupLabel: {
    color: colors.mutedInk,
    fontSize: 12.5,
    fontWeight: "800",
  },
  header: {
    alignItems: "baseline",
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between",
    paddingHorizontal: 4,
  },
  line: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between",
  },
  meta: {
    color: colors.mutedInk,
    flex: 1,
    fontSize: 13,
    fontVariant: ["tabular-nums"],
    fontWeight: "700",
    minWidth: 0,
  },
  notice: {
    alignItems: "center",
    borderColor: colors.border,
    borderRadius: posRadius.medium,
    borderStyle: "dashed",
    borderWidth: 1,
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 22,
  },
  noticeText: {
    color: colors.mutedInk,
    fontSize: 14,
    fontWeight: "700",
    lineHeight: 20,
    textAlign: "center",
  },
  panel: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.large,
    borderWidth: 1,
    gap: 6,
    minHeight: 0,
    paddingBottom: 6,
    paddingHorizontal: 10,
    paddingTop: 12,
    width: 300,
  },
  panelNarrow: {
    width: 272,
  },
  row: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.medium,
    borderWidth: 1.5,
    gap: 3,
    justifyContent: "center",
    minHeight: 64,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  rowSelected: {
    backgroundColor: colors.selectedSurface,
    borderColor: colors.accent,
    borderWidth: 2,
  },
  rows: {
    gap: 7,
    paddingBottom: 6,
  },
  scope: {
    color: colors.mutedInk,
    fontSize: 13,
    fontWeight: "700",
  },
  scroll: {
    flex: 1,
  },
  tag: {
    alignSelf: "center",
  },
  title: {
    color: colors.ink,
    flexShrink: 1,
    fontSize: 19,
    fontWeight: "900",
  },
  variance: {
    flexShrink: 0,
    fontSize: 13,
    fontVariant: ["tabular-nums"],
    fontWeight: "800",
  },
  weekday: {
    color: colors.mutedInk,
    fontSize: 14,
    fontWeight: "700",
  },
}));
