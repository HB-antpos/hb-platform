import { DownloadOutlined, HistoryOutlined, ReloadOutlined, SendOutlined } from '@ant-design/icons'
import { Alert, Button, Checkbox, Empty, Grid, Input, message, Pagination, Popconfirm, Select, Skeleton, Tooltip, TreeSelect } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useKeepAliveContext } from 'keepalive-for-react'
import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'

import { ContainerNumberRevealButton, useContainerNumberDisplay } from '../../../components/ContainerNumber'
import { MeasuredTable } from '../../../components/MeasuredTable'
import PageContainer from '../../../components/PageContainer'
import ProductListImage from '../../../components/ProductListImage'
import { useKeyedRequest } from '../../../hooks/useKeyedRequest'
import {
  createAllocationOrders,
  getAllocationChildren,
  getAllocationMatrix,
  getAllocationOptions,
  getAllocationSuggestions,
} from '../../../services/storeAllocationService'
import { useAuthStore } from '../../../store/auth'
import type { AllocationBatch, AllocationItem, AllocationLine, AllocationStore } from '../../../types/storeAllocation'
import { formatSydneyIsoDate } from '../../../utils/sydneyDate'
import { generateRequestGuid, resolveClientRequestId, type ClientRequestMemo } from '../../Packing/blankCartons'
import { useOnReturn } from '../../PosAdmin/Planogram/useOnReturn'
import { formatDay, formatQuantity } from '../../PosAdmin/StoreInventory/logic'
import { ChildStoreCell, GrandTotal, ProductTotal, RowFill, StoreCell, StoreTotal, type CellLabels } from './AllocationCells'
import { BatchesDrawer, ConfirmDialog, ResultDialog } from './AllocationDialogs'
import { AllocationDraftStore, draftKey, useDraftSummary } from './draftStore'
import { exportAllocation } from './export'
import {
  allocationSignature,
  ARRIVAL_ALL,
  ARRIVAL_DAY_OPTIONS,
  arrivalOfContainer,
  arrivalOfDays,
  barcodeTail,
  buildAllocationRows,
  buildCategoryTree,
  DEFAULT_ALLOCATION_FILTERS,
  isNotAvailable,
  resolveAllocationError,
  storeDataGap,
  toMatrixQuery,
  type AllocationFilters,
  type AllocationRow,
  type ChildrenState,
} from './logic'
import {
  coverRangeText,
  displayMinOrder,
  indexSuggestions,
  loadKeyedSuggestions,
  pageFills,
  resolveShownItems,
  resolveSuggestions,
  suggestedItems,
  type SuggestionState,
  summarizeCover,
} from './suggestions'
import { useAllocationErrorText } from './text'
import './storeAllocation.css'

const PRODUCT_WIDTH = 290
const REFERENCE_WIDTH = 156
const STORE_WIDTH = 118
const TOTAL_WIDTH = 78
const PAGE_SIZE_OPTIONS = [20, 50, 100]
const STORE_ORDERS_PATH = '/warehouse/store-orders'
/** 矩阵还没到时用的空数组。固定用这一个：每次新建的话，跟着它算的那些都要重算一遍。 */
const NO_ITEMS: readonly AllocationItem[] = []

/** 底部那一条：这次一共配了多少、填入建议量、清空、生成。单独一个组件订阅草稿，填数量时页面和表格不跟着重渲染。 */
const AllocationFooter = memo(function AllocationFooter({ draft, fills, phase, onCreate }: {
  draft: AllocationDraftStore
  /** 这一页有建议配货量的格子 */
  fills: readonly AllocationLine[]
  /** 这一页的建议量：还在算、没取到、到了 */
  phase: SuggestionState['phase']
  onCreate: () => void
}) {
  const { t } = useTranslation()
  const summary = useDraftSummary(draft)
  const empty = summary.lineCount === 0
  // 按钮为什么点不了要说对：还在算、没取到、这一页本来就没有，是三回事。
  const fillTip = phase === 'pending'
    ? t('warehouseUi.storeAllocation.footer.fillPending')
    : phase === 'failed'
      ? t('warehouseUi.storeAllocation.footer.fillFailed')
      : t(fills.length > 0 ? 'warehouseUi.storeAllocation.footer.fillHint' : 'warehouseUi.storeAllocation.footer.fillNone')
  // 建议量不会自己进草稿：点了这里才填，而且只填还空着的格子，总部已经定好的数不动。
  const fill = () => {
    const filled = draft.fill(fills)
    if (filled > 0) message.success(t('warehouseUi.storeAllocation.footer.filled', { count: filled }))
    else message.info(t('warehouseUi.storeAllocation.footer.fillNothing'))
  }
  return (
    <div className="store-allocation-footer">
      <span className="store-allocation-footer-summary" aria-live="polite">
        {empty
          ? t('warehouseUi.storeAllocation.footer.empty')
          : t('warehouseUi.storeAllocation.footer.summary', {
            lines: formatQuantity(summary.lineCount),
            stores: formatQuantity(summary.storeCount),
            quantity: formatQuantity(summary.totalQuantity),
          })}
      </span>
      <span className="store-allocation-footer-note">{t('warehouseUi.storeAllocation.footer.note')}</span>
      <div className="store-allocation-footer-actions">
        <Tooltip title={fillTip}>
          <Button loading={phase === 'pending'} disabled={phase !== 'pending' && fills.length === 0} onClick={fill}>
            {t('warehouseUi.storeAllocation.footer.fill')}
          </Button>
        </Tooltip>
        <Popconfirm
          title={t('warehouseUi.storeAllocation.footer.clearConfirm')}
          disabled={empty}
          onConfirm={() => draft.clear()}
        >
          <Button disabled={empty}>{t('warehouseUi.storeAllocation.footer.clear')}</Button>
        </Popconfirm>
        <Button type="primary" icon={<SendOutlined />} disabled={empty} onClick={onCreate}>
          {t('warehouseUi.storeAllocation.footer.create')}
        </Button>
      </div>
    </div>
  )
})

