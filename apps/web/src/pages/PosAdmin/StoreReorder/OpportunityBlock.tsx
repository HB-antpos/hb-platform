import { Button, Dropdown, Empty, InputNumber, message, Modal, Popconfirm, Tag, Tooltip } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useMemo, useRef, useState } from 'react'

import { MeasuredTable } from '../../../components/MeasuredTable'
import {
  addReorderExclusion,
  addReorderOpportunity,
  dismissReorderOpportunity,
  removeReorderOpportunity,
  saveReorderThresholds,
} from '../../../services/storeReorderService'
import type { ReorderOpportunity, ReorderOpportunityList, ReorderSupplier, ReorderThresholds } from '../../../types/storeReorder'
import { useElementWidth } from '../../DomesticPurchase/useElementWidth'
import { formatAverage, formatQuantity } from '../StoreInventory/logic'
import { EmptyCell } from '../StoreInventory/StockMarks'
import { topUpCart } from './cart'
import { arrangeColumns, canPinColumns, formatPrice, percentOf, THRESHOLD_LIMITS } from './logic'
import { labelled, LinkButton, LoadErrorAlert, ProductCell, supplierTitle } from './parts'
import type { Tr } from './text'

/** 进货价那一列的宽度：店员在班看不到进货价，这一列整列不出。 */
const COST_WIDTH = 76
/** 其余各列宽度之和。 */
const TABLE_WIDTH = 1104
const PRODUCT_WIDTH = 260
const FIRST_WIDTH = 108
const ACTIONS_WIDTH = 190
/** 够宽时固定在两头的列（商品；首批建议、操作）一共多宽 */
const PINNED_WIDTH = PRODUCT_WIDTH + FIRST_WIDTH + ACTIONS_WIDTH
/** 不够宽、不固定的时候，挪到商品后面的列 */
const FRONT_COLUMNS = ['first', 'actions']

/** 点「不要」时选的原因；存的是这句话本身。 */
const DISMISS_REASONS = ['dismiss.reasons.notSuitable', 'dismiss.reasons.soldBefore', 'dismiss.reasons.noSpace', 'dismiss.reasons.other'] as const

function dismissReasonLabel(key: (typeof DISMISS_REASONS)[number], tr: Tr): string {
  switch (key) {
    case 'dismiss.reasons.notSuitable':
      return tr('dismiss.reasons.notSuitable')
    case 'dismiss.reasons.soldBefore':
      return tr('dismiss.reasons.soldBefore')
    case 'dismiss.reasons.noSpace':
      return tr('dismiss.reasons.noSpace')
    case 'dismiss.reasons.other':
      return tr('dismiss.reasons.other')
  }
}

/** 「全部加入订货」停在了哪个商品上：报错的时候要说出是哪一个。 */
class FailedItem {
  constructor(readonly label: string, readonly cause: unknown) {}
}

/** 仓库商品已经加进了购物车，但后面的标记没做成：要告诉人货已经在购物车里了。 */
class InCartOnly {
  constructor(readonly cause: unknown) {}
}

/** 正在改的门槛：清空了（正在改）是 null。 */
type ThresholdDraft = { readonly [K in keyof ReorderThresholds]: number | null }

