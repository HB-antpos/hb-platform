import { apiClient } from "@/shared/api/client";
import {
  normalizeBatchCreate,
  normalizeBatchDetail,
  normalizeBatchList,
  normalizeCarrier,
  normalizeCarriers,
  normalizeCartonDetail,
  normalizeCartonList,
  normalizeCartonLookup,
  normalizeCopy,
  normalizeDestinations,
  normalizeIncoming,
  normalizeLabelsPrinted,
  normalizeLocate,
  normalizeLocation,
  normalizeLocations,
  normalizeOrderReceive,
  normalizePalletDetail,
  normalizePalletList,
  normalizeReceiveLookup,
  normalizeResolve,
  normalizeScope,
  normalizeVoidBlank,
} from "./api-normalization";
import { scanRequestBody, setQuantityRequestBody } from "./packing-logic";
import type { PackSide } from "./pack-routes";
import type { CartonFilter, PackBatchCreateRequest, PackDestinationRequest, PalletFilter } from "./types";

const BASE = "/react/v1/packing";
const carton = (cartonGuid: string, suffix = "") => `${BASE}/cartons/${encodeURIComponent(cartonGuid)}${suffix}`;
const pallet = (palletGuid: string, suffix = "") => `${BASE}/pallets/${encodeURIComponent(palletGuid)}${suffix}`;

// ---- 所属地点 ----

/** 账号能操作的分店 / 总仓，以及是不是店长 / 管理员。 */
/**
 * 当前账号能打包的地点。side：仓库打包只要总仓、分店打包只要所属分店（服务端过滤）；
 * 老后端不认 side 时会返回全部地点，入口照常可用。
 */
export async function fetchPackScope(signal?: AbortSignal, side?: PackSide) {
  const response = await apiClient.get(`${BASE}/scope`, { signal, params: side ? { side } : undefined });
  return normalizeScope(response.data);
}

/**
 * 选「其他分店 / 总仓」时的候选地点：启用的分店（不含发出地点自己）加总仓（发出地点是总仓时没有总仓项）。
 * 店员没有查看分店权限，不能用通用的分店列表接口，一律用这个。
 */
export async function fetchDestinations(ownerCode: string, signal?: AbortSignal) {
  const response = await apiClient.get(`${BASE}/destinations`, { params: { ownerCode }, signal });
  return normalizeDestinations(response.data);
}

// ---- 箱 ----

/** take：最多返回前几只（最近改动的在前），「加载更多」就是加大它重新取；不传由后端定默认值。 */
export async function fetchCartons(
  ownerCode: string,
  filter: CartonFilter,
  keyword: string,
  mine: boolean,
  signal?: AbortSignal,
  take?: number,
) {
  const response = await apiClient.get(`${BASE}/cartons`, {
    params: { ownerCode, filter, keyword: keyword.trim() || undefined, mine: mine || undefined, take },
    signal,
  });
  return normalizeCartonList(response.data);
}

export async function createCarton(
  input: PackDestinationRequest & { ownerCode: string; orderGuid?: string | null; remark?: string | null },
) {
  const response = await apiClient.post(`${BASE}/cartons`, input);
  return normalizeCartonDetail(response.data);
}

export async function fetchCarton(cartonGuid: string, signal?: AbortSignal) {
  const response = await apiClient.get(carton(cartonGuid), { signal });
  return normalizeCartonDetail(response.data);
}

/**
 * 扫商品进箱；一码多品时抛 409 CODE_AMBIGUOUS（候选在错误里），选定后带 productCode 重新提交。
 * setCodeId 只在装套装、而且这家店记子项时用：不传 = 服务端按扫到的码自己认子项（认不出按整套），
 * 空串 = 明确按整套，子项编号 = 记在这个子项上。不传时请求体和原来一字不差。
 */
