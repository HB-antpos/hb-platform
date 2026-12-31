import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";
import {
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
  type ListViewToken,
} from "react-native";
import { runAfterInteractions } from "@/shared/utils/run-after-interactions";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ActivityIndicator,
  Button,
  Icon,
  IconButton,
  Modal,
  Portal,
  SegmentedButtons,
  Text,
  TextInput,
} from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WheelDateField } from "@/components/ui/date-wheel/DateWheelSheets";
import { fetchProductReportStoreOptions } from "@/modules/product-report/api";
import {
  BranchRevenueRow,
  DailyRevenueRow,
  HourlyRevenueRow,
  type BranchHourlyRevenueRow,
  type ExecutiveBranchPerformanceSnapshot,
  type RevenueDetailSnapshot,
  fetchBranchDailyPerformance,
  fetchExecutiveBranchPerformance,
  fetchExecutiveHourlyTraffic,
  fetchExecutiveHourlyTrafficByBranch,
} from "@/modules/reports/api";
import { CumulativeRevenueCard } from "@/modules/reports/CumulativeRevenueCard";
import { CumulativeRevenueChart } from "@/modules/reports/CumulativeRevenueChart";
import {
  FULL_DAY_CUTOFF_HOUR,
  alignBranchRowsToCutoff,
  buildCumulativeChartModel,
  buildHourlyDetailRows,
  buildHourlySeries,
  formatHourLabel,
  getCumulativeTotals,
  getDisplayCutoffHour,
  groupHourlySeriesByBranch,
  resolveDefaultCutoff,
  resolveEffectiveCutoff,
  type HourlyDetailView,
} from "@/modules/reports/hourly-cumulative";
import { useStatisticsFreshnessQuery } from "@/modules/reports/statistics-freshness";
import {
  buildStoreTimeZoneMap,
  formatClockTimeAtOffset,
  getBranchOffsetMinutes,
  getBranchShiftHours,
  getCutoffClockAnchorUtc,
  resolveCutoffClock,
  shiftBranchHourlyRows,
  toBranchClockHour,
} from "@/modules/reports/store-cutoff-clock";
import {
  RevenuePeriod,
  RevenuePeriodMode,
  getCompareRevenuePeriod,
  getDefaultRevenuePeriod,
  getLastMonthRevenuePeriod,
  getLastWeekRevenuePeriod,
  getNextRevenuePeriod,
  parseDateKey,
  getPreviousRevenuePeriod,
  getYesterdayRevenuePeriod,
  getRevenueDateBounds,
  getRevenuePeriodForDate,
  isRevenuePeriodAvailable,
  refreshRevenueDateSelection,
} from "@/modules/reports/periods";
import { HolidayAlignRow, useHolidayCompareText } from "@/modules/reports/HolidayAlignRow";
import { getHolidayAlignment, getPairedCompareDate } from "@/modules/reports/holiday-alignment";
import { formatMoney, formatWholeMoney } from "@/modules/reports/format";
import { GROWTH_COLORS, formatGrowthRate, getGrowthTone } from "@/modules/reports/growth-rate";
import { GrowthPill, REPORT_UI, RankBadge } from "@/modules/reports/report-card-parts";
import { REPORT_QUERY_OPTIONS } from "@/modules/reports/report-config";
import {
  ReportLoadPerformanceTimer,
  ReportLoadVisibilityGate,
  discardReportNavigationStart,
  hasUsableSuccessfulReportCache,
  recordReportLoadPerformance,
  type ReportLoadCacheState,
  type ReportLoadPerformanceMeasurement,
} from "@/modules/reports/report-load-performance";
import {
  createReportSnapshotKey,
  formatReportSnapshotTime,
  getCompleteReportSnapshot,
  getReportSnapshotDisplay,
  isReportScopeValid,
  saveCompleteReportSnapshot,
  type CompleteReportSnapshot,
} from "@/modules/reports/report-snapshot";
import {
  getCashierEnabledStoreCodes,
  getCashierScopedBranchCodes,
} from "@/modules/reports/cashier-enabled-store-scope";
import {
  getStoreSelectionLabel,
  isSameStoreSelection,
  isStoreSelected,
  normalizeStoreSelection,
  toggleStoreSelection,
} from "@/modules/reports/store-selection";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { useAuthStore } from "@/store/auth-store";

type Drilldown =
  | { type: "hourly"; branch: BranchRevenueRow }
  | { type: "daily"; branch: BranchRevenueRow };

type DetailRow = HourlyRevenueRow | DailyRevenueRow;

type HourlyDetailMode = "cumulative" | "perHour";

// 空明细用稳定引用，避免下游 useMemo 每次渲染都重算。
const EMPTY_DETAIL_ROWS: DetailRow[] = [];

function isHourlyDetailView(row: DetailRow): row is HourlyDetailView {
  return "status" in row;
}

interface RevenueReportScreenProps {
  embedded?: boolean;
  onRefreshFreshness?: () => Promise<unknown>;
  onRefreshReport?: () => Promise<unknown>;
  freshnessLabel?: string;
  reportNavigationActionId?: number | null;
  /** 「按节日对比同期」开关，两个报告页签共用，状态由报表中心持有。 */
  holidayAligned: boolean;
  onHolidayAlignedChange: (value: boolean) => void;
}

interface RevenueSummary {
  revenue: number;
  /** 同期仍在补算时为 null，汇总卡显示“—”而不是按 0 算出“新增”。 */
  compareRevenue: number | null;
  transactions: number;
  compareTransactions: number | null;
  averageTransaction: number;
  compareAverageTransaction: number | null;
}

// 分店排行改成卡片行后不再有列标题哨兵条目：每条数据自带「同期 / 客单数 / 客单价」标签。
type SummaryListItem = { type: "branch"; row: BranchRevenueRow; rank: number };

/** 日 / 周打开开关后的节日同期；月视图不按节日对齐，始终返回 null。 */
function getRevenueHolidayAlignment(period: RevenuePeriod, holidayAligned: boolean) {
  return holidayAligned && period.mode !== "month" ? getHolidayAlignment(period, period.mode) : null;
}

function buildQuery(period: RevenuePeriod, branchCodes: readonly string[], holidayAligned: boolean) {
  const compareMode =
    period.mode === "day"
      ? "lastYearSameWeekday"
      : period.mode === "week"
        ? "lastYearIsoWeek"
        : "lastYearSameMonth";
  const comparePeriod =
    getRevenueHolidayAlignment(period, holidayAligned) ?? getCompareRevenuePeriod(period, compareMode);
  return {
    startDate: period.startDate,
    endDate: period.endDate,
    compareStartDate: comparePeriod.startDate,
    compareEndDate: comparePeriod.endDate,
    compareMode: period.mode === "month" ? "ByDate" as const : "ByWeek" as const,
    branchCodes: [...branchCodes],
  };
}

function getPeriodLabel(period: RevenuePeriod) {
  return period.startDate === period.endDate
    ? period.startDate
    : `${period.startDate} - ${period.endDate}`;
}

function isDailyRow(row: DetailRow): row is DailyRevenueRow {
  return "date" in row;
}

function getDetailDateParts(value: string) {
  try {
    const date = parseDateKey(value);
    return { dateLabel: value, weekday: date.getDay() };
  } catch {
    return { dateLabel: value, weekday: null };
  }
}

function formatCount(value: number) {
  return Math.round(value).toLocaleString("en-AU");
}

function formatOptionalWholeMoney(value: number | null | undefined) {
  return value == null ? "—" : formatWholeMoney(value);
}

function buildRevenueSummary(rows: BranchRevenueRow[]): RevenueSummary | null {
  if (rows.length === 0) {
    return null;
  }

  const totals = rows.reduce(
    (sum, row) => ({
      revenue: sum.revenue + row.revenue,
      compareRevenue: sum.compareRevenue + row.compareRevenue,
      transactions: sum.transactions + row.transactions,
      compareTransactions: sum.compareTransactions + row.compareTransactions,
    }),
    { revenue: 0, compareRevenue: 0, transactions: 0, compareTransactions: 0 }
  );

  const averageTransaction = totals.transactions > 0 ? totals.revenue / totals.transactions : 0;
  // 任一分店同期未知时同期合计不可信，整组同期置空，避免把部分同期当成全部。
  if (rows.some((row) => row.compareUnavailable)) {
    return {
      revenue: totals.revenue,
      compareRevenue: null,
      transactions: totals.transactions,
      compareTransactions: null,
      averageTransaction,
      compareAverageTransaction: null,
    };
  }

  return {
    ...totals,
    // 汇总客单价必须用汇总营业额/客单数计算，不能平均各分店客单价。
    averageTransaction,
    compareAverageTransaction:
      totals.compareTransactions > 0 ? totals.compareRevenue / totals.compareTransactions : 0,
  };
}

function formatOrdinal(index: number) {
  return String(index + 1).padStart(2, "0");
}

function TableText({
  children,
  style,
  numeric,
  noTruncate = false,
  lines = 1,
}: {
  children: string;
  style?: object;
  numeric?: boolean;
  noTruncate?: boolean;
  lines?: number;
}) {
  return (
    <Text
      variant="bodySmall"
      numberOfLines={noTruncate || numeric ? undefined : lines}
      selectable
      style={[styles.tableCellText, numeric ? styles.numericText : null, style]}
    >
      {children}
    </Text>
  );
}

function DetailPeriodText({
  item,
  getWeekdayLabel,
}: {
  item: DetailRow;
  getWeekdayLabel: (weekday: number) => string;
}) {
  if (!isDailyRow(item)) {
    return <TableText style={styles.strongText}>{item.label}</TableText>;
  }

  const label = getDetailDateParts(item.date);
  return (
    <Text
      variant="bodySmall"
      numberOfLines={2}
      selectable
      style={[styles.tableCellText, styles.strongText]}
    >
      {label.dateLabel}
      {label.weekday !== null ? (
        <Text style={styles.weekdayText}>{`\n${getWeekdayLabel(label.weekday)}`}</Text>
      ) : null}
    </Text>
  );
}

function RevenueSummaryCard({
  title,
  caption,
  summary,
}: {
  title: string;
  caption?: string;
  summary: RevenueSummary | null;
}) {
  const { t } = useAppTranslation("common");
  const metrics = [
    {
      key: "revenue",
      label: t("reports.metrics.revenue"),
      current: summary?.revenue,
      compare: summary?.compareRevenue,
      format: formatOptionalWholeMoney,
    },
    {
      key: "transactions",
      label: t("reports.metrics.transactions"),
      current: summary?.transactions,
      compare: summary?.compareTransactions,
      format: (value: number | null | undefined) =>
        value == null ? "—" : formatCount(value),
    },
    {
      key: "averageTransaction",
      label: t("reports.metrics.averageTransaction"),
      current: summary?.averageTransaction,
      compare: summary?.compareAverageTransaction,
      format: (value: number | null | undefined) =>
        value == null ? "—" : formatMoney(value),
    },
  ] as const;
  const growthNewLabel = t("reports.metrics.newGrowth");

  return (
    <View style={styles.summaryCard}>
      <View style={styles.cardTitleRow}>
        <Text variant="titleMedium" style={styles.sectionTitle}>
          {title}
        </Text>
        {caption ? (
          <Text variant="bodySmall" style={styles.muted}>
            {caption}
          </Text>
        ) : null}
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator
        contentContainerStyle={styles.summaryGridContent}
      >
        <View style={styles.summaryGrid}>
        <View style={styles.summaryRow}>
          <View style={styles.summaryLabelColumn} />
          {metrics.map((metric) => (
            <View key={metric.key} style={styles.summaryMetricColumn}>
              <TableText numeric style={styles.headerText}>{metric.label}</TableText>
            </View>
          ))}
        </View>
        <View style={styles.summaryRow}>
          <View style={styles.summaryLabelColumn}>
            <TableText style={styles.strongText}>{t("reports.metrics.current")}</TableText>
          </View>
          {metrics.map((metric) => (
            <View key={metric.key} style={styles.summaryMetricColumn}>
              <TableText numeric style={styles.summaryValue}>{metric.format(metric.current)}</TableText>
            </View>
          ))}
        </View>
        <View style={styles.summaryRow}>
          <View style={styles.summaryLabelColumn}>
            <TableText style={styles.muted}>{t("reports.metrics.compare")}</TableText>
          </View>
          {metrics.map((metric) => (
            <View key={metric.key} style={styles.summaryMetricColumn}>
              <TableText numeric style={styles.muted}>{metric.format(metric.compare)}</TableText>
            </View>
          ))}
        </View>
        <View style={[styles.summaryRow, styles.summaryLastRow]}>
          <View style={styles.summaryLabelColumn}>
            <TableText style={styles.positiveText}>{t("reports.metrics.growthRate")}</TableText>
          </View>
          {metrics.map((metric) => {
            if (metric.current == null || metric.compare == null) {
              return (
                <View key={metric.key} style={styles.summaryMetricColumn}>
                  <TableText numeric style={styles.muted}>—</TableText>
                </View>
              );
            }
            const tone = getGrowthTone(metric.current, metric.compare);
            return (
              <View key={metric.key} style={styles.summaryMetricColumn}>
                <TableText numeric style={[styles.strongText, { color: GROWTH_COLORS[tone] }]}>
                  {formatGrowthRate(metric.current, metric.compare, growthNewLabel)}
                </TableText>
              </View>
            );
          })}
        </View>
        </View>
      </ScrollView>
    </View>
  );
}

