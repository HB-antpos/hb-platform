// 审核模式里盘点的演示数据：区域、开单、录数量、核对、提交、作废、待认领都走得通。
// 提交之后盘到的数就是商品库存新的起点（store-inventory-routes.ts 的 UnitCount），库存列表、商品页、流水跟着变。
import { lookupKnownCode } from "../store-inventory/stocktake/codes";
import { slotKey } from "../store-inventory/stocktake/draft";
import type {
  CountDetail,
  CountLine,
  CountLookup,
  CountProduct,
  CountReview,
  CountStatus,
  CountSummary,
  CountTotals,
  EntriesResult,
  EntryInput,
  EntryResult,
  MissingDecision,
  MissingProduct,
  OpenCount,
  SalesToday,
  StockArea,
  StocktakeOverview,
  Unclaimed,
  UnclaimedInput,
} from "../store-inventory/stocktake/types";
import type { OtherAreaCount } from "../store-inventory/types";
import { createIosReviewImagePreview } from "./helpers";
import {
  BASE_PATH,
  countsBefore,
  isBefore,
  itemOf,
  OPERATOR,
  paged,
  ReviewRejection,
  rollForward,
  sourceOf,
  soldBetween,
  soldOn,
  STORE_CODE,
  STORE_NAME,
  sum,
  ticketsOf,
  type InventoryRoute,
  type Product,
  type ReviewState,
  type StockEvent,
  type Unit,
  type UnitCount,
} from "./store-inventory-routes";

/** 本店存放、还没拆的箱。套装按整套装的：一套算 1 件，每个子项各有这么多件。 */
const STORED_BOXES: Record<string, { storedCartonCount: number; storedQuantity: number }> = {
  "REV-PROD-001": { storedCartonCount: 1, storedQuantity: 24 },
  "REV-PROD-003": { storedCartonCount: 1, storedQuantity: 6 },
};
const storedOf = (product: Product) => STORED_BOXES[product.productCode] ?? { storedCartonCount: 0, storedQuantity: 0 };
/** 无码商品：收银台手动输价格用的那种，不管库存。 */
const OPEN_ITEM_BARCODE = "9330000000994";
/** 差到这么多件就排在前面，让人回去再数一遍。 */
const LARGE_DIFFERENCE = 3;

interface ReviewEntry extends Pick<EntryInput, "entryId" | "mode" | "quantity" | "boxQuantity"> {
  at: string;
}

interface ReviewCountLine {
  product: Product;
  unit: Unit;
  entries: ReviewEntry[];
  isZeroFill?: boolean;
}

interface ReviewCount {
  countGuid: string;
  area?: StockArea;
  status: CountStatus;
  startedAt: string;
  counterName: string;
  lines: ReviewCountLine[];
  unclaimed: Unclaimed[];
  /** 已经记过的待认领：重传同一条不会记两次 */
  unclaimedEntries: Map<string, Unclaimed>;
  /** 提交时定下来的结果；之后库存再变，这张单上的不变 */
  submitted?: { at: string; lines: CountLine[]; totals: CountTotals };
  voided?: { at: string; reason?: string };
}

interface Stocktake {
  areas: StockArea[];
  counts: ReviewCount[];
  nextId: number;
}

const stocktakes = new WeakMap<ReviewState, Stocktake>();

function stocktakeOf(state: ReviewState): Stocktake {
  const stocktake = stocktakes.get(state);
  if (!stocktake) throw new Error("IOS_REVIEW_STOCKTAKE_NOT_SEEDED");
  return stocktake;
}

// ---- 商品和码 ----

function countProductOf(product: Product): CountProduct {
  const { productCode, itemNumber, barcode, productName, otherBarcodes, units } = product;
  return {
    productCode, itemNumber, barcode, productName,
    codes: [barcode, itemNumber, productCode, ...otherBarcodes],
    ...storedOf(product),
    children: units.length > 1
      ? units.map((unit) => ({
        setCodeId: unit.setCodeId, itemNumber: unit.itemNumber, barcode: unit.barcode, codes: [unit.barcode, unit.itemNumber],
        ...storedOf(product),
      }))
      : [],
  };
}