export async function scanIntoCarton(
  cartonGuid: string,
  input: { code?: string | null; productCode?: string | null; quantity: number; setCodeId?: string | null },
) {
  const response = await apiClient.post(carton(cartonGuid, "/scan"), scanRequestBody(input));
  return normalizeCartonDetail(response.data);
}

/** 只查不装：这个码是什么商品、箱里已有几件。一码多品同样抛 409 CODE_AMBIGUOUS，选定后同时带 code 和 productCode 再查（服务端靠 code 判断是不是外箱箱码）。 */
export async function lookupForCarton(cartonGuid: string, input: { code?: string | null; productCode?: string | null }) {
  const response = await apiClient.get(carton(cartonGuid, "/lookup"), {
    params: { code: input.code || undefined, productCode: input.productCode || undefined },
  });
  return normalizeCartonLookup(response.data);
}

/** 清空箱内全部商品；箱号、去向、备注保留，箱仍在装箱中。 */
export async function clearCartonItems(cartonGuid: string) {
  const response = await apiClient.delete(carton(cartonGuid, "/items"));
  return normalizeCartonDetail(response.data);
}

/** 只改备注，不碰去向 / 重量；null = 删掉备注。封箱后也能改，发出后 409。 */
export async function setCartonRemark(cartonGuid: string, remark: string | null) {
  const response = await apiClient.put(carton(cartonGuid, "/remark"), { remark });
  return normalizeCartonDetail(response.data);
}

/**
 * 直接设置某商品在箱里的总数量；0 表示移除。
 * 带 setCodeId 时只改套装里那个子项的件数，合计跟着变；不带就是改合计（分到子项的件数不动，
 * 新合计比已经分到子项的还少时返回 409 SET_CHILDREN_EXCEED）。
 */
export async function setCartonItemQuantity(cartonGuid: string, productCode: string, quantity: number, setCodeId?: string | null) {
  const response = await apiClient.put(
    carton(cartonGuid, `/items/${encodeURIComponent(productCode)}`),
    setQuantityRequestBody(quantity, setCodeId),
  );
  return normalizeCartonDetail(response.data);
}

/** 箱头是整体覆盖：去向、订货单、重量、备注都要带上现值。 */
export async function updateCartonHeader(
  cartonGuid: string,
  input: PackDestinationRequest & { orderGuid: string | null; weightKg: number | null; remark: string | null },
) {
  const response = await apiClient.put(carton(cartonGuid, "/header"), input);
  return normalizeCartonDetail(response.data);
}

export async function sealCarton(cartonGuid: string, weightKg: number | null) {
  const response = await apiClient.post(carton(cartonGuid, "/seal"), { weightKg });
  return normalizeCartonDetail(response.data);
}

/** 重新开箱：店长 / 仓库经理 / 管理员，或在本店有「分店重新开箱」权限的店员；其他人返回 403 PACKING_NOT_ALLOWED。 */
export async function reopenCarton(cartonGuid: string) {
  const response = await apiClient.post(carton(cartonGuid, "/reopen"), {});
  return normalizeCartonDetail(response.data);
}

/**
 * 复制箱：照一只已封箱的箱建 count 只商品、数量一样的新箱（1..20），直接已封箱。
 * 同一个 clientRequestId 重放返回之前建好的那几只（duplicate=true），网络超时后可以放心重试。
 */
export async function copyCarton(
  cartonGuid: string,
  input: PackDestinationRequest & { count: number; clientRequestId: string },
) {
  const response = await apiClient.post(carton(cartonGuid, "/copy"), input);
  return normalizeCopy(response.data);
}

export async function voidCarton(cartonGuid: string) {
  const response = await apiClient.post(carton(cartonGuid, "/void"), {});
  return normalizeCartonDetail(response.data);
}

/** 存放位置名称或位置条码；传 null 清除。 */
export async function setCartonLocation(cartonGuid: string, locationCode: string | null) {
  const response = await apiClient.put(carton(cartonGuid, "/location"), { locationCode });
  return normalizeCartonDetail(response.data);
}

