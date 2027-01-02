// 扫码打包（分店 + 总仓共用）：与后端 Features/Packing/PackingDtos.cs 一一对应。

/** 箱状态：1 装箱中、2 已封箱、3 在路上、9 已作废。 */
export const PACK_CARTON_STATUS = { Packing: 1, Sealed: 2, InTransit: 3, Voided: 9 } as const
/** 托盘状态：1 组托中、2 已封托、3 在路上、9 已作废。 */
export const PACK_PALLET_STATUS = { Building: 1, Sealed: 2, InTransit: 3, Voided: 9 } as const
/** 去向：0 未指定、1 本地存放、2 其他分店、3 总仓（编码固定 WAREHOUSE）。 */
export const PACK_DESTINATION_TYPE = { Unassigned: 0, Local: 1, Store: 2, Warehouse: 3 } as const
/** 总仓的所属地点编码。 */
export const PACK_WAREHOUSE_CODE = 'WAREHOUSE'

export const PACK_ERROR_CODE = {
  NotAllowed: 'PACKING_NOT_ALLOWED',
  OwnerRequired: 'OWNER_REQUIRED',
  OwnerNotAllowed: 'OWNER_NOT_ALLOWED',
  CodeNotFound: 'CODE_NOT_FOUND',
  CodeAmbiguous: 'CODE_AMBIGUOUS',
  CartonNotSealed: 'CARTON_NOT_SEALED',
  CartonOnOtherPallet: 'CARTON_ON_OTHER_PALLET',
  CartonOnPallet: 'CARTON_ON_PALLET',
  CartonInTransit: 'CARTON_IN_TRANSIT',
  PalletInTransit: 'PALLET_IN_TRANSIT',
  DestinationMismatch: 'DESTINATION_MISMATCH',
  NotShippable: 'NOT_SHIPPABLE',
  NotInTransit: 'NOT_IN_TRANSIT',
  NotForYou: 'NOT_FOR_YOU',
  CountMismatch: 'COUNT_MISMATCH',
  OrderNotFound: 'ORDER_NOT_FOUND',
  /** 批量箱标：本地点未启用的空箱标已满上限（409，data = { existing, limit }）。 */
  BlankLimitExceeded: 'BLANK_LIMIT_EXCEEDED',
  QuantityOutOfRange: 'QUANTITY_OUT_OF_RANGE',
  DestinationInvalid: 'DESTINATION_INVALID',
  BatchNotFound: 'BATCH_NOT_FOUND',
} as const

/** 去向请求体：destinationCode 是其他分店的编码（总仓不用传）；carrierGuid 为空 = 自己送 / 对方来取。 */
export interface PackDestinationRequest {
  destinationType: number
  destinationCode?: string | null
  carrierGuid?: string | null
}

export interface PackDestination {
  destinationType: number
  /** 收货地点编码（分店编码或 WAREHOUSE）；本地存放 / 未指定时为空。 */
  code?: string | null
  name?: string | null
  carrierGuid?: string | null
  carrierName?: string | null
}

export interface PackOwner {
  code: string
  name: string
  isWarehouse: boolean
  /** 在这个地点能不能重新开箱 / 开托；旧后端和「去向候选」里没有该字段。 */
  canReopen?: boolean | null
}

/** 打包入口的「边」：仓库打包只显示总仓，分店打包只显示账号所属的分店（后端 /packing/scope?side=）。 */
export type PackSide = 'store' | 'warehouse'

export interface PackScope {
  owners: PackOwner[]
  isManager: boolean
  isAdmin: boolean
}

export interface PackCartonSummary {
  cartonGuid: string
  cartonNo: string
  status: number
  ownerCode: string
  ownerName: string
  originCode: string
  /** 标签上的 FROM。 */
  originName: string
  destination: PackDestination
  skuCount: number
  pieceCount: number
  palletGuid?: string | null
  palletNo?: string | null
  locationCode?: string | null
  weightKg?: number | null
  orderGuid?: string | null
  orderNo?: string | null
  createdByName: string
  createdAtUtc: string
  sealedByName?: string | null
  sealedAtUtc?: string | null
  dispatchedByName?: string | null
  dispatchedAtUtc?: string | null
  receivedByName?: string | null
  receivedAtUtc?: string | null
  updatedAtUtc: string
  // ---- 批量箱标（空箱标）：后端 null 字段不输出，旧后端没有这些字段时按「不是空箱标、没打印过」处理 ----
  /** 批量预先创建、预先打印标签的箱；status 仍是 1（装箱中），未启用时没有商品。 */
  isBlank?: boolean
  batchGuid?: string | null
  /** 批内序号（从 1 起）与批内总张数。 */
  batchSeq?: number | null
  batchCount?: number | null
  /** 启用时间：第一次装入商品或扫到标签；未启用为空。 */
  activatedAtUtc?: string | null
  labelPrintCount?: number
  labelPrintedAtUtc?: string | null
}

