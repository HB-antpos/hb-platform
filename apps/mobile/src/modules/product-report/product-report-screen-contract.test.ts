import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const directory = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(directory, "product-report-screen.tsx"), "utf8");
const hubSource = readFileSync(join(directory, "../reports/reports-hub-screen.tsx"), "utf8");
const cardPartsSource = readFileSync(join(directory, "product-report-card-parts.tsx"), "utf8");
const formatSource = readFileSync(join(directory, "product-report-format.ts"), "utf8");
const rowsSource = readFileSync(join(directory, "product-report-rows.tsx"), "utf8");
const tableSource = readFileSync(join(directory, "supplier-report-table.tsx"), "utf8");
const sheetSource = readFileSync(join(directory, "supplier-detail-sheet.tsx"), "utf8");

assert.match(
  source,
  /getCashierEnabledStoreCodes\(storeOptionsQuery\.data \?\? \[\]\)/,
  "商品报告必须以 Store.IsActive 分店选项生成同一份收银启用白名单",
);
assert.match(
  source,
  /getCashierScopedBranchSelection\(cashierEnabledStoreCodes, selectedStoreCodes\)/,
  "商品报告的分店多选必须受收银启用白名单约束",
);
assert.equal(
  (source.match(/buildProductReportDateQuery\(activeRange, cashierEnabledStoreCodes, holidayRule\)/g) ?? []).length,
  3,
  "三表联动的全店数据、商品分店下钻及完整快照都必须显式限定在全部收银启用分店（供应商弹窗的全店范围由 allBranchQueryParams 传入）",
);
assert.match(
  source,
  /storeOptionsQuery\.isSuccess[\s\S]*?branchCodes\.length > 0[\s\S]*?enabled: Boolean\(queryParams\)/,
  "白名单未完成、为空或单店选择已失效时不得执行商品报告主查询",
);
assert.match(
  source,
  /const cashierStoreScopeVersion = storeOptionsQuery\.dataUpdatedAt;/,
  "商品报告必须以白名单权威回读时间作为查询 revision",
);
assert.equal(
  (source.match(/cashierStoreScopeVersion/g) ?? []).length >= 7,
  true,
  "白名单 revision 必须覆盖变量定义、三个主查询和两个分店下钻查询",
);
assert.match(
  source,
  /const mainReportStatisticsPending =\s*storeOptionsQuery\.isFetching/,
  "白名单后台重验期间必须隐藏商品报告旧缓存",
);

function assertSourceOrder(scope: string, markers: string[], message: string) {
  let previousIndex = -1;
  markers.forEach((marker) => {
    const markerIndex = scope.indexOf(marker, previousIndex + 1);
    assert.ok(markerIndex > previousIndex, `${message}：${marker}`);
    previousIndex = markerIndex;
  });
}

// 分店选择必须使用全站共用的 StorePickerModal，不得再在页面里自写一份弹层。
const sharedPickerSource = readFileSync(join(directory, "../../components/ui/StorePickerModal.tsx"), "utf8");
const pickerStart = source.indexOf("<StorePickerModal");
const pickerEnd = source.indexOf("/>", pickerStart);

