import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

import type { SyncProductsToStoresPreview, SyncProductsToStoresResult } from '../../../types/posProduct'
import {
  buildPreviewStats,
  buildRetryFailedStoresState,
  buildSyncResultView,
  buildSyncToStoresRequest,
  createDefaultSyncToStoresState,
  filterStoresByKeyword,
  filterStoresByScope,
  findRetailSourceMismatches,
  formatSyncDiscount,
  getStoreRecordCount,
  resolveMasterFieldValue,
  resolvePreviewOutcomeView,
  storesWithRecords,
  SYNC_TO_STORES_I18N,
} from './syncToStoresLogic'

const stores = [
  { label: 'Kotara', value: '1001' },
  { label: 'Glendale', value: '1002' },
  { label: 'Charlestown', value: '1003' },
]

// ---- 请求拼装 ----
{
  const defaults = createDefaultSyncToStoresState()
  assert.deepEqual(defaults.fields, ['purchasePrice', 'retailPrice', 'discountRate', 'isAutoPricing'], '默认勾选四项，特殊商品标记默认不勾')
  assert.equal(defaults.mode, 'DirectUpdate')
  assert.equal(defaults.skipSpecialProducts, true, '默认跳过特殊商品')
  assert.equal(defaults.createPriceTasks, true, '默认创建换标签任务')

  const request = buildSyncToStoresRequest(['P001'], {
    ...defaults,
    storeCodes: ['1002', '1001'],
    fields: ['isAutoPricing', 'retailPrice'],
    onlyFillEmpty: true,
  })
  assert.deepEqual(request.fields, ['retailPrice', 'isAutoPricing'], '字段按固定顺序输出')
  assert.deepEqual(request.storeCodes, ['1002', '1001'])
  assert.equal(request.onlyFillEmpty, true, '直接改价时带上只补空值')

  const notify = buildSyncToStoresRequest(['P001'], {
    ...defaults,
    storeCodes: ['1001'],
    mode: 'NotifyStores',
    onlyFillEmpty: true,
    createPriceTasks: false,
  })
  assert.equal(notify.mode, 'NotifyStores')
  assert.equal(notify.onlyFillEmpty, false, '通知模式不支持只补空值')
  assert.equal(notify.createPriceTasks, true, '通知模式全靠任务落地，任务开关恒为开')
}

// ---- 分店范围、搜索、已有记录 ----
{
  assert.deepEqual(filterStoresByScope(stores, null), stores, 'null = 不限分店')
  assert.deepEqual(filterStoresByScope(stores, [' 1002 ']).map((item) => item.value), ['1002'], '只列可管理的分店')
  assert.deepEqual(filterStoresByScope(stores, []), [], '没有可管理分店时一个都不列')
  assert.deepEqual(filterStoresByKeyword(stores, 'glen').map((item) => item.value), ['1002'], '按名称搜索不分大小写')
  assert.deepEqual(filterStoresByKeyword(stores, '1003').map((item) => item.value), ['1003'], '按分店代码搜索')
  assert.equal(getStoreRecordCount({ AB01: 2 }, 'ab01'), 2, '分店代码不分大小写')
  assert.equal(getStoreRecordCount({}, '1001'), 0)
  assert.deepEqual(storesWithRecords(stores, { '1001': 1, '1002': 0 }), ['1001'], '只选已有该商品的分店')
}

// ---- 主档值与零售价口径 ----
{
  const product = {
    productCode: 'P001',
    itemNumber: 'XP0000168',
    purchasePrice: 6.2,
    retailPrice: 15.5,
    productRetailPrice: 14.99,
    isAutoPricing: true,
    suggestedDiscountRate: null,
  }
  assert.deepEqual(resolveMasterFieldValue([product], 'retailPrice'), { kind: 'value', text: '$15.50' }, '零售价取任务口径的仓库零售价')
  assert.deepEqual(resolveMasterFieldValue([product], 'discountRate'), { kind: 'missing' }, '没设建议折扣时提示跳过')
  assert.deepEqual(resolveMasterFieldValue([product], 'isAutoPricing'), { kind: 'value', text: 'yes' })
  assert.deepEqual(
    resolveMasterFieldValue([product, { ...product, productCode: 'P002', purchasePrice: 7 }], 'purchasePrice'),
    { kind: 'mixed' },
    '多个商品取值不同时显示按各商品',
  )
  assert.deepEqual(resolveMasterFieldValue([], 'retailPrice'), { kind: 'unknown' }, '预览还没回来时不显示值')
  assert.equal(formatSyncDiscount(0.1), '10%', '折扣率 0.1 显示 10%')
  assert.deepEqual(findRetailSourceMismatches([product]).map((item) => item.productCode), ['P001'], '仓库零售价与商品管理不一致要提示')
  assert.deepEqual(findRetailSourceMismatches([{ ...product, productRetailPrice: 15.5 }]), [], '一致时不提示')
}