export interface PackCartonItem {
  productCode: string
  itemNumber?: string | null
  productName?: string | null
  barcode?: string | null
  productImage?: string | null
  quantity: number
  middlePackageQuantity?: number | null
  packingQuantity?: number | null
  /** 关联订货单时该商品的配货数；没有关联订货单为空。 */
  orderQuantity?: number | null
  /** 同一订货单的其他箱里已装的数量。 */
  packedInOtherCartons: number
  updatedAtUtc: string
  /**
   * 套装的各个子项和分给它的件数。只有箱现在属于启用了库存的分店、商品是 2 个及以上子项的套装时才有；
   * 其它情况接口不输出这个字段。
   */
  children?: PackCartonItemChild[] | null
  /** 有 children 时：没分到子项、按整套算的件数（= quantity 减去各子项之和）。 */
  unassignedQuantity?: number | null
}

/** 套装的一个子项，以及这一行里分给它的件数（0 = 没有单独分给它）。 */
export interface PackCartonItemChild {
  setCodeId: string
  itemNumber?: string | null
  barcode?: string | null
  quantity: number
}

export interface PackProductCandidate {
  productCode: string
  itemNumber?: string | null
  productName?: string | null
  barcode?: string | null
  productImage?: string | null
}

export interface PackCartonDetail extends PackCartonSummary {
  remark?: string | null
  /** 最近改动的在前。 */
  items: PackCartonItem[]
  changedProductCode?: string | null
  candidates?: PackProductCandidate[] | null
  /** 这只箱现在可以撤销发出（在路上、不在托盘上、发出方启用了库存）。只在可以时为 true，其余不输出。 */
  canUndoDispatch?: boolean | null
  /** 这只箱现在可以撤销签收（签收后原样存放、接收方启用了库存）。只在可以时为 true，其余不输出。 */
  canUndoReceive?: boolean | null
}

export interface PackCartonList {
  items: PackCartonSummary[]
  packingCount: number
  storedCount: number
  outgoingCount: number
  incomingCount: number
  /** 未启用的空箱标张数；不计入 packingCount。旧后端缺失按 0。 */
  blankCount?: number
}

export interface PackPalletSummary {
  palletGuid: string
  palletNo: string
  status: number
  ownerCode: string
  ownerName: string
  originCode: string
  originName: string
  destination: PackDestination
  consignmentNo?: string | null
  locationCode?: string | null
  weightKg?: number | null
  cartonCount: number
  /** 托盘上还没被签收的箱数。 */
  inTransitCartonCount: number
  skuCount: number
  pieceCount: number
  createdByName: string
  createdAtUtc: string
  sealedByName?: string | null
  sealedAtUtc?: string | null
  dispatchedByName?: string | null
  dispatchedAtUtc?: string | null
  receivedByName?: string | null
  receivedAtUtc?: string | null
  updatedAtUtc: string
}

export interface PackPalletProduct {
  productCode: string
  itemNumber?: string | null
  productName?: string | null
  barcode?: string | null
  quantity: number
  cartonCount: number
}

export interface PackPalletDetail extends PackPalletSummary {
  remark?: string | null
  cartons: PackCartonSummary[]
  products: PackPalletProduct[]
  /** 加入托盘被拦下时带回的那只箱。 */
  blockedCarton?: PackCartonSummary | null
  /** 签收整托数量对不上时带回托盘上实际还在路上的箱数。 */
  actualInTransitCartonCount?: number | null
  /** 这个托盘现在可以撤销发出（在路上、还没有箱被签收、发出方启用了库存）。只在可以时为 true。 */
  canUndoDispatch?: boolean | null
  /** 这个托盘现在可以撤销签收（整托签收后原样存放、接收方启用了库存）。只在可以时为 true。 */
  canUndoReceive?: boolean | null
}

export interface PackPalletList {
  items: PackPalletSummary[]
  buildingCount: number
  storedCount: number
}

export interface PackResolveResult {
  kind: 'carton' | 'pallet'
  guid: string
  no: string
  palletGuid?: string | null
}

export interface PackCarrier {
  carrierGuid: string
  name: string
  remark?: string | null
  isActive: boolean
}

