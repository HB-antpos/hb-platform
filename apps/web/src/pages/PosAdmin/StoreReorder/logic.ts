import type {
  PlaceReorderLine,
  ReorderItem,
  ReorderOpportunity,
  ReorderParameters,
  ReorderSetting,
  ReorderStatus,
  ReorderSupplier,
} from '../../../types/storeReorder'

/**
 * 供应商订货推荐页的纯逻辑：地址栏 ↔ 页面状态、供应商分组、订货清单和合计、复制用的文字、报错对照。
 * 不碰 React 和接口，Node 里能直接测。数字都用接口给的，这里只做「改过的数量」带来的合计。
 */

export const STORE_REORDER_PATH = '/pos-admin/store-reorder'

/** 表里的顺序和接口一致：该订了、已订够了（也是缺货，只是货在路上）、可以等、库存没数。 */
export const REORDER_STATUSES: readonly ReorderStatus[] = ['due', 'ordered', 'wait', 'no-stock']
export type ReorderStatusFilter = ReorderStatus | 'all'

/** 「别店好卖」先列这么多，点「显示全部」再取完。 */
export const OPPORTUNITY_FIRST_PAGE = 30

/**
 * 两头的列固定住之后，中间至少还要露出这么宽（一列半左右），固定才有意义；
 * 再窄，固定的列会把中间的列全盖住。
 */
export const PIN_MIN_MIDDLE = 120

/**
 * 表格容器够不够宽，能把两头的列（商品；建议订货和状态，或首批建议和操作）固定住、只让中间的列横向滚。
 * pinnedWidth 是要固定的那几列一共多宽。
 * 看的是容器而不是浏览器窗口：侧边栏收起来和展开，同一个窗口下表格差一百多像素。
 */
export function canPinColumns(containerWidth: number, pinnedWidth: number): boolean {
  return containerWidth >= pinnedWidth + PIN_MIN_MIDDLE
}

/**
 * 表格的列怎么排。够宽（两头固定）时照原样。
 * 不够宽时不固定，改成把「订几个」那几列挪到商品后面：手机和很窄的窗口上不用横向滚就看得到要订多少，别的列往后滚着看。
 * 第一列（商品）不动；front 是要挪到前面的列的 key，挪过去之后保持它们原来的先后。
 */
export function arrangeColumns<T extends { key?: unknown }>(columns: readonly T[], pinned: boolean, front: readonly string[]): T[] {
  if (pinned || columns.length === 0) return [...columns]
  const [first, ...rest] = columns
  const isFront = (column: T) => front.includes(String(column.key))
  return [first, ...rest.filter(isFront), ...rest.filter((column) => !isFront(column))]
}

// ---- 地址栏 ----

export interface StoreReorderQuery {
  storeCode?: string
  supplierCode?: string
  status: ReorderStatusFilter
}

export function parseStoreReorderSearch(search: string): StoreReorderQuery {
  const params = new URLSearchParams(search)
  const status = params.get('status')
  return {
    storeCode: params.get('store')?.trim() || undefined,
    supplierCode: params.get('supplier')?.trim() || undefined,
    status: REORDER_STATUSES.includes(status as ReorderStatus) ? (status as ReorderStatus) : 'all',
  }
}

export function serializeStoreReorderQuery(query: StoreReorderQuery): string {
  const params = new URLSearchParams()
  if (query.storeCode) params.set('store', query.storeCode)
  if (query.supplierCode) params.set('supplier', query.supplierCode)
  if (query.status !== 'all') params.set('status', query.status)
  return params.toString()
}

// ---- 供应商列表 ----

export interface SupplierGroups {
  /** 有商品该订了的：最紧的排前面 */
  due: ReorderSupplier[]
  /** 都可以等的：有货在路上的排前面 */
  wait: ReorderSupplier[]
}

function nameOf(supplier: ReorderSupplier): string {
  return supplier.supplierName || supplier.supplierCode
}

export function groupSuppliers(suppliers: readonly ReorderSupplier[]): SupplierGroups {
  const byName = (left: ReorderSupplier, right: ReorderSupplier) => nameOf(left).localeCompare(nameOf(right), 'en')
  const due = suppliers
    .filter((supplier) => supplier.dueCount > 0)
    .sort((left, right) =>
      (left.minDaysOfCover ?? Number.POSITIVE_INFINITY) - (right.minDaysOfCover ?? Number.POSITIVE_INFINITY) || byName(left, right))
  const wait = suppliers
    .filter((supplier) => supplier.dueCount === 0)
    .sort((left, right) => right.openPlacedOrderCount - left.openPlacedOrderCount || byName(left, right))
  return { due, wait }
}

