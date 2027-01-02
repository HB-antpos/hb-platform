import { PictureOutlined } from '@ant-design/icons'
import { Empty, type TablePaginationConfig } from 'antd'
import type { ReactNode } from 'react'

import ProductListImage from '../../../components/ProductListImage'
import { EMPTY_CELL, formatQuantity } from './logic'
import type { Tr } from './text'
import type { PagedRequest } from './usePagedRequest'
import './tabParts.css'

/** 盘点、自用和损耗、预测校验三个页签共用的小块。 */

/** 带标题的面板：标题、一句说明，右边放筛选或按钮。 */
export function TabPanel({ title, note, extra, children }: {
  title: string
  note?: ReactNode
  extra?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="store-inventory-panel store-tab-panel" aria-label={title}>
      <header className="store-tab-head">
        <h2>{title}</h2>
        {note ? <small>{note}</small> : null}
        {extra ? <div className="store-tab-extra">{extra}</div> : null}
      </header>
      {children}
    </section>
  )
}

export interface ProductFacts {
  itemNumber?: string
  childItemNumber?: string
  barcode?: string
  productName?: string
  productImage?: string
}

/** 表格里的商品格：图、名称、货号；套装的某个子项带上子项货号。 */
export function ProductInfo({ product, tr, children }: {
  product: ProductFacts
  tr: Tr
  /** 货号后面接着写的小标 */
  children?: ReactNode
}) {
  const { itemNumber, childItemNumber, barcode, productName, productImage } = product
  return (
    <div className="store-inventory-product">
      <span className="store-inventory-thumb">
        {productImage
          ? <ProductListImage src={productImage} size={36} radius={6} previewMask="" />
          : <PictureOutlined aria-hidden="true" />}
      </span>
      <span className="store-inventory-product-main">
        <span className="store-inventory-name" title={productName}>{productName || itemNumber || barcode || EMPTY_CELL}</span>
        <span className="store-inventory-sub">
          {[
            itemNumber || barcode,
            childItemNumber ? tr('tickets.child', { itemNumber: childItemNumber }) : null,
          ].filter(Boolean).join(' · ')}
          {children}
        </span>
      </span>
    </div>
  )
}

/** 表格空着时的说明。 */
export function emptyText(description: string) {
  return { emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={description} /> }
}

/** 服务端分页的表格底下那一条。 */
export function paginationOf(list: PagedRequest<{ total: number }>, tr: Tr): TablePaginationConfig {
  return {
    size: 'small',
    current: list.page,
    pageSize: list.pageSize,
    total: list.data?.total ?? 0,
    showSizeChanger: true,
    pageSizeOptions: [20, 50, 100],
    showTotal: (total) => tr('pagination.total', { total: formatQuantity(total) }),
    onChange: list.onPageChange,
  }
}
