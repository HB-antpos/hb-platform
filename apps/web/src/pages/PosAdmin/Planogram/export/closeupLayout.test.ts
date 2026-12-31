import assert from 'node:assert/strict'
import type { ItemView } from '../Designer/BoardCanvas'
import { bayWindows, inWindowBays, itemExtents, planCloseups, splitBay, type CloseupPlan, type CloseupPlanArgs, type ItemExtent } from './closeupLayout'

// 放大图的纯逻辑：每件商品占多大、一节里怎么从上往下分段、窗口留多少白、比例和页数怎么权衡、窄的几节什么时候并排。
// 坐标都是「货架整体坐标」（mm）：节 2 的商品 x 从 900 起。

const SHELF = { bayWidthMm: 900, totalHeightMm: 1200 }
let seq = 0
const box = (bay: number, left: number, top: number, width: number, height: number): ItemExtent => {
  seq += 1
  return { guid: `i${seq}`, bay, left: (bay - 1) * SHELF.bayWidthMm + left, right: (bay - 1) * SHELF.bayWidthMm + left + width, top, bottom: top + height }
}
/** 一节里横着排一排同样大的商品。 */
const rowOf = (bay: number, top: number, count: number, width: number, height: number) => Array.from({ length: count }, (_, index) => box(bay, 30 + index * (width + 10), top, width, height))

// ---------------------------------------------------------------------------
// 1) 每件商品画出来占的范围
// ---------------------------------------------------------------------------
const view = (patch: Record<string, unknown>) =>
  ({
    item: { guid: 'a', bayIndex: 2 },
    geometry: { centerX: 100, top: 210, bottom: 300, holeY: 200 },
    tag: null,
    boardOriginMm: 912.5,
    specWidthMm: 60,
    onDeck: false,
    ...patch,
  }) as unknown as ItemView

assert.deepEqual(itemExtents([view({})]), [{ guid: 'a', bay: 2, left: 982.5, right: 1042.5, top: 200, bottom: 300 }], '挂着的：从孔心算起，左右是包装宽')
assert.deepEqual(
  itemExtents([view({ tag: { topMm: 190, widthMm: 80, heightMm: 26 } })])[0],
  { guid: 'a', bay: 2, left: 972.5, right: 1052.5, top: 200, bottom: 300 },
  '价签比包装宽：左右按价签',
)
assert.deepEqual(
  itemExtents([view({ onDeck: true, tag: { topMm: 302, widthMm: 40, heightMm: 26 } })])[0],
  { guid: 'a', bay: 2, left: 982.5, right: 1042.5, top: 210, bottom: 328 },
  '摆着的：没有孔，从包装顶边算起；价签贴在板的前沿，在商品下面，也要算进来',
)
// 平放的（400 × 600 的片材）：specWidthMm / geometry 已经是占位的那一条，不是立起来的整张
assert.deepEqual(
  itemExtents([view({ onDeck: true, flat: true, specWidthMm: 400, geometry: { centerX: 210, top: 470, bottom: 500, holeY: 500 }, tag: { topMm: 502, widthMm: 80, heightMm: 26 } })])[0],
  { guid: 'a', bay: 2, left: 922.5, right: 1322.5, top: 470, bottom: 528 },
  '平放的：只占叠起来那一条',
)

