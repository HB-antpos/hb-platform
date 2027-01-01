import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import ExcelJS from 'exceljs'
import i18next from 'i18next'
import { renderToStaticMarkup } from 'react-dom/server'
import { initReactI18next } from 'react-i18next'

import en from '../../i18n/locales/en.json'
import zh from '../../i18n/locales/zh.json'
import { OrderType, SetSaleKind, type PosmSalesOrderDetail, type PosmSalesOrderDetailResponse } from '../../types/posmSalesOrder'
import { exportSalesOrders } from './posmSalesOrdersExport'
import SetSaleLabel from './SetSaleLabel'
import { posmSetSaleMessages } from './setSaleMessages'

// 收银记录里的套装子项：明细行标出卖的是哪个子项还是整套，导出带一列子项货号；旧小票没认过的行和原来一样。

await i18next.use(initReactI18next).init({
  lng: 'zh',
  resources: {
    zh: { translation: { ...zh, ...posmSetSaleMessages.zh } },
    en: { translation: { ...en, ...posmSetSaleMessages.en } },
  },
  interpolation: { escapeValue: false },
  // 用了不存在的键直接报错，不让中文默认值把它盖住。
  saveMissing: true,
  missingKeyHandler: (_languages, _namespace, key) => {
    throw new Error(`缺少文案键 ${key}`)
  },
})

// ---- 文案：中英文键一致、占位符一致，代码里用到的都有 ----
const flatten = (resource: object, prefix = ''): [string, string][] =>
  Object.entries(resource).flatMap(([key, value]): [string, string][] =>
    (typeof value === 'string' ? [[`${prefix}${key}`, value]] : flatten(value as object, `${prefix}${key}.`)))
const zhKeys = new Map(flatten(posmSetSaleMessages.zh))
const enKeys = new Map(flatten(posmSetSaleMessages.en))
assert.deepEqual([...enKeys.keys()], [...zhKeys.keys()])
const placeholders = (text: string) => (text.match(/\{\{\w+\}\}/g) ?? []).sort().join()
for (const [key, text] of zhKeys) {
  assert.equal(placeholders(enKeys.get(key)!), placeholders(text), `占位符不一致：${key}`)
  assert.ok(!/[一-鿿]/.test(enKeys.get(key)!), `英文里有中文：${key}`)
}
const code = ['SetSaleLabel.tsx', 'posmSalesOrdersExport.ts', 'OrderDetailDrawer.tsx', 'index.tsx']
  .map((name) => readFileSync(resolve('src/pages/PosmSalesOrders', name), 'utf8'))
  .join('\n')
const used = new Set([...code.matchAll(/'(posmSetSale\.[\w.]+)'/g)].map((match) => match[1]))
assert.deepEqual([...used].filter((key) => !zhKeys.has(key)), [], '代码用了不存在的键')
assert.deepEqual([...zhKeys.keys()].filter((key) => !used.has(key)), [], '没人用的键要删掉')

// ---- 明细行上的标签 ----
const label = (line: PosmSalesOrderDetail) =>
  renderToStaticMarkup(<SetSaleLabel line={line} />).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|').replace(/^\||\|$/g, '')
const childLine: PosmSalesOrderDetail = { setSaleKind: SetSaleKind.Child, setItemNumber: 'KI093120-02', barcode: '9412345678929' }
assert.equal(label(childLine), '子项|KI093120-02|条码尾号 8929')
assert.equal(label({ ...childLine, barcode: undefined }), '子项|KI093120-02')
assert.equal(label({ setSaleKind: SetSaleKind.WholeSet, setChildCount: 3 }), '整套|3 个子项各 1 件')
assert.equal(label({ setSaleKind: SetSaleKind.Unresolved, setChildCount: 3 }), '没分出子项|几个子项的码或价格一样')
assert.equal(label({ itemNumber: 'MU072' }), '', '不是套装、旧小票没认过的：什么都不多显示')

