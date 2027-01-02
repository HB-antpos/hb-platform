import { CloseOutlined, LoadingOutlined, PlusOutlined } from '@ant-design/icons'
import { Alert, Button, Drawer, Image, Input, InputNumber, message, Radio, Segmented } from 'antd'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { useIsMobile } from '../../../../hooks/useIsMobile'
import type { StockAdjustmentKind, StockAdjustmentReason, StockItem } from '../../../../types/storeInventory'
import { adjustKindLabel, adjustReasonLabel } from '../labels'
import { errorCodeOf, formatQuantity, round2 } from '../logic'
import { StockQuantity, StockSourceMark } from '../StockMarks'
import { ProductInfo } from '../tabParts'
import type { Tr } from '../text'
import { ADJUSTMENT_KINDS, ADJUSTMENT_REASONS } from './filters'
import {
  filledItems,
  isOutcomeUnknown,
  isPhotoAllowed,
  MAX_NOTE_LENGTH,
  MAX_PHOTOS,
  MAX_QUANTITY,
  missingOf,
  productStockAfter,
  quantitySlotsOf,
  startsStock,
  stockAfter,
  stockText,
  type DraftPhoto,
  type DraftQuantities,
} from './logic'
import { ProductLookup } from './ProductLookup'
import { useAdjustmentText } from './text'
import { useAdjustmentDraft } from './useAdjustmentDraft'
import './adjustments.css'

interface Notice {
  type: 'success' | 'warning' | 'error'
  text: string
}

/**
 * 登记自用、损耗、其它入库和出库。提交完不关，光标回到扫码框，接着登记下一个。
 * 每次打开由外面换一个 key：重新开一份草稿，不接着上次填了一半的。
 */
