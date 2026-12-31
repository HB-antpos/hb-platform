import assert from "node:assert/strict";
import {
  POS_API_ENTRY_USAGE_MAX_RANGE_DAYS,
  USAGE_CHART_MIN_BAR_STEP,
  addDays,
  buildStackedChart,
  buildUsagePresets,
  countDaysInclusive,
  cycleUsageSort,
  findMatchingPreset,
  findUsageEntry,
  formatBucketAxisLabel,
  formatBucketTitle,
  formatCount,
  formatErrorRate,
  formatShare,
  getDefaultUsageRange,
  getSydneyToday,
  getUsageChartWidth,
  isValidIsoDate,
  niceStep,
  sortUsageRows,
  startOfMonth,
  startOfWeek,
  validateUsageRange,
  type PosApiEntryUsageBucket,
  type PosApiEntryUsageEntry,
} from "./pos-api-entry-usage-logic";

function bucket(bucketStart: string, counts: Partial<Record<PosApiEntryUsageEntry, number>>, partial = false): PosApiEntryUsageBucket {
  const entries = (["edge", "aws", "direct", "unknown"] as const).map((entry) => ({
    entry,
    requests: counts[entry] ?? 0,
    status4xx: 0,
    status5xx: 0,
    share: 0,
  }));
  const total = entries.reduce((sum, item) => sum + item.requests, 0);
  return { bucketStart, bucketEnd: bucketStart, partial, total: { requests: total, status4xx: 0, status5xx: 0 }, entries };
}

// ───────── 日期运算：纯日历日，不受设备时区 / 夏令时影响 ─────────

assert.equal(isValidIsoDate("2026-10-24"), true, "合法日期");
assert.equal(isValidIsoDate("2026-02-30"), false, "2 月 30 日不合法（不能被滚动成 3 月 2 日）");
assert.equal(isValidIsoDate("2026-10-1"), false, "必须零填充");
assert.equal(isValidIsoDate("2026/10/24"), false, "分隔符必须是 -");
assert.equal(isValidIsoDate(""), false, "空串不合法");
assert.equal(isValidIsoDate("2028-02-29"), true, "闰年 2 月 29 日合法");
assert.equal(isValidIsoDate("2027-02-29"), false, "平年 2 月 29 日不合法");

assert.equal(addDays("2026-10-31", 1), "2026-11-01", "跨月");
assert.equal(addDays("2026-01-01", -1), "2025-12-31", "跨年");
assert.equal(addDays("2026-10-04", 1), "2026-10-05", "悉尼夏令时切换日（10-04）也恰好加一天");
assert.equal(addDays("bad", 3), "bad", "非法日期原样返回，不抛异常");

assert.equal(countDaysInclusive("2026-10-01", "2026-10-01"), 1, "同一天算 1 天");
assert.equal(countDaysInclusive("2026-10-01", "2026-10-31"), 31, "含首尾");
assert.equal(countDaysInclusive("2026-10-02", "2026-10-01"), 0, "倒序不是合法跨度");
assert.equal(countDaysInclusive("x", "2026-10-01"), 0, "非法日期为 0");

// 周一起算：2026-10-24 是周六，所在周周一是 10-19；周日 10-25 仍属同一周；10-26 周一进入下一周
assert.equal(startOfWeek("2026-10-24"), "2026-10-19", "周六 → 当周周一");
assert.equal(startOfWeek("2026-10-25"), "2026-10-19", "周日属于上一个周一开始的周");
assert.equal(startOfWeek("2026-10-26"), "2026-10-26", "周一就是自己");
assert.equal(startOfWeek("2026-01-01"), "2025-12-29", "跨年的周");
assert.equal(startOfMonth("2026-10-24"), "2026-10-01", "月初");

// 悉尼「今天」：UTC 14:30 在悉尼已经是第二天（夏令时 UTC+11，冬令时 UTC+10 都过了零点）
assert.equal(getSydneyToday(new Date("2026-12-05T14:30:00Z")), "2026-12-06", "夏令时期间 UTC 下午已是悉尼次日");
assert.equal(getSydneyToday(new Date("2026-07-01T14:30:00Z")), "2026-07-02", "冬令时期间同理");
assert.equal(getSydneyToday(new Date("2026-07-01T02:00:00Z")), "2026-07-01", "悉尼白天与 UTC 同一天");

