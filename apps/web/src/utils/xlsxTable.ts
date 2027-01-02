import type ExcelJS from 'exceljs'

/**
 * 把一张表导出成 xlsx：标题、一行说明、表头（冻结）、数据。
 * exceljs 只在点「导出」时才加载，不进首屏，也不跟着页面一起下。
 */

export type XlsxValue = string | number | null | undefined

export interface XlsxColumn<Row> {
  title: string
  width: number
  value: (row: Row) => XlsxValue
  /** 数字列给格式，内容靠右；每行格式不一样的（预测库存要带「≈」）传函数 */
  format?: string | ((row: Row) => string)
}

export interface XlsxTable<Row> {
  sheetName: string
  title: string
  /** 标题下面那行：哪家店、截至什么时候、按什么条件导出的 */
  note: string
  columns: readonly XlsxColumn<Row>[]
  rows: readonly Row[]
  /** 跟在上一行后面的明细行（套装的子项），浅灰底 */
  isSubRow?: (row: Row) => boolean
}

export interface XlsxDeps {
  loadExcel: () => Promise<typeof ExcelJS>
  download: (blob: Blob, fileName: string) => void
}

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const COLORS = {
  ink: 'FF172033',
  muted: 'FF667085',
  headerFill: 'FFEEF3FB',
  accent: 'FF1677FF',
  subRowFill: 'FFF8FAFC',
}
const HEADER_ROW = 3

function saveBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  link.remove()
  // 马上释放的话，个别浏览器会取消下载。
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

const defaultDeps: XlsxDeps = {
  loadExcel: async () => (await import('exceljs')).default,
  download: saveBlob,
}

/** 文件名里不能有的字符换成「-」（供应商、分店名里可能有斜杠）。 */
export function safeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]+/g, '-').trim()
}

/** 往文件里加一张表，一张一个工作表。 */
export function addXlsxSheet<Row>(workbook: ExcelJS.Workbook, table: XlsxTable<Row>): void {
  const sheet = workbook.addWorksheet(table.sheetName, { views: [{ state: 'frozen', ySplit: HEADER_ROW }] })
  const { columns } = table

  columns.forEach((column, index) => {
    const target = sheet.getColumn(index + 1)
    target.width = column.width
    if (column.format) target.alignment = { horizontal: 'right' }
    if (typeof column.format === 'string') target.numFmt = column.format
  })

  const title = sheet.getCell(1, 1)
  title.value = table.title
  title.font = { bold: true, size: 13, color: { argb: COLORS.ink } }
  const note = sheet.getCell(2, 1)
  note.value = table.note
  note.font = { color: { argb: COLORS.muted } }
  for (const row of [1, 2]) {
    sheet.mergeCells(row, 1, row, columns.length)
    sheet.getCell(row, 1).alignment = { vertical: 'middle', horizontal: 'left' }
  }
  sheet.getRow(1).height = 24

  const header = sheet.getRow(HEADER_ROW)
  header.height = 22
  columns.forEach((column, index) => {
    const cell = header.getCell(index + 1)
    cell.value = column.title
    cell.font = { bold: true, color: { argb: COLORS.ink } }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.headerFill } }
    cell.border = { bottom: { style: 'medium', color: { argb: COLORS.accent } } }
    cell.alignment = { vertical: 'middle', horizontal: column.format ? 'right' : 'left' }
  })

  table.rows.forEach((row, rowIndex) => {
    const target = sheet.getRow(HEADER_ROW + 1 + rowIndex)
    const isSubRow = table.isSubRow?.(row) ?? false
    columns.forEach((column, index) => {
      const cell = target.getCell(index + 1)
      const value = column.value(row)
      // 空字符串也留成空格子：在 Excel 里它算「有内容」，筛选空白、计数都会不对。
      cell.value = value === undefined || value === '' ? null : value
      if (typeof column.format === 'function') cell.numFmt = column.format(row)
      if (isSubRow) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.subRowFill } }
    })
  })
}

/** 几张表放进一个文件：fill 里用 addXlsxSheet 一张张加。只有一张的用 exportXlsxTable。 */
export async function exportXlsxWorkbook(
  fileName: string,
  fill: (workbook: ExcelJS.Workbook) => void,
  deps: Partial<XlsxDeps> = {},
): Promise<void> {
  const { loadExcel, download } = { ...defaultDeps, ...deps }
  const excel = await loadExcel()
  const workbook = new excel.Workbook()
  fill(workbook)
  const buffer = await workbook.xlsx.writeBuffer()
  download(new Blob([buffer], { type: XLSX_MIME }), safeFileName(fileName))
}

export async function exportXlsxTable<Row>(fileName: string, table: XlsxTable<Row>, deps: Partial<XlsxDeps> = {}): Promise<void> {
  await exportXlsxWorkbook(fileName, (workbook) => addXlsxSheet(workbook, table), deps)
}
