import { isDeviceRevocationCode } from "@hb/pos-api-client/forbidden-response";
import { HbposApiError, type HbposEnvelope, type HbposTransport, unwrapHbposEnvelope } from "@hb/pos-api-client/transport";
import { auditActorSnapshotFromPayload } from "@hb/pos-domain/core/contracts/audit-actor";
import { freezeAuditScope, type AuditScope } from "@hb/pos-domain/core/contracts/audit-scope";
import type { CatalogSetCodeKey } from "@hb/pos-domain/core/contracts/catalog-set-codes";
import { normalizeLineSyncProvenance } from "@hb/pos-domain/core/contracts/line-sync-provenance";
import type { AuditEventDraft, LocalOrder, OrderTender } from "@hb/pos-domain/core/contracts/order";
import {
  normalizeCardSyncEvidence,
  type CardSyncEvidenceV1,
} from "@hb/pos-domain/core/contracts/payment";
import type { OrderRepositoryPort } from "@hb/pos-domain/core/contracts/repositories";
import type { OrderSyncPort, SyncOrderResult } from "@hb/pos-domain/core/contracts/sync";
import {
  OrderSyncMaterialError,
  type ResolvedHeldOrderSource,
} from "@hb/pos-db/core/db/order-sync-material-contract";

import {
  ORDER_ACCEPTED_FOLLOW_UP_PENDING,
  type AuditBatchUploadPort,
  type AuditUploadResult,
} from "./sync-coordinator";

import type { components } from "@hb/pos-api-client/openapi";

type OrderSyncRequest = components["schemas"]["OrderSyncRequest"];
type OrderSyncResponse = components["schemas"]["OrderSyncResponse"];
type OperationAuditBatchRequestDto = components["schemas"]["OperationAuditBatchRequestDto"];
type OperationAuditBatchResultDto = components["schemas"]["OperationAuditBatchResultDto"];
type OperationAuditEventDto = components["schemas"]["OperationAuditEventDto"];
type OperationAuditItemDto = components["schemas"]["OperationAuditItemDto"];

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const decimalPattern = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const maximumAuditRequestBytes = 4 * 1024 * 1024;

const safeAuditPropertyKeys = new Set([
  "source", "action", "status", "screen", "mode", "reason", "result",
  "paymentMethod", "cashDrawerMode", "itemCount", "requestingCashierId",
  "requestingCashierName", "requestingUserGuid", "authorizingCashierId", "authorizingUserGuid", "permissionCode", "authorizationMode",
]);

const operationTypes = new Set([
  "CASHIER_LOGIN", "CASHIER_LOGOUT", "CART_ITEM_ADD", "CART_ITEM_REMOVE", "CART_ITEM_QUANTITY_CHANGE",
  "CART_ITEM_PRICE_CHANGE", "CART_LINE_DISCOUNT_CHANGE", "CART_ORDER_DISCOUNT_CHANGE", "CART_CLEAR",
  "ORDER_HOLD", "ORDER_RECALL", "ORDER_CANCEL", "CASH_DRAWER_OPEN", "PAYMENT_TENDER_ADD",
  "PAYMENT_TENDER_REMOVE", "PAYMENT_CANCEL", "SALE_COMPLETE", "RETURN_REFUND_COMPLETE", "SALE_VOID",
  "RECEIPT_REPRINT", "INSTALLMENT_REPAYMENT_COMPLETE", "INSTALLMENT_REPAYMENT_CANCEL", "DAILY_CLOSE_SAVE",
  "DAILY_CLOSE_REPRINT", "PERMISSION_OVERRIDE", "POS_SETTING_OFFLINE_OVERRIDE",
  // 现金存入 / 取出 / 冲正：服务端白名单已有；不在此处登记会被判 AUDIT_EVENT_INVALID 永久拒绝。
  "CASH_IN", "CASH_OUT", "CASH_MOVEMENT_VOID",
  // 以下与 POS API OperationAuditIngestService.AllowedOperationTypes 对齐（服务端早已放行）：
  // 主管结案、分期提货 / 改行、结算、特价改价，以及收银端系统级操作（重置目录、换绑、改服务器、重启等）。
  "CARD_PAYMENT_SUPERVISOR_RESOLUTION", "CARD_REFUND_SUPERVISOR_RESOLUTION",
  "INSTALLMENT_PICKUP_CONFIRM", "INSTALLMENT_LINES_AMEND", "SPECIAL_PRODUCT_PRICE_CHANGE",
  "LINKLY_SETTLEMENT", "LINKLY_SETTLEMENT_REPRINT",
  "CATALOG_RESET", "TEST_SALES_DATA_RESET", "DEVICE_REREGISTER", "API_SERVER_CHANGE",
  "REMOTE_MAINTENANCE_INSTALL", "SYSTEM_RESTART",
  // 收银设置变更（付款方式 / 付款终端 / 打印机保存）：POS API 需先部署登记该类型，再发客户端。
  "POS_SETTING_CHANGE",
]);

/** 大写下划线原因码，与后端 ReasonCode 列（64）一致。 */
const reasonCodePattern = /^[A-Z][A-Z0-9_]{0,63}$/;
/** 付款方式文本（Cash / Card / Voucher / Installment+Cash 等），与后端 PaymentMethod 列（32）一致。 */
const methodLabelPattern = /^[A-Za-z][A-Za-z+_-]{0,31}$/;
const maximumSafeMessageLength = 500;

type AdapterFailure =
  | Readonly<{ kind: "retry"; failure: "network" | "server" | "unauthorized"; code?: string }>
  | Readonly<{ kind: "blocked"; code: string }>
  | Readonly<{ kind: "rejected"; code: string }>;

export type HbposAuditMetadata = Readonly<{
  storeCode: string;
  deviceCode: string;
  appVersion: string;
  instanceId: string;
}>;

export type OrderSyncMaterialResolverPort = Readonly<{
  resolveForSync(
    order: LocalOrder,
    linklyEnvironment: string | null,
  ): Promise<ResolvedOrderSyncMaterial>;
}>;

export type ResolvedOrderSyncMaterial = Readonly<{
  order: LocalOrder;
  cardSyncEvidenceByTenderGuid: ReadonlyMap<string, CardSyncEvidenceV1>;
  /** 仅由解析器从数据库解析；缺省视为普通订单，wire 不携带来源。 */
  heldOrderSource?: ResolvedHeldOrderSource | null;
}>;

export type HbposOrderSyncMaterialOptions = Readonly<{
  resolver: OrderSyncMaterialResolverPort;
  linklyEnvironment: string | null;
}>;

export type OrderSyncPostAcceptPort = Readonly<{
  /**
   * 只在 Hbpos.Api 已接受订单（包括 AlreadySynced）后调用。
   * 抛错会让现有 order outbox 保留并退避重试。
   */
  afterOrderAccepted(orderGuid: string): Promise<void>;
}>;

/**
 * 顾客在线小票令牌的可选来源（由 App 组合根注入）。
 * 不注入 = 上传请求体里不出现 receiptShareToken 字段，行为与之前完全一致。
 */
export type OrderReceiptShareTokenPort = Readonly<{
  /** 按订单 GUID 取令牌；返回 null 表示这张单不带令牌（例如功能开关关闭）。 */
  tokenForOrder(orderGuid: string): Promise<string | null>;
}>;

/**
 * 现金实收 / 找零的可选来源（由 App 组合根注入，读本机收款时持久化的审计）。
 * 不注入 = 上传请求体里不出现 cashTenderedAmount / cashChangeAmount，行为与之前完全一致。
 * 服务端把它另存一张表，供别的收银机重打小票和顾客在线小票打印找零。
 */
export type OrderCashSettlementPort = Readonly<{
  /** 按订单 GUID 取本机能证明的现金结算；没有或证明不了返回 null（这张单不带这两个字段）。 */
  settlementForOrder(orderGuid: string): Promise<OrderCashSettlement | null>;
}>;

export type OrderCashSettlement = Readonly<{
  /** 找零（分），刚好付清为 0。 */
  cashChangeCents: number;
  /** 顾客递来的现金合计（分）；证明不了时为 null，只带找零。 */
  cashTenderedCents: number | null;
}>;

