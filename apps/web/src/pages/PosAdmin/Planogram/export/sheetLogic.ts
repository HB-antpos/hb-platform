/**
 * 商品陈列图 PDF 的纯逻辑（不依赖 React / 请求 / 浏览器）：数据来源统一成发布快照形状、序号与清单顺序、
 * 版面图的纸张 / 比例 / 每页几节、执行清单的分栏分页、文件名、按语言取词、双语名称。
 * 页面 DOM（PlanogramPrintPages.tsx）与导出弹窗只做接线，规则都在这里，便于单测。
 *
 * 数据来源：已发布版本用 getPlanVersion 的 PlanogramSnapshotDto；「当前已保存版本」用 getPlan 的详情组装成同形状（sourceFromDetail）。
 * 几何一律来自 engine/geometry.ts 与 Designer/BoardCanvas.tsx（与后端校验器同一套公式），这里不另写几何。
 */
import type {
  ConflictDto,
  HookModelDto,
  PlanogramDetailDto,
  PlanogramSnapshotDto,
  PlanogramSnapshotProductDto,
  PlanogramStatsDto,
  ProductSpecListItemDto,
  ShelfModelDto,
} from '../../../../types/planogram'
import { sanitizeFileNamePart } from '../../../Warehouse/StoreOrders/printUtils'
import type { PdfPageFormat } from '../../../Warehouse/StoreOrders/printUtils'
import { formatSydneyIsoDate } from '../../../../utils/sydneyDate'
import { BASE_DECK_ROW, isDeckItem, isFlatItem, resolveDeckFacingQty, resolveDeckSurfaces, resolvePerHookQty, validateLayout, type LayoutConflict, type LayoutContext } from '../engine/geometry'
import { buildLayoutContext, conflictsByItem, estimateNameWidth, estimateTextWidth, sortChecklistItems, wrapLabel, type DesignerItem } from '../Designer/designerLogic'
import { formatMoney, formatMoneyTotal, formatUpdatedAt } from '../planogramLogic'
import { inWindowBays, planCloseups, type CloseupWindow, type ItemExtent } from './closeupLayout'

export { formatMoney, formatMoneyTotal }

// ---------------------------------------------------------------------------
// 选项
// ---------------------------------------------------------------------------

export type PdfPaper = 'a3-landscape' | 'a3-portrait' | 'a4-landscape' | 'a4-portrait'
/** 版面图怎么排：closeup 只画有商品的部分、放到最大，放不下就分页；whole 从板顶到底板整架画在一页上。 */
export type PdfBoardStyle = 'closeup' | 'whole'
/** 整架画在一页上时的比例；放大图总是放到最大，不看这一项。 */
export type PdfScaleMode = 'auto' | '1:5' | '1:10'
/** 中文 / 英文（给门店）/ 双语。 */
export type PdfLang = 'zh' | 'en' | 'bi'

export interface PdfOptions {
  paper: PdfPaper
  boardStyle: PdfBoardStyle
  scale: PdfScaleMode
  lang: PdfLang
  /** 版面图。 */
  board: boolean
  /** 执行清单。 */
  checklist: boolean
  /** 序号气泡（与清单行号一一对应）。 */
  bubbles: boolean
  /** 价签上的价格。 */
  prices: boolean
  /** 孔位列号 / 行号。 */
  coords: boolean
  /** 商品实拍图：版面图和清单里都用。 */
  images: boolean
  /** 清单加「条码」列（默认不加）。 */
  barcode: boolean
  /** 清单加「已上货 ☐」空白检查栏（默认不加）。 */
  checkColumn: boolean
}

/** 弹窗默认值：A3 横向、放大图、版面图 + 清单 + 气泡 + 价格 + 孔位号 + 实拍图，中文；条码 / 检查栏默认不要。 */
export const DEFAULT_PDF_OPTIONS: PdfOptions = {
  paper: 'a3-landscape',
  boardStyle: 'closeup',
  scale: 'auto',
  lang: 'zh',
  board: true,
  checklist: true,
  bubbles: true,
  prices: true,
  coords: true,
  images: true,
  barcode: false,
  checkColumn: false,
}

/** 至少要有一项内容（版面图或执行清单）才能导出。 */
export function hasPdfContent(options: Pick<PdfOptions, 'board' | 'checklist'>): boolean {
  return options.board || options.checklist
}

/** 页面语言列表：中文 / 英文各取一次文案；双语两种都取。 */
export function pdfLanguages(lang: PdfLang): Array<'zh' | 'en'> {
  return lang === 'bi' ? ['zh', 'en'] : [lang]
}

// ---------------------------------------------------------------------------
// 按语言取词（PDF 文案放在页面消息文件 planogram.pdf.* 里，语言由导出选项决定，与界面语言无关）
// ---------------------------------------------------------------------------

export type MessageTree = { [key: string]: MessageTree | string }

/** 点号路径取文案；路径不存在或不是字符串返回 undefined。 */
export function lookupMessage(tree: MessageTree, key: string): string | undefined {
  let node: MessageTree | string | undefined = tree
  for (const segment of key.split('.')) {
    if (typeof node !== 'object' || node === null) return undefined
    node = node[segment]
  }
  return typeof node === 'string' ? node : undefined
}

/** {{name}} 占位符替换（与 i18next 的写法一致）；缺参数的占位符原样保留，便于发现漏传。 */
export function interpolateMessage(template: string, params?: Record<string, string | number>): string {
  if (!params) return template
  return template.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (match, name: string) => (name in params ? String(params[name]) : match))
}

export type PdfTranslate = (lang: 'zh' | 'en', key: string, params?: Record<string, string | number>) => string

/** 用 zh / en 两份消息文件造取词函数；缺键时返回键名本身（界面上一眼能看出漏了哪个），不静默回退到另一种语言。 */
export function createPdfTranslator(zh: MessageTree, en: MessageTree): PdfTranslate {
  return (lang, key, params) => {
    const template = lookupMessage(lang === 'zh' ? zh : en, key)
    return template === undefined ? key : interpolateMessage(template, params)
  }
}

/** 按导出语言取词：单语取对应语言；双语时 one() 取中文（主语言），line() 给「中文 + 英文」两行，joined() 用斜杠连成一行。 */
export interface PdfText {
  lang: PdfLang
  one: (key: string, params?: Record<string, string | number>) => string
  /** 单语 → [文案]；双语 → [中文, 英文]（用于图例 / 要点这类「两行」展示）。 */
  line: (key: string, params?: Record<string, string | number>) => string[]
  /** 单语 → 文案；双语 → 「中文 / English」。 */
  joined: (key: string, params?: Record<string, string | number>, separator?: string) => string
  /** 同 joined，但参数按语言分别给（句子里嵌着「板顶 / Top」这类也要随语言变的片段）。 */
  joinedBy: (key: string, paramsFor: (language: 'zh' | 'en') => Record<string, string | number>, separator?: string) => string
}

export function makePdfText(lang: PdfLang, translate: PdfTranslate): PdfText {
  const languages = pdfLanguages(lang)
  return {
    lang,
    one: (key, params) => translate(languages[0], key, params),
    line: (key, params) => languages.map((language) => translate(language, key, params)),
    joined: (key, params, separator = ' / ') => languages.map((language) => translate(language, key, params)).join(separator),
    joinedBy: (key, paramsFor, separator = ' / ') => languages.map((language) => translate(language, key, paramsFor(language))).join(separator),
  }
}

// 中日韩字符范围（用转义写，源码里不出现中文字符）
const CJK_PATTERN = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/

/**
 * 型号名称（货架 / 挂钩）的显示：型号名称是中文自由文本，英文版给中文名没有意义，所以英文版优先用型号编码（语言中性）。
 * 名称本身没有中文（人家就是用英文命名的）就原样显示；双语 = 「名称 (编码)」。
 */
export function localizedModelName(lang: PdfLang, name: string, code: string): string {
  const cleanName = name.trim()
  const cleanCode = code.trim()
  if (lang === 'zh') return cleanName || cleanCode
  const nameHasCjk = CJK_PATTERN.test(cleanName)
  if (lang === 'en') return nameHasCjk ? cleanCode || cleanName : cleanName || cleanCode
  return nameHasCjk && cleanCode ? `${cleanName} (${cleanCode})` : cleanName || cleanCode
}

// ---------------------------------------------------------------------------
// 数据来源：统一成 PlanogramSnapshotDto 形状
// ---------------------------------------------------------------------------

export interface PdfSource {
  snapshot: PlanogramSnapshotDto
  /** published = 某个已发布版本；current = 当前已保存版本（可能还是草稿）。 */
  origin: 'published' | 'current'
  /** 这一版是否已发布（决定页眉写「已发布 / 草稿」与校验行写法）。 */
  published: boolean
  /** 页眉日期来源：已发布 = 发布时间；否则 = 最后保存时间（ISO，Sydney 时区显示）。 */
  date: string | null
  /** 制图人：已发布 = 发布人；否则 = 最后保存人。 */
  by: string | null
}

export function sourceFromSnapshot(snapshot: PlanogramSnapshotDto): PdfSource {
  return { snapshot, origin: 'published', published: true, date: snapshot.publishedAt, by: snapshot.publishedBy }
}

function snapshotProductFromRow(row: ProductSpecListItemDto): PlanogramSnapshotProductDto | null {
  if (!row.spec) return null
  return {
    productCode: row.productCode,
    itemNumber: row.itemNumber ?? '',
    barcode: row.barcode ?? '',
    productName: row.productName,
    englishName: row.englishName ?? null,
    productImage: row.productImage ?? null,
    retailPrice: row.retailPrice,
    spec: row.spec,
  }
}

/**
 * 「当前已保存版本」：用 getPlan 的详情组装成与发布快照同形状的数据（商品的英文名 / 图片 / 零售价 / 规格来自详情里的 productSpecs），
 * 导出代码因此只认 PlanogramSnapshotDto 一种数据来源。挂钩型号只留方案用到的（与发布时固化的口径一致）。
 */
