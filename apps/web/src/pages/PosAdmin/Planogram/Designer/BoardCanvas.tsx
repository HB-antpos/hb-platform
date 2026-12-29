import { CopyOutlined, DeleteOutlined, ColumnWidthOutlined } from '@ant-design/icons'
import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import type { ProductSpecListItemDto } from '../../../../types/planogram'
import { toProductThumbnailUrl } from '../../../../utils/productImageThumbnail'
import { cropImageSource, croppedPixelSize, placeInPackage, type ImageCrop, type ItemPicture, type PlacedRect } from '../displayImage/displayImage'
import PackageImage from '../displayImage/PackageImage'
import type { DisplayImages } from '../displayImage/useDisplayImages'
import { boardSize } from '../engine/holeGrid'
import {
  BASE_DECK_ROW,
  bayBoardOriginX,
  buildPlaced,
  compareDeckOrder,
  computeDeckPlacement,
  computePlacement,
  deckFootprint,
  isDeckItem,
  isDeckPlaced,
  isFlatItem,
  lookupRecord,
  resolveDeckFacingQty,
  resolveDeckSurfaces,
  resolvePerHookQty,
  type DeckSurface,
  type LayoutContext,
  type LayoutHook,
  type LayoutSpec,
  type PlacedItem,
  type PlacementGeometry,
} from '../engine/geometry'
import { useBeforePaint, useFrameLoop, useInstantImage, useItemsInView } from './canvasHooks'
import {
  buildDropHint,
  clampInt,
  clampZoom,
  deckRowItems,
  edgeScrollSpeed,
  estimateTextWidth,
  isDeckHint,
  itemFootLabel,
  itemFootLabelPrint,
  MAX_ZOOM,
  planDeckMove,
  primaryConflict,
  productColor,
  sameDeckRef,
  wrapLabel,
  zoomByWheel,
  type DeckMovePlan,
  type DeckRef,
  type DesignerItem,
  type DropHint,
  type ItemBox,
  type Slot,
} from './designerLogic'
import {
  arrangeFadedGuids,
  arrangePreviewBoxes,
  planDragArrange,
  type ArrangeCommitPlan,
  type ArrangeLine,
  type ArrangePlan,
  type ArrangeRejectPlan,
  type CanvasPreviewBox,
  type PreviewTone,
} from './dragArrange'
import { SALES_RANK_COLORS, salesRankLabel, TAG_TONE_COLORS, type SalesRank, type SalesRankTier, type TagDisplay, type TagTone } from './tagDisplay'
import type { DisplayConflict } from './useDesignerLayout'

/**
 * 设计器画布（纯 SVG，按毫米等比绘制）：节 / 立柱 / 底板 / 层板 / 孔阵 / 标尺 / 挂钩两孔点 / 价签 / 商品包装 / 冲突红框与徽标 / 选中手柄与浮动工具条。
 * 几何一律来自 engine/geometry.ts（与后端校验器同一套公式）；渲染方式借鉴设计稿 docs/design/planogram-20261104/plano.js：
 * 1 mm = zoom/100 px，价签顶 = 孔心 + 钩高 − 价签底边高于挂货臂 − 价签高。
 * 画布内拖动已放商品用 pointer capture（同 PricingStrategies/IntervalEditor 的写法）；从左栏拖入由外层 dnd-kit 驱动，经 externalHint 显示幽灵。
 * 层板横着占满一节，只能上下拖（换到另一行孔）；摆在层板 / 底板上的商品不吸附孔位，从左到右挨着排，位置由引擎 buildPlaced 给出。
 * 缩放数值由外层保存（见 canvasHooks 的 useCanvasZoom），「缩放以后看哪里」由画布负责：适应、指针中心缩放、拖动平移都在这里算滚动位置。
 */

// ---------------------------------------------------------------------------
// 尺寸与颜色
// ---------------------------------------------------------------------------

const RULER_LEFT = 34
const RULER_TOP = 40
const PLAIN_LEFT = 10
const PLAIN_TOP = 24
/** 右侧只留一点：适应内容 / 整节宽时货架正好铺满画布，留多了会多出一条横向滚动条。 */
const PAD_RIGHT = 10
const PAD_BOTTOM = 14
/** 指针移动超过这个距离才算拖动（否则只是点选）。 */
const DRAG_THRESHOLD_PX = 4
/** 拖动时指针在边缘停够这么久才开始自动滚动：从商品库拖进来会路过画布左边缘，不能一碰就滚。 */
const EDGE_SCROLL_DELAY_MS = 250
/** 两次滚轮事件相隔不超过这个时间算同一次缩放手势。 */
const WHEEL_GESTURE_MS = 400

const COLOR_STROKE = '#8c8c8c'
/** 打印描边（设计稿 print 模式）：比屏幕稍深，黑白打印也清晰。 */
const COLOR_PRINT_STROKE = '#595959'
/** 打印的照片外面描的浅边。 */
const COLOR_PRINT_PHOTO_STROKE = '#bfbfbf'
const COLOR_SELECTED = '#1677ff'
const COLOR_ERROR = '#ff4d4f'
const COLOR_WARN = '#fa8c16'
const COLOR_OK = '#52c41a'

/** 商品图：屏幕上方块高度不足这个像素数时不加载图片（缩小到看不清时退回色块，也省流量）。 */
export const CANVAS_IMAGE_MIN_PX = 28
/** 没裁剪的商品图的档位（COS 实时缩放的边长）：按方块显示尺寸 × 像素密度取最小够用的一档。裁剪图另按显示宽度取，见 croppedImageUrl。 */
export const CANVAS_IMAGE_TIERS = [72, 160, 320] as const

export function canvasImageTier(displayPx: number, devicePixelRatio = 1): number {
  const need = displayPx * Math.min(2, Math.max(1, devicePixelRatio))
  return CANVAS_IMAGE_TIERS.find((tier) => tier >= need) ?? CANVAS_IMAGE_TIERS[CANVAS_IMAGE_TIERS.length - 1]
}

/** 预览框配色：拖动虚影 / 新位置（后移、对调）/ 换行。 */
const PREVIEW_TONES: Record<PreviewTone, { stroke: string; fill: string }> = {
  ghost: { stroke: COLOR_OK, fill: '#f6ffed' },
  shift: { stroke: COLOR_SELECTED, fill: '#e6f4ff' },
  wrap: { stroke: COLOR_WARN, fill: '#fff7e6' },
}

const NO_PLAN: ArrangePlan = { kind: 'none' }

export interface CanvasMetrics {
  /** 1 mm 对应的像素数（= 缩放 / 100）。 */
  scale: number
  /** 货架整体左上角（左端立柱外缘、板顶）在 SVG 里的位置。 */
  ox: number
  oy: number
  width: number
  height: number
}

export function canvasMetrics(shelf: { bayWidthMm: number; totalHeightMm: number }, bayCount: number, zoom: number, showRulers: boolean): CanvasMetrics {
  const scale = zoom / 100
  const ox = showRulers ? RULER_LEFT : PLAIN_LEFT
  const oy = showRulers ? RULER_TOP : PLAIN_TOP
  return { scale, ox, oy, width: ox + shelf.bayWidthMm * bayCount * scale + PAD_RIGHT, height: oy + shelf.totalHeightMm * scale + PAD_BOTTOM }
}

/**
 * 打印（PDF）模式的画布尺寸：左侧留标尺 / 行号栏、上方留标尺 + 节标题；1 mm = scale px（scale 由导出页按纸张与比例算出）。
 * 数值与设计稿 plano.js 的 print 渲染一致（ox 36、oy 44、右下各留 10）。visibleBays = 本页画几节。
 */
export const PRINT_RULER_LEFT = 36
export const PRINT_RULER_TOP = 44
export const PRINT_PAD = 10

export function printMetrics(shelf: { bayWidthMm: number; totalHeightMm: number }, visibleBays: number, scale: number): CanvasMetrics {
  return {
    scale,
    ox: PRINT_RULER_LEFT,
    oy: PRINT_RULER_TOP,
    width: PRINT_RULER_LEFT + shelf.bayWidthMm * visibleBays * scale + PRINT_PAD,
    height: PRINT_RULER_TOP + shelf.totalHeightMm * scale + PRINT_PAD,
  }
}

// ---------------------------------------------------------------------------
// 适应：内容 / 整节宽 / 整板
// ---------------------------------------------------------------------------

/** content = 已放商品的范围放到最大；bay = 一节货架占满画布宽度，上下滚动；board = 整个货架都看得见。 */
export type FitMode = 'content' | 'bay' | 'board'

/** 适应内容时左右和上方留的空白（mm）：约一个小包装的宽度，看得出旁边还有没有空位，上方的挂钩孔也在画面里。 */
const FIT_CONTENT_MARGIN_MM = 75
/** 下方只留一个孔距：再往下多半是空板面，留多了商品反而变小。 */
const FIT_CONTENT_BOTTOM_MM = 25
/** 适应内容最多放到 200%：只放了一两件商品时，不至于整屏只剩一个包装。 */
const FIT_CONTENT_MAX_ZOOM = 200

interface MmRect {
  left: number
  top: number
  right: number
  bottom: number
}

/** 已放商品的外接范围（mm，货架整体坐标，含价签）；没有能定位的商品时返回 null。传了 bayIndex 就只看那一节。 */
function contentRect(shelf: LayoutContext['shelf'], placed: readonly PlacedItem[], bayIndex?: number): MmRect | null {
  const rect: MmRect = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity }
  for (const { item, geometry: g } of placed) {
    if (!g || (bayIndex !== undefined && item.bayIndex !== bayIndex)) continue
    const origin = bayBoardOriginX(shelf, item.bayIndex)
    rect.left = Math.min(rect.left, origin + g.left)
    rect.top = Math.min(rect.top, g.top)
    rect.right = Math.max(rect.right, origin + g.right)
    rect.bottom = Math.max(rect.bottom, g.bottom)
  }
  return rect.left < rect.right ? rect : null
}

export interface FitViewArgs {
  mode: FitMode
  shelf: LayoutContext['shelf']
  bayCount: number
  placed: readonly PlacedItem[]
  /** 整节宽时对齐哪一节。 */
  bayIndex?: number
  /** 画布可视区域（px，含滚动条）。 */
  viewport: { width: number; height: number }
  /** 滚动条占的宽度（px）；悬浮滚动条是 0。 */
  scrollbar?: number
  showRulers: boolean
}

/** 适应：算出缩放百分比，以及缩放之后画布该滚到哪（px）。 */
export function fitViewFor({ mode, shelf, bayCount, placed, bayIndex = 1, viewport, scrollbar = 0, showRulers }: FitViewArgs): { zoom: number; scrollLeft: number; scrollTop: number } {
  const { ox, oy } = canvasMetrics(shelf, bayCount, 100, showRulers)
  // 要放进画布的范围（mm）：缺省整板；内容 = 商品范围加一圈留白，不超出货架；整节宽 = 这一节，从最上面一件商品的上方看起
  const target: MmRect = { left: 0, top: 0, right: shelf.bayWidthMm * bayCount, bottom: shelf.totalHeightMm }
  const content = mode === 'board' ? null : contentRect(shelf, placed, mode === 'bay' ? bayIndex : undefined)
  if (content) target.top = Math.max(0, content.top - FIT_CONTENT_MARGIN_MM)
  if (mode === 'bay') {
    target.left = (bayIndex - 1) * shelf.bayWidthMm
    target.right = target.left + shelf.bayWidthMm
  } else if (content) {
    target.left = Math.max(0, content.left - FIT_CONTENT_MARGIN_MM)
    target.right = Math.min(target.right, content.right + FIT_CONTENT_MARGIN_MM)
    target.bottom = Math.min(target.bottom, content.bottom + FIT_CONTENT_BOTTOM_MM)
  }
  // 内容 / 整节宽多半要上下滚动：先把滚动条的宽度让出来，免得最右边一列被它盖住
  const bar = mode === 'board' ? 0 : scrollbar
  const free = { width: viewport.width - bar - ox - PAD_RIGHT, height: viewport.height - bar - oy - PAD_BOTTOM }
  const byWidth = free.width / (target.right - target.left)
  const byHeight = free.height / (target.bottom - target.top)
  // 向下取到一位小数：四舍五入可能让画布比视口宽 1 px，多出一条横向滚动条
  const percent = Math.floor((mode === 'bay' ? byWidth : Math.min(byWidth, byHeight)) * 1000) / 10
  const zoom = Math.min(mode === 'content' ? FIT_CONTENT_MAX_ZOOM : MAX_ZOOM, clampZoom(percent))
  const S = zoom / 100
  // 放得下的方向居中，放不下的方向从范围的起点看起
  const scrollTo = (start: number, end: number, size: number) => Math.max(0, start * S - Math.max(0, size - (end - start) * S) / 2)
  return { zoom, scrollLeft: scrollTo(target.left, target.right, free.width), scrollTop: scrollTo(target.top, target.bottom, free.height) }
}

/** 滚动条占的宽度：Windows 约 15–17 px，macOS 悬浮滚动条是 0（接上鼠标后会变，所以每次现量）。 */
function measureScrollbar(): number {
  const probe = document.createElement('div')
  probe.style.cssText = 'position:absolute;top:-100px;width:50px;height:50px;overflow:scroll;visibility:hidden'
  document.body.appendChild(probe)
  const size = probe.offsetWidth - probe.clientWidth
  probe.remove()
  return size
}

// ---------------------------------------------------------------------------
// 对外类型
// ---------------------------------------------------------------------------

export interface CanvasHintText {
  ok: boolean
  line1: string
  line2?: string
}

/** 层板拖到目标行的结果里能提交的那一种（移过去以后没有多出冲突）。 */
export type DeckMoveCommit = Extract<DeckMovePlan, { kind: 'move' }>
/** 层板放不了的原因：那一行已经有层板（occupied）；会压到商品或别的层板（blocked）。 */
export type DeckMoveBlock = 'occupied' | 'blocked'

export interface BoardCanvasLabels {
  group: string
  bayTitle: (bay: number, widthMm: number) => string
  base: string
  specChanged: string
  float: { aria: string; copyRight: string; distribute: string; remove: string }
  /** onDeck = 摆在层板 / 底板上的商品：col 是这一层左起第几个，row 是层板所在的行（0 = 底板）。 */
  itemTitle: (args: { name: string; code: string; qty: number; bay: number; col: number; row: number; conflicts: string[]; specChanged: boolean; onDeck: boolean }) => string
  /** true = 鼠标停在商品上时不弹浏览器自带的文字提示（外层自己画了悬停卡片，同一件商品不弹两份）；读屏名称照旧。 */
  hideItemTip?: boolean
  /** 层板的悬浮提示 / 读屏名称；count = 上面摆了几个商品。 */
  deckTitle: (args: { bay: number; row: number; thicknessMm: number; count: number }) => string
}

export interface BoardCanvasHandle {
  /** 屏幕坐标 → 货架整体坐标（mm，左端立柱外缘 / 板顶为 0）；指针在画布可视区域外时返回 null。 */
  clientToShelfPoint: (clientX: number, clientY: number) => { xMm: number; yMm: number } | null
  /**
   * 适应：返回缩放百分比，由外层写回 zoom 后生效，滚动位置画布自己跟上；画布还没有尺寸时返回 null。
   * keepRow = 画布尺寸变了自动重新适应：左右重新对齐，上下停在原来看的那一行。
   */
  fit: (mode: FitMode, keepRow: boolean) => number | null
  /** 换缩放，视口中间那一点不动（加减按钮用；滚轮以指针为中心，画布自己处理）。 */
  zoomTo: (zoom: number) => void
  /** 拖动时指针停在画布边缘：往那边滚一小步（每帧调一次），返回有没有真的滚动。 */
  edgeScroll: (clientX: number, clientY: number) => boolean
  scrollToItem: (guid: string) => void
  /** 刚加的、刚用键盘或右栏移走的层板不在画面里时滚过去。 */
  scrollToDeck: (deck: DeckRef) => void
}

/** 鼠标停在（触屏是点了）哪件商品上，以及它的包装在屏幕上的位置。 */
export interface CanvasHover {
  guid: string
  rect: DOMRect
}

export type CanvasSnapMode = 'hole' | 'free'

/** 打印语言：中文 / 英文 / 双语（双语时商品名两行：中文一行、英文一行）。 */
export type PrintLang = 'zh' | 'en' | 'bi'

/** 打印模式下一件商品的名称：primary 是主显示名；secondary 仅双语时有（英文名，缺失时回退中文名并带 * 号）。 */
export interface PrintName {
  primary: string
  secondary: string | null
}

