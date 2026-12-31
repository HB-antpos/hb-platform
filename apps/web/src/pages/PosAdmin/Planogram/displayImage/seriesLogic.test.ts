import assert from 'node:assert/strict'

import type { ProductDisplaySpecDto, ProductSpecListItemDto } from '../../../../types/planogram'
import type { ImageCrop } from './displayImage'
import type { PixelImage } from './imageAnalysis'
import { applySnap, isPickedByDefault, sameSeries, seriesConfirmInput, snapEntries, toSeriesEntry } from './seriesLogic'
import type { AnalysisResult } from './useAnalysisImages'

// 套用到同系列：哪些能套、贴没贴上边、默认勾不勾、提交什么。

const url = (item: string) => `https://hb-1300114625.cos.ap-shanghai.myqcloud.com/YW200/${item}.jpg`
const row = (item: string, extra: Partial<ProductDisplaySpecDto> = {}): ProductSpecListItemDto => ({
  productCode: `code-${item}`, itemNumber: item, productName: item, productImage: url(item), retailPrice: 1, hasSpec: true, referencedPlanCount: 0, imageRevision: `now-${item}`,
  spec: { widthMm: 60, heightMm: 120, ...extra } as ProductDisplaySpecDto,
})
function picture(x0: number, y0: number, x1: number, y1: number): PixelImage {
  const data = new Uint8ClampedArray(240 * 240 * 4).fill(255)
  for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) data.set([30, 30, 30], (y * 240 + x) * 4)
  return { width: 240, height: 240, data }
}
const ready = (pixels: PixelImage | null, side = 500): AnalysisResult => ({ status: 'ready', image: { pixels, naturalWidth: side, naturalHeight: side } })
const version = () => '1700000000'

const crop: ImageCrop = { x: 0.2, y: 0.2, width: 0.3, height: 0.6, naturalWidth: 500, naturalHeight: 500, rotation: 90 }
const reference = { productCode: 'code-A1-1', crop, url: url('A1-1'), version: '1700000000', imageRevision: 'drawn' }

// 1) 只认同一个前缀，没有陈列参数的不算
const noSpec = { ...row('A1-9'), hasSpec: false, spec: null }
assert.deepEqual(sameSeries([row('A1-1'), row('A1-2'), row('BA1-3'), row('A1-2-3'), noSpec], 'A1-').map((item) => item.itemNumber), ['A1-1', 'A1-2'])

// 2) 整个系列一起贴边：参考商品用用户画的框，位置差一点的贴到边上，旋转角度跟着参考框
const base = [
  toSeriesEntry(row('A1-1'), reference, version, ready(picture(60, 60, 120, 200))),
  toSeriesEntry(row('A1-2'), reference, version, ready(picture(52, 44, 124, 188))),
  toSeriesEntry(row('A1-3'), reference, version, ready(picture(0, 0, 0, 0))),
  toSeriesEntry(row('A1-4'), reference, version, ready(null)),
  toSeriesEntry(row('A1-6'), reference, version, undefined),
]
const snaps = snapEntries(base, reference)
const [self, moved, blank, unreadable, waiting] = base.map((entry) => applySnap(entry, snaps))
assert.deepEqual([self.isReference, self.crop, isPickedByDefault(self, true)], [true, crop, true])
assert.equal(moved.snapped, true)
assert.ok(moved.crop && Math.abs(moved.crop.x - 52 / 240) < 0.01 && Math.abs(moved.crop.width - 72 / 240) < 0.015 && moved.crop.rotation === 90)
assert.equal(isPickedByDefault(moved, true), true)
assert.deepEqual([blank.crop, blank.snapped, isPickedByDefault(blank, true)], [crop, false, false], '没贴上边的保留参考框，默认不勾')
assert.deepEqual([unreadable.crop, unreadable.snapped], [crop, false], '读不到像素也能套参考框')
assert.deepEqual([waiting.loading, waiting.excluded, waiting.crop, isPickedByDefault(waiting, true)], [true, null, null, false])

// 3) 关掉自动贴边：全部用参考框，默认都勾上
assert.deepEqual([base[1].crop, base[1].snapped, isPickedByDefault(base[1], false)], [crop, false, true])

// 4) 不能套用的要说清原因
const reasonOf = (item: ProductSpecListItemDto, analysis?: AnalysisResult, lastModified: string | null = '1700000000') => toSeriesEntry(item, reference, () => lastModified, analysis).excluded
assert.equal(reasonOf(row('A1-4'), ready(picture(52, 44, 124, 188), 1300)), 'size')
assert.equal(reasonOf(row('A1-4', { displayImageUrl: url('own') }), ready(null)), 'dedicated')
assert.equal(reasonOf({ ...row('A1-4'), productImage: null }), 'none')
assert.equal(reasonOf(row('A1-4'), { status: 'failed' }), 'broken')
assert.equal(reasonOf(row('A1-4'), undefined, null), 'broken', '存储桶里没有这张图')

// 5) 已经确认过或标了需换图的默认不勾，免得盖掉别人调好的框
const saved = { sourceUrl: url('A1-5'), sourceVersion: '1700000000', naturalWidth: 500, naturalHeight: 500, x: 0.1, y: 0.1, width: 0.2, height: 0.5, rotation: 0 }
for (const imageStatus of [1, 2] as const) {
  const known = toSeriesEntry(row('A1-5', { imageStatus, imageCrop: saved }), reference, version, ready(picture(52, 44, 124, 188)))
  assert.equal(isPickedByDefault({ ...known, snapped: true }, true), false)
}

// 6) 提交内容：每个商品记自己的图片地址和修改时间
const input = seriesConfirmInput(moved)
assert.deepEqual([input?.productCode, input?.imageStatus, input?.imageCrop?.sourceUrl, input?.imageCrop?.sourceVersion, input?.imageCrop?.rotation], ['code-A1-2', 1, url('A1-2'), '1700000000', 90])
assert.equal(input?.imageRevision, 'now-A1-2')
assert.equal(seriesConfirmInput(waiting), null)
// 弹窗重新取到的参考商品已经换了专用图：仍按画框那一刻的图片和版本标记提交，后端会发现对不上；不能把旧框配到新图上
const swapped = toSeriesEntry(row('A1-1', { displayImageUrl: url('own') }), reference, version, ready(null))
const swappedInput = seriesConfirmInput(swapped)
assert.deepEqual([swappedInput?.imageCrop?.sourceUrl, swappedInput?.imageRevision], [url('A1-1'), 'drawn'])

console.log('seriesLogic.test: ok')