export function sourceFromDetail(detail: PlanogramDetailDto): PdfSource {
  const usedHooks = new Set(detail.items.map((item) => item.hookModelGuid))
  const header = detail.header
  const published = header.status === 1
  const snapshot: PlanogramSnapshotDto = {
    version: header.version,
    publishedAt: published ? header.publishedAt ?? null : null,
    publishedBy: null,
    plan: { guid: header.guid, name: header.name, notes: header.notes ?? null, bayCount: header.bayCount, gapXMm: header.gapXMm, gapYMm: header.gapYMm },
    shelfModel: detail.shelfModel,
    hookModels: detail.hookModels.filter((hook) => usedHooks.has(hook.guid)),
    products: detail.productSpecs.map(snapshotProductFromRow).filter((product): product is PlanogramSnapshotProductDto => product !== null),
    items: detail.items,
    decks: detail.decks ?? [],
    stats: detail.stats,
  }
  return {
    snapshot,
    origin: 'current',
    published,
    date: published ? header.publishedAt ?? header.updatedAt ?? null : header.updatedAt ?? null,
    by: header.updatedBy ?? null,
  }
}

// ---------------------------------------------------------------------------
// 行号 / 序号 / 名称
// ---------------------------------------------------------------------------

/** 内部行号（自板顶）→ 显示行号：货架型号「行号起算 = 自底板」时倒过来数（内部永远存自顶行号）。 */
export function displayRowNumber(shelf: Pick<ShelfModelDto, 'rowNumberingFrom' | 'holeRows'>, row: number): number {
  return shelf.rowNumberingFrom === 2 ? shelf.holeRows - row + 1 : row
}

/** 清单行摆在哪里：hook 挂在挂钩上；deck 摆在层板上；base 摆在底板上。 */
export type PdfRowSurface = 'hook' | 'deck' | 'base'

export interface PdfRow {
  /** 清单序号（节 → 行 → 列排序后的 1..N）。 */
  no: number
  itemGuid: string
  productCode: string
  bay: number
  /** 挂钩商品：孔位列；层板 / 底板上的商品：这一层左起第几个。 */
  col: number
  /** 显示行号（见 displayRowNumber）；层板商品是所在层板的行，底板上的恒为 0。 */
  row: number
  /** 货号（没有货号时用商品编码）。 */
  code: string
  barcode: string
  nameZh: string
  /** 英文名；没有时为 null（英文 / 双语版回退中文名并加 * 号）。 */
  nameEn: string | null
  hookName: string
  hookCode: string
  perHook: number
  /** 合计 = 面位 × 每钩；一钩一行，所以面位恒为 1。 */
  total: number
  price: number
  hasError: boolean
  /** 摆在哪里。层板 / 底板上的商品没有挂钩（hookName、hookCode 为空），perHook 是每面位件数。 */
  surface: PdfRowSurface
  /** 平放在层板 / 底板上（一层一叠的片材、卡纸）：「挂钩」一栏写「层板·平放」，perHook 是这一叠的件数。 */
  flat: boolean
}

export interface PdfRowGroup {
  bay: number
  row: number
  surface: PdfRowSurface
  rows: PdfRow[]
}

export interface PdfModel {
  source: PdfSource
  ctx: LayoutContext | null
  items: DesignerItem[]
  /** productCode → 商品行（给画布名称 / 价格 / 货号 / 图片用）。 */
  specs: Record<string, ProductSpecListItemDto>
  /** 条目 guid → 清单序号。 */
  numbers: Map<string, number>
  rows: PdfRow[]
  groups: PdfRowGroup[]
  conflicts: LayoutConflict[]
  conflictsByGuid: Map<string, LayoutConflict[]>
  errorCount: number
  warnCount: number
  stats: PlanogramStatsDto
  /** 每节挂钩数（节号 → 个数）；只数挂钩商品。 */
  hooksPerBay: Array<{ bay: number; count: number }>
  /** 摆在层板 / 底板上的商品数（一面位算一个）。 */
  deckItemCount: number
  /** 主要挂钩型号（用得最多的）与型号种数，页眉「挂钩 …」用。 */
  mainHook: HookModelDto | null
  hookKinds: number
  /** 英文 / 双语版里有商品没有英文名（回退中文名并加了 * 号）。 */
  englishFallbackUsed: boolean
}

/**
 * 打印用的商品名：返回中文名与英文名（缺英文名时 en = null）。
 * 不少供应商的商品，「中文名」里填的就是英文：没有另外登记英文名时，它就是英文名。
 */
export function productNames(info: Pick<ProductSpecListItemDto, 'productName' | 'englishName'> | undefined, fallbackCode: string): { zh: string; en: string | null } {
  const name = (info?.productName ?? '').trim()
  const en = (info?.englishName ?? '').trim()
  return { zh: name || fallbackCode, en: en || (name && !CJK_PATTERN.test(name) ? name : null) }
}

/**
 * 按导出语言决定印哪几个名字：
 * 中文 → 中文名；英文 → 英文名，缺英文名时回退中文名并在后面加 *（页脚说明「* 无英文名」）；双语 → 主行中文名，副行英文名（同样的回退规则）。
 * 「中文名」本来就是英文时，双语也只写一遍。
 */
function namesToPrint(lang: PdfLang, zh: string, en: string | null): { primary: string; secondary: string | null } {
  const english = en ?? `${zh}*`
  if (lang === 'zh') return { primary: zh, secondary: null }
  if (lang === 'en' || !CJK_PATTERN.test(zh)) return { primary: english, secondary: null }
  return { primary: zh, secondary: english }
}

/** 画在版面图里的商品名。 */
export function printNameFor(
  info: Pick<ProductSpecListItemDto, 'productName' | 'englishName'> | undefined,
  fallbackCode: string,
  lang: PdfLang,
): { primary: string; secondary: string | null } {
  const { zh, en } = productNames(info, fallbackCode)
  return namesToPrint(lang, zh, en)
}

function modelItemFrom(item: PlanogramSnapshotDto['items'][number]): DesignerItem {
  return {
    guid: item.guid,
    bayIndex: item.bayIndex,
    productCode: item.productCode,
    hookModelGuid: item.hookModelGuid,
    holeCol: item.holeCol,
    holeRow: item.holeRow,
    perHookQty: item.perHookQty,
    // 导出的是固化 / 已保存版本，「参数已变」标记对它没有意义
    specChanged: false,
    // 层板商品原样带上摆法（2 立放、3 平放）：版面图和清单都要分得出来
    ...(isDeckItem(item) ? { itemType: isFlatItem(item) ? (3 as const) : (2 as const) } : {}),
  }
}

function specRowsFrom(snapshot: PlanogramSnapshotDto): Record<string, ProductSpecListItemDto> {
  const specs: Record<string, ProductSpecListItemDto> = {}
  for (const product of snapshot.products) {
    specs[product.productCode] = {
      productCode: product.productCode,
      itemNumber: product.itemNumber,
      barcode: product.barcode,
      productName: product.productName,
      englishName: product.englishName ?? null,
      productImage: product.productImage ?? null,
      retailPrice: product.retailPrice,
      categoryName: null,
      hasSpec: true,
      referencedPlanCount: 0,
      spec: product.spec,
    }
  }
  return specs
}

/**
 * 组装 PDF 数据模型：布局上下文、本地复算冲突（导出会在图上标红）、按「节 → 行 → 列」排序后的清单行与分组、统计。
 * 冲突用设计器 / 后端同一套引擎在快照数据上现算，所以已发布版本（发布时必然无 error 级冲突）与当前保存版本口径一致。
 */
export function buildPdfModel(source: PdfSource): PdfModel {
  const { snapshot } = source
  const items = snapshot.items.map(modelItemFrom)
  const specs = specRowsFrom(snapshot)
  const ctx = buildLayoutContext({
    shelf: snapshot.shelfModel,
    hooks: snapshot.hookModels,
    specs,
    bayCount: snapshot.plan.bayCount,
    gapXMm: snapshot.plan.gapXMm,
    gapYMm: snapshot.plan.gapYMm,
    decks: snapshot.decks ?? [],
  })
  const conflicts = ctx ? validateLayout(ctx, items).conflicts : []
  const conflictsByGuid = conflictsByItem(conflicts)
  const errorItemGuids = new Set(conflicts.filter((conflict) => conflict.severity === 'error').map((conflict) => conflict.itemGuid))

  const hooksByGuid = new Map(snapshot.hookModels.map((hook) => [hook.guid, hook]))
  const ordered = sortChecklistItems(items)
  const numbers = new Map<string, number>()
  const rows: PdfRow[] = ordered.map((item, index) => {
    const no = index + 1
    numbers.set(item.guid, no)
    const info = specs[item.productCode]
    const onDeck = isDeckItem(item)
    const surface: PdfRowSurface = !onDeck ? 'hook' : item.holeRow === BASE_DECK_ROW ? 'base' : 'deck'
    const hook = onDeck ? undefined : hooksByGuid.get(item.hookModelGuid)
    const layoutSpec = ctx?.specs[item.productCode]
    const layoutHook = onDeck ? undefined : ctx?.hooks[item.hookModelGuid]
    // 层板 / 底板上的商品：每面位件数（有陈列参数就算）；挂钩商品：每钩挂数（参数和挂钩型号都在才算）
    const perHook = !layoutSpec ? 0 : onDeck ? resolveDeckFacingQty(item) : layoutHook ? resolvePerHookQty(item, layoutHook, layoutSpec) : 0
    const names = productNames(info, item.productCode)
    return {
      no,
      itemGuid: item.guid,
      productCode: item.productCode,
      bay: item.bayIndex,
      col: item.holeCol,
      row: surface === 'base' ? 0 : displayRowNumber(snapshot.shelfModel, item.holeRow),
      code: info?.itemNumber || item.productCode,
      barcode: info?.barcode ?? '',
      nameZh: names.zh,
      nameEn: names.en,
      hookName: hook?.name ?? '',
      hookCode: hook?.code ?? '',
      perHook,
      total: perHook,
      price: info?.retailPrice ?? 0,
      hasError: errorItemGuids.has(item.guid),
      surface,
      flat: onDeck && isFlatItem(item),
    }
  })

  // 分组：同一节、同一行挂孔（或同一块层板 / 底板）为一组（自上而下上货），组内已按列排序
  const groups: PdfRowGroup[] = []
  for (const row of rows) {
    const last = groups[groups.length - 1]
    if (last && last.bay === row.bay && last.row === row.row && last.surface === row.surface) last.rows.push(row)
    else groups.push({ bay: row.bay, row: row.row, surface: row.surface, rows: [row] })
  }

  // 挂钩数、主要挂钩型号只看挂钩商品：层板 / 底板上的商品不用挂钩
  const hookItems = items.filter((item) => !isDeckItem(item))
  const perBay = new Map<number, number>()
  for (const item of hookItems) perBay.set(item.bayIndex, (perBay.get(item.bayIndex) ?? 0) + 1)
  const hooksPerBay = [...perBay.entries()].sort((a, b) => a[0] - b[0]).map(([bay, count]) => ({ bay, count }))

  const hookUse = new Map<string, number>()
  for (const item of hookItems) hookUse.set(item.hookModelGuid, (hookUse.get(item.hookModelGuid) ?? 0) + 1)
  const topHookGuid = [...hookUse.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]

  return {
    source,
    ctx,
    items,
    specs,
    numbers,
    rows,
    groups,
    conflicts,
    conflictsByGuid,
    errorCount: errorItemGuids.size,
    warnCount: new Set(conflicts.filter((conflict) => conflict.severity === 'warn').map((conflict) => conflict.itemGuid)).size,
    stats: snapshot.stats,
    hooksPerBay,
    deckItemCount: items.length - hookItems.length,
    mainHook: topHookGuid ? hooksByGuid.get(topHookGuid) ?? null : null,
    hookKinds: hookUse.size,
    englishFallbackUsed: rows.some((row) => row.nameEn === null),
  }
}

