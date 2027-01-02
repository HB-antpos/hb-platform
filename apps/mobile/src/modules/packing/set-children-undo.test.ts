import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { normalizeCartonDetail, normalizeCartonLookup, normalizePalletDetail } from "./api-normalization";
import { packingErrorMessage, setChildErrorMessage, undoErrorMessage } from "./packing-errors";
import {
  defaultLookupPart,
  findCartonItemByCode,
  lookupPartOptions,
  lookupPartQuantity,
  scanRequestBody,
  scannedPartOf,
  setChildLabel,
  setChildParts,
  setChildSummary,
  setPartQuantity,
  setPartQuantityRequest,
  setQuantityRequestBody,
  wholeSetQuantity,
} from "./packing-logic";

// 分店库存第 4 批：装箱时套装可以选子项、调货可以撤销发出 / 撤销签收。
// 这两样只有启用了库存的分店才有；下面一半的断言是在证明「没启用库存的分店、旧后端，请求和界面用到的数据和原来一样」。

const read = (path: string) => readFile(resolve(process.cwd(), path), "utf8");

const base = {
  originCode: "S01",
  originName: "Sunnybank",
  ownerCode: "S01",
  ownerName: "Sunnybank",
  createdByName: "Lily",
  createdAtUtc: "2026-11-13T04:30:00",
  updatedAtUtc: "2026-11-13T04:32:00",
};

/** 没启用库存的分店 / 旧后端返回的箱：商品行里没有子项，箱上没有撤销标记。 */
const plainCarton = {
  ...base,
  cartonGuid: "c-1",
  cartonNo: "BX2611130042",
  status: 1,
  destination: { destinationType: 2, code: "S02", name: "Inala" },
  skuCount: 1,
  pieceCount: 24,
  items: [
    {
      productCode: "P1",
      itemNumber: "HB23817",
      productName: "Mug",
      barcode: "9345678123457",
      quantity: 24,
      middlePackageQuantity: 12,
      updatedAtUtc: "2026-11-13T04:32:00",
    },
  ],
};

/** 启用了库存的分店装的套装：3 个子项，红 2 件、蓝 1 件、绿没分，另有 3 件没分子项。 */
const setRow = {
  productCode: "SET1",
  itemNumber: "HB900-01",
  productName: "Basket set",
  barcode: "9300000000017",
  quantity: 6,
  middlePackageQuantity: 6,
  updatedAtUtc: "2026-11-13T04:33:00",
  children: [
    { setCodeId: "sc-red", itemNumber: "HB900-01A", barcode: "9300000000024", quantity: 2 },
    { setCodeId: "sc-blue", itemNumber: "HB900-01B", barcode: "9300000000031", quantity: 1 },
    { setCodeId: "sc-green", itemNumber: null, barcode: "9300000000048", quantity: 0 },
  ],
  unassignedQuantity: 3,
};
const trackedCarton = { ...plainCarton, skuCount: 2, pieceCount: 30, items: [...plainCarton.items, setRow] };

test("归一化：旧后端 / 没启用库存的分店没有新字段，补成「没有子项、不能撤销」", () => {
  const carton = normalizeCartonDetail({ success: true, data: plainCarton });
  assert.deepEqual(carton.items[0].children, []);
  assert.equal(carton.items[0].unassignedQuantity, null);
  assert.equal(carton.canUndoDispatch, false);
  assert.equal(carton.canUndoReceive, false);

  // 后端省略空字段：null 和没有这个键一样处理。
  const explicitNull = normalizeCartonDetail({
    ...plainCarton,
    items: [{ ...plainCarton.items[0], children: null, unassignedQuantity: null }],
    canUndoDispatch: null,
    canUndoReceive: null,
  });
  assert.deepEqual(explicitNull.items[0].children, []);
  assert.equal(explicitNull.canUndoDispatch, false);

  const lookup = normalizeCartonLookup({ cartonGuid: "c-1", product: plainCarton.items[0], quantityInCarton: 24, isCaseCode: false });
  assert.deepEqual(lookup.children, []);
  assert.equal(lookup.matchedSetCodeId, null);

  const pallet = normalizePalletDetail({
    ...base,
    palletGuid: "p-1",
    palletNo: "PL2611130007",
    status: 2,
    destination: { destinationType: 2, code: "S02", name: "Inala" },
    cartonCount: 0,
    cartons: [],
  });
  assert.equal(pallet.canUndoDispatch, false);
  assert.equal(pallet.canUndoReceive, false);
});

