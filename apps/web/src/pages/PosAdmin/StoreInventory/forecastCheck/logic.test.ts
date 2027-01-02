import assert from 'node:assert/strict'

import { zhForecastText as t, zhPageText as tr } from '../zhText.fixture'
import { forecastParams, parseForecastFilters } from './filters'
import { bandBars, deviationText, forecastSupplierLabel } from './logic'

// 「预测校验」的纯逻辑：地址栏、五档条形、平均偏差、供应商怎么写。

const parse = (search: string) => parseForecastFilters(new URLSearchParams(search))
assert.deepEqual(parse('days=180&supplier=250'), { days: 180, supplierCode: '250' })
assert.deepEqual(parse('days=7&supplier=%20'), { days: 90, supplierCode: undefined }, '只有 30、90、180、365 天，别的用默认')
assert.deepEqual(forecastParams(parse('')), { days: undefined, supplier: undefined }, '默认值不写进地址')
assert.equal(forecastParams(parse('days=365')).days, '365')

assert.deepEqual(bandBars([{ band: 'over-10', count: 50 }, { band: 'within', count: 200 }]), [
  { band: 'under-30', count: 0, share: 0 },
  { band: 'under-10', count: 0, share: 0 },
  { band: 'within', count: 200, share: 1 },
  { band: 'over-10', count: 50, share: 0.25 },
  { band: 'over-30', count: 0, share: 0 },
], '从少估到多估排，没给的那档是 0 个，最多的那档画满')
assert.deepEqual(bandBars([]).map(({ share }) => share), [0, 0, 0, 0, 0], '一个都没有时不能除以 0')

assert.deepEqual([4.6, -29.2, 0, 0.3, -0.4].map(deviationText), ['+5%', '−29%', '0%', '0%', '0%'])

assert.equal(forecastSupplierLabel({ supplierCode: '250', supplierName: 'Art Wrap' }, t, tr), 'Art Wrap')
assert.equal(forecastSupplierLabel({ supplierCode: '200' }, t, tr), '仓库')
assert.equal(forecastSupplierLabel({}, t, tr), '没有供应商', '没填供应商的商品合在一行')

console.log('storeInventory forecastCheck/logic.test: ok')
