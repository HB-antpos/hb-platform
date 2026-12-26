import assert from 'node:assert/strict'
import i18next from 'i18next'
import { createRoot } from 'react-dom/client'
import { initReactI18next } from 'react-i18next'
import type { PlanogramProductInsightsDto, PlanogramProductInsightsRequest, PlanogramSupplyStatus } from '../../../../types/planogram'
import zh from '../planogramMessages.zh.json'
import { DEFAULT_SALES_MONTHS, recentMonthsRange, SALES_LOADING_TEXT, SALES_UNKNOWN_TEXT } from './tagDisplay'
import { useTagInsights, type TagInsights } from './useTagInsights'

// 价签取数的钩子：用真实 React 调度跑，取数函数换成可控替身。验证——
// 1) 打开时只取供货状态（不查销量）；只挪位置（商品没增减）不重新取，结果的引用也不变；
// 2) 切到销量、换区间、商品有增减：停一下（防抖）再取；新数没到之前不显示上一个区间的数；
// 3) 这次没取到：销量写「—」并可以重试，下架 / 断货的底色沿用上一次取到的状态，不跟着消失；
// 4) 上一次还没回来就换了条件：上一次被取消，迟到的结果不算数；
// 5) 页签被保活隐藏时不取数，切回来再取。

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
const statusOf: Record<string, PlanogramSupplyStatus> = { A: 'normal', B: 'delisted', C: 'outOfStock' }
/** 下一次取数失败。 */
let failNext = false
/** 不为空时，取数要等它放行才回来。 */
let gate: Promise<void> | null = null
/** 销量 = 区间开始那年的年份 + 商品在请求里的序号：不同区间、不同商品的数都不一样，串了看得出来。 */
async function load(input: PlanogramProductInsightsRequest, signal?: AbortSignal): Promise<PlanogramProductInsightsDto> {
  calls.push({ input, signal })
  const failing = failNext
  failNext = false
  const waiting = gate
  if (waiting) await waiting
  if (failing) throw new Error('取数失败')
  const year = input.salesFrom && input.salesTo ? Number(input.salesFrom.slice(0, 4)) : null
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
const lastCall = () => calls[calls.length - 1]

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

let root = mountPoint()
const render = async (next: Partial<typeof props> = {}) => {
  props = { ...props, ...next }
  root.render(<Harness />)
  await settle()
}

try {
  // ---------- 1) 打开：价格 + 最近 12 个月，只取供货状态 ----------
  await render()
  assert.equal(api().mode, 'price', '每次打开都是价格')
  assert.match(api().today, /^\d{4}-\d{2}-\d{2}$/)
  assert.deepEqual(api().range, recentMonthsRange(api().today, DEFAULT_SALES_MONTHS), '区间默认最近 12 个月，到今天为止')
  assert.equal(calls.length, 1, '打开就取，不用等防抖')
  assert.deepEqual(calls[0].input, { productCodes: ['A', 'B'], salesFrom: null, salesTo: null }, '编码去重排序；价格模式不带区间（不查销量）')
  assert.equal(api().loading, false)
  assert.equal(api().failed, false)
  assert.deepEqual([...api().displays], [['B', { text: null, tone: 'delisted', note: '下架' }]], '价格模式：只有下架 / 断货的商品要改')
  assert.equal(api().hasTone, true)

  // 只挪位置（条目是新对象，用到的商品没变）
  const beforeMove = api().displays
  await render({ items: [{ productCode: 'A' }, { productCode: 'B' }] })
  await elapse()
  assert.equal(calls.length, 1, '只挪位置不取数')
  assert.equal(api().displays, beforeMove, '结果还是同一个 Map：画布不用跟着重画')

  // ---------- 2) 切到销量 ----------
  const range = api().range
  const year = Number(range.from.slice(0, 4))
  api().setMode('sales')
  await settle()
  assert.equal(calls.length, 1, '防抖没到点：先不取')
  assert.equal(api().loading, true, '没到点也算在取：手里的数已经对不上当前条件')
  assert.deepEqual(api().displays.get('A'), { text: SALES_LOADING_TEXT, tone: null, note: '' })
  assert.deepEqual(api().displays.get('B'), { text: SALES_LOADING_TEXT, tone: 'delisted', note: '下架' }, '等销量的时候底色照旧')
  await elapse()
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1].input, { productCodes: ['A', 'B'], salesFrom: range.from, salesTo: range.to }, '销量模式带上所选区间')
  assert.equal(api().loading, false)
  assert.deepEqual(api().displays.get('A'), { text: String(year), tone: null, note: `销量 ${year} 件` })
  assert.deepEqual(api().displays.get('B'), { text: String(year + 1), tone: 'delisted', note: `下架 | 销量 ${year + 1} 件` })

  // ---------- 3) 换区间，这次没取到 ----------
  failNext = true
  api().setRange({ from: '2020-01-01', to: '2020-03-31' })
  await settle()
  assert.equal(api().displays.get('A')?.text, SALES_LOADING_TEXT, '换了区间、新数没到：不显示上一个区间的数')
  await elapse()
  assert.equal(calls.length, 3)
  assert.equal(api().loading, false)
  assert.equal(api().failed, true, '没取到：工具栏给重试')
  assert.deepEqual(api().displays.get('A'), { text: SALES_UNKNOWN_TEXT, tone: null, note: '' }, '没取到：写「—」，不拿上一个区间的数顶')
  assert.deepEqual(api().displays.get('B'), { text: SALES_UNKNOWN_TEXT, tone: 'delisted', note: '下架' }, '没取到：下架的红底还在')
  assert.equal(api().hasTone, true, '图例也还在')

  // 重试：途中底色不闪，取到后显示新区间的数
  let release: () => void = noop
  gate = new Promise<void>((resolve) => { release = resolve })
  api().reload()
  await settle()
  assert.equal(calls.length, 4, '重试不用等防抖')
  assert.deepEqual(calls[3].input, { productCodes: ['A', 'B'], salesFrom: '2020-01-01', salesTo: '2020-03-31' })
  assert.equal(api().failed, false)
  assert.equal(api().loading, true)
  assert.deepEqual(api().displays.get('B'), { text: SALES_LOADING_TEXT, tone: 'delisted', note: '下架' }, '重试途中：红底不闪')
  gate = null
  release()
  await settle()
  assert.equal(api().loading, false)
  assert.deepEqual(api().displays.get('A'), { text: '2020', tone: null, note: '销量 2020 件' })
  assert.deepEqual(api().displays.get('B'), { text: '2021', tone: 'delisted', note: '下架 | 销量 2021 件' })

  // ---------- 4) 上一次还没回来就换了条件 ----------
  gate = new Promise<void>((resolve) => { release = resolve })
  api().setRange({ from: '2021-01-01', to: '2021-06-30' })
  await settle()
  await elapse()
  assert.equal(calls.length, 5)
  const superseded = lastCall()
  gate = null
  api().setRange({ from: '2022-01-01', to: '2022-06-30' })
  await settle()
  await elapse()
  assert.equal(calls.length, 6)
  assert.equal(superseded.signal?.aborted, true, '换条件时取消上一次')
  assert.equal(api().displays.get('A')?.text, '2022')
  release()
  await settle()
  assert.equal(api().displays.get('A')?.text, '2022', '上一次迟到的结果不算数')
  assert.equal(api().failed, false)

  // ---------- 5) 商品有增减 ----------
  await render({ items: [{ productCode: 'A' }, { productCode: 'B' }, { productCode: 'C' }] })
  assert.equal(calls.length, 6, '防抖没到点：连着放商品时先不取')
  assert.equal(api().displays.get('C')?.text, SALES_LOADING_TEXT, '刚放上去的商品：在取')
  assert.equal(api().displays.get('B')?.text, '2023', '原有商品的数照常显示')
  await elapse()
  assert.equal(calls.length, 7)
  assert.deepEqual(lastCall().input, { productCodes: ['A', 'B', 'C'], salesFrom: '2022-01-01', salesTo: '2022-06-30' })
  assert.deepEqual(api().displays.get('C'), { text: '2024', tone: 'outOfStock', note: '断货 | 销量 2024 件' })

  // ---------- 6) 页签被保活隐藏 ----------
  await render({ enabled: false, items: [{ productCode: 'A' }, { productCode: 'C' }] })
  await elapse()
  assert.equal(calls.length, 7, '隐藏时不取数')
  assert.equal(api().displays.get('C')?.tone, 'outOfStock', '隐藏时手里的状态不丢')
  await render({ enabled: true })
  assert.equal(calls.length, 8, '切回来再取')
  assert.deepEqual(lastCall().input.productCodes, ['A', 'C'])

  // 切回价格：只取状态，正常商品不用改
  api().setMode('price')
  await settle()
  await elapse()
  assert.equal(calls.length, 9)
  assert.deepEqual(lastCall().input, { productCodes: ['A', 'C'], salesFrom: null, salesTo: null })
  assert.deepEqual([...api().displays], [['C', { text: null, tone: 'outOfStock', note: '断货' }]])

  // 方案里一个商品都没有：不取数，也不算在取、不算失败
  await render({ items: [] })
  await elapse()
  assert.equal(calls.length, 9, '空方案不取数')
  assert.equal(api().loading, false)
  assert.equal(api().failed, false)
  assert.equal(api().displays.size, 0)
  root.unmount()

  // ---------- 7) 第一次就没取到 ----------
  current = null
  failNext = true
  props = { items: [{ productCode: 'B' }], enabled: true }
  root = mountPoint()
  await render()
  assert.equal(calls.length, 10)
  assert.equal(api().failed, true)
  assert.equal(api().displays.size, 0, '状态一次都没取到过：都照常画')
  assert.equal(api().hasTone, false)
  api().reload()
  await settle()
  assert.equal(api().failed, false)
  assert.deepEqual([...api().displays], [['B', { text: null, tone: 'delisted', note: '下架' }]], '重试取到了：补上底色')
} finally {
  root.unmount()
}

console.log('useTagInsights.test: ok')