test("归一化：启用了库存的分店带着子项和撤销标记", () => {
  const carton = normalizeCartonDetail({ ...trackedCarton, canUndoDispatch: true });
  const row = carton.items[1];
  assert.deepEqual(
    row.children.map((child) => [child.setCodeId, child.itemNumber, child.barcode, child.quantity]),
    [
      ["sc-red", "HB900-01A", "9300000000024", 2],
      ["sc-blue", "HB900-01B", "9300000000031", 1],
      ["sc-green", null, "9300000000048", 0],
    ],
  );
  assert.equal(row.unassignedQuantity, 3);
  assert.equal(carton.canUndoDispatch, true);
  assert.equal(carton.canUndoReceive, false, "服务端只在可以的时候输出 true，没输出就是不可以");

  const lookup = normalizeCartonLookup({
    cartonGuid: "c-1",
    product: setRow,
    quantityInCarton: 6,
    isCaseCode: false,
    children: setRow.children,
    matchedSetCodeId: "sc-blue",
  });
  assert.equal(lookup.children.length, 3);
  assert.equal(lookup.matchedSetCodeId, "sc-blue");

  const pallet = normalizePalletDetail({
    ...base,
    palletGuid: "p-1",
    palletNo: "PL2611130007",
    status: 2,
    destination: { destinationType: 2, code: "S02", name: "Inala" },
    cartonCount: 0,
    cartons: [],
    canUndoReceive: true,
  });
  assert.equal(pallet.canUndoReceive, true);
  assert.equal(pallet.canUndoDispatch, false);
});

test("请求体：没指定子项时和原来一字不差，指定了才多一个 setCodeId", () => {
  // 原来扫码装入发的就是这三样；设置数量发的只有 quantity。
  assert.deepEqual(scanRequestBody({ code: "9345678123457", productCode: null, quantity: 1 }), {
    code: "9345678123457",
    productCode: null,
    quantity: 1,
  });
  assert.deepEqual(scanRequestBody({ code: null, productCode: "P1", quantity: 12, setCodeId: undefined }), {
    code: null,
    productCode: "P1",
    quantity: 12,
  });
  assert.deepEqual(scanRequestBody({ productCode: "P1", quantity: 5, setCodeId: null }), { productCode: "P1", quantity: 5 });
  assert.equal("setCodeId" in scanRequestBody({ productCode: "P1", quantity: 5 }), false);
  assert.deepEqual(setQuantityRequestBody(5), { quantity: 5 });
  assert.deepEqual(setQuantityRequestBody(0, null), { quantity: 0 });
  assert.deepEqual(setQuantityRequestBody(5, ""), { quantity: 5 }, "设置数量时空串就是改合计，和不带一样");

  // 指定了子项；装入时空串表示「明确按整套」，要带上（不带的话服务端会按扫到的码自己认子项）。
  assert.deepEqual(scanRequestBody({ productCode: "SET1", quantity: 2, setCodeId: "sc-red" }), {
    productCode: "SET1",
    quantity: 2,
    setCodeId: "sc-red",
  });
  assert.deepEqual(scanRequestBody({ productCode: "SET1", quantity: 2, setCodeId: "" }), { productCode: "SET1", quantity: 2, setCodeId: "" });
  assert.deepEqual(setQuantityRequestBody(4, "sc-red"), { quantity: 4, setCodeId: "sc-red" });
});

