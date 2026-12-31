import type {
  ConflictDto,
  HookModelDto,
  PlanogramDeckDto,
  PlanogramDeckItemType,
  PlanogramDetailDto,
  PlanogramItemInput,
  PlanogramItemType,
  PlanogramSaveInput,
  ProductSpecListItemDto,
  ShelfModelDto,
} from '../../../../types/planogram'
import { PLANOGRAM_DECK_THICKNESS_MM } from '../../../../types/planogram'
import {
  BASE_DECK_ROW,
  buildPlaced,
  checkPlacement,
  compareDeckOrder,
  deckFootprint,
  isDeckItem,
  isFlatItem,
  isHookPlaced,
  lookupRecord,
  pointToBoard,
  resolveDeckSurfaces,
  snapAnchorToPoint,
  validateLayout,
  type HookPlacedItem,
  type LayoutConflict,
  type LayoutContext,
  type LayoutHook,
  type LayoutItem,
  type LayoutSpec,
  type PlacedItem,
  type PlacementGeometry,
} from '../engine/geometry'
import { boardSize } from '../engine/holeGrid'

/**
 * 设计器的纯逻辑（不依赖 React / 请求）：文档模型、撤销栈、条目增删改、向右复制、整行均分、拖拽落点判定、冲突定位等。
 * 画布与 store 只做接线，规则都在这里，便于单测。几何口径一律来自 engine/geometry.ts（与后端校验器同一套）。
 */

// ---------------------------------------------------------------------------
// 常量
// ---------------------------------------------------------------------------

/** 撤销 / 重做快照栈上限（方案第 6 节）。 */
export const HISTORY_LIMIT = 50
/** 单个方案明细上限（附录 B.2：PUT 时超出会被拒）。 */
export const MAX_PLAN_ITEMS = 2000
export const MIN_BAYS = 1
export const MAX_BAYS = 12
/** 商品间距默认值（决策 #9）与输入范围。 */
export const DEFAULT_GAP_MM = 10
export const MAX_GAP_MM = 200
/** 缩放范围（100% 即 1 mm = 1 px）。上限 400%：40 mm 宽的包装放大到 160 px，能看清包装上的字。 */
export const MIN_ZOOM = 25
export const MAX_ZOOM = 400
/** 加减按钮走的固定档位；滚轮和触控板是连续缩放，不受档位限制。 */
export const ZOOM_LEVELS: readonly number[] = [25, 33, 50, 67, 80, 100, 125, 150, 200, 300, 400]
/** 设计器可编辑的最小页面宽度；更窄只读并提示（方案第 6 节 / 任务约定）。 */
export const DESIGNER_MIN_EDIT_WIDTH = 1100

// ---------------------------------------------------------------------------
// 文档模型
// ---------------------------------------------------------------------------

export interface DesignerItem extends LayoutItem {
  perHookQty: number | null
  /** 服务端标记：保存时的商品尺寸快照与当前参数不一致（「参数已变」）。 */
  specChanged: boolean
}

/** 可撤销的整份编辑内容：头字段 + 明细 + 层板。数组都按不可变方式更新，快照只是引用，很便宜。 */
export interface DesignerDoc {
  name: string
  notes: string
  shelfModelGuid: string
  bayCount: number
  gapXMm: number
  gapYMm: number
  items: readonly DesignerItem[]
  /** 方案里的层板（按节、行排序；同一节同一行最多一块）。底板每节都有，不在这里。 */
  decks: readonly PlanogramDeckDto[]
}

export function docFromDetail(detail: PlanogramDetailDto): DesignerDoc {
  const items = [...detail.items]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map<DesignerItem>((item) => ({
      guid: item.guid,
      bayIndex: item.bayIndex,
      productCode: item.productCode,
      hookModelGuid: item.hookModelGuid,
      holeCol: item.holeCol,
      holeRow: item.holeRow,
      perHookQty: item.perHookQty,
      specChanged: item.specChanged === true,
      // 挂钩商品不带这个字段（和一期的数据形状一样），层板商品才标：立放 2、平放 3
      ...(isDeckItem(item) ? { itemType: deckItemTypeOf(item) } : {}),
    }))
  return {
    name: detail.header.name,
    notes: detail.header.notes ?? '',
    shelfModelGuid: detail.header.shelfModelGuid,
    bayCount: detail.header.bayCount,
    gapXMm: detail.header.gapXMm,
    gapYMm: detail.header.gapYMm,
    // 每一层的左起顺序整理成 1..n：之后的插入、换位都按「第几个」算
    items: renumberDeckItems(items),
    decks: normalizeDecks(detail.decks ?? []),
  }
}

/** 保存请求体：明细 sortOrder 按当前顺序重排；specChanged 不提交。层板每次都带（空数组 = 没有层板）。 */
export function buildSaveInput(doc: DesignerDoc, rowVersion: string): PlanogramSaveInput {
  const items = doc.items.map<PlanogramItemInput>((item, index) => ({
    guid: item.guid,
    bayIndex: item.bayIndex,
    face: 0,
    itemType: isDeckItem(item) ? deckItemTypeOf(item) : 1,
    productCode: item.productCode,
    // 层板商品不用挂钩：后端要求这里是空串
    hookModelGuid: isDeckItem(item) ? '' : item.hookModelGuid,
    holeCol: item.holeCol,
    holeRow: item.holeRow,
    perHookQty: item.perHookQty,
    sortOrder: index,
  }))
  return {
    name: doc.name.trim(),
    notes: doc.notes.trim() ? doc.notes.trim() : null,
    shelfModelGuid: doc.shelfModelGuid,
    bayCount: doc.bayCount,
    gapXMm: doc.gapXMm,
    gapYMm: doc.gapYMm,
    items,
    decks: normalizeDecks(doc.decks).map((deck) => ({ ...deck })),
    rowVersion,
  }
}

/** 撤销栈：把当前文档压入 past，超出上限丢最早的一条。 */
export function pushHistory(past: readonly DesignerDoc[], doc: DesignerDoc, limit = HISTORY_LIMIT): DesignerDoc[] {
  const next = [...past, doc]
  return next.length > limit ? next.slice(next.length - limit) : next
}

export function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, Math.round(value)))
}

/** 缩放值保留一位小数：触控板捏合一次只变百分之零点几，取整会把低倍率时的小步长吞掉（怎么捏都不动）。显示时再取整。 */
export function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return MIN_ZOOM
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(value * 10) / 10))
}

/** 加减按钮：跳到相邻档位。按显示出来的整数百分比比较，80.4% 显示成 80% 时按加号要到 100%，不会看起来没反应。 */
export function nextZoomLevel(current: number, direction: 1 | -1): number {
  const shown = Math.round(current)
  if (direction === 1) return ZOOM_LEVELS.find((level) => level > shown) ?? MAX_ZOOM
  return [...ZOOM_LEVELS].reverse().find((level) => level < shown) ?? MIN_ZOOM
}

const WHEEL_LINE_PX = 16
/** 一次滚轮事件最多按这么多像素算：触控板一次几个像素，鼠标滚一格常见 100 以上，不封顶会一格跳好几倍。 */
const WHEEL_MAX_PX = 20

