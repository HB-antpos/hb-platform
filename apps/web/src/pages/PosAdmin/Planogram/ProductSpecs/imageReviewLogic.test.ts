import assert from 'node:assert/strict'

import type { ProductDisplaySpecDto, ProductSpecListItemDto } from '../../../../types/planogram'
import type { PixelImage } from '../displayImage/imageAnalysis'
import type { AnalysisResult } from '../displayImage/useAnalysisImages'
import { confirmInput, hasLeftFilter, needsReplacementInput, reviewFilterStatus, summarizeReview, toReviewItem } from './imageReviewLogic'

// 图片校对页：每个商品显示什么状态、哪些能一起确认、提交什么、翻页会不会漏。

const URL = 'https://hb-1300114625.cos.ap-shanghai.myqcloud.com/YW200/MC163.jpg'
const spec = (extra: Partial<ProductDisplaySpecDto> = {}): ProductDisplaySpecDto => ({
  widthMm: 60, heightMm: 120, depthMm: 10, hangHoleOffsetMm: 8, unitWeightG: null, defaultHookGuid: null, hookQtyOverrides: {}, notes: null, ...extra,
} as ProductDisplaySpecDto)
const row = (extra: Partial<ProductDisplaySpecDto> = {}, productImage: string | null = URL): ProductSpecListItemDto => ({
  productCode: 'P1', itemNumber: 'MC163', productName: 'Pencil', productImage, retailPrice: 2.5, hasSpec: true, referencedPlanCount: 1, spec: spec(extra), imageRevision: 'r1',
})

/** 白底上画一个深色长方形当商品。 */
function picture(x0: number, y0: number, x1: number, y1: number): PixelImage {
  const data = new Uint8ClampedArray(240 * 180 * 4).fill(255)
  for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) data.set([40, 60, 80], (y * 240 + x) * 4)
  return { width: 240, height: 180, data }
}
const ready = (pixels: PixelImage | null): AnalysisResult => ({ status: 'ready', image: { pixels, naturalWidth: 2000, naturalHeight: 1500 } })
const context = (analysis?: AnalysisResult, version: string | null | undefined = '1700000000', settled = true) => ({ lastModifiedOf: () => version, settled, analysis })

// 1) 待校对：有把握的能一起确认，没把握的给框但要人工看，读不到像素的用整张图
const confident = toReviewItem(row(), context(ready(picture(20, 20, 90, 160))))
assert.equal(confident.status, 'confident', '比例和包装一致、在图片左边、不贴边')
assert.ok(confident.crop && Math.abs(confident.crop.x - 20 / 240) < 0.01 && confident.crop.naturalWidth === 2000 && confident.crop.rotation === 0)
assert.deepEqual(confident.size, { width: 2000, height: 1500 })
assert.equal(toReviewItem(row({ widthMm: 120 }), context(ready(picture(20, 20, 90, 160)))).status, 'unsure', '比例对不上')
const noPixels = toReviewItem(row(), context(ready(null)))
assert.equal(noPixels.status, 'unsure')
assert.deepEqual([noPixels.crop?.x, noPixels.crop?.width, noPixels.crop?.height], [0, 1, 1], '没有建议时从整张图开始调')

// 2) 还在取和打不开要分清，打不开的不能一直转圈
assert.equal(toReviewItem(row(), context(undefined)).status, 'loading')
assert.equal(toReviewItem(row(), context(ready(picture(20, 20, 90, 160)), undefined, false)).status, 'loading', '修改时间没查完先不显示，否则可能是缓存里的旧图')
assert.deepEqual([toReviewItem(row(), context(undefined, null)).status, toReviewItem(row(), context(undefined, null)).problem], ['broken', 'missing'], '存储桶里没有这张图')
assert.deepEqual([toReviewItem(row(), context({ status: 'failed' })).status, toReviewItem(row(), context({ status: 'failed' })).problem], ['broken', 'failed'])
assert.equal(toReviewItem(row({}, null), context()).status, 'none')

// 3) 已确认 / 需换图 / 换过图
const saved = { sourceUrl: URL, sourceVersion: '1700000000', naturalWidth: 2000, naturalHeight: 1500, x: 0.1, y: 0.1, width: 0.2, height: 0.5, rotation: 0 }
const confirmed = toReviewItem(row({ imageStatus: 1, imageCrop: saved }), context())
assert.deepEqual([confirmed.status, confirmed.crop?.width, confirmed.size?.width], ['confirmed', 0.2, 2000], '已确认的不用等识别')
const changed = toReviewItem(row({ imageStatus: 1, imageCrop: saved }), context(ready(picture(20, 20, 90, 160)), '1800000000'))
assert.deepEqual([changed.status, changed.changed], ['confident', true], '换过图的重新识别，不用旧框')
const replace = toReviewItem(row({ imageStatus: 2, imageCrop: { sourceUrl: URL, sourceVersion: '1700000000', note: '色卡' } }), context(ready(null)))
assert.deepEqual([replace.status, replace.crop, replace.size?.height], ['replace', null, 1500])
assert.equal(toReviewItem(row({ imageStatus: 2, imageCrop: { sourceUrl: URL } }), context(undefined, null)).status, 'replace', '标了需换图、图又打不开的，还是需换图')

// 4) 汇总
assert.deepEqual(
  summarizeReview([confident, confident, noPixels, confirmed, replace, toReviewItem(row({}, null), context()), toReviewItem(row(), context())]),
  { pending: 5, confident: 2, attention: 2, loading: 1 },
)

// 5) 提交的内容：框 + 照着哪张图画的
const input = confirmInput(confident)
assert.equal(input?.imageStatus, 1)
assert.deepEqual([input?.imageCrop?.sourceUrl, input?.imageCrop?.sourceVersion, input?.imageCrop?.naturalWidth], [URL, '1700000000', 2000])
assert.equal(confirmInput(replace), null, '没有框就不能确认')
assert.deepEqual(needsReplacementInput(noPixels, '  只有色卡 '), { productCode: 'P1', imageCrop: { sourceUrl: URL, sourceVersion: '1700000000', note: '只有色卡' }, imageStatus: 2, imageRevision: 'r1' })
assert.equal(input?.imageRevision, 'r1', '带上读到的版本标记，别处刚改过时后端才拦得住')
assert.equal(needsReplacementInput(noPixels).imageCrop?.note, null)

// 6) 翻页：在「待校对」里确认过的话，直接翻页会漏掉往前补的商品
const pendingRow = row()
const confirmedRow = row({ imageStatus: 1, imageCrop: saved })
assert.equal(reviewFilterStatus('all'), undefined)
assert.equal(reviewFilterStatus('replace'), 2)
assert.equal(hasLeftFilter([pendingRow, confirmedRow], 'pending'), true)
assert.equal(hasLeftFilter([pendingRow, pendingRow], 'pending'), false)
assert.equal(hasLeftFilter([pendingRow, confirmedRow], 'all'), false, '「全部」里确认了也还在原位')

console.log('imageReviewLogic.test: ok')