test("接口：装入和设置数量走上面两个请求体；撤销是四个新地址，不带请求内容", async () => {
  const api = await read("src/modules/packing/api.ts");
  assert.match(api, /apiClient\.post\(carton\(cartonGuid, "\/scan"\), scanRequestBody\(input\)\)/);
  assert.match(api, /setQuantityRequestBody\(quantity, setCodeId\)/);
  for (const [name, path] of [
    ["undoDispatchCarton", 'carton(cartonGuid, "/undo-dispatch")'],
    ["undoReceiveCarton", 'carton(cartonGuid, "/undo-receive")'],
    ["undoDispatchPallet", 'pallet(palletGuid, "/undo-dispatch")'],
    ["undoReceivePallet", 'pallet(palletGuid, "/undo-receive")'],
  ]) {
    const start = api.indexOf(`export async function ${name}(`);
    assert.ok(start >= 0, `${name} 存在`);
    const body = api.slice(start, api.indexOf("\n}\n", start));
    assert.ok(body.includes(`apiClient.post(${path}, {})`), `${name} 调的是 ${path}`);
  }
});

test("套装分布：子项按接口顺序，最后是没分子项的整套；不记子项的商品什么都没有", () => {
  const carton = normalizeCartonDetail(trackedCarton);
  const [mug, set] = carton.items;

  // 不记子项：所有结果都是「空」，界面上不多画任何东西。
  assert.equal(wholeSetQuantity(mug), 0);
  assert.deepEqual(setChildParts(mug), []);
  assert.deepEqual(setChildParts(mug, { includeEmpty: true }), []);
  assert.equal(setChildSummary(mug, "整套"), null);

  assert.equal(wholeSetQuantity(set), 3);
  assert.equal(wholeSetQuantity({ ...set, unassignedQuantity: null }), 3, "接口没给就自己减");
  assert.equal(wholeSetQuantity({ ...set, quantity: 2, unassignedQuantity: null }), 0, "不会小于 0");
  assert.deepEqual(
    setChildParts(set).map((part) => [part.setCodeId, part.label, part.quantity]),
    [
      ["sc-red", "HB900-01A", 2],
      ["sc-blue", "HB900-01B", 1],
      [null, null, 3],
    ],
    "只读列表只列有件数的",
  );
  assert.deepEqual(
    setChildParts(set, { includeEmpty: true }).map((part) => [part.label, part.quantity]),
    [
      ["HB900-01A", 2],
      ["HB900-01B", 1],
      ["9300000000048", 0],
      [null, 3],
    ],
    "要往上加的时候 0 件的也列出来；没有货号的子项用条码",
  );
  assert.equal(setChildSummary(set, "整套"), "HB900-01A ×2 · HB900-01B ×1 · 整套 ×3");
  assert.equal(setChildLabel({ setCodeId: "sc-x", itemNumber: " ", barcode: null }), "sc-x", "货号条码都没有时用编号");

  assert.equal(setPartQuantity(set, "sc-red"), 2);
  assert.equal(setPartQuantity(set, "SC-RED"), 2, "编号不分大小写");
  assert.equal(setPartQuantity(set, "sc-green"), 0);
  assert.equal(setPartQuantity(set, "nope"), 0);
  assert.equal(setPartQuantity(set, null), 3);
});