export function lookupCode(state: ReviewState, code: string): CountLookup {
  return lookupKnownCode(state.products.map(countProductOf), code)
    ?? { status: code === OPEN_ITEM_BARCODE ? "not-tracked" : "not-found", isCaseCode: false, candidates: [] };
}

export function slotIn(state: ReviewState, productCode: string | undefined, setCodeId: string | undefined): { product: Product; unit: Unit } {
  const product = state.products.find((item) => item.productCode === productCode);
  const unit = product?.units.find((item) => item.setCodeId === setCodeId);
  if (!product || !unit) throw new ReviewRejection("PRODUCT_NOT_FOUND", "找不到这个商品");
  return { product, unit };
}

// ---- 一行盘到多少 ----

/** 按录入时刻重放。删掉的没有。 */
function countedOf({ product, entries }: ReviewCountLine): { shelf: number; box: number; at: string } | null {
  let result: { shelf: number; box: number; at: string } | null = null;
  [...entries].sort((a, b) => a.at.localeCompare(b.at)).forEach(({ mode, quantity, boxQuantity, at }) => {
    result = mode === "remove"
      ? null
      : { shelf: (mode === "add" ? result?.shelf ?? 0 : 0) + quantity, box: boxQuantity ?? result?.box ?? storedOf(product).storedQuantity, at };
  });
  return result;
}

const keyOf = ({ product, unit }: Pick<ReviewCountLine, "product" | "unit">) =>
  slotKey({ productCode: product.productCode, setCodeId: unit.setCodeId });

function lineOf(count: ReviewCount, line: ReviewCountLine): CountLine | null {
  const counted = countedOf(line);
  if (!counted) return null;
  const { product, unit } = line;
  return {
    lineGuid: `${count.countGuid}-${product.productCode}-${unit.setCodeId}`,
    productCode: product.productCode, setCodeId: unit.setCodeId, itemNumber: product.itemNumber,
    childItemNumber: product.units.length > 1 ? unit.itemNumber : undefined, barcode: unit.barcode, productName: product.productName,
    shelfQuantity: counted.shelf, boxQuantity: counted.box,
    boxCount: counted.box > 0 ? storedOf(product).storedCartonCount : 0,
    countedAt: counted.at, countedByName: count.counterName, isZeroFill: line.isZeroFill === true, isInvalid: false,
  };
}

function linesOf(count: ReviewCount): CountLine[] {
  return count.submitted?.lines ?? count.lines.flatMap((line) => lineOf(count, line) ?? []);
}

/** 别的区域上次盘到、现在还剩几件：之后卖掉的先从盘得早的区域里扣。最近一次单品盘点之前的不算。 */
function otherAreasOf(unit: Unit, event: StockEvent, areaGuid: string | undefined, areas: readonly StockArea[]): OtherAreaCount[] {
  if (!areaGuid) return [];
  const earlier = countsBefore(unit, event);
  const single = earlier.findIndex((count) => !count.areaGuid);
  const others = earlier
    .slice(0, single < 0 ? undefined : single)
    .filter((count, index, all) => count.areaGuid !== areaGuid && all.findIndex((item) => item.areaGuid === count.areaGuid) === index)
    .reverse();
  const remaining = others.map((count) => count.info.shelfQuantity);
  others.forEach((count, index) => {
    let sold = soldBetween(unit, count.daysAgo - 1, others[index + 1]?.daysAgo ?? event.daysAgo);
    for (let area = 0; area <= index; area += 1) {
      const taken = Math.min(remaining[area], sold);
      remaining[area] -= taken;
      sold -= taken;
    }
  });
  const moves = [...unit.deliveries, ...unit.adjustments.filter((item) => !item.undoneAt)];
  return others.map((count, index) => ({
    areaGuid: count.areaGuid ?? "", areaName: areas.find((area) => area.areaGuid === count.areaGuid)?.name, countedAt: count.at,
    countedQuantity: count.info.shelfQuantity, soldQuantity: count.info.shelfQuantity - remaining[index],
    movedQuantity: sum(moves.filter((move) => isBefore(count, move) && isBefore(move, event)), (move) => move.quantity),
    remaining: remaining[index],
  }));
}

