import type {
  AuditRepositoryPort,
  CartSnapshot,
  HeldOrderActor,
  HeldOrderRecordRepositoryPort,
  HeldOrderScope,
  HeldOrderSummary,
  PricingCartStateSnapshot,
  RecallActiveBinding,
} from "@/core/contracts";
import { auditActorPayload } from "@/core/contracts";
import type { AuditEventDraft } from "@hb/pos-domain/core/contracts/order";

export const HOLD_ORDER_PERMISSION =
  "Permissions.PosTerminal.Sales.HoldOrder";
export const RECALL_LIST_PERMISSION =
  "Permissions.PosTerminal.Sales.RecallOrder";
export const RECALL_RESTORE_PERMISSION =
  "Permissions.PosTerminal.History.Recall";

export type HeldOrderIdentity = Readonly<{
  storeCode: string;
  deviceCode: string;
  cashierId: string;
  cashierName: string;
  userGuid: string | null;
}>;

export type ActivePricingCartSnapshot = Readonly<{
  sessionRevision: number;
  pricingState: PricingCartStateSnapshot;
  cart: CartSnapshot;
  recallBinding: RecallActiveBinding | null;
  terminalRecoveryRequired: boolean;
}>;

/**
 * lease 只在 runExclusive 回调内有效；等待主管扫码时不占锁，授权成功后
 * 必须在 lease 内重新读取并校验，避免旧快照覆盖新扫码商品。
 */
export interface ActivePricingCartLeasePort {
  read(): ActivePricingCartSnapshot;
  blockForRecallRecovery(
    recallBinding: RecallActiveBinding,
  ): void | Promise<void>;
  replace(
    pricingState: PricingCartStateSnapshot,
    recallBinding: RecallActiveBinding | null,
  ): void | Promise<void>;
  setRecallBinding(
    recallBinding: RecallActiveBinding | null,
  ): void | Promise<void>;
}

export interface ActivePricingCartPort {
  runExclusive<T>(
    operation: (lease: ActivePricingCartLeasePort) => T | Promise<T>,
  ): Promise<T>;
}

/**
 * 授权票据只由组合根或主管授权 feature 管理。挂单 feature 不登录、不缓存、
 * 不记录任何 token 或 scope；上层在 callback 的 finally 内负责释放临时授权。
 */
export interface HeldOrderAuthorizationPort {
  authorizeAndRun<T>(
    input: Readonly<{
      permissionCode: string;
      action: "hold" | "list" | "recall" | "recover" | "release" | "delete";
    }>,
    operation: () => T | Promise<T>,
  ): Promise<
    | Readonly<{ authorized: true; value: T }>
    | Readonly<{ authorized: false }>
  >;
}

export type HeldOrdersOrchestratorOptions = Readonly<{
  repository: HeldOrderRecordRepositoryPort;
  activeCart: ActivePricingCartPort;
  authorization: HeldOrderAuthorizationPort;
  identity: HeldOrderIdentity;
  createId(): string;
  nowIso(): string;
  /**
   * 取单 / 删除 / 强制释放的员工审计（可选，缺省不写）。业务动作完成后旁路尽力追加，
   * 写入失败绝不改变动作结果；挂单本身的 ORDER_HOLD 仍随挂单事务原子写入。
   */
  audit?: Pick<AuditRepositoryPort, "append"> | undefined;
}>;

export type HeldOrderActionCode =
  | "held"
  | "recalled"
  | "recovered"
  | "released"
  | "deleted"
  | "authorization-denied"
  | "sale-mode-required"
  | "cart-empty"
  | "cart-not-empty"
  | "operation-in-progress"
  | "hold-failed"
  | "hold-committed-cart-not-cleared"
  | "hold-fence-not-cleared"
  | "terminal-fence-blocked"
  | "claim-failed"
  | "restore-failed"
  | "complete-failed"
  | "rollback-failed"
  | "release-failed"
  | "delete-failed"
  | "delete-shared-failed"
  | "load-failed"
  | "shared-prepared-awaiting-activation"
  | "shared-fence-held"
  | "shared-restore-failed"
  | "shared-conflict"
  | "shared-not-available"
  | "force-released"
  | "force-release-failed"
  | "force-release-unavailable"
  | "force-release-reason-required";

