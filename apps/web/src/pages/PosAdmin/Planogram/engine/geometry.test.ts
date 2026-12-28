import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  bayBoardOriginX,
  buildPlaced,
  checkPlacement,
  computeDeckPlacement,
  computePlacement,
  deckCeilingAbove,
  deckFootprint,
  deckSurfaceY,
  FLAT_MIN_HEIGHT_MM,
  isDeckItem,
  isDeckPlaced,
  isFlatItem,
  isHoleInRange,
  isHookPlaced,
  pointToBoard,
  resolveDeckFacingQty,
  resolveDeckSurfaces,
  resolvePerHookQty,
  resolvePlacedQty,
  snapAnchorToPoint,
  validateLayout,
  type LayoutContext,
  type LayoutDeck,
  type LayoutHook,
  type LayoutItem,
  type LayoutShelf,
  type LayoutSpec,
} from './geometry'

// 几何引擎测试：读取与后端共用的夹具 layout-cases.json，对全部用例逐条对照（冲突按 (code, itemGuid, otherItemGuid, severity) 排序后逐项比，统计逐字段比）；
// 再补几条夹具之外的性质：拖拽判定 checkPlacement 与整体校验口径一致、吸附与坐标换算。

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function assertEqual<T>(actual: T, expected: T, message: string) {
  if (actual !== expected) {
    throw new Error(`${message}. Expected: ${String(expected)}, received: ${String(actual)}`)
  }
}

function assertNear(actual: number, expected: number, tolerance: number, message: string) {
  if (Math.abs(actual - expected) > tolerance) {
    throw new Error(`${message}. Expected: ${expected} ± ${tolerance}, received: ${actual}`)
  }
}

interface FixtureConflict {
  code: string
  itemGuid: string
  otherItemGuid?: string
  severity: string
}

interface FixtureCase {
  name: string
  shelf: LayoutShelf
  hooks: Record<string, LayoutHook>
  specs: Record<string, LayoutSpec>
  bayCount: number
  gaps: { gapXMm: number; gapYMm: number }
  /** 层板清单；一期的用例没有这个字段。 */
  decks?: LayoutDeck[]
  items: LayoutItem[]
  expectedConflicts: FixtureConflict[]
  expectedStats: { itemCount: number; skuCount: number; unitCount: number; retailValue: number; fillPercent: number; conflictCount: number }
}

const fixture = JSON.parse(readFileSync(resolve('src/pages/PosAdmin/Planogram/engine/fixtures/layout-cases.json'), 'utf8')) as {
  version: number
  toleranceMm: number
  cases: FixtureCase[]
}

assertEqual(fixture.version, 1, '夹具版本')
assert(fixture.cases.length >= 20, `夹具用例数量不应少于 20 个，实际 ${fixture.cases.length}`)

const conflictKey = (c: { code: string; itemGuid: string; otherItemGuid?: string | null; severity: string }) =>
  `${c.code}|${c.itemGuid}|${c.otherItemGuid ?? ''}|${c.severity}`

function contextOf(testCase: FixtureCase): LayoutContext {
  return { shelf: testCase.shelf, hooks: testCase.hooks, specs: testCase.specs, bayCount: testCase.bayCount, gaps: testCase.gaps, decks: testCase.decks }
}

// 层板用例至少要有一批，四个层板冲突代码都要被夹具覆盖到（免得夹具被改回只测挂钩）
const deckCases = fixture.cases.filter((testCase) => testCase.decks !== undefined)
assert(deckCases.length >= 6, `带层板的夹具用例不应少于 6 个，实际 ${deckCases.length}`)
assert(deckCases.some((testCase) => testCase.items.some(isDeckItem)), '夹具里要有层板商品（itemType = 2）')
assert(deckCases.some((testCase) => testCase.items.some(isFlatItem)), '夹具里要有平放的层板商品（itemType = 3）')
const fixtureCodes = new Set(fixture.cases.flatMap((testCase) => testCase.expectedConflicts.map((c) => c.code)))
for (const code of ['DECK_MISSING', 'DECK_OVERFLOW', 'DECK_HEADROOM', 'DECK_BLOCKED']) {
  assert(fixtureCodes.has(code), `夹具没有覆盖冲突代码 ${code}`)
}

