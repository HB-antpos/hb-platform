import type { SqliteConnectionPort } from "@hb/pos-db/core/db/types";

import { squareEnvironmentName, type SquareEnvironmentName } from "./square-direct-wire";

/** 总部门店开关在上次领令牌时的状态；unknown = 还没成功问过。 */
export type SquareDirectServerState = "unknown" | "enabled" | "disabled";

export type SquareDirectSettings = Readonly<{
  /** 本机开关，默认关。 */
  enabled: boolean;
  serverState: SquareDirectServerState;
  serverCheckedAtIso: string | null;
}>;

export const DEFAULT_SQUARE_DIRECT_SETTINGS: SquareDirectSettings = Object.freeze({
  enabled: false,
  serverState: "unknown",
  serverCheckedAtIso: null,
});

/**
 * 一笔还没和 POS API 对齐的直连结账。
 * - needsOrigin：POS API 还不知道它是哪台设备收的。没登记好，走 POS API 查询会被 403。
 * - needsPaymentLink：POS API 还不知道它的付款号。没补上，之后在系统里退不了款。
 */
export type SquareDirectPendingCheckout = Readonly<{
  environment: SquareEnvironmentName;
  checkoutId: string;
  paymentId: string | null;
  needsOrigin: boolean;
  needsPaymentLink: boolean;
  storeCode: string;
  deviceCode: string;
  createdAtIso: string;
}>;

/** 一笔直接退给顾客、POS API 还没认领的退款。没认领的退款会被总部当成「令牌可能被盗用」告警。 */
export type SquareDirectPendingClaim = Readonly<{
  environment: SquareEnvironmentName;
  refundId: string;
  paymentId: string;
  amountCents: number;
  currency: string;
  cashierId: string | null;
  storeCode: string;
  deviceCode: string;
  createdAtIso: string;
}>;

export interface SquareDirectStatePort {
  loadSettings(): Promise<SquareDirectSettings>;
  saveSettings(settings: SquareDirectSettings): Promise<void>;
  loadPending(): Promise<readonly SquareDirectPendingCheckout[]>;
  savePending(items: readonly SquareDirectPendingCheckout[]): Promise<void>;
  loadClaims(): Promise<readonly SquareDirectPendingClaim[]>;
  saveClaims(items: readonly SquareDirectPendingClaim[]): Promise<void>;
  /** 这笔付款是不是这台设备用当前设备号收的 Square 销售收款。 */
  isOwnPayment(input: SquareDirectPaymentScope): Promise<boolean>;
  /** 发起这笔退款的收银员，记在退货单上；查不到返回 null。 */
  findRefundCashierId(idempotencyKey: string): Promise<string | null>;
}

export type SquareDirectPaymentScope = Readonly<{
  environment: SquareEnvironmentName;
  paymentId: string;
  storeCode: string;
  deviceCode: string;
}>;

// 用独立的键，不并进 payment_methods_v1：旧版本读到不认识的字段会把整份收款方式设置重置成默认值，
// 热更新回滚时会关掉收款方式。
const SETTINGS_KEY = "square_direct_v1";
const PENDING_KEY = "square_direct_pending_v1";
const CLAIMS_KEY = "square_direct_claims_v1";

/** 本机开关、待登记和待认领清单，存在 app_settings 里，不含令牌。 */
export class SquareDirectStateRepository implements SquareDirectStatePort {
  public constructor(
    private readonly db: SqliteConnectionPort,
    private readonly nowIso: () => string,
  ) {}

  public async loadSettings(): Promise<SquareDirectSettings> {
    return normalizeSettings(await this.read(SETTINGS_KEY));
  }

  public saveSettings(settings: SquareDirectSettings): Promise<void> {
    return this.write(SETTINGS_KEY, {
      enabled: settings.enabled,
      serverState: settings.serverState,
      serverCheckedAtIso: settings.serverCheckedAtIso,
    });
  }

  public async loadPending(): Promise<readonly SquareDirectPendingCheckout[]> {
    const value = await this.read(PENDING_KEY);
    return Array.isArray(value)
      ? value.map(normalizePending).filter((item) => item !== null)
      : [];
  }

  public savePending(items: readonly SquareDirectPendingCheckout[]): Promise<void> {
    return this.write(PENDING_KEY, items);
  }

  public async loadClaims(): Promise<readonly SquareDirectPendingClaim[]> {
    const value = await this.read(CLAIMS_KEY);
    return Array.isArray(value) ? value.map(normalizeClaim).filter((item) => item !== null) : [];
  }

  public saveClaims(items: readonly SquareDirectPendingClaim[]): Promise<void> {
    return this.write(CLAIMS_KEY, items);
  }