/** 门槛：总部能改，别人只看。店数和销量的门槛下次重新计算才生效；「不要」之后隔几天再推荐，保存后再点「不要」就按新的算。 */
function Thresholds({ thresholds, canManage, tr, errorText, onSaved }: {
  thresholds: ReorderThresholds | null
  canManage: boolean
  tr: Tr
  errorText: (error: unknown) => string | null
  onSaved: () => void
}) {
  // 没保存的改动是对着某一版门槛改的（和改过的订货数量一个做法）。门槛每次重新取回来都是新对象，
  // 数没变就接着用正在改的：不然点一下「不要」、切回这一页，都会把改到一半的数冲掉。别人改过了才作废。
  const serverKey = thresholds ? [thresholds.minStores, thresholds.minAverageSales, thresholds.dismissDays].join('|') : ''
  const [draftState, setDraftState] = useState<{ key: string; values: ThresholdDraft } | null>(null)
  const [saving, setSaving] = useState(false)
  if (!thresholds) return null
  if (!canManage) {
    return (
      <span className="store-reorder-thresholds">
        {tr('opportunities.thresholdText', {
          stores: thresholds.minStores,
          sales: formatQuantity(thresholds.minAverageSales),
          days: thresholds.dismissDays,
        })}
      </span>
    )
  }
  const draft: ThresholdDraft = draftState && draftState.key === serverKey ? draftState.values : thresholds
  const setValue = (key: keyof ReorderThresholds, value: number | null) =>
    setDraftState({ key: serverKey, values: { ...draft, [key]: value } })
  // 店数和天数是整数；店均销量可以带小数（后端只要求大于 0）。
  const number = (key: keyof ReorderThresholds, label: string, max: number, whole = true) => (
    <InputNumber
      aria-label={label}
      size="small"
      min={whole ? 1 : 0.1}
      max={max}
      precision={whole ? 0 : undefined}
      value={draft[key]}
      // 清空时先留空：马上换回原来的数的话，输入框里又是旧数，接着敲的数字会接在它后面（想把 90 改成 6，成了 906）。
      onChange={(value) => setValue(key, typeof value === 'number' ? value : null)}
      // 离开输入框还空着，才换回原来的数。
      onBlur={() => {
        if (draft[key] === null) setValue(key, thresholds[key])
      }}
    />
  )
  const { minStores, minAverageSales, dismissDays } = draft
  // 和订货参数一样：没改过就不给点保存；有一项空着也不给点。
  const dirty = minStores !== null && minAverageSales !== null && dismissDays !== null
    && (minStores !== thresholds.minStores || minAverageSales !== thresholds.minAverageSales || dismissDays !== thresholds.dismissDays)
  const save = async () => {
    if (minStores === null || minAverageSales === null || dismissDays === null) return
    setSaving(true)
    try {
      await saveReorderThresholds({ minStores, minAverageSales, dismissDays })
      message.success(tr('opportunities.thresholdSaved'))
      onSaved()
    } catch (error) {
      const text = errorText(error)
      if (text) message.error(text)
    } finally {
      setSaving(false)
    }
  }
  return (
    <span className="store-reorder-thresholds">
      <span className="store-reorder-param">
        {tr('opportunities.minStoresBefore')}
        {number('minStores', tr('opportunities.minStoresLabel'), THRESHOLD_LIMITS.maxStores)}
        {tr('opportunities.minStoresAfter')}
      </span>
      <span className="store-reorder-param">
        {tr('opportunities.minSalesBefore')}
        {number('minAverageSales', tr('opportunities.minSalesLabel'), THRESHOLD_LIMITS.maxAverageSales, false)}
        {tr('opportunities.minSalesAfter')}
      </span>
      <span className="store-reorder-param">
        {tr('opportunities.dismissBefore')}
        {number('dismissDays', tr('opportunities.dismissLabel'), THRESHOLD_LIMITS.maxDismissDays)}
        {tr('opportunities.dismissAfter')}
      </span>
      <Button size="small" loading={saving} disabled={!dirty} onClick={() => void save()}>{tr('opportunities.saveThresholds')}</Button>
    </span>
  )
}

/**
 * 「别的店好卖、本店没有」：这家供应商下面，别的店近 28 天卖得好、这家店没有库存也近半年没卖没进的商品。
 * 加入订货：澳洲供应商记进这次的订货清单（跟着「标记已下单」一起）；仓库商品当场加进订货购物车。
 * 不要：这家店一段时间内不再推荐；排除（总部）：所有分店都不再推荐。
 */
