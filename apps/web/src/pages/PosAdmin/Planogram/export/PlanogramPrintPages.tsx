import { useMemo, type ReactNode } from 'react'
import type { ProductSpecListItemDto } from '../../../../types/planogram'
import { BoardPrintSvg, PRINT_FONT_FAMILY, printTagContents, type BoardPrintLabels, type ItemView } from '../Designer/BoardCanvas'
import { estimateTextWidth } from '../Designer/designerLogic'
import type { ItemPicture } from '../displayImage/displayImage'
import { formatNumber } from '../planogramLogic'
import { closeupSize, CloseupSvg, LocatorSvg, locatorSize, OverviewSvg, printViews, visibleHoleRows } from './CloseupBoard'
import { inWindowBays } from './closeupLayout'
import {
  PAGE_MARGIN_TOP,
  PAGE_MARGIN_X,
  bottomPanelHeight,
  SIDE_GAP,
  FOOTER_BOTTOM,
  footerHeight,
  isNarrowFrame,
  PAGE_NO_BOTTOM,
  brandLine,
  CHECKLIST_COLUMN_LABEL_KEYS,
  CHECKLIST_PHOTO_SIZE,
  HEAD_GAP,
  HEAD_RIGHT_MAX,
  NARROW_CHECKLIST_MAX_WIDTH,
  buildHeaderInfo,
  checklistMetaLines,
  checklistSummaryTop,
  closeupMetaLines,
  closeupTop,
  codeCellFont,
  continuedNote,
  displayRowNumber,
  fitFootNotes,
  footerTop,
  formatMoney,
  formatMoneyTotal,
  groupTitle,
  hasDeckContent,
  headerMetaLang,
  fitHeadMeta,
  fitHeadTitle,
  fitSummaryNote,
  hookCellLines,
  legendExtraLines,
  makePdfText,
  overviewMetaLines,
  pageFrameOf,
  pdfContentKind,
  positionCellText,
  printNameFor,
  productCellLines,
  sheetTitle,
  surfaceCellLines,
  tagLegendKeys,
  type BoardPagePlan,
  type CellLines,
  type ChecklistColumnKey,
  type ChecklistEntry,
  type ChecklistPagePlan,
  type CloseupPagePlan,
  type HeadMeta,
  type OverviewPagePlan,
  type PdfModel,
  type PdfOptions,
  type PdfPageFrame,
  type PdfPagePlan,
  type PdfPlan,
  type PdfText,
  type PdfTranslate,
} from './sheetLogic'
import './sheetPages.css'

/**
 * 商品陈列图 PDF 页面 DOM（A3 / A4 分页，每页 `.planogram-pdf-page`）：弹窗预览与真正出图是同一份 DOM。
 * 版面图是 BoardCanvas 的打印模式（同一套几何）：默认是放大图（CloseupBoard.tsx），也可以整架画在一页上；
 * 执行清单是普通表格；所有文案按导出语言从 planogram.pdf.* 取，不写死。
 * 截图（html2canvas）发生在页面 CSS 之外的独立文档里，所以关键样式都在 sheetPages.css 的 .planogram-pdf-page 作用域内，SVG 的字体 / 颜色写在 SVG 自身。
 */

interface PrintPagesProps {
  model: PdfModel
  plan: PdfPlan
  options: PdfOptions
  /** 商品编码 → 已加载好的实拍图（没勾选实拍图或加载失败的商品不在里面）。 */
  images: ReadonlyMap<string, ItemPicture>
  /** 同一批图的小图，整架图和清单用；不传就用 images。 */
  thumbs?: ReadonlyMap<string, ItemPicture>
  translate: PdfTranslate
  /** 只渲染满足条件的页（弹窗缩略图只要第 1 页）；缺省 = 全部。 */
  pageFilter?: (page: PdfPagePlan) => boolean
  /** 画图的页整页放大几倍：截图倍数是固定的，想让照片更清楚只能把页面放大了截（纸张比例不变）。清单页不放大。 */
  zoom?: number
}

/** 文字块：单语一行；双语时第二行用小一号的灰色（用在图例 / 要点 / 列名）。 */
function TextLines({ lines, className }: { lines: string[]; className?: string }) {
  return (
    <>
      {lines.map((line, index) => (
        <div key={index} className={`${className ?? ''}${index > 0 ? ' is-secondary' : ''}`.trim() || undefined}>{line}</div>
      ))}
    </>
  )
}

function PageFrame({ plan, page, children, zoom = 1 }: { plan: PdfPlan; page: PdfPagePlan; children: ReactNode; zoom?: number }) {
  // 版面图页与清单页的逻辑尺寸可以不同（A4 的清单页按 A3 横向排版再缩小），但比例都等于所选纸张
  const { widthPx: width, heightPx: height } = pageFrameOf(plan.paper, page.kind)
  return (
    <section className="planogram-pdf-page" data-page-kind={page.kind} data-page-no={page.pageNo} style={{ width: width * zoom, height: height * zoom }}>
      {zoom === 1 ? children : <div style={{ position: 'relative', width, height, transform: `scale(${zoom})`, transformOrigin: '0 0' }}>{children}</div>}
    </section>
  )
}

