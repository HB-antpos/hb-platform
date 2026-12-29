import { useMemo } from 'react'
import {
  buildItemViews,
  DeckLayer,
  leftGaps,
  packageRect,
  PrintItems,
  PRINT_FONT_FAMILY,
  printOrder,
  ShelfLayer,
  type CanvasMetrics,
  type ItemView,
  type PrintLang,
} from '../Designer/BoardCanvas'
import type { ItemPicture } from '../displayImage/displayImage'
import PackageImage from '../displayImage/PackageImage'
import { bayBoardOriginX, type LayoutContext } from '../engine/geometry'
import { holeCenter } from '../engine/holeGrid'
import { inWindowBays, itemExtents, type CloseupWindow, type ItemExtent } from './closeupLayout'
import { CLOSEUP_BAY_TITLE, CLOSEUP_COL_GUTTER, CLOSEUP_ROW_GUTTER, OVERVIEW_TITLE_HEIGHT, printNameFor, type OverviewLayout, type PdfModel } from './sheetLogic'

/**
 * 放大图、整架图和页头小定位图的画法。
 * 货架、层板、商品都用画布的同一套图层，这里只决定画哪一块、放多大；孔位换算用 engine 里的公式。
 * 截图时每个 <svg> 会变成一张独立图片，页面样式跟不进去，字体和颜色都写在图形自己身上。
 */

const BLUE = '#1677ff'

/** 整份方案的条目视图（位置、价签、名称、冲突）；名称按导出语言取。 */
export function printViews(model: PdfModel, lang: PrintLang): ItemView[] {
  return buildItemViews({
    ctx: model.ctx,
    items: model.items,
    specs: model.specs,
    conflictsByGuid: model.conflictsByGuid,
    conflictText: () => '',
    nameOf: (info, code) => printNameFor(info, code, lang),
  })
}

/** 每件商品画出来占的范围：分页要用（planPdfPages）。和导出语言无关。 */
export function closeupExtents(model: PdfModel): ItemExtent[] {
  return itemExtents(printViews(model, 'zh'))
}

// ---------------------------------------------------------------------------
// 放大图
// ---------------------------------------------------------------------------

interface CloseupSvgProps {
  ctx: LayoutContext
  /** 整份方案的条目视图（printViews）。 */
  views: readonly ItemView[]
  window: CloseupWindow
  scale: number
  /** 条目 guid → 清单序号；null = 不画序号。 */
  numbers: ReadonlyMap<string, number> | null
  prices: boolean
  /** 四边写孔位的列号、行号；null = 不写。 */
  rowLabel: ((row: number) => number) | null
  images: ReadonlyMap<string, ItemPicture>
  lang: PrintLang
  baseLabel: string
  /** 几节并排时写在每一节上面的字。 */
  bayLabel: (bay: number) => string
}

const isSideBySide = (view: CloseupWindow) => view.bayTo > view.bayFrom

/** 放大图的外框尺寸（px），含孔位号的边栏和几节并排时的节号。 */
export function closeupSize(view: CloseupWindow, scale: number, coords: boolean): { width: number; height: number } {
  return {
    width: (view.right - view.left) * scale + (coords ? CLOSEUP_ROW_GUTTER : 0),
    height: (view.bottom - view.top) * scale + (coords ? CLOSEUP_COL_GUTTER : 0) + (isSideBySide(view) ? CLOSEUP_BAY_TITLE : 0),
  }
}

/** 窗口里露出来的孔行（内部行号，自板顶 1 起）：页头写「行 a—b」、左边写行号都用它。 */
export function visibleHoleRows(shelf: LayoutContext['shelf'], view: CloseupWindow): number[] {
  return Array.from({ length: shelf.holeRows }, (_, index) => index + 1).filter((row) => {
    const { y } = holeCenter(shelf, 1, row)
    return y >= view.top && y <= view.bottom
  })
}

/** 孔位号：孔距够大就每个孔都写，太密就每 5 个写一个。 */
const labelStep = (pitchPx: number) => (pitchPx >= 14 ? 1 : 5)

