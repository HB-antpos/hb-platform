import { Input, message, Popconfirm, Select } from 'antd'
import { useState } from 'react'

import { undoReceipt } from '../../../services/storeInventoryService'
import type { ReceiptDocumentType, UndoReason } from '../../../types/storeInventory'
import { undoReasonLabel } from './labels'
import { formatQuantity, isChangedElsewhere } from './logic'
import { LinkButton } from './parts'
import { useStoreInventoryErrorText, useStoreInventoryText } from './text'

const REASONS: readonly UndoReason[] = ['wrong-document', 'wrong-quantity', 'goods-returned', 'other']
const MAX_NOTE_LENGTH = 300

/** 「撤销入库」：点开先说清楚会减回去（退货单是加回来）多少、选原因，确认后才撤。 */
export default function UndoReceiptButton({ documentType, documentGuid, storeName, received, onChanged }: {
  documentType: ReceiptDocumentType
  documentGuid: string
  storeName: string
  /** 这张单一共入了几行几件；别的列表页里不知道，就不写数字 */
  received?: { lineCount: number; quantity: number }
  /** 撤销成功，或者发现单据在别处变过：列表要跟着换成新的 */
  onChanged: () => void
}) {
  const tr = useStoreInventoryText()
  const errorText = useStoreInventoryErrorText()
  const [reason, setReason] = useState<UndoReason>('wrong-document')
  const [note, setNote] = useState('')

  const submit = async () => {
    try {
      const outcome = await undoReceipt(documentType, documentGuid, reason, reason === 'other' ? note : undefined)
      const quantity = formatQuantity(Math.abs(outcome.quantity))
      message.success(outcome.quantity > 0 ? tr('undo.doneReturn', { quantity }) : tr('undo.done', { quantity }))
      onChanged()
    } catch (error) {
      const text = errorText(error)
      if (text) message.error(text)
      if (isChangedElsewhere(error)) onChanged()
    }
  }

  const describe = () => {
    if (!received) return tr('undo.description', { store: storeName })
    const { lineCount, quantity } = received
    return quantity < 0
      ? tr('undo.descriptionReturn', { count: lineCount, quantity: formatQuantity(-quantity), store: storeName })
      : tr('undo.descriptionWithTotal', { count: lineCount, quantity: formatQuantity(quantity), store: storeName })
  }

  return (
    <Popconfirm
      title={tr('undo.title')}
      placement="bottomRight"
      okText={tr('undo.confirm')}
      okButtonProps={{ danger: true }}
      cancelText={tr('actions.cancel')}
      onConfirm={submit}
      description={(
        <div className="store-inventory-undo">
          <p>{describe()}</p>
          <Select<UndoReason>
            size="small"
            aria-label={tr('undo.reason')}
            value={reason}
            options={REASONS.map((value) => ({ value, label: tr('undo.reasonOption', { reason: undoReasonLabel(value, tr) }) }))}
            onChange={setReason}
          />
          {reason === 'other' ? (
            <Input
              size="small"
              aria-label={tr('undo.note')}
              placeholder={tr('undo.note')}
              maxLength={MAX_NOTE_LENGTH}
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          ) : null}
        </div>
      )}
    >
      <LinkButton danger>{tr('undo.confirm')}</LinkButton>
    </Popconfirm>
  )
}
