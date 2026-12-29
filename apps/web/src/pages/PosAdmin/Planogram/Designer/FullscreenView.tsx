import { ArrowLeftOutlined, LockOutlined } from '@ant-design/icons'
import { Button, Checkbox, Tag, Tooltip } from 'antd'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { HookModelDto, PlanogramListItemDto, ProductSpecListItemDto } from '../../../../types/planogram'
import { toProductThumbnailUrl } from '../../../../utils/productImageThumbnail'
import type { DisplayImage } from '../displayImage/displayImage'
import type { DisplayImages } from '../displayImage/useDisplayImages'
import { isDeckItem } from '../engine/geometry'
import { formatNumber } from '../planogramLogic'
import TagToneBadge from '../TagToneBadge'
import BoardCanvas, { buildItemViews, type BoardCanvasHandle, type BoardCanvasLabels, type CanvasHover, type ItemView } from './BoardCanvas'
import { useCanvasZoom } from './canvasHooks'
import CroppedThumb from './CroppedThumb'
import { deckItemAt } from './deckText'
import { StatusTag } from './DesignerHeader'
import { salesRankLabel, tagToneOf, type SalesRank, type TagMode, type TagTone } from './tagDisplay'
import TagModeControl, { SalesRankLegend, TagToneLegend } from './TagModeControl'
import type { DesignerLayout } from './useDesignerLayout'
import type { TagInsights } from './useTagInsights'
import { FitButtons, ZoomStepper } from './ZoomControls'

/** 大图卡片与商品之间、与屏幕边缘之间的距离（px）。 */
const CARD_GAP_PX = 14
const CARD_EDGE_PX = 12
/** 卡片大图最大显示多宽、多高（px），与 .planogram-designer-full-card-image 一致。 */
const CARD_IMAGE_BOX = { width: 200, height: 260 }
/** 没裁剪的大图按高清屏 2 倍取还留一点余量；大图到之前先垫画布最常用的那一档，多半已经下载过，立刻看得到。 */
const CARD_IMAGE_PX = 480
const CARD_PREVIEW_PX = 320

const noop = () => undefined
const noText = () => ''
const noHint = () => ({ ok: true, line1: '' })

interface HoverCardProps {
  rect: DOMRect
  view: ItemView
  info: ProductSpecListItemDto | undefined
  image: DisplayImage | undefined
  hookName: string
  /** 下架 / 断货；正常为 null。 */
  tone: TagTone | null
  /** 这个商品在所选区间的销量（价签显示销量、或者开着销量排名时才有）；没查销量或还没取到为 null。 */
  sales: number | null
  /** 这个商品在本方案里的销量排名；销量排在前 30% 以外、没开销量排名为 null。 */
  rank: SalesRank | null
}