/** 盘到的和系统里的差多少。核对时看的、提交时记下的是同一个算法。 */
function compare(state: ReviewState, count: ReviewCount, line: ReviewCountLine, event: StockEvent): { line: CountLine; unitCount: UnitCount } | null {
  const counted = lineOf(count, line);
  if (!counted) return null;
  const { product, unit } = line;
  const otherAreas = otherAreasOf(unit, event, count.area?.areaGuid, stocktakeOf(state).areas);
  const otherAreaQuantity = sum(otherAreas, (area) => area.remaining);
  const countedQuantity = counted.shelfQuantity + counted.boxQuantity + otherAreaQuantity;
  const systemSource = countsBefore(unit, event).length > 0 ? "counted" : sourceOf(product, unit);
  const systemQuantity = systemSource === "none" ? undefined : rollForward(state, product, unit, event).quantity;
  const difference = systemQuantity === undefined ? undefined : countedQuantity - systemQuantity;
  return {
    line: {
      ...counted,
      result: {
        otherAreaQuantity, otherAreas, countedQuantity, systemQuantity, systemSource, difference,
        isLarge: Math.abs(difference ?? 0) >= LARGE_DIFFERENCE,
      },
    },
    unitCount: {
      ...event, at: counted.countedAt, countGuid: count.countGuid, areaGuid: count.area?.areaGuid, difference,
      info: {
        countGuid: count.countGuid, areaName: count.area?.name, countedAt: counted.countedAt, countedByName: count.counterName,
        shelfQuantity: counted.shelfQuantity, boxQuantity: counted.boxQuantity, otherAreas, countedQuantity,
        soldBefore: soldOn(unit, event.daysAgo),
        predictedQuantity: sourceOf(product, unit) === "none" ? undefined : Math.max(0, rollForward(state, product, unit, event, null).quantity),
      },
    },
  };
}

function totalsOf(lines: readonly CountLine[]): CountTotals {
  const differences = lines.map((line) => line.result?.difference);
  const over = differences.filter((value): value is number => value !== undefined && value > 0);
  const short = differences.filter((value): value is number => value !== undefined && value < 0);
  return {
    matchedCount: differences.filter((value) => value === 0).length,
    overCount: over.length, overQuantity: sum(over, (value) => value),
    shortCount: short.length, shortQuantity: -sum(short, (value) => value),
    noDataCount: differences.filter((value) => value === undefined).length,
    largeCount: lines.filter((line) => line.result?.isLarge).length,
  };
}

/** 差得多的在前；没得比的排最后。 */
function byDifference(a: CountLine, b: CountLine): number {
  const size = (line: CountLine) => (line.result?.difference === undefined ? -1 : Math.abs(line.result.difference));
  return size(b) - size(a);
}

// ---- 单子 ----

function summaryOf(count: ReviewCount): CountSummary {
  const { countGuid, area, status, startedAt, counterName, submitted, voided } = count;
  return {
    countGuid, storeCode: STORE_CODE, areaGuid: area?.areaGuid, areaName: area?.name, status, startedAt, counterName,
    submittedAt: submitted?.at, submittedByName: submitted && counterName,
    voidedAt: voided?.at, voidedByName: voided && OPERATOR, voidReason: voided?.reason,
    lineCount: linesOf(count).length, totals: submitted?.totals,
  };
}

/** 上次在这个区域盘到、之后没有被单品盘点取代的。 */
function expectedOf(state: ReviewState, count: ReviewCount): { product: Product; unit: Unit; last: UnitCount }[] {
  const { area } = count;
  if (!area || count.status !== "in-progress") return [];
  return state.products.flatMap((product) => product.units.flatMap((unit) => {
    const counts = countsBefore(unit);
    const last = counts.find((item) => item.areaGuid === area.areaGuid || !item.areaGuid);
    return last?.areaGuid && last.info.shelfQuantity > 0 ? [{ product, unit, last }] : [];
  }));
}

