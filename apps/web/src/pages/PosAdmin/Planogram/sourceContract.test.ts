import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// 商品陈列图页接线契约：测试不能 import 页面组件 / CSS，所以读源码静态核对关键约定。

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

const directory = 'src/pages/PosAdmin/Planogram'
const read = (path: string) => readFileSync(resolve(path), 'utf8')

const page = read(`${directory}/index.tsx`)
const logic = read(`${directory}/planogramLogic.ts`)
const formParts = read(`${directory}/formParts.tsx`)
const modelsTab = read(`${directory}/Models/ModelsTab.tsx`)
const shelfList = read(`${directory}/Models/ShelfModels.tsx`)
const shelfDrawer = read(`${directory}/Models/ShelfModelDrawer.tsx`)
const hookList = read(`${directory}/Models/HookModels.tsx`)
const hookDrawer = read(`${directory}/Models/HookModelDrawer.tsx`)
const modelList = read(`${directory}/Models/modelList.tsx`)
const specList = read(`${directory}/ProductSpecs/ProductSpecs.tsx`)
const specDrawer = read(`${directory}/ProductSpecs/ProductSpecDrawer.tsx`)
const shelfPreview = read(`${directory}/preview/ShelfFrontPreview.tsx`)
const hookPreview = read(`${directory}/preview/HookSidePreview.tsx`)
const dimPreview = read(`${directory}/preview/ProductDimPreview.tsx`)
const engineQty = read(`${directory}/engine/hookQty.ts`)
const engineGrid = read(`${directory}/engine/holeGrid.ts`)
const engineGeometry = read(`${directory}/engine/geometry.ts`)
const css = read(`${directory}/planogram.css`)
const service = read('src/services/planogramService.ts')
// 批 2：方案列表与设计器
const planList = read(`${directory}/PlanList/PlanList.tsx`)
const newPlanModal = read(`${directory}/PlanList/NewPlanModal.tsx`)
const planListLogic = read(`${directory}/PlanList/planListLogic.ts`)
const designerPage = read(`${directory}/Designer/index.tsx`)
const workspace = read(`${directory}/Designer/DesignerWorkspace.tsx`)
const designerHeader = read(`${directory}/Designer/DesignerHeader.tsx`)
const designerToolbar = read(`${directory}/Designer/DesignerToolbar.tsx`)
const canvas = read(`${directory}/Designer/BoardCanvas.tsx`)
const canvasHooks = read(`${directory}/Designer/canvasHooks.ts`)
const zoomControls = read(`${directory}/Designer/ZoomControls.tsx`)
const sidePanels = read(`${directory}/Designer/SidePanels.tsx`)
const fullscreenView = read(`${directory}/Designer/FullscreenView.tsx`)
const croppedThumb = read(`${directory}/Designer/CroppedThumb.tsx`)
const library = read(`${directory}/Designer/ProductLibraryPanel.tsx`)
const inspector = read(`${directory}/Designer/InspectorPanel.tsx`)
const designerStore = read(`${directory}/Designer/useDesignerStore.ts`)
const designerLayout = read(`${directory}/Designer/useDesignerLayout.ts`)
const designerLogic = read(`${directory}/Designer/designerLogic.ts`)
const conflictTextSource = read(`${directory}/Designer/conflictText.ts`)
// 价签内容：价格 / 销量切换、销量区间、下架红底 / 断货黄底
const tagDisplaySource = read(`${directory}/Designer/tagDisplay.ts`)
const tagInsightsSource = read(`${directory}/Designer/useTagInsights.ts`)
const tagModeControl = read(`${directory}/Designer/TagModeControl.tsx`)
const designerCss = read(`${directory}/Designer/designer.css`)
// 批 3：发布 / 版本 / 预览 / PDF 导出 / JSON 导入导出
const publishModal = read(`${directory}/Designer/PublishModal.tsx`)
const versionsDrawer = read(`${directory}/Designer/VersionsDrawer.tsx`)
const versionPreview = read(`${directory}/Designer/VersionPreview.tsx`)
const importModal = read(`${directory}/PlanList/ImportPlanModal.tsx`)
const exportModal = read(`${directory}/export/ExportPdfModal.tsx`)
const printPages = read(`${directory}/export/PlanogramPrintPages.tsx`)
const pdfLogic = read(`${directory}/export/sheetLogic.ts`)
const pdfImages = read(`${directory}/export/sheetImages.ts`)
const pdfGenerate = read(`${directory}/export/exportPlanogramPdf.ts`)
const pdfText = read(`${directory}/export/sheetText.ts`)
const downloadFile = read(`${directory}/export/downloadFile.ts`)
// 第二批：放大图怎么分页、怎么画，高清成品图，方案列表的缩略图
const closeupLayout = read(`${directory}/export/closeupLayout.ts`)
const closeupBoard = read(`${directory}/export/CloseupBoard.tsx`)
const posterImages = read(`${directory}/export/PosterImages.tsx`)
const planCover = read(`${directory}/PlanList/PlanCover.tsx`)
const transferLogic = read(`${directory}/transferLogic.ts`)
const onReturn = read(`${directory}/useOnReturn.ts`)
const pdfPagesCss = read(`${directory}/export/sheetPages.css`)
const exportModalCss = read(`${directory}/export/exportModal.css`)
const printUtilsSource = read('src/pages/Warehouse/StoreOrders/printUtils.ts')
const batch3Sources = [publishModal, versionsDrawer, versionPreview, importModal, exportModal, printPages, closeupLayout, closeupBoard, posterImages, pdfLogic, pdfImages, pdfGenerate, pdfText, downloadFile, transferLogic]
const designerSources = [designerPage, workspace, designerHeader, designerToolbar, canvas, canvasHooks, zoomControls, sidePanels, fullscreenView, croppedThumb, library, inspector, designerStore, designerLayout, designerLogic, conflictTextSource, tagDisplaySource, tagInsightsSource, tagModeControl, publishModal, versionsDrawer, versionPreview]
const planSources = [planList, planCover, newPlanModal, planListLogic, importModal]
const tsxAndLogic = [page, logic, onReturn, formParts, modelsTab, shelfList, shelfDrawer, hookList, hookDrawer, modelList, specList, specDrawer, ...planSources, ...designerSources, exportModal, printPages, closeupLayout, closeupBoard, posterImages, pdfLogic, pdfImages, pdfGenerate, pdfText, downloadFile, transferLogic]
// 附录 D：商品范围过滤（仓库分类 / 本地供应商分类 / 商品等级）与批量修改——纯逻辑 + 状态 hook（界面形态另行设计）
const categoryFilterLogicSource = read(`${directory}/categoryFilter/categoryFilterLogic.ts`)
const categoryFilterHookSource = read(`${directory}/categoryFilter/useCategoryFilter.ts`)
const batchLogicSource = read(`${directory}/ProductSpecs/batchLogic.ts`)
const batchEditHookSource = read(`${directory}/ProductSpecs/useBatchEdit.ts`)
const batchModalSource = read(`${directory}/ProductSpecs/BatchEditModal.tsx`)
const filterControlsSource = read(`${directory}/categoryFilter/CategoryFilterControls.tsx`)
const gradeTagSource = read(`${directory}/GradeTag.tsx`)
const gradeDisplaySource = read(`${directory}/gradeDisplay.ts`)
// 上下架：下架 / 断货小标签和各状态的叫法，陈列参数页与设计器共用
const toneBadgeSource = read(`${directory}/TagToneBadge.tsx`)
const supplyDisplaySource = read(`${directory}/supplyStatusDisplay.ts`)
const imageReviewCardSource = read(`${directory}/ProductSpecs/ImageReviewCard.tsx`)
const appendixDSources = [categoryFilterLogicSource, categoryFilterHookSource, batchLogicSource, batchEditHookSource, batchModalSource, filterControlsSource, gradeTagSource, gradeDisplaySource, toneBadgeSource, supplyDisplaySource]
// 陈列图片：校对页、裁剪弹窗、取图与识别（方案 docs/plans/2026-12-25-planogram-display-batch1-plan.md）
const imageSources: Record<string, string> = Object.fromEntries([
  'ProductSpecs/ImageReview.tsx', 'ProductSpecs/ImageReviewCard.tsx', 'ProductSpecs/imageReviewLogic.ts',
  'displayImage/CropDialog.tsx', 'displayImage/CropEditor.tsx', 'displayImage/CropStage.tsx', 'displayImage/cropFrame.ts', 'displayImage/displayImage.ts',
  'displayImage/figures.tsx', 'displayImage/imageAnalysis.ts', 'displayImage/ImageFileButton.tsx', 'displayImage/imageLastModified.ts', 'displayImage/imagePixels.ts', 'displayImage/imageSaveError.ts',
  'displayImage/ImageStateTag.tsx', 'displayImage/localImage.ts', 'displayImage/PackageImage.tsx', 'displayImage/SeriesApplyDialog.tsx', 'displayImage/seriesLogic.ts',
  'displayImage/useAnalysisImages.ts', 'displayImage/useDisplayImages.ts',
].map((path) => [path, read(`${directory}/${path}`)]))
const imageCss = read(`${directory}/ProductSpecs/imageReview.css`) + read(`${directory}/displayImage/displayImage.css`)
const allSources = [...tsxAndLogic, shelfPreview, hookPreview, dimPreview, engineQty, engineGrid, engineGeometry, ...appendixDSources, ...Object.values(imageSources)]

// 数据：只经 planogramService 调用约定的接口（附录 A 前缀）
assert(service.includes("'/api/react/v1/planogram'"), '服务必须请求 api/react/v1/planogram')
for (const source of allSources) {
  assert(!source.includes('/api/react/v1/planogram'), '页面必须经 planogramService 调用接口')
  assert(!/from ['"][^'"]*utils\/request['"]/.test(source), '页面不直接用 request，统一走 planogramService')
}

// 页面：保活、页签与型号子页签写进地址栏（replace）、文案随页面懒注册、样式随页面
assert(page.includes('useKeepAliveContext') && page.includes('!active || location.pathname !== PLANOGRAM_PATH'), '保活页面只在激活且地址是本页时同步地址栏')
assert(page.includes('{ replace: true }'), '地址栏同步用 replace，不堆历史')
assert(page.includes('registerPageMessages({ zh, en })') && page.includes("from './planogramMessages.zh.json'") && page.includes("from './planogramMessages.en.json'"), '页面文案随页面懒注册')
assert(page.includes("import './planogram.css'"), '样式随页面加载')
assert(page.includes("t('planogram.tabs.plans')") && page.includes("t('planogram.tabs.specs')") && page.includes("t('planogram.tabs.models')"), '页签：陈列方案 / 商品陈列参数 / 货架与挂钩型号')
assert(
  page.indexOf("key: 'plans'") >= 0 && page.indexOf("key: 'plans'") < page.indexOf("key: 'specs'") && page.indexOf("key: 'specs'") < page.indexOf("key: 'models'"),
  '「陈列方案」放在最前，其后是「商品陈列参数」「货架与挂钩型号」',
)
assert(logic.includes("tab === 'models' ? 'models' : tab === 'specs' ? 'specs' : 'plans'"), '默认页签是陈列方案（地址栏没有 tab 参数时）')
assert(!/敬请期待|Coming soon|占位/i.test(page + modelsTab + planList), '不放「敬请期待」之类的占位')
assert(page.includes('<PlanList canView={access.canViewPlanogram} canEdit={access.canEditPlanogram} canManage={access.canManagePlanogram}'), '方案列表按 canViewPlanogram / canEditPlanogram / canManagePlanogram 控制按钮')
assert(page.includes('setRefreshSignal') && planList.includes('refreshSignal'), '从设计器回到本页时刷新方案列表')
assert(planList.includes('reloadShelfModels()') && page.includes("if (tab === 'plans') setRefreshSignal"), '切回陈列方案页签与点新建方案时刷新货架型号目录（联调缺陷：保活页面里目录过期）')

