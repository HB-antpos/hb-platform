import { memo } from 'react'

import type {
  AllocationCell,
  AllocationChildCell,
  AllocationLine,
  AllocationStockSource,
  AllocationStore,
  AllocationSuggestion,
} from '../../../types/storeAllocation'
import { APPROX, coverOf, EMPTY_CELL, formatQuantity } from '../../PosAdmin/StoreInventory/logic'
import {
  type AllocationDraftStore,
  useDraftProductTotal,
  useDraftQuantity,
  useDraftStoreTotal,
  useDraftSummary,
  useDraftUnfilled,
} from './draftStore'
import { parseQuantityInput, sanitizeQuantityText, storeDataGap } from './logic'
import { hasSuggestedQuantity } from './suggestions'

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
  /** 还没填的格子里，输入框提示的建议配货量 */
  suggested: (quantity: string) => string
  /** 建议量是怎么来的：预计日均、覆盖几天（这家店没有天数时不传） */
  suggestedHint: (dailySales: string, coverDays?: number) => string
  /** 这家店没有这个商品、别的店好卖：格子上面那一行写的字，和它的说明 */
  sellsElsewhere: string
  sellsElsewhereHint: (storeCount: number, averageSales: string) => string
  /** 已订未到：没有建议量时输入框里的提示，和它的说明 */
  onOrder: (quantity: string) => string
  onOrderHint: (quantity: string) => string
  /** 合计列里那个「把这一行的建议量填进去」 */
  fillRow: string
  fillRowHint: string
  /** 给读屏用的名字：每一行都有一个「填入建议」，要说得出是哪个商品的 */
  fillRowOf: (productLabel: string) => string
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
  /** 这一格的建议配货量、已订未到、是不是「别店好卖」；没什么可说的格子没有 */
  suggestion?: AllocationSuggestion
  /** 这家店算建议量用的覆盖天数，只用来解释建议量 */
  coverDays?: number
  isSet: boolean
  /** 在本页的第几行、第几家店：上下键在同一家店里换行用 */
  rowIndex: number
  colIndex: number
  labels: CellLabels
}

/** 建议量是怎么来的，鼠标停在输入框上时显示。 */
function suggestionHint(suggestion: AllocationSuggestion, coverDays: number | undefined, labels: CellLabels): string {
  return suggestion.sellsElsewhere
    ? labels.sellsElsewhereHint(suggestion.sellingStoreCount ?? 0, formatQuantity(suggestion.averageStoreSales28Days))
    : labels.suggestedHint(formatQuantity(suggestion.forecastDailySales), coverDays)
}

/** 一个商品在一家店：上面库存和还能卖几天，下面这次配多少。 */
export const StoreCell = memo(function StoreCell({
  draft, productCode, productLabel, store, cell, suggestion, coverDays, isSet, rowIndex, colIndex, labels,
}: StoreCellProps) {
  const quantity = useDraftQuantity(draft, productCode, store.storeCode)
  const sourceTitle = cell
    ? [labels.source[cell.source], cell.isOversold ? labels.oversold : null].filter(Boolean).join(' · ')
    : gapLabel(store, labels)
  // 建议量只是参考：写在输入框的提示里，不进草稿；总部点了「填入」或者自己输入才算数。
  const suggested = hasSuggestedQuantity(suggestion) ? suggestion : undefined
  // 这家店没有这个商品、别的店好卖。矩阵上已经有库存数据的格子不标（两次请求之间刚有了库存），以格子上显示的为准。
  const sellsElsewhere = !cell && suggestion?.sellsElsewhere === true ? suggestion : undefined
  const onOrder = typeof suggestion?.onOrderQuantity === 'number' && suggestion.onOrderQuantity > 0
    ? formatQuantity(suggestion.onOrderQuantity)
    : undefined
  // 建议量、已订未到只写在输入框里（提示文字和悬停说明），不在格子里另起一行：
  // 它们比矩阵晚到，另起一行的话到的那一下整张表的行高都会变，正要点的格子会跑掉。
  const hint = [
    suggested ? suggestionHint(suggested, coverDays, labels) : null,
    onOrder ? labels.onOrderHint(onOrder) : null,
  ].filter(Boolean).join('\n') || undefined
  // 有建议量的提示建议量；不用配、是因为有货在路上的提示「已订 N」；
  // 有库存数据、不用配的提示 0；没有数据的（没启用、新店还没货、这个商品没进过）提示手填。
  const placeholder = suggested
    ? labels.suggested(formatQuantity(suggested.quantity))
    : onOrder ? labels.onOrder(onOrder) : cell ? '0' : labels.manual

  return (
    <div className="store-allocation-cell">
      <div className="store-allocation-figures">
        {cell ? (
          <>
            <StockFigure source={cell.source} quantity={cell.quantity} unit={isSet ? labels.setUnit : undefined} title={sourceTitle} />
            <CoverFigure cell={cell} labels={labels} />
          </>
        ) : sellsElsewhere ? (
          <span className="store-allocation-sells-elsewhere" title={suggestionHint(sellsElsewhere, coverDays, labels)}>
            {labels.sellsElsewhere}
          </span>
        ) : (
          <span className="store-allocation-none" title={sourceTitle}>{EMPTY_CELL}</span>
        )}
      </div>
      <input
        className={classNames(
          'store-allocation-input',
          quantity !== undefined && 'is-filled',
          suggested ? 'has-suggestion' : onOrder && 'has-on-order',
        )}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        aria-label={labels.quantityOf(store.storeName, productLabel)}
        title={hint}
        placeholder={placeholder}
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

const NO_LINES: readonly AllocationLine[] = []

/**
 * 合计列里的「填入建议」：把这一行的建议量填进还空着的格子，已经填了的不动。
 * 没有建议量的行不显示；建议量都填过了（或者那几格已经手填了别的数）也收起来，不留一个点了没反应的按钮。
 */
export const RowFill = memo(function RowFill({ draft, productCode, productLabel, lines = NO_LINES, labels }: {
  draft: AllocationDraftStore
  productCode: string
  productLabel: string
  lines?: readonly AllocationLine[]
  labels: CellLabels
}) {
  const unfilled = useDraftUnfilled(draft, productCode, lines)
  if (unfilled === 0) return null
  return (
    <button
      type="button"
      className="store-allocation-link store-allocation-row-fill"
      aria-label={labels.fillRowOf(productLabel)}
      title={labels.fillRowHint}
      onClick={(event) => {
        // 填完这个按钮就收起来了。用键盘按的（detail 为 0）把焦点交给这一行第一个有建议量的输入框，
        // 不然焦点会掉回页面开头；用鼠标点的不挪，免得表格横着滚走。
        const row = event.detail === 0 ? event.currentTarget.closest('tr') : null
        draft.fill(lines)
        row?.querySelector<HTMLInputElement>('input.has-suggestion')?.focus()
      }}
    >
      {labels.fillRow}
    </button>
  )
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
