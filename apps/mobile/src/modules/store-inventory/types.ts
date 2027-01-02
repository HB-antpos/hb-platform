/**
 * 分店库存接口（/react/v1/store-inventory）的数据结构，和网页端 apps/web/src/types/storeInventory.ts 一致。
 * - 后端不返回值为 null 的字段，所以可空字段都写成可选；
 * - 日期（yyyy-MM-dd）和时间（yyyy-MM-ddTHH:mm:ss）都是分店当地的，不带时区，按字面显示，不做时区换算。
 */

/** counted 实盘 / accumulated 入库累计 / predicted 预测 / none 无库存数据 */
export type StockSource = "counted" | "accumulated" | "predicted" | "none";
/** credible 较可信（半年内 2 次及以上进货）/ reference 参考（只有 1 次） */
export type StockConfidence = "credible" | "reference";

/** 一个商品、或套装一个子项的库存数字。 */
export interface StockFigures {
  source: StockSource;
  confidence?: StockConfidence;
  /** 没有库存数据时不返回 */
  quantity?: number;
  isOversold: boolean;
  /** 有几件销量没分出是哪个子项；不为 0 要核对 */
  unresolvedSalesQuantity: number;
  salesToday: number;
  sales28Days: number;
  averageDailySales: number;
  /** 近 28 天没卖过的算不出 */
  daysOfCover?: number;
  lastCountedAt?: string;
  lastReceivedAt?: string;
  /** 套装那一行是几套 */
  lastReceivedQuantity?: number;
}

export interface StockChild extends StockFigures {
  setCodeId: string;
  itemNumber?: string;
  barcode?: string;
  /** false = 子项已停用，不算进合计；只有商品库存页会返回 */
  isActive: boolean;
}

export interface StockItem extends StockFigures {
  productCode: string;
  itemNumber?: string;
  barcode?: string;
  productName?: string;
  productImage?: string;
  supplierCode?: string;
  supplierName?: string;
  /** 几个条码共用这一个库存 */
  barcodeCount: number;
  /** 套装折合几套 */
  setQuantity?: number;
  outOfStockChildCount: number;
  /** 2 个及以上子项的套装才有 */
  children: StockChild[];
}

/** low 还能卖不到 7 天 / attention 卖超或有销量没分出子项 */
export type StockStatusFilter = "low" | "attention";
export type StockSort = "cover" | "quantity" | "sales" | "received";

export interface StockListQuery {
  storeCode: string;
  source?: StockSource;
  status?: StockStatusFilter;
  keyword?: string;
  sort?: StockSort;
  descending?: boolean;
  page: number;
  pageSize: number;
}