/** 鼠标停在商品上时的大图卡片：大图、全名、货号、价格（下架 / 断货标在旁边）、销量和销量排名、包装尺寸、每钩（层板商品是每面位）数量、所在位置。 */
function HoverCard({ rect, view, info, image, hookName, tone, sales, rank }: HoverCardProps) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDivElement | null>(null)
  const [broken, setBroken] = useState(false)
  // 贴在商品右侧，放不下就翻到左侧，上下不超出屏幕；绘制前量好再定位，不会先在别处闪一下
  useLayoutEffect(() => {
    const card = ref.current
    if (!card) return
    const right = rect.right + CARD_GAP_PX
    const fits = right + card.offsetWidth + CARD_EDGE_PX <= window.innerWidth
    card.style.left = `${Math.max(CARD_EDGE_PX, fits ? right : rect.left - CARD_GAP_PX - card.offsetWidth)}px`
    card.style.top = `${Math.max(CARD_EDGE_PX, Math.min(rect.top, window.innerHeight - card.offsetHeight - CARD_EDGE_PX))}px`
  }, [rect])
  const raw = broken ? undefined : image?.url ?? info?.productImage?.trim()
  const version = image?.version ?? undefined
  const spec = info?.spec
  const rows = [
    sales !== null ? { label: t('planogram.designer.tag.salesRow'), value: t('planogram.designer.fullscreen.units', { count: sales }) } : null,
    // 档位和名次一行放不下，固定分成两行（值里的换行由样式 white-space: pre-line 照着换）
    rank ? { label: t('planogram.designer.tag.ranks'), value: `${salesRankLabel(rank.tier)}\n${t('planogram.designer.tag.rankPlace', { rank: rank.rank, total: rank.total })}` } : null,
    spec ? { label: t('planogram.designer.fullscreen.package'), value: `${formatNumber(spec.widthMm)} × ${formatNumber(spec.heightMm)} × ${formatNumber(spec.depthMm)} mm` } : null,
    { label: view.onDeck ? t('planogram.designer.fullscreen.perFacing') : t('planogram.designer.fullscreen.perHook'), value: t('planogram.designer.fullscreen.units', { count: view.qty }) },
    {
      label: t('planogram.designer.inspector.position'),
      value: view.onDeck ? deckItemAt(t, view.item) : t('planogram.designer.inspector.at', { bay: view.item.bayIndex, col: view.item.holeCol, row: view.item.holeRow }),
    },
    hookName ? { label: t('planogram.designer.fullscreen.hook'), value: hookName } : null,
  ].filter((row): row is { label: string; value: string } => row !== null)
  return (
    <div ref={ref} className="planogram-designer-full-card">
      <CroppedThumb
        image={image}
        maxWidth={CARD_IMAGE_BOX.width}
        maxHeight={CARD_IMAGE_BOX.height}
        // 画布上这件商品正用着的那一档
        previewWidth={rect.width * (window.devicePixelRatio || 1)}
        fallback={raw ? (
          <img
            className="planogram-designer-full-card-image"
            src={toProductThumbnailUrl(raw, CARD_IMAGE_PX, version)}
            alt=""
            style={{ backgroundImage: `url(${JSON.stringify(toProductThumbnailUrl(raw, CARD_PREVIEW_PX, version))})` }}
            onError={() => setBroken(true)}
          />
        ) : (
          <div className="planogram-designer-full-card-image" style={{ background: view.fill }}>{view.name.slice(0, 2)}</div>
        )}
      />
      <div className="planogram-designer-full-card-text">
        <div className="planogram-designer-full-card-name">{view.name}</div>
        <div className="planogram-muted-text planogram-mono">{view.code}</div>
        <div className="planogram-designer-full-card-price">
          {`$${view.price.toFixed(2)}`}
          {tone ? <TagToneBadge tone={tone} /> : null}
        </div>
        <dl>
          {rows.map((row) => (
            <div key={row.label}>
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  )
}

interface FullscreenViewProps {
  header: PlanogramListItemDto
  /** 正在编辑的方案名（未保存的名字也实时显示）。 */
  name: string
  layout: DesignerLayout
  specs: Readonly<Record<string, ProductSpecListItemDto>>
  displayImages: DisplayImages
  hooks: readonly HookModelDto[]
  language: string
  /** 与设计器主画布同一套画布文案。 */
  labels: BoardCanvasLabels
  /** 价签内容（价格 / 销量）和各商品的状态、销量：与设计器主画布共用一份，在这里改了退出后也保持。 */
  tagInsights: TagInsights
  onClose: () => void
}

/**
 * 全屏看图：盖住整个页面的只读画面，排完以后检查成品、给别人看。
 * 用的是同一个 BoardCanvas（看图模式：没有标尺、冲突标记和编辑手柄），显示当前草稿，包括还没保存的改动。
 * 设计器主画布一直在下面原样挂着，所以退出后自然回到进入前的缩放和位置。
 */
export default function FullscreenView({ header, name, layout, specs, displayImages, hooks, language, labels, tagInsights, onClose }: FullscreenViewProps) {
  const { t } = useTranslation()
  const { ctx, doc, shelf, placed, stats, conflictsByGuid } = layout
  const rootRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<BoardCanvasHandle | null>(null)
  const view = useCanvasZoom(canvasRef, doc.items.length > 0 ? 'content' : 'board')
  const [realistic, setRealistic] = useState(true)
  const [showTags, setShowTags] = useState(true)
  const [showCodes, setShowCodes] = useState(true)
  const [showHoles, setShowHoles] = useState(true)
  const [hover, setHover] = useState<CanvasHover | null>(null)
  // 设计器画布的读屏说明讲的是移动 / 删除商品，这里只读，换成看图的操作说明
  const canvasLabels = useMemo(() => ({ ...labels, group: t('planogram.designer.fullscreen.hint') }), [labels, t])

  // 销量区间的日期弹层开着时，Esc 只关弹层、不退出看图。弹层自己收到 Esc 就关了，所以要在捕获阶段、赶在它前面看「还开着没有」
  const pickerOpen = useRef(false)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !pickerOpen.current) onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])
  const changeTagMode = (mode: TagMode) => {
    tagInsights.setMode(mode)
    // 选了销量就是要看价签：价签关着的话顺手打开
    if (mode === 'sales') setShowTags(true)
  }

  useLayoutEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    // 下面的页面被整个盖住：对键盘和读屏也要关掉，否则 Tab 会跑到看不见的按钮上
    const page = document.getElementById('root')
    page?.setAttribute('inert', '')
    // 收起页面自己的滚动条，用内边距补上它的宽度：下面的设计器宽度不变，不会重新适应、丢掉原来的位置
    const html = document.documentElement
    const { overflow, paddingRight } = html.style
    html.style.paddingRight = `${window.innerWidth - html.clientWidth}px`
    html.style.overflow = 'hidden'
    rootRef.current?.querySelector<HTMLElement>('.planogram-designer-canvas-scroll')?.focus({ preventScroll: true })
    return () => {
      page?.removeAttribute('inert')
      html.style.overflow = overflow
      html.style.paddingRight = paddingRight
      opener?.focus({ preventScroll: true })
    }
  }, [])

  const hovered = useMemo(() => {
    const item = hover ? doc.items.find((candidate) => candidate.guid === hover.guid) : undefined
    if (!item) return null
    const english = language.toLowerCase().startsWith('en')
    const views = buildItemViews({
      ctx,
      // 层板商品的位置和价签取决于同一层的其它商品：要拿整份明细来算；挂钩商品只算它自己就够
      items: isDeckItem(item) ? doc.items : [item],
      specs,
      conflictsByGuid,
      conflictText: noText,
      nameOf: (info, code) => ({ primary: (english && info?.englishName) || info?.productName || code, secondary: null }),
    })
    return views.find((candidate) => candidate.item.guid === item.guid) ?? null
  }, [conflictsByGuid, ctx, doc.items, hover, language, specs])
  // 摆在层板 / 底板上的面位数：有的话和挂钩分开报
  const deckFacings = useMemo(() => doc.items.filter(isDeckItem).length, [doc.items])

  return createPortal(
    <div ref={rootRef} className="planogram-designer-full" role="dialog" aria-modal="true" aria-label={t('planogram.designer.fullscreen.open')}>
      <div className="planogram-designer-full-head">
        <Button icon={<ArrowLeftOutlined />} onClick={onClose}>{t('planogram.designer.fullscreen.exit')}</Button>
        <strong className="planogram-designer-full-name">{name}</strong>
        <StatusTag header={header} />
        {header.status !== 1 && header.status !== 2 ? <Tag>{`v${header.version}`}</Tag> : null}
        {shelf ? (
          <span className="planogram-designer-full-summary">
            {deckFacings > 0
              ? t('planogram.designer.fullscreen.summaryDecks', { shelf: shelf.name, bays: doc.bayCount, hooks: stats.itemCount - deckFacings, facings: deckFacings, units: stats.unitCount })
              : t('planogram.designer.fullscreen.summary', { shelf: shelf.name, bays: doc.bayCount, hooks: stats.itemCount, units: stats.unitCount })}
          </span>
        ) : null}
        <span className="planogram-designer-full-tools">
          <span className="planogram-designer-toolbar-label">{t('planogram.designer.toolbar.fit')}</span>
          <FitButtons fitMode={view.fitMode} onFit={view.fit} />
          <ZoomStepper zoom={view.zoom} onStep={view.step} />
          <span className="planogram-designer-vsep" aria-hidden="true" />
          <Tooltip title={t('planogram.designer.fullscreen.realisticTip')}>
            <Checkbox checked={realistic} onChange={(event) => setRealistic(event.target.checked)}>{t('planogram.designer.fullscreen.realistic')}</Checkbox>
          </Tooltip>
          <span className="planogram-designer-vsep" aria-hidden="true" />
          <span className="planogram-designer-toolbar-label">{t('planogram.designer.toolbar.show')}</span>
          <Checkbox checked={showTags} onChange={(event) => setShowTags(event.target.checked)}>{t('planogram.designer.toolbar.tags')}</Checkbox>
          <Checkbox checked={showCodes} onChange={(event) => setShowCodes(event.target.checked)}>{t('planogram.designer.toolbar.codes')}</Checkbox>
          <Checkbox checked={showHoles} onChange={(event) => setShowHoles(event.target.checked)}>{t('planogram.designer.toolbar.holes')}</Checkbox>
          <span className="planogram-designer-vsep" aria-hidden="true" />
          <TagModeControl
            insights={tagInsights}
            onModeChange={changeTagMode}
            onPickerOpenChange={(open) => {
              pickerOpen.current = open
            }}
          />
          {/* 板上有下架 / 断货的商品才放图例：给别人看的画面，没有就不多占地方；销量排名的图例也是有徽章才放 */}
          {tagInsights.hasTone ? <TagToneLegend /> : null}
          {tagInsights.ranks.size > 0 ? <SalesRankLegend /> : null}
          <span className="planogram-designer-vsep" aria-hidden="true" />
          <span className="planogram-designer-full-esc"><kbd>Esc</kbd> {t('planogram.designer.fullscreen.escExit')}</span>
        </span>
      </div>
      <div className="planogram-designer-full-body">
        <BoardCanvas
          ref={canvasRef}
          ctx={ctx}
          items={doc.items}
          placed={placed}
          specs={specs}
          conflictsByGuid={conflictsByGuid}
          selectedGuid={hover?.guid ?? null}
          zoom={view.zoom}
          showHoles={showHoles}
          showRulers={false}
          showTags={showTags}
          showImages
          displayImages={displayImages}
          showCodes={showCodes}
          realistic={realistic}
          tagDisplays={tagInsights.displays}
          salesRanks={tagInsights.ranks}
          plain
          snapMode="hole"
          readOnly
          language={language}
          labels={canvasLabels}
          conflictText={noText}
          externalHint={null}
          describeHint={noHint}
          onSelect={noop}
          onHoverItem={setHover}
          onMoveItem={noop}
          onRejectMove={noop}
          onCopyRight={noop}
          onDistribute={noop}
          onRemove={noop}
          onZoomChange={view.onZoomChange}
          onViewportResize={view.onViewportResize}
          onTabSelect={() => false}
          emptyText={t('planogram.designer.canvas.noShelf')}
        />
        <div className="planogram-designer-full-hint">{t('planogram.designer.fullscreen.hint')}</div>
        <div className="planogram-designer-full-readonly"><LockOutlined aria-hidden="true" /> {t('planogram.designer.fullscreen.readOnly')}</div>
      </div>
      {hover && hovered ? (
        <HoverCard
          key={hovered.item.guid}
          rect={hover.rect}
          view={hovered}
          info={specs[hovered.item.productCode]}
          image={displayImages.get(hovered.item.productCode)}
          hookName={hooks.find((hook) => hook.guid === hovered.item.hookModelGuid)?.name ?? ''}
          tone={tagToneOf(tagInsights.lookup.status.get(hovered.item.productCode))}
          sales={tagInsights.lookup.sales.get(hovered.item.productCode) ?? null}
          rank={tagInsights.ranks.get(hovered.item.productCode) ?? null}
        />
      ) : null}
    </div>,
    document.body,
  )
}
