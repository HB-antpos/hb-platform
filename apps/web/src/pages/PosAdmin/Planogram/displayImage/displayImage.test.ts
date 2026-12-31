import assert from 'node:assert/strict'

import type { ProductImageCropDto } from '../../../../types/planogram'
import {
  clearZoomPercent,
  cropAspectDifference,
  croppedImageUrl,
  croppedPixelSize,
  placeInPackage,
  resolveDisplayImage,
  seriesPrefixOf,
  usableCrop,
  wholeImagePlacement,
  wholeImageUrl,
  type DisplayImageProduct,
  type ImageCrop,
} from './displayImage'

// 用哪张图、框还有没有效、取多大的图、放在包装框的什么位置：画布、商品库、校对页和 PDF 都用这一套。

const ORIGINAL = 'https://hb-1300114625.cos.ap-shanghai.myqcloud.com/YW200/HB209-107.jpg'
const DEDICATED = 'https://hb-1300114625.cos.ap-shanghai.myqcloud.com/planogram/display/2026/a.jpg'
const crop: ProductImageCropDto = { sourceUrl: ORIGINAL, sourceVersion: '1700000000', naturalWidth: 500, naturalHeight: 500, x: 0.246, y: 0.196, width: 0.274, height: 0.704, rotation: 0 }
const product = (spec: DisplayImageProduct['spec'], productImage: string | null = ORIGINAL): DisplayImageProduct => ({ productImage, spec })
const unknown = () => undefined
const at = (version: string | null) => () => version

// 1) 框的有效期：地址和修改时间都对得上才生效
const confirmed = product({ imageStatus: 1, imageCrop: crop })
assert.equal(resolveDisplayImage(confirmed, at('1700000000')).state, 'confirmed')
assert.equal(resolveDisplayImage(confirmed, at('1700000000')).crop?.width, 0.274)
assert.equal(resolveDisplayImage(confirmed, unknown).state, 'confirmed', '修改时间还没查到时先按有效显示，不让画面闪一下')
assert.equal(resolveDisplayImage(confirmed, at(null)).state, 'confirmed', '桶里找不到图是另一回事，不算换过')
const NOW = 1_800_000_000_000 + 60_000
assert.deepEqual(
  resolveDisplayImage(confirmed, at('1800000000'), NOW),
  { url: ORIGINAL, dedicated: false, state: 'changed', crop: null, version: '1800000000' },
  '同名覆盖：地址没变、修改时间变了，旧框失效，显示没裁剪的新图，地址带上版本号',
)
assert.equal(resolveDisplayImage(product({ imageStatus: 1, imageCrop: crop }, `${ORIGINAL}2`), unknown).state, 'changed', '商品换了图片地址，旧框失效')
assert.equal(resolveDisplayImage(product({ imageStatus: 1, imageCrop: { ...crop, sourceVersion: null } }), at('1800000000')).state, 'confirmed', '画框时没查到修改时间的只比地址')

// 版本号：裁剪图一直带画框时的修改时间；没裁剪的图只有最近 31 天换过才带，平时和商品列表共用缓存
assert.equal(resolveDisplayImage(confirmed, unknown, NOW).version, '1700000000')
assert.equal(resolveDisplayImage(product(null), at('1800000000'), NOW).version, '1800000000')
assert.equal(resolveDisplayImage(product(null), at('1800000000'), NOW + 31 * 86_400_000).version, null, '换过很久了：旧缓存早已过期')
assert.equal(resolveDisplayImage(product(null), at(null), NOW).version, null)

// 2) 没有人工确认的框一律不用
assert.equal(resolveDisplayImage(product({ imageStatus: 0, imageCrop: crop }), unknown).crop, null, '待校对的框不生效')
assert.equal(resolveDisplayImage(product({ imageStatus: 0 }), unknown).state, 'pending')
assert.equal(resolveDisplayImage(product(null), unknown).state, 'pending', '没有陈列参数的按待校对')
assert.equal(resolveDisplayImage(product({ imageStatus: 1, imageCrop: { ...crop, width: null } }), unknown).state, 'pending', '框不完整的当没有框')
assert.equal(resolveDisplayImage(product(null, null), unknown).state, 'none')
assert.equal(resolveDisplayImage(product(null, '   '), unknown).url, null)

