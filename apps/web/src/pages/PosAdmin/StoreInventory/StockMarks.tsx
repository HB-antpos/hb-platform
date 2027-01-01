import type { ReactNode } from 'react'

import type { StockFigures, StockItem } from '../../../types/storeInventory'
import { sourceLabel } from './labels'
import { APPROX, EMPTY_CELL, formatQuantity } from './logic'
import type { Tr } from './stockText'
import './stockMarks.css'

/** 库存数字和来源标。分店库存页、订货前台的商品卡、进货单销量分析共用，各处的写法和颜色一样。 */

export function classNames(...names: (string | false | null | undefined)[]) {
  return names.filter(Boolean).join(' ')
}

/** 没有值的格子：浅灰的「—」。 */
export function EmptyCell() {
  return <span className="store-inventory-empty">{EMPTY_CELL}</span>
}

export type MarkTone = 'counted' | 'accumulated' | 'predicted' | 'none' | 'danger' | 'warning'

/** 圆角小标：库存来源、卖超、没货。预测用虚线框，和实数一眼分得开。 */
export function Mark({ tone, title, children }: { tone: MarkTone; title?: string; children: ReactNode }) {
  return <span className={`store-inventory-mark is-${tone}`} title={title}>{children}</span>
}

/** 库存数字从哪来的：实盘 / 入库累计 / 预测 / 无库存数据。 */
export function StockSourceMark({ figures, today, tr }: {
  figures: Pick<StockFigures, 'source' | 'confidence' | 'lastCountedAt'>
  today: string
  tr: Tr
}) {
  const hint = () => {
    if (figures.source === 'accumulated') return tr('source.accumulatedHint')
    if (figures.source !== 'predicted') return undefined
    return figures.confidence === 'credible' ? tr('source.credibleHint') : tr('source.referenceHint')
  }
  return <Mark tone={figures.source} title={hint()}>{sourceLabel(figures, today, tr)}</Mark>
}

/** 当前库存：预测的前面带「≈」，没货和负数标红，没有库存数据显示「—」。 */
export function StockQuantity({ figures }: { figures: Pick<StockFigures, 'source' | 'quantity'> }) {
  const { source, quantity } = figures
  if (typeof quantity !== 'number') return <EmptyCell />
  return (
    <span className={classNames('store-inventory-quantity', quantity <= 0 && 'is-negative')}>
      {source === 'predicted' ? <span className="store-inventory-approx">{APPROX}</span> : null}
      {formatQuantity(quantity)}
    </span>
  )
}

/** 卖得比进得多：这个数不可信，要核对。 */
export function OversoldMark({ figures, tr }: { figures: Pick<StockFigures, 'isOversold'>; tr: Tr }) {
  return figures.isOversold
    ? <Mark tone="danger" title={tr('source.oversoldHint')}>{tr('source.oversold')}</Mark>
    : null
}

/** 套装的数是各子项加起来的：写明合几套（预测的带「≈」），点开看每个子项还有多少。不是套装就什么都不显示。 */
export function StockChildren({ item, tr }: { item: Pick<StockItem, 'source' | 'children' | 'setQuantity'>; tr: Tr }) {
  if (item.children.length === 0) return null
  const quantity = `${item.source === 'predicted' ? APPROX : ''}${formatQuantity(item.setQuantity)}`
  return (
    <details className="store-inventory-children">
      <summary>{tr('brief.sets', { count: item.setQuantity ?? 0, quantity })}</summary>
      <ul>
        {item.children.map((child) => (
          <li key={child.setCodeId}>
            <span>{child.itemNumber || child.barcode}</span>
            <StockQuantity figures={child} />
          </li>
        ))}
      </ul>
    </details>
  )
}
