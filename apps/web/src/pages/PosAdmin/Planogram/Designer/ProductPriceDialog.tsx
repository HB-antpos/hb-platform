import { Alert, Button, Form, InputNumber, Modal, Space, Spin, Tag, Typography, message, notification } from 'antd'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { registerPageMessages } from '../../../../i18n/registerPageMessages'
import { getProductPricing } from '../../../../services/planogramPricingService'
import { previewPriceNotification, setSuggestedDiscounts } from '../../../../services/storePriceUpdateTaskService'
import { patchWarehouseProduct } from '../../../../services/warehouseProductService'
import type { ProductSpecListItemDto } from '../../../../types/planogram'
import type { PlanogramProductPricingItemDto } from '../../../../types/planogramPricing'
import {
  buildPriceNotificationPreviewText,
  buildPriceNotificationView,
  buildPriceUpdateTasksLink,
  computeSuggestedDiscountedPrice,
  type PriceNotificationPreview,
} from '../../../../utils/priceNotification'
import priceNotificationEn from '../../../Warehouse/Products/priceNotificationMessages.en.json'
import priceNotificationZh from '../../../Warehouse/Products/priceNotificationMessages.zh.json'
import RetailPriceSyncOptionsField, { type RetailPriceSyncMessageKeys } from '../../../Warehouse/Products/RetailPriceSyncOptionsField'
import { planogramErrorText, resolvePlanogramError } from '../planogramLogic'
import { usePlanogramRequest } from '../usePlanogramRequest'
import type { ProductActionAccess, ProductRowPatch } from './productActions'
import {
  buildPricingPlan,
  formatPrice,
  formatRatePercent,
  isPlanEmpty,
  missingStoreCount,
  PLANOGRAM_PRICE_SYNC_DEFAULT,
  pricingBaseline,
  pricingNotes,
  pricingPreviewKind,
  retailPriceBefore,
  runPricingPlan,
  type PricingDraft,
  type PricingNoteKind,
  type PricingOutcome,
} from './productPricingLogic'
import './productActions.css'

// 分店通知的汇总 / 预告 / 建议折扣这几句话用原入口（仓库商品）的同一份文案，免得两处说法不一样。
// 这份文案原本只随仓库商品页加载：这里跟着本弹窗的代码块再注册一次（重复注册幂等）。
registerPageMessages({ zh: priceNotificationZh, en: priceNotificationEn })

// 两个开关的四句话和仓库商品页一字不差，放在陈列图自己的文案文件里（契约测试会比对两边是否一致）。
const SYNC_MESSAGE_KEYS: RetailPriceSyncMessageKeys = {
  syncStoreRetailPrices: 'planogram.designer.productActions.sync.syncStoreRetailPrices',
  syncStoreRetailPricesHint: 'planogram.designer.productActions.sync.syncStoreRetailPricesHint',
  generateTasks: 'planogram.designer.productActions.sync.generateTasks',
  generateTasksHint: 'planogram.designer.productActions.sync.generateTasksHint',
}

// 文案键必须以带引号的字面量出现：契约测试按这个形式静态扫描，才能发现缺失键。
const NOTE_KEYS: Record<PricingNoteKind, string> = {
  syncAll: 'planogram.designer.productActions.notes.syncAll',
  syncAutoPricing: 'planogram.designer.productActions.notes.syncAutoPricing',
  syncSpecial: 'planogram.designer.productActions.notes.syncSpecial',
  syncMissing: 'planogram.designer.productActions.notes.syncMissing',
  noLabelTask: 'planogram.designer.productActions.notes.noLabelTask',
  taskOnly: 'planogram.designer.productActions.notes.taskOnly',
  taskSkipsAutoPricing: 'planogram.designer.productActions.notes.taskSkipsAutoPricing',
  taskSkipsSpecial: 'planogram.designer.productActions.notes.taskSkipsSpecial',
  headOfficeOnly: 'planogram.designer.productActions.notes.headOfficeOnly',
}

/** 保存前预告的防抖时间（和原入口一样）。 */
const PREVIEW_DELAY_MS = 500

interface ProductPriceDialogProps {
  productCode: string
  /** 设计器里这个商品的资料（标题用）；不在了为 null。 */
  row: ProductSpecListItemDto | null
  language: string
  access: ProductActionAccess
  /** 保存成功：改了零售价就带上新价，设计器据此刷新价签。 */
  onSaved: (productCode: string, patch: ProductRowPatch) => void
  onClose: () => void
}