/** 发出散箱：去向必须是其他分店或总仓，发出后由对方扫码签收，发出方不能再改。 */
export async function dispatchCarton(cartonGuid: string) {
  const response = await apiClient.post(carton(cartonGuid, "/dispatch"), {});
  return normalizeCartonDetail(response.data);
}

/** 签收一只箱（散箱，或托盘上「只签收这一箱」）；locationCode 是签收后放到哪个存放位置。 */
export async function receiveCarton(cartonGuid: string, locationCode: string | null) {
  const response = await apiClient.post(carton(cartonGuid, "/receive"), { locationCode });
  return normalizeCartonDetail(response.data);
}

/**
 * 撤销发出（散箱）：箱回到发出方本地存放，这次发出记的库存一并冲回。
 * 只有启用了库存的分店才有，箱详情的 canUndoDispatch 为 true 时才显示入口；权限和重新开箱同一档。
 */
export async function undoDispatchCarton(cartonGuid: string) {
  const response = await apiClient.post(carton(cartonGuid, "/undo-dispatch"), {});
  return normalizeCartonDetail(response.data);
}

/** 撤销签收（一只箱）：箱回到「在路上」、还给发出方，这次签收记的库存一并冲回。入口看箱详情的 canUndoReceive。 */
export async function undoReceiveCarton(cartonGuid: string) {
  const response = await apiClient.post(carton(cartonGuid, "/undo-receive"), {});
  return normalizeCartonDetail(response.data);
}

// ---- 批量箱标（预打印空箱标） ----

/** 一次创建 1..100 张空箱标；同一个 clientRequestId 重放返回同一批（duplicate=true）。 */
export async function createBlankCartonBatch(input: PackBatchCreateRequest) {
  const response = await apiClient.post(`${BASE}/cartons/batch`, input);
  return normalizeBatchCreate(response.data);
}

/** 最近的批次列表；后端没有这个接口时 404（调用方据此隐藏入口）。 */
export async function fetchCartonBatches(ownerCode: string, limit = 30, signal?: AbortSignal) {
  const response = await apiClient.get(`${BASE}/batches`, { params: { ownerCode, limit }, signal });
  return normalizeBatchList(response.data);
}

/** 一批的汇总与每张箱（按批内序号升序）；404 BATCH_NOT_FOUND。 */
export async function fetchCartonBatch(batchGuid: string, signal?: AbortSignal) {
  const response = await apiClient.get(`${BASE}/batches/${encodeURIComponent(batchGuid)}`, { signal });
  return normalizeBatchDetail(response.data);
}

/** 上报标签已打印：每打印成功一张记一张（可攒几张一起报，最多 100 个）。 */
export async function reportLabelsPrinted(cartonGuids: string[]) {
  const response = await apiClient.post(`${BASE}/cartons/labels-printed`, { cartonGuids });
  return normalizeLabelsPrinted(response.data);
}

/** 扫到空箱标时启用它（幂等）；之后进入装箱页。 */
export async function activateCarton(cartonGuid: string) {
  const response = await apiClient.post(carton(cartonGuid, "/activate"), {});
  return normalizeCartonDetail(response.data);
}

/** 批量作废空箱标；不是空箱标或找不到的在 skipped 里。 */
export async function voidBlankCartons(cartonGuids: string[]) {
  const response = await apiClient.post(`${BASE}/cartons/void-blank`, { cartonGuids });
  return normalizeVoidBlank(response.data);
}

// ---- 托盘 ----

export async function fetchPallets(ownerCode: string, filter: PalletFilter, keyword: string, signal?: AbortSignal) {
  const response = await apiClient.get(`${BASE}/pallets`, {
    params: { ownerCode, filter, keyword: keyword.trim() || undefined },
    signal,
  });
  return normalizePalletList(response.data);
}