function PageFooter({ left, text, model, page, plan }: { left: ReactNode; text: PdfText; model: PdfModel; page: PdfPagePlan; plan: PdfPlan }) {
  const { snapshot } = model.source
  const frame = pageFrameOf(plan.paper, page.kind)
  const pageNo = text.joined('planogram.pdf.page', { page: page.pageNo, total: plan.pageCount })
  return (
    <>
      {/* 说明占满整行；英文 / 双语文案更长，允许折行，中文版仍是单行 */}
      <div className={`pdfp-foot${text.lang === 'zh' ? '' : ' is-multiline'}`} style={{ left: PAGE_MARGIN_X, right: PAGE_MARGIN_X, bottom: FOOTER_BOTTOM, height: footerHeight(text.lang, frame) }}>
        {left}
      </div>
      <div className="pdfp-brand" style={{ left: PAGE_MARGIN_X, bottom: PAGE_NO_BOTTOM }}>
        {brandLine(text, snapshot.plan.name, snapshot.version, frame.widthPx - 2 * PAGE_MARGIN_X, pageNo)}
      </div>
      <div className="pdfp-pageno" style={{ right: PAGE_MARGIN_X, bottom: PAGE_NO_BOTTOM }}>{pageNo}</div>
    </>
  )
}

// ---------------------------------------------------------------------------
// 版面图页共用：校验行、页头右侧说明、图例 / 合计 / 要点
// ---------------------------------------------------------------------------

/** 校验行：有冲突写明数量（图上已标红），否则写「无越界 · 无重叠 · 间距」并注明是发布版还是保存版。 */
function validationText(model: PdfModel, text: PdfText): string {
  const { plan, version } = model.source.snapshot
  if (model.errorCount > 0) return text.joined('planogram.pdf.validation.conflicts', { count: model.errorCount })
  if (model.warnCount > 0) return text.joined('planogram.pdf.validation.warn', { count: model.warnCount })
  return text.joined(model.source.published ? 'planogram.pdf.validation.ok' : 'planogram.pdf.validation.okDraft', { gx: plan.gapXMm, gy: plan.gapYMm, version })
}

/** 整架画法的页头右侧：比例、孔距、编号从哪边数起。 */
function boardHeaderLines(model: PdfModel, ratio: number, text: PdfText, translate: PdfTranslate): string[] {
  const { plan, shelfModel: shelf } = model.source.snapshot
  const rowFrom = shelf.rowNumberingFrom === 2 ? 'planogram.pdf.rowFromBase' : 'planogram.pdf.rowFromTop'
  return [
    text.joined('planogram.pdf.scale', { ratio }),
    text.joined('planogram.pdf.pitch', { px: formatNumber(shelf.holePitchXMm), py: formatNumber(shelf.holePitchYMm), cols: shelf.holeCols, rows: shelf.holeRows }),
    // 「行号自板顶 / 自底板」是嵌进整句的文案片段：双语时两种语言各取各的
    text.joinedBy('planogram.pdf.numbering', (language) => ({ gx: plan.gapXMm, gy: plan.gapYMm, from: translate(language, rowFrom) })),
  ]
}

interface InfoPanelProps {
  model: PdfModel
  text: PdfText
  /** 价签和货号怎么看（tagLegendKeys）；null = 没有照片的整架画法，方格里写名称和货号。 */
  tagKeys: readonly string[] | null
  /** 图上有蓝框（整架图）。 */
  framed?: boolean
}

