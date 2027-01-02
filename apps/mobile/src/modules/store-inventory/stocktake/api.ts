// 盘点接口。请求封装和数组兜底沿用第 1 批的 ../api.ts；这里不改任何数字。
import { arrayOf, get, post, put, remove } from "../api";
import type {
  CountDetail,
  CountLine,
  CountLookup,
  CountPage,
  CountProduct,
  CountReview,
  CountStatus,
  CountSummary,
  EntriesResult,
  EntryInput,
  MissingDecision,
  SalesToday,
  StockArea,
  StocktakeOverview,
  Unclaimed,
  UnclaimedInput,
} from "./types";

function toProduct(raw: CountProduct): CountProduct {
  return {
    ...raw,
    codes: arrayOf(raw.codes),
    children: arrayOf(raw.children).map((child) => ({ ...child, codes: arrayOf(child.codes) })),
  };
}

function toLine(raw: CountLine): CountLine {
  return raw.result ? { ...raw, result: { ...raw.result, otherAreas: arrayOf(raw.result.otherAreas) } } : raw;
}

function countPath(countGuid: string, action?: string): string {
  const path = `stocktake/counts/${encodeURIComponent(countGuid)}`;
  return action ? `${path}/${action}` : path;
}

// ---- 区域 ----

export async function fetchOverview(storeCode: string, signal?: AbortSignal): Promise<StocktakeOverview> {
  const raw = await get<StocktakeOverview>("stocktake/overview", { storeCode }, signal);
  return { ...raw, areas: arrayOf(raw.areas) };
}

export function createArea(storeCode: string, name: string): Promise<StockArea> {
  return post("stocktake/areas", { storeCode, name });
}

export function updateArea(areaGuid: string, patch: { name?: string; isActive?: boolean }): Promise<StockArea> {
  return put(`stocktake/areas/${encodeURIComponent(areaGuid)}`, patch);
}

/** 没盘过的真删；盘过的后端改成停用，deleted 是 false。 */
export function deleteArea(areaGuid: string): Promise<{ deleted: boolean }> {
  return remove(`stocktake/areas/${encodeURIComponent(areaGuid)}`);
}

export async function sortAreas(storeCode: string, areaGuids: string[]): Promise<void> {
  await post("stocktake/areas/sort", { storeCode, areaGuids });
}

// ---- 一张盘点单 ----

export async function fetchCounts(
  query: { storeCode: string; status?: CountStatus; page: number; pageSize: number },
  signal?: AbortSignal,
): Promise<CountPage> {
  const raw = await get<CountPage>("stocktake/counts", query, signal);
  return { ...raw, items: arrayOf(raw.items) };
}

function toDetail(raw: CountDetail): CountDetail {
  return {
    ...raw,
    lines: arrayOf(raw.lines).map(toLine),
    expected: arrayOf(raw.expected).map((item) => ({ product: toProduct(item.product), setCodeIds: arrayOf(item.setCodeIds) })),
    unclaimed: arrayOf(raw.unclaimed),
  };
}

/** 开始盘。这个区域已经有没提交的，返回的就是那张；不带区域 = 单品盘点，每人一张。 */
export async function startCount(storeCode: string, areaGuid?: string): Promise<CountDetail> {
  return toDetail(await post<CountDetail>("stocktake/counts", { storeCode, areaGuid }));
}

export async function fetchCount(countGuid: string, signal?: AbortSignal): Promise<CountDetail> {
  return toDetail(await get<CountDetail>(countPath(countGuid), undefined, signal));
}

export async function lookupCode(countGuid: string, code: string, signal?: AbortSignal): Promise<CountLookup> {
  const raw = await get<CountLookup>(countPath(countGuid, "lookup"), { code }, signal);
  return {
    ...raw,
    product: raw.product && toProduct(raw.product),
    lines: raw.lines?.map(toLine),
    candidates: arrayOf(raw.candidates).map(toProduct),
  };
}

export function fetchSalesToday(
  query: { storeCode: string; productCode: string; setCodeId: string },
  signal?: AbortSignal,
): Promise<SalesToday> {
  return get("stocktake/sales-today", query, signal);
}

export async function saveEntries(countGuid: string, entries: EntryInput[]): Promise<EntriesResult> {
  const raw = await post<EntriesResult>(countPath(countGuid, "entries"), { entries });
  return {
    ...raw,
    results: arrayOf(raw.results).map((result) => ({
      ...result,
      line: result.line && toLine(result.line),
      product: result.product && toProduct(result.product),
      candidates: arrayOf(result.candidates).map(toProduct),
    })),
  };
}

export async function fetchReview(countGuid: string): Promise<CountReview> {
  const raw = await get<CountReview>(countPath(countGuid, "review"));
  return { ...raw, lines: arrayOf(raw.lines).map(toLine), missing: arrayOf(raw.missing) };
}

export async function submitCount(countGuid: string, version: string, missing: MissingDecision[]): Promise<void> {
  await post(countPath(countGuid, "submit"), { version, missing });
}

/** status 是页面上看到的状态：点作废时别人刚好提交了，后端会拒绝，不会把已提交的也作废掉。 */
export async function voidCount(countGuid: string, status: CountStatus, reason: string): Promise<CountSummary> {
  return post(countPath(countGuid, "void"), { status, reason: reason.trim() || undefined });
}

/** 不认识的码记成「待认领」，以后在网页上认。 */
export function saveUnclaimed(countGuid: string, input: UnclaimedInput): Promise<Unclaimed> {
  return post(countPath(countGuid, "unclaimed"), input);
}
