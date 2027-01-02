import { memo } from 'react'

import type { AllocationCell, AllocationChildCell, AllocationStockSource, AllocationStore } from '../../../types/storeAllocation'
import { APPROX, coverOf, EMPTY_CELL, formatQuantity } from '../../PosAdmin/StoreInventory/logic'
import {
  type AllocationDraftStore,
  useDraftProductTotal,
  useDraftQuantity,
  useDraftStoreTotal,
  useDraftSummary,
} from './draftStore'
import { parseQuantityInput, sanitizeQuantityText, storeDataGap } from './logic'

/**
 * 矩阵里的格子。一页有上千个，所以：
 * - 文案由页面翻译好整份传进来（labels），格子自己不接 i18n；
 * - 每个格子都 memo，填的数量各自订阅草稿仓库，敲数字时只有这一格和合计重渲染。
 */

export interface CellLabels {
  /** 来源的全称，鼠标停在数字上时显示 */
  source: Record<AllocationStockSource, string>
  noData: string
  notEnabled: string
  calculating: string
  /** 没有库存数据的格子，输入框里的提示 */
  manual: string
  setUnit: string
  out: string
  oversold: string
  days: (days: number) => string
  outOfStockChildren: (count: number) => string
  /** 输入框给读屏用的名字 */
  quantityOf: (storeName: string, productLabel: string) => string
}

function classNames(...names: (string | false | null | undefined)[]) {
  return names.filter(Boolean).join(' ')
}

/** 库存数字和来源：实盘、入库累计前面一个色点，预测前面「≈」；没货和负数标红。 */
function StockFigure({ source, quantity, unit, small = false, title }: {
  source: AllocationStockSource
  quantity: number
  unit?: string
  small?: boolean
  title: string
}) {
  return (
    <span className={classNames('store-allocation-stock', quantity <= 0 && 'is-negative', small && 'is-small')} title={title}>
      {source === 'predicted'
        ? <span className="store-allocation-approx" aria-hidden="true">{APPROX}</span>
        : <span className={`store-allocation-dot is-${source}`} aria-hidden="true" />}
      <span>{formatQuantity(quantity)}</span>
      {unit ? <span className="store-allocation-unit">{unit}</span> : null}
    </span>
  )
}

/** 还能卖几天：不到 7 天和没货标红；近 28 天没卖过的算不出，不显示。 */
function CoverFigure({ cell, labels }: { cell: Pick<AllocationCell, 'quantity' | 'daysOfCover'>; labels: CellLabels }) {
  const cover = coverOf(cell)
  if (cover.kind === 'unknown') return null
  if (cover.kind === 'out') return <span className="store-allocation-cover is-low">{labels.out}</span>
  return <span className={classNames('store-allocation-cover', cover.isLow && 'is-low')}>{labels.days(cover.days)}</span>
}

function gapLabel(store: AllocationStore, labels: CellLabels): string {
  const gap = storeDataGap(store)
  if (gap === 'disabled') return labels.notEnabled
  return gap === 'calculating' ? labels.calculating : labels.noData
}

export interface StoreCellProps {
  draft: AllocationDraftStore
  productCode: string
  /** 货号或名称，给输入框起名字用 */
  productLabel: string
  store: AllocationStore
  /** 这家店没有这个商品的库存数据时没有 */
  cell?: AllocationCell
  isSet: boolean
  /** 在本页的第几行、第几家店：上下键在同一家店里换行用 */
  rowIndex: number
  colIndex: number
  labels: CellLabels
}

/** 一个商品在一家店：上面库存和还能卖几天，下面这次配多少。 */
export const StoreCell = memo(function StoreCell({
  draft, productCode, productLabel, store, cell, isSet, rowIndex, colIndex, labels,
}: StoreCellProps) {
  const quantity = useDraftQuantity(draft, productCode, store.storeCode)
  const sourceTitle = cell
    ? [labels.source[cell.source], cell.isOversold ? labels.oversold : null].filter(Boolean).join(' · ')
    : gapLabel(store, labels)

  return (
    <div className="store-allocation-cell">
      <div className="store-allocation-figures">
        {cell ? (
          <>
            <StockFigure source={cell.source} quantity={cell.quantity} unit={isSet ? labels.setUnit : undefined} title={sourceTitle} />
            <CoverFigure cell={cell} labels={labels} />
          </>
        ) : (
          <span className="store-allocation-none" title={sourceTitle}>{EMPTY_CELL}</span>
        )}
      </div>
      <input
        className={classNames('store-allocation-input', quantity !== undefined && 'is-filled')}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        aria-label={labels.quantityOf(store.storeName, productLabel)}
        // 有库存数据的店提示 0；没有数据的（没启用、新店还没货、这个商品没进过）提示手填。
        placeholder={cell ? '0' : labels.manual}
        data-row={rowIndex}
        data-col={colIndex}
        value={quantity === undefined ? '' : String(quantity)}
        onChange={(event) => draft.set(productCode, store.storeCode, parseQuantityInput(sanitizeQuantityText(event.target.value)))}
        onFocus={(event) => event.target.select()}
      />
      {cell?.outOfStockChildCount ? (
        <span className="store-allocation-cell-note">{labels.outOfStockChildren(cell.outOfStockChildCount)}</span>
      ) : null}
    </div>
  )
})

/** 套装展开后，一个子项在一家店的库存（只看，不填数量：套装按整套配）。 */
export const ChildStoreCell = memo(function ChildStoreCell({ store, cell, labels }: {
  store: AllocationStore
  cell?: AllocationChildCell
  labels: CellLabels
}) {
  if (!cell) return <span className="store-allocation-none" title={gapLabel(store, labels)}>{EMPTY_CELL}</span>
  return (
    <div className="store-allocation-figures">
      <StockFigure source={cell.source} quantity={cell.quantity} small title={labels.source[cell.source]} />
      <CoverFigure cell={cell} labels={labels} />
    </div>
  )
})

/** 这个商品这次一共配多少（右边的合计列）。 */
export const ProductTotal = memo(function ProductTotal({ draft, productCode }: { draft: AllocationDraftStore; productCode: string }) {
  const total = useDraftProductTotal(draft, productCode)
  return <span className={classNames('store-allocation-total', total === 0 && 'is-zero')}>{total === 0 ? EMPTY_CELL : formatQuantity(total)}</span>
})

/** 这家店这次一共配多少（表格最下面一行）。 */
export const StoreTotal = memo(function StoreTotal({ draft, storeCode }: { draft: AllocationDraftStore; storeCode: string }) {
  const total = useDraftStoreTotal(draft, storeCode)
  return <span className="store-allocation-summary-total">{total === 0 ? EMPTY_CELL : formatQuantity(total)}</span>
})

/** 全部分店加起来这次配多少。 */
export const GrandTotal = memo(function GrandTotal({ draft }: { draft: AllocationDraftStore }) {
  const { totalQuantity } = useDraftSummary(draft)
  return <span className="store-allocation-total">{totalQuantity === 0 ? EMPTY_CELL : formatQuantity(totalQuantity)}</span>
})
