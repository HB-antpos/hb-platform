import { Alert, Button, Empty, Modal, Segmented, Select, Skeleton } from 'antd'
import { useMemo, useRef, useState } from 'react'
import type { ReportPeriod } from '../ReportWorkbench/logic'
import { useReportText } from '../ReportWorkbench/ReportControls'
import DailyCurveChart from './DailyCurveChart'
import DailyCurveTable from './DailyCurveTable'
import {
  MAX_DAILY_POINTS,
  buildCurveValues,
  buildDailyPoints,
  getWeekday,
  getWeekdayOffset,
  groupPointsByWeek,
  hasNoCompareSales,
  isPointNotStarted,
  summarizeDailyPoints,
  type DailyMetric,
  type DailyPoint,
} from './dailyCurve'
import { formatHourLabel, normalizeBranchKey } from './hourlyCumulative'
import { formatAud, formatInteger, getRevenueTrend } from './logic'
import type { RevenueWeeklyNode } from './types'
import pageStyles from '../styles.module.css'
import styles from './dailyCurve.module.css'

const ALL_BRANCHES = ''
const METRICS: DailyMetric[] = ['revenue', 'orders', 'aov']
const WEEKDAYS_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const WEEKDAYS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

type BranchOption = { branchCode: string; branchName: string }

export interface DailyCurveModalProps {
  open: boolean
  onClose: () => void
  period: ReportPeriod
  branches: readonly BranchOption[]
  /** 打开时带入页面当前分店；弹窗内切换分店不改页面筛选。 */
  initialBranch: BranchOption | null
  /** 全部授权门店、且今天已对齐到截止整点的周层级；加载中为 undefined。 */
  weekly: RevenueWeeklyNode[] | undefined
  /** 页面「自动对比」开关。 */
  compareEnabled: boolean
  /** 同期统计已齐，可以画出同期。 */
  compareAvailable: boolean
  /** 今天的截止整点，按所选分店的本地时间；区间不含今天或未能对齐时返回 null。 */
  getCutoffHour: (branchCode: string | null) => number | null
  /** 区间最后一天是否为今天。 */
  endsToday: boolean
  /** 今天无法对齐到整点等需要说明口径的提示。 */
  notice: string | null
  loading: boolean
  error: string | undefined
  onRetry: () => void
  onCompareChange: (change: { compare: true; compareMode: ReportPeriod['compareMode'] }) => void
  onOpenRange: (range: { startDate: string; endDate: string }, branch: BranchOption | null) => void
}

export default function DailyCurveModal({ open, onClose, ...content }: DailyCurveModalProps) {
  const text = useReportText()
  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      width={1160}
      destroyOnHidden
      className={styles.modal}
      title={<span className={styles.title}>{text('日曲线对比', 'Daily curve comparison')}</span>}
    >
      <DailyCurveContent {...content} />
    </Modal>
  )
}

