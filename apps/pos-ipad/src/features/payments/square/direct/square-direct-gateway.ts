import {
  HbposApiError,
  unwrapHbposEnvelope,
  type HbposEnvelope,
  type HbposTransport,
  type HbposTransportRequest,
  type HbposTransportResponse,
} from "@/core/api";
import type { components } from "@hb/pos-api-client/openapi";

import type {
  SquareDirectCredential,
  SquareDirectCredentialStore,
  SquareDirectDevice,
} from "./square-direct-credential-store";
import type { SquareDirectHttpClient, SquareDirectHttpResponse } from "./square-direct-http";
import { reportSquareDirect, type SquareDirectEvent, type SquareDirectReporter } from "./square-direct-log";
import { SQUARE_DIRECT_DISABLED, SquareDirectRegistrar } from "./square-direct-registrar";
import {
  DEFAULT_SQUARE_DIRECT_SETTINGS,
  type SquareDirectPendingCheckout,
  type SquareDirectServerState,
  type SquareDirectSettings,
  type SquareDirectStatePort,
} from "./square-direct-state-repository";
import {
  buildSquareDirectRequest,
  createSquareDirectReference,
  mapSquareCheckoutResponse,
  mapSquarePaymentResponse,
  parseSquareDirectRoute,
  type SquareDirectRoute,
  type SquareEnvironmentName,
} from "./square-direct-wire";

type SquareDirectCredentialResponse = components["schemas"]["SquareDirectCredentialResponse"];
type SquareCheckoutStatusResponse = components["schemas"]["SquareCheckoutStatusResponse"];
type SquarePaymentStatusDto = components["schemas"]["SquarePaymentStatusDto"];

/** 直连创建结账最多等 8 秒，其余请求 4 秒，再长就改走 POS API（与 WPF 一致）。 */
export const SQUARE_DIRECT_CREATE_TIMEOUT_MS = 8_000;
export const SQUARE_DIRECT_QUERY_TIMEOUT_MS = 4_000;
/** 断网、超时、5xx、429 之后，这么久内不再尝试直连，免得每个请求都先白等一次。 */
export const SQUARE_DIRECT_NETWORK_COOLDOWN_MS = 2 * 60_000;
/** Square 不认令牌：本机已删，等重新领到再说。 */
export const SQUARE_DIRECT_AUTH_COOLDOWN_MS = 5 * 60_000;
/** 领取超过半小时就重领一次，总部关了开关最迟这时发现。 */
export const SQUARE_DIRECT_REFRESH_INTERVAL_MS = 30 * 60_000;
/** 服务端每台设备每小时最多发 10 次，自动领取至少间隔 10 分钟（失败也算）。 */
export const SQUARE_DIRECT_REFRESH_SPACING_MS = 10 * 60_000;
/** 改走 POS API 前，最多等这么久让归属登记完成。 */
export const SQUARE_DIRECT_ORIGIN_WAIT_MS = 4_000;
/** 退款前多等一会儿：付款号没补上，POS API 一定拒绝退款。 */
const REFUND_SETTLE_WAIT_MS = 10_000;
/** 总部关开关后，手上这笔付款超过这么久没动静就当作已经结束，删掉令牌。 */
const OPEN_CHECKOUT_MAX_IDLE_MS = 15 * 60_000;

/** 归属还没登记好时 POS API 回的 403；适配器把它当瞬时错误，页面继续等。 */
export const SQUARE_DIRECT_ORIGIN_PENDING = "SQUARE_DIRECT_ORIGIN_PENDING";
const SQUARE_DIRECT_RATE_LIMITED = "SQUARE_DIRECT_RATE_LIMITED";

const SCOPE_FORBIDDEN_CODES = new Set(["DEVICE_SCOPE_FORBIDDEN", "SQUARE_CHECKOUT_SCOPE_CONFLICT"]);
const FINAL_PAYMENT_STATUSES = new Set(["COMPLETED", "CANCELED", "FAILED", "REJECTED"]);

export type SquareDirectRefreshResult = Readonly<{
  outcome: "refreshed" | "disabled" | "failed";
  code: string | null;
}>;

