// 前缀管理的两套接口适配层，界面只认 PrefixCodeApi：
// - 「国内采购 → 前缀」页签走 /api/react/v1/product-prefix-codes（与 Web 前缀管理页同一套，写入只允许 Admin）；
// - 创建向导里的「管理前缀」走 /api/v1/ProductPrefixCodes（与 Web 创建页的前缀弹窗同一套，Admin 与 WarehouseManager 都能写，
//   并且有单独的启停接口）。两边后端鉴权不同，所以不能合并成同一套请求。
import { buildStatusTogglePayload, type PrefixListQuery } from "./prefix-code-rules";
import type { PagedItems, PrefixCodeProductItem, ProductPrefixCodeItem, SavePrefixCodePayload } from "./types";

export const REACT_PREFIX_BASE_PATH = "/react/v1/product-prefix-codes";
export const LEGACY_PREFIX_BASE_PATH = "/v1/ProductPrefixCodes";

export interface PrefixCodeApi {
  list(query: PrefixListQuery): Promise<PagedItems<ProductPrefixCodeItem>>;
  create(payload: SavePrefixCodePayload): Promise<void>;
  update(prefixCode: string, payload: SavePrefixCodePayload): Promise<void>;
  remove(prefixCode: string): Promise<void>;
  setActive(record: ProductPrefixCodeItem, isActive: boolean): Promise<void>;
}

