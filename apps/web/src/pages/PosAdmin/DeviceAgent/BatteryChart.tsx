import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { DeviceAgentBatteryHistory } from '../../../types/deviceAgent'
import {
  buildBatteryDailyChartModel,
  buildBatteryLinePath,
  buildBatterySamplesChartModel,
  createLinearScale,
  findNearestBatteryPointIndex,
  formatBatteryTimeTick,
  getSydneyYesterday,
  type BatteryAxis,
} from './batteryChartLogic'

// 手写 SVG（项目不引图表库）。本文件只在详情抽屉里按需加载，运行时只依赖 react、i18n 和同目录的纯计算文件。

const COLORS = {
  level: '#1677ff',
  temperature: '#fa8c16',
  plugged: 'rgba(82, 196, 26, 0.14)',
  levelRange: 'rgba(22, 119, 255, 0.22)',
  hot: '#ff4d4f',
  threshold: 'rgba(255, 77, 79, 0.55)',
  grid: '#f0f0f0',
  axis: '#d9d9d9',
  text: 'rgba(0, 0, 0, 0.45)',
  hover: 'rgba(0, 0, 0, 0.04)',
  guide: 'rgba(0, 0, 0, 0.25)',
}
const MARGIN = { top: 10, right: 44, bottom: 22, left: 40 }
const SAMPLES_PLOT_HEIGHT = 180
const DAILY_PLOT_HEIGHT = 150
const HOT_STRIP_GAP = 10
const HOT_STRIP_HEIGHT = 40
const LEVEL_TICKS = [0, 25, 50, 75, 100]
const THRESHOLD_C = 45
const FONT_SIZE = 11
// 一个插电时段太短（只有一个样本）时，底色至少这么宽，免得看不见。
const MIN_BAND_WIDTH = 2

const tooltipStyle: CSSProperties = {
  position: 'absolute',
  top: MARGIN.top,
  zIndex: 1,
  pointerEvents: 'none',
  whiteSpace: 'nowrap',
  background: '#fff',
  borderRadius: 6,
  padding: '6px 8px',
  fontSize: 12,
  lineHeight: '18px',
  color: 'rgba(0, 0, 0, 0.88)',
  boxShadow: '0 6px 16px 0 rgba(0, 0, 0, 0.08), 0 3px 6px -4px rgba(0, 0, 0, 0.12), 0 9px 28px 8px rgba(0, 0, 0, 0.05)',
}

/** 容器宽度（随抽屉宽度变化）；还没量到时为 0，先不画。 */
function useContainerWidth() {
  const ref = useRef<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const element = ref.current
    if (!element) {
      return undefined
    }
    const update = () => {
      const next = Math.floor(element.getBoundingClientRect().width)
      if (next > 0) {
        setWidth(next)
      }
    }
    update()
    if (typeof ResizeObserver === 'undefined') {
      return undefined
    }
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return { ref, width }
}

/** 悬停提示：鼠标在图的左半边时放右边，在右半边时放左边，不被容器裁掉。 */
function HoverTooltip({ x, width, lines }: { x: number; width: number; lines: string[] }) {
  const side: CSSProperties = x < width / 2 ? { left: x + 12 } : { right: width - x + 12 }
  return (
    <div style={{ ...tooltipStyle, ...side }}>
      {lines.map((line, index) => (
        <div key={`${index}-${line}`} style={index === 0 ? { fontWeight: 600 } : undefined}>{line}</div>
      ))}
    </div>
  )
}

interface LegendItem {
  key: string
  label: string
  swatch: CSSProperties
}

function Legend({ items }: { items: LegendItem[] }) {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 14px', fontSize: 12, color: COLORS.text, marginBottom: 6 }}>
      {items.map((item) => (
        <span key={item.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <span aria-hidden="true" style={{ display: 'inline-block', width: 14, ...item.swatch }} />
          {item.label}
        </span>
      ))}
    </div>
  )
}