function DailyCurveContent({
  period, branches, initialBranch, weekly, compareEnabled, compareAvailable, getCutoffHour, endsToday,
  notice, loading, error, onRetry, onCompareChange, onOpenRange,
}: Omit<DailyCurveModalProps, 'open' | 'onClose'>) {
  const text = useReportText()
  const [branchCode, setBranchCode] = useState(initialBranch?.branchCode ?? ALL_BRANCHES)
  const [metric, setMetric] = useState<DailyMetric>('revenue')
  const [cumulative, setCumulative] = useState(false)
  const [view, setView] = useState<'chart' | 'table'>('chart')
  const [pinnedDate, setPinnedDate] = useState<string | null>(null)

  // 切换同比方式会重新查询，期间分店列表为空；沿用上一次的列表，避免下拉框退成分店代码。
  const lastBranches = useRef(branches)
  const knownBranches = branches.length > 0 ? branches : lastBranches.current
  lastBranches.current = knownBranches
  const branchOptions = useMemo(() => {
    const missing = initialBranch && !knownBranches.some(item => normalizeBranchKey(item.branchCode) === normalizeBranchKey(initialBranch.branchCode))
    return missing ? [initialBranch, ...knownBranches] : knownBranches
  }, [initialBranch, knownBranches])
  // URL 带入的分店代码大小写可能与接口不同，统一成选项里的写法。
  const selectedBranch = branchOptions.find(item => normalizeBranchKey(item.branchCode) === normalizeBranchKey(branchCode)) ?? null

  const dailyPoints = useMemo(
    () => weekly ? buildDailyPoints(weekly, period, branchCode || null) : [],
    [branchCode, period, weekly],
  )
  const byWeek = dailyPoints.length > MAX_DAILY_POINTS
  const points = useMemo(() => byWeek ? groupPointsByWeek(dailyPoints) : dailyPoints, [byWeek, dailyPoints])
  const compare = compareEnabled && compareAvailable
  const values = useMemo(
    () => buildCurveValues(points, { metric, cumulative, compare, liveLastPoint: endsToday }),
    [compare, cumulative, endsToday, metric, points],
  )
  const summary = useMemo(() => summarizeDailyPoints(points, metric, compare, endsToday), [compare, endsToday, metric, points])

  const weekdays = [0, 1, 2, 3, 4, 5, 6].map(day => text(WEEKDAYS_ZH[day]!, WEEKDAYS_EN[day]!))
  const crossesYear = period.startDate.slice(0, 4) !== period.endDate.slice(0, 4)
  const formatDay = (date: string, withYear = crossesYear) => `${withYear ? date : date.slice(5)} ${weekdays[getWeekday(date)]}`
  const formatPeriod = (startDate: string, endDate: string) => {
    if (!byWeek) return formatDay(startDate)
    return `${crossesYear ? startDate : startDate.slice(5)} – ${endDate.slice(5)}`
  }
  const metricLabels: Record<DailyMetric, string> = {
    revenue: text('销售额', 'Revenue'), orders: text('订单数', 'Orders'), aov: text('客单价', 'AOV'),
  }
  const formatMetric = (value: number | null, target: DailyMetric = metric) =>
    target === 'orders' ? formatInteger(value) : formatAud(value, target === 'aov' ? 2 : 0)
  const formatSigned = (value: number | null, target: DailyMetric = metric) => value === null
    ? '—'
    : `${value > 0 ? '+' : value < 0 ? '−' : '±'}${formatMetric(Math.abs(value), target)}`
  const formatAxis = (value: number) => {
    const amount = Math.abs(value)
    const sign = value < 0 ? '−' : ''
    if (metric === 'orders') return `${sign}${formatInteger(amount)}`
    // 全部门店累计可达百万，坐标轴宽度固定，按 k / M 缩写。
    if (metric === 'revenue' && amount >= 1_000_000) return `${sign}$${Number((amount / 1_000_000).toFixed(2))}M`
    if (metric === 'revenue' && amount >= 1_000) return `${sign}$${Number((amount / 1_000).toFixed(1))}k`
    return `${sign}$${Number(amount.toFixed(metric === 'aov' ? 2 : 0))}`
  }

  const cutoffHour = getCutoffHour(branchCode || null)
  const liveLabel = !endsToday ? null : cutoffHour === null
    ? text('今天尚未结束', 'Today is not over')
    : text(`今天截至 ${formatHourLabel(cutoffHour)}`, `Today to ${formatHourLabel(cutoffHour)}`)
  const isLivePoint = (index: number) => endsToday && index === points.length - 1
  // 今天还没有完整整点时默认看昨天，底栏才有内容。
  const lastStarted = points.length > 1 && isPointNotStarted(points[points.length - 1]!, endsToday) ? points.length - 2 : points.length - 1
  const pinnedFound = pinnedDate ? points.findIndex(point => point.startDate === pinnedDate) : -1
  const pinnedIndex = pinnedFound >= 0 ? pinnedFound : lastStarted
  const pinned = points[pinnedIndex]

  const trendPill = (current: number | null, previous: number | null, noSales = false) => {
    if (noSales) return <span className={`${pageStyles.trend} ${pageStyles.neutral}`}>{text('同期无销售', 'No prev. sales')}</span>
    const trend = getRevenueTrend(current, previous)
    return <span className={`${pageStyles.trend} ${pageStyles[trend.tone]}`}>{trend.text === 'new' ? text('新增', 'New') : trend.text}</span>
  }
  const openPoint = (point: DailyPoint) => onOpenRange({ startDate: point.startDate, endDate: point.endDate }, selectedBranch)
  const openLabel = byWeek ? text('看这一周', 'Open this week') : text('看这一天的分时累计', 'Open hourly view for this day')

  const weekdayOffset = !byWeek && compareEnabled ? getWeekdayOffset(period.startDate, period.compareStartDate) : 0
  const missingCompare = compare ? points.filter((point, index) => hasNoCompareSales(point) && !isPointNotStarted(point, isLivePoint(index))) : []
  const formatComparePeriod = (point: DailyPoint) => {
    if (!point.compareStartDate || !point.compareEndDate) return ''
    return byWeek ? `${point.compareStartDate} – ${point.compareEndDate.slice(5)}` : formatDay(point.compareStartDate, true)
  }
  const missingText = missingCompare.length === 0
    ? null
    : missingCompare.length === points.length
      ? text('同期没有任何销售记录，无法比较。', 'There were no sales in the comparison period, so nothing can be compared.')
      : missingCompare.length <= 3
        ? text(
          `同期 ${missingCompare.map(point => `${formatComparePeriod(point)}（对应本期 ${formatPeriod(point.startDate, point.endDate)}）`).join('、')}没有销售记录，不算单${byWeek ? '周' : '日'}同比；区间合计仍包含。`,
          `No sales on ${missingCompare.map(point => formatComparePeriod(point)).join(', ')} last year. These are left out of the ${byWeek ? 'weekly' : 'daily'} comparison but stay in the total.`,
        )
        : text(
          `同期有 ${missingCompare.length} ${byWeek ? '周' : '天'}没有销售记录，不算单${byWeek ? '周' : '日'}同比；区间合计仍包含。`,
          `${missingCompare.length} ${byWeek ? 'weeks' : 'days'} had no sales last year. They are left out of the ${byWeek ? 'weekly' : 'daily'} comparison but stay in the total.`,
        )

  // 按周汇总时，同期闭店的某一天藏在整周里看不出来，但会把那一周的同比抬高，需要单独说明。
  const closedCompareDays = byWeek && compare ? dailyPoints.filter(point => hasNoCompareSales(point) && point.orders > 0).length : 0
  const closedDaysText = missingText === null && closedCompareDays > 0
    ? text(
      `同期有 ${closedCompareDays} 天没有销售记录而本期有销售，所在周的同比会偏高。`,
      `${closedCompareDays} day(s) had no sales last year but have sales now, so growth for those weeks reads high.`,
    )
    : null

  const unit = (count: number) => byWeek
    ? text(`${count} 周`, `${count} ${count === 1 ? 'week' : 'weeks'}`)
    : text(`${count} 天`, `${count} ${count === 1 ? 'day' : 'days'}`)
  const scopeLabel = selectedBranch?.branchName ?? (branchCode || text('全部门店', 'All branches'))
  const hasData = points.some(point => point.revenue !== 0 || point.orders !== 0 || !hasNoCompareSales(point))

  return (
    <div className={styles.content}>
      <p className={styles.subtitle}>
        <span>{text('本期', 'Current')} {period.startDate} — {period.endDate}</span>
        {compareEnabled && period.compareStartDate && (
          <span>{text('同期', 'Previous')} {period.compareStartDate} — {period.compareEndDate}</span>
        )}
        {byWeek && <span>{text(`超过 ${MAX_DAILY_POINTS} 天，按周汇总`, `Over ${MAX_DAILY_POINTS} days, grouped by week`)}</span>}
      </p>

      <div className={styles.toolbar}>
        <Select
          className={styles.branchSelect}
          showSearch
          optionFilterProp="label"
          value={selectedBranch?.branchCode ?? branchCode}
          onChange={setBranchCode}
          aria-label={text('分店', 'Branch')}
          options={[
            { value: ALL_BRANCHES, label: text('全部门店', 'All branches') },
            ...branchOptions.map(item => ({ value: item.branchCode, label: item.branchName })),
          ]}
        />
        {view === 'chart' && (
          <>
            <Segmented value={metric} onChange={value => setMetric(value as DailyMetric)} aria-label={text('指标', 'Metric')}
              options={METRICS.map(value => ({ value, label: metricLabels[value] }))} />
            <Segmented value={cumulative ? 'cumulative' : 'single'} onChange={value => setCumulative(value === 'cumulative')} aria-label={text('口径', 'Basis')}
              options={[{ value: 'single', label: byWeek ? text('每周', 'Weekly') : text('每日', 'Daily') }, { value: 'cumulative', label: text('累计', 'Cumulative') }]} />
          </>
        )}
        <div className={styles.toolbarEnd}>
          {compareEnabled ? (
            <Segmented value={period.compareMode} aria-label={text('同比方式', 'Comparison mode')}
              onChange={value => onCompareChange({ compare: true, compareMode: value as ReportPeriod['compareMode'] })}
              options={[{ value: 'ByWeek', label: text('按周同比', 'Same ISO week') }, { value: 'ByDate', label: text('按日期同比', 'Same date') }]} />
          ) : (
            <Button onClick={() => onCompareChange({ compare: true, compareMode: period.compareMode })}>{text('开启同期对比', 'Turn on comparison')}</Button>
          )}
          <Segmented value={view} onChange={value => setView(value as 'chart' | 'table')} aria-label={text('显示方式', 'View')}
            options={[{ value: 'chart', label: text('曲线', 'Chart') }, { value: 'table', label: text('明细表', 'Table') }]} />
        </div>
      </div>

      {error ? (
        <Alert type="warning" showIcon message={text('日曲线加载失败', 'The daily curve could not load')} description={error}
          action={<Button size="small" onClick={onRetry}>{text('重试', 'Retry')}</Button>} />
      ) : loading || !weekly ? (
        // 切换同比方式会重新查询：弹窗保持打开，只替换内容区。
        <div className={styles.loading} aria-label={text('加载中', 'Loading')}><Skeleton active paragraph={{ rows: 10 }} /></div>
      ) : !hasData ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={text('所选范围暂无营业额', 'No revenue in this range')} />
      ) : (
        <>
          {weekdayOffset > 0 && (
            <div className={styles.hint}>
              <span>{text(
                `按日期同比时，两年同一天的星期差 ${weekdayOffset} 天（本期 ${formatDay(period.startDate)}，同期 ${formatDay(period.compareStartDate!)}），周末高峰会错开。`,
                `Same-date comparison is ${weekdayOffset} weekday(s) apart (${formatDay(period.startDate)} vs ${formatDay(period.compareStartDate!)}), so weekend peaks do not line up.`,
              )}</span>
              <button type="button" className={styles.linkButton} onClick={() => onCompareChange({ compare: true, compareMode: 'ByWeek' })}>
                {text('改用按周同比', 'Use same ISO week')}
              </button>
            </div>
          )}
          {notice && <div className={styles.hint}><span>{notice}</span></div>}
          {compareEnabled && !compareAvailable && (
            <div className={styles.hint}><span>{text('同期统计尚未齐全，暂时只显示本期。', 'Comparison statistics are incomplete; only the current period is shown.')}</span></div>
          )}
          {(missingText ?? closedDaysText) && <div className={styles.hint}><span>{missingText ?? closedDaysText}</span></div>}

          {view === 'chart' ? (
            <>
              <dl className={styles.stats}>
                <div>
                  <dt>{metric === 'aov' ? text('区间客单价', 'Period AOV') : text('区间合计', 'Period total')}</dt>
                  <dd><strong>{formatMetric(summary.current)}</strong>{compare && trendPill(summary.current, summary.compare)}</dd>
                  <dd className={styles.statNote}>{compare
                    ? text(
                      `同期 ${formatMetric(summary.compare)}，相差 ${formatSigned(summary.current === null || summary.compare === null ? null : summary.current - summary.compare)}`,
                      `Previous ${formatMetric(summary.compare)}, gap ${formatSigned(summary.current === null || summary.compare === null ? null : summary.current - summary.compare)}`,
                    )
                    : scopeLabel}</dd>
                </div>
                {compare && <div>
                  <dt>{byWeek ? text('领先周数', 'Weeks ahead') : text('领先天数', 'Days ahead')}</dt>
                  <dd><strong>{unit(summary.ahead)}</strong></dd>
                  <dd className={styles.statNote}>{[
                    text(`落后 ${unit(summary.behind)}`, `${unit(summary.behind)} behind`),
                    summary.level > 0 && text(`持平 ${unit(summary.level)}`, `${unit(summary.level)} level`),
                    summary.withoutCompare > 0 && text(`${unit(summary.withoutCompare)}无同期`, `${unit(summary.withoutCompare)} without previous`),
                  ].filter(Boolean).join(text('，', ', '))}</dd>
                </div>}
                {compare && ([['bestIndex', text('领先最多', 'Largest lead')], ['worstIndex', text('落后最多', 'Largest shortfall')]] as const).map(([key, label]) => {
                  const index = summary[key]
                  const point = index === null ? null : points[index]!
                  const single = point && buildCurveValues([point], { metric, cumulative: false, compare })[0]!
                  return (
                    <div key={key}>
                      <dt>{label}</dt>
                      <dd><strong>{single ? formatSigned(single.difference) : '—'}</strong></dd>
                      <dd className={styles.statNote}>{point && formatPeriod(point.startDate, point.endDate)}</dd>
                    </div>
                  )
                })}
              </dl>
              <div className={styles.legend} aria-hidden="true">
                <span><i className={styles.legendLine} />{text('本期', 'Current')}</span>
                {compare && <span><i className={styles.legendDash} />{text('同期', 'Previous')}</span>}
                {!byWeek && <span><i className={styles.legendWeekend} />{text('本期周末', 'Current weekend')}</span>}
              </div>
              <DailyCurveChart
                points={points}
                values={values}
                weekly={byWeek}
                cumulative={cumulative}
                compare={compare}
                liveLabel={liveLabel}
                pinnedIndex={pinnedIndex}
                onPin={index => setPinnedDate(points[index]?.startDate ?? null)}
                formatValue={value => formatMetric(value)}
                formatSigned={value => formatSigned(value)}
                formatAxis={formatAxis}
                formatPeriod={formatPeriod}
                weekdayLabels={weekdays}
                ariaLabel={text(
                  `${scopeLabel} ${metricLabels[metric]}日曲线，左右方向键移动日期`,
                  `${scopeLabel} ${metricLabels[metric]} daily curve. Use the left and right arrow keys to move between dates`,
                )}
              />
            </>
          ) : (
            <DailyCurveTable
              points={points}
              weekly={byWeek}
              compare={compare}
              liveLabel={liveLabel}
              formatMetric={formatMetric}
              formatSigned={formatSigned}
              formatPeriod={(startDate, endDate) => byWeek ? `${startDate} – ${endDate.slice(5)}` : formatDay(startDate, true)}
              renderTrend={trendPill}
              onOpen={openPoint}
            />
          )}

          {view === 'chart' && pinned && (
            <footer className={styles.footer}>
              <strong>{formatPeriod(pinned.startDate, pinned.endDate)}{isLivePoint(pinnedIndex) && liveLabel ? text(`（${liveLabel}）`, ` (${liveLabel})`) : ''}</strong>
              {METRICS.map(key => {
                const value = buildCurveValues([pinned], { metric: key, cumulative: false, compare })[0]!
                return (
                  <span key={key}>
                    {metricLabels[key]} <strong>{formatMetric(value.current, key)}</strong>
                    {compare && <> / {formatMetric(value.compare, key)} {trendPill(value.current, value.compare, hasNoCompareSales(pinned))}</>}
                  </span>
                )
              })}
              <Button className={styles.footerAction} onClick={() => openPoint(pinned)}>{openLabel}</Button>
            </footer>
          )}
        </>
      )}
    </div>
  )
}