async function getApiClient() {
  const { apiClient } = await import("@/shared/api/client");
  return apiClient;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function pick(raw: Record<string, unknown>, ...keys: string[]) {
  for (const key of keys) {
    if (raw[key] !== undefined && raw[key] !== null) return raw[key];
  }
  return undefined;
}

function text(value: unknown) {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function optionalNumber(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function normalizePrefixCodeItem(raw: unknown): ProductPrefixCodeItem {
  const item = asRecord(raw);
  const description = pick(item, "prefixDescription", "PrefixDescription");
  const supplierName = pick(item, "supplierName", "SupplierName");
  return {
    prefixCode: text(pick(item, "prefixCode", "PrefixCode")),
    supplierCode: text(pick(item, "supplierCode", "SupplierCode")),
    supplierName: supplierName == null ? null : text(supplierName),
    prefixName: text(pick(item, "prefixName", "PrefixName")),
    prefixDescription: description == null ? null : text(description),
    // 旧数据缺字段时按启用处理，与后端默认值一致。
    isActive: pick(item, "isActive", "IsActive") !== false,
    sortOrder: optionalNumber(pick(item, "sortOrder", "SortOrder")),
    createdAt: (pick(item, "createdAt", "CreatedAt") as string | undefined) ?? null,
    updatedAt: (pick(item, "updatedAt", "UpdatedAt") as string | undefined) ?? null,
  };
}

export function normalizePrefixCodeProduct(raw: unknown): PrefixCodeProductItem {
  const item = asRecord(raw);
  return {
    productCode: text(pick(item, "productCode", "ProductCode")),
    hbProductNo: text(pick(item, "hbProductNo", "HBProductNo", "hBProductNo")),
    barcode: text(pick(item, "barcode", "Barcode")),
    productName: text(pick(item, "productName", "ProductName")),
    productType: optionalNumber(pick(item, "productType", "ProductType")) ?? 0,
    domesticPrice: optionalNumber(pick(item, "domesticPrice", "DomesticPrice")),
    isActive: pick(item, "isActive", "IsActive") !== false,
  };
}

/** 两套接口的列表都返回 PagedResult：{ items, total }（client 已解掉 success/data 信封）。 */
export function normalizePagedItems<T>(payload: unknown, normalize: (raw: unknown) => T): PagedItems<T> {
  const root = asRecord(payload);
  const items = pick(root, "items", "Items");
  const list = Array.isArray(items) ? items.map(normalize) : [];
  const total = optionalNumber(pick(root, "total", "Total", "totalCount", "TotalCount"));
  return { items: list, total: total ?? list.length };
}

function listParams(query: PrefixListQuery) {
  return {
    page: query.page,
    pageSize: query.pageSize,
    // 空值不发，避免后端把空串当成筛选条件。
    ...(query.search ? { search: query.search } : {}),
    ...(query.supplierCode ? { supplierCode: query.supplierCode } : {}),
    ...(query.isActive === undefined ? {} : { isActive: query.isActive }),
  };
}

function bodyOf(payload: SavePrefixCodePayload, includeSupplier: boolean) {
  return {
    ...(includeSupplier && payload.supplierCode ? { supplierCode: payload.supplierCode } : {}),
    prefixName: payload.prefixName,
    prefixDescription: payload.prefixDescription,
    isActive: payload.isActive,
    sortOrder: payload.sortOrder,
  };
}

const encode = (prefixCode: string) => encodeURIComponent(prefixCode);

/** 前缀管理页签：新接口。 */
export const reactPrefixCodeApi: PrefixCodeApi = {
  async list(query) {
    const apiClient = await getApiClient();
    const response = await apiClient.get(REACT_PREFIX_BASE_PATH, { params: listParams(query) });
    return normalizePagedItems(response.data, normalizePrefixCodeItem);
  },
  async create(payload) {
    const apiClient = await getApiClient();
    await apiClient.post(REACT_PREFIX_BASE_PATH, bodyOf(payload, true));
  },
  async update(prefixCode, payload) {
    const apiClient = await getApiClient();
    await apiClient.put(`${REACT_PREFIX_BASE_PATH}/${encode(prefixCode)}`, bodyOf(payload, false));
  },
  async remove(prefixCode) {
    const apiClient = await getApiClient();
    await apiClient.delete(`${REACT_PREFIX_BASE_PATH}/${encode(prefixCode)}`);
  },
  // 新接口没有单独的启停接口：PUT 全量更新，原样带回前缀、说明和排序。
  async setActive(record, isActive) {
    await reactPrefixCodeApi.update(record.prefixCode, buildStatusTogglePayload(record, isActive));
  },
};

/** 创建向导里的「管理前缀」：旧接口（仓库经理也能写）。 */
export const legacyPrefixCodeApi: PrefixCodeApi = {
  async list(query) {
    const apiClient = await getApiClient();
    const response = await apiClient.get(LEGACY_PREFIX_BASE_PATH, { params: listParams(query) });
    return normalizePagedItems(response.data, normalizePrefixCodeItem);
  },
  async create(payload) {
    const apiClient = await getApiClient();
    await apiClient.post(LEGACY_PREFIX_BASE_PATH, bodyOf(payload, true));
  },
  async update(prefixCode, payload) {
    const apiClient = await getApiClient();
    await apiClient.put(`${LEGACY_PREFIX_BASE_PATH}/${encode(prefixCode)}`, bodyOf(payload, false));
  },
  async remove(prefixCode) {
    const apiClient = await getApiClient();
    await apiClient.delete(`${LEGACY_PREFIX_BASE_PATH}/${encode(prefixCode)}`);
  },
  async setActive(record, isActive) {
    const apiClient = await getApiClient();
    await apiClient.patch(`${LEGACY_PREFIX_BASE_PATH}/${encode(record.prefixCode)}/status/${isActive}`);
  },
};

/** 某前缀下的国内商品（只有新接口提供）。 */
export async function fetchPrefixProducts(prefixCode: string, page: number, pageSize = 10) {
  const apiClient = await getApiClient();
  const response = await apiClient.get(`${REACT_PREFIX_BASE_PATH}/${encode(prefixCode)}/products`, { params: { page, pageSize } });
  return normalizePagedItems(response.data, normalizePrefixCodeProduct);
}

/** 页签抬头的「共 N 个 · 启用 M」：各取一条只为拿 total，与 Web 一样。 */
export async function fetchPrefixOverview() {
  const [all, active] = await Promise.all([
    reactPrefixCodeApi.list({ page: 1, pageSize: 1 }),
    reactPrefixCodeApi.list({ page: 1, pageSize: 1, isActive: true }),
  ]);
  return { total: all.total, enabled: active.total };
}