/** Ctrl / ⌘ + 滚轮（含触控板捏合）的连续缩放。系数 0.01 与浏览器把捏合换算成滚轮事件的比例一致，画面跟手。 */
export function zoomByWheel(current: number, deltaY: number, deltaMode = 0): number {
  // deltaMode 1 = 按行、2 = 按页（部分浏览器 / 鼠标）：换算成像素再封顶
  const px = deltaMode === 0 ? deltaY : deltaY * WHEEL_LINE_PX
  const delta = Math.min(WHEEL_MAX_PX, Math.max(-WHEEL_MAX_PX, px))
  return clampZoom(current * Math.exp(-delta * 0.01))
}

/** 拖动时离画布边缘多近开始自动滚动，以及贴到边上时每帧滚多少（px）。 */
const EDGE_SCROLL_ZONE_PX = 48
const EDGE_SCROLL_MAX_PX = 14

/** 拖动时的自动滚动速度（px / 帧）：负数往左 / 上，正数往右 / 下，越靠边越快；不在边缘返回 0。offset 是指针到画布起始边的距离。 */
export function edgeScrollSpeed(offset: number, size: number): number {
  const zone = Math.min(EDGE_SCROLL_ZONE_PX, size / 4)
  if (offset < 0 || offset > size || zone <= 0) return 0
  if (offset < zone) return -Math.ceil(((zone - offset) / zone) * EDGE_SCROLL_MAX_PX)
  if (offset > size - zone) return Math.ceil(((offset - size + zone) / zone) * EDGE_SCROLL_MAX_PX)
  return 0
}

// ---------------------------------------------------------------------------
// 条目增删改（纯函数，返回新数组；未命中时返回原数组引用，调用方据此判断是否真的改了）
// ---------------------------------------------------------------------------