/** 图例 / 合计 / 上货要点。 */
function InfoPanel({ model, text, tagKeys, framed = false, bottom = false }: InfoPanelProps & { bottom?: boolean }) {
  // 方案里摆的是什么（只有挂钩商品 / 只有层板和底板上的商品 / 两种都有）：图例、合计、要点里和挂钩有关的文字据此取舍
  const kind = pdfContentKind(model)
  const hookCount = Math.max(0, model.stats.itemCount - model.deckItemCount)
  const productsLine =
    kind === 'hook'
      ? text.line('planogram.pdf.totals.products', { sku: model.stats.skuCount, hooks: model.stats.itemCount })
      : kind === 'deck'
        ? text.line('planogram.pdf.totals.productsDeckOnly', { sku: model.stats.skuCount, facings: model.deckItemCount })
        : text.line('planogram.pdf.totals.productsDecks', { sku: model.stats.skuCount, hooks: hookCount, facings: model.deckItemCount })
  const hook = model.mainHook
  const tagSize = { w: hook?.hasPriceTagArm ? formatNumber(hook.tagWidthMm) : '—', h: hook?.hasPriceTagArm ? formatNumber(hook.tagHeightMm) : '—' }
  return (
    <div className={`pdfp-panel${bottom ? ' is-bottom' : ''}`}>
      <section>
        <div className="pdfp-panel-title">{text.joined('planogram.pdf.legend.title')}</div>
        <div className="pdfp-legend-line">
          <span className="pdfp-badge">1</span>
          <span><TextLines lines={text.line('planogram.pdf.legend.number')} /></span>
        </div>
        {framed ? <TextLines lines={text.line('planogram.pdf.legend.frame')} /> : null}
        {/* 只有层板 / 底板上的商品时没有挂钩：版面图上没有孔点和价签架，这两行不写，位置让给「层板」 */}
        {kind === 'deck' || framed ? null : <TextLines lines={text.line('planogram.pdf.legend.holes')} />}
        {kind === 'deck' || tagKeys ? null : <TextLines lines={text.line('planogram.pdf.legend.tag', tagSize)} />}
        {hasDeckContent(model) ? <TextLines lines={text.line('planogram.pdf.legend.deck')} /> : null}
        {tagKeys ? (
          tagKeys.map((key) => <TextLines key={key} lines={text.line(key)} />)
        ) : (
          <TextLines lines={text.line(kind === 'deck' ? 'planogram.pdf.legend.boxDeck' : 'planogram.pdf.legend.box')} />
        )}
        {model.errorCount > 0 ? <TextLines lines={text.line('planogram.pdf.legend.conflict')} className="is-conflict" /> : null}
      </section>
      <section>
        <div className="pdfp-panel-title">{text.joined('planogram.pdf.totals.title')}</div>
        <TextLines lines={productsLine} />
        <TextLines lines={text.line(kind === 'hook' ? 'planogram.pdf.totals.units' : 'planogram.pdf.totals.unitsAll', { units: model.stats.unitCount, retail: formatMoneyTotal(model.stats.retailValue) })} />
        <TextLines lines={text.line('planogram.pdf.totals.fill', { fill: model.stats.fillPercent })} />
      </section>
      <section>
        <div className="pdfp-panel-title">{text.joined('planogram.pdf.tips.title')}</div>
        <TextLines lines={text.line(kind === 'deck' ? 'planogram.pdf.tips.t1Deck' : 'planogram.pdf.tips.t1')} />
        <TextLines lines={text.line(kind === 'deck' ? 'planogram.pdf.tips.t2Deck' : 'planogram.pdf.tips.t2')} />
      </section>
    </div>
  )
}

/** 放在版面图下方的说明栏：贴着页脚。 */
function BottomPanel({ frame, ...panel }: InfoPanelProps & { frame: PdfPageFrame }) {
  const { lang } = panel.text
  return (
    <div className="pdfp-panel-wrap is-bottom" style={{ left: PAGE_MARGIN_X, right: PAGE_MARGIN_X, bottom: frame.heightPx - footerTop(frame, lang) + 8, height: bottomPanelHeight(lang, legendExtraLines(panel.model)) }}>
      <InfoPanel {...panel} bottom />
    </div>
  )
}

function FootNotes({ notes }: { notes: readonly string[] }) {
  return <>{notes.map((note, index) => <span key={index} className="pdfp-foot-note">{note}</span>)}</>
}

interface DrawingPageProps<Page extends PdfPagePlan> extends PrintPagesProps {
  page: Page
  text: PdfText
  /** 整份方案的条目视图：放大图、整架图和小定位图共用。 */
  views: readonly ItemView[]
  /** 图例里说明价签和货号的那几句（tagLegendKeys）。 */
  tagKeys: readonly string[]
}

// ---------------------------------------------------------------------------
// 放大图页：只画有商品的部分，放到最大
// ---------------------------------------------------------------------------

