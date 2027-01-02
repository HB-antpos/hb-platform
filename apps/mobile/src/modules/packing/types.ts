// 与后端 Features/Packing/PackingDtos.cs 对应；后端统一 WhenWritingNull，空字段在归一化时补成 null。

export const CARTON_STATUS = { packing: 1, sealed: 2, inTransit: 3, voided: 9 } as const;
export const PALLET_STATUS = { building: 1, sealed: 2, inTransit: 3, voided: 9 } as const;
/**
 * 去向：0 未指定、1 本地存放、2 其他分店（code 是分店编码）、3 总仓（编码固定 WAREHOUSE）。
 * 运输公司不是去向，是「怎么送」：carrierGuid 为空 = 自己送 / 对方来取。
 */
export const DESTINATION_TYPE = { unassigned: 0, local: 1, store: 2, warehouse: 3 } as const;
/** 总仓作为所属地点 / 去向的固定编码。 */
export const WAREHOUSE_OWNER_CODE = "WAREHOUSE";

export type CartonFilter = "all" | "packing" | "blank" | "stored" | "outgoing";
export type PalletFilter = "all" | "building" | "stored" | "outgoing";
/** 装箱计数方式：每扫 +1、按中包。要先看数量再装入，用「自动添加」开关。 */
export type ScanCountMode = "each" | "pack";
/** 扫到箱里已有的商品：累加到原有数量上，或用本次数量覆盖原有数量。 */
export type ExistingItemMode = "add" | "replace";

/** 账号能操作的一个所属地点：一家分店，或总仓。 */
export interface PackOwner {
  code: string;
  name: string;
  isWarehouse: boolean;
  /**
   * 在这个地点能不能重新开箱 / 开托：店长、管理员，或单独授了「分店重新开箱」权限的店员。
   * 旧后端没有这个字段、以及「可发往的地点」候选里为空，这时按是不是店长判断。
   */
  canReopen?: boolean | null;
}

export interface PackScope {
  owners: PackOwner[];
  isManager: boolean;
  isAdmin: boolean;
}

export interface PackDestination {
  destinationType: number;
  /** 收货地点编码（分店编码或总仓编码）；本地存放 / 未指定时为 null。 */
  code: string | null;
  name: string | null;
  carrierGuid: string | null;
  carrierName: string | null;
}

/** 请求体里的去向（与后端 PackingDestinationRequestDto 对应）。 */
export interface PackDestinationRequest {
  destinationType: number;
  destinationCode: string | null;
  carrierGuid: string | null;
}

export interface PackCartonSummary {
  cartonGuid: string;
  cartonNo: string;
  status: number;
  ownerCode: string;
  ownerName: string;
  originCode: string;
  /** 标签上的 FROM。 */
  originName: string;
  destination: PackDestination;
  skuCount: number;
  pieceCount: number;
  palletGuid: string | null;
  palletNo: string | null;
  locationCode: string | null;
  weightKg: number | null;
  orderGuid: string | null;
  orderNo: string | null;
  createdByName: string;
  createdAtUtc: string;
  sealedByName: string | null;
  sealedAtUtc: string | null;
  dispatchedByName: string | null;
  dispatchedAtUtc: string | null;
  receivedByName: string | null;
  receivedAtUtc: string | null;
  updatedAtUtc: string;
  /** 最近一次改动的人；建好后没改过为 null。加这个字段以前的改动查不到人，也是 null。 */
  updatedByName: string | null;
  remark: string | null;
  // ---- 批量箱标（预打印空箱标）；旧后端没有这些字段，归一化时补成 isBlank=false、labelPrintCount=0 ----
  /** 预先批量创建、预先打印标签的箱；状态仍是装箱中（status=1）。 */
  isBlank: boolean;
  batchGuid: string | null;
  /** 在批内的序号（从 1 起）与该批总张数，标签上的 LABEL i / n。 */
  batchSeq: number | null;
  batchCount: number | null;
  /** 第一次装入商品或扫码启用的时间；空箱标没有它就是「未启用」。 */
  activatedAtUtc: string | null;
  /** 标签已成功打印的次数；0 = 还没打印。 */
  labelPrintCount: number;
  labelPrintedAtUtc: string | null;
  /** 箱里件数最多的那款商品，首页卡片显示它的图和品名；只有箱列表接口带，空箱和旧后端为 null。 */
  coverProduct: PackProductCandidate | null;
}