/** 填了数量还没生成时，关页面、刷新之前浏览器先问一句。 */
function DraftLeaveGuard({ draft }: { draft: AllocationDraftStore }) {
  const hasDraft = useDraftSummary(draft).lineCount > 0
  useEffect(() => {
    if (!hasDraft) return undefined
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [hasDraft])
  return null
}

/** 每家店那一列的表头：店名，下面一行小字写这家店的库存是什么情况。 */
function StoreHead({ store }: { store: AllocationStore }) {
  const { t } = useTranslation()
  const gap = storeDataGap(store)
  const note = () => {
    if (gap === 'disabled') return t('warehouseUi.storeAllocation.store.notEnabled')
    if (gap === 'calculating') return t('warehouseUi.storeAllocation.store.calculating')
    return store.isNewStore ? `${store.storeCode} · ${t('warehouseUi.storeAllocation.store.newStore')}` : store.storeCode
  }
  return (
    <span className="store-allocation-store-head" title={`${store.storeCode} ${store.storeName}`}>
      <span className="store-allocation-store-name">{store.storeName}</span>
      <span className="store-allocation-store-note">{note()}</span>
    </span>
  )
}

/**
 * 仓库配货：总部看仓库商品在各店的库存和还能卖几天，填数量，一次给每家店生成一张已提交的仓库订单（来源：总部配货）。
 * 之后照常拣货、打包、发出，启用了库存的分店签收时自动入库。
 * 总仓库存没人维护，这里不校验够不够发，只显示货柜到仓的数量和日期作参考。
 */
export default function StoreAllocationPage() {
  const { t, i18n } = useTranslation()
  const chinese = i18n.language.toLowerCase().startsWith('zh')
  const errorText = useAllocationErrorText()
  const { active } = useKeepAliveContext()
  const navigate = useNavigate()
  const screens = Grid.useBreakpoint()
  const canOpenOrders = useAuthStore((state) => state.access.canManageWarehouseOrders)
  const { format: formatContainerNumber } = useContainerNumberDisplay()
  const draft = useMemo(() => new AllocationDraftStore(), [])

  // ---- 筛选和翻页 ----
  const [filters, setFilters] = useState<AllocationFilters>(DEFAULT_ALLOCATION_FILTERS)
  const [keyword, setKeyword] = useState('')
  const [paging, setPaging] = useState({ page: 1, pageSize: 50 })
  const updateFilters = useCallback((patch: Partial<AllocationFilters>) => {
    setFilters((current) => ({ ...current, ...patch }))
    setPaging((current) => ({ ...current, page: 1 }))
  }, [])

  // 点刷新、从别的页面切回来时加 1：各店的库存一直在变（收银在卖、分店在入库）。填的数量不受影响。
  const [version, setVersion] = useState(0)
  const refresh = useCallback(() => setVersion((value) => value + 1), [])
  useOnReturn(active, refresh)

  const optionsRequest = useKeyedRequest(`options:${version}`, getAllocationOptions, active)
  const query = useMemo(() => toMatrixQuery(filters, paging.page, paging.pageSize), [filters, paging])
  const matrixRequest = useKeyedRequest(JSON.stringify([query, version]), (signal) => getAllocationMatrix(query, signal), active)
  const options = optionsRequest.data
  const matrix = matrixRequest.data
  const matrixItems = matrix?.items ?? NO_ITEMS
  const today = options?.today ?? formatSydneyIsoDate()
  const notAvailable = isNotAvailable(optionsRequest.error) || isNotAvailable(matrixRequest.error)
  const loadError = notAvailable ? null : matrixRequest.error ?? optionsRequest.error
  const loadErrorText = loadError ? errorText(loadError) : null
  const stores = useMemo(() => matrix?.stores ?? options?.stores ?? [], [matrix, options])
  const total = matrix?.total ?? 0

  // ---- 套装展开 ----
  const [openSets, setOpenSets] = useState<ReadonlySet<string>>(() => new Set())
  const [children, setChildren] = useState<ReadonlyMap<string, ChildrenState>>(() => new Map())
  const childRequests = useRef(new Map<string, AbortController>())
  const abortChildRequests = useCallback(() => {
    for (const controller of childRequests.current.values()) controller.abort()
    childRequests.current.clear()
  }, [])
  // 重新取数之后，之前展开时取的子项库存也旧了：收起来，再点开时重新取。
  useEffect(() => {
    abortChildRequests()
    setOpenSets(new Set())
    setChildren(new Map())
  }, [abortChildRequests, version])
  useEffect(() => abortChildRequests, [abortChildRequests])

  const loadChildren = useCallback((productCode: string) => {
    childRequests.current.get(productCode)?.abort()
    const controller = new AbortController()
    childRequests.current.set(productCode, controller)
    const put = (state: ChildrenState) => setChildren((current) => new Map(current).set(productCode, state))
    put({ status: 'loading' })
    getAllocationChildren(productCode, controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) put({ status: 'ready', children: result.children })
      },
      (error: unknown) => {
        if (controller.signal.aborted) return
        put({ status: 'error', message: errorText(error) ?? undefined })
      },
    )
  }, [errorText])

  const toggleSet = useCallback((productCode: string) => {
    const opening = !openSets.has(productCode)
    setOpenSets((current) => {
      const next = new Set(current)
      if (opening) next.add(productCode)
      else next.delete(productCode)
      return next
    })
    const state = children.get(productCode)
    if (opening && (!state || state.status === 'error')) loadChildren(productCode)
  }, [children, loadChildren, openSets])

  // ---- 建议配货量：矩阵到了之后另外取（要读销量和各店的单据，慢一些；取不到不影响手填）----
  const productCodes = useMemo(() => matrixItems.map((item) => item.productCode), [matrixItems])
  // 重新取（取失败后点重试、生成配货单之后）：加 1 换一个键，手上那份当场作废。
  const [suggestionVersion, setSuggestionVersion] = useState(0)
  const reloadSuggestions = useCallback(() => setSuggestionVersion((value) => value + 1), [])
  const suggestionKey = productCodes.length > 0 ? JSON.stringify([productCodes, version, suggestionVersion]) : null
  const suggestionRequest = useKeyedRequest(
    suggestionKey,
    // 取回来的那一份带上它是用哪个键取的，没取到时抛的错也带着：下面只认键对得上的，
    // 上一页、上一次的（取到的也好，没取到的也好）不会被当成这一页的。
    (signal) => loadKeyedSuggestions(suggestionKey ?? '', () => getAllocationSuggestions(productCodes, signal)),
    active,
  )
  // 矩阵在取的时候（翻页、换筛选、刷新）建议量也先收起来：表格马上要换内容，
  // 这时候点「填入」填的是上一页，填完就翻走了，看不见却会被提交。
  const suggestionState = resolveSuggestions({
    matrixPending: matrixRequest.loading || (matrix === null && !matrixRequest.error),
    key: suggestionKey,
    loaded: suggestionRequest.data,
    error: suggestionRequest.error,
  })
  const suggestionPhase = suggestionState.phase
  const suggestionData = suggestionState.phase === 'ready' ? suggestionState.data : null
  const storeCodes = useMemo(() => new Set(stores.map((store) => store.storeCode)), [stores])
  // 没到、没取到、正在重新取的时候这里是空的：上一份可能已经不对了（刚生成过配货单的格子，建议量要扣掉这一批）。
  const suggestions = useMemo(
    () => indexSuggestions(suggestionData, storeCodes, productCodes),
    [suggestionData, storeCodes, productCodes],
  )
  const fills = useMemo(() => pageFills(matrixItems, suggestions), [matrixItems, suggestions])
  const cover = useMemo(() => summarizeCover(suggestions.stores.values()), [suggestions])

  // ---- 本页只看有建议的：只筛这一页（建议量是按页取的，别的页的还没算），不是筛选条件，不会重新取数 ----
  const [suggestedOnly, setSuggestedOnly] = useState(false)
  const suggested = useMemo(() => suggestedItems(matrixItems, suggestions), [matrixItems, suggestions])
  // 表格里上一刻显示的是哪些商品。建议量重新算的时候（翻页、换筛选、刷新、刚生成过配货单）先照着它不动，
  // 算好了再一次换成筛好的：不先把整页摆出来再抽掉一部分。提交之后才记，渲染时读到的就是屏幕上现在那一份。
  const shownRef = useRef<readonly AllocationItem[] | null>(null)
  const shownItems = resolveShownItems({
    suggestedOnly,
    items: matrixItems,
    suggested,
    phase: suggestionPhase,
    previous: shownRef.current,
  })
  useEffect(() => {
    shownRef.current = shownItems
  })
  // 开着、建议量还没到：表格挂着「加载中」，底下那些行点不了。
  const filterPending = suggestedOnly && suggestionPhase === 'pending'
  // 这一页有商品，可是一个有建议的都没有：表格是空的，要说清楚不是没有商品。
  const filteredOut = suggestedOnly && suggestionPhase === 'ready' && matrixItems.length > 0 && suggested.length === 0
  // 翻页条上那一句：只筛这一页，筛出了几个。开着的时候一直在。
  const suggestedOnlyNote = (() => {
    if (!suggestedOnly || matrixItems.length === 0) return null
    if (suggestionPhase === 'pending') return t('warehouseUi.storeAllocation.suggestedOnly.pending')
    if (suggestionPhase === 'failed') return t('warehouseUi.storeAllocation.suggestedOnly.failed')
    return suggested.length > 0
      ? t('warehouseUi.storeAllocation.suggestedOnly.count', { count: suggested.length, total: matrixItems.length })
      : t('warehouseUi.storeAllocation.suggestedOnly.none', { total: matrixItems.length })
  })()

  const rows = useMemo(
    () => buildAllocationRows(shownItems, openSets, children),
    [shownItems, openSets, children],
  )
  // 商品在表格里排第几：上下键在同一家店里换行用（子项行没有输入框，不算）。按看得见的行数，藏起来的不占号。
  const itemIndex = useMemo(
    () => new Map(shownItems.map((item, index) => [item.productCode, index])),
    [shownItems],
  )

  // 图例里那一句：建议量现在是什么情况、按几天算的。
  // 重新算的时候（翻页、换筛选、刷新、刚生成过配货单）先照着上一次算好的那一句不动：换成「正在算…」字数少了一大截，
  // 图例会少一行，下面整张表跟着先上移、算好再下移。按几天算是各店的设置，不随页变，留着不算说错；
  // 第一次进来还没有上一次的，才写「正在算…」。
  const readyNoteRef = useRef<string | null>(null)
  const suggestionNote = (() => {
    if (suggestionPhase === 'pending') return readyNoteRef.current ?? t('warehouseUi.storeAllocation.legend.suggestLoading')
    if (suggestionPhase === 'failed') {
      return (
        <>
          {t('warehouseUi.storeAllocation.legend.suggestFailed')}
          {' '}
          <button type="button" className="store-allocation-link" onClick={reloadSuggestions}>
            {t('warehouseUi.storeAllocation.retry')}
          </button>
        </>
      )
    }
    if (cover.kind === 'same') {
      return t('warehouseUi.storeAllocation.legend.suggestSame', {
        days: cover.coverDays, cycle: cover.orderCycleDays, lead: cover.leadTimeDays, safety: cover.safetyDays,
      })
    }
    if (cover.kind === 'mixed') {
      return t('warehouseUi.storeAllocation.legend.suggestMixed', { range: coverRangeText(cover.minDays, cover.maxDays) })
    }
    // 这一页一个商品都没有（搜不到、矩阵没取到）：只说规则，不说「这一页没有」。
    return t(suggestionKey === null ? 'warehouseUi.storeAllocation.legend.suggestRule' : 'warehouseUi.storeAllocation.legend.suggestNone')
  })()
  useEffect(() => {
    // 只记说「按几天算」的那一句（一定是一段文字）。「这一页没有」说的是这一页，带到下一页就说错了，不记；
    // 没取到时的那一句带着「重试」，也不记。
    if (suggestionPhase === 'ready' && cover.kind !== 'none' && typeof suggestionNote === 'string') readyNoteRef.current = suggestionNote
  })

  // ---- 文案：格子多，翻译好整份传下去 ----
  const labels = useMemo<CellLabels>(() => ({
    source: {
      counted: t('warehouseUi.storeAllocation.source.counted'),
      accumulated: t('warehouseUi.storeAllocation.source.accumulated'),
      predicted: t('warehouseUi.storeAllocation.source.predicted'),
    },
    noData: t('warehouseUi.storeAllocation.cell.noData'),
    notEnabled: t('warehouseUi.storeAllocation.cell.notEnabled'),
    calculating: t('warehouseUi.storeAllocation.cell.calculating'),
    manual: t('warehouseUi.storeAllocation.cell.manual'),
    setUnit: t('warehouseUi.storeAllocation.cell.setUnit'),
    out: t('warehouseUi.storeAllocation.cell.out'),
    oversold: t('warehouseUi.storeAllocation.cell.oversold'),
    days: (count) => t('warehouseUi.storeAllocation.cell.days', { count }),
    outOfStockChildren: (count) => t('warehouseUi.storeAllocation.cell.outOfStockChildren', { count }),
    quantityOf: (store, product) => t('warehouseUi.storeAllocation.cell.quantityOf', { store, product }),
    suggested: (quantity) => t('warehouseUi.storeAllocation.cell.suggested', { quantity }),
    suggestedHint: (daily, days) => (days === undefined
      ? t('warehouseUi.storeAllocation.cell.suggestedHintNoDays', { daily })
      : t('warehouseUi.storeAllocation.cell.suggestedHint', { daily, days })),
    sellsElsewhere: t('warehouseUi.storeAllocation.cell.sellsElsewhere'),
    sellsElsewhereHint: (storeCount, average) => t('warehouseUi.storeAllocation.cell.sellsElsewhereHint', { stores: storeCount, average }),
    onOrder: (quantity) => t('warehouseUi.storeAllocation.cell.onOrder', { quantity }),
    onOrderHint: (quantity) => t('warehouseUi.storeAllocation.cell.onOrderHint', { quantity }),
    fillRow: t('warehouseUi.storeAllocation.cell.fillRow'),
    fillRowHint: t('warehouseUi.storeAllocation.cell.fillRowHint'),
    fillRowOf: (product) => t('warehouseUi.storeAllocation.cell.fillRowOf', { product }),
  }), [t])

  // 宽屏把「仓库参考」也固定在左边；窄一些的屏只固定商品那一列，不然留给分店的地方太少。
  const fixReference = Boolean(screens.xl)
  const columns = useMemo<ColumnsType<AllocationRow>>(() => [
    {
      title: t('warehouseUi.storeAllocation.columns.product'),
      key: 'product',
      width: PRODUCT_WIDTH,
      fixed: 'left',
      render: (_, row) => {
        const { item } = row
        if (row.kind === 'child') {
          const tail = barcodeTail(row.child.barcode)
          return (
            <span className="store-allocation-child-label">
              <span>{row.child.itemNumber || row.child.barcode || row.child.setCodeId}</span>
              {tail ? <span className="store-allocation-muted">{t('warehouseUi.storeAllocation.product.barcodeTail', { tail })}</span> : null}
            </span>
          )
        }
        if (row.kind === 'note') {
          if (row.status === 'loading') {
            return <span className="store-allocation-child-label store-allocation-muted">{t('warehouseUi.storeAllocation.product.childrenLoading')}</span>
          }
          if (row.status === 'empty') {
            return <span className="store-allocation-child-label store-allocation-muted">{t('warehouseUi.storeAllocation.product.childrenEmpty')}</span>
          }
          return (
            <span className="store-allocation-child-label">
              <span className="store-allocation-muted">{row.message || t('warehouseUi.storeAllocation.product.childrenFailed')}</span>
              <button type="button" className="store-allocation-link" onClick={() => loadChildren(item.productCode)}>
                {t('warehouseUi.storeAllocation.retry')}
              </button>
            </span>
          )
        }
        const open = openSets.has(item.productCode)
        return (
          <div className="store-allocation-product">
            <span className="store-allocation-product-image">
              {item.productImage ? <ProductListImage src={item.productImage} size={40} previewMask="" /> : null}
            </span>
            <span className="store-allocation-product-text">
              <span className="store-allocation-product-name" title={item.productName}>
                {item.productName || item.itemNumber || item.barcode}
                {item.isPaused ? <span className="store-allocation-paused">{t('warehouseUi.storeAllocation.product.paused')}</span> : null}
              </span>
              <span className="store-allocation-muted">
                {item.itemNumber || item.barcode}
                {item.isSet ? (
                  <>
                    {' · '}
                    {t('warehouseUi.storeAllocation.product.set', { count: item.childCount ?? 0 })}
                    {' '}
                    <button
                      type="button"
                      className="store-allocation-link"
                      aria-expanded={open}
                      onClick={() => toggleSet(item.productCode)}
                    >
                      {open ? t('warehouseUi.storeAllocation.product.hideChildren') : t('warehouseUi.storeAllocation.product.showChildren')}
                    </button>
                  </>
                ) : null}
              </span>
            </span>
          </div>
        )
      },
    },
    {
      title: t('warehouseUi.storeAllocation.columns.reference'),
      key: 'reference',
      width: REFERENCE_WIDTH,
      fixed: fixReference ? 'left' : undefined,
      render: (_, row) => {
        if (row.kind !== 'item') return null
        const { arrival } = row.item
        // 建议量到了之后写生效的最小订货量（建议量就是按它取整的），没到之前写仓库档案里的。
        const minOrderQuantity = displayMinOrder(row.item.minOrderQuantity, suggestions.minOrders.get(row.item.productCode))
        if (!arrival && minOrderQuantity === undefined) return null
        return (
          <span className="store-allocation-reference">
            {arrival ? (
              <span
                title={arrival.containerNumber
                  ? t('warehouseUi.storeAllocation.reference.container', { number: formatContainerNumber(arrival.containerNumber) })
                  : undefined}
              >
                {t(arrival.arrived ? 'warehouseUi.storeAllocation.reference.arrived' : 'warehouseUi.storeAllocation.reference.pending', {
                  date: formatDay(arrival.date, today),
                  quantity: formatQuantity(arrival.quantity),
                })}
              </span>
            ) : null}
            {minOrderQuantity !== undefined ? (
              <span className="store-allocation-muted">
                {t('warehouseUi.storeAllocation.reference.minOrder', { quantity: formatQuantity(minOrderQuantity) })}
              </span>
            ) : null}
          </span>
        )
      },
    },
    ...stores.map((store, colIndex): ColumnsType<AllocationRow>[number] => ({
      title: <StoreHead store={store} />,
      key: `store:${store.storeCode}`,
      width: STORE_WIDTH,
      className: 'store-allocation-col-store',
      render: (_, row) => {
        if (row.kind === 'note') return null
        if (row.kind === 'child') return <ChildStoreCell store={store} cell={row.cells.get(store.storeCode)} labels={labels} />
        const { item } = row
        const suggestion = suggestions.cells.get(draftKey(item.productCode, store.storeCode))
        return (
          <StoreCell
            draft={draft}
            productCode={item.productCode}
            productLabel={item.itemNumber || item.productName || item.productCode}
            store={store}
            cell={row.cells.get(store.storeCode)}
            suggestion={suggestion}
            // 覆盖天数只用来解释建议量：没有建议的格子不传，建议量到了、收起来的时候这些格子不用跟着重画。
            coverDays={suggestion ? suggestions.stores.get(store.storeCode)?.coverDays : undefined}
            isSet={Boolean(item.isSet)}
            rowIndex={itemIndex.get(item.productCode) ?? 0}
            colIndex={colIndex}
            labels={labels}
          />
        )
      },
    })),
    {
      title: t('warehouseUi.storeAllocation.columns.total'),
      key: 'total',
      width: TOTAL_WIDTH,
      fixed: 'right',
      align: 'right',
      render: (_, row) => (row.kind === 'item' ? (
        <>
          <ProductTotal draft={draft} productCode={row.item.productCode} />
          <RowFill
            draft={draft}
            productCode={row.item.productCode}
            productLabel={row.item.itemNumber || row.item.productName || row.item.productCode}
            lines={suggestions.fills.get(row.item.productCode)}
            labels={labels}
          />
        </>
      ) : null),
    },
  ], [draft, fixReference, formatContainerNumber, itemIndex, labels, loadChildren, openSets, stores, suggestions, t, today, toggleSet])

  // 上下键、回车：在同一家店里换到上一个、下一个商品（Tab 本来就是换到右边那家店）。
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target
    if (!(target instanceof HTMLInputElement) || target.dataset.row === undefined || event.nativeEvent.isComposing) return
    const step = event.key === 'ArrowDown' || event.key === 'Enter' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (step === 0) return
    const next = event.currentTarget.querySelector<HTMLInputElement>(
      `input[data-row="${Number(target.dataset.row) + step}"][data-col="${target.dataset.col}"]`,
    )
    if (!next) return
    event.preventDefault()
    next.focus()
  }

  // ---- 生成配货单 ----
  const [confirmLines, setConfirmLines] = useState<AllocationLine[] | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [result, setResult] = useState<AllocationBatch | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyVersion, setHistoryVersion] = useState(0)
  // 防重复提交号跟着「要提交的内容」走：内容没变（失败重试、连点）复用同一个号，服务器只生成一批。
  const requestMemo = useRef<ClientRequestMemo | null>(null)

  const openConfirm = useCallback(() => setConfirmLines(draft.lines()), [draft])
  const submit = async (remarks: string) => {
    if (!confirmLines || submitting) return
    const memo = resolveClientRequestId(requestMemo.current, allocationSignature(confirmLines, remarks), generateRequestGuid)
    requestMemo.current = memo
    setSubmitting(true)
    try {
      const batch = await createAllocationOrders({
        clientRequestId: memo.id,
        remarks: remarks.trim() || undefined,
        lines: confirmLines,
      })
      requestMemo.current = null
      draft.clear()
      setConfirmLines(null)
      setResult(batch)
      setHistoryVersion((value) => value + 1)
      // 刚生成的配货单算「已订未到」：建议量重新取，免得同一格照着旧的建议再配一遍。
      reloadSuggestions()
    } catch (error) {
      const resolved = resolveAllocationError(error)
      // 这个号已经用来生成过另一批内容：换一个号，下次点生成才不会一直被拒。
      if (resolved.kind === 'error' && resolved.code === 'ALLOCATION_REQUEST_REUSED') requestMemo.current = null
      const text = errorText(error)
      if (text) message.error(text)
    } finally {
      setSubmitting(false)
    }
  }

  const [exporting, setExporting] = useState(false)
  const handleExport = async () => {
    setExporting(true)
    try {
      const exported = await exportAllocation({
        filters,
        draft,
        today,
        t: (key, params) => t(key, params) as string,
        // 页面上这一页已经取到的建议量原样交过去：文件里这些商品的数和页面上看到的是同一次取的。
        // 还在算、没取到时交空的，导出自己去取。
        loaded: suggestionData ? { productCodes, data: suggestionData } : null,
      })
      if (exported.count === 0) message.info(t('warehouseUi.storeAllocation.exportEmpty'))
      else if (exported.missingSuggestions > 0) {
        message.warning(t('warehouseUi.storeAllocation.exportSuggestionsMissing', { count: exported.missingSuggestions }))
      }
    } catch (error) {
      const text = errorText(error)
      if (text) message.error(text)
    } finally {
      setExporting(false)
    }
  }

  // ---- 筛选项 ----
  const categoryTree = useMemo(() => buildCategoryTree(options?.categories ?? [], chinese), [options, chinese])
  const arrivalOptions = useMemo(() => [
    { value: ARRIVAL_ALL, label: t('warehouseUi.storeAllocation.filters.arrivalAll') },
    {
      label: t('warehouseUi.storeAllocation.filters.groupRange'),
      options: ARRIVAL_DAY_OPTIONS.map((days) => ({
        value: arrivalOfDays(days),
        label: t('warehouseUi.storeAllocation.filters.arrivalDays', { days }),
      })),
    },
    {
      label: t('warehouseUi.storeAllocation.filters.groupContainers'),
      options: (options?.containers ?? []).map((container) => ({
        value: arrivalOfContainer(container.containerCode),
        label: t(container.arrived ? 'warehouseUi.storeAllocation.filters.container' : 'warehouseUi.storeAllocation.filters.containerPending', {
          number: formatContainerNumber(container.containerNumber) || container.containerCode,
          date: formatDay(container.arrivalDate, today),
          count: formatQuantity(container.productCount),
        }),
      })),
    },
  ], [formatContainerNumber, options, t, today])

  const tableWidth = PRODUCT_WIDTH + REFERENCE_WIDTH + stores.length * STORE_WIDTH + TOTAL_WIDTH
  // 表格里一行都没有时写什么：是这一页没有要配的，还是根本没有符合条件的商品，是两回事。
  const emptyDescription = (() => {
    if (filterPending) return t('warehouseUi.storeAllocation.suggestedOnly.pending')
    if (!filteredOut) return t('warehouseUi.storeAllocation.empty')
    return (
      <>
        <div>{t('warehouseUi.storeAllocation.suggestedOnly.empty')}</div>
        <div className="store-allocation-muted">{t('warehouseUi.storeAllocation.suggestedOnly.emptyHint')}</div>
      </>
    )
  })()

  return (
    <PageContainer
      compact
      title={t('warehouseUi.storeAllocation.title')}
      extra={notAvailable ? undefined : (
        <div className="store-allocation-toolbar-end">
          <Tooltip title={t('warehouseUi.storeAllocation.refresh')}>
            <Button
              icon={<ReloadOutlined />}
              aria-label={t('warehouseUi.storeAllocation.refresh')}
              loading={matrixRequest.loading}
              onClick={refresh}
            />
          </Tooltip>
          <Button icon={<HistoryOutlined />} onClick={() => setHistoryOpen(true)}>{t('warehouseUi.storeAllocation.history')}</Button>
          <Button icon={<DownloadOutlined />} loading={exporting} onClick={() => void handleExport()}>
            {t('warehouseUi.storeAllocation.export')}
          </Button>
        </div>
      )}
    >
      {notAvailable ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={(
            <>
              <div>{t('warehouseUi.storeAllocation.notAvailable')}</div>
              <div className="store-allocation-muted">{t('warehouseUi.storeAllocation.notAvailableHint')}</div>
            </>
          )}
        />
      ) : (
        <div className="store-allocation-stack">
          <DraftLeaveGuard draft={draft} />
          <div className="store-allocation-toolbar">
            <TreeSelect
              className="store-allocation-category"
              aria-label={t('warehouseUi.storeAllocation.filters.category')}
              placeholder={t('warehouseUi.storeAllocation.filters.categoryAll')}
              allowClear
              showSearch
              treeNodeFilterProp="title"
              treeData={categoryTree}
              value={filters.categoryGuid}
              onChange={(categoryGuid?: string) => updateFilters({ categoryGuid: categoryGuid || undefined })}
            />
            <Select
              className="store-allocation-arrival"
              aria-label={t('warehouseUi.storeAllocation.filters.arrival')}
              popupMatchSelectWidth={360}
              value={filters.arrival}
              options={arrivalOptions}
              onChange={(arrival: string) => updateFilters({ arrival })}
            />
            <ContainerNumberRevealButton />
            <Input.Search
              className="store-allocation-search"
              aria-label={t('warehouseUi.storeAllocation.filters.search')}
              placeholder={t('warehouseUi.storeAllocation.filters.search')}
              allowClear
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              onSearch={(value) => updateFilters({ keyword: value.trim() })}
            />
            <Tooltip title={t('warehouseUi.storeAllocation.filters.includePausedHint')}>
              <Checkbox checked={filters.includePaused} onChange={(event) => updateFilters({ includePaused: event.target.checked })}>
                {t('warehouseUi.storeAllocation.filters.includePaused')}
              </Checkbox>
            </Tooltip>
          </div>

          <div className="store-allocation-legend">
            <span className="store-allocation-legend-item">
              <strong>{t('warehouseUi.storeAllocation.legend.top')}</strong>
              {t('warehouseUi.storeAllocation.legend.topText')}
            </span>
            <span className="store-allocation-legend-item">
              <span className="store-allocation-dot is-counted" aria-hidden="true" />
              {t('warehouseUi.storeAllocation.legend.counted')}
            </span>
            <span className="store-allocation-legend-item">
              <span className="store-allocation-approx" aria-hidden="true">≈</span>
              {t('warehouseUi.storeAllocation.legend.predicted')}
            </span>
            <span className="store-allocation-legend-item">
              <span className="store-allocation-dot is-accumulated" aria-hidden="true" />
              {t('warehouseUi.storeAllocation.legend.accumulated')}
            </span>
            <span className="store-allocation-legend-item">
              <span className="store-allocation-none" aria-hidden="true">—</span>
              {t('warehouseUi.storeAllocation.legend.none')}
            </span>
            <span className="store-allocation-legend-item">
              <span className="store-allocation-legend-low">{t('warehouseUi.storeAllocation.legend.low')}</span>
              {t('warehouseUi.storeAllocation.legend.lowText')}
            </span>
            <span className="store-allocation-legend-item">
              <strong>{t('warehouseUi.storeAllocation.legend.bottom')}</strong>
              {t('warehouseUi.storeAllocation.legend.bottomText')}
            </span>
            <span>{t('warehouseUi.storeAllocation.legend.sets')}</span>
            <span>{t('warehouseUi.storeAllocation.legend.reference')}</span>
            <span aria-live="polite">
              <strong>{t('warehouseUi.storeAllocation.legend.suggest')}</strong>
              {suggestionNote}
            </span>
          </div>

          {loadErrorText ? (
            <Alert
              type="error"
              showIcon
              message={loadErrorText}
              action={<Button size="small" onClick={refresh}>{t('warehouseUi.storeAllocation.retry')}</Button>}
            />
          ) : null}

          {!matrix && matrixRequest.loading ? <Skeleton active paragraph={{ rows: 8 }} /> : null}
          {matrix ? (
            // 这里的 onKeyDown 只是接住格子里输入框冒上来的上下键和回车，本身不是可操作的控件。
            <section className="store-allocation-panel" aria-label={t('warehouseUi.storeAllocation.title')} onKeyDown={handleKeyDown}>
              <MeasuredTable<AllocationRow>
                metricId="warehouse.store-allocation.matrix-table"
                className={suggestedOnly ? 'store-allocation-table is-page-filtered' : 'store-allocation-table'}
                size="small"
                rowKey="key"
                loading={matrixRequest.loading || filterPending}
                columns={columns}
                dataSource={rows}
                // 分店多，表格在自己的框里横着、竖着滚：表头、商品列、合计列和最下面的合计行都不动。
                // 高度按实测留出表格上面约 438px（外壳、标题、筛选、三行说明、表头）和下面约 151px（合计行、分页、操作条）：
                // 常见屏幕上整页刚好一屏，「生成配货单」不用滚页面就看得到；屏幕矮时表格至少留 320px，改由页面滚动。
                // 「本页只看有建议的」开着时表格不跟着筛出的行数变矮（storeAllocation.css 里的 is-page-filtered，高度和这里是同一个数）。
                scroll={{ x: tableWidth, y: 'max(320px, calc(100vh - 590px))' }}
                // 展开套装后行数会超过每页条数，表格自带的分页会把多出来的切掉，所以分页条单独放。
                pagination={false}
                rowClassName={(row) => (row.kind === 'item' ? '' : `store-allocation-row-${row.kind}`)}
                locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyDescription} /> }}
                summary={() => (matrixItems.length === 0 ? null : (
                  <MeasuredTable.Summary fixed="bottom">
                    <MeasuredTable.Summary.Row>
                      {/* 标签占「商品」「仓库参考」两列：英文标签较长，只占一列会折成两行，把下面的操作条挤出屏幕。 */}
                      <MeasuredTable.Summary.Cell index={0} colSpan={2}>{t('warehouseUi.storeAllocation.summary.row')}</MeasuredTable.Summary.Cell>
                      {stores.map((store, index) => (
                        <MeasuredTable.Summary.Cell key={store.storeCode} index={index + 2} className="store-allocation-col-store">
                          <StoreTotal draft={draft} storeCode={store.storeCode} />
                        </MeasuredTable.Summary.Cell>
                      ))}
                      <MeasuredTable.Summary.Cell index={stores.length + 2}>
                        <GrandTotal draft={draft} />
                      </MeasuredTable.Summary.Cell>
                    </MeasuredTable.Summary.Row>
                  </MeasuredTable.Summary>
                ))}
              />
              {total > 0 ? (
                <div className="store-allocation-pager">
                  {/* 只筛这一页，所以和翻页放在一起，不和上面那排跨所有页的筛选放在一起。 */}
                  <span className="store-allocation-pager-filter">
                    <Tooltip title={t('warehouseUi.storeAllocation.suggestedOnly.hint')}>
                      <Checkbox checked={suggestedOnly} onChange={(event) => setSuggestedOnly(event.target.checked)}>
                        {t('warehouseUi.storeAllocation.suggestedOnly.label')}
                      </Checkbox>
                    </Tooltip>
                    {/* 放不下时截断，不折行：这一句的字数跟着建议量的状态变，折行的话翻页条一会儿一行一会儿两行。整句在 title 里。 */}
                    <span
                      className="store-allocation-muted store-allocation-pager-note"
                      aria-live="polite"
                      title={suggestedOnlyNote ?? undefined}
                    >
                      {suggestedOnlyNote}
                    </span>
                  </span>
                  <Pagination
                    className="store-allocation-pager-pages"
                    size="small"
                    current={paging.page}
                    pageSize={paging.pageSize}
                    total={total}
                    showSizeChanger
                    pageSizeOptions={PAGE_SIZE_OPTIONS}
                    showTotal={(value) => t('warehouseUi.storeAllocation.paginationTotal', { total: formatQuantity(value) })}
                    onChange={(page, pageSize) => setPaging({ page: pageSize === paging.pageSize ? page : 1, pageSize })}
                  />
                </div>
              ) : null}
              <AllocationFooter draft={draft} fills={fills} phase={suggestionPhase} onCreate={openConfirm} />
            </section>
          ) : null}
        </div>
      )}

      <ConfirmDialog
        open={confirmLines !== null && active}
        lines={confirmLines ?? []}
        stores={stores}
        submitting={submitting}
        onSubmit={(remarks) => void submit(remarks)}
        onCancel={() => setConfirmLines(null)}
      />
      <ResultDialog
        open={result !== null && active}
        batch={result}
        canOpenOrders={canOpenOrders}
        onOpenOrders={() => {
          setResult(null)
          navigate(STORE_ORDERS_PATH)
        }}
        onClose={() => setResult(null)}
      />
      <BatchesDrawer
        open={historyOpen && active}
        version={historyVersion}
        canOpenOrders={canOpenOrders}
        errorText={errorText}
        onClose={() => setHistoryOpen(false)}
      />
    </PageContainer>
  )
}