type Translate = (key: string, options?: Record<string, unknown>) => string

function initialDraft(item: PlanogramProductPricingItemDto): PricingDraft {
  const baseline = pricingBaseline(item)
  // 两个开关每次打开都回到陈列图自己的默认值：不同步分店零售价、生成价格任务
  return { retailPrice: baseline.initialRetailPrice, discountPercent: baseline.initialDiscountPercent, sync: { ...PLANOGRAM_PRICE_SYNC_DEFAULT } }
}

function discountText(rate: number | null, t: Translate): string {
  return rate === null ? t('warehouse.priceNotification.notSet') : formatRatePercent(rate)
}

/**
 * 改价、只生成任务时的预告：分店价不动，N 家会收到「改价格」任务。
 * 「M 家为特殊商品将跳过」那半句和句号沿用原入口的（这种做法下它们的价格确实不动，说法是准的）。
 */
function taskOnlyPreviewText(preview: PriceNotificationPreview, t: Translate): string | null {
  if (preview.affectedStores <= 0) return null
  const skipped = preview.skippedSpecialStores > 0
    ? t('warehouse.priceNotification.previewSkipped', { count: preview.skippedSpecialStores })
    : ''
  return `${t('planogram.designer.productActions.previewTaskOnly', { count: preview.affectedStores })}${skipped}${t('warehouse.priceNotification.previewEnd')}`
}

/** 现状：价签价 / 仓库价 / 建议折扣，各分店现价和折扣怎么分布，有哪些未完成的任务。 */
function CurrentPricing({ item, activeStoreCount, onViewTasks }: { item: PlanogramProductPricingItemDto; activeStoreCount: number; onViewTasks: () => void }) {
  const { t } = useTranslation()
  const { stores } = item
  const missing = missingStoreCount(item, activeStoreCount)
  const flags = [
    t('planogram.designer.productActions.current.activeStores', { count: activeStoreCount }),
    stores.autoPricingStoreCount > 0 ? t('planogram.designer.productActions.current.autoPricing', { count: stores.autoPricingStoreCount }) : '',
    stores.specialStoreCount > 0 ? t('planogram.designer.productActions.current.special', { count: stores.specialStoreCount }) : '',
  ].filter(Boolean)
  const pending = [
    item.pendingPriceUpdateStores > 0 ? t('planogram.designer.productActions.current.pendingPriceUpdate', { count: item.pendingPriceUpdateStores }) : '',
    item.pendingLabelOnlyStores > 0 ? t('planogram.designer.productActions.current.pendingLabelOnly', { count: item.pendingLabelOnlyStores }) : '',
  ].filter(Boolean)
  return (
    <section className="planogram-price-now" aria-label={t('planogram.designer.productActions.current.title')}>
      <dl className="planogram-price-now-figures">
        <div><dt>{t('planogram.designer.productActions.current.tagPrice')}</dt><dd className="planogram-mono">{formatPrice(item.productRetailPrice)}</dd></div>
        <div><dt>{t('planogram.designer.productActions.current.warehousePrice')}</dt><dd className="planogram-mono">{formatPrice(item.warehouseRetailPrice)}</dd></div>
        <div><dt>{t('planogram.designer.productActions.current.suggestedDiscount')}</dt><dd>{discountText(item.suggestedDiscountRate, t)}</dd></div>
      </dl>
      <div className="planogram-price-now-row">
        <span className="planogram-price-now-label">{t('planogram.designer.productActions.current.storePrices')}</span>
        <span className="planogram-price-chips">
          {stores.priceGroups.map((group) => (
            <Tag key={String(group.retailPrice)} className="planogram-mono">
              {group.retailPrice === null
                ? t('planogram.designer.productActions.current.noPriceGroup', { count: group.storeCount })
                : t('planogram.designer.productActions.current.storeGroup', { price: formatPrice(group.retailPrice), count: group.storeCount })}
            </Tag>
          ))}
          {stores.otherPriceStoreCount > 0 ? <Tag>{t('planogram.designer.productActions.current.otherPrices', { count: stores.otherPriceStoreCount })}</Tag> : null}
          {missing > 0 ? <Tag>{t('planogram.designer.productActions.current.missingStores', { count: missing })}</Tag> : null}
        </span>
      </div>
      {stores.discountedStoreCount > 0 ? (
        <div className="planogram-price-now-row">
          <span className="planogram-price-now-label">{t('planogram.designer.productActions.current.storeDiscounts')}</span>
          <span className="planogram-price-chips">
            {stores.discountGroups.map((group) => (
              <Tag key={group.discountRate} className="planogram-mono">
                {group.discountRate === 0
                  ? t('planogram.designer.productActions.current.noDiscountGroup', { count: group.storeCount })
                  : t('planogram.designer.productActions.current.discountGroup', { percent: formatRatePercent(group.discountRate), count: group.storeCount })}
              </Tag>
            ))}
            {stores.otherDiscountStoreCount > 0 ? <Tag>{t('planogram.designer.productActions.current.otherDiscounts', { count: stores.otherDiscountStoreCount })}</Tag> : null}
          </span>
        </div>
      ) : null}
      <div className="planogram-muted-text planogram-small">{flags.join(' · ')}</div>
      {pending.length > 0 ? (
        <div className="planogram-small">
          <span className="planogram-muted-text">{t('planogram.designer.productActions.current.pending')}</span>{' '}
          {pending.join(' · ')}{' '}
          <Button type="link" size="small" className="planogram-inline-link" onClick={onViewTasks}>{t('warehouse.priceNotification.viewTasks')}</Button>
        </div>
      ) : null}
    </section>
  )
}