function formatPercent(value: number | null | undefined) {
  return typeof value === 'number' ? `${Math.round(value)}%` : '--'
}

function formatCelsius(value: number | null | undefined) {
  return typeof value === 'number' ? `${value.toFixed(1)} ℃` : '--'
}

/** 左轴电量（0–100%）的网格线与刻度，右轴同一高度写对应的温度。 */
function DualAxisGrid({
  left,
  right,
  levelY,
  temperatureAxis,
}: {
  left: number
  right: number
  levelY: (value: number) => number
  temperatureAxis: BatteryAxis
}) {
  return (
    <>
      {LEVEL_TICKS.map((level, index) => {
        const y = levelY(level)
        const temperature = temperatureAxis.min + index * temperatureAxis.step
        return (
          <g key={level}>
            <line x1={left} x2={right} y1={y} y2={y} stroke={level === 0 ? COLORS.axis : COLORS.grid} />
            <text x={left - 6} y={y} dy="0.32em" textAnchor="end" fontSize={FONT_SIZE} fill={COLORS.text}>{`${level}%`}</text>
            <text x={right + 6} y={y} dy="0.32em" fontSize={FONT_SIZE} fill={COLORS.text}>{`${temperature}℃`}</text>
          </g>
        )
      })}
    </>
  )
}

/** 一组折线段：两点以上画线，只有一个点的段画个小圆点（前后都缺数据时也看得见）。 */
function LineSegments<T>({
  segments,
  x,
  y,
  color,
  toPath,
}: {
  segments: T[][]
  x: (point: T) => number
  y: (point: T) => number
  color: string
  toPath: (segment: T[]) => string
}) {
  return (
    <>
      {segments.map((segment, index) => (segment.length > 1 ? (
        <path key={index} d={toPath(segment)} fill="none" stroke={color} strokeWidth={1.75} strokeLinejoin="round" strokeLinecap="round" />
      ) : (
        <circle key={index} cx={x(segment[0])} cy={y(segment[0])} r={2} fill={color} />
      )))}
    </>
  )
}

