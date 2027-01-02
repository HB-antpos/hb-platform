import { Button, Drawer, InputNumber, message, Skeleton } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import type { InputNumberRef } from 'rc-input-number'
import { useEffect, useRef, useState } from 'react'

import { MeasuredTable } from '../../../components/MeasuredTable'
import { useKeyedRequest } from '../../../hooks/useKeyedRequest'
import { getReorderInner, saveReorderInner } from '../../../services/storeReorderService'
import type { ReorderInner, ReorderInnerHistory, ReorderInnerSource } from '../../../types/storeReorder'
import { formatMoment, formatQuantity } from '../StoreInventory/logic'
import { sameProductCode } from './logic'
import { LoadErrorAlert } from './parts'
import type { Tr } from './text'

export function innerSourceLabel(source: ReorderInnerSource, tr: Tr): string {
  switch (source) {
    case 'invoice':
      return tr('inner.source.invoice')
    case 'order':
      return tr('inner.source.order')
    case 'archive':
      return tr('inner.source.archive')
    case 'none':
      return tr('inner.source.none')
  }
}

/** 生效的这个数是从哪来的：手工改的优先，其次历史订货，再其次仓库档案，都没有就是 1。 */
function originText(inner: ReorderInner, today: string, tr: Tr): string {
  if (typeof inner.manualQuantity === 'number') {
    return tr('inner.origin.manual', {
      name: inner.manualByName ?? '',
      time: inner.manualAt ? formatMoment(inner.manualAt, today) : '',
    })
  }
  switch (inner.source) {
    case 'invoice':
    case 'order':
      return tr('inner.origin.history', {
        source: innerSourceLabel(inner.source, tr),
        count: inner.orderLineCount,
        matched: inner.matchedLineCount,
      })
    case 'archive':
      return tr('inner.origin.archive')
    case 'none':
      return tr('inner.origin.none')
  }
}

/**
 * 一个商品的最小订货量是怎么来的，总部可以手工改。
 * 全公司一个值、所有分店共用；手工改过的夜里重算不会改回去，各店已经算好的建议量当场按新的取整。
 */
export default function InnerDrawer({ productCode, open, today, tr, errorText, onClose, onSaved }: {
  productCode: string | null
  open: boolean
  today: string
  tr: Tr
  errorText: (error: unknown) => string | null
  onClose: () => void
  onSaved: () => void
}) {
  const request = useKeyedRequest(productCode, (signal) => getReorderInner(productCode!, signal), open)
  // 换了商品、新的还没取到时，不拿上一个商品的数当这个商品的。
  const inner = sameProductCode(request.data?.productCode, productCode) ? request.data : null
  const [saved, setSaved] = useState<ReorderInner | null>(null)
  const shown = sameProductCode(saved?.productCode, productCode) ? saved : inner
  const [draft, setDraft] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  const inputRef = useRef<InputNumberRef>(null)
  useEffect(() => {
    setDraft(shown?.manualQuantity ?? shown?.effectiveQuantity ?? null)
  }, [shown])
  useEffect(() => {
    if (!open) setSaved(null)
  }, [open])
  const loadError = request.error ? errorText(request.error) : null

  const save = async (quantity: number | null) => {
    if (!productCode) return
    setSaving(true)
    try {
      setSaved(await saveReorderInner(productCode, quantity))
      // 「取消手工值」这个按钮取消成功后就不在了，焦点会掉到页面上，按 Esc 关不了抽屉：挪回输入框。
      if (quantity === null) inputRef.current?.focus()
      // 取过的那份是保存之前的：重新取，下次再打开这个商品看到的才是新的。
      request.reload()
      message.success(quantity === null ? tr('inner.cleared') : tr('inner.saved'))
      onSaved()
    } catch (error) {
      const text = errorText(error)
      if (text) message.error(text)
    } finally {
      setSaving(false)
    }
  }

  const columns: ColumnsType<ReorderInnerHistory> = [
    { title: tr('inner.columns.quantity'), dataIndex: 'quantity', align: 'right', render: (value: number) => formatQuantity(value) },
    { title: tr('inner.columns.count'), dataIndex: 'count', align: 'right', render: (value: number) => formatQuantity(value) },
    { title: tr('inner.columns.source'), dataIndex: 'source', render: (value: ReorderInnerSource) => innerSourceLabel(value, tr) },
  ]

  return (
    <Drawer
      title={tr('inner.title')}
      width={460}
      open={open}
      onClose={onClose}
      destroyOnClose
    >
      {loadError ? <LoadErrorAlert message={loadError} tr={tr} onRetry={request.reload} /> : null}
      {!shown && !loadError ? <Skeleton active paragraph={{ rows: 6 }} /> : null}
      {shown ? (
        <>
          <div className="store-reorder-drawer-section">
            <div className="store-reorder-name">{shown.productName || shown.itemNumber}</div>
            <div className="store-reorder-sub">{shown.itemNumber}</div>
          </div>
          <div className="store-reorder-drawer-section">
            <h4>{tr('inner.effective')}</h4>
            <div className="store-reorder-big">{formatQuantity(shown.effectiveQuantity)}</div>
            <div className="store-reorder-sub">{originText(shown, today, tr)}</div>
            {typeof shown.archiveQuantity === 'number' ? (
              <div className="store-reorder-sub">
                {typeof shown.historyQuantity === 'number' && shown.historyQuantity !== shown.archiveQuantity
                  ? tr('inner.archiveDiffers', { archive: formatQuantity(shown.archiveQuantity), history: formatQuantity(shown.historyQuantity) })
                  : tr('inner.archive', { archive: formatQuantity(shown.archiveQuantity) })}
              </div>
            ) : null}
          </div>
          <div className="store-reorder-drawer-section">
            <h4>{tr('inner.manual')}</h4>
            <div className="store-reorder-row">
              <InputNumber
                ref={inputRef}
                aria-label={tr('inner.manual')}
                min={1}
                max={100_000}
                precision={0}
                value={draft}
                onChange={(value) => setDraft(typeof value === 'number' ? value : null)}
              />
              <Button type="primary" loading={saving} disabled={draft === null} onClick={() => void save(draft)}>
                {tr('actions.save')}
              </Button>
              {typeof shown.manualQuantity === 'number' ? (
                <Button disabled={saving} onClick={() => void save(null)}>{tr('inner.clear')}</Button>
              ) : null}
            </div>
            <div className="store-reorder-sub">{tr('inner.manualHint')}</div>
          </div>
          <div className="store-reorder-drawer-section">
            <h4>{tr('inner.history')}</h4>
            <MeasuredTable<ReorderInnerHistory>
              metricId="pos-admin.store-reorder.inner-history-table"
              size="small"
              rowKey={(row) => `${row.source}-${row.quantity}`}
              columns={columns}
              dataSource={shown.history}
              pagination={false}
              locale={{ emptyText: tr('inner.noHistory') }}
            />
            <div className="store-reorder-sub">{tr('inner.historyHint')}</div>
          </div>
        </>
      ) : null}
    </Drawer>
  )
}
