import { DownloadOutlined, SettingOutlined } from '@ant-design/icons'
import { Alert, Button, Empty, message, Select, Skeleton, Tabs } from 'antd'
import { useKeepAliveContext } from 'keepalive-for-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

import PageContainer from '../../../components/PageContainer'
import { useKeyedRequest } from '../../../hooks/useKeyedRequest'
import { useStoreInventoryStores } from '../../../hooks/useStoreInventoryStores'
import { getReceiptSummary, getStockSummary } from '../../../services/storeInventoryService'
import type { ReceiptDocumentType } from '../../../types/storeInventory'
import { formatSydneyIsoDate } from '../../../utils/sydneyDate'
import { useOnReturn } from '../Planogram/useOnReturn'
import AdjustmentsTab from './adjustments/AdjustmentsTab'
import { exportAdjustments } from './adjustments/export'
import { useAdjustmentText } from './adjustments/text'
import { exportReceipts, exportStocks, type ExportStore } from './export'
import { exportForecastCheck } from './forecastCheck/export'
import ForecastTab from './forecastCheck/ForecastTab'
import { useForecastText } from './forecastCheck/text'
import {
  DEFAULT_STOCK_FILTERS,
  formatMoment,
  parseStoreInventorySearch,
  serializeStoreInventoryQuery,
  STORE_INVENTORY_PATH,
  type StoreInventoryQuery,
  type StoreInventoryTab,
} from './logic'
import { LoadErrorAlert, RefreshButton } from './parts'
import ReceiptDrawer, { type ReceiptTarget } from './ReceiptDrawer'
import ReceiptsTab from './ReceiptsTab'
import SettingsDrawer from './SettingsDrawer'
import StocksTab from './StocksTab'
import CountDrawer from './stocktake/CountDrawer'
import { exportCounts } from './stocktake/export'
import StocktakeTab from './stocktake/StocktakeTab'
import { useStocktakeText } from './stocktake/text'
import type { CountTarget } from './stocktake/useCountDetail'
import { useStoreInventoryErrorText, useStoreInventoryText } from './text'

/** 刚启用的店要几分钟才算完，算完之前隔这么久看一次。 */
const CALCULATING_REFRESH_MS = 20_000

function stripQuestionMark(search: string): string {
  return search.startsWith('?') ? search.slice(1) : search
}

/**
 * 分店库存：看各商品的库存和依据，看盘点，给进货单、仓库订单入库或撤销，登记自用和损耗，校验预测准不准。
 * 只列启用了库存的分店；能改库存设置的账号（仓库经理、管理员）一家都没启用时也能进来打开。
 */
