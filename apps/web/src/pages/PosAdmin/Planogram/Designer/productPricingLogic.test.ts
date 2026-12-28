import assert from 'node:assert/strict'
import type { PlanogramProductPricingItemDto } from '../../../../types/planogramPricing'
import { PRICE_NOTIFICATION_HEADER } from '../../../../utils/priceNotification'
import type { ProductActionAccess } from './productActions'
import {
  buildPricingPlan,
  formatPrice,
  formatRatePercent,
  isDiscountEdited,
  isPlanEmpty,
  isRetailPriceEdited,
  missingStoreCount,
  PLANOGRAM_CHANGE_SOURCE,
  PLANOGRAM_PRICE_SYNC_DEFAULT,
  pricingBaseline,
  pricingNotes,
  pricingPreviewKind,
  retailPriceBefore,
  runPricingPlan,
  sameMoney,
  type PricingDraft,
  type PricingPlan,
  type PricingServices,
} from './productPricingLogic'
import { DEFAULT_RETAIL_PRICE_SYNC_CHOICE } from '../../../Warehouse/Products/retailPriceSyncOptions'

// 「改价 / 打折」弹窗的纯逻辑：
// 0) 和原入口不同的两处——两个开关的默认值、审计来源；
// 1) 输入框初值——价签价和任务目标价不一致时，新零售价留空，必须自己填；
// 2) 这次到底改了什么——没改的不发请求；
// 3) 该发哪些请求——按角色和有没有仓库商品记录把关，两个开关一律显式发送；
// 4) 怎么发——先改价、再改建议折扣，都带审计来源；通知汇总以最后一个带汇总的响应为准；失败的处理和原入口一样；
// 5) 保存前按两个开关的勾选情况要提醒什么、预告用哪句话。

function item(overrides: Partial<PlanogramProductPricingItemDto> = {}): PlanogramProductPricingItemDto {
  return {
    productCode: 'P1',
    productRetailPrice: 10,
    hasWarehouseProduct: true,
    warehouseRetailPrice: 10,
    targetRetailPrice: 10,
    suggestedDiscountRate: null,
    grade: null,
    gradeId: null,
    stores: { storeCount: 28, autoPricingStoreCount: 0, specialStoreCount: 0, discountedStoreCount: 0, minRetailPrice: 10, maxRetailPrice: 10, priceGroups: [{ retailPrice: 10, storeCount: 28 }], otherPriceStoreCount: 0, discountGroups: [{ discountRate: 0, storeCount: 28 }], otherDiscountStoreCount: 0 },
    pendingPriceUpdateStores: 0,
    pendingLabelOnlyStores: 0,
    ...overrides,
  }
}
const stores = (overrides: Partial<PlanogramProductPricingItemDto['stores']>) => ({ ...item().stores, ...overrides })
const FULL: ProductActionAccess = { canChangePrice: true, canChangeDiscount: true, canChangeGrade: true }
const STAFF: ProductActionAccess = { canChangePrice: false, canChangeDiscount: true, canChangeGrade: false }
const NONE: ProductActionAccess = { canChangePrice: false, canChangeDiscount: false, canChangeGrade: false }
const BOTH = { syncStoreRetailPrices: true, generateTasks: true }
const draft = (overrides: Partial<PricingDraft> = {}): PricingDraft => ({ retailPrice: 10, discountPercent: null, sync: BOTH, ...overrides })

// ---------- 0) 和原入口不同的两处 ----------
// 默认不同步分店零售价、生成价格任务（用户 2026-12-28 定）；仓库商品页自己的默认值（都勾）没有被连带改掉
assert.deepEqual({ ...PLANOGRAM_PRICE_SYNC_DEFAULT }, { syncStoreRetailPrices: false, generateTasks: true })
assert.deepEqual({ ...DEFAULT_RETAIL_PRICE_SYNC_CHOICE }, { syncStoreRetailPrices: true, generateTasks: true })
assert.ok(Object.isFrozen(PLANOGRAM_PRICE_SYNC_DEFAULT), '默认值是共用的常量，不能被某次打开的弹窗改掉')
// 审计来源代码：后端改价接口只认这个写法
assert.equal(PLANOGRAM_CHANGE_SOURCE, 'Planogram')

// ---------- 金额比较 ----------
assert.ok(sameMoney(12.3, 12.300000001) && sameMoney(null, undefined) && sameMoney(0, 0))
assert.ok(!sameMoney(12.3, 12.31) && !sameMoney(0, null) && !sameMoney(10, null), '0 元和没有价不是一回事')