/** 方案里摆的是什么：hook 只有挂钩商品（或还没有商品）；deck 只有层板 / 底板上的商品；mixed 两种都有。 */
export type PdfContentKind = 'hook' | 'deck' | 'mixed'

/** 打印页按它取舍和挂钩有关的文字：只有层板 / 底板上的商品时，页眉的挂钩、图例的价签架、要点里的挂钩型号都用不上。 */
export function pdfContentKind(model: Pick<PdfModel, 'items' | 'deckItemCount'>): PdfContentKind {
  if (model.deckItemCount <= 0) return 'hook'
  return model.deckItemCount >= model.items.length ? 'deck' : 'mixed'
}

/** 版面图上有没有层板要在图例里交代：有商品摆在层板 / 底板上，或者方案里加了层板（哪怕上面还没摆商品）。 */
export function hasDeckContent(model: Pick<PdfModel, 'deckItemCount' | 'source'>): boolean {
  return model.deckItemCount > 0 || (model.source.snapshot.decks?.length ?? 0) > 0
}

/**
 * 图例比「只有挂钩商品」时多出几行：有层板就多一行「层板」。
 * 只有层板 / 底板上的商品时不多占：用不上的「挂孔位置」「价签架」两行都不写，「层板」只占其中一行的位置。
 */
export function legendExtraLines(model: Pick<PdfModel, 'items' | 'deckItemCount' | 'source'>): number {
  return hasDeckContent(model) && pdfContentKind(model) !== 'deck' ? 1 : 0
}

// ---------------------------------------------------------------------------
// 纸张与版面常量（逻辑像素：1 mm = 2.9 px，A3 横向 = 设计稿 05-pdf.html 的 1218 × 861）
// ---------------------------------------------------------------------------

/** 每页根元素的选择器（printUtils 的分页 PDF 按它逐页截图）。 */
export const PDF_PAGE_SELECTOR = '.planogram-pdf-page'

export const PX_PER_MM = 2.9
export const PAGE_MARGIN_X = 34
export const PAGE_MARGIN_TOP = 28
/** 页脚线距页面底边、页脚高度、页码距底边。 */
export const FOOTER_BOTTOM = 26
export const FOOTER_HEIGHT = 24
/**
 * 英文 / 双语的页脚文案更长（校验行 + 「* 无英文名」说明），一行放不下会被截断：
 * 页脚允许折成两行，所以高度加到 38；中文版保持 24（单行，版面与以前完全一致）。
 */
export const FOOTER_HEIGHT_LATIN = 38
/** 窄页面（A4 纵向的版面图页，541 px 内容宽）上，英文 / 双语的校验行 + 「* 无英文名」说明要占三行，所以页脚加到 52。 */
export const FOOTER_HEIGHT_LATIN_NARROW = 52
export const NARROW_FRAME_MAX_WIDTH = 700

export function isNarrowFrame(frame: Pick<PdfPageFrame, 'widthPx'>): boolean {
  return frame.widthPx < NARROW_FRAME_MAX_WIDTH
}

export function footerHeight(lang: PdfLang, frame?: Pick<PdfPageFrame, 'widthPx'>): number {
  if (lang === 'zh') return FOOTER_HEIGHT
  return frame && isNarrowFrame(frame) ? FOOTER_HEIGHT_LATIN_NARROW : FOOTER_HEIGHT_LATIN
}
export const PAGE_NO_BOTTOM = 8
/** 版面图 SVG 与右侧说明栏之间的空隙、说明栏最小宽度、A4 纵向底部说明栏高度。 */
export const SIDE_GAP = 14
export const SIDE_PANEL_MIN = 150
/** 整架图旁边的说明栏双语时每项两行，栏太窄还会再折行、长到页脚下面去，所以要宽一些。 */
const SIDE_PANEL_MIN_BILINGUAL = 230
export const BOTTOM_PANEL_HEIGHT = 112
/** 双语时图例 / 要点每项两行，下方说明栏要更高。 */
export const BOTTOM_PANEL_HEIGHT_BILINGUAL = 196
/** 纯英文时图例「Box: …」「Red box = …」两项在窄页折成两行，内容实测高 128（中文 99），按 136 留余量，否则最后一行会压到页脚分隔线上。 */
export const BOTTOM_PANEL_HEIGHT_EN = 136

/** 图例每多一行，下方说明栏加高这么多：一行 10 px × 1.45；双语每项两行（再加一行 9 px × 1.3 的英文）。 */
export const BOTTOM_PANEL_LINE_HEIGHT = 15
export const BOTTOM_PANEL_LINE_HEIGHT_BILINGUAL = 27

/** A4 纵向版面图页下方说明栏的高度；extraLegendLines = 图例比平时多出的行数（见 legendExtraLines）。 */
export function bottomPanelHeight(lang: PdfLang, extraLegendLines = 0): number {
  const base = lang === 'bi' ? BOTTOM_PANEL_HEIGHT_BILINGUAL : lang === 'en' ? BOTTOM_PANEL_HEIGHT_EN : BOTTOM_PANEL_HEIGHT
  const extra = Math.max(0, Math.floor(extraLegendLines))
  return base + extra * (lang === 'bi' ? BOTTOM_PANEL_LINE_HEIGHT_BILINGUAL : BOTTOM_PANEL_LINE_HEIGHT)
}
/** 版面图 SVG 的标尺与留白（与 BoardCanvas 的 printMetrics 同值）。 */
export const BOARD_RULER_LEFT = 36
export const BOARD_RULER_TOP = 44
export const BOARD_PAD = 10
/** 执行清单：页头下方合计行高度、表头 / 数据行 / 分组行高度、栏间距、续页提示行高度。 */
export const SUMMARY_HEIGHT = 36
/**
 * 窄清单页（A4 纵向，宽 861）的双语页头：标题折 2 行、排序说明折 2 行、右侧孔位说明折 3 行，
 * 真实量得页头底边 y=144，会盖住默认 y=106 的合计行；合计行本身也折成两行（高约 51）。
 * 所以窄页双语把合计行下移到 152（页头底边 + 8 的余量）、合计行占 56，表格随之下移（行数少放几行，分页自动跟随）。
 */
export const NARROW_CHECKLIST_MAX_WIDTH = 1000
export const NARROW_BILINGUAL_SUMMARY_TOP = 152
export const NARROW_BILINGUAL_SUMMARY_HEIGHT = 56

function isNarrowBilingualChecklist(frame: Pick<PdfPageFrame, 'widthPx'>, lang: PdfLang): boolean {
  return lang === 'bi' && frame.widthPx < NARROW_CHECKLIST_MAX_WIDTH
}

/** 清单页合计行的顶边：默认等于页面内容起点，窄页双语因页头折行更高而下移。 */
export function checklistSummaryTop(frame: Pick<PdfPageFrame, 'widthPx' | 'contentTop'>, lang: PdfLang): number {
  return isNarrowBilingualChecklist(frame, lang) ? NARROW_BILINGUAL_SUMMARY_TOP : frame.contentTop
}

/** 清单页页头的说明最多占几行：窄页双语的页头本来就留得高。 */
export function checklistMetaLines(frame: Pick<PdfPageFrame, 'widthPx'>, lang: PdfLang): number {
  return isNarrowBilingualChecklist(frame, lang) ? 3 : 2
}

/** 合计行里的一项：16 px 粗体的数字，后面跟着 12 px 的名称。 */
export interface SummaryTotal {
  value: string
  label: string
}

/** 合计行末尾的说明：几种写法依次试，取第一种放得下的；都放不下就不写，写了会折到表头底下。 */
export function fitSummaryNote(totals: readonly SummaryTotal[], notes: readonly string[], frame: Pick<PdfPageFrame, 'widthPx'>, lang: PdfLang): string | null {
  const content = frame.widthPx - 2 * PAGE_MARGIN_X
  // 字号和间距与 sheetPages.css 一致；数字是粗体，多留一成
  const used = totals.reduce((sum, { value, label }) => sum + estimateTextWidth(value, 16) * 1.1 + 4 + estimateTextWidth(label, 12) + 28, 0)
  // 窄页双语留了两行：合计只占一行时，说明可以自己占一行
  const lines = isNarrowBilingualChecklist(frame, lang) ? 2 : 1
  const room = Math.ceil(used / content) < lines ? content : lines * content - used
  return notes.find((note) => estimateTextWidth(note, 12) <= room) ?? null
}

