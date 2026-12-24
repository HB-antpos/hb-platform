import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { useReportText } from '../ReportWorkbench/ReportControls'
import { getCurveScale, getWeekday, hasNoCompareSales, type DailyCurveValue, type DailyPoint } from './dailyCurve'
import { getRevenueTrend } from './logic'
import styles from './dailyCurve.module.css'

const MARGIN = { top: 20, left: 54, right: 14 }
const END_LABEL_MARGIN = 108
const AXIS_HEIGHT = 62
const DIFFERENCE_HEIGHT = 92
const MIN_PLOT_HEIGHT = 180
const MAX_PLOT_HEIGHT = 280
/** 弹窗里图表以外的内容约占的高度，用来让常见的笔记本屏幕不出现滚动条。 */
const MODAL_CHROME_HEIGHT = 606
const TOOLTIP_WIDTH = 214
const TOOLTIP_HEIGHT = 94

const COLORS = {
  current: '#0f3d73',
  compare: '#8a97a8',
  grid: '#e3e9ef',
  baseline: '#c9d2dc',
  weekend: '#eef4fb',
  marker: '#1668dc',
  ahead: '#16a34a',
  behind: '#dc2626',
}

/** 弹窗打开时有缩放动画，getBoundingClientRect 会量到缩小后的宽度，所以取不受 transform 影响的 offsetWidth。 */
function useChartSize() {
  const ref = useRef<HTMLDivElement | null>(null)
  const [size, setSize] = useState({ width: 0, plotHeight: MAX_PLOT_HEIGHT })
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const update = () => {
      const width = element.offsetWidth
      const plotHeight = Math.max(MIN_PLOT_HEIGHT, Math.min(MAX_PLOT_HEIGHT, window.innerHeight - MODAL_CHROME_HEIGHT))
      setSize(current => current.width === width && current.plotHeight === plotHeight ? current : { width, plotHeight })
    }
    update()
    window.addEventListener('resize', update)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(element)
    return () => {
      window.removeEventListener('resize', update)
      observer?.disconnect()
    }
  }, [])
  return { ref, ...size }
}

export interface DailyCurveChartProps {
  points: readonly DailyPoint[]
  values: readonly DailyCurveValue[]
  /** 按周汇总时不标周末，横轴第二行改显示周末日期。 */
  weekly: boolean
  cumulative: boolean
  compare: boolean
  /** 最后一点仍在营业中时的说明，如「今天截至 15:00」；历史区间为 null。 */
  liveLabel: string | null
  pinnedIndex: number
  onPin: (index: number) => void
  formatValue: (value: number | null) => string
  formatSigned: (value: number | null) => string
  formatAxis: (value: number) => string
  /** 某个点的完整日期文字，本期与同期共用。 */
  formatPeriod: (startDate: string, endDate: string) => string
  weekdayLabels: readonly string[]
  ariaLabel: string
}

