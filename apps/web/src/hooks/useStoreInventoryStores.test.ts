import assert from 'node:assert/strict'

import type { StoreInventoryStores } from '../types/storeInventory'
import { createStoreInventoryStoresCache } from './useStoreInventoryStores'

// 「账号能看哪几家店、各店启用了库存没有」的缓存：几分钟内共用一份、不重复取；
// 换账号不能露出上一个账号的店；取不到就当作一家都没启用。

const stores = (...codes: string[]): StoreInventoryStores =>
  ({ canManage: false, stores: codes.map((storeCode) => ({ storeCode, isEnabled: true })) }) as StoreInventoryStores

interface Pending { resolve: (value: StoreInventoryStores) => void; reject: (error: unknown) => void }
const pending: Pending[] = []
let now = 0
let published = 0
const cache = createStoreInventoryStoresCache(
  () => new Promise<StoreInventoryStores>((resolve, reject) => pending.push({ resolve, reject })),
  () => now,
)
const unsubscribe = cache.subscribe(() => {
  published += 1
})
const codesOf = (userGuid: string | null) => cache.getSnapshot(userGuid).data?.stores.map((store) => store.storeCode) ?? null

// 没取过、没登录：空的，对象保持同一个（useSyncExternalStore 靠它判断变没变）。
assert.deepEqual(cache.getSnapshot('u1'), { data: null, loading: false, error: null })
assert.equal(cache.getSnapshot(null), cache.getSnapshot('u1'))

// 几个页面同时要：只取一次。
const first = cache.ensure('u1')
void cache.ensure('u1')
assert.equal(pending.length, 1, '正在取的不重复取')
assert.equal(cache.getSnapshot('u1').loading, true)
pending[0].resolve(stores('1013'))
await first
assert.deepEqual(codesOf('u1'), ['1013'])
assert.equal(published, 2, '开始取、取到各通知一次')

// 5 分钟内不再取；过了再取，取的过程中旧的先留着，页面不闪。
now = 5 * 60_000 - 1
await cache.ensure('u1')
assert.equal(pending.length, 1)
now = 5 * 60_000
const again = cache.ensure('u1')
assert.equal(pending.length, 2)
assert.deepEqual([codesOf('u1'), cache.getSnapshot('u1').loading], [['1013'], true])
pending[1].resolve(stores('1013', '1020'))
await again
assert.deepEqual(codesOf('u1'), ['1013', '1020'])

// 换了账号：别的账号一开始就看不到上一个账号的店；迟到的旧结果也不能盖掉新的。
assert.equal(codesOf('u2'), null)
const stale = cache.refresh('u1')
const current = cache.ensure('u2')
assert.equal(pending.length, 4)
assert.equal(codesOf('u2'), null, '取到之前也不能先显示上一个账号的')
pending[3].resolve(stores('1005'))
await current
pending[2].resolve(stores('1013'))
await stale
assert.deepEqual(codesOf('u2'), ['1005'])
assert.equal(codesOf('u1'), null)

// 取不到：当作一家都没启用，留下错误；下一次进页面会再取。
const failed = cache.refresh('u2')
pending[4].reject(new Error('503'))
await failed
assert.deepEqual([codesOf('u2'), cache.getSnapshot('u2').loading, (cache.getSnapshot('u2').error as Error).message], [null, false, '503'])
const retried = cache.ensure('u2')
assert.equal(pending.length, 6, '上次没取到的，不等 5 分钟')
pending[5].resolve(stores('1005'))
await retried
assert.deepEqual(codesOf('u2'), ['1005'])

const before = published
unsubscribe()
const last = cache.refresh('u2')
pending[6].resolve(stores())
await last
assert.equal(published, before, '退订之后不再通知')

console.log('useStoreInventoryStores.test: ok')