/** 套装的一个子项，以及这一行里分给它的件数（没分的是 0）。 */
export interface PackSetChild {
  setCodeId: string;
  itemNumber: string | null;
  barcode: string | null;
  quantity: number;
}

export interface PackCartonItem {
  productCode: string;
  itemNumber: string | null;
  productName: string | null;
  barcode: string | null;
  productImage: string | null;
  /** 这个商品在箱里的合计件数；套装分了子项时 = 各子项件数 + 没分子项的整套件数。 */
  quantity: number;
  middlePackageQuantity: number | null;
  packingQuantity: number | null;
  /** 关联订货单时的配货数；商品不在订货单上为 null。 */
  orderQuantity: number | null;
  packedInOtherCartons: number;
  updatedAtUtc: string;
  /**
   * 套装的全部子项和各自的件数。只有启用了库存的分店装套装时才有；
   * 其余情况（不是套装、分店没启用库存、总仓、旧后端）都是空数组，界面和原来一样。
   */
  children: PackSetChild[];
  /** 没分到子项、按整套算的件数；没有子项时为 null。 */
  unassignedQuantity: number | null;
}

export interface PackProductCandidate {
  productCode: string;
  itemNumber: string | null;
  productName: string | null;
  barcode: string | null;
  productImage: string | null;
}

/** 只查不装：关掉「自动添加」时，扫到商品先看箱里已有几件。 */
export interface PackCartonLookup {
  cartonGuid: string;
  product: PackProductCandidate;
  middlePackageQuantity: number | null;
  quantityInCarton: number;
  /** 扫到的是外箱箱码：不知道一箱几件，要先让人输。 */
  isCaseCode: boolean;
  /** 这个套装的子项和箱里各自已有的件数；不记子项时是空数组（见 PackCartonItem.children）。 */
  children: PackSetChild[];
  /** 扫到的正好是某个子项自己的码时，是那个子项的编号：输件数时默认选它。 */
  matchedSetCodeId: string | null;
}

export interface PackCartonDetail extends PackCartonSummary {
  items: PackCartonItem[];
  changedProductCode: string | null;
  /**
   * 现在可以撤销发出 / 撤销签收（箱的状态允许、所属分店启用了库存）。
   * 只给所属地点的账号；旧后端、没启用库存的分店都是 false，界面上没有这两个按钮。能不能点还要看重新开箱的权限。
   */
  canUndoDispatch: boolean;
  canUndoReceive: boolean;
}

export interface PackCartonList {
  items: PackCartonSummary[];
  /** 装箱中的箱数（本地点）。 */
  packingCount: number;
  /** 本地存放：已封箱、所属地点是本地点、没有在路上的箱数。 */
  storedCount: number;
  /** 已发出：本地点发出、还在路上或对方已签收的箱数。 */
  outgoingCount: number;
  /** 待签收：发给本地点、还没签收的托盘和散箱批数。 */
  incomingCount: number;
  /** 还没启用的空箱标张数（packingCount 已不含它们）；旧后端没有该字段为 null，据此隐藏批量箱标入口。 */
  blankCount: number | null;
  /** 符合当前筛选和关键字的总箱数，比 items 多就能「加载更多」；旧后端没有该字段为 null，不显示加载更多。 */
  totalCount: number | null;
}

/** 复制箱的结果：新箱已封箱，按箱号升序；duplicate=true 表示同一个请求号重放，返回之前建好的那几只。 */
export interface PackCopyResult {
  sourceCartonNo: string;
  duplicate: boolean;
  cartons: PackCartonSummary[];
}