/** 日 / 周 / 月 紧凑分段：约 130pt 宽，给右侧分店选择留出空间（Paper SegmentedButtons 每段最小 76pt）。 */
function PeriodSegment({
  value,
  options,
  onChange,
}: {
  value: RevenuePeriodMode;
  options: readonly { value: RevenuePeriodMode; label: string }[];
  onChange: (value: RevenuePeriodMode) => void;
}) {
  return (
    <View style={styles.periodSegment} accessibilityRole="radiogroup">
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected }}
            hitSlop={{ top: 4, bottom: 4 }}
            onPress={() => onChange(option.value)}
            style={[styles.periodSegmentItem, selected ? styles.periodSegmentItemOn : null]}
          >
            <Text style={[styles.periodSegmentText, selected ? styles.periodSegmentTextOn : null]}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** 客单数 / 客单价小格：标题行右侧是增长率文字，下方是本期值与同期值；同期未知时一律「—」。 */
function RevenueKpiTile({
  label,
  current,
  compare,
  formatValue,
  growthNewLabel,
  compareLabel,
}: {
  label: string;
  current: number | undefined;
  compare: number | null | undefined;
  formatValue: (value: number) => string;
  growthNewLabel: string;
  compareLabel: string;
}) {
  const hasGrowth = current != null && compare != null;
  return (
    <View style={styles.kpiTile}>
      <View style={styles.kpiTitleRow}>
        <Text variant="labelMedium" style={styles.kpiLabel} numberOfLines={1}>{label}</Text>
        <Text
          variant="labelMedium"
          style={[styles.kpiGrowth, { color: hasGrowth ? GROWTH_COLORS[getGrowthTone(current, compare)] : REPORT_UI.muted }]}
          numberOfLines={1}
        >
          {hasGrowth ? formatGrowthRate(current, compare, growthNewLabel) : "—"}
        </Text>
      </View>
      <Text style={styles.kpiValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} selectable>
        {current == null ? "—" : formatValue(current)}
      </Text>
      <Text variant="labelSmall" style={styles.muted} numberOfLines={1}>
        {compareLabel} {compare == null ? "—" : formatValue(compare)}
      </Text>
    </View>
  );
}

/**
 * 全店汇总（页面顶部第一眼的数字）：营业额主数字 + 增长率胶囊 + 同期，
 * 下面并排两个小格：客单数、客单价。字段与旧版汇总表一致（营业额 / 客单数 / 客单价 × 本期 / 同期 / 增长率）。
 */
function RevenueHeroCard({
  title,
  caption,
  summary,
}: {
  title: string;
  caption?: string;
  summary: RevenueSummary | null;
}) {
  const { t } = useAppTranslation("common");
  const growthNewLabel = t("reports.metrics.newGrowth");
  const compareLabel = t("reports.metrics.compare");
  return (
    <View style={styles.heroCard}>
      <View style={styles.heroTitleRow}>
        <Text variant="titleMedium" style={styles.sectionTitle}>{title}</Text>
        {caption ? (
          <Text variant="bodySmall" style={[styles.muted, styles.heroCaption]} numberOfLines={1}>{caption}</Text>
        ) : null}
      </View>
      <View style={styles.heroMain}>
        <View style={styles.heroMainText}>
          <Text variant="labelMedium" style={styles.muted}>
            {t("reports.metrics.revenue")} · {t("reports.metrics.current")}
          </Text>
          <Text style={styles.heroValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7} selectable>
            {formatOptionalWholeMoney(summary?.revenue)}
          </Text>
          <Text variant="bodySmall" style={styles.muted}>
            {compareLabel} {formatOptionalWholeMoney(summary?.compareRevenue)}
          </Text>
        </View>
        <GrowthPill
          size="lg"
          current={summary?.revenue}
          compare={summary?.compareRevenue}
          newLabel={growthNewLabel}
          style={styles.heroPill}
        />
      </View>
      <View style={styles.kpiRow}>
        <RevenueKpiTile
          label={t("reports.metrics.transactions")}
          current={summary?.transactions}
          compare={summary?.compareTransactions}
          formatValue={formatCount}
          growthNewLabel={growthNewLabel}
          compareLabel={compareLabel}
        />
        <RevenueKpiTile
          label={t("reports.metrics.averageTransaction")}
          current={summary?.averageTransaction}
          compare={summary?.compareAverageTransaction}
          formatValue={formatMoney}
          growthNewLabel={growthNewLabel}
          compareLabel={compareLabel}
        />
      </View>
    </View>
  );
}

