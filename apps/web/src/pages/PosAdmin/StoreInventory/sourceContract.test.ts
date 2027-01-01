import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// 分店库存的接线契约：组件渲染不到的约定，读源码静态核对。

const directory = 'src/pages/PosAdmin/StoreInventory'
const read = (path: string) => readFileSync(resolve(path), 'utf8')
const sources = readdirSync(resolve(directory))
  .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
  .map((name) => ({ name, text: read(`${directory}/${name}`) }))
const sourceOf = (name: string) => sources.find((source) => source.name === name)?.text ?? assert.fail(`没有 ${name}`)
assert.ok(sources.length >= 15, '没有扫描到页面源码')

// 接口只在服务层调用；按钮显隐以接口返回为准，不按角色猜；不自动整页刷新。
assert.ok(read('src/services/storeInventoryService.ts').includes("'/api/react/v1/store-inventory'"))
for (const { name, text } of sources) {
  assert.ok(!text.includes('/api/react/v1'), `${name} 必须经 storeInventoryService 调用接口`)
  assert.ok(!/hasRole\(|isAdmin|isStoreManager|isWarehouseManager/.test(text), `${name} 不能按角色推断能不能操作`)
  // 全局契约（noAutomaticReload）会扫 pages 下所有文件里的这个字面量，所以拆开写。
  assert.ok(!text.includes(['window', 'location', 'reload'].join('.')), `${name} 不能自动整页刷新`)
}
assert.ok(sourceOf('index.tsx').includes('settings?.canManage'), '库存设置只给接口说能改的账号')
assert.ok(/document\.canReceive/.test(sourceOf('ReceiptDrawer.tsx')), '能不能入库以接口返回为准')
assert.ok(/\.canUndo/.test(sourceOf('ReceiptsTab.tsx')) && /\.canUndo/.test(sourceOf('useReceiptStatusColumn.tsx')), '能不能撤销以接口返回为准')

// 保活：隐藏时不发请求，也不跟着别的页面的地址改状态。
const page = sourceOf('index.tsx')
assert.ok(page.includes('useKeepAliveContext()') && page.includes("active={active && query.tab === 'stocks'}") && page.includes("active={active && query.tab === 'receipts'}"))
assert.ok(page.includes('location.pathname !== STORE_INVENTORY_PATH') && page.includes('{ replace: true }'))
// 抽屉挂在页面外面，页面藏起来时不会跟着藏，每一个都要看 active；只转手 open 的由外层负责。
const drawers = sources.flatMap(({ name, text }) => [...text.matchAll(/\bopen=\{([^}]*)\}/g)].map((match) => ({ name, open: match[1] })))
assert.deepEqual(drawers.map(({ name }) => name).sort(), ['ReceiptDrawer.tsx', 'SettingsDrawer.tsx', 'TicketList.tsx', 'index.tsx'])
for (const { name, open } of drawers) assert.ok(name === 'SettingsDrawer.tsx' ? open === 'open' : /&& active$/.test(open), `${name} 的抽屉要跟着页面收起来`)
assert.ok(page.includes('useOnReturn(active, refresh)'), '切回来要重新取：可能刚在别的页面入过库')
// 换了分店、新的还没取到时，上一家店的数不能当成这家店的。
for (const request of ['stockSummary', 'receiptSummary']) {
  assert.ok(page.includes(`${request}.data?.storeCode === store?.storeCode`) && page.split(`${request}.data`).length === 3, `${request} 只能核对过分店再用`)
}

// 表格只用 MeasuredTable，每张表有自己的 metricId，宽表在容器里横向滚。
const tables = sources.filter(({ text }) => text.includes('<MeasuredTable'))
const metricIds = tables.flatMap(({ text }) => [...text.matchAll(/metricId="([^"]+)"/g)].map((match) => match[1]))
assert.deepEqual(metricIds.sort(), ['movements', 'receipt-lines', 'receipts', 'stocks'].map((name) => `pos-admin.store-inventory.${name}-table`))
for (const { name, text } of tables) assert.match(text, /scroll=\{\{ x: /, `${name} 的宽表要能横向滚`)
for (const { name, text } of sources) assert.ok(!/import\s*\{[^}]*\bTable\b[^}]*\}\s*from\s*'antd'/.test(text), `${name} 不能直接用 antd 的 Table`)

// 套装的子项不能当成树形数据：antd 看到记录里有 children 就会自己展开，和展开行冲突。
assert.ok(/childrenColumnName/.test(sourceOf('StocksTab.tsx')) || !/rowKey="productCode"/.test(sourceOf('StocksTab.tsx')))

// 样式：窄屏、减少动画。
const css = read(`${directory}/storeInventory.css`)
assert.ok(css.includes('@media (max-width: 767px)') && css.includes('prefers-reduced-motion'))

// 顺带显示库存的两个页面：没启用的店不多出东西。
const shopHome = read('src/pages/ShopHome/index.tsx')
assert.ok(shopHome.includes('useStoreStocks(selectedStore?.storeCode, displayProductCodes)') && shopHome.includes('stock={stocks.find(product.productCode)}'))
assert.ok(read('src/pages/ShopHome/components/ProductCard.tsx').includes('{stock ? <ProductCardStock item={stock} asOf={stockAsOf} /> : null}'))
const analysis = read('src/pages/PosAdmin/LocalSupplierInvoiceSalesAnalysis/index.tsx')
assert.ok(analysis.includes('useStoreStocks(result?.storeCode, productCodes, active)') && analysis.includes('...(stocks.inUse ? [{'))
assert.ok(analysis.includes('scroll={{ x: stocks.inUse ? 1900 + STOCK_COLUMN_WIDTH : 1900,'), '没启用时表格宽度和原来一样')

console.log('storeInventory sourceContract.test: ok')
