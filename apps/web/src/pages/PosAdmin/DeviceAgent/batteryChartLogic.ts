import type { DeviceAgentBatteryDaily, DeviceAgentBatterySample } from '../../../types/deviceAgent'

// ---------- 电池曲线的纯计算（只给按需加载的 BatteryChart 用，不引用页面里的其他运行时模块） ----------

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

/** 相邻两个样本间隔超过 20 分钟视为缺数据：折线断开，插电底色也不跨过去。 */
export const BATTERY_CHART_GAP_MS = 20 * MINUTE_MS

/** 温度轴固定分 4 格（与电量轴 0/25/50/75/100 的网格线对齐）。 */
const TEMPERATURE_AXIS_STEPS = 4
/** 温度轴至少覆盖 20–50 ℃：常温和 45 ℃ 警戒线都在图里，不会因为数据平稳就把小波动放大成大起伏。 */
const TEMPERATURE_AXIS_FLOOR = 20
const TEMPERATURE_AXIS_CEILING = 50
/** 30 天图里「≥ 45 ℃ 分钟数」柱子的纵轴至少到 60 分钟，几分钟的小数也不会顶满。 */
const MIN_HOT_MINUTES_AXIS = 60

export interface BatteryChartPoint {
  atMs: number
  level: number | null
  /** ℃（由 0.1 ℃ 的整数换算）。 */
  temperatureC: number | null
  /** 插着电没有；读不到为 null（不画底色）。 */
  plugged: boolean | null
}

export interface BatteryLinePoint {
  atMs: number
  value: number
}

export interface BatteryTimeRange {
  startMs: number
  endMs: number
}

export interface BatteryAxis {
  min: number
  max: number
  step: number
}

/** 线性比例尺：定义域 [d0, d1] 映射到 [r0, r1]；定义域宽度为 0 时落在 r0。 */
export function createLinearScale(d0: number, d1: number, r0: number, r1: number) {
  const span = d1 - d0
  return (value: number) => (span === 0 ? r0 : r0 + ((value - d0) / span) * (r1 - r0))
}

// 插没插电：位掩码非负整数才认，0 为没插电。
function toPlugged(plugged: number | null) {
  return typeof plugged === 'number' && Number.isInteger(plugged) && plugged >= 0 ? plugged > 0 : null
}

/** 原始样本 → 画图用的点（按时间升序；时间读不懂的丢掉）。 */
export function toBatteryChartPoints(samples: DeviceAgentBatterySample[]): BatteryChartPoint[] {
  return samples
    .flatMap((sample) => {
      const atMs = Date.parse(sample.sampledAtUtc)
      return Number.isNaN(atMs)
        ? []
        : [{
            atMs,
            level: sample.level,
            temperatureC: sample.temperatureDeciC === null ? null : sample.temperatureDeciC / 10,
            plugged: toPlugged(sample.plugged),
          }]
    })
    .sort((left, right) => left.atMs - right.atMs)
}

/**
 * 把一条折线按「缺数据」切段：相邻样本间隔超过 gapMs、或这个样本没有这项数值，都从这里断开。
 * 只看相邻的样本（不论有没有这项数值），所以中间夹着一个读不到温度的样本时，温度线也会断。
 */
export function splitBatteryLineSegments(
  points: BatteryChartPoint[],
  pick: (point: BatteryChartPoint) => number | null,
  gapMs = BATTERY_CHART_GAP_MS,
): BatteryLinePoint[][] {
  const segments: BatteryLinePoint[][] = []
  let current: BatteryLinePoint[] = []
  let previous: BatteryChartPoint | null = null
  for (const point of points) {
    const value = pick(point)
    const broken = value === null || (previous !== null && point.atMs - previous.atMs > gapMs)
    if (broken && current.length > 0) {
      segments.push(current)
      current = []
    }
    if (value !== null) {
      current.push({ atMs: point.atMs, value })
    }
    previous = point
  }
  if (current.length > 0) {
    segments.push(current)
  }
  return segments
}

/**
 * 插电时段（浅色底色）：每个插着电的样本「占」到下一个样本为止；下一个样本隔了超过 gapMs（缺数据）或没有下一个时，
 * 只占它自己这一刻（画的时候给个最小宽度）。首尾相接的时段合并。
 */
