import { Drawer, Input } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useState } from 'react'

import { MeasuredTable } from '../../../components/MeasuredTable'
import { useKeyedRequest } from '../../../hooks/useKeyedRequest'
import { getReorderInnerMismatches } from '../../../services/storeReorderService'
import type { ReorderInner } from '../../../types/storeReorder'
import { formatQuantity } from '../StoreInventory/logic'
import { EmptyCell } from '../StoreInventory/StockMarks'
import { LinkButton, LoadErrorAlert } from './parts'
import type { Tr } from './text'

const PAGE_SIZE = 50
// 表格最少这么宽：后四列共 368，商品列至少留 192。比电脑上抽屉里的宽度（680 去掉两边留白和滚动条）小，电脑上不会出横向滚动条。
const TABLE_MIN_WIDTH = 560

/**
 * 最小订货量核对：历史上订的最小数量，和仓库商品档案里填的不一样的商品。
 * 档案里的数不动（订货前台照旧按它加减）；这里列出来给总部看，觉得不对就点开手工改。
 */
export default function InnerMismatchDrawer({ open, version, tr, errorText, onClose, onOpenInner }: {
  open: boolean
  /** 手工改过之后加 1，重新取 */
  version: number
  tr: Tr
  errorText: (error: unknown) => string | null
  onClose: () => void
  onOpenInner: (productCode: string) => void
}) {
  const [keyword, setKeyword] = useState('')
  const [page, setPage] = useState(1)
  const request = useKeyedRequest(
    JSON.stringify([keyword, page, version]),
    (signal) => getReorderInnerMismatches({ keyword: keyword || undefined, page, pageSize: PAGE_SIZE }, signal),
    open,
  )
  const loadError = request.error ? errorText(request.error) : null

  const columns: ColumnsType<ReorderInner> = [
    {
      title: tr('mismatch.columns.product'),
      key: 'product',
      render: (_, item) => (
        <>
          <span className="store-reorder-name">{item.productName || item.itemNumber}</span>
          <small>{item.itemNumber}</small>
        </>
      ),
    },
    {
      title: tr('mismatch.columns.history'),
      key: 'history',
      width: 92,
      align: 'right',
      render: (_, item) => (typeof item.historyQuantity === 'number' ? formatQuantity(item.historyQuantity) : <EmptyCell />),
    },
    {
      title: tr('mismatch.columns.archive'),
      key: 'archive',
      width: 92,
      align: 'right',
      render: (_, item) => (typeof item.archiveQuantity === 'number' ? formatQuantity(item.archiveQuantity) : <EmptyCell />),
    },
    {
      title: tr('mismatch.columns.effective'),
      key: 'effective',
      width: 120,
      align: 'right',
      // 手工定过的商品不在这张清单里（后端只列还没定的），所以这里只有一个数。
      render: (_, item) => formatQuantity(item.effectiveQuantity),
    },
    {
      title: '',
      key: 'actions',
      width: 64,
      render: (_, item) => <LinkButton onClick={() => onOpenInner(item.productCode)}>{tr('mismatch.open')}</LinkButton>,
    },
  ]

  return (
    <Drawer title={tr('mismatch.title')} width={680} open={open} onClose={onClose}>
      <div className="store-reorder-drawer-section">
        <div className="store-reorder-sub">{tr('mismatch.hint')}</div>
      </div>
      <div className="store-reorder-drawer-section">
        <Input.Search
          className="store-reorder-search"
          aria-label={tr('mismatch.search')}
          placeholder={tr('mismatch.search')}
          allowClear
          onSearch={(value) => {
            setKeyword(value.trim())
            setPage(1)
          }}
        />
      </div>
      {loadError ? <LoadErrorAlert message={loadError} tr={tr} onRetry={request.reload} /> : null}
      <MeasuredTable<ReorderInner>
        metricId="pos-admin.store-reorder.inner-mismatch-table"
        className="store-reorder-table"
        size="small"
        rowKey="productCode"
        loading={request.loading}
        columns={columns}
        dataSource={request.data?.items ?? []}
        // 商品列不写宽度、占剩下的地方；固定布局下长名字才会被省略号收住。
        tableLayout="fixed"
        // 抽屉在电脑上够宽、不会滚；手机上抽屉只有一屏宽，表格保住这个宽度自己横向滚，不然商品列被挤成一字一行。
        scroll={{ x: TABLE_MIN_WIDTH }}
        pagination={{
          size: 'small',
          current: page,
          pageSize: PAGE_SIZE,
          total: request.data?.total ?? 0,
          showSizeChanger: false,
          showTotal: (total) => tr('mismatch.total', { count: total, total: formatQuantity(total) }),
          onChange: setPage,
        }}
        locale={{ emptyText: tr('mismatch.empty') }}
      />
    </Drawer>
  )
}
