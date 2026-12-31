import { expect, jest, test } from "@jest/globals";
import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import type { ReceiptReturnContext } from "@hb/pos-domain/features/returns/return-domain";
import { ReturnPresenter } from "@hb/pos-domain/features/returns/return-presenter";
import {
  ReturnWorkflow,
  type ReturnExecutionCommand,
  type ReturnExecutionOutcome,
  type ReturnExecutionPort,
  type ReturnRecoveryHydration,
  type ReturnSupervisorResolutionCommand,
} from "@hb/pos-domain/features/returns/return-workflow";
import { ReturnScreen } from "./return-screen";
import { PosShellChromeStore, PosShellHostContext } from "@/ui/shell/pos-shell-host";

// 控制窗口尺寸：一屏显示的分栏布局只在平板横屏（宽度 ≥ 1000）生效。null = 用真实值。
const mockWindow: { size: { width: number; height: number } | null } = { size: null };
jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => {
  const actual = jest.requireActual<{
    default: () => { fontScale: number; height: number; scale: number; width: number };
  }>("react-native/Libraries/Utilities/useWindowDimensions");
  return {
    __esModule: true,
    default: () =>
      mockWindow.size ? { fontScale: 1, scale: 2, ...mockWindow.size } : actual.default(),
  };
});

// 页面外壳的顶栏通过 t() 取全局文案，这里原样返回键名即可。
jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "en", resolvedLanguage: "en" },
    t: (key: string) => key,
  }),
}));

class Execution implements ReturnExecutionPort {
  public readonly resolveCalls: ReturnSupervisorResolutionCommand[] = [];
  public resolveOutcome: ReturnExecutionOutcome = { status: "declined" };
  public async execute(_command: ReturnExecutionCommand): Promise<ReturnExecutionOutcome> {
    return { status: "unknown", recoveryKey: "key" };
  }
  public async recover(): Promise<ReturnExecutionOutcome> {
    return { status: "unknown", recoveryKey: "key" };
  }
  public async resolveUnknown(command: ReturnSupervisorResolutionCommand): Promise<ReturnExecutionOutcome> {
    this.resolveCalls.push(command);
    return this.resolveOutcome;
  }
}

function receiptContext(): ReceiptReturnContext {
  return {
    originalOrderGuid: "order-a",
    receiptLabel: "HB-1001",
    loadedFrom: "remote",
    returnRecordsMayBeStale: false,
    lines: [{
      selectionKey: "detail-a",
      originalOrderGuid: "order-a",
      originalOrderDetailGuid: "detail-a",
      returnSourceKey: "return:order-a:detail-a",
      productCode: "P-1",
      itemNumber: "1001",
      lookupCode: "1001",
      displayName: "Blue cup",
      availableQuantity: 2,
      unitRefundCents: 1_000,
      remainingAmountCents: 2_000,
      syncProvenance: { referenceCode: "RECEIPT-REF", priceSource: 0 },
    }],
    tenderCapacities: [{
      capacityId: "card-capacity",
      originalOrderGuid: "order-a",
      method: "card",
      remainingCents: 2_000,
      offlineCashProof: null,
    }],
  };
}

function createPresenter(
  execution: Execution,
  withSupervisor: boolean,
  hydrate?: ReturnRecoveryHydration,
): ReturnPresenter {
  const workflow = new ReturnWorkflow({
    lookup: {
      lookupReceipt: async () => receiptContext(),
      lookupNoReceiptProduct: async () => null,
      createNoReceiptOpenItem: async () => null,
    },
    connectivity: { isOnline: async () => true },
    supervisorAuthorization: {
      authorizeNoReceiptReturn: async () => ({ authorizationKey: "grant" }),
      ...(withSupervisor
        ? {
            authorizeUnknownResolution: async () => ({
              authorizationId: "auth-1",
              supervisorActor: { cashierId: "supervisor-1", cashierName: "Supervisor", userGuid: null },
              requestingActor: { cashierId: "cashier-1", cashierName: "Cashier", userGuid: null },
            }),
          }
        : {}),
    },
    sessionGuard: { captureLease: () => "lease-1", assertActive: () => undefined },
    execution,
    createActionId: () => "return-action-1",
  });
  if (hydrate) workflow.hydrateRecovery(hydrate);
  return new ReturnPresenter(workflow);
}