function detailOf(state: ReviewState, count: ReviewCount): CountDetail {
  const expected = new Map<Product, string[]>();
  expectedOf(state, count).forEach(({ product, unit }) => expected.set(product, [...(expected.get(product) ?? []), unit.setCodeId]));
  return {
    count: summaryOf(count),
    lines: linesOf(count),
    expected: [...expected].map(([product, setCodeIds]) => ({ product: countProductOf(product), setCodeIds })),
    unclaimed: count.unclaimed,
  };
}

function open(state: ReviewState, area: StockArea | undefined, counterName: string, startedAt: string): ReviewCount {
  const stocktake = stocktakeOf(state);
  const count: ReviewCount = {
    countGuid: `review-count-${(stocktake.nextId += 1)}`, area, status: "in-progress", startedAt, counterName,
    lines: [], unclaimed: [], unclaimedEntries: new Map(),
  };
  stocktake.counts.push(count);
  return count;
}

function lineIn(count: ReviewCount, slot: { product: Product; unit: Unit }): ReviewCountLine {
  const existing = count.lines.find((line) => keyOf(line) === keyOf(slot));
  if (existing) return existing;
  const line: ReviewCountLine = { ...slot, entries: [] };
  count.lines.push(line);
  return line;
}

function saveEntry(state: ReviewState, count: ReviewCount, input: EntryInput): EntryResult {
  const { entryId, mode, quantity, boxQuantity, secondsAgo } = input;
  const found = input.productCode
    ? { status: "found" as const, product: undefined, candidates: [], productCode: input.productCode, setCodeId: input.setCodeId }
    : { ...lookupCode(state, input.code ?? ""), productCode: undefined };
  if (found.status !== "found") return { entryId, status: found.status, product: found.product, candidates: found.candidates };

  const line = lineIn(count, slotIn(state, found.productCode ?? found.product?.productCode, found.setCodeId));
  const answer = (status: "saved" | "duplicate"): EntryResult => ({ entryId, status, line: lineOf(count, line) ?? undefined, candidates: [] });
  if (line.entries.some((entry) => entry.entryId === entryId)) return answer("duplicate");
  if (count.status !== "in-progress") return { entryId, status: "closed", message: "这张盘点单已经提交或作废", candidates: [] };
  // 演示的时间不走：刚录的都算现在，断网补传的按隔了几秒往前推，不会早于开单。
  const at = new Date(Date.parse(`${state.nowText}Z`) - secondsAgo * 1000).toISOString().slice(0, 19);
  line.entries.push({ entryId, mode, quantity, boxQuantity, at: at < count.startedAt ? count.startedAt : at });
  return answer("saved");
}

function reviewOf(state: ReviewState, count: ReviewCount): CountReview {
  if (count.status !== "in-progress") throw new ReviewRejection("COUNT_NOT_OPEN", "这张盘点单已经提交或作废");
  const event = state.happen(0);
  const lines = count.lines.flatMap((line) => compare(state, count, line, event)?.line ?? []).sort(byDifference);
  const counted = new Set(lines.map(slotKey));
  return {
    count: summaryOf(count),
    version: lines.map((line) => `${slotKey(line)}=${line.shelfQuantity}+${line.boxQuantity}`).sort().join("|"),
    totals: totalsOf(lines),
    lines,
    missing: expectedOf(state, count).filter((slot) => !counted.has(keyOf(slot))).map(({ product, unit, last }): MissingProduct => ({
      productCode: product.productCode, setCodeId: unit.setCodeId, itemNumber: product.itemNumber,
      childItemNumber: product.units.length > 1 ? unit.itemNumber : undefined, productName: product.productName,
      lastCountedAt: last.at, lastQuantity: last.info.shelfQuantity,
    })),
    pendingUnclaimedCount: count.unclaimed.length,
  };
}