// ---------------------------------------------------------------------------
// 2) 一节从上往下分段
// ---------------------------------------------------------------------------
const topsOf = (segments: ItemExtent[][]) => segments.map((segment) => segment.map((entry) => entry.top))
const threeRows = [...rowOf(1, 400, 2, 80, 100), ...rowOf(1, 0, 2, 80, 100), ...rowOf(1, 200, 2, 80, 100)]
assert.deepEqual(topsOf(splitBay(threeRows, 300)), [[0, 0, 200, 200], [400, 400]], '放得下两排就放两排，同一排不拆开')
assert.deepEqual(topsOf(splitBay(threeRows, 299)), [[0, 0], [200, 200], [400, 400]], '第二排差一点放不下：整排挪到下一段')
assert.deepEqual(topsOf(splitBay(threeRows, 9999)), [[0, 0, 200, 200, 400, 400]])
// 高低不齐：左边一件很高的，右边两件矮的；高的放不进第一段就在下一段完整画出来，不切开
const uneven = [box(1, 0, 0, 80, 100), box(1, 100, 50, 80, 400), box(1, 200, 120, 80, 100)]
assert.deepEqual(splitBay(uneven, 420).map((segment) => segment.map((entry) => entry.top)), [[0, 120], [50]])
assert.deepEqual(splitBay([box(1, 0, 0, 80, 500), box(1, 0, 600, 80, 100)], 300).map((segment) => segment.length), [1, 1], '一件比一页还高：单独成一段，不会死循环')
assert.deepEqual(splitBay([], 300), [])

// ---------------------------------------------------------------------------
// 3) 不分段的窗口（高清成品图用）
// ---------------------------------------------------------------------------
const sparse = [box(2, 300, 400, 100, 200), box(2, 450, 420, 100, 250), box(1, 100, 100, 50, 50)]
assert.deepEqual(
  bayWindows(sparse, SHELF).map(({ guids, ...rect }) => ({ ...rect, count: guids.size })),
  [
    { bayFrom: 1, bayTo: 1, left: 80, right: 170, top: 86, bottom: 162, count: 1 },
    { bayFrom: 2, bayTo: 2, left: 1180, right: 1470, top: 386, bottom: 682, count: 2 },
  ],
  '每节一个窗口、按节排；四周留白：左右 20、上 14、下 12',
)
assert.deepEqual(
  bayWindows([box(1, 5, 3, 890, 1192)], SHELF).map(({ left, right, top, bottom }) => [left, right, top, bottom]),
  [[0, 900, 0, 1200]],
  '贴着边的商品：留白不越过这一节的边，也不越过板顶和底板',
)
assert.deepEqual(
  bayWindows([box(1, -15, -8, 100, 1230)], SHELF).map(({ left, right, top, bottom }) => [left, right, top, bottom]),
  [[-15, 105, -8, 1222]],
  '商品自己越界：以商品为准，不能把它裁掉',
)
assert.deepEqual(bayWindows([], SHELF), [])

// ---------------------------------------------------------------------------
// 4) 比例和页数
// ---------------------------------------------------------------------------
const PX_PER_MM = 2.9
const BAY_TITLE = 16
const A3_LANDSCAPE: Omit<CloseupPlanArgs, 'extents'> = { shelf: SHELF, area: { width: 1130, height: 700 }, bayTitlePx: BAY_TITLE, pxPerMm: PX_PER_MM, paperShortMm: 297 }
const A3_PORTRAIT = { ...A3_LANDSCAPE, area: { width: 773, height: 1050 } }
const A4_PORTRAIT = { ...A3_LANDSCAPE, area: { width: 521, height: 690 }, paperShortMm: 210 }
const ratioOf = (plan: CloseupPlan) => PX_PER_MM / plan.scale

/** 不管怎么分，都要成立：放得进页面、每件商品完整归一页、同一节的几页左右对齐。 */
function check(plan: CloseupPlan, args: CloseupPlanArgs, label: string) {
  for (const window of plan.windows) {
    const title = window.bayTo > window.bayFrom ? args.bayTitlePx : 0
    assert.ok((window.right - window.left) * plan.scale <= args.area.width + 1e-6, `${label}：不超出页宽`)
    assert.ok((window.bottom - window.top) * plan.scale + title <= args.area.height + 0.1, `${label}：不超出页高`)
    for (const entry of args.extents.filter(({ guid }) => window.guids.has(guid))) {
      assert.ok(inWindowBays(window, entry.bay) && entry.left >= window.left && entry.right <= window.right && entry.top >= window.top && entry.bottom <= window.bottom, `${label}：商品完整`)
    }
    const sameBay = plan.windows.filter((other) => inWindowBays(other, window.bayFrom))
    assert.ok(sameBay.every((other) => other.bayTo === window.bayTo && other.left === window.left && other.right === window.right), `${label}：同一节左右对齐`)
  }
  assert.deepEqual(plan.windows.flatMap((window) => [...window.guids]).sort(), args.extents.map(({ guid }) => guid).sort(), `${label}：不漏、不重`)
}

