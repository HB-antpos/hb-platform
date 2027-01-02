import { Alert, Button } from 'antd'
import { useEffect, useState } from 'react'

import type { StocktakeOverview } from '../../../../types/storeStocktake'
import { formatQuantity, formatSigned, percentOf } from '../logic'
import { KpiTile, LoadErrorAlert } from '../parts'
import type { Tr } from '../text'
import AreaPanel from './AreaPanel'
import CountList from './CountList'
import type { StocktakeFilters } from './filters'
import { areaNames, OVERDUE_DAYS } from './logic'
import { useStocktakeText } from './text'
import ThresholdsButton from './ThresholdsButton'
import UnclaimedDrawer from './UnclaimedDrawer'
import { useStocktake } from './useStocktake'
import './stocktake.css'

/** 一行放不下的名单：省略，鼠标停上去看全部。 */
function NameList({ text }: { text: string }) {
  return <span className="store-stocktake-names" title={text}>{text}</span>
}

function Kpis({ overview, t }: { overview: StocktakeOverview | null; t: Tr }) {
  const names = areaNames(overview?.areas ?? [])
  const list = (items: string[]) => items.join(t('separator'))
  const overdueNote = [
    list(names.overdue),
    names.never.length > 0 ? t('kpi.never', { names: list(names.never) }) : '',
  ].filter(Boolean).join(' · ')
  // 在售商品 = 有库存数据的 + 卖过但没有库存数据的。
  const share = overview && percentOf(overview.countedProductCount, overview.productCount + overview.untrackedProductCount)
  const net = overview ? overview.overQuantityThisMonth - overview.shortQuantityThisMonth : 0

  return (
    <div className="store-inventory-kpis">
      <KpiTile
        label={t('kpi.areas')}
        value={overview && (
          <>
            {formatQuantity(overview.countedAreaCountThisMonth)}
            <small className="store-stocktake-of"> / {formatQuantity(overview.areaCount)}</small>
          </>
        )}
        note={overview?.areaCount === 0
          ? t('kpi.noAreas')
          : names.counting.length > 0 ? <NameList text={t('kpi.counting', { names: list(names.counting) })} /> : null}
      />
      <KpiTile
        label={t('kpi.products')}
        value={overview && formatQuantity(overview.countedProductCount)}
        note={share ? t('kpi.share', { percent: share }) : null}
      />
      <KpiTile
        label={t('kpi.overdue', { days: OVERDUE_DAYS })}
        value={overview && formatQuantity(overview.overdueAreaCount)}
        note={overdueNote ? <NameList text={overdueNote} /> : null}
        tone={overview?.overdueAreaCount ? 'warning' : undefined}
      />
      <KpiTile
        label={t('kpi.difference')}
        value={overview && t('kpi.pieces', { quantity: formatSigned(net) })}
        note={overview
          ? t('kpi.overAndShort', {
            over: formatQuantity(overview.overQuantityThisMonth),
            short: formatQuantity(overview.shortQuantityThisMonth),
          })
          : null}
      />
    </div>
  )
}

/** 「盘点」页签：盘到哪了、差了多少。数量在员工 App 里录，这里只看和管理。 */
export default function StocktakeTab({
  storeCode,
  today,
  filters,
  version,
  active,
  canResolve,
  tr,
  errorText,
  onFiltersChange,
  onOpenCount,
  onShowUntracked,
  onChanged,
}: {
  storeCode: string
  today: string
  filters: StocktakeFilters
  version: number
  active: boolean
  /** 能不能处理不认识的码：能盘点的、能管理分店库存的 */
  canResolve: boolean
  tr: Tr
  errorText: (error: unknown) => string | null
  onFiltersChange: (filters: StocktakeFilters) => void
  onOpenCount: (countGuid: string) => void
  /** 去「库存」页签看没有库存数据的商品 */
  onShowUntracked: () => void
  onChanged: () => void
}) {
  const t = useStocktakeText()
  const { overview: request, counts } = useStocktake({ storeCode, today, filters, version, active })
  const overview = request.data
  const loadError = request.error ?? counts.error
  const loadErrorText = loadError ? errorText(loadError) : null
  const [unclaimedOpen, setUnclaimedOpen] = useState(false)

  const selectedArea = overview?.areas.find((area) => area.areaGuid === filters.areaGuid)
  // 选中的区域已经没有了（刚删掉、或者是以前存下的链接）：放开筛选，不然右边一直是空的，又看不出为什么。
  const isAreaGone = Boolean(overview && filters.areaGuid && !selectedArea)
  useEffect(() => {
    if (isAreaGone) onFiltersChange({ ...filters, areaGuid: undefined })
  }, [filters, isAreaGone, onFiltersChange])

  return (
    <div className="store-inventory-stack">
      <div className="store-tab-line">
        <p className="store-inventory-hint">{t('hint')}</p>
        {overview?.canEditThresholds ? (
          <ThresholdsButton storeCode={storeCode} active={active} tr={tr} errorText={errorText} />
        ) : null}
      </div>

      {loadErrorText ? (
        <LoadErrorAlert
          message={loadErrorText}
          tr={tr}
          onRetry={() => {
            request.reload()
            counts.reload()
          }}
        />
      ) : null}
      {overview && overview.pendingUnclaimedCount + overview.untrackedProductCount > 0 ? (
        <div className="store-stocktake-notices">
          {overview.pendingUnclaimedCount > 0 ? (
            <Alert
              type="warning"
              showIcon
              message={t('unclaimed.notice', { count: overview.pendingUnclaimedCount })}
              action={<Button size="small" onClick={() => setUnclaimedOpen(true)}>{t('unclaimed.open')}</Button>}
            />
          ) : null}
          {overview.untrackedProductCount > 0 ? (
            <Alert
              type="info"
              showIcon
              message={t('untracked.notice', { count: overview.untrackedProductCount })}
              action={<Button size="small" onClick={onShowUntracked}>{t('untracked.open')}</Button>}
            />
          ) : null}
        </div>
      ) : null}

      <Kpis overview={overview} t={t} />

      <div className="store-tab-columns">
        <AreaPanel
          storeCode={storeCode}
          areas={overview?.areas}
          loading={request.loading}
          canEdit={overview?.canEditAreas ?? false}
          selected={filters.areaGuid}
          today={today}
          active={active}
          tr={tr}
          errorText={errorText}
          onSelect={(areaGuid) => onFiltersChange({ ...filters, areaGuid })}
          onChanged={onChanged}
        />
        <CountList
          list={counts}
          filters={filters}
          areaName={selectedArea?.name}
          today={today}
          tr={tr}
          onFiltersChange={onFiltersChange}
          onOpen={onOpenCount}
        />
      </div>

      <UnclaimedDrawer
        open={unclaimedOpen && active}
        storeCode={storeCode}
        canResolve={canResolve}
        today={today}
        version={version}
        tr={tr}
        errorText={errorText}
        onClose={() => setUnclaimedOpen(false)}
        onChanged={onChanged}
      />
    </div>
  )
}
