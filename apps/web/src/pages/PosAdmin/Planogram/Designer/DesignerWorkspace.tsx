import { DndContext, DragOverlay, PointerSensor, useSensor, useSensors, type DragEndEvent, type DragMoveEvent, type DragStartEvent } from '@dnd-kit/core'
import { Alert, Button, Input, Modal, message } from 'antd'
import { useKeepAliveContext } from 'keepalive-for-react'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useBlocker, useLocation, useNavigate, type BlockerFunction } from 'react-router-dom'
import { duplicatePlan, exportPlan, getPlan, getPlanVersion, listShelfModels, publishPlan } from '../../../../services/planogramService'
import {
  PLANOGRAM_DECK_THICKNESS_MAX_MM,
  PLANOGRAM_DECK_THICKNESS_MIN_MM,
  PLANOGRAM_DECK_THICKNESS_MM,
  PLANOGRAM_MAX_DECKS,
  type PlanogramDeckItemType,
  type PlanogramSnapshotDto,
  type ProductSpecListItemDto,
} from '../../../../types/planogram'
import { resolveDisplayImage } from '../displayImage/displayImage'
import { getImageLastModified } from '../displayImage/imageLastModified'
import { useDisplayImages, usePlanProducts } from '../displayImage/useDisplayImages'
import { downloadTextFile } from '../export/downloadFile'
import { extractConflictDetails, formatNumber, imageReviewPath, PLANOGRAM_PATH, planogramDesignerPath, planogramErrorText, resolvePlanogramError, type ImageReviewFilter, type ResolvedPlanogramError } from '../planogramLogic'
import { exportJsonFileName, stringifyExportFile } from '../transferLogic'
import { useOnReturn } from '../useOnReturn'
import { usePlanogramRequest } from '../usePlanogramRequest'
import BoardCanvas, { type BoardCanvasHandle, type BoardCanvasLabels, type CanvasHintText, type CanvasSnapMode, type DeckMoveBlock, type DeckMoveCommit } from './BoardCanvas'
import { useCanvasZoom, useFrameLoop } from './canvasHooks'
import { conflictText, type ConflictTextEnv } from './conflictText'
import { deckItemAt } from './deckText'
import DesignerHeader from './DesignerHeader'
import DesignerToolbar from './DesignerToolbar'
import FullscreenView, { type FullscreenEditor } from './FullscreenView'
import {
  buildDropHint,
  buildLayoutContext,
  clampInt,
  createDesignerItem,
  deckItemTypeOf,
  deckPlacementConflicts,
  deckRowItems,
  deckSurfaceBelow,
  deckSurfacesOfBay,
  DESIGNER_MIN_EDIT_WIDTH,
  distributeRow,
  DROP_CANDIDATE_GUID,
  findCopyRightSlot,
  findDeck,
  findDeckAppendTarget,
  findFirstFreeSlot,
  isDeckHint,
  MAX_PLAN_ITEMS,
  nextLocateGuid,
  normalizeDecks,
  pickHookForProduct,
  placeOnDeck,
  planBatchAdd,
  planDeckMove,
  primaryConflict,
  removeDeck,
  sortChecklistItems,
  suggestDeckRow,
  type BatchAddEntry,
  type DeckRef,
  type DeckTarget,
  type DesignerItem,
  type DropHint,
} from './designerLogic'
import {
  deckBoxesIn,
  planDragArrange,
  productBoxAt,
  ratePercent,
  type ArrangeCommitPlan,
  type ArrangePlan,
  type ArrangeRejectPlan,
  type ArrangeTarget,
  type CanvasPreviewBox,
} from './dragArrange'
import InspectorPanel from './InspectorPanel'
import ProductLibraryPanel, { LibraryCardBody, type LibraryTab } from './ProductLibraryPanel'
import { isDeckItem, pointToBoard, type LayoutContext } from '../engine/geometry'
import { resolveHookQty } from '../engine/hookQty'
import PublishModal, { type PublishConflictEntry } from './PublishModal'
import { useProductRowsChanged } from './ProductActionsHost'
import { CollapsedRail, useCollapsedPanels } from './SidePanels'
import { SalesRankLegend, TagToneLegend } from './TagModeControl'
import VersionsDrawer from './VersionsDrawer'
import { useDesignerLayout, type DisplayConflict } from './useDesignerLayout'
import { selectDirty, useDesignerStore, useDesignerStoreApi } from './useDesignerStore'
import { useTagInsights } from './useTagInsights'

// 导出弹窗（含 PDF 页面 / 版面图打印模式 / 图片加载）、历史版本预览和图片裁剪都是低频功能：独立异步块，设计器首次打开时不加载
const ExportPdfModal = lazy(() => import('../export/ExportPdfModal'))
const VersionPreview = lazy(() => import('./VersionPreview'))
const CropDialog = lazy(() => import('../displayImage/CropDialog'))

// ---------------------------------------------------------------------------
// 窄屏判断：< 1100 px 只读并提示（设计器需要三栏 + 画布，窄屏上拖拽与点选都不可靠）
// ---------------------------------------------------------------------------

function useNarrowViewport(): boolean {
  const query = `(max-width: ${DESIGNER_MIN_EDIT_WIDTH - 1}px)`
  const subscribe = useCallback((notify: () => void) => {
    if (typeof window === 'undefined' || !window.matchMedia) return () => undefined
    const media = window.matchMedia(query)
    media.addEventListener('change', notify)
    return () => media.removeEventListener('change', notify)
  }, [query])
  const getSnapshot = useCallback(() => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(query).matches : false), [query])
  return useSyncExternalStore(subscribe, getSnapshot, () => false)
}

// ---------------------------------------------------------------------------
// 离开保护：站内跳走前确认（useBlocker）+ 关闭浏览器标签时的原生确认
// ---------------------------------------------------------------------------

