import assert from "node:assert/strict";
import test from "node:test";

import type {
  ActivePricingCartLeasePort,
  ActivePricingCartPort,
  ActivePricingCartSnapshot,
  HeldOrderAuthorizationPort,
} from "./held-orders-domain";
import {
  HOLD_ORDER_PERMISSION,
  RECALL_LIST_PERMISSION,
  RECALL_RESTORE_PERMISSION,
} from "./held-orders-domain";
import { HeldOrdersOrchestrator } from "./held-orders-orchestrator";
import { HeldOrdersPresenter } from "./held-orders-presenter";

import {
  createAud,
  type AuditEventDraft,
  type HeldOrderDeleteStage,
  type HeldOrderRecordRepositoryPort,
  type HeldOrderScope,
  type HeldOrderSummary,
  type HoldCartCommand,
  type PricingCartStateSnapshot,
  type RecallActiveBinding,
  type RecallClaim,
  type TerminalCartFence,
} from "@/core/contracts";
import type { ApplicationLogDraft } from "@/core/logging/application-log";
import { installSwallowedErrorSink } from "@/core/logging/swallowed-error-log";

const identity = {
  storeCode: "BNE",
  deviceCode: "IPAD-1",
  cashierId: "CASHIER-1",
  cashierName: "Cashier",
  userGuid: "USER-1",
};

function saleSnapshot(
  lineCount = 1,
  recallBinding: RecallActiveBinding | null = null,
  sessionRevision = 4,
  terminalRecoveryRequired = false,
): ActivePricingCartSnapshot {
  const lines = Array.from({ length: lineCount }, (_, index) => ({
    lineId: `line-${index + 1}`,
    productCode: `P-${index + 1}`,
    itemNumber: null,
    lookupCode: `CODE-${index + 1}`,
    displayName: `Product ${index + 1}`,
    quantity: 1,
    unitPriceCents: 1_100,
    basePriceSource: "catalog" as const,
    kind: "sale" as const,
    returnSourceKey: null,
    originalOrderGuid: null,
    originalOrderDetailGuid: null,
    discountState: { kind: "none" as const },
  }));
  const pricingState: PricingCartStateSnapshot = {
    revision: sessionRevision,
    mode: "sale",
    asOfIso: "2026-07-28T00:00:00.000Z",
    promotions: [],
    lines,
  };
  return {
    sessionRevision,
    recallBinding,
    terminalRecoveryRequired,
    pricingState,
    cart: toCart(pricingState),
  };
}

function returnSnapshot(): ActivePricingCartSnapshot {
  const snapshot = saleSnapshot();
  return {
    ...snapshot,
    pricingState: { ...snapshot.pricingState, mode: "return" },
    cart: { ...snapshot.cart, mode: "return" },
  };
}

function emptySnapshot(
  recallBinding: RecallActiveBinding | null = null,
  terminalRecoveryRequired = false,
): ActivePricingCartSnapshot {
  return saleSnapshot(0, recallBinding, 4, terminalRecoveryRequired);
}

class Cart implements ActivePricingCartPort {
  public readonly blockCalls: RecallActiveBinding[] = [];
  public readonly replaceCalls: Readonly<{
    pricingState: PricingCartStateSnapshot;
    recallBinding: RecallActiveBinding | null;
  }>[] = [];
  public readonly setBindingCalls: (RecallActiveBinding | null)[] = [];
  public readonly rejectReplaceAttempts = new Set<number>();
  public rejectBinding = false;
  public busy = false;

  public constructor(
    public value: ActivePricingCartSnapshot,
    private pendingRecallBinding: RecallActiveBinding | null = null,
  ) {}

  public forceSet(value: ActivePricingCartSnapshot): void {
    this.value = value;
    this.pendingRecallBinding = null;
  }

