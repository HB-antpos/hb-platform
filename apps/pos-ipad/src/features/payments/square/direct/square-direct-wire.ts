import type { HbposTransportRequest } from "@/core/api";
import type { components } from "@hb/pos-api-client/openapi";

/**
 * 直连 Square 的请求和响应格式。这里只有纯函数，不联网、不碰令牌。
 *
 * 创建结账的请求体必须和 POS API（SquareTerminalBackendService.ResolveCheckoutRequest +
 * HttpSquareTerminalRestClient.CreateCheckoutAsync）逐字段相同，包括值为 null 的字段：
 * 直连没成功时会用同一个幂等键改走 POS API，Square 只认「同键同内容」，差一个字段就会报错，
 * 这笔付款就变成「结果未知」。两边共用 test-fixtures/square-direct/vectors.json 做测试。
 */

export type SquareEnvironmentName = "Production" | "Sandbox";

type SquareCreateCheckoutRequest = components["schemas"]["SquareCreateCheckoutRequest"];
type SquareCheckoutStatusResponse = components["schemas"]["SquareCheckoutStatusResponse"];
type SquarePaymentStatusDto = components["schemas"]["SquarePaymentStatusDto"];
type SquareMoneyDto = components["schemas"]["SquareMoneyDto"];
type SquareRefundRequest = components["schemas"]["SquareRefundRequest"];
type SquareRefundResponse = components["schemas"]["SquareRefundResponse"];

/** 与 POS API、WPF 的默认接口版本一致。 */
export const SQUARE_API_VERSION = "2026-01-22";

const SQUARE_API_BASE_URLS: Readonly<Record<SquareEnvironmentName, string>> = Object.freeze({
  Production: "https://connect.squareup.com/v2/",
  Sandbox: "https://connect.squareupsandbox.com/v2/",
});

/** 沙盒里「刷卡成功」的官方测试终端号；普通终端号在沙盒里都换成它。 */
const SANDBOX_CREDIT_CARD_SUCCESS = "9fa747a2-25ff-48ee-b078-04381f7c828f";

/** 与 SquareSandboxTerminalDeviceIds.CheckoutDevices 相同的官方测试终端号。 */
const SANDBOX_CHECKOUT_DEVICE_IDS: readonly string[] = [
  SANDBOX_CREDIT_CARD_SUCCESS,
  "22cd266c-6246-4c06-9983-67f0c26346b0",
  "4mp4e78c-88ed-4d55-a269-8008dfe14e9",
  "388b5a08-a77c-48ef-ad2a-4a790e6f2789",
  "2b0b734b-b187-47f0-9d6f-288745210bdb",
  "19a01fbd-3dcd-4d9f-a499-a641684af745",
  "819f8d79-961e-4097-8f70-ef70b3e7db28",
  "cae0ee02-f83b-11ec-b939-0242ac120002",
  "841100b9-ee60-4537-9bcf-e30b2ba5e215",
  "0a956d49-619a-4530-8e5e-8eac603ffc5e",
  "da40d603-c2ea-4a65-8cfd-f42e36dab0c7",
];

/** 能直连的五种收款请求。退款另算，见 {@link parseSquareDirectRefund}；其他请求一律照旧走 POS API。 */
export type SquareDirectRoute =
  | Readonly<{
      kind: "create";
      environment: SquareEnvironmentName;
      request: SquareCreateCheckoutRequest;
    }>
  | Readonly<{
      kind: "get-checkout" | "cancel" | "dismiss";
      environment: SquareEnvironmentName;
      checkoutId: string;
    }>
  | Readonly<{
      kind: "get-payment";
      environment: SquareEnvironmentName;
      paymentId: string;
    }>;

/** 发起退款。先走 POS API，连不上才直连，和收款相反。 */
export type SquareDirectRefundRoute = Readonly<{
  kind: "refund";
  environment: SquareEnvironmentName;
  paymentId: string;
  amountMoney: Readonly<{ amount: number; currency: string }>;
  request: SquareRefundRequest;
}>;

/** 断线退款前直接向 Square 核对某一笔退款；平板没有对应的 POS API 请求。 */
export type SquareDirectRefundQuery = Readonly<{
  kind: "get-refund";
  environment: SquareEnvironmentName;
  refundId: string;
}>;

export type SquareDirectCall = SquareDirectRoute | SquareDirectRefundRoute | SquareDirectRefundQuery;

