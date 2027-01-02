import type { OtherAreaCount, StockSource } from "../types";

/**
 * 盘点接口（/react/v1/store-inventory/stocktake/…）的数据结构，和后端 StocktakeDtos.cs 一致。
 * 约定同第 1 批的 types.ts：空值字段整个不返回，所以写成可选；日期时间是分店当地的字面值，可能带几位小数秒。
 * App 不显示金额；待认领的备注在网页上看。这几个字段没有列。
 */

export type CountStatus = "in-progress" | "submitted" | "voided";

/** 还没提交的那张单，区域行和单品盘点用。 */
export interface OpenCount {
  countGuid: string;
  startedAt: string;
  counterName: string;
  lineCount: number;
}

export interface StockArea {
  areaGuid: string;
  name: string;
  sortOrder: number;
  isActive: boolean;
  lastCountedAt?: string;
  lastLineCount?: number;
  /** 几天没盘了；没盘过的没有 */
  daysSinceCounted?: number;
  openCount?: OpenCount;
}

export interface StocktakeOverview {
  storeCode: string;
  storeName: string;
  today: string;
  /** 没有 = 刚启用，整店还没算完：可以先盘，核对和提交要等 */
  stockDate?: string;
  canCount: boolean;
  canEditAreas: boolean;
  /** 停用的排在最后 */
  areas: StockArea[];
  areaCount: number;
  countedAreaCountThisMonth: number;
  storedCartonCount: number;
  storedCartonQuantity: number;
  untrackedProductCount: number;
  /** 自己没提交的单品盘点 */
  openProductCount?: OpenCount;
}

export interface CountTotals {
  matchedCount: number;
  overCount: number;
  overQuantity: number;
  shortCount: number;
  shortQuantity: number;
  /** 原来没有库存数据、没得比的 */
  noDataCount: number;
  largeCount: number;
}

export interface CountSummary {
  countGuid: string;
  storeCode: string;
  /** 没有 = 单品盘点 */
  areaGuid?: string;
  areaName?: string;
  status: CountStatus;
  startedAt: string;
  counterName: string;
  submittedAt?: string;
  submittedByName?: string;
  voidedAt?: string;
  voidedByName?: string;
  voidReason?: string;
  lineCount: number;
  /** 提交过的才有 */
  totals?: CountTotals;
}

export interface CountPage {
  items: CountSummary[];
  total: number;
  page: number;
  pageSize: number;
}

export interface CountProductChild {
  setCodeId: string;
  itemNumber?: string;
  barcode?: string;
  codes: string[];
  storedCartonCount: number;
  storedQuantity: number;
}

/** 盘点时看到的商品：带全部的码，断网时手机自己认；不带系统库存。 */
export interface CountProduct {
  productCode: string;
  itemNumber?: string;
  barcode?: string;
  productName?: string;
  productImage?: string;
  codes: string[];
  /** 本店存放的箱。套装在这里一整套算 1 件，只给人看；盘点用的是各子项自己的件数 */
  storedCartonCount: number;
  storedQuantity: number;
  /** 不是套装为空 */
  children: CountProductChild[];
}

export interface CountLineResult {
  otherAreaQuantity: number;
  otherAreas: OtherAreaCount[];
  /** 实盘：货架 + 存放的箱 + 别的区域 */
  countedQuantity: number;
  systemQuantity?: number;
  systemSource: StockSource;
  /** 没有 = 原来没有库存数据，没得比 */
  difference?: number;
  isLarge: boolean;
}

export interface CountLine {
  lineGuid: string;
  productCode: string;
  /** 不是套装的是空串 */
  setCodeId: string;
  itemNumber?: string;
  childItemNumber?: string;
  barcode?: string;
  productName?: string;
  productImage?: string;
  shelfQuantity: number;
  boxQuantity: number;
  boxCount: number;
  countedAt: string;
  countedByName?: string;
  /** 提交时选了「没货了，记 0」补出来的 */
  isZeroFill: boolean;
  /** 商品删了或套装改过，要删掉这一行才能提交 */
  isInvalid: boolean;
  /** 核对和提交之后才有；录数量时不给看系统里的数 */
  result?: CountLineResult;
}

