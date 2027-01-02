import { getLookupFallbackBarcodes } from "@/modules/scanner/barcode-variants";
import type {
  AdjustmentKind,
  AdjustmentReason,
  InventoryStore,
  ReceiptDetail,
  ReceiptDocument,
  ReceiptLine,
  ReceiptLineChild,
  ReceiptListQuery,
  ReceiptSummary,
  ReceiveLineInput,
  StockFigures,
  StockItem,
  StockListQuery,
  StockMovement,
  StockMovementKind,
  StockSort,
  StockSource,
  StockStatusFilter,
  StockStep,
  StockSummary,
} from "./types";

/**
 * 库存各页的纯逻辑：数字和日期怎么显示、列表筛选、扫码定位、核对实收。
 * 口径和网页端 apps/web/src/pages/PosAdmin/StoreInventory/logic.ts 一致；不依赖 React Native 和 i18n，方便单测。
 * 接口给的日期时间都是分店当地的，这里只按字面切，不做时区换算。
 */

export const EMPTY_CELL = "—";
/** 预测出来的库存，数字前面一律带它。 */
export const APPROX = "≈";
/** 还能卖不到几天算「低库存」，和接口的 status=low 同一条线。 */
export const LOW_COVER_DAYS = 7;
/** 供应商编码 200 = 自家仓库的货，界面上写「仓库」。 */
export const WAREHOUSE_SUPPLIER_CODE = "200";

// ---- 分店 ----

/** 首页打开哪家店：在这页切换过的 → App 当前选的分店 → 第一家。只在已启用库存的店里挑。 */
export function pickInventoryStore(
  stores: readonly InventoryStore[],
  requested: string | null,
  selected: string | undefined,
): InventoryStore | null {
  const find = (storeCode: string | null | undefined) => stores.find((store) => store.storeCode === storeCode);
  return find(requested) ?? find(selected) ?? stores[0] ?? null;
}

// ---- 数字 ----

/** 件数：千分位，最多两位小数，负数用「−」。 */
export function formatQuantity(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value)
    ? value.toLocaleString("en-AU", { maximumFractionDigits: 2 }).replace("-", "−")
    : EMPTY_CELL;
}

/** 夹在一句话里的库存数（含折合几套）：预测的前面带「≈」。单独一行的大数字用 StockNumber。 */
export function formatStock(source: StockSource, quantity: number | null | undefined): string {
  return `${source === "predicted" ? APPROX : ""}${formatQuantity(quantity)}`;
}

/** 进出数量：+24、−20。 */
export function formatSigned(value: number): string {
  return value > 0 ? `+${formatQuantity(value)}` : formatQuantity(value);
}

/** 日均：一位小数；卖得很慢的（不到 0.1）留两位，免得都显示成 0。 */
export function formatAverage(value: number): string {
  if (!value) return "0";
  return String(Number(value.toFixed(value < 0.1 ? 2 : 1)));
}

/** 最多两位小数，和接口的限制一致。 */
export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export type Cover = { kind: "unknown" } | { kind: "out" } | { kind: "days"; days: number; isLow: boolean };

/** 还能卖几天。没有库存数据、或近 28 天没卖过的算不出；天数往下取整，6.8 天显示 6 天。 */
export function coverOf(figures: Pick<StockFigures, "quantity" | "daysOfCover">): Cover {
  if (typeof figures.quantity !== "number") return { kind: "unknown" };
  if (figures.quantity <= 0) return { kind: "out" };
  if (typeof figures.daysOfCover !== "number") return { kind: "unknown" };
  return { kind: "days", days: Math.floor(figures.daysOfCover), isLow: figures.daysOfCover < LOW_COVER_DAYS };
}

// ---- 日期 ----

const DAY_MS = 86_400_000;

function dayNumber(date: string): number {
  return Math.floor(Date.parse(`${date.slice(0, 10)}T00:00:00Z`) / DAY_MS);
}

/** 离今天快一年了，只写月日会看错，要带上年份。 */
export function needsYear(value: string, today: string): boolean {
  return Math.abs(dayNumber(today) - dayNumber(value)) >= 300;
}

/** 分店当地时间的「时:分」。 */
export function timeOf(value: string): string {
  return value.slice(11, 16);
}

export function isSameDay(value: string, today: string): boolean {
  return value.slice(0, 10) === today;
}

// ---- 翻页 ----

