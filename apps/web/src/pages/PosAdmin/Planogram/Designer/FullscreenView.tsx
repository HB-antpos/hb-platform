import { ArrowLeftOutlined, DollarOutlined, EditOutlined, EyeOutlined, LockOutlined, RedoOutlined, SaveOutlined, UndoOutlined } from '@ant-design/icons'
import { Button, Checkbox, Segmented, Tag, Tooltip } from 'antd'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type MutableRefObject } from 'react'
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
import { useProductActions } from './ProductActionsHost'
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
/** 编辑时鼠标在商品上停这么久（毫秒）才出大图卡片：去点工具条、拖去别处的路上经过别的商品，不会一路闪卡片。 */
const HOVER_DWELL_MS = 160
/** 正开着的 antd 弹窗（改价对话框、保存时方案已被别人更新的对话框）：关着的弹窗节点还在，带 display: none。 */
const OPEN_MODAL = '.ant-modal-wrap:not([style*="display: none"])'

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
        {/* 放得有问题的原因。编辑时才列：看图时画面上不标冲突，给进来的说明都是空的 */}
        {view.conflictTexts.some(Boolean) ? (
          <ul className="planogram-designer-full-card-conflicts">
            {view.conflictTexts.filter(Boolean).map((text, index) => <li key={index}>{text}</li>)}
          </ul>
        ) : null}
      </div>
    </div>
  )
}

type CanvasProps = ComponentProps<typeof BoardCanvas>

/**
 * 在全屏里直接改方案要用的东西，全部由设计器主体给：选中项、拖动 / 复制 / 删除的处理函数、快捷键、撤销重做和保存。
 * 和主画布是同一套（同一份草稿、同一个撤销栈），所以在这里改和在主画布上改结果一样，退出后看到的就是改完的样子。
 * 只读的方案（没有编辑权限、已归档、窗口太窄）不给这个参数，全屏就只能看。
 */
export interface FullscreenEditor {
  /** true = 能拖动、删除、改价；false = 只看不改（和只读方案的全屏一样）。 */
  editing: boolean
  onEditingChange: (editing: boolean) => void
  /** 交给画布的选中项和各个处理函数：和主画布传的是同一批（商品、层板都一样）。 */
  canvas: Pick<
    CanvasProps,
    | 'selectedGuid' | 'selectedDeck' | 'snapMode' | 'conflictText' | 'describeHint' | 'describeDeckMove'
    | 'onSelect' | 'onSelectDeck' | 'onMoveDeck' | 'onRejectDeckMove' | 'onMoveItem' | 'onRejectMove' | 'onArrange' | 'onRejectArrange'
    | 'onCopyRight' | 'onDistribute' | 'onRemove' | 'onTabSelect'
  >
  /** 快捷键（方向键、Delete、撤销重做、保存）：主画布用的同一个处理函数。 */
  onKeyDown: (event: KeyboardEvent) => void
  canUndo: boolean
  canRedo: boolean
  dirty: boolean
  saving: boolean
  onUndo: () => void
  onRedo: () => void
  onSave: () => void
  /** 读屏播报的最新一句：下面的页面全屏时读不出来，这里再报一遍。 */
  announce: string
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
  /** 这块画布的句柄，由设计器主体拿着：在这里移动、复制之后它要把画面滚到那件商品上。 */
  canvasRef: MutableRefObject<BoardCanvasHandle | null>
  /** 给了 = 这个方案能改，全屏里也能拖动、删除、改价；不给 = 只读。 */
  editor?: FullscreenEditor
  onClose: () => void
}

/**
 * 全屏看图：盖住整个页面的大画面，排完以后检查成品、给别人看；方案能改的话，看到不对的地方不用退出就能拖动、删除、改价。
 * 用的是同一个 BoardCanvas，显示当前草稿，包括还没保存的改动：
 * - 看图（只读的方案只有这一种）：没有标尺、冲突标记和编辑手柄，高亮跟着鼠标走，停在商品上出大图卡片；
 * - 编辑：点一下选中、拖动换位置，和主画布同一套规则；冲突照常标红，选中的商品上方是浮动工具条。
 * 设计器主画布一直在下面原样挂着，所以退出后自然回到进入前的缩放和位置。
 */
