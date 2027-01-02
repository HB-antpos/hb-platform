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
  /useKeyedRequest\(\s*suggestionKey,[\s\S]{0,240}?\(signal\) => loadKeyedSuggestions\(suggestionKey \?\? '', \(\) => getAllocationSuggestions\(productCodes, signal\)\),\s*active,\s*\)/,
  '取回来的建议量要带上它是用哪个键取的，没取到时抛的错也带着',
)
// 只认「这一页、这一次取的」那一份：矩阵在取的时候、键对不上的时候都先收起来（判断在 resolveSuggestions 里，有单独的测试）。
assert.match(
  page,
  /resolveSuggestions\(\{\s*matrixPending: matrixRequest\.loading \|\| \(matrix === null && !matrixRequest\.error\),\s*key: suggestionKey,\s*loaded: suggestionRequest\.data,\s*error: suggestionRequest\.error,\s*\}\)/,
)
// 「没取到」不能只看请求上有没有错：那个错不带键，要晚一次渲染才清，翻到下一页的头一帧会被当成这一页没取到。
assert.ok(!/Boolean\(suggestionRequest\.error\)|suggestionRequest\.error\s*(!==|!=|===|==)\s*null/.test(page), '没取到也要认键，交给 resolveSuggestions 判断')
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

// 本页只看有建议的：只是这一页的显示方式，不是筛选条件——不进矩阵的查询（不会翻回第 1 页、不会重新取数），
// 建议量照旧按整页的商品取，「填入本页建议量」照旧按整页算。
assert.ok(page.includes('const [suggestedOnly, setSuggestedOnly] = useState(false)'), '默认不开：整页都显示')
assert.ok(!sourceOf('logic.ts').includes('suggestedOnly'), '不是筛选条件，不进 AllocationFilters 和矩阵的查询')
assert.ok(page.includes('const productCodes = useMemo(() => matrixItems.map((item) => item.productCode), [matrixItems])'), '建议量按整页的商品取，不按筛过的')
assert.ok(page.includes('pageFills(matrixItems, suggestions)'), '填入本页建议量按整页算')
// 显示哪些由 resolveShownItems 定（有单独的测试）：建议量还在算的时候照着表格里上一刻显示的不动。
// 「上一刻显示的」提交之后才记下来，渲染时读到的就是屏幕上现在那一份。
assert.match(
  page,
  /resolveShownItems\(\{\s*suggestedOnly,\s*items: matrixItems,\s*suggested,\s*phase: suggestionPhase,\s*previous: shownRef\.current,\s*\}\)/,
)
assert.match(page, /useEffect\(\(\) => \{\s*shownRef\.current = shownItems\s*\}\)/, '每次提交之后记下表格里显示的是哪些')
assert.ok(page.includes('buildAllocationRows(shownItems, openSets, children)'), '表格的行按筛过的商品排')
assert.ok(
  page.includes('new Map(shownItems.map((item, index) => [item.productCode, index]))'),
  '上下键换行按表格里看得见的行数：按整页数的话，中间隔着藏起来的行就按不过去',
)
// 开着、建议量还没到：表格挂着加载中，等算好了一次换成筛好的。
assert.ok(page.includes("const filterPending = suggestedOnly && suggestionPhase === 'pending'"))
assert.ok(page.includes('loading={matrixRequest.loading || filterPending}'))
// 只筛这一页，界面上要说清楚：开关和说明放在翻页条上，开着的时候说明一直在。
const pager = page.slice(page.indexOf('className="store-allocation-pager"'), page.indexOf('<AllocationFooter'))
assert.ok(pager.includes('checked={suggestedOnly}') && pager.includes('<Pagination'), '开关和翻页放在同一条上')
assert.ok(pager.includes('{suggestedOnlyNote}'), '开着的时候写明这一页筛出了几个、别的页要翻过去看')
for (const key of ['label', 'hint', 'count', 'none', 'pending', 'failed', 'empty', 'emptyHint']) {
  assert.ok(page.includes(`'warehouseUi.storeAllocation.suggestedOnly.${key}'`), `页面要用到 suggestedOnly.${key}`)
}

// 版面不能跟着建议量的状态上下挪（整页的高度是按表格上面、下面各留多少算死的）：
// 1）图例里那一句重新算的时候照着上一次算好的不动，第一次进来才写「正在算…」——换成短句图例会少一行；
assert.ok(page.includes("if (suggestionPhase === 'pending') return readyNoteRef.current ?? t('warehouseUi.storeAllocation.legend.suggestLoading')"))
// 只记说「按几天算」的那一句：「这一页没有」说的是这一页，不能带到下一页去。
assert.ok(page.includes("if (suggestionPhase === 'ready' && cover.kind !== 'none' && typeof suggestionNote === 'string') readyNoteRef.current = suggestionNote"))
// 2）「本页只看有建议的」开着时表格不跟着筛出的行数变矮，合计行也一直在（这一页有商品就在）；
assert.ok(page.includes("className={suggestedOnly ? 'store-allocation-table is-page-filtered' : 'store-allocation-table'}"))
assert.ok(page.includes('summary={() => (matrixItems.length === 0 ? null : ('))
const bodyHeight = /scroll=\{\{ x: tableWidth, y: '([^']+)' \}\}/.exec(page)?.[1] ?? assert.fail('没找到表格的高度')

