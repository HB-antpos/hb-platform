import assert from "node:assert/strict";
import test from "node:test";

import {
  SPECIAL_PRODUCT_CATEGORY_ASSIGN_CONFLICT_CODE,
  SPECIAL_PRODUCT_CATEGORY_NOT_FOUND_CODE,
  SPECIAL_PRODUCT_CATEGORY_ORDER_CONFLICT_CODE,
  type SpecialProductCategoriesRemotePort,
  type SpecialProductCategoriesRepositoryPort,
  type SpecialProductCategory,
  type SpecialProductCategoryAssignment,
  type SpecialProductCategoryLocalSnapshot,
  type SpecialProductCategorySnapshot,
} from "@hb/pos-domain/core/contracts/special-product-categories";
import {
  SPECIAL_PRODUCTS_ADD_TO_CART_PERMISSION,
  SPECIAL_PRODUCTS_MANAGE_PERMISSION,
  SPECIAL_PRODUCTS_VIEW_PERMISSION,
} from "@hb/pos-domain/features/special-products/special-products-authorization";
import { HbposApiError } from "@hb/pos-api-client/transport";

import {
  SpecialProductsPresenter,
  type SpecialProductsAuthorizationPort,
} from "./special-products-presenter";

import type {
  SpecialProductDownloadPage,
  SpecialProductItem,
  SpecialProductsRemotePort,
  SpecialProductsRepositoryPort,
} from "@/core/contracts";

const ALL_PERMISSIONS = [
  SPECIAL_PRODUCTS_VIEW_PERMISSION,
  SPECIAL_PRODUCTS_MANAGE_PERMISSION,
  SPECIAL_PRODUCTS_ADD_TO_CART_PERMISSION,
] as const;

/** 本机顺序 A B C D E；分类 C1（气球）= [C, A]（服务器顺序 C 在前），C2（贺卡）= [B]，D / E 未分类。 */
function fixture() {
  const harness = createHarness({
    items: ["A", "B", "C", "D", "E"].map((code) => product(code)),
    snapshot: snapshot({
      assignments: [
        { categoryId: "C1", productCode: "A", sortOrder: 1 },
        { categoryId: "C1", productCode: "C", sortOrder: 0 },
        { categoryId: "C2", productCode: "B", sortOrder: 0 },
      ],
    }),
  });
  return harness;
}

test("没有任何分类时一切与分类功能上线前一致：列表 = 本机顺序，选中恒为全部", async () => {
  const harness = createHarness({
    items: [product("A"), product("B")],
    snapshot: snapshot({ assignments: [], categories: [] }),
  });
  await harness.presenter.load();

  const state = harness.presenter.getState();
  assert.equal(state.categories.length, 0);
  assert.equal(state.selectedCategoryId, "all");
  assert.equal(state.visibleItems, state.items);
  assert.deepEqual(state.categoryCounts, {
    all: 2,
    byCategory: {},
    uncategorized: 2,
  });

  // 没分类：选中任何分类都被忽略；本机排序照旧（saveOrder，不请求服务器）。
  harness.presenter.selectCategory("C1");
  assert.equal(harness.presenter.getState().selectedCategoryId, "all");
  await harness.presenter.reorder("A", 1);
  assert.deepEqual(harness.repository.saveOrderCalls, [["B", "A"]]);
  assert.equal(harness.categoriesRemote.setOrderCalls.length, 0);
  assert.equal(harness.presenter.getState().statusCode, "reorder-complete");
});

test("不提供 categories 选项时不拉取、不读本机分类，所有分类方法无副作用", async () => {
  const repository = new MemoryItemsRepository([product("A")]);
  const presenter = new SpecialProductsPresenter({
    addToCart: { add: async (item) => ({ kind: "added", lineId: item.productCode }) },
    initialOnline: true,
    permissions: ALL_PERMISSIONS,
    remote: new MemoryItemsRemote(),
    repository,
    storeCode: "S1",
  });
  await presenter.load();
  presenter.selectCategory("C1");
  await presenter.assignToCategory("A", "C1");

  assert.equal(presenter.getState().visibleItems, presenter.getState().items);
  assert.equal(presenter.getState().statusCode, "assign-failed");
});

test("进页面：先读本机快照（离线可用），在线后台拉一次并落库", async () => {
  const harness = createHarness({
    items: [product("A"), product("B")],
    localSnapshot: {
      categories: [category("C1", "Old", 0)],
      assignments: [{ categoryId: "C1", productCode: "A", sortOrder: 0 }],
    },
    snapshot: snapshot({
      assignments: [{ categoryId: "C2", productCode: "A", sortOrder: 0 }],
    }),
    online: false,
  });

  await harness.presenter.load();
  // 离线：只有本机快照，不请求服务器。
  assert.deepEqual(
    harness.presenter.getState().categories.map((item) => item.categoryId),
    ["C1"],
  );
  assert.equal(harness.categoriesRemote.getCalls, 0);

  // 路由随后发布真实网络状态：恢复在线 → 后台拉取一次。
  harness.presenter.setOnline(true);
  await harness.settle();
  assert.equal(harness.categoriesRemote.getCalls, 1);
  assert.deepEqual(
    harness.presenter.getState().categories.map((item) => item.categoryId),
    ["C1", "C2"],
  );
  assert.equal(harness.categoriesRepository.replaceCalls.length, 1);

  // 已同步成功：再次 load 不重复拉取；掉线再恢复才会重新拉。
  await harness.presenter.load();
  await harness.settle();
  assert.equal(harness.categoriesRemote.getCalls, 1);
  harness.presenter.setOnline(false);
  harness.presenter.setOnline(true);
  await harness.settle();
  assert.equal(harness.categoriesRemote.getCalls, 2);
});

test("拉取分类失败静默：列表与状态不受影响，下次 load 重试", async () => {
  const harness = createHarness({
    items: [product("A")],
    online: true,
    snapshot: snapshot(),
  });
  harness.categoriesRemote.getError = new Error("network down bearer-secret");

  await harness.presenter.load();
  await harness.settle();

  const state = harness.presenter.getState();
  assert.equal(state.kind, "ready");
  assert.equal(state.statusCode, null);
  assert.deepEqual(state.items.map((item) => item.productCode), ["A"]);
  assert.equal(state.categories.length, 0);
  assert.equal(harness.categoriesRemote.getCalls, 1);

  harness.categoriesRemote.getError = null;
  await harness.presenter.load();
  await harness.settle();
  assert.equal(harness.categoriesRemote.getCalls, 2);
  assert.equal(harness.presenter.getState().categories.length, 2);
});