function SamplesChart({ history, nowMs }: { history: DeviceAgentBatteryHistory; nowMs: number }) {
  const { t } = useTranslation()
  const { ref, width } = useContainerWidth()
  const [hoverIndex, setHoverIndex] = useState<number | null>(null)
  const model = useMemo(
    () => buildBatterySamplesChartModel(history.samples, history.days, nowMs),
    [history.days, history.samples, nowMs],
  )

  const height = MARGIN.top + SAMPLES_PLOT_HEIGHT + MARGIN.bottom
  const left = MARGIN.left
  const right = Math.max(left + 1, width - MARGIN.right)
  const top = MARGIN.top
  const bottom = MARGIN.top + SAMPLES_PLOT_HEIGHT
  const x = createLinearScale(model.range.startMs, model.range.endMs, left, right)
  const levelY = createLinearScale(0, 100, bottom, top)
  const temperatureY = createLinearScale(model.temperatureAxis.min, model.temperatureAxis.max, bottom, top)
  const hovered = hoverIndex === null ? null : model.points[hoverIndex] ?? null

  // 悬停：按横坐标找最近的样本（指针事件同时覆盖鼠标和触屏）。
  const onPointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const offsetX = event.clientX - event.currentTarget.getBoundingClientRect().left
    if (offsetX < left || offsetX > right) {
      setHoverIndex(null)
      return
    }
    const targetMs = model.range.startMs + ((offsetX - left) / (right - left)) * (model.range.endMs - model.range.startMs)
    const index = findNearestBatteryPointIndex(model.points, targetMs)
    setHoverIndex(index < 0 ? null : index)
  }

  // 刻度文字之间至少留 40px，太挤时隔几个标一次。
  const tickStep = Math.max(1, Math.ceil((model.ticks.length * 40) / Math.max(1, right - left)))
  const thresholdVisible = THRESHOLD_C > model.temperatureAxis.min && THRESHOLD_C < model.temperatureAxis.max

  return (
    <div>
      <Legend
        items={[
          { key: 'level', label: t('deviceAgent.battery.chart.level'), swatch: { height: 2, background: COLORS.level } },
          { key: 'temperature', label: t('deviceAgent.battery.chart.temperature'), swatch: { height: 2, background: COLORS.temperature } },
          { key: 'plugged', label: t('deviceAgent.battery.chart.pluggedBand'), swatch: { height: 10, background: COLORS.plugged } },
          { key: 'threshold', label: t('deviceAgent.battery.chart.threshold'), swatch: { height: 0, borderTop: `1px dashed ${COLORS.threshold}` } },
        ]}
      />
      <div ref={ref} role="img" aria-label={t('deviceAgent.battery.chart.aria')} style={{ position: 'relative', width: '100%', height }}>
        {width > 0 ? (
          <svg
            width={width}
            height={height}
            aria-hidden="true"
            style={{ display: 'block', touchAction: 'pan-y' }}
            onPointerMove={onPointerMove}
            onPointerLeave={() => setHoverIndex(null)}
          >
            {model.pluggedRanges.map((range) => {
              const start = x(range.startMs)
              return (
                <rect
                  key={range.startMs}
                  x={start}
                  y={top}
                  width={Math.max(MIN_BAND_WIDTH, x(range.endMs) - start)}
                  height={bottom - top}
                  fill={COLORS.plugged}
                />
              )
            })}
            <DualAxisGrid left={left} right={right} levelY={levelY} temperatureAxis={model.temperatureAxis} />
            {thresholdVisible ? (
              <line
                x1={left}
                x2={right}
                y1={temperatureY(THRESHOLD_C)}
                y2={temperatureY(THRESHOLD_C)}
                stroke={COLORS.threshold}
                strokeDasharray="4 3"
              />
            ) : null}
            {model.ticks.filter((_, index) => index % tickStep === 0).map((tick) => (
              <text key={tick} x={x(tick)} y={bottom + 15} textAnchor="middle" fontSize={FONT_SIZE} fill={COLORS.text}>
                {formatBatteryTimeTick(tick, history.days)}
              </text>
            ))}
            <LineSegments
              segments={model.temperatureSegments}
              x={(point) => x(point.atMs)}
              y={(point) => temperatureY(point.value)}
              color={COLORS.temperature}
              toPath={(segment) => buildBatteryLinePath(segment, x, temperatureY)}
            />
            <LineSegments
              segments={model.levelSegments}
              x={(point) => x(point.atMs)}
              y={(point) => levelY(point.value)}
              color={COLORS.level}
              toPath={(segment) => buildBatteryLinePath(segment, x, levelY)}
            />
            {hovered ? (
              <g pointerEvents="none">
                <line x1={x(hovered.atMs)} x2={x(hovered.atMs)} y1={top} y2={bottom} stroke={COLORS.guide} />
                {hovered.level === null ? null : (
                  <circle cx={x(hovered.atMs)} cy={levelY(hovered.level)} r={3.5} fill="#fff" stroke={COLORS.level} strokeWidth={2} />
                )}
                {hovered.temperatureC === null ? null : (
                  <circle
                    cx={x(hovered.atMs)}
                    cy={temperatureY(hovered.temperatureC)}
                    r={3.5}
                    fill="#fff"
                    stroke={COLORS.temperature}
                    strokeWidth={2}
                  />
                )}
              </g>
            ) : null}
          </svg>
        ) : null}
        {hovered && width > 0 ? (
          <HoverTooltip
            x={x(hovered.atMs)}
            width={width}
            lines={[
              new Date(hovered.atMs).toLocaleString(),
              t('deviceAgent.battery.chart.tooltip.level', { value: formatPercent(hovered.level) }),
              t('deviceAgent.battery.chart.tooltip.temperature', { value: formatCelsius(hovered.temperatureC) }),
              ...(hovered.plugged === null
                ? []
                : [t(hovered.plugged ? 'deviceAgent.battery.chart.tooltip.plugged' : 'deviceAgent.battery.chart.tooltip.unplugged')]),
            ]}
          />
        ) : null}
      </div>
    </div>
  )
}

