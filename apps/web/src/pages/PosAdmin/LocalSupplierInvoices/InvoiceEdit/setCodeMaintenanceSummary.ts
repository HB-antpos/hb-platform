/**
 * 多码 / 套装维护弹窗的纯计算：进货价分摊预估、未保存修改汇总、扫码去重。
 * 不依赖 React，便于单测覆盖。
 */

export type SetCodeAllocationInput = {
  /** 行的唯一键（已有行用 setCodeId，新行用临时 id） */
  key: string
  /** 分摊尾差归属的排序键；与后端一致按编码升序、忽略大小写 */
  sortKey: string
  retailPrice?: number | null
  isActive: boolean
}

function toCents(value: number) {
  return Math.round(value * 100)
}

// 整数「四舍五入（远离零）」除法：a、b 均为正整数，结果等于 round(a / b)
function roundDivide(numerator: number, denominator: number) {
  return Math.floor((2 * numerator + denominator) / (2 * denominator))
}

/**
 * 预估套装子项进货价分摊，算法与后端 `SetChildPurchasePriceAllocator.AllocateByRetailRatio` 保持一致：
 * - 只分摊启用且零售价大于 0 的子项，同一排序键只算一次；
 * - 按子项零售价占比分摊主商品进货价，逐项保留两位小数；
 * - 按排序键升序，最后一项拿剩余部分（尾差），合计恰好等于主商品进货价。
 * 用整数分计算，避免浮点误差让预估与后端差一分钱。
 */
export function previewSetChildPurchaseAllocation(
  items: SetCodeAllocationInput[],
  mainPurchasePrice?: number | null,
): Map<string, number> {
  const result = new Map<string, number>()
  if (mainPurchasePrice == null || !Number.isFinite(mainPurchasePrice) || mainPurchasePrice <= 0) return result

  const seen = new Set<string>()
  const candidates = items
    .filter((item) => item.isActive && item.retailPrice != null && Number.isFinite(item.retailPrice) && item.retailPrice > 0)
    .map((item) => ({ ...item, normalizedSortKey: item.sortKey.trim().toUpperCase(), retailCents: toCents(item.retailPrice!) }))
    .filter((item) => item.normalizedSortKey && item.retailCents > 0)
    .filter((item) => {
      if (seen.has(item.normalizedSortKey)) return false
      seen.add(item.normalizedSortKey)
      return true
    })
    .sort((left, right) => (left.normalizedSortKey < right.normalizedSortKey ? -1 : left.normalizedSortKey > right.normalizedSortKey ? 1 : 0))

  const totalRetailCents = candidates.reduce((sum, item) => sum + item.retailCents, 0)
  if (candidates.length === 0 || totalRetailCents <= 0) return result

  const totalCents = toCents(mainPurchasePrice)
  let allocatedCents = 0
  candidates.forEach((item, index) => {
    const remaining = totalCents - allocatedCents
    const cents = index === candidates.length - 1
      ? remaining
      : Math.min(remaining, roundDivide(totalCents * item.retailCents, totalRetailCents))
    result.set(item.key, cents / 100)
    allocatedCents += cents
  })
  return result
}

export type SetCodeSnapshotRow = {
  /** 已保存的 setCodeId；新行为空 */
  id?: string
  barcode: string
  /** 套装模式才有意义；多码模式传 undefined */
  retailPrice?: number | null
  isActive: boolean
}

export type SetCodeChangeSummary = {
  added: SetCodeSnapshotRow[]
  deleted: SetCodeSnapshotRow[]
  modified: { before: SetCodeSnapshotRow; after: SetCodeSnapshotRow }[]
  total: number
}

function samePrice(left?: number | null, right?: number | null) {
  if (left == null || right == null) return left == null && right == null
  return toCents(left) === toCents(right)
}

/**
 * 对比加载时的基线与当前草稿，得到新增 / 删除 / 修改（条码、零售价、启用状态任一变化）。
 * 用于底部「未保存修改」计数、保存前确认摘要和关闭前的放弃确认。
 */
export function summarizeSetCodeChanges(
  baseline: SetCodeSnapshotRow[],
  current: SetCodeSnapshotRow[],
): SetCodeChangeSummary {
  const baselineById = new Map(baseline.filter((row) => row.id).map((row) => [row.id!, row]))
  const currentIds = new Set(current.filter((row) => row.id).map((row) => row.id!))
  const added = current.filter((row) => !row.id || !baselineById.has(row.id))
  const deleted = baseline.filter((row) => row.id && !currentIds.has(row.id))
  const modified: SetCodeChangeSummary['modified'] = []
  current.forEach((row) => {
    const before = row.id ? baselineById.get(row.id) : undefined
    if (!before) return
    if (
      before.barcode.trim() !== row.barcode.trim()
      || !samePrice(before.retailPrice, row.retailPrice)
      || before.isActive !== row.isActive
    ) {
      modified.push({ before, after: row })
    }
  })
  return { added, deleted, modified, total: added.length + deleted.length + modified.length }
}

/** 扫码 / 手输添加前规范化条码：去掉首尾空白和扫码枪可能带出的回车换行。 */
export function normalizeScannedBarcode(raw: string) {
  return raw.replace(/[\r\n\t]/g, '').trim()
}

/** 条码在现有草稿中的下标（忽略首尾空白和大小写，与保存前的重复校验一致）；没有返回 -1。 */
export function findBarcodeIndex(barcodes: string[], barcode: string) {
  const target = barcode.trim().toLocaleLowerCase('en')
  if (!target) return -1
  return barcodes.findIndex((value) => value.trim().toLocaleLowerCase('en') === target)
}
