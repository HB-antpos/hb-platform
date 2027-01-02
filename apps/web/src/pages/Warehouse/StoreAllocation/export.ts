import { ALLOCATION_MATRIX_PAGE_LIMIT, getAllocationMatrix, getAllocationSuggestions } from '../../../services/storeAllocationService'
import type {
  AllocationCell,
  AllocationItem,
  AllocationMatrix,
  AllocationStore,
  AllocationSuggestion,
  AllocationSuggestions,
} from '../../../types/storeAllocation'
import { exportXlsxTable, type XlsxColumn, type XlsxDeps } from '../../../utils/xlsxTable'
import { APPROX } from '../../PosAdmin/StoreInventory/logic'
import { draftKey, type AllocationDraftStore } from './draftStore'
import { toMatrixQuery, type AllocationFilters } from './logic'
import { codeKey, displayMinOrder, hasSuggestedQuantity, indexSuggestions } from './suggestions'

/**
 * 导出正在看的筛选下的全部商品（所有页）：每个商品一行，每家店四列（库存、可卖天数、建议配货量、这次配多少）。
 * 商品写货号、条码和名称，不带内部编码，也不带任何价格（谁导出来都一样）。
 * 不看页面上的「本页只看有建议的」：那只是这一页的显示方式；要只看有建议的，在表里筛「建议合计」不为空的。
 */

type Translate = (key: string, params?: Record<string, string | number>) => string

/** 页面上这一页已经取到的建议量，连同它管的是哪些商品（这一页的全部商品，有没有建议都算）。 */
export interface LoadedPageSuggestions {
  productCodes: readonly string[]
  data: AllocationSuggestions
}

export interface AllocationExportResult {
  /** 导出了几个商品；0 = 没有数据、没有生成文件 */
  count: number
  /** 其中几个商品的建议量没取到（文件最上面一行写着有几个，这些商品的「建议合计」写着「没取到」） */
  missingSuggestions: number
}

interface ExportRow {
  item: AllocationItem
  cells: Map<string, AllocationCell>
}

/** 导出用的建议量：每格的建议、商品生效的最小订货量，和哪些商品没取到。 */
interface ExportSuggestions {
  cells: Map<string, AllocationSuggestion>
  minOrders: Map<string, number>
  /** 建议量没取到的商品（矩阵里的编码） */
  missing: Set<string>
}

/** 这家店没有这个商品、别店好卖的首批量：数字后面带「*」，仍是数字。 */
const FIRST_ORDER_FORMAT = '#,##0"*"'

/** 翻页期间商品可能刚好被改动、换到别的页：按编码去重，保留先出现的顺序。 */
async function fetchAllItems(
  load: (page: number) => Promise<AllocationMatrix>,
): Promise<{ stores: AllocationStore[]; items: AllocationItem[] }> {
  const found = new Map<string, AllocationItem>()
  let stores: AllocationStore[] = []
  for (let page = 1; ; page += 1) {
    const matrix = await load(page)
    if (page === 1) stores = matrix.stores
    for (const item of matrix.items) if (!found.has(item.productCode)) found.set(item.productCode, item)
    if (matrix.items.length < ALLOCATION_MATRIX_PAGE_LIMIT || page * ALLOCATION_MATRIX_PAGE_LIMIT >= matrix.total) {
      return { stores, items: [...found.values()] }
    }
  }
}

/**
 * 全部要导出的商品的建议量。
 * - 页面上这一页的：直接用页面手上那一份，不重新取——文件里的数和页面上看到的是同一次取的
 *   （重新取的话，中间有店卖了货、入了库、下了单，数就对不上页面了）；
 * - 别的页：页面上没有，导出的时候现取，一次最多 100 个商品（接口的上限，和矩阵一页一样），一批一批来；
 * - 取不到不挡导出：库存、配货量照常导出，没取到的商品建议列留空，并记下是哪些
 *   （空着的建议列本来的意思是「不用配」，所以文件里要分得出来）。
 *   某一批没取到先原样再取一次：商品多的时候要取几十批，偶然有一批失败（网络抖动、网关超时）不该让后面的全算没取到；
 *   再取还是不行，后面的多半也取不到，不再一批一批去试（每一批都可能要等到超时）。
 */