  public async runExclusive<T>(
    operation: (lease: ActivePricingCartLeasePort) => T | Promise<T>,
  ): Promise<T> {
    if (this.busy) {
      throw Object.assign(new Error("cart busy"), {
        code: "ACTIVE_PRICING_CART_BUSY",
      });
    }
    this.busy = true;
    const lease: ActivePricingCartLeasePort = {
      read: () => this.value,
      blockForRecallRecovery: async (recallBinding) => {
        this.blockCalls.push(recallBinding);
        if (
          (this.pendingRecallBinding &&
            !sameBinding(this.pendingRecallBinding, recallBinding)) ||
          (this.value.recallBinding &&
            !sameBinding(this.value.recallBinding, recallBinding)) ||
          (!this.pendingRecallBinding &&
            !this.value.recallBinding &&
            this.value.cart.lines.length > 0)
        ) {
          throw new Error("terminal recovery binding mismatch");
        }
        if (!this.value.recallBinding) {
          this.pendingRecallBinding = recallBinding;
          this.value = {
            ...this.value,
            sessionRevision: this.value.sessionRevision + 1,
            terminalRecoveryRequired: true,
          };
        }
      },
      replace: async (pricingState, recallBinding) => {
        const attempt = this.replaceCalls.length + 1;
        (this.replaceCalls as {
          pricingState: PricingCartStateSnapshot;
          recallBinding: RecallActiveBinding | null;
        }[]).push({ pricingState, recallBinding });
        if (this.rejectReplaceAttempts.has(attempt)) {
          throw new Error("cart restore unavailable");
        }
        if (
          this.pendingRecallBinding
            ? !recallBinding ||
              !sameBinding(this.pendingRecallBinding, recallBinding)
            : !sameNullableBinding(this.value.recallBinding, recallBinding)
        ) {
          throw new Error("terminal recovery binding mismatch");
        }
        this.pendingRecallBinding = null;
        this.value = {
          sessionRevision: this.value.sessionRevision + 1,
          pricingState,
          cart: toCart(pricingState),
          recallBinding,
          terminalRecoveryRequired: false,
        };
      },
      setRecallBinding: async (recallBinding) => {
        this.setBindingCalls.push(recallBinding);
        if (this.rejectBinding) throw new Error("binding unavailable");
        if (
          this.pendingRecallBinding ||
          (recallBinding &&
            !sameNullableBinding(this.value.recallBinding, recallBinding))
        ) {
          throw new Error("terminal recovery binding mismatch");
        }
        this.value = {
          ...this.value,
          sessionRevision: this.value.sessionRevision + 1,
          recallBinding,
          terminalRecoveryRequired: false,
        };
      },
    };
    try {
      return await operation(lease);
    } finally {
      this.busy = false;
    }
  }
}

class Repository implements HeldOrderRecordRepositoryPort {
  public readonly holds: HoldCartCommand[] = [];
  public readonly claims: unknown[] = [];
  public readonly confirms: unknown[] = [];
  public readonly releases: unknown[] = [];
  public readonly deleteStages: unknown[] = [];
  public readonly deleteFinishes: unknown[] = [];
  public pending: HeldOrderSummary[] = [];
  public recoverable: RecallClaim[] = [];
  public holdFailure = false;
  public claimResult: RecallClaim | null = null;
  public loadClaimResult: RecallClaim | null = null;
  public confirmResult = true;
  public releaseResult = true;
  public listFailure = false;
  public holdGate: Promise<void> | null = null;
  public fence: TerminalCartFence | null = null;
  public deleteStageResult: HeldOrderDeleteStage | null = {
    holdId: "hold-1",
    remoteCancellationRequired: false,
  };
  public deleteResult = true;

  public async hold(command: HoldCartCommand): Promise<HeldOrderSummary> {
    this.holds.push(command);
    await this.holdGate;
    if (this.holdFailure) throw new Error("sqlite failure");
    this.fence = holdFence(command.holdId);
    return summary(command.holdId);
  }

  public async listPending(): Promise<readonly HeldOrderSummary[]> {
    if (this.listFailure) throw new Error("encrypted database unavailable");
    return this.pending;
  }

  public async stageDeletePending(input: {
    holdId: string;
    scope: HeldOrderScope;
    stagedAtIso: string;
  }): Promise<HeldOrderDeleteStage | null> {
    this.deleteStages.push(input);
    return this.deleteStageResult
      ? { ...this.deleteStageResult, holdId: input.holdId }
      : null;
  }

  public async deleteStagedPending(input: {
    holdId: string;
    scope: HeldOrderScope;
  }): Promise<boolean> {
    this.deleteFinishes.push(input);
    return this.deleteResult;
  }

  public async claimRecall(input: {
    holdId: string;
    scope: HeldOrderScope;
    recallAttemptId: string;
  }): Promise<RecallClaim | null> {
    this.claims.push(input);
    if (this.claimResult) {
      this.fence = recallFence(
        this.claimResult.hold.holdId,
        this.claimResult.recallAttemptId,
      );
    }
    return this.claimResult;
  }

  public async getTerminalFence(): Promise<TerminalCartFence | null> {
    return this.fence;
  }

  public async isRecallParkedForRecovery(): Promise<boolean> {
    return false;
  }

  public async loadRecallForFence(
    binding: RecallActiveBinding,
  ): Promise<RecallClaim | null> {
    const candidate =
      this.loadClaimResult ??
      this.recoverable.find((entry) => entry.hold.holdId === binding.holdId) ??
      this.claimResult;
    return candidate?.recallAttemptId === binding.recallAttemptId
      ? candidate
      : null;
  }

  public async confirmHoldCartCleared(input: {
    scope: HeldOrderScope;
    holdId: string;
  }): Promise<boolean> {
    this.confirms.push(input);
    if (
      this.confirmResult &&
      this.fence?.kind === "HoldClear" &&
      this.fence.holdId === input.holdId
    ) {
      this.fence = null;
    }
    return this.confirmResult;
  }

  public async releaseRecallAfterCartCleared(input: {
    binding: RecallActiveBinding;
    releasedAtIso: string;
  }): Promise<boolean> {
    this.releases.push(input);
    if (this.releaseResult) this.fence = null;
    return this.releaseResult;
  }

  public async listRecoverable(): Promise<readonly RecallClaim[]> {
    return this.recoverable;
  }
}