/** 往下滚还有没有下一页。这一页是空的也停，免得总数偏大时一直翻。 */
export function nextPageOf(
  last: { items: readonly unknown[]; total: number; page: number },
  pages: readonly { items: readonly unknown[] }[],
): number | undefined {
  const loaded = pages.reduce((sum, page) => sum + page.items.length, 0);
  return last.items.length > 0 && loaded < last.total ? last.page + 1 : undefined;
}

/** 把各页接起来。翻页的时候前面多了或少了一条，同一条会在两页里都出现，只留第一次的。 */
export function mergePages<T>(data: { pages: readonly { items: readonly T[] }[] } | undefined, keyOf: (item: T) => string): T[] {
  const merged = new Map<string, T>();
  for (const item of data?.pages.flatMap((page) => page.items) ?? []) {
    if (!merged.has(keyOf(item))) merged.set(keyOf(item), item);
  }
  return [...merged.values()];
}

/** 列表缓存只留第一页；不是列表的原样还回去。 */
export function keepFirstPage(data: unknown): unknown {
  const list = data as { pages?: unknown[]; pageParams?: unknown[] } | undefined;
  return Array.isArray(list?.pages) && Array.isArray(list.pageParams)
    ? { ...list, pages: list.pages.slice(0, 1), pageParams: list.pageParams.slice(0, 1) }
    : data;
}

// ---- 库存列表 ----

export const STOCK_LIST_FILTERS = ["all", "counted", "accumulated", "predicted", "low", "attention", "none"] as const;
/** 一排胶囊只能选一个：全部、按来源、按状态。 */
export type StockListFilter = (typeof STOCK_LIST_FILTERS)[number];
export const STOCK_SORTS: readonly StockSort[] = ["cover", "quantity", "sales", "received"];
export const STOCK_PAGE_SIZE = 50;

export interface StockListFilters {
  filter: StockListFilter;
  keyword: string;
  sort: StockSort;
}

export function parseStockFilter(value: string): StockListFilter {
  return STOCK_LIST_FILTERS.find((filter) => filter === value) ?? "all";
}

/** 有这种商品才放出来的胶囊（还没盘点过的店没有「实盘」）；正按它看着的要留着，不然看不出筛了什么。 */
export function visibleStockFilters(summary: StockSummary | undefined, current: StockListFilter): StockListFilter[] {
  const totals: Partial<Record<StockListFilter, number>> = {
    counted: summary?.countedCount,
    accumulated: summary?.accumulatedCount,
    predicted: summary?.predictedCount,
    none: summary?.untrackedCount,
  };
  return STOCK_LIST_FILTERS.filter(
    (filter) => filter === "all" || filter === "low" || filter === "attention" || filter === current || Boolean(totals[filter]),
  );
}

/** 没有库存数据的商品只有销量，按别的都排不出来。 */
export function effectiveSort({ filter, sort }: Pick<StockListFilters, "filter" | "sort">): StockSort {
  return filter === "none" ? "sales" : sort;
}

export function toStockListQuery(storeCode: string, filters: StockListFilters, page: number): StockListQuery {
  const { filter, keyword } = filters;
  const status: StockStatusFilter | undefined = filter === "low" || filter === "attention" ? filter : undefined;
  const source: StockSource | undefined = status || filter === "all" ? undefined : (filter as StockSource);
  const sort = effectiveSort(filters);
  return {
    storeCode,
    source,
    status,
    keyword: keyword || undefined,
    sort,
    // 天数、库存少的在前；销量多的、刚入库的在前。
    descending: sort === "sales" || sort === "received",
    page,
    pageSize: STOCK_PAGE_SIZE,
  };
}

/** 两个列表缓存键（["store-inventory", "stocks", 分店, 条件]）只差搜索的字。 */
export function isSameStockView(previous: readonly unknown[] | undefined, current: readonly unknown[]): boolean {
  if (!previous || previous[2] !== current[2]) return false;
  const [before, after] = [previous[3] as StockListFilters, current[3] as StockListFilters];
  return before.filter === after.filter && before.sort === after.sort;
}

/** 套装子项的条码后四位，方便对着货架看。 */
export function barcodeTail(barcode: string | null | undefined): string | null {
  const code = barcode?.trim();
  return code && code.length > 4 ? code.slice(-4) : null;
}

/** 打开哪个商品；带子项编号就直接看套装里的这一个。 */
export interface StockTarget {
  productCode: string;
  setCodeId?: string;
}