export default function StoreInventoryPage() {
  const tr = useStoreInventoryText()
  const errorText = useStoreInventoryErrorText()
  const stocktakeText = useStocktakeText()
  const adjustmentText = useAdjustmentText()
  const forecastText = useForecastText()
  const { active } = useKeepAliveContext()
  const location = useLocation()
  const navigate = useNavigate()
  const inventory = useStoreInventoryStores()

  const [query, setQuery] = useState<StoreInventoryQuery>(() => parseStoreInventorySearch(location.search))
  const serialized = serializeStoreInventoryQuery(query)
  const lastSyncedRef = useRef(stripQuestionMark(location.search))
  // 地址栏 ↔ 页面状态：只在本页激活、地址也确实是本页时同步（保活隐藏时地址属于别的页面）。
  // 地址被外部改了（贴链接、前进后退）以地址为准，否则把当前状态写回去（replace，不堆历史）。
  useEffect(() => {
    if (!active || location.pathname !== STORE_INVENTORY_PATH) return
    const urlSearch = stripQuestionMark(location.search)
    if (urlSearch === serialized) {
      lastSyncedRef.current = urlSearch
      return
    }
    if (urlSearch && urlSearch !== lastSyncedRef.current) {
      lastSyncedRef.current = urlSearch
      setQuery(parseStoreInventorySearch(urlSearch))
      return
    }
    lastSyncedRef.current = serialized
    navigate({ pathname: STORE_INVENTORY_PATH, search: `?${serialized}` }, { replace: true })
  }, [active, location.pathname, location.search, navigate, serialized])
  const updateQuery = useCallback((patch: Partial<StoreInventoryQuery>) => setQuery((current) => ({ ...current, ...patch })), [])

  const { enabledStores, data: settings } = inventory
  const store = enabledStores.find((item) => item.storeCode === query.storeCode) ?? enabledStores[0]
  const today = formatSydneyIsoDate()
  const canManage = settings?.canManage ?? false
  // 「预测校验」只给能管理分店库存的账号看；别人打开带着它的链接，退回「库存」。
  const isTabHidden = settings !== null && !canManage && query.tab === 'forecast'
  useEffect(() => {
    if (isTabHidden) updateQuery({ tab: 'stocks' })
  }, [isTabHidden, updateQuery])

  // 入库、撤销、点刷新、改设置之后加 1：卡片、列表、展开的明细都跟着重新取。
  const [version, setVersion] = useState(0)
  const refresh = useCallback(() => setVersion((value) => value + 1), [])
  // 从别的页面切回来也重新取：可能刚在进货单、仓库订单页里入过库，收银也一直在卖。
  useOnReturn(active, refresh)
  const summaryKey = store ? JSON.stringify([store.storeCode, version]) : null
  const stockSummary = useKeyedRequest(summaryKey, (signal) => getStockSummary(store!.storeCode, signal), active)
  const receiptSummary = useKeyedRequest(
    summaryKey,
    async (signal) => ({ storeCode: store!.storeCode, totals: await getReceiptSummary(store!.storeCode, signal) }),
    active,
  )
  // 换了分店、新的还没取到时，不拿上一家店的数当这家店的。
  const summary = stockSummary.data?.storeCode === store?.storeCode ? stockSummary.data : null
  const receiptTotals = receiptSummary.data?.storeCode === store?.storeCode ? receiptSummary.data?.totals ?? null : null
  const isCalculating = Boolean(summary && !summary.stockDate)
  useEffect(() => {
    if (!active || !isCalculating) return undefined
    const timer = window.setInterval(refresh, CALCULATING_REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [active, isCalculating, refresh])

  const [settingsOpen, setSettingsOpen] = useState(false)
  const [receipt, setReceipt] = useState<ReceiptTarget | null>(null)
  const openReceipt = useCallback(
    (documentType: ReceiptDocumentType, documentGuid: string) => setReceipt({ documentType, documentGuid }),
    [],
  )
  const [count, setCount] = useState<CountTarget | null>(null)
  const openCount = useCallback((countGuid: string) => setCount({ countGuid }), [])
  // 开着单子按了浏览器的后退，可能退到另一家店：单子跟着关掉，不然页面是这家店，抽屉里是那家店的。
  const storeCode = store?.storeCode
  useEffect(() => setCount(null), [storeCode])
  // 不认识的码，能盘点的、能管理分店库存的都能处理。
  const canResolve = canManage || (store?.canCount ?? false)

  const [exporting, setExporting] = useState(false)
  const exportTab = (from: ExportStore): Promise<number> => {
    switch (query.tab) {
      case 'stocks':
        return exportStocks({ store: from, filters: query.stocks, summary, today, tr })
      case 'stocktake':
        return exportCounts({ store: from, filters: query.stocktake, today, t: stocktakeText, tr })
      case 'receipts':
        return exportReceipts({ store: from, filters: query.receipts, today, tr })
      case 'adjustments':
        return exportAdjustments({ store: from, filters: query.adjustments, today, t: adjustmentText, tr })
      case 'forecast':
        return exportForecastCheck({ store: from, filters: query.forecast, today, t: forecastText, tr })
    }
  }
  const handleExport = async () => {
    if (!store) return
    setExporting(true)
    try {
      const rows = await exportTab(store)
      if (rows === 0) message.info(tr('export.empty'))
    } catch (error) {
      const text = errorText(error)
      if (text) message.error(text)
    } finally {
      setExporting(false)
    }
  }

  const storesError = inventory.error ? errorText(inventory.error) : null
  const summaryError = stockSummary.error ?? receiptSummary.error
  const summaryErrorText = summaryError ? errorText(summaryError) : null
  const pendingCount = receiptTotals ? receiptTotals.pendingInvoiceCount + receiptTotals.pendingOrderCount : 0

  return (
    <PageContainer
      compact
      title={tr('title')}
      subtitle={summary?.salesSyncedAt ? tr('asOf', { time: formatMoment(summary.salesSyncedAt, today) }) : undefined}
      extra={(
        <div className="store-inventory-head">
          {store ? (
            <>
              <Select
                className="store-inventory-store"
                aria-label={tr('store')}
                showSearch
                optionFilterProp="label"
                value={store.storeCode}
                options={enabledStores.map((item) => ({ value: item.storeCode, label: `${item.storeCode} ${item.storeName}` }))}
                // 盘点区域是各店自己的，换了店就不能再按上一家的区域筛。
                onChange={(storeCode) => updateQuery({ storeCode, stocktake: { ...query.stocktake, areaGuid: undefined } })}
              />
              <RefreshButton loading={stockSummary.loading} tr={tr} onClick={refresh} />
              <Button icon={<DownloadOutlined />} loading={exporting} onClick={() => void handleExport()}>{tr('export.button')}</Button>
            </>
          ) : null}
          {canManage ? (
            <Button icon={<SettingOutlined />} onClick={() => setSettingsOpen(true)}>{tr('settings.title')}</Button>
          ) : null}
        </div>
      )}
    >
      {storesError ? <LoadErrorAlert message={storesError} tr={tr} onRetry={() => void inventory.reload()} /> : null}
      {!settings && !storesError ? <Skeleton active paragraph={{ rows: 8 }} /> : null}
      {settings && !store ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={settings.canManage ? tr('noStoreForManager') : tr('noStore')}
        />
      ) : null}
      {store ? (
        <div className="store-inventory-stack">
          {summaryErrorText ? <LoadErrorAlert message={summaryErrorText} tr={tr} onRetry={refresh} /> : null}
          {isCalculating ? <Alert type="info" showIcon message={tr('calculating')} /> : null}
          <Tabs
            className="store-inventory-tabs"
            activeKey={query.tab}
            onChange={(tab) => updateQuery({ tab: tab as StoreInventoryTab })}
            items={[
              {
                key: 'stocks',
                label: tr('tabs.stocks'),
                children: (
                  <StocksTab
                    key={store.storeCode}
                    storeCode={store.storeCode}
                    today={today}
                    filters={query.stocks}
                    summary={summary}
                    version={version}
                    active={active && query.tab === 'stocks'}
                    tr={tr}
                    errorText={errorText}
                    onFiltersChange={(stocks) => updateQuery({ stocks })}
                    onOpenReceipt={openReceipt}
                    onOpenCount={openCount}
                  />
                ),
              },
              {
                key: 'stocktake',
                label: tr('tabs.stocktake'),
                children: (
                  <StocktakeTab
                    key={store.storeCode}
                    storeCode={store.storeCode}
                    today={today}
                    filters={query.stocktake}
                    version={version}
                    active={active && query.tab === 'stocktake'}
                    canResolve={canResolve}
                    tr={tr}
                    errorText={errorText}
                    onFiltersChange={(stocktake) => updateQuery({ stocktake })}
                    onOpenCount={openCount}
                    onShowUntracked={() => updateQuery({ tab: 'stocks', stocks: { ...DEFAULT_STOCK_FILTERS, source: 'none' } })}
                    onChanged={refresh}
                  />
                ),
              },
              {
                key: 'receipts',
                label: (
                  <span>
                    {tr('tabs.receipts')}
                    {pendingCount > 0 ? <span className="store-inventory-tab-count">{pendingCount}</span> : null}
                  </span>
                ),
                children: (
                  <ReceiptsTab
                    key={store.storeCode}
                    storeCode={store.storeCode}
                    storeName={store.storeName}
                    today={today}
                    filters={query.receipts}
                    summary={receiptTotals}
                    version={version}
                    active={active && query.tab === 'receipts'}
                    tr={tr}
                    errorText={errorText}
                    onFiltersChange={(receipts) => updateQuery({ receipts })}
                    onOpenReceipt={openReceipt}
                    onChanged={refresh}
                  />
                ),
              },
              {
                key: 'adjustments',
                label: tr('tabs.adjustments'),
                children: (
                  <AdjustmentsTab
                    key={store.storeCode}
                    store={store}
                    hasManyStores={enabledStores.length > 1}
                    today={today}
                    filters={query.adjustments}
                    version={version}
                    active={active && query.tab === 'adjustments'}
                    tr={tr}
                    errorText={errorText}
                    onFiltersChange={(adjustments) => updateQuery({ adjustments })}
                    onChanged={refresh}
                  />
                ),
              },
              ...(canManage ? [{
                key: 'forecast',
                label: tr('tabs.forecast'),
                children: (
                  <ForecastTab
                    key={store.storeCode}
                    storeCode={store.storeCode}
                    today={today}
                    filters={query.forecast}
                    version={version}
                    active={active && query.tab === 'forecast'}
                    tr={tr}
                    errorText={errorText}
                    onFiltersChange={(forecast) => updateQuery({ forecast })}
                    onOpenCount={openCount}
                  />
                ),
              }] : []),
            ]}
          />
        </div>
      ) : null}
      <ReceiptDrawer target={receipt} onClose={() => setReceipt(null)} onChanged={refresh} />
      <CountDrawer target={count} store={store} canResolve={canResolve} onClose={() => setCount(null)} onChanged={refresh} />
      {settings?.canManage ? (
        <SettingsDrawer
          open={settingsOpen && active}
          stores={settings.stores}
          today={today}
          tr={tr}
          errorText={errorText}
          onClose={() => setSettingsOpen(false)}
          onSaved={async () => {
            await inventory.reload()
            refresh()
          }}
        />
      ) : null}
    </PageContainer>
  )
}