export interface PackLocation {
  locationGuid: string
  ownerCode: string
  name: string
  /** 位置标签上的条码；总仓取货位条码。 */
  barcode: string
  isActive: boolean
}

export interface PackEvent {
  action: number
  detail?: string | null
  operatorName: string
  createdAtUtc: string
}

/** 托盘行里关联的订货单（后端去重、按订单号排序、最多 20 个）。 */
export interface PackIncomingOrder {
  orderGuid: string
  orderNo?: string | null
}

/** 待签收 / 最近签收列表里的一行：一个托盘，或一只散箱。 */
export interface PackIncomingItem {
  kind: 'pallet' | 'carton'
  guid: string
  no: string
  originCode: string
  originName: string
  carrierName?: string | null
  consignmentNo?: string | null
  cartonCount: number
  /** 托盘上已经签收的箱数；散箱为 0。 */
  receivedCartonCount: number
  pieceCount: number
  dispatchedAtUtc?: string | null
  dispatchedByName?: string | null
  receivedAtUtc?: string | null
  receivedByName?: string | null
  /** 散箱行：这只箱关联的订货单（总仓按订货单装的箱才有）；托盘行缺失。旧后端没有该字段。 */
  orderGuid?: string | null
  orderNo?: string | null
  /** 托盘行：托盘上相关箱所属的订货单（待签收取仍在路上的箱，最近签收取已签收的箱）；没有订单关联时缺失。 */
  orders?: PackIncomingOrder[] | null
}

export interface PackIncoming {
  pending: PackIncomingItem[]
  recent: PackIncomingItem[]
}

/** 扫码签收：扫托盘标签或箱标签后展示要核对的内容。 */
export interface PackReceiveLookup {
  kind: 'pallet' | 'carton'
  pallet?: PackPalletDetail | null
  carton?: PackCartonDetail | null
  scannedCartonGuid?: string | null
  scannedCartonNo?: string | null
  /** 通过箱标签找到托盘（托盘标签丢了）。 */
  viaCartonLabel: boolean
  inTransitCartonCount: number
  canReceive: boolean
  /** 不能签收的原因：NOT_IN_TRANSIT / NOT_FOR_YOU。 */
  blockReason?: string | null
}

export type PackLocateGroup = 'stored' | 'transit' | 'elsewhere' | 'other'

export interface PackLocateRow {
  cartonGuid: string
  cartonNo: string
  cartonStatus: number
  palletGuid?: string | null
  palletNo?: string | null
  locationCode?: string | null
  ownerCode: string
  ownerName: string
  originName: string
  destination: PackDestination
  quantity: number
  orderNo?: string | null
  updatedAtUtc: string
  /** stored 本地存放 / transit 在路上 / elsewhere 对方已签收 / other 其他分店（仅查全部分店时）。 */
  group: PackLocateGroup | string
}

export interface PackLocateResult {
  product: PackProductCandidate
  middlePackageQuantity?: number | null
  packingQuantity?: number | null
  /** 仅总仓有意义：现有仓库库存，仅作对照。 */
  stockQuantity?: number | null
  packedQuantity: number
  cartonCount: number
  palletCount: number
  rows: PackLocateRow[]
}

export type PackCartonFilter = 'all' | 'packing' | 'blank' | 'stored' | 'outgoing'
export type PackPalletFilter = 'all' | 'building' | 'stored' | 'outgoing'

export interface PackCartonHeaderRequest extends PackDestinationRequest {
  orderGuid?: string | null
  weightKg?: number | null
  remark?: string | null
}

export interface PackPalletHeaderRequest extends PackDestinationRequest {
  consignmentNo?: string | null
  weightKg?: number | null
  remark?: string | null
}

export interface PackCarrierSaveRequest {
  name: string
  remark?: string | null
  isActive: boolean
}

export interface PackLocationSaveRequest {
  /** 新建时必填：属于哪家分店。 */
  ownerCode?: string | null
  name: string
  isActive: boolean
}

export interface PackReceivePalletRequest {
  /** 整托签收时必填：实到箱数。 */
  expectedCartonCount?: number | null
  /** 只签收这几只箱（逐箱核对）。 */
  cartonGuids?: string[] | null
  locationCode?: string | null
  /** 托盘标签丢了、扫箱标签找到托盘时传扫到的箱号。 */
  viaCartonNo?: string | null
}

// ---- 二期：仓库订单详情「装箱情况」与分店「按订单签收」 ----
// 后端 JSON 里 null 字段不输出：可空字段一律按「缺失」处理。