// ---------- 1) 输入框初值 ----------
assert.deepEqual(pricingBaseline(item()), { tagPrice: 10, targetPrice: 10, pricesAgree: true, initialRetailPrice: 10, initialDiscountPercent: null })
// 仓库零售价没填：任务按主档价比较，两个价算一致
assert.deepEqual(pricingBaseline(item({ warehouseRetailPrice: null })), { tagPrice: 10, targetPrice: 10, pricesAgree: true, initialRetailPrice: 10, initialDiscountPercent: null })
// 价签（主档）10、仓库 12：不一致，新零售价留空
const split = item({ productRetailPrice: 10, warehouseRetailPrice: 12, targetRetailPrice: 12 })
assert.deepEqual(pricingBaseline(split), { tagPrice: 10, targetPrice: 12, pricesAgree: false, initialRetailPrice: null, initialDiscountPercent: null })
// 建议折扣：未设置 / 明确无折扣 / 减 20% 是三种不同的初值
assert.equal(pricingBaseline(item({ suggestedDiscountRate: null })).initialDiscountPercent, null)
assert.equal(pricingBaseline(item({ suggestedDiscountRate: 0 })).initialDiscountPercent, 0)
assert.equal(pricingBaseline(item({ suggestedDiscountRate: 0.2 })).initialDiscountPercent, 20)
assert.equal(pricingBaseline(item({ suggestedDiscountRate: 0.125 })).initialDiscountPercent, 12.5)

// ---------- 2) 这次到底改了什么 ----------
const same = pricingBaseline(item())
assert.ok(!isRetailPriceEdited(same, 10) && !isRetailPriceEdited(same, 10.0000001), '和当前价一样不算改')
assert.ok(!isRetailPriceEdited(same, null) && !isRetailPriceEdited(same, undefined), '没填不算改')
assert.ok(!isRetailPriceEdited(same, Number.NaN) && !isRetailPriceEdited(same, -1), '不是有效金额不算改')
assert.ok(isRetailPriceEdited(same, 12.99) && isRetailPriceEdited(same, 0), '改成别的价（包括 0）算改')
const differ = pricingBaseline(split)
assert.ok(isRetailPriceEdited(differ, 10), '两个价不一致：填价签上的那个价也算改（仓库价会跟着变）')
assert.ok(isRetailPriceEdited(differ, 12), '两个价不一致：填仓库的那个价也算改（主档价和价签会跟着变）')
assert.ok(!isRetailPriceEdited(differ, null), '两个价不一致但没填：不改')
// 通知里「零售价 A → B」的 A：平时是价签价；两个价不一致、新价等于价签价时，变的是仓库零售价
assert.equal(retailPriceBefore(item(), 12.99), 10)
assert.equal(retailPriceBefore(split, 11), 10, '两个价不一致、填了第三个价：从价签价说起')
assert.equal(retailPriceBefore(split, 12), 10, '改成仓库的那个价：价签从 10 变 12')
assert.equal(retailPriceBefore(split, 10), 12, '改成价签上的那个价：变的是仓库价 12 → 10，不能写成 10 → 10')
assert.ok(!isDiscountEdited(same, null) && !isDiscountEdited(same, undefined), '原来没设、现在留空：没改')
assert.ok(isDiscountEdited(same, 0), '原来没设、现在填 0（明确无折扣）：改了')
assert.ok(isDiscountEdited(pricingBaseline(item({ suggestedDiscountRate: 0 })), null), '原来是 0、现在留空（改回未设置）：改了')
assert.ok(!isDiscountEdited(pricingBaseline(item({ suggestedDiscountRate: 0.2 })), 20) && isDiscountEdited(pricingBaseline(item({ suggestedDiscountRate: 0.2 })), 25))