// ───────── 默认范围 ─────────

assert.deepEqual(getDefaultUsageRange("day", "2026-10-24"), { startDate: "2026-09-25", endDate: "2026-10-24" }, "按日默认最近 30 天（含今天）");
assert.deepEqual(getDefaultUsageRange("week", "2026-10-24"), { startDate: "2026-08-03", endDate: "2026-10-24" }, "按周默认 12 个周，起点对齐周一");
assert.equal(new Date(`${getDefaultUsageRange("week", "2026-10-24").startDate}T00:00:00Z`).getUTCDay(), 1, "周起点是周一");
assert.deepEqual(getDefaultUsageRange("month", "2026-10-24"), { startDate: "2025-11-01", endDate: "2026-10-24" }, "按月默认 12 个月，起点对齐月初");
for (const granularity of ["day", "week", "month"] as const) {
  const range = getDefaultUsageRange(granularity, "2026-10-24");
  assert.equal(validateUsageRange(range.startDate, range.endDate), null, `${granularity} 默认范围必须通过校验`);
}

// ───────── 校验 ─────────

assert.equal(POS_API_ENTRY_USAGE_MAX_RANGE_DAYS, 400, "跨度上限与后端 PosApiEntryUsageService.MaxRangeDays 一致");
assert.equal(validateUsageRange("2026-10-01", "2026-10-31"), null, "正常范围");
assert.equal(validateUsageRange("2026-10-31", "2026-10-01"), "reversed", "开始晚于结束");
assert.equal(validateUsageRange("2026-13-01", "2026-10-01"), "invalid", "非法日期");
assert.equal(validateUsageRange("2025-09-20", "2026-10-24"), null, "正好 400 天允许");
assert.equal(validateUsageRange("2025-09-19", "2026-10-24"), "tooLarge", "401 天拒绝");

// ───────── 预设 ─────────

const presets = buildUsagePresets("2026-10-24");
assert.deepEqual(presets.map((p) => p.key), ["last7", "last30", "last90", "thisMonth", "lastMonth", "last12Months"], "预设顺序");
const byKey = Object.fromEntries(presets.map((p) => [p.key, p]));
assert.deepEqual([byKey.last7.startDate, byKey.last7.endDate], ["2026-10-18", "2026-10-24"], "近 7 天含今天");
assert.deepEqual([byKey.thisMonth.startDate, byKey.thisMonth.endDate], ["2026-10-01", "2026-10-24"], "本月到今天");
assert.deepEqual([byKey.lastMonth.startDate, byKey.lastMonth.endDate], ["2026-09-01", "2026-09-30"], "上月整月");
assert.deepEqual(
  buildUsagePresets("2026-01-15").find((p) => p.key === "lastMonth"),
  { key: "lastMonth", startDate: "2025-12-01", endDate: "2025-12-31" },
  "1 月的「上月」跨年",
);
for (const preset of presets) {
  assert.equal(validateUsageRange(preset.startDate, preset.endDate), null, `预设 ${preset.key} 必须通过校验`);
}
assert.equal(findMatchingPreset(getDefaultUsageRange("day", "2026-10-24"), presets), "last30", "按日默认范围就是「近 30 天」");
assert.equal(findMatchingPreset({ startDate: "2026-10-02", endDate: "2026-10-24" }, presets), null, "手选的范围不点亮任何快捷项");

// ───────── 格式化 ─────────

assert.equal(formatCount(1234567), "1,234,567", "千分位");
assert.equal(formatCount(999), "999", "不足四位不加分隔符");
assert.equal(formatCount(1000), "1,000", "四位");
assert.equal(formatCount(0), "0", "0");
assert.equal(formatCount(Number.NaN), "0", "NaN 按 0");
assert.equal(formatShare(0), "0%", "0");
assert.equal(formatShare(0.0004), "<0.1%", "极小但非 0 不显示成 0%");
assert.equal(formatShare(0.5), "50%", "整数百分比去掉 .0");
assert.equal(formatShare(0.6234), "62.3%", "一位小数");
assert.equal(formatShare(1), "100%", "100%");
assert.equal(formatShare(0.99999), "100%", "四舍五入到 100% 不显示 100.0%");
assert.equal(formatErrorRate({ requests: 0, status4xx: 0, status5xx: 0 }), "—", "没有请求时不算比率");
assert.equal(formatErrorRate({ requests: 200, status4xx: 10, status5xx: 1 }), "0.5%", "5xx 占比");

