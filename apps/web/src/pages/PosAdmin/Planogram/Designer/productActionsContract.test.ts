import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// 设计器里选中商品的就地操作（改价 / 打折、改等级）的接线契约：测试不能 import 页面组件 / CSS，所以读源码静态核对关键约定。
// 这一组文件自成一体、契约也单独一个文件；陈列方案本身的契约在上一级的 sourceContract.test.ts。

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

const directory = 'src/pages/PosAdmin/Planogram'
const read = (path: string) => readFileSync(resolve(path), 'utf8')

// 这一组自己的文件
const productActionsSource = read(`${directory}/Designer/productActions.ts`)
const productPricingLogicSource = read(`${directory}/Designer/productPricingLogic.ts`)
const priceDialog = read(`${directory}/Designer/ProductPriceDialog.tsx`)
const quickActions = read(`${directory}/Designer/ProductQuickActions.tsx`)
const host = read(`${directory}/Designer/ProductActionsHost.tsx`)
const actionsCss = read(`${directory}/Designer/productActions.css`)
const pricingService = read('src/services/planogramPricingService.ts')
// 接入点所在的三个设计器文件，以及陈列图自己的服务
const designerPage = read(`${directory}/Designer/index.tsx`)
const workspace = read(`${directory}/Designer/DesignerWorkspace.tsx`)
const inspector = read(`${directory}/Designer/InspectorPanel.tsx`)
const planogramService = read('src/services/planogramService.ts')

const ownSources: ReadonlyArray<readonly [string, string]> = [
  ['productActions', productActionsSource],
  ['productPricingLogic', productPricingLogicSource],
  ['ProductPriceDialog', priceDialog],
  ['ProductQuickActions', quickActions],
  ['ProductActionsHost', host],
]

// ---------------------------------------------------------------------------
// 和陈列图其它页面代码守同一套规矩（那边的契约按文件清单逐个检查，这一组在这里自己查）
// ---------------------------------------------------------------------------
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
}
for (const [name, source] of ownSources) {
  assert(!source.includes('/api/react/v1/'), `${name} 必须经 services 调用接口，不自己拼接口地址`)
  assert(!/from ['"][^'"]*utils\/request['"]/.test(source), `${name} 不直接用 request`)
  assert(!/hasRole\(|isAdmin|isStoreManager/.test(source), `${name} 不自己按角色推断：角色只交给 productActionAccess 判断`)
  assert(!/import\s*\{[^}]*\bTable\b[^}]*\}\s*from\s*'antd'/.test(source), `${name} 不能直接从 antd 引入 Table`)
  const cjk = stripComments(source).match(/[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]+/g)
  assert(!cjk, `${name} 里不能写死中文文案：${cjk?.join(' / ')}`)
}

// ---------------------------------------------------------------------------
// 写入只走原入口的服务函数：仓库商品改价、建议折扣、商品等级
// ---------------------------------------------------------------------------
// 陈列图这边只有一个只读的「定价现状」接口，不另写一条改价格 / 改等级的路径——审计、下发、价签任务才会和在原入口里改完全一样
assert(priceDialog.includes("import { patchWarehouseProduct } from '../../../../services/warehouseProductService'"), '改价用仓库商品页的改价接口')
assert(priceDialog.includes("import { previewPriceNotification, setSuggestedDiscounts } from '../../../../services/storePriceUpdateTaskService'"), '建议折扣和保存前预告用价格任务的接口')
assert(priceDialog.includes('runPricingPlan({ patchWarehouseProduct, setSuggestedDiscounts }, productCode, plan)'), '保存按「先改价、再存建议折扣」的顺序执行，汇总以最后一个响应为准')
assert(quickActions.includes("import { createOrUpdateProductGrade, deleteProductGrade } from '../../../../services/productGradeService'"), '改等级用商品等级管理页的保存 / 删除接口')
assert(
  pricingService.includes("import { normalizeGradeLetter, PLANOGRAM_API_BASE } from './planogramService'")
  && pricingService.includes('`${PLANOGRAM_API_BASE}/product-pricing`')
  && !pricingService.includes('/api/react/v1/'),
  '定价现状用陈列图接口的同一个前缀和同一份等级兜底，不另写一份',
)
assert((pricingService.match(/\brequest</g) ?? []).length === 1, '定价现状的服务里只有一个请求：读定价现状')
for (const [name, source] of [['planogramPricingService', pricingService], ['planogramService', planogramService]] as const) {
  assert(!/product-warehouse|suggested-discounts|product-grades/.test(source), `${name} 不碰价格和等级的写接口`)
}
assert(productPricingLogicSource.includes('syncStoreRetailPrices: draft.sync.syncStoreRetailPrices') && productPricingLogicSource.includes('generateTasks: draft.sync.generateTasks'), '两个开关显式发给后端，不靠后端的默认值')

