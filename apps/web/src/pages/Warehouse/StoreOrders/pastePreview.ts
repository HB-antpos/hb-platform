import type {
  PasteReplaceStoreOrderLinesPayload,
  StoreOrderBatchLookupItem,
  StoreOrderPasteAction,
  StoreOrderProductItem,
  StoreOrderReturnDisposition,
  StoreOrderReturnReason,
} from '../../../types/storeOrder'
import {
  buildReturnPayloadFields,
  resolveReturnLineConflict,
  type StoreOrderReturnLineConflict,
} from './storeOrderReturnLogic'
export type { StoreOrderPasteAction } from '../../../types/storeOrder'

/**
 * returnConflict：负数（退货）行撞上本单已有订货的同一商品，不能导入。
 * ambiguous：货号对应多个非仓库商品，选定其中一个之前不能导入。
 */
export type StoreOrderPastePreviewStatus =
  | 'new'
  | 'existing'
  | 'invalidQuantity'
  | 'unmatched'
  | 'returnConflict'
  | 'ambiguous'
export type StoreOrderPastePreviewFilter =
  | 'all'
  | 'importable'
  | 'invalid'
  | 'unmatched'
  | 'existing'
  | 'return'
  | 'nonWarehouse'

export interface StoreOrderPasteColumnMapping {
  itemNumber: number
  quantity: number
  price: number
}

export type StoreOrderPasteQuantityMode = 'direct' | 'inner'

export interface ParseStoreOrderPasteRowsOptions {
  /**
   * 是否把负数识别成退货行：只有写入目标是发货数量、且当前账号有「分店订单退货」权限时才打开。
   * 关闭时负数仍按原规则判「数量异常」。
   */
  allowNegative?: boolean
}

/** Excel 粘贴里整批退货行共用的原因 / 处置 / 备注。 */
export interface StoreOrderPasteReturnInfo {
  returnReason?: StoreOrderReturnReason | null
  returnDisposition?: StoreOrderReturnDisposition | null
  returnNote?: string | null
}

export interface BuildPasteSubmitItemsOptions {
  quantityMode?: StoreOrderPasteQuantityMode
  /** 有退货行时必须提供；缺原因的退货行后端会拒绝，页面在提交前拦下。 */
  returnInfo?: StoreOrderPasteReturnInfo
}

export interface ParsedStoreOrderPasteItem {
  rowIndex: number
  itemNumber: string
  quantity: number
  quantityRaw?: string
  quantityValid: boolean
  /** 原始数量是负数（无论有没有被当成退货接受）；用于在「数量异常」上说明原因。有值才带。 */
  quantityNegative?: boolean
  price?: number
}

export interface ExistingStoreOrderPasteLine {
  productCode: string
  quantity?: number
  allocQuantity?: number
}

export interface StoreOrderPastePreviewItem extends ParsedStoreOrderPasteItem {
  product?: StoreOrderProductItem
  valid: boolean
  status: StoreOrderPastePreviewStatus
  action: StoreOrderPasteAction
  existingQuantity?: number
  existingAllocQuantity?: number
  /** 这一行是退货行（数量为负且已被接受）。有值才带，普通行的形状与改动前一致。 */
  isReturn?: true
  /** 退货行与本单已有明细的关系（见 resolveReturnLineConflict）；只有退货行才带。 */
  returnConflict?: StoreOrderReturnLineConflict
  /** 匹配到的不是仓库商品（含货号重名待选的行）。有值才带，仓库商品行的形状与改动前一致。 */
  isNonWarehouseProduct?: true
  /** 货号重名时每个候选商品各自算好的预览行；用户选中哪个就整行换成哪个，选完仍可改选。 */
  candidateItems?: StoreOrderPastePreviewItem[]
}

export type StoreOrderPasteSubmitItem = PasteReplaceStoreOrderLinesPayload['items'][number]

function normalizeLookupKey(value: string | undefined) {
  return value?.trim().toLowerCase() ?? ''
}

/**
 * Excel 里负数的几种写法统一成 "-N"：会计格式的 "(5)"，以及开头是 Unicode 减号 / 短横 / 全角减号的 "−5"。
 * 其余写法（小数、千分位、文字）仍然不认，保持原来「只收整数」的严格度。
 */
