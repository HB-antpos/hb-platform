import {
  HbposApiError,
  isHbposApiUnreachable,
  unwrapHbposEnvelope,
  type HbposEnvelope,
  type HbposTransport,
} from "@/core/api";

import type { SquareDirectDevice } from "./square-direct-credential-store";
import { reportSquareDirect, type SquareDirectReporter } from "./square-direct-log";
import type { SquareDirectRegistrar } from "./square-direct-registrar";
import type { SquareDirectPendingClaim, SquareDirectStatePort } from "./square-direct-state-repository";

const REQUEST_TIMEOUT_MS = 10_000;
/** 原付款还没登记好时，最多等它这么久。 */
const REGISTER_WAIT_MS = 10_000;
/** POS API 连不上：这么久内不再试，免得补传一串订单时每张都先等一次。 */
const UNREACHABLE_PAUSE_MS = 10_000;
/** POS API 回了别的错误：同一笔至少隔这么久再试。 */
const RETRY_SPACING_MS = 60_000;
const FLUSH_LIMIT = 20;
const CLAIM_MAX_AGE_MS = 30 * 24 * 60 * 60_000;

/** 服务端明确说对不上，再试也不会成功。 */
const CLAIM_REJECTED_CODES = new Set([
  "SQUARE_DIRECT_REFUND_INVALID",
  "SQUARE_DIRECT_REFUND_SCOPE_MISMATCH",
  "SQUARE_DIRECT_REFUND_MISMATCH",
]);

export type SquareDirectClaimQueueDependencies = Readonly<{
  api: HbposTransport;
  state: Pick<SquareDirectStatePort, "loadClaims" | "saveClaims">;
  registrar: Pick<SquareDirectRegistrar, "findByPayment" | "settleWithin">;
  device: SquareDirectDevice | null;
  nowMs: () => number;
  onChanged: () => void;
  report?: SquareDirectReporter | undefined;
}>;

/**
 * 直接退给顾客的款，POS API 不知道，Square 的通知一到就会告警「令牌可能被盗用」。
 * 这里把退款先记在本机，POS API 恢复后逐笔认领；App 被杀也不会丢。失败不影响退货。
 *
 * 不能改成「恢复后把同一个退款请求再发给 POS API」：官方没写幂等键保留多久，过期后重发会真的再退一次。
 */
export class SquareDirectClaimQueue {
  private readonly pending = new Map<string, SquareDirectPendingClaim>();
  /** 换门店、重新注册前留下的：现在的设备身份认领不了，只保留不处理。 */
  private foreign: readonly SquareDirectPendingClaim[] = [];
  private readonly failedAtMs = new Map<string, number>();
  private unreachableAtMs: number | null = null;
  /** 读到已存的清单之前不能整份写回去，否则会把以前没认领的覆盖掉。 */
  private loaded = false;
  private writes: Promise<void> = Promise.resolve();
  private flushing: Promise<void> | null = null;

  public constructor(private readonly input: SquareDirectClaimQueueDependencies) {}

  public async initialize(): Promise<void> {
    const oldest = this.input.nowMs() - CLAIM_MAX_AGE_MS;
    const claims = (await this.input.state.loadClaims()).filter(
      (claim) => Date.parse(claim.createdAtIso) >= oldest,
    );
    const isOwn = (claim: SquareDirectPendingClaim) =>
      claim.storeCode === this.input.device?.storeCode &&
      claim.deviceCode === this.input.device.deviceCode;
    this.foreign = claims.filter((claim) => !isOwn(claim));
    for (const claim of claims) {
      if (isOwn(claim) && !this.pending.has(keyOf(claim))) this.pending.set(keyOf(claim), claim);
    }
    this.loaded = true;
  }

  public get pendingCount(): number {
    return this.pending.size;
  }

  /** 直接退款成功：先落库再返回，然后在后台认领。 */
  public async refunded(
    claim: Omit<SquareDirectPendingClaim, "storeCode" | "deviceCode" | "createdAtIso">,
  ): Promise<void> {
    const device = this.input.device;
    if (!device) return;
    const item: SquareDirectPendingClaim = Object.freeze({
      ...claim,
      storeCode: device.storeCode,
      deviceCode: device.deviceCode,
      createdAtIso: new Date(this.input.nowMs()).toISOString(),
    });
    this.pending.set(keyOf(item), item);
    await this.persist();
    void this.flush();
  }