// ---- 导出 ----
const orders: PosmSalesOrderDetailResponse[] = [
  {
    order: {
      orderGuid: 'ORDER-1', orderTime: '2027-01-01T10:05:30', branchCode: '1013', branchName: 'Orion', deviceCode: 'POS_1013_0239',
      status: OrderType.Paid, totalAmount: 21, discountAmount: 1,
    },
    orderDetails: [
      { productName: '彩笔', itemNumber: 'KI093120', ...childLine, quantity: 2, unitPrice: 5, discountAmount: 0, actualAmount: 10 },
      { productName: '彩笔', itemNumber: 'KI093120', setSaleKind: SetSaleKind.WholeSet, setChildCount: 3, quantity: 1, unitPrice: 15, discountAmount: 1, actualAmount: 14 },
      // 旧收银的混合小票：退货在明细里就是负数行。
      { productName: '风铃', itemNumber: 'MU072', quantity: -1, unitPrice: 4, discountAmount: 0, actualAmount: -4 },
    ],
    returnDetails: [
      {
        productName: '彩笔', itemNumber: 'KI093120', setSaleKind: SetSaleKind.Child, setItemNumber: 'KI093120-01', quantity: -1, unitPrice: 5, actualAmount: -5,
        originalOrderGuid: 'ORDER-0', originalOrderTime: '2026-12-30T16:20:00',
      },
    ],
  },
  { order: { orderGuid: 'ORDER-2', orderTime: '2027-01-01T11:00:00', branchCode: '1013', status: OrderType.Cancelled, totalAmount: 8, discountAmount: 2 }, orderDetails: [] },
]

const files: { blob: Blob; fileName: string }[] = []
const deps = { loadExcel: async () => ExcelJS, download: (blob: Blob, fileName: string) => files.push({ blob, fileName }) }
await exportSalesOrders({ orders, storeName: 'Orion', startDate: '2027-01-01', endDate: '2027-01-01', conditions: ['商品：KI093120'], t: i18next.t }, deps)
assert.equal(files[0].fileName, '收银记录_Orion_2027-01-01.xlsx', '只有一天就写一个日期')
const workbook = new ExcelJS.Workbook()
await workbook.xlsx.load(await files[0].blob.arrayBuffer())
const sheet = workbook.worksheets[0]
const row = (number: number) => Array.from({ length: sheet.columnCount }, (_, index) => sheet.getRow(number).getCell(index + 1).value)
assert.equal(sheet.getCell('A2').value, '2027-01-01 · 商品：KI093120 · 2 单')
assert.deepEqual(row(3), [
  '时间', '分店', '收银机', '订单号', '状态', '类型', '货号', '子项货号', '套装', '商品名称', '条码', '数量', '单价', '折扣', '实收', '退的是哪张小票',
])
assert.deepEqual(row(4), [
  '2027-01-01 10:05', 'Orion', 'POS_1013_0239', 'ORDER-1', '已支付', '销售', 'KI093120', 'KI093120-02', '子项', '彩笔', '9412345678929', 2, 5, 0, 10, null,
])
assert.deepEqual(row(5).slice(5, 15), ['销售', 'KI093120', null, '整套', '彩笔', null, 1, 15, 1, 14])
assert.deepEqual(row(6).slice(5, 15), ['退货', 'MU072', null, null, '风铃', null, -1, 4, 0, -4], '旧收银混合小票里的负数行也写「退货」')
assert.deepEqual(row(7).slice(5), [
  '退货', 'KI093120', 'KI093120-01', '子项', '彩笔', null, -1, 5, null, -5, '2026-12-30 16:20 ORDER-0',
])
assert.deepEqual(row(8).slice(3), ['ORDER-2', '已取消', null, null, null, null, '这单没有商品明细', null, null, null, null, 6, null], '没有明细的单也占一行，只写整单实收')
assert.equal(sheet.rowCount, 8)

await exportSalesOrders({ orders, storeName: 'A/B', startDate: '2026-12-01', endDate: '2027-01-01', conditions: [], t: i18next.t }, deps)
assert.equal(files[1].fileName, '收银记录_A-B_2026-12-01_2027-01-01.xlsx')

// 英文界面也能导出，不缺键。
await i18next.changeLanguage('en')
await exportSalesOrders({ orders, storeName: 'Orion', startDate: '2026-12-01', endDate: '2027-01-01', conditions: [], t: i18next.t }, deps)
assert.equal(files.length, 3)

console.log('posmSalesOrdersExport.test: ok')
