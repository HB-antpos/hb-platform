import type { PlanogramProductInsightsDto, PlanogramSupplyStatus } from '../../../../types/planogram'

/**
 * 价签显示：价格 / 销量切换，以及下架、断货的底色。
 * 纯逻辑（不依赖 React、界面库、文案和接口），画布、全屏看图、图例、右栏共用这一份。
 */

/** 价签上显示什么：零售价（默认）或所选区间的销量。 */
export type TagMode = 'price' | 'sales'

/** 价签底色：下架红、断货黄；正常的商品没有底色（白底）。 */
export type TagTone = 'delisted' | 'outOfStock'

/** 销量区间：营业日 YYYY-MM-DD，含两端。 */
export interface SalesRange {
  from: string
  to: string
}

/** 销量区间最长多少天（3 年），与后端的上限一致。 */
export const MAX_SALES_RANGE_DAYS = 1096
/** 默认区间：最近 12 个月，到昨天为止（见 recentMonthsRange）。 */
export const DEFAULT_SALES_MONTHS = 12
/** 区间快捷项：最近几个月，同样到昨天为止。 */
export const SALES_RANGE_PRESET_MONTHS = [1, 3, 6, 12, 24] as const

/** 销量还在取 / 没取到时价签上显示的占位。 */
export const SALES_LOADING_TEXT = '…'
export const SALES_UNKNOWN_TEXT = '—'

/**
 * 底色与配套的字色，图例用同一组颜色。
 * 红底白字对比度约 5.6，黄底黑字约 11.9，都高于正文要求的 4.5。
 */
export const TAG_TONE_COLORS: Readonly<Record<TagTone, { fill: string; stroke: string; text: string; subText: string }>> = {
  delisted: { fill: '#cf1322', stroke: '#a8071a', text: '#fff', subText: '#fff' },
  outOfStock: { fill: '#fadb14', stroke: '#d4b106', text: '#1f1f1f', subText: 'rgba(0,0,0,.65)' },
}

export function tagToneOf(status: PlanogramSupplyStatus | null | undefined): TagTone | null {
  return status === 'delisted' || status === 'outOfStock' ? status : null
}

// ---------------------------------------------------------------------------
// 日期：只按日历日算（不带时区），「今天」由调用方按悉尼时间给
// ---------------------------------------------------------------------------

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/
const DAY_MS = 86400000

function toUtcMs(date: string): number | null {
  const match = ISO_DATE.exec(date)
  if (!match) return null
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const ms = Date.UTC(year, month - 1, day)
  // 2 月 30 日这种不存在的日期会被 Date 悄悄进位，这里当成不合法
  return new Date(ms).getUTCDate() === day ? ms : null
}

function toIso(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

/** 往前（负数）/ 往后挪几天；日期不合法时原样返回。 */
export function shiftIsoDays(date: string, days: number): string {
  const ms = toUtcMs(date)
  return ms === null ? date : toIso(ms + days * DAY_MS)
}

/** 往前（负数）/ 往后挪几个月；那个月没有这一天（比如 31 日）就取月底。日期不合法时原样返回。 */
export function shiftIsoMonths(date: string, months: number): string {
  const ms = toUtcMs(date)
  if (ms === null) return date
  const source = new Date(ms)
  const first = new Date(Date.UTC(source.getUTCFullYear(), source.getUTCMonth() + months, 1))
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate()
  return toIso(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(source.getUTCDate(), lastDay)))
}

/**
 * 到昨天为止的最近 N 个月（不含今天）：今天 2026-12-26、12 个月 → 2025-12-26 ～ 2026-12-25。
 * 今天的销量还没统计完，算进去不准；默认区间和快捷项都截止到前一天，要看今天可以在日历里手动选。
 * 起始日从截止日往回推（不是从今天）：今天 3 月 31 日、1 个月 → 3 月 1 日 ～ 3 月 30 日。
 */
export function recentMonthsRange(today: string, months: number): SalesRange {
  const to = shiftIsoDays(today, -1)
  return { from: shiftIsoDays(shiftIsoMonths(to, -months), 1), to }
}

/** 区间有几天（含两端）；日期不合法或起止颠倒时为 0。 */
export function salesRangeDays(range: SalesRange): number {
  const from = toUtcMs(range.from)
  const to = toUtcMs(range.to)
  if (from === null || to === null || to < from) return 0
  return Math.round((to - from) / DAY_MS) + 1
}