function CloseupPage({ model, plan, options, images, translate, page, text, views, tagKeys, zoom }: DrawingPageProps<CloseupPagePlan>) {
  const { snapshot } = model.source
  const shelf = snapshot.shelfModel
  const { lang } = options
  const frame = plan.paper.board
  const view = page.window
  const metaLang = headerMetaLang(frame, lang)
  const metaText = useMemo(() => makePdfText(metaLang, translate), [metaLang, translate])
  if (!model.ctx || !plan.closeup) return null

  const { scale, ratio } = plan.closeup
  const wide = frame.widthPx >= NARROW_CHECKLIST_MAX_WIDTH
  const narrow = isNarrowFrame(frame)
  const rowLabel = (row: number) => displayRowNumber(shelf, row)
  const visibleRows = visibleHoleRows(model.ctx.shelf, view)
  // 几节并排：「节 1—3」，英文 Bay 1–3
  const bayText = (language: 'zh' | 'en') => (view.bayFrom === view.bayTo ? view.bayFrom : `${view.bayFrom}${language === 'zh' ? '—' : '–'}${view.bayTo}`)
  const position =
    visibleRows.length > 0
      ? text.joinedBy('planogram.pdf.closeup.position', (language) => ({ bay: bayText(language), from: rowLabel(visibleRows[0]), to: rowLabel(visibleRows[visibleRows.length - 1]) }))
      : text.joinedBy('planogram.pdf.closeup.bay', (language) => ({ bay: bayText(language) }))
  const scaleIn = (words: PdfText) => words.joined('planogram.pdf.closeup.scale', { ratio })
  const meta = headWordings(text, translate).map((words): HeadMeta => {
    const { shelf: shelfText, version, by } = buildHeaderInfo(model, words)
    return { position, version, parts: narrow ? [scaleIn(words), version] : [shelfText, version, ...(wide && by ? [by] : [])] }
  })

  const size = closeupSize(view, scale, options.coords)
  const top = closeupTop(frame, lang)
  // 只有一张放大图时没有整架图可以放图例和合计：图下面有空就放在这里
  const spare = footerTop(frame, lang) - 8 - top - size.height
  const showPanel = !plan.pages.some((entry) => entry.kind === 'overview') && spare >= bottomPanelHeight(lang, legendExtraLines(model)) + 8

  // 页脚：有冲突先写冲突，再写图怎么看（图例已经画在图下面时不重复）；放不下的不写
  const hasFaded = views.some((entry) => inWindowBays(view, entry.item.bayIndex) && !view.guids.has(entry.item.guid) && entry.geometry.bottom > view.top && entry.geometry.top < view.bottom)
  const problems = model.errorCount > 0 || model.warnCount > 0
  const validation = validationText(model, text)
  const missingPhoto = views.some((entry) => view.guids.has(entry.item.guid) && !images.has(entry.item.productCode))
  const notes = fitFootNotes(
    [
      ...(problems ? [validation] : []),
      ...(options.bubbles && !showPanel ? [text.joined('planogram.pdf.legend.number')] : []),
      ...(showPanel ? [] : tagKeys.map((key) => text.joined(key))),
      ...(hasFaded ? [text.joined('planogram.pdf.closeup.faded')] : []),
      // 名称只写在没有照片的商品上
      ...(model.englishFallbackUsed && lang !== 'zh' && missingPhoto ? [text.joined('planogram.pdf.checklist.noEnglish')] : []),
      ...(problems ? [] : [validation]),
    ],
    frame,
    lang,
  )

  return (
    <PageFrame plan={plan} page={page} zoom={zoom}>
      <PageHeader
        width={frame.widthPx}
        title={sheetTitle(text, 'board', snapshot.plan.name)}
        meta={meta}
        metaLines={closeupMetaLines(frame, lang)}
        platform={wide ? text.one('planogram.pdf.platform') : ''}
        right={narrow ? [] : [scaleIn(metaText)]}
        asideWidth={locatorSize(model.ctx, narrow ? 120 : 200).width}
        aside={<LocatorSvg ctx={model.ctx} views={views} window={view} maxWidth={narrow ? 120 : 200} />}
      />
      <div className="pdfp-board" style={{ left: Math.round((frame.widthPx - size.width) / 2), top }}>
        <CloseupSvg
          ctx={model.ctx}
          views={views}
          window={view}
          scale={scale}
          numbers={options.bubbles ? model.numbers : null}
          prices={options.prices}
          rowLabel={options.coords ? rowLabel : null}
          images={images}
          lang={lang}
          baseLabel={text.joined('planogram.pdf.base', { depth: formatNumber(shelf.baseDepthMm) })}
          bayLabel={(index) => text.joined('planogram.pdf.closeup.bay', { bay: index })}
        />
      </div>
      {showPanel ? <BottomPanel frame={frame} model={model} text={text} tagKeys={tagKeys} /> : null}
      <PageFooter left={<FootNotes notes={notes} />} text={text} model={model} page={page} plan={plan} />
    </PageFrame>
  )
}

// ---------------------------------------------------------------------------
// 整架图页：放大图多于一页时放在最前面，标出每一页画的是哪一块
// ---------------------------------------------------------------------------