  /**
   * 服务端退款时会核对「是不是这台设备收的」，断线时只能自己核对：
   * 要在本机付款记录里找到这笔已收款，并且当时的门店和设备号就是现在的。
   */
  public async isOwnPayment(input: SquareDirectPaymentScope): Promise<boolean> {
    const row = await this.db.getFirst<{ found: unknown }>(
      `SELECT 1 AS found
       FROM payment_attempts AS attempt
       JOIN local_orders AS sale ON sale.order_guid = attempt.order_guid
       WHERE attempt.provider = 'square' AND attempt.operation = 'purchase'
         AND attempt.state = 'Approved' AND attempt.payment_id = ?
         AND LOWER(attempt.provider_environment) = LOWER(?)
         AND sale.store_code = ? AND sale.device_code = ?
       LIMIT 1`,
      [input.paymentId, input.environment, input.storeCode, input.deviceCode],
    );
    return row !== null && row !== undefined;
  }

  public async findRefundCashierId(idempotencyKey: string): Promise<string | null> {
    const row = await this.db.getFirst<{ cashier_id: unknown }>(
      `SELECT refund_order.cashier_id
       FROM payment_attempts AS attempt
       JOIN local_orders AS refund_order ON refund_order.order_guid = attempt.order_guid
       WHERE attempt.idempotency_key = ?`,
      [idempotencyKey],
    );
    return shortText(row?.cashier_id);
  }

  private async read(key: string): Promise<unknown> {
    const row = await this.db.getFirst<{ setting_value: unknown }>(
      "SELECT setting_value FROM app_settings WHERE setting_key = ?",
      [key],
    );
    if (!row || typeof row.setting_value !== "string") return null;
    try {
      return JSON.parse(row.setting_value) as unknown;
    } catch {
      return null;
    }
  }

  private async write(key: string, value: unknown): Promise<void> {
    await this.db.withExclusiveTransaction(async (transaction) => {
      await transaction.run(
        `INSERT INTO app_settings (setting_key, setting_value, updated_at_iso)
         VALUES (?, ?, ?) ON CONFLICT(setting_key) DO UPDATE SET
           setting_value = excluded.setting_value, updated_at_iso = excluded.updated_at_iso`,
        [key, JSON.stringify(value), this.nowIso()],
      );
    });
  }
}

/** 设置损坏时按关闭处理，绝不因为读不懂而打开直连。 */
function normalizeSettings(value: unknown): SquareDirectSettings {
  const source = record(value);
  if (!source || typeof source.enabled !== "boolean") return DEFAULT_SQUARE_DIRECT_SETTINGS;
  return Object.freeze({
    enabled: source.enabled,
    serverState:
      source.serverState === "enabled" || source.serverState === "disabled"
        ? source.serverState
        : "unknown",
    serverCheckedAtIso: isoText(source.serverCheckedAtIso),
  });
}

/** 单条损坏只丢这一条，其余照常补登。 */
function normalizePending(value: unknown): SquareDirectPendingCheckout | null {
  const source = record(value);
  const environment = squareEnvironmentName(source?.environment);
  const checkoutId = shortText(source?.checkoutId);
  const storeCode = shortText(source?.storeCode);
  const deviceCode = shortText(source?.deviceCode);
  const createdAtIso = isoText(source?.createdAtIso);
  if (!source || !environment || !checkoutId || !storeCode || !deviceCode || !createdAtIso) return null;
  return Object.freeze({
    environment,
    checkoutId,
    paymentId: shortText(source.paymentId),
    needsOrigin: source.needsOrigin === true,
    needsPaymentLink: source.needsPaymentLink === true,
    storeCode,
    deviceCode,
    createdAtIso,
  });
}

function normalizeClaim(value: unknown): SquareDirectPendingClaim | null {
  const source = record(value);
  const environment = squareEnvironmentName(source?.environment);
  const refundId = shortText(source?.refundId);
  const paymentId = shortText(source?.paymentId);
  const currency = shortText(source?.currency);
  const storeCode = shortText(source?.storeCode);
  const deviceCode = shortText(source?.deviceCode);
  const createdAtIso = isoText(source?.createdAtIso);
  const amountCents = source?.amountCents;
  if (
    !source || !environment || !refundId || !paymentId || !currency || !storeCode || !deviceCode ||
    !createdAtIso || typeof amountCents !== "number" || !Number.isSafeInteger(amountCents) || amountCents <= 0
  ) {
    return null;
  }
  return Object.freeze({
    environment,
    refundId,
    paymentId,
    amountCents,
    currency,
    cashierId: shortText(source.cashierId),
    storeCode,
    deviceCode,
    createdAtIso,
  });
}

function record(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;
}

function shortText(value: unknown): string | null {
  return typeof value === "string" && value.trim() && value.length <= 256 ? value : null;
}

function isoText(value: unknown): string | null {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;
}