function LeaveGuard() {
  const { t } = useTranslation()
  const dirty = useDesignerStore(selectDirty)
  const { active } = useKeepAliveContext()
  const location = useLocation()
  // 本页实例的路径在挂载时确定；保活页面被隐藏后全局地址会变，只有「从本页离开」才拦，别的页面之间的跳转不受影响
  const ownPathRef = useRef(location.pathname)
  const stateRef = useRef({ dirty, active })
  stateRef.current = { dirty, active }

  const blocker = useBlocker(
    useCallback<BlockerFunction>(
      ({ currentLocation, nextLocation }) =>
        stateRef.current.active && stateRef.current.dirty && currentLocation.pathname === ownPathRef.current && nextLocation.pathname !== currentLocation.pathname,
      [],
    ),
  )
  const prompted = useRef(false)
  useEffect(() => {
    if (blocker.state !== 'blocked') {
      prompted.current = false
      return
    }
    if (prompted.current) return
    prompted.current = true
    Modal.confirm({
      title: t('planogram.designer.leave.title'),
      content: t('planogram.designer.leave.content'),
      okText: t('planogram.designer.leave.ok'),
      cancelText: t('planogram.designer.leave.cancel'),
      okButtonProps: { danger: true },
      onOk: () => blocker.proceed?.(),
      onCancel: () => blocker.reset?.(),
    })
  }, [blocker, t])

  useEffect(() => {
    if (!dirty || !active) return undefined
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [active, dirty])
  return null
}

// ---------------------------------------------------------------------------
// 主体
// ---------------------------------------------------------------------------

interface DesignerWorkspaceProps {
  /** Planogram.Edit；没有时整页只读。 */
  canEdit: boolean
  /** Planogram.Manage：发布。 */
  canManage: boolean
  /** Planogram.View：版本历史、导出 PDF。 */
  canView: boolean
  /** 并发冲突后「重新载入」：丢弃本地改动，重新取服务端最新版本。 */
  onReload: () => void
}

interface ActiveDrag {
  item: ProductSpecListItemDto
  hookModelGuid: string
}

/** 编辑快捷键用到的按键信息：React 的合成事件和浏览器的原生事件都满足（全屏看图给的是原生事件）。 */
type EditKeyEvent = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'target' | 'preventDefault'>

const NO_PLAN: ArrangePlan = { kind: 'none' }
/** 右栏数字框里连续改层板的行号时，「那一行已经有层板」的提示只留一条。 */
const DECK_MESSAGE_KEY = 'planogram-deck-move'

function sameHint(a: DropHint | null, b: DropHint | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.ok === b.ok && a.bayIndex === b.bayIndex && a.holeCol === b.holeCol && a.holeRow === b.holeRow && a.productCode === b.productCode
}

/** 设计器主体：必须在 DesignerStoreProvider 内使用（页面入口提供）。 */
export default function DesignerWorkspace({ canEdit, canManage, canView, onReload }: DesignerWorkspaceProps) {
  const { t, i18n } = useTranslation()
  const language = i18n.language
  const navigate = useNavigate()
  const storeApi = useDesignerStoreApi()

  const header = useDesignerStore((state) => state.header)
  const doc = useDesignerStore((state) => state.doc)
  const selectedGuid = useDesignerStore((state) => state.selectedGuid)
  const selectedDeck = useDesignerStore((state) => state.selectedDeck)
  const specs = useDesignerStore((state) => state.specs)
  const hooks = useDesignerStore((state) => state.hooks)
  const shelfModels = useDesignerStore((state) => state.shelfModels)
  const saveStatus = useDesignerStore((state) => state.saveStatus)
  const stale = useDesignerStore((state) => state.stale)
  const canUndo = useDesignerStore((state) => state.past.length > 0)
  const canRedo = useDesignerStore((state) => state.future.length > 0)
  const dirty = useDesignerStore(selectDirty)
  const layout = useDesignerLayout()
  const { ctx, shelf } = layout

  // ---- 批 3：发布 / 版本 / 预览 / 导出 ----
  const [publishOpen, setPublishOpen] = useState(false)
  const [publishBusy, setPublishBusy] = useState(false)
  const [publishFailure, setPublishFailure] = useState<{ total: number; entries: PublishConflictEntry[] } | null>(null)
  /** 别的操作（发布）发现方案状态已变（已发布过 / 已归档）：提示重新载入，沿用 PLANOGRAM_STALE 的重新载入流程。 */
  const [reloadNotice, setReloadNotice] = useState<'alreadyPublished' | 'archived' | null>(null)
  const [versionsOpen, setVersionsOpen] = useState(false)
  const [versionsRefresh, setVersionsRefresh] = useState(0)
  const [preview, setPreview] = useState<PlanogramSnapshotDto | null>(null)
  const [previewLoading, setPreviewLoading] = useState<number | null>(null)
  const [exportTarget, setExportTarget] = useState<{ initialVersion: number | null } | null>(null)
  const [exportingJson, setExportingJson] = useState(false)
  const previewing = preview !== null

  // ---- 只读：没有编辑权限 / 已归档 / 窄屏 ----
  const narrow = useNarrowViewport()
  const archived = header.status === 2
  const readOnly = !canEdit || archived || narrow
  useEffect(() => {
    storeApi.getState().setReadOnly(readOnly)
  }, [readOnly, storeApi])

  // ---- 货架型号目录（工具栏下拉用，启用的 + 当前方案在用的）----
  const shelfRequest = usePlanogramRequest('designer-shelf-models', (signal) => listShelfModels({ isActive: true, page: 1, pageSize: 100 }, signal))
  useEffect(() => {
    if (shelfRequest.data) storeApi.getState().setShelfModels(shelfRequest.data.items)
  }, [shelfRequest.data, storeApi])

  // ---- 视图选项 ----
  const canvasRef = useRef<BoardCanvasHandle | null>(null)
  // 每次打开都一样，不记忆：有商品时把商品范围放到最大，空方案看整板
  const view = useCanvasZoom(canvasRef, doc.items.length > 0 ? 'content' : 'board')
  const [showHoles, setShowHoles] = useState(true)
  const [showRulers, setShowRulers] = useState(true)
  const [showTags, setShowTags] = useState(true)
  // 商品图：每次打开设计器都是开（不记忆上次的选择）
  const [showImages, setShowImages] = useState(true)
  const [showCodes, setShowCodes] = useState(true)
  const [snapMode, setSnapMode] = useState<CanvasSnapMode>('hole')
  const { collapsed, toggle: togglePanel } = useCollapsedPanels()
  const [fullscreen, setFullscreen] = useState(false)
  const closeFullscreen = useCallback(() => setFullscreen(false), [])
  // 全屏看图里是「编辑」还是「看图」：打开页面时是编辑，改过以后在这个页面里一直记着
  const [fullscreenEditing, setFullscreenEditing] = useState(true)
  /** 全屏里那块画布的句柄；全屏关着时是 null。 */
  const fullCanvasRef = useRef<BoardCanvasHandle | null>(null)
  /** 眼下看得见的那块画布：全屏开着是全屏里的，否则是主画布。移动、复制之后要把画面滚到那件商品上，滚的得是这一块。 */
  const shownCanvas = useCallback(() => fullCanvasRef.current ?? canvasRef.current, [])
  // ---- 商品图片：画布、右栏、全屏看图共用一份结果 ----
  const displayImages = useDisplayImages(usePlanProducts(doc.items, specs))
  /** 正在「调整图片」的商品。 */
  const [cropCode, setCropCode] = useState<string | null>(null)
  const closeCrop = useCallback(() => setCropCode(null), [])
  /** 刚更新过的商品行，商品库照着换掉自己手里的旧行。 */
  const [changedRows, setChangedRows] = useState<readonly ProductSpecListItemDto[]>([])
  const handleRowsChanged = useCallback((rows: ProductSpecListItemDto[]) => {
    // 图片跟着商品走，已经单独存好了：只更新商品资料，不算方案有改动
    storeApi.getState().registerSpecs(rows)
    setChangedRows(rows)
  }, [storeApi])
  // 右栏「零售价和等级」卡片改了价格 / 等级之后，也走这条回写（商品库跟着换掉旧行）
  useProductRowsChanged(handleRowsChanged)
  // ---- 切到别的页签再回来 ----
  const { active } = useKeepAliveContext()
  // 全屏看图和裁剪弹窗都盖在整个页面上（挂在 body 下）：切走时一定要收掉，否则会挡住别的页面
  useEffect(() => {
    if (active) return
    setFullscreen(false)
    setCropCode(null)
  }, [active])
  // ---- 价签内容（价格 / 销量）与下架、断货底色：主画布、右栏、全屏看图共用一份；它不属于方案内容，只读方案也能切 ----
  const tagInsights = useTagInsights(doc.items, active)
  // 最常见的是去校对页确认了图片再回来。取不到就先用手里的：之后拿旧内容去存图片，后端会核对出来、不保存
  useOnReturn(active, () => {
    // 离开这段时间里商品可能在仓库那边下架 / 恢复了，销量也在涨：一起重新取
    tagInsights.reload()
    getPlan(header.guid).then(
      (detail) => {
        storeApi.getState().refreshProducts(detail)
        setChangedRows(detail.productSpecs)
      },
      () => undefined,
    )
  })
  /** 商品库切回来重新取到的行：刚放上画布、还没保存进方案的商品，上面那次取不到，从这里更新。 */
  const handleLibraryRefreshed = useCallback((rows: readonly ProductSpecListItemDto[]) => {
    const { specs: known, registerSpecs } = storeApi.getState()
    registerSpecs(rows.filter((row) => known[row.productCode]))
  }, [storeApi])
  /** 多选「添加到方案」的落点预览（鼠标移到按钮上时）。 */
  const [batchPreview, setBatchPreview] = useState<CanvasPreviewBox[] | null>(null)
  const [libraryTab, setLibraryTab] = useState<LibraryTab>('products')
  const [announce, setAnnounce] = useState('')
  const rootRef = useRef<HTMLDivElement | null>(null)

  // 启用中的挂钩型号与「当前挂钩」（左栏选择，新放的商品没有默认挂钩时用它）
  const activeHooks = useMemo(() => hooks.filter((hook) => hook.isActive), [hooks])
  const [currentHookPick, setCurrentHookPick] = useState<string | null>(null)
  const currentHookGuid = useMemo(() => {
    if (currentHookPick && activeHooks.some((hook) => hook.guid === currentHookPick)) return currentHookPick
    // 默认：第一个双钩带价签的型号（设计图的默认），没有就取第一个启用的
    return (activeHooks.find((hook) => hook.prongCount === 2 && hook.hasPriceTagArm) ?? activeHooks[0])?.guid ?? null
  }, [activeHooks, currentHookPick])
  // 「层板摆放」：左栏「当前挂钩」选了它以后，新放的商品摆到层板 / 底板上，不用挂钩（每次打开设计器都是挂钩方式，不记忆）
  const [placeOnDeckMode, setPlaceOnDeckMode] = useState(false)
  // 「层板平放」：新放到层板 / 底板上的商品是平放的（片材、卡纸这类一层一叠的商品）；只在层板摆放时有意义
  const [placeFlatMode, setPlaceFlatMode] = useState(false)
  const handlePlaceOnDeckChange = useCallback((onDeck: boolean, flat = false) => {
    setPlaceOnDeckMode(onDeck)
    setPlaceFlatMode(onDeck && flat)
  }, [])
  /** 新放的层板商品是立放 (2) 还是平放 (3)。 */
  const deckItemType: PlanogramDeckItemType = placeFlatMode ? 3 : 2

  const placedCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const item of doc.items) counts.set(item.productCode, (counts.get(item.productCode) ?? 0) + 1)
    return counts
  }, [doc.items])

  const textEnv: ConflictTextEnv = useMemo(
    () => ({ bayCount: doc.bayCount, gapXMm: doc.gapXMm, gapYMm: doc.gapYMm, holeCols: shelf?.holeCols ?? 0, holeRows: shelf?.holeRows ?? 0 }),
    [doc.bayCount, doc.gapXMm, doc.gapYMm, shelf?.holeCols, shelf?.holeRows],
  )
  const conflictLabel = useCallback((conflict: DisplayConflict) => conflictText(t, conflict, textEnv), [t, textEnv])

  // 商品显示名：英文界面优先英文名。新加的商品参数还没进 store 时直接用手里的参数行（不要回退成货号）
  const itemLabel = useCallback((info: ProductSpecListItemDto | undefined, code: string) => {
    if (!info) return code
    return language.toLowerCase().startsWith('en') && info.englishName ? info.englishName : info.productName || code
  }, [language])

  // ---- 画布文案 ----
  const labels = useMemo<BoardCanvasLabels>(() => ({
    group: t('planogram.designer.canvas.aria'),
    bayTitle: (bay, widthMm) => t('planogram.designer.canvas.bayTitle', { bay, width: formatNumber(widthMm) }),
    base: t('planogram.designer.canvas.base', { depth: formatNumber(shelf?.baseDepthMm ?? 0) }),
    specChanged: t('planogram.designer.inspector.specChanged'),
    float: {
      aria: t('planogram.designer.float.aria'),
      copyRight: t('planogram.designer.float.copyRight'),
      distribute: t('planogram.designer.float.distribute'),
      remove: t('planogram.designer.float.remove'),
    },
    itemTitle: ({ name, code, qty, bay, col, row, conflicts, specChanged, onDeck }) =>
      [
        // 层板商品：col 是这一层左起第几个，row 是层板所在的行（0 = 底板）
        onDeck
          ? t('planogram.designer.deck.itemTitle', { name, code, qty, at: deckItemAt(t, { bayIndex: bay, holeRow: row, holeCol: col }) })
          : t('planogram.designer.canvas.itemTitle', { name, code, qty, bay, col, row }),
        ...conflicts,
        specChanged ? t('planogram.designer.inspector.specChanged') : '',
      ].filter(Boolean).join(' | '),
    deckTitle: ({ bay, row, thicknessMm, count }) => t('planogram.designer.deck.title', { bay, row, thickness: formatNumber(thicknessMm), count }),
  }), [shelf?.baseDepthMm, t])

  const announceText = useCallback((text: string) => setAnnounce(text), [])

  // ---- 构造一个包含「新商品参数」的临时布局上下文：新商品的参数还没进 store，拖入判定与找空位要先算它 ----
  const ctxWithSpec = useCallback((item: ProductSpecListItemDto) => {
    if (!shelf) return null
    return buildLayoutContext({ shelf, hooks, specs: { ...specs, [item.productCode]: item }, bayCount: doc.bayCount, gapXMm: doc.gapXMm, gapYMm: doc.gapYMm, decks: doc.decks })
  }, [doc.bayCount, doc.decks, doc.gapXMm, doc.gapYMm, hooks, shelf, specs])

  // ---- 新增 / 复制 / 均分 / 删除 ----
  const addProduct = useCallback((item: ProductSpecListItemDto, slot: { bayIndex: number; holeCol: number; holeRow: number }, hookModelGuid: string, perHookQty: number | null = null) => {
    const state = storeApi.getState()
    if (state.doc.items.length >= MAX_PLAN_ITEMS) {
      message.warning(t('planogram.designer.messages.tooManyItems', { count: MAX_PLAN_ITEMS }))
      return false
    }
    state.addItem(createDesignerItem({ productCode: item.productCode, hookModelGuid, ...slot, perHookQty }), item)
    return true
  }, [storeApi, t])

  /** 层板摆放时新商品先往哪一层放：选中的层板，或选中的层板商品所在的那一层；都没有就从第 1 节最上面一层找起。 */
  const preferredDeck = useCallback((): DeckRef | null => {
    const state = storeApi.getState()
    if (state.selectedDeck) return state.selectedDeck
    const selected = state.selectedGuid ? state.doc.items.find((candidate) => candidate.guid === state.selectedGuid) : undefined
    return selected && isDeckItem(selected) ? { bayIndex: selected.bayIndex, holeRow: selected.holeRow } : null
  }, [storeApi])

  /** 左栏「＋」/ 回车：放到第一个能放下的空位（不依赖拖拽，键盘用户也能用）。 */
  const handleAdd = useCallback((item: ProductSpecListItemDto) => {
    if (readOnly) return
    const context = ctxWithSpec(item)
    if (placeOnDeckMode) {
      // 层板摆放：接在选中的那一层最后面；那一层放不下就往下一层、下一节找
      const state = storeApi.getState()
      if (!context) {
        message.warning(t('planogram.designer.messages.noShelf'))
        return
      }
      if (state.doc.items.length >= MAX_PLAN_ITEMS) {
        message.warning(t('planogram.designer.messages.tooManyItems', { count: MAX_PLAN_ITEMS }))
        return
      }
      const target = findDeckAppendTarget(context, state.doc.items, item.productCode, preferredDeck(), deckItemType)
      if (!target) {
        message.warning(t('planogram.designer.messages.noDeckRoom'))
        return
      }
      const created = createDesignerItem({ productCode: item.productCode, hookModelGuid: '', itemType: deckItemType, bayIndex: target.bayIndex, holeCol: target.index + 1, holeRow: target.holeRow })
      state.registerSpecs([item])
      state.replaceItems(placeOnDeck(state.doc.items, created, target), created.guid)
      announceText(t('planogram.designer.messages.addedOnDeck', { name: itemLabel(item, item.productCode), at: deckItemAt(t, created) }))
      canvasRef.current?.scrollToItem(created.guid)
      return
    }
    const hookModelGuid = pickHookForProduct(item.spec?.defaultHookGuid, activeHooks, currentHookGuid)
    if (!hookModelGuid || !context) {
      message.warning(t('planogram.designer.messages.noHook'))
      return
    }
    const slot = findFirstFreeSlot(context, doc.items, { productCode: item.productCode, hookModelGuid })
    if (!slot) {
      message.warning(t('planogram.designer.messages.noRoom'))
      return
    }
    if (addProduct(item, slot, hookModelGuid)) {
      announceText(t('planogram.designer.messages.added', { name: itemLabel(item, item.productCode), bay: slot.bayIndex, col: slot.holeCol, row: slot.holeRow }))
      canvasRef.current?.scrollToItem(storeApi.getState().selectedGuid ?? '')
    }
  }, [activeHooks, addProduct, announceText, ctxWithSpec, currentHookGuid, deckItemType, doc.items, itemLabel, placeOnDeckMode, preferredDeck, readOnly, storeApi, t])

  // ---- 多选添加：按勾选顺序逐个找第一个空位（与单个「＋」同一规则），整批一次撤销 ----
  const batchContext = useCallback((list: readonly ProductSpecListItemDto[]) => {
    if (!shelf) return null
    const merged: Record<string, ProductSpecListItemDto> = { ...specs }
    for (const item of list) merged[item.productCode] = item
    return buildLayoutContext({ shelf, hooks, specs: merged, bayCount: doc.bayCount, gapXMm: doc.gapXMm, gapYMm: doc.gapYMm, decks: doc.decks })
  }, [doc.bayCount, doc.decks, doc.gapXMm, doc.gapYMm, hooks, shelf, specs])
  const batchEntries = useCallback((list: readonly ProductSpecListItemDto[]) => list.map<BatchAddEntry>((item) => (placeOnDeckMode
    ? { productCode: item.productCode, hookModelGuid: null, onDeck: true, flat: placeFlatMode }
    : { productCode: item.productCode, hookModelGuid: pickHookForProduct(item.spec?.defaultHookGuid, activeHooks, currentHookGuid) })), [activeHooks, currentHookGuid, placeFlatMode, placeOnDeckMode])

  const handlePreviewMany = useCallback((list: readonly ProductSpecListItemDto[] | null) => {
    const context = list && list.length > 0 && !readOnly ? batchContext(list) : null
    if (!list || !context) {
      setBatchPreview(null)
      return
    }
    const current = storeApi.getState().doc.items
    const outcomes = planBatchAdd(context, current, batchEntries(list), { makeGuid: (index) => `preview-${index}`, preferredDeck: preferredDeck() })
    const added = outcomes.flatMap((outcome) => (outcome.status === 'ok' ? [outcome.item] : []))
    // 层板商品的位置取决于同一层的其它商品：按「都加完以后」的整份明细算
    const deckBoxes = deckBoxesIn(context, [...current, ...added], added.filter(isDeckItem).map((item) => item.guid))
    setBatchPreview(outcomes.flatMap((outcome, index) => {
      if (outcome.status !== 'ok') return []
      const box = isDeckItem(outcome.item) ? deckBoxes.get(outcome.item.guid) : productBoxAt(context, outcome.item, outcome.slot)
      return box ? [{ ...box, key: `batch-${index}`, tone: 'ghost' as const }] : []
    }))
  }, [batchContext, batchEntries, preferredDeck, readOnly, storeApi])

  const handleAddMany = useCallback((list: readonly ProductSpecListItemDto[]): string[] => {
    setBatchPreview(null)
    const all = list.map((item) => item.productCode)
    if (readOnly || list.length === 0) return all
    const context = batchContext(list)
    const entries = batchEntries(list)
    if (!context || entries.every((entry) => !entry.onDeck && !entry.hookModelGuid)) {
      message.warning(t('planogram.designer.messages.noHook'))
      return all
    }
    const state = storeApi.getState()
    const outcomes = planBatchAdd(context, state.doc.items, entries, { preferredDeck: preferredDeck() })
    const added = outcomes.flatMap((outcome) => (outcome.status === 'ok' ? [outcome.item] : []))
    const remaining = list.filter((_, index) => outcomes[index].status !== 'ok').map((item) => item.productCode)
    if (added.length === 0) {
      message.warning(outcomes.some((outcome) => outcome.status === 'tooMany')
        ? t('planogram.designer.messages.tooManyItems', { count: MAX_PLAN_ITEMS })
        : t('planogram.designer.messages.batchNone', { count: list.length }))
      return remaining
    }
    state.registerSpecs(list.filter((_, index) => outcomes[index].status === 'ok'))
    state.replaceItems([...state.doc.items, ...added], added[added.length - 1].guid)
    const afterDoc = storeApi.getState().doc
    const text = remaining.length === 0
      ? t('planogram.designer.messages.batchAdded', { count: added.length })
      : outcomes.some((outcome) => outcome.status === 'tooMany')
        ? t('planogram.designer.messages.batchTooMany', { added: added.length, failed: remaining.length, max: MAX_PLAN_ITEMS })
        : t('planogram.designer.messages.batchPartial', { added: added.length, failed: remaining.length })
    // 提示里带「撤销」：只在整批添加之后没有别的改动时才撤销，避免撤掉后来的编辑
    const key = `planogram-batch-${Date.now()}`
    const undoBatch = () => {
      const current = storeApi.getState()
      if (current.doc === afterDoc) current.undo()
      message.destroy(key)
    }
    message.open({
      key,
      type: remaining.length > 0 ? 'warning' : 'success',
      duration: remaining.length > 0 ? 8 : 4,
      content: (
        <span>
          {text}
          <Button type="link" size="small" className="planogram-inline-link" onClick={undoBatch}>{t('planogram.designer.messages.batchUndo')}</Button>
        </span>
      ),
    })
    announceText(text)
    window.requestAnimationFrame(() => canvasRef.current?.scrollToItem(added[0].guid))
    return remaining
  }, [announceText, batchContext, batchEntries, preferredDeck, readOnly, storeApi, t])

  const handleCopyRight = useCallback(() => {
    if (readOnly || !ctx || !selectedGuid) return
    const source = doc.items.find((item) => item.guid === selectedGuid)
    if (!source) return
    if (isDeckItem(source)) {
      // 摆在层板上的商品：紧挨着在它后面再摆一个同款，这一层后面的依次后移
      if (doc.items.length >= MAX_PLAN_ITEMS) {
        message.warning(t('planogram.designer.messages.tooManyItems', { count: MAX_PLAN_ITEMS }))
        return
      }
      const index = deckRowItems(doc.items, source).findIndex((item) => item.guid === source.guid) + 1
      const copy = createDesignerItem({ productCode: source.productCode, hookModelGuid: '', itemType: deckItemTypeOf(source), bayIndex: source.bayIndex, holeCol: index + 1, holeRow: source.holeRow, perHookQty: source.perHookQty })
      const next = placeOnDeck(doc.items, copy, { bayIndex: source.bayIndex, holeRow: source.holeRow, index })
      // 放进去以后这一层排不下、净高不够或把后面的挤出去：不复制
      if (deckPlacementConflicts(ctx, doc.items, next, copy.guid).length > 0) {
        message.warning(t('planogram.designer.messages.copyOnDeckNone'))
        return
      }
      storeApi.getState().replaceItems(next, copy.guid)
      announceText(t('planogram.designer.messages.copiedOnDeck', { at: deckItemAt(t, copy) }))
      shownCanvas()?.scrollToItem(copy.guid)
      return
    }
    const slot = findCopyRightSlot(ctx, doc.items, selectedGuid)
    if (!slot) {
      message.warning(t('planogram.designer.messages.copyRightNone'))
      return
    }
    const info = specs[source.productCode]
    if (!info) return
    if (addProduct(info, slot, source.hookModelGuid, source.perHookQty)) {
      announceText(t('planogram.designer.messages.copied', { bay: slot.bayIndex, col: slot.holeCol, row: slot.holeRow }))
      shownCanvas()?.scrollToItem(storeApi.getState().selectedGuid ?? '')
    }
  }, [addProduct, announceText, ctx, doc.items, readOnly, selectedGuid, shownCanvas, specs, storeApi, t])

  const handleDistribute = useCallback(() => {
    if (readOnly || !ctx || !selectedGuid) return
    const result = distributeRow(ctx, doc.items, selectedGuid)
    if (!result.ok) {
      const key = {
        tooFew: 'planogram.designer.messages.distributeTooFew',
        noRoom: 'planogram.designer.messages.distributeNoRoom',
        conflict: 'planogram.designer.messages.distributeConflict',
        invalid: 'planogram.designer.messages.distributeInvalid',
      }[result.reason]
      message.warning(t(key))
      return
    }
    if (result.moved === 0) {
      message.info(t('planogram.designer.messages.distributeSame'))
      return
    }
    storeApi.getState().replaceItems(result.items, selectedGuid)
    announceText(t('planogram.designer.messages.distributed', { count: result.moved }))
  }, [announceText, ctx, doc.items, readOnly, selectedGuid, storeApi, t])

  /** 全屏看图里删了东西：弹一条带「撤销」的提示。那里没有右栏和清单可以对照，误删了要一眼看得出、一步收得回。 */
  const offerUndoRemove = useCallback((text: string) => {
    const afterDoc = storeApi.getState().doc
    const key = `planogram-remove-${Date.now()}`
    // 只在删除之后没有别的改动时才撤销，避免撤掉后来的编辑（和整批添加的「撤销」一个做法）
    const undoRemove = () => {
      const current = storeApi.getState()
      if (current.doc === afterDoc) current.undo()
      message.destroy(key)
    }
    message.open({
      key,
      type: 'info',
      duration: 6,
      content: (
        <span>
          {text}
          <Button type="link" size="small" className="planogram-inline-link planogram-designer-undo" onClick={undoRemove}>{t('planogram.designer.messages.batchUndo')}</Button>
        </span>
      ),
    })
  }, [storeApi, t])

  const handleRemove = useCallback(() => {
    if (readOnly) return
    const state = storeApi.getState()
    if (state.selectedDeck) {
      // 选中的是层板：连同摆在上面的商品一起删（一个撤销快照，撤销一步都回来）
      const result = removeDeck(state.doc.decks, state.doc.items, state.selectedDeck)
      if (result.decks === state.doc.decks) return
      state.replaceLayout({ decks: result.decks, items: result.items }, { selectDeck: null })
      const text = result.removedItems > 0
        ? t('planogram.designer.messages.deckRemovedWithItems', { count: result.removedItems })
        : t('planogram.designer.messages.deckRemoved')
      // 带着商品一起删的要明说，免得没注意到；全屏里一律提示，并带「撤销」
      if (fullscreen) offerUndoRemove(text)
      else if (result.removedItems > 0) message.info(text)
      announceText(text)
      return
    }
    if (!selectedGuid) return
    const removed = state.doc.items.find((item) => item.guid === selectedGuid)
    state.removeItem(selectedGuid)
    announceText(t('planogram.designer.messages.removed'))
    if (fullscreen && removed) {
      // 说清楚拿掉的是哪一件（货号 + 名称）：这是从方案里拿掉，商品资料不受影响
      const info = state.specs[removed.productCode]
      const code = info?.itemNumber || removed.productCode
      offerUndoRemove(t('planogram.designer.fullscreen.removed', { name: info ? `${code} ${itemLabel(info, removed.productCode)}` : code }))
    }
  }, [announceText, fullscreen, itemLabel, offerUndoRemove, readOnly, selectedGuid, storeApi, t])

  // ---- 层板：加、移、改厚度（删除走上面的 handleRemove） ----
  /** 画面正中间是第几节：什么都没选时，新层板加在正在看的那一节。 */
  const visibleBay = useCallback(() => {
    if (!ctx) return 1
    const rect = rootRef.current?.querySelector('.planogram-designer-canvas-scroll')?.getBoundingClientRect()
    const point = rect ? canvasRef.current?.clientToShelfPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) : null
    return point ? pointToBoard(ctx.shelf, ctx.bayCount, point.xMm, point.yMm).bayIndex : 1
  }, [ctx])

  const handleAddDeck = useCallback(() => {
    if (readOnly || !ctx) return
    const state = storeApi.getState()
    if (state.doc.decks.length >= PLANOGRAM_MAX_DECKS) {
      message.warning(t('planogram.designer.messages.deckTooMany', { count: PLANOGRAM_MAX_DECKS }))
      return
    }
    // 加在选中的层板 / 商品所在的那一节；什么都没选时加在画面正中间的那一节。行号取这一节最大空档的正中间
    const selected = state.selectedGuid ? state.doc.items.find((item) => item.guid === state.selectedGuid) : undefined
    const bayIndex = clampInt(state.selectedDeck?.bayIndex ?? selected?.bayIndex ?? visibleBay(), 1, state.doc.bayCount)
    const holeRow = suggestDeckRow(ctx, state.doc.items, bayIndex)
    if (holeRow === null) {
      message.warning(t('planogram.designer.messages.deckNoRow'))
      return
    }
    const deck = { bayIndex, holeRow, thicknessMm: PLANOGRAM_DECK_THICKNESS_MM }
    state.replaceLayout({ decks: normalizeDecks([...state.doc.decks, deck]) }, { selectDeck: deck })
    announceText(t('planogram.designer.messages.deckAdded', { bay: bayIndex, row: holeRow }))
    canvasRef.current?.scrollToDeck(deck)
  }, [announceText, ctx, readOnly, storeApi, t, visibleBay])

  /** 把一块层板移到另一行 / 另一节（方向键、右栏）：会压到商品也照移，之后标红；那里已经有层板就不动。 */
  const moveDeckTo = useCallback((from: DeckRef, to: DeckRef, coalesce?: string) => {
    if (readOnly || !ctx) return
    const state = storeApi.getState()
    // 层板清单以 store 里最新的为准：连按方向键时，上一次移动可能还没重新渲染
    const context: LayoutContext = { ...ctx, decks: state.doc.decks }
    const plan = planDeckMove(context, state.doc.items, from, to)
    if (plan.kind === 'noop') return
    if (plan.kind === 'occupied') {
      message.open({ key: DECK_MESSAGE_KEY, type: 'warning', content: t('planogram.designer.messages.deckOccupied') })
      return
    }
    state.replaceLayout({ decks: plan.decks, items: plan.items }, { selectDeck: to, coalesce })
    announceText(t('planogram.designer.hint.deckRow', { row: to.holeRow }))
    shownCanvas()?.scrollToDeck(to)
  }, [announceText, ctx, readOnly, shownCanvas, storeApi, t])

  /** 右栏数字框改选中层板的节 / 行：连续输入合并成一个撤销快照。 */
  const handleInspectorMoveDeck = useCallback((to: DeckRef) => {
    const from = storeApi.getState().selectedDeck
    if (from) moveDeckTo(from, to, 'deck-move')
  }, [moveDeckTo, storeApi])

  const handleDeckThickness = useCallback((thicknessMm: number) => {
    if (readOnly) return
    const state = storeApi.getState()
    const deck = state.selectedDeck ? findDeck(state.doc.decks, state.selectedDeck) : undefined
    const value = clampInt(thicknessMm, PLANOGRAM_DECK_THICKNESS_MIN_MM, PLANOGRAM_DECK_THICKNESS_MAX_MM)
    if (!deck || deck.thicknessMm === value) return
    state.replaceLayout({ decks: state.doc.decks.map((candidate) => (candidate === deck ? { ...candidate, thicknessMm: value } : candidate)) }, { coalesce: 'deck-thickness' })
  }, [readOnly, storeApi])

  // 画布上拖动层板：松手在能放的一行才会到这里（放不了的走 handleRejectDeckMove）
  const handleDragDeck = useCallback((_from: DeckRef, to: DeckRef, plan: DeckMoveCommit) => {
    storeApi.getState().replaceLayout({ decks: plan.decks, items: plan.items }, { selectDeck: to })
    announceText(t('planogram.designer.hint.deckRow', { row: to.holeRow }))
  }, [announceText, storeApi, t])

  const handleRejectDeckMove = useCallback((reason: DeckMoveBlock) => {
    message.warning(t(reason === 'occupied' ? 'planogram.designer.messages.deckOccupied' : 'planogram.designer.messages.deckMoveConflict'))
  }, [t])

  const describeDeckMove = useCallback((to: DeckRef, state: 'ok' | DeckMoveBlock): CanvasHintText => {
    if (state === 'ok') return { ok: true, line1: `✓ ${t('planogram.designer.hint.deckRow', { row: to.holeRow })}` }
    if (state === 'occupied') return { ok: false, line1: `✕ ${t('planogram.designer.messages.deckOccupied')}` }
    return { ok: false, line1: `✕ ${t('planogram.designer.hint.deckRowBlocked', { row: to.holeRow })}` }
  }, [t])

  /** 方向键移动摆在层板上的商品：← → 和同一层的邻居换位，↑ ↓ 换到上一层 / 下一层（接在最后）。放下去有冲突也照放，之后标红。 */
  const moveDeckItemByKey = useCallback((item: DesignerItem, dx: number, dy: number) => {
    if (!ctx) return
    const state = storeApi.getState()
    let target: DeckTarget
    if (dx !== 0) {
      const row = deckRowItems(state.doc.items, item)
      const index = row.findIndex((candidate) => candidate.guid === item.guid) + dx
      if (index < 0 || index >= row.length) return
      target = { bayIndex: item.bayIndex, holeRow: item.holeRow, index }
    } else {
      const context: LayoutContext = { ...ctx, decks: state.doc.decks }
      const surfaces = deckSurfacesOfBay(context, item.bayIndex)
      const at = surfaces.findIndex((surface) => surface.holeRow === item.holeRow)
      let next: DeckRef | undefined
      if (at >= 0) next = surfaces[at + dy]
      // 所在的那一行没有层板（层板被删了）：只能往下，落到下面最近的一层
      else if (dy > 0) next = { bayIndex: item.bayIndex, holeRow: deckSurfaceBelow(context, item.bayIndex, context.shelf.firstHoleTopMm + (item.holeRow - 1) * context.shelf.holePitchYMm).holeRow }
      if (!next) return
      target = { ...next, index: deckRowItems(state.doc.items, next).length }
    }
    const items = placeOnDeck(state.doc.items, item, target)
    state.replaceItems(items, item.guid)
    announceText(t('planogram.designer.messages.movedOnDeck', { at: deckItemAt(t, items.find((candidate) => candidate.guid === item.guid) ?? item) }))
    shownCanvas()?.scrollToItem(item.guid)
  }, [announceText, ctx, shownCanvas, storeApi, t])

  // ---- 冲突定位 ----
  const locate = useCallback((guid?: string) => {
    const target = guid ?? nextLocateGuid(layout.locateList, selectedGuid)
    if (!target) return
    storeApi.getState().select(target)
    canvasRef.current?.scrollToItem(target)
  }, [layout.locateList, selectedGuid, storeApi])

  // ---- 对调 / 插入：提示文案与提交 ----
  const nameOfGuid = useCallback((guid: string) => {
    const item = storeApi.getState().doc.items.find((candidate) => candidate.guid === guid)
    return item ? itemLabel(specs[item.productCode], item.productCode) : ''
  }, [itemLabel, specs, storeApi])
  // 拖动气泡里用货号指明压住的是哪件：同系列商品名前缀往往一样（「Tissue Paper …」），截短后分不出；画布方块上印的也是货号
  const codeOfGuid = useCallback((guid: string) => {
    const item = storeApi.getState().doc.items.find((candidate) => candidate.guid === guid)
    if (!item) return ''
    return specs[item.productCode]?.itemNumber || item.productCode
  }, [specs, storeApi])
  const targetsText = useCallback((targets: readonly ArrangeTarget[]) => targets
    .map((target) => t('planogram.designer.hint.target', { name: codeOfGuid(target.guid), rate: ratePercent(target.rate) }))
    .join(t('planogram.designer.hint.listSep')), [codeOfGuid, t])
  const insertSummary = useCallback((plan: Extract<ArrangePlan, { kind: 'insert' }>) => [
    plan.shiftCount > 0 ? t('planogram.designer.hint.shiftCount', { count: plan.shiftCount }) : null,
    plan.wrapCount > 0 ? t('planogram.designer.hint.wrapCount', { count: plan.wrapCount }) : null,
  ].filter(Boolean).join(t('planogram.designer.hint.partSep')), [t])
  const rejectArrangeText = useCallback((plan: ArrangeRejectPlan, key: 'hint' | 'messages') => {
    if (plan.onDeck) {
      // 摆到层板上放不了：这一层排不下 / 净高不够 / 挤到别的商品
      if (plan.reason === 'noRoom') return t(key === 'hint' ? 'planogram.designer.hint.deckNoRoom' : 'planogram.designer.messages.deckNoRoom')
      if (plan.reason === 'tooTall') return t(key === 'hint' ? 'planogram.designer.hint.deckTooTall' : 'planogram.designer.messages.deckTooTall')
      return t(key === 'hint' ? 'planogram.designer.hint.deckConflict' : 'planogram.designer.messages.deckConflict')
    }
    if (plan.reason === 'noRoom') return t(`planogram.designer.${key}.arrangeNoRoom`)
    return t(plan.action === 'swap' ? `planogram.designer.${key}.arrangeSwapConflict` : `planogram.designer.${key}.arrangeInsertConflict`)
  }, [t])

  const handleArrange = useCallback((plan: ArrangeCommitPlan, draggedGuid: string, added = false) => {
    const draggedName = nameOfGuid(draggedGuid)
    let text: string
    if (plan.kind === 'swap') {
      text = t('planogram.designer.messages.swapped', { a: draggedName, b: nameOfGuid(plan.target.guid) })
    } else if (plan.onDeck) {
      // 摆到层板 / 底板上：说清楚落在哪一层的第几个（added = 从商品库新拖进来的）
      const moved = plan.items.find((item) => item.guid === draggedGuid)
      const at = moved ? deckItemAt(t, moved) : ''
      text = added && moved
        ? t('planogram.designer.messages.addedOnDeck', { name: itemLabel(storeApi.getState().specs[moved.productCode], moved.productCode), at })
        : t('planogram.designer.messages.movedOnDeck', { at })
    } else {
      const summary = insertSummary(plan)
      text = [t('planogram.designer.messages.inserted', { name: draggedName }), summary].filter(Boolean).join(t('planogram.designer.hint.partSep'))
    }
    storeApi.getState().replaceItems(plan.items, draggedGuid)
    announceText(text)
    // 有商品被换到下一行时明确提示（不在视线里，容易没注意到）
    if (plan.kind === 'insert' && plan.wrapCount > 0) message.info(text)
  }, [announceText, insertSummary, itemLabel, nameOfGuid, storeApi, t])

  const handleRejectArrange = useCallback((plan: ArrangeRejectPlan) => {
    message.warning(rejectArrangeText(plan, 'messages'))
  }, [rejectArrangeText])

  // ---- 落点提示文案 ----
  const describeHint = useCallback((hint: DropHint, plan: ArrangePlan = NO_PLAN): CanvasHintText => {
    if (isDeckHint(hint)) {
      // 落在层板 / 底板上：没有孔位，说的是「哪一层的左起第几个」
      const at = deckItemAt(t, hint)
      if (plan.kind === 'noop') return { ok: true, line1: `↺ ${t('planogram.designer.hint.noop')}` }
      if (plan.kind === 'reject') return { ok: false, line1: `✕ ${rejectArrangeText(plan, 'hint')}`, line2: at }
      if (!hint.ok) {
        // 「自由」吸附：放下去有冲突也照放（之后标红），气泡如实说明
        const primary = primaryConflict(hint.conflicts)
        return { ok: false, line1: `✕ ${t('planogram.designer.hint.free')}  ${at}`, line2: primary ? conflictText(t, primary, textEnv) : undefined }
      }
      const dragging = dragRef.current?.item
      const info = specs[hint.productCode] ?? (dragging?.productCode === hint.productCode ? dragging : undefined)
      const spec = info?.spec
      return {
        ok: true,
        line1: `✓ ${t('planogram.designer.hint.ok')}  ${at}`,
        line2: [
          itemLabel(info, hint.productCode),
          spec ? `${formatNumber(spec.widthMm)}×${formatNumber(spec.heightMm)}` : null,
          plan.kind === 'insert' && plan.shiftCount > 0 ? t('planogram.designer.hint.shiftCount', { count: plan.shiftCount }) : null,
        ].filter(Boolean).join(' · '),
      }
    }
    if (plan.kind === 'swap') {
      return { ok: true, line1: `⇄ ${t('planogram.designer.hint.swap', { target: targetsText([plan.target]) })}`, line2: t('planogram.designer.hint.swapDetail') }
    }
    if (plan.kind === 'insert') {
      const where = t(plan.position === 'between' ? 'planogram.designer.hint.insertBetween' : plan.position === 'before' ? 'planogram.designer.hint.insertBefore' : 'planogram.designer.hint.insertAfter')
      return {
        ok: true,
        line1: `↦ ${t('planogram.designer.hint.insert', { targets: targetsText(plan.targets) })}`,
        line2: [where, insertSummary(plan)].filter(Boolean).join(t('planogram.designer.hint.partSep')),
      }
    }
    if (plan.kind === 'reject') return { ok: false, line1: `✕ ${rejectArrangeText(plan, 'hint')}`, line2: targetsText(plan.targets) }
    if (plan.kind === 'noop') return { ok: true, line1: `↺ ${t('planogram.designer.hint.noop')}` }
    const at = t('planogram.designer.hint.at', { bay: hint.bayIndex, col: hint.holeCol, row: hint.holeRow })
    // 从左栏拖入的新商品，参数还没进 store：用正在拖动的那一行
    const dragging = dragRef.current?.item
    const info = specs[hint.productCode] ?? (dragging?.productCode === hint.productCode ? dragging : undefined)
    if (hint.ok) {
      const spec = info?.spec
      const hook = hooks.find((candidate) => candidate.guid === hint.hookModelGuid)
      const qty = hook && spec ? resolveHookQty(hook, spec.depthMm, spec.hookQtyOverrides).effective : 0
      const name = itemLabel(info, hint.productCode)
      return {
        ok: true,
        line1: `✓ ${t('planogram.designer.hint.ok')}  ${at}`,
        line2: spec ? [name, `${formatNumber(spec.widthMm)}×${formatNumber(spec.heightMm)}`, qty > 0 ? t('planogram.designer.library.perHook', { count: qty }) : null].filter(Boolean).join(' · ') : name,
      }
    }
    const primary = primaryConflict(hint.conflicts)
    // 「自由」吸附：不可放的位置也会放下（之后标红），气泡如实说明，不再写「不可放置」
    const label = snapMode === 'free' ? t('planogram.designer.hint.free') : t('planogram.designer.hint.no')
    return { ok: false, line1: `✕ ${label}  ${at}`, line2: primary ? conflictText(t, primary, textEnv) : undefined }
  }, [hooks, insertSummary, itemLabel, rejectArrangeText, snapMode, specs, t, targetsText, textEnv])

  const handleRejectMove = useCallback((hint: DropHint) => {
    const primary = primaryConflict(hint.conflicts)
    message.warning(t('planogram.designer.messages.rejected', { reason: primary ? conflictText(t, primary, textEnv) : '' }))
  }, [t, textEnv])

  const handleMoveItem = useCallback((guid: string, slot: { bayIndex: number; holeCol: number; holeRow: number }) => {
    storeApi.getState().moveItem(guid, slot)
    announceText(t('planogram.designer.messages.moved', { bay: slot.bayIndex, col: slot.holeCol, row: slot.holeRow }))
  }, [announceText, storeApi, t])

  // ---- 从左栏拖到画布（dnd-kit） ----
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }))
  const [activeDrag, setActiveDrag] = useState<ActiveDrag | null>(null)
  const [externalHint, setExternalHint] = useState<DropHint | null>(null)
  const [externalPlan, setExternalPlan] = useState<ArrangePlan | null>(null)
  // onDeck = 拖起来的时候左栏选的是「层板摆放」或「层板平放」：这件商品落到层板 / 底板上，不用挂钩；deckType 记下是立放还是平放
  const dragRef = useRef<{ item: ProductSpecListItemDto; hookModelGuid: string | null; onDeck: boolean; deckType: PlanogramDeckItemType; hint: DropHint | null; plan: ArrangePlan } | null>(null)
  // 拖动期间的真实指针位置：dnd-kit 给的 delta 会把拖动源所在列表的滚动量也算进去（列表一滚，「起点 + delta」就偏了），
  // 所以在捕获阶段直接记录 pointermove 的坐标，换算画布落点只用它
  const pointerRef = useRef<{ x: number; y: number } | null>(null)
  const trackPointer = useCallback((event: PointerEvent) => {
    pointerRef.current = { x: event.clientX, y: event.clientY }
  }, [])
  useEffect(() => () => window.removeEventListener('pointermove', trackPointer, true), [trackPointer])

  const handleDragStart = useCallback((event: DragStartEvent) => {
    const item = (event.active.data.current as { item?: ProductSpecListItemDto } | undefined)?.item
    if (!item) return
    const hookModelGuid = placeOnDeckMode ? null : pickHookForProduct(item.spec?.defaultHookGuid, activeHooks, currentHookGuid)
    dragRef.current = { item, hookModelGuid, onDeck: placeOnDeckMode, deckType: deckItemType, hint: null, plan: NO_PLAN }
    const activator = event.activatorEvent as PointerEvent | MouseEvent | null
    pointerRef.current = activator && 'clientX' in activator ? { x: activator.clientX, y: activator.clientY } : null
    window.addEventListener('pointermove', trackPointer, true)
    // 画布按 store 里的商品参数画落点虚影：还没放过的新商品要先登记参数，否则虚影画不出来（只登记目录，不进明细、不算改动）
    storeApi.getState().registerSpecs([item])
    setActiveDrag({ item, hookModelGuid: hookModelGuid ?? '' })
  }, [activeHooks, currentHookGuid, deckItemType, placeOnDeckMode, storeApi, trackPointer])

  /** 按指针位置重算落点虚影：指针移动、画布自动滚动后都调用。 */
  const updateExternalHint = useCallback((pointer: { x: number; y: number }) => {
    const drag = dragRef.current
    if (!drag || (!drag.onDeck && !drag.hookModelGuid) || !layout.ctx) return
    const point = canvasRef.current?.clientToShelfPoint(pointer.x, pointer.y) ?? null
    let hint: DropHint | null = null
    let plan: ArrangePlan = NO_PLAN
    const context = point ? ctxWithSpec(drag.item) : null
    const hookModelGuid = drag.hookModelGuid ?? ''
    const itemType = drag.onDeck ? drag.deckType : undefined
    // 层板摆放：落到指针下面最近的一层，按指针的左右位置插进去（指针 = 包装底边中点）
    if (point && context) hint = buildDropHint(context, layout.placed, point, { productCode: drag.item.productCode, hookModelGuid, itemType })
    if (sameHint(drag.hint, hint)) return
    // 新商品压住已放的商品：一律按插入处理（预览用占位 guid，松手时再用真正的 guid 重算一次）
    if (hint && context) {
      const candidate = createDesignerItem({ productCode: drag.item.productCode, hookModelGuid, itemType, bayIndex: hint.bayIndex, holeCol: hint.holeCol, holeRow: hint.holeRow, guid: DROP_CANDIDATE_GUID })
      plan = planDragArrange({ ctx: context, items: storeApi.getState().doc.items, hint, dragged: candidate, isNew: true, force: snapMode === 'free' })
    }
    drag.hint = hint
    drag.plan = plan
    setExternalHint(hint)
    setExternalPlan(plan)
  }, [ctxWithSpec, layout.ctx, layout.placed, snapMode, storeApi])

  const handleDragMove = useCallback((event: DragMoveEvent) => {
    const activator = event.activatorEvent as PointerEvent | MouseEvent | TouchEvent | undefined
    if (!activator) return
    const start = 'clientX' in activator ? { x: activator.clientX, y: activator.clientY } : { x: activator.touches?.[0]?.clientX ?? 0, y: activator.touches?.[0]?.clientY ?? 0 }
    updateExternalHint(pointerRef.current ?? { x: start.x + event.delta.x, y: start.y + event.delta.y })
  }, [updateExternalHint])

  // 默认画面只看得到货架的一部分：从商品库拖过来停在画布边缘时自动滚动，才能放到视野外的行
  useFrameLoop(activeDrag !== null, () => {
    const pointer = pointerRef.current
    if (pointer && canvasRef.current?.edgeScroll(pointer.x, pointer.y)) updateExternalHint(pointer)
  })

  const finishExternalDrag = useCallback(() => {
    window.removeEventListener('pointermove', trackPointer, true)
    pointerRef.current = null
    dragRef.current = null
    setActiveDrag(null)
    setExternalHint(null)
    setExternalPlan(null)
  }, [trackPointer])

  const handleDragEnd = useCallback((_event: DragEndEvent) => {
    const drag = dragRef.current
    const hint = drag?.hint ?? null
    finishExternalDrag()
    if (!drag || !hint || (!drag.onDeck && !drag.hookModelGuid) || readOnly) return
    if (drag.plan.kind === 'reject') {
      handleRejectArrange(drag.plan)
      return
    }
    if (drag.plan.kind === 'insert') {
      if (storeApi.getState().doc.items.length >= MAX_PLAN_ITEMS) {
        message.warning(t('planogram.designer.messages.tooManyItems', { count: MAX_PLAN_ITEMS }))
        return
      }
      const context = ctxWithSpec(drag.item)
      const created = createDesignerItem({ productCode: drag.item.productCode, hookModelGuid: drag.hookModelGuid ?? '', itemType: drag.onDeck ? drag.deckType : undefined, bayIndex: hint.bayIndex, holeCol: hint.holeCol, holeRow: hint.holeRow })
      const plan = context ? planDragArrange({ ctx: context, items: storeApi.getState().doc.items, hint, dragged: created, isNew: true, force: snapMode === 'free' }) : NO_PLAN
      if (plan.kind === 'insert') {
        storeApi.getState().registerSpecs([drag.item])
        handleArrange(plan, created.guid, true)
      } else if (plan.kind === 'reject') {
        handleRejectArrange(plan)
      }
      return
    }
    // 层板摆放只有「插入」和「放不了」两种结果，走不到下面按孔位放的那一段
    if (drag.onDeck || !drag.hookModelGuid) return
    // 严格吸附：不可放就回弹并提示原因；「自由」模式放到最近孔位，冲突之后标红
    if (!hint.ok && snapMode === 'hole') {
      handleRejectMove(hint)
      return
    }
    if (addProduct(drag.item, { bayIndex: hint.bayIndex, holeCol: hint.holeCol, holeRow: hint.holeRow }, drag.hookModelGuid)) {
      announceText(t('planogram.designer.messages.added', { name: itemLabel(drag.item, drag.item.productCode), bay: hint.bayIndex, col: hint.holeCol, row: hint.holeRow }))
    }
  }, [addProduct, announceText, ctxWithSpec, finishExternalDrag, handleArrange, handleRejectArrange, handleRejectMove, itemLabel, readOnly, snapMode, storeApi, t])

  // ---- 键盘：方向键移动一个孔位、Delete 删除、撤销重做、保存 ----
  /** 编辑快捷键本身。主画布的按键经下面的 handleKeyDown 过来；全屏看图在「编辑」时自己从窗口上接到按键，直接交给它。 */
  const handleEditKey = useCallback((event: EditKeyEvent) => {
    const target = event.target as HTMLElement
    const mod = event.metaKey || event.ctrlKey
    const state = storeApi.getState()
    // 保存快捷键在哪里按都生效（输入框里按 Ctrl+S 也不该弹出浏览器的「保存网页」）
    if (mod && event.key.toLowerCase() === 's' && !target.closest('.ant-modal')) {
      event.preventDefault()
      void handleSaveRef.current()
      return
    }
    // 在输入框 / 下拉 / 可编辑区里按键由它们自己处理（否则 Delete 会删掉选中的商品、方向键会乱移，Ctrl+Z 也该撤销文字而不是画布）
    if (target.closest('input, textarea, select, [contenteditable="true"], .ant-select, .ant-input-number, .ant-modal')) return
    if (mod && event.key.toLowerCase() === 'z') {
      event.preventDefault()
      if (event.shiftKey) state.redo()
      else state.undo()
      return
    }
    if (mod && event.key.toLowerCase() === 'y') {
      event.preventDefault()
      state.redo()
      return
    }
    if (mod || event.altKey || readOnly) return
    if (event.key === 'Escape') {
      state.select(null)
      return
    }
    const deck = state.selectedDeck
    if (deck) {
      // 选中的是层板：Delete 连同上面的商品一起删；↑ ↓ 上下移一行（摆在上面的商品跟着走）
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault()
        handleRemove()
        return
      }
      const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
      if (step === 0 || !shelf) return
      event.preventDefault()
      const holeRow = deck.holeRow + step
      if (holeRow >= 1 && holeRow <= shelf.holeRows) moveDeckTo(deck, { bayIndex: deck.bayIndex, holeRow })
      return
    }
    if (!selectedGuid) return
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault()
      handleRemove()
      return
    }
    const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key]
    if (!delta || !shelf) return
    event.preventDefault()
    const item = state.doc.items.find((candidate) => candidate.guid === selectedGuid)
    if (!item) return
    if (isDeckItem(item)) {
      // 摆在层板上的商品没有孔位：左右是换先后，上下是换层
      moveDeckItemByKey(item, delta[0], delta[1])
      return
    }
    const hook = hooks.find((candidate) => candidate.guid === item.hookModelGuid)
    const maxCol = shelf.holeCols - (hook?.holeSpanX ?? 1) + 1
    const maxRow = shelf.holeRows - (hook?.holeSpanY ?? 1) + 1
    const col = item.holeCol + delta[0]
    const row = item.holeRow + delta[1]
    // 键盘一次一个孔位，只要不出孔阵就允许（中间经过冲突位置是正常的，冲突会即时标红，可撤销）
    if (col < 1 || row < 1 || col > maxCol || row > maxRow) return
    state.moveItem(item.guid, { bayIndex: item.bayIndex, holeCol: col, holeRow: row })
    announceText(t('planogram.designer.messages.moved', { bay: item.bayIndex, col, row }))
    shownCanvas()?.scrollToItem(item.guid)
  }, [announceText, handleRemove, hooks, moveDeckItemByKey, moveDeckTo, readOnly, selectedGuid, shelf, shownCanvas, storeApi, t])
  const handleKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    // 预览历史版本时设计器主体只是被隐藏：编辑快捷键（保存 / 撤销 / 删除 / 方向键）不能作用到隐藏的草稿上
    if (previewing) return
    // 全屏看图、调整图片（包括它弹出的小窗）里的按键会沿组件树冒泡到这里，不能拿去删除 / 移动商品
    if (fullscreen || cropCode) return
    handleEditKey(event)
  }, [cropCode, fullscreen, handleEditKey, previewing])

  // ---- 保存 / 另存为 ----
  const showSaveError = useCallback((resolved: ResolvedPlanogramError) => {
    if (resolved.kind === 'abort') return
    if (resolved.code === 'PLANOGRAM_ARCHIVED') {
      message.error(t('planogram.errors.archived'))
      return
    }
    message.error(planogramErrorText(resolved, language, (key) => t(key)))
  }, [language, t])

  const handleSave = useCallback(async (): Promise<boolean> => {
    const outcome = await storeApi.getState().save(layout.local?.conflicts)
    switch (outcome.kind) {
      case 'ok':
        message.success(t('planogram.designer.messages.saved'))
        if (outcome.differs) {
          message.warning(t('planogram.designer.messages.saveDiff', { local: outcome.localConflictCount ?? 0, server: outcome.serverConflictCount }))
        }
        return true
      case 'skipped':
        if (outcome.reason === 'noName') message.warning(t('planogram.designer.messages.nameRequired'))
        else if (outcome.reason === 'tooManyItems') message.warning(t('planogram.designer.messages.tooManyItems', { count: MAX_PLAN_ITEMS }))
        else if (outcome.reason === 'noShelf') message.warning(t('planogram.designer.messages.noShelf'))
        return false
      case 'stale':
        // 「方案已被他人更新」的对话框由 stale 状态驱动（下面的 Modal），这里不再弹 toast
        return false
      default:
        showSaveError(outcome.resolved)
        return false
    }
  }, [layout.local?.conflicts, showSaveError, storeApi, t])
  const handleSaveRef = useRef(handleSave)
  handleSaveRef.current = handleSave

  const [saveAsOpen, setSaveAsOpen] = useState(false)
  const [saveAsName, setSaveAsName] = useState('')
  const [saveAsBusy, setSaveAsBusy] = useState(false)
  const openSaveAs = () => {
    setSaveAsName(`${doc.name.trim()}${t('planogram.common.copySuffix')}`)
    setSaveAsOpen(true)
  }
  const submitSaveAs = async () => {
    const name = saveAsName.trim()
    if (!name || saveAsBusy) return
    setSaveAsBusy(true)
    try {
      // 另存为复制的是服务端已保存的版本：有未保存改动时先保存，再复制，新方案才包含当前看到的内容
      if (selectDirty(storeApi.getState()) && !(await handleSave())) return
      const created = await duplicatePlan(header.guid, name)
      message.success(t('planogram.designer.messages.savedAs', { name: created.header.name }))
      setSaveAsOpen(false)
      navigate(planogramDesignerPath(created.header.guid))
    } catch (error) {
      const resolved = resolvePlanogramError(error)
      if (resolved.kind === 'error') message.error(planogramErrorText(resolved, language, (key) => t(key)))
    } finally {
      setSaveAsBusy(false)
    }
  }

  // ---- 发布 ----
  const errorItemCount = layout.stats.conflictCount
  const publishBlockedReason = doc.items.length === 0
    ? t('planogram.publish.blockedEmpty')
    : errorItemCount > 0
      ? t('planogram.publish.blockedConflicts', { count: errorItemCount })
      : null
  // 已发布且没有新改动：没有可发布的内容（后端会返回 PLANOGRAM_ALREADY_PUBLISHED）
  const publishDisabledReason = publishBlockedReason ?? (header.status === 1 && !dirty ? t('planogram.publish.blockedPublished', { version: header.publishedVersion ?? header.version }) : null)

  const startPublish = () => {
    if (!dirty) {
      setPublishFailure(null)
      setPublishOpen(true)
      return
    }
    // 发布的是服务端已保存的内容：有未保存改动先提示保存，保存成功再弹发布确认
    Modal.confirm({
      title: t('planogram.publish.saveFirstTitle'),
      content: t('planogram.publish.saveFirstContent'),
      okText: t('planogram.publish.saveAndContinue'),
      cancelText: t('planogram.common.cancel'),
      onOk: async () => {
        if (await handleSave()) {
          setPublishFailure(null)
          setPublishOpen(true)
        }
      },
    })
  }

  const confirmPublish = async () => {
    if (publishBusy) return
    setPublishBusy(true)
    try {
      const detail = await publishPlan(header.guid, storeApi.getState().rowVersion)
      // 发布成功：刷新详情（状态 / 版本号 / rowVersion），设计器内容不动
      storeApi.getState().applyServerDetail(detail)
      setPublishOpen(false)
      setVersionsRefresh((value) => value + 1)
      message.success(t('planogram.publish.success', { version: detail.header.publishedVersion ?? detail.header.version }))
    } catch (error) {
      const resolved = resolvePlanogramError(error)
      if (resolved.kind === 'abort') return
      switch (resolved.code) {
        case 'PLANOGRAM_HAS_CONFLICTS': {
          // 服务端按存库内容复算后仍有 error 级冲突：列出前几条，可「定位」
          const conflicts = extractConflictDetails(resolved.details).filter((conflict) => conflict.severity === 'error')
          const entries = conflicts.map<PublishConflictEntry>((conflict) => {
            const item = doc.items.find((candidate) => candidate.guid === conflict.itemGuid)
            const name = item ? itemLabel(specs[item.productCode], item.productCode) : conflict.itemGuid
            const position = !item ? '' : isDeckItem(item) ? deckItemAt(t, item) : t('planogram.designer.hint.at', { bay: item.bayIndex, col: item.holeCol, row: item.holeRow })
            return { guid: conflict.itemGuid, title: position ? `${name} · ${position}` : name, reason: conflictLabel(conflict) }
          })
          setPublishFailure({ total: Math.max(entries.length, 1), entries })
          break
        }
        case 'PLANOGRAM_EMPTY':
          setPublishOpen(false)
          message.error(t('planogram.errors.empty'))
          break
        case 'PLANOGRAM_ALREADY_PUBLISHED':
          setPublishOpen(false)
          setReloadNotice('alreadyPublished')
          break
        case 'PLANOGRAM_STALE':
          setPublishOpen(false)
          storeApi.getState().markStale()
          break
        case 'PLANOGRAM_ARCHIVED':
          setPublishOpen(false)
          setReloadNotice('archived')
          break
        default:
          message.error(planogramErrorText(resolved, language, (key) => t(key)))
      }
    } finally {
      setPublishBusy(false)
    }
  }

  const closePublish = () => {
    setPublishOpen(false)
    setPublishFailure(null)
  }

  // ---- 版本历史与只读预览 ----
  const openPreview = async (version: number) => {
    if (previewLoading !== null) return
    setPreviewLoading(version)
    try {
      const snapshot = await getPlanVersion(header.guid, version)
      setPreview(snapshot)
      setVersionsOpen(false)
    } catch (error) {
      const resolved = resolvePlanogramError(error)
      if (resolved.kind === 'error') message.error(planogramErrorText(resolved, language, (key) => t(key)))
    } finally {
      setPreviewLoading(null)
    }
  }

  const previewConflictLabel = useCallback((conflict: DisplayConflict) => {
    const env: ConflictTextEnv = preview
      ? { bayCount: preview.plan.bayCount, gapXMm: preview.plan.gapXMm, gapYMm: preview.plan.gapYMm, holeCols: preview.shelfModel.holeCols, holeRows: preview.shelfModel.holeRows }
      : textEnv
    return conflictText(t, conflict, env)
  }, [preview, t, textEnv])

  // ---- 导出 JSON（保存版本的内容：型号编码 + 商品货号，不带 guid） ----
  const doExportJson = async () => {
    setExportingJson(true)
    try {
      const file = await exportPlan(header.guid)
      downloadTextFile(exportJsonFileName(storeApi.getState().header.name), stringifyExportFile(file))
      message.success(t('planogram.transfer.exported'))
    } catch (error) {
      const resolved = resolvePlanogramError(error)
      if (resolved.kind === 'error') message.error(planogramErrorText(resolved, language, (key) => t(key)))
    } finally {
      setExportingJson(false)
    }
  }

  const startExportJson = () => {
    if (exportingJson) return
    if (!dirty) {
      void doExportJson()
      return
    }
    Modal.confirm({
      title: t('planogram.transfer.saveFirstTitle'),
      content: t('planogram.transfer.saveFirstContent'),
      okText: t('planogram.transfer.saveAndExport'),
      cancelText: t('planogram.common.cancel'),
      onOk: async () => {
        if (await handleSave()) await doExportJson()
      },
    })
  }

  // ---- 画布 Tab 选择：按 节 → 行 → 列 顺序在条目间移动 ----
  const handleTabSelect = useCallback((direction: 1 | -1) => {
    const order = sortChecklistItems(doc.items)
    if (order.length === 0) return false
    const index = selectedGuid ? order.findIndex((item) => item.guid === selectedGuid) : -1
    const next = index < 0 ? (direction === 1 ? 0 : order.length - 1) : index + direction
    if (next < 0 || next >= order.length) return false
    storeApi.getState().select(order[next].guid)
    shownCanvas()?.scrollToItem(order[next].guid)
    return true
  }, [doc.items, selectedGuid, shownCanvas, storeApi])

  const goSpecs = useCallback(() => navigate(`${PLANOGRAM_PATH}?tab=specs`), [navigate])
  const goImageReview = useCallback((filter: ImageReviewFilter) => navigate(imageReviewPath({ filter, usedOnly: true })), [navigate])
  const goList = useCallback(() => navigate(PLANOGRAM_PATH), [navigate])

  // ---- 全屏看图里直接改：交给它的是主画布用的同一批处理函数，改的是同一份草稿、同一个撤销记录 ----
  // 只读的方案（没有编辑权限 / 已归档 / 窄屏）不给，全屏里就只能看
  const fullscreenEditor: FullscreenEditor | undefined = fullscreen && !readOnly ? {
    editing: fullscreenEditing,
    onEditingChange: setFullscreenEditing,
    canvas: {
      selectedGuid,
      selectedDeck,
      snapMode,
      conflictText: conflictLabel,
      describeHint,
      describeDeckMove,
      onSelect: (guid) => storeApi.getState().select(guid),
      onSelectDeck: (deck) => storeApi.getState().selectDeck(deck),
      onMoveDeck: handleDragDeck,
      onRejectDeckMove: handleRejectDeckMove,
      onMoveItem: handleMoveItem,
      onRejectMove: handleRejectMove,
      onArrange: handleArrange,
      onRejectArrange: handleRejectArrange,
      onCopyRight: handleCopyRight,
      onDistribute: handleDistribute,
      onRemove: handleRemove,
      onTabSelect: handleTabSelect,
    },
    onKeyDown: handleEditKey,
    canUndo,
    canRedo,
    dirty,
    saving: saveStatus === 'saving',
    onUndo: () => storeApi.getState().undo(),
    onRedo: () => storeApi.getState().redo(),
    onSave: () => void handleSave(),
    announce,
  } : undefined

  return (
    <div ref={rootRef} className="planogram-designer" onKeyDown={handleKeyDown}>
      <LeaveGuard />
      <DesignerHeader
        header={header}
        name={doc.name}
        dirty={dirty}
        readOnly={readOnly}
        canEdit={canEdit && !archived}
        canView={canView}
        canPublish={canManage && !archived}
        publishDisabledReason={publishDisabledReason}
        previewing={previewing}
        canUndo={canUndo}
        canRedo={canRedo}
        saving={saveStatus === 'saving'}
        exportingJson={exportingJson}
        onBack={goList}
        onUndo={() => storeApi.getState().undo()}
        onRedo={() => storeApi.getState().redo()}
        onFullscreen={() => setFullscreen(true)}
        onSaveAs={openSaveAs}
        onSave={() => void handleSave()}
        onPublish={startPublish}
        onVersions={() => setVersionsOpen(true)}
        onExportPdf={() => setExportTarget({ initialVersion: null })}
        onExportJson={startExportJson}
      />
      {narrow ? <Alert type="warning" showIcon message={t('planogram.designer.narrow')} /> : null}
      {archived && !narrow ? <Alert type="info" showIcon message={t('planogram.designer.archivedNote')} /> : null}
      {!canEdit && !archived && !narrow ? <Alert type="info" showIcon message={t('planogram.designer.viewOnly')} /> : null}
      <div className="planogram-designer-main" hidden={previewing}>
        <DesignerToolbar
          shelfModels={shelfModels}
          shelfModelGuid={doc.shelfModelGuid}
          bayCount={doc.bayCount}
          zoom={view.zoom}
          fitMode={view.fitMode}
          showHoles={showHoles}
          showRulers={showRulers}
          showTags={showTags}
          showImages={showImages}
          showCodes={showCodes}
          tagInsights={tagInsights}
          snapMode={snapMode}
          conflictCount={layout.stats.conflictCount}
          readOnly={readOnly}
          onTagModeChange={(mode) => {
            tagInsights.setMode(mode)
            // 选了销量就是要看价签：价签关着的话顺手打开
            if (mode === 'sales') setShowTags(true)
          }}
          onShelfChange={(guid) => storeApi.getState().setHeader({ shelfModelGuid: guid })}
          onBayCountChange={(count) => storeApi.getState().setHeader({ bayCount: count })}
          onAddDeck={handleAddDeck}
          onZoomStep={view.step}
          onFit={view.fit}
          onToggle={(key, value) => {
            if (key === 'holes') setShowHoles(value)
            else if (key === 'rulers') setShowRulers(value)
            else if (key === 'images') setShowImages(value)
            else if (key === 'codes') setShowCodes(value)
            else setShowTags(value)
          }}
          onSnapChange={setSnapMode}
          onLocate={() => locate()}
        />
        {/* autoScroll 关掉：它只会滚动拖动源所在的商品库列表（往画布拖时指针靠近列表上下沿，列表会自己滚走），对放到画布没有帮助 */}
        <DndContext sensors={sensors} autoScroll={false} onDragStart={handleDragStart} onDragMove={handleDragMove} onDragEnd={handleDragEnd} onDragCancel={finishExternalDrag}>
          <div className="planogram-designer-work">
            {!narrow && collapsed.library ? <CollapsedRail panel="library" onToggle={togglePanel} /> : null}
            {narrow ? null : (
              <ProductLibraryPanel
                collapsed={collapsed.library}
                onToggle={togglePanel}
                tab={libraryTab}
                onTabChange={setLibraryTab}
                hooks={activeHooks}
                currentHookGuid={currentHookGuid}
                onCurrentHookChange={setCurrentHookPick}
                placeOnDeck={placeOnDeckMode}
                placeFlat={placeFlatMode}
                onPlaceOnDeckChange={handlePlaceOnDeckChange}
                placedCounts={placedCounts}
                readOnly={readOnly}
                canEdit={canEdit}
                language={language}
                onAdd={handleAdd}
                onAddMany={handleAddMany}
                onPreviewMany={handlePreviewMany}
                onGoSpecs={goSpecs}
                changedRows={changedRows}
                onRefreshed={handleLibraryRefreshed}
              />
            )}
            <div className="planogram-designer-canvas-card">
              <BoardCanvas
                ref={canvasRef}
                ctx={ctx}
                items={doc.items}
                placed={layout.placed}
                specs={specs}
                conflictsByGuid={layout.conflictsByGuid}
                selectedGuid={selectedGuid}
                selectedDeck={selectedDeck}
                zoom={view.zoom}
                showHoles={showHoles}
                showRulers={showRulers}
                showTags={showTags}
                showImages={showImages}
                displayImages={displayImages}
                showCodes={showCodes}
                tagDisplays={tagInsights.displays}
                salesRanks={tagInsights.ranks}
                snapMode={snapMode}
                readOnly={readOnly}
                language={language}
                labels={labels}
                conflictText={conflictLabel}
                externalHint={externalHint}
                externalPlan={externalPlan}
                previewBoxes={batchPreview}
                describeHint={describeHint}
                describeDeckMove={describeDeckMove}
                onSelect={(guid) => storeApi.getState().select(guid)}
                onSelectDeck={(deck) => storeApi.getState().selectDeck(deck)}
                onMoveDeck={handleDragDeck}
                onRejectDeckMove={handleRejectDeckMove}
                onMoveItem={handleMoveItem}
                onRejectMove={handleRejectMove}
                onArrange={handleArrange}
                onRejectArrange={handleRejectArrange}
                onCopyRight={handleCopyRight}
                onDistribute={handleDistribute}
                onRemove={handleRemove}
                onZoomChange={view.onZoomChange}
                onViewportResize={view.onViewportResize}
                onTabSelect={handleTabSelect}
                emptyText={shelfRequest.loading ? t('planogram.designer.canvas.loading') : t('planogram.designer.canvas.noShelf')}
              />
              <div className="planogram-designer-legend">
                <span><i className="is-placed" />{t('planogram.designer.legend.placed')}</span>
                <span><i className="is-selected" />{t('planogram.designer.legend.selected')}</span>
                <span><i className="is-conflict" />{t('planogram.designer.legend.conflict')}</span>
                <span><i className="is-ok" />{t('planogram.designer.legend.drop')}</span>
                <TagToneLegend />
                {tagInsights.showRanks ? <SalesRankLegend /> : null}
                {shelf ? (
                  <span className="planogram-designer-legend-end">
                    {t('planogram.designer.legend.board', {
                      w: formatNumber(shelf.bayWidthMm - shelf.uprightWidthMm),
                      h: formatNumber(shelf.totalHeightMm - shelf.baseTopHeightMm),
                      pitch: formatNumber(shelf.holePitchXMm),
                      cols: shelf.holeCols,
                      rows: shelf.holeRows,
                    })}
                    {' · '}
                    {t('planogram.designer.legend.controls')}
                  </span>
                ) : null}
              </div>
            </div>
            {narrow ? null : (
              <InspectorPanel
                layout={layout}
                readOnly={readOnly}
                language={language}
                collapsed={collapsed.inspector}
                onToggle={togglePanel}
                onCopyRight={handleCopyRight}
                onDistribute={handleDistribute}
                onRemove={handleRemove}
                onMoveDeck={handleInspectorMoveDeck}
                onDeckThickness={handleDeckThickness}
                onLocate={locate}
                displayImages={displayImages}
                tagInsights={tagInsights}
                canEditImages={canEdit}
                onAdjustImage={setCropCode}
                onReviewImages={goImageReview}
              />
            )}
            {!narrow && collapsed.inspector ? <CollapsedRail panel="inspector" onToggle={togglePanel} /> : null}
          </div>
          <DragOverlay dropAnimation={{ duration: 180 }}>
            {activeDrag ? (
              <div className="planogram-designer-card is-overlay">
                <LibraryCardBody overlay info={{ item: activeDrag.item, language, qty: null, placed: 0, image: resolveDisplayImage(activeDrag.item, getImageLastModified) }} />
              </div>
            ) : null}
          </DragOverlay>
        </DndContext>
      </div>
      {preview ? (
        <Suspense fallback={null}>
          <VersionPreview
            snapshot={preview}
            language={language}
            labels={labels}
            conflictText={previewConflictLabel}
            onBack={() => setPreview(null)}
            onExportPdf={() => setExportTarget({ initialVersion: preview.version })}
          />
        </Suspense>
      ) : null}
      {fullscreen ? (
        <FullscreenView header={header} name={doc.name.trim() || t('planogram.designer.untitled')} layout={layout} specs={specs} displayImages={displayImages} hooks={hooks} language={language} labels={labels} tagInsights={tagInsights} canvasRef={fullCanvasRef} editor={fullscreenEditor} onClose={closeFullscreen} />
      ) : null}
      {cropCode ? (
        <Suspense fallback={null}>
          <CropDialog row={specs[cropCode] ?? null} onRowsChanged={handleRowsChanged} onClose={closeCrop} />
        </Suspense>
      ) : null}
      <div className="planogram-designer-sr" role="status" aria-live="polite">{announce}</div>

      <Modal
        open={saveAsOpen}
        title={t('planogram.designer.saveAsTitle')}
        okText={t('planogram.designer.saveAs')}
        cancelText={t('planogram.common.cancel')}
        confirmLoading={saveAsBusy}
        okButtonProps={{ disabled: !saveAsName.trim() }}
        onOk={() => void submitSaveAs()}
        onCancel={() => setSaveAsOpen(false)}
        destroyOnHidden
        maskClosable={false}
      >
        <div className="planogram-field-note">{dirty ? t('planogram.designer.saveAsDirty') : t('planogram.designer.saveAsHint')}</div>
        <Input
          autoFocus
          value={saveAsName}
          maxLength={100}
          aria-label={t('planogram.plans.newModal.name')}
          onChange={(event) => setSaveAsName(event.target.value)}
          onPressEnter={() => void submitSaveAs()}
        />
      </Modal>

      <Modal
        open={stale}
        title={t('planogram.designer.stale.title')}
        okText={t('planogram.designer.stale.reload')}
        cancelText={t('planogram.designer.stale.keep')}
        okButtonProps={{ danger: true }}
        onOk={onReload}
        onCancel={() => storeApi.getState().dismissStale()}
        maskClosable={false}
      >
        <p>{t('planogram.designer.stale.content')}</p>
      </Modal>

      {publishOpen ? (
        <PublishModal
          version={header.version}
          previousVersion={header.publishedVersion ?? null}
          stats={layout.stats}
          blockedReason={publishBlockedReason}
          busy={publishBusy}
          failure={publishFailure}
          onConfirm={() => void confirmPublish()}
          onClose={closePublish}
          onLocate={(guid) => {
            closePublish()
            locate(guid)
          }}
        />
      ) : null}

      <Modal
        open={reloadNotice !== null}
        title={reloadNotice === 'archived' ? t('planogram.publish.archivedTitle') : t('planogram.publish.alreadyTitle')}
        okText={t('planogram.designer.stale.reload')}
        cancelText={t('planogram.designer.stale.keep')}
        okButtonProps={{ danger: true }}
        onOk={onReload}
        onCancel={() => setReloadNotice(null)}
        maskClosable={false}
      >
        <p>{reloadNotice === 'archived' ? t('planogram.publish.archivedContent') : t('planogram.publish.alreadyContent')}</p>
      </Modal>

      {versionsOpen ? (
        <VersionsDrawer
          planGuid={header.guid}
          publishedVersion={header.publishedVersion ?? null}
          refreshKey={versionsRefresh}
          previewVersion={preview?.version ?? null}
          loadingVersion={previewLoading}
          onPreview={(version) => void openPreview(version)}
          onExportPdf={(version) => {
            setVersionsOpen(false)
            setExportTarget({ initialVersion: version })
          }}
          onClose={() => setVersionsOpen(false)}
        />
      ) : null}

      {exportTarget ? (
        <Suspense fallback={null}>
          <ExportPdfModal
            planGuid={header.guid}
            planName={header.name}
            dirty={dirty}
            initialVersion={exportTarget.initialVersion}
            onClose={() => setExportTarget(null)}
          />
        </Suspense>
      ) : null}
    </div>
  )
}