/** 只画货架上的一块（一个窗口）；属于别的页、只是露出一部分的商品画淡，不标序号。 */
export function CloseupSvg({ ctx, views, window: view, scale, numbers, prices, rowLabel, images, lang, baseLabel, bayLabel }: CloseupSvgProps) {
  const { shelf } = ctx
  const width = (view.right - view.left) * scale
  const height = (view.bottom - view.top) * scale
  const left = rowLabel ? CLOSEUP_ROW_GUTTER : 0
  const top = (rowLabel ? CLOSEUP_COL_GUTTER : 0) + (isSideBySide(view) ? CLOSEUP_BAY_TITLE : 0)
  // 商品和层板按整个货架的坐标画；货架本体（ShelfLayer）的 ox 是第一节的左缘
  const metrics: CanvasMetrics = { scale, ox: -view.left * scale, oy: -view.top * scale, width, height }
  const shelfMetrics: CanvasMetrics = { ...metrics, ox: ((view.bayFrom - 1) * shelf.bayWidthMm - view.left) * scale }
  const inBays = useMemo(() => views.filter((entry) => inWindowBays(view, entry.item.bayIndex)), [view, views])
  const gaps = useMemo(() => leftGaps(inBays, 16 / scale), [inBays, scale])
  const shown = useMemo(() => {
    const own = printOrder(inBays.filter((entry) => view.guids.has(entry.item.guid)))
    const others = inBays.filter((entry) => !view.guids.has(entry.item.guid) && entry.geometry.bottom > view.top && entry.geometry.top < view.bottom)
    // 别的页的商品先画，压在下面
    return [...others, ...own]
  }, [inBays, view])

  const bays = Array.from({ length: view.bayTo - view.bayFrom + 1 }, (_, index) => view.bayFrom + index)
  const colStep = labelStep(shelf.holePitchXMm * scale)
  const rowStep = labelStep(shelf.holePitchYMm * scale)
  const cols = rowLabel
    ? bays.flatMap((bay) =>
        Array.from({ length: shelf.holeCols }, (_, index) => index + 1)
          .filter((col) => (col - 1) % colStep === 0)
          .map((col) => ({ bay, col, x: (bayBoardOriginX(shelf, bay) + holeCenter(shelf, col, 1).x - view.left) * scale }))
          .filter(({ x }) => x >= 4 && x <= width - 4),
      )
    : []
  const rows = rowLabel
    ? visibleHoleRows(shelf, view)
        .map((row) => ({ label: rowLabel(row), y: (holeCenter(shelf, 1, row).y - view.top) * scale }))
        .filter(({ label }) => (label - 1) % rowStep === 0)
    : []
  // 说明写在底板正中（ShelfLayer）：只截到底板上沿一条时整句不写，免得露出半截字
  const showBaseLabel = (shelf.totalHeightMm - shelf.baseTopHeightMm / 2 - view.top) * scale + 8 <= height

  return (
    <svg
      className="planogram-pdf-board-svg"
      width={left + width + 1}
      height={top + height + 1}
      viewBox={`0 0 ${left + width + 1} ${top + height + 1}`}
      xmlns="http://www.w3.org/2000/svg"
      fontFamily={PRINT_FONT_FAMILY}
    >
      {isSideBySide(view)
        ? bays.map((bay) => {
            const from = Math.max(view.left, (bay - 1) * shelf.bayWidthMm)
            const to = Math.min(view.right, bay * shelf.bayWidthMm)
            return (
              <text key={bay} x={left + ((from + to) / 2 - view.left) * scale} y={11} fontSize={11} fontWeight={600} textAnchor="middle" fill="rgba(0,0,0,.75)">
                {bayLabel(bay)}
              </text>
            )
          })
        : null}
      <g aria-hidden="true" fontSize={8} fill={BLUE}>
        {cols.map(({ bay, col, x }) => <text key={`c${bay}-${col}`} x={left + x} y={top - 4} textAnchor="middle">{col}</text>)}
        {/* 最后一行正好贴着下边时往上挪一点，行号才写得全 */}
        {rows.map(({ label, y }) => <text key={`r${label}`} x={left - 5} y={top + Math.min(y + 2.8, height)} textAnchor="end">{label}</text>)}
      </g>
      <svg x={left} y={top} width={width} height={height} viewBox={`0 0 ${width} ${height}`} overflow="hidden">
        <ShelfLayer
          shelf={shelf}
          bayCount={ctx.bayCount}
          bayFrom={view.bayFrom}
          bayTo={view.bayTo}
          m={shelfMetrics}
          showHoles
          showRulers={false}
          showTitles={false}
          labels={{ bayTitle: () => '', base: showBaseLabel ? baseLabel : '' }}
        />
        <DeckLayer ctx={ctx} m={metrics} bayFrom={view.bayFrom} bayTo={view.bayTo} print />
        <PrintItems
          m={metrics}
          entries={shown.map((entry) => {
            const own = view.guids.has(entry.item.guid)
            return {
              view: entry,
              print: {
                number: own ? numbers?.get(entry.item.guid) ?? null : null,
                leftGapMm: gaps.get(entry.item.guid) ?? Infinity,
                showPrice: prices,
                image: images.get(entry.item.productCode) ?? null,
                lang,
                faded: !own,
              },
            }
          })}
        />
      </svg>
      <rect x={left + 0.5} y={top + 0.5} width={width} height={height} fill="none" stroke="#bfbfbf" />
    </svg>
  )
}

