import { PictureOutlined } from '@ant-design/icons'
import { Alert, Button, Drawer, InputNumber, message, Skeleton } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useKeepAliveContext } from 'keepalive-for-react'
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'

import { MeasuredTable } from '../../../components/MeasuredTable'
import ProductListImage from '../../../components/ProductListImage'
import { useIsMobile } from '../../../hooks/useIsMobile'
import { useKeyedRequest } from '../../../hooks/useKeyedRequest'
import { getReceiptDetail, receiveReceipt } from '../../../services/storeInventoryService'
import { useAuthStore } from '../../../store/auth'
import type { ReceiptDetail, ReceiptDocument, ReceiptDocumentType } from '../../../types/storeInventory'
import { formatSydneyIsoDate } from '../../../utils/sydneyDate'
import { methodLabel, momentLabel, supplierLabel } from './labels'
import {
  barcodeTail,
  buildReceiveLines,
  buildReceiveRows,
  createReceiveDraft,
  formatDay,
  formatQuantity,
  receivedSets,
  round2,
  slotsOf,
  summarizeReceive,
  type ReceiveDraft,
  type ReceiveRow,
} from './logic'
import { LoadErrorAlert, ReceiptStatusTag } from './parts'
import { EmptyCell } from './StockMarks'
import { useStoreInventoryErrorText, useStoreInventoryText, type Tr } from './text'

export interface ReceiptTarget {
  documentType: ReceiptDocumentType
  documentGuid: string
}

/**
 * 一张单据的入库明细：还能入库的，实收默认填好单据上的数，少收多收改了再确认；已经入库的只能看。
 * 套装一行写几套，下面每个子项也能单独改（到货花色不一定平均）。
 */