/** 客户端生成条目 guid（后端保留非空 guid，≤ 50 字符）。 */
export function newItemGuid(): string {
  const cryptoApi = typeof globalThis !== 'undefined' ? (globalThis as { crypto?: { randomUUID?: () => string } }).crypto : undefined
  if (cryptoApi?.randomUUID) return cryptoApi.randomUUID()
  // 没有 crypto.randomUUID 的环境（老浏览器 / 测试）：时间戳 + 随机数，足够在一份方案内唯一
  return `i${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
}

export function createDesignerItem(params: {
  productCode: string
  /** 层板商品传空串。 */
  hookModelGuid: string
  bayIndex: number
  holeCol: number
  holeRow: number
  perHookQty?: number | null
  guid?: string
  /** 2 = 摆在层板 / 底板上（立放）；3 = 平放在层板 / 底板上；缺省是挂钩商品。 */
  itemType?: PlanogramItemType
}): DesignerItem {
  const onDeck = isDeckItem(params)
  return {
    guid: params.guid ?? newItemGuid(),
    bayIndex: params.bayIndex,
    productCode: params.productCode,
    hookModelGuid: onDeck ? '' : params.hookModelGuid,
    holeCol: params.holeCol,
    holeRow: params.holeRow,
    perHookQty: params.perHookQty ?? null,
    specChanged: false,
    ...(onDeck ? { itemType: deckItemTypeOf(params) } : {}),
  }
}

/** 层板商品的摆法：平放 (3) 还是立放 (2)。挂钩商品放到层板上时默认立着，所以也返回立放。 */
export function deckItemTypeOf(item: Pick<LayoutItem, 'itemType'>): PlanogramDeckItemType {
  return isFlatItem(item) ? 3 : 2
}

export function patchItem(items: readonly DesignerItem[], guid: string, patch: Partial<Omit<DesignerItem, 'guid'>>): readonly DesignerItem[] {
  const index = items.findIndex((item) => item.guid === guid)
  if (index < 0) return items
  const current = items[index]
  const changed = (Object.keys(patch) as Array<keyof typeof patch>).some((key) => current[key] !== patch[key])
  if (!changed) return items
  const next = items.slice()
  next[index] = { ...current, ...patch }
  return next
}

export function removeItemByGuid(items: readonly DesignerItem[], guid: string): readonly DesignerItem[] {
  const next = items.filter((item) => item.guid !== guid)
  return next.length === items.length ? items : next
}

/** 新增条目的默认挂钩：商品参数的默认挂钩（须是启用中的型号）优先，否则用左栏当前挂钩。 */
export function pickHookForProduct(
  defaultHookGuid: string | null | undefined,
  activeHooks: readonly Pick<HookModelDto, 'guid'>[],
  currentHookGuid: string | null,
): string | null {
  if (defaultHookGuid && activeHooks.some((hook) => hook.guid === defaultHookGuid)) return defaultHookGuid
  if (currentHookGuid && activeHooks.some((hook) => hook.guid === currentHookGuid)) return currentHookGuid
  return activeHooks[0]?.guid ?? null
}

// ---------------------------------------------------------------------------
// 布局上下文（DTO → 引擎输入）
// ---------------------------------------------------------------------------

export function toLayoutHook(hook: HookModelDto): LayoutHook {
  return {
    hasPriceTagArm: hook.hasPriceTagArm,
    armLengthMm: hook.armLengthMm,
    dropMm: hook.dropMm,
    tipReserveMm: hook.tipReserveMm,
    tagWidthMm: hook.tagWidthMm,
    tagHeightMm: hook.tagHeightMm,
    tagBottomAboveArmMm: hook.tagBottomAboveArmMm,
    holeSpanX: hook.holeSpanX,
    holeSpanY: hook.holeSpanY,
    loadKg: hook.loadKg ?? null,
  }
}

export function toLayoutSpec(item: ProductSpecListItemDto): LayoutSpec | null {
  const spec = item.spec
  if (!item.hasSpec || !spec) return null
  return {
    widthMm: spec.widthMm,
    heightMm: spec.heightMm,
    depthMm: spec.depthMm,
    hangHoleOffsetMm: spec.hangHoleOffsetMm,
    unitWeightG: spec.unitWeightG ?? null,
    hookQtyOverrides: spec.hookQtyOverrides,
    retailPrice: item.retailPrice,
  }
}

export function buildLayoutContext(args: {
  shelf: ShelfModelDto | null | undefined
  hooks: readonly HookModelDto[]
  specs: Readonly<Record<string, ProductSpecListItemDto>>
  bayCount: number
  gapXMm: number
  gapYMm: number
  /** 方案里的层板；缺省 = 没有层板。 */
  decks?: readonly PlanogramDeckDto[]
}): LayoutContext | null {
  if (!args.shelf) return null
  const hooks: Record<string, LayoutHook> = {}
  for (const hook of args.hooks) hooks[hook.guid] = toLayoutHook(hook)
  const specs: Record<string, LayoutSpec> = {}
  for (const [code, item] of Object.entries(args.specs)) {
    const layoutSpec = toLayoutSpec(item)
    if (layoutSpec) specs[code] = layoutSpec
  }
  return { shelf: args.shelf, hooks, specs, bayCount: args.bayCount, gaps: { gapXMm: args.gapXMm, gapYMm: args.gapYMm }, decks: args.decks ?? [] }
}

// ---------------------------------------------------------------------------
// 清单顺序（设计器 Tab 选择、PDF 序号气泡 / 执行清单共用同一个排序）
// ---------------------------------------------------------------------------

type ChecklistOrderKey = { bayIndex: number; holeRow: number; holeCol: number; itemType?: PlanogramItemType }

/** 清单里的「行」：摆在底板上的商品（第 0 行）在每一节的最下面，排在这一节所有行之后。 */
function checklistRow(item: { holeRow: number; itemType?: PlanogramItemType }): number {
  return isDeckItem(item) && item.holeRow === BASE_DECK_ROW ? Number.MAX_SAFE_INTEGER : item.holeRow
}

/**
 * 「节 → 行 → 列」的先后。同一节同一行里，摆在这一行层板上的排在挂在这一行孔上的前面：
 * 层板上的商品站在这一行孔位线以上、挂着的垂在以下；而且两种的「列」单位不同（左起第几个 / 孔位列号），不能混着比，
 * 否则两种会交叉排列，清单里同一个分组标题就会出现两次。
 */
function compareChecklistOrder(a: ChecklistOrderKey, b: ChecklistOrderKey): number {
  return a.bayIndex - b.bayIndex
    || checklistRow(a) - checklistRow(b)
    || Number(!isDeckItem(a)) - Number(!isDeckItem(b))
    || a.holeCol - b.holeCol
}

/**
 * 执行清单顺序：按「节 → 行 → 列」排序（自上而下、自左而右上货），完全相同时保持原有先后（稳定）。
 * 层板商品的「行」是所在层板的行、「列」是左起第几个；底板排在这一节最后。
 * PDF 的序号 = 排序后的 1..N；设计器里 Tab 切换选中项的顺序也用它，所以画布上看到的顺序与清单序号一致。
 */
export function sortChecklistItems<T extends ChecklistOrderKey>(items: readonly T[]): T[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => compareChecklistOrder(a.item, b.item) || a.index - b.index)
    .map((entry) => entry.item)
}

// ---------------------------------------------------------------------------
// 冲突：索引、定位顺序、本地 / 服务端差异
// ---------------------------------------------------------------------------

export function conflictsByItem<T extends Pick<ConflictDto, 'itemGuid'>>(conflicts: readonly T[]): Map<string, T[]> {
  const map = new Map<string, T[]>()
  for (const entry of conflicts) {
    const list = map.get(entry.itemGuid)
    if (list) list.push(entry)
    else map.set(entry.itemGuid, [entry])
  }
  return map
}

/** 有 error 级冲突的条目 guid，按「节 → 行 → 列」排序（「冲突 N · 定位」逐个跳转的顺序）。 */
export function conflictLocateList(conflicts: readonly Pick<ConflictDto, 'itemGuid' | 'severity'>[], items: readonly DesignerItem[]): string[] {
  const errorGuids = new Set(conflicts.filter((entry) => entry.severity === 'error').map((entry) => entry.itemGuid))
  return items
    .filter((item) => errorGuids.has(item.guid))
    .sort(compareChecklistOrder)
    .map((item) => item.guid)
}

/** 一件商品的包装在画布上占的范围（px）。 */
export interface ItemBox {
  guid: string
  left: number
  top: number
  right: number
  bottom: number
}

/** 画布可视区域里（四周多算 margin）有哪些商品。 */
export function boxesInView(boxes: readonly ItemBox[], view: Pick<Element, 'scrollLeft' | 'scrollTop' | 'clientWidth' | 'clientHeight'>, margin: number): Set<string> {
  const left = view.scrollLeft - margin
  const top = view.scrollTop - margin
  const right = view.scrollLeft + view.clientWidth + margin
  const bottom = view.scrollTop + view.clientHeight + margin
  return new Set(boxes.filter((box) => box.right >= left && box.left <= right && box.bottom >= top && box.top <= bottom).map((box) => box.guid))
}

/** 下一个要定位的条目：当前选中的不在列表里就取第一个，在列表里就取它后面一个（循环）。 */
export function nextLocateGuid(list: readonly string[], currentGuid: string | null): string | null {
  if (list.length === 0) return null
  const index = currentGuid ? list.indexOf(currentGuid) : -1
  return list[(index + 1) % list.length]
}

function conflictSetKey(conflicts: readonly Pick<ConflictDto, 'code' | 'itemGuid' | 'otherItemGuid' | 'severity'>[]): string {
  return conflicts
    .map((entry) => `${entry.severity}|${entry.code}|${entry.itemGuid}|${entry.otherItemGuid ?? ''}`)
    .sort()
    .join('\n')
}

/** 本地复算与服务端返回的冲突集合是否一致（按 严重度 / code / 条目 / 对方 比，不比 message）。 */
export function sameConflictSet(
  a: readonly Pick<ConflictDto, 'code' | 'itemGuid' | 'otherItemGuid' | 'severity'>[],
  b: readonly Pick<ConflictDto, 'code' | 'itemGuid' | 'otherItemGuid' | 'severity'>[],
): boolean {
  return conflictSetKey(a) === conflictSetKey(b)
}

/** 一个条目的主要冲突（拖拽提示 / 条目角标用）：按严重度与判定顺序取第一条。 */
const CONFLICT_PRIORITY: readonly string[] = [
  'BAY_OUT_OF_RANGE',
  'PRODUCT_SPEC_MISSING',
  'HOOK_MODEL_MISSING',
  'HOLE_OUT_OF_RANGE',
  'DECK_MISSING',
  'HOOK_HOLE_CLASH',
  'OUT_OF_BOARD',
  'EDGE_GAP',
  'DECK_OVERFLOW',
  'DECK_HEADROOM',
  'DECK_BLOCKED',
  'OVERLAP',
  'OVERLOAD',
]

export function primaryConflict<T extends Pick<ConflictDto, 'code' | 'severity'>>(conflicts: readonly T[]): T | null {
  let best: T | null = null
  for (const entry of conflicts) {
    if (!best) {
      best = entry
      continue
    }
    const bestRank = (best.severity === 'error' ? 0 : 100) + CONFLICT_PRIORITY.indexOf(best.code)
    const rank = (entry.severity === 'error' ? 0 : 100) + CONFLICT_PRIORITY.indexOf(entry.code)
    if (rank < bestRank) best = entry
  }
  return best
}

// ---------------------------------------------------------------------------
// 拖拽落点
// ---------------------------------------------------------------------------

export interface DropHint {
  bayIndex: number
  /** 挂钩商品：吸附到的孔位列；层板商品：落在这一层的左起第几个。 */
  holeCol: number
  /** 挂钩商品：吸附到的孔位行；层板商品：落在哪一层（0 = 底板）。 */
  holeRow: number
  ok: boolean
  conflicts: LayoutConflict[]
  geometry: PlacementGeometry | null
  productCode: string
  /** 层板商品是空串。 */
  hookModelGuid: string
  /** 2 / 3 = 落在层板 / 底板上（立放 / 平放）；缺省是挂钩商品。 */
  itemType?: PlanogramItemType
}

/** 落点是不是在层板 / 底板上。 */
export function isDeckHint(hint: Pick<DropHint, 'itemType'>): boolean {
  return isDeckItem(hint)
}

/** 拖拽候选条目的占位 guid（不会真的进 items）。 */
export const DROP_CANDIDATE_GUID = '__drop-candidate__'

/**
 * 货架整体坐标（mm，左端立柱外缘为 0、板顶为 0）的指针位置 → 吸附孔位 + 可放判定（B.1 第 7 条）。
 * placed 是 buildPlaced(ctx, items) 的结果；拖动已有条目时用 ignoreGuid 把它自己排除在外。
 * 没有陈列参数 / 挂钩型号缺失时返回 null（界面提示「没有陈列参数」而不是画一个无效的幽灵）。
 */
export function buildDropHint(
  ctx: LayoutContext,
  placed: readonly PlacedItem[],
  point: { xMm: number; yMm: number },
  target: { productCode: string; hookModelGuid: string; perHookQty?: number | null; itemType?: PlanogramItemType },
  ignoreGuid?: string,
): DropHint | null {
  // 层板商品不吸附孔位：落到指针下面最近的支撑面，按指针的左右位置插进这一层
  if (isDeckItem(target)) return buildDeckDropHint(ctx, placed, point, target, ignoreGuid)
  const hook = ctx.hooks[target.hookModelGuid]
  const spec = ctx.specs[target.productCode]
  if (!hook || !spec) return null
  const board = pointToBoard(ctx.shelf, ctx.bayCount, point.xMm, point.yMm)
  const anchor = snapAnchorToPoint(ctx.shelf, hook, board.x, board.y)
  const candidate: LayoutItem = {
    guid: DROP_CANDIDATE_GUID,
    bayIndex: board.bayIndex,
    productCode: target.productCode,
    hookModelGuid: target.hookModelGuid,
    holeCol: anchor.col,
    holeRow: anchor.row,
    perHookQty: target.perHookQty ?? null,
  }
  const others = ignoreGuid ? placed.filter((entry) => entry.item.guid !== ignoreGuid) : placed
  const check = checkPlacement(ctx, others, candidate)
  return {
    bayIndex: candidate.bayIndex,
    holeCol: candidate.holeCol,
    holeRow: candidate.holeRow,
    ok: check.ok,
    conflicts: check.conflicts,
    geometry: check.geometry,
    productCode: target.productCode,
    hookModelGuid: target.hookModelGuid,
  }
}

// ---------------------------------------------------------------------------
// 找空位：向右复制、键盘 / 按钮「添加到方案」
// ---------------------------------------------------------------------------

export interface Slot {
  bayIndex: number
  holeCol: number
  holeRow: number
}

/**
 * 向右复制（方案第 6 节）：按本商品有效宽度 + 左右间距，从原位置右侧第一个「左缘 ≥ 原右缘 + 间距」的孔列起，
 * 逐列向右找第一个能放（无 error 级冲突）的孔位；同节同行，一直找到孔阵右端，找不到返回 null。
 */
export function findCopyRightSlot(ctx: LayoutContext, items: readonly DesignerItem[], guid: string): Slot | null {
  const placed = buildPlaced(ctx, items)
  const source = placed.find((entry) => entry.item.guid === guid)
  // 只对挂钩商品：层板商品的「向右复制」是在它后面插一个同款（见 placeOnDeck）
  if (!source || !isHookPlaced(source) || !source.geometry) return null
  const { shelf, gaps } = ctx
  const pitch = shelf.holePitchXMm
  const half = ((source.hook.holeSpanX - 1) * pitch) / 2
  const minCenter = source.geometry.right + gaps.gapXMm + source.geometry.effectiveWidth / 2
  // 中心 x = firstLeft + (col − 1) × pitch + half ≥ minCenter；减去极小量避免恰好相等时被向上取整多跳一列
  const firstCol = Math.max(source.item.holeCol + 1, Math.ceil((minCenter - half - shelf.firstHoleLeftMm) / pitch - 1e-9) + 1)
  const maxCol = shelf.holeCols - source.hook.holeSpanX + 1
  for (let col = firstCol; col <= maxCol; col += 1) {
    const candidate: LayoutItem = { ...source.item, guid: DROP_CANDIDATE_GUID, holeCol: col, perHookQty: source.item.perHookQty }
    if (checkPlacement(ctx, placed, candidate).ok) return { bayIndex: source.item.bayIndex, holeCol: col, holeRow: source.item.holeRow }
  }
  return null
}

/** 第一个能放下的空位（按 节 → 行 → 列 扫描）：键盘 / 「＋」按钮添加商品用，不依赖拖拽。 */
export function findFirstFreeSlot(ctx: LayoutContext, items: readonly DesignerItem[], target: { productCode: string; hookModelGuid: string }): Slot | null {
  const hook = ctx.hooks[target.hookModelGuid]
  if (!hook || !ctx.specs[target.productCode]) return null
  const placed = buildPlaced(ctx, items)
  const maxCol = ctx.shelf.holeCols - hook.holeSpanX + 1
  const maxRow = ctx.shelf.holeRows - hook.holeSpanY + 1
  for (let bay = 1; bay <= ctx.bayCount; bay += 1) {
    for (let row = 1; row <= maxRow; row += 1) {
      for (let col = 1; col <= maxCol; col += 1) {
        const candidate: LayoutItem = { guid: DROP_CANDIDATE_GUID, bayIndex: bay, productCode: target.productCode, hookModelGuid: target.hookModelGuid, holeCol: col, holeRow: row, perHookQty: null }
        if (checkPlacement(ctx, placed, candidate).ok) return { bayIndex: bay, holeCol: col, holeRow: row }
      }
    }
  }
  return null
}

export interface BatchAddEntry {
  productCode: string
  /** 没有可用挂钩时为 null（该条记为 noHook）。 */
  hookModelGuid: string | null
  /** 摆到层板 / 底板上（不用挂钩）。 */
  onDeck?: boolean
  /** 平放（只在 onDeck 时有意义）。 */
  flat?: boolean
}

export type BatchAddOutcome =
  | { status: 'ok'; slot: Slot; item: DesignerItem }
  | { status: 'noHook' | 'noRoom' | 'tooMany' }

/**
 * 商品库多选「添加到方案」：按勾选顺序逐个放，每个都和单个「＋」添加一样找第一个能放下的空位（节 → 行 → 列），
 * 前面放好的会占位，所以一批商品不会叠在一起；本节放满会接着放到下一节。超过方案明细上限的不再添加。
 * 返回与 entries 一一对应的结果（成功的带新条目，guid 由 makeGuid 生成，预览时可以传固定前缀）。
 */
export function planBatchAdd(
  ctx: LayoutContext,
  items: readonly DesignerItem[],
  entries: readonly BatchAddEntry[],
  options: { limit?: number; makeGuid?: (index: number) => string; preferredDeck?: DeckRef | null } = {},
): BatchAddOutcome[] {
  const limit = options.limit ?? MAX_PLAN_ITEMS
  const current: DesignerItem[] = [...items]
  // 层板摆放：从指定的那一层开始，放满了接着往下一层、下一节放
  let preferred = options.preferredDeck ?? null
  return entries.map<BatchAddOutcome>((entry, index) => {
    if (entry.onDeck) {
      if (current.length >= limit) return { status: 'tooMany' }
      const itemType: PlanogramDeckItemType = entry.flat ? 3 : 2
      const target = findDeckAppendTarget(ctx, current, entry.productCode, preferred, itemType)
      if (!target) return { status: 'noRoom' }
      const slot: Slot = { bayIndex: target.bayIndex, holeCol: target.index + 1, holeRow: target.holeRow }
      const item = createDesignerItem({ productCode: entry.productCode, hookModelGuid: '', itemType, ...slot, guid: options.makeGuid?.(index) })
      current.push(item)
      preferred = { bayIndex: target.bayIndex, holeRow: target.holeRow }
      return { status: 'ok', slot, item }
    }
    if (!entry.hookModelGuid) return { status: 'noHook' }
    if (current.length >= limit) return { status: 'tooMany' }
    const slot = findFirstFreeSlot(ctx, current, { productCode: entry.productCode, hookModelGuid: entry.hookModelGuid })
    if (!slot) return { status: 'noRoom' }
    const item = createDesignerItem({ productCode: entry.productCode, hookModelGuid: entry.hookModelGuid, ...slot, guid: options.makeGuid?.(index) })
    current.push(item)
    return { status: 'ok', slot, item }
  })
}

// ---------------------------------------------------------------------------
// 整行均分
// ---------------------------------------------------------------------------

export type DistributeResult =
  | { ok: true; items: readonly DesignerItem[]; moved: number }
  | { ok: false; reason: 'invalid' | 'tooFew' | 'noRoom' | 'conflict' }

/**
 * 整行均分：把「同节、同锚点行」的整行商品在板面宽度内从左到右等间距排开
 * （左右板边与相邻商品之间的净间距相等，且不小于方案的左右间距）。孔位是离散的，每件取最近孔位，误差 ≤ 半个孔距。
 * 做法：先从右往左算出每件「最右能放到哪一列」，再从左往右按理想位置取值并夹在 [最小列, 最右列] 内，保证后面的商品一定还放得下。
 * 放不下（总宽 + 最小间距超出板面、或均分后产生了新的冲突）返回失败，不改动任何条目。
 */
export function distributeRow(ctx: LayoutContext, items: readonly DesignerItem[], guid: string): DistributeResult {
  const placed = buildPlaced(ctx, items)
  const anchor = placed.find((entry) => entry.item.guid === guid)
  // 只对挂钩商品：层板上的商品本来就是挨着排的，没有「均分」
  if (!anchor || !isHookPlaced(anchor) || !anchor.geometry) return { ok: false, reason: 'invalid' }
  const row = placed
    .filter(isHookPlaced)
    .filter((entry) => entry.geometry !== null && entry.item.bayIndex === anchor.item.bayIndex && entry.item.holeRow === anchor.item.holeRow)
    .sort((a, b) => a.geometry!.centerX - b.geometry!.centerX || a.index - b.index)
  if (row.length < 2) return { ok: false, reason: 'tooFew' }

  const { shelf, gaps } = ctx
  const pitch = shelf.holePitchXMm
  const boardW = shelf.bayWidthMm - shelf.uprightWidthMm
  const EPS = 1e-9
  const half = (entry: HookPlacedItem) => ((entry.hook.holeSpanX - 1) * pitch) / 2
  const width = (entry: HookPlacedItem) => entry.geometry!.effectiveWidth
  const centerAt = (entry: HookPlacedItem, col: number) => shelf.firstHoleLeftMm + (col - 1) * pitch + half(entry)
  const minColFor = (entry: HookPlacedItem, leftBound: number) => Math.max(1, Math.ceil((leftBound + width(entry) / 2 - half(entry) - shelf.firstHoleLeftMm) / pitch - EPS) + 1)
  const maxColFor = (entry: HookPlacedItem, rightBound: number) =>
    Math.min(shelf.holeCols - entry.hook.holeSpanX + 1, Math.floor((rightBound - width(entry) / 2 - half(entry) - shelf.firstHoleLeftMm) / pitch + EPS) + 1)

  const totalWidth = row.reduce((sum, entry) => sum + width(entry), 0)
  const evenGap = (boardW - totalWidth) / (row.length + 1)
  if (evenGap < gaps.gapXMm - EPS) return { ok: false, reason: 'noRoom' }

  // 从右往左：每件在「后面的都贴右边放」时最右能放到哪一列
  const maxCols: number[] = new Array(row.length)
  let rightBound = boardW - gaps.gapXMm
  for (let i = row.length - 1; i >= 0; i -= 1) {
    const col = maxColFor(row[i], rightBound)
    maxCols[i] = col
    rightBound = centerAt(row[i], col) - width(row[i]) / 2 - gaps.gapXMm
  }

  // 从左往右：理想位置（等间距）夹在 [最小列, 最右列] 内
  const cols: number[] = new Array(row.length)
  let leftBound = gaps.gapXMm
  let idealLeft = evenGap
  for (let i = 0; i < row.length; i += 1) {
    const entry = row[i]
    const minCol = minColFor(entry, leftBound)
    if (minCol > maxCols[i]) return { ok: false, reason: 'noRoom' }
    const idealCenter = idealLeft + width(entry) / 2
    const idealCol = Math.round((idealCenter - half(entry) - shelf.firstHoleLeftMm) / pitch) + 1
    const col = Math.min(maxCols[i], Math.max(minCol, idealCol))
    cols[i] = col
    leftBound = centerAt(entry, col) + width(entry) / 2 + gaps.gapXMm
    idealLeft += width(entry) + evenGap
  }

  const colByGuid = new Map<string, number>(row.map((entry, i) => [entry.item.guid, cols[i]]))
  let moved = 0
  const next = items.map((item) => {
    const col = colByGuid.get(item.guid)
    if (col === undefined || col === item.holeCol) return item
    moved += 1
    return { ...item, holeCol: col }
  })
  if (moved === 0) return { ok: true, items, moved: 0 }

  // 均分后不能比之前多出冲突条目（例如跨行的高商品被挤到别的商品上）
  const before = validateLayout(ctx, items).stats.conflictCount
  const after = validateLayout(ctx, next).stats.conflictCount
  if (after > before) return { ok: false, reason: 'conflict' }
  return { ok: true, items: next, moved }
}

// ---------------------------------------------------------------------------
// 层板（方案头上的清单）：增、删、移
// ---------------------------------------------------------------------------

/** 一块层板的位置：同一节同一行最多一块，所以（节, 行）就是它的身份。 */
export interface DeckRef {
  bayIndex: number
  holeRow: number
}

export function sameDeckRef(a: DeckRef | null | undefined, b: DeckRef | null | undefined): boolean {
  return Boolean(a && b) && a!.bayIndex === b!.bayIndex && a!.holeRow === b!.holeRow
}

/** 层板清单整理：按节、行排序；同一节同一行重复的只留第一块（与引擎「只认第一块」一致）。 */
export function normalizeDecks(decks: readonly PlanogramDeckDto[]): PlanogramDeckDto[] {
  const seen = new Set<string>()
  const result: PlanogramDeckDto[] = []
  for (const deck of decks) {
    const key = `${deck.bayIndex}:${deck.holeRow}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push(deck)
  }
  return result.sort((a, b) => a.bayIndex - b.bayIndex || a.holeRow - b.holeRow)
}