export interface PackPalletSummary {
  palletGuid: string;
  palletNo: string;
  status: number;
  ownerCode: string;
  ownerName: string;
  originCode: string;
  originName: string;
  destination: PackDestination;
  consignmentNo: string | null;
  locationCode: string | null;
  weightKg: number | null;
  cartonCount: number;
  /** 托盘上还没被签收的箱数。 */
  inTransitCartonCount: number;
  skuCount: number;
  pieceCount: number;
  createdByName: string;
  createdAtUtc: string;
  sealedByName: string | null;
  sealedAtUtc: string | null;
  dispatchedByName: string | null;
  dispatchedAtUtc: string | null;
  receivedByName: string | null;
  receivedAtUtc: string | null;
  updatedAtUtc: string;
  updatedByName: string | null;
  remark: string | null;
}

export interface PackPalletDetail extends PackPalletSummary {
  cartons: PackCartonSummary[];
  /** 签收整托数量对不上（COUNT_MISMATCH）时带回托盘上实际还在路上的箱数。 */
  actualInTransitCartonCount: number | null;
  /** 现在可以整托撤销发出 / 撤销签收；含义同 PackCartonDetail 上的两项。 */
  canUndoDispatch: boolean;
  canUndoReceive: boolean;
}

export interface PackPalletList {
  items: PackPalletSummary[];
  buildingCount: number;
  storedCount: number;
}

export interface PackResolveResult {
  kind: "carton" | "pallet";
  guid: string;
  no: string;
  /** 扫到箱号时：箱所在托盘。 */
  palletGuid: string | null;
}

export interface PackCarrier {
  carrierGuid: string;
  name: string;
  remark: string | null;
  isActive: boolean;
}

/** 分店自己维护的存放位置；总仓取现有货位（barcode 是货位条码）。 */
export interface PackLocation {
  locationGuid: string;
  ownerCode: string;
  name: string;
  barcode: string;
  isActive: boolean;
}

export interface PackIncomingItem {
  kind: "pallet" | "carton";
  guid: string;
  no: string;
  originCode: string;
  originName: string;
  carrierName: string | null;
  consignmentNo: string | null;
  cartonCount: number;
  /** 托盘上已经签收的箱数；散箱为 0。 */
  receivedCartonCount: number;
  pieceCount: number;
  dispatchedAtUtc: string | null;
  dispatchedByName: string | null;
  receivedAtUtc: string | null;
  receivedByName: string | null;
  /** 散箱关联的订货单；没有订货单为 null。 */
  orderGuid: string | null;
  orderNo: string | null;
  /**
   * 托盘上箱关联的订货单（去重、按订单号排序、最多 20 个）：待签收取仍在路上的箱，最近签收取已签收的箱；
   * 没有订单关联时后端不输出该字段，这里为空数组。散箱用 orderGuid / orderNo。
   */
  orders: PackIncomingOrder[];
}

export interface PackIncomingOrder {
  orderGuid: string;
  orderNo: string | null;
}

export interface PackIncoming {
  pending: PackIncomingItem[];
  recent: PackIncomingItem[];
}

export type ReceiveBlockReason = "NOT_IN_TRANSIT" | "NOT_FOR_YOU";

/** 扫码签收：扫托盘标签或箱标签后，界面据此展示要核对的内容。 */
export interface PackReceiveLookup {
  kind: "pallet" | "carton";
  pallet: PackPalletDetail | null;
  carton: PackCartonDetail | null;
  /** 通过箱标签找到托盘（托盘标签丢了）时，扫到的那只箱。 */
  scannedCartonGuid: string | null;
  scannedCartonNo: string | null;
  viaCartonLabel: boolean;
  inTransitCartonCount: number;
  canReceive: boolean;
  blockReason: ReceiveBlockReason | null;
}

export type LocateGroupKey = "stored" | "transit" | "elsewhere" | "other";