// 权限：编辑类按 canEditPlanogram，型号维护 / 删除 / 清除参数按 canManagePlanogram；不按角色推断
assert(page.includes('access.canEditPlanogram') && page.includes('access.canManagePlanogram'), '页面按 canEditPlanogram / canManagePlanogram 取权限')
for (const source of [...tsxAndLogic, ...Object.values(imageSources)]) {
  assert(!/hasRole\(|isAdmin|isStoreManager/.test(source), '页面不能按角色推断按钮显隐')
}
assert(shelfList.includes('createLabel={canManage ?') && hookList.includes('createLabel={canManage ?'), '「新建」按钮只对型号维护权限显示')
assert(shelfList.includes('readOnly={!canManage}') && hookList.includes('readOnly={!canManage}'), '没有型号维护权限时抽屉只读')
assert(modelList.includes('if (!canManage)') && modelList.includes("t('planogram.common.view')"), '只读账号的行操作只有「查看」')
assert(shelfDrawer.includes('disabled={readOnly}') && hookDrawer.includes('disabled={readOnly}'), '只读时整个表单禁用')
// antd 的 Segmented 不读取 Form 的 disabled：每个 Segmented 都要显式传 disabled，否则只读账号仍能切换
for (const [name, source, expected] of [['货架抽屉', shelfDrawer, 'disabled={readOnly}'], ['挂钩抽屉', hookDrawer, 'disabled={readOnly}'], ['参数抽屉', specDrawer, 'disabled={!canEdit}']] as const) {
  const segmentedCount = source.split('<Segmented').length - 1
  const disabledCount = [...source.matchAll(/<Segmented[\s\S]*?\/>|<Segmented[\s\S]*?\n\s*options=/g)].filter((match) => match[0].includes(expected)).length
  assert(segmentedCount > 0 && disabledCount === segmentedCount, `${name} 的 ${segmentedCount} 个 Segmented 都要显式 ${expected}`)
}
assert(shelfDrawer.includes('if (!target || readOnly) return') && hookDrawer.includes('if (!target || readOnly) return'), '只读时不能提交')
assert(specDrawer.includes('disabled={!canEdit}') && specDrawer.includes('if (!target || !canEdit) return'), '没有编辑权限时参数抽屉只读且不能提交')
assert(specDrawer.includes('canManage && target?.hasSpec'), '「清除参数」只对型号维护权限且已设参数的商品显示')
assert(specList.includes('canEdit') && specList.includes("t('planogram.spec.addSpec')"), '未设参数的行有「补充参数」入口，受 canEdit 控制')

// 保存安全：挂钩目录没加载好不能保存（否则覆盖 / 默认挂钩会被当成不存在而清掉）；保存前剔除无效覆盖
assert(specDrawer.includes('disabled={!hooksReady}'), '挂钩型号目录没加载好时禁用保存')
assert(specDrawer.includes('specFormToDto('), '保存走 specFormToDto 剔除无效覆盖')
assert(specDrawer.includes("from '../engine/hookQty'"), '挂数换算与承重核对用引擎里的纯函数，不在组件里重写公式')
assert(!/Math\.floor\(/.test(specDrawer + specList), '组件里不再手写 ⌊⌋ 换算')

// 表格：只用 MeasuredTable，metricId 唯一
const metricIds = [shelfList, hookList, specList, specDrawer, planList]
  .flatMap((source) => [...source.matchAll(/metricId="([^"]+)"/g)].map((match) => match[1]))
assert(metricIds.length === 5, `每张表都要有 metricId：${metricIds.join(',')}`)
assert(new Set(metricIds).size === metricIds.length, `metricId 必须唯一：${metricIds.join(',')}`)
assert(metricIds.every((id) => id.startsWith('pos-admin.planogram.')), 'metricId 统一前缀 pos-admin.planogram.')
for (const source of [shelfList, hookList, specList, specDrawer, planList]) {
  assert(source.includes('<MeasuredTable'), '表格必须用 MeasuredTable')
}
for (const source of allSources) {
  assert(!/import\s*\{[^}]*\bTable\b[^}]*\}\s*from\s*'antd'/.test(source), '不能直接从 antd 引入 Table')
}

// 商品缩略图：用现有 ProductListImage（缩略图 + 懒加载 + 点开预览原图）
assert(specList.includes("from '../../../../components/ProductListImage'") && specList.includes('<ProductListImage'), '列表缩略图用 ProductListImage')
assert(specDrawer.includes('<ProductListImage'), '抽屉头部商品图用 ProductListImage')

// 列表：状态筛选默认「全部」（停用的型号也要能看到并重新启用）；货号 / 条码 / 名称搜索；已设 / 未设筛选
assert(modelList.includes("useState<ModelStatusFilter>('all')"), '型号状态筛选默认全部')
assert(specList.includes("useState<ProductSpecStatusFilter>('all')") && specList.includes("'set'") && specList.includes("'unset'"), '参数状态筛选：全部 / 已设 / 未设')
assert(modelList.includes('SEARCH_DEBOUNCE_MS') && specList.includes('SEARCH_DEBOUNCE_MS'), '搜索防抖，不是每敲一个字请求一次')
assert(modelList.includes('effectivePage(paging, filterKey)') && specList.includes('effectivePage(paging, filterKey)'), '筛选条件变化时有效页码回到第 1 页（派生，不用 effect 二次请求）')

// 删除：被引用时按 PLANOGRAM_MODEL_IN_USE 提示改为停用
assert(modelList.includes("'PLANOGRAM_MODEL_IN_USE'") && modelList.includes("t('planogram.common.inUse.disable')"), '删除被引用的型号时提示改为停用')
assert(logic.includes("PLANOGRAM_CODE_DUPLICATE: 'planogram.errors.codeDuplicate'"), '编码重复有专门提示')
assert(formParts.includes("resolved.code === 'PLANOGRAM_CODE_DUPLICATE'"), '编码重复标在编码字段上')

// 抽屉：关闭即销毁表单（每次打开重新取初值）、不点遮罩误关、小数孔距不被取整
for (const drawer of [shelfDrawer, hookDrawer, specDrawer]) {
  assert(drawer.includes('destroyOnHidden') && drawer.includes('maskClosable={false}'), '抽屉关闭即销毁，且点遮罩不误关')
  assert(drawer.includes("isMobile ? '100%'"), '窄屏抽屉占满宽度')
  // 关闭动画期间（约 0.3 秒）重新打开：destroyOnHidden 还没销毁表单，必须靠 key 强制重建，否则残留上一次输入并带着新目标的 guid 提交
  assert(/const openKey = useOpenKey\(props\.target\)\s+return <[A-Za-z]+Inner key=\{openKey\} \{\.\.\.props\} \/>/.test(drawer), '整个抽屉按打开编号 key 重建（独立的表单实例），关闭动画期间重新打开也不会残留上一次的输入')
}
assert(specList.includes('setDrawer({ ...item })'), '参数列表每次打开都复制行对象，同一行再次打开也是新的 target')
assert(/name="holePitchXMm"[^>]*min=\{0\.5\}[^>]*max=\{200\}/.test(shelfDrawer) && /name="holePitchYMm"[^>]*min=\{0\.5\}[^>]*max=\{200\}/.test(shelfDrawer), '孔距范围 0.5–200（附录 A）')
assert(!/name="holePitch[XY]Mm"[^>]*precision/.test(shelfDrawer), '孔距不设小数位数限制（允许 25.4）')
for (const field of ['bayWidthMm', 'totalHeightMm', 'baseDepthMm', 'baseTopHeightMm', 'uprightWidthMm']) {
  assert(new RegExp(`name="${field}"[\\s\\S]{0,120}?precision=\\{0\\}`).test(shelfDrawer), `${field} 后端是 int 列，只能填整数`)
}
assert(!/name="(firstHoleLeftMm|firstHoleTopMm|holeDiameterMm)"[^>]*precision/.test(shelfDrawer), '首孔边距 / 孔径允许小数')
assert(/name="holeCols"[\s\S]*precision=\{0\}/.test(shelfDrawer), '孔数只能是整数')

// 预览组件可复用：纯 SVG、不碰 i18n / 请求（批 2 设计器直接复用）
for (const preview of [shelfPreview, hookPreview, dimPreview]) {
  assert(!/react-i18next|services\/|useTranslation/.test(preview), '预览组件不碰 i18n 与接口，文字由调用方传入')
  assert(preview.includes('<svg') && preview.includes('role="img"') && preview.includes('aria-label={ariaLabel}'), '预览是带读屏标签的 SVG')
}
assert(shelfPreview.includes("from '../engine/holeGrid'") && hookPreview.includes("from '../engine/hookQty'"), '预览几何用引擎里的同一套公式')
assert(shelfPreview.includes('useId'), '孔阵 pattern id 用 useId，同页多个预览不冲突')

// i18n：可见文案都走 i18n。去掉注释后，页面代码里不能再有中文字符（图示符号、× ⌊⌋ 等不算）
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
}
for (const [name, source] of [['index', page], ['logic', logic], ['onReturn', onReturn], ['formParts', formParts], ['modelsTab', modelsTab], ['shelfList', shelfList], ['shelfDrawer', shelfDrawer], ['hookList', hookList], ['hookDrawer', hookDrawer], ['modelList', modelList], ['specList', specList], ['specDrawer', specDrawer], ['shelfPreview', shelfPreview], ['hookPreview', hookPreview], ['dimPreview', dimPreview],
  ['importModal', importModal], ['publishModal', publishModal], ['versionsDrawer', versionsDrawer], ['versionPreview', versionPreview], ['exportModal', exportModal], ['printPages', printPages], ['pdfLogic', pdfLogic], ['pdfImages', pdfImages], ['pdfGenerate', pdfGenerate], ['pdfText', pdfText], ['downloadFile', downloadFile], ['transferLogic', transferLogic],
  ['planList', planList], ['newPlanModal', newPlanModal], ['planListLogic', planListLogic], ['designerPage', designerPage], ['workspace', workspace], ['designerHeader', designerHeader], ['designerToolbar', designerToolbar], ['canvas', canvas], ['canvasHooks', canvasHooks], ['zoomControls', zoomControls], ['sidePanels', sidePanels], ['fullscreenView', fullscreenView], ['croppedThumb', croppedThumb], ['library', library], ['inspector', inspector], ['designerStore', designerStore], ['designerLayout', designerLayout], ['designerLogic', designerLogic], ['conflictText', conflictTextSource], ['tagDisplay', tagDisplaySource], ['tagInsights', tagInsightsSource], ['tagModeControl', tagModeControl], ['engineGeometry', engineGeometry], ...Object.entries(imageSources)] as const) {
  const code = stripComments(source)
  const cjk = code.match(/[　-〿㐀-鿿＀-￯]+/g)
  assert(!cjk, `${name} 里不能写死中文文案：${cjk?.join(' / ')}`)
}