// ---------------------------------------------------------------------------
// 价签上的字
// ---------------------------------------------------------------------------

/** 价签上的销量：件数原样写（负数是退货多于销售，也照实写）；六位数价签放不下，写成 125k。 */
export function formatSalesQuantity(quantity: number): string {
  const value = Math.round(quantity)
  return Math.abs(value) < 100000 ? String(value) : `${Math.round(value / 1000)}k`
}

/** 接口结果按商品编码整理好的样子。 */
export interface TagInsightLookup {
  status: ReadonlyMap<string, PlanogramSupplyStatus>
  /** 只放当前所选区间的销量：不是这个区间的数字不放进来。 */
  sales: ReadonlyMap<string, number>
}

export const EMPTY_TAG_LOOKUP: TagInsightLookup = { status: new Map(), sales: new Map() }

/**
 * 把接口结果整理成按商品编码查的表。
 * 供货状态和区间无关，手里有就用；销量只在回来的区间正好是当前所选区间时才算数
 * （换区间后新数据到之前，手里还是上一个区间的数字，不能顶着新区间显示）。
 */
export function indexInsights(data: PlanogramProductInsightsDto | null | undefined, range: SalesRange | null): TagInsightLookup {
  if (!data) return EMPTY_TAG_LOOKUP
  const status = new Map<string, PlanogramSupplyStatus>()
  const sales = new Map<string, number>()
  const sameRange = range !== null && data.salesFrom === range.from && data.salesTo === range.to
  for (const item of data.items) {
    status.set(item.productCode, item.supplyStatus)
    if (sameRange && item.salesQuantity !== null) sales.set(item.productCode, item.salesQuantity)
  }
  return { status, sales }
}

/**
 * 这次取到了就用这次的。这次没取到（接口失败）时：销量不拿旧数顶；
 * 供货状态和区间无关，沿用上一次取到的——换个区间销量没取到，红黄底色不该跟着消失。
 */
export function resolveInsightLookup(
  current: PlanogramProductInsightsDto | null | undefined,
  last: PlanogramProductInsightsDto | null | undefined,
  range: SalesRange | null,
): TagInsightLookup {
  if (current) return indexInsights(current, range)
  if (!last) return EMPTY_TAG_LOOKUP
  return { status: indexInsights(last, null).status, sales: EMPTY_TAG_LOOKUP.sales }
}

/** 一个商品的价签要改的地方。 */
export interface TagDisplay {
  /** 价签上的字；null = 照常显示零售价。 */
  text: string | null
  /** 价签底色；null = 白底。 */
  tone: TagTone | null
  /** 补进悬浮提示 / 读屏名称的话（状态、销量），底色不能是唯一的表达方式；没有可说的是空串。 */
  note: string
}

export interface BuildTagDisplaysArgs {
  /** 方案里用到的商品编码。 */
  codes: readonly string[]
  mode: TagMode
  lookup: TagInsightLookup
  /** 还在取数：销量没到的商品显示「…」；不在取了还没有，就是没取到，显示「—」。 */
  loading: boolean
  labels: {
    status: (tone: TagTone) => string
    sales: (quantity: number) => string
  }
}

/** 各商品的价签显示。价格模式下正常的商品不放进结果：画布按平时的画法画，不用多传东西。 */
export function buildTagDisplays({ codes, mode, lookup, loading, labels }: BuildTagDisplaysArgs): Map<string, TagDisplay> {
  const result = new Map<string, TagDisplay>()
  for (const code of codes) {
    const tone = tagToneOf(lookup.status.get(code))
    const quantity = lookup.sales.get(code)
    const text = mode === 'sales' ? (quantity !== undefined ? formatSalesQuantity(quantity) : loading ? SALES_LOADING_TEXT : SALES_UNKNOWN_TEXT) : null
    if (text === null && tone === null) continue
    const note = [tone ? labels.status(tone) : '', mode === 'sales' && quantity !== undefined ? labels.sales(quantity) : ''].filter(Boolean).join(' | ')
    result.set(code, { text, tone, note })
  }
  return result
}

