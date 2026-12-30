import {
  buildPackBlankCartonLabelSpec,
  buildPackCartonLabelSpec,
  buildPackPalletLabelSpec,
  type PackLabelSpec,
} from "../printer/cpcl-labels";
import type { PackCartonLabelPrintPayload, PackPalletLabelPrintPayload } from "../printer/types";
import {
  CARTON_STATUS,
  DESTINATION_TYPE,
  PALLET_STATUS,
  type DestinationFormValue,
  type ExistingItemMode,
  type LocateGroupKey,
  type PackCartonDetail,
  type PackCartonItem,
  type PackCartonList,
  type PackCartonSummary,
  type PackDestination,
  type PackDestinationRequest,
  type PackLocateRow,
  type PackOwner,
  type PackPalletDetail,
  type PackPalletSummary,
  type PackReceiveLookup,
  type PackScope,
  type ScanCountMode,
} from "./types";

export const MAX_PIECES_PER_ITEM = 100000;
export const MAX_LABEL_COPIES = 5;
/** 箱 / 托盘备注的最大字数，与后端一致。 */
export const MAX_REMARK_LENGTH = 200;
/** 一次最多复制几只箱，与后端一致。 */
export const MAX_COPY_CARTONS = 20;
/** 首页箱列表每次多取几只；后端一次最多给 1000 只。 */
export const CARTON_PAGE_SIZE = 200;
export const MAX_CARTON_TAKE = 1000;

/** 箱号 BX… / 托盘号 PL…：首页扫码据此判断是不是箱 / 托盘标签。 */
export function looksLikePackCode(code: string): "carton" | "pallet" | null {
  const normalized = code.trim().toUpperCase();
  if (/^BX\d{6,}$/.test(normalized)) return "carton";
  if (/^PL\d{6,}$/.test(normalized)) return "pallet";
  return null;
}

/** 编号拆成前 8 位（前缀 + 年月日）与流水尾号，界面和标签都把尾号放大。 */
export function splitPackNumber(no: string): { prefix: string; tail: string } {
  const normalized = no.trim().toUpperCase();
  return normalized.length > 8
    ? { prefix: normalized.slice(0, 8), tail: normalized.slice(8) }
    : { prefix: "", tail: normalized };
}

export function sameCode(left: string | null | undefined, right: string | null | undefined) {
  return Boolean(left) && Boolean(right) && left!.trim().toUpperCase() === right!.trim().toUpperCase();
}

// ---- 所属地点 ----

/** 本机记住的地点仍然在账号可操作范围内就用它，否则用第一个；账号没有任何地点返回 null。 */
export function resolveActiveOwner(owners: readonly PackOwner[], savedCode: string | null | undefined): PackOwner | null {
  if (owners.length === 0) return null;
  return owners.find((owner) => sameCode(owner.code, savedCode)) ?? owners[0];
}

/** 每个账号各记各的地点选择：key 统一成小写账号 GUID。 */
export function normalizeUserKey(userGuid: string) {
  return userGuid.trim().toLowerCase();
}

export function savedOwnerCode(selections: Record<string, string>, userGuid: string | null | undefined) {
  return userGuid ? selections[normalizeUserKey(userGuid)] ?? null : null;
}

export function ownerCodesOf(owners: readonly PackOwner[]) {
  return owners.map((owner) => owner.code);
}

export function hasOwner(ownerCodes: readonly string[], code: string | null | undefined) {
  return ownerCodes.some((owner) => sameCode(owner, code));
}

/** 在某个地点能不能重新开箱 / 开托：以服务端给的 canReopen 为准；旧后端没给时按是不是店长。 */
export function canReopenAt(scope: Pick<PackScope, "owners" | "isManager"> | null, ownerCode: string) {
  const owner = scope?.owners.find((item) => sameCode(item.code, ownerCode));
  return owner ? owner.canReopen ?? scope?.isManager ?? false : false;
}

// ---- 箱列表与箱内商品 ----

/** 列表还能不能再多取：旧后端没有总数（null）时不能；已经到一次能取的上限也不能。 */
export function canLoadMoreCartons(list: Pick<PackCartonList, "items" | "totalCount"> | undefined, take: number) {
  return Boolean(list) && list!.totalCount != null && list!.totalCount > list!.items.length && take < MAX_CARTON_TAKE;
}