/** 打印模式的内容开关（导出弹窗里的勾选项）。 */
export interface BoardPrintOptions {
  /** 序号气泡（与执行清单行号一一对应）。 */
  bubbles: boolean
  /** 价签上印价格。 */
  prices: boolean
  /** 孔位列号（每 5 列）/ 行号（每 5 行）。 */
  coords: boolean
}

export interface BoardPrintLabels {
  bayTitle: (bay: number, widthMm: number) => string
  base: string
}

interface BoardCanvasProps {
  ctx: LayoutContext | null
  items: readonly DesignerItem[]
  placed: readonly PlacedItem[]
  specs: Readonly<Record<string, ProductSpecListItemDto>>
  conflictsByGuid: ReadonlyMap<string, DisplayConflict[]>
  selectedGuid: string | null
  /** 选中的层板（和 selectedGuid 互斥）。 */
  selectedDeck?: DeckRef | null
  zoom: number
  showHoles: boolean
  showRulers: boolean
  showTags: boolean
  snapMode: CanvasSnapMode
  readOnly: boolean
  language: string
  labels: BoardCanvasLabels
  conflictText: (conflict: DisplayConflict) => string
  /** 从左栏拖入时由外层算出的落点提示（画布内拖动用自己的提示）。 */
  externalHint: DropHint | null
  /** 从左栏拖入时外层算出的对调 / 插入预览（与 externalHint 成对）。 */
  externalPlan?: ArrangePlan | null
  /** 外层给的额外虚线预览框（多选「添加到方案」的落点预览）。 */
  previewBoxes?: readonly CanvasPreviewBox[] | null
  /** 商品方块里显示商品图（缺省不显示；设计器和历史版本预览都打开）。 */
  showImages?: boolean
  /** 各商品用哪张图、裁剪框有没有效；不传就都用没裁剪的商品原图。 */
  displayImages?: DisplayImages
  /** 包装底部的「货号·×每钩」小标签（缺省显示）。 */
  showCodes?: boolean
  /** 实景画法（全屏看图）：裁剪图带阴影，货号印在价签上，不压住商品。 */
  realistic?: boolean
  /** 看图模式（全屏看图）：不画冲突 / 参数已变标记和选中手柄，只有一节时不写节标题，尽量接近实际陈列。 */
  plain?: boolean
  /** 各商品的价签要改的地方（销量代替价格、下架 / 断货底色），按商品编码取；不传 = 都照常显示零售价、白底。 */
  tagDisplays?: ReadonlyMap<string, TagDisplay>
  /** 各商品在本方案里的销量排名（销量排在前 30% 的才有），按商品编码取；不传 = 不画排名徽章（历史版本预览、PDF）。 */
  salesRanks?: ReadonlyMap<string, SalesRank>
  describeHint: (hint: DropHint, plan: ArrangePlan) => CanvasHintText
  /** 拖动层板时说明气泡里的字；不传就只画虚影。 */
  describeDeckMove?: (to: DeckRef, state: 'ok' | DeckMoveBlock) => CanvasHintText
  onSelect: (guid: string | null) => void
  /** 点了一块层板；不传 = 层板不能选中、不能拖（历史版本预览、全屏看图）。 */
  onSelectDeck?: (deck: DeckRef) => void
  /** 上下拖动层板，松手在能放的一行（to）：外层一次提交层板清单和跟着走的商品（一个撤销快照），并把选中项换成新位置。 */
  onMoveDeck?: (from: DeckRef, to: DeckRef, plan: DeckMoveCommit) => void
  /** 层板拖到放不了的一行就松手：外层提示原因，什么都不改。 */
  onRejectDeckMove?: (reason: DeckMoveBlock, to: DeckRef) => void
  onMoveItem: (guid: string, slot: Slot) => void
  /** 松手时落点不可放（严格吸附模式）：外层提示原因，条目回到原位。 */
  onRejectMove: (hint: DropHint) => void
  /** 画布内拖动触发对调 / 插入：外层一次提交整份新明细（一个撤销快照）。 */
  onArrange?: (plan: ArrangeCommitPlan, draggedGuid: string) => void
  /** 对调 / 插入放不下或会冲突：外层提示原因，什么都不改。 */
  onRejectArrange?: (plan: ArrangeRejectPlan) => void
  onCopyRight: () => void
  onDistribute: () => void
  onRemove: () => void
  /** 浮动工具条最前面多放的按钮（全屏看图里的「改价 / 打折」）；不传 = 只有复制、均分、删除。 */
  floatExtra?: ReactNode
  onZoomChange: (zoom: number) => void
  /** 首次画出货架、货架尺寸或画布尺寸变了：外层按当前的适应方式重算缩放。 */
  onViewportResize?: () => void
  /** 鼠标移到商品上 / 移开；触屏没有悬停，点一下商品算移上去，点空白算移开。平移、滚动、缩放时按移开算。 */
  onHoverItem?: (hover: CanvasHover | null) => void
  /** Tab / Shift+Tab 在画布里依次选中条目（到头后放行默认的焦点移动）。 */
  onTabSelect: (direction: 1 | -1) => boolean
  emptyText: string
}

// ---------------------------------------------------------------------------
// 条目渲染
// ---------------------------------------------------------------------------

/** 价签、孔点、包装的几何（px 换算前的 mm 值）；缺参数 / 缺挂钩时用占位尺寸，让它在画布上仍然看得见、点得到。 */
const FALLBACK_SPEC: LayoutSpec = { widthMm: 60, heightMm: 100, depthMm: 10, hangHoleOffsetMm: 10, unitWeightG: null, hookQtyOverrides: {}, retailPrice: 0 }
const FALLBACK_HOOK: LayoutHook = {
  hasPriceTagArm: false,
  armLengthMm: 0,
  dropMm: 50,
  tipReserveMm: 0,
  tagWidthMm: 0,
  tagHeightMm: 0,
  tagBottomAboveArmMm: 0,
  holeSpanX: 2,
  holeSpanY: 1,
}
/** 层板商品不用挂钩：不画孔点、吊孔和价签臂。 */
const NO_HOOK: LayoutHook = { ...FALLBACK_HOOK, dropMm: 0, holeSpanX: 0 }
/**
 * 层板商品的价签贴在托着它的那块板的前沿：最大 80 × 26 mm，不比包装宽（相邻的不会叠在一起）、不比板厚。
 * 宽度上限取 80：和挂钩的价签架同宽（门店用的是同一种价签纸）；再窄的话 A3 打印（约 0.31 px/mm）和整板缩放下价签不足 18 px，印不出价格。
 */
const DECK_TAG_MAX_WIDTH_MM = 80
const DECK_TAG_MAX_HEIGHT_MM = 26
/** 价签离板的上沿留一点边（板薄到留不下时上下居中）。 */
const DECK_TAG_INSET_MM = 2
/** 板太薄、价签矮到这个像素数以下就只画底色，不印字。 */
const DECK_TAG_MIN_TEXT_PX = 6
/**
 * 实景画法把货号印在价格下面：层板前沿的价签矮（最高 26 mm），不到这个像素数放不下两行，只印价格（约 70% 缩放以下）。
 * 两行的位置按签高的比例定（价格基线 0.56、货号基线 0.88），货号字号最小 6.5 px：签高 18 px 时两行之间才空得出 1 px，
 * 再矮货号就贴到价格上，15 px 以下是叠在一起的（片材架「适应内容」正好是 53% → 13.8 px）。
 */
const DECK_TAG_MIN_TWO_LINES_PX = 18
/**
 * 销量排名徽章上的字有多宽（按字号的倍数算，粗体）：完整的「TOP 10%」和地方窄时的「10%」。
 * 取的是量到的最宽值：苹果系统字体字号越小字越宽，7 px 时「TOP 30%」是 4.97 个字宽、「30%」是 2.48 个字宽；
 * Segoe UI、微软雅黑、Roboto、Arial 的粗体都比它窄，换一种系统字体也不会冒出色块。
 */
const RANK_LABEL_EM = 5
const RANK_SHORT_LABEL_EM = 2.5

/** 价签在板面坐标里的位置（mm）；横向以包装中线（挂钩商品是挂钩中线）为中心。 */
export interface ItemTag {
  widthMm: number
  heightMm: number
  topMm: number
}

export interface ItemView {
  item: DesignerItem
  geometry: PlacementGeometry
  hook: LayoutHook
  specWidthMm: number
  specHeightMm: number
  /** 第 N 节板面左缘在货架整体坐标里的 x（mm）。 */
  boardOriginMm: number
  holePitchXMm: number
  holeSpanX: number
  name: string
  /** 双语打印的第二行（英文名）；其余情况为 null。 */
  secondaryName: string | null
  code: string
  price: number
  qty: number
  missing: boolean
  conflicts: DisplayConflict[]
  hasError: boolean
  hasWarn: boolean
  /** 红色冲突标签文字（选中时显示在包装上方）。 */
  primaryText: string
  conflictTexts: string[]
  fill: string
  /** 摆在层板 / 底板上的商品：不用挂钩，没有孔点、吊孔和价签臂。 */
  onDeck: boolean
  /** 平放的层板商品：包装框是叠起来的那一条（specHeightMm 不是包装高），商品图压扁铺满这一条。 */
  flat: boolean
  /** 价签：挂钩商品是价签臂上的那张，层板商品贴在托着它的那块板的前沿；没有就是 null。 */
  tag: ItemTag | null
}

function displayName(info: ProductSpecListItemDto | undefined, code: string, language: string): string {
  if (!info) return code
  if (language.toLowerCase().startsWith('en') && info.englishName) return info.englishName
  return info.productName || code
}

export interface BuildItemViewsArgs {
  ctx: LayoutContext | null
  items: readonly DesignerItem[]
  specs: Readonly<Record<string, ProductSpecListItemDto>>
  conflictsByGuid: ReadonlyMap<string, DisplayConflict[]>
  conflictText: (conflict: DisplayConflict) => string
  /** 商品显示名：交互画布按界面语言取一个；打印按导出语言取（双语时带第二行）。 */
  nameOf: (info: ProductSpecListItemDto | undefined, code: string) => PrintName
}

/** 层板商品在画布上的位置，以及托着它的那块板的前沿（上沿 = 支撑面，下沿 = 板的下表面；画价签用）。 */
interface DeckSlot {
  geometry: PlacementGeometry
  edgeTop: number
  edgeBottom: number
}

/**
 * 层板商品画在哪：参数齐全、所在行有层板（或在底板上）的，直接用引擎排好的位置（与校验、落点提示同一份）；
 * 缺参数、或所在行没有层板的，引擎不给位置：接在这一层已排好的商品右边，按占位尺寸依次排开，让它仍然看得见、点得到。
 */
function deckSlotsOf(ctx: LayoutContext, items: readonly DesignerItem[]): Map<string, DeckSlot> {
  const slots = new Map<string, DeckSlot>()
  if (!items.some(isDeckItem)) return slots
  const { shelf } = ctx
  const surfaces = resolveDeckSurfaces(shelf, ctx.decks)
  const boardBottom = boardSize(shelf).heightMm
  const edgeOf = (item: { bayIndex: number; holeRow: number }): { top: number; bottom: number } => {
    if (item.holeRow === BASE_DECK_ROW) return { top: boardBottom, bottom: boardBottom + shelf.baseTopHeightMm }
    const deck = surfaces.get(item.bayIndex)?.find((surface) => surface.holeRow === item.holeRow)
    if (deck) return { top: deck.top, bottom: deck.bottom }
    // 这一行没有层板（DECK_MISSING）：按这一行孔的高度画；行号不在孔阵里的画到底板上
    const top = item.holeRow >= 1 && item.holeRow <= shelf.holeRows ? shelf.firstHoleTopMm + (item.holeRow - 1) * shelf.holePitchYMm : boardBottom
    return { top, bottom: top }
  }
  const rowKey = (item: { bayIndex: number; holeRow: number }) => `${item.bayIndex}:${item.holeRow}`
  // 每一层已经排到哪了（最右一件的右边缘）
  const cursors = new Map<string, number>()
  for (const entry of buildPlaced(ctx, items)) {
    if (!isDeckPlaced(entry) || !entry.geometry) continue
    const edge = edgeOf(entry.item)
    const key = rowKey(entry.item)
    slots.set(entry.item.guid, { geometry: entry.geometry, edgeTop: edge.top, edgeBottom: edge.bottom })
    cursors.set(key, Math.max(cursors.get(key) ?? 0, entry.geometry.right))
  }
  const rest = items
    .map((item, index) => ({ item, index }))
    .filter((entry) => isDeckItem(entry.item) && !slots.has(entry.item.guid))
    .sort((a, b) => a.item.bayIndex - b.item.bayIndex || a.item.holeRow - b.item.holeRow || compareDeckOrder(a, b))
  for (const { item } of rest) {
    const edge = edgeOf(item)
    const key = rowKey(item)
    const geometry = computeDeckPlacement(deckFootprint(lookupRecord(ctx.specs, item.productCode) ?? FALLBACK_SPEC, item), (cursors.get(key) ?? 0) + ctx.gaps.gapXMm, edge.top)
    slots.set(item.guid, { geometry, edgeTop: edge.top, edgeBottom: edge.bottom })
    cursors.set(key, geometry.right)
  }
  return slots
}

/** 层板商品的价签：贴在托着它的那块板的前沿上，离上沿留一点边。没有板托着（DECK_MISSING）时不画。 */
function deckTagOf(spec: Pick<LayoutSpec, 'widthMm'>, slot: DeckSlot): ItemTag | null {
  const edge = slot.edgeBottom - slot.edgeTop
  if (edge <= 0) return null
  const heightMm = Math.min(edge, DECK_TAG_MAX_HEIGHT_MM)
  return { widthMm: Math.min(spec.widthMm, DECK_TAG_MAX_WIDTH_MM), heightMm, topMm: slot.edgeTop + Math.min(DECK_TAG_INSET_MM, (edge - heightMm) / 2) }
}

/**
 * 条目视图模型：几何（computePlacement，与后端校验器同一套公式）+ 显示名 / 冲突 / 填充色。
 * 设计器画布与 PDF 打印共用这一个函数，所以两边的占位几何、冲突标记完全一致，不存在第二份几何。
 */
export function buildItemViews({ ctx, items, specs, conflictsByGuid, conflictText, nameOf }: BuildItemViewsArgs): ItemView[] {
  if (!ctx) return []
  const result: ItemView[] = []
  // 层板商品的位置取决于同一层的其它商品，不能一件一件单独算：整份明细先排一次
  const deckSlots = deckSlotsOf(ctx, items)
  for (const item of items) {
    if (item.bayIndex < 1 || item.bayIndex > ctx.bayCount) continue
    const info = specs[item.productCode]
    const spec = ctx.specs[item.productCode]
    const deckSlot = deckSlots.get(item.guid)
    const onDeck = deckSlot !== undefined
    const hook = onDeck ? undefined : ctx.hooks[item.hookModelGuid]
    const missing = !spec || (!onDeck && !hook)
    const usedSpec = spec ?? FALLBACK_SPEC
    // 包装框的大小：挂钩商品和立放的层板商品是包装宽 × 高；平放的是叠起来的那一条（和引擎排位用的是同一组数）
    const boxSize = onDeck ? deckFootprint(usedSpec, item) : usedSpec
    const usedHook = onDeck ? NO_HOOK : hook ?? FALLBACK_HOOK
    const geometry = deckSlot ? deckSlot.geometry : computePlacement(ctx.shelf, usedHook, usedSpec, item.holeCol, item.holeRow)
    const tag: ItemTag | null = deckSlot
      ? deckTagOf(usedSpec, deckSlot)
      : usedHook.hasPriceTagArm && geometry.tagTop !== null
        ? { widthMm: usedHook.tagWidthMm, heightMm: usedHook.tagHeightMm, topMm: geometry.tagTop }
        : null
    const conflicts = conflictsByGuid.get(item.guid) ?? []
    const errors = conflicts.filter((entry) => entry.severity === 'error')
    const primary = primaryConflict(conflicts)
    const name = nameOf(info, item.productCode)
    result.push({
      item,
      geometry,
      hook: usedHook,
      specWidthMm: boxSize.widthMm,
      specHeightMm: boxSize.heightMm,
      boardOriginMm: bayBoardOriginX(ctx.shelf, item.bayIndex),
      holePitchXMm: ctx.shelf.holePitchXMm,
      holeSpanX: usedHook.holeSpanX,
      name: name.primary,
      secondaryName: name.secondary,
      code: info?.itemNumber || item.productCode,
      price: info?.retailPrice ?? 0,
      // 件数：挂钩商品是每钩挂数，层板商品是每面位件数
      qty: onDeck ? (spec ? resolveDeckFacingQty(item) : 0) : spec && hook ? resolvePerHookQty(item, hook, spec) : 0,
      missing,
      conflicts,
      hasError: errors.length > 0,
      hasWarn: errors.length === 0 && conflicts.length > 0,
      primaryText: primary ? conflictText(primary) : '',
      conflictTexts: conflicts.map((entry) => conflictText(entry)),
      fill: missing ? '#f5f5f5' : productColor(item.productCode),
      onDeck,
      flat: onDeck && isFlatItem(item),
      tag,
    })
  }
  return result
}

