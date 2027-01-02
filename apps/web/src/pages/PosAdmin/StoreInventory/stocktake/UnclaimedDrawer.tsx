import { Drawer, Empty, Pagination, Segmented, Skeleton } from 'antd'
import { useState } from 'react'

import { useIsMobile } from '../../../../hooks/useIsMobile'
import { getStocktakeUnclaimed } from '../../../../services/storeStocktakeService'
import type { StocktakeUnclaimedStatus } from '../../../../types/storeStocktake'
import { LoadErrorAlert } from '../parts'
import { paginationOf } from '../tabParts'
import type { Tr } from '../text'
import { usePagedRequest } from '../usePagedRequest'
import { UNCLAIMED_STATUSES, unclaimedStatusLabel } from './logic'
import { useStocktakeText } from './text'
import UnclaimedList from './UnclaimedList'

/** 全店盘点时扫到、系统不认识的码。打开时先看待认领的。 */
export default function UnclaimedDrawer({ open, storeCode, canResolve, today, version, tr, errorText, onClose, onChanged }: {
  open: boolean
  storeCode: string
  canResolve: boolean
  today: string
  version: number
  tr: Tr
  errorText: (error: unknown) => string | null
  onClose: () => void
  onChanged: () => void
}) {
  const t = useStocktakeText()
  const isMobile = useIsMobile()
  const [status, setStatus] = useState<StocktakeUnclaimedStatus>('pending')
  const filterKey = JSON.stringify([storeCode, status])
  const list = usePagedRequest(
    filterKey,
    version,
    // 带上是哪一组的：换了一组、新的还没取到时，不拿上一组的充数。
    async (paging, signal) => ({ filterKey, ...await getStocktakeUnclaimed({ storeCode, status, ...paging }, signal) }),
    open,
  )
  const loadError = list.error ? errorText(list.error) : null
  const page = list.data?.filterKey === filterKey ? list.data : null

  return (
    <Drawer
      className="store-inventory-drawer"
      open={open}
      width={isMobile ? '100%' : 640}
      title={t('unclaimed.title')}
      onClose={onClose}
      afterOpenChange={(opened) => {
        if (!opened) setStatus('pending')
      }}
    >
      <div className="store-inventory-stack">
        <p className="store-inventory-hint">{t('unclaimed.hint')}</p>
        <Segmented<StocktakeUnclaimedStatus>
          className="store-stocktake-groups"
          aria-label={t('counts.columns.status')}
          value={status}
          options={UNCLAIMED_STATUSES.map((value) => ({ value, label: unclaimedStatusLabel(value, t) }))}
          onChange={setStatus}
        />
        {loadError ? <LoadErrorAlert message={loadError} tr={tr} onRetry={list.reload} /> : null}
        {!page && !loadError ? <Skeleton active paragraph={{ rows: 6 }} /> : null}
        {page && page.items.length === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('unclaimed.empty')} /> : null}
        {page && page.items.length > 0 ? (
          <UnclaimedList
            items={page.items}
            storeCode={storeCode}
            canResolve={canResolve}
            today={today}
            tr={tr}
            errorText={errorText}
            onChanged={onChanged}
          />
        ) : null}
        {page && page.total > list.pageSize ? <Pagination {...paginationOf(list, tr)} size="small" /> : null}
      </div>
    </Drawer>
  )
}
