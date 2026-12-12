import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { resolveFocusLabelTarget, resolveMultiCodeLabelPrice } from "./scan-label";

// 「价签只打系统里已保存的价格」回归：执行页面真实的回调，只替换保存接口与打印机边界。
// 背景：扫码页改价输入框会直接改写本地 detail，打印读的又是 detail；以前改价后不点保存就按打印，
// 会打出系统里没有的价格，收银机却按系统价收钱。现在手动打印前门店价有未保存的修改就先保存，保存成功才打印。
const pageSource = readFileSync(resolve(__dirname, "../../../app/(shell)/product-query.tsx"), "utf8");
const pageAst = ts.createSourceFile("product-query.tsx", pageSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const productQuery = pageAst.statements.find((node): node is ts.FunctionDeclaration =>
  ts.isFunctionDeclaration(node) && node.name?.text === "ProductQueryContent");

function callbackStatement(name: string): ts.VariableStatement {
  const statement = productQuery?.body?.statements.find((node) =>
    ts.isVariableStatement(node) && node.declarationList.declarations.some((declaration) =>
      ts.isIdentifier(declaration.name) && declaration.name.text === name));
  assert.ok(statement && ts.isVariableStatement(statement), `页面必须保留可执行的 ${name} 回调`);
  return statement;
}

function compileCallback<T>(name: string, deps: Record<string, unknown>): T {
  const statement = callbackStatement(name);
  const source = `const { ${Object.keys(deps).join(", ")} } = deps;\n${statement.getText(pageAst)}\nreturn ${name};`;
  return new Function("deps", ts.transpile(source, { target: ts.ScriptTarget.ES2022 }))(deps) as T;
}

/** 页面顶层的纯函数声明（如 isStorePriceDirty）：按源码原样编译，测的就是页面真实的「有没有未保存修改」判定。 */
function compileTopLevelFunctions<T>(names: string[]): T {
  const texts = names.map((name) => {
    const node = pageAst.statements.find((statement): statement is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(statement) && statement.name?.text === name);
    assert.ok(node, `页面必须保留顶层函数 ${name}`);
    return node.getText(pageAst);
  });
  const source = `${texts.join("\n")}\nreturn { ${names.join(", ")} };`;
  return new Function(ts.transpile(source, { target: ts.ScriptTarget.ES2022 }))() as T;
}

const { isStorePriceDirty } = compileTopLevelFunctions<{
  isStorePriceDirty: (current: Detail | null, initial: Detail | null) => boolean;
}>(["isStorePriceDirty"]);

type Detail = {
  productCode: string;
  productName: string;
  itemNumber: string;
  barcode: string;
  storePrice: {
    uuid: string;
    storeCode: string;
    retailPrice: number;
    discountRate: number;
    isAutoPricing: boolean;
  };
  clearancePrice: null;
  setCodes: { setCodeId: string; setBarcode: string; setRetailPrice: number }[];
  multiCodes: { uuid: string; setCodeId: string; barcode: string; retailPrice: number | null }[];
};

function makeDetail(retailPrice: number, discountRate = 0, isAutoPricing = false): Detail {
  return {
    productCode: "P-1",
    productName: "Resin Bear Figurine Asst",
    itemNumber: "XD0001513",
    barcode: "9333527859105",
    storePrice: { uuid: "price-1", storeCode: "1013", retailPrice, discountRate, isAutoPricing },
    clearancePrice: null,
    setCodes: [{ setCodeId: "set-id", setBarcode: "SET-1", setRetailPrice: 30 }],
    multiCodes: [{ uuid: "multi-uuid", setCodeId: "multi-id", barcode: "MULTI-1", retailPrice: null }],
  };
}

// 系统里已保存的价格是 11.99；店员在输入框里改成 9.99，还没点保存。
const systemDetail = makeDetail(11.99);
const draftDetail = makeDetail(9.99);
assert.equal(isStorePriceDirty(draftDetail, systemDetail), true, "改了零售价没保存 = 有未保存修改");
assert.equal(isStorePriceDirty(makeDetail(11.99), systemDetail), false, "内容一致 = 没有未保存修改");

/** 编译页面真实的 resolveSavedDetailForPrint；保存接口按场景替换，记录忙碌态与保存次数。 */
function createResolver(options: {
  detail: Detail | null;
  initialDetail: Detail | null;
  saving?: boolean;
  save?: () => Promise<Detail | null>;
}) {
  const events: string[] = [];
  const messages: string[] = [];
  const resolver = compileCallback<(action: string) => Promise<Detail | null>>("resolveSavedDetailForPrint", {
    useCallback: (callback: unknown) => callback,
    detail: options.detail,
    initialDetail: options.initialDetail,
    isStorePriceDirty,
    saving: options.saving ?? false,
    setSnackbarMessage: (message: string) => messages.push(message),
    t: (key: string) => key,
    setPrintingAction: (action: string | null) => events.push(`busy:${action}`),
    saveStorePriceDraft: async () => {
      events.push("save");
      return options.save ? options.save() : null;
    },
  });
  return { resolver, events, messages };
}

// ---------------------------------------------------------------------------
// 1. 打印前取详情：没草稿直接用；有草稿先保存，成功用回读详情，失败 / 正在保存都返回 null。
// ---------------------------------------------------------------------------
async function runResolverRegression() {
  const clean = createResolver({ detail: makeDetail(11.99), initialDetail: systemDetail });
  const cleanResult = await clean.resolver("product");
  assert.equal(cleanResult?.storePrice.retailPrice, 11.99, "没有未保存修改：直接用当前详情");
  assert.deepEqual(clean.events, [], "没有未保存修改：不保存、不改忙碌态");

  const readback = makeDetail(9.99);
  const saved = createResolver({ detail: draftDetail, initialDetail: systemDetail, save: async () => readback });
  assert.equal(await saved.resolver("product"), readback, "有未保存修改且保存成功：返回服务端回读的详情");
  assert.deepEqual(saved.events, ["busy:product", "save", "busy:null"], "保存期间忙碌态记在按下的打印键上，结束后清掉");

  const failed = createResolver({ detail: draftDetail, initialDetail: systemDetail, save: async () => null });
  assert.equal(await failed.resolver("product"), null, "保存失败：返回 null，调用方不打印");
  assert.deepEqual(failed.events, ["busy:product", "save", "busy:null"], "保存失败也要清掉忙碌态");

  const busy = createResolver({ detail: draftDetail, initialDetail: systemDetail, saving: true, save: async () => readback });
  assert.equal(await busy.resolver("product"), null, "底部「保存」还在提交：不打印");
  assert.deepEqual(busy.events, [], "正在保存时不并发再写一次");
  assert.deepEqual(busy.messages, ["messages.printWaitForSave"], "提示等保存完成后再打印");

  const empty = createResolver({ detail: null, initialDetail: null });
  assert.equal(await empty.resolver("product"), null, "还没有详情：返回 null");
  console.log("打印前先保存：取详情回归通过");
}

/** 记录各打印出口收到的参数；打印机本身不碰。 */
function createPrintRecorder() {
  const productLabels: { detail: Detail; options: Record<string, unknown> }[] = [];
  const codeLabels: { detail: Detail; target: Record<string, unknown> }[] = [];
  const discountLabels: Detail[] = [];
  return {
    productLabels,
    codeLabels,
    discountLabels,
    sendProductLabel: async (detail: Detail, options: Record<string, unknown>) => {
      productLabels.push({ detail, options });
      return true;
    },
    sendCodeLabel: async (detail: Detail, target: Record<string, unknown>) => {
      codeLabels.push({ detail, target });
      return true;
    },
    printDiscountLabel: async (detail: Detail) => {
      discountLabels.push(detail);
      return true;
    },
  };
}

function printDeps(resolver: (action: string) => Promise<Detail | null>, recorder: ReturnType<typeof createPrintRecorder>) {
  return {
    useCallback: (callback: unknown) => callback,
    resolveSavedDetailForPrint: resolver,
    setSnackbarMessage: () => undefined,
    t: (key: string) => key,
    setPrintingAction: () => undefined,
    getPrintedLabelCount: () => 0,
    smallLabel: false,
    activePrintFocus: null,
    resolveFocusLabelTarget,
    sendProductLabel: recorder.sendProductLabel,
    sendCodeLabel: recorder.sendCodeLabel,
    printDiscountLabel: recorder.printDiscountLabel,
    printBigDiscountLabel: async () => true,
    printClearanceLabel: async () => true,
    printQuantity: 1,
    quantitySingleUse: true,
    setPrintQuantity: () => undefined,
    showPrintFailure: () => undefined,
    handlePrintRef: { current: null },
  };
}

// ---------------------------------------------------------------------------
// 2. 价格页签的 Reg / Small / Disc 键：草稿保存成功才打印，打的是服务端回读的价格。
// ---------------------------------------------------------------------------
async function runHandlePrintRegression() {
  // 现场复现：输入框改成 9.99 不保存（这里让保存失败）→ 一张都不能打出去。
  {
    const { resolver } = createResolver({ detail: draftDetail, initialDetail: systemDetail, save: async () => null });
    const recorder = createPrintRecorder();
    const handlePrint = compileCallback<(kind: string, target?: Detail | null) => Promise<void>>(
      "handlePrint", printDeps(resolver, recorder));
    await handlePrint("product");
    await handlePrint("small");
    assert.equal(recorder.productLabels.length, 0, "保存失败：普通 / 小标签都不打印草稿价");
  }

  // 有折扣草稿时按 Disc：保存失败同样不打。
  {
    const discountDraft = makeDetail(11.99, 0.2);
    const { resolver } = createResolver({ detail: discountDraft, initialDetail: systemDetail, save: async () => null });
    const recorder = createPrintRecorder();
    const handlePrint = compileCallback<(kind: string) => Promise<void>>("handlePrint", printDeps(resolver, recorder));
    await handlePrint("discount");
    assert.equal(recorder.discountLabels.length, 0, "保存失败：折扣标签也不打印草稿折扣");
  }

  // 保存成功：用服务端回读的详情打印。自动定价开着时服务端会用策略价覆盖手填价，价签必须跟服务端一致。
  {
    const autoPricedReadback = makeDetail(11.99, 0, true);
    const { resolver, events } = createResolver({
      detail: { ...draftDetail, storePrice: { ...draftDetail.storePrice, isAutoPricing: true } },
      initialDetail: systemDetail,
      save: async () => autoPricedReadback,
    });
    const recorder = createPrintRecorder();
    const handlePrint = compileCallback<(kind: string) => Promise<void>>("handlePrint", printDeps(resolver, recorder));
    await handlePrint("product");
    assert.deepEqual(events.filter((event) => event === "save"), ["save"], "打印前先保存一次");
    assert.equal(recorder.productLabels.length, 1);
    assert.equal(recorder.productLabels[0].detail, autoPricedReadback, "打印用保存后回读的详情");
    assert.equal(recorder.productLabels[0].detail.storePrice.retailPrice, 11.99, "价签价 = 服务端保存的价，不是输入框里的 9.99");
  }

  // 「保存并打印」传入已保存的详情：不再重复保存。
  {
    const { resolver, events } = createResolver({ detail: draftDetail, initialDetail: systemDetail, save: async () => null });
    const recorder = createPrintRecorder();
    const handlePrint = compileCallback<(kind: string, target?: Detail | null) => Promise<void>>(
      "handlePrint", printDeps(resolver, recorder));
    const alreadySaved = makeDetail(9.99);
    await handlePrint("product", alreadySaved);
    assert.deepEqual(events, [], "传入已保存详情时不再走保存");
    assert.equal(recorder.productLabels[0]?.detail, alreadySaved, "用传入的已保存详情打印");
  }

  // 没有未保存修改：直接打当前详情，不碰保存接口。
  {
    const current = makeDetail(11.99);
    const { resolver, events } = createResolver({ detail: current, initialDetail: systemDetail });
    const recorder = createPrintRecorder();
    const handlePrint = compileCallback<(kind: string) => Promise<void>>("handlePrint", printDeps(resolver, recorder));
    await handlePrint("product");
    assert.deepEqual(events, [], "没有未保存修改不保存");
    assert.equal(recorder.productLabels[0]?.detail, current, "直接打印当前详情");
  }
  console.log("打印前先保存：价格页签打印键回归通过");
}

// ---------------------------------------------------------------------------
// 3. 码表行打印：多码价、套装折扣都跟主档门店价，主档有草稿同样先保存再打。
// ---------------------------------------------------------------------------
async function runCodeRowRegression() {
  const rowDeps = (resolver: (action: string) => Promise<Detail | null>, recorder: ReturnType<typeof createPrintRecorder>) => ({
    useCallback: (callback: unknown) => callback,
    detail: draftDetail,
    resolveSavedDetailForPrint: resolver,
    setSnackbarMessage: () => undefined,
    t: (key: string) => key,
    smallLabel: false,
    getMultiCodeItemId: (item: { setCodeId: string; uuid: string }) => item.setCodeId || item.uuid,
    resolveMultiCodeLabelPrice,
    sendCodeLabel: recorder.sendCodeLabel,
    sendProductLabel: recorder.sendProductLabel,
  });

  // 保存失败：多码行、套装行都不出纸。
  {
    const { resolver, events } = createResolver({ detail: draftDetail, initialDetail: systemDetail, save: async () => null });
    const recorder = createPrintRecorder();
    const handleMulti = compileCallback<(id: string) => Promise<void>>("handlePrintMultiCodeProduct", rowDeps(resolver, recorder));
    const handleSet = compileCallback<(id: string) => Promise<void>>("handlePrintSetCodeProduct", rowDeps(resolver, recorder));
    await handleMulti("multi-id");
    await handleSet("set-id");
    assert.equal(recorder.codeLabels.length, 0, "保存失败：多码行不打印草稿价");
    assert.equal(recorder.productLabels.length, 0, "保存失败：套装行不打印");
    assert.deepEqual(events.filter((event) => event.startsWith("busy:") && event !== "busy:null"),
      ["busy:multi:multi-id", "busy:set:set-id"], "保存期间转圈落在按下的那一行");
  }

  // 保存成功：多码价取回读的主档价，套装折扣取回读的主档折扣。
  {
    const readback = makeDetail(9.99, 0.1);
    const { resolver } = createResolver({ detail: draftDetail, initialDetail: systemDetail, save: async () => readback });
    const recorder = createPrintRecorder();
    const handleMulti = compileCallback<(id: string) => Promise<void>>("handlePrintMultiCodeProduct", rowDeps(resolver, recorder));
    const handleSet = compileCallback<(id: string) => Promise<void>>("handlePrintSetCodeProduct", rowDeps(resolver, recorder));
    await handleMulti("multi-id");
    assert.equal(recorder.codeLabels[0]?.detail, readback, "多码行用回读详情打印");
    assert.deepEqual(recorder.codeLabels[0]?.target, {
      kind: "multi", codeId: "multi-id", barcode: "MULTI-1", retailPrice: 9.99, discountRate: 0.1,
    }, "多码条码 + 回读的主档价与折扣");
    await handleSet("set-id");
    assert.equal(recorder.productLabels[0]?.detail, readback, "套装行用回读详情打印");
    assert.equal(recorder.productLabels[0]?.options.retailPrice, 30, "套装行价格仍是套装价");
    assert.equal(recorder.productLabels[0]?.options.discountRate, 0.1, "套装折扣取回读的主档折扣");
  }
  console.log("打印前先保存：码表行打印回归通过");
}

async function main() {
  await runResolverRegression();
  await runHandlePrintRegression();
  await runCodeRowRegression();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
