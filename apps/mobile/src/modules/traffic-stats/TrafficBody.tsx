// 客流统计页主体：把一份 TrafficOverview 渲染成「汇总卡 + 曲线卡 + 辅助卡 + 明细表 + 说明」。
// 今天 / 本周 / 本月三个视图共用同一套卡片，只是数据与曲线不同（见 metrics.ts 的口径说明）。
// 有营业额权限（overview.salesIncluded）时：汇总卡加营业额、客单数；曲线可切换人次 / 营业额 / 客单数；
// 明细表三项并排、每格上行当期下行对照（口径见 sales.ts）。没有权限时页面与以前完全一样。
import { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Text } from "react-native-paper";
import { Notice } from "@/modules/face-match/ui";
import type { AppLanguage } from "@/shared/i18n/types";
import { formatWholeMoney } from "@/modules/reports/format";
import { HB_COLORS } from "@/shared/theme/tokens";
import { niceScale, seriesMax } from "./chart-model";
import {
  buildProfileChart,
  busiestDay,
  dailyAverage,
  dailyAverageUnique,
  findPeak,
  formatAverage,
  formatCount,
  formatHourRange,
  hourlyVisits,
  resolveCompare,
  type DailyChartModel,
  type HourlyChartModel,
  weekdayAverages,
  weekendAverage,
} from "./metrics";
import {
  formatClock,
  formatMonthDay,
  formatShortSlash,
  isComparedWithLastWeek,
  isFutureDate,
  parseAsOf,
  weekdayLabel,
  weekdayLabels,
} from "./period";
import {
  TRAFFIC_METRICS,
  averageOrderValue,
  buildMetricDailyChart,
  buildMetricHourlyChart,
  completedSalesHourCount,
  daySalesDisplay,
  formatAverageOrderValue,
  formatMetricValue,
  formatMoneyTick,
  hourSalesDisplay,
  isSalesHourComplete,
  ordersPer100Visits,
  resolveSalesCompare,
  salesUpdatedParts,
  trendOf,
  type SalesCompare,
  type TrafficMetric,
} from "./sales";
import { TRAFFIC_CHART_COLORS, TrafficLineChart, type LineChartTooltip } from "./TrafficLineChart";
import { TrafficBarChart } from "./TrafficBarChart";
import {
  CardHeader,
  ChartNote,
  CompositionBar,
  DetailTable,
  EstimateTag,
  HeroCard,
  InlineTag,
  LegendRow,
  LinkButton,
  MetricSwitch,
  StackCell,
  StackHint,
  StackLabel,
  TrafficCard,
  type HeroKpi,
  type HeroRatio,
  type HeroSales,
  type TableColumn,
  type TableRow,
} from "./traffic-parts";
import type { TrafficOverview } from "./types";

type Translate = (key: string, options?: Record<string, unknown>) => string;

export interface TrafficBodyProps {
  overview: TrafficOverview;
  language: AppLanguage;
  t: Translate;
  storeLabel: string;
  selectedIndex: number | null;
  onSelect: (index: number | null) => void;
  tableExpanded: boolean;
  onToggleTable: () => void;
}

/** 明细表折叠时最多显示的行数。 */
const COLLAPSED_ROWS = 7;
const HOURLY_COLLAPSED_ROWS = 6;

/** 曲线卡收到的数据切换状态（只有带营业额时才会切到营业额 / 客单数）。 */
interface MetricProps {
  metric: TrafficMetric;
  onMetricChange: (metric: TrafficMetric) => void;
}

export function TrafficBody(props: TrafficBodyProps) {
  const { overview, t } = props;
  const dedup = overview.trafficDedupEnabled;
  const compare = useMemo(() => resolveCompare(overview), [overview]);
  const salesCompare = useMemo(() => resolveSalesCompare(overview), [overview]);
  // 选中的数据在切换今天 / 本周 / 本月时保留；没有营业额权限时恒为人次。
  const [metric, setMetric] = useState<TrafficMetric>("visits");
  const activeMetric: TrafficMetric = overview.salesIncluded ? metric : "visits";
  const metricProps: MetricProps = { metric: activeMetric, onMetricChange: setMetric };

  return (
    <View>
      <HeroCard
        label={heroLabel(overview, t)}
        value={formatCount(overview.current.total.visitCount)}
        unit={t("unit.visits")}
        percent={compare?.percent ?? null}
        compareText={compareText(overview, compare, props.language, t)}
        kpis={buildKpis(overview, props.language, t)}
        sales={overview.salesIncluded ? buildHeroSales(overview, salesCompare, props.language, t) : undefined}
      />
      {overview.period === "day" ? <DayCards {...props} {...metricProps} /> : <MultiDayCards {...props} {...metricProps} />}
      <Notice tone="warning" icon="information-outline" text={t(dedup ? "notice.estimateDedup" : "notice.estimatePlain")} style={styles.notice} />
      <BasisCard overview={overview} language={props.language} t={t} />
    </View>
  );
}