/**
 * 扫到或输入的码是哪个商品：货号、条码完全一样的才算；搜到的总共只有一个也算（一品多码的副码不在返回里）。
 * 几个子项共用一个码时分不出是哪个，打开整个套装。定不下来返回空，由页面把搜到的列出来。
 */
export function matchStockCode(items: readonly StockItem[], code: string): StockTarget | null {
  const wanted = code.trim().toLowerCase();
  const isSame = (value: string | undefined) => value?.trim().toLowerCase() === wanted;
  const targets = items.flatMap((item): StockTarget[] => {
    const { productCode } = item;
    if (isSame(item.itemNumber) || isSame(item.barcode)) return [{ productCode }];
    const children = item.children.filter((child) => isSame(child.itemNumber) || isSame(child.barcode));
    if (children.length === 0) return [];
    return [children.length === 1 ? { productCode, setCodeId: children[0].setCodeId } : { productCode }];
  });
  if (targets.length === 1) return targets[0];
  return targets.length === 0 && items.length === 1 ? { productCode: items[0].productCode } : null;
}

/** open 定下来了，直接打开 / list 搜到几个，列出来让人选 */
export type StockLookup =
  | { kind: "open"; target: StockTarget }
  | { kind: "list"; filter: "all" | "none"; keyword: string };

/**
 * 扫到或输入一个码：有库存数据的和没有的一起找，免得扫到一个没进过货的商品只说「没找到」。
 * 这么写的找不到，再依次试前导 0 和箱码换算出来的写法。
 */
export async function lookupStock(
  code: string,
  search: (filter: "all" | "none", keyword: string) => Promise<readonly StockItem[]>,
): Promise<StockLookup | null> {
  for (const keyword of [code, ...getLookupFallbackBarcodes(code)]) {
    const [tracked, untracked] = await Promise.all([search("all", keyword), search("none", keyword)]);
    const items = [...tracked, ...untracked];
    if (items.length === 0) continue;
    const target = matchStockCode(items, keyword);
    return target ? { kind: "open", target } : { kind: "list", filter: tracked.length > 0 ? "all" : "none", keyword };
  }
  return null;
}

// ---- 盘点时的预测准不准 ----

/** 盘点那一刻的预测比实盘多几件（负数是少几件）、差占实盘的百分之几；实盘是 0 的算不出百分比。 */
export function forecastGapOf(predicted: number, counted: number): { difference: number; percent: number | null } {
  const difference = round2(predicted - counted);
  return { difference, percent: counted > 0 ? Math.round((Math.abs(difference) / counted) * 100) : null };
}

/** 「怎么算出来的」从哪里起头：启用那天的 0，或者盘到的数。这一步写的是剩几件，不是加减了几件。 */
export function isOpeningStep({ kind }: Pick<StockStep, "kind">): boolean {
  return kind === "start" || kind === "count";
}

// ---- 流水 ----

export function isSaleMovement(movement: Pick<StockMovement, "kind">): boolean {
  return movement.kind === "sale" || movement.kind === "unresolved-sale";
}

/** 手工登记的四种，和各自能选的原因（接口只收这几个）。 */
export const ADJUSTMENT_REASONS: Readonly<Record<AdjustmentKind, readonly AdjustmentReason[]>> = {
  "store-use": ["cleaning", "display", "office", "other"],
  "write-off": ["damaged", "expired", "stolen", "other"],
  "other-in": ["gift", "no-document", "other"],
  "other-out": ["return-to-supplier", "other"],
};

export function isAdjustmentKind(kind: StockMovementKind): kind is AdjustmentKind {
  return kind in ADJUSTMENT_REASONS;
}

// ---- 入库单据 ----

/** open 还没入完的 / today 今天入的 / received 全部已入库的 */
export type ReceiptListKind = "open" | "today" | "received";
export const RECEIPT_PAGE_SIZE = 30;

export function toReceiptListQuery(storeCode: string, kind: ReceiptListKind, keyword: string, page: number): ReceiptListQuery {
  return {
    storeCode,
    status: kind === "today" ? undefined : kind,
    receivedToday: kind === "today" ? true : undefined,
    keyword: keyword || undefined,
    page,
    pageSize: RECEIPT_PAGE_SIZE,
  };
}

/** 还没入完的有几张：待入库的，加上入了一部分的。首页、页签、工作台角标都用这个数。 */
export function openReceiptCount(summary: ReceiptSummary | undefined): number {
  return summary ? summary.pendingInvoiceCount + summary.pendingOrderCount + summary.partialCount : 0;
}