function OverviewPage({ model, plan, options, images, thumbs = images, translate, page, text, views, tagKeys, zoom }: DrawingPageProps<OverviewPagePlan>) {
  const { snapshot } = model.source
  const { lang } = options
  const frame = plan.paper.board
  const layout = plan.overview
  const metaLang = headerMetaLang(frame, lang)
  const metaText = useMemo(() => makePdfText(metaLang, translate), [metaLang, translate])
  if (!model.ctx) return null
  const frames = plan.pages.flatMap((entry) => (entry.kind === 'closeup' ? [{ window: entry.window, label: text.one('planogram.pdf.closeup.pageLabel', { page: entry.pageNo }) }] : []))
  const side = layout.panel === 'side'
  const panelLeft = PAGE_MARGIN_X + layout.width + SIDE_GAP
  return (
    <PageFrame plan={plan} page={page} zoom={zoom}>
      <PageHeader
        width={frame.widthPx}
        title={sheetTitle(text, 'board', snapshot.plan.name)}
        meta={boardHeadMeta(model, text, translate)}
        metaLines={overviewMetaLines(frame)}
        platform={text.one('planogram.pdf.platform')}
        right={boardHeaderLines(model, layout.ratio, metaText, translate)}
      />
      <div className="pdfp-board" style={{ left: side ? PAGE_MARGIN_X : Math.round((frame.widthPx - layout.width) / 2), top: frame.contentTop }}>
        <OverviewSvg ctx={model.ctx} views={views} layout={layout} frames={frames} images={thumbs} bayLabel={(bay) => text.joined('planogram.pdf.closeup.bay', { bay })} />
      </div>
      {side ? (
        <div className="pdfp-panel-wrap" style={{ left: panelLeft, width: Math.min(260, frame.widthPx - PAGE_MARGIN_X - panelLeft), top: frame.contentTop + 22 }}>
          <InfoPanel model={model} text={text} tagKeys={tagKeys} framed />
        </div>
      ) : (
        <BottomPanel frame={frame} model={model} text={text} tagKeys={tagKeys} framed />
      )}
      <PageFooter left={<FootNotes notes={[validationText(model, text)]} />} text={text} model={model} page={page} plan={plan} />
    </PageFrame>
  )
}

// ---------------------------------------------------------------------------
// 整架画在一页上（每页 1～2 节）
// ---------------------------------------------------------------------------

function BoardPage({ model, plan, options, images, translate, page, text, tagKeys, zoom }: Omit<DrawingPageProps<BoardPagePlan>, 'views'>) {
  const { snapshot } = model.source
  const shelf = snapshot.shelfModel
  const { paper, boardLayout } = plan
  const frame = paper.board
  const { lang } = options
  const metaLang = headerMetaLang(frame, lang)
  const metaText = useMemo(() => makePdfText(metaLang, translate), [metaLang, translate])

  const labels = useMemo<BoardPrintLabels>(() => {
    // 窄货架一节画出来比双语说明还窄：放不下就换短的写法，免得两头被切掉、相邻两节的标题叠在一起
    const pick = (full: string, short: string, widthMm: number, fontPx: number) => (estimateTextWidth(full, fontPx) <= widthMm * boardLayout.scale ? full : short)
    return {
      bayTitle: (bay, widthMm) =>
        pick(text.joined('planogram.pdf.bayTitle', { bay, width: formatNumber(widthMm) }), text.joined('planogram.pdf.closeup.bay', { bay }), widthMm, 12),
      base: pick(
        text.joined('planogram.pdf.base', { depth: formatNumber(shelf.baseDepthMm) }),
        text.joined('planogram.pdf.checklist.onBase'),
        shelf.bayWidthMm * (page.bayTo - page.bayFrom + 1),
        10,
      ),
    }
  }, [boardLayout.scale, page.bayFrom, page.bayTo, shelf.baseDepthMm, shelf.bayWidthMm, text])
  const nameOf = useMemo(() => (info: ProductSpecListItemDto | undefined, code: string) => printNameFor(info, code, lang), [lang])
  const rowLabel = useMemo(() => (row: number) => displayRowNumber(shelf, row), [shelf])
  const printOptions = useMemo(() => ({ bubbles: options.bubbles, prices: options.prices, coords: options.coords }), [options.bubbles, options.coords, options.prices])

  const notes = [validationText(model, text), ...(model.englishFallbackUsed && lang !== 'zh' ? [text.joined('planogram.pdf.checklist.noEnglish')] : [])]
  const panelLeft = PAGE_MARGIN_X + boardLayout.svgWidth + SIDE_GAP
  const panelWidth = Math.min(260, frame.widthPx - PAGE_MARGIN_X - panelLeft)
  const panel = { model, text, tagKeys: options.images ? tagKeys : null }

  return (
    <PageFrame plan={plan} page={page} zoom={zoom}>
      <PageHeader
        width={frame.widthPx}
        compact={isNarrowFrame(frame)}
        title={sheetTitle(text, 'board', snapshot.plan.name)}
        meta={boardHeadMeta(model, text, translate)}
        platform={text.one('planogram.pdf.platform')}
        right={boardHeaderLines(model, boardLayout.ratio, metaText, translate)}
      />
      <div className="pdfp-board" style={{ left: PAGE_MARGIN_X, top: frame.contentTop }}>
        {model.ctx ? (
          <BoardPrintSvg
            ctx={model.ctx}
            items={model.items}
            specs={model.specs}
            conflictsByGuid={model.conflictsByGuid}
            numbers={model.numbers}
            bayFrom={page.bayFrom}
            bayTo={page.bayTo}
            scale={boardLayout.scale}
            options={printOptions}
            images={images}
            lang={lang}
            nameOf={nameOf}
            labels={labels}
            rowLabel={rowLabel}
          />
        ) : null}
      </div>
      {frame.panel === 'bottom' ? (
        <BottomPanel frame={frame} {...panel} />
      ) : (
        <div className="pdfp-panel-wrap" style={{ left: panelLeft, width: panelWidth, top: frame.contentTop + 22 }}>
          <InfoPanel {...panel} />
        </div>
      )}
      <PageFooter left={<FootNotes notes={notes} />} text={text} model={model} page={page} plan={plan} />
    </PageFrame>
  )
}

