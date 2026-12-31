import assert from "node:assert/strict";
import test from "node:test";

import {
  INSTALLMENTS_ADD_REPAYMENT_PERMISSION,
  INSTALLMENTS_CANCEL_PERMISSION,
  INSTALLMENTS_CREATE_PERMISSION,
} from "@hb/pos-domain/features/installments/installment-authorization";
import type { InstallmentAuditPort } from "./installment-audit";
import { InstallmentCheckoutPresenter } from "./installment-checkout-presenter";
import type {
  InstallmentDetails,
} from "./installment-models";
import {
  InstallmentWorkflowError,
  type InstallmentWorkflowCreateInput,
  type InstallmentWorkflowPort,
  type InstallmentWorkflowRepaymentInput,
} from "./installment-presenter";

import type { AuditEventDraft } from "@/core/contracts";
import type { ApplicationLogDraft } from "@/core/logging/application-log";
import { installSwallowedErrorSink } from "@/core/logging/swallowed-error-log";
import { PAYMENT_PERMISSION } from "@/features/payments/runtime/payment-checkout-runtime";
import {
  installmentCreatePaymentEntry,
  installmentRepaymentPaymentEntry,
} from "@/features/payments/ui/unified-payment-entry";

const CHECKOUT_ID = "11111111-1111-4111-8111-111111111111";
const INSTALLMENT_ID = "22222222-2222-4222-8222-222222222222";

test("新分期只暂存一个现金 tender，并区分实收、入账和找零", async () => {
  const createInputs: InstallmentWorkflowCreateInput[] = [];
  const workflow = workflowStub({
    create: async (input) => {
      createInputs.push(input);
      return details({ balanceCents: 0, status: "PaidOff" });
    },
  });
  const presenter = new InstallmentCheckoutPresenter({
    entry: installmentCreatePaymentEntry({
      checkoutIntentId: CHECKOUT_ID,
      expectedCartRevision: 7,
    }),
    createDrafts: {
      getSnapshot: () => ({
        revision: 7,
        totalCents: 5_000,
        lines: [
          {
            lineKey: "line-1",
            displayName: "测试商品",
            quantity: "1",
            actualAmountCents: 5_000,
          },
        ],
      }),
      subscribe: () => () => undefined,
    },
    initialOnline: true,
    permissions: createPermissions(),
    workflow,
    createTenderId: () => "tender-1",
  });

  assert.equal(await presenter.initialize(), true);
  assert.equal(presenter.getState().attemptCreatedAtIso, null);
  presenter.openInstallmentCustomerEditor();
  presenter.setInstallmentCustomerDraftName("顾客甲");
  presenter.setInstallmentCustomerDraftPhone("0400000000");
  presenter.saveInstallmentCustomer();
  assert.equal(presenter.selectMethod("cash"), true);
  presenter.setAmountText("60.00");
  assert.equal(await presenter.submitSelected(), true);
  assert.equal(presenter.getState().tenders.length, 1);
  assert.deepEqual(presenter.getState().checkout.cash, {
    tenderedCents: 6_000,
    appliedCents: 5_000,
    changeCents: 1_000,
  });
  assert.equal(
    presenter.getState().checkout.fullInstallmentConfirmationRequired,
    true,
  );

  assert.equal(await presenter.confirm(), false);
  assert.equal(createInputs.length, 0);
  assert.equal(
    await presenter.confirm({
      acknowledgeFullInstallmentPayment: true,
    }),
    true,
  );
  assert.equal(createInputs[0]?.method, "cash");
  assert.equal(createInputs[0]?.downPaymentCents, 5_000);
  assert.equal(createInputs[0]?.cashTenderedCents, 6_000);
  assert.equal(createInputs[0]?.cardProvider, undefined);
  assert.equal(createInputs[0]?.customerName, "顾客甲");
  assert.equal(
    await presenter.confirm({
      acknowledgeFullInstallmentPayment: true,
    }),
    false,
  );
  assert.equal(createInputs.length, 1);
});

test("新分期公开 WPF 最低金额和顾客必填错误，不调用 workflow", async () => {
  const belowTotal = new InstallmentCheckoutPresenter({
    entry: installmentCreatePaymentEntry({
      checkoutIntentId: CHECKOUT_ID,
      expectedCartRevision: 7,
    }),
    createDrafts: {
      getSnapshot: () => ({
        revision: 7,
        totalCents: 4_999,
        lines: [
          {
            lineKey: "line-below-total",
            displayName: "低于最低金额",
            quantity: "1",
            actualAmountCents: 4_999,
          },
        ],
      }),
      subscribe: () => () => undefined,
    },
    initialOnline: true,
    permissions: createPermissions(),
    workflow: workflowStub(),
    createTenderId: () => "tender-below-total",
  });

  assert.equal(await belowTotal.initialize(), false);
  assert.equal(
    belowTotal.getState().fieldIssue,
    "installment-total-below-minimum",
  );

  const createInputs: InstallmentWorkflowCreateInput[] = [];
  const presenter = new InstallmentCheckoutPresenter({
    entry: installmentCreatePaymentEntry({
      checkoutIntentId: CHECKOUT_ID,
      expectedCartRevision: 7,
    }),
    createDrafts: {
      getSnapshot: () => ({
        revision: 7,
        totalCents: 5_000,
        lines: [
          {
            lineKey: "line-minimum",
            displayName: "最低金额",
            quantity: "1",
            actualAmountCents: 5_000,
          },
        ],
      }),
      subscribe: () => () => undefined,
    },
    initialOnline: true,
    permissions: createPermissions(),
    workflow: workflowStub({
      create: async (input) => {
        createInputs.push(input);
        return details({});
      },
    }),
    createTenderId: () => "tender-minimum",
  });

  assert.equal(await presenter.initialize(), true);
  presenter.openInstallmentCustomerEditor();
  presenter.saveInstallmentCustomer();
  assert.equal(
    presenter.getState().fieldIssue,
    "installment-customer-required",
  );
  presenter.setAmountText("19.99");
  assert.equal(await presenter.submitSelected(), false);
  assert.equal(
    presenter.getState().fieldIssue,
    "installment-down-payment-below-minimum",
  );

  presenter.setAmountText("20.00");
  assert.equal(await presenter.submitSelected(), true);
  assert.equal(await presenter.confirm(), false);
  assert.equal(
    presenter.getState().fieldIssue,
    "installment-customer-required",
  );
  assert.equal(createInputs.length, 0);
});

test("新分期含 0 元商品行：不开放收款、提示先删除或改价，且不调用 workflow", async () => {
  const createInputs: InstallmentWorkflowCreateInput[] = [];
  const presenter = new InstallmentCheckoutPresenter({
    entry: installmentCreatePaymentEntry({
      checkoutIntentId: CHECKOUT_ID,
      expectedCartRevision: 7,
    }),
    createDrafts: {
      getSnapshot: () => ({
        revision: 7,
        totalCents: 6_000,
        lines: [
          {
            lineKey: "line-paid",
            displayName: "正常商品",
            quantity: "1",
            actualAmountCents: 6_000,
          },
          {
            lineKey: "line-free",
            displayName: "0 元赠品",
            quantity: "1",
            actualAmountCents: 0,
          },
        ],
      }),
      subscribe: () => () => undefined,
    },
    initialOnline: true,
    permissions: createPermissions(),
    workflow: workflowStub({
      create: async (input) => {
        createInputs.push(input);
        return details({});
      },
    }),
    createTenderId: () => "tender-zero-line",
  });

  // 服务端不接受金额为 0 的分期行，而首付会先于提交扣下，所以这里不允许开始收款。
  assert.equal(await presenter.initialize(), false);
  assert.equal(presenter.getState().fieldIssue, "installment-lines-invalid");
  assert.equal(presenter.getState().allowedActions.start, false);
  assert.equal(await presenter.submitSelected(), false);
  assert.equal(createInputs.length, 0);
});

test("新分期顾客姓名 / 电话输入按服务端列宽（100 / 40）截断", async () => {
  const presenter = new InstallmentCheckoutPresenter({
    entry: installmentCreatePaymentEntry({
      checkoutIntentId: CHECKOUT_ID,
      expectedCartRevision: 7,
    }),
    createDrafts: {
      getSnapshot: () => ({
        revision: 7,
        totalCents: 5_000,
        lines: [
          {
            lineKey: "line-minimum",
            displayName: "最低金额",
            quantity: "1",
            actualAmountCents: 5_000,
          },
        ],
      }),
      subscribe: () => () => undefined,
    },
    initialOnline: true,
    permissions: createPermissions(),
    workflow: workflowStub(),
    createTenderId: () => "tender-caps",
  });
  assert.equal(await presenter.initialize(), true);
  presenter.openInstallmentCustomerEditor();

  presenter.setInstallmentCustomerDraftName("名".repeat(150));
  presenter.setInstallmentCustomerDraftPhone("1".repeat(80));

  const customer = presenter.getState().checkout.installmentCustomer;
  assert.equal(customer?.draftName.length, 100);
  assert.equal(customer?.draftPhone.length, 40);
});

test("还款顾客只读，银行卡拒绝超付并冻结所选 Linkly provider", async () => {
  const repaymentInputs: InstallmentWorkflowRepaymentInput[] = [];
  const presenter = new InstallmentCheckoutPresenter({
    entry: installmentRepaymentPaymentEntry(INSTALLMENT_ID),
    createDrafts: {
      getSnapshot: () => null,
      subscribe: () => () => undefined,
    },
    initialOnline: true,
    permissions: repaymentPermissions(),
    workflow: workflowStub({
      addRepayment: async (input) => {
        repaymentInputs.push(input);
        return details({ balanceCents: 2_000 });
      },
    }),
    createTenderId: () => "tender-2",
  });

  assert.equal(await presenter.initialize(), true);
  const customer = presenter.getState().checkout.installmentCustomer;
  assert.equal(customer?.editable, false);
  assert.equal(customer?.name, "顾客");
  assert.equal(presenter.selectMethod("linkly-cloud"), true);
  presenter.setAmountText("31.00");
  assert.equal(await presenter.submitSelected(), false);
  assert.equal(
    presenter.getState().fieldIssue,
    "amount-exceeds-remaining",
  );
  presenter.setAmountText("10.00");
  assert.equal(await presenter.submitSelected(), true);
  assert.equal(
    presenter.getState().checkout.fullInstallmentConfirmationRequired,
    false,
  );
  assert.equal(await presenter.confirm(), true);
  assert.equal(repaymentInputs[0]?.method, "card");
  assert.equal(repaymentInputs[0]?.cardProvider, "linkly-cloud");
  assert.equal(repaymentInputs[0]?.cashTenderedCents, undefined);
});