/** 一件商品的包装在画布上的位置（px）。 */
export function packageRect(view: ItemView, m: CanvasMetrics): PlacedRect {
  const width = view.specWidthMm * m.scale
  return {
    x: m.ox + (view.boardOriginMm + view.geometry.centerX) * m.scale - width / 2,
    y: m.oy + view.geometry.productTop * m.scale,
    width,
    height: view.specHeightMm * m.scale,
  }
}

/** 打印模式下一件商品的附加信息（序号圆点、价格开关、实拍图）；不传 = 交互模式。 */
export interface ItemPrintOptions {
  /** 清单序号；null = 不画圆点。 */
  number: number | null
  /** 包装左边的空隙（mm，见 leftGaps）：圆点放在左下角外面，空隙小就居中压在空隙上，尽量不挡商品。 */
  leftGapMm: number
  showPrice: boolean
  /** 商品实拍图；null = 白底加名称。 */
  image: ItemPicture | null
  lang: PrintLang
  /** 这件商品画在别的页上，这一页只是露出一部分：画淡一点。 */
  faded?: boolean
}

/** 打印的货号最小用到多大的字（px）；还放不下就不印。 */
const PRINT_MIN_CODE_FONT = 5

/** 打印的货号从全到短的写法：窄了先省「× 件数」。件数算不出来（没填厚度）时不写，免得印成 ×0。 */
function printCodeTexts(code: string, qty: number): string[] {
  return qty > 0 ? [`${code} ×${qty}`, code] : [code]
}

/** 挑第一个放得下的写法（等宽字体一个字约 0.6 倍字号），都放不下返回 null。 */
function fitPrintCode(texts: readonly string[], widthPx: number, maxFont: number): { text: string; font: number } | null {
  for (const text of texts) {
    const font = Math.min(maxFont, widthPx / (text.length * 0.6))
    if (font >= PRINT_MIN_CODE_FONT) return { text, font }
  }
  return null
}

/** 打印：价签上印的货号（价格下面那一行）；没有价签、价签太小时返回 null。 */
function printTagCode({ code, qty, tag }: Pick<ItemView, 'code' | 'qty' | 'tag'>, scale: number): { text: string; font: number } | null {
  return tag ? fitPrintCode(printCodeTexts(code, qty), tag.widthMm * scale - 4, Math.min(9, tag.heightMm * scale * 0.3)) : null
}

/** 价签够不够大写零售价：太窄、太矮字就看不清，只画价签本身。 */
function tagFitsPrice({ onDeck }: Pick<ItemView, 'onDeck'>, widthPx: number, heightPx: number): boolean {
  return widthPx >= 18 && (!onDeck || heightPx >= DECK_TAG_MIN_TEXT_PX)
}

/** 按这个比例打印时，这件商品的价签上印得下什么：图例据此写明去哪里看价格和货号。 */
export function printTagContents(view: ItemView, scale: number): { price: boolean; code: boolean } {
  const { tag } = view
  if (!tag || view.missing) return { price: false, code: false }
  return { price: tagFitsPrice(view, tag.widthMm * scale, tag.heightMm * scale), code: printTagCode(view, scale) !== null }
}

interface Bubble {
  cx: number
  cy: number
  r: number
  font: number
  value: number
}

/**
 * 打印的序号圆点画在哪、多大；不标序号时返回 null。
 * 大小：纸上直径约 4.5 mm，图放大时跟着大一点，三位数再大一点。
 * 位置：有照片时在包装左下角外面，居中压在和左边商品之间的空隙上，尽量不挡照片，最左边的不越出画面；没有照片的方框就压在它自己的角上。
 */
function bubbleOf(view: ItemView, m: CanvasMetrics, { number, leftGapMm, image }: ItemPrintOptions): Bubble | null {
  if (number === null) return null
  const { x, y, height } = packageRect(view, m)
  const grow = Math.min(1.2, Math.max(1, m.scale / 0.6))
  const [r, font] = number >= 100 ? [8 * grow, 6 * grow] : [6.5 * grow, 7 * grow]
  return image
    ? { cx: Math.max(r + 0.5, x - Math.min(r + 1, (leftGapMm * m.scale) / 2)), cy: y + height - r, r, font, value: number }
    : { cx: x + 1, cy: y + height - 1, r, font, value: number }
}

/**
 * 每件商品的包装，到同一节里左边最近一件（包装或价签）还有多少空隙（mm），序号圆点按它放。
 * 只看包装底边往上 bandMm 这一段，那是圆点会占到的高度；左边没有东西就是 Infinity。
 */
export function leftGaps(views: readonly ItemView[], bandMm: number): Map<string, number> {
  const boxes = views.flatMap((view) => {
    const { item, geometry: g, tag } = view
    const box = (width: number, top: number, bottom: number) => ({ guid: item.guid, bay: item.bayIndex, left: g.centerX - width / 2, right: g.centerX + width / 2, top, bottom })
    return [box(view.specWidthMm, g.productTop, g.productBottom), ...(tag ? [box(tag.widthMm, tag.topMm, tag.topMm + tag.heightMm)] : [])]
  })
  return new Map(
    views.map(({ item, geometry: g, specWidthMm }) => {
      const left = g.centerX - specWidthMm / 2
      const rights = boxes
        .filter((box) => box.guid !== item.guid && box.bay === item.bayIndex && box.left < left && box.bottom > g.productBottom - bandMm && box.top < g.productBottom)
        .map((box) => box.right)
      return [item.guid, Math.max(0, left - Math.max(-Infinity, ...rights))]
    }),
  )
}

interface ItemShapeProps {
  view: ItemView
  selected: boolean
  dragging: boolean
  m: CanvasMetrics
  showTags: boolean
  labels: Pick<BoardCanvasLabels, 'itemTitle' | 'specChanged' | 'hideItemTip'>
  onPointerDown: (guid: string, event: ReactPointerEvent<SVGGElement>) => void
  /** 打印（PDF）模式：白底、描边略深、无选中手柄 / 交互 / 悬浮提示，价格与序号气泡按开关，冲突仍标红。 */
  print?: ItemPrintOptions
  /** 交互画布的商品图地址；null = 画色块 + 名称。与 ItemPicture 同义，拆开传是为了让 memo 能逐项比较。 */
  image?: string | null
  imageWhole?: boolean
  imageCrop?: ImageCrop | null
  /** 商品图加载失败：外层记下这个地址，之后换没裁剪的图，再不行退回色块。 */
  onImageError?: (href: string) => void
  /** 显示货号（缺省显示）：平时在包装底部，实景画法印在价签上。 */
  showCode?: boolean
  /** 实景画法：裁剪图用的阴影滤镜；不传就是平时的画法。 */
  shadow?: string
  /** 看图模式：不画冲突 / 参数已变标记，也不弹浏览器自带的文字提示。 */
  plain?: boolean
  /** 价签上的字；不传 = 零售价。价签的三项都拆成字符串传，是为了让 memo 能逐项比较。 */
  tagText?: string | null
  /** 价签底色（下架红、断货黄）；不传 = 白底。 */
  tagTone?: TagTone | null
  /** 补进悬浮提示 / 读屏名称的话（状态、销量、销量排名）：底色和徽章颜色不是唯一的表达方式。 */
  tagNote?: string
  /** 销量排名在哪一档（销量排在前 10% / 20% / 30%）；不传 = 不画徽章。只传档位这一个数，memo 才能逐项比较。 */
  rankTier?: SalesRankTier | null
}