export function RevenueReportScreen({
  embedded = false,
  onRefreshFreshness,
  onRefreshReport,
  freshnessLabel,
  reportNavigationActionId = null,
  holidayAligned,
  onHolidayAlignedChange,
}: RevenueReportScreenProps) {
  const { t } = useAppTranslation("common");
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const accountIdentity = useAuthStore((state) => state.isAuthenticated
    ? state.user?.userGuid || state.user?.userGUID || ""
    : "");
  const revenueLoadTimer = useRef(new ReportLoadPerformanceTimer()).current;
  const revenueLoadQueryKeyRef = useRef<readonly unknown[] | null>(null);
  const revenueRequestGenerationRef = useRef(0);
  const revenueBranchVisibleRef = useRef(false);
  const detailLoadGate = useRef(new ReportLoadVisibilityGate()).current;
  const detailLoadQueryKeyRef = useRef<readonly unknown[] | null>(null);
  const detailRequestGenerationRef = useRef(0);
  const detailLoadTypeRef = useRef<Drilldown["type"] | null>(null);
  const detailPhysicalRowVisibleRef = useRef(false);
  const detailPhysicalPresentationReadyRef = useRef(false);
  const completeSummarySnapshotsRef = useRef(
    new Map<string, CompleteReportSnapshot<BranchRevenueRow[]>>(),
  ).current;
  const completeDetailSnapshotsRef = useRef(
    new Map<string, CompleteReportSnapshot<DetailRow[]>>(),
  ).current;
  // 日报累计对比的逐店小时数据：刷新期间沿用同条件下最后一份完整数据，避免排行闪回旧口径。
  const completeCumulativeSnapshotsRef = useRef(
    new Map<string, BranchHourlyRevenueRow[]>(),
  ).current;
  const previousRevenueScopeCodesRef = useRef("");
  const summaryViewabilityConfig = useRef({
    itemVisiblePercentThreshold: 50,
    minimumViewTime: 16,
  }).current;
  const detailViewabilityConfig = useRef({
    itemVisiblePercentThreshold: 50,
    minimumViewTime: 16,
  }).current;
  const [mode, setMode] = useState<RevenuePeriodMode>("day");
  const [period, setPeriod] = useState(() => getDefaultRevenuePeriod("day"));
  const [selectedDate, setSelectedDate] = useState(() => getDefaultRevenuePeriod("day").startDate);
  // 所选分店（多选）；空数组代表全部分店。分店选择器里先改草稿，按「确认」才写回。
  const [selectedBranchCodes, setSelectedBranchCodes] = useState<string[]>([]);
  const [branchPickerDraft, setBranchPickerDraft] = useState<string[]>([]);
  const [branchPickerVisible, setBranchPickerVisible] = useState(false);
  const [branchPickerSearch, setBranchPickerSearch] = useState("");
  const [branchSearchVisible, setBranchSearchVisible] = useState(false);
  const [branchSearch, setBranchSearch] = useState("");
  const [drilldown, setDrilldown] = useState<Drilldown | null>(null);
  // 用户点选的截止整点；null 表示跟随默认（当天最近完整整点 / 历史日期整天）。
  const [selectedCutoffHour, setSelectedCutoffHour] = useState<number | null>(null);
  const [hourlyDetailMode, setHourlyDetailMode] = useState<HourlyDetailMode>("cumulative");
  const [dateBounds, setDateBounds] = useState(() => getRevenueDateBounds());
  useFocusEffect(
    useCallback(() => {
      const refreshed = refreshRevenueDateSelection(selectedDate);
      setDateBounds(refreshed.bounds);
      if (refreshed.selectedDate !== selectedDate) {
        setSelectedDate(refreshed.selectedDate);
        setPeriod(getRevenuePeriodForDate(mode, refreshed.selectedDate));
        setDrilldown(null);
        setSelectedCutoffHour(null);
      }
    }, [mode, selectedDate]),
  );
  const statisticsFreshnessQuery = useStatisticsFreshnessQuery();
  const statisticsCompletedAtUtc = statisticsFreshnessQuery.data?.lastSuccessfulAtUtc ?? null;

  const cashierStoreOptionsQuery = useQuery({
    queryKey: ["reports", "cashier-enabled-stores", accountIdentity],
    queryFn: ({ signal }) => fetchProductReportStoreOptions({ signal }),
    ...REPORT_QUERY_OPTIONS,
    enabled: Boolean(accountIdentity),
  });
  const cashierEnabledStoreCodes = useMemo(
    () => getCashierEnabledStoreCodes(cashierStoreOptionsQuery.data ?? []),
    [cashierStoreOptionsQuery.data],
  );
  const cashierStoreScopeVersion = cashierStoreOptionsQuery.dataUpdatedAt;
  const reportScopeValid = isReportScopeValid(accountIdentity, cashierStoreOptionsQuery, cashierEnabledStoreCodes);
  const revenuePeriodAvailable = isRevenuePeriodAvailable(period, dateBounds);
  const cashierStoreScopeEmpty =
    cashierStoreOptionsQuery.isSuccess && cashierEnabledStoreCodes.length === 0;
  const summaryQueryEnabled =
    reportScopeValid
    && revenuePeriodAvailable
    && cashierStoreOptionsQuery.isSuccess
    && !cashierStoreOptionsQuery.isFetching
    && cashierEnabledStoreCodes.length > 0;
  const summaryQueryTerminallyBlocked =
    !revenuePeriodAvailable
    || cashierStoreOptionsQuery.isError
    || cashierStoreScopeEmpty;
  useLayoutEffect(() => {
    if (reportNavigationActionId === null || !summaryQueryTerminallyBlocked) return;
    discardReportNavigationStart("revenue", reportNavigationActionId);
  }, [reportNavigationActionId, summaryQueryTerminallyBlocked]);

  const startRevenueLoad = useCallback((cacheState: ReportLoadCacheState) => {
    revenueLoadTimer.start(cacheState, "revenue");
  }, [revenueLoadTimer]);
  const queryParams = useMemo(
    () => buildQuery(period, cashierEnabledStoreCodes, holidayAligned),
    [cashierEnabledStoreCodes, holidayAligned, period],
  );
  const holidayAlignment = useMemo(
    () => getRevenueHolidayAlignment(period, holidayAligned),
    [holidayAligned, period],
  );
  const summaryQueryKey = useMemo(
    () => ["reports", "revenue-summary", accountIdentity, cashierStoreScopeVersion, queryParams] as const,
    [accountIdentity, cashierStoreScopeVersion, queryParams],
  );
  const summarySnapshotKey = useMemo(
    () => createReportSnapshotKey({
      accountIdentity,
      tab: "revenue",
      period: period.mode,
      startDate: queryParams.startDate,
      endDate: queryParams.endDate,
      compareStartDate: queryParams.compareStartDate,
      compareEndDate: queryParams.compareEndDate,
      compareMode: queryParams.compareMode,
      branchCodes: queryParams.branchCodes ?? [],
    }),
    [accountIdentity, period.mode, queryParams],
  );
  const summaryQuery = useQuery({
    queryKey: summaryQueryKey,
    queryFn: async ({ signal }) => {
      const requestGeneration = revenueRequestGenerationRef.current + 1;
      revenueRequestGenerationRef.current = requestGeneration;
      const isSameQuery = revenueLoadQueryKeyRef.current === summaryQueryKey;
      if (!isSameQuery) {
        revenueBranchVisibleRef.current = false;
      }
      revenueLoadQueryKeyRef.current = summaryQueryKey;
      // 每个真实查询只启动一次会话；API 内部补算轮询不会重入这里。
      const cachedSummary = queryClient.getQueryData<ExecutiveBranchPerformanceSnapshot>(summaryQueryKey);
      startRevenueLoad(
        hasUsableSuccessfulReportCache(
          queryClient.getQueryState(summaryQueryKey)?.status,
          cachedSummary,
          (cachedSummary) => cachedSummary.isComplete && cachedSummary.rows.length > 0,
        ) ? "warm" : "cold",
      );
      try {
        const result = await fetchExecutiveBranchPerformance(queryParams, { signal });
        if (
          signal.aborted
          || revenueRequestGenerationRef.current !== requestGeneration
          || revenueLoadQueryKeyRef.current !== summaryQueryKey
        ) {
          const abortError = new Error("Stale revenue report request");
          abortError.name = "AbortError";
          throw abortError;
        }
        return result;
      } catch (error) {
        if (
          revenueRequestGenerationRef.current === requestGeneration
          && revenueLoadQueryKeyRef.current === summaryQueryKey
        ) {
          revenueLoadTimer.fail();
        }
        throw error;
      }
    },
    enabled: summaryQueryEnabled,
    ...REPORT_QUERY_OPTIONS,
  });
  useLayoutEffect(() => {
    const scopeFingerprint = JSON.stringify([accountIdentity, cashierEnabledStoreCodes]);
    if (previousRevenueScopeCodesRef.current !== ""
      && previousRevenueScopeCodesRef.current !== scopeFingerprint) {
      // 收银授权范围变化或身份切换后，旧分店数据不可继续下钻或显示。
      completeSummarySnapshotsRef.clear();
      completeDetailSnapshotsRef.clear();
      completeCumulativeSnapshotsRef.clear();
      setDrilldown(null);
    }
    previousRevenueScopeCodesRef.current = scopeFingerprint;
    if (!reportScopeValid) {
      completeSummarySnapshotsRef.clear();
      completeDetailSnapshotsRef.clear();
      completeCumulativeSnapshotsRef.clear();
      setDrilldown(null);
    }
  }, [
    accountIdentity,
    reportScopeValid,
    cashierStoreOptionsQuery.isError,
    cashierStoreOptionsQuery.isSuccess,
    cashierEnabledStoreCodes,
    cashierStoreScopeVersion,
    completeCumulativeSnapshotsRef,
    completeDetailSnapshotsRef,
    completeSummarySnapshotsRef,
  ]);
  useLayoutEffect(() => {
    if (revenueLoadQueryKeyRef.current !== summaryQueryKey) {
      revenueLoadQueryKeyRef.current = summaryQueryKey;
      revenueBranchVisibleRef.current = false;
    }
    return () => {
      if (revenueLoadQueryKeyRef.current !== summaryQueryKey) return;
      revenueRequestGenerationRef.current += 1;
      revenueLoadTimer.cancel();
      revenueLoadQueryKeyRef.current = null;
      revenueBranchVisibleRef.current = false;
    };
  }, [revenueLoadTimer, summaryQueryKey]);

  useLayoutEffect(() => {
    if (cashierStoreOptionsQuery.isFetching) {
      // 白名单重验期间隐藏旧范围交互；保留下钻意图，成功后仅在分店仍有效时恢复。
      setBranchPickerVisible(false);
      return;
    }
    if (cashierStoreOptionsQuery.isError) {
      // 白名单不可用时关闭下钻，避免继续展示或重试上一次范围的缓存明细。
      setDrilldown(null);
      return;
    }
    if (!cashierStoreOptionsQuery.isSuccess) return;

    if (selectedBranchCodes.length > 0) {
      // 白名单刷新后剔除已停用的分店；全部失效时回到全部分店，不保留旧范围。
      const validSelection = normalizeStoreSelection(selectedBranchCodes, cashierEnabledStoreCodes);
      if (!isSameStoreSelection(validSelection, selectedBranchCodes)) setSelectedBranchCodes(validSelection);
    }
    if (
      drilldown
      && getCashierScopedBranchCodes(
        cashierEnabledStoreCodes,
        drilldown.branch.branchCode,
      ).length === 0
    ) {
      setDrilldown(null);
    }
    if (cashierEnabledStoreCodes.length === 0) {
      setBranchPickerVisible(false);
    }
  }, [
    cashierEnabledStoreCodes,
    cashierStoreOptionsQuery.isError,
    cashierStoreOptionsQuery.isFetching,
    cashierStoreOptionsQuery.isSuccess,
    drilldown,
    selectedBranchCodes,
  ]);

  const completeRevenueLoad = useCallback(() => {
    if (!revenueBranchVisibleRef.current) return;
    const measurement = revenueLoadTimer.markFirstRowVisible();
    if (!measurement) return;
    recordReportLoadPerformance("revenue", measurement);
  }, [revenueLoadTimer]);

  const onSummaryViewableItemsChanged = useRef(
    ({ viewableItems }: { viewableItems: ListViewToken[] }) => {
      const hasVisibleBranch = viewableItems.some(
        (token) => token.isViewable && token.item.type === "branch",
      );
      revenueBranchVisibleRef.current = hasVisibleBranch;
      if (!hasVisibleBranch) return;
      completeRevenueLoad();
    },
  ).current;

  useLayoutEffect(() => {
    if (!reportScopeValid || summaryQuery.isError || summaryQuery.data === undefined) return;
    // React Query 在重新请求时会暂留上一份 data；它不能提前结束本次新请求的计时。
    if (summaryQuery.isFetching) return;
    if (!summaryQuery.data.isComplete) {
      // 有界追数仍未完成时明确结束本次样本，避免性能会话悬挂或把部分快照记为成功。
      revenueLoadTimer.fail();
      return;
    }
    // 三组营业额视图共用同一份完整快照；刷新中的半包络不会覆盖它。
    if (!summaryQuery.isFetching) {
      saveCompleteReportSnapshot(
        completeSummarySnapshotsRef,
        summarySnapshotKey,
        summaryQuery.data.rows,
        {
          statisticUpdatedAt: summaryQuery.data.statisticUpdatedAt,
          cacheVersion: summaryQuery.data.cacheVersion,
        },
      );
    }
    revenueLoadTimer.markDataNormalized();
    if (summaryQuery.data.rows.length === 0) {
      // 最终完整空快照没有“首条业务数据”，结束会话但不伪造成功事件。
      revenueLoadTimer.cancel();
      return;
    }
    completeRevenueLoad();
  }, [
    reportScopeValid,
    completeRevenueLoad,
    completeSummarySnapshotsRef,
    revenueLoadTimer,
    summaryQuery.data,
    summaryQuery.dataUpdatedAt,
    summaryQuery.isFetching,
    summaryQuery.isError,
    summarySnapshotKey,
    summaryQueryKey,
  ]);

  const detailBranchCodes = useMemo(
    () => getCashierScopedBranchCodes(
      cashierEnabledStoreCodes,
      drilldown?.branch.branchCode,
    ),
    [cashierEnabledStoreCodes, drilldown?.branch.branchCode],
  );
  const detailParams = useMemo(
    () => buildQuery(period, detailBranchCodes, holidayAligned),
    [detailBranchCodes, holidayAligned, period]
  );
  const detailQueryEnabled =
    reportScopeValid
    && Boolean(drilldown)
    && cashierStoreOptionsQuery.isSuccess
    && !cashierStoreOptionsQuery.isFetching
    && detailBranchCodes.length > 0;
  const detailQueryKey = useMemo(
    () => ["reports", drilldown?.type, accountIdentity, cashierStoreScopeVersion, detailParams] as const,
    [accountIdentity, cashierStoreScopeVersion, detailParams, drilldown?.type],
  );
  const detailSnapshotKey = useMemo(
    () => createReportSnapshotKey({
      accountIdentity,
      tab: "revenue",
      detail: drilldown?.type ?? "",
      period: period.mode,
      startDate: detailParams.startDate,
      endDate: detailParams.endDate,
      compareStartDate: detailParams.compareStartDate,
      compareEndDate: detailParams.compareEndDate,
      compareMode: detailParams.compareMode,
      branchCodes: detailParams.branchCodes ?? [],
    }),
    [accountIdentity, detailParams, drilldown?.type, period.mode],
  );
  const detailQuery = useQuery<RevenueDetailSnapshot<DetailRow>>({
    queryKey: detailQueryKey,
    queryFn: async ({ signal }) => {
      const detailType = drilldown?.type;
      if (!detailType) {
        throw new Error("Revenue detail query requires an active drilldown");
      }
      const requestGeneration = detailRequestGenerationRef.current + 1;
      detailRequestGenerationRef.current = requestGeneration;
      const isSameDetailQuery = detailLoadQueryKeyRef.current === detailQueryKey;
      const cachedDetailSnapshot = queryClient.getQueryData<RevenueDetailSnapshot<DetailRow>>(detailQueryKey);
      if (!isSameDetailQuery) {
        detailPhysicalRowVisibleRef.current = false;
        detailPhysicalPresentationReadyRef.current = false;
      }
      detailLoadQueryKeyRef.current = detailQueryKey;
      detailLoadTypeRef.current = detailType;
      detailLoadGate.start(hasUsableSuccessfulReportCache(
        queryClient.getQueryState(detailQueryKey)?.status,
        cachedDetailSnapshot,
        (cachedSnapshot) => cachedSnapshot.isComplete && cachedSnapshot.rows.length > 0,
      ) ? "warm" : "cold", {
        restorePhysicalState: isSameDetailQuery
          ? {
              firstRowVisible: detailPhysicalRowVisibleRef.current,
              presentationReady: detailPhysicalPresentationReadyRef.current,
            }
          : undefined,
      });
      try {
        const result = detailType === "hourly"
          ? await fetchExecutiveHourlyTraffic(detailParams, { signal })
          : await fetchBranchDailyPerformance(detailParams, { signal });
        if (
          signal.aborted
          || detailRequestGenerationRef.current !== requestGeneration
          || detailLoadQueryKeyRef.current !== detailQueryKey
        ) {
          const abortError = new Error("Stale revenue detail request");
          abortError.name = "AbortError";
          throw abortError;
        }
        return result;
      } catch (error) {
        if (
          detailRequestGenerationRef.current === requestGeneration
          && detailLoadQueryKeyRef.current === detailQueryKey
        ) {
          detailLoadGate.fail();
        }
        throw error;
      }
    },
    enabled: detailQueryEnabled,
    ...REPORT_QUERY_OPTIONS,
  });
  useLayoutEffect(() => {
    if (!drilldown) {
      detailLoadGate.cancel();
      detailLoadQueryKeyRef.current = null;
      detailLoadTypeRef.current = null;
      detailPhysicalRowVisibleRef.current = false;
      detailPhysicalPresentationReadyRef.current = false;
      return;
    }
    return () => {
      if (detailLoadQueryKeyRef.current !== detailQueryKey) return;
      detailRequestGenerationRef.current += 1;
      detailLoadGate.cancel();
      detailLoadQueryKeyRef.current = null;
      detailLoadTypeRef.current = null;
      detailPhysicalRowVisibleRef.current = false;
      detailPhysicalPresentationReadyRef.current = false;
    };
  }, [detailLoadGate, detailQueryKey, drilldown]);

  const recordDetailMeasurement = useCallback((measurement: ReportLoadPerformanceMeasurement | null) => {
    if (!measurement || !detailLoadTypeRef.current) return;
    recordReportLoadPerformance(
      detailLoadTypeRef.current === "hourly" ? "revenue-hourly" : "revenue-daily",
      measurement,
    );
  }, []);

  const onDetailViewableItemsChanged = useRef(
    ({ viewableItems }: { viewableItems: ListViewToken[] }) => {
      const hasVisibleDetailRow = viewableItems.some((token) => token.isViewable);
      detailPhysicalRowVisibleRef.current = hasVisibleDetailRow;
      recordDetailMeasurement(detailLoadGate.setFirstRowVisible(hasVisibleDetailRow));
    },
  ).current;

  useLayoutEffect(() => {
    if (!drilldown) return;
    let cancelled = false;
    const interactionTask = runAfterInteractions(() => {
      if (cancelled || detailLoadQueryKeyRef.current !== detailQueryKey) return;
      detailPhysicalPresentationReadyRef.current = true;
      recordDetailMeasurement(detailLoadGate.setPresentationReady(true));
    });
    return () => {
      cancelled = true;
      interactionTask.cancel();
    };
  }, [detailLoadGate, detailQueryKey, drilldown, recordDetailMeasurement]);

  // —— 日报按小时累计的同期对比 ——
  // 一次取范围内每家店的逐小时本期与同期；截止整点在客户端计算，点选整点不需要重新请求。
  const cumulativeQueryEnabled = summaryQueryEnabled && mode === "day";
  const cumulativeQueryKey = useMemo(
    () => ["reports", "revenue-cumulative", accountIdentity, cashierStoreScopeVersion, queryParams] as const,
    [accountIdentity, cashierStoreScopeVersion, queryParams],
  );
  const cumulativeQuery = useQuery({
    queryKey: cumulativeQueryKey,
    queryFn: ({ signal }) => fetchExecutiveHourlyTrafficByBranch(queryParams, { signal }),
    enabled: cumulativeQueryEnabled,
    ...REPORT_QUERY_OPTIONS,
  });
  useLayoutEffect(() => {
    if (!reportScopeValid || !cumulativeQuery.data?.isComplete || cumulativeQuery.isFetching) return;
    completeCumulativeSnapshotsRef.set(summarySnapshotKey, cumulativeQuery.data.rows);
  }, [
    completeCumulativeSnapshotsRef,
    cumulativeQuery.data,
    cumulativeQuery.isFetching,
    reportScopeValid,
    summarySnapshotKey,
  ]);
  const cumulativeRows = !reportScopeValid || mode !== "day"
    ? null
    : cumulativeQuery.data?.isComplete
      ? cumulativeQuery.data.rows
      : completeCumulativeSnapshotsRef.get(summarySnapshotKey) ?? null;
  // 截止整点按门店时区：选中单店用本店时间，全部分店用范围内最东门店的时间（夏令时期间即悉尼），
  // 其余门店的小时桶平移到同一时钟，排行与卡片的同一截止整点对每家店都是「本店已结束的整点」。
  const storeTimeZoneByBranch = useMemo(
    () => buildStoreTimeZoneMap(cashierStoreOptionsQuery.data ?? []),
    [cashierStoreOptionsQuery.data],
  );
  const cutoffClock = useMemo(
    () => resolveCutoffClock({
      branchCodes: cashierEnabledStoreCodes,
      referenceBranchCodes: selectedBranchCodes.length > 0 ? selectedBranchCodes : cashierEnabledStoreCodes,
      timeZoneByBranch: storeTimeZoneByBranch,
      atUtc: getCutoffClockAnchorUtc(period.startDate),
    }),
    [cashierEnabledStoreCodes, period.startDate, selectedBranchCodes, storeTimeZoneByBranch],
  );
  const cumulativeClockRows = useMemo(
    () => (cumulativeRows ? shiftBranchHourlyRows(cumulativeRows, cutoffClock) : null),
    [cumulativeRows, cutoffClock],
  );
  const cumulativeSeriesByBranch = useMemo(
    () => (cumulativeClockRows ? groupHourlySeriesByBranch(cumulativeClockRows) : null),
    [cumulativeClockRows],
  );
  const cumulativeScopeSeries = useMemo(
    () => cumulativeClockRows
      ? buildHourlySeries(selectedBranchCodes.length > 0
          ? cumulativeClockRows.filter((row) => isStoreSelected(selectedBranchCodes, row.branchCode))
          : cumulativeClockRows)
      : null,
    [cumulativeClockRows, selectedBranchCodes],
  );
  const cumulativeCutoff = useMemo(
    () => mode === "day"
      ? resolveDefaultCutoff({
          selectedDate: period.startDate,
          todayKey: dateBounds.maxDate,
          statisticsCompletedAtUtc,
          utcOffsetMinutes: cutoffClock.referenceOffsetMinutes,
        })
      : null,
    [cutoffClock.referenceOffsetMinutes, dateBounds.maxDate, mode, period.startDate, statisticsCompletedAtUtc],
  );
  const effectiveCutoffHour = cumulativeCutoff
    ? resolveEffectiveCutoff(selectedCutoffHour, cumulativeCutoff.cutoffHour)
    : null;
  const liveTimeLabel = formatClockTimeAtOffset(statisticsCompletedAtUtc, cutoffClock.referenceOffsetMinutes);
  // 当天比到最近完整整点；历史日期默认比整天（沿用日统计原值），只有点选了整点才截断。
  const rankingAlignmentNeeded =
    mode === "day" && effectiveCutoffHour !== null && effectiveCutoffHour < FULL_DAY_CUTOFF_HOUR;
  const cumulativeSettledWithoutData =
    !cumulativeQueryEnabled
    || cumulativeQuery.isError
    || Boolean(cumulativeQuery.data && !cumulativeQuery.data.isComplete && cumulativeQuery.data.pollingExhausted);
  const cutoffPendingForToday =
    mode === "day"
    && period.startDate === dateBounds.maxDate
    && cumulativeCutoff === null
    && statisticsFreshnessQuery.isLoading;
  // 当天排行必须等逐店小时数据就绪后按同一截止整点显示，不能先闪出「今天部分值 vs 去年全天」。
  // 小时数据失败或补算耗尽时退回日统计原值，排行本身不受影响。
  const rankingAwaitsAlignment =
    summaryQueryEnabled
    && (cutoffPendingForToday
      || (rankingAlignmentNeeded && !cumulativeSeriesByBranch && !cumulativeSettledWithoutData));
  const rankingCutoffHour = rankingAlignmentNeeded && cumulativeSeriesByBranch ? effectiveCutoffHour : null;
  const rankingDisplayCutoffHour = rankingCutoffHour === null
    ? null
    : cumulativeScopeSeries
      ? getDisplayCutoffHour(cumulativeScopeSeries, rankingCutoffHour)
      : rankingCutoffHour;
  const rankingCutoffLabel = rankingDisplayCutoffHour === null ? null : formatHourLabel(rankingDisplayCutoffHour);
  const selectCutoffHour = (hour: number) => {
    if (!cumulativeCutoff) return;
    const defaultDisplay = cumulativeScopeSeries
      ? getDisplayCutoffHour(cumulativeScopeSeries, cumulativeCutoff.cutoffHour)
      : cumulativeCutoff.cutoffHour;
    // 选回默认截止时恢复跟随最新统计，下一轮统计完成后截止整点会自动前移。
    setSelectedCutoffHour(hour >= defaultDisplay ? null : hour);
  };

  const summaryLoading =
    cashierStoreOptionsQuery.isFetching
    || (summaryQueryEnabled && summaryQuery.isLoading)
    || rankingAwaitsAlignment;
  const summaryError = cashierStoreOptionsQuery.isError || summaryQuery.isError;
  const summaryRefreshing =
    cashierStoreOptionsQuery.isRefetching || summaryQuery.isRefetching;
  const retrySummary = () => {
    if (cashierStoreOptionsQuery.isFetching) return;
    // 先重验权威白名单，新 revision 会自动重试对应范围的业务查询。
    void cashierStoreOptionsQuery.refetch();
  };
  const retryDetail = () => {
    if (detailQueryEnabled) {
      void cashierStoreOptionsQuery.refetch();
    }
  };

  const refresh = () => {
    if (onRefreshReport) {
      // 嵌入报告中心时统一走控制器，避免下拉与页头刷新并发。
      void onRefreshReport();
      return;
    }
    void Promise.all([
      cashierStoreOptionsQuery.refetch(),
      onRefreshFreshness?.(),
    ]);
  };

  const setPeriodMode = (nextMode: RevenuePeriodMode) => {
    const nextPeriod = getDefaultRevenuePeriod(nextMode);
    setMode(nextMode);
    setPeriod(nextPeriod);
    setSelectedDate(dateBounds.maxDate);
    setDrilldown(null);
    setSelectedCutoffHour(null);
  };

  const setActivePeriod = (nextPeriod: RevenuePeriod, anchorDate?: string) => {
    setMode(nextPeriod.mode);
    setPeriod(nextPeriod);
    setSelectedDate(anchorDate ?? (nextPeriod.startDate < dateBounds.minDate ? dateBounds.minDate : nextPeriod.startDate));
    setDrilldown(null);
    setSelectedCutoffHour(null);
  };
  const previousPeriod = getPreviousRevenuePeriod(period);
  const nextPeriod = getNextRevenuePeriod(period);
  const currentPeriod = getDefaultRevenuePeriod(mode);
  const isCurrentPeriod = period.startDate === currentPeriod.startDate && period.endDate === currentPeriod.endDate;

  const currentShortcut =
    mode === "day"
      ? t("reports.shortcuts.today")
      : mode === "week"
        ? t("reports.shortcuts.thisWeek")
        : t("reports.shortcuts.thisMonth");
  const previousShortcut =
    mode === "day"
      ? {
          label: t("reports.shortcuts.yesterday"),
          period: getYesterdayRevenuePeriod,
        }
      : mode === "week"
        ? {
            label: t("reports.shortcuts.lastWeek"),
            period: getLastWeekRevenuePeriod,
          }
        : {
            label: t("reports.shortcuts.lastMonth"),
            period: getLastMonthRevenuePeriod,
          };
  const previousShortcutPeriod = previousShortcut.period();
  const isPreviousShortcutPeriod =
    period.startDate === previousShortcutPeriod.startDate && period.endDate === previousShortcutPeriod.endDate;

  const statisticRows = useMemo(() => {
    return getReportSnapshotDisplay(
      summaryQuery,
      getCompleteReportSnapshot(completeSummarySnapshotsRef, summarySnapshotKey),
      (snapshot) => snapshot.isComplete ? snapshot.rows : undefined,
      reportScopeValid,
    ) ?? [];
  }, [completeSummarySnapshotsRef, reportScopeValid, summaryQuery, summarySnapshotKey]);
  // 排行对齐到截止整点后按对齐营业额重排；搜索、分店数、汇总与下钻都使用同一份对齐结果。
  const rows = useMemo(() => {
    if (rankingAwaitsAlignment) return [];
    if (rankingCutoffHour === null || !cumulativeSeriesByBranch) return statisticRows;
    return alignBranchRowsToCutoff(statisticRows, cumulativeSeriesByBranch, rankingCutoffHour);
  }, [cumulativeSeriesByBranch, rankingAwaitsAlignment, rankingCutoffHour, statisticRows]);
  // 日视图的首屏业务数据是顶部累计卡片，排行常被推到首屏之外：卡片与排行都就绪即视为首条数据可见，
  // 否则日视图的首屏计时要等用户滚动才完成。放在数据归一化的 layout effect 之后，同一次提交内先归一化再完成。
  const cumulativeCardReady = mode === "day" && cumulativeScopeSeries !== null && rows.length > 0;
  useLayoutEffect(() => {
    if (!cumulativeCardReady) return;
    const measurement = revenueLoadTimer.markFirstRowVisible();
    if (measurement) recordReportLoadPerformance("revenue", measurement);
  }, [cumulativeCardReady, revenueLoadTimer, summaryQuery.dataUpdatedAt]);
  const summaryPending = summaryQuery.data !== undefined && !summaryQuery.data.isComplete;
  const summaryPollingExhausted = summaryPending && Boolean(summaryQuery.data?.pollingExhausted);
  // 本期已出、同期仍在补算：排行照常显示，状态栏提示并保留手动重试入口。
  const summaryComparePending = rows.some((row) => row.compareUnavailable);
  // 分店筛选按钮与累计卡片的范围标签：全部分店 / 单店名 / 已选 N 家分店。
  const branchScopeLabel = getStoreSelectionLabel(
    selectedBranchCodes,
    (code) => rows.find((row) => row.branchCode === code)?.branchName,
    {
      all: t("productReport.filters.allStores"),
      multiple: (count) => t("productReport.filters.selectedStores", { count }),
    },
  );
  const branchPickerRows = useMemo(() => {
    const search = branchPickerSearch.trim().toLocaleLowerCase();
    // 选择器按店名排列，复制数组以保留报表自身的营业额排名。
    return rows.filter((row) => !search ||
      `${row.branchName} ${row.branchCode}`.toLocaleLowerCase().includes(search),
    ).sort((a, b) =>
      (a.branchName || a.branchCode).localeCompare(b.branchName || b.branchCode, "en", {
        sensitivity: "base", numeric: true,
      }) || a.branchCode.localeCompare(b.branchCode, "en", { numeric: true }),
    );
  }, [branchPickerSearch, rows]);
  const scopedRows = useMemo(
    () => selectedBranchCodes.length > 0
      ? rows.filter((row) => isStoreSelected(selectedBranchCodes, row.branchCode))
      : rows,
    [rows, selectedBranchCodes],
  );
  const visibleRows = useMemo(() => {
    const search = branchSearch.trim().toLocaleLowerCase();
    if (!search) return scopedRows;
    return scopedRows.filter((row) =>
      `${row.branchName} ${row.branchCode}`.toLocaleLowerCase().includes(search),
    );
  }, [branchSearch, scopedRows]);
  // 半成品或失败刷新只替换状态，不覆盖同条件下最后一份完整明细。
  const detailSnapshot = reportScopeValid ? getCompleteReportSnapshot(completeDetailSnapshotsRef, detailSnapshotKey) : undefined;
  const completeDetailRows = detailQuery.data?.isComplete ? detailQuery.data.rows : [];
  const detailRows = getReportSnapshotDisplay(
    detailQuery,
    detailSnapshot,
    (snapshot) => snapshot.isComplete ? completeDetailRows : undefined,
    reportScopeValid,
  ) ?? EMPTY_DETAIL_ROWS;
  const detailShowingSnapshot = detailSnapshot !== undefined
    && (detailQuery.isFetching || !detailQuery.data?.isComplete || detailQuery.isError);
  const detailPending = detailQuery.data !== undefined && !detailQuery.data.isComplete;
  const detailPollingExhausted = detailPending && Boolean(detailQuery.data?.pollingExhausted);
  const detailComparePending = detailRows.some((row) => isDailyRow(row) && Boolean(row.compareUnavailable));
  // 分时下钻是单店本地小时（未平移）：截止、高亮与「实时」时刻都换算到该店自己的时间，
  // 否则夏令时期间从全部分店点进布里斯班店，会按悉尼时间把本地进行中的小时当成已完整。
  const detailBranchCode = drilldown?.branch.branchCode ?? null;
  const detailOffsetMinutes = detailBranchCode
    ? getBranchOffsetMinutes(cutoffClock, detailBranchCode)
    : cutoffClock.referenceOffsetMinutes;
  const detailShiftHours = detailBranchCode ? getBranchShiftHours(cutoffClock, detailBranchCode) : 0;
  const detailCutoff = useMemo(
    () => mode === "day"
      ? resolveDefaultCutoff({
          selectedDate: period.startDate,
          todayKey: dateBounds.maxDate,
          statisticsCompletedAtUtc,
          utcOffsetMinutes: detailOffsetMinutes,
        })
      : null,
    [dateBounds.maxDate, detailOffsetMinutes, mode, period.startDate, statisticsCompletedAtUtc],
  );
  const detailHighlightHour = toBranchClockHour(effectiveCutoffHour ?? FULL_DAY_CUTOFF_HOUR, detailShiftHours);
  const detailLiveTimeLabel = formatClockTimeAtOffset(statisticsCompletedAtUtc, detailOffsetMinutes);
  const detailCutoffLabel = rankingDisplayCutoffHour === null
    ? null
    : formatHourLabel(toBranchClockHour(rankingDisplayCutoffHour, detailShiftHours));
  // 分时下钻：累计 / 逐小时两种口径；状态按最近完整整点判断，高亮跟随用户点选的整点。
  const hourlyDetailSourceRows = useMemo(
    () => drilldown?.type === "hourly"
      ? detailRows.filter((row): row is HourlyRevenueRow => !isDailyRow(row))
      : [],
    [detailRows, drilldown?.type],
  );
  const hourlyDetailRows = useMemo(
    () => drilldown?.type === "hourly"
      ? buildHourlyDetailRows(hourlyDetailSourceRows, {
          cutoffHour: detailCutoff?.cutoffHour ?? FULL_DAY_CUTOFF_HOUR,
          live: detailCutoff?.live ?? false,
          cumulative: hourlyDetailMode === "cumulative",
          highlightCutoffHour: detailHighlightHour,
        })
      : null,
    [detailCutoff, detailHighlightHour, drilldown?.type, hourlyDetailMode, hourlyDetailSourceRows],
  );
  const detailListRows: DetailRow[] = hourlyDetailRows ?? detailRows;
  const detailSeries = useMemo(
    () => (hourlyDetailSourceRows.length > 0 ? buildHourlySeries(hourlyDetailSourceRows) : null),
    [hourlyDetailSourceRows],
  );
  const detailChartModel = useMemo(
    () => (detailSeries && detailCutoff ? buildCumulativeChartModel(detailSeries, detailCutoff) : null),
    [detailCutoff, detailSeries],
  );
  const detailMarkerHour = detailSeries
    ? getDisplayCutoffHour(detailSeries, detailHighlightHour)
    : FULL_DAY_CUTOFF_HOUR;
  useLayoutEffect(() => {
    if (
      !reportScopeValid
      || !drilldown
      || detailQuery.data === undefined
      || detailQuery.isFetching
      || detailLoadQueryKeyRef.current !== detailQueryKey
    ) return;
    if (detailQuery.isError) {
      // 有旧完整快照时保留物理行可见状态；没有快照才进入空错误态。
      if (detailRows.length > 0) return;
      detailPhysicalRowVisibleRef.current = false;
      detailLoadGate.setFirstRowVisible(false);
      return;
    }
    if (!detailQuery.data.isComplete) {
      // 有界轮询耗尽或契约不完整时不能显示部分行，更不能计入首条可见耗时。
      detailPhysicalRowVisibleRef.current = false;
      detailLoadGate.setFirstRowVisible(false);
      detailLoadGate.fail();
      return;
    }
    if (detailRows.length === 0) {
      // 空结果没有首条业务行，不能把空态误记成 2 秒达标。
      detailPhysicalRowVisibleRef.current = false;
      detailLoadGate.cancel();
      return;
    }
    if (!detailQuery.isFetching) {
      saveCompleteReportSnapshot(
        completeDetailSnapshotsRef,
        detailSnapshotKey,
        detailQuery.data.rows,
        {
          statisticUpdatedAt: detailQuery.data.statisticUpdatedAt,
          cacheVersion: detailQuery.data.cacheVersion,
        },
      );
      recordDetailMeasurement(detailLoadGate.markDataNormalized());
    }
  }, [
    reportScopeValid,
    detailLoadGate,
    detailQuery.data,
    detailQuery.dataUpdatedAt,
    detailQuery.isError,
    detailQuery.isFetching,
    detailQueryKey,
    detailRows.length,
    completeDetailSnapshotsRef,
    detailSnapshotKey,
    drilldown,
    recordDetailMeasurement,
  ]);
  const summary = useMemo(() => buildRevenueSummary(scopedRows), [scopedRows]);
  const selectedBranchSummary = useMemo(
    () => (drilldown ? buildRevenueSummary([drilldown.branch]) : null),
    [drilldown]
  );
  const summaryListItems = useMemo<SummaryListItem[]>(
    () => visibleRows.map((row) => ({
      type: "branch" as const,
      row,
      rank: rows.findIndex((candidate) => candidate.id === row.id),
    })),
    [rows, visibleRows]
  );
  // 排行卡片里的横条 = 该店营业额占榜首的比例，一眼看出与第一名的差距（不是占比，也不参与任何计算）。
  const maxBranchRevenue = useMemo(
    () => rows.reduce((max, row) => Math.max(max, row.revenue), 0),
    [rows],
  );
  const growthNewLabel = t("reports.metrics.newGrowth");
  const holidayCompareText = useHolidayCompareText();
  const getWeekdayLabel = (weekday: number) => t(`reports.weekdaysShort.${weekday}`);
  // 日模式的日期框后面跟星期（周 / 月模式选的是区间，不显示）。
  const selectedWeekday = getDetailDateParts(selectedDate).weekday;

  // 分店排行卡片行：名次徽标 + 分店名/编号 + 增长率胶囊与营业额（下方同期）；
  // 横条是与榜首的差距；底部一行写客单数、客单价的「本期 / 同期」。同期补算中统一显示「—」。
  const renderSummaryRow = (item: BranchRevenueRow, rowIndex: number, isFirst: boolean, isLast: boolean) => {
    const barPercent = maxBranchRevenue > 0
      ? Math.min(100, Math.max(0, (item.revenue / maxBranchRevenue) * 100))
      : 0;
    const compareLabel = t("reports.metrics.compare");
    return (
      <Pressable
        style={({ pressed }) => [
          styles.rankCard,
          isFirst ? styles.rankCardFirst : null,
          isLast ? styles.rankCardLast : null,
          pressed ? styles.rankCardPressed : null,
        ]}
        accessibilityRole="button"
        accessibilityLabel={t(
          mode === "day"
            ? "reports.accessibility.openHourlyDetail"
            : "reports.accessibility.openDailyDetail",
          { branch: `${formatOrdinal(rowIndex)} ${item.branchName || item.branchCode}` }
        )}
        onPress={() => setDrilldown({ type: mode === "day" ? "hourly" : "daily", branch: item })}
      >
        <View style={styles.rankCardTop}>
          <RankBadge value={formatOrdinal(rowIndex)} highlight={rowIndex < 3} />
          <View style={styles.rankCardName}>
            {/* 最长的分店名（如 Discount General Charlestown）允许折两行，右侧金额区自然等高。 */}
            <TableText style={styles.rankNameText} lines={2}>{item.branchName || item.branchCode}</TableText>
            <TableText style={styles.muted}>{item.branchCode}</TableText>
          </View>
          <View style={styles.rankCardAmount}>
            <View style={styles.rankCardAmountLine}>
              <GrowthPill
                size="sm"
                current={item.revenue}
                compare={item.compareRevenue}
                newLabel={growthNewLabel}
                unavailable={Boolean(item.compareUnavailable)}
              />
              <TableText numeric style={styles.rankAmountText}>{formatWholeMoney(item.revenue)}</TableText>
            </View>
            <TableText numeric style={styles.muted}>
              {`${compareLabel} ${item.compareUnavailable ? "—" : formatWholeMoney(item.compareRevenue)}`}
            </TableText>
          </View>
        </View>
        <View style={styles.rankBarTrack} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <View style={[styles.rankBarFill, { width: `${barPercent}%` as `${number}%` }]} />
        </View>
        <View style={styles.rankMetricsRow}>
          <Text style={styles.rankMetric} numberOfLines={1}>
            <Text style={styles.muted}>{t("reports.metrics.transactions")} </Text>
            <Text style={styles.strongText}>{formatCount(item.transactions)}</Text>
            <Text style={styles.muted}> / {item.compareUnavailable ? "—" : formatCount(item.compareTransactions)}</Text>
          </Text>
          <Text style={styles.rankMetric} numberOfLines={1}>
            <Text style={styles.muted}>{t("reports.metrics.averageTransaction")} </Text>
            <Text style={styles.strongText}>{formatMoney(item.averageTransaction)}</Text>
            <Text style={styles.muted}> / {item.compareUnavailable ? "—" : formatMoney(item.compareAverageTransaction)}</Text>
          </Text>
        </View>
        <Text style={styles.chevronText} accessibilityElementsHidden>›</Text>
      </Pressable>
    );
  };

  // 明细抽屉卡片行：序号 · 时段 · 营业额（同期在下）· 增长率；第二行是客单数、客单价的「本期 / 同期」。
  const renderDetailRow = (item: DetailRow, index: number) => {
    const hourlyView = isHourlyDetailView(item) ? item : null;
    const upcoming = hourlyView?.status === "upcoming";
    const inProgress = hourlyView?.status === "live";
    // 本期已打烊的小时（去年仍营业）：与未到一样只保留去年值，标注「未营业」，不显示 $0 / −100%。
    const closed = Boolean(hourlyView?.closedHour);
    const dimmed = upcoming || closed;
    // 只有逐日明细会走“本期先出”回退；同期未知时同期与增长率都显示“—”。
    const compareUnavailable = isDailyRow(item) && Boolean(item.compareUnavailable);
    // 进行中的小时只有半截数据，数值弱化显示且不算增长率；未到的小时只保留去年值。
    const currentStyle = inProgress ? styles.detailLiveValue : styles.strongText;
    const mutedValue = dimmed ? styles.muted : currentStyle;
    const compareLabel = t("reports.metrics.compare");
    const compareText = (formatter: (value: number) => string, value: number) =>
      compareUnavailable ? "—" : formatter(value);
    const currentText = (formatter: (value: number) => string, value: number) =>
      dimmed ? "—" : formatter(value);
    return (
      <View
        style={[
          styles.detailCard,
          // 高亮「截至所选整点」的累计行；逐小时口径下这一行是 11–12 点，易被误读为 12 点，故不高亮。
          hourlyView?.isCutoffRow && hourlyDetailMode === "cumulative" ? styles.detailCutoffRow : null,
          dimmed ? styles.detailUpcomingRow : null,
          index === 0 ? styles.detailCardFirst : null,
          index === detailListRows.length - 1 ? styles.detailCardLast : null,
        ]}
      >
        <View style={styles.detailCardTop}>
          <RankBadge value={formatOrdinal(index)} />
          <View style={styles.detailPeriodColumn}>
            {hourlyView && hourlyDetailMode === "cumulative" ? (
              <TableText style={styles.strongText} noTruncate>
                {`${t("reports.cumulative.upTo")} ${formatHourLabel(hourlyView.boundaryHour)}`}
              </TableText>
            ) : (
              <DetailPeriodText item={item} getWeekdayLabel={getWeekdayLabel} />
            )}
            {inProgress ? (
              <Text style={styles.detailLiveTag} numberOfLines={1}>
                {t("reports.cumulative.live", { time: detailLiveTimeLabel ?? "" })}
              </Text>
            ) : upcoming ? (
              <TableText style={styles.muted}>{t("reports.cumulative.upcoming")}</TableText>
            ) : closed ? (
              <TableText style={styles.muted}>{t("reports.cumulative.closed")}</TableText>
            ) : null}
          </View>
          <View style={styles.detailAmountColumn}>
            <TableText numeric style={[mutedValue, styles.detailAmountLeft, styles.detailAmountText]}>
              {currentText(formatWholeMoney, item.revenue)}
            </TableText>
            <TableText numeric style={[styles.muted, styles.detailAmountLeft]}>
              {`${compareLabel} ${compareText(formatWholeMoney, item.compareRevenue)}`}
            </TableText>
            {/* 按节日倒推后星期几可能错开，逐日写明去年对应的是哪一天。 */}
            {holidayAlignment && isDailyRow(item) ? (
              <Text style={styles.detailPairedDay} numberOfLines={1}>
                {holidayCompareText.pairedDayText(
                  getPairedCompareDate(item.date, detailParams.startDate, detailParams.compareStartDate),
                )}
              </Text>
            ) : null}
          </View>
          <View style={styles.detailGrowthColumn}>
            {inProgress && hourlyView ? (
              <TableText numeric style={[styles.compactGrowthText, styles.muted]}>
                {t("reports.cumulative.comparedAt", { time: formatHourLabel(hourlyView.boundaryHour) })}
              </TableText>
            ) : (
              <GrowthPill
                size="sm"
                current={item.revenue}
                compare={item.compareRevenue}
                newLabel={growthNewLabel}
                unavailable={dimmed || compareUnavailable}
              />
            )}
          </View>
        </View>
        <Text style={styles.detailMetricsLine} numberOfLines={1}>
          <Text style={styles.muted}>{t("reports.metrics.transactions")} </Text>
          <Text style={mutedValue}>{currentText(formatCount, item.transactions)}</Text>
          <Text style={styles.muted}> / {compareText(formatCount, item.compareTransactions)}</Text>
          <Text style={styles.muted}>{"   "}{t("reports.metrics.averageTransaction")} </Text>
          <Text style={mutedValue}>{currentText(formatMoney, item.averageTransaction)}</Text>
          <Text style={styles.muted}> / {compareText(formatMoney, item.compareAverageTransaction)}</Text>
        </Text>
      </View>
    );
  };

  return (
    <View style={styles.container}>
      {!embedded ? (
        <View style={styles.standaloneHeader}>
          <Text variant="headlineSmall" style={styles.title}>
            {t("reports.title")}
          </Text>
        </View>
      ) : null}

      {/* 期间卡、全店汇总、累计曲线和 28 家分店卡片共用一个虚拟列表；不对分店分页。 */}
      <FlatList
        data={summaryListItems}
        keyExtractor={(item) => item.row.id}
        renderItem={({ item, index }) =>
          renderSummaryRow(item.row, item.rank, index === 0, index === summaryListItems.length - 1)
        }
        initialNumToRender={12}
        maxToRenderPerBatch={12}
        windowSize={7}
        viewabilityConfig={summaryViewabilityConfig}
        onViewableItemsChanged={onSummaryViewableItemsChanged}
        style={styles.tableList}
        contentContainerStyle={[styles.listContent, { paddingBottom: insets.bottom + 96 }]}
        contentInsetAdjustmentBehavior="automatic"
        ListHeaderComponent={
          <View style={styles.listHeader}>
            {/* 期间卡：第一行切日 / 周 / 月并选分店；第二行翻期、选日期、两个快捷键。 */}
            <View style={styles.filtersCard}>
              <View style={styles.periodRow}>
                <PeriodSegment
                  value={mode}
                  onChange={setPeriodMode}
                  options={[
                    { value: "day", label: t("reports.periods.day") },
                    { value: "week", label: t("reports.periods.week") },
                    { value: "month", label: t("reports.periods.month") },
                  ]}
                />
                <Pressable
                  style={styles.branchFilterButton}
                  accessibilityRole="button"
                  accessibilityLabel={t("reports.actions.selectBranch")}
                  disabled={
                    !cashierStoreOptionsQuery.isSuccess
                    || cashierStoreOptionsQuery.isFetching
                    || cashierStoreScopeEmpty
                  }
                  onPress={() => {
                    setBranchPickerDraft(selectedBranchCodes);
                    setBranchPickerVisible(true);
                  }}
                >
                  <View style={styles.branchFilterTextBlock}>
                    <Text variant="labelSmall" style={styles.muted} numberOfLines={1}>
                      {t("productReport.filters.store")}
                    </Text>
                    <Text variant="bodySmall" style={styles.strongText} numberOfLines={1}>
                      {branchScopeLabel}
                    </Text>
                  </View>
                  <Text style={styles.branchFilterChevron}>⌄</Text>
                </Pressable>
              </View>

              {/* 日期组与快捷键组放在可换行的工具栏：中文一行放得下，英文（Today / Yesterday、This week…）自动换到下一行。 */}
              <View style={styles.toolbar}>
                <View style={styles.dateGroup}>
                  <IconButton
                    icon="chevron-left"
                    mode="outlined"
                    size={20}
                    disabled={!isRevenuePeriodAvailable(previousPeriod, dateBounds)}
                    accessibilityLabel={t("reports.actions.previous")}
                    onPress={() => setActivePeriod(previousPeriod)}
                    style={styles.dateNavigationButton}
                  />
                  {/* 点开底部的年 / 月 / 日滚轮选日期（与商品报告同一套组件），范围仍是最近 18 个月到今天；点「确定」才切换。 */}
                  <WheelDateField
                    compact
                    value={selectedDate}
                    minDate={dateBounds.minDate}
                    maxDate={dateBounds.maxDate}
                    label={t("reports.periods.date")}
                    valueSuffix={mode === "day" && selectedWeekday !== null ? getWeekdayLabel(selectedWeekday) : undefined}
                    onChange={(date) => setActivePeriod(getRevenuePeriodForDate(mode, date), date)}
                    style={styles.datePicker}
                  />
                  <IconButton
                    icon="chevron-right"
                    mode="outlined"
                    size={20}
                    disabled={!isRevenuePeriodAvailable(nextPeriod, dateBounds)}
                    accessibilityLabel={t("reports.actions.next")}
                    onPress={() => setActivePeriod(nextPeriod)}
                    style={styles.dateNavigationButton}
                  />
                </View>
                <View style={styles.quickGroup}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: isCurrentPeriod }}
                    onPress={() => setActivePeriod(currentPeriod, dateBounds.maxDate)}
                    style={[styles.shortcutChip, isCurrentPeriod ? styles.shortcutChipOn : null]}
                  >
                    <Text style={[styles.shortcutChipText, isCurrentPeriod ? styles.shortcutChipTextOn : null]} numberOfLines={1}>
                      {currentShortcut}
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: isPreviousShortcutPeriod }}
                    onPress={() => setActivePeriod(previousShortcutPeriod)}
                    style={[styles.shortcutChip, isPreviousShortcutPeriod ? styles.shortcutChipOn : null]}
                  >
                    <Text
                      style={[styles.shortcutChipText, isPreviousShortcutPeriod ? styles.shortcutChipTextOn : null]}
                      numberOfLines={1}
                    >
                      {previousShortcut.label}
                    </Text>
                  </Pressable>
                </View>
              </View>
              {/* 月视图不按节日对齐，整行不显示；开关状态保留，切回日 / 周仍有效。 */}
              {mode !== "month" ? (
                <HolidayAlignRow
                  compare={{ startDate: queryParams.compareStartDate, endDate: queryParams.compareEndDate }}
                  alignment={holidayAlignment}
                  value={holidayAligned}
                  onValueChange={onHolidayAlignedChange}
                />
              ) : null}
            </View>

            {/* 全店汇总提到顶部：打开页面第一眼就是总营业额（原先压在 28 家分店列表的最底部）。 */}
            {scopedRows.length > 0 && !summaryPending ? (
              <RevenueHeroCard
                title={t("reports.sections.summary")}
                caption={`${t("reports.branchCount", { count: scopedRows.length })} · ${getPeriodLabel(period)}${
                  rankingCutoffLabel ? ` · ${t("reports.cumulative.asOfShort", { time: rankingCutoffLabel })}` : ""
                }`}
                summary={summary}
              />
            ) : null}

            {mode === "day" && summaryQueryEnabled ? (
              <CumulativeRevenueCard
                scopeLabel={branchScopeLabel}
                compareDate={queryParams.compareStartDate}
                series={cumulativeScopeSeries}
                cutoff={cumulativeCutoff}
                effectiveCutoffHour={effectiveCutoffHour}
                liveTimeLabel={liveTimeLabel}
                loading={(cumulativeQuery.isLoading && !cumulativeRows) || cutoffPendingForToday}
                error={cumulativeQuery.isError && !cumulativeRows}
                statisticsIncomplete={Boolean(cumulativeQuery.data?.pollingExhausted) && !cumulativeRows}
                onRetry={retrySummary}
                onSelectCutoff={selectCutoffHour}
              />
            ) : null}

            <View style={styles.rankingTitleRow}>
              <Text variant="titleMedium" style={styles.sectionTitle}>
                {t("reports.sections.branchRanking")}
              </Text>
              <View style={styles.rankingActions}>
                <Text variant="bodySmall" style={[styles.muted, styles.rankingStatusText]} numberOfLines={1}>
                  {summaryRefreshing
                    ? t("reports.states.refreshingStatistics")
                    : summaryLoading
                    ? t("loading")
                    : summaryPending
                    ? t(summaryPollingExhausted
                        ? "reports.states.statisticsIncomplete"
                        : "reports.states.refreshingStatistics")
                    : summaryComparePending
                    ? `${t("reports.branchCount", { count: visibleRows.length })} · ${t("reports.states.comparePending")}`
                    : `${t("reports.branchCount", { count: visibleRows.length })} · ${t("reports.metrics.revenue")} ↓`}
                </Text>
                {completeSummarySnapshotsRef.has(summarySnapshotKey) && (summaryRefreshing || summaryError || summaryPending) ? (
                  <Text variant="labelSmall" style={styles.snapshotNotice}>
                    {t("reports.states.showingSnapshot", {
                      time: formatReportSnapshotTime(
                        completeSummarySnapshotsRef.get(summarySnapshotKey)?.statisticUpdatedAt ?? null,
                      ) ?? t("reports.freshness.noSuccess"),
                    })}
                  </Text>
                ) : null}
                {(summaryPollingExhausted || (summaryComparePending && !summaryRefreshing && !summaryLoading))
                  && summaryQueryEnabled
                  && !summaryError ? (
                  <IconButton
                    icon="refresh"
                    size={18}
                    accessibilityLabel={t("actions.retry")}
                    onPress={retrySummary}
                    style={styles.rankingSearchButton}
                  />
                ) : null}
                <IconButton
                  icon={branchSearchVisible ? "close" : "magnify"}
                  size={18}
                  accessibilityLabel={t(branchSearchVisible ? "reports.actions.closeSearch" : "reports.actions.searchBranch")}
                  onPress={() => {
                    setBranchSearchVisible((visible) => !visible);
                    if (branchSearchVisible) setBranchSearch("");
                  }}
                  style={styles.rankingSearchButton}
                />
              </View>
            </View>
            {rankingCutoffLabel ? (
              <View style={styles.rankingCutoffRow}>
                <View style={styles.rankingCutoffPill}>
                  <Icon source="clock-outline" size={14} color="#073B83" />
                  <Text variant="labelMedium" style={styles.rankingCutoffText} numberOfLines={1}>
                    {t("reports.cumulative.rankingAsOf", { time: rankingCutoffLabel })}
                  </Text>
                </View>
              </View>
            ) : null}
            {branchSearchVisible ? (
              <TextInput
                dense
                mode="outlined"
                value={branchSearch}
                onChangeText={setBranchSearch}
                placeholder={t("reports.actions.searchBranchPlaceholder")}
                accessibilityLabel={t("reports.actions.searchBranch")}
                left={<TextInput.Icon icon="magnify" />}
                right={branchSearch ? (
                  <TextInput.Icon
                    icon="close"
                    accessibilityLabel={t("reports.actions.clearSearch")}
                    onPress={() => setBranchSearch("")}
                  />
                ) : undefined}
                style={styles.rankingSearchInput}
              />
            ) : null}
          </View>
        }
        refreshControl={<RefreshControl refreshing={summaryRefreshing} onRefresh={refresh} />}
        ListFooterComponent={
          <>
            {summaryLoading && rows.length === 0 ? (
              <View style={styles.summaryTableState}>
                <StateBox label={t("loading")} loading />
              </View>
            ) : summaryError && rows.length === 0 ? (
              <View style={styles.summaryTableState}>
                <StateBox label={t("reports.states.errorTitle")} actionLabel={t("actions.retry")} onAction={retrySummary} />
              </View>
            ) : cashierStoreScopeEmpty ? (
              <View style={styles.summaryTableState}>
                <StateBox label={t("reports.states.noCashierEnabledStores")} />
              </View>
            ) : summaryPending && rows.length === 0 ? (
              <View style={styles.summaryTableState}>
                <StateBox
                  label={t(summaryPollingExhausted
                    ? "reports.states.statisticsIncomplete"
                    : "reports.states.refreshingStatistics")}
                  actionLabel={summaryPollingExhausted ? t("actions.retry") : undefined}
                  onAction={summaryPollingExhausted ? retrySummary : undefined}
                />
              </View>
            ) : visibleRows.length === 0 ? (
              <View style={styles.summaryTableState}>
                <StateBox label={t("reports.states.empty")} />
              </View>
            ) : null}
          </>
        }
      />

      <Portal>
        <Modal
          visible={Boolean(drilldown) && detailQueryEnabled}
          onDismiss={() => setDrilldown(null)}
          contentContainerStyle={styles.bottomSheet}
        >
          <View style={styles.sheetHandle} />
          <View style={styles.modalHeader}>
            <View style={styles.modalTitleBlock}>
              <Text variant="titleLarge" style={styles.title} numberOfLines={1}>
                {t(mode === "day" ? "reports.sections.hourlyDetail" : "reports.sections.dailyDetail")}
              </Text>
              <Text variant="bodyMedium" style={styles.muted} numberOfLines={1}>
                {drilldown?.branch.branchName || drilldown?.branch.branchCode} · {drilldown?.branch.branchCode}
              </Text>
            </View>
            <IconButton icon="close" accessibilityLabel={t("actions.close")} onPress={() => setDrilldown(null)} />
          </View>

          <View style={styles.detailMetaRow}>
            <Text variant="bodySmall" style={styles.detailMetaText}>{getPeriodLabel(period)}</Text>
            <Text variant="bodySmall" style={styles.muted}>
              {t("reports.metrics.compare")} {queryParams.compareStartDate === queryParams.compareEndDate
                ? queryParams.compareStartDate
                : `${queryParams.compareStartDate} - ${queryParams.compareEndDate}`}
              {holidayAlignment ? (
                <Text variant="bodySmall" style={styles.detailHolidayNote}>
                  {` · ${holidayCompareText.noteText(holidayAlignment.note)}`}
                </Text>
              ) : null}
            </Text>
            {freshnessLabel ? <Text variant="bodySmall" style={styles.positiveText}>{freshnessLabel}</Text> : null}
          </View>

          {/* 汇总、累计曲线与口径切换放进列表头部，整张抽屉一起滚动；业务行仍是列表条目以保留首行可见计时。 */}
          <FlatList
            data={detailListRows}
            keyExtractor={(item) => item.id}
            renderItem={({ item, index }) => renderDetailRow(item, index)}
            initialNumToRender={12}
            maxToRenderPerBatch={16}
            windowSize={5}
            viewabilityConfig={detailViewabilityConfig}
            onViewableItemsChanged={onDetailViewableItemsChanged}
            bounces={false}
            style={styles.modalList}
            ListHeaderComponent={
              <View style={styles.detailListHeader}>
                <RevenueSummaryCard
                  title={t("reports.sections.branchSummary")}
                  caption={detailCutoffLabel
                    ? t("reports.cumulative.asOfShort", { time: detailCutoffLabel })
                    : undefined}
                  summary={selectedBranchSummary}
                />

                {detailChartModel && detailSeries ? (
                  <View style={styles.detailChartCard}>
                    <View style={styles.detailChartTitleRow}>
                      <Text variant="titleSmall" style={styles.sectionTitle}>
                        {t("reports.cumulative.title")}
                      </Text>
                      <Text variant="bodySmall" style={[styles.muted, styles.detailChartCaption]}>
                        {`${detailCutoff?.live
                          ? t("reports.cumulative.liveAt", { time: detailLiveTimeLabel ?? "" })
                          : t("reports.cumulative.dayTotal")} ${formatWholeMoney(getCumulativeTotals(detailSeries, FULL_DAY_CUTOFF_HOUR).revenue)}`}
                      </Text>
                    </View>
                    <CumulativeRevenueChart
                      model={detailChartModel}
                      markerHour={detailMarkerHour}
                      compareFullDayLabel={`${t("reports.cumulative.lyFullDay")} ${formatWholeMoney(
                        getCumulativeTotals(detailSeries, FULL_DAY_CUTOFF_HOUR).compareRevenue,
                      )}`}
                      accessibilityLabel={t("reports.cumulative.chartLabel", {
                        scope: drilldown?.branch.branchName || drilldown?.branch.branchCode || "",
                        time: formatHourLabel(detailMarkerHour),
                        current: formatWholeMoney(getCumulativeTotals(detailSeries, detailMarkerHour).revenue),
                        compare: formatWholeMoney(getCumulativeTotals(detailSeries, detailMarkerHour).compareRevenue),
                      })}
                    />
                  </View>
                ) : null}

                <View style={styles.detailSectionHeader}>
                  <Text variant="titleMedium" style={styles.sectionTitle}>
                    {t(mode === "day" ? "reports.sections.hourlyDetail" : "reports.sections.dailyDetail")}
                  </Text>
                  <Text variant="bodySmall" style={styles.muted}>
                    {t("reports.detailCount", { count: detailRows.length })}
                  </Text>
                </View>
                {drilldown?.type === "hourly" ? (
                  <SegmentedButtons
                    value={hourlyDetailMode}
                    onValueChange={(value) => setHourlyDetailMode(value as HourlyDetailMode)}
                    buttons={[
                      { value: "cumulative", label: t("reports.cumulative.cumulative") },
                      { value: "perHour", label: t("reports.cumulative.perHour") },
                    ]}
                  />
                ) : null}

                {detailComparePending ? (
                  <Text variant="labelSmall" style={styles.snapshotNotice}>
                    {t("reports.states.comparePendingNotice")}
                  </Text>
                ) : null}

                {detailShowingSnapshot && detailRows.length > 0 ? (
                  <Text variant="labelSmall" style={styles.snapshotNotice}>
                    {t("reports.states.showingSnapshot", {
                      time: formatReportSnapshotTime(detailSnapshot?.statisticUpdatedAt ?? null)
                        ?? t("reports.freshness.noSuccess"),
                    })}
                  </Text>
                ) : null}

              </View>
            }
            ListEmptyComponent={
              <View style={styles.summaryTableState}>
                {detailQuery.isLoading && detailRows.length === 0 ? (
                  <StateBox label={t("loading")} loading />
                ) : detailQuery.isError && detailRows.length === 0 ? (
                  <StateBox label={t("reports.states.errorTitle")} actionLabel={t("actions.retry")} onAction={retryDetail} />
                ) : detailPending && detailRows.length === 0 ? (
                  <StateBox
                    label={t(detailPollingExhausted
                      ? "reports.states.statisticsIncomplete"
                      : "reports.states.refreshingStatistics")}
                    actionLabel={detailPollingExhausted ? t("actions.retry") : undefined}
                    onAction={detailPollingExhausted ? retryDetail : undefined}
                  />
                ) : (
                  <StateBox label={t("reports.states.empty")} />
                )}
              </View>
            }
            ListFooterComponent={drilldown?.type === "hourly" && detailListRows.length > 0 ? (
              <Text variant="bodySmall" style={styles.detailFootnote}>
                {t("reports.cumulative.footnote")}
              </Text>
            ) : undefined}
          />
        </Modal>

        <Modal
          visible={
            branchPickerVisible
            && cashierStoreOptionsQuery.isSuccess
            && !cashierStoreOptionsQuery.isFetching
          }
          onDismiss={() => setBranchPickerVisible(false)}
          contentContainerStyle={styles.branchPickerSheet}
        >
          <View style={styles.sheetHandle} />
          <View style={styles.modalHeader}>
            <View style={styles.modalTitleBlock}>
              <Text variant="titleLarge" style={styles.title}>
                {t("reports.actions.selectBranch")}
              </Text>
              <Text variant="bodySmall" style={styles.muted}>
                {t("reports.branchCount", { count: rows.length })}
              </Text>
            </View>
            <IconButton
              icon="close"
              accessibilityLabel={t("actions.close")}
              onPress={() => setBranchPickerVisible(false)}
            />
          </View>

          <TextInput
            dense
            mode="outlined"
            value={branchPickerSearch}
            onChangeText={setBranchPickerSearch}
            placeholder={t("reports.actions.searchBranchPlaceholder")}
            accessibilityLabel={t("reports.actions.searchBranch")}
            left={<TextInput.Icon icon="magnify" />}
            right={branchPickerSearch ? (
              <TextInput.Icon
                icon="close"
                accessibilityLabel={t("reports.actions.clearSearch")}
                onPress={() => setBranchPickerSearch("")}
              />
            ) : undefined}
            style={styles.branchPickerSearchInput}
          />

          <Pressable
            style={[styles.branchPickerRow, branchPickerDraft.length === 0 ? styles.branchPickerRowSelected : null]}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: branchPickerDraft.length === 0 }}
            onPress={() => setBranchPickerDraft([])}
          >
            <View style={styles.detailRankColumn}>
              <TableText style={styles.rankText}>—</TableText>
            </View>
            <Text variant="bodyMedium" style={[styles.branchPickerName, styles.strongText]} numberOfLines={1}>
              {t("productReport.filters.allStores")}
            </Text>
            <BranchPickerCheckbox checked={branchPickerDraft.length === 0} />
          </Pressable>

          <FlatList
            data={branchPickerRows}
            keyExtractor={(row) => row.id}
            renderItem={({ item, index }) => {
              const selected = isStoreSelected(branchPickerDraft, item.branchCode);
              return (
                <Pressable
                  style={[styles.branchPickerRow, selected ? styles.branchPickerRowSelected : null]}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: selected }}
                  accessibilityLabel={t("reports.actions.selectBranchNamed", {
                    branch: item.branchName || item.branchCode,
                  })}
                  onPress={() => setBranchPickerDraft((current) => toggleStoreSelection(current, item.branchCode))}
                >
                  <View style={styles.detailRankColumn}>
                    <TableText style={styles.rankText}>{formatOrdinal(index)}</TableText>
                  </View>
                  <View style={styles.branchPickerName}>
                    <TableText style={styles.strongText}>{item.branchName || item.branchCode}</TableText>
                    <TableText style={styles.muted}>{item.branchCode}</TableText>
                  </View>
                  <TableText numeric style={styles.muted}>{formatWholeMoney(item.revenue)}</TableText>
                  <BranchPickerCheckbox checked={selected} />
                </Pressable>
              );
            }}
            initialNumToRender={14}
            maxToRenderPerBatch={14}
            windowSize={5}
            bounces={false}
            style={styles.branchPickerList}
          />

          <View style={styles.branchPickerFooter}>
            <Text variant="bodySmall" style={styles.muted} numberOfLines={1}>
              {branchPickerDraft.length === 0
                ? t("productReport.filters.allStores")
                : t("productReport.filters.selectedStores", { count: branchPickerDraft.length })}
            </Text>
            <View style={styles.branchPickerActions}>
              <Button
                mode="outlined"
                style={styles.branchPickerActionButton}
                contentStyle={styles.branchPickerActionContent}
                onPress={() => setBranchPickerVisible(false)}
              >
                {t("actions.cancel")}
              </Button>
              <Button
                mode="contained"
                style={[styles.branchPickerActionButton, styles.branchPickerActionPrimary]}
                contentStyle={styles.branchPickerActionContent}
                onPress={() => {
                  // 选满全部分店等同于「全部分店」，收敛成空数组。
                  setSelectedBranchCodes(normalizeStoreSelection(branchPickerDraft, cashierEnabledStoreCodes));
                  setBranchPickerSearch("");
                  setBranchPickerVisible(false);
                }}
              >
                {t("actions.confirm")}
              </Button>
            </View>
          </View>
        </Modal>
      </Portal>
    </View>
  );
}