export default function ReceiptDrawer({ target, onClose, onChanged }: {
  /** 为空 = 关着 */
  target: ReceiptTarget | null
  onClose: () => void
  /** 入库成功之后 */
  onChanged: () => void
}) {
  const tr = useStoreInventoryText()
  const errorText = useStoreInventoryErrorText()
  const isMobile = useIsMobile()
  const { active } = useKeepAliveContext()
  const [saving, setSaving] = useState(false)
  // 每打开一次算一次：上次打开之后，单据可能改过、也可能别人已经入过库，要重新取。关上之后留着，收起的动画里内容不会先空掉。
  const [opened, setOpened] = useState<{ target: ReceiptTarget; times: number } | null>(null)
  if (target && target !== opened?.target) setOpened({ target, times: (opened?.times ?? 0) + 1 })

  const key = opened ? JSON.stringify([opened.target.documentType, opened.target.documentGuid, opened.times]) : null
  const request = useKeyedRequest(
    key,
    async (signal) => ({ key, detail: await getReceiptDetail(opened!.target.documentType, opened!.target.documentGuid, signal) }),
    true,
  )
  // 换了一张单，新的取到之前不显示上一张的。
  const detail = request.data?.key === key ? request.data?.detail ?? null : null
  const error = request.error ? errorText(request.error) : null

  // 填的数跟着取到的这份明细走：重新取过就从单据上的数重新开始。
  const initialDraft = useMemo(() => (detail ? createReceiveDraft(detail) : {}), [detail])
  const [edited, setEdited] = useState<{ detail: ReceiptDetail; draft: ReceiveDraft } | null>(null)
  const draft = detail && edited?.detail === detail ? edited.draft : initialDraft
  const fill = (patch: ReceiveDraft) => {
    if (detail) setEdited({ detail, draft: { ...draft, ...patch } })
  }

  const summary = useMemo(() => (detail ? summarizeReceive(detail, draft) : null), [detail, draft])
  const editable = Boolean(detail?.document.canReceive && summary && summary.lineCount > 0)
  // 没有一行要入、也没有没匹配的（全是无码商品，或者剩下的行后来删掉了）：确认一下就算入完，不然一直挂在待入库里。
  const nothingLeft = Boolean(detail?.document.canReceive && summary && summary.lineCount === 0 && summary.unmatchedCount === 0)

  const submit = async () => {
    if (!detail) return
    const { documentType, documentGuid } = detail.document
    setSaving(true)
    try {
      const outcome = await receiveReceipt(documentType, documentGuid, buildReceiveLines(detail, draft))
      message.success(outcome.lineCount > 0
        ? tr('receive.done', { count: outcome.lineCount, quantity: formatQuantity(outcome.quantity) })
        : tr('receive.marked'))
      onClose()
      onChanged()
    } catch (submitError) {
      const text = errorText(submitError)
      if (text) message.error(text)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Drawer
      className="store-inventory-drawer"
      // 抽屉挂在页面外面，所在的页面被切走时要跟着收起来，不然会盖在别的页面上。切回来还在，填的数也还在。
      open={target !== null && active}
      width={isMobile ? '100%' : 860}
      title={detail ? <ReceiptTitle document={detail.document} tr={tr} onLeave={onClose} /> : tr('receive.title')}
      maskClosable={!saving}
      keyboard={!saving}
      onClose={onClose}
      footer={summary && (editable || nothingLeft) ? (
        <div className="store-inventory-drawer-footer">
          <span>
            <b>
              {nothingLeft
                ? tr('receive.nothingLeft')
                : tr('receive.total', { count: summary.lineCount, quantity: formatQuantity(summary.quantity) })}
            </b>
            <small>
              {[
                summary.blankCount > 0 ? tr('receive.blank', { total: summary.blankCount }) : null,
                summary.difference < 0 ? tr('receive.less', { quantity: formatQuantity(-summary.difference) }) : null,
                summary.difference > 0 ? tr('receive.more', { quantity: formatQuantity(summary.difference) }) : null,
                summary.unmatchedCount > 0 ? tr('receive.unmatchedLines', { count: summary.unmatchedCount }) : null,
              ].filter(Boolean).join(' · ')}
            </small>
          </span>
          <Button disabled={saving} onClick={onClose}>{tr('actions.cancel')}</Button>
          <Button type="primary" loading={saving} disabled={summary.blankCount > 0} onClick={submit}>
            {nothingLeft ? tr('receive.markReceived') : tr('receive.confirm')}
          </Button>
        </div>
      ) : null}
    >
      {error ? <LoadErrorAlert message={error} tr={tr} onRetry={request.reload} /> : null}
      {!detail && !error ? <Skeleton active paragraph={{ rows: 8 }} /> : null}
      {detail ? (
        <div className="store-inventory-stack">
          <ReceiptFacts document={detail.document} tr={tr} />
          {summary && summary.unmatchedCount > 0 ? (
            <Alert type="warning" showIcon message={tr('receive.unmatchedHint', { count: summary.unmatchedCount })} />
          ) : null}
          {editable && detail.lines.some((line) => line.state === 'ready' && line.children.length > 1)
            ? <p className="store-inventory-hint">{tr('receive.setHint')}</p>
            : null}
          <ReceiptLines detail={detail} draft={draft} editable={editable} disabled={saving} compact={isMobile} tr={tr} onFill={fill} />
        </div>
      ) : null}
    </Drawer>
  )
}

function ReceiptTitle({ document, tr, onLeave }: { document: ReceiptDocument; tr: Tr; onLeave: () => void }) {
  const canOpenInvoice = useAuthStore((state) => state.access.canManageLocalPurchase)
  const canOpenOrder = useAuthStore((state) => state.access.canManageWarehouseOrders)
  const { documentType, documentGuid, documentNo } = document
  const isInvoice = documentType === 'invoice'
  return (
    <span className="store-inventory-drawer-title">
      {isInvoice
        ? tr('movements.invoiceNo', { supplier: supplierLabel(document.supplierCode, document.supplierName, tr), no: documentNo ?? '' })
        : tr('movements.orderNo', { no: documentNo ?? '' })}
      <ReceiptStatusTag status={document.status} tr={tr} />
      {(isInvoice ? canOpenInvoice : canOpenOrder) ? (
        // 去单据页多半是要改单据（匹配商品、改数量），所以顺手关掉，回来重新打开看到的才是改过的。
        <Link
          to={isInvoice ? `/pos-admin/local-supplier-invoices/${documentGuid}` : `/warehouse/store-order/detail/${documentGuid}`}
          onClick={onLeave}
        >
          {tr('receive.openDocument')}
        </Link>
      ) : null}
    </span>
  )
}

function ReceiptFacts({ document, tr }: { document: ReceiptDocument; tr: Tr }) {
  const today = formatSydneyIsoDate()
  const facts = [
    tr('receive.documentDate', { date: formatDay(document.documentDate, today) }),
    tr('receipts.size', { count: document.lineCount, quantity: formatQuantity(document.quantity) }),
    typeof document.cartonCount === 'number'
      ? tr('receipts.cartons', { total: document.cartonCount, signed: document.signedCartonCount ?? 0 })
      : null,
    document.receivedAt ? tr('receive.receivedAt', { time: momentLabel(document.receivedAt, today, tr) }) : null,
    document.method ? methodLabel(document.method, tr) : null,
    document.receivedAt ? document.operatorName ?? tr('system') : null,
  ]
  return <p className="store-inventory-hint">{facts.filter(Boolean).join(' · ')}</p>
}

// ---- 明细 ----

const QUANTITY_LIMIT = 1_000_000

function QuantityInput({ value, expected, disabled, label, placeholder, onChange }: {
  value: number | null
  expected: number
  disabled: boolean
  label: string
  placeholder?: string
  onChange: (value: number | null) => void
}) {
  return (
    <InputNumber<number>
      className={value === expected ? 'store-inventory-input' : 'store-inventory-input is-changed'}
      aria-label={label}
      value={value}
      // 进货行只能填 0 以上，退货行只能填 0 以下，正负不能反过来。
      min={expected < 0 ? -QUANTITY_LIMIT : 0}
      max={expected < 0 ? 0 : QUANTITY_LIMIT}
      controls={false}
      disabled={disabled}
      placeholder={placeholder}
      onChange={(next) => onChange(typeof next === 'number' ? round2(next) : null)}
    />
  )
}

function ReceiptLines({ detail, draft, editable, disabled, compact, tr, onFill }: {
  detail: ReceiptDetail
  draft: ReceiveDraft
  editable: boolean
  disabled: boolean
  /** 手机上列收窄，不用横着滚就能填 */
  compact: boolean
  tr: Tr
  onFill: (patch: ReceiveDraft) => void
}) {
  const rows = useMemo(() => buildReceiveRows(detail.lines), [detail.lines])
  const [height] = useState(() => Math.max(260, window.innerHeight - 330))
  const widths = compact ? { product: 148, document: 60, received: 104 } : { product: 420, document: 120, received: 240 }

  const receivedCell = ({ key, line, child }: ReceiveRow) => {
    const received = child?.receivedQuantity ?? line.receivedQuantity
    const slots = slotsOf(line)
    const isLineEditable = editable && slots.length > 0 && (!child || child.remainingQuantity !== 0)
    if (!isLineEditable) {
      if (line.state === 'unmatched') return <span className="store-inventory-sub">{tr('receive.unmatched')}</span>
      if (line.state === 'ignored') return <span className="store-inventory-sub">{tr('receive.ignored')}</span>
      return received !== 0 ? formatQuantity(received) : <EmptyCell />
    }
    const isSet = !child && line.children.length > 0
    // 套装那一行写几套，改它就是所有子项一起改；各子项填得不一样时空着。
    const expected = isSet ? slots[0].remaining : child?.remainingQuantity ?? line.remainingQuantity
    const value = isSet ? receivedSets(line, draft) : draft[key] ?? null
    const difference = isSet || value === null ? 0 : round2(value - expected)
    return (
      <span className="store-inventory-receive">
        {difference < 0 ? <small className="store-inventory-low">{tr('receive.fewer', { quantity: formatQuantity(-difference) })}</small> : null}
        {difference > 0 ? <small>{tr('receive.extra', { quantity: formatQuantity(difference) })}</small> : null}
        {isSet ? <small>{tr('receive.sets')}</small> : null}
        <QuantityInput
          value={value}
          expected={expected}
          disabled={disabled}
          label={tr('receive.inputLabel', { name: child?.itemNumber ?? line.itemNumber ?? line.productName ?? '' })}
          placeholder={isSet ? tr('receive.uneven') : undefined}
          onChange={(next) => onFill(Object.fromEntries((isSet ? slots.map((slot) => slot.key) : [key]).map((slotKey) => [slotKey, next])))}
        />
      </span>
    )
  }

  const columns: ColumnsType<ReceiveRow> = [
    {
      title: tr('stocks.columns.product'),
      key: 'product',
      width: widths.product,
      render: (_, { line, child }) => (child ? (
        <span className="store-inventory-child">
          <span className="store-inventory-child-arrow" aria-hidden="true">↳</span>
          {child.itemNumber || child.barcode}
          {barcodeTail(child.barcode) ? <small>{tr('stocks.barcodeTail', { digits: barcodeTail(child.barcode)! })}</small> : null}
        </span>
      ) : (
        <div className="store-inventory-product">
          <span className="store-inventory-thumb">
            {line.productImage
              ? <ProductListImage src={line.productImage} size={36} radius={6} previewMask="" />
              : <PictureOutlined aria-hidden="true" />}
          </span>
          <span className="store-inventory-product-main">
            <span className="store-inventory-name" title={line.productName}>{line.productName || line.itemNumber || line.barcode}</span>
            <span className="store-inventory-sub">
              {[
                line.itemNumber || line.barcode,
                line.children.length > 1 ? tr('stocks.setChildren', { total: line.children.length }) : null,
              ].filter(Boolean).join(' · ')}
            </span>
          </span>
        </div>
      )),
    },
    {
      title: tr('receive.columns.document'),
      key: 'document',
      width: widths.document,
      align: 'right',
      render: (_, { line, child }) => (child
        ? formatQuantity(child.documentQuantity)
        : line.children.length > 0
          ? tr('receive.setQuantity', { count: line.documentQuantity, quantity: formatQuantity(line.documentQuantity) })
          : formatQuantity(line.documentQuantity)),
    },
    {
      title: editable ? tr('receive.columns.actual') : tr('receive.columns.received'),
      key: 'received',
      width: widths.received,
      align: 'right',
      render: (_, row) => receivedCell(row),
    },
  ]

  return (
    <MeasuredTable<ReceiveRow>
      metricId="pos-admin.store-inventory.receipt-lines-table"
      className="store-inventory-table"
      size="small"
      rowKey="key"
      columns={columns}
      dataSource={rows}
      // 一张单可能几百行，每行一个输入框：只渲染看得见的，改一个数不会卡。
      virtual
      scroll={{ x: widths.product + widths.document + widths.received, y: height }}
      pagination={false}
      rowClassName={({ line, child }) =>
        [child && 'store-inventory-row-child', (line.state === 'unmatched' || line.state === 'ignored') && 'store-inventory-row-undone']
          .filter(Boolean).join(' ')}
    />
  )
}
