import assert from 'node:assert/strict'
import i18next from 'i18next'
import { createRoot } from 'react-dom/client'
import { initReactI18next } from 'react-i18next'
import type { PlanogramProductInsightsDto, PlanogramProductInsightsRequest, PlanogramSupplyStatus } from '../../../../types/planogram'
import zh from '../planogramMessages.zh.json'
import { DEFAULT_SALES_MONTHS, recentMonthsRange, SALES_LOADING_TEXT, SALES_UNKNOWN_TEXT, shiftIsoDays } from './tagDisplay'
import { useTagInsights, type TagInsights } from './useTagInsights'

// 价签取数的钩子：用真实 React 调度跑，取数函数换成可控替身。验证——
// 1) 打开时取两份：供货状态（不带区间）和销量（销量排名默认开着）；只挪位置（商品没增减）不重新取，结果的引用也不变；
// 2) 切到销量不用再取（销量已经在手里）；换区间、商品有增减：停一下（防抖）再取；新数没到之前不显示上一个区间的数和名次；
// 3) 销量这次没取到：销量写「—」、不标排名并可以重试，下架 / 断货的底色不受影响；
// 4) 上一次还没回来就换了条件：上一次被取消，迟到的结果不算数；
// 5) 价签显示价格、销量排名也关着时不查销量；
// 6) 页签被保活隐藏时不取数，切回来再取；
// 7) 销量卡住（统计表在刷新）或没取到时，供货状态照样先出来；供货状态没取到时，销量排名照标。

await i18next.use(initReactI18next).init({ lng: 'zh', resources: { zh: { translation: zh } } })

// 防抖用的是 window.setTimeout：换成手动推进的假计时器，测试不用真等 300 毫秒
const timers = new Map<number, () => void>()
let timerSeq = 0
Reflect.set(globalThis, 'window', {
  HTMLIFrameElement: class {},
  setTimeout: (run: () => void) => {
    timerSeq += 1
    timers.set(timerSeq, run)
    return timerSeq
  },
  clearTimeout: (id: number) => {
    timers.delete(id)
  },
})
const settle = async () => {
  for (let turn = 0; turn < 20; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve))
}
/** 让防抖到点：把在等的计时器都跑掉。 */
const elapse = async () => {
  for (const [id, run] of [...timers]) {
    timers.delete(id)
    run()
  }
  await settle()
}

// ---------- 可控的取数替身 ----------
interface Call { input: PlanogramProductInsightsRequest; signal?: AbortSignal }
const calls: Call[] = []
/** 带区间的是取销量的请求，不带的是取供货状态的请求。 */
const isSales = (input: PlanogramProductInsightsRequest) => Boolean(input.salesFrom && input.salesTo)
const statusCalls = () => calls.filter((call) => !isSales(call.input))
const salesCalls = () => calls.filter((call) => isSales(call.input))
const lastOf = (list: Call[]) => list[list.length - 1]
const statusOf: Record<string, PlanogramSupplyStatus> = { A: 'normal', B: 'delisted', C: 'outOfStock' }
/** 下一次取销量 / 取供货状态失败。 */
let failNextSales = false
let failNextStatus = false
/** 不为空时，取销量要等它放行才回来（统计表在刷新时就是这样卡着）。 */
let salesGate: Promise<void> | null = null
/** 销量 = 区间开始那年的年份 + 商品在请求里的序号：不同区间、不同商品的数都不一样，串了看得出来。 */
async function load(input: PlanogramProductInsightsRequest, signal?: AbortSignal): Promise<PlanogramProductInsightsDto> {
  calls.push({ input, signal })
  const sales = isSales(input)
  const failing = sales ? failNextSales : failNextStatus
  if (sales) failNextSales = false
  else failNextStatus = false
  const waiting = sales ? salesGate : null
  if (waiting) await waiting
  if (failing) throw new Error('取数失败')
  const year = sales ? Number((input.salesFrom ?? '').slice(0, 4)) : null
  return {
    salesFrom: input.salesFrom ?? null,
    salesTo: input.salesTo ?? null,
    items: input.productCodes.map((productCode, index) => ({
      productCode,
      supplyStatus: statusOf[productCode] ?? 'normal',
      salesQuantity: year === null ? null : year + index,
    })),
  }
}