// 英文用词（方案 11 节）：Bay / Col / Row / Hook / Per hook
const en = JSON.stringify(JSON.parse(read(`${directory}/planogramMessages.en.json`)))
for (const word of ['Bay', 'Col', 'Row', 'Hook', 'Per hook']) {
  assert(en.includes(word), `英文文案里要用 ${word}`)
}

// ---------------------------------------------------------------------------
// 批 2：方案列表
// ---------------------------------------------------------------------------
assert(planList.includes("from '../../../../services/planogramService'") && planList.includes('listPlans(query, signal)'), '列表只经 planogramService 取数')
assert(planList.includes('effectivePage(paging, filterKey)') && planList.includes('SEARCH_DEBOUNCE_MS'), '列表搜索防抖、筛选变化回到第 1 页')
assert(
  planList.includes('useState<PlanStatusFilter>(DEFAULT_PLAN_STATUS_FILTER)') && planListLogic.includes("DEFAULT_PLAN_STATUS_FILTER: PlanStatusFilter = 'notArchived'")
    && planList.includes('...statusFilterToQuery(status)') && planList.includes("value: 'archived'") && planList.includes("value: 'all'"),
  '已归档的方案默认不显示（默认筛选「未归档」）；要看可以切到「已归档」或「全部」',
)
assert(planList.includes('shelfModelGuid: shelfGuid') && !/storeCode|StoreCode|分店/i.test(stripComments(planList + planListLogic)), '方案不绑定分店：只有货架型号 / 状态 / 关键字筛选，没有分店筛选')
assert(planList.includes('planRowActions(row, { canEdit, canManage, canView })'), '行操作按权限与状态决定（planRowActions）')
assert(planList.includes("t('planogram.plans.conflictTag'") && planList.includes('<Tag color="red"'), '「冲突 N」用红色标签')
assert(newPlanModal.includes('BAY_COUNT_RANGE.min') && newPlanModal.includes('GAP_RANGE.max') && newPlanModal.includes('...NEW_PLAN_DEFAULTS'), '新建弹窗：节数 1–12、间距默认 10')
assert(newPlanModal.includes('applyPlanogramFormError('), '新建失败把后端字段错误落到对应输入框')
assert(planListLogic.includes('NEW_PLAN_DEFAULTS') && planListLogic.includes('gapXMm: 10') && planListLogic.includes('gapYMm: 10'), '间距默认 10 / 10（决策 #9）')