function DailyChart({ history, nowMs }: { history: DeviceAgentBatteryHistory; nowMs: number }) {
  const { t } = useTranslation()
  const { ref, width } = useContainerWidth()
  const [hoverIndex, setHoverIndex] = useState<number | null>(null)
  const model = useMemo(
    () => buildBatteryDailyChartModel(history.daily, history.days, getSydneyYesterday(nowMs)),
    [history.daily, history.days, nowMs],
  )

  const left = MARGIN.left
  const right = Math.max(left + 1, width - MARGIN.right)
  const top = MARGIN.top
  const bottom = top + DAILY_PLOT_HEIGHT
  const stripTop = bottom + HOT_STRIP_GAP
  const stripBottom = stripTop + HOT_STRIP_HEIGHT
  const height = stripBottom + MARGIN.bottom
  const count = model.slots.length
  const slotWidth = (right - left) / Math.max(1, count)
  const center = (index: number) => left + (index + 0.5) * slotWidth
  const barWidth = Math.max(2, Math.min(14, slotWidth * 0.6))
  const levelY = createLinearScale(0, 100, bottom, top)
  const temperatureY = createLinearScale(model.temperatureAxis.min, model.temperatureAxis.max, bottom, top)
  const hotHeight = createLinearScale(0, model.hotMinutesMax, 0, HOT_STRIP_HEIGHT)
  const hovered = hoverIndex === null ? null : model.slots[hoverIndex] ?? null
  // 日期刻度之间至少留 40px。
  const labelEvery = Math.max(1, Math.ceil(40 / Math.max(1, slotWidth)))

  const onPointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const offsetX = event.clientX - event.currentTarget.getBoundingClientRect().left
    const index = Math.floor((offsetX - left) / slotWidth)
    setHoverIndex(offsetX < left || offsetX > right || index < 0 || index >= count ? null : index)
  }

  const tooltipLines = (): string[] => {
    if (!hovered) {
      return []
    }
    const day = hovered.day
    if (!day) {
      return [hovered.statDate, t('deviceAgent.battery.chart.tooltip.noData')]
    }
    return [
      hovered.statDate,
      t('deviceAgent.battery.chart.tooltip.levelRange', { min: formatPercent(day.minLevel), max: formatPercent(day.maxLevel) }),
      t('deviceAgent.battery.chart.tooltip.maxTemperature', {
        value: formatCelsius(day.maxTemperatureDeciC === null ? null : day.maxTemperatureDeciC / 10),
      }),
      t('deviceAgent.battery.chart.tooltip.avgTemperature', {
        value: formatCelsius(day.avgTemperatureDeciC === null ? null : day.avgTemperatureDeciC / 10),
      }),
      t('deviceAgent.battery.chart.tooltip.hotMinutes', { minutes: Math.round(day.minutesAtOrAbove45C) }),
      t('deviceAgent.battery.chart.tooltip.samples', { count: day.sampleCount }),
    ]
  }

  return (
    <div>
      <Legend
        items={[
          { key: 'range', label: t('deviceAgent.battery.chart.levelRange'), swatch: { height: 10, background: COLORS.levelRange } },
          { key: 'temperature', label: t('deviceAgent.battery.chart.maxTemperature'), swatch: { height: 2, background: COLORS.temperature } },
          { key: 'hot', label: t('deviceAgent.battery.chart.hotMinutes'), swatch: { height: 10, background: COLORS.hot } },
        ]}
      />
      <div ref={ref} role="img" aria-label={t('deviceAgent.battery.chart.ariaDaily')} style={{ position: 'relative', width: '100%', height }}>
        {width > 0 ? (
          <svg
            width={width}
            height={height}
            aria-hidden="true"
            style={{ display: 'block', touchAction: 'pan-y' }}
            onPointerMove={onPointerMove}
            onPointerLeave={() => setHoverIndex(null)}
          >
            {hoverIndex === null ? null : (
              <rect x={left + hoverIndex * slotWidth} y={top} width={slotWidth} height={stripBottom - top} fill={COLORS.hover} />
            )}
            <DualAxisGrid left={left} right={right} levelY={levelY} temperatureAxis={model.temperatureAxis} />
            {model.slots.map((slot, index) => {
              const day = slot.day
              if (!day || (day.minLevel === null && day.maxLevel === null)) {
                return null
              }
              // 只有一头时按同一个值画，至少留 2px 高。
              const high = levelY(day.maxLevel ?? day.minLevel ?? 0)
              const low = levelY(day.minLevel ?? day.maxLevel ?? 0)
              return (
                <rect
                  key={slot.statDate}
                  x={center(index) - barWidth / 2}
                  y={Math.min(high, low - 2)}
                  width={barWidth}
                  height={Math.max(2, low - high)}
                  rx={2}
                  fill={COLORS.levelRange}
                />
              )
            })}
            <LineSegments
              segments={model.temperatureSegments}
              x={(point) => center(point.index)}
              y={(point) => temperatureY(point.value)}
              color={COLORS.temperature}
              toPath={(segment) => segment
                .map((point, index) => `${index === 0 ? 'M' : 'L'}${center(point.index).toFixed(1)} ${temperatureY(point.value).toFixed(1)}`)
                .join(' ')}
            />
            {/* 下方小条：每天 ≥ 45 ℃ 的分钟数，单独一根纵轴（悬停看具体数）。 */}
            <line x1={left} x2={right} y1={stripBottom} y2={stripBottom} stroke={COLORS.axis} />
            <text x={left - 6} y={stripBottom - HOT_STRIP_HEIGHT / 2} dy="0.32em" textAnchor="end" fontSize={10} fill={COLORS.text}>
              ≥45℃
            </text>
            {model.slots.map((slot, index) => {
              const minutes = slot.day?.minutesAtOrAbove45C ?? 0
              if (minutes <= 0) {
                return null
              }
              const barHeight = Math.max(1.5, hotHeight(minutes))
              return (
                <rect
                  key={slot.statDate}
                  x={center(index) - barWidth / 2}
                  y={stripBottom - barHeight}
                  width={barWidth}
                  height={barHeight}
                  rx={1}
                  fill={COLORS.hot}
                />
              )
            })}
            {model.slots.map((slot, index) => ((count - 1 - index) % labelEvery === 0 ? (
              <text key={slot.statDate} x={center(index)} y={stripBottom + 15} textAnchor="middle" fontSize={FONT_SIZE} fill={COLORS.text}>
                {slot.statDate.slice(5)}
              </text>
            ) : null))}
          </svg>
        ) : null}
        {hovered && hoverIndex !== null && width > 0 ? (
          <HoverTooltip x={center(hoverIndex)} width={width} lines={tooltipLines()} />
        ) : null}
      </div>
    </div>
  )
}

interface BatteryChartProps {
  history: DeviceAgentBatteryHistory
  /** 数据读到的时刻：横轴截到这里；30 天图据此算悉尼的「昨天」。 */
  nowMs: number
}

/** 24 小时 / 7 天画原始样本，30 天画每日汇总。 */
export default function BatteryChart({ history, nowMs }: BatteryChartProps) {
  return history.days === 30
    ? <DailyChart history={history} nowMs={nowMs} />
    : <SamplesChart history={history} nowMs={nowMs} />
}