// ---------- 3) 该发哪些请求 ----------
assert.deepEqual(buildPricingPlan(item(), FULL, draft()), { price: null, discount: null }, '什么都没改：不发请求')
assert.ok(isPlanEmpty(buildPricingPlan(item(), FULL, draft())))
assert.deepEqual(buildPricingPlan(item(), FULL, draft({ retailPrice: 12.99 })), { price: { oemPrice: 12.99, syncStoreRetailPrices: true, generateTasks: true }, discount: null }, '只改价：两个开关显式带上')
assert.deepEqual(
  buildPricingPlan(item(), FULL, draft({ retailPrice: 12.99, sync: { syncStoreRetailPrices: false, generateTasks: true } })).price,
  { oemPrice: 12.99, syncStoreRetailPrices: false, generateTasks: true },
  '不勾同步：发 false，不是省略（省略的话后端按勾选处理，会把分店价都改掉）',
)
assert.deepEqual(
  buildPricingPlan(item(), FULL, draft({ retailPrice: 12.99, sync: { syncStoreRetailPrices: false, generateTasks: false } })).price,
  { oemPrice: 12.99, syncStoreRetailPrices: false, generateTasks: false },
)
assert.deepEqual(buildPricingPlan(item(), FULL, draft({ discountPercent: 20 })), { price: null, discount: { suggestedDiscountRate: 0.2 } }, '只打折：不发改价请求')
assert.deepEqual(buildPricingPlan(item(), FULL, draft({ discountPercent: 0 })).discount, { suggestedDiscountRate: 0 }, '填 0 = 明确无折扣')
assert.deepEqual(buildPricingPlan(item({ suggestedDiscountRate: 0.2 }), FULL, draft({ discountPercent: null })).discount, { suggestedDiscountRate: null }, '清空 = 改回未设置')
assert.deepEqual(
  buildPricingPlan(item(), FULL, draft({ retailPrice: 12.99, discountPercent: 12.5 })),
  { price: { oemPrice: 12.99, syncStoreRetailPrices: true, generateTasks: true }, discount: { suggestedDiscountRate: 0.125 } },
  '两样都改',
)
// 两个价不一致、没填新零售价、只改折扣：不动价格
assert.deepEqual(buildPricingPlan(split, FULL, draft({ retailPrice: null, discountPercent: 10 })), { price: null, discount: { suggestedDiscountRate: 0.1 } })
// 角色把关：仓库员工只发建议折扣；没有角色的什么都不发
assert.deepEqual(buildPricingPlan(item(), STAFF, draft({ retailPrice: 12.99, discountPercent: 20 })), { price: null, discount: { suggestedDiscountRate: 0.2 } })
assert.ok(isPlanEmpty(buildPricingPlan(item(), NONE, draft({ retailPrice: 12.99, discountPercent: 20 }))))
// 没有仓库商品记录：两样都不发（改价接口会报找不到）
assert.ok(isPlanEmpty(buildPricingPlan(item({ hasWarehouseProduct: false, warehouseRetailPrice: null }), FULL, draft({ retailPrice: 12.99, discountPercent: 20 }))))

// ---------- 4) 怎么发 ----------
type Call = ['price', string, unknown] | ['discount', unknown]
/** 带着分店通知汇总响应头的假响应；summary 为 null 时不带这个头。 */
const responseWith = (summary: Record<string, number> | null) => ({ headers: { get: (name: string) => (summary && name.toLowerCase() === PRICE_NOTIFICATION_HEADER ? JSON.stringify(summary) : null) } }) as unknown as Response
function fakeServices(options: { priceSummary?: Record<string, number> | null; discountSummary?: Record<string, number> | null; failPrice?: boolean; failDiscount?: boolean } = {}) {
  const calls: Call[] = []
  const services: PricingServices = {
    patchWarehouseProduct: async (productCode, payload, { onResponse }) => {
      calls.push(['price', productCode, payload])
      if (options.failPrice) throw new Error('改价失败')
      onResponse(responseWith(options.priceSummary ?? null))
    },
    setSuggestedDiscounts: async (payload, { onResponse }) => {
      calls.push(['discount', payload])
      if (options.failDiscount) throw new Error('折扣失败')
      onResponse(responseWith(options.discountSummary ?? null))
    },
  }
  return { calls, services }
}
const PRICE_ONLY: PricingPlan = { price: { oemPrice: 12.99, syncStoreRetailPrices: true, generateTasks: true }, discount: null }
const DISCOUNT_ONLY: PricingPlan = { price: null, discount: { suggestedDiscountRate: 0.2 } }
const PRICE_AND_DISCOUNT: PricingPlan = { price: PRICE_ONLY.price, discount: DISCOUNT_ONLY.discount }