/** 看箱里有什么时件数多的在前，同件数按货号排，每次打开顺序一致。 */
export function itemsByQuantity(items: readonly PackCartonItem[]): PackCartonItem[] {
  return [...items].sort(
    (left, right) =>
      right.quantity - left.quantity ||
      (left.itemNumber ?? left.productCode).localeCompare(right.itemNumber ?? right.productCode),
  );
}

/** 封箱页先显示几款：4 款以内全部显示；5 款起先显示 3 款，其余点开再看，免得把下面的操作顶出屏幕。 */
export function visibleItemCount(total: number, expanded: boolean) {
  return expanded || total <= 4 ? total : 3;
}

/** 商品的「货号 · 条码」；都没有时退回商品编码。 */
export function productCodesText(product: { itemNumber: string | null; barcode: string | null; productCode: string }) {
  return [product.itemNumber, product.barcode].filter(Boolean).join(" · ") || product.productCode;
}

export function clampCopyCount(value: number) {
  if (!Number.isFinite(value)) return 1;
  return Math.max(1, Math.min(MAX_COPY_CARTONS, Math.trunc(value)));
}

// ---- 装箱计数 ----

/** 在箱内已有商品里按条码 / 货号 / 商品编码找扫到的码；找到才能在客户端提前知道中包数。 */
export function findCartonItemByCode(items: readonly PackCartonItem[], code: string): PackCartonItem | null {
  const normalized = code.trim().toUpperCase();
  if (!normalized) return null;
  const matches = items.filter(
    (item) => sameCode(item.barcode, normalized) || sameCode(item.itemNumber, normalized) || sameCode(item.productCode, normalized),
  );
  // 多个商品都匹配（一码多品）时交给服务端判断，不在客户端猜。
  return matches.length === 1 ? matches[0] : null;
}

export function middlePackOf(item: Pick<PackCartonItem, "middlePackageQuantity"> | null | undefined) {
  const value = item?.middlePackageQuantity;
  return typeof value === "number" && Number.isInteger(value) && value > 1 ? value : null;
}

/**
 * 一次扫码提交多少件：每扫 +1 固定 1；按中包用箱内该商品的中包数，没有中包数或还不知道（第一次进箱）按 1。
 */
export function resolveScanQuantity(mode: ScanCountMode, known: Pick<PackCartonItem, "middlePackageQuantity"> | null) {
  return mode === "pack" ? middlePackOf(known) ?? 1 : 1;
}

/**
 * 「刚扫入」卡片上的这一次装入：箱里原有几件、本次扫入几件、按累加还是覆盖算。
 * 连续扫同一个商品算同一次，扫别的商品就重新开始。
 */
export interface ScanSession {
  productCode: string;
  /** 这一次开始扫之前箱里已有的件数；0 = 新商品，不显示累加 / 覆盖。 */
  original: number;
  /** 本次累计扫入的件数。 */
  added: number;
  mode: ExistingItemMode;
}

/** 这个商品装完后在箱里的总数：累加 = 原有 + 本次，覆盖 = 本次。 */
export function scanSessionTotal(session: Pick<ScanSession, "original" | "added">, mode: ExistingItemMode) {
  return mode === "replace" ? session.added : session.original + session.added;
}

/**
 * 扫入一次后更新：同一个商品接着扫就累计「本次」，并沿用已选的累加 / 覆盖。
 * 服务端返回的总数和推算对不上（别的设备也在改这只箱）时以服务端为准，从这一枪重新算。
 */
export function nextScanSession(
  previous: ScanSession | null,
  scan: { productCode: string; added: number; totalAfter: number },
): ScanSession {
  if (previous && previous.productCode === scan.productCode) {
    const merged = { ...previous, added: previous.added + scan.added };
    if (scanSessionTotal(merged, merged.mode) === scan.totalAfter) return merged;
  }
  return {
    productCode: scan.productCode,
    original: Math.max(0, scan.totalAfter - scan.added),
    added: scan.added,
    mode: "add",
  };
}