export default function AdjustmentDrawer({ open, storeCode, today, tr, errorText, onClose, onChanged }: {
  open: boolean
  storeCode: string
  today: string
  tr: Tr
  errorText: (error: unknown) => string | null
  onClose: () => void
  /** 登记好一笔，或者不确定记上没有：统计、列表、库存都重新取 */
  onChanged: () => void
}) {
  const t = useAdjustmentText()
  const isMobile = useIsMobile()
  const form = useAdjustmentDraft(storeCode)
  const { lookup, draft } = form
  const { product } = lookup
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  // 又找到一个商品，就是开始登记下一个了，上一个的结果收起来。
  useEffect(() => {
    if (product) setNotice(null)
  }, [product])

  const missing = missingOf(draft, product)
  const items = filledItems(draft, product)
  const before = product && stockText(product)
  const after = product && items.length > 0 ? productStockAfter(product, draft.kind, items) : null
  const changeText = before !== null && after !== null ? t('form.after', { before, after }) : null

  const submit = async (submitted: StockItem) => {
    setSaving(true)
    setNotice(null)
    try {
      const { adjustments, isEarlier } = await form.submit(submitted)
      const quantity = formatQuantity(adjustments.reduce((sum, item) => sum + item.quantity, 0))
      const facts = {
        kind: adjustKindLabel(draft.kind, tr),
        product: submitted.productName || submitted.itemNumber || '',
        quantity,
      }
      setNotice(isEarlier
        ? { type: 'warning', text: t('form.earlier', { quantity, reason: adjustReasonLabel(adjustments[0].reason, tr) }) }
        : { type: 'success', text: [t('form.done', facts), changeText, t('form.next')].filter(Boolean).join(' · ') })
      onChanged()
    } catch (error) {
      const unknown = isOutcomeUnknown(error)
      const conflict = errorCodeOf(error) === 'ADJUSTMENT_CONFLICT'
      const text = unknown ? t('form.unknown') : conflict ? t('form.conflict') : errorText(error)
      if (text) setNotice({ type: 'error', text })
      // 不知道记上没有，或者上一次其实记上了：列表重新取一份，记上了的看得到。
      if (unknown || conflict) onChanged()
    } finally {
      setSaving(false)
    }
  }

  const addPhotos = (files: File[]) => {
    const allowed = files.filter(isPhotoAllowed)
    if (allowed.length < files.length) message.error(tr('errors.photoInvalid'))
    for (const file of allowed.slice(0, MAX_PHOTOS - draft.photos.length)) {
      form.addPhoto(file).catch((error: unknown) => {
        const text = errorText(error)
        if (text) message.error(text)
      })
    }
  }

  return (
    <Drawer
      className="store-inventory-drawer"
      open={open}
      // 光标要落在扫码框里，不让抽屉自己抢走。
      autoFocus={false}
      width={isMobile ? '100%' : 560}
      title={t('form.title')}
      // 提交中关不掉：关掉再打开是新的一份，这一次记上没记上就没人告诉他了，容易再记一笔。
      onClose={saving ? undefined : onClose}
      footer={(
        <div className="store-inventory-stack">
          {notice ? <Alert type={notice.type} showIcon message={notice.text} /> : null}
          <div className="store-inventory-drawer-footer">
            <span>
              {changeText ? <b>{changeText}</b> : null}
              {product && before === null ? <b>{startsStock(draft.kind) ? t('form.startsStock') : t('form.statsOnly')}</b> : null}
              {missing && !(notice && missing === 'product') ? <small>{missingText(missing, t)}</small> : null}
            </span>
            <Button disabled={saving} onClick={onClose}>{t('form.close')}</Button>
            <Button type="primary" loading={saving} disabled={missing !== null} onClick={() => void submit(product!)}>
              {t('form.submit')}
            </Button>
          </div>
        </div>
      )}
    >
      <div className="store-adjust-form">
        <Field label={t('form.kind')}>
          <Segmented<StockAdjustmentKind>
            className="store-adjust-kinds"
            aria-label={t('form.kind')}
            disabled={saving}
            value={draft.kind}
            options={ADJUSTMENT_KINDS.map((kind) => ({ value: kind, label: adjustKindLabel(kind, tr) }))}
            onChange={form.setKind}
          />
          <p className="store-inventory-hint">{kindHint(draft.kind, t)}</p>
        </Field>

        <Field label={t('form.product')}>
          <ProductLookup lookup={lookup} disabled={saving} tr={tr} errorText={errorText} />
          {product ? (
            <div className="store-adjust-product">
              <ProductInfo product={product} tr={tr} />
              <span className="store-adjust-stock">
                <StockQuantity figures={product} />
                <StockSourceMark figures={product} today={today} tr={tr} />
              </span>
            </div>
          ) : null}
        </Field>

        {product ? (
          <Field label={t('form.quantity')}>
            <Quantities
              product={product}
              kind={draft.kind}
              quantities={draft.quantities}
              disabled={saving}
              t={t}
              tr={tr}
              onFill={form.setQuantity}
            />
          </Field>
        ) : null}

        <Field label={t('form.reason')}>
          <Radio.Group
            className="store-adjust-reasons"
            aria-label={t('form.reason')}
            optionType="button"
            disabled={saving}
            value={draft.reason ?? null}
            options={ADJUSTMENT_REASONS[draft.kind].map((reason) => ({ value: reason, label: adjustReasonLabel(reason, tr) }))}
            onChange={(event) => form.setReason(event.target.value as StockAdjustmentReason)}
          />
        </Field>

        <Field label={t('form.note')}>
          <Input.TextArea
            aria-label={t('form.note')}
            placeholder={t('form.notePlaceholder')}
            autoSize={{ minRows: 2, maxRows: 4 }}
            maxLength={MAX_NOTE_LENGTH}
            disabled={saving}
            value={draft.note}
            onChange={(event) => form.setNote(event.target.value)}
          />
        </Field>

        <Field label={t('form.photos')} note={t('form.photosHint', { total: MAX_PHOTOS })}>
          <PhotoPicker photos={draft.photos} disabled={saving} t={t} onAdd={addPhotos} onRemove={form.removePhoto} />
        </Field>
      </div>
    </Drawer>
  )
}

function Field({ label, note, children }: { label: string; note?: string; children: ReactNode }) {
  return (
    <section aria-label={label}>
      <h3>{label}{note ? <small>{note}</small> : null}</h3>
      {children}
    </section>
  )
}