export default function DailyCurveChart({
  points, values, weekly, cumulative, compare, liveLabel, pinnedIndex, onPin,
  formatValue, formatSigned, formatAxis, formatPeriod, weekdayLabels, ariaLabel,
}: DailyCurveChartProps) {
  const text = useReportText()
  const { ref, width, plotHeight } = useChartSize()
  const [hovered, setHovered] = useState<number | null>(null)
  const count = points.length
  const active = hovered !== null && hovered < count ? hovered : null

  const showEndLabels = cumulative && width > 700
  const plotLeft = MARGIN.left
  const plotRight = Math.max(plotLeft + 1, width - (showEndLabels ? END_LABEL_MARGIN : MARGIN.right))
  const plotTop = MARGIN.top
  const plotBottom = plotTop + plotHeight
  const band = (plotRight - plotLeft) / Math.max(1, count)
  const scale = getCurveScale(values.flatMap(value => [value.current, value.compare]))
  const x = (index: number) => plotLeft + band * (index + 0.5)
  const y = (value: number) => plotBottom - ((value - scale.min) / (scale.max - scale.min)) * plotHeight

  const differenceTop = plotBottom + AXIS_HEIGHT
  const differenceZero = differenceTop + DIFFERENCE_HEIGHT / 2
  const maxDifference = Math.max(0, ...values.map(value => Math.abs(value.difference ?? 0)))
  const differenceLength = (value: number) => maxDifference > 0 ? (Math.abs(value) / maxDifference) * (DIFFERENCE_HEIGHT / 2 - 4) : 0
  const height = compare ? differenceTop + DIFFERENCE_HEIGHT + 6 : plotBottom + 36

  // 值为 null 的点（同期没有销售、当天无订单的客单价）断开曲线，不能连成一条跌到 0 的线。
  const toPath = (key: 'current' | 'compare', from: number, to: number) => {
    let drawing = false
    let path = ''
    for (let index = from; index <= to; index += 1) {
      const value = values[index]?.[key]
      if (value === null || value === undefined) {
        drawing = false
        continue
      }
      path += `${drawing ? 'L' : 'M'}${x(index).toFixed(1)} ${y(value).toFixed(1)}`
      drawing = true
    }
    return path
  }
  // 前后都断开的单个点连不成线，补一个圆点，否则这天看起来像没有数据。
  const isolated = (key: 'current' | 'compare') => values.flatMap((value, index) =>
    value[key] !== null && (values[index - 1]?.[key] ?? null) === null && (values[index + 1]?.[key] ?? null) === null ? [index] : [])

  const lastIndex = count - 1
  const last = values[lastIndex]
  // 今天还没结束：最后一段画虚线、终点画空心，避免被读成全天下跌。
  const live = liveLabel !== null && last?.current != null
  const solidEnd = live ? lastIndex - 1 : lastIndex
  const beforeLast = values[lastIndex - 1]

  const labelStep = Math.max(1, Math.ceil(40 / Math.max(1, band)))
  const withoutCompare = compare && !cumulative && !weekly && band >= 34
    ? points.flatMap((point, index) => hasNoCompareSales(point) && values[index]?.current !== null ? [index] : [])
    : []

  let peak = -1
  if (!cumulative) values.forEach((value, index) => {
    if (value.current !== null && (peak < 0 || value.current > values[peak]!.current!)) peak = index
  })

  const endLabels: ({ key: string; label: string; y: number; className: string })[] = []
  if (showEndLabels && last) {
    if (last.current !== null) endLabels.push({ key: 'current', label: `${text('本期', 'Current')} ${formatValue(last.current)}`, y: y(last.current), className: styles.endLabelCurrent! })
    if (last.compare !== null) endLabels.push({ key: 'compare', label: `${text('同期', 'Previous')} ${formatValue(last.compare)}`, y: y(last.compare), className: styles.endLabelCompare! })
    if (endLabels.length === 2 && Math.abs(endLabels[0]!.y - endLabels[1]!.y) < 17) {
      const middle = (endLabels[0]!.y + endLabels[1]!.y) / 2
      const higher = endLabels[0]!.y <= endLabels[1]!.y ? 0 : 1
      endLabels[higher]!.y = middle - 9
      endLabels[1 - higher]!.y = middle + 9
    }
  }

  let tooltip: { left: number; top: number } | null = null
  if (active !== null) {
    const roomLeft = x(active) - 12 - TOOLTIP_WIDTH >= plotLeft
    const left = roomLeft ? x(active) - 12 - TOOLTIP_WIDTH : Math.max(0, Math.min(x(active) + 12, width - TOOLTIP_WIDTH))
    // 提示框优先放在曲线下方的空白，其次上方；两处都会压线时仍放下方。
    const covered = values.flatMap((value, index) => x(index) > left - 20 && x(index) < left + TOOLTIP_WIDTH + 20
      ? [value.current, value.compare].filter((item): item is number => item !== null).map(y) : [])
    const below = plotBottom - TOOLTIP_HEIGHT - 3
    const above = plotTop + 4
    const fitsBelow = covered.every(value => value < below - 3)
    const fitsAbove = covered.every(value => value > above + TOOLTIP_HEIGHT + 8)
    tooltip = { left, top: !fitsBelow && fitsAbove ? above : below }
  }

  const indexFromPointer = (event: PointerEvent<HTMLDivElement>) => {
    const index = Math.floor((event.clientX - event.currentTarget.getBoundingClientRect().left - plotLeft) / band)
    return index >= 0 && index < count ? index : null
  }
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const from = active ?? pinnedIndex
    const target = event.key === 'ArrowLeft' ? from - 1
      : event.key === 'ArrowRight' ? from + 1
        : event.key === 'Home' ? 0
          : event.key === 'End' ? lastIndex
            : null
    if (target !== null) {
      event.preventDefault()
      const next = Math.max(0, Math.min(lastIndex, target))
      setHovered(next)
      onPin(next)
    }
  }

  const activePoint = active === null ? null : points[active]!
  const activeValue = active === null ? null : values[active]!
  const activeTrend = getRevenueTrend(activeValue?.current, activeValue?.compare)
  const barWidth = Math.min(24, Math.max(1, band * 0.56))

  return (
    <div
      ref={ref}
      className={styles.chart}
      style={{ height }}
      role="group"
      tabIndex={0}
      aria-label={ariaLabel}
      onPointerMove={event => setHovered(indexFromPointer(event))}
      onPointerLeave={() => setHovered(null)}
      onBlur={() => setHovered(null)}
      onKeyDown={handleKeyDown}
      onClick={() => { if (active !== null) onPin(active) }}
    >
      {width > 0 && count > 0 && (
        <svg width={width} height={height} aria-hidden="true">
          {!weekly && points.map((point, index) => {
            const weekday = getWeekday(point.startDate)
            if (weekday !== 0 && weekday !== 6) return null
            return (
              <g key={point.startDate} fill={COLORS.weekend}>
                <rect x={plotLeft + band * index} y={plotTop} width={band} height={plotHeight} />
                {compare && <rect x={plotLeft + band * index} y={differenceTop} width={band} height={DIFFERENCE_HEIGHT} />}
              </g>
            )
          })}
          {scale.ticks.map(tick => (
            <g key={tick}>
              <line x1={plotLeft} x2={plotRight} y1={y(tick)} y2={y(tick)} stroke={tick === 0 ? COLORS.baseline : COLORS.grid} />
              <text x={plotLeft - 8} y={y(tick) + 3} textAnchor="end">{formatAxis(tick)}</text>
            </g>
          ))}
          {points.map((point, index) => {
            // 从最后一天往前数，隔几天标一次时也总能看到区间终点（今天）。
            if ((lastIndex - index) % labelStep !== 0) return null
            const weekday = getWeekday(point.startDate)
            const weekend = !weekly && (weekday === 0 || weekday === 6)
            return (
              <g key={point.startDate} textAnchor="middle" className={weekend ? styles.weekendLabel : undefined}>
                <text x={x(index)} y={plotBottom + 15}>{point.startDate.slice(5)}</text>
                <text x={x(index)} y={plotBottom + 28} className={styles.secondaryLabel}>
                  {weekly ? `–${point.endDate.slice(5)}` : weekdayLabels[weekday]}
                </text>
              </g>
            )
          })}
          {pinnedIndex >= 0 && pinnedIndex !== active && (
            <line x1={x(pinnedIndex)} x2={x(pinnedIndex)} y1={plotTop} y2={plotBottom} stroke={COLORS.marker} strokeOpacity={0.35} />
          )}
          <path d={toPath('compare', 0, lastIndex)} fill="none" stroke={COLORS.compare} strokeWidth={2} strokeDasharray="6 4" strokeLinejoin="round" />
          <path d={toPath('current', 0, solidEnd)} fill="none" stroke={COLORS.current} strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" />
          {isolated('compare').map(index => <circle key={`compare-${index}`} cx={x(index)} cy={y(values[index]!.compare!)} r={3} fill={COLORS.compare} />)}
          {isolated('current').map(index => <circle key={`current-${index}`} cx={x(index)} cy={y(values[index]!.current!)} r={3} fill={COLORS.current} />)}
          {live && beforeLast?.current != null && (
            <path d={`M${x(lastIndex - 1)} ${y(beforeLast.current)} L${x(lastIndex)} ${y(last!.current!)}`}
              fill="none" stroke={COLORS.current} strokeWidth={2} strokeDasharray="3 3" />
          )}
          {live && <circle cx={x(lastIndex)} cy={y(last!.current!)} r={4} fill="#fff" stroke={COLORS.current} strokeWidth={2} />}
          {liveLabel && <text x={plotRight} y={plotTop - 7} textAnchor="end" className={styles.liveLabel}>{liveLabel}</text>}
          {withoutCompare.length <= 3 && withoutCompare.map(index => (
            <g key={index} textAnchor="middle" className={styles.haloLabel}>
              <text x={x(index)} y={plotBottom - 20}>{text('同期', 'No prev.')}</text>
              <text x={x(index)} y={plotBottom - 8}>{text('无销售', 'sales')}</text>
            </g>
          ))}
          {peak >= 0 && peak !== active && (
            <text x={x(peak)} y={y(Math.max(values[peak]!.current!, values[peak]!.compare ?? 0)) - 9} textAnchor="middle" className={styles.peakLabel}>
              {formatValue(values[peak]!.current)}
            </text>
          )}
          {endLabels.map(label => (
            <text key={label.key} x={plotRight + 4} y={label.y + 4} className={label.className}>{label.label}</text>
          ))}
          {compare && (
            <>
              <text x={plotLeft} y={differenceTop - 8} className={styles.differenceTitle}>
                {cumulative
                  ? text('累计差额（本期 − 同期）', 'Cumulative gap (current − previous)')
                  : weekly
                    ? text('每周差额（本期 − 同期）', 'Weekly gap (current − previous)')
                    : text('每日差额（本期 − 同期）', 'Daily gap (current − previous)')}
              </text>
              {maxDifference > 0 && (
                <>
                  <text x={plotLeft - 8} y={differenceTop + 11} textAnchor="end">+{formatAxis(maxDifference)}</text>
                  <text x={plotLeft - 8} y={differenceTop + DIFFERENCE_HEIGHT - 4} textAnchor="end">{formatAxis(-maxDifference)}</text>
                </>
              )}
              <text x={plotLeft - 8} y={differenceZero + 3} textAnchor="end">0</text>
              {values.map((value, index) => {
                if (!value.difference) return null
                const length = Math.max(2, differenceLength(value.difference))
                const radius = Math.min(4, length, barWidth / 2)
                const left = x(index) - barWidth / 2
                // 贴零线的一端是直角，远端 4px 圆角；领先向上、落后向下。
                const direction = value.difference > 0 ? -1 : 1
                const tip = differenceZero + direction * length
                return (
                  <path
                    key={points[index]!.startDate}
                    fill={value.difference > 0 ? COLORS.ahead : COLORS.behind}
                    opacity={active !== null && active !== index ? 0.55 : 1}
                    d={`M${left} ${differenceZero}V${tip - direction * radius}Q${left} ${tip} ${left + radius} ${tip}H${left + barWidth - radius}Q${left + barWidth} ${tip} ${left + barWidth} ${tip - direction * radius}V${differenceZero}Z`}
                  />
                )
              })}
              <line x1={plotLeft} x2={plotRight} y1={differenceZero} y2={differenceZero} stroke={COLORS.baseline} />
            </>
          )}
          {active !== null && activeValue && (
            <>
              <line x1={x(active)} x2={x(active)} y1={plotTop} y2={plotBottom} stroke={COLORS.marker} strokeDasharray="3 3" />
              {compare && <line x1={x(active)} x2={x(active)} y1={differenceTop} y2={differenceTop + DIFFERENCE_HEIGHT} stroke={COLORS.marker} strokeDasharray="3 3" />}
              {activeValue.compare !== null && <circle cx={x(active)} cy={y(activeValue.compare)} r={4} fill="#fff" stroke={COLORS.compare} strokeWidth={2} />}
              {activeValue.current !== null && <circle cx={x(active)} cy={y(activeValue.current)} r={4.5} fill={COLORS.current} stroke="#fff" strokeWidth={2} />}
            </>
          )}
        </svg>
      )}
      <div aria-live="polite">
        {tooltip && activePoint && activeValue && (
          <div className={styles.tooltip} style={{ left: tooltip.left, top: tooltip.top, width: TOOLTIP_WIDTH }}>
            <strong className={styles.tooltipTitle}>
              {formatPeriod(activePoint.startDate, activePoint.endDate)}{cumulative ? text(' · 累计', ' · cumulative') : ''}
            </strong>
            <span className={styles.tooltipLine}>
              <i className={styles.legendLine} aria-hidden="true" /><span>{text('本期', 'Current')}</span>
              <strong>{formatValue(activeValue.current)}</strong>
            </span>
            {compare && activePoint.compareStartDate && activePoint.compareEndDate && (
              <>
                <span className={styles.tooltipLine}>
                  <i className={styles.legendDash} aria-hidden="true" />
                  <span>{text('同期', 'Prev.')} {formatPeriod(activePoint.compareStartDate, activePoint.compareEndDate)}</span>
                  <span>{formatValue(activeValue.compare)}</span>
                </span>
                <span className={`${styles.tooltipDifference} ${styles[activeTrend.tone]}`}>
                  <span>{formatSigned(activeValue.difference)}</span>
                  <span>{activeTrend.text === 'new' ? text('新增', 'New') : activeTrend.text}</span>
                </span>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