// 3) 需换图：换过图之后要重新校对，不能一直挂着「需换图」
const replace = { sourceUrl: ORIGINAL, sourceVersion: '1700000000', note: '是色卡' }
assert.equal(resolveDisplayImage(product({ imageStatus: 2, imageCrop: replace }), at('1700000000')).state, 'replace')
assert.equal(resolveDisplayImage(product({ imageStatus: 2, imageCrop: replace }), at('1800000000')).state, 'changed')
assert.equal(resolveDisplayImage(product({ imageStatus: 2, imageCrop: { note: '没有图' } }, null), unknown).state, 'replace', '本来就没有图的也能标需换图')
assert.equal(resolveDisplayImage(product({ imageStatus: 2, imageCrop: { note: '没有图' } }), unknown).state, 'changed', '标的时候没有图、后来有了')

// 4) 有陈列专用图就用它；商品原图再怎么换都不影响它的框
const dedicated = product({ displayImageUrl: DEDICATED, imageStatus: 1, imageCrop: { ...crop, sourceUrl: DEDICATED } })
assert.equal(resolveDisplayImage(dedicated, unknown).url, DEDICATED)
assert.equal(resolveDisplayImage(dedicated, unknown).dedicated, true)
assert.equal(resolveDisplayImage({ ...dedicated, productImage: `${ORIGINAL}2` }, unknown).state, 'confirmed')
assert.equal(resolveDisplayImage(product({ displayImageUrl: DEDICATED, imageStatus: 1, imageCrop: crop }), unknown).state, 'changed', '框是照着商品原图画的，换成专用图后要重新框')

// 5) 坏数据
assert.equal(usableCrop({ ...crop, x: 0.9 }), null, '越界')
assert.equal(usableCrop({ ...crop, height: 0 }), null)
assert.equal(usableCrop({ ...crop, rotation: 45 }), null)
assert.equal(usableCrop({ ...crop, naturalWidth: 0 }), null)
assert.equal(usableCrop(null), null)

// 6) 取图地址：按屏幕宽向上取档，但不超过裁剪框本身的像素
const usable = usableCrop(crop) as ImageCrop
assert.equal(croppedImageUrl(ORIGINAL, usable, 60, '17'), `${ORIGINAL}?imageMogr2/cut/137x352x123x98/thumbnail/80x/format/webp&v=17`)
assert.equal(croppedImageUrl(ORIGINAL, usable, 81), `${ORIGINAL}?imageMogr2/cut/137x352x123x98/thumbnail/137x/format/webp`, '裁剪框只有 137 像素宽，不要求放大到 160')
// 存储桶总是先缩放再旋转：横过来的图显示的宽是没转之前的高，要写成 x320（按高缩）；写 320x 取回来是 320 × 125 的 2.6 倍大
assert.equal(croppedImageUrl(ORIGINAL, { ...usable, rotation: 90 }, 300), `${ORIGINAL}?imageMogr2/cut/137x352x123x98/thumbnail/x320/rotate/90/format/webp`, '转 90 度')
assert.equal(croppedImageUrl(ORIGINAL, { ...usable, rotation: 270 }, 1000), `${ORIGINAL}?imageMogr2/cut/137x352x123x98/thumbnail/x352/rotate/270/format/webp`, '转 270 度，不超过没转之前的高')
assert.equal(croppedImageUrl(ORIGINAL, { ...usable, rotation: 180 }, 60), `${ORIGINAL}?imageMogr2/cut/137x352x123x98/thumbnail/80x/rotate/180/format/webp`, '转 180 度宽高不变')
assert.equal(croppedImageUrl(ORIGINAL, { ...usable, naturalWidth: 6000, naturalHeight: 6000 }, 5000), `${ORIGINAL}?imageMogr2/cut/1644x4224x1476x1176/thumbnail/1280x/format/webp`, '最大一档封顶')
assert.equal(croppedImageUrl(ORIGINAL, { ...usable, x: 0.999, width: 0.001 }, 10), `${ORIGINAL}?imageMogr2/cut/1x352x499x98/thumbnail/1x/format/webp`, '取整后不能超出图片')
assert.equal(wholeImageUrl(ORIGINAL, 640, '17'), `${ORIGINAL}?imageMogr2/thumbnail/640x640%3E/format/webp&v=17`, '只缩小不放大')
assert.equal(wholeImageUrl('https://example.com/a.jpg', 640, '17'), 'https://example.com/a.jpg', '外链处理不了，用原地址')