export function findDeck(decks: readonly PlanogramDeckDto[], ref: DeckRef): PlanogramDeckDto | undefined {
  return decks.find((deck) => sameDeckRef(deck, ref))
}

/** 是不是摆在这块层板（或这一节的底板）上的商品。 */
function onDeckRef(item: LayoutItem, ref: DeckRef): boolean {
  return isDeckItem(item) && item.bayIndex === ref.bayIndex && item.holeRow === ref.holeRow
}

/** error 级冲突的「条目 | 代码 | 对方」：用来比较一次改动前后多出了哪些冲突。 */
function errorKey(conflict: Pick<ConflictDto, 'itemGuid' | 'code' | 'otherItemGuid'>): string {
  return `${conflict.itemGuid}|${conflict.code}|${conflict.otherItemGuid ?? ''}`
}

function errorKeySet(conflicts: readonly LayoutConflict[]): Set<string> {
  return new Set(conflicts.filter((entry) => entry.severity === 'error').map(errorKey))
}

/** 改动之后多出来的 error（改动前就有的不算）。 */
function introducedErrors(before: ReadonlySet<string>, after: readonly LayoutConflict[]): LayoutConflict[] {
  return after.filter((entry) => entry.severity === 'error' && !before.has(errorKey(entry)))
}

/**
 * 新加一块层板放在第几行：这一节里最大的空档（板顶 → 各层板 → 底板）的正中间；
 * 那一行会让已有商品多出冲突（压到挂着的商品、顶到下面一层的商品）时，往两边找最近的不出冲突的行。
 * 这一节每一行都有层板了返回 null。
 */
