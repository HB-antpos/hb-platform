import assert from 'node:assert/strict'
import type { PlanogramProductInsightsDto } from '../../../../types/planogram'
import {
  buildTagDisplays,
  DEFAULT_SALES_MONTHS,
  EMPTY_TAG_LOOKUP,
  formatSalesQuantity,
  indexInsights,
  MAX_SALES_RANGE_DAYS,
  recentMonthsRange,
  resolveInsightLookup,
  SALES_LOADING_TEXT,
  SALES_RANGE_PRESET_MONTHS,
  SALES_UNKNOWN_TEXT,
  salesRangeDays,
  shiftIsoDays,
  shiftIsoMonths,
  TAG_TONE_COLORS,
  tagToneOf,
} from './tagDisplay'

// 价签显示的纯逻辑：销量区间怎么算、价签上写什么、下架 / 断货怎么上色。

// ---------- 底色 ----------
assert.equal(tagToneOf('delisted'), 'delisted')
assert.equal(tagToneOf('outOfStock'), 'outOfStock')
assert.equal(tagToneOf('normal'), null, '正常的商品没有底色')
assert.equal(tagToneOf(undefined), null, '状态还没取到：不上色')
assert.equal(tagToneOf(null), null)

// 底色上的字要看得清：按 WCAG 算对比度，正文要求不低于 4.5
function luminance(hex: string) {
  const full = hex.length === 4 ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}` : hex
  const [r, g, b] = [1, 3, 5].map((start) => {
    const channel = parseInt(full.slice(start, start + 2), 16) / 255
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
function contrast(a: string, b: string) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (light + 0.05) / (dark + 0.05)
}
assert.equal(TAG_TONE_COLORS.delisted.fill, '#cf1322', '下架是红底')
assert.equal(TAG_TONE_COLORS.outOfStock.fill, '#fadb14', '断货是黄底')
for (const tone of ['delisted', 'outOfStock'] as const) {
  const color = TAG_TONE_COLORS[tone]
  assert.ok(contrast(color.fill, color.text) >= 4.5, `${tone}：底色上的字对比度 ${contrast(color.fill, color.text).toFixed(2)} 不够`)
  assert.ok(luminance(color.stroke) < luminance(color.fill), `${tone}：描边比底色深，浅色背景上价签的边看得出来`)
}
assert.ok(contrast(TAG_TONE_COLORS.delisted.fill, TAG_TONE_COLORS.outOfStock.fill) >= 3, '红和黄之间的明暗差别够大：色弱也分得出来')

// ---------- 日期 ----------
assert.equal(shiftIsoDays('2026-12-26', 1), '2026-12-27')
assert.equal(shiftIsoDays('2026-12-31', 1), '2027-01-01', '跨年')
assert.equal(shiftIsoDays('2026-03-01', -1), '2026-02-28', '平年 2 月')
assert.equal(shiftIsoDays('2028-03-01', -1), '2028-02-29', '闰年 2 月')
assert.equal(shiftIsoDays('2026-02-30', 1), '2026-02-30', '不存在的日期原样返回')
assert.equal(shiftIsoDays('26/12/2026', 1), '26/12/2026', '格式不对原样返回')

assert.equal(shiftIsoMonths('2026-12-26', -12), '2025-12-26')
assert.equal(shiftIsoMonths('2026-03-31', -1), '2026-02-28', '那个月没有 31 日：取月底')
assert.equal(shiftIsoMonths('2028-03-31', -1), '2028-02-29', '闰年取 2 月 29 日')
assert.equal(shiftIsoMonths('2028-02-29', -12), '2027-02-28', '闰日往前一年：取 2 月 28 日')
assert.equal(shiftIsoMonths('2026-01-15', -3), '2025-10-15', '跨年往前')
assert.equal(shiftIsoMonths('2026-11-30', 3), '2027-02-28', '往后也取月底')
assert.equal(shiftIsoMonths('bad', -1), 'bad')

// 默认区间：最近 12 个月，含今天
assert.equal(DEFAULT_SALES_MONTHS, 12, '默认 12 个月')
assert.deepEqual(recentMonthsRange('2026-12-26', DEFAULT_SALES_MONTHS), { from: '2025-12-27', to: '2026-12-26' }, '今天 12-26：去年 12-27 起，正好一年')
assert.equal(salesRangeDays(recentMonthsRange('2026-12-26', 12)), 365)
assert.deepEqual(recentMonthsRange('2026-03-31', 1), { from: '2026-03-01', to: '2026-03-31' }, '月底往前一个月：整个 3 月')
assert.deepEqual(recentMonthsRange('2028-02-29', 12), { from: '2027-03-01', to: '2028-02-29' })
assert.deepEqual([...SALES_RANGE_PRESET_MONTHS], [1, 3, 6, 12, 24], '快捷区间：近 1 / 3 / 6 / 12 / 24 个月')
assert.ok(SALES_RANGE_PRESET_MONTHS.includes(DEFAULT_SALES_MONTHS), '默认区间在快捷项里')
// 快捷区间都不能超过后端允许的最长区间（闰年前后各试一个今天）
assert.equal(MAX_SALES_RANGE_DAYS, 1096, '最长 3 年，与后端 MaxSalesRangeDays 一致')
for (const today of ['2026-12-26', '2028-02-29', '2029-03-01']) {
  for (const months of SALES_RANGE_PRESET_MONTHS) {
    const days = salesRangeDays(recentMonthsRange(today, months))
    assert.ok(days > 0 && days <= MAX_SALES_RANGE_DAYS, `今天 ${today} 近 ${months} 个月是 ${days} 天`)
  }
}

assert.equal(salesRangeDays({ from: '2026-01-01', to: '2026-01-01' }), 1, '同一天算 1 天（含两端）')
assert.equal(salesRangeDays({ from: '2024-01-01', to: '2026-12-31' }), 1096, '2024 是闰年：整三年 1096 天')
assert.equal(salesRangeDays({ from: '2026-01-02', to: '2026-01-01' }), 0, '起止颠倒')
assert.equal(salesRangeDays({ from: '', to: '2026-01-01' }), 0, '日期不合法')

// ---------- 价签上的销量 ----------
assert.equal(formatSalesQuantity(0), '0', '没卖过写 0')
assert.equal(formatSalesQuantity(1280), '1280', '不加千分位：价签窄')
assert.equal(formatSalesQuantity(-5), '-5', '退货多于销售：照实写负数')
assert.equal(formatSalesQuantity(99999), '99999')
assert.equal(formatSalesQuantity(100000), '100k', '六位数写成 k')
assert.equal(formatSalesQuantity(125499), '125k')
assert.equal(formatSalesQuantity(1234567), '1235k')
assert.equal(formatSalesQuantity(-250000), '-250k')
assert.equal(formatSalesQuantity(12.6), '13', '件数取整')

// ---------- 接口结果整理 ----------
const range = { from: '2025-12-27', to: '2026-12-26' }
const data: PlanogramProductInsightsDto = {
  salesFrom: '2025-12-27',
  salesTo: '2026-12-26',
  items: [
    { productCode: 'A', supplyStatus: 'normal', salesQuantity: 1280 },
    { productCode: 'B', supplyStatus: 'delisted', salesQuantity: 0 },
    { productCode: 'C', supplyStatus: 'outOfStock', salesQuantity: null },
  ],
}
assert.equal(indexInsights(null, range), EMPTY_TAG_LOOKUP, '还没有数据')
assert.equal(indexInsights(undefined, null), EMPTY_TAG_LOOKUP)
const lookup = indexInsights(data, range)
assert.deepEqual([...lookup.status], [['A', 'normal'], ['B', 'delisted'], ['C', 'outOfStock']])
assert.deepEqual([...lookup.sales], [['A', 1280], ['B', 0]], '销量为 0 也算有数；没有销量的不放')
// 换了区间、新数据还没到：手里是上一个区间的数，状态照用，销量不能顶着新区间显示
const stale = indexInsights(data, { from: '2026-09-27', to: '2026-12-26' })
assert.equal(stale.status.size, 3, '状态和区间无关')
assert.equal(stale.sales.size, 0, '区间对不上：销量不算数')
assert.equal(indexInsights(data, null).sales.size, 0, '价格模式不看销量')
assert.equal(indexInsights({ ...data, salesFrom: null, salesTo: null }, range).sales.size, 0, '回来的数据没带区间（只查了状态）')

// 这次没取到（接口失败）：销量不拿旧数顶，供货状态沿用上一次取到的
assert.deepEqual(resolveInsightLookup(data, null, range), lookup, '这次取到了：就用这次的')
const newer: PlanogramProductInsightsDto = { salesFrom: null, salesTo: null, items: [{ productCode: 'A', supplyStatus: 'delisted', salesQuantity: null }] }
assert.deepEqual([...resolveInsightLookup(newer, data, null).status], [['A', 'delisted']], '这次取到了：不掺上一次的')
const failed = resolveInsightLookup(null, data, range)
assert.deepEqual([...failed.status], [['A', 'normal'], ['B', 'delisted'], ['C', 'outOfStock']], '没取到：红黄底色不跟着消失')
assert.equal(failed.sales.size, 0, '没取到：哪怕上一次正好是同一个区间，也不显示旧销量')
assert.equal(resolveInsightLookup(null, null, range), EMPTY_TAG_LOOKUP, '一次都没取到过')
assert.equal(resolveInsightLookup(undefined, undefined, null), EMPTY_TAG_LOOKUP)

// ---------- 各商品的价签显示 ----------
const labels = {
  status: (tone: 'delisted' | 'outOfStock') => (tone === 'delisted' ? '下架' : '断货'),
  sales: (quantity: number) => `销量 ${quantity} 件`,
}
const codes = ['A', 'B', 'C', 'D']
// 价格模式：只有下架 / 断货的商品要改，字不动
const priceMode = buildTagDisplays({ codes, mode: 'price', lookup, loading: false, labels })
assert.deepEqual([...priceMode], [
  ['B', { text: null, tone: 'delisted', note: '下架' }],
  ['C', { text: null, tone: 'outOfStock', note: '断货' }],
], '价格模式：正常商品不在结果里，画布照常画')
assert.equal(buildTagDisplays({ codes, mode: 'price', lookup: EMPTY_TAG_LOOKUP, loading: true, labels }).size, 0, '状态还没取到：都照常画，不闪')
// 销量模式：每个商品都换字
const salesMode = buildTagDisplays({ codes, mode: 'sales', lookup, loading: false, labels })
assert.deepEqual(salesMode.get('A'), { text: '1280', tone: null, note: '销量 1280 件' })
assert.deepEqual(salesMode.get('B'), { text: '0', tone: 'delisted', note: '下架 | 销量 0 件' }, '状态在前，销量在后')
assert.deepEqual(salesMode.get('C'), { text: SALES_UNKNOWN_TEXT, tone: 'outOfStock', note: '断货' }, '没有销量数：写「—」，提示里不编数字')
assert.deepEqual(salesMode.get('D'), { text: SALES_UNKNOWN_TEXT, tone: null, note: '' }, '接口没返回的商品（主档查不到）')
// 还在取：没到的写「…」，已经有的照写
const loadingMode = buildTagDisplays({ codes, mode: 'sales', lookup, loading: true, labels })
assert.equal(loadingMode.get('A')?.text, '1280')
assert.equal(loadingMode.get('D')?.text, SALES_LOADING_TEXT)
assert.equal(buildTagDisplays({ codes, mode: 'sales', lookup: stale, loading: true, labels }).get('B')?.text, SALES_LOADING_TEXT, '换区间时不显示上一个区间的数')
assert.equal(buildTagDisplays({ codes, mode: 'sales', lookup: stale, loading: true, labels }).get('B')?.tone, 'delisted', '换区间时底色不闪')
assert.notEqual(SALES_LOADING_TEXT, SALES_UNKNOWN_TEXT, '在取和没取到要分得出来')
assert.equal(buildTagDisplays({ codes: [], mode: 'sales', lookup, loading: false, labels }).size, 0)

console.log('tagDisplay.test: ok')
