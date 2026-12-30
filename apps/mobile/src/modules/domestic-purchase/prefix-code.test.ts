import assert from "node:assert/strict";
import Module from "node:module";

async function run() {
  Object.assign(globalThis, { __DEV__: false });

  const mockModule = (name: string, exports: object) => {
    const filename = require.resolve(name);
    const module = new Module(filename);
    module.filename = filename;
    module.loaded = true;
    module.exports = exports;
    require.cache[filename] = module;
  };

  // API 契约测试只加载 HTTP 客户端，不启动 Expo 原生运行时。
  mockModule("expo-router", { router: { replace: () => undefined } });
  mockModule("react-native", {
    AppState: { addEventListener: () => ({ remove: () => undefined }) },
    NativeModules: {},
    Platform: { OS: "ios", select: <T>(values: { ios?: T; default?: T }) => values.ios ?? values.default },
  });
  mockModule("expo-secure-store", {
    getItemAsync: async () => null,
    setItemAsync: async () => undefined,
    deleteItemAsync: async () => undefined,
  });
  mockModule("expo-location", {
    hasStartedLocationUpdatesAsync: async () => false,
    stopLocationUpdatesAsync: async () => undefined,
  });
  mockModule("@react-native-async-storage/async-storage", {
    default: {
      getItem: async () => null,
      setItem: async () => undefined,
      removeItem: async () => undefined,
    },
  });

  const rules = await import("./prefix-code-rules");
  const { apiClient } = await import("../../shared/api/client");
  const prefixApi = await import("./prefix-code-api");

  // ---- 规则：与 Web prefixCodeRules 同口径 ----
  assert.equal(rules.normalizePrefixCode("  abc1 "), "ABC1");
  assert.equal(rules.validatePrefixCode(" "), "required");
  assert.equal(rules.validatePrefixCode("AB-1"), "pattern");
  assert.equal(rules.validatePrefixCode("ABCDEFGHIJK"), "tooLong");
  assert.equal(rules.validatePrefixCode(" abcdefghij "), null, "先整理再校验：首尾空白与小写可接受");
  assert.equal(rules.isPrefixDescriptionTooLong(`  ${"x".repeat(200)}  `), false);
  assert.equal(rules.isPrefixDescriptionTooLong("x".repeat(201)), true);
  assert.equal(rules.normalizeSortOrder(-1), undefined);
  assert.equal(rules.normalizeSortOrder(3.9), 3);
  assert.equal(rules.normalizeSortOrder(Number.MAX_SAFE_INTEGER), rules.PREFIX_SORT_ORDER_MAX);
  assert.equal(rules.sanitizeSortOrderInput("1a2.3-"), "123");
  assert.equal(rules.parseSortOrderInput(""), undefined, "清空排序号是「未填」，不补成 0");
  assert.equal(rules.parseSortOrderInput("007"), 7);

  assert.deepEqual(
    rules.buildPrefixPayload({ prefixName: " ab ", prefixDescription: "  ", sortOrder: "", isActive: false }, "SUP-1"),
    { supplierCode: "SUP-1", prefixName: "AB", prefixDescription: undefined, isActive: false, sortOrder: undefined },
  );
  assert.equal("supplierCode" in rules.buildPrefixPayload(rules.emptyPrefixForm()), false, "编辑不带供应商");
  assert.deepEqual(rules.emptyPrefixForm("S"), { supplierCode: "S", prefixName: "", prefixDescription: "", sortOrder: "0", isActive: true });
  const record = { prefixCode: "uuid-1", supplierCode: "S", prefixName: "AB", prefixDescription: null, isActive: true, sortOrder: null };
  assert.deepEqual(rules.buildStatusTogglePayload(record, false), { prefixName: "AB", prefixDescription: undefined, isActive: false, sortOrder: undefined }, "切换状态原样带回，排序为空不写成 0");
  assert.equal(rules.prefixFormFromRecord(record).sortOrder, "");

  assert.equal(rules.getPrefixApiErrorCode({ code: "ERR_BAD_REQUEST", response: { status: 409, data: { success: false, errorCode: "PREFIX_NAME_EXISTS" } } }), "PREFIX_NAME_EXISTS");
  assert.equal(rules.getPrefixApiErrorCode({ code: "PREFIX_IN_USE" }), "PREFIX_IN_USE");
  assert.equal(rules.getPrefixApiErrorCode({ code: "ERR_NETWORK" }), undefined, "axios 自身的 code 不是业务码");

  assert.equal(rules.statusFilterToIsActive("all"), undefined);
  assert.equal(rules.statusFilterToIsActive("inactive"), false);
  assert.equal(rules.hasActivePrefixFilters({}), false);
  assert.equal(rules.hasActivePrefixFilters({ isActive: false }), true);
  assert.deepEqual(rules.appendPrefixPage([{ prefixCode: "a" }, { prefixCode: "b" }], [{ prefixCode: "b" }, { prefixCode: "c" }]).map((i) => i.prefixCode), ["a", "b", "c"]);
  const rows = [{ prefixCode: "a", isActive: true }, { prefixCode: "b", isActive: true }];
  const patched = rules.patchPrefixActive(rows, "b", false);
  assert.equal(patched[0], rows[0]);
  assert.equal(patched[1]?.isActive, false);
  assert.equal(rules.formatPrefixTimestamp("2026-12-05T09:07:00", 2026), "12-05 09:07");
  assert.equal(rules.formatPrefixTimestamp("2025-01-02 03:04:05", 2026), "2025-01-02 03:04");
  assert.equal(rules.formatPrefixTimestamp(null), "--");
  assert.equal(rules.formatPrefixProductPrice(3), "¥ 3.00");
  assert.equal(rules.formatPrefixProductPrice(null), "--");

  // ---- 归一化 ----
  assert.deepEqual(prefixApi.normalizePrefixCodeItem({ PrefixCode: "u", SupplierCode: "S", PrefixName: "AB", IsActive: false, SortOrder: "2", UpdatedAt: "2026-12-05T00:00:00" }), {
    prefixCode: "u", supplierCode: "S", supplierName: null, prefixName: "AB", prefixDescription: null,
    isActive: false, sortOrder: 2, createdAt: null, updatedAt: "2026-12-05T00:00:00",
  });
  assert.equal(prefixApi.normalizePrefixCodeItem({ prefixCode: "u" }).sortOrder, null);
  assert.deepEqual(prefixApi.normalizePrefixCodeProduct({ ProductCode: "p", HBProductNo: "S-AB-001", ProductType: 1, DomesticPrice: "2.5" }), {
    productCode: "p", hbProductNo: "S-AB-001", barcode: "", productName: "", productType: 1, domesticPrice: 2.5, isActive: true,
  });
  assert.deepEqual(prefixApi.normalizePagedItems({ items: [{}, {}], total: 9 }, (raw) => raw), { items: [{}, {}], total: 9 });

  // ---- 请求形状：新接口（页签）与旧接口（向导）各走各的路径 ----
  const calls: { method: string; url: string; value?: unknown }[] = [];
  const original = { get: apiClient.get, post: apiClient.post, put: apiClient.put, delete: apiClient.delete, patch: apiClient.patch };
  apiClient.get = (async (url: string, config?: unknown) => { calls.push({ method: "GET", url, value: config }); return { data: { items: [{ prefixCode: "u", prefixName: "AB" }], total: 1 } }; }) as typeof apiClient.get;
  apiClient.post = (async (url: string, body?: unknown) => { calls.push({ method: "POST", url, value: body }); return { data: null }; }) as typeof apiClient.post;
  apiClient.put = (async (url: string, body?: unknown) => { calls.push({ method: "PUT", url, value: body }); return { data: null }; }) as typeof apiClient.put;
  apiClient.delete = (async (url: string) => { calls.push({ method: "DELETE", url }); return { data: null }; }) as typeof apiClient.delete;
  apiClient.patch = (async (url: string) => { calls.push({ method: "PATCH", url }); return { data: null }; }) as typeof apiClient.patch;
  try {
    const page = await prefixApi.reactPrefixCodeApi.list({ page: 2, pageSize: 20, search: "", supplierCode: "S", isActive: false });
    assert.equal(page.total, 1);
    assert.deepEqual(calls.at(-1), { method: "GET", url: "/react/v1/product-prefix-codes", value: { params: { page: 2, pageSize: 20, supplierCode: "S", isActive: false } } }, "空搜索不发");
    const payload = { supplierCode: "S", prefixName: "AB", prefixDescription: undefined, isActive: true, sortOrder: 0 };
    await prefixApi.reactPrefixCodeApi.create(payload);
    assert.deepEqual(calls.at(-1), { method: "POST", url: "/react/v1/product-prefix-codes", value: { supplierCode: "S", prefixName: "AB", prefixDescription: undefined, isActive: true, sortOrder: 0 } });
    await prefixApi.reactPrefixCodeApi.update("u/1", payload);
    assert.deepEqual(calls.at(-1), { method: "PUT", url: "/react/v1/product-prefix-codes/u%2F1", value: { prefixName: "AB", prefixDescription: undefined, isActive: true, sortOrder: 0 } }, "编辑不带供应商");
    await prefixApi.reactPrefixCodeApi.setActive({ prefixCode: "u", supplierCode: "S", prefixName: "AB", prefixDescription: "d", isActive: true, sortOrder: 3 }, false);
    assert.deepEqual(calls.at(-1), { method: "PUT", url: "/react/v1/product-prefix-codes/u", value: { prefixName: "AB", prefixDescription: "d", isActive: false, sortOrder: 3 } }, "新接口启停走 PUT 全量");
    await prefixApi.reactPrefixCodeApi.remove("u");
    assert.deepEqual(calls.at(-1), { method: "DELETE", url: "/react/v1/product-prefix-codes/u" });
    await prefixApi.fetchPrefixProducts("u", 3);
    assert.deepEqual(calls.at(-1), { method: "GET", url: "/react/v1/product-prefix-codes/u/products", value: { params: { page: 3, pageSize: 10 } } });

    await prefixApi.legacyPrefixCodeApi.list({ page: 1, pageSize: 20, supplierCode: "S", search: "ab" });
    assert.deepEqual(calls.at(-1), { method: "GET", url: "/v1/ProductPrefixCodes", value: { params: { page: 1, pageSize: 20, search: "ab", supplierCode: "S" } } });
    await prefixApi.legacyPrefixCodeApi.create(payload);
    assert.equal(calls.at(-1)?.url, "/v1/ProductPrefixCodes");
    await prefixApi.legacyPrefixCodeApi.setActive({ prefixCode: "u", supplierCode: "S", prefixName: "AB", isActive: true }, false);
    assert.deepEqual(calls.at(-1), { method: "PATCH", url: "/v1/ProductPrefixCodes/u/status/false" }, "旧接口有单独的启停接口");
    await prefixApi.legacyPrefixCodeApi.remove("u");
    assert.deepEqual(calls.at(-1), { method: "DELETE", url: "/v1/ProductPrefixCodes/u" });
  } finally {
    Object.assign(apiClient, original);
  }

  console.log("prefix-code.test.ts: ok");
}

void run();