// ---------------------------------------------------------------------------
// 页头
// ---------------------------------------------------------------------------

/** 页头说明用什么语言写，依次试：双语放不下时只写中文。 */
function headWordings(text: PdfText, translate: PdfTranslate): PdfText[] {
  return text.lang === 'bi' ? [text, makePdfText('zh', translate)] : [text]
}

function boardHeadMeta(model: PdfModel, text: PdfText, translate: PdfTranslate): HeadMeta[] {
  return headWordings(text, translate).map((words) => {
    const { meta, version } = buildHeaderInfo(model, words)
    return { parts: meta, version }
  })
}

interface PageHeaderProps {
  /** 页面宽度（px）：标题太长时按剩下的宽度缩小字号。 */
  width: number
  /** 窄页面：右侧的说明排到标题下面。 */
  compact?: boolean
  title: string
  /** 标题下面的说明，几种写法依次试，取第一种放得下的。 */
  meta: readonly HeadMeta[]
  /** 说明最多占几行。 */
  metaLines?: number
  platform: string
  right: string[]
  /** 最右边的小定位图和它的宽度。 */
  aside?: ReactNode
  asideWidth?: number
}

function PageHeader({ width, compact = false, title, meta, metaLines = 2, platform, right, aside, asideWidth = 0 }: PageHeaderProps) {
  const content = width - 2 * PAGE_MARGIN_X
  const rightWidth = Math.min(content * HEAD_RIGHT_MAX, Math.max(0, estimateTextWidth(platform, 14), ...right.map((line) => estimateTextWidth(line, 10.5))))
  const titleWidth = compact ? content : content - rightWidth - asideWidth - HEAD_GAP * (aside ? 2 : 1)
  const heading = fitHeadTitle(title, titleWidth)
  const { position, parts } = fitHeadMeta(meta, titleWidth, metaLines)
  return (
    <header className={`pdfp-head${compact ? ' is-compact' : ''}`} style={{ left: PAGE_MARGIN_X, right: PAGE_MARGIN_X, top: PAGE_MARGIN_TOP }}>
      <div className="pdfp-head-left">
        <h1 style={{ fontSize: heading.font }}>{heading.title}</h1>
        <div className="pdfp-meta">
          {position ? <span className="pdfp-position">{position}</span> : null}
          {parts.map((part, index) => <span key={index}>{part}</span>)}
        </div>
      </div>
      <div className="pdfp-head-right">
        {platform ? <strong>{platform}</strong> : null}
        {right.map((line, index) => <div key={index}>{line}</div>)}
      </div>
      {aside ? <div className="pdfp-head-aside">{aside}</div> : null}
    </header>
  )
}

// ---------------------------------------------------------------------------
// 执行清单页
// ---------------------------------------------------------------------------

interface ChecklistPageProps extends PrintPagesProps {
  page: ChecklistPagePlan
  text: PdfText
}

function columnHeader(text: PdfText, key: ChecklistColumnKey): string[] {
  return text.line(CHECKLIST_COLUMN_LABEL_KEYS[key])
}

/** 折好行的单元格内容：主行 + 小一号灰色副行（每行单独一个 div，截图时每行各自裁切）。 */
function CellText({ cell }: { cell: CellLines }) {
  return (
    <>
      {cell.lines.map((line, index) => <div key={`p${index}`}>{line}</div>)}
      {cell.secondary.map((line, index) => <div key={`s${index}`} className="is-secondary">{line}</div>)}
    </>
  )
}