/** 用加减键或输入框把总数改成 total 后更新：差额算在「本次」上；本次不足 1 件就不再显示累加 / 覆盖。 */
export function adjustScanSession(session: ScanSession | null, productCode: string, total: number): ScanSession | null {
  if (!session || session.productCode !== productCode) return null;
  const added = session.mode === "replace" ? total : total - session.original;
  return added >= 1 ? { ...session, added } : null;
}

/** 箱的数据刷新后核对：总数和推算不一致，说明别处改过，原来的「原有 / 本次」作废。 */
export function reconcileScanSession(session: ScanSession | null, items: readonly PackCartonItem[]): ScanSession | null {
  if (!session) return null;
  const item = items.find((entry) => entry.productCode === session.productCode);
  return item && item.quantity === scanSessionTotal(session, session.mode) ? session : null;
}

/**
 * 按中包计数但扫码前不知道中包数（商品第一次进这只箱）时，先加 1 件拿到商品资料，
 * 再把这一行补到整中包：返回应设置的总数；不需要补时返回 null。
 */
export function packTopUp(item: PackCartonItem | null | undefined, addedQuantity: number): number | null {
  const pack = middlePackOf(item);
  if (!item || !pack || addedQuantity !== 1) return null;
  const target = item.quantity + pack - 1;
  return target <= MAX_PIECES_PER_ITEM ? target : null;
}

export function clampCopies(value: number) {
  if (!Number.isFinite(value)) return 1;
  return Math.max(1, Math.min(MAX_LABEL_COPIES, Math.trunc(value)));
}

/** 数量输入框：只留数字；空串按无效处理，由调用方禁用确认按钮。 */
export function parseQuantityInput(text: string, allowZero = false): number | null {
  const digits = text.replace(/\D/g, "");
  if (!digits) return null;
  const value = Number.parseInt(digits, 10);
  if (!Number.isFinite(value) || value > MAX_PIECES_PER_ITEM) return null;
  return value === 0 && !allowZero ? null : value;
}

/** 重量输入：空 = 不填（null）；非法或超出后端范围返回 "invalid"。 */
export function parseWeightInput(text: string): number | null | "invalid" {
  const trimmed = text.trim().replace(",", ".");
  if (!trimmed) return null;
  if (!/^\d{1,5}(\.\d{1,3})?$/.test(trimmed)) return "invalid";
  const value = Number(trimmed);
  return Number.isFinite(value) && value > 0 && value < 100000 ? value : "invalid";
}

export function formatWeight(value: number | null | undefined) {
  return typeof value === "number" && Number.isFinite(value) ? String(Math.round(value * 1000) / 1000) : "";
}

/** 关联订货单时的「配货 / 已装 / 还差」；商品不在订货单上返回 null（界面橙色提示订货单外）。 */
export function orderProgress(item: PackCartonItem): { ordered: number; packed: number; remaining: number; over: number } | null {
  if (item.orderQuantity == null) return null;
  const ordered = Math.max(0, Math.round(item.orderQuantity));
  const packed = item.quantity + Math.max(0, item.packedInOtherCartons);
  return { ordered, packed, remaining: Math.max(0, ordered - packed), over: Math.max(0, packed - ordered) };
}

/** 刚扫入 / 刚改数量的商品置顶，其余保持服务端顺序（最近改动在前）。 */
export function orderCartonItems(items: readonly PackCartonItem[], highlightedProductCode: string | null) {
  const highlighted = highlightedProductCode
    ? items.find((item) => item.productCode === highlightedProductCode) ?? null
    : null;
  return {
    highlighted,
    rest: highlighted ? items.filter((item) => item !== highlighted) : [...items],
  };
}

// ---- 去向 ----

/** 要发出的去向：其他分店或总仓（发出后由对方扫码签收）。 */
export function isShippableType(destinationType: number) {
  return destinationType === DESTINATION_TYPE.store || destinationType === DESTINATION_TYPE.warehouse;
}

export function isShippableDestination(destination: PackDestination) {
  return isShippableType(destination.destinationType);
}

/** 「可发往的地点」候选拆成总仓项（接口带 isWarehouse 才有）和分店列表，界面据此决定要不要显示「总仓」。 */
export function splitDestinations(options: readonly PackOwner[]): { warehouse: PackOwner | null; stores: PackOwner[] } {
  return {
    warehouse: options.find((option) => option.isWarehouse) ?? null,
    stores: options.filter((option) => !option.isWarehouse),
  };
}

