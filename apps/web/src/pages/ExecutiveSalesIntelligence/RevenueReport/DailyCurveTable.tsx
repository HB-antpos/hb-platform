import type { ReactNode } from 'react'
import { useReportText } from '../ReportWorkbench/ReportControls'
import { getWeekday, hasNoCompareSales, summarizeDailyPoints, type DailyMetric, type DailyPoint } from './dailyCurve'
import styles from './dailyCurve.module.css'

export interface DailyCurveTableProps {
  points: readonly DailyPoint[]
  weekly: boolean
  compare: boolean
  /** 最后一点仍在营业中时的说明；历史区间为 null。 */
  liveLabel: string | null
  formatMetric: (value: number | null, metric: DailyMetric) => string
  formatSigned: (value: number | null, metric: DailyMetric) => string
  /** 明细表始终带年份，核对时不必再看标题。 */
  formatPeriod: (startDate: string, endDate: string) => string
  renderTrend: (current: number | null, previous: number | null, noSales?: boolean) => ReactNode
  onOpen: (point: DailyPoint) => void
}

export default function DailyCurveTable({
  points, weekly, compare, liveLabel, formatMetric, formatSigned, formatPeriod, renderTrend, onOpen,
}: DailyCurveTableProps) {
  const text = useReportText()
  const total = (metric: DailyMetric) => summarizeDailyPoints(points, metric, compare)
  const revenue = total('revenue')
  const orders = total('orders')
  const aov = total('aov')
  const pair = (metric: DailyMetric, current: number | null, previous: number | null) => (
    <><strong>{formatMetric(current, metric)}</strong> <span className={styles.muted}>/ {formatMetric(compare ? previous : null, metric)}</span></>
  )
  return (
    <div className={styles.tableScroll}>
      <table className={styles.table}>
        <thead>
          <tr>
            <th scope="col">{weekly ? text('周', 'Week') : text('日期', 'Date')}</th>
            <th scope="col">{text('同期日期', 'Previous date')}</th>
            <th scope="col">{text('销售额', 'Revenue')}</th>
            <th scope="col">{text('同期', 'Previous')}</th>
            <th scope="col">{text('差额', 'Gap')}</th>
            <th scope="col">{text('同比', 'YoY')}</th>
            <th scope="col">{text('订单数 / 同期', 'Orders / previous')}</th>
            <th scope="col">{text('客单价 / 同期', 'AOV / previous')}</th>
            <th scope="col">{text('反查', 'Drill-down')}</th>
          </tr>
        </thead>
        <tbody>
          {[...points].reverse().map((point, reversedIndex) => {
            const weekday = getWeekday(point.startDate)
            const noSales = compare && hasNoCompareSales(point)
            const label = formatPeriod(point.startDate, point.endDate)
            return (
              <tr key={point.startDate} className={!weekly && (weekday === 0 || weekday === 6) ? styles.weekendRow : undefined}>
                <th scope="row">{label}{reversedIndex === 0 && liveLabel && <span className={styles.liveTag}>{liveLabel}</span>}</th>
                <td className={styles.muted}>{compare && point.compareStartDate && point.compareEndDate ? formatPeriod(point.compareStartDate, point.compareEndDate) : '—'}</td>
                <td><strong>{formatMetric(point.revenue, 'revenue')}</strong></td>
                <td className={styles.muted}>{formatMetric(compare ? point.compareRevenue : null, 'revenue')}</td>
                <td>{formatSigned(compare && !noSales ? point.revenue - point.compareRevenue : null, 'revenue')}</td>
                <td>{renderTrend(point.revenue, compare ? point.compareRevenue : null, noSales)}</td>
                <td>{pair('orders', point.orders, point.compareOrders)}</td>
                <td>{pair('aov', point.orders > 0 ? point.revenue / point.orders : null, point.compareOrders > 0 ? point.compareRevenue / point.compareOrders : null)}</td>
                <td>
                  <button type="button" className={styles.linkButton} onClick={() => onOpen(point)}
                    aria-label={weekly ? text(`查看 ${label}`, `Open ${label}`) : text(`查看 ${label} 的分时累计`, `Open hourly view for ${label}`)}>
                    {weekly ? text('看这一周', 'Open week') : text('分时累计', 'Hourly')}
                  </button>
                </td>
              </tr>
            )
          })}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">{weekly ? text(`合计 ${points.length} 周`, `Total, ${points.length} weeks`) : text(`合计 ${points.length} 天`, `Total, ${points.length} days`)}</th>
            <td />
            <td>{formatMetric(revenue.current, 'revenue')}</td>
            <td>{formatMetric(revenue.compare, 'revenue')}</td>
            <td>{formatSigned(revenue.current === null || revenue.compare === null ? null : revenue.current - revenue.compare, 'revenue')}</td>
            <td>{renderTrend(revenue.current, revenue.compare)}</td>
            <td>{pair('orders', orders.current, orders.compare)}</td>
            <td>{pair('aov', aov.current, aov.compare)}</td>
            <td />
          </tr>
        </tfoot>
      </table>
    </div>
  )
}