// ───────────── 汇总卡文案 ─────────────

function heroLabel(overview: TrafficOverview, t: Translate): string {
  if (overview.period === "day") return t("hero.day");
  const live = overview.isCurrent;
  return t(`hero.${overview.period}${live ? "Live" : "Past"}`);
}

function compareText(overview: TrafficOverview, compare: ReturnType<typeof resolveCompare>, language: AppLanguage, t: Translate): string {
  if (!compare) return t(overview.isCurrent ? "compare.notYet" : "compare.noBase");
  if (compare.percent === null) return t("compare.noBase");
  const { basis } = compare;
  if (overview.period === "day" && isComparedWithLastWeek(overview)) {
    return basis.kind === "hours"
      ? t("compare.hoursLastWeek", { weekday: weekdayLabel(overview.prevFrom, language), time: formatClock(basis.throughHour) })
      : t("compare.fullDayLastWeek", { date: formatMonthDay(overview.prevFrom, language) });
  }
  if (basis.kind === "hours") return t("compare.hours", { time: formatClock(basis.throughHour) });
  if (basis.kind === "days") return t(overview.period === "week" ? "compare.daysWeek" : "compare.daysMonth", { days: basis.days });
  return t(overview.period === "day" ? "compare.fullDay" : overview.period === "week" ? "compare.fullWeek" : "compare.fullMonth");
}

function buildKpis(overview: TrafficOverview, language: AppLanguage, t: Translate): HeroKpi[] {
  const none = t("kpi.none");
  const dedup = overview.trafficDedupEnabled;
  const visits = t("unit.visits");
  if (overview.period === "day") {
    const total = overview.current.total;
    const peak = findPeak(hourlyVisits(overview.current.hours));
    const peakKpi: HeroKpi = {
      key: "peak",
      label: t("kpi.peakHour"),
      value: peak ? formatClock(peak.hour) : none,
      suffix: peak ? `${peak.value} ${visits}` : undefined,
    };
    return dedup
      ? [
          { key: "unique", label: t("kpi.uniqueVisitors"), value: formatCount(total.uniqueVisitorCount), estimateTag: t("kpi.estimate") },
          { key: "repeat", label: t("kpi.repeat"), value: formatCount(total.repeatCount) },
          peakKpi,
        ]
      : [
          { key: "staff", label: t("kpi.staffExcluded"), value: formatCount(total.staffMatchCount) },
          { key: "invalid", label: t("kpi.invalid"), value: formatCount(total.lowQualityCount + total.apiFailureCount) },
          peakKpi,
        ];
  }

  const average = dailyAverage(overview);
  const busiest = busiestDay(overview);
  const busiestLabel = busiest ? (overview.period === "week" ? weekdayLabel(busiest.date, language) : formatMonthDay(busiest.date, language)) : none;
  const thirdUnique = overview.period === "week" && dedup;
  const uniqueAverage = dailyAverageUnique(overview);
  const weekend = weekendAverage(overview);
  return [
    { key: "average", label: t("kpi.dailyAverage"), value: average === null ? none : formatCount(average) },
    {
      key: "busiest",
      label: t("kpi.busiestDay"),
      value: busiestLabel,
      suffix: busiest ? String(busiest.counts.visitCount) : undefined,
    },
    thirdUnique
      ? { key: "uniqueAverage", label: t("kpi.averageUnique"), value: uniqueAverage === null ? none : formatCount(uniqueAverage), estimateTag: t("kpi.estimate") }
      : { key: "weekend", label: t("kpi.weekendAverage"), value: weekend === null ? none : formatCount(weekend) },
  ];
}

/** 营业额涨跌的对照说明（短，放得进半栏）：上周二同时段 / 上周同期 / 前一周同日 …… */
function salesBasisLabel(overview: TrafficOverview, language: AppLanguage, t: Translate): string {
  if (overview.period === "day") {
    if (isComparedWithLastWeek(overview)) {
      return overview.isCurrent
        ? t("sales.basis.hoursLastWeek", { weekday: weekdayLabel(overview.prevFrom, language) })
        : t("sales.basis.weekBefore");
    }
    return t(overview.isCurrent ? "sales.basis.hoursYesterday" : "sales.basis.previousDay");
  }
  const live = overview.isCurrent ? "Live" : "Past";
  return t(`sales.basis.${overview.period}${live}`);
}

/**
 * 汇总卡的营业额 / 客单数两栏 + 两行比率。大数字是当期至今的合计；涨跌只比已统计完整的时间（见 sales.ts），
 * 旁边放的是对照期整段合计（上周二全天 / 上周全周），不放同期值——同期值和「至今」合计放在一起像算错了。
 */
