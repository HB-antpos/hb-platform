import { useCallback, useMemo, useState, type ReactNode } from 'react'

import { useKeyedRequest } from '../../../hooks/useKeyedRequest'
import { useStoreInventoryStores } from '../../../hooks/useStoreInventoryStores'
import { getReceiptStatuses } from '../../../services/storeInventoryService'
import type { ReceiptDocumentType } from '../../../types/storeInventory'
import { openReceiptLabel } from './labels'
import { LinkButton, ReceiptStatusTag } from './parts'
import ReceiptDrawer, { type ReceiptTarget } from './ReceiptDrawer'
import { EmptyCell } from './StockMarks'
import { useStoreInventoryText } from './text'
import UndoReceiptButton from './UndoReceiptButton'

/** 列表里的一张单据。 */
export interface ReceiptRow {
  documentGuid: string
  storeCode?: string
  storeName?: string
}

export interface ReceiptStatusColumn {
  /** 名下一家启用库存的店都没有时为 false：列表要和没有库存功能时完全一样，这一列不出现。 */
  visible: boolean
  /** 入库状态 +「入库」「撤销入库」 */
  renderCell: (row: ReceiptRow) => ReactNode
  /** 核对实收的抽屉，放在页面里任意位置 */
  drawer: ReactNode
}

let loads = 0

/**
 * 进货单列表、仓库订单列表共用的「入库状态」列。
 * 状态不看单据自己的字段：旧系统同步过来的单早就写过「部分入库」，按库存接口返回的为准；
 * 没启用库存的店、还没完成的订单，接口不返回，显示「—」。
 * @param rows 当前页的单据。列表每取一次都要换一个新数组，状态才会跟着重新取。
 * @param active 页面被保活隐藏时传 false，不发请求；切回来时重新取一次（可能刚在库存页入过库）
 * @param onChanged 入库或撤销成功之后，列表要不要跟着做点什么
 */
export function useReceiptStatusColumn(
  documentType: ReceiptDocumentType,
  rows: readonly ReceiptRow[],
  active: boolean,
  onChanged?: (documentGuid: string) => void,
): ReceiptStatusColumn {
  const tr = useStoreInventoryText()
  const { hasEnabledStore, isEnabled } = useStoreInventoryStores()
  const [target, setTarget] = useState<ReceiptTarget | null>(null)

  const guids = useMemo(
    () => rows.filter((row) => isEnabled(row.storeCode)).map((row) => row.documentGuid),
    [isEnabled, rows],
  )
  // 单号没变也要重新取：列表刷新过、或者从别的页面切回来，单据可能改过行，也可能在别处入过库。
  const key = useMemo(() => {
    if (!active || guids.length === 0) return null
    loads += 1
    return String(loads)
  }, [active, guids])
  const { data, error, loading, reload } = useKeyedRequest(key, (signal) => getReceiptStatuses(documentType, guids, signal), true)
  const statuses = useMemo(() => new Map(data?.map((info) => [info.documentGuid.toLowerCase(), info])), [data])

  const handleChanged = useCallback((documentGuid: string) => {
    reload()
    onChanged?.(documentGuid)
  }, [onChanged, reload])

  const renderCell = useCallback((row: ReceiptRow) => {
    if (!isEnabled(row.storeCode)) return <EmptyCell />
    const info = statuses.get(row.documentGuid.toLowerCase())
    if (!info) {
      if (error) return <LinkButton onClick={reload}>{tr('actions.retry')}</LinkButton>
      // 还在取的先空着，取到了没有这张单才是「—」。
      return loading || !data ? null : <EmptyCell />
    }
    return (
      <span className="store-inventory-receipt-status">
        <ReceiptStatusTag status={info.status} tr={tr} />
        {info.canReceive ? (
          <LinkButton onClick={() => setTarget({ documentType, documentGuid: row.documentGuid })}>
            {openReceiptLabel(documentType, info, tr)}
          </LinkButton>
        ) : null}
        {info.canUndo ? (
          <UndoReceiptButton
            documentType={documentType}
            documentGuid={row.documentGuid}
            storeName={row.storeName || row.storeCode || ''}
            onChanged={() => handleChanged(row.documentGuid)}
          />
        ) : null}
      </span>
    )
  }, [data, documentType, error, handleChanged, isEnabled, loading, reload, statuses, tr])

  return {
    visible: hasEnabledStore,
    renderCell,
    drawer: hasEnabledStore ? (
      <ReceiptDrawer
        target={target}
        onClose={() => setTarget(null)}
        onChanged={() => {
          if (target) handleChanged(target.documentGuid)
        }}
      />
    ) : null,
  }
}