assert.equal(formatBucketAxisLabel("2026-10-24", "day"), "10-24", "日轴标签");
assert.equal(formatBucketAxisLabel("2026-10-19", "week"), "10-19", "周轴标签用周一");
assert.equal(formatBucketAxisLabel("2026-10-01", "month"), "2026-10", "月轴标签");
const weekBucket = { ...bucket("2026-10-19", {}), bucketEnd: "2026-10-25" };
assert.equal(formatBucketTitle(weekBucket, "week"), "2026-10-19 ~ 2026-10-25", "周标题含起止");
assert.equal(formatBucketTitle(weekBucket, "day"), "2026-10-19", "日标题");
assert.equal(formatBucketTitle({ ...weekBucket, bucketStart: "2026-10-01" }, "month"), "2026-10", "月标题");

assert.equal(findUsageEntry(bucket("2026-10-19", { aws: 7 }).entries, "aws").requests, 7, "取某条线路的用量");
assert.deepEqual(findUsageEntry([], "direct"), { entry: "direct", requests: 0, status4xx: 0, status5xx: 0, share: 0 }, "缺失的线路按 0 兜底");

// ───────── 明细排序 ─────────

const rows = [
  { id: "a", total: { requests: 10, status4xx: 3, status5xx: 0 }, entries: bucket("x", { edge: 10 }).entries, share: 0.1 },
  { id: "b", total: { requests: 30, status4xx: 1, status5xx: 2 }, entries: bucket("x", { edge: 5, aws: 25 }).entries, share: 0.3 },
  { id: "c", total: { requests: 30, status4xx: 0, status5xx: 9 }, entries: bucket("x", { direct: 30 }).entries, share: 0.6 },
];
const ids = (list: { id: string }[]) => list.map((row) => row.id).join("");
assert.equal(ids(sortUsageRows(rows, null)), "abc", "不排序保持原顺序");
assert.notEqual(sortUsageRows(rows, null), rows, "返回新数组，不改动传入的数据");
assert.equal(ids(sortUsageRows(rows, { key: "total", direction: "desc" })), "bca", "合计从大到小；相同的保持原有先后");
assert.equal(ids(sortUsageRows(rows, { key: "total", direction: "asc" })), "abc", "合计从小到大；相同的保持原有先后");
assert.equal(ids(sortUsageRows(rows, { key: "status4xx", direction: "desc" })), "abc", "按 4xx");
assert.equal(ids(sortUsageRows(rows, { key: "status5xx", direction: "desc" })), "cba", "按 5xx");
assert.equal(ids(sortUsageRows(rows, { key: "aws", direction: "desc" })), "bac", "按某条线路的请求数");
assert.equal(ids(sortUsageRows(rows, { key: "kindShare", direction: "desc" })), "cba", "按占总请求");
assert.equal(ids(rows), "abc", "排序不改动原数组");

assert.deepEqual(cycleUsageSort(null, "total"), { key: "total", direction: "desc" }, "第一次点：从大到小");
assert.deepEqual(cycleUsageSort({ key: "total", direction: "desc" }, "total"), { key: "total", direction: "asc" }, "第二次点：从小到大");
assert.equal(cycleUsageSort({ key: "total", direction: "asc" }, "total"), null, "第三次点：取消排序");
assert.deepEqual(cycleUsageSort({ key: "total", direction: "asc" }, "aws"), { key: "aws", direction: "desc" }, "换一列从「从大到小」重新开始");

// ───────── 纵轴刻度 ─────────