test("Zeller 可用于首付和续付：冻结所选通道为 zeller；低于 1.00 澳元在调用 workflow 之前拦下", async () => {
  const repaymentInputs: InstallmentWorkflowRepaymentInput[] = [];
  const presenter = new InstallmentCheckoutPresenter({
    entry: installmentRepaymentPaymentEntry(INSTALLMENT_ID),
    createDrafts: {
      getSnapshot: () => null,
      subscribe: () => () => undefined,
    },
    initialOnline: true,
    permissions: repaymentPermissions(),
    workflow: workflowStub({
      listPaymentProviderAvailability: async () => [
        { provider: "zeller", available: true, blocker: null },
      ],
      addRepayment: async (input) => {
        repaymentInputs.push(input);
        return details({ balanceCents: 2_000 });
      },
    }),
    createTenderId: () => "tender-zeller",
  });

  assert.equal(await presenter.initialize(), true);
  assert.equal(presenter.selectMethod("zeller"), true);
  presenter.setAmountText("0.99");
  assert.equal(await presenter.submitSelected(), false);
  assert.equal(presenter.getState().fieldIssue, "zeller-amount-below-minimum");
  assert.equal(presenter.getState().tenders.length, 0);

  presenter.setAmountText("1.00");
  assert.equal(await presenter.submitSelected(), true);
  assert.equal(presenter.getState().tenders[0]?.provider, "zeller");
  assert.equal(await presenter.confirm(), true);
  assert.equal(repaymentInputs.length, 1);
  assert.equal(repaymentInputs[0]?.method, "card");
  assert.equal(repaymentInputs[0]?.cardProvider, "zeller");
  assert.equal(repaymentInputs[0]?.amountCents, 100);
});

test("续付遇到占用 / 服务端未放开通道：支付页给出可区分的「本次未收款」提示，其余失败仍是通用提示", async () => {
  const cases: ReadonlyArray<readonly [InstallmentWorkflowError, string]> = [
    [new InstallmentWorkflowError("claim-busy", "busy"), "INSTALLMENT_REPAYMENT_BUSY"],
    [
      new InstallmentWorkflowError("payment-method-unsupported", "unsupported"),
      "INSTALLMENT_REPAYMENT_METHOD_UNSUPPORTED",
    ],
    [new InstallmentWorkflowError("online-required", "offline"), "ONLINE_REQUIRED"],
    [new InstallmentWorkflowError("conflict", "changed"), "PAYMENT_CHECKOUT_FAILED"],
    [new InstallmentWorkflowError("claim-review-required", "review"), "PAYMENT_CHECKOUT_FAILED"],
  ];
  for (const [error, expectedCode] of cases) {
    const presenter = new InstallmentCheckoutPresenter({
      entry: installmentRepaymentPaymentEntry(INSTALLMENT_ID),
      createDrafts: {
        getSnapshot: () => null,
        subscribe: () => () => undefined,
      },
      initialOnline: true,
      permissions: repaymentPermissions(),
      workflow: workflowStub({
        addRepayment: async () => {
          throw error;
        },
        // 占用 / 通道未放开发生在任何 provider 调用之前、本地 action 已终结：没有需要恢复的本机事实。
        hasRecoveryRequired: async () => false,
      }),
      createTenderId: () => `tender-${error.code}`,
    });

    assert.equal(await presenter.initialize(), true);
    assert.equal(presenter.selectMethod("linkly-cloud"), true);
    presenter.setAmountText("10.00");
    assert.equal(await presenter.submitSelected(), true);
    assert.equal(await presenter.confirm(), false, error.code);
    assert.equal(presenter.getState().runtimeErrorCode, expectedCode, error.code);
    // 没有本机恢复事实：回到可重新选择付款方式的状态，不伪造恢复入口。
    assert.equal(presenter.getState().phase, "ready", error.code);
    assert.equal(presenter.getState().allowedActions.recover, false, error.code);
  }
});

test("现金续付先准备再确认，重复点击不重复调用任一阶段", async () => {
  let prepareCalls = 0;
  let confirmCalls = 0;
  let addRepaymentCalls = 0;
  let monotonicMilliseconds = 100;
  const performanceEvents: unknown[] = [];
  const presenter = new InstallmentCheckoutPresenter({
    entry: installmentRepaymentPaymentEntry(INSTALLMENT_ID),
    createDrafts: {
      getSnapshot: () => null,
      subscribe: () => () => undefined,
    },
    initialOnline: true,
    permissions: repaymentPermissions(),
    workflow: workflowStub({
      addRepayment: async () => {
        addRepaymentCalls += 1;
        return details({});
      },
      prepareCashRepayment: async () => {
        prepareCalls += 1;
        return {
          installmentGuid: INSTALLMENT_ID,
          operationHash: "sha256:operation-1",
          amountCents: 1_000,
          path: "prepare-provider-v1",
        };
      },
      confirmPreparedCashRepayment: async () => {
        confirmCalls += 1;
        monotonicMilliseconds = 145;
        return details({ balanceCents: 2_000 });
      },
    }),
    createTenderId: () => "cash-repayment-tender",
    monotonicNowMilliseconds: () => monotonicMilliseconds,
    performanceRecorder: {
      record(event) {
        performanceEvents.push(event);
      },
    },
  });

  assert.equal(await presenter.initialize(), true);
  assert.equal(presenter.selectMethod("cash"), true);
  presenter.setAmountText("10.00");
  assert.equal(await presenter.submitSelected(), true);
  assert.equal(prepareCalls, 1);
  assert.equal(addRepaymentCalls, 0);
  assert.equal(presenter.getState().phase, "cash-collection-ready");
  assert.equal(presenter.getState().checkout.cash.appliedCents, 1_000);

  const confirmations = await Promise.all([
    presenter.confirm(),
    presenter.confirm(),
  ]);
  assert.deepEqual(confirmations, [true, false]);
  assert.equal(confirmCalls, 1);
  assert.equal(presenter.getState().phase, "success");
  assert.deepEqual(performanceEvents, []);
  presenter.recordSuccessRendered();
  presenter.recordSuccessRendered();
  assert.deepEqual(performanceEvents, [{
    name: "presenter-success",
    elapsedMs: 45,
    operationHash: "sha256:operation-1",
    path: "prepare-provider-v1",
    outcome: "success",
  }]);
});

test("现金续付准备失败且无耐久 action 时恢复 ready 并允许重试", async () => {
  for (const error of [
    new InstallmentWorkflowError("online-required", "offline"),
    new InstallmentWorkflowError("conflict", "capability unavailable"),
  ]) {
    let recoveryChecks = 0;
    const presenter = new InstallmentCheckoutPresenter({
      entry: installmentRepaymentPaymentEntry(INSTALLMENT_ID),
      createDrafts: {
        getSnapshot: () => null,
        subscribe: () => () => undefined,
      },
      initialOnline: true,
      permissions: repaymentPermissions(),
      workflow: workflowStub({
        prepareCashRepayment: async () => {
          throw error;
        },
        hasRecoveryRequired: async () => {
          recoveryChecks += 1;
          return false;
        },
      }),
      createTenderId: () => "cash-prepare-retry-tender",
    });

    assert.equal(await presenter.initialize(), true);
    assert.equal(presenter.selectMethod("cash"), true);
    presenter.setAmountText("10.00");
    assert.equal(await presenter.submitSelected(), false);
    assert.equal(recoveryChecks, 1);
    assert.equal(presenter.getState().phase, "ready");
    assert.equal(presenter.getState().allowedActions.start, true);
    assert.equal(presenter.getState().allowedActions.addCash, true);
    assert.equal(presenter.getState().allowedActions.recover, false);
    assert.equal(presenter.getState().checkout.canConfirm, false);
    assert.equal(presenter.getState().checkout.cashRepaymentStatus, "idle");
    assert.equal(
      presenter.getState().runtimeErrorCode,
      error.code === "online-required"
        ? "ONLINE_REQUIRED"
        : "PAYMENT_CHECKOUT_FAILED",
    );
  }
});

test("现金续付准备失败且耐久事实为真或无法核实时强制恢复", async () => {
  for (const hasRecoveryRequired of [
    async () => true,
    async (): Promise<boolean> => {
      throw new Error("ledger unavailable");
    },
  ]) {
    const presenter = new InstallmentCheckoutPresenter({
      entry: installmentRepaymentPaymentEntry(INSTALLMENT_ID),
      createDrafts: {
        getSnapshot: () => null,
        subscribe: () => () => undefined,
      },
      initialOnline: true,
      permissions: repaymentPermissions(),
      workflow: workflowStub({
        prepareCashRepayment: async () => {
          throw new InstallmentWorkflowError("conflict", "prepare failed");
        },
        hasRecoveryRequired,
      }),
      createTenderId: () => "cash-prepare-recovery-tender",
    });

    assert.equal(await presenter.initialize(), true);
    assert.equal(presenter.selectMethod("cash"), true);
    presenter.setAmountText("10.00");
    assert.equal(await presenter.submitSelected(), false);
    assert.equal(presenter.getState().phase, "recovery-required");
    assert.equal(presenter.getState().allowedActions.recover, true);
  }
});

test("现金续付第二步先显示专属确认中状态并锁定按钮", async () => {
  let resolveConfirmation!: (value: InstallmentDetails) => void;
  let confirmCalls = 0;
  const confirmation = new Promise<InstallmentDetails>((resolve) => {
    resolveConfirmation = resolve;
  });
  const presenter = new InstallmentCheckoutPresenter({
    entry: installmentRepaymentPaymentEntry(INSTALLMENT_ID),
    createDrafts: {
      getSnapshot: () => null,
      subscribe: () => () => undefined,
    },
    initialOnline: true,
    permissions: repaymentPermissions(),
    workflow: workflowStub({
      prepareCashRepayment: async () => ({
        installmentGuid: INSTALLMENT_ID,
        operationHash: "sha256:operation-confirming",
        amountCents: 1_000,
      }),
      confirmPreparedCashRepayment: async () => {
        confirmCalls += 1;
        return confirmation;
      },
    }),
    createTenderId: () => "cash-confirming-tender",
  });

  assert.equal(await presenter.initialize(), true);
  assert.equal(presenter.selectMethod("cash"), true);
  presenter.setAmountText("10.00");
  await presenter.submitSelected();

  const confirming = presenter.confirm();
  await Promise.resolve();
  assert.equal(confirmCalls, 1);
  assert.equal(presenter.getState().phase, "cash-confirming");
  assert.equal(presenter.getState().busy, true);
  assert.equal(presenter.getState().checkout.cashRepaymentStatus, "confirming");

  resolveConfirmation(details({ balanceCents: 2_000 }));
  assert.equal(await confirming, true);
});

test("Prepared 现金续付重启后重建 tender 并可从恢复页确认", async () => {
  let confirmCalls = 0;
  const presenter = new InstallmentCheckoutPresenter({
    entry: null,
    createDrafts: {
      getSnapshot: () => null,
      subscribe: () => () => undefined,
    },
    initialOnline: true,
    permissions: repaymentPermissions(),
    workflow: workflowStub({
      recoverBlocking: async () => {
        throw new InstallmentWorkflowError(
          "cash-confirmation-required",
          "check drawer",
        );
      },
      inspectPreparedCashRepayment: async () => ({
        installmentGuid: INSTALLMENT_ID,
        operationHash: "sha256:recovered-operation",
        amountCents: 1_000,
        path: "recovery",
      }),
      confirmPreparedCashRepayment: async () => {
        confirmCalls += 1;
        return details({ balanceCents: 2_000 });
      },
    }),
    createTenderId: () => "recovered-cash-tender",
  });

  assert.equal(await presenter.initialize(), true);
  assert.equal(await presenter.recover(), false);
  assert.equal(presenter.getState().checkout.flow, "installment-repayment");
  assert.equal(presenter.getState().checkout.cashRepaymentStatus, "ready");
  assert.equal(presenter.getState().tenders[0]?.tenderGuid, "recovered-cash-tender");
  assert.equal(presenter.getState().tenders[0]?.amount.cents, 1_000);
  assert.equal(await presenter.confirm(), true);
  assert.equal(confirmCalls, 1);
  assert.equal(presenter.getState().phase, "success");
});