test("改某一部分的件数：子项带编号设它自己的件数，整套那一部分改的是合计", () => {
  const set = normalizeCartonDetail(trackedCarton).items[1];
  assert.deepEqual(setPartQuantityRequest(set, "sc-red", 5), { quantity: 5, setCodeId: "sc-red", totalAfter: 9 });
  assert.deepEqual(setPartQuantityRequest(set, "sc-green", 4), { quantity: 4, setCodeId: "sc-green", totalAfter: 10 });
  assert.deepEqual(setPartQuantityRequest(set, "sc-blue", 0), { quantity: 0, setCodeId: "sc-blue", totalAfter: 5 });
  // 整套 3 → 1：合计 = 子项 3 件 + 整套 1 件；请求里没有子项编号，服务端按「改合计」处理。
  assert.deepEqual(setPartQuantityRequest(set, null, 1), { quantity: 4, setCodeId: null, totalAfter: 4 });
  assert.deepEqual(setPartQuantityRequest(set, null, 0), { quantity: 3, setCodeId: null, totalAfter: 3 }, "合计不会比已分到子项的少");
  // 最后一件也减掉：合计为 0，调用方要先问要不要删除这个商品。
  const lastOne = { ...set, quantity: 1, unassignedQuantity: 0, children: [{ ...set.children[0], quantity: 1 }] };
  assert.equal(setPartQuantityRequest(lastOne, "sc-red", 0).totalAfter, 0);
});

test("刚装入的记在了哪一部分：比较装入前后的分布", () => {
  const set = normalizeCartonDetail(trackedCarton).items[1];
  const grow = (setCodeId: string, by: number) => ({
    ...set,
    quantity: set.quantity + by,
    children: set.children.map((child) => (child.setCodeId === setCodeId ? { ...child, quantity: child.quantity + by } : child)),
  });
  assert.deepEqual(scannedPartOf(set, grow("sc-blue", 1)), { setCodeId: "sc-blue" });
  assert.deepEqual(scannedPartOf(set, grow("sc-green", 6)), { setCodeId: "sc-green" });
  assert.deepEqual(scannedPartOf(set, { ...set, quantity: 7, unassignedQuantity: 4 }), { setCodeId: null }, "只有整套那一部分变多");
  // 第一次进箱：之前没有这一行。
  const first = { ...set, quantity: 1, unassignedQuantity: 0, children: set.children.map((child, index) => ({ ...child, quantity: index === 0 ? 1 : 0 })) };
  assert.deepEqual(scannedPartOf(null, first), { setCodeId: "sc-red" });
  assert.deepEqual(scannedPartOf(null, { ...first, children: first.children.map((child) => ({ ...child, quantity: 0 })), unassignedQuantity: 1 }), {
    setCodeId: null,
  });
  // 看不出来的都不标：没变多（覆盖成更少的数）、同时多了两处、不记子项。
  assert.equal(scannedPartOf(set, set), null);
  assert.equal(scannedPartOf(grow("sc-red", 2), set), null);
  assert.equal(scannedPartOf(set, { ...grow("sc-red", 1), quantity: 8, unassignedQuantity: 4 }), null);
  assert.equal(scannedPartOf(null, normalizeCartonDetail(trackedCarton).items[0]), null);
  assert.equal(scannedPartOf(set, null), null);
});

test("输件数的弹层：默认选扫到的子项，它排最前；「已有」按选中的那一部分算", () => {
  const lookup = normalizeCartonLookup({
    cartonGuid: "c-1",
    product: setRow,
    quantityInCarton: 6,
    isCaseCode: false,
    children: setRow.children,
    matchedSetCodeId: "sc-blue",
  });
  assert.equal(defaultLookupPart(lookup), "sc-blue");
  assert.deepEqual(
    lookupPartOptions(lookup).map((part) => [part.setCodeId, part.quantity]),
    [
      ["sc-blue", 1],
      [null, 3],
      ["sc-red", 2],
      ["sc-green", 0],
    ],
  );
  assert.equal(lookupPartQuantity(lookup, "sc-blue"), 1);
  assert.equal(lookupPartQuantity(lookup, "sc-green"), 0);
  assert.equal(lookupPartQuantity(lookup, null), 3);

  // 扫的是套装自己的码：默认整套，整套排最前。
  const byParent = { ...lookup, matchedSetCodeId: null };
  assert.equal(defaultLookupPart(byParent), null);
  assert.deepEqual(lookupPartOptions(byParent).map((part) => part.setCodeId), [null, "sc-red", "sc-blue", "sc-green"]);
  assert.equal(defaultLookupPart({ ...lookup, matchedSetCodeId: "gone" }), null, "子项已经不在现役列表里就按整套");

  // 不记子项的商品：没有这一排，「已有」就是箱里的合计，和原来一样。
  const plain = normalizeCartonLookup({ cartonGuid: "c-1", product: plainCarton.items[0], quantityInCarton: 24, isCaseCode: false });
  assert.deepEqual(lookupPartOptions(plain), []);
  assert.equal(defaultLookupPart(plain), null);
  assert.equal(lookupPartQuantity(plain, null), 24);
});