export function suggestDeckRow(ctx: LayoutContext, items: readonly LayoutItem[], bayIndex: number): number | null {
  const { shelf } = ctx
  if (shelf.holeRows < 1) return null
  const surfaces = [...(resolveDeckSurfaces(shelf, ctx.decks).get(bayIndex) ?? [])].sort((a, b) => a.top - b.top)
  const taken = new Set(surfaces.map((surface) => surface.holeRow))
  const boardH = boardSize(shelf).heightMm
  let gap = { from: 0, to: boardH }
  let widest = -1
  let from = 0
  for (const surface of [...surfaces, { top: boardH, bottom: boardH }]) {
    if (surface.top - from > widest) {
      widest = surface.top - from
      gap = { from, to: surface.top }
    }
    from = surface.bottom
  }
  const middle = Math.round(((gap.from + gap.to) / 2 - shelf.firstHoleTopMm) / shelf.holePitchYMm) + 1
  const target = clampInt(middle, 1, shelf.holeRows)
  const rows = Array.from({ length: shelf.holeRows }, (_, index) => index + 1)
    .filter((row) => !taken.has(row))
    .sort((a, b) => Math.abs(a - target) - Math.abs(b - target) || a - b)
  if (rows.length === 0) return null
  const before = errorKeySet(validateLayout(ctx, items).conflicts)
  for (const row of rows) {
    const next: LayoutContext = { ...ctx, decks: [...(ctx.decks ?? []), { bayIndex, holeRow: row, thicknessMm: PLANOGRAM_DECK_THICKNESS_MM }] }
    if (introducedErrors(before, validateLayout(next, items).conflicts).length === 0) return row
  }
  return rows[0]
}