/** 地址栏里的供应商还在就用它；没有（没选过、或者重算后这家没有要看的了）就选第一家。 */
export function pickSupplier(groups: SupplierGroups, supplierCode: string | undefined): ReorderSupplier | undefined {
  const all = [...groups.due, ...groups.wait]
  return all.find((supplier) => supplier.supplierCode === supplierCode) ?? all[0]
}

// ---- 推荐表 ----

/** 改过的订货数量：商品编码 → 数量。只存在页面里，不存服务器。 */
export type QuantityEdits = Readonly<Record<string, number>>

/** 没改过时订几个：该订了的就是建议量，其余（可以等、已订够了）默认不订。 */
export function defaultQuantity(item: Pick<ReorderItem, 'status' | 'suggestedQuantity'>): number {
  return item.status === 'due' ? item.suggestedQuantity : 0
}

export function quantityOf(item: ReorderItem, edits: QuantityEdits): number {
  // 库存没数的不给建议量，也不让在这里订。
  if (item.status === 'no-stock') return 0
  return edits[item.productCode] ?? defaultQuantity(item)
}

export function countByStatus(items: readonly ReorderItem[]): Record<ReorderStatus, number> {
  const counts: Record<ReorderStatus, number> = { due: 0, ordered: 0, wait: 0, 'no-stock': 0 }
  for (const item of items) counts[item.status] += 1
  return counts
}

function contains(value: string | null | undefined, keyword: string): boolean {
  return Boolean(value) && value!.toLowerCase().includes(keyword)
}

/** 按状态和关键字（货号、条码、名称）筛；顺序不动，接口已经把最紧的排在前面。 */
export function filterItems(items: readonly ReorderItem[], status: ReorderStatusFilter, keyword: string): ReorderItem[] {
  const needle = keyword.trim().toLowerCase()
  return items.filter((item) =>
    (status === 'all' || item.status === status)
    && (!needle || contains(item.itemNumber, needle) || contains(item.barcode, needle) || contains(item.productName, needle)))
}

/** 撑不到「到货 + 安全」那么多天：标红。没货的也算。 */
export function isTight(item: Pick<ReorderItem, 'status' | 'stockQuantity' | 'daysOfCover'>, leadSafetyDays: number): boolean {
  if (item.status === 'due') return true
  if (typeof item.stockQuantity === 'number' && item.stockQuantity <= 0) return true
  return typeof item.daysOfCover === 'number' && item.daysOfCover < leadSafetyDays
}

// ---- 订货清单 ----

export interface OrderLine {
  productCode: string
  itemNumber: string
  productName: string
  quantity: number
  purchasePrice: number | null
  /** 来自「别店好卖」里加入订货的 */
  isOpportunity: boolean
}

/**
 * 这次要订的：推荐表里数量大于 0 的，加上「别店好卖」里已加入订货的。
 * 同一个商品两边都有的只算推荐表那一行（正常不会出现：本店有了库存就不在别店好卖里）。
 */
export function buildOrderLines(
  items: readonly ReorderItem[],
  edits: QuantityEdits,
  opportunities: readonly ReorderOpportunity[],
): OrderLine[] {
  const lines: OrderLine[] = []
  const seen = new Set<string>()
  for (const item of items) {
    const quantity = quantityOf(item, edits)
    if (quantity <= 0) continue
    seen.add(productKey(item.productCode))
    lines.push({
      productCode: item.productCode,
      itemNumber: item.itemNumber ?? '',
      productName: item.productName ?? '',
      quantity,
      purchasePrice: item.purchasePrice ?? null,
      isOpportunity: false,
    })
  }
  for (const opportunity of opportunities) {
    const quantity = opportunity.addedQuantity ?? 0
    if (opportunity.status !== 'added' || quantity <= 0 || seen.has(productKey(opportunity.productCode))) continue
    lines.push({
      productCode: opportunity.productCode,
      itemNumber: opportunity.itemNumber ?? '',
      productName: opportunity.productName ?? '',
      quantity,
      purchasePrice: opportunity.purchasePrice ?? null,
      isOpportunity: true,
    })
  }
  return lines
}

export interface OrderTotals {
  lineCount: number
  quantity: number
  /** 按进货价算的金额；看不到进货价的账号为空 */
  amount: number | null
}

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100
}

