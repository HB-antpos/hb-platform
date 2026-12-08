import type {
  MonthlyStoreDailySales,
  MonthlyStoreDailySalesStore,
} from '../../../services/monthlyDailySalesService'

/**
 * 月度日销售下载的纯逻辑：月份边界、按「分」累加、缺数 / 无支付方式统计、文件名与工作表名、CSV。
 * 不依赖 React、i18n 与 DOM，便于直接用 Node 单测。
 *
 * 金额一律先转成整数「分」再累加，最后才换回元，避免浮点误差让合计与明细对不上。
 * 空值语义（绝不能当 0）：
 * - revenue 为 null  → 该日统计尚未发布（缺数），不计入任何合计；
 * - revenue 有值但刷卡 / 现金 / 券付款 / 退成券不全 → 该日没有可靠的支付方式拆分，营业额照常计入，
 *   这四列的合计不含这些日子；
 * - countedCash（实点现金）为 null → 该日没有收银端日结，不计入实点现金合计；它与支付方式拆分互不影响；
 * - 差额 = 实点现金 − 现金，只有两边都有数的日子才有；合计差额是逐日差额相加，不是两列合计相减
 *   （没有日结的日子现金照常计入，直接相减会得出一大笔假短款）；
 * - 休业日是 0，正常计入。
 */

export const MIN_MONTH = '2025-01'

export type DownloadFormat = 'xlsx' | 'csv'

/** 每天的数据状态：ok 完整；noSplit 有营业额但无可靠的支付方式拆分；missing 缺数。 */
export type DayStatus = 'ok' | 'noSplit' | 'missing'

// ---------------------------------------------------------------------------
// 月份
// ---------------------------------------------------------------------------

const monthPattern = /^(\d{4})-(0[1-9]|1[0-2])$/

export function parseMonth(month: string): { year: number; month: number } | null {
  const match = monthPattern.exec(month)
  return match ? { year: Number(match[1]), month: Number(match[2]) } : null
}