/** 清单页合计行（含下方间距）占的高度，表格从「合计行顶边 + 这个高度」开始。 */
export function checklistSummaryHeight(frame: Pick<PdfPageFrame, 'widthPx'>, lang: PdfLang): number {
  return isNarrowBilingualChecklist(frame, lang) ? NARROW_BILINGUAL_SUMMARY_HEIGHT : SUMMARY_HEIGHT
}
export const CHECKLIST_COLUMN_GAP = 16
export const CONTINUED_NOTE_HEIGHT = 20
export const CHECKLIST_ROW_HEIGHT = 27
export const CHECKLIST_ROW_HEIGHT_BILINGUAL = 36
/** 带商品图时，一行要放得下这么大的图。 */
export const CHECKLIST_ROW_HEIGHT_PHOTO = 34
export const CHECKLIST_PHOTO_SIZE = 30
export const CHECKLIST_GROUP_HEIGHT = 24
export const CHECKLIST_HEAD_HEIGHT = 26
export const CHECKLIST_HEAD_HEIGHT_BILINGUAL = 38
/** 清单里商品名一列的最小宽度：两栏版式放不下就改单栏。 */
export const CHECKLIST_PRODUCT_MIN = 96

/** 一类页面（版面图页 / 清单页）的逻辑尺寸与版式。 */
export interface PdfPageFrame {
  widthPx: number
  heightPx: number
  /** 页头下沿 = 版面图 / 清单表格的起点（px）。 */
  contentTop: number
}

export interface PdfPaperSpec {
  key: PdfPaper
  format: PdfPageFormat
  orientation: 'landscape' | 'portrait'
  widthMm: number
  heightMm: number
  /** 版面图页（整架一页的排法）：A3 横向每页 2 节，其余每页 1 节；图例 / 合计 / 要点放在右侧，纵向的纸宽度不够就放在下方。 */
  board: PdfPageFrame & { maxBaysPerPage: number; panel: 'side' | 'bottom' }
  /**
   * 执行清单页：两栏版式需要约 1100 px 以上的宽度，所以 A4 横向、A3 纵向的清单页都按 1218 px 宽排版（页面比例不变，
   * 出图时整页缩小，字号约 7.5 pt），只有 A4 纵向用 861 × 1218 的单栏。
   */
  checklist: PdfPageFrame & { columns: 1 | 2 }
}

export const PDF_PAPERS: Record<PdfPaper, PdfPaperSpec> = {
  'a3-landscape': {
    key: 'a3-landscape', format: { paper: 'a3', orientation: 'landscape' }, orientation: 'landscape', widthMm: 420, heightMm: 297,
    board: { widthPx: 1218, heightPx: 861, contentTop: 106, maxBaysPerPage: 2, panel: 'side' },
    checklist: { widthPx: 1218, heightPx: 861, contentTop: 106, columns: 2 },
  },
  'a3-portrait': {
    key: 'a3-portrait', format: { paper: 'a3', orientation: 'portrait' }, orientation: 'portrait', widthMm: 297, heightMm: 420,
    board: { widthPx: 861, heightPx: 1218, contentTop: 106, maxBaysPerPage: 1, panel: 'bottom' },
    checklist: { widthPx: 1218, heightPx: 1723, contentTop: 106, columns: 2 },
  },
  'a4-landscape': {
    key: 'a4-landscape', format: { paper: 'a4', orientation: 'landscape' }, orientation: 'landscape', widthMm: 297, heightMm: 210,
    board: { widthPx: 861, heightPx: 609, contentTop: 106, maxBaysPerPage: 1, panel: 'side' },
    checklist: { widthPx: 1218, heightPx: 861, contentTop: 106, columns: 2 },
  },
  'a4-portrait': {
    key: 'a4-portrait', format: { paper: 'a4', orientation: 'portrait' }, orientation: 'portrait', widthMm: 210, heightMm: 297,
    board: { widthPx: 609, heightPx: 861, contentTop: 140, maxBaysPerPage: 1, panel: 'bottom' },
    checklist: { widthPx: 861, heightPx: 1218, contentTop: 106, columns: 1 },
  },
}

/** 页脚线上沿（px）：页面高 − 页脚距底 − 页脚高。 */
export function footerTop(frame: Pick<PdfPageFrame, 'heightPx' | 'widthPx'>, lang: PdfLang = 'zh'): number {
  return frame.heightPx - FOOTER_BOTTOM - footerHeight(lang, frame)
}

// 页头高多少是分页时就定好的，下面的图不会跟着往下让，所以标题和说明各有上限，放不下就缩小或少写

/** 页面标题：「商品陈列图 · 方案名」；双语时方案名只写一遍，写两遍多半要折行。 */
export function sheetTitle(text: PdfText, page: 'board' | 'checklist', name: string): string {
  return `${text.joined(page === 'board' ? 'planogram.pdf.title' : 'planogram.pdf.checklist.title')} · ${name}`
}

/** 标题字号默认 20，方案名太长就缩小（最多折两行），总高不超过这么多。 */
const HEAD_TITLE_FONT = 20
const HEAD_TITLE_MIN_FONT = 10
const HEAD_TITLE_LINE_HEIGHT = 1.25
const HEAD_TITLE_MAX_HEIGHT = 28
/** 标题是粗体，又按单词折行，一行装不满：估算时多留 8%。 */
const HEAD_TITLE_SLACK = 1.08

export function fitHeadTitle(title: string, widthPx: number): { title: string; font: number } {
  const linesAt = (font: number) => Math.ceil((estimateTextWidth(title, font) * HEAD_TITLE_SLACK) / widthPx)
  for (let font = HEAD_TITLE_FONT; font >= HEAD_TITLE_MIN_FONT; font -= 0.5) {
    if (linesAt(font) * font * HEAD_TITLE_LINE_HEIGHT <= HEAD_TITLE_MAX_HEIGHT) return { title, font }
  }
  // 缩到最小两行还放不下：截短，留一个字的位置给省略号
  const room = (2 * widthPx) / HEAD_TITLE_SLACK - HEAD_TITLE_MIN_FONT
  return { title: `${headWithin(title, room, HEAD_TITLE_MIN_FONT)}…`, font: HEAD_TITLE_MIN_FONT }
}

/** 标题下面的说明。 */
export interface HeadMeta {
  /** 这一页画的是哪一块，加粗写在最前面。 */
  position?: string
  parts: readonly string[]
  /** parts 里写版本的那一段：是不是最新、是不是草稿都靠它，再挤也要写。 */
  version: string
}

/** 说明的字号和两段之间的间距（和 sheetPages.css 一致）。 */
const HEAD_META_FONT = 12
const HEAD_META_GAP = 16

/** 说明从左往右排，放不下就换行：估算要占几行。 */
function headMetaLines({ position, parts }: Pick<HeadMeta, 'position' | 'parts'>, widthPx: number): number {
  // 估窄了会少算一行，所以多留 5%，加粗的多留 10%
  const widths = [...(position ? [estimateTextWidth(position, HEAD_META_FONT) * 1.1] : []), ...parts.map((part) => estimateTextWidth(part, HEAD_META_FONT) * 1.05)]
  let lines = 1
  let used = 0
  for (const width of widths) {
    if (used > 0 && used + HEAD_META_GAP + width > widthPx) {
      lines += 1
      used = 0
    }
    used += (used > 0 ? HEAD_META_GAP : 0) + width
    // 这一段比一整行还长，自己会折行，后面的另起一行
    if (used > widthPx) {
      lines += Math.ceil(used / widthPx) - 1
      used = widthPx
    }
  }
  return lines
}

/** 几种写法依次试，取第一种不超过 maxLines 行的；都放不下就用最后一种，从末尾开始一段一段不写，只剩版本为止。 */
export function fitHeadMeta(choices: readonly HeadMeta[], widthPx: number, maxLines: number): HeadMeta {
  const tries = [...choices]
  const last = choices[choices.length - 1]
  for (const part of [...last.parts].reverse()) {
    if (part === last.version) continue
    const { parts } = tries[tries.length - 1]
    tries.push({ ...last, parts: parts.filter((entry) => entry !== part) })
  }
  return tries.find((choice) => headMetaLines(choice, widthPx) <= maxLines) ?? tries[tries.length - 1]
}

/** 页头右侧那一栏最多占多宽（和 sheetPages.css 的 max-width 一致）；页头左右两栏的间距。 */
export const HEAD_RIGHT_MAX = 0.46
export const HEAD_GAP = 16

/** 页头右侧的说明（比例、孔距、编号从哪边数起）：双语时较窄的页面只写中文，否则会折成好几行。 */
export function headerMetaLang(frame: Pick<PdfPageFrame, 'widthPx'>, lang: PdfLang): PdfLang {
  return lang === 'bi' && frame.widthPx < NARROW_CHECKLIST_MAX_WIDTH ? 'zh' : lang
}

/** 页脚说明的字号和两句之间的间距（和 sheetPages.css 一致）。 */
export const FOOT_NOTE_FONT = 10.5
export const FOOT_NOTE_GAP = 14

/**
 * 页脚说明：按重要程度给，依次放，放不下的那句不写。
 * 截图不会自动补省略号，写多了会在页边被裁掉半个字。
 */
export function fitFootNotes(notes: readonly string[], frame: Pick<PdfPageFrame, 'widthPx'>, lang: PdfLang): string[] {
  const lines = lang === 'zh' ? 1 : isNarrowFrame(frame) ? 3 : 2
  // 折行时每行右边会空出一点，多行按九成算
  const capacity = (frame.widthPx - 2 * PAGE_MARGIN_X) * lines * (lines > 1 ? 0.9 : 1)
  const kept: string[] = []
  let used = 0
  for (const note of notes) {
    const need = estimateTextWidth(note, FOOT_NOTE_FONT) + (kept.length > 0 ? FOOT_NOTE_GAP : 0)
    if (used + need > capacity) continue
    kept.push(note)
    used += need
  }
  return kept
}

// ---------------------------------------------------------------------------
// 放大图：只画有商品的部分；多于一页时前面加一张整架图
// ---------------------------------------------------------------------------

