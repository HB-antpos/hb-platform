import { Drawer, message, Popconfirm, Segmented } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useRef, useState } from 'react'

import { MeasuredTable } from '../../../components/MeasuredTable'
import { useKeyedRequest } from '../../../hooks/useKeyedRequest'
import { getReorderExclusions, revokeReorderExclusion } from '../../../services/storeReorderService'
import type { ReorderExclusion } from '../../../types/storeReorder'
import { formatDay } from '../StoreInventory/logic'
import { EmptyCell } from '../StoreInventory/StockMarks'
import { isStale } from './logic'
import { LinkButton, LoadErrorAlert } from './parts'
import type { Tr } from './text'

type Scope = 'store' | 'company'

// 表格最少这么宽：后四列共 460，商品列至少留 180。比电脑上抽屉里的宽度（720 去掉两边留白和滚动条）小，电脑上不会出横向滚动条。
const TABLE_MIN_WIDTH = 640

/**
 * 不再推荐的商品：这家店点过「不要」还没到期的，和总部排除的（所有分店都不推荐，只有总部能看能撤）。
 * 撤销之后要等下次重新计算，商品才会回到「别店好卖」里。
 */
export default function ExclusionsDrawer({ storeCode, storeName, open, version, canManage, today, tr, errorText, onClose }: {
  storeCode: string
  storeName: string
  open: boolean
  /** 页面上刚点过「不要」「排除」之后加 1：再打开要重新取 */
  version: number
  canManage: boolean
  today: string
  tr: Tr
  errorText: (error: unknown) => string | null
  onClose: () => void
}) {
  const [scope, setScope] = useState<Scope>('store')
  // 总部那份只有能改参数的人能看：不是的话固定看这家店的。
  const shownScope: Scope = canManage ? scope : 'store'
  const listKey = JSON.stringify([shownScope, storeCode])
  const request = useKeyedRequest(
    JSON.stringify([listKey, version]),
    async (signal) => ({ listKey, items: await getReorderExclusions(shownScope === 'store' ? storeCode : undefined, signal) }),
    open,
  )
  // 换了范围（这家店的 / 总部的）、新的还没取到时，不拿上一份当这一份。
  const items = request.data?.listKey === listKey ? request.data.items : []
  const [busy, setBusy] = useState(false)
  const loadError = request.error ? errorText(request.error) : null
  const listRef = useRef<HTMLDivElement>(null)

  const revoke = async (exclusion: ReorderExclusion) => {
    listRef.current?.focus()
    setBusy(true)
    try {
      await revokeReorderExclusion(exclusion.exclusionGuid)
      message.success(tr('exclusions.revoked'))
      request.reload()
    } catch (error) {
      const text = errorText(error)
      if (text) message.error(text)
      if (isStale(error)) request.reload()
    } finally {
      setBusy(false)
    }
  }

  const columns: ColumnsType<ReorderExclusion> = [
    {
      title: tr('exclusions.columns.product'),
      key: 'product',
      render: (_, item) => (
        <>
          <span className="store-reorder-name">{item.productName || item.itemNumber}</span>
          <small>{item.itemNumber}</small>
        </>
      ),
    },
    {
      title: tr('exclusions.columns.reason'),
      key: 'reason',
      width: 150,
      render: (_, item) => item.reason || <EmptyCell />,
    },
    {
      title: tr('exclusions.columns.until'),
      key: 'until',
      width: 96,
      render: (_, item) => (item.expiresDate ? formatDay(item.expiresDate, today) : tr('exclusions.forever')),
    },
    {
      title: tr('exclusions.columns.by'),
      key: 'by',
      width: 130,
      render: (_, item) => (
        <>
          {item.createdByName}
          <small>{formatDay(item.createdAt, today)}</small>
        </>
      ),
    },
    {
      title: '',
      key: 'actions',
      width: 84,
      render: (_, item) => (
        <Popconfirm
          title={tr('exclusions.revokeTitle')}
          description={tr('exclusions.revokeHint')}
          okText={tr('exclusions.revoke')}
          cancelText={tr('actions.cancel')}
          disabled={busy}
          onConfirm={() => revoke(item)}
        >
          <LinkButton disabled={busy}>{tr('exclusions.revoke')}</LinkButton>
        </Popconfirm>
      ),
    },
  ]

  return (
    <Drawer title={tr('exclusions.title')} width={720} open={open} onClose={onClose} destroyOnClose>
      {canManage ? (
        <div className="store-reorder-drawer-section">
          <Segmented<Scope>
            aria-label={tr('exclusions.title')}
            value={shownScope}
            options={[
              { value: 'store', label: tr('exclusions.storeScope', { store: storeName }) },
              { value: 'company', label: tr('exclusions.companyScope') },
            ]}
            onChange={setScope}
          />
        </div>
      ) : null}
      <div className="store-reorder-drawer-section">
        <div className="store-reorder-sub">
          {shownScope === 'store' ? tr('exclusions.storeHint') : tr('exclusions.companyHint')}
        </div>
      </div>
      {loadError ? <LoadErrorAlert message={loadError} tr={tr} onRetry={request.reload} /> : null}
      {/* 撤销之后那一行和按钮都没了，焦点会掉到页面上、按 Esc 关不掉抽屉：撤销时先把焦点放到这里。 */}
      <div ref={listRef} tabIndex={-1} className="store-reorder-focus-target">
        <MeasuredTable<ReorderExclusion>
          metricId="pos-admin.store-reorder.exclusions-table"
          className="store-reorder-table"
          size="small"
          rowKey="exclusionGuid"
          loading={request.loading}
          columns={columns}
          dataSource={items}
          // 商品列不写宽度、占剩下的地方；固定布局下长名字才会被省略号收住，不把抽屉撑出横向滚动条。
          tableLayout="fixed"
          // 抽屉在电脑上够宽、不会滚；手机上抽屉只有一屏宽，表格保住这个宽度自己横向滚，不然商品列被挤成一字一行。
          scroll={{ x: TABLE_MIN_WIDTH }}
          pagination={false}
          locale={{ emptyText: tr('exclusions.empty') }}
        />
      </div>
    </Drawer>
  )
}