/** 分店候选按名称或编码搜索；空关键字返回全部。 */
export function filterDestinationStores(stores: readonly PackOwner[], keyword: string): PackOwner[] {
  const needle = keyword.trim().toLowerCase();
  if (!needle) return [...stores];
  return stores.filter((store) => store.name.toLowerCase().includes(needle) || store.code.toLowerCase().includes(needle));
}

/** 去向里的收货地点显示名：有名字用名字，否则用编码。 */
export function destinationLabel(destination: PackDestination): string | null {
  return destination.name?.trim() || destination.code?.trim() || null;
}

/** 请求体里的去向；运输公司只对要发出的去向有意义，本地存放 / 未指定一律不带。 */
export function toDestinationRequest(
  value: Pick<DestinationFormValue, "destinationType" | "code" | "carrierGuid">,
): PackDestinationRequest {
  if (value.destinationType === DESTINATION_TYPE.store) {
    return { destinationType: DESTINATION_TYPE.store, destinationCode: value.code, carrierGuid: value.carrierGuid };
  }
  if (value.destinationType === DESTINATION_TYPE.warehouse) {
    // 总仓编码固定，不用传。
    return { destinationType: DESTINATION_TYPE.warehouse, destinationCode: null, carrierGuid: value.carrierGuid };
  }
  if (value.destinationType === DESTINATION_TYPE.local) {
    return { destinationType: DESTINATION_TYPE.local, destinationCode: null, carrierGuid: null };
  }
  return { destinationType: DESTINATION_TYPE.unassigned, destinationCode: null, carrierGuid: null };
}

export function destinationRequestOf(destination: PackDestination): PackDestinationRequest {
  return toDestinationRequest({
    destinationType: destination.destinationType,
    code: destination.code,
    carrierGuid: destination.carrierGuid,
  });
}

export function emptyDestinationForm(): DestinationFormValue {
  return {
    destinationType: DESTINATION_TYPE.unassigned,
    code: null,
    name: null,
    carrierGuid: null,
    carrierName: null,
    consignmentNo: "",
    remark: "",
  };
}

/**
 * 新建箱 / 托盘、复制箱时去向的初值：分店默认「本店存放」（绝大多数箱就放在本店，发给别处再改），
 * 总仓的箱多数要发走，仍从「未指定」开始。批量空箱标不用这个：标签上的 TO 要留横线手写。
 */
export function newUnitDestinationForm(ownerIsWarehouse: boolean): DestinationFormValue {
  return {
    ...emptyDestinationForm(),
    destinationType: ownerIsWarehouse ? DESTINATION_TYPE.unassigned : DESTINATION_TYPE.local,
  };
}

export function destinationFormOf(
  destination: PackDestination,
  extra?: Partial<Pick<DestinationFormValue, "consignmentNo" | "remark">>,
): DestinationFormValue {
  return {
    ...emptyDestinationForm(),
    destinationType: destination.destinationType,
    code: destination.code,
    name: destination.name,
    carrierGuid: destination.carrierGuid,
    carrierName: destination.carrierName,
    ...extra,
  };
}

/** 去向表单能否提交：其他分店必须选店；选了「交运输公司」必须选一家（carrierRequired 由弹层按当前选择判断）。 */
export function destinationFormError(
  value: DestinationFormValue,
  viaCarrier: boolean,
): "storeRequired" | "carrierRequired" | null {
  if (value.destinationType === DESTINATION_TYPE.store && !value.code) return "storeRequired";
  if (isShippableType(value.destinationType) && viaCarrier && !value.carrierGuid) return "carrierRequired";
  return null;
}

// ---- 箱 / 托盘在当前账号眼里的状态 ----

export type CartonDisplayState = "packing" | "stored" | "toDispatch" | "onPallet" | "outgoing" | "received" | "voided";

/**
 * 首页列表里一只箱的状态（ownerCode 是当前地点）：
 * 装箱中、本店存放（含待发出）、已上托盘、已发出（在路上）、对方已签收（箱的所属地点已不是当前地点）。
 */