async function openUnknown(presenter: ReturnPresenter) {
  const screen = await render(<ReturnScreen locale="en" presenter={presenter} />);
  await fireEvent.changeText(screen.getByTestId("return-order-query"), "HB-1001");
  await fireEvent.press(screen.getByTestId("return-order-search"));
  await waitFor(() => expect(screen.getByTestId("return-row-return-line-1")).toBeTruthy());
  await fireEvent.press(screen.getByTestId("return-increase-return-line-1"));
  await fireEvent.press(screen.getByTestId("return-method-card"));
  await fireEvent.press(screen.getByTestId("return-confirm"));
  await waitFor(() => expect(screen.getByTestId("return-unknown")).toBeTruthy());
  return screen;
}

test("H9：退款未知页提供主管结案；缺凭据时按钮禁用，确认未退款后解除锁定", async () => {
  const execution = new Execution();
  const presenter = createPresenter(execution, true);
  const screen = await openUnknown(presenter);

  expect(screen.getByTestId("return-resolution")).toBeTruthy();
  expect(screen.getByTestId("return-unknown-action")).toBeTruthy();
  expect(screen.getByTestId("return-resolution-not-refunded").props.accessibilityState.disabled).toBe(true);
  expect(screen.getByTestId("return-resolution-keep-waiting").props.accessibilityState.disabled).toBe(true);

  await fireEvent.changeText(screen.getByTestId("return-resolution-evidence"), "terminal receipt 8841");
  await fireEvent.changeText(screen.getByTestId("return-resolution-note"), "Checked the Linkly portal");
  expect(screen.getByTestId("return-resolution-not-refunded").props.accessibilityState.disabled).toBe(false);

  await fireEvent.press(screen.getByTestId("return-resolution-not-refunded"));
  await waitFor(() => expect(screen.getByTestId("return-failed")).toBeTruthy());
  expect(execution.resolveCalls).toHaveLength(1);
  expect(execution.resolveCalls[0]).toMatchObject({
    finding: "not-refunded",
    evidenceReference: "terminal receipt 8841",
    note: "Checked the Linkly portal",
  });
  expect(
    screen.getByText(/A supervisor confirmed the customer was not refunded/),
  ).toBeTruthy();
});

test("H9：继续等待只记录决定，页面保持 Unknown 锁定并给出反馈", async () => {
  const execution = new Execution();
  execution.resolveOutcome = { status: "unknown", recoveryKey: "key" };
  const presenter = createPresenter(execution, true);
  const screen = await openUnknown(presenter);
  await fireEvent.changeText(screen.getByTestId("return-resolution-evidence"), "receipt");
  await fireEvent.changeText(screen.getByTestId("return-resolution-note"), "Still checking");
  await fireEvent.press(screen.getByTestId("return-resolution-keep-waiting"));
  await waitFor(() => expect(screen.getByTestId("return-resolution-waiting-recorded")).toBeTruthy());
  expect(screen.getByTestId("return-unknown")).toBeTruthy();
  expect(execution.resolveCalls[0]?.finding).toBe("keep-waiting");
});

test("H9：该端未接线主管结案时不展示入口（仍只能恢复）", async () => {
  const presenter = createPresenter(new Execution(), false);
  const screen = await openUnknown(presenter);
  expect(screen.queryByTestId("return-resolution")).toBeNull();
  expect(screen.getByTestId("return-unknown-action")).toBeTruthy();
});

test("换班接手：别的收银员留下的未知退款恢复后，页面提示「此退款由 X 发起」；本人的未知不显示该提示", async () => {
  const hydration: ReturnRecoveryHydration = {
    actionId: "return-action-1",
    sourceKind: "no-receipt",
    totalRefundCents: 500,
    lines: [{
      sourceKind: "no-receipt-product",
      itemNumber: "1001",
      displayName: "Blue cup",
      quantity: 1,
      unitRefundCents: 500,
      signedAmountCents: -500,
      syncProvenance: { referenceCode: "RETURN-REF", priceSource: 3 },
    }],
  };
  const taken = await render(
    <ReturnScreen
      locale="en"
      presenter={createPresenter(new Execution(), true, { ...hydration, initiatorName: "Cashier One" })}
    />,
  );
  expect(taken.getByTestId("return-unknown")).toBeTruthy();
  expect(taken.getByText(/This refund was started by Cashier One/)).toBeTruthy();

  // 发起人本人（hydration 不带 initiatorName）看到的页面不出现该提示。
  const own = await render(
    <ReturnScreen locale="en" presenter={createPresenter(new Execution(), true, hydration)} />,
  );
  expect(own.getByTestId("return-unknown")).toBeTruthy();
  expect(own.queryByText(/This refund was started by/)).toBeNull();
});