test("现金已进入确认后失败只允许恢复提交，不再次显示收款确认", async () => {
  const presenter = new InstallmentCheckoutPresenter({
    entry: installmentRepaymentPaymentEntry(INSTALLMENT_ID),
    createDrafts: {
      getSnapshot: () => null,
      subscribe: () => () => undefined,
    },
    initialOnline: true,
    permissions: repaymentPermissions(),
    workflow: workflowStub({
      prepareCashRepayment: async () => ({
        installmentGuid: INSTALLMENT_ID,
        operationHash: "sha256:cash-collected",
        amountCents: 1_000,
        path: "prepare-provider-v1",
      }),
      confirmPreparedCashRepayment: async () => {
        throw new InstallmentWorkflowError(
          "payment-recovery-required",
          "commit timed out",
        );
      },
      hasRecoveryRequired: async () => true,
    }),
    createTenderId: () => "cash-collected-tender",
  });

  assert.equal(await presenter.initialize(), true);
  assert.equal(presenter.selectMethod("cash"), true);
  presenter.setAmountText("10.00");
  assert.equal(await presenter.submitSelected(), true);
  assert.equal(await presenter.confirm(), false);
  assert.equal(presenter.getState().phase, "recovery-required");
  assert.equal(presenter.getState().checkout.canConfirm, false);
  assert.equal(presenter.getState().checkout.cashRepaymentStatus, "idle");
  assert.equal(presenter.getState().allowedActions.recover, true);
});

test("现金续付初次 prepare 仅在 Cancel 权限与 runtime 方法同时存在时开放取消", async () => {
  for (const canCancel of [false, true]) {
    for (const hasRuntimeMethod of [false, true]) {
      const presenter = new InstallmentCheckoutPresenter({
        entry: installmentRepaymentPaymentEntry(INSTALLMENT_ID),
        createDrafts: {
          getSnapshot: () => null,
          subscribe: () => () => undefined,
        },
        initialOnline: true,
        permissions: repaymentPermissions({ canCancel }),
        workflow: workflowStub({
          prepareCashRepayment: async () => ({
            installmentGuid: INSTALLMENT_ID,
            operationHash: `sha256:cash-cancel-gate-${String(canCancel)}-${String(hasRuntimeMethod)}`,
            amountCents: 1_000,
          }),
          ...(hasRuntimeMethod
            ? { cancelPreparedCashRepayment: async () => undefined }
            : {}),
        }),
        createTenderId: () =>
          `cash-cancel-gate-${String(canCancel)}-${String(hasRuntimeMethod)}-tender`,
      });

      assert.equal(await presenter.initialize(), true);
      assert.equal(presenter.selectMethod("cash"), true);
      presenter.setAmountText("10.00");
      assert.equal(await presenter.submitSelected(), true);
      assert.equal(
        presenter.getState().allowedActions.cancel,
        canCancel && hasRuntimeMethod,
      );
    }
  }
});

test("不可确认的 Unknown 与 ProviderPending Prepared 只为主管重建取消 fence", async () => {
  const scenarios = [
    {
      name: "Unknown+Prepared",
      recoveryError: new InstallmentWorkflowError(
        "payment-recovery-required",
        "unknown prepared claim",
      ),
      confirmationInspectCalls: 0,
    },
    {
      name: "ProviderPending+Prepared",
      recoveryError: new InstallmentWorkflowError(
        "cash-confirmation-required",
        "original cashier required",
      ),
      confirmationInspectCalls: 1,
    },
  ] as const;

  for (const scenario of scenarios) {
    let inspectPreparedCalls = 0;
    let inspectCancellableCalls = 0;
    let confirmCalls = 0;
    const workflow = workflowStub({
      recoverBlocking: async () => {
        throw scenario.recoveryError;
      },
      inspectPreparedCashRepayment: async () => {
        inspectPreparedCalls += 1;
        return null;
      },
      inspectCancellablePreparedCashRepayment: async () => {
        inspectCancellableCalls += 1;
        return {
          installmentGuid: INSTALLMENT_ID,
          operationHash: `sha256:${scenario.name}`,
          amountCents: 1_000,
          path: "recovery" as const,
        };
      },
      confirmPreparedCashRepayment: async () => {
        confirmCalls += 1;
        return details({ balanceCents: 2_000 });
      },
      cancelPreparedCashRepayment: async () => undefined,
    });
    const presenter = new InstallmentCheckoutPresenter({
      entry: null,
      createDrafts: {
        getSnapshot: () => null,
        subscribe: () => () => undefined,
      },
      initialOnline: true,
      permissions: repaymentPermissions({ canCancel: true }),
      workflow,
      createTenderId: () => `${scenario.name}-cancel-tender`,
    });

    assert.equal(await presenter.initialize(), true);
    assert.equal(await presenter.recover(), false);
    assert.equal(inspectPreparedCalls, scenario.confirmationInspectCalls);
    assert.equal(inspectCancellableCalls, 1);
    assert.equal(presenter.getState().phase, "recovery-required");
    assert.equal(presenter.getState().runtimeErrorCode, "PAYMENT_RECOVERY_FAILED");
    assert.equal(presenter.getState().checkout.canConfirm, false);
    assert.equal(presenter.getState().checkout.cashRepaymentStatus, "idle");
    assert.equal(presenter.getState().tenders.length, 1);
    assert.equal(presenter.getState().tenders[0]?.method, "cash");
    assert.equal(presenter.getState().tenders[0]?.reversible, false);
    assert.deepEqual(
      Object.entries(presenter.getState().allowedActions)
        .filter(([, enabled]) => enabled)
        .map(([action]) => action),
      ["cancel"],
    );
    assert.equal(await presenter.confirm(), false);
    assert.equal(confirmCalls, 0);
  }
});

test("无 Cancel 权限时不探测可取消 Prepared 且保持恢复阻断", async () => {
  let inspectCancellableCalls = 0;
  const workflow = workflowStub({
    recoverBlocking: async () => {
      throw new InstallmentWorkflowError(
        "payment-recovery-required",
        "unknown prepared claim",
      );
    },
    inspectCancellablePreparedCashRepayment: async () => {
      inspectCancellableCalls += 1;
      return {
        installmentGuid: INSTALLMENT_ID,
        operationHash: "sha256:unauthorized-cancellable-prepared",
        amountCents: 1_000,
        path: "recovery" as const,
      };
    },
    cancelPreparedCashRepayment: async () => undefined,
  });
  const presenter = new InstallmentCheckoutPresenter({
    entry: null,
    createDrafts: {
      getSnapshot: () => null,
      subscribe: () => () => undefined,
    },
    initialOnline: true,
    permissions: repaymentPermissions(),
    workflow,
    createTenderId: () => "unauthorized-cancellable-prepared-tender",
  });

  assert.equal(await presenter.initialize(), true);
  assert.equal(await presenter.recover(), false);
  assert.equal(inspectCancellableCalls, 0);
  assert.equal(presenter.getState().phase, "recovery-required");
  assert.equal(presenter.getState().allowedActions.cancel, false);
  assert.equal(presenter.getState().tenders.length, 0);
});

test("尚未收现取消续付为单飞操作，成功后清空 fence 并回到可重试状态", async () => {
  let cancelCalls = 0;
  let resolveCancellation!: () => void;
  const cancellation = new Promise<void>((resolve) => {
    resolveCancellation = resolve;
  });
  const presenter = new InstallmentCheckoutPresenter({
    entry: installmentRepaymentPaymentEntry(INSTALLMENT_ID),
    createDrafts: {
      getSnapshot: () => null,
      subscribe: () => () => undefined,
    },
    initialOnline: true,
    permissions: repaymentPermissions({ canCancel: true }),
    workflow: workflowStub({
      prepareCashRepayment: async () => ({
        installmentGuid: INSTALLMENT_ID,
        operationHash: "sha256:cash-cancel-success",
        amountCents: 1_000,
        path: "prepare-provider-v1",
      }),
      cancelPreparedCashRepayment: async () => {
        cancelCalls += 1;
        await cancellation;
      },
    }),
    createTenderId: () => "cash-cancel-success-tender",
  });

  assert.equal(await presenter.initialize(), true);
  assert.equal(presenter.selectMethod("cash"), true);
  presenter.setAmountText("10.00");
  assert.equal(await presenter.submitSelected(), true);
  assert.equal(presenter.getState().allowedActions.cancel, true);

  const firstCancellation = presenter.cancel();
  const duplicateCancellation = presenter.cancel();
  await Promise.resolve();
  assert.equal(cancelCalls, 1);
  assert.equal(presenter.getState().busy, true);

  resolveCancellation();
  assert.deepEqual(
    await Promise.all([firstCancellation, duplicateCancellation]),
    [true, false],
  );
  assert.equal(presenter.getState().phase, "ready");
  assert.equal(presenter.getState().runtimeErrorCode, null);
  assert.equal(presenter.getState().tenders.length, 0);
  assert.equal(presenter.getState().remaining.cents, 3_000);
  assert.equal(presenter.getState().checkout.canConfirm, false);
  assert.equal(presenter.getState().checkout.cashRepaymentStatus, "idle");
  assert.deepEqual(presenter.getState().checkout.cash, {
    tenderedCents: 0,
    appliedCents: 0,
    changeCents: 0,
  });
  assert.equal(presenter.getState().allowedActions.start, true);
  assert.equal(presenter.getState().allowedActions.addCash, true);
  assert.equal(presenter.getState().allowedActions.cancel, false);
  assert.equal(presenter.getState().allowedActions.recover, false);
});

test("恢复出的 Prepared 现金取消成功后不显示支付成功并允许安全返回", async () => {
  let cancelCalls = 0;
  const presenter = new InstallmentCheckoutPresenter({
    entry: null,
    createDrafts: {
      getSnapshot: () => null,
      subscribe: () => () => undefined,
    },
    initialOnline: true,
    permissions: repaymentPermissions({ canCancel: true }),
    workflow: workflowStub({
      recoverBlocking: async () => {
        throw new InstallmentWorkflowError(
          "cash-confirmation-required",
          "check drawer",
        );
      },
      inspectPreparedCashRepayment: async () => ({
        installmentGuid: INSTALLMENT_ID,
        operationHash: "sha256:recovered-cash-cancel",
        amountCents: 1_000,
        path: "recovery",
      }),
      cancelPreparedCashRepayment: async () => {
        cancelCalls += 1;
      },
    }),
    createTenderId: () => "recovered-cash-cancel-tender",
  });

  assert.equal(await presenter.initialize(), true);
  assert.equal(await presenter.recover(), false);
  assert.equal(presenter.getState().allowedActions.cancel, true);
  assert.equal(await presenter.cancel(), true);
  assert.equal(cancelCalls, 1);
  assert.equal(presenter.getState().phase, "cancelled");
  assert.notEqual(presenter.getState().phase, "success");
  assert.equal(presenter.getState().tenders.length, 0);
  assert.equal(presenter.getState().allowedActions.recover, false);
  assert.equal(presenter.getState().allowedActions.cancel, false);
});