const none = planCloseups({ ...A3_LANDSCAPE, extents: [] })
assert.ok(none.windows.length === 0 && none.scale > 0, '还没有商品：没有窗口，比例仍是正常数字')

const single = { ...A3_LANDSCAPE, extents: [box(1, 400, 400, 60, 100)] }
assert.equal(ratioOf(planCloseups(single)), 2, '只有一件商品：最多放到 1 : 2，不会整页只剩一个包装')

// 挂满的一节：竖着正好一页（为了一节一页，允许缩到 1 : 6）；横着放要拆，但不会缩得比 1 : 4 更小
const fullBay = Array.from({ length: 7 }, (_, row) => rowOf(1, 40 + row * 160, 8, 95, 130)).flat()
const portrait = { ...A3_PORTRAIT, extents: fullBay }
const portraitPlan = planCloseups(portrait)
check(portraitPlan, portrait, 'A3 竖版挂满一节')
assert.equal(portraitPlan.windows.length, 1)
const landscape = { ...A3_LANDSCAPE, extents: fullBay }
const landscapePlan = planCloseups(landscape)
check(landscapePlan, landscape, 'A3 横版挂满一节')
assert.ok(landscapePlan.windows.length > 1 ? ratioOf(landscapePlan) <= 4 + 1e-9 : ratioOf(landscapePlan) <= 6 + 1e-9, `横版比例 1 : ${ratioOf(landscapePlan).toFixed(1)}`)
const small = { ...A4_PORTRAIT, extents: fullBay }
const smallPlan = planCloseups(small)
check(smallPlan, small, 'A4 竖版挂满一节')
assert.equal(smallPlan.windows.length, 1, 'A4 也能一节一页')
assert.ok(ratioOf(smallPlan) <= (6 * 297) / 210 + 1e-9, 'A4 比 A3 小，允许按比例再缩一点')

// 缩小一点就能明显少印几页时才缩。1800 高的货架缩到 1 : 6 也放不进一页，要分页：按最大比例一页只放得下一排（6 页），缩一成多就放得下两排（3 页）
const tallRows = Array.from({ length: 6 }, (_, row) => rowOf(1, row * 300, 3, 250, 280)).flat()
const shrinkable = { ...A3_LANDSCAPE, shelf: { bayWidthMm: 900, totalHeightMm: 1800 }, extents: tallRows }
const shrunk = planCloseups(shrinkable)
check(shrunk, shrinkable, '六排高商品')
assert.deepEqual(shrunk.windows.map((window) => window.guids.size), [6, 6, 6], '两排一页')
const widest = Math.max(...shrunk.windows.map((window) => window.right - window.left))
const maxRatio = (PX_PER_MM * widest) / A3_LANDSCAPE.area.width
assert.ok(ratioOf(shrunk) > maxRatio && ratioOf(shrunk) <= 4, `比放到最大（1 : ${maxRatio.toFixed(1)}）小一点，但不小于 1 : 4（现在 1 : ${ratioOf(shrunk).toFixed(1)}）`)

// 多节：每节单独成页，各页同一个比例；空着的节不出页
const twoBays = { ...A3_PORTRAIT, extents: [...fullBay, ...rowOf(3, 500, 4, 95, 130)] }
const twoBaysPlan = planCloseups(twoBays)
check(twoBaysPlan, twoBays, '节 1 挂满、节 2 空、节 3 一排')
const baysOf = (plan: CloseupPlan) => plan.windows.map((window) => [window.bayFrom, window.bayTo])
assert.deepEqual(baysOf(twoBaysPlan), [[1, 1], [3, 3]])