function authorization(...permissions: string[]) {
  const calls: string[] = [];
  const disposed: string[] = [];
  const port: HeldOrderAuthorizationPort = {
    async authorizeAndRun({ permissionCode }, operation) {
      calls.push(permissionCode);
      if (!permissions.includes(permissionCode)) return { authorized: false };
      try {
        return { authorized: true, value: await operation() };
      } finally {
        disposed.push(permissionCode);
      }
    },
  };
  return { calls, disposed, port };
}

function gatedAuthorization(
  gate: Promise<void>,
  ...permissions: string[]
): HeldOrderAuthorizationPort {
  return {
    async authorizeAndRun({ permissionCode }, operation) {
      if (!permissions.includes(permissionCode)) return { authorized: false };
      await gate;
      return { authorized: true, value: await operation() };
    },
  };
}

function service(
  cart: Cart,
  repository: Repository,
  permissions = [
    HOLD_ORDER_PERMISSION,
    RECALL_LIST_PERMISSION,
    RECALL_RESTORE_PERMISSION,
  ],
  authorizationPort = authorization(...permissions).port,
) {
  let id = 0;
  return new HeldOrdersOrchestrator({
    activeCart: cart,
    authorization: authorizationPort,
    createId: () => `id-${++id}`,
    identity,
    nowIso: () => "2026-07-28T01:02:03.000Z",
    repository,
  });
}

function summary(
  holdId = "hold-1",
  overrides: Partial<HeldOrderSummary> = {},
): HeldOrderSummary {
  return {
    holdId,
    localSequence: 42,
    scope: { storeCode: "BNE", deviceCode: "IPAD-1" },
    heldBy: { cashierId: "CASHIER-1", cashierName: "Cashier" },
    status: "Pending",
    itemCount: 1,
    subtotalCents: 1_100,
    discountCents: 100,
    actualAmountCents: 1_000,
    heldAtIso: "2026-07-28T01:00:00.000Z",
    recallingAtIso: null,
    ...overrides,
  };
}

function claim(
  holdId = "hold-1",
  payload = saleSnapshot().pricingState,
  recallAttemptId = "persisted-attempt-7",
): RecallClaim {
  return {
    hold: summary(holdId, {
      status: "Recalling",
      recallingAtIso: "2026-07-28T01:01:00.000Z",
    }),
    recallAttemptId,
    payload: { version: 1, pricingState: payload },
  };
}

function holdFence(holdId: string): TerminalCartFence {
  return {
    scope: { storeCode: "BNE", deviceCode: "IPAD-1" },
    kind: "HoldClear",
    holdId,
    recallAttemptId: null,
    boundOrderGuid: null,
    createdAtIso: "2026-07-28T01:02:03.000Z",
  };
}

function recallFence(
  holdId = "hold-1",
  recallAttemptId = "persisted-attempt-7",
): TerminalCartFence {
  return {
    ...holdFence(holdId),
    kind: "RecallActive",
    recallAttemptId,
  };
}

function binding(
  holdId = "hold-1",
  recallAttemptId = "persisted-attempt-7",
): RecallActiveBinding {
  return {
    kind: "recalled",
    scope: { storeCode: "BNE", deviceCode: "IPAD-1" },
    holdId,
    recallAttemptId,
  };
}

function sameBinding(
  left: RecallActiveBinding,
  right: RecallActiveBinding,
): boolean {
  return (
    left.holdId === right.holdId &&
    left.recallAttemptId === right.recallAttemptId &&
    left.scope.storeCode === right.scope.storeCode &&
    left.scope.deviceCode === right.scope.deviceCode
  );
}

function sameNullableBinding(
  left: RecallActiveBinding | null,
  right: RecallActiveBinding | null,
): boolean {
  return (
    left === right ||
    (left !== null && right !== null && sameBinding(left, right))
  );
}

function toCart(
  state: PricingCartStateSnapshot,
): ActivePricingCartSnapshot["cart"] {
  const lines = state.lines.map((line) => ({
    ...line,
    quantity: String(line.quantity),
    unitPrice: createAud(line.unitPriceCents),
    discount: createAud(0),
    actualAmount: createAud(line.unitPriceCents),
    priceSource: line.basePriceSource,
  }));
  const cents = lines.reduce(
    (total, line) => total + line.actualAmount.cents,
    0,
  );
  return {
    revision: state.revision,
    mode: state.mode,
    lines,
    subtotal: createAud(cents),
    discount: createAud(0),
    actualAmount: createAud(cents),
  };
}