/** 图的左边写行号、上边写列号，各留这么宽。 */
export const CLOSEUP_ROW_GUTTER = 20
export const CLOSEUP_COL_GUTTER = 14
/** 几节并排在一页时，图上面一行写「节 1」「节 2」。 */
export const CLOSEUP_BAY_TITLE = 16
/** 页头下沿：说明只占一行时，图可以从更靠上的地方开始。 */
const CLOSEUP_TOP = 92
const CLOSEUP_TOP_TWO_LINES = 110

/** 整架图页头的说明最多占几行：窄页面的图本来就从更靠下的地方开始。 */
export function overviewMetaLines(frame: Pick<PdfPageFrame, 'widthPx'>): number {
  return isNarrowFrame(frame) ? 4 : 2
}

/** 放大图页头的说明占几行：较窄的页面和双语要折成两行。 */
export function closeupMetaLines(frame: Pick<PdfPageFrame, 'widthPx'>, lang: PdfLang): 1 | 2 {
  return lang !== 'bi' && frame.widthPx >= NARROW_CHECKLIST_MAX_WIDTH ? 1 : 2
}

export function closeupTop(frame: Pick<PdfPageFrame, 'widthPx'>, lang: PdfLang): number {
  return closeupMetaLines(frame, lang) === 1 ? CLOSEUP_TOP : CLOSEUP_TOP_TWO_LINES
}

export interface CloseupArea {
  width: number
  height: number
}

/** 一页里能画板面的大小（px）：扣掉页头、页脚和行号 / 列号的边栏。 */
export function closeupArea(frame: PdfPageFrame, options: Pick<PdfOptions, 'coords' | 'lang'>): CloseupArea {
  return {
    width: frame.widthPx - 2 * PAGE_MARGIN_X - (options.coords ? CLOSEUP_ROW_GUTTER : 0),
    height: footerTop(frame, options.lang) - 8 - closeupTop(frame, options.lang) - (options.coords ? CLOSEUP_COL_GUTTER : 0),
  }
}

const ratioOf = (scale: number) => Math.round((PX_PER_MM / scale) * 10) / 10

export interface CloseupLayout {
  /** 1 mm 对应的像素数，各页共用。 */
  scale: number
  ratio: number
}

/** 整架图：每一排上面写节号的高度。 */
export const OVERVIEW_TITLE_HEIGHT = 16

export interface OverviewLayout {
  scale: number
  ratio: number
  width: number
  height: number
  /** 一排放几节：全部排成一行时图太小，就分成几排。 */
  baysPerRow: number
  /** 一排的高度（px），含上面的节号。 */
  rowHeight: number
  /** 图例 / 合计 / 要点放在图的右边还是下面。 */
  panel: 'side' | 'bottom'
}

/** 整架图的排法：一排放几节、说明放哪边，都试一遍，取能画得最大的。 */
export function computeOverviewLayout(
  paper: PdfPaperSpec,
  shelf: Pick<ShelfModelDto, 'bayWidthMm' | 'totalHeightMm'>,
  bayCount: number,
  lang: PdfLang = 'zh',
  extraLegendLines = 0,
): OverviewLayout {
  const frame = paper.board
  const bays = Math.max(1, bayCount)
  const width = frame.widthPx - 2 * PAGE_MARGIN_X
  const height = footerTop(frame, lang) - 8 - frame.contentTop
  const sideWidth = width - (lang === 'bi' ? SIDE_PANEL_MIN_BILINGUAL : SIDE_PANEL_MIN) - SIDE_GAP
  // 每一排四周各留 1 px 给边框
  const fit = (availWidth: number, availHeight: number, perRow: number) =>
    Math.min((availWidth - 2) / (shelf.bayWidthMm * perRow), (availHeight / Math.ceil(bays / perRow) - OVERVIEW_TITLE_HEIGHT - 2) / shelf.totalHeightMm)
  const candidates = Array.from({ length: bays }, (_, index) => index + 1).flatMap((perRow) => [
    ...(frame.panel === 'side' ? [{ perRow, panel: 'side' as const, scale: fit(sideWidth, height, perRow) }] : []),
    { perRow, panel: 'bottom' as const, scale: fit(width, height - bottomPanelHeight(lang, extraLegendLines) - 8, perRow) },
  ])
  const { perRow, panel, scale } = candidates.reduce((best, entry) => (entry.scale > best.scale + 1e-9 ? entry : best))
  const rowHeight = OVERVIEW_TITLE_HEIGHT + shelf.totalHeightMm * scale + 2
  return {
    scale,
    ratio: ratioOf(scale),
    width: shelf.bayWidthMm * perRow * scale + 2,
    height: rowHeight * Math.ceil(bays / perRow),
    baysPerRow: perRow,
    rowHeight,
    panel,
  }
}

// ---------------------------------------------------------------------------
// 整架画在一页上：比例与分页
// ---------------------------------------------------------------------------

export interface BoardLayout {
  /** 1 mm 对应的像素数（SVG 里的 scale）。 */
  scale: number
  /** 纸上比例分母（1 : ratio）：纸上 1 mm 对应实物 ratio mm。 */
  ratio: number
  baysPerPage: number
  pages: Array<{ bayFrom: number; bayTo: number }>
  /** 满页（baysPerPage 节）SVG 的尺寸。 */
  svgWidth: number
  svgHeight: number
  /** 固定比例（1:5 / 1:10）放不下纸张高度，已自动缩小到能放下。 */
  adjusted: boolean
}

/** 比例模式 → 纸上 1 mm 对应的像素数（固定比例）；auto 返回 null。 */
export function fixedScaleFor(mode: PdfScaleMode): number | null {
  if (mode === '1:5') return PX_PER_MM / 5
  if (mode === '1:10') return PX_PER_MM / 10
  return null
}

/**
 * 版面图的比例与分页：
 * - 自动适配：每页 maxBaysPerPage 节（A3 横向 2，其余 1），按可用宽 / 高取能放下的最大比例；所有页共用同一个比例；
 * - 固定比例（1:5 / 1:10）：按纸张比例换算，每页能放几节就放几节；高度放不下时自动缩小（adjusted = true，界面会提示）。
 */
export function computeBoardLayout(
  paper: PdfPaperSpec,
  shelf: Pick<ShelfModelDto, 'bayWidthMm' | 'totalHeightMm'>,
  bayCount: number,
  mode: PdfScaleMode,
  lang: PdfLang = 'zh',
  /** 图例比平时多出的行数：下方说明栏（A4 纵向）会加高，版面图相应让出这部分高度。 */
  extraLegendLines = 0,
): BoardLayout {
  const bays = Math.max(1, bayCount)
  const frame = paper.board
  const regionWidth = frame.widthPx - 2 * PAGE_MARGIN_X - (frame.panel === 'side' ? SIDE_PANEL_MIN + SIDE_GAP : 0)
  const bottomPanel = frame.panel === 'bottom' ? bottomPanelHeight(lang, extraLegendLines) + 8 : 0
  const regionHeight = footerTop(frame, lang) - 8 - frame.contentTop - bottomPanel
  const availWidth = regionWidth - BOARD_RULER_LEFT - BOARD_PAD
  const byHeight = (regionHeight - BOARD_RULER_TOP - BOARD_PAD) / shelf.totalHeightMm
  const fixed = fixedScaleFor(mode)

  let scale: number
  let baysPerPage: number
  let adjusted = false
  if (fixed === null) {
    baysPerPage = Math.min(frame.maxBaysPerPage, bays)
    scale = Math.min(availWidth / (shelf.bayWidthMm * baysPerPage), byHeight)
  } else {
    scale = Math.min(fixed, byHeight)
    adjusted = scale < fixed - 1e-9
    baysPerPage = Math.max(1, Math.min(bays, Math.floor(availWidth / (shelf.bayWidthMm * scale) + 1e-9)))
    // 一节都放不下宽度：只能再缩（仍然只放一节）
    scale = Math.min(scale, availWidth / shelf.bayWidthMm)
    if (scale < fixed - 1e-9) adjusted = true
  }
  scale = Math.max(0.05, Number.isFinite(scale) ? scale : 0.05)

  const pages: Array<{ bayFrom: number; bayTo: number }> = []
  for (let from = 1; from <= bays; from += baysPerPage) pages.push({ bayFrom: from, bayTo: Math.min(bays, from + baysPerPage - 1) })
  return {
    scale,
    ratio: ratioOf(scale),
    baysPerPage,
    pages,
    svgWidth: BOARD_RULER_LEFT + shelf.bayWidthMm * baysPerPage * scale + BOARD_PAD,
    svgHeight: BOARD_RULER_TOP + shelf.totalHeightMm * scale + BOARD_PAD,
    adjusted,
  }
}

// ---------------------------------------------------------------------------
// 执行清单：列、分栏、分页
// ---------------------------------------------------------------------------

export type ChecklistColumnKey = 'no' | 'photo' | 'bay' | 'pos' | 'code' | 'barcode' | 'product' | 'hook' | 'perHook' | 'total' | 'retail' | 'checked' | 'notes'

/** 列宽（px）；product 是弹性列（取剩余宽度，这里的值是下限）。商品图 / 条码 / 已上货三列只有勾选时才出现。 */
export const CHECKLIST_COLUMN_WIDTHS: Record<ChecklistColumnKey, number> = {
  no: 26, photo: 36, bay: 22, pos: 50, code: 84, barcode: 104, product: CHECKLIST_PRODUCT_MIN, hook: 84, perHook: 36, total: 34, retail: 50, checked: 52, notes: 38,
}

/**
 * 英文 / 双语的列标题更长（Bay / Col/Row / Per hook）：节、孔位、每钩三列放宽，挂钩列英文只显示型号编码所以可以收窄；
 * 英文的「Per hook」允许折成两行，双语的不折。带商品图时，三种语言的商品名列仍 ≥ 96 px，保证 A3 横向两栏。
 */