export function cartonDisplayState(
  carton: Pick<PackCartonSummary, "status" | "palletGuid" | "ownerCode" | "originCode" | "destination">,
  currentOwnerCode: string,
): CartonDisplayState {
  if (carton.status === CARTON_STATUS.voided) return "voided";
  if (carton.status === CARTON_STATUS.packing) return "packing";
  if (carton.status === CARTON_STATUS.inTransit) return "outgoing";
  if (!sameCode(carton.ownerCode, currentOwnerCode) && sameCode(carton.originCode, currentOwnerCode)) return "received";
  if (carton.palletGuid) return "onPallet";
  return isShippableDestination(carton.destination) ? "toDispatch" : "stored";
}

/**
 * 卡片第三行要补充的「在哪 / 去哪」。本店存放、没放位置的箱返回 null：右上角的标签已经写了「本店存放」，不再重复；
 * 没指定去向的箱仍要写出来，标签看不出它还没定去向。
 */
export type CartonPlace = "pallet" | "location" | "receivedBy" | "sendTo" | "destination" | null;

export function cartonPlace(
  carton: Pick<PackCartonSummary, "locationCode" | "destination">,
  state: CartonDisplayState,
): CartonPlace {
  if (state === "onPallet") return "pallet";
  if (state === "stored" && carton.locationCode) return "location";
  if (state === "received") return "receivedBy";
  if (state === "outgoing" || state === "toDispatch") return "sendTo";
  if (state === "stored" && carton.destination.destinationType === DESTINATION_TYPE.local) return null;
  return "destination";
}

export type PalletDisplayState = "building" | "stored" | "toDispatch" | "outgoing" | "received" | "voided";

export function palletDisplayState(
  pallet: Pick<PackPalletSummary, "status" | "ownerCode" | "originCode" | "destination">,
  currentOwnerCode: string,
): PalletDisplayState {
  if (pallet.status === PALLET_STATUS.voided) return "voided";
  if (pallet.status === PALLET_STATUS.building) return "building";
  if (pallet.status === PALLET_STATUS.inTransit) return "outgoing";
  if (!sameCode(pallet.ownerCode, currentOwnerCode) && sameCode(pallet.originCode, currentOwnerCode)) return "received";
  return isShippableDestination(pallet.destination) ? "toDispatch" : "stored";
}

/**
 * 详情页的使用方式（ownerCodes 是账号能操作的全部地点）：
 * editable 属于你的地点且没发出：可改；outgoing 你发出、还在路上；incoming 在路上、发给你；
 * received 你发出、对方已签收；readonly 其他。
 */
export type ViewMode = "editable" | "outgoing" | "incoming" | "received" | "readonly";

export function cartonViewMode(
  carton: Pick<PackCartonSummary, "status" | "ownerCode" | "originCode" | "destination">,
  ownerCodes: readonly string[],
): ViewMode {
  const mine = hasOwner(ownerCodes, carton.ownerCode);
  if (carton.status === CARTON_STATUS.inTransit) {
    if (mine) return "outgoing";
    return hasOwner(ownerCodes, carton.destination.code) ? "incoming" : "readonly";
  }
  if (mine && (carton.status === CARTON_STATUS.packing || carton.status === CARTON_STATUS.sealed)) return "editable";
  if (!mine && hasOwner(ownerCodes, carton.originCode)) return "received";
  return "readonly";
}

export function palletViewMode(
  pallet: Pick<PackPalletSummary, "status" | "ownerCode" | "originCode" | "destination">,
  ownerCodes: readonly string[],
): ViewMode {
  const mine = hasOwner(ownerCodes, pallet.ownerCode);
  if (pallet.status === PALLET_STATUS.inTransit) {
    if (mine) return "outgoing";
    return hasOwner(ownerCodes, pallet.destination.code) ? "incoming" : "readonly";
  }
  if (mine && (pallet.status === PALLET_STATUS.building || pallet.status === PALLET_STATUS.sealed)) return "editable";
  if (!mine && hasOwner(ownerCodes, pallet.originCode)) return "received";
  return "readonly";
}

// ---- 签收 ----

/** 托盘上还在路上的箱（待核对 / 待签收）。 */
export function inTransitCartons(pallet: Pick<PackPalletDetail, "cartons">) {
  return pallet.cartons.filter((carton) => carton.status === CARTON_STATUS.inTransit);
}