function ChecklistTable({
  entries,
  thumbs,
  columns,
  columnWidth,
  productWidth,
  columnWidths,
  text,
  headHeight,
  rowHeight,
  groupHeight,
}: {
  entries: ChecklistEntry[]
  thumbs: ReadonlyMap<string, ItemPicture>
  columns: ChecklistColumnKey[]
  columnWidth: number
  productWidth: number
  columnWidths: Record<ChecklistColumnKey, number>
  text: PdfText
  headHeight: number
  rowHeight: number
  groupHeight: number
}) {
  const widthOf = (key: ChecklistColumnKey) => (key === 'product' ? productWidth : columnWidths[key])
  const alignCenter: ChecklistColumnKey[] = ['no', 'photo', 'bay', 'pos', 'perHook', 'total', 'retail', 'checked']
  return (
    <table className={`pdfp-table${text.lang === 'zh' ? '' : ' is-latin-head'}${text.lang === 'en' ? ' is-en' : ''}${text.lang === 'bi' ? ' is-bi' : ''}`} style={{ width: columnWidth }}>
      <colgroup>
        {columns.map((key) => <col key={key} style={{ width: widthOf(key) }} />)}
      </colgroup>
      <thead>
        <tr style={{ height: headHeight }}>
          {columns.map((key) => (
            <th key={key} className={alignCenter.includes(key) ? 'is-c' : undefined}>
              <TextLines lines={columnHeader(text, key)} />
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {entries.map((entry, index) => {
          if (entry.kind === 'group') {
            return (
              <tr key={`g${index}`} className="grp" style={{ height: groupHeight }}>
                <td colSpan={columns.length}>{groupTitle(text, entry.bay, entry.row, entry.surface)}</td>
              </tr>
            )
          }
          const row = entry.row
          return (
            <tr key={row.itemGuid} className={row.hasError ? 'is-error' : undefined} style={{ height: rowHeight }}>
              {columns.map((key) => {
                switch (key) {
                  case 'no':
                    return <td key={key} className="is-c is-no"><span className={`pdfp-badge${row.hasError ? ' is-error' : ''}`}>{row.no}</span></td>
                  case 'photo': {
                    // 用背景图画：截图工具不认 <img> 的 object-fit，等比缩放只能靠 background-size
                    const picture = thumbs.get(row.productCode)
                    return (
                      <td key={key} className="is-photo">
                        {picture ? <span className="pdfp-photo" style={{ width: CHECKLIST_PHOTO_SIZE, height: CHECKLIST_PHOTO_SIZE, backgroundImage: `url("${picture.href}")` }} /> : null}
                      </td>
                    )
                  }
                  case 'bay':
                    return <td key={key} className="is-c">{row.bay}</td>
                  case 'pos':
                    return <td key={key} className="is-c">{positionCellText(row)}</td>
                  case 'code':
                    return <td key={key} className="is-mono" style={{ fontSize: codeCellFont(row.code, columnWidths.code) }}>{row.code}</td>
                  case 'barcode':
                    return <td key={key} className="is-mono">{row.barcode}</td>
                  case 'product':
                    // 最多两行（双语三行），放不下就省略中间，留住结尾的颜色、规格
                    return <td key={key} className="is-lines"><CellText cell={productCellLines(text.lang, row, productWidth)} /></td>
                  case 'hook':
                    // 挂钩名称里常有臂长等区分信息（「… 200」与「… 250」），截断会看不出差别：最多折两行；双语版再加一行型号编码。
                    // 层板 / 底板上的商品不用挂钩，这一栏写摆在哪里
                    return (
                      <td key={key} className="is-lines is-hook">
                        <CellText cell={row.surface === 'hook' ? hookCellLines(text.lang, row, columnWidths.hook) : surfaceCellLines(text, row.surface, row.flat)} />
                      </td>
                    )
                  // 没填厚度的商品算不出件数：写「—」，不写 0
                  case 'perHook':
                    return <td key={key} className="is-c">{row.perHook || '—'}</td>
                  case 'total':
                    return <td key={key} className="is-c"><b>{row.total || '—'}</b></td>
                  case 'retail':
                    return <td key={key} className="is-c">{formatMoney(row.price)}</td>
                  case 'checked':
                    return <td key={key} className="is-c"><span className="pdfp-checkbox" /></td>
                  default:
                    return <td key={key} />
                }
              })}
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

function ChecklistPage({ model, plan, options, images, thumbs = images, translate, page, text }: ChecklistPageProps) {
  const { snapshot } = model.source
  const { paper, checklistLayout: layout } = plan
  const frame = paper.checklist
  const lang = options.lang
  const nextPage = plan.pages.find((candidate) => candidate.kind === 'checklist' && candidate.pageNo === page.pageNo + 1) as ChecklistPagePlan | undefined
  const lastRowNo = model.rows.length
  const kind = pdfContentKind(model)
  const hookCount = Math.max(0, model.stats.itemCount - model.deckItemCount)

  // 页眉右侧：孔位说明 + 每钩挂数说明；左侧：排序说明 + 版本。
  // 有商品摆在层板 / 底板上时，再说明这类商品的位置和件数怎么读（双语各占一行，不拼成一长句）；方案里只有这类商品时，挂钩那两句用不上，不写
  const header = {
    title: sheetTitle(text, 'checklist', snapshot.plan.name),
    meta: headWordings(text, translate).map((words): HeadMeta => {
      const version = words.joined('planogram.pdf.checklist.version', { version: snapshot.version })
      return { parts: [words.joined('planogram.pdf.checklist.order'), version], version }
    }),
    right: [
      ...(kind === 'deck' ? [] : [text.joined('planogram.pdf.checklist.position'), text.joined('planogram.pdf.checklist.perHookNote')]),
      ...(kind === 'hook' ? [] : text.line('planogram.pdf.checklist.positionDeck')),
    ],
  }
  const total = (value: number | string, key: string) => ({ value: String(value), label: text.joined(key) })
  const totals = [
    total(model.stats.skuCount, 'planogram.pdf.checklist.products'),
    ...(kind === 'deck' ? [] : [total(hookCount, 'planogram.pdf.checklist.hooks')]),
    ...(model.deckItemCount > 0 ? [total(model.deckItemCount, 'planogram.pdf.checklist.facings')] : []),
    total(model.stats.unitCount, 'planogram.pdf.checklist.units'),
    total(formatMoneyTotal(model.stats.retailValue), 'planogram.pdf.checklist.retail'),
  ]
  // 每节几钩：节数多时写不下，改成只列数字
  const wordings = kind === 'deck' ? [] : headWordings(text, translate)
  const hooksIn = (bay: number) => model.hooksPerBay.find((entry) => entry.bay === bay)?.count ?? 0
  const counts = Array.from({ length: snapshot.plan.bayCount }, (_, index) => hooksIn(index + 1)).join(' + ')
  const bayHooks = fitSummaryNote(
    totals,
    [
      ...wordings.map((words) => model.hooksPerBay.map((entry) => words.joined('planogram.pdf.checklist.bayHooks', { bay: entry.bay, count: entry.count })).join(' · ')),
      ...wordings.map((words) => words.joined('planogram.pdf.checklist.bayHooksShort', { counts })),
    ],
    frame,
    lang,
  )
  const footNotes = [text.joined('planogram.pdf.checklist.footNote')]
  if (model.englishFallbackUsed && lang !== 'zh') footNotes.push(text.joined('planogram.pdf.checklist.noEnglish'))

  return (
    <PageFrame plan={plan} page={page}>
      <PageHeader width={frame.widthPx} title={header.title} meta={header.meta} metaLines={checklistMetaLines(frame, lang)} platform="" right={header.right} />
      <div className="pdfp-summary" style={{ left: PAGE_MARGIN_X, right: PAGE_MARGIN_X, top: checklistSummaryTop(frame, lang) }}>
        {totals.map(({ value, label }) => <span key={label}><b>{value}</b>{label}</span>)}
        {bayHooks ? <span className="is-muted">{bayHooks}</span> : null}
      </div>
      <div className="pdfp-tables" style={{ left: PAGE_MARGIN_X, right: PAGE_MARGIN_X, top: layout.tableTop, gap: 16 }}>
        {page.columns.map((entries, index) => (
          <ChecklistTable
            key={index}
            entries={entries}
            thumbs={thumbs}
            columns={layout.columns}
            columnWidth={layout.columnWidth}
            productWidth={layout.productWidth}
            columnWidths={layout.columnWidths}
            text={text}
            headHeight={layout.headHeight}
            rowHeight={layout.rowHeight}
            groupHeight={layout.groupHeight}
          />
        ))}
      </div>
      {nextPage ? (
        <div className="pdfp-continued" style={{ right: PAGE_MARGIN_X, bottom: frame.heightPx - footerTop(frame, lang) + 4 }}>
          {continuedNote(text, nextPage.pageNo, nextPage.firstNo, lastRowNo)}
        </div>
      ) : null}
      {model.rows.length === 0 ? <div className="pdfp-empty" style={{ left: PAGE_MARGIN_X, top: layout.tableTop + layout.headHeight + 16 }}>{text.one('planogram.pdf.checklist.empty')}</div> : null}
      <PageFooter left={<FootNotes notes={footNotes} />} text={text} model={model} page={page} plan={plan} />
    </PageFrame>
  )
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

/** 全部页面（弹窗缩略图传 pageFilter 只取第 1 页）。容器本身没有样式，调用方负责放在屏幕外 / 缩放容器里。 */
export default function PlanogramPrintPages(props: PrintPagesProps) {
  const { model, plan, options, translate, pageFilter } = props
  const text = useMemo(() => makePdfText(options.lang, translate), [options.lang, translate])
  const views = useMemo(() => printViews(model, options.lang), [model, options.lang])
  const tagKeys = useMemo(() => {
    const { scale } = plan.closeup ?? plan.boardLayout
    const tags = views.map((view) => printTagContents(view, scale))
    return tagLegendKeys(
      { bubbles: options.bubbles, prices: options.prices && tags.some((tag) => tag.price) },
      { withCode: tags.some((tag) => tag.code), withoutCode: tags.some((tag) => !tag.code) },
    )
  }, [options, plan, views])
  return (
    <div className="planogram-pdf-root" style={{ fontFamily: PRINT_FONT_FAMILY }}>
      {plan.pages.filter((page) => (pageFilter ? pageFilter(page) : true)).map((page) => {
        switch (page.kind) {
          case 'closeup':
            return <CloseupPage key={page.pageNo} {...props} page={page} text={text} views={views} tagKeys={tagKeys} />
          case 'overview':
            return <OverviewPage key={page.pageNo} {...props} page={page} text={text} views={views} tagKeys={tagKeys} />
          case 'board':
            return <BoardPage key={page.pageNo} {...props} page={page} text={text} tagKeys={tagKeys} />
          default:
            return <ChecklistPage key={page.pageNo} {...props} page={page} text={text} />
        }
      })}
    </div>
  )
}