const ItemShape = memo(function ItemShape({ view, selected, dragging, m, showTags, labels, onPointerDown, print, image, imageWhole = false, imageCrop = null, onImageError, showCode = true, shadow, plain = false, tagText = null, tagTone = null, tagNote = '', rankTier = null }: ItemShapeProps) {
  const S = m.scale
  // 超过 100% 时字号和孔点的上限跟着放大，否则放得越大字显得越小；100% 以内和打印保持原来的画法
  const grow = print ? 1 : Math.max(1, S)
  const { geometry: g, tag } = view
  const boardLeftPx = m.ox + view.boardOriginMm * S
  const cx = boardLeftPx + g.centerX * S
  const w = view.specWidthMm * S
  const h = view.specHeightMm * S
  const x = cx - w / 2
  const y = m.oy + g.productTop * S
  // 打印字号取设计稿 plano.js 的值（中文 8.5 / 英文 7.5，纸上 1 px ≈ 0.34 mm），放大图里最多再大四成；交互画布随缩放变化
  const fs = print ? (print.lang === 'zh' ? 8.5 : 7.5) * Math.min(1.4, Math.max(1, S / 0.6)) : Math.min(13 * grow, Math.max(6.5, 18.75 * S))

  const showError = view.hasError && !plain
  const showWarn = view.hasWarn && !plain
  const baseStroke = print ? (print.image ? COLOR_PRINT_PHOTO_STROKE : COLOR_PRINT_STROKE) : COLOR_STROKE
  const stroke = selected ? COLOR_SELECTED : showError ? COLOR_ERROR : showWarn ? COLOR_WARN : baseStroke
  const strokeWidth = selected || showError ? 2 : showWarn ? 1.5 : print ? (print.image ? 0.6 : 0.9) : 1

  // 交互画布显示商品图时名称收起（悬浮提示 / 右栏里有名称），只留底部「货号·×每钩」；图片加载失败由外层退回色块 + 名称
  const interactiveImage = !print && Boolean(image) && !view.missing
  // React 18 会给 SVG <image> 监听 load / error（react-dom 对 img / image / link 都挂了非冒泡监听）
  const { href: shownImage, ...imageEvents } = useInstantImage(interactiveImage && image ? image : null, onImageError)
  const picture: ItemPicture | null = print ? print.image : shownImage ? { href: shownImage, whole: imageWhole, crop: imageCrop } : null
  const crop = picture?.crop ?? null
  // 裁剪图就是商品本身，直接铺满包装框：不衬白底，不描灰边（选中、冲突的边框画在图上面）
  const bare = crop !== null
  // 打印版在照片外面描一圈很浅的边：白包装印在白纸上才看得出有多大
  const printedPhoto = Boolean(print && picture)
  const outlined = selected || showError || showWarn || printedPhoto
  // 名称：按宽度折行，最多 3 行（高度不够就少画）；双语打印时先中文（最多 2 行）再英文（最多 2 行，小一号）
  const lineHeight = fs + 2
  const maxLines = Math.max(1, Math.min(3, Math.floor((h - fs * 2.6) / (fs + 2))))
  // 平放的商品只有一条那么高：放不下「名称 + 货号」时不印名称（名称在悬浮提示、右栏和清单里都有），免得字压出框外
  const nameFits = !view.flat || Math.floor((h - fs * 2.6) / (fs + 2)) >= 1
  let lines: string[] = []
  let secondaryLines: string[] = []
  // 有实拍图就不写名称：照片已经说明是什么商品，名称压在上面反而挡住（清单里有名称）
  if (!view.missing && !interactiveImage && !printedPhoto && nameFits) {
    if (print && view.secondaryName) {
      // 双语：先中文（最多一半行数）再英文（小一号）；框太矮放不下两行时只印主名称，不硬挤（挤了会压住货号标签）
      const budget = Math.min(4, Math.floor((h - fs * 2.6) / (fs + 2)))
      if (budget >= 2) {
        const primaryBudget = Math.max(1, Math.ceil(budget / 2))
        lines = wrapLabel(view.name, w - 4, fs, primaryBudget)
        secondaryLines = wrapLabel(view.secondaryName, w - 4, fs * 0.85, Math.max(1, budget - lines.length))
      } else {
        lines = wrapLabel(view.name, w - 4, fs, Math.max(1, budget))
      }
    } else {
      lines = wrapLabel(view.name, w - 4, fs, maxLines)
    }
  }
  const allLineCount = lines.length + secondaryLines.length
  const firstLineY = y + h / 2 + fs * 0.15 - ((allLineCount - 1) * lineHeight) / 2

  const holeRadius = Math.min(3.2 * grow, Math.max(1.6, 2.2 * (S / 0.4)))
  const hangW = Math.max(4, 15 * S)
  const hangH = Math.max(1.8, 5.5 * S)

  // 价签在哪由条目视图算好：挂钩商品在价签臂上，层板商品贴在托着它的那块板的前沿
  const tagVisible = (print ? true : showTags) && tag !== null && !view.missing
  const tagW = (tag?.widthMm ?? 0) * S
  const tagH = (tag?.heightMm ?? 0) * S
  const tagY = m.oy + (tag?.topMm ?? 0) * S
  const tagFont = print ? Math.min(16, Math.max(6.5, tagH * 0.62)) : Math.min(12 * grow, Math.max(5.5, tagH * 0.62))

  const badgeX = x + w
  const badgeY = y

  // 悬浮 / 读屏标题只有交互画布用（打印是静态图形）；下架、断货和销量也写进去，不只靠价签颜色表达
  const baseTitle = print
    ? ''
    : labels.itemTitle({
        name: view.name,
        code: view.code,
        qty: view.qty,
        bay: view.item.bayIndex,
        col: view.item.holeCol,
        row: view.item.holeRow,
        conflicts: view.conflictTexts,
        specChanged: view.item.specChanged,
        onDeck: view.onDeck,
      })
  const title = baseTitle && tagNote ? `${baseTitle} | ${tagNote}` : baseTitle
  const tagColor = tagTone ? TAG_TONE_COLORS[tagTone] : null
  // 打印的序号圆点由 PrintItems 统一画，这里只给它让位置：货号写在圆点右边，右边再让出一点给下一件商品的圆点
  const bubble = print ? bubbleOf(view, m, print) : null
  const [footLeft, footRight] = bubble ? [bubble.r + 1.5, 4] : [1.5, 1.5]
  const footRoom = w - footLeft - footRight
  const footX = x + footLeft + footRoom / 2
  // 打印尽量印完整货号；没有照片的方框太窄时才改印末四位（图例里有说明），照片上不印截短的货号，免得认错商品
  const shortCodes = printedPhoto ? [] : [itemFootLabelPrint(view.code, view.qty), view.code.slice(-4)]
  const footText = print
    ? fitPrintCode([...printCodeTexts(view.code, view.qty), ...shortCodes], footRoom, 7)?.text ?? ''
    : itemFootLabel(view.code, view.qty)
  // 窄包装放不下就缩小字号（等宽字体一个字约 0.6 倍字号），不能冒出包装框压到旁边的商品；小于 6 px 看不清，干脆不画
  const footFont = Math.min(print ? 7 : fs * 0.85, footRoom / (footText.length * 0.6))
  // 实景画法把货号印在价签上，不压住商品；没有价签的挂钩才贴回包装底部
  const realisticTag = Boolean(shadow) && tagVisible
  const printedCode = print && tagVisible ? printTagCode(view, S) : null
  const tagCodeFont = printedCode ? printedCode.font : Math.min(Math.max(6.5, tagH * 0.235), (tagW - 4) / (view.code.length * 0.6))
  const codeOnTag = print ? printedCode !== null : realisticTag && showCode && tagCodeFont >= 6 && (!view.onDeck || tagH >= DECK_TAG_MIN_TWO_LINES_PX)
  // 价签上的字和它的字号（下面画的时候用同一组值）
  const tagLabel = tagText ?? `$${view.price.toFixed(2)}`
  const tagLabelRoom = codeOnTag ? Math.min(tagFont, tagH * 0.5) : tagFont
  // 打印的窄价签：价格太长就缩小，不冒出价签
  const tagLabelFont = print ? Math.min(tagLabelRoom, (tagW - 2) / (tagLabel.length * 0.6)) : tagLabelRoom
  // 层板商品的价签不比包装宽，窄包装的价签可能比价格文字还窄（粗体数字一个约 0.6 倍字号）：放不下就只画底色，不让字冒出去压到旁边的价签。
  // 挂钩的价签架是固定宽度，沿用原来的 18 px 下限。
  const tagLabelFits = tagFitsPrice(view, tagW, tagH) && (!view.onDeck || tagW >= tagLabel.length * tagLabelFont * 0.6)
  // 打印时价签印不下货号的，才贴在包装底部；照片上已经标了序号的也不贴（按序号去清单里查），少挡商品
  const numberedPhoto = bubble !== null && printedPhoto
  // 平放的那一条比一行字还矮时，货号也不印（实景画法下货号在价签上）。
  // 压在商品图上时货号外面还垫着一圈小标签（比字高 5 px），要多留 3 px，不然标签会冒出条带
  const footFits = !view.flat || h >= footFont + (interactiveImage || printedPhoto ? 6 : 3)
  const footVisible = showCode && footText !== '' && !realisticTag && !codeOnTag && !numberedPhoto && (Boolean(print) || footFont >= 6) && footFits
  // 裁剪图上的货号只垫一个刚好包住文字的小标签，尽量少挡商品
  const footPillW = Math.min(w, footText.length * footFont * 0.6 + 8)
  const footPill = (interactiveImage || printedPhoto) && footVisible

  // 销量排名徽章贴在包装左上角：价签在顶边正中、货号在底边正中，左上角平时空着。打印不画。
  const rankColor = rankTier !== null && !print ? SALES_RANK_COLORS[rankTier] : null
  const rankFont = Math.min(10 * grow, Math.max(7, 16 * S))
  // 徽章离包装左右两边各留 2 px；左上角有「参数已变」徽标（半径 7）时再往右让开
  const rankInset = 2 + (!plain && view.item.specChanged ? 7 : 0)
  const rankRoom = w - rankInset - 2
  const rankX = x + rankInset
  // 一种画法（text 为空是色点）的大小和位置。带字的徽章按字宽算，字两头各留 3 px。
  // 价签压在包装顶边上、正好挡在徽章的位置时，徽章挪到价签下面；包装太矮挪不下去就留在原处（徽章画在价签之后，不会被盖住）
  const placeRank = (text: string) => {
    // 色点最大 8 px。包装比它还矮时跟着缩小、上下各留 1 px（最小 5 px，再小看不清是哪一档）：
    // 平放的片材缩到 33% 以下只有七八个像素高，照 8 px 画会冒到下面的层板前沿上
    const height = text ? rankFont + 4 : Math.max(5, Math.min(8, rankRoom, h - 2))
    const width = text ? rankFont * (text.length > 3 ? RANK_LABEL_EM : RANK_SHORT_LABEL_EM) + 6 : height
    // 平时离包装顶边 2 px；包装矮到留不出 2 px 时上下居中
    const top = y + Math.max(0, Math.min(2, (h - height) / 2))
    const blocked = tagVisible && cx - tagW / 2 < rankX + width && tagY < top + height && tagY + tagH > top
    return { text, width, height, top: blocked && tagY + tagH + 2 + height <= y + h ? tagY + tagH + 2 : top }
  }
  // 放得下写「TOP 10%」，窄一点只写「10%」，再窄只画一个色点：缩到一屏几节时也分得出三档。包装矮到带字的徽章会盖掉一半时也只画色点
  const rankLabel = rankTier === null || h < (rankFont + 4) * 2 ? '' : rankRoom >= rankFont * RANK_LABEL_EM + 6 ? salesRankLabel(rankTier) : rankRoom >= rankFont * RANK_SHORT_LABEL_EM + 6 ? `${rankTier}%` : ''
  const rankLabeled = placeRank(rankLabel)
  // 没有商品图时包装正中写着名称：带字的徽章碰得到名称第一行就退成色点（名称比徽章上的字要紧，名次在悬浮提示和右栏里也有）
  const rank = rankLabel && allLineCount > 0 && rankLabeled.top + rankLabeled.height + 1 > firstLineY - fs ? placeRank('') : rankLabeled

  const body = (
    <>
      {print || plain || labels.hideItemTip ? null : <title>{title}</title>}
      {/* 挂钩两孔点（双钩两个，单钩一个；摆在层板上的商品没有） */}
      {Array.from({ length: view.holeSpanX }, (_, k) => (
        <circle key={k} cx={boardLeftPx + (g.holeX + k * view.holePitchXMm) * S} cy={m.oy + g.holeY * S} r={holeRadius} fill="#595959" />
      ))}
      {/* 商品包装。有裁剪图时是透明的：看不见，但点击、拖动和悬停定位都靠它，要一直是第一个矩形 */}
      <rect x={x} y={y} width={w} height={h} rx={bare ? 0 : 1.5} fill={bare ? 'transparent' : print ? (showError ? '#fff1f0' : '#fff') : interactiveImage ? '#fff' : view.fill} stroke={bare ? 'none' : stroke} strokeWidth={strokeWidth} strokeDasharray={view.missing ? '4 3' : undefined} />
      {picture && crop ? (
        // 阴影加在外层：页面里裁剪的图，框外的部分先被裁掉，影子才是商品的形状
        <g filter={shadow}>
          <PackageImage
            href={picture.href}
            whole={picture.whole}
            crop={crop}
            box={{ x, y, width: w, height: h }}
            stretch={view.flat}
            pointerEvents="none"
            {...(print ? undefined : imageEvents)}
          />
        </g>
      ) : null}
      {/* 没校对过的图：立放的整张等比放在白底中间；平放的压扁铺满那一条（等比缩进去只剩一个看不清的小点） */}
      {picture && !crop && print ? <image href={picture.href} x={x + 1} y={y + 1} width={Math.max(0, w - 2)} height={Math.max(0, h - 2)} preserveAspectRatio={view.flat ? 'none' : 'xMidYMid meet'} /> : null}
      {picture && !crop && !print ? (
        <image
          href={picture.href}
          x={x + 1}
          y={y + 1}
          width={Math.max(0, w - 2)}
          height={Math.max(0, h - 2)}
          preserveAspectRatio={view.flat ? 'none' : 'xMidYMid meet'}
          pointerEvents="none"
          {...imageEvents}
        />
      ) : null}
      {showError ? <rect x={x - 1} y={y - 1} width={w + 2} height={h + 2} fill={COLOR_ERROR} opacity={0.12} pointerEvents="none" /> : null}
      {bare && outlined ? <rect x={x} y={y} width={w} height={h} rx={printedPhoto ? 0 : 1.5} fill="none" stroke={stroke} strokeWidth={strokeWidth} pointerEvents="none" /> : null}
      {/* 吊孔：裁剪图上本来就看得到，不再画；打印的照片上也不画；摆在层板上的商品不挂，也不画 */}
      {crop || printedPhoto || view.onDeck ? null : <rect x={cx - hangW / 2} y={y + 1.5} width={hangW} height={hangH} rx={1} fill="#fff" stroke="#999" strokeWidth={0.6} pointerEvents="none" />}
      {lines.length > 0 ? (
        <text fontSize={fs} textAnchor="middle" fill="rgba(0,0,0,.8)" pointerEvents="none">
          {lines.map((line, index) => (
            <tspan key={index} x={cx} y={firstLineY + index * lineHeight}>{line}</tspan>
          ))}
        </text>
      ) : null}
      {secondaryLines.length > 0 ? (
        <text fontSize={fs * 0.85} textAnchor="middle" fill="rgba(0,0,0,.65)" pointerEvents="none">
          {secondaryLines.map((line, index) => (
            <tspan key={index} x={cx} y={firstLineY + (lines.length + index) * lineHeight}>{line}</tspan>
          ))}
        </text>
      ) : null}
      {/* 商品图上的货号标签垫一条半透明白底，压在图上也看得清 */}
      {footPill ? (
        bare
          ? <rect x={cx - footPillW / 2} y={y + h - footFont - 6} width={footPillW} height={footFont + 5} rx={(footFont + 5) / 2} fill="#fff" fillOpacity={0.9} stroke="#d9d9d9" strokeWidth={0.6} pointerEvents="none" />
          : <rect x={x + 1} y={y + h - footFont - 6} width={Math.max(0, w - 2)} height={footFont + 5} fill="#fff" opacity={0.82} pointerEvents="none" />
      ) : null}
      {view.missing ? (
        <text x={cx} y={y + h / 2 + 3} fontSize={Math.max(9, fs)} textAnchor="middle" fill={COLOR_ERROR} pointerEvents="none">?</text>
      ) : footVisible ? (
        <text
          x={footX}
          y={y + h - 3}
          fontSize={footFont}
          textAnchor="middle"
          fill={print ? 'rgba(0,0,0,.75)' : 'rgba(0,0,0,.55)'}
          fontFamily="Menlo, Consolas, monospace"
          pointerEvents="none"
        >
          {footText}
        </text>
      ) : null}
      {/* 价签：挂钩的固定部件，压在商品顶边上（价签顶 = 孔心 + 钩高 − 价签底边高于挂货臂 − 价签高）；层板商品的贴在层板前沿 */}
      {tagVisible ? (
        <g pointerEvents="none">
          <rect x={cx - tagW / 2} y={tagY} width={tagW} height={tagH} rx={1} fill={tagColor?.fill ?? '#fff'} stroke={tagColor?.stroke ?? '#8c8c8c'} strokeWidth={0.7} />
          {tagLabelFits && (!print || print.showPrice) ? (
            // 价格在价签里上下居中（数字高约 0.72 倍字号），下面还要印货号时让出一行
            <text
              x={cx}
              y={codeOnTag ? tagY + tagH * 0.56 : tagY + tagH / 2 + tagLabelFont * 0.36}
              fontSize={tagLabelFont}
              textAnchor="middle"
              fontWeight={700}
              fill={tagColor?.text ?? '#1f1f1f'}
            >
              {tagLabel}
            </text>
          ) : null}
          {codeOnTag ? (
            <text
              x={cx}
              y={print && !print.showPrice ? tagY + tagH / 2 + tagCodeFont * 0.36 : tagY + tagH * 0.88}
              fontSize={tagCodeFont}
              textAnchor="middle"
              fill={tagColor?.subText ?? (print ? 'rgba(0,0,0,.8)' : 'rgba(0,0,0,.6)')}
              fontFamily="Menlo, Consolas, monospace"
            >
              {printedCode ? printedCode.text : view.code}
            </text>
          ) : null}
        </g>
      ) : null}
      {/* 销量排名徽章：圆角色块 + 白字，放不下字时是一个色点；白边让它压在深色的商品图上也分得开 */}
      {rankColor ? (
        <g pointerEvents="none" data-rank-tier={rankTier}>
          <rect x={rankX} y={rank.top} width={rank.width} height={rank.height} rx={rank.height / 2} fill={rankColor.fill} stroke="#fff" strokeWidth={1} />
          {rank.text ? (
            <text x={rankX + rank.width / 2} y={rank.top + rank.height / 2 + rankFont * 0.36} fontSize={rankFont} fontWeight={700} textAnchor="middle" fill={rankColor.text}>{rank.text}</text>
          ) : null}
        </g>
      ) : null}
      {/* 冲突 / 参数已变徽标 */}
      {showError || showWarn ? (
        <g pointerEvents="none">
          <circle cx={badgeX} cy={badgeY} r={7} fill={showError ? COLOR_ERROR : COLOR_WARN} stroke="#fff" strokeWidth={1} />
          <text x={badgeX} y={badgeY + 3.6} fontSize={10} fontWeight={700} textAnchor="middle" fill="#fff">!</text>
        </g>
      ) : null}
      {!print && !plain && view.item.specChanged ? (
        <g pointerEvents="none">
          <circle cx={x} cy={badgeY} r={7} fill="#faad14" stroke="#fff" strokeWidth={1} />
          <text x={x} y={badgeY + 3.6} fontSize={10} fontWeight={700} textAnchor="middle" fill="#fff">↻</text>
          <title>{labels.specChanged}</title>
        </g>
      ) : null}
    </>
  )

  // 打印模式没有交互：不带 role / 读屏标签 / 指针事件，只是一组静态图形
  if (print) return <g opacity={print.faded ? 0.35 : 1}>{body}</g>
  return (
    <g
      data-item-guid={view.item.guid}
      role="button"
      aria-label={title}
      aria-pressed={selected}
      className="planogram-designer-item"
      opacity={dragging ? 0.4 : 1}
      onPointerDown={(event) => onPointerDown(view.item.guid, event)}
    >
      {body}
    </g>
  )
})

/** 序号圆点（仅打印）：与执行清单行号一一对应。黑底白字，外面一圈白边，压在深色照片的边上也看得清。 */
function NumberBubble({ cx, cy, r, font, value }: Bubble) {
  return (
    <g pointerEvents="none">
      <circle cx={cx} cy={cy} r={r} fill="#1f1f1f" stroke="#fff" strokeWidth={0.8} />
      <text x={cx} y={cy + font * 0.35} fontSize={font} textAnchor="middle" fill="#fff" fontWeight={600}>{value}</text>
    </g>
  )
}

/**
 * 选中项的手柄与冲突说明（画在所有商品之上的独立顶层，不参与点击）。
 * 选中状态不改变商品自身的 DOM 位置：如果为了「选中的画在最上面」去调整商品的绘制顺序，React 会移动 DOM 节点，
 * 浏览器会因此丢掉刚设置的 pointer capture，按下就拖会失效。
 */
function SelectionOverlay({ view, m, plain }: { view: ItemView; m: CanvasMetrics; plain: boolean }) {
  const { x, y, width: w, height: h } = packageRect(view, m)
  const pillText = plain ? '' : view.primaryText
  const pillW = estimateTextWidth(pillText, 8.5) + 14
  return (
    <g pointerEvents="none" aria-hidden="true">
      <rect x={x} y={y} width={w} height={h} rx={1.5} fill="none" stroke={COLOR_SELECTED} strokeWidth={2} />
      {plain ? null : [[x, y], [x + w, y], [x, y + h], [x + w, y + h]].map(([hx, hy], index) => (
        <rect key={index} x={hx - 2.5} y={hy - 2.5} width={5} height={5} fill="#fff" stroke={COLOR_SELECTED} />
      ))}
      {pillText ? (
        <g transform={`translate(${Math.max(2, x - 2)}, ${Math.max(2, Math.min(y, m.oy + view.geometry.top * m.scale) - 18)})`}>
          <rect width={pillW} height={14} rx={3} fill={view.hasError ? COLOR_ERROR : COLOR_WARN} />
          <text x={pillW / 2} y={10} fontSize={8.5} textAnchor="middle" fill="#fff">{pillText}</text>
        </g>
      ) : null}
    </g>
  )
}

// ---------------------------------------------------------------------------
// 货架本体（节 / 立柱 / 底板 / 孔阵 / 标尺）
// ---------------------------------------------------------------------------

interface ShelfLayerProps {
  shelf: LayoutContext['shelf'] & { baseDepthMm?: number }
  bayCount: number
  /** 只画 bayFrom..bayTo 这几节（PDF 一页画几节）；m.ox 是第 bayFrom 节左缘的位置。缺省 = 全部（设计器画布）。 */
  bayFrom?: number
  bayTo?: number
  m: CanvasMetrics
  showHoles: boolean
  showRulers: boolean
  labels: Pick<BoardCanvasLabels, 'bayTitle' | 'base'>
  /** 打印模式：孔位列号 / 行号（行号按货架型号的行号起算方向转成显示编号）。 */
  printCoords?: { rowLabel: (row: number) => number }
  /** 交互画布：超过 100% 时孔点跟着放大（打印不变）。 */
  growHoles?: boolean
  showTitles?: boolean
}