/**
 * 套装子项编号的可选来源（由 App 组合根注入，查本机的套装码清单）。
 * 不注入 = 上传请求体里不出现 setCodeId，行为与之前完全一致。
 * 服务端只当提示：没有它，收单后也会按扫的码和价格自己认子项。
 */
export type OrderSetCodePort = Readonly<{
  /** 这一行卖的是套装的哪个子项；整套、不是套装、查不到都返回 null。 */
  setCodeIdForLine(
    line: CatalogSetCodeKey & Readonly<{ storeCode: string }>,
  ): Promise<string | null>;
}>;

/** 令牌格式：12 位 Crockford Base32（不含 I L O U），与服务端 PosReceiptTokenFormat 同一约定。 */
const receiptShareTokenPattern = /^[0-9A-HJKMNP-TV-Z]{12}$/;

/**
 * Hbpos 订单接口只接受 UUID。这里在网络请求前失败关闭，防止错误 outbox 把另一笔订单上传。
 */
function validUuid(value: string | null | undefined): value is string {
  return typeof value === "string" && uuidPattern.test(value);
}

function legacyPaymentOrderLineGuid(
  orderGuid: string,
  lineId: string,
  expectedLineSequence: number | null = null,
): string | null {
  if (!validUuid(orderGuid)) return null;
  const parts = lineId.split(":");
  if (
    parts.length !== 3 ||
    parts[0] !== "payment" ||
    parts[1]?.toLowerCase() !== orderGuid.toLowerCase() ||
    !/^[1-9]\d*$/u.test(parts[2] ?? "")
  ) {
    return null;
  }
  const lineSequence = Number(parts[2]);
  if (
    !Number.isSafeInteger(lineSequence) ||
    lineSequence <= 0 ||
    lineSequence > 0xffff_ffff ||
    (expectedLineSequence !== null && lineSequence !== expectedLineSequence)
  ) {
    return null;
  }

  // 旧支付草稿没有单独持久化 UUID。以随机 OrderGuid 为基底、把行序号
  // 混入末 32 位，既保持跨重试稳定，也保证同单各行得到不同的合法 Guid。
  const compactOrderGuid = orderGuid.replaceAll("-", "").toLowerCase();
  const suffix =
    BigInt(`0x${compactOrderGuid.slice(-8)}`) ^ BigInt(lineSequence);
  const compactLineGuid =
    compactOrderGuid.slice(0, -8) +
    suffix.toString(16).padStart(8, "0");
  const lineGuid = [
    compactLineGuid.slice(0, 8),
    compactLineGuid.slice(8, 12),
    compactLineGuid.slice(12, 16),
    compactLineGuid.slice(16, 20),
    compactLineGuid.slice(20),
  ].join("-");
  return validUuid(lineGuid) ? lineGuid : null;
}

function money(cents: number): number | null {
  return Number.isSafeInteger(cents) ? cents / 100 : null;
}

function quantity(value: string): number | null {
  return decimalPattern.test(value) && Number.isFinite(Number(value)) ? Number(value) : null;
}

function mapFailure(error: unknown): AdapterFailure {
  if (error instanceof HbposApiError) {
    if (error.kind === "transport") return { kind: "retry", failure: "network" };
    if (error.kind === "http") {
      if (error.status === 401) {
        return isDeviceRevocationCode(error.code)
          ? { kind: "blocked", code: error.code! }
          : { kind: "retry", failure: "unauthorized" };
      }
      if (error.status === 403) {
        return isDeviceRevocationCode(error.code)
          ? { kind: "blocked", code: error.code! }
          : {
              kind: "retry",
              failure: "unauthorized",
              code: error.code ?? "HTTP_403",
            };
      }
      const status = error.status ?? 0;
      // 限流 / 请求超时不是业务拒绝：保留本地事件并交给分钟级 durable retry。
      if (status === 429 || status === 408) return { kind: "retry", failure: "server" };
      if (status >= 500) return { kind: "retry", failure: "server" };
      // 历史已收款订单可能仍有 POSM int 列不支持的小数数量，等待人工核对和数据迁移后重传。
      if (status === 400 && error.code === "ORDER_SYNC_QUANTITY_UNSUPPORTED") {
        return { kind: "retry", failure: "server", code: error.code };
      }
      // 400 / 409 / 422 是「请求本身无效」，重传结果不会变，永久拒绝。
      if (status === 400 || status === 409 || status === 422) {
        return { kind: "rejected", code: error.code ?? `HTTP_${status}` };
      }
      // 其余 4xx（404 / 405 / 413 等）：只有响应带 ApiResult 信封（服务端明确给出了业务结论）才永久拒绝；
      // 否则多半是网关 / 反代 / 路由配置问题（例如 nginx 少一个斜杠让 POS 路由全部 404），
      // 无法证明订单本身有问题。若在这里置 Rejected，窗口内所有积压订单会永不重传，
      // 同步历史页也没有重试入口。保留待传，等网关恢复后自动补传。
      return error.apiEnvelope === true
        ? { kind: "rejected", code: error.code ?? `HTTP_${status}` }
        : { kind: "retry", failure: "server", code: error.code ?? `HTTP_${status || "UNKNOWN"}` };
    }
    // 2xx 但正文不是 ApiResult 信封（网关 HTML 页、Wi-Fi 认证页、空 200）：无法证明服务端给出了业务结论
    // （见 isHbposNonApiResponse 的约定），同样不得据此持久化拒绝。
    if (error.apiEnvelope === false) {
      return { kind: "retry", failure: "server", code: error.code ?? "API_NOT_ENVELOPE" };
    }
    return { kind: "rejected", code: error.code ?? "API_ENVELOPE_REJECTED" };
  }

  // 传输层把网络异常封装为 HbposApiError；未封装异常也只能保留为可重试，绝不伪造成功。
  return { kind: "retry", failure: "network" };
}

function mapPostAcceptFailure(
  error: unknown,
): Extract<AdapterFailure, { kind: "retry" }> {
  const failure = mapFailure(error);
  // 固定用这个代码，不用余额查询自己的：队列要靠它知道服务端已经有这张单。
  const code = ORDER_ACCEPTED_FOLLOW_UP_PENDING;
  if (failure.kind === "retry") return { ...failure, code };
  // 服务端已接受订单后，余额联旁路故障绝不能再把同一订单改写为 Rejected/Blocked。
  return {
    kind: "retry",
    failure:
      error instanceof HbposApiError &&
      error.kind === "http" &&
      (error.status === 401 || error.status === 403)
        ? "unauthorized"
        : "server",
    code,
  };
}

function reject(code: string): AdapterFailure {
  return { kind: "rejected", code };
}

function parseOrderPointer(orderGuid: string, payloadJson: string): string | null {
  try {
    const payload: unknown = JSON.parse(payloadJson);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
    const keys = Object.keys(payload);
    const pointer = (payload as { orderGuid?: unknown }).orderGuid;
    return keys.length === 1 && typeof pointer === "string" && pointer === orderGuid ? pointer : null;
  } catch {
    return null;
  }
}