test("按码找箱内商品：只认商品自己的条码 / 货号 / 编码，和原来一样；子项的码不在客户端预判", () => {
  const items = normalizeCartonDetail(trackedCarton).items;
  assert.equal(findCartonItemByCode(items, "9300000000017")?.productCode, "SET1", "套装自己的条码");
  assert.equal(findCartonItemByCode(items, "9345678123457")?.productCode, "P1");
  assert.equal(findCartonItemByCode(items, "0000"), null);
  // 子项的码可能同时是另一个商品的条码或货号，而服务端先认商品主档、没有才认套装码：
  // 客户端要是猜成箱里的这个套装，「按中包」会把它的中包数提交到那个别的商品上。
  // 所以不预判：先装 1 件、由服务端认出商品和子项，再按实际商品的中包数补齐（补的几件记在同一个子项上）。
  assert.equal(findCartonItemByCode(items, "9300000000031"), null, "子项条码");
  assert.equal(findCartonItemByCode(items, "hb900-01a"), null, "子项货号");
  // 没有子项的箱：结果和原来一样。
  const plainItems = normalizeCartonDetail(plainCarton).items;
  assert.equal(findCartonItemByCode(plainItems, "HB23817")?.productCode, "P1");
  assert.equal(findCartonItemByCode(plainItems, "9300000000031"), null);
});

test("连着改同一个套装的两行：每一步都按上一步之后的分布算，合计才对", () => {
  const child = (quantity: number) => ({ setCodeId: "sc-red", itemNumber: "HB900-01A", barcode: null, quantity });
  // 红 2 件、整套 3 件，合计 5。先把红减 1 件，紧接着把整套加 1 件。
  const start = { quantity: 5, children: [child(2)], unassignedQuantity: 3 };
  assert.deepEqual(setPartQuantityRequest(start, "sc-red", setPartQuantity(start, "sc-red") - 1), {
    quantity: 1,
    setCodeId: "sc-red",
    totalAfter: 4,
  });
  // 第一步回来之后的分布：红 1、整套 3、合计 4。第二步按它算，整套 4、合计 5。
  const afterFirst = { quantity: 4, children: [child(1)], unassignedQuantity: 3 };
  assert.deepEqual(setPartQuantityRequest(afterFirst, null, setPartQuantity(afterFirst, null) + 1), {
    quantity: 5,
    setCodeId: null,
    totalAfter: 5,
  });
  // 整套那一行提交的是合计：要是拿第一步之前的分布算，合计成了 6，整套凭空多出 1 件。
  // 所以装箱页把「读最新分布、算请求」放在排队的任务里（见下面界面那条测试）。
  assert.equal(setPartQuantityRequest(start, null, setPartQuantity(start, null) + 1).quantity, 6);
});