test("分类视图派生：全部 / 各分类（服务器顺序）/ 未分类（本机顺序），数量只数仍是特殊商品的", async () => {
  const harness = fixture();
  // 本机取消标记过的商品 Z 的归属还在快照里：不计数、不显示。
  harness.categoriesRepository.local = {
    categories: harness.categoriesRemote.snapshot.categories,
    assignments: [
      ...harness.categoriesRemote.snapshot.assignments,
      { categoryId: "C2", productCode: "Z", sortOrder: 5 },
    ],
  };
  await harness.presenter.load();
  await harness.settle();
  const presenter = harness.presenter;
  const codes = () =>
    presenter.getState().visibleItems.map((item) => item.productCode);

  assert.deepEqual(presenter.getState().categoryCounts, {
    all: 5,
    byCategory: { C1: 2, C2: 1 },
    uncategorized: 2,
  });
  assert.deepEqual(codes(), ["A", "B", "C", "D", "E"]);

  presenter.selectCategory("C1");
  assert.equal(presenter.getState().selectedCategoryId, "C1");
  assert.deepEqual(codes(), ["C", "A"]);

  presenter.selectCategory("uncategorized");
  assert.deepEqual(codes(), ["D", "E"]);

  presenter.selectCategory("all");
  assert.deepEqual(codes(), ["A", "B", "C", "D", "E"]);
  // 选中项按分店记在本机。
  assert.deepEqual(harness.categoriesRepository.selectedWrites, [
    "C1",
    "uncategorized",
    "all",
  ]);
});

test("「未分类」清空后回到全部（该行隐藏），选中项记录保留", async () => {
  const harness = createHarness({
    items: [product("A")],
    online: true,
    selected: "uncategorized",
    snapshot: snapshot({
      assignments: [{ categoryId: "C1", productCode: "A", sortOrder: 0 }],
    }),
  });
  await harness.presenter.load();
  await harness.settle();
  assert.equal(harness.presenter.getState().categoryCounts.uncategorized, 0);
  assert.equal(harness.presenter.getState().selectedCategoryId, "all");
});

test("还原本机记住的分类；分类被删除则回到全部并更新记录", async () => {
  const restored = createHarness({
    items: [product("A"), product("B")],
    online: true,
    selected: "C2",
    snapshot: snapshot({
      assignments: [{ categoryId: "C2", productCode: "B", sortOrder: 0 }],
    }),
    localSnapshot: {
      categories: [category("C1", "Balloons", 0), category("C2", "Cards", 1)],
      assignments: [{ categoryId: "C2", productCode: "B", sortOrder: 0 }],
    },
  });
  await restored.presenter.load();
  assert.equal(restored.presenter.getState().selectedCategoryId, "C2");
  assert.deepEqual(
    restored.presenter.getState().visibleItems.map((item) => item.productCode),
    ["B"],
  );

  // 服务器返回的分类里已没有 C2（被手机删除）→ 回到全部，并把「全部」记到本机。
  const deleted = createHarness({
    items: [product("A"), product("B")],
    online: true,
    selected: "C2",
    snapshot: snapshot({
      assignments: [],
      categories: [category("C1", "Balloons", 0)],
    }),
    localSnapshot: {
      categories: [category("C1", "Balloons", 0), category("C2", "Cards", 1)],
      assignments: [],
    },
  });
  await deleted.presenter.load();
  await deleted.settle();
  assert.equal(deleted.presenter.getState().selectedCategoryId, "all");
  assert.deepEqual(deleted.categoriesRepository.selectedWrites.at(-1), "all");
});

test("搜索在全部特殊商品里过滤，不受当前分类限制；清空回到原分类；与添加弹窗的 searchQuery 独立", async () => {
  const harness = fixture();
  await harness.presenter.load();
  await harness.settle();
  const presenter = harness.presenter;
  presenter.selectCategory("C2"); // 只有 B

  presenter.setSearch("lookup-d");
  assert.deepEqual(
    presenter.getState().visibleItems.map((item) => item.productCode),
    ["D"],
  );
  // 货号 / 条码 / 商品编码也能命中；多个关键词需全部命中。
  presenter.setSearch("ITEM-e");
  assert.deepEqual(
    presenter.getState().visibleItems.map((item) => item.productCode),
    ["E"],
  );
  presenter.setSearch("barcode-a");
  assert.deepEqual(
    presenter.getState().visibleItems.map((item) => item.productCode),
    ["A"],
  );
  presenter.setSearch("product  c   lookup-c");
  assert.deepEqual(
    presenter.getState().visibleItems.map((item) => item.productCode),
    ["C"],
  );
  presenter.setSearch("product zzz");
  assert.deepEqual(presenter.getState().visibleItems, []);
  // 添加弹窗用的 searchQuery 不受影响。
  assert.equal(presenter.getState().searchQuery, "");
  presenter.setSearchQuery("弹窗词");
  assert.equal(presenter.getState().search, "product zzz");

  presenter.setSearch("");
  assert.equal(presenter.getState().selectedCategoryId, "C2");
  assert.deepEqual(
    presenter.getState().visibleItems.map((item) => item.productCode),
    ["B"],
  );

  // 选择分类意味着要浏览该分类：同时清空搜索词。
  presenter.setSearch("lookup-d");
  presenter.selectCategory("C1");
  assert.equal(presenter.getState().search, "");
  assert.deepEqual(
    presenter.getState().visibleItems.map((item) => item.productCode),
    ["C", "A"],
  );
});