function normalizeSignedQuantityText(value: string) {
  const accounting = /^\((\d+)\)$/.exec(value)
  if (accounting) {
    return `-${accounting[1]}`
  }
  return value.replace(/^[−–—－]/, '-')
}

function parseQuantity(
  rawQuantity: string | undefined,
  quantityColumnEnabled: boolean,
  quantityMode: StoreOrderPasteQuantityMode,
  allowNegative: boolean,
) {
  if (!quantityColumnEnabled) {
    return { quantity: 1, quantityValid: true }
  }

  const normalized = rawQuantity?.trim() ?? ''
  if (!normalized) {
    // 数量列为空时，普通写入用于清零；inner 写入仍按 1 个中包换算。
    return { quantity: quantityMode === 'inner' ? 1 : 0, quantityValid: true }
  }

  // 负数 = 退货，必须是 −N（N ≥ 1）。"-0" / "(0)" 不算负数，也不当 0 收，落到下面沿用原规则判异常。
  const negativeMatch = /^-(\d+)$/.exec(normalizeSignedQuantityText(normalized))
  const negativeValue = negativeMatch ? Number.parseInt(negativeMatch[1], 10) : 0
  if (negativeValue > 0) {
    // 只在调用方允许时接受；否则仍判异常，并标记原因供界面说明。
    return {
      quantity: allowNegative ? -negativeValue : 0,
      quantityRaw: rawQuantity,
      quantityValid: allowNegative,
      quantityNegative: true,
    }
  }

  // 非负数的解析与原来完全一致：只收纯数字。
  const isNonNegativeInteger = /^\d+$/.test(normalized)
  const quantity = isNonNegativeInteger ? Number.parseInt(normalized, 10) : 0

  return {
    quantity,
    quantityRaw: rawQuantity,
    quantityValid: isNonNegativeInteger,
  }
}

/** 这一行是不是退货行：数量被接受且为负。 */
export function isPasteReturnItem(item: Pick<ParsedStoreOrderPasteItem, 'quantity' | 'quantityValid'>): boolean {
  return item.quantityValid && item.quantity < 0
}

export function parseStoreOrderPasteRows(
  pasteData: string,
  columnMapping: StoreOrderPasteColumnMapping,
  quantityMode: StoreOrderPasteQuantityMode = 'direct',
  options: ParseStoreOrderPasteRowsOptions = {},
): ParsedStoreOrderPasteItem[] {
  const allowNegative = options.allowNegative === true
  return pasteData
    .split(/\r?\n/)
    .map((row, index) => ({ row, index }))
    .map(({ row, index }) => {
      if (!row.trim()) {
        return null
      }

      // 不能 trim 整行，否则 Excel 前置空列会被吞掉，导致用户配置的列序号错位。
      const cols = row.split('\t').map((col) => col.trim())
      const itemNumber = cols[columnMapping.itemNumber] || cols[0] || ''
      if (!itemNumber) {
        return null
      }

      const quantityResult = parseQuantity(
        columnMapping.quantity >= 0 ? cols[columnMapping.quantity] : undefined,
        columnMapping.quantity >= 0,
        quantityMode,
        allowNegative,
      )
      const rawPrice = columnMapping.price >= 0 ? cols[columnMapping.price] : undefined
      const parsedPrice = rawPrice === undefined ? Number.NaN : Number.parseFloat(rawPrice)
      const parsedItem: ParsedStoreOrderPasteItem = {
        rowIndex: index,
        itemNumber,
        quantity: quantityResult.quantity,
        quantityValid: quantityResult.quantityValid,
        price: Number.isFinite(parsedPrice) ? parsedPrice : undefined,
      }

      if (quantityResult.quantityRaw !== undefined) {
        parsedItem.quantityRaw = quantityResult.quantityRaw
      }
      if (quantityResult.quantityNegative) {
        parsedItem.quantityNegative = true
      }

      return parsedItem
    })
    .filter((item): item is ParsedStoreOrderPasteItem => Boolean(item))
}