function BranchPickerCheckbox({ checked }: { checked: boolean }) {
  return (
    <Icon
      source={checked ? "checkbox-marked" : "checkbox-blank-outline"}
      size={22}
      color={checked ? "#2563EB" : "#CBD5E1"}
    />
  );
}

function StateBox({
  label,
  actionLabel,
  onAction,
  loading = false,
}: {
  label: string;
  actionLabel?: string;
  onAction?: () => void;
  loading?: boolean;
}) {
  return (
    <View style={styles.stateBox}>
      {loading ? <ActivityIndicator /> : null}
      <Text variant="bodyMedium" style={styles.stateText}>
        {label}
      </Text>
      {actionLabel && onAction ? (
        <Button mode="contained" onPress={onAction}>
          {actionLabel}
        </Button>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#F7F8FA",
  },
  standaloneHeader: {
    paddingHorizontal: 12,
    paddingTop: 8,
  },
  title: {
    color: "#111827",
    fontWeight: "700",
  },
  muted: {
    color: "#6B7280",
  },
  positiveText: {
    // 与 GROWTH_COLORS.up 一致；#16A34A 在白底上对比度只有 3.3:1，小字看不清。
    color: "#15803D",
    fontWeight: "700",
  },
  snapshotNotice: {
    color: "#B45309",
    marginTop: 2,
  },
  sectionTitle: {
    color: "#111827",
    fontWeight: "700",
  },
  listHeader: {
    gap: 8,
    paddingTop: 4,
    paddingBottom: 6,
  },
  filtersCard: {
    gap: 9,
    padding: 10,
    borderWidth: 1,
    borderColor: REPORT_UI.border,
    borderRadius: 14,
    backgroundColor: REPORT_UI.card,
  },
  periodRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  periodSegment: {
    flexDirection: "row",
    gap: 2,
    padding: 3,
    borderRadius: 10,
    backgroundColor: "#F2F4F7",
  },
  periodSegmentItem: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  periodSegmentItemOn: {
    backgroundColor: REPORT_UI.accent,
  },
  periodSegmentText: {
    color: "#475467",
    fontSize: 13,
    fontWeight: "600",
  },
  periodSegmentTextOn: {
    color: "#FFFFFF",
  },
  dateNavigationButton: {
    width: 32,
    height: 32,
    margin: 0,
    borderColor: REPORT_UI.border,
    borderRadius: 10,
  },
  branchFilterButton: {
    minHeight: 40,
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderColor: REPORT_UI.border,
    borderRadius: 10,
    paddingLeft: 10,
    paddingRight: 6,
    backgroundColor: REPORT_UI.card,
  },
  branchFilterTextBlock: {
    flex: 1,
    minWidth: 0,
  },
  branchFilterChevron: {
    color: "#475569",
    fontSize: 17,
    lineHeight: 20,
  },
  datePicker: {
    flex: 1,
    minWidth: 0,
  },
  toolbar: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 6,
    rowGap: 8,
  },
  dateGroup: {
    flexGrow: 1,
    flexBasis: 240,
    minWidth: 240,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  quickGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  shortcutChip: {
    height: 34,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 9,
    borderWidth: 1,
    borderColor: REPORT_UI.border,
    borderRadius: 17,
    backgroundColor: REPORT_UI.card,
  },
  shortcutChipOn: {
    borderColor: "#B2CCFF",
    backgroundColor: REPORT_UI.accentSoft,
  },
  shortcutChipText: {
    color: REPORT_UI.subText,
    fontSize: 12.5,
    fontWeight: "600",
  },
  shortcutChipTextOn: {
    color: REPORT_UI.accent,
  },
  heroCard: {
    gap: 4,
    borderWidth: 1,
    borderColor: REPORT_UI.border,
    borderRadius: 14,
    padding: 12,
    backgroundColor: REPORT_UI.card,
  },
  heroTitleRow: {
    gap: 2,
  },
  heroCaption: {
    fontVariant: ["tabular-nums"],
  },
  heroMain: {
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: 8,
    marginTop: 4,
  },
  heroMainText: {
    flex: 1,
    minWidth: 0,
  },
  heroValue: {
    color: REPORT_UI.text,
    fontSize: 30,
    fontVariant: ["tabular-nums"],
    fontWeight: "800",
    letterSpacing: -0.6,
    lineHeight: 36,
  },
  heroPill: {
    marginBottom: 6,
  },
  kpiRow: {
    flexDirection: "row",
    gap: 8,
    marginTop: 8,
  },
  kpiTile: {
    flex: 1,
    minWidth: 0,
    gap: 1,
    borderWidth: 1,
    borderColor: REPORT_UI.divider,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    backgroundColor: REPORT_UI.tile,
  },
  kpiTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
  },
  kpiLabel: {
    flexShrink: 1,
    color: REPORT_UI.muted,
    fontWeight: "600",
  },
  kpiGrowth: {
    fontVariant: ["tabular-nums"],
    fontWeight: "700",
  },
  kpiValue: {
    color: REPORT_UI.text,
    fontSize: 18,
    fontVariant: ["tabular-nums"],
    fontWeight: "800",
  },
  summaryCard: {
    overflow: "hidden",
    borderWidth: 1,
    borderColor: "#E2E8F0",
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingTop: 8,
    backgroundColor: "#FFFFFF",
  },
  cardTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingBottom: 6,
    borderBottomWidth: 1,
    borderBottomColor: "#E2E8F0",
  },
  summaryGrid: {
    paddingTop: 2,
    minWidth: 346,
    flexGrow: 1,
  },
  summaryGridContent: {
    minWidth: 346,
    flexGrow: 1,
  },
  summaryRow: {
    minHeight: 21,
    flexDirection: "row",
    alignItems: "center",
    borderBottomWidth: 1,
    borderBottomColor: "#EEF2F7",
  },
  summaryLastRow: {
    borderBottomWidth: 0,
  },
  summaryLabelColumn: {
    // 58px 才能完整放下 Current / Growth（原 50px 会截成 Curr… / Grow…）。
    width: 58,
    minWidth: 0,
    paddingHorizontal: 2,
  },
  summaryMetricColumn: {
    flex: 1,
    minWidth: 96,
    flexShrink: 0,
    paddingHorizontal: 3,
  },
  summaryValue: {
    color: "#111827",
    fontSize: 14,
    fontWeight: "700",
  },
  rankingTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 4,
    paddingTop: 2,
  },
  rankingActions: {
    minWidth: 0,
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
  },
  rankingStatusText: {
    flexShrink: 1,
  },
  rankingSearchButton: {
    width: 44,
    height: 44,
    margin: 0,
  },
  rankingSearchInput: {
    marginHorizontal: 4,
    backgroundColor: "#FFFFFF",
  },
  rankCard: {
    minHeight: 64,
    gap: 6,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderBottomWidth: 1,
    borderColor: REPORT_UI.border,
    paddingHorizontal: 10,
    paddingVertical: 10,
    backgroundColor: REPORT_UI.card,
  },
  rankCardFirst: {
    borderTopWidth: 1,
    borderTopLeftRadius: 14,
    borderTopRightRadius: 14,
  },
  rankCardLast: {
    borderBottomLeftRadius: 14,
    borderBottomRightRadius: 14,
  },
  rankCardPressed: {
    backgroundColor: "#F5F8FF",
  },
  rankCardTop: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  rankCardName: {
    flex: 1,
    minWidth: 0,
  },
  rankNameText: {
    color: REPORT_UI.text,
    fontSize: 14.5,
    fontWeight: "700",
    lineHeight: 19,
  },
  rankCardAmount: {
    flexShrink: 0,
    alignItems: "flex-end",
  },
  rankCardAmountLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  rankAmountText: {
    color: REPORT_UI.text,
    fontSize: 16,
    fontWeight: "800",
  },
  rankBarTrack: {
    height: 4,
    marginLeft: 32,
    overflow: "hidden",
    borderRadius: 2,
    backgroundColor: "#F2F4F7",
  },
  rankBarFill: {
    height: 4,
    borderRadius: 2,
    backgroundColor: REPORT_UI.accentBar,
  },
  rankMetricsRow: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 16,
    marginLeft: 32,
    paddingRight: 14,
  },
  rankMetric: {
    flexShrink: 1,
    color: REPORT_UI.text,
    fontSize: 12,
    fontVariant: ["tabular-nums"],
  },
  chevronText: {
    position: "absolute",
    right: 5,
    bottom: 8,
    color: "#98A2B3",
    fontSize: 20,
    lineHeight: 22,
  },
  compactGrowthText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: "700",
  },
  detailCard: {
    gap: 4,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderBottomWidth: 1,
    borderColor: REPORT_UI.border,
    paddingHorizontal: 10,
    paddingVertical: 9,
    backgroundColor: REPORT_UI.card,
  },
  detailCardFirst: {
    borderTopWidth: 1,
    borderTopLeftRadius: 14,
    borderTopRightRadius: 14,
  },
  detailCardLast: {
    borderBottomLeftRadius: 14,
    borderBottomRightRadius: 14,
  },
  detailCardTop: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  detailPeriodColumn: {
    // 周/月抽屉保留完整日期（YYYY-MM-DD）和星期：粗体日期约 84 宽，窄于它会折行并把星期挤掉。
    width: 90,
    flexShrink: 0,
  },
  detailAmountColumn: {
    flex: 1,
    minWidth: 0,
    alignItems: "flex-start",
  },
  detailAmountLeft: {
    textAlign: "left",
  },
  detailAmountText: {
    fontSize: 14.5,
    fontWeight: "800",
  },
  detailGrowthColumn: {
    flexShrink: 0,
    alignItems: "flex-end",
    paddingTop: 1,
  },
  detailMetricsLine: {
    marginLeft: 32,
    color: REPORT_UI.text,
    fontSize: 11.5,
    fontVariant: ["tabular-nums"],
  },
  rankText: {
    color: "#64748B",
    fontVariant: ["tabular-nums"],
  },
  detailRankColumn: {
    width: 23,
    minWidth: 0,
  },
  summaryTableState: {
    overflow: "hidden",
    borderWidth: 1,
    borderColor: REPORT_UI.border,
    borderRadius: 14,
    backgroundColor: REPORT_UI.card,
  },
  tableCellText: {
    color: "#111827",
    fontVariant: ["tabular-nums"],
  },
  numericText: {
    textAlign: "right",
  },
  strongText: {
    fontWeight: "700",
  },
  headerText: {
    color: "#374151",
    fontWeight: "700",
  },
  weekdayText: {
    color: "#2563EB",
    fontWeight: "700",
  },
  listContent: {
    paddingHorizontal: 12,
  },
  tableList: {
    flex: 1,
  },
  stateBox: {
    minHeight: 96,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    padding: 16,
  },
  stateText: {
    color: "#64748B",
  },
  bottomSheet: {
    alignSelf: "stretch",
    height: "90%",
    marginTop: "auto",
    marginHorizontal: 0,
    marginBottom: 0,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: "#E2E8F0",
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    paddingHorizontal: 12,
    paddingTop: 6,
    paddingBottom: 16,
    backgroundColor: "#FFFFFF",
  },
  sheetHandle: {
    alignSelf: "center",
    width: 44,
    height: 5,
    marginBottom: 4,
    borderRadius: 3,
    backgroundColor: "#CBD5E1",
  },
  modalList: {
    flex: 1,
    minHeight: 0,
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  modalTitleBlock: {
    flex: 1,
    minWidth: 0,
  },
  detailMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
    paddingBottom: 8,
  },
  detailHolidayNote: {
    color: REPORT_UI.accent,
    fontWeight: "600",
  },
  detailPairedDay: {
    color: REPORT_UI.accent,
    fontSize: 11.5,
    lineHeight: 16,
    fontVariant: ["tabular-nums"],
  },
  detailMetaText: {
    color: "#111827",
    fontVariant: ["tabular-nums"],
  },
  detailSectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingTop: 10,
    paddingBottom: 6,
  },
  branchPickerSheet: {
    alignSelf: "stretch",
    height: "72%",
    marginTop: "auto",
    marginHorizontal: 0,
    marginBottom: 0,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: "#E2E8F0",
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    paddingHorizontal: 12,
    paddingTop: 6,
    paddingBottom: 16,
    backgroundColor: "#FFFFFF",
  },
  branchPickerList: {
    flex: 1,
    minHeight: 0,
  },
  branchPickerSearchInput: {
    marginBottom: 6,
    backgroundColor: "#FFFFFF",
  },
  branchPickerRow: {
    minHeight: 54,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderBottomWidth: 1,
    borderBottomColor: "#E5E7EB",
    paddingHorizontal: 8,
    backgroundColor: "#FFFFFF",
  },
  branchPickerRowSelected: {
    backgroundColor: "#EFF6FF",
  },
  branchPickerName: {
    flex: 1,
    minWidth: 0,
  },
  branchPickerFooter: {
    gap: 8,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: "#E5E7EB",
  },
  branchPickerActions: {
    flexDirection: "row",
    gap: 8,
  },
  branchPickerActionButton: {
    flex: 1,
  },
  branchPickerActionPrimary: {
    flex: 2,
  },
  branchPickerActionContent: {
    minHeight: 44,
  },
  rankingCutoffRow: {
    flexDirection: "row",
    paddingHorizontal: 4,
    paddingBottom: 2,
  },
  rankingCutoffPill: {
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: "#EAF2FF",
  },
  rankingCutoffText: {
    flexShrink: 1,
    color: "#073B83",
    fontWeight: "600",
  },
  detailListHeader: {
    gap: 8,
  },
  detailChartCard: {
    gap: 6,
    borderWidth: 1,
    borderColor: "#E2E8F0",
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingTop: 8,
    paddingBottom: 10,
    backgroundColor: "#FFFFFF",
  },
  detailChartTitleRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 8,
  },
  detailChartCaption: {
    flexShrink: 1,
    textAlign: "right",
  },
  detailCutoffRow: {
    backgroundColor: "#EFF6FF",
  },
  detailUpcomingRow: {
    backgroundColor: "#FAFBFC",
  },
  detailLiveValue: {
    color: "#344054",
    fontWeight: "700",
  },
  detailLiveTag: {
    alignSelf: "flex-start",
    marginTop: 2,
    paddingHorizontal: 6,
    borderRadius: 999,
    overflow: "hidden",
    backgroundColor: "#E7F6EC",
    color: "#054F31",
    fontSize: 10,
    lineHeight: 16,
    fontWeight: "700",
  },
  detailFootnote: {
    color: "#6B7280",
    paddingTop: 10,
    paddingHorizontal: 2,
  },
});