export async function createPallet(input: PackDestinationRequest & { ownerCode: string; remark?: string | null }) {
  const response = await apiClient.post(`${BASE}/pallets`, input);
  return normalizePalletDetail(response.data);
}

export async function fetchPallet(palletGuid: string, signal?: AbortSignal) {
  const response = await apiClient.get(pallet(palletGuid), { signal });
  return normalizePalletDetail(response.data);
}

/** 扫箱标签放上托盘；被拦下时抛 409，错误里带回那只箱（blockedCarton）。 */
export async function addCartonToPallet(palletGuid: string, code: string, allowDestinationMismatch = false) {
  const response = await apiClient.post(pallet(palletGuid, "/cartons"), { code, allowDestinationMismatch });
  return normalizePalletDetail(response.data);
}

export async function removeCartonFromPallet(palletGuid: string, cartonGuid: string) {
  const response = await apiClient.delete(pallet(palletGuid, `/cartons/${encodeURIComponent(cartonGuid)}`));
  return normalizePalletDetail(response.data);
}

/** 托盘头同样整体覆盖：去向、运单号、重量、备注都要带上现值。 */
export async function updatePalletHeader(
  palletGuid: string,
  input: PackDestinationRequest & { consignmentNo: string | null; weightKg: number | null; remark: string | null },
) {
  const response = await apiClient.put(pallet(palletGuid, "/header"), input);
  return normalizePalletDetail(response.data);
}

/** 只改托盘备注；null = 删掉备注。封托后也能改，发出后 409。 */
export async function setPalletRemark(palletGuid: string, remark: string | null) {
  const response = await apiClient.put(pallet(palletGuid, "/remark"), { remark });
  return normalizePalletDetail(response.data);
}

export async function sealPallet(palletGuid: string, weightKg: number | null) {
  const response = await apiClient.post(pallet(palletGuid, "/seal"), { weightKg });
  return normalizePalletDetail(response.data);
}

export async function reopenPallet(palletGuid: string) {
  const response = await apiClient.post(pallet(palletGuid, "/reopen"), {});
  return normalizePalletDetail(response.data);
}

export async function voidPallet(palletGuid: string) {
  const response = await apiClient.post(pallet(palletGuid, "/void"), {});
  return normalizePalletDetail(response.data);
}

export async function setPalletLocation(palletGuid: string, locationCode: string | null) {
  const response = await apiClient.put(pallet(palletGuid, "/location"), { locationCode });
  return normalizePalletDetail(response.data);
}

/** 发出整个托盘：托盘上的箱一起变成在路上，由对方扫码签收。 */
export async function dispatchPallet(palletGuid: string) {
  const response = await apiClient.post(pallet(palletGuid, "/dispatch"), {});
  return normalizePalletDetail(response.data);
}

/**
 * 签收托盘。整托签收必须带实到箱数（expectedCartonCount），和系统记录不一致返回 409 COUNT_MISMATCH，
 * 这时改走逐箱（传 cartonGuids，不要求数量）。viaCartonNo：托盘标签丢了、是扫箱标签找到托盘时传扫到的箱号。
 */
export async function receivePallet(
  palletGuid: string,
  input: {
    expectedCartonCount?: number | null;
    cartonGuids?: string[] | null;
    locationCode?: string | null;
    viaCartonNo?: string | null;
  },
) {
  const response = await apiClient.post(pallet(palletGuid, "/receive"), input);
  return normalizePalletDetail(response.data);
}

/** 撤销发出（整托）：托盘和上面的箱一起回到发出方本地存放。已经有箱被签收时返回 409 PALLET_PARTLY_RECEIVED。 */
export async function undoDispatchPallet(palletGuid: string) {
  const response = await apiClient.post(pallet(palletGuid, "/undo-dispatch"), {});
  return normalizePalletDetail(response.data);
}