function mapTender(
  tender: OrderTender,
  cardSyncEvidenceByTenderGuid: ReadonlyMap<string, CardSyncEvidenceV1>,
): components["schemas"]["PaymentSyncDto"] | AdapterFailure {
  const amount = money(tender.amount.cents);
  if (!validUuid(tender.tenderGuid) || amount === null) return reject("ORDER_TENDER_INVALID");

  if (tender.method === "cash") {
    return { paymentGuid: tender.tenderGuid, method: 1, amount, reference: tender.reference, reservationToken: null, cardTransactions: null };
  }
  if (tender.method === "card") {
    // 卡支付必须是支付模块写入的不可逆安全引用；不能用空值猜测或重扣。
    if (!tender.reference) return reject("CARD_PAYMENT_REFERENCE_REQUIRED");
    const protectedEvidence = cardSyncEvidenceByTenderGuid.get(
      tender.tenderGuid,
    );
    if (!protectedEvidence) return reject("CARD_SYNC_EVIDENCE_REQUIRED");
    let evidence: CardSyncEvidenceV1;
    try {
      evidence = normalizeCardSyncEvidence(protectedEvidence);
    } catch {
      return reject("CARD_SYNC_EVIDENCE_INVALID");
    }
    const expectedOperation =
      tender.amount.cents < 0 ? "refund" : "purchase";
    if (
      evidence.operation !== expectedOperation ||
      evidence.amountCents !== Math.abs(tender.amount.cents)
    ) {
      return reject("CARD_SYNC_EVIDENCE_MISMATCH");
    }
    return {
      paymentGuid: tender.tenderGuid,
      method: 2,
      amount,
      reference: tender.reference,
      reservationToken: null,
      cardTransactions: [
        {
          processor: evidence.processor,
          txnRef: evidence.txnRef,
          authCode: evidence.authCode,
          cardType: evidence.cardType,
          cardBin: evidence.cardBin,
          maskedCardNumber: evidence.maskedCardNumber,
          merchantId: evidence.merchantId,
          responseCode: evidence.responseCode,
          responseText: evidence.responseText,
          stan: evidence.stan,
          bankDateTime: evidence.bankDateTimeIso,
          amount: evidence.amountCents / 100,
          receiptText: null,
          refundReference: evidence.refundReference,
        },
      ],
    };
  }
  if (!tender.reference || tender.amount.cents === 0) return reject("VOUCHER_REFERENCE_REQUIRED");
  if (tender.amount.cents > 0 && !tender.reservationToken) return reject("VOUCHER_REFERENCE_REQUIRED");
  if (tender.amount.cents < 0 && tender.reservationToken !== null) return reject("VOUCHER_REFUND_RESERVATION_INVALID");
  return { paymentGuid: tender.tenderGuid, method: 3, amount, reference: tender.reference, reservationToken: tender.reservationToken, cardTransactions: null };
}

function detachedOrder(order: LocalOrder): LocalOrder {
  return Object.freeze({
    ...order,
    total: Object.freeze({ ...order.total }),
    discount: Object.freeze({ ...order.discount }),
    actualAmount: Object.freeze({ ...order.actualAmount }),
    lines: Object.freeze(order.lines.map((line) => Object.freeze({
      ...line,
      unitPrice: Object.freeze({ ...line.unitPrice }),
      discount: Object.freeze({ ...line.discount }),
      actualAmount: Object.freeze({ ...line.actualAmount }),
    }))),
    tenders: Object.freeze(order.tenders.map((tender) => Object.freeze({
      ...tender,
      amount: Object.freeze({ ...tender.amount }),
    }))),
  });
}

function mapOrder(
  order: LocalOrder,
  cardSyncEvidenceByTenderGuid: ReadonlyMap<string, CardSyncEvidenceV1>,
  heldOrderSource: ResolvedHeldOrderSource | null,
): OrderSyncRequest | AdapterFailure {
  const totalAmount = money(order.total.cents);
  const discountAmount = money(order.discount.cents);
  const actualAmount = money(order.actualAmount.cents);
  if (!validUuid(order.orderGuid) || totalAmount === null || discountAmount === null || actualAmount === null) {
    return reject("ORDER_INVALID");
  }
  if (order.originalOrderGuid !== null && !validUuid(order.originalOrderGuid)) return reject("ORDER_RETURN_REFERENCE_INVALID");

  const lines: components["schemas"]["OrderLineSyncDto"][] = [];
  for (const [index, line] of order.lines.entries()) {
    const orderLineGuid = validUuid(line.lineId)
      ? line.lineId
      : legacyPaymentOrderLineGuid(order.orderGuid, line.lineId, index + 1);
    const originalOrderDetailGuid =
      line.originalOrderDetailGuid === null
        ? null
        : validUuid(line.originalOrderDetailGuid)
          ? line.originalOrderDetailGuid
          : line.originalOrderGuid === null
            ? null
            : legacyPaymentOrderLineGuid(
                line.originalOrderGuid,
                line.originalOrderDetailGuid,
              );
    const lineQuantity = quantity(line.quantity);
    const unitPrice = money(line.unitPrice.cents);
    const lineDiscount = money(line.discount.cents);
    const lineActual = money(line.actualAmount.cents);
    if (orderLineGuid === null || lineQuantity === null || unitPrice === null || lineDiscount === null || lineActual === null) {
      return reject("ORDER_LINE_INVALID");
    }
    if (
      (line.originalOrderGuid !== null &&
        !validUuid(line.originalOrderGuid)) ||
      (line.originalOrderDetailGuid !== null &&
        originalOrderDetailGuid === null)
    ) {
      return reject("ORDER_RETURN_REFERENCE_INVALID");
    }
    if (line.syncProvenance === undefined) {
      return reject("ORDER_SYNC_LINE_PROVENANCE_MISSING");
    }
    let syncProvenance: ReturnType<typeof normalizeLineSyncProvenance>;
    try {
      syncProvenance = normalizeLineSyncProvenance(line.syncProvenance);
    } catch {
      return reject("ORDER_SYNC_LINE_PROVENANCE_INVALID");
    }
    lines.push({
      orderLineGuid,
      productCode: line.productCode,
      referenceCode: syncProvenance.referenceCode,
      displayName: line.displayName,
      lookupCode: line.lookupCode,
      quantity: lineQuantity,
      unitPrice,
      discountAmount: lineDiscount,
      actualAmount: lineActual,
      // 服务端售卖身份在商品加入购物车时冻结；补传时不得按当前目录反推。
      priceSource: syncProvenance.priceSource,
      itemNumber: line.itemNumber,
      kind: line.kind === "return" ? 2 : 1,
      returnSourceKey: line.returnSourceKey,
      originalOrderGuid: line.originalOrderGuid,
      originalOrderDetailGuid,
    });
  }
  const payments: components["schemas"]["PaymentSyncDto"][] = [];
  let cardTenderCount = 0;
  for (const tender of order.tenders) {
    if (tender.method === "card") cardTenderCount += 1;
    const mapped = mapTender(tender, cardSyncEvidenceByTenderGuid);
    if ("kind" in mapped) return mapped;
    payments.push(mapped);
  }
  if (cardSyncEvidenceByTenderGuid.size !== cardTenderCount) {
    return reject("CARD_SYNC_EVIDENCE_MISMATCH");
  }
  const request: OrderSyncRequest = {
    orderGuid: order.orderGuid, storeCode: order.storeCode, deviceCode: order.deviceCode,
    cashierId: order.cashierId, cashierName: order.cashierName, soldAt: order.soldAtIso,
    totalAmount, discountAmount, actualAmount, lines, payments,
  };
  if (heldOrderSource !== null) {
    request.heldOrderSource = {
      holdGuid: heldOrderSource.holdGuid,
      claimGuid: heldOrderSource.claimGuid,
      sourceKind: heldOrderSource.sourceKind,
    };
  }
  return request;
}

/** 只有「销售单（实收金额大于 0）且有金额大于 0 的现金付款」才可能有找零；其余订单不去读本机结算。 */
function hasPositiveCashSale(order: LocalOrder): boolean {
  return (
    order.actualAmount.cents > 0 &&
    order.tenders.some((tender) => tender.method === "cash" && tender.amount.cents > 0)
  );
}

/**
 * 把本机能证明的现金结算写进上传请求。找零必须是非负整数分；
 * 实收必须是不小于找零的整数分，否则只带找零（服务端与票面都按「只印找零」处理）。
 */
function applyCashSettlement(
  request: OrderSyncRequest,
  settlement: OrderCashSettlement | null,
): void {
  if (!settlement) return;
  const changeCents = settlement.cashChangeCents;
  if (!Number.isSafeInteger(changeCents) || changeCents < 0) return;
  const cashChangeAmount = money(changeCents);
  if (cashChangeAmount === null) return;
  request.cashChangeAmount = cashChangeAmount;
  const tenderedCents = settlement.cashTenderedCents;
  if (
    typeof tenderedCents === "number" &&
    Number.isSafeInteger(tenderedCents) &&
    tenderedCents >= changeCents
  ) {
    request.cashTenderedAmount = money(tenderedCents);
  }
}

