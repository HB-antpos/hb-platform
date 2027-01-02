import { message, Popconfirm } from 'antd'

import { undoStockAdjustment } from '../../../../services/storeStockAdjustmentService'
import type { StockAdjustment } from '../../../../types/storeStockAdjustment'
import { formatQuantity, isChangedElsewhere } from '../logic'
import { LinkButton } from '../parts'
import type { Tr } from '../text'
import { useAdjustmentText } from './text'

/** 「撤销」一笔登记：点开先说清楚是哪笔、会怎样，确认后才撤。套装一个子项一笔，各撤各的。 */
export default function UndoAdjustmentButton({ item, tr, errorText, onChanged }: {
  item: StockAdjustment
  tr: Tr
  errorText: (error: unknown) => string | null
  onChanged: () => void
}) {
  const t = useAdjustmentText()
  const product = [item.productName || item.itemNumber || item.barcode, item.childItemNumber].filter(Boolean).join(' · ')

  const submit = async () => {
    try {
      await undoStockAdjustment(item.adjustmentGuid)
      message.success(t('undo.done'))
      onChanged()
    } catch (error) {
      const text = errorText(error)
      if (text) message.error(text)
      if (isChangedElsewhere(error)) onChanged()
    }
  }

  return (
    <Popconfirm
      title={t('undo.title')}
      placement="bottomRight"
      okText={t('undo.button')}
      okButtonProps={{ danger: true }}
      cancelText={tr('actions.cancel')}
      onConfirm={submit}
      description={(
        <div className="store-inventory-undo">
          <p>{t('undo.description', { product, quantity: formatQuantity(item.quantity) })}</p>
        </div>
      )}
    >
      <LinkButton danger>{t('undo.button')}</LinkButton>
    </Popconfirm>
  )
}