test("挂单使用精确权限，Pending+审计提交后才清车并确认 HoldClear fence", async () => {
  const deniedRepository = new Repository();
  const denied = service(
    new Cart(saleSnapshot()),
    deniedRepository,
    ["Permissions.PosTerminal.Sales"],
  );
  assert.deepEqual(await denied.hold(), {
    ok: false,
    code: "authorization-denied",
  });
  assert.equal(deniedRepository.holds.length, 0);

  const cart = new Cart(saleSnapshot());
  const repository = new Repository();
  const result = await service(cart, repository).hold();
  assert.equal(result.code, "held");
  assert.equal(cart.value.cart.lines.length, 0);
  assert.equal(repository.holds[0]?.payload.pricingState.lines.length, 1);
  assert.equal(repository.confirms.length, 1);
  assert.deepEqual(repository.holds[0]?.audit.payload, {
    source: "ipad-pos",
    action: "hold",
    storeCode: "BNE",
    deviceCode: "IPAD-1",
    cashierId: "CASHIER-1",
    beforeActualAmountCents: 1_100,
    afterActualAmountCents: 0,
    requestingCashierId: "CASHIER-1",
    requestingCashierName: "Cashier",
    requestingUserGuid: "USER-1",
  });
  assert.equal(repository.fence, null);
  assert.equal(
    JSON.stringify(repository.holds[0]?.audit.payload).includes("Product"),
    false,
  );
});

test("主管授权等待结束后在 lease 内重读最新车，不会保存旧快照再清掉新商品", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const cart = new Cart(saleSnapshot(1));
  const repository = new Repository();
  const subject = service(
    cart,
    repository,
    [HOLD_ORDER_PERMISSION],
    gatedAuthorization(gate, HOLD_ORDER_PERMISSION),
  );
  const pending = subject.hold();
  cart.forceSet(saleSnapshot(2, null, 5));
  release();

  assert.equal((await pending).code, "held");
  assert.equal(repository.holds[0]?.payload.pricingState.lines.length, 2);
  assert.equal(cart.value.cart.lines.length, 0);
});

test("挂单提交后清车或 fence 确认失败都保持 fail-closed 结果", async () => {
  const clearCart = new Cart(saleSnapshot());
  clearCart.rejectReplaceAttempts.add(1);
  const clearRepository = new Repository();
  const clearResult = await service(clearCart, clearRepository).hold();
  assert.equal(clearResult.code, "hold-committed-cart-not-cleared");
  assert.equal(clearCart.value.cart.lines.length, 1);
  assert.equal(clearRepository.fence?.kind, "HoldClear");

  const confirmRepository = new Repository();
  confirmRepository.confirmResult = false;
  const confirmResult = await service(
    new Cart(saleSnapshot()),
    confirmRepository,
  ).hold();
  assert.equal(confirmResult.code, "hold-fence-not-cleared");
  assert.equal(confirmRepository.fence?.kind, "HoldClear");
});

test("空车、退货车、仓储失败和并行双击均不形成第二笔挂单", async () => {
  assert.equal(
    (await service(new Cart(emptySnapshot()), new Repository()).hold()).code,
    "cart-empty",
  );
  assert.equal(
    (await service(new Cart(returnSnapshot()), new Repository()).hold()).code,
    "sale-mode-required",
  );

  const failedRepository = new Repository();
  failedRepository.holdFailure = true;
  const failedCart = new Cart(saleSnapshot());
  assert.equal(
    (await service(failedCart, failedRepository).hold()).code,
    "hold-failed",
  );
  assert.equal(failedCart.value.cart.lines.length, 1);

  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const repository = new Repository();
  repository.holdGate = gate;
  const subject = service(new Cart(saleSnapshot()), repository);
  const first = subject.hold();
  assert.deepEqual(await subject.hold(), {
    ok: false,
    code: "operation-in-progress",
  });
  release();
  assert.equal((await first).code, "held");
  assert.equal(repository.holds.length, 1);
});

test("启动恢复围栏阻断挂单和新取单，不能把隐藏 pending 车当作普通空车", async () => {
  const expectedBinding = binding("recover-here", "attempt-restart");
  const cart = new Cart(
    emptySnapshot(null, true),
    expectedBinding,
  );
  const repository = new Repository();
  repository.fence = recallFence("recover-here", "attempt-restart");
  repository.claimResult = claim();
  const subject = service(cart, repository);

  assert.equal((await subject.hold()).code, "terminal-fence-blocked");
  assert.equal(
    (await subject.recall("another-hold")).code,
    "terminal-fence-blocked",
  );
  assert.equal(repository.holds.length, 0);
  assert.equal(repository.claims.length, 0);
  assert.equal(cart.blockCalls.length, 0);
});

test("取单需要两个精确权限；恢复后保持 Recalling binding，不提前 complete/release", async () => {
  const deniedRepository = new Repository();
  const denied = service(
    new Cart(emptySnapshot()),
    deniedRepository,
    [RECALL_LIST_PERMISSION],
  );
  assert.equal((await denied.recall("hold-1")).code, "authorization-denied");
  assert.equal(deniedRepository.claims.length, 0);

  const cart = new Cart(emptySnapshot());
  const repository = new Repository();
  repository.claimResult = claim();
  const result = await service(cart, repository).recall("hold-1");
  assert.equal(result.code, "recalled");
  assert.deepEqual(cart.value.recallBinding, binding());
  assert.equal(cart.value.cart.lines.length, 1);
  assert.equal(repository.fence?.kind, "RecallActive");
  assert.equal(repository.releases.length, 0);
});

