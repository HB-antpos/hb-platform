import { HbposApiError, unwrapHbposEnvelope, type HbposEnvelope, type HbposTransport } from "@/core/api";
import type { components } from "@hb/pos-api-client/openapi";

import type { SquareDirectDevice } from "./square-direct-credential-store";
import { reportSquareDirect, type SquareDirectReporter } from "./square-direct-log";
import type { SquareDirectPendingCheckout, SquareDirectStatePort } from "./square-direct-state-repository";
import type { SquareEnvironmentName } from "./square-direct-wire";

type SquareCheckoutStatusResponse = components["schemas"]["SquareCheckoutStatusResponse"];

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_ATTEMPTS = 3;
/** 同一笔结账两次登记之间至少隔这么久，免得每 2 秒一次的查询不停重发。 */
const RETRY_SPACING_MS = 10_000;
const FLUSH_SPACING_MS = 30_000;
const FLUSH_LIMIT = 20;
/** 超过 30 天还没对上的不再尝试：服务端只在关开关后 24 小时内补登，更早的已经没有机会。 */
const PENDING_MAX_AGE_MS = 30 * 24 * 60 * 60_000;

/** 服务端明确说这笔不是本机的，再试也不会成功。 */
const ORIGIN_REJECTED_CODES = new Set([
  "SQUARE_DIRECT_ORIGIN_MISMATCH",
  "SQUARE_CHECKOUT_SCOPE_CONFLICT",
]);
export const SQUARE_DIRECT_DISABLED = "SQUARE_DIRECT_DISABLED";
const DEVICE_SCOPE_FORBIDDEN = "DEVICE_SCOPE_FORBIDDEN";

export type SquareDirectRegistrarDependencies = Readonly<{
  api: HbposTransport;
  state: Pick<SquareDirectStatePort, "loadPending" | "savePending">;
  device: SquareDirectDevice | null;
  nowMs: () => number;
  sleep: (delayMs: number, signal?: AbortSignal) => Promise<void>;
  /** 登记时才发现总部关了门店开关。 */
  onServerDisabled: (environment: SquareEnvironmentName) => void;
  report?: SquareDirectReporter | undefined;
}>;

/** done：这笔已对齐；retry：值得马上再试；unreachable：POS API 连不上；stop：等下次进付款页再试。 */
type SettleResult = "done" | "retry" | "unreachable" | "stop";

/**
 * 把直连收的款和 POS API 对齐。直连时 POS API 不知道这笔结账，要补两件事：
 * 1. 登记归属：告诉它是哪台设备收的，否则走 POS API 查询、取消会被 403。
 * 2. 补付款号：付款完成后再走一次 POS API 查结账，它会顺便记下付款号，之后才能退款。
 *    不能用「再登记一次」代替，登记接口会用空内容覆盖已存的 Square 通知原文。
 *
 * 清单先落库再去登记，App 被杀后下次进付款页接着补。这里的失败都不影响收款。
 */
export class SquareDirectRegistrar {
  private readonly pending = new Map<string, SquareDirectPendingCheckout>();
  /** 换门店、重新注册前留下的记录：现在的设备身份登记不了，只保留不处理。 */
  private foreign: readonly SquareDirectPendingCheckout[] = [];
  private readonly running = new Map<string, Promise<SettleResult>>();
  private readonly lastStartedAtMs = new Map<string, number>();
  private readonly linked = new Set<string>();
  private lastFlushAtMs: number | null = null;
  /** 读到本机已存的清单之前不能整份写回去，否则会把以前没登记完的覆盖掉。 */
  private loaded = false;
  private writes: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<() => void>();

  public constructor(private readonly input: SquareDirectRegistrarDependencies) {}

  public async initialize(): Promise<void> {
    const oldest = this.input.nowMs() - PENDING_MAX_AGE_MS;
    const items = (await this.input.state.loadPending()).filter(
      (item) => Date.parse(item.createdAtIso) >= oldest,
    );
    const isOwn = (item: SquareDirectPendingCheckout) =>
      item.storeCode === this.input.device?.storeCode &&
      item.deviceCode === this.input.device.deviceCode;
    this.foreign = items.filter((item) => !isOwn(item));
    for (const item of items) {
      // 初始化期间已经有新付款写进来的，以新的为准。
      if (isOwn(item) && !this.pending.has(keyOf(item))) this.pending.set(keyOf(item), item);
    }
    this.loaded = true;
  }