export const ShelfLayer = memo(function ShelfLayer({ shelf, bayCount, bayFrom = 1, bayTo, m, showHoles, showRulers, labels, printCoords, growHoles = false, showTitles = true }: ShelfLayerProps) {
  const rawId = useId()
  const patternId = `planogram-designer-holes-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`
  const S = m.scale
  const board = boardSize(shelf)
  const bayW = shelf.bayWidthMm
  const lastBay = Math.min(bayCount, bayTo ?? bayCount)
  const visibleBays = Math.max(0, lastBay - bayFrom + 1)
  // 本页第一节左缘在货架整体坐标里的 x（mm）：标尺刻度显示整体坐标，翻到第 2 页时仍从该页起点的真实位置开始
  const originMm = (bayFrom - 1) * bayW
  const totalW = bayW * visibleBays
  const pitchXPx = shelf.holePitchXMm * S
  const pitchYPx = shelf.holePitchYMm * S
  // 孔太密（缩放后孔距小于 4 px）不画孔阵，避免整块变成灰糊
  const drawHoles = showHoles && pitchXPx >= 4 && pitchYPx >= 4 && shelf.holeCols > 0 && shelf.holeRows > 0
  const holeR = Math.min(1.8 * (growHoles ? Math.max(1, S) : 1), Math.max(0.9, pitchXPx * (printCoords ? 0.09 : 0.12)))
  const baseY = m.oy + board.heightMm * S
  const uprightPx = shelf.uprightWidthMm * S

  const hTicks: number[] = []
  for (let mm = Math.ceil(originMm / 100) * 100; mm <= originMm + totalW; mm += 100) hTicks.push(mm)
  const vTicks: number[] = []
  for (let mm = 0; mm <= shelf.totalHeightMm; mm += 100) vTicks.push(mm)
  const leftOfBay = (bay: number) => m.ox + (bay - bayFrom) * bayW * S
  const rulerFill = printCoords ? '#fff' : '#fafafa'

  return (
    <g>
      <defs>
        {drawHoles ? (
          <pattern id={patternId} width={pitchXPx} height={pitchYPx} patternUnits="userSpaceOnUse">
            <circle cx={pitchXPx / 2} cy={pitchYPx / 2} r={holeR} fill={printCoords ? '#d0d0d0' : '#cfcfcf'} />
          </pattern>
        ) : null}
      </defs>
      {showRulers ? (
        <g aria-hidden="true">
          <rect x={0} y={0} width={m.width} height={m.oy - 14} fill={rulerFill} />
          <rect x={0} y={0} width={m.ox - 8} height={m.height} fill={rulerFill} />
          {hTicks.map((mm) => (
            <g key={`h${mm}`}>
              <line x1={m.ox + (mm - originMm) * S} y1={m.oy - 22} x2={m.ox + (mm - originMm) * S} y2={m.oy - 14} stroke="#bfbfbf" />
              {mm % 300 === 0 ? (
                // 右端的刻度标签放不下（超出画布宽度）时改成右对齐，避免被裁成「18」
                m.ox + (mm - originMm) * S + 2 + String(mm).length * 5.4 > m.width
                  ? <text x={m.ox + (mm - originMm) * S - 2} y={m.oy - 24} fontSize={9} textAnchor="end" fill="rgba(0,0,0,.45)">{mm}</text>
                  : <text x={m.ox + (mm - originMm) * S + 2} y={m.oy - 24} fontSize={9} fill="rgba(0,0,0,.45)">{mm}</text>
              ) : null}
            </g>
          ))}
          {vTicks.map((mm) => (
            <g key={`v${mm}`}>
              <line x1={m.ox - 16} y1={m.oy + mm * S} x2={m.ox - 8} y2={m.oy + mm * S} stroke="#bfbfbf" />
              {mm % 300 === 0 ? <text x={2} y={m.oy + mm * S + 3} fontSize={9} fill="rgba(0,0,0,.45)">{mm}</text> : null}
            </g>
          ))}
        </g>
      ) : null}
      {showTitles && Array.from({ length: visibleBays }, (_, i) => {
        const bay = bayFrom + i
        return (
          <text key={`t${bay}`} x={leftOfBay(bay) + (bayW * S) / 2} y={m.oy - 4} fontSize={printCoords ? 12 : 11} fontWeight={600} textAnchor="middle" fill="rgba(0,0,0,.75)">
            {labels.bayTitle(bay, bayW)}
          </text>
        )
      })}
      <rect x={m.ox} y={m.oy} width={totalW * S} height={shelf.totalHeightMm * S} fill="#f7f7f7" stroke="#bfbfbf" />
      {Array.from({ length: visibleBays }, (_, i) => {
        const bay = bayFrom + i
        const left = leftOfBay(bay) + (shelf.uprightWidthMm / 2) * S
        return (
          <g key={`b${bay}`}>
            <rect x={left} y={m.oy} width={board.widthMm * S} height={board.heightMm * S} fill="#fff" stroke="#d9d9d9" />
            {drawHoles ? (
              // 底纹从坐标原点开始铺，所以把原点移到第一个孔的格子上；直接写 x / y 的话，灰色孔点会和挂钩占的孔错开
              <rect
                transform={`translate(${left + (shelf.firstHoleLeftMm - shelf.holePitchXMm / 2) * S} ${m.oy + (shelf.firstHoleTopMm - shelf.holePitchYMm / 2) * S})`}
                width={shelf.holeCols * pitchXPx}
                height={shelf.holeRows * pitchYPx}
                fill={`url(#${patternId})`}
              />
            ) : null}
          </g>
        )
      })}
      {/* 立柱：边上两根在货架内侧，节与节之间的跨在交界线上 */}
      {Array.from({ length: visibleBays + 1 }, (_, i) => {
        const boundary = bayFrom - 1 + i
        const x = m.ox + i * bayW * S - (boundary === bayCount ? uprightPx : boundary > 0 ? uprightPx / 2 : 0)
        return <rect key={`u${boundary}`} x={x} y={m.oy - 2} width={uprightPx} height={shelf.totalHeightMm * S + 2} fill="#e8e8e8" stroke="#bfbfbf" />
      })}
      <rect x={m.ox} y={baseY} width={totalW * S} height={shelf.baseTopHeightMm * S} fill="#ededed" stroke="#bfbfbf" />
      {/* 打印：孔位列号（每 5 列：1、6、11…）画在底板上沿（要画在底板之后，否则被底板的灰底盖住）；行号画在左侧立柱上（见下） */}
      {printCoords ? (
        <g aria-hidden="true">
          {Array.from({ length: visibleBays }, (_, i) => {
            const left = leftOfBay(bayFrom + i) + (shelf.uprightWidthMm / 2) * S
            return Array.from({ length: Math.ceil(shelf.holeCols / 5) }, (_, k) => {
              const col = k * 5 + 1
              return (
                <text key={`c${bayFrom + i}-${col}`} x={left + (shelf.firstHoleLeftMm + (col - 1) * shelf.holePitchXMm) * S} y={baseY + 10} fontSize={7} textAnchor="middle" fill="#1677ff">{col}</text>
              )
            })
          })}
        </g>
      ) : null}
      {printCoords ? (
        <g aria-hidden="true">
          {Array.from({ length: shelf.holeRows }, (_, k) => {
            const row = k + 1
            const label = printCoords.rowLabel(row)
            if ((label - 1) % 5 !== 0) return null
            const labelX = m.ox + (bayFrom > 1 ? uprightPx / 4 : uprightPx / 2)
            return (
              <text key={`r${row}`} x={labelX} y={m.oy + (shelf.firstHoleTopMm + (row - 1) * shelf.holePitchYMm) * S + 2.5} fontSize={7} textAnchor="middle" fill="#1677ff" fontWeight={600}>{label}</text>
            )
          })}
        </g>
      ) : null}
      <text x={m.ox + (totalW * S) / 2} y={baseY + (shelf.baseTopHeightMm * S) / 2 + 4} fontSize={10} textAnchor="middle" fill="rgba(0,0,0,.45)">
        {labels.base}
      </text>
    </g>
  )
})

// ---------------------------------------------------------------------------
// 层板
// ---------------------------------------------------------------------------

const COLOR_DECK = '#e0e0e0'
const COLOR_DECK_STROKE = '#a6a6a6'
/** 层板薄的时候不好点：可点区域至少这么高（px）。 */
const DECK_MIN_HIT_PX = 8

const deckKeyOf = (deck: { bayIndex: number; holeRow: number }): string => `${deck.bayIndex}:${deck.holeRow}`

/** 一块层板的上下表面（板面坐标）；不是有效层板（行号不在孔阵里、同节同行重复）时返回 null。 */
function deckSurfaceOf(ctx: LayoutContext, deck: DeckRef): DeckSurface | null {
  return resolveDeckSurfaces(ctx.shelf, ctx.decks).get(deck.bayIndex)?.find((surface) => surface.holeRow === deck.holeRow) ?? null
}

/** 层板上表面在 topMm（板面坐标）时对齐第几行孔；行号夹在孔阵里。 */
function deckRowAt(shelf: LayoutContext['shelf'], topMm: number, fallbackRow: number): number {
  if (!(shelf.holePitchYMm > 0) || shelf.holeRows < 1) return fallbackRow
  return clampInt(Math.round((topMm - shelf.firstHoleTopMm) / shelf.holePitchYMm) + 1, 1, shelf.holeRows)
}

interface DeckLayerProps {
  ctx: LayoutContext
  /** 和条目用同一份换算（打印时已经左移到本页第一节的起点）。 */
  m: CanvasMetrics
  /** 只画 bayFrom..bayTo 这几节（PDF 一页画几节）；缺省 = 全部。 */
  bayFrom?: number
  bayTo?: number
  /** 各层板上摆了几个商品（键 = 节:行），写进悬浮提示。 */
  counts?: ReadonlyMap<string, number>
  selected?: DeckRef | null
  /** 正在拖的那一块：原位置淡化。 */
  dragging?: DeckRef | null
  /** 悬浮提示 / 读屏名称；不传就不带（打印、看图模式）。 */
  title?: BoardCanvasLabels['deckTitle']
  /** 不传 = 静态图形：不能选中、不能拖（只读、打印）。 */
  onPointerDown?: (deck: DeckRef, event: ReactPointerEvent<SVGGElement>) => void
  print?: boolean
}

/** 方案里的层板：横着占满一节的板面，上表面对齐所在行的孔，向下画出厚度。画在商品下面一层。 */
export const DeckLayer = memo(function DeckLayer({ ctx, m, bayFrom = 1, bayTo, counts, selected = null, dragging = null, title, onPointerDown, print = false }: DeckLayerProps) {
  const surfaces = useMemo(() => resolveDeckSurfaces(ctx.shelf, ctx.decks), [ctx.decks, ctx.shelf])
  if (surfaces.size === 0) return null
  const S = m.scale
  const width = boardSize(ctx.shelf).widthMm * S
  const lastBay = Math.min(ctx.bayCount, bayTo ?? ctx.bayCount)
  const bays = Array.from({ length: Math.max(0, lastBay - bayFrom + 1) }, (_, i) => bayFrom + i)
  return (
    <g>
      {bays.flatMap((bay) =>
        (surfaces.get(bay) ?? []).map((surface) => {
          const deck: DeckRef = { bayIndex: bay, holeRow: surface.holeRow }
          const key = deckKeyOf(deck)
          const x = m.ox + bayBoardOriginX(ctx.shelf, bay) * S
          const y = m.oy + surface.top * S
          const height = Math.max(2, (surface.bottom - surface.top) * S)
          const isSelected = sameDeckRef(selected, deck)
          const board = (
            <rect
              x={x}
              y={y}
              width={width}
              height={height}
              fill={COLOR_DECK}
              stroke={isSelected ? COLOR_SELECTED : print ? COLOR_PRINT_STROKE : COLOR_DECK_STROKE}
              strokeWidth={isSelected ? 2 : print ? 0.9 : 1}
            />
          )
          const label = title ? title({ bay, row: surface.holeRow, thicknessMm: surface.bottom - surface.top, count: counts?.get(key) ?? 0 }) : ''
          if (!onPointerDown) {
            return (
              <g key={key}>
                {label ? <title>{label}</title> : null}
                {board}
              </g>
            )
          }
          const pad = Math.max(0, (DECK_MIN_HIT_PX - height) / 2)
          return (
            <g
              key={key}
              data-deck-key={key}
              role="button"
              aria-label={label}
              aria-pressed={isSelected}
              className="planogram-designer-deck"
              opacity={sameDeckRef(dragging, deck) ? 0.4 : 1}
              onPointerDown={(event) => onPointerDown(deck, event)}
            >
              {label ? <title>{label}</title> : null}
              {pad > 0 ? <rect x={x} y={y - pad} width={width} height={height + pad * 2} fill="transparent" /> : null}
              {board}
            </g>
          )
        }),
      )}
    </g>
  )
})

// ---------------------------------------------------------------------------
// 拖拽幽灵（落点提示）
// ---------------------------------------------------------------------------

const HINT_FONT = 9

function hintBubbleSize(text: CanvasHintText): { width: number; height: number } {
  const w1 = estimateTextWidth(text.line1, HINT_FONT)
  const w2 = text.line2 ? estimateTextWidth(text.line2, HINT_FONT - 0.5) : 0
  return { width: Math.max(w1, w2) + 18, height: text.line2 ? 32 : 20 }
}

/** 落点说明气泡：第一行是结论（绿 / 红），第二行是补充。 */
function HintBubble({ text, x, y, width, height }: { text: CanvasHintText; x: number; y: number; width: number; height: number }) {
  return (
    <g transform={`translate(${x}, ${y})`}>
      <rect width={width} height={height} rx={5} fill="#1f1f1f" opacity={0.92} />
      <text x={9} y={13} fontSize={HINT_FONT} fontWeight={600} fill={text.ok ? '#73d13d' : '#ff7875'}>{text.line1}</text>
      {text.line2 ? <text x={9} y={26} fontSize={HINT_FONT - 0.5} fill="rgba(255,255,255,.78)">{text.line2}</text> : null}
    </g>
  )
}

interface DeckGhostLayerProps {
  to: DeckRef
  thicknessMm: number
  ok: boolean
  text: CanvasHintText | null
  /** 指针的横向位置（货架整体坐标）：说明气泡跟着它放。 */
  xMm: number
  ctx: LayoutContext
  m: CanvasMetrics
  showRulers: boolean
  canvasWidth: number
}

/** 拖动层板时的虚影：目标行上一条虚线层板（能放绿色、不能放红色）+ 说明气泡。 */
function DeckGhostLayer({ to, thicknessMm, ok, text, xMm, ctx, m, showRulers, canvasWidth }: DeckGhostLayerProps) {
  const S = m.scale
  const { shelf } = ctx
  const x = m.ox + bayBoardOriginX(shelf, to.bayIndex) * S
  const y = m.oy + (shelf.firstHoleTopMm + (to.holeRow - 1) * shelf.holePitchYMm) * S
  const stroke = ok ? COLOR_OK : COLOR_ERROR
  const bubble = text ? hintBubbleSize(text) : null
  return (
    <g pointerEvents="none" aria-hidden="true">
      <rect x={x} y={y} width={boardSize(shelf).widthMm * S} height={Math.max(3, thicknessMm * S)} fill={ok ? '#f6ffed' : '#fff1f0'} stroke={stroke} strokeWidth={1.5} strokeDasharray="4 3" opacity={0.92} />
      {showRulers ? <rect x={m.ox - 16} y={y - 4} width={8} height={8} rx={2} fill={stroke} opacity={0.7} /> : null}
      {text && bubble ? (
        <HintBubble text={text} x={Math.max(2, Math.min(m.ox + xMm * S + 12, canvasWidth - bubble.width - 2))} y={Math.max(2, y - bubble.height - 6)} width={bubble.width} height={bubble.height} />
      ) : null}
    </g>
  )
}

interface HintLayerProps {
  hint: DropHint
  text: CanvasHintText
  ctx: LayoutContext
  m: CanvasMetrics
  showRulers: boolean
  fill: string
  /** 画布宽度，气泡放不下时翻到幽灵左侧。 */
  canvasWidth: number
}

function HintLayer({ hint, text, ctx, m, showRulers, fill, canvasWidth }: HintLayerProps) {
  const g = hint.geometry
  if (!g) return null
  const S = m.scale
  // 落在层板 / 底板上的不用挂钩：不画孔圈和价签臂，标尺上标的是包装的左右范围和所在的那一层
  const onDeck = isDeckHint(hint)
  const hookModel = onDeck ? null : ctx.hooks[hint.hookModelGuid]
  const spec = ctx.specs[hint.productCode]
  if (!spec || (!onDeck && !hookModel)) return null
  // 颜色跟着提示文字的结论走：对调 / 插入时虚影仍是绿色（松手有效），放不下时是红色
  const stroke = text.ok ? COLOR_OK : COLOR_ERROR
  const boardLeftPx = m.ox + bayBoardOriginX(ctx.shelf, hint.bayIndex) * S
  const cx = boardLeftPx + g.centerX * S
  // 层板商品的虚影按落点算出的占位画（平放的是一条，不是整张包装）；挂钩商品的占位含价签，包装框仍按包装宽高
  const w = (onDeck ? g.right - g.left : spec.widthMm) * S
  const h = (onDeck ? g.productBottom - g.productTop : spec.heightMm) * S
  const x = cx - w / 2
  const y = m.oy + g.productTop * S
  const holeY = m.oy + g.holeY * S
  const pitchPx = ctx.shelf.holePitchXMm * S

  const bubble = hintBubbleSize(text)
  const bubbleRight = x + w + 10 + bubble.width <= canvasWidth
  const bubbleX = bubbleRight ? x + w + 10 : Math.max(2, x - 10 - bubble.width)
  const bubbleY = Math.max(2, y + 8)

  return (
    <g pointerEvents="none" aria-hidden="true">
      {hookModel ? Array.from({ length: hookModel.holeSpanX }, (_, k) => (
        <circle key={k} cx={boardLeftPx + (g.holeX + k * ctx.shelf.holePitchXMm) * S} cy={holeY} r={4} fill="none" stroke={stroke} strokeWidth={1.5} />
      )) : null}
      <rect x={x} y={y} width={w} height={h} rx={1.5} fill={text.ok ? '#f6ffed' : '#fff1f0'} stroke={stroke} strokeWidth={1.5} strokeDasharray="4 3" opacity={0.92} />
      <rect x={x + 2} y={y + 2} width={Math.max(0, w - 4)} height={Math.max(0, h - 4)} rx={1} fill={fill} opacity={0.35} />
      {hookModel && hookModel.hasPriceTagArm && g.tagTop !== null ? (
        <rect x={cx - (hookModel.tagWidthMm * S) / 2} y={m.oy + g.tagTop * S} width={hookModel.tagWidthMm * S} height={hookModel.tagHeightMm * S} fill="#fff" stroke={stroke} strokeWidth={0.8} strokeDasharray="2 2" />
      ) : null}
      {showRulers ? (
        <g opacity={0.7}>
          {hookModel
            ? <rect x={boardLeftPx + (g.holeX - ctx.shelf.holePitchXMm / 2) * S} y={m.oy - 22} width={pitchPx * hookModel.holeSpanX} height={8} rx={2} fill={stroke} />
            : <rect x={x} y={m.oy - 22} width={w} height={8} rx={2} fill={stroke} />}
          <rect x={m.ox - 16} y={holeY - 4} width={8} height={8} rx={2} fill={stroke} />
        </g>
      ) : null}
      <HintBubble text={text} x={bubbleX} y={bubbleY} width={bubble.width} height={bubble.height} />
    </g>
  )
}