test("报错文案：原有错误码一条没变；新错误码中文用服务端的说明，英文用固定文案；撤销时共用的错误码换成说撤销的那一句", () => {
  const t = (key: string) => key;
  const failure = (status: number, errorCode: string | null, message?: string) => ({
    isAxiosError: true,
    response: { status, data: { success: false, ...(errorCode ? { errorCode } : {}), ...(message ? { message } : {}) } },
  });

  // 原有错误码：中英文都是各自的固定文案，和原来一样。
  for (const code of ["NOT_IN_TRANSIT", "CARTON_ON_PALLET", "PACKING_NOT_ALLOWED", "QUANTITY_OUT_OF_RANGE"]) {
    assert.equal(packingErrorMessage(failure(409, code, "服务端的说明"), t, "zh"), `errors.${code}`);
    assert.equal(packingErrorMessage(failure(409, code, "服务端的说明"), t, "en"), `errors.${code}`);
  }
  // 不认识的错误码：和原来一样，中文显示服务端的说明，英文用通用文案。
  assert.equal(packingErrorMessage(failure(409, "SOMETHING_NEW", "服务端的说明"), t, "zh"), "服务端的说明");
  assert.equal(packingErrorMessage(failure(409, "SOMETHING_NEW", "服务端的说明"), t, "en"), "errors.generic");

  // 新错误码：服务端的说明里带着件数、订单号，中文直接显示；英文显示对应的固定文案，不再是「操作失败」。
  const exceed = failure(409, "SET_CHILDREN_EXCEED", "这个套装已经分到子项的有 3 件，请先按子项减少");
  assert.equal(packingErrorMessage(exceed, t, "zh"), "这个套装已经分到子项的有 3 件，请先按子项减少");
  assert.equal(packingErrorMessage(exceed, t, "en"), "errors.SET_CHILDREN_EXCEED");
  for (const code of [
    "UNDO_NOT_AVAILABLE",
    "NOT_RECEIVED",
    "CHANGED_AFTER_RECEIVE",
    "PALLET_PARTLY_RECEIVED",
    "ORDER_RECEIVED_IN_STOCK",
    "ORDER_NOT_RECEIVED_IN_STOCK",
    "CARTON_ON_CHANGED_PALLET",
  ]) {
    assert.equal(packingErrorMessage(failure(409, code, "服务端的说明"), t, "zh"), "服务端的说明");
    assert.equal(packingErrorMessage(failure(409, code, "服务端的说明"), t, "en"), `errors.${code}`);
    assert.equal(packingErrorMessage(failure(409, code), t, "zh"), `errors.${code}`, "服务端没带说明时用固定文案");
    assert.equal(undoErrorMessage(failure(409, code, "服务端的说明"), t, "en"), `errors.${code}`, "撤销时这些错误码和平时一样");
  }

  // 按子项装、按子项改件数：界面上的子项过期时服务端用的是通用的 INVALID_REQUEST。
  // 这两条路径上中文显示服务端那一句，英文用固定文案；平时的提示一个字没变，其余错误码也和平时一样。
  const stale = failure(400, "INVALID_REQUEST", "这个子项不属于该套装，请刷新后重试");
  assert.equal(packingErrorMessage(stale, t, "zh"), "errors.INVALID_REQUEST");
  assert.equal(packingErrorMessage(stale, t, "en"), "errors.INVALID_REQUEST");
  assert.equal(setChildErrorMessage(stale, t, "zh"), "这个子项不属于该套装，请刷新后重试");
  assert.equal(setChildErrorMessage(stale, t, "en"), "setChild.stale");
  assert.equal(setChildErrorMessage(failure(400, "INVALID_REQUEST"), t, "zh"), "setChild.stale", "服务端没带说明时用固定文案");
  assert.equal(setChildErrorMessage(exceed, t, "zh"), packingErrorMessage(exceed, t, "zh"));
  assert.equal(setChildErrorMessage(exceed, t, "en"), "errors.SET_CHILDREN_EXCEED");
  assert.equal(setChildErrorMessage(failure(400, "QUANTITY_OUT_OF_RANGE", "单个商品数量超出上限"), t, "zh"), "errors.QUANTITY_OUT_OF_RANGE");

  // 撤销时：这三种情况原来的文案说的是签收 / 移出托盘 / 打包权限，换成说撤销的。
  assert.equal(undoErrorMessage(failure(409, "NOT_IN_TRANSIT", "这只箱不在路上，不能撤销发出"), t, "zh"), "这只箱不在路上，不能撤销发出");
  assert.equal(undoErrorMessage(failure(409, "NOT_IN_TRANSIT", "这只箱不在路上，不能撤销发出"), t, "en"), "undo.errors.notInTransit");
  assert.equal(undoErrorMessage(failure(409, "NOT_IN_TRANSIT"), t, "zh"), "undo.errors.notInTransit");
  assert.equal(undoErrorMessage(failure(409, "CARTON_ON_PALLET", "该箱在托盘上，请撤销整个托盘的发出"), t, "en"), "undo.errors.cartonOnPallet");
  assert.equal(undoErrorMessage(failure(403, "PACKING_NOT_ALLOWED", "没有撤销的权限"), t, "zh"), "没有撤销的权限");
  assert.equal(undoErrorMessage(failure(403, "PACKING_NOT_ALLOWED", "没有撤销的权限"), t, "en"), "undo.errors.denied");
  assert.equal(undoErrorMessage(failure(403, null, "Forbidden"), t, "zh"), "undo.errors.denied", "没带业务错误码的 403 只有技术信息，用固定文案");
});

