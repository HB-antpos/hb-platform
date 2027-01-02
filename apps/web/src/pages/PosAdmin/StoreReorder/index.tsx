import { DownloadOutlined, ReloadOutlined } from '@ant-design/icons'
import { Alert, Button, Empty, message, Modal, Select, Skeleton } from 'antd'
import { useKeepAliveContext } from 'keepalive-for-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

import PageContainer from '../../../components/PageContainer'
import { useKeyedRequest } from '../../../hooks/useKeyedRequest'
import {
  getReorderItems,
  getReorderOverview,
  getReorderStores,
  getReorderThresholds,
  refreshReorder,
} from '../../../services/storeReorderService'
import { formatMoment, formatQuantity, isSameDay } from '../StoreInventory/logic'
import { useStoreInventoryText } from '../StoreInventory/stockText'
import { useOnReturn } from '../Planogram/useOnReturn'
import ExclusionsDrawer from './ExclusionsDrawer'
import { exportReorderItems } from './export'
import InnerDrawer from './InnerDrawer'
import InnerMismatchDrawer from './InnerMismatchDrawer'
import {
  groupSuppliers,
  isStale,
  isStillRunning,
  parseStoreReorderSearch,
  pickSupplier,
  serializeStoreReorderQuery,
  STORE_REORDER_PATH,
  type QuantityEdits,
  type StoreReorderQuery,
} from './logic'
import { LoadErrorAlert } from './parts'
import SupplierList from './SupplierList'
import SupplierPanel from './SupplierPanel'
import { useStoreReorderErrorText, useStoreReorderText } from './text'

const NO_EDITS: QuantityEdits = {}

/** 改过的订货数量是对着某一版计算改的：换了分店、重算过之后就作废。 */
interface EditState {
  storeCode: string
  calculatedAt: string
  quantities: QuantityEdits
}

function stripQuestionMark(search: string): string {
  return search.startsWith('?') ? search.slice(1) : search
}

/**
 * 供应商订货推荐：每天早上按各店的库存和销量算一遍，列出每家供应商该订什么、订多少。
 * 左边选供应商，右边是推荐表（可以改数量、复制订货清单、标记已下单或加进购物车）和「别的店好卖、本店没有」。
 * 只列启用了库存的分店；订货参数、门槛、排除、最小订货量只有总部能改。
 */