export type SquareDirectHttpRequest = Readonly<{
  method: "GET" | "POST";
  url: string;
  /** 已序列化的 JSON；GET 为 null。 */
  body: string | null;
}>;

const CHECKOUTS_PATH = "/api/v1/square/checkouts";
const REFUNDS_PATH = "/api/v1/square/refunds";
const CHECKOUT_ROUTE = /^\/api\/v1\/square\/checkouts\/([^/?#]+)(?:\/(cancel|dismiss))?$/u;
const PAYMENT_ROUTE = /^\/api\/v1\/square\/payments\/([^/?#]+)$/u;

/** 从发往 POS API 的请求里认出能直连的收款请求；认不出返回 null，由调用方原样交给 POS API。 */
export function parseSquareDirectRoute(
  request: HbposTransportRequest,
): SquareDirectRoute | null {
  if (request.method === "POST" && request.url === CHECKOUTS_PATH) {
    const create = record(request.data) as SquareCreateCheckoutRequest | null;
    const environment = squareEnvironmentName(create?.environment);
    return create && environment ? { kind: "create", environment, request: create } : null;
  }
  const payment = PAYMENT_ROUTE.exec(request.url);
  if (payment) {
    const environment = squareEnvironmentName(request.params?.environment);
    const paymentId = decodeSegment(payment[1]);
    return request.method === "GET" && environment && paymentId
      ? { kind: "get-payment", environment, paymentId }
      : null;
  }
  const checkout = CHECKOUT_ROUTE.exec(request.url);
  if (!checkout) return null;
  const checkoutId = decodeSegment(checkout[1]);
  const action = checkout[2];
  if (!checkoutId) return null;
  if (request.method === "GET" && action === undefined) {
    const environment = squareEnvironmentName(request.params?.environment);
    return environment ? { kind: "get-checkout", environment, checkoutId } : null;
  }
  if (request.method === "POST" && (action === "cancel" || action === "dismiss")) {
    const environment = squareEnvironmentName(record(request.data)?.environment);
    return environment ? { kind: action, environment, checkoutId } : null;
  }
  return null;
}

/** 认出发起退款的请求。缺付款号、金额不是正整数的返回 null，原样交给 POS API。 */
export function parseSquareDirectRefund(
  request: HbposTransportRequest,
): SquareDirectRefundRoute | null {
  if (request.method !== "POST" || request.url !== REFUNDS_PATH) return null;
  const refund = record(request.data) as SquareRefundRequest | null;
  const environment = squareEnvironmentName(refund?.environment);
  const { amountMoney } = optionalMoney("amountMoney", refund?.amountMoney);
  return refund && environment && refund.paymentId && refund.idempotencyKey && (amountMoney?.amount ?? 0) > 0
    ? {
        kind: "refund",
        environment,
        paymentId: refund.paymentId,
        amountMoney: { amount: amountMoney!.amount!, currency: amountMoney!.currency ?? "" },
        request: refund,
      }
    : null;
}

export function buildSquareDirectRequest(route: SquareDirectCall): SquareDirectHttpRequest {
  const base = SQUARE_API_BASE_URLS[route.environment];
  switch (route.kind) {
    case "create":
      return {
        method: "POST",
        url: `${base}terminals/checkouts`,
        body: JSON.stringify(createCheckoutBody(route.environment, route.request)),
      };
    case "get-payment":
      return {
        method: "GET",
        url: `${base}payments/${encodeURIComponent(route.paymentId)}`,
        body: null,
      };
    case "get-checkout":
      return {
        method: "GET",
        url: `${base}terminals/checkouts/${encodeURIComponent(route.checkoutId)}`,
        body: null,
      };
    case "cancel":
    case "dismiss":
      return {
        method: "POST",
        url: `${base}terminals/checkouts/${encodeURIComponent(route.checkoutId)}/${route.kind}`,
        body: "{}",
      };
    case "refund":
      return { method: "POST", url: `${base}refunds`, body: JSON.stringify(refundBody(route.request)) };
    case "get-refund":
      return {
        method: "GET",
        url: `${base}refunds/${encodeURIComponent(route.refundId)}`,
        body: null,
      };
  }
}

function createCheckoutBody(
  environment: SquareEnvironmentName,
  request: SquareCreateCheckoutRequest,
): unknown {
  return {
    idempotency_key: request.idempotencyKey ?? null,
    checkout: {
      amount_money: {
        amount: request.amountMoney?.amount ?? null,
        currency: request.amountMoney?.currency ?? null,
      },
      device_options: {
        device_id: checkoutDeviceId(environment, request.deviceId ?? null),
        // 付款完成后跳过终端的收据屏，否则终端停在收据选项，挡住下一笔收款。
        skip_receipt_screen: true,
      },
      location_id: request.locationId ?? null,
      // 没有值也要发 null：POS API 就是这样发的，省略字段会变成「同键不同内容」。
      reference_id: request.referenceId ?? null,
      note: request.note ?? null,
      order_id: request.orderId ?? null,
    },
  };
}

/** 与 HttpSquareTerminalRestClient.CreateRefundAsync 逐字段相同。平板不填原因，也要发 null，不能省略。 */
function refundBody(request: SquareRefundRequest): unknown {
  return {
    idempotency_key: request.idempotencyKey ?? null,
    payment_id: request.paymentId ?? null,
    amount_money: {
      amount: request.amountMoney?.amount ?? null,
      currency: request.amountMoney?.currency ?? null,
    },
    reason: request.reason ?? null,
  };
}

/** 沙盒终端号改写，规则同 POS API：只是大小写不同的官方终端号原样发送。 */
function checkoutDeviceId(
  environment: SquareEnvironmentName,
  deviceId: string | null,
): string | null {
  if (environment !== "Sandbox") return deviceId;
  const trimmed = deviceId?.trim() ?? "";
  const normalized = (
    trimmed.toLowerCase().startsWith("device:") ? trimmed.slice("device:".length) : trimmed
  ).toLowerCase();
  const resolved =
    SANDBOX_CHECKOUT_DEVICE_IDS.find((id) => id.toLowerCase() === normalized) ??
    SANDBOX_CREDIT_CARD_SUCCESS;
  return deviceId !== null && deviceId.toLowerCase() === resolved.toLowerCase()
    ? deviceId
    : resolved;
}

/** Square 结账响应 → 和 POS API 相同的结果。读不出结账号返回 null，调用方不能当成功处理。 */
export function mapSquareCheckoutResponse(
  environment: SquareEnvironmentName,
  body: unknown,
): SquareCheckoutStatusResponse | null {
  const checkout = record(record(body)?.checkout);
  const checkoutId = text(checkout?.id);
  if (!checkout || !checkoutId?.trim()) return null;
  return {
    checkoutId,
    environment,
    status: text(checkout.status),
    // 设备号在 device_options 里；顶层 device_id 只作为旧响应兜底。
    deviceId: text(record(checkout.device_options)?.device_id) ?? text(checkout.device_id),
    locationId: text(checkout.location_id),
    ...optionalMoney("amountMoney", checkout.amount_money),
    paymentIds: textList(checkout.payment_ids),
    cancelReason: text(checkout.cancel_reason),
    updatedAt: instant(checkout.updated_at),
  };
}

/** Square 付款响应 → 和 POS API 相同的结果。只带出卡号后四位，不带 BIN、有效期和指纹。 */
export function mapSquarePaymentResponse(body: unknown): SquarePaymentStatusDto | null {
  const payment = record(record(body)?.payment);
  const paymentId = text(payment?.id);
  if (!payment || !paymentId?.trim()) return null;
  const cardDetails = record(payment.card_details);
  const card = record(cardDetails?.card);
  return {
    paymentId,
    status: text(payment.status),
    ...optionalMoney("approvedMoney", payment.approved_money),
    ...optionalMoney("totalMoney", payment.total_money),
    updatedAt: instant(payment.updated_at),
    cardBrand: trimmedText(card?.card_brand),
    maskedCardNumber: maskedCardNumber(card?.last_4),
    authCode: trimmedText(cardDetails?.auth_result_code),
    refundIds: textList(payment.refund_ids),
  };
}

/** Square 退款响应 → 和 POS API 相同的结果。读不出退款号返回 null，调用方不能当成功处理。 */
export function mapSquareRefundResponse(
  environment: SquareEnvironmentName,
  body: unknown,
): SquareRefundResponse | null {
  const refund = record(record(body)?.refund);
  const refundId = text(refund?.id);
  if (!refund || !refundId?.trim()) return null;
  return {
    refundId,
    environment,
    status: text(refund.status),
    paymentId: text(refund.payment_id),
    ...optionalMoney("amountMoney", refund.amount_money),
    updatedAt: instant(refund.updated_at),
    createdAt: instant(refund.created_at),
  };
}

/** 断线退款前要核对的付款信息，POS API 的付款结果里没有这几项。 */
export type SquareRefundablePayment = Readonly<{
  paymentId: string;
  status: string;
  currency: string;
  totalCents: number;
  /** 付款上写的已退金额。官方没写包不包括处理中的退款，所以还要逐笔查 refundIds。 */
  refundedCents: number;
  refundIds: readonly string[];
  /** 这笔付款必须让顾客刷原卡才能退，按付款号退不了。 */
  requiresCard: boolean;
}>;

export function mapSquareRefundablePayment(body: unknown): SquareRefundablePayment | null {
  const payment = record(record(body)?.payment);
  const paymentId = text(payment?.id);
  const { total } = optionalMoney("total", payment?.total_money);
  const refunded = payment?.refunded_money;
  const { money } = optionalMoney("money", refunded);
  // 已退金额没有这一项是 0；有却读不懂就当作核对失败，不能当 0。
  if (!payment || !paymentId?.trim() || !total?.amount || (refunded != null && !money)) return null;
  return {
    paymentId,
    status: (text(payment.status) ?? "").toUpperCase(),
    currency: (total.currency ?? "").toUpperCase(),
    totalCents: total.amount,
    refundedCents: money?.amount ?? 0,
    refundIds: textList(payment.refund_ids),
    requiresCard: record(payment.card_details)?.refund_requires_card_presence === true,
  };
}

export function squareEnvironmentName(value: unknown): SquareEnvironmentName | null {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (normalized === "production") return "Production";
  if (normalized === "sandbox") return "Sandbox";
  return null;
}

/** 引用号最长 40 字（Square 上限），付款记录号至少留这么多位，免得不同付款撞号。 */
export const SQUARE_REFERENCE_MAX_LENGTH = 40;
const SQUARE_REFERENCE_MIN_ATTEMPT_LENGTH = 12;

/**
 * 直连用的引用号：「设备号-付款记录号前若干位」，总长不超过 40 字。
 *
 * 服务端登记归属时要求引用号以「设备号-」开头、备注含门店号（SquareDirectService.OriginMatches）。
 * 备注里带着引用号，设备号又含门店号，所以两条都能通过。
 * 设备号太长、不含门店号或含特殊字符的老设备返回 null：这笔按旧格式发，只走 POS API。
 */
export function createSquareDirectReference(input: Readonly<{
  storeCode: string;
  deviceCode: string;
  attemptId: string;
}>): string | null {
  const storeCode = input.storeCode.trim();
  const deviceCode = input.deviceCode.trim();
  const attempt = input.attemptId.replace(/[^A-Za-z0-9]/gu, "");
  const available = SQUARE_REFERENCE_MAX_LENGTH - deviceCode.length - 1;
  if (
    !storeCode ||
    !/^[A-Za-z0-9_-]+$/u.test(deviceCode) ||
    !deviceCode.toLowerCase().includes(storeCode.toLowerCase()) ||
    available < SQUARE_REFERENCE_MIN_ATTEMPT_LENGTH ||
    attempt.length < SQUARE_REFERENCE_MIN_ATTEMPT_LENGTH
  ) {
    return null;
  }
  return `${deviceCode}-${attempt.slice(0, available)}`;
}

function optionalMoney<K extends string>(
  key: K,
  value: unknown,
): Partial<Record<K, SquareMoneyDto>> {
  const money = record(value);
  if (!money || typeof money.amount !== "number" || !Number.isSafeInteger(money.amount)) return {};
  return { [key]: { amount: money.amount, currency: text(money.currency) ?? "" } } as Record<
    K,
    SquareMoneyDto
  >;
}

function maskedCardNumber(value: unknown): string | null {
  const digits = (text(value) ?? "").replace(/\D/gu, "");
  return digits ? `****${digits.slice(-4)}` : null;
}

function instant(value: unknown): string | null {
  const milliseconds = Date.parse(text(value) ?? "");
  return Number.isFinite(milliseconds) ? new Date(milliseconds).toISOString() : null;
}

function textList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : [];
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function trimmedText(value: unknown): string | null {
  return text(value)?.trim() || null;
}

function record(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;
}

function decodeSegment(value: string | undefined): string | null {
  try {
    return decodeURIComponent(value ?? "").trim() || null;
  } catch {
    return null;
  }
}