function buildHeroSales(overview: TrafficOverview, compare: SalesCompare | null, language: AppLanguage, t: Translate): HeroSales {
  const legend = legendLabels(overview, language, t);
  const basis = salesBasisLabel(overview, language, t);
  const total = overview.current.salesTotal ?? { amount: 0, orderCount: 0 };
  const previousTotal = overview.previous.salesTotal;
  const wholeKey = overview.period === "day" ? "sales.wholeDay" : overview.period === "week" ? "sales.wholeWeek" : "sales.wholeMonth";
  const whole = t(wholeKey, { label: legend.compare });
  const fallback = compare ? t("sales.noBase") : t(overview.isCurrent ? "sales.notYet" : "sales.noBase");
  const vs = t("sales.vs", { basis });

  const ratios: HeroRatio[] = [];
  if (compare) {
    const ordersUnit = (value: number) => t("sales.ordersUnit", { value });
    const conversion = ordersPer100Visits(compare.orders.current, compare.visits.current);
    const conversionBase = ordersPer100Visits(compare.orders.previous, compare.visits.previous);
    if (conversion !== null) {
      ratios.push({
        key: "conversion",
        label: t("sales.conversion"),
        value: ordersUnit(conversion),
        base: conversionBase === null ? null : t("sales.ratioBase", { basis, value: ordersUnit(conversionBase) }),
      });
    }
    const aov = averageOrderValue(compare.amount.current, compare.orders.current);
    const aovBase = averageOrderValue(compare.amount.previous, compare.orders.previous);
    if (aov !== null) {
      ratios.push({
        key: "aov",
        label: t("sales.averageOrder"),
        value: formatAverageOrderValue(aov),
        base: aovBase === null ? null : t("sales.ratioBase", { basis, value: formatAverageOrderValue(aovBase) }),
      });
    }
  }

  return {
    items: [
      {
        key: "sales",
        label: t("sales.amount"),
        value: formatWholeMoney(total.amount),
        percent: compare?.amount.percent ?? null,
        compareText: compare?.amount.percent != null ? vs : fallback,
        baseline: previousTotal ? `${whole} ${formatWholeMoney(previousTotal.amount)}` : null,
      },
      {
        key: "orders",
        label: t("sales.orders"),
        value: formatCount(total.orderCount),
        percent: compare?.orders.percent ?? null,
        compareText: compare?.orders.percent != null ? vs : fallback,
        baseline: previousTotal ? `${whole} ${formatCount(previousTotal.orderCount)}` : null,
      },
    ],
    ratios,
    // 中文全角括号自带间距；英文括号前要空一格。
    ratioJoiner: language === "en" ? " " : "",
  };
}

function legendLabels(overview: TrafficOverview, language: AppLanguage, t: Translate): { current: string; compare: string } {
  const key = overview.period === "day" ? "Day" : overview.period === "week" ? "Week" : "Month";
  if (overview.period === "day") {
    if (isComparedWithLastWeek(overview)) {
      // 「上周一」只对今天成立；翻看历史日时对照日不在上周，改用「前一周同日」。
      return overview.isCurrent
        ? { current: t("legend.today"), compare: t("legend.lastWeekday", { weekday: weekdayLabel(overview.prevFrom, language) }) }
        : { current: t("legend.selectedDay"), compare: t("legend.weekBefore") };
    }
    return overview.isCurrent
      ? { current: t("legend.today"), compare: t("legend.yesterday") }
      : { current: t("legend.selectedDay"), compare: t("legend.previousDay") };
  }
  const name = overview.period === "week" ? "Week" : "Month";
  return overview.isCurrent
    ? { current: t(`legend.this${name}`), compare: t(`legend.last${name}`) }
    : { current: t(`legend.selected${key}`), compare: t(`legend.previous${key}`) };
}

// ───────────── 今天 ─────────────

/** 曲线卡顶部：标题 + 图例；带营业额时标题改成「走势」，下面加人次 / 营业额 / 客单数切换。 */
function ChartHeader({
  overview,
  t,
  titleKey,
  trendTitleKey,
  legend,
  metric,
  onMetricChange,
}: {
  overview: TrafficOverview;
  t: Translate;
  titleKey: string;
  trendTitleKey: string;
  legend: { current: string; compare: string };
} & MetricProps) {
  return (
    <View>
      <CardHeader
        title={t(overview.salesIncluded ? trendTitleKey : titleKey)}
        right={<LegendRow current={legend.current} compare={legend.compare} />}
      />
      {overview.salesIncluded ? (
        <MetricSwitch
          value={metric}
          options={TRAFFIC_METRICS.map((key) => ({ key, label: t(`metric.${key}`) }))}
          onChange={onMetricChange}
          accessibilityLabel={t("metric.switch")}
        />
      ) : null}
    </View>
  );
}