/** 订单装箱进度里的一个商品：订货 / 已拣 / 已装件数（对应 WarehousePickingPackProgressLineDto）。 */
export interface WarehousePackProgressLine {
  productCode: string
  productName?: string | null
  itemNumber?: string | null
  orderedPieces: number
  pickedPieces: number
  packedPieces: number
}

/** 装箱中的箱里的一个商品（只用于拣货端接着装旧箱，Web 的装箱情况区不展示）。 */
export interface WarehousePackProgressCartonItem {
  productCode: string
  quantity: number
}

/** 订单名下的一只箱（作废的不返回）。 */
export interface WarehousePackProgressCarton {
  cartonGuid: string
  cartonNo: string
  /** 1 装箱中 / 2 已封箱 / 3 在途。 */
  status: number
  skuCount: number
  pieceCount: number
  palletNo?: string | null
  createdByName: string
  /** Web 账号认不出拣货人，恒为 false；界面不使用。 */
  isMine: boolean
  /** 创建时间（UTC）；旧后端没有该字段，界面暂不展示。 */
  createdAtUtc?: string | null
  /** 仅装箱中（status = 1）的箱带：箱内商品明细；界面暂不展示，旧后端没有该字段。 */
  items?: WarehousePackProgressCartonItem[] | null
}

export interface WarehousePackProgress {
  orderGuid: string
  orderNo?: string | null
  storeCode?: string | null
  storeName?: string | null
  orderDate?: string | null
  flowStatus: number
  /** 拣货会话状态：1 拣货中 / 2 已提交；还没开始拣货时缺失。 */
  sessionStatus?: number | null
  lines: WarehousePackProgressLine[]
  cartons: WarehousePackProgressCarton[]
  /** 装箱中的箱数（含空箱）。 */
  openCartonCount: number
  emptyCartonCount: number
  sealedCartonCount: number
  /** 每个商品拣货数 = 装箱数，且没有非空的装箱中的箱。订单没有任何箱时拣了货也是 false。 */
  reconciled: boolean
}

/** 分店按订单签收：该订单发给本店的一只箱（在路上，或已签收归本店）。 */
export interface PackOrderReceiveCarton {
  cartonGuid: string
  cartonNo: string
  status: number
  palletNo?: string | null
  skuCount: number
  pieceCount: number
}

export interface PackOrderReceiveProduct {
  productCode: string
  productName?: string | null
  itemNumber?: string | null
  orderedPieces: number
  /** 配货数；订单所有行都没有配货数时缺失。 */
  allocPieces?: number | null
  /** 已发出件数：该订单在途加已签收的箱内件数合计。 */
  shippedPieces: number
}

export interface PackOrderReceive {
  orderGuid: string
  orderNo?: string | null
  storeCode: string
  cartons: PackOrderReceiveCarton[]
  inTransitCount: number
  receivedCount: number
  products: PackOrderReceiveProduct[]
  /** 仅 409 COUNT_MISMATCH 时带回：系统记录里该订单发给本店、还在路上的箱数。 */
  actualInTransitCartonCount?: number | null
}

// ---- 批量箱标（预打印空箱标签） ----

/** 批量创建空箱标：count 1～100；clientRequestId 同一次点击（含失败重试）固定，后端据此防重复创建。 */
export interface PackBlankBatchRequest extends Partial<PackDestinationRequest> {
  ownerCode?: string | null
  count: number
  clientRequestId: string
}

export interface PackBlankBatchResult {
  batchGuid: string
  /** 同一个 clientRequestId 重放时为 true：返回的是之前已创建的那一批。 */
  duplicate: boolean
  count: number
  firstCartonNo: string
  lastCartonNo: string
  createdAtUtc: string
  cartons: PackCartonSummary[]
}

/** 409 BLANK_LIMIT_EXCEEDED 随错误带回的数据。 */
export interface PackBlankLimitData {
  existing?: number
  limit?: number
}

export interface PackBlankBatch {
  batchGuid: string
  count: number
  firstCartonNo: string
  lastCartonNo: string
  createdAtUtc: string
  createdByName: string
  printedCount: number
  unactivatedCount: number
  voidedCount: number
}

export interface PackBlankBatchDetail {
  batch: PackBlankBatch
  cartons: PackCartonSummary[]
}

export interface PackLabelsPrintedResult {
  updated: number
  skipped: { cartonGuid: string; reason: string }[]
}

export interface PackVoidBlankResult {
  voided: string[]
  /** reason：NOT_FOUND / NOT_BLANK。 */
  skipped: { cartonGuid: string; reason: string }[]
}