// ---------------------------------------------------------------------------
// 整架图
// ---------------------------------------------------------------------------

interface OverviewSvgProps {
  ctx: LayoutContext
  views: readonly ItemView[]
  layout: OverviewLayout
  /** 每张放大图画的是哪一块，和写在框上的字（第几页）。 */
  frames: ReadonlyArray<{ window: CloseupWindow; label: string }>
  /** 小图就够：整架缩得很小，几百张大图塞进一个 SVG 会截不出来。 */
  images: ReadonlyMap<string, ItemPicture>
  bayLabel: (bay: number) => string
}

/** 整个货架，节数多时分成几排：只画商品照片和层板，用蓝框标出每张放大图画的是哪一块。 */
export function OverviewSvg({ ctx, views, layout, frames, images, bayLabel }: OverviewSvgProps) {
  const { shelf, bayCount } = ctx
  const { scale, width, height, baysPerRow, rowHeight } = layout
  const bayWidth = shelf.bayWidthMm * scale
  return (
    <svg
      className="planogram-pdf-board-svg"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      xmlns="http://www.w3.org/2000/svg"
      fontFamily={PRINT_FONT_FAMILY}
    >
      {Array.from({ length: Math.ceil(bayCount / baysPerRow) }, (_, row) => {
        const from = row * baysPerRow + 1
        const to = Math.min(bayCount, from + baysPerRow - 1)
        const inRow = (bay: number) => bay >= from && bay <= to
        const shelfMetrics: CanvasMetrics = { scale, ox: 1, oy: row * rowHeight + OVERVIEW_TITLE_HEIGHT + 1, width, height }
        // 商品、层板、蓝框按整个货架的坐标算，要左移到这一排第一节的起点
        const metrics: CanvasMetrics = { ...shelfMetrics, ox: 1 - (from - 1) * bayWidth }
        return (
          <g key={from}>
            {Array.from({ length: to - from + 1 }, (_, index) => from + index).map((bay) => (
              <text key={bay} x={metrics.ox + (bay - 0.5) * bayWidth} y={metrics.oy - 6} fontSize={11} fontWeight={600} textAnchor="middle" fill="rgba(0,0,0,.75)">
                {bayLabel(bay)}
              </text>
            ))}
            <ShelfLayer shelf={shelf} bayCount={bayCount} bayFrom={from} bayTo={to} m={shelfMetrics} showHoles={false} showRulers={false} showTitles={false} labels={{ bayTitle: () => '', base: '' }} />
            <DeckLayer ctx={ctx} m={metrics} bayFrom={from} bayTo={to} print />
            {views.filter((view) => inRow(view.item.bayIndex)).map((view) => {
              const box = packageRect(view, metrics)
              const picture = images.get(view.item.productCode)
              return (
                <g key={view.item.guid}>
                  {picture?.crop ? <PackageImage href={picture.href} whole={picture.whole} crop={picture.crop} box={box} stretch={view.flat} /> : null}
                  <rect {...box} fill={picture?.crop ? 'none' : picture ? '#fff' : '#e5e7eb'} stroke={view.hasError ? '#ff4d4f' : '#bfbfbf'} strokeWidth={view.hasError ? 1.2 : 0.5} />
                  {picture && !picture.crop ? <image href={picture.href} {...box} preserveAspectRatio={view.flat ? 'none' : 'xMidYMid meet'} /> : null}
                </g>
              )
            })}
            {frames.filter(({ window: view }) => view.bayFrom <= to && view.bayTo >= from).map(({ window: view, label }) => {
              // 并排的几节可能正好在这里换排：每一排只框自己那几节
              const frameLeft = view.bayFrom < from ? (from - 1) * shelf.bayWidthMm : view.left
              const frameRight = view.bayTo > to ? to * shelf.bayWidthMm : view.right
              const x = metrics.ox + frameLeft * scale
              const y = metrics.oy + view.top * scale
              const labelWidth = [...label].length * 7 + 10
              return (
                <g key={label}>
                  <rect x={x + 1} y={y + 1} width={(frameRight - frameLeft) * scale - 2} height={(view.bottom - view.top) * scale - 2} fill="none" stroke={BLUE} strokeWidth={1.6} />
                  <rect x={x + 1} y={y + 1} width={labelWidth} height={14} fill={BLUE} />
                  <text x={x + 1 + labelWidth / 2} y={y + 11.5} fontSize={9.5} fontWeight={600} textAnchor="middle" fill="#fff">{label}</text>
                </g>
              )
            })}
          </g>
        )
      })}
    </svg>
  )
}