/** 盘到的数从 event 那一刻起就是库存。 */
function submit(state: ReviewState, count: ReviewCount, event: StockEvent) {
  const results = count.lines.flatMap((line) => compare(state, count, line, event) ?? []);
  results.forEach(({ line, unitCount }) => slotIn(state, line.productCode, line.setCodeId).unit.counts.push(unitCount));
  const lines = results.map((result) => result.line).sort(byDifference);
  count.submitted = { at: event.at, lines, totals: totalsOf(lines) };
  count.status = "submitted";
}

function voidCount(state: ReviewState, count: ReviewCount, reason?: string) {
  const voided = { at: state.nowText, reason };
  state.products.flatMap((product) => product.units).flatMap((unit) => unit.counts)
    .filter((item) => item.countGuid === count.countGuid)
    .forEach((item) => { item.voided = { at: voided.at, note: reason }; });
  count.voided = voided;
  count.status = "voided";
}

// ---- 区域 ----

/** 上次什么时候盘的、有没有没提交的，都从单子上算。 */
function areaOf(state: ReviewState, area: StockArea): StockArea {
  const counts = stocktakeOf(state).counts.filter((count) => count.area?.areaGuid === area.areaGuid);
  const last = counts.filter((count) => count.status === "submitted").sort((a, b) => (a.submitted!.at < b.submitted!.at ? 1 : -1))[0];
  const current = counts.find((count) => count.status === "in-progress");
  return {
    ...area,
    lastCountedAt: last?.submitted?.at,
    lastLineCount: last && linesOf(last).length,
    daysSinceCounted: last?.submitted && Math.round((Date.parse(state.day(0)) - Date.parse(last.submitted.at.slice(0, 10))) / 86_400_000),
    openCount: current && openCountOf(current),
  };
}

function openCountOf(count: ReviewCount): OpenCount {
  const { countGuid, startedAt, counterName } = count;
  return { countGuid, startedAt, counterName, lineCount: linesOf(count).length };
}

function overviewOf(state: ReviewState): StocktakeOverview {
  const { areas, counts } = stocktakeOf(state);
  const rows = [...areas]
    .sort((a, b) => Number(b.isActive) - Number(a.isActive) || a.sortOrder - b.sortOrder)
    .map((area) => areaOf(state, area));
  const active = rows.filter((area) => area.isActive);
  const single = counts.find((count) => !count.area && count.status === "in-progress");
  return {
    storeCode: STORE_CODE, storeName: STORE_NAME, today: state.day(0), stockDate: state.day(0), canCount: true, canEditAreas: true,
    areas: rows,
    areaCount: active.length,
    countedAreaCountThisMonth: active.filter((area) => area.lastCountedAt?.slice(0, 7) === state.day(0).slice(0, 7)).length,
    storedCartonCount: sum(Object.values(STORED_BOXES), (stored) => stored.storedCartonCount),
    storedCartonQuantity: sum(Object.values(STORED_BOXES), (stored) => stored.storedQuantity),
    untrackedProductCount: state.products.filter((product) => itemOf(state, product).source === "none").length,
    openProductCount: single && openCountOf(single),
  };
}

function requireNewName(areas: readonly StockArea[], name: string, except?: StockArea) {
  if (areas.some((area) => area !== except && area.name.toLowerCase() === name.toLowerCase())) {
    throw new ReviewRejection("COUNT_AREA_NAME_EXISTS", "已经有叫这个名字的区域");
  }
}

/** 几个区域各是一种样子：刚盘过、别人正在盘、很久没盘、还没盘过、已停用。 */
export function seedStocktake(state: ReviewState) {
  const areas = ["Aisle 1", "Aisle 2", "Aisle 3", "Checkout", "Window display"].map((name, index): StockArea =>
    ({ areaGuid: `review-area-${index + 1}`, name, sortOrder: index + 1, isActive: name !== "Window display" }));
  stocktakes.set(state, { areas, counts: [], nextId: 0 });
  const [firstAisle, secondAisle, thirdAisle] = areas;
  const [mug, towel, candles, , , card] = state.products;
  const enter = (count: ReviewCount, product: Product, unit: Unit, quantity: number) =>
    lineIn(count, { product, unit }).entries.push({ entryId: `seed-${count.lines.length}`, mode: "add", quantity, at: count.startedAt });

  const old = state.happen(20);
  const oldCount = open(state, thirdAisle, OPERATOR, old.at);
  enter(oldCount, mug, mug.units[0], 20);
  enter(oldCount, candles, candles.units[0], 18);
  enter(oldCount, candles, candles.units[1], 13);
  submit(state, oldCount, old);

  const recent = state.happen(3);
  const recentCount = open(state, firstAisle, "Emma", recent.at);
  enter(recentCount, mug, mug.units[0], 21);
  enter(recentCount, card, card.units[0], 52);
  submit(state, recentCount, recent);

  const shared = open(state, secondAisle, "Emma", state.nowText);
  enter(shared, towel, towel.units[0], 12);
}