test("移到分类：需要 Manage 权限 + 在线，成功后用返回的快照覆盖本机", async () => {
  const harness = fixture();
  await harness.presenter.load();
  await harness.settle();
  const presenter = harness.presenter;

  // 离线：锁定，不请求。
  presenter.setOnline(false);
  await presenter.assignToCategory("D", "C2");
  assert.equal(presenter.getState().statusCode, "online-required");
  assert.equal(harness.categoriesRemote.assignCalls.length, 0);
  presenter.setOnline(true);
  await harness.settle();

  harness.categoriesRemote.snapshot = snapshot({
    assignments: [
      { categoryId: "C1", productCode: "A", sortOrder: 1 },
      { categoryId: "C1", productCode: "C", sortOrder: 0 },
      { categoryId: "C2", productCode: "B", sortOrder: 0 },
      { categoryId: "C2", productCode: "D", sortOrder: 1 },
    ],
  });
  await presenter.assignToCategory("D", "C2");

  assert.deepEqual(harness.categoriesRemote.assignCalls, [
    { categoryId: "C2", productCode: "D", storeCode: "S1" },
  ]);
  assert.equal(presenter.getState().statusCode, "assign-complete");
  assert.equal(presenter.getState().busy, false);
  assert.deepEqual(presenter.getState().categoryCounts, {
    all: 5,
    byCategory: { C1: 2, C2: 2 },
    uncategorized: 1,
  });
  // 本机落库用的是服务器返回的快照。
  assert.equal(
    harness.categoriesRepository.replaceCalls.at(-1)?.assignments.length,
    4,
  );

  // 移回「未分类」：categoryId = null。
  harness.categoriesRemote.snapshot = snapshot({
    assignments: [{ categoryId: "C1", productCode: "A", sortOrder: 0 }],
  });
  await presenter.assignToCategory("D", null);
  assert.deepEqual(harness.categoriesRemote.assignCalls.at(-1), {
    categoryId: null,
    productCode: "D",
    storeCode: "S1",
  });
  assert.equal(presenter.getState().categoryCounts.byCategory.C2, 0);
});

test("移到分类：已在目标分类不请求；无 Manage 权限被拒；目标分类 / 商品不存在失败；失败不泄漏底层错误", async () => {
  const harness = fixture();
  await harness.presenter.load();
  await harness.settle();
  const presenter = harness.presenter;

  await presenter.assignToCategory("A", "C1"); // 已在 C1
  assert.equal(harness.categoriesRemote.assignCalls.length, 0);
  assert.equal(presenter.getState().statusCode, "assign-complete");
  await presenter.assignToCategory("D", null); // 本来就未分类
  assert.equal(harness.categoriesRemote.assignCalls.length, 0);

  await presenter.assignToCategory("A", "NOPE");
  assert.equal(presenter.getState().statusCode, "assign-failed");
  await presenter.assignToCategory("MISSING", "C1");
  assert.equal(presenter.getState().statusCode, "assign-failed");
  assert.equal(harness.categoriesRemote.assignCalls.length, 0);

  harness.categoriesRemote.assignError = new Error("POST bearer-secret");
  await presenter.assignToCategory("D", "C2");
  assert.equal(presenter.getState().statusCode, "assign-failed");
  assert.equal(presenter.getState().busy, false);
  assert.doesNotMatch(JSON.stringify(presenter.getState()), /bearer-secret/u);

  const viewOnly = createHarness({
    items: [product("A")],
    online: true,
    permissions: [SPECIAL_PRODUCTS_VIEW_PERMISSION],
    snapshot: snapshot(),
  });
  await viewOnly.presenter.load();
  await viewOnly.presenter.assignToCategory("A", "C1");
  assert.equal(viewOnly.presenter.getState().statusCode, "permission-required");
  assert.equal(viewOnly.categoriesRemote.assignCalls.length, 0);
});

test("移到分类：服务器说分类已不存在（404）时刷新快照", async () => {
  const harness = fixture();
  await harness.presenter.load();
  await harness.settle();
  harness.categoriesRemote.assignError = new HbposApiError("gone", {
    code: SPECIAL_PRODUCT_CATEGORY_NOT_FOUND_CODE,
    kind: "http",
    status: 404,
  });
  harness.categoriesRemote.snapshot = snapshot({
    assignments: [],
    categories: [category("C1", "Balloons", 0)],
  });
  const before = harness.categoriesRemote.getCalls;

  await harness.presenter.assignToCategory("D", "C2");

  assert.equal(harness.presenter.getState().statusCode, "assign-failed");
  assert.equal(harness.categoriesRemote.getCalls, before + 1);
  assert.deepEqual(
    harness.presenter.getState().categories.map((item) => item.categoryId),
    ["C1"],
  );
});

test("移到分类：两台收银机同时首次归类（409 ASSIGN_CONFLICT）时刷新快照并提示 assign-conflict", async () => {
  const harness = fixture();
  await harness.presenter.load();
  await harness.settle();
  harness.categoriesRemote.assignError = new HbposApiError("conflict", {
    apiEnvelope: true,
    code: SPECIAL_PRODUCT_CATEGORY_ASSIGN_CONFLICT_CODE,
    kind: "http",
    status: 409,
  });
  // 别的收银机刚把 D 归到了 C2。
  harness.categoriesRemote.snapshot = snapshot({
    assignments: [
      { categoryId: "C1", productCode: "A", sortOrder: 1 },
      { categoryId: "C1", productCode: "C", sortOrder: 0 },
      { categoryId: "C2", productCode: "B", sortOrder: 0 },
      { categoryId: "C2", productCode: "D", sortOrder: 1 },
    ],
  });
  const before = harness.categoriesRemote.getCalls;

  await harness.presenter.assignToCategory("D", "C1");

  assert.equal(harness.presenter.getState().statusCode, "assign-conflict");
  assert.equal(harness.presenter.getState().busy, false);
  assert.equal(harness.categoriesRemote.getCalls, before + 1);
  assert.equal(harness.presenter.getState().categoryCounts.byCategory.C2, 2);
});

test("选中真实分类时 ↑ ↓ / moveTo 走服务器 order 接口（整个分类的新排列），成功用返回快照覆盖", async () => {
  const harness = fixture();
  await harness.presenter.load();
  await harness.settle();
  const presenter = harness.presenter;
  presenter.selectCategory("C1"); // 视图 [C, A]

  harness.categoriesRemote.snapshot = snapshot({
    assignments: [
      { categoryId: "C1", productCode: "A", sortOrder: 0 },
      { categoryId: "C1", productCode: "C", sortOrder: 1 },
      { categoryId: "C2", productCode: "B", sortOrder: 0 },
    ],
  });
  await presenter.reorder("C", 1);

  assert.deepEqual(harness.categoriesRemote.setOrderCalls, [
    { categoryId: "C1", productCodes: ["A", "C"], storeCode: "S1" },
  ]);
  // 分类内顺序归服务器：不动本机排序。
  assert.equal(harness.repository.saveOrderCalls.length, 0);
  assert.equal(presenter.getState().statusCode, "category-order-complete");
  assert.deepEqual(
    presenter.getState().visibleItems.map((item) => item.productCode),
    ["A", "C"],
  );

  // moveTo：把 C 移回第 0 位。
  harness.categoriesRemote.snapshot = fixtureSnapshot();
  await presenter.moveTo("C", 0);
  assert.deepEqual(harness.categoriesRemote.setOrderCalls.at(-1), {
    categoryId: "C1",
    productCodes: ["C", "A"],
    storeCode: "S1",
  });
  assert.deepEqual(
    presenter.getState().visibleItems.map((item) => item.productCode),
    ["C", "A"],
  );

  // 越界目标：失败，不请求服务器。
  const calls = harness.categoriesRemote.setOrderCalls.length;
  await presenter.moveTo("C", 9);
  assert.equal(presenter.getState().statusCode, "reorder-failed");
  assert.equal(harness.categoriesRemote.setOrderCalls.length, calls);
});