  /** 订单刚传上去，说明 POS API 已经恢复：不用等暂停时间过完。 */
  public reachable(): void {
    this.unreachableAtMs = null;
    void this.flush();
  }

  /** 认领还没认领的。同时只跑一轮，POS API 连不上就停。 */
  public flush(): Promise<void> {
    this.flushing ??= this.flushOnce()
      .catch(() => undefined)
      .finally(() => {
        this.flushing = null;
      });
    return this.flushing;
  }

  private async flushOnce(): Promise<void> {
    if (!this.loaded) await this.initialize();
    if (!this.hasPassed(this.unreachableAtMs, UNREACHABLE_PAUSE_MS)) return;
    const due = [...this.pending.values()].filter((claim) =>
      this.hasPassed(this.failedAtMs.get(keyOf(claim)) ?? null, RETRY_SPACING_MS),
    );
    for (const claim of due.slice(0, FLUSH_LIMIT)) {
      if (!(await this.claim(claim))) {
        this.unreachableAtMs = this.input.nowMs();
        return;
      }
    }
  }

  private hasPassed(sinceMs: number | null, durationMs: number): boolean {
    if (sinceMs === null) return true;
    const elapsedMs = this.input.nowMs() - sinceMs;
    // 系统时间被往回调时当作已经过了很久，宁可多试一次也不要卡住。
    return elapsedMs < 0 || elapsedMs >= durationMs;
  }

  /** 返回 false 表示 POS API 连不上，后面的先不试。 */
  private async claim(claim: SquareDirectPendingClaim): Promise<boolean> {
    const checkout = this.input.registrar.findByPayment(claim.environment, claim.paymentId);
    if (checkout) {
      // 原付款也是直接收的、还没登记好：服务端不知道是谁收的，先登记，否则一定回 409。
      await this.input.registrar.settleWithin(checkout, REGISTER_WAIT_MS);
      if (this.input.registrar.findByPayment(claim.environment, claim.paymentId)) return true;
    }
    try {
      const response = await this.input.api.request<HbposEnvelope<unknown>>({
        method: "POST",
        url: `/api/v1/square/refunds/${encodeURIComponent(claim.refundId)}/claim`,
        data: {
          environment: claim.environment,
          paymentId: claim.paymentId,
          amountMoney: { amount: claim.amountCents, currency: claim.currency },
          // 授权主管不在这里带：退货的操作审计里已经有了。
          cashierId: claim.cashierId,
        },
        timeoutMs: REQUEST_TIMEOUT_MS,
      });
      unwrapHbposEnvelope(response.data);
    } catch (error) {
      const code = error instanceof HbposApiError ? (error.code ?? null) : null;
      if (code && CLAIM_REJECTED_CODES.has(code)) {
        this.report(claim, "dropped", error);
        await this.drop(claim);
        return true;
      }
      this.report(claim, "failed", error);
      if (isHbposApiUnreachable(error)) return false;
      this.failedAtMs.set(keyOf(claim), this.input.nowMs());
      return true;
    }
    this.report(claim, "succeeded");
    await this.drop(claim);
    return true;
  }

  private async drop(claim: SquareDirectPendingClaim): Promise<void> {
    this.pending.delete(keyOf(claim));
    this.failedAtMs.delete(keyOf(claim));
    await this.persist();
  }

  /** 整份清单按顺序写。写库失败不抛：钱已经退了，内存里那份继续认领。 */
  private persist(): Promise<void> {
    this.writes = this.writes.then(async () => {
      try {
        if (!this.loaded) await this.initialize();
        await this.input.state.saveClaims([...this.foreign, ...this.pending.values()]);
      } catch {
        reportSquareDirect(this.input.report, {
          operation: "claims-save",
          outcome: "failed",
          reason: "storage",
        });
      }
    });
    this.input.onChanged();
    return this.writes;
  }

  private report(
    claim: SquareDirectPendingClaim,
    outcome: "succeeded" | "failed" | "dropped",
    error?: unknown,
  ): void {
    reportSquareDirect(this.input.report, {
      operation: "claim",
      outcome,
      environment: claim.environment,
      refundId: claim.refundId,
      ...(error === undefined
        ? {}
        : {
            reason: (error instanceof HbposApiError ? error.code : null) ?? "unexpected",
            httpStatus: error instanceof HbposApiError ? (error.status ?? null) : null,
          }),
    });
  }
}

function keyOf(claim: Readonly<{ environment: string; refundId: string }>): string {
  return `${claim.environment}:${claim.refundId}`;
}