export function checklistColumnWidths(lang: PdfLang): Record<ChecklistColumnKey, number> {
  if (lang === 'en') return { ...CHECKLIST_COLUMN_WIDTHS, photo: 38, bay: 28, code: 82, hook: 79, perHook: 42, total: 36, notes: 40 }
  if (lang === 'bi') return { ...CHECKLIST_COLUMN_WIDTHS, photo: 38, bay: 28, code: 74, perHook: 50, notes: 36 }
  return CHECKLIST_COLUMN_WIDTHS
}

/** 货号、挂钩两列收窄到再窄列标题就放不下的宽度为止。 */
const CHECKLIST_FITTED_MIN = 40
/** 「列 / 行」「零售」两栏的固定宽度写得下这么长；行号、价格位数更多时，每多一个字加宽 CHECKLIST_DIGIT_WIDTH，不能印缺一位。 */
const CHECKLIST_POS_SAMPLE = '44 / 44'
const CHECKLIST_RETAIL_SAMPLE = '$44.44'
const CHECKLIST_DIGIT_WIDTH = 7

/** 货号、挂钩两列按这份方案里最长的内容收窄，省下的宽度全给商品名：名字写得全，才分得清是哪一款。 */
function fitChecklistColumns(widths: Record<ChecklistColumnKey, number>, lang: PdfLang, rows: readonly PdfRow[]): Record<ChecklistColumnKey, number> {
  if (rows.length === 0) return widths
  const fit = (key: 'code' | 'hook', contentPx: number) =>
    Math.min(widths[key], Math.max(CHECKLIST_FITTED_MIN, Math.ceil(contentPx) + 2 * CHECKLIST_CELL_PADDING_X + 2))
  const code = Math.max(...rows.map((row) => row.code.length)) * CHECKLIST_CODE_CHAR * CHECKLIST_NAME_FONT
  const hooks = rows.flatMap((row) => {
    // 层板 / 底板上的商品这一栏写「层板」「底板」，不用收窄
    if (row.surface !== 'hook') return [Infinity]
    const { lines, secondary } = hookCellLines(lang, row, widths.hook)
    return [...lines, ...secondary].map((line) => estimateNameWidth(line, CHECKLIST_HOOK_FONT))
  })
  const widen = (key: 'pos' | 'retail', sample: string, contentOf: (row: PdfRow) => string) =>
    widths[key] + Math.max(0, ...rows.map((row) => contentOf(row).length - sample.length)) * CHECKLIST_DIGIT_WIDTH
  return {
    ...widths,
    pos: widen('pos', CHECKLIST_POS_SAMPLE, positionCellText),
    retail: widen('retail', CHECKLIST_RETAIL_SAMPLE, (row) => formatMoney(row.price)),
    code: fit('code', code),
    hook: fit('hook', Math.max(...hooks)),
  }
}

// ---------------------------------------------------------------------------
// 清单单元格文字：商品名 / 挂钩名按列宽折行，最多 2 行
// ---------------------------------------------------------------------------

/** 单元格左右内边距（与 sheetPages.css 的 td padding 一致）与边框。 */
export const CHECKLIST_CELL_PADDING_X = 5
/** 清单里需要折行的文字字号（px）：商品名主行 / 副行（双语的英文名）/ 挂钩名。 */
export const CHECKLIST_NAME_FONT = 10.5
export const CHECKLIST_SECONDARY_FONT = 9.5
export const CHECKLIST_HOOK_FONT = 10

export interface CellLines {
  /** 主行（中文版 / 英文版整段；双语的中文名）。 */
  lines: string[]
  /** 副行（双语的英文名 / 型号编码），小一号灰字。 */
  secondary: string[]
}

/** 单元格里能放文字的宽度（px）：列宽 − 左右内边距 − 边框。 */
export function cellContentWidth(columnWidth: number): number {
  return Math.max(0, columnWidth - 2 * CHECKLIST_CELL_PADDING_X - 1)
}

/** 折行：宽度估算沿用设计器的 wrapLabel；一个字都放不下时原样返回，不丢内容。 */
function fitLines(text: string, widthPx: number, fontPx: number, maxLines: number): string[] {
  const clean = text.trim()
  if (!clean) return []
  const lines = wrapLabel(clean, widthPx, fontPx, maxLines)
  return lines.length > 0 ? lines : [clean]
}

/** 两个字是不是同一个词里的：英文、数字按空格分词，中日韩文字每个字都能断开。 */
function inSameWord(left: string | undefined, right: string | undefined): boolean {
  return left !== undefined && right !== undefined && !/\s/.test(left + right) && !CJK_PATTERN.test(left + right)
}

/** 从开头取，宽度不超过 widthPx，到一个完整的词为止，规格长串（40*60CM*2MM）可以停在符号后面；第一个词就放不下时只能从词中间断开。 */
function headWithin(text: string, widthPx: number, fontPx: number): string {
  const chars = [...text]
  let end = 0
  for (let used = 0; end < chars.length; end += 1) {
    used += estimateNameWidth(chars[end], fontPx)
    if (used > widthPx) break
  }
  let wordEnd = end
  while (wordEnd > 0 && inSameWord(chars[wordEnd - 1], chars[wordEnd]) && !/[*/+,-]/.test(chars[wordEnd - 1])) wordEnd -= 1
  return chars.slice(0, wordEnd > 0 ? wordEnd : end).join('').trim()
}

/**
 * 省略号前面的开头：停在整个词会空出三成以上时，把下一个词也写上一截（后面有省略号，看得出没写完）。
 * 带数字的词不截，截了会变成别的数；最后一个词也不截，它已经写在第二行了。
 */
function headBeforeEllipsis(text: string, widthPx: number, fontPx: number): string {
  const whole = headWithin(text, widthPx, fontPx)
  if (estimateNameWidth(whole, fontPx) >= widthPx * 0.7) return whole
  if (!/^[^\s\d*/+,-]+[\s*/+,-]/.test(text.slice(whole.length).trimStart())) return whole
  let part = whole
  for (const char of text.slice(whole.length)) {
    if (estimateNameWidth(part + char, fontPx) > widthPx) break
    part += char
  }
  return part.trim()
}

/** 从结尾往前取，宽度不超过 widthPx，从一个完整的词开始（不从规格中间开始，6mm*30cm 只写 30cm 会被当成完整的尺寸）；最后一个词就放不下时只能从词中间断开。 */
function tailWithin(text: string, widthPx: number, fontPx: number): string {
  const chars = [...text]
  let start = chars.length
  for (let used = 0; start > 0; start -= 1) {
    used += estimateNameWidth(chars[start - 1], fontPx)
    if (used > widthPx) break
  }
  let wordStart = start
  while (wordStart < chars.length && inSameWord(chars[wordStart - 1], chars[wordStart])) wordStart += 1
  return chars.slice(wordStart < chars.length ? wordStart : start).join('').trim()
}

/**
 * 商品名折成一行或两行，放不下就省略中间、留住结尾：同一系列的几个商品，区别（颜色、尺寸、几件装）多半写在最后，截掉就分不清了。
 * 省略号写在第一行的末尾，第二行整行留给结尾；省略号按一个字的宽度留位置。截图（html2canvas）不支持 CSS 的 text-overflow，必须自己截。
 */
function fitNameLines(text: string, widthPx: number, fontPx: number, maxLines: 1 | 2): string[] {
  const clean = text.trim().replace(/\s+/g, ' ')
  const lines = fitLines(clean, widthPx, fontPx, 99)
  if (lines.length <= maxLines) return lines
  const room = widthPx - fontPx
  // 只有一行：前后各留一半
  if (maxLines === 1) return [`${headWithin(clean, room / 2, fontPx)}…${tailWithin(clean, room / 2, fontPx)}`]
  // 按空格折不下时，再试在规格的符号后面断开，能写全就不省略
  const first = headWithin(clean, widthPx, fontPx)
  const second = clean.slice(first.length).trimStart()
  if (estimateNameWidth(second, fontPx) <= widthPx) return [first, second]
  return [`${headBeforeEllipsis(clean, room, fontPx)}…`, tailWithin(clean, widthPx, fontPx)]
}

/** 商品名单元格：最多 2 行；双语版中文名最多 2 行、英文名取剩下的（合计最多 3 行，行高 36 px 放得下）。 */
export function productCellLines(lang: PdfLang, row: Pick<PdfRow, 'nameZh' | 'nameEn'>, columnWidth: number): CellLines {
  const width = cellContentWidth(columnWidth)
  const { primary, secondary } = namesToPrint(lang, row.nameZh, row.nameEn)
  const lines = fitNameLines(primary, width, CHECKLIST_NAME_FONT, 2)
  return { lines, secondary: secondary === null ? [] : fitNameLines(secondary, width, CHECKLIST_SECONDARY_FONT, lines.length > 1 ? 1 : 2) }
}

/** 等宽字体一个字的宽度，约 0.61 倍字号。 */
const CHECKLIST_CODE_CHAR = 0.61

/** 货号要一行印全：长货号（HB246-MA-083 这种）把字号缩小到放得下。 */
export function codeCellFont(code: string, columnWidth: number): number {
  const fits = cellContentWidth(columnWidth) / (Math.max(1, code.length) * CHECKLIST_CODE_CHAR)
  return Math.min(CHECKLIST_NAME_FONT, Math.floor(fits * 10) / 10)
}

/** 挂钩单元格：名称里常带臂长（「… 200」与「… 250」），所以最多折 2 行而不是截断；双语在名称下面再加一行型号编码。 */
export function hookCellLines(lang: PdfLang, row: Pick<PdfRow, 'hookName' | 'hookCode'>, columnWidth: number): CellLines {
  const width = cellContentWidth(columnWidth)
  if (lang === 'bi') {
    const name = row.hookName || row.hookCode
    return { lines: fitLines(name, width, CHECKLIST_HOOK_FONT, 2), secondary: row.hookCode && row.hookCode !== name ? [row.hookCode] : [] }
  }
  return { lines: fitLines(localizedModelName(lang, row.hookName, row.hookCode), width, CHECKLIST_HOOK_FONT, 2), secondary: [] }
}

/** 清单「列 / 行」一栏：挂钩商品写「孔位列 / 行」；层板 / 底板上的商品只写这一层左起第几个（哪一层写在分组标题里）。 */
export function positionCellText(row: Pick<PdfRow, 'col' | 'row' | 'surface'>): string {
  return row.surface === 'hook' ? `${row.col} / ${row.row}` : String(row.col)
}