// 7) 放进包装框：等比、靠上、左右居中
const box = { x: 10, y: 20, width: 40, height: 120 }
const tube = placeInPackage(137, 352, box)
assert.equal(tube.width, 40)
assert.ok(Math.abs(tube.height - 102.77) < 0.01, '比包装宽的商品：宽度占满，下面空一截')
assert.deepEqual([tube.x, tube.y], [10, 20], '靠上')
const narrow = placeInPackage(100, 600, box)
assert.deepEqual(narrow, { x: 20, y: 20, width: 20, height: 120 }, '比包装窄的商品：高度占满，左右居中')

// 8) 页面里裁剪：整张图摆好以后，裁剪框的四条边正好落在要显示的位置上
for (const rotation of [0, 90, 180, 270] as const) {
  const rotated: ImageCrop = { x: 0.2, y: 0.1, width: 0.3, height: 0.5, naturalWidth: 800, naturalHeight: 600, rotation }
  const size = croppedPixelSize(rotated)
  const placed = placeInPackage(size.width, size.height, box)
  const whole = wholeImagePlacement(rotated, placed)
  const corners = [[rotated.x, rotated.y], [rotated.x + rotated.width, rotated.y + rotated.height]].map(([rx, ry]) => {
    const dx = whole.x + rx * whole.width - whole.centerX
    const dy = whole.y + ry * whole.height - whole.centerY
    const angle = (rotation * Math.PI) / 180
    return [whole.centerX + dx * Math.cos(angle) - dy * Math.sin(angle), whole.centerY + dx * Math.sin(angle) + dy * Math.cos(angle)]
  })
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-6
  const xs = corners.map((corner) => corner[0]).sort((a, b) => a - b)
  const ys = corners.map((corner) => corner[1]).sort((a, b) => a - b)
  assert.ok(near(xs[0], placed.x) && near(xs[1], placed.x + placed.width), `旋转 ${rotation} 度时左右边对得上`)
  assert.ok(near(ys[0], placed.y) && near(ys[1], placed.y + placed.height), `旋转 ${rotation} 度时上下边对得上`)
  assert.ok(near(whole.width / whole.height, 800 / 600), '整张图不变形')
}

// 9) 右侧的提示数字（设计图 4 上的样例）
assert.equal(clearZoomPercent(usable, 40, 120), 340, '商品部分宽 137 像素、对应 40 毫米')
assert.ok(Math.abs(cropAspectDifference(usable, 40, 120) - 0.1676) < 0.001)
assert.ok(cropAspectDifference({ ...usable, rotation: 90 }, 40, 120) > 5, '比例按转过之后算')

// 10) 同系列的前缀
assert.equal(seriesPrefixOf('HB209-107'), 'HB209-')
assert.equal(seriesPrefixOf(' MP120-8-停售 '), 'MP120-8-')
assert.equal(seriesPrefixOf('MC163'), null)
assert.equal(seriesPrefixOf('-107'), null)
assert.equal(seriesPrefixOf('HB209-'), null)
assert.equal(seriesPrefixOf(null), null)

console.log('ok displayImage')
