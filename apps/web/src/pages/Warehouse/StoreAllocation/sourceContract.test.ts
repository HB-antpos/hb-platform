import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// 仓库配货的接线契约：组件渲染不到的约定，读源码静态核对。

const directory = 'src/pages/Warehouse/StoreAllocation'
const read = (path: string) => readFileSync(resolve(path), 'utf8')
const sources = readdirSync(resolve(directory))
  .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
  .map((name) => ({ name, text: read(`${directory}/${name}`) }))
const sourceOf = (name: string) => sources.find((source) => source.name === name)?.text ?? assert.fail(`没有 ${name}`)
assert.ok(sources.length >= 7, '没有扫描到页面源码')

// 接口只在服务层调用；不按角色猜能不能操作；不自动整页刷新。
assert.ok(read('src/services/storeAllocationService.ts').includes("'/api/react/v1/store-allocation'"))
for (const { name, text } of sources) {
  assert.ok(!text.includes('/api/react/v1'), `${name} 必须经 storeAllocationService 调用接口`)
  assert.ok(!/hasRole\(|isAdmin|isStoreManager|isWarehouseManager/.test(text), `${name} 不能按角色推断能不能操作`)
  // 全局契约（noAutomaticReload）会扫 pages 下所有文件里的这个字面量，所以拆开写。
  assert.ok(!text.includes(['window', 'location', 'reload'].join('.')), `${name} 不能自动整页刷新`)
}

const index = sourceOf('index.tsx')
const page = index.slice(index.indexOf('export default function StoreAllocationPage'))
assert.ok(page.length > 0 && page.length < index.length)

// 保活：藏起来时不发请求，切回来重新取（各店库存一直在变）。
assert.ok(page.includes('useKeepAliveContext()'))
assert.ok(page.includes('getAllocationOptions, active)') && page.includes('getAllocationMatrix(query, signal), active)'))
assert.ok(page.includes('useOnReturn(active, refresh)'))
// 弹窗、抽屉挂在页面外面，页面藏起来时不会跟着藏：页面上每一个都要看 active；弹窗组件里只转手 open。
const opens = sources.flatMap(({ name, text }) => [...text.matchAll(/\bopen=\{([^}]*)\}/g)].map((match) => ({ name, open: match[1] })))
assert.deepEqual(opens.map(({ name }) => name).sort(), ['AllocationDialogs.tsx', 'AllocationDialogs.tsx', 'AllocationDialogs.tsx', 'index.tsx', 'index.tsx', 'index.tsx'])
for (const { name, open } of opens) {
  assert.ok(name === 'index.tsx' ? /&& active$/.test(open) : /^open\b/.test(open), `${name} 的 open={${open}} 要跟着页面收起来`)
}