function kindHint(kind: StockAdjustmentKind, t: Tr): string {
  switch (kind) {
    case 'store-use':
      return t('form.kindHint.storeUse')
    case 'write-off':
      return t('form.kindHint.writeOff')
    case 'other-in':
      return t('form.kindHint.otherIn')
    case 'other-out':
      return t('form.kindHint.otherOut')
  }
}

function missingText(missing: NonNullable<ReturnType<typeof missingOf>>, t: Tr): string {
  switch (missing) {
    case 'product':
      return t('form.missing.product')
    case 'quantity':
      return t('form.missing.quantity')
    case 'reason':
      return t('form.missing.reason')
    case 'photos':
      return t('form.missing.photos')
    case 'failedPhotos':
      return t('form.missing.failedPhotos')
  }
}

/** 填数量：套装一个子项一行，写明现在几件、提交后几件；其余商品就一格。 */
function Quantities({ product, kind, quantities, disabled, t, tr, onFill }: {
  product: StockItem
  kind: StockAdjustmentKind
  quantities: DraftQuantities | null
  disabled: boolean
  t: Tr
  tr: Tr
  onFill: (setCodeId: string, quantity: number | null) => void
}) {
  const slots = quantitySlotsOf(product)
  return (
    <ul className="store-adjust-slots">
      {slots.map((slot) => {
        const value = quantities?.values[slot.setCodeId] ?? null
        const now = stockText(slot)
        return (
          <li key={slot.setCodeId}>
            {slot.itemNumber ? (
              <span className="store-inventory-product-main">
                <b>{slot.itemNumber}</b>
                <small className="store-inventory-sub">
                  {now === null ? tr('source.none') : t('form.stockNow', { quantity: now })}
                  {now !== null && value ? ` → ${stockAfter(slot, kind, value)}` : ''}
                </small>
              </span>
            ) : null}
            <InputNumber<number>
              aria-label={slot.itemNumber ? t('form.itemQuantity', { item: slot.itemNumber }) : t('form.quantity')}
              min={0}
              max={MAX_QUANTITY}
              disabled={disabled}
              value={value}
              onChange={(next) => onFill(slot.setCodeId, typeof next === 'number' ? round2(next) : null)}
            />
          </li>
        )
      })}
    </ul>
  )
}

/** 照片：选了就传，传好的能点开看大图，都能删。 */
function PhotoPicker({ photos, disabled, t, onAdd, onRemove }: {
  photos: readonly DraftPhoto[]
  disabled: boolean
  t: Tr
  onAdd: (files: File[]) => void
  onRemove: (id: number) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <div className="store-adjust-photos">
      {photos.map(({ id, state, photoUrl }, index) => (
        <span key={id} className="store-adjust-photo">
          {state === 'uploading' ? <LoadingOutlined /> : null}
          {state === 'failed' ? <small>{t('form.photoFailed')}</small> : null}
          {photoUrl ? <Image src={photoUrl} width={72} height={72} alt={t('form.photo', { index: index + 1 })} /> : null}
          <button
            type="button"
            className="store-adjust-photo-remove"
            aria-label={t('form.removePhoto', { index: index + 1 })}
            disabled={disabled}
            onClick={() => onRemove(id)}
          >
            <CloseOutlined aria-hidden="true" />
          </button>
        </span>
      ))}
      {photos.length < MAX_PHOTOS ? (
        <>
          <button type="button" className="store-adjust-photo is-add" disabled={disabled} onClick={() => inputRef.current?.click()}>
            <PlusOutlined aria-hidden="true" />
            {t('form.addPhoto')}
          </button>
          <input
            ref={inputRef}
            type="file"
            hidden
            multiple
            accept="image/jpeg,image/png,image/webp"
            onChange={(event) => {
              onAdd([...(event.target.files ?? [])])
              // 清掉才能把刚删的同一张再选一次。
              event.target.value = ''
            }}
          />
        </>
      ) : null}
    </div>
  )
}
