/**
 * 「放大图」的纯逻辑：只画货架上有商品的部分，放到最大；一页放不下就从上往下分几页，每件商品都完整画在其中一页上。
 * 方案 docs/plans/2026-12-25-planogram-display-review-addendum.md 第 4 节。
 *
 * 坐标都是「货架整体坐标」（mm）：x 从最左边立柱外缘起，y 从板顶起，和画布同一套。
 * 商品占多大直接取自画布的条目视图（buildItemViews），画出来是什么范围，这里就按什么范围裁。
 */
import type { ItemView } from '../Designer/BoardCanvas'

export interface MmRect {
  left: number
  top: number
  right: number
  bottom: number
}

/** 一件商品画出来占的范围：包装、价签和挂钩的孔都算在内。 */
export interface ItemExtent extends MmRect {
  guid: string
  bay: number
}

/** 一页放大图：货架上的一个窗口。通常只有一节；节很窄（片材架）时相邻几节并排放在一页。 */
export interface CloseupWindow extends MmRect {
  bayFrom: number
  bayTo: number
  /** 这一页负责画清楚的商品；窗口里露出来的其它商品在别的页上，只画淡的。 */
  guids: ReadonlySet<string>
}

/** 这一页画不画第 bay 节。 */
export const inWindowBays = (window: Pick<CloseupWindow, 'bayFrom' | 'bayTo'>, bay: number) => bay >= window.bayFrom && bay <= window.bayTo

/** 商品范围外面留的空白（mm）：左右放得下序号圆点，上方露出挂钩的孔，下方露出层板前沿。 */
const SIDE_MARGIN_MM = 20
const TOP_MARGIN_MM = 14
const BOTTOM_MARGIN_MM = 12

/** 最多放到 1 : 2：只有一两件商品时，不至于整页只剩一个包装。 */
const MAX_CLOSEUP_RATIO = 2
/** 为了少印几页，最多缩到多小：先按 A3 的 1 : 4 算，纸宽本来就放不下这个比例的，再缩也不超过两成。 */
const MIN_CLOSEUP_RATIO_A3 = 4
const MIN_CLOSEUP_SHRINK = 0.8
/** 一节正好画成一页（窄的几节并排在一页）最好认，为了它可以缩到 A3 的 1 : 6。 */
const MIN_ONE_PAGE_RATIO_A3 = 6
/** 一节不超过这么宽（片材架）才几节并排。900、1200 的货架一节就占满一页的宽，并排只会把图缩小。 */
const MAX_SIDE_BY_SIDE_BAY_MM = 600
/** 逐档试比例，每档差 1%。 */
const SCALE_STEP = 0.01

export function itemExtents(views: readonly ItemView[]): ItemExtent[] {
  return views.map(({ item, geometry, tag, boardOriginMm, specWidthMm, onDeck }) => {
    const centerX = boardOriginMm + geometry.centerX
    const half = Math.max(specWidthMm, tag?.widthMm ?? 0) / 2
    return {
      guid: item.guid,
      bay: item.bayIndex,
      left: centerX - half,
      right: centerX + half,
      // 挂着的商品从孔心算起；摆在层板上的没有孔
      top: onDeck ? geometry.top : Math.min(geometry.top, geometry.holeY),
      // 层板商品的价签贴在板的前沿上，在商品下面
      bottom: Math.max(geometry.bottom, tag ? tag.topMm + tag.heightMm : -Infinity),
    }
  })
}

/** 一节（或并排的几节）里的商品从上往下分段：每段高度不超过 capacityMm，每件商品都完整落在某一段里。 */
export function splitBay(extents: readonly ItemExtent[], capacityMm: number): ItemExtent[][] {
  const segments: ItemExtent[][] = []
  let rest = [...extents].sort((a, b) => a.top - b.top || a.left - b.left)
  while (rest.length > 0) {
    const limit = rest[0].top + capacityMm
    const fits = rest.filter((entry) => entry.bottom <= limit)
    // 一件商品比一页还高：单独成一段（比例已经按最高的一件算过，正常走不到这里）
    const segment = fits.length > 0 ? fits : [rest[0]]
    segments.push(segment)
    const taken = new Set(segment)
    rest = rest.filter((entry) => !taken.has(entry))
  }
  return segments
}

export interface CloseupShelf {
  bayWidthMm: number
  totalHeightMm: number
}

/** 画在一起的一节或相邻几节，和它们的左右范围。 */
interface BayGroup {
  bayFrom: number
  bayTo: number
  items: readonly ItemExtent[]
  left: number
  right: number
}

/** 有商品的各节：同一节的几页左右对齐，都按这一节里商品的左右范围裁。 */
function stockedBays(extents: readonly ItemExtent[], shelf: CloseupShelf): BayGroup[] {
  const byBay = new Map<number, ItemExtent[]>()
  for (const entry of extents) byBay.set(entry.bay, [...(byBay.get(entry.bay) ?? []), entry])
  return [...byBay.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([bay, items]) => {
      const left = Math.min(...items.map((entry) => entry.left))
      const right = Math.max(...items.map((entry) => entry.right))
      const bayLeft = (bay - 1) * shelf.bayWidthMm
      return {
        bayFrom: bay,
        bayTo: bay,
        items,
        left: Math.min(left, Math.max(bayLeft, left - SIDE_MARGIN_MM)),
        right: Math.max(right, Math.min(bayLeft + shelf.bayWidthMm, right + SIDE_MARGIN_MM)),
      }
    })
}

