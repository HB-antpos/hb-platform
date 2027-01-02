import { Alert, Button, Drawer, Empty, Input, Modal } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import dayjs from 'dayjs'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'

import { MeasuredTable } from '../../../components/MeasuredTable'
import { useKeyedRequest } from '../../../hooks/useKeyedRequest'
import {
  ALLOCATION_MAX_LINES,
  ALLOCATION_MAX_REMARKS,
  getAllocationBatches,
} from '../../../services/storeAllocationService'
import type { AllocationBatch, AllocationLine, AllocationOrder, AllocationStore } from '../../../types/storeAllocation'
import { formatQuantity } from '../../PosAdmin/StoreInventory/logic'
import { summarizeByStore, type StoreLineSummary } from './logic'

/** 仓库配货页的三个浮层：生成前的确认、生成后的结果、配货记录。页面被保活藏起来时都要跟着收起（open 里带 active）。 */

const ORDER_DETAIL_PATH = '/warehouse/store-order/detail'
const BATCH_PAGE_SIZE = 20

function storeLabel(storeCode: string, storeName: string | undefined): string {
  return storeName ? `${storeCode} ${storeName}` : storeCode
}

/** 生成之前最后看一眼：每家店几行、一共多少，可以写一句备注。 */
export function ConfirmDialog({ open, lines, stores, submitting, onSubmit, onCancel }: {
  open: boolean
  /** 打开确认框那一刻要提交的行 */
  lines: readonly AllocationLine[]
  stores: readonly AllocationStore[]
  submitting: boolean
  onSubmit: (remarks: string) => void
  onCancel: () => void
}) {
  const { t } = useTranslation()
  const [remarks, setRemarks] = useState('')
  // 每次重新打开都是一次新的提交，备注不带上一次的。
  useEffect(() => {
    if (open) setRemarks('')
  }, [open])

  const names = useMemo(() => new Map(stores.map((store) => [store.storeCode, store.storeName])), [stores])
  const rows = useMemo(() => summarizeByStore(lines), [lines])
  const totalQuantity = rows.reduce((sum, row) => sum + row.quantity, 0)
  const tooMany = lines.length > ALLOCATION_MAX_LINES

  const columns: ColumnsType<StoreLineSummary> = [
    {
      title: t('warehouseUi.storeAllocation.confirm.store'),
      key: 'store',
      render: (_, row) => storeLabel(row.storeCode, names.get(row.storeCode)),
    },
    {
      title: t('warehouseUi.storeAllocation.confirm.lines'),
      key: 'lines',
      width: 90,
      align: 'right',
      render: (_, row) => formatQuantity(row.lineCount),
    },
    {
      title: t('warehouseUi.storeAllocation.confirm.quantity'),
      key: 'quantity',
      width: 110,
      align: 'right',
      render: (_, row) => formatQuantity(row.quantity),
    },
  ]

  return (
    <Modal
      open={open}
      title={t('warehouseUi.storeAllocation.confirm.title')}
      width={560}
      okText={t('warehouseUi.storeAllocation.confirm.ok')}
      cancelText={t('warehouseUi.storeAllocation.confirm.cancel')}
      okButtonProps={{ disabled: tooMany || lines.length === 0 }}
      confirmLoading={submitting}
      // 正在提交时不让关：关掉再点一次会以为没提交；关掉之后表格又能改数，生成成功时清草稿会把这期间新填的一起清掉。
      // 关掉它有四条路，都要关上：右上角、点遮罩、Esc（keyboard）、「取消」。
      // 一次配的店和商品多时，提交要等上一阵才回来，这期间很容易顺手按一下 Esc。
      closable={!submitting}
      maskClosable={!submitting}
      keyboard={!submitting}
      cancelButtonProps={{ disabled: submitting }}
      onOk={() => onSubmit(remarks)}
      onCancel={onCancel}
      destroyOnClose
    >
      <p className="store-allocation-dialog-note">
        {t('warehouseUi.storeAllocation.confirm.summary', {
          stores: formatQuantity(rows.length),
          lines: formatQuantity(lines.length),
          quantity: formatQuantity(totalQuantity),
        })}
      </p>
      {tooMany ? (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 10 }}
          message={t('warehouseUi.storeAllocation.confirm.tooMany', {
            max: formatQuantity(ALLOCATION_MAX_LINES),
            lines: formatQuantity(lines.length),
          })}
        />
      ) : null}
      <MeasuredTable<StoreLineSummary>
        metricId="warehouse.store-allocation.confirm-table"
        size="small"
        rowKey="storeCode"
        columns={columns}
        dataSource={rows}
        pagination={false}
        scroll={{ x: 420, y: 280 }}
      />
      <label className="store-allocation-dialog-field">
        <span className="store-allocation-dialog-label">{t('warehouseUi.storeAllocation.confirm.remarks')}</span>
        <Input.TextArea
          value={remarks}
          maxLength={ALLOCATION_MAX_REMARKS}
          showCount
          autoSize={{ minRows: 2, maxRows: 4 }}
          placeholder={t('warehouseUi.storeAllocation.confirm.remarksPlaceholder')}
          disabled={submitting}
          onChange={(event) => setRemarks(event.target.value)}
        />
      </label>
      {/* 备注框的字数是挂在框下面的（约 22px），上边距要把它让出来，否则压在这句话上。 */}
      <p className="store-allocation-dialog-note" style={{ marginTop: 30, marginBottom: 0 }}>
        {t('warehouseUi.storeAllocation.confirm.note')}
      </p>
    </Modal>
  )
}

