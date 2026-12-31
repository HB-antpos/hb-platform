import assert from 'node:assert/strict'
import { createRoot } from 'react-dom/client'
import { useInstantImage, useItemsInView } from './canvasHooks'
import type { ItemBox } from './designerLogic'

// 哪些裁剪图取高清：只有看得见的；看过的来回滚动不变糊；换了缩放重新算。刚打开时先用已经加载过的尺寸垫着。

let nextFrame: (() => void) | null = null
Reflect.set(globalThis, 'window', {
  HTMLIFrameElement: class {},
  requestAnimationFrame: (callback: () => void) => {
    nextFrame = callback
    return 1
  },
  cancelAnimationFrame: () => {
    nextFrame = null
  },
})
const settle = async () => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve))
}

let onScroll: (() => void) | null = null
const scroll = {
  scrollLeft: 0, scrollTop: 0, clientWidth: 400, clientHeight: 400,
  addEventListener: (_name: string, listener: () => void) => { onScroll = listener },
  removeEventListener: () => { onScroll = null },
}
/** 从上到下一行一个，每行 1000 × 缩放。 */
const rows = (zoom: number): ItemBox[] => [0, 1, 2].map((index) => ({ guid: `r${index}`, left: 0, right: 100, top: index * 1000 * zoom, bottom: index * 1000 * zoom + 100 }))

let boxes = rows(1)
let visible: ReadonlySet<string> = new Set()
let renders = 0
const scrollRef = { current: scroll as unknown as HTMLElement }
function Harness() {
  renders += 1
  visible = useItemsInView(scrollRef, boxes)
  return null
}
const noop = () => undefined
const events = { addEventListener: noop, removeEventListener: noop }
const mountPoint = () => createRoot({ ...events, nodeType: 1, tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', textContent: '', ownerDocument: events } as unknown as HTMLElement)
const root = mountPoint()
const names = () => [...visible].join(',')
const scrollTo = async (top: number) => {
  scroll.scrollTop = top
  onScroll?.()
  nextFrame?.()
  await settle()
}

try {
  root.render(<Harness />)
  await settle()
  assert.equal(names(), 'r0', '一打开只有眼前的')

  await scrollTo(1000)
  assert.equal(names(), 'r0,r1', '滚到了就加进来，看过的保留')
  const settled = renders
  await scrollTo(0)
  assert.equal(names(), 'r0,r1')
  assert.equal(renders, settled, '集合没变就不重新渲染')

  boxes = rows(2)
  root.render(<Harness />)
  await settle()
  assert.equal(names(), 'r0', '换了缩放：只留当前看得见的')

  boxes = []
  root.render(<Harness />)
  await settle()
  assert.equal(names(), '', '没有裁剪图就是空的')
} finally {
  root.unmount()
  await settle()
}
assert.equal(onScroll, null, '卸载后不再监听滚动')

// ---------- 刚打开时先用已经加载过的尺寸 ----------
const failed: string[] = []
let image: ReturnType<typeof useInstantImage>
function Picture({ href }: { href: string | null }) {
  image = useInstantImage(href, (broken) => failed.push(broken))
  return null
}
/** 挂一件商品；返回卸载函数。 */
async function showPicture(href: string | null) {
  const picture = mountPoint()
  picture.render(<Picture href={href} />)
  await settle()
  return () => picture.unmount()
}
const sized = (width: number, crop = '40x120x5x6') => `https://img.example/a.jpg?imageMogr2/cut/${crop}/thumbnail/${width}x/format/webp&v=1`

let close = await showPicture(sized(80))
assert.equal(image!.href, sized(80), '第一次见到这张图：直接取要的尺寸')
image!.onLoad()
await settle()
close()

close = await showPicture(sized(320))
assert.equal(image!.href, sized(80), '全屏里先用设计器加载过的小图')
image!.onLoad()
await settle()
assert.equal(image!.href, sized(320), '小图画出来以后换成高清')
image!.onError()
assert.deepEqual(failed, [sized(320)], '高清图取不到才算失败')
close()

close = await showPicture(sized(320))
image!.onError()
await settle()
assert.equal(image!.href, sized(320), '垫底的图取不到就直接取要的')
assert.equal(failed.length, 1, '垫底的图取不到不算失败')
close()

close = await showPicture(sized(80))
image!.onLoad()
await settle()
close()
close = await showPicture(sized(80))
image!.onError()
assert.deepEqual(failed.slice(1), [sized(80)], '垫底的就是要的那张：取不到直接算失败，不能一直空着')
close()

close = await showPicture(sized(320, '30x90x5x6'))
assert.equal(image!.href, sized(320, '30x90x5x6'), '裁剪框改过：不拿旧画面垫')
close()
close = await showPicture(null)
assert.equal(image!.href, null)
close()
await settle()
console.log('canvasHooks.test: ok')