// ---------------------------------------------------------------------------
// ① 夹具：冲突与统计逐项对照
// ---------------------------------------------------------------------------
for (const testCase of fixture.cases) {
  const result = validateLayout(contextOf(testCase), testCase.items)
  const actual = result.conflicts.map(conflictKey).sort()
  const expected = testCase.expectedConflicts.map(conflictKey).sort()
  assertEqual(actual.join('\n'), expected.join('\n'), `${testCase.name}：冲突列表`)
  const stats = result.stats
  const want = testCase.expectedStats
  assertEqual(stats.itemCount, want.itemCount, `${testCase.name}：itemCount`)
  assertEqual(stats.skuCount, want.skuCount, `${testCase.name}：skuCount`)
  assertEqual(stats.unitCount, want.unitCount, `${testCase.name}：unitCount`)
  assertNear(stats.retailValue, want.retailValue, 0.005, `${testCase.name}：retailValue`)
  assertEqual(stats.fillPercent, want.fillPercent, `${testCase.name}：fillPercent`)
  assertEqual(stats.conflictCount, want.conflictCount, `${testCase.name}：conflictCount`)
}

// ---------------------------------------------------------------------------
// ② 性质：拖拽判定 checkPlacement ≡ 整体校验里「该条目有没有 error 级冲突」
//    做法：每个条目拿出来当候选，others 是其余条目；结果（是否可放 + 冲突 code / 对方）必须与整体校验里该条目的 error 冲突完全一致。
// ---------------------------------------------------------------------------
//    层板候选：checkPlacement 把它排在同一层里 holeCol 不大于它的商品之后；整体校验里 holeCol 相同的按输入顺序排，
//    所以「同一层里有 holeCol 相同、输入顺序更靠后的商品」时两边排法不同，这种候选跳过（设计器保存前会把每层编成 1..n，不会出现）。
let checkedItems = 0
let checkedDeckItems = 0
for (const testCase of fixture.cases) {
  const ctx = contextOf(testCase)
  const whole = validateLayout(ctx, testCase.items)
  for (const [index, item] of testCase.items.entries()) {
    const tiedWithLater =
      isDeckItem(item) &&
      testCase.items.some((other, i) => i > index && isDeckItem(other) && other.bayIndex === item.bayIndex && other.holeRow === item.holeRow && other.holeCol === item.holeCol)
    if (tiedWithLater) continue
    if (isDeckItem(item)) checkedDeckItems += 1
    const others = buildPlaced(ctx, testCase.items.filter((_, i) => i !== index))
    const check = checkPlacement(ctx, others, item)
    const wholeKeys = whole.conflicts
      .filter((c) => c.severity === 'error' && c.itemGuid === item.guid)
      .map((c) => `${c.code}|${c.otherItemGuid ?? ''}`)
      .sort()
    const checkKeys = check.conflicts.map((c) => `${c.code}|${c.otherItemGuid ?? ''}`).sort()
    assertEqual(checkKeys.join(','), wholeKeys.join(','), `${testCase.name} / ${item.guid}：拖拽判定与整体校验一致`)
    assertEqual(check.ok, wholeKeys.length === 0, `${testCase.name} / ${item.guid}：ok 标志`)
    checkedItems += 1
  }
}
assert(checkedItems > 50, '一致性性质应覆盖足够多的条目')
assert(checkedDeckItems > 20, `一致性性质应覆盖足够多的层板商品，实际 ${checkedDeckItems}`)

// ---------------------------------------------------------------------------
// ③ 手算几何：设计稿样例（900×1200、孔距 25、首孔 25、双钩带价签 200/50/52×26/底边高 10）
// ---------------------------------------------------------------------------
const shelf: LayoutShelf = {
  bayWidthMm: 900,
  totalHeightMm: 1200,
  uprightWidthMm: 30,
  baseTopHeightMm: 150,
  holePitchXMm: 25,
  holePitchYMm: 25,
  firstHoleLeftMm: 25,
  firstHoleTopMm: 25,
  holeCols: 33,
  holeRows: 41,
}
const doubleHook: LayoutHook = {
  hasPriceTagArm: true,
  armLengthMm: 200,
  dropMm: 50,
  tipReserveMm: 20,
  tagWidthMm: 52,
  tagHeightMm: 26,
  tagBottomAboveArmMm: 10,
  holeSpanX: 2,
  holeSpanY: 1,
  loadKg: 3,
}
const spec: LayoutSpec = { widthMm: 90, heightMm: 185, depthMm: 20, hangHoleOffsetMm: 10, unitWeightG: 100, hookQtyOverrides: {}, retailPrice: 3.5 }

