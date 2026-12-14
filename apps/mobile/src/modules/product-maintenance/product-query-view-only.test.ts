import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import ts from "typescript";

/**
 * 扫码查询的只读状态（店员靠店长临时授权进来）：不能有任何写请求，不能看到成本。
 * 关键回调直接取页面源码执行，只替换网络边界；其余入口锁定源码写法。
 */
const pageSource = readFileSync(resolve(__dirname, "../../../app/(shell)/product-query.tsx"), "utf8");
const priceCard = readFileSync(resolve(__dirname, "../../components/product-maintenance/StorePriceStrategyCard.tsx"), "utf8");
const codeTable = readFileSync(resolve(__dirname, "../../components/product-maintenance/CodeTableCard.tsx"), "utf8");

const pageAst = ts.createSourceFile("product-query.tsx", pageSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const component = pageAst.statements.find(
  (node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === "ProductQueryContent",
);

function compileCallback<T>(name: string, deps: Record<string, unknown>): T {
  const statement = component?.body?.statements.find(
    (node) =>
      ts.isVariableStatement(node)
      && node.declarationList.declarations.some((item) => ts.isIdentifier(item.name) && item.name.text === name),
  );
  assert.ok(statement, `页面必须保留可执行的 ${name} 回调`);
  const source = `const { ${Object.keys(deps).join(", ")} } = deps;\n${statement.getText(pageAst)}\nreturn ${name};`;
  return new Function("deps", ts.transpile(source, { target: ts.ScriptTarget.ES2022 }))(deps) as T;
}

const useCallback = (callback: unknown) => callback;
const DEFAULT_RESULT = { keepCameraOpen: false, labelPrinted: false, autoPricingStatus: "no_action" };

async function runAutoPricing(viewOnly: boolean, options: { autoPrintEnabled?: boolean; forceAutoPricing?: boolean }) {
  const calls: string[] = [];
  const maybeHandleAutoPricing = compileCallback<(detail: unknown, options: unknown) => Promise<typeof DEFAULT_RESULT>>(
    "maybeHandleAutoPricing",
    {
      useCallback,
      viewOnlyRef: { current: viewOnly },
      selectedStoreCode: "1002",
      DEFAULT_LOOKUP_FLOW_RESULT: DEFAULT_RESULT,
      evaluateAutoPricing: async () => {
        calls.push("evaluate");
        return { shouldUpdate: true, recalculatedRetailPrice: 5 };
      },
      openAutoPricingDialog: async () => {
        calls.push("dialog");
        return { status: "cancelled", keepCameraOpen: false, labelPrinted: false };
      },
      applyAutoPricingWithoutPrompt: async () => {
        calls.push("applyWithoutPrompt");
        return { status: "confirmed", keepCameraOpen: false, labelPrinted: true };
      },
      persistStorePrice: async () => { calls.push("persist"); },
      playQueryFeedback: () => undefined,
      setSnackbarMessage: () => undefined,
      getErrorMessage: () => "",
    },
  );
  const result = await maybeHandleAutoPricing(
    { productCode: "P1", storePrice: { storeCode: "1002", isAutoPricing: true } },
    options,
  );
  return { calls, result };
}

test("自动价商品：只读时不评估、不弹调价、连续打印也不会直接落库改价", async () => {
  for (const options of [{}, { autoPrintEnabled: true }, { forceAutoPricing: true }]) {
    const { calls, result } = await runAutoPricing(true, options);
    assert.deepEqual(calls, [], JSON.stringify(options));
    // no_action 让后续流程照常播「找到」提示音，并按当前分店价打印。
    assert.equal(result.autoPricingStatus, "no_action");
  }
  // 正式权限的行为不变。
  assert.deepEqual((await runAutoPricing(false, {})).calls, ["evaluate", "dialog"]);
  assert.deepEqual((await runAutoPricing(false, { autoPrintEnabled: true })).calls, ["evaluate", "applyWithoutPrompt"]);
});

async function runLoadDetail(viewOnly: boolean) {
  let ensureCalls = 0;
  const shown: unknown[] = [];
  const noop = () => undefined;
  const loadDetail = compileCallback<(productCode: string) => Promise<{ storePrice: unknown } | null>>("loadDetail", {
    useCallback,
    viewOnlyRef: { current: viewOnly },
    offlineModeRef: { current: false },
    selectedStoreCode: "1002",
    t: (key: string) => key,
    console: { log: noop },
    activateHqSyncScope: noop,
    invalidateActivePromotions: noop,
    activeDetailProductCodeRef: { current: null },
    loadedDetailStoreCodeRef: { current: null },
    detailRequestCoordinatorRef: { current: { begin: () => ({}), isCurrent: () => true, isScopeActive: () => true } },
    hqSyncMutationCoordinatorRef: { current: { fail: noop } },
    getProductFastDetail: async () => ({ productCode: "P1", storePrice: null }),
    ensureStorePrice: async () => {
      ensureCalls += 1;
      return { uuid: "new-price", hqSync: null };
    },
    beginHqSyncMutation: () => ({}),
    presentHqSyncOperation: noop,
    isAxiosError: () => false,
    dispatchConnectivity: noop,
    loadActivePromotions: noop,
    loadProductCodes: async () => undefined,
    cloneDetail: (value: unknown) => value,
    setDetail: (value: unknown) => shown.push(value),
    setInitialDetail: noop,
    setSelectedLookupProductCode: noop,
    setLastHitLabel: noop,
    setQueryFeedback: noop,
    setCodePage: noop,
    setCodesHasMore: noop,
    setSnackbarMessage: noop,
  });
  const detail = await loadDetail("P1");
  return { ensureCalls, detail, shown };
}

test("本店没有价格记录：只读时照样显示商品，但不发补建请求", async () => {
  const viewOnly = await runLoadDetail(true);
  assert.equal(viewOnly.ensureCalls, 0);
  assert.equal(viewOnly.detail?.storePrice, null);
  assert.equal(viewOnly.shown.length, 1);

  const normal = await runLoadDetail(false);
  assert.equal(normal.ensureCalls, 1);
  assert.deepEqual(normal.detail?.storePrice, { uuid: "new-price", hqSync: null });
});

test("只读由菜单的「临时」标记决定，分店收窄到授权的店", () => {
  assert.match(pageSource, /const viewOnly = useIsTemporaryRoute\("product-query"\);/);
  assert.match(pageSource, /resolveTemporaryStoreScope\(\{\s*temporary: viewOnly,[\s\S]*?featureKey: "product-query",\s*\}\)/);
  // 没有可用的授权店时不能退回全局选中的店。
  assert.match(pageSource, /const globalSelectedStoreCode = viewOnly\s*\? globalSelectedStore\?\.storeCode\s*: assignedSelectedStoreCode;/);
  assert.match(pageSource, /const editingLocked = offlineMode \|\| viewOnly;/);
});

test("离开扫码页的入口不给只读账号：商品进销、海报编辑、待打印海报、同步其它分店", () => {
  assert.match(pageSource, /onOpenInsights=\{[\s\S]{0,120}?isIosReviewSessionActive\(\) \|\| viewOnly\s*\? undefined/);
  assert.match(pageSource, /const showPosterEntry =\s*!isIosReviewSessionActive\(\) && !viewOnly &&/);
  assert.match(pageSource, /\{!isIosReviewSessionActive\(\) && !viewOnly && [^\n]*\? \(\s*<PosterQueueBar/);
  assert.match(pageSource, /const canSyncToOtherStores =\s*!viewOnly &&/);
});

test("成本整组不渲染：进货价、毛利、折后毛利、倍率、策略", () => {
  assert.match(pageSource, /<StorePriceStrategyCard[\s\S]*?hideCost=\{viewOnly\}/);
  assert.match(priceCard, /\{hideCost \? null : \(\s*<PriceField[\s\S]{0,120}?storePrice\.grid\.purchase/);
  const metrics = priceCard.slice(priceCard.lastIndexOf("{hideCost ? null : ("), priceCard.indexOf("{footer ?"));
  for (const key of ["storePrice.rateLabel", "storePrice.gp", "storePrice.discountedGp", "storePrice.strategy"]) {
    assert.ok(metrics.includes(`t("${key}")`), `${key} 必须在隐藏成本的范围内`);
    assert.equal(priceCard.split(`t("${key}")`).length - 1, 1, `${key} 不能在别处再显示`);
  }
});

test("在线只读仍能翻完全部编码；离线由页面不传回调来关闭", () => {
  assert.match(codeTable, /\{hasMore && onLoadMore \? \(/);
  assert.equal((pageSource.match(/onLoadMore=\{offlineMode \? undefined : handleLoadMoreCodes\}/g) ?? []).length, 2);
});
