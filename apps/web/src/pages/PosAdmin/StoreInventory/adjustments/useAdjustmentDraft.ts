import { useRef, useState } from 'react'

import { createStockAdjustment, uploadStockPhoto } from '../../../../services/storeStockAdjustmentService'
import type { StockAdjustmentKind, StockAdjustmentReason, StockItem } from '../../../../types/storeInventory'
import type { StockAdjustment } from '../../../../types/storeStockAdjustment'
import { generateRequestGuid } from '../../../Packing/blankCartons'
import { errorCodeOf } from '../logic'
import { ADJUSTMENT_REASONS } from './filters'
import { buildAdjustment, isSameRecord, startQuantities, type AdjustmentDraft, type DraftPhoto } from './logic'
import { useProductLookup, type ProductLookupState } from './useProductLookup'

const EMPTY_DRAFT: AdjustmentDraft = { kind: 'store-use', quantities: null, note: '', photos: [] }

export interface AdjustmentForm {
  lookup: ProductLookupState
  draft: AdjustmentDraft
  setKind: (kind: StockAdjustmentKind) => void
  setReason: (reason: StockAdjustmentReason) => void
  setQuantity: (setCodeId: string, quantity: number | null) => void
  setNote: (note: string) => void
  addPhoto: (photo: Blob) => Promise<void>
  removePhoto: (id: number) => void
  /** 提交找到的这个商品。isEarlier = 记上的其实是上一次提交的那份，和现在填的不一样 */
  submit: (product: StockItem) => Promise<{ adjustments: StockAdjustment[]; isEarlier: boolean }>
}

/**
 * 登记一笔自用、损耗或其它出入库的草稿。
 *
 * 一份草稿一个编号：提交没收到回音时不知道记上了没有，再点一次还用同一个编号，接口认得出来，不会记两笔。
 * 记上了才换新的；编号被上一次占了（上一次其实记上了，又改了商品或类型再提交）也要换，不然怎么点都提交不了。
 */
export function useAdjustmentDraft(storeCode: string): AdjustmentForm {
  const [requestId, setRequestId] = useState(generateRequestGuid)
  const [draft, setDraft] = useState<AdjustmentDraft>(EMPTY_DRAFT)
  const lastPhotoIdRef = useRef(0)
  const lookup = useProductLookup(storeCode, (product, setCodeId) =>
    setDraft((current) => ({ ...current, quantities: startQuantities(current.quantities, product, setCodeId) })))

  const setPhoto = (id: number, change: Partial<DraftPhoto>) => setDraft((current) => ({
    ...current,
    // 传的时候可能已经删掉、或者提交完换了一份草稿：找不到就不管。
    photos: current.photos.map((photo) => (photo.id === id ? { ...photo, ...change } : photo)),
  }))

  return {
    lookup,
    draft,
    // 各类型的原因不一样，换了类型，原来的原因没有了就要重新选。
    setKind: (kind) => setDraft((current) => ({
      ...current,
      kind,
      reason: current.reason && ADJUSTMENT_REASONS[kind].includes(current.reason) ? current.reason : undefined,
    })),
    setReason: (reason) => setDraft((current) => ({ ...current, reason })),
    setQuantity: (setCodeId, quantity) => setDraft((current) => current.quantities
      ? { ...current, quantities: { ...current.quantities, values: { ...current.quantities.values, [setCodeId]: quantity } } }
      : current),
    setNote: (note) => setDraft((current) => ({ ...current, note })),
    addPhoto: async (photo) => {
      lastPhotoIdRef.current += 1
      const id = lastPhotoIdRef.current
      setDraft((current) => ({ ...current, photos: [...current.photos, { id, state: 'uploading' }] }))
      try {
        setPhoto(id, { state: 'done', ...await uploadStockPhoto(storeCode, photo) })
      } catch (error) {
        setPhoto(id, { state: 'failed' })
        throw error
      }
    },
    removePhoto: (id) => setDraft((current) => ({ ...current, photos: current.photos.filter((photo) => photo.id !== id) })),
    submit: async (product) => {
      const input = buildAdjustment(storeCode, requestId, draft, product)
      try {
        const { adjustments } = await createStockAdjustment(input)
        setRequestId(generateRequestGuid())
        // 接着登记下一个多半还是同一种：类型和原因留着，其余清空。
        setDraft(({ kind, reason }) => ({ ...EMPTY_DRAFT, kind, reason }))
        lookup.clear()
        return { adjustments, isEarlier: !isSameRecord(input, adjustments) }
      } catch (error) {
        if (errorCodeOf(error) === 'ADJUSTMENT_CONFLICT') setRequestId(generateRequestGuid())
        throw error
      }
    },
  }
}