// 新硬要求：「退货等任何未处理订单都不能影响继续下一个收银」——退货页不能把人困住。
// 原先退货的 StatusPage 写死 navigationLocked，结果未知 / 失败 / 未完成时侧栏整体锁住、没有出口。
async function renderWithShell(presenter: ReturnPresenter, onBack: () => void) {
  const store = new PosShellChromeStore();
  const screen = await render(
    <PosShellHostContext.Provider value={store}>
      <ReturnScreen locale="zh" onBack={onBack} presenter={presenter} />
    </PosShellHostContext.Provider>,
  );
  return { screen, store };
}

test("退货结果未知页：侧栏不锁，提供「返回收银 · 开始下一单」出口，离开后可继续收银", async () => {
  const onBack = jest.fn();
  const presenter = createPresenter(new Execution(), true, {
    actionId: "return-action-1",
    sourceKind: "no-receipt",
    totalRefundCents: 500,
    lines: [{
      sourceKind: "no-receipt-product",
      itemNumber: "1001",
      displayName: "Blue cup",
      quantity: 1,
      unitRefundCents: 500,
      signedAmountCents: -500,
      syncProvenance: { referenceCode: "RETURN-REF", priceSource: 3 },
    }],
  });
  const { screen, store } = await renderWithShell(presenter, onBack);

  expect(screen.getByTestId("return-unknown")).toBeTruthy();
  expect(store.getSnapshot()?.navigationLocked).toBe(false);
  // 页头返回键与页内按钮各一个，文案都是「返回收银 · 开始下一单」。
  expect(screen.getAllByText("返回收银 · 开始下一单", { exact: false }).length).toBe(2);
  await fireEvent.press(screen.getByTestId("return-unknown-leave"));
  expect(onBack).toHaveBeenCalledTimes(1);
  // 页头返回键同样可用。
  await fireEvent.press(screen.getByTestId("return-unknown-back"));
  expect(onBack).toHaveBeenCalledTimes(2);
});

test("退货失败页同样解锁并提供出口；只有退款请求真正在途（等待页）才锁侧栏", async () => {
  const onBack = jest.fn();
  let release!: (outcome: ReturnExecutionOutcome) => void;
  class Pending extends Execution {
    public override execute(_command: ReturnExecutionCommand): Promise<ReturnExecutionOutcome> {
      return new Promise((resolve) => { release = resolve; });
    }
  }
  const presenter = createPresenter(new Pending(), true);
  const { screen, store } = await renderWithShell(presenter, onBack);
  await fireEvent.changeText(screen.getByTestId("return-order-query"), "HB-1001");
  await fireEvent.press(screen.getByTestId("return-order-search"));
  await waitFor(() => expect(screen.getByTestId("return-row-return-line-1")).toBeTruthy());
  await fireEvent.press(screen.getByTestId("return-increase-return-line-1"));
  await fireEvent.press(screen.getByTestId("return-method-card"));
  await fireEvent.press(screen.getByTestId("return-confirm"));

  // 在途：整页等待，侧栏锁住，没有离开出口。
  await waitFor(() => expect(screen.getByTestId("return-waiting")).toBeTruthy());
  expect(store.getSnapshot()?.navigationLocked).toBe(true);
  expect(screen.queryByTestId("return-waiting-leave")).toBeNull();

  // 请求结束且被拒（未完成）：解锁并给出口。
  release({ status: "declined" });
  await waitFor(() => expect(screen.getByTestId("return-failed")).toBeTruthy());
  expect(store.getSnapshot()?.navigationLocked).toBe(false);
  await fireEvent.press(screen.getByTestId("return-failed-leave"));
  expect(onBack).toHaveBeenCalledTimes(1);
});

test("恢复中心退货：未知页的离开提示引导到恢复中心继续处理（中文）", async () => {
  const presenter = createPresenter(new Execution(), true, {
    actionId: "return-action-guide",
    sourceKind: "no-receipt",
    totalRefundCents: 500,
    lines: [{
      sourceKind: "no-receipt-product",
      itemNumber: "1001",
      displayName: "Blue cup",
      quantity: 1,
      unitRefundCents: 500,
      signedAmountCents: -500,
      syncProvenance: { referenceCode: "RETURN-REF", priceSource: 3 },
    }],
  });
  const { screen, store } = await renderWithShell(presenter, jest.fn());

  expect(screen.getByTestId("return-unknown")).toBeTruthy();
  expect(screen.getByText("可在恢复中心继续处理", { exact: false })).toBeTruthy();
  // 引导只是文案：页面仍不困人，侧栏解锁、离开出口保留。
  expect(store.getSnapshot()?.navigationLocked).toBe(false);
  expect(screen.getByTestId("return-unknown-leave")).toBeTruthy();
});