// 导出：页面上这一页已经取到的建议量原样交给导出，文件里这些商品的数和页面上看到的是同一次取的；
// 还在算、没取到的时候交空的，导出自己去取。导出不看「本页只看有建议的」：总是筛选下的全部商品。
const exportHandler = page.slice(page.indexOf('const handleExport = async'), page.indexOf('// ---- 筛选项 ----'))
assert.ok(exportHandler.includes('loaded: suggestionData ? { productCodes, data: suggestionData } : null'))
assert.ok(!exportHandler.includes('suggestedOnly') && !exportHandler.includes('shownItems'))
assert.ok(exportHandler.includes("'warehouseUi.storeAllocation.exportSuggestionsMissing'"), '有商品的建议量没取到要告诉人')
const exporter = sourceOf('export.ts')
assert.ok(!/importPrice|oemPrice|retailPrice|costPrice/i.test(exporter), '导出不带任何价格')
assert.equal(exporter.split('getAllocationSuggestions(').length, 2, '导出时取建议量只有一处：页面上那一页的不在里面')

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

// 生成配货单的确认框：正在提交时，关掉它的四条路（右上角、点遮罩、「取消」、Esc）都要关上。
// 一次配的店和商品多时，提交要等上一阵才回来。中途把确认框关掉的话：
// 人会以为没提交；表格又能改数，生成成功时清草稿会把这期间新填的一起清掉。
const confirmDialog = dialogs.slice(dialogs.indexOf('export function ConfirmDialog'), dialogs.indexOf('export function ResultDialog'))
assert.equal(confirmDialog.split('<Modal').length, 2, '没有找到确认框')
assert.ok(confirmDialog.includes('confirmLoading={submitting}'))
for (const closed of [
  'closable={!submitting}',
  'maskClosable={!submitting}',
  'keyboard={!submitting}',
  'cancelButtonProps={{ disabled: submitting }}',
]) {
  assert.ok(confirmDialog.includes(closed), `确认框正在提交时要关上这条路：${closed}`)
}
// 「正在提交」记在页面上，不记在确认框里：页面被保活藏起来时确认框会卸载，记在里面就丢了。
assert.ok(!/useState[^\n]*[sS]ubmitting/.test(confirmDialog), '确认框自己不记提交状态')
assert.ok(page.includes('const [submitting, setSubmitting] = useState(false)') && page.includes('submitting={submitting}'))

// 功能没开（还没有分店启用库存，接口 409）：整页是说明，不显示筛选、表格和按钮。
assert.ok(page.includes('isNotAvailable(optionsRequest.error) || isNotAvailable(matrixRequest.error)'))
assert.ok(page.includes('extra={notAvailable ? undefined : ('))

// 样式：窄屏、减少动画。
const css = read(`${directory}/storeAllocation.css`)
assert.ok(css.includes('@media (max-width: 767px)') && css.includes('prefers-reduced-motion'))
// 开着「本页只看有建议的」时表格的最小高度和表格自己的高度是同一个数（一个在样式里、一个在页面里）。
assert.ok(
  css.includes(`.store-allocation-table.is-page-filtered .ant-table-body {\n  min-height: ${bodyHeight};\n}`),
  '样式里 is-page-filtered 的高度要和表格的 scroll.y 一样',
)
// 3）翻页条上那句说明放不下就截断、不折行：它的字数跟着建议量的状态变。
assert.match(css, /\.store-allocation-pager-note \{[^}]*overflow: hidden;[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap;[^}]*\}/)
assert.ok(pager.includes('className="store-allocation-muted store-allocation-pager-note"') && pager.includes('title={suggestedOnlyNote ?? undefined}'))
// 4）翻页条不折行：翻页的宽度随页码变（翻到中间的页多出两个省略号），让它决定折不折行的话，
//    翻页条会一行、两行来回变，底下的按钮跟着上下挪。勾选框那一边占剩下的宽度，放不下就自己截断。
const desktopCss = css.slice(0, css.indexOf('@media (max-width: 767px)'))
const pagerRule = /\.store-allocation-pager \{([^}]*)\}/.exec(desktopCss)?.[1] ?? ''
assert.ok(pagerRule.includes('display: flex;') && !pagerRule.includes('flex-wrap'), '翻页条在电脑上不折行')
assert.match(desktopCss, /\.store-allocation-pager-filter \{[^}]*flex: 1 1 0;[^}]*min-width: 28px;[^}]*\}/, '勾选框那一边从 0 起分剩下的宽度，至少留住勾选框本身')
assert.match(desktopCss, /\.store-allocation-pager-note \{[^}]*flex: 1 1 0;[^}]*min-width: 0;/, '说明先让：勾选框的字放得下时不截')
assert.match(
  desktopCss,
  /\.store-allocation-pager-filter \.ant-checkbox-wrapper > span:last-child \{[^}]*overflow: hidden;[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap;[^}]*\}/,
  '实在放不下时勾选框的字也截断，勾选框本身一直在',
)
// 手机宽度：勾选框单独一行，翻页在下面（那里翻页自己本来就会折行）。
const phoneCss = css.slice(css.indexOf('@media (max-width: 767px)'), css.indexOf('@media (prefers-reduced-motion'))
assert.match(phoneCss, /\.store-allocation-pager \{\s*flex-wrap: wrap;\s*\}/)
assert.match(phoneCss, /\.store-allocation-pager-filter \{\s*flex-basis: 100%;\s*\}/)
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
