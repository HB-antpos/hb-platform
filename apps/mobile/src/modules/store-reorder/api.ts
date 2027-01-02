// 订货推荐接口：基础路径 /react/v1/store-inventory/reorder（apiClient 的 baseURL 已含 /api）。
// apiClient 的响应拦截器已把 { success, data } 解包成 data；失败时抛错，错误码见 errors.ts。
// 这里只给数组字段兜底，不改任何数字。App 里不做「重新计算」，所以没有 refresh。
import { cartQuantitiesOf, type CartQuantities } from "./logic";
import type {
  OrderLineInput,
  PlacedOrder,
  ReorderItemPage,
  ReorderOpportunity,
  ReorderOpportunityList,
  ReorderOverview,
  ReorderStores,
} from "./types";

const BASE_PATH = "/react/v1/store-inventory/reorder";
/** 现有的订货购物车接口（分店向仓库订货），订货推荐只读它、往里加，不改它。 */
const CART_PATH = "/react/v1/store-order/cart";

async function getApiClient() {
  // 延迟加载，让纯逻辑测试不必初始化 React Native 运行时。
  const { apiClient } = await import("@/shared/api/client");
  return apiClient;
}

async function get<T>(path: string, params?: object, signal?: AbortSignal): Promise<T> {
  const client = await getApiClient();
  return (await client.get<T>(`${BASE_PATH}/${path}`, { params, signal })).data;
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const client = await getApiClient();
  return (await client.post<T>(`${BASE_PATH}/${path}`, body)).data;
}

function arrayOf<T>(value: T[] | null | undefined): T[] {
  return Array.isArray(value) ? value : [];
}

function withLines(order: PlacedOrder): PlacedOrder {
  return { ...order, lines: arrayOf(order.lines) };
}

/** 账号能看哪几家店的订货推荐、各店启用了库存没有。 */
export async function fetchReorderStores(signal?: AbortSignal): Promise<ReorderStores> {
  const raw = await get<ReorderStores>("stores", undefined, signal);
  return { canManage: raw?.canManage === true, canSeeCost: raw?.canSeeCost === true, stores: arrayOf(raw?.stores) };
}

/** 一家店的总览：什么时候算的、各供应商该订几个。 */
export async function fetchReorderOverview(storeCode: string, signal?: AbortSignal): Promise<ReorderOverview> {
  const raw = await get<ReorderOverview>("overview", { storeCode }, signal);
  return { ...raw, suppliers: arrayOf(raw.suppliers) };
}

/** 一家供应商的全部推荐行，一次取完：四个页签在本机按 status 分。 */
export async function fetchReorderItems(storeCode: string, supplierCode: string, signal?: AbortSignal): Promise<ReorderItemPage> {
  const raw = await get<ReorderItemPage>("items", { storeCode, supplierCode, all: true }, signal);
  return { ...raw, items: arrayOf(raw.items) };
}

/** 别店好卖、本店没有的商品。limit 只管先列几个，已加入订货的一定都带上。 */
export async function fetchReorderOpportunities(
  storeCode: string,
  supplierCode: string,
  limit: number,
  signal?: AbortSignal,
): Promise<ReorderOpportunityList> {
  const raw = await get<ReorderOpportunityList>("opportunities", { storeCode, supplierCode, limit }, signal);
  return { ...raw, items: arrayOf(raw.items), total: typeof raw.total === "number" ? raw.total : 0 };
}

export function addReorderOpportunity(storeCode: string, productCode: string, quantity: number): Promise<ReorderOpportunity> {
  return post("opportunities/add", { storeCode, productCode, quantity });
}

/** 撤回「已加入订货」。 */
export function removeReorderOpportunity(storeCode: string, productCode: string): Promise<ReorderOpportunity> {
  return post("opportunities/remove", { storeCode, productCode });
}

/** 本店点「不要」；返回的 expiresDate 是到哪天为止不再推荐。 */
export function dismissReorderOpportunity(
  storeCode: string,
  productCode: string,
  reason: string,
): Promise<{ expiresDate?: string }> {
  return post("opportunities/dismiss", { storeCode, productCode, reason: reason.trim() || undefined });
}

/** 这家供应商的「已下单」：还在等货的，加上近两个月已经结了的。 */
export async function fetchPlacedOrders(storeCode: string, supplierCode: string, signal?: AbortSignal): Promise<PlacedOrder[]> {
  return arrayOf(await get<PlacedOrder[]>("placed-orders", { storeCode, supplierCode }, signal)).map(withLines);
}

/** 标「已下单」（澳洲供应商）。仓库供应商后端会拒绝，走购物车。 */
export async function placeReorder(storeCode: string, supplierCode: string, lines: readonly OrderLineInput[]): Promise<PlacedOrder> {
  return withLines(await post<PlacedOrder>("placed-orders", { storeCode, supplierCode, lines }));
}

export async function cancelPlacedOrder(placedOrderGuid: string): Promise<PlacedOrder> {
  return withLines(await post<PlacedOrder>(`placed-orders/${encodeURIComponent(placedOrderGuid)}/cancel`, {}));
}

// ---- 订货购物车 ----

/** 这家店订货购物车里各商品现在的数量。购物车是整家店共用的，别的同事加的也在里面。 */
export async function fetchOrderCartQuantities(storeCode: string, signal?: AbortSignal): Promise<CartQuantities> {
  const client = await getApiClient();
  return cartQuantitiesOf((await client.get<unknown>(`${CART_PATH}/${encodeURIComponent(storeCode)}`, { signal })).data);
}

/** 往购物车里加一个商品。后端是在原有数量上累加，不是改成这个数。 */
export async function addToOrderCart(storeCode: string, productCode: string, quantity: number): Promise<void> {
  const client = await getApiClient();
  await client.post(`${CART_PATH}/add`, { storeCode, productCode, quantity });
}