/** 删掉一块层板，连同摆在它上面的商品（一次改动，撤销一步都回来）。没有这块层板时原样返回。 */
export function removeDeck(
  decks: readonly PlanogramDeckDto[],
  items: readonly DesignerItem[],
  ref: DeckRef,
): { decks: readonly PlanogramDeckDto[]; items: readonly DesignerItem[]; removedItems: number } {
  if (!findDeck(decks, ref)) return { decks, items, removedItems: 0 }
  const kept = items.filter((item) => !onDeckRef(item, ref))
  return { decks: decks.filter((deck) => !sameDeckRef(deck, ref)), items: kept.length === items.length ? items : kept, removedItems: items.length - kept.length }
}

export type DeckMovePlan =
  /** 没动，或者找不到要移的那块层板。 */
  | { kind: 'noop' }
  /** 目标位置（同一节同一行）已经有层板。 */
  | { kind: 'occupied' }
  /** ok = 移过去以后没有多出冲突；不 ok 也给出结果，由调用方决定放不放（键盘、右栏照放并标红，拖动时拒绝）。 */
  | { kind: 'move'; decks: PlanogramDeckDto[]; items: readonly DesignerItem[]; ok: boolean }

/** 把一块层板移到另一行 / 另一节：摆在上面的商品跟着走。 */
export function planDeckMove(ctx: LayoutContext, items: readonly DesignerItem[], from: DeckRef, to: DeckRef): DeckMovePlan {
  const decks = ctx.decks ?? []
  const source = findDeck(decks, from)
  if (!source || sameDeckRef(from, to)) return { kind: 'noop' }
  if (findDeck(decks, to)) return { kind: 'occupied' }
  const nextDecks = normalizeDecks(decks.map((deck) => (sameDeckRef(deck, from) ? { ...deck, bayIndex: to.bayIndex, holeRow: to.holeRow } : deck)))
  // 目标行上原来有没层板托着的商品时，两拨商品合在一层：重新编一次左起顺序
  const nextItems = renumberDeckItems(items.map((item) => (onDeckRef(item, from) ? { ...item, bayIndex: to.bayIndex, holeRow: to.holeRow } : item)))
  const before = errorKeySet(validateLayout(ctx, items).conflicts)
  const after = validateLayout({ ...ctx, decks: nextDecks }, nextItems).conflicts
  return { kind: 'move', decks: nextDecks, items: nextItems, ok: introducedErrors(before, after).length === 0 }
}

// ---------------------------------------------------------------------------
// 层板商品：同一层上的先后、插入、追加
// ---------------------------------------------------------------------------

/** 某个支撑面上的层板商品，按左起顺序。 */
export function deckRowItems<T extends LayoutItem>(items: readonly T[], ref: DeckRef, excludeGuid?: string): T[] {
  return items
    .map((item, index) => ({ item, index }))
    .filter((entry) => onDeckRef(entry.item, ref) && entry.item.guid !== excludeGuid)
    .sort(compareDeckOrder)
    .map((entry) => entry.item)
}

