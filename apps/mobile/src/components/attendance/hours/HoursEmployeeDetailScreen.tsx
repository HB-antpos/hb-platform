// 工时统计·单人明细（设计图 B）：页头头像 + 姓名 + 类型，右侧 1 周 / 2 周；四个汇总格；按周分组每天一行。
// 数据与列表页同一个接口、同一份缓存（全店结果里取这个人），所以从列表点进来不会再等一次。
// 拆成路由外壳 HoursEmployeeDetailScreen（参数、守卫）与只收 props 的 HoursEmployeeDetailContent。
import { useCallback, useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { Snackbar, Text } from "react-native-paper";
import {
  addDays,
  formatHours,
  formatShortDate,
  groupDaysByWeek,
  localToday,
  periodStartForWeeksSwitch,
  weekendHoursOf,
} from "@/modules/attendance/payroll-hours";
import { getPayrollHours, payrollHoursQueryKey } from "@/modules/attendance/payroll-hours-api";
import type { PayrollHoursDay, PayrollHoursQuery } from "@/modules/attendance/payroll-hours-types";
import {
  getLatenessReport,
  getWeeklyMakeups,
  latenessQueryKey,
  weeklyMakeupQueryKey,
} from "@/modules/attendance/work-time-review-api";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { useAuthStore } from "@/store/auth-store";
import { HoursDayRow } from "./HoursDayRow";
import { employeeBadges } from "./HoursEmployeeCard";
import { firstParam, parseWeeksParam } from "./hours-params";
import {
  HOURS_COLORS,
  HoursAlertBar,
  HoursAvatar,
  HoursBadge,
  HoursCard,
  HoursError,
  HoursFrame,
  HoursLoading,
  HoursMessage,
  HoursTitle,
  MONO,
  SummaryTiles,
  WeeksSegment,
} from "./hours-ui";
import { useHoursGuard } from "./use-hours-guard";
import { LatenessRecordsSheet } from "../work-time/LatenessRecordsSheet";
import { useRestoreWorkTime } from "../work-time/use-restore-work-time";
import { WeeklyMakeupSheet } from "../work-time/WeeklyMakeupSheet";

/** 路由外壳：/(shell)/attendance-hours-detail?storeCode&userGuid&periodStart&weeks */
export function HoursEmployeeDetailScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ storeCode?: string; userGuid?: string; periodStart?: string; weeks?: string }>();
  const { t } = useAppTranslation(["attendanceHours", "common"]);
  const viewerGuid = useAuthStore((state) => state.user?.userGUID);
  const canReviewAttendance = useAuthStore((state) => state.access.canReviewAttendance);
  const canAdjustPunch = useAuthStore((state) => state.access.canAdjustAttendancePunch);
  const blocked = useHoursGuard();
  const goBack = () => (router.canGoBack() ? router.back() : router.replace("/(shell)/attendance-hours"));
  const storeCode = firstParam(params.storeCode);
  const userGuid = firstParam(params.userGuid);
  if (blocked) return <HoursMessage message={blocked} backLabel={t("common:actions.back")} onBack={goBack} />;
  if (!storeCode || !userGuid) return <HoursMessage message={t("messages.employeeMissing")} backLabel={t("common:actions.back")} onBack={goBack} />;
  return (
    <HoursEmployeeDetailContent
      key={`${viewerGuid ?? ""}:${storeCode}:${userGuid}`}
      storeCode={storeCode}
      userGuid={userGuid}
      initialPeriodStart={firstParam(params.periodStart)}
      initialWeeks={parseWeeksParam(params.weeks) ?? 1}
      onBack={goBack}
      canRestoreWorkTime={canReviewAttendance && canAdjustPunch}
      // 创建加班与审核考勤同一权限：没有时不传，行上只有标签、点不进去。
      onOpenOvertime={
        canReviewAttendance
          ? ({ date, scheduleGuids, storeName }) => {
              const store = { storeCode, ...(storeName ? { storeName } : {}) };
              // 同一天有多个班可处理时先选班次。
              if (scheduleGuids.length === 1) {
                router.push({ pathname: "/(shell)/attendance-overtime", params: { ...store, scheduleGuid: scheduleGuids[0] } });
              } else {
                router.push({ pathname: "/(shell)/attendance-overtime-shifts", params: { ...store, userGuid, date } });
              }
            }
          : undefined
      }
    />
  );
}

export interface HoursEmployeeDetailContentProps {
  storeCode: string;
  userGuid: string;
  /** 列表页当前期的起点；不传 = 后端取当前期。 */
  initialPeriodStart?: string;
  /** 默认沿用列表页的周数。 */
  initialWeeks?: 1 | 2;
  onBack: () => void;
  onOpenOvertime?: (target: { date: string; scheduleGuids: string[]; storeName?: string }) => void;
  /** 能把改过的计入工时恢复按打卡计算、把补工时重新打开（后端要求审核 + 修改两个权限）。 */
  canRestoreWorkTime?: boolean;
  /** 「今天」，只影响 2 周切回 1 周时看哪一周；预览截图时可固定。 */
  today?: string;
}