let props: { items: { productCode: string }[]; enabled: boolean } = {
  items: [{ productCode: 'B' }, { productCode: 'A' }, { productCode: 'B' }],
  enabled: true,
}
let current: TagInsights | null = null
function api(): TagInsights {
  assert.ok(current, 'hook 已渲染')
  return current
}
function Harness() {
  current = useTagInsights(props.items, props.enabled, load)
  return null
}
const noop = () => undefined
const events = { addEventListener: noop, removeEventListener: noop }
const mountPoint = () => createRoot({ ...events, nodeType: 1, tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', textContent: '', ownerDocument: events } as unknown as HTMLElement)
/** 各商品的名次，按名次先后。 */
const rankList = () => [...api().ranks].map(([code, rank]) => [code, rank.rank])

let root = mountPoint()
const render = async (next: Partial<typeof props> = {}) => {
  props = { ...props, ...next }
  root.render(<Harness />)
  await settle()
}

try {
  // ---------- 1) 打开：价格 + 最近 12 个月 + 显示销量排名 ----------
  await render()
  assert.equal(api().mode, 'price', '每次打开都是价格')
  assert.equal(api().showRanks, true, '每次打开都显示销量排名')
  assert.match(api().today, /^\d{4}-\d{2}-\d{2}$/)
  assert.deepEqual(api().range, recentMonthsRange(api().today, DEFAULT_SALES_MONTHS), '区间默认最近 12 个月')
  assert.equal(api().range.to, shiftIsoDays(api().today, -1), '默认区间到昨天为止，不含今天')
  const range = api().range
  const year = Number(range.from.slice(0, 4))
  assert.equal(calls.length, 2, '打开就取，不用等防抖：供货状态一份、销量一份')
  assert.deepEqual(statusCalls()[0].input, { productCodes: ['A', 'B'], salesFrom: null, salesTo: null }, '编码去重排序；取供货状态的请求不带区间')
  assert.deepEqual(salesCalls()[0].input, { productCodes: ['A', 'B'], salesFrom: range.from, salesTo: range.to }, '销量排名要用销量：按所选区间另取一份')
  assert.equal(api().loading, false)
  assert.equal(api().failed, false)
  assert.equal(api().salesFailed, false)
  assert.deepEqual([...api().displays], [['B', { text: null, tone: 'delisted', note: '下架' }]], '价签显示价格：只有下架 / 断货的商品要改')
  assert.equal(api().hasTone, true)
  // 2 个商品：卖得多的 B 是前 10%；A 前面已经有一半的商品，排不进前 30%，不标
  assert.deepEqual([...api().ranks], [
    ['B', { rank: 1, total: 2, tier: 10, note: '本方案 2 个商品里销量第 1 名（前 10%）' }],
  ], '按销量排名，标出销量排在前面的')
  assert.equal(api().lookup.sales.get('A'), year, '开着销量排名：手里有销量（右栏、大图卡片照着写）')

  // 只挪位置（条目是新对象，用到的商品没变）
  const beforeMove = api().displays
  const ranksBeforeMove = api().ranks
  await render({ items: [{ productCode: 'A' }, { productCode: 'B' }] })
  await elapse()
  assert.equal(calls.length, 2, '只挪位置不取数')
  assert.equal(api().displays, beforeMove, '结果还是同一个 Map：画布不用跟着重画')
  assert.equal(api().ranks, ranksBeforeMove, '排名也还是同一个 Map')

  // ---------- 2) 切到销量：销量已经在手里 ----------
  api().setMode('sales')
  await settle()
  await elapse()
  assert.equal(calls.length, 2, '销量排名已经把销量取回来了：切到销量不用再取')
  assert.equal(api().loading, false)
  assert.deepEqual(api().displays.get('A'), { text: String(year), tone: null, note: `销量 ${year} 件` })
  assert.deepEqual(api().displays.get('B'), { text: String(year + 1), tone: 'delisted', note: `下架 | 销量 ${year + 1} 件` })

  // ---------- 3) 换区间，这次销量没取到 ----------
  failNextSales = true
  api().setRange({ from: '2020-01-01', to: '2020-03-31' })
  await settle()
  assert.equal(calls.length, 2, '防抖没到点：先不取')
  assert.equal(api().loading, true, '没到点也算在取：手里的数已经对不上当前条件')
  assert.deepEqual(api().displays.get('A'), { text: SALES_LOADING_TEXT, tone: null, note: '' }, '换了区间、新数没到：不显示上一个区间的数')
  assert.deepEqual(api().displays.get('B'), { text: SALES_LOADING_TEXT, tone: 'delisted', note: '下架' }, '等销量的时候底色照旧')
  assert.equal(api().ranks.size, 0, '新区间的销量没到：不拿上一个区间的名次顶')
  await elapse()
  assert.equal(calls.length, 3, '换区间只重取销量：供货状态和区间无关')
  assert.deepEqual(lastOf(salesCalls()).input, { productCodes: ['A', 'B'], salesFrom: '2020-01-01', salesTo: '2020-03-31' })
  assert.equal(api().loading, false)
  assert.equal(api().failed, true, '没取到：工具栏给重试')
  assert.equal(api().salesFailed, true, '没取到的是销量')
  assert.deepEqual(api().displays.get('A'), { text: SALES_UNKNOWN_TEXT, tone: null, note: '' }, '没取到：写「—」，不拿上一个区间的数顶')
  assert.deepEqual(api().displays.get('B'), { text: SALES_UNKNOWN_TEXT, tone: 'delisted', note: '下架' }, '没取到：下架的红底还在')
  assert.equal(api().hasTone, true, '图例也还在')
  assert.equal(api().ranks.size, 0, '销量没取到：不标排名')

  // 重试：途中底色不闪，取到后显示新区间的数
  let release: () => void = noop
  salesGate = new Promise<void>((resolve) => { release = resolve })
  api().reload()
  await settle()
  assert.equal(calls.length, 5, '重试不用等防抖：供货状态和销量都重新取')
  assert.equal(statusCalls().length, 2)
  assert.deepEqual(lastOf(salesCalls()).input, { productCodes: ['A', 'B'], salesFrom: '2020-01-01', salesTo: '2020-03-31' })
  assert.equal(api().failed, false)
  assert.equal(api().loading, true)
  assert.deepEqual(api().displays.get('B'), { text: SALES_LOADING_TEXT, tone: 'delisted', note: '下架' }, '重试途中：红底不闪')
  salesGate = null
  release()
  await settle()
  assert.equal(api().loading, false)
  assert.deepEqual(api().displays.get('A'), { text: '2020', tone: null, note: '销量 2020 件' })
  assert.deepEqual(api().displays.get('B'), { text: '2021', tone: 'delisted', note: '下架 | 销量 2021 件' })
  assert.deepEqual(rankList(), [['B', 1]], '取到了：排名跟着回来')

  // ---------- 4) 上一次还没回来就换了条件 ----------
  salesGate = new Promise<void>((resolve) => { release = resolve })
  api().setRange({ from: '2021-01-01', to: '2021-06-30' })
  await settle()
  await elapse()
  assert.equal(salesCalls().length, 4)
  const superseded = lastOf(salesCalls())
  salesGate = null
  api().setRange({ from: '2022-01-01', to: '2022-06-30' })
  await settle()
  await elapse()
  assert.equal(salesCalls().length, 5)
  assert.equal(statusCalls().length, 2, '换区间不重取供货状态')
  assert.equal(superseded.signal?.aborted, true, '换条件时取消上一次')
  assert.equal(api().displays.get('A')?.text, '2022')
  release()
  await settle()
  assert.equal(api().displays.get('A')?.text, '2022', '上一次迟到的结果不算数')
  assert.equal(api().failed, false)

  // ---------- 5) 商品有增减 ----------
  await render({ items: [{ productCode: 'A' }, { productCode: 'B' }, { productCode: 'C' }] })
  assert.equal(calls.length, 7, '防抖没到点：连着放商品时先不取')
  assert.equal(api().displays.get('C')?.text, SALES_LOADING_TEXT, '刚放上去的商品：在取')
  assert.equal(api().displays.get('B')?.text, '2023', '原有商品的数照常显示')
  assert.deepEqual(rankList(), [['B', 1]], '原有商品的名次先照旧')
  await elapse()
  assert.equal(calls.length, 9, '商品有增减：供货状态和销量都重新取')
  assert.deepEqual(lastOf(statusCalls()).input, { productCodes: ['A', 'B', 'C'], salesFrom: null, salesTo: null })
  assert.deepEqual(lastOf(salesCalls()).input, { productCodes: ['A', 'B', 'C'], salesFrom: '2022-01-01', salesTo: '2022-06-30' })
  assert.deepEqual(api().displays.get('C'), { text: '2024', tone: 'outOfStock', note: '断货 | 销量 2024 件' })
  assert.deepEqual(rankList(), [['C', 1]], '新放的商品卖得最多：排到第 1；原来的第 1 名成了 3 个里的第 2 名，排不进前 30%，徽章没了')

  // ---------- 6) 价签显示价格、销量排名也关着：不查销量 ----------
  api().setMode('price')
  await settle()
  await elapse()
  assert.equal(calls.length, 9, '切回价格：销量排名还开着，销量不用重取')
  assert.deepEqual([...api().displays], [
    ['B', { text: null, tone: 'delisted', note: '下架' }],
    ['C', { text: null, tone: 'outOfStock', note: '断货' }],
  ], '切回价格：正常商品不用改')
  assert.equal(api().ranks.size, 1, '切回价格：排名照标')
  api().setShowRanks(false)
  await settle()
  await elapse()
  assert.equal(calls.length, 9, '关掉销量排名：不取数')
  assert.equal(api().showRanks, false)
  assert.equal(api().ranks.size, 0, '关掉了：一个都不标')
  assert.equal(api().lookup.sales.size, 0, '价格 + 不排名：手里不留销量')
  assert.equal(api().loading, false)
  assert.equal(api().hasTone, true, '底色和销量排名无关')
  await render({ items: [{ productCode: 'A' }, { productCode: 'C' }] })
  await elapse()
  assert.equal(calls.length, 10)
  assert.deepEqual(lastOf(calls).input, { productCodes: ['A', 'C'], salesFrom: null, salesTo: null }, '价格 + 不排名：商品有增减只取供货状态，不查销量')
  // 再打开销量排名：按现在的商品和区间取销量
  api().setShowRanks(true)
  await settle()
  assert.equal(calls.length, 10, '防抖没到点：先不取')
  assert.equal(api().loading, true)
  await elapse()
  assert.equal(calls.length, 11)
  assert.deepEqual(lastOf(calls).input, { productCodes: ['A', 'C'], salesFrom: '2022-01-01', salesTo: '2022-06-30' })
  assert.equal(api().loading, false)
  assert.deepEqual(rankList(), [['C', 1]])

  // ---------- 7) 页签被保活隐藏 ----------
  await render({ enabled: false, items: [{ productCode: 'A' }, { productCode: 'B' }, { productCode: 'C' }] })
  await elapse()
  assert.equal(calls.length, 11, '隐藏时不取数')
  assert.equal(api().displays.get('C')?.tone, 'outOfStock', '隐藏时手里的状态不丢')
  await render({ enabled: true })
  assert.equal(calls.length, 13, '切回来再取：供货状态和销量')
  assert.deepEqual(lastOf(statusCalls()).input.productCodes, ['A', 'B', 'C'])
  assert.deepEqual(lastOf(salesCalls()).input.productCodes, ['A', 'B', 'C'])

  // 方案里一个商品都没有：不取数，也不算在取、不算失败
  await render({ items: [] })
  await elapse()
  assert.equal(calls.length, 13, '空方案不取数')
  assert.equal(api().loading, false)
  assert.equal(api().failed, false)
  assert.equal(api().displays.size, 0)
  assert.equal(api().ranks.size, 0)
  root.unmount()

  // ---------- 8) 销量卡住、最后没取到：供货状态照样先出来 ----------
  current = null
  failNextSales = true
  salesGate = new Promise<void>((resolve) => { release = resolve })
  props = { items: [{ productCode: 'B' }], enabled: true }
  root = mountPoint()
  await render()
  assert.equal(calls.length, 15)
  assert.equal(api().loading, true, '销量还在等')
  assert.equal(api().failed, false)
  assert.deepEqual([...api().displays], [['B', { text: null, tone: 'delisted', note: '下架' }]], '销量卡着的时候，下架的红底已经出来了')
  assert.equal(api().ranks.size, 0)
  salesGate = null
  release()
  await settle()
  assert.equal(api().loading, false)
  assert.equal(api().failed, true)
  assert.equal(api().salesFailed, true, '提示的是销量没取到')
  assert.deepEqual([...api().displays], [['B', { text: null, tone: 'delisted', note: '下架' }]], '销量没取到：红底还在')
  api().reload()
  await settle()
  assert.equal(api().failed, false)
  assert.deepEqual(rankList(), [['B', 1]], '重试取到了：补上排名')
  root.unmount()

  // ---------- 9) 第一次就没取到供货状态 ----------
  current = null
  failNextStatus = true
  props = { items: [{ productCode: 'B' }], enabled: true }
  root = mountPoint()
  await render()
  assert.equal(api().failed, true)
  assert.equal(api().salesFailed, false, '没取到的是供货状态，不是销量')
  assert.equal(api().displays.size, 0, '状态一次都没取到过：都照常画')
  assert.equal(api().hasTone, false)
  assert.deepEqual(rankList(), [['B', 1]], '销量取到了：排名照标')
  api().reload()
  await settle()
  assert.equal(api().failed, false)
  assert.deepEqual([...api().displays], [['B', { text: null, tone: 'delisted', note: '下架' }]], '重试取到了：补上底色')
  root.unmount()

  // ---------- 10) 分档按百分比：10 个商品，前 10% / 20% / 30% 各 1 个 ----------
  current = null
  props = { items: Array.from({ length: 10 }, (_, index) => ({ productCode: `P${index}` })), enabled: true }
  root = mountPoint()
  await render()
  // 替身给的销量 = 年份 + 序号：P9 卖得最多
  assert.deepEqual([...api().ranks].map(([code, rank]) => [code, rank.rank, rank.total, rank.tier]), [
    ['P9', 1, 10, 10],
    ['P8', 2, 10, 20],
    ['P7', 3, 10, 30],
  ], '不是标前 10 名：10 个商品只标 3 个')
  assert.equal(api().ranks.get('P8')?.note, '本方案 10 个商品里销量第 2 名（前 20%）')
} finally {
  root.unmount()
}

console.log('useTagInsights.test: ok')
