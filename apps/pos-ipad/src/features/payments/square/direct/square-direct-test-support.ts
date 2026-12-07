import { HbposApiError } from "@/core/api";

import type { HbposTransport, HbposTransportRequest, HbposTransportResponse } from "@/core/api";
import type { SecureStorePort } from "@/core/security/secure-storage";

import type { SquareDirectHttpClient, SquareDirectHttpResponse } from "./square-direct-http";
import {
  DEFAULT_SQUARE_DIRECT_SETTINGS,
  type SquareDirectPaymentScope,
  type SquareDirectPendingCheckout,
  type SquareDirectPendingClaim,
  type SquareDirectSettings,
  type SquareDirectStatePort,
} from "./square-direct-state-repository";
import type { SquareDirectHttpRequest } from "./square-direct-wire";

/** 虚拟时钟：测试自己推进时间，不真的等。 */
export class VirtualClock {
  public nowMs = Date.parse("2026-12-07T00:00:00.000Z");
  private timers: { atMs: number; fire: () => void }[] = [];

  public readonly now = () => this.nowMs;

  public readonly sleep = (delayMs: number, signal?: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
      if (signal?.aborted) {
        resolve();
        return;
      }
      const timer = { atMs: this.nowMs + delayMs, fire: resolve };
      this.timers.push(timer);
      signal?.addEventListener("abort", () => {
        this.timers = this.timers.filter((item) => item !== timer);
        resolve();
      });
    });

  public async advance(durationMs: number): Promise<void> {
    const targetMs = this.nowMs + durationMs;
    for (;;) {
      await settleMicrotasks();
      const next = this.timers
        .filter((timer) => timer.atMs <= targetMs)
        .sort((left, right) => left.atMs - right.atMs)[0];
      if (!next) break;
      this.timers = this.timers.filter((timer) => timer !== next);
      this.nowMs = next.atMs;
      next.fire();
    }
    this.nowMs = targetMs;
  }
}

export async function settleMicrotasks(): Promise<void> {
  for (let turn = 0; turn < 3; turn += 1) await new Promise((resolve) => setImmediate(resolve));
}

type ApiHandler = (request: HbposTransportRequest) => unknown;

/** 假的 POS API：handler 返回 data 部分，抛错就是请求失败。 */
export class FakePosApi implements HbposTransport {
  public readonly calls: HbposTransportRequest[] = [];

  public constructor(public handler: ApiHandler) {}

  public async request<T>(request: HbposTransportRequest): Promise<HbposTransportResponse<T>> {
    this.calls.push(request);
    const data = await this.handler(request);
    return { status: 200, data: { success: true, data } as T };
  }

  public lines(): readonly string[] {
    return this.calls.map((call) => `${call.method} ${call.url}`);
  }
}

/** 假的 Square：记录每个请求和用的令牌。 */
export class FakeSquare {
  public readonly calls: Readonly<{ request: SquareDirectHttpRequest; accessToken: string }>[] = [];

  public constructor(
    public handler: (
      request: SquareDirectHttpRequest,
      signal: AbortSignal,
    ) => SquareDirectHttpResponse | Promise<SquareDirectHttpResponse>,
  ) {}

  public readonly client: SquareDirectHttpClient = async (request, accessToken, signal) => {
    this.calls.push({ request, accessToken });
    return this.handler(request, signal);
  };

  public lines(): readonly string[] {
    return this.calls.map(
      ({ request }) => `${request.method} ${request.url.replace(/^https:\/\/[^/]+/, "")}`,
    );
  }
}

export class MemoryState implements SquareDirectStatePort {
  public settings: SquareDirectSettings = DEFAULT_SQUARE_DIRECT_SETTINGS;
  public pending: readonly SquareDirectPendingCheckout[] = [];
  public failSave = false;
  public failLoadPending = false;
  public claims: readonly SquareDirectPendingClaim[] = [];
  public failLoadClaims = false;
  /** 本机收的付款，格式「环境:付款号:门店:设备」。 */
  public readonly ownPayments = new Set<string>();
  public readonly refundCashiers = new Map<string, string>();

  public async loadSettings(): Promise<SquareDirectSettings> {
    return this.settings;
  }

  public async saveSettings(settings: SquareDirectSettings): Promise<void> {
    if (this.failSave) throw new Error("disk");
    this.settings = settings;
  }

  public async loadPending(): Promise<readonly SquareDirectPendingCheckout[]> {
    if (this.failLoadPending) throw new Error("disk");
    return this.pending;
  }

  public async savePending(items: readonly SquareDirectPendingCheckout[]): Promise<void> {
    if (this.failSave) throw new Error("disk");
    this.pending = items;
  }

  public async loadClaims(): Promise<readonly SquareDirectPendingClaim[]> {
    if (this.failLoadClaims) throw new Error("disk");
    return this.claims;
  }

  public async saveClaims(items: readonly SquareDirectPendingClaim[]): Promise<void> {
    if (this.failSave) throw new Error("disk");
    this.claims = items;
  }

  public async isOwnPayment(input: SquareDirectPaymentScope): Promise<boolean> {
    return this.ownPayments.has(
      `${input.environment}:${input.paymentId}:${input.storeCode}:${input.deviceCode}`,
    );
  }

  public async findRefundCashierId(idempotencyKey: string): Promise<string | null> {
    return this.refundCashiers.get(idempotencyKey) ?? null;
  }
}

export class MemorySecureStore implements SecureStorePort {
  public readonly values = new Map<string, string>();

  public async get(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }

  public async set(key: string, value: string): Promise<void> {
    this.values.set(key, value);
  }

  public async remove(key: string): Promise<void> {
    this.values.delete(key);
  }
}

export function httpError(status: number, code?: string): HbposApiError {
  return new HbposApiError("http", { kind: "http", status, apiEnvelope: true, ...(code ? { code } : {}) });
}

export function offlineError(): HbposApiError {
  return new HbposApiError("offline", { kind: "transport", code: "NO_HTTP_RESPONSE" });
}
