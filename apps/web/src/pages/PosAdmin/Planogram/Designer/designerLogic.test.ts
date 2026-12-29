import type { PlanogramDetailDto } from '../../../../types/planogram'
import { validateLayout, type LayoutContext, type LayoutHook, type LayoutShelf, type LayoutSpec } from '../engine/geometry'
import {
  boxesInView,
  buildDropHint,
  buildSaveInput,
  clampZoom,
  conflictLocateList,
  createDesignerItem,
  deckItemTypeOf,
  deckPlacementConflicts,
  deckRowItems,
  deckSurfaceBelow,
  deckSurfacesOfBay,
  distributeRow,
  docFromDetail,
  DROP_CANDIDATE_GUID,
  edgeScrollSpeed,
  estimateNameWidth,
  findCopyRightSlot,
  findDeck,
  findDeckAppendTarget,
  findFirstFreeSlot,
  HISTORY_LIMIT,
  isDeckHint,
  itemFootLabel,
  itemFootLabelPrint,
  nextLocateGuid,
  nextZoomLevel,
  normalizeDecks,
  patchItem,
  pickHookForProduct,
  placeOnDeck,
  planBatchAdd,
  planDeckMove,
  primaryConflict,
  productColor,
  pushHistory,
  removeDeck,
  removeItemByGuid,
  renumberDeckItems,
  sameConflictSet,
  sameDeckRef,
  sortChecklistItems,
  suggestDeckRow,
  wrapLabel,
  zoomByWheel,
  type DesignerDoc,
  type DesignerItem,
} from './designerLogic'