export interface PackLocateRow {
  cartonGuid: string;
  cartonNo: string;
  cartonStatus: number;
  palletGuid: string | null;
  palletNo: string | null;
  locationCode: string | null;
  ownerCode: string;
  ownerName: string;
  originName: string;
  destination: PackDestination;
  quantity: number;
  orderNo: string | null;
  updatedAtUtc: string;
  /** stored 本地存放 / transit 在路上 / elsewhere 对方已签收 / other 其他分店（仅 allStores）。 */
  group: LocateGroupKey;
}

export interface PackLocateResult {
  product: PackProductCandidate;
  /** 这个码对应多个商品时的全部候选（含 product）；只有一个商品时为空数组。 */
  candidates: PackProductCandidate[];
  /** 扫的是外箱箱码，已换算成这个商品。 */
  isCaseCode: boolean;
  middlePackageQuantity: number | null;
  packingQuantity: number | null;
  /** 仅总仓有意义：现有仓库库存，用来对照；打包不改它。 */
  stockQuantity: number | null;
  packedQuantity: number;
  cartonCount: number;
  palletCount: number;
  rows: PackLocateRow[];
}

/** 去向弹层的取值；箱和托盘共用，运单号只有托盘有，备注只在新建时一起填。 */
export interface DestinationFormValue {
  destinationType: number;
  code: string | null;
  name: string | null;
  carrierGuid: string | null;
  carrierName: string | null;
  consignmentNo: string;
  remark: string;
}

/** 分店按订单签收：发给本店的一只箱（在途的，或已签收归本店的）。 */
export interface PackOrderReceiveCarton {
  cartonGuid: string;
  cartonNo: string;
  status: number;
  palletNo: string | null;
  skuCount: number;
  pieceCount: number;
}

/** 按商品的订货 / 配货 / 已发出对照。 */
export interface PackOrderReceiveProduct {
  productCode: string;
  productName: string | null;
  itemNumber: string | null;
  orderedPieces: number;
  /** 配货数；所有订单行都没有配货数时为 null。 */
  allocPieces: number | null;
  /** 已发出件数：该订单在途（发给本店）加已签收的箱内件数合计。 */
  shippedPieces: number;
}

/** GET / POST receive/orders/{orderGuid} 的同一结构。 */
export interface PackOrderReceive {
  orderGuid: string;
  orderNo: string | null;
  storeCode: string;
  cartons: PackOrderReceiveCarton[];
  inTransitCount: number;
  receivedCount: number;
  products: PackOrderReceiveProduct[];
  /** 仅 409 COUNT_MISMATCH：系统记录里该订单发给本店、还在路上的箱数。 */
  actualInTransitCartonCount: number | null;
}

// ---- 批量箱标 ----

/** 一批空箱标的汇总（GET packing/batches 的一项）。 */
export interface PackCartonBatch {
  batchGuid: string;
  count: number;
  firstCartonNo: string;
  lastCartonNo: string;
  createdAtUtc: string;
  createdByName: string;
  /** 已打印（labelPrintCount > 0）的张数。 */
  printedCount: number;
  unactivatedCount: number;
  voidedCount: number;
}

/** POST packing/cartons/batch 的结果；duplicate=true 表示同一个 clientRequestId 重放返回了已建好的那一批。 */
export interface PackBatchCreateResult {
  batchGuid: string;
  duplicate: boolean;
  count: number;
  firstCartonNo: string;
  lastCartonNo: string;
  createdAtUtc: string;
  cartons: PackCartonSummary[];
}

export interface PackBatchDetail {
  batch: PackCartonBatch;
  cartons: PackCartonSummary[];
}

export interface PackLabelsPrintedResult {
  updated: number;
  skipped: { cartonGuid: string; reason: string }[];
}

export interface PackVoidBlankResult {
  voided: string[];
  skipped: { cartonGuid: string; reason: string }[];
}

/** 一次创建空箱标的请求体（与后端对应）。 */
export interface PackBatchCreateRequest {
  ownerCode: string;
  count: number;
  clientRequestId: string;
  destinationType?: number;
  destinationCode?: string | null;
  carrierGuid?: string | null;
}