/** 虚线预览框：对调 / 插入时被挪动商品的新位置（蓝）、换行的（橙）、多选添加的落点（绿）。 */
function PreviewBoxesLayer({ boxes, ctx, m }: { boxes: readonly CanvasPreviewBox[]; ctx: LayoutContext; m: CanvasMetrics }) {
  const S = m.scale
  return (
    <g pointerEvents="none" aria-hidden="true">
      {boxes.map((box) => {
        const tone = PREVIEW_TONES[box.tone]
        return (
          <rect
            key={box.key}
            x={m.ox + (bayBoardOriginX(ctx.shelf, box.bayIndex) + box.leftMm) * S}
            y={m.oy + box.topMm * S}
            width={box.widthMm * S}
            height={box.heightMm * S}
            rx={1.5}
            fill={tone.fill}
            fillOpacity={0.6}
            stroke={tone.stroke}
            strokeWidth={1.6}
            strokeDasharray="5 3"
          />
        )
      })}
    </g>
  )
}

/** 插入点竖线：插入有效时蓝色，放不下时红色。 */
function InsertLineLayer({ line, ctx, m, ok }: { line: ArrangeLine; ctx: LayoutContext; m: CanvasMetrics; ok: boolean }) {
  const S = m.scale
  const x = m.ox + (bayBoardOriginX(ctx.shelf, line.bayIndex) + line.xMm) * S
  const top = m.oy + line.topMm * S - 6
  const height = Math.max(12, (line.bottomMm - line.topMm) * S + 12)
  return <rect pointerEvents="none" aria-hidden="true" x={x - 1.5} y={top} width={3} height={height} rx={1.5} fill={ok ? COLOR_SELECTED : COLOR_ERROR} />
}

// ---------------------------------------------------------------------------
// 主组件
// ---------------------------------------------------------------------------

interface DragState {
  guid: string
  pointerId: number
  startClientX: number
  startClientY: number
  /** 最近一次指针位置：指针停在边缘、画布自己滚动时，用它重算落点。 */
  clientX: number
  clientY: number
  /** 抓取点相对锚点孔心的偏移（mm）：拖动时用「指针 − 偏移」去吸附，所以抓在包装中间也不会一松手就跳位。 */
  grabDxMm: number
  grabDyMm: number
  moved: boolean
  /** 上一次算预览时的落点（节 / 列 / 行）：落点没变就不重算对调 / 插入。 */
  lastKey: string | null
}

/** 上下拖动一块层板。 */
interface DeckDragState {
  deck: DeckRef
  pointerId: number
  startClientX: number
  startClientY: number
  clientX: number
  clientY: number
  /** 抓取点相对层板上表面的偏移（mm）：抓在板的中间也不会一动就跳半行。 */
  grabDyMm: number
  moved: boolean
  /** 上一次算预览时的目标行：行没变就不重算。 */
  lastRow: number | null
}

/** 拖动层板时的预览：要移到哪一行、能不能放；same = 还在原来那一行。 */
interface DeckDragPreview {
  to: DeckRef
  /** 算这次预览时指针的横向位置（货架整体坐标）。 */
  xMm: number
  state: 'same' | 'ok' | DeckMoveBlock
}

function deckMoveState(plan: DeckMovePlan): DeckDragPreview['state'] {
  if (plan.kind === 'noop') return 'same'
  if (plan.kind === 'occupied') return 'occupied'
  return plan.ok ? 'ok' : 'blocked'
}

/** 平移：拖空白板面、按住空格拖；只读画面里拖哪儿都行。 */
interface PanState {
  pointerId: number
  startClientX: number
  startClientY: number
  startLeft: number
  startTop: number
  moved: boolean
  /** 按下时指针下面的商品，null = 空白处。没拖动就松手算单击：选中它 / 取消选中。 */
  item: Element | null
  /** 按着空格拖的：松手时不改选中。 */
  byKey: boolean
}

interface ViewAnchor {
  xMm: number
  yMm: number
  clientX: number
  clientY: number
}

/** 新缩放画出来以后画布滚到哪：anchor = 让货架上这一点留在屏幕原位；position = 滚到指定像素。 */
type PendingView = { kind: 'anchor'; anchor: ViewAnchor } | { kind: 'position'; left: number; top: number }

const itemElementOf = (target: EventTarget): Element | null => (target instanceof Element ? target.closest('[data-item-guid]') : null)
const itemGuidOf = (element: Element | null): string | null => element?.getAttribute('data-item-guid') ?? null