/** sign 去签收 / receive 核对入库 / receiveRest 补入库 / view 只能看 */
export type ReceiptAction = "sign" | "receive" | "receiveRest" | "view";

/** 这张仓库订单签收了会不会自己入库。撤销过的、已经有人手动入过的，后台不再自动入，要自己点。 */
export function isAutoReceived(document: ReceiptDocument, store: Pick<InventoryStore, "autoReceiveOnSign">): boolean {
  return store.autoReceiveOnSign && Boolean(document.cartonCount) && !document.undoneAt && document.method !== "manual";
}

/** 还有箱没签收，签一箱就自动入一箱。 */
export function isReceivedOnSign(document: ReceiptDocument, store: Pick<InventoryStore, "autoReceiveOnSign">): boolean {
  return isAutoReceived(document, store) && (document.signedCartonCount ?? 0) < (document.cartonCount ?? 0);
}

/** 单据卡上的按钮。签收会自动入库的订单让人去签收，没有签收入口的账号只能看；真要手动入，点卡片进去也能入。 */
export function receiptAction(
  document: ReceiptDocument,
  store: Pick<InventoryStore, "autoReceiveOnSign">,
  canSign: boolean,
): ReceiptAction {
  if (!document.canReceive) return "view";
  if (isReceivedOnSign(document, store)) return canSign ? "sign" : "view";
  return document.status === "partial" ? "receiveRest" : "receive";
}

// ---- 核对实收 ----

/** 一格实收：普通商品一行一格，套装一个子项一格。remaining 是还该入多少，退货行是负数。 */
export interface ReceiveSlot {
  key: string;
  setCodeId?: string;
  remaining: number;
}

/**
 * 每一格填的字，按原样留着（打到一半的「12.」不能被改掉），用的时候再解析。
 * 正负跟着单据走：退货行只填退了几件，负号由界面显示，手机的数字键盘上没有负号。
 */
export type ReceiveDraft = Readonly<Record<string, string>>;

const QUANTITY_LIMIT = 1_000_000;

/** 填的字换成件数；空着、不是数字、超过两位小数或太大都返回空，改好之前不能入库。 */
export function parseReceived(text: string | undefined): number | null {
  // 有些地区的数字键盘上小数点是逗号。
  const normalized = (text ?? "").trim().replace(",", ".");
  if (!/^\d+(\.\d{0,2})?$/.test(normalized)) return null;
  const value = Number(normalized);
  return value <= QUANTITY_LIMIT ? value : null;
}

/** 这一行还能入的格子；已经入过的、没匹配到商品的、不用入库的都没有。 */
export function slotsOf(line: ReceiptLine): ReceiveSlot[] {
  if (line.state !== "ready") return [];
  if (line.children.length === 0) return [{ key: line.lineGuid, remaining: line.remainingQuantity }];
  return line.children
    .filter((child) => child.remainingQuantity !== 0)
    .map((child) => ({
      key: `${line.lineGuid}/${child.setCodeId}`,
      setCodeId: child.setCodeId,
      remaining: child.remainingQuantity,
    }));
}

/** 一开始按单据上的数填好，少收、多收的再改。 */
export function createReceiveDraft(detail: ReceiptDetail): ReceiveDraft {
  return Object.fromEntries(detail.lines.flatMap(slotsOf).map((slot) => [slot.key, String(Math.abs(slot.remaining))]));
}

/** 填过的数，和填的时候看的是哪一份明细。 */
export interface EditedDraft {
  detail: ReceiptDetail;
  draft: ReceiveDraft;
}

/**
 * 现在每一格该显示什么。单据在别处变过、重新取过之后：还是那个商品、该入的数也没变的格子，留着填过的；
 * 别的从新单据上的数重新开始，不能拿着旧数去入新单据。
 */
export function draftOf(detail: ReceiptDetail, edited: EditedDraft | null): ReceiveDraft {
  if (edited?.detail === detail) return edited.draft;
  const initial = createReceiveDraft(detail);
  if (!edited) return initial;
  const contentsOf = (source: ReceiptDetail) => new Map(
    source.lines.flatMap((line) => slotsOf(line).map((slot): [string, string] => [slot.key, `${line.productCode}/${slot.remaining}`])),
  );
  const [before, now] = [contentsOf(edited.detail), contentsOf(detail)];
  return Object.fromEntries(
    Object.entries(initial).map(([key, text]) => [key, before.get(key) === now.get(key) ? edited.draft[key] ?? text : text]),
  );
}