/** 上次在这个区域盘到的：只列商品和子项，不带数量。 */
export interface ExpectedProduct {
  product: CountProduct;
  setCodeIds: string[];
}

export type UnclaimedStatus = "pending" | "claimed" | "dismissed";

export interface Unclaimed {
  unclaimedGuid: string;
  countGuid: string;
  code: string;
  quantity?: number;
  /** 照片在网页上看，这里只用来说有没有 */
  photoUrl?: string;
  status: UnclaimedStatus;
  claimedItemNumber?: string;
  claimedProductName?: string;
  createdAt: string;
  createdByName?: string;
}

export interface CountDetail {
  count: CountSummary;
  lines: CountLine[];
  expected: ExpectedProduct[];
  unclaimed: Unclaimed[];
}

/** 扫到的码认成什么。not-tracked = 无码商品，不管库存。 */
export type LookupStatus = "found" | "choose-child" | "choose-product" | "not-found" | "not-tracked";

export interface CountLookup {
  status: LookupStatus;
  product?: CountProduct;
  setCodeId?: string;
  /** 扫到的是外箱的码 */
  isCaseCode: boolean;
  /** 这个商品在这张单里已经录过的行，别人用另一台手机录的也在；手机自己认出来的没有 */
  lines?: CountLine[];
  candidates: CountProduct[];
}

export interface SalesToday {
  quantity: number;
  lastSoldAt?: string;
}

/** add 再加几件 / set 重数，以这次为准 / remove 这一行不要 */
export type EntryMode = "add" | "set" | "remove";

/** 这台手机录的先后：服务器靠它排。光看时刻会反：手机的钟会中途对准，补传会晚到。 */
export interface EntryOrder {
  /** 手机上这张单的哪一份草稿。草稿没了再开同一张单，是另一份，重新编号 */
  draftId: string;
  /** 越录越大，不一定连着 */
  sequence: number;
}

export interface EntryInput extends Partial<EntryOrder> {
  entryId: string;
  /** 手机没认出来的只有码，由服务器认 */
  code?: string;
  productCode?: string;
  setCodeId?: string;
  mode: EntryMode;
  quantity: number;
  /** 箱里一共几件；不传 = 按打包记录自动算 */
  boxQuantity?: number;
  secondsAgo: number;
}

/** 前两种才算存上；closed = 单子已经提交或作废，没记进去；其余要人处理。 */
export type EntryStatus =
  | "saved"
  | "duplicate"
  | "choose-child"
  | "choose-product"
  | "not-found"
  | "not-tracked"
  | "invalid"
  | "closed";

export interface EntryResult {
  entryId: string;
  status: EntryStatus;
  message?: string;
  /** 存上了才有；存上之后这一行是删掉的，也没有 */
  line?: CountLine;
  product?: CountProduct;
  candidates: CountProduct[];
}

export interface EntriesResult {
  count: CountSummary;
  results: EntryResult[];
}

/** 上次在这个区域盘到、这次没盘到的。 */
export interface MissingProduct {
  productCode: string;
  setCodeId: string;
  itemNumber?: string;
  childItemNumber?: string;
  productName?: string;
  productImage?: string;
  lastCountedAt: string;
  lastQuantity: number;
}

export interface CountReview {
  count: CountSummary;
  /** 核对的是哪一版；提交时带回去，核对之后单子又改过就不让提交 */
  version: string;
  totals: CountTotals;
  lines: CountLine[];
  missing: MissingProduct[];
  pendingUnclaimedCount: number;
}

/** zero 没货了，记 0 / keep 没盘，保持不变 */
export type MissingAction = "zero" | "keep";

export interface MissingDecision {
  productCode: string;
  setCodeId: string;
  action: MissingAction;
}

export interface UnclaimedInput {
  entryId: string;
  code: string;
  quantity?: number;
  photoKey?: string;
}