test("取单授权等待期间车变为非空时不 claim、不覆盖当前商品", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const cart = new Cart(emptySnapshot());
  const repository = new Repository();
  repository.claimResult = claim();
  const subject = service(
    cart,
    repository,
    [RECALL_LIST_PERMISSION, RECALL_RESTORE_PERMISSION],
    gatedAuthorization(
      gate,
      RECALL_LIST_PERMISSION,
      RECALL_RESTORE_PERMISSION,
    ),
  );
  const pending = subject.recall("hold-1");
  cart.forceSet(saleSnapshot(1, null, 9));
  release();

  assert.equal((await pending).code, "cart-not-empty");
  assert.equal(repository.claims.length, 0);
  assert.equal(cart.value.cart.lines[0]?.productCode, "P-1");
});

test("恢复校验失败只在空车内释放精确 RecallActive；release 失败保留 binding/fence", async () => {
  const releasedCart = new Cart(emptySnapshot());
  releasedCart.rejectReplaceAttempts.add(1);
  const releasedRepository = new Repository();
  releasedRepository.claimResult = claim();
  const released = await service(
    releasedCart,
    releasedRepository,
  ).recall("hold-1");
  assert.equal(released.code, "restore-failed");
  assert.equal(releasedRepository.releases.length, 1);
  assert.equal(releasedRepository.fence, null);
  assert.equal(releasedCart.value.recallBinding, null);

  const blockedCart = new Cart(emptySnapshot());
  blockedCart.rejectReplaceAttempts.add(1);
  const blockedRepository = new Repository();
  blockedRepository.claimResult = claim();
  blockedRepository.releaseResult = false;
  const blocked = await service(
    blockedCart,
    blockedRepository,
  ).recall("hold-1");
  assert.equal(blocked.code, "release-failed");
  assert.deepEqual(blockedCart.value.recallBinding, binding());
  assert.equal(blockedRepository.fence?.kind, "RecallActive");
});

test("重启后无需先 list，可按耐久 fence 的原 attempt 精确恢复", async () => {
  const expectedBinding = binding("recover-here", "attempt-restart");
  const cart = new Cart(
    emptySnapshot(null, true),
    expectedBinding,
  );
  const repository = new Repository();
  repository.fence = recallFence("recover-here", "attempt-restart");
  repository.loadClaimResult = claim(
    "recover-here",
    saleSnapshot(2).pricingState,
    "attempt-restart",
  );

  const result = await service(cart, repository).recover("recover-here");
  assert.equal(result.code, "recovered");
  assert.equal(cart.value.cart.lines.length, 2);
  assert.deepEqual(
    cart.value.recallBinding,
    expectedBinding,
  );
  assert.equal(cart.value.terminalRecoveryRequired, false);
  assert.deepEqual(cart.blockCalls, [expectedBinding]);
  assert.equal(repository.releases.length, 0);
});

test("重启围栏允许用精确 binding 直接 release，不需要公开或恢复冻结商品", async () => {
  const expectedBinding = binding("recover-here", "attempt-restart");
  const cart = new Cart(
    emptySnapshot(null, true),
    expectedBinding,
  );
  const repository = new Repository();
  repository.fence = recallFence("recover-here", "attempt-restart");

  const result = await service(cart, repository).release("recover-here");

  assert.equal(result.code, "released");
  assert.equal(cart.value.cart.lines.length, 0);
  assert.equal(cart.value.recallBinding, null);
  assert.equal(cart.value.terminalRecoveryRequired, false);
  assert.equal(repository.releases.length, 1);
});

test("显式 release 先清车再执行 Recalling→Pending+删 fence，失败时保留内部 binding", async () => {
  const activeBinding = binding();
  const cart = new Cart(saleSnapshot(1, activeBinding));
  const repository = new Repository();
  repository.fence = recallFence();
  repository.loadClaimResult = claim();
  const released = await service(cart, repository).release("hold-1");
  assert.equal(released.code, "released");
  assert.equal(cart.value.cart.lines.length, 0);
  assert.equal(cart.value.recallBinding, null);
  assert.equal(repository.fence, null);

  const failedCart = new Cart(saleSnapshot(1, activeBinding));
  const failedRepository = new Repository();
  failedRepository.fence = recallFence();
  failedRepository.releaseResult = false;
  const failed = await service(
    failedCart,
    failedRepository,
  ).release("hold-1");
  assert.equal(failed.code, "release-failed");
  assert.equal(failedCart.value.cart.lines.length, 0);
  assert.deepEqual(failedCart.value.recallBinding, activeBinding);
  assert.equal(failedRepository.fence?.kind, "RecallActive");
});