export type HeldOrderActionResult = Readonly<{
  ok: boolean;
  code: HeldOrderActionCode;
  holdId?: string;
}>;

/**
 * 跨设备共享挂单的远端 Pending 行（服务端 listPending 的视图投影）。
 * 只暴露列表所需字段，绝不携带 canonical 购物车 payload。
 */
export type SharedHeldOrderRemoteRow = Readonly<{
  holdGuid: string;
  deviceCode: string;
  cashierName: string;
  heldAtIso: string;
  lineCount: number;
  actualCents: number;
}>;

/** 本地挂单的共享发布状态（可选数据源；组合根未接线时 presenter 保守合并）。 */
export type SharedHeldOrderLocalShareRow = Readonly<{
  holdId: string;
  shareState: "NeedsEvaluation" | "PendingPublish" | "Published" | "Blocked";
  blockReason: string | null;
  requestedAtIso?: string | null | undefined;
  isSyntheticSharedClaim?: boolean | undefined;
}>;

export type SharedHeldOrderShareRequestOutcome =
  | "requested"
  | "already-requested"
  | "ineligible"
  | "not-found";

export type SharedHeldOrderTakeViewOutcome =
  | "restored"
  | "prepared-awaiting-activation"
  | "fence-held"
  | "conflict";

export type SharedHeldOrderTakeViewResult = Readonly<{
  ok: boolean;
  outcome: SharedHeldOrderTakeViewOutcome;
  holdGuid: string;
}>;

/**
 * 共享挂单视图端口：presenter 只依赖该端口，绝不在此层伪造持久能力。
 * 组合根负责把 shared coordinator/API 适配进来；forceRelease 未接线时
 * UI 不显示入口，presenter 返回 force-release-unavailable。
 */
export interface SharedHeldOrdersViewPort {
  listRemotePending(): Promise<readonly SharedHeldOrderRemoteRow[]>;
  listLocalShareState?(): Promise<readonly SharedHeldOrderLocalShareRow[]>;
  requestShare?(holdGuid: string): Promise<SharedHeldOrderShareRequestOutcome>;
  takeRemoteHold(holdGuid: string): Promise<SharedHeldOrderTakeViewResult>;
  recallLocalPublication(holdGuid: string): Promise<SharedHeldOrderTakeViewResult>;
  /** 仅原设备可取消其已发布挂单；组合根负责先暂停并等待本地发布循环。 */
  cancelOwnedHold?(holdGuid: string): Promise<void>;
  /**
   * 优先释放本机 shared claim；返回 false 表示不存在 shared claim，调用方才可
   * 回退 legacy release，避免后者只清 fence 而留下 shared claim 孤儿。
   */
  releaseOwnedClaim?(holdGuid: string): Promise<boolean>;
  /**
   * 可选强制释放。实现必须由组合根包一层 supervisor/History.Recall 授权，
   * 并在调用服务端 force-release 前拒绝空原因。
   */
  forceRelease?(input: Readonly<{
    holdGuid: string;
    reason: string;
  }>): Promise<HeldOrderActionResult>;
}

export function heldOrderScope(identity: HeldOrderIdentity): HeldOrderScope {
  return {
    storeCode: requiredText(identity.storeCode, "Store code"),
    deviceCode: requiredText(identity.deviceCode, "Device code"),
  };
}

export function heldOrderActor(identity: HeldOrderIdentity): HeldOrderActor {
  return {
    cashierId: requiredText(identity.cashierId, "Cashier id"),
    cashierName: requiredText(identity.cashierName, "Cashier name"),
  };
}

/** 挂单清车必须保留当前促销快照与售卖模式，避免恢复时按新时间重新定价。 */
export function emptySalePricingState(
  source: PricingCartStateSnapshot,
): PricingCartStateSnapshot {
  if (source.mode !== "sale") {
    throw new TypeError("Held orders only support sale carts.");
  }
  return {
    revision: source.revision + 1,
    mode: "sale",
    asOfIso: source.asOfIso,
    promotions: source.promotions,
    lines: [],
  };
}