  public get pendingCount(): number {
    return this.pending.size;
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** 直连创建成功：先把「待登记」落库再返回，然后在后台登记。 */
  public async checkoutCreated(environment: SquareEnvironmentName, checkoutId: string): Promise<void> {
    await this.upsert(environment, checkoutId, (item) => ({ ...item, needsOrigin: true }));
    void this.settle(keyOf({ environment, checkoutId }));
  }

  /** 直连看到结账已完成：POS API 还不知道付款号，记下来在后台补。 */
  public async checkoutCompleted(
    environment: SquareEnvironmentName,
    checkoutId: string,
    paymentId: string,
  ): Promise<void> {
    const key = keyOf({ environment, checkoutId });
    if (this.linked.has(key)) return;
    this.linked.add(key);
    await this.upsert(environment, checkoutId, (item) => ({ ...item, paymentId, needsPaymentLink: true }));
    void this.settle(key);
  }

  public findByCheckout(
    environment: SquareEnvironmentName,
    checkoutId: string,
  ): SquareDirectPendingCheckout | null {
    return this.pending.get(keyOf({ environment, checkoutId })) ?? null;
  }

  public findByPayment(
    environment: SquareEnvironmentName,
    paymentId: string,
  ): SquareDirectPendingCheckout | null {
    for (const item of this.pending.values()) {
      if (item.environment === environment && item.paymentId === paymentId) return item;
    }
    return null;
  }

  /** 改走 POS API 前调用：让这笔先对齐，最多等 waitMs。没对齐也照常返回，由调用方处理 403。 */
  public async settleWithin(
    item: SquareDirectPendingCheckout,
    waitMs: number,
    signal?: AbortSignal,
  ): Promise<void> {
    const key = keyOf(item);
    const startedAtMs = this.lastStartedAtMs.get(key);
    const due = startedAtMs === undefined || this.elapsed(startedAtMs) >= RETRY_SPACING_MS;
    const task = this.running.get(key) ?? (due ? this.settle(key) : null);
    if (!task || waitMs <= 0) return;
    const timer = new AbortController();
    const abort = () => timer.abort();
    signal?.addEventListener("abort", abort, { once: true });
    try {
      await Promise.race([task, this.input.sleep(waitMs, timer.signal)]);
    } finally {
      signal?.removeEventListener("abort", abort);
      timer.abort();
    }
  }

  /** 进付款页时补登遗留的。POS API 连不上就停，留给下一次。 */
  public async flush(): Promise<void> {
    // 启动时没读成功的，进付款页再读一次。
    if (!this.loaded) await this.initialize().catch(() => undefined);
    if (
      this.pending.size === 0 ||
      (this.lastFlushAtMs !== null && this.elapsed(this.lastFlushAtMs) < FLUSH_SPACING_MS)
    ) {
      return;
    }
    this.lastFlushAtMs = this.input.nowMs();
    for (const key of [...this.pending.keys()].slice(0, FLUSH_LIMIT)) {
      if ((await this.settle(key, 1)) === "unreachable") return;
    }
  }

  /** 同一笔同时只跑一个。 */
  private settle(key: string, maxAttempts = MAX_ATTEMPTS): Promise<SettleResult> {
    const current = this.running.get(key);
    if (current) return current;
    this.lastStartedAtMs.set(key, this.input.nowMs());
    const task = this.settleWithRetry(key, maxAttempts)
      .catch((): SettleResult => "stop")
      .then((result) => {
        this.running.delete(key);
        // 刚对齐完又看到付款完成：新增的「补付款号」接着做。
        if (result === "done" && this.pending.has(key)) void this.settle(key);
        return result;
      });
    this.running.set(key, task);
    return task;
  }

  private async settleWithRetry(key: string, maxAttempts: number): Promise<SettleResult> {
    for (let attempt = 1; ; attempt += 1) {
      const result = await this.settleOnce(key);
      if (result === "done" || result === "stop" || attempt >= maxAttempts) return result;
      await this.input.sleep(attempt * 1_000);
    }
  }

  /** 依次做还没做的步骤，每一步之后重新读清单，因为等待期间付款可能刚好完成。 */
  private async settleOnce(key: string): Promise<SettleResult> {
    for (;;) {
      const item = this.pending.get(key);
      if (!item) return "done";
      if (!item.needsOrigin && !item.needsPaymentLink) {
        await this.drop(item);
        continue;
      }
      const failure = item.needsOrigin
        ? await this.registerOrigin(item)
        : await this.linkPayment(item);
      if (failure) return failure;
    }
  }

  /** 返回 null 表示这一步做完了（登记成功，或服务端明确拒绝、已移出清单）。 */
  private async registerOrigin(item: SquareDirectPendingCheckout): Promise<SettleResult | null> {
    try {
      const response = await this.input.api.request<HbposEnvelope<unknown>>({
        method: "POST",
        url: `/api/v1/square/checkouts/${encodeURIComponent(item.checkoutId)}/origin`,
        data: { environment: item.environment },
        timeoutMs: REQUEST_TIMEOUT_MS,
      });
      unwrapHbposEnvelope(response.data);
    } catch (error) {
      const code = errorCode(error);
      if (code && ORIGIN_REJECTED_CODES.has(code)) {
        this.report(item, "origin", "dropped", error);
        await this.drop(item);
        return null;
      }
      this.report(item, "origin", code === SQUARE_DIRECT_DISABLED ? "disabled" : "failed", error);
      if (code === SQUARE_DIRECT_DISABLED) {
        // 总部关了开关：停止新建直连。这一笔留在清单里，24 小时内重新打开或服务端放行都还能补上。
        this.input.onServerDisabled(item.environment);
        return "stop";
      }
      return failureOf(error);
    }
    this.report(item, "origin", "succeeded");
    await this.update(item, (current) => ({ ...current, needsOrigin: false }));
    return null;
  }

  private async linkPayment(item: SquareDirectPendingCheckout): Promise<SettleResult | null> {
    let checkout: SquareCheckoutStatusResponse | null;
    try {
      const response = await this.input.api.request<HbposEnvelope<SquareCheckoutStatusResponse | null>>({
        method: "GET",
        url: `/api/v1/square/checkouts/${encodeURIComponent(item.checkoutId)}`,
        params: { environment: item.environment },
        timeoutMs: REQUEST_TIMEOUT_MS,
      });
      checkout = unwrapHbposEnvelope(response.data);
    } catch (error) {
      this.report(item, "payment-link", "failed", error);
      if (errorCode(error) === DEVICE_SCOPE_FORBIDDEN) {
        // 服务端没有这笔的归属，说明之前那次登记没有真正生效：退回第一步重新登记。
        await this.update(item, (current) => ({ ...current, needsOrigin: true }));
        return "retry";
      }
      return failureOf(error);
    }
    if (!checkout?.payment?.paymentId && !checkout?.paymentIds?.some((id) => id.trim())) return "retry";
    this.report(item, "payment-link", "succeeded");
    await this.update(item, (current) => ({ ...current, needsPaymentLink: false }));
    return null;
  }

  private async upsert(
    environment: SquareEnvironmentName,
    checkoutId: string,
    change: (item: SquareDirectPendingCheckout) => SquareDirectPendingCheckout,
  ): Promise<void> {
    const device = this.input.device;
    if (!device) return;
    const key = keyOf({ environment, checkoutId });
    const current = this.pending.get(key) ?? {
      environment,
      checkoutId,
      paymentId: null,
      needsOrigin: false,
      needsPaymentLink: false,
      storeCode: device.storeCode,
      deviceCode: device.deviceCode,
      createdAtIso: new Date(this.input.nowMs()).toISOString(),
    };
    this.pending.set(key, Object.freeze(change(current)));
    await this.persist();
  }

  private async update(
    item: SquareDirectPendingCheckout,
    change: (item: SquareDirectPendingCheckout) => SquareDirectPendingCheckout,
  ): Promise<void> {
    const key = keyOf(item);
    const current = this.pending.get(key);
    if (!current) return;
    this.pending.set(key, Object.freeze(change(current)));
    await this.persist();
  }

  private async drop(item: SquareDirectPendingCheckout): Promise<void> {
    this.pending.delete(keyOf(item));
    this.lastStartedAtMs.delete(keyOf(item));
    await this.persist();
  }

  /** 整份清单按顺序写，避免先发后到的旧清单覆盖新的。写库失败不抛：钱已经收了，内存里那份继续登记。 */
  private persist(): Promise<void> {
    this.writes = this.writes.then(async () => {
      try {
        if (!this.loaded) await this.initialize();
        await this.input.state.savePending([...this.foreign, ...this.pending.values()]);
      } catch {
        reportSquareDirect(this.input.report, {
          operation: "pending-save",
          outcome: "failed",
          reason: "storage",
        });
      }
    });
    for (const listener of this.listeners) listener();
    return this.writes;
  }

  private elapsed(sinceMs: number): number {
    // 系统时间被往回调时当作已经过了很久，宁可多试一次也不要卡住。
    const elapsedMs = this.input.nowMs() - sinceMs;
    return elapsedMs < 0 ? Number.POSITIVE_INFINITY : elapsedMs;
  }

  private report(
    item: SquareDirectPendingCheckout,
    operation: string,
    outcome: "succeeded" | "failed" | "disabled" | "dropped",
    error?: unknown,
  ): void {
    reportSquareDirect(this.input.report, {
      operation,
      outcome,
      environment: item.environment,
      checkoutId: item.checkoutId,
      ...(error === undefined
        ? {}
        : {
            reason: errorCode(error) ?? "unexpected",
            httpStatus: error instanceof HbposApiError ? (error.status ?? null) : null,
          }),
    });
  }
}

function keyOf(item: Readonly<{ environment: SquareEnvironmentName; checkoutId: string }>): string {
  return `${item.environment}:${item.checkoutId}`;
}

function errorCode(error: unknown): string | null {
  return error instanceof HbposApiError ? (error.code ?? null) : null;
}

/** 断网、限流、5xx 值得马上再试；其余（没有刷卡权限、登录过期等）等下次进付款页再说。 */
function failureOf(error: unknown): SettleResult {
  if (!(error instanceof HbposApiError)) return "stop";
  if (error.kind === "transport") return error.code === "NO_HTTP_RESPONSE" ? "unreachable" : "stop";
  return error.apiEnvelope === false ||
    error.status === 408 ||
    error.status === 429 ||
    (error.status !== undefined && error.status >= 500)
    ? "retry"
    : "stop";
}