test("尚未收现取消超时只开放同一 cancel 重放，禁止 recover 重新开放确认", async () => {
  let cancelCalls = 0;
  let recoverCalls = 0;
  const presenter = new InstallmentCheckoutPresenter({
    entry: installmentRepaymentPaymentEntry(INSTALLMENT_ID),
    createDrafts: {
      getSnapshot: () => null,
      subscribe: () => () => undefined,
    },
    initialOnline: true,
    permissions: repaymentPermissions({ canCancel: true }),
    workflow: workflowStub({
      recoverBlocking: async () => {
        recoverCalls += 1;
        return details({ balanceCents: 2_000 });
      },
      prepareCashRepayment: async () => ({
        installmentGuid: INSTALLMENT_ID,
        operationHash: "sha256:cash-cancel-timeout",
        amountCents: 1_000,
      }),
      cancelPreparedCashRepayment: async () => {
        cancelCalls += 1;
        if (cancelCalls === 1) throw new Error("timeout");
      },
    }),
    createTenderId: () => "cash-cancel-timeout-tender",
  });

  assert.equal(await presenter.initialize(), true);
  assert.equal(presenter.selectMethod("cash"), true);
  presenter.setAmountText("10.00");
  assert.equal(await presenter.submitSelected(), true);
  assert.equal(await presenter.cancel(), false);
  assert.equal(presenter.getState().phase, "recovery-required");
  assert.equal(
    presenter.getState().runtimeErrorCode,
    "INSTALLMENT_CASH_CANCELLATION_FAILED",
  );
  assert.equal(presenter.getState().tenders.length, 1);
  assert.equal(presenter.getState().tenders[0]?.method, "cash");
  assert.equal(presenter.getState().tenders[0]?.reversible, false);
  assert.equal(presenter.getState().checkout.canConfirm, false);
  assert.equal(presenter.getState().checkout.cashRepaymentStatus, "idle");
  assert.equal(presenter.getState().allowedActions.start, false);
  assert.equal(presenter.getState().allowedActions.addCash, false);
  assert.equal(presenter.getState().allowedActions.cancel, true);
  assert.equal(presenter.getState().allowedActions.recover, false);
  assert.deepEqual(
    Object.entries(presenter.getState().allowedActions)
      .filter(([, enabled]) => enabled)
      .map(([action]) => action),
    ["cancel"],
  );

  assert.equal(await presenter.recover(), false);
  assert.equal(recoverCalls, 0);
  assert.equal(presenter.getState().checkout.canConfirm, false);
  assert.equal(presenter.getState().checkout.cashRepaymentStatus, "idle");

  assert.equal(await presenter.cancel(), true);
  assert.equal(cancelCalls, 2);
  assert.equal(presenter.getState().phase, "ready");
  assert.equal(presenter.getState().tenders.length, 0);
});

test("缺少取消 Prepared 现金方法时失败关闭且不改变原 fence", async () => {
  const presenter = new InstallmentCheckoutPresenter({
    entry: installmentRepaymentPaymentEntry(INSTALLMENT_ID),
    createDrafts: {
      getSnapshot: () => null,
      subscribe: () => () => undefined,
    },
    initialOnline: true,
    permissions: repaymentPermissions({ canCancel: true }),
    workflow: workflowStub({
      prepareCashRepayment: async () => ({
        installmentGuid: INSTALLMENT_ID,
        operationHash: "sha256:cash-cancel-unavailable",
        amountCents: 1_000,
      }),
    }),
    createTenderId: () => "cash-cancel-unavailable-tender",
  });

  assert.equal(await presenter.initialize(), true);
  assert.equal(presenter.selectMethod("cash"), true);
  presenter.setAmountText("10.00");
  assert.equal(await presenter.submitSelected(), true);
  const before = presenter.getState();
  assert.equal(before.allowedActions.cancel, false);
  assert.equal(
    await presenter.removeTender("cash-cancel-unavailable-tender"),
    false,
  );
  assert.equal(presenter.getState(), before);
  assert.equal(await presenter.cancel(), false);
  assert.equal(presenter.getState(), before);
  assert.equal(presenter.getState().checkout.cashRepaymentStatus, "ready");
  assert.equal(presenter.getState().tenders[0]?.reversible, false);
});

test("确认掉线按本地耐久 action 事实区分安全重试与强制恢复", async () => {
  for (const recoveryRequired of [false, true]) {
    const workflow = Object.assign(
      workflowStub({
        create: async () => {
          throw new InstallmentWorkflowError(
            "online-required",
            "offline",
          );
        },
      }),
      {
        hasRecoveryRequired: async () => recoveryRequired,
      },
    );
    const presenter = new InstallmentCheckoutPresenter({
      entry: installmentCreatePaymentEntry({
        checkoutIntentId: CHECKOUT_ID,
        expectedCartRevision: 7,
      }),
      createDrafts: {
        getSnapshot: () => ({
          revision: 7,
          totalCents: 5_000,
          lines: [
            {
              lineKey: `line-offline-${String(recoveryRequired)}`,
              displayName: "离线测试商品",
              quantity: "1",
              actualAmountCents: 5_000,
            },
          ],
        }),
        subscribe: () => () => undefined,
      },
      initialOnline: true,
      permissions: createPermissions(),
      workflow,
      createTenderId: () => `tender-offline-${String(recoveryRequired)}`,
    });

    assert.equal(await presenter.initialize(), true);
    presenter.openInstallmentCustomerEditor();
    presenter.setInstallmentCustomerDraftName("顾客丙");
    presenter.setInstallmentCustomerDraftPhone("0400000001");
    presenter.saveInstallmentCustomer();
    assert.equal(await presenter.submitSelected(), true);
    assert.equal(await presenter.confirm(), false);
    assert.equal(
      presenter.getState().runtimeErrorCode,
      "ONLINE_REQUIRED",
    );
    assert.equal(
      presenter.getState().phase,
      recoveryRequired ? "recovery-required" : "ready",
    );
    assert.equal(
      presenter.getState().allowedActions.recover,
      recoveryRequired,
    );
    assert.equal(presenter.getState().checkout.canConfirm, true);
  }
});

test("确认发生业务冲突但未落耐久 action 时不伪造恢复入口", async () => {
  const workflow = Object.assign(
    workflowStub({
      create: async () => {
        throw new InstallmentWorkflowError("conflict", "cart changed");
      },
    }),
    {
      hasRecoveryRequired: async () => false,
    },
  );
  const presenter = new InstallmentCheckoutPresenter({
    entry: installmentCreatePaymentEntry({
      checkoutIntentId: CHECKOUT_ID,
      expectedCartRevision: 7,
    }),
    createDrafts: {
      getSnapshot: () => ({
        revision: 7,
        totalCents: 5_000,
        lines: [
          {
            lineKey: "line-conflict",
            displayName: "冲突测试商品",
            quantity: "1",
            actualAmountCents: 5_000,
          },
        ],
      }),
      subscribe: () => () => undefined,
    },
    initialOnline: true,
    permissions: createPermissions(),
    workflow,
    createTenderId: () => "tender-conflict",
  });

  assert.equal(await presenter.initialize(), true);
  presenter.openInstallmentCustomerEditor();
  presenter.setInstallmentCustomerDraftName("顾客丁");
  presenter.setInstallmentCustomerDraftPhone("0400000002");
  presenter.saveInstallmentCustomer();
  assert.equal(await presenter.submitSelected(), true);
  assert.equal(await presenter.confirm(), false);
  assert.equal(presenter.getState().phase, "ready");
  assert.equal(presenter.getState().allowedActions.recover, false);
  assert.equal(
    presenter.getState().runtimeErrorCode,
    "PAYMENT_CHECKOUT_FAILED",
  );
});

function pendingCardPresenter(
  overrides: Partial<InstallmentWorkflowPort> = {},
  audit: InstallmentAuditPort | null = null,
): InstallmentCheckoutPresenter {
  return new InstallmentCheckoutPresenter({
    entry: installmentRepaymentPaymentEntry(INSTALLMENT_ID),
    audit,
    createDrafts: {
      getSnapshot: () => null,
      subscribe: () => () => undefined,
    },
    initialOnline: true,
    // 注意：没有 Installments.Cancel 权限——原收银员取消刷卡不依赖它。
    permissions: repaymentPermissions(),
    workflow: workflowStub({
      addRepayment: async () => {
        throw new InstallmentWorkflowError(
          "payment-recovery-required",
          "Installment payment outcome is unknown.",
        );
      },
      hasRecoveryRequired: async () => true,
      ...overrides,
    }),
    createTenderId: () => "card-tender",
  });
}

const CANCELLABLE_CARD = Object.freeze({
  installmentGuid: INSTALLMENT_ID,
  amountCents: 1_000,
  provider: "square" as const,
});

async function submitPendingCard(presenter: InstallmentCheckoutPresenter) {
  assert.equal(await presenter.initialize(), true);
  assert.equal(presenter.selectMethod("square"), true);
  presenter.setAmountText("10.00");
  assert.equal(await presenter.submitSelected(), true);
  assert.equal(await presenter.confirm(), false);
}

test("刷卡续付结果待确认：恢复态同时开放「恢复」和「取消」，取消成功回到可重新收款且清掉刷卡 tender", async () => {
  let cancelCalls = 0;
  let cancellable: typeof CANCELLABLE_CARD | null = CANCELLABLE_CARD;
  const presenter = pendingCardPresenter({
    inspectCancellableCardRepayment: async () => cancellable,
    cancelPendingCardRepayment: async () => {
      cancelCalls += 1;
      cancellable = null;
      return { outcome: "cancelled" };
    },
  });
  await submitPendingCard(presenter);

  const waiting = presenter.getState();
  assert.equal(waiting.phase, "recovery-required");
  assert.equal(waiting.allowedActions.recover, true);
  assert.equal(waiting.allowedActions.cancel, true);
  assert.equal(waiting.tenders.length, 1);

  // 重复点击只会取消一次（单飞）。
  const [first, second] = await Promise.all([presenter.cancel(), presenter.cancel()]);
  assert.equal(first || second, true);
  assert.equal(cancelCalls, 1);

  const cancelled = presenter.getState();
  assert.equal(cancelled.phase, "ready");
  assert.equal(cancelled.runtimeErrorCode, null);
  assert.equal(cancelled.tenders.length, 0);
  assert.equal(cancelled.allowedActions.cancel, false);
  assert.equal(cancelled.allowedActions.recover, false);
  assert.equal(cancelled.allowedActions.start, true);
  assert.equal(cancelled.orderGuid, null);
});