test("恢复中心退货：未知页的离开提示引导到恢复中心继续处理（英文）", async () => {
  const presenter = createPresenter(new Execution(), true, {
    actionId: "return-action-guide-en",
    sourceKind: "no-receipt",
    totalRefundCents: 500,
    lines: [{
      sourceKind: "no-receipt-product",
      itemNumber: "1001",
      displayName: "Blue cup",
      quantity: 1,
      unitRefundCents: 500,
      signedAmountCents: -500,
      syncProvenance: { referenceCode: "RETURN-REF", priceSource: 3 },
    }],
  });
  const store = new PosShellChromeStore();
  const screen = await render(
    <PosShellHostContext.Provider value={store}>
      <ReturnScreen locale="en" onBack={jest.fn()} presenter={presenter} />
    </PosShellHostContext.Provider>,
  );

  expect(screen.getByTestId("return-unknown")).toBeTruthy();
  expect(screen.getByText("Recovery center", { exact: false })).toBeTruthy();
});

// 一屏显示：结果未知页原先把图标 / 提示 / 两个按钮 / 主管结案面板纵向叠放，平板上超出一屏要滚动。
registerUnknownOneScreenTests();

function registerUnknownOneScreenTests() {
  const hydration: ReturnRecoveryHydration = {
    actionId: "return-action-1",
    sourceKind: "no-receipt",
    totalRefundCents: 500,
    lines: [{
      sourceKind: "no-receipt-product",
      itemNumber: "1001",
      displayName: "Blue cup",
      quantity: 1,
      unitRefundCents: 500,
      signedAmountCents: -500,
      syncProvenance: { referenceCode: "RETURN-REF", priceSource: 3 },
    }],
    initiatorName: "Cashier One",
  };

  test("一屏显示：平板横屏时结果未知页分成左右两栏，状态与按钮在左、主管结案在右，都在同一个容器里", async () => {
    mockWindow.size = { width: 1400, height: 876 };
    try {
      const screen = await render(
        <ReturnScreen locale="en" onBack={() => undefined} presenter={createPresenter(new Execution(), true, hydration)} />,
      );
      const split = screen.getByTestId("return-unknown-split");
      expect(split).toBeTruthy();
      // 两个按钮与主管结案面板都在这一屏的分栏容器内，不需要滚动才能看到。
      expect(screen.getByTestId("return-unknown-action")).toBeTruthy();
      expect(screen.getByTestId("return-unknown-leave")).toBeTruthy();
      expect(screen.getByTestId("return-resolution")).toBeTruthy();
      // 「此退款由 X 发起」是说明文字，不能再借用金额的 30 号大字。
      const note = screen.getByText(/This refund was started by Cashier One/);
      expect(StyleSheet.flatten(note.props.style)?.fontSize).toBeLessThan(20);
    } finally {
      mockWindow.size = null;
    }
  });

  test("窄屏 / 竖屏不分栏：仍纵向排列，主管结案面板照常可用", async () => {
    mockWindow.size = { width: 820, height: 1180 };
    try {
      const screen = await render(
        <ReturnScreen locale="en" onBack={() => undefined} presenter={createPresenter(new Execution(), true, hydration)} />,
      );
      expect(screen.queryByTestId("return-unknown-split")).toBeNull();
      expect(screen.getByTestId("return-unknown-action")).toBeTruthy();
      expect(screen.getByTestId("return-resolution")).toBeTruthy();
    } finally {
      mockWindow.size = null;
    }
  });

  test("没有主管结案面板的未知页不分栏（只有恢复与离开两个按钮，本来就一屏）", async () => {
    mockWindow.size = { width: 1400, height: 876 };
    try {
      const screen = await render(
        <ReturnScreen locale="en" onBack={() => undefined} presenter={createPresenter(new Execution(), false, hydration)} />,
      );
      expect(screen.queryByTestId("return-unknown-split")).toBeNull();
      expect(screen.queryByTestId("return-resolution")).toBeNull();
      expect(screen.getByTestId("return-unknown-action")).toBeTruthy();
    } finally {
      mockWindow.size = null;
    }
  });
}