test("分类内顺序冲突（409）：刷新快照并提示 order-conflict", async () => {
  const harness = fixture();
  await harness.presenter.load();
  await harness.settle();
  const presenter = harness.presenter;
  presenter.selectCategory("C1");
  harness.categoriesRemote.setOrderError = new HbposApiError("conflict", {
    apiEnvelope: true,
    code: SPECIAL_PRODUCT_CATEGORY_ORDER_CONFLICT_CODE,
    kind: "http",
    status: 409,
  });
  // 别的设备刚把 E 放进了 C1。
  harness.categoriesRemote.snapshot = snapshot({
    assignments: [
      { categoryId: "C1", productCode: "A", sortOrder: 1 },
      { categoryId: "C1", productCode: "C", sortOrder: 0 },
      { categoryId: "C1", productCode: "E", sortOrder: 2 },
      { categoryId: "C2", productCode: "B", sortOrder: 0 },
    ],
  });
  const before = harness.categoriesRemote.getCalls;

  await presenter.reorder("C", 1);

  assert.equal(presenter.getState().statusCode, "order-conflict");
  assert.equal(presenter.getState().busy, false);
  assert.equal(harness.categoriesRemote.getCalls, before + 1);
  assert.deepEqual(
    presenter.getState().visibleItems.map((item) => item.productCode),
    ["C", "A", "E"],
  );
});

test("选中「全部 / 未分类」时保持本机排序逻辑：不请求服务器 order，未分类只重排自己的商品", async () => {
  const harness = fixture();
  await harness.presenter.load();
  await harness.settle();
  const presenter = harness.presenter;

  await presenter.reorder("A", 1); // 全部：A、B 互换
  assert.deepEqual(harness.repository.saveOrderCalls.at(-1), [
    "B",
    "A",
    "C",
    "D",
    "E",
  ]);
  assert.equal(presenter.getState().statusCode, "reorder-complete");

  presenter.selectCategory("uncategorized"); // [D, E]
  await presenter.reorder("E", -1);
  // D、E 占的位置互换，A B C 的相对位置不变。
  assert.deepEqual(harness.repository.saveOrderCalls.at(-1), [
    "B",
    "A",
    "C",
    "E",
    "D",
  ]);
  assert.equal(harness.categoriesRemote.setOrderCalls.length, 0);
  assert.deepEqual(
    presenter.getState().visibleItems.map((item) => item.productCode),
    ["E", "D"],
  );
});

test("搜索中不能排序（视图只是子集合）；移到分类仍可用", async () => {
  const harness = fixture();
  await harness.presenter.load();
  await harness.settle();
  const presenter = harness.presenter;
  presenter.setSearch("product");

  await presenter.reorder("A", 1);
  assert.equal(presenter.getState().statusCode, "reorder-failed");
  assert.equal(harness.repository.saveOrderCalls.length, 0);
  assert.equal(harness.categoriesRemote.setOrderCalls.length, 0);

  harness.categoriesRemote.snapshot = fixtureSnapshot();
  await presenter.assignToCategory("D", "C2");
  assert.equal(presenter.getState().statusCode, "assign-complete");
});

test("离线：「全部 / 未分类」的本机排序可用；分类内排序、移到分类仍需在线", async () => {
  const harness = createHarness({
    items: ["A", "B", "C", "D", "E"].map((code) => product(code)),
    localSnapshot: {
      assignments: fixtureSnapshot().assignments,
      categories: fixtureSnapshot().categories,
    },
    online: false,
    snapshot: fixtureSnapshot(),
  });
  await harness.presenter.load();
  const presenter = harness.presenter;

  // 全部：离线可排，只写本机。
  await presenter.reorder("A", 1);
  assert.equal(presenter.getState().statusCode, "reorder-complete");
  assert.deepEqual(harness.repository.saveOrderCalls, [
    ["B", "A", "C", "D", "E"],
  ]);

  // 未分类：离线可排。
  presenter.selectCategory("uncategorized");
  await presenter.moveToFront("E");
  assert.equal(presenter.getState().statusCode, "reorder-complete");
  assert.deepEqual(harness.repository.saveOrderCalls.at(-1), [
    "B",
    "A",
    "C",
    "E",
    "D",
  ]);

  // 真实分类：顺序由服务器统一，离线被拦。
  presenter.selectCategory("C1");
  await presenter.reorder("C", 1);
  assert.equal(presenter.getState().statusCode, "online-required");
  await presenter.assignToCategory("D", "C2");
  assert.equal(presenter.getState().statusCode, "online-required");
  assert.equal(harness.categoriesRemote.setOrderCalls.length, 0);
  assert.equal(harness.categoriesRemote.assignCalls.length, 0);
  assert.equal(harness.repository.saveOrderCalls.length, 2);
});

test("移到最前：分类视图走服务器 order，把商品放到该分类第 1 位", async () => {
  const harness = fixture();
  await harness.presenter.load();
  await harness.settle();
  const presenter = harness.presenter;
  presenter.selectCategory("C1"); // 视图 [C, A]

  await presenter.moveToFront("A");

  assert.deepEqual(harness.categoriesRemote.setOrderCalls, [
    { categoryId: "C1", productCodes: ["A", "C"], storeCode: "S1" },
  ]);
  assert.equal(presenter.getState().statusCode, "category-order-complete");
  assert.equal(harness.repository.saveOrderCalls.length, 0);
});