// ---------------------------------------------------------------------------
// 批 2：设计器
// ---------------------------------------------------------------------------
// 接线：独立懒加载页、文案懒注册、保活路由上下文、权限、页签标题
assert(designerPage.includes('registerPageMessages({ zh, en })') && designerPage.includes("from '../planogramMessages.zh.json'") && designerPage.includes("from '../planogramMessages.en.json'"), '设计器可深链直达，自己也要注册页面文案（幂等）')
assert(designerPage.includes("import './designer.css'") && !page.includes('designer.css') && !page.includes('./Designer'), '设计器样式与代码只随设计器块加载，方案列表页不引用')
assert(designerPage.includes('useStableRouteContext()') && designerPage.includes('route?.params.guid'), '方案 guid 经保活路由上下文读取（保活隐藏后全局地址变化不会换成别人的）')
assert(designerPage.includes('access.canEditPlanogram') && !/hasRole\(|isAdmin|isStoreManager/.test(designerSources.join('\n')), '编辑能力看 canEditPlanogram，不按角色推断')
assert(designerPage.includes('useDynamicTabTitle(') && designerPage.includes("t('planogram.designer.tabTitle'"), '页签标题跟随方案名')
assert(designerPage.includes('createDesignerStore(request.data)'), '载入成功后创建本页专属 store（保活的多个方案互不干扰）')
// 数据：只经 service
assert(designerStore.includes("from '../../../../services/planogramService'") && library.includes("listProductSpecs"), '设计器的接口都经 planogramService')
assert(workspace.includes('duplicatePlan(') && workspace.includes('listShelfModels('), '另存为 / 货架型号目录走 service')
// 离页保护：useBlocker + 保活隐藏时不拦别的页面 + 浏览器关闭确认
assert(workspace.includes('useBlocker('), '站内离页用 useBlocker 拦截')
assert(workspace.includes('stateRef.current.active && stateRef.current.dirty') && workspace.includes('currentLocation.pathname === ownPathRef.current'), '只在本页激活、有未保存改动、且是从本页离开时才拦（保活隐藏的设计器不拦别的页面之间的跳转）')
assert(workspace.includes("'beforeunload'"), '关闭 / 刷新浏览器标签走原生确认')
assert(workspace.includes('Modal.confirm(') && workspace.includes('blocker.proceed') && workspace.includes('blocker.reset'), '拦截后弹确认：离开 / 继续编辑')
// 状态：每个页面实例一个 store；撤销栈 50；保存带 rowVersion；失败不丢本地改动；并发冲突提示重新载入
assert(designerStore.includes("from 'zustand/vanilla'") && designerStore.includes('createStore<DesignerStore>()') && !/\bcreate<|from 'zustand'\s*$/m.test(designerStore.replace("import { useStore } from 'zustand'", '')), '用 zustand vanilla 为每个页面实例创建 store，不是模块级单例')
assert(designerLogic.includes('export const HISTORY_LIMIT = 50') && designerStore.includes('pushHistory(state.past, state.doc)'), '撤销 / 重做快照栈上限 50')
assert(designerStore.includes('buildSaveInput(sentDoc, state.rowVersion)'), '保存带 rowVersion')
assert(/catch \(error\) \{\s*set\(\{ saveStatus: 'idle' \}\)/.test(designerStore) && !/catch \(error\) \{[^}]*doc:/.test(designerStore), '保存失败只复位保存状态，不动 doc（本地改动不丢）')
assert(designerStore.includes("resolved.code === 'PLANOGRAM_STALE'") && designerStore.includes('set({ stale: true })'), 'PLANOGRAM_STALE：标记方案已被他人更新')
assert(workspace.includes("open={stale}") && workspace.includes("t('planogram.designer.stale.reload')"), 'PLANOGRAM_STALE 提示并提供重新载入')
assert(designerStore.includes('fromSave: true') && designerLayout.includes('serverResult.fromSave'), '冲突：本地实时复算为准，保存后以服务端返回为准')
assert(workspace.includes('outcome.differs') && workspace.includes("t('planogram.designer.messages.saveDiff'"), '保存后本地与服务端口径不一致时提示差异')
assert(workspace.includes("header.status === 2") && workspace.includes('const readOnly = !canEdit || archived || narrow'), '已归档 / 无编辑权限 / 窄屏时只读')
assert(designerStore.includes('if (guard()) return') && designerStore.includes('setReadOnly'), 'store 在只读时拒绝一切编辑动作')
assert(designerStore.includes('specChanged') && canvas.includes('view.item.specChanged') && inspector.includes('item.specChanged'), '「参数已变」标记在画布与右栏都有显示')
// 窄屏
assert(workspace.includes('DESIGNER_MIN_EDIT_WIDTH') && workspace.includes('window.matchMedia') && workspace.includes("t('planogram.designer.narrow')"), '窄屏（< 1100）只读并提示「请在更宽屏幕上编辑」')
assert(designerLogic.includes('DESIGNER_MIN_EDIT_WIDTH = 1100'), '设计器最小可编辑宽度 1100')
// 画布：纯 SVG、几何来自引擎、指针捕获拖动、Ctrl 滚轮缩放
assert(canvas.includes('<svg') && !canvas.includes('<canvas'), '画布是纯 SVG')
assert(canvas.includes("from '../engine/geometry'") && canvas.includes('computePlacement(') && canvas.includes('buildDropHint('), '画布几何与落点判定复用引擎')
assert(!/Math\.floor\(/.test(canvas) || !/armLengthMm\s*-\s*[a-z.]*tipReserveMm/.test(canvas), '画布不自己重写每钩挂数公式')
assert(canvas.includes('setPointerCapture(') && canvas.includes('onPointerMove={handlePointerMove}') && canvas.includes('onPointerUp={handlePointerUp}'), '画布内拖动用 pointer capture（同 IntervalEditor 写法）')
assert(canvas.includes("addEventListener('wheel'") && canvas.includes('passive: false') && canvas.includes('event.ctrlKey || event.metaKey'), 'Ctrl / ⌘ + 滚轮缩放，用非被动监听阻止页面缩放')
assert(canvas.includes('MIN_DRAG') === false && canvas.includes('DRAG_THRESHOLD_PX'), '拖动有位移阈值，点选不会误触发拖动')
assert(/<g[\s\S]{0,300}role="button"/.test(canvas) && canvas.includes('<title>{title}</title>'), '画布里的商品有读屏名称与悬浮提示')
assert(canvas.includes('tabIndex={0}') && canvas.includes('aria-label={labels.group}'), '画布可聚焦、有读屏标签（键盘操作的前提）')
// 左栏：dnd-kit 拖入、只列已设参数的商品、未设的灰显并给「补充参数」入口
assert(library.includes("from '@dnd-kit/core'") && library.includes('useDraggable(') && workspace.includes('DragOverlay') && workspace.includes('<DndContext'), '左栏卡片用 dnd-kit 拖到画布，DragOverlay 跟手')
assert(library.includes("useState<LibraryStatus>('set')") && library.includes("status: LibraryStatus"), '商品库默认只列已设参数的商品')
assert(library.includes('item.hasSpec') && library.includes("t('planogram.designer.library.addSpec')") && library.includes('onGoSpecs'), '未设参数的商品灰显并给「补充参数」入口')
assert(library.includes('<ProductListImage'), '商品缩略图用 ProductListImage')
assert(library.includes('aria-label={t(\'planogram.designer.library.addAria\'') || library.includes("t('planogram.designer.library.addAria'"), '拖拽的键盘替代：「＋」按钮 / 回车添加到第一个空位')
assert(workspace.includes('pickHookForProduct(item.spec?.defaultHookGuid, activeHooks, currentHookGuid)'), '拖入默认挂钩：参数的默认挂钩，否则左栏当前挂钩')
// 工作区：吸附、向右复制、整行均分、键盘、撤销重做
assert(workspace.includes('findCopyRightSlot(') && workspace.includes('distributeRow(') && workspace.includes('findFirstFreeSlot('), '向右复制 / 整行均分 / 找空位都走 designerLogic')
assert(workspace.includes("event.key === 'Delete'") && workspace.includes('ArrowLeft') && workspace.includes("closest('input, textarea, select"), 'Delete 与方向键移动一个孔位；输入框里按键不被抢走')
assert(workspace.includes("mod && event.key.toLowerCase() === 'z'") && workspace.includes("mod && event.key.toLowerCase() === 's'"), '撤销 / 重做 / 保存快捷键')
assert(workspace.includes('role="status" aria-live="polite"'), '键盘移动 / 添加后用 aria-live 播报')
assert(zoomControls.includes('min={MIN_ZOOM}') && zoomControls.includes('max={MAX_ZOOM}') && designerLogic.includes('MIN_ZOOM = 25') && designerLogic.includes('MAX_ZOOM = 400'), '缩放 25%–400%')
for (const [name, source] of [['工具栏', designerToolbar], ['全屏看图', fullscreenView], ['历史版本预览', versionPreview]] as const) {
  assert(source.includes('<ZoomStepper') && source.includes('<FitButtons'), `${name}用同一套缩放 / 适应控件`)
}
for (const [name, source] of [['设计器', workspace], ['全屏看图', fullscreenView], ['历史版本预览', versionPreview]] as const) {
  assert(/useCanvasZoom\(canvasRef, (doc|model)\.items\.length > 0 \? 'content' : 'board'\)/.test(source), `${name}打开时：有商品适应内容，空方案看整板`)
}
// 全屏看图：同一个画布，底子是只读的看图模式；方案能改时设计器给它一个 editor，「编辑」时把主画布的选中项和处理函数盖到画布上。
// 它的按键事件会冒泡到设计器，必须拦住（编辑时的快捷键由它自己从窗口上接，再交给设计器）
assert(fullscreenView.includes('<BoardCanvas') && /\bplain\n/.test(fullscreenView) && /\breadOnly\n/.test(fullscreenView) && fullscreenView.includes('createPortal('), '全屏看图：底子是只读看图模式，盖在整个页面上')
assert(!/useDesignerStore/.test(fullscreenView), '全屏看图自己不碰方案的编辑状态，要改都经设计器给的 editor')
assert(
  fullscreenView.includes('const editProps = editing && editor ? { ...editor.canvas, plain: false, readOnly: false,') && fullscreenView.includes('{...editProps}'),
  '全屏看图：只有「编辑」时才把选中项和处理函数盖到画布上',
)
assert(workspace.includes('= fullscreen && !readOnly ? {') && workspace.includes('editor={fullscreenEditor}'), '只读的方案（没有编辑权限 / 已归档 / 窄屏）不给 editor，全屏里只能看')
assert(
  /onMoveItem: handleMoveItem,[\s\S]*?onArrange: handleArrange,[\s\S]*?onRemove: handleRemove,[\s\S]*?onKeyDown: handleEditKey,/.test(workspace),
  '全屏里拖动、删除、快捷键用的是主画布的同一批处理函数',
)
assert(workspace.includes('if (fullscreen || cropCode) return'), '全屏看图、调整图片时设计器快捷键失效')
assert(
  fullscreenView.includes('if (document.querySelector(OPEN_MODAL)) return')
  && fullscreenView.includes('current.canvas.onSelect(null)')
  && fullscreenView.includes("if (current?.editing && event.key !== 'Escape' && event.target instanceof Element) current.onKeyDown(event)"),
  '全屏编辑：弹窗开着时按键归弹窗；Esc 先取消选中、再按才退出；其余快捷键交给设计器',
)
assert(
  fullscreenView.includes('productActions.access.canChangePrice || productActions.access.canChangeDiscount')
  && fullscreenView.includes('productActions.editPrice(priceCode)')
  && fullscreenView.includes('floatExtra: priceButton')
  && canvas.includes('{props.floatExtra}'),
  '全屏编辑：选中商品的工具条里有「改价 / 打折」，入口和门禁与右栏那张卡片相同',
)
assert(workspace.includes('if (fullscreen && removed)') && workspace.includes('if (current.doc === afterDoc) current.undo()'), '全屏里删除商品后的提示带「撤销」；之后有别的改动就不撤')
assert(fullscreenView.includes('hideItemTip: true') && canvas.includes('print || plain || labels.hideItemTip ? null : <title>'), '全屏编辑时商品信息看大图卡片，不再弹浏览器自带提示')
assert(
  fullscreenView.includes("className={editor.dirty ? undefined : 'planogram-designer-full-placeholder'}")
  && fullscreenView.includes('disabled={!editing || !editor.canUndo}')
  && fullscreenView.includes('planogram-designer-full-esc-stack')
  && /\.planogram-designer-full-placeholder \{\n {2}visibility: hidden;\n\}/.test(designerCss)
  && designerCss.includes('.planogram-designer-full-edit + .planogram-designer-full-tools {'),
  '全屏编辑：顶栏的宽度不随操作变化（「未保存」、撤销重做、Esc 提示一直占着位置），拖动、删除之后顶栏不换行、画布不会重新适应；显示选项固定另起一行',
)
// 盖在整个页面上的东西挂在 body 下，保活页面切走时不会跟着藏起来
assert(/if \(active\) return\n\s+setFullscreen\(false\)\n\s+setCropCode\(null\)/.test(workspace), '切到别的页签时收掉全屏和裁剪弹窗')
assert(/if \(!active\) setEditing\(null\)/.test(imageSources['ProductSpecs/ImageReview.tsx']), '校对页切走时收掉裁剪弹窗')
assert(fullscreenView.includes("setAttribute('inert', '')") && fullscreenView.includes("removeAttribute('inert')") && fullscreenView.includes('opener?.focus('), '全屏时下面的页面不可操作，退出后还原并把焦点还回去')
// 左右栏收起：只隐藏不卸载，记在浏览器里
assert(library.includes('hidden={collapsed}') && inspector.includes('hidden={collapsed}') && designerCss.includes('.planogram-designer-library[hidden]'), '收起左右栏只隐藏，搜索词和输入到一半的内容还在')
assert(sidePanels.includes('localStorage.getItem(STORAGE_KEY)') && sidePanels.includes('localStorage.setItem(STORAGE_KEY') && (sidePanels.match(/catch \{/g) ?? []).length === 2, '收起状态记在浏览器里，读写都容错')
assert(designerToolbar.includes("t('planogram.designer.toolbar.snapHole')") && designerToolbar.includes("t('planogram.designer.toolbar.snapFree')"), '吸附：孔位 / 自由')
assert(designerHeader.includes("t('planogram.designer.saveAs')") && designerHeader.includes('canEdit ?'), '另存为只对有编辑权限的账号显示')
// 间距输入：方案信息里的左右 / 上下间距，范围 0–200
assert(inspector.includes('MAX_GAP_MM') && inspector.includes('gapXMm: value') && inspector.includes('gapYMm: value'), '右栏方案信息里可改左右 / 上下间距')
// 样式：窄屏、减少动画、焦点
assert(designerCss.includes('@media (max-width: 1099px)') && designerCss.includes('prefers-reduced-motion'), '设计器样式有窄屏与减少动画处理')
assert(!/outline\s*:\s*(none|0)/.test(designerCss), '设计器不能去掉焦点轮廓')
assert(designerCss.includes(':focus-visible'), '设计器交互元素有焦点态')
// 几何引擎：纯函数，不碰 React / 请求
assert(!/from 'react'|services\/|react-i18next/.test(engineGeometry + designerLogic), '引擎与设计器纯逻辑不依赖 React / i18n / 请求')
for (const source of [css, designerCss]) {
  assert(!source.includes(['window', 'location', 'reload'].join('.')), '样式里不能出现自动 hard reload 字面量')
}

// ---------------------------------------------------------------------------
// 批 3：发布 / 版本历史 / 预览 / PDF 导出 / JSON 导入导出
// ---------------------------------------------------------------------------
// 接口只经 service（附录 C 路径 / 方法 / 请求体）
for (const needle of ["planogramUrl(`planograms/${encodeURIComponent(guid)}/publish`)", "planogramUrl(`planograms/${encodeURIComponent(guid)}/versions`)", "/versions/${encodeURIComponent(String(version))}", "planogramUrl(`planograms/${encodeURIComponent(guid)}/export`)", "planogramUrl('planograms/import')"]) {
  assert(service.includes(needle), `服务里要有接口：${needle}`)
}
assert(service.includes('data: { rowVersion }'), '发布请求体是 { rowVersion }')
assert(service.includes('hasUnpublishedChanges: r.hasUnpublishedChanges === true'), 'hasUnpublishedChanges 归一化：缺省按 false')
for (const source of batch3Sources) {
  assert(!source.includes('/api/react/v1/planogram'), '批 3 页面代码必须经 planogramService 调用接口')
  assert(!/from ['"][^'"]*utils\/request['"]/.test(source), '批 3 页面代码不直接用 request')
}
assert(workspace.includes('publishPlan(') && workspace.includes('exportPlan(') && workspace.includes('getPlanVersion('), '设计器的发布 / 导出 JSON / 版本预览都走 service')
assert(versionsDrawer.includes('listPlanVersions(') && importModal.includes('importPlan(') && exportModal.includes('getPlanVersion(') && exportModal.includes('getPlan('), '版本列表 / 导入 / 导出弹窗的数据都走 service')

// 权限：发布 / 归档类 = Manage（canManagePlanogram）且未归档；导出 / 导入 JSON = Edit；导出 PDF 与版本 = View
assert(designerPage.includes('canManage={access.canManagePlanogram}') && designerPage.includes('canView={access.canViewPlanogram}') && designerPage.includes('canEdit={access.canEditPlanogram}'), '设计器入口传 Manage / View / Edit 三种权限')
assert(workspace.includes('canPublish={canManage && !archived}'), '发布按钮：仅 Manage 且未归档')
assert(workspace.includes('canView={canView}'), '版本 / 导出 PDF 按查看权限')
assert(designerHeader.includes('canPublish && !previewing') && designerHeader.includes('{canView ? <Button icon={<HistoryOutlined />}') && designerHeader.includes('{canView ? <Button icon={<FilePdfOutlined />}'), '页头：发布看 canPublish，版本 / 导出 PDF 看 canView')
assert(designerHeader.includes("canEdit ? { key: 'json'") && designerHeader.includes("canView ? { key: 'versions'") && designerHeader.includes("canView ? { key: 'pdf'"), '「⋯」菜单：导出 JSON（Edit）、版本、导出 PDF（View）')
assert(planList.includes('{canEdit ? (\n            <>\n              <input') && planList.includes("t('planogram.transfer.import')"), '「导入方案 JSON」只对有编辑权限的账号显示')
assert(planList.includes('actions.canExportPdf') && planListLogic.includes('canExportPdf: permissions.canView !== false'), '列表「导出 PDF」按查看权限')
assert(workspace.includes('previewing') && designerHeader.includes('readOnly || previewing'), '预览历史版本时隐藏撤销 / 重做 / 保存')

// 发布流程
assert(workspace.includes('if (!dirty) {') && workspace.includes("t('planogram.publish.saveFirstTitle')") && workspace.includes('if (await handleSave())'), '有未保存改动先提示保存，保存成功再弹发布确认')
assert(workspace.includes('publishBlockedReason') && workspace.includes("t('planogram.publish.blockedConflicts'") && workspace.includes("t('planogram.publish.blockedEmpty')"), '有 error 级冲突 / 没有商品时禁用发布并给出原因')
assert(designerHeader.includes('publishDisabledReason !== null') && designerHeader.includes('<Tooltip title={publishDisabledReason}>'), '禁用的发布按钮用悬浮提示说明原因')
for (const code of ['PLANOGRAM_HAS_CONFLICTS', 'PLANOGRAM_EMPTY', 'PLANOGRAM_ALREADY_PUBLISHED', 'PLANOGRAM_STALE', 'PLANOGRAM_ARCHIVED']) {
  assert(workspace.includes(`case '${code}'`), `发布按错误码处理 ${code}`)
}
assert(workspace.includes('storeApi.getState().markStale()') && workspace.includes('onOk={onReload}'), '发布遇到 PLANOGRAM_STALE 沿用批 2 的重新载入流程')
assert(workspace.includes('storeApi.getState().applyServerDetail(detail)') && designerStore.includes('applyServerDetail:'), '发布成功后刷新详情（不动编辑内容）')
assert(publishModal.includes('MAX_LISTED') && publishModal.includes('onLocate(entry.guid)') && publishModal.includes("t('planogram.publish.willCreate'"), '发布确认显示「将生成版本 vN」，冲突列表可「定位」')
for (const key of ['sku', 'hooks', 'units', 'retail', 'fill']) assert(publishModal.includes(`planogram.publish.stat.${key}`), `发布统计：${key}`)
assert(designerHeader.includes('planStatusView(header)') && planListLogic.includes("'planogram.plans.status.publishedDirty'") && planListLogic.includes("'planogram.plans.status.publishedVersion'"), '页头状态标签：草稿 / 已发布 vN / 已发布 vN · 有未发布修改')
assert(planList.includes('status.hasUnpublishedChanges') && planList.includes("t('planogram.plans.unpublishedTag'"), '列表状态列同步「有未发布修改」')
assert(!/publishPlan\(/.test(stripComments(planList + planListLogic)), '「发布」入口只在设计器里，列表不放')

// 版本历史与只读预览
assert(workspace.includes('<VersionPreview') && versionPreview.includes('<BoardCanvas') && versionPreview.includes('readOnly\n') && versionPreview.includes('buildPdfModel(sourceFromSnapshot(snapshot))'), '预览：用 getPlanVersion 的快照，在同一个 BoardCanvas 只读模式里显示')
assert(workspace.includes('hidden={previewing}') && workspace.includes('setPreview(null)'), '预览期间设计器主体只是被隐藏（草稿状态原样保留），可返回当前草稿')
assert(workspace.includes('if (previewing) return'), '预览时编辑快捷键不作用到隐藏的草稿')
assert(versionsDrawer.includes("t('planogram.versions.exportPdf')") && versionsDrawer.includes("t('planogram.versions.preview')"), '版本抽屉每行：预览 / 导出 PDF')

// PDF：动态 import、复用 printUtils、不新增依赖、不进首屏
for (const source of [...allSources, ...batch3Sources, exportModal]) {
  assert(!/from ['"](html2canvas|jspdf)['"]/.test(source), 'PDF 依赖（html2canvas / jspdf）不能被页面代码静态引入')
  assert(!/(?:require|import)\(['"](html2canvas|jspdf)['"]\)/.test(source), '页面代码不直接动态引入 html2canvas / jspdf，统一走 printUtils')
}
assert(pdfGenerate.includes("from '../../../Warehouse/StoreOrders/printUtils'") && pdfGenerate.includes('downloadElementPagesAsPdf(') && pdfGenerate.includes('printElementPagesAsPdf('), 'PDF 出图复用 printUtils 的分页下载 / 打印')
assert(printUtilsSource.includes("import('html2canvas')") && printUtilsSource.includes("import('jspdf')") && !/^import .* from ['"](html2canvas|jspdf)['"]/m.test(printUtilsSource), 'printUtils 里 html2canvas / jspdf 都是动态 import')
assert(printUtilsSource.includes('export interface PdfPageFormat') && printUtilsSource.includes('export function resolvePdfPageGeometry'), 'printUtils 支持纸张规格（默认 A4 纵向不变）')
assert(workspace.includes("lazy(() => import('../export/ExportPdfModal'))") && planList.includes("lazy(() => import('../export/ExportPdfModal'))") && workspace.includes("lazy(() => import('./VersionPreview'))"), '导出弹窗 / 版本预览是独立异步块，不进设计器 / 列表首次加载')
assert(!page.includes('./export/') && !page.includes('PlanogramPrintPages'), '方案页入口不直接引用 PDF 页面代码')
assert(printPages.includes('BoardPrintSvg') && canvas.includes('export function BoardPrintSvg') && canvas.includes('export function buildItemViews') && canvas.includes('print?: ItemPrintOptions'), '版面图打印模式复用 BoardCanvas 的渲染函数（几何同一套），不另写一份')
assert(!/computePlacement\(|holeCenter\(/.test(printPages + pdfLogic + closeupLayout + posterImages), 'PDF 页面与逻辑里不重写几何')
assert(closeupBoard.includes("import { holeCenter } from '../engine/holeGrid'") && closeupBoard.includes('<PrintItems') && closeupBoard.includes('<ShelfLayer') && closeupBoard.includes('buildItemViews({'), '放大图和画布用同一套图层与几何，只决定画哪一块')
assert(posterImages.includes('<CloseupSvg'), '成品图和 PDF 的放大图是同一套画法')
assert(pdfLogic.includes('sortChecklistItems(items)') && workspace.includes('sortChecklistItems(doc.items)'), '序号 = 节 → 行 → 列排序，设计器与 PDF 共用同一个排序函数')
assert(pdfLogic.includes('PDF_PAGE_SELECTOR') && pdfPagesCss.includes('.planogram-pdf-page') && printPages.includes('className="planogram-pdf-page"'), '页面根元素 .planogram-pdf-page')
assert(!/var\(--|prefers-color-scheme|\.dark/.test(pdfPagesCss), '打印页样式不依赖应用的 CSS 变量 / 暗色主题（永远白底黑字）')
assert(pdfPagesCss.includes('background: #fff'), '打印页白底')
assert(exportModal.includes("pageFilter={(page) => page.pageNo === 1}") && exportModal.includes('createPortal(') && exportModal.includes('planogram-pdf-stage'), '缩略图只渲染第 1 页；出图时才把全部页面挂到屏幕外容器')
assert(exportModalCss.includes('.planogram-pdf-stage') && /left:\s*-\d{4,}px/.test(exportModalCss), '出图容器在屏幕外')
assert(exportModal.includes('tRef.current') && exportModal.includes('abortRef.current?.abort()'), '界面语言变化不会重启出图；关闭弹窗中止图片加载')
assert(exportModal.includes('DEFAULT_PDF_OPTIONS') && pdfLogic.includes("paper: 'a3-landscape'") && pdfLogic.includes("scale: 'auto'") && pdfLogic.includes("lang: 'zh'") && pdfLogic.includes("boardStyle: 'closeup'") && pdfLogic.includes('images: true') && pdfLogic.includes('barcode: false') && pdfLogic.includes('checkColumn: false'), '导出默认：放大图、带实拍图、A3、中文；条码、检查栏默认不勾')
assert(exportModal.includes('suggestPaper(model, chosen, extents)') && exportModal.includes('setPaperChosen(true)'), '纸张方向跟着方案走，用户选过就一直用选的')
assert(exportModal.includes('disabled: dirty') && exportModal.includes("t('planogram.export.dirtyHint')"), '有未保存改动时「当前已保存版本」置灰并提示先保存')
assert(exportModal.includes("t('planogram.export.conflictWarn'") && printPages.includes("'planogram.pdf.validation.conflicts'"), '有冲突时弹窗提示「导出会在图上标红」，PDF 校验行写明冲突数')
assert(exportModal.includes('buildPdfFileName(') && exportModal.includes('normalizePdfFileName('), '文件名按 Planogram_<方案>_v<版本>_<语言>_<日期>.pdf 生成且可编辑')
// 实拍图：经图片代理（getImageDownloadCandidates）、8 秒超时、回退色块
assert(pdfImages.includes('getImageDownloadCandidates') && pdfImages.includes("import('../../../../services/exportService')") && pdfImages.includes('PDF_IMAGE_TIMEOUT_MS = 8000'), '实拍图经 exportService.getImageDownloadCandidates（image-proxy）加载，超时 8 秒')
assert(exportModal.includes('loadPdfImages(') && exportModal.includes('setJob(') && exportModal.indexOf('loadPdfImages(') < exportModal.indexOf('setJob({ mode'), '等图片加载完再渲染页面 / 截图')
assert(pdfImages.includes("PLANOGRAM_IMAGE_PROXY = '/api/react/v1/image-proxy/planogram'"), '代取图片走陈列图自己的地址：有陈列图权限就能取，不要求仓库角色')
assert((pdfGenerate.match(/withLightStage\(/g) ?? []).length === 3, '下载、打印、生成 Blob 三条路都先让出图容器变轻（几百件商品的方案否则要好几分钟）')
// 英文用词与文案：PDF 文案全部来自 planogram.pdf.*，按导出语言取词
assert(pdfText.includes('createPdfTranslator(') && pdfText.includes('planogramMessages.en.json') && pdfText.includes('planogramMessages.zh.json'), 'PDF 按导出语言取词（读消息文件，与界面语言无关）')
assert(!/useTranslation|i18n\.t\(/.test(printPages + pdfLogic + closeupBoard + posterImages), 'PDF 页面、成品图不用界面语言的 t()')
const zhPdf = JSON.stringify((JSON.parse(read(`${directory}/planogramMessages.zh.json`)) as { planogram: { pdf: unknown } }).planogram.pdf)
const enPdf = JSON.stringify((JSON.parse(read(`${directory}/planogramMessages.en.json`)) as { planogram: { pdf: unknown } }).planogram.pdf)
for (const word of ['Bay', 'Col/Row', 'Hook', 'Per hook']) assert(enPdf.includes(word), `英文 PDF 文案用 ${word}`)
assert(zhPdf.includes('商品陈列图') && !/[㐀-鿿]/.test(enPdf), '英文 PDF 文案里没有中文')

// JSON 导入导出
assert(transferLogic.includes('MAX_IMPORT_BYTES = 5 * 1024 * 1024'), '导入文件上限 5 MB')
assert(planList.includes("accept=\".json,application/json\"") && planList.includes('parseImportFile(') && planList.includes("'planogram.transfer.errors.notJson'") && planList.includes("'planogram.transfer.errors.tooLarge'"), '导入：选文件 → 解析，非 JSON / 过大给出明确提示')
assert(importModal.includes('isDuplicatePlanName(') && importModal.includes("t('planogram.transfer.nameDuplicate')") && importModal.includes('duplicate ||'), '名称重名让用户改名（重名时禁用导入）')
assert(importModal.includes("'PLANOGRAM_IMPORT_UNRESOLVED'") && importModal.includes('extractImportUnresolved(') && importModal.includes('groupUnresolved('), '导入失败按 details 列出缺失的货架 / 挂钩 / 商品编码')
assert(workspace.includes('exportJsonFileName(') && transferLogic.includes('.planogram.json') && workspace.includes('downloadTextFile('), '导出 JSON：<方案名>.planogram.json')
assert(planList.includes('navigate(planogramDesignerPath(detail.header.guid))'), '导入成功直接打开新方案')

// 附录 D：商品范围过滤与批量修改的数据约定
assert(service.includes("planogramUrl('product-specs/batch')") && /method: 'POST',\s*data: input,\s*signal/.test(service), '批量修改：POST product-specs/batch，经 planogramService')
assert(/\.\.\.productSpecScopeParams\(query\)/.test(service), '列表查询的范围过滤条件统一由 productSpecScopeParams 转成查询参数（数组用重复键）')
assert(service.includes('cleanKnownList(filter.grades, PLANOGRAM_GRADE_VALUES)') && service.includes('cleanKnownList(filter.supplyStatuses, PLANOGRAM_SUPPLY_STATUS_VALUES)'), '等级只认 A/B/C/D/none，上下架只认 normal/delisted/outOfStock')
for (const source of [categoryFilterLogicSource, batchLogicSource]) {
  assert(!/from ['"](react|antd|react-i18next)['"]/.test(source) && !source.includes('antd/'), '过滤 / 批量的纯逻辑文件不依赖 React / antd / i18n 实例（便于单测）')
}
// 复用商品管理页现成的服务与纯函数，不复制一份
assert(categoryFilterHookSource.includes("getCategoryTree as getWarehouseCategoryTree") && categoryFilterHookSource.includes("from '../../../../services/warehouseCategoryService'"), '仓库分类树复用 warehouseCategoryService.getCategoryTree')
assert(categoryFilterHookSource.includes("getActiveLocalSuppliers") && categoryFilterHookSource.includes("from '../../../../services/localSupplierService'"), '本地供应商列表复用 localSupplierService.getActiveLocalSuppliers')
assert(categoryFilterHookSource.includes("useSupplierCategoryTrees") && categoryFilterHookSource.includes("from '../../ProductManagement/useSupplierCategoryTrees'"), '供应商分类树按供应商懒加载并缓存，复用商品管理页的 useSupplierCategoryTrees')
assert(categoryFilterLogicSource.includes('applySupplierCategoryCascaderChange(') && categoryFilterLogicSource.includes('buildSupplierCategoryCascaderOptions(') && categoryFilterLogicSource.includes('toSupplierCategoryCascaderValue('), '供应商级联语义复用商品管理页的纯函数')
assert(categoryFilterLogicSource.includes('HIDDEN_SUPPLIER_CODES') && categoryFilterLogicSource.includes('HOT_BARGAIN_SUPPLIER_CODE'), '级联里隐藏供应商 200（它的分类就是仓库分类）')
assert(!/useEffect\(\(\) => \{\s*(ensureLoaded|loadWarehouseTree|loadSuppliers)\(/.test(categoryFilterHookSource), '分类树不在挂载时加载：只在用户需要时（ensureLoaded）才请求')
// 批量：补丁只含被勾选字段；预览（dryRun）与执行是同一个请求体、仅 dryRun 不同，且预览按请求签名判定有效性
assert(batchLogicSource.includes('export function buildBatchRequest(') && batchLogicSource.includes('dryRun,'), '预览与执行共用 buildBatchRequest，仅 dryRun 不同')
assert(batchLogicSource.includes('export function batchRequestSignature(') && batchLogicSource.includes('export function batchConfirmBlock(') && batchLogicSource.includes("return 'noPreview'"), '没有当前签名下的有效预览就不能确认执行')
assert(batchLogicSource.includes('BATCH_MAX_TARGETS = 2000') && batchLogicSource.includes('BATCH_SKIPPED_ITEMS_LIMIT = 200'), '批量上限 2000、跳过明细最多 200 条')
assert(batchEditHookSource.includes("import { batchUpdateProductSpecs } from '../../../../services/planogramService'") && batchEditHookSource.includes('buildBatchRequest(current.target, current.state, true') && batchEditHookSource.includes('buildBatchRequest(current.target, current.state, false'), '批量流程：预览（dryRun=true）与执行（dryRun=false）都经 planogramService，用同一个请求构造')
assert(batchEditHookSource.includes('executingRef.current = true') && batchEditHookSource.includes('if (executingRef.current) return'), '执行中用同步标记防重复点击')
assert(batchEditHookSource.includes('controllerRef.current.abort()') && batchEditHookSource.includes('controller.signal.aborted'), '输入变化时中止在途预览并丢弃迟到响应')
assert(batchEditHookSource.includes('batchConfirmBlock({') && /batchConfirmBlock\(\{[\s\S]{0,260}preview: previewRef\.current/.test(batchEditHookSource), '执行前必须通过 batchConfirmBlock（有当前输入下的有效预览）')
for (const code of ['PLANOGRAM_BATCH_TOO_MANY', 'PLANOGRAM_BATCH_EMPTY']) {
  assert(logic.includes(`${code}: 'planogram.errors.`) && batchLogicSource.includes(`'${code}'`), `${code} 有专门的文案并在批量里单独处理`)
}

// 附录 D.4：选定的设计（陈列参数页一排筛选条 + 勾选操作条；批量修改一个弹窗；设计器商品库「筛选」按钮 + 弹层）
// 批量入口只在有编辑权限时渲染：勾选列、操作条、弹窗都挂在 canEdit 下
assert(specList.includes('{canEdit ? (') && /rowSelection=\{canEdit \? \{/.test(specList) && specList.includes('{canEdit && batch ? ('), '批量入口（勾选列 / 操作条 / 弹窗）只在 canEdit 下渲染，只读账号看不到')
assert(specList.includes('useCategoryFilter(') && specList.includes('FILTER_DEBOUNCE_MS') && specList.includes('...scope, page'), '分类 / 等级条件进入列表查询（防抖，沿用 usePlanogramRequest 的键机制）')
assert(specList.includes('scopeFilterKey(scope)') && specList.includes('const filterKey = `${keyword}|${status}|${scopeFilterKey(scope)}`'), '分类 / 等级条件变化回到第 1 页')
assert(specList.includes('categoryFilter.clear()') && specList.includes("t('planogram.categoryFilter.clear')"), '有「清除筛选」')
assert(!specList.includes('useSearchParams') && !specList.includes('serializePlanogramQuery(') , '分类条件不进地址栏')
assert(specList.includes('selectionAdd(selection, rows)') && specList.includes('selectionRemove(') && specList.includes('selectionSyncRows('), '勾选跨页保留（翻页 / 筛选变化不清空），列表刷新后同步已设标记')
assert(specList.includes("openBatch('selected')") && specList.includes("openBatch('filter')") && specList.includes('planogram.spec.selection.byFilter'), '两个批量入口：已选 / 按当前筛选的全部 N 个')
assert(specList.includes('row.itemNumber || row.productCode') && specList.includes("t('planogram.spec.internalCode'") && specList.includes('GradeTag') && specList.includes('warehouseCategoryPath'), '货号为主、条码为辅，内部码放悬浮提示；新增等级与仓库分类（路径按原样，过长省略 + 悬浮全路径）两列')
assert(/rowClassName=\{\(row\) => \(selection\.has\(row\.productCode\) \? 'planogram-row-picked'/.test(specList), '已勾选行的底色优先于「未设参数」的黄色')
assert(css.indexOf('.planogram-row-picked > td') > css.indexOf('.planogram-row-unset > td'), '已勾选行的样式排在未设参数行之后')

assert(batchModalSource.includes('edit.runPreview()') && batchModalSource.includes('edit.execute()') && batchModalSource.includes('disabled={edit.confirmBlock !== null}'), '弹窗：预览 → 确认执行；没有当前输入下的有效预览时确认按钮禁用')
assert(batchModalSource.includes('maskClosable={false}') && batchModalSource.includes('keyboard={!edit.executing}') && batchModalSource.includes('closable={!edit.executing}'), '执行中不能误关弹窗')
assert(batchModalSource.includes("import { listProductSpecs } from '../../../../services/planogramService'") && batchModalSource.includes("status: 'set', page: 1, pageSize: 1"), '按筛选时已设 / 未设数经 planogramService 另查一次（pageSize=1 只取 total）')
assert(batchModalSource.includes('formatChangeLines(item.before') && batchModalSource.includes('formatChangeLines(item.after') && batchModalSource.includes("planogram.spec.batch.changes.col.before"), '右栏改前改后明细来自后端 changedItems')
assert(batchModalSource.includes('skipReasonKey(item.reason)') && batchModalSource.includes('skippedItemsTruncated(result)'), '跳过明细显示货号与原因的中文说明，超过 200 条提示截断')
assert(batchModalSource.includes("edit.error.kind === 'conflict'") && batchEditHookSource.includes("view.kind === 'conflict'") && batchEditHookSource.includes('IDLE_BATCH_PREVIEW'), '并发冲突：黄色提示，预览作废，引导重新预览')

assert(filterControlsSource.includes('filter.ensureLoaded()') && filterControlsSource.includes('aria-pressed={on}') && filterControlsSource.includes('maxTagCount="responsive"'), '分类控件首次打开才加载；等级是 aria-pressed 的按钮；仓库分类多选')
// maxTagCount="responsive" 依赖固定宽度：只写 min-width 时选了「一级分类（含子类）」这类连续汉字标签会持续闪烁（Edge 实测 3 秒 180 次不收敛）。
assert(filterControlsSource.includes("variant === 'bar' ? ' is-warehouse' : ''"), '筛选条里的仓库分类多选带 is-warehouse（弹层变体由外层给宽度）')
assert(/\.planogram-filter-select\.is-warehouse\s*\{\s*width:\s*\d+px;/.test(css), '仓库分类多选必须固定宽度，不能只靠 min-width 让宽度随标签变化')
assert(css.slice(css.indexOf('@media (max-width: 767px)')).includes('.planogram-filter-select.is-warehouse'), '窄屏下仓库分类多选仍要撑满一行，不能被固定宽度盖掉')
assert(gradeDisplaySource.includes("from '../../../types/productGrade'") && gradeDisplaySource.includes('PRODUCT_GRADE_CONFIG'), '等级颜色复用 PRODUCT_GRADE_CONFIG')
assert(!/#[0-9a-fA-F]{6}/.test(gradeTagSource + filterControlsSource + toneBadgeSource), '等级、下架 / 断货的颜色不在组件里另写死')

// 上下架：能筛的地方（陈列参数列表、图片校对、设计器商品库）都有控件，也都看得到状态
assert(specList.includes('<SupplyStatusChips filter={categoryFilter} />') && library.includes('<SupplyStatusChips filter={categoryFilter} size="sm" />'), '陈列参数页（图片校对共用同一组控件）和设计器商品库都能按上下架筛选')
for (const [name, source] of [['陈列参数列表', specList], ['图片校对卡片', imageReviewCardSource], ['设计器商品库', library]] as const) {
  assert(source.includes('.supplyStatus)') && source.includes('<TagToneBadge tone={tone} />'), `${name}标出下架 / 断货`)
}
// 小标签单独一个文件：陈列参数页不能因为它把设计器的价签控件（带日期选择器）和样式一起带进来
assert(!/TagModeControl|designer\.css|from 'dayjs'/.test(specList + imageReviewCardSource + toneBadgeSource + filterControlsSource), '列表页只引用小标签，不带进设计器的价签控件')
assert(css.includes('.planogram-tone-badge {') && !designerCss.includes('\n.planogram-tone-badge {'), '小标签样式放在两个页面都会加载的 planogram.css')

assert(library.includes('...scope, page') && library.includes('useCategoryFilter(') && library.includes('<Popover') && library.includes('categoryFilter.chips.map('), '设计器商品库：筛选条件进入商品库请求；「筛选」按钮 + 弹层；可逐个删除的条件标签')
assert(library.includes('categoryFilter.hasActive') && library.includes("'planogram.designer.library.emptyFiltered'") && library.includes("'planogram.designer.library.emptySet'"), '空结果文案区分「没有符合条件的商品」与「还没设置陈列参数」')
assert(library.includes('useDraggable') && library.includes('onClick={() => onAdd(item)}') && library.includes('LibraryStatus'), '拖拽、「+」添加、「已设参数 / 全部」切换保持不变')
assert(library.includes('GradeTag') && library.includes("planogram.designer.library.matchCount"), '商品卡片加等级小标签；弹层底部显示符合数')
assert(!/planogram-designer-card-meta planogram-mono[^\n]*<CardTags/.test(library), '小标签不放进不换行的货号行：左栏窄，放不下时「断货」会被截掉')

// ---------------------------------------------------------------------------
// 设计器增强：商品图开关 / 多选添加 / 拖拽对调与插入（设计图 docs/design/planogram-20261104/designer-enhance）
// ---------------------------------------------------------------------------
const dragArrangeSource = read(`${directory}/Designer/dragArrange.ts`)
assert(!stripComments(dragArrangeSource).match(/[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]+/), 'dragArrange 里不能写死中文文案')
assert(workspace.includes('const [showImages, setShowImages] = useState(true)') && !/localStorage|sessionStorage/.test(workspace), '商品图默认开，每次打开设计器都恢复成开（不记忆上次的选择）')
assert(designerToolbar.includes("t('planogram.designer.toolbar.images')") && workspace.includes('showImages={showImages}'), '工具栏「商品图」开关接到画布')
assert(canvas.includes('toProductThumbnailUrl(') && canvas.includes('CANVAS_IMAGE_MIN_PX') && canvas.includes('onImageError'), '画布商品图用 COS 缩略图；方块太小 / 没有图 / 加载失败都退回色块')
assert(library.includes('LIBRARY_SELECT_LIMIT') && library.includes('onAddMany(selection)') && library.includes('onPreviewMany(selection)'), '商品库多选：上限、添加到方案、移到按钮上预览落点')
assert(library.includes("t('planogram.designer.library.selectAll')") && library.includes('event.shiftKey'), '全选当前列表；Shift 整段选')
assert(workspace.includes('planBatchAdd(') && designerLogic.includes('findFirstFreeSlot(ctx, current'), '多选添加逐个找第一个空位（与单个「＋」同一规则）')
assert(workspace.includes('state.replaceItems([...state.doc.items, ...added]') && workspace.includes('if (current.doc === afterDoc) current.undo()'), '整批添加一个撤销快照；提示里的「撤销」只撤这一批')
assert(dragArrangeSource.includes('ARRANGE_SWAP_RATE = 0.5') && dragArrangeSource.includes('ARRANGE_INSERT_RATE = 0.2'), '对调 50% / 插入 20% 两个阈值集中在一处')
assert(dragArrangeSource.includes('Math.min((a.right - a.left) * (a.bottom - a.top), (b.right - b.left) * (b.bottom - b.top))'), '重叠率的分母取两者中较小的方块')
assert(canvas.includes('planDragArrange(') && workspace.includes('planDragArrange('), '画布内拖动与商品库拖入走同一个重排函数')
assert(workspace.includes('storeApi.getState().replaceItems(plan.items, draggedGuid)'), '对调 / 插入一次提交整份明细（一个撤销快照）')
assert(canvas.includes("if (plan.kind === 'reject')") && workspace.includes('handleRejectArrange'), '放不下 / 会冲突时整次拒绝并提示原因')

// ---------------------------------------------------------------------------
// 陈列图片：校对页与裁剪弹窗
// ---------------------------------------------------------------------------
assert(page.includes('review={query.review}') && specList.includes('<ImageReview'), '图片校对是「商品陈列参数」页签里的另一种视图，状态写进地址栏')
assert(imageSources['ProductSpecs/ImageReview.tsx'].includes('canEdit && confident.length > 0') && imageSources['ProductSpecs/ImageReviewCard.tsx'].includes('canEdit'), '没有编辑权限时校对页只能看')
assert(imageSources['displayImage/CropEditor.tsx'].includes('loadImageLastModified([url], true)'), '画框前现查图片的修改时间：用缓存里的旧时间，刚存的框过几分钟就会被当成过期')
assert(imageSources['displayImage/CropEditor.tsx'].includes("!event.repeat"), '按住回车不能一路把没看过的都确认掉')
// 去别的页签改过再切回来：保活页面不会重新加载，三处都要自己重新取一遍，否则就是照着旧内容确认
for (const [name, source] of [['设计器', workspace], ['商品库', library], ['校对页', imageSources['ProductSpecs/ImageReview.tsx']], ['方案列表', page]] as const) {
  assert(source.includes('useOnReturn(active, '), `${name}：切回来要重新取数`)
}
for (const path of ['ProductSpecs/ImageReview.tsx', 'displayImage/CropEditor.tsx', 'displayImage/SeriesApplyDialog.tsx']) {
  assert(imageSources[path].includes('reportImageSaveError('), `${path}：图片刚在别处改过时要换成最新的内容`)
}
assert(!/fetch\(/.test(imageSources['displayImage/CropEditor.tsx'] + imageSources['displayImage/localImage.ts']) && service.includes("planogramUrl('display-images/upload-signature')"), '陈列专用图只经服务层上传，存到哪由服务端决定（不会覆盖商品原图）')
assert(!/outline\s*:\s*(none|0)/.test(imageCss), '不能去掉焦点轮廓')
// 画布 / 全屏 / 版本预览 / PDF / 列表缩略图用同一套取图规则
assert(workspace.includes('useDisplayImages(usePlanProducts(doc.items, specs))') && workspace.split('displayImages={displayImages}').length - 1 === 3, '方案里的图只算一次，画布、右栏、全屏共用')
assert(pdfImages.includes('resolveDisplayImage(') && pdfImages.indexOf('await loadImageLastModified(') < pdfImages.indexOf('resolveDisplayImage(product'), 'PDF 先等图片修改时间查回来，再判断裁剪框有没有效')
assert(canvas.indexOf('if (view) applyView(view)') < canvas.indexOf('useItemsInView(scrollRef') && canvas.includes('<PackageImage'), '先滚到目标位置，再量哪些商品看得见')
assert(versionPreview.includes('useDisplayImages(useMemo(() => Object.values(model.specs), [model]))') && versionPreview.includes('showImages\n') && versionPreview.includes('displayImages={displayImages}') && !versionPreview.includes('realistic'), '历史版本预览也显示商品图（用快照里的图片设置），没有实景')
assert(planCover.includes('resolveDisplayImage(') && !/useImageLastModified|loadImageLastModified/.test(planCover), '列表缩略图按同一套规则取图，但不为它再去查图片修改时间')
assert(planCover.includes("loading: 'lazy'") && planCover.includes('aria-hidden="true"'), '缩略图滚到才加载；只是装饰，读屏不念')
assert(workspace.includes("lazy(() => import('../displayImage/CropDialog'))"), '裁剪弹窗用到才加载')
assert(workspace.includes('canEditImages={canEdit}') && inspector.includes('spec && canEditImages'), '没有编辑权限时不能调整图片')

// ---------------------------------------------------------------------------
// 价签内容：价格 / 销量切换、销量区间、下架红底 / 断货黄底
// ---------------------------------------------------------------------------
// 数据：供货状态和区间销量只经 service；只读的 POST（一个方案最多 2000 个商品，编码放不进地址栏）
assert(service.includes("planogramUrl('product-insights')") && service.includes('export async function getProductInsights('), '供货状态和区间销量经 planogramService 取')
assert(tagInsightsSource.includes('load: typeof getProductInsights = getProductInsights') && tagInsightsSource.includes('load({ productCodes, salesFrom, salesTo }, signal)') && tagInsightsSource.split('usePlanogramRequest(').length - 1 === 2 && tagInsightsSource.includes('useDebouncedValue(statusKey, REQUEST_DELAY_MS)') && tagInsightsSource.includes('useDebouncedValue(salesKey, REQUEST_DELAY_MS)'), '取数默认用 getProductInsights，走 usePlanogramRequest（换条件时取消上一次），连续操作防抖；供货状态和销量各一个请求')
// 纯逻辑单独一个文件，颜色和区间上限只在这里定义
assert(!/from ['"](react|antd|react-i18next)['"]|services\//.test(tagDisplaySource), '价签显示的纯逻辑不依赖 React / antd / i18n / 接口（便于单测）')
assert(tagDisplaySource.includes('DEFAULT_SALES_MONTHS = 12') && tagDisplaySource.includes('MAX_SALES_RANGE_DAYS = 1096'), '销量区间默认最近 12 个月，最长 3 年（与后端上限一致）')
assert(tagDisplaySource.includes("delisted: { fill: '#cf1322'") && tagDisplaySource.includes("outOfStock: { fill: '#fadb14'"), '下架红底、断货黄底')
for (const [name, source] of [['画布', canvas], ['价签控件', tagModeControl], ['全屏看图', fullscreenView], ['右栏', inspector], ['设计器', workspace]] as const) {
  assert(!/#cf1322|#fadb14/i.test(source), `${name}里不另写下架 / 断货的颜色，统一取 TAG_TONE_COLORS`)
}
assert(canvas.includes('TAG_TONE_COLORS[tagTone]') && tagModeControl.includes('TAG_TONE_COLORS[tone]'), '画布、图例、小标签用同一组颜色')
// 状态：每次打开设计器都是「价格 + 最近 12 个月（到昨天为止）」，不记忆；「今天」按悉尼时间
assert(tagInsightsSource.includes("useState<TagMode>('price')") && tagInsightsSource.includes('recentMonthsRange(today, DEFAULT_SALES_MONTHS)') && !/localStorage|sessionStorage/.test(tagInsightsSource + tagModeControl), '价签默认显示价格，销量区间默认最近 12 个月，不记忆上次的选择')
assert(tagInsightsSource.includes('formatSydneyIsoDate()'), '「今天」按悉尼时间算')
// 默认区间和快捷项都到昨天为止（今天的销量还没统计完），两处用同一个算法；起始日从截止日往回推
assert(tagDisplaySource.includes('const to = shiftIsoDays(today, -1)') && tagDisplaySource.includes('return { from: shiftIsoDays(shiftIsoMonths(to, -months), 1), to }') && tagModeControl.includes('recentMonthsRange(today, months)'), '销量区间默认和快捷项都截止到前一天，不含今天')
// 供货状态和销量分两个请求：销量查的统计表营业时段每半小时整天重写一次，赶上了要等；供货状态（红 / 黄底色）不能跟着等
assert(tagInsightsSource.includes("load({ productCodes: (settledStatusKey ?? '').split('\\n'), salesFrom: null, salesTo: null }, signal)"), '取供货状态的请求不带区间：不查销量，不受统计表刷新拖累')
assert(tagInsightsSource.includes("const wantSales = mode === 'sales' || showRanks") && tagInsightsSource.includes('const salesKey = codesKey && wantSales ? `${range.from}~${range.to}\\n${codesKey}` : null'), '价签显示价格、销量排名也关着时不查销量')
assert(tagInsightsSource.includes('resolveInsightLookup(statusRequest.data, lastStatus, null).status') && tagInsightsSource.includes('indexInsights(salesRequest.data, range).sales'), '销量只在回来的区间正好是所选区间时才算数；这次没取到供货状态时，底色沿用上一次取到的')
assert(tagInsightsSource.includes('loading: salesLoading,') && tagInsightsSource.includes('failed: statusFailed || salesFailed,') && tagInsightsSource.includes('salesFailed,'), '价签上的「…」只跟销量请求走；哪一个没取到都给重试，并说明没取到的是不是销量')
// 接线：设计器只算一份（保活隐藏时不取），工具栏、主画布、右栏、全屏看图共用
assert(workspace.includes('const tagInsights = useTagInsights(doc.items, active)'), '价签数据在设计器里只算一份，页签隐藏时不取')
assert(workspace.split('tagInsights={tagInsights}').length - 1 === 3 && workspace.includes('tagDisplays={tagInsights.displays}'), '工具栏、右栏、全屏看图共用同一份；主画布接上价签显示')
assert(/useOnReturn\(active, \(\) => \{[\s\S]{0,160}tagInsights\.reload\(\)/.test(workspace), '切回页签时重新取状态和销量（商品可能刚在仓库那边下架）')
assert(designerToolbar.includes('<TagModeControl insights={tagInsights} onModeChange={props.onTagModeChange} />'), '工具栏有价签内容切换')
assert(fullscreenView.includes('<TagModeControl') && fullscreenView.includes('tagDisplays={tagInsights.displays}'), '全屏看图同样能切换、同样显示')
assert(workspace.includes("if (mode === 'sales') setShowTags(true)") && fullscreenView.includes("if (mode === 'sales') setShowTags(true)"), '切到销量时价签关着就顺手打开')
// 区间：不能清空、不能选到今天以后（默认只到昨天，今天可以手动选）、最长 3 年，带近几个月的快捷项；没取到可以重试
assert(tagModeControl.includes('<DatePicker.RangePicker') && tagModeControl.includes('allowClear={false}') && tagModeControl.includes('SALES_RANGE_PRESET_MONTHS.map('), '销量区间用日期范围选择，带快捷项，不能清空')
assert(tagModeControl.includes('const lastDay = dayjs(today)') && tagModeControl.includes("date.isAfter(lastDay, 'day')") && tagModeControl.includes('>= MAX_SALES_RANGE_DAYS'), '区间不能选到今天以后（今天仍可手动选），最长 3 年')
assert(tagModeControl.includes('onClick={insights.reload}') && tagModeControl.includes("t('planogram.designer.tag.salesFailed')") && tagModeControl.includes("t('planogram.designer.tag.statusFailed')"), '没取到时说明并可以重试')
// 全屏看图：日期弹层开着时 Esc 只关弹层。弹层自己不拦 Esc，所以要在捕获阶段先看
assert(fullscreenView.includes("window.addEventListener('keydown', onKey, true)") && fullscreenView.includes("event.key === 'Escape' && !pickerOpen.current"), '全屏看图里日期弹层开着时，Esc 不退出看图')
// 底色不是唯一的表达方式：图例、悬浮提示 / 读屏名称、大图卡片和右栏的文字标签
assert(workspace.includes('<TagToneLegend />') && fullscreenView.includes('tagInsights.hasTone ? <TagToneLegend /> : null'), '设计器图例栏一直有价签底色图例；全屏看图只在有下架 / 断货商品时显示')
assert(canvas.includes('const title = baseTitle && tagNote ? `${baseTitle} | ${tagNote}` : baseTitle'), '状态和销量写进商品的悬浮提示 / 读屏名称')
assert(fullscreenView.includes('<TagToneBadge tone={tone} />') && inspector.includes('<TagToneBadge tone={tone} />'), '大图卡片和右栏选中项用文字标出下架 / 断货')
// 历史版本预览和 PDF 保持原样：它们是当时发布的内容 / 给店里照着摆的图，不随现在的库存状态和销量变
assert(!/tagDisplays|tagInsights|TagModeControl|salesRanks|SalesRank/.test(versionPreview + printPages + pdfLogic + exportModal), '历史版本预览和 PDF 导出不带销量、底色和销量排名')
const tagMessages = (language: 'zh' | 'en') =>
  (JSON.parse(read(`${directory}/planogramMessages.${language}.json`)) as { planogram: { designer: { tag: Record<string, string> } } }).planogram.designer.tag
assert(tagMessages('zh').delisted === '下架' && tagMessages('zh').outOfStock === '断货' && tagMessages('zh').sales === '销量' && tagMessages('zh').price === '价格', '中文用词：下架 / 断货 / 销量 / 价格')
assert(!/[㐀-鿿]/.test(JSON.stringify(tagMessages('en'))), '英文文案里没有中文')

// ---------------------------------------------------------------------------
// 销量排名徽章：商品在本方案里按销量排名，销量排在前 10% / 20% / 30% 的标 TOP 10% / TOP 20% / TOP 30%，三档三种颜色
// ---------------------------------------------------------------------------
// 分档、颜色、怎么排都在纯逻辑里；画布、图例、右栏的小标签用同一组颜色，别处不另写
assert(tagDisplaySource.includes('export const SALES_RANK_TIERS: readonly SalesRankTier[] = [10, 20, 30]') && tagDisplaySource.includes('export function buildSalesRanks('), '销量排名三档：前 10%、前 20%、前 30%；怎么排是纯逻辑')
// 档位是百分比不是名次：排在前面的商品不到全部商品的 10% / 20% / 30%。用整数比较，不拿商品数去乘 0.1（浮点会多取一名）
assert(tagDisplaySource.includes('SALES_RANK_TIERS.find((tier) => (rank - 1) * 100 < total * tier)'), '按百分比分档，整数比较')
assert(tagDisplaySource.includes('const total = unique.size') && tagDisplaySource.includes('salesRankTierOf(rank, total)'), '百分比的底数是方案里用到的全部商品（去重），没卖出过的也算在内')
assert(tagDisplaySource.includes("10: { fill: '#722ed1'") && tagDisplaySource.includes("20: { fill: '#007a85'") && tagDisplaySource.includes("30: { fill: '#5b7a00'"), '三档三种颜色：紫、青、橄榄绿')
for (const [name, source] of [['画布', canvas], ['价签控件', tagModeControl], ['全屏看图', fullscreenView], ['右栏', inspector], ['设计器', workspace], ['设计器样式', designerCss]] as const) {
  assert(!/#722ed1|#007a85|#5b7a00/i.test(source), `${name}里不另写销量排名的颜色，统一取 SALES_RANK_COLORS`)
}
assert(canvas.includes('SALES_RANK_COLORS[rankTier]') && tagModeControl.includes('SALES_RANK_COLORS[tier].fill') && tagModeControl.includes('SALES_RANK_COLORS[rank.tier]'), '画布、图例、小标签用同一组颜色')
assert(canvas.includes('salesRankLabel(rankTier)') && tagModeControl.split('salesRankLabel(').length - 1 === 2 && fullscreenView.includes('salesRankLabel(rank.tier)'), '徽章上的字（TOP 10% / 20% / 30%）只在一处拼')
assert(tagDisplaySource.includes('return `TOP ${tier}%`') && canvas.includes('`${rankTier}%`'), '徽章上的字带百分号（地方窄时写「10%」）：光写数字会被当成第几名')
// 状态：每次打开设计器都显示销量排名，不记忆；排名在方案里用到的全部商品之间排
assert(tagInsightsSource.includes('const [showRanks, setShowRanks] = useState(true)'), '销量排名默认显示（不记忆上次的选择，见上面对 localStorage 的断言）')
assert(tagInsightsSource.includes("showRanks ? buildSalesRanks(codes, sales, (rank, tier, total) => t('planogram.designer.tag.rankNote', { rank, top: tier, total })) : EMPTY_SALES_RANKS"), '排名按方案里的全部商品和所选区间的销量算；关掉就一个都不标')
// 开关和统计区间：和价格 / 销量切换放在一组，开着销量排名时也要能选区间
assert(tagModeControl.includes('<Checkbox checked={showRanks} onChange={(event) => insights.setShowRanks(event.target.checked)}>') && tagModeControl.includes("t('planogram.designer.tag.ranksTip')"), '工具栏和全屏看图都有销量排名开关，并说明怎么排')
assert(tagModeControl.includes("const usesSales = mode === 'sales' || showRanks") && tagModeControl.includes('{usesSales ? ('), '价签显示销量或开着销量排名时都显示统计区间')
// 接线：主画布和全屏看图画徽章；徽章贴在包装左上角，打印不画，不挡指针
assert(workspace.includes('salesRanks={tagInsights.ranks}') && fullscreenView.includes('salesRanks={tagInsights.ranks}'), '主画布和全屏看图都画销量排名徽章')
assert(canvas.includes('const rankColor = rankTier !== null && !print ? SALES_RANK_COLORS[rankTier] : null') && canvas.includes('<g pointerEvents="none" data-rank-tier={rankTier}>'), '打印不画徽章；徽章不挡点击和拖动')
assert(canvas.includes('rankTier={rank?.tier}') && !/rank=\{rank\}|salesRank=\{/.test(canvas), '传给商品图形的是档位这个数字，不是对象（否则 memo 比较每次都不相等，整板重画）')
// 颜色不是唯一的表达方式：图例、悬浮提示 / 读屏名称、右栏和大图卡片里的文字
assert(canvas.includes("tagNote={rank ? [tag?.note, rank.note].filter(Boolean).join(' | ') : tag?.note}"), '名次写进商品的悬浮提示 / 读屏名称')
assert(workspace.includes('{tagInsights.showRanks ? <SalesRankLegend /> : null}') && fullscreenView.includes('{tagInsights.ranks.size > 0 ? <SalesRankLegend /> : null}'), '开着销量排名时图例栏说明三种颜色；全屏看图只在有徽章时显示')
assert(inspector.includes('<SalesRankBadge rank={rank} />') && inspector.includes("t('planogram.designer.tag.rankPlace', { rank: rank.rank, total: rank.total })") && fullscreenView.includes("t('planogram.designer.tag.rankPlace', { rank: rank.rank, total: rank.total })"), '右栏选中项和大图卡片写出第几名、一共几个商品')
assert(designerCss.includes('.planogram-designer-rank-badge {'), '右栏的排名小标签有样式')
for (const language of ['zh', 'en'] as const) {
  const messages = tagMessages(language)
  for (const key of ['rankNote', 'rankPlace', 'rankTier', 'ranks', 'ranksTip']) assert(Boolean(messages[key]), `${language} 文案缺 planogram.designer.tag.${key}`)
  assert(messages.rankNote.includes('{{rank}}') && messages.rankNote.includes('{{total}}') && messages.rankPlace.includes('{{rank}}') && messages.rankPlace.includes('{{total}}'), `${language} 排名文案带名次和商品数`)
  assert(messages.rankNote.includes('{{top}}%') && messages.rankTier.includes('{{top}}%') && !/\{\{from\}\}|\{\{to\}\}/.test(messages.rankTier), `${language} 档位写成百分比，不写第几名到第几名`)
  assert(['TOP 10%', 'TOP 20%', 'TOP 30%'].every((label) => messages.ranksTip.includes(label)), `${language} 开关的说明写明三档各是前百分之几`)
}
assert(tagMessages('zh').ranks === '销量排名' && tagMessages('zh').rankNote === '本方案 {{total}} 个商品里销量第 {{rank}} 名（前 {{top}}%）', '中文用词：销量排名 / 本方案 N 个商品里销量第 X 名（前 10%）')

// 全局契约（noAutomaticReload）会扫描 pages 下所有文件里的该字面量，所以这里拆开拼接。
for (const source of [...allSources, css, imageCss]) {
  assert(!source.includes(['window', 'location', 'reload'].join('.')), '页面不得自动 hard reload')
}

// 样式：窄屏与减少动画偏好；预览有主题之外的固定色，但交互元素不自绘焦点
assert(css.includes('@media (max-width: 767px)') && css.includes('prefers-reduced-motion'), '必须有窄屏与减少动画处理')
assert(!/outline\s*:\s*(none|0)/.test(css), '不能去掉焦点轮廓')

console.log('sourceContract.test: ok')