/** 撤销签收（整托签收后原样没动的托盘）：整托回到「在路上」、还给发出方。 */
export async function undoReceivePallet(palletGuid: string) {
  const response = await apiClient.post(pallet(palletGuid, "/undo-receive"), {});
  return normalizePalletDetail(response.data);
}

// ---- 签收 ----

/** 待签收（发给本地点、还没签完）和最近签收的托盘 / 散箱。 */
export async function fetchIncoming(ownerCode: string, signal?: AbortSignal) {
  const response = await apiClient.get(`${BASE}/incoming`, { params: { ownerCode }, signal });
  return normalizeIncoming(response.data);
}

/** 扫托盘标签或箱标签找到要签收的东西；托盘上任意一只箱的标签同样返回整个托盘。 */
export async function lookupForReceive(code: string, signal?: AbortSignal) {
  const response = await apiClient.get(`${BASE}/receive/lookup`, { params: { code }, signal });
  return normalizeReceiveLookup(response.data);
}

/** 按订单签收：该订单发给本店的箱（在途 + 已签收）与按商品的订货 / 配货 / 已发对照。 */
export async function fetchOrderReceive(orderGuid: string, signal?: AbortSignal) {
  const response = await apiClient.get(`${BASE}/receive/orders/${encodeURIComponent(orderGuid)}`, { signal });
  return normalizeOrderReceive(response.data);
}

/**
 * 按订单签收这张订单发给本店、还在路上的全部箱。必须带实到箱数（expectedCartonCount），和系统记录不一致返回
 * 409 COUNT_MISMATCH（一只都不签，错误里带 actualInTransitCartonCount）；期望 0 且没有在途的箱返回 409 NOT_IN_TRANSIT。
 */
export async function receiveOrder(orderGuid: string, expectedCartonCount: number) {
  const response = await apiClient.post(`${BASE}/receive/orders/${encodeURIComponent(orderGuid)}`, { expectedCartonCount });
  return normalizeOrderReceive(response.data);
}

// ---- 扫码识别、位置查询、主数据 ----

/** 识别箱号 / 托盘号；都不是时后端返回 404 CODE_NOT_FOUND。 */
export async function resolvePackCode(code: string) {
  const response = await apiClient.get(`${BASE}/resolve`, { params: { code } });
  return normalizeResolve(response.data);
}

/**
 * 按条码 / 外箱箱码 / 货号查商品放在哪些箱和托盘。allStores 只有店长 / 管理员可用，否则 403。
 * 一个码对应多个商品时返回里带 candidates，选定后连同 productCode 再查一次。
 */
export async function locateProduct(
  ownerCode: string,
  code: string,
  allStores: boolean,
  signal?: AbortSignal,
  productCode?: string | null,
) {
  const response = await apiClient.get(`${BASE}/locate`, {
    params: { ownerCode, code, allStores: allStores || undefined, productCode: productCode || undefined },
    signal,
  });
  return normalizeLocate(response.data);
}

export async function fetchCarriers(signal?: AbortSignal) {
  const response = await apiClient.get(`${BASE}/carriers`, { signal });
  return normalizeCarriers(response.data);
}

/** 任何人都可以现场新增运输公司。 */
export async function createCarrier(name: string) {
  const response = await apiClient.post(`${BASE}/carriers`, { name, isActive: true });
  return normalizeCarrier(response.data);
}

/** 分店返回本店自己维护的存放位置；总仓返回现有货位。 */
export async function fetchLocations(ownerCode: string, signal?: AbortSignal) {
  const response = await apiClient.get(`${BASE}/locations`, { params: { ownerCode }, signal });
  return normalizeLocations(response.data);
}

/** 新增存放位置：只有店长；分店位置自动带条码（LC000001）。 */
export async function createLocation(ownerCode: string, name: string) {
  const response = await apiClient.post(`${BASE}/locations`, { ownerCode, name, isActive: true });
  return normalizeLocation(response.data);
}