// 设计器纯逻辑测试：数字取自设计稿样例（900×1200、孔距 / 首孔 25、双钩带价签 200 / 50 / 52×26 / 底边高 10、圆珠笔 90×185×20）。

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function assertEqual<T>(actual: T, expected: T, message: string) {
  if (actual !== expected) {
    throw new Error(`${message}. Expected: ${String(expected)}, received: ${String(actual)}`)
  }
}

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
const hook: LayoutHook = {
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
const pen: LayoutSpec = { widthMm: 90, heightMm: 185, depthMm: 20, hangHoleOffsetMm: 10, unitWeightG: 20, hookQtyOverrides: {}, retailPrice: 3.5 }
const ctx: LayoutContext = {
  shelf,
  hooks: { H: hook },
  specs: { PEN: pen },
  bayCount: 2,
  gaps: { gapXMm: 10, gapYMm: 10 },
}
const item = (guid: string, bayIndex: number, holeCol: number, holeRow: number, productCode = 'PEN'): DesignerItem =>
  createDesignerItem({ guid, productCode, hookModelGuid: 'H', bayIndex, holeCol, holeRow })

// ---------- 撤销栈：上限 50，超出丢最早的 ----------
const emptyDoc: DesignerDoc = { name: 'a', notes: '', shelfModelGuid: 's', bayCount: 2, gapXMm: 10, gapYMm: 10, items: [], decks: [] }
let past: DesignerDoc[] = []
for (let i = 0; i < 60; i += 1) past = pushHistory(past, { ...emptyDoc, name: `v${i}` })
assertEqual(past.length, HISTORY_LIMIT, '撤销栈上限 50')
assertEqual(HISTORY_LIMIT, 50, '上限常量是 50')
assertEqual(past[0].name, 'v10', '丢掉最早的 10 条')
assertEqual(past[past.length - 1].name, 'v59', '最新的在末尾')

// ---------- 文档与保存请求 ----------
const detail = {
  header: { guid: 'p1', name: ' 文具挂板 ', notes: null, shelfModelGuid: 's', shelfModelName: '', bayCount: 2, gapXMm: 10, gapYMm: 8, status: 0, version: 3, itemCount: 0, skuCount: 0, unitCount: 0, fillPercent: 0, conflictCount: 0, publishedVersion: null, publishedAt: null, updatedAt: null, updatedBy: null },
  rowVersion: '2026-11-04T10:12:00.0000000Z',
  items: [
    { guid: 'b', bayIndex: 1, face: 0, itemType: 1, productCode: 'PEN', hookModelGuid: 'H', holeCol: 9, holeRow: 2, perHookQty: 12, sortOrder: 5, specChanged: true },
    { guid: 'a', bayIndex: 1, face: 0, itemType: 1, productCode: 'PEN', hookModelGuid: 'H', holeCol: 3, holeRow: 2, perHookQty: null, sortOrder: 1 },
  ],
  shelfModel: {},
  hookModels: [],
  productSpecs: [],
  conflicts: [],
  stats: { itemCount: 2, skuCount: 1, unitCount: 0, retailValue: 0, fillPercent: 0, conflictCount: 0 },
} as unknown as PlanogramDetailDto
const doc = docFromDetail(detail)
assertEqual(doc.items.map((entry) => entry.guid).join(','), 'a,b', '明细按 sortOrder 排序')
assertEqual(doc.items[1].specChanged, true, '保留「参数已变」标记')
assertEqual(doc.notes, '', '没有备注时用空串')
assertEqual(doc.gapYMm, 8, '上下间距取方案值')
const save = buildSaveInput(doc, 'rv-1')
assertEqual(save.name, '文具挂板', '名称去首尾空格')
assertEqual(save.notes, null, '空备注提交 null')
assertEqual(save.rowVersion, 'rv-1', '带 rowVersion')
assertEqual(save.items.map((entry) => entry.sortOrder).join(','), '0,1', 'sortOrder 按当前顺序重排')
assert(save.items.every((entry) => entry.face === 0 && entry.itemType === 1), 'face 恒 0；挂钩商品 itemType 为 1')
assertEqual(doc.decks.length, 0, '老后端的详情没有 decks：文档里是空数组')
assertEqual(JSON.stringify(save.decks), '[]', '保存请求每次都带层板清单（空数组 = 没有层板）')
assert(save.items.every((entry) => !('specChanged' in entry)), '请求里不带 specChanged')
assertEqual(save.items[1].perHookQty, 12, '手填挂数原样提交')

// ---------- 条目增删改 ----------
const base = [item('a', 1, 3, 2), item('b', 1, 9, 2)]
assertEqual(patchItem(base, 'a', { holeCol: 3 }), base, '值没变时返回原数组（不产生新快照）')
assertEqual(patchItem(base, 'zzz', { holeCol: 4 }), base, '找不到时返回原数组')
const patched = patchItem(base, 'a', { holeCol: 4 })
assert(patched !== base && patched[0].holeCol === 4 && base[0].holeCol === 3, '改值产生新数组且不改原数组')
assert(patched[1] === base[1], '未改动的条目保持引用')
assertEqual(removeItemByGuid(base, 'a').length, 1, '删除条目')
assertEqual(removeItemByGuid(base, 'x'), base, '删除不存在的条目返回原数组')

// ---------- 默认挂钩 ----------
const activeHooks = [{ guid: 'H' }, { guid: 'H2' }]
assertEqual(pickHookForProduct('H2', activeHooks, 'H'), 'H2', '默认挂钩优先')
assertEqual(pickHookForProduct('GONE', activeHooks, 'H'), 'H', '默认挂钩已停用 / 不存在：取左栏当前挂钩')
assertEqual(pickHookForProduct(null, activeHooks, 'H2'), 'H2', '没有默认挂钩：取当前挂钩')
assertEqual(pickHookForProduct(null, activeHooks, null), 'H', '都没有：取第一个启用的挂钩')
assertEqual(pickHookForProduct(null, [], null), null, '没有任何启用挂钩')

// ---------- 拖拽落点：吸附 + 可放判定 ----------
// 货架整体坐标：第 1 节板面左缘 15；第 2 节 915。指针在第 1 节 (x=15+275=290, y=51) → 第 11 列、第 2 行
const hintOk = buildDropHint(ctx, [], { xMm: 290, yMm: 51 }, { productCode: 'PEN', hookModelGuid: 'H' })
assert(hintOk !== null, '有参数有挂钩可以出提示')
assertEqual(`${hintOk.bayIndex}/${hintOk.holeCol}/${hintOk.holeRow}`, '1/11/2', '吸附到最近孔位')
assertEqual(hintOk.ok, true, '空板面可放')
const hintSecondBay = buildDropHint(ctx, [], { xMm: 915 + 275, yMm: 51 }, { productCode: 'PEN', hookModelGuid: 'H' })
assertEqual(hintSecondBay?.bayIndex, 2, '指针在第 2 节 → 第 2 节')
assertEqual(hintSecondBay?.holeCol, 11, '第 2 节内的列号从该节板面起算')
assertEqual(buildDropHint(ctx, [], { xMm: 290, yMm: 51 }, { productCode: 'NOPE', hookModelGuid: 'H' }), null, '没有陈列参数不出提示')
assertEqual(buildDropHint(ctx, [], { xMm: 290, yMm: 51 }, { productCode: 'PEN', hookModelGuid: 'NOPE' }), null, '没有挂钩型号不出提示')

import { buildPlaced } from '../engine/geometry'
const placedOne = buildPlaced(ctx, [item('x', 1, 11, 2)])
const hintClash = buildDropHint(ctx, placedOne, { xMm: 290, yMm: 51 }, { productCode: 'PEN', hookModelGuid: 'H' })
assertEqual(hintClash?.ok, false, '落在已有商品上不可放')
assert(hintClash?.conflicts.some((entry) => entry.code === 'HOOK_HOLE_CLASH' && entry.otherItemGuid === 'x'), '同孔：HOOK_HOLE_CLASH 且指向对方')
assertEqual(buildDropHint(ctx, placedOne, { xMm: 290, yMm: 51 }, { productCode: 'PEN', hookModelGuid: 'H' }, 'x')?.ok, true, '拖动已有条目时排除它自己')
const hintEdge = buildDropHint(ctx, [], { xMm: 15 + 25, yMm: 51 }, { productCode: 'PEN', hookModelGuid: 'H' })
assertEqual(hintEdge?.holeCol, 1, '最左一列')
assertEqual(hintEdge?.ok, false, '第 1 列左缘 −7.5 mm 越过板面')
assertEqual(hintEdge?.conflicts[0].code, 'OUT_OF_BOARD', '越界')

// ---------- 向右复制 ----------
// 圆珠笔占位宽 90、间距 10：右缘 + 10 + 半宽 = 中心 + 100 → 向右 4 列
const itemA = item('a', 1, 5, 2)
const copySlot = findCopyRightSlot(ctx, [itemA], 'a')
assertEqual(`${copySlot?.bayIndex}/${copySlot?.holeCol}/${copySlot?.holeRow}`, '1/9/2', '向右复制：净间距恰好等于 10 的第一个孔位')
const occupied = [itemA, item('b', 1, 9, 2)]
assertEqual(findCopyRightSlot(ctx, occupied, 'a')?.holeCol, 13, '右边一个位置被占了，继续向右找下一个可放孔位')
assertEqual(findCopyRightSlot(ctx, [item('r', 1, 32, 2)], 'r'), null, '右侧没有位置返回 null')
assertEqual(findCopyRightSlot(ctx, [itemA], 'missing'), null, '条目不存在返回 null')

// ---------- 第一个空位（键盘 / 按钮添加） ----------
// 第 1 列中心 37.5、左缘 −7.5 越界；第 2 列左缘 17.5 ≥ 间距 10 才可放；行 1 顶 = 价签顶 39 ≥ 10
const firstFree = findFirstFreeSlot(ctx, [], { productCode: 'PEN', hookModelGuid: 'H' })
assertEqual(`${firstFree?.bayIndex}/${firstFree?.holeCol}/${firstFree?.holeRow}`, '1/2/1', '空方案的第一个空位')
// 第 2 列已占（17.5～107.5）：下一件左缘 ≥ 117.5 → 中心 ≥ 162.5 → 第 6 列（第 3～5 列间距不足）
assertEqual(findFirstFreeSlot(ctx, [item('x', 1, 2, 1)], { productCode: 'PEN', hookModelGuid: 'H' })?.holeCol, 6, '被占后挑下一个可放位置')
assertEqual(findFirstFreeSlot(ctx, [], { productCode: 'NOPE', hookModelGuid: 'H' }), null, '没有参数找不到')

// ---------- 整行均分 ----------
// 初始间距 4 列（100 mm）：净间距恰好 10，布局本身是干净的
const rowItems = [item('a', 1, 3, 1), item('b', 1, 7, 1), item('c', 1, 11, 1)]
const distributed = distributeRow(ctx, rowItems, 'b')
assertEqual(validateLayout(ctx, rowItems).stats.conflictCount, 0, '均分前是干净的')
assert(distributed.ok, '三件可以均分')
assert(distributed.moved > 0, '有条目被挪动')
const afterRow = [...distributed.items].sort((x, y) => x.holeCol - y.holeCol)
assertEqual(afterRow.length, 3, '条目数不变')
assert(afterRow[0].holeCol < afterRow[1].holeCol && afterRow[1].holeCol < afterRow[2].holeCol, '顺序不变')
assertEqual(validateLayout(ctx, distributed.items).stats.conflictCount, 0, '均分后没有冲突')
// 理想：870 − 270 = 600，等距 150 → 左缘 150 / 390 / 630 → 中心 195 / 435 / 675 → 列 8（195−12.5−25 = 157.5 → 6.3+1）…按最近孔位取整，误差不超过半个孔距
const centers = afterRow.map((entry) => 25 + (entry.holeCol - 1) * 25 + 12.5)
for (const [index, expected] of [195, 435, 675].entries()) {
  assert(Math.abs(centers[index] - expected) <= 12.5 + 1e-9, `第 ${index + 1} 件中心 ${centers[index]} 距理想位置 ${expected} 不超过半个孔距`)
}
assertEqual(distributeRow(ctx, [item('a', 1, 3, 1)], 'a').ok, false, '只有一件不用均分')
assertEqual((distributeRow(ctx, [item('a', 1, 3, 1)], 'a') as { reason: string }).reason, 'tooFew', '原因 tooFew')
assertEqual((distributeRow(ctx, rowItems, 'zzz') as { reason: string }).reason, 'invalid', '条目不存在')
// 不同节、不同行的条目不参与同一行
const mixed = [...rowItems, item('other-row', 1, 20, 30), item('other-bay', 2, 5, 1)]
const mixedResult = distributeRow(ctx, mixed, 'a')
assert(mixedResult.ok, '混有别行别节的条目时只均分本行')
assertEqual(mixedResult.items.find((entry) => entry.guid === 'other-row')?.holeCol, 20, '别行条目不动')
assertEqual(mixedResult.items.find((entry) => entry.guid === 'other-bay')?.holeCol, 5, '别节条目不动')
// 放不下：10 件 90 宽商品 + 间距超过 870
const tooMany = Array.from({ length: 10 }, (_, i) => item(`m${i}`, 1, 2 + i * 3, 1))
assertEqual((distributeRow(ctx, tooMany, 'm0') as { reason: string }).reason, 'noRoom', '总宽 + 最小间距超出板面：放不下')
// 均分会撞上下面几行的高商品：被拒绝，不改动
const blockedRow = [item('a', 1, 3, 1), item('b', 1, 7, 1), item('d', 1, 11, 1), item('c', 1, 16, 4)]
assertEqual(validateLayout(ctx, blockedRow).stats.conflictCount, 0, '均分前是干净的')
const blocked = distributeRow(ctx, blockedRow, 'a')
assertEqual(blocked.ok, false, '均分后第 2 件会压到第 4 行的商品：拒绝')
assertEqual((blocked as { reason: string }).reason, 'conflict', '原因 conflict')

// ---------- 冲突定位 ----------
const conflicts = [
  { itemGuid: 'c', severity: 'error' as const, code: 'OVERLAP' },
  { itemGuid: 'a', severity: 'warn' as const, code: 'OVERLOAD' },
  { itemGuid: 'b', severity: 'error' as const, code: 'EDGE_GAP' },
]
const locateItems = [item('c', 2, 1, 1), item('a', 1, 1, 1), item('b', 1, 5, 1)]
const locate = conflictLocateList(conflicts, locateItems)
assertEqual(locate.join(','), 'b,c', '只定位 error 级，按 节 → 行 → 列 排序')
assertEqual(nextLocateGuid(locate, null), 'b', '没选中时取第一个')
assertEqual(nextLocateGuid(locate, 'b'), 'c', '下一个')
assertEqual(nextLocateGuid(locate, 'c'), 'b', '循环回到第一个')
assertEqual(nextLocateGuid(locate, 'zzz'), 'b', '选中的不在列表里取第一个')
assertEqual(nextLocateGuid([], 'b'), null, '没有冲突返回 null')
assertEqual(primaryConflict([{ code: 'OVERLOAD', severity: 'warn' }, { code: 'OVERLAP', severity: 'error' }, { code: 'OUT_OF_BOARD', severity: 'error' }])?.code, 'OUT_OF_BOARD', '主要冲突：error 优先，再按判定顺序')
assertEqual(primaryConflict([]), null, '没有冲突')

// ---------- 本地 / 服务端冲突集合比较 ----------
const setA = [{ code: 'OVERLAP', itemGuid: 'a', otherItemGuid: 'b', severity: 'error' as const }, { code: 'OVERLAP', itemGuid: 'b', otherItemGuid: 'a', severity: 'error' as const }]
assertEqual(sameConflictSet(setA, [...setA].reverse()), true, '顺序无关')
assertEqual(sameConflictSet(setA, setA.slice(0, 1)), false, '少一条就不同')
assertEqual(sameConflictSet(setA, [{ ...setA[0], severity: 'warn' as const }, setA[1]]), false, '严重度不同')

// ---------- 画布文字折行 ----------
assertEqual(wrapLabel('', 100, 8, 2).length, 0, '空串没有行')
assertEqual(wrapLabel('圆珠笔10支', 40, 8, 3).join('|'), '圆珠笔10|支', '中文逐字折行')
assertEqual(wrapLabel('胶棒 2 支装', 80, 8, 3).join('|'), '胶棒 2 支装', '放得下不折')
assertEqual(wrapLabel('Ballpoint Pen 10pk', 50, 8, 3).join('|'), 'Ballpoint|Pen 10pk', '拉丁文按单词折行')
const clipped = wrapLabel('一二三四五六七八九十', 24, 8, 2)
assertEqual(clipped.length, 2, '超出最大行数截断')
assert(clipped[1].endsWith('…'), '末行加省略号')
assertEqual(wrapLabel('Superlongwordwithoutspaces', 30, 8, 3).length > 1, true, '超长单词按字符截成多行')
assertEqual(wrapLabel('abc', 4, 8, 2).length, 0, '连一个字都放不下时不画文字')
// 大写字母和 m、w 更宽：分开估，折好的行才不会伸到框外压住旁边的商品
assertEqual(['胶棒', 'ab', 'AB', 'mw', 'MW'].map((text) => estimateNameWidth(text, 100).toFixed(1)).join('|'), '200.0|112.0|134.4|168.0|190.4', '逐字估宽')
assertEqual(wrapLabel('Decoration Clip On', 90, 8, 3).join('|'), 'Decoration Clip On', '大小写混排放得下一行')
assertEqual(wrapLabel('DECORATION CLIP ON', 90, 8, 3).join('|'), 'DECORATION CLIP|ON', '同样的字全大写就要折行')

// ---------- 其它小工具 ----------
assertEqual(itemFootLabel('XD0001211', 15), '1211·×15', '货号后四位 + 每钩挂数（设计稿格式）')
assertEqual(itemFootLabel('HB205-107', 6), '107·×6', '截出来开头是横杠时去掉')
assertEqual(productColor('XD0001211'), productColor('XD0001211'), '同货号颜色稳定')
assert(/^#[0-9a-f]{6}$/.test(productColor('anything')), '颜色是十六进制色值')

// ---------- 批 3：清单顺序（设计器 Tab 选择与 PDF 序号共用） ----------
assertEqual(itemFootLabelPrint('XD0001211', 15), '1211 ×15', '打印版货号后四位 + 空格 + ×每钩（设计稿 print 模式）')
assertEqual(itemFootLabelPrint('XD0001211', 0), '1211', '没填厚度、件数算不出来：不印 ×0')
const unsorted = [
  { guid: 'e', bayIndex: 2, holeRow: 3, holeCol: 2 },
  { guid: 'c', bayIndex: 1, holeRow: 13, holeCol: 2 },
  { guid: 'a', bayIndex: 1, holeRow: 3, holeCol: 7 },
  { guid: 'b', bayIndex: 1, holeRow: 3, holeCol: 2 },
  { guid: 'd', bayIndex: 1, holeRow: 13, holeCol: 2 },
]
assertEqual(sortChecklistItems(unsorted).map((item) => item.guid).join(','), 'b,a,c,d,e', '按 节 → 行 → 列 排序；完全相同位置保持原有先后（稳定）')
assertEqual(unsorted[0].guid, 'e', '不改动传入的数组')
assertEqual(sortChecklistItems([]).length, 0, '空数组')

// ---------- 缩放：范围、档位、滚轮 ----------
assertEqual(clampZoom(10), 25, '最小 25%')
assertEqual(clampZoom(999), 400, '最大 400%')
assertEqual(clampZoom(87.36), 87.4, '保留一位小数：适应算出来的不是整数')
assertEqual(clampZoom(Number.NaN), 25, '算不出来时按最小')
assertEqual(`${nextZoomLevel(87.4, -1)},${nextZoomLevel(87.4, 1)}`, '80,100', '不在档位上时跳到相邻档位')
assertEqual(`${nextZoomLevel(100, -1)},${nextZoomLevel(100, 1)}`, '80,125', '在档位上时走下一档')
assertEqual(nextZoomLevel(99.6, 1), 125, '界面显示 100% 时按 100% 算，点加号不会看着没反应')
assertEqual(`${nextZoomLevel(25, -1)},${nextZoomLevel(400, 1)}`, '25,400', '到头就停住')
assert(zoomByWheel(100, -5) > 100 && zoomByWheel(100, 5) < 100, '往上滚放大，往下滚缩小')
assertEqual(zoomByWheel(100, -120), zoomByWheel(100, -20), '鼠标滚轮一格的数值很大，夹住后不会一格翻几倍')
assertEqual(zoomByWheel(100, -1, 1), zoomByWheel(100, -16), '按行上报的滚轮换算成像素')
assertEqual(zoomByWheel(400, -20), 400, '滚轮也不超过上限')

// ---------- 画布上看得见哪些商品 ----------
const viewBoxes = [0, 1, 2, 3].map((index) => ({ guid: `v${index}`, left: index * 300, top: 0, right: index * 300 + 100, bottom: 200 }))
const inView = (scrollLeft: number, margin: number, scrollTop = 0) => [...boxesInView(viewBoxes, { scrollLeft, scrollTop, clientWidth: 350, clientHeight: 400 }, margin)].join(',')
assertEqual(inView(0, 0), 'v0,v1', '露出一部分也算看得见')
assertEqual(inView(0, 250), 'v0,v1,v2', '四周多算一圈')
assertEqual(inView(500, 0), 'v2', '横向滚动以后只剩眼前的')
assertEqual(inView(0, 0, 900), '', '滚到下面空的地方，一个都没有')

// ---------- 拖到画布边缘自动滚动 ----------
assertEqual(edgeScrollSpeed(400, 800), 0, '中间不滚')
assert(edgeScrollSpeed(10, 800) < 0 && edgeScrollSpeed(790, 800) > 0, '靠近起点往回滚，靠近终点往前滚')
assert(edgeScrollSpeed(2, 800) < edgeScrollSpeed(40, 800), '越靠边越快')
assertEqual(edgeScrollSpeed(-1, 800) + edgeScrollSpeed(801, 800), 0, '指针已经出了画布就不滚')

// =====================================================================
// 层板：方案里的层板清单 + 摆在层板 / 底板上的商品
// =====================================================================
// 板面 870 × 1050；第 20 行孔的高度 = 25 + 19 × 25 = 500，所以第 1 节第 20 行的 30 mm 层板占 500～530；底板面 = 1050。
const box: LayoutSpec = { widthMm: 400, heightMm: 300, depthMm: 100, hangHoleOffsetMm: 0, unitWeightG: 500, hookQtyOverrides: {}, retailPrice: 9 }
const tall: LayoutSpec = { widthMm: 100, heightMm: 600, depthMm: 100, hangHoleOffsetMm: 0, unitWeightG: 500, hookQtyOverrides: {}, retailPrice: 19 }
const huge: LayoutSpec = { widthMm: 100, heightMm: 1100, depthMm: 100, hangHoleOffsetMm: 0, unitWeightG: 500, hookQtyOverrides: {}, retailPrice: 29 }
const deck20 = { bayIndex: 1, holeRow: 20, thicknessMm: 30 }
const deckCtx: LayoutContext = { ...ctx, specs: { PEN: pen, BOX: box, TALL: tall, HUGE: huge }, decks: [deck20] }
/** 摆在层板 / 底板上的商品：order = 这一层左起第几个，row = 层板所在的行（0 = 底板）。 */
const onDeck = (guid: string, bayIndex: number, order: number, row: number, productCode = 'PEN'): DesignerItem =>
  createDesignerItem({ guid, productCode, hookModelGuid: 'H', itemType: 2, bayIndex, holeCol: order, holeRow: row })
const where = (items: readonly DesignerItem[]) => items.map((entry) => `${entry.guid}@${entry.bayIndex}:${entry.holeRow}:${entry.holeCol}`).join(' ')
const errorCodes = (context: LayoutContext, items: readonly DesignerItem[]) => validateLayout(context, items).conflicts.filter((entry) => entry.severity === 'error').map((entry) => `${entry.itemGuid}:${entry.code}`).join(',')

// ---------- 层板商品的数据形状 ----------
const deckSample = onDeck('d', 1, 1, 20)
assertEqual(`${deckSample.itemType}|${deckSample.hookModelGuid}|`, '2||', '层板商品 itemType = 2，不带挂钩（传了也清空）')
assert(!('itemType' in item('h', 1, 3, 2)), '挂钩商品不带 itemType 字段（和一期的数据形状一样）')

// ---------- 层板清单：整理、查找 ----------
const rawDecks = [
  { bayIndex: 2, holeRow: 10, thicknessMm: 30 },
  { bayIndex: 1, holeRow: 20, thicknessMm: 30 },
  { bayIndex: 1, holeRow: 20, thicknessMm: 45 },
  { bayIndex: 1, holeRow: 8, thicknessMm: 18 },
]
assertEqual(normalizeDecks(rawDecks).map((deck) => `${deck.bayIndex}:${deck.holeRow}:${deck.thicknessMm}`).join(','), '1:8:18,1:20:30,2:10:30', '按节、行排序；同节同行重复的只留第一块')
assertEqual(rawDecks[0].bayIndex, 2, '整理不改传入的数组')
assertEqual(findDeck(rawDecks, { bayIndex: 1, holeRow: 20 })?.thicknessMm, 30, '按（节, 行）找层板')
assertEqual(findDeck(rawDecks, { bayIndex: 3, holeRow: 1 }), undefined, '找不到返回 undefined')
assert(sameDeckRef({ bayIndex: 1, holeRow: 20 }, deck20) && !sameDeckRef({ bayIndex: 1, holeRow: 20 }, { bayIndex: 2, holeRow: 20 }) && !sameDeckRef(null, deck20) && !sameDeckRef(null, null), '（节, 行）相同才是同一块层板；空值不等于任何一块')

// ---------- 文档与保存请求：带层板 ----------
const deckDetail = {
  ...detail,
  decks: [{ bayIndex: 2, holeRow: 10, thicknessMm: 30 }, deck20],
  items: [
    { guid: 'x', bayIndex: 1, face: 0, itemType: 2, productCode: 'PEN', hookModelGuid: '', holeCol: 5, holeRow: 20, perHookQty: 3, sortOrder: 0 },
    { guid: 'y', bayIndex: 1, face: 0, itemType: 2, productCode: 'PEN', hookModelGuid: '', holeCol: 2, holeRow: 20, perHookQty: null, sortOrder: 1 },
    { guid: 'h', bayIndex: 1, face: 0, itemType: 1, productCode: 'PEN', hookModelGuid: 'H', holeCol: 3, holeRow: 2, perHookQty: null, sortOrder: 2 },
  ],
} as unknown as PlanogramDetailDto
const deckDoc = docFromDetail(deckDetail)
assertEqual(where(deckDoc.items), 'x@1:20:2 y@1:20:1 h@1:2:3', '打开方案时把每一层的左起顺序整理成 1..n（先后不变），挂钩商品不动')
assertEqual(deckDoc.items.map((entry) => entry.itemType ?? 1).join(','), '2,2,1', '层板商品标 2')
assertEqual(deckDoc.decks.map((deck) => `${deck.bayIndex}:${deck.holeRow}`).join(','), '1:20,2:10', '层板清单按节、行排好')
const deckSave = buildSaveInput(deckDoc, 'rv-2')
assertEqual(deckSave.items.map((entry) => `${entry.itemType}|${entry.hookModelGuid}|${entry.holeRow}|${entry.holeCol}|${entry.perHookQty}`).join(' '), '2||20|2|3 2||20|1|null 1|H|2|3|null', '保存：层板商品 itemType 2、挂钩空串、每面位件数照传')
assertEqual(JSON.stringify(deckSave.decks), JSON.stringify([deck20, { bayIndex: 2, holeRow: 10, thicknessMm: 30 }]), '保存请求带整理过的层板清单')
assert(deckSave.decks !== deckDoc.decks && deckSave.decks?.[0] !== deckDoc.decks[0], '请求里的层板是副本，不和文档共用对象')

// ---------- 清单顺序：底板排在这一节最后 ----------
const deckChecklist = [onDeck('base', 1, 1, 0), item('hook', 1, 9, 3), onDeck('b', 1, 2, 20), onDeck('a', 1, 1, 20), item('bay2', 2, 1, 1)]
assertEqual(sortChecklistItems(deckChecklist).map((entry) => entry.guid).join(','), 'hook,a,b,base,bay2', '自上而下：挂着的 → 层板上的（左起）→ 底板上的，再到下一节')
// 同一节同一行既有层板商品又有挂在这一行孔上的（这种版面会报冲突，但带冲突也能导出）：两种不交叉，层板上的在前
const sameRowMix = [item('h9', 1, 9, 20), onDeck('d2', 1, 2, 20), item('h1', 1, 1, 20), onDeck('d1', 1, 1, 20)]
assertEqual(sortChecklistItems(sameRowMix).map((entry) => entry.guid).join(','), 'd1,d2,h1,h9', '层板商品的「列」是左起第几个，不和孔位列号混着比')
assertEqual(conflictLocateList(sameRowMix.map((entry) => ({ itemGuid: entry.guid, severity: 'error' as const })), sameRowMix).join(','), 'd1,d2,h1,h9', '冲突逐个定位的顺序和清单一致')

// ---------- 挂钩专用的操作不碰层板商品 ----------
const pairOnDeck = [onDeck('a', 1, 1, 20), onDeck('b', 1, 2, 20)]
assertEqual(findCopyRightSlot(deckCtx, pairOnDeck, 'a'), null, '层板商品没有「右边第一个能放的孔位」')
assertEqual((distributeRow(deckCtx, pairOnDeck, 'a') as { reason: string }).reason, 'invalid', '层板上的商品本来就挨着排，不做整行均分')

// ---------- 同一层上的先后 ----------
const rowABC = [onDeck('a', 1, 1, 20), item('h', 1, 3, 2), onDeck('b', 1, 2, 20), onDeck('c', 1, 3, 20), onDeck('z', 2, 1, 0)]
assertEqual(deckRowItems(rowABC, deck20).map((entry) => entry.guid).join(','), 'a,b,c', '某一层上的商品，按左起顺序')
assertEqual(deckRowItems(rowABC, deck20, 'b').map((entry) => entry.guid).join(','), 'a,c', '可以把正在拖的那件排除在外')
assertEqual(deckRowItems(rowABC, { bayIndex: 2, holeRow: 0 }).map((entry) => entry.guid).join(','), 'z', '底板是第 0 行')
assertEqual(renumberDeckItems(rowABC), rowABC, '已经是 1..n：返回原数组，不产生新快照')
const gappy = [onDeck('a', 1, 4, 20), item('h', 1, 3, 2), onDeck('b', 1, 9, 20), onDeck('c', 1, 4, 20)]
const renumbered = renumberDeckItems(gappy)
assertEqual(where(renumbered), 'a@1:20:1 h@1:2:3 b@1:20:3 c@1:20:2', '有空号 / 重号：按（原顺序号, 明细里的先后）重新编成 1..n')
assert(renumbered[1] === gappy[1], '挂钩商品保持引用')

// ---------- 插入 / 换位 / 换层 ----------
const inserted = placeOnDeck(rowABC, onDeck('n', 9, 9, 9), { bayIndex: 1, holeRow: 20, index: 1 })
assertEqual(where(inserted), 'a@1:20:1 h@1:2:3 b@1:20:3 c@1:20:4 z@2:0:1 n@1:20:2', '新商品插到第 2 个：后面的依次后移，新商品追加在明细末尾')
assertEqual(rowABC.length, 5, '不改传入的数组')
assertEqual(where(placeOnDeck(rowABC, rowABC[3], { bayIndex: 1, holeRow: 20, index: 0 })), 'a@1:20:2 h@1:2:3 b@1:20:3 c@1:20:1 z@2:0:1', '已有的商品挪到最前：明细里的位置不变，只改顺序号')
assertEqual(where(placeOnDeck(rowABC, rowABC[0], { bayIndex: 2, holeRow: 0, index: 0 })), 'a@2:0:1 h@1:2:3 b@1:20:1 c@1:20:2 z@2:0:2', '换到另一层：原来那一层收拢，目标层后移')
assertEqual(where(placeOnDeck(rowABC, rowABC[0], { bayIndex: 1, holeRow: 20, index: 99 })), 'a@1:20:3 h@1:2:3 b@1:20:1 c@1:20:2 z@2:0:1', '位置超过件数：放到最后')
const hookToDeck = placeOnDeck(rowABC, rowABC[1], { bayIndex: 1, holeRow: 20, index: 3 })
assertEqual(`${hookToDeck[1].itemType}|${hookToDeck[1].hookModelGuid}|${hookToDeck[1].holeRow}:${hookToDeck[1].holeCol}`, '2||20:4', '放到层板上的条目一律变成层板商品，挂钩清空')

// ---------- 支撑面 ----------
assertEqual(JSON.stringify(deckSurfaceBelow(deckCtx, 1, 100)), JSON.stringify({ holeRow: 20, y: 500 }), '层板上方：落到这块层板上')
assertEqual(deckSurfaceBelow(deckCtx, 1, 500).holeRow, 20, '刚好在上表面：还是这块层板')
assertEqual(JSON.stringify(deckSurfaceBelow(deckCtx, 1, 501)), JSON.stringify({ holeRow: 0, y: 1050 }), '层板下方：落到底板上')
assertEqual(deckSurfaceBelow(deckCtx, 2, 100).holeRow, 0, '这一节没有层板：只有底板')
const twoDecksCtx: LayoutContext = { ...deckCtx, decks: [{ bayIndex: 1, holeRow: 30, thicknessMm: 30 }, { bayIndex: 1, holeRow: 10, thicknessMm: 30 }] }
assertEqual(deckSurfacesOfBay(twoDecksCtx, 1).map((surface) => surface.holeRow).join(','), '10,30,0', '一节里的支撑面自上而下，底板在最后')
assertEqual(deckSurfacesOfBay(twoDecksCtx, 2).map((surface) => surface.holeRow).join(','), '0', '没有层板的节只有底板')

// ---------- 加层板：放在最大空档的正中间 ----------
assertEqual(suggestDeckRow(ctx, [], 1), 21, '空的一节：板面正中间（1050 ÷ 2 = 525 → 第 21 行）')
assertEqual(suggestDeckRow(deckCtx, [], 1), 32, '已有第 20 行层板：下面的空档更大（530～1050），放在它的正中间')
assertEqual(suggestDeckRow(deckCtx, [], 2), 21, '别的节不受影响')
// 第 2 节第 12 行挂着一支圆珠笔（占 314～525）：正中间的第 21 行（525～555）紧贴着它的底边，往两边找最近的不出冲突的行
const hangingPen = [item('p', 2, 5, 12)]
assertEqual(errorCodes({ ...deckCtx, decks: [deck20, { bayIndex: 2, holeRow: 21, thicknessMm: 30 }] }, hangingPen), 'p:DECK_BLOCKED', '层板放在正中间：离挂着的商品不到一个上下间距')
const suggested = suggestDeckRow(deckCtx, hangingPen, 2)
assertEqual(suggested, 22, '按离正中间的远近依次试：第 20 行（500）压着它，第 22 行（550）离它 25 mm，放得下')
assertEqual(errorCodes({ ...deckCtx, decks: [deck20, { bayIndex: 2, holeRow: suggested ?? 0, thicknessMm: 30 }] }, hangingPen), '', '建议的行不会让已有商品多出冲突')
const everyRow = Array.from({ length: shelf.holeRows }, (_, index) => ({ bayIndex: 1, holeRow: index + 1, thicknessMm: 5 }))
assertEqual(suggestDeckRow({ ...deckCtx, decks: everyRow }, [], 1), null, '这一节每一行都有层板了：加不了')

// ---------- 删层板：连同上面的商品 ----------
const mixedOnDecks = [onDeck('a', 1, 1, 20), item('h', 1, 3, 2), onDeck('b', 1, 2, 20), onDeck('base', 1, 1, 0), onDeck('z', 2, 1, 0)]
const removed = removeDeck([deck20], mixedOnDecks, { bayIndex: 1, holeRow: 20 })
assertEqual(`${removed.decks.length}|${removed.removedItems}|${removed.items.map((entry) => entry.guid).join(',')}`, '0|2|h,base,z', '删层板带走上面的 2 件；挂着的、底板上的、别的节的都留着')
const noSuchDeck = removeDeck([deck20], mixedOnDecks, { bayIndex: 2, holeRow: 20 })
assert(noSuchDeck.items === mixedOnDecks && noSuchDeck.removedItems === 0 && noSuchDeck.decks.length === 1, '没有这块层板：什么都不动（返回原数组）')
const emptyDeckRemoved = removeDeck([deck20], [item('h', 1, 3, 2)], deck20)
assert(emptyDeckRemoved.items.length === 1 && emptyDeckRemoved.removedItems === 0 && emptyDeckRemoved.decks.length === 0, '空层板：只删层板')

// ---------- 移层板：上面的商品跟着走 ----------
const onDeck20 = [onDeck('a', 1, 1, 20), onDeck('b', 1, 2, 20)]
assertEqual(planDeckMove(deckCtx, onDeck20, deck20, { bayIndex: 1, holeRow: 20 }).kind, 'noop', '没动')
assertEqual(planDeckMove(deckCtx, onDeck20, { bayIndex: 2, holeRow: 5 }, { bayIndex: 2, holeRow: 6 }).kind, 'noop', '没有要移的那块层板')
assertEqual(planDeckMove(twoDecksCtx, [], { bayIndex: 1, holeRow: 10 }, { bayIndex: 1, holeRow: 30 }).kind, 'occupied', '目标那一行已经有层板')
const movedDown = planDeckMove(deckCtx, onDeck20, deck20, { bayIndex: 1, holeRow: 22 })
assert(movedDown.kind === 'move' && movedDown.ok, '下移两行：可以')
assertEqual(`${movedDown.decks.map((deck) => `${deck.bayIndex}:${deck.holeRow}:${deck.thicknessMm}`).join(',')} | ${where(movedDown.items)}`, '1:22:30 | a@1:22:1 b@1:22:2', '层板和上面的商品一起到第 22 行，厚度不变')
assertEqual(where(onDeck20), 'a@1:20:1 b@1:20:2', '不改传入的数组')
const movedAcross = planDeckMove(deckCtx, onDeck20, deck20, { bayIndex: 2, holeRow: 20 })
assert(movedAcross.kind === 'move' && movedAcross.ok && where(movedAcross.items) === 'a@2:20:1 b@2:20:2', '移到另一节：商品跟着换节')
// 圆珠笔高 185：层板上表面至少要在 195（留一个上下间距）→ 第 8 行（200）可以，第 7 行（175）顶到板顶
assert((planDeckMove(deckCtx, onDeck20, deck20, { bayIndex: 1, holeRow: 8 }) as { ok: boolean }).ok, '上移到第 8 行：上面的商品还放得下')
const movedTooHigh = planDeckMove(deckCtx, onDeck20, deck20, { bayIndex: 1, holeRow: 7 })
assert(movedTooHigh.kind === 'move' && !movedTooHigh.ok && where(movedTooHigh.items) === 'a@1:7:1 b@1:7:2', '上移到第 7 行：商品顶到板顶，结果照给但标记为不可放（由调用方决定）')
// 第 3 行挂着的圆珠笔占 89～300：层板移到第 12 行（300）离它不到一个上下间距
const withHanging = [item('h', 1, 5, 3)]
assert(!(planDeckMove(deckCtx, withHanging, deck20, { bayIndex: 1, holeRow: 12 }) as { ok: boolean }).ok, '移到挂着的商品正下方：压到它')
assert((planDeckMove(deckCtx, withHanging, deck20, { bayIndex: 1, holeRow: 13 }) as { ok: boolean }).ok, '再低一行（325）就放得下')
// 目标行上本来有没层板托着的商品：两拨合在一层，重新编号
const orphanAtTarget = [onDeck('a', 1, 1, 20), onDeck('orphan', 1, 1, 25)]
assertEqual(errorCodes(deckCtx, orphanAtTarget), 'orphan:DECK_MISSING', '第 25 行没有层板')
const merged = planDeckMove(deckCtx, orphanAtTarget, deck20, { bayIndex: 1, holeRow: 25 })
assert(merged.kind === 'move' && merged.ok && where(merged.items) === 'a@1:25:1 orphan@1:25:2', '层板移过去后两拨商品合在一层，顺序号重新编；原来的冲突没了也不算新增')

// ---------- 「＋」添加：接在哪一层的最后 ----------
assertEqual(findDeckAppendTarget(deckCtx, [], 'NOPE'), null, '没有陈列参数：放不了')
assertEqual(JSON.stringify(findDeckAppendTarget(deckCtx, [], 'PEN')), JSON.stringify({ bayIndex: 1, holeRow: 20, index: 0 }), '什么都没选：从第 1 节最上面一层找起')
assertEqual(JSON.stringify(findDeckAppendTarget(deckCtx, [], 'PEN', { bayIndex: 1, holeRow: 0 })), JSON.stringify({ bayIndex: 1, holeRow: 0, index: 0 }), '选了底板：先往底板上放')
// 两个 400 宽的盒子占 10～410、420～820，第三个排到 830～1230 放不下
const twoBoxes = [onDeck('b1', 1, 1, 20, 'BOX'), onDeck('b2', 1, 2, 20, 'BOX')]
assertEqual(JSON.stringify(findDeckAppendTarget(deckCtx, twoBoxes, 'BOX', deck20)), JSON.stringify({ bayIndex: 1, holeRow: 0, index: 0 }), '选中的那一层排满了：接着往下一层（底板）放')
assertEqual(JSON.stringify(findDeckAppendTarget(deckCtx, [twoBoxes[0]], 'BOX', deck20)), JSON.stringify({ bayIndex: 1, holeRow: 20, index: 1 }), '还放得下：接在最后')
// 600 高：层板上顶到板顶（500 − 600 < 0）；第 1 节底板上顶到层板（1050 − 600 = 450 < 530 + 10）；第 2 节底板放得下
assertEqual(JSON.stringify(findDeckAppendTarget(deckCtx, [], 'TALL')), JSON.stringify({ bayIndex: 2, holeRow: 0, index: 0 }), '净高不够的层跳过，找到第一个放得下的')
assertEqual(JSON.stringify(findDeckAppendTarget(deckCtx, [], 'TALL', { bayIndex: 2, holeRow: 0 })), JSON.stringify({ bayIndex: 2, holeRow: 0, index: 0 }), '从选中的那一层开始找')
assertEqual(findDeckAppendTarget(deckCtx, [], 'HUGE', { bayIndex: 2, holeRow: 0 }), null, '哪一层都放不下（找一圈回到开头）')

// ---------- 放下去以后多出了哪些冲突 ----------
const penN = onDeck('n', 1, 1, 20)
assertEqual(deckPlacementConflicts(deckCtx, [twoBoxes[0]], placeOnDeck([twoBoxes[0]], penN, { ...deck20, index: 1 }), 'n').length, 0, '接在一个盒子后面：放得下')
const pushedOut = deckPlacementConflicts(deckCtx, twoBoxes, placeOnDeck(twoBoxes, penN, { ...deck20, index: 0 }), 'n')
assertEqual(pushedOut.map((entry) => `${entry.itemGuid}:${entry.code}:${entry.otherItemGuid}`).join(','), 'n:DECK_OVERFLOW:b2', '插到最前把最后一个盒子挤出板面：冲突记在新商品名下，指向被挤出去的那件')
const tooTall = deckPlacementConflicts(deckCtx, [], placeOnDeck([], onDeck('t', 1, 1, 20, 'TALL'), { ...deck20, index: 0 }), 't')
assertEqual(tooTall.map((entry) => `${entry.code}:${entry.detail?.height}:${entry.detail?.room}`).join(','), 'DECK_HEADROOM:600:490', '它自己放不下：净高不够（商品高 600，这一层只能放 490 以内）')
// 原来就有的冲突不算在这次头上
const alreadyOver = [...twoBoxes, onDeck('b3', 1, 3, 20, 'BOX')]
assertEqual(errorCodes(deckCtx, alreadyOver), 'b3:DECK_OVERFLOW', '本来就排不下')
assertEqual(deckPlacementConflicts(deckCtx, alreadyOver, placeOnDeck(alreadyOver, onDeck('q', 2, 1, 0), { bayIndex: 2, holeRow: 0, index: 0 }), 'q').length, 0, '往别的层放一件：别处原有的冲突不算')

// ---------- 拖到层板上的落点 ----------
// 指针 = 包装底边中点（货架整体坐标，第 1 节板面左缘 15）。盒子 b1 在 10～410，中线 210
const placedBox = buildPlaced(deckCtx, [twoBoxes[0]])
const deckTarget = { productCode: 'PEN', hookModelGuid: '', itemType: 2 as const }
assertEqual(buildDropHint(deckCtx, placedBox, { xMm: 115, yMm: 480 }, { ...deckTarget, productCode: 'NOPE' }), null, '没有陈列参数不出提示')
const dropFirst = buildDropHint(deckCtx, placedBox, { xMm: 15 + 100, yMm: 480 }, deckTarget)
assert(dropFirst !== null && isDeckHint(dropFirst) && dropFirst.ok, '落在层板上：可放')
assertEqual(`${dropFirst.bayIndex}:${dropFirst.holeRow}:${dropFirst.holeCol}|${dropFirst.hookModelGuid}|${dropFirst.geometry?.left}～${dropFirst.geometry?.right}|${dropFirst.geometry?.bottom}`, '1:20:1||10～100|500', '指针在盒子中线左边：插到最前，贴着左边，底边落在层板上')
// 指针挪了一点、落点没变（还是这一层的第 1 个）：直接复用上一次的结果，不重复整体校验
assertEqual(buildDropHint(deckCtx, placedBox, { xMm: 15 + 130, yMm: 470 }, deckTarget), dropFirst, '落点没变时返回同一个对象')
const dropAfter = buildDropHint(deckCtx, placedBox, { xMm: 15 + 300, yMm: 480 }, deckTarget)
assert(dropAfter !== dropFirst, '落点变了就重新算')
assertEqual(`${dropAfter?.holeCol}|${dropAfter?.geometry?.left}`, '2|420', '指针过了盒子中线：排到它后面')
const dropBase = buildDropHint(deckCtx, placedBox, { xMm: 15 + 300, yMm: 700 }, deckTarget)
assertEqual(`${dropBase?.holeRow}:${dropBase?.holeCol}|${dropBase?.geometry?.bottom}|${dropBase?.ok}`, '0:1|1050|true', '包装中心在层板下面：落到底板上')
assertEqual(buildDropHint(deckCtx, placedBox, { xMm: 915 + 300, yMm: 300 }, deckTarget)?.bayIndex, 2, '指针在第 2 节：落到第 2 节（这一节只有底板）')
assert(!isDeckHint(hintOk), '挂钩商品的落点不是层板落点')
// 拖动已经在这一层上的商品：和「去掉它以后」的邻居比
const boxAndPen = [twoBoxes[0], onDeck('p', 1, 2, 20)]
const placedBoxAndPen = buildPlaced(deckCtx, boxAndPen)
const dragToFront = buildDropHint(deckCtx, placedBoxAndPen, { xMm: 15 + 100, yMm: 480 }, deckTarget, 'p')
assertEqual(`${dragToFront?.holeCol}|${dragToFront?.ok}|${dragToFront?.geometry?.left}`, '1|true|10', '把圆珠笔拖到盒子前面')
assertEqual(buildDropHint(deckCtx, placedBoxAndPen, { xMm: 15 + 465, yMm: 480 }, deckTarget, 'p')?.holeCol, 2, '拖回自己原来的位置：还是第 2 个')
// 两个盒子已经排满：再往最前面插一个，最后一个被挤出板面
const dropFull = buildDropHint(deckCtx, buildPlaced(deckCtx, twoBoxes), { xMm: 15 + 50, yMm: 480 }, { ...deckTarget, productCode: 'BOX' })
assert(dropFull !== null && !dropFull.ok, '放不下')
assertEqual(dropFull.conflicts.map((entry) => `${entry.itemGuid === DROP_CANDIDATE_GUID}:${entry.code}:${entry.otherItemGuid}`).join(','), 'true:DECK_OVERFLOW:b2', '原因：把 b2 挤出去了')

// ---------- 多选添加到层板 ----------
const makeGuid = (index: number) => `new-${index}`
const batch = planBatchAdd(deckCtx, [], Array.from({ length: 4 }, () => ({ productCode: 'BOX', hookModelGuid: null, onDeck: true })), { makeGuid, preferredDeck: deck20 })
assertEqual(batch.map((outcome) => (outcome.status === 'ok' ? `${outcome.item.guid}@${outcome.slot.bayIndex}:${outcome.slot.holeRow}:${outcome.slot.holeCol}` : outcome.status)).join(' '), 'new-0@1:20:1 new-1@1:20:2 new-2@1:0:1 new-3@1:0:2', '从选中的层板排起，排满了接着往底板上排')
assert(batch.every((outcome) => outcome.status === 'ok' && outcome.item.itemType === 2 && outcome.item.hookModelGuid === ''), '加进来的都是层板商品')
assertEqual(errorCodes(deckCtx, batch.flatMap((outcome) => (outcome.status === 'ok' ? [outcome.item] : []))), '', '一批加完没有冲突')
assertEqual(planBatchAdd(deckCtx, [], [{ productCode: 'BOX', hookModelGuid: null, onDeck: true }, { productCode: 'BOX', hookModelGuid: null, onDeck: true }], { limit: 1 }).map((outcome) => outcome.status).join(','), 'ok,tooMany', '超过明细上限的不再添加')
assertEqual(planBatchAdd(deckCtx, [], [{ productCode: 'NOPE', hookModelGuid: null, onDeck: true }, { productCode: 'HUGE', hookModelGuid: null, onDeck: true }, { productCode: 'PEN', hookModelGuid: null }]).map((outcome) => outcome.status).join(','), 'noRoom,noRoom,noHook', '没有参数 / 哪一层都放不下：noRoom；挂钩方式没有挂钩：noHook')
const mixedBatch = planBatchAdd(deckCtx, [], [{ productCode: 'PEN', hookModelGuid: 'H' }, { productCode: 'PEN', hookModelGuid: null, onDeck: true }], { makeGuid })
assertEqual(mixedBatch.map((outcome) => (outcome.status === 'ok' ? outcome.item.itemType ?? 1 : outcome.status)).join(','), '1,2', '同一批里挂钩和层板两种方式可以混着来')

// =====================================================================
// 平放：层板商品的另一种摆法（itemType = 3）。占位宽 = 包装宽，高 = max(30, 包装厚 × 叠的件数)
// =====================================================================
const flatOn = (guid: string, bayIndex: number, order: number, row: number, productCode = 'PEN', qty?: number): DesignerItem =>
  createDesignerItem({ guid, productCode, hookModelGuid: 'H', itemType: 3, bayIndex, holeCol: order, holeRow: row, perHookQty: qty })

// ---------- 数据形状 ----------
const flatSample = flatOn('f', 1, 1, 20)
assertEqual(`${flatSample.itemType}|${flatSample.hookModelGuid}|`, '3||', '平放的商品 itemType = 3，同样不带挂钩')
assertEqual(`${deckItemTypeOf(flatSample)},${deckItemTypeOf(deckSample)},${deckItemTypeOf(item('h', 1, 3, 2))}`, '3,2,2', '摆法：平放 3、立放 2；挂着的商品放到层板上默认立着')

// ---------- 打开、保存：平放的还是平放 ----------
const flatDoc = docFromDetail({
  ...deckDetail,
  items: [
    { guid: 'x', bayIndex: 1, face: 0, itemType: 3, productCode: 'PEN', hookModelGuid: '', holeCol: 1, holeRow: 20, perHookQty: 12, sortOrder: 0 },
    { guid: 'y', bayIndex: 1, face: 0, itemType: 2, productCode: 'PEN', hookModelGuid: '', holeCol: 2, holeRow: 20, perHookQty: null, sortOrder: 1 },
  ],
} as unknown as PlanogramDetailDto)
assertEqual(flatDoc.items.map((entry) => entry.itemType).join(','), '3,2', '打开方案：平放和立放各自保留')
assertEqual(buildSaveInput(flatDoc, 'rv-3').items.map((entry) => `${entry.itemType}|${entry.hookModelGuid}|${entry.perHookQty}`).join(' '), '3||12 2||null', '保存：平放的存 3，叠的件数照传')

// ---------- 换位 / 换层：摆法跟着商品走 ----------
const flatRow = [flatOn('fa', 1, 1, 20), onDeck('ub', 1, 2, 20)]
const flatMoved = placeOnDeck(flatRow, flatRow[0], { bayIndex: 2, holeRow: 0, index: 0 })
assertEqual(`${flatMoved[0].itemType}@${flatMoved[0].bayIndex}:${flatMoved[0].holeRow}:${flatMoved[0].holeCol}`, '3@2:0:1', '平放的商品换到别的层仍是平放')
assertEqual(placeOnDeck(flatRow, flatRow[1], { bayIndex: 2, holeRow: 0, index: 0 })[1].itemType, 2, '立放的换层后仍是立放')

// ---------- 「＋」添加：平放的矮，立着放不下的矮层它放得下 ----------
// 第 17 行再加一块层板（425～455）：第 20 行这一层净高 = 500 − 455 − 10 = 35。圆珠笔立着高 185；平放（厚 20）按 30 画
const lowCtx: LayoutContext = { ...deckCtx, decks: [{ bayIndex: 1, holeRow: 17, thicknessMm: 30 }, deck20] }
assertEqual(JSON.stringify(findDeckAppendTarget(lowCtx, [], 'PEN', deck20)), JSON.stringify({ bayIndex: 1, holeRow: 0, index: 0 }), '立放：这一层净高不够，接着往下一层找')
assertEqual(JSON.stringify(findDeckAppendTarget(lowCtx, [], 'PEN', deck20, 3)), JSON.stringify({ bayIndex: 1, holeRow: 20, index: 0 }), '平放：矮层也放得下')

// ---------- 放下去以后多出了哪些冲突：平放说的是「平放后的高」 ----------
const flatTwo = flatOn('t2', 1, 1, 20, 'PEN', 2)
const flatTooHigh = deckPlacementConflicts(lowCtx, [], placeOnDeck([], flatTwo, { ...deck20, index: 0 }), 't2')
assertEqual(flatTooHigh.map((entry) => `${entry.code}:${entry.detail?.height}:${entry.detail?.room}:${entry.detail?.flat}`).join(','), 'DECK_HEADROOM:40:35:1', '平放叠 2 件高 40，这一层只有 35：净高不够，并标明是平放后的高')
assertEqual(deckPlacementConflicts(lowCtx, [], placeOnDeck([], flatOn('t1', 1, 1, 20), { ...deck20, index: 0 }), 't1').length, 0, '平放 1 件放得下')

// ---------- 拖到层板上的落点：占位是叠起来的那一条 ----------
// 盒子 b1 在 10～410（中线 210）。平放的圆珠笔叠 2 件高 40：包装中心 = 指针 y − 20
const flatTarget = { productCode: 'PEN', hookModelGuid: '', itemType: 3 as const, perHookQty: 2 }
const dropFlat = buildDropHint(deckCtx, placedBox, { xMm: 15 + 300, yMm: 480 }, flatTarget)
assert(dropFlat !== null && isDeckHint(dropFlat) && dropFlat.ok, '平放的落点也是层板落点')
assertEqual(
  `${dropFlat.itemType}|${dropFlat.holeRow}:${dropFlat.holeCol}|${dropFlat.geometry?.left}～${dropFlat.geometry?.right}|${dropFlat.geometry?.top}～${dropFlat.geometry?.bottom}`,
  '3|20:2|420～510|460～500',
  '落点带着平放的摆法；占位宽是包装宽 90，高是叠起来的 40',
)
// 同一个位置换成立放：不能复用平放那一次的结果
const dropUpright = buildDropHint(deckCtx, placedBox, { xMm: 15 + 300, yMm: 480 }, deckTarget)
assertEqual(`${dropUpright?.itemType}|${dropUpright?.geometry?.top}`, '2|315', '立放的落点：高 185')
// 包装中心看的是占位的高：指针在层板下面 15 mm（y = 515）时，平放的那一条（高 30）中心在 500，还落在层板上；立放的（高 185）中心在 422.5，也在层板上
assertEqual(buildDropHint(deckCtx, placedBox, { xMm: 15 + 300, yMm: 535 }, { ...flatTarget, perHookQty: null })?.holeRow, 0, '指针再往下（y = 535）：平放的中心 520 已经在层板下面，落到底板')
assertEqual(buildDropHint(deckCtx, placedBox, { xMm: 15 + 300, yMm: 535 }, deckTarget)?.holeRow, 20, '同一个指针位置，立放的中心 442.5 还在层板上方')

// ---------- 多选添加：层板平放 ----------
const flatBatch = planBatchAdd(lowCtx, [], [{ productCode: 'PEN', hookModelGuid: null, onDeck: true, flat: true }, { productCode: 'PEN', hookModelGuid: null, onDeck: true }], { makeGuid, preferredDeck: deck20 })
assertEqual(
  flatBatch.map((outcome) => (outcome.status === 'ok' ? `${outcome.item.itemType}@${outcome.slot.bayIndex}:${outcome.slot.holeRow}:${outcome.slot.holeCol}` : outcome.status)).join(' '),
  '3@1:20:1 2@1:0:1',
  '平放的放进矮层；同一批里立放的这一层放不下，接着往底板上放',
)
assertEqual(errorCodes(lowCtx, flatBatch.flatMap((outcome) => (outcome.status === 'ok' ? [outcome.item] : []))), '', '加完没有冲突')

console.log('designerLogic.test: ok')
