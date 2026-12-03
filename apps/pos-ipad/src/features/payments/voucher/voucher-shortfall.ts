import type { components } from "@hb/pos-api-client/openapi";

import type { Money } from "@/core/contracts";

/** 只读查券的最小面；生产实现就是 `VoucherHbposApi.query`。 */
export type VoucherBalanceQueryPort = Readonly<{
  query(
    storeCode: string,
    voucherCode: string,
  ): Promise<components["schemas"]["StoreVoucherQueryResponse"]>;
}>;

/**
 * 查券余额（单位：分），只用于收款前的提示。
 * 返回 null 表示「无法确定」（查不到、不可用、网络错误等），交给正式收款流程给结论。
 */
export type VoucherBalanceLookup = (voucherCode: string) => Promise<number | null>;

export type VoucherShortfall = Readonly<{
  requestedCents: number;
  balanceCents: number;
}>;

export type VoucherShortfallPreview =
  /** 余额够用，或无法确定：按原流程提交。 */
  | Readonly<{ kind: "proceed" }>
  /** 查询期间券码被取消或换掉：本次什么都不做。 */
  | Readonly<{ kind: "stale" }>
  /** 余额不足：由界面弹出混合支付引导，此时没有任何支付尝试。 */
  | (Readonly<{ kind: "shortfall" }> & VoucherShortfall);

export function createVoucherBalanceLookup(
  api: VoucherBalanceQueryPort,
  storeCode: string,
): VoucherBalanceLookup {
  return async (voucherCode) => {
    try {
      const response = await api.query(storeCode, voucherCode);
      const voucher = response.voucher;
      if (response.found !== true || !voucher) return null;
      // 口径与 VoucherPaymentAdapter 锁券前的判定一致：同一券码、本店、可用状态、金额合法。
      if (!sameText(voucher.voucherCode, voucherCode)) return null;
      if (text(voucher.storeCode) && !sameText(voucher.storeCode, storeCode)) {
        return null;
      }
      if (text(voucher.status) !== "1") return null;
      return balanceCents(voucher.remainingAmount);
    } catch {
      return null;
    }
  };
}

export async function previewVoucherShortfall(
  input: Readonly<{
    lookup: VoucherBalanceLookup | undefined;
    readVoucherCode(): string;
    requested: Money | null;
    remaining: Money;
    isActive(): boolean;
  }>,
): Promise<VoucherShortfallPreview> {
  const voucherCode = input.readVoucherCode();
  const requestedCents = input.requested?.cents ?? 0;
  // 缺券码 / 金额不合法时不查：让原有的提交校验给出字段错误。
  if (
    !input.lookup ||
    !voucherCode ||
    requestedCents <= 0 ||
    requestedCents > input.remaining.cents
  ) {
    return { kind: "proceed" };
  }
  const balance = await input.lookup(voucherCode).catch(() => null);
  if (!input.isActive() || input.readVoucherCode() !== voucherCode) {
    return { kind: "stale" };
  }
  if (balance === null || balance >= requestedCents) return { kind: "proceed" };
  return { kind: "shortfall", requestedCents, balanceCents: balance };
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function sameText(left: unknown, right: string): boolean {
  return (
    text(left).localeCompare(right.trim(), undefined, {
      sensitivity: "accent",
    }) === 0
  );
}

function balanceCents(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return null;
  }
  const cents = Math.round(value * 100);
  return Number.isSafeInteger(cents) && Math.abs(value * 100 - cents) <= 1e-6
    ? cents
    : null;
}
