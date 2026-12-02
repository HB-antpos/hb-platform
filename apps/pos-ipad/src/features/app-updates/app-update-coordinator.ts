import type {
  PosIpadUpdateClientMetadata,
  PosIpadUpdatePolicyRemotePort,
} from "./hbpos-pos-ipad-update-api";

import {
  deriveNewTransactionGate,
  normalizePosIpadUpdatePolicy,
  type NewTransactionGate,
  type PosIpadUpdatePolicy,
  type PosIpadUpdatePolicyStorePort,
} from "@/core/contracts/app-updates";

/** timer = 运行期间的定时后台检查（收银平板常驻前台，只靠回前台检查会一整天都查不到新版本）。 */
export type AppUpdateRefreshReason =
  | "startup"
  | "foreground"
  | "network"
  | "timer";

export type AppUpdateRefreshResult = Readonly<{
  reason: AppUpdateRefreshReason;
  source: "remote" | "memory" | "cache" | "unchecked";
  gate: NewTransactionGate;
}>;

/**
 * 「未结付款 / 需恢复」具体卡在哪本账、哪类记录。只用于界面说明与中心日志诊断，不参与是否放行的判断。
 * 这些记录多数不会出现在支付恢复中心的列表里（如 Linkly 待确认、礼券撤销、分期 / 退货账本），
 * 不写明的话店员只看到「请先完成当前交易或支付恢复」却找不到任何没完成的东西。
 */
export const APP_UPDATE_RESTART_BLOCK_DETAILS = [
  "payment-draft-recovery",
  "payment-voucher-reversal",
  "payment-linkly-ack",
  "payment-check-failed",
  "installment-payment",
  "installment-lifecycle",
  "installment-ack",
  "installment-parked",
  "installment-check-failed",
  "return-recovery",
  "return-check-failed",
] as const;

export type AppUpdateRestartBlockDetail =
  (typeof APP_UPDATE_RESTART_BLOCK_DETAILS)[number];

export type AppUpdateRestartSafetySnapshot = Readonly<{
  hasActiveCart: boolean;
  hasUnresolvedPayment: boolean;
  hasPendingDurableWrite: boolean;
  hasRecoveryRequired: boolean;
  hasCatalogRefreshInFlight: boolean;
  hasSyncOrAuditInFlight: boolean;
  hasFulfilmentInFlight: boolean;
  /** 可选：拦截的具体来源，按检查顺序排列。 */
  blockingDetails?: readonly AppUpdateRestartBlockDetail[];
}>;

export type AppUpdateRestartDecision =
  | Readonly<{ canRestart: true; reason: null }>
  | Readonly<{
      canRestart: false;
      /** 只在 unresolved-payment / recovery-required 时可能有值：具体是哪本账拦住的。 */
      detail?: AppUpdateRestartBlockDetail | null;
      reason:
        | "active-cart"
        | "unresolved-payment"
        | "pending-durable-write"
        | "recovery-required"
        | "catalog-refresh-in-flight"
        | "sync-audit-in-flight"
        | "fulfilment-in-flight"
        | "restart-unavailable"
        | "invalid-safety-snapshot";
    }>;

export interface AppUpdateRestartPort {
  getSafetySnapshot():
    | AppUpdateRestartSafetySnapshot
    | Promise<AppUpdateRestartSafetySnapshot>;
  restart(): Promise<void>;
}

export type AppUpdateCoordinatorOptions = Readonly<{
  metadata: PosIpadUpdateClientMetadata;
  policyStore: PosIpadUpdatePolicyStorePort;
  remote: PosIpadUpdatePolicyRemotePort;
  restart?: AppUpdateRestartPort;
}>;

export type AppUpdateGateListener = (gate: NewTransactionGate) => void;

/**
 * 启动、回到前台和网络恢复都复用同一个检查，防止并发请求交错把较旧策略覆盖为较新策略。
 * 刷新失败时优先保留已验证的内存策略；仅冷启动无策略且缓存不可用时进入 unchecked。
 * 所有状态下恢复流程都不受新交易门禁限制。
 */