/** 层板 / 底板上的商品不用挂钩：「挂钩」一栏写摆在哪里（层板 / 底板），平放的再写明「平放」；双语时英文放副行。 */
export function surfaceCellLines(text: PdfText, surface: Exclude<PdfRowSurface, 'hook'>, flat = false): CellLines {
  const lines = flat
    ? text.line(surface === 'base' ? 'planogram.pdf.checklist.onBaseFlat' : 'planogram.pdf.checklist.onDeckFlat')
    : text.line(surface === 'base' ? 'planogram.pdf.checklist.onBase' : 'planogram.pdf.checklist.onDeck')
  return { lines: lines.slice(0, 1), secondary: lines.slice(1) }
}

/** 列标题文案键（字面量写在这里：契约测试按字面量核对中英文消息文件里都有）。 */
export const CHECKLIST_COLUMN_LABEL_KEYS: Record<ChecklistColumnKey, string> = {
  no: 'planogram.pdf.col.no',
  photo: 'planogram.pdf.col.photo',
  bay: 'planogram.pdf.col.bay',
  pos: 'planogram.pdf.col.pos',
  code: 'planogram.pdf.col.code',
  barcode: 'planogram.pdf.col.barcode',
  product: 'planogram.pdf.col.product',
  hook: 'planogram.pdf.col.hook',
  perHook: 'planogram.pdf.col.perHook',
  total: 'planogram.pdf.col.total',
  retail: 'planogram.pdf.col.retail',
  checked: 'planogram.pdf.col.checked',
  notes: 'planogram.pdf.col.notes',
}

export function checklistColumns(options: Pick<PdfOptions, 'images' | 'barcode' | 'checkColumn'>): ChecklistColumnKey[] {
  const columns: ChecklistColumnKey[] = ['no', ...(options.images ? (['photo'] as const) : []), 'bay', 'pos', 'code']
  if (options.barcode) columns.push('barcode')
  columns.push('product', 'hook', 'perHook', 'total', 'retail')
  if (options.checkColumn) columns.push('checked')
  columns.push('notes')
  return columns
}

export type ChecklistEntry =
  | { kind: 'group'; bay: number; row: number; surface: PdfRowSurface }
  | { kind: 'row'; row: PdfRow }

export interface ChecklistLayout {
  columns: ChecklistColumnKey[]
  /** 每页分几栏（两栏放不下商品名最小宽度时改单栏）。 */
  columnsPerPage: 1 | 2
  /** 一栏的宽度与各列宽度（px；商品名列取剩余宽度）。 */
  columnWidth: number
  productWidth: number
  columnWidths: Record<ChecklistColumnKey, number>
  /** 表格起点 / 一栏表体可用高度 / 行高 / 分组行高 / 表头高度。 */
  tableTop: number
  bodyHeight: number
  rowHeight: number
  groupHeight: number
  headHeight: number
}

export function computeChecklistLayout(
  paper: PdfPaperSpec,
  options: Pick<PdfOptions, 'images' | 'barcode' | 'checkColumn' | 'lang'>,
  /** 清单的全部行：货号、挂钩两列按它收窄；不传就用固定列宽。 */
  rows: readonly PdfRow[] = [],
): ChecklistLayout {
  const bilingual = options.lang === 'bi'
  const columns = checklistColumns(options)
  const widths = fitChecklistColumns(checklistColumnWidths(options.lang), options.lang, rows)
  const fixedWidth = columns.filter((key) => key !== 'product').reduce((sum, key) => sum + widths[key], 0)
  const frame = paper.checklist
  const contentWidth = frame.widthPx - 2 * PAGE_MARGIN_X
  const twoColumnWidth = (contentWidth - CHECKLIST_COLUMN_GAP) / 2
  const columnsPerPage: 1 | 2 = frame.columns === 2 && twoColumnWidth - fixedWidth >= CHECKLIST_PRODUCT_MIN ? 2 : 1
  const columnWidth = columnsPerPage === 2 ? twoColumnWidth : contentWidth
  const tableTop = checklistSummaryTop(frame, options.lang) + checklistSummaryHeight(frame, options.lang)
  const headHeight = bilingual ? CHECKLIST_HEAD_HEIGHT_BILINGUAL : CHECKLIST_HEAD_HEIGHT
  const bodyHeight = footerTop(frame, options.lang) - CONTINUED_NOTE_HEIGHT - tableTop - headHeight
  return {
    columns,
    columnsPerPage,
    columnWidth,
    productWidth: Math.floor(columnWidth - fixedWidth),
    columnWidths: widths,
    tableTop,
    bodyHeight,
    rowHeight: bilingual ? CHECKLIST_ROW_HEIGHT_BILINGUAL : options.images ? CHECKLIST_ROW_HEIGHT_PHOTO : CHECKLIST_ROW_HEIGHT,
    groupHeight: CHECKLIST_GROUP_HEIGHT,
    headHeight,
  }
}

export interface ChecklistPage {
  /** 每栏一组条目（分组标题行 + 数据行）。 */
  columns: ChecklistEntry[][]
  firstNo: number
  lastNo: number
}

/**
 * 清单分栏分页：按「节 → 行 → 列」顺序依次填栏、满栏换下一栏、满页换下一页。
 * 一栏里新分组的标题行要和它的第一行一起放得下，否则整组换到下一栏（不留孤零零的标题）；
 * 同一组被栏 / 页切开时，下一栏顶部重复一次分组标题（与设计稿 05 一致）。
 */
export function paginateChecklist(
  groups: readonly PdfRowGroup[],
  layout: Pick<ChecklistLayout, 'columnsPerPage' | 'bodyHeight' | 'rowHeight' | 'groupHeight'>,
): ChecklistPage[] {
  const pages: ChecklistPage[] = []
  // 游标放进对象里：闭包里改写的变量，TypeScript 在调用点会把它收窄成初值（null），用对象属性就不会
  const cursor: { page: ChecklistPage | null; column: ChecklistEntry[]; used: number } = { page: null, column: [], used: 0 }

  const startPage = () => {
    const column: ChecklistEntry[] = []
    const page: ChecklistPage = { columns: [column], firstNo: 0, lastNo: 0 }
    pages.push(page)
    cursor.page = page
    cursor.column = column
    cursor.used = 0
  }
  const nextColumn = () => {
    if (!cursor.page || cursor.page.columns.length >= layout.columnsPerPage) {
      startPage()
      return
    }
    const column: ChecklistEntry[] = []
    cursor.page.columns.push(column)
    cursor.column = column
    cursor.used = 0
  }

  for (const group of groups) {
    let needHeader = true
    for (const row of group.rows) {
      if (!cursor.page) startPage()
      const need = (needHeader ? layout.groupHeight : 0) + layout.rowHeight
      // 空栏里也放不下（行高超过栏高的极端情况）就硬放一行，避免死循环
      if (cursor.used + need > layout.bodyHeight && cursor.column.length > 0) {
        nextColumn()
        needHeader = true
      }
      if (needHeader) {
        cursor.column.push({ kind: 'group', bay: group.bay, row: group.row, surface: group.surface })
        cursor.used += layout.groupHeight
        needHeader = false
      }
      cursor.column.push({ kind: 'row', row })
      cursor.used += layout.rowHeight
      const current = cursor.page as ChecklistPage
      if (current.firstNo === 0) current.firstNo = row.no
      current.lastNo = row.no
    }
  }
  return pages
}

// ---------------------------------------------------------------------------
// 整体分页
// ---------------------------------------------------------------------------

/** 整架画在一页上（每页 1～2 节）。 */
export interface BoardPagePlan {
  kind: 'board'
  pageNo: number
  bayFrom: number
  bayTo: number
}

/** 放大图：某一节的一部分。 */
export interface CloseupPagePlan {
  kind: 'closeup'
  pageNo: number
  window: CloseupWindow
}

/** 整架图：所有节画在一页上，标出每张放大图画的是哪一块。 */
export interface OverviewPagePlan {
  kind: 'overview'
  pageNo: number
}

export interface ChecklistPagePlan extends ChecklistPage {
  kind: 'checklist'
  pageNo: number
}

export type PdfPagePlan = BoardPagePlan | CloseupPagePlan | OverviewPagePlan | ChecklistPagePlan

export interface PdfPlan {
  paper: PdfPaperSpec
  boardLayout: BoardLayout
  /** 版面图用放大图时才有；整架画在一页上时是 null。 */
  closeup: CloseupLayout | null
  overview: OverviewLayout
  checklistLayout: ChecklistLayout
  pages: PdfPagePlan[]
  pageCount: number
  boardPageCount: number
  checklistPageCount: number
  /** 清单总行数。 */
  rowCount: number
}

/** 某一页的逻辑尺寸与版式（版面图页与清单页可以不同）。 */
export function pageFrameOf(paper: PdfPaperSpec, kind: PdfPagePlan['kind']): PdfPageFrame {
  return kind === 'checklist' ? paper.checklist : paper.board
}

/** 有没有层板不在任何一张放大图里（上面还没摆商品的）：门店要照图装层板，这时也得有整架图。 */
function hasDeckOutside(model: PdfModel, windows: readonly CloseupWindow[]): boolean {
  if (!model.ctx) return false
  const { shelf, decks, bayCount } = model.ctx
  return [...resolveDeckSurfaces(shelf, decks).values()]
    .flat()
    .some((deck) => deck.bayIndex <= bayCount && !windows.some((view) => inWindowBays(view, deck.bayIndex) && deck.top >= view.top && deck.top <= view.bottom))
}

/**
 * 先版面图，再执行清单，页码一路连续。
 * 版面图默认是放大图：只有一页时直接画；多于一页时前面加一张整架图。还没有商品时没有东西可放大，按整架画。
 * extents 是每件商品画出来占的范围（closeupLayout.itemExtents），由调用方从画布的条目视图算好传进来。
 */
