import assert from 'node:assert/strict'
import type { PlanogramProductInsightsDto } from '../../../../types/planogram'
import {
  buildSalesRanks,
  buildTagDisplays,
  DEFAULT_SALES_MONTHS,
  EMPTY_SALES_RANKS,
  EMPTY_TAG_LOOKUP,
  formatSalesQuantity,
  indexInsights,
  MAX_SALES_RANGE_DAYS,
  recentMonthsRange,
  resolveInsightLookup,
  SALES_LOADING_TEXT,
  SALES_RANGE_PRESET_MONTHS,
  SALES_RANK_COLORS,
  SALES_RANK_TIERS,
  SALES_UNKNOWN_TEXT,
  salesRangeDays,
  salesRankLabel,
  salesRankTierOf,
  shiftIsoDays,
  shiftIsoMonths,
  TAG_TONE_COLORS,
  tagToneOf,
} from './tagDisplay'

// 价签显示的纯逻辑：销量区间怎么算、价签上写什么、下架 / 断货怎么上色、销量排名怎么排。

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

// 默认区间：最近 12 个月，到昨天为止（不含今天：今天的销量还没统计完）
assert.equal(DEFAULT_SALES_MONTHS, 12, '默认 12 个月')
assert.deepEqual(recentMonthsRange('2026-12-26', DEFAULT_SALES_MONTHS), { from: '2025-12-26', to: '2026-12-25' }, '今天 12-26：到昨天 12-25 为止，去年 12-26 起，正好一年')
assert.equal(salesRangeDays(recentMonthsRange('2026-12-26', 12)), 365)
assert.deepEqual(recentMonthsRange('2026-04-01', 1), { from: '2026-03-01', to: '2026-03-31' }, '月初那天往前一个月：整个 3 月')
assert.deepEqual(recentMonthsRange('2026-03-31', 1), { from: '2026-03-01', to: '2026-03-30' }, '起始日从截止日往回推：3 月 31 日看近 1 个月是 3 月 1 日到 30 日')
assert.deepEqual(recentMonthsRange('2027-01-01', 12), { from: '2026-01-01', to: '2026-12-31' }, '元旦那天：去年一整年')
assert.deepEqual(recentMonthsRange('2028-03-01', 12), { from: '2027-03-01', to: '2028-02-29' }, '昨天是闰日')
assert.deepEqual([...SALES_RANGE_PRESET_MONTHS], [1, 3, 6, 12, 24], '快捷区间：近 1 / 3 / 6 / 12 / 24 个月')
assert.ok(SALES_RANGE_PRESET_MONTHS.includes(DEFAULT_SALES_MONTHS), '默认区间在快捷项里')
// 快捷区间都到昨天为止，而且都不能超过后端允许的最长区间（闰年前后各试一个今天）
assert.equal(MAX_SALES_RANGE_DAYS, 1096, '最长 3 年，与后端 MaxSalesRangeDays 一致')
for (const today of ['2026-12-26', '2028-02-29', '2029-03-01']) {
  for (const months of SALES_RANGE_PRESET_MONTHS) {
    const preset = recentMonthsRange(today, months)
    const days = salesRangeDays(preset)
    assert.equal(preset.to, shiftIsoDays(today, -1), `今天 ${today} 近 ${months} 个月到昨天为止，不含今天`)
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

// ---------- 销量排名：分档（按百分比，不是按名次） ----------
assert.deepEqual([...SALES_RANK_TIERS], [10, 20, 30], '三档：前 10%、前 20%、前 30%')
// 100 个商品：第 1～10 名是前 10%，第 11～20 名是前 20%，第 21～30 名是前 30%
assert.equal(salesRankTierOf(1, 100), 10)
assert.equal(salesRankTierOf(10, 100), 10, '100 个里第 10 名还在前 10%')
assert.equal(salesRankTierOf(11, 100), 20, '第 11 名进前 20%')
assert.equal(salesRankTierOf(20, 100), 20)
assert.equal(salesRankTierOf(21, 100), 30)
assert.equal(salesRankTierOf(30, 100), 30)
assert.equal(salesRankTierOf(31, 100), null, '前 30% 以外不标')
// 不是按名次：同样是第 10 名，商品少的方案里就排不进前面，商品多的方案里第 40 名也还在前 10%
assert.equal(salesRankTierOf(10, 49), 20, '49 个里第 10 名是前 20%（前 10% 只到第 5 名）')
assert.equal(salesRankTierOf(10, 20), null, '20 个里第 10 名排在一半，不标')
assert.equal(salesRankTierOf(40, 400), 10, '400 个里第 40 名还在前 10%')
// 不足一个按一个算：49 个商品时前 10% / 20% / 30% 取到第 5 / 10 / 15 名
assert.deepEqual([5, 6, 10, 11, 15, 16].map((rank) => salesRankTierOf(rank, 49)), [10, 20, 20, 30, 30, null])
// 商品很少：销量第 1 名总在前 10%
assert.equal(salesRankTierOf(1, 1), 10)
assert.deepEqual([1, 2, 3].map((rank) => salesRankTierOf(rank, 3)), [10, null, null], '3 个商品：只标第 1 名（第 2 名前面已经有三分之一的商品）')
assert.deepEqual([1, 2, 3].map((rank) => salesRankTierOf(rank, 5)), [10, 30, null], '5 个商品：第 2 名前面正好有 20%，不算前 20%，算前 30%')
assert.deepEqual([1, 2, 3, 4].map((rank) => salesRankTierOf(rank, 10)), [10, 20, 30, null], '10 个商品：一档一个')
// 正好整除时不多取：30 个商品的前 10% 是 3 个。浮点里 30 × 0.1 = 3.0000000000000004，向上取整会变成 4，所以用整数比较
assert.deepEqual([3, 4, 6, 7, 9, 10].map((rank) => salesRankTierOf(rank, 30)), [10, 20, 20, 30, 30, null])
assert.deepEqual([7, 8, 14, 15, 21, 22].map((rank) => salesRankTierOf(rank, 70)), [10, 20, 20, 30, 30, null])
assert.equal(salesRankTierOf(0, 100), null, '名次从 1 起')
assert.equal(salesRankTierOf(Number.NaN, 100), null)
assert.equal(salesRankTierOf(1, 0), null, '没有商品')
assert.equal(salesRankTierOf(5, 4), null, '名次不会比商品数大')
assert.deepEqual(SALES_RANK_TIERS.map(salesRankLabel), ['TOP 10%', 'TOP 20%', 'TOP 30%'], '徽章上的字带百分号，不会被当成前 10 名')

// 徽章上的字要看得清；三档互相不重色，也不和下架红、断货黄、选中蓝、冲突红、警告橙撞色
for (const tier of SALES_RANK_TIERS) {
  const color = SALES_RANK_COLORS[tier]
  assert.ok(contrast(color.fill, color.text) >= 4.5, `TOP ${tier}：底色上的字对比度 ${contrast(color.fill, color.text).toFixed(2)} 不够`)
}
/** 色相（0～360 度）。 */
function hue(hex: string) {
  const [r, g, b] = [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16) / 255)
  const max = Math.max(r, g, b)
  const delta = max - Math.min(r, g, b)
  if (delta === 0) return 0
  const raw = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4
  return (raw * 60 + 360) % 360
}
const hueGap = (a: string, b: string) => {
  const gap = Math.abs(hue(a) - hue(b))
  return Math.min(gap, 360 - gap)
}
const rankFills = SALES_RANK_TIERS.map((tier) => SALES_RANK_COLORS[tier].fill)
assert.equal(new Set(rankFills).size, 3, '三档三种颜色')
for (const [index, fill] of rankFills.entries()) {
  assert.match(fill, /^#[0-9a-f]{6}$/, '底色写成六位十六进制')
  for (const other of rankFills.slice(index + 1)) assert.ok(hueGap(fill, other) >= 60, `${fill} 和 ${other} 色相差得不够开`)
  // 已经有含义的颜色：下架、断货、选中、冲突、警告（两种橙）
  for (const taken of [TAG_TONE_COLORS.delisted.fill, TAG_TONE_COLORS.outOfStock.fill, '#1677ff', '#ff4d4f', '#fa8c16', '#faad14']) {
    assert.ok(hueGap(fill, taken) >= 25 || Math.abs(luminance(fill) - luminance(taken)) >= 0.25, `${fill} 和已有含义的 ${taken} 太像`)
  }
}

// ---------- 销量排名：排名次 ----------
const noteOf = (rank: number, tier: number, total: number) => `${total} 个里第 ${rank} 名（前 ${tier}%）`
const salesOf = (entries: Record<string, number>) => new Map(Object.entries(entries))
const tiersOf = (ranks: Map<string, { tier: number }>) => [10, 20, 30].map((tier) => [...ranks.values()].filter((rank) => rank.tier === tier).length)
/** n 个商品，销量各不相同、从高到低。 */
const products = (count: number) => Array.from({ length: count }, (_, index) => `P${String(index + 1).padStart(3, '0')}`)
const descendingSales = (codes: string[]) => new Map(codes.map((code, index) => [code, 5000 - index]))
// 按销量从高到低；同一个商品挂了几个钩只算一个，百分比的底数也按去重后的商品数（这里是 3 个）。
// 3 个商品只标第 1 名：第 2 名前面已经有三分之一的商品
const simple = buildSalesRanks(['C', 'A', 'B', 'A'], salesOf({ A: 5, B: 90, C: 30 }), noteOf)
assert.deepEqual([...simple], [['B', { rank: 1, total: 3, tier: 10, note: '3 个里第 1 名（前 10%）' }]])
assert.deepEqual([...buildSalesRanks(['A', 'B', 'C'], salesOf({ A: 5, B: 90, C: 30 }), noteOf)], [...simple], '商品在方案里的先后不影响名次')
// 卖出过才排：没卖（0）、退货多于销售（负数）、销量还没取到的都不排，也不占名次；不在方案里的商品（Z）不算
const partial = buildSalesRanks(['A', 'B', 'C', 'D', 'E'], salesOf({ A: 0, B: -3, C: 7, E: 2, Z: 999 }), noteOf)
assert.deepEqual([...partial].map(([code, rank]) => [code, rank.rank, rank.tier]), [['C', 1, 10], ['E', 2, 30]], '0、负数、没取到的不排')
// 没卖出过的商品算在百分比的底数里：10 个商品只有 2 个卖出过，这 2 个就是前 10% 和前 20%
// （要是只在卖出过的 2 个里算，第 2 名前面已经有一半，就标不上了）
const fewSold = buildSalesRanks(products(10), salesOf({ P004: 8, P009: 3 }), noteOf)
assert.deepEqual([...fewSold].map(([code, rank]) => [code, rank.rank, rank.total, rank.tier]), [['P004', 1, 10, 10], ['P009', 2, 10, 20]])
// 100 个商品销量各不相同：前 10% / 20% / 30% 各 10 个，第 10 / 11、20 / 21、30 / 31 名分别落在两边
const many = products(100)
const descending = descendingSales(many)
const ranked = buildSalesRanks(many, descending, noteOf)
assert.equal(ranked.size, 30, '100 个商品：只留销量排在前 30% 的 30 个')
assert.deepEqual(tiersOf(ranked), [10, 10, 10])
assert.deepEqual([10, 11, 20, 21, 30].map((place) => ranked.get(many[place - 1])?.tier), [10, 20, 20, 30, 30])
assert.equal(ranked.get(many[30]), undefined, '第 31 名不标')
assert.deepEqual([...ranked.keys()].slice(0, 3), ['P001', 'P002', 'P003'], '结果的先后就是名次的先后')
// 不是固定标 30 个：商品少的方案标得少，商品多的方案标得多
assert.deepEqual(tiersOf(buildSalesRanks(products(49), descendingSales(products(49)), noteOf)), [5, 5, 5], '49 个商品：每档 5 个（4.9 个按 5 个算）')
assert.deepEqual(tiersOf(buildSalesRanks(products(13), descendingSales(products(13)), noteOf)), [2, 1, 1], '13 个商品：前 10% 是 2 个（1.3 个按 2 个算），前 20% 到第 3 名，前 30% 到第 4 名')
assert.deepEqual(tiersOf(buildSalesRanks(products(243), descendingSales(products(243)), noteOf)), [25, 24, 24], '243 个商品：前 10% 到第 25 名，前 20% 到第 49 名，前 30% 到第 73 名')
// 销量相同的并列，后面的名次顺延：1、2、2、4
const tiedSales = new Map(descending)
tiedSales.set('P003', tiedSales.get('P002')!)
assert.deepEqual(['P001', 'P002', 'P003', 'P004'].map((code) => buildSalesRanks(many, tiedSales, noteOf).get(code)?.rank), [1, 2, 2, 4])
// 并列压在档位边界上：第 10 名有 3 个并列，都算前 10%（这一档就有 12 个），下一个是第 13 名
const boundary = new Map(descending)
boundary.set(many[10], boundary.get(many[9])!)
boundary.set(many[11], boundary.get(many[9])!)
const boundaryRanks = buildSalesRanks(many, boundary, noteOf)
assert.deepEqual([10, 11, 12].map((place) => boundaryRanks.get(many[place - 1])?.rank), [10, 10, 10], '并列的商品不会一个有徽章一个没有')
assert.deepEqual(tiersOf(boundaryRanks), [12, 8, 10])
assert.deepEqual(boundaryRanks.get(many[12]), { rank: 13, total: 100, tier: 20, note: '100 个里第 13 名（前 20%）' })
// 并列压在前 30% 的最后一名上：一起留下；再往后的不留
const tail = new Map(descending)
tail.set(many[30], tail.get(many[29])!)
const tailRanks = buildSalesRanks(many, tail, noteOf)
assert.equal(tailRanks.size, 31, '和第 30 名并列的也标')
assert.equal(tailRanks.get(many[30])?.rank, 30)
assert.equal(tailRanks.get(many[31]), undefined, '第 32 名不标')
// 没有可排的
assert.equal(buildSalesRanks(['A', 'B'], new Map(), noteOf).size, 0, '销量还没取到：一个都不标')
assert.equal(buildSalesRanks([], salesOf({ A: 1 }), noteOf).size, 0)
assert.equal(EMPTY_SALES_RANKS.size, 0)

console.log('tagDisplay.test: ok')