/** 曲线峰值标注：model.current 是横轴窗口内的序列，下标就是图上的位置。 */
function chartPeak(model: HourlyChartModel | DailyChartModel, metric: TrafficMetric) {
  const peak = findPeak(model.current);
  return peak ? { index: peak.hour, label: metric === "visits" ? String(peak.value) : formatMetricValue(metric, peak.value) } : null;
}

function DayCards({
  overview,
  language,
  t,
  storeLabel,
  selectedIndex,
  onSelect,
  tableExpanded,
  onToggleTable,
  metric,
  onMetricChange,
}: TrafficBodyProps & MetricProps) {
  const model = useMemo(() => buildMetricHourlyChart(overview, metric), [overview, metric]);
  const scale = useMemo(() => niceScale(seriesMax(model.current, model.previous)), [model]);
  const legend = legendLabels(overview, language, t);
  const dedup = overview.trafficDedupEnabled;
  const withSales = overview.salesIncluded;
  const asOf = overview.isCurrent ? parseAsOf(overview.asOfLocal) : null;
  const total = overview.current.total;
  const noData = total.captureCount === 0;
  // 明细表高亮进店人次最高的那一小时（不随曲线切换变）；findPeak 对 24 项求，下标就是小时。
  const visitPeak = findPeak(hourlyVisits(overview.current.hours).map((value, hour) => (asOf && hour > asOf.hour ? null : value)));
  const salesThrough = completedSalesHourCount(overview);
  const metricLabel = t(`metric.${metric}`);

  const tooltipFor = (index: number): LineChartTooltip | null => {
    const hour = model.window.start + index;
    const current = model.current[index];
    const previous = model.previous[index];
    const dots: LineChartTooltip["dots"] = [];
    if (current !== null) dots.push({ value: current, color: TRAFFIC_CHART_COLORS.current });
    if (previous !== undefined) dots.push({ value: previous, color: TRAFFIC_CHART_COLORS.compare });
    const live = model.partialIndex === index || (asOf !== null && hour === asOf.hour) ? t("tooltip.inProgress") : "";
    const reached = asOf === null || hour <= asOf.hour;

    if (!withSales) {
      const lines: string[] = [];
      if (current !== null) lines.push(t("tooltip.visits", { label: legend.current, value: current }));
      if (previous !== undefined) lines.push(t("tooltip.visits", { label: legend.compare, value: previous }));
      if (dedup && current !== null) {
        lines.push(t("tooltip.unique", { value: overview.current.hours[hour].counts.uniqueVisitorCount }));
      }
      return { title: `${formatHourRange(hour)}${live}`, lines, dots };
    }

    // 带营业额：同一小时三项一起列出（表格式），今天还没统计的营业额显示「—」。
    const now = overview.current.hours[hour];
    const before = overview.previous.hours[hour];
    const money = (value: number | null) => (value === null ? "—" : formatWholeMoney(value));
    const count = (value: number | null) => (value === null ? "—" : formatCount(value));
    const grid: string[][] = [
      [`${formatHourRange(hour)}${live}`, legend.current, legend.compare],
      [t("tooltip.visitsLabel"), count(reached ? now.counts.visitCount : null), count(before.counts.visitCount)],
      [t("sales.amount"), money(hourSalesDisplay(overview, hour, "sales")), money(before.sales?.amount ?? 0)],
      [t("sales.orders"), count(hourSalesDisplay(overview, hour, "orders")), count(before.sales?.orderCount ?? 0)],
    ];
    if (dedup && reached) grid.push([t("tooltip.uniqueLabel"), count(now.counts.uniqueVisitorCount), ""]);
    return { title: grid[0][0], lines: [], grid, dots };
  };

  // 明细表：只列到当前小时（今天）或整个窗口（历史日）；折叠时只留最近 6 行。
  const lastHour = asOf ? Math.min(asOf.hour, model.window.end) : model.window.end;
  const allRows: TableRow[] = [];
  for (let hour = model.window.start; hour <= lastHour; hour += 1) {
    const current = overview.current.hours[hour].counts.visitCount;
    const previous = overview.previous.hours[hour].counts.visitCount;
    const live = asOf !== null && hour === asOf.hour;
    const strong = visitPeak !== null && hour === visitPeak.hour;
    if (withSales) {
      const salesCell = (key: "sales" | "orders") => {
        const value = hourSalesDisplay(overview, hour, key);
        const before = overview.previous.hours[hour].sales;
        const previousValue = key === "sales" ? (before?.amount ?? 0) : (before?.orderCount ?? 0);
        return (
          <StackCell
            key={key}
            value={value === null ? null : formatMetricValue(key, value)}
            previous={formatMetricValue(key, previousValue)}
            // 还没统计完整的小时只显示数，不比涨跌。
            trend={isSalesHourComplete(overview, hour) ? trendOf(value, previousValue) : null}
            strong={strong}
          />
        );
      };
      allRows.push({
        key: String(hour),
        highlight: strong,
        cells: [
          <StackLabel key="hour" title={formatHourRange(hour)} tag={live ? t("table.inProgress") : null} strong={strong} />,
          <StackCell
            key="visits"
            value={formatCount(current)}
            previous={formatCount(previous)}
            trend={live ? null : trendOf(current, previous)}
            strong={strong}
          />,
          salesCell("sales"),
          salesCell("orders"),
        ],
      });
      continue;
    }
    const delta = current - previous;
    allRows.push({
      key: String(hour),
      highlight: strong,
      cells: [
        <View key="hour" style={styles.rowLabel}>
          <Text style={[styles.cellText, strong ? styles.cellStrong : null]} numberOfLines={1}>
            {formatHourRange(hour)}
          </Text>
          {live ? <InlineTag label={t("table.inProgress")} /> : null}
        </View>,
        String(current),
        String(previous),
        live ? "—" : `${delta > 0 ? "+" : ""}${delta}`,
      ],
    });
  }
  const rows = tableExpanded ? allRows : allRows.slice(-HOURLY_COLLAPSED_ROWS);
  const columns: TableColumn[] = withSales
    ? [
        { key: "hour", label: t("table.hour") },
        { key: "visits", label: t("table.visitsShort"), width: 56 },
        { key: "sales", label: t("sales.amount"), width: 74 },
        { key: "orders", label: t("sales.orders"), width: 56 },
      ]
    : [
        { key: "hour", label: t("table.hour") },
        { key: "current", label: legend.current, width: 68 },
        { key: "compare", label: legend.compare, width: 76 },
        { key: "delta", label: t("table.delta"), width: 44 },
      ];

  const chartNote = (() => {
    if (metric === "visits" || !asOf) {
      return asOf ? t("chart.hourlyLiveHint", { hour: asOf.hour, time: formatClock(asOf.hour, asOf.minute) }) : t("chart.hourlyHint");
    }
    return salesThrough > 0
      ? t("chart.salesThroughHint", { metric: metricLabel, time: formatClock(salesThrough) })
      : t("chart.salesNotYetHint");
  })();
  const totalLabel =
    metric === "visits"
      ? formatCount(total.visitCount)
      : formatMetricValue(metric, metric === "sales" ? (overview.current.salesTotal?.amount ?? 0) : (overview.current.salesTotal?.orderCount ?? 0));

  return (
    <View>
      <TrafficCard>
        <ChartHeader
          overview={overview}
          t={t}
          titleKey="chart.hourlyTitle"
          trendTitleKey="chart.hourlyTrendTitle"
          legend={legend}
          metric={metric}
          onMetricChange={onMetricChange}
        />
        {noData ? (
          <ChartNote text={t("chart.noDataToday", { label: legend.compare })} />
        ) : null}
        <TrafficLineChart
          count={model.current.length}
          yMax={scale.max}
          yStep={scale.step}
          series={[
            { values: model.previous, color: TRAFFIC_CHART_COLORS.compare, dashed: true },
            { values: model.current, color: TRAFFIC_CHART_COLORS.current, area: true, partialIndex: model.partialIndex },
          ]}
          labelFor={(index) => String(model.window.start + index)}
          labelIndexes={model.current.map((_, index) => index).filter((index) => (model.window.start + index) % 2 === 0)}
          nowIndex={model.nowIndex}
          nowLabel={model.nowLabel}
          peak={chartPeak(model, metric)}
          selectedIndex={selectedIndex}
          onSelect={onSelect}
          tooltipFor={tooltipFor}
          tooltipOnLeft={model.nowIndex !== null}
          formatTick={metric === "sales" ? formatMoneyTick : undefined}
          accessibilityLabel={
            metric === "visits"
              ? t("a11y.hourlyChart", { store: storeLabel, total: totalLabel })
              : t("a11y.hourlyMetricChart", { store: storeLabel, metric: metricLabel, total: totalLabel })
          }
        />
        <ChartNote text={chartNote} />
      </TrafficCard>

      {dedup && total.uniqueVisitorCount + total.repeatCount > 0 ? (
        <TrafficCard>
          <CardHeader title={t("composition.title")} hint={t("composition.hint")} />
          <CompositionBar
            first={total.uniqueVisitorCount}
            repeat={total.repeatCount}
            firstLabel={t("composition.first")}
            repeatLabel={t("composition.repeat")}
          />
        </TrafficCard>
      ) : null}

      <TrafficCard>
        <CardHeader
          title={t("table.hourlyTitle")}
          hint={withSales ? undefined : t("table.unit")}
          right={
            withSales ? (
              <StackHint top={t("table.stackTop", { label: legend.current })} bottom={t("table.stackBottom", { label: legend.compare })} />
            ) : undefined
          }
        />
        <DetailTable columns={columns} rows={rows} />
        {allRows.length > HOURLY_COLLAPSED_ROWS ? (
          <LinkButton
            label={tableExpanded ? t("table.collapse") : t("table.expand", { count: allRows.length })}
            onPress={onToggleTable}
          />
        ) : null}
      </TrafficCard>
    </View>
  );
}