/** 给设置页看的状态，不含令牌。 */
export type SquareDirectView = Readonly<{
  /** 设备没注册，或设备号太长 / 不含门店号，不能直连。 */
  supported: boolean;
  enabled: boolean;
  serverState: SquareDirectServerState;
  serverCheckedAtIso: string | null;
  credentialValidUntilIso: string | null;
  pendingCount: number;
}>;

export type SquareDirectGatewayDependencies = Readonly<{
  /** 领令牌、登记归属用的 POS API 客户端。 */
  api: HbposTransport;
  /** 直连 Square 专用，和 POS API 的网络层分开。 */
  http: SquareDirectHttpClient;
  credentials: SquareDirectCredentialStore;
  state: SquareDirectStatePort;
  device: SquareDirectDevice | null;
  nowMs?: () => number;
  sleep?: (delayMs: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
  report?: SquareDirectReporter;
}>;

/**
 * 大屏收银直连 Square（默认关闭）。包在 Square 适配器和 POS API 网络层之间：
 * 本机开关打开、有没过期的令牌、不在冷却期时，五种收款请求先直接发给 Square；
 * 没拿到明确结果就把**同一个请求**交给 POS API，行为和没有直连时一样。
 *
 * 不会重复扣款：创建结账改走 POS API 时用的是同一个幂等键和同样的请求体，Square 只会建一笔；
 * 查询和取消换一条路重发也不会产生新的扣款。
 *
 * 销售和分期共用一个实例，冷却、令牌和待登记清单才能一致。
 */
export class SquareDirectGateway {
  private readonly nowMs: () => number;
  private readonly sleep: (delayMs: number, signal?: AbortSignal) => Promise<void>;
  private readonly random: () => number;
  private readonly registrar: SquareDirectRegistrar;
  private settings: SquareDirectSettings = DEFAULT_SQUARE_DIRECT_SETTINGS;
  /** 连不上 Square（断网、超时、5xx）之后先走 POS API。POS API 也连不上时提前结束，见 {@link request}。 */
  private networkCooldownUntilMs = 0;
  /** Square 明确拒绝（限流、不认令牌）之后不再请求，到点才恢复。 */
  private rejectedUntilMs = 0;
  private lastRefreshAttemptAtMs: number | null = null;
  private refreshing: Promise<SquareDirectRefreshResult> | null = null;
  /** 直连建的、还没看到结果的结账。总部关开关时，要等它们结束再删令牌。 */
  private readonly openCheckouts = new Map<string, Readonly<{ paymentId: string | null; seenAtMs: number }>>();
  private removeCredentialsWhenIdle = false;
  private readonly listeners = new Set<() => void>();

  public constructor(private readonly input: SquareDirectGatewayDependencies) {
    this.nowMs = input.nowMs ?? Date.now;
    this.sleep = input.sleep ?? abortableDelay;
    this.random = input.random ?? Math.random;
    this.registrar = new SquareDirectRegistrar({
      api: input.api,
      state: input.state,
      device: input.device,
      nowMs: this.nowMs,
      sleep: this.sleep,
      onServerDisabled: () => void this.serverDisabled(),
      report: input.report,
    });
    this.registrar.subscribe(() => this.notify());
  }

  /** 启动时读开关和待登记清单，清掉不该留着的令牌。任何失败都只是不直连，绝不影响启动。 */
  public async initialize(): Promise<void> {
    try {
      this.settings = await this.input.state.loadSettings();
      await this.registrar.initialize();
    } catch {
      this.report({ operation: "initialize", outcome: "failed", reason: "storage" });
    }
    if (this.settings.enabled && this.input.device && this.settings.serverState !== "disabled") {
      await this.input.credentials.purgeUnusable();
    } else {
      await this.input.credentials.removeAll();
    }
  }

  /** 包住 POS API 的网络层，交给 Square 适配器使用。 */
  public wrap(relay: HbposTransport): HbposTransport {
    return {
      request: <T>(request: HbposTransportRequest) =>
        this.request(relay, request) as Promise<HbposTransportResponse<T>>,
    };
  }

  /** 本机开关打开且设备号可用：新付款可能绕过 POS API 直接扣款。 */
  public isEnabled(): boolean {
    return this.settings.enabled && this.input.device !== null;
  }

  /** 新付款首次落库前取引用号。开关没开、或这台设备的设备号不合规，返回 null，按旧格式走 POS API。 */
  public referenceForNewAttempt(attemptId: string): string | null {
    return this.settings.enabled && this.input.device
      ? createSquareDirectReference({ ...this.input.device, attemptId })
      : null;
  }

  /**
   * 进付款页时在后台调用，不挡收银：该重领令牌就重领，再补登遗留的结账。
   * environment 为 null 表示现在没在用 Square，只补登。
   */
  public async warmUp(environment: SquareEnvironmentName | null): Promise<void> {
    if (environment && this.settings.enabled && this.input.device) {
      const credential = await this.input.credentials.load(environment);
      const stale =
        !credential || this.elapsed(credential.issuedAtMs) >= SQUARE_DIRECT_REFRESH_INTERVAL_MS;
      const due =
        this.lastRefreshAttemptAtMs === null ||
        this.elapsed(this.lastRefreshAttemptAtMs) >= SQUARE_DIRECT_REFRESH_SPACING_MS;
      if (stale && due) await this.refresh(environment);
    }
    // 补登不看本机开关：钱已经收了，关了开关也要补上，不然退不了款。
    await this.registrar.flush();
  }

  /** 向 POS API 领一次令牌。设置页的「重新领取」和打开开关时直接调用，不受自动领取的间隔限制。 */
  public refresh(environment: SquareEnvironmentName): Promise<SquareDirectRefreshResult> {
    this.refreshing ??= this.refreshOnce(environment).finally(() => {
      this.refreshing = null;
      this.notify();
    });
    return this.refreshing;
  }

  /** 关闭时立即删掉令牌；有付款没结果时设置页不允许改，所以这里不用等。 */
  public async setEnabled(enabled: boolean): Promise<void> {
    if (enabled && !this.isSupported()) throw new Error("SQUARE_DIRECT_DEVICE_UNSUPPORTED");
    const next: SquareDirectSettings = Object.freeze({ ...this.settings, enabled });
    // 打开要先存成功再生效；关闭则先生效，存不进去也不能继续直连。
    if (enabled) {
      await this.input.state.saveSettings(next);
      this.settings = next;
    } else {
      this.settings = next;
      await this.input.credentials.removeAll();
      await this.input.state.saveSettings(next);
    }
    this.notify();
  }

  public async view(environment: SquareEnvironmentName | null): Promise<SquareDirectView> {
    const credential = environment && this.settings.enabled
      ? await this.input.credentials.load(environment)
      : null;
    return Object.freeze({
      supported: this.isSupported(),
      enabled: this.settings.enabled,
      serverState: this.settings.serverState,
      serverCheckedAtIso: this.settings.serverCheckedAtIso,
      credentialValidUntilIso: credential ? new Date(credential.validUntilMs).toISOString() : null,
      pendingCount: this.registrar.pendingCount,
    });
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private async request(
    relay: HbposTransport,
    request: HbposTransportRequest,
  ): Promise<HbposTransportResponse<unknown>> {
    // 开关没开、也没有要补登的：原样转交，和没有这一层时完全一样。
    if (!this.settings.enabled && this.registrar.pendingCount === 0) return relay.request(request);
    const startedAtMs = this.nowMs();
    const route = parseSquareDirectRoute(request);
    if (!route) {
      await this.settleBeforeRefund(request);
      return relay.request(this.withRemainingTimeout(request, startedAtMs));
    }
    const skippedDirect = this.nowMs() < this.networkCooldownUntilMs;
    const direct = await this.tryDirect(route, request);
    if (direct) return direct;
    try {
      return await this.relay(relay, route, request, startedAtMs);
    } catch (error) {
      if (!isPosApiUnreachable(error)) throw error;
      // POS API 也连不上，再躲着 Square 就两条路都不通了：提前结束冷却，下一次查询先直连。
      // 冷却比付款页的等待时间还长，不结束的话，顾客付完款也查不到结果。
      this.networkCooldownUntilMs = 0;
      if (!skippedDirect) throw error;
      // 这次还没试过直连，现在补试一次。收银员点的取消没有下一轮，不能留到以后。
      const retried = await this.tryDirect(route, this.withRemainingTimeout(request, startedAtMs));
      if (retried) return retried;
      throw error;
    }
  }

  /** 直连拿到明确的成功结果才返回；返回 null 表示这次没直连或没成功，由调用方改走 POS API。 */
  private async tryDirect(
    route: SquareDirectRoute,
    request: HbposTransportRequest,
  ): Promise<HbposTransportResponse<unknown> | null> {
    if (!this.mayTryDirect(route)) return null;
    const credential = await this.input.credentials.load(route.environment);
    if (!credential) return null;
    const limitMs =
      route.kind === "create" ? SQUARE_DIRECT_CREATE_TIMEOUT_MS : SQUARE_DIRECT_QUERY_TIMEOUT_MS;
    // 受控恢复有总时限：直连最多用一半，给 POS API 留出时间。
    const timeoutMs =
      request.timeoutMs === undefined
        ? limitMs
        : Math.min(limitMs, Math.floor(request.timeoutMs / 2));
    if (timeoutMs <= 0) return null;

    const sent = await this.send(route, credential, timeoutMs, request.signal);
    if (sent.kind !== "response") {
      if (request.signal?.aborted) throw requestAborted();
      // 断网或超时：请求可能已经到了 Square，这里不下结论，用同一个请求改走 POS API。
      // 总时限快用完时只分到一小段时间，这样的超时说明不了 Square 有问题，不进入冷却。
      if (sent.kind === "network" || timeoutMs >= limitMs) this.startNetworkCooldown();
      this.reportFallback(route, sent.kind, null);
      return null;
    }
    const { status, body } = sent.response;
    if (status >= 200 && status < 300) {
      const data = await this.acceptSuccess(route, body);
      if (data) return { status, data: { success: true, data } };
      // 2xx 却读不出结账或付款：不当成功。创建时 POS API 用同一个幂等键能拿回原来那笔。
      this.reportFallback(route, "unreadable-response", status);
      return null;
    }
    await this.handleRejection(route, credential, status, request.signal);
    return null;
  }

  private mayTryDirect(route: SquareDirectRoute): boolean {
    const nowMs = this.nowMs();
    if (
      !this.settings.enabled ||
      !this.input.device ||
      nowMs < this.networkCooldownUntilMs ||
      nowMs < this.rejectedUntilMs
    ) {
      return false;
    }
    if (route.kind !== "create") return true;
    // 引用号不是本机格式的（开关打开前建的付款、分期的旧格式）：直连建了也登记不上归属，只走 POS API。
    return (
      this.settings.serverState !== "disabled" &&
      (route.request.referenceId ?? "")
        .toLowerCase()
        .startsWith(`${this.input.device.deviceCode.toLowerCase()}-`)
    );
  }

  private async send(
    route: SquareDirectRoute,
    credential: SquareDirectCredential,
    timeoutMs: number,
    signal: AbortSignal | undefined,
  ): Promise<
    | Readonly<{ kind: "response"; response: SquareDirectHttpResponse }>
    | Readonly<{ kind: "network" | "timeout" }>
  > {
    const controller = new AbortController();
    const timer = new AbortController();
    const abort = () => controller.abort();
    if (signal?.aborted) return { kind: "network" };
    signal?.addEventListener("abort", abort, { once: true });
    try {
      // 不只靠 fetch 响应取消：到点就往下走，晚到的响应直接丢掉。
      return await Promise.race([
        this.input
          .http(buildSquareDirectRequest(route), credential.accessToken, controller.signal)
          .then(
            (response) => ({ kind: "response", response }) as const,
            () => ({ kind: "network" }) as const,
          ),
        this.sleep(timeoutMs, timer.signal).then(() => ({ kind: "timeout" }) as const),
      ]);
    } finally {
      signal?.removeEventListener("abort", abort);
      controller.abort();
      timer.abort();
    }
  }

  private async acceptSuccess(
    route: SquareDirectRoute,
    body: unknown,
  ): Promise<SquareCheckoutStatusResponse | SquarePaymentStatusDto | null> {
    if (route.kind === "get-payment") {
      const payment = mapSquarePaymentResponse(body);
      if (payment?.paymentId !== route.paymentId) return null;
      if (FINAL_PAYMENT_STATUSES.has((payment.status ?? "").toUpperCase())) {
        this.closeCheckoutByPayment(route.paymentId);
      }
      return payment;
    }
    const checkout = mapSquareCheckoutResponse(route.environment, body);
    const checkoutId = checkout?.checkoutId;
    if (!checkout || !checkoutId) return null;
    if (route.kind !== "create" && checkoutId !== route.checkoutId) return null;
    const status = (checkout.status ?? "").toUpperCase();
    const paymentId = checkout.paymentIds?.[0] ?? null;
    if (status === "CANCELED") this.closeCheckout(checkoutId);
    else this.openCheckouts.set(checkoutId, { paymentId, seenAtMs: this.nowMs() });

    if (route.kind === "create") {
      await this.registrar.checkoutCreated(route.environment, checkoutId);
      this.report({ operation: "create", outcome: "succeeded", environment: route.environment, checkoutId });
    }
    // 已完成但还没带付款号：这次先不记，之后再查带上付款号时再记，否则按付款号找不到这一笔。
    if (status === "COMPLETED" && paymentId) {
      await this.registrar.checkoutCompleted(route.environment, checkoutId, paymentId);
    }
    return checkout;
  }

  private async handleRejection(
    route: SquareDirectRoute,
    credential: SquareDirectCredential,
    status: number,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    this.reportFallback(route, "http", status);
    if (status === 429) {
      this.stopDirectFor(SQUARE_DIRECT_NETWORK_COOLDOWN_MS);
      if (route.kind === "get-checkout" || route.kind === "get-payment") {
        // POS API 用的是同一个令牌，马上改走也会被限流：这一轮跳过，页面 2 秒后会再查。
        throw new HbposApiError("Square is rate limiting requests.", {
          kind: "http",
          status: 429,
          code: SQUARE_DIRECT_RATE_LIMITED,
        });
      }
      // 创建和取消不能跳过：随机等 1 到 2 秒再走 POS API。
      await this.sleep(1_000 + Math.floor(this.random() * 1_000), signal);
      if (signal?.aborted) throw requestAborted();
      return;
    }
    if (status === 408 || status >= 500) {
      this.startNetworkCooldown();
      return;
    }
    // 付款详情回 403 多半是令牌缺读权限，「关闭」要什么权限官方没写；结账接口用同一个令牌是通的，不能因此删令牌。
    const tokenRejected =
      status === 401 ||
      (status === 403 && route.kind !== "get-payment" && route.kind !== "dismiss");
    if (!tokenRejected) return;
    this.stopDirectFor(SQUARE_DIRECT_AUTH_COOLDOWN_MS);
    // 请求途中可能刚好领到了新令牌，只删被拒的那一个。
    const current = await this.input.credentials.load(credential.environment);
    if (current === null || current.accessToken === credential.accessToken) {
      await this.input.credentials.remove(credential.environment);
    }
    this.notify();
  }

  private async relay(
    relay: HbposTransport,
    route: SquareDirectRoute,
    request: HbposTransportRequest,
    startedAtMs: number,
  ): Promise<HbposTransportResponse<unknown>> {
    const unsettled = this.unsettledFor(route);
    if (unsettled) {
      // POS API 按「门店 + 设备」校验归属，先让登记做完，否则一定回 403。
      const remainingMs = this.withRemainingTimeout(request, startedAtMs).timeoutMs;
      await this.registrar.settleWithin(
        unsettled,
        remainingMs === undefined
          ? SQUARE_DIRECT_ORIGIN_WAIT_MS
          : Math.min(SQUARE_DIRECT_ORIGIN_WAIT_MS, Math.floor(remainingMs / 2)),
        request.signal,
      );
    }
    try {
      const response = await relay.request(this.withRemainingTimeout(request, startedAtMs));
      this.observeRelayedCheckout(route, response.data);
      return response;
    } catch (error) {
      if (
        error instanceof HbposApiError &&
        error.status === 403 &&
        SCOPE_FORBIDDEN_CODES.has(error.code ?? "") &&
        unsettled
      ) {
        // 归属还没登记好造成的 403 不是「这笔不是你的」。当成瞬时错误，页面继续等，
        // 否则顾客还在刷卡，付款就被送进恢复中心了。
        // 看的是发请求之前的状态：登记可能正好在这期间完成，403 却是完成之前判的。
        throw new HbposApiError("Square checkout origin is not registered yet.", {
          kind: "http",
          status: 503,
          code: SQUARE_DIRECT_ORIGIN_PENDING,
        });
      }
      throw error;
    }
  }

  /** 改走 POS API 后会受归属影响的那条记录。查付款还要求付款号已经补上。 */
  private unsettledFor(route: SquareDirectRoute): SquareDirectPendingCheckout | null {
    if (route.kind === "create") return null;
    if (route.kind === "get-payment") {
      return this.registrar.findByPayment(route.environment, route.paymentId);
    }
    const item = this.registrar.findByCheckout(route.environment, route.checkoutId);
    return item?.needsOrigin ? item : null;
  }

  /** 发起退款前，先把这笔付款的归属和付款号补上。 */
  private async settleBeforeRefund(request: HbposTransportRequest): Promise<void> {
    if (request.method !== "POST" || request.url !== "/api/v1/square/refunds") return;
    const data = request.data as Readonly<{ paymentId?: unknown }> | undefined;
    if (typeof data?.paymentId !== "string") return;
    const item =
      this.registrar.findByPayment("Production", data.paymentId) ??
      this.registrar.findByPayment("Sandbox", data.paymentId);
    if (!item) return;
    await this.registrar.settleWithin(
      item,
      request.timeoutMs === undefined
        ? REFUND_SETTLE_WAIT_MS
        : Math.min(REFUND_SETTLE_WAIT_MS, Math.floor(request.timeoutMs / 2)),
      request.signal,
    );
  }

  /** 直连建的结账后来由 POS API 查到了结果，同样算结束。 */
  private observeRelayedCheckout(route: SquareDirectRoute, data: unknown): void {
    if (route.kind === "create" || this.openCheckouts.size === 0) return;
    const body = (data as HbposEnvelope<Readonly<{ status?: string | null }>> | null)?.data;
    const status = (body?.status ?? "").toUpperCase();
    if (route.kind === "get-payment") {
      if (FINAL_PAYMENT_STATUSES.has(status)) this.closeCheckoutByPayment(route.paymentId);
    } else if (status === "CANCELED") {
      this.closeCheckout(route.checkoutId);
    }
  }

  private async refreshOnce(environment: SquareEnvironmentName): Promise<SquareDirectRefreshResult> {
    this.lastRefreshAttemptAtMs = this.nowMs();
    let credential: SquareDirectCredentialResponse;
    try {
      const response = await this.input.api.request<HbposEnvelope<SquareDirectCredentialResponse>>({
        method: "POST",
        url: "/api/v1/square/direct-credential",
        data: { environment },
        timeoutMs: 15_000,
      });
      credential = unwrapHbposEnvelope(response.data);
    } catch (error) {
      const code = error instanceof HbposApiError ? (error.code ?? null) : null;
      const httpStatus = error instanceof HbposApiError ? (error.status ?? null) : null;
      if (code === SQUARE_DIRECT_DISABLED) {
        await this.serverDisabled();
        this.report({ operation: "refresh", outcome: "disabled", environment, reason: code, httpStatus });
        return { outcome: "disabled", code };
      }
      // 断网、限流、没配令牌：保持原状，旧令牌没过期就继续用。
      this.report({ operation: "refresh", outcome: "failed", environment, reason: code ?? "unexpected", httpStatus });
      return { outcome: "failed", code };
    }
    const validUntilMs = Date.parse(credential.validUntil ?? "");
    const saved =
      credential.environment?.toLowerCase() === environment.toLowerCase() &&
      Number.isFinite(validUntilMs) &&
      (await this.input.credentials.save(environment, credential.accessToken ?? "", validUntilMs));
    // 领取或写入期间本机开关被关掉：刚存下的也要删。
    if (!this.settings.enabled) {
      await this.input.credentials.removeAll();
      return { outcome: "failed", code: null };
    }
    await this.saveServerState("enabled");
    this.removeCredentialsWhenIdle = false;
    if (!saved) {
      // 回包不对、已经过期（多半是本机时间不准），或加密存储写不进去：不直连，走 POS API。
      this.report({ operation: "refresh", outcome: "failed", environment, reason: "not-saved" });
      return { outcome: "failed", code: "SQUARE_DIRECT_NOT_SAVED" };
    }
    this.networkCooldownUntilMs = 0;
    this.rejectedUntilMs = 0;
    this.report({ operation: "refresh", outcome: "succeeded", environment });
    return { outcome: "refreshed", code: null };
  }

  /** 总部关了门店开关：马上停止新建直连；令牌等手上的付款有结果再删，让它们能正常查完。 */
  private async serverDisabled(): Promise<void> {
    this.removeCredentialsWhenIdle = true;
    await this.saveServerState("disabled");
    await this.removeCredentialsIfIdle();
    this.notify();
  }

  private async saveServerState(serverState: SquareDirectServerState): Promise<void> {
    this.settings = Object.freeze({
      ...this.settings,
      serverState,
      serverCheckedAtIso: new Date(this.nowMs()).toISOString(),
    });
    try {
      await this.input.state.saveSettings(this.settings);
    } catch {
      this.report({ operation: "settings-save", outcome: "failed", reason: "storage" });
    }
  }

  private async removeCredentialsIfIdle(): Promise<void> {
    if (!this.removeCredentialsWhenIdle) return;
    for (const [checkoutId, open] of this.openCheckouts) {
      if (this.elapsed(open.seenAtMs) >= OPEN_CHECKOUT_MAX_IDLE_MS) this.openCheckouts.delete(checkoutId);
    }
    if (this.openCheckouts.size > 0) return;
    this.removeCredentialsWhenIdle = false;
    await this.input.credentials.removeAll();
  }

  private closeCheckout(checkoutId: string): void {
    this.openCheckouts.delete(checkoutId);
    void this.removeCredentialsIfIdle();
  }

  private closeCheckoutByPayment(paymentId: string): void {
    for (const [checkoutId, open] of this.openCheckouts) {
      if (open.paymentId === paymentId) this.openCheckouts.delete(checkoutId);
    }
    void this.removeCredentialsIfIdle();
  }

  private isSupported(): boolean {
    return (
      this.input.device !== null &&
      createSquareDirectReference({
        ...this.input.device,
        attemptId: "00000000-0000-4000-8000-000000000000",
      }) !== null
    );
  }

  /** 直连和等登记用掉的时间从总时限里扣，改走 POS API 不能重新拿到完整时限。 */
  private withRemainingTimeout(
    request: HbposTransportRequest,
    startedAtMs: number,
  ): HbposTransportRequest {
    if (request.timeoutMs === undefined) return request;
    const spentMs = Math.max(0, this.nowMs() - startedAtMs);
    if (spentMs === 0) return request;
    const timeoutMs = Math.ceil(request.timeoutMs - spentMs);
    if (timeoutMs <= 0) {
      throw new HbposApiError("Square request timed out.", {
        kind: "transport",
        code: "NO_HTTP_RESPONSE",
        networkCode: "ECONNABORTED",
      });
    }
    return { ...request, timeoutMs };
  }

  private startNetworkCooldown(): void {
    this.networkCooldownUntilMs = this.nowMs() + SQUARE_DIRECT_NETWORK_COOLDOWN_MS;
  }

  private stopDirectFor(durationMs: number): void {
    this.rejectedUntilMs = Math.max(this.rejectedUntilMs, this.nowMs() + durationMs);
  }

  private elapsed(sinceMs: number): number {
    const elapsedMs = this.nowMs() - sinceMs;
    return elapsedMs < 0 ? Number.POSITIVE_INFINITY : elapsedMs;
  }

  private reportFallback(route: SquareDirectRoute, reason: string, httpStatus: number | null): void {
    this.report({
      operation: route.kind,
      outcome: "fallback",
      environment: route.environment,
      reason,
      httpStatus,
      checkoutId: "checkoutId" in route ? route.checkoutId : null,
    });
  }

  private report(event: SquareDirectEvent): void {
    reportSquareDirect(this.input.report, event);
  }

  private notify(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // 设置页的刷新失败不影响收款。
      }
    }
  }
}

/** POS API 没有回应，或前面的网关替它回了 5xx（不是我们的格式）。 */
function isPosApiUnreachable(error: unknown): boolean {
  return (
    error instanceof HbposApiError &&
    (error.code === "NO_HTTP_RESPONSE" ||
      (error.apiEnvelope === false && (error.status ?? 0) >= 500))
  );
}

function requestAborted(): HbposApiError {
  return new HbposApiError("Hbpos request was cancelled.", {
    kind: "transport",
    code: "REQUEST_ABORTED",
  });
}

function abortableDelay(delayMs: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
