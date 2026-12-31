import { isHbposApiEnvelope } from "@hb/pos-api-client/transport-contracts";

import { normalizePhone } from "./balloon-booking-form";
import { isSupportedTimeZone } from "./balloon-booking-time";
import {
  type BalloonBooking,
  type BalloonBookingCancelReason,
  type BalloonBookingCashier,
  type BalloonBookingItem,
  type BalloonBookingStatus,
} from "./balloon-booking-types";

import {
  HbposApiError,
  unwrapHbposEnvelope,
  type HbposEnvelope,
  type HbposTransport,
} from "@/core/api/hbpos-api";

/**
 * 充气预定的收银接口。字段定义以
 * apps/pos-wpf/src/Hbpos.Contracts/BalloonBookings/BalloonBookingContracts.cs 为准，JSON 是 camelCase。
 * 接口只认设备凭据（由 transport 统一带上），没人登录时也能补传。
 */
const BALLOON_BOOKINGS_PATH = "/api/v1/stores/current/balloon-bookings";

/** 这三种状态码带着服务端的业务结论（409 里还有最新的那条），正文要读出来而不是当网络错误。 */
const BUSINESS_STATUSES = [400, 404, 409] as const;

export type BalloonBookingCreateInput = Readonly<{
  bookingGuid: string;
  orderGuid: string;
  orderNo: string;
  pickupAtMs: number;
  customerName: string;
  customerPhone: string;
  note: string | null;
  items: readonly BalloonBookingItem[];
  orderTotalCents: number | null;
  /** 店员点「确认」的时间：断网先存本机，补传时「至少 30 分钟后」要按这一刻算。 */
  registeredAtMs: number;
  cashier: BalloonBookingCashier;
}>;

/** revision 是手里最后一次由服务器确认过的版本号；actionGuid 每次点击生成一个，重发时不变。 */
export type BalloonBookingActionInput = Readonly<{
  bookingGuid: string;
  actionGuid: string;
  revision: number;
  cashier: BalloonBookingCashier | null;
}>;

export type BalloonBookingFailure =
  /** 别的收银机先处理了：booking 是最新状态。 */
  | "conflict"
  /** 这张订单已经有一个没取消的预定：booking 是那一个。 */
  | "order-already-booked"
  | "not-found"
  | "pickup-time-invalid"
  | "snooze-time-invalid"
  | "invalid";

/** 服务器给出了结论。没有结论（断网、超时、5xx、限流、凭据失效）时接口直接抛错，由调用方稍后重试。 */
export type BalloonBookingApiResult =
  | Readonly<{ ok: true; booking: BalloonBooking }>
  | Readonly<{
      ok: false;
      failure: BalloonBookingFailure;
      booking: BalloonBooking | null;
      message: string;
    }>;

export type BalloonBookingSearchInput = Readonly<{
  status: BalloonBookingStatus | null;
  pickupFromMs?: number;
  pickupToMs?: number;
  keyword?: string;
  orderGuid?: string;
  limit?: number;
}>;

export type BalloonBookingSearchResult = Readonly<{
  bookings: readonly BalloonBooking[];
  hasMore: boolean;
  serverTimeMs: number | null;
}>;

export type BalloonInflationItemSync = Readonly<{
  changed: boolean;
  hash: string;
  productCodes: readonly string[] | null;
  /** 本店时区：每次都带，不受「没变」影响；旧服务端没有这一项时为 null。 */
  timeZoneId: string | null;
}>;

export interface BalloonBookingApiPort {
  create(input: BalloonBookingCreateInput): Promise<BalloonBookingApiResult>;
  complete(input: BalloonBookingActionInput): Promise<BalloonBookingApiResult>;
  reopen(input: BalloonBookingActionInput): Promise<BalloonBookingApiResult>;
  snooze(
    input: BalloonBookingActionInput & Readonly<{ snoozedUntilMs: number }>,
  ): Promise<BalloonBookingApiResult>;
  reschedule(
    input: BalloonBookingActionInput & Readonly<{ pickupAtMs: number }>,
  ): Promise<BalloonBookingApiResult>;
  cancel(
    input: BalloonBookingActionInput &
      Readonly<{ reason: BalloonBookingCancelReason }>,
  ): Promise<BalloonBookingApiResult>;
  reprint(
    input: Omit<BalloonBookingActionInput, "revision">,
  ): Promise<BalloonBookingApiResult>;
  search(input: BalloonBookingSearchInput): Promise<BalloonBookingSearchResult>;
  fetchInflationItems(knownHash: string): Promise<BalloonInflationItemSync>;
}

export class HbposBalloonBookingApi implements BalloonBookingApiPort {
  public constructor(private readonly transport: HbposTransport) {}