/** 这一格实际会入多少，带上正负；没填好是空。 */
function receivedOf(slot: ReceiveSlot, draft: ReceiveDraft): number | null {
  const value = parseReceived(draft[slot.key]);
  return value === null ? null : value * Math.sign(slot.remaining);
}

export interface ReceiveSummary {
  lineCount: number;
  /** 库存一共会变多少件（套装按子项件数算） */
  quantity: number;
  /** 比单据少收几件、多收几件，各算各的：一样少 6 件、另一样多 6 件，不能说成「和单据一样」 */
  short: number;
  over: number;
  /** 还有几格没填好 */
  blankCount: number;
  unmatchedCount: number;
  /** 有套装：件数是各子项加起来的，和单据上写的几套对不上，要说明一句 */
  hasSets: boolean;
}

export function summarizeReceive(detail: ReceiptDetail, draft: ReceiveDraft): ReceiveSummary {
  const ready = detail.lines.filter((line) => slotsOf(line).length > 0);
  const slots = ready.flatMap(slotsOf);
  const values = slots.map((slot) => receivedOf(slot, draft));
  const differences = slots.map((slot) => shortfallOf(slot.remaining, draft[slot.key]));
  const sumOf = (numbers: readonly number[]) => round2(numbers.reduce((sum, value) => sum + value, 0));
  return {
    lineCount: ready.length,
    quantity: sumOf(values.map((value) => value ?? 0)),
    short: sumOf(differences.map((value) => Math.max(0, -value))),
    over: sumOf(differences.map((value) => Math.max(0, value))),
    blankCount: values.filter((value) => value === null).length,
    unmatchedCount: detail.lines.filter((line) => line.state === "unmatched").length,
    hasSets: ready.some(isSetLine),
  };
}

/** 只把改过的行交给接口；没改的由后端按单据数量入。都填好之后才能调用。 */
export function buildReceiveLines(detail: ReceiptDetail, draft: ReceiveDraft): ReceiveLineInput[] {
  return detail.lines.flatMap((line): ReceiveLineInput[] => {
    const slots = slotsOf(line).map((slot) => ({ ...slot, quantity: receivedOf(slot, draft) ?? 0 }));
    if (slots.every((slot) => slot.quantity === slot.remaining)) return [];
    return line.children.length === 0
      ? [{ lineGuid: line.lineGuid, quantity: slots[0].quantity }]
      : [{ lineGuid: line.lineGuid, children: slots.map(({ setCodeId, quantity }) => ({ setCodeId: setCodeId as string, quantity })) }];
  });
}

/** 这一格和单据差多少：负数是少了几件，退货行也按件数比（少退了几件）。没填好不算。 */
export function shortfallOf(remaining: number, text: string | undefined): number {
  const value = parseReceived(text);
  return value === null ? 0 : round2(value - Math.abs(remaining));
}

/** 套装各子项填得一样时，就是收到了几套；不一样就空着，改它等于所有子项一起改。 */
export function receivedSetsText(slots: readonly ReceiveSlot[], draft: ReceiveDraft): string {
  const texts = new Set(slots.map((slot) => draft[slot.key] ?? ""));
  return texts.size === 1 ? [...texts][0] : "";
}

/** 和一开始填好的有没有不一样：离开页面前要不要先问一句。 */
export function isDraftChanged(initial: ReceiveDraft, draft: ReceiveDraft): boolean {
  return Object.keys(initial).some((key) => draft[key] !== initial[key]);
}

/** 这一行按整套算。单据上写的就是某一个子项的码时只进那一个子项，不是一套。 */
export function isSetLine(line: ReceiptLine): boolean {
  return line.children.length > 1;
}

export interface ReceiveRow {
  key: string;
  line: ReceiptLine;
  /** 这一行填的是哪个子项；整套那一行和普通商品没有 */
  child?: ReceiptLineChild;
  /** 排在整套那一行下面的子项 */
  isNested?: boolean;
}

/** 一个商品一行；套装的各子项跟在后面，可以逐个改实收。只进一个子项的就是一行。 */
export function buildReceiveRows(lines: readonly ReceiptLine[]): ReceiveRow[] {
  return lines.flatMap((line): ReceiveRow[] => {
    const isNested = isSetLine(line);
    const children = line.children.map((child) => ({ key: `${line.lineGuid}/${child.setCodeId}`, line, child, isNested }));
    return children.length === 1 ? children : [{ key: line.lineGuid, line }, ...children];
  });
}