/** 给卖子项的行带上子项编号；其余的行不出现这个字段。 */
async function applySetCodeIds(
  order: LocalOrder,
  request: OrderSyncRequest,
  setCodes: OrderSetCodePort,
): Promise<void> {
  for (const [index, line] of order.lines.entries()) {
    const setCodeId = await setCodes.setCodeIdForLine({
      storeCode: order.storeCode,
      lookupCode: line.lookupCode,
      productCode: line.productCode,
      referenceCode: line.syncProvenance?.referenceCode ?? null,
      manualPrice: line.priceSource === "manual",
    });
    const requestLine = request.lines?.[index];
    if (setCodeId && requestLine) requestLine.setCodeId = setCodeId;
  }
}

export class HbposOrderSyncAdapter implements OrderSyncPort {
  public constructor(
    private readonly transport: HbposTransport,
    private readonly orders: OrderRepositoryPort,
    private readonly material: HbposOrderSyncMaterialOptions | null = null,
    private readonly postAccept: OrderSyncPostAcceptPort | null = null,
    private readonly receiptShare: OrderReceiptShareTokenPort | null = null,
    private readonly cashSettlement: OrderCashSettlementPort | null = null,
    private readonly setCodes: OrderSetCodePort | null = null,
  ) {}

  public async sync(orderGuid: string, payloadJson: string): Promise<SyncOrderResult> {
    if (!validUuid(orderGuid) || parseOrderPointer(orderGuid, payloadJson) !== orderGuid) {
      return { kind: "rejected", failure: "business-rejection", code: "OUTBOX_ORDER_POINTER_INVALID" };
    }
    const order = await this.orders.getByGuid(orderGuid);
    if (!order || order.orderGuid !== orderGuid) {
      return { kind: "rejected", failure: "business-rejection", code: "ORDER_NOT_FOUND" };
    }
    let requestOrder = order;
    let cardSyncEvidenceByTenderGuid: ReadonlyMap<
      string,
      CardSyncEvidenceV1
    > = new Map();
    let heldOrderSource: ResolvedHeldOrderSource | null = null;
    if (this.material) {
      try {
        // 解析器只能接触脱离仓储的只读快照，恢复出的敏感引用也只存活到本次 HTTP 请求结束。
        const resolved = await this.material.resolver.resolveForSync(
          detachedOrder(order),
          this.material.linklyEnvironment,
        );
        requestOrder = resolved.order;
        cardSyncEvidenceByTenderGuid = new Map(
          resolved.cardSyncEvidenceByTenderGuid,
        );
        heldOrderSource = resolved.heldOrderSource ?? null;
      } catch (error) {
        if (error instanceof OrderSyncMaterialError) {
          if (error.code === "ORDER_SYNC_MANUAL_PROVIDER_CONFLICT") {
            // 人工结案与 provider 终态冲突时禁止发 HTTP，也不能永久丢弃订单 outbox。
            return { kind: "retry", failure: "server" };
          }
          return { kind: "rejected", failure: "business-rejection", code: error.code };
        }
        // 非确定性的数据库或 IO 故障必须交回 outbox 重试，不能伪装成稳定业务拒绝。
        throw error;
      }
    }
    const request = mapOrder(
      requestOrder,
      cardSyncEvidenceByTenderGuid,
      heldOrderSource,
    );
    if ("kind" in request) return { kind: "rejected", failure: "business-rejection", code: request.code ?? "ORDER_MAPPING_FAILED" };
    if (this.receiptShare) {
      // 小票令牌只是订单上传的旁路：取不到、抛错或格式不对都只是不带这个字段，
      // 绝不能因此让订单上传失败、被拒绝或卡在 outbox。令牌等同打开小票的凭据，不写日志。
      try {
        const token = await this.receiptShare.tokenForOrder(orderGuid);
        if (typeof token === "string" && receiptShareTokenPattern.test(token)) {
          request.receiptShareToken = token;
        }
      } catch {
        // 不带令牌照常上传；最坏结果只是这一张单的二维码打不开。
      }
    }
    if (this.cashSettlement && hasPositiveCashSale(requestOrder)) {
      // 现金实收 / 找零同样只是订单上传的旁路：取不到、抛错或数值不合法都只是不带这两个字段，
      // 绝不能因此让订单上传失败、被拒绝或卡在 outbox；最坏结果只是别的收银机重打时不印找零。
      try {
        applyCashSettlement(
          request,
          await this.cashSettlement.settlementForOrder(orderGuid),
        );
      } catch {
        // 不带实收 / 找零照常上传。
      }
    }
    if (this.setCodes) {
      // 子项编号也只是旁路：取不到、抛错都只是不带，订单照常上传，由服务端自己认子项。
      try {
        await applySetCodeIds(requestOrder, request, this.setCodes);
      } catch {
        // 已经带上的几行留着也没关系，每一行各管各的。
      }
    }
    let alreadySynced = false;
    try {
      const response = await this.transport.request<HbposEnvelope<OrderSyncResponse>>({ method: "POST", url: "/api/v1/orders/sync", data: request });
      if (response.status < 200 || response.status >= 300) throw new HbposApiError("Order sync HTTP failure.", { kind: "http", status: response.status });
      const body = unwrapHbposEnvelope(response.data);
      if (body.orderGuid !== orderGuid || body.accepted !== true || typeof body.alreadySynced !== "boolean") {
        return { kind: "rejected", failure: "business-rejection", code: "ORDER_SYNC_RESPONSE_INVALID" };
      }
      // disposition 为新增可选字段：出现时必须是合法枚举，旧 accepted/alreadySynced
      // 语义保持不变，缺省 disposition 的旧服务端响应仍被接受。
      const disposition = body.heldOrderDisposition;
      if (
        disposition !== undefined &&
        (typeof disposition !== "number" ||
          !Number.isInteger(disposition) ||
          disposition < 0 ||
          disposition > 3)
      ) {
        return { kind: "rejected", failure: "business-rejection", code: "ORDER_SYNC_RESPONSE_INVALID" };
      }
      alreadySynced = body.alreadySynced === true;
    } catch (error) {
      const failure = mapFailure(error);
      return failure.kind === "retry" ? failure : failure.kind === "blocked"
        ? { kind: "blocked", failure: "forbidden", code: failure.code }
        : { kind: "rejected", failure: "business-rejection", code: failure.code };
    }
    try {
      await this.postAccept?.afterOrderAccepted(orderGuid);
    } catch (error) {
      return mapPostAcceptFailure(error);
    }
    return { kind: "synced", alreadySynced };
  }
}

function safeProperties(payload: Readonly<Record<string, unknown>>): Record<string, string | null> | null {
  const result: Record<string, string | null> = {};
  for (const key of safeAuditPropertyKeys) {
    const value = payload[key];
    if (typeof value === "string" && value.length <= 256) result[key] = value;
    else if (typeof value === "number" && Number.isFinite(value)) result[key] = String(value);
    else if (typeof value === "boolean") result[key] = String(value);
  }
  return Object.keys(result).length === 0 ? null : result;
}

function auditOutcome(
  eventType: string,
  payload: Readonly<Record<string, unknown>>,
): AuditOutcome | null {
  const value = payload.outcome;
  if (value === undefined) return "Succeeded";
  // M16 礼券撤销账本保存的是不可变的本地事实；上传时才映射为后端审计枚举。
  if (payload.action === "payment-tender-remove") {
    const mapped = voucherTenderRemovalOutcome(value);
    if (mapped) return mapped;
  }
  // 收银机重启被购物车 / 付款 / 更新拦下时记 Skipped；服务端只对 SYSTEM_RESTART 放行这个值。
  if (eventType === "SYSTEM_RESTART" && value === "Skipped") return "Skipped";
  return value === "Succeeded" || value === "Failed" || value === "Denied"
    ? value
    : null;
}

function voucherTenderRemovalOutcome(value: unknown): AuditOutcome | null {
  if (value === "success") return "Succeeded";
  if (value === "blocked") return "Denied";
  // 主管授权作废被拦的撤券（不声称礼券已释放）：撤券动作本身已经完成。
  // 之前这里没有映射，voided-unreleased 会被判 AUDIT_OUTCOME_INVALID 永久拒收。
  if (value === "voided-unreleased") return "Succeeded";
  return null;
}