export class AppUpdateCoordinator {
  private policy: PosIpadUpdatePolicy | null = null;
  private gate: NewTransactionGate = deriveNewTransactionGate(null);
  private inFlight: Promise<AppUpdateRefreshResult> | null = null;
  private restartInFlight: Promise<AppUpdateRestartDecision> | null = null;
  private readonly listeners = new Set<AppUpdateGateListener>();

  public constructor(private readonly options: AppUpdateCoordinatorOptions) {}

  public getGate(): NewTransactionGate {
    return this.gate;
  }

  public getPolicy(): PosIpadUpdatePolicy | null {
    return this.policy;
  }

  public subscribe(listener: AppUpdateGateListener): () => void {
    this.listeners.add(listener);
    this.notify(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public refreshOnStartup(): Promise<AppUpdateRefreshResult> {
    return this.refresh("startup");
  }

  public refreshOnForeground(): Promise<AppUpdateRefreshResult> {
    return this.refresh("foreground");
  }

  public refreshOnNetworkAvailable(): Promise<AppUpdateRefreshResult> {
    return this.refresh("network");
  }

  public refreshOnTimer(): Promise<AppUpdateRefreshResult> {
    return this.refresh("timer");
  }

  public refresh(reason: AppUpdateRefreshReason): Promise<AppUpdateRefreshResult> {
    if (this.inFlight) return this.inFlight;
    const operation = this.refreshOnce(reason).finally(() => {
      if (this.inFlight === operation) this.inFlight = null;
    });
    this.inFlight = operation;
    return operation;
  }

  public restartIfSafe(): Promise<AppUpdateRestartDecision> {
    if (this.restartInFlight) return this.restartInFlight;
    const operation = this.restartOnce().finally(() => {
      if (this.restartInFlight === operation) this.restartInFlight = null;
    });
    this.restartInFlight = operation;
    return operation;
  }

  private async restartOnce(): Promise<AppUpdateRestartDecision> {
    const restart = this.options.restart;
    if (!restart) {
      return Object.freeze({ canRestart: false, reason: "restart-unavailable" });
    }
    let snapshot: AppUpdateRestartSafetySnapshot;
    try {
      snapshot = await restart.getSafetySnapshot();
    } catch {
      return Object.freeze({
        canRestart: false,
        reason: "invalid-safety-snapshot",
      });
    }
    const decision = decideAppUpdateRestart(snapshot);
    if (!decision.canRestart) return decision;
    await restart.restart();
    return decision;
  }

  private async refreshOnce(
    reason: AppUpdateRefreshReason,
  ): Promise<AppUpdateRefreshResult> {
    try {
      const policy = normalizePosIpadUpdatePolicy(
        await this.options.remote.getPolicy(this.options.metadata),
      );
      this.apply(policy);
      try {
        await this.options.policyStore.save(policy);
      } catch {
        // 本次策略来自已验证的远端响应，缓存失败不应把已知门禁重新放宽。
      }
      return Object.freeze({ reason, source: "remote", gate: this.gate });
    } catch {
      if (this.policy !== null) {
        return Object.freeze({
          reason,
          source: "memory",
          gate: this.gate,
        });
      }
      const cached = await this.readCachedPolicy();
      this.apply(cached);
      return Object.freeze({
        reason,
        source: cached ? "cache" : "unchecked",
        gate: this.gate,
      });
    }
  }

  private async readCachedPolicy(): Promise<PosIpadUpdatePolicy | null> {
    try {
      const cached = await this.options.policyStore.get();
      return cached === null ? null : normalizePosIpadUpdatePolicy(cached);
    } catch {
      return null;
    }
  }

  private apply(policy: PosIpadUpdatePolicy | null): void {
    this.policy = policy;
    this.gate = deriveNewTransactionGate(policy);
    for (const listener of this.listeners) {
      this.notify(listener);
    }
  }

  private notify(listener: AppUpdateGateListener): void {
    try {
      listener(this.gate);
    } catch {
      // UI 订阅者故障不能影响全局交易门禁或其他订阅者。
    }
  }
}

export function decideAppUpdateRestart(
  snapshot: AppUpdateRestartSafetySnapshot,
): AppUpdateRestartDecision {
  if (!isSafetySnapshot(snapshot)) {
    return Object.freeze({
      canRestart: false,
      reason: "invalid-safety-snapshot",
    });
  }
  if (snapshot.hasActiveCart) {
    return Object.freeze({ canRestart: false, reason: "active-cart" });
  }
  if (snapshot.hasUnresolvedPayment) {
    return Object.freeze({
      canRestart: false,
      reason: "unresolved-payment",
      ...detailField(snapshot, PAYMENT_DETAIL_PREFIXES),
    });
  }
  if (snapshot.hasPendingDurableWrite) {
    return Object.freeze({
      canRestart: false,
      reason: "pending-durable-write",
    });
  }
  if (snapshot.hasRecoveryRequired) {
    return Object.freeze({
      canRestart: false,
      reason: "recovery-required",
      ...detailField(snapshot, RETURN_DETAIL_PREFIXES),
    });
  }
  if (snapshot.hasCatalogRefreshInFlight) {
    return Object.freeze({
      canRestart: false,
      reason: "catalog-refresh-in-flight",
    });
  }
  if (snapshot.hasSyncOrAuditInFlight) {
    return Object.freeze({
      canRestart: false,
      reason: "sync-audit-in-flight",
    });
  }
  if (snapshot.hasFulfilmentInFlight) {
    return Object.freeze({
      canRestart: false,
      reason: "fulfilment-in-flight",
    });
  }
  return Object.freeze({ canRestart: true, reason: null });
}

function isSafetySnapshot(
  value: unknown,
): value is AppUpdateRestartSafetySnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const snapshot = value as Record<string, unknown>;
  return (
    typeof snapshot.hasActiveCart === "boolean" &&
    typeof snapshot.hasUnresolvedPayment === "boolean" &&
    typeof snapshot.hasPendingDurableWrite === "boolean" &&
    typeof snapshot.hasRecoveryRequired === "boolean" &&
    typeof snapshot.hasCatalogRefreshInFlight === "boolean" &&
    typeof snapshot.hasSyncOrAuditInFlight === "boolean" &&
    typeof snapshot.hasFulfilmentInFlight === "boolean" &&
    Object.keys(snapshot).every((key) =>
      [
        "hasActiveCart",
        "hasUnresolvedPayment",
        "hasPendingDurableWrite",
        "hasRecoveryRequired",
        "hasCatalogRefreshInFlight",
        "hasSyncOrAuditInFlight",
        "hasFulfilmentInFlight",
        "blockingDetails",
      ].includes(key),
    ) &&
    (snapshot.blockingDetails === undefined ||
      (Array.isArray(snapshot.blockingDetails) &&
        snapshot.blockingDetails.every(isBlockDetail)))
  );
}

const PAYMENT_DETAIL_PREFIXES = ["payment-", "installment-"] as const;
const RETURN_DETAIL_PREFIXES = ["return-"] as const;

function isBlockDetail(value: unknown): value is AppUpdateRestartBlockDetail {
  return (
    typeof value === "string" &&
    (APP_UPDATE_RESTART_BLOCK_DETAILS as readonly string[]).includes(value)
  );
}

/** 只有拿到具体来源时才带 detail 字段，保持原有决策对象形状不变。 */
function detailField(
  snapshot: AppUpdateRestartSafetySnapshot,
  prefixes: readonly string[],
): Readonly<{ detail?: AppUpdateRestartBlockDetail }> {
  const detail = firstDetail(snapshot, prefixes);
  return detail ? { detail } : {};
}

function firstDetail(
  snapshot: AppUpdateRestartSafetySnapshot,
  prefixes: readonly string[],
): AppUpdateRestartBlockDetail | null {
  return (
    snapshot.blockingDetails?.find((detail) =>
      prefixes.some((prefix) => detail.startsWith(prefix)),
    ) ?? null
  );
}
