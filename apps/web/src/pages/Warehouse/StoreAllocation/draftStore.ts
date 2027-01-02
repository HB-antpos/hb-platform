import { useCallback, useSyncExternalStore } from 'react'

import type { AllocationLine } from '../../../types/storeAllocation'

/**
 * 配货矩阵里填的数量（还没提交的草稿）。
 *
 * 不放在页面的 state 里：一页是「约 30 家店 × 最多 100 个商品」的输入格，放在 state 里每敲一个数字整张表都要重渲染。
 * 这里每个格子只订阅自己那一格，合计只订阅自己那一家店、那一个商品，敲数字时表格本身不动。
 * 草稿跨翻页保留：翻到别的页、换了筛选，之前填的数量都还在，底部的合计算的是全部。
 */

export interface DraftSummary {
  /** 填了数量的格子数 = 要生成的订单行数 */
  lineCount: number
  /** 有数量的分店数 = 要生成的订单张数 */
  storeCount: number
  totalQuantity: number
}

type Listener = () => void

const SEPARATOR = '\u001f'
const ALL = 'all'
const EMPTY_SUMMARY: DraftSummary = { lineCount: 0, storeCount: 0, totalQuantity: 0 }

export function draftKey(productCode: string, storeCode: string): string {
  return `${productCode}${SEPARATOR}${storeCode}`
}

/** 按字符编码比大小：和浏览器的语言设置无关，同样的内容在哪台电脑上排出来都一样。 */
function compareCodes(left: string, right: string): number {
  if (left === right) return 0
  return left < right ? -1 : 1
}

function bump(totals: Map<string, number>, code: string, delta: number) {
  const next = (totals.get(code) ?? 0) + delta
  if (next === 0) totals.delete(code)
  else totals.set(code, next)
}

export class AllocationDraftStore {
  private readonly quantities = new Map<string, number>()
  private readonly storeTotals = new Map<string, number>()
  private readonly productTotals = new Map<string, number>()
  /** 每家店有几格填了数量：合计可以是 0 以外的数才算「有这家店」，用格子数判断最直接。 */
  private readonly storeLines = new Map<string, number>()
  private readonly listeners = new Map<string, Set<Listener>>()
  private summaryCache: DraftSummary = EMPTY_SUMMARY

  get(productCode: string, storeCode: string): number | undefined {
    return this.quantities.get(draftKey(productCode, storeCode))
  }

  /** 填一格。空、0、不是正整数的都算没填。 */
  set(productCode: string, storeCode: string, quantity: number | undefined): void {
    const key = draftKey(productCode, storeCode)
    const previous = this.quantities.get(key) ?? 0
    const next = typeof quantity === 'number' && Number.isInteger(quantity) && quantity > 0 ? quantity : 0
    if (next === previous) return

    if (next === 0) this.quantities.delete(key)
    else this.quantities.set(key, next)
    bump(this.storeTotals, storeCode, next - previous)
    bump(this.productTotals, productCode, next - previous)
    if (previous === 0) bump(this.storeLines, storeCode, 1)
    if (next === 0) bump(this.storeLines, storeCode, -1)
    this.refreshSummary()
    this.emit(`cell:${key}`, `store:${storeCode}`, `product:${productCode}`, ALL)
  }

  /**
   * 把一批建议量填进去：只填还空着的格子，已经填了的不动（那是总部自己定的数）。返回实际填了几格。
   */
  fill(lines: readonly AllocationLine[]): number {
    let filled = 0
    for (const line of lines) {
      if (this.quantities.has(draftKey(line.productCode, line.storeCode))) continue
      this.set(line.productCode, line.storeCode, line.quantity)
      // 不是正整数的建议量 set 不会收：只数真的填进去的。
      if (this.quantities.has(draftKey(line.productCode, line.storeCode))) filled += 1
    }
    return filled
  }

  /** lines 里还有几格是空着的：填入建议量时只有这些会被填。 */
  unfilled(lines: readonly AllocationLine[]): number {
    let count = 0
    for (const line of lines) {
      if (!this.quantities.has(draftKey(line.productCode, line.storeCode))) count += 1
    }
    return count
  }