  public create(
    input: BalloonBookingCreateInput,
  ): Promise<BalloonBookingApiResult> {
    return this.post("", {
      bookingGuid: input.bookingGuid,
      orderGuid: input.orderGuid,
      orderNo: input.orderNo,
      pickupAtUtc: toIso(input.pickupAtMs),
      customerName: input.customerName,
      customerPhone: input.customerPhone,
      note: input.note,
      items: input.items.map((item) => ({
        productCode: item.productCode,
        itemNumber: item.itemNumber,
        name: item.name,
        quantity: item.quantity,
        lineTotal: toDollars(item.lineTotalCents),
      })),
      orderTotal: toDollars(input.orderTotalCents),
      registeredAtUtc: toIso(input.registeredAtMs),
      cashierId: input.cashier.id,
      cashierName: input.cashier.name,
    });
  }

  public complete(input: BalloonBookingActionInput) {
    return this.act(input, "complete", { revision: input.revision });
  }

  public reopen(input: BalloonBookingActionInput) {
    return this.act(input, "reopen", { revision: input.revision });
  }

  public snooze(
    input: BalloonBookingActionInput & Readonly<{ snoozedUntilMs: number }>,
  ) {
    return this.act(input, "snooze", {
      revision: input.revision,
      snoozedUntilUtc: toIso(input.snoozedUntilMs),
    });
  }

  public reschedule(
    input: BalloonBookingActionInput & Readonly<{ pickupAtMs: number }>,
  ) {
    return this.act(input, "reschedule", {
      revision: input.revision,
      pickupAtUtc: toIso(input.pickupAtMs),
    });
  }

  public cancel(
    input: BalloonBookingActionInput &
      Readonly<{ reason: BalloonBookingCancelReason }>,
  ) {
    return this.act(input, "cancel", {
      revision: input.revision,
      reason: input.reason,
    });
  }

  public reprint(input: Omit<BalloonBookingActionInput, "revision">) {
    return this.act(input, "reprint", {});
  }

  public async search(
    input: BalloonBookingSearchInput,
  ): Promise<BalloonBookingSearchResult> {
    // 用 POST：关键字可能是顾客的姓名或电话，放进网址会留在访问日志里。
    const response = await this.transport.request<HbposEnvelope<unknown>>({
      method: "POST",
      url: `${BALLOON_BOOKINGS_PATH}/search`,
      data: {
        status: input.status,
        pickupFromUtc:
          input.pickupFromMs === undefined ? null : toIso(input.pickupFromMs),
        pickupToUtc:
          input.pickupToMs === undefined ? null : toIso(input.pickupToMs),
        keyword: input.keyword?.trim() || null,
        orderGuid: input.orderGuid ?? null,
        limit: input.limit ?? null,
      },
    });
    const body = asRecord(unwrapHbposEnvelope(response.data));
    const bookings = normalizeBalloonBookings(body?.bookings);
    if (bookings === null) {
      throw new TypeError("Balloon booking search response is invalid.");
    }
    return {
      bookings,
      hasMore: body?.hasMore === true,
      serverTimeMs: parseTime(body?.serverTimeUtc),
    };
  }

  public async fetchInflationItems(
    knownHash: string,
  ): Promise<BalloonInflationItemSync> {
    const response = await this.transport.request<HbposEnvelope<unknown>>({
      method: "GET",
      url: `${BALLOON_BOOKINGS_PATH}/inflation-items`,
      ...(knownHash ? { params: { knownHash } } : {}),
    });
    const body = asRecord(unwrapHbposEnvelope(response.data));
    const productCodes = Array.isArray(body?.productCodes)
      ? body.productCodes
          .filter((code): code is string => typeof code === "string")
          .map((code) => code.trim())
          .filter((code) => code.length > 0)
      : null;
    return {
      // 说变了却没带清单（不该出现）时按没变处理，保留本机那一份。
      changed: body?.changed === true && productCodes !== null,
      hash: text(body?.hash),
      productCodes,
      timeZoneId: isSupportedTimeZone(text(body?.timeZoneId))
        ? text(body?.timeZoneId)
        : null,
    };
  }

  private act(
    input: Omit<BalloonBookingActionInput, "revision">,
    action: string,
    body: Readonly<Record<string, unknown>>,
  ): Promise<BalloonBookingApiResult> {
    return this.post(`/${encodeURIComponent(input.bookingGuid)}/${action}`, {
      actionGuid: input.actionGuid,
      ...body,
      cashierId: input.cashier?.id ?? null,
      cashierName: input.cashier?.name ?? null,
    });
  }