// ---------------------------------------------------------------------------
// 和原入口不同的两处（用户 2026-12-28 定）：默认不同步分店零售价；审计来源记成陈列图
// ---------------------------------------------------------------------------
assert(
  priceDialog.includes('sync: { ...PLANOGRAM_PRICE_SYNC_DEFAULT }') && !priceDialog.includes('DEFAULT_RETAIL_PRICE_SYNC_CHOICE'),
  '两个开关每次打开都用陈列图自己的默认值（不同步分店零售价、生成价格任务），不沿用仓库商品页「都勾」的默认值',
)
assert(
  /export const PLANOGRAM_PRICE_SYNC_DEFAULT: Readonly<RetailPriceSyncChoice> = Object\.freeze\(\{\s*syncStoreRetailPrices: false,\s*generateTasks: true,\s*\}\)/.test(productPricingLogicSource),
  '陈列图的默认值：不同步分店零售价、生成价格任务',
)
assert(
  productPricingLogicSource.includes("export const PLANOGRAM_CHANGE_SOURCE = 'Planogram' as const")
  && productPricingLogicSource.includes('{ ...plan.price, source: PLANOGRAM_CHANGE_SOURCE }')
  && productPricingLogicSource.includes('suggestedDiscountRate: plan.discount.suggestedDiscountRate, source: PLANOGRAM_CHANGE_SOURCE'),
  '改价和建议折扣两个请求都带审计来源 Planogram',
)
assert(
  !/['"`]WarehouseProducts['"`]/.test(stripComments(productPricingLogicSource + priceDialog)),
  '陈列图里改的不能再记成仓库商品页的来源',
)
// 后端改价接口只认名单里的来源代码，认不出的悄悄按仓库商品页记（不报错）：两边的写法必须一字不差
const patchDto = read('../../services/backend/BlazorApp.Shared/DTOs/ProductWarehouseReactDtos.cs')
const patchSlice = read('../../services/backend/BlazorApp.Api/Features/ProductWarehouse/Update/ProductWarehouseUpdateSlice.cs')
assert(patchDto.includes('public const string PlanogramSource = "Planogram";'), '后端认的陈列图来源代码和这边的 PLANOGRAM_CHANGE_SOURCE 一致')
assert(patchSlice.includes('source: WarehouseProductPatchDto.ResolveSource(dto.Source),'), '后端改价接口按请求带来的来源记审计')
const warehouseService = read('src/services/warehouseProductService.ts')
const priceTaskService = read('src/services/storePriceUpdateTaskService.ts')
assert(
  warehouseService.includes("export type WarehouseProductPatchSource = 'Planogram'")
  && warehouseService.includes('? { Source: payload.source }'),
  '仓库商品改价服务把来源作为 Source 发出去',
)
assert(/export type SuggestedDiscountSource = [^\n]*'Planogram'/.test(priceTaskService), '建议折扣服务认 Planogram 这个来源')
// 来源名称：价格任务监控页、商品修改记录抽屉各有一份（员工 App 的那份在 apps/mobile 自己的测试里核对）
const priceTaskLogic = read('src/pages/Warehouse/PriceUpdateTasks/logic.ts')
assert(/const KNOWN_INITIATOR_SOURCES = new Set\(\[[\s\S]*?'Planogram',[\s\S]*?\]\)/.test(priceTaskLogic), '价格任务监控页认得陈列图这个来源，不归到「其它入口」')
for (const language of ['zh', 'en'] as const) {
  const taskSources = (JSON.parse(read(`src/pages/Warehouse/PriceUpdateTasks/messages.${language}.json`)) as { warehouse: { priceUpdateTasks: { sources: Record<string, string> } } }).warehouse.priceUpdateTasks.sources
  assert(typeof taskSources.Planogram === 'string' && taskSources.Planogram.length > 0, `价格任务监控页缺陈列图来源的名称（${language}）`)
  const historySources = (JSON.parse(read(`src/pages/Warehouse/Products/changeHistoryMessages.${language}.json`)) as { warehouse: { changeHistory: { sources: Record<string, string> } } }).warehouse.changeHistory.sources
  assert(typeof historySources.Planogram === 'string' && historySources.Planogram.length > 0, `商品修改记录缺陈列图来源的名称（${language}）`)
}

// ---------------------------------------------------------------------------
// 门禁：原接口按角色名放行，角色名只写在 productActions.ts 一处
// ---------------------------------------------------------------------------
assert(host.includes('const roleNames = useAuthStore((state) => state.currentUser?.roleNames)') && host.includes('productActionAccess(roleNames)'), '宿主读当前用户的角色，交给 productActionAccess 判断')
assert(
  productActionsSource.includes("const PRICE_ROLES: readonly string[] = ['Admin', 'WarehouseManager']")
  && productActionsSource.includes("const DISCOUNT_ROLES: readonly string[] = ['Admin', 'WarehouseManager', 'WarehouseStaff']")
  && productActionsSource.includes("const GRADE_ROLES: readonly string[] = ['Admin', 'WarehouseManager']"),
  '角色和三个原接口的 Authorize(Roles) 一致',
)
for (const [name, source] of ownSources) {
  if (source === productActionsSource) continue
  assert(!/['"`](Admin|WarehouseManager|WarehouseStaff)['"`]/.test(source), `角色名只出现在 productActions.ts，${name} 里不能有`)
}
assert(!/readOnly/.test(quickActions + priceDialog + host), '零售价和等级是商品的资料：能不能改只看角色，不看方案是不是只读')
// 只认商品：选中的条目在方案里是怎么放的（挂在钩上还是别的放法）都一样能操作
assert(
  !/hookModelGuid|holeCol|holeRow|bayIndex|itemType|selectedGuid/.test(quickActions + priceDialog + host + productActionsSource + productPricingLogicSource),
  '就地操作只认商品编码，不依赖选中的条目是怎么放在方案里的',
)

// ---------------------------------------------------------------------------
// 接入点：页面入口包一层宿主，工作区登记一个回写，右栏放一张卡片——三处都只有一两行
// ---------------------------------------------------------------------------
assert(
  designerPage.includes("import ProductActionsHost from './ProductActionsHost'")
  && /<DesignerStoreProvider store=\{store\}>[\s\S]*<ProductActionsHost>\s*<DesignerWorkspace [^\n]*\/>\s*<\/ProductActionsHost>[\s\S]*<\/DesignerStoreProvider>/.test(designerPage),
  '页面入口：宿主包在工作区外面、store 的 Provider 里面',
)
assert(
  workspace.includes("import { useProductRowsChanged } from './ProductActionsHost'") && workspace.includes('useProductRowsChanged(handleRowsChanged)'),
  '工作区把「商品资料改了」的回写登记给宿主：改完价格 / 等级，商品库也换掉自己手里的旧行',
)
assert(
  !/ProductPriceDialog|ProductQuickActions|priceCode/.test(workspace),
  '工作区里不放弹窗：弹窗在工作区外面，里面的按键才不会沿组件树冒泡到设计器的快捷键上（删掉、移动画布上选中的商品）',
)
assert(
  inspector.includes("import ProductQuickActions from './ProductQuickActions'")
  && /\{renderSelected\(\)\}\s*<\/section>\s*<ProductQuickActions info=\{info\} \/>/.test(inspector),
  '右栏：「选中项」卡片后面紧跟「零售价和等级」卡片，只把选中的商品给进去',
)
assert(/const info = \w+ \? specs\[\w+\.productCode\] : undefined/.test(inspector), '右栏给进来的是按选中条目的商品编码取到的商品资料')

// ---------------------------------------------------------------------------
// 宿主：弹窗开关、切走时收掉、改好之后回写
// ---------------------------------------------------------------------------
assert(host.includes("lazy(() => import('./ProductPriceDialog'))"), '「改价 / 打折」弹窗是独立异步块，设计器首次打开时不加载')
assert(
  /\{children\}\s*\{priceCode \? \(\s*<Suspense fallback=\{null\}>\s*<ProductPriceDialog key=\{priceCode\} productCode=\{priceCode\} row=\{row \?\? null\}/.test(host)
  && host.includes('onSaved={productChanged} onClose={closePrice}'),
  '弹窗由宿主渲染在工作区（children）的外面，按商品重建，保存后回写并关闭',
)
assert(/if \(active\) return\s+setPriceCode\(null\)/.test(host), '切到别的页签时收掉改价弹窗')
assert(
  host.includes('const current = storeApi.getState().specs[productCode]') && host.includes('const rows = [patchProductRow(current, patch)]'),
  '改好之后把补丁打到设计器里最新的那一行（不整行覆盖，避免盖掉刚改好的另一项）',
)
assert(
  host.includes('if (rowsChangedRef.current) rowsChangedRef.current(rows)') && host.includes('else storeApi.getState().registerSpecs(rows)'),
  '回写优先用工作区登记的函数；没登记也要更新设计器里的商品资料',
)
assert(/register\(handler\)\s+return \(\) => register\(null\)/.test(host), '工作区卸载时注销回写函数')

// ---------------------------------------------------------------------------
// 右栏卡片：没有相应角色时只显示数值；等级选了就保存，带「撤销」
// ---------------------------------------------------------------------------
assert(quickActions.includes('const host = useProductActions()') && quickActions.includes('if (!host || !info) return null'), '没选中商品、或页面没包宿主时，卡片不显示')
assert(quickActions.includes('className="planogram-designer-card-box planogram-designer-product-actions"'), '卡片的外框、标题沿用右栏卡片的现成样式')
assert(quickActions.includes('{canEditPricing ? (') && quickActions.includes('{access.canChangeGrade ? ('), '没有角色时不放点了也没用的按钮和下拉')
assert(quickActions.includes('onClick={() => editPrice(info.productCode)}'), '「改价 / 打折」按商品编码打开弹窗')
assert(quickActions.includes('runGradeChange(GRADE_SERVICES, productCode, next)') && quickActions.includes('runGradeChange(GRADE_SERVICES, productCode, previous)'), '改等级和撤销走同一个函数')
assert(quickActions.includes('duration: UNDO_SECONDS') && quickActions.includes("t('planogram.designer.productActions.undo')"), '改等级成功后的提示里带「撤销」')
assert(quickActions.includes('GRADE_FILTER_OPTIONS.map((grade) => ({ value: grade, label: t(gradeNameKey(grade)) }))'), '等级选项和筛选用同一套：A / B / C / D / 未分级')

// ---------------------------------------------------------------------------
// 弹窗：先看现状；两价不一致、没有仓库商品记录、特殊商品分店都要说清楚；保存前预告；保存后给出任务去向
// ---------------------------------------------------------------------------
assert(priceDialog.includes('usePlanogramRequest(`pricing:${productCode}`, (signal) => getProductPricing([productCode], signal))'), '定价现状只在打开弹窗时请求')
assert(priceDialog.includes("t('planogram.designer.productActions.mismatch'") && priceDialog.includes("t('planogram.designer.productActions.noWarehouseProduct')"), '价签价和仓库价不一致、没有仓库商品记录时在弹窗里说明')
assert(priceDialog.includes('pricingNotes(item, activeStoreCount, draft.sync).map(') && priceDialog.includes("className={note.warn ? 'is-warn' : undefined}"), '两个开关在这个商品上的后果逐条列出，要紧的标出来')
assert(productPricingLogicSource.includes("if (specialStoreCount > 0) add('syncSpecial', specialStoreCount, true)"), '勾了同步时，特殊商品分店的价格照样被改且不发任务：必须醒目提示')
assert(priceDialog.includes('<RetailPriceSyncOptionsField value={draft.sync} messageKeys={SYNC_MESSAGE_KEYS}'), '两个开关用原入口的同一个组件')
assert(priceDialog.includes('PREVIEW_DELAY_MS = 500') && priceDialog.includes('new AbortController()') && priceDialog.includes('.catch(() => undefined)'), '预告防抖、可取消，取不到不妨碍保存')
assert(priceDialog.includes('buildPriceNotificationView(outcome.summary, t)') && priceDialog.includes("navigate(buildPriceUpdateTasksLink({ tab: 'by-product', keyword: itemNumber }))"), '保存后的通知汇总照原入口，带「查看各店执行情况」')
assert(priceDialog.includes('maskClosable={false}') && priceDialog.includes('keyboard={!saving}') && priceDialog.includes('onCancel={saving ? undefined : onClose}'), '保存中不能关掉弹窗')
// 保存前预告：同一个数字，说法跟着两个开关走
assert(
  priceDialog.includes('const kind = pricingPreviewKind(preview.retailPriceChanged, draft.sync)') && priceDialog.includes("if (kind === 'none') return null"),
  '预告按两个开关的勾选情况换说法；改价但不生成任务时没有任务可预告，不显示',
)
assert(
  priceDialog.includes("const previewText = kind === 'taskOnly'")
  && priceDialog.includes("t('planogram.designer.productActions.previewTaskOnly', { count: preview.affectedStores })")
  && priceDialog.includes("t('warehouse.priceNotification.previewSkipped', { count: preview.skippedSpecialStores })"),
  '默认做法（只生成任务）的预告：N 家会收到「改价格」任务，特殊商品分店不收任务',
)
// 原入口的预告说「N 家为特殊商品将跳过」：跳过的只是通知，改价并同步时这些店的价格照样被改，要补一句
assert(
  priceDialog.includes("kind === 'syncAndLabel' && preview.preview.skippedSpecialStores > 0") && priceDialog.includes("t('planogram.designer.productActions.previewSkipNote')"),
  '两个开关都勾、预告里有特殊商品分店被跳过时，要说明跳过的只是通知、价格照样被改',
)
assert(
  priceDialog.includes("plan?.price?.syncStoreRetailPrices && (outcome.summary?.skippedSpecialStores ?? 0) > 0 ? t('planogram.designer.productActions.savedSkipNote') : ''"),
  '保存后的通知里「跳过特殊商品 N 家」同样要说明：同步了分店价时，它们的价格已经被改',
)
// 两个价不一致时，通知里「零售价 A → B」的 A 不能和 B 是同一个价
assert(priceDialog.includes('formatPrice(retailPriceBefore(current, outcome.savedRetailPrice))'), '通知里的原价按 retailPriceBefore 取')
// 内容最多时比笔记本屏幕高：上半部分自己滚动，预告和「保存」始终留在屏幕里
assert(
  priceDialog.includes('style={{ top: 40 }}')
  && /<div className="planogram-price-layout">\s*<div className="planogram-price-body">\{renderBody\(\)\}<\/div>\s*\{renderPreview\(\)\}\s*<\/div>/.test(priceDialog),
  '弹窗内容区自己滚动，保存前预告放在滚动区外面',
)
assert(/\.planogram-price-layout \{[^}]*max-height: calc\(100vh - 200px\)/.test(actionsCss) && /\.planogram-price-body \{[^}]*overflow-y: auto/.test(actionsCss), '弹窗整体不超过屏幕高度')

// ---------------------------------------------------------------------------
// 文案：通知 / 预告 / 建议折扣用原入口的同一份（弹窗自己再注册一次）；四句开关说明和仓库商品页一字不差
// ---------------------------------------------------------------------------
assert(
  priceDialog.includes('registerPageMessages({ zh: priceNotificationZh, en: priceNotificationEn })')
  && priceDialog.includes("from '../../../Warehouse/Products/priceNotificationMessages.zh.json'")
  && priceDialog.includes("from '../../../Warehouse/Products/priceNotificationMessages.en.json'"),
  '弹窗自己注册价格通知文案（仓库商品页没打开过也有）',
)
for (const language of ['zh', 'en'] as const) {
  const notificationMessages = (JSON.parse(read(`src/pages/Warehouse/Products/priceNotificationMessages.${language}.json`)) as { warehouse: { priceNotification: Record<string, string> } }).warehouse.priceNotification
  const usedKeys = [...(priceDialog + quickActions).matchAll(/['"`]warehouse\.priceNotification\.([A-Za-z0-9_]+)['"`]/g)].map((match) => match[1])
  assert(usedKeys.length >= 8, '弹窗复用原入口的价格通知文案')
  for (const key of usedKeys) {
    assert(typeof notificationMessages[key] === 'string' && notificationMessages[key].length > 0, `价格通知文案缺 ${language} 的 ${key}`)
  }
  const productsSwitch = (JSON.parse(read(`src/pages/Warehouse/Products/warehouseProductsMessages.${language}.json`)) as { warehouseUi: { products: { retailPriceSync: Record<string, string> } } }).warehouseUi.products.retailPriceSync
  const planogramSwitch = (JSON.parse(read(`${directory}/planogramMessages.${language}.json`)) as { planogram: { designer: { productActions: { sync: Record<string, string> } } } }).planogram.designer.productActions.sync
  for (const key of ['syncStoreRetailPrices', 'syncStoreRetailPricesHint', 'generateTasks', 'generateTasksHint']) {
    assert(typeof planogramSwitch[key] === 'string' && planogramSwitch[key] === productsSwitch[key], `开关文案 ${key}（${language}）应与仓库商品页完全一致`)
  }
}
// 用到 planogram.* 文案键的文件要登记在页面文案契约里（那边逐个键核对中英文都有）
const pageMessagesContract = read('src/pages/System/pageMessagesContract.test.ts')
for (const file of ['ProductQuickActions.tsx', 'ProductPriceDialog.tsx', 'productActions.ts', 'productPricingLogic.ts']) {
  assert(pageMessagesContract.includes(`'${directory}/Designer/${file}'`), `${file} 要登记在页面文案契约的「商品陈列图」清单里`)
}
assert(!/['"`]planogram\./.test(host), '宿主里不写文案（不用登记进页面文案契约）')

// ---------------------------------------------------------------------------
// 样式：单独一个文件，卡片和弹窗各自引入；用到的类都有定义
// ---------------------------------------------------------------------------
assert(quickActions.includes("import './productActions.css'") && priceDialog.includes("import './productActions.css'"), '卡片和弹窗各自引入样式文件：哪个先渲染都有样式')
// 只看 className 里写的（同样前缀的 id 不算）；planogram-price-dialog 只是弹窗本身的标记，没有样式
const classAttributes = [...priceDialog.matchAll(/className=(?:"([^"]*)"|\{([^}]*)\})/g)].map((match) => match[1] ?? match[2] ?? '').join(' ')
const priceClasses = [...new Set(classAttributes.match(/planogram-price-[a-z-]+/g) ?? [])].filter((className) => className !== 'planogram-price-dialog')
assert(priceClasses.length >= 12, `弹窗用到的样式类：${priceClasses.join(', ')}`)
for (const className of [...priceClasses, 'planogram-designer-product-actions', 'planogram-designer-undo']) {
  assert(actionsCss.includes(`.${className}`), `样式缺 .${className}`)
}

console.log('productActionsContract.test: ok')
