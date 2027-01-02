import assert from 'node:assert/strict'

import { AllocationDraftStore, draftKey } from './draftStore'

// 配货草稿：每格的数量、每家店和每个商品的合计、底部的「几行 · 几家店 · 合计」，以及「只通知用得到的人」。

const draft = new AllocationDraftStore()
const seen: string[] = []
const watch = (channel: string) => draft.subscribe(channel, () => seen.push(channel))
const flush = () => seen.splice(0).sort()

const stop = [
  watch(`cell:${draftKey('P1', '1013')}`),
  watch(`cell:${draftKey('P2', '1013')}`),
  watch('store:1013'),
  watch('store:1020'),
  watch('product:P1'),
  watch('product:P2'),
  watch('all'),
]

// 一开始什么都没有。
assert.equal(draft.get('P1', '1013'), undefined)
assert.deepEqual(draft.summary(), { lineCount: 0, storeCount: 0, totalQuantity: 0 })
assert.deepEqual(draft.lines(), [])

// 填一格：只通知这一格、这家店、这个商品和总计。
draft.set('P1', '1013', 12)
assert.deepEqual(flush(), ['all', `cell:${draftKey('P1', '1013')}`, 'product:P1', 'store:1013'])
assert.equal(draft.get('P1', '1013'), 12)
assert.equal(draft.storeTotal('1013'), 12)
assert.equal(draft.productTotal('P1'), 12)
assert.deepEqual(draft.summary(), { lineCount: 1, storeCount: 1, totalQuantity: 12 })

// 填成一样的数：什么都没变，不通知，合计对象也还是同一个（useSyncExternalStore 靠它判断）。
const before = draft.summary()
draft.set('P1', '1013', 12)
assert.deepEqual(flush(), [])
assert.equal(draft.summary(), before)

// 再填几格：合计按店、按商品分别累加。
draft.set('P2', '1013', 6)
draft.set('P1', '1020', 24)
flush()
assert.equal(draft.storeTotal('1013'), 18)
assert.equal(draft.storeTotal('1020'), 24)
assert.equal(draft.productTotal('P1'), 36)
assert.equal(draft.productTotal('P2'), 6)
assert.deepEqual(draft.summary(), { lineCount: 3, storeCount: 2, totalQuantity: 42 })

// 改数量：合计跟着差额变，行数和店数不变。
draft.set('P1', '1013', 20)
assert.deepEqual(flush(), ['all', `cell:${draftKey('P1', '1013')}`, 'product:P1', 'store:1013'])
assert.deepEqual(draft.summary(), { lineCount: 3, storeCount: 2, totalQuantity: 50 })

// 要提交的行按「分店、商品」排好，同样的内容每次顺序都一样。
assert.deepEqual(draft.lines(), [
  { productCode: 'P1', storeCode: '1013', quantity: 20 },
  { productCode: 'P2', storeCode: '1013', quantity: 6 },
  { productCode: 'P1', storeCode: '1020', quantity: 24 },
])

// 空、0、负数、小数、不是数字的都算没填：这一格清掉，那家店没有别的数量时店数也减一。
for (const invalid of [undefined, 0, -3, 1.5, Number.NaN]) {
  draft.set('P1', '1020', 24)
  draft.set('P1', '1020', invalid)
  assert.equal(draft.get('P1', '1020'), undefined, `${String(invalid)} 应当算没填`)
}
flush()
assert.equal(draft.storeTotal('1020'), 0)
assert.deepEqual(draft.summary(), { lineCount: 2, storeCount: 1, totalQuantity: 26 })

// 清空：每个格子和合计都通知到，之后全是空的。
draft.clear()
assert.deepEqual(flush(), [
  'all',
  `cell:${draftKey('P1', '1013')}`,
  `cell:${draftKey('P2', '1013')}`,
  'product:P1',
  'product:P2',
  'store:1013',
  'store:1020',
])
assert.deepEqual(draft.summary(), { lineCount: 0, storeCount: 0, totalQuantity: 0 })
assert.deepEqual(draft.lines(), [])
assert.equal(draft.productTotal('P1'), 0)
// 已经是空的再清空：不通知。
draft.clear()
assert.deepEqual(flush(), [])

// 退订之后不再收到；别的订阅不受影响。
stop[0]()
draft.set('P1', '1013', 5)
assert.deepEqual(flush(), ['all', 'product:P1', 'store:1013'])
for (const unsubscribe of stop) unsubscribe()
draft.set('P1', '1013', 6)
assert.deepEqual(flush(), [])

// 商品编码里带斜杠、空格、竖线的也分得开（键用的是不会出现在编码里的分隔符）。
const odd = new AllocationDraftStore()
odd.set('A/B|C 1', '1013', 2)
odd.set('A/B', '|C 1', 3)
assert.deepEqual(odd.lines(), [
  { productCode: 'A/B|C 1', storeCode: '1013', quantity: 2 },
  { productCode: 'A/B', storeCode: '|C 1', quantity: 3 },
])

// 填入建议量：只填还空着的格子，已经填了的（总部自己定的数）不动；返回实际填了几格，只通知变了的。
const filling = new AllocationDraftStore()
filling.set('P1', '1013', 5)
const notified: string[] = []
const stopFilling = ['P1', 'P2', 'P3'].map((code) => filling.subscribe(`product:${code}`, () => notified.push(code)))
assert.equal(filling.fill([
  { productCode: 'P1', storeCode: '1013', quantity: 48 },
  { productCode: 'P1', storeCode: '1020', quantity: 24 },
  { productCode: 'P2', storeCode: '1013', quantity: 12 },
  // 不是正整数的建议量不收，也不算填了。
  { productCode: 'P3', storeCode: '1013', quantity: 0 },
  { productCode: 'P3', storeCode: '1020', quantity: 1.5 },
]), 2)
assert.deepEqual(notified, ['P1', 'P2'])
assert.deepEqual(filling.lines(), [
  { productCode: 'P1', storeCode: '1013', quantity: 5 },
  { productCode: 'P2', storeCode: '1013', quantity: 12 },
  { productCode: 'P1', storeCode: '1020', quantity: 24 },
])
// 再填一遍：都填过了，一格也不动、谁也不通知。
notified.length = 0
assert.equal(filling.fill([{ productCode: 'P1', storeCode: '1020', quantity: 36 }, { productCode: 'P2', storeCode: '1013', quantity: 12 }]), 0)
assert.deepEqual(notified, [])
assert.equal(filling.get('P1', '1020'), 24)
assert.equal(filling.fill([]), 0)

// 这一行的建议量里还有几格没填：页面靠它决定「填入建议」还留不留。手填了别的数也算填过；清空之后又都空着。
const rowLines = [
  { productCode: 'P1', storeCode: '1013', quantity: 48 },
  { productCode: 'P1', storeCode: '1020', quantity: 24 },
  { productCode: 'P1', storeCode: '1030', quantity: 12 },
]
assert.equal(filling.unfilled(rowLines), 1)
filling.set('P1', '1030', 7)
assert.equal(filling.unfilled(rowLines), 0)
filling.set('P1', '1030', undefined)
assert.equal(filling.unfilled(rowLines), 1)
filling.clear()
assert.equal(filling.unfilled(rowLines), 3)
assert.equal(filling.unfilled([]), 0)
for (const unsubscribe of stopFilling) unsubscribe()

console.log('storeAllocation draftStore.test: ok')