test("分类内排序按服务器完整顺序换算：本机缺的商品原位保留，发出去的仍是整个分类的排列", async () => {
  // 服务器 C1 = [C, X, A, Y]；本机还没下载到 X / Y，页面只看得见 [C, A]。
  const harness = createHarness({
    items: ["A", "B", "C"].map((code) => product(code)),
    snapshot: snapshot({
      assignments: [
        { categoryId: "C1", productCode: "C", sortOrder: 0 },
        { categoryId: "C1", productCode: "X", sortOrder: 1 },
        { categoryId: "C1", productCode: "A", sortOrder: 2 },
        { categoryId: "C1", productCode: "Y", sortOrder: 3 },
      ],
    }),
  });
  await harness.presenter.load();
  await harness.settle();
  const presenter = harness.presenter;
  presenter.selectCategory("C1");
  assert.deepEqual(
    presenter.getState().visibleItems.map((item) => item.productCode),
    ["C", "A"],
  );

  await presenter.reorder("C", 1);

  // 看得见的 C / A 互换位置，看不见的 X / Y 留在原位。
  assert.deepEqual(harness.categoriesRemote.setOrderCalls, [
    { categoryId: "C1", productCodes: ["A", "X", "C", "Y"], storeCode: "S1" },
  ]);
  assert.equal(presenter.getState().statusCode, "category-order-complete");
});

test("服务器说商品已不是特殊商品 / 分类已删除：移到分类和分类内排序都先刷新快照再按失败提示", async () => {
  const harness = fixture();
  await harness.presenter.load();
  await harness.settle();
  const presenter = harness.presenter;
  const notSpecial = new HbposApiError("not special", {
    apiEnvelope: true,
    code: "SPECIAL_PRODUCT_NOT_SPECIAL",
    kind: "http",
    status: 400,
  });

  harness.categoriesRemote.assignError = notSpecial;
  let before = harness.categoriesRemote.getCalls;
  await presenter.assignToCategory("D", "C2");
  assert.equal(presenter.getState().statusCode, "assign-failed");
  assert.equal(harness.categoriesRemote.getCalls, before + 1);

  presenter.selectCategory("C1");
  harness.categoriesRemote.setOrderError = notSpecial;
  before = harness.categoriesRemote.getCalls;
  await presenter.reorder("C", 1);
  assert.equal(presenter.getState().statusCode, "reorder-failed");
  assert.equal(harness.categoriesRemote.getCalls, before + 1);

  harness.categoriesRemote.setOrderError = new HbposApiError("gone", {
    code: SPECIAL_PRODUCT_CATEGORY_NOT_FOUND_CODE,
    kind: "http",
    status: 404,
  });
  before = harness.categoriesRemote.getCalls;
  await presenter.reorder("C", 1);
  assert.equal(presenter.getState().statusCode, "reorder-failed");
  assert.equal(harness.categoriesRemote.getCalls, before + 1);

  // 其它错误（例如网络失败）不额外拉取。
  harness.categoriesRemote.setOrderError = new Error("network down");
  before = harness.categoriesRemote.getCalls;
  await presenter.reorder("C", 1);
  assert.equal(presenter.getState().statusCode, "reorder-failed");
  assert.equal(harness.categoriesRemote.getCalls, before);
});

test("标记 / 取消标记成功后拉一次分类快照（归属跟着变）；拉取失败不影响标记结果", async () => {
  const harness = fixture();
  await harness.presenter.load();
  await harness.settle();
  const presenter = harness.presenter;
  // 服务器：A 取消特殊标记后，C1 只剩 C。
  harness.categoriesRemote.snapshot = snapshot({
    assignments: [
      { categoryId: "C1", productCode: "C", sortOrder: 0 },
      { categoryId: "C2", productCode: "B", sortOrder: 0 },
    ],
  });
  const before = harness.categoriesRemote.getCalls;

  await presenter.mark("A", false);

  assert.equal(presenter.getState().statusCode, "mark-complete");
  assert.equal(harness.categoriesRemote.getCalls, before + 1);
  assert.deepEqual(
    presenter.getState().assignments.map((item) => item.productCode),
    ["C", "B"],
  );

  harness.categoriesRemote.getError = new Error("categories endpoint down");
  await presenter.mark("B", false);
  assert.equal(presenter.getState().statusCode, "mark-complete");
});

test("已在购物车：进页面读一次数量，标签跨分类筛选，选分类即关闭，筛选时不能排序", async () => {
  let cart = new Map([
    ["A", 2],
    ["D", 1.5],
    ["Z", 3], // 购物车里的普通商品：不算
    ["B", 0], // 数量不为正：不算
  ]);
  const harness = createHarness({
    cartQuantities: () => cart,
    items: ["A", "B", "C", "D", "E"].map((code) => product(code)),
    snapshot: fixtureSnapshot(),
  });
  await harness.presenter.load();
  await harness.settle();
  const presenter = harness.presenter;
  const codes = () =>
    presenter.getState().visibleItems.map((item) => item.productCode);

  assert.equal(presenter.getState().inCartCount, 2);
  assert.equal(presenter.getState().inCartOnly, false);
  assert.equal(presenter.getState().cartQuantities.get("A"), 2);
  assert.equal(presenter.getState().cartQuantities.has("B"), false);

  presenter.selectCategory("C2");
  presenter.setInCartOnly(true);
  // 跨分类：A 在 C1、D 未分类，都留下。
  assert.equal(presenter.getState().inCartOnly, true);
  assert.deepEqual(codes(), ["A", "D"]);
  // 与搜索取交集。
  presenter.setSearch("item-d");
  assert.deepEqual(codes(), ["D"]);
  presenter.setSearch("");

  await presenter.reorder("A", 1);
  assert.equal(presenter.getState().statusCode, "reorder-failed");
  assert.equal(harness.repository.saveOrderCalls.length, 0);

  // 选分类 = 回到按分类浏览。
  presenter.selectCategory("C1");
  assert.equal(presenter.getState().inCartOnly, false);
  assert.deepEqual(codes(), ["C", "A"]);

  // 购物车清空后再刷新：筛选自动失效，不会停在空列表上。
  presenter.setInCartOnly(true);
  cart = new Map();
  await presenter.load();
  assert.equal(presenter.getState().inCartCount, 0);
  assert.equal(presenter.getState().inCartOnly, false);
  assert.deepEqual(codes(), ["C", "A"]);
});

