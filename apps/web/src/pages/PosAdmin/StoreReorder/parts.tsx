import { PictureOutlined } from '@ant-design/icons'
import { Alert, Button, Tag } from 'antd'
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'

import ProductListImage from '../../../components/ProductListImage'
import type { ReorderStatus, ReorderSupplier } from '../../../types/storeReorder'
import { classNames } from '../StoreInventory/StockMarks'
import type { Tr } from './text'
import './storeReorder.css'

/** 商品格：图、名称、货号；note 是跟在货号后面的小字（几个子项、新品）。 */
export function ProductCell({ image, name, itemNumber, note }: {
  image?: string | null
  name?: string | null
  itemNumber?: string | null
  note?: ReactNode
}) {
  return (
    <div className="store-reorder-product">
      <span className="store-reorder-thumb">
        {image
          ? <ProductListImage src={image} size={36} radius={6} previewMask="" />
          : <PictureOutlined aria-hidden="true" />}
      </span>
      <span className="store-reorder-product-main">
        <span className="store-reorder-name" title={name ?? undefined}>{name || itemNumber}</span>
        <span className="store-reorder-sub">
          {itemNumber}
          {itemNumber && note ? ' · ' : null}
          {note}
        </span>
      </span>
    </div>
  )
}

export function statusLabel(status: ReorderStatus, tr: Tr): string {
  switch (status) {
    case 'due':
      return tr('status.due')
    case 'ordered':
      return tr('status.ordered')
    case 'wait':
      return tr('status.wait')
    case 'no-stock':
      return tr('status.noStock')
  }
}

const STATUS_COLORS: Record<ReorderStatus, string | undefined> = {
  due: 'orange',
  ordered: 'blue',
  wait: undefined,
  'no-stock': undefined,
}

export function StatusTag({ status, tr }: { status: ReorderStatus; tr: Tr }) {
  return <Tag className="store-reorder-tag" color={STATUS_COLORS[status]}>{statusLabel(status, tr)}</Tag>
}

/** 供应商显示的名字：仓库写「仓库（中国货）」，其余写名称，不带内部编码。 */
export function supplierTitle(supplier: Pick<ReorderSupplier, 'isWarehouse' | 'supplierName' | 'supplierCode'>, tr: Tr): string {
  return supplier.isWarehouse ? tr('suppliers.warehouse') : supplier.supplierName || supplier.supplierCode
}

/** 报错前面带上是哪个商品：「AB-100 · 这个商品暂停供货」。 */
export function labelled(label: string | null | undefined, text: string): string {
  return label ? `${label} · ${text}` : text
}

/** 表格里的文字按钮。外面包气泡确认、下拉时，点击和 ref 都由它们往这上面挂，所以其余属性原样传下去。 */
export const LinkButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { danger?: boolean }>(
  function LinkButton({ danger = false, className, ...rest }, ref) {
    return (
      <button ref={ref} type="button" {...rest} className={classNames('store-reorder-link', danger && 'is-danger', className)} />
    )
  },
)

export function LoadErrorAlert({ message, tr, onRetry }: { message: string; tr: Tr; onRetry: () => void }) {
  return (
    <Alert
      type="error"
      showIcon
      message={message}
      action={<Button size="small" onClick={onRetry}>{tr('actions.retry')}</Button>}
    />
  )
}
