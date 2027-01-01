import assert from 'node:assert/strict'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { StockChild, StockItem } from '../../../types/storeInventory'

// 库存数字、来源标和入库状态这几个小组件：预测一定带「≈」，没有库存数据写「—」不写 0，卖超和没货标红，套装能看到每个子项。
// 订货前台的商品卡、销量分析、两个单据列表都用它们，文案用真实的中文和英文。

Object.defineProperty(globalThis, 'localStorage', { value: { getItem: (key: string) => (key === 'lang' ? 'zh' : null), setItem: () => {} }, configurable: true })
const { default: i18n } = await import('../../../i18n')
const { OversoldMark, StockChildren, StockQuantity, StockSourceMark } = await import('./StockMarks')
const { CoverText, ReceiptStatusTag } = await import('./parts')
await import('./text')
const { openReceiptLabel } = await import('./labels')
const { default: ProductCardStock } = await import('../../ShopHome/components/ProductCardStock')

const TODAY = '2027-01-01'
const tr = (key: string, params?: Record<string, string | number>) => i18n.t(`storeInventory.${key}`, params) as string
const html = (node: ReactNode) => renderToStaticMarkup(<>{node}</>)
const text = (node: ReactNode) => html(node).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|').replace(/^\||\|$/g, '')

// ---- 数量 ----
assert.equal(text(<StockQuantity figures={{ source: 'predicted', quantity: 16 }} />), '≈|16')
assert.equal(text(<StockQuantity figures={{ source: 'counted', quantity: 1234 }} />), '1,234', '实盘、入库累计是实数，不带「≈」')
assert.equal(text(<StockQuantity figures={{ source: 'none' }} />), '—', '没有库存数据不能写成 0')
assert.ok(html(<StockQuantity figures={{ source: 'accumulated', quantity: 0 }} />).includes('is-negative'), '没货标红')
assert.ok(!html(<StockQuantity figures={{ source: 'accumulated', quantity: 1 }} />).includes('is-negative'))

// ---- 来源 ----
const source = (figures: Parameters<typeof StockSourceMark>[0]['figures']) => <StockSourceMark figures={figures} today={TODAY} tr={tr} />
assert.equal(text(source({ source: 'counted', lastCountedAt: '2026-12-20T10:00:00' })), '实盘 12-20')
assert.equal(text(source({ source: 'accumulated' })), '入库累计')
assert.equal(text(source({ source: 'predicted', confidence: 'credible' })), '预测 · 较可信')
assert.equal(text(source({ source: 'predicted', confidence: 'reference' })), '预测 · 参考')
assert.ok(html(source({ source: 'predicted', confidence: 'reference' })).includes('is-predicted'), '预测用自己的样式，和实数分得开')
assert.equal(text(source({ source: 'none' })), '无库存数据')
assert.equal(text(<OversoldMark figures={{ isOversold: true }} tr={tr} />), '卖超')
assert.equal(html(<OversoldMark figures={{ isOversold: false }} tr={tr} />), '')

// ---- 还能卖几天 ----
assert.equal(text(<CoverText figures={{ quantity: 9, daysOfCover: 6.9 }} tr={tr} />), '6 天')
assert.ok(html(<CoverText figures={{ quantity: 9, daysOfCover: 6.9 }} tr={tr} />).includes('store-inventory-low'), '不到 7 天标红')
assert.ok(!html(<CoverText figures={{ quantity: 9, daysOfCover: 7 }} tr={tr} />).includes('store-inventory-low'))
assert.equal(text(<CoverText figures={{ quantity: 0 }} tr={tr} />), '没货')

// ---- 入库状态和按钮文字 ----
assert.deepEqual(
  (['pending', 'partial', 'received', 'before-enabled'] as const).map((status) => text(<ReceiptStatusTag status={status} tr={tr} />)),
  ['待入库', '部分入库', '已入库', '启用前'],
)
assert.equal(openReceiptLabel('invoice', { status: 'pending', canReceive: true }, tr), '入库')
assert.equal(openReceiptLabel('invoice', { status: 'partial', canReceive: true }, tr), '补入库')
assert.equal(openReceiptLabel('order', { status: 'partial', canReceive: true }, tr), '查看', '仓库订单部分入库多半是还有箱没签收，签了会自动补')
assert.equal(openReceiptLabel('invoice', { status: 'pending', canReceive: false }, tr), '查看', '没有入库权限的只能看')

// ---- 商品卡 ----
const figures = { isOversold: false, unresolvedSalesQuantity: 0, salesToday: 0, sales28Days: 0, averageDailySales: 0 }
const child = (setCodeId: string, patch: Partial<StockChild>): StockChild => ({ ...figures, setCodeId, isActive: true, source: 'accumulated', ...patch })
const plain: StockItem = { ...figures, productCode: 'P1', source: 'predicted', confidence: 'credible', quantity: 16, barcodeCount: 1, outOfStockChildCount: 0, children: [] }
assert.equal(text(<ProductCardStock item={plain} asOf="14:30" />), '当前库存|≈|16|截至 14:30|预测 · 较可信')
assert.ok(!html(<ProductCardStock item={plain} />).includes('截至'), '还没算过销量时不写截至几点')
const set: StockItem = {
  ...plain,
  source: 'accumulated',
  confidence: undefined,
  quantity: 21,
  setQuantity: 10.5,
  isOversold: true,
  children: [child('c1', { itemNumber: 'KI093120-01', quantity: 21 }), child('c2', { barcode: '9412345678929', quantity: 0 }), child('c3', { itemNumber: 'KI093120-03', source: 'none' })],
}
assert.equal(
  text(<ProductCardStock item={set} asOf="14:30" />),
  '当前库存|21|截至 14:30|卖超|入库累计|合 10.5 套|KI093120-01|21|9412345678929|0|KI093120-03|—',
  '套装写合几套，点开看每个子项；子项没有货号就写条码',
)
assert.ok(html(<StockChildren item={set} tr={tr} />).startsWith('<details'), '默认收起，用键盘也能展开')
assert.ok(text(<StockChildren item={{ ...set, source: 'predicted' }} tr={tr} />).startsWith('合 ≈10.5 套|'), '预测的，合几套也是估的')

// ---- 英文界面 ----
await i18n.changeLanguage('en')
assert.equal(text(<ProductCardStock item={set} asOf="14:30" />).split('|').slice(0, 6).join('|'), 'Stock|21|As of 14:30|Oversold|Tracked|10.5 sets')
assert.ok(!/[一-鿿]/.test(text(<ProductCardStock item={plain} asOf="14:30" />)))
// 数量是 1 用单数；中文没有单复数，键名不带后缀也取得到（上面的「6 天」）
assert.equal(text(<CoverText figures={{ quantity: 1, daysOfCover: 1.2 }} tr={tr} />), '1 day')
assert.equal(text(<CoverText figures={{ quantity: 9, daysOfCover: 12 }} tr={tr} />), '12 days')
assert.ok(text(<StockChildren item={{ ...set, setQuantity: 1 }} tr={tr} />).startsWith('1 set|'), '折合 1 套')

console.log('storeInventory stockMarks.test: ok')