/** 相邻的几节加起来不超过 widthMm 就并成一组：片材架一节只有 450 mm，一页只画一节的话两边全空着。 */
function sideBySide(bays: readonly BayGroup[], widthMm: number): BayGroup[] {
  const groups: BayGroup[] = []
  for (const bay of bays) {
    const last = groups[groups.length - 1]
    if (last && bay.right - last.left <= widthMm) groups[groups.length - 1] = { ...last, bayTo: bay.bayTo, items: [...last.items, ...bay.items], right: bay.right }
    else groups.push(bay)
  }
  return groups
}

/** 一段商品 → 窗口：四周留白，但不越过货架的边（商品自己越界时以商品为准，不能把它裁掉）。 */
function windowOf(shelf: CloseupShelf, { bayFrom, bayTo, left, right }: BayGroup, segment: readonly ItemExtent[]): CloseupWindow {
  const top = Math.min(...segment.map((entry) => entry.top))
  const bottom = Math.max(...segment.map((entry) => entry.bottom))
  return {
    bayFrom,
    bayTo,
    left,
    right,
    top: Math.min(top, Math.max(0, top - TOP_MARGIN_MM)),
    bottom: Math.max(bottom, Math.min(shelf.totalHeightMm, bottom + BOTTOM_MARGIN_MM)),
    guids: new Set(segment.map((entry) => entry.guid)),
  }
}

/** 每一节有商品的部分各一个窗口，不分段：高清成品图用。 */
export function bayWindows(extents: readonly ItemExtent[], shelf: CloseupShelf): CloseupWindow[] {
  return stockedBays(extents, shelf).map((bay) => windowOf(shelf, bay, bay.items))
}

export interface CloseupPlanArgs {
  extents: readonly ItemExtent[]
  shelf: CloseupShelf
  /** 一页里能放图的大小（px，已经扣掉孔位号的边栏）。 */
  area: { width: number; height: number }
  /** 几节并排时，图上面要多留多高写「节 1」「节 2」（px）。 */
  bayTitlePx: number
  /** 纸上 1 mm 是多少像素，以及纸的短边（mm）：A4 比 A3 小，允许缩得更小一点。 */
  pxPerMm: number
  paperShortMm: number
}

export interface CloseupPlan {
  /** 1 mm = 多少 px，所有页用同一个比例。 */
  scale: number
  /** 一页一个窗口；还没有商品时是空的。 */
  windows: CloseupWindow[]
}

export function planCloseups({ extents, shelf, area, bayTitlePx, pxPerMm, paperShortMm }: CloseupPlanArgs): CloseupPlan {
  const bays = stockedBays(extents, shelf)
  if (bays.length === 0) return { scale: pxPerMm / MIN_CLOSEUP_RATIO_A3, windows: [] }
  const tallest = Math.max(...extents.map((entry) => entry.bottom - entry.top)) + TOP_MARGIN_MM + BOTTOM_MARGIN_MM

  /** unsplit：每一节（或并排的几节）都正好画成一页，没有上下拆开。 */
  const planAt = (scale: number): CloseupPlan & { unsplit: boolean } => {
    // 并排要多占一行「节 1」「节 2」：占了以后最高的商品放不下，就不并排
    const mergeable = shelf.bayWidthMm <= MAX_SIDE_BY_SIDE_BAY_MM && (area.height - bayTitlePx) / scale >= tallest
    const groups = mergeable ? sideBySide(bays, area.width / scale) : bays
    const windows = groups.flatMap((group) => {
      const height = area.height - (group.bayTo > group.bayFrom ? bayTitlePx : 0)
      // 高度容差 0.01 mm：比例是按商品高度反推的，浮点误差不能让刚好放得下的一件被挤到下一页
      return splitBay(group.items, height / scale - TOP_MARGIN_MM - BOTTOM_MARGIN_MM + 0.01).map((segment) => windowOf(shelf, group, segment))
    })
    return { scale, windows, unsplit: windows.length === groups.length }
  }
  // 放得越大页数越多：用「页数 ÷ 比例」比较，缩小一点能明显少印几页才缩。超过一页时还要加一张整架图
  const costOf = (plan: CloseupPlan) => (plan.windows.length > 1 ? plan.windows.length + 1 : 1) / plan.scale

  // 最大比例：最宽的一节和最高的一件商品都要放得下
  const widest = Math.max(...bays.map((entry) => entry.right - entry.left))
  const maxScale = Math.min(area.width / widest, area.height / tallest, pxPerMm / MAX_CLOSEUP_RATIO)
  const scaleFor = (ratioOnA3: number) => (pxPerMm / ratioOnA3) * (paperShortMm / 297)
  const minScale = Math.min(scaleFor(MIN_CLOSEUP_RATIO_A3), maxScale * MIN_CLOSEUP_SHRINK)
  const minOnePageScale = Math.min(scaleFor(MIN_ONE_PAGE_RATIO_A3), minScale)
  let best = planAt(maxScale)
  for (let scale = maxScale * (1 - SCALE_STEP); scale >= minOnePageScale; scale -= maxScale * SCALE_STEP) {
    const candidate = planAt(scale)
    if (scale < minScale && !candidate.unsplit) continue
    if (costOf(candidate) < costOf(best) - 1e-9) best = candidate
  }
  return { scale: best.scale, windows: best.windows }
}