const placement = computePlacement(shelf, doubleHook, spec, 11, 2)
assertEqual(placement.holeX, 275, '孔心 x = 25 + (11−1)×25')
assertEqual(placement.holeY, 50, '孔心 y = 25 + (2−1)×25')
assertEqual(placement.centerX, 287.5, '双钩中心 = 孔心 + 12.5')
assertEqual(placement.left, 242.5, '左 = 中心 − 45')
assertEqual(placement.right, 332.5, '右 = 中心 + 45')
assertEqual(placement.productTop, 90, '商品顶 = 50 + 50 − 10')
assertEqual(placement.bottom, 275, '商品底 = 90 + 185')
// 价签顶 = 孔心 + 钩高 − 价签底边高 − 价签高 = 50 + 50 − 10 − 26 = 64，高于商品顶 90 → 占位顶取 64
assertEqual(placement.tagTop, 64, '价签顶（与 plano.js 同式）')
assertEqual(placement.top, 64, '占位顶取价签顶与商品顶中较高者')

const noTag = computePlacement(shelf, { ...doubleHook, hasPriceTagArm: false, tagWidthMm: 999, tagHeightMm: 999 }, spec, 11, 2)
assertEqual(noTag.tagTop, null, '不带价签臂没有价签顶')
assertEqual(noTag.effectiveWidth, 90, '不带价签臂时价签宽不参与有效宽')
assertEqual(noTag.top, 90, '不带价签臂时占位顶 = 商品顶')

const wideTag = computePlacement(shelf, { ...doubleHook, tagWidthMm: 130 }, spec, 11, 2)
assertEqual(wideTag.effectiveWidth, 130, '价签比商品宽时取价签宽')

assertEqual(isHoleInRange(shelf, doubleHook, 32, 1), true, '双钩占 32、33 列：在孔阵内')
assertEqual(isHoleInRange(shelf, doubleHook, 33, 1), false, '双钩锚点在第 33 列会占到第 34 列：超出')
assertEqual(isHoleInRange(shelf, doubleHook, 0, 1), false, '列号从 1 起')
assertEqual(isHoleInRange(shelf, doubleHook, 1, 42), false, '行号超出 41 行')

// 每钩挂数：条目值 > 规格覆盖 > 建议值（⌊(200−20)÷20⌋ = 9）
assertEqual(resolvePerHookQty({ hookModelGuid: 'h', perHookQty: null }, doubleHook, spec), 9, '建议值')
assertEqual(resolvePerHookQty({ hookModelGuid: 'h', perHookQty: null }, doubleHook, { ...spec, hookQtyOverrides: { h: 12 } }), 12, '规格覆盖优先于建议值')
assertEqual(resolvePerHookQty({ hookModelGuid: 'h', perHookQty: 15 }, doubleHook, { ...spec, hookQtyOverrides: { h: 12 } }), 15, '条目值优先于规格覆盖')
assertEqual(resolvePerHookQty({ hookModelGuid: 'h', perHookQty: 0 }, doubleHook, spec), 9, '条目值 0 视为没填')
assertEqual(resolvePerHookQty({ hookModelGuid: 'h', perHookQty: null }, doubleHook, { ...spec, hookQtyOverrides: { h: 0 } }), 9, '覆盖值 0 视为没填')