export interface StockPage {
  storeCode: string;
  /** 库存算到哪一天；没有 = 刚启用，还没算完 */
  stockDate?: string;
  salesSyncedAt?: string;
  items: StockItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface StockSummary {
  storeCode: string;
  stockDate?: string;
  salesSyncedAt?: string;
  productCount: number;
  countedCount: number;
  accumulatedCount: number;
  predictedCount: number;
  lowStockCount: number;
  attentionCount: number;
  /** 半年内卖过、但没有库存数据的商品 */
  untrackedCount: number;
}

/** 盘点时，同一个商品在别的区域上次盘到的，减掉之后卖的，还剩几件。 */
export interface OtherAreaCount {
  areaGuid: string;
  areaName?: string;
  countedAt: string;
  countedQuantity: number;
  soldQuantity: number;
  /** 不为 0 = 其间另有进出，不知道放在哪个区域，没算进来 */
  movedQuantity: number;
  remaining: number;
}

/** 盘点那一步：实盘数怎么加出来的，和当时的预测差多少。 */
export interface StockCountInfo {
  countGuid?: string;
  /** 没有 = 单品盘点 */
  areaName?: string;
  countedAt: string;
  countedByName?: string;
  shelfQuantity: number;
  boxQuantity: number;
  otherAreas: OtherAreaCount[];
  countedQuantity: number;
  /** 盘点当天、盘点之前卖的：已经不在货架上，不再扣 */
  soldBefore: number;
  /** 盘点那一刻照预测口径算的数；新店、半年内没有进货的没有 */
  predictedQuantity?: number;
}

/** start 新店从 0 开始 / count 盘点，从这一刻起以实盘数为准 / receipt 进货 / sales 卖出 / out 返仓等其它增减 */
export type StockStepKind = "start" | "count" | "receipt" | "sales" | "out";

export interface StockStep {
  kind: StockStepKind;
  date: string;
  through?: string;
  quantity: number;
  /** 这一步之后的结余，归零之前的数，可能为负 */
  balance: number;
  /** 这一段卖超了，从 0 接着往后算 */
  resetToZero: boolean;
  /** 盘点那一步才有 */
  count?: StockCountInfo;
}

export interface StockExplanation {
  /** 套装是子项编号，其余商品是空串 */
  setCodeId: string;
  steps: StockStep[];
}

export interface StockDetail {
  storeCode: string;
  storeName: string;
  stockDate?: string;
  salesSyncedAt?: string;
  enabledDate: string;
  isNewStoreMode: boolean;
  item: StockItem;
  explanations: StockExplanation[];
}

/** 按商品批量取库存；enabled=false = 这家店没启用库存，页面什么都不显示。 */
export interface StockQueryResult {
  storeCode: string;
  enabled: boolean;
  stockDate?: string;
  salesSyncedAt?: string;
  items: StockItem[];
}

export type ReceiptDocumentType = "invoice" | "order";
export type ReceiveMethod = "manual" | "on-sign" | "overdue";
/** document-removed 不能选，是单据删除、退回或换了分店时系统替它撤的；transfer-* 是调货那边撤销发出、撤销签收时记的。 */
export type UndoReason =
  | "wrong-document"
  | "wrong-quantity"
  | "goods-returned"
  | "document-removed"
  | "transfer-dispatch-undone"
  | "transfer-receive-undone"
  | "other";

/** 手工登记的四种：自用、损耗、其它入库、其它出库；只有 other-in 是加库存。 */
export type AdjustmentKind = "store-use" | "write-off" | "other-in" | "other-out";

/** 自用 cleaning、display、office / 损耗 damaged、expired、stolen / 其它入库 gift、no-document / 其它出库 return-to-supplier；每种都有 other。 */
export type AdjustmentReason =
  | "cleaning"
  | "display"
  | "office"
  | "damaged"
  | "expired"
  | "stolen"
  | "gift"
  | "no-document"
  | "return-to-supplier"
  | "other";

export type StockMovementKind =
  | "invoice"
  | "order"
  | "sale"
  | "unresolved-sale"
  | "transfer-in"
  | "transfer-out"
  | AdjustmentKind
  | "count";

export interface StockMovement {
  id: string;
  kind: StockMovementKind;
  /** 销售和启用前的单据只有日期，时间是 0 点 */
  at: string;
  /** 从哪天起算；和 at 不是同一天才有 */
  effectiveDate?: string;
  quantity: number;
  documentType?: ReceiptDocumentType;
  /** 单据后来删了就没有；盘点的是盘点单 */
  documentGuid?: string;
  /** 盘点的是区域名，单品盘点没有 */
  documentNo?: string;
  supplierName?: string;
  method?: ReceiveMethod;
  operatorName?: string;
  isReversal: boolean;
  /** 单据的是撤销原因，自用、损耗、其它出入库的是登记原因 */
  reason?: UndoReason | AdjustmentReason;
  note?: string;
  isReversed: boolean;
  /** 启用日之前的单据：没有入库，只参与预测 */
  isBeforeEnabled: boolean;
}

export interface StockMovementPage {
  items: StockMovement[];
  total: number;
  page: number;
  pageSize: number;
}

export interface StockTicket {
  orderGuid: string;
  soldAt: string;
  quantity: number;
  barcode?: string;
  kind?: "child" | "whole" | "unresolved";
  setCodeId?: string;
  itemNumber?: string;
}

export type ReceiptStatus = "pending" | "partial" | "received";

export interface ReceiptDocument {
  documentType: ReceiptDocumentType;
  documentGuid: string;
  documentNo?: string;
  supplierCode?: string;
  supplierName?: string;
  documentDate: string;
  status: ReceiptStatus;
  lineCount: number;
  quantity: number;
  unmatchedCount: number;
  receivedLineCount: number;
  receivedQuantity: number;
  /** 仓库订单装了几箱、签收了几箱；没有箱时不返回 */
  cartonCount?: number;
  signedCartonCount?: number;
  receivedAt?: string;
  method?: ReceiveMethod;
  operatorName?: string;
  /** 入过库又撤销、现在还没重新入库的才有 */
  undoneAt?: string;
  undoReason?: UndoReason;
  canReceive: boolean;
  canUndo: boolean;
}

export interface ReceiptListQuery {
  storeCode: string;
  /** open = 还没入完的（待入库和部分入库） */
  status?: ReceiptStatus | "open";
  /** 只要今天（分店当地）入过库、现在没撤销的 */
  receivedToday?: boolean;
  keyword?: string;
  page: number;
  pageSize: number;
}

export interface ReceiptPage {
  items: ReceiptDocument[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ReceiptSummary {
  pendingInvoiceCount: number;
  pendingOrderCount: number;
  partialCount: number;
  receivedTodayQuantity: number;
  receivedTodayInvoiceCount: number;
  receivedTodayOrderCount: number;
}

/** ready 待入库 / received 已入库 / unmatched 没匹配到商品 / ignored 不用入库 */
export type ReceiptLineState = "ready" | "received" | "unmatched" | "ignored";

export interface ReceiptLineChild {
  setCodeId: string;
  itemNumber?: string;
  barcode?: string;
  documentQuantity: number;
  receivedQuantity: number;
  remainingQuantity: number;
}

export interface ReceiptLine {
  lineGuid: string;
  state: ReceiptLineState;
  productCode?: string;
  itemNumber?: string;
  barcode?: string;
  productName?: string;
  productImage?: string;
  documentQuantity: number;
  /** 套装行是各子项平均下来几套 */
  receivedQuantity: number;
  /** 不改实收、直接点入库时会加多少 */
  remainingQuantity: number;
  /** 套装展开的子项；不是套装为空数组 */
  children: ReceiptLineChild[];
}

export interface ReceiptDetail {
  document: ReceiptDocument;
  storeCode: string;
  /** 单据要入的内容是哪一版。入库时原样带回去，单据在核对之后变过就不入，要重新核对 */
  version: string;
  lines: ReceiptLine[];
}

/** 改过实收的行；没列出来的行按单据数量入库。 */
export interface ReceiveLineInput {
  lineGuid: string;
  quantity?: number;
  children?: { setCodeId: string; quantity: number }[];
}

export interface ReceiptOutcome {
  documentType: ReceiptDocumentType;
  documentGuid: string;
  status: ReceiptStatus;
  lineCount: number;
  quantity: number;
  unmatchedCount: number;
}

/** 一家分店的库存设置；App 只用来判断启用没有、能不能入库，不在这里改。 */
export interface InventoryStore {
  storeCode: string;
  storeName: string;
  /** 这个账号能不能在这家店入库、撤销 */
  canReceive: boolean;
  /** 能不能盘点 */
  canCount: boolean;
  /** 能不能登记自用、损耗和其它出入库 */
  canAdjust: boolean;
  isEnabled: boolean;
  /** 仓库订单签收后自动入库 */
  autoReceiveOnSign: boolean;
  /** 启用了但没有 = 正在算 */
  stockDate?: string;
  /** 该店当地今天 */
  today: string;
}

export interface InventoryStores {
  canManage: boolean;
  stores: InventoryStore[];
}
