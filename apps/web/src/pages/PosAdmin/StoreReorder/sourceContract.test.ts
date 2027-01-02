import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// 供应商订货推荐的接线契约：组件渲染不到的约定，读源码静态核对。

const directory = 'src/pages/PosAdmin/StoreReorder'
const read = (path: string) => readFileSync(resolve(path), 'utf8')
const sources = readdirSync(resolve(directory))
  .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
  .map((name) => ({ name, text: read(`${directory}/${name}`) }))
const sourceOf = (name: string) => sources.find((source) => source.name === name)?.text ?? assert.fail(`没有 ${name}`)
assert.ok(sources.length >= 15, '没有扫描到页面源码')

// 接口只在服务层调用；能不能改、看不看得到进货价以接口返回为准，不按角色猜；不自动整页刷新。
assert.ok(read('src/services/storeReorderService.ts').includes("'/api/react/v1/store-inventory/reorder'"))
for (const { name, text } of sources) {
  assert.ok(!text.includes('/api/react/v1'), `${name} 必须经服务层调用接口`)
  assert.ok(!/hasRole\(|isAdmin|isStoreManager|isWarehouseManager|useAccess\(|buildAccess\(/.test(text), `${name} 不能按角色、权限推断能不能操作`)
  // 全局契约（noAutomaticReload）会扫 pages 下所有文件里的这个字面量，所以拆开写。
  assert.ok(!text.includes(['window', 'location', 'reload'].join('.')), `${name} 不能自动整页刷新`)
}
const page = sourceOf('index.tsx')
const panel = sourceOf('SupplierPanel.tsx')
assert.ok(page.includes('Boolean(overview?.canManage)') && page.includes('canSeeCost: overview.canSeeCost'), '总部的按钮、导出里的进货价以接口返回为准')
assert.ok(panel.includes('const { storeCode, storeName, today, canManage, canSeeCost } = overview'))
// 订货参数里有起订金额：能改、也看得到进货价的账号才给表单，其余只给一行文字。
assert.ok(/\{canManage && canSeeCost\s*\?\s*\(?\s*<ParameterForm/.test(panel), '订货参数表单只给总部')

// 保活：隐藏时不发请求，也不跟着别的页面的地址改状态。
assert.ok(page.includes('useKeepAliveContext()'))
assert.ok(page.includes('location.pathname !== STORE_REORDER_PATH') && page.includes('{ replace: true }'))
// 每个请求的最后一个参数都是 active（抽屉里的是 open，外层传进来时已经并上了 active）：页面藏起来时不发请求。
function lastArgumentOf(text: string, index: number): string {
  const lines = text.slice(index).split('\n')
  // 分几行写的：最后一个参数在「)」的上一行；写在一行里的：最后一个逗号后面。
  if (lines[0].trimEnd().endsWith('(')) {
    const end = lines.findIndex((line) => /^\s*\)$/.test(line))
    return lines[end - 1].trim().replace(/,$/, '')
  }
  return lines[0].trimEnd().replace(/\)$/, '').split(', ').pop() ?? ''
}
const requestGates = sources.flatMap(({ name, text }) =>
  [...text.matchAll(/= useKeyedRequest\(/g)].map((match) => ({ name, gate: lastArgumentOf(text, match.index) })))
assert.equal(requestGates.length, 11, '请求的个数变了：新加的也要带 active')
for (const { name, gate } of requestGates) {
  assert.equal(gate, /Drawer\.tsx$/.test(name) ? 'open' : 'active', `${name} 的请求要看页面（抽屉）是不是开着`)
}
// 抽屉挂在页面外面，页面藏起来时不会跟着藏，每一个都要看 active；只转手 open 的由外层负责。
const drawers = sources.flatMap(({ name, text }) => [...text.matchAll(/\bopen=\{([^}]*)\}/g)].map((match) => ({ name, open: match[1] })))
const passThrough = ['ExclusionsDrawer.tsx', 'InnerDrawer.tsx', 'InnerMismatchDrawer.tsx', 'PlacedOrdersDrawer.tsx']
assert.deepEqual(
  drawers.map(({ name }) => name).sort(),
  [...passThrough, 'SupplierPanel.tsx', 'index.tsx', 'index.tsx', 'index.tsx'].sort(),
)
for (const { name, open } of drawers) {
  assert.ok(passThrough.includes(name) ? open === 'open' : /&& active$/.test(open), `${name} 的抽屉要跟着页面收起来`)
}
assert.ok(page.includes('useOnReturn(active, refresh)'), '切回来要重新取：可能刚入过库、刚提交过订货单')

// 换了分店、换了供应商、新的还没取到时，上一份数据不能当成这一份。
assert.ok(page.includes('overviewRequest.data?.storeCode === storeCode') && page.split('overviewRequest.data').length === 3, '总览只能核对过分店再用')
assert.ok(page.includes('key={`${overview.storeCode}|${supplier.supplierCode}`}'), '右边一块按分店和供应商重建')
assert.ok(panel.includes('JSON.stringify([storeCode, supplierCode, version])') && panel.includes('JSON.stringify([storeCode, supplierCode, limit, version])'))
assert.ok(sourceOf('InnerDrawer.tsx').includes('sameProductCode(request.data?.productCode, productCode)'), '最小订货量只能核对过商品再用')
assert.ok(sourceOf('ExclusionsDrawer.tsx').includes('request.data?.listKey === listKey'), '排除清单换范围时不拿上一份当这一份')
// 改过的订货数量是对着某一版计算改的：换了分店、重算过之后作废。
assert.ok(page.includes('editState.storeCode === storeCode && editState.calculatedAt === calculatedAt'))

// 仓库商品加进购物车：只用订货购物车现成的「读」和「加」，不改它、不覆盖数量。
const cart = sourceOf('cart.ts')
assert.ok(cart.includes("import { addStoreOrderCartItem, getActiveStoreOrderCart } from '../../../services/storeOrderService'"))
for (const { name, text } of sources) {
  assert.ok(name === 'cart.ts' || !text.includes('storeOrderService'), `${name} 要经 cart.ts 用购物车`)
  assert.ok(!/updateStoreOrderCartItem|removeStoreOrderCartItem|clearStoreOrderCart|submitStoreOrder/.test(text), `${name} 不能改、清、提交购物车`)
}
// 仓库的货加进购物车，澳洲供应商才标「已下单」：两个按钮只出现一个。
assert.match(panel, /\{isWarehouse\s*\?\s*\(\s*<Button[^>]*onClick=\{addToCart\}[\s\S]*?\)\s*:\s*\(\s*<Button[^>]*onClick=\{place\}/)
assert.ok(panel.includes('await topUpCart(storeCode, toPlaceLines(lines))') && panel.includes('await placeReorder(storeCode, supplierCode, toPlaceLines(lines))'))
// 合计和下单的按钮要等推荐表和「别店好卖」都到了才给：只到了一半时合计是错的，点下去记的是半张单。
assert.ok(panel.includes('const totalsReady = itemsRequest.data !== null') && /\{totalsReady \? \(\s*<div className="store-reorder-foot">/.test(panel))
// 这次一个都不订时不提示起订金额还差多少；仓库的货不核对起订金额，参数里也不给填。
assert.ok(panel.includes('isWarehouse || totals.lineCount === 0 ? { kind: \'none\' as const }'))
assert.match(sourceOf('ParameterForm.tsx'), /\{supplier\.isWarehouse \? null : \(\s*<label className="store-reorder-param is-amount">/)
// 取消下单记录的确认框：不做的那个按钮不能也叫「取消」。
assert.ok(sourceOf('PlacedOrdersDrawer.tsx').includes("cancelText={tr('placed.keep')}"))
// 取消手工值之后那个按钮就不在了：焦点挪回输入框，不然按 Esc 关不了抽屉。
assert.ok(sourceOf('InnerDrawer.tsx').includes('if (quantity === null) inputRef.current?.focus()'))
// 门槛和订货参数一样：没改过不给点保存。
assert.ok(sourceOf('OpportunityBlock.tsx').includes('disabled={!dirty}') && sourceOf('ParameterForm.tsx').includes('disabled={!dirty}'))

// 提交之后要重新取数，新的没到之前表里还是旧的：这时不给点下单、复制、加入，免得按旧数多记一笔。
assert.ok(panel.includes('const reloading = itemsRequest.loading || opportunitiesRequest.loading'))
assert.equal(panel.split('|| reloading}').length - 1, 4, '复制、导出、加进购物车、标记已下单四个按钮都要看是不是正在重新取数')
const opportunityBlock = sourceOf('OpportunityBlock.tsx')
assert.ok(opportunityBlock.includes('const disabled = busy !== null || loading'))
assert.ok(opportunityBlock.includes('disabled={recommended.length === 0 || busy !== null || loading}'))
// 数量输入框清空时先留空（null），不能马上换回默认的数：不然接着敲的数字会接在旧数后面（24 改 6 成了 246）。
assert.equal(opportunityBlock.split("typeof value === 'number' ? value : null").length - 1, 2, '首批数量和门槛两处输入框都要能留空')
assert.ok(!/typeof value === 'number' \? value : (?:item\.firstOrderQuantity|thresholds\[key\])/.test(opportunityBlock))
assert.equal(opportunityBlock.split('onBlur={').length - 1, 2, '离开输入框还空着才换回默认的数')
// 没保存的门槛跟着服务器上那一版走：重新取回来数没变就不冲掉正在改的。
assert.ok(opportunityBlock.includes('draftState && draftState.key === serverKey ? draftState.values : thresholds'))
assert.ok(!opportunityBlock.includes('useEffect('), '门槛的草稿不能再用 effect 跟着每次取数重置')
// 仓库商品先进购物车、再做标记：后一步没成时要说货已经在购物车里了。
assert.ok(opportunityBlock.includes('throw new InCartOnly(error)') && opportunityBlock.includes("tr('opportunities.inCartOnly', { reason: text })"))
// 默认选中的供应商记进地址里：标记已下单、重新计算之后排序变了，右边不会自己跳到另一家。
assert.ok(page.includes('if (pickedCode && pickedCode !== query.supplierCode) updateQuery({ supplierCode: pickedCode })'))
// 一家澳洲供应商的导出带上「别店好卖」里加入订货的，和屏幕上的合计对得上；仓库的当时就进了购物车，不带。
assert.ok(panel.includes('opportunities: isWarehouse ? [] : opportunities,'))
assert.ok(sourceOf('export.ts').includes('buildOrderLines(items, edits, opportunities).filter((line) => line.isOpportunity)'))
// 撤销、取消之后按钮就没了：先把焦点放到抽屉里的清单上，不然按 Esc 关不了抽屉。
for (const name of ['ExclusionsDrawer.tsx', 'PlacedOrdersDrawer.tsx']) {
  const text = sourceOf(name)
  assert.ok(text.includes('listRef.current?.focus()') && text.includes('<div ref={listRef} tabIndex={-1} className="store-reorder-focus-target">'), `${name} 操作之后焦点要留在抽屉里`)
}
// 最小订货量那个可以点的数字：读屏的名字里要带上是哪个商品。
assert.ok(sourceOf('ItemsTable.tsx').includes("aria-label={tr('inner.openFor', {"))

// 表格只用 MeasuredTable，每张表有自己的 metricId，宽表在容器里横向滚。
const tables = sources.filter(({ text }) => text.includes('<MeasuredTable'))
const metricIds = tables.flatMap(({ text }) => [...text.matchAll(/metricId="([^"]+)"/g)].map((match) => match[1]))
assert.deepEqual(
  metricIds.sort(),
  ['exclusions', 'inner-history', 'inner-mismatch', 'items', 'opportunities'].map((name) => `pos-admin.store-reorder.${name}-table`),
)
for (const name of ['ItemsTable.tsx', 'OpportunityBlock.tsx']) assert.match(sourceOf(name), /scroll=\{\{ x: /, `${name} 的宽表要能横向滚`)
// 商品名不换行、超出用省略号：表格必须是固定布局，不然长名字会把商品列撑开、把别的列挤成一字一行。
for (const name of ['ItemsTable.tsx', 'OpportunityBlock.tsx', 'ExclusionsDrawer.tsx', 'InnerMismatchDrawer.tsx']) {
  assert.ok(sourceOf(name).includes('tableLayout="fixed"'), `${name} 的表格要用固定布局`)
}
// 抽屉里的两张表：手机上抽屉只有一屏宽，表格要保住最小宽度自己横向滚，不然商品列被挤成一字一行。
for (const name of ['ExclusionsDrawer.tsx', 'InnerMismatchDrawer.tsx']) {
  assert.ok(sourceOf(name).includes('scroll={{ x: TABLE_MIN_WIDTH }}'), `${name} 的表格要有最小宽度`)
}
// 两头的列只在容器够宽时固定（看容器宽度，不看窗口）：窄屏上固定的列会把中间的列全盖住。
// 不固定的时候把订几个那几列挪到商品后面（arrangeColumns）。
for (const name of ['ItemsTable.tsx', 'OpportunityBlock.tsx']) {
  const text = sourceOf(name)
  assert.ok(text.includes('const pinned = canPinColumns(useElementWidth(wrapRef, TABLE_WIDTH), PINNED_WIDTH)') && text.includes('<div ref={wrapRef}>'), `${name} 要量容器宽度`)
  assert.match(text, /arrangeColumns(?:<[^(]+>)?\(/, `${name} 不够宽时要把订货的列挪到前面`)
  assert.ok(text.includes(', pinned, FRONT_COLUMNS)'), `${name} 挪哪几列要写明`)
  assert.ok(text.includes("fixed: pinned ? 'left' : undefined") && text.includes("fixed: pinned ? 'right' : undefined"), `${name} 两头的列按容器宽度固定`)
  assert.ok(!/fixed: '(left|right)'/.test(text), `${name} 不能无条件固定列`)
}
// 表头按文案里的换行分两行；导出的时候去掉。
assert.match(read(`${directory}/storeReorder.css`), /\.store-reorder-table \.ant-table-thead \.ant-table-cell \{[^}]*white-space: pre-line;/)
assert.ok(sourceOf('export.ts').includes('title: oneLine(column.title)'))
for (const { name, text } of sources) assert.ok(!/import\s*\{[^}]*\bTable\b[^}]*\}\s*from\s*'antd'/.test(text), `${name} 不能直接用 antd 的 Table`)

// 样式：窄屏、减少动画；类名都带页面前缀，不影响别的页面。
const css = read(`${directory}/storeReorder.css`)
assert.ok(css.includes('@media (max-width: 767px)') && css.includes('prefers-reduced-motion'))
// 左右两栏要到 1280 宽才排：再窄右边的表两头的列固定不住。
assert.match(css, /@media \(max-width: 1279px\) \{[^@]*\.store-reorder-layout \{\s*grid-template-columns: minmax\(0, 1fr\);/)
// 「只对某店生效」+ 保存这一组：店名长、屏幕窄时自己折行。
assert.match(css, /\.store-reorder-param\.is-actions \{\s*flex-wrap: wrap;\s*white-space: normal;/)
assert.ok(sourceOf('ParameterForm.tsx').includes('<span className="store-reorder-param is-actions">'))
// 12px 的小字不用太浅的灰：白底上对比度要够 4.5:1。
for (const selector of ['.store-reorder-group', '.store-reorder-supplier-side']) {
  const block = css.slice(css.indexOf(`${selector} {`), css.indexOf('}', css.indexOf(`${selector} {`)))
  assert.ok(block.includes('color: #667085;') && !block.includes('#98a2b3'), `${selector} 的字色太浅`)
}
// 状态筛选比面板宽时自己横向滚（面板是裁掉溢出的）：不然手机上最后几项点不到。
assert.match(css, /\.store-reorder-toolbar \.ant-segmented \{\s*max-width: 100%;\s*overflow-x: auto;/)
// 页头是全局的：只能经「带本页内容容器的页面容器」去改，别的页面不受影响。
const PAGE_HEADER_SCOPE = '.page-container:has(> .store-reorder-stack) .page-header-compact-'
assert.ok(css.includes(`${PAGE_HEADER_SCOPE}subtitle {\n  white-space: normal;`), '窄屏上副标题要能换行，不然标题被挤成一字一行')
const selectors = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(^|\})\s*([^{}@]+)\{/g)].flatMap((match) => match[2].split(','))
assert.ok(selectors.length > 40)
for (const selector of selectors) {
  const text = selector.trim()
  if (/^(?:from|to|\d+%)$/.test(text)) continue
  assert.ok(text.startsWith('.store-reorder') || text.startsWith(PAGE_HEADER_SCOPE), `样式要限定在页面自己的类名下：${text}`)
}

console.log('storeReorder sourceContract.test: ok')