// ---------------------------------------------------------------------------
// 页头的小定位图
// ---------------------------------------------------------------------------

/** 页头里能用的高度；节数很多时按宽度缩。 */
const LOCATOR_HEIGHT = 46

export function locatorSize(ctx: Pick<LayoutContext, 'shelf' | 'bayCount'>, maxWidth: number): { width: number; height: number; scale: number } {
  const total = ctx.shelf.bayWidthMm * ctx.bayCount
  const scale = Math.min((LOCATOR_HEIGHT - 1) / ctx.shelf.totalHeightMm, (maxWidth - 1) / total)
  return { width: total * scale + 1, height: ctx.shelf.totalHeightMm * scale + 1, scale }
}

/** 这一页画的是整个货架的哪一块：灰块是商品，蓝框是这一页。 */
export function LocatorSvg({ ctx, views, window: view, maxWidth }: { ctx: LayoutContext; views: readonly ItemView[]; window: CloseupWindow; maxWidth: number }) {
  const { shelf, bayCount } = ctx
  const { width, height, scale } = locatorSize(ctx, maxWidth)
  const metrics: CanvasMetrics = { scale, ox: 0.5, oy: 0.5, width, height }
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} xmlns="http://www.w3.org/2000/svg">
      {Array.from({ length: bayCount }, (_, bay) => (
        <rect key={bay} x={0.5 + bay * shelf.bayWidthMm * scale} y={0.5} width={shelf.bayWidthMm * scale} height={height - 1} fill="#fff" stroke="#bfbfbf" strokeWidth={0.8} />
      ))}
      {views.map((entry) => <rect key={entry.item.guid} {...packageRect(entry, metrics)} fill="#c4c8cf" />)}
      <rect
        x={0.5 + view.left * scale}
        y={0.5 + view.top * scale}
        width={(view.right - view.left) * scale}
        height={(view.bottom - view.top) * scale}
        fill={BLUE}
        fillOpacity={0.18}
        stroke={BLUE}
        strokeWidth={1.4}
      />
    </svg>
  )
}
