import { Empty, InputNumber, Tooltip } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useMemo, useRef } from 'react'

import { MeasuredTable } from '../../../components/MeasuredTable'
import type { ReorderItem } from '../../../types/storeReorder'
import { useElementWidth } from '../../DomesticPurchase/useElementWidth'
import { formatAverage, formatDay, formatQuantity } from '../StoreInventory/logic'
import { classNames, EmptyCell, StockQuantity, StockSourceMark } from '../StoreInventory/StockMarks'
import { useStoreInventoryText } from '../StoreInventory/stockText'
import { arrangeColumns, canPinColumns, cartQuantityOf, isTight, quantityOf, type QuantityEdits } from './logic'
import { LinkButton, ProductCell, StatusTag } from './parts'
import type { Tr } from './text'

const PAGE_SIZES = [50, 100, 200]
/** 各列宽度之和：容器比它窄就横向滚，比它宽就按比例摊开。 */
const TABLE_WIDTH = 1236
const PRODUCT_WIDTH = 260
const SUGGESTED_WIDTH = 108
const STATUS_WIDTH = 92
/** 够宽时固定在两头的列（商品；建议订货、状态）一共多宽 */
const PINNED_WIDTH = PRODUCT_WIDTH + SUGGESTED_WIDTH + STATUS_WIDTH
/** 不够宽、不固定的时候，挪到商品后面的列 */
const FRONT_COLUMNS = ['suggested', 'status']

/** 还能卖几天：撑不到「到货 + 安全」的标红；没货写没货；算不出的留空。 */
function CoverCell({ item, leadSafetyDays, tr }: { item: ReorderItem; leadSafetyDays: number; tr: Tr }) {
  if (typeof item.stockQuantity !== 'number') return <EmptyCell />
  if (item.stockQuantity <= 0) return <span className="store-reorder-low">{tr('items.out')}</span>
  if (typeof item.daysOfCover !== 'number') return <EmptyCell />
  const days = Math.floor(item.daysOfCover)
  return (
    <span className={isTight(item, leadSafetyDays) ? 'store-reorder-low' : undefined}>
      {tr('items.days', { count: days })}
    </span>
  )
}

/** 预计日均是怎么来的：近 28 天日均，和「去年同期往后 28 天日均 × 今年同比」各占一半；没有去年的数只用近 28 天。 */
function forecastHint(item: ReorderItem, tr: Tr): string {
  const recent = formatAverage(item.recentDailySales)
  return typeof item.lastYearDailySales === 'number' && typeof item.yearOverYearRatio === 'number'
    ? tr('items.forecastHint', {
      recent,
      lastYear: formatAverage(item.lastYearDailySales),
      ratio: String(Number(item.yearOverYearRatio.toFixed(2))),
    })
    : tr('items.forecastRecentOnly', { recent })
}

/**
 * 一家供应商的推荐表。全部行一次取回来，筛选和翻页都在这里做：改过的订货数量跨页也算得进合计。
 * 库存没数的不给建议量，只提示先盘点。
 */
