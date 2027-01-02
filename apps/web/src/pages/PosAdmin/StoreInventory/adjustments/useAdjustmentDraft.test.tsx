import assert from 'node:assert/strict'

import type { StockItem } from '../../../../types/storeInventory'
import type { CreateStockAdjustment } from '../../../../types/storeStockAdjustment'
import { errorCodeOf } from '../logic'
import { fakeInventoryApi, mount, ok, refused, settle } from '../hookHarness.fixture'
import { useAdjustmentDraft, type AdjustmentForm } from './useAdjustmentDraft'

// 登记草稿：最要紧的是不能记两笔，也不能丢。没收到回音再点一次要用同一个编号；记上了才换新的。

const figures = { isOversold: false, unresolvedSalesQuantity: 0, salesToday: 0, sales28Days: 0, averageDailySales: 0 }
const mug: StockItem = { ...figures, productCode: 'MUG', source: 'counted', quantity: 14, barcodeCount: 1, outOfStockChildCount: 0, children: [] }
const pens: StockItem = {
  ...mug,
  productCode: 'PENS',
  children: ['red', 'blue'].map((setCodeId) => ({ ...figures, setCodeId, isActive: true, source: 'counted', quantity: 5 })),
}
const found = (product: StockItem, setCodeId = '') => ({ status: 'found', product, setCodeId, isCaseCode: false, candidates: [] })
const lookups: Record<string, object> = {
  MUG: found(mug),
  RED: found(pens, 'red'),
  BLUE: found(pens, 'blue'),
  PENS: { ...found(pens), status: 'choose-child' },
  TWO: { status: 'choose-product', isCaseCode: false, candidates: [mug, pens] },
}

// ---- 假接口：和真的一样，认得记过的编号 ----
const records = new Map<string, CreateStockAdjustment>()
let problem: 'busy' | 'reply-lost' | null = null
/** 先扫的那个慢回来：放行之前一直等着 */
let releaseSlow = () => {}
let photoCount = 0
/** 给回来的登记：一个子项一条，原因、备注、照片每条都带。 */
const recorded = ({ items, reason, note, photoKeys }: CreateStockAdjustment) =>
  items.map((item) => ({ ...item, reason, note, photoUrls: photoKeys.map((key) => `https://photos/${key}`) }))
const api = fakeInventoryApi(async ({ path, query, body }) => {
  if (path === 'adjustments/lookup') {
    if (query.code === 'SLOW') {
      await new Promise<void>((resolve) => { releaseSlow = resolve })
      return ok(found(pens, 'red'))
    }
    return ok(lookups[query.code] ?? { status: 'not-found', isCaseCode: false, candidates: [] })
  }
  if (path === 'photos') {
    photoCount += 1
    return photoCount === 2 ? refused('PHOTO_STORAGE_FAILED') : ok({ photoKey: `photo-${photoCount}`, photoUrl: `https://photos/${photoCount}` })
  }
  const input = body as CreateStockAdjustment
  if (problem === 'busy') return refused('INVENTORY_BUSY')
  const earlier = records.get(input.requestId)
  if (earlier && (earlier.kind !== input.kind || earlier.productCode !== input.productCode)) return refused('ADJUSTMENT_CONFLICT')
  if (!earlier) records.set(input.requestId, input)
  if (problem === 'reply-lost') throw new TypeError('Failed to fetch')
  return ok({ adjustments: recorded(earlier ?? input) })
})

let form!: AdjustmentForm
function Harness() {
  form = useAdjustmentDraft('1013')
  return null
}
const draft = () => form.draft
const foundProduct = () => form.lookup.product?.productCode
const change = async (edit: () => void) => {
  edit()
  await settle()
}
const scan = (code: string) => change(() => void form.lookup.search(code))
/** 提交正在看的这份，返回交上去的内容和结果。 */
const submit = async () => {
  api.take()
  const result = await form.submit(form.lookup.product!).then((value) => ({ value, error: null }), (error: unknown) => ({ value: null, error }))
  const [request] = api.sent
  await settle()
  return { ...result, input: request.body as CreateStockAdjustment }
}