/**
 * 设计器里的「改价 / 打折」弹窗：先看这个商品的定价现状，再改零售价和建议折扣。
 * 保存走的是仓库商品页在用的两个接口（改价、建议折扣），分店收到的任务、通知汇总和在那边改完全一样；
 * 这里多做的只是把分店现价分布和两个开关在这个商品上的后果写出来。
 */
export default function ProductPriceDialog({ productCode, row, language, access, onSaved, onClose }: ProductPriceDialogProps) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const request = usePlanogramRequest(`pricing:${productCode}`, (signal) => getProductPricing([productCode], signal))
  const activeStoreCount = request.data?.activeStoreCount ?? 0
  const item = request.data?.items.find((candidate) => candidate.productCode === productCode) ?? null
  // 用户动过才存进 state；没动过就一直跟着取到的现状（重试之后初值也跟着换）
  const [edited, setEdited] = useState<PricingDraft | null>(null)
  const draft = edited ?? (item ? initialDraft(item) : null)
  const [saving, setSaving] = useState(false)
  const [preview, setPreview] = useState<{ preview: PriceNotificationPreview; retailPriceChanged: boolean } | null>(null)

  const plan = item && draft ? buildPricingPlan(item, access, draft) : null
  const priceEdited = plan?.price != null
  const canSave = plan !== null && !isPlanEmpty(plan)
  // 预告只跟「要改成什么」有关，和两个开关无关：键不变就不重新请求
  const previewKey = plan && canSave ? `${plan.price ? plan.price.oemPrice : ''}|${plan.discount ? String(plan.discount.suggestedDiscountRate) : ''}` : ''
  useEffect(() => {
    setPreview(null)
    if (!plan || !previewKey) return undefined
    const controller = new AbortController()
    const retailPriceChanged = plan.price !== null
    const timer = window.setTimeout(() => {
      previewPriceNotification({
        productCode,
        retailPrice: plan.price ? plan.price.oemPrice : undefined,
        suggestedDiscountSpecified: plan.discount !== null,
        suggestedDiscountRate: plan.discount ? plan.discount.suggestedDiscountRate : undefined,
      }, { signal: controller.signal })
        .then((result) => {
          if (!controller.signal.aborted) setPreview({ preview: result, retailPriceChanged })
        })
        // 预告只是提示，取不到就不显示，不能妨碍保存
        .catch(() => undefined)
    }, PREVIEW_DELAY_MS)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
    // plan 每次渲染都是新对象：按 previewKey 判断要不要重新取
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewKey, productCode])

  const itemNumber = row?.itemNumber || productCode
  const name = row ? (language.toLowerCase().startsWith('en') && row.englishName ? row.englishName : row.productName) : ''
  const errorText = (error: unknown, fallbackKey: string) => {
    const resolved = resolvePlanogramError(error)
    return resolved.kind === 'error' ? planogramErrorText(resolved, language, (key) => t(key)) : t(fallbackKey)
  }
  const goTasks = () => {
    onClose()
    navigate(buildPriceUpdateTasksLink({ tab: 'by-product', keyword: itemNumber }))
  }

  /** 保存后的分店通知汇总：内容和排版照原入口，多一句「去哪里处理」。 */
  const showNotification = (outcome: PricingOutcome, current: PlanogramProductPricingItemDto) => {
    const view = buildPriceNotificationView(outcome.summary, t)
    if (!view) return
    const lines = [
      [itemNumber, name].filter(Boolean).join(' · '),
      outcome.savedRetailPrice === null ? '' : t('warehouse.priceNotification.retailPriceLine', { from: formatPrice(retailPriceBefore(current, outcome.savedRetailPrice)), to: formatPrice(outcome.savedRetailPrice) }),
      outcome.discountSaved && plan?.discount
        ? t('warehouse.priceNotification.suggestedDiscountLine', { from: discountText(current.suggestedDiscountRate, t), to: discountText(plan.discount.suggestedDiscountRate, t) })
        : '',
      ...view.lines,
      // 同步了分店价时，汇总里的「跳过特殊商品 N 家」只是没有通知它们，价格照样改了：保存后也说清楚
      plan?.price?.syncStoreRetailPrices && (outcome.summary?.skippedSpecialStores ?? 0) > 0 ? t('planogram.designer.productActions.savedSkipNote') : '',
      view.showTasksLink ? t('planogram.designer.productActions.tasksNote') : '',
    ].filter(Boolean)
    notification[view.tone]({
      message: view.title,
      description: (
        <Space direction="vertical" size={4}>
          {lines.map((line) => <div key={line}>{line}</div>)}
          {view.tags.length > 0 ? (
            <Space size={4} wrap>
              {view.tags.map((tag) => <Tag key={tag.kind} color={tag.kind === 'priceUpdate' ? 'warning' : 'processing'}>{tag.text}</Tag>)}
            </Space>
          ) : null}
          {view.showTasksLink ? (
            <Typography.Link onClick={() => navigate(buildPriceUpdateTasksLink({ tab: 'by-product', keyword: itemNumber }))}>
              {t('warehouse.priceNotification.viewTasks')}
            </Typography.Link>
          ) : null}
        </Space>
      ),
      duration: view.tone === 'success' ? 8 : 5,
      placement: 'topRight',
    })
  }

  const handleSave = async () => {
    if (!item || !plan || isPlanEmpty(plan) || saving) return
    setSaving(true)
    try {
      const outcome = await runPricingPlan({ patchWarehouseProduct, setSuggestedDiscounts }, productCode, plan)
      if (outcome.discountError) {
        message.warning(`${t('planogram.designer.productActions.discountSaveFailed')}: ${errorText(outcome.discountError, 'planogram.designer.productActions.saveFailed')}`)
      }
      message.success(t('planogram.common.saved'))
      showNotification(outcome, item)
      onSaved(productCode, outcome.savedRetailPrice === null ? {} : { retailPrice: outcome.savedRetailPrice })
      onClose()
    } catch (error) {
      message.error(errorText(error, 'planogram.designer.productActions.saveFailed'))
      setSaving(false)
    }
  }

  const renderBody = () => {
    if (request.error) {
      return (
        <Alert
          type="error"
          showIcon
          message={t('planogram.designer.productActions.loadFailed')}
          description={errorText(request.error, 'planogram.errors.unknown')}
          action={<Button size="small" onClick={request.reload}>{t('planogram.common.retry')}</Button>}
        />
      )
    }
    if (!request.data) {
      return <Spin tip={t('planogram.designer.productActions.loading')}><div className="planogram-price-waiting" /></Spin>
    }
    if (!item || !draft) {
      return <Alert type="warning" showIcon message={t('planogram.designer.productActions.notFound')} />
    }
    const baseline = pricingBaseline(item)
    const locked = !item.hasWarehouseProduct
    const update = (patch: Partial<PricingDraft>) => setEdited({ ...draft, ...patch })
    const discountedPrice = computeSuggestedDiscountedPrice(draft.retailPrice ?? baseline.targetPrice, draft.discountPercent)
    return (
      <>
        <CurrentPricing item={item} activeStoreCount={activeStoreCount} onViewTasks={goTasks} />
        {locked ? <Alert className="planogram-modal-alert" type="warning" showIcon message={t('planogram.designer.productActions.noWarehouseProduct')} /> : null}
        {!locked && !baseline.pricesAgree ? (
          <Alert
            className="planogram-modal-alert"
            type="warning"
            showIcon
            message={t('planogram.designer.productActions.mismatch', { tag: formatPrice(baseline.tagPrice), warehouse: formatPrice(baseline.targetPrice) })}
          />
        ) : null}
        {!locked && !access.canChangePrice ? <Alert className="planogram-modal-alert" type="info" showIcon message={t('planogram.designer.productActions.discountOnlyRole')} /> : null}
        <Form layout="vertical" className="planogram-form" component="div">
          <Form.Item label={t('planogram.designer.productActions.newRetailPrice')} htmlFor="planogram-price-retail">
            <InputNumber<number>
              id="planogram-price-retail"
              className="planogram-price-input"
              min={0}
              precision={2}
              controls={false}
              prefix="$"
              value={draft.retailPrice}
              disabled={locked || !access.canChangePrice || saving}
              placeholder={baseline.pricesAgree ? undefined : t('planogram.designer.productActions.newRetailPricePlaceholder')}
              onChange={(value) => update({ retailPrice: value })}
            />
          </Form.Item>
          {priceEdited ? (
            <div className="planogram-price-sync">
              <RetailPriceSyncOptionsField value={draft.sync} messageKeys={SYNC_MESSAGE_KEYS} disabled={saving} onChange={(sync) => update({ sync })} />
              <ul className="planogram-price-notes">
                {pricingNotes(item, activeStoreCount, draft.sync).map((note) => (
                  <li key={note.kind} className={note.warn ? 'is-warn' : undefined}>{t(NOTE_KEYS[note.kind], { count: note.count })}</li>
                ))}
              </ul>
            </div>
          ) : null}
          <div className="planogram-price-discount">
            <Form.Item label={t('warehouse.priceNotification.suggestedDiscount')} htmlFor="planogram-price-discount">
              <InputNumber<number>
                id="planogram-price-discount"
                className="planogram-price-input"
                min={0}
                max={100}
                precision={2}
                controls={false}
                value={draft.discountPercent}
                disabled={locked || !access.canChangeDiscount || saving}
                placeholder={t('warehouse.priceNotification.suggestedDiscountPlaceholder')}
                onChange={(value) => update({ discountPercent: value })}
              />
            </Form.Item>
            <Form.Item label={t('warehouse.priceNotification.suggestedDiscountedPrice')}>
              <span className="planogram-price-discounted planogram-mono">{formatPrice(discountedPrice)}</span>
            </Form.Item>
          </div>
          <div className="planogram-field-note">
            {t('warehouse.priceNotification.suggestedDiscountHint')} {t('planogram.designer.productActions.discountNote')}
          </div>
        </Form>
      </>
    )
  }

  /** 保存前预告：放在滚动区外面、紧挨「保存」按钮，上面内容再长也看得到。 */
  const renderPreview = () => {
    if (!draft || !preview) return null
    // 同一个数字，按两个开关的勾选情况换说法；改价但不生成任务时没有任务可预告，不显示
    const kind = pricingPreviewKind(preview.retailPriceChanged, draft.sync)
    if (kind === 'none') return null
    const previewText = kind === 'taskOnly'
      ? taskOnlyPreviewText(preview.preview, t)
      : buildPriceNotificationPreviewText(preview.preview, preview.retailPriceChanged, t)
    if (!previewText) return null
    // 原入口那句「N 家为特殊商品将跳过」说的是不通知这些店；改零售价并同步时它们的价格照样被改，补一句免得读成价格不动
    const previewSkipNote = kind === 'syncAndLabel' && preview.preview.skippedSpecialStores > 0
      ? t('planogram.designer.productActions.previewSkipNote')
      : ''
    return (
      <Alert
        className="planogram-price-preview"
        type="info"
        showIcon
        message={previewSkipNote ? <>{previewText}<span className="planogram-price-preview-note">{previewSkipNote}</span></> : previewText}
      />
    )
  }

  return (
    <Modal
      open
      width={600}
      // 内容最多时（改了价 + 两个开关 + 逐条提醒 + 预告）比一般笔记本屏幕高：弹窗靠上放，内容区自己滚动，预告和「保存」始终看得到
      style={{ top: 40 }}
      className="planogram-price-dialog"
      title={(
        <span className="planogram-price-heading">
          {t('planogram.designer.productActions.title')}
          <span className="planogram-mono">{itemNumber}</span>
          {name ? <span className="planogram-price-heading-name">{name}</span> : null}
        </span>
      )}
      okText={t('planogram.common.save')}
      cancelText={t('planogram.common.cancel')}
      okButtonProps={{ disabled: !canSave }}
      confirmLoading={saving}
      onOk={() => void handleSave()}
      onCancel={saving ? undefined : onClose}
      maskClosable={false}
      keyboard={!saving}
    >
      <div className="planogram-price-layout">
        <div className="planogram-price-body">{renderBody()}</div>
        {renderPreview()}
      </div>
    </Modal>
  )
}
