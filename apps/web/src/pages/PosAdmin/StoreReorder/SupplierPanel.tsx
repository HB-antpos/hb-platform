import { Alert, Button, Input, message, Modal, Segmented, Skeleton } from 'antd'
import { useMemo, useState } from 'react'

import { useKeyedRequest } from '../../../hooks/useKeyedRequest'
import {
  getReorderItems,
  getReorderOpportunities,
  OPPORTUNITY_LIMIT_MAX,
  placeReorder,
} from '../../../services/storeReorderService'
import type { ReorderOverview, ReorderSupplier, ReorderThresholds } from '../../../types/storeReorder'
import { copyTextToClipboard } from '../../../utils/clipboard'
import { formatDay, formatQuantity } from '../StoreInventory/logic'
import { useStoreInventoryText } from '../StoreInventory/stockText'
import { failedCartProduct, loadCartQuantities, topUpCart } from './cart'
import { exportReorderItems } from './export'
import ItemsTable from './ItemsTable'
import {
  buildOrderLines,
  buildOrderText,
  checkMinOrder,
  countByStatus,
  filterItems,
  formatAmount,
  isStale,
  OPPORTUNITY_FIRST_PAGE,
  REORDER_STATUSES,
  sameProductCode,
  summarizeOrder,
  toPlaceLines,
  type QuantityEdits,
  type ReorderStatusFilter,
} from './logic'
import OpportunityBlock from './OpportunityBlock'
import ParameterForm, { ParameterText } from './ParameterForm'
import { labelled, LinkButton, LoadErrorAlert, statusLabel, supplierTitle } from './parts'
import PlacedOrdersDrawer from './PlacedOrdersDrawer'
import type { Tr } from './text'

function Kpi({ value, label }: { value: string; label: string }) {
  return (
    <div className="store-reorder-kpi">
      <span className="store-reorder-kpi-value">{value}</span>
      <span className="store-reorder-sub">{label}</span>
    </div>
  )
}

/**
 * 右边：一家供应商的订货推荐。上面是订货参数和几个数，中间是推荐表和这次的订货清单，下面是「别店好卖」。
 * 换供应商时整个重新挂一遍（父组件给了 key），筛选、关键字、「显示全部」都回到初始。
 */
