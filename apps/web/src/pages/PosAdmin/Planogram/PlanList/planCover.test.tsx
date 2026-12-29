import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import type { PlanogramCoverItemDto } from '../../../../types/planogram'
import { resetImageLastModifiedForTest } from '../displayImage/imageLastModified'
import PlanCover from './PlanCover'

// 方案列表的缩略图：后端给出货架上的一小块（毫米），这里按 96 px 宽画出来；取哪张图、怎么裁和画布用同一套规则。

Reflect.set(globalThis, 'window', { devicePixelRatio: 2 })
let lookups = 0
resetImageLastModifiedForTest({ fetcher: async () => { lookups += 1; return { versions: {}, missing: [] } } })

const cos = 'https://hb-1250000000.cos.ap-shanghai.myqcloud.com/tube.jpg'
const dats = 'https://www.dats.com.au/media/61078.jpg'
const item = (patch: Partial<PlanogramCoverItemDto> = {}): PlanogramCoverItemDto => ({
  x: 30, y: 20, width: 60, height: 120, flat: false, productImage: null, displayImageUrl: null, imageCrop: null, imageStatus: 0, ...patch,
})
const cropOf = (sourceUrl: string, rotation: 0 | 90 = 0) => ({ sourceUrl, sourceVersion: '1700000000', naturalWidth: 1000, naturalHeight: 1000, x: 0.25, y: 0.1, width: 0.4, height: 0.8, rotation })
// 240 mm 画成 96 px：1 mm = 0.4 px
const render = (...items: PlanogramCoverItemDto[]) => renderToStaticMarkup(<PlanCover cover={{ widthMm: 240, heightMm: 160, items }} />)
const AT_ITEM = 'left:12px;top:8px;width:24px;height:48px'

assert.equal(renderToStaticMarkup(<PlanCover cover={null} />), '<span class="planogram-plan-cover" aria-hidden="true"></span>', '空方案留一个空框，名称才对得齐；只是装饰，读屏不念')

assert.ok(render(item()).includes(`<span class="planogram-plan-cover-blank" style="${AT_ITEM}"></span>`), '没有图的商品画灰块，位置按比例换算')

const whole = render(item({ productImage: cos }))
assert.ok(whole.includes(`src="${cos}?imageMogr2/thumbnail/160x160%3E/format/webp"`) && whole.includes('class="is-whole"') && whole.includes(AT_ITEM), '没校对过：整张图缩小后放在包装的位置')
assert.ok(whole.includes('loading="lazy"') && whole.includes('alt=""'), '滚到才加载')
assert.ok(render(item({ productImage: dats })).includes(`src="${dats}"`), '供应商网站的图不能缩，用原图')
assert.ok(render(item({ productImage: dats, displayImageUrl: cos })).includes('tube.jpg'), '有陈列专用图就用专用图')

// 校对过：只取商品那一块。裁出来 400×800，正好 1:2，铺满 24×48 的包装；两倍屏要 48 px 宽 → 80 这一档
const cropped = render(item({ productImage: cos, imageStatus: 1, imageCrop: cropOf(cos) }))
assert.ok(cropped.includes(`src="${cos}?imageMogr2/cut/400x800x250x100/thumbnail/80x/format/webp&amp;v=1700000000"`), '存储桶裁好、缩好')
assert.ok(cropped.includes(AT_ITEM) && !cropped.includes('is-whole'), '铺满包装')

const inPage = render(item({ productImage: dats, imageStatus: 1, imageCrop: cropOf(dats) }))
assert.ok(inPage.includes(`<span class="planogram-plan-cover-crop" style="${AT_ITEM}">`), '供应商网站的图在页面里裁：外层是包装的位置')
assert.ok(inPage.includes('left:-15px;top:-6px;width:60px;height:60px'), '里面是整张图，挪到裁剪框正好对准（1000 px → 60 px，左边 25%、上边 10% 在框外）')
assert.ok(render(item({ productImage: dats, imageStatus: 1, imageCrop: cropOf(dats, 90) })).includes('transform:rotate(90deg);transform-origin:'), '转过的图跟着转')

// 平放在层板上：从正面看只有一条（60 × 30 mm → 24 × 12 px），图压扁铺满，和画布上一样
const flat = (patch: Partial<PlanogramCoverItemDto>) => render(item({ height: 30, flat: true, ...patch }))
const flatWhole = flat({ productImage: cos })
assert.ok(flatWhole.includes('left:12px;top:8px;width:24px;height:12px') && !flatWhole.includes('is-whole'), '没校对过：整张图压扁铺满那一条')
const SQUASHED = 'left:12px;top:8px;width:24px;height:48px;transform:scaleY(0.25);transform-origin:0 0'
const flatCropped = flat({ productImage: cos, imageStatus: 1, imageCrop: cropOf(cos) })
assert.ok(flatCropped.includes(SQUASHED) && flatCropped.includes('/thumbnail/80x/'), '裁好的图：按原比例铺满宽是 24 × 48，再压到 12 高')
const flatInPage = flat({ productImage: dats, imageStatus: 1, imageCrop: cropOf(dats) })
assert.ok(flatInPage.includes(`<span class="planogram-plan-cover-crop" style="${SQUASHED}">`) && flatInPage.includes('left:-15px;top:-6px;width:60px;height:60px'), '页面里裁：先照立着的摆好，外层整个压扁')

const replaced = render(item({ productImage: cos, imageStatus: 1, imageCrop: cropOf(dats) }))
assert.ok(replaced.includes('class="is-whole"') && !replaced.includes('/cut/'), '图换了地址，旧框不能用在新图上')
assert.equal(lookups, 0, '不为缩略图去查图片的修改时间')

console.log('planCover.test: ok')