// 填数量不能让整张表重画：页面本体不订阅草稿，订阅的只有格子、合计、底栏这些小组件。
assert.ok(!/useDraft(Quantity|StoreTotal|ProductTotal|Summary|Unfilled)\(/.test(page), '页面本体不能订阅草稿')
assert.ok(index.includes('useDraftSummary(draft)'), '底栏自己订阅草稿')
assert.ok(page.includes('useMemo(() => new AllocationDraftStore(), [])'), '草稿跟着页面实例走，翻页、换筛选都留着')
// 还没生成就关页面、刷新：浏览器先问一句。
assert.ok(index.includes("window.addEventListener('beforeunload'") && index.includes("window.removeEventListener('beforeunload'"))

// 防重复提交：提交号跟着「要提交的内容」走；成功后作废；服务器说这个号已经用过别的内容，也作废。
assert.ok(page.includes('resolveClientRequestId(requestMemo.current, allocationSignature(confirmLines, remarks), generateRequestGuid)'))
assert.ok(page.includes('clientRequestId: memo.id'))
const submit = page.slice(page.indexOf('const submit = async'), page.indexOf('const [exporting'))
assert.equal(submit.split('requestMemo.current = null').length, 3, '成功、提交号被占用这两处都要作废提交号')
assert.ok(submit.includes("resolved.code === 'ALLOCATION_REQUEST_REUSED'"))
assert.ok(submit.indexOf('draft.clear()') > submit.indexOf('await createAllocationOrders('), '生成成功了才清空数量')
assert.ok(submit.includes('if (!confirmLines || submitting) return'), '提交中不能再点一次')

// 建议配货量：矩阵到了之后按这一页的商品另外取，页面藏起来时不取；点刷新、切回来跟着矩阵一起重新取。
// 键里有三样：这一页的商品、刷新的次数、重新取建议量的次数（重试、生成配货单之后）。
assert.ok(page.includes('const suggestionKey = productCodes.length > 0 ? JSON.stringify([productCodes, version, suggestionVersion]) : null'))
assert.match(
  page,
  /useKeyedRequest\(\s*suggestionKey,[\s\S]{0,240}?key: suggestionKey \?\? '',\s*data: await getAllocationSuggestions\(productCodes, signal\),\s*\}\),\s*active,\s*\)/,
  '取回来的建议量要带上它是用哪个键取的',
)
// 只认「这一页、这一次取的」那一份：矩阵在取的时候、键对不上的时候都先收起来（判断在 resolveSuggestions 里，有单独的测试）。
assert.match(
  page,
  /resolveSuggestions\(\{\s*matrixPending: matrixRequest\.loading \|\| \(matrix === null && !matrixRequest\.error\),\s*key: suggestionKey,\s*loaded: suggestionRequest\.data,\s*failed: Boolean\(suggestionRequest\.error\),\s*\}\)/,
)
assert.ok(page.includes("const suggestionData = suggestionState.phase === 'ready' ? suggestionState.data : null"))
assert.ok(page.includes('indexSuggestions(suggestionData, storeCodes, productCodes)'), '不在这一页、不在列里的建议不要')
assert.ok(!/suggestionRequest\.(loading|reload)\b/.test(page), '不靠请求的加载中标记判断建议量是不是这一页的：它比键晚一拍')
// 生成成功之后重新取：刚生成的配货单算已订未到，不能让人照着旧的建议再配一遍。失败了不用重新取。
const submitSuccess = submit.slice(submit.indexOf('await createAllocationOrders('), submit.indexOf('} catch'))
assert.ok(submitSuccess.includes('reloadSuggestions()'), '生成成功了才重新取建议量')
assert.equal(submit.split('reloadSuggestions()').length, 2, '重新取建议量只在成功那一段里')
// 建议量只是参考，不会自己进草稿：往草稿里写数只有输入框，和两处「填入」（只填还空着的格子）。
const draftWrites = (pattern: RegExp) => sources.flatMap(({ name, text }) => [...text.matchAll(pattern)].map(() => name)).sort()
assert.deepEqual(draftWrites(/\bdraft\.set\(/g), ['AllocationCells.tsx'], '只有输入框的 onChange 直接写草稿')
assert.deepEqual(draftWrites(/\bdraft\.fill\(/g), ['AllocationCells.tsx', 'index.tsx'], '填入只有两处：合计列的这一行、底栏的这一页')
assert.ok(sourceOf('draftStore.ts').includes('if (this.quantities.has(draftKey(line.productCode, line.storeCode))) continue'), '填入不盖已经填了的数')

// 表格只用 MeasuredTable，每张表有自己的 metricId。
const metricIds = sources.flatMap(({ text }) => [...text.matchAll(/metricId="([^"]+)"/g)].map((match) => match[1]))
assert.deepEqual(metricIds.sort(), ['batches', 'confirm', 'matrix'].map((name) => `warehouse.store-allocation.${name}-table`))
for (const { name, text } of sources) assert.ok(!/import\s*\{[^}]*\bTable\b[^}]*\}\s*from\s*'antd'/.test(text), `${name} 不能直接用 antd 的 Table`)
// 矩阵横着、竖着都在自己的框里滚；展开套装后行数会超过每页条数，所以表格自带的分页关掉，分页条单独放。
assert.match(page, /scroll=\{\{ x: tableWidth, y: /)
assert.ok(page.includes('pagination={false}') && page.includes('<Pagination'))
assert.ok(page.includes('rowKey="key"'), '行的键要用 buildAllocationRows 给的（商品、子项、说明行各不相同）')

// 货柜编号：只通过遮罩组件显示（没有权限的账号接口只给后四位，有权限的也默认遮住、点了才显示）。
assert.ok(page.includes('useContainerNumberDisplay()') && page.includes('<ContainerNumberRevealButton />'))
for (const { name, text } of sources) {
  for (const match of text.matchAll(/\{[^{}]*\.containerNumber\b[^{}]*\}/g)) {
    assert.ok(/formatContainerNumber\(/.test(match[0]), `${name} 里 ${match[0]} 必须经 formatContainerNumber 显示`)
  }
}

// 订单链接只给能管仓库订单的账号（只有配货权限的账号点进去会是无权限页）。
assert.ok(page.includes('state.access.canManageWarehouseOrders'))
const dialogs = sourceOf('AllocationDialogs.tsx')
assert.ok(dialogs.includes("const ORDER_DETAIL_PATH = '/warehouse/store-order/detail'"))
assert.match(dialogs, /\{canOpenOrders\s*\? <Link to=\{`\$\{ORDER_DETAIL_PATH\}\//, '订单号只有在 canOpenOrders 时才是链接')
assert.equal(dialogs.split('<Link ').length, 2, '弹窗里只有这一处链接')

// 功能没开（还没有分店启用库存，接口 409）：整页是说明，不显示筛选、表格和按钮。
assert.ok(page.includes('isNotAvailable(optionsRequest.error) || isNotAvailable(matrixRequest.error)'))
assert.ok(page.includes('extra={notAvailable ? undefined : ('))

// 样式：窄屏、减少动画。
const css = read(`${directory}/storeAllocation.css`)
assert.ok(css.includes('@media (max-width: 767px)') && css.includes('prefers-reduced-motion'))
// 样式是全局的：类名都带本页前缀，不会碰到别的页面。
// 先去掉注释和声明块，只剩选择器，再逐条看：每条选择器都要从本页的类开始（后面再接 antd 的类、状态类都可以）。
const selectors = css
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/\{[^{}]*\}/g, '\n')
  .split(/[\n,{}]/)
  .map((selector) => selector.trim())
  .filter((selector) => selector !== '' && !selector.startsWith('@'))
assert.ok(selectors.length > 40, '没有扫描到样式选择器')
for (const selector of selectors) {
  assert.match(selector, /^\.store-allocation-[\w-]+/, `样式选择器「${selector}」没从本页的类开始`)
}

console.log('storeAllocation sourceContract.test: ok')