assert.ok(pickerStart >= 0, "商品报告必须保留分店选择弹层");
assert.ok(pickerEnd > pickerStart, "必须能够隔离分店选择弹层源码");
assert.doesNotMatch(source, /function StorePickerModal\(/, "商品报告不得自写分店选择弹层，必须复用共用组件");
assert.match(source, /import \{ StorePickerModal \} from "@\/components\/ui\/StorePickerModal"/);

assert.match(
  hubSource,
  /if \(value !== "revenue" && value !== "product"\) return;[\s\S]*?if \(value === tab\) return;[\s\S]*?markReportNavigationStart\(value\);[\s\S]*?setTab\(value\)/,
  "商品页签只有确实切换时才记录商品报告点击起点",
);
assert.match(
  hubSource,
  /const \[focusNavigationActionId, setFocusNavigationActionId\] = useState<number \| null>\(null\);[\s\S]*?<ProductReportScreen[\s\S]*?reportNavigationActionId=\{focusNavigationActionId\}/,
  "Hub 必须把当前焦点 actionId 显式传给活动商品屏",
);
assert.match(
  source,
  /productLoadTimer\.start\(cacheState, "product"\)/,
  "商品首次查询必须继承商品导航起点",
);
assert.match(
  source,
  /reportNavigationActionId\?: number \| null;[\s\S]*?reportNavigationActionId = null/,
  "商品屏必须接收当前焦点 actionId",
);
assert.match(
  source,
  /if \(reportNavigationActionId === null\) return;[\s\S]*?if \(dateRangeValid && storeOptionsQuery\.isPending\) return;[\s\S]*?!dateRangeValid[\s\S]*?storeOptionsQuery\.isError[\s\S]*?storeOptionsQuery\.isSuccess && cashierEnabledStoreCodes\.length === 0[\s\S]*?discardReportNavigationStart\("product", reportNavigationActionId\)/,
  "商品报告只在日期无效或白名单已失败、已确认为空时清理 marker，白名单加载中不得提前清理",
);
assert.match(
  source,
  /storeOptionsQuery\.isFetching[\s\S]*?!storeOptionsQuery\.isSuccess[\s\S]*?selectedStoreCodes\.length === 0[\s\S]*?branchCodes\.length > 0[\s\S]*?normalizeStoreSelection\(selectedStoreCodes, cashierEnabledStoreCodes\)[\s\S]*?setSelectedStoreCodes\(\[\]\)[\s\S]*?setDrilldown\(null\)/,
  "多选里部分分店失效时只剔除失效分店；全部失效时必须先阻断请求，再清除选择和下钻",
);
assert.equal(
  (source.match(/void storeOptionsQuery\.refetch\(\);/g) ?? []).length >= 3,
  true,
  "刷新、错误重试和未完成重试都必须先重验收银启用白名单",
);
assert.doesNotMatch(
  source,
  /totalRevenueQuery\.refetch\(\)|supplierQuery\.refetch\(\)|productQuery\.refetch\(\)/,
  "白名单重验与业务请求不得并发；成功回读后必须由 scope revision 自动触发业务查询",
);
assert.match(
  source,
  /storeOptionsQuery\.isSuccess && cashierEnabledStoreCodes\.length === 0[\s\S]*?reports\.states\.noCashierEnabledStores/,
  "零启用收银分店必须显示明确空态",
);

const pickerSource = source.slice(pickerStart, pickerEnd);

assert.match(pickerSource, /presentation="sheet"/, "与其他页面一致，分店选择使用底部抽屉");
assert.match(pickerSource, /includeAllOption/, "必须保留「全部分店」选项");
assert.match(pickerSource, /allLabel=\{t\("productReport\.filters\.allStores"\)\}/);
assert.match(pickerSource, /title=\{t\("labels\.selectStore"\)/, "弹层必须有「选择门店」标题");
assert.match(pickerSource, /cancelLabel=\{t\("actions\.cancel"\)\}/, "弹层必须有取消按钮");
assert.match(pickerSource, /stores=\{pickerStores\}/);
assert.match(
  pickerSource,
  /multiple=\{\{[\s\S]*?selectedStoreCodes,[\s\S]*?confirmLabel: t\("actions\.confirm"\)[\s\S]*?onApply: applyStore/,
  "分店多选：「全部分店」与所选分店都经确认后走 applyStore",
);
assert.doesNotMatch(pickerSource, /onSelectStore=/, "多选模式不得再走单选回调");
assert.match(
  source,
  /const applyStore = \(storeCodes: readonly string\[\]\) => \{[\s\S]*?normalizeStoreSelection\(storeCodes, cashierEnabledStoreCodes\)/,
  "写回所选分店前必须收敛到白名单（选满即全部分店）",
);
assert.match(
  source,
  /toggleLinkedBranch = \(branchCode: string\) => \{[\s\S]*?toggleStoreSelection\(selectedStoreCodes, branchCode\)/,
  "分店表整行点按在所选分店里加入或移出",
);
// 共用弹窗的多选模式：点选只改草稿，确认才回传；不传 multiple 时仍是原来的单选行为。
assert.match(sharedPickerSource, /if \(visible && multiple\) setDraftCodes\(\[\.\.\.multiple\.selectedStoreCodes\]\)/, "每次打开从已选值重建草稿");
assert.match(sharedPickerSource, /onPress=\{\(\) => multiple\.onApply\(draftCodes\)\}/, "只有确认按钮回传草稿");
assert.match(sharedPickerSource, /onPress=\{\(\) => void onSelectStore\?\.\(store\)\}/, "单选模式保持点选即回传");
// 排序、限高滚动由共用组件负责：分店按名字排序，列表限高可滚动。
assert.match(sharedPickerSource, /sortStoresByName\(stores\)/, "分店选项必须按分店名字排序");
assert.match(sharedPickerSource, /<ScrollView[\s\S]*?nestedScrollEnabled[\s\S]*?showsVerticalScrollIndicator/);

assert.match(formatSource, /export function formatNullableMoney\(value: number \| null\)/);
assert.match(formatSource, /export function formatGrossMarginRate\([\s\S]*?costStatus: ProductReportCostStatus[\s\S]*?costPendingLabel: string/);
assert.match(formatSource, /\(value \* 100\)\.toFixed\(1\)/, "毛利率 0.4 必须显示为 40.0%，不能显示成 0.4%");
assert.match(source, /product-report-format"/, "主页面必须使用共享格式化函数，不得再各写一份");
assert.match(sheetSource, /product-report-rows"/, "供应商弹窗必须使用与主页面同一套商品卡与分店行");
assert.match(source, /productReport\.states\.costPending/);
assert.match(rowsSource, /styles\.rowNumberColumn/);
assert.match(
  source,
  /getVisibleSupplierRows\(sortedSupplierRows, selectedSupplierCodes\)[\s\S]*?getPageRows\(visibleSupplierRows, supplierPage, supplierPageSize\)[\s\S]*?supplierPageRows\.map\(\(\{ row, rank \}\) => buildSupplierTableRow\(\{\s*item: row,\s*rowNumber: rank,/,
  "供应商表先按全部供应商排出名次，再筛所选供应商、最后分页；序号始终是全部供应商里的名次",
);
assert.match(
  source,
  /const supplierSubtotal = supplierRows\.reduce\(/,
  "占比分母按全部供应商合计，筛选供应商后占比不得变成只在所选供应商之间分摊",
);
assert.match(
  source,
  /rowNumber: \(displayedProductPage - 1\) \* displayedProductPageSize \+ index \+ 1/,
  "明细行号按表里实际显示的那一页计算，局部过渡期间不能把旧行标成新页码",
);
assert.match(source, /grossProfit/);
assert.match(source, /grossMarginRate/);
assert.match(source, /costStatus/);
assert.match(source, /compareCostStatus/);
assert.match(source, /reports\.metrics\.current[\s\S]*?productReport\.metrics\.compare/, "双行数值必须明确标注本期与同期");
assert.match(rowsSource, /accessibilityRole="button"[\s\S]*?productReport\.drilldown\.product/, "商品行必须明确提供可点击的分店下钻入口");
assert.match(source, /new ReportLoadPerformanceTimer\(\)/, "商品报告必须计量首数据耗时");
assert.match(
  source,
  /totalRevenueQuery\.data\?\.isComplete === true[\s\S]*?supplierQuery\.data\?\.isComplete === true[\s\S]*?productQuery\.data\?\.isComplete === true/,
  "商品报告必须等待总额、供应商和商品三块 Fresh 数据后再标记归一化完成",
);
assert.match(
  source,
  /getProductReportCacheVersionState\(\[[\s\S]*?totalRevenueQuery\.data[\s\S]*?supplierQuery\.data[\s\S]*?productQuery\.data[\s\S]*?\]\)/,
  "商品报告必须比较三块并发结果的 cacheVersion",
);
assert.match(
  source,
  /getProductReportCacheVersionSyncDecision\([\s\S]*?decision !== "refetch"[\s\S]*?refetchMainReport\(\)/,
  "版本不一致时必须受控地协调重取三块数据",
);
assert.match(
  source,
  /const refetchMainReport = useCallback\(\(\) => Promise\.all\(\[[\s\S]*?totalRevenueQueryKey[\s\S]*?supplierQueryKey[\s\S]*?productQueryKey/,
  "cacheVersion 协调重取必须覆盖总额、供应商和商品三条精确查询",
);
assert.match(
  source,
  /mainReportCacheVersionState === "mismatch"[\s\S]*?mainReportVersionSyncExhausted[\s\S]*?mainReportStatisticsIncomplete/,
  "版本不一致期间不得展示混合批次，重试耗尽后必须进入未完成态",
);
assert.match(
  source,
  /mainReportStatisticsPending[\s\S]*?mainReportCacheVersionMismatch[\s\S]*?mainReportQueriesFetching/,
  "版本不一致的协调请求在途时必须继续隐藏旧混合批次",
);
const totalRevenueStateStart = source.indexOf("const totalRevenueStatisticsPending =");
const productQueryStart = source.indexOf("const productQuery =", totalRevenueStateStart);
const mainReportPendingStart = source.indexOf("const mainReportStatisticsPending =", productQueryStart);
const mainReportIncompleteStart = source.indexOf("const mainReportStatisticsIncomplete =", mainReportPendingStart);
const productRowStart = source.indexOf("const renderProductRow =");
const reportContentStart = source.indexOf("{!dateRangeValid ? (\n          <View style={styles.stateBox}>", productRowStart);
assert.ok(totalRevenueStateStart >= 0 && productQueryStart > totalRevenueStateStart, "必须定义总额统计状态");
assert.ok(
  mainReportPendingStart > productQueryStart && mainReportIncompleteStart > mainReportPendingStart,
  "必须能够隔离主报表全页 Loading 判定",
);
assert.ok(productRowStart >= 0 && reportContentStart > productRowStart, "必须能定位报告内容根分支");
const totalRevenueStateSource = source.slice(totalRevenueStateStart, productQueryStart);
const mainReportPendingSource = source.slice(mainReportPendingStart, mainReportIncompleteStart);
const productRowSource = source.slice(productRowStart, reportContentStart);
assert.match(
  totalRevenueStateSource,
  /!totalRevenueQuery\.data\.isComplete[\s\S]*?!totalRevenueQuery\.data\.pollingExhausted/,
  "总额统计在有界轮询中必须明确处于加载态",
);
assert.match(
  totalRevenueStateSource,
  /const totalRevenueStatisticsIncomplete[\s\S]*?!totalRevenueQuery\.data\.isComplete[\s\S]*?totalRevenueQuery\.data\.pollingExhausted/,
  "有界轮询耗尽的部分总额必须明确为未完成状态",
);
assert.match(
  source.slice(reportContentStart),
  /mainReportStatisticsPending && !mainReportHasDisplay \? \([\s\S]*?<LoadingState label=\{t\("reports\.states\.refreshingStatistics"\)\}/,
  "首次无可展示的完整结果时，供应商或商品主表处于非 Fresh 追数必须停在 Loading",
);
assert.match(
  source.slice(reportContentStart),
  /mainReportRequestError && !mainReportHasDisplay \? \([\s\S]*?<ErrorState[\s\S]*?resetMainReportVersionSync\(\);[\s\S]*?void storeOptionsQuery\.refetch\(\);/,
  "首次无可展示的完整结果时，任一首屏请求失败才显示统一重试",
);
assert.match(
  source.slice(reportContentStart),
  /mainReportStatisticsIncomplete && !mainReportHasDisplay \? \([\s\S]*?<ErrorState[\s\S]*?reports\.states\.statisticsIncomplete[\s\S]*?resetMainReportVersionSync\(\);[\s\S]*?void storeOptionsQuery\.refetch\(\);/,
  "首次无可展示的完整结果时，主表轮询耗尽才显示重试",
);
assert.match(
  source.slice(reportContentStart),
  /mainReportStatisticsIncomplete && !mainReportHasDisplay \? \([\s\S]*?<ErrorState[\s\S]*?mainReportStatisticsFailed[\s\S]*?reports\.states\.statisticsFailed[\s\S]*?reports\.states\.statisticsIncomplete/,
  "后端明确返回统计更新失败时，要显示失败文案而不是「补算尚未完成，请重试」",
);
assert.match(
  source,
  /const mainReportStatisticsFailed =[\s\S]*?totalRevenueQuery\.data\?\.statisticStatus === "Failed"[\s\S]*?supplierQuery\.data\?\.statisticStatus === "Failed"[\s\S]*?productQuery\.data\?\.statisticStatus === "Failed"/,
  "失败判定要覆盖总额、供应商排行、商品明细等主表请求",
);
assert.match(
  source,
  /const mainReportHasDisplay = mainReportHasSnapshot \|\| linkedTransition !== null;/,
  "只有同条件快照或同一份报告内的联动过渡才算可展示结果",
);
assert.match(
  source,
  /const linkedTransitionStaleness = !mainReportCurrentComplete[\s\S]*?!mainReportHasSnapshot[\s\S]*?reportScopeValid[\s\S]*?getLinkedTransitionStaleness\(lastDisplayedMainReport\.context, requestedDisplayContext\)/,
  "联动过渡只在没有同条件快照、权限范围有效时沿用上一次完整展示",
);
assert.match(
  source,
  /displayedMainReport\?\.supplier\.data \?\? \[\][\s\S]*?displayedMainReport\?\.product\.data\.rows \?\? \[\]/,
  "主表业务行必须来自同条件完整快照，不能把根级空 data 当业务空结果",
);
assert.match(
  source,
  /isDrilldownLoading[\s\S]*?\.data\.isComplete[\s\S]*?isDrilldownStatisticsIncomplete[\s\S]*?\.data\.pollingExhausted/,
  "商品下钻必须识别非 Fresh 追数与耗尽状态",
);
assert.match(
  source,
  /productRows=\{displayedProductBranchRows\}/,
  "商品下钻行数据必须来自同条件完整快照，非 Fresh 不得渲染为空业务表",
);
assert.doesNotMatch(
  productRowSource,
  /totalRevenueStatisticsPending|totalRevenueStatisticsIncomplete/,
  "总额统计状态不得侵入商品图片或行级渲染",
);
assert.match(
  source,
  /queryFn: async \(\{ signal \}\) => \{[\s\S]*?fetchProductReportTotalRevenue\(allBranchQueryParams!, \{ signal \}\)/,
  "商品页总营业额固定按全部授权分店请求（所选分店在前端切片），并透传 React Query 取消信号",
);
assert.match(
  source,
  /import \{[^}]*keepPreviousData[^}]*\} from "@tanstack\/react-query"/,
  "商品分页、搜索或供应商筛选切换 query key 时必须保留上一份商品上下文",
);
assert.match(
  source,
  /const productQuery = useQuery\(\{[\s\S]*?placeholderData: keepPreviousData[\s\S]*?\}\);/,
  "page1 切换 page2 时商品查询必须使用上一页快照作占位，不能触发全页冷加载",
);
assert.match(
  source,
  /const productSectionLoading =[\s\S]*?productQuery\.isPlaceholderData[\s\S]*?productSectionLoading \? \([\s\S]*?<LoadingState label=\{t\("productReport\.states\.loading"\)\}/,
  "商品 query key 切换只能在商品区域显示局部加载",
);
assert.match(
  source,
  /productSectionLoading \? \([\s\S]*?styles\.productSummaryLoading[\s\S]*?productReport\.states\.loading[\s\S]*?\) : \([\s\S]*?<ProductPageSummaryCard/,
  "placeholder 期间商品汇总卡必须显示局部 loading，不能把旧行按新页码、筛选或搜索语境重新标注",
);
assert.doesNotMatch(
  mainReportPendingSource,
  /isPlaceholderData/,
  "上一页商品占位数据不得让汇总卡和供应商表进入全页 Loading",
);
assert.match(
  mainReportPendingSource,
  /productQuery\.isLoading/,
  "没有上一页占位数据的首次冷加载仍必须使用全页 Loading 门禁",
);
assert.match(
  source,
  /queryFn: async \(\{ signal \}\) => \{[\s\S]*?fetchSupplierReportRows\(kind, queryParams!, 1000, \{ signal \}\)/,
  "供应商首屏请求必须接收并透传 React Query 取消信号",
);
assert.match(
  source,
  /fetchProductReportProductRows\([\s\S]*?productSearch,[\s\S]*?\{ signal \},[\s\S]*?\)/,
  "商品首屏请求必须接收并透传 React Query 取消信号",
);
assert.match(
  sheetSource,
  /fetchSupplierBranchBreakdown\(kind, queryParams!, supplierCodes, \{ signal \}\)/,
  "供应商弹窗的分店数据请求必须接收并透传 React Query 取消信号",
);
assert.match(
  sheetSource,
  /fetchProductReportProductRows\([\s\S]*?\{ signal \},[\s\S]*?\)[\s\S]*?fetchProductBranchBreakdown\(queryParams!, activeProduct!\.productCode, \{ signal \}\)/,
  "供应商弹窗的商品明细与商品分店请求必须透传取消信号",
);
assert.match(
  source,
  /fetchProductBranchBreakdown\([\s\S]*?product\.productCode,[\s\S]*?\{ signal \},[\s\S]*?\)/,
  "商品下钻请求必须接收并透传 React Query 取消信号",
);
assert.match(source, /recordReportLoadPerformance\("product", measurement\)/, "商品报告必须记录 2 秒预算结果");
assert.match(
  source,
  /recordReportLoadPerformance\("product-branches", measurement\)/,
  "商品分店下钻必须记录首行可见耗时",
);
assert.match(
  source,
  /onFirstDataVisibilityChange=\{updateDrilldownFirstDataVisibility\}/,
  "分店下钻弹窗必须把第一条业务行可见事件回传给计时器",
);
assert.match(
  source,
  /InteractionManager\.runAfterInteractions[\s\S]*?firstRowRef\.current\?\.measureInWindow/,
  "分店下钻必须等弹窗动画结束并复测第一行与真实视口的交集",
);
assert.match(
  source,
  /const isSameDrilldownQuery = drilldownLoadQueryKeyRef\.current === queryKey;[\s\S]*?restorePhysicalState: isSameDrilldownQuery[\s\S]*?firstRowVisible: drilldownPhysicalRowVisibleRef\.current[\s\S]*?presentationReady: drilldownPhysicalPresentationReadyRef\.current/,
  "同 key 重试必须从独立物理 refs 恢复首行可见与弹窗展示状态",
);
assert.match(
  source,
  /hasUsableSuccessfulReportCache\(\s*queryClient\.getQueryState\(totalRevenueQueryKey\)\?\.status[\s\S]*?hasUsableSuccessfulReportCache\(\s*queryClient\.getQueryState\(supplierQueryKey\)\?\.status[\s\S]*?hasUsableSuccessfulReportCache\(\s*queryClient\.getQueryState\(productQueryKey\)\?\.status/,
  "商品主报表三个缓存都必须处于 success 状态才能按 warm 预算统计",
);
assert.match(
  source,
  /hasUsableSuccessfulReportCache\([\s\S]*?queryClient\.getQueryState\(productBranchQueryKey\)\?\.status[\s\S]*?cachedProductBranches/,
  "商品下钻必须排除 error 缓存的 warm 分类",
);
assert.match(
  source,
  /drilldownPhysicalPresentationReadyRef\.current = true;[\s\S]*?drilldownPhysicalRowVisibleRef\.current = visible/,
  "商品下钻必须独立保存当前物理展示与可见状态",
);
assert.match(
  source,
  /const hasBusinessRows =[\s\S]*?supplierQuery\.data\?\.data\.length[\s\S]*?productQuery\.data\?\.data\.rows\.length[\s\S]*?productLoadTimer\.cancel\(\)/,
  "完整空商品与供应商结果必须取消 first-data 样本",
);
assert.doesNotMatch(
  source,
  /productSummaryRef/,
  "汇总卡可见不代表真实业务行可见，不能用于完成 report_first_data",
);
assert.match(
  source,
  /const firstSupplierReportRowRef = useRef<View>\(null\);[\s\S]*?const firstProductReportRowRef = useRef<View>\(null\);/,
  "商品主报表必须分别追踪第一条供应商行和第一条商品行",
);
assert.match(
  source,
  /\[firstSupplierReportRowRef, firstProductReportRowRef\]\.forEach\(\(rowRef\) => \{[\s\S]*?rowRef\.current\?\.measureInWindow[\s\S]*?x >= width[\s\S]*?x \+ measuredWidth <= 0[\s\S]*?y >= height[\s\S]*?y \+ measuredHeight <= 0[\s\S]*?firstProductReportDataVisibleRef\.current = true;[\s\S]*?completeProductLoad\(\)/,
  "汇总卡已可见但明细行仍在屏外时不得完成，只有真实供应商或商品行与视口相交后才能完成",
);
assert.match(
  source,
  /<SupplierReportTable[\s\S]*?firstRowRef=\{firstSupplierReportRowRef\}[\s\S]*?onFirstRowLayout=\{scheduleProductDataVisibilityCheck\}/,
  "第一条供应商业务行布局或进入视口后必须触发真实可见性复测",
);
assert.match(
  tableSource,
  /ref=\{index === 0 \? firstRowRef : undefined\}[\s\S]*?onLayout=\{index === 0 \? onFirstRowLayout : undefined\}/,
  "供应商表必须把第一行（固定列里的行）暴露给首数据可见性计时",
);
assert.match(
  source,
  /productRows\.map\(\(item, index\) => \([\s\S]*?ref=\{index === 0 \? firstProductReportRowRef : undefined\}[\s\S]*?onLayout=\{index === 0 \? scheduleProductDataVisibilityCheck : undefined\}/,
  "第一条商品业务行布局或进入视口后必须触发真实可见性复测",
);
assert.match(
  source,
  /const markProductDataVisible = useCallback\(\(\) => \{\s*if \(!productLoadActiveRef\.current\) return;/,
  "性能会话结束后滚动不得继续跨桥测量汇总卡",
);
assert.match(source, /onScroll=\{markProductDataVisible\}/, "滚动后必须重新核对首数据是否真实进入视口");
assert.doesNotMatch(source, /firstProductReportRowLaidOutRef/, "性能计时不得继续使用仅布局未可见的旧标记");
assert.match(source, /productReport\.sections\.pageSummary/, "商品页必须在明细前展示本页营业额、毛利额和毛利率汇总");
assert.match(rowsSource, /rowNumberColumn:\s*\{\s*width: 24,/, "分店下钻的名次徽标列固定 24pt，不挤占名称与金额");
assert.match(rowsSource, /productImageColumn:\s*\{\s*width: 62,\s*height: 62,/, "商品卡左侧图片固定 62×62，名次角标叠在图片左上角");
assert.match(
  cardPartsSource,
  /gridCell:\s*\{\s*flex: 1,\s*minWidth: 0,/,
  "数量 / 均价 / 毛利额 / 毛利率四格等分卡片宽度，375px 窄屏也能并排完整显示毛利字段",
);
assert.match(
  cardPartsSource,
  /numberOfLines=\{1\}\s*adjustsFontSizeToFit/,
  "指标格数值单行显示，放大字体或长英文时按比例缩小而不是截断",
);
assert.match(source, /formatWholeMoney\(item\.revenue\)/, "供应商高密度排行必须用整元金额，避免大额数值被下钻箭头截断");

const supplierTitleStart = source.indexOf("function getSupplierTitle(");
assert.ok(supplierTitleStart >= 0, "供应商标题函数必须存在");
const supplierTitleBody = source.slice(supplierTitleStart, source.indexOf("\n}", supplierTitleStart));
assert.doesNotMatch(
  supplierTitleBody,
  /\$\{[^}]*supplierCode[^}]*\}/,
  "供应商标题不能把供应商代码拼进名称，代码由下方副行单独展示",
);
assert.doesNotMatch(
  supplierTitleBody,
  /slice\(/,
  "供应商名称不能按固定字数截断，窄列由 numberOfLines 自动省略",
);
assert.match(
  source,
  /shouldShowSupplierCode\(item\) \? item\.supplierCode : ""/,
  "供应商名称回退成代码时，副行必须留空避免上下重复显示同一串代码",
);

const supplierRowStart = source.indexOf("const buildSupplierTableRow =");
const productPageTotalStart = source.indexOf("const renderChinaProductPageTotalCard =", productRowStart);
const mainReportReturnStart = source.indexOf("\n  return (\n    <View style={styles.container}>", productRowStart);
const sectionHeaderStart = source.indexOf("function SectionHeader(", mainReportReturnStart);
const drilldownStart = source.indexOf("function BranchDrilldownModal(");
const drilldownEnd = source.indexOf("function DrilldownRowHead(", drilldownStart) >= 0
  ? source.indexOf("function DrilldownRowHead(", drilldownStart)
  : source.indexOf("const styles = StyleSheet.create(", drilldownStart);
assert.ok(supplierRowStart >= 0 && productRowStart > supplierRowStart, "必须能够隔离供应商表行模型与商品卡");
assert.ok(productPageTotalStart > productRowStart && mainReportReturnStart > productPageTotalStart, "必须能够隔离商品卡与中国本页合计卡");
assert.ok(sectionHeaderStart > mainReportReturnStart, "必须能够隔离主报表渲染");
assert.ok(drilldownStart >= 0 && drilldownEnd > drilldownStart, "商品分店下钻抽屉必须存在");
const supplierRowSource = source.slice(supplierRowStart, productRowStart);
const productMainRowSource = source.slice(productRowStart, productPageTotalStart);
const pageTotalSource = source.slice(productPageTotalStart, mainReportReturnStart);
const mainReturnSource = source.slice(mainReportReturnStart, sectionHeaderStart);
const drilldownSource = source.slice(drilldownStart, drilldownEnd);
// 共用行组件：商品卡、供应商分店行、商品分店行都在 product-report-rows.tsx，主页面与供应商弹窗用同一份。
const productCardStart = rowsSource.indexOf("export function ProductReportCard(");
const supplierBranchRowStart = rowsSource.indexOf("export function SupplierBranchRow(");
const productBranchRowStart = rowsSource.indexOf("export function ProductBranchRow(");
const rowsStylesStart = rowsSource.indexOf("const styles = StyleSheet.create(");
assert.ok(productCardStart >= 0 && supplierBranchRowStart > productCardStart, "必须能够隔离商品卡与供应商分店行");
assert.ok(productBranchRowStart > supplierBranchRowStart && rowsStylesStart > productBranchRowStart, "必须能够隔离商品分店行");
const productCardSource = rowsSource.slice(productCardStart, rowsSource.indexOf("export function DrilldownRowHead(", productCardStart));
const supplierBranchRowSource = rowsSource.slice(supplierBranchRowStart, productBranchRowStart);
const productBranchRowSource = rowsSource.slice(productBranchRowStart, rowsStylesStart);

/** 同期值必须经过 compareText（澳洲页签 / 澳洲下钻返回 null）；增长率胶囊只用同期金额计算，不显示数值。 */
function assertCompareValuesGated(scope: string, rowVariable: string, growthCompareField: string, message: string) {
  const compareReads = scope
    .split("\n")
    .filter((line) => line.includes(`${rowVariable}.compare`))
    .filter((line) => !line.includes(`compare={${rowVariable}.${growthCompareField}}`));
  assert.ok(compareReads.length > 0, `${message}：必须保留同期字段`);
  compareReads.forEach((line) => assert.ok(line.includes("compareText("), `${message}：${line.trim()}`));
}

// —— 供应商紧凑表（澳洲与中国共用）：行模型 ——
assert.match(supplierRowSource, /productReport\.sheet\.openA11y/, "供应商行必须说明点按会弹出商品明细 / 分店数据选择");
assert.match(supplierRowSource, /productReport\.metrics\.grossProfit|formatNullableWholeMoney\(item\.grossProfit\)/, "供应商表必须显示毛利额");
assert.match(supplierRowSource, /formatGrossMarginRate\(item\.grossMarginRate/, "供应商表必须显示毛利率");
assert.equal(
  (supplierRowSource.match(/<GrowthPill /g) ?? []).length,
  1,
  "供应商表增长率只保留一处（金额右侧的胶囊列）",
);
assertSourceOrder(
  supplierRowSource,
  [
    "formatWholeMoney(item.revenue)",
    "formatCount(item.totalQuantity)",
    "formatShare(item.revenue, categoryRevenue)",
    "formatNullableMoney(item.averagePrice)",
    "formatNullableWholeMoney(item.grossProfit)",
    "formatGrossMarginRate(item.grossMarginRate",
    "formatShare(item.revenue, supplierScopeRevenue.revenue)",
    '<GrowthPill size="sm" fitText current={item.revenue} compare={item.compareRevenue}',
  ],
  "澳洲与中国供应商行必须给出 金额、数量、占比、均价、毛利额、毛利率、总占比，并带增长率胶囊",
);
assert.match(supplierRowSource, /const showComparison = isChinaKind;/, "澳洲供应商表不得显示同期值");
assert.match(
  supplierRowSource,
  /const compareText = \(value: string\) => \(showComparison \? value : null\);/,
  "供应商表的同期值统一由页签条件控制",
);
[
  "formatWholeMoney(item.compareRevenue)",
  "formatShare(item.compareRevenue, categoryCompareRevenue)",
  "formatShare(item.compareRevenue, supplierScopeRevenue.compareRevenue)",
  "formatCount(item.compareTotalQuantity)",
  "formatNullableMoney(item.compareAveragePrice)",
  "formatNullableWholeMoney(item.compareGrossProfit)",
  "formatGrossMarginRate(item.compareGrossMarginRate, item.compareCostStatus",
].forEach((marker) => assert.ok(supplierRowSource.includes(marker), `中国供应商表不得少显示同期字段：${marker}`));
assertCompareValuesGated(supplierRowSource, "item", "compareRevenue", "供应商表同期值只能在中国页签显示");
assert.match(
  supplierRowSource,
  /onPress: \(\) => setSheetSupplier\(item\)/,
  "点供应商行（名称、金额或任一指标）都打开选择弹窗",
);
assert.match(
  supplierRowSource,
  /shouldShowSupplierCode\(item\) \? item\.supplierCode : ""/,
  "供应商名称回退成代码时，编号行必须留空避免上下重复显示同一串代码",
);

// —— 供应商紧凑表：布局与交互（左列固定，右侧整体横滑）——
assert.match(tableSource, /export const SUPPLIER_TABLE_FROZEN_WIDTH = 112;/, "供应商表固定列宽 112pt，给右侧首屏四列留够空间");
assertSourceOrder(
  tableSource,
  [
    'key: "revenue"',
    'key: "quantity"',
    'key: "growth"',
    'key: "share"',
    'key: "averagePrice"',
    'key: "grossProfit"',
    'key: "grossMargin"',
    'key: "totalShare"',
  ],
  "供应商表列顺序：首屏 金额、数量、增长率、占比，左滑后 均价、毛利额、毛利率、总占比",
);
assert.equal((tableSource.match(/<ScrollView/g) ?? []).length, 1, "整张表右侧只有一个横向滚动容器，所有行同步横滑");
assert.match(tableSource, /<ScrollView\s+horizontal/, "右侧指标列放在横向 ScrollView 里");
assert.match(tableSource, /sortField: "amount"[\s\S]*?sortField: "quantity"[\s\S]*?sortField: "unitPrice"/, "表头可按金额 / 数量 / 均价排序，与原排序字段一致");
assert.match(tableSource, /onPress=\{\(\) => onSort\(column\.sortField!\)\}/, "表头点按交给 toggleReportSort 切换排序");
assert.match(tableSource, /alwaysShowCode=\{isChina\}/, "中国页签名称下方固定显示供应商编号，澳洲页签仅在名称一行时显示");
assert.match(tableSource, /ROW_HEIGHT_WITH_COMPARE/, "中国页签每格多一行同期小字，行高单独定义");
assert.match(tableSource, /rowSelected|selectedAccent/, "已联动的供应商行必须保留紫色选中态");
assert.match(
  mainReturnSource,
  /<SupplierReportTable[\s\S]*?sort=\{supplierSort\}[\s\S]*?onSort=\{applySupplierSort\}/,
  "供应商表头排序沿用 applySupplierSort",
);
assert.match(
  mainReturnSource,
  /<PageSizePicker[\s\S]*?options=\{SUPPLIER_PAGE_SIZE_OPTIONS\}[\s\S]*?setSupplierPageSize\(size\); setSupplierPage\(1\)/,
  "每页条数挪到供应商表底部，切换后仍回到第 1 页",
);

// —— 商品卡（澳洲与中国共用，主页面与供应商弹窗是同一个组件，只显示本期）——
assertSourceOrder(
  productCardSource,
  [
    "styles.productImageColumn",
    "styles.rankBadge",
    "item.itemNumber",
    "item.productName",
    "formatWholeMoney(item.salesAmount)",
    "formatCount(item.quantity)",
    "formatMoney(item.averageUnitPrice)",
    "formatNullableWholeMoney(item.grossProfit)",
    "formatGrossMarginRate(item.grossMarginRate",
  ],
  "澳洲与中国商品卡必须依次显示图片与名次、货号、名称、金额、数量、均价、毛利额、毛利率",
);
assert.match(
  productCardSource,
  /<GrowthPill current=\{item\.salesAmount\} compare=\{item\.compareSalesAmount\}/,
  "商品卡必须显示增长率胶囊",
);
assert.doesNotMatch(
  productCardSource,
  /item\.compareQuantity|item\.compareAverageUnitPrice|item\.compareGrossProfit|item\.compareGrossMarginRate|compareText/,
  "两个商品明细卡都不得显示同期数值；同期金额只允许用于计算增长率",
);
assert.equal(
  (productCardSource.match(/item\.compareSalesAmount/g) ?? []).length,
  1,
  "商品卡的同期金额只能出现在增长率胶囊的计算参数里",
);
assert.match(productMainRowSource, /<ProductReportCard/, "主页面商品明细使用共用商品卡组件");

// —— 中国本页合计卡 ——
assertSourceOrder(
  pageTotalSource,
  [
    "productReport.chinaGoods.pageTotal",
    "productReport.pageSummaryCaption",
    "formatWholeMoney(totals.salesAmount)",
    "<GrowthPill current={totals.salesAmount} compare={totals.compareSalesAmount}",
    "formatCount(totals.quantity)",
    "formatNullableMoney(totals.averageUnitPrice)",
    "formatNullableWholeMoney(totals.grossProfit)",
    "formatGrossMarginRate(totals.grossMarginRate",
  ],
  "中国商品本页合计必须与商品卡保持相同的本期字段顺序",
);
assert.doesNotMatch(pageTotalSource, /compareText|totals\.compare(?!SalesAmount)/, "中国商品本页合计不得显示同期值");

// —— 商品分店下钻底部抽屉（页面商品卡点开）——
assert.match(
  drilldownSource,
  /useSortChipFields\(PRODUCT_SORT_FIELDS\)[\s\S]*?<SortChips fields=\{sortChipFields\} sort=\{sort\} onSort=\{onSortChange\} \/>/,
  "分店下钻的排序是与主表相同的排序芯片，字段不变",
);
assert.match(
  drilldownSource,
  /isLoading \? \([\s\S]*?<LoadingState[\s\S]*?isError \? \([\s\S]*?<ErrorState[\s\S]*?rows\.length === 0 \? \([\s\S]*?<EmptyState label=\{emptyLabel\} \/>/,
  "分店下钻必须保留加载、失败与空态",
);
assert.match(drilldownSource, /\{snapshotNotice \? </, "分店下钻必须保留快照提示");
assert.match(
  drilldownSource,
  /sortedProductRows\.map\(\(row, index\) => \([\s\S]*?rowRef=\{index === 0 \? firstRowRef : undefined\}/,
  "商品分店下钻的第一张卡片行必须挂 firstRowRef 供首行可见计时",
);
assertSourceOrder(
  supplierBranchRowSource,
  [
    "current={row.revenue}",
    "compare={row.compareRevenue}",
    "formatWholeMoney(row.revenue)",
    "formatCount(row.totalQuantity)",
    "formatNullableMoney(row.averagePrice)",
    "formatNullableWholeMoney(row.grossProfit)",
    "formatGrossMarginRate(row.grossMarginRate",
  ],
  "澳洲与中国供应商分店卡片行必须依次显示增长率、金额、数量、均价、毛利额、毛利率",
);
assert.match(
  supplierBranchRowSource,
  /const compareText = \(value: string\) => \(showComparison \? value : null\);/,
  "供应商分店同期值必须受同一 showComparison 条件控制",
);
assertCompareValuesGated(supplierBranchRowSource, "row", "compareRevenue", "供应商分店同期值只能在中国下钻显示");
assertSourceOrder(
  productBranchRowSource,
  [
    "current={row.salesAmount}",
    "compare={row.compareSalesAmount}",
    "formatCount(row.quantity)",
    "formatWholeMoney(row.salesAmount)",
    "formatMoney(row.averageUnitPrice)",
    "formatNullableWholeMoney(row.grossProfit)",
    "formatGrossMarginRate(row.grossMarginRate",
  ],
  "商品分店卡片行必须依次显示增长率、数量、金额、均价、毛利额、毛利率",
);
[
  "formatCount(row.compareQuantity)",
  "formatWholeMoney(row.compareSalesAmount)",
  "formatMoney(row.compareAverageUnitPrice)",
  "formatNullableWholeMoney(row.compareGrossProfit)",
  "formatGrossMarginRate(row.compareGrossMarginRate, row.compareCostStatus",
].forEach((marker) => assert.ok(productBranchRowSource.includes(marker), `商品分店原有的同期小字不得减少：${marker}`));

// —— 供应商弹窗：先选「商品明细 / 分店数据」，两处都能继续下钻 ——
assert.match(source, /<SupplierDetailSheet[\s\S]*?queryParams=\{allBranchQueryParams\}[\s\S]*?isLinked=\{isSupplierSelected\(selectedSupplierCodes, sheetSupplier\.supplierCode\)\}[\s\S]*?onLinkFilter=\{toggleLinkedSupplier\}/, "弹窗看的是全部授权分店，并保留「只联动筛选页面」入口");
assert.match(sheetSource, /\| \{ name: "choose" \}[\s\S]*?\| \{ name: "products" \}[\s\S]*?\| \{ name: "branches" \}[\s\S]*?\| \{ name: "productBranches"[\s\S]*?\| \{ name: "branchProducts"/, "弹窗五个视图：选择、商品明细、分店数据、商品的分店数据、分店的商品明细");
assert.match(sheetSource, /const goBack = \(\) => setStack\(\(current\) => \(current\.length > 1 \? current\.slice\(0, -1\) : current\)\);/, "下钻后左上角返回弹出视图栈，回到真正的上一层（分店 → 商品 → 商品分店 返回到分店商品）");
assert.match(sheetSource, /onPress=\{\(\) => pushView\(\{ name: "productBranches", product: item \}\)\}/, "商品明细里点商品看该商品各分店的销售");
assert.match(sheetSource, /pushView\(\{ name: "branchProducts", branchCode: row\.branchCode, branchName: row\.branchName \}\)/, "分店数据里点分店看该分店的商品明细");
assert.match(sheetSource, /\{ \.\.\.queryParams, branchCodes: \[activeBranch\.branchCode\] \}/, "分店的商品明细只把分店范围收窄到所点的那一家");
assert.match(sheetSource, /onLinkFilter\(supplierCode\);\s*onClose\(\);/, "选择弹窗保留「只在页面里联动筛选」入口");
assert.match(sheetSource, /placeholderData: keepPreviousData/, "商品明细翻页、换排序时保留上一页占位，避免整块闪空");
assert.match(sheetSource, /snapshot\.statisticStatus === "Failed" \? "failed" : "incomplete"/, "弹窗里的统计未完成要区分后端「更新失败」与补算未完成");
assert.match(sheetSource, /SUPPLIER_BRANCH_SORT_VALUES[\s\S]*?PRODUCT_BRANCH_SORT_VALUES/, "弹窗里的分店数据在前端按金额 / 数量 / 均价排序");

// —— 排序（主表）——
assert.match(
  mainReturnSource,
  /sortFields=\{PRODUCT_SORT_FIELDS\}\s*sort=\{productSort\}\s*onSort=\{applyProductSort\}/,
  "商品明细排序芯片沿用 applyProductSort（后端排序）",
);
assert.match(
  cardPartsSource,
  /onPress=\{\(\) => onSort\(field\)\}[\s\S]*?descending \? "▼" : "▲"/,
  "排序芯片点按交给 toggleReportSort 切换，当前字段显示 ▼ / ▲",
);

// —— 页面纵向仍是单一滚动：只有供应商表内部的指标列横向滑动 ——
assert.doesNotMatch(
  source,
  /FrozenHorizontalTable|FrozenLeadingColumns|TableHeaderGroup|SupplierTableHeader|ProductTableHeader|Animated\.ScrollView|tableViewportWidth|sectionScreenHeight|styles\.china[A-Z]\w*Column/,
  "主页面不得残留旧的横向宽表、固定列或嵌套固定高度列表（横滑只在 supplier-report-table.tsx 内部）",
);
assert.equal((mainReturnSource.match(/<ScrollView/g) ?? []).length, 1, "商品报告页面内只能有一条纵向滚动");
assert.doesNotMatch(mainReturnSource, /\bhorizontal\b|nestedScrollEnabled/, "主报表自身不得放进横向或嵌套滚动容器");

// ===== 中国供应商页签（2026-09-22 重设计）=====
assert.match(
  source,
  /const chinaBranchTotalsQuery = useQuery\(\{[\s\S]*?fetchChinaSupplierBranchTotals\(allBranchQueryParams!, \{ signal \}\)[\s\S]*?enabled: Boolean\(allBranchQueryParams\) && isChinaKind,/,
  "分店中国货合计只在中国页签请求、固定覆盖全部授权分店，并透传取消信号",
);
assert.match(
  source,
  /const mainReportCacheVersionState = getProductReportCacheVersionState\(\[[\s\S]*?productQuery\.data,\s*\.\.\.\(isChinaKind \? \[chinaBranchTotalsQuery\.data\] : \[\]\),\s*\.\.\.\(hasChinaSupplierBranches \? \[chinaSupplierBranchesQuery\.data\] : \[\]\),\s*\]\)/,
  "中国页签必须把分店中国货合计、选中供应商的分店分解并入同一统计批次校验",
);
assert.match(
  source,
  /const refetchMainReport = useCallback[\s\S]*?isChinaKind[\s\S]*?chinaBranchTotalsQueryKey[\s\S]*?\]\), \[/,
  "cacheVersion 协调重取在中国页签必须覆盖分店中国货合计",
);
assert.match(
  source,
  /const mainReportCurrentComplete =[\s\S]*?\(!isChinaKind \|\| chinaBranchTotalsQuery\.data\?\.isComplete === true\)/,
  "中国页签四块数据都 Fresh 才能展示并保存完整快照",
);
assert.match(
  source,
  /const mainReportRequestError =[\s\S]*?\(isChinaKind && chinaBranchTotalsQuery\.isError\)/,
  "分店中国货合计请求失败时必须走统一错误重试",
);
assert.match(
  source,
  /const CHINA_PRODUCT_DEFAULT_SORT: ReportSort = \{ field: "quantity", order: "desc" \};/,
  "中国页签商品明细默认按数量降序",
);
assert.match(
  source,
  /const applyKind = [\s\S]*?setProductSort\(getDefaultProductSort\(next\)\)/,
  "切换页签时商品排序回到该页签默认值",
);
assert.match(
  source,
  /\{isChinaKind \? \([\s\S]*?<ChinaGoodsSummaryCard summary=\{chinaGoodsSummary\} \/>[\s\S]*?<ChinaBranchShareSection\s+rows=\{chinaBranchShareRows\}[\s\S]*?\) : productSectionLoading \? \(/,
  "中国页签顶部展示中国货汇总与分店占比，澳洲页签保留本页商品汇总卡",
);

// ===== 中国页签三表联动（2026-09-29）=====
assert.match(
  source,
  /<ChinaBranchShareSection[\s\S]*?selectedBranchCodes=\{selectedStoreCodes\}[\s\S]*?onSelectBranch=\{toggleLinkedBranch\}[\s\S]*?supplierName=\{branchTableSupplierCodes\.length > 0 \? getSupplierSelectionLabel\(branchTableSupplierCodes\) : null\}[\s\S]*?updating=\{linkedStaleness\.branchTable\}/,
  "分店表点行加入或移出所选分店（与顶部分店多选共用状态），选中供应商时显示该供应商在各分店的销售，重取期间标记更新中",
);
assert.match(
  source,
  /const chinaSupplierBranchesQuery = useQuery\(\{[\s\S]*?fetchSupplierBranchBreakdown\("china", allBranchQueryParams!, linkedSupplierCodes, \{ signal \}\)[\s\S]*?enabled: Boolean\(allBranchQueryParams\) && hasChinaSupplierBranches,/,
  "选中中国供应商后，分店表数据按全部授权分店请求该供应商的分店分解",
);
assert.match(
  source,
  /const linkedSupplierCodes = isChinaKind \? selectedSupplierCodes : EMPTY_SUPPLIER_CODES;/,
  "分店表按供应商联动只在中国页签生效",
);
assert.match(
  source,
  /const mainReportCurrentComplete =[\s\S]*?\(!hasChinaSupplierBranches \|\| chinaSupplierBranchesQuery\.data\?\.isComplete === true\)/,
  "选中供应商的分店分解 Fresh 后才能与其余主数据一起展示并保存快照",
);
assert.match(
  source,
  /const mainReportRequestError =[\s\S]*?\(hasChinaSupplierBranches && chinaSupplierBranchesQuery\.isError\)/,
  "选中供应商的分店分解失败时必须走统一错误处理",
);
assert.match(
  source,
  /summarizeChinaGoods\(\s*filterRowsByBranch\(chinaBranchTotalRows, selectedStoreCodes\),\s*summaryRevenue\.revenue,/,
  "汇总卡只跟随所选分店（前端切片），不随供应商变化",
);
const applyStoreStart = source.indexOf("const applyStore = ");
assert.ok(applyStoreStart >= 0, "必须保留分店选择入口");
const applyStoreSource = source.slice(applyStoreStart, source.indexOf("\n  };", applyStoreStart));
assert.doesNotMatch(applyStoreSource, /setSupplierSelections|applySuppliers/, "三表联动：换分店必须保留已选供应商");
// —— 供应商筛选（2026-12-16）：两个页签都能从吸顶条打开可搜索的多选弹层 ——
const functionSource = (name: string) => {
  const start = source.indexOf(`const ${name} = `);
  assert.ok(start >= 0, `必须保留 ${name}`);
  return source.slice(start, source.indexOf("\n  };", start));
};
["setQuickRange", "applyDraftRange"].forEach((name) => assert.doesNotMatch(
  functionSource(name),
  /setSupplierSelections|applySuppliers/,
  "改日期与换分店一致，保留已选供应商",
));
assert.doesNotMatch(
  functionSource("applyKind"),
  /setSupplierSelections|applySuppliers/,
  "切页签不清空也不互带：两个页签的供应商选择分开保存",
);
assert.match(source, /const selectedSupplierCodes = supplierSelections\[kind\];/, "页面只读当前页签自己的供应商选择");
assert.match(
  functionSource("applySuppliers"),
  /withSupplierSelection\(current, kind, supplierCodes\)[\s\S]*?setSupplierPage\(1\);\s*setProductPage\(1\);/,
  "改供应商只写当前页签，供应商表与明细都回到第 1 页",
);
assert.match(
  mainReturnSource,
  /<LinkedFilterBar[\s\S]*?supplierPickerDisabled=\{!snapshotQueryParams\}[\s\S]*?onOpenSupplierPicker=\{\(\) => setSupplierPickerVisible\(true\)\}[\s\S]*?onClearSupplier=\{\(\) => applySuppliers\(\[\]\)\}/,
  "吸顶条在两个页签都提供供应商筛选入口与清除；日期或授权范围无效时不可打开",
);
assert.match(
  mainReturnSource,
  /\{isSupplierPickerVisible && snapshotQueryParams \? \(\s*<SupplierPickerSheet[\s\S]*?onRetry=\{\(\) => \{\s*resetMainReportVersionSync\(\);\s*void storeOptionsQuery\.refetch\(\);[\s\S]*?onApply=\{applySuppliers\}/,
  "授权范围失效时不显示供应商列表；重试与主报表同一条路径，先重验分店白名单",
);
assert.match(
  source,
  /const supplierPickerRows = supplierQuery\.data\?\.isComplete\s*\? supplierQuery\.data\.data\s*: mainReportSnapshot\?\.data\.supplier\.data;/,
  "弹层只列当前日期、分店范围的供应商，不使用联动过渡期的旧分店数据",
);
assert.match(
  source,
  /createReportSnapshotKey\(\{[\s\S]*?supplierCode: selectedSupplierCodes\.length > 0 \? JSON\.stringify\(selectedSupplierCodes\) : null,/,
  "完整快照必须按所选的整组供应商区分",
);
assert.doesNotMatch(
  productMainRowSource,
  /toggleLinked|setSelectedStoreCode|setSupplierSelections|applySuppliers|applyStore/,
  "明细不反向联动：点商品行只打开商品分店弹窗，不改变分店与供应商选择",
);
assert.match(
  source.slice(reportContentStart),
  /cashierEnabledStoreCodes\.length === 0 \? \([\s\S]*?\) : !displayedMainReport \? \([\s\S]*?<LoadingState label=\{t\("reports\.states\.refreshingStatistics"\)\} \/>/,
  "切页签或改日期后商品明细仍是占位数据、没有任何完整结果可展示时，必须停在整页加载，不能渲染零值汇总与空表",
);
assert.match(
  source,
  /const isRefreshing =[\s\S]*?\(productQuery\.isRefetching && !productQuery\.isPlaceholderData\)/,
  "明细占位重取属于局部加载，不能驱动下拉刷新转圈把整页往下推",
);
assert.match(
  mainReturnSource,
  /supplierPageRows\.length === 0 \? \(\s*<EmptyState\s+label=\{t\(selectedSupplierCodes\.length > 0\s*\? "productReport\.linked\.emptyFiltered"\s*: "productReport\.states\.emptySuppliers"\)\}\s*\/>/,
  "供应商空态直接放在卡片列表里，不再受宽表视口宽度约束",
);
assert.match(
  mainReturnSource,
  /productRows\.length === 0 \? \([\s\S]*?productReport\.states\.emptyProductSearch[\s\S]*?productReport\.linked\.emptyFiltered[\s\S]*?actionLabel=\{t\("productReport\.linked\.clearFilters"\)\}[\s\S]*?onAction=\{clearLinkedSelection\}[\s\S]*?productReport\.states\.emptyProducts/,
  "商品明细三种空态保留，联动出现空交集时给出清除筛选入口",
);
assert.match(source, /const LINKED_FILTER_BAR_INDEX = 2;/, "吸顶联动条必须位于分段与日期卡之后（第 3 个直接子元素）");
assert.match(source, /stickyHeaderIndices=\{\[LINKED_FILTER_BAR_INDEX\]\}/, "联动条必须吸顶，受影响的表在屏幕外时仍能看到并清除选择");
assert.match(
  source,
  /refreshControl=\{[^\n]*\n\s*>\s*\{\/\*[^*]*\*\/\}\s*<View style=\{styles\.topBlock\}>[\s\S]*?<SegmentToggle[\s\S]*?<\/View>\s*\{\/\*[^*]*\*\/\}\s*<View style=\{styles\.dateCard\}>[\s\S]*?<\/View>\s*\{\/\*[^*]*\*\/\}\s*<LinkedFilterBar/,
  "ScrollView 直接子元素依次为分段、日期卡、吸顶联动条，前两个不得带条件渲染，否则吸顶下标会错位",
);
assert.match(
  source,
  /<View style=\{styles\.dateCard\}>[\s\S]*?productReport\.filters\.startDate[\s\S]*?productReport\.filters\.endDate[\s\S]*?!dateRangeValid \? \([\s\S]*?productReport\.states\.invalidDate[\s\S]*?"today", "yesterday", "thisWeek", "lastWeek", "thisMonth", "lastMonth"/,
  "日期卡保留开始 / 结束日期、日期格式错误提示与 6 个快捷键",
);
{
  // 日期卡：开始 / 结束日期只能点开底部的年月日滚轮选，不能再弹键盘手输（2026-12-18 改滚轮）。
  const dateCardSource = source.slice(
    source.indexOf("<View style={styles.dateCard}>"),
    source.indexOf("<View style={styles.quickBar}>"),
  );
  assert.ok(dateCardSource.length > 0, "找不到日期卡源码");
  assert.doesNotMatch(dateCardSource, /<TextInput/, "日期卡不能用键盘输入框");
  assert.doesNotMatch(source, /MonthDatePickerField/, "商品报告不再用日历字段");
  assert.equal(dateCardSource.match(/<DateWheelFieldButton/g)?.length, 2, "开始、结束日期各一个滚轮字段");
  assert.match(
    dateCardSource,
    /<DateWheelFieldButton\s+value=\{draftStartDate\}[\s\S]*?onPress=\{\(\) => setDateSheetEdge\("start"\)\}/,
    "点开始日期打开滚轮，先改开始",
  );
  assert.match(
    dateCardSource,
    /<DateWheelFieldButton\s+value=\{draftEndDate\}[\s\S]*?onPress=\{\(\) => setDateSheetEdge\("end"\)\}/,
    "点结束日期打开滚轮，先改结束",
  );
  // 弹层：2020-01-01 到今天，只有「确定」才改区间（取消只关弹层）。
  assert.match(
    source,
    /<DateRangeWheelSheet\s+visible=\{dateSheetEdge !== null\}[\s\S]*?minDate=\{PRODUCT_REPORT_MIN_DATE\}\s+maxDate=\{getProductReportMaxDate\(\)\}\s+onDismiss=\{\(\) => setDateSheetEdge\(null\)\}\s+onConfirm=\{applyDraftRange\}/,
    "滚轮范围 2020 年起到今天，确定才生效",
  );
  assert.match(
    functionSource("applyDraftRange"),
    /setDraftStartDate\(next\.startDate\);\s+setDraftEndDate\(next\.endDate\);[\s\S]*?setRange\(nextRange\)/,
    "确定后开始、结束一起生效，只更新一次区间",
  );
  assert.doesNotMatch(source, /pickDraftDate|pickProductReportRangeEdge/, "日历版逐端更新的回调应已移除");
  assert.doesNotMatch(source, /updateDraftStartDate|updateDraftEndDate/, "手输日期的旧回调应已移除");
}
assert.match(
  source,
  /const scrollToLinkedSection = \(key: LinkedAnchorKey\) => \{[\s\S]*?sectionOffsetsRef\.current\[key\] - linkedBarHeightRef\.current/,
  "锚点跳转仍按区块偏移减去吸顶联动条高度计算",
);
assert.match(
  mainReturnSource,
  /productSectionLoading \? \([\s\S]*?<LoadingState[\s\S]*?\) : \([\s\S]*?\{isChinaKind && productRows\.length > 0 \? renderChinaProductPageTotalCard\(\) : null\}\s*<View style=\{\[styles\.cardList, linkedStaleness\.productTable/,
  "中国页签「本页合计」固定在商品卡片列表上方",
);

assert.doesNotMatch(
  source,
  /renderChinaSupplierRow|renderChinaProductRow|ChinaSupplierTableHeader|ChinaProductTableHeader|ChinaSupplierBranchRow/,
  "澳洲与中国必须共用同一套供应商、商品和供应商分店渲染，避免列顺序再次漂移",
);

console.log("product-report-screen-contract.test.ts: ok");

for (const language of ["zh", "en"]) {
  const copy = JSON.parse(readFileSync(join(directory, `../../locales/${language}/common.json`), "utf8"));
  assert.ok(copy.productReport.metrics.productQuantity, "商品数量文案必须位于 productReport.metrics 分组");
  assert.ok(copy.productReport.metrics.productAveragePrice, "商品均价文案必须位于 productReport.metrics 分组");
  assert.doesNotMatch(copy.productReport.chinaGoods.productHint, /同期|\bLY\b/, "商品明细提示不得再引导用户查看同期列");
}

// 每页条数：供应商 50/100、商品明细 100/200/500；档位必须进入查询键与请求，否则切换后仍显示旧批次。
assert.match(source, /useState<number>\(SUPPLIER_PAGE_SIZE\)/, "供应商每页条数用默认 50 初始化");
assert.match(source, /useState<number>\(PRODUCT_PAGE_SIZE\)/, "商品明细每页条数用默认 100 初始化");
assert.match(source, /options=\{SUPPLIER_PAGE_SIZE_OPTIONS\}/, "供应商表提供每页条数选择");
assert.match(source, /pageSizeOptions=\{PRODUCT_PAGE_SIZE_OPTIONS\}/, "商品明细提供每页条数选择");
assert.match(source, /productPage,\s*productPageSize,\s*productSortKey,\s*\] as const/, "商品明细查询键必须包含每页条数");
assert.match(source, /productPage,\s*productPageSize,\s*productSearch,\s*productSort,/, "商品明细请求必须带上所选每页条数");
assert.match(source, /setProductPageSize\(size\); setProductPage\(1\)/, "切换商品明细每页条数回到第 1 页");
assert.match(source, /setSupplierPageSize\(size\); setSupplierPage\(1\)/, "切换供应商每页条数回到第 1 页");

// ===== 按节日对比同期 =====
assert.doesNotMatch(
  source,
  /buildProductReportDateQuery\(activeRange, (?:branchCodes|cashierEnabledStoreCodes)\)/,
  "所有查询都必须带上节日对齐规则，否则同一页各表的同期会不一致",
);
assert.match(source, /getProductReportHolidayRule\(range\.key, activeRange\)/, "规则必须看原始快捷键，activeRange 的 key 恒为 custom");
assert.match(source, /\{holidayRowRule \? \(\s*<HolidayAlignRow/, "月和超过 7 天的区间不显示节日对比开关");