type AuditOutcome = "Succeeded" | "Failed" | "Denied" | "Skipped";

/**
 * 业务埋点可在本地 payload 里直接给出的后端字段（键名避开 payment / card / voucher 等敏感子串，
 * 否则本地审计仓储会拒绝写入）：
 * - reasonCode → ReasonCode；methodLabel → PaymentMethod；tenderAmountCents → PaymentAmount；
 * - safeMessage → SafeMessage（服务端仍会二次脱敏）。
 * 只在值合法时才带出；缺省时保持原上传形状（不出现这些字段）。
 */
function auditPayloadFields(
  payload: Readonly<Record<string, unknown>>,
): Partial<Pick<OperationAuditEventDto, "reasonCode" | "paymentMethod" | "paymentAmount" | "safeMessage">> {
  const fields: Partial<Pick<OperationAuditEventDto, "reasonCode" | "paymentMethod" | "paymentAmount" | "safeMessage">> = {};
  if (typeof payload.reasonCode === "string" && reasonCodePattern.test(payload.reasonCode)) {
    fields.reasonCode = payload.reasonCode;
  }
  if (typeof payload.methodLabel === "string" && methodLabelPattern.test(payload.methodLabel)) {
    fields.paymentMethod = payload.methodLabel;
  }
  if (typeof payload.tenderAmountCents === "number" && Number.isSafeInteger(payload.tenderAmountCents)) {
    fields.paymentAmount = money(payload.tenderAmountCents);
  }
  const safeMessage = boundedText(payload.safeMessage, maximumSafeMessageLength);
  if (safeMessage) fields.safeMessage = safeMessage;
  return fields;
}

function boundedText(value: unknown, maximumLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= maximumLength ? trimmed : null;
}