export function createPastePreviewItems(
  parsedItems: ParsedStoreOrderPasteItem[],
  lookupResult: StoreOrderBatchLookupItem[],
  existingLines: ExistingStoreOrderPasteLine[],
): StoreOrderPastePreviewItem[] {
  const lookupMap = new Map<string, StoreOrderBatchLookupItem>()
  const existingMap = new Map<string, ExistingStoreOrderPasteLine>()

  lookupResult.forEach((entry) => {
    if (entry.lookupCode && (entry.product || entry.candidates?.length)) {
      lookupMap.set(normalizeLookupKey(entry.lookupCode), entry)
    }
  })

  existingLines.forEach((line) => {
    if (line.productCode) {
      existingMap.set(normalizeLookupKey(line.productCode), line)
    }
  })

  const buildPreviewItem = (
    item: ParsedStoreOrderPasteItem,
    product: StoreOrderProductItem | undefined,
  ): StoreOrderPastePreviewItem => {
    const existingLine = product?.productCode ? existingMap.get(normalizeLookupKey(product.productCode)) : undefined

    if (isPasteReturnItem(item)) {
      // 退货行（数量为负）：与「添加退货商品」同一套冲突判定。
      // - 本单已有订货 → 不能导入（退货不能和订货挤在同一行）；
      // - 本单已有正发货（主动配货）→ 可以导入，但默认跳过，用户明确改成「覆盖」才把这一行改成退货；
      // - 已是退货行 / 本单没有 → 默认覆盖（设置为 −N，重复导入不会越加越多）。
      const conflict: StoreOrderReturnLineConflict = product ? resolveReturnLineConflict(existingLine) : 'none'
      const status: StoreOrderPastePreviewStatus = !product
        ? 'unmatched'
        : conflict === 'ordered'
          ? 'returnConflict'
          : existingLine
            ? 'existing'
            : 'new'

      return {
        ...item,
        product,
        valid: Boolean(product) && conflict !== 'ordered',
        status,
        action: conflict === 'shipped' ? 'skip' : 'replace',
        existingQuantity: existingLine?.quantity,
        existingAllocQuantity: existingLine?.allocQuantity,
        isReturn: true,
        returnConflict: conflict,
      }
    }

    const isNewZeroQuantity = Boolean(product) && !existingLine && item.quantity === 0
    const status: StoreOrderPastePreviewStatus = !item.quantityValid || isNewZeroQuantity
      ? 'invalidQuantity'
      : product
        ? existingLine
          ? 'existing'
          : 'new'
        : 'unmatched'
    const canImportQuantity = item.quantityValid && (item.quantity > 0 || Boolean(existingLine))

    return {
      ...item,
      product,
      valid: Boolean(product) && canImportQuantity,
      status,
      // 默认覆盖，用户可在预览中批量或逐条改成追加/跳过。
      // 已是退货行（发货数为负）的商品默认跳过：正数 / 0 的粘贴行不改退货行（后端同样跳过），要改退货数量请粘贴负数。
      action: Number(existingLine?.allocQuantity ?? 0) < 0 ? 'skip' : 'replace',
      existingQuantity: existingLine?.quantity,
      existingAllocQuantity: existingLine?.allocQuantity,
    }
  }

  return parsedItems.map((item) => {
    const lookup = lookupMap.get(normalizeLookupKey(item.itemNumber))
    const previewItem = buildPreviewItem(item, lookup?.product)
    if (!lookup?.isNonWarehouseProduct) {
      return previewItem
    }

    const nonWarehouseItem: StoreOrderPastePreviewItem = { ...previewItem, isNonWarehouseProduct: true }
    // 数量本身有误的行选了商品也导不进去，保持「数量异常」，不让用户白选。
    if (lookup.product || nonWarehouseItem.status !== 'unmatched') {
      return nonWarehouseItem
    }

    return {
      ...nonWarehouseItem,
      status: 'ambiguous',
      candidateItems: (lookup.candidates ?? []).map((candidate) => ({
        ...buildPreviewItem(item, candidate),
        isNonWarehouseProduct: true as const,
      })),
    }
  })
}

/** 货号重名的行选定商品：整行换成该候选算好的预览，并保留候选列表以便改选。 */
export function selectPasteCandidate(
  items: StoreOrderPastePreviewItem[],
  rowIndex: number,
  productCode: string,
): StoreOrderPastePreviewItem[] {
  return items.map((item) => {
    if (item.rowIndex !== rowIndex) {
      return item
    }
    const selected = item.candidateItems?.find((candidate) => candidate.product?.productCode === productCode)
    return selected ? { ...selected, candidateItems: item.candidateItems } : item
  })
}