test("读购物车失败按空购物车处理，不影响商品列表", async () => {
  const harness = createHarness({
    cartQuantities: () => {
      throw new Error("cart session expired bearer-secret");
    },
    items: [product("A")],
    snapshot: snapshot(),
  });
  await harness.presenter.load();
  assert.equal(harness.presenter.getState().kind, "ready");
  assert.equal(harness.presenter.getState().inCartCount, 0);
  assert.deepEqual(
    harness.presenter.getState().items.map((item) => item.productCode),
    ["A"],
  );
});

const VIEW_ONLY = [SPECIAL_PRODUCTS_VIEW_PERMISSION] as const;

function supervisedFixture(
  options: Readonly<{ online?: boolean; permissions?: readonly string[] }> = {},
) {
  const supervisor = new FakeSupervisor();
  const harness = createHarness({
    authorization: supervisor,
    items: ["A", "B", "C", "D", "E"].map((code) => product(code)),
    online: options.online ?? true,
    permissions: options.permissions ?? VIEW_ONLY,
    snapshot: snapshot({
      assignments: [
        { categoryId: "C1", productCode: "A", sortOrder: 1 },
        { categoryId: "C1", productCode: "C", sortOrder: 0 },
        { categoryId: "C2", productCode: "B", sortOrder: 0 },
      ],
    }),
  });
  return { ...harness, supervisor };
}

test("主管授权：没有管理权限且没接主管授权时，管理操作直接提示需要权限", async () => {
  const harness = createHarness({
    items: [product("A"), product("B")],
    permissions: VIEW_ONLY,
    snapshot: snapshot({ assignments: [], categories: [] }),
  });
  await harness.presenter.load();

  assert.equal(harness.presenter.getState().supervisorAvailable, false);
  await harness.presenter.moveToFront("B");
  assert.equal(harness.presenter.getState().statusCode, "permission-required");
  assert.equal(harness.repository.saveOrderCalls.length, 0);
  assert.equal(await harness.presenter.requestOrganize(), false);
});

test("主管授权：没有管理权限时每个管理操作都请主管扫码，通过后才执行，动作名与 WPF 一致", async () => {
  const harness = supervisedFixture();
  const { presenter, supervisor } = harness;
  await presenter.load();
  await harness.settle();
  assert.equal(presenter.getState().supervisorAvailable, true);

  await presenter.moveToFront("C"); // 「全部」视图：本机排序
  assert.deepEqual(harness.repository.saveOrderCalls, [["C", "A", "B", "D", "E"]]);
  assert.equal(presenter.getState().statusCode, "reorder-complete");

  await presenter.reorder("C", 1);
  await presenter.reorder("C", -1);
  await presenter.moveTo("E", 0);
  await presenter.assignToCategory("D", "C2");
  await presenter.mark("E", false);
  await presenter.download();

  assert.deepEqual(supervisor.requests, [
    { action: "move-front", permission: "manage" },
    { action: "move-down", permission: "manage" },
    { action: "move-up", permission: "manage" },
    { action: "move", permission: "manage" },
    { action: "move-to-category", permission: "manage" },
    { action: "remove", permission: "manage" },
    { action: "download", permission: "manage" },
  ]);
  assert.deepEqual(harness.categoriesRemote.assignCalls, [
    { categoryId: "C2", productCode: "D", storeCode: "S1" },
  ]);
});

test("主管授权：收银员取消扫码时不执行、不提示，之后还能再发起", async () => {
  const harness = supervisedFixture();
  const { presenter, supervisor } = harness;
  await presenter.load();
  await harness.settle();

  supervisor.outcome = "cancelled";
  await presenter.moveToFront("C");
  assert.equal(harness.repository.saveOrderCalls.length, 0);
  assert.equal(presenter.getState().statusCode, null);
  assert.equal(presenter.getState().busy, false);

  supervisor.outcome = "authorized";
  await presenter.moveToFront("C");
  assert.equal(harness.repository.saveOrderCalls.length, 1);
  assert.equal(supervisor.requests.length, 2);
});

test("主管授权：没法发起授权（例如另一个授权还在等）时提示需要权限，不执行", async () => {
  const harness = supervisedFixture();
  const { presenter, supervisor } = harness;
  await presenter.load();
  await harness.settle();

  supervisor.outcome = "denied";
  await presenter.mark("A", false);
  assert.equal(presenter.getState().statusCode, "permission-required");
  assert.equal(presenter.getState().busy, false);
});

test("主管授权：自己有管理权限时不请主管", async () => {
  const harness = supervisedFixture({ permissions: ALL_PERMISSIONS });
  const { presenter, supervisor } = harness;
  await presenter.load();
  await harness.settle();

  await presenter.moveToFront("C");
  assert.equal(await presenter.requestOrganize(), true);
  await presenter.addToCart("A");
  assert.equal(harness.repository.saveOrderCalls.length, 1);
  assert.deepEqual(harness.addToCartCalls, ["A"]);
  assert.deepEqual(supervisor.requests, []);
});

test("主管授权：离线时要联网的操作不让主管白扫；等扫码期间掉线也不再执行", async () => {
  const harness = supervisedFixture({ online: false });
  const { presenter, supervisor } = harness;
  await presenter.load();
  await harness.settle();

  await presenter.mark("A", false);
  assert.equal(presenter.getState().statusCode, "online-required");
  assert.deepEqual(supervisor.requests, []);

  // 本机排序离线可用：照常请主管。
  await presenter.moveToFront("C");
  assert.equal(harness.repository.saveOrderCalls.length, 1);
  assert.equal(supervisor.requests.length, 1);

  // 在线发起、主管扫码前掉线：不再请求服务器。
  presenter.setOnline(true);
  const scan = deferred<void>();
  supervisor.gate = scan.promise;
  const pending = presenter.assignToCategory("D", "C2");
  presenter.setOnline(false);
  scan.resolve();
  await pending;
  assert.equal(presenter.getState().statusCode, "online-required");
  assert.equal(harness.categoriesRemote.assignCalls.length, 0);
});

test("主管授权：等扫码时连点同一类操作只发起一次授权", async () => {
  const harness = supervisedFixture();
  const { presenter, supervisor } = harness;
  await presenter.load();
  await harness.settle();

  const scan = deferred<void>();
  supervisor.gate = scan.promise;
  const first = presenter.moveToFront("C");
  const second = presenter.moveToFront("D");
  assert.equal(await presenter.requestOrganize(), false);
  scan.resolve();
  await Promise.all([first, second]);

  assert.equal(supervisor.requests.length, 1);
  assert.deepEqual(harness.repository.saveOrderCalls, [["C", "A", "B", "D", "E"]]);
});

