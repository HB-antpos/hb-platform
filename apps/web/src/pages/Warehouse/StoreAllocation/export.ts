import { ALLOCATION_MATRIX_PAGE_LIMIT, getAllocationMatrix } from '../../../services/storeAllocationService'
import type { AllocationCell, AllocationItem, AllocationMatrix, AllocationStore } from '../../../types/storeAllocation'
import { exportXlsxTable, type XlsxColumn, type XlsxDeps } from '../../../utils/xlsxTable'
import { APPROX } from '../../PosAdmin/StoreInventory/logic'
import type { AllocationDraftStore } from './draftStore'
import { toMatrixQuery, type AllocationFilters } from './logic'

/**
 * 导出正在看的筛选下的全部商品（所有页）：每个商品一行，每家店三列（库存、可卖天数、这次配多少）。
 * 商品写货号、条码和名称，不带内部编码，也不带进货价。返回导出了几个商品，0 = 没有数据、没有生成文件。
 */

type Translate = (key: string, params?: Record<string, string | number>) => string

interface ExportRow {
  item: AllocationItem
  cells: Map<string, AllocationCell>
}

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

/** 整数不留小数点；带小数的最多两位。预测的库存前面带「≈」。 */
function stockFormat(cell: AllocationCell | undefined): string {
  const digits = cell === undefined || Number.isInteger(cell.quantity) ? '#,##0' : '#,##0.##'
  return cell?.source === 'predicted' ? `"${APPROX}"${digits}` : digits
}

export async function exportAllocation({ filters, draft, today, t }: {
  filters: AllocationFilters
  draft: AllocationDraftStore
  /** 文件名里的日期，yyyy-MM-dd */
  today: string
  t: Translate
}, deps?: Partial<XlsxDeps>): Promise<number> {
  const { stores, items } = await fetchAllItems(
    (page) => getAllocationMatrix(toMatrixQuery(filters, page, ALLOCATION_MATRIX_PAGE_LIMIT)),
  )
  if (items.length === 0) return 0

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
    { title: t('warehouseUi.storeAllocation.exportSheet.minOrder'), width: 12, value: ({ item }) => item.minOrderQuantity, format: '#,##0' },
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
          title: t('warehouseUi.storeAllocation.exportSheet.allocation', { store: name }),
          width: 14,
          value: ({ item }) => draft.get(item.productCode, store.storeCode),
          format: '#,##0',
        },
      ]
    }),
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
    title,
    note: t('warehouseUi.storeAllocation.exportSheet.note'),
    columns,
    rows,
  }, deps)
  return items.length
}