test("刷卡续付取消时顾客其实已付：按成功展示，而不是当作已取消", async () => {
  const presenter = pendingCardPresenter({
    inspectCancellableCardRepayment: async () => CANCELLABLE_CARD,
    cancelPendingCardRepayment: async () => ({
      outcome: "approved",
      details: details({ paidCents: 3_000, balanceCents: 2_000 }),
    }),
  });
  await submitPendingCard(presenter);

  assert.equal(await presenter.cancel(), false);

  const state = presenter.getState();
  assert.equal(state.phase, "success");
  assert.equal(state.orderGuid, INSTALLMENT_ID);
  assert.equal(state.remaining.cents, 2_000);
  assert.equal(state.allowedActions.recover, false);
  assert.equal(state.allowedActions.cancel, false);
});

test("刷卡续付取消结果不明：保持恢复态并提示可能已扣款，tender 保留，仍可重试取消或恢复", async () => {
  const presenter = pendingCardPresenter({
    inspectCancellableCardRepayment: async () => CANCELLABLE_CARD,
    cancelPendingCardRepayment: async () => {
      throw new InstallmentWorkflowError(
        "payment-recovery-required",
        "Installment payment outcome is unknown.",
      );
    },
  });
  await submitPendingCard(presenter);

  assert.equal(await presenter.cancel(), false);

  const state = presenter.getState();
  assert.equal(state.phase, "recovery-required");
  assert.equal(state.runtimeErrorCode, "INSTALLMENT_CARD_CANCELLATION_UNCONFIRMED");
  assert.equal(state.allowedActions.recover, true);
  assert.equal(state.allowedActions.cancel, true);
  assert.equal(state.tenders.length, 1);
});

test("刷卡续付不可取消的情形（查询为空 / 查询抛错 / workflow 没有取消能力）：只保留「恢复」，不伪造取消入口", async () => {
  const scenarios: ReadonlyArray<readonly [string, Partial<InstallmentWorkflowPort>]> = [
    [
      "查询为空（别人发起 / 手动刷卡）",
      {
        inspectCancellableCardRepayment: async () => null,
        cancelPendingCardRepayment: async () => ({ outcome: "cancelled" }),
      },
    ],
    [
      "查询抛错",
      {
        inspectCancellableCardRepayment: async () => {
          throw new Error("boom");
        },
        cancelPendingCardRepayment: async () => ({ outcome: "cancelled" }),
      },
    ],
    ["旧 workflow 没有取消能力", {}],
    [
      "只有查询没有取消",
      { inspectCancellableCardRepayment: async () => CANCELLABLE_CARD },
    ],
  ];
  for (const [name, overrides] of scenarios) {
    const presenter = pendingCardPresenter(overrides);
    await submitPendingCard(presenter);
    const state = presenter.getState();
    assert.equal(state.phase, "recovery-required", name);
    assert.equal(state.allowedActions.recover, true, name);
    assert.equal(state.allowedActions.cancel, false, name);
    assert.equal(await presenter.cancel(), false, name);
  }
});

test("重新进入支付页走「恢复」仍失败时同样给出取消入口（重启后原收银员也能取消）", async () => {
  const presenter = pendingCardPresenter({
    recoverBlocking: async () => {
      throw new InstallmentWorkflowError(
        "payment-recovery-required",
        "Installment payment outcome is unknown.",
      );
    },
    inspectCancellableCardRepayment: async () => CANCELLABLE_CARD,
    cancelPendingCardRepayment: async () => ({ outcome: "cancelled" }),
  });
  await submitPendingCard(presenter);
  // 模拟取消入口被收回后再次恢复：恢复失败时重新核实。
  assert.equal(await presenter.recover(), false);

  const state = presenter.getState();
  assert.equal(state.phase, "recovery-required");
  assert.equal(state.allowedActions.recover, true);
  assert.equal(state.allowedActions.cancel, true);
});

function manualCardWorkflow(
  overrides: Partial<InstallmentWorkflowPort> = {},
): InstallmentWorkflowPort {
  return workflowStub({
    listPaymentProviderAvailability: async () => [
      { provider: "square", available: false, blocker: "PAYMENT_PROVIDER_UNKNOWN" },
      { provider: "linkly-cloud", available: false, blocker: "PAYMENT_PROVIDER_UNKNOWN" },
      { provider: "manual-card", available: true, blocker: null },
      { provider: "voucher", available: true, blocker: null },
    ],
    ...overrides,
  });
}

function manualCardPresenter(
  workflow: InstallmentWorkflowPort,
  tenderId = "manual-card-tender",
  audit: InstallmentAuditPort | null = null,
): InstallmentCheckoutPresenter {
  return new InstallmentCheckoutPresenter({
    entry: installmentRepaymentPaymentEntry(INSTALLMENT_ID),
    audit,
    createDrafts: {
      getSnapshot: () => null,
      subscribe: () => () => undefined,
    },
    initialOnline: true,
    // 注意：没有 Installments.Cancel 权限——手动刷卡的“未付款，返回”不应依赖它。
    permissions: repaymentPermissions(),
    workflow,
    createTenderId: () => tenderId,
  });
}

test("手动刷卡续付先准备再确认：走 prepare 而不是 addRepayment，tender 为不可撤销的手动刷卡，现金口径为 0", async () => {
  const prepareInputs: InstallmentWorkflowRepaymentInput[] = [];
  let confirmCalls = 0;
  let addRepaymentCalls = 0;
  const presenter = manualCardPresenter(
    manualCardWorkflow({
      addRepayment: async () => {
        addRepaymentCalls += 1;
        return details({});
      },
      prepareCashRepayment: async (input) => {
        prepareInputs.push(input);
        return {
          installmentGuid: INSTALLMENT_ID,
          operationHash: "sha256:manual-1",
          amountCents: 1_000,
          path: "prepare-provider-v1",
          collection: "manual-card" as const,
        };
      },
      confirmPreparedCashRepayment: async () => {
        confirmCalls += 1;
        return details({ balanceCents: 2_000 });
      },
      cancelPreparedCashRepayment: async () => undefined,
    }),
  );

  assert.equal(await presenter.initialize(), true);
  assert.equal(presenter.selectMethod("manual-card"), true);
  presenter.setAmountText("10.00");
  assert.equal(await presenter.submitSelected(), true);

  assert.equal(addRepaymentCalls, 0);
  assert.equal(prepareInputs.length, 1);
  assert.equal(prepareInputs[0]?.method, "card");
  assert.equal(prepareInputs[0]?.cardProvider, "manual-card");
  assert.equal(prepareInputs[0]?.amountCents, 1_000);
  assert.equal(prepareInputs[0]?.cashTenderedCents, undefined);

  const ready = presenter.getState();
  assert.equal(ready.phase, "cash-collection-ready");
  assert.equal(ready.checkout.cashRepaymentStatus, "ready");
  assert.equal(ready.checkout.preparedCollection, "manual-card");
  assert.equal(ready.tenders.length, 1);
  assert.equal(ready.tenders[0]?.method, "card");
  assert.equal(ready.tenders[0]?.provider, "manual-card");
  assert.equal(ready.tenders[0]?.reversible, false);
  assert.equal(ready.tenders[0]?.amount.cents, 1_000);
  assert.deepEqual(ready.checkout.cash, { tenderedCents: 0, appliedCents: 0, changeCents: 0 });
  // 原收银员无需取消权限即可“未付款，返回”。
  assert.equal(ready.allowedActions.cancel, true);

  const confirmations = await Promise.all([presenter.confirm(), presenter.confirm()]);
  assert.deepEqual(confirmations, [true, false]);
  assert.equal(confirmCalls, 1);
  assert.equal(presenter.getState().phase, "success");
  assert.equal(presenter.getState().checkout.preparedCollection, undefined);
});

test("手动刷卡“未付款，返回”：无取消权限也能取消，成功后清空 fence 与手动刷卡标记并回到可重试状态", async () => {
  let cancelCalls = 0;
  const presenter = manualCardPresenter(
    manualCardWorkflow({
      prepareCashRepayment: async () => ({
        installmentGuid: INSTALLMENT_ID,
        operationHash: "sha256:manual-cancel",
        amountCents: 1_000,
        path: "prepare-provider-v1",
        collection: "manual-card" as const,
      }),
      cancelPreparedCashRepayment: async () => {
        cancelCalls += 1;
      },
    }),
  );
  assert.equal(await presenter.initialize(), true);
  assert.equal(presenter.selectMethod("manual-card"), true);
  presenter.setAmountText("10.00");
  assert.equal(await presenter.submitSelected(), true);

  assert.equal(await presenter.cancel(), true);
  assert.equal(cancelCalls, 1);
  const after = presenter.getState();
  assert.equal(after.phase, "ready");
  assert.equal(after.tenders.length, 0);
  assert.equal(after.remaining.cents, 3_000);
  assert.equal(after.checkout.canConfirm, false);
  assert.equal(after.checkout.cashRepaymentStatus, "idle");
  assert.equal(after.checkout.preparedCollection, undefined);
  assert.equal(after.allowedActions.start, true);
  assert.equal(after.allowedActions.cancel, false);
});

test("手动刷卡取消结果不明时保留 fence，并使用手动刷卡专属提示，只允许重放同一取消", async () => {
  const presenter = manualCardPresenter(
    manualCardWorkflow({
      prepareCashRepayment: async () => ({
        installmentGuid: INSTALLMENT_ID,
        operationHash: "sha256:manual-cancel-fail",
        amountCents: 1_000,
        path: "prepare-provider-v1",
        collection: "manual-card" as const,
      }),
      cancelPreparedCashRepayment: async () => {
        throw new InstallmentWorkflowError("payment-recovery-required", "not confirmed");
      },
    }),
  );
  assert.equal(await presenter.initialize(), true);
  assert.equal(presenter.selectMethod("manual-card"), true);
  presenter.setAmountText("10.00");
  assert.equal(await presenter.submitSelected(), true);

  assert.equal(await presenter.cancel(), false);
  const state = presenter.getState();
  assert.equal(state.phase, "recovery-required");
  assert.equal(state.runtimeErrorCode, "INSTALLMENT_MANUAL_CARD_CANCELLATION_FAILED");
  assert.equal(state.allowedActions.cancel, true);
  assert.equal(state.allowedActions.recover, false);
  assert.equal(state.tenders.length, 1);
});

test("手动刷卡准备失败：服务端未放开通道给出专属提示并回到可重选状态；有耐久事实则强制恢复", async () => {
  for (const [recoveryRequired, phase] of [
    [false, "ready"],
    [true, "recovery-required"],
  ] as const) {
    const presenter = manualCardPresenter(
      manualCardWorkflow({
        prepareCashRepayment: async () => {
          throw new InstallmentWorkflowError("payment-method-unsupported", "manual off");
        },
        hasRecoveryRequired: async () => recoveryRequired,
      }),
    );
    assert.equal(await presenter.initialize(), true);
    assert.equal(presenter.selectMethod("manual-card"), true);
    presenter.setAmountText("10.00");
    assert.equal(await presenter.submitSelected(), false);
    assert.equal(
      presenter.getState().runtimeErrorCode,
      "INSTALLMENT_REPAYMENT_METHOD_UNSUPPORTED",
    );
    assert.equal(presenter.getState().phase, phase);
    assert.equal(presenter.getState().tenders.length, 0);
  }
});