// 只改价：两个开关照计划发，另带审计来源 Planogram（修改记录和价格任务里显示成「商品陈列图」）
{
  const { calls, services } = fakeServices({ priceSummary: { labelOnlyStores: 27, skippedSpecialStores: 1 } })
  const outcome = await runPricingPlan(services, 'P1', PRICE_ONLY)
  assert.deepEqual(calls, [['price', 'P1', { oemPrice: 12.99, syncStoreRetailPrices: true, generateTasks: true, source: 'Planogram' }]])
  assert.deepEqual([outcome.savedRetailPrice, outcome.discountSaved, outcome.discountError], [12.99, false, null])
  assert.deepEqual([outcome.summary?.labelOnlyStores, outcome.summary?.skippedSpecialStores, outcome.summary?.hasAny], [27, 1, true])
}
// 默认做法（不同步、只生成任务）：发出去的就是 false / true，不省略
{
  const { calls, services } = fakeServices({ priceSummary: { needsPriceUpdateStores: 27 } })
  const plan = buildPricingPlan(item(), FULL, draft({ retailPrice: 12.99, sync: { ...PLANOGRAM_PRICE_SYNC_DEFAULT } }))
  const outcome = await runPricingPlan(services, 'P1', plan)
  assert.deepEqual(calls, [['price', 'P1', { oemPrice: 12.99, syncStoreRetailPrices: false, generateTasks: true, source: 'Planogram' }]])
  assert.equal(outcome.summary?.needsPriceUpdateStores, 27)
}
// 只打折：来源同样是 Planogram，只带这一个商品
{
  const { calls, services } = fakeServices({ discountSummary: { needsPriceUpdateStores: 30 } })
  const outcome = await runPricingPlan(services, 'P1', DISCOUNT_ONLY)
  assert.deepEqual(calls, [['discount', { productCodes: ['P1'], suggestedDiscountRate: 0.2, source: 'Planogram' }]])
  assert.deepEqual([outcome.savedRetailPrice, outcome.discountSaved, outcome.discountError, outcome.summary?.needsPriceUpdateStores], [null, true, null, 30])
}
// 清除建议折扣：发 null
{
  const { calls, services } = fakeServices()
  await runPricingPlan(services, 'P1', { price: null, discount: { suggestedDiscountRate: null } })
  assert.deepEqual(calls, [['discount', { productCodes: ['P1'], suggestedDiscountRate: null, source: 'Planogram' }]])
}
// 两样都改：先改价、再改折扣；汇总以后一个为准，不相加
{
  const { calls, services } = fakeServices({ priceSummary: { labelOnlyStores: 27 }, discountSummary: { needsPriceUpdateStores: 30, labelOnlyStores: 2 } })
  const outcome = await runPricingPlan(services, 'P1', PRICE_AND_DISCOUNT)
  assert.deepEqual(calls.map((call) => call[0]), ['price', 'discount'])
  assert.deepEqual([outcome.summary?.needsPriceUpdateStores, outcome.summary?.labelOnlyStores], [30, 2], '不是 27 + 2')
  assert.deepEqual([outcome.savedRetailPrice, outcome.discountSaved], [12.99, true])
}
// 后一个响应不带汇总：保留前一个的
{
  const { services } = fakeServices({ priceSummary: { labelOnlyStores: 27 }, discountSummary: null })
  assert.equal((await runPricingPlan(services, 'P1', PRICE_AND_DISCOUNT)).summary?.labelOnlyStores, 27)
}
// 都不带汇总（比如没有任何分店受影响时后端不回这个头）：没有汇总
assert.equal((await runPricingPlan(fakeServices().services, 'P1', PRICE_ONLY)).summary, null)
// 改价失败：抛出，折扣不再发
{
  const { calls, services } = fakeServices({ failPrice: true })
  await assert.rejects(runPricingPlan(services, 'P1', PRICE_AND_DISCOUNT), /改价失败/)
  assert.deepEqual(calls.map((call) => call[0]), ['price'])
}
// 价改好了、折扣没存上：不抛（价已经生效），把错误带回去提示；汇总还是改价那次的
{
  const { services } = fakeServices({ priceSummary: { labelOnlyStores: 27 }, failDiscount: true })
  const outcome = await runPricingPlan(services, 'P1', PRICE_AND_DISCOUNT)
  assert.deepEqual([outcome.savedRetailPrice, outcome.discountSaved, outcome.summary?.labelOnlyStores], [12.99, false, 27])
  assert.match(String(outcome.discountError), /折扣失败/)
}
// 这次只改折扣、没存上：抛出（什么都没保存）
await assert.rejects(runPricingPlan(fakeServices({ failDiscount: true }).services, 'P1', DISCOUNT_ONLY), /折扣失败/)
// 空计划：一个请求都不发
{
  const { calls, services } = fakeServices()
  assert.deepEqual(await runPricingPlan(services, 'P1', { price: null, discount: null }), { savedRetailPrice: null, discountSaved: false, discountError: null, summary: null })
  assert.deepEqual(calls, [])
}