test("shared release 保留 RecallOrder + History.Recall 双权限门，拒绝时不调用共享端口", async () => {
  const allowedAuthorization = authorization(
    RECALL_LIST_PERMISSION,
    RECALL_RESTORE_PERMISSION,
  );
  const allowed = service(
    new Cart(emptySnapshot()),
    new Repository(),
    [RECALL_LIST_PERMISSION, RECALL_RESTORE_PERMISSION],
    allowedAuthorization.port,
  );
  let sharedReleaseCalls = 0;
  const released = await allowed.release("shared-hold", async () => {
    sharedReleaseCalls += 1;
    return true;
  });
  assert.deepEqual(released, {
    ok: true,
    code: "released",
    holdId: "shared-hold",
  });
  assert.equal(sharedReleaseCalls, 1);
  assert.deepEqual(allowedAuthorization.calls, [
    RECALL_LIST_PERMISSION,
    RECALL_RESTORE_PERMISSION,
  ]);

  const deniedAuthorization = authorization(RECALL_LIST_PERMISSION);
  const denied = service(
    new Cart(emptySnapshot()),
    new Repository(),
    [RECALL_LIST_PERMISSION],
    deniedAuthorization.port,
  );
  const deniedResult = await denied.release("shared-hold", async () => {
    sharedReleaseCalls += 1;
    return true;
  });
  assert.equal(deniedResult.code, "authorization-denied");
  assert.equal(sharedReleaseCalls, 1);
  assert.deepEqual(deniedAuthorization.calls, [
    RECALL_LIST_PERMISSION,
    RECALL_RESTORE_PERMISSION,
  ]);
});

test("删除挂单保留双权限门；已发布行先取消远端，再完成本地删除", async () => {
  const repository = new Repository();
  repository.deleteStageResult = {
    holdId: "published-hold",
    remoteCancellationRequired: true,
  };
  const auth = authorization(RECALL_LIST_PERMISSION, RECALL_RESTORE_PERMISSION);
  const orchestrator = service(
    new Cart(emptySnapshot()),
    repository,
    [RECALL_LIST_PERMISSION, RECALL_RESTORE_PERMISSION],
    auth.port,
  );
  const remoteCalls: string[] = [];

  const result = await orchestrator.delete("published-hold", async (holdId) => {
    remoteCalls.push(holdId);
  });

  assert.deepEqual(result, {
    ok: true,
    code: "deleted",
    holdId: "published-hold",
  });
  assert.deepEqual(auth.calls, [
    RECALL_LIST_PERMISSION,
    RECALL_RESTORE_PERMISSION,
  ]);
  assert.deepEqual(remoteCalls, ["published-hold"]);
  assert.equal(repository.deleteStages.length, 1);
  assert.equal(repository.deleteFinishes.length, 1);
});

test("远端取消失败时保留已阻断本地行；未发布行无需共享端口即可删除", async () => {
  const published = new Repository();
  published.deleteStageResult = {
    holdId: "published-hold",
    remoteCancellationRequired: true,
  };
  const failed = await service(new Cart(emptySnapshot()), published).delete(
    "published-hold",
    async () => {
      throw new Error("offline");
    },
  );
  assert.deepEqual(failed, {
    ok: false,
    code: "delete-shared-failed",
    holdId: "published-hold",
  });
  assert.equal(published.deleteFinishes.length, 0);

  const local = new Repository();
  local.deleteStageResult = {
    holdId: "local-hold",
    remoteCancellationRequired: false,
  };
  assert.deepEqual(
    await service(new Cart(emptySnapshot()), local).delete("local-hold"),
    { ok: true, code: "deleted", holdId: "local-hold" },
  );
  assert.equal(local.deleteFinishes.length, 1);
});

test("列表只显示本 scope 的 Pending/Recalling，并按本地序号倒序", async () => {
  const repository = new Repository();
  repository.pending = [
    summary("pending-old", { localSequence: 2 }),
    summary("other", {
      localSequence: 99,
      scope: { storeCode: "SYD", deviceCode: "IPAD-2" },
    }),
  ];
  repository.recoverable = [
    claim("recover-new"),
    {
      ...claim("recover-other"),
      hold: summary("recover-other", {
        status: "Recalling",
        scope: { storeCode: "SYD", deviceCode: "IPAD-2" },
      }),
    },
  ];

  assert.deepEqual(
    (await service(new Cart(emptySnapshot()), repository).list()).map(
      (row) => row.holdId,
    ),
    ["recover-new", "pending-old"],
  );
});

test("presenter 对危险 fence 结果刷新列表，已授权 callback 异常显示 failed 而非 unauthorized", async () => {
  const repository = new Repository();
  const cart = new Cart(saleSnapshot());
  cart.rejectReplaceAttempts.add(1);
  const presenter = new HeldOrdersPresenter(service(cart, repository));
  const result = await presenter.hold();
  assert.equal(result.code, "hold-committed-cart-not-cleared");
  assert.equal(presenter.state.kind, "ready");

  repository.listFailure = true;
  await presenter.refresh();
  assert.equal(presenter.state.kind, "failed");
  assert.deepEqual(presenter.state.rows, []);
});

// ───────────────────────── 取单 / 删除 / 强制释放员工审计 ─────────────────────────

const UUID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function uuidFactory(): () => string {
  let next = 0;
  return () =>
    `00000000-0000-4000-8000-${String(++next).padStart(12, "0")}`;
}

