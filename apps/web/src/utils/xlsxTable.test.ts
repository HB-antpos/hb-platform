import assert from 'node:assert/strict'

import ExcelJS from 'exceljs'

import { addXlsxSheet, exportXlsxTable, exportXlsxWorkbook, safeFileName } from './xlsxTable'

interface Row { name: string; quantity?: number; estimated?: boolean; isPart?: boolean }

const table = {
  sheetName: '库存',
  title: '分店库存 · Orion',
  note: '截至 14:30',
  columns: [
    { title: '名称', width: 30, value: (row: Row) => row.name },
    { title: '数量', width: 10, value: (row: Row) => row.quantity, format: (row: Row) => (row.estimated ? '"≈"#,##0' : '#,##0') },
    { title: '日均', width: 9, value: () => 1.5, format: '0.0' },
    { title: '备注', width: 20, value: () => '' },
  ],
  rows: [{ name: '风铃', quantity: 16, estimated: true }, { name: '风铃-01', quantity: 4, isPart: true }, { name: '没有数据' }],
  isSubRow: (row: Row) => row.isPart === true,
}

const workbook = new ExcelJS.Workbook()
addXlsxSheet(workbook, table)
const sheet = workbook.getWorksheet('库存')!
assert.equal(sheet.getCell('A1').value, '分店库存 · Orion')
assert.equal(sheet.getCell('A2').value, '截至 14:30')
assert.ok(sheet.getCell('D1').isMerged && sheet.getCell('D2').isMerged, '标题和说明横跨所有列')
assert.deepEqual([1, 2, 3, 4].map((column) => sheet.getCell(3, column).value), ['名称', '数量', '日均', '备注'])
assert.deepEqual(sheet.views, [{ state: 'frozen', ySplit: 3 }], '往下滚表头不动')
assert.equal(sheet.getCell('B4').value, 16, '存的是数字，能求和、能排序')
assert.equal(sheet.getCell('B4').numFmt, '"≈"#,##0')
assert.equal(sheet.getCell('B5').numFmt, '#,##0', '每一行可以用不一样的格式')
assert.equal(sheet.getCell('C4').numFmt, '0.0')
assert.equal(sheet.getCell('B6').value, null, '没有值的格子留空，不写 0')
assert.equal(sheet.getCell('D4').value, null, '空字符串也留成空格子，不然在 Excel 里算有内容')
assert.equal(sheet.getCell('B3').alignment.horizontal, 'right', '数字列的表头也靠右')
assert.equal(sheet.getCell('A3').alignment.horizontal, 'left')
assert.ok(sheet.getCell('A5').fill && !sheet.getCell('A4').fill, '明细行有底色，别的行没有')

assert.equal(safeFileName('收银记录_A/B: "C"_2027.xlsx'), '收银记录_A-B- -C-_2027.xlsx', '分店、供应商名里的斜杠、冒号不能进文件名')

const files: { name: string; type: string; size: number }[] = []
await exportXlsxTable('库存/Orion.xlsx', table, {
  loadExcel: async () => ExcelJS,
  download: (blob, name) => files.push({ name, type: blob.type, size: blob.size }),
})
assert.equal(files.length, 1)
assert.equal(files[0].name, '库存-Orion.xlsx')
assert.equal(files[0].type, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
assert.ok(files[0].size > 0)

// 一个文件放两张不一样的表，一张一个工作表。
const books: ExcelJS.Workbook[] = []
await exportXlsxWorkbook(
  '两张表.xlsx',
  (book) => {
    addXlsxSheet(book, table)
    addXlsxSheet(book, { sheetName: '供应商', title: '按供应商', note: '', columns: [{ title: '供应商', width: 20, value: (name: string) => name }], rows: ['仓库'] })
    books.push(book)
  },
  { loadExcel: async () => ExcelJS, download: (blob, name) => files.push({ name, type: blob.type, size: blob.size }) },
)
assert.equal(files[1].name, '两张表.xlsx')
assert.deepEqual(books[0].worksheets.map((item) => [item.name, item.getCell('A4').value]), [['库存', '风铃'], ['供应商', '仓库']])

console.log('xlsxTable.test: ok')