/** 把每个支撑面上的层板商品重新编号成 1..n（先后不变）。没有变化时返回原数组引用。 */
export function renumberDeckItems<T extends LayoutItem>(items: readonly T[]): readonly T[] {
  const groups = new Map<string, Array<{ item: T; index: number }>>()
  items.forEach((item, index) => {
    if (!isDeckItem(item)) return
    const key = `${item.bayIndex}:${item.holeRow}`
    const list = groups.get(key)
    if (list) list.push({ item, index })
    else groups.set(key, [{ item, index }])
  })
  const colByIndex = new Map<number, number>()
  for (const group of groups.values()) {
    group.sort(compareDeckOrder).forEach((entry, order) => {
      if (entry.item.holeCol !== order + 1) colByIndex.set(entry.index, order + 1)
    })
  }
  if (colByIndex.size === 0) return items
  return items.map((item, index) => {
    const col = colByIndex.get(index)
    return col === undefined ? item : { ...item, holeCol: col }
  })
}

export interface DeckTarget extends DeckRef {
  /** 放在这一层的第几个位置，0 起（= 它左边有几件）。 */
  index: number
}

/**
 * 把一件商品放到某个支撑面的第 index 个位置：已经在方案里的先从原位置拿掉（原来那一层自动收拢），
 * 目标那一层它后面的商品依次后移；新商品追加到明细末尾。返回新的明细数组。
 * 平放的商品挪过去仍是平放，其余（立放的、原来挂着的）都是立放。
 */
export function placeOnDeck<T extends LayoutItem>(items: readonly T[], item: T, target: DeckTarget): readonly T[] {
  const row = deckRowItems(items, target, item.guid)
  const index = Math.min(row.length, Math.max(0, Math.round(target.index)))
  const order = new Map<string, number>()
  row.forEach((entry, position) => order.set(entry.guid, position < index ? position + 1 : position + 2))
  const placed = { ...item, itemType: deckItemTypeOf(item), hookModelGuid: '', bayIndex: target.bayIndex, holeRow: target.holeRow, holeCol: index + 1 } as T
  let found = false
  const next = items.map((current) => {
    if (current.guid === item.guid) {
      found = true
      return placed
    }
    const col = order.get(current.guid)
    return col !== undefined && col !== current.holeCol ? { ...current, holeCol: col } : current
  })
  return renumberDeckItems(found ? next : [...next, placed])
}

/** 这一节里，某个高度下方最近的支撑面（层板上表面或底板）。y 是板面坐标。 */
export function deckSurfaceBelow(ctx: LayoutContext, bayIndex: number, y: number): { holeRow: number; y: number } {
  let best = { holeRow: BASE_DECK_ROW, y: boardSize(ctx.shelf).heightMm }
  for (const surface of resolveDeckSurfaces(ctx.shelf, ctx.decks).get(bayIndex) ?? []) {
    if (surface.top >= y && surface.top < best.y) best = { holeRow: surface.holeRow, y: surface.top }
  }
  return best
}

/** 一节里的全部支撑面，自上而下；底板（第 0 行）在最后。 */
export function deckSurfacesOfBay(ctx: LayoutContext, bayIndex: number): DeckRef[] {
  const decks = [...(resolveDeckSurfaces(ctx.shelf, ctx.decks).get(bayIndex) ?? [])].sort((a, b) => a.top - b.top)
  return [...decks.map((surface) => ({ bayIndex, holeRow: surface.holeRow })), { bayIndex, holeRow: BASE_DECK_ROW }]
}

/**
 * 「＋」/ 多选添加：给一个商品找能追加到末尾的支撑面。从 preferred（选中的那一层）开始，
 * 放不下就按「节 → 自上而下、底板最后」接着找；都放不下返回 null。
 * itemType：立放 (2) 还是平放 (3) —— 平放的矮，立着放不下的矮层它放得下。
 */
export function findDeckAppendTarget(
  ctx: LayoutContext,
  items: readonly LayoutItem[],
  productCode: string,
  preferred?: DeckRef | null,
  itemType: PlanogramDeckItemType = 2,
): DeckTarget | null {
  if (!lookupRecord(ctx.specs, productCode)) return null
  const all: DeckRef[] = []
  for (let bay = 1; bay <= ctx.bayCount; bay += 1) all.push(...deckSurfacesOfBay(ctx, bay))
  const start = preferred ? all.findIndex((surface) => sameDeckRef(surface, preferred)) : -1
  const order = start > 0 ? [...all.slice(start), ...all.slice(0, start)] : all
  const placed = buildPlaced(ctx, items)
  for (const surface of order) {
    const row = deckRowItems(items, surface)
    const candidate: LayoutItem = {
      guid: DROP_CANDIDATE_GUID,
      bayIndex: surface.bayIndex,
      productCode,
      hookModelGuid: '',
      holeCol: row.length + 1,
      holeRow: surface.holeRow,
      perHookQty: null,
      itemType,
    }
    // 追加到末尾不会挤动别的商品，只看它自己放不放得下
    if (checkPlacement(ctx, placed, candidate).ok) return { ...surface, index: row.length }
  }
  return null
}

/**
 * 一件层板商品放到某个位置以后，方案里多出了哪些 error：它自己的 error 全算（哪怕原位置就有），
 * 别的商品只算新多出来的（同一层后面的被挤出板面、挤到挂着的商品上）。空数组 = 可以放。
 * 别的商品多出来的冲突记在这件商品名下（otherItemGuid 指向那件商品），界面上能直接说明原因。
 */
export function deckPlacementConflicts(ctx: LayoutContext, items: readonly LayoutItem[], next: readonly LayoutItem[], guid: string): LayoutConflict[] {
  const before = errorKeySet(validateLayout(ctx, items).conflicts)
  const after = validateLayout(ctx, next).conflicts.filter((entry) => entry.severity === 'error')
  const own = after.filter((entry) => entry.itemGuid === guid)
  const seen = new Set(own.map((entry) => entry.code))
  const pushed: LayoutConflict[] = []
  for (const entry of introducedErrors(before, after)) {
    // 成对冲突的另一半已经在它自己名下了
    if (entry.itemGuid === guid || entry.otherItemGuid === guid || seen.has(entry.code)) continue
    seen.add(entry.code)
    pushed.push({ ...entry, itemGuid: guid, otherItemGuid: entry.itemGuid })
  }
  return [...own, ...pushed]
}

/** 上一次算出的层板落点：指针在同一个位置上移动时直接复用，不必每次指针事件都整体校验两遍。 */
let lastDeckHint: { key: string; placed: readonly PlacedItem[]; shelf: LayoutContext['shelf']; decks: LayoutContext['decks']; spec: LayoutSpec; hint: DropHint } | null = null

/**
 * 层板商品的落点。point 是包装底边中点（货架整体坐标）：包装中心在哪一层的上方就落到哪一层，
 * 这一层里中线在指针左边的商品有几件就插在第几个。可放 = 放进去以后没有多出 error（见 deckPlacementConflicts）。
 */