async function collectSuggestions(
  items: readonly AllocationItem[],
  stores: readonly AllocationStore[],
  loaded: LoadedPageSuggestions | null | undefined,
): Promise<ExportSuggestions> {
  const storeCodes = new Set(stores.map((store) => store.storeCode))
  const result: ExportSuggestions = { cells: new Map(), minOrders: new Map(), missing: new Set() }
  // 和页面摆格子用的是同一个函数：不在列里的店、不在这一批里的商品都不要，编码统一换成矩阵里的写法。
  const add = (data: AllocationSuggestions, productCodes: readonly string[]) => {
    const index = indexSuggestions(data, storeCodes, productCodes)
    for (const [key, suggestion] of index.cells) result.cells.set(key, suggestion)
    for (const [productCode, quantity] of index.minOrders) result.minOrders.set(productCode, quantity)
  }

  const onPage = new Set((loaded?.productCodes ?? []).map(codeKey))
  const covered = (item: AllocationItem) => onPage.has(codeKey(item.productCode))
  if (loaded) add(loaded.data, items.filter(covered).map((item) => item.productCode))

  // 取一批并记下来；没取到（请求失败，或者给回来的东西读不了）返回 false，什么也不留。
  const load = async (codes: readonly string[]): Promise<boolean> => {
    try {
      add(await getAllocationSuggestions(codes), codes)
      return true
    } catch {
      return false
    }
  }

  const rest = items.filter((item) => !covered(item)).map((item) => item.productCode)
  for (let start = 0; start < rest.length; start += ALLOCATION_MATRIX_PAGE_LIMIT) {
    const codes = rest.slice(start, start + ALLOCATION_MATRIX_PAGE_LIMIT)
    // 这个接口只读，再取一次没有副作用。
    if ((await load(codes)) || (await load(codes))) continue
    for (const code of rest.slice(start)) result.missing.add(code)
    break
  }
  return result
}

/** 整数不留小数点；带小数的最多两位。预测的库存前面带「≈」。 */
function stockFormat(cell: AllocationCell | undefined): string {
  const digits = cell === undefined || Number.isInteger(cell.quantity) ? '#,##0' : '#,##0.##'
  return cell?.source === 'predicted' ? `"${APPROX}"${digits}` : digits
}

