import { PlusOutlined } from '@ant-design/icons'
import { Button, Empty, Popconfirm, message } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useState } from 'react'
import { MeasuredTable } from '../../../components/MeasuredTable'
import { listPosBalloonItems, removePosBalloonItem } from '../../../services/posSettingsService'
import type { PosBalloonItem } from '../../../types/posSettings'
import AddBalloonItemsModal from './AddBalloonItemsModal'
import { EMPTY_CELL, formatDateTime } from './logic'
import { LoadErrorAlert, type Tr } from './parts'
import { useRequest } from './useRequest'

interface BalloonItemsTabProps {
  canManage: boolean
  active: boolean
  tr: Tr
  errorText: (error: unknown) => string | null
}

/**
 * 「充气商品」页签：订单里有清单里的商品时，收银机付款完成页才出现「充气预定」。
 * 全部门店共用一份；只有管理员能改，其他有管理权限的账号改时由后端返回 403 和提示。
 */
export default function BalloonItemsTab({ canManage, active, tr, errorText }: BalloonItemsTabProps) {
  const [addOpen, setAddOpen] = useState(false)
  const listRequest = useRequest('balloon-items', (signal) => listPosBalloonItems(signal), active)
  const items = listRequest.data ?? []
  const loadError = listRequest.error ? errorText(listRequest.error) : null

  const remove = async (item: PosBalloonItem) => {
    try {
      await removePosBalloonItem(item.productCode)
      message.success(tr('balloon.removed'))
    } catch (error) {
      message.error(errorText(error) ?? tr('errors.unknown'))
    }
    // 失败也重新取一次：可能是别人刚刚移除了同一个商品。
    listRequest.reload()
  }

  const columns: ColumnsType<PosBalloonItem> = [
    {
      title: tr('balloon.colItemNumber'),
      key: 'itemNumber',
      width: 150,
      render: (_, item) => <strong>{item.itemNumber ?? EMPTY_CELL}</strong>,
    },
    { title: tr('balloon.colName'), key: 'name', render: (_, item) => item.productName ?? EMPTY_CELL },
    {
      title: tr('balloon.colSupplier'),
      key: 'supplier',
      width: 200,
      render: (_, item) => item.supplierName ?? <span className="pos-settings-muted">{tr('balloon.noSupplier')}</span>,
    },
    { title: tr('balloon.colAddedBy'), key: 'addedBy', width: 130, render: (_, item) => item.addedByName || EMPTY_CELL },
    {
      title: tr('balloon.colAddedAt'),
      key: 'addedAt',
      width: 150,
      render: (_, item) => <span className="pos-settings-muted">{formatDateTime(item.addedAtUtc)}</span>,
    },
  ]
  if (canManage) {
    columns.push({
      title: '',
      key: 'actions',
      width: 90,
      render: (_, item) => (
        <Popconfirm
          title={tr('balloon.removeConfirm', { item: item.itemNumber ?? item.productName ?? EMPTY_CELL })}
          description={tr('balloon.removeHint')}
          okText={tr('balloon.remove')}
          cancelText={tr('actions.cancel')}
          okButtonProps={{ danger: true }}
          onConfirm={() => remove(item)}
        >
          <Button size="small" danger>{tr('balloon.remove')}</Button>
        </Popconfirm>
      ),
    })
  }

  return (
    <div className="pos-settings-stack">
      {loadError ? <LoadErrorAlert message={loadError} tr={tr} onRetry={listRequest.reload} /> : null}
      <section className="pos-settings-panel" aria-label={tr('balloon.tableLabel')}>
        <div className="pos-settings-panel-head">
          <h2 className="pos-settings-panel-title">{tr('balloon.title')}</h2>
          <span className="pos-settings-note">{tr('balloon.intro')}</span>
        </div>
        {canManage ? (
          <div className="pos-settings-actions pos-settings-balloon-actions">
            <span className="pos-settings-note">{tr('balloon.adminOnly')}</span>
            <Button type="primary" icon={<PlusOutlined />} onClick={() => setAddOpen(true)}>{tr('balloon.add')}</Button>
          </div>
        ) : null}
        <MeasuredTable<PosBalloonItem>
          metricId="system.pos-settings.balloon-items-table"
          rowKey={(item) => item.productCode}
          size="small"
          pagination={false}
          loading={listRequest.loading}
          columns={columns}
          dataSource={items}
          scroll={{ x: 960 }}
          locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={tr('balloon.empty')} /> }}
        />
        {items.length > 0 ? <p className="pos-settings-footer">{tr('balloon.count', { count: items.length })}</p> : null}
      </section>
      <AddBalloonItemsModal
        open={addOpen}
        tr={tr}
        errorText={errorText}
        onClose={() => setAddOpen(false)}
        onAdded={() => {
          setAddOpen(false)
          listRequest.reload()
        }}
      />
    </div>
  )
}