// ---- 预览统计与结果标签 ----
{
  const preview: SyncProductsToStoresPreview = {
    mode: 'DirectUpdate',
    totalProducts: 1,
    totalStores: 5,
    totalRows: 5,
    labelOnlyCount: 3,
    priceUpdateCount: 0,
    unchangedCount: 1,
    updatedCount: 1,
    createdCount: 1,
    skippedSpecialCount: 1,
    specialNoTaskCount: 0,
    notNotifiedCount: 0,
    taskClosedCount: 2,
    retailChangedStoreCount: 3,
    priceTasksAvailable: true,
    rowsTruncated: false,
    rows: [],
    products: [],
    storeRecordCounts: {},
  }
  const direct = buildPreviewStats(preview, 'DirectUpdate')
  assert.deepEqual(direct.map((item) => item.key), ['labelOnly', 'priceUpdate', 'unchanged', 'created', 'skippedSpecial', 'taskClosed'], '直接改价先看待换标签；0 的可选项不显示')
  assert.equal(direct.find((item) => item.key === 'unchanged')?.value, 2, '标签不变 = 不变 + 只改了非标签字段')
  const notify = buildPreviewStats({ ...preview, mode: 'NotifyStores' }, 'NotifyStores')
  assert.equal(notify[0]?.key, 'priceUpdate', '通知分店先看需改价')

  assert.deepEqual(resolvePreviewOutcomeView('LabelOnly'), { color: 'orange', key: 'LabelOnly' })
  assert.deepEqual(resolvePreviewOutcomeView('PriceUpdate'), { color: 'red', key: 'PriceUpdate' })
  assert.deepEqual(resolvePreviewOutcomeView('SomethingNew'), { color: 'default', key: 'Unchanged' }, '未知结果按不变显示')
}

// ---- 结果汇总与只重试失败的分店 ----
{
  const result: SyncProductsToStoresResult = {
    createdCount: 2,
    updatedCount: 9,
    failedCount: 1,
    errors: ['分店 1003: 套装商品正在被其他操作修改，请稍后重试'],
    mode: 'DirectUpdate',
    storeRetailPriceCreatedCount: 1,
    storeRetailPriceUpdatedCount: 6,
    skippedSpecialCount: 1,
    failedStoreCodes: ['1003'],
    priceTasks: {
      labelOnlyCreated: 5,
      priceUpdateCreated: 0,
      refreshed: 0,
      convertedToLabelOnly: 1,
      closed: 0,
      unchanged: 1,
      notNotified: 0,
      labelOnlyStoreCodes: ['1001', '1002'],
      priceUpdateStoreCodes: ['1002'],
    },
    priceTaskError: null,
  }
  const view = buildSyncResultView(result)
  assert.equal(view.updated, 6, '分店价格块只算价格行，不含多码')
  assert.equal(view.created, 1)
  assert.equal(view.failedStores, 1)
  assert.deepEqual(view.tasks?.storeCodes, ['1001', '1002'], '涉及分店去重')
  assert.equal(view.tasks?.converted, 1)
  assert.equal(buildSyncResultView({ ...result, priceTasks: null }).tasks, null, '没评估任务时不显示换标签任务块')
  assert.equal(
    buildSyncResultView({ createdCount: 3, updatedCount: 4, failedCount: 0, errors: [] }).updated,
    4,
    '旧 payload 没有价格行计数时退回总数',
  )

  const lastRequest = buildSyncToStoresRequest(['P001', 'P002'], {
    ...createDefaultSyncToStoresState(),
    storeCodes: ['1001', '1002', '1003'],
    mode: 'NotifyStores',
    skipSpecialProducts: false,
  })
  const retry = buildRetryFailedStoresState(lastRequest, ['1003'])
  assert.deepEqual(retry?.productCodes, ['P001', 'P002'], '重试沿用上次的商品')
  assert.deepEqual(retry?.state.storeCodes, ['1003'], '只重试失败的分店')
  assert.equal(retry?.state.mode, 'NotifyStores', '沿用上次的模式')
  assert.equal(retry?.state.skipSpecialProducts, false, '沿用上次的特殊商品选项')
  assert.equal(buildRetryFailedStoresState(lastRequest, []), null, '没有失败分店不提供重试')
  assert.equal(buildRetryFailedStoresState(null, ['1003']), null, '没有上次请求不提供重试')
}

// ---- 文案：弹窗用到的键中英都要有，且两边结构一致 ----
{
  const dir = path.resolve(process.cwd(), 'src/pages/PosAdmin/ProductManagement')
  const zh = JSON.parse(readFileSync(path.join(dir, 'messages.zh.json'), 'utf8'))
  const en = JSON.parse(readFileSync(path.join(dir, 'messages.en.json'), 'utf8'))
  const collectKeys = (node: unknown, prefix = ''): string[] =>
    node && typeof node === 'object'
      ? Object.entries(node as Record<string, unknown>).flatMap(([key, value]) => collectKeys(value, prefix ? `${prefix}.${key}` : key))
      : [prefix]
  const pick = (root: Record<string, unknown>) => SYNC_TO_STORES_I18N.split('.').reduce<unknown>((node, key) => (node as Record<string, unknown>)?.[key], root)
  const zhKeys = collectKeys(pick(zh)).sort()
  const enKeys = collectKeys(pick(en)).sort()
  assert.ok(zhKeys.length > 50, '同步弹窗文案应注册在页面文案里')
  assert.deepEqual(enKeys, zhKeys, '同步弹窗中英文案键必须一致')

  const modalSource = readFileSync(path.join(dir, 'SyncToStoresModal.tsx'), 'utf8')
  const pageSource = readFileSync(path.join(dir, 'index.tsx'), 'utf8')
  const used = new Set<string>()
  for (const source of [modalSource, pageSource]) {
    for (const match of source.matchAll(/`\$\{(?:I18N|SYNC_TO_STORES_I18N)\}\.([A-Za-z.]+)`/g)) {
      used.add(match[1])
    }
  }
  // 动态拼接的键（outcome.${key}、stats.${key}、fields.${field}、mode.${mode}…）由上面的结构一致性兜底。
  for (const key of used) {
    if (key.endsWith('.')) continue
    assert.ok(zhKeys.includes(key), `弹窗用到的文案键 ${key} 未注册`)
  }
}

console.log('syncToStoresLogic tests passed')