test("Prepared 手动刷卡重启后重建手动刷卡 tender，提示核对刷卡机并可从恢复页确认", async () => {
  let confirmCalls = 0;
  const presenter = new InstallmentCheckoutPresenter({
    entry: null,
    createDrafts: {
      getSnapshot: () => null,
      subscribe: () => () => undefined,
    },
    initialOnline: true,
    permissions: repaymentPermissions(),
    workflow: manualCardWorkflow({
      recoverBlocking: async () => {
        throw new InstallmentWorkflowError("cash-confirmation-required", "check terminal");
      },
      inspectPreparedCashRepayment: async () => ({
        installmentGuid: INSTALLMENT_ID,
        operationHash: "sha256:recovered-manual",
        amountCents: 1_000,
        path: "recovery",
        collection: "manual-card" as const,
      }),
      confirmPreparedCashRepayment: async () => {
        confirmCalls += 1;
        return details({ balanceCents: 2_000 });
      },
    }),
    createTenderId: () => "recovered-manual-tender",
  });

  assert.equal(await presenter.initialize(), true);
  assert.equal(await presenter.recover(), false);
  const state = presenter.getState();
  assert.equal(state.runtimeErrorCode, "INSTALLMENT_MANUAL_CARD_CONFIRMATION_REQUIRED");
  assert.equal(state.checkout.cashRepaymentStatus, "ready");
  assert.equal(state.checkout.preparedCollection, "manual-card");
  assert.equal(state.tenders[0]?.tenderGuid, "recovered-manual-tender");
  assert.equal(state.tenders[0]?.method, "card");
  assert.equal(state.tenders[0]?.provider, "manual-card");
  assert.equal(await presenter.confirm(), true);
  assert.equal(confirmCalls, 1);
  assert.equal(presenter.getState().phase, "success");
});

test("现金续付仍要取消权限才开放取消（手动刷卡的放宽不外溢到现金）", async () => {
  const presenter = manualCardPresenter(
    manualCardWorkflow({
      prepareCashRepayment: async () => ({
        installmentGuid: INSTALLMENT_ID,
        operationHash: "sha256:cash-no-perm",
        amountCents: 1_000,
        path: "prepare-provider-v1",
      }),
      cancelPreparedCashRepayment: async () => undefined,
    }),
  );
  assert.equal(await presenter.initialize(), true);
  assert.equal(presenter.selectMethod("cash"), true);
  presenter.setAmountText("10.00");
  assert.equal(await presenter.submitSelected(), true);
  assert.equal(presenter.getState().checkout.preparedCollection, "cash");
  assert.equal(presenter.getState().allowedActions.cancel, false);
});

// ───────────────────────── 分期移交到恢复中心 ─────────────────────────

function recoveryEntryPresenter(workflow: InstallmentWorkflowPort) {
  return new InstallmentCheckoutPresenter({
    entry: null,
    createDrafts: { getSnapshot: () => null, subscribe: () => () => undefined },
    initialOnline: true,
    permissions: repaymentPermissions(),
    workflow,
    createTenderId: () => "tender-1",
  });
}

const flushPromises = () => new Promise<void>((resolve) => setImmediate(resolve));

test("分期移交：恢复态且 workflow 判定可移交时 parkable=true，移交成功返回 true 并收起按钮", async () => {
  let parkCalls = 0;
  const presenter = recoveryEntryPresenter(
    workflowStub({
      canParkBlocking: async () => true,
      parkBlockingForRecoveryCenter: async () => {
        parkCalls += 1;
      },
    }),
  );
  assert.equal(await presenter.initialize(), true);
  await flushPromises();
  assert.equal(presenter.getState().phase, "recovery-required");
  assert.equal(presenter.getState().checkout.parkable, true);

  assert.equal(await presenter.parkForRecoveryCenter(), true);
  assert.equal(parkCalls, 1);
  assert.equal(presenter.getState().checkout.parkable, false);
  assert.equal(presenter.getState().runtimeErrorCode, null);
  // 已移交：再点一次不会重复调用。
  assert.equal(await presenter.parkForRecoveryCenter(), false);
  assert.equal(parkCalls, 1);
});

test("分期移交：workflow 判定不可移交（create / 只剩 ACK / 无权限）时不出现 parkable，移交请求直接拒绝且不碰 workflow", async () => {
  let parkCalls = 0;
  const presenter = recoveryEntryPresenter(
    workflowStub({
      canParkBlocking: async () => false,
      parkBlockingForRecoveryCenter: async () => {
        parkCalls += 1;
      },
    }),
  );
  await presenter.initialize();
  await flushPromises();
  assert.equal(presenter.getState().checkout.parkable ?? false, false);
  assert.equal(await presenter.parkForRecoveryCenter(), false);
  assert.equal(parkCalls, 0);

  // 旧 workflow 没有这两个能力：同样不显示、不可移交，也不抛错。
  const legacy = recoveryEntryPresenter(workflowStub());
  await legacy.initialize();
  await flushPromises();
  assert.equal(legacy.getState().checkout.parkable ?? false, false);
  assert.equal(await legacy.parkForRecoveryCenter(), false);
});

test("分期移交：移交失败保留恢复态与按钮，提示 INSTALLMENT_PARK_FAILED，不改任何资金事实", async () => {
  const presenter = recoveryEntryPresenter(
    workflowStub({
      canParkBlocking: async () => true,
      parkBlockingForRecoveryCenter: async () => {
        throw new InstallmentWorkflowError("authorization-declined", "no permission");
      },
    }),
  );
  await presenter.initialize();
  await flushPromises();
  assert.equal(await presenter.parkForRecoveryCenter(), false);
  assert.equal(presenter.getState().phase, "recovery-required");
  assert.equal(presenter.getState().runtimeErrorCode, "INSTALLMENT_PARK_FAILED");
  assert.equal(presenter.getState().checkout.parkable, true);
  assert.equal(presenter.getState().busy, false);
});

test("分期移交：恢复失败后重新探测可移交性（现金 Prepared 重新进入核对态同样可移交）", async () => {
  let parkable = false;
  const presenter = recoveryEntryPresenter(
    workflowStub({
      canParkBlocking: async () => parkable,
      recoverBlocking: async () => {
        throw new InstallmentWorkflowError("cash-confirmation-required", "check drawer");
      },
      inspectPreparedCashRepayment: async () => ({
        installmentGuid: INSTALLMENT_ID,
        operationHash: "sha256:recovered-operation",
        amountCents: 1_000,
        path: "recovery",
      }),
      parkBlockingForRecoveryCenter: async () => undefined,
    }),
  );
  await presenter.initialize();
  await flushPromises();
  assert.equal(presenter.getState().checkout.parkable ?? false, false);

  parkable = true;
  assert.equal(await presenter.recover(), false);
  await flushPromises();
  assert.equal(presenter.getState().checkout.cashRepaymentStatus, "ready");
  assert.equal(presenter.getState().checkout.parkable, true);
  // 现金 Prepared 允许移交；移交本身不确认收款。
  assert.equal(await presenter.parkForRecoveryCenter(), true);
  assert.equal(presenter.getState().checkout.cashRepaymentStatus, "ready");
});

function createPermissions(): readonly string[] {
  return [
    INSTALLMENTS_CREATE_PERMISSION,
    PAYMENT_PERMISSION.view,
    PAYMENT_PERMISSION.confirm,
    PAYMENT_PERMISSION.takeCash,
    PAYMENT_PERMISSION.takeCard,
    PAYMENT_PERMISSION.takeVoucher,
  ];
}

function repaymentPermissions(
  options: Readonly<{ canCancel?: boolean }> = {},
): readonly string[] {
  return [
    INSTALLMENTS_ADD_REPAYMENT_PERMISSION,
    ...(options.canCancel ? [INSTALLMENTS_CANCEL_PERMISSION] : []),
    PAYMENT_PERMISSION.view,
    PAYMENT_PERMISSION.confirm,
    PAYMENT_PERMISSION.takeCash,
    PAYMENT_PERMISSION.takeCard,
    PAYMENT_PERMISSION.takeVoucher,
  ];
}

function workflowStub(
  overrides: Partial<InstallmentWorkflowPort> = {},
): InstallmentWorkflowPort {
  return {
    listPaymentProviderAvailability: async () => [
      { provider: "square", available: true, blocker: null },
      { provider: "linkly-cloud", available: true, blocker: null },
      { provider: "voucher", available: true, blocker: null },
    ],
    list: async () => [],
    getDetails: async () => details({}),
    recoverBlocking: async () => details({}),
    create: async () => details({}),
    addRepayment: async () => details({}),
    cancelWithRefund: async () => details({}),
    void: async () => details({}),
    confirmPickup: async () => details({}),
    ...overrides,
  };
}