// ---------------------------------------------------------------------------
// ④ 吸附与坐标换算
// ---------------------------------------------------------------------------
assertEqual(bayBoardOriginX(shelf, 1), 15, '第 1 节板面左缘 = 半根立柱')
assertEqual(bayBoardOriginX(shelf, 2), 915, '第 2 节板面左缘 = 900 + 15')
const p1 = pointToBoard(shelf, 2, 300, 120)
assertEqual(p1.bayIndex, 1, '300 落在第 1 节')
assertEqual(p1.x, 285, '节内板面 x = 300 − 15')
const p2 = pointToBoard(shelf, 2, 1000, 120)
assertEqual(p2.bayIndex, 2, '1000 落在第 2 节')
assertEqual(p2.x, 85, '1000 − 915')
assertEqual(pointToBoard(shelf, 2, 5000, 0).bayIndex, 2, '超出右端夹在最后一节')
assertEqual(pointToBoard(shelf, 2, -50, 0).bayIndex, 1, '超出左端夹在第一节')

const snapped = snapAnchorToPoint(shelf, doubleHook, 276, 51)
assertEqual(snapped.col, 11, '最近孔列：(276−25)/25 = 10.04 → 11 列')
assertEqual(snapped.row, 2, '最近孔行')
assertEqual(snapAnchorToPoint(shelf, doubleHook, 9999, 9999).col, 32, '双钩锚点最右只能到第 32 列（占 32、33）')
assertEqual(snapAnchorToPoint(shelf, doubleHook, 9999, 9999).row, 41, '最下夹在 41 行')
assertEqual(snapAnchorToPoint(shelf, doubleHook, -500, -500).col, 1, '最左夹在第 1 列')
assertEqual(snapAnchorToPoint({ ...shelf, holePitchXMm: 25.4, firstHoleLeftMm: 12.7 }, doubleHook, 12.7 + 25.4 * 4 + 3, 0).col, 5, '25.4 孔距的小数坐标吸附')

// ---------------------------------------------------------------------------
// ⑤ 层板：支撑面、占位、排位与件数（手算；货架同上，板面 870 × 1050，第 r 行孔 y = 25r）
// ---------------------------------------------------------------------------
const surfaces = resolveDeckSurfaces(shelf, [
  { bayIndex: 1, holeRow: 20, thicknessMm: 30 },
  { bayIndex: 1, holeRow: 20, thicknessMm: 100 }, // 同节同行重复：只认第一块
  { bayIndex: 1, holeRow: 0, thicknessMm: 30 }, // 第 0 行是底板，不能再放层板
  { bayIndex: 1, holeRow: 42, thicknessMm: 30 }, // 超出 41 行孔阵
  { bayIndex: 2, holeRow: 10, thicknessMm: -5 }, // 负厚度按 0
])
assertEqual(surfaces.get(1)?.length, 1, '第 1 节只有一块有效层板')
assertEqual(surfaces.get(1)?.[0].top, 500, '层板上表面 = 25 + (20−1)×25')
assertEqual(surfaces.get(1)?.[0].bottom, 530, '层板下表面 = 上表面 + 厚 30（重复的那块厚 100 不算）')
assertEqual(surfaces.get(2)?.[0].bottom, 250, '负厚度按 0：下表面 = 上表面')
assertEqual(resolveDeckSurfaces(shelf, undefined).size, 0, '没有层板清单 = 没有层板')

assertEqual(deckSurfaceY(shelf, surfaces, 1, 0), 1050, '第 0 行 = 底板 = 板面底边')
assertEqual(deckSurfaceY(shelf, surfaces, 9, 0), 1050, '底板每节都有，哪怕这一节没有任何层板')
assertEqual(deckSurfaceY(shelf, surfaces, 1, 20), 500, '有层板的行')
assertEqual(deckSurfaceY(shelf, surfaces, 1, 21), null, '没有层板的行')
assertEqual(deckSurfaceY(shelf, surfaces, 2, 20), null, '别的节的层板不算')

assertEqual(deckCeilingAbove(surfaces, 1, 1050), 530, '底板上方的天花板 = 上一层层板的下表面')
assertEqual(deckCeilingAbove(surfaces, 1, 500), 0, '最上面一层的天花板 = 板顶')
assertEqual(deckCeilingAbove(surfaces, 3, 1050), 0, '没有层板的节 = 板顶')