// ───────────── 本周 / 本月 ─────────────

function MultiDayCards({
  overview,
  language,
  t,
  storeLabel,
  selectedIndex,
  onSelect,
  tableExpanded,
  onToggleTable,
  metric,
  onMetricChange,
}: TrafficBodyProps & MetricProps) {
  const daily = useMemo(() => buildMetricDailyChart(overview, metric), [overview, metric]);
  const profile = useMemo(() => buildProfileChart(overview), [overview]);
  const scale = useMemo(() => niceScale(seriesMax(daily.current, daily.previous)), [daily]);
  const profileScale = useMemo(() => niceScale(profile ? seriesMax(profile.values) : 0), [profile]);
  const weekdayValues = useMemo(() => (overview.period === "month" ? weekdayAverages(overview) : null), [overview]);
  const legend = legendLabels(overview, language, t);
  const dedup = overview.trafficDedupEnabled;
  const isWeek = overview.period === "week";
  const dayLabel = (date: string) => (isWeek ? weekdayLabel(date, language) : String(Number(date.slice(8, 10))));
  const count = daily.dates.length;
  const noData = overview.current.total.captureCount === 0;
  const withSales = overview.salesIncluded;
  const metricLabel = t(`metric.${metric}`);

  const tooltipFor = (index: number): LineChartTooltip | null => {
    const date = daily.dates[index];
    if (!date) return null;
    const current = daily.current[index];
    const previous = daily.previous[index];
    const lines: string[] = [];
    const dots: LineChartTooltip["dots"] = [];
    if (current !== null) dots.push({ value: current, color: TRAFFIC_CHART_COLORS.current });
    if (previous !== null) dots.push({ value: previous, color: TRAFFIC_CHART_COLORS.compare });
    const live = daily.partialIndex === index ? t("tooltip.inProgress") : "";
    const title = `${formatMonthDay(date, language)} ${weekdayLabel(date, language)}${live}`;

    if (withSales) {
      // 带营业额：这一天三项一起列（表格式），今天之后的日子显示「—」。
      const day = overview.current.days[index];
      const before = overview.previous.days[index];
      const future = overview.isCurrent && isFutureDate(date, overview.today);
      const count = (value: number | null | undefined) => (value == null ? "—" : formatCount(value));
      const money = (value: number | null | undefined) => (value == null ? "—" : formatWholeMoney(value));
      const grid: string[][] = [
        [title, legend.current, legend.compare],
        [t("tooltip.visitsLabel"), count(future ? null : day.counts.visitCount), count(before?.counts.visitCount)],
        [t("sales.amount"), money(daySalesDisplay(overview, day, "sales")), money(before?.sales?.amount)],
        [t("sales.orders"), count(daySalesDisplay(overview, day, "orders")), count(before?.sales?.orderCount)],
      ];
      if (dedup && !future) grid.push([t("tooltip.uniqueLabel"), count(day.counts.uniqueVisitorCount), count(before?.counts.uniqueVisitorCount)]);
      return { title, lines, grid, dots };
    }

    if (current !== null) lines.push(t("tooltip.visits", { label: legend.current, value: current }));
    if (previous !== null) lines.push(t("tooltip.visits", { label: legend.compare, value: previous }));
    if (dedup && current !== null) {
      lines.push(t("tooltip.unique", { value: overview.current.days[index].counts.uniqueVisitorCount }));
    }
    return { title, lines, dots };
  };

  const labelIndexes = isWeek ? undefined : [0, 4, 9, 14, 19, 24, 29].filter((index) => index < count);
  const profileRange = profile?.peak ? formatHourRange(profile.window.start + profile.peak.hour) : "";

  // 明细表：本周列满 7 天（未到的日子显示 —），本月只列到今天；折叠时留最近 7 行。
  const busiest = busiestDay(overview);
  const allRows: TableRow[] = [];
  overview.current.days.forEach((day, index) => {
    const future = overview.isCurrent && isFutureDate(day.date, overview.today);
    if (future && !isWeek) return;
    const live = overview.isCurrent && day.date === overview.today;
    const previous = overview.previous.days[index]?.counts.visitCount ?? null;
    const visits = day.counts.visitCount;
    const strongDay = busiest !== null && day.date === busiest.date;
    if (withSales) {
      // 上行当期、下行对照；今天（至今）和未到的日子不比涨跌。
      const before = overview.previous.days[index] ?? null;
      const comparable = !future && !live;
      const cell = (key: string, value: number | null, previousValue: number | null, metricKey: TrafficMetric) => (
        <StackCell
          key={key}
          value={value === null ? null : formatMetricValue(metricKey, value)}
          previous={previousValue === null ? null : formatMetricValue(metricKey, previousValue)}
          trend={comparable ? trendOf(value, previousValue) : null}
          strong={strongDay}
        />
      );
      allRows.push({
        key: day.date,
        highlight: strongDay,
        cells: [
          <StackLabel
            key="date"
            title={weekdayLabel(day.date, language)}
            sub={formatShortSlash(day.date)}
            tag={live ? t("table.inProgress") : null}
            strong={strongDay}
            muted={future}
          />,
          cell("visits", future ? null : visits, previous, "visits"),
          ...(dedup
            ? [cell("unique", future ? null : day.counts.uniqueVisitorCount, before?.counts.uniqueVisitorCount ?? null, "visits")]
            : []),
          cell("sales", daySalesDisplay(overview, day, "sales"), before?.sales?.amount ?? null, "sales"),
          cell("orders", daySalesDisplay(overview, day, "orders"), before?.sales?.orderCount ?? null, "orders"),
        ],
      });
      return;
    }
    const change = !future && !live && previous !== null && previous > 0 ? Math.round(((visits - previous) / previous) * 100) : null;
    const label = `${weekdayLabel(day.date, language)} ${formatShortSlash(day.date)}`;
    const cells: TableRow["cells"] = [
      <View key="date" style={styles.rowLabel}>
        <Text style={[styles.cellText, strongDay ? styles.cellStrong : null]} numberOfLines={1}>
          {label}
        </Text>
        {live ? <InlineTag label={t("table.inProgress")} /> : null}
      </View>,
      future ? "—" : String(visits),
      ...(dedup ? [future ? "—" : String(day.counts.uniqueVisitorCount)] : []),
      change === null ? "—" : `${change > 0 ? "+" : ""}${change}%`,
    ];
    allRows.push({ key: day.date, highlight: strongDay, muted: future, cells });
  });
  const rows = tableExpanded ? allRows : allRows.slice(-COLLAPSED_ROWS);
  const columns: TableColumn[] = withSales
    ? [
        { key: "date", label: t("table.date") },
        { key: "visits", label: t("table.visits"), width: 52 },
        ...(dedup ? [{ key: "unique", label: t("table.unique"), width: 56, suffix: <EstimateTag label={t("kpi.estimate")} /> }] : []),
        { key: "sales", label: t("sales.amount"), width: 72 },
        { key: "orders", label: t("sales.orders"), width: 50 },
      ]
    : [
        { key: "date", label: t("table.date") },
        { key: "visits", label: t("table.visits"), width: 60 },
        ...(dedup ? [{ key: "unique", label: t("table.unique"), width: 92, suffix: <EstimateTag label={t("kpi.estimate")} /> }] : []),
        { key: "change", label: t("table.change"), width: 58 },
      ];
  const totalValue =
    metric === "visits"
      ? formatCount(overview.current.total.visitCount)
      : formatMetricValue(metric, metric === "sales" ? (overview.current.salesTotal?.amount ?? 0) : (overview.current.salesTotal?.orderCount ?? 0));

  return (
    <View>
      <TrafficCard>
        <ChartHeader
          overview={overview}
          t={t}
          titleKey="chart.dailyTitle"
          trendTitleKey="chart.dailyTrendTitle"
          legend={legend}
          metric={metric}
          onMetricChange={onMetricChange}
        />
        {noData ? <ChartNote text={t("chart.noData")} /> : null}
        <TrafficLineChart
          count={count}
          yMax={scale.max}
          yStep={scale.step}
          series={[
            { values: daily.previous, color: TRAFFIC_CHART_COLORS.compare, dashed: true },
            { values: daily.current, color: TRAFFIC_CHART_COLORS.current, area: true, partialIndex: daily.partialIndex, dots: isWeek },
          ]}
          labelFor={(index) => dayLabel(daily.dates[index])}
          labelIndexes={labelIndexes}
          bands={isWeek ? undefined : daily.weekend}
          selectedIndex={selectedIndex}
          onSelect={onSelect}
          tooltipFor={tooltipFor}
          formatTick={metric === "sales" ? formatMoneyTick : undefined}
          accessibilityLabel={
            metric === "visits"
              ? t("a11y.dailyChart", { store: storeLabel, total: totalValue })
              : t("a11y.dailyMetricChart", { store: storeLabel, metric: metricLabel, total: totalValue })
          }
        />
        <ChartNote text={overview.isCurrent ? t("chart.dailyLiveHint") : t("chart.dailyHint")} />
        {!isWeek ? <ChartNote text={t("chart.weekendHint")} /> : null}
      </TrafficCard>

      {profile ? (
        <TrafficCard>
          <CardHeader title={t("chart.profileTitle")} hint={t("chart.profileHint", { days: overview.current.hourlyDays })} />
          <TrafficLineChart
            count={profile.values.length}
            yMax={profileScale.max}
            yStep={profileScale.step}
            series={[{ values: profile.values, color: TRAFFIC_CHART_COLORS.current, area: true }]}
            labelFor={(index) => String(profile.window.start + index)}
            labelIndexes={profile.values.map((_, index) => index).filter((index) => (profile.window.start + index) % 2 === 0)}
            peak={profile.peak ? { index: profile.peak.hour, label: formatAverage(profile.peak.value) } : null}
            selectedIndex={null}
            onSelect={() => undefined}
            tooltipFor={() => null}
            height={150}
            accessibilityLabel={t("a11y.profileChart")}
          />
          {profile.peak ? <ChartNote text={t("chart.peakNote", { range: profileRange, value: formatAverage(profile.peak.value) })} /> : null}
        </TrafficCard>
      ) : null}

      {weekdayValues ? (
        <TrafficCard>
          <CardHeader title={t("chart.weekdayTitle")} hint={t("chart.weekdayHint")} />
          <TrafficBarChart
            values={weekdayValues}
            labels={weekdayLabels(language).map((label) => label.replace("周", ""))}
            highlightIndex={highestIndex(weekdayValues)}
            accessibilityLabel={t("a11y.weekdayChart")}
          />
        </TrafficCard>
      ) : null}

      <TrafficCard>
        <CardHeader
          title={t("table.dailyTitle")}
          hint={withSales ? undefined : t("table.unit")}
          right={
            withSales ? (
              <StackHint top={t("table.stackTop", { label: legend.current })} bottom={t("table.stackBottom", { label: legend.compare })} />
            ) : undefined
          }
        />
        <DetailTable columns={columns} rows={rows} />
        {allRows.length > COLLAPSED_ROWS ? (
          <LinkButton label={tableExpanded ? t("table.collapse") : t("table.expand", { count: allRows.length })} onPress={onToggleTable} />
        ) : null}
        <ChartNote text={t("chart.averageNote")} />
      </TrafficCard>
    </View>
  );
}