const root = mount(<Harness />)
try {
  await settle()
  assert.deepEqual(api.take(), [], '打开登记不请求')

  // ---- 照常登记一笔 ----
  await scan(' MUG ')
  assert.deepEqual([api.sent[0].query, draft().quantities], [{ storeCode: '1013', code: 'MUG' }, { productCode: 'MUG', values: { '': 1 } }], '找到就先填 1 件')
  await change(() => form.setReason('cleaning'))
  await change(() => form.setQuantity('', 2))
  await change(() => form.setNote('拖地用'))
  await change(() => void form.addPhoto(new Blob(['a'], { type: 'image/jpeg' })))
  assert.deepEqual(draft().photos.map(({ state, photoKey }) => [state, photoKey]), [['done', 'photo-1']])
  await change(() => void form.addPhoto(new Blob(['b'], { type: 'image/jpeg' })).catch((error: unknown) => assert.equal(errorCodeOf(error), 'PHOTO_STORAGE_FAILED')))
  assert.equal(draft().photos[1].state, 'failed', '没传上的留着给人看，不悄悄丢掉')
  await change(() => form.removePhoto(draft().photos[1].id))

  // 库存正忙：没记上，草稿和编号都不变。
  problem = 'busy'
  const refusedFirst = await submit()
  assert.equal(errorCodeOf(refusedFirst.error), 'INVENTORY_BUSY')
  assert.deepEqual(refusedFirst.input, {
    storeCode: '1013', requestId: refusedFirst.input.requestId, kind: 'store-use', productCode: 'MUG',
    items: [{ setCodeId: '', quantity: 2 }], reason: 'cleaning', note: '拖地用', photoKeys: ['photo-1'],
  })

  // 记上了、回音丢了：再点一次还是同一个编号，只有一笔。
  problem = 'reply-lost'
  const lost = await submit()
  assert.ok(lost.error && !errorCodeOf(lost.error), '没收到回音，不知道记上没有')
  assert.equal(draft().note, '拖地用', '草稿留着')
  problem = null
  const retried = await submit()
  assert.deepEqual([lost.input.requestId, retried.input.requestId], [refusedFirst.input.requestId, refusedFirst.input.requestId])
  assert.deepEqual([retried.value?.isEarlier, records.size], [false, 1])
  assert.deepEqual(draft(), { kind: 'store-use', reason: 'cleaning', quantities: null, note: '', photos: [] }, '接着登记下一个：类型和原因留着，其余清空')
  assert.deepEqual([form.lookup.code, foundProduct()], ['', undefined])

  // ---- 换一个编号 ----
  await scan('MUG')
  problem = 'reply-lost'
  const second = await submit()
  assert.notEqual(second.input.requestId, retried.input.requestId, '上一笔记上了，下一笔换新的编号')
  // 回音丢了之后改了件数再提交：接口给回的是上一次记的 1 件，要告诉人。
  problem = null
  await change(() => form.setQuantity('', 5))
  const changed = await submit()
  assert.deepEqual([changed.input.requestId, changed.value?.isEarlier, changed.value?.adjustments[0].quantity], [second.input.requestId, true, 1])

  // 只改了原因、备注也一样：记着的还是上一次的原因，不能说成「已登记」。
  await scan('MUG')
  problem = 'reply-lost'
  const firstReason = await submit()
  problem = null
  await change(() => form.setReason('display'))
  await change(() => form.setNote('摆样用'))
  const reworded = await submit()
  assert.deepEqual(
    [reworded.input.requestId, reworded.value?.isEarlier, reworded.value?.adjustments[0].reason],
    [firstReason.input.requestId, true, 'cleaning'],
  )

  // 回音丢了之后改了类型再提交：编号被上一次占了，换一个新的，再点一次就能提交。
  await scan('MUG')
  problem = 'reply-lost'
  const third = await submit()
  problem = null
  await change(() => form.setKind('write-off'))
  assert.equal(draft().reason, undefined, '损耗没有「清洁用」，要重新选原因')
  await change(() => form.setReason('damaged'))
  const conflict = await submit()
  assert.deepEqual([conflict.input.requestId, errorCodeOf(conflict.error)], [third.input.requestId, 'ADJUSTMENT_CONFLICT'])
  assert.deepEqual(draft().quantities?.values, { '': 1 }, '填的还在')
  const again = await submit()
  assert.ok(again.value && !again.value.isEarlier)
  assert.notEqual(again.input.requestId, third.input.requestId)

  // ---- 套装：几个子项一起登记 ----
  await scan('PENS')
  assert.deepEqual(draft().quantities, { productCode: 'PENS', values: {} }, '扫的是主码，不知道是哪个子项，不替人填')
  await scan('RED')
  await change(() => form.setQuantity('red', 3))
  await scan('BLUE')
  assert.deepEqual(draft().quantities?.values, { red: 3, blue: 1 }, '接着扫另一个子项，填过的留着')
  assert.deepEqual((await submit()).input.items, [{ setCodeId: 'red', quantity: 3 }, { setCodeId: 'blue', quantity: 1 }])

  // ---- 找商品 ----
  // 接连扫两个，先扫的那个慢回来：只认后扫的。
  await scan('SLOW')
  assert.deepEqual([form.lookup.loading, foundProduct()], [true, undefined])
  await scan('MUG')
  await change(() => releaseSlow())
  assert.deepEqual([foundProduct(), draft().quantities?.productCode], ['MUG', 'MUG'])
  // 没找到：不能还指着上一个商品。
  await scan('NOPE')
  assert.deepEqual([form.lookup.result?.status, foundProduct()], ['not-found', undefined])
  // 一个码对上几个商品，由人选。
  await scan('TWO')
  assert.equal(foundProduct(), undefined)
  await change(() => form.lookup.choose(pens))
  assert.deepEqual([foundProduct(), draft().quantities], ['PENS', { productCode: 'PENS', values: {} }])

  // 照片还在传的时候删掉，传完也不会又冒出来。
  const uploading = form.addPhoto(new Blob(['c'], { type: 'image/jpeg' }))
  await new Promise<void>((resolve) => setImmediate(resolve))
  form.removePhoto(draft().photos[0].id)
  await uploading
  await settle()
  assert.deepEqual(draft().photos, [])
} finally {
  root.unmount()
  api.restore()
}

console.log('storeInventory adjustments/useAdjustmentDraft.test: ok')