// ---------------------------------------------------------------------------
// 销量排名徽章：商品的销量在本方案的商品里排在前百分之几，前 30% 分三档标出来
// ---------------------------------------------------------------------------

/** 排名分三档：销量排在本方案商品的前 10%、前 10%～20%、前 20%～30%；值就是这一档到前百分之几为止（是百分比，不是名次）。 */
export type SalesRankTier = 10 | 20 | 30

export const SALES_RANK_TIERS: readonly SalesRankTier[] = [10, 20, 30]

/**
 * 三档的底色和字色，画布上的徽章、图例、右栏的小标签用同一组。
 * 避开已经有含义的颜色（下架红、断货黄、选中蓝、冲突红、警告橙）：紫、青、橄榄绿，三种色相互相隔开 80 度以上。
 * 白字对比度约 6.9 / 5.1 / 5.0，都高于正文要求的 4.5。
 */
export const SALES_RANK_COLORS: Readonly<Record<SalesRankTier, { fill: string; text: string }>> = {
  10: { fill: '#722ed1', text: '#fff' },
  20: { fill: '#007a85', text: '#fff' },
  30: { fill: '#5b7a00', text: '#fff' },
}

/** 徽章上的字：带百分号，免得被当成「前 10 名」。 */
export function salesRankLabel(tier: SalesRankTier): string {
  return `TOP ${tier}%`
}

/**
 * 第几名落在哪一档：排在它前面的商品不到全部商品的 10% / 20% / 30%，就分别是前 10%、前 20%、前 30%；再往后不标。
 * 也就是前 10% 取到第 ⌈商品数 × 10%⌉ 名：49 个商品取 5 个，10 个取 1 个，3 个也取 1 个——销量第 1 名总在第一档。
 * 用整数比较，不写 total × 0.1：浮点里 30 × 0.1 是 3.0000000000000004，向上取整会多取一名。
 */
export function salesRankTierOf(rank: number, total: number): SalesRankTier | null {
  if (!(rank >= 1) || !(total >= rank)) return null
  return SALES_RANK_TIERS.find((tier) => (rank - 1) * 100 < total * tier) ?? null
}

/** 一个商品的销量排名。 */
export interface SalesRank {
  /** 第几名，从 1 起；销量相同的并列，后面的名次顺延（1、2、2、4）。 */
  rank: number
  /** 一起排的商品数（百分比的底数）：方案里用到的全部商品，没卖出过的也算在内。 */
  total: number
  tier: SalesRankTier
  /** 补进悬浮提示 / 读屏名称的话：颜色不能是唯一的表达方式。 */
  note: string
}

export const EMPTY_SALES_RANKS: ReadonlyMap<string, SalesRank> = new Map()

/**
 * 方案里的商品按销量排名，只留销量排在前 30% 的。
 * - 同一个商品挂了几个钩只算一个；
 * - 百分比的底数是方案里用到的全部商品，没卖出过的也算在内；
 * - 卖出过才排：区间内一件没卖（0）、退货多于销售（负数）、销量还没取到的都不排，也就没有徽章；
 * - 销量相同的并列同一个名次，所以某一档可能比算出来的多几个——并列的商品不该一个有徽章一个没有。
 */
export function buildSalesRanks(
  codes: readonly string[],
  sales: ReadonlyMap<string, number>,
  note: (rank: number, tier: SalesRankTier, total: number) => string,
): Map<string, SalesRank> {
  const unique = new Set(codes)
  const total = unique.size
  const sold: { code: string; quantity: number }[] = []
  for (const code of unique) {
    const quantity = sales.get(code)
    if (quantity !== undefined && quantity > 0) sold.push({ code, quantity })
  }
  // 销量相同的名次一样；再按编码排只是让每次算出来的先后顺序一致
  sold.sort((a, b) => b.quantity - a.quantity || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0))
  const result = new Map<string, SalesRank>()
  let rank = 0
  for (const [index, entry] of sold.entries()) {
    // 和上一个销量不同才换名次：名次 = 排在前面的商品数 + 1
    if (index === 0 || entry.quantity !== sold[index - 1].quantity) rank = index + 1
    const tier = salesRankTierOf(rank, total)
    // 名次只增不减，到这里以后的都在前 30% 以外
    if (tier === null) break
    result.set(entry.code, { rank, total, tier, note: note(rank, tier, total) })
  }
  return result
}