function highestIndex(values: readonly (number | null)[]): number | null {
  let best: number | null = null;
  values.forEach((value, index) => {
    if (value !== null && (best === null || value > (values[best] ?? -1))) best = index;
  });
  return best;
}

// ───────────── 数据口径 ─────────────

function BasisCard({ overview, language, t }: { overview: TrafficOverview; language: AppLanguage; t: Translate }) {
  const total = overview.current.total;
  // 收银统计最近发布时刻：今天只写时间；不是今天（统计停更）就带上日期，一眼能看出来。
  const updated = overview.salesIncluded ? salesUpdatedParts(overview) : null;
  const updatedText = updated
    ? updated.sameDay
      ? formatClock(updated.hour, updated.minute)
      : `${formatMonthDay(updated.date, language)} ${formatClock(updated.hour, updated.minute)}`
    : null;
  return (
    <TrafficCard>
      <CardHeader title={t("basis.title")} />
      <Text style={styles.basisText}>
        {t("basis.formula", {
          capture: total.captureCount,
          staff: total.staffMatchCount,
          low: total.lowQualityCount,
          fail: total.apiFailureCount,
          visit: total.visitCount,
        })}
      </Text>
      {overview.salesIncluded ? (
        <Text style={styles.basisText}>{updatedText ? t("basis.salesUpdated", { time: updatedText }) : t("basis.sales")}</Text>
      ) : null}
      <Text style={styles.basisText}>{t("basis.timezone", { zone: overview.timeZoneId || "—" })}</Text>
    </TrafficCard>
  );
}

const styles = StyleSheet.create({
  notice: { marginBottom: 10 },
  rowLabel: { flexDirection: "row", alignItems: "center", flexShrink: 1 },
  cellText: { fontSize: 13, color: HB_COLORS.textPrimary, flexShrink: 1 },
  cellStrong: { fontWeight: "700" },
  basisText: { fontSize: 12, lineHeight: 20, color: HB_COLORS.textSecondary },
});
