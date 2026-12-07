import { Alert, Button, Modal } from 'antd'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { StoreOrderReturnDisposition, StoreOrderReturnReason } from '../../../types/storeOrder'
import {
  StoreOrderReturnDispositionSegment,
  StoreOrderReturnNoteInput,
  StoreOrderReturnReasonChips,
} from './StoreOrderReturnFields'
import { computeBatchReturnNetAfter, type StoreOrderBatchReturnPlan } from './storeOrderReturnLogic'

function formatMoney(value: number) {
  const abs = Math.abs(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return value < 0 ? `−$${abs}` : `$${abs}`
}

export interface StoreOrderBatchReturnInfo {
  returnReason: StoreOrderReturnReason
  returnDisposition: StoreOrderReturnDisposition
  returnNote: string
}

interface StoreOrderBatchReturnModalProps {
  open: boolean
  /** 勾选的行数（含会被跳过的行）。 */
  selectedCount: number
  /** 选中行的分拣结果：哪些能改、哪些跳过、冲减多少。 */
  plan: StoreOrderBatchReturnPlan
  /** 订单当前净额 ex GST（含未保存修改），用于预览「改完后订单净额」。 */
  currentNetAmount: number
  onCancel: () => void
  onConfirm: (info: StoreOrderBatchReturnInfo) => void
}

/**
 * 「改为退货商品」弹窗：把勾选的发货行整批改成退货行（发货 N → −N），原因 / 处置 / 备注整批共用。
 * 只负责收集原因和展示预览；确认后由页面写入未保存草稿，仍走底部保存条统一提交。
 */
export default function StoreOrderBatchReturnModal({
  open,
  selectedCount,
  plan,
  currentNetAmount,
  onCancel,
  onConfirm,
}: StoreOrderBatchReturnModalProps) {
  const { t } = useTranslation()
  const [reason, setReason] = useState<StoreOrderReturnReason | null>(null)
  const [disposition, setDisposition] = useState<StoreOrderReturnDisposition>(0)
  const [note, setNote] = useState('')

  // 每次打开都从空白开始，避免带着上一批的原因。
  useEffect(() => {
    if (open) {
      setReason(null)
      setDisposition(0)
      setNote('')
    }
  }, [open])

  const convertibleCount = plan.convertible.length
  const canConfirm = convertibleCount > 0 && reason !== null
  const netAfter = computeBatchReturnNetAfter(currentNetAmount, plan)

  return (
    <Modal
      open={open}
      width={640}
      destroyOnHidden
      maskClosable={false}
      className="wh-order-return-modal"
      onCancel={onCancel}
      title={
        <span className="wh-order-return-modal-title">
          {t('warehouseUi.storeOrderDetail.batchReturn.title')}
          <span className="wh-order-return-modal-subtitle">
            {t('warehouseUi.storeOrderDetail.batchReturn.summary', { selected: selectedCount, convertible: convertibleCount })}
          </span>
        </span>
      }
      footer={[
        <Button key="cancel" onClick={onCancel}>
          {t('warehouseUi.storeOrderDetail.returnModal.cancel')}
        </Button>,
        <Button
          key="confirm"
          type="primary"
          danger
          disabled={!canConfirm}
          onClick={() => {
            if (reason !== null) {
              onConfirm({ returnReason: reason, returnDisposition: disposition, returnNote: note })
            }
          }}
        >
          {t('warehouseUi.storeOrderDetail.batchReturn.confirm', { count: convertibleCount })}
        </Button>,
      ]}
    >
      <div className="wh-order-return-form">
        {convertibleCount === 0 ? (
          <Alert type="error" showIcon message={t('warehouseUi.storeOrderDetail.batchReturn.noneConvertible')} />
        ) : null}

        {plan.skippedCount > 0 ? (
          <Alert
            type="warning"
            showIcon
            message={t('warehouseUi.storeOrderDetail.batchReturn.skippedTitle', { count: plan.skippedCount })}
            description={
              <ul className="wh-order-return-skip-list">
                {plan.skipped.ordered > 0 ? (
                  <li>{t('warehouseUi.storeOrderDetail.batchReturn.skippedOrdered', { count: plan.skipped.ordered })}</li>
                ) : null}
                {plan.skipped.alreadyReturn > 0 ? (
                  <li>{t('warehouseUi.storeOrderDetail.batchReturn.skippedAlreadyReturn', { count: plan.skipped.alreadyReturn })}</li>
                ) : null}
                {plan.skipped.notShipped > 0 ? (
                  <li>{t('warehouseUi.storeOrderDetail.batchReturn.skippedNotShipped', { count: plan.skipped.notShipped })}</li>
                ) : null}
              </ul>
            }
          />
        ) : null}

        {convertibleCount > 0 ? (
          <>
            <div className="wh-order-return-field">
              <div className="wh-order-return-label">
                {t('warehouseUi.storeOrderDetail.returnModal.reason')} <span className="wh-order-return-req">*</span>
              </div>
              <StoreOrderReturnReasonChips
                t={t}
                value={reason}
                ariaLabel={t('warehouseUi.storeOrderDetail.returnModal.reason')}
                onChange={setReason}
              />
              <div className="wh-order-return-help">{t('warehouseUi.storeOrderDetail.batchReturn.applyHint')}</div>
            </div>

            <div className="wh-order-return-field">
              <div className="wh-order-return-label">
                {t('warehouseUi.storeOrderDetail.returnModal.disposition')}
                <span className="wh-order-return-hint">{t('warehouseUi.storeOrderDetail.returnModal.dispositionHint')}</span>
              </div>
              <StoreOrderReturnDispositionSegment
                t={t}
                value={disposition}
                ariaLabel={t('warehouseUi.storeOrderDetail.returnModal.disposition')}
                onChange={setDisposition}
              />
            </div>

            <div className="wh-order-return-field">
              <div className="wh-order-return-label">
                {t('warehouseUi.storeOrderDetail.returnModal.note')}
                <span className="wh-order-return-hint">{t('warehouseUi.storeOrderDetail.returnModal.optional')}</span>
              </div>
              <StoreOrderReturnNoteInput
                value={note}
                placeholder={t('warehouseUi.storeOrderDetail.returnModal.notePlaceholder')}
                onChange={setNote}
              />
            </div>

            <div className="wh-order-return-preview" aria-live="polite">
              <div>
                <small>{t('warehouseUi.storeOrderDetail.batchReturn.previewLines')}</small>
                <b>{convertibleCount}</b>
              </div>
              <div>
                <small>{t('warehouseUi.storeOrderDetail.batchReturn.previewQty')}</small>
                <b>−{plan.returnQuantity.toLocaleString('en-US')}</b>
              </div>
              <div>
                <small>{t('warehouseUi.storeOrderDetail.returnModal.previewExGst')}</small>
                <b>{formatMoney(plan.returnAmount)}</b>
              </div>
              <span className="wh-order-detail-spacer" />
              <small className="wh-order-return-preview-net">
                {t('warehouseUi.storeOrderDetail.batchReturn.previewNetAfter', { net: formatMoney(netAfter) })}
                {netAfter < 0 ? <> · {t('warehouseUi.storeOrderDetail.netHintCredit')}</> : null}
              </small>
            </div>

            <div className="wh-order-return-help">{t('warehouseUi.storeOrderDetail.batchReturn.draftHint')}</div>
          </>
        ) : null}
      </div>
    </Modal>
  )
}