export function registerStoreStocktakeRoutes(route: InventoryRoute) {
  const areaPath = new RegExp(`^${BASE_PATH}/stocktake/areas/([^/]+)$`);
  const countPath = (action = "") => new RegExp(`^${BASE_PATH}/stocktake/counts/([^/]+)${action && `/${action}`}$`);
  const findArea = (state: ReviewState, areaGuid: string | undefined) => {
    const area = stocktakeOf(state).areas.find((item) => item.areaGuid === areaGuid);
    if (!area) throw new ReviewRejection("COUNT_AREA_NOT_FOUND", "找不到这个区域");
    return area;
  };
  const findCount = (state: ReviewState, match: RegExpMatchArray | null) => {
    const count = stocktakeOf(state).counts.find((item) => item.countGuid === match?.[1]);
    if (!count) throw new ReviewRejection("COUNT_NOT_FOUND", "找不到这张盘点单");
    return count;
  };
  const requireIdle = (state: ReviewState, area: StockArea) => {
    if (areaOf(state, area).openCount) throw new ReviewRejection("COUNT_AREA_IN_USE", "这个区域还有没提交的盘点单");
  };

  route("GET", "stocktake/overview", (state) => overviewOf(state));
  route("POST", "stocktake/areas", (state, { body }) => {
    const stocktake = stocktakeOf(state);
    const { name } = body as { name: string };
    requireNewName(stocktake.areas, name);
    const area: StockArea = {
      areaGuid: `review-area-new-${(stocktake.nextId += 1)}`, name, isActive: true,
      sortOrder: Math.max(0, ...stocktake.areas.map((item) => item.sortOrder)) + 1,
    };
    stocktake.areas.push(area);
    return areaOf(state, area);
  });
  route("POST", "stocktake/areas/sort", (state, { body }) => {
    const { areaGuids } = body as { areaGuids: string[] };
    areaGuids.forEach((areaGuid, index) => { findArea(state, areaGuid).sortOrder = index + 1; });
    return overviewOf(state).areas;
  });
  route("PUT", areaPath, (state, { match, body }) => {
    const area = findArea(state, match?.[1]);
    const { name, isActive } = body as { name?: string; isActive?: boolean };
    if (name !== undefined) requireNewName(stocktakeOf(state).areas, name, area);
    if (isActive === false) requireIdle(state, area);
    Object.assign(area, { name: name ?? area.name, isActive: isActive ?? area.isActive });
    return areaOf(state, area);
  });
  route("DELETE", areaPath, (state, { match }) => {
    const area = findArea(state, match?.[1]);
    requireIdle(state, area);
    const stocktake = stocktakeOf(state);
    const deleted = !stocktake.counts.some((count) => count.area === area);
    if (deleted) stocktake.areas = stocktake.areas.filter((item) => item !== area);
    else area.isActive = false;
    return { deleted };
  });

  route("GET", "stocktake/counts", (state, { query }) => {
    const status = query.get("status");
    return paged([...stocktakeOf(state).counts].reverse().filter((count) => !status || count.status === status).map(summaryOf), query);
  });
  route("POST", "stocktake/counts", (state, { body }) => {
    const { areaGuid } = body as { areaGuid?: string };
    const area = areaGuid ? findArea(state, areaGuid) : undefined;
    if (area?.isActive === false) throw new ReviewRejection("COUNT_AREA_NOT_FOUND", "这个区域不存在，或者已经停用");
    const existing = stocktakeOf(state).counts.find((count) => count.status === "in-progress" && count.area === area);
    return detailOf(state, existing ?? open(state, area, OPERATOR, state.nowText));
  });
  route("GET", countPath(), (state, { match }) => detailOf(state, findCount(state, match)));
  route("GET", countPath("lookup"), (state, { match, query }): CountLookup => {
    const found = lookupCode(state, query.get("code") ?? "");
    return { ...found, lines: linesOf(findCount(state, match)).filter((line) => line.productCode === found.product?.productCode) };
  });
  route("POST", countPath("entries"), (state, { match, body }): EntriesResult => {
    const count = findCount(state, match);
    const results = (body as { entries: EntryInput[] }).entries.map((entry) => saveEntry(state, count, entry));
    return { count: summaryOf(count), results };
  });
  route("GET", countPath("review"), (state, { match }) => reviewOf(state, findCount(state, match)));
  route("POST", countPath("submit"), (state, { match, body }) => {
    const count = findCount(state, match);
    const { version, missing } = body as { version: string; missing: MissingDecision[] };
    if (count.status !== "submitted") {
      const review = reviewOf(state, count);
      if (version !== review.version) throw new ReviewRejection("COUNT_CHANGED", "核对之后这张单又有改动");
      const actions = new Map(missing.map((item) => [slotKey(item), item.action]));
      if (review.missing.some((item) => !actions.has(slotKey(item)))) {
        throw new ReviewRejection("COUNT_MISSING_UNDECIDED", "还有上次盘到、这次没盘到的商品没有选");
      }
      if (count.area && !count.area.isActive) {
        throw new ReviewRejection("COUNT_AREA_NOT_FOUND", "这个区域已经停用或删除了：重新启用它再提交，或者作废这张单");
      }
      review.missing.filter((item) => actions.get(slotKey(item)) === "zero").forEach((item) => {
        const line = lineIn(count, slotIn(state, item.productCode, item.setCodeId));
        line.isZeroFill = true;
        line.entries.push({ entryId: `zero-${slotKey(item)}`, mode: "set", quantity: 0, at: state.nowText });
      });
      if (linesOf(count).length === 0) throw new ReviewRejection("COUNT_EMPTY", "还没有录商品");
      submit(state, count, state.happen(0));
    }
    return detailOf(state, count);
  });
  route("POST", countPath("void"), (state, { match, body }) => {
    const count = findCount(state, match);
    const { status, reason } = body as { status: CountStatus; reason?: string };
    if (count.status !== "voided") {
      if (count.status !== status) throw new ReviewRejection("COUNT_CHANGED", "这张盘点单刚刚有变化");
      voidCount(state, count, reason);
    }
    return summaryOf(count);
  });
  route("POST", countPath("unclaimed"), (state, { match, body }): Unclaimed => {
    const count = findCount(state, match);
    const { entryId, code, quantity, photoKey } = body as UnclaimedInput;
    const existing = count.unclaimedEntries.get(entryId);
    if (existing) return existing;
    if (count.status === "voided") throw new ReviewRejection("COUNT_NOT_OPEN", "这张盘点单已经作废");
    const unclaimed: Unclaimed = {
      unclaimedGuid: `review-unclaimed-${(stocktakeOf(state).nextId += 1)}`, countGuid: count.countGuid, code, quantity,
      photoUrl: photoKey && createIosReviewImagePreview().uri,
      status: "pending", createdAt: state.nowText, createdByName: OPERATOR,
    };
    count.unclaimed.push(unclaimed);
    count.unclaimedEntries.set(entryId, unclaimed);
    return unclaimed;
  });
  route("GET", "stocktake/sales-today", (state, { query }): SalesToday => {
    const { product, unit } = slotIn(state, query.get("productCode") ?? undefined, query.get("setCodeId") ?? "");
    return { quantity: soldOn(unit, 0), lastSoldAt: ticketsOf(state, product, [unit], state.day(0))[0]?.soldAt };
  });
}