const onDeck = computeDeckPlacement({ widthMm: 200, heightMm: 300 }, 220, 500)
assertEqual(onDeck.left, 220, '层板商品左边缘 = 给定位置')
assertEqual(onDeck.right, 420, '右 = 左 + 宽')
assertEqual(onDeck.top, 200, '顶 = 支撑面 − 高')
assertEqual(onDeck.bottom, 500, '底边落在支撑面上')
assertEqual(onDeck.tagTop, null, '层板商品没有价签臂')
assertEqual(onDeck.holeX, 320, '抓取基准 = 底边中点 x')
assertEqual(onDeck.holeY, 500, '抓取基准 = 支撑面 y')

assertEqual(resolveDeckFacingQty({ perHookQty: null }), 1, '每面位件数没填按 1')
assertEqual(resolveDeckFacingQty({ perHookQty: 0 }), 1, '0 视为没填')
assertEqual(resolveDeckFacingQty({ perHookQty: 6 }), 6, '填了就用')

const deckSpecs: Record<string, LayoutSpec> = {
  box: { widthMm: 200, heightMm: 300, depthMm: 80, hangHoleOffsetMm: 0, unitWeightG: null, hookQtyOverrides: {}, retailPrice: 10 },
  card: { ...spec },
}
const deckCtx: LayoutContext = {
  shelf,
  hooks: { h: doubleHook },
  specs: deckSpecs,
  bayCount: 1,
  gaps: { gapXMm: 10, gapYMm: 10 },
  decks: [{ bayIndex: 1, holeRow: 20, thicknessMm: 30 }],
}
const mixed: LayoutItem[] = [
  { guid: 'b2', itemType: 2, bayIndex: 1, productCode: 'box', hookModelGuid: '', holeCol: 2, holeRow: 20, perHookQty: 4 },
  { guid: 'hk', bayIndex: 1, productCode: 'card', hookModelGuid: 'h', holeCol: 30, holeRow: 2, perHookQty: null },
  { guid: 'b1', itemType: 2, bayIndex: 1, productCode: 'box', hookModelGuid: '', holeCol: 1, holeRow: 20, perHookQty: null },
  { guid: 'nb', itemType: 2, bayIndex: 1, productCode: 'box', hookModelGuid: '', holeCol: 1, holeRow: 7, perHookQty: null },
  { guid: 'ns', itemType: 2, bayIndex: 1, productCode: 'ghost', hookModelGuid: '', holeCol: 1, holeRow: 20, perHookQty: null },
]
const mixedPlaced = buildPlaced(deckCtx, mixed)
assertEqual(mixedPlaced.map((entry) => `${entry.item.guid}:${entry.kind}`).join(','), 'b2:deck,hk:hook,b1:deck,nb:deck', '结果按输入顺序；缺参数的不在结果里')
const [placedB2, placedHook, placedB1, placedNoBoard] = mixedPlaced
assert(isDeckPlaced(placedB2) && isDeckPlaced(placedB1) && isDeckPlaced(placedNoBoard) && isHookPlaced(placedHook), '两类条目各自的 kind')
assertEqual(placedB1.geometry?.left, 10, '左起第 1 个：离板面左边一个间距')
assertEqual(placedB2.geometry?.left, 220, '左起第 2 个：前一件右边缘 210 + 间距 10')
assertEqual(placedB2.surfaceY, 500, '层板商品记下所在支撑面')
assertEqual(placedB2.hook, null, '层板商品没有挂钩')
assertEqual(placedNoBoard.geometry, null, '所在的行没有层板：没有占位')
assertEqual(placedNoBoard.surfaceY, null, '所在的行没有层板：没有支撑面')
assertEqual(resolvePlacedQty(placedB2), 4, '层板商品件数 = 每面位件数')
assertEqual(resolvePlacedQty(placedB1), 1, '层板商品没填按 1')
assertEqual(resolvePlacedQty(placedHook), 9, '挂钩商品件数 = 每钩挂数')