export function isEmptySaleCart(snapshot: ActivePricingCartSnapshot): boolean {
  return (
    snapshot.cart.mode === "sale" &&
    snapshot.pricingState.mode === "sale" &&
    snapshot.cart.lines.length === 0 &&
    snapshot.pricingState.lines.length === 0
  );
}

export function isSaleCart(snapshot: ActivePricingCartSnapshot): boolean {
  return (
    snapshot.cart.mode === "sale" && snapshot.pricingState.mode === "sale"
  );
}

export function isInHeldOrderScope(
  summary: HeldOrderSummary,
  scope: HeldOrderScope,
): boolean {
  return (
    summary.scope.storeCode === scope.storeCode &&
    summary.scope.deviceCode === scope.deviceCode
  );
}

export function createHoldAudit(
  input: Readonly<{
    identity: HeldOrderIdentity;
    holdId: string;
    occurredAtIso: string;
    beforeActualAmountCents: number;
    createId(): string;
  }>,
): AuditEventDraft {
  return createHeldOrderAudit({
    ...input,
    action: "hold",
    eventType: "ORDER_HOLD",
    afterActualAmountCents: 0,
  });
}

/**
 * 取单成功当时的 ORDER_RECALL（result "recalled"）。付款完成时另有一条
 * result "completed" 的 ORDER_RECALL（由收款事务写入），两者并存。
 * afterActualAmountCents 缺省表示读不到整单金额（共享取单），不编造金额。
 */
export function createRecallAudit(
  input: Readonly<{
    identity: HeldOrderIdentity;
    holdId: string;
    occurredAtIso: string;
    afterActualAmountCents?: number | undefined;
    reasonCode: "SUSPENDED_ORDER" | "SHARED_HELD_ORDER" | "SHARED_HELD_ORDER_OFFLINE";
    createId(): string;
  }>,
): AuditEventDraft {
  return createHeldOrderOperationAudit({
    ...input,
    eventType: "ORDER_RECALL",
    action: "recall",
    result: "recalled",
    outcome: "Succeeded",
    amounts:
      input.afterActualAmountCents === undefined
        ? null
        : { before: 0, after: input.afterActualAmountCents },
  });
}

/** 删除挂单成功（本地删除完成，已发布的挂单远端也已取消）。 */
export function createCancelAudit(
  input: Readonly<{
    identity: HeldOrderIdentity;
    holdId: string;
    occurredAtIso: string;
    reasonCode: "SUSPENDED_ORDER" | "SHARED_HELD_ORDER";
    createId(): string;
  }>,
): AuditEventDraft {
  return createHeldOrderOperationAudit({
    ...input,
    eventType: "ORDER_CANCEL",
    action: "delete",
    result: "deleted",
    outcome: "Succeeded",
    amounts: null,
  });
}

/**
 * 强制释放其他设备占用的共享挂单：与 WPF 同口径记 ORDER_HOLD + FORCE_RELEASE
 * （挂单退回挂单池），safeMessage 保留主管填写的原因。
 */
export function createForceReleaseAudit(
  input: Readonly<{
    identity: HeldOrderIdentity;
    holdId: string;
    occurredAtIso: string;
    outcome: "Succeeded" | "Failed";
    reason: string;
    failureCode?: string | undefined;
    createId(): string;
  }>,
): AuditEventDraft {
  const reason = sanitizeAuditText(input.reason);
  return createHeldOrderOperationAudit({
    ...input,
    eventType: "ORDER_HOLD",
    action: "force-release",
    result: input.outcome === "Succeeded" ? "force-released" : "failed",
    reasonCode: "FORCE_RELEASE",
    amounts: null,
    safeMessage:
      input.outcome === "Succeeded" || !input.failureCode
        ? reason
        : `${input.failureCode}: ${reason}`,
  });
}

const UPLOADABLE_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SAFE_MESSAGE_MAX_LENGTH = 500;
const AUDIT_TEXT_CONTROL_CHARACTERS = /[\u0000-\u001F\u007F-\u009F]/gu;

