import { DownloadOutlined } from '@ant-design/icons'
import { Alert, Button, Checkbox, Drawer, Input, message, Popconfirm, Skeleton } from 'antd'
import { useKeepAliveContext } from 'keepalive-for-react'
import { useState } from 'react'

import { useIsMobile } from '../../../../hooks/useIsMobile'
import type { StocktakeCountDetail, StocktakeCountSummary } from '../../../../types/storeStocktake'
import type { StoreInventorySetting } from '../../../../types/storeInventory'
import { formatSydneyIsoDate } from '../../../../utils/sydneyDate'
import { useOnReturn } from '../../Planogram/useOnReturn'
import { momentLabel } from '../labels'
import { formatQuantity, formatSigned } from '../logic'
import { LoadErrorAlert } from '../parts'
import { useStoreInventoryErrorText, useStoreInventoryText, type Tr } from '../text'
import CountLines from './CountLines'
import { CountStatusTag } from './CountList'
import { exportCountDetail } from './export'
import { countAreaLabel } from './logic'
import { useStocktakeText } from './text'
import UnclaimedList from './UnclaimedList'
import { useCountDetail, type CountTarget } from './useCountDetail'
import './stocktake.css'

const MAX_REASON_LENGTH = 200

/** 一张盘点单：谁什么时候盘的、合计、每个商品差多少、扫到的不认识的码。能盘点的人可以作废它。 */
export default function CountDrawer({ target, store, canResolve, onClose, onChanged }: {
  /** 为空 = 关着 */
  target: CountTarget | null
  store: StoreInventorySetting | undefined
  /** 能不能处理不认识的码 */
  canResolve: boolean
  onClose: () => void
  /** 作废了、认领了，或者发现单子在别处变过：外面的列表、数字卡、库存都要跟着换成新的 */
  onChanged: () => void
}) {
  const t = useStocktakeText()
  const tr = useStoreInventoryText()
  const errorText = useStoreInventoryErrorText()
  const isMobile = useIsMobile()
  const { active } = useKeepAliveContext()
  const today = formatSydneyIsoDate()
  const { detail, error, reload, voidCount } = useCountDetail(target, onChanged)
  // 页面切走时抽屉跟着收起，切回来又打开：离开这会儿差异可能变了，也要重新取。
  useOnReturn(active, () => {
    if (target) reload()
  })
  const loadError = error ? errorText(error) : null
  const [onlyLarge, setOnlyLarge] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [voiding, setVoiding] = useState(false)

  const handleExport = async (shown: StocktakeCountDetail) => {
    if (!store) return
    setExporting(true)
    try {
      const rows = await exportCountDetail({ store, detail: shown, onlyLarge, today, t, tr })
      if (rows === 0) message.info(tr('export.empty'))
    } catch (exportError) {
      const text = errorText(exportError)
      if (text) message.error(text)
    } finally {
      setExporting(false)
    }
  }

  return (
    <Drawer
      className="store-inventory-drawer"
      // 抽屉挂在页面外面，所在的页面被切走时要跟着收起来。
      open={target !== null && active}
      width={isMobile ? '100%' : 'min(1120px, 92vw)'}
      title={detail ? (
        <span className="store-inventory-drawer-title">
          {countAreaLabel(detail.count, tr)} · {momentLabel(detail.count.startedAt, today, tr)}
          <CountStatusTag status={detail.count.status} t={t} />
          {detail.count.totals ? <small className="store-stocktake-order">{t('detail.largestFirst')}</small> : null}
        </span>
      ) : t('detail.title')}
      // 作废还没回来时关不掉：关掉又打开别的单，回来时关掉的就是别的单了。
      onClose={voiding ? undefined : onClose}
      afterOpenChange={(open) => {
        if (!open) setOnlyLarge(false)
      }}
    >
      {loadError ? <LoadErrorAlert message={loadError} tr={tr} onRetry={reload} /> : null}
      {!detail && !loadError ? <Skeleton active paragraph={{ rows: 8 }} /> : null}
      {detail ? (
        <div className="store-inventory-stack">
          <CountFacts count={detail.count} today={today} t={t} tr={tr} />
          <div className="store-tab-line">
            <CountTotals count={detail.count} t={t} />
            <span className="store-stocktake-tools">
              {detail.count.totals ? (
                <Checkbox checked={onlyLarge} onChange={(event) => setOnlyLarge(event.target.checked)}>{t('detail.onlyLarge')}</Checkbox>
              ) : null}
              <Button size="small" icon={<DownloadOutlined />} loading={exporting} onClick={() => void handleExport(detail)}>
                {tr('export.button')}
              </Button>
              {store?.canCount && detail.count.status !== 'voided' ? (
                <VoidButton
                  count={detail.count}
                  t={t}
                  tr={tr}
                  onVoid={async (reason) => {
                    setVoiding(true)
                    try {
                      await voidCount(detail, reason)
                      message.success(t('void.done', { area: countAreaLabel(detail.count, tr) }))
                      onClose()
                      onChanged()
                    } catch (voidError) {
                      const text = errorText(voidError)
                      if (text) message.error(text)
                    } finally {
                      setVoiding(false)
                    }
                  }}
                />
              ) : null}
            </span>
          </div>
          {detail.count.totals ? null : (
            <Alert
              type="info"
              showIcon
              message={detail.count.status === 'voided' ? t('detail.voidedOpenHint') : t('detail.openHint')}
            />
          )}
          {detail.count.totals && detail.count.status === 'voided' ? (
            <Alert type="warning" showIcon message={t('detail.voidedHint')} />
          ) : null}
          <CountLines
            detail={detail}
            onlyLarge={onlyLarge}
            today={today}
            compact={isMobile}
            t={t}
            tr={tr}
          />
          {detail.unclaimed.length > 0 ? (
            <section className="store-stocktake-codes-section">
              <h3>{t('unclaimed.title')}</h3>
              <p className="store-inventory-hint">{t('unclaimed.hint')}</p>
              <UnclaimedList
                items={detail.unclaimed}
                storeCode={detail.count.storeCode}
                canResolve={canResolve}
                today={today}
                tr={tr}
                errorText={errorText}
                onChanged={() => {
                  reload()
                  onChanged()
                }}
              />
            </section>
          ) : null}
        </div>
      ) : null}
    </Drawer>
  )
}

