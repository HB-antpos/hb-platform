import ExcelJS from 'exceljs'

import type { XlsxDeps } from '../../../utils/xlsxTable'

/** 测试用：存下「下载」的文件，再读回来逐格看。没有生成文件时 fileName 是 null。 */
export async function savedXlsx(run: (deps: Partial<XlsxDeps>) => Promise<number>) {
  const files: { blob: Blob; fileName: string }[] = []
  const count = await run({ loadExcel: async () => ExcelJS, download: (blob, fileName) => files.push({ blob, fileName }) })
  const workbook = new ExcelJS.Workbook()
  if (files[0]) await workbook.xlsx.load(await files[0].blob.arrayBuffer())
  const sheets = workbook.worksheets.map((sheet) => {
    const rows = Array.from({ length: sheet.rowCount }, (_, row) =>
      Array.from({ length: sheet.columnCount }, (__, column) => sheet.getRow(row + 1).getCell(column + 1).value))
    return {
      name: sheet.name,
      title: rows[0][0],
      note: rows[1][0],
      header: rows[2] as string[],
      rows: rows.slice(3),
      /** 第几行数据（从 0 数）、哪一列的数字格式 */
      formatOf: (row: number, column: string) => sheet.getCell(row + 4, rows[2].indexOf(column) + 1).numFmt,
    }
  })
  return { count, fileName: files[0]?.fileName ?? null, sheets }
}