// ---------- 5) 保存前要提醒什么 ----------
const mixed = item({ stores: stores({ storeCount: 28, autoPricingStoreCount: 2, specialStoreCount: 1 }) })
assert.equal(missingStoreCount(mixed, 30), 2)
assert.equal(missingStoreCount(mixed, 20), 0, '不会出现负数')
// 默认做法（不同步、只生成任务）：分店价不动；自动定价和特殊商品的店不收任务，没有需要醒目提示的
assert.deepEqual(pricingNotes(mixed, 30, PLANOGRAM_PRICE_SYNC_DEFAULT).map((note) => [note.kind, note.count, note.warn]), [
  ['taskOnly', 0, false], ['taskSkipsAutoPricing', 2, false], ['taskSkipsSpecial', 1, false],
])
// 两个都勾（要自己勾上同步）：30 家全改；自动定价的、特殊商品的、还没有价格的都要说；特殊商品那条要醒目
assert.deepEqual(pricingNotes(mixed, 30, BOTH), [
  { kind: 'syncAll', count: 30, warn: false },
  { kind: 'syncAutoPricing', count: 2, warn: false },
  { kind: 'syncSpecial', count: 1, warn: true },
  { kind: 'syncMissing', count: 2, warn: false },
])
// 没有这些特殊情况的商品：只有一条
assert.deepEqual(pricingNotes(item({ stores: stores({ storeCount: 30 }) }), 30, BOTH), [{ kind: 'syncAll', count: 30, warn: false }])
// 勾同步、不生成任务：价格立即生效，价签没人换
assert.deepEqual(pricingNotes(mixed, 30, { syncStoreRetailPrices: true, generateTasks: false }).map((note) => [note.kind, note.warn]), [
  ['syncAll', false], ['syncAutoPricing', false], ['syncSpecial', true], ['syncMissing', false], ['noLabelTask', true],
])
// 不同步、只生成任务：分店价不动；自动定价和特殊商品的店不收任务
assert.deepEqual(pricingNotes(mixed, 30, { syncStoreRetailPrices: false, generateTasks: true }), [
  { kind: 'taskOnly', count: 0, warn: false },
  { kind: 'taskSkipsAutoPricing', count: 2, warn: false },
  { kind: 'taskSkipsSpecial', count: 1, warn: false },
])
assert.deepEqual(pricingNotes(item(), 30, { syncStoreRetailPrices: false, generateTasks: true }), [{ kind: 'taskOnly', count: 0, warn: false }])
// 两个都不勾：只改总部的价
assert.deepEqual(pricingNotes(mixed, 30, { syncStoreRetailPrices: false, generateTasks: false }), [{ kind: 'headOfficeOnly', count: 0, warn: true }])

// 保存前预告用哪句话：数字是同一个，说法跟着两个开关走
assert.equal(pricingPreviewKind(true, PLANOGRAM_PRICE_SYNC_DEFAULT), 'taskOnly', '默认做法：N 家会收到「改价格」任务')
assert.equal(pricingPreviewKind(true, BOTH), 'syncAndLabel', '两个都勾：用原入口那句「自动下发 + 待换标签」')
assert.equal(pricingPreviewKind(true, { syncStoreRetailPrices: true, generateTasks: false }), 'none', '不生成任务：没有任务可预告')
assert.equal(pricingPreviewKind(true, { syncStoreRetailPrices: false, generateTasks: false }), 'none')
// 这次没改零售价（只改建议折扣）：开关不出现，也不影响预告
assert.equal(pricingPreviewKind(false, PLANOGRAM_PRICE_SYNC_DEFAULT), 'discountOnly')
assert.equal(pricingPreviewKind(false, { syncStoreRetailPrices: false, generateTasks: false }), 'discountOnly')

// ---------- 显示 ----------
assert.equal(formatPrice(12.5), '$12.50')
assert.equal(formatPrice(0), '$0.00')
assert.equal(formatPrice(null), '--')
assert.equal(formatPrice(undefined), '--')
assert.equal(formatRatePercent(0.2), '20%')
assert.equal(formatRatePercent(0.125), '12.5%')
assert.equal(formatRatePercent(0), '0%')

console.log('productPricingLogic.test: ok')