/** 一批配货里的各张订单。能进分店订货的账号点订单号直接看这张单。 */
function OrderList({ orders, canOpenOrders }: { orders: readonly AllocationOrder[]; canOpenOrders: boolean }) {
  const { t } = useTranslation()
  return (
    <ul className="store-allocation-orders">
      {orders.map((order) => {
        const orderNo = order.orderNo || order.orderGuid
        return (
          <li key={order.orderGuid}>
            <span className="store-allocation-orders-store">{storeLabel(order.storeCode, order.storeName)}</span>
            {canOpenOrders
              ? <Link to={`${ORDER_DETAIL_PATH}/${encodeURIComponent(order.orderGuid)}`}>{orderNo}</Link>
              : <span>{orderNo}</span>}
            <span className="store-allocation-orders-figures">
              {t('warehouseUi.storeAllocation.result.orderFigures', {
                lines: formatQuantity(order.lineCount),
                quantity: formatQuantity(order.quantity),
              })}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

/** 生成之后：给了哪几家店、各是哪张订单。 */
export function ResultDialog({ open, batch, canOpenOrders, onOpenOrders, onClose }: {
  open: boolean
  batch: AllocationBatch | null
  canOpenOrders: boolean
  onOpenOrders: () => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  return (
    <Modal
      open={open && batch !== null}
      title={t('warehouseUi.storeAllocation.result.title')}
      width={560}
      onCancel={onClose}
      footer={[
        canOpenOrders
          ? <Button key="orders" onClick={onOpenOrders}>{t('warehouseUi.storeAllocation.result.openOrders')}</Button>
          : null,
        <Button key="close" type="primary" onClick={onClose}>{t('warehouseUi.storeAllocation.result.close')}</Button>,
      ]}
    >
      {batch ? (
        <>
          <p className="store-allocation-dialog-note">
            {batch.duplicate
              ? t('warehouseUi.storeAllocation.result.duplicate')
              : t('warehouseUi.storeAllocation.result.created', { stores: formatQuantity(batch.storeCount) })}
          </p>
          <OrderList orders={batch.orders} canOpenOrders={canOpenOrders} />
        </>
      ) : null}
    </Modal>
  )
}

/** 配货记录：最近生成过的各批，点开看每家店的订单。 */
export function BatchesDrawer({ open, version, canOpenOrders, errorText, onClose }: {
  open: boolean
  /** 刚生成过一批之后加 1，下次打开重新取 */
  version: number
  canOpenOrders: boolean
  errorText: (error: unknown) => string | null
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [page, setPage] = useState(1)
  const request = useKeyedRequest(
    open ? JSON.stringify([page, version]) : null,
    (signal) => getAllocationBatches(page, BATCH_PAGE_SIZE, signal),
    open,
  )
  const loadError = request.error ? errorText(request.error) : null

  const columns: ColumnsType<AllocationBatch> = [
    {
      title: t('warehouseUi.storeAllocation.batches.time'),
      key: 'time',
      width: 150,
      // 存的是 UTC，按这台电脑的时区显示。
      render: (_, batch) => dayjs(batch.createdAtUtc).format('YYYY-MM-DD HH:mm'),
    },
    { title: t('warehouseUi.storeAllocation.batches.by'), key: 'by', ellipsis: true, render: (_, batch) => batch.createdByName },
    {
      title: t('warehouseUi.storeAllocation.batches.stores'),
      key: 'stores',
      width: 70,
      align: 'right',
      render: (_, batch) => formatQuantity(batch.storeCount),
    },
    {
      title: t('warehouseUi.storeAllocation.batches.lines'),
      key: 'lines',
      width: 70,
      align: 'right',
      render: (_, batch) => formatQuantity(batch.lineCount),
    },
    {
      title: t('warehouseUi.storeAllocation.batches.quantity'),
      key: 'quantity',
      width: 90,
      align: 'right',
      render: (_, batch) => formatQuantity(batch.totalQuantity),
    },
  ]

  return (
    <Drawer open={open} title={t('warehouseUi.storeAllocation.batches.title')} width={640} onClose={onClose}>
      {loadError ? (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 12 }}
          message={loadError}
          action={<Button size="small" onClick={request.reload}>{t('warehouseUi.storeAllocation.retry')}</Button>}
        />
      ) : null}
      <MeasuredTable<AllocationBatch>
        metricId="warehouse.store-allocation.batches-table"
        size="small"
        rowKey="batchGuid"
        loading={request.loading}
        columns={columns}
        dataSource={request.data?.items ?? []}
        scroll={{ x: 560 }}
        locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('warehouseUi.storeAllocation.batches.empty')} /> }}
        expandable={{
          expandedRowRender: (batch) => <OrderList orders={batch.orders} canOpenOrders={canOpenOrders} />,
          rowExpandable: (batch) => batch.orders.length > 0,
        }}
        pagination={{
          size: 'small',
          current: page,
          pageSize: BATCH_PAGE_SIZE,
          total: request.data?.total ?? 0,
          showSizeChanger: false,
          showTotal: (total) => t('warehouseUi.storeAllocation.batches.total', { total: formatQuantity(total) }),
          onChange: setPage,
        }}
      />
    </Drawer>
  )
}