function createHeldOrderOperationAudit(
  input: Readonly<{
    identity: HeldOrderIdentity;
    holdId: string;
    occurredAtIso: string;
    eventType: "ORDER_HOLD" | "ORDER_RECALL" | "ORDER_CANCEL";
    action: "recall" | "delete" | "force-release";
    result: string;
    outcome: "Succeeded" | "Failed";
    reasonCode: string;
    amounts: Readonly<{ before: number; after: number }> | null;
    safeMessage?: string | null | undefined;
    createId(): string;
  }>,
): AuditEventDraft {
  assertIso(input.occurredAtIso);
  if (input.amounts) {
    assertMoney(input.amounts.before);
    assertMoney(input.amounts.after);
  }
  const holdId = requiredText(input.holdId, "Hold id");
  const safeMessage = input.safeMessage
    ? input.safeMessage.slice(0, SAFE_MESSAGE_MAX_LENGTH)
    : null;
  return {
    eventId: requiredText(input.createId(), "Audit event id"),
    eventType: input.eventType,
    occurredAtIso: input.occurredAtIso,
    orderGuid: null,
    // 上传端只接受 UUID 形状的 correlationId；本机 / 共享挂单号由 UUID 工厂生成，
    // 不是 UUID 时另取一个，避免整条审计被永久拒收（挂单号仍留在 holdId 里）。
    correlationId: UPLOADABLE_UUID_PATTERN.test(holdId)
      ? holdId
      : requiredText(input.createId(), "Audit correlation id"),
    // 中文注释：审计仅记录动作、范围和汇总金额，绝不复制商品、条码、顾客或付款资料。
    payload: {
      source: "ipad-pos",
      action: input.action,
      result: input.result,
      outcome: input.outcome,
      reasonCode: input.reasonCode,
      ...(safeMessage ? { safeMessage } : {}),
      holdId,
      storeCode: requiredText(input.identity.storeCode, "Store code"),
      deviceCode: requiredText(input.identity.deviceCode, "Device code"),
      cashierId: requiredText(input.identity.cashierId, "Cashier id"),
      ...(input.amounts
        ? {
            beforeActualAmountCents: input.amounts.before,
            afterActualAmountCents: input.amounts.after,
          }
        : {}),
      ...auditActorPayload(input.identity),
    },
  };
}

function sanitizeAuditText(value: string): string {
  return value
    .replace(AUDIT_TEXT_CONTROL_CHARACTERS, " ")
    .trim()
    .slice(0, SAFE_MESSAGE_MAX_LENGTH);
}

function createHeldOrderAudit(
  input: Readonly<{
    identity: HeldOrderIdentity;
    holdId: string;
    occurredAtIso: string;
    beforeActualAmountCents: number;
    afterActualAmountCents: number;
    action: "hold" | "recall";
    eventType: "ORDER_HOLD" | "ORDER_RECALL";
    createId(): string;
  }>,
): AuditEventDraft {
  assertIso(input.occurredAtIso);
  assertMoney(input.beforeActualAmountCents);
  assertMoney(input.afterActualAmountCents);
  return {
    eventId: requiredText(input.createId(), "Audit event id"),
    eventType: input.eventType,
    occurredAtIso: input.occurredAtIso,
    orderGuid: null,
    correlationId: requiredText(input.holdId, "Hold id"),
    // 中文注释：审计仅记录动作、范围和汇总金额，绝不复制商品、条码、顾客或付款资料。
    payload: {
      source: "ipad-pos",
      action: input.action,
      storeCode: requiredText(input.identity.storeCode, "Store code"),
      deviceCode: requiredText(input.identity.deviceCode, "Device code"),
      cashierId: requiredText(input.identity.cashierId, "Cashier id"),
      beforeActualAmountCents: input.beforeActualAmountCents,
      afterActualAmountCents: input.afterActualAmountCents,
      ...auditActorPayload(input.identity),
    },
  };
}

export function requiredText(value: string, label: string): string {
  const normalized = value.trim();
  if (!normalized) throw new TypeError(`${label} is required.`);
  return normalized;
}

export function requiredId(createId: () => string, label: string): string {
  return requiredText(createId(), label);
}

export function assertIso(value: string): string {
  if (!Number.isFinite(Date.parse(value))) {
    throw new TypeError("Held order clock must return a valid ISO timestamp.");
  }
  return value;
}

function assertMoney(value: number): void {
  if (!Number.isSafeInteger(value)) {
    throw new TypeError("Held order amount must be an integer number of cents.");
  }
}