/** 扫到的箱号在不在这个托盘的待签收箱里：在就返回那只箱（逐箱核对打勾）。 */
export function findPalletCartonByCode(pallet: Pick<PackPalletDetail, "cartons">, code: string): PackCartonSummary | null {
  const normalized = code.trim().toUpperCase();
  if (!normalized) return null;
  return pallet.cartons.find((carton) => sameCode(carton.cartonNo, normalized) || sameCode(carton.cartonGuid, normalized)) ?? null;
}

/** 已核对集合里仍然有效的箱（只算还在路上的，托盘刷新后已签收的箱自动剔除）。 */
export function validCheckedGuids(pallet: Pick<PackPalletDetail, "cartons">, checked: ReadonlySet<string>) {
  return inTransitCartons(pallet)
    .map((carton) => carton.cartonGuid)
    .filter((guid) => checked.has(guid));
}

/** 全部在路上的箱都已核对：整托签收可以直接用总箱数，不必再数。 */
export function allCartonsChecked(pallet: Pick<PackPalletDetail, "cartons">, checked: ReadonlySet<string>) {
  const transit = inTransitCartons(pallet);
  return transit.length > 0 && validCheckedGuids(pallet, checked).length === transit.length;
}

export type ReceiveBlockKind = "notForYou" | "notInTransit" | "empty" | null;

/** 不能签收时给界面的原因分类；能签收返回 null。 */
export function receiveBlockKind(lookup: Pick<PackReceiveLookup, "canReceive" | "blockReason">): ReceiveBlockKind {
  if (lookup.canReceive) return null;
  if (lookup.blockReason === "NOT_FOR_YOU") return "notForYou";
  if (lookup.blockReason === "NOT_IN_TRANSIT") return "notInTransit";
  // 后端没给原因但不能签收：托盘上没有待签收的箱了。
  return "empty";
}

/** 这个签收对象是不是已经发给了账号能操作的某个地点（决定签收后放位置时用哪家的位置表）。 */
export function receiveOwnerCode(lookup: Pick<PackReceiveLookup, "pallet" | "carton">): string | null {
  return lookup.pallet?.destination.code ?? lookup.carton?.destination.code ?? null;
}

// ---- 位置查询 ----

export interface LocateGroup {
  key: string;
  locationCode: string | null;
  palletGuid: string | null;
  palletNo: string | null;
  quantity: number;
  rows: PackLocateRow[];
}

/** 本店存放内部按「位置 → 托盘」分组，组内是箱；没有位置的排在有位置的后面。 */
export function groupLocateRows(rows: readonly PackLocateRow[]): LocateGroup[] {
  const groups = new Map<string, LocateGroup>();
  for (const row of rows) {
    const key = `${row.locationCode ?? ""}|${row.palletGuid ?? ""}`;
    const group = groups.get(key) ?? {
      key,
      locationCode: row.locationCode,
      palletGuid: row.palletGuid,
      palletNo: row.palletNo,
      quantity: 0,
      rows: [],
    };
    group.quantity += row.quantity;
    group.rows.push(row);
    groups.set(key, group);
  }
  return [...groups.values()].sort((left, right) => {
    if (Boolean(left.locationCode) !== Boolean(right.locationCode)) return left.locationCode ? -1 : 1;
    return (
      (left.locationCode ?? "").localeCompare(right.locationCode ?? "") ||
      (left.palletNo ?? "").localeCompare(right.palletNo ?? "")
    );
  });
}

export interface LocateSection {
  group: LocateGroupKey;
  quantity: number;
  rows: PackLocateRow[];
}

const LOCATE_GROUP_ORDER: readonly LocateGroupKey[] = ["stored", "transit", "elsewhere", "other"];

/** 位置查询结果按后端的 group 分段：本店存放 / 在路上 / 对方已签收 / 其他分店；空的分段不出现。 */
export function groupLocateSections(rows: readonly PackLocateRow[]): LocateSection[] {
  return LOCATE_GROUP_ORDER.map((group) => {
    const own = rows.filter((row) => row.group === group);
    return { group, quantity: own.reduce((total, row) => total + row.quantity, 0), rows: own };
  }).filter((section) => section.rows.length > 0);
}

// ---- 时间 ----

const LABEL_MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"] as const;