assert.equal(niceStep(0), 1, "0 按 1");
assert.equal(niceStep(0.3), 1, "小于 1 按 1");
assert.equal(niceStep(1), 1, "1");
assert.equal(niceStep(1.2), 2, "1.2 → 2");
assert.equal(niceStep(3), 5, "3 → 5");
assert.equal(niceStep(6), 10, "6 → 10");
assert.equal(niceStep(230), 500, "230 → 500");
assert.equal(niceStep(12_000), 20_000, "12000 → 20000");

// ───────── 堆叠柱图几何 ─────────

const layout = { width: 400, height: 200, padLeft: 40, padRight: 0, padTop: 10, padBottom: 20 };
// 绘图区：左 40、上 10、宽 360、高 170
const empty = buildStackedChart([], layout);
assert.equal(empty.bars.length, 0, "没有数据没有柱子");
assert.equal(empty.max, 4, "没有数据时纵轴上限 4（刻度间隔 1）");
assert.deepEqual(empty.ticks.map((tick) => tick.value), [0, 1, 2, 3, 4], "刻度都是整数");

const chart = buildStackedChart(
  [
    bucket("2026-10-19", { edge: 60, aws: 30, direct: 10 }),
    bucket("2026-10-20", { edge: 0, aws: 0, direct: 0, unknown: 5 }),
    bucket("2026-10-21", {}),
  ],
  layout,
);
// 最大值 100 → 刻度间隔 niceStep(25)=50 → 上限 200
assert.equal(chart.max, 200, "纵轴上限 = 刻度间隔 × 4");
assert.deepEqual(chart.ticks.map((tick) => tick.value), [0, 50, 100, 150, 200], "刻度");
assert.equal(chart.ticks[0].y, 180, "0 刻度在绘图区底部");
assert.equal(chart.ticks[4].y, 10, "上限刻度在绘图区顶部");

const [first, second, third] = chart.bars;
assert.deepEqual(first.segments.map((s) => s.entry), ["edge", "aws", "direct"], "自下而上按 edge、aws、direct 叠");
assert.equal(first.segments[0].height, 51, "edge 60/200 × 170");
assert.equal(first.segments[0].y, 180 - 51, "edge 在最底部：顶边 = 底 - 自身高度");
assert.equal(first.segments[1].y, 180 - (90 / 200) * 170, "aws 叠在 edge 之上");
assert.equal(first.segments[2].y, 180 - (100 / 200) * 170, "direct 叠到总高");
assert.equal(first.total, 100, "总数");
assert.deepEqual(second.segments.map((s) => s.entry), ["unknown"], "0 的线路不产生矩形，unknown 在最上层");
assert.equal(third.segments.length, 0, "空桶没有矩形");
assert.equal(third.total, 0, "空桶总数 0");
// 三根柱均分 360 宽
assert.equal(first.x > 40 && first.x + first.width <= 40 + 120, true, "第一根柱在第一格内");
assert.equal(second.x > first.x + first.width, true, "柱子从左到右排列且不重叠");

// 标签稀疏：桶多时隔几根标一个，且从第一根开始
const many = Array.from({ length: 30 }, (_value, index) => bucket(addDays("2026-09-25", index), { edge: index }));
const labeled = buildStackedChart(many, layout).bars.filter((bar) => bar.showLabel);
assert.equal(labeled[0].bucketStart, "2026-09-25", "第一根一定标");
assert.equal(labeled.length <= 15, true, "标签数量受控");
assert.equal(buildStackedChart(many.slice(0, 5), layout).bars.every((bar) => bar.showLabel), true, "桶少时每根都标");
assert.equal(buildStackedChart(many, { ...layout, maxLabels: 6 }).bars.filter((bar) => bar.showLabel).length, 6, "手机上按更少的标签数抽稀");

// 画布宽度：桶少铺满容器，桶多按最小柱宽撑开（外层横向滚动）
assert.equal(getUsageChartWidth(340, 12, 70), 340, "12 根柱子铺满容器");
assert.equal(getUsageChartWidth(340, 90, 70), 70 + 90 * USAGE_CHART_MIN_BAR_STEP, "90 根柱子撑开画布");
assert.equal(getUsageChartWidth(340, 0, 70), 340, "没有数据时就是容器宽度");

console.log("pos-api-entry-usage-logic ok");