export function buildBatteryPluggedRanges(points: BatteryChartPoint[], gapMs = BATTERY_CHART_GAP_MS): BatteryTimeRange[] {
  const ranges: BatteryTimeRange[] = []
  points.forEach((point, index) => {
    if (point.plugged !== true) {
      return
    }
    const next = points[index + 1]
    const endMs = next && next.atMs - point.atMs <= gapMs ? next.atMs : point.atMs
    const last = ranges[ranges.length - 1]
    if (last && point.atMs <= last.endMs) {
      last.endMs = Math.max(last.endMs, endMs)
    } else {
      ranges.push({ startMs: point.atMs, endMs })
    }
  })
  return ranges
}

/**
 * 横轴范围：截到 now，往前 days 天；有样本超出这个范围（时钟差、接口按服务器时间取的）时把范围放宽到能放下所有样本。
 */
export function getBatteryChartTimeRange(points: BatteryChartPoint[], days: number, nowMs: number): BatteryTimeRange {
  const first = points[0]?.atMs
  const last = points[points.length - 1]?.atMs
  const endMs = last === undefined ? nowMs : Math.max(nowMs, last)
  const startMs = Math.min(endMs - days * DAY_MS, first ?? endMs)
  return { startMs, endMs }
}

/**
 * 温度轴：下限取整到 10 ℃（不高于 20），总跨度取 40 的倍数（不低于覆盖到 50 ℃），这样 4 格的刻度都是整数。
 */
export function getBatteryTemperatureAxis(values: (number | null)[]): BatteryAxis {
  const known = values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
  const low = Math.min(TEMPERATURE_AXIS_FLOOR, ...known)
  const high = Math.max(TEMPERATURE_AXIS_CEILING, ...known)
  const min = Math.floor(low / 10) * 10
  const span = Math.max(1, Math.ceil((high - min) / (TEMPERATURE_AXIS_STEPS * 10))) * TEMPERATURE_AXIS_STEPS * 10
  return { min, max: min + span, step: span / TEMPERATURE_AXIS_STEPS }
}

/**
 * 横轴刻度（本机时区）：24 小时图每 4 个整点一个（00:00、04:00……），7 天图每天零点一个。只取落在范围内的。
 */
export function buildBatteryTimeTicks(range: BatteryTimeRange, days: number): number[] {
  const ticks: number[] = []
  const cursor = new Date(range.startMs)
  if (days <= 1) {
    cursor.setMinutes(0, 0, 0)
    while (cursor.getTime() < range.startMs || cursor.getHours() % 4 !== 0) {
      cursor.setHours(cursor.getHours() + 1)
    }
    while (cursor.getTime() <= range.endMs) {
      ticks.push(cursor.getTime())
      cursor.setHours(cursor.getHours() + 4)
    }
    return ticks
  }
  cursor.setHours(0, 0, 0, 0)
  if (cursor.getTime() < range.startMs) {
    cursor.setDate(cursor.getDate() + 1)
  }
  while (cursor.getTime() <= range.endMs) {
    ticks.push(cursor.getTime())
    cursor.setDate(cursor.getDate() + 1)
  }
  return ticks
}

function pad2(value: number) {
  return String(value).padStart(2, '0')
}

/** 刻度文字：24 小时图写「HH:mm」，7 天图写「MM-DD」（本机时区）。 */
export function formatBatteryTimeTick(ms: number, days: number) {
  const date = new Date(ms)
  return days <= 1
    ? `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
    : `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

/** 离 targetMs 最近的点（points 按时间升序）；没有点返回 -1。悬停提示用。 */
export function findNearestBatteryPointIndex(points: { atMs: number }[], targetMs: number) {
  if (points.length === 0) {
    return -1
  }
  let low = 0
  let high = points.length - 1
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (points[middle].atMs < targetMs) {
      low = middle + 1
    } else {
      high = middle
    }
  }
  if (low > 0 && targetMs - points[low - 1].atMs <= points[low].atMs - targetMs) {
    return low - 1
  }
  return low
}

