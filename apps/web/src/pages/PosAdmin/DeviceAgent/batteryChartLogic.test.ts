import type { DeviceAgentBatteryDaily, DeviceAgentBatterySample } from '../../../types/deviceAgent'
import {
  BATTERY_CHART_GAP_MS,
  addBatteryStatDays,
  buildBatteryDailyChartModel,
  buildBatteryLinePath,
  buildBatteryPluggedRanges,
  buildBatterySamplesChartModel,
  buildBatteryTimeTicks,
  createLinearScale,
  findNearestBatteryPointIndex,
  formatBatteryTimeTick,
  getBatteryChartTimeRange,
  getBatteryTemperatureAxis,
  getSydneyYesterday,
  splitBatteryLineSegments,
  toBatteryChartPoints,
} from './batteryChartLogic'

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message)
  }
}

function assertEqual<T>(actual: T, expected: T, message: string) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${String(expected)}, got ${String(actual)}`)
  }
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const T0 = Date.parse('2026-12-06T00:00:00Z')

function sample(minute: number, overrides: Partial<DeviceAgentBatterySample> = {}): DeviceAgentBatterySample {
  return {
    sampledAtUtc: new Date(T0 + minute * MINUTE).toISOString(),
    level: 80,
    status: 2,
    plugged: 1,
    temperatureDeciC: 340,
    voltageMv: 4300,
    health: 2,
    chargingState: 1,
    thermalStatus: 0,
    ...overrides,
  }
}

// ---------- 比例尺 ----------
const scale = createLinearScale(0, 100, 200, 0)
assertEqual(scale(0), 200, '定义域起点映射到值域起点')
assertEqual(scale(100), 0, '定义域终点映射到值域终点（纵轴朝上）')
assertEqual(scale(25), 150, '中间按比例')
assertEqual(createLinearScale(5, 5, 10, 20)(5), 10, '定义域宽度为 0 时落在值域起点')

// ---------- 样本 → 点 ----------
const points = toBatteryChartPoints([
  sample(10, { temperatureDeciC: 355 }),
  sample(0, { plugged: 0 }),
  { ...sample(5), sampledAtUtc: 'bad' },
  sample(20, { plugged: null }),
])
assertEqual(points.map((point) => (point.atMs - T0) / MINUTE).join(','), '0,10,20', '按时间升序，时间读不懂的丢掉')
assertEqual(points[1].temperatureC, 35.5, '0.1 ℃ 换算成 ℃')
assertEqual(points[0].plugged, false, 'plugged 0 = 没插电')
assertEqual(points[2].plugged, null, '读不到插电状态')

// ---------- 断线：相邻样本间隔超过 20 分钟、或这一项读不到 ----------
const gapPoints = toBatteryChartPoints([
  sample(0, { level: 80 }),
  sample(5, { level: 79 }),
  sample(25, { level: 78 }), // 与上一点隔 20 分钟：正好不断
  sample(46, { level: 77 }), // 隔 21 分钟：断开
  sample(50, { level: null }), // 读不到电量：断开
  sample(55, { level: 75 }),
  sample(60, { level: 74 }),
])
const levelSegments = splitBatteryLineSegments(gapPoints, (point) => point.level)
assertEqual(
  levelSegments.map((segment) => segment.map((point) => point.value).join('/')).join(' | '),
  '80/79/78 | 77 | 75/74',
  '隔 20 分钟以内连着，超过就断；读不到的点也断开',
)
assertEqual(BATTERY_CHART_GAP_MS, 20 * MINUTE, '断线阈值 20 分钟')
const temperatureSegments = splitBatteryLineSegments(gapPoints, (point) => point.temperatureC)
assertEqual(temperatureSegments.length, 2, '温度线只在缺数据处断（电量读不到不影响温度）')

// ---------- 插电底色 ----------
const plugPoints = toBatteryChartPoints([
  sample(0, { plugged: 1 }),
  sample(5, { plugged: 2 }),
  sample(10, { plugged: 0 }),
  sample(15, { plugged: 1 }),
  sample(60, { plugged: 1 }), // 与上一点隔 45 分钟：缺数据，不跨过去
  sample(65, { plugged: null }),
])
const ranges = buildBatteryPluggedRanges(plugPoints)
assertEqual(
  ranges.map((range) => `${(range.startMs - T0) / MINUTE}-${(range.endMs - T0) / MINUTE}`).join(','),
  '0-10,15-15,60-65',
  '插着电的样本占到下一个样本；隔太久或后面没有样本时只占这一刻；首尾相接的合并',
)

// ---------- 横轴范围与刻度 ----------
const now = T0 + 12 * HOUR
const range = getBatteryChartTimeRange(points, 1, now)
assertEqual(range.endMs, now, '截到当前时间')
assertEqual(range.startMs, now - DAY, '往前 1 天')
const skewed = getBatteryChartTimeRange(toBatteryChartPoints([sample(-36 * 60), sample(13 * 60)]), 1, now)
assertEqual(skewed.endMs, T0 + 13 * HOUR, '样本比当前时间晚（时钟差）时放宽到能放下')
assertEqual(skewed.startMs, T0 - 36 * HOUR, '样本比范围早时也放宽')
assertEqual(getBatteryChartTimeRange([], 7, now).startMs, now - 7 * DAY, '没有样本时按天数')

const dayTicks = buildBatteryTimeTicks({ startMs: now - DAY, endMs: now }, 1)
assert(dayTicks.length >= 6 && dayTicks.length <= 7, '24 小时图每 4 小时一个刻度')
assert(dayTicks.every((tick) => tick >= now - DAY && tick <= now), '刻度都在范围内')
assert(dayTicks.every((tick) => new Date(tick).getHours() % 4 === 0 && new Date(tick).getMinutes() === 0), '落在本机时区 4 的倍数整点')
assert(dayTicks.every((tick, index) => index === 0 || tick > dayTicks[index - 1]), '刻度递增')
const weekTicks = buildBatteryTimeTicks({ startMs: now - 7 * DAY, endMs: now }, 7)
// 范围两端都算：起点正好是零点的时区会多一个。
assert(weekTicks.length >= 7 && weekTicks.length <= 8, '7 天图每天零点一个刻度')
assert(weekTicks.every((tick) => new Date(tick).getHours() === 0 && new Date(tick).getMinutes() === 0), '落在本机时区零点')
assert(/^\d{2}:\d{2}$/.test(formatBatteryTimeTick(dayTicks[0], 1)), '24 小时图刻度写 HH:mm')
assert(/^\d{2}-\d{2}$/.test(formatBatteryTimeTick(weekTicks[0], 7)), '7 天图刻度写 MM-DD')

// ---------- 温度轴 ----------
const normalAxis = getBatteryTemperatureAxis([30, 42.5, null])
assertEqual(`${normalAxis.min}/${normalAxis.max}/${normalAxis.step}`, '20/60/10', '常温：20–60 ℃，每格 10 ℃')
const hotAxis = getBatteryTemperatureAxis([38, 65])
assertEqual(`${hotAxis.min}/${hotAxis.max}/${hotAxis.step}`, '20/100/20', '超过 60 ℃ 时跨度翻倍，刻度仍是整数')
const coldAxis = getBatteryTemperatureAxis([-5, 30])
assertEqual(`${coldAxis.min}/${coldAxis.max}/${coldAxis.step}`, '-10/70/20', '零下时下限取整到 10 ℃')
const emptyAxis = getBatteryTemperatureAxis([])
assertEqual(`${emptyAxis.min}/${emptyAxis.max}`, '20/60', '没有温度时也给一根能画的轴')

// ---------- 悬停：找最近的点 ----------
const hoverPoints = [{ atMs: 0 }, { atMs: 10 }, { atMs: 30 }]
assertEqual(findNearestBatteryPointIndex(hoverPoints, -5), 0, '比第一个还早')
assertEqual(findNearestBatteryPointIndex(hoverPoints, 4), 0, '离第一个近')
assertEqual(findNearestBatteryPointIndex(hoverPoints, 5), 0, '正好在中间取前一个')
assertEqual(findNearestBatteryPointIndex(hoverPoints, 21), 2, '离第三个近')
assertEqual(findNearestBatteryPointIndex(hoverPoints, 99), 2, '比最后一个还晚')
assertEqual(findNearestBatteryPointIndex([], 5), -1, '没有点')

// ---------- 折线路径 ----------
assertEqual(
  buildBatteryLinePath(
    [{ atMs: 0, value: 100 }, { atMs: 50, value: 50 }],
    createLinearScale(0, 100, 40, 240),
    createLinearScale(0, 100, 190, 10),
  ),
  'M40.0 10.0 L140.0 100.0',
  '坐标换算成像素，保留一位小数',
)

// ---------- 24 小时 / 7 天模型 ----------
const model = buildBatterySamplesChartModel([sample(0), sample(5, { temperatureDeciC: 470 }), sample(40)], 1, now)
assertEqual(model.points.length, 3, '三个点')
assertEqual(model.levelSegments.length, 2, '隔 35 分钟断成两段')
assertEqual(model.pluggedRanges.length, 2, '插电底色也在缺数据处断开')
assertEqual(model.temperatureAxis.max, 60, '47 ℃ 仍在 20–60 ℃ 的轴里')
assert(model.ticks.length > 0, '有刻度')

// ---------- 30 天模型（每日汇总） ----------
function daily(statDate: string, overrides: Partial<DeviceAgentBatteryDaily> = {}): DeviceAgentBatteryDaily {
  return {
    statDate,
    sampleCount: 250,
    pluggedMinutes: 1200,
    minLevel: 40,
    maxLevel: 100,
    maxTemperatureDeciC: 412,
    avgTemperatureDeciC: 330,
    minutesAtOrAbove42C: 15,
    minutesAtOrAbove45C: 0,
    pluggedNotChargingMinutes: 0,
    maxPluggedDropIn60Min: 2,
    lastHealth: 2,
    lastCycleCount: 132,
    maxThermalStatus: 1,
    estimatedCapacityMah: null,
    ...overrides,
  }
}
assertEqual(addBatteryStatDays('2026-12-01', -1), '2026-11-30', '跨月往前一天')
assertEqual(addBatteryStatDays('2026-12-31', 1), '2027-01-01', '跨年往后一天')
assertEqual(addBatteryStatDays('2026-03-01', -1), '2026-02-28', '平年二月')
// 悉尼夏令时（UTC+11）：UTC 12-05 14:00 已是悉尼 12-06 01:00，昨天是 12-05。
assertEqual(getSydneyYesterday(Date.parse('2026-12-05T14:00:00Z')), '2026-12-05', '按悉尼日期算昨天')
assertEqual(getSydneyYesterday(Date.parse('2026-12-05T12:00:00Z')), '2026-12-04', '悉尼还在 12-05 时昨天是 12-04')

const dailyModel = buildBatteryDailyChartModel(
  [
    daily('2026-12-05', { minutesAtOrAbove45C: 90 }),
    daily('2026-12-03', { maxTemperatureDeciC: null }),
    daily('2026-12-02'),
    daily('2026-12-01'),
  ],
  7,
  '2026-12-05',
)
assertEqual(dailyModel.slots.length, 7, '铺满 7 天')
assertEqual(dailyModel.slots[0].statDate, '2026-11-29', '从 6 天前开始')
assertEqual(dailyModel.slots[6].statDate, '2026-12-05', '截到昨天')
assertEqual(dailyModel.slots[5].day, null, '缺的天留空')
assertEqual(
  dailyModel.temperatureSegments.map((segment) => segment.map((point) => point.index).join('/')).join(' | '),
  '2/3 | 6',
  '最高温度线在缺天、或这天没有最高温度时断开',
)
assertEqual(dailyModel.temperatureSegments[0][0].value, 41.2, '最高温度换算成 ℃')
assertEqual(dailyModel.hotMinutesMax, 90, '柱子纵轴到最大的分钟数')
assertEqual(buildBatteryDailyChartModel([daily('2026-12-05')], 30, '2026-12-05').hotMinutesMax, 60, '柱子纵轴至少到 60 分钟')
assertEqual(
  buildBatteryDailyChartModel([daily('2026-12-07')], 3, '2026-12-05').slots.map((slot) => slot.statDate).join(','),
  '2026-12-05,2026-12-06,2026-12-07',
  '汇总里有比「昨天」更晚的日期时以它为准',
)

console.log('deviceAgent batteryChartLogic.test: ok')
