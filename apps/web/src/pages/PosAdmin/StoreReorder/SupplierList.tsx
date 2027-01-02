import type { ReorderSupplier } from '../../../types/storeReorder'
import { formatDay, formatQuantity } from '../StoreInventory/logic'
import { classNames } from '../StoreInventory/StockMarks'
import { formatAmount, type SupplierGroups } from './logic'
import { supplierTitle } from './parts'
import type { Tr } from './text'

/** 名称下面那行小字：该订几个、约多少钱；都可以等的写在等什么。 */
function summaryParts(supplier: ReorderSupplier, today: string, tr: Tr): string[] {
  const total = (value: number) => formatQuantity(value)
  if (supplier.dueCount > 0) {
    const parts = [tr('suppliers.dueLine', { count: supplier.dueCount, total: total(supplier.dueCount) })]
    if (supplier.isWarehouse) parts.push(tr('suppliers.toCart'))
    else if (typeof supplier.dueAmount === 'number') parts.push(tr('suppliers.about', { amount: formatAmount(supplier.dueAmount) }))
    return parts
  }
  if (supplier.openPlacedOrderCount > 0 && supplier.openPlacedOrderDate) {
    return [tr('suppliers.placedLine', { date: formatDay(supplier.openPlacedOrderDate, today) })]
  }
  const parts: string[] = []
  if (supplier.canWaitCount > 0) parts.push(tr('suppliers.waitLine', { count: supplier.canWaitCount, total: total(supplier.canWaitCount) }))
  if (supplier.orderedCount > 0) parts.push(tr('suppliers.orderedLine', { count: supplier.orderedCount, total: total(supplier.orderedCount) }))
  if (supplier.noStockDataCount > 0) parts.push(tr('suppliers.noStockLine', { count: supplier.noStockDataCount, total: total(supplier.noStockDataCount) }))
  return parts
}

/** 右边那个提示：最紧的还能卖几天（红字），或者「已下单」。 */
function SideNote({ supplier, tr }: { supplier: ReorderSupplier; tr: Tr }) {
  if (supplier.dueCount > 0) {
    if (typeof supplier.minDaysOfCover !== 'number') return null
    const days = Math.floor(supplier.minDaysOfCover)
    return (
      <span className="store-reorder-supplier-side store-reorder-low">
        {days <= 0 ? tr('suppliers.outOfStock') : tr('suppliers.tight', { count: days })}
      </span>
    )
  }
  return supplier.openPlacedOrderCount > 0
    ? <span className="store-reorder-supplier-side">{tr('suppliers.placed')}</span>
    : null
}

function SupplierRow({ supplier, selected, today, tr, onSelect }: {
  supplier: ReorderSupplier
  selected: boolean
  today: string
  tr: Tr
  onSelect: (supplierCode: string) => void
}) {
  const parts = summaryParts(supplier, today, tr)
  return (
    <button
      type="button"
      className={classNames('store-reorder-supplier', selected && 'is-selected')}
      aria-current={selected ? 'true' : undefined}
      onClick={() => onSelect(supplier.supplierCode)}
    >
      <span className="store-reorder-supplier-main">
        <span className="store-reorder-supplier-name">{supplierTitle(supplier, tr)}</span>
        <span className="store-reorder-sub">
          {parts.join(' · ')}
          {supplier.opportunityCount > 0 ? (
            <>
              {parts.length > 0 ? ' · ' : null}
              <b>{tr('suppliers.opportunities', { count: supplier.opportunityCount, total: formatQuantity(supplier.opportunityCount) })}</b>
            </>
          ) : null}
        </span>
      </span>
      <SideNote supplier={supplier} tr={tr} />
    </button>
  )
}

/**
 * 左边的供应商列表：有商品该订了的在上面（最紧的排第一），都可以等的在下面。
 * 接口只给有东西可看的供应商：有推荐行、有「别店好卖」，或者有一笔还在等货的已下单。
 */
export default function SupplierList({ groups, selectedCode, today, tr, onSelect }: {
  groups: SupplierGroups
  selectedCode: string | undefined
  today: string
  tr: Tr
  onSelect: (supplierCode: string) => void
}) {
  const sections = [
    { key: 'due', title: tr('suppliers.dueGroup', { count: groups.due.length }), suppliers: groups.due },
    { key: 'wait', title: tr('suppliers.waitGroup', { count: groups.wait.length }), suppliers: groups.wait },
  ].filter((section) => section.suppliers.length > 0)
  return (
    <nav className="store-reorder-panel store-reorder-suppliers" aria-label={tr('suppliers.label')}>
      {sections.map((section) => (
        <section key={section.key}>
          <h3 className="store-reorder-group">{section.title}</h3>
          {section.suppliers.map((supplier) => (
            <SupplierRow
              key={supplier.supplierCode}
              supplier={supplier}
              selected={supplier.supplierCode === selectedCode}
              today={today}
              tr={tr}
              onSelect={onSelect}
            />
          ))}
        </section>
      ))}
    </nav>
  )
}