  private async post(
    path: string,
    data: Readonly<Record<string, unknown>>,
  ): Promise<BalloonBookingApiResult> {
    const response = await this.transport.request<unknown>({
      method: "POST",
      url: `${BALLOON_BOOKINGS_PATH}${path}`,
      data,
      acceptedStatuses: BUSINESS_STATUSES,
    });
    const envelope = response.data;
    if (!isHbposApiEnvelope(envelope)) {
      // 网关 / 认证页回的内容不是服务端对这个预定的结论：当作没传成，稍后重试。
      throw new HbposApiError("Balloon booking response is not an API result.", {
        kind: "envelope",
        status: response.status,
        apiEnvelope: false,
      });
    }
    const booking = normalizeBalloonBooking(envelope.data);
    if (envelope.success === true) {
      if (!booking) {
        throw new TypeError("Balloon booking response is invalid.");
      }
      return { ok: true, booking };
    }
    return {
      ok: false,
      failure: failureOf(response.status, envelope.errorCode),
      booking,
      message: envelope.message ?? "",
    };
  }
}

function failureOf(
  status: number,
  errorCode: string | null | undefined,
): BalloonBookingFailure {
  switch (errorCode) {
    case "BALLOON_BOOKING_CONFLICT":
      return "conflict";
    case "BALLOON_BOOKING_ORDER_ALREADY_BOOKED":
      return "order-already-booked";
    case "BALLOON_BOOKING_NOT_FOUND":
      return "not-found";
    case "BALLOON_BOOKING_PICKUP_TIME_INVALID":
      return "pickup-time-invalid";
    case "BALLOON_BOOKING_SNOOZE_TIME_INVALID":
      return "snooze-time-invalid";
    default:
      return status === 404 ? "not-found" : status === 409 ? "conflict" : "invalid";
  }
}

/** 轮询和搜索带回来的列表；null = 服务端没查到（或没带），调用方应保留本机手里的。 */
export function normalizeBalloonBookings(
  value: unknown,
): readonly BalloonBooking[] | null {
  if (!Array.isArray(value)) return null;
  // 一条坏数据只丢它自己，不拖垮整个列表。
  return value
    .map(normalizeBalloonBooking)
    .filter((booking): booking is BalloonBooking => booking !== null);
}

export function normalizeBalloonBooking(value: unknown): BalloonBooking | null {
  const dto = asRecord(value);
  if (!dto) return null;
  const bookingGuid = text(dto.bookingGuid).toLowerCase();
  const orderGuid = text(dto.orderGuid).toLowerCase();
  const pickupAtMs = parseTime(dto.pickupAtUtc);
  const scheduledAtMs = parseTime(dto.scheduledAtUtc);
  const status = statusOf(dto.status);
  const revision = dto.revision;
  if (
    !bookingGuid ||
    !orderGuid ||
    pickupAtMs === null ||
    scheduledAtMs === null ||
    status === null ||
    typeof revision !== "number" ||
    !Number.isSafeInteger(revision) ||
    revision < 1
  ) {
    return null;
  }
  const createdAtMs = parseTime(dto.createdAtUtc) ?? scheduledAtMs;
  return Object.freeze({
    bookingGuid,
    orderGuid,
    orderNo: text(dto.orderNo),
    pickupAtMs,
    timeZoneId: text(dto.timeZoneId),
    customerName: text(dto.customerName),
    customerPhone: normalizePhone(text(dto.customerPhone)),
    note: text(dto.note) || null,
    items: Object.freeze(
      (Array.isArray(dto.items) ? dto.items : [])
        .map(normalizeItem)
        .filter((item): item is BalloonBookingItem => item !== null),
    ),
    orderTotalCents: toCents(dto.orderTotal),
    status,
    scheduledAtMs,
    snoozedUntilMs: parseTime(dto.snoozedUntilUtc),
    cancelReason: text(dto.cancelReason) || null,
    revision,
    createdAtMs,
    createdByDeviceCode: text(dto.createdByDeviceCode),
    createdByCashierName: text(dto.createdByCashierName),
    updatedAtMs: parseTime(dto.updatedAtUtc) ?? createdAtMs,
    updatedByDeviceCode: text(dto.updatedByDeviceCode),
    updatedByCashierName: text(dto.updatedByCashierName) || null,
  });
}

function normalizeItem(value: unknown): BalloonBookingItem | null {
  const dto = asRecord(value);
  const name = text(dto?.name);
  const quantity = dto?.quantity;
  if (!dto || !name || typeof quantity !== "number" || !Number.isFinite(quantity)) {
    return null;
  }
  return Object.freeze({
    productCode: text(dto.productCode),
    itemNumber: text(dto.itemNumber) || null,
    name,
    quantity,
    lineTotalCents: toCents(dto.lineTotal),
  });
}

function statusOf(value: unknown): BalloonBookingStatus | null {
  return value === "Pending" || value === "Completed" || value === "Cancelled"
    ? value
    : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function parseTime(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function toIso(timeMs: number): string {
  return new Date(timeMs).toISOString();
}

function toCents(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.round(value * 100)
    : null;
}

function toDollars(cents: number | null): number | null {
  return cents === null ? null : cents / 100;
}