test("中英文案：新加的键两边都有，错误码各有一条", async () => {
  const [zh, en] = await Promise.all(
    ["zh", "en"].map(async (language) => JSON.parse(await read(`src/locales/${language}/screens/packing.json`)) as Record<string, Record<string, unknown>>),
  );
  for (const locale of [zh, en]) {
    for (const code of [
      "SET_CHILDREN_EXCEED",
      "UNDO_NOT_AVAILABLE",
      "NOT_RECEIVED",
      "CHANGED_AFTER_RECEIVE",
      "PALLET_PARTLY_RECEIVED",
      "ORDER_RECEIVED_IN_STOCK",
      "ORDER_NOT_RECEIVED_IN_STOCK",
      "CARTON_ON_CHANGED_PALLET",
    ]) {
      assert.equal(typeof locale.errors[code], "string", code);
    }
    assert.deepEqual(Object.keys(locale.undo.errors as object).sort(), ["cartonOnPallet", "denied", "notInTransit"]);
  }
  assert.deepEqual(Object.keys(zh.setChild).sort(), Object.keys(en.setChild).sort());
  assert.deepEqual(Object.keys(zh.undo).sort(), Object.keys(en.undo).sort());
  // 原有的两条文案没动：它们说的是签收和移出托盘，别的操作还在用。
  assert.equal(zh.errors.NOT_IN_TRANSIT, "这批货不在路上，不能签收");
  assert.equal(zh.errors.CARTON_ON_PALLET, "这只箱已在托盘上，去向和位置跟随托盘；请先把箱移出托盘");
});