/** 标签时间按本机时间印成 "13 NOV 14:32"（全英文，和标签其余文字一致）。 */
export function formatLabelTime(date: Date) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getDate())} ${LABEL_MONTHS[date.getMonth()]} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 后端的 UTC 时间可能不带 Z，统一按 UTC 解析；解析不了返回 null。 */
function parseUtc(iso: string | null | undefined) {
  if (!iso) return null;
  const date = new Date(/[zZ]|[+-]\d{2}:\d{2}$/.test(iso) ? iso : `${iso}Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** 列表卡片上的创建 / 修改时间：一律带月日，隔天看也不会认错。 */
export function formatStamp(iso: string | null | undefined) {
  const date = parseUtc(iso);
  if (!date) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 最近一次修改：建好后没动过（修改时间等于创建时间，也没有修改人）返回 null。
 * name 为 null 表示改过但没记下是谁（加这个字段以前的旧数据）。
 */
export function lastModification(unit: Pick<PackCartonSummary, "createdAtUtc" | "updatedAtUtc" | "updatedByName">) {
  const created = parseUtc(unit.createdAtUtc);
  const updated = parseUtc(unit.updatedAtUtc);
  if (!unit.updatedByName && (!updated || created?.getTime() === updated.getTime())) return null;
  return { name: unit.updatedByName, at: unit.updatedAtUtc };
}

/** 备注输入整理：去掉首尾空白，空的按「没有备注」。 */
export function normalizeRemark(text: string): string | null {
  return text.trim() || null;
}

/** 界面上的本机时间：当天只显示时分，其他日期带月日。 */
export function formatLocalTime(iso: string | null | undefined, now = new Date()) {
  const date = parseUtc(iso);
  if (!date) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const sameDay =
    date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  return sameDay ? time : `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`;
}

// ---- 标签内容 ----

/** 箱标签内容：FROM 取后端的发出地；TO / VIA / DIRECT 由 cpcl-labels 按去向类型决定；操作人用封箱人，没有则用建箱人。 */
export function buildCartonLabelPayload(
  carton: Pick<
    PackCartonDetail,
    "cartonNo" | "originName" | "destination" | "skuCount" | "pieceCount" | "orderNo" | "sealedByName" | "createdByName"
  >,
  now: Date,
): PackCartonLabelPrintPayload {
  return {
    cartonNo: carton.cartonNo,
    originName: carton.originName,
    destinationType: carton.destination.destinationType,
    destinationName: destinationLabel(carton.destination),
    carrierName: carton.destination.carrierName,
    skuCount: carton.skuCount,
    pieceCount: carton.pieceCount,
    orderNo: carton.orderNo,
    printedAt: formatLabelTime(now),
    operatorName: carton.sealedByName || carton.createdByName || null,
  };
}

/** 托盘上所有箱都属于同一张订货单时返回该单号（没有运单号时印在右下）。 */
export function sharedOrderNo(cartons: readonly Pick<PackCartonSummary, "orderNo">[]): string | null {
  const orderNos = new Set(cartons.map((carton) => carton.orderNo?.trim() || ""));
  if (orderNos.size !== 1) return null;
  const [only] = [...orderNos];
  return only || null;
}

/** 托盘标签内容；张数由打印入口逐张填。 */
export function buildPalletLabelPayload(
  pallet: Pick<
    PackPalletDetail,
    | "palletNo"
    | "originName"
    | "destination"
    | "cartonCount"
    | "pieceCount"
    | "consignmentNo"
    | "cartons"
    | "sealedByName"
    | "createdByName"
  >,
  now: Date,
): PackPalletLabelPrintPayload {
  return {
    palletNo: pallet.palletNo,
    originName: pallet.originName,
    destinationType: pallet.destination.destinationType,
    destinationName: destinationLabel(pallet.destination),
    carrierName: pallet.destination.carrierName,
    cartonCount: pallet.cartonCount,
    pieceCount: pallet.pieceCount,
    consignmentNo: pallet.consignmentNo,
    orderNo: sharedOrderNo(pallet.cartons),
    printedAt: formatLabelTime(now),
    operatorName: pallet.sealedByName || pallet.createdByName || null,
  };
}

/** 弹层里标签预览用的文字；与 cpcl-labels.ts 打印出来的英文版同源（全部大写、" - " 分隔）。 */
export interface LabelPreviewContent {
  kind: "BOX" | "PLT";
  number: string;
  fromLine: string;
  /** VIA <承运商> / DIRECT；本地存放和未指定为空。打在标签底部左侧。 */
  routeLine: string;
  destinationName: string;
  statLine: string;
  referenceLine: string;
  timeLine: string;
  sheetText?: string;
  /** 空箱标没有去向：TO 后画一条横线。 */
  toRule?: boolean;
}

function previewOf(spec: PackLabelSpec): LabelPreviewContent {
  return {
    toRule: spec.toRule || undefined,
    kind: spec.kind,
    number: spec.number.trim().toUpperCase(),
    fromLine: spec.fromLine,
    routeLine: spec.routeLine,
    destinationName: spec.destinationName,
    statLine: spec.statLine,
    referenceLine: spec.referenceLine,
    timeLine: [spec.printedAt, spec.operatorName].filter(Boolean).join(" "),
    sheetText: spec.sheetText || undefined,
  };
}

export function cartonLabelPreview(payload: PackCartonLabelPrintPayload): LabelPreviewContent {
  return previewOf(buildPackCartonLabelSpec(payload));
}

// ---- 空箱标（批量预打印） ----

/** 还没启用的空箱标：isBlank 且没有 activatedAtUtc、仍是装箱中。它没有商品，也不计入「装箱中」数量。 */
export function isUnusedBlank(carton: Pick<PackCartonSummary, "isBlank" | "activatedAtUtc" | "status">) {
  return carton.isBlank && !carton.activatedAtUtc && carton.status === CARTON_STATUS.packing;
}

/**
 * 空箱标的标签内容：序号 / 总张数取批内信息；没有批信息（理论上不会）时右下不印 LABEL。
 * 操作人是打印的这个人（预打印时箱还没封，没有封箱人）。
 */
export function buildBlankCartonLabelPayload(
  carton: Pick<PackCartonSummary, "cartonNo" | "originName" | "destination" | "orderNo" | "createdByName" | "batchSeq" | "batchCount">,
  now: Date,
  operatorName?: string | null,
): PackCartonLabelPrintPayload {
  return {
    cartonNo: carton.cartonNo,
    originName: carton.originName,
    destinationType: carton.destination.destinationType,
    destinationName: destinationLabel(carton.destination),
    carrierName: carton.destination.carrierName,
    skuCount: 0,
    pieceCount: 0,
    orderNo: carton.orderNo,
    printedAt: formatLabelTime(now),
    operatorName: operatorName?.trim() || carton.createdByName || null,
    blankLabel:
      carton.batchSeq != null && carton.batchCount != null && carton.batchSeq >= 1 && carton.batchCount >= 1
        ? { index: carton.batchSeq, total: carton.batchCount }
        : { index: 0, total: 0 },
  };
}

export function blankCartonLabelPreview(payload: PackCartonLabelPrintPayload): LabelPreviewContent {
  return previewOf(buildPackBlankCartonLabelSpec(payload));
}

export function palletLabelPreview(payload: PackPalletLabelPrintPayload, copies: number): LabelPreviewContent {
  return previewOf(buildPackPalletLabelSpec({ ...payload, sheetIndex: 1, sheetTotal: clampCopies(copies) }));
}

/** 托盘上各箱重量之和；有箱没称重时返回 null，不显示一个偏小的合计。 */
export function sumCartonWeight(cartons: readonly Pick<PackCartonSummary, "weightKg">[]): number | null {
  if (!cartons.length || cartons.some((carton) => carton.weightKg == null)) return null;
  return Math.round(cartons.reduce((total, carton) => total + (carton.weightKg ?? 0), 0) * 1000) / 1000;
}

/** 加入托盘被拦下的三种原因；其余错误按普通错误提示。 */
export type PalletBlockReason = "CARTON_NOT_SEALED" | "CARTON_ON_OTHER_PALLET" | "DESTINATION_MISMATCH";

export function palletBlockReason(code: string | null): PalletBlockReason | null {
  return code === "CARTON_NOT_SEALED" || code === "CARTON_ON_OTHER_PALLET" || code === "DESTINATION_MISMATCH"
    ? code
    : null;
}