// 比例由最高的一件决定时，浮点误差不能把它挤到下一页、多出一张空页
for (const height of [333.3, 541.7, 1000.1, 1173.9]) {
  const tall = { ...A3_LANDSCAPE, extents: [box(1, 100, 10, 60, height)] }
  const plan = planCloseups(tall)
  check(plan, tall, `一件 ${height} mm 高的商品`)
  assert.equal(plan.windows.length, 1)
}

// ---------------------------------------------------------------------------
// 5) 窄的几节并排；900、1200 的货架不并
// ---------------------------------------------------------------------------
// 片材架：一节只有 450 宽、2100 高，每层平放一张（占位 400 × 30），一层隔 65
const RACK = { bayWidthMm: 450, totalHeightMm: 2100 }
const rackBay = (bay: number): ItemExtent[] =>
  Array.from({ length: 24 }, (_, level) => ({ guid: `r${bay}-${level}`, bay, left: (bay - 1) * 450 + 25, right: (bay - 1) * 450 + 425, top: 475 + level * 65, bottom: 475 + level * 65 + 58 }))
const rackOf = (bays: number[]) => bays.flatMap(rackBay)
const oneRack = { ...A3_PORTRAIT, shelf: RACK, extents: rackOf([1]) }
const threeRacks = { ...oneRack, extents: rackOf([1, 2, 3]) }
const oneRackPlan = planCloseups(oneRack)
const threeRacksPlan = planCloseups(threeRacks)
check(oneRackPlan, oneRack, '片材架一节')
check(threeRacksPlan, threeRacks, '片材架三节')
assert.deepEqual(baysOf(threeRacksPlan), [[1, 3]], '三节并排，一页画完；一页只画一节的话两边全空着')
assert.ok(ratioOf(threeRacksPlan) <= 6, `比例 1 : ${ratioOf(threeRacksPlan).toFixed(1)}，不小于 1 : 6`)

const eightRacks = { ...oneRack, extents: rackOf([1, 2, 3, 4, 5, 6, 7, 8]) }
const eightRacksPlan = planCloseups(eightRacks)
check(eightRacksPlan, eightRacks, '片材架八节')
assert.ok(eightRacksPlan.windows.every((window) => window.bayTo - window.bayFrom <= 3) && eightRacksPlan.windows.length < 8, '一页放不下全部：几节一组，分几页')

// 中间空着一节：照样能并排，空的那节也画出来（位置才对得上）；加起来放不下就各画各的
assert.deepEqual(baysOf(planCloseups({ ...oneRack, extents: rackOf([1, 3]) })), [[1, 3]])
assert.ok(baysOf(planCloseups({ ...oneRack, extents: rackOf([1, 6]) })).every(([from, to]) => from === to))

// 900 宽的两节：横版 A3 缩到 1 : 4.7 其实并得下，但图会小一大截，不并
const wideBays = { ...A3_LANDSCAPE, extents: [...rowOf(1, 300, 8, 95, 300), ...rowOf(2, 300, 8, 95, 300)] }
const widePlan = planCloseups(wideBays)
check(widePlan, wideBays, '两节 900 宽')
assert.deepEqual(baysOf(widePlan), [[1, 1], [2, 2]])
assert.equal(widePlan.scale, planCloseups({ ...wideBays, extents: rowOf(1, 300, 8, 95, 300) }).scale, '有没有第二节，图都一样大')

// 一件商品就把页高占满：再写一行节号就放不下了，不并排，也不会算出负数
const towers = { ...A3_LANDSCAPE, shelf: RACK, extents: [1, 2].map((bay) => ({ guid: `t${bay}`, bay, left: (bay - 1) * 450 + 100, right: (bay - 1) * 450 + 200, top: 100, bottom: 1900 })) }
const towersPlan = planCloseups(towers)
check(towersPlan, towers, '两件很高的商品')
assert.equal(towersPlan.windows.length, baysOf(towersPlan).some(([from, to]) => to > from) ? 1 : 2)

console.log('closeupLayout.test: ok')