export function summarizeOrder(lines: readonly OrderLine[], canSeeCost: boolean): OrderTotals {
  const quantity = lines.reduce((sum, line) => sum + line.quantity, 0)
  const amount = canSeeCost
    ? round2(lines.reduce((sum, line) => sum + line.quantity * (line.purchasePrice ?? 0), 0))
    : null
  return { lineCount: lines.length, quantity, amount }
}

export type MinOrderCheck =
  | { kind: 'none' }
  | { kind: 'met'; minimum: number }
  | { kind: 'short'; minimum: number; shortBy: number }

/** 整单起订金额够不够；没设起订金额、或者看不到金额的不提示。 */
export function checkMinOrder(amount: number | null, minOrderAmount: number | null | undefined): MinOrderCheck {
  if (amount === null || typeof minOrderAmount !== 'number' || minOrderAmount <= 0) return { kind: 'none' }
  return amount >= minOrderAmount
    ? { kind: 'met', minimum: minOrderAmount }
    : { kind: 'short', minimum: minOrderAmount, shortBy: round2(minOrderAmount - amount) }
}

export function toPlaceLines(lines: readonly OrderLine[]): PlaceReorderLine[] {
  return lines.map(({ productCode, quantity }) => ({ productCode, quantity }))
}

/**
 * 复制给供应商的订货清单：一行一个商品「货号 名称 × 数量」。
 * 不带进货价，也不带内部的商品编码和条码。
 */
export function buildOrderText(header: string, lines: readonly OrderLine[], footer: string): string {
  const rows = lines.map((line) => [line.itemNumber, line.productName, `× ${line.quantity}`].filter(Boolean).join('  '))
  return [header, ...rows, footer].join('\n')
}

// ---- 仓库商品：加进订货购物车 ----

export interface CartTopUpPlan {
  /** 要往购物车里加的：商品编码和还差的数量 */
  adds: PlaceReorderLine[]
  /** 购物车里已经够了、不用再加的有几个 */
  alreadyEnough: number
}

function productKey(productCode: string): string {
  return productCode.trim().toUpperCase()
}

/** 是不是同一个商品：编码不分大小写、不看两头的空格（各张表里存的写法不完全一样）。 */
export function sameProductCode(left: string | null | undefined, right: string | null | undefined): boolean {
  return typeof left === 'string' && typeof right === 'string' && productKey(left) === productKey(right)
}

/** 购物车里每个商品现在有多少（同一个商品有几行的加起来）。 */
export function cartQuantities(cartItems: readonly { productCode: string; quantity: number }[]): Map<string, number> {
  const quantities = new Map<string, number>()
  for (const item of cartItems) quantities.set(productKey(item.productCode), (quantities.get(productKey(item.productCode)) ?? 0) + item.quantity)
  return quantities
}

export function cartQuantityOf(quantities: ReadonlyMap<string, number> | null | undefined, productCode: string): number {
  return quantities?.get(productKey(productCode)) ?? 0
}

/**
 * 把购物车补到这次要订的数量：购物车里已经有的只补差额，够了的不动，更不会减。
 * 购物车的接口是「在现有数量上加」，直接把建议量加进去的话，点两次、或者隔天再点一次就翻倍。
 */
export function planCartTopUp(lines: readonly PlaceReorderLine[], inCart: ReadonlyMap<string, number>): CartTopUpPlan {
  const adds: PlaceReorderLine[] = []
  let alreadyEnough = 0
  for (const line of lines) {
    const missing = line.quantity - cartQuantityOf(inCart, line.productCode)
    if (missing > 0) adds.push({ productCode: line.productCode, quantity: missing })
    else alreadyEnough += 1
  }
  return { adds, alreadyEnough }
}

// ---- 订货参数 ----

/** 表单里的四个数；空 = 这一级不单独设，跟上一级。 */
export type ParameterDraft = Required<{ [Key in keyof ReorderParameters]: number | null }>

const EMPTY_PARAMETERS: ParameterDraft = { orderCycleDays: null, leadTimeDays: null, safetyDays: null, minOrderAmount: null }

/** 方案里的默认：订货周期 14 天、到货 7 天、安全 7 天，没有起订金额。 */
export const SYSTEM_PARAMETERS: ParameterDraft = { orderCycleDays: 14, leadTimeDays: 7, safetyDays: 7, minOrderAmount: null }