function auditedService(
  cart: Cart,
  repository: Repository,
  audit: { append(events: readonly AuditEventDraft[]): Promise<void> },
  createId: () => string = uuidFactory(),
) {
  return new HeldOrdersOrchestrator({
    activeCart: cart,
    authorization: authorization(
      HOLD_ORDER_PERMISSION,
      RECALL_LIST_PERMISSION,
      RECALL_RESTORE_PERMISSION,
    ).port,
    createId,
    identity,
    nowIso: () => "2026-07-28T01:02:03.000Z",
    repository,
    audit,
  });
}

function auditSink() {
  const events: AuditEventDraft[] = [];
  return {
    events,
    async append(batch: readonly AuditEventDraft[]) {
      events.push(...batch);
    },
  };
}

function assertHeldOrderActor(event: AuditEventDraft): void {
  assert.equal(event.orderGuid, null);
  assert.match(event.eventId, UUID_SHAPE);
  assert.match(event.correlationId, UUID_SHAPE);
  assert.equal(event.payload.source, "ipad-pos");
  assert.equal(event.payload.requestingCashierId, "CASHIER-1");
  assert.equal(event.payload.requestingCashierName, "Cashier");
  assert.equal(event.payload.requestingUserGuid, "USER-1");
}

test("取单成功当时记 ORDER_RECALL(recalled)；挂单号是 UUID 时直接作 correlationId", async () => {
  const holdId = "6f1f8f4e-2b7a-4c1d-9e3f-0a1b2c3d4e5f";
  const repository = new Repository();
  repository.claimResult = claim(holdId);
  const audit = auditSink();
  const cart = new Cart(emptySnapshot());

  const result = await auditedService(cart, repository, audit).recall(holdId);

  assert.deepEqual(result, { ok: true, code: "recalled", holdId });
  assert.equal(audit.events.length, 1);
  const event = audit.events[0]!;
  assertHeldOrderActor(event);
  assert.equal(event.eventType, "ORDER_RECALL");
  assert.equal(event.correlationId, holdId);
  assert.equal(event.occurredAtIso, "2026-07-28T01:02:03.000Z");
  assert.equal(event.payload.outcome, "Succeeded");
  assert.equal(event.payload.result, "recalled");
  assert.equal(event.payload.reasonCode, "SUSPENDED_ORDER");
  assert.equal(event.payload.holdId, holdId);
  assert.equal(event.payload.beforeActualAmountCents, 0);
  assert.equal(event.payload.afterActualAmountCents, 1_000);
  // 中文注释：不复制商品、条码等明细。
  assert.doesNotMatch(JSON.stringify(event.payload), /CODE-1|Product 1/u);
});

test("挂单号不是 UUID 时另生成 correlationId；失败的取单不记审计", async () => {
  const repository = new Repository();
  repository.claimResult = claim("hold-1");
  const audit = auditSink();
  const result = await auditedService(
    new Cart(emptySnapshot()),
    repository,
    audit,
  ).recall("hold-1");
  assert.equal(result.code, "recalled");
  const event = audit.events[0]!;
  assert.notEqual(event.correlationId, "hold-1");
  assert.match(event.correlationId, UUID_SHAPE);
  assert.notEqual(event.correlationId, event.eventId);
  assert.equal(event.payload.holdId, "hold-1");

  const failedAudit = auditSink();
  const failedRepository = new Repository();
  failedRepository.claimResult = null;
  assert.equal(
    (
      await auditedService(
        new Cart(emptySnapshot()),
        failedRepository,
        failedAudit,
      ).recall("hold-1")
    ).code,
    "claim-failed",
  );
  assert.equal(failedAudit.events.length, 0);
});

test("删除挂单成功记 ORDER_CANCEL(deleted)：已发布行原因码 SHARED_HELD_ORDER，本地行 SUSPENDED_ORDER", async () => {
  const published = new Repository();
  published.deleteStageResult = {
    holdId: "published-hold",
    remoteCancellationRequired: true,
  };
  const publishedAudit = auditSink();
  const publishedResult = await auditedService(
    new Cart(emptySnapshot()),
    published,
    publishedAudit,
  ).delete("published-hold", async () => undefined);
  assert.equal(publishedResult.code, "deleted");
  assert.equal(publishedAudit.events.length, 1);
  const publishedEvent = publishedAudit.events[0]!;
  assertHeldOrderActor(publishedEvent);
  assert.equal(publishedEvent.eventType, "ORDER_CANCEL");
  assert.equal(publishedEvent.payload.outcome, "Succeeded");
  assert.equal(publishedEvent.payload.result, "deleted");
  assert.equal(publishedEvent.payload.action, "delete");
  assert.equal(publishedEvent.payload.reasonCode, "SHARED_HELD_ORDER");

  const localAudit = auditSink();
  const local = new Repository();
  local.deleteStageResult = {
    holdId: "local-hold",
    remoteCancellationRequired: false,
  };
  await auditedService(new Cart(emptySnapshot()), local, localAudit).delete(
    "local-hold",
  );
  assert.equal(localAudit.events[0]!.payload.reasonCode, "SUSPENDED_ORDER");

  // 远端取消失败：本地行保留，不记删除成功。
  const failedAudit = auditSink();
  const failed = new Repository();
  failed.deleteStageResult = {
    holdId: "published-hold",
    remoteCancellationRequired: true,
  };
  assert.equal(
    (
      await auditedService(new Cart(emptySnapshot()), failed, failedAudit).delete(
        "published-hold",
        async () => {
          throw new Error("offline");
        },
      )
    ).code,
    "delete-shared-failed",
  );
  assert.equal(failedAudit.events.length, 0);
});