// 往层板末尾追加一个面位：只看候选自己
const others = buildPlaced(deckCtx, mixed.slice(0, 3))
const appended = checkPlacement(deckCtx, others, { guid: 'new', itemType: 2, bayIndex: 1, productCode: 'box', hookModelGuid: '', holeCol: 3, holeRow: 20, perHookQty: null })
assertEqual(appended.ok, true, '第三个面位放得下')
assertEqual(appended.geometry?.left, 430, '排在前两件之后：10 + 200 + 10 + 200 + 10')
const noBoard = checkPlacement(deckCtx, others, { guid: 'new', itemType: 2, bayIndex: 1, productCode: 'box', hookModelGuid: '', holeCol: 1, holeRow: 9, perHookQty: null })
assertEqual(noBoard.conflicts.map((c) => c.code).join(','), 'DECK_MISSING', '候选所在的行没有层板')
assertEqual(noBoard.conflicts[0].detail?.row, 9, 'DECK_MISSING 带行号')
const full = buildPlaced(deckCtx, [
  ...mixed.slice(0, 3),
  { guid: 'b3', itemType: 2, bayIndex: 1, productCode: 'box', hookModelGuid: '', holeCol: 3, holeRow: 20, perHookQty: null },
  { guid: 'b4', itemType: 2, bayIndex: 1, productCode: 'box', hookModelGuid: '', holeCol: 4, holeRow: 20, perHookQty: null },
])
const overflow = checkPlacement(deckCtx, full, { guid: 'new', itemType: 2, bayIndex: 1, productCode: 'box', hookModelGuid: '', holeCol: 5, holeRow: 20, perHookQty: null })
assertEqual(overflow.conflicts.map((c) => c.code).join(','), 'DECK_OVERFLOW', '第五个面位排到 850–1050，超出右边')
const tall = checkPlacement({ ...deckCtx, specs: { ...deckSpecs, tall: { ...deckSpecs.box, heightMm: 495 } } }, others, {
  guid: 'new', itemType: 2, bayIndex: 1, productCode: 'tall', hookModelGuid: '', holeCol: 3, holeRow: 20, perHookQty: null,
})
assertEqual(tall.conflicts.map((c) => c.code).join(','), 'DECK_HEADROOM', '高 495 的商品顶到 5，离板顶不到 10')
assertEqual(tall.conflicts[0].detail?.height, 495, 'DECK_HEADROOM 带商品高')
assertEqual(tall.conflicts[0].detail?.room, 490, 'DECK_HEADROOM 带这一层最多放得下的高度 = 500 − 0 − 10')
// 挂钩候选压到层板
const blocked = checkPlacement(deckCtx, others, { guid: 'new', bayIndex: 1, productCode: 'card', hookModelGuid: 'h', holeCol: 20, holeRow: 14, perHookQty: null })
assertEqual(blocked.conflicts.map((c) => c.code).join(','), 'DECK_BLOCKED', '挂在第 14 行：商品底 575 压到 500–530 的层板')

// ---------------------------------------------------------------------------
// ⑥ 平放：占位的宽 = 包装宽，高 = max(30, 包装厚 × 叠的件数)（手算；货架和层板同 ⑤）
// ---------------------------------------------------------------------------
assertEqual(FLAT_MIN_HEIGHT_MM, 30, '平放最少画 30 mm 高（后端 FlatMinHeightMm 是同一个数）')
assert(isDeckItem({ itemType: 3 }) && isFlatItem({ itemType: 3 }), '平放的也是层板商品')
assert(isDeckItem({ itemType: 2 }) && !isFlatItem({ itemType: 2 }), '立放的层板商品不是平放')
assert(!isDeckItem({}) && !isFlatItem({}) && !isDeckItem({ itemType: 1 }) && !isFlatItem({ itemType: 1 }), '挂钩商品两个都不是')
const sheetSize = { widthMm: 400, heightMm: 600, depthMm: 0 }
const cardSize = { widthMm: 210, heightMm: 297, depthMm: 2 }
const footprintText = (size: typeof sheetSize, itemType: 2 | 3, perHookQty: number | null) => {
  const footprint = deckFootprint(size, { itemType, perHookQty })
  return `${footprint.widthMm}x${footprint.heightMm}`
}
assertEqual(footprintText(sheetSize, 2, null), '400x600', '立放：包装宽 × 包装高')
assertEqual(footprintText(sheetSize, 3, null), '400x30', '平放、包装厚没登记：按 30')
assertEqual(footprintText(sheetSize, 3, 99), '400x30', '厚没登记时叠多少件都是 30')
assertEqual(footprintText(cardSize, 3, null), '210x30', '平放 1 件厚 2：不到 30 按 30')
assertEqual(footprintText(cardSize, 3, 15), '210x30', '厚 2 × 15 件 = 30')
assertEqual(footprintText(cardSize, 3, 16), '210x32', '厚 2 × 16 件 = 32')
assertEqual(footprintText(cardSize, 3, 0), '210x30', '件数 0 视为没填（1 件）')
assertEqual(footprintText(cardSize, 2, 16), '210x297', '立放的件数是前后摆几件，不影响正面图上的占位')