/** 后端收的范围：订货周期 1–180 天，到货和安全 0–180 天，起订金额 0–1,000,000（0 = 没有要求）。 */
export const PARAMETER_LIMITS = { maxDays: 180, maxAmount: 1_000_000 } as const

function resolved(parameters: ReorderParameters | null | undefined, fallback: ParameterDraft): ParameterDraft {
  return {
    orderCycleDays: parameters?.orderCycleDays ?? fallback.orderCycleDays,
    leadTimeDays: parameters?.leadTimeDays ?? fallback.leadTimeDays,
    safetyDays: parameters?.safetyDays ?? fallback.safetyDays,
    minOrderAmount: parameters?.minOrderAmount ?? fallback.minOrderAmount,
  }
}

/** 某一项留空时实际用的是多少（输入框里的灰字）：只对这家店生效时跟供应商的默认，否则跟系统默认。 */
export function inheritedParameters(setting: ReorderSetting, storeOnly: boolean): ParameterDraft {
  return storeOnly ? resolved(setting.supplierDefault, SYSTEM_PARAMETERS) : SYSTEM_PARAMETERS
}

/**
 * 表单里填什么：填实际在用的数，看到多少就是多少。
 * 勾了「只对这家店生效」填这家店的（没单独设过的项和供应商的默认一样），没勾填供应商的默认。
 */
export function parameterDraftFor(setting: ReorderSetting, storeOnly: boolean): ParameterDraft {
  return resolved(storeOnly ? setting.storeOverride : setting.supplierDefault, inheritedParameters(setting, storeOnly))
}

/** 一开始勾不勾「只对这家店生效」：这家店单独设过就勾上。 */
export function initialParameterDraft(setting: ReorderSetting): { storeOnly: boolean; draft: ParameterDraft } {
  const storeOnly = Boolean(setting.storeOverride)
  return { storeOnly, draft: parameterDraftFor(setting, storeOnly) }
}

const PARAMETER_KEYS: readonly (keyof ParameterDraft)[] = ['orderCycleDays', 'leadTimeDays', 'safetyDays', 'minOrderAmount']

/** 表单里的数实际生效是多少：留空的项跟上一级。 */
function effectiveDraft(draft: ParameterDraft, inherited: ParameterDraft): ParameterDraft {
  return resolved(draft, inherited)
}

/**
 * 只留和上一级不一样的项，一样的不单独存。
 * 表单里填的是实际在用的数，照原样全存的话，分店只改一个数、另外三个也会被钉死：以后总部改了供应商的默认，这家店跟不上。
 */
function differencesFrom(draft: ParameterDraft, inherited: ParameterDraft): ParameterDraft {
  const result = { ...EMPTY_PARAMETERS }
  for (const key of PARAMETER_KEYS) result[key] = draft[key] === inherited[key] ? null : draft[key]
  return result
}

function sameParameters(left: ParameterDraft, right: ParameterDraft): boolean {
  return PARAMETER_KEYS.every((key) => left[key] === right[key])
}

/** 这一级的数有没有改过（留空 = 跟上一级，和上一级的数一样不算改）。 */
function levelChanged(setting: ReorderSetting, storeOnly: boolean, draft: ParameterDraft): boolean {
  return !sameParameters(effectiveDraft(draft, inheritedParameters(setting, storeOnly)), parameterDraftFor(setting, storeOnly))
}

/** 有没有要保存的：数改过；或者取消了「只对这家店生效」，而这家店原来单独设过（保存会清掉它）。 */
export function isParameterDirty(setting: ReorderSetting, storeOnly: boolean, draft: ParameterDraft): boolean {
  return levelChanged(setting, storeOnly, draft) || (!storeOnly && Boolean(setting.storeOverride))
}

export interface ParameterSave {
  storeCode: string | null
  parameters: ParameterDraft
}

/**
 * 保存要发哪几次请求（每一级只存和上一级不一样的项；四项都一样 = 这一级不单独设，后端会把那一行删掉）：
 * - 勾了「只对这家店生效」：只写这家店的；
 * - 没勾：数改过才写供应商的默认；这家店原来单独设过的要清掉，不然保存之后这家店用的还是旧的那份。
 */
export function planParameterSave(setting: ReorderSetting, storeCode: string, storeOnly: boolean, draft: ParameterDraft): ParameterSave[] {
  const parameters = differencesFrom(draft, inheritedParameters(setting, storeOnly))
  if (storeOnly) return levelChanged(setting, true, draft) ? [{ storeCode, parameters }] : []
  const saves: ParameterSave[] = []
  if (levelChanged(setting, false, draft)) saves.push({ storeCode: null, parameters })
  if (setting.storeOverride) saves.push({ storeCode, parameters: EMPTY_PARAMETERS })
  return saves
}