function details(
  overrides: Partial<InstallmentDetails>,
): InstallmentDetails {
  return {
    installmentGuid: INSTALLMENT_ID,
    installmentNumber: "IP-1001",
    storeCode: "HB001",
    deviceCode: "IPAD-1",
    cashierName: "Cashier",
    cashierId: "cashier-1",
    customerName: "顾客",
    customerPhone: "0400111222",
    createdAtIso: "2026-07-29T00:00:00.000Z",
    updatedAtIso: "2026-07-29T00:00:00.000Z",
    totalCents: 5_000,
    downPaymentCents: 2_000,
    paidCents: 2_000,
    balanceCents: 3_000,
    status: "Active",
    minimumDownPaymentCents: 2_000,
    lines: [
      {
        installmentLineGuid: "33333333-3333-4333-8333-333333333333",
        productCode: "P1",
        referenceCode: null,
        displayName: "测试商品",
        lookupCode: "P1",
        quantity: "1",
        unitPriceCents: 5_000,
        discountCents: 0,
        actualAmountCents: 5_000,
        itemNumber: null,
      },
    ],
    payments: [],
    pickupInfo: null,
    cancellationInfo: null,
    note: null,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 员工操作审计：新建分期 / 续付 / 取消还款 / 首付取消
// ---------------------------------------------------------------------------

const AUDIT_CASHIER_USER_GUID = "bbbbbbbb-0000-4000-8000-000000000001";
const UUID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
/** 与 SqliteAuditRepository.append 的敏感键检查同一规则：命中就会整条拒写。 */
const SENSITIVE_AUDIT_KEY =
  /authorization|token|card|pan|cvv|voucher|secret|payment|session|txn|rfn|reference/iu;

class RecordingAudit {
  public readonly events: AuditEventDraft[] = [];
  public failWith: Error | null = null;

  public async append(events: readonly AuditEventDraft[]): Promise<void> {
    if (this.failWith) throw this.failWith;
    this.events.push(...events);
  }
}

function auditPort(sink: RecordingAudit): InstallmentAuditPort {
  let sequence = 0;
  return {
    audit: sink,
    createId: () =>
      `aaaaaaaa-0000-4000-8000-${String(++sequence).padStart(12, "0")}`,
    nowIso: () => "2026-12-02T01:00:00.000Z",
    actor: {
      cashierId: "cashier-1",
      cashierName: "Cashier",
      userGuid: AUDIT_CASHIER_USER_GUID,
    },
  };
}

function assertInstallmentAuditShape(event: AuditEventDraft): void {
  assert.equal(event.orderGuid, null);
  assert.match(event.eventId, UUID_SHAPE);
  assert.match(event.correlationId, UUID_SHAPE);
  assert.equal(event.payload.source, "ipad-pos");
  assert.equal(event.payload.screen, "payment");
  assert.equal(event.payload.requestingCashierId, "cashier-1");
  assert.equal(event.payload.requestingCashierName, "Cashier");
  assert.equal(event.payload.requestingUserGuid, AUDIT_CASHIER_USER_GUID);
  for (const key of Object.keys(event.payload)) {
    assert.equal(SENSITIVE_AUDIT_KEY.test(key), false, `敏感键 ${key}`);
  }
}

function auditedCreatePresenter(
  workflow: InstallmentWorkflowPort,
  audit: InstallmentAuditPort | null,
): InstallmentCheckoutPresenter {
  return new InstallmentCheckoutPresenter({
    entry: installmentCreatePaymentEntry({
      checkoutIntentId: CHECKOUT_ID,
      expectedCartRevision: 7,
    }),
    audit,
    createDrafts: {
      getSnapshot: () => ({
        revision: 7,
        totalCents: 5_000,
        lines: [
          {
            lineKey: "line-audit",
            displayName: "审计测试商品",
            quantity: "1",
            actualAmountCents: 5_000,
          },
        ],
      }),
      subscribe: () => () => undefined,
    },
    initialOnline: true,
    permissions: createPermissions(),
    workflow,
    createTenderId: () => "tender-audit",
  });
}

async function stageCreateTender(
  presenter: InstallmentCheckoutPresenter,
  method: "cash" | "square",
  amountText: string,
): Promise<void> {
  assert.equal(await presenter.initialize(), true);
  presenter.openInstallmentCustomerEditor();
  presenter.setInstallmentCustomerDraftName("顾客审计");
  presenter.setInstallmentCustomerDraftPhone("0400999888");
  presenter.saveInstallmentCustomer();
  assert.equal(presenter.selectMethod(method), true);
  presenter.setAmountText(amountText);
  assert.equal(await presenter.submitSelected(), true);
}

test("新建分期成功写 SALE_COMPLETE + INSTALLMENT_CREATE，分期单 Guid 只进 linkedOrderGuid", async () => {
  const sink = new RecordingAudit();
  const presenter = auditedCreatePresenter(workflowStub(), auditPort(sink));
  await stageCreateTender(presenter, "square", "20.00");
  assert.equal(await presenter.confirm(), true);

  assert.equal(presenter.getState().phase, "success");
  assert.equal(sink.events.length, 1);
  const event = sink.events[0]!;
  assertInstallmentAuditShape(event);
  assert.equal(event.eventType, "SALE_COMPLETE");
  assert.equal(event.payload.outcome, "Succeeded");
  assert.equal(event.payload.reasonCode, "INSTALLMENT_CREATE");
  assert.equal(event.payload.methodLabel, "Installment+Card");
  assert.equal(event.payload.provider, "square");
  assert.equal(event.payload.tenderAmountCents, 2_000);
  assert.equal(event.payload.itemCount, 1);
  assert.equal(event.payload.linkedOrderGuid, INSTALLMENT_ID);
  assert.equal(event.payload.installmentNumber, "IP-1001");
  // 顾客姓名 / 电话不进审计载荷。
  const serialized = JSON.stringify(event.payload);
  assert.equal(serialized.includes("0400999888"), false);
  assert.equal(serialized.includes("顾客审计"), false);
});

test("审计写入抛错不改变新建分期的成功结果", async () => {
  const sink = new RecordingAudit();
  sink.failWith = new Error("audit store unavailable");
  const presenter = auditedCreatePresenter(workflowStub(), auditPort(sink));
  await stageCreateTender(presenter, "cash", "20.00");
  assert.equal(await presenter.confirm(), true);
  assert.equal(presenter.getState().phase, "success");
  assert.equal(presenter.getState().orderGuid, INSTALLMENT_ID);
  assert.equal(presenter.getState().busy, false);
});

test("新建分期失败：业务失败记 INSTALLMENT_CREATE，未预期异常记 INSTALLMENT_CREATE_EXCEPTION", async () => {
  const scenarios = [
    {
      error: new InstallmentWorkflowError("conflict", "cart changed"),
      reasonCode: "INSTALLMENT_CREATE",
      safeMessage: "conflict",
    },
    {
      error: new RangeError("customer 0400999888 rejected"),
      reasonCode: "INSTALLMENT_CREATE_EXCEPTION",
      safeMessage: "RangeError",
    },
  ];
  for (const scenario of scenarios) {
    const sink = new RecordingAudit();
    const workflow = Object.assign(
      workflowStub({
        create: async () => {
          throw scenario.error;
        },
      }),
      { hasRecoveryRequired: async () => false },
    );
    const presenter = auditedCreatePresenter(workflow, auditPort(sink));
    await stageCreateTender(presenter, "cash", "20.00");
    assert.equal(await presenter.confirm(), false);
    assert.equal(presenter.getState().phase, "ready");

    assert.equal(sink.events.length, 1, scenario.reasonCode);
    const event = sink.events[0]!;
    assertInstallmentAuditShape(event);
    assert.equal(event.eventType, "SALE_COMPLETE");
    assert.equal(event.payload.outcome, "Failed");
    assert.equal(event.payload.reasonCode, scenario.reasonCode);
    assert.equal(event.payload.safeMessage, scenario.safeMessage);
    assert.equal(event.payload.methodLabel, "Installment+Cash");
    assert.equal(event.payload.tenderAmountCents, 2_000);
    assert.equal(event.payload.linkedOrderGuid, undefined);
  }
});

test("首付可结清整单时收银员选择取消：写 FULL_FIRST_PAYMENT_CANCELLED，不改收款状态", async () => {
  const sink = new RecordingAudit();
  const presenter = auditedCreatePresenter(workflowStub(), auditPort(sink));
  await stageCreateTender(presenter, "cash", "60.00");
  assert.equal(
    presenter.getState().checkout.fullInstallmentConfirmationRequired,
    true,
  );
  const before = presenter.getState();

  await presenter.declineFullInstallmentPayment();

  assert.equal(presenter.getState(), before);
  assert.equal(sink.events.length, 1);
  const event = sink.events[0]!;
  assertInstallmentAuditShape(event);
  assert.equal(event.eventType, "INSTALLMENT_REPAYMENT_CANCEL");
  assert.equal(event.payload.outcome, "Succeeded");
  assert.equal(event.payload.reasonCode, "FULL_FIRST_PAYMENT_CANCELLED");
  assert.equal(event.payload.methodLabel, "Cash");
  assert.equal(event.payload.tenderAmountCents, 5_000);
  assert.equal(event.payload.linkedOrderGuid, undefined);

  // 非全额首付不需要二次确认，误调用不写审计。
  const partial = auditedCreatePresenter(workflowStub(), auditPort(sink));
  await stageCreateTender(partial, "cash", "20.00");
  await partial.declineFullInstallmentPayment();
  assert.equal(sink.events.length, 1);
});

test("刷卡续付结果未知先记 Failed，恢复成功后按同一关联号补记 Succeeded", async () => {
  const sink = new RecordingAudit();
  const presenter = pendingCardPresenter({}, auditPort(sink));
  await submitPendingCard(presenter);

  assert.equal(sink.events.length, 1);
  const failed = sink.events[0]!;
  assertInstallmentAuditShape(failed);
  assert.equal(failed.eventType, "INSTALLMENT_REPAYMENT_COMPLETE");
  assert.equal(failed.payload.outcome, "Failed");
  assert.equal(failed.payload.reasonCode, "REPAYMENT");
  assert.equal(failed.payload.safeMessage, "payment-recovery-required");
  assert.equal(failed.payload.methodLabel, "Card");
  assert.equal(failed.payload.tenderAmountCents, 1_000);
  assert.equal(failed.payload.linkedOrderGuid, INSTALLMENT_ID);

  assert.equal(await presenter.recover(), true);
  assert.equal(sink.events.length, 2);
  const recovered = sink.events[1]!;
  assertInstallmentAuditShape(recovered);
  assert.equal(recovered.eventType, "INSTALLMENT_REPAYMENT_COMPLETE");
  assert.equal(recovered.payload.outcome, "Succeeded");
  assert.equal(recovered.payload.mode, "recovery");
  assert.equal(recovered.payload.tenderAmountCents, 1_000);
  assert.equal(recovered.correlationId, failed.correlationId);
  assert.notEqual(recovered.eventId, failed.eventId);

  // 已补记过，再次恢复成功不重复写。
  await presenter.recover();
  assert.equal(sink.events.length, 2);
});

test("刷卡续付取消：未扣款记取消还款，顾客其实已付记续付成功，结果不明记取消失败", async () => {
  const cancelled = new RecordingAudit();
  const cancelledPresenter = pendingCardPresenter(
    {
      inspectCancellableCardRepayment: async () => CANCELLABLE_CARD,
      cancelPendingCardRepayment: async () => ({ outcome: "cancelled" }),
    },
    auditPort(cancelled),
  );
  await submitPendingCard(cancelledPresenter);
  assert.equal(await cancelledPresenter.cancel(), true);
  const cancelEvent = cancelled.events[1]!;
  assertInstallmentAuditShape(cancelEvent);
  assert.equal(cancelEvent.eventType, "INSTALLMENT_REPAYMENT_CANCEL");
  assert.equal(cancelEvent.payload.outcome, "Succeeded");
  assert.equal(cancelEvent.payload.reasonCode, "REPAYMENT_CANCELLED");
  assert.equal(cancelEvent.payload.methodLabel, "Card");
  assert.equal(cancelEvent.payload.provider, "square");
  assert.equal(cancelEvent.payload.tenderAmountCents, 1_000);
  assert.equal(cancelEvent.payload.linkedOrderGuid, INSTALLMENT_ID);
  assert.equal(cancelEvent.correlationId, cancelled.events[0]!.correlationId);
  assert.equal(cancelled.events.length, 2);

  const approved = new RecordingAudit();
  const approvedPresenter = pendingCardPresenter(
    {
      inspectCancellableCardRepayment: async () => CANCELLABLE_CARD,
      cancelPendingCardRepayment: async () => ({
        outcome: "approved",
        details: details({ paidCents: 3_000, balanceCents: 2_000 }),
      }),
    },
    auditPort(approved),
  );
  await submitPendingCard(approvedPresenter);
  assert.equal(await approvedPresenter.cancel(), false);
  const approvedEvent = approved.events[1]!;
  assert.equal(approvedEvent.eventType, "INSTALLMENT_REPAYMENT_COMPLETE");
  assert.equal(approvedEvent.payload.outcome, "Succeeded");
  assert.equal(approvedEvent.payload.reasonCode, "REPAYMENT");
  assert.equal(approvedEvent.payload.result, "approved-on-cancel");
  assert.equal(approved.events.length, 2);

  const unknown = new RecordingAudit();
  const unknownPresenter = pendingCardPresenter(
    {
      inspectCancellableCardRepayment: async () => CANCELLABLE_CARD,
      cancelPendingCardRepayment: async () => {
        throw new InstallmentWorkflowError(
          "payment-recovery-required",
          "Installment payment outcome is unknown.",
        );
      },
    },
    auditPort(unknown),
  );
  await submitPendingCard(unknownPresenter);
  assert.equal(await unknownPresenter.cancel(), false);
  const unknownEvent = unknown.events[1]!;
  assert.equal(unknownEvent.eventType, "INSTALLMENT_REPAYMENT_CANCEL");
  assert.equal(unknownEvent.payload.outcome, "Failed");
  assert.equal(unknownEvent.payload.safeMessage, "payment-recovery-required");
  assert.equal(unknown.events.length, 2);
});

test("续付 claim 确定性失败已由 action 仓储写审计，支付页不重复写", async () => {
  for (const code of ["claim-review-required", "payment-method-unsupported"] as const) {
    const sink = new RecordingAudit();
    const presenter = pendingCardPresenter(
      {
        addRepayment: async () => {
          throw new InstallmentWorkflowError(code, "safe failure");
        },
        hasRecoveryRequired: async () => false,
      },
      auditPort(sink),
    );
    await submitPendingCard(presenter);
    assert.equal(presenter.getState().phase, "ready", code);
    assert.deepEqual(sink.events, [], code);
  }
});

test("手动刷卡续付：确认收款记 REPAYMENT 成功，「未付款，返回」记取消还款，登记失败记 REPAYMENT 失败", async () => {
  const prepared = {
    installmentGuid: INSTALLMENT_ID,
    operationHash: "sha256:manual-audit",
    amountCents: 1_000,
    path: "prepare-provider-v1" as const,
    collection: "manual-card" as const,
  };
  const confirmedSink = new RecordingAudit();
  const confirmed = manualCardPresenter(
    manualCardWorkflow({
      prepareCashRepayment: async () => prepared,
      confirmPreparedCashRepayment: async () => details({ balanceCents: 2_000 }),
      cancelPreparedCashRepayment: async () => undefined,
    }),
    "manual-card-tender",
    auditPort(confirmedSink),
  );
  assert.equal(await confirmed.initialize(), true);
  assert.equal(confirmed.selectMethod("manual-card"), true);
  confirmed.setAmountText("10.00");
  assert.equal(await confirmed.submitSelected(), true);
  // 登记成功只是中间态，还没收款，不写审计。
  assert.equal(confirmedSink.events.length, 0);
  assert.equal(await confirmed.confirm(), true);
  assert.equal(confirmedSink.events.length, 1);
  const repaid = confirmedSink.events[0]!;
  assertInstallmentAuditShape(repaid);
  assert.equal(repaid.eventType, "INSTALLMENT_REPAYMENT_COMPLETE");
  assert.equal(repaid.payload.outcome, "Succeeded");
  assert.equal(repaid.payload.reasonCode, "REPAYMENT");
  assert.equal(repaid.payload.methodLabel, "Card");
  assert.equal(repaid.payload.provider, "manual-card");
  assert.equal(repaid.payload.tenderAmountCents, 1_000);
  assert.equal(repaid.payload.linkedOrderGuid, INSTALLMENT_ID);

  const cancelledSink = new RecordingAudit();
  const cancelled = manualCardPresenter(
    manualCardWorkflow({
      prepareCashRepayment: async () => prepared,
      cancelPreparedCashRepayment: async () => undefined,
    }),
    "manual-card-tender",
    auditPort(cancelledSink),
  );
  assert.equal(await cancelled.initialize(), true);
  assert.equal(cancelled.selectMethod("manual-card"), true);
  cancelled.setAmountText("10.00");
  assert.equal(await cancelled.submitSelected(), true);
  assert.equal(await cancelled.cancel(), true);
  assert.equal(cancelledSink.events.length, 1);
  const cancelEvent = cancelledSink.events[0]!;
  assertInstallmentAuditShape(cancelEvent);
  assert.equal(cancelEvent.eventType, "INSTALLMENT_REPAYMENT_CANCEL");
  assert.equal(cancelEvent.payload.outcome, "Succeeded");
  assert.equal(cancelEvent.payload.reasonCode, "REPAYMENT_CANCELLED");
  assert.equal(cancelEvent.payload.methodLabel, "Card");
  assert.equal(cancelEvent.payload.tenderAmountCents, 1_000);

  const busySink = new RecordingAudit();
  const busy = manualCardPresenter(
    manualCardWorkflow({
      prepareCashRepayment: async () => {
        throw new InstallmentWorkflowError("claim-busy", "busy");
      },
      hasRecoveryRequired: async () => false,
    }),
    "manual-card-tender",
    auditPort(busySink),
  );
  assert.equal(await busy.initialize(), true);
  assert.equal(busy.selectMethod("manual-card"), true);
  busy.setAmountText("10.00");
  assert.equal(await busy.submitSelected(), false);
  assert.equal(busy.getState().runtimeErrorCode, "INSTALLMENT_REPAYMENT_BUSY");
  assert.equal(busySink.events.length, 1);
  const busyEvent = busySink.events[0]!;
  assert.equal(busyEvent.eventType, "INSTALLMENT_REPAYMENT_COMPLETE");
  assert.equal(busyEvent.payload.outcome, "Failed");
  assert.equal(busyEvent.payload.safeMessage, "claim-busy");
  assert.equal(busyEvent.payload.linkedOrderGuid, INSTALLMENT_ID);
});

test("现金续付确认入账失败记 Failed，恢复入账成功后补记 Succeeded", async () => {
  const sink = new RecordingAudit();
  let recoverCalls = 0;
  const presenter = new InstallmentCheckoutPresenter({
    entry: installmentRepaymentPaymentEntry(INSTALLMENT_ID),
    audit: auditPort(sink),
    createDrafts: {
      getSnapshot: () => null,
      subscribe: () => () => undefined,
    },
    initialOnline: true,
    permissions: repaymentPermissions({ canCancel: true }),
    workflow: workflowStub({
      prepareCashRepayment: async () => ({
        installmentGuid: INSTALLMENT_ID,
        operationHash: "sha256:cash-audit",
        amountCents: 1_000,
        path: "prepare-provider-v1",
      }),
      confirmPreparedCashRepayment: async () => {
        throw new InstallmentWorkflowError(
          "service-unavailable",
          "commit failed",
        );
      },
      recoverBlocking: async () => {
        recoverCalls += 1;
        return details({ balanceCents: 2_000 });
      },
    }),
    createTenderId: () => "cash-audit-tender",
  });
  assert.equal(await presenter.initialize(), true);
  assert.equal(presenter.selectMethod("cash"), true);
  presenter.setAmountText("10.00");
  assert.equal(await presenter.submitSelected(), true);
  assert.equal(await presenter.confirm(), false);

  const failed = sink.events[0]!;
  assertInstallmentAuditShape(failed);
  assert.equal(failed.eventType, "INSTALLMENT_REPAYMENT_COMPLETE");
  assert.equal(failed.payload.outcome, "Failed");
  assert.equal(failed.payload.methodLabel, "Cash");
  assert.equal(failed.payload.safeMessage, "service-unavailable");
  assert.equal(failed.payload.linkedOrderGuid, INSTALLMENT_ID);

  assert.equal(await presenter.recover(), true);
  assert.equal(recoverCalls, 1);
  const recovered = sink.events[1]!;
  assert.equal(recovered.payload.outcome, "Succeeded");
  assert.equal(recovered.payload.mode, "recovery");
  assert.equal(recovered.payload.methodLabel, "Cash");
  assert.equal(recovered.payload.tenderAmountCents, 1_000);
  assert.equal(recovered.correlationId, failed.correlationId);
  assert.equal(sink.events.length, 2);
});

test("runExclusive 兜底：未预料异常按动作名上报原始异常，错误码仍为 PAYMENT_CHECKOUT_FAILED", async () => {
  const drafts: ApplicationLogDraft[] = [];
  const uninstall = installSwallowedErrorSink((draft) => drafts.push(draft));
  try {
    const original = new Error("details transport exploded");
    const presenter = new InstallmentCheckoutPresenter({
      entry: installmentRepaymentPaymentEntry(INSTALLMENT_ID),
      createDrafts: {
        getSnapshot: () => null,
        subscribe: () => () => undefined,
      },
      initialOnline: true,
      permissions: repaymentPermissions(),
      workflow: workflowStub({
        // initialize 没有内层 try：异常直接落到 runExclusive 的兜底 catch。
        getDetails: async () => {
          throw original;
        },
      }),
      createTenderId: () => "tender-diag",
    });

    assert.equal(await presenter.initialize(), false);
    // 原有行为不变：固定错误码、busy 释放、未初始化。
    assert.equal(presenter.getState().runtimeErrorCode, "PAYMENT_CHECKOUT_FAILED");
    assert.equal(presenter.getState().busy, false);
    assert.equal(presenter.getState().initialized, false);

    assert.equal(drafts.length, 1);
    assert.equal(drafts[0]?.category, "installment.diagnostic");
    assert.equal(drafts[0]?.level, "Error");
    assert.equal(drafts[0]?.properties?.area, "installment");
    assert.equal(drafts[0]?.properties?.action, "initialize");
    assert.equal(drafts[0]?.properties?.errorCode, "PAYMENT_CHECKOUT_FAILED");
    assert.equal(drafts[0]?.properties?.["ctx.entryKind"], "installment-repayment");
    assert.equal(drafts[0]?.error, original);
  } finally {
    uninstall();
  }
});

test("续付提交失败：上报 checkout-submit 与界面错误码，返回值与恢复态不变", async () => {
  const drafts: ApplicationLogDraft[] = [];
  const uninstall = installSwallowedErrorSink((draft) => drafts.push(draft));
  try {
    const original = new InstallmentWorkflowError("claim-busy", "busy");
    const presenter = new InstallmentCheckoutPresenter({
      entry: installmentRepaymentPaymentEntry(INSTALLMENT_ID),
      createDrafts: {
        getSnapshot: () => null,
        subscribe: () => () => undefined,
      },
      initialOnline: true,
      permissions: repaymentPermissions(),
      workflow: workflowStub({
        addRepayment: async () => {
          throw original;
        },
        hasRecoveryRequired: async () => false,
      }),
      createTenderId: () => "tender-diag-submit",
    });

    assert.equal(await presenter.initialize(), true);
    assert.equal(presenter.selectMethod("linkly-cloud"), true);
    presenter.setAmountText("10.00");
    assert.equal(await presenter.submitSelected(), true);
    assert.equal(await presenter.confirm(), false);
    assert.equal(presenter.getState().runtimeErrorCode, "INSTALLMENT_REPAYMENT_BUSY");
    assert.equal(presenter.getState().phase, "ready");

    const submit = drafts.filter(
      (draft) => draft.properties?.action === "checkout-submit",
    );
    assert.equal(submit.length, 1);
    assert.equal(submit[0]?.properties?.errorCode, "INSTALLMENT_REPAYMENT_BUSY");
    assert.equal(submit[0]?.properties?.["ctx.provider"], "linkly-cloud");
    assert.equal(submit[0]?.error, original);
    // 内层已处理的失败不会再落到 runExclusive 兜底。
    assert.equal(
      drafts.some((draft) => draft.properties?.errorCode === "PAYMENT_CHECKOUT_FAILED"),
      false,
    );
  } finally {
    uninstall();
  }
});