export async function exportAllocation({ filters, draft, today, t, loaded }: {
  filters: AllocationFilters
  draft: AllocationDraftStore
  /** 文件名里的日期，yyyy-MM-dd */
  today: string
  t: Translate
  /** 页面上这一页已经取到的建议量；还在算、没取到时为 null，导出自己去取 */
  loaded: LoadedPageSuggestions | null
}, deps?: Partial<XlsxDeps>): Promise<AllocationExportResult> {
  const { stores, items } = await fetchAllItems(
    (page) => getAllocationMatrix(toMatrixQuery(filters, page, ALLOCATION_MATRIX_PAGE_LIMIT)),
  )
  if (items.length === 0) return { count: 0, missingSuggestions: 0 }
  const suggestions = await collectSuggestions(items, stores, loaded)
  // 一格的建议配货量：和页面上「填入建议」填的是同一个数。只是有货在路上、不用配的（0）不算，留空。
  const suggestedOf = (item: AllocationItem, storeCode: string): AllocationSuggestion | undefined => {
    const suggestion = suggestions.cells.get(draftKey(item.productCode, storeCode))
    return hasSuggestedQuantity(suggestion) ? suggestion : undefined
  }

  const rows: ExportRow[] = items.map((item) => ({ item, cells: new Map(item.cells.map((cell) => [cell.storeCode, cell])) }))
  const columns: XlsxColumn<ExportRow>[] = [
    { title: t('warehouseUi.storeAllocation.exportSheet.itemNumber'), width: 16, value: ({ item }) => item.itemNumber },
    { title: t('warehouseUi.storeAllocation.exportSheet.barcode'), width: 18, value: ({ item }) => item.barcode },
    { title: t('warehouseUi.storeAllocation.exportSheet.name'), width: 36, value: ({ item }) => item.productName },
    { title: t('warehouseUi.storeAllocation.exportSheet.arrivalDate'), width: 13, value: ({ item }) => item.arrival?.date },
    {
      title: t('warehouseUi.storeAllocation.exportSheet.arrivalQuantity'),
      width: 12,
      value: ({ item }) => item.arrival?.quantity,
      format: '#,##0.##',
    },
    {
      title: t('warehouseUi.storeAllocation.exportSheet.minOrder'),
      width: 12,
      // 和页面上「仓库参考」那一列一样：取到了建议量就写生效的最小订货量（建议量是按它取整的），没取到写仓库档案里的。
      value: ({ item }) => displayMinOrder(item.minOrderQuantity, suggestions.minOrders.get(item.productCode)),
      format: '#,##0',
    },
    ...stores.flatMap((store): XlsxColumn<ExportRow>[] => {
      const name = `${store.storeCode} ${store.storeName}`
      return [
        {
          title: t('warehouseUi.storeAllocation.exportSheet.stock', { store: name }),
          width: 14,
          value: ({ cells }) => cells.get(store.storeCode)?.quantity,
          format: ({ cells }) => stockFormat(cells.get(store.storeCode)),
        },
        {
          title: t('warehouseUi.storeAllocation.exportSheet.cover', { store: name }),
          width: 14,
          // 往下取整，和页面上显示的一样。
          value: ({ cells }) => {
            const days = cells.get(store.storeCode)?.daysOfCover
            return typeof days === 'number' ? Math.floor(days) : undefined
          },
          format: '#,##0',
        },
        {
          title: t('warehouseUi.storeAllocation.exportSheet.suggestion', { store: name }),
          width: 14,
          value: ({ item }) => suggestedOf(item, store.storeCode)?.quantity,
          // 「别店好卖」和页面上一个标法：这一格已经有库存数据的不标，以库存为准。
          format: ({ item, cells }) => (
            !cells.has(store.storeCode) && suggestedOf(item, store.storeCode)?.sellsElsewhere === true ? FIRST_ORDER_FORMAT : '#,##0'
          ),
        },
        {
          title: t('warehouseUi.storeAllocation.exportSheet.allocation', { store: name }),
          width: 14,
          value: ({ item }) => draft.get(item.productCode, store.storeCode),
          format: '#,##0',
        },
      ]
    }),
    {
      title: t('warehouseUi.storeAllocation.exportSheet.suggestionTotal'),
      width: 12,
      // 建议量没取到的商品在这里写明：空着会被读成「不用配」。是文字，求和时不算。
      value: ({ item }) => (suggestions.missing.has(item.productCode)
        ? t('warehouseUi.storeAllocation.exportSheet.suggestionMissing')
        : stores.reduce((sum, store) => sum + (suggestedOf(item, store.storeCode)?.quantity ?? 0), 0) || undefined),
      format: '#,##0',
    },
    {
      title: t('warehouseUi.storeAllocation.exportSheet.total'),
      width: 12,
      value: ({ item }) => draft.productTotal(item.productCode) || undefined,
      format: '#,##0',
    },
  ]

  const title = t('warehouseUi.storeAllocation.exportSheet.title')
  await exportXlsxTable(`${title}_${today}.xlsx`, {
    sheetName: title,
    // 有商品的建议量没取到：最上面那一行也写明有几个。
    title: suggestions.missing.size > 0
      ? t('warehouseUi.storeAllocation.exportSheet.titleMissing', { count: suggestions.missing.size })
      : title,
    note: t('warehouseUi.storeAllocation.exportSheet.note'),
    columns,
    rows,
  }, deps)
  return { count: items.length, missingSuggestions: suggestions.missing.size }
}