// ---- 别店好卖的门槛 ----

/** 后端收的范围：至少几家店 1–500，店均销量大于 0、不超过 100,000，「不要」之后隔 1–3650 天。 */
export const THRESHOLD_LIMITS = { maxStores: 500, maxAverageSales: 100_000, maxDismissDays: 3650 } as const

// ---- 格式 ----

const moneyFormat = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const wholeMoneyFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })

/** 单价：$4.00 */
export function formatPrice(value: number): string {
  return `$${moneyFormat.format(value)}`
}

/** 合计金额：$2,460；不是整数的留两位。 */
export function formatAmount(value: number): string {
  return `$${(Number.isInteger(value) ? wholeMoneyFormat : moneyFormat).format(value)}`
}

/** 0.86 → 86 */
export function percentOf(ratio: number): number {
  return Math.round(ratio * 100)
}

// ---- 报错 ----

/** 错误码 → 英文界面用的文案键；中文界面直接显示接口给的中文说明。 */
const ERROR_KEYS: Readonly<Record<string, string>> = {
  INVALID_REQUEST: 'errors.invalidRequest',
  INVENTORY_NOT_ALLOWED: 'errors.notAllowed',
  INVENTORY_STORE_NOT_ALLOWED: 'errors.notAllowed',
  INVENTORY_NOT_ENABLED: 'errors.notEnabled',
  INVENTORY_BUSY: 'errors.busy',
  PRODUCT_NOT_FOUND: 'errors.productNotFound',
  REORDER_STOCK_NOT_READY: 'errors.stockNotReady',
  REORDER_SALES_REFRESHING: 'errors.salesRefreshing',
  REORDER_JUST_REFRESHED: 'errors.justRefreshed',
  REORDER_WAREHOUSE_SUPPLIER: 'errors.warehouseSupplier',
  REORDER_ORDER_NOT_FOUND: 'errors.orderNotFound',
  REORDER_ORDER_CLOSED: 'errors.orderClosed',
  REORDER_OPPORTUNITY_NOT_FOUND: 'errors.opportunityGone',
  REORDER_EXCLUSION_NOT_FOUND: 'errors.exclusionGone',
  // 这两个不是后端给的：订货购物车的接口失败时不带错误码，cart.ts 里补上。
  REORDER_CART_FAILED: 'errors.cart',
  REORDER_CART_NOT_ALLOWED: 'errors.cartNotAllowed',
}

interface RawError {
  name?: unknown
  payload?: { errorCode?: unknown; message?: unknown }
}

export function errorCodeOf(error: unknown): string {
  const code = ((error ?? {}) as RawError).payload?.errorCode
  return typeof code === 'string' ? code : ''
}

/** 页面上这份已经过时（别人刚算过、刚点过）：提示之后要重新取一次。 */
const STALE_CODES: ReadonlySet<string> = new Set([
  'REORDER_JUST_REFRESHED',
  'REORDER_OPPORTUNITY_NOT_FOUND',
  'REORDER_ORDER_NOT_FOUND',
  'REORDER_ORDER_CLOSED',
  'REORDER_EXCLUSION_NOT_FOUND',
  'INVENTORY_NOT_ENABLED',
])

export function isStale(error: unknown): boolean {
  return STALE_CODES.has(errorCodeOf(error))
}

/** 重新计算算得久，网关等不及先断开了（504 / 408）：后台还在算，不是算失败。 */
export function isStillRunning(error: unknown): boolean {
  const status = ((error ?? {}) as { status?: unknown }).status
  return status === 504 || status === 408
}

export type ReorderError = { kind: 'abort' } | { kind: 'error'; key: string; message: string | null }

/** 请求取消的不提示；其余带上接口的中文说明和英文界面用的文案键。 */
export function resolveReorderError(error: unknown): ReorderError {
  const raw = (error ?? {}) as RawError
  if (raw.name === 'AbortError') return { kind: 'abort' }
  const code = errorCodeOf(error)
  const message = typeof raw.payload?.message === 'string' ? raw.payload.message.trim() : ''
  const fallback = error instanceof TypeError ? 'errors.network' : 'errors.unknown'
  return { kind: 'error', key: ERROR_KEYS[code] ?? fallback, message: code && message ? message : null }
}