test("主管授权：进入整理要主管扫码，通过才进；取消不提示", async () => {
  const harness = supervisedFixture();
  const { presenter, supervisor } = harness;
  await presenter.load();
  await harness.settle();

  assert.equal(await presenter.requestOrganize(), true);
  supervisor.outcome = "cancelled";
  assert.equal(await presenter.requestOrganize(), false);
  assert.equal(presenter.getState().statusCode, null);
  assert.deepEqual(supervisor.requests, [
    { action: "enter-edit-mode", permission: "manage" },
    { action: "enter-edit-mode", permission: "manage" },
  ]);
});

test("主管授权：没有加购权限时点商品请主管扫码；取消后解锁可再点", async () => {
  const harness = supervisedFixture();
  const { presenter, supervisor } = harness;
  await presenter.load();
  await harness.settle();

  supervisor.outcome = "cancelled";
  await presenter.addToCart("A");
  assert.deepEqual(harness.addToCartCalls, []);
  assert.equal(presenter.getState().statusCode, null);

  supervisor.outcome = "authorized";
  await presenter.addToCart("A");
  assert.deepEqual(harness.addToCartCalls, ["A"]);
  assert.equal(presenter.getState().statusCode, "added-to-cart");
  assert.deepEqual(supervisor.requests, [
    { action: "add-to-cart", permission: "add-to-cart" },
    { action: "add-to-cart", permission: "add-to-cart" },
  ]);
});

test("下载更新时一并拉取分类；分类拉取失败不让商品下载失败", async () => {
  const harness = createHarness({
    items: [product("OLD")],
    online: true,
    snapshot: snapshot({
      assignments: [{ categoryId: "C1", productCode: "A", sortOrder: 0 }],
    }),
  });
  harness.itemsRemote.pages = [product("A"), product("B")];
  await harness.presenter.load();
  await harness.settle();
  const before = harness.categoriesRemote.getCalls;
  harness.categoriesRemote.snapshot = snapshot({
    assignments: [{ categoryId: "C2", productCode: "B", sortOrder: 0 }],
  });

  await harness.presenter.download();

  assert.equal(harness.presenter.getState().statusCode, "download-complete");
  assert.equal(harness.categoriesRemote.getCalls, before + 1);
  assert.deepEqual(harness.presenter.getState().categoryCounts.byCategory, {
    C1: 0,
    C2: 1,
  });

  harness.categoriesRemote.getError = new Error("categories endpoint missing");
  await harness.presenter.download();
  assert.equal(harness.presenter.getState().statusCode, "download-complete");
  assert.deepEqual(
    harness.presenter.getState().items.map((item) => item.productCode),
    ["A", "B"],
  );
});

test("慢返回的旧分类读取不会盖掉更新的在线调整结果", async () => {
  const harness = fixture();
  await harness.presenter.load();
  await harness.settle();
  const presenter = harness.presenter;

  // 一次慢的后台拉取（重新在线触发）还没回来……
  const slow = deferred<SpecialProductCategorySnapshot>();
  harness.categoriesRemote.getImplementation = () => slow.promise;
  presenter.setOnline(false);
  presenter.setOnline(true);
  await harness.settle();

  // ……期间在线调整成功，应用了更新的快照。
  const adjusted = snapshot({
    assignments: [{ categoryId: "C2", productCode: "D", sortOrder: 0 }],
  });
  harness.categoriesRemote.snapshot = adjusted;
  await presenter.assignToCategory("D", "C2");
  assert.equal(presenter.getState().categoryCounts.byCategory.C2, 1);

  // 旧读取此时才返回（内容是调整前的数据）：必须被丢弃。
  slow.resolve(fixtureSnapshot());
  await harness.settle();
  assert.equal(presenter.getState().categoryCounts.byCategory.C2, 1);
  assert.equal(harness.categoriesRepository.replaceCalls.at(-1)?.assignments.length, 1);
});

test("销毁后不再落库、不再通知", async () => {
  const harness = fixture();
  const slow = deferred<SpecialProductCategorySnapshot>();
  harness.categoriesRemote.getImplementation = () => slow.promise;
  await harness.presenter.load();
  await harness.settle();
  harness.presenter.destroy();
  slow.resolve(fixtureSnapshot());
  await harness.settle();
  assert.equal(harness.categoriesRepository.replaceCalls.length, 0);
});

// ───────────────────────── 测试替身 ─────────────────────────

function createHarness(
  options: Readonly<{
    items: readonly SpecialProductItem[];
    snapshot: SpecialProductCategorySnapshot;
    authorization?: SpecialProductsAuthorizationPort;
    cartQuantities?: () => ReadonlyMap<string, number>;
    localSnapshot?: SpecialProductCategoryLocalSnapshot;
    online?: boolean;
    permissions?: readonly string[];
    selected?: string;
  }>,
) {
  const repository = new MemoryItemsRepository([...options.items]);
  const itemsRemote = new MemoryItemsRemote();
  const categoriesRemote = new MemoryCategoriesRemote(options.snapshot);
  const categoriesRepository = new MemoryCategoriesRepository(
    options.localSnapshot ?? { assignments: [], categories: [] },
    options.selected ?? null,
  );
  const addToCartCalls: string[] = [];
  const presenter = new SpecialProductsPresenter({
    addToCart: {
      add: async (item) => {
        addToCartCalls.push(item.productCode);
        return { kind: "added", lineId: item.productCode };
      },
    },
    ...(options.authorization ? { authorization: options.authorization } : {}),
    ...(options.cartQuantities
      ? { cartQuantities: options.cartQuantities }
      : {}),
    categories: { remote: categoriesRemote, repository: categoriesRepository },
    initialOnline: options.online ?? true,
    permissions: options.permissions ?? ALL_PERMISSIONS,
    remote: itemsRemote,
    repository,
    storeCode: "S1",
  });
  return {
    addToCartCalls,
    categoriesRemote,
    categoriesRepository,
    itemsRemote,
    presenter,
    repository,
    /** 让后台（不被 await 的）拉取与落库跑完。 */
    settle: async () => {
      for (let index = 0; index < 10; index += 1) {
        await new Promise((resolve) => setImmediate(resolve));
      }
    },
  };
}