/** 谁什么时候开始、提交、作废。 */
function CountFacts({ count, today, t, tr }: { count: StocktakeCountSummary; today: string; t: Tr; tr: Tr }) {
  const { startedAt, counterName, submittedAt, submittedByName, voidedAt, voidedByName, voidReason } = count
  const facts = (time: string, name: string | undefined) => ({ time: momentLabel(time, today, tr), name: name || tr('system') })
  return (
    <p className="store-inventory-hint">
      {[
        t('detail.started', facts(startedAt, counterName)),
        submittedAt && t('detail.submitted', facts(submittedAt, submittedByName)),
        voidedAt && (voidReason
          ? t('detail.voidedFor', { ...facts(voidedAt, voidedByName), reason: voidReason })
          : t('detail.voided', facts(voidedAt, voidedByName))),
      ].filter(Boolean).join(' · ')}
    </p>
  )
}

/** 合计：商品、一致、盘盈、盘亏……；没提交的只知道盘了几个商品。 */
function CountTotals({ count: { lineCount, totals }, t }: { count: StocktakeCountSummary; t: Tr }) {
  const pieces = (count: number, quantity: number) =>
    `${formatQuantity(count)}${quantity === 0 ? '' : t('counts.pieces', { quantity: formatSigned(quantity) })}`
  return (
    <ul className="store-tab-facts">
      <li>{t('detail.products')}<b>{formatQuantity(lineCount)}</b></li>
      {totals ? (
        <>
          <li>{t('detail.matched')}<b>{formatQuantity(totals.matchedCount)}</b></li>
          <li className="is-over">{t('detail.over')}<b>{pieces(totals.overCount, totals.overQuantity)}</b></li>
          <li className="is-short">{t('detail.short')}<b>{pieces(totals.shortCount, -totals.shortQuantity)}</b></li>
          {totals.noDataCount > 0 ? <li>{t('detail.noData')}<b>{formatQuantity(totals.noDataCount)}</b></li> : null}
          <li className={totals.largeCount > 0 ? 'is-large' : undefined}>{t('detail.large')}<b>{formatQuantity(totals.largeCount)}</b></li>
        </>
      ) : null}
    </ul>
  )
}

/** 「作废」：点开先说清楚会怎样，原因可以不填，确认后才作废。 */
function VoidButton({ count, t, tr, onVoid }: {
  count: StocktakeCountSummary
  t: Tr
  tr: Tr
  onVoid: (reason: string) => Promise<void>
}) {
  const [reason, setReason] = useState('')
  return (
    <Popconfirm
      title={t('void.title')}
      placement="bottomRight"
      okText={t('void.button')}
      okButtonProps={{ danger: true }}
      cancelText={tr('actions.cancel')}
      onConfirm={() => onVoid(reason)}
      description={(
        <div className="store-inventory-undo">
          <p>{count.status === 'submitted' ? t('void.submitted') : t('void.open', { count: count.lineCount })}</p>
          <Input
            size="small"
            aria-label={t('void.reason')}
            placeholder={t('void.reason')}
            maxLength={MAX_REASON_LENGTH}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </div>
      )}
    >
      <Button size="small" danger>{t('void.button')}</Button>
    </Popconfirm>
  )
}