export default function FullscreenView({ header, name, layout, specs, displayImages, hooks, language, labels, tagInsights, canvasRef, editor, onClose }: FullscreenViewProps) {
  const { t } = useTranslation()
  const { ctx, doc, shelf, placed, stats, conflictsByGuid } = layout
  const rootRef = useRef<HTMLDivElement | null>(null)
  const view = useCanvasZoom(canvasRef, doc.items.length > 0 ? 'content' : 'board')
  const [realistic, setRealistic] = useState(true)
  const [showTags, setShowTags] = useState(true)
  const [showCodes, setShowCodes] = useState(true)
  const [showHoles, setShowHoles] = useState(true)
  const [hover, setHover] = useState<CanvasHover | null>(null)
  const productActions = useProductActions()
  const editing = editor?.editing ?? false
  /** 编辑时选中的商品。看图时没有「选中」，高亮跟着鼠标走。 */
  const selectedGuid = editing ? editor?.canvas.selectedGuid ?? null : null
  const hasSelection = editing && (selectedGuid !== null || Boolean(editor?.canvas.selectedDeck))
  // 编辑时鼠标停一下才出大图卡片，移开立刻收起：去点工具条、拖去别处的路上经过别的商品，不会一路闪卡片。看图时一移上去就出
  const hoverTimer = useRef(0)
  const hoverSoon = useCallback((next: CanvasHover | null) => {
    window.clearTimeout(hoverTimer.current)
    if (next) hoverTimer.current = window.setTimeout(() => setHover(next), HOVER_DWELL_MS)
    else setHover(null)
  }, [])
  useEffect(() => () => window.clearTimeout(hoverTimer.current), [])
  const canvasLabels = useMemo(() => (editing
    // 编辑：读屏说明沿用设计器画布的（方向键移动、Delete 删除）；商品信息看大图卡片，浏览器自带的文字提示不弹，免得同一件商品弹两份
    ? { ...labels, hideItemTip: true }
    // 看图：设计器画布的读屏说明讲的是移动 / 删除商品，这里不能改，换成看图的操作说明
    : { ...labels, group: t('planogram.designer.fullscreen.hint') }), [editing, labels, t])

  // 销量区间的日期弹层开着时，Esc 只关弹层、不退出看图。弹层自己收到 Esc 就关了，所以要在捕获阶段、赶在它前面看「还开着没有」
  const pickerOpen = useRef(false)
  const live = useRef({ editor, onClose })
  live.current = { editor, onClose }
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const current = live.current.editor
      // 改价对话框这类弹窗盖在上面时，按键都归弹窗：Esc 只关它，Delete、方向键也不能落到画布上
      if (document.querySelector(OPEN_MODAL)) return
      if (event.key === 'Escape' && !pickerOpen.current) {
        // 编辑时选着商品或层板：先取消选中（正在拖的话画布自己会取消这次拖动），再按一次才退出
        if (current?.editing && (current.canvas.selectedGuid || current.canvas.selectedDeck)) current.canvas.onSelect(null)
        else live.current.onClose()
        return
      }
      // 其余快捷键交给设计器主体。在窗口上接、不靠按键冒泡：点过的按钮被收走以后焦点会掉到页面上，撤销、删除照样要生效
      if (current?.editing && event.key !== 'Escape' && event.target instanceof Element) current.onKeyDown(event)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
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

  const cardConflictText = (editing && editor?.canvas.conflictText) || noText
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
      // 编辑时画面上标着冲突，卡片里把原因也列出来；看图时不标、不列
      conflictText: cardConflictText,
      nameOf: (info, code) => ({ primary: (english && info?.englishName) || info?.productName || code, secondary: null }),
    })
    return views.find((candidate) => candidate.item.guid === item.guid) ?? null
  }, [cardConflictText, conflictsByGuid, ctx, doc.items, hover, language, specs])
  // 摆在层板 / 底板上的面位数：有的话和挂钩分开报
  const deckFacings = useMemo(() => doc.items.filter(isDeckItem).length, [doc.items])

  // 「改价 / 打折」和右栏那张卡片是同一个入口、同一道门禁（按角色，见 ProductActionsHost）：改的是商品的资料，立即生效，不进草稿
  const selectedItem = selectedGuid ? doc.items.find((item) => item.guid === selectedGuid) : undefined
  const priceCode = selectedItem && specs[selectedItem.productCode] ? selectedItem.productCode : null
  const priceButton = productActions && priceCode && (productActions.access.canChangePrice || productActions.access.canChangeDiscount) ? (
    <>
      <button type="button" onClick={() => productActions.editPrice(priceCode)}>
        <DollarOutlined aria-hidden="true" /> {t('planogram.designer.productActions.editPrice')}
      </button>
      <span className="planogram-designer-float-sep" aria-hidden="true" />
    </>
  ) : null
  // 编辑时盖到画布上的那组属性：选中项和处理函数换成主画布的，冲突、选中手柄照常画出来
  const editProps = editing && editor ? { ...editor.canvas, plain: false, readOnly: false, onHoverItem: hoverSoon, floatExtra: priceButton } : undefined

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
        {/*
          方案能改才有这一组：「未保存」标记、「看图 / 编辑」开关、撤销重做、保存。自成一组靠右放在标题这一行（和设计器顶栏同一个位置），窗口窄了整组一起换行。
          这一组的宽度不随操作变化（标记没内容时只是看不见、位置还占着，撤销重做在看图时置灰）：
          顶栏要是在拖动、删除之后换了行，画布会跟着重新适应，货架就在鼠标底下缩放了
        */}
        {editor ? (
          <span className="planogram-designer-full-edit">
            <Tag color="gold" className={editor.dirty ? undefined : 'planogram-designer-full-placeholder'}>{t('planogram.designer.unsavedTag')}</Tag>
            <Tooltip title={t('planogram.designer.fullscreen.modeTip')}>
              <Segmented<'view' | 'edit'>
                value={editing ? 'edit' : 'view'}
                onChange={(mode) => editor.onEditingChange(mode === 'edit')}
                aria-label={t('planogram.designer.fullscreen.mode')}
                options={[
                  { value: 'view', icon: <EyeOutlined />, label: t('planogram.designer.fullscreen.modeView') },
                  { value: 'edit', icon: <EditOutlined />, label: t('planogram.designer.fullscreen.modeEdit') },
                ]}
              />
            </Tooltip>
            <Tooltip title={`${t('planogram.designer.undo')} (Ctrl+Z)`}>
              <Button type="text" icon={<UndoOutlined />} disabled={!editing || !editor.canUndo} aria-label={t('planogram.designer.undo')} onClick={editor.onUndo} />
            </Tooltip>
            <Tooltip title={`${t('planogram.designer.redo')} (Ctrl+Shift+Z)`}>
              <Button type="text" icon={<RedoOutlined />} disabled={!editing || !editor.canRedo} aria-label={t('planogram.designer.redo')} onClick={editor.onRedo} />
            </Tooltip>
            <Button type="primary" icon={<SaveOutlined />} loading={editor.saving} disabled={!editor.dirty} onClick={editor.onSave}>{t('planogram.designer.save')}</Button>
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
          {editor ? (
            // 能改的方案：选着东西时 Esc 是先取消选中。两句叠在同一格里靠右放、宽度按长的那句留，选中前后这一排不变宽
            <span className="planogram-designer-full-esc planogram-designer-full-esc-stack">
              <span className={hasSelection ? undefined : 'planogram-designer-full-placeholder'}><kbd>Esc</kbd> {t('planogram.designer.fullscreen.escDeselect')}</span>
              <span className={hasSelection ? 'planogram-designer-full-placeholder' : undefined}><kbd>Esc</kbd> {t('planogram.designer.fullscreen.escExit')}</span>
            </span>
          ) : (
            <span className="planogram-designer-full-esc"><kbd>Esc</kbd> {t('planogram.designer.fullscreen.escExit')}</span>
          )}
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
          // 上面是看图用的一组；编辑时用这一组盖掉（后写的属性生效）
          {...editProps}
        />
        <div className="planogram-designer-full-hint">{t(editing ? 'planogram.designer.fullscreen.editHint' : 'planogram.designer.fullscreen.hint')}</div>
        {/* 右下角说明现在为什么不能拖：方案只读（带锁），还是自己切到了「看图」。编辑时不放，免得挡住最下面一排商品 */}
        {editing ? null : (
          <div className="planogram-designer-full-readonly">
            {editor ? <EyeOutlined aria-hidden="true" /> : <LockOutlined aria-hidden="true" />} {t(editor ? 'planogram.designer.fullscreen.viewOnly' : 'planogram.designer.fullscreen.readOnly')}
          </div>
        )}
        {/* 拖动、删除之后的读屏播报：下面的页面被盖住、读不出来，这里再报一遍 */}
        {editor ? <div className="planogram-designer-sr" role="status" aria-live="polite">{editor.announce}</div> : null}
      </div>
      {/* 编辑时选中的那件不出卡片：它上方是浮动工具条，按下开始拖的时候卡片也就收起来了 */}
      {hover && hovered && hovered.item.guid !== selectedGuid ? (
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