export default function StoreReorderPage() {
  const tr = useStoreReorderText()
  const errorText = useStoreReorderErrorText()
  const stockTr = useStoreInventoryText()
  const { active } = useKeepAliveContext()
  const location = useLocation()
  const navigate = useNavigate()

  const [query, setQuery] = useState<StoreReorderQuery>(() => parseStoreReorderSearch(location.search))
  const serialized = serializeStoreReorderQuery(query)
  const lastSyncedRef = useRef(stripQuestionMark(location.search))
  // 地址栏 ↔ 页面状态：只在本页激活、地址也确实是本页时同步（保活隐藏时地址属于别的页面）。
  // 地址被外部改了（贴链接、前进后退）以地址为准，否则把当前状态写回去（replace，不堆历史）。
  useEffect(() => {
    if (!active || location.pathname !== STORE_REORDER_PATH) return
    const urlSearch = stripQuestionMark(location.search)
    if (urlSearch === serialized) {
      lastSyncedRef.current = urlSearch
      return
    }
    if (urlSearch && urlSearch !== lastSyncedRef.current) {
      lastSyncedRef.current = urlSearch
      setQuery(parseStoreReorderSearch(urlSearch))
      return
    }
    lastSyncedRef.current = serialized
    navigate({ pathname: STORE_REORDER_PATH, search: `?${serialized}` }, { replace: true })
  }, [active, location.pathname, location.search, navigate, serialized])
  const updateQuery = useCallback((patch: Partial<StoreReorderQuery>) => setQuery((current) => ({ ...current, ...patch })), [])

  const storesRequest = useKeyedRequest('stores', (signal) => getReorderStores(signal), active)
  const enabledStores = useMemo(() => (storesRequest.data?.stores ?? []).filter((item) => item.isEnabled), [storesRequest.data])
  const store = enabledStores.find((item) => item.storeCode === query.storeCode) ?? enabledStores[0]
  const storeCode = store?.storeCode

  // 重新计算、下单、加入 / 不要、改参数之后加 1：总览和各块都跟着重新取。
  const [version, setVersion] = useState(0)
  const refresh = useCallback(() => setVersion((value) => value + 1), [])
  // 从别的页面切回来也重新取：可能刚入过库、刚提交过订货单。
  useOnReturn(active, refresh)
  const overviewRequest = useKeyedRequest(
    storeCode ? JSON.stringify([storeCode, version]) : null,
    (signal) => getReorderOverview(storeCode!, signal),
    active,
  )
  // 换了分店、新的还没取到时，不拿上一家店的数当这家店的。
  const overview = overviewRequest.data?.storeCode === storeCode ? overviewRequest.data : null
  const thresholdsRequest = useKeyedRequest(storeCode ? `thresholds:${version}` : null, (signal) => getReorderThresholds(signal), active)

  const groups = useMemo(() => groupSuppliers(overview?.suppliers ?? []), [overview])
  const supplier = pickSupplier(groups, query.supplierCode)
  // 没点过供应商时默认看最紧的那一家。看上了就记进地址里：不然标记已下单、重新计算之后排序一变，
  // 右边会自己跳到另一家，「标记已下单」的按钮还在原来的位置。
  const pickedCode = supplier?.supplierCode
  useEffect(() => {
    if (pickedCode && pickedCode !== query.supplierCode) updateQuery({ supplierCode: pickedCode })
  }, [pickedCode, query.supplierCode, updateQuery])

  const [editState, setEditState] = useState<EditState | null>(null)
  const calculatedAt = overview?.calculatedAt ?? ''
  const edits = editState && editState.storeCode === storeCode && editState.calculatedAt === calculatedAt
    ? editState.quantities
    : NO_EDITS
  const handleEdit = useCallback((productCode: string, quantity: number) => {
    if (!storeCode) return
    setEditState((current) => ({
      storeCode,
      calculatedAt,
      quantities: {
        ...(current && current.storeCode === storeCode && current.calculatedAt === calculatedAt ? current.quantities : NO_EDITS),
        [productCode]: quantity,
      },
    }))
  }, [calculatedAt, storeCode])
  const resetEdits = useCallback((productCodes: readonly string[]) => {
    setEditState((current) => {
      if (!current) return current
      const quantities = { ...current.quantities }
      for (const productCode of productCodes) delete quantities[productCode]
      return { ...current, quantities }
    })
  }, [])

  const [recalculating, setRecalculating] = useState(false)
  const recalculate = async () => {
    if (!storeCode) return
    setRecalculating(true)
    try {
      await refreshReorder(storeCode)
      message.success(tr('recalc.done'))
    } catch (error) {
      // 算得久、网关先断开了：后台不跟着这次请求取消，还在接着算，过一会儿再看。
      if (isStillRunning(error)) message.info(tr('recalc.stillRunning'))
      else {
        const text = errorText(error)
        // 别人刚算过：不算出错，下面重新取一次就是新的。
        if (text) (isStale(error) ? message.info : message.error)(text)
      }
    } finally {
      refresh()
      setRecalculating(false)
    }
  }
  const handleRecalculate = () => {
    if (Object.keys(edits).length === 0) {
      void recalculate()
      return
    }
    // 建议量会变，改过的数量是对着旧的改的：先说一声。
    Modal.confirm({
      title: tr('recalc.confirmTitle'),
      content: tr('recalc.confirmHint'),
      okText: tr('recalc.action'),
      cancelText: tr('actions.cancel'),
      onOk: () => recalculate(),
    })
  }

  const [exporting, setExporting] = useState(false)
  const exportAll = async () => {
    if (!overview) return
    setExporting(true)
    try {
      const page = await getReorderItems(overview.storeCode, undefined)
      const count = await exportReorderItems({
        store: overview,
        suppliers: overview.suppliers,
        items: page.items,
        edits,
        calculatedAt: overview.calculatedAt,
        today: overview.today,
        canSeeCost: overview.canSeeCost,
        tr,
        stockTr,
      })
      if (count === 0) message.info(tr('export.empty'))
    } catch (error) {
      const text = errorText(error)
      if (text) message.error(text)
    } finally {
      setExporting(false)
    }
  }

  const [innerProduct, setInnerProduct] = useState<string | null>(null)
  const [mismatchOpen, setMismatchOpen] = useState(false)
  const [exclusionsOpen, setExclusionsOpen] = useState(false)

  const storesError = storesRequest.error ? errorText(storesRequest.error) : null
  const overviewError = overviewRequest.error ? errorText(overviewRequest.error) : null
  const canManage = Boolean(overview?.canManage)
  const supplierCount = overview?.suppliers.length ?? 0

  const subtitle = () => {
    if (!overview) return undefined
    if (!overview.calculatedAt) return tr('neverCalculated')
    const time = formatMoment(overview.calculatedAt, overview.today)
    return [
      isSameDay(overview.calculatedAt, overview.today) ? tr('updatedToday', { time }) : tr('updatedAt', { time }),
      tr('supplierCount', { count: supplierCount, total: formatQuantity(supplierCount) }),
      tr('opportunityCount', { count: overview.opportunityCount, total: formatQuantity(overview.opportunityCount) }),
    ].join(' · ')
  }

  return (
    <PageContainer
      compact
      title={tr('title')}
      subtitle={subtitle()}
      extra={store ? (
        <div className="store-reorder-head">
          <Select
            className="store-reorder-store"
            aria-label={tr('store')}
            showSearch
            optionFilterProp="label"
            value={store.storeCode}
            options={enabledStores.map((item) => ({ value: item.storeCode, label: `${item.storeCode} ${item.storeName}` }))}
            // 换分店：供应商回到那家店的第一家，状态筛选留着。
            onChange={(next) => updateQuery({ storeCode: next, supplierCode: undefined })}
          />
          <Button icon={<ReloadOutlined />} loading={recalculating} onClick={handleRecalculate}>{tr('recalc.action')}</Button>
          <Button icon={<DownloadOutlined />} loading={exporting} disabled={!overview} onClick={() => void exportAll()}>
            {tr('export.all')}
          </Button>
          <Button onClick={() => setExclusionsOpen(true)}>{tr('exclusions.title')}</Button>
          {canManage ? <Button onClick={() => setMismatchOpen(true)}>{tr('mismatch.title')}</Button> : null}
        </div>
      ) : undefined}
    >
      {storesError ? <LoadErrorAlert message={storesError} tr={tr} onRetry={storesRequest.reload} /> : null}
      {!storesRequest.data && !storesError ? <Skeleton active paragraph={{ rows: 8 }} /> : null}
      {storesRequest.data && !store ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={tr('noStore')} /> : null}
      {store ? (
        <div className="store-reorder-stack">
          {overviewError ? <LoadErrorAlert message={overviewError} tr={tr} onRetry={refresh} /> : null}
          {overview?.lastError ? (
            <Alert
              type="warning"
              showIcon
              message={overview.lastError === 'timeout' ? tr('lastFailed.timeout') : tr('lastFailed.error')}
              description={overview.lastFailedAt
                ? tr('lastFailed.at', { time: formatMoment(overview.lastFailedAt, overview.today) })
                : undefined}
            />
          ) : null}
          {overview && overview.runDate && overview.runDate !== overview.today
            ? <Alert type="info" showIcon message={tr('notToday')} />
            : null}
          {!overview && !overviewError ? <Skeleton active paragraph={{ rows: 8 }} /> : null}
          {overview && !supplier ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={overview.calculatedAt ? tr('nothingToOrder') : tr('neverCalculatedHint')}
            />
          ) : null}
          {overview && supplier ? (
            <div className="store-reorder-layout">
              <SupplierList
                groups={groups}
                selectedCode={supplier.supplierCode}
                today={overview.today}
                tr={tr}
                onSelect={(supplierCode) => updateQuery({ supplierCode })}
              />
              <SupplierPanel
                key={`${overview.storeCode}|${supplier.supplierCode}`}
                overview={overview}
                supplier={supplier}
                status={query.status}
                version={version}
                active={active}
                thresholds={thresholdsRequest.data}
                edits={edits}
                tr={tr}
                errorText={errorText}
                onStatusChange={(status) => updateQuery({ status })}
                onEdit={handleEdit}
                onResetEdits={resetEdits}
                onChanged={refresh}
                onOpenInner={setInnerProduct}
              />
            </div>
          ) : null}
          <div className="store-reorder-guide">
            <section>
              <h3>{tr('guide.formulaTitle')}</h3>
              <p>{tr('guide.formula')}</p>
            </section>
            <section>
              <h3>{tr('guide.onOrderTitle')}</h3>
              <p>{tr('guide.onOrder')}</p>
            </section>
            <section>
              <h3>{tr('guide.noStockTitle')}</h3>
              <p>{tr('guide.noStock')}</p>
            </section>
            <section>
              <h3>{tr('guide.opportunitiesTitle')}</h3>
              <p>{tr('guide.opportunities')}</p>
            </section>
          </div>
        </div>
      ) : null}
      {store && overview ? (
        <ExclusionsDrawer
          storeCode={overview.storeCode}
          storeName={overview.storeName}
          open={exclusionsOpen && active}
          version={version}
          canManage={canManage}
          today={overview.today}
          tr={tr}
          errorText={errorText}
          onClose={() => setExclusionsOpen(false)}
        />
      ) : null}
      {canManage && overview ? (
        <>
          <InnerMismatchDrawer
            open={mismatchOpen && active}
            version={version}
            tr={tr}
            errorText={errorText}
            onClose={() => setMismatchOpen(false)}
            onOpenInner={setInnerProduct}
          />
          <InnerDrawer
            productCode={innerProduct}
            open={innerProduct !== null && active}
            today={overview.today}
            tr={tr}
            errorText={errorText}
            onClose={() => setInnerProduct(null)}
            onSaved={refresh}
          />
        </>
      ) : null}
    </PageContainer>
  )
}