export function planPdfPages(model: PdfModel, options: PdfOptions, extents: readonly ItemExtent[]): PdfPlan {
  const paper = PDF_PAPERS[options.paper]
  const snapshot = model.source.snapshot
  const legendLines = legendExtraLines(model)
  const boardLayout = computeBoardLayout(paper, snapshot.shelfModel, snapshot.plan.bayCount, options.scale, options.lang, legendLines)
  const checklistLayout = computeChecklistLayout(paper, options, model.rows)
  const closeups =
    options.boardStyle === 'closeup' && extents.length > 0
      ? planCloseups({
          extents,
          shelf: snapshot.shelfModel,
          area: closeupArea(paper.board, options),
          bayTitlePx: CLOSEUP_BAY_TITLE,
          pxPerMm: PX_PER_MM,
          paperShortMm: Math.min(paper.widthMm, paper.heightMm),
        })
      : null
  const pages: PdfPagePlan[] = []
  if (options.board && closeups) {
    if (closeups.windows.length > 1 || hasDeckOutside(model, closeups.windows)) pages.push({ kind: 'overview', pageNo: 1 })
    for (const view of closeups.windows) pages.push({ kind: 'closeup', pageNo: pages.length + 1, window: view })
  } else if (options.board) {
    for (const span of boardLayout.pages) pages.push({ kind: 'board', pageNo: pages.length + 1, bayFrom: span.bayFrom, bayTo: span.bayTo })
  }
  const boardPageCount = pages.length
  if (options.checklist) {
    for (const page of paginateChecklist(model.groups, checklistLayout)) pages.push({ kind: 'checklist', pageNo: pages.length + 1, ...page })
    // 没有任何明细时也要有一页（空清单页：只有表头与合计），否则勾了「执行清单」却什么都没有
    if (pages.length === boardPageCount) {
      pages.push({ kind: 'checklist', pageNo: pages.length + 1, columns: [[]], firstNo: 0, lastNo: 0 })
    }
  }
  return {
    paper,
    boardLayout,
    closeup: closeups ? { scale: closeups.scale, ratio: ratioOf(closeups.scale) } : null,
    overview: computeOverviewLayout(paper, snapshot.shelfModel, snapshot.plan.bayCount, options.lang, legendLines),
    checklistLayout,
    pages,
    pageCount: pages.length,
    boardPageCount,
    checklistPageCount: pages.length - boardPageCount,
    rowCount: model.rows.length,
  }
}

/** 没选过纸张时按方案挑方向：版面图页数少的优先（一节一页最好认），页数一样就挑画得大的。 */
export function suggestPaper(model: PdfModel, options: PdfOptions, extents: readonly ItemExtent[]): PdfPaper {
  const plans = (['a3-landscape', 'a3-portrait'] as const).map((paper) => planPdfPages(model, { ...options, paper, board: true, checklist: false }, extents))
  const scaleOf = (plan: PdfPlan) => (plan.closeup ?? plan.boardLayout).scale
  const [landscape, portrait] = plans
  const fewer = portrait.boardPageCount - landscape.boardPageCount
  return (fewer < 0 || (fewer === 0 && scaleOf(portrait) > scaleOf(landscape)) ? portrait : landscape).paper.key
}

/**
 * 图例里怎么说价签和货号：价签够大就带货号，太小的只印零售价。
 * 价签上印不下的货号，有序号时按序号去清单里查，没有序号时印在照片上（画法见 BoardCanvas 的 ItemShape）。
 */
export function tagLegendKeys(options: Pick<PdfOptions, 'prices' | 'bubbles'>, tags: { withCode: boolean; withoutCode: boolean }): string[] {
  const keys: string[] = []
  if (tags.withCode) keys.push(options.prices ? 'planogram.pdf.legend.tagText' : 'planogram.pdf.legend.tagCode')
  else if (options.prices) keys.push('planogram.pdf.legend.tagPrice')
  if (tags.withoutCode) keys.push(options.bubbles ? 'planogram.pdf.legend.tagSmall' : 'planogram.pdf.legend.photo')
  return keys
}

// ---------------------------------------------------------------------------
// 页眉 / 文件名 / 展示格式
// ---------------------------------------------------------------------------

/** 页眉里的日期：悉尼时区的 YYYY-MM-DD；没有日期显示 —。 */
export function formatPdfDate(value: string | null | undefined): string {
  const text = formatUpdatedAt(value ?? null, true)
  return text === '—' ? text : text.slice(0, 10)
}

export interface PdfHeaderInfo {
  title: string
  /** 页眉第二行的几段（货架 / 挂钩 / 版本日期 / 制图人）。 */
  meta: string[]
  /** 其中单独的几段：放大图的页头地方小，只挑着写。 */
  shelf: string
  version: string
  by: string | null
}

/** 页眉文案（版面图第 1 页的页眉，也是弹窗「页眉文案预览」的来源）。 */
export function buildHeaderInfo(model: PdfModel, text: PdfText): PdfHeaderInfo {
  const { snapshot } = model.source
  const shelfName = localizedModelName(text.lang, snapshot.shelfModel.name, snapshot.shelfModel.code)
  const hookName = model.mainHook ? localizedModelName(text.lang, model.mainHook.name, model.mainHook.code) : '—'
  const version = snapshot.version
  const date = formatPdfDate(model.source.date)
  const versionText = model.source.published
    ? text.joined('planogram.pdf.metaVersionPublished', { version, date })
    : text.joined('planogram.pdf.metaVersionDraft', { version, date })
  const shelf = text.joined('planogram.pdf.metaShelf', { shelf: shelfName, bays: snapshot.plan.bayCount })
  const by = model.source.by ? text.joined('planogram.pdf.metaBy', { by: model.source.by }) : null
  const meta = [
    shelf,
    // 只有层板 / 底板上的商品：方案里没有挂钩，这一段不写（否则只会是「挂钩 —」）
    ...(pdfContentKind(model) === 'deck'
      ? []
      : [
          model.hookKinds > 1
            ? text.joined('planogram.pdf.metaHookMany', { hook: hookName, count: model.hookKinds })
            : text.joined('planogram.pdf.metaHook', { hook: hookName }),
        ]),
    versionText,
    ...(by ? [by] : []),
  ]
  return { title: sheetTitle(text, 'board', snapshot.plan.name), meta, shelf, version: versionText, by }
}

/** 导出弹窗里的页眉文案预览：用「 · 」连起来的一行（方案名 · 货架 · 间距 · 版本 · 日期 · 制图 · 页码）。 */
export function buildHeaderPreviewLine(model: PdfModel, text: PdfText): string {
  const { snapshot } = model.source
  const parts = [
    snapshot.plan.name,
    localizedModelName(text.lang, snapshot.shelfModel.name, snapshot.shelfModel.code),
    text.joined('planogram.pdf.previewGap', { gx: snapshot.plan.gapXMm, gy: snapshot.plan.gapYMm }),
    `v${snapshot.version}`,
    formatPdfDate(model.source.date),
    ...(model.source.by ? [text.joined('planogram.pdf.metaBy', { by: model.source.by })] : []),
    text.joined('planogram.pdf.previewPageNo'),
  ]
  return parts.join(' · ')
}

/** 文件名：Planogram_<方案名>_v<版本>_<zh|en|bi>_<yyyymmdd>.pdf（方案名里的非法字符换成 _；日期取悉尼当天）。 */
export function buildPdfFileName(args: { planName: string; version: number; lang: PdfLang; date?: Date }): string {
  const day = formatSydneyIsoDate(args.date ?? new Date()).replace(/-/g, '')
  const name = sanitizeFileNamePart(args.planName) || 'plan'
  return `Planogram_${name}_v${args.version}_${args.lang}_${day}.pdf`
}

/** 用户改过的文件名：补 .pdf 后缀、去掉路径分隔符等非法字符；空名回退到默认名。 */
export function normalizePdfFileName(input: string, fallback: string): string {
  const base = sanitizeFileNamePart(input.trim().replace(/\.pdf$/i, ''))
  return base ? `${base}.pdf` : fallback
}

/** 成品图的文件名：跟着 PDF 的文件名走，末尾加上第几节。 */
export function posterFileName(pdfFileName: string, bay: string): string {
  return `${pdfFileName.replace(/\.pdf$/i, '')}_bay${bay}.jpg`
}

/** 条目冲突 → 是否整体有 error 级冲突（导出弹窗底部「导出会在图上标红」用）。 */
export function countErrorItems(conflicts: readonly Pick<ConflictDto, 'itemGuid' | 'severity'>[]): number {
  return new Set(conflicts.filter((conflict) => conflict.severity === 'error').map((conflict) => conflict.itemGuid)).size
}

/** 清单里「节 / 行」分组标题文案：挂孔行、某一行的层板、底板各一种说法。 */
export function groupTitle(text: PdfText, bay: number, row: number, surface: PdfRowSurface = 'hook'): string {
  if (surface === 'base') return text.joined('planogram.pdf.checklist.groupBase', { bay })
  if (surface === 'deck') return text.joined('planogram.pdf.checklist.groupDeck', { bay, row })
  return text.joined('planogram.pdf.checklist.group', { bay, row })
}

/** 页脚最下面一行：左边是品牌行，右边是页码。方案名太长就截短，不压到页码（截图不会自动补省略号）。 */
const PAGE_ROW_FONT = 10
const PAGE_ROW_GAP = 24

export function brandLine(text: PdfText, name: string, version: number, rowWidthPx: number, pageNo: string): string {
  const full = text.one('planogram.pdf.brand', { name, version })
  const over = estimateTextWidth(full, PAGE_ROW_FONT) + PAGE_ROW_GAP + estimateTextWidth(pageNo, PAGE_ROW_FONT) - rowWidthPx
  if (over <= 0) return full
  const kept = headWithin(name, estimateTextWidth(name, PAGE_ROW_FONT) - over - PAGE_ROW_FONT, PAGE_ROW_FONT)
  return text.one('planogram.pdf.brand', { name: `${kept}…`, version })
}

/** 清单「续」页提示：下一页的页码与序号范围。 */
export function continuedNote(text: PdfText, nextPageNo: number, from: number, to: number): string {
  return text.joined('planogram.pdf.checklist.continued', { page: nextPageNo, from, to })
}