test("界面：撤销入口只认服务端给的标记，再加上和重新开箱 / 开托同一档的权限；新界面都以「有子项」为条件", async () => {
  const [cartonScreen, readOnly, sealed, palletScreen, palletReadOnly, confirmSheet, productViews, padSheet, entrySheets] =
    await Promise.all(
      [
        "src/modules/packing/screens/CartonScreen.tsx",
        "src/modules/packing/screens/CartonReadOnlyView.tsx",
        "src/modules/packing/screens/CartonSealedView.tsx",
        "src/modules/packing/screens/PalletScreen.tsx",
        "src/modules/packing/screens/PalletReadOnlyView.tsx",
        "src/modules/packing/components/ScanConfirmSheet.tsx",
        "src/modules/packing/components/ProductViews.tsx",
        "src/modules/case-code/QuantityPadSheet.tsx",
        "src/modules/packing/components/EntrySheets.tsx",
      ].map(read),
    );

  // 撤销发出：发出方、箱还在路上；撤销签收：接收方、签收后原样没动。
  assert.match(readOnly, /const showUndoDispatch = mode === "outgoing" && carton\.canUndoDispatch && canUndo;/);
  assert.match(cartonScreen, /canUndo=\{scope\.canReopenAt\(carton\.ownerCode\)\}/);
  assert.match(sealed, /\{carton\.canUndoReceive && canReopen \? \(/);
  assert.match(palletScreen, /onUndoDispatch=\{pallet\.canUndoDispatch && scope\.canReopenAt\(pallet\.ownerCode\) \? \(\) => undo\("dispatch"\) : undefined\}/);
  assert.match(palletScreen, /\{pallet\.canUndoReceive && scope\.canReopenAt\(pallet\.ownerCode\) \? \(/);
  assert.match(palletReadOnly, /\{mode === "outgoing" && onUndoDispatch \? \(/);
  // 撤销都要先确认，失败用说撤销的那套文案。
  for (const source of [readOnly, sealed, palletScreen]) {
    assert.match(source, /Alert\.alert\(t\(/);
    assert.match(source, /undoErrorMessage\(error, t, language\)/);
  }

  // 套装子项：没有子项（没启用库存的分店、旧后端、不是套装）时这些分支都不走。
  assert.match(confirmSheet, /const tracked = lookup\.children\.length > 0 && !request\.editing;/);
  assert.match(confirmSheet, /extra=\{tracked \? <SetPartPicker /);
  assert.match(confirmSheet, /onConfirm\(tracked \? \{ \.\.\.choice, setCodeId: part \} : choice\)/);
  assert.match(cartonScreen, /const tracked = item\.children\.length > 0;/);
  assert.match(cartonScreen, /const tracked = part !== undefined;/);
  assert.match(productViews, /\{note \? <Text style=\{styles\.rowCodes\}>/);
  // 改套装某一部分的件数：先排队，轮到了再读箱里最新的分布、算请求（整套那一行提交的是合计，拿旧分布算会记错）。
  assert.match(
    cartonScreen,
    /const changePart = \(item: PackCartonItem, part: PackSetPart, change: \{ quantity: number \} \| \{ delta: number \}\) =>\s+enqueue\(async \(\) => \{\s+const latest = cartonRef\.current\.items\.find/,
  );
  // 按子项装、按子项改件数失败：用说子项的那一句；别的路径还是平时的提示。
  assert.equal(cartonScreen.match(/setChildErrorMessage/g)?.length, 3, "引入一处、用两处");
  assert.match(cartonScreen, /failScan\(error, setChildErrorMessage\)/);
  assert.match(cartonScreen, /const describe = choice\.setCodeId !== undefined \? setChildErrorMessage : packingErrorMessage;/);
  // 共用的数字键盘弹层：多出来的那一块不传就不画；没有累加 / 覆盖切换时一律按累加。
  assert.match(padSheet, /\{extra\}/);
  assert.match(padSheet, /const mode: QuantityPadMode = modes \? pickedMode : "add";/);
  // 共用的输件数弹层：输入 0 时按钮默认还是「删除这个商品」；只有改套装某一部分的那一个弹层传自己的说法，
  // 而且只在这一部分归 0 之后商品还在箱里时才传（和 changePart 判断要不要问删除用的是同一个算法）。
  assert.match(entrySheets, /value === 0 \? zeroLabel \?\? t\("quantity\.remove"\) : t\("quantity\.confirm", \{ count: value \?\? 0 \}\)/);
  assert.equal(cartonScreen.match(/zeroLabel=/g)?.length, 1);
  assert.match(
    cartonScreen,
    /editPart && setPartQuantityRequest\(editPart\.item, editPart\.part\.setCodeId, 0\)\.totalAfter > 0\s+\? t\("quantity\.confirm", \{ count: 0 \}\)\s+: undefined/,
  );
});