const BoardCanvas = forwardRef<BoardCanvasHandle, BoardCanvasProps>(function BoardCanvas(props, ref) {
  const {
    ctx, items, placed, specs, conflictsByGuid, selectedGuid, selectedDeck = null, zoom, showHoles, showRulers, showTags, readOnly, language, labels, conflictText,
    externalHint, externalPlan, previewBoxes, showImages = false, displayImages, showCodes = true, realistic = false, plain = false, tagDisplays, salesRanks, describeHint, describeDeckMove, onHoverItem, onSelectDeck, onCopyRight, onDistribute, onRemove, emptyText,
  } = props
  const latest = useRef(props)
  latest.current = props

  const scrollRef = useRef<HTMLDivElement | null>(null)
  const svgRef = useRef<SVGSVGElement | null>(null)
  const dragRef = useRef<DragState | null>(null)
  const deckDragRef = useRef<DeckDragState | null>(null)
  const panRef = useRef<PanState | null>(null)
  /** 画布内拖动的落点与对调 / 插入预览（两者成对更新）。 */
  const [dragPreview, setDragPreview] = useState<{ hint: DropHint; plan: ArrangePlan } | null>(null)
  const [draggingGuid, setDraggingGuid] = useState<string | null>(null)
  /** 正在上下拖动的层板，以及它要移到哪一行、能不能放。 */
  const [draggingDeck, setDraggingDeck] = useState<DeckRef | null>(null)
  const [deckPreview, setDeckPreview] = useState<DeckDragPreview | null>(null)
  const [panning, setPanning] = useState(false)
  // 加载失败的商品图地址：裁剪图先换成没裁剪的图，也失败就退回色块 + 名称（换缩放档位会换地址，再试一次）
  const [failedImages, setFailedImages] = useState<ReadonlySet<string>>(() => new Set())
  const handleImageError = useCallback((href: string) => {
    setFailedImages((current) => (current.has(href) ? current : new Set(current).add(href)))
  }, [])

  const metrics = useMemo(() => (ctx ? canvasMetrics(ctx.shelf, ctx.bayCount, zoom, showRulers) : null), [ctx, showRulers, zoom])
  const latestMetrics = useRef(metrics)
  latestMetrics.current = metrics

  // ---- 条目视图模型（不含选中 / 拖动状态，选中变化时只有两个 ItemShape 重绘） ----
  const views = useMemo<ItemView[]>(
    () => buildItemViews({ ctx, items, specs, conflictsByGuid, conflictText, nameOf: (info, code) => ({ primary: displayName(info, code, language), secondary: null }) }),
    [conflictText, conflictsByGuid, ctx, items, language, specs],
  )

  // 绘制顺序：普通 → 有冲突（后画的在上面，红框不被盖住）。只随冲突变化，选中不动 DOM 顺序（见 SelectionOverlay）
  const ordered = useMemo(() => {
    const rank = (view: ItemView) => (view.hasError || view.hasWarn ? 1 : 0)
    return [...views].sort((a, b) => rank(a) - rank(b))
  }, [views])
  const selectedView = useMemo(() => (selectedGuid ? views.find((view) => view.item.guid === selectedGuid) : undefined), [selectedGuid, views])

  // ---- 缩放以后看哪里：先记下目标，新缩放画出来后、绘制之前再滚过去 ----
  /** 已经发出、可能还没画出来的缩放值：滚轮事件比渲染密，每次都要在上一次的结果上接着缩。 */
  const liveZoom = useRef(zoom)
  liveZoom.current = zoom
  const pendingView = useRef<PendingView | null>(null)
  const applyView = useCallback((view: PendingView) => {
    const scroll = scrollRef.current
    const svg = svgRef.current
    const m = latestMetrics.current
    if (!scroll || !svg || !m) return
    if (view.kind === 'position') {
      scroll.scrollLeft = view.left
      scroll.scrollTop = view.top
      return
    }
    // 锚点现在画在哪、应该在哪，差多少就滚多少（画布比视口窄、被水平居中时也成立）
    const rect = svg.getBoundingClientRect()
    scroll.scrollLeft += rect.left + m.ox + view.anchor.xMm * m.scale - view.anchor.clientX
    scroll.scrollTop += rect.top + m.oy + view.anchor.yMm * m.scale - view.anchor.clientY
  }, [])
  useBeforePaint(() => {
    const view = pendingView.current
    pendingView.current = null
    if (view) applyView(view)
  }, [applyView, metrics])

  // 哪些裁剪图要取高清。量的是滚动后的画面，必须排在上面「滚到目标位置」的后面
  const croppedBoxes = useMemo(() => {
    const boxes: ItemBox[] = []
    if (!metrics || !showImages) return boxes
    for (const view of views) {
      if (!displayImages?.get(view.item.productCode)?.crop) continue
      const { x, y, width, height } = packageRect(view, metrics)
      boxes.push({ guid: view.item.guid, left: x, top: y, right: x + width, bottom: y + height })
    }
    return boxes
  }, [displayImages, metrics, showImages, views])
  const inView = useItemsInView(scrollRef, croppedBoxes)
  const shadowId = `planogram-designer-shadow-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`

  /** 屏幕上这一点正对着货架的哪里。 */
  const anchorAt = useCallback((clientX: number, clientY: number): ViewAnchor | null => {
    const svg = svgRef.current
    const m = latestMetrics.current
    if (!svg || !m) return null
    const rect = svg.getBoundingClientRect()
    return { xMm: (clientX - rect.left - m.ox) / m.scale, yMm: (clientY - rect.top - m.oy) / m.scale, clientX, clientY }
  }, [])

  // ---- 对外句柄 ----
  const clientToShelfPoint = useCallback((clientX: number, clientY: number) => {
    const viewport = scrollRef.current?.getBoundingClientRect()
    if (!viewport || clientX < viewport.left || clientX > viewport.right || clientY < viewport.top || clientY > viewport.bottom) return null
    const point = anchorAt(clientX, clientY)
    return point ? { xMm: point.xMm, yMm: point.yMm } : null
  }, [anchorAt])

  const edgeSince = useRef(0)
  const edgeScroll = useCallback((clientX: number, clientY: number): boolean => {
    const scroll = scrollRef.current
    if (!scroll) return false
    const rect = scroll.getBoundingClientRect()
    const x = clientX - rect.left
    const y = clientY - rect.top
    const inside = x >= 0 && x <= scroll.clientWidth && y >= 0 && y <= scroll.clientHeight
    const dx = inside ? edgeScrollSpeed(x, scroll.clientWidth) : 0
    const dy = inside ? edgeScrollSpeed(y, scroll.clientHeight) : 0
    if (dx === 0 && dy === 0) {
      edgeSince.current = 0
      return false
    }
    const now = performance.now()
    if (edgeSince.current === 0) edgeSince.current = now
    if (now - edgeSince.current < EDGE_SCROLL_DELAY_MS) return false
    const { scrollLeft, scrollTop } = scroll
    scroll.scrollLeft = scrollLeft + dx
    scroll.scrollTop = scrollTop + dy
    return scroll.scrollLeft !== scrollLeft || scroll.scrollTop !== scrollTop
  }, [])

  useImperativeHandle(
    ref,
    () => ({
      clientToShelfPoint,
      edgeScroll,
      fit: (mode, keepRow) => {
        const scroll = scrollRef.current
        const current = latest.current
        const m = latestMetrics.current
        if (!scroll || !m || !current.ctx || scroll.offsetWidth === 0 || scroll.offsetHeight === 0) return null
        const { shelf, bayCount } = current.ctx
        // 整节宽对齐哪一节：选中商品所在的节；没选中时是视口中间那一节，货架宽度本来就全看得见时从第 1 节开始
        const selected = current.items.find((item) => item.guid === current.selectedGuid)
        const middle = m.width <= scroll.clientWidth ? 0 : (scroll.scrollLeft + scroll.clientWidth / 2 - m.ox) / m.scale / shelf.bayWidthMm
        const view = fitViewFor({
          mode,
          shelf,
          bayCount,
          placed: current.placed,
          bayIndex: clampInt(selected?.bayIndex ?? Math.floor(middle) + 1, 1, bayCount),
          viewport: { width: scroll.offsetWidth, height: scroll.offsetHeight },
          scrollbar: measureScrollbar(),
          showRulers: current.showRulers,
        })
        const sameRow = scroll.scrollTop > 0 ? m.oy + ((scroll.scrollTop - m.oy) / m.scale) * (view.zoom / 100) : 0
        const next: PendingView = { kind: 'position', left: view.scrollLeft, top: keepRow ? sameRow : view.scrollTop }
        if (view.zoom === current.zoom) applyView(next)
        else pendingView.current = next
        return view.zoom
      },
      zoomTo: (next) => {
        const scroll = scrollRef.current
        if (!scroll || next === latest.current.zoom) return
        const rect = scroll.getBoundingClientRect()
        const anchor = anchorAt(rect.left + scroll.clientWidth / 2, rect.top + scroll.clientHeight / 2)
        pendingView.current = anchor ? { kind: 'anchor', anchor } : null
        latest.current.onZoomChange(next)
      },
      scrollToItem: (guid: string) => {
        // 等这次改动画出来再滚：刚添加、刚移动的商品，新位置要下一帧才有
        window.requestAnimationFrame(() => {
          const scroll = scrollRef.current
          const current = latest.current
          const m = latestMetrics.current
          if (!scroll || !m || !current.ctx) return
          const entry = current.placed.find((candidate) => candidate.item.guid === guid)
          if (!entry?.geometry) return
          const boardLeft = m.ox + bayBoardOriginX(current.ctx.shelf, entry.item.bayIndex) * m.scale
          const left = boardLeft + entry.geometry.left * m.scale
          const right = boardLeft + entry.geometry.right * m.scale
          const top = m.oy + entry.geometry.top * m.scale
          const bottom = m.oy + entry.geometry.bottom * m.scale
          const inView = left >= scroll.scrollLeft && right <= scroll.scrollLeft + scroll.clientWidth && top >= scroll.scrollTop && bottom <= scroll.scrollTop + scroll.clientHeight
          if (inView) return
          // 瞬间滚动（不做平滑动画，尊重「减少动画」偏好）
          scroll.scrollTo({ left: Math.max(0, left - (scroll.clientWidth - (right - left)) / 2), top: Math.max(0, top - (scroll.clientHeight - (bottom - top)) / 2) })
        })
      },
      scrollToDeck: (deck: DeckRef) => {
        // 等这次改动画出来再滚（同 scrollToItem）
        window.requestAnimationFrame(() => {
          const scroll = scrollRef.current
          const current = latest.current
          const m = latestMetrics.current
          if (!scroll || !m || !current.ctx) return
          const surface = deckSurfaceOf(current.ctx, deck)
          if (!surface) return
          const boardLeft = m.ox + bayBoardOriginX(current.ctx.shelf, deck.bayIndex) * m.scale
          const boardRight = boardLeft + boardSize(current.ctx.shelf).widthMm * m.scale
          const top = m.oy + surface.top * m.scale
          const bottom = m.oy + surface.bottom * m.scale
          // 层板横着占满一节：这一节有一部分看得见就不左右滚；上下要整块看得见，否则滚到视口中间
          const left = boardRight > scroll.scrollLeft && boardLeft < scroll.scrollLeft + scroll.clientWidth ? scroll.scrollLeft : Math.max(0, boardLeft - m.ox)
          const visible = top >= scroll.scrollTop && bottom <= scroll.scrollTop + scroll.clientHeight
          if (visible && left === scroll.scrollLeft) return
          scroll.scrollTo({ left, top: visible ? scroll.scrollTop : Math.max(0, (top + bottom - scroll.clientHeight) / 2) })
        })
      },
    }),
    [anchorAt, applyView, clientToShelfPoint, edgeScroll],
  )

  // ---- 首次画出货架、换货架 / 节数、开关标尺、画布尺寸变了 → 通知外层按当前的适应方式重算缩放 ----
  const boardKey = ctx ? [ctx.shelf.bayWidthMm, ctx.shelf.totalHeightMm, ctx.bayCount, showRulers].join('/') : ''
  useBeforePaint(() => {
    if (boardKey) latest.current.onViewportResize?.()
  }, [boardKey])
  useEffect(() => {
    const element = scrollRef.current
    if (!element || typeof ResizeObserver === 'undefined') return undefined
    let last = ''
    let detached = false
    const position = { left: 0, top: 0 }
    const remember = () => {
      position.left = element.scrollLeft
      position.top = element.scrollTop
    }
    const observer = new ResizeObserver(() => {
      // 保活页面切走时整个节点被移出文档：尺寸变成 0×0，浏览器也会丢掉滚动位置，切回来要自己滚回原处
      if (element.offsetWidth === 0 || element.offsetHeight === 0) {
        detached = true
        return
      }
      if (detached) {
        detached = false
        element.scrollTo(position)
      }
      // 量带滚动条的外框：滚动条出现 / 消失不算尺寸变化，不会来回抖
      const size = `${element.offsetWidth}x${element.offsetHeight}`
      if (size === last) return
      last = size
      latest.current.onViewportResize?.()
    })
    element.addEventListener('scroll', remember, { passive: true })
    observer.observe(element)
    return () => {
      element.removeEventListener('scroll', remember)
      observer.disconnect()
    }
  }, [])

  // ---- Ctrl / ⌘ + 滚轮（含触控板捏合）：以指针为中心缩放。需要非被动监听才能阻止页面缩放 / 滚动 ----
  const wheelHold = useRef<{ anchor: ViewAnchor; at: number } | null>(null)
  useEffect(() => {
    const element = scrollRef.current
    if (!element) return undefined
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) {
        wheelHold.current = null
        return
      }
      event.preventDefault()
      const next = zoomByWheel(liveZoom.current, event.deltaY, event.deltaMode)
      if (next === liveZoom.current) return
      // 滚动位置会被浏览器取整，连续缩放时每次都重新量锚点会慢慢漂走：指针没动就一直用开头量到的那一点
      const held = wheelHold.current
      const still = held !== null && held.anchor.clientX === event.clientX && held.anchor.clientY === event.clientY && event.timeStamp - held.at < WHEEL_GESTURE_MS
      const anchor = still ? held.anchor : anchorAt(event.clientX, event.clientY)
      wheelHold.current = anchor ? { anchor, at: event.timeStamp } : null
      pendingView.current = anchor ? { kind: 'anchor', anchor } : null
      liveZoom.current = next
      latest.current.onZoomChange(next)
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [anchorAt])

  // ---- 按住空格 = 平移（板面放满商品、没有空白可拖时用） ----
  const spaceRef = useRef(false)
  const [spaceHeld, setSpaceHeld] = useState(false)
  useEffect(() => {
    const hold = (held: boolean) => {
      spaceRef.current = held
      setSpaceHeld(held)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const scroll = scrollRef.current
      // 指针在画布上才算：在别处按空格照旧（翻页、点按钮、输入文字）
      if (event.code !== 'Space' || event.ctrlKey || event.metaKey || event.altKey || !scroll?.matches(':hover')) return
      const target = event.target
      // 键盘正停在某个控件上（焦点框看得见，正在输入的输入框也算）时空格归它；鼠标点过按钮再到画布上按空格则归画布
      if (target instanceof Element && target !== scroll && target !== document.body && target.matches(':focus-visible')) return
      event.preventDefault()
      if (!spaceRef.current) hold(true)
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || !spaceRef.current) return
      event.preventDefault()
      hold(false)
    }
    const release = () => hold(false)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', release)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', release)
    }
  }, [])

  // ---- 鼠标停在哪件商品上（全屏看图的大图卡片用） ----
  const hoverRef = useRef<string | null>(null)
  const reportHover = useCallback((element: Element | null) => {
    const guid = itemGuidOf(element)
    if (guid === hoverRef.current) return
    hoverRef.current = guid
    // 整组图形还包括上方的孔点和价签，位置按第一个矩形（包装）算
    const pack = element?.querySelector('rect') ?? element
    latest.current.onHoverItem?.(pack && guid ? { guid, rect: pack.getBoundingClientRect() } : null)
  }, [])
  /** 滚动、平移、缩放，或者方案里的商品变了（拖动、删除、撤销）以后，商品换了位置：先当作移开，鼠标再动时重新上报。 */
  const clearHover = useCallback(() => {
    hoverRef.current = null
    latest.current.onHoverItem?.(null)
  }, [])
  useEffect(clearHover, [clearHover, items, metrics])

  // ---- 画布内拖动已放商品（pointer capture） ----
  const finishDrag = useCallback(() => {
    dragRef.current = null
    deckDragRef.current = null
    panRef.current = null
    edgeSince.current = 0
    setDragPreview(null)
    setDraggingGuid(null)
    setDeckPreview(null)
    setDraggingDeck(null)
    setPanning(false)
  }, [])

  const handleItemPointerDown = useCallback((guid: string, event: ReactPointerEvent<SVGGElement>) => {
    const current = latest.current
    // 只读、或按着空格：在商品上拖也是平移，不拦事件，交给画布的 handlePointerDown
    if (current.readOnly || spaceRef.current) return
    event.stopPropagation()
    current.onSelect(guid)
    scrollRef.current?.focus({ preventScroll: true })
    if (event.button !== 0 || !current.ctx) return
    const entry = current.placed.find((candidate) => candidate.item.guid === guid)
    if (!entry?.geometry) return
    const point = clientToShelfPoint(event.clientX, event.clientY)
    if (!point) return
    const anchorX = bayBoardOriginX(current.ctx.shelf, entry.item.bayIndex) + entry.geometry.holeX
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // 合成事件 / 指针已失效时没法捕获：放弃拖动，只保留选中
      return
    }
    dragRef.current = {
      guid,
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      clientX: event.clientX,
      clientY: event.clientY,
      grabDxMm: point.xMm - anchorX,
      grabDyMm: point.yMm - entry.geometry.holeY,
      moved: false,
      lastKey: null,
    }
  }, [clientToShelfPoint])

  // ---- 上下拖动层板（同样用 pointer capture；选中只改描边，不动 DOM 位置） ----
  const handleDeckPointerDown = useCallback((deck: DeckRef, event: ReactPointerEvent<SVGGElement>) => {
    const current = latest.current
    // 只读、或按着空格：在层板上拖也是平移，不拦事件，交给画布的 handlePointerDown
    if (current.readOnly || spaceRef.current || !current.onSelectDeck) return
    event.stopPropagation()
    current.onSelectDeck(deck)
    scrollRef.current?.focus({ preventScroll: true })
    if (event.button !== 0 || !current.ctx) return
    const surface = deckSurfaceOf(current.ctx, deck)
    const point = clientToShelfPoint(event.clientX, event.clientY)
    if (!surface || !point) return
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // 合成事件 / 指针已失效时没法捕获：放弃拖动，只保留选中
      return
    }
    deckDragRef.current = {
      deck,
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      clientX: event.clientX,
      clientY: event.clientY,
      grabDyMm: point.yMm - surface.top,
      moved: false,
      lastRow: null,
    }
  }, [clientToShelfPoint])

  /** 按最近一次指针位置重算层板要移到哪一行（指针移动、画布自动滚动后都调用）。 */
  const previewDeckDrag = useCallback((drag: DeckDragState) => {
    const current = latest.current
    const point = clientToShelfPoint(drag.clientX, drag.clientY)
    if (!current.ctx || !point) {
      drag.lastRow = null
      setDeckPreview(null)
      return
    }
    const row = deckRowAt(current.ctx.shelf, point.yMm - drag.grabDyMm, drag.deck.holeRow)
    if (row === drag.lastRow) return
    drag.lastRow = row
    // 行变了才重算：移之前、移之后各要整体校验一遍，指针每动一下都算没必要
    const to: DeckRef = { bayIndex: drag.deck.bayIndex, holeRow: row }
    setDeckPreview({ to, xMm: point.xMm, state: deckMoveState(planDeckMove(current.ctx, current.items, drag.deck, to)) })
  }, [clientToShelfPoint])

  /** 画布上的按下：没落在（可拖的）商品上时开始平移；没拖动就松手则算单击（选中 / 取消选中在松手时处理）。 */
  const handlePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const scroll = event.currentTarget
    // 只管板面：浮动工具条的按钮、滚动条上的按下不算
    if (event.target !== scroll && !svgRef.current?.contains(event.target as Node)) return
    const rect = scroll.getBoundingClientRect()
    if (event.clientX - rect.left >= scroll.clientWidth || event.clientY - rect.top >= scroll.clientHeight) return
    scroll.focus({ preventScroll: true })
    if (event.button !== 0 || !event.isPrimary) return
    try {
      scroll.setPointerCapture(event.pointerId)
    } catch {
      return
    }
    panRef.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startLeft: scroll.scrollLeft,
      startTop: scroll.scrollTop,
      moved: false,
      item: itemElementOf(event.target),
      byKey: spaceRef.current,
    }
  }, [])

  /** 按最近一次指针位置重算拖动落点与对调 / 插入预览（指针移动、画布自动滚动后都调用）。 */
  const previewDrag = useCallback((drag: DragState) => {
    const current = latest.current
    const point = clientToShelfPoint(drag.clientX, drag.clientY)
    const item = current.items.find((candidate) => candidate.guid === drag.guid)
    if (!current.ctx || !point || !item) {
      drag.lastKey = null
      setDragPreview(null)
      return
    }
    // 指针移出画布可视区域时没有提示（松手即取消）；在画布内用「指针 − 抓取偏移」吸附最近孔位（层板商品是落到下面最近的一层）
    const hint = buildDropHint(
      current.ctx,
      current.placed,
      { xMm: point.xMm - drag.grabDxMm, yMm: point.yMm - drag.grabDyMm },
      { productCode: item.productCode, hookModelGuid: item.hookModelGuid, perHookQty: item.perHookQty, itemType: item.itemType },
      item.guid,
    )
    const key = hint ? `${hint.bayIndex}/${hint.holeCol}/${hint.holeRow}` : null
    if (key === drag.lastKey) return
    drag.lastKey = key
    // 落点变了才重算对调 / 插入（重排要逐个校验被挪动的商品，指针每动一下都算没必要）
    setDragPreview(hint ? { hint, plan: planDragArrange({ ctx: current.ctx, items: current.items, hint, dragged: item, isNew: false, force: current.snapMode === 'free' }) } : null)
  }, [clientToShelfPoint])

  const handlePointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const pan = panRef.current
    if (pan && pan.pointerId === event.pointerId) {
      const dx = event.clientX - pan.startClientX
      const dy = event.clientY - pan.startClientY
      if (!pan.moved) {
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return
        pan.moved = true
        setPanning(true)
      }
      event.currentTarget.scrollLeft = pan.startLeft - dx
      event.currentTarget.scrollTop = pan.startTop - dy
      return
    }
    const deckDrag = deckDragRef.current
    if (deckDrag) {
      if (deckDrag.pointerId !== event.pointerId) return
      if (!deckDrag.moved) {
        if (Math.hypot(event.clientX - deckDrag.startClientX, event.clientY - deckDrag.startClientY) < DRAG_THRESHOLD_PX) return
        deckDrag.moved = true
        setDraggingDeck(deckDrag.deck)
      }
      deckDrag.clientX = event.clientX
      deckDrag.clientY = event.clientY
      previewDeckDrag(deckDrag)
      return
    }
    const drag = dragRef.current
    if (!drag) {
      if (event.pointerType !== 'touch') reportHover(itemElementOf(event.target))
      return
    }
    if (drag.pointerId !== event.pointerId) return
    if (!drag.moved) {
      if (Math.hypot(event.clientX - drag.startClientX, event.clientY - drag.startClientY) < DRAG_THRESHOLD_PX) return
      drag.moved = true
      setDraggingGuid(drag.guid)
    }
    drag.clientX = event.clientX
    drag.clientY = event.clientY
    previewDrag(drag)
  }, [previewDeckDrag, previewDrag, reportHover])

  // 拖着商品 / 层板停在画布边缘：每帧滚一点，落点按滚动后的画面重算
  useFrameLoop(draggingGuid !== null || draggingDeck !== null, () => {
    const drag = dragRef.current
    if (drag && edgeScroll(drag.clientX, drag.clientY)) previewDrag(drag)
    const deckDrag = deckDragRef.current
    if (deckDrag && edgeScroll(deckDrag.clientX, deckDrag.clientY)) previewDeckDrag(deckDrag)
  })

  const handlePointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const pan = panRef.current
    if (pan && pan.pointerId === event.pointerId) {
      panRef.current = null
      setPanning(false)
      if (pan.moved || pan.byKey) return
      latest.current.onSelect(itemGuidOf(pan.item))
      if (event.pointerType === 'touch') reportHover(pan.item)
      return
    }
    const deckDrag = deckDragRef.current
    if (deckDrag) {
      if (deckDrag.pointerId !== event.pointerId) return
      const current = latest.current
      // 用抬起那一刻的指针重新算一次目标行与结果，不依赖上一次 move 的状态
      const point = deckDrag.moved && current.ctx ? clientToShelfPoint(event.clientX, event.clientY) : null
      const to: DeckRef | null = point && current.ctx ? { bayIndex: deckDrag.deck.bayIndex, holeRow: deckRowAt(current.ctx.shelf, point.yMm - deckDrag.grabDyMm, deckDrag.deck.holeRow) } : null
      const move = to && current.ctx ? planDeckMove(current.ctx, current.items, deckDrag.deck, to) : null
      finishDrag()
      if (!to || !move || move.kind === 'noop') return
      // 拖动时移过去会多出冲突就整次拒绝（层板回到原位）；想硬放可以用方向键或右栏改行，放下后标红
      if (move.kind === 'move' && move.ok) current.onMoveDeck?.(deckDrag.deck, to, move)
      else current.onRejectDeckMove?.(move.kind === 'occupied' ? 'occupied' : 'blocked', to)
      return
    }
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const current = latest.current
    const item = current.items.find((candidate) => candidate.guid === drag.guid)
    // 用抬起那一刻的指针重新算一次落点与重排，不依赖上一次 move 的状态
    let hint: DropHint | null = null
    let plan: ArrangePlan = NO_PLAN
    if (drag.moved && current.ctx && item) {
      const point = clientToShelfPoint(event.clientX, event.clientY)
      if (point) {
        hint = buildDropHint(
          current.ctx,
          current.placed,
          { xMm: point.xMm - drag.grabDxMm, yMm: point.yMm - drag.grabDyMm },
          { productCode: item.productCode, hookModelGuid: item.hookModelGuid, perHookQty: item.perHookQty, itemType: item.itemType },
          item.guid,
        )
        // 自由吸附：层板商品放下去会出冲突也照放（之后标红），和挂钩商品的自由吸附一个意思
        if (hint) plan = planDragArrange({ ctx: current.ctx, items: current.items, hint, dragged: item, isNew: false, force: current.snapMode === 'free' })
      }
    }
    finishDrag()
    if (!hint || !item) return
    // 压住了别的商品：对调 / 插入（或放不下时整次拒绝）；没压住才按原来的普通移动处理。层板商品一律走插入，不会落到普通移动
    if (plan.kind === 'noop') return
    if (plan.kind === 'swap' || plan.kind === 'insert') {
      current.onArrange?.(plan, item.guid)
      return
    }
    if (plan.kind === 'reject') {
      current.onRejectArrange?.(plan)
      return
    }
    const unchanged = hint.bayIndex === item.bayIndex && hint.holeCol === item.holeCol && hint.holeRow === item.holeRow
    if (unchanged) return
    // 严格吸附：不可放就回弹（条目没动）；「自由」模式放到最近孔位，冲突之后标红
    if (hint.ok || current.snapMode === 'free') current.onMoveItem(item.guid, { bayIndex: hint.bayIndex, holeCol: hint.holeCol, holeRow: hint.holeRow })
    else current.onRejectMove(hint)
  }, [clientToShelfPoint, finishDrag, reportHover])

  // Esc 取消正在进行的拖动（商品或层板）
  useEffect(() => {
    if (!draggingGuid && !draggingDeck) return undefined
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') finishDrag()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [draggingDeck, draggingGuid, finishDrag])

  // Tab / Shift+Tab：在画布里依次选中条目，到头后放行默认的焦点移动
  const handleKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey || event.target !== event.currentTarget) return
    if (latest.current.onTabSelect(event.shiftKey ? -1 : 1)) event.preventDefault()
  }, [])

  // ---- 渲染 ----
  const hint = externalHint ?? dragPreview?.hint ?? null
  const plan: ArrangePlan = externalHint ? externalPlan ?? NO_PLAN : dragPreview?.plan ?? NO_PLAN
  const hintFill = hint ? productColor(hint.productCode) : '#fff'
  // 对调 / 插入预览：被挪动的商品原位置淡化，新位置画虚线框；插入点画竖线
  const arrangeBoxes = useMemo(() => (ctx ? arrangePreviewBoxes(ctx, items, plan) : []), [ctx, items, plan])
  const fadedGuids = useMemo(() => arrangeFadedGuids(plan), [plan])
  // 层板商品的虚影本身就画在最终位置上（挨着左边那件），不用再画「插到这里」的竖线
  const insertLine = (plan.kind === 'insert' || plan.kind === 'reject') && !plan.onDeck ? plan.line : null
  // 各层板上摆了几个商品（悬浮提示用）；拖动层板时，摆在它上面的商品一起淡化（松手后它们跟着层板走）
  const deckCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const item of items) {
      if (isDeckItem(item)) counts.set(deckKeyOf(item), (counts.get(deckKeyOf(item)) ?? 0) + 1)
    }
    return counts
  }, [items])
  const deckFadedGuids = useMemo(() => new Set(draggingDeck ? deckRowItems(items, draggingDeck).map((item) => item.guid) : []), [draggingDeck, items])
  const draggingSurface = ctx && draggingDeck ? deckSurfaceOf(ctx, draggingDeck) : null

  // 商品图：按方块在屏幕上的尺寸取缩略图档位；太小、没有图、加载失败都退回色块
  const devicePixelRatio = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
  const pictureOf = (view: ItemView): ItemPicture | null => {
    if (!showImages || view.missing || !metrics) return null
    const display = displayImages?.get(view.item.productCode)
    const raw = display ? display.url : specs[view.item.productCode]?.productImage?.trim()
    if (!raw) return null
    const box = packageRect(view, metrics)
    // 平放的是一条又宽又矮的色带，看的是颜色：按宽判断够不够大（按高的话缩小一点整架就都退回色块了）
    if ((view.flat ? box.width : box.height) < CANVAS_IMAGE_MIN_PX) return null
    if (display?.crop) {
      const size = croppedPixelSize(display.crop)
      // 平放的图压扁铺满整条：要的就是整条的宽
      const shownWidth = view.flat ? box.width : placeInPackage(size.width, size.height, box).width
      const widthPx = inView.has(view.item.guid) ? shownWidth * Math.max(1, devicePixelRatio) : 0
      const source = cropImageSource(raw, display.crop, widthPx, display.version)
      if (!failedImages.has(source.href)) return { ...source, crop: display.crop }
    }
    const href = toProductThumbnailUrl(raw, canvasImageTier(Math.max(box.height, box.width), devicePixelRatio), display?.version ?? undefined)
    return href && !failedImages.has(href) ? { href, whole: false, crop: null } : null
  }
  const selectedEntry = selectedGuid ? placed.find((entry) => entry.item.guid === selectedGuid) : undefined
  // 工具条里多放了按钮（floatExtra）就不是原来的宽度了：画出来以后量一下，按量到的宽度居中、不超出画布。没多放时一直是 0，位置照旧
  const floatRef = useRef<HTMLDivElement | null>(null)
  const [floatWidth, setFloatWidth] = useState(0)
  useBeforePaint(() => {
    setFloatWidth(props.floatExtra ? floatRef.current?.offsetWidth ?? 0 : 0)
  })
  const toolbar = useMemo(() => {
    if (!selectedEntry?.geometry || !ctx || !metrics) return null
    const cx = metrics.ox + (bayBoardOriginX(ctx.shelf, selectedEntry.item.bayIndex) + selectedEntry.geometry.centerX) * metrics.scale
    const top = metrics.oy + selectedEntry.geometry.top * metrics.scale
    // 只有复制、均分、删除三个按钮时按 180 px 宽算
    const width = floatWidth || 180
    return { left: Math.max(4, Math.min(metrics.width - width - 10, cx - width / 2)), top: Math.max(2, top - 52) }
  }, [ctx, floatWidth, metrics, selectedEntry])
  const cursorClass = panning ? ' is-panning' : spaceHeld || readOnly ? ' is-pannable' : ''

  return (
    <div
      ref={scrollRef}
      className={`planogram-designer-canvas-scroll${cursorClass}`}
      tabIndex={0}
      role="group"
      aria-label={labels.group}
      onKeyDown={handleKeyDown}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={finishDrag}
      // 滚动、平移时画面在指针下面移动，pointermove 不一定会来：靠 over / leave / scroll 补上
      onPointerOver={onHoverItem ? (event) => event.pointerType !== 'touch' && !panRef.current && reportHover(itemElementOf(event.target)) : undefined}
      onPointerLeave={onHoverItem ? (event) => event.pointerType !== 'touch' && reportHover(null) : undefined}
      onScroll={onHoverItem ? clearHover : undefined}
    >
      {ctx && metrics ? (
        <div className="planogram-designer-canvas-inner" style={{ width: metrics.width, height: metrics.height }}>
          <svg
            ref={svgRef}
            className="planogram-designer-svg"
            width={metrics.width}
            height={metrics.height}
            viewBox={`0 0 ${metrics.width} ${metrics.height}`}
          >
            <ShelfLayer shelf={ctx.shelf} bayCount={ctx.bayCount} m={metrics} showHoles={showHoles} showRulers={showRulers} labels={labels} growHoles showTitles={!plain || ctx.bayCount > 1} />
            {realistic ? (
              <defs>
                {/* 挂着的商品投在背板上的影子，按毫米算，跟着缩放变大小 */}
                <filter id={shadowId} x="-20%" y="-10%" width="140%" height="125%">
                  <feDropShadow dx="0" dy={2 * metrics.scale} stdDeviation={2.2 * metrics.scale} floodColor="#000" floodOpacity="0.22" />
                </filter>
              </defs>
            ) : null}
            <DeckLayer
              ctx={ctx}
              m={metrics}
              counts={deckCounts}
              selected={selectedDeck}
              dragging={draggingDeck}
              title={plain ? undefined : labels.deckTitle}
              onPointerDown={readOnly || !onSelectDeck ? undefined : handleDeckPointerDown}
            />
            <g>
              {ordered.map((view) => {
                const picture = pictureOf(view)
                const tag = tagDisplays?.get(view.item.productCode)
                const rank = salesRanks?.get(view.item.productCode)
                return (
                  <ItemShape
                    key={view.item.guid}
                    view={view}
                    selected={view.item.guid === selectedGuid}
                    dragging={view.item.guid === draggingGuid || fadedGuids.has(view.item.guid) || deckFadedGuids.has(view.item.guid)}
                    m={metrics}
                    showTags={showTags}
                    labels={labels}
                    onPointerDown={handleItemPointerDown}
                    image={picture?.href}
                    imageWhole={picture?.whole}
                    imageCrop={picture?.crop}
                    onImageError={handleImageError}
                    showCode={showCodes}
                    shadow={realistic ? `url(#${shadowId})` : undefined}
                    plain={plain}
                    tagText={tag?.text}
                    tagTone={tag?.tone}
                    // 排名的说明和价签的说明拼成一句：都是字符串，值没变就不会让这个商品重画
                    tagNote={rank ? [tag?.note, rank.note].filter(Boolean).join(' | ') : tag?.note}
                    rankTier={rank?.tier}
                  />
                )
              })}
            </g>
            {selectedView ? <SelectionOverlay view={selectedView} m={metrics} plain={plain} /> : null}
            {previewBoxes && previewBoxes.length > 0 ? <PreviewBoxesLayer boxes={previewBoxes} ctx={ctx} m={metrics} /> : null}
            {hint && arrangeBoxes.length > 0 ? <PreviewBoxesLayer boxes={arrangeBoxes} ctx={ctx} m={metrics} /> : null}
            {hint && insertLine ? <InsertLineLayer line={insertLine} ctx={ctx} m={metrics} ok={plan.kind === 'insert'} /> : null}
            {hint ? <HintLayer hint={hint} text={describeHint(hint, plan)} ctx={ctx} m={metrics} showRulers={showRulers} fill={hintFill} canvasWidth={metrics.width} /> : null}
            {draggingSurface && deckPreview && deckPreview.state !== 'same' ? (
              <DeckGhostLayer
                to={deckPreview.to}
                thicknessMm={draggingSurface.bottom - draggingSurface.top}
                ok={deckPreview.state === 'ok'}
                text={describeDeckMove ? describeDeckMove(deckPreview.to, deckPreview.state) : null}
                xMm={deckPreview.xMm}
                ctx={ctx}
                m={metrics}
                showRulers={showRulers}
                canvasWidth={metrics.width}
              />
            ) : null}
          </svg>
          {/* 拖动中（画布内拖动或从商品库拖入）不显示浮动工具条，免得盖住落点提示 */}
          {toolbar && !readOnly && !draggingGuid && !externalHint ? (
            <div ref={floatRef} className="planogram-designer-float" style={{ left: toolbar.left, top: toolbar.top }} role="toolbar" aria-label={labels.float.aria}>
              {props.floatExtra}
              <button type="button" onClick={onCopyRight}><CopyOutlined aria-hidden="true" /> {labels.float.copyRight}</button>
              {/* 整行均分是按孔位排的，只对挂着的商品有意义；摆在层板上的本来就是挨着排的 */}
              {selectedEntry && isDeckPlaced(selectedEntry) ? null : <button type="button" onClick={onDistribute}><ColumnWidthOutlined aria-hidden="true" /> {labels.float.distribute}</button>}
              <button type="button" className="is-danger" onClick={onRemove} aria-label={labels.float.remove} title={labels.float.remove}><DeleteOutlined aria-hidden="true" /></button>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="planogram-designer-canvas-empty">{emptyText}</div>
      )}
    </div>
  )
})