/** 一段折线 → SVG path 的 d（坐标保留一位小数）。 */
export function buildBatteryLinePath(
  segment: BatteryLinePoint[],
  x: (atMs: number) => number,
  y: (value: number) => number,
) {
  return segment
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${x(point.atMs).toFixed(1)} ${y(point.value).toFixed(1)}`)
    .join(' ')
}

export interface BatterySamplesChartModel {
  range: BatteryTimeRange
  points: BatteryChartPoint[]
  levelSegments: BatteryLinePoint[][]
  temperatureSegments: BatteryLinePoint[][]
  pluggedRanges: BatteryTimeRange[]
  temperatureAxis: BatteryAxis
  ticks: number[]
}

/** 24 小时 / 7 天图：电量、温度两条折线（缺数据处断开）+ 插电底色 + 刻度。 */
export function buildBatterySamplesChartModel(
  samples: DeviceAgentBatterySample[],
  days: number,
  nowMs: number,
): BatterySamplesChartModel {
  const points = toBatteryChartPoints(samples)
  const range = getBatteryChartTimeRange(points, days, nowMs)
  return {
    range,
    points,
    levelSegments: splitBatteryLineSegments(points, (point) => point.level),
    temperatureSegments: splitBatteryLineSegments(points, (point) => point.temperatureC),
    pluggedRanges: buildBatteryPluggedRanges(points),
    temperatureAxis: getBatteryTemperatureAxis(points.map((point) => point.temperatureC)),
    ticks: buildBatteryTimeTicks(range, days),
  }
}

// ---------- 30 天图（每日汇总） ----------

const STAT_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

/** yyyy-MM-dd 加减天数（按日历日算，不受时区影响）。 */
export function addBatteryStatDays(statDate: string, delta: number) {
  const match = STAT_DATE_PATTERN.exec(statDate)
  if (!match) {
    return statDate
  }
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + delta))
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`
}

/** 悉尼时间的「昨天」（yyyy-MM-dd）：每日汇总不含今天，30 天图画到昨天为止。 */
export function getSydneyYesterday(nowMs: number) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Australia/Sydney',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(nowMs))
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? ''
  return addBatteryStatDays(`${part('year')}-${part('month')}-${part('day')}`, -1)
}

export interface BatteryDailySlot {
  statDate: string
  /** 这天没有汇总（没数据）为 null，图上留空。 */
  day: DeviceAgentBatteryDaily | null
}

export interface BatteryDailyLinePoint {
  index: number
  value: number
}

export interface BatteryDailyChartModel {
  slots: BatteryDailySlot[]
  temperatureAxis: BatteryAxis
  /** 最高温度折线：缺天或这天没有最高温度时断开。 */
  temperatureSegments: BatteryDailyLinePoint[][]
  /** 「≥ 45 ℃ 分钟数」柱子的纵轴上限。 */
  hotMinutesMax: number
}

/**
 * 30 天图：按日期铺满 days 个格子（截到 endDate，一般是悉尼的昨天；汇总里有更晚的日期时以它为准），没汇总的天留空。
 */
export function buildBatteryDailyChartModel(
  daily: DeviceAgentBatteryDaily[],
  days: number,
  endDate: string,
): BatteryDailyChartModel {
  const byDate = new Map(daily.map((day) => [day.statDate, day]))
  const latest = daily.reduce((max, day) => (day.statDate > max ? day.statDate : max), endDate)
  const slots: BatteryDailySlot[] = []
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const statDate = addBatteryStatDays(latest, -offset)
    slots.push({ statDate, day: byDate.get(statDate) ?? null })
  }
  const temperatureSegments: BatteryDailyLinePoint[][] = []
  let current: BatteryDailyLinePoint[] = []
  slots.forEach((slot, index) => {
    const temperature = slot.day?.maxTemperatureDeciC
    if (typeof temperature === 'number') {
      current.push({ index, value: temperature / 10 })
    } else if (current.length > 0) {
      temperatureSegments.push(current)
      current = []
    }
  })
  if (current.length > 0) {
    temperatureSegments.push(current)
  }
  const temperatures = slots.map((slot) => (
    typeof slot.day?.maxTemperatureDeciC === 'number' ? slot.day.maxTemperatureDeciC / 10 : null
  ))
  const hotMinutes = slots.map((slot) => slot.day?.minutesAtOrAbove45C ?? 0)
  return {
    slots,
    temperatureAxis: getBatteryTemperatureAxis(temperatures),
    temperatureSegments,
    hotMinutesMax: Math.max(MIN_HOT_MINUTES_AXIS, ...hotMinutes),
  }
}