export default function SupplierPanel({
  overview,
  supplier,
  status,
  version,
  active,
  thresholds,
  edits,
  tr,
  errorText,
  onStatusChange,
  onEdit,
  onResetEdits,
  onChanged,
  onOpenInner,
}: {
  overview: ReorderOverview
  supplier: ReorderSupplier
  status: ReorderStatusFilter
  /** 重新计算、下单、改门槛之后加 1：各块重新取 */
  version: number
  active: boolean
  thresholds: ReorderThresholds | null
  edits: QuantityEdits
  tr: Tr
  errorText: (error: unknown) => string | null
  onStatusChange: (status: ReorderStatusFilter) => void
  onEdit: (productCode: string, quantity: number) => void
  /** 下完单：这些商品改过的数量作废，回到新算出来的建议量 */
  onResetEdits: (productCodes: readonly string[]) => void
  onChanged: () => void
  onOpenInner: (productCode: string) => void
}) {
  const { storeCode, storeName, today, canManage, canSeeCost } = overview
  const { supplierCode, isWarehouse } = supplier
  const stockTr = useStoreInventoryText()
  const title = supplierTitle(supplier, tr)

  const itemsRequest = useKeyedRequest(
    JSON.stringify([storeCode, supplierCode, version]),
    (signal) => getReorderItems(storeCode, supplierCode, signal),
    active,
  )
  const [limit, setLimit] = useState(OPPORTUNITY_FIRST_PAGE)
  const opportunitiesRequest = useKeyedRequest(
    JSON.stringify([storeCode, supplierCode, limit, version]),
    (signal) => getReorderOpportunities(storeCode, supplierCode, limit, signal),
    active,
  )
  // 仓库商品：看一眼购物车里已经有多少。取不到（没有购物车的权限）就不显示，不影响看推荐。
  const cartRequest = useKeyedRequest(
    isWarehouse ? JSON.stringify([storeCode, version]) : null,
    () => loadCartQuantities(storeCode),
    active,
  )

  const items = useMemo(() => itemsRequest.data?.items ?? [], [itemsRequest.data])
  const opportunities = useMemo(() => opportunitiesRequest.data?.items ?? [], [opportunitiesRequest.data])
  const [keyword, setKeyword] = useState('')
  const shown = useMemo(() => filterItems(items, status, keyword), [items, keyword, status])
  const counts = useMemo(() => countByStatus(items), [items])
  // 这次要订的：推荐表里数量大于 0 的；澳洲供应商再加上「别店好卖」里已加入订货的（仓库的当时就进了购物车）。
  const lines = useMemo(
    () => buildOrderLines(items, edits, isWarehouse ? [] : opportunities),
    [edits, isWarehouse, items, opportunities],
  )
  const totals = summarizeOrder(lines, canSeeCost)
  // 这次一个都不订（都订够了、或者都改成了 0）的时候不提示「还差多少」：没有单，谈不上够不够起订。
  const minOrder = isWarehouse || totals.lineCount === 0 ? { kind: 'none' as const } : checkMinOrder(totals.amount, supplier.minOrderAmount)
  const opportunityLines = lines.filter((line) => line.isOpportunity).length
  // 参数是现在的设置，表里的数是上次计算时算的：改过参数还没重算时，两边对不上。
  const parametersPending = items.some((item) => item.coverDays !== supplier.coverDays)

  const [placedOpen, setPlacedOpen] = useState(false)
  const [busy, setBusy] = useState<'place' | 'cart' | 'export' | null>(null)
  const itemsError = itemsRequest.error ? errorText(itemsRequest.error) : null
  const opportunitiesError = opportunitiesRequest.error ? errorText(opportunitiesRequest.error) : null
  // 推荐表和「别店好卖」都到了（后者没取到也算）才给合计和下单的按钮：
  // 只到了一半时合计是错的，这时点复制、标记已下单，记下的是半张单。
  const totalsReady = itemsRequest.data !== null
    && (isWarehouse || opportunitiesRequest.data !== null || opportunitiesRequest.error != null)
  // 下完单、加入或撤回之后要重新取数，新的没到之前表里还是旧的（改过的数量也已经作废）：
  // 这时再点标记已下单，会按旧的建议量多记一笔，所以重新取数期间先不给点。
  const reloading = itemsRequest.loading || opportunitiesRequest.loading

  const itemCount = (value: number) => tr('kpi.items', { count: value, total: formatQuantity(value) })

  const fail = (error: unknown) => {
    const text = errorText(error)
    // 加购物车停在哪个商品上：说出是哪一个，改成 0 再点一次就能接着加别的。
    const failed = lines.find((line) => sameProductCode(line.productCode, failedCartProduct(error)))
    if (text) message.error(labelled(failed && (failed.itemNumber || failed.productName), text))
    if (isStale(error)) onChanged()
  }

  const copyOrder = () => void copyTextToClipboard(
    buildOrderText(
      tr('copy.header', { store: storeName, supplier: title, date: today }),
      lines,
      tr('copy.footer', { count: totals.lineCount, total: formatQuantity(totals.lineCount), quantity: formatQuantity(totals.quantity) }),
    ),
    { successMessage: tr('copy.done'), failureMessage: tr('copy.failed') },
  )

  const exportItems = async () => {
    setBusy('export')
    try {
      const count = await exportReorderItems({
        store: { storeCode, storeName },
        supplier,
        suppliers: overview.suppliers,
        items,
        // 和屏幕上的合计、复制的订货清单对得上：澳洲供应商把「别店好卖」里加入订货的也带上（仓库的当时就进了购物车）。
        opportunities: isWarehouse ? [] : opportunities,
        edits,
        calculatedAt: overview.calculatedAt,
        today,
        canSeeCost,
        tr,
        stockTr,
      })
      if (count === 0) message.info(tr('export.empty'))
    } catch (error) {
      fail(error)
    } finally {
      setBusy(null)
    }
  }

  /** 澳洲供应商：在系统里没有订货单，点一下把这次订的记成「已订未到」，到货入库后自动冲掉。 */
  const place = () => {
    Modal.confirm({
      title: tr('place.title', { supplier: title, count: totals.lineCount, total: formatQuantity(totals.lineCount) }),
      content: tr('place.hint'),
      okText: tr('place.ok'),
      cancelText: tr('actions.cancel'),
      onOk: async () => {
        setBusy('place')
        try {
          await placeReorder(storeCode, supplierCode, toPlaceLines(lines))
          message.success(tr('place.done'))
          onResetEdits(items.map((item) => item.productCode))
          onChanged()
        } catch (error) {
          fail(error)
        } finally {
          setBusy(null)
        }
      },
    })
  }

  /** 仓库商品：补进订货购物车，之后到订货前台照常提交。 */
  const addToCart = () => {
    Modal.confirm({
      title: tr('cart.title', { count: totals.lineCount, total: formatQuantity(totals.lineCount) }),
      content: tr('cart.hint'),
      okText: tr('cart.ok'),
      cancelText: tr('actions.cancel'),
      onOk: async () => {
        setBusy('cart')
        try {
          const result = await topUpCart(storeCode, toPlaceLines(lines))
          if (result.added === 0) message.info(tr('cart.nothingToAdd'))
          else if (result.alreadyEnough > 0) {
            message.success(tr('cart.doneWithEnough', { total: formatQuantity(result.added), enough: formatQuantity(result.alreadyEnough) }))
          } else message.success(tr('cart.done', { count: result.added, total: formatQuantity(result.added) }))
        } catch (error) {
          fail(error)
        } finally {
          // 成没成都重新取购物车：加到一半失败的，已经进去的那些要显示出来。
          cartRequest.reload()
          setBusy(null)
        }
      },
    })
  }

  return (
    <div className="store-reorder-stack">
      <section className="store-reorder-panel" aria-label={title}>
        <div className="store-reorder-supplier-head">
          <div>
            <h2 className="store-reorder-supplier-title">{title}</h2>
            <div className="store-reorder-sub">
              {supplier.lastReceivedDate ? tr('head.lastReceived', { date: formatDay(supplier.lastReceivedDate, today) }) : tr('head.neverReceived')}
              {' · '}
              {isWarehouse ? tr('head.warehouseHint') : (
                <LinkButton onClick={() => setPlacedOpen(true)}>
                  {supplier.openPlacedOrderCount > 0 && supplier.openPlacedOrderDate
                    ? tr('head.openOrders', { count: supplier.openPlacedOrderCount, date: formatDay(supplier.openPlacedOrderDate, today) })
                    : tr('head.placedHistory')}
                </LinkButton>
              )}
            </div>
          </div>
          {/* 起订金额要和订货金额比着看，看不到进货价的账号拿不到它：这种账号即使能改参数也只给看，免得保存时把它清掉。 */}
          {canManage && canSeeCost
            ? (
              <ParameterForm
                storeCode={storeCode}
                storeName={storeName}
                supplier={supplier}
                active={active}
                tr={tr}
                errorText={errorText}
                onSaved={onChanged}
              />
            )
            : <ParameterText supplier={supplier} tr={tr} />}
        </div>
        <div className="store-reorder-kpis">
          <Kpi
            value={typeof supplier.dueAmount === 'number'
              ? tr('kpi.dueValue', { count: supplier.dueCount, total: formatQuantity(supplier.dueCount), amount: formatAmount(supplier.dueAmount) })
              : itemCount(supplier.dueCount)}
            label={typeof supplier.dueAmount === 'number' ? tr('kpi.dueWithCost') : tr('kpi.due')}
          />
          <Kpi value={itemCount(supplier.noStockDataCount)} label={tr('kpi.noStock')} />
          <Kpi value={itemCount(supplier.canWaitCount)} label={tr('kpi.wait')} />
          <Kpi value={itemCount(supplier.opportunityCount)} label={tr('kpi.opportunities')} />
          <Kpi
            value={tr('kpi.coverValue', { count: supplier.coverDays })}
            label={tr('kpi.cover', { cycle: supplier.orderCycleDays, lead: supplier.leadTimeDays, safety: supplier.safetyDays })}
          />
        </div>
      </section>

      {parametersPending ? <Alert type="info" showIcon message={tr('params.pending')} /> : null}

      <section className="store-reorder-panel" aria-label={tr('items.title')}>
        <div className="store-reorder-toolbar">
          <Segmented<ReorderStatusFilter>
            aria-label={tr('items.columns.status')}
            value={status}
            options={[
              { value: 'all', label: tr('items.filterAll', { total: formatQuantity(items.length) }) },
              ...REORDER_STATUSES.map((value) => ({
                value,
                label: `${statusLabel(value, tr)} ${formatQuantity(counts[value])}`,
              })),
            ]}
            onChange={onStatusChange}
          />
          <Input
            className="store-reorder-search"
            aria-label={tr('items.search')}
            placeholder={tr('items.search')}
            allowClear
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
          />
        </div>
        {itemsError ? <LoadErrorAlert message={itemsError} tr={tr} onRetry={itemsRequest.reload} /> : null}
        {!itemsRequest.data && !itemsError
          ? <Skeleton active paragraph={{ rows: 6 }} style={{ padding: 16 }} />
          : (
            <ItemsTable
              items={shown}
              edits={edits}
              inCart={cartRequest.data}
              leadSafetyDays={supplier.leadTimeDays + supplier.safetyDays}
              today={today}
              loading={itemsRequest.loading}
              canManage={canManage}
              tr={tr}
              onEdit={onEdit}
              onOpenInner={onOpenInner}
            />
          )}
        {totalsReady ? (
          <div className="store-reorder-foot">
            <span className="store-reorder-foot-total">
              {tr('foot.total', { count: totals.lineCount, total: formatQuantity(totals.lineCount), quantity: formatQuantity(totals.quantity) })}
              {totals.amount !== null ? ` · ${tr('foot.about', { amount: formatAmount(totals.amount) })}` : null}
            </span>
            {minOrder.kind === 'met'
              ? <span className="store-reorder-sub">{tr('foot.minMet', { amount: formatAmount(minOrder.minimum) })}</span>
              : null}
            {minOrder.kind === 'short'
              ? (
                <span className="store-reorder-low">
                  {tr('foot.minShort', { amount: formatAmount(minOrder.minimum), short: formatAmount(minOrder.shortBy) })}
                </span>
              )
              : null}
            {opportunityLines > 0
              ? <span className="store-reorder-sub">{tr('foot.withOpportunities', { count: opportunityLines, total: formatQuantity(opportunityLines) })}</span>
              : null}
            {isWarehouse ? <span className="store-reorder-sub">{tr('foot.cartHint')}</span> : null}
            <span className="store-reorder-foot-actions">
              {isWarehouse ? null : <Button disabled={totals.lineCount === 0 || reloading} onClick={copyOrder}>{tr('copy.action')}</Button>}
              <Button
                loading={busy === 'export'}
                disabled={(items.length === 0 && totals.lineCount === 0) || reloading}
                onClick={() => void exportItems()}
              >
                {tr('export.action')}
              </Button>
              {isWarehouse
                ? (
                  <Button
                    type="primary"
                    loading={busy === 'cart'}
                    disabled={totals.lineCount === 0 || busy !== null || reloading}
                    onClick={addToCart}
                  >
                    {tr('cart.action')}
                  </Button>
                )
                : (
                  <Button
                    type="primary"
                    loading={busy === 'place'}
                    disabled={totals.lineCount === 0 || busy !== null || reloading}
                    onClick={place}
                  >
                    {tr('place.action')}
                  </Button>
                )}
            </span>
          </div>
        ) : null}
      </section>

      <OpportunityBlock
        storeCode={storeCode}
        supplier={supplier}
        list={opportunitiesRequest.data}
        loading={opportunitiesRequest.loading}
        loadError={opportunitiesError}
        thresholds={thresholds}
        canManage={canManage}
        canSeeCost={canSeeCost}
        tr={tr}
        errorText={errorText}
        onReload={opportunitiesRequest.reload}
        onShowAll={() => setLimit(OPPORTUNITY_LIMIT_MAX)}
        onChanged={onChanged}
      />

      {isWarehouse ? null : (
        <PlacedOrdersDrawer
          storeCode={storeCode}
          supplier={supplier}
          open={placedOpen && active}
          version={version}
          today={today}
          tr={tr}
          errorText={errorText}
          onClose={() => setPlacedOpen(false)}
          onChanged={onChanged}
        />
      )}
    </div>
  )
}