// 立放和平放混着排在同一层：都按各自的占位宽从左到右排，底边都落在支撑面上
const flatMixed: LayoutItem[] = [
  { guid: 'u', itemType: 2, bayIndex: 1, productCode: 'box', hookModelGuid: '', holeCol: 1, holeRow: 20, perHookQty: null },
  { guid: 'f', itemType: 3, bayIndex: 1, productCode: 'box', hookModelGuid: '', holeCol: 2, holeRow: 20, perHookQty: 2 },
  { guid: 'g', itemType: 3, bayIndex: 1, productCode: 'card', hookModelGuid: '', holeCol: 3, holeRow: 20, perHookQty: null },
]
const [placedU, placedF, placedG] = buildPlaced(deckCtx, flatMixed)
assert(isDeckPlaced(placedF) && isDeckPlaced(placedG), '平放的也按层板商品排位')
assertEqual(`${placedU.geometry?.left}～${placedU.geometry?.right}|${placedU.geometry?.top}`, '10～210|200', '立放的盒子：高 300')
assertEqual(`${placedF.geometry?.left}～${placedF.geometry?.right}|${placedF.geometry?.top}～${placedF.geometry?.bottom}`, '220～420|340～500', '平放叠 2 件的盒子：宽还是 200，高 = 厚 80 × 2 = 160')
assertEqual(`${placedG.geometry?.left}～${placedG.geometry?.right}|${placedG.geometry?.top}`, '430～520|470', '平放的卡片（厚 20）：按 30 画')
assertEqual(resolvePlacedQty(placedF), 2, '平放的件数 = 叠的件数')
const flatWhole = validateLayout(deckCtx, flatMixed)
assertEqual(flatWhole.conflicts.length, 0, '三件都放得下')
// 占用率按占位面积：200 × 300 + 200 × 160 + 90 × 30 = 94700；板面 870 × 1050 = 913500 → 10.37% → 10
assertEqual(`${flatWhole.stats.unitCount}|${flatWhole.stats.fillPercent}`, '4|10', '件数 1 + 2 + 1；占用率按平放后的那一条算')

// 矮层：第 17 行再加一块层板（425～455），第 20 行这一层净高 = 500 − 455 − 10 = 35
const lowCtx: LayoutContext = { ...deckCtx, decks: [{ bayIndex: 1, holeRow: 17, thicknessMm: 30 }, { bayIndex: 1, holeRow: 20, thicknessMm: 30 }] }
const cardOnLow = (perHookQty: number | null, itemType: 2 | 3 = 3): LayoutItem => ({ guid: 'new', itemType, bayIndex: 1, productCode: 'card', hookModelGuid: '', holeCol: 1, holeRow: 20, perHookQty })
const headroomText = (conflicts: readonly { code: string; detail?: { height?: number; room?: number; flat?: number } }[]) =>
  conflicts.map((c) => `${c.code}|${c.detail?.height}|${c.detail?.room}|${c.detail?.flat}`).join(',')
assertEqual(checkPlacement(lowCtx, [], cardOnLow(null)).ok, true, '平放 1 件（按 30 画）放得下')
assertEqual(headroomText(checkPlacement(lowCtx, [], cardOnLow(null, 2)).conflicts), 'DECK_HEADROOM|185|35|undefined', '同一件商品立着放不下；立放的冲突不带 flat 标记')
assertEqual(headroomText(checkPlacement(lowCtx, [], cardOnLow(2)).conflicts), 'DECK_HEADROOM|40|35|1', '平放叠 2 件（40）也放不下：带平放后的高和 flat 标记')
assertEqual(headroomText(validateLayout(lowCtx, [cardOnLow(2)]).conflicts), 'DECK_HEADROOM|40|35|1', '整体校验给出同样的数字')

console.log('geometry.test: ok')