function buildDeckDropHint(
  ctx: LayoutContext,
  placed: readonly PlacedItem[],
  point: { xMm: number; yMm: number },
  target: { productCode: string; perHookQty?: number | null; itemType?: PlanogramItemType },
  ignoreGuid?: string,
): DropHint | null {
  const spec = lookupRecord(ctx.specs, target.productCode)
  if (!spec) return null
  const board = pointToBoard(ctx.shelf, ctx.bayCount, point.xMm, point.yMm)
  // 立放还是平放跟着这件商品自己走（拖已有的看它原来的摆法，从商品库拖进来看左栏选的方式）
  const itemType = deckItemTypeOf(target)
  const footprint = deckFootprint(spec, { itemType, perHookQty: target.perHookQty })
  const surface = deckSurfaceBelow(ctx, board.bayIndex, board.y - footprint.heightMm / 2)
  const ref: DeckRef = { bayIndex: board.bayIndex, holeRow: surface.holeRow }
  // 和现在画面上的位置比（被拖的那件不算）：拖过邻居的中线才换位，和列表拖动排序一样
  const index = placed.filter((entry) => entry.geometry !== null && entry.item.guid !== ignoreGuid && onDeckRef(entry.item, ref) && entry.geometry.centerX < board.x).length
  const guid = ignoreGuid ?? DROP_CANDIDATE_GUID
  const key = [guid, target.productCode, itemType, target.perHookQty ?? '', ref.bayIndex, ref.holeRow, index, ctx.bayCount, ctx.gaps.gapXMm, ctx.gaps.gapYMm].join('|')
  if (lastDeckHint && lastDeckHint.key === key && lastDeckHint.placed === placed && lastDeckHint.shelf === ctx.shelf && lastDeckHint.decks === ctx.decks && lastDeckHint.spec === spec) {
    return lastDeckHint.hint
  }

  const items = placed.map((entry) => entry.item)
  const existing = ignoreGuid ? items.find((item) => item.guid === ignoreGuid) : undefined
  const candidate: LayoutItem = {
    ...(existing ?? { guid, productCode: target.productCode, perHookQty: target.perHookQty ?? null }),
    bayIndex: ref.bayIndex,
    holeRow: ref.holeRow,
    holeCol: index + 1,
    hookModelGuid: '',
    itemType,
  }
  const next = placeOnDeck(items, candidate, { ...ref, index })
  const conflicts = deckPlacementConflicts(ctx, items, next, guid)
  const geometry = buildPlaced(ctx, next).find((entry) => entry.item.guid === guid)?.geometry ?? null
  const hint: DropHint = {
    bayIndex: ref.bayIndex,
    holeCol: index + 1,
    holeRow: ref.holeRow,
    ok: conflicts.length === 0,
    conflicts,
    geometry,
    productCode: target.productCode,
    hookModelGuid: '',
    itemType,
  }
  lastDeckHint = { key, placed, shelf: ctx.shelf, decks: ctx.decks, spec, hint }
  return hint
}

// ---------------------------------------------------------------------------
// 画布渲染辅助
// ---------------------------------------------------------------------------

/** 商品包装色板（沿用设计稿 plano.js 的 11 色）：没有实拍图时按货号哈希取色，同一商品在左栏与画布颜色一致。 */
export const PRODUCT_PALETTE = ['#ffd8bf', '#bae0ff', '#d9f7be', '#fff1b8', '#ffccc7', '#d3adf7', '#b5f5ec', '#ffd6e7', '#f4ffb8', '#ffe7ba', '#d6e4ff'] as const

export function productColor(productCode: string): string {
  let hash = 0
  for (let i = 0; i < productCode.length; i += 1) hash = (hash * 31 + productCode.charCodeAt(i)) >>> 0
  return PRODUCT_PALETTE[hash % PRODUCT_PALETTE.length]
}

// 中日韩字符范围：CJK 标点、CJK 统一表意文字（含扩展 A）、全角形式（用转义写，源码里不出现中文字符）
const CJK_PATTERN = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/

/** 估算一个字符的宽度（以字号为单位）：中日韩字符 1 倍字号，其余 0.56 倍。 */
function charWidth(char: string): number {
  return CJK_PATTERN.test(char) ? 1 : 0.56
}

/**
 * 商品名折行（画布里的文字标签）：宽度不够就折行，最多 maxLines 行，超出的末行加省略号。
 * 切分单位：中日韩字符逐字，拉丁字母 / 数字按「单词」整体（优先在空格处断开）；单词比一行还长时按字符截断。
 */
export function wrapLabel(text: string, maxWidthPx: number, fontPx: number, maxLines: number): string[] {
  const clean = text.trim()
  if (!clean || maxLines < 1 || maxWidthPx < fontPx) return []
  const fits = (value: string) => estimateNameWidth(value, fontPx) <= maxWidthPx

  const tokens: Array<{ text: string; spaceBefore: boolean }> = []
  for (const match of clean.matchAll(/[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]|[^\s\u3000-\u303f\u3400-\u9fff\uff00-\uffef]+/gu)) {
    const index = match.index ?? 0
    tokens.push({ text: match[0], spaceBefore: index > 0 && /\s/.test(clean[index - 1]) })
  }

  const lines: string[] = []
  let current = ''
  for (const token of tokens) {
    const piece = (current && token.spaceBefore ? ' ' : '') + token.text
    if (fits(current + piece)) {
      current += piece
      continue
    }
    if (current) lines.push(current)
    current = ''
    if (fits(token.text)) {
      current = token.text
      continue
    }
    // 单个「单词」比一行还长：按字符截成多行（空行首总是至少放一个字符，避免死循环 / 空行）
    for (const char of token.text) {
      if (!current || fits(current + char)) current += char
      else {
        lines.push(current)
        current = char
      }
    }
  }
  if (current) lines.push(current)

  if (lines.length <= maxLines) return lines
  const kept = lines.slice(0, maxLines)
  let last = kept[maxLines - 1]
  while ([...last].length > 1 && !fits(`${last}…`)) last = [...last].slice(0, -1).join('')
  kept[maxLines - 1] = `${last}…`
  return kept
}

/** 文字的估算宽度（px）：画布里的提示气泡 / 标签定宽用。 */
export function estimateTextWidth(text: string, fontPx: number): number {
  return [...text].reduce((sum, char) => sum + charWidth(char) * fontPx, 0)
}

/** 估算商品名的宽度：大写字母比平均宽两成，m、w 不论大小写再宽五成。折行、截短都按它算，写出来才不会伸到框外、被裁掉最后一个字。 */
export function estimateNameWidth(text: string, fontPx: number): number {
  const extra = (char: string) => (/[A-Z]/.test(char) ? 0.2 : 0) + (/[mw]/i.test(char) ? 0.5 : 0)
  return [...text].reduce((sum, char) => sum + charWidth(char) * (1 + extra(char)) * fontPx, 0)
}

/** 货号后四位 + 每钩挂数，画在商品包装底部（设计稿「1211·×15」）。 */
export function itemFootLabel(code: string, qty: number): string {
  // HB205-107 这类货号截出来是「-107」：开头的横杠没有信息，还占窄包装的宽度
  return `${code.slice(-4).replace(/^[^0-9A-Za-z]+/, '')}·×${qty}`
}

/** 打印版（设计稿 print 模式「1211 ×15」）：中间是空格，不带间隔点；件数算不出来（没填厚度）时只写货号。 */
export function itemFootLabelPrint(code: string, qty: number): string {
  return qty > 0 ? `${code.slice(-4)} ×${qty}` : code.slice(-4)
}
