import { Alert, Button, Empty, Input, Modal, Tag, message } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useEffect, useMemo, useState } from 'react'
import { MeasuredTable } from '../../../components/MeasuredTable'
import { addPosBalloonItems, lookupPosBalloonItems } from '../../../services/posSettingsService'
import type { PosBalloonItemLookup } from '../../../types/posSettings'
import {
  BALLOON_LOOKUP_LIMIT,
  balloonLookupRows,
  balloonNotFound,
  type BalloonLookupRow,
  defaultBalloonSelection,
  EMPTY_CELL,
  parseItemNumbers,
} from './logic'
import type { Tr } from './parts'

interface AddBalloonItemsModalProps {
  open: boolean
  tr: Tr
  errorText: (error: unknown) => string | null
  onClose: () => void
  /** 添加成功：关闭弹窗并刷新清单。 */
  onAdded: () => void
}

/**
 * 添加充气商品：粘贴货号 → 查找 → 勾选 → 添加。
 * 提交的是商品编码而不是货号：同一个货号可能属于好几家供应商，这种情况默认不勾，由用户选。
 */
export default function AddBalloonItemsModal({ open, tr, errorText, onClose, onAdded }: AddBalloonItemsModalProps) {
  const [text, setText] = useState('')
  const [results, setResults] = useState<PosBalloonItemLookup[] | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [busy, setBusy] = useState<'lookup' | 'add' | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setText('')
    setResults(null)
    setSelected([])
    setBusy(null)
    setError(null)
  }, [open])

  const itemNumbers = useMemo(() => parseItemNumbers(text), [text])
  const rows = useMemo(() => balloonLookupRows(results ?? []), [results])
  const notFound = useMemo(() => balloonNotFound(results ?? []), [results])

  const lookup = async () => {
    if (itemNumbers.length > BALLOON_LOOKUP_LIMIT) {
      setError(tr('balloon.tooMany', { limit: BALLOON_LOOKUP_LIMIT, count: itemNumbers.length }))
      return
    }
    setBusy('lookup')
    setError(null)
    try {
      const found = await lookupPosBalloonItems(itemNumbers)
      setResults(found)
      setSelected(defaultBalloonSelection(balloonLookupRows(found)))
    } catch (failure) {
      setError(errorText(failure) ?? tr('errors.unknown'))
    } finally {
      setBusy(null)
    }
  }

  const add = async () => {
    setBusy('add')
    setError(null)
    try {
      const result = await addPosBalloonItems(selected)
      const invalid = result.invalidProductCodes.length
      if (result.skippedCount > 0 || invalid > 0) {
        message.warning(tr('balloon.addedPartly', { added: result.addedCount, skipped: result.skippedCount, invalid }))
      } else {
        message.success(tr('balloon.added', { count: result.addedCount }))
      }
      onAdded()
    } catch (failure) {
      setError(errorText(failure) ?? tr('errors.unknown'))
    } finally {
      setBusy(null)
    }
  }

  const columns: ColumnsType<BalloonLookupRow> = [
    {
      title: tr('balloon.colItemNumber'),
      key: 'itemNumber',
      width: 130,
      render: (_, row) => <strong>{row.itemNumber ?? EMPTY_CELL}</strong>,
    },
    { title: tr('balloon.colName'), key: 'name', render: (_, row) => row.productName ?? EMPTY_CELL },
    {
      title: tr('balloon.colSupplier'),
      key: 'supplier',
      width: 170,
      render: (_, row) => row.supplierName ?? <span className="pos-settings-muted">{tr('balloon.noSupplier')}</span>,
    },
    {
      title: tr('balloon.colNote'),
      key: 'note',
      width: 230,
      render: (_, row) => {
        if (row.alreadyAdded) return <Tag>{tr('balloon.tagAdded')}</Tag>
        if (row.groupSize > 1) return <Tag color="orange">{tr('balloon.tagMultiple', { count: row.groupSize })}</Tag>
        return null
      },
    },
  ]

  return (
    <Modal
      open={open}
      title={tr('balloon.addTitle')}
      width={860}
      okText={tr('balloon.addSelected', { count: selected.length })}
      cancelText={tr('actions.cancel')}
      confirmLoading={busy === 'add'}
      okButtonProps={{ disabled: selected.length === 0 || busy === 'lookup' }}
      cancelButtonProps={{ disabled: busy === 'add' }}
      closable={busy !== 'add'}
      maskClosable={false}
      keyboard={busy !== 'add'}
      onOk={() => void add()}
      onCancel={() => { if (busy !== 'add') onClose() }}
      destroyOnClose
    >
      <div className="pos-settings-stack">
        {error ? <Alert type="error" showIcon message={error} /> : null}
        <label className="pos-settings-field">
          <span className="pos-settings-field-label">{tr('balloon.inputLabel', { limit: BALLOON_LOOKUP_LIMIT })}</span>
          <Input.TextArea
            autoSize={{ minRows: 3, maxRows: 8 }}
            placeholder={tr('balloon.inputPlaceholder')}
            value={text}
            disabled={busy !== null}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        <div>
          <Button loading={busy === 'lookup'} disabled={itemNumbers.length === 0 || busy === 'add'} onClick={() => void lookup()}>
            {tr('balloon.lookup')}
          </Button>
        </div>
        {results ? (
          <>
            {notFound.length > 0 ? (
              <Alert type="warning" showIcon message={tr('balloon.notFound', { items: notFound.join(', ') })} />
            ) : null}
            {rows.length > 0 ? <span className="pos-settings-note">{tr('balloon.resultHint')}</span> : null}
            <MeasuredTable<BalloonLookupRow>
              metricId="system.pos-settings.balloon-lookup-table"
              rowKey={(row) => row.productCode}
              size="small"
              pagination={false}
              columns={columns}
              dataSource={rows}
              scroll={{ x: 700, y: 320 }}
              rowSelection={{
                selectedRowKeys: selected,
                // 不给「全选」：一点就会把同一个货号的几家供应商全加进来。
                hideSelectAll: true,
                getCheckboxProps: (row) => ({ disabled: row.alreadyAdded || busy !== null }),
                onChange: (keys) => setSelected(keys.map(String)),
              }}
              locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={tr('balloon.noMatches')} /> }}
            />
          </>
        ) : null}
      </div>
    </Modal>
  )
}
