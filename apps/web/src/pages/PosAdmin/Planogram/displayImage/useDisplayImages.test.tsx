import assert from 'node:assert/strict'
import { createRoot } from 'react-dom/client'
import type { ProductSpecListItemDto } from '../../../../types/planogram'
import { resetImageLastModifiedForTest } from './imageLastModified'
import { useDisplayImages, usePlanProducts, type DisplayImages } from './useDisplayImages'

// 陈列图结果的引用稳定性：画布按引用判断哪件商品要重画，挪动一件商品不能让整板跟着重画。

Reflect.set(globalThis, 'window', { HTMLIFrameElement: class {} })
const settle = async () => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve))
}

const url = (code: string) => `https://hb-1250000000.cos.ap-shanghai.myqcloud.com/${code}.jpg`
const row = (code: string): ProductSpecListItemDto => ({
  productCode: code, itemNumber: code, barcode: '', productName: code, productImage: url(code), retailPrice: 1, hasSpec: true, referencedPlanCount: 1,
  spec: {
    productCode: code, widthMm: 40, heightMm: 120, depthMm: 30, hangHoleOffsetMm: 10, hangHoleType: 1, hookQtyOverrides: {}, source: 1, imageStatus: 1,
    imageCrop: { sourceUrl: url(code), sourceVersion: '1700000000', naturalWidth: 1000, naturalHeight: 1000, x: 0.2, y: 0.1, width: 0.3, height: 0.8, rotation: 0 },
  },
})

const answers: (() => void)[] = []
resetImageLastModifiedForTest({
  // A 没换过；B 在确认之后被同名覆盖
  fetcher: (urls) => new Promise((resolve) => {
    answers.push(() => resolve({ versions: Object.fromEntries(urls.map((item) => [item, item === url('B') ? '4000000000' : '1700000000'])), missing: [] }))
  }),
})

let props = { items: [{ productCode: 'A' }, { productCode: 'B' }, { productCode: 'A' }], specs: { A: row('A'), B: row('B') } as Record<string, ProductSpecListItemDto> }
let images: DisplayImages = new Map()
let products: readonly ProductSpecListItemDto[] = []
function Harness() {
  products = usePlanProducts(props.items, props.specs)
  images = useDisplayImages(products)
  return null
}
const noop = () => undefined
const events = { addEventListener: noop, removeEventListener: noop }
const root = createRoot({ ...events, nodeType: 1, tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', textContent: '', ownerDocument: events } as unknown as HTMLElement)
const render = async (next: Partial<typeof props> = {}) => {
  props = { ...props, ...next }
  root.render(<Harness />)
  await settle()
}

try {
  await render()
  assert.deepEqual(products.map((product) => product.productCode), ['A', 'B'], '放了两次的商品只列一次')
  assert.equal(images.get('B')?.state, 'confirmed', '修改时间还没查到时先按有效处理')

  const beforeAnswer = images
  answers.forEach((answer) => answer())
  await settle()
  assert.equal(images.get('A')?.state, 'confirmed')
  assert.equal(images.get('B')?.state, 'changed', '查到图片换过：旧框失效')
  assert.notEqual(images, beforeAnswer)

  // 挪动位置（条目是新对象，用到的商品没变）：同一个 Map
  const settled = images
  await render({ items: [{ productCode: 'B' }, { productCode: 'A' }, { productCode: 'A' }] })
  assert.equal(images, settled, '只挪动位置时引用不变')

  // 换了一件商品的图片设置：结果更新
  await render({ specs: { ...props.specs, B: { ...row('B'), spec: null } } })
  assert.equal(images.get('B')?.state, 'pending')

  // 方案清空 / 商品资料缺失：不报错
  await render({ items: [] })
  assert.equal(images.size, 0)
  await render({ items: [{ productCode: 'GHOST' }] })
  assert.equal(images.size, 0)
} finally {
  root.unmount()
  await settle()
}
console.log('useDisplayImages.test: ok')