export function HoursEmployeeDetailContent({
  storeCode,
  userGuid,
  initialPeriodStart,
  initialWeeks = 1,
  onBack,
  onOpenOvertime,
  canRestoreWorkTime = false,
  today = localToday(),
}: HoursEmployeeDetailContentProps) {
  const { t, language } = useAppTranslation(["attendanceHours", "attendance", "common"]);
  const [weeks, setWeeks] = useState<1 | 2>(initialWeeks);
  const [periodStart, setPeriodStart] = useState<string | undefined>(initialPeriodStart);
  const [manualRefreshing, setManualRefreshing] = useState(false);

  const query: PayrollHoursQuery = { storeCode, periodStart, weeks };
  const hours = useQuery({
    queryKey: payrollHoursQueryKey(query),
    queryFn: () => getPayrollHours(query),
    placeholderData: keepPreviousData,
  });
  const report = hours.data;
  const employee = report?.employees.find((item) => item.userGuid.toLowerCase() === userGuid.toLowerCase());

  // 每人的整周补工时和迟到早退次数是附加信息：取不到就不显示，不影响工时。
  const scope = { storeCode, userGuid };
  const periodStartDate = report?.periodStart ?? "";
  const makeups = useQuery({
    queryKey: weeklyMakeupQueryKey(periodStartDate, weeks, scope),
    queryFn: () => getWeeklyMakeups(periodStartDate, weeks, scope),
    enabled: Boolean(periodStartDate),
    retry: false,
  });
  // 除了眼前这一期再往前看 3 周，评判时能看出是不是经常。
  const latenessScope = periodStartDate
    ? { ...scope, fromDate: addDays(periodStartDate, -21), toDate: addDays(periodStartDate, weeks * 7 - 1) }
    : scope;
  const lateness = useQuery({
    queryKey: latenessQueryKey(latenessScope),
    queryFn: () => getLatenessReport(latenessScope),
    enabled: Boolean(periodStartDate),
    retry: false,
  });
  const [makeupWeekStart, setMakeupWeekStart] = useState<string>();
  const [showLateness, setShowLateness] = useState(false);
  const [message, setMessage] = useState("");
  // 提示条在弹层下面，先收起补工时弹层再提示。
  const restore = useRestoreWorkTime((text) => { setMakeupWeekStart(undefined); setMessage(text); });
  const { confirmSchedule } = restore;
  const restoreWorkTime = useCallback((scheduleGuid: string) => confirmSchedule(scheduleGuid), [confirmSchedule]);

  const storeName = report?.storeName;
  const openOvertime = useCallback(
    (day: PayrollHoursDay, scheduleGuids: string[]) => onOpenOvertime?.({ date: day.date, scheduleGuids, storeName }),
    [onOpenOvertime, storeName],
  );

  const changeWeeks = (next: 1 | 2) => {
    if (next === weeks) return;
    if (report) setPeriodStart(periodStartForWeeksSwitch({ periodStart: report.periodStart, fromWeeks: report.weeks, toWeeks: next, today }));
    setWeeks(next);
  };
  const onRefresh = async () => {
    setManualRefreshing(true);
    try {
      await hours.refetch();
    } finally {
      setManualRefreshing(false);
    }
  };

  const middle = employee ? (
    <>
      <HoursAvatar name={employee.name} seed={employee.userGuid} size={30} />
      <Text variant="titleMedium" style={styles.name} numberOfLines={1}>
        {employee.name}
      </Text>
      {employeeBadges(employee, t)
        .filter((badge) => badge.key !== "multi")
        .map((badge) => (
          <HoursBadge key={badge.key} label={badge.label} tone={badge.tone} />
        ))}
    </>
  ) : (
    <HoursTitle title={t("title")} />
  );

  return (
    <HoursFrame
      onBack={onBack}
      middle={middle}
      right={
        <WeeksSegment
          value={weeks}
          onChange={changeWeeks}
          labels={{ one: t("period.oneWeek"), two: t("period.twoWeeks") }}
          accessibilityLabel={t("period.weeksSwitch")}
        />
      }
    >
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={manualRefreshing} onRefresh={() => void onRefresh()} />}
        showsVerticalScrollIndicator={false}
      >
        {!report ? (
          hours.isError ? (
            <HoursError title={t("messages.loadFailed")} retryLabel={t("messages.retry")} onRetry={() => void hours.refetch()} />
          ) : (
            <HoursLoading />
          )
        ) : !employee ? (
          <HoursCard>
            <Text style={styles.emptyText}>{t("messages.employeeMissing")}</Text>
          </HoursCard>
        ) : (
          <View style={styles.body}>
            <SummaryTiles
              items={[
                { label: t("summary.paid"), value: formatHours(employee.totalHours) },
                {
                  label: t("summary.weekendPublic"),
                  value: `${formatHours(weekendHoursOf(employee.byTier))} / ${formatHours(employee.byTier.publicHoliday)}`,
                  color: HOURS_COLORS.tierText,
                },
                { label: t("summary.paidLeave"), value: formatHours(employee.leaveHours) },
                {
                  label: t("summary.pending"),
                  value: String(employee.pendingCount),
                  color: employee.pendingCount > 0 ? HB_COLORS.danger : undefined,
                },
              ]}
            />
            {hours.isError ? (
              <HoursAlertBar tone="warning" icon="wifi-off" text={t("messages.loadFailed")} action={{ label: t("messages.retry"), onPress: () => void hours.refetch() }} />
            ) : null}
            {lateness.data ? (
              <Pressable accessibilityRole="button" style={styles.linkRow} onPress={() => setShowLateness(true)}>
                <Text style={styles.linkTitle}>{t("attendance:lateness.title")}</Text>
                <MaterialCommunityIcons name="chevron-right" size={18} color={HB_COLORS.textSecondary} />
              </Pressable>
            ) : null}
            {groupDaysByWeek(employee.days, report.periodStart, report.weeks).map((group) => {
              const makeup = makeups.data?.find((week) => week.weekStart === group.start);
              const habit = lateness.data?.weeks.find((week) => week.weekStart === group.start);
              return (
              <View key={group.start} style={styles.week}>
                <View style={styles.weekHeader}>
                  <Text style={[styles.weekTitle, MONO]} numberOfLines={1}>
                    {t("detail.weekTitle", {
                      week: group.weekNumber,
                      from: formatShortDate(group.start, language),
                      to: formatShortDate(group.end, language),
                    })}
                  </Text>
                  <Text style={[styles.weekTotal, MONO]}>{t("summary.hours", { value: formatHours(group.totalHours) })}</Text>
                </View>
                {habit?.isFrequentMinorLate || habit?.isFrequentMinorEarlyLeave ? (
                  <View style={styles.badges}>
                    {habit.isFrequentMinorLate ? <HoursBadge label={t("attendance:lateness.frequentLate")} tone="pink" /> : null}
                    {habit.isFrequentMinorEarlyLeave ? <HoursBadge label={t("attendance:lateness.frequentEarlyLeave")} tone="pink" /> : null}
                  </View>
                ) : null}
                {makeup && makeup.shortMinutes > 0 ? (
                  <Pressable accessibilityRole="button" style={styles.linkRow} onPress={() => setMakeupWeekStart(group.start)}>
                    <View style={styles.linkBody}>
                      <Text style={styles.linkTitle}>
                        {`${t("attendance:weeklyMakeup.pastTitle")} · ${t(`attendance:weeklyMakeup.status.${makeup.status}`, makeup.status)}`}
                      </Text>
                      <Text style={[styles.linkText, MONO]}>
                        {t("attendance:weeklyMakeup.weekLine", { short: makeup.shortMinutes, available: makeup.availableMinutes })}
                      </Text>
                    </View>
                    <MaterialCommunityIcons name="chevron-right" size={18} color={HB_COLORS.textSecondary} />
                  </Pressable>
                ) : null}
                {group.days.map((day) => (
                  <HoursDayRow
                    key={day.date}
                    day={day}
                    onOpenOvertime={onOpenOvertime ? openOvertime : undefined}
                    onRestoreWorkTime={canRestoreWorkTime ? restoreWorkTime : undefined}
                  />
                ))}
              </View>
              );
            })}
          </View>
        )}
      </ScrollView>
      {makeupWeekStart ? (
        <WeeklyMakeupSheet
          weekStart={makeupWeekStart}
          title={t("attendance:weeklyMakeup.pastTitle")}
          scope={scope}
          isReopening={restore.isPending}
          onReopen={canRestoreWorkTime ? restore.confirmMakeup : undefined}
          onDismiss={() => setMakeupWeekStart(undefined)}
        />
      ) : null}
      {showLateness ? (
        <LatenessRecordsSheet scope={latenessScope} employeeName={employee?.name} onDismiss={() => setShowLateness(false)} />
      ) : null}
      <Snackbar visible={message !== ""} onDismiss={() => setMessage("")}>{message}</Snackbar>
    </HoursFrame>
  );
}

const styles = StyleSheet.create({
  content: { padding: HB_SPACING.sm, paddingBottom: HB_SPACING.xl },
  name: { fontWeight: "700", color: HB_COLORS.textPrimary, flexShrink: 1 },
  body: { gap: 12 },
  emptyText: { fontSize: 13, color: HB_COLORS.textSecondary, textAlign: "center", paddingVertical: HB_SPACING.md },
  week: { gap: 6 },
  badges: { flexDirection: "row", flexWrap: "wrap", gap: 4 },
  linkRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: HB_COLORS.outlineMuted,
    backgroundColor: HOURS_COLORS.card,
  },
  linkBody: { flex: 1, gap: 2 },
  linkTitle: { fontSize: 13.5, fontWeight: "600", color: HB_COLORS.textPrimary },
  linkText: { fontSize: 12.5, color: HB_COLORS.textSecondary },
  weekHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 2, gap: 8 },
  weekTitle: { flex: 1, fontSize: 13, fontWeight: "600", color: HB_COLORS.textSecondary },
  weekTotal: { fontSize: 13, fontWeight: "600", color: HB_COLORS.textSecondary },
});