function integerCents(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

/**
 * 不在本机订单账本里的订单（分期等服务端订单）只能放在 payload.linkedOrderGuid；
 * 上传时作为 OrderGuid 带出，但不回查本地订单。
 */
function linkedOrderGuid(event: AuditEventDraft): string | null {
  if (event.orderGuid !== null) return null;
  const value = event.payload.linkedOrderGuid;
  return validUuid(typeof value === "string" ? value : null) ? (value as string) : null;
}

function mergeAuditProperties(
  base: Record<string, string | null> | null,
  extra: Readonly<Record<string, string>> | undefined,
): Record<string, string | null> | null {
  if (!extra) return base;
  // 推导出的属性只补缺，不覆盖本地 payload 里已有的白名单值。
  return { ...extra, ...(base ?? {}) };
}

/**
 * 主管结案 / 支付异常类本地事件上传时补齐的后端字段。
 * 这些事件在本地账本里只记录事实（finding、provider、实扣金额等），后端审计枚举、原因码和金额
 * 只在上传时按 WPF 同类事件的口径推导；本地 payload 保持不可变。
 */
type AuditUploadTranslation = Readonly<{
  outcome: AuditOutcome;
  /** 缺省（undefined）表示不改写 payload 已给出的原因码，也不新增该字段。 */
  reasonCode?: string | null;
  paymentMethod?: string | null;
  paymentAmount?: number | null;
  safeMessage?: string | null;
  properties?: Readonly<Record<string, string>> | undefined;
}>;

// 与 WPF CardPaymentRecoveryService / LocalCardPaymentAttemptRepository 的主管结案原因码一致。
const paymentRecoveryFindingReasonCodes: Readonly<Record<string, string>> = {
  paid: "SUPERVISOR_CONFIRMED_PAID",
  unpaid: "SUPERVISOR_CONFIRMED_NOT_PAID",
  uncertain: "SUPERVISOR_CONTINUE_WAITING",
};

// 本地 provider 标识映射为 WPF CardProcessorKind 名称，后台按同一口径筛选。
const cardProviderPaymentMethods: Readonly<Record<string, string>> = {
  "linkly-cloud": "Linkly",
  square: "Square",
  zeller: "Zeller",
};

function auditUploadTranslation(
  eventType: string,
  payload: Readonly<Record<string, unknown>>,
): AuditUploadTranslation | null {
  const finding = typeof payload.finding === "string" ? payload.finding : null;
  if (eventType === "PAYMENT_RECOVERY_MANUAL_FINDING") {
    // 恢复中心主管人工判定（已收款 / 未收款 / 仍未知）= WPF 的卡付款主管结案。
    return {
      outcome: "Succeeded",
      reasonCode: finding ? paymentRecoveryFindingReasonCodes[finding] ?? null : null,
      properties: finding ? { result: finding } : undefined,
    };
  }
  if (eventType === "PAYMENT_RECOVERY_REVERSAL_REQUIRED") {
    // 主管判未收款但终端实扣与订单金额不符：总部要据此对终端实扣款项冲正。
    // 沿用 WPF 孤儿批准会话的写法：Failed + 独立原因码，进入后端风险目录。
    const charged = payload.terminalChargedCents;
    const ordered = payload.orderAmountCents;
    const provider = typeof payload.provider === "string" ? payload.provider : null;
    const reference = typeof payload.transactionReference === "string" &&
      payload.transactionReference.length > 0 && payload.transactionReference.length <= 256
      ? payload.transactionReference
      : null;
    return {
      outcome: "Failed",
      reasonCode: "REVERSAL_REQUIRED",
      paymentMethod: provider ? cardProviderPaymentMethods[provider] ?? null : null,
      paymentAmount: Number.isSafeInteger(charged) ? money(charged as number) : null,
      safeMessage: Number.isSafeInteger(charged) && Number.isSafeInteger(ordered)
        ? `orderAmountCents=${String(ordered)} terminalChargedCents=${String(charged)}`
        : null,
      // financialReference 是服务端属性白名单键（WPF 主管结案同名字段），供总部定位终端交易。
      properties: reference ? { financialReference: reference } : undefined,
    };
  }
  if (
    eventType === "RETURN_REFUND_SUPERVISOR_NOT_REFUNDED" ||
    eventType === "RETURN_REFUND_SUPERVISOR_KEEP_WAITING"
  ) {
    // 上传为 CARD_REFUND_SUPERVISOR_RESOLUTION（见 normalizedOperationType），原因码与 WPF
    // CardRefundSupervisorResolutionCodes 一致；properties.action 仍保留 return-refund-supervisor-resolution。
    return {
      outcome: "Succeeded",
      reasonCode: eventType === "RETURN_REFUND_SUPERVISOR_NOT_REFUNDED"
        ? "SUPERVISOR_CONFIRMED_NOT_REFUNDED"
        : "SUPERVISOR_CONTINUE_WAITING",
      properties: finding ? { result: finding } : undefined,
    };
  }
  if (
    eventType === "INSTALLMENT_REPAYMENT_PAYMENT_METHOD_UNSUPPORTED" ||
    eventType === "INSTALLMENT_REPAYMENT_CLAIM_REVIEW"
  ) {
    // 本地 outcome 是 PaymentMethodUnsupported / RequiresReview，不是后端枚举；
    // 与 WPF 分期还款失败一致上传为 INSTALLMENT_REPAYMENT_COMPLETE + Failed。
    return {
      outcome: "Failed",
      reasonCode: eventType === "INSTALLMENT_REPAYMENT_PAYMENT_METHOD_UNSUPPORTED"
        ? "PAYMENT_METHOD_UNSUPPORTED"
        : "CLAIM_REVIEW_REQUIRED",
    };
  }
  if (eventType === "PAYMENT_ATTEMPT_RESULT") return paymentAttemptResultTranslation(payload);
  if (eventType === "MIXED_CASH_TENDER_APPENDED") {
    // 与 WPF 现金收款一致：PAYMENT_TENDER_ADD + SALE + Cash，金额取实际入账（不含找零）。
    const applied = integerCents(payload.appliedCents);
    const tendered = integerCents(payload.tenderedCents);
    const change = integerCents(payload.changeCents);
    return {
      outcome: "Succeeded",
      reasonCode: "SALE",
      paymentMethod: "Cash",
      paymentAmount: applied === null ? null : money(applied),
      safeMessage: tendered !== null && change !== null
        ? `tenderedCents=${String(tendered)} changeCents=${String(change)}`
        : null,
    };
  }
  if (eventType === "MIXED_CASH_TENDER_REVERSED") {
    const amount = integerCents(payload.amountCents);
    return {
      outcome: "Succeeded",
      reasonCode: "CASH_TENDER_REVERSED",
      paymentMethod: "Cash",
      paymentAmount: amount === null ? null : money(amount),
    };
  }
  if (eventType === "PAYMENT_TENDER_REMOVE" && payload.action === "payment-tender-remove") {
    // 礼券撤券：本地 outcome 是撤券账本事实（success / blocked / voided-unreleased）。
    const outcome = voucherTenderRemovalOutcome(payload.outcome);
    if (!outcome) return null;
    const amount = integerCents(payload.amountCents);
    const errorCode = boundedText(payload.blockedErrorCode ?? payload.errorCode, 128);
    return {
      outcome,
      reasonCode: payload.outcome === "blocked"
        ? "VOUCHER_RELEASE_BLOCKED"
        : payload.outcome === "voided-unreleased"
          ? "VOUCHER_VOIDED_UNRELEASED"
          : "VOUCHER_RELEASED",
      paymentMethod: "Voucher",
      // 撤掉一笔礼券 = 负向 tender，与本地抵消 tender 的符号一致。
      paymentAmount: amount === null ? null : money(-Math.abs(amount)),
      safeMessage: errorCode ? `errorCode=${errorCode}` : null,
    };
  }
  if (eventType === "PAYMENT_DRAFT_ABANDONED") {
    // 收银员放弃尚未发起任何付款的支付草稿 / 现金 tender 全部撤回后关闭草稿：都是取消这次收款。
    return {
      outcome: "Succeeded",
      reasonCode: payload.action === "payment-fully-reversed-draft-closed"
        ? "ALL_TENDERS_REVERSED"
        : "PAYMENT_DRAFT_ABANDONED",
    };
  }
  if (eventType === "PAYMENT_DRAFT_CANCELLED_CLOSED") {
    // 刷卡已取消且没有任何 tender，草稿随之关闭（收银员取消收款的终点）。
    return { outcome: "Succeeded", reasonCode: "CARD_CANCELLED_DRAFT_CLOSED" };
  }
  if (eventType === "PAYMENT_RECOVERY_PARKED" || eventType === "PAYMENT_RECOVERY_REPARKED") {
    // 结果未明的刷卡被移交恢复中心：这笔 tender 没有成交，按 WPF 口径记一次失败的收款。
    const provider = typeof payload.provider === "string" ? payload.provider : null;
    const amount = integerCents(payload.amountCents);
    return {
      outcome: "Failed",
      reasonCode: eventType === "PAYMENT_RECOVERY_PARKED" ? "RECOVERY_PARKED" : "RECOVERY_REPARKED",
      ...(provider ? { paymentMethod: provider === "voucher" ? "Voucher" : "Card" } : {}),
      ...(amount !== null ? { paymentAmount: money(amount) } : {}),
      ...(provider ? { properties: { mode: provider } } : {}),
    };
  }
  if (
    (eventType === "SALE_COMPLETE" || eventType === "RETURN_REFUND_COMPLETE") &&
    integerCents(payload.cashDueCents) !== null &&
    integerCents(payload.changeCents) !== null
  ) {
    // 快速现金结账只写一条完成审计（落单事务与小票都依赖「恰好一条」）；
    // 现金应收与找零随完成记录一起上传，不另造 PAYMENT_TENDER_ADD，
    // 以免 tender 排在成交之后，被后台「收款后删除」规则误当作未完成的收款。
    const cashDue = integerCents(payload.cashDueCents) as number;
    const change = integerCents(payload.changeCents) as number;
    return {
      outcome: "Succeeded",
      paymentMethod: "Cash",
      paymentAmount: money(cashDue),
      safeMessage: `cashDueCents=${String(cashDue)} changeCents=${String(change)}`,
    };
  }
  return null;
}

const paymentAttemptStates = new Set(["Approved", "Declined", "Cancelled", "Unknown"]);

/**
 * 卡 / 手动刷卡 / 礼券付款尝试的状态变化（本地事实：provider、operation、state、金额、错误码），
 * 上传为 WPF 同口径的 PAYMENT_TENDER_ADD：批准 = Succeeded，其余终态 = Failed + 原因码。
 */
function paymentAttemptResultTranslation(
  payload: Readonly<Record<string, unknown>>,
): AuditUploadTranslation {
  const state = typeof payload.state === "string" && paymentAttemptStates.has(payload.state)
    ? payload.state
    : null;
  const provider = typeof payload.provider === "string" ? payload.provider : null;
  const refund = payload.operation === "refund";
  const amount = integerCents(payload.amountCents);
  const responseCode = boundedText(payload.responseCode, 32);
  const errorCode = boundedText(payload.errorCode, 128);
  const message = [
    responseCode ? `responseCode=${responseCode}` : null,
    errorCode ? `errorCode=${errorCode}` : null,
  ].filter((part): part is string => part !== null).join(" ");
  return {
    outcome: state === "Approved" ? "Succeeded" : "Failed",
    reasonCode: paymentAttemptReasonCode(state, refund, provider),
    paymentMethod: provider === "voucher" ? "Voucher" : provider ? "Card" : null,
    paymentAmount: amount === null ? null : money(amount),
    safeMessage: message || null,
    properties: {
      ...(provider ? { mode: provider } : {}),
      ...(state ? { result: state } : {}),
    },
  };
}

function paymentAttemptReasonCode(
  state: string | null,
  refund: boolean,
  provider: string | null,
): string | null {
  const prefix = refund ? "REFUND_" : "";
  switch (state) {
    case "Approved":
      if (refund) return "REFUND";
      // 与 WPF 手动刷卡人工确认一致；其余渠道同 WPF 普通收款写 SALE。
      return provider === "manual-card" ? "MANUAL_CARD_CONFIRMED" : "SALE";
    case "Declined":
      return `${prefix}DECLINED`;
    case "Cancelled":
      return `${prefix}CANCELLED`;
    case "Unknown":
      return `${prefix}RESULT_UNKNOWN`;
    default:
      return null;
  }
}

function auditItems(order: LocalOrder): OperationAuditItemDto[] | AdapterFailure {
  const items: OperationAuditItemDto[] = [];
  for (const line of order.lines) {
    const lineQuantity = quantity(line.quantity);
    const unitPrice = money(line.unitPrice.cents);
    const actualAmount = money(line.actualAmount.cents);
    if (lineQuantity === null || unitPrice === null || actualAmount === null) return reject("AUDIT_ORDER_INVALID");
    items.push({ productCode: line.productCode, itemNumber: line.itemNumber, lookupCode: line.lookupCode, displayName: line.displayName, lineKind: line.kind, afterQuantity: lineQuantity, afterUnitPrice: unitPrice, afterActualAmount: actualAmount });
  }
  return items;
}

function auditPayloadItems(
  payload: Readonly<Record<string, unknown>>,
): OperationAuditItemDto[] | AdapterFailure | null {
  const source = payload.items;
  if (source === undefined || source === null) return null;
  if (!Array.isArray(source)) return reject("AUDIT_ITEMS_INVALID");

  const items: OperationAuditItemDto[] = [];
  for (const value of source) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return reject("AUDIT_ITEMS_INVALID");
    }
    const item = value as Readonly<Record<string, unknown>>;
    const beforeUnitPrice = moneyFromPayload(item, "beforeUnitPriceCents");
    const afterUnitPrice = moneyFromPayload(item, "afterUnitPriceCents");
    const unitPriceDelta = moneyFromPayload(item, "unitPriceDeltaCents");
    const beforeDiscount = moneyFromPayload(item, "beforeDiscountCents");
    const afterDiscount = moneyFromPayload(item, "afterDiscountCents");
    const discountDelta = moneyFromPayload(item, "discountDeltaCents");
    const beforeGross = moneyFromPayload(item, "beforeGrossCents");
    const afterGross = moneyFromPayload(item, "afterGrossCents");
    const grossDelta = moneyFromPayload(item, "grossDeltaCents");
    const beforeActual = moneyFromPayload(item, "beforeActualCents");
    const afterActual = moneyFromPayload(item, "afterActualCents");
    const actualDelta = moneyFromPayload(item, "actualDeltaCents");
    if (
      beforeUnitPrice === undefined || afterUnitPrice === undefined ||
      unitPriceDelta === undefined || beforeDiscount === undefined ||
      afterDiscount === undefined || discountDelta === undefined ||
      beforeGross === undefined || afterGross === undefined ||
      grossDelta === undefined || beforeActual === undefined ||
      afterActual === undefined || actualDelta === undefined
    ) {
      return reject("AUDIT_ITEMS_INVALID");
    }
    const beforeQuantity = quantityFromPayload(item, "beforeQuantity");
    const afterQuantity = quantityFromPayload(item, "afterQuantity");
    const quantityDelta = quantityFromPayload(item, "quantityDelta");
    if (
      beforeQuantity === undefined || afterQuantity === undefined ||
      quantityDelta === undefined
    ) {
      return reject("AUDIT_ITEMS_INVALID");
    }

    // 购物车审计没有订单快照可回查，只接受销售层已冻结的白名单字段，避免透传任意载荷。
    items.push({
      productCode: textFromPayload(item, "productCode"),
      itemNumber: textFromPayload(item, "itemNumber"),
      referenceCode: textFromPayload(item, "referenceCode"),
      lookupCode: textFromPayload(item, "lookupCode"),
      displayName: textFromPayload(item, "displayName"),
      lineKind: textFromPayload(item, "lineKind"),
      beforeQuantity,
      afterQuantity,
      quantityDelta,
      beforeUnitPrice,
      afterUnitPrice,
      unitPriceDelta,
      beforeDiscountAmount: beforeDiscount,
      afterDiscountAmount: afterDiscount,
      discountAmountDelta: discountDelta,
      beforeGrossAmount: beforeGross,
      afterGrossAmount: afterGross,
      grossAmountDelta: grossDelta,
      beforeActualAmount: beforeActual,
      afterActualAmount: afterActual,
      actualAmountDelta: actualDelta,
    });
  }
  return items;
}

