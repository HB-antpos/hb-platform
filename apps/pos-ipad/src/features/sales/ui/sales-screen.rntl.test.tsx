import { afterEach, describe, expect, it, jest } from "@jest/globals";
import {
  act,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react-native";
import {
  Dimensions,
  FlatList,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
} from "react-native";

import {
  CHECKOUT_TOTAL_MAX_FONT_SIZE_MULTIPLIER,
  checkoutTotalMinInlineWidth,
} from "./checkout-total-font";
import {
  EMPTY_SALE_CART,
  formatAud,
  MIN_TOUCH_TARGET,
  SalesPresenter,
  type SalesCapabilities,
  type SalesCartPort,
  type SalesCashCompletion,
  type SalesLookupSelection,
  type SalesProductSearchItem,
  type SalesWorkflowPort,
} from "./sales-presenter";
import { SalesScreen } from "./sales-screen";

import { createAud, type CartLine, type CartSnapshot } from "@/core/contracts";
import type { AttendanceQrState } from "@/features/attendance-audit/attendance-qr-controller";
import { posLinkStateStore } from "@/core/runtime/pos-link-state";
import { usePosShellStore } from "@/ui/shell/pos-shell-store";
import { posColors } from "@/ui/theme";
import type {
  CatalogSetCodeKey,
  SetSaleMark,
} from "@hb/pos-domain/core/contracts/catalog-set-codes";

jest.mock("@expo/vector-icons", () => {
  const { Text } = jest.requireActual(
    "react-native",
  ) as typeof import("react-native");
  return {
    MaterialCommunityIcons: ({
      name,
      ...props
    }: Readonly<{ name: string; testID?: string }>) => (
      <Text {...props}>{name}</Text>
    ),
  };
});

jest.mock("@/ui/feedback", () => ({
  usePosSound: () => ({ play: jest.fn() }),
}));

let mockStatusStripProps: any;
let mockCameraModalProps: any;
let mockCameraInlineProps: any;

jest.mock("@/features/scanner-camera", () => {
  const { View } = jest.requireActual(
    "react-native",
  ) as typeof import("react-native");
  return {
    CameraScannerModal: (props: Readonly<{ visible: boolean }>) => {
      mockCameraModalProps = props;
      return props.visible ? <View testID="mock-camera-scanner-modal" /> : null;
    },
    CameraScannerInline: (props: unknown) => {
      mockCameraInlineProps = props;
      return <View testID="mock-camera-scanner-inline" />;
    },
  };
});

jest.mock("@/ui/shell/status-strip", () => ({
  PosStatusStrip: (props: unknown) => {
    mockStatusStripProps = props;
    return null;
  },
}));

const ALL_CAPABILITIES: SalesCapabilities = {
  catalog: true,
  cartEditing: true,
  cashCheckout: true,
  hold: true,
  lock: true,
};

function descendantTestIds(root: unknown): string[] {
  const result: string[] = [];
  const visit = (node: unknown): void => {
    if (typeof node !== "object" || node === null) return;
    const candidate = node as Readonly<{
      props?: Readonly<{ testID?: unknown }>;
      children?: readonly unknown[];
    }>;
    if (typeof candidate.props?.testID === "string") {
      result.push(candidate.props.testID);
    }
    for (const child of candidate.children ?? []) visit(child);
  };
  visit(root);
  return result;
}

/** 快捷折扣每一行里的折扣键 testID（按渲染顺序）；`getRow` 按行号取行容器，没有这一行时返回 null。 */
function quickDiscountKeyRows(getRow: (testID: string) => unknown): string[][] {
  const rows: string[][] = [];
  for (let row = 1; ; row += 1) {
    const container = getRow(`sales-quick-discount-row-${row}`);
    if (!container) return rows;
    rows.push(
      descendantTestIds(container).filter((id) => /^sales-discount-\d+$/.test(id)),
    );
  }
}

/**
 * 支付键非空时固定两行：动作和金额各是一个独立 Text。
 * 拼成一个「动作\n金额」的 Text 靠系统缩字时，缩不下的金额整行画不出来（模拟器实测），
 * 所以这里不允许再出现 adjustsFontSizeToFit。
 */
function expectTwoLinePaymentButton(
  payment: Parameters<typeof within>[0],
  action: string,
  amount: string,
): void {
  const actionText = within(payment).getByText(action);
  expect(actionText.props.numberOfLines).toBe(2);
  expect(actionText.props.adjustsFontSizeToFit).toBeUndefined();
  const amountText = within(payment).getByTestId("sales-checkout-button-amount");
  expect(amountText).toHaveTextContent(amount);
  expect(amountText.props.numberOfLines).toBe(1);
  expect(amountText.props.adjustsFontSizeToFit).toBeUndefined();
  expect(amountText.props.maxFontSizeMultiplier).toBe(
    CHECKOUT_TOTAL_MAX_FONT_SIZE_MULTIPLIER,
  );
}

const QUICK_DISCOUNT_TWO_ROWS = [
  ["sales-discount-0", "sales-discount-1000", "sales-discount-2000"],
  ["sales-discount-3000", "sales-discount-4000", "sales-discount-5000"],
];

function cartLinePanEvent(
  previousX: number,
  currentX: number,
  timeStamp: number,
  previousY = 100,
  currentY = 100,
) {
  const touch = {
    identifier: 0,
    locationX: currentX,
    locationY: currentY,
    pageX: currentX,
    pageY: currentY,
    target: 1,
    timestamp: timeStamp,
  };
  return {
    nativeEvent: {
      ...touch,
      changedTouches: [touch],
      touches: [touch],
    },
    touchHistory: {
      indexOfSingleActiveTouch: 0,
      mostRecentTimeStamp: timeStamp,
      numberActiveTouches: 1,
      touchBank: [
        {
          currentPageX: currentX,
          currentPageY: currentY,
          currentTimeStamp: timeStamp,
          previousPageX: previousX,
          previousPageY: previousY,
          previousTimeStamp: Math.max(0, timeStamp - 16),
          startPageX: 240,
          startPageY: 100,
          startTimeStamp: 1,
          touchActive: true,
        },
      ],
    },
  };
}

class ScreenCartPort implements SalesCartPort {
  public snapshot: CartSnapshot;
  public mergeAvailable = false;
  public mergeCompatibilityChecks = 0;
  public mergeResult = {
    groups: [] as {
      keptLineId: string;
      removedLineIds: readonly string[];
    }[],
    removedLineCount: 0,
  };
  public readonly clearSignals: string[] = [];
  public readonly discounts: { lineId: string; basisPoints: number }[] = [];
  public readonly edits: {
    operation: string;
    lineId?: string;
    value?: number;
  }[] = [];
  private readonly listeners = new Set<() => void>();
  public terminalRecoveryRequired = false;

  public constructor(snapshot: CartSnapshot) {
    this.snapshot = snapshot;
  }

  public getSnapshot(): CartSnapshot {
    return this.snapshot;
  }

  public isTerminalRecoveryRequired(): boolean {
    return this.terminalRecoveryRequired;
  }

  public publishTerminalRecovery(required: boolean): void {
    this.terminalRecoveryRequired = required;
    this.emit();
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public publish(snapshot: CartSnapshot): void {
    this.snapshot = snapshot;
    this.emit();
  }

  public hasMergeCompatibleLines(): boolean {
    this.mergeCompatibilityChecks += 1;
    return this.mergeAvailable;
  }

  public async mergeCompatibleLines() {
    this.edits.push({ operation: "merge-compatible-lines" });
    return this.mergeResult;
  }

  public async increaseLine(lineId: string): Promise<void> {
    this.updateQuantity(lineId, 1);
  }

  public async decreaseLine(lineId: string): Promise<void> {
    this.updateQuantity(lineId, -1);
  }

  public async removeLine(lineId: string): Promise<void> {
    this.snapshot = {
      ...this.snapshot,
      revision: this.snapshot.revision + 1,
      lines: this.snapshot.lines.filter((line) => line.lineId !== lineId),
    };
    this.emit();
  }

  public async applyLineDiscountBasisPoints(
    lineId: string,
    basisPoints: number,
  ): Promise<void> {
    this.discounts.push({ lineId, basisPoints });
  }

  public async setLineQuantity(
    lineId: string,
    quantity: number,
  ): Promise<void> {
    this.edits.push({ operation: "line-quantity", lineId, value: quantity });
  }

  public async setLineUnitPriceCents(
    lineId: string,
    unitPriceCents: number,
  ): Promise<void> {
    this.edits.push({ operation: "line-price", lineId, value: unitPriceCents });
  }

  public async applyLineDiscountAmountCents(
    lineId: string,
    discountCents: number,
  ): Promise<void> {
    this.edits.push({
      operation: "line-discount-amount",
      lineId,
      value: discountCents,
    });
  }

  public async applyLineManualDiscountBasisPoints(
    lineId: string,
    basisPoints: number,
  ): Promise<void> {
    this.edits.push({
      operation: "line-discount-percent",
      lineId,
      value: basisPoints,
    });
  }

  public async applyOrderDiscountAmountCents(
    discountCents: number,
  ): Promise<void> {
    this.edits.push({
      operation: "order-discount-amount",
      value: discountCents,
    });
  }

  public async applyOrderManualDiscountBasisPoints(
    basisPoints: number,
  ): Promise<void> {
    this.edits.push({
      operation: "order-discount-percent",
      value: basisPoints,
    });
  }

  public async applyOrderQuickDiscountBasisPoints(
    basisPoints: number,
  ): Promise<void> {
    this.edits.push({
      operation: "order-discount-quick",
      value: basisPoints,
    });
  }

  public async clearCart(): Promise<void> {
    this.edits.push({ operation: "clear-cart" });
    this.snapshot = {
      ...EMPTY_SALE_CART,
      revision: this.snapshot.revision + 1,
    };
    this.emit();
  }

  public async clearAfterCommittedOrder(orderGuid: string): Promise<void> {
    this.clearSignals.push(orderGuid);
    this.snapshot = {
      ...EMPTY_SALE_CART,
      revision: this.snapshot.revision + 1,
    };
    this.emit();
  }

  private updateQuantity(lineId: string, delta: number): void {
    this.snapshot = {
      ...this.snapshot,
      revision: this.snapshot.revision + 1,
      lines: this.snapshot.lines.map((line) =>
        line.lineId === lineId
          ? {
              ...line,
              quantity: String(Math.max(1, Number(line.quantity) + delta)),
            }
          : line,
      ),
    };
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

function cartSnapshot(actualAmountCents = 995): CartSnapshot {
  const line: CartLine = {
    lineId: "line-1",
    productCode: "P-001",
    itemNumber: "I-001",
    lookupCode: "930000000001",
    displayName: "Fresh milk",
    quantity: "1",
    unitPrice: createAud(actualAmountCents),
    discount: createAud(0),
    actualAmount: createAud(actualAmountCents),
    priceSource: "catalog",
    kind: "sale",
    returnSourceKey: null,
    originalOrderGuid: null,
    originalOrderDetailGuid: null,
  };
  return {
    revision: 1,
    mode: "sale",
    lines: [line],
    subtotal: createAud(actualAmountCents),
    discount: createAud(0),
    actualAmount: createAud(actualAmountCents),
  };
}

function workflow(
  completeCash: SalesWorkflowPort["completeCash"] = async () => ({
    completed: true,
    canClearCart: true,
    orderGuid: "order-ui-1",
    cashDueCents: 995,
    changeCents: 5,
    postCommit: { drawerDisposition: "queued" },
  }),
): SalesWorkflowPort {
  return {
    async searchProducts() {
      return [];
    },
    async addProduct() {},
    async addByLookupCode() {
      return null;
    },
    subscribeScanTarget: () => () => undefined,
    async addOpenItem() {},
    getPendingCatalogWorkCount: () => 0,
    subscribePendingCatalogWork: () => () => undefined,
    async settlePendingCatalogWork() {
      return { timedOut: false };
    },
    disposePendingCatalogWork() {},
    releasePreparedCheckout() {},
    completeCash,
    async holdCart() {},
    async lockTerminal() {},
  };
}

function presenter(
  cart: ScreenCartPort,
  options: Readonly<{
    capabilities?: SalesCapabilities;
    workflow?: SalesWorkflowPort;
  }> = {},
): SalesPresenter {
  return new SalesPresenter({
    cart,
    capabilities: options.capabilities ?? ALL_CAPABILITIES,
    workflow: options.workflow ?? workflow(),
    createCheckoutIntentId: () => "checkout-ui-1",
    canStartNewTransaction: () => true,
  });
}

// 键盘图标现在先打开 App 内搜索键盘；系统键盘路径改由面板里的「系统键盘」键触发。
async function requestSystemSearchKeyboard(
  screen: Awaited<ReturnType<typeof render>>,
  keyboardButton: ReturnType<
    Awaited<ReturnType<typeof render>>["getByTestId"]
  > = screen.getByTestId("sales-show-keyboard"),
): Promise<void> {
  await fireEvent.press(keyboardButton);
  await fireEvent.press(
    screen.getByTestId("sales-search-keyboard-key-system"),
  );
}

async function pressKeypadKeys(
  screen: Awaited<ReturnType<typeof render>>,
  testIDPrefix: string,
  keys: readonly string[],
): Promise<void> {
  for (const key of keys) {
    await fireEvent.press(screen.getByTestId(`${testIDPrefix}-key-${key}`));
  }
}

async function openLegacyCash(salesPresenter: SalesPresenter): Promise<void> {
  await act(async () => {
    expect(await salesPresenter.openCash()).toBe(true);
  });
}

function findRenderedNodesByType(
  value: unknown,
  type: string,
): readonly Record<string, unknown>[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => findRenderedNodesByType(item, type));
  }
  if (!value || typeof value !== "object") {
    return [];
  }

  const node = value as {
    children?: unknown;
    props?: Record<string, unknown>;
    type?: unknown;
  };
  return [
    ...(node.type === type ? [node.props ?? {}] : []),
    ...findRenderedNodesByType(node.children, type),
  ];
}

function flattenedStyle(node: Readonly<{ props: { style?: unknown } }>) {
  const style =
    typeof node.props.style === "function"
      ? node.props.style({ pressed: false })
      : node.props.style;
  return StyleSheet.flatten(style);
}

// jest 默认窗口是 750×1334（竖屏手机）；收银页按 iPad 横屏 11 寸（1194×834）/ 13 寸（1366×1024）排版。
const DEFAULT_TEST_WINDOW = { width: 750, height: 1334 } as const;

// fontScale 即系统字号倍率（iOS 动态字体 / 安卓字体大小）。
function setWindowSize(width: number, height: number, fontScale = 1): void {
  const metrics = { width, height, scale: 2, fontScale };
  // 只在渲染前或卸载后调用，不需要包 act。
  Dimensions.set({ window: metrics, screen: metrics });
}

afterEach(() => {
  setWindowSize(DEFAULT_TEST_WINDOW.width, DEFAULT_TEST_WINDOW.height);
  mockCameraInlineProps = null;
  mockCameraModalProps = null;
  mockStatusStripProps = null;
  usePosShellStore.getState().reset();
  jest.restoreAllMocks();
});

describe("SalesScreen", () => {
  it("搜索行：放大镜与软键盘键收进搜索框，相机与连续扫码是框外两个图标键；去掉商品录入标题和三个大按钮", async () => {
    setWindowSize(1194, 834);
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART));
    const onManualInputFocusChange = jest.fn();
    const cameraScanner = {
      active: false,
      mode: "single" as const,
      scanner: {
        acceptCameraText: jest.fn(() => true),
        startCamera: jest.fn(async () => undefined),
        stopCamera: jest.fn(async () => undefined),
      },
      onModeChange: jest.fn(),
      onOpen: jest.fn(),
      onClose: jest.fn(),
      onScan: jest.fn(() => true),
    };
    const screen = await render(
      <SalesScreen
        cameraScanner={cameraScanner}
        locale="zh"
        onManualInputFocusChange={onManualInputFocusChange}
        onOpenSpecialProducts={() => undefined}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    const searchInputRow = screen.getByTestId("sales-search-input-row");
    // 11 寸档：搜索行高 52。
    expect(flattenedStyle(searchInputRow)).toMatchObject({
      flexDirection: "row",
      height: 52,
    });
    expect(descendantTestIds(searchInputRow)).toEqual([
      "sales-search-input-row",
      "sales-search-box",
      "sales-search-button",
      "sales-search-icon",
      "sales-search-input",
      "sales-show-keyboard",
      "sales-keyboard-icon",
      "sales-open-camera-scanner",
      "sales-camera-mode-toggle",
    ]);
    // 搜索框内的两个键仍是 44 的触控区。
    for (const testID of ["sales-search-button", "sales-show-keyboard"]) {
      expect(flattenedStyle(screen.getByTestId(testID))).toMatchObject({
        height: MIN_TOUCH_TARGET,
        width: MIN_TOUCH_TARGET,
      });
    }
    // 框外两个图标键与搜索行同高的正方形，带小字。
    for (const testID of [
      "sales-open-camera-scanner",
      "sales-camera-mode-toggle",
    ]) {
      expect(flattenedStyle(screen.getByTestId(testID))).toMatchObject({
        height: 52,
        width: 52,
      });
    }
    expect(
      within(screen.getByTestId("sales-open-camera-scanner")).getByText("相机"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("sales-open-camera-scanner").props.accessibilityLabel,
    ).toBe("相机扫码");
    expect(screen.getByTestId("sales-keyboard-icon").props.children).toBe(
      "keyboard-outline",
    );
    // 「商品录入」标题和无码商品 / 特殊商品 / 相机扫码三个大按钮都没有了；特殊商品并进交易功能一排。
    expect(screen.queryByTestId("sales-product-entry-header")).toBeNull();
    expect(screen.queryByTestId("sales-camera-scanner-row")).toBeNull();
    expect(screen.queryByTestId("sales-open-item-button")).toBeNull();
    expect(screen.queryByText("商品录入")).toBeNull();
    expect(screen.queryByText("交易功能")).toBeNull();
    expect(screen.queryByTestId("sales-add-code-button")).toBeNull();
    expect(
      descendantTestIds(screen.getByTestId("sales-transaction-functions")),
    ).toContain("sales-open-special-products");
    expect(
      flattenedStyle(screen.getByTestId("sales-open-special-products")),
    ).toMatchObject({
      backgroundColor: posColors.blueSoft,
      borderColor: posColors.blueBorder,
    });

    // 连续扫码开关：图标键 + 小字「连续」，无障碍值沿用单次 / 连续文案。
    const modeToggle = screen.getByTestId("sales-camera-mode-toggle");
    expect(modeToggle.props.accessibilityRole).toBe("switch");
    expect(modeToggle.props.accessibilityState).toEqual({
      checked: false,
      disabled: false,
    });
    expect(modeToggle.props.accessibilityValue).toEqual({ text: "单次" });
    expect(within(modeToggle).getByText("连续")).toBeTruthy();
    expect(within(modeToggle).getByText("repeat")).toBeTruthy();
    expect(flattenedStyle(modeToggle).backgroundColor).toBe(posColors.surface);
    await fireEvent.press(modeToggle);
    expect(cameraScanner.onModeChange).toHaveBeenCalledWith("continuous");

    await screen.rerender(
      <SalesScreen
        cameraScanner={{ ...cameraScanner, mode: "continuous" }}
        locale="zh"
        onManualInputFocusChange={onManualInputFocusChange}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );
    const continuousToggle = screen.getByTestId("sales-camera-mode-toggle");
    expect(continuousToggle.props.accessibilityState).toMatchObject({
      checked: true,
    });
    expect(continuousToggle.props.accessibilityValue).toEqual({ text: "连续" });
    // 打开时 accent 底色。
    expect(flattenedStyle(continuousToggle)).toMatchObject({
      backgroundColor: posColors.accentSoft,
      borderColor: posColors.accent,
    });
    await fireEvent.press(continuousToggle);
    expect(cameraScanner.onModeChange).toHaveBeenLastCalledWith("single");

    await fireEvent(screen.getByTestId("sales-search-input"), "focus");
    jest.useFakeTimers();
    try {
      await fireEvent.press(screen.getByTestId("sales-open-camera-scanner"));
      await act(() => {
        jest.runOnlyPendingTimers();
      });
    } finally {
      jest.useRealTimers();
    }
    expect(cameraScanner.onOpen).toHaveBeenCalledTimes(1);
    expect(onManualInputFocusChange.mock.calls).toEqual([[true], [false]]);
    expect(screen.queryByTestId("mock-camera-scanner-modal")).toBeNull();
    expect(screen.queryByTestId("mock-camera-scanner-inline")).toBeNull();

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("目录操作被门禁时同步禁用相机模式和入口", async () => {
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART), {
      capabilities: { ...ALL_CAPABILITIES, catalog: false },
    });
    const cameraScanner = {
      active: false,
      mode: "continuous" as const,
      scanner: {
        acceptCameraText: jest.fn(() => true),
        startCamera: jest.fn(async () => undefined),
        stopCamera: jest.fn(async () => undefined),
      },
      onModeChange: jest.fn(),
      onOpen: jest.fn(),
      onClose: jest.fn(),
      onScan: jest.fn(() => true),
    };
    const screen = await render(
      <SalesScreen
        cameraScanner={cameraScanner}
        locale="en"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    expect(screen.queryByText("Single")).toBeNull();
    expect(screen.getByText("Continuous")).toBeTruthy();
    expect(screen.getByText("Camera")).toBeTruthy();
    expect(
      screen.getByTestId("sales-open-camera-scanner").props.accessibilityLabel,
    ).toBe("Camera scanner");
    expect(
      screen.getByTestId("sales-open-camera-scanner").props.accessibilityState,
    ).toMatchObject({ disabled: true });
    expect(
      screen.getByTestId("sales-camera-mode-toggle").props.accessibilityState,
    ).toMatchObject({ disabled: true });

    await fireEvent.press(screen.getByTestId("sales-camera-mode-toggle"));
    await fireEvent.press(screen.getByTestId("sales-open-camera-scanner"));
    expect(cameraScanner.onModeChange).not.toHaveBeenCalled();
    expect(cameraScanner.onOpen).not.toHaveBeenCalled();
    // 目录不可用时「无码商品」键也置灰。
    expect(
      screen.getByTestId("sales-keypad-open-item").props.accessibilityState,
    ).toMatchObject({ disabled: true });

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("单次活动会话保留右栏控件并显示相机覆盖层", async () => {
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART));
    const cameraScanner = {
      active: true,
      mode: "single" as const,
      scanner: {
        acceptCameraText: jest.fn(() => true),
        startCamera: jest.fn(async () => undefined),
        stopCamera: jest.fn(async () => undefined),
      },
      onModeChange: jest.fn(),
      onOpen: jest.fn(),
      onClose: jest.fn(),
      onScan: jest.fn(() => true),
    };
    const screen = await render(
      <SalesScreen
        cameraScanner={cameraScanner}
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    expect(screen.getByTestId("sales-search-input")).toBeTruthy();
    expect(screen.getByTestId("sales-transaction-functions")).toBeTruthy();
    expect(screen.getByTestId("sales-keypad")).toBeTruthy();
    // 相机会话进行中：打开键换成关闭键，模式开关不可切换。
    expect(screen.queryByTestId("sales-open-camera-scanner")).toBeNull();
    expect(screen.getByTestId("sales-close-camera-scanner")).toBeTruthy();
    expect(
      screen.getByTestId("sales-camera-mode-toggle").props.accessibilityState,
    ).toMatchObject({ disabled: true });
    expect(screen.getByTestId("mock-camera-scanner-modal")).toBeTruthy();
    expect(screen.queryByTestId("mock-camera-scanner-inline")).toBeNull();
    expect(mockCameraModalProps).toMatchObject({
      context: "product",
      onClose: cameraScanner.onClose,
      onScan: cameraScanner.onScan,
      scanner: cameraScanner.scanner,
      visible: true,
    });

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("连续活动会话：相机占据交易功能与选中行提示条的位置，搜索行保留以便关闭，键盘变矮但不低于 44", async () => {
    const salesPresenter = presenter(new ScreenCartPort(cartSnapshot()));
    const onOpenPayment = jest.fn();
    const onReprintReceipt = jest.fn(async () => ({
      kind: "completed" as const,
    }));
    const onOpenCashDrawer = jest.fn(async () => ({
      kind: "completed" as const,
    }));
    const cameraScanner = {
      active: true,
      mode: "continuous" as const,
      scanner: {
        acceptCameraText: jest.fn(() => true),
        startCamera: jest.fn(async () => undefined),
        stopCamera: jest.fn(async () => undefined),
      },
      onModeChange: jest.fn(),
      onOpen: jest.fn(),
      onClose: jest.fn(),
      onScan: jest.fn(() => true),
    };
    const screen = await render(
      <SalesScreen
        cameraScanner={cameraScanner}
        locale="zh"
        onOpenCashDrawer={onOpenCashDrawer}
        onOpenPayment={onOpenPayment}
        onReprintReceipt={onReprintReceipt}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    // 搜索行还在（输入框此时不可编辑），相机键变成「关闭」。
    expect(screen.getByTestId("sales-search-input").props.editable).toBe(false);
    expect(screen.queryByTestId("sales-open-camera-scanner")).toBeNull();
    await fireEvent.press(screen.getByTestId("sales-close-camera-scanner"));
    expect(cameraScanner.onClose).toHaveBeenCalledTimes(1);

    const pane = screen.getByTestId("sales-function-pane");
    expect(
      within(pane).getByTestId("sales-camera-inline-slot"),
    ).toBeTruthy();
    expect(screen.getByTestId("mock-camera-scanner-inline")).toBeTruthy();
    expect(screen.queryByTestId("mock-camera-scanner-modal")).toBeNull();
    // 交易功能一排与选中行提示条让位给相机；购物车、键盘与快捷折扣照常在。
    expect(screen.queryByTestId("sales-transaction-functions")).toBeNull();
    expect(screen.queryByTestId("sales-line-target")).toBeNull();
    expect(screen.getByTestId("sales-transaction-pane")).toBeTruthy();
    expect(screen.getByTestId("sales-cart-list")).toBeTruthy();
    expect(screen.getByTestId("sales-quick-discount")).toBeTruthy();
    expect(
      screen.getByTestId("sales-open-payment").props.accessibilityState,
    ).toMatchObject({ disabled: true });
    expect(
      screen.getByTestId("sales-keypad-key-1").props.accessibilityState,
    ).toMatchObject({ disabled: true });
    // 键盘区被压得很矮时每行仍保持 44。
    await fireEvent(screen.getByTestId("sales-keypad"), "layout", {
      nativeEvent: { layout: { height: 120, width: 404, x: 0, y: 0 } },
    });
    expect(
      flattenedStyle(screen.getByTestId("sales-keypad-row-1")).height,
    ).toBe(MIN_TOUCH_TARGET);
    expect(
      flattenedStyle(screen.getByTestId("sales-keypad")).minHeight,
    ).toBe(5 * MIN_TOUCH_TARGET + 4 * 6);
    expect(mockCameraInlineProps).toMatchObject({
      context: "product",
      onClose: cameraScanner.onClose,
      onScan: cameraScanner.onScan,
      scanner: cameraScanner.scanner,
      visible: true,
    });

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("相机会话活动时离开 selling 会立即请求关闭", async () => {
    const salesPresenter = presenter(new ScreenCartPort(cartSnapshot()));
    const cameraScanner = {
      active: true,
      mode: "continuous" as const,
      scanner: {
        acceptCameraText: jest.fn(() => true),
        startCamera: jest.fn(async () => undefined),
        stopCamera: jest.fn(async () => undefined),
      },
      onModeChange: jest.fn(),
      onOpen: jest.fn(),
      onClose: jest.fn(),
      onScan: jest.fn(() => true),
    };
    const screen = await render(
      <SalesScreen
        cameraScanner={cameraScanner}
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    await openLegacyCash(salesPresenter);

    await waitFor(() => expect(cameraScanner.onClose).toHaveBeenCalledTimes(1));
    salesPresenter.destroy();
    await screen.unmount();
  });

  it("右栏输入框是单一缓冲区：最多两位小数、「.」只加一次、.50 / .99 只换小数部分、清除与退格（对齐 WPF）", async () => {
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART));
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );
    const buffer = () =>
      screen.getByTestId("sales-keypad-buffer").props.accessibilityValue;

    // 只显示数字、不是系统文本输入。
    const display = screen.getByTestId("sales-keypad-buffer");
    expect(display.props.onChangeText).toBeUndefined();
    expect(display.props.showSoftInputOnFocus).toBeUndefined();
    expect(display.props.accessibilityLabel).toBe("输入");
    expect(buffer()).toEqual({ text: "0" });
    expect(screen.getByText(".50")).toBeTruthy();
    expect(screen.getByText(".99")).toBeTruthy();
    expect(
      screen.getByTestId("sales-keypad-key-clear").props.accessibilityLabel,
    ).toBe("清除");
    expect(
      screen.getByTestId("sales-keypad-key-backspace").props.accessibilityLabel,
    ).toBe("退格");
    // 空的时候退格键置灰。
    expect(
      screen.getByTestId("sales-keypad-key-backspace").props.accessibilityState,
    ).toMatchObject({ disabled: true });

    // 空时「.」= "0."；「.」只加一次；小数最多两位。
    await pressKeypadKeys(screen, "sales-keypad", ["decimal", "decimal", "5"]);
    expect(buffer()).toEqual({ text: "0.5" });
    await pressKeypadKeys(screen, "sales-keypad", ["7", "9"]);
    expect(buffer()).toEqual({ text: "0.57" });

    // .50 / .99：整数部分保留、小数部分替换。
    await pressKeypadKeys(screen, "sales-keypad", ["clear", "1", "2"]);
    await pressKeypadKeys(screen, "sales-keypad", ["quick-50"]);
    expect(buffer()).toEqual({ text: "12.50" });
    await pressKeypadKeys(screen, "sales-keypad", ["quick-99"]);
    expect(buffer()).toEqual({ text: "12.99" });

    // 退格删一位，再输一位。
    await pressKeypadKeys(screen, "sales-keypad", ["backspace", "5"]);
    expect(buffer()).toEqual({ text: "12.95" });

    // 清除 = 清空；空时 .50 / .99 → 0.50 / 0.99。
    await pressKeypadKeys(screen, "sales-keypad", ["clear"]);
    expect(buffer()).toEqual({ text: "0" });
    await pressKeypadKeys(screen, "sales-keypad", ["quick-99"]);
    expect(buffer()).toEqual({ text: "0.99" });
    await pressKeypadKeys(screen, "sales-keypad", ["clear", "quick-50"]);
    expect(buffer()).toEqual({ text: "0.50" });

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("所有销售弹窗只声明应用支持的横屏方向", async () => {
    const salesPresenter = presenter(new ScreenCartPort(cartSnapshot()));
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    const expectLandscapeModal = () => {
      const modalProps = findRenderedNodesByType(screen.toJSON(), "Modal");
      expect(modalProps).toHaveLength(1);
      expect(modalProps[0]?.supportedOrientations).toEqual([
        "landscape-left",
        "landscape-right",
      ]);
      return modalProps[0]!;
    };
    const dismissVisibleModal = async () => {
      const onRequestClose = expectLandscapeModal().onRequestClose;
      expect(typeof onRequestClose).toBe("function");
      await act(async () => {
        (onRequestClose as () => void)();
      });
    };

    await openLegacyCash(salesPresenter);
    await dismissVisibleModal();

    // 点商品行只是选中；无码商品、改数量 / 单价 / 折扣、整单折扣都在右栏键盘上完成，不再弹窗。
    await fireEvent.press(screen.getByTestId("sales-line-line-1"));
    await pressKeypadKeys(screen, "sales-keypad", ["2"]);
    expect(findRenderedNodesByType(screen.toJSON(), "Modal")).toHaveLength(0);

    await fireEvent.press(screen.getByTestId("sales-clear-cart"));
    await dismissVisibleModal();

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("语言切换入口移入状态条并从销售工具栏移除", async () => {
    const onSwitchLanguage = jest.fn();
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART));
    const screen = await render(
      <SalesScreen
        locale="zh"
        onSwitchLanguage={onSwitchLanguage}
        presenter={salesPresenter}
      />,
    );

    expect(screen.queryByTestId("sales-switch-language")).toBeNull();
    expect(mockStatusStripProps).toMatchObject({
      language: "zh",
      onSwitchLanguage,
      showTerminalIdentity: true,
    });
    mockStatusStripProps.onSwitchLanguage();
    expect(onSwitchLanguage).toHaveBeenCalledTimes(1);

    salesPresenter.destroy();
    await screen.unmount();

    const englishPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART));
    const englishScreen = await render(
      <SalesScreen
        locale="en"
        onSwitchLanguage={onSwitchLanguage}
        presenter={englishPresenter}
      />,
    );
    expect(englishScreen.queryByTestId("sales-switch-language")).toBeNull();
    expect(mockStatusStripProps).toMatchObject({
      language: "en",
      onSwitchLanguage,
      showTerminalIdentity: true,
    });
    englishPresenter.destroy();
    await englishScreen.unmount();
  });

  it("离线提示分两种：服务器断开时说明直连刷卡机还能用，没有网络时说明只能收现金或手动刷卡", async () => {
    usePosShellStore.getState().setConnectivity("offline");
    posLinkStateStore.set("server-unreachable");
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART));
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );
    try {
      const card = screen.getByTestId("sales-offline-cash-only");
      expect(within(card).getByText("服务器连接已断开")).toBeTruthy();
      expect(
        within(card).getByText(
          "现金、手动刷卡和直连的刷卡机还能收款；购物券和分期暂时不能用。",
        ),
      ).toBeTruthy();

      await act(async () => {
        posLinkStateStore.set("no-network");
      });
      const offlineCard = screen.getByTestId("sales-offline-cash-only");
      expect(within(offlineCard).getByText("没有网络")).toBeTruthy();
      expect(
        within(offlineCard).getByText(
          "只能收现金或手动刷卡；刷卡机、购物券和分期暂时不能用。",
        ),
      ).toBeTruthy();

      await act(async () => {
        usePosShellStore.getState().setConnectivity("online");
        posLinkStateStore.set("online");
      });
      expect(screen.queryByTestId("sales-offline-cash-only")).toBeNull();
    } finally {
      salesPresenter.destroy();
      await screen.unmount();
      // 卸载后再还原，避免在页面还挂着时触发一次没包 act 的重画。
      posLinkStateStore.set("checking");
    }
  });

  it("支付完成卡片盖在购物车位置（空车和有商品都一样），键盘与功能键照常可用；撤掉后恢复购物车", async () => {
    for (const snapshot of [EMPTY_SALE_CART, cartSnapshot()]) {
      const salesPresenter = presenter(new ScreenCartPort(snapshot));
      const salesScreen = (withCard: boolean) => (
        <SalesScreen
          locale="zh"
          onOpenReturns={jest.fn()}
          {...(withCard
            ? {
                paymentCompleteCard: (
                  <Text testID="payment-complete-slot">支付完成</Text>
                ),
              }
            : {})}
          presenter={salesPresenter}
          showStatusStrip={false}
        />
      );
      const screen = await render(salesScreen(true));
      const pane = screen.getByTestId("sales-transaction-pane");
      const slot = within(pane).getByTestId("sales-payment-complete");
      expect(within(slot).getByTestId("payment-complete-slot")).toBeTruthy();
      // 隐藏扫码输入框一直有焦点：不是 always 的话第一次点按钮会被吃掉。
      expect(slot.props.keyboardShouldPersistTaps).toBe("always");
      expect(screen.queryByTestId("sales-cart-empty")).toBeNull();
      expect(screen.queryByTestId("sales-cart-list")).toBeNull();

      await screen.rerender(salesScreen(false));
      expect(screen.queryByTestId("sales-payment-complete")).toBeNull();
      expect(
        screen.queryByTestId(
          snapshot.lines.length === 0 ? "sales-cart-empty" : "sales-cart-list",
        ),
      ).toBeTruthy();
      salesPresenter.destroy();
      await screen.unmount();
    }
  });

  it("空购物车禁用结账，并为操作按钮保留至少 44pt 触控目标", async () => {
    usePosShellStore.getState().setConnectivity("offline");
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART));
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    expect(screen.getByTestId("sales-cart-empty")).toBeTruthy();
    expect(screen.getByTestId("sales-offline-cash-only")).toBeTruthy();
    const checkout = screen.getByTestId("sales-open-payment");
    expect(checkout.props.accessibilityState).toEqual({ disabled: true });
    const flattenedStyle = StyleSheet.flatten(checkout.props.style);
    expect(flattenedStyle.minHeight).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET);

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("常用入口固定在左侧栏，其余入口在「全部功能」面板，均保持 44pt 以上触控目标", async () => {
    const onOpenHeldOrders = jest.fn();
    const onOpenDailyClose = jest.fn();
    const onOpenLocalHistory = jest.fn();
    const onOpenRemoteHistory = jest.fn();
    const onOpenReturns = jest.fn();
    const onOpenSpecialProducts = jest.fn();
    const onOpenSyncHistory = jest.fn();
    const onOpenCatalogMaintenance = jest.fn();
    const onOpenInstallments = jest.fn();
    const onOpenSettings = jest.fn();
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART));
    const screen = await render(
      <SalesScreen
        locale="zh"
        onOpenCatalogMaintenance={onOpenCatalogMaintenance}
        onOpenDailyClose={onOpenDailyClose}
        onOpenHeldOrders={onOpenHeldOrders}
        onOpenInstallments={onOpenInstallments}
        onOpenLocalHistory={onOpenLocalHistory}
        onOpenRemoteHistory={onOpenRemoteHistory}
        onOpenReturns={onOpenReturns}
        onOpenSettings={onOpenSettings}
        onOpenSpecialProducts={onOpenSpecialProducts}
        onOpenSyncHistory={onOpenSyncHistory}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    // 默认固定在左侧栏的五个常用入口
    const pinnedEntries = [
      ["sales-open-held-orders", "挂单管理", onOpenHeldOrders],
      ["sales-open-returns", "退货", onOpenReturns],
      ["sales-open-installments", "分期管理", onOpenInstallments],
      ["sales-open-local-history", "本机历史", onOpenLocalHistory],
      ["sales-open-daily-close", "日结", onOpenDailyClose],
    ] as const;
    for (const [testID, label, handler] of pinnedEntries) {
      const tile = screen.getByTestId(testID);
      expect(screen.getByText(label)).toBeTruthy();
      expect(
        StyleSheet.flatten(tile.props.style).minHeight,
      ).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET);
      await fireEvent.press(tile);
      expect(handler).toHaveBeenCalledTimes(1);
    }
    expect(
      descendantTestIds(screen.getByTestId("pos-rail")).filter((testID) =>
        testID.startsWith("sales-open-"),
      ),
    ).toEqual(pinnedEntries.map(([testID]) => testID));

    // 其余入口不占侧栏，从「全部功能」面板进入；点进去后面板自动关闭
    const moreEntries = [
      ["remote-history", "sales-open-remote-history", "远程历史", onOpenRemoteHistory],
      ["sync-history", "sales-open-sync-history", "同步历史", onOpenSyncHistory],
      ["catalog-maintenance", "sales-open-catalog-maintenance", "目录更新", onOpenCatalogMaintenance],
      ["settings", "sales-open-settings", "设置", onOpenSettings],
    ] as const;
    for (const [id, railTestID, label, handler] of moreEntries) {
      expect(screen.queryByTestId(railTestID)).toBeNull();
      await fireEvent.press(screen.getByTestId("pos-rail-more"));
      const tile = screen.getByTestId(`pos-more-${id}`);
      expect(screen.getByText(label)).toBeTruthy();
      await fireEvent.press(tile);
      expect(handler).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId("pos-more")).toBeNull();
    }

    // 特殊商品并进右栏交易功能一排；每个功能只出现一处
    const specialProducts = screen.getByTestId("sales-open-special-products");
    expect(screen.getByText("特殊商品")).toBeTruthy();
    expect(
      StyleSheet.flatten(specialProducts.props.style).minHeight,
    ).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET);
    await fireEvent.press(specialProducts);
    expect(onOpenSpecialProducts).toHaveBeenCalledTimes(1);

    expect(
      descendantTestIds(
        screen.getByTestId("sales-transaction-functions"),
      ).filter((testID) => testID.startsWith("sales-")),
    ).toEqual([
      "sales-transaction-functions",
      "sales-open-special-products",
      "sales-hold",
      "sales-reprint-receipt",
      "sales-open-cash-drawer",
    ]);
    // 「整单折扣」按钮已取消（改由「整单」开关 + 折扣键完成）。
    expect(screen.queryByTestId("sales-order-discount")).toBeNull();
    expect(screen.queryByText("整单折扣")).toBeNull();
    expect(
      descendantTestIds(screen.getByTestId("sales-function-pane")).filter(
        (testID) => testID.startsWith("sales-open-") && testID.endsWith("s"),
      ),
    ).toEqual(["sales-open-special-products"]);

    expect(screen.queryByTestId("sales-open-camera-scanner")).toBeNull();
    expect(screen.getByTestId("sales-hold")).toBeTruthy();
    expect(screen.getByTestId("sales-lock")).toBeTruthy();

    salesPresenter.destroy();
    await screen.unmount();

    const noNavigationPresenter = presenter(
      new ScreenCartPort(EMPTY_SALE_CART),
    );
    const withoutNavigation = await render(
      <SalesScreen
        locale="en"
        presenter={noNavigationPresenter}
        showStatusStrip={false}
      />,
    );

    expect(
      withoutNavigation.queryByTestId("sales-open-held-orders"),
    ).toBeNull();
    expect(
      withoutNavigation.queryByTestId("sales-open-daily-close"),
    ).toBeNull();
    expect(
      withoutNavigation.queryByTestId("sales-open-remote-history"),
    ).toBeNull();
    expect(withoutNavigation.queryByTestId("sales-open-returns")).toBeNull();
    expect(
      withoutNavigation.queryByTestId("sales-open-special-products"),
    ).toBeNull();
    expect(
      withoutNavigation.queryByTestId("sales-open-installments"),
    ).toBeNull();
    expect(
      withoutNavigation.queryByTestId("sales-open-local-history"),
    ).toBeNull();
    expect(withoutNavigation.queryByTestId("sales-open-settings")).toBeNull();
    expect(
      withoutNavigation.queryByTestId("sales-open-sync-history"),
    ).toBeNull();
    expect(
      withoutNavigation.queryByTestId("sales-open-catalog-maintenance"),
    ).toBeNull();
    expect(
      withoutNavigation.queryByTestId("sales-open-camera-scanner"),
    ).toBeNull();

    noNavigationPresenter.destroy();
    await withoutNavigation.unmount();
  });

  it("宽屏（16:10 安卓平板）切成三栏：搜索行在购物车上方，键盘居中，最右栏按 WPF 排两组功能键 + 整行锁屏，不再显示导航栏", async () => {
    // 三星 Galaxy Tab S10 FE 横屏的逻辑尺寸（2880×1800 / 2）。
    setWindowSize(1440, 900);
    const handlers = {
      onOpenAttendanceAudit: jest.fn(),
      onOpenCashMovement: jest.fn(),
      onOpenCatalogMaintenance: jest.fn(),
      onOpenDailyClose: jest.fn(),
      onOpenHeldOrders: jest.fn(),
      onOpenInstallments: jest.fn(),
      onOpenLocalHistory: jest.fn(),
      onOpenPaymentRecovery: jest.fn(),
      onOpenRemoteHistory: jest.fn(),
      onOpenReturns: jest.fn(),
      onOpenSettings: jest.fn(),
      onOpenSpecialProducts: jest.fn(),
      onOpenSyncHistory: jest.fn(),
    };
    const attendanceSource = new FakeAttendanceQrSource(readyAttendanceQr());
    const salesPresenter = presenter(new ScreenCartPort(cartSnapshot()));
    const wide = await render(
      <SalesScreen
        attendanceQr={attendanceSource}
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
        {...handlers}
      />,
    );

    // 导航入口并进最右栏，收银页不再单独显示导航栏。
    expect(wide.queryByTestId("pos-rail")).toBeNull();
    const rail = wide.getByTestId("sales-function-rail");
    expect(StyleSheet.flatten(rail.props.style).flexBasis).toBe(236);
    expect(
      flattenedStyle(wide.getByTestId("sales-function-pane")).flexBasis,
    ).toBe(372);
    expect(wide.getByText("收银操作")).toBeTruthy();
    expect(wide.getByText("记录与门店")).toBeTruthy();

    // 「收银操作」：特殊商品、挂单、挂单管理、退货、重新打印、开箱、钱箱、支付恢复中心，两个一行。
    expect(
      descendantTestIds(wide.getByTestId("sales-transaction-functions")).filter(
        (testID) => testID !== "sales-transaction-functions",
      ),
    ).toEqual([
      "sales-open-special-products",
      "sales-hold",
      "sales-open-held-orders",
      "sales-open-returns",
      "sales-reprint-receipt",
      "sales-open-cash-drawer",
      "sales-cash-movement",
      "sales-open-payment-recovery",
    ]);
    // 「记录与门店」：本机历史、日结、分期管理、设置、考勤二维码、更多。
    expect(
      descendantTestIds(wide.getByTestId("sales-record-functions")).filter(
        (testID) =>
          testID.startsWith("sales-open-") || testID === "sales-attendance-qr-rail",
      ),
    ).toEqual([
      "sales-open-local-history",
      "sales-open-daily-close",
      "sales-open-installments",
      "sales-open-settings",
      "sales-attendance-qr-rail",
      "sales-open-more",
    ]);
    expect(descendantTestIds(rail)).toContain("sales-lock");
    expect(wide.getByText("锁屏")).toBeTruthy();
    expect(wide.getByText("现金存入 / 取出")).toBeTruthy();

    // 锁屏是「记录与门店」组的最后一整行：和上面的功能键一样跟着行高走（不再固定 50 高），
    // 组的 flexGrow 把这一行也算上（本例 6 个键 3 行 + 锁屏 1 行）。
    const recordFunctions = wide.getByTestId("sales-record-functions");
    expect(descendantTestIds(recordFunctions)).toContain("sales-lock");
    expect(flattenedStyle(recordFunctions).flexGrow).toBe(4);
    const lockTile = flattenedStyle(wide.getByTestId("sales-lock"));
    expect(lockTile.flex).toBe(1);
    expect(lockTile.flexBasis).toBeUndefined();
    expect(lockTile.flexDirection).toBe("row");
    expect(
      flattenedStyle(within(wide.getByTestId("sales-lock")).getByText("锁屏")).fontSize,
    ).toBe(17);

    // 考勤格只画二维码（宽屏档 56），不写「考勤」二字；读屏仍念「考勤」。
    const attendanceRail = wide.getByTestId("sales-attendance-qr-rail");
    expect(within(attendanceRail).queryByText("考勤")).toBeNull();
    expect(attendanceRail.props.accessibilityLabel).toBe("考勤");
    // 左右内边距与同行「更多」一致（4），两格平分出来一样宽。
    expect(flattenedStyle(attendanceRail).paddingHorizontal).toBe(4);
    expect(flattenedStyle(wide.getByTestId("sales-open-more")).paddingHorizontal).toBe(4);
    expect(
      flattenedStyle(wide.getByTestId("sales-attendance-qr-rail-image")),
    ).toMatchObject({ height: 56, width: 56 });

    // 网格里的键跟着行高走（flex: 1）。
    expect(flattenedStyle(wide.getByTestId("sales-hold")).flex).toBe(1);
    // 安卓宽屏档用默认功能键尺寸：文字 15、单行。
    const wideHoldLabel = within(wide.getByTestId("sales-hold")).getByText("挂单");
    expect(flattenedStyle(wideHoldLabel).fontSize).toBe(15);
    expect(wideHoldLabel.props.numberOfLines).toBe(1);

    // 直接放在右栏的导航入口点了就跳转。
    for (const [testID, handler] of [
      ["sales-open-held-orders", handlers.onOpenHeldOrders],
      ["sales-open-returns", handlers.onOpenReturns],
      ["sales-open-payment-recovery", handlers.onOpenPaymentRecovery],
      ["sales-open-local-history", handlers.onOpenLocalHistory],
      ["sales-open-daily-close", handlers.onOpenDailyClose],
      ["sales-open-installments", handlers.onOpenInstallments],
      ["sales-open-settings", handlers.onOpenSettings],
    ] as const) {
      await fireEvent.press(wide.getByTestId(testID));
      expect(handler).toHaveBeenCalledTimes(1);
    }

    // 其余入口收进「更多」：键上不再画灰色小字，入口清单只作读屏提示；点开是「全部功能」面板，点进去后面板关闭。
    expect(
      wide.queryByText("远程历史 · 同步历史 · 考勤与审计 · 目录更新"),
    ).toBeNull();
    expect(wide.getByTestId("sales-open-more").props.accessibilityHint).toBe(
      "远程历史 · 同步历史 · 考勤与审计 · 目录更新",
    );
    expect(wide.queryByTestId("sales-open-remote-history")).toBeNull();
    await fireEvent.press(wide.getByTestId("sales-open-more"));
    expect(wide.getByTestId("pos-more")).toBeTruthy();
    await fireEvent.press(wide.getByTestId("pos-more-remote-history"));
    expect(handlers.onOpenRemoteHistory).toHaveBeenCalledTimes(1);
    expect(wide.queryByTestId("pos-more")).toBeNull();

    // 考勤格在最右栏，点开放大弹窗。
    await fireEvent.press(wide.getByTestId("sales-attendance-qr-rail"));
    expect(wide.getByTestId("sales-attendance-qr-modal")).toBeTruthy();

    const functionPane = wide.getByTestId("sales-function-pane");
    expect(descendantTestIds(functionPane)).not.toContain("sales-search-input-row");
    expect(descendantTestIds(functionPane)).not.toContain("sales-transaction-functions");
    expect(descendantTestIds(functionPane)).toEqual(
      expect.arrayContaining(["sales-keypad", "sales-quick-discount"]),
    );
    // 快捷折扣 3 个一行、共两行（一行 6 个时真机会把「10%」截成「10…」）。
    expect(quickDiscountKeyRows((id) => wide.queryByTestId(id))).toEqual(
      QUICK_DISCOUNT_TWO_ROWS,
    );
    // 结算条仍在购物车下方。
    expect(descendantTestIds(wide.getByTestId("sales-checkout-bar"))).toContain(
      "sales-open-payment",
    );

    salesPresenter.destroy();
    await wide.unmount();
  });

  it("恢复中心角标：宽屏右栏「恢复中心」键显示未结数量，为 0 / 缺省不显示，超过 99 显示 99+，点击仍照常进入恢复中心", async () => {
    setWindowSize(1440, 900);
    const onOpenPaymentRecovery = jest.fn();
    const salesPresenter = presenter(new ScreenCartPort(cartSnapshot()));
    const wide = await render(
      <SalesScreen
        locale="zh"
        onOpenPaymentRecovery={onOpenPaymentRecovery}
        presenter={salesPresenter}
        recoveryPendingCount={3}
        showStatusStrip={false}
      />,
    );
    const badge = wide.getByTestId("sales-open-payment-recovery-badge");
    expect(within(badge).getByText("3")).toBeTruthy();
    // 角标不挡点击：入口行为与没有角标时一致，也没有任何阻断弹窗。
    await fireEvent.press(wide.getByTestId("sales-open-payment-recovery"));
    expect(onOpenPaymentRecovery).toHaveBeenCalledTimes(1);

    await wide.rerender(
      <SalesScreen
        locale="zh"
        onOpenPaymentRecovery={onOpenPaymentRecovery}
        presenter={salesPresenter}
        recoveryPendingCount={150}
        showStatusStrip={false}
      />,
    );
    expect(within(wide.getByTestId("sales-open-payment-recovery-badge")).getByText("99+")).toBeTruthy();

    await wide.rerender(
      <SalesScreen
        locale="zh"
        onOpenPaymentRecovery={onOpenPaymentRecovery}
        presenter={salesPresenter}
        recoveryPendingCount={0}
        showStatusStrip={false}
      />,
    );
    expect(wide.queryByTestId("sales-open-payment-recovery-badge")).toBeNull();

    await wide.rerender(
      <SalesScreen
        locale="zh"
        onOpenPaymentRecovery={onOpenPaymentRecovery}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );
    expect(wide.queryByTestId("sales-open-payment-recovery-badge")).toBeNull();

    salesPresenter.destroy();
    await wide.unmount();
  });

  it("恢复中心角标：窄屏左侧栏固定「恢复中心」后同样显示未结数量，为 0 不显示", async () => {
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART));
    const screen = await render(
      <SalesScreen
        locale="zh"
        onOpenPaymentRecovery={jest.fn()}
        pinnedDestinations={["payment-recovery"]}
        presenter={salesPresenter}
        recoveryPendingCount={2}
        showStatusStrip={false}
      />,
    );
    const tile = screen.getByTestId("sales-open-payment-recovery");
    expect(within(tile).getByText("2")).toBeTruthy();

    await screen.rerender(
      <SalesScreen
        locale="zh"
        onOpenPaymentRecovery={jest.fn()}
        pinnedDestinations={["payment-recovery"]}
        presenter={salesPresenter}
        recoveryPendingCount={0}
        showStatusStrip={false}
      />,
    );
    expect(within(screen.getByTestId("sales-open-payment-recovery")).queryByText("0")).toBeNull();

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("清仓商品在商品名前显示「清仓」标记；普通商品和退货行不显示，价格来源变化后标记跟着变", async () => {
    const base = cartSnapshot();
    const clearanceProvenance = { referenceCode: null, priceSource: 4 } as const;
    const line = (
      lineId: string,
      overrides: Partial<CartLine>,
    ): CartLine => ({ ...base.lines[0]!, lineId, ...overrides });
    const snapshot: CartSnapshot = {
      ...base,
      lines: [
        line("normal", {
          displayName: "Storage basket",
          syncProvenance: { referenceCode: null, priceSource: 1 },
        }),
        line("clearance", {
          displayName: "Glass vase",
          syncProvenance: clearanceProvenance,
        }),
        // 手工改价只改 priceSource，售卖来源仍是清仓价，标记保留。
        line("repriced", {
          displayName: "Gift bag",
          priceSource: "manual",
          syncProvenance: clearanceProvenance,
        }),
        line("returned", {
          displayName: "Candle",
          kind: "return",
          syncProvenance: clearanceProvenance,
        }),
      ],
    };
    const cart = new ScreenCartPort(snapshot);
    const salesPresenter = presenter(cart);
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    const tag = screen.getByTestId("sales-line-clearance-clearance-tag");
    expect(tag.props.children).toBe("清仓");
    expect(tag.props.numberOfLines).toBe(1);
    expect(flattenedStyle(tag)).toMatchObject({
      backgroundColor: posColors.yellowSoft,
      borderColor: posColors.yellowBorder,
      color: posColors.yellowInk,
      flexShrink: 0,
      fontSize: 12,
    });
    // 窄屏（iPad mini / 10.2 寸）名称放不下时靠名称的 minWidth 换行，标记单独占一行。
    expect(flattenedStyle(screen.getByText("Glass vase"))).toMatchObject({
      flex: 1,
      minWidth: 110,
    });
    expect(screen.getByTestId("sales-line-repriced-clearance-tag")).toBeTruthy();
    expect(screen.queryByTestId("sales-line-normal-clearance-tag")).toBeNull();
    expect(
      screen.queryByTestId("sales-line-returned-clearance-tag"),
    ).toBeNull();

    // 其余字段都不变、只有售卖来源变成清仓价：行的刷新比较不能漏掉它。
    await act(async () => {
      cart.publish({
        ...snapshot,
        revision: snapshot.revision + 1,
        lines: snapshot.lines.map((item) =>
          item.lineId === "normal"
            ? { ...item, syncProvenance: clearanceProvenance }
            : item,
        ),
      });
    });
    expect(screen.getByTestId("sales-line-normal-clearance-tag")).toBeTruthy();

    await screen.rerender(
      <SalesScreen
        locale="en"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );
    expect(
      screen.getByTestId("sales-line-clearance-clearance-tag").props.children,
    ).toBe("Clearance");

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("套装商品在商品名下面显示子项货号或「整套」，不是套装的照旧；改数量不重新查", async () => {
    const base = cartSnapshot();
    const line = (lineId: string, lookupCode: string): CartLine => ({
      ...base.lines[0]!,
      lineId,
      lookupCode,
    });
    const snapshot: CartSnapshot = {
      ...base,
      lines: [line("child", "C-1"), line("whole", "W-1"), line("plain", "N-1")],
    };
    const marks: Readonly<Record<string, SetSaleMark>> = {
      "C-1": { kind: "child", itemNumber: "KI093120-02" },
      "W-1": { kind: "whole-set", childCount: 3 },
    };
    const resolveCartSetSale = jest.fn(
      async ({ lookupCode }: CatalogSetCodeKey) => marks[lookupCode] ?? null,
    );
    const cart = new ScreenCartPort(snapshot);
    const salesPresenter = presenter(cart);
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        resolveCartSetSale={resolveCartSetSale}
        showStatusStrip={false}
      />,
    );

    const child = await screen.findByTestId("sales-line-child-set-sale");
    expect(within(child).getByText("子项")).toBeTruthy();
    expect(within(child).getByText("KI093120-02")).toBeTruthy();
    const whole = screen.getByTestId("sales-line-whole-set-sale");
    expect(within(whole).getByText("整套")).toBeTruthy();
    expect(within(whole).getByText("3 个子项各 1 件")).toBeTruthy();
    expect(screen.queryByTestId("sales-line-plain-set-sale")).toBeNull();
    expect(resolveCartSetSale).toHaveBeenCalledTimes(3);

    await act(async () => {
      cart.publish({
        ...snapshot,
        revision: snapshot.revision + 1,
        lines: snapshot.lines.map((item) => ({ ...item, quantity: "2" })),
      });
    });
    expect(screen.getByTestId("sales-line-child-set-sale")).toBeTruthy();
    expect(resolveCartSetSale).toHaveBeenCalledTimes(3);

    // 没有查询入口（旧组合）时和原来一样，什么都不多。
    await screen.rerender(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );
    expect(screen.queryByTestId("sales-line-child-set-sale")).toBeNull();

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("安卓宽屏档商品行放大：序号做缩略图角标，商品名 20、行金额按金额长度挑字号、− / + 56×56", async () => {
    setWindowSize(1440, 900);
    const salesPresenter = presenter(new ScreenCartPort(cartSnapshot()));
    const wide = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    const row = wide.getByTestId("sales-line-line-1");
    expect(flattenedStyle(row).minHeight).toBe(92);
    // 序号只画一次（在缩略图角标上），读屏文案不变。
    const lineNumber = wide.getByTestId("sales-line-line-1-line-number");
    expect(lineNumber.props.accessibilityLabel).toBe("第 1 行");
    expect(flattenedStyle(lineNumber).width).toBeUndefined();
    expect(
      flattenedStyle(wide.getByTestId("sales-line-line-1-image")),
    ).toMatchObject({ height: 60, width: 60 });
    const identifiers = wide.getByTestId("sales-line-line-1-identifiers");
    expect(identifiers.props.numberOfLines).toBe(1);
    expect(flattenedStyle(identifiers).fontSize).toBe(14);
    for (const testID of [
      "sales-line-line-1-decrease",
      "sales-line-line-1-increase",
    ]) {
      expect(flattenedStyle(wide.getByTestId(testID))).toMatchObject({
        height: 56,
        width: 56,
      });
    }
    const total = wide.getByTestId("sales-line-line-1-total");
    expect(flattenedStyle(total)).toMatchObject({ fontSize: 26, width: 136 });
    expect(total.props.adjustsFontSizeToFit).toBeUndefined();

    salesPresenter.destroy();
    await wide.unmount();
  });

  it("安卓宽屏档系统字号放大时，行金额按放大后的宽度挑字号，并限制放大倍率", async () => {
    setWindowSize(1440, 900, 1.353);
    const salesPresenter = presenter(
      new ScreenCartPort(cartSnapshot(1_234_567)),
    );
    const wide = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    // 测试环境把金额写成「$12,345.67」：22 号在 1.353 倍下超出 136 宽，要降到 16。
    const total = wide.getByTestId("sales-line-line-1-total");
    expect(flattenedStyle(total).fontSize).toBe(16);
    expect(total.props.maxFontSizeMultiplier).toBe(
      CHECKOUT_TOTAL_MAX_FONT_SIZE_MULTIPLIER,
    );

    salesPresenter.destroy();
    await wide.unmount();
  });

  it("iPad 三栏商品行不放大：序号单独一列、行金额照旧自动缩字", async () => {
    setWindowSize(1366, 1024);
    const salesPresenter = presenter(new ScreenCartPort(cartSnapshot()));
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    expect(
      flattenedStyle(screen.getByTestId("sales-line-line-1")).minHeight,
    ).toBe(86);
    expect(
      flattenedStyle(screen.getByTestId("sales-line-line-1-line-number")).width,
    ).toBe(24);
    const total = screen.getByTestId("sales-line-line-1-total");
    expect(flattenedStyle(total)).toMatchObject({ fontSize: 19, width: 92 });
    expect(total.props.adjustsFontSizeToFit).toBe(true);

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("宽屏三栏：没有权限的入口不出现，后面的键顺次补位；锁屏可用并锁定终端", async () => {
    setWindowSize(1440, 900);
    const lockTerminal = jest.fn(async () => undefined);
    const salesPresenter = presenter(new ScreenCartPort(cartSnapshot()), {
      workflow: { ...workflow(), lockTerminal },
    });
    const wide = await render(
      <SalesScreen
        locale="zh"
        onOpenDailyClose={jest.fn()}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );
    expect(
      descendantTestIds(wide.getByTestId("sales-transaction-functions")).filter(
        (testID) => testID !== "sales-transaction-functions",
      ),
    ).toEqual(["sales-hold", "sales-reprint-receipt", "sales-open-cash-drawer"]);
    expect(
      descendantTestIds(wide.getByTestId("sales-record-functions")).filter(
        (testID) => testID.startsWith("sales-open-"),
      ),
    ).toEqual(["sales-open-daily-close", "sales-open-more"]);
    await fireEvent.press(wide.getByTestId("sales-lock"));
    expect(lockTerminal).toHaveBeenCalledTimes(1);

    salesPresenter.destroy();
    await wide.unmount();
  });

  it("宽度不够三栏（10.2 寸 iPad 1080×810、iPad mini 1133×744）保持双栏：搜索行与功能键仍在右侧功能区，导航栏照旧，不出现最右栏", async () => {
    for (const [width, height] of [
      [1080, 810],
      [1133, 744],
    ] as const) {
      setWindowSize(width, height);
      const salesPresenter = presenter(new ScreenCartPort(cartSnapshot()));
      const screen = await render(
        <SalesScreen
          locale="zh"
          onOpenHeldOrders={jest.fn()}
          presenter={salesPresenter}
          showStatusStrip={false}
        />,
      );
      expect(screen.queryByTestId("sales-function-rail")).toBeNull();
      expect(screen.queryByTestId("sales-open-more")).toBeNull();
      expect(descendantTestIds(screen.getByTestId("sales-function-pane"))).toEqual(
        expect.arrayContaining(["sales-search-input-row", "sales-transaction-functions"]),
      );
      const navRail = screen.getByTestId("pos-rail");
      expect(descendantTestIds(navRail)).toEqual(
        expect.arrayContaining(["sales-open-held-orders", "sales-lock"]),
      );
      // 两栏：快捷折扣一行 6 个，购物车有缩略图，支付键动作与金额分两行。
      expect(quickDiscountKeyRows((id) => screen.queryByTestId(id))).toEqual([
        QUICK_DISCOUNT_TWO_ROWS.flat(),
      ]);
      expect(screen.getByTestId("sales-line-line-1-image")).toBeTruthy();
      // 两栏结算条内宽只有约 204，小计 / 折扣叠成两行（横排会把应收挤成 0 宽）。
      expect(screen.getByTestId("sales-summary-stack")).toBeTruthy();
      expect(
        screen.getByTestId("sales-open-payment").props.accessibilityLabel,
      ).toBe(`跳转支付 · ${formatAud(995, "zh")}`);
      expectTwoLinePaymentButton(
        screen.getByTestId("sales-open-payment"),
        "跳转支付",
        formatAud(995, "zh"),
      );

      salesPresenter.destroy();
      await screen.unmount();
    }
  });

  it("iPad Air / 10 代（1180×820）与 Pro 11 寸（1194×834）用紧凑三栏：键盘 340、功能键 184，窄功能键、无缩略图、小计叠两行、支付金额换行", async () => {
    for (const [width, height] of [
      [1180, 820],
      [1194, 834],
    ] as const) {
      setWindowSize(width, height);
      const attendanceSource = new FakeAttendanceQrSource(readyAttendanceQr());
      const salesPresenter = presenter(new ScreenCartPort(cartSnapshot()));
      const screen = await render(
        <SalesScreen
          attendanceQr={attendanceSource}
          locale="zh"
          onOpenCashMovement={jest.fn()}
          onOpenHeldOrders={jest.fn()}
          onOpenPayment={jest.fn()}
          onOpenRemoteHistory={jest.fn()}
          presenter={salesPresenter}
          showStatusStrip={false}
        />,
      );

      // 三栏：导航入口并进最右栏，不显示导航栏；中栏 340、最右栏 184（让宽度给购物车）。
      expect(screen.queryByTestId("pos-rail")).toBeNull();
      expect(
        flattenedStyle(screen.getByTestId("sales-function-rail")).flexBasis,
      ).toBe(184);
      expect(
        flattenedStyle(screen.getByTestId("sales-function-pane")).flexBasis,
      ).toBe(340);
      expect(descendantTestIds(screen.getByTestId("sales-function-pane"))).not.toContain(
        "sales-search-input-row",
      );
      // 快捷折扣 3 个一行、共两行。
      expect(quickDiscountKeyRows((id) => screen.queryByTestId(id))).toEqual(
        QUICK_DISCOUNT_TWO_ROWS,
      );

      // 窄功能键：文字 13、内边距 2、中文固定一行；锁屏整行键不套用窄样式（文字 17）。
      const holdLabel = within(screen.getByTestId("sales-hold")).getByText("挂单");
      expect(flattenedStyle(holdLabel).fontSize).toBe(13);
      expect(holdLabel.props.numberOfLines).toBe(1);
      expect(
        flattenedStyle(screen.getByTestId("sales-hold")).paddingHorizontal,
      ).toBe(2);
      expect(
        flattenedStyle(within(screen.getByTestId("sales-lock")).getByText("锁屏"))
          .fontSize,
      ).toBe(17);

      // 不画灰色提示小字（读屏提示仍在）。
      expect(screen.queryByText("现金存入 / 取出")).toBeNull();
      expect(screen.getByTestId("sales-cash-movement").props.accessibilityHint).toBe(
        "现金存入 / 取出",
      );
      expect(screen.queryByText("远程历史")).toBeNull();
      expect(screen.getByTestId("sales-open-more").props.accessibilityHint).toBe(
        "远程历史",
      );
      // 考勤格只画二维码：缩略码 50，放进约 76 高的格子（锁屏成了一整行，各行略矮）。
      expect(
        flattenedStyle(screen.getByTestId("sales-attendance-qr-rail-image")),
      ).toMatchObject({ height: 50, width: 50 });
      expect(
        within(screen.getByTestId("sales-attendance-qr-rail")).queryByText("考勤"),
      ).toBeNull();
      // 窄档功能键内边距 2，考勤格跟着收到 2，同行两格一样宽。
      expect(
        flattenedStyle(screen.getByTestId("sales-attendance-qr-rail")).paddingHorizontal,
      ).toBe(2);

      // 购物车不画缩略图，宽度留给商品名。
      expect(screen.queryByTestId("sales-line-line-1-image")).toBeNull();
      // 小计 / 折扣叠成两行，折扣金额仍可按原 testID 找到。
      expect(screen.getByTestId("sales-summary-stack")).toBeTruthy();
      expect(
        screen.getByTestId("sales-summary-discount-amount"),
      ).toHaveTextContent(`−${formatAud(0, "zh")}`);
      // 支付键 236 宽，金额另起一行；读屏仍读「跳转支付 · 金额」。
      const payment = screen.getByTestId("sales-open-payment");
      expect(flattenedStyle(payment).flexBasis).toBe(236);
      expect(payment.props.accessibilityLabel).toBe(
        `跳转支付 · ${formatAud(995, "zh")}`,
      );
      expectTwoLinePaymentButton(payment, "跳转支付", formatAud(995, "zh"));

      salesPresenter.destroy();
      await screen.unmount();
    }
  });

  it("iPad 13 寸（1366×1024）用中等三栏：键盘 372、功能键 200，窄功能键、保留缩略图与横排小计，支付键 260 宽、金额换行", async () => {
    setWindowSize(1366, 1024);
    const salesPresenter = presenter(new ScreenCartPort(cartSnapshot()));
    const screen = await render(
      <SalesScreen
        attendanceQr={new FakeAttendanceQrSource(readyAttendanceQr())}
        locale="zh"
        onOpenCashMovement={jest.fn()}
        onOpenPayment={jest.fn()}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    expect(screen.queryByTestId("pos-rail")).toBeNull();
    expect(
      flattenedStyle(screen.getByTestId("sales-function-rail")).flexBasis,
    ).toBe(200);
    // 考勤格只画二维码，13 寸每行约 101 高：缩略码 64。
    expect(
      flattenedStyle(screen.getByTestId("sales-attendance-qr-rail-image")),
    ).toMatchObject({ height: 64, width: 64 });
    expect(
      flattenedStyle(screen.getByTestId("sales-function-pane")).flexBasis,
    ).toBe(372);
    // 窄功能键同样不画灰色提示小字（读屏提示仍在），中文固定一行。
    expect(screen.queryByText("现金存入 / 取出")).toBeNull();
    expect(screen.getByTestId("sales-cash-movement").props.accessibilityHint).toBe(
      "现金存入 / 取出",
    );
    const mediumHoldLabel = within(screen.getByTestId("sales-hold")).getByText("挂单");
    expect(flattenedStyle(mediumHoldLabel).fontSize).toBe(13);
    expect(mediumHoldLabel.props.numberOfLines).toBe(1);
    expect(quickDiscountKeyRows((id) => screen.queryByTestId(id))).toEqual(
      QUICK_DISCOUNT_TWO_ROWS,
    );
    expect(screen.getByTestId("sales-line-line-1-image")).toBeTruthy();
    expect(screen.queryByTestId("sales-summary-stack")).toBeNull();
    const payment = screen.getByTestId("sales-open-payment");
    expect(flattenedStyle(payment).flexBasis).toBe(260);
    expectTwoLinePaymentButton(payment, "跳转支付", formatAud(995, "zh"));

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("应收大字按应收列宽挑字号，不用 adjustsFontSizeToFit；列很窄时降到最小档，变宽后恢复 34 号", async () => {
    setWindowSize(1440, 900);
    const salesPresenter = presenter(new ScreenCartPort(cartSnapshot(1_000)));
    const screen = await render(
      <SalesScreen
        locale="zh"
        onOpenPayment={jest.fn()}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    const amount = () => screen.getByTestId("sales-summary-total-amount");
    expect(amount()).toHaveTextContent(formatAud(1_000, "zh"));
    // 安卓 RN 0.81 的 adjustsFontSizeToFit 会缩过头且不回弹（12-01 安卓平板 AU$10.00 缩成小字），这里不能再用。
    expect(amount().props.adjustsFontSizeToFit).toBeUndefined();
    expect(amount().props.numberOfLines).toBe(1);
    // 列宽量出来之前用最大档。
    expect(flattenedStyle(amount()).fontSize).toBe(34);

    const layoutTotal = async (width: number) => {
      await fireEvent(screen.getByTestId("sales-summary-total"), "layout", {
        nativeEvent: { layout: { height: 60, width, x: 0, y: 0 } },
      });
    };
    await layoutTotal(60);
    expect(flattenedStyle(amount()).fontSize).toBe(18);
    // 列再变宽时字号跟着回到 34，不会停在缩小后的字号上。
    await layoutTotal(400);
    expect(flattenedStyle(amount()).fontSize).toBe(34);

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("系统字号放大（iPad 13 寸 1.235 倍）时应收按放大后的宽度挑字号，小计 / 折扣改叠两行", async () => {
    setWindowSize(1366, 1024, 1.235);
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART));
    const screen = await render(
      <SalesScreen
        locale="zh"
        onOpenPayment={jest.fn()}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    const amount = () => screen.getByTestId("sales-summary-total-amount");
    // 12-01 真机：应收列约 176pt，34 号放大后实际约 186pt，被截成「AU$0....」。
    // 测试环境（Node ICU）把金额写成「$0.00」（iOS 上是「AU$0.00」），列宽按同样的临界情形取 120：
    // 34 号不放大放得下、放大 1.235 倍后放不下。
    await fireEvent(screen.getByTestId("sales-summary-total"), "layout", {
      nativeEvent: { layout: { height: 60, width: 120, x: 0, y: 0 } },
    });
    expect(amount()).toHaveTextContent(formatAud(0, "zh"));
    expect(flattenedStyle(amount()).fontSize).toBe(30);
    expect(amount().props.maxFontSizeMultiplier).toBe(
      CHECKOUT_TOTAL_MAX_FONT_SIZE_MULTIPLIER,
    );
    // 放大后的小计 / 折扣横排会挤占应收，叠成两行把横向空间让出来。
    expect(screen.getByTestId("sales-summary-stack")).toBeTruthy();

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("支付键金额按文字区实测宽度和系统字号挑字号，列变宽后恢复 26", async () => {
    setWindowSize(1366, 1024, 1.235);
    const salesPresenter = presenter(
      new ScreenCartPort(cartSnapshot(10_000)),
    );
    const screen = await render(
      <SalesScreen
        locale="zh"
        onOpenPayment={jest.fn()}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    const payment = () => screen.getByTestId("sales-open-payment");
    const amount = () =>
      within(payment()).getByTestId("sales-checkout-button-amount");
    expectTwoLinePaymentButton(payment(), "跳转支付", formatAud(10_000, "zh"));
    expect(
      flattenedStyle(within(payment()).getByText("跳转支付")).fontSize,
    ).toBe(26);
    // 动作行限制放大倍率，给金额留出高度；长英文不在单词中间断开。
    expect(
      within(payment()).getByText("跳转支付").props.maxFontSizeMultiplier,
    ).toBe(1.2);
    // 宽度量出来之前用最大档。
    expect(flattenedStyle(amount()).fontSize).toBe(26);

    const layoutLabel = async (width: number) => {
      await fireEvent(
        within(payment()).getByTestId("sales-checkout-button-label"),
        "layout",
        { nativeEvent: { layout: { height: 80, width, x: 0, y: 0 } } },
      );
    };
    // 测试环境金额是「$100.00」：100 宽、1.235 倍时放得下的最大档是 16。
    await layoutLabel(100);
    expect(flattenedStyle(amount()).fontSize).toBe(16);
    await layoutLabel(400);
    expect(flattenedStyle(amount()).fontSize).toBe(26);

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("0 元订单的动作文字更长，支付键动作行降到 22 号，避免窄档折成孤字或截成「…」", async () => {
    setWindowSize(1194, 834, 1.235);
    const salesPresenter = presenter(new ScreenCartPort(cartSnapshot(0)));
    const screen = await render(
      <SalesScreen
        locale="zh"
        onOpenPayment={jest.fn()}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    const payment = screen.getByTestId("sales-open-payment");
    expectTwoLinePaymentButton(payment, "完成 0 元订单", formatAud(0, "zh"));
    expect(
      flattenedStyle(within(payment).getByText("完成 0 元订单")).fontSize,
    ).toBe(22);

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("购物车为空时支付键仍是单行提示，不画金额行", async () => {
    setWindowSize(1366, 1024, 1.235);
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART));
    const screen = await render(
      <SalesScreen
        locale="zh"
        onOpenPayment={jest.fn()}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    const payment = screen.getByTestId("sales-open-payment");
    expect(within(payment).getByText("加入商品后继续")).toBeTruthy();
    expect(
      within(payment).queryByTestId("sales-checkout-button-amount"),
    ).toBeNull();

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("两栏快捷折扣一行 6 个键很窄，键名限制放大倍率避免「10…」；三栏不限制", async () => {
    for (const [width, height, expected] of [
      [1080, 810, 1.2],
      [1194, 834, undefined],
    ] as const) {
      setWindowSize(width, height, 1.353);
      const salesPresenter = presenter(new ScreenCartPort(cartSnapshot()));
      const screen = await render(
        <SalesScreen
          locale="zh"
          presenter={salesPresenter}
          showStatusStrip={false}
        />,
      );

      expect(
        within(screen.getByTestId("sales-discount-1000")).getByText("10%").props
          .maxFontSizeMultiplier,
      ).toBe(expected);

      salesPresenter.destroy();
      await screen.unmount();
    }
  });

  it("结算条放不下时应收换到独占一行：三种窗口都按应收文字给出最小同行宽度", async () => {
    for (const [width, height, fontScale] of [
      [1366, 1024, 1],
      [1366, 1024, 1.235],
      [1194, 834, 1],
      [1080, 810, 1],
      [1080, 810, 1.235],
    ] as const) {
      setWindowSize(width, height, fontScale);
      const salesPresenter = presenter(
        new ScreenCartPort(cartSnapshot(1_234_567)),
      );
      const screen = await render(
        <SalesScreen
          locale="zh"
          onOpenPayment={jest.fn()}
          presenter={salesPresenter}
          showStatusStrip={false}
        />,
      );

      expect(
        flattenedStyle(screen.getByTestId("sales-summary-pane")),
      ).toMatchObject({ flexWrap: "wrap" });
      // flexShrink 必须为 0：否则 Yoga 把唯一可伸缩子项的 flexBasis 当 0，应收不换行、被挤没
      // （模拟器实测；这里不跑真实布局，只能钉住样式）。maxWidth 防止独占一行时超出卡片。
      expect(
        flattenedStyle(screen.getByTestId("sales-summary-total")),
      ).toMatchObject({
        flexBasis: checkoutTotalMinInlineWidth(formatAud(1_234_567, "zh"), {
          fontScale,
          typeface: "sf-pro",
        }),
        flexGrow: 1,
        flexShrink: 0,
        maxWidth: "100%",
        minWidth: 0,
      });
      // 不能写回 flex 简写：它会同时打开 flexShrink。
      expect(
        flattenedStyle(screen.getByTestId("sales-summary-total")).flex,
      ).toBeUndefined();

      salesPresenter.destroy();
      await screen.unmount();
    }
  });

  it("横屏主工作区为双栏：购物车在左、下方是应收与收款按钮的结算条，右栏是录入、编辑与快捷折扣", async () => {
    const resolveCartProductImage = jest.fn(
      async (_input: { productCode: string; lookupCode: string }) =>
        "https://pos.example.test/images/P-001.png",
    );
    const initialCart = cartSnapshot();
    const cart = new ScreenCartPort({
      ...initialCart,
      actualAmount: createAud(795),
      discount: createAud(200),
      lines: initialCart.lines.map((line) => ({
        ...line,
        actualAmount: createAud(795),
        discount: createAud(200),
      })),
    });
    const salesPresenter = presenter(cart);
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        resolveCartProductImage={resolveCartProductImage}
        showStatusStrip={false}
      />,
    );

    expect(screen.getByTestId("sales-transaction-pane")).toBeTruthy();
    // 应收与收款按钮在购物车下方同一条结算条里，不再在右栏。
    const checkoutBar = screen.getByTestId("sales-checkout-bar");
    expect(StyleSheet.flatten(checkoutBar.props.style).flexDirection).toBe("row");
    expect(descendantTestIds(checkoutBar)).toEqual(
      expect.arrayContaining(["sales-summary-pane", "sales-open-payment"]),
    );
    const functionPane = screen.getByTestId("sales-function-pane");
    expect(descendantTestIds(functionPane)).not.toContain("sales-summary-pane");
    expect(descendantTestIds(functionPane)).toEqual(
      expect.arrayContaining([
        "sales-search-input-row",
        "sales-transaction-functions",
        "sales-line-target",
        "sales-keypad-buffer",
        "sales-keypad",
        "sales-quick-discount",
      ]),
    );

    const lineNumber = screen.getByTestId(
      "sales-line-line-1-line-number",
    );
    expect(lineNumber.props.accessibilityLabel).toBe("第 1 行");
    expect(lineNumber.props.children).toBe(1);
    expect(StyleSheet.flatten(lineNumber.props.style).width).toBe(24);

    const lineDiscount = screen.getByTestId(
      "sales-line-line-1-discount-amount",
    );
    expect(StyleSheet.flatten(lineDiscount.props.style).color).toBe(
      posColors.red,
    );
    const summaryDiscount = screen.getByTestId(
      "sales-summary-discount-amount",
    );
    expect(StyleSheet.flatten(summaryDiscount.props.style).color).toBe(
      posColors.red,
    );

    const imageFrame = screen.getByTestId("sales-line-line-1-image");
    const imageStyle = StyleSheet.flatten(imageFrame.props.style);
    expect(imageStyle.width).toBeGreaterThanOrEqual(52);
    expect(imageStyle.width).toBeLessThanOrEqual(56);
    expect(imageStyle.height).toBe(imageStyle.width);
    const image = await screen.findByTestId("sales-line-line-1-image-content");
    expect(image.props.source).toEqual({
      uri: "https://pos.example.test/images/P-001.png",
    });
    expect(resolveCartProductImage).toHaveBeenCalledTimes(1);

    await fireEvent.press(screen.getByTestId("sales-line-line-1-increase"));
    expect(resolveCartProductImage).toHaveBeenCalledTimes(1);
    await fireEvent(image, "error");
    expect(screen.queryByTestId("sales-line-line-1-image-content")).toBeNull();
    expect(screen.getByTestId("sales-line-line-1-image")).toBeTruthy();

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("购物车同时显示货号和目录条码，并在货号更新时刷新行内容", async () => {
    const initialCart = cartSnapshot();
    const cart = new ScreenCartPort({
      ...initialCart,
      lines: initialCart.lines.map((line) => ({
        ...line,
        lookupCode: "LOOKUP-001",
      })),
    });
    let completeProductDetails!: (details: {
      barcode: string | null;
      imageUri: string | null;
    }) => void;
    const pendingProductDetails = new Promise<{
      barcode: string | null;
      imageUri: string | null;
    }>((resolve) => {
      completeProductDetails = resolve;
    });
    const resolveCartProductDetails = jest.fn(
      (_input: { productCode: string; lookupCode: string }) =>
        pendingProductDetails,
    );
    const salesPresenter = presenter(cart);
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        resolveCartProductDetails={resolveCartProductDetails}
        showStatusStrip={false}
      />,
    );

    await waitFor(() => {
      expect(resolveCartProductDetails).toHaveBeenCalledTimes(1);
    });
    expect(
      screen.getByTestId("sales-line-line-1-identifiers").props.children,
    ).toBe("货号：I-001 · 条码：—");
    await act(async () => {
      completeProductDetails({
        barcode: "930000000001",
        imageUri: null,
      });
      await pendingProductDetails;
    });
    await waitFor(() => {
      expect(
        screen.getByTestId("sales-line-line-1-identifiers").props.children,
      ).toBe("货号：I-001 · 条码：930000000001");
    });
    const identifiers = screen.getByTestId("sales-line-line-1-identifiers");
    expect(identifiers.props.numberOfLines).toBe(2);
    expect(resolveCartProductDetails).toHaveBeenCalledWith({
      productCode: "P-001",
      lookupCode: "LOOKUP-001",
    });

    await act(async () => {
      cart.publish({
        ...cart.snapshot,
        revision: cart.snapshot.revision + 1,
        lines: cart.snapshot.lines.map((line) => ({
          ...line,
          itemNumber: "I-002",
        })),
      });
    });
    await waitFor(() => {
      expect(
        screen.getByTestId("sales-line-line-1-identifiers").props.children,
      ).toBe("货号：I-002 · 条码：930000000001");
    });

    await screen.rerender(
      <SalesScreen
        locale="en"
        presenter={salesPresenter}
        resolveCartProductDetails={resolveCartProductDetails}
        showStatusStrip={false}
      />,
    );
    expect(
      screen.getByTestId("sales-line-line-1-identifiers").props.children,
    ).toBe("Item: I-002 · Barcode: 930000000001");
    expect(resolveCartProductDetails).toHaveBeenCalledTimes(1);

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("目录确认没有独立条码后才回退显示售卖查询码", async () => {
    const initialCart = cartSnapshot();
    const cart = new ScreenCartPort({
      ...initialCart,
      lines: initialCart.lines.map((line) => ({
        ...line,
        lookupCode: "LOOKUP-001",
      })),
    });
    const salesPresenter = presenter(cart);
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        resolveCartProductDetails={async () => ({
          barcode: null,
          imageUri: null,
        })}
        showStatusStrip={false}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByTestId("sales-line-line-1-identifiers").props.children,
      ).toBe("货号：I-001 · 条码：LOOKUP-001");
    });

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("购物车按选中、负金额、零金额和普通金额优先级显示单选底色", async () => {
    const baseLine = cartSnapshot().lines[0]!;
    const cart = new ScreenCartPort({
      ...cartSnapshot(),
      lines: [
        { ...baseLine, lineId: "positive", actualAmount: createAud(100) },
        { ...baseLine, lineId: "zero", actualAmount: createAud(0) },
        { ...baseLine, lineId: "negative", actualAmount: createAud(-100) },
      ],
    });
    const salesPresenter = presenter(cart);
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    expect(flattenedStyle(screen.getByTestId("sales-line-positive"))).toMatchObject({
      backgroundColor: posColors.surface,
      borderColor: posColors.border,
    });
    expect(flattenedStyle(screen.getByTestId("sales-line-zero"))).toMatchObject({
      backgroundColor: posColors.yellowSoft,
      borderColor: posColors.yellow,
    });
    expect(
      flattenedStyle(screen.getByTestId("sales-line-negative")),
    ).toMatchObject({
      backgroundColor: posColors.greenSoft,
      borderColor: posColors.green,
    });
    expect(
      screen.getByTestId("sales-line-negative").props.accessibilityState,
    ).toMatchObject({ selected: true });

    await fireEvent.press(screen.getByTestId("sales-line-zero"));
    expect(flattenedStyle(screen.getByTestId("sales-line-zero"))).toMatchObject({
      backgroundColor: posColors.greenSoft,
      borderColor: posColors.green,
    });
    expect(
      flattenedStyle(screen.getByTestId("sales-line-negative")),
    ).toMatchObject({
      backgroundColor: posColors.redSoft,
      borderColor: posColors.red,
    });
    expect(
      screen.getByTestId("sales-line-negative").props.accessibilityState,
    ).toMatchObject({ selected: false });

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("交易功能仅在领域确认存在兼容组时启用合并购物车", async () => {
    const base = cartSnapshot();
    const cart = new ScreenCartPort({
      ...base,
      lines: [
        base.lines[0]!,
        { ...base.lines[0]!, lineId: "line-2" },
      ],
    });
    const salesPresenter = presenter(cart);
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    expect(screen.getByTestId("sales-merge-cart").props.accessibilityState).toMatchObject({
      disabled: true,
    });

    cart.mergeAvailable = true;
    cart.mergeResult = {
      groups: [{ keptLineId: "line-1", removedLineIds: ["line-2"] }],
      removedLineCount: 1,
    };
    await act(async () => {
      cart.publish({ ...cart.snapshot, revision: cart.snapshot.revision + 1 });
    });
    expect(screen.getByTestId("sales-merge-cart").props.accessibilityState).toMatchObject({
      disabled: false,
    });

    await fireEvent.press(screen.getByTestId("sales-merge-cart"));
    expect(cart.edits).toContainEqual({ operation: "merge-compatible-lines" });

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("替换 Presenter 后虚拟化行操作只调用新的交易会话", async () => {
    const oldCart = new ScreenCartPort(cartSnapshot());
    const newCart = new ScreenCartPort(cartSnapshot());
    const oldPresenter = presenter(oldCart);
    const newPresenter = presenter(newCart);
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={oldPresenter}
        showStatusStrip={false}
      />,
    );

    await screen.rerender(
      <SalesScreen
        locale="zh"
        presenter={newPresenter}
        showStatusStrip={false}
      />,
    );
    await fireEvent.press(screen.getByTestId("sales-line-line-1-increase"));

    expect(oldCart.snapshot.lines[0]?.quantity).toBe("1");
    expect(newCart.snapshot.lines[0]?.quantity).toBe("2");

    oldPresenter.destroy();
    newPresenter.destroy();
    await screen.unmount();
  });

  it("数百行购物车配置有限首屏、批次和窗口虚拟化参数", async () => {
    const baseLine = cartSnapshot().lines[0]!;
    const resolveCartProductImage = jest.fn(async () => null);
    const cart = new ScreenCartPort({
      ...cartSnapshot(),
      revision: 300,
      lines: Array.from({ length: 300 }, (_, index) => ({
        ...baseLine,
        lineId: `line-${index + 1}`,
        productCode: `P-${index + 1}`,
        lookupCode: `BC-${index + 1}`,
      })),
    });
    const salesPresenter = presenter(cart);
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        resolveCartProductImage={resolveCartProductImage}
        showStatusStrip={false}
      />,
    );

    expect(screen.getByTestId("sales-cart-list").props).toMatchObject({
      initialNumToRender: 10,
      maxToRenderPerBatch: 8,
      updateCellsBatchingPeriod: 32,
      windowSize: 7,
    });
    expect(resolveCartProductImage).toHaveBeenCalledTimes(10);
    const checksAfterInitialRender = cart.mergeCompatibilityChecks;
    await fireEvent.changeText(
      screen.getByTestId("sales-search-input"),
      "930000000001",
    );
    expect(cart.mergeCompatibilityChecks).toBe(checksAfterInitialRender);

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("新 reveal 会取消旧行尚未测量时排队的滚动重试", async () => {
    const base = cartSnapshot();
    const initial = {
      ...base,
      lines: [
        base.lines[0]!,
        { ...base.lines[0]!, lineId: "line-2" },
      ],
    };
    const cart = new ScreenCartPort(initial);
    const salesPresenter = presenter(cart);
    const scrollToIndex = jest
      .spyOn(FlatList.prototype, "scrollToIndex")
      .mockImplementation(() => undefined);
    const scrollToOffset = jest
      .spyOn(FlatList.prototype, "scrollToOffset")
      .mockImplementation(() => undefined);
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    jest.useFakeTimers();
    try {
      await act(() => {
        screen.getByTestId("sales-cart-list").props.onScrollToIndexFailed({
          averageItemLength: 128,
          highestMeasuredFrameIndex: 0,
          index: 1,
        });
      });
      await act(() => {
        cart.publish({
          ...initial,
          revision: initial.revision + 1,
          lines: [
            ...initial.lines,
            { ...base.lines[0]!, lineId: "line-3" },
          ],
        });
      });
      expect(scrollToIndex).toHaveBeenLastCalledWith({
        animated: true,
        index: 2,
        viewPosition: 1,
      });
      scrollToIndex.mockClear();

      await act(() => {
        jest.runOnlyPendingTimers();
      });
      expect(scrollToIndex).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
      scrollToIndex.mockRestore();
      scrollToOffset.mockRestore();
    }

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("清空购物车后释放图片缓存，同一商品进入新交易时重新解析", async () => {
    const resolveCartProductImage = jest.fn(
      async (_input: { productCode: string; lookupCode: string }) =>
        "https://pos.example.test/images/P-001.png",
    );
    const cart = new ScreenCartPort(cartSnapshot());
    const addProduct = jest.fn(async () => {
      const next = cartSnapshot();
      cart.snapshot = {
        ...next,
        revision: cart.snapshot.revision + 1,
        lines: next.lines.map((line) => ({
          ...line,
          lineId: "line-new-sale",
        })),
      };
    });
    const salesPresenter = presenter(cart, {
      workflow: {
        ...workflow(),
        addProduct,
      },
    });
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        resolveCartProductImage={resolveCartProductImage}
        showStatusStrip={false}
      />,
    );

    expect(
      await screen.findByTestId("sales-line-line-1-image-content"),
    ).toBeTruthy();
    expect(resolveCartProductImage).toHaveBeenCalledTimes(1);

    await act(async () => {
      await cart.clearCart();
    });
    expect(screen.queryByTestId("sales-line-line-1-image")).toBeNull();

    await act(async () => {
      expect(
        await salesPresenter.addProduct({
          productCode: "P-001",
          itemNumber: "I-001",
          barcode: "930000000001",
          lookupCode: "930000000001",
          displayName: "Fresh milk",
          unitPriceCents: 995,
          discountRate: null,
        }),
      ).toBe(true);
    });
    expect(
      await screen.findByTestId("sales-line-line-new-sale-image-content"),
    ).toBeTruthy();
    expect(resolveCartProductImage).toHaveBeenCalledTimes(2);

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("清车释放未完成的图片请求，旧响应迟到也不能覆盖新交易", async () => {
    let resolveOldImage: ((uri: string | null) => void) | undefined;
    const oldImage = new Promise<string | null>((resolve) => {
      resolveOldImage = resolve;
    });
    let imageRequestCount = 0;
    const resolveCartProductImage = jest.fn(() => {
      imageRequestCount += 1;
      return imageRequestCount === 1
        ? oldImage
        : Promise.resolve("https://pos.example.test/images/current.png");
    });
    const cart = new ScreenCartPort(cartSnapshot());
    const addProduct = jest.fn(async () => {
      const next = cartSnapshot();
      cart.snapshot = {
        ...next,
        revision: cart.snapshot.revision + 1,
        lines: next.lines.map((line) => ({
          ...line,
          lineId: "line-current-sale",
        })),
      };
    });
    const salesPresenter = presenter(cart, {
      workflow: {
        ...workflow(),
        addProduct,
      },
    });
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        resolveCartProductImage={resolveCartProductImage}
        showStatusStrip={false}
      />,
    );
    expect(resolveCartProductImage).toHaveBeenCalledTimes(1);

    await act(async () => {
      await cart.clearCart();
    });
    await act(async () => {
      expect(
        await salesPresenter.addProduct({
          productCode: "P-001",
          itemNumber: "I-001",
          barcode: "930000000001",
          lookupCode: "930000000001",
          displayName: "Fresh milk",
          unitPriceCents: 995,
          discountRate: null,
        }),
      ).toBe(true);
    });

    const currentImage = await screen.findByTestId(
      "sales-line-line-current-sale-image-content",
    );
    expect(currentImage.props.source).toEqual({
      uri: "https://pos.example.test/images/current.png",
    });
    expect(resolveCartProductImage).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolveOldImage?.("https://pos.example.test/images/stale.png");
      await oldImage;
    });
    expect(
      screen.getByTestId("sales-line-line-current-sale-image-content").props
        .source,
    ).toEqual({
      uri: "https://pos.example.test/images/current.png",
    });

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("旧图片 URI 的迟到错误不会隐藏同一行的新图片", async () => {
    const resolveCartProductImage = jest.fn(
      async (input: { productCode: string; lookupCode: string }) =>
        `https://pos.example.test/images/${input.lookupCode}.png`,
    );
    const cart = new ScreenCartPort(cartSnapshot());
    const salesPresenter = presenter(cart);
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        resolveCartProductImage={resolveCartProductImage}
        showStatusStrip={false}
      />,
    );
    const staleImage = await screen.findByTestId(
      "sales-line-line-1-image-content",
    );
    const staleOnError = staleImage.props.onError as () => void;

    await act(() => {
      cart.publish({
        ...cart.snapshot,
        revision: cart.snapshot.revision + 1,
        lines: cart.snapshot.lines.map((line) => ({
          ...line,
          lookupCode: "930000000002",
        })),
      });
    });
    await waitFor(() => {
      expect(
        screen.getByTestId("sales-line-line-1-image-content").props.source,
      ).toEqual({
        uri: "https://pos.example.test/images/930000000002.png",
      });
    });
    await act(() => {
      staleOnError();
    });

    expect(
      screen.getByTestId("sales-line-line-1-image-content").props.source,
    ).toEqual({
      uri: "https://pos.example.test/images/930000000002.png",
    });

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("商品搜索结果显示在右侧抽屉，成功加购关闭而失败时保留", async () => {
    let shouldFail = false;
    const addProduct = jest.fn(async () => {
      if (shouldFail) throw new Error("add failed");
    });
    const searchProducts = jest.fn(async () => [
      {
        productCode: "P-SEARCH",
        itemNumber: "I-SEARCH",
        barcode: "930000000099",
        lookupCode: "930000000099",
        displayName: "Search result",
        unitPriceCents: 250,
        discountRate: null,
      },
      {
        productCode: "P-OTHER",
        itemNumber: "I-OTHER",
        barcode: "930000000098",
        lookupCode: "930000000098",
        displayName: "Other result",
        unitPriceCents: 300,
        discountRate: null,
      },
    ]);
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART), {
      workflow: {
        ...workflow(),
        addProduct,
        searchProducts,
      },
    });
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    await fireEvent.changeText(screen.getByTestId("sales-search-input"), "奶");
    await fireEvent.press(screen.getByTestId("sales-search-button"));
    expect(
      await screen.findByTestId("sales-search-results-drawer"),
    ).toBeTruthy();
    const addButton = await screen.findByTestId("sales-product-P-SEARCH-add");
    expect(findRenderedNodesByType(screen.toJSON(), "Image")).toHaveLength(0);
    await fireEvent.press(addButton);
    expect(addProduct).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("sales-search-results-drawer")).toBeNull();

    shouldFail = true;
    await fireEvent.changeText(screen.getByTestId("sales-search-input"), "奶");
    await fireEvent.press(screen.getByTestId("sales-search-button"));
    await fireEvent.press(
      await screen.findByTestId("sales-product-P-SEARCH-add"),
    );
    expect(addProduct).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("sales-search-results-drawer")).toBeTruthy();
    expect(screen.getAllByText("商品无法加入购物车。").length).toBeGreaterThan(
      0,
    );

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("单一商品搜索结果直接加入购物车且不打开结果抽屉", async () => {
    let shouldFail = false;
    const addProduct = jest.fn(
      async (_product: SalesProductSearchItem) => {
        if (shouldFail) throw new Error("add failed");
      },
    );
    const searchProducts = jest.fn(async () => [
      {
        productCode: "P-SINGLE",
        itemNumber: "I-SINGLE",
        barcode: "930000000088",
        lookupCode: "930000000088",
        displayName: "Single result",
        unitPriceCents: 350,
        discountRate: 0.2,
      },
    ]);
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART), {
      workflow: {
        ...workflow(),
        addProduct,
        searchProducts,
      },
    });
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    await fireEvent.changeText(screen.getByTestId("sales-search-input"), "奶");
    await fireEvent.press(screen.getByTestId("sales-search-button"));

    await waitFor(() => expect(addProduct).toHaveBeenCalledTimes(1));
    expect(addProduct).toHaveBeenCalledWith(
      expect.objectContaining({ lookupCode: "930000000088" }),
    );
    expect(screen.queryByTestId("sales-search-results-drawer")).toBeNull();

    shouldFail = true;
    await fireEvent.changeText(screen.getByTestId("sales-search-input"), "奶");
    await fireEvent.press(screen.getByTestId("sales-search-button"));
    await waitFor(() => expect(addProduct).toHaveBeenCalledTimes(2));
    expect(
      await screen.findByTestId("sales-search-results-drawer"),
    ).toBeTruthy();
    expect(screen.getByTestId("sales-product-P-SINGLE-add")).toBeTruthy();
    expect(screen.getAllByText("商品无法加入购物车。").length).toBeGreaterThan(
      0,
    );

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("多个商品搜索结果显示图片、货号、条码、零售价和折扣率", async () => {
    const searchProducts = jest.fn(async () => [
      {
        productCode: "P-DETAIL-A",
        itemNumber: "I-DETAIL-A",
        barcode: "930000000071",
        lookupCode: "LOOKUP-A",
        displayName: "Detailed product A",
        unitPriceCents: 250,
        discountRate: 0.2,
      },
      {
        productCode: "P-DETAIL-B",
        itemNumber: null,
        barcode: null,
        lookupCode: "LOOKUP-B",
        displayName: "Detailed product B",
        unitPriceCents: 500,
        discountRate: null,
      },
    ]);
    const resolveCartProductImage = jest.fn(async () =>
      "https://pos.example.test/images/detail-a.png",
    );
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART), {
      workflow: {
        ...workflow(),
        searchProducts,
      },
    });
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        resolveCartProductImage={resolveCartProductImage}
        showStatusStrip={false}
      />,
    );

    await fireEvent.changeText(screen.getByTestId("sales-search-input"), "detail");
    await fireEvent.press(screen.getByTestId("sales-search-button"));

    expect(await screen.findByText("货号：I-DETAIL-A")).toBeTruthy();
    expect(screen.getByText("条码：930000000071")).toBeTruthy();
    expect(screen.getByText("零售价：$2.50")).toBeTruthy();
    expect(screen.getByText("折扣：20%")).toBeTruthy();
    expect(screen.getByText("货号：—")).toBeTruthy();
    expect(screen.getByText("条码：LOOKUP-B")).toBeTruthy();
    expect(screen.getByText("折扣：无")).toBeTruthy();
    await waitFor(() => {
      expect(
        screen.getByTestId("sales-product-P-DETAIL-A-image-content").props
          .source,
      ).toEqual({
        uri: "https://pos.example.test/images/detail-a.png",
      });
    });

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("商品搜索没有结果时打开空结果抽屉", async () => {
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART), {
      workflow: {
        ...workflow(),
        searchProducts: async () => [],
      },
    });
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    await fireEvent.changeText(screen.getByTestId("sales-search-input"), "不存在");
    await fireEvent.press(screen.getByTestId("sales-search-button"));

    expect(
      await screen.findByTestId("sales-search-results-drawer"),
    ).toBeTruthy();
    expect(screen.getByTestId("sales-search-results-empty")).toBeTruthy();
    expect(screen.getByText("没有匹配商品")).toBeTruthy();

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("搜索进行中修改输入会丢弃迟到结果且不会自动加入", async () => {
    let resolveSearch:
      | ((results: readonly SalesProductSearchItem[]) => void)
      | undefined;
    const pendingSearch = new Promise<readonly SalesProductSearchItem[]>(
      (resolve) => {
        resolveSearch = resolve;
      },
    );
    const addProduct = jest.fn(
      async (_product: SalesProductSearchItem) => undefined,
    );
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART), {
      workflow: {
        ...workflow(),
        addProduct,
        searchProducts: async () => pendingSearch,
      },
    });
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );
    const searchInput = screen.getByTestId("sales-search-input");

    await fireEvent.changeText(searchInput, "旧查询");
    await fireEvent.press(screen.getByTestId("sales-search-button"));
    expect(screen.getByTestId("sales-search-progress")).toBeTruthy();
    await fireEvent.changeText(searchInput, "新查询");
    await act(async () => {
      resolveSearch?.([
        {
          productCode: "P-STALE",
          itemNumber: "I-STALE",
          barcode: "930000000077",
          lookupCode: "930000000077",
          displayName: "Stale result",
          unitPriceCents: 700,
          discountRate: null,
        },
      ]);
      await pendingSearch;
    });

    await waitFor(() => {
      expect(screen.queryByTestId("sales-search-progress")).toBeNull();
    });
    expect(addProduct).not.toHaveBeenCalled();
    expect(screen.queryByTestId("sales-search-results-drawer")).toBeNull();
    expect(screen.getByTestId("sales-search-input").props.value).toBe("新查询");

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("新搜索等待、失败或空白时不显示上一轮结果，并在抽屉提示必填", async () => {
    const resultA = {
      productCode: "P-A",
      itemNumber: "I-A",
      barcode: "BARCODE-A",
      lookupCode: "LOOKUP-A",
      displayName: "Product A",
      unitPriceCents: 100,
      discountRate: null,
    };
    const resultA2 = {
      ...resultA,
      productCode: "P-A2",
      itemNumber: "I-A2",
      barcode: "BARCODE-A2",
      lookupCode: "LOOKUP-A2",
      displayName: "Product A2",
    };
    let rejectSearchB: ((reason?: unknown) => void) | undefined;
    const searchB = new Promise<readonly (typeof resultA)[]>(
      (_resolve, reject) => {
        rejectSearchB = reject;
      },
    );
    const searchProducts = jest.fn((query: string) =>
      query === "A" ? Promise.resolve([resultA, resultA2]) : searchB,
    );
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART), {
      workflow: {
        ...workflow(),
        searchProducts,
      },
    });
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );
    const searchInput = screen.getByTestId("sales-search-input");

    await fireEvent.changeText(searchInput, "A");
    await fireEvent.press(screen.getByTestId("sales-search-button"));
    expect(await screen.findByTestId("sales-product-P-A-add")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("sales-search-results-close"));

    await fireEvent.changeText(searchInput, "B");
    await fireEvent.press(screen.getByTestId("sales-search-button"));
    expect(screen.getByTestId("sales-search-progress")).toBeTruthy();
    expect(
      screen.getByTestId("sales-search-button").props.accessibilityState,
    ).toEqual({ busy: true, disabled: true });
    await fireEvent.press(screen.getByTestId("sales-search-button"));
    expect(screen.queryByTestId("sales-search-results-drawer")).toBeNull();
    expect(screen.queryByTestId("sales-product-P-A-add")).toBeNull();

    await act(async () => {
      rejectSearchB?.(new Error("search B failed"));
      await Promise.resolve();
    });
    expect(screen.queryByTestId("sales-product-P-A-add")).toBeNull();
    await waitFor(() => {
      expect(
        screen.getAllByText("商品搜索失败，请重试。").length,
      ).toBeGreaterThan(0);
    });

    await fireEvent.press(screen.getByTestId("sales-search-results-close"));
    await fireEvent.changeText(searchInput, "");
    await fireEvent.press(screen.getByTestId("sales-search-button"));
    expect(screen.queryByTestId("sales-product-P-A-add")).toBeNull();
    await waitFor(() => {
      expect(
        screen.getAllByText("请输入条码、货号或商品名称。").length,
      ).toBeGreaterThan(0);
    });
    expect(searchProducts.mock.calls.map(([query]) => query)).toEqual(["A", "B"]);

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("重打和开箱无回调时禁用，执行时防重复并显示可信结果", async () => {
    const noActionPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART));
    const withoutActions = await render(
      <SalesScreen
        locale="zh"
        presenter={noActionPresenter}
        showStatusStrip={false}
      />,
    );
    expect(
      withoutActions.getByTestId("sales-reprint-receipt").props
        .accessibilityState,
    ).toEqual({ disabled: true });
    expect(
      withoutActions.getByTestId("sales-open-cash-drawer").props
        .accessibilityState,
    ).toEqual({ disabled: true });
    noActionPresenter.destroy();
    await withoutActions.unmount();

    let finishReprint: ((result: { kind: "completed" }) => void) | undefined;
    const onReprintReceipt = jest.fn(
      () =>
        new Promise<{ kind: "completed" }>((resolve) => {
          finishReprint = resolve;
        }),
    );
    const onOpenCashDrawer = jest.fn(async () => ({
      kind: "denied" as const,
    }));
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART));
    const screen = await render(
      <SalesScreen
        locale="zh"
        onOpenCashDrawer={onOpenCashDrawer}
        onReprintReceipt={onReprintReceipt}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    const reprint = screen.getByTestId("sales-reprint-receipt");
    await fireEvent.press(reprint);
    await fireEvent.press(reprint);
    expect(onReprintReceipt).toHaveBeenCalledTimes(1);
    expect(
      screen.getByTestId("sales-open-cash-drawer").props.accessibilityState,
    ).toEqual({ disabled: true });
    await act(async () => {
      finishReprint?.({ kind: "completed" });
      await Promise.resolve();
    });
    expect(screen.getByText("上一张小票已发送到打印机。")).toBeTruthy();

    await fireEvent.press(screen.getByTestId("sales-open-cash-drawer"));
    expect(onOpenCashDrawer).toHaveBeenCalledTimes(1);
    expect(screen.getByText("此操作需要主管授权。")).toBeTruthy();

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("开箱被本机设置挡住时提示原因和去哪里打开（中英文案），其他情况仍是通用提示", async () => {
    for (const [locale, drawerBlock, message] of [
      [
        "zh",
        "disabled",
        "钱箱开关未打开：到「设置 → 外设」打开「钱箱」并点「保存」。",
      ],
      [
        "zh",
        "printer-missing",
        "未设置小票打印机：到「设置 → 外设」连接打印机。",
      ],
      ["zh", undefined, "钱箱当前不可用。"],
      [
        "en",
        "disabled",
        "Drawer is off. In Settings → Peripherals, turn on Drawer and Save.",
      ],
      [
        "en",
        "printer-missing",
        "No printer set. Connect the receipt printer in Settings → Peripherals.",
      ],
      ["en", undefined, "The cash drawer is unavailable."],
    ] as const) {
      const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART));
      const screen = await render(
        <SalesScreen
          locale={locale}
          onOpenCashDrawer={async () => ({
            kind: "not-found" as const,
            ...(drawerBlock ? { drawerBlock } : {}),
          })}
          presenter={salesPresenter}
          showStatusStrip={false}
        />,
      );

      await fireEvent.press(screen.getByTestId("sales-open-cash-drawer"));
      expect(screen.getByText(message)).toBeTruthy();
      salesPresenter.destroy();
      await screen.unmount();
    }
  });

  it("没有传钱箱入口时不显示「钱箱」按钮，原开箱按钮不变；传入后显示并可点击（中英文案）", async () => {
    const withoutEntry = presenter(new ScreenCartPort(EMPTY_SALE_CART));
    const hidden = await render(
      <SalesScreen
        locale="zh"
        onOpenCashDrawer={async () => ({ kind: "completed" as const })}
        presenter={withoutEntry}
        showStatusStrip={false}
      />,
    );
    expect(hidden.queryByTestId("sales-cash-movement")).toBeNull();
    expect(hidden.getByTestId("sales-open-cash-drawer")).toBeTruthy();
    withoutEntry.destroy();
    await hidden.unmount();

    for (const [locale, label] of [
      ["zh", "钱箱"],
      ["en", "Cash"],
    ] as const) {
      const onOpenCashMovement = jest.fn();
      const withEntry = presenter(new ScreenCartPort(EMPTY_SALE_CART));
      const shown = await render(
        <SalesScreen
          locale={locale}
          onOpenCashDrawer={async () => ({ kind: "completed" as const })}
          onOpenCashMovement={onOpenCashMovement}
          presenter={withEntry}
          showStatusStrip={false}
        />,
      );
      // 新增按钮在「开箱」旁边，不替换它。
      expect(shown.getByTestId("sales-open-cash-drawer")).toBeTruthy();
      const button = shown.getByTestId("sales-cash-movement");
      expect(shown.getAllByText(label).length).toBeGreaterThan(0);
      await fireEvent.press(button);
      expect(onOpenCashMovement).toHaveBeenCalledTimes(1);
      withEntry.destroy();
      await shown.unmount();
    }
  });

  it("强制更新或门禁关闭时空车禁止开始交易，并保留明确更新入口", async () => {
    const onOpenRequiredUpdate = jest.fn();
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART));
    const screen = await render(
      <SalesScreen
        locale="zh"
        newTransactionGate={{
          state: "force-update",
          canStartNewTransaction: false,
          canContinueRecovery: true,
        }}
        onOpenRequiredUpdate={onOpenRequiredUpdate}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    expect(screen.getByTestId("sales-new-transaction-gate")).toBeTruthy();
    expect(screen.getByTestId("sales-search-input").props.editable).toBe(false);
    await fireEvent.press(screen.getByTestId("sales-open-required-update"));
    expect(onOpenRequiredUpdate).toHaveBeenCalledTimes(1);

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("OTA required 在空车时显示专用提示，但交易安全前不提供 reload 入口", async () => {
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART));
    const screen = await render(
      <SalesScreen
        locale="zh"
        newTransactionGate={{
          state: "ota-update",
          canStartNewTransaction: false,
          canContinueRecovery: true,
        }}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    expect(
      screen.getByText("完成 HB POS 更新后才能开始下一单"),
    ).toBeTruthy();
    expect(screen.getByTestId("sales-search-input").props.editable).toBe(false);
    expect(screen.queryByTestId("sales-open-required-update")).toBeNull();

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("手动搜索键盘聚焦时由搜索行的键盘感知容器揭示输入，HID 聚焦保持静默", async () => {
    const revealInput = jest
      .spyOn(
        ScrollView.prototype,
        "scrollResponderScrollNativeHandleToKeyboard",
      )
      .mockImplementation(() => undefined);
    const textInputPrototype = (
      TextInput as unknown as {
        prototype: {
          isFocused: jest.Mock;
        };
      }
    ).prototype;
    textInputPrototype.isFocused.mockReturnValue(false);
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART));
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    jest.useFakeTimers();
    try {
      // 右栏整列不再滚动；搜索行自己包在不滚动的键盘感知容器里。
      expect(screen.queryByTestId("sales-function-scroll")).toBeNull();
      expect(
        screen.getByTestId("sales-search-keyboard-host").props,
      ).toMatchObject({
        automaticallyAdjustKeyboardInsets: true,
        keyboardDismissMode: "interactive",
        keyboardShouldPersistTaps: "handled",
        scrollEnabled: false,
      });
      await fireEvent(screen.getByTestId("sales-search-input"), "focus", {
        target: 401,
      });
      expect(revealInput).not.toHaveBeenCalled();

      await requestSystemSearchKeyboard(screen);
      await act(() => {
        jest.runOnlyPendingTimers();
      });
      await fireEvent(screen.getByTestId("sales-search-input"), "focus", {
        target: 402,
      });
      expect(revealInput).toHaveBeenCalledWith(402, 16, true);
    } finally {
      jest.useRealTimers();
      textInputPrototype.isFocused.mockReset();
      revealInput.mockRestore();
      salesPresenter.destroy();
      await screen.unmount();
    }
  });

  it("搜索系统键盘切换到自定义编辑器时隐藏键盘并保持 HID 暂停", async () => {
    const onManualInputFocusChange = jest.fn();
    const textInputPrototype = (
      TextInput as unknown as {
        prototype: {
          focus: jest.Mock;
          isFocused: jest.Mock;
        };
      }
    ).prototype;
    textInputPrototype.focus.mockClear();
    textInputPrototype.isFocused.mockReturnValue(true);
    const salesPresenter = presenter(new ScreenCartPort(cartSnapshot()));
    const screen = await render(
      <SalesScreen
        locale="zh"
        onManualInputFocusChange={onManualInputFocusChange}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    const searchInput = screen.getByTestId("sales-search-input");
    expect(searchInput.props.showSoftInputOnFocus).toBe(false);
    expect(searchInput.props.submitBehavior).toBe("blurAndSubmit");
    expect(
      screen.queryByText(
        "点击搜索框默认只接收 HID 扫码，并以回车提交；触摸或中文输入请点击上方“键盘”按钮。",
      ),
    ).toBeNull();

    jest.useFakeTimers();
    try {
      await fireEvent(searchInput, "focus");
      await requestSystemSearchKeyboard(screen);
      expect(
        screen.getByTestId("sales-search-input").props.showSoftInputOnFocus,
      ).toBe(false);
      await act(() => {
        jest.runAllTimers();
      });
      expect(textInputPrototype.focus).not.toHaveBeenCalled();
      await fireEvent(screen.getByTestId("sales-search-input"), "blur");
      await act(() => {
        jest.runOnlyPendingTimers();
      });
      await act(() => {
        jest.runOnlyPendingTimers();
      });
      expect(
        screen.getByTestId("sales-search-input").props.showSoftInputOnFocus,
      ).toBe(true);
      expect(textInputPrototype.focus).toHaveBeenCalledTimes(1);
      await fireEvent(screen.getByTestId("sales-search-input"), "focus", {
        target: 403,
      });
      // 现金输入弹窗是唯一仍占用手动输入焦点的自定义编辑器。
      await openLegacyCash(salesPresenter);
      expect(
        screen.getByTestId("sales-search-input").props.showSoftInputOnFocus,
      ).toBe(false);
      await act(() => {
        jest.runOnlyPendingTimers();
      });
      expect(onManualInputFocusChange).toHaveBeenCalledTimes(1);
      expect(onManualInputFocusChange).toHaveBeenLastCalledWith(true);

      await fireEvent.press(screen.getByTestId("sales-cash-cancel"));
      await act(() => {
        jest.runOnlyPendingTimers();
      });
      expect(onManualInputFocusChange).toHaveBeenNthCalledWith(2, false);
    } finally {
      textInputPrototype.isFocused.mockReset();
      jest.useRealTimers();
    }

    salesPresenter.destroy();
    await screen.unmount();

    const englishPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART));
    const englishScreen = await render(
      <SalesScreen
        locale="en"
        presenter={englishPresenter}
        showStatusStrip={false}
      />,
    );
    expect(
      englishScreen.queryByText(
        'Tapping the search field keeps HID-only input and submits scans with Enter. For touch or Chinese input, tap the "Keyboard" button above.',
      ),
    ).toBeNull();
    expect(englishScreen.queryByText("Keyboard")).toBeNull();
    expect(
      englishScreen.getByTestId("sales-show-keyboard").props.accessibilityLabel,
    ).toBe("Keyboard");
    expect(
      englishScreen.getByTestId("sales-keyboard-icon").props.children,
    ).toBe("keyboard-outline");

    englishPresenter.destroy();
    await englishScreen.unmount();
  });

  it("键盘按钮通过真实失焦和重新聚焦首次及重复唤起系统键盘", async () => {
    const onManualInputFocusChange = jest.fn();
    const textInputPrototype = (
      TextInput as unknown as {
        prototype: {
          blur: jest.Mock;
          focus: jest.Mock;
          isFocused: jest.Mock;
          setNativeProps: jest.Mock;
        };
      }
    ).prototype;
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART));
    const screen = await render(
      <SalesScreen
        locale="zh"
        onManualInputFocusChange={onManualInputFocusChange}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    const keyboardButton = screen.getByTestId("sales-show-keyboard");
    expect(keyboardButton.props.accessibilityRole).toBe("button");
    expect(keyboardButton.props.accessibilityLabel).toBe("键盘");
    expect(
      StyleSheet.flatten(keyboardButton.props.style).minHeight,
    ).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET);

    const searchInput = screen.getByTestId("sales-search-input");
    expect(searchInput.props.showSoftInputOnFocus).toBe(false);
    expect(searchInput.props.submitBehavior).toBe("blurAndSubmit");

    textInputPrototype.blur.mockClear();
    textInputPrototype.focus.mockClear();
    textInputPrototype.isFocused.mockReturnValue(true);
    textInputPrototype.setNativeProps.mockClear();
    jest.useFakeTimers();
    try {
      await fireEvent(searchInput, "focus");
      expect(
        screen.getByTestId("sales-search-input").props.showSoftInputOnFocus,
      ).toBe(false);

      await requestSystemSearchKeyboard(screen, keyboardButton);
      expect(textInputPrototype.blur).toHaveBeenCalledTimes(1);
      expect(textInputPrototype.setNativeProps).toHaveBeenCalledWith({
        showSoftInputOnFocus: false,
      });
      expect(textInputPrototype.focus).not.toHaveBeenCalled();
      expect(
        screen.getByTestId("sales-search-input").props.showSoftInputOnFocus,
      ).toBe(false);

      await act(() => {
        jest.runAllTimers();
      });
      expect(
        screen.getByTestId("sales-search-input").props.showSoftInputOnFocus,
      ).toBe(false);
      expect(textInputPrototype.focus).not.toHaveBeenCalled();
      expect(textInputPrototype.isFocused).toHaveBeenCalledTimes(1);

      // 原生 blur 回调是进入软键盘阶段的唯一门槛。
      await fireEvent(screen.getByTestId("sales-search-input"), "blur");
      await act(() => {
        jest.runOnlyPendingTimers();
      });
      expect(
        screen.getByTestId("sales-search-input").props.showSoftInputOnFocus,
      ).toBe(true);
      expect(textInputPrototype.focus).not.toHaveBeenCalled();
      await act(() => {
        jest.runOnlyPendingTimers();
      });
      expect(textInputPrototype.setNativeProps).toHaveBeenLastCalledWith({
        showSoftInputOnFocus: true,
      });
      expect(textInputPrototype.focus).toHaveBeenCalledTimes(1);
      expect(
        textInputPrototype.blur.mock.invocationCallOrder[0],
      ).toBeLessThan(
        textInputPrototype.setNativeProps.mock.invocationCallOrder[1]!,
      );
      expect(
        textInputPrototype.setNativeProps.mock.invocationCallOrder[1],
      ).toBeLessThan(textInputPrototype.focus.mock.invocationCallOrder[0]!);
      expect(
        screen.getByTestId("sales-search-input").props.showSoftInputOnFocus,
      ).toBe(true);

      // focus 命令发出后请求仍未完成；真正 onFocus 到达后，普通 blur 才回 HID。
      await fireEvent(screen.getByTestId("sales-search-input"), "focus", {
        target: 404,
      });
      await fireEvent(screen.getByTestId("sales-search-input"), "blur");
      expect(
        screen.getByTestId("sales-search-input").props.showSoftInputOnFocus,
      ).toBe(false);
      await act(() => {
        jest.runOnlyPendingTimers();
      });
      expect(onManualInputFocusChange.mock.calls).toEqual([[true], [false]]);

      textInputPrototype.blur.mockClear();
      textInputPrototype.focus.mockClear();
      textInputPrototype.setNativeProps.mockClear();

      // 系统键盘被手动收起后再次点击，仍重新建立第一响应者。
      await fireEvent(screen.getByTestId("sales-search-input"), "focus", {
        target: 405,
      });
      await requestSystemSearchKeyboard(screen, keyboardButton);
      expect(textInputPrototype.blur).toHaveBeenCalledTimes(1);
      expect(textInputPrototype.setNativeProps).toHaveBeenCalledWith({
        showSoftInputOnFocus: false,
      });
      expect(
        screen.getByTestId("sales-search-input").props.showSoftInputOnFocus,
      ).toBe(false);
      await act(() => {
        jest.runAllTimers();
      });
      expect(textInputPrototype.focus).not.toHaveBeenCalled();
      await fireEvent(screen.getByTestId("sales-search-input"), "blur");
      await act(() => {
        jest.runOnlyPendingTimers();
      });
      expect(textInputPrototype.focus).not.toHaveBeenCalled();
      await act(() => {
        jest.runOnlyPendingTimers();
      });
      expect(textInputPrototype.setNativeProps).toHaveBeenLastCalledWith({
        showSoftInputOnFocus: true,
      });
      expect(textInputPrototype.focus).toHaveBeenCalledTimes(1);
      expect(
        screen.getByTestId("sales-search-input").props.showSoftInputOnFocus,
      ).toBe(true);
      await fireEvent(screen.getByTestId("sales-search-input"), "focus", {
        target: 406,
      });

      await fireEvent(
        screen.getByTestId("sales-search-input"),
        "submitEditing",
      );
      expect(
        screen.getByTestId("sales-search-input").props.showSoftInputOnFocus,
      ).toBe(false);
      expect(textInputPrototype.setNativeProps).toHaveBeenLastCalledWith({
        showSoftInputOnFocus: false,
      });

      await fireEvent(screen.getByTestId("sales-search-input"), "blur");
      await act(() => {
        jest.runOnlyPendingTimers();
      });
    } finally {
      textInputPrototype.isFocused.mockReset();
      jest.useRealTimers();
    }

    expect(onManualInputFocusChange.mock.calls).toEqual([
      [true],
      [false],
      [true],
      [false],
    ]);

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("搜索输入未聚焦时直接启用软键盘并等待真实 focus 确认", async () => {
    const textInputPrototype = (
      TextInput as unknown as {
        prototype: {
          blur: jest.Mock;
          focus: jest.Mock;
          isFocused: jest.Mock;
          setNativeProps: jest.Mock;
        };
      }
    ).prototype;
    const onManualInputFocusChange = jest.fn();
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART));
    const screen = await render(
      <SalesScreen
        locale="zh"
        onManualInputFocusChange={onManualInputFocusChange}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    textInputPrototype.blur.mockClear();
    textInputPrototype.focus.mockClear();
    textInputPrototype.isFocused.mockReturnValue(false);
    textInputPrototype.setNativeProps.mockClear();
    jest.useFakeTimers();
    try {
      await requestSystemSearchKeyboard(screen);
      expect(textInputPrototype.blur).not.toHaveBeenCalled();
      expect(
        screen.getByTestId("sales-search-input").props.showSoftInputOnFocus,
      ).toBe(false);

      await act(() => {
        jest.runOnlyPendingTimers();
      });
      expect(
        screen.getByTestId("sales-search-input").props.showSoftInputOnFocus,
      ).toBe(true);
      expect(textInputPrototype.focus).not.toHaveBeenCalled();
      await act(() => {
        jest.runOnlyPendingTimers();
      });
      expect(textInputPrototype.setNativeProps).toHaveBeenLastCalledWith({
        showSoftInputOnFocus: true,
      });
      expect(textInputPrototype.focus).toHaveBeenCalledTimes(1);

      // focus 尚未确认前的旧 blur 不结束请求；确认后普通 blur 才恢复 HID。
      await fireEvent(screen.getByTestId("sales-search-input"), "blur");
      expect(
        screen.getByTestId("sales-search-input").props.showSoftInputOnFocus,
      ).toBe(true);
      await fireEvent(screen.getByTestId("sales-search-input"), "focus", {
        target: 407,
      });
      await fireEvent(screen.getByTestId("sales-search-input"), "blur");
      expect(
        screen.getByTestId("sales-search-input").props.showSoftInputOnFocus,
      ).toBe(false);
      await act(() => {
        jest.runOnlyPendingTimers();
      });
      expect(onManualInputFocusChange.mock.calls).toEqual([[true], [false]]);
    } finally {
      textInputPrototype.isFocused.mockReset();
      jest.useRealTimers();
    }

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("输入不可用或组件卸载会取消尚未完成的键盘唤起", async () => {
    const textInputPrototype = (
      TextInput as unknown as {
        prototype: {
          blur: jest.Mock;
          focus: jest.Mock;
          isFocused: jest.Mock;
          setNativeProps: jest.Mock;
        };
      }
    ).prototype;
    const onManualInputFocusChange = jest.fn();
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART));
    const defaultProps = {
      locale: "zh" as const,
      onManualInputFocusChange,
      presenter: salesPresenter,
      showStatusStrip: false,
    };
    const screen = await render(<SalesScreen {...defaultProps} />);

    jest.useFakeTimers();
    try {
      await fireEvent(screen.getByTestId("sales-search-input"), "focus");
      textInputPrototype.blur.mockClear();
      textInputPrototype.focus.mockClear();
      textInputPrototype.isFocused.mockReturnValue(true);
      textInputPrototype.setNativeProps.mockClear();

      await requestSystemSearchKeyboard(screen);
      await screen.rerender(
        <SalesScreen
          {...defaultProps}
          newTransactionGate={{
            state: "force-update",
            canStartNewTransaction: false,
            canContinueRecovery: true,
          }}
        />,
      );
      await fireEvent(screen.getByTestId("sales-search-input"), "blur");
      await act(() => {
        jest.runAllTimers();
      });

      expect(screen.getByTestId("sales-search-input").props.editable).toBe(
        false,
      );
      expect(
        screen.getByTestId("sales-search-input").props.showSoftInputOnFocus,
      ).toBe(false);
      expect(textInputPrototype.setNativeProps).not.toHaveBeenCalledWith({
        showSoftInputOnFocus: true,
      });
      expect(textInputPrototype.focus).not.toHaveBeenCalled();
      expect(onManualInputFocusChange.mock.calls).toEqual([[true], [false]]);

      await screen.rerender(<SalesScreen {...defaultProps} />);
      textInputPrototype.focus.mockClear();
      textInputPrototype.isFocused.mockReturnValue(false);
      textInputPrototype.setNativeProps.mockClear();
      await requestSystemSearchKeyboard(screen);
      await screen.unmount();
      await act(() => {
        jest.runAllTimers();
      });
      expect(textInputPrototype.setNativeProps).not.toHaveBeenCalledWith({
        showSoftInputOnFocus: true,
      });
      expect(textInputPrototype.focus).not.toHaveBeenCalled();
    } finally {
      textInputPrototype.isFocused.mockReset();
      jest.useRealTimers();
    }

    salesPresenter.destroy();
  });

  it("现金收款输入占用和释放手动输入焦点", async () => {
    const onManualInputFocusChange = jest.fn();
    const salesPresenter = presenter(new ScreenCartPort(cartSnapshot()));
    const screen = await render(
      <SalesScreen
        locale="zh"
        onManualInputFocusChange={onManualInputFocusChange}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    await openLegacyCash(salesPresenter);
    const cashValue = screen.getByTestId("sales-cash-tendered");
    expect(cashValue.props.onChangeText).toBeUndefined();
    expect(cashValue.props.showSoftInputOnFocus).toBeUndefined();

    jest.useFakeTimers();
    try {
      expect(onManualInputFocusChange).toHaveBeenNthCalledWith(1, true);
      await fireEvent.press(screen.getByTestId("sales-cash-exact"));
      expect(
        screen.getByTestId("sales-cash-tendered").props.accessibilityValue,
      ).toEqual({ text: "9.95" });
      await fireEvent.press(screen.getByTestId("sales-cash-cancel"));
      await act(() => {
        jest.runOnlyPendingTimers();
      });
    } finally {
      jest.useRealTimers();
    }
    expect(onManualInputFocusChange).toHaveBeenNthCalledWith(1, true);
    expect(onManualInputFocusChange).toHaveBeenNthCalledWith(2, false);

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("右栏键盘输价与「无码商品」键不抢手动输入焦点，扫码枪照常可用", async () => {
    const onManualInputFocusChange = jest.fn();
    const addOpenItem = jest.fn(async (_unitPriceCents: number) => undefined);
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART), {
      workflow: { ...workflow(), addOpenItem },
    });
    const screen = await render(
      <SalesScreen
        locale="zh"
        onManualInputFocusChange={onManualInputFocusChange}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    await pressKeypadKeys(screen, "sales-keypad", ["3", "quick-50"]);
    await fireEvent.press(screen.getByTestId("sales-keypad-open-item"));
    await waitFor(() => expect(addOpenItem).toHaveBeenCalledWith(350));
    expect(onManualInputFocusChange).not.toHaveBeenCalled();

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("现金输入在关闭或成功卸载时释放手动输入焦点", async () => {
    const onManualInputFocusChange = jest.fn();
    const salesPresenter = presenter(new ScreenCartPort(cartSnapshot()));
    const screen = await render(
      <SalesScreen
        locale="zh"
        onManualInputFocusChange={onManualInputFocusChange}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    jest.useFakeTimers();
    try {
      await openLegacyCash(salesPresenter);
      await fireEvent.press(screen.getByTestId("sales-cash-cancel"));
      await act(() => {
        jest.runOnlyPendingTimers();
      });

      await openLegacyCash(salesPresenter);
      await pressKeypadKeys(screen, "sales-cash", [
        "1",
        "0",
        "decimal",
        "0",
        "0",
      ]);
      await fireEvent.press(screen.getByTestId("sales-cash-confirm"));
      expect(await screen.findByTestId("sales-success")).toBeTruthy();
      await act(() => {
        jest.runOnlyPendingTimers();
      });
    } finally {
      jest.useRealTimers();
    }

    expect(onManualInputFocusChange.mock.calls).toEqual([
      [true],
      [false],
      [true],
      [false],
    ]);

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("SalesScreen 卸载时释放仍占用的手动输入焦点", async () => {
    const onManualInputFocusChange = jest.fn();
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART));
    const screen = await render(
      <SalesScreen
        locale="zh"
        onManualInputFocusChange={onManualInputFocusChange}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    await fireEvent(screen.getByTestId("sales-search-input"), "focus");
    await screen.unmount();
    expect(onManualInputFocusChange.mock.calls).toEqual([[true], [false]]);

    salesPresenter.destroy();
  });

  it("购物车非空时只显示统一支付入口，离线仍可进入支付页", async () => {
    const amountCents = 997;
    const onOpenPayment = jest.fn();
    usePosShellStore.getState().setConnectivity("online");
    const salesPresenter = presenter(
      new ScreenCartPort(cartSnapshot(amountCents)),
    );
    const screen = await render(
      <SalesScreen
        locale="zh"
        onOpenPayment={onOpenPayment}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    const paymentButton = screen.getByTestId("sales-open-payment");
    expect(paymentButton.props.accessibilityState).toMatchObject({
      disabled: false,
    });
    expect(paymentButton.props.accessibilityLabel).toBe(
      `跳转支付 · ${formatAud(amountCents, "zh")}`,
    );
    expect(
      StyleSheet.flatten(paymentButton.props.style).minHeight,
    ).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET);
    expect(screen.queryByTestId("sales-cash-checkout")).toBeNull();
    expect(screen.queryByTestId("sales-online-checkout")).toBeNull();
    await fireEvent.press(paymentButton);
    expect(onOpenPayment).toHaveBeenCalledTimes(1);
    expect(onOpenPayment).toHaveBeenLastCalledWith(
      expect.objectContaining({
        revision: 1,
        actualAmount: { currency: "AUD", cents: amountCents },
      }),
    );

    await act(async () => {
      salesPresenter.releasePreparedCheckout();
      usePosShellStore.getState().setConnectivity("offline");
      await Promise.resolve();
    });
    expect(
      screen.getByTestId("sales-open-payment").props.accessibilityState,
    ).toMatchObject({ disabled: false });
    await fireEvent.press(screen.getByTestId("sales-open-payment"));
    expect(onOpenPayment).toHaveBeenCalledTimes(2);

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("商品目录后台更新时提示扫码可能稍慢，核验提示出现时让位", async () => {
    usePosShellStore.getState().setConnectivity("online");
    // 结账核验一直挂起：只验证提示互斥，不推进到付款。
    const settlement = new Promise<Readonly<{ timedOut: boolean }>>(
      () => undefined,
    );
    let pendingCount = 0;
    const pendingListeners = new Set<() => void>();
    const salesPresenter = presenter(new ScreenCartPort(cartSnapshot()), {
      workflow: {
        ...workflow(),
        getPendingCatalogWorkCount: () => pendingCount,
        subscribePendingCatalogWork(listener) {
          pendingListeners.add(listener);
          return () => pendingListeners.delete(listener);
        },
        settlePendingCatalogWork: () => settlement,
      },
    });
    const onOpenPayment = jest.fn();
    const screen = await render(
      <SalesScreen
        catalogUpdating
        locale="zh"
        onOpenPayment={onOpenPayment}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    expect(screen.getByTestId("sales-catalog-updating").props.children).toBe(
      "商品目录更新中，扫码可能稍慢",
    );

    await screen.rerender(
      <SalesScreen
        catalogUpdating={false}
        locale="zh"
        onOpenPayment={onOpenPayment}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );
    expect(screen.queryByTestId("sales-catalog-updating")).toBeNull();

    await screen.rerender(
      <SalesScreen
        catalogUpdating
        locale="zh"
        onOpenPayment={onOpenPayment}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );
    await act(async () => {
      pendingCount = 1;
      pendingListeners.forEach((listener) => listener());
      await Promise.resolve();
    });
    await fireEvent.press(screen.getByTestId("sales-open-payment"));
    await act(async () => {
      await Promise.resolve();
    });

    // 核验是本枪的即时反馈，占用同一位置时优先显示。
    expect(screen.getByTestId("sales-catalog-verifying")).toBeTruthy();
    expect(screen.queryByTestId("sales-catalog-updating")).toBeNull();
    expect(onOpenPayment).not.toHaveBeenCalled();

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("目录核验使用轻量状态提示，结账等待时禁止扫码和重复结账", async () => {
    usePosShellStore.getState().setConnectivity("online");
    let resolveSettlement:
      ((result: Readonly<{ timedOut: boolean }>) => void) | undefined;
    const settlement = new Promise<Readonly<{ timedOut: boolean }>>(
      (resolve) => {
        resolveSettlement = resolve;
      },
    );
    let pendingCount = 1;
    const pendingListeners = new Set<() => void>();
    const salesPresenter = presenter(new ScreenCartPort(cartSnapshot()), {
      workflow: {
        ...workflow(),
        getPendingCatalogWorkCount: () => pendingCount,
        subscribePendingCatalogWork(listener) {
          pendingListeners.add(listener);
          return () => pendingListeners.delete(listener);
        },
        settlePendingCatalogWork: () => settlement,
      },
    });
    const onOpenPayment = jest.fn();
    const screen = await render(
      <SalesScreen
        locale="zh"
        onOpenPayment={onOpenPayment}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    // 后台核验刚开始：在延迟期内不显示，免得每扫一枪都闪。
    expect(screen.queryByTestId("sales-catalog-verifying")).toBeNull();
    await fireEvent.press(screen.getByTestId("sales-open-payment"));
    await act(async () => {
      await Promise.resolve();
    });

    expect(salesPresenter.getState().phase).toBe("verifying-checkout");
    // 点了结账在等结果：立即显示。
    expect(screen.getByTestId("sales-catalog-verifying").props.children).toBe(
      "正在核验商品…",
    );
    expect(screen.getByTestId("sales-search-input").props.editable).toBe(false);
    expect(
      screen.getByTestId("sales-open-payment").props.accessibilityState,
    ).toMatchObject({ disabled: true });
    for (const testID of [
      "sales-line-line-1-decrease",
      "sales-line-line-1-increase",
      "sales-line-line-1-remove",
      "sales-keypad-key-1",
      "sales-keypad-open-item",
      "sales-discount-1000",
      "sales-clear-cart",
      "sales-hold",
    ]) {
      expect(
        screen.getByTestId(testID, { includeHiddenElements: true }).props
          .accessibilityState,
      ).toMatchObject({ disabled: true });
    }
    expect(screen.queryByTestId("sales-cash-modal")).toBeNull();

    await act(async () => {
      pendingCount = 0;
      pendingListeners.forEach((listener) => listener());
      resolveSettlement?.({ timedOut: false });
      await settlement;
    });
    expect(onOpenPayment).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("sales-cash-modal")).toBeNull();

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("扫码后台核验提示延迟 300ms 出现、至少停留 500ms，且放在固定高度的搜索框里不推动右栏布局", async () => {
    usePosShellStore.getState().setConnectivity("online");
    let pendingCount = 0;
    const pendingListeners = new Set<() => void>();
    const setPending = async (count: number) => {
      await act(async () => {
        pendingCount = count;
        pendingListeners.forEach((listener) => listener());
      });
    };
    const advance = async (ms: number) => {
      await act(async () => {
        jest.advanceTimersByTime(ms);
      });
    };
    const salesPresenter = presenter(new ScreenCartPort(cartSnapshot()), {
      workflow: {
        ...workflow(),
        getPendingCatalogWorkCount: () => pendingCount,
        subscribePendingCatalogWork(listener) {
          pendingListeners.add(listener);
          return () => pendingListeners.delete(listener);
        },
      },
    });
    setWindowSize(1194, 834);
    jest.useFakeTimers();
    try {
      const screen = await render(
        <SalesScreen
          locale="zh"
          presenter={salesPresenter}
          showStatusStrip={false}
        />,
      );

      // 提示挂在搜索框里（固定高度的搜索行），而不是右栏里单独一行：出现 / 消失都不会改变下面各行的位置。
      const header = screen.getByTestId("sales-search-box");
      expect(
        StyleSheet.flatten(
          screen.getByTestId("sales-search-input-row").props.style,
        ),
      ).toMatchObject({ height: 52 });

      // 1. 很快结束的核验（< 300ms）：从头到尾都不显示。
      await setPending(1);
      await advance(200);
      expect(screen.queryByTestId("sales-catalog-verifying")).toBeNull();
      await setPending(0);
      await advance(1_000);
      expect(screen.queryByTestId("sales-catalog-verifying")).toBeNull();

      // 2. 超过 300ms 才显示，且就在标题行里。
      await setPending(1);
      await advance(299);
      expect(screen.queryByTestId("sales-catalog-verifying")).toBeNull();
      await advance(1);
      expect(
        within(header).getByTestId("sales-catalog-verifying-indicator"),
      ).toBeTruthy();
      expect(screen.getByTestId("sales-catalog-verifying").props.children).toBe(
        "正在核验商品…",
      );

      // 3. 显示 100ms 后核验结束：补足 500ms 再消失。
      await advance(100);
      await setPending(0);
      await advance(399);
      expect(screen.getByTestId("sales-catalog-verifying")).toBeTruthy();
      await advance(1);
      expect(screen.queryByTestId("sales-catalog-verifying")).toBeNull();

      // 4. 隐藏倒计时期间又扫了一枪：继续显示，不先灭再亮。
      await setPending(1);
      await advance(300);
      expect(screen.getByTestId("sales-catalog-verifying")).toBeTruthy();
      await advance(500);
      await setPending(0);
      await setPending(1);
      await advance(1_000);
      expect(screen.getByTestId("sales-catalog-verifying")).toBeTruthy();
      await setPending(0);
      expect(screen.queryByTestId("sales-catalog-verifying")).toBeNull();

      salesPresenter.destroy();
      await screen.unmount();
    } finally {
      jest.useRealTimers();
    }
  });

  it("购物车行默认隐藏删除操作，左滑后才可删除", async () => {
    const cart = new ScreenCartPort(cartSnapshot());
    const salesPresenter = presenter(cart);
    const screen = await render(
      <SalesScreen
        locale="en"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    await fireEvent.press(screen.getByTestId("sales-line-line-1-increase"));
    expect(salesPresenter.getState().cart.lines[0]?.quantity).toBe("2");

    // 点商品行 = 选中；底部快捷折扣默认作用于选中行。
    await fireEvent.press(screen.getByTestId("sales-line-line-1"));
    expect(screen.queryByTestId("sales-line-edit-modal")).toBeNull();
    await fireEvent.press(screen.getByTestId("sales-discount-1000"));
    expect(cart.discounts).toEqual([{ lineId: "line-1", basisPoints: 1_000 }]);

    expect(
      descendantTestIds(screen.getByTestId("sales-line-line-1-controls")),
    ).not.toContain("sales-line-line-1-remove");
    expect(
      screen.getByTestId("sales-line-line-1-remove-action", {
        includeHiddenElements: true,
      }).props.accessibilityElementsHidden,
    ).toBe(true);

    const swipeSurface = screen.getByTestId("sales-line-line-1-swipe-surface");
    // 手势壳铺满整行：向左滑开后空出的区域里是「删除」按钮，壳自己不能接触摸，
    // 否则真机上点「删除」会被壳截走（只在子视图 / 滑动面上触发手势）。
    expect(swipeSurface.props.pointerEvents).toBe("box-none");
    const startEvent = cartLinePanEvent(240, 240, 1);
    const activationEvent = cartLinePanEvent(240, 220, 20);
    const dragEvent = cartLinePanEvent(220, 100, 80);
    await act(async () => {
      swipeSurface.props.onStartShouldSetResponderCapture(startEvent);
      expect(
        swipeSurface.props.onMoveShouldSetResponderCapture(activationEvent),
      ).toBe(true);
      swipeSurface.props.onResponderGrant(activationEvent);
      swipeSurface.props.onResponderMove(dragEvent);
      swipeSurface.props.onResponderRelease(dragEvent);
    });
    expect(
      screen.getByTestId("sales-line-line-1-remove-action").props
        .accessibilityElementsHidden,
    ).toBe(false);

    await fireEvent.press(screen.getByTestId("sales-line-line-1-remove"));
    expect(salesPresenter.getState().cart.lines).toHaveLength(0);

    salesPresenter.destroy();
    await screen.unmount();

    for (const rejectedEvent of [
      cartLinePanEvent(240, 265, 20),
      cartLinePanEvent(240, 236, 20, 100, 140),
    ]) {
      const rejectionPresenter = presenter(new ScreenCartPort(cartSnapshot()));
      const rejectionScreen = await render(
        <SalesScreen
          locale="en"
          presenter={rejectionPresenter}
          showStatusStrip={false}
        />,
      );
      expect(
        rejectionScreen.getByTestId("sales-line-line-1-swipe-surface").props
          .onMoveShouldSetResponderCapture(rejectedEvent),
      ).toBe(false);
      rejectionPresenter.destroy();
      await rejectionScreen.unmount();
    }

    const disabledPresenter = presenter(new ScreenCartPort(cartSnapshot()), {
      capabilities: { ...ALL_CAPABILITIES, cartEditing: false },
    });
    const disabledScreen = await render(
      <SalesScreen
        locale="en"
        presenter={disabledPresenter}
        showStatusStrip={false}
      />,
    );
    expect(
      disabledScreen.getByTestId("sales-line-line-1-swipe-surface").props
        .onMoveShouldSetResponderCapture(activationEvent),
    ).toBe(false);
    expect(
      disabledScreen.getByTestId("sales-line-line-1-remove-action", {
        includeHiddenElements: true,
      }).props.accessibilityElementsHidden,
    ).toBe(true);
    disabledPresenter.destroy();
    await disabledScreen.unmount();
  });

  it("两栏右栏不再滚动：键盘吃掉剩余高度，行高 = 剩余高度 ÷ 5（10.2 寸约 71 pt、高窗口约 112 pt）", async () => {
    // 宽度 ≥ 1150 的 iPad 横屏都走三栏，两栏只剩更窄的窗口（10.2 寸 iPad、mini、分屏 / 台前调度窗口）。
    for (const [windowWidth, windowHeight, keypadHeight, expected] of [
      // 10.2 寸：右栏约 714 高，固定行（搜索 52 + 交易功能 58 + 提示条 40 + 输入 56 + 快捷折扣 85 + 5 个间距 8）之外约 383 给键盘。
      [1080, 810, 383, 71],
      // 13 寸台前调度里的窄窗口（高 ≥ 960 用大屏档）：固定行（56 + 64 + 40 + 64 + 89 + 5 × 10）之外约 585 给键盘。
      [1100, 1000, 585, 112],
    ] as const) {
      setWindowSize(windowWidth, windowHeight);
      const salesPresenter = presenter(new ScreenCartPort(cartSnapshot()));
      const screen = await render(
        <SalesScreen
          locale="zh"
          presenter={salesPresenter}
          showStatusStrip={false}
        />,
      );

      const pane = screen.getByTestId("sales-function-pane");
      expect(screen.queryByTestId("sales-function-scroll")).toBeNull();
      // 右栏里除搜索行自带的不滚动键盘感知容器外，没有任何 ScrollView。
      const paneTestIds = descendantTestIds(pane);
      const scrollViews = findRenderedNodesByType(
        screen.toJSON(),
        "RCTScrollView",
      ).filter((props) => paneTestIds.includes(props.testID as string));
      expect(scrollViews.map((props) => props.testID)).toEqual([
        "sales-search-keyboard-host",
      ]);
      expect(scrollViews[0]!.scrollEnabled).toBe(false);

      const large = windowHeight >= 1000;
      expect(flattenedStyle(pane).gap).toBe(large ? 10 : 8);
      expect(
        flattenedStyle(screen.getByTestId("sales-transaction-functions"))
          .height,
      ).toBe(large ? 64 : 58);
      expect(
        flattenedStyle(screen.getByTestId("sales-line-target")).height,
      ).toBe(40);
      expect(
        flattenedStyle(screen.getByTestId("sales-keypad-buffer")).height,
      ).toBe(large ? 64 : 56);
      const keypad = screen.getByTestId("sales-keypad");
      expect(flattenedStyle(keypad).flex).toBe(1);

      // 量出键盘区高度之前各行按 flex 均分；量出后每行 = (高度 − 4 × 6) ÷ 5。
      expect(
        flattenedStyle(screen.getByTestId("sales-keypad-row-1")).flex,
      ).toBe(1);
      await fireEvent(keypad, "layout", {
        nativeEvent: {
          layout: { height: keypadHeight, width: 404, x: 0, y: 0 },
        },
      });
      for (const row of [1, 2, 3, 4, 5]) {
        expect(
          flattenedStyle(screen.getByTestId(`sales-keypad-row-${row}`)).height,
        ).toBe(expected);
      }
      // 量出宽度后显式给宽：数字列 = (404 − 104 − 3 × 6) ÷ 3 = 94；
      // 「无码商品」= 第 3 列 + 间距 + 动作列 = 404 − 2 × 94 − 2 × 6 = 204。
      // 用 width + flexBasis "auto"：数字形式的 flexBasis 在真机上会被键的 flexBasis 0 吃掉。
      expect(
        flattenedStyle(screen.getByTestId("sales-keypad-quantity")),
      ).toMatchObject({ flexBasis: 104, flexGrow: 0 });
      for (const key of ["key-1", "key-2", "key-3", "key-quick-50", "key-quick-99"]) {
        expect(
          flattenedStyle(screen.getByTestId(`sales-keypad-${key}`)),
        ).toMatchObject({ flexBasis: "auto", flexGrow: 0, width: 94 });
      }
      expect(
        flattenedStyle(screen.getByTestId("sales-keypad-open-item")),
      ).toMatchObject({ flexBasis: "auto", flexGrow: 0, width: 204 });
      // 第 1 行与第 5 行总宽都正好等于键盘宽：最后一行和上面几列严格对齐。
      expect(94 * 3 + 104 + 6 * 3).toBe(404);
      expect(94 * 2 + 204 + 6 * 2).toBe(404);

      salesPresenter.destroy();
      await screen.unmount();
    }
  });

  it("iPad 三栏键盘：中栏按档位定宽，数字列与「无码商品」按量出的宽度对齐（Air 340 / 13 寸 372）", async () => {
    for (const [
      windowWidth,
      windowHeight,
      paneWidth,
      keypadHeight,
      rowHeight,
      digitWidth,
      openItemWidth,
    ] of [
      // Air / 10 代：中栏约 700 高 − 提示条 40 − 输入 56 − 两行快捷折扣（标题 26 + 2 × 52 + 2 × 7）144 − 3 个间距 8 ≈ 436 给键盘；
      // 数字列 = (340 − 104 − 3 × 6) ÷ 3 = 72，「无码商品」= 340 − 2 × 72 − 2 × 6 = 184。
      [1180, 820, 340, 436, 82, 72, 184],
      // 13 寸：中栏约 904 高 − 40 − 64 − 两行快捷折扣（26 + 2 × 56 + 2 × 7）152 − 3 × 10 ≈ 618；
      // 数字列 = (372 − 122) ÷ 3 = 83，「无码商品」= 372 − 166 − 12 = 194。
      [1366, 1024, 372, 618, 118, 83, 194],
    ] as const) {
      setWindowSize(windowWidth, windowHeight);
      const salesPresenter = presenter(new ScreenCartPort(cartSnapshot()));
      const screen = await render(
        <SalesScreen
          locale="zh"
          presenter={salesPresenter}
          showStatusStrip={false}
        />,
      );

      const pane = screen.getByTestId("sales-function-pane");
      expect(flattenedStyle(pane).flexBasis).toBe(paneWidth);
      // 三栏的中栏没有搜索行与交易功能行（分别挪到购物车上方和最右栏）。
      expect(descendantTestIds(pane)).not.toContain("sales-search-input-row");
      expect(descendantTestIds(pane)).not.toContain("sales-transaction-functions");

      const keypad = screen.getByTestId("sales-keypad");
      await fireEvent(keypad, "layout", {
        nativeEvent: {
          layout: { height: keypadHeight, width: paneWidth, x: 0, y: 0 },
        },
      });
      for (const row of [1, 2, 3, 4, 5]) {
        expect(
          flattenedStyle(screen.getByTestId(`sales-keypad-row-${row}`)).height,
        ).toBe(rowHeight);
      }
      for (const key of ["key-1", "key-2", "key-3", "key-quick-50", "key-quick-99"]) {
        expect(
          flattenedStyle(screen.getByTestId(`sales-keypad-${key}`)),
        ).toMatchObject({ width: digitWidth });
      }
      expect(
        flattenedStyle(screen.getByTestId("sales-keypad-open-item")),
      ).toMatchObject({ width: openItemWidth });
      // 第 1 行与第 5 行总宽都正好等于中栏宽。
      expect(digitWidth * 3 + 104 + 6 * 3).toBeLessThanOrEqual(paneWidth);
      expect(digitWidth * 2 + openItemWidth + 6 * 2).toBe(paneWidth);

      salesPresenter.destroy();
      await screen.unmount();
    }
  });

  it("iPad 窄功能键：英文最多两行（Reprint receipt 这类放得下），中文一行", async () => {
    for (const [width, height] of [
      [1180, 820],
      [1366, 1024],
    ] as const) {
      setWindowSize(width, height);
      const salesPresenter = presenter(new ScreenCartPort(cartSnapshot()));
      const screen = await render(
        <SalesScreen
          locale="en"
          onReprintReceipt={jest.fn(async () => ({ kind: "completed" as const }))}
          presenter={salesPresenter}
          showStatusStrip={false}
        />,
      );
      const label = within(
        screen.getByTestId("sales-reprint-receipt"),
      ).getByText("Reprint receipt");
      expect(label.props.numberOfLines).toBe(2);
      expect(flattenedStyle(label).fontSize).toBe(13);
      salesPresenter.destroy();
      await screen.unmount();
    }
  });

  it("点在加减区的空白处（按钮之间、数量上、按钮旁）不会当成点整行，点商品信息区才会选中", async () => {
    const cart = new ScreenCartPort(cartSnapshot(995));
    const salesPresenter = presenter(cart);
    const selectLine = jest.spyOn(salesPresenter, "selectLine");
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    // 加减区整体接住点击：点到这一列的任何非按钮位置都不应冒泡成「点整行」。
    const controls = screen.getByTestId("sales-line-line-1-controls");
    await fireEvent.press(controls);
    // 数量数字没有自己的点击处理，按 RN 的冒泡规则落到加减区，同样被吞掉。
    await fireEvent.press(within(controls).getByLabelText("数量: 1"));
    // 加减按钮本身照常工作。
    await fireEvent.press(screen.getByTestId("sales-line-line-1-increase"));
    expect(salesPresenter.getState().cart.lines[0]?.quantity).toBe("2");
    expect(selectLine).not.toHaveBeenCalled();

    // 点商品信息区（行本身）= 选中这一行。
    await fireEvent.press(screen.getByTestId("sales-line-line-1-identifiers"));
    expect(selectLine).toHaveBeenCalledWith("line-1");
    expect(screen.queryByTestId("sales-line-edit-modal")).toBeNull();

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("选中行提示条写清第几行、商品名、数量和单价，删除可用；没有选中行时数量 / 单价 / 单行折扣置灰", async () => {
    const cart = new ScreenCartPort(cartSnapshot(995));
    const salesPresenter = presenter(cart);
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );
    const disabled = (testID: string) =>
      screen.getByTestId(testID).props.accessibilityState.disabled;

    // 行上只留 −/＋，不再有单独的「编辑」「折扣」按钮
    expect(screen.queryByTestId("sales-line-line-1-edit")).toBeNull();
    expect(screen.queryByTestId("sales-line-line-1-discount")).toBeNull();
    expect(
      descendantTestIds(screen.getByTestId("sales-line-line-1-controls")),
    ).toEqual([
      "sales-line-line-1-controls",
      "sales-line-line-1-decrease",
      "sales-line-line-1-increase",
    ]);
    // 旧的模式切换行、取值框、取消 / 确认都去掉了。
    for (const testID of [
      "sales-line-editor",
      "sales-line-edit-quantity",
      "sales-line-edit-price",
      "sales-line-edit-value",
      "sales-line-edit-cancel",
      "sales-line-edit-confirm",
    ]) {
      expect(screen.queryByTestId(testID)).toBeNull();
    }

    await fireEvent.press(screen.getByTestId("sales-line-line-1"));
    expect(screen.queryByTestId("sales-line-edit-modal")).toBeNull();
    const target = screen.getByTestId("sales-line-target");
    expect(within(target).getByText("第 1 行")).toBeTruthy();
    expect(screen.getByTestId("sales-line-target-text").props.children).toBe(
      "Fresh milk · ×1 · $9.95",
    );
    expect(
      screen.getByTestId("sales-quick-discount-target").props.children,
    ).toBe(" · 第 1 行");
    // 缓冲区为空时动作键都置灰；输入后对选中行可用。
    for (const testID of [
      "sales-keypad-quantity",
      "sales-keypad-price",
      "sales-keypad-discount-amount",
      "sales-keypad-discount-percent",
      "sales-keypad-open-item",
    ]) {
      expect(disabled(testID)).toBe(true);
    }
    await pressKeypadKeys(screen, "sales-keypad", ["2"]);
    for (const testID of [
      "sales-keypad-quantity",
      "sales-keypad-price",
      "sales-keypad-discount-amount",
      "sales-keypad-discount-percent",
      "sales-keypad-open-item",
    ]) {
      expect(disabled(testID)).toBe(false);
    }

    await fireEvent.press(screen.getByTestId("sales-line-edit-remove"));
    await waitFor(() =>
      expect(salesPresenter.getState().cart.lines).toHaveLength(0),
    );
    // 没有选中行：提示条变灰色提示；数量 / 单价 / 单行折扣置灰，「无码商品」仍可用。
    expect(screen.getByTestId("sales-line-target-text").props.children).toBe(
      "点购物车某一行进行修改",
    );
    expect(screen.queryByTestId("sales-line-edit-remove")).toBeNull();
    expect(
      screen.getByTestId("sales-quick-discount-target").props.children,
    ).toBe(" · 未选商品");
    expect(
      screen.getByTestId("sales-keypad-buffer").props.accessibilityValue,
    ).toEqual({ text: "2" });
    expect(disabled("sales-keypad-quantity")).toBe(true);
    expect(disabled("sales-keypad-price")).toBe(true);
    expect(disabled("sales-keypad-discount-amount")).toBe(true);
    expect(disabled("sales-keypad-discount-percent")).toBe(true);
    expect(disabled("sales-keypad-open-item")).toBe(false);
    expect(disabled("sales-discount-1000")).toBe(true);
    await fireEvent.press(screen.getByTestId("sales-keypad-quantity"));
    expect(cart.edits).toEqual([]);

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("快捷折扣默认作用于选中行；打开「整单」开关后同一排键改为整单，用过一次自动回到单行", async () => {
    const cart = new ScreenCartPort(cartSnapshot(2_000));
    const salesPresenter = presenter(cart);
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    const target = () =>
      screen.getByTestId("sales-quick-discount-target").props.children;
    const toggle = () =>
      screen.getByTestId("sales-quick-discount-order-toggle");
    const selected = (basisPoints: number) =>
      screen.getByTestId(`sales-discount-${basisPoints}`).props
        .accessibilityState.selected;

    // 单行模式：小字预览按选中行金额算。
    expect(target()).toBe(" · 第 1 行");
    expect(screen.getByText("整单")).toBeTruthy();
    expect(
      within(screen.getByTestId("sales-discount-2000")).getByText("−$4.00"),
    ).toBeTruthy();
    await fireEvent.press(screen.getByTestId("sales-discount-2000"));
    expect(cart.discounts).toEqual([{ lineId: "line-1", basisPoints: 2_000 }]);
    await waitFor(() => expect(selected(2_000)).toBe(true));

    // 打开「整单」开关：作用对象变整单，单行刚打的那一档不再高亮。
    await fireEvent(toggle(), "valueChange", true);
    expect(target()).toBe(" · 整单");
    expect(screen.getByTestId("sales-line-target-text").props.children).toBe(
      "整单（1 件）· 折扣键作用于整单",
    );
    expect(selected(2_000)).toBe(false);
    await fireEvent.press(screen.getByTestId("sales-discount-3000"));
    await waitFor(() =>
      expect(cart.edits).toContainEqual({
        operation: "order-discount-quick",
        value: 3_000,
      }),
    );
    // 一次性：整单折扣打完开关回到单行。
    await waitFor(() => expect(toggle().props.value).toBe(false));
    expect(target()).toBe(" · 第 1 行");
    expect(selected(3_000)).toBe(false);

    // 整单「无」= 把整单折扣设回 0%，同样用完即回到单行。
    await fireEvent(toggle(), "valueChange", true);
    await fireEvent.press(screen.getByTestId("sales-discount-0"));
    await waitFor(() =>
      expect(cart.edits).toContainEqual({
        operation: "order-discount-percent",
        value: 0,
      }),
    );
    await waitFor(() => expect(toggle().props.value).toBe(false));
    expect(cart.discounts).toHaveLength(1);

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("数量 / 单价键作用于选中行、成功后清空缓冲；失败保留缓冲并显示错误；全程不暂停扫码枪", async () => {
    const cart = new ScreenCartPort(cartSnapshot(995));
    const salesPresenter = presenter(cart);
    const onManualInputFocusChange = jest.fn();
    const screen = await render(
      <SalesScreen
        locale="zh"
        onManualInputFocusChange={onManualInputFocusChange}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );
    const buffer = () =>
      screen.getByTestId("sales-keypad-buffer").props.accessibilityValue;

    await fireEvent.press(screen.getByTestId("sales-line-line-1"));
    await pressKeypadKeys(screen, "sales-keypad", ["3"]);
    await fireEvent.press(screen.getByTestId("sales-keypad-quantity"));
    await waitFor(() =>
      expect(cart.edits).toEqual([
        { operation: "line-quantity", lineId: "line-1", value: 3 },
      ]),
    );
    await waitFor(() => expect(buffer()).toEqual({ text: "0" }));

    await pressKeypadKeys(screen, "sales-keypad", ["8", "quick-50"]);
    await fireEvent.press(screen.getByTestId("sales-keypad-price"));
    await waitFor(() =>
      expect(cart.edits).toContainEqual({
        operation: "line-price",
        lineId: "line-1",
        value: 850,
      }),
    );
    await waitFor(() => expect(buffer()).toEqual({ text: "0" }));

    // 数量不是正整数：presenter 拒绝并提示，缓冲区保留以便改正。
    await pressKeypadKeys(screen, "sales-keypad", ["1", "decimal", "5"]);
    await fireEvent.press(screen.getByTestId("sales-keypad-quantity"));
    expect(await screen.findByText("请输入正整数数量。")).toBeTruthy();
    expect(buffer()).toEqual({ text: "1.5" });
    expect(cart.edits).toHaveLength(2);

    // 单价允许改成 0 元（对齐 WPF）：只有输入为空时置灰。
    await pressKeypadKeys(screen, "sales-keypad", ["clear"]);
    expect(
      screen.getByTestId("sales-keypad-price").props.accessibilityState,
    ).toMatchObject({ disabled: true });
    await pressKeypadKeys(screen, "sales-keypad", ["0"]);
    await fireEvent.press(screen.getByTestId("sales-keypad-price"));
    await waitFor(() =>
      expect(cart.edits).toContainEqual({
        operation: "line-price",
        lineId: "line-1",
        value: 0,
      }),
    );

    // 没有输入框、不抢焦点：扫码枪（HID）全程照常可用。
    expect(onManualInputFocusChange).not.toHaveBeenCalledWith(true);

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("折扣 $ / % 在单行模式下作用于选中行；百分比超过 100 时提示且保留输入", async () => {
    const cart = new ScreenCartPort(cartSnapshot(2_000));
    const salesPresenter = presenter(cart);
    const screen = await render(
      <SalesScreen
        locale="en"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    await fireEvent.press(screen.getByTestId("sales-line-line-1"));
    expect(
      screen.getByTestId("sales-keypad-discount-amount").props
        .accessibilityLabel,
    ).toBe("Disc $ · Line");
    await pressKeypadKeys(screen, "sales-keypad", ["1", "decimal", "2", "5"]);
    await fireEvent.press(screen.getByTestId("sales-keypad-discount-amount"));
    await waitFor(() =>
      expect(cart.edits).toEqual([
        { operation: "line-discount-amount", lineId: "line-1", value: 125 },
      ]),
    );

    await pressKeypadKeys(screen, "sales-keypad", ["1", "2", "decimal", "5"]);
    await fireEvent.press(screen.getByTestId("sales-keypad-discount-percent"));
    await waitFor(() =>
      expect(cart.edits).toContainEqual({
        operation: "line-discount-percent",
        lineId: "line-1",
        value: 1_250,
      }),
    );

    await pressKeypadKeys(screen, "sales-keypad", ["1", "5", "0"]);
    await fireEvent.press(screen.getByTestId("sales-keypad-discount-percent"));
    expect(
      await screen.findByText(
        "Enter a valid discount amount or a percent from 0 to 100.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByTestId("sales-keypad-buffer").props.accessibilityValue,
    ).toEqual({ text: "150" });
    expect(cart.edits).toHaveLength(2);

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("「整单」开关下折扣 $ / % 走整单折扣方法，用后开关自动回到单行；清空购物车仍要求确认", async () => {
    const cart = new ScreenCartPort(cartSnapshot(2_000));
    const salesPresenter = presenter(cart);
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );
    const toggle = () =>
      screen.getByTestId("sales-quick-discount-order-toggle");

    // 原来的「整单折扣」按钮与弹窗都没有了。
    expect(screen.queryByTestId("sales-order-discount")).toBeNull();
    expect(screen.queryByTestId("sales-order-discount-modal")).toBeNull();

    await fireEvent(toggle(), "valueChange", true);
    const amountKey = screen.getByTestId("sales-keypad-discount-amount");
    expect(within(amountKey).getByText("整单")).toBeTruthy();
    expect(flattenedStyle(amountKey)).toMatchObject({
      backgroundColor: posColors.accentSoft,
      borderColor: posColors.accent,
    });
    await pressKeypadKeys(screen, "sales-keypad", ["3"]);
    await fireEvent.press(amountKey);
    await waitFor(() =>
      expect(cart.edits).toEqual([
        { operation: "order-discount-amount", value: 300 },
      ]),
    );
    await waitFor(() => expect(toggle().props.value).toBe(false));
    expect(
      within(screen.getByTestId("sales-keypad-discount-amount")).getByText(
        "单行",
      ),
    ).toBeTruthy();
    expect(
      screen.getByTestId("sales-keypad-buffer").props.accessibilityValue,
    ).toEqual({ text: "0" });

    await fireEvent(toggle(), "valueChange", true);
    await pressKeypadKeys(screen, "sales-keypad", ["1", "2", "decimal", "5"]);
    await fireEvent.press(screen.getByTestId("sales-keypad-discount-percent"));
    await waitFor(() =>
      expect(cart.edits).toContainEqual({
        operation: "order-discount-percent",
        value: 1_250,
      }),
    );
    await waitFor(() => expect(toggle().props.value).toBe(false));
    // 整单折扣不碰单行方法。
    expect(
      cart.edits.filter((edit) => edit.operation.startsWith("line-")),
    ).toEqual([]);

    await fireEvent.press(screen.getByTestId("sales-clear-cart"));
    expect(screen.getByTestId("sales-clear-cart-modal")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("sales-clear-cart-cancel"));
    expect(cart.edits).toHaveLength(2);
    await fireEvent.press(screen.getByTestId("sales-clear-cart"));
    await fireEvent.press(screen.getByTestId("sales-clear-cart-confirm"));
    expect(cart.edits).toEqual([
      { operation: "order-discount-amount", value: 300 },
      { operation: "order-discount-percent", value: 1_250 },
      { operation: "clear-cart" },
    ]);

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("「无码商品」键用缓冲价加入：输入为空或 0 时置灰，有输入时显示金额，成功后清空缓冲", async () => {
    const cart = new ScreenCartPort(cartSnapshot(2_000));
    const addOpenItem = jest.fn(async (_unitPriceCents: number) => undefined);
    const salesPresenter = presenter(cart, {
      workflow: {
        ...workflow(),
        addOpenItem,
      },
    });
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );
    const openItemKey = () => screen.getByTestId("sales-keypad-open-item");

    expect(within(openItemKey()).getByText("无码商品")).toBeTruthy();
    expect(openItemKey().props.accessibilityState).toMatchObject({
      disabled: true,
    });
    expect(flattenedStyle(openItemKey())).toMatchObject({
      backgroundColor: posColors.yellowSoft,
    });
    await pressKeypadKeys(screen, "sales-keypad", ["0"]);
    expect(openItemKey().props.accessibilityState).toMatchObject({
      disabled: true,
    });
    await fireEvent.press(openItemKey());
    expect(addOpenItem).not.toHaveBeenCalled();

    await pressKeypadKeys(screen, "sales-keypad", ["clear", "3", "quick-50"]);
    expect(openItemKey().props.accessibilityState).toMatchObject({
      disabled: false,
    });
    expect(within(openItemKey()).getByText("$3.50")).toBeTruthy();
    // 金额另起一行（上下两行布局），长金额不会把按钮撑出去。
    expect(flattenedStyle(openItemKey())).toMatchObject({
      flexDirection: "column",
    });
    expect(
      screen.getByTestId("sales-keypad-open-item-trailing"),
    ).toHaveTextContent("$3.50");
    expect(
      flattenedStyle(screen.getByTestId("sales-keypad-open-item-trailing")),
    ).toMatchObject({ flexShrink: 1 });
    await fireEvent.press(openItemKey());
    await waitFor(() => expect(addOpenItem).toHaveBeenCalledWith(350));
    await waitFor(() =>
      expect(
        screen.getByTestId("sales-keypad-buffer").props.accessibilityValue,
      ).toEqual({ text: "0" }),
    );
    expect(openItemKey().props.accessibilityState).toMatchObject({
      disabled: true,
    });
    // 不再弹无码商品输价窗。
    expect(screen.queryByTestId("sales-open-item-modal")).toBeNull();

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("无码商品遇到终端取单恢复锁时在提示条引导前往挂单管理", async () => {
    const recoveryError = Object.assign(
      new Error("Terminal recall recovery must be resolved before editing the cart."),
      { code: "ACTIVE_PRICING_CART_TERMINAL_RECOVERY_REQUIRED" },
    );
    const cart = new ScreenCartPort(cartSnapshot(2_000));
    const salesPresenter = presenter(cart, {
      workflow: {
        ...workflow(),
        async addOpenItem() {
          throw recoveryError;
        },
      },
    });
    const onOpenHeldOrders = jest.fn();
    const screen = await render(
      <SalesScreen
        locale="zh"
        onOpenHeldOrders={onOpenHeldOrders}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    await pressKeypadKeys(screen, "sales-keypad", ["1"]);
    await fireEvent.press(screen.getByTestId("sales-keypad-open-item"));

    expect(
      await screen.findByText(
        "此终端仍有一笔取单恢复未完成。请前往挂单管理，选择“恢复取单”或“退回待取”后再继续收银。",
      ),
    ).toBeTruthy();
    const target = screen.getByTestId("sales-line-target");
    expect(within(target).getByText("取单恢复未完成")).toBeTruthy();
    // 失败保留缓冲区。
    expect(
      screen.getByTestId("sales-keypad-buffer").props.accessibilityValue,
    ).toEqual({ text: "1" });
    await fireEvent.press(
      screen.getByTestId("sales-recovery-open-held-orders"),
    );
    expect(onOpenHeldOrders).toHaveBeenCalledTimes(1);
    expect(salesPresenter.getState().errorCode).toBeNull();

    salesPresenter.destroy();
    await screen.unmount();
  });

  const RECOVERY_BANNER_ZH =
    "此终端仍有一笔取单恢复未完成。请前往挂单管理，选择“恢复取单”或“退回待取”后再继续收银。";

  it("终端待恢复时进入收银页即常驻横幅与挂单管理按钮，处理完后一起消失", async () => {
    const cart = new ScreenCartPort(EMPTY_SALE_CART);
    cart.terminalRecoveryRequired = true;
    const salesPresenter = presenter(cart);
    const onOpenHeldOrders = jest.fn();
    const screen = await render(
      <SalesScreen
        locale="zh"
        onOpenHeldOrders={onOpenHeldOrders}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    // 没有任何扫码或加购动作，提示就已经在了。
    expect(screen.getByText(RECOVERY_BANNER_ZH)).toBeTruthy();
    expect(
      within(screen.getByTestId("sales-line-target")).getByText(
        "取单恢复未完成",
      ),
    ).toBeTruthy();
    // 常驻横幅反映的是终端状态，没有可以关掉它的按钮。
    expect(screen.queryByLabelText("关闭")).toBeNull();

    await fireEvent.press(
      screen.getByTestId("sales-recovery-open-held-orders"),
    );
    expect(onOpenHeldOrders).toHaveBeenCalledTimes(1);
    expect(screen.getByText(RECOVERY_BANNER_ZH)).toBeTruthy();
    expect(
      screen.getByTestId("sales-recovery-open-held-orders"),
    ).toBeTruthy();

    await act(async () => {
      cart.publishTerminalRecovery(false);
    });
    expect(screen.queryByText(RECOVERY_BANNER_ZH)).toBeNull();
    expect(screen.queryByTestId("sales-recovery-open-held-orders")).toBeNull();

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("扫码加购被终端恢复锁拒绝时显示与手点加购相同的横幅和按钮", async () => {
    const cart = new ScreenCartPort(EMPTY_SALE_CART);
    const salesPresenter = presenter(cart, {
      workflow: {
        ...workflow(),
        async addByLookupCode() {
          throw Object.assign(new Error("blocked"), {
            code: "ACTIVE_PRICING_CART_TERMINAL_RECOVERY_REQUIRED",
          });
        },
      },
    });
    const screen = await render(
      <SalesScreen
        locale="zh"
        onOpenHeldOrders={jest.fn()}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );
    expect(screen.queryByText(RECOVERY_BANNER_ZH)).toBeNull();

    await act(async () => {
      await salesPresenter.addScannedLookupCode("930000000001", "hid");
    });

    expect(screen.getByText(RECOVERY_BANNER_ZH)).toBeTruthy();
    expect(
      screen.getByTestId("sales-recovery-open-held-orders"),
    ).toBeTruthy();

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("待恢复状态下打开连续扫码相机，挂单管理按钮仍然可见", async () => {
    const cart = new ScreenCartPort(EMPTY_SALE_CART);
    cart.terminalRecoveryRequired = true;
    const salesPresenter = presenter(cart);
    const onOpenHeldOrders = jest.fn();
    const screen = await render(
      <SalesScreen
        cameraScanner={{
          active: true,
          mode: "continuous",
          scanner: {
            acceptCameraText: jest.fn(() => true),
            startCamera: jest.fn(async () => undefined),
            stopCamera: jest.fn(async () => undefined),
          },
          onModeChange: jest.fn(),
          onOpen: jest.fn(),
          onClose: jest.fn(),
          onScan: jest.fn(() => true),
        }}
        locale="zh"
        onOpenHeldOrders={onOpenHeldOrders}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    expect(screen.getByTestId("sales-camera-inline-slot")).toBeTruthy();
    await fireEvent.press(
      screen.getByTestId("sales-recovery-open-held-orders"),
    );
    expect(onOpenHeldOrders).toHaveBeenCalledTimes(1);

    salesPresenter.destroy();
    await screen.unmount();
  });

  it.each([
    [
      "zh",
      "这是取回挂单的最后一件商品，不能单独删除或减到 0。请点“清空购物车”，挂单会退回挂单列表。",
      "清空购物车",
    ],
    [
      "en",
      "This is the last item of a recalled sale, so it cannot be removed or reduced to zero. Use “Clear cart”; the sale returns to Held sales.",
      "Clear cart",
    ],
  ] as const)(
    "删取回挂单最后一行时用%s提示改用清空购物车",
    async (locale, message, clearLabel) => {
      class RecalledLastLineCart extends ScreenCartPort {
        public override async removeLine(): Promise<void> {
          throw Object.assign(new Error("recalled"), {
            code: "ACTIVE_PRICING_CART_RECALLED_CART_CLEAR_REQUIRED",
          });
        }
      }
      const salesPresenter = presenter(
        new RecalledLastLineCart(cartSnapshot(2_000)),
      );
      const screen = await render(
        <SalesScreen
          locale={locale}
          presenter={salesPresenter}
          showStatusStrip={false}
        />,
      );

      await fireEvent.press(screen.getByTestId("sales-line-edit-remove"));

      expect(await screen.findByText(message)).toBeTruthy();
      // 提示里点名的按钮确实在这个页面上，且可点。
      expect(
        within(screen.getByTestId("sales-clear-cart")).getByText(clearLabel),
      ).toBeTruthy();

      salesPresenter.destroy();
      await screen.unmount();
    },
  );

  it("无码商品单价超过 9999 时提示、保留键盘输入且不加入购物车；改输入后提示消失", async () => {
    const cart = new ScreenCartPort(cartSnapshot(2_000));
    const addOpenItem = jest.fn(async (_unitPriceCents: number) => undefined);
    const salesPresenter = presenter(cart, {
      workflow: {
        ...workflow(),
        addOpenItem,
      },
    });
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    await pressKeypadKeys(screen, "sales-keypad", ["1", "0", "0", "0", "0"]);
    await fireEvent.press(screen.getByTestId("sales-keypad-open-item"));

    expect(await screen.findByText("价格不能超过 9999。")).toBeTruthy();
    expect(addOpenItem).not.toHaveBeenCalled();
    expect(
      screen.getByTestId("sales-keypad-buffer").props.accessibilityValue,
    ).toEqual({ text: "10000" });

    // 删一位就能直接重输：提示随按键清掉；1000 在上限内，加入成功。
    await pressKeypadKeys(screen, "sales-keypad", ["backspace"]);
    expect(screen.queryByText("价格不能超过 9999。")).toBeNull();
    await fireEvent.press(screen.getByTestId("sales-keypad-open-item"));
    await waitFor(() => expect(addOpenItem).toHaveBeenCalledWith(100_000));
    expect(screen.queryByText("价格不能超过 9999。")).toBeNull();

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("购物车改价超过 9999 时提示、原行不变并保留输入，清除后不残留提示；恰好 9999 允许", async () => {
    const cart = new ScreenCartPort(cartSnapshot(2_000));
    const salesPresenter = presenter(cart);
    const screen = await render(
      <SalesScreen
        locale="en"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    await fireEvent.press(screen.getByTestId("sales-line-line-1"));
    await pressKeypadKeys(screen, "sales-keypad", [
      "9",
      "9",
      "9",
      "9",
      "decimal",
      "0",
      "1",
    ]);
    await fireEvent.press(screen.getByTestId("sales-keypad-price"));

    expect(await screen.findByText("Price cannot exceed 9999.")).toBeTruthy();
    expect(cart.edits).toEqual([]);
    expect(
      screen.getByTestId("sales-keypad-buffer").props.accessibilityValue,
    ).toEqual({ text: "9999.01" });

    // 清除放弃这次输入：价格提示随之消失，不残留。
    await pressKeypadKeys(screen, "sales-keypad", ["clear"]);
    expect(screen.queryByText("Price cannot exceed 9999.")).toBeNull();
    expect(cart.edits).toEqual([]);

    await pressKeypadKeys(screen, "sales-keypad", ["9", "9", "9", "9"]);
    await fireEvent.press(screen.getByTestId("sales-keypad-price"));
    await waitFor(() =>
      expect(cart.edits).toEqual([
        { operation: "line-price", lineId: "line-1", value: 999_900 },
      ]),
    );

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("搜索、扫码回车、挂单和锁屏都只调用注入的业务 Port", async () => {
    const searchProducts = jest.fn(async (_query: string) => [
      {
        productCode: "P-SEARCH",
        itemNumber: "I-SEARCH",
        barcode: "930000000099",
        lookupCode: "930000000099",
        displayName: "Search result",
        unitPriceCents: 250,
        discountRate: null,
      },
    ]);
    const addProduct = jest.fn(async () => undefined);
    const addByLookupCode = jest.fn(async (_lookupCode: string) => null);
    const holdCart = jest.fn(async () => undefined);
    const lockTerminal = jest.fn(async () => undefined);
    const onSwitchLanguage = jest.fn();
    const injectedWorkflow: SalesWorkflowPort = {
      ...workflow(),
      searchProducts,
      addProduct,
      addByLookupCode,
      holdCart,
      lockTerminal,
    };
    const salesPresenter = presenter(new ScreenCartPort(cartSnapshot()), {
      workflow: injectedWorkflow,
    });
    const screen = await render(
      <SalesScreen
        locale="en"
        onSwitchLanguage={onSwitchLanguage}
        presenter={salesPresenter}
      />,
    );

    const searchInput = screen.getByTestId("sales-search-input");
    await fireEvent.changeText(searchInput, "milk");
    await fireEvent.press(screen.getByTestId("sales-search-button"));
    expect(searchProducts).toHaveBeenCalledWith("milk");
    await waitFor(() => expect(addProduct).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("sales-search-results-drawer")).toBeNull();

    await fireEvent.changeText(searchInput, "930000000099");
    await fireEvent(searchInput, "submitEditing");
    expect(addByLookupCode).toHaveBeenCalledWith("930000000099");

    await fireEvent.press(screen.getByTestId("sales-hold"));
    expect(holdCart).toHaveBeenCalledTimes(1);
    mockStatusStripProps = null;
    await fireEvent.press(screen.getByTestId("sales-lock"));
    expect(lockTerminal).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId("sales-locked")).toBeTruthy();
    expect(mockStatusStripProps).toMatchObject({
      language: "en",
      onSwitchLanguage,
      showTerminalIdentity: true,
    });

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("现金确认防重复提交，提交成功后显示找零并清空信号", async () => {
    let resolveCompletion: ((result: SalesCashCompletion) => void) | undefined;
    const pending = new Promise<SalesCashCompletion>((resolve) => {
      resolveCompletion = resolve;
    });
    const completeCash = jest.fn(() => pending);
    const onSwitchLanguage = jest.fn();
    const cart = new ScreenCartPort(cartSnapshot());
    const salesPresenter = presenter(cart, {
      workflow: workflow(completeCash),
    });
    const screen = await render(
      <SalesScreen
        locale="en"
        onSwitchLanguage={onSwitchLanguage}
        presenter={salesPresenter}
      />,
    );

    await openLegacyCash(salesPresenter);
    expect(screen.getByTestId("sales-cash-modal")).toBeTruthy();
    await pressKeypadKeys(screen, "sales-cash", [
      "1",
      "0",
      "decimal",
      "0",
      "0",
    ]);
    const confirm = screen.getByTestId("sales-cash-confirm");
    await fireEvent.press(confirm);
    expect(
      screen.getByTestId("sales-cash-key-1").props.accessibilityState,
    ).toEqual({ disabled: true });
    await fireEvent.press(confirm);
    expect(completeCash).toHaveBeenCalledTimes(1);

    mockStatusStripProps = null;
    await act(async () => {
      resolveCompletion?.({
        completed: true,
        canClearCart: true,
        orderGuid: "order-ui-safe",
        cashDueCents: 995,
        changeCents: 5,
        postCommit: { drawerDisposition: "queued" },
      });
      await pending;
    });

    expect(await screen.findByTestId("sales-success")).toBeTruthy();
    expect(mockStatusStripProps).toMatchObject({
      language: "en",
      onSwitchLanguage,
      showTerminalIdentity: true,
    });
    expect(screen.getByText("$0.05")).toBeTruthy();
    expect(cart.clearSignals).toEqual(["order-ui-safe"]);

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("现金交易已提交但钱箱权限被拒绝时显示非阻塞主管提示", async () => {
    const cart = new ScreenCartPort(cartSnapshot());
    const salesPresenter = presenter(cart, {
      workflow: workflow(async () => ({
        completed: true,
        canClearCart: true,
        orderGuid: "order-drawer-denied",
        cashDueCents: 995,
        changeCents: 5,
        postCommit: { drawerDisposition: "permission-denied" },
      })),
    });
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    await openLegacyCash(salesPresenter);
    await pressKeypadKeys(screen, "sales-cash", [
      "1",
      "0",
      "decimal",
      "0",
      "0",
    ]);
    await fireEvent.press(screen.getByTestId("sales-cash-confirm"));

    expect(await screen.findByTestId("sales-drawer-warning")).toBeTruthy();
    expect(
      screen.getByText("钱箱未打开：当前收银员没有开钱箱权限，请联系主管。"),
    ).toBeTruthy();

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("除现金提交中外，取消语义弹窗点击面板外遮罩即关闭且不触发确认", async () => {
    const cart = new ScreenCartPort(cartSnapshot());
    const salesPresenter = presenter(cart);
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    await openLegacyCash(salesPresenter);
    expect(screen.getByTestId("sales-cash-modal")).toBeTruthy();
    await fireEvent.press(
      screen.getByTestId("sales-cash-backdrop", {
        includeHiddenElements: true,
      }),
    );
    expect(screen.queryByTestId("sales-cash-modal")).toBeNull();

    await fireEvent.press(screen.getByTestId("sales-clear-cart"));
    expect(screen.getByTestId("sales-clear-cart-modal")).toBeTruthy();
    await fireEvent.press(
      screen.getByTestId("sales-clear-cart-backdrop", {
        includeHiddenElements: true,
      }),
    );
    expect(screen.queryByTestId("sales-clear-cart-modal")).toBeNull();
    expect(cart.edits).toEqual([]);
    expect(cart.discounts).toEqual([]);

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("现金提交中点击遮罩不关闭，保留原有提交门禁", async () => {
    let resolveCompletion:
      | ((result: Awaited<ReturnType<SalesWorkflowPort["completeCash"]>>) => void)
      | undefined;
    const pending = new Promise<Awaited<
      ReturnType<SalesWorkflowPort["completeCash"]>
    >>((resolve) => {
      resolveCompletion = resolve;
    });
    const completeCash = jest.fn(() => pending);
    const cart = new ScreenCartPort(cartSnapshot());
    const salesPresenter = presenter(cart, {
      workflow: workflow(completeCash),
    });
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    await openLegacyCash(salesPresenter);
    await pressKeypadKeys(screen, "sales-cash", [
      "1",
      "0",
      "decimal",
      "0",
      "0",
    ]);
    await fireEvent.press(screen.getByTestId("sales-cash-confirm"));
    expect(screen.getByTestId("sales-cash-modal")).toBeTruthy();
    await fireEvent.press(
      screen.getByTestId("sales-cash-backdrop", {
        includeHiddenElements: true,
      }),
    );
    expect(screen.getByTestId("sales-cash-modal")).toBeTruthy();

    await act(async () => {
      resolveCompletion?.({
        completed: true,
        canClearCart: true,
        orderGuid: "order-ui-submitting",
        cashDueCents: 995,
        changeCents: 5,
        postCommit: { drawerDisposition: "queued" },
      });
      await pending;
    });

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("一码多商品候选弹窗列出名称、货号、编码、价格与价格来源，点选后加购所选商品", async () => {
    let publishSelection:
      | ((selection: SalesLookupSelection) => void)
      | null = null;
    let releaseAdd: (() => void) | null = null;
    const addLookupCandidate = jest.fn(
      async (
        _input: Readonly<{
          lookupCode: string;
          productCode: string;
          source?: "manual" | "hid" | "camera";
        }>,
      ) => {
        await new Promise<void>((resolve) => {
          releaseAdd = resolve;
        });
        return null;
      },
    );
    const resolveCartProductImage = jest.fn(
      async (input: Readonly<{ productCode: string }>) =>
        input.productCode === "P-FLOWER" ? "https://pos.example.test/flower.png" : null,
    );
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART), {
      workflow: {
        ...workflow(),
        subscribeLookupSelection(listener) {
          publishSelection = listener;
          return () => {
            publishSelection = null;
          };
        },
        addLookupCandidate,
      },
    });
    const selection: SalesLookupSelection = {
      selectionId: "lookup-1",
      lookupCode: "6405090401470",
      source: "hid",
      candidates: [
        {
          productCode: "P-FLY",
          itemNumber: "EXT-FLY",
          barcode: "9300000000017",
          lookupCode: "6405090401470",
          displayName: "EXTENSION Fly Swatter",
          unitPriceCents: 899,
          discountRate: null,
          priceSource: 2,
        },
        {
          productCode: "P-FLOWER",
          itemNumber: "FLW-1",
          barcode: "6405090401470",
          lookupCode: "6405090401470",
          displayName: "flower",
          unitPriceCents: 299,
          discountRate: null,
          priceSource: 0,
        },
      ],
    };
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        resolveCartProductImage={resolveCartProductImage}
        showStatusStrip={false}
      />,
    );
    expect(screen.queryByTestId("sales-lookup-selection")).toBeNull();

    await act(async () => {
      publishSelection?.(selection);
    });

    expect(screen.getByTestId("sales-lookup-selection")).toBeTruthy();
    expect(screen.getByText("选择商品")).toBeTruthy();
    expect(
      screen.getByText(
        "编码 6405090401470 对应 2 个商品，请选择本次实际售出的商品。",
      ),
    ).toBeTruthy();
    expect(screen.getByText("EXTENSION Fly Swatter")).toBeTruthy();
    expect(screen.getByText("货号：FLW-1")).toBeTruthy();
    expect(screen.getAllByText("编码：6405090401470")).toHaveLength(2);
    expect(
      screen.getByTestId("sales-lookup-candidate-P-FLY-source"),
    ).toHaveTextContent("套装");
    expect(
      screen.getByTestId("sales-lookup-candidate-P-FLOWER-source"),
    ).toHaveTextContent("标准价");
    expect(
      screen.getByTestId("sales-lookup-candidate-P-FLY-price"),
    ).toHaveTextContent(formatAud(899, "zh"));
    await waitFor(() => {
      expect(
        screen.getByTestId("sales-lookup-candidate-P-FLOWER-image-content"),
      ).toBeTruthy();
    });

    await fireEvent.press(screen.getByTestId("sales-lookup-candidate-P-FLOWER"));

    expect(addLookupCandidate).toHaveBeenCalledWith({
      lookupCode: "6405090401470",
      productCode: "P-FLOWER",
      source: "hid",
    });
    // 中文注释：加购完成前弹窗保持打开且候选不可再点。
    expect(screen.getByTestId("sales-lookup-selection")).toBeTruthy();
    expect(
      screen.getByTestId("sales-lookup-candidate-P-FLOWER").props.accessibilityState,
    ).toMatchObject({ disabled: true });
    await act(async () => {
      (releaseAdd as (() => void) | null)?.();
    });
    expect(screen.queryByTestId("sales-lookup-selection")).toBeNull();

    // 中文注释：两次一码多商品扫码各占一个待选，后一次不顶掉前一次。
    await act(async () => {
      publishSelection?.(selection);
      publishSelection?.({ ...selection, selectionId: "lookup-2" });
    });
    expect(screen.getByTestId("sales-lookup-selection-queue")).toHaveTextContent(
      "共 2 个待选，先处理最早的一个。",
    );

    // 「稍后选择」与点遮罩只收起，常驻提示条可重新展开。
    await fireEvent.press(screen.getByTestId("sales-lookup-selection-later"));
    expect(screen.queryByTestId("sales-lookup-selection")).toBeNull();
    expect(
      screen.getByTestId("sales-lookup-selection-pending-bar"),
    ).toHaveTextContent("2 个扫码商品待选择去选择");
    await fireEvent.press(
      screen.getByTestId("sales-lookup-selection-pending-bar"),
    );
    expect(screen.getByTestId("sales-lookup-selection")).toBeTruthy();
    // 遮罩与 accessibilityViewIsModal 的面板同级，读屏会隐藏它，查询须包含隐藏元素。
    await fireEvent.press(
      screen.getByTestId("sales-lookup-selection-backdrop", {
        includeHiddenElements: true,
      }),
    );
    expect(screen.queryByTestId("sales-lookup-selection")).toBeNull();
    expect(salesPresenter.getState().lookupSelectionQueueLength).toBe(2);
    await fireEvent.press(
      screen.getByTestId("sales-lookup-selection-pending-bar"),
    );

    // 放弃需再点一次确认；每次只放弃队首一个。
    await fireEvent.press(screen.getByTestId("sales-lookup-selection-cancel"));
    expect(screen.getByTestId("sales-lookup-selection-cancel")).toHaveTextContent(
      "再点一次确认放弃",
    );
    expect(salesPresenter.getState().lookupSelectionQueueLength).toBe(2);
    await fireEvent.press(screen.getByTestId("sales-lookup-selection-cancel"));
    expect(salesPresenter.getState().lookupSelection?.selectionId).toBe(
      "lookup-2",
    );
    expect(screen.getByTestId("sales-lookup-selection-cancel")).toHaveTextContent(
      "放弃此项",
    );
    await fireEvent.press(screen.getByTestId("sales-lookup-selection-cancel"));
    await fireEvent.press(screen.getByTestId("sales-lookup-selection-cancel"));
    expect(screen.queryByTestId("sales-lookup-selection")).toBeNull();
    expect(screen.queryByTestId("sales-lookup-selection-pending-bar")).toBeNull();
    expect(addLookupCandidate).toHaveBeenCalledTimes(1);

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("键盘图标开关 App 内搜索键盘，按键写入搜索词且不抢 HID 焦点", async () => {
    const onManualInputFocusChange = jest.fn();
    const textInputPrototype = (
      TextInput as unknown as { prototype: { focus: jest.Mock } }
    ).prototype;
    textInputPrototype.focus.mockClear();
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART));
    const screen = await render(
      <SalesScreen
        locale="zh"
        onManualInputFocusChange={onManualInputFocusChange}
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    expect(screen.queryByTestId("sales-search-keyboard")).toBeNull();
    await fireEvent.press(screen.getByTestId("sales-show-keyboard"));
    expect(screen.getByTestId("sales-search-keyboard")).toBeTruthy();
    for (const key of ["M", "I", "L", "K", "space", "2", "backspace"]) {
      await fireEvent.press(
        screen.getByTestId(`sales-search-keyboard-key-${key}`),
      );
    }

    expect(salesPresenter.getState().query).toBe("MILK ");
    expect(screen.getByTestId("sales-search-input").props.value).toBe("MILK ");
    expect(
      screen.getByTestId("sales-search-keyboard-key-clear").props
        .accessibilityLabel,
    ).toBe("清空");
    // 面板不聚焦任何输入框，隐藏 HID 输入保持焦点，扫码枪在打开期间照常可用。
    expect(textInputPrototype.focus).not.toHaveBeenCalled();
    expect(onManualInputFocusChange).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId("sales-show-keyboard"));
    expect(screen.queryByTestId("sales-search-keyboard")).toBeNull();

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("搜索键收起键盘并按当前搜索词执行搜索", async () => {
    const searchProducts = jest.fn<SalesWorkflowPort["searchProducts"]>(
      async () => [],
    );
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART), {
      workflow: { ...workflow(), searchProducts },
    });
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    await fireEvent.press(screen.getByTestId("sales-show-keyboard"));
    await fireEvent.press(screen.getByTestId("sales-search-keyboard-key-A"));
    await fireEvent.press(screen.getByTestId("sales-search-keyboard-key-1"));
    await fireEvent.press(
      screen.getByTestId("sales-search-keyboard-key-search"),
    );

    await waitFor(() => expect(searchProducts).toHaveBeenCalledWith("A1"));
    expect(screen.queryByTestId("sales-search-keyboard")).toBeNull();

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("交易门禁生效时自动收起搜索键盘，解除后也不会自行重开", async () => {
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART));
    const defaultProps = {
      locale: "zh" as const,
      presenter: salesPresenter,
      showStatusStrip: false,
    };
    const screen = await render(<SalesScreen {...defaultProps} />);

    await fireEvent.press(screen.getByTestId("sales-show-keyboard"));
    expect(screen.getByTestId("sales-search-keyboard")).toBeTruthy();

    await screen.rerender(
      <SalesScreen
        {...defaultProps}
        newTransactionGate={{
          state: "force-update",
          canStartNewTransaction: false,
          canContinueRecovery: true,
        }}
      />,
    );
    expect(screen.queryByTestId("sales-search-keyboard")).toBeNull();

    await screen.rerender(<SalesScreen {...defaultProps} />);
    expect(screen.queryByTestId("sales-search-keyboard")).toBeNull();

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("路由传入的版本号与 Build 显示在顶栏，未传时不占位", async () => {
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART));
    const defaultProps = {
      locale: "zh" as const,
      presenter: salesPresenter,
    };
    const screen = await render(<SalesScreen {...defaultProps} />);
    expect(mockStatusStripProps.appVersionLabel).toBeNull();
    expect(mockStatusStripProps.showBrand).toBe(true);

    await screen.rerender(
      <SalesScreen
        {...defaultProps}
        appVersionLabel="Version 0.2.0 · Build 12"
      />,
    );
    expect(mockStatusStripProps.appVersionLabel).toBe(
      "Version 0.2.0 · Build 12",
    );

    salesPresenter.destroy();
    await screen.unmount();
  });
});

/** 考勤码假数据源：测试里直接推送控制器状态，不涉及密钥、缓存或网络。 */
class FakeAttendanceQrSource {
  public started = 0;
  public destroyed = 0;
  private readonly listeners = new Set<() => void>();
  public constructor(private state: AttendanceQrState) {}
  public readonly getState = (): AttendanceQrState => this.state;
  public readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  public start(): void {
    this.started += 1;
  }
  public destroy(): void {
    this.destroyed += 1;
  }
  public publish(patch: Partial<AttendanceQrState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
}

function readyAttendanceQr(
  overrides: Partial<AttendanceQrState> = {},
): AttendanceQrState {
  return {
    deviceText: "IPAD-02",
    kind: "ready",
    online: true,
    qrImageUri: "data:image/png;base64,QQ==",
    requiresOnlineResync: false,
    secondsRemaining: 12,
    statusCode: "online-verified",
    storeText: "Hot Bargain Springfield (1042)",
    ...overrides,
  };
}

describe("SalesScreen 员工打卡二维码", () => {
  afterEach(() => {
    usePosShellStore.getState().setConnectivity("online");
  });

  it("空购物车直接显示大码，正中是剩余秒数；侧栏同时有「考勤」入口", async () => {
    const source = new FakeAttendanceQrSource(readyAttendanceQr());
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART));
    const screen = await render(
      <SalesScreen
        attendanceQr={source}
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    expect(screen.getByTestId("sales-cart-empty")).toBeTruthy();
    expect(screen.getByTestId("sales-attendance-qr-card")).toBeTruthy();
    const image = screen.getByTestId("sales-attendance-qr-image");
    expect(image.props.source).toEqual({ uri: "data:image/png;base64,QQ==" });
    expect(StyleSheet.flatten(image.props.style)).toMatchObject({
      height: 268,
      width: 268,
    });
    expect(
      screen.getByTestId("sales-attendance-qr-image-countdown").props
        .accessibilityLabel,
    ).toBe("剩余 12 秒");
    expect(screen.getByText("员工打卡")).toBeTruthy();
    expect(screen.getByText("在线验证")).toBeTruthy();
    expect(screen.getByText("POS 设备 IPAD-02")).toBeTruthy();
    expect(screen.getByTestId("sales-attendance-qr-rail")).toBeTruthy();

    // 换码后倒计时跟着刷新。
    await act(async () => {
      source.publish({ secondsRemaining: 7 });
    });
    expect(
      screen.getByTestId("sales-attendance-qr-image-countdown").props
        .accessibilityLabel,
    ).toBe("剩余 7 秒");

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("有商品时大码收起、购物车不变；点侧栏「考勤」弹出放大码，点关闭收起", async () => {
    const source = new FakeAttendanceQrSource(readyAttendanceQr());
    const salesPresenter = presenter(new ScreenCartPort(cartSnapshot()));
    const screen = await render(
      <SalesScreen
        attendanceQr={source}
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    expect(screen.queryByTestId("sales-attendance-qr-card")).toBeNull();
    expect(screen.getByTestId("sales-cart-list")).toBeTruthy();
    expect(screen.queryByTestId("sales-attendance-qr-modal")).toBeNull();

    await act(async () => {
      fireEvent.press(screen.getByTestId("sales-attendance-qr-rail"));
    });
    const modalImage = screen.getByTestId("sales-attendance-qr-modal-image");
    expect(StyleSheet.flatten(modalImage.props.style)).toMatchObject({
      height: 356,
      width: 356,
    });
    expect(
      screen.getByTestId("sales-attendance-qr-rail").props.accessibilityState,
    ).toMatchObject({ expanded: true });

    await act(async () => {
      fireEvent.press(screen.getByTestId("sales-attendance-qr-modal-done"));
    });
    expect(screen.queryByTestId("sales-attendance-qr-modal")).toBeNull();
    // 打开、关闭弹窗都不碰购物车。
    expect(salesPresenter.getState().cart.lines).toHaveLength(1);

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("点弹窗外空白处关闭；考勤码被销毁（离开收银页）时弹窗自动关闭", async () => {
    const source = new FakeAttendanceQrSource(readyAttendanceQr());
    const salesPresenter = presenter(new ScreenCartPort(cartSnapshot()));
    const screen = await render(
      <SalesScreen
        attendanceQr={source}
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    await act(async () => {
      fireEvent.press(screen.getByTestId("sales-attendance-qr-rail"));
    });
    await act(async () => {
      // 遮罩在 accessibilityViewIsModal 之外，对读屏是隐藏的，只供手指点空白处关闭。
      fireEvent.press(
        screen.getByTestId("sales-attendance-qr-modal-backdrop", {
          includeHiddenElements: true,
        }),
      );
    });
    expect(screen.queryByTestId("sales-attendance-qr-modal")).toBeNull();

    await act(async () => {
      fireEvent.press(screen.getByTestId("sales-attendance-qr-rail"));
    });
    expect(screen.getByTestId("sales-attendance-qr-modal")).toBeTruthy();
    await screen.rerender(
      <SalesScreen
        attendanceQr={null}
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );
    expect(screen.queryByTestId("sales-attendance-qr-modal")).toBeNull();
    expect(screen.queryByTestId("sales-attendance-qr-rail")).toBeNull();

    // 重新聚焦（新的考勤码）后不会自己弹出。
    await screen.rerender(
      <SalesScreen
        attendanceQr={new FakeAttendanceQrSource(readyAttendanceQr())}
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );
    expect(screen.getByTestId("sales-attendance-qr-rail")).toBeTruthy();
    expect(screen.queryByTestId("sales-attendance-qr-modal")).toBeNull();

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("没有码图时按状态显示说明：联网启用 / 时钟回拨 / 启用失败 / 准备中", async () => {
    const source = new FakeAttendanceQrSource(
      readyAttendanceQr({
        kind: "unavailable",
        online: false,
        qrImageUri: null,
        secondsRemaining: 0,
        statusCode: "enable-online",
      }),
    );
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART));
    const screen = await render(
      <SalesScreen
        attendanceQr={source}
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    expect(screen.getByTestId("sales-attendance-qr-placeholder")).toBeTruthy();
    expect(screen.queryByTestId("sales-attendance-qr-image")).toBeNull();
    expect(screen.getByText("请先联网启用")).toBeTruthy();
    // 没有码时不显示在线 / 离线标签，避免误导。
    expect(screen.queryByTestId("attendance-qr-status")).toBeNull();

    await act(async () => {
      source.publish({
        kind: "clock-invalid",
        requiresOnlineResync: true,
        statusCode: "clock-rollback",
      });
    });
    expect(screen.getByText("时钟变化，需要校时")).toBeTruthy();

    await act(async () => {
      source.publish({
        kind: "setup-failed",
        requiresOnlineResync: false,
        statusCode: "setup-failed",
      });
    });
    expect(screen.getByText("启用失败，正在自动重试")).toBeTruthy();

    await act(async () => {
      source.publish({ kind: "initializing", statusCode: "enable-online" });
    });
    expect(screen.getByText("正在准备考勤码…")).toBeTruthy();

    // 离线签名出码后，标签显示「离线签名」。
    await act(async () => {
      source.publish(
        readyAttendanceQr({ online: false, statusCode: "offline-signed" }),
      );
    });
    expect(screen.getByText("离线签名")).toBeTruthy();

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("英文界面跟随收银页语言", async () => {
    const source = new FakeAttendanceQrSource(readyAttendanceQr());
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART));
    const screen = await render(
      <SalesScreen
        attendanceQr={source}
        locale="en"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    expect(screen.getByText("Staff clock-in")).toBeTruthy();
    expect(screen.getByText("Verified online")).toBeTruthy();

    salesPresenter.destroy();
    await screen.unmount();
  });

  it("不传考勤码时保持原来的空购物车提示，侧栏没有「考勤」格子", async () => {
    const salesPresenter = presenter(new ScreenCartPort(EMPTY_SALE_CART));
    const screen = await render(
      <SalesScreen
        locale="zh"
        presenter={salesPresenter}
        showStatusStrip={false}
      />,
    );

    expect(screen.getByTestId("sales-cart-empty")).toBeTruthy();
    expect(screen.queryByTestId("sales-attendance-qr-card")).toBeNull();
    expect(screen.queryByTestId("sales-attendance-qr-rail")).toBeNull();

    salesPresenter.destroy();
    await screen.unmount();
  });
});
