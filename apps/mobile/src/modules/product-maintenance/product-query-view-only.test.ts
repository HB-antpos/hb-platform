import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import ts from "typescript";

/**
 * 扫码查询的只读状态（店员靠店长临时授权进来）：不能看到成本；唯一能写的是另有「价格更新」时，
 * 由店员点确认、把本店价更新成服务端自己算出的自动价。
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

test("自动价商品：只读时也提示新价，但一定要店员点确认；不能借机打开自动定价", async () => {
  // 连续打印时店长会直接落库，只读账号仍要弹窗。
  for (const options of [{}, { autoPrintEnabled: true }]) {
    const { calls, result } = await runAutoPricing(true, options);
    assert.deepEqual(calls, ["evaluate", "dialog"], JSON.stringify(options));
    // 取消后不自动打出旧价标签。
    assert.equal(result.autoPricingStatus, "prompt_cancelled");
  }
  const forced = await runAutoPricing(true, { forceAutoPricing: true });
  assert.deepEqual(forced.calls, []);
  assert.equal(forced.result.autoPricingStatus, "no_action");
  // 正式权限的行为不变。
  assert.deepEqual((await runAutoPricing(false, {})).calls, ["evaluate", "dialog"]);
  assert.deepEqual((await runAutoPricing(false, { autoPrintEnabled: true })).calls, ["evaluate", "applyWithoutPrompt"]);
});

async function runPersistStorePrice(viewOnly: boolean, failure?: unknown) {
  const requests: { api: string; payload: unknown }[] = [];
  const messages: string[] = [];
  const presented: unknown[] = [];
  const noop = () => undefined;
  const saved = { uuid: "price-1", retailPrice: 5, hqSync: { operationId: "op-1" } };
  const request = (api: string, payload: unknown) => {
    requests.push({ api, payload });
    return failure ? Promise.reject(failure) : Promise.resolve(saved);
  };
  const persistStorePrice = compileCallback<(detail: unknown, patch: unknown) => Promise<unknown>>("persistStorePrice", {
    useCallback,
    viewOnlyRef: { current: viewOnly },
    selectedStoreCode: "1002",
    ensureCurrentDetailStoreScope: () => true,
    beginHqSyncMutation: () => ({}),
    applyAutoPrice: (payload: unknown) => request("applyAutoPrice", payload),
    updateStorePrice: (_uuid: string, payload: unknown) => request("updateStorePrice", payload),
    normalizeDiscountRateValue: (value: unknown) => value ?? null,
    hqSyncMutationCoordinatorRef: { current: { fail: noop } },
    setSnackbarMessage: (message: string) => messages.push(message),
    getErrorMessage: (_error: unknown, fallbackKey: string) => fallbackKey,
    playQueryFeedback: noop,
    presentHqSyncOperation: (_mutation: unknown, operation: unknown) => presented.push(operation),
    t: (key: string) => key,
    detailRequestCoordinatorRef: { current: { isScopeActive: () => true, begin: () => ({}), isCurrent: () => true } },
    replaceStorePriceDetail: (detail: object, storePrice: unknown) => ({ ...detail, storePrice }),
    getProductFastDetail: async () => ({ productCode: "P1", refreshed: true }),
    loadedDetailStoreCodeRef: { current: null },
    setDetail: noop,
    setInitialDetail: noop,
    cloneDetail: (value: unknown) => value,
    loadProductCodes: async () => undefined,
    isAxiosError: () => false,
  });
  // 只读账号的详情里没有进货价。
  const result = await persistStorePrice(
    { productCode: "P1", storePrice: { uuid: "price-1", storeCode: "1002", purchasePrice: null, retailPrice: 4, isAutoPricing: true } },
    { retailPrice: 5, isAutoPricing: true },
  );
  return { requests, messages, presented, result };
}

test("只读账号确认新价：只走自动价接口，不碰会覆盖进货价的保存接口，也不去查 HQ 进度", async () => {
  const viewOnly = await runPersistStorePrice(true);
  assert.deepEqual(viewOnly.requests, [
    { api: "applyAutoPrice", payload: { productCode: "P1", storeCode: "1002", expectedRetailPrice: 5 } },
  ]);
  assert.deepEqual(viewOnly.presented, [null]);
  assert.deepEqual(viewOnly.result, { productCode: "P1", refreshed: true });

  // 正式权限的保存方式不变。
  const normal = await runPersistStorePrice(false);
  assert.deepEqual(normal.requests.map((item) => item.api), ["updateStorePrice"]);
  assert.deepEqual(normal.presented, [{ operationId: "op-1" }]);
});

test("确认时新价又变了：提示重新扫码，其它失败仍是「保存失败」", async () => {
  const changed = await runPersistStorePrice(true, Object.assign(new Error("x"), { code: "AUTO_PRICE_CHANGED" }));
  assert.equal(changed.result, null);
  assert.deepEqual(changed.messages, ["messages.autoPriceChanged"]);
  assert.deepEqual((await runPersistStorePrice(true, new Error("x"))).messages, ["messages.saveFailed"]);
});

test("没有「价格更新」的只读账号：弹窗只提示找店长，没有保存和打印按钮", () => {
  assert.match(
    pageSource,
    /const canApplyAutoPrice =\s*!viewOnly \|\|\s*canUseFeatureAtStore\(\{[\s\S]*?featureKey: "price-updates",\s*storeCode: selectedStoreCode,\s*\}\);/,
  );
  const dialogStart = pageSource.indexOf("visible={Boolean(autoPricingDialog)}");
  const dialog = pageSource.slice(dialogStart, pageSource.indexOf("<NumericInputModal", dialogStart));
  // 本线弹窗还是老版本：没有选标签类型，只有一段说明和一个「更新价格并更新标签」按钮。
  assert.match(dialog, /\{canApplyAutoPrice \? \(\s*<Text[^>]*>\s*\{t\("autoPricingConfirm\.discountHint"\)\}/);
  assert.match(dialog, /\) : \(\s*<Text[^>]*>\s*\{t\("autoPricingConfirm\.askManager"\)\}/);
  assert.match(
    dialog,
    /\{canApplyAutoPrice \? \(\s*<Button\s*mode="contained"[\s\S]*?\{t\("autoPricingConfirm\.confirm"\)\}\s*<\/Button>\s*\) : null\}/,
  );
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