  /** 清空全部数量。 */
  clear(): void {
    if (this.quantities.size === 0) return
    this.quantities.clear()
    this.storeTotals.clear()
    this.productTotals.clear()
    this.storeLines.clear()
    this.summaryCache = EMPTY_SUMMARY
    // 每个格子、每个合计都可能变了：全部通知一遍。
    for (const channel of [...this.listeners.keys()]) this.emit(channel)
  }

  storeTotal(storeCode: string): number {
    return this.storeTotals.get(storeCode) ?? 0
  }

  productTotal(productCode: string): number {
    return this.productTotals.get(productCode) ?? 0
  }

  /** 同一份内容拿到的是同一个对象（useSyncExternalStore 靠它判断变没变）。 */
  summary(): DraftSummary {
    return this.summaryCache
  }

  /** 要提交的行，按「分店、商品」排好：同样的内容每次顺序都一样，防重复提交的内容指纹才稳定。 */
  lines(): AllocationLine[] {
    return [...this.quantities.entries()]
      .map(([key, quantity]) => {
        const [productCode, storeCode] = key.split(SEPARATOR)
        return { productCode, storeCode, quantity }
      })
      .sort((left, right) => compareCodes(left.storeCode, right.storeCode) || compareCodes(left.productCode, right.productCode))
  }

  subscribe(channel: string, listener: Listener): () => void {
    const group = this.listeners.get(channel) ?? new Set<Listener>()
    this.listeners.set(channel, group)
    group.add(listener)
    return () => {
      group.delete(listener)
      // 只删自己这一组：退订之前这个频道可能已经被 clear 之后的新订阅换成了另一组。
      if (group.size === 0 && this.listeners.get(channel) === group) this.listeners.delete(channel)
    }
  }

  private refreshSummary() {
    let totalQuantity = 0
    for (const quantity of this.storeTotals.values()) totalQuantity += quantity
    this.summaryCache = { lineCount: this.quantities.size, storeCount: this.storeLines.size, totalQuantity }
  }

  private emit(...channels: string[]) {
    for (const channel of channels) {
      // 复制一份再通知：监听的组件可能在回调里退订。
      for (const listener of [...(this.listeners.get(channel) ?? [])]) listener()
    }
  }
}

/** 这一格填的数量；没填为 undefined。 */
export function useDraftQuantity(store: AllocationDraftStore, productCode: string, storeCode: string): number | undefined {
  const subscribe = useCallback(
    (listener: Listener) => store.subscribe(`cell:${draftKey(productCode, storeCode)}`, listener),
    [store, productCode, storeCode],
  )
  return useSyncExternalStore(subscribe, () => store.get(productCode, storeCode))
}

/** 这家店这次一共配多少。 */
export function useDraftStoreTotal(store: AllocationDraftStore, storeCode: string): number {
  const subscribe = useCallback((listener: Listener) => store.subscribe(`store:${storeCode}`, listener), [store, storeCode])
  return useSyncExternalStore(subscribe, () => store.storeTotal(storeCode))
}

/** 这个商品这次一共配多少。 */
export function useDraftProductTotal(store: AllocationDraftStore, productCode: string): number {
  const subscribe = useCallback((listener: Listener) => store.subscribe(`product:${productCode}`, listener), [store, productCode])
  return useSyncExternalStore(subscribe, () => store.productTotal(productCode))
}

/** 这个商品的建议量里还有几格没填（lines 都是这个商品的）：这一行任何一格变了都会重新数。 */
export function useDraftUnfilled(store: AllocationDraftStore, productCode: string, lines: readonly AllocationLine[]): number {
  const subscribe = useCallback((listener: Listener) => store.subscribe(`product:${productCode}`, listener), [store, productCode])
  return useSyncExternalStore(subscribe, () => store.unfilled(lines))
}

/** 底部的「已选几行 · 几家店 · 数量合计」。 */
export function useDraftSummary(store: AllocationDraftStore): DraftSummary {
  const subscribe = useCallback((listener: Listener) => store.subscribe(ALL, listener), [store])
  return useSyncExternalStore(subscribe, () => store.summary())
}