function moneyFromPayload(
  payload: Readonly<Record<string, unknown>>,
  key: string,
): number | null | undefined {
  const value = payload[key];
  if (value === undefined || value === null) return null;
  return typeof value === "number" ? money(value) ?? undefined : undefined;
}

function quantityFromPayload(
  payload: Readonly<Record<string, unknown>>,
  key: string,
): number | null | undefined {
  const value = payload[key];
  if (value === undefined || value === null) return null;
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function textFromPayload(
  payload: Readonly<Record<string, unknown>>,
  key: string,
): string | null {
  const value = payload[key];
  return typeof value === "string" ? value : null;
}

function auditCartAmounts(
  payload: Readonly<Record<string, unknown>>,
): Pick<
  OperationAuditEventDto,
  "beforeGross" | "afterGross" | "beforeDiscount" | "afterDiscount" |
  "beforeActual" | "afterActual" | "amountDelta"
> | AdapterFailure {
  const mappings = [
    ["beforeSubtotalCents", "beforeGross"],
    ["afterSubtotalCents", "afterGross"],
    ["beforeDiscountCents", "beforeDiscount"],
    ["afterDiscountCents", "afterDiscount"],
    ["beforeActualCents", "beforeActual"],
    ["afterActualCents", "afterActual"],
    ["amountDeltaCents", "amountDelta"],
  ] as const;
  const result: Partial<OperationAuditEventDto> = {};
  for (const [sourceKey, targetKey] of mappings) {
    if (!(sourceKey in payload)) continue;
    const value = moneyFromPayload(payload, sourceKey);
    if (value === undefined) return reject("AUDIT_AMOUNT_INVALID");
    result[targetKey] = value;
  }
  return result;
}

export class HbposAuditBatchAdapter implements AuditBatchUploadPort {
  public constructor(
    private readonly transport: HbposTransport,
    private readonly orders: OrderRepositoryPort,
    private readonly metadata: HbposAuditMetadata,
  ) {}

  public async upload(events: readonly AuditEventDraft[]): Promise<AuditUploadResult> {
    if (events.length === 0 || events.length > 8) return { kind: "rejected", code: "AUDIT_BATCH_SIZE_INVALID" };
    const mapped: OperationAuditEventDto[] = [];
    const mappedEventIds: string[] = [];
    const rejected: { eventId: string; code: string }[] = [];
    for (const event of events) {
      const item = await this.mapEvent(event);
      if ("kind" in item) {
        // 一条遗留或损坏审计不能阻塞同一设备后续的可上传员工操作。
        rejected.push({ eventId: event.eventId, code: item.code ?? "AUDIT_MAPPING_FAILED" });
        continue;
      }
      // 后端 EventId 是 Guid，wire 与回执都会 canonical 为小写；本地主键仍另行保留原值。
      mapped.push({ ...item, eventId: event.eventId.toLowerCase() });
      mappedEventIds.push(event.eventId);
    }
    if (!mapped.length) {
      return { kind: "acknowledged", uploadedEventIds: [], rejected };
    }
    const requestEvents: OperationAuditEventDto[] = [];
    const requestEventIds: string[] = [];
    for (let index = 0; index < mapped.length; index += 1) {
      const candidate = [...requestEvents, mapped[index]!];
      if (auditRequestSize(candidate) <= maximumAuditRequestBytes) {
        requestEvents.push(mapped[index]!);
        requestEventIds.push(mappedEventIds[index]!);
        continue;
      }
      if (!requestEvents.length) {
        // 单条记录本身超过网关上限，隔离它后让下一轮处理后续事件。
        rejected.push({ eventId: mappedEventIds[index]!, code: "AUDIT_REQUEST_TOO_LARGE" });
      }
      // 保持 FIFO：不跨过未发送事件，避免新操作先于旧操作抵达服务端。
      break;
    }
    if (!requestEvents.length) {
      return { kind: "acknowledged", uploadedEventIds: [], rejected };
    }
    try {
      // 员工审计端点直接返回 OperationAuditBatchResultDto；订单接口才使用 HbposEnvelope。
      const response = await this.transport.request<OperationAuditBatchResultDto>({ method: "POST", url: "/api/v1/operation-audits/batch", data: { events: requestEvents } satisfies OperationAuditBatchRequestDto });
      if (response.status < 200 || response.status >= 300) throw new HbposApiError("Audit upload HTTP failure.", { kind: "http", status: response.status });
      const body = response.data;
      const statuses = new Map(
        (body.results ?? []).flatMap((result) =>
          typeof result.eventId === "string"
            ? [[result.eventId.toLowerCase(), result] as const]
            : [],
        ),
      );
      const uploadedEventIds: string[] = [];
      const retryEventIds: string[] = [];
      for (const eventId of requestEventIds) {
        const result = statuses.get(eventId.toLowerCase());
        const status = result?.status?.toLowerCase();
        if (!result || (status !== "accepted" && status !== "duplicate" && status !== "rejected")) {
          retryEventIds.push(eventId);
          continue;
        }
        if (status === "rejected") {
          rejected.push({
            eventId,
            code: result?.errorCode ?? "AUDIT_REJECTED",
          });
          continue;
        }
        uploadedEventIds.push(eventId);
      }
      // 容量截断后的事件仍在本地 pending；只能确认实际发送并收到终态的前缀。
      return rejected.length > 0 || retryEventIds.length > 0 || requestEventIds.length !== mappedEventIds.length
        ? {
            kind: "acknowledged",
            uploadedEventIds,
            rejected,
            ...(retryEventIds.length ? { retryEventIds } : {}),
          }
        : { kind: "uploaded" };
    } catch (error) {
      return mapFailure(error);
    }
  }

  private async mapEvent(event: AuditEventDraft): Promise<OperationAuditEventDto | AdapterFailure> {
    if (!validUuid(event.eventId) || !validUuid(event.correlationId)) return reject("AUDIT_EVENT_INVALID");
    const auditScope = auditScopeFromEvent(event);
    if (!auditScope) return reject("AUDIT_SCOPE_UNPROVEN");
    const translation = auditUploadTranslation(event.eventType, event.payload);
    const outcome = translation?.outcome ?? auditOutcome(event.eventType, event.payload);
    if (outcome === null) return reject("AUDIT_OUTCOME_INVALID");
    const payloadActor = auditActorSnapshotFromPayload(event.payload);
    let identity = {
      // scope 在事实入库时冻结；设备重注册后绝不能回退当前 metadata 或订单重算。
      storeCode: auditScope.storeCode,
      deviceCode: auditScope.deviceCode,
      // 非订单操作在发生时把 actor 写入 payload；上传时不得改用当前登录者。
      cashierId: payloadActor?.cashierId ?? null,
      cashierName: payloadActor?.cashierName ?? null,
      userGuid: payloadActor?.userGuid ?? null,
      order: null as LocalOrder | null,
    };
    if (event.orderGuid !== null) {
      if (!validUuid(event.orderGuid)) return reject("AUDIT_ORDER_REFERENCE_INVALID");
      const order = await this.orders.getByGuid(event.orderGuid);
      if (!order || order.orderGuid !== event.orderGuid) return reject("AUDIT_ORDER_NOT_FOUND");
      // 新事件的完整 payload 快照优先；遗留事件才整套回退至订单身份，禁止逐字段混搭。
      const actor = payloadActor ?? {
        cashierId: order.cashierId,
        cashierName: order.cashierName,
        // LocalOrder 未持久化 userGuid，遗留订单绝不猜测或回填当前会话。
        userGuid: null,
      };
      identity = {
        storeCode: auditScope.storeCode,
        deviceCode: auditScope.deviceCode,
        cashierId: actor.cashierId,
        cashierName: actor.cashierName,
        userGuid: actor.userGuid,
        order,
      };
    }
    const operationType = normalizedOperationType(event.eventType, identity.order);
    if (isAdapterFailure(operationType)) return operationType;
    const cartAmounts = auditCartAmounts(event.payload);
    if ("kind" in cartAmounts) return cartAmounts;
    const items = identity.order ? auditItems(identity.order) : auditPayloadItems(event.payload);
    if (items && "kind" in items) return items;
    return {
      eventId: event.eventId, schemaVersion: 1, occurredAtUtc: event.occurredAtIso,
      operationType, outcome, cashierId: identity.cashierId, userGuid: identity.userGuid, cashierName: identity.cashierName,
      isOfflineCached: event.payload.isOfflineCached === true,
      isEmergencyOverride: event.payload.isEmergencyOverride === true,
      storeCode: identity.storeCode, deviceCode: identity.deviceCode,
      appVersion: this.metadata.appVersion, instanceId: this.metadata.instanceId,
      orderGuid: event.orderGuid ?? linkedOrderGuid(event),
      // 服务端 Items 是非可空 List（nullable 上下文下隐式必填），发 null 会让整批 400；
      // 非订单且无明细的事件（如 CASHIER_LOGIN）必须发空数组。
      correlationId: event.correlationId, currencyCode: "AUD",
      properties: mergeAuditProperties(safeProperties(event.payload), translation?.properties),
      items: items ?? [],
      ...cartAmounts,
      // 业务埋点在 payload 里直接给出的原因码 / 付款方式 / 金额 / 排障信息；未给出时保持原上传形状。
      ...auditPayloadFields(event.payload),
      // 主管结案 / 支付类本地事实在上传时推导的字段，优先于 payload 直给的同名字段。
      ...(translation
        ? {
          ...(translation.reasonCode !== undefined ? { reasonCode: translation.reasonCode } : {}),
          ...(translation.paymentMethod !== undefined ? { paymentMethod: translation.paymentMethod } : {}),
          ...(translation.paymentAmount !== undefined ? { paymentAmount: translation.paymentAmount } : {}),
          ...(translation.safeMessage !== undefined ? { safeMessage: translation.safeMessage } : {}),
        }
        : {}),
    };
  }
}

function auditScopeFromEvent(event: AuditEventDraft): AuditScope | null {
  if (!event.auditScope) return null;
  try {
    return freezeAuditScope(event.auditScope);
  } catch {
    return null;
  }
}

function normalizedOperationType(
  eventType: string,
  order: LocalOrder | null,
): string | AdapterFailure {
  if (eventType === "DAILY_CLOSE_MIGRATED") {
    // 本地迁移诊断，后端操作审计没有等价业务语义；隔离而不阻塞队头。
    return reject("AUDIT_LOCAL_DIAGNOSTIC");
  }
  if (
    eventType === "PAYMENT_RECOVERY_MANUAL_FINDING" ||
    eventType === "PAYMENT_RECOVERY_REVERSAL_REQUIRED"
  ) {
    return "CARD_PAYMENT_SUPERVISOR_RESOLUTION";
  }
  if (
    eventType === "RETURN_REFUND_SUPERVISOR_NOT_REFUNDED" ||
    eventType === "RETURN_REFUND_SUPERVISOR_KEEP_WAITING"
  ) {
    // 服务端早已有退款版主管结案类型（WPF Linkly / Square / Zeller 退款恢复在用），与卡付款结案分开统计。
    return "CARD_REFUND_SUPERVISOR_RESOLUTION";
  }
  if (
    eventType === "PAYMENT_ATTEMPT_RESULT" ||
    // 移交 / 再次移交恢复中心：这笔刷卡没有成交，记一次失败的收款（原因码 RECOVERY_PARKED / REPARKED）。
    eventType === "PAYMENT_RECOVERY_PARKED" ||
    eventType === "PAYMENT_RECOVERY_REPARKED"
  ) {
    return "PAYMENT_TENDER_ADD";
  }
  if (
    eventType === "INSTALLMENT_REPAYMENT_PAYMENT_METHOD_UNSUPPORTED" ||
    eventType === "INSTALLMENT_REPAYMENT_CLAIM_REVIEW"
  ) {
    return "INSTALLMENT_REPAYMENT_COMPLETE";
  }
  if (eventType === "MIXED_CASH_TENDER_APPENDED") return "PAYMENT_TENDER_ADD";
  if (eventType === "MIXED_CASH_TENDER_REVERSED") return "PAYMENT_TENDER_REMOVE";
  if (
    eventType === "PAYMENT_DRAFT_CANCELLED_CLOSED" ||
    // 放弃支付草稿 / 现金 tender 全部撤回后关闭草稿：都是取消这次收款。
    eventType === "PAYMENT_DRAFT_ABANDONED"
  ) {
    return "PAYMENT_CANCEL";
  }
  if (eventType === "RETURN_ORDER_COMPLETED") return "RETURN_REFUND_COMPLETE";
  if (
    eventType === "PAYMENT_MIXED_CASH_COMPLETE" ||
    eventType === "PAYMENT_APPROVED_COMPLETE" ||
    // 恢复中心主管人工核实已收款后补完成订单（manual-card-verification），即该单的成交。
    eventType === "PAYMENT_COMPLETE"
  ) {
    if (!order) return reject("AUDIT_ORDER_REFERENCE_REQUIRED");
    return isRefundOrder(order) ? "RETURN_REFUND_COMPLETE" : "SALE_COMPLETE";
  }
  return operationTypes.has(eventType) ? eventType : reject("AUDIT_EVENT_INVALID");
}

function isAdapterFailure(value: string | AdapterFailure): value is AdapterFailure {
  return typeof value === "object" && value !== null && "kind" in value;
}

function isRefundOrder(order: LocalOrder): boolean {
  if (order.total.cents < 0 || order.actualAmount.cents < 0) return true;
  // 历史订单可能混入退货行；净额仍为正的混合单是销售完成，不能误记为整单退款。
  const validLines = order.lines.filter(
    (line) => line.kind === "sale" || line.kind === "return",
  );
  return validLines.length > 0 && validLines.every((line) => line.kind === "return");
}

function auditRequestSize(events: readonly OperationAuditEventDto[]): number {
  return new TextEncoder().encode(JSON.stringify({ events })).byteLength;
}