export function formatMonth(year: number, month: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`
}

/** 该月天数（按 UTC 日历计算，不受浏览器时区影响）；月份非法时返回 0。 */
export function daysInMonth(month: string): number {
  const parsed = parseMonth(month)
  return parsed ? new Date(Date.UTC(parsed.year, parsed.month, 0)).getUTCDate() : 0
}

/** 当月（todayKey 为悉尼时区的 yyyy-MM-dd）。 */
export function currentMonthOf(todayKey: string): string {
  return todayKey.slice(0, 7)
}

/** 把月份夹在 [MIN_MONTH, 当月] 之间；格式非法时回到当月。 */
export function clampMonth(month: string, todayKey: string): string {
  const latest = currentMonthOf(todayKey)
  if (!parseMonth(month)) return latest
  if (month < MIN_MONTH) return MIN_MONTH
  if (month > latest) return latest
  return month
}

/** 默认月份：悉尼时区的上一个整月；不早于最早可选月份。 */
export function defaultMonth(todayKey: string): string {
  const parsed = parseMonth(currentMonthOf(todayKey))
  if (!parsed) return MIN_MONTH
  const previous = parsed.month === 1 ? formatMonth(parsed.year - 1, 12) : formatMonth(parsed.year, parsed.month - 1)
  return previous < MIN_MONTH ? MIN_MONTH : previous
}

/** 步进后的月份；超出 [MIN_MONTH, 当月] 时返回 null。 */
export function shiftMonth(month: string, delta: number, todayKey: string): string | null {
  const parsed = parseMonth(month)
  if (!parsed) return null
  const index = parsed.year * 12 + (parsed.month - 1) + delta
  const next = formatMonth(Math.floor(index / 12), (index % 12) + 1)
  return next < MIN_MONTH || next > currentMonthOf(todayKey) ? null : next
}

/** 日期（yyyy-MM-dd）的星期，0 = 周日；按 UTC 计算，业务日期不带时区。 */
export function weekdayOf(date: string): number {
  const [year, month, day] = date.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay()
}

export function isWeekend(weekday: number): boolean {
  return weekday === 0 || weekday === 6
}

// ---------------------------------------------------------------------------
// 金额：整数「分」
// ---------------------------------------------------------------------------

/** 元 → 分（四舍五入到整数分）；null / 非有限数返回 null。 */
export function toCents(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 100) : null
}

const dollarFormatter = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 0 })
const amountFormatter = new Intl.NumberFormat('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export const EMPTY_CELL = '—'

/** 整数美元显示，如 $456,756；null 显示「—」。 */
export function formatDollars(cents: number | null): string {
  if (cents === null) return EMPTY_CELL
  // 先取绝对值再四舍五入，正负对称（-1.5 → -$2），且不出现「-$0」。
  const dollars = Math.round(Math.abs(cents) / 100)
  return `${cents < 0 && dollars > 0 ? '-' : ''}$${dollarFormatter.format(dollars)}`
}

/** 两位小数、千分位，如 12,040.28；null 显示「—」。 */
export function formatAmount(cents: number | null): string {
  return cents === null ? EMPTY_CELL : amountFormatter.format(cents / 100)
}

/** 差额的类型：short 短款（实点少于系统现金）、over 长款、even 正好、none 没有差额可算。 */
export type DifferenceKind = 'short' | 'over' | 'even' | 'none'

export function differenceKind(cents: number | null): DifferenceKind {
  if (cents === null) return 'none'
  if (cents === 0) return 'even'
  return cents < 0 ? 'short' : 'over'
}

/** 按整数美元显示时的差额类型：不足 $0.50 会显示成 $0，算「正好」不上色，避免出现红色或绿色的 $0。 */
export function differenceKindInDollars(cents: number | null): DifferenceKind {
  return cents !== null && Math.abs(cents) < 50 ? 'even' : differenceKind(cents)
}

/** 差额显示：正数补「+」，与颜色一起表示长短款，不只靠颜色区分。 */
export function formatSignedAmount(cents: number | null): string {
  return `${cents !== null && cents > 0 ? '+' : ''}${formatAmount(cents)}`
}

/** 整数美元的差额，如 +$12 / -$862；不足 $0.50 的四舍五入成 $0，不带符号。 */
export function formatSignedDollars(cents: number | null): string {
  return `${cents !== null && cents >= 50 ? '+' : ''}${formatDollars(cents)}`
}

/** 占比文字，如 70.1%；分母为 0 或不可用时显示「—」。 */
export function formatPercent(part: number, whole: number): string {
  return whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : EMPTY_CELL
}

// ---------------------------------------------------------------------------
// 每日行与合计
// ---------------------------------------------------------------------------

/** 一天的数据（金额为整数分）；缺数日全部为 null，无拆分日只有 revenue 与 countedCash 可能有值。 */
export interface DayRow {
  date: string
  day: number
  weekday: number
  status: DayStatus
  revenue: number | null
  card: number | null
  cash: number | null
  /** 实点现金；没有收银端日结时为 null */
  countedCash: number | null
  /** 差额 = 实点现金 − 现金；任一边没有数时为 null */
  difference: number | null
  /** 券付款（正数） */
  voucherPaid: number | null
  /** 退成券（负数） */
  voucherRefunded: number | null
}

export interface Totals {
  /** 营业额合计：含有营业额的所有日子（ok + noSplit） */
  revenue: number
  card: number
  cash: number
  /** 实点现金合计：只含有收银端日结的日子 */
  countedCash: number
  /** 差额合计：逐日差额相加 */
  difference: number
  voucherPaid: number
  voucherRefunded: number
  /** 有可靠拆分的日子的营业额，作为刷卡 / 现金占比与支付构成的分母 */
  splitRevenue: number
  /** 计入营业额的天数，为 0 表示一天都没有，合计应显示「—」而不是 0 */
  revenueDays: number
  /** 计入刷卡 / 现金 / 券付款 / 退成券的天数 */
  splitDays: number
  /** 计入实点现金的天数 */
  countedCashDays: number
  /** 有差额可算（现金与实点现金都有数）的天数 */
  differenceDays: number
}

export const ZERO_TOTALS: Totals = Object.freeze({
  revenue: 0, card: 0, cash: 0, countedCash: 0, difference: 0, voucherPaid: 0, voucherRefunded: 0,
  splitRevenue: 0, revenueDays: 0, splitDays: 0, countedCashDays: 0, differenceDays: 0,
})

export function addTotals(left: Totals, right: Totals): Totals {
  return {
    revenue: left.revenue + right.revenue,
    card: left.card + right.card,
    cash: left.cash + right.cash,
    countedCash: left.countedCash + right.countedCash,
    difference: left.difference + right.difference,
    voucherPaid: left.voucherPaid + right.voucherPaid,
    voucherRefunded: left.voucherRefunded + right.voucherRefunded,
    splitRevenue: left.splitRevenue + right.splitRevenue,
    revenueDays: left.revenueDays + right.revenueDays,
    splitDays: left.splitDays + right.splitDays,
    countedCashDays: left.countedCashDays + right.countedCashDays,
    differenceDays: left.differenceDays + right.differenceDays,
  }
}

export interface DisplayTotals {
  revenue: number | null
  card: number | null
  cash: number | null
  countedCash: number | null
  difference: number | null
  /** 券付款（正数） */
  voucherPaid: number | null
  /** 退成券（负数） */
  voucherRefunded: number | null
}

/** 没有任何贡献日的合计项为 null（显示「—」/ 文件里留空），不写成 0。 */
export function displayTotals(totals: Totals): DisplayTotals {
  return {
    revenue: totals.revenueDays > 0 ? totals.revenue : null,
    card: totals.splitDays > 0 ? totals.card : null,
    cash: totals.splitDays > 0 ? totals.cash : null,
    countedCash: totals.countedCashDays > 0 ? totals.countedCash : null,
    difference: totals.differenceDays > 0 ? totals.difference : null,
    voucherPaid: totals.splitDays > 0 ? totals.voucherPaid : null,
    voucherRefunded: totals.splitDays > 0 ? totals.voucherRefunded : null,
  }
}

/** 已计入的最后一天是几号；没有已出数日子时为 0。 */
export function countedThroughDay(data: Pick<MonthlyStoreDailySales, 'countedThroughDate'>): number {
  return data.countedThroughDate ? Number(data.countedThroughDate.slice(8, 10)) : 0
}

/** 展开成 1 日 ~ throughDay 的逐日行：接口没返回的日子按缺数处理，不会凭空补 0。 */
export function buildDayRows(store: MonthlyStoreDailySalesStore, month: string, throughDay: number): DayRow[] {
  const byDate = new Map(store.days.map(day => [day.date, day]))
  const rows: DayRow[] = []
  for (let day = 1; day <= throughDay; day += 1) {
    const date = `${month}-${String(day).padStart(2, '0')}`
    const source = byDate.get(date)
    const revenue = toCents(source?.revenue)
    const card = toCents(source?.card)
    const cash = toCents(source?.cash)
    const countedCash = toCents(source?.countedCash)
    const voucherPaid = toCents(source?.voucherPaid)
    const voucherRefunded = toCents(source?.voucherRefunded)
    const weekday = weekdayOf(date)
    if (revenue === null) {
      rows.push({
        date, day, weekday, status: 'missing', revenue: null, card: null, cash: null,
        countedCash: null, difference: null, voucherPaid: null, voucherRefunded: null,
      })
    } else if (card === null || cash === null || voucherPaid === null || voucherRefunded === null) {
      // 拆分不全就整体视为不可靠：各支付方式都不显示、不计入合计，避免出现只有一半的支付构成。
      rows.push({
        date, day, weekday, status: 'noSplit', revenue, card: null, cash: null,
        countedCash, difference: null, voucherPaid: null, voucherRefunded: null,
      })
    } else {
      const difference = countedCash === null ? null : countedCash - cash
      rows.push({ date, day, weekday, status: 'ok', revenue, card, cash, countedCash, difference, voucherPaid, voucherRefunded })
    }
  }
  return rows
}

export function totalsOfRows(rows: readonly DayRow[]): Totals {
  let totals: Totals = ZERO_TOTALS
  for (const row of rows) {
    if (row.revenue === null) continue
    totals = {
      ...totals,
      revenue: totals.revenue + row.revenue,
      revenueDays: totals.revenueDays + 1,
    }
    if (row.countedCash !== null) {
      totals = { ...totals, countedCash: totals.countedCash + row.countedCash, countedCashDays: totals.countedCashDays + 1 }
    }
    if (row.difference !== null) {
      totals = { ...totals, difference: totals.difference + row.difference, differenceDays: totals.differenceDays + 1 }
    }
    if (row.status === 'ok' && row.card !== null && row.cash !== null && row.voucherPaid !== null && row.voucherRefunded !== null) {
      totals = {
        ...totals,
        card: totals.card + row.card,
        cash: totals.cash + row.cash,
        voucherPaid: totals.voucherPaid + row.voucherPaid,
        voucherRefunded: totals.voucherRefunded + row.voucherRefunded,
        splitRevenue: totals.splitRevenue + row.revenue,
        splitDays: totals.splitDays + 1,
      }
    }
  }
  return totals
}

export interface StoreSummary {
  branchCode: string
  branchName: string
  rows: DayRow[]
  totals: Totals
  /** 缺数的日期（yyyy-MM-dd） */
  missingDates: string[]
  /** 有营业额但没有支付方式拆分的日期 */
  noSplitDates: string[]
  /** 有营业但没有收银端日结（没有实点现金）的日期；休业日不算 */
  noCountDates: string[]
}

/** 只有一部分日子有实点现金：这时实点现金合计不能直接和现金合计比，要提示缺了哪些天。 */
export function hasPartialCountedCash(store: Pick<StoreSummary, 'totals' | 'noCountDates'>): boolean {
  return store.totals.countedCashDays > 0 && store.noCountDates.length > 0
}

export function summarizeStore(store: MonthlyStoreDailySalesStore, month: string, throughDay: number): StoreSummary {
  const rows = buildDayRows(store, month, throughDay)
  return {
    branchCode: store.branchCode,
    branchName: store.branchName || store.branchCode,
    rows,
    totals: totalsOfRows(rows),
    missingDates: rows.filter(row => row.status === 'missing').map(row => row.date),
    noSplitDates: rows.filter(row => row.status === 'noSplit').map(row => row.date),
    noCountDates: rows.filter(row => row.revenue !== null && row.revenue !== 0 && row.countedCash === null).map(row => row.date),
  }
}

/** 编码按数字感知排序（2 在 10 之前），其余按字符串，保证文件顺序稳定。 */
export function compareBranchCode(left: string, right: string): number {
  return left.localeCompare(right, 'en', { numeric: true, sensitivity: 'base' }) || (left < right ? -1 : left > right ? 1 : 0)
}

/** 左栏顺序：按营业额降序，营业额相同按编码升序。 */
export function summarizeStores(data: MonthlyStoreDailySales): StoreSummary[] {
  const throughDay = countedThroughDay(data)
  return data.stores
    .map(store => summarizeStore(store, data.month, throughDay))
    .sort((left, right) => right.totals.revenue - left.totals.revenue || compareBranchCode(left.branchCode, right.branchCode))
}

export interface Coverage {
  month: string
  daysInMonth: number
  /** 服务端已计入的天数 */
  countedDays: number
  /** 已计入的最后一天（几号），没有则为 0 */
  throughDay: number
  throughDate: string | null
  /** 本月还没结束（还有未出数的日子） */
  isPartial: boolean
}

export function describeCoverage(data: MonthlyStoreDailySales): Coverage {
  const throughDay = countedThroughDay(data)
  return {
    month: data.month,
    daysInMonth: data.daysInMonth,
    countedDays: data.countedDays,
    throughDay,
    throughDate: data.countedThroughDate,
    isPartial: data.countedDays < data.daysInMonth || throughDay < data.daysInMonth,
  }
}

export interface SelectionSummary {
  storeCount: number
  totals: Totals
  /** 有缺数日的分店及总店日数 */
  missingStores: StoreSummary[]
  missingStoreDays: number
  /** 有无拆分日的分店及总店日数 */
  noSplitStores: StoreSummary[]
  noSplitStoreDays: number
  /** 有营业但没有实点现金的店日数 */
  noCountStoreDays: number
  /** CSV 长表行数：每店每个已计入的日子一行（缺数日也保留一行，金额留空） */
  csvRowCount: number
}

export function summarizeSelection(stores: readonly StoreSummary[]): SelectionSummary {
  let totals: Totals = ZERO_TOTALS
  let missingStoreDays = 0
  let noSplitStoreDays = 0
  let noCountStoreDays = 0
  let csvRowCount = 0
  const missingStores: StoreSummary[] = []
  const noSplitStores: StoreSummary[] = []
  for (const store of stores) {
    totals = addTotals(totals, store.totals)
    csvRowCount += store.rows.length
    noCountStoreDays += store.noCountDates.length
    if (store.missingDates.length > 0) {
      missingStores.push(store)
      missingStoreDays += store.missingDates.length
    }
    if (store.noSplitDates.length > 0) {
      noSplitStores.push(store)
      noSplitStoreDays += store.noSplitDates.length
    }
  }
  return { storeCount: stores.length, totals, missingStores, missingStoreDays, noSplitStores, noSplitStoreDays, noCountStoreDays, csvRowCount }
}

/** 支付构成条的三段宽度（0–100），代金券一段是券付款与退成券的净额，净额为负时宽度为 0；没有可靠拆分的日子时返回 null。 */
export function compositionOf(totals: Totals): { card: number; cash: number; voucher: number } | null {
  if (totals.splitRevenue <= 0 || totals.splitDays === 0) return null
  const card = Math.min(100, Math.max(0, (totals.card / totals.splitRevenue) * 100))
  const cash = Math.min(100 - card, Math.max(0, (totals.cash / totals.splitRevenue) * 100))
  return { card, cash, voucher: Math.max(0, 100 - card - cash) }
}

// ---------------------------------------------------------------------------
// 分店选择与搜索
// ---------------------------------------------------------------------------

/** 左栏搜索：分店名或编码包含关键词即可，不区分大小写。 */
export function matchesStoreSearch(store: Pick<StoreSummary, 'branchCode' | 'branchName'>, query: string): boolean {
  const keyword = query.trim().toLowerCase()
  if (!keyword) return true
  return `${store.branchName} ${store.branchCode}`.toLowerCase().includes(keyword)
}

/** 勾选状态按「被排除的编码」保存：默认全选，换月后新出现的分店也默认勾选。 */
export function toggleExcluded(excluded: ReadonlySet<string>, branchCode: string): Set<string> {
  const next = new Set(excluded)
  if (next.has(branchCode)) next.delete(branchCode)
  else next.add(branchCode)
  return next
}

/** 全选 / 清空只作用于当前可见（搜索过滤后）的分店。 */
export function setCodesSelected(excluded: ReadonlySet<string>, branchCodes: readonly string[], selected: boolean): Set<string> {
  const next = new Set(excluded)
  for (const code of branchCodes) {
    if (selected) next.delete(code)
    else next.add(code)
  }
  return next
}

/** 已勾选分店，沿用传入顺序。 */
export function pickSelected<T extends { branchCode: string }>(stores: readonly T[], excluded: ReadonlySet<string>): T[] {
  return stores.filter(store => !excluded.has(store.branchCode))
}

/** 当前预览的分店：优先用点选的，点选的已不在数据里时回到第一家。 */
export function resolveFocus<T extends { branchCode: string }>(stores: readonly T[], focusCode: string | null): T | undefined {
  return stores.find(store => store.branchCode === focusCode) ?? stores[0]
}

/** 导出中断后「重试」依据的选择指纹：月份、格式或勾选变了，旧的中断状态就作废。 */
export function selectionFingerprint(month: string, format: DownloadFormat, branchCodes: readonly string[]): string {
  return JSON.stringify([month, format, [...branchCodes].sort(compareBranchCode)])
}

/** 最多列出前几个日期，其余用省略号，避免备注与提示条过长。 */
export function listDates(dates: readonly string[], limit = 6): { shown: string[]; hidden: number } {
  return { shown: dates.slice(0, limit), hidden: Math.max(0, dates.length - limit) }
}

// ---------------------------------------------------------------------------
// 文件名与工作表名
// ---------------------------------------------------------------------------

export function buildFileName(prefix: string, month: string, format: DownloadFormat): string {
  return `${prefix}_${month}.${format}`
}

export const MAX_SHEET_NAME_LENGTH = 31

// Excel 工作表名不能含 [ ] : * ? / \，不能以单引号开头或结尾，不能为空，长度不超过 31（按 UTF-16 单元计）。
const invalidSheetChars = /[[\]:*?/\\\u0000-\u001f]/g

export function sanitizeSheetName(raw: string): string {
  return raw.replace(invalidSheetChars, '').replace(/\s+/g, ' ').trim().replace(/^'+|'+$/g, '').trim()
}

/** 按 Excel 的 31 个 UTF-16 单元截断，且不在代理对（emoji 等）中间切开。 */
export function truncateSheetName(name: string, maxLength = MAX_SHEET_NAME_LENGTH): string {
  let result = ''
  for (const char of name) {
    if (result.length + char.length > maxLength) break
    result += char
  }
  return result.trim().replace(/^'+|'+$/g, '').trim()
}

/**
 * 为每家分店生成唯一的工作表名（Excel 比较时不区分大小写）：
 * 先取清洗后的分店名；与已有名称或保留名（如「汇总」、Excel 保留的 History）重名时追加「-分店编码」，
 * 仍重名再追加序号。按编码顺序处理，结果稳定，中断重试时前后一致。
 */
export function buildSheetNames(
  stores: readonly { branchCode: string; branchName: string }[],
  reserved: readonly string[],
): Map<string, string> {
  const used = new Set([...reserved, 'History'].map(name => name.toLowerCase()))
  const result = new Map<string, string>()
  const ordered = [...stores].sort((left, right) => compareBranchCode(left.branchCode, right.branchCode))
  for (const store of ordered) {
    const code = sanitizeSheetName(store.branchCode)
    const base = truncateSheetName(sanitizeSheetName(store.branchName) || code || 'Sheet')
    let name = base
    if (used.has(name.toLowerCase())) {
      const suffix = `-${code || 'store'}`
      name = `${truncateSheetName(base, MAX_SHEET_NAME_LENGTH - suffix.length)}${suffix}`
    }
    for (let counter = 2; used.has(name.toLowerCase()); counter += 1) {
      const suffix = `-${code || 'store'}-${counter}`
      name = `${truncateSheetName(base, MAX_SHEET_NAME_LENGTH - suffix.length)}${suffix}`
    }
    used.add(name.toLowerCase())
    result.set(store.branchCode, name)
  }
  return result
}

// ---------------------------------------------------------------------------
// CSV 长表
// ---------------------------------------------------------------------------

export const CSV_BOM = '\uFEFF'

/** 整数分 → 不带千分位的两位小数文本（用于 CSV）；null 留空。 */
export function formatCsvAmount(cents: number | null): string {
  if (cents === null) return ''
  const abs = Math.abs(cents)
  return `${cents < 0 ? '-' : ''}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`
}

/** 字段含逗号、引号或换行时加引号并把引号翻倍。 */
export function escapeCsvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

/** 文本字段（分店名、编码）以 = + - @ 或制表符开头时前置单引号，防止用 Excel 打开 CSV 时被当成公式执行。 */
export function guardCsvText(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
}

/**
 * CSV 长表：一行一店一天；UTF-8 带 BOM，Excel 直接打开不乱码。
 * 先按分店编码、再按日期排序；缺数日、无拆分日与没有日结的实点现金与差额留空，不写 0。
 */
export function buildCsv(stores: readonly StoreSummary[], header: readonly string[]): string {
  const lines: string[] = [header.map(escapeCsvField).join(',')]
  for (const store of [...stores].sort((left, right) => compareBranchCode(left.branchCode, right.branchCode))) {
    const code = escapeCsvField(guardCsvText(store.branchCode))
    const name = escapeCsvField(guardCsvText(store.branchName))
    for (const row of [...store.rows].sort((left, right) => left.date.localeCompare(right.date))) {
      lines.push([
        row.date, code, name,
        formatCsvAmount(row.revenue), formatCsvAmount(row.card), formatCsvAmount(row.cash),
        formatCsvAmount(row.countedCash), formatCsvAmount(row.difference),
        formatCsvAmount(row.voucherPaid), formatCsvAmount(row.voucherRefunded),
      ].join(','))
    }
  }
  return `${CSV_BOM}${lines.join('\r\n')}\r\n`
}

// ---------------------------------------------------------------------------
// 文案参数（月份 / 日期的本地化占位符，由页面交给 i18n）
// ---------------------------------------------------------------------------

// 英文月份名写成常量：Intl 的缩写在不同 ICU 版本 / 地区间不一致（如 Sep 与 Sept）。
const LONG_MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const SHORT_MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export interface MonthTextParams {
  year: number
  month: number
  /** 英文月份全称，如 September；中文文案不使用 */
  monthName: string
}

/** 月份文案参数：中文用 year / month，英文用 monthName / year。 */
export function monthTextParams(month: string): MonthTextParams {
  const parsed = parseMonth(month) ?? { year: 0, month: 1 }
  return { ...parsed, monthName: LONG_MONTH_NAMES[parsed.month - 1] }
}

export interface DayTextParams {
  month: number
  day: number
  /** 英文月份缩写，如 Sep */
  monthName: string
}

/** 日期文案参数（yyyy-MM-dd）：中文用 month / day，英文用 day / monthName。 */
export function dayTextParams(date: string): DayTextParams {
  const [, month, day] = date.split('-').map(Number)
  return { month, day, monthName: SHORT_MONTH_NAMES[month - 1] ?? '' }
}