/** 假的主管扫码：记录每次申请；outcome 决定主管通过 / 收银员取消 / 没法发起；gate 模拟等扫码。 */
class FakeSupervisor implements SpecialProductsAuthorizationPort {
  public readonly requests: { action: string; permission: string }[] = [];
  public outcome: "authorized" | "cancelled" | "denied" = "authorized";
  public gate: Promise<void> | null = null;

  public async authorizeAndRun(
    request: Readonly<{ action: string; permission: string }>,
    operation: () => Promise<void>,
  ): Promise<"authorized" | "cancelled" | "denied"> {
    this.requests.push({ action: request.action, permission: request.permission });
    if (this.gate) await this.gate;
    if (this.outcome !== "authorized") return this.outcome;
    await operation();
    return "authorized";
  }
}

class MemoryCategoriesRemote implements SpecialProductCategoriesRemotePort {
  public getCalls = 0;
  public getError: Error | null = null;
  public getImplementation:
    | (() => Promise<SpecialProductCategorySnapshot>)
    | null = null;
  public assignError: Error | null = null;
  public setOrderError: Error | null = null;
  public readonly assignCalls: {
    storeCode: string;
    productCode: string;
    categoryId: string | null;
  }[] = [];
  public readonly setOrderCalls: {
    storeCode: string;
    categoryId: string;
    productCodes: readonly string[];
  }[] = [];

  public constructor(public snapshot: SpecialProductCategorySnapshot) {}

  public async getCategories(): Promise<SpecialProductCategorySnapshot> {
    this.getCalls += 1;
    if (this.getError) throw this.getError;
    if (this.getImplementation) return this.getImplementation();
    return this.snapshot;
  }

  public async assign(input: {
    storeCode: string;
    productCode: string;
    categoryId: string | null;
  }): Promise<SpecialProductCategorySnapshot> {
    this.assignCalls.push(input);
    if (this.assignError) throw this.assignError;
    return this.snapshot;
  }

  public async setOrder(input: {
    storeCode: string;
    categoryId: string;
    productCodes: readonly string[];
  }): Promise<SpecialProductCategorySnapshot> {
    this.setOrderCalls.push({ ...input });
    if (this.setOrderError) throw this.setOrderError;
    return this.snapshot;
  }
}

class MemoryCategoriesRepository
  implements SpecialProductCategoriesRepositoryPort
{
  public readonly replaceCalls: SpecialProductCategorySnapshot[] = [];
  public readonly selectedWrites: string[] = [];

  public constructor(
    public local: SpecialProductCategoryLocalSnapshot,
    public selected: string | null,
  ) {}

  public async readSnapshot(): Promise<SpecialProductCategoryLocalSnapshot> {
    return this.local;
  }

  public async replaceSnapshot(
    snapshotValue: SpecialProductCategorySnapshot,
  ): Promise<void> {
    this.replaceCalls.push(snapshotValue);
    this.local = {
      assignments: snapshotValue.assignments,
      categories: snapshotValue.categories,
    };
  }

  public async listCategoryProducts(): Promise<readonly SpecialProductItem[]> {
    return [];
  }

  public async readSelectedCategory(): Promise<string | null> {
    return this.selected;
  }

  public async saveSelectedCategory(
    _storeCode: string,
    selection: string,
  ): Promise<void> {
    this.selected = selection;
    this.selectedWrites.push(selection);
  }
}

class MemoryItemsRemote implements SpecialProductsRemotePort {
  public pages: readonly SpecialProductItem[] = [];

  public async getPage(): Promise<SpecialProductDownloadPage> {
    return {
      hasMore: false,
      items: this.pages.map(({ sortOrder: _sortOrder, ...rest }) => rest),
      nextCursor: null,
      totalCount: this.pages.length,
    };
  }

  public async mark(): Promise<readonly Omit<SpecialProductItem, "sortOrder">[]> {
    return [];
  }
}

class MemoryItemsRepository implements SpecialProductsRepositoryPort {
  public readonly saveOrderCalls: string[][] = [];

  public constructor(public items: SpecialProductItem[]) {}

  public async list(
    _storeCode: string,
    limit: number,
    offset: number,
  ): Promise<readonly SpecialProductItem[]> {
    return this.items.slice(offset, offset + limit);
  }

  public async searchCandidates(): Promise<readonly SpecialProductItem[]> {
    return [];
  }

  public async replaceDownloaded(
    _storeCode: string,
    items: readonly Omit<SpecialProductItem, "sortOrder">[],
  ): Promise<void> {
    this.items = items.map((item, sortOrder) => ({ ...item, sortOrder }));
  }

  public async applyMark(): Promise<void> {}

  public async saveOrder(
    _storeCode: string,
    orderedProductCodes: readonly string[],
  ): Promise<void> {
    this.saveOrderCalls.push([...orderedProductCodes]);
    const byCode = new Map(this.items.map((item) => [item.productCode, item]));
    this.items = orderedProductCodes.map((productCode, sortOrder) => ({
      ...byCode.get(productCode)!,
      sortOrder,
    }));
  }
}

function category(
  categoryId: string,
  name: string,
  sortOrder: number,
): SpecialProductCategory {
  return { categoryId, color: null, name, sortOrder };
}

function snapshot(
  overrides: Partial<{
    assignments: readonly SpecialProductCategoryAssignment[];
    categories: readonly SpecialProductCategory[];
  }> = {},
): SpecialProductCategorySnapshot {
  return {
    assignments: overrides.assignments ?? [],
    categories: overrides.categories ?? [
      category("C1", "Balloons", 0),
      category("C2", "Cards", 1),
    ],
    generatedAt: "2026-11-11T00:00:00.000Z",
    revision: "1",
    storeCode: "S1",
  };
}

function fixtureSnapshot(): SpecialProductCategorySnapshot {
  return snapshot({
    assignments: [
      { categoryId: "C1", productCode: "A", sortOrder: 1 },
      { categoryId: "C1", productCode: "C", sortOrder: 0 },
      { categoryId: "C2", productCode: "B", sortOrder: 0 },
    ],
  });
}

function product(productCode: string): SpecialProductItem {
  return {
    barcode: `barcode-${productCode.toLowerCase()}`,
    discountRate: null,
    displayName: `Product ${productCode}`,
    itemNumber: `item-${productCode}`,
    lookupCode: `lookup-${productCode.toLowerCase()}`,
    priceSource: 0,
    productCode,
    productImage: null,
    quantityFactor: 1,
    referenceCode: null,
    retailPriceCents: 1_250,
    sortOrder: 0,
    storeCode: "S1",
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}