export default function ItemsTable({
  items,
  edits,
  inCart,
  leadSafetyDays,
  today,
  loading,
  canManage,
  tr,
  onEdit,
  onOpenInner,
}: {
  items: readonly ReorderItem[]
  edits: QuantityEdits
  /** 仓库商品：订货购物车里现在各有多少；别的供应商不传 */
  inCart?: ReadonlyMap<string, number> | null
  /** 到货天数 + 安全天数：还能卖的天数比它少就标红 */
  leadSafetyDays: number
  today: string
  loading: boolean
  canManage: boolean
  tr: Tr
  onEdit: (productCode: string, quantity: number) => void
  onOpenInner: (productCode: string) => void
}) {
  const stockTr = useStoreInventoryText()
  const wrapRef = useRef<HTMLDivElement>(null)
  // 容器够宽，才把商品固定在左边、建议订货和状态固定在右边：中间那些「怎么算出来的」列横向滚的时候，是哪个商品、订几个一直看得见。
  // 不够宽就不固定，改成把建议订货和状态挪到商品后面（arrangeColumns）。还没量到宽度时先按够宽算（后台页面绝大多数时候是够的）。
  const pinned = canPinColumns(useElementWidth(wrapRef, TABLE_WIDTH), PINNED_WIDTH)
  const columns = useMemo<ColumnsType<ReorderItem>>(() => arrangeColumns<ColumnsType<ReorderItem>[number]>([
    {
      title: tr('items.columns.product'),
      key: 'product',
      width: PRODUCT_WIDTH,
      fixed: pinned ? 'left' : undefined,
      render: (_, item) => (
        <ProductCell
          image={item.productImage}
          name={item.productName}
          itemNumber={item.itemNumber}
          note={item.childCount > 0
            ? [
              tr('items.children', { count: item.childCount }),
              item.outOfStockChildCount > 0 ? tr('items.childrenOut', { count: item.outOfStockChildCount }) : null,
            ].filter(Boolean).join(' · ')
            : null}
        />
      ),
    },
    {
      title: tr('items.columns.stock'),
      key: 'stock',
      width: 68,
      align: 'right',
      render: (_, item) => <StockQuantity figures={{ source: item.stockSource, quantity: item.stockQuantity ?? undefined }} />,
    },
    {
      title: tr('items.columns.source'),
      key: 'source',
      width: 128,
      render: (_, item) => (
        <StockSourceMark
          figures={{
            source: item.stockSource,
            confidence: item.stockConfidence ?? undefined,
            lastCountedAt: item.lastCountedAt ?? undefined,
          }}
          today={today}
          tr={stockTr}
        />
      ),
    },
    {
      title: tr('items.columns.sales28'),
      key: 'sales28',
      width: 76,
      align: 'right',
      render: (_, item) => formatQuantity(item.sales28Days),
    },
    {
      title: tr('items.columns.lastYear'),
      key: 'lastYear',
      // 表头第二行是「往后 28 天」（英文 next 28 days），比别的数字列宽一点才放得下。
      width: 104,
      align: 'right',
      render: (_, item) => (typeof item.lastYearSales28Days === 'number' ? formatQuantity(item.lastYearSales28Days) : <EmptyCell />),
    },
    {
      title: tr('items.columns.forecast'),
      key: 'forecast',
      width: 76,
      align: 'right',
      render: (_, item) => <Tooltip title={forecastHint(item, tr)}><span>{formatAverage(item.forecastDailySales)}</span></Tooltip>,
    },
    {
      title: tr('items.columns.cover'),
      key: 'cover',
      width: 76,
      align: 'right',
      render: (_, item) => <CoverCell item={item} leadSafetyDays={leadSafetyDays} tr={tr} />,
    },
    {
      title: tr('items.columns.onOrder'),
      key: 'onOrder',
      width: 100,
      align: 'right',
      render: (_, item) => (
        <>
          {formatQuantity(item.onOrderQuantity)}
          {item.onOrderQuantity > 0 && item.onOrderDate
            ? <small>{tr('items.onOrderSince', { date: formatDay(item.onOrderDate, today) })}</small>
            : null}
        </>
      ),
    },
    {
      title: tr('items.columns.target'),
      key: 'target',
      width: 64,
      align: 'right',
      render: (_, item) => (
        <Tooltip title={tr('items.targetHint', { daily: formatAverage(item.forecastDailySales), days: item.coverDays })}>
          <span>{formatQuantity(item.targetQuantity)}</span>
        </Tooltip>
      ),
    },
    {
      title: tr('items.columns.inner'),
      key: 'inner',
      width: 84,
      align: 'right',
      // 能改参数的人点这个数看它是怎么来的、手工改。
      render: (_, item) => (canManage
        ? (
          <LinkButton
            title={tr('inner.open')}
            // 按钮上只有一个数，读屏的人听不出是哪个商品的什么：名字里带上货号和用途。
            aria-label={tr('inner.openFor', {
              name: item.itemNumber || item.productName || '',
              quantity: formatQuantity(item.minOrderQuantity),
            })}
            onClick={() => onOpenInner(item.productCode)}
          >
            {formatQuantity(item.minOrderQuantity)}
          </LinkButton>
        )
        : formatQuantity(item.minOrderQuantity)),
    },
    {
      title: tr('items.columns.suggested'),
      key: 'suggested',
      width: SUGGESTED_WIDTH,
      fixed: pinned ? 'right' : undefined,
      render: (_, item) => {
        if (item.status === 'no-stock') return <span className="store-reorder-sub">{tr('items.countFirst')}</span>
        const quantity = quantityOf(item, edits)
        const carted = cartQuantityOf(inCart, item.productCode)
        return (
          <>
            <InputNumber
              className={classNames('store-reorder-quantity', quantity > 0 && 'is-ordering')}
              aria-label={tr('items.quantityOf', { name: item.itemNumber || item.productName || '' })}
              size="small"
              min={0}
              max={99_999}
              precision={0}
              step={Math.max(1, item.minOrderQuantity)}
              value={quantity}
              // 清空就是不订。
              onChange={(value) => onEdit(item.productCode, typeof value === 'number' ? value : 0)}
            />
            {carted > 0 ? <small>{tr('items.inCart', { quantity: formatQuantity(carted) })}</small> : null}
          </>
        )
      },
    },
    {
      title: tr('items.columns.status'),
      key: 'status',
      width: STATUS_WIDTH,
      fixed: pinned ? 'right' : undefined,
      render: (_, item) => <StatusTag status={item.status} tr={tr} />,
    },
  ], pinned, FRONT_COLUMNS), [canManage, edits, inCart, leadSafetyDays, onEdit, onOpenInner, pinned, stockTr, today, tr])

  return (
    <div ref={wrapRef}>
      <MeasuredTable<ReorderItem>
        metricId="pos-admin.store-reorder.items-table"
        className="store-reorder-table"
        size="small"
        rowKey="productCode"
        loading={loading}
        columns={columns}
        dataSource={items as ReorderItem[]}
        // 列宽要算数：不写的话是 auto 布局，不换行的长商品名会把商品列撑开、把别的列挤成一字一行。
        tableLayout="fixed"
        scroll={{ x: TABLE_WIDTH }}
        pagination={{
          size: 'small',
          defaultPageSize: PAGE_SIZES[0],
          pageSizeOptions: PAGE_SIZES,
          showSizeChanger: true,
          hideOnSinglePage: true,
          showTotal: (total) => tr('items.total', { count: total, total: formatQuantity(total) }),
        }}
        locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={tr('items.empty')} /> }}
      />
    </div>
  )
}