export default function OpportunityBlock({
  storeCode,
  supplier,
  list,
  loading,
  loadError,
  thresholds,
  canManage,
  canSeeCost,
  tr,
  errorText,
  onReload,
  onShowAll,
  onChanged,
}: {
  storeCode: string
  supplier: ReorderSupplier
  /** 还没取到为空 */
  list: ReorderOpportunityList | null
  loading: boolean
  loadError: string | null
  thresholds: ReorderThresholds | null
  canManage: boolean
  canSeeCost: boolean
  tr: Tr
  errorText: (error: unknown) => string | null
  onReload: () => void
  /** 先只列前面的；点了之后取完 */
  onShowAll: () => void
  /** 加入、撤回、不要、排除、改门槛之后：重新取这一块和上面的数 */
  onChanged: () => void
}) {
  const items = useMemo(() => list?.items ?? [], [list])
  const wrapRef = useRef<HTMLDivElement>(null)
  // 和推荐表一样：容器够宽，才把商品固定在左边、首批建议和操作固定在右边；不够宽就把这两列挪到商品后面。
  const pinned = canPinColumns(useElementWidth(wrapRef, TABLE_WIDTH), PINNED_WIDTH)
  // 改过的首批数量：只在页面里，点「加入订货」时才提交。清空了（正在改）记成 null：输入框留空，提交时按没改过算。
  const [quantities, setQuantities] = useState<Readonly<Record<string, number | null>>>({})
  // 正在提交的那一行（或 'all'）：提交期间整块的按钮都不能点，免得连点。
  const [busy, setBusy] = useState<string | null>(null)
  const quantityOf = (item: ReorderOpportunity) => quantities[item.productCode] ?? item.addedQuantity ?? item.firstOrderQuantity
  const recommended = items.filter((item) => item.status === 'recommended')

  /**
   * 仓库商品先加进购物车，成功了再做标记；澳洲供应商只做标记（数量记在这次的订货清单里）。
   * 加购物车是「补到这个数」：上一次加进去了但标记没做成的，再点一次不会加重。
   */
  const addOne = async (item: ReorderOpportunity) => {
    const quantity = quantityOf(item)
    if (!supplier.isWarehouse) {
      await addReorderOpportunity(storeCode, item.productCode, quantity)
      return
    }
    await topUpCart(storeCode, [{ productCode: item.productCode, quantity }])
    try {
      await addReorderOpportunity(storeCode, item.productCode, quantity)
    } catch (error) {
      // 货已经在购物车里了，只是这里没标上（比如刚重算过，这个商品不在推荐里了）：不能只报后面这一步的错。
      throw new InCartOnly(error)
    }
  }

  const run = async (key: string, action: () => Promise<void>, success: string) => {
    setBusy(key)
    try {
      await action()
      message.success(success)
    } catch (error) {
      const failed = error instanceof FailedItem ? error : null
      const cause = failed ? failed.cause : error
      const inCartOnly = cause instanceof InCartOnly
      const text = errorText(inCartOnly ? cause.cause : cause)
      if (text && inCartOnly) message.warning(labelled(failed?.label, tr('opportunities.inCartOnly', { reason: text })))
      else if (text) message.error(labelled(failed?.label, text))
    } finally {
      // 成没成都重新取：全部加入加到一半停下的，前面加进去的要显示出来；别人刚处理过、刚重算过的也换成新的。
      onChanged()
      setBusy(null)
    }
  }

  const addAll = () => {
    Modal.confirm({
      title: tr('opportunities.addAllTitle', { count: recommended.length }),
      content: supplier.isWarehouse ? tr('opportunities.addAllCart') : tr('opportunities.addAllList'),
      okText: tr('opportunities.addAll'),
      cancelText: tr('actions.cancel'),
      onOk: () => run('all', async () => {
        // 一个一个来：仓库商品要进同一张购物车，并发写会互相顶掉。哪一个没成功就停在那里。
        for (const item of recommended) {
          try {
            await addOne(item)
          } catch (error) {
            throw new FailedItem(item.itemNumber || item.productName || '', error)
          }
        }
      }, tr('opportunities.addedAll', { count: recommended.length })),
    })
  }

  const allColumns: ColumnsType<ReorderOpportunity> = [
    {
      title: tr('opportunities.columns.product'),
      key: 'product',
      width: PRODUCT_WIDTH,
      fixed: pinned ? 'left' : undefined,
      render: (_, item) => <ProductCell image={item.productImage} name={item.productName} itemNumber={item.itemNumber} />,
    },
    {
      title: tr('opportunities.columns.stores'),
      key: 'stores',
      width: 84,
      align: 'right',
      render: (_, item) => tr('opportunities.storeCount', { count: item.sellingStoreCount }),
    },
    {
      title: tr('opportunities.columns.sales'),
      key: 'sales',
      width: 112,
      align: 'right',
      render: (_, item) => formatQuantity(item.averageStoreSales28Days),
    },
    {
      title: tr('opportunities.columns.lastYear'),
      key: 'lastYear',
      width: 190,
      render: (_, item) => {
        // 建档不满一年的判断不了是不是季节货，标「新品」照常推荐。
        if (item.isNewProduct) {
          return (
            <>
              <Tag className="store-reorder-tag" color="blue">{tr('opportunities.newProduct')}</Tag>
              <small>{tr('opportunities.newProductHint')}</small>
            </>
          )
        }
        if (typeof item.lastYearForwardRatio !== 'number') return <EmptyCell />
        return (
          <>
            {tr('opportunities.yearRound')}
            <small>{tr('opportunities.forwardRatio', { percent: percentOf(item.lastYearForwardRatio) })}</small>
          </>
        )
      },
    },
    ...(canSeeCost
      ? [{
        title: tr('opportunities.columns.cost'),
        key: 'cost',
        width: COST_WIDTH,
        align: 'right' as const,
        render: (_: unknown, item: ReorderOpportunity) =>
          (typeof item.purchasePrice === 'number' ? formatPrice(item.purchasePrice) : <EmptyCell />),
      }]
      : []),
    {
      title: tr('opportunities.columns.retail'),
      key: 'retail',
      width: 76,
      align: 'right',
      render: (_, item) => (typeof item.retailPrice === 'number' ? formatPrice(item.retailPrice) : <EmptyCell />),
    },
    {
      title: tr('opportunities.columns.inner'),
      key: 'inner',
      width: 84,
      align: 'right',
      render: (_, item) => formatQuantity(item.minOrderQuantity),
    },
    {
      title: tr('opportunities.columns.first'),
      key: 'first',
      width: FIRST_WIDTH,
      // 和操作一起固定在右边：点「加入订货」的时候，加的是几个要看得见。
      fixed: pinned ? 'right' : undefined,
      render: (_, item) => (
        // 规模系数每个商品不一样（看的是在卖这个商品的那些店），所以这个数是怎么来的逐行说。
        <Tooltip
          title={tr('opportunities.firstHint', {
            daily: formatAverage(item.averageStoreDailySales),
            scale: String(Number(item.storeScaleFactor.toFixed(2))),
            days: item.coverDays,
            inner: formatQuantity(item.minOrderQuantity),
          })}
        >
          <span>
            <InputNumber
              className="store-reorder-quantity is-ordering"
              aria-label={tr('opportunities.quantityOf', { name: item.itemNumber || item.productName || '' })}
              size="small"
              min={1}
              max={99_999}
              precision={0}
              step={Math.max(1, item.minOrderQuantity)}
              // 已经加入的：数量定了，要改先撤回。
              disabled={item.status === 'added' || busy !== null}
              value={item.productCode in quantities ? quantities[item.productCode] : quantityOf(item)}
              // 清空时先留空：马上换回首批建议的话，输入框里又是旧数，接着敲的数字会接在它后面（想把 24 改成 6，成了 246）。
              onChange={(value) => setQuantities((current) => ({
                ...current,
                [item.productCode]: typeof value === 'number' ? value : null,
              }))}
              // 离开输入框还空着：当作没改过，回到首批建议。
              onBlur={() => setQuantities((current) => {
                if (current[item.productCode] !== null) return current
                const next = { ...current }
                delete next[item.productCode]
                return next
              })}
            />
          </span>
        </Tooltip>
      ),
    },
    {
      title: tr('opportunities.columns.actions'),
      key: 'actions',
      width: ACTIONS_WIDTH,
      fixed: pinned ? 'right' : undefined,
      render: (_, item) => {
        // 正在提交、或者提交完正在重新取数（表里还是旧的）时都不给点。
        const disabled = busy !== null || loading
        if (item.status === 'added') {
          return (
            <span className="store-reorder-actions">
              <span className="store-reorder-added">{supplier.isWarehouse ? tr('opportunities.inCart') : tr('opportunities.added')}</span>
              {/* 仓库商品已经进了购物车，撤回只去掉这里的标记，购物车里的要去购物车删，所以不给撤回。 */}
              {supplier.isWarehouse ? null : (
                <LinkButton
                  disabled={disabled}
                  onClick={() => void run(item.productCode, async () => {
                    await removeReorderOpportunity(storeCode, item.productCode)
                  }, tr('opportunities.removed'))}
                >
                  {tr('opportunities.remove')}
                </LinkButton>
              )}
            </span>
          )
        }
        return (
          <span className="store-reorder-actions">
            <LinkButton
              disabled={disabled}
              onClick={() => void run(item.productCode, () => addOne(item),
                supplier.isWarehouse ? tr('opportunities.addedToCart') : tr('opportunities.addedToList'))}
            >
              {tr('opportunities.add')}
            </LinkButton>
            <Dropdown
              trigger={['click']}
              disabled={disabled}
              menu={{
                items: DISMISS_REASONS.map((key) => ({ key, label: dismissReasonLabel(key, tr) })),
                onClick: ({ key }) => void run(item.productCode, async () => {
                  await dismissReorderOpportunity(storeCode, item.productCode, dismissReasonLabel(key as (typeof DISMISS_REASONS)[number], tr))
                }, tr('opportunities.dismissed')),
              }}
            >
              <LinkButton disabled={disabled} title={tr('opportunities.dismissHint')}>{tr('opportunities.dismiss')}</LinkButton>
            </Dropdown>
            {canManage ? (
              <Popconfirm
                title={tr('opportunities.excludeTitle')}
                description={tr('opportunities.excludeHint')}
                okText={tr('opportunities.exclude')}
                cancelText={tr('actions.cancel')}
                disabled={disabled}
                onConfirm={() => run(item.productCode, async () => {
                  await addReorderExclusion(item.productCode, undefined)
                }, tr('opportunities.excluded'))}
              >
                <LinkButton danger disabled={disabled}>{tr('opportunities.exclude')}</LinkButton>
              </Popconfirm>
            ) : null}
          </span>
        )
      },
    },
  ]
  const columns = arrangeColumns(allColumns, pinned, FRONT_COLUMNS)

  const total = list?.total ?? 0
  return (
    <section className="store-reorder-panel" aria-label={tr('opportunities.title')}>
      <div className="store-reorder-block-head">
        <h3 className="store-reorder-block-title">{tr('opportunities.title')}</h3>
        <span className="store-reorder-sub">
          {tr('opportunities.subtitle', { supplier: supplierTitle(supplier, tr), count: total, total: formatQuantity(total) })}
        </span>
        <Thresholds thresholds={thresholds} canManage={canManage} tr={tr} errorText={errorText} onSaved={onChanged} />
      </div>
      {loadError ? <LoadErrorAlert message={loadError} tr={tr} onRetry={onReload} /> : null}
      <div ref={wrapRef}>
        <MeasuredTable<ReorderOpportunity>
          metricId="pos-admin.store-reorder.opportunities-table"
          className="store-reorder-table"
          size="small"
          rowKey="productCode"
          loading={loading || busy === 'all'}
          columns={columns}
          dataSource={items}
          // 和推荐表一样：列宽要算数，长商品名用省略号收住。
          tableLayout="fixed"
          scroll={{ x: canSeeCost ? TABLE_WIDTH + COST_WIDTH : TABLE_WIDTH }}
          pagination={false}
          locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={tr('opportunities.empty')} /> }}
        />
      </div>
      <div className="store-reorder-foot">
        <span className="store-reorder-note">
          {/* 覆盖天数跟着供应商走，这张表里每一行都一样，取第一行的。 */}
          {items.length > 0 ? tr('opportunities.formula', { days: items[0].coverDays }) : null}
        </span>
        <span className="store-reorder-foot-actions">
          {total > items.length ? (
            <Button onClick={onShowAll}>{tr('opportunities.showAll', { count: total, total: formatQuantity(total) })}</Button>
          ) : null}
          <Button disabled={recommended.length === 0 || busy !== null || loading} onClick={addAll}>{tr('opportunities.addAll')}</Button>
        </span>
      </div>
    </section>
  )
}