test("审计写入失败不改变取单 / 删除结果，购物车与仓储状态照常", async () => {
  const failingAudit = {
    async append(): Promise<void> {
      throw new Error("AUDIT_SCOPE_REQUIRED");
    },
  };
  const repository = new Repository();
  repository.claimResult = claim();
  const cart = new Cart(emptySnapshot());
  const subject = auditedService(cart, repository, failingAudit);
  assert.deepEqual(await subject.recall("hold-1"), {
    ok: true,
    code: "recalled",
    holdId: "hold-1",
  });
  assert.deepEqual(cart.value.recallBinding, binding());

  const deleteRepository = new Repository();
  assert.deepEqual(
    await auditedService(
      new Cart(emptySnapshot()),
      deleteRepository,
      failingAudit,
    ).delete("hold-1"),
    { ok: true, code: "deleted", holdId: "hold-1" },
  );
  assert.equal(deleteRepository.deleteFinishes.length, 1);
});

test("共享取单取回到购物车、强制释放成功 / 失败都经 presenter 记审计", async () => {
  const audit = auditSink();
  const repository = new Repository();
  const orchestrator = auditedService(
    new Cart(emptySnapshot()),
    repository,
    audit,
  );
  const presenter = new HeldOrdersPresenter(orchestrator);
  const remoteGuid = "11111111-2222-4333-8444-555555555555";
  let forceReleaseFails = false;
  presenter.attachSharedOrders({
    listRemotePending: async () => [],
    takeRemoteHold: async (holdGuid) => ({
      ok: true,
      outcome: "restored",
      holdGuid,
    }),
    recallLocalPublication: async (holdGuid) => ({
      ok: false,
      outcome: "conflict",
      holdGuid,
    }),
    forceRelease: async ({ holdGuid }) => {
      if (forceReleaseFails) throw new Error("server 500");
      return { ok: true, code: "force-released", holdId: holdGuid };
    },
  });

  assert.equal((await presenter.takeRemote(remoteGuid)).code, "recalled");
  assert.equal(
    (await presenter.recallLocalShared(remoteGuid)).code,
    "shared-conflict",
  );
  assert.equal(
    (await presenter.forceRelease(remoteGuid, "  Lane 2 crashed \n mid-sale ")).code,
    "force-released",
  );
  forceReleaseFails = true;
  assert.equal(
    (await presenter.forceRelease(remoteGuid, "retry")).code,
    "force-release-failed",
  );
  presenter.destroy();

  assert.deepEqual(
    audit.events.map((event) => [
      event.eventType,
      event.payload.outcome,
      event.payload.reasonCode,
      event.payload.result,
    ]),
    [
      ["ORDER_RECALL", "Succeeded", "SHARED_HELD_ORDER", "recalled"],
      ["ORDER_HOLD", "Succeeded", "FORCE_RELEASE", "force-released"],
      ["ORDER_HOLD", "Failed", "FORCE_RELEASE", "failed"],
    ],
  );
  for (const event of audit.events) {
    assertHeldOrderActor(event);
    assert.equal(event.correlationId, remoteGuid);
  }
  assert.equal(audit.events[1]!.payload.safeMessage, "Lane 2 crashed   mid-sale");
  assert.equal(
    audit.events[2]!.payload.safeMessage,
    "FORCE_RELEASE_FAILED: retry",
  );
});

test("取单 claim 仓储抛错仍返回 claim-failed，并把原始异常写进挂单诊断日志", async () => {
  const drafts: ApplicationLogDraft[] = [];
  const uninstall = installSwallowedErrorSink((draft) => drafts.push(draft));
  try {
    const repository = new Repository();
    const failure = Object.assign(new Error("database is locked"), {
      code: "SQLITE_BUSY",
    });
    repository.claimRecall = async () => {
      throw failure;
    };
    const cart = new Cart(emptySnapshot());
    const result = await service(cart, repository).recall("hold-1");
    assert.deepEqual(result, {
      ok: false,
      code: "claim-failed",
      holdId: "hold-1",
    });
    assert.equal(cart.value.recallBinding, null, "失败时不改动购物车");
    assert.equal(drafts.length, 1);
    const draft = drafts[0]!;
    assert.equal(draft.level, "Error");
    assert.equal(draft.category, "held-order.diagnostic");
    assert.equal(draft.error, failure);
    assert.equal(draft.properties?.action, "recall-claim");
    assert.equal(draft.properties?.errorCode, "claim-failed");
    assert.equal(draft.properties?.errorOwnCode, "SQLITE_BUSY");
    assert.equal(draft.properties?.["ctx.holdId"], "hold-1");
  } finally {
    uninstall();
  }
});