export function filterPastePreviewItems(
  items: StoreOrderPastePreviewItem[],
  filter: StoreOrderPastePreviewFilter,
) {
  if (filter === 'all') return items
  if (filter === 'importable') return items.filter((item) => item.valid && item.action !== 'skip')
  // 「异常」包含数量异常、退货撞订货和货号重名待选，都是这一行现在导不进去。
  if (filter === 'invalid') {
    return items.filter(
      (item) => item.status === 'invalidQuantity' || item.status === 'returnConflict' || item.status === 'ambiguous',
    )
  }
  if (filter === 'unmatched') return items.filter((item) => item.status === 'unmatched')
  if (filter === 'return') return items.filter((item) => item.isReturn === true)
  if (filter === 'nonWarehouse') return items.filter((item) => item.isNonWarehouseProduct === true)
  return items.filter((item) => item.status === 'existing')
}

export function setExistingPastePreviewAction(
  items: StoreOrderPastePreviewItem[],
  action: StoreOrderPasteAction,
) {
  // 退货行没有「追加」（在负数上再加一次会越加越多）：整批设为追加时退货行保持原处理方式。
  return items.map((item) =>
    item.status === 'existing' && item.valid && !(item.isReturn && action === 'append') ? { ...item, action } : item,
  )
}

/** 本次会导入的退货行合计：行数与退回件数（正数，已按中包换算）。跳过和不可导入的行不计。 */
export function summarizePasteReturnItems(
  items: readonly StoreOrderPastePreviewItem[],
  quantityMode: StoreOrderPasteQuantityMode = 'direct',
) {
  let lineCount = 0
  let quantity = 0
  for (const item of items) {
    if (item.isReturn && item.valid && item.action !== 'skip') {
      lineCount += 1
      quantity += -getPasteSubmitQuantity(item, quantityMode)
    }
  }
  return { lineCount, quantity }
}

function resolveInnerQuantityMultiplier(item: StoreOrderPastePreviewItem) {
  const minOrderQuantity = item.product?.minOrderQuantity
  // inner 数量按商品中包数/最小订货量换算；异常配置回退为 1，避免提交 0 或 NaN。
  return typeof minOrderQuantity === 'number' && Number.isFinite(minOrderQuantity) && minOrderQuantity > 1
    ? minOrderQuantity
    : 1
}

export function getPasteSubmitQuantity(
  item: StoreOrderPastePreviewItem,
  quantityMode: StoreOrderPasteQuantityMode = 'direct',
) {
  return quantityMode === 'inner'
    ? item.quantity * resolveInnerQuantityMultiplier(item)
    : item.quantity
}

export function buildPasteSubmitItems(
  items: StoreOrderPastePreviewItem[],
  options: BuildPasteSubmitItemsOptions = {},
): StoreOrderPasteSubmitItem[] {
  const quantityMode = options.quantityMode ?? 'direct'

  return items
    .filter((item) => item.valid && item.action !== 'skip' && item.product?.productCode)
    .map((item) => {
      const quantity = getPasteSubmitQuantity(item, quantityMode)
      const submitItem: StoreOrderPasteSubmitItem = {
        productCode: item.product!.productCode,
        quantity,
        importPrice: item.price,
        action: item.action,
      }
      if (!item.isReturn) {
        return submitItem
      }
      // 退货行：固定按「覆盖」写入（设置为 −N），并带上整批共用的原因 / 处置 / 备注。
      return {
        ...submitItem,
        action: 'replace' as const,
        ...buildReturnPayloadFields(quantity, options.returnInfo ?? {}),
      }
    })
}

export function formatPastePreviewQuantity(
  item: StoreOrderPastePreviewItem,
  quantityMode: StoreOrderPasteQuantityMode = 'direct',
) {
  if (item.quantityValid) {
    return getPasteSubmitQuantity(item, quantityMode)
  }

  const rawQuantity = item.quantityRaw?.trim()
  return rawQuantity ? rawQuantity : '--'
}