export default BoardCanvas

// ---------------------------------------------------------------------------
// 打印（PDF）版面图：同一套 ShelfLayer / buildItemViews / ItemShape，只是换成打印模式
// ---------------------------------------------------------------------------

export interface BoardPrintProps {
  ctx: LayoutContext
  items: readonly DesignerItem[]
  specs: Readonly<Record<string, ProductSpecListItemDto>>
  /** 打印标红用：只要条目有冲突，就和设计器一样画红框 / 红色徽标。 */
  conflictsByGuid: ReadonlyMap<string, DisplayConflict[]>
  /** 条目 guid → 清单序号（节 → 行 → 列排序后的 1..N，与执行清单行号一致）。 */
  numbers: ReadonlyMap<string, number>
  /** 本页画第 bayFrom..bayTo 节。 */
  bayFrom: number
  bayTo: number
  /** 1 mm 对应的像素数（由导出页按纸张 / 比例算出）。 */
  scale: number
  options: BoardPrintOptions
  /** 商品编码 → 已加载好的实拍图（地址是 data URL）；没有的商品回退成白底。 */
  images: ReadonlyMap<string, ItemPicture>
  lang: PrintLang
  nameOf: BuildItemViewsArgs['nameOf']
  labels: BoardPrintLabels
  /** 内部行号（自板顶）→ 显示行号（货架型号的「行号起算」可能是自底板）。 */
  rowLabel: (row: number) => number
}

/** 打印版面图 SVG：白底、孔位列 / 行号、序号气泡、价签价格、可选实拍图；冲突标红保留，选中手柄 / 浮动工具条 / 交互全部没有。 */
export function BoardPrintSvg(props: BoardPrintProps) {
  const { ctx, items, specs, conflictsByGuid, numbers, bayFrom, bayTo, scale, options, images, lang, nameOf, labels, rowLabel } = props
  const lastBay = Math.min(ctx.bayCount, bayTo)
  const visibleBays = Math.max(1, lastBay - bayFrom + 1)
  const metrics = printMetrics(ctx.shelf, visibleBays, scale)
  // 条目按「整个货架」的坐标算，所以条目的 ox 要整体左移到本页第一节的起点（ShelfLayer 的 ox 本来就是第一节左缘）
  const itemMetrics: CanvasMetrics = { ...metrics, ox: metrics.ox - (bayFrom - 1) * ctx.shelf.bayWidthMm * scale }
  const pageItems = useMemo(() => items.filter((item) => item.bayIndex >= bayFrom && item.bayIndex <= lastBay), [bayFrom, items, lastBay])
  const views = useMemo(
    () => buildItemViews({ ctx, items: pageItems, specs, conflictsByGuid, conflictText: () => '', nameOf }),
    [conflictsByGuid, ctx, nameOf, pageItems, specs],
  )
  const ordered = useMemo(() => printOrder(views), [views])
  const gaps = useMemo(() => leftGaps(views, 14 / scale), [scale, views])
  return (
    <svg
      className="planogram-pdf-board-svg"
      width={metrics.width}
      height={metrics.height}
      viewBox={`0 0 ${metrics.width} ${metrics.height}`}
      xmlns="http://www.w3.org/2000/svg"
      // 截图时 SVG 被序列化成独立图片，页面 CSS 不会跟进去：字体与文字色必须写在 SVG 自身
      fontFamily={PRINT_FONT_FAMILY}
    >
      <ShelfLayer
        shelf={ctx.shelf}
        bayCount={ctx.bayCount}
        bayFrom={bayFrom}
        bayTo={lastBay}
        m={metrics}
        showHoles
        showRulers
        labels={labels}
        printCoords={options.coords ? { rowLabel } : undefined}
      />
      {/* 层板：和条目一样按整个货架的坐标画，只画本页这几节 */}
      <DeckLayer ctx={ctx} m={itemMetrics} bayFrom={bayFrom} bayTo={lastBay} print />
      <PrintItems
        m={itemMetrics}
        entries={ordered.map((view) => ({
          view,
          print: {
            number: options.bubbles ? numbers.get(view.item.guid) ?? null : null,
            leftGapMm: gaps.get(view.item.guid) ?? Infinity,
            showPrice: options.prices,
            image: images.get(view.item.productCode) ?? null,
            lang,
          },
        }))}
      />
    </svg>
  )
}

const noopPointerDown = () => undefined
const PRINT_ITEM_LABELS: Pick<BoardCanvasLabels, 'itemTitle' | 'specChanged'> = { itemTitle: () => '', specChanged: '' }

/**
 * 打印版的一批商品：和画布同一套画法，没有任何交互。
 * 序号圆点等商品都画完再画：排得紧时，下一排的挂钩孔正好落在上一排商品的底边上，跟着商品一起画会被孔盖住。
 */
export function PrintItems({ entries, m }: { entries: ReadonlyArray<{ view: ItemView; print: ItemPrintOptions }>; m: CanvasMetrics }) {
  return (
    <>
      {entries.map(({ view, print }) => (
        <ItemShape key={view.item.guid} view={view} selected={false} dragging={false} m={m} showTags labels={PRINT_ITEM_LABELS} onPointerDown={noopPointerDown} print={print} />
      ))}
      {entries.map(({ view, print }) => {
        const bubble = bubbleOf(view, m, print)
        return bubble ? <NumberBubble key={view.item.guid} {...bubble} /> : null
      })}
    </>
  )
}

/** 打印的先后：没有冲突的先画，有冲突的后画，红框才不会被旁边的商品盖住（与设计器一致）。 */
export function printOrder(views: readonly ItemView[]): ItemView[] {
  const rank = (view: ItemView) => (view.hasError || view.hasWarn ? 1 : 0)
  return [...views].sort((a, b) => rank(a) - rank(b))
}

/** 打印字体栈（设计稿 plano.js 同一串）：覆盖 macOS / Windows / Linux 的中文无衬线字体。 */
export const PRINT_FONT_FAMILY = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", Roboto, "Helvetica Neue", Arial, "Microsoft YaHei", sans-serif'
