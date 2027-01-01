import { useMemo, useState } from 'react'

import { useKeyedRequest } from '../../../hooks/useKeyedRequest'
import { getReceiptDetail, receiveReceipt } from '../../../services/storeInventoryService'
import type { ReceiptDetail, ReceiptDocumentType, ReceiptOutcome } from '../../../types/storeInventory'
import { buildReceiveLines, draftOf, isChangedElsewhere, type EditedDraft, type ReceiveDraft } from './logic'

export interface ReceiptTarget {
  documentType: ReceiptDocumentType
  documentGuid: string
}

export interface ReceiveForm {
  /** 换了一张单，新的取到之前是空的，不显示上一张的 */
  detail: ReceiptDetail | null
  error: unknown
  loading: boolean
  reload: () => void
  draft: ReceiveDraft
  fill: (patch: ReceiveDraft) => void
  submit: (detail: ReceiptDetail) => Promise<ReceiptOutcome>
}

/**
 * 核对一张单据的实收：取明细、记住填过的数、带着核对时的那一版去入库。
 * @param target 为空 = 没打开
 * @param onChangedElsewhere 提交时发现单据在别处变过：这份明细自己会重新取，外面的列表也要换成新的
 */
export function useReceiveDraft(target: ReceiptTarget | null, onChangedElsewhere: () => void): ReceiveForm {
  // 每打开一次算一次：上次打开之后，单据可能改过、也可能别人已经入过库，要重新取。关上之后留着，收起的动画里内容不会先空掉。
  const [opened, setOpened] = useState<{ target: ReceiptTarget; times: number } | null>(null)
  if (target && target !== opened?.target) setOpened({ target, times: (opened?.times ?? 0) + 1 })

  const key = opened ? JSON.stringify([opened.target.documentType, opened.target.documentGuid, opened.times]) : null
  const { data, error, loading, reload } = useKeyedRequest(
    key,
    async (signal) => ({ key, detail: await getReceiptDetail(opened!.target.documentType, opened!.target.documentGuid, signal) }),
    true,
  )
  const detail = data?.key === key ? data?.detail ?? null : null

  // 填过的数只在这一次打开里有效：关上再打开，从单据上的数重新开始。
  const [edited, setEdited] = useState<(EditedDraft & { key: string | null }) | null>(null)
  const draft = useMemo(() => (detail ? draftOf(detail, edited?.key === key ? edited : null) : {}), [detail, edited, key])
  const fill = (patch: ReceiveDraft) => {
    if (!detail) return
    setEdited((current) => ({ key, detail, draft: { ...draftOf(detail, current?.key === key ? current : null), ...patch } }))
  }

  const submit = async (checked: ReceiptDetail) => {
    const { documentType, documentGuid } = checked.document
    try {
      // 没改过的行不交、由接口按单据入，所以要带上核对的是哪一版：单据变过就不入，免得入进去的不是页面上的数。
      return await receiveReceipt(documentType, documentGuid, checked.version, buildReceiveLines(checked, draft))
    } catch (submitError) {
      if (isChangedElsewhere(submitError)) {
        reload()
        onChangedElsewhere()
      }
      throw submitError
    }
  }

  return { detail, error, loading, reload, draft, fill, submit }
}
