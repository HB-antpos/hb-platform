import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, waitFor, within } from "@testing-library/react-native";
import { Linking, Platform, StyleSheet } from "react-native";

import {
  API_ENTRY_OVERRIDE_STORAGE_KEY,
  createApiEntryModeCoordinator,
  createAsyncStorageApiEntryModeStorage,
  type AsyncKeyValueStorage,
} from "@hb/pos-api-client/api-entry-mode-coordinator";
import { ApiTransportSelector } from "@hb/pos-api-client/transport-failover";
import {
  derivePendingWorkBlockers,
  type PendingWorkSnapshot,
} from "@hb/pos-domain";
import type { SettingsSquareLocation } from "@hb/pos-domain/features/settings/settings-square-setup";

import {
  SETTINGS_APP_UPDATE_PERMISSION,
  SETTINGS_CATALOG_DOWNLOAD_PERMISSION,
  SETTINGS_CATALOG_RESET_PERMISSION,
  SETTINGS_CUSTOMER_DISPLAY_PERMISSION,
  SETTINGS_DEVICE_REGISTRATION_PERMISSION,
  SETTINGS_MIN_TOUCH_TARGET,
  SETTINGS_PAYMENT_TERMINAL_PERMISSION,
  SETTINGS_RECEIPT_PRINTER_PERMISSION,
  SETTINGS_VIEW_PERMISSION,
  SettingsPresenter,
  SettingsScreen,
  SettingsUnavailableScreen,
  type SettingsControlPort,
  type SettingsDangerousConfirmation,
  type SettingsDangerousActionResult,
  type SettingsPaymentSettingsInput,
  type SettingsPrinterDevice,
  type SettingsReceiptProfileDraft,
  type SettingsReceiptProfileSyncResult,
  type SettingsLinklyHealthSnapshot,
  type SettingsLinklyConnectionTestResult,
  type SettingsLinklyPairingPort,
  type SettingsLinklyPairResult,
  type SettingsLinklySetupControlPort,
  type SettingsLinklyTerminalSelectionSnapshot,
  type SettingsSnapshot,
  type SettingsSquareDirectPort,
  type SettingsSquareSetupControlPort,
} from "./index";

import {
  DEFAULT_RECEIPT_PRINTER_SETTINGS,
  type ReceiptPrinterSettings,
} from "@/core/db/pos-settings-repository";
import type { BleScannerStatus } from "@/core/peripherals/scanner/ble/ble-scanner-controller";
import {
  BleScannerService,
  type BleScannerControllerPort,
} from "@/core/peripherals/scanner/ble/ble-scanner-service";
import { HidScannerRouter } from "@/core/peripherals/scanner/hid-scanner";
import { pauseBleWhileSerial } from "@/core/peripherals/scanner/spp/pause-ble-while-serial";
import { ScanRepeatWindowSetting } from "@/core/peripherals/scanner/scan-repeat-window-setting";
import type { SquareDirectView } from "@/features/payments/square/direct";
import type { RemoteAssistService } from "@/features/remote-assist/remote-assist-service";
import { ZellerTerminalBoundaryContext } from "@/features/zeller-terminal/zeller-terminal-boundary";
import { usePosSound } from "@/ui/feedback/pos-sound-context";
import { usePosShellStore } from "@/ui/shell/pos-shell-store";
import {
  applyPosTheme,
  DEFAULT_POS_THEME_ID,
  getActivePosThemeId,
  POS_THEME_IDS,
  posColors,
} from "@/ui/theme";

// 页面外壳的顶栏状态条用到 t()：这里原样返回键名即可，设置页自己的文案走 settings-copy。
jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "en", resolvedLanguage: "en" },
    t: (key: string) => key,
  }),
}));

jest.mock("@/features/scanner-camera/camera-scanner-modal", () => ({
  CameraScannerModal: () => null,
}));

jest.mock("@/ui/feedback/pos-sound-context", () => ({ usePosSound: jest.fn() }));

// 图标渲染成不带文字的空 View，testID 末尾带上图标名（`<testID 或 pos-icon>:<name>`），
// 供断言用哪个图标；不产生文字，不干扰本文件大量的 getByText。
jest.mock("@expo/vector-icons", () => {
  const { View } = jest.requireActual<typeof import("react-native")>(
    "react-native",
  );
  return {
    MaterialCommunityIcons: ({
      name,
      testID,
    }: Readonly<{ name: string; testID?: string }>) => (
      <View testID={`${testID ?? "pos-icon"}:${name}`} />
    ),
  };
});

const mockUsePosSound = jest.mocked(usePosSound);
const playSound = jest.fn();
const setButtonSoundEnabled = jest.fn();
const setSpecialNodeSoundEnabled = jest.fn();

const presenters: SettingsPresenter[] = [];
const DEVICE_ACTIVATION_CODE = `HBDEV1-${"A".repeat(26)}-${"B".repeat(26)}`;

beforeEach(() => {
  jest.clearAllMocks();
  mockUsePosSound.mockReturnValue({
    buttonSoundEnabled: true,
    play: playSound,
    setButtonSoundEnabled,
    setSpecialNodeSoundEnabled,
    specialNodeSoundEnabled: false,
  });
});

afterEach(() => {
  for (const presenter of presenters.splice(0)) presenter.destroy();
  jest.restoreAllMocks();
  // shell store 是模块级单例：重置打印机等顶栏状态，避免用例之间串味。
  usePosShellStore.getState().reset();
});

describe("SettingsScreen", () => {
  it("支付方式默认关闭，开关只修改草稿并由保存按钮提交", async () => {
    const port = new ScreenSettingsPort();
    const saved: unknown[] = [];
    Object.assign(port, { savePaymentMethods: async (input: unknown) => { saved.push(input); } });
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(<SettingsScreen locale="zh" presenter={presenter} />);
    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    expect(screen.getByTestId("settings-payment-method-manual").props.value).toBe(false);
    expect(screen.getByTestId("settings-payment-method-gift").props.value).toBe(false);
    await fireEvent(screen.getByTestId("settings-payment-method-manual"), "valueChange", true);
    await fireEvent(screen.getByTestId("settings-payment-method-gift"), "valueChange", true);
    expect(saved).toEqual([]);
    expect(presenter.getState().paymentMethods.useManualCard).toBe(false);
    await fireEvent.press(screen.getByTestId("settings-payment-methods-save"));
    await waitFor(() => expect(saved).toEqual([{ useManualCard: true, giftCardEnabled: true }]));
    expect(presenter.getState().paymentMethods.useManualCard).toBe(true);
  });

  it("直接连接 Square：关着只有一行开关，打开后显示总部设置、有效期、待登记笔数和重新检查", async () => {
    const port = new ScreenSettingsPort();
    const direct = screenSquareDirectPort();
    Object.assign(port, { squareDirect: direct.port });
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(<SettingsScreen locale="zh" presenter={presenter} />);
    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    const toggle = screen.getByTestId("settings-square-direct-switch");
    expect(toggle.props.value).toBe(false);
    expect(toggle.props.disabled).toBe(false);
    expect(screen.queryByTestId("settings-square-direct-store")).toBeNull();
    expect(screen.queryByTestId("settings-square-direct-check")).toBeNull();

    await fireEvent(toggle, "valueChange", true);
    await waitFor(() => expect(screen.getByText("可以直接连接 Square 收款了")).toBeTruthy());
    expect(direct.calls).toEqual(["set:true", "refresh"]);
    expect(within(screen.getByTestId("settings-square-direct-store")).getByText("已打开")).toBeTruthy();
    expect(
      within(screen.getByTestId("settings-square-direct-valid-until")).queryByText("还没有授权"),
    ).toBeNull();
    expect(within(screen.getByTestId("settings-square-direct-pending")).getByText("0 笔收款")).toBeTruthy();

    await fireEvent.press(screen.getByTestId("settings-square-direct-check"));
    await waitFor(() => expect(direct.calls).toEqual(["set:true", "refresh", "refresh"]));
  });

  it("直接连接 Square：没接直连不显示；设备号不合规或没启用 Square 时灰显并说明；已打开的随时能关", async () => {
    const without = createPresenter(new ScreenSettingsPort());
    await without.load();
    const plain = await render(<SettingsScreen locale="zh" presenter={without} />);
    await fireEvent.press(plain.getByTestId("settings-nav-payments"));
    expect(plain.queryByTestId("settings-square-direct")).toBeNull();

    for (const [view, paymentProvider, hint, disabled] of [
      [{ supported: false }, "square", "本机的设备号不能用于直接连接，请联系总部。", true],
      [{}, "linkly", "请先在本机保存并启用 Square。", true],
      [{ enabled: true }, "linkly", "请先在本机保存并启用 Square。", false],
    ] as const) {
      const port = new ScreenSettingsPort();
      port.snapshotValue = { ...snapshot(), paymentProvider };
      Object.assign(port, { squareDirect: screenSquareDirectPort(view).port });
      const presenter = createPresenter(port);
      await presenter.load();
      const screen = await render(<SettingsScreen locale="zh" presenter={presenter} />);
      await fireEvent.press(screen.getByTestId("settings-nav-payments"));
      expect(screen.getByTestId("settings-square-direct-hint")).toHaveTextContent(hint);
      expect(screen.getByTestId("settings-square-direct-switch").props.disabled).toBe(disabled);
      await screen.unmount();
    }
  });

  it("直接连接 Square：关了开关仍显示待登记笔数；清除设备注册的确认框提醒，但不挡操作", async () => {
    const port = new ScreenSettingsPort();
    const direct = screenSquareDirectPort({ pendingCount: 3 });
    Object.assign(port, { squareDirect: direct.port });
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(<SettingsScreen locale="zh" presenter={presenter} />);
    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    expect(within(screen.getByTestId("settings-square-direct-pending")).getByText("3 笔收款")).toBeTruthy();
    expect(screen.queryByTestId("settings-square-direct-store")).toBeNull();

    await act(async () => { presenter.requestDeviceRegistrationReset(); });
    expect(screen.getByTestId("settings-square-direct-pending-warning")).toHaveTextContent(
      "还有 3 笔 Square 收款没有向总部登记。继续操作后，这些收款不能再从收银端退款。",
    );
    await fireEvent.changeText(
      screen.getByTestId("settings-device-registration-reset-barcode"),
      "EMPLOYEE-1",
    );
    expect(screen.getByTestId("settings-confirm").props.accessibilityState?.disabled).not.toBe(true);

    await act(async () => { presenter.cancelConfirmation(); });
    await act(async () => { presenter.requestCatalogReset(); });
    expect(screen.queryByTestId("settings-square-direct-pending-warning")).toBeNull();
  });

  it("直接连接 Square：总部没确认的退款也显示笔数；清除设备注册和换店前提醒，但不挡操作", async () => {
    const port = new ScreenSettingsPort();
    const direct = screenSquareDirectPort({ pendingClaimCount: 2 });
    Object.assign(port, { squareDirect: direct.port });
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(<SettingsScreen locale="zh" presenter={presenter} />);
    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    expect(
      within(screen.getByTestId("settings-square-direct-pending")).getByText("0 笔收款，2 笔退款"),
    ).toBeTruthy();

    await act(async () => { presenter.requestDeviceRegistrationReset(); });
    expect(screen.getByTestId("settings-square-direct-claims-warning")).toHaveTextContent(
      "还有 2 笔直接退给顾客的 Square 退款，总部还没有确认。继续操作后无法再确认，总部会把它们当成可疑退款，请先告诉总部。",
    );
    expect(screen.queryByTestId("settings-square-direct-pending-warning")).toBeNull();
    await fireEvent.changeText(
      screen.getByTestId("settings-device-registration-reset-barcode"),
      "EMPLOYEE-1",
    );
    expect(screen.getByTestId("settings-confirm").props.accessibilityState?.disabled).not.toBe(true);

    await act(async () => { presenter.cancelConfirmation(); });
    await act(async () => { presenter.requestCatalogReset(); });
    expect(screen.queryByTestId("settings-square-direct-claims-warning")).toBeNull();
  });

  it("通用分区网络卡片提供只读网络检测入口，不受重新绑定权限限制", async () => {
    const presenter = createPresenter(new ScreenSettingsPort());
    await presenter.load();
    const onOpenNetworkCheck = jest.fn();
    const screen = await render(
      <SettingsScreen
        locale="zh"
        onOpenNetworkCheck={onOpenNetworkCheck}
        presenter={presenter}
      />,
    );
    const button = screen.getByTestId("settings-network-check");
    expect(screen.getByText("网络检测")).toBeTruthy();
    await fireEvent.press(button);
    expect(onOpenNetworkCheck).toHaveBeenCalledTimes(1);
  });

  it("旧运行时未提供支付方式保存能力时开关保持禁用", async () => {
    const presenter = createPresenter(new ScreenSettingsPort());
    await presenter.load();
    const screen = await render(<SettingsScreen locale="en" presenter={presenter} />);
    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    expect(screen.getByTestId("settings-payment-method-manual").props.disabled).toBe(true);
    expect(screen.getByTestId("settings-payment-method-gift").props.disabled).toBe(true);
  });

  it("设置内容滚动区采用系统键盘避让合同", async () => {
    const port = new ScreenSettingsPort();
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="en" presenter={presenter} />,
    );

    expect(screen.getByTestId("settings-content-scroll").props).toMatchObject({
      automaticallyAdjustKeyboardInsets: true,
      keyboardDismissMode: "interactive",
      keyboardShouldPersistTaps: "handled",
    });
  });

  it("常规分区提供双语、独立且符合 44pt 合同的两组音效开关", async () => {
    const port = new ScreenSettingsPort();
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="en" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    const buttonToggle = screen.getByTestId("settings-button-sound");
    const specialNodeToggle = screen.getByTestId(
      "settings-special-node-sound",
    );
    expect(screen.getByText("Sound feedback")).toBeTruthy();
    expect(screen.getByText("Button sounds")).toBeTruthy();
    expect(screen.getByText("Special event sounds")).toBeTruthy();
    expect(buttonToggle.props.accessibilityLabel).toBe("Button sounds");
    expect(buttonToggle.props.accessibilityRole).toBe("switch");
    expect(buttonToggle.props.accessibilityState).toEqual(
      expect.objectContaining({ checked: true }),
    );
    expect(specialNodeToggle.props.accessibilityLabel).toBe(
      "Special event sounds",
    );
    expect(specialNodeToggle.props.accessibilityRole).toBe("switch");
    expect(specialNodeToggle.props.accessibilityState).toEqual(
      expect.objectContaining({ checked: false }),
    );
    for (const toggle of [buttonToggle, specialNodeToggle]) {
      const style = StyleSheet.flatten(toggle.props.style);
      // 不能给 Switch 设 minWidth / minHeight：iOS 会把 ios_backgroundColor 铺满撑大后的整块视图，
      // 在轨道后面露出一块比轨道大的灰色圆角底。44pt 触控目标靠 hitSlop：
      // 原生开关高 31，乘以纵向缩放，再加上下扩展。
      expect(style.minHeight).toBeUndefined();
      expect(style.minWidth).toBeUndefined();
      const scaleY =
        (style.transform as ReadonlyArray<Record<string, number>> | undefined)
          ?.map((entry) => entry.scaleY)
          .find((value) => typeof value === "number") ?? 1;
      const slop = toggle.props.hitSlop as { top: number; bottom: number };
      expect(31 * scaleY + slop.top + slop.bottom).toBeGreaterThanOrEqual(
        SETTINGS_MIN_TOUCH_TARGET,
      );
    }

    await fireEvent(buttonToggle, "valueChange", false);
    expect(setButtonSoundEnabled).toHaveBeenCalledWith(false);
    expect(setSpecialNodeSoundEnabled).not.toHaveBeenCalled();

    await fireEvent(specialNodeToggle, "valueChange", true);
    expect(setSpecialNodeSoundEnabled).toHaveBeenCalledWith(true);
    expect(setButtonSoundEnabled).toHaveBeenCalledTimes(1);
    expect(playSound).not.toHaveBeenCalled();

    await screen.rerender(<SettingsScreen locale="zh" presenter={presenter} />);
    expect(screen.getByText("音效反馈")).toBeTruthy();
    expect(screen.getByText("普通按钮音效")).toBeTruthy();
    expect(screen.getByText("特殊节点音效")).toBeTruthy();
    expect(
      screen.getByText(
        "覆盖按钮、按键、页面导航和危险操作；开启时播放一次示例，关闭后保持静音。",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "覆盖商品查询、加购/累加、未找到和受阻结果；开启时播放一次示例，关闭后保持静音。",
      ),
    ).toBeTruthy();
  });

  it("设置导航与危险操作分别使用 navigate/danger 音", async () => {
    const port = new ScreenSettingsPort();
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="en" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    expect(playSound).toHaveBeenCalledWith("navigate");

    await fireEvent.press(screen.getByTestId("settings-nav-general"));
    await fireEvent.press(screen.getByTestId("settings-catalog-reset"));
    expect(playSound).toHaveBeenLastCalledWith("danger");
  });

  it("运行时不可用页按当前语言显示", async () => {
    const onBack = jest.fn();
    const screen = await render(
      <SettingsUnavailableScreen locale="zh" onBack={onBack} />,
    );
    expect(screen.getByText("设置服务暂不可用")).toBeTruthy();
    expect(screen.queryByText("Settings unavailable")).toBeNull();
  });

  it("英文界面只呈现英文五分区，并保持导航与主要操作至少 44pt", async () => {
    const port = new ScreenSettingsPort();
    const presenter = createPresenter(port);
    await presenter.load();
    const onBack = jest.fn();
    const screen = await render(
      <SettingsScreen locale="en" onBack={onBack} presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    expect(screen.getByText("Settings")).toBeTruthy();
    expect(screen.queryByText("设置")).toBeNull();
    expect(
      StyleSheet.flatten(screen.getByTestId("settings-workspace").props.style)
        .flexDirection,
    ).toBe("row");
    expect(screen.getAllByTestId(/^settings-nav-/)).toHaveLength(5);

    for (const testID of [
      "settings-back",
      "settings-nav-general",
      "settings-nav-payments",
      "settings-nav-peripherals",
      "settings-nav-device",
      "settings-nav-hardware",
      "settings-catalog-download",
      "settings-api-request-change",
    ]) {
      expect(
        StyleSheet.flatten(screen.getByTestId(testID).props.style).minHeight,
      ).toBeGreaterThanOrEqual(SETTINGS_MIN_TOUCH_TARGET);
    }

    await fireEvent.press(screen.getByTestId("settings-back"));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("远程协助是独立页签：只在注入了服务（安卓平板）时出现，且不再挤在设备注册页里", async () => {
    // 服务永远不返回：只需要验证卡片挂载位置，不关心它加载出什么。
    const service = {
      supported: true,
      load: jest.fn(() => new Promise<never>(() => undefined)),
      sync: jest.fn(() => new Promise<never>(() => undefined)),
      cleanupDownloadedPackage: jest.fn(async () => undefined),
    } as unknown as RemoteAssistService;
    const port = new ScreenSettingsPort();
    const presenter = createPresenter(port);
    await presenter.load();

    // iPad：没有服务，导航里没有「远程协助」页签。
    const ipadScreen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await ipadScreen.findByTestId("settings-pane-content-general");
    expect(ipadScreen.queryByTestId("settings-nav-remote-assist")).toBeNull();
    await ipadScreen.unmount();

    // 安卓平板：多出一个页签，排在「设备注册」之后、「硬件测试」之前。
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} remoteAssist={service} />,
    );
    await screen.findByTestId("settings-pane-content-general");
    expect(
      screen.getAllByTestId(/^settings-nav-/).map((node) => node.props.testID),
    ).toEqual([
      "settings-nav-general",
      "settings-nav-payments",
      "settings-nav-peripherals",
      "settings-nav-device",
      "settings-nav-remote-assist",
      "settings-nav-hardware",
    ]);
    expect(within(screen.getByTestId("settings-nav-remote-assist")).getByText("远程协助")).toBeTruthy();

    // 设备注册页不再有这张卡片。
    await fireEvent.press(screen.getByTestId("settings-nav-device"));
    await screen.findByTestId("settings-pane-content-device");
    expect(screen.queryByTestId("settings-remote-assist-card")).toBeNull();

    // 远程协助页签里才有。
    await fireEvent.press(screen.getByTestId("settings-nav-remote-assist"));
    await screen.findByTestId("settings-pane-content-remote-assist");
    expect(screen.getByTestId("settings-remote-assist-card")).toBeTruthy();
    expect(service.load).toHaveBeenCalled();
  });

  it("当前终端卡片按分店名称、设备代码、分店代码展示完整身份", async () => {
    const storeName = "Brisbane Central Shopping Centre Flagship Store";
    const port = new ScreenSettingsPort();
    port.snapshotValue = {
      ...snapshot(),
      device: {
        ...snapshot().device,
        storeName,
      },
    };
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    const card = screen.getByTestId("settings-device-badge");
    expect(
      card.children
        .slice(1)
        .map((child) => typeof child === "string" ? child : child.props.testID),
    ).toEqual([
      "settings-device-store-name",
      "settings-device-code",
      "settings-device-store-code",
    ]);
    expect(
      screen.getByTestId("settings-device-store-name").props,
    ).toEqual(
      expect.objectContaining({
        accessibilityLabel: storeName,
        ellipsizeMode: "tail",
        numberOfLines: 2,
      }),
    );
    expect(screen.getByTestId("settings-device-code").props.children).toBe(
      "POS-01",
    );
    expect(screen.getByTestId("settings-device-store-code").props.children).toBe(
      "BNE-01",
    );
  });

  it("当前终端缺少分店名称时显示占位符且不拿分店代码回退", async () => {
    const port = new ScreenSettingsPort();
    port.snapshotValue = {
      ...snapshot(),
      device: {
        ...snapshot().device,
        storeName: "",
      },
    };
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    expect(
      screen.getByTestId("settings-device-store-name").props.children,
    ).toBe("—");
    expect(
      screen.getByTestId("settings-device-store-name").props.children,
    ).not.toBe("BNE-01");
    expect(screen.getByTestId("settings-device-store-code").props.children).toBe(
      "BNE-01",
    );
  });

  it("本地后端快捷按钮只填入开发地址，仍需显式申请切换", async () => {
    const port = new ScreenSettingsPort();
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    await fireEvent.press(screen.getByTestId("settings-api-use-local"));

    await waitFor(() =>
      expect(screen.getByTestId("settings-api-address").props.value).toBe(
        "http://192.168.31.246:5003",
      ),
    );
    expect(
      StyleSheet.flatten(
        screen.getByTestId("settings-api-use-local").props.style,
      ).minHeight,
    ).toBeGreaterThanOrEqual(SETTINGS_MIN_TOUCH_TARGET);
    expect(
      StyleSheet.flatten(screen.getByTestId("settings-api-actions").props.style)
        .flexWrap,
    ).toBe("wrap");
    expect(port.apiAddresses).toEqual([]);
    expect(screen.queryByTestId("settings-confirmation")).toBeNull();

    await fireEvent.press(screen.getByTestId("settings-api-request-change"));
    await screen.findByTestId("settings-confirmation");
    expect(screen.getByText(/http:\/\/192\.168\.31\.246:5003/)).toBeTruthy();
    expect(port.apiAddresses).toEqual([]);
  });

  it("远程后端快捷按钮只填入生产地址，仍需显式申请切换", async () => {
    const port = new ScreenSettingsPort();
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    await fireEvent.press(screen.getByTestId("settings-api-use-remote"));

    await waitFor(() =>
      expect(screen.getByTestId("settings-api-address").props.value).toBe(
        "https://hotbargain.vip/pos-api",
      ),
    );
    expect(
      StyleSheet.flatten(
        screen.getByTestId("settings-api-use-remote").props.style,
      ).minHeight,
    ).toBeGreaterThanOrEqual(SETTINGS_MIN_TOUCH_TARGET);
    expect(port.apiAddresses).toEqual([]);
    expect(screen.queryByTestId("settings-confirmation")).toBeNull();

    await fireEvent.press(screen.getByTestId("settings-api-request-change"));
    await screen.findByTestId("settings-confirmation");
    expect(screen.getByText(/https:\/\/hotbargain\.vip\/pos-api/)).toBeTruthy();
    expect(port.apiAddresses).toEqual([]);
  });

  it("测试连接按钮检查候选地址并保留当前后端", async () => {
    const port = new ScreenSettingsPort();
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    await fireEvent.press(screen.getByTestId("settings-api-use-local"));
    await fireEvent.press(screen.getByTestId("settings-api-test"));

    await waitFor(() =>
      expect(port.apiAddressTests).toEqual(["http://192.168.31.246:5003"]),
    );
    expect(screen.getByText(/连接成功/)).toBeTruthy();
    expect(port.apiAddresses).toEqual([]);
    expect(presenter.getState().apiBaseUrl).toBe(
      "https://hotbargain.vip/pos-api",
    );
    expect(screen.queryByTestId("settings-confirmation")).toBeNull();
  });

  it("危险操作确认弹窗只声明应用支持的横屏方向", async () => {
    const port = new ScreenSettingsPort();
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    await fireEvent.changeText(
      screen.getByTestId("settings-api-address"),
      "http://localhost:5159",
    );
    await fireEvent.press(screen.getByTestId("settings-api-request-change"));

    await screen.findByTestId("settings-confirmation");
    expect(
      screen.getByTestId("settings-confirmation-modal").props
        .supportedOrientations,
    ).toEqual(["landscape-left", "landscape-right"]);
  });

  it("目录更新中，支付页签顶部说明按钮为什么是灰的；更新结束后提示消失", async () => {
    const port = new ScreenSettingsPort();
    port.publishCatalogRefresh({
      kind: "running",
      storeCode: "BNE-01",
      progress: {
        currentStep: "products",
        overallPercent: 35,
        elapsedMilliseconds: 10_000,
        steps: [
          { step: "prepare", percent: 100 },
          { step: "products", percent: 25 },
          { step: "promotions", percent: 0 },
          { step: "activate", percent: 0 },
        ],
      },
    });
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(<SettingsScreen locale="zh" presenter={presenter} />);
    await screen.findByTestId("settings-pane-content-general");
    // 只在支付页签说明；常规页签不出现。
    expect(screen.queryByTestId("settings-payments-catalog-busy")).toBeNull();

    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    await screen.findByTestId("settings-pane-content-payments");
    expect(screen.getByTestId("settings-payments-catalog-busy")).toBeTruthy();
    expect(
      screen.getByText("商品目录正在更新，更新完成前不能修改支付设置，也不能配对或启用 Zeller，完成后会自动恢复。"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("settings-payment-save").props.accessibilityState.disabled,
    ).toBe(true);

    // 更新结束：提示消失。
    await act(async () => {
      port.publishCatalogRefresh({ kind: "idle" });
    });
    await waitFor(() =>
      expect(screen.queryByTestId("settings-payments-catalog-busy")).toBeNull(),
    );
  });

  it("目录没有在更新时，支付页签不显示「目录更新中」提示；英文界面的提示也是英文", async () => {
    const idlePort = new ScreenSettingsPort();
    const idlePresenter = createPresenter(idlePort);
    await idlePresenter.load();
    const idleScreen = await render(<SettingsScreen locale="zh" presenter={idlePresenter} />);
    await idleScreen.findByTestId("settings-pane-content-general");
    await fireEvent.press(idleScreen.getByTestId("settings-nav-payments"));
    await idleScreen.findByTestId("settings-pane-content-payments");
    expect(idleScreen.queryByTestId("settings-payments-catalog-busy")).toBeNull();
    await idleScreen.unmount();

    const runningPort = new ScreenSettingsPort();
    runningPort.publishCatalogRefresh({
      kind: "running",
      storeCode: "BNE-01",
      progress: {
        currentStep: "prepare",
        overallPercent: 5,
        elapsedMilliseconds: 1_000,
        steps: [
          { step: "prepare", percent: 50 },
          { step: "products", percent: 0 },
          { step: "promotions", percent: 0 },
          { step: "activate", percent: 0 },
        ],
      },
    });
    const runningPresenter = createPresenter(runningPort);
    await runningPresenter.load();
    const screen = await render(<SettingsScreen locale="en" presenter={runningPresenter} />);
    await screen.findByTestId("settings-pane-content-general");
    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    await screen.findByTestId("settings-pane-content-payments");
    expect(
      screen.getByText(
        "The catalog is refreshing. Payment settings, Zeller pairing and enabling are unavailable until it finishes.",
      ),
    ).toBeTruthy();
  });

  it("没有「设置支付终端」权限时，支付页说明为什么全灰、为什么没有 Zeller 页签；有权限时不显示", async () => {
    // 复现 11-30 安卓平板 staff 账号：能打开设置页，但缺 PaymentTerminal 权限；后端支持线路管理、App 也提供了 Zeller 终端。
    const port = new ScreenSettingsPort();
    port.linklySetup.lineManagementSupported = true;
    const presenter = new SettingsPresenter({
      permissions: [SETTINGS_VIEW_PERMISSION, SETTINGS_RECEIPT_PRINTER_PERMISSION],
      port,
    });
    presenters.push(presenter);
    await presenter.load();
    const zeller = { state: { status: "idle" } as const, activate: jest.fn(), settingsTabAvailable: true };
    const screen = await render(
      <ZellerTerminalBoundaryContext.Provider value={zeller}>
        <SettingsScreen locale="zh" presenter={presenter} />
      </ZellerTerminalBoundaryContext.Provider>,
    );
    await screen.findByTestId("settings-pane-content-general");
    // 只在支付页签说明。
    expect(screen.queryByTestId("settings-payments-no-permission")).toBeNull();

    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    await screen.findByTestId("settings-pane-content-payments");
    expect(screen.getByTestId("settings-payments-no-permission")).toBeTruthy();
    expect(
      screen.getByText(
        "当前登录的员工没有「设置支付终端」权限：支付设置只能查看，刷卡机线路管理（含 Zeller）不显示。需要修改请换店长或管理员登录，或在后台为该员工开通此权限。",
      ),
    ).toBeTruthy();
    // 提示说的就是现状：没有页签（含 Zeller），保存按钮禁用。
    expect(screen.queryByTestId("settings-payment-toolbar")).toBeNull();
    expect(screen.queryByTestId("settings-payment-tab-zeller")).toBeNull();
    expect(
      screen.getByTestId("settings-payment-save").props.accessibilityState.disabled,
    ).toBe(true);
    await screen.unmount();

    // 英文界面也是英文提示。
    const englishPresenter = new SettingsPresenter({
      permissions: [SETTINGS_VIEW_PERMISSION],
      port: new ScreenSettingsPort(),
    });
    presenters.push(englishPresenter);
    await englishPresenter.load();
    const englishScreen = await render(<SettingsScreen locale="en" presenter={englishPresenter} />);
    await englishScreen.findByTestId("settings-pane-content-general");
    await fireEvent.press(englishScreen.getByTestId("settings-nav-payments"));
    await englishScreen.findByTestId("settings-pane-content-payments");
    expect(
      englishScreen.getByText(
        "The signed-in staff member does not have the “Set up payment terminal” permission, so payment settings are view-only and terminal management (including Zeller) is hidden. Sign in as a store manager or administrator, or grant this permission in the back office.",
      ),
    ).toBeTruthy();
    await englishScreen.unmount();

    // 有权限：不显示提示，Zeller 页签照常出现。
    const grantedPort = new ScreenSettingsPort();
    grantedPort.linklySetup.lineManagementSupported = true;
    const grantedPresenter = createPresenter(grantedPort);
    await grantedPresenter.load();
    const grantedScreen = await render(
      <ZellerTerminalBoundaryContext.Provider value={zeller}>
        <SettingsScreen locale="zh" presenter={grantedPresenter} />
      </ZellerTerminalBoundaryContext.Provider>,
    );
    await fireEvent.press(grantedScreen.getByTestId("settings-nav-payments"));
    await grantedScreen.findByTestId("settings-pane-content-payments");
    expect(grantedScreen.queryByTestId("settings-payments-no-permission")).toBeNull();
    expect(grantedScreen.getByTestId("settings-payment-tab-zeller")).toBeTruthy();
  });

  it("设置目录卡片恢复共享真实进度，刷新中可返回但阻断下载、重置与 API 切换", async () => {
    const port = new ScreenSettingsPort();
    port.publishCatalogRefresh({
      kind: "running",
      storeCode: "BNE-01",
      progress: {
        currentStep: "products",
        overallPercent: 35,
        elapsedMilliseconds: 116_000,
        steps: [
          { step: "prepare", percent: 100 },
          {
            step: "products",
            percent: 25,
            completedItemCount: 500,
            totalItemCount: 2_000,
            completedPageCount: 1,
            totalPageCount: 4,
          },
          { step: "promotions", percent: 0 },
          { step: "activate", percent: 0 },
        ],
      },
    });
    port.snapshotValue = {
      ...snapshot(),
      appUpdate: {
        ...snapshot().appUpdate,
        restartAvailable: true,
      },
    };
    const presenter = createPresenter(port);
    await presenter.load();
    const onBack = jest.fn();
    const screen = await render(
      <SettingsScreen locale="zh" onBack={onBack} presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    expect(screen.getByTestId("settings-catalog-refresh-state")).toBeTruthy();
    expect(
      screen.getByTestId("settings-catalog-refresh-progress").props
        .accessibilityValue,
    ).toEqual({ min: 0, max: 100, now: 35 });
    expect(screen.getByText("当前步骤：下载并校验商品")).toBeTruthy();
    expect(screen.getByText("已用时：01:56")).toBeTruthy();
    expect(screen.getByText(/500 \/ 2000/)).toBeTruthy();
    expect(screen.getByText(/1 \/ 4 页/)).toBeTruthy();
    expect(screen.getByText(/可离开本页.*应用内继续刷新/)).toBeTruthy();
    expect(
      screen.getByTestId("settings-catalog-download").props.accessibilityState
        .disabled,
    ).toBe(true);
    expect(
      screen.getByTestId("settings-catalog-reset").props.accessibilityState
        .disabled,
    ).toBe(true);
    expect(
      screen.getByTestId("settings-api-request-change").props
        .accessibilityState.disabled,
    ).toBe(true);
    expect(
      screen.getByTestId("settings-update-restart").props.accessibilityState
        .disabled,
    ).toBe(true);
    expect(
      screen.getByTestId("settings-back").props.accessibilityState.disabled,
    ).toBe(false);

    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    await screen.findByTestId("settings-pane-content-payments");
    expect(
      screen.getByTestId("settings-payment-save").props.accessibilityState
        .disabled,
    ).toBe(true);

    await fireEvent.press(screen.getByTestId("settings-nav-device"));
    await screen.findByTestId("settings-pane-content-device");
    expect(
      screen.getByTestId("settings-reregister-preview").props
        .accessibilityState.disabled,
    ).toBe(true);
    expect(screen.queryByTestId("settings-reregister-request")).toBeNull();

    await fireEvent.press(screen.getByTestId("settings-back"));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("重新进入设置后显示共享目录完成摘要与安全告警码", async () => {
    const port = new ScreenSettingsPort();
    port.publishCatalogRefresh({
      kind: "warning",
      storeCode: "BNE-01",
      summary: {
        snapshotId: "catalog-background",
        catalogVersion: "v-background",
        itemCount: 63,
        activatedAt: "2026-07-29T02:00:00.000Z",
      },
      warningCode: "catalog-runtime-reload-failed",
      progress: {
        currentStep: "activate",
        overallPercent: 100,
        elapsedMilliseconds: 121_000,
        steps: [
          { step: "prepare", percent: 100 },
          { step: "products", percent: 100 },
          { step: "promotions", percent: 100 },
          { step: "activate", percent: 100 },
        ],
      },
    });
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    expect(screen.getByText("catalog-background")).toBeTruthy();
    expect(screen.getByText("63")).toBeTruthy();
    expect(screen.getByText(/目录已启用，但有安全警告/)).toBeTruthy();
    expect(
      screen.getByText(/catalog-runtime-reload-failed/),
    ).toBeTruthy();
  });

  it("目录启用时间按设备本地时间显示", async () => {
    // 用本地时间分量构造时刻，期望值就不依赖运行测试的机器时区；
    // 月、日、时、分都取个位或需补零的值，顺带锁住两位补零。
    const activatedAt = new Date(2026, 0, 2, 3, 4).toISOString();
    const port = new ScreenSettingsPort();
    port.publishCatalogRefresh({
      kind: "warning",
      storeCode: "BNE-01",
      summary: {
        snapshotId: "catalog-local-time",
        catalogVersion: "v-local-time",
        itemCount: 63,
        activatedAt,
      },
      warningCode: "catalog-runtime-reload-failed",
      progress: {
        currentStep: "activate",
        overallPercent: 100,
        elapsedMilliseconds: 5_000,
        steps: [
          { step: "prepare", percent: 100 },
          { step: "products", percent: 100 },
          { step: "promotions", percent: 100 },
          { step: "activate", percent: 100 },
        ],
      },
    });
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    expect(screen.getByText("2026-01-02 03:04")).toBeTruthy();
  });

  it("重新进入设置后显示共享目录失败摘要，保留旧目录且不泄露异常详情", async () => {
    const port = new ScreenSettingsPort();
    port.publishCatalogRefresh({
      kind: "failed",
      storeCode: "BNE-01",
      errorCode: "catalog-refresh-network-failed",
      progress: {
        currentStep: "prepare",
        overallPercent: 0,
        elapsedMilliseconds: 14_000,
        steps: [
          { step: "prepare", percent: 0 },
          { step: "products", percent: 0 },
          { step: "promotions", percent: 0 },
          { step: "activate", percent: 0 },
        ],
      },
    });
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    expect(screen.getByText("catalog-current")).toBeTruthy();
    expect(screen.getByText(/目录刷新未完成，旧目录仍可用/)).toBeTruthy();
    expect(
      screen.getByText(/catalog-refresh-network-failed/),
    ).toBeTruthy();
    expect(screen.queryByText(/Bearer|https?:\/\//)).toBeNull();
  });

  it("Production Square 使用只读加载选择链，Sandbox 明确禁用 Device Code", async () => {
    const port = new ScreenSettingsPort();
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    await screen.findByTestId("settings-pane-content-payments");

    expect(screen.getByTestId("settings-square-token-status")).toBeTruthy();
    expect(
      screen.getByTestId("settings-square-location-load").props
        .accessibilityRole,
    ).toBe("button");
    expect(
      screen.getByTestId("settings-square-location-select").props
        .accessibilityRole,
    ).toBe("button");
    expect(
      screen.getByTestId("settings-square-device-load").props
        .accessibilityRole,
    ).toBe("button");
    expect(
      screen.getByTestId("settings-square-device-select").props
        .accessibilityRole,
    ).toBe("button");
    expect(
      StyleSheet.flatten(
        screen.getByTestId("settings-square-location-row").props.style,
      ).flexWrap,
    ).toBe("wrap");
    expect(
      StyleSheet.flatten(
        screen.getByTestId("settings-square-location-select").props.style,
      ).minWidth,
    ).toBeLessThanOrEqual(140);
    expect(
      StyleSheet.flatten(
        screen.getByTestId("settings-square-location-select").props.style,
      ).minHeight,
    ).toBeGreaterThanOrEqual(SETTINGS_MIN_TOUCH_TARGET);
    expect(screen.queryByLabelText("Square 门店位置 ID")).toBeNull();
    expect(screen.queryByLabelText("Square 终端设备 ID")).toBeNull();
    expect(
      screen.getByTestId("settings-square-device-code-create").props
        .accessibilityState.disabled,
    ).toBe(false);
    expect(
      screen.getByTestId("settings-square-device-code-refresh").props
        .accessibilityState.disabled,
    ).toBe(true);

    await fireEvent.press(
      screen.getByTestId("settings-square-location-load"),
    );
    await screen.findByTestId(
      "settings-square-location-picker-option-location-1",
    );
    expect(screen.getByText("已配置且已启用")).toBeTruthy();
    await fireEvent.press(
      screen.getByTestId(
        "settings-square-location-picker-option-location-1",
      ),
    );
    expect(screen.getByText("location-1 · ACTIVE")).toBeTruthy();

    await fireEvent.press(screen.getByTestId("settings-square-device-load"));
    await screen.findByTestId(
      "settings-square-device-picker-option-device-1",
    );
    await fireEvent.press(
      screen.getByTestId("settings-square-device-picker-option-device-1"),
    );
    expect(screen.getByText("device-1 · SQ-01 · ENABLED")).toBeTruthy();

    await fireEvent.press(
      screen.getByTestId("settings-square-device-code-load"),
    );
    const currentCode = await screen.findByTestId(
      "settings-square-device-code-device-code-1",
    );
    expect(screen.getByText("PAIR-01 · PAIRED")).toBeTruthy();
    await fireEvent.press(currentCode);
    expect(
      screen.getByTestId("settings-square-device-code-device-code-1").props
        .accessibilityState.selected,
    ).toBe(true);
    expect(
      screen.getByTestId("settings-square-device-code-refresh").props
        .accessibilityState.disabled,
    ).toBe(false);

    await fireEvent.press(screen.getByTestId("settings-square-sandbox"));

    expect(
      screen.getByText(
        "Sandbox 使用 Square 官方测试终端，无需创建或配对 Device Code。",
      ),
    ).toBeTruthy();
    expect(
      screen.getByTestId("settings-square-device-code-create").props
        .accessibilityState.disabled,
    ).toBe(true);
    expect(
      screen.getByTestId("settings-square-device-code-refresh").props
        .accessibilityState.disabled,
    ).toBe(true);
  });

  it("Square runtime 未就绪时仍允许首次配置，但阻止测试", async () => {
    const port = new ScreenSettingsPort();
    const current = snapshot();
    port.snapshotValue = {
      ...current,
      paymentProvider: null,
      square: {
        ...current.square,
        available: false,
        blockerCode: "SQUARE_CONFIGURATION_MISSING",
        deviceId: "",
        locationId: "",
      },
    };
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    expect(
      screen.getByTestId("settings-payment-provider-square").props
        .accessibilityState.disabled,
    ).toBe(false);
    await fireEvent.press(
      screen.getByTestId("settings-payment-provider-square"),
    );
    expect(
      screen.getByTestId("settings-square-location-load").props
        .accessibilityState.disabled,
    ).toBe(false);
    expect(
      screen.getByTestId("settings-square-test").props.accessibilityState
        .disabled,
    ).toBe(true);
  });

  it.each([
    "SQUARE_CONFIGURATION_INVALID",
    "SQUARE_CONFIGURATION_LOAD_FAILED",
  ])("Square setup 可用时仍显示真实 runtime 故障 %s", async (blockerCode) => {
    const port = new ScreenSettingsPort();
    const current = snapshot();
    port.snapshotValue = {
      ...current,
      square: {
        ...current.square,
        available: false,
        blockerCode,
      },
    };
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    expect(screen.getByText(new RegExp(blockerCode))).toBeTruthy();
  });

  it("Square 加载位置为空或失败时在选择框内显示明确状态", async () => {
    const emptyPort = new ScreenSettingsPort();
    emptyPort.squareLocations = Object.freeze([]);
    const emptyPresenter = createPresenter(emptyPort);
    await emptyPresenter.load();
    const emptyScreen = await render(
      <SettingsScreen locale="zh" presenter={emptyPresenter} />,
    );
    await fireEvent.press(emptyScreen.getByTestId("settings-nav-payments"));
    await fireEvent.press(
      emptyScreen.getByTestId("settings-square-location-load"),
    );
    expect(
      await emptyScreen.findAllByText("服务端未返回 Square 门店位置。"),
    ).not.toHaveLength(0);
    expect(
      emptyScreen.getByTestId("settings-square-location-select").props
        .accessibilityState.disabled,
    ).toBe(true);

    emptyScreen.unmount();
    const failedPort = new ScreenSettingsPort();
    failedPort.squareLocationLoadFailure = true;
    const failedPresenter = createPresenter(failedPort);
    await failedPresenter.load();
    const failedScreen = await render(
      <SettingsScreen locale="zh" presenter={failedPresenter} />,
    );
    await fireEvent.press(failedScreen.getByTestId("settings-nav-payments"));
    await fireEvent.press(
      failedScreen.getByTestId("settings-square-location-load"),
    );
    expect(
      await failedScreen.findAllByText("无法加载 Square 设置，请重试。"),
    ).not.toHaveLength(0);
    expect(
      failedScreen.getByTestId("settings-square-location-select").props
        .accessibilityState.disabled,
    ).toBe(true);
  });

  it("支付页只编辑公开 Square/Linkly 选择，不出现 token、secret 或密码输入", async () => {
    const port = new ScreenSettingsPort();
    port.snapshotValue = { ...snapshot(), paymentProvider: null };
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="en" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    await waitFor(() =>
      expect(screen.getByTestId("settings-pane-content-payments")).toBeTruthy(),
    );
    expect(screen.getAllByText("Square")).toHaveLength(2);
    expect(screen.getAllByText("Linkly")).toHaveLength(2);
    expect(screen.queryByText(/token/i)).toBeNull();
    expect(screen.queryByText(/secret/i)).toBeNull();
    expect(screen.queryByText(/密码|password/i)).toBeNull();
    expect(
      screen.getByText(
        "Select exactly one terminal provider; card payments remain disabled when no available provider is selected.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/必须明确选择一个终端提供方/)).toBeNull();
    expect(
      screen.getByTestId("settings-payment-provider-square").props
        .accessibilityState.selected,
    ).toBe(false);
    expect(
      screen.getByTestId("settings-payment-provider-linkly").props
        .accessibilityState.selected,
    ).toBe(false);

    await fireEvent.press(screen.getByTestId("settings-payment-save"));
    expect(screen.queryByTestId("settings-confirmation")).toBeNull();
    await waitFor(() =>
      expect(presenter.getState().statusCode).toBe("payment-settings-invalid"),
    );

    await fireEvent.press(
      screen.getByTestId("settings-payment-provider-square"),
    );
    await fireEvent.press(screen.getByTestId("settings-square-sandbox"));
    await fireEvent.press(
      screen.getByTestId("settings-square-location-load"),
    );
    await screen.findByTestId(
      "settings-square-location-picker-option-location-2",
    );
    await fireEvent.press(
      screen.getByTestId(
        "settings-square-location-picker-option-location-2",
      ),
    );
    await fireEvent.press(screen.getByTestId("settings-square-device-load"));
    await screen.findByTestId(
      "settings-square-device-picker-option-device-2",
    );
    await fireEvent.press(
      screen.getByTestId("settings-square-device-picker-option-device-2"),
    );
    await fireEvent.press(screen.getByTestId("settings-linkly-sandbox"));
    await fireEvent.press(screen.getByTestId("settings-payment-save"));

    await screen.findByTestId("settings-confirmation");
    expect(port.savedPayments).toEqual([]);
    await fireEvent.press(screen.getByTestId("settings-confirm"));

    expect(port.savedPayments).toEqual([
      {
        provider: "square",
        square: {
          environment: "Sandbox",
          locationId: "location-2",
          deviceId: "device-2",
        },
        linkly: null,
      },
    ]);
    await waitFor(() =>
      expect(presenter.getState().statusCode).toBe("payment-settings-saved"),
    );
    expect(screen.getByText("Payment settings saved")).toBeTruthy();
    expect(screen.queryByText("支付终端设置已保存")).toBeNull();
    expect(screen.getByText("Gold Coast")).toBeTruthy();
    expect(screen.getByText("Backup Terminal")).toBeTruthy();
    expect(screen.queryByLabelText("Square location ID")).toBeNull();
    expect(screen.queryByLabelText("Square device ID")).toBeNull();
  });

  it("Linkly 缺少终端密钥时仍可先配对，刷新 ready、测试后才保存", async () => {
    const port = new ScreenSettingsPort();
    const current = snapshot();
    port.snapshotValue = {
      ...current,
      linkly: {
        available: false,
        blockerCode: "LINKLY_CONFIGURATION_MISSING",
        environment: "Production",
      },
    };
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    await waitFor(() =>
      expect(screen.getByTestId("settings-pane-content-payments")).toBeTruthy(),
    );
    expect(screen.queryByText(/运行时未配置/)).toBeNull();
    expect(
      screen.getByTestId("settings-payment-provider-linkly").props
        .accessibilityState.disabled,
    ).toBe(true);
    expect(
      screen.getByTestId("settings-linkly-sandbox").props.accessibilityState
        .disabled,
    ).toBe(false);
    expect(
      screen.getByTestId("settings-linkly-test").props.accessibilityState
        .disabled,
    ).toBe(true);
    await fireEvent.press(screen.getByTestId("settings-linkly-sandbox"));
    await fireEvent.changeText(
      screen.getByTestId("settings-linkly-pair-code"),
      "123456",
    );
    expect(
      screen.getByTestId("settings-linkly-pair").props.accessibilityState
        .disabled,
    ).toBe(false);
    await fireEvent.press(screen.getByTestId("settings-linkly-pair"));
    await screen.findByTestId("settings-confirmation");
    await fireEvent.press(screen.getByTestId("settings-confirm"));
    await screen.findByText("Linkly 终端已配对；状态已刷新");

    await fireEvent.press(screen.getByTestId("settings-linkly-test"));
    await screen.findByText("支付通道可用");
    await fireEvent.press(
      screen.getByTestId("settings-payment-provider-linkly"),
    );
    await fireEvent.press(screen.getByTestId("settings-payment-save"));
    await screen.findByTestId("settings-confirmation");
    await fireEvent.press(screen.getByTestId("settings-confirm"));

    expect(port.savedPayments).toEqual([
      {
        provider: "linkly",
        square: null,
        linkly: { environment: "Sandbox" },
      },
    ]);
  });

  it("Linkly 多终端列表显示 Lane 状态并可持久切换后配对指定终端", async () => {
    const port = new ScreenSettingsPort();
    port.linklySetup.multiTerminal = true;
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );

    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    await screen.findByTestId("settings-linkly-terminal-terminal-1");
    expect(screen.getByText("前台 · Lane 1")).toBeTruthy();
    expect(screen.getByText("退货台 · Lane 2")).toBeTruthy();
    expect(
      screen.getByTestId("settings-linkly-terminal-terminal-2").props
        .accessibilityState.disabled,
    ).toBe(false);

    await fireEvent.press(
      screen.getByTestId("settings-linkly-terminal-terminal-2"),
    );
    await waitFor(() =>
      expect(port.linklySetup.selectedTerminalId).toBe("terminal-2"),
    );
    await fireEvent.changeText(
      screen.getByTestId("settings-linkly-pair-code"),
      "654321",
    );
    await fireEvent.press(screen.getByTestId("settings-linkly-pair"));
    await fireEvent.press(await screen.findByTestId("settings-confirm"));

    expect(port.linklyPairing.pairCalls).toEqual([
      {
        environment: "Production",
        terminalId: "terminal-2",
        pairCode: "654321",
      },
    ]);
  });

  it("没有提供 Zeller 终端时不出现 Zeller 页签", async () => {
    const port = new ScreenSettingsPort();
    port.linklySetup.lineManagementSupported = true;
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(<SettingsScreen locale="zh" presenter={presenter} />);
    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    expect(screen.getByTestId("settings-payment-tab-linkly")).toBeTruthy();
    expect(screen.queryByTestId("settings-payment-tab-zeller")).toBeNull();
  });

  it("提供 Zeller 终端后出现 Zeller 页签，点开才加载 SDK", async () => {
    const port = new ScreenSettingsPort();
    port.linklySetup.lineManagementSupported = true;
    const presenter = createPresenter(port);
    await presenter.load();
    const activate = jest.fn();
    const screen = await render(
      <ZellerTerminalBoundaryContext.Provider value={{ state: { status: "idle" }, activate, settingsTabAvailable: true }}>
        <SettingsScreen locale="zh" presenter={presenter} />
      </ZellerTerminalBoundaryContext.Provider>,
    );
    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    expect(screen.getByTestId("settings-payment-tab-zeller")).toBeTruthy();
    // 只是看到页签，还没点开：不加载 SDK。
    expect(activate).not.toHaveBeenCalled();
    expect(screen.queryByTestId("settings-zeller-panel")).toBeNull();

    await fireEvent.press(screen.getByTestId("settings-payment-tab-zeller"));
    await waitFor(() => expect(activate).toHaveBeenCalled());
    expect(screen.getByTestId("settings-zeller-panel")).toBeTruthy();
  });

  it("Zeller 页签：不显示环境切换和 Square / Linkly 的启用与保存；配对后经确认才启用", async () => {
    const port = new ScreenSettingsPort();
    port.linklySetup.lineManagementSupported = true;
    const presenter = createPresenter(port);
    await presenter.load();
    const terminal = {
      initialise: jest.fn(() => Promise.resolve(true)),
      setup: jest.fn(() => Promise.resolve(true)),
      purchase: jest.fn(),
      refund: jest.fn(),
      getTransactions: jest.fn(),
    };
    const screen = await render(
      <ZellerTerminalBoundaryContext.Provider
        value={{ state: { status: "ready", terminal: terminal as never }, activate: jest.fn(), settingsTabAvailable: true }}
      >
        <SettingsScreen locale="zh" presenter={presenter} />
      </ZellerTerminalBoundaryContext.Provider>,
    );
    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    // 小圆点标在当前启用的 Square 上。
    expect(screen.getByTestId("settings-payment-tab-square-active")).toBeTruthy();
    expect(screen.queryByTestId("settings-payment-tab-zeller-active")).toBeNull();

    await fireEvent.press(screen.getByTestId("settings-payment-tab-zeller"));
    expect(screen.getByTestId("settings-zeller-environment-note").props.children).toBe(
      "Zeller 只有正式环境，没有测试环境",
    );
    expect(screen.queryByTestId("settings-payment-save")).toBeNull();
    expect(screen.queryByTestId("settings-payment-provider-linkly")).toBeNull();
    expect(screen.queryByTestId("settings-square-location-load")).toBeNull();

    // 打开页签自动查一次配对；已配对后可以启用，但配对本身不会切换通道。
    await waitFor(() =>
      expect(screen.getByTestId("settings-zeller-status").props.children).toBe("已配对"),
    );
    expect(terminal.initialise).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("settings-zeller-active-provider").props.children).toBe("Square");
    expect(presenter.getState().paymentProvider).toBe("square");
    expect(screen.getByTestId("settings-payment-tab-square-active")).toBeTruthy();

    // 点「启用 Zeller」先弹危险操作确认；确认之前不保存、不切换。
    expect(
      screen.getByTestId("settings-zeller-enable").props.accessibilityState.disabled,
    ).toBe(false);
    await fireEvent.press(screen.getByTestId("settings-zeller-enable"));
    await waitFor(() =>
      expect(presenter.getState().confirmation?.kind).toBe("change-payment-settings"),
    );
    expect(port.savedPayments).toEqual([]);
    expect(presenter.getState().paymentProvider).toBe("square");

    // 确认后保存的只有通道本身，绿点移到 Zeller，面板显示已启用。
    await fireEvent.press(await screen.findByTestId("settings-confirm"));
    await waitFor(() =>
      expect(port.savedPayments).toEqual([{ provider: "zeller", square: null, linkly: null }]),
    );
    await waitFor(() =>
      expect(screen.getByTestId("settings-zeller-banner-title").props.children).toBe("已启用 Zeller"),
    );
    expect(screen.getByTestId("settings-payment-tab-zeller-active")).toBeTruthy();
    expect(screen.queryByTestId("settings-payment-tab-square-active")).toBeNull();
    expect(screen.getByTestId("settings-zeller-active-provider").props.children).toBe("Zeller");
    expect(screen.queryByTestId("settings-zeller-enable")).toBeNull();

    // 切回 Square：原有的环境切换、保存按钮都回来。
    await fireEvent.press(screen.getByTestId("settings-payment-tab-square"));
    expect(screen.queryByTestId("settings-zeller-panel")).toBeNull();
    expect(screen.getByTestId("settings-payment-save")).toBeTruthy();
  });

  it("连不上服务器时支付页仍是同样的页签，Zeller 照常查配对并启用", async () => {
    const port = new ScreenSettingsPort();
    port.linklySetup.lineManagementSupported = true;
    port.linklySetup.terminalsError = new Error("network down");
    const presenter = createPresenter(port);
    await presenter.load();
    expect(presenter.getState().linklySetup?.terminals.kind).toBe("failed");
    const terminal = {
      initialise: jest.fn(() => Promise.resolve(true)),
      setup: jest.fn(() => Promise.resolve(true)),
      purchase: jest.fn(),
      refund: jest.fn(),
      getTransactions: jest.fn(),
    };
    const screen = await render(
      <ZellerTerminalBoundaryContext.Provider
        value={{ state: { status: "ready", terminal: terminal as never }, activate: jest.fn(), settingsTabAvailable: true }}
      >
        <SettingsScreen locale="zh" presenter={presenter} />
      </ZellerTerminalBoundaryContext.Provider>,
    );
    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    for (const provider of ["square", "linkly", "zeller"]) {
      expect(
        screen.getByTestId(`settings-payment-tab-${provider}`).props.accessibilityState.disabled,
      ).toBe(false);
    }

    await fireEvent.press(screen.getByTestId("settings-payment-tab-zeller"));
    await waitFor(() =>
      expect(screen.getByTestId("settings-zeller-status").props.children).toBe("已配对"),
    );
    await fireEvent.press(screen.getByTestId("settings-zeller-enable"));
    await fireEvent.press(await screen.findByTestId("settings-confirm"));
    await waitFor(() =>
      expect(port.savedPayments).toEqual([{ provider: "zeller", square: null, linkly: null }]),
    );
  });

  it("连不上服务器时 Linkly 页签说明线路取不到，不显示旧式配对表单；恢复后点刷新即可", async () => {
    const port = new ScreenSettingsPort();
    port.linklySetup.lineManagementSupported = true;
    port.linklySetup.terminalsError = new Error("network down");
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(<SettingsScreen locale="zh" presenter={presenter} />);
    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    await fireEvent.press(screen.getByTestId("settings-payment-tab-linkly"));

    expect(screen.getByTestId("settings-linkly-terminals-unavailable").props.children).toBe(
      "连不上服务器，暂时取不到刷卡机线路。网络恢复后点「刷新状态」。",
    );
    expect(screen.getByTestId("settings-linkly-backend-ready").props.children).toBe("不可用");
    // 没取到不等于没有：不能说「没有可用的刷卡机」，也不能拿旧式配对表单顶上。
    expect(screen.queryByText("当前没有可用的 Linkly 云端刷卡机。")).toBeNull();
    expect(screen.queryByTestId("settings-linkly-pairing-form")).toBeNull();
    expect(screen.queryByTestId("settings-linkly-store-credentials")).toBeNull();

    port.linklySetup.terminalsError = null;
    await fireEvent.press(screen.getByTestId("settings-linkly-refresh"));
    await screen.findByTestId("settings-linkly-card-terminal-1");
    expect(screen.queryByTestId("settings-linkly-terminals-unavailable")).toBeNull();
  });

  it("Linkly 线路还在读取时就用页签布局，不先闪一下旧布局", async () => {
    const port = new ScreenSettingsPort();
    port.linklySetup.lineManagementSupported = true;
    let release: () => void = () => undefined;
    port.linklySetup.terminalsGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const presenter = createPresenter(port);
    const loading = presenter.load();
    await waitFor(() =>
      expect(presenter.getState().linklySetup?.terminals.kind).toBe("loading"),
    );
    const screen = await render(<SettingsScreen locale="zh" presenter={presenter} />);
    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    expect(screen.getByTestId("settings-payment-toolbar")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("settings-payment-tab-linkly"));
    expect(screen.getByTestId("settings-linkly-backend-ready").props.children).toBe("正在检查…");
    expect(screen.queryByTestId("settings-linkly-terminals-unavailable")).toBeNull();
    expect(screen.queryByTestId("settings-linkly-pairing-form")).toBeNull();

    await act(async () => {
      release();
      await loading;
    });
    expect(screen.getByTestId("settings-linkly-card-terminal-1")).toBeTruthy();
  });

  it("管理标签不启用支付；每条线路独立重新配对，切换清空输入", async () => {
    const port = new ScreenSettingsPort();
    port.linklySetup.multiTerminal = true;
    port.linklySetup.lineManagementSupported = true;
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(<SettingsScreen locale="zh" presenter={presenter} />);
    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    expect(screen.getByTestId("settings-square-location-load")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("settings-payment-tab-linkly"));
    expect(screen.queryByTestId("settings-square-location-load")).toBeNull();
    expect(presenter.getState().paymentProviderDraft).toBe("square");
    expect(screen.getAllByText("重新配对")).toHaveLength(2);
    await fireEvent.press(screen.getByTestId("settings-linkly-repair-terminal-1"));
    await fireEvent.changeText(screen.getByTestId("settings-linkly-pair-code"), "123456");
    await fireEvent.press(screen.getByTestId("settings-linkly-repair-terminal-2"));
    expect(within(screen.getByTestId("settings-linkly-card-terminal-1")).queryByTestId("settings-linkly-pair-code")).toBeNull();
    expect(within(screen.getByTestId("settings-linkly-card-terminal-2")).getByTestId("settings-linkly-pair-code").props.value).toBe("");
    await fireEvent.changeText(screen.getByTestId("settings-linkly-pair-code"), "765432");
    await fireEvent.press(screen.getByTestId("settings-payment-tab-square"));
    await fireEvent.press(screen.getByTestId("settings-payment-tab-linkly"));
    expect(screen.queryByTestId("settings-linkly-pair-code")).toBeNull();
    expect(port.linklyPairing.pairCalls).toEqual([]);
  });

  it("Linkly 行内重新配对输入新码，确认指定线路且不改绑定和提供方", async () => {
    const port = new ScreenSettingsPort();
    port.linklySetup.multiTerminal = true;
    port.linklySetup.ready = true;
    port.linklySetup.lineManagementSupported = true;
    const presenter = createPresenter(port);
    await presenter.load();
    const providerBefore = presenter.getState().paymentProviderDraft;
    const screen = await render(<SettingsScreen locale="zh" presenter={presenter} />);
    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    await fireEvent.press(screen.getByTestId("settings-payment-tab-linkly"));
    await fireEvent.press(screen.getByTestId("settings-linkly-repair-terminal-2"));
    expect(screen.getByText("重新配对：退货台 · Lane 2")).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId("settings-linkly-pair-code"), "12345");
    expect(screen.getByTestId("settings-linkly-pair").props.accessibilityState.disabled).toBe(true);
    await fireEvent.changeText(screen.getByTestId("settings-linkly-pair-code"), "654321");
    await fireEvent.press(screen.getByTestId("settings-linkly-pair"));
    expect(port.linklyPairing.pairCalls).toEqual([]);
    expect(screen.getByText("配对线路：退货台 · Lane 2")).toBeTruthy();
    expect(screen.getByTestId("settings-linkly-pairing-details")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("settings-confirm"));
    await screen.findByText("Linkly 终端已配对；状态已刷新");
    expect(port.linklyPairing.pairCalls).toEqual([{ environment: "Production", terminalId: "terminal-2", pairCode: "654321" }]);
    expect(port.linklySetup.selectedTerminalId).toBe("terminal-1");
    expect(presenter.getState().paymentProviderDraft).toBe(providerBefore);
    await fireEvent.press(screen.getByTestId("settings-linkly-repair-terminal-2"));
    expect(screen.getByTestId("settings-linkly-pair-code").props.value).toBe("");
    await fireEvent.changeText(screen.getByTestId("settings-linkly-pair-code"), "123456");
    await fireEvent.press(screen.getByTestId("settings-linkly-pair-cancel"));
    expect(screen.queryByTestId("settings-linkly-pair-code")).toBeNull();
    await fireEvent.press(screen.getByTestId("settings-linkly-repair-terminal-1"));
    expect(screen.getByTestId("settings-linkly-pair-code").props.value).toBe("");
    expect(port.linklyPairing.pairCalls).toHaveLength(1);
  });

  it.each([false, true])("云端线路已加载但旧健康检查不可用时仍可重新配对（请求失败：%s）", async (healthFailed) => {
    const port = new ScreenSettingsPort();
    port.linklySetup.multiTerminal = true;
    port.linklySetup.lineManagementSupported = true;
    port.linklySetup.selectedTerminalId = null;
    port.linklySetup.readState = async (environment) => {
      if (healthFailed) throw new Error("health unavailable");
      return { environment, storeCode: "STORE-01", deviceCode: "IPAD-01", isReady: false, checks: [] };
    };
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(<SettingsScreen locale="zh" presenter={presenter} />);
    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    await fireEvent.press(screen.getByTestId("settings-payment-tab-linkly"));
    await fireEvent.press(screen.getByTestId("settings-linkly-repair-terminal-1"));
    await fireEvent.changeText(screen.getByTestId("settings-linkly-pair-code"), "12345");
    expect(screen.getByTestId("settings-linkly-pair").props.accessibilityState.disabled).toBe(true);
    await fireEvent.changeText(screen.getByTestId("settings-linkly-pair-code"), "123456");
    expect(screen.getByTestId("settings-linkly-pair").props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(screen.getByTestId("settings-linkly-pair"));
    expect(screen.getByText("配对线路：前台 · Lane 1")).toBeTruthy();
    expect(port.linklyPairing.pairCalls).toEqual([]);
    expect(port.linklySetup.selectedTerminalId).toBeNull();
  });

  it("已展开配对表单在连接检测期间不能输入或提交，切换环境清空新码", async () => {
    const port = new ScreenSettingsPort();
    port.linklySetup.ready = true;
    port.linklySetup.lineManagementSupported = true;
    const originalTest = port.linklySetup.testTerminalConnection.bind(port.linklySetup);
    let finishTest: () => void = () => {};
    port.linklySetup.testTerminalConnection = async (...args) => {
      await new Promise<void>((resolve) => { finishTest = resolve; });
      return originalTest(...args);
    };
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(<SettingsScreen locale="zh" presenter={presenter} />);
    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    await fireEvent.press(screen.getByTestId("settings-payment-tab-linkly"));
    await fireEvent.press(screen.getByTestId("settings-linkly-repair-terminal-1"));
    await fireEvent.changeText(screen.getByTestId("settings-linkly-pair-code"), "123456");
    await fireEvent.press(screen.getByTestId("settings-linkly-connection-test-terminal-1"));
    expect(screen.getByTestId("settings-linkly-pair").props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId("settings-linkly-pair-code").props.editable).toBe(false);
    await fireEvent.press(screen.getByTestId("settings-linkly-pair"));
    expect(screen.queryByTestId("settings-confirmation")).toBeNull();
    finishTest();
    await waitFor(() => expect(screen.getByTestId("settings-linkly-pair").props.accessibilityState.disabled).toBe(false));
    await fireEvent.press(screen.getByTestId("settings-linkly-sandbox"));
    await waitFor(() => expect(screen.queryByTestId("settings-linkly-pair-code")).toBeNull());
    expect(port.linklyPairing.pairCalls).toEqual([]);
  });

  it("新配对码被拒绝后显示可操作原因并清空输入，不自动重放配对", async () => {
    const port = new ScreenSettingsPort();
    port.linklySetup.ready = true;
    port.linklySetup.lineManagementSupported = true;
    const pair = jest.spyOn(port.linklyPairing, "pair").mockRejectedValue(
      Object.assign(new Error("private upstream detail"), { code: "LINKLY_CLOUD_BACKEND_PAIR_REJECTED" }),
    );
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(<SettingsScreen locale="zh" presenter={presenter} />);
    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    await fireEvent.press(screen.getByTestId("settings-payment-tab-linkly"));
    await fireEvent.press(screen.getByTestId("settings-linkly-repair-terminal-1"));
    await fireEvent.changeText(screen.getByTestId("settings-linkly-pair-code"), "123456");
    await fireEvent.press(screen.getByTestId("settings-linkly-pair"));
    await fireEvent.press(screen.getByTestId("settings-confirm"));
    await screen.findByText("刷卡机未接受配对。请确认新码来自这台刷卡机且未过期，再输入新码。");
    expect(screen.getByTestId("settings-linkly-pair-code").props.value).toBe("");
    expect(screen.queryByText(/private upstream detail|LINKLY_CLOUD_BACKEND_PAIR_REJECTED/)).toBeNull();
    expect(pair).toHaveBeenCalledTimes(1);
  });

  it("Linkly 忙碌线路禁用检测及重新配对并显示等待说明", async () => {
    const port = new ScreenSettingsPort();
    port.linklySetup.ready = true;
    port.linklySetup.lineManagementSupported = true;
    port.linklySetup.busyTerminalId = "terminal-1";
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(<SettingsScreen locale="zh" presenter={presenter} />);
    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    await fireEvent.press(screen.getByTestId("settings-payment-tab-linkly"));
    for (const action of ["connection-test", "repair"]) {
      expect(screen.getByTestId(`settings-linkly-${action}-terminal-1`).props.accessibilityState.disabled).toBe(true);
    }
    expect(screen.getByTestId("settings-linkly-test-guidance-terminal-1").props.children)
      .toBe("线路正在交易、配对或检测保护中。请先完成当前操作，稍后刷新状态；不要连续点击测试。");
  });

  it("Linkly 检测保护错误说明原因且不把内部代码显示给收银员", async () => {
    const port = new ScreenSettingsPort();
    port.linklySetup.multiTerminal = true;
    port.linklySetup.ready = true;
    port.linklySetup.lineManagementSupported = true;
    port.linklySetup.testTerminalConnection = async () => {
      throw Object.assign(new Error("private detail"), { code: "LINKLY_CLOUD_TERMINAL_SESSION_ACTIVE" });
    };
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(<SettingsScreen locale="zh" presenter={presenter} />);
    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    await fireEvent.press(screen.getByTestId("settings-payment-tab-linkly"));
    await fireEvent.press(screen.getByTestId("settings-linkly-connection-test-terminal-2"));
    await screen.findByText("线路正在交易、配对或检测保护中。请先完成当前操作，稍后刷新状态；不要连续点击测试。");
    expect(screen.queryByText(/LINKLY_CLOUD_TERMINAL_SESSION_ACTIVE|private detail/)).toBeNull();
  });

  it("Linkly 线路管理显示设备码与单线路测试，并在本机替换旧线路前确认原子变更", async () => {
    const port = new ScreenSettingsPort();
    port.linklySetup.multiTerminal = true;
    port.linklySetup.ready = true;
    port.linklySetup.lineManagementSupported = true;
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");
    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    await fireEvent.press(screen.getByTestId("settings-payment-tab-linkly"));
    await screen.findByTestId("settings-linkly-terminal-terminal-2");

    expect(screen.getByText("已分配 POS：POS-01")).toBeTruthy();
    await fireEvent.press(
      screen.getByTestId("settings-linkly-terminal-terminal-2"),
    );
    expect(port.linklySetup.selectedTerminalId).toBe("terminal-1");
    await fireEvent.press(
      screen.getByTestId("settings-linkly-change-binding-terminal-2"),
    );
    expect(
      screen.getByTestId("settings-linkly-target-terminal-2-LEGACY-POS").props
        .accessibilityState.disabled,
    ).toBe(true);
    await fireEvent.press(
      screen.getByTestId("settings-linkly-connection-test-terminal-2"),
    );
    const friendlyCheckedAt = new Intl.DateTimeFormat("zh-CN", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date("2026-09-10T02:00:00Z"));
    await screen.findByText(`已连接 · ${friendlyCheckedAt}`);
    expect(
      presenter.getState().linklySetup?.logonTest.status,
    ).toBe("idle");

    await fireEvent.press(
      screen.getByTestId("settings-linkly-use-self-terminal-2"),
    );
    await screen.findByTestId("settings-confirmation");
    expect(
      screen.getByText(
        "将 退货台 · Lane 2 分配给 POS-01；原线路 前台 · Lane 1 会在同一事务中释放",
      ),
    ).toBeTruthy();
    expect(screen.getByTestId("settings-linkly-assignment-details").props.children)
      .toBe("原设备：未绑定\n目标设备：POS-01\n目标原线路：前台 · Lane 1\n只更改线路归属；保留刷卡机现有配对，无需重新输入 Pair Code。");
  });

  it("Linkly 转绑到无线路设备前明确显示原设备、目标设备与保留配对", async () => {
    const port = new ScreenSettingsPort();
    port.linklySetup.multiTerminal = true;
    port.linklySetup.ready = true;
    port.linklySetup.lineManagementSupported = true;
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");
    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    await fireEvent.press(screen.getByTestId("settings-payment-tab-linkly"));
    await fireEvent.press(screen.getByTestId("settings-linkly-change-binding-terminal-1"));
    await fireEvent.press(screen.getByTestId("settings-linkly-target-terminal-1-IPAD-02"));
    await screen.findByTestId("settings-confirmation");

    expect(screen.getByTestId("settings-linkly-assignment-details").props.children)
      .toBe("原设备：POS-01\n目标设备：IPAD-02\n目标原线路：无\n只更改线路归属；保留刷卡机现有配对，无需重新输入 Pair Code。");
    await fireEvent.press(screen.getByTestId("settings-confirm-cancel"));
    expect(port.linklySetup.selectedTerminalId).toBe("terminal-1");
  });

  it("Linkly 签到要求不误报离线，也不将其视为支付已就绪", async () => {
    const port = new ScreenSettingsPort();
    port.linklySetup.ready = true;
    port.linklySetup.lineManagementSupported = true;
    const originalTest = port.linklySetup.testTerminalConnection.bind(port.linklySetup);
    port.linklySetup.testTerminalConnection = async (...args) => ({
      ...await originalTest(...args), succeeded: false, status: "unreachable" as const,
      responseCode: "TF", message: "Terminal status was not confirmed.",
    });
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(<SettingsScreen locale="zh" presenter={presenter} />);
    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    await fireEvent.press(screen.getByTestId("settings-payment-tab-linkly"));
    await fireEvent.press(screen.getByTestId("settings-linkly-connection-test-terminal-1"));
    await screen.findByText(/^需要签到 ·/);
    expect(screen.getByTestId("settings-linkly-test-guidance-terminal-1").props.children)
      .toBe("上次检测提示需要签到。点击“测试可用性”查询当前状态，需要时会自动完成银行验证。");
    expect(screen.queryByText(/^无法连接/)).toBeNull();
    expect(presenter.getState().linklySetup?.logonTest.status).not.toBe("passed");
    port.testPaymentProvider = async () => {
      port.linklySetup.persistedHealthStatus = "Healthy";
      port.linklySetup.persistedHealthAt = "2026-09-10T02:01:00Z";
    };
    await fireEvent.press(screen.getByTestId("settings-linkly-test"));
    await screen.findByText("支付通道可用");
    expect(screen.queryByText(/^需要签到 ·/)).toBeNull();
    expect(screen.getByTestId("settings-payment-provider-linkly").props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(screen.getByTestId("settings-payment-provider-linkly"));
    expect(screen.getByTestId("settings-payment-save").props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(screen.getByTestId("settings-payment-save"));
    await screen.findByTestId("settings-confirmation");
    await fireEvent.press(screen.getByTestId("settings-confirm"));
    expect(port.savedPayments.at(-1)?.provider).toBe("linkly");
    expect(presenter.getState().paymentProvider).toBe("linkly");
  });

  it("Linkly Active 已就绪线路不受旧 health 失败影响，验证后启用与保存可用", async () => {
    const port = new ScreenSettingsPort();
    port.linklySetup.ready = true;
    port.linklySetup.multiTerminal = true;
    port.linklySetup.lineManagementSupported = true;
    port.linklySetup.readState = async () => { throw new Error("legacy health unavailable"); };
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(<SettingsScreen locale="zh" presenter={presenter} />);
    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    await fireEvent.press(screen.getByTestId("settings-payment-tab-linkly"));
    expect(screen.getByTestId("settings-linkly-test").props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(screen.getByTestId("settings-linkly-test"));
    expect(screen.getByTestId("settings-payment-provider-linkly").props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(screen.getByTestId("settings-payment-provider-linkly"));
    expect(screen.getByTestId("settings-payment-save").props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(screen.getByTestId("settings-payment-save"));
    await screen.findByTestId("settings-confirmation");
    await fireEvent.press(screen.getByTestId("settings-confirm"));
    expect(port.savedPayments.at(-1)?.provider).toBe("linkly");
    expect(presenter.getState().paymentProvider).toBe("linkly");
  });

  it("Linkly 验证超时显示结果未确认，不能误启用", async () => {
    const port = new ScreenSettingsPort();
    port.linklySetup.ready = true;
    port.linklySetup.lineManagementSupported = true;
    port.testPaymentProvider = async () => {
      throw Object.assign(new Error("private details"), { code: "LINKLY_TEST_UNCONFIRMED" });
    };
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(<SettingsScreen locale="zh" presenter={presenter} />);
    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    await fireEvent.press(screen.getByTestId("settings-payment-tab-linkly"));
    await fireEvent.press(screen.getByTestId("settings-linkly-test"));
    await screen.findByText("尚未确认刷卡机状态。若刷卡机已显示成功，请稍后再次测试可用性；系统会先查询签到状态。");
    expect(screen.getByTestId("settings-payment-provider-linkly").props.accessibilityState.disabled).toBe(true);
    expect(port.savedPayments).toEqual([]);
  });

  it("Linkly 持久健康 Healthy 与 Unhealthy 映射为本地化状态并格式化时间", async () => {
    const port = new ScreenSettingsPort();
    port.linklySetup.multiTerminal = true;
    port.linklySetup.ready = true;
    port.linklySetup.lineManagementSupported = true;
    port.linklySetup.persistedHealthStatus = "Healthy";
    port.linklySetup.persistedHealthAt = "2026-09-10T02:00:00Z";
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");
    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    await fireEvent.press(screen.getByTestId("settings-payment-tab-linkly"));
    const friendlyCheckedAt = new Intl.DateTimeFormat("zh-CN", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date("2026-09-10T02:00:00Z"));
    await screen.findByText(`已连接 · 上次测试：${friendlyCheckedAt}`);

    port.linklySetup.persistedHealthStatus = "Unhealthy";
    await fireEvent.press(screen.getByTestId("settings-linkly-refresh"));
    await screen.findByText(`检测未通过 · 上次测试：${friendlyCheckedAt}`);
  });

  it("Linkly 旧服务缺少线路版本时显示升级说明并隐藏所有线路写操作", async () => {
    const port = new ScreenSettingsPort();
    port.linklySetup.lineManagementSupported = false;
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");
    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    await screen.findByTestId("settings-linkly-line-management-unavailable");

    expect(
      screen.getByText("当前 Linkly 服务版本不支持线路管理，请先更新服务。"),
    ).toBeTruthy();
    expect(
      screen.queryByTestId("settings-linkly-use-self-terminal-1"),
    ).toBeNull();
  });

  it("Linkly Active 未选择终端时不默认高亮，并提示先选择再刷新测试", async () => {
    const port = new ScreenSettingsPort();
    port.linklySetup.multiTerminal = true;
    port.linklySetup.ready = false;
    port.linklySetup.selectedTerminalId = null;
    port.linklySetup.selectionRevision = 0;
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );

    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    expect(
      screen.getByText("选择这台 iPad 使用的刷卡机，测试通过后即可启用 Linkly。"),
    ).toBeTruthy();
    expect(screen.getByText("连接状态")).toBeTruthy();
    expect(screen.getByText("请先选择一台已就绪的 Linkly 刷卡机")).toBeTruthy();
    expect(
      screen.getByTestId("settings-linkly-terminal-terminal-1").props
        .accessibilityState.selected,
    ).toBe(false);
    expect(
      screen.getByTestId("settings-linkly-terminal-terminal-2").props
        .accessibilityState.selected,
    ).toBe(false);

    await fireEvent.press(
      screen.getByTestId("settings-linkly-terminal-terminal-1"),
    );
    expect(screen.getByText("配对目标")).toBeTruthy();
    expect(port.linklySetup.selectedTerminalId).toBeNull();
    expect(
      screen.getByTestId("settings-linkly-terminal-terminal-1").props
        .accessibilityState.selected,
    ).toBe(false);

    await fireEvent.press(
      screen.getByTestId("settings-linkly-terminal-terminal-2"),
    );
    await waitFor(() =>
      expect(port.linklySetup.selectedTerminalId).toBe("terminal-2"),
    );
    expect(screen.getByText("Linkly 刷卡机选择已保存")).toBeTruthy();
    expect(screen.queryByText("[linkly-terminal-selected]")).toBeNull();
    expect(
      screen.getByTestId("settings-linkly-terminal-terminal-2").props
        .accessibilityState.selected,
    ).toBe(true);
    port.linklySetup.ready = true;
    await fireEvent.press(screen.getByTestId("settings-linkly-refresh"));
    await waitFor(() =>
      expect(
        screen.getByTestId("settings-linkly-test").props.accessibilityState
          .disabled,
      ).toBe(false),
    );
    expect(
      screen.getByTestId("settings-payment-provider-linkly").props
        .accessibilityState.disabled,
    ).toBe(true);
    await fireEvent.press(screen.getByTestId("settings-linkly-test"));
    await waitFor(() =>
      expect(
        screen.getByTestId("settings-payment-provider-linkly").props
          .accessibilityState.disabled,
      ).toBe(false),
    );
  });

  it("Linkly 忙碌终端禁止切换", async () => {
    const port = new ScreenSettingsPort();
    port.linklySetup.multiTerminal = true;
    port.linklySetup.busyTerminalId = "terminal-2";
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );

    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    const busyTerminal = await screen.findByTestId(
      "settings-linkly-terminal-terminal-2",
    );
    expect(busyTerminal.props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(busyTerminal);

    expect(port.linklySetup.selectedTerminalId).toBe("terminal-1");
    expect(screen.getByText("正在处理其他交易")).toBeTruthy();
  });

  it("Linkly 配置无效或读取失败时设置页仍保持禁用", async () => {
    for (const blockerCode of [
      "LINKLY_CONFIGURATION_INVALID",
      "LINKLY_CONFIGURATION_LOAD_FAILED",
    ]) {
      const port = new ScreenSettingsPort();
      const current = snapshot();
      port.snapshotValue = {
        ...current,
        paymentProvider: null,
        linkly: {
          available: false,
          blockerCode,
          environment: "Production",
        },
      };
      const presenter = createPresenter(port);
      await presenter.load();
      const screen = await render(
        <SettingsScreen locale="zh" presenter={presenter} />,
      );
      await screen.findByTestId("settings-pane-content-general");

      await fireEvent.press(screen.getByTestId("settings-nav-payments"));
      await waitFor(() =>
        expect(
          screen.getByTestId("settings-pane-content-payments"),
        ).toBeTruthy(),
      );
      expect(
        screen.getByTestId("settings-payment-provider-linkly").props
          .accessibilityState.disabled,
      ).toBe(true);
      expect(
        screen.getByTestId("settings-linkly-test").props.accessibilityState
          .disabled,
      ).toBe(true);

      await fireEvent.press(
        screen.getByTestId("settings-payment-provider-linkly"),
      );
      expect(presenter.getState().paymentProviderDraft).toBeNull();
      screen.unmount();
    }
  });

  it("Linkly Backend Async 显示 health/配对状态，并把配对纳入确认后危险操作", async () => {
    const port = new ScreenSettingsPort();
    port.snapshotValue = {
      ...snapshot(),
      paymentProvider: null,
      linkly: {
        available: false,
        blockerCode: "LINKLY_CONFIGURATION_MISSING",
        environment: "Production",
      },
    };
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="en" presenter={presenter} />,
    );
    await fireEvent.press(screen.getByTestId("settings-nav-payments"));

    expect(screen.queryByText(/Runtime unavailable/)).toBeNull();
    expect(screen.getByTestId("settings-linkly-store-credentials")).toBeTruthy();
    expect(screen.getByText(/Connected.*STORE-01/)).toBeTruthy();
    expect(screen.getByTestId("settings-linkly-current-pairing")).toBeTruthy();
    expect(screen.getAllByText("Not paired").length).toBeGreaterThan(0);
    expect(screen.getByTestId("settings-linkly-backend-ready")).toBeTruthy();
    expect(screen.getByText("Not connected")).toBeTruthy();
    expect(screen.getByTestId("settings-linkly-refresh")).toBeTruthy();
    expect(screen.getByTestId("settings-linkly-pair-code")).toBeTruthy();
    expect(screen.getByText(/FUNC.*8880/)).toBeTruthy();

    await fireEvent.changeText(
      screen.getByTestId("settings-linkly-pair-code"),
      "123456",
    );
    expect(
      screen.getByTestId("settings-linkly-pair").props.accessibilityState
        .disabled,
    ).toBe(false);

    await fireEvent.press(screen.getByTestId("settings-linkly-pair"));
    expect(screen.getByTestId("settings-confirmation")).toBeTruthy();
    expect(port.linklyPairing.pairCalls).toEqual([]);
    await fireEvent.press(screen.getByTestId("settings-confirm"));

    await waitFor(() =>
      expect(port.linklyPairing.pairCalls).toEqual([
        {
          environment: "Production",
          terminalId: "terminal-1",
          pairCode: "123456",
        },
      ]),
    );
    expect(screen.getByTestId("settings-linkly-pair-code").props.value).toBe(
      "",
    );
    expect(screen.getByText(/Paired.*IPAD-01/)).toBeTruthy();
    expect(screen.getByText("Linkly terminal paired; status refreshed")).toBeTruthy();

    await fireEvent.press(screen.getByTestId("settings-linkly-test"));
    await waitFor(() =>
      expect(screen.getByText("Payment provider available")).toBeTruthy(),
    );
    await fireEvent.press(
      screen.getByTestId("settings-payment-provider-linkly"),
    );
    await fireEvent.press(screen.getByTestId("settings-payment-save"));
    await screen.findByTestId("settings-confirmation");
    await fireEvent.press(screen.getByTestId("settings-confirm"));
    await screen.findByText("Payment settings saved");
  });

  it("中文危险操作显示明确确认，确认后才调用端口", async () => {
    const port = new ScreenSettingsPort();
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    await fireEvent.changeText(
      screen.getByTestId("settings-api-address"),
      "https://staging.example.com/pos-api/",
    );
    await fireEvent.press(screen.getByTestId("settings-api-request-change"));

    await waitFor(() =>
      expect(screen.getByTestId("settings-confirmation")).toBeTruthy(),
    );
    expect(
      screen.getByTestId("settings-confirmation-modal").props.visible,
    ).toBe(true);
    expect(
      screen.getByTestId("settings-nav-payments").props.accessibilityState
        .disabled,
    ).toBe(true);
    expect(screen.getByText(/待同步数据.*不会被清除/)).toBeTruthy();
    expect(port.apiAddresses).toEqual([]);

    await fireEvent.press(screen.getByTestId("settings-confirm"));
    await waitFor(() =>
      expect(port.apiAddresses).toEqual([
        "https://staging.example.com/pos-api",
      ]),
    );
    await waitFor(() =>
      expect(presenter.getState().statusCode).toBe("api-address-saved"),
    );
    expect(
      screen.getByText("API 地址已保存；运行时必须按适配器指引重新建立。"),
    ).toBeTruthy();
    expect(
      screen.queryByText(
        "API address saved. The runtime must reconnect as directed by its adapter.",
      ),
    ).toBeNull();
  });

  it("外设与硬件测试页可扫描/连接打印机并测试打印、扫码和客显", async () => {
    const port = new ScreenSettingsPort();
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(<SettingsScreen presenter={presenter} />);
    await screen.findByTestId("settings-pane-content-general");

    await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));

    await fireEvent.press(screen.getByTestId("settings-peripheral-tab-printer"));
    await screen.findByTestId("settings-pane-content-peripherals");
    await fireEvent.press(screen.getByTestId("settings-printer-scan"));
    await waitFor(() =>
      expect(presenter.getState().statusCode).toBe("printer-scan-finished"),
    );
    expect(
      screen.getByTestId("settings-printer-picker-modal").props.visible,
    ).toBe(true);
    await screen.findByTestId("settings-printer-device-printer-2");
    await fireEvent.press(
      screen.getByTestId("settings-printer-connect-printer-2"),
    );
    await waitFor(() =>
      expect(presenter.getState().statusCode).toBe("printer-connected"),
    );
    expect(port.connectedPrinters).toEqual(["printer-2"]);
    expect(screen.getByText("Printer connected and saved")).toBeTruthy();

    await fireEvent.press(screen.getByTestId("settings-nav-hardware"));
    await screen.findByTestId("settings-pane-content-hardware");
    await fireEvent.press(screen.getByTestId("settings-hardware-printer"));
    await waitFor(() =>
      expect(presenter.getState().statusCode).toBe("printer-test-passed"),
    );
    await fireEvent.press(screen.getByTestId("settings-hardware-scanner"));
    await waitFor(() =>
      expect(presenter.getState().statusCode).toBe("scanner-test-passed"),
    );
    await fireEvent.press(screen.getByTestId("settings-hardware-display"));
    await waitFor(() =>
      expect(presenter.getState().statusCode).toBe("display-test-passed"),
    );

    expect(port.printerTests).toBe(1);
    expect(port.scannerTests).toBe(1);
    expect(port.displayTests).toBe(1);
    expect(screen.getByText("••••0001 · 12 chars")).toBeTruthy();
    expect(screen.queryByText("930000000001")).toBeNull();
  });

  it("已保存打印机可独立测试钱箱并清除，按钮按设备与钱箱设置启用", async () => {
    const port = new ScreenSettingsPort();
    const current = snapshot();
    port.snapshotValue = {
      ...current,
      printer: {
        ...current.printer,
        drawerEnabled: true,
        peripheralId: "printer-1",
      },
    };
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");
    await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));
    await fireEvent.press(screen.getByTestId("settings-peripheral-tab-printer"));

    const drawerTest = screen.getByTestId("settings-drawer-test");
    const clearSavedPrinter = screen.getByTestId(
      "settings-printer-clear-saved",
    );
    expect(screen.getByText("测试钱箱")).toBeTruthy();
    expect(screen.getByText("清除已保存打印机")).toBeTruthy();
    expect(drawerTest.props.accessibilityState.disabled).toBe(false);
    expect(clearSavedPrinter.props.accessibilityState.disabled).toBe(false);
    expect(StyleSheet.flatten(drawerTest.props.style).minHeight).toBeGreaterThanOrEqual(
      SETTINGS_MIN_TOUCH_TARGET,
    );

    await fireEvent.press(drawerTest);
    await waitFor(() => expect(port.cashDrawerTests).toBe(1));
    await waitFor(() =>
      expect(presenter.getState().statusCode).toBe("cash-drawer-test-passed"),
    );
    expect(screen.getByText("钱箱测试指令已发送")).toBeTruthy();
    await fireEvent.press(clearSavedPrinter);
    await waitFor(() => expect(port.clearedPrinterSettings).toBe(1));
    await waitFor(() =>
      expect(presenter.getState().statusCode).toBe("printer-cleared"),
    );
    expect(screen.getByText("已清除保存的打印机")).toBeTruthy();
    expect(presenter.getState().printer.peripheralId).toBeNull();
    expect(presenter.getState().hardware.printerStatus).toBe("connected");
  });

  it("钱箱未启用时阻止测试，但仍允许清除已有打印机", async () => {
    const port = new ScreenSettingsPort();
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="en" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");
    await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));
    await fireEvent.press(screen.getByTestId("settings-peripheral-tab-printer"));

    expect(
      screen.getByTestId("settings-drawer-test").props.accessibilityState
        .disabled,
    ).toBe(true);
    expect(
      screen.getByTestId("settings-printer-clear-saved").props
        .accessibilityState.disabled,
    ).toBe(false);
  });

  it("没有已保存打印机时同时阻止钱箱测试与清除", async () => {
    const port = new ScreenSettingsPort();
    const current = snapshot();
    port.snapshotValue = {
      ...current,
      printer: {
        ...current.printer,
        drawerEnabled: false,
        peripheralId: null,
      },
    };
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="en" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");
    await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));
    await fireEvent.press(screen.getByTestId("settings-peripheral-tab-printer"));

    expect(
      screen.getByTestId("settings-drawer-test").props.accessibilityState
        .disabled,
    ).toBe(true);
    expect(
      screen.getByTestId("settings-printer-clear-saved").props
        .accessibilityState.disabled,
    ).toBe(true);
  });

  it("外设页：组合根给了重复读码过滤设置才显示调节卡片，点「加长」立即保存", async () => {
    const port = new ScreenSettingsPort();
    const presenter = createPresenter(port);
    await presenter.load();
    const withoutSetting = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await withoutSetting.findByTestId("settings-pane-content-general");
    await fireEvent.press(withoutSetting.getByTestId("settings-nav-peripherals"));
    expect(withoutSetting.queryByTestId("settings-scan-repeat-window")).toBeNull();
    await withoutSetting.unmount();

    const saved: number[] = [];
    const scanRepeatWindow = new ScanRepeatWindowSetting({
      load: async () => null,
      save: async (value) => {
        saved.push(value);
      },
    });
    const screen = await render(
      <SettingsScreen
        locale="zh"
        presenter={presenter}
        scanRepeatWindow={scanRepeatWindow}
      />,
    );
    // 同一个 presenter 已停在外设页，重新渲染后直接就是外设页。
    await fireEvent.press(await screen.findByTestId("settings-nav-peripherals"));
    await screen.findByTestId("settings-pane-content-peripherals");
    expect(screen.getByText("扫码枪重复读码过滤")).toBeTruthy();
    // 过滤对三种连接方式都生效，标题旁标明适用范围。
    expect(
      within(screen.getByTestId("settings-scan-repeat-window-scope")).getByText(
        "所有连接方式",
      ),
    ).toBeTruthy();
    expect(
      screen.getByTestId("settings-scan-repeat-window-value").props.children,
    ).toBe("600 毫秒");
    const increase = screen.getByTestId("settings-scan-repeat-window-increase");
    expect(increase.props.accessibilityLabel).toBe("加长过滤时间");
    expect(
      StyleSheet.flatten(increase.props.style).minHeight,
    ).toBeGreaterThanOrEqual(SETTINGS_MIN_TOUCH_TARGET);
    await fireEvent.press(increase);
    await waitFor(() => expect(saved).toEqual([700]));
    expect(
      screen.getByTestId("settings-scan-repeat-window-value").props.children,
    ).toBe("700 毫秒");
  });

  it("扫描框显示附近全部 BLE 设备、固定操作区并保留 printer001 双语推荐目标", async () => {
    const port = new ScreenSettingsPort();
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="en" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));

    await fireEvent.press(screen.getByTestId("settings-peripheral-tab-printer"));
    await fireEvent.press(screen.getByTestId("settings-printer-scan"));
    await screen.findByTestId("settings-printer-device-printer001");

    expect(screen.getByText("Bluetooth LE printers")).toBeTruthy();
    expect(
      screen.getByText(
        /Only nearby Bluetooth Low Energy devices are listed.*printer001 is the recommended Bluetooth target/,
      ),
    ).toBeTruthy();
    expect(screen.getAllByText("Name")).toHaveLength(3);
    expect(screen.getAllByText("Device address")).toHaveLength(3);
    expect(
      screen.getByTestId("settings-printer-device-name-printer001").props
        .children,
    ).toBe("Xprinter N160");
    expect(
      screen.getByTestId("settings-printer-device-address-printer001").props
        .children,
    ).toBe("printer001");
    expect(screen.getByText("Recommended target · printer001")).toBeTruthy();
    expect(screen.getByText("Backup Xprinter")).toBeTruthy();
    expect(screen.getByText("Stockroom temperature sensor")).toBeTruthy();

    const deviceList = screen.getByTestId("settings-printer-device-list");
    expect(deviceList.props.scrollEnabled).not.toBe(false);
    expect(StyleSheet.flatten(deviceList.props.style).flexShrink).toBe(1);
    expect(screen.getByTestId("settings-printer-picker-header")).toBeTruthy();
    expect(screen.getByTestId("settings-printer-picker-actions")).toBeTruthy();

    const preferredTag = screen.getByTestId(
      "settings-printer-preferred-printer001",
    );
    expect(
      StyleSheet.flatten(preferredTag.props.style).fontSize,
    ).toBeLessThanOrEqual(12);

    const otherPrinterAction = screen.getByTestId(
      "settings-printer-connect-printer-2",
    );
    expect(otherPrinterAction.props.accessibilityState.disabled).toBe(false);
    expect(
      StyleSheet.flatten(otherPrinterAction.props.style).minHeight,
    ).toBeGreaterThanOrEqual(SETTINGS_MIN_TOUCH_TARGET);
    expect(screen.getAllByText("Connect & Save")).toHaveLength(3);

    screen.unmount();
    const chinesePresenter = createPresenter(new ScreenSettingsPort());
    await chinesePresenter.load();
    const chineseScreen = await render(
      <SettingsScreen locale="zh" presenter={chinesePresenter} />,
    );
    await chineseScreen.findByTestId("settings-pane-content-general");
    await fireEvent.press(
      chineseScreen.getByTestId("settings-nav-peripherals"),
    );
    await fireEvent.press(
      chineseScreen.getByTestId("settings-peripheral-tab-printer"),
    );
    await fireEvent.press(chineseScreen.getByTestId("settings-printer-scan"));
    await chineseScreen.findByText("推荐目标");
    expect(chineseScreen.getByText("低功耗蓝牙打印机")).toBeTruthy();
    expect(chineseScreen.getAllByText("名称")).toHaveLength(3);
    expect(chineseScreen.getAllByText("设备地址")).toHaveLength(3);
    expect(
      chineseScreen.getByText(
        /只列出附近的低功耗蓝牙设备.*printer001 是推荐的蓝牙目标/,
      ),
    ).toBeTruthy();
    expect(chineseScreen.getAllByText("连接并保存")).toHaveLength(3);
  });

  it("蓝牙扫描没有发现附近设备时仍弹出结果框并提供重扫提示", async () => {
    const port = new ScreenSettingsPort();
    port.printerDevices = [];
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));

    await fireEvent.press(screen.getByTestId("settings-peripheral-tab-printer"));
    await fireEvent.press(screen.getByTestId("settings-printer-scan"));

    expect(
      screen.getByTestId("settings-printer-picker-modal").props.visible,
    ).toBe(true);
    expect(
      await screen.findByText(/未发现低功耗蓝牙打印机.*蓝牙已开启/),
    ).toBeTruthy();
    expect(screen.getByTestId("settings-printer-picker-rescan")).toBeTruthy();
    expect(screen.queryByText("连接并保存")).toBeNull();
  });

  it("通用扫描失败只显示错误，不同时显示成功空结果", async () => {
    const port = new ScreenSettingsPort();
    port.printerScanError = new Error("generic scan failure");
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="en" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));

    await fireEvent.press(screen.getByTestId("settings-peripheral-tab-printer"));
    await fireEvent.press(screen.getByTestId("settings-printer-scan"));

    await waitFor(() =>
      expect(presenter.getState().statusCode).toBe("printer-scan-failed"),
    );
    expect(screen.getAllByText("Printer scan failed")).toHaveLength(2);
    expect(
      screen.queryByText(
        /No (?:compatible printer|nearby Bluetooth devices|printers|.*printer) found/,
      ),
    ).toBeNull();
    expect(screen.queryByTestId("settings-printer-device-list")).toBeNull();
  });

  it("蓝牙权限缺失时显示明确引导并可直接前往系统设置", async () => {
    const openSettings = jest
      .spyOn(Linking, "openSettings")
      .mockResolvedValue(undefined);
    const port = new ScreenSettingsPort();
    port.printerScanError = Object.assign(
      new Error("Bluetooth permission required"),
      { code: "PRINTER_BLUETOOTH_PERMISSION_REQUIRED" },
    );
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));

    await fireEvent.press(screen.getByTestId("settings-peripheral-tab-printer"));
    await fireEvent.press(screen.getByTestId("settings-printer-scan"));

    await waitFor(() =>
      expect(presenter.getState().statusCode).toBe(
        "printer-bluetooth-permission-required",
      ),
    );
    expect(
      screen.getByText(
        "请在 iPad 系统设置中允许 HB POS 使用蓝牙，然后返回应用重新扫描。",
      ),
    ).toBeTruthy();
    expect(
      screen.queryByText(/未发现(?:兼容打印机|附近的蓝牙设备|.*打印机)/),
    ).toBeNull();

    await fireEvent.press(
      screen.getByTestId("settings-printer-open-system-settings"),
    );
    expect(openSettings).toHaveBeenCalledTimes(1);
  });

  it("蓝牙关闭时提示开启蓝牙且不会误导用户修改应用权限", async () => {
    const port = new ScreenSettingsPort();
    port.printerScanError = Object.assign(new Error("Bluetooth powered off"), {
      code: "PRINTER_BLUETOOTH_POWERED_OFF",
    });
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));

    await fireEvent.press(screen.getByTestId("settings-peripheral-tab-printer"));
    await fireEvent.press(screen.getByTestId("settings-printer-scan"));

    await waitFor(() =>
      expect(presenter.getState().statusCode).toBe(
        "printer-bluetooth-powered-off",
      ),
    );
    expect(screen.getAllByText("蓝牙已关闭，请开启后重新扫描")).toHaveLength(2);
    expect(
      screen.queryByTestId("settings-printer-open-system-settings"),
    ).toBeNull();
  });

  it("安卓的经典蓝牙打印机标出配对状态，未配对时引导去系统蓝牙设置", async () => {
    const platform = jest.replaceProperty(Platform, "OS", "android");
    const sendIntent = jest.spyOn(Linking, "sendIntent").mockResolvedValue(undefined);
    const port = new ScreenSettingsPort();
    port.printerDevices = [
      {
        id: "spp:AA:BB:CC:DD:EE:01",
        name: "Printer A",
        preferred: false,
        transport: "bluetooth-classic",
        paired: true,
      },
      {
        id: "spp:AA:BB:CC:DD:EE:02",
        name: "Printer B",
        preferred: false,
        transport: "bluetooth-classic",
        paired: false,
      },
      {
        id: "ble:AA:BB:CC:DD:EE:03",
        name: "Printer C",
        preferred: false,
        transport: "bluetooth-le",
      },
    ];
    port.printerConnectionError = Object.assign(new Error("pair first"), {
      code: "PRINTER_SPP_PAIRING_REQUIRED",
    });
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(<SettingsScreen locale="zh" presenter={presenter} />);
    await screen.findByTestId("settings-pane-content-general");
    await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));
    await fireEvent.press(screen.getByTestId("settings-peripheral-tab-printer"));

    // 当前保存的是低功耗蓝牙打印机：在它的磁贴里搜索，只列低功耗蓝牙，不混进经典蓝牙。
    await fireEvent.press(screen.getByTestId("settings-printer-scan"));
    await screen.findByTestId("settings-printer-device-ble:AA:BB:CC:DD:EE:03");
    expect(screen.getByText("低功耗蓝牙打印机")).toBeTruthy();
    expect(
      screen.queryByTestId("settings-printer-device-spp:AA:BB:CC:DD:EE:01"),
    ).toBeNull();
    await fireEvent.press(screen.getByTestId("settings-printer-picker-close"));

    // 切到「经典蓝牙」磁贴：在用的不是这一种，先提示会替换当前这台，再给入口。
    await fireEvent.press(screen.getByTestId("settings-printer-connection-spp"));
    expect(screen.getByTestId("settings-printer-connection-unused")).toBeTruthy();
    expect(
      within(screen.getByTestId("settings-printer-replace-notice")).getByText(
        /只保存一台小票打印机.*低功耗蓝牙 · printer-1/u,
      ),
    ).toBeTruthy();
    // 测试与清除只在在用的那张卡上。
    expect(screen.queryByTestId("settings-printer-test")).toBeNull();
    expect(screen.queryByTestId("settings-printer-clear-saved")).toBeNull();

    await fireEvent.press(screen.getByTestId("settings-printer-scan"));
    await screen.findByTestId("settings-printer-device-spp:AA:BB:CC:DD:EE:01");
    expect(screen.getByText("经典蓝牙打印机")).toBeTruthy();
    expect(screen.getByText(/需先在.*蓝牙设置里配对才能连接/u)).toBeTruthy();
    expect(
      screen.queryByTestId("settings-printer-device-ble:AA:BB:CC:DD:EE:03"),
    ).toBeNull();
    const pairing = (id: string) =>
      within(
        screen.getByTestId(`settings-printer-device-pairing-${id}`),
      );
    expect(pairing("spp:AA:BB:CC:DD:EE:01").getByText("已配对")).toBeTruthy();
    expect(pairing("spp:AA:BB:CC:DD:EE:02").getByText("未配对")).toBeTruthy();

    // 未配对的那一行不给「连接」，直接给去系统蓝牙设置的入口。
    expect(
      screen.queryByTestId("settings-printer-connect-spp:AA:BB:CC:DD:EE:02"),
    ).toBeNull();
    await fireEvent.press(
      screen.getByTestId("settings-printer-pair-spp:AA:BB:CC:DD:EE:02"),
    );
    expect(sendIntent).toHaveBeenCalledWith("android.settings.BLUETOOTH_SETTINGS");
    expect(port.connectedPrinters).toEqual([]);

    // 扫描之后配对被取消：原生层仍会拒绝，沿用原来的提示与入口，设备列表留着。
    sendIntent.mockClear();
    await fireEvent.press(
      screen.getByTestId("settings-printer-connect-spp:AA:BB:CC:DD:EE:01"),
    );
    await waitFor(() =>
      expect(presenter.getState().statusCode).toBe("printer-pairing-required"),
    );
    expect(
      screen.getByTestId("settings-printer-device-spp:AA:BB:CC:DD:EE:01"),
    ).toBeTruthy();
    await fireEvent.press(
      screen.getByTestId("settings-printer-open-bluetooth-settings"),
    );
    expect(sendIntent).toHaveBeenCalledWith("android.settings.BLUETOOTH_SETTINGS");
    sendIntent.mockRestore();
    platform.restore();
  });

  it("外设分区默认停在扫码枪页签，三个页签各只显示自己的内容", async () => {
    const port = new ScreenSettingsPort();
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="en" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");
    await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));

    const selected = (tab: string) =>
      screen.getByTestId(`settings-peripheral-tab-${tab}`).props
        .accessibilityState.selected;
    expect(selected("scanner")).toBe(true);
    expect(screen.getByText("Scanner")).toBeTruthy();
    expect(screen.getByText("Printer")).toBeTruthy();
    expect(screen.getByText("Customer display")).toBeTruthy();
    // 没有蓝牙扫码枪服务时只有键盘模式这一种可用，详情卡带一次测试读码。
    expect(screen.getByTestId("settings-keyboard-scanner-card")).toBeTruthy();
    expect(
      within(screen.getByTestId("settings-scanner-status")).getByText("Ready"),
    ).toBeTruthy();
    expect(screen.getByTestId("settings-scanner-test")).toBeTruthy();
    expect(screen.queryByTestId("settings-printer-scan")).toBeNull();
    expect(screen.queryByTestId("settings-display-enabled")).toBeNull();

    await fireEvent.press(screen.getByTestId("settings-peripheral-tab-printer"));
    expect(selected("printer")).toBe(true);
    expect(screen.getByText("Receipt printer · Bluetooth LE")).toBeTruthy();
    expect(screen.getByText("Receipt & cash drawer")).toBeTruthy();
    // 开关叫「自动打印」并在卡片标题下说明它管哪些出票：只写「打印」看不出现金不自动出票、手动重打不受影响。
    // 退款、分期、礼券、日结的小票一律出票，不归这个开关管，说明里要写明。
    expect(screen.getByText("Auto print")).toBeTruthy();
    expect(
      screen.getByText(/print automatically after card payments and cash in\/out/),
    ).toBeTruthy();
    expect(
      screen.getByText(/Refund, lay-by, voucher and daily close receipts always print/),
    ).toBeTruthy();
    expect(screen.getByTestId("settings-printer-footer")).toBeTruthy();
    expect(screen.queryByTestId("settings-scanner-test")).toBeNull();

    await fireEvent.press(screen.getByTestId("settings-peripheral-tab-display"));
    expect(selected("display")).toBe(true);
    expect(screen.getByTestId("settings-display-enabled")).toBeTruthy();
    expect(screen.getByTestId("settings-display-test")).toBeTruthy();
    expect(screen.queryByTestId("settings-printer-footer")).toBeNull();
  });

  it("键盘模式扫码枪：点「等待一次扫码」后显示读到的码", async () => {
    const port = new ScreenSettingsPort();
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");
    await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));

    expect(
      screen.getByTestId("settings-scanner-last-test-scan").props.children,
    ).toBe("—");
    await fireEvent.press(screen.getByTestId("settings-scanner-test"));
    await waitFor(() =>
      expect(presenter.getState().statusCode).toBe("scanner-test-passed"),
    );
    expect(
      screen.getByTestId("settings-scanner-last-test-scan").props.children,
    ).toBe(presenter.getState().hardware.lastScannerValue);
    expect(presenter.getState().hardware.lastScannerValue).not.toBeNull();
  });

  it("外设页显示键盘模式卡片时打开扫码接收，切走即释放，回硬件测试页仍可用", async () => {
    const presenter = createPresenter(new ScreenSettingsPort());
    await presenter.load();
    const scanner = new HidScannerRouter();
    const routed: string[] = [];
    scanner.subscribeRouted((event) => {
      if (event.context === "dialog") routed.push(event.value);
    });
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} scanner={scanner} />,
    );
    await screen.findByTestId("settings-pane-content-general");
    const hiddenInputs = () =>
      screen.container.queryAll(
        (node) => node.props.caretHidden === true && node.props.editable === true,
      );
    expect(hiddenInputs()).toHaveLength(0);

    await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));
    expect(hiddenInputs()).toHaveLength(1);
    await fireEvent(hiddenInputs()[0]!, "focus");
    expect(scanner.getCaptureStatus()).toBe("capturing");
    await fireEvent(hiddenInputs()[0]!, "submitEditing", {
      nativeEvent: { text: "9528503822011" },
    });
    expect(routed).toEqual(["9528503822011"]);

    await fireEvent.press(screen.getByTestId("settings-peripheral-tab-printer"));
    expect(hiddenInputs()).toHaveLength(0);
    expect(scanner.getCaptureStatus()).toBe("inactive");

    await fireEvent.press(screen.getByTestId("settings-nav-hardware"));
    expect(hiddenInputs()).toHaveLength(1);
  });

  it("iPad 上 USB 与经典蓝牙磁贴灰掉并写明仅安卓平板支持", async () => {
    const port = new ScreenSettingsPort();
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");
    await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));

    // 扫码枪：经典蓝牙串口只有安卓平板有，iPad 上灰掉。
    const sppScannerTile = screen.getByTestId("settings-scanner-connection-spp");
    expect(sppScannerTile.props.accessibilityState.disabled).toBe(true);
    expect(
      within(
        screen.getByTestId("settings-scanner-connection-spp-status"),
      ).getByText("仅安卓平板支持"),
    ).toBeTruthy();

    await fireEvent.press(screen.getByTestId("settings-peripheral-tab-printer"));
    for (const connection of ["usb", "spp"]) {
      const tile = screen.getByTestId(`settings-printer-connection-${connection}`);
      expect(tile.props.accessibilityState.disabled).toBe(true);
      expect(
        within(
          screen.getByTestId(`settings-printer-connection-${connection}-status`),
        ).getByText("仅安卓平板支持"),
      ).toBeTruthy();
      // 灰掉的磁贴点了没有反应，仍停在低功耗蓝牙。
      await fireEvent.press(tile);
      expect(screen.getByText("小票打印机 · 低功耗蓝牙")).toBeTruthy();
    }
    const bleTile = screen.getByTestId("settings-printer-connection-ble");
    expect(bleTile.props.accessibilityState.disabled).toBe(false);
    expect(bleTile.props.accessibilityState.checked).toBe(true);
  });

  it("打印机磁贴：在用的那块显示连接状态，没保存打印机时都是未设置并给出三步引导", async () => {
    const platform = jest.replaceProperty(Platform, "OS", "android");
    const port = new ScreenSettingsPort();
    const current = snapshot();
    port.snapshotValue = {
      ...current,
      printer: { ...current.printer, peripheralId: "usb:0483-5743" },
    };
    usePosShellStore.getState().setPrinter("ready");
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");
    await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));
    await fireEvent.press(screen.getByTestId("settings-peripheral-tab-printer"));

    const tileStatus = (connection: string) =>
      within(
        screen.getByTestId(`settings-printer-connection-${connection}-status`),
      );
    // 设备 ID 以 usb: 开头：进入页签默认选中 USB 磁贴。
    expect(
      screen.getByTestId("settings-printer-connection-usb").props
        .accessibilityState.checked,
    ).toBe(true);
    expect(tileStatus("usb").getByText("已连接")).toBeTruthy();
    expect(tileStatus("ble").getByText("未使用")).toBeTruthy();
    expect(tileStatus("spp").getByText("未使用")).toBeTruthy();
    expect(screen.getByText("小票打印机 · USB 连接线")).toBeTruthy();
    expect(screen.getByText("搜索 USB 打印机")).toBeTruthy();
    expect(
      screen.getByTestId("settings-peripheral-tab-printer-dot-good"),
    ).toBeTruthy();

    // 断电 / 拔线：磁贴变未连接，页签圆点变成提醒。
    await act(async () => usePosShellStore.getState().setPrinter("disconnected"));
    expect(tileStatus("usb").getByText("未连接")).toBeTruthy();
    expect(
      screen.getByTestId("settings-peripheral-tab-printer-dot-attention"),
    ).toBeTruthy();

    // 手输设备 ID 把前缀改成 spp:，选中的磁贴跟过去，输入框还在。
    await fireEvent.changeText(
      screen.getByTestId("settings-printer-id"),
      "spp:AA:BB:CC:DD:EE:01",
    );
    expect(
      screen.getByTestId("settings-printer-connection-spp").props
        .accessibilityState.checked,
    ).toBe(true);
    expect(screen.getByTestId("settings-printer-id").props.value).toBe(
      "spp:AA:BB:CC:DD:EE:01",
    );

    // 清空设备 ID：三块都是未设置，详情卡给三步引导，测试钱箱与清除禁用。
    await fireEvent.changeText(screen.getByTestId("settings-printer-id"), "");
    for (const connection of ["usb", "ble", "spp"]) {
      expect(tileStatus(connection).getByText("未设置")).toBeTruthy();
    }
    expect(
      within(screen.getByTestId("settings-printer-status")).getByText(
        "未保存打印机",
      ),
    ).toBeTruthy();
    expect(screen.getByTestId("settings-printer-steps")).toBeTruthy();
    expect(
      screen.getByTestId("settings-drawer-test").props.accessibilityState
        .disabled,
    ).toBe(true);
    expect(
      screen.getByTestId("settings-printer-clear-saved").props
        .accessibilityState.disabled,
    ).toBe(true);
    expect(
      screen.queryByTestId("settings-peripheral-tab-printer-dot-attention"),
    ).toBeNull();
    platform.restore();
  });

  it("打印机连接失败后设备列表留着，失败原因显示在列表上方，可以直接再点一次", async () => {
    const port = new ScreenSettingsPort();
    port.printerConnectionFailure = true;
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="en" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");
    await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));
    await fireEvent.press(screen.getByTestId("settings-peripheral-tab-printer"));
    await fireEvent.press(screen.getByTestId("settings-printer-scan"));
    await screen.findByTestId("settings-printer-device-printer001");

    await fireEvent.press(
      screen.getByTestId("settings-printer-connect-printer001"),
    );
    await waitFor(() =>
      expect(presenter.getState().statusCode).toBe("printer-connect-failed"),
    );
    expect(
      screen.getByTestId("settings-printer-picker-modal").props.visible,
    ).toBe(true);
    expect(
      within(screen.getByTestId("settings-printer-picker-error")).getByText(
        "Printer connection failed; settings were not saved",
      ),
    ).toBeTruthy();
    expect(screen.getByText(/switched on and near the/u)).toBeTruthy();
    expect(screen.getByTestId("settings-printer-device-list")).toBeTruthy();

    // 打印机开机后不用重新搜索，直接再点一次就连上。
    port.printerConnectionFailure = false;
    await fireEvent.press(
      screen.getByTestId("settings-printer-connect-printer001"),
    );
    await waitFor(() =>
      expect(presenter.getState().statusCode).toBe("printer-connected"),
    );
    expect(port.connectedPrinters).toEqual(["printer001"]);
    expect(screen.queryByTestId("settings-printer-picker")).toBeNull();
  });

  it("连接失败与已连接但保存失败显示不同的本地化状态", async () => {
    const connectionFailurePort = new ScreenSettingsPort();
    connectionFailurePort.printerConnectionFailure = true;
    const connectionFailurePresenter = createPresenter(connectionFailurePort);
    await connectionFailurePresenter.load();
    const chineseScreen = await render(
      <SettingsScreen
        locale="zh"
        presenter={connectionFailurePresenter}
      />,
    );
    await chineseScreen.findByTestId("settings-pane-content-general");
    await fireEvent.press(
      chineseScreen.getByTestId("settings-nav-peripherals"),
    );
    await fireEvent.press(
      chineseScreen.getByTestId("settings-peripheral-tab-printer"),
    );
    await fireEvent.press(chineseScreen.getByTestId("settings-printer-scan"));
    await chineseScreen.findByTestId("settings-printer-device-printer001");
    await fireEvent.press(
      chineseScreen.getByTestId("settings-printer-connect-printer001"),
    );
    await waitFor(() =>
      expect(connectionFailurePresenter.getState().statusCode).toBe(
        "printer-connect-failed",
      ),
    );
    expect(
      chineseScreen.getAllByText("打印机连接失败，设置未保存"),
    ).toHaveLength(2);

    chineseScreen.unmount();
    const saveFailurePort = new ScreenSettingsPort();
    saveFailurePort.printerSettingsSaveFailure = true;
    const saveFailurePresenter = createPresenter(saveFailurePort);
    await saveFailurePresenter.load();
    const englishScreen = await render(
      <SettingsScreen locale="en" presenter={saveFailurePresenter} />,
    );
    await englishScreen.findByTestId("settings-pane-content-general");
    await fireEvent.press(englishScreen.getByTestId("settings-nav-peripherals"));
    await fireEvent.press(englishScreen.getByTestId("settings-peripheral-tab-printer"));
    await fireEvent.press(englishScreen.getByTestId("settings-printer-scan"));
    await englishScreen.findByTestId("settings-printer-device-printer001");
    await fireEvent.press(
      englishScreen.getByTestId("settings-printer-connect-printer001"),
    );
    await waitFor(() =>
      expect(saveFailurePresenter.getState().statusCode).toBe(
        "printer-connected-save-failed",
      ),
    );
    expect(
      englishScreen.getAllByText(
        "Printer connected, but settings could not be saved",
      ),
    ).toHaveLength(2);
    expect(saveFailurePort.connectedPrinters).toEqual(["printer001"]);
  });

  it("打印测试结果 unknown 使用稳定状态文案且不自动重试", async () => {
    const port = new ScreenSettingsPort();
    port.printerTestError = Object.assign(
      new Error("ambiguous native print result"),
      { code: "SETTINGS_PRINTER_TEST_OUTCOME_UNKNOWN" },
    );
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");
    await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));
    await fireEvent.press(screen.getByTestId("settings-peripheral-tab-printer"));
    await fireEvent.press(screen.getByTestId("settings-printer-test"));

    await waitFor(() =>
      expect(presenter.getState().statusCode).toBe("printer-test-unknown"),
    );
    expect(
      screen.getByText(
        "测试命令已发送，但打印机未确认结果；请人工检查是否出纸，应用不会自动重试。",
      ),
    ).toBeTruthy();
    expect(port.printerTests).toBe(1);
  });

  it("不可用硬件不显示绿色健康状态，关键配置输入使用中文标签", async () => {
    const port = new ScreenSettingsPort();
    const current = snapshot();
    port.snapshotValue = {
      ...current,
      hardware: {
        ...current.hardware,
        scannerStatus: "unavailable",
      },
    };
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );

    await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));

    await fireEvent.press(screen.getByTestId("settings-peripheral-tab-printer"));
    await screen.findByTestId("settings-pane-content-peripherals");
    expect(screen.getByLabelText("打印机设备 ID")).toBeTruthy();

    await fireEvent.press(screen.getByTestId("settings-nav-device"));
    await screen.findByTestId("settings-pane-content-device");
    expect(screen.getByLabelText("一次性设备开通码")).toBeTruthy();
    expect(screen.getByLabelText("终端名称")).toBeTruthy();

    await fireEvent.press(screen.getByTestId("settings-nav-hardware"));
    const scannerStatus = screen.getByTestId(
      "settings-hardware-scanner-status",
    );
    expect(StyleSheet.flatten(scannerStatus.props.style).color).toBe(
      posColors.mutedInk,
    );
    expect(StyleSheet.flatten(scannerStatus.props.style).color).not.toBe(
      posColors.green,
    );
  });

  it("换店必须先预览当前到目标、平台和到期，再开放安全确认", async () => {
    const port = new ScreenSettingsPort();
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );

    await fireEvent.press(screen.getByTestId("settings-nav-device"));
    await fireEvent.changeText(
      screen.getByTestId("settings-reregister-store"),
      DEVICE_ACTIVATION_CODE,
    );
    expect(screen.queryByTestId("settings-reregister-request")).toBeNull();

    await fireEvent.press(screen.getByTestId("settings-reregister-preview"));
    await screen.findByTestId("settings-reregister-preview-card");
    expect(screen.getByText("BNE-01 → Sunnybank · BNE-02")).toBeTruthy();
    expect(screen.getByText("iPadOS")).toBeTruthy();
    expect(screen.getByText("到期时间")).toBeTruthy();
    expect(screen.getByText(/2026/)).toBeTruthy();

    await fireEvent.press(screen.getByTestId("settings-reregister-request"));
    await screen.findByTestId("settings-confirmation");
    expect(screen.getByText(/BNE-01 → Sunnybank（BNE-02）/)).toBeTruthy();
    expect(screen.getByText(/iPadOS.*2026/s)).toBeTruthy();
  });

  it("换店阻断面板按稳定顺序展示八类脱敏原因并提供安全处理入口", async () => {
    const port = new ScreenSettingsPort();
    port.pendingWorkSnapshot = {
      hasActiveCart: true,
      hasFulfilmentInFlight: true,
      hasSyncOrAuditInFlight: true,
      paymentConfigurationSensitiveOrderCount: 2,
      pendingDurableWriteCount: 3,
      pendingReturnCount: 4,
      pendingSaleCount: 5,
      unresolvedPaymentCount: 6,
    };
    const presenter = createPresenter(port);
    await presenter.load();
    const onBack = jest.fn();
    const onOpenSyncHistory = jest.fn();
    const screen = await render(
      <SettingsScreen
        locale="zh"
        onBack={onBack}
        onOpenSyncHistory={onOpenSyncHistory}
        presenter={presenter}
      />,
    );

    await fireEvent.press(screen.getByTestId("settings-nav-device"));
    await fireEvent.changeText(
      screen.getByTestId("settings-reregister-store"),
      DEVICE_ACTIVATION_CODE,
    );
    await fireEvent.press(screen.getByTestId("settings-reregister-preview"));
    await screen.findByTestId("settings-reregister-preview-card");
    await fireEvent.press(screen.getByTestId("settings-reregister-request"));

    const blockerPanel = await screen.findByTestId(
      "settings-reregister-blockers",
    );
    expect(blockerPanel.props.accessibilityRole).toBe("alert");
    expect(screen.getByText("暂时无法更换分店")).toBeTruthy();
    expect(
      screen.getAllByTestId(/^settings-reregister-blocker-/).map((item) =>
        item.props.testID.replace("settings-reregister-blocker-", ""),
      ),
    ).toEqual([
      "active-cart",
      "fulfilment-in-flight",
      "sync-or-audit-in-flight",
      "payment-configuration-sensitive-orders",
      "pending-durable-writes",
      "pending-returns",
      "pending-sales",
      "unresolved-payments",
    ]);
    expect(screen.getAllByText("进行中")).toHaveLength(3);
    for (const count of ["2 笔", "3 笔", "4 笔", "5 笔", "6 笔"]) {
      expect(screen.getByText(count)).toBeTruthy();
    }
    expect(screen.queryByText(/order-|\$|客户|员工条码/u)).toBeNull();

    for (const testID of [
      "settings-reregister-back-to-sales",
      "settings-reregister-open-sync-history",
      "settings-reregister-recheck",
    ]) {
      expect(
        StyleSheet.flatten(screen.getByTestId(testID).props.style).minHeight,
      ).toBeGreaterThanOrEqual(SETTINGS_MIN_TOUCH_TARGET);
    }
    await fireEvent.press(
      screen.getByTestId("settings-reregister-open-sync-history"),
    );
    expect(onOpenSyncHistory).toHaveBeenCalledTimes(1);
    await fireEvent.press(
      screen.getByTestId("settings-reregister-back-to-sales"),
    );
    expect(onBack).toHaveBeenCalledTimes(1);

    port.pendingWorkSnapshot = clearPendingWorkSnapshot();
    await fireEvent.press(screen.getByTestId("settings-reregister-recheck"));
    await screen.findByTestId("settings-confirmation");
    expect(
      screen.queryByTestId("settings-reregister-blockers"),
    ).toBeNull();
  });

  it("无同步记录权限时换店阻断面板不显示误导入口并提示联系主管", async () => {
    const port = new ScreenSettingsPort();
    port.pendingWorkSnapshot = {
      ...clearPendingWorkSnapshot(),
      pendingSaleCount: 2,
    };
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );

    await fireEvent.press(screen.getByTestId("settings-nav-device"));
    await fireEvent.changeText(
      screen.getByTestId("settings-reregister-store"),
      DEVICE_ACTIVATION_CODE,
    );
    await fireEvent.press(screen.getByTestId("settings-reregister-preview"));
    await screen.findByTestId("settings-reregister-preview-card");
    await fireEvent.press(screen.getByTestId("settings-reregister-request"));

    await screen.findByTestId("settings-reregister-blockers");
    expect(
      screen.queryByTestId("settings-reregister-open-sync-history"),
    ).toBeNull();
    expect(screen.getByText("请联系主管检查同步记录。")).toBeTruthy();
  });

  it("强行换店：阻断面板给危险按钮，确认框列出跳过项与后果，确认后跳过阻断", async () => {
    const port = new ScreenSettingsPort();
    port.pendingWorkSnapshot = {
      ...clearPendingWorkSnapshot(),
      pendingDurableWriteCount: 1,
    };
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );

    await fireEvent.press(screen.getByTestId("settings-nav-device"));
    await fireEvent.changeText(
      screen.getByTestId("settings-reregister-store"),
      DEVICE_ACTIVATION_CODE,
    );
    await fireEvent.press(screen.getByTestId("settings-reregister-preview"));
    await screen.findByTestId("settings-reregister-preview-card");
    await fireEvent.press(screen.getByTestId("settings-reregister-request"));
    await screen.findByTestId("settings-reregister-blockers");

    const force = screen.getByTestId("settings-reregister-force");
    expect(screen.getByText("强行换店")).toBeTruthy();
    expect(
      StyleSheet.flatten(force.props.style).minHeight,
    ).toBeGreaterThanOrEqual(SETTINGS_MIN_TOUCH_TARGET);
    await fireEvent.press(force);

    await screen.findByTestId("settings-confirmation");
    expect(screen.getByText("将被跳过：")).toBeTruthy();
    expect(
      screen.getByTestId("settings-reregister-force-skipped-pending-durable-writes"),
    ).toBeTruthy();
    expect(screen.getByText("• 未完成耐久写入  1 笔")).toBeTruthy();
    expect(
      screen.getByTestId("settings-reregister-force-warning").props.children,
    ).toMatch(/不可撤销/u);
    expect(screen.getByText("仍然强行换店")).toBeTruthy();
    expect(port.forcedReregistrations).toBe(0);

    await fireEvent.press(screen.getByTestId("settings-confirm"));
    expect(port.forcedReregistrations).toBe(1);
  });

  it.each([
    {
      body: "无法安全确认是否仍有本地业务；为保护数据，设备换店已被阻断。请重新检查。",
      locale: "zh" as const,
      recheck: "重新检查",
      title: "无法确认本地安全状态",
    },
    {
      body: "Local work could not be checked safely, so the store change was blocked to protect your data. Check again.",
      locale: "en" as const,
      recheck: "Check again",
      title: "Local safety status unavailable",
    },
  ])("换店安全读取失败以 $locale 专用面板说明并允许重新检查", async ({
    body,
    locale,
    recheck,
    title,
  }) => {
    const port = new ScreenSettingsPort();
    port.preflightFailure = true;
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale={locale} presenter={presenter} />,
    );

    await fireEvent.press(screen.getByTestId("settings-nav-device"));
    await fireEvent.changeText(
      screen.getByTestId("settings-reregister-store"),
      DEVICE_ACTIVATION_CODE,
    );
    await fireEvent.press(screen.getByTestId("settings-reregister-preview"));
    await screen.findByTestId("settings-reregister-preview-card");
    await fireEvent.press(screen.getByTestId("settings-reregister-request"));

    const panel = await screen.findByTestId(
      "settings-reregister-preflight-failed",
    );
    expect(panel.props.accessibilityRole).toBe("alert");
    expect(screen.getByText(title)).toBeTruthy();
    expect(screen.getByText(body)).toBeTruthy();
    expect(screen.queryAllByTestId(/^settings-reregister-blocker-/)).toEqual(
      [],
    );
    // 检查失败不是「本地数据挡住」，不给强行入口。
    expect(screen.queryByTestId("settings-reregister-force")).toBeNull();
    expect(screen.getByText(recheck)).toBeTruthy();

    port.preflightFailure = false;
    await fireEvent.press(screen.getByTestId("settings-reregister-recheck"));
    await screen.findByTestId("settings-confirmation");
  });

  it("清除设备注册显示精确设备影响说明，员工条码不预填且只在最终确认时提交", async () => {
    const port = new ScreenSettingsPort();
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );

    await fireEvent.press(screen.getByTestId("settings-nav-device"));
    await fireEvent.press(
      screen.getByTestId("settings-device-registration-reset-request"),
    );

    expect(screen.getByText(/清除 BNE-01 \/ POS-01/)).toBeTruthy();
    const barcode = screen.getByTestId(
      "settings-device-registration-reset-barcode",
    );
    expect(barcode.props.value).toBe("");
    expect(barcode.props.secureTextEntry).toBe(true);
    expect(
      screen.getByTestId("settings-confirm").props.accessibilityState.disabled,
    ).toBe(true);

    fireEvent.changeText(barcode, "9900000000001");
    await waitFor(() => {
      expect(
        screen.getByTestId("settings-confirm").props.accessibilityState
          .disabled,
      ).toBe(false);
    });
    await fireEvent.press(screen.getByTestId("settings-confirm"));

    await waitFor(() => {
      expect(port.deviceResetBarcodes).toEqual(["9900000000001"]);
    });
  });

  it("清除设备注册确认框接收蓝牙扫码枪的员工条码：只填入输入框、不广播、不自动执行，关闭后释放", async () => {
    const port = new ScreenSettingsPort();
    const presenter = createPresenter(port);
    await presenter.load();
    const scanner = new HidScannerRouter();
    const broadcast: string[] = [];
    scanner.subscribeRouted((event) => broadcast.push(event.value));
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} scanner={scanner} />,
    );
    await fireEvent.press(screen.getByTestId("settings-nav-device"));
    await fireEvent.press(
      screen.getByTestId("settings-device-registration-reset-request"),
    );

    await act(async () => {
      expect(scanner.acceptBleText("9900000000001\r\r")).toBe(true);
    });
    expect(
      screen.getByTestId("settings-device-registration-reset-barcode").props
        .value,
    ).toBe("9900000000001");
    expect(port.deviceResetBarcodes).toEqual([]);
    expect(broadcast).toEqual([]);

    // 取消后弹窗不再收码，扫码场景还给设置页。
    await fireEvent.press(screen.getByTestId("settings-confirm-cancel"));
    await act(async () => {
      scanner.acceptBleText("AFTER-CANCEL");
    });
    expect(broadcast).toEqual(["AFTER-CANCEL"]);

    await fireEvent.press(
      screen.getByTestId("settings-device-registration-reset-request"),
    );
    expect(
      screen.getByTestId("settings-device-registration-reset-barcode").props
        .value,
    ).toBe("");
    await act(async () => {
      scanner.acceptBleText("9900000000002");
    });
    await fireEvent.press(screen.getByTestId("settings-confirm"));
    await waitFor(() => {
      expect(port.deviceResetBarcodes).toEqual(["9900000000002"]);
    });
    expect(broadcast).toEqual(["AFTER-CANCEL"]);
  });

  it("清除设备注册确认框在设置页挂载时就已打开，蓝牙员工条码仍进输入框", async () => {
    const port = new ScreenSettingsPort();
    const presenter = createPresenter(port);
    await presenter.load();
    await act(async () => {
      presenter.requestDeviceRegistrationReset();
    });
    const scanner = new HidScannerRouter();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} scanner={scanner} />,
    );

    await act(async () => {
      expect(scanner.acceptBleText("9900000000003")).toBe(true);
    });
    expect(
      screen.getByTestId("settings-device-registration-reset-barcode").props
        .value,
    ).toBe("9900000000003");
    await screen.unmount();
    expect(scanner.acceptBleText("AFTER-UNMOUNT")).toBe(false);
  });

  it("小票门店资料卡片提供六字段、44pt 载入按钮且载入只更新草稿", async () => {
    const port = new ScreenSettingsPort();
    port.receiptProfileValue = {
      storeCode: "BNE-01",
      brandName: "Hot Bargain",
      storeName: "Brisbane Central",
      address: "1 Queen St\nBrisbane QLD 4000",
      phone: "07 3000 0000",
      abn: "12 345 678 901",
      returnPolicy: "Refunds within 14 days.",
      voucherTerms: "Valid at all stores.\nNo cash refunds.",
      installmentTerms: "Deposit $30 minimum.",
    };
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="en" presenter={presenter} />,
    );

    await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));

    await fireEvent.press(screen.getByTestId("settings-peripheral-tab-printer"));
    await screen.findByTestId("settings-pane-content-peripherals");

    expect(screen.getByText("Receipt store profile")).toBeTruthy();

    const fieldMaxLengths = {
      "settings-receipt-brand-name": 120,
      "settings-receipt-store-name": 120,
      "settings-receipt-address": 240,
      "settings-receipt-phone": 60,
      "settings-receipt-abn": 32,
      "settings-receipt-return-policy": 500,
      // 券使用说明 / 分期条款上限与打印层、本机存储、服务端一致（600）。
      "settings-receipt-voucher-terms": 600,
      "settings-receipt-installment-terms": 600,
    } as const;
    for (const [testID, maxLength] of Object.entries(fieldMaxLengths)) {
      expect(screen.getByTestId(testID).props.maxLength).toBe(maxLength);
    }

    const loadButton = screen.getByTestId("settings-receipt-profile-load");
    expect(
      StyleSheet.flatten(loadButton.props.style).minHeight,
    ).toBeGreaterThanOrEqual(SETTINGS_MIN_TOUCH_TARGET);
    expect(
      StyleSheet.flatten(
        screen.getByTestId("settings-receipt-brand-name").props.style,
      ).minHeight,
    ).toBeGreaterThanOrEqual(SETTINGS_MIN_TOUCH_TARGET);

    expect(port.savedPrinterSettings).toHaveLength(0);

    await fireEvent.press(loadButton);

    await waitFor(() =>
      expect(
        screen.getByTestId("settings-receipt-brand-name").props.value,
      ).toBe("Hot Bargain"),
    );
    expect(
      screen.getByTestId("settings-receipt-store-name").props.value,
    ).toBe("Brisbane Central");
    expect(
      screen.getByTestId("settings-receipt-address").props.value,
    ).toBe("1 Queen St\nBrisbane QLD 4000");
    expect(screen.getByTestId("settings-receipt-phone").props.value).toBe(
      "07 3000 0000",
    );
    expect(screen.getByTestId("settings-receipt-abn").props.value).toBe(
      "12 345 678 901",
    );
    expect(
      screen.getByTestId("settings-receipt-return-policy").props.value,
    ).toBe("Refunds within 14 days.");
    expect(
      screen.getByTestId("settings-receipt-voucher-terms").props.value,
    ).toBe("Valid at all stores.\nNo cash refunds.");
    expect(
      screen.getByTestId("settings-receipt-installment-terms").props.value,
    ).toBe("Deposit $30 minimum.");
    expect(screen.getByText("Loaded. Save to apply.")).toBeTruthy();

    // 载入仅更新草稿，只有 Save 后才写入本机设置。
    expect(port.savedPrinterSettings).toHaveLength(0);
  });

  it("危险确认弹窗点击面板外遮罩取消且不触发确认", async () => {
    const port = new ScreenSettingsPort();
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    await fireEvent.changeText(
      screen.getByTestId("settings-api-address"),
      "http://localhost:5159",
    );
    await fireEvent.press(screen.getByTestId("settings-api-request-change"));
    await screen.findByTestId("settings-confirmation");

    await fireEvent.press(
      screen.getByTestId("settings-confirmation-backdrop"),
    );
    expect(screen.queryByTestId("settings-confirmation")).toBeNull();
    expect(port.apiAddresses).toEqual([]);
  });

  it("SquarePicker 弹窗点击面板外遮罩关闭", async () => {
    const port = new ScreenSettingsPort();
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");
    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    await screen.findByTestId("settings-pane-content-payments");

    await fireEvent.press(screen.getByTestId("settings-square-location-load"));
    expect(screen.getByTestId("settings-square-location-picker")).toBeTruthy();
    await fireEvent.press(
      screen.getByTestId("settings-square-location-picker-backdrop"),
    );
    expect(screen.queryByTestId("settings-square-location-picker")).toBeNull();
  });

  it("打印机选择弹窗点击面板外遮罩关闭", async () => {
    const port = new ScreenSettingsPort();
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="en" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");
    await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));
    await fireEvent.press(screen.getByTestId("settings-peripheral-tab-printer"));
    await fireEvent.press(screen.getByTestId("settings-printer-scan"));
    await screen.findByTestId("settings-printer-device-printer001");

    await fireEvent.press(screen.getByTestId("settings-printer-picker-backdrop"));
    expect(screen.queryByTestId("settings-printer-picker")).toBeNull();
  });
  describe("总部下发小票资料", () => {
    const managedPrinter: ReceiptPrinterSettings = {
      ...DEFAULT_RECEIPT_PRINTER_SETTINGS,
      printEnabled: true,
      peripheralId: "XP-N160I",
      brandName: "Hot Bargain",
      storeName: "Bankstown",
      address: "1 Main St",
      phone: "02 1234 5678",
      abn: "12 345 678 901",
      returnPolicy: "14 days.",
      voucherTerms: "Valid at all stores.\nNo cash refunds.",
      installmentTerms: "Deposit $30 minimum.",
      profileStoreCode: "BNE-01",
      profileVersion: 3,
      profileAckedVersion: 3,
    };
    const profileFieldIds = [
      "settings-receipt-brand-name",
      "settings-receipt-store-name",
      "settings-receipt-address",
      "settings-receipt-phone",
      "settings-receipt-abn",
      "settings-receipt-return-policy",
      "settings-receipt-voucher-terms",
      "settings-receipt-installment-terms",
    ] as const;

    async function openManagedCard(
      locale: "en" | "zh",
      port = new ScreenSettingsPort(),
    ) {
      port.snapshotValue = { ...snapshot(), printer: managedPrinter };
      const presenter = createPresenter(port);
      await presenter.load();
      const screen = await render(
        <SettingsScreen locale={locale} presenter={presenter} />,
      );
      await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));
      await fireEvent.press(screen.getByTestId("settings-peripheral-tab-printer"));
      await screen.findByTestId("settings-pane-content-peripherals");
      return { port, presenter, screen };
    }

    it("已应用下发资料：六字段只读并提示由总部下发，按钮改为「立即同步」，保存按钮仍可用", async () => {
      const { screen } = await openManagedCard("zh");

      expect(screen.getByText("由总部下发，请在 Web 分店管理修改")).toBeTruthy();
      expect(screen.getByText("已应用版本 3")).toBeTruthy();
      for (const testID of profileFieldIds) {
        expect(screen.getByTestId(testID).props.editable).toBe(false);
      }
      expect(screen.getByText("立即同步")).toBeTruthy();
      expect(screen.queryByText("从门店载入")).toBeNull();
      // 硬件设置与保存不受只读影响
      expect(screen.getByTestId("settings-printer-id").props.editable).toBe(true);
      expect(
        screen.getByTestId("settings-printer-save").props.accessibilityState?.disabled,
      ).not.toBe(true);
    });

    it("英文界面同样只读并显示 Sync now", async () => {
      const { screen } = await openManagedCard("en");

      expect(
        screen.getByText("Managed by head office. Edit it in Web store management."),
      ).toBeTruthy();
      expect(screen.getByText("Applied version 3")).toBeTruthy();
      expect(screen.getByText("Sync now")).toBeTruthy();
      expect(screen.queryByText("Load from store")).toBeNull();
      for (const testID of profileFieldIds) {
        expect(screen.getByTestId(testID).props.editable).toBe(false);
      }
    });

    it("点击「立即同步」只跑同步、不调用旧载入接口，并显示「已更新到版本 N」与新资料", async () => {
      const port = new ScreenSettingsPort();
      port.receiptProfileValue = {
        storeCode: "BNE-01",
        brandName: "Legacy",
        storeName: "Legacy",
        address: "",
        phone: "",
        abn: "",
        returnPolicy: "",
        voucherTerms: "",
        installmentTerms: "",
      };
      port.syncResult = {
        status: "updated",
        version: 4,
        printer: {
          ...managedPrinter,
          brandName: "New brand",
          storeName: "New store",
          profileVersion: 4,
          profileAckedVersion: 4,
        },
      };
      const { screen } = await openManagedCard("zh", port);

      await fireEvent.press(screen.getByTestId("settings-receipt-profile-load"));

      await waitFor(() =>
        expect(screen.getByTestId("settings-receipt-brand-name").props.value).toBe(
          "New brand",
        ),
      );
      expect(port.syncCalls).toBe(1);
      expect(port.receiptProfileLoads).toBe(0);
      expect(screen.getByText("已更新到版本 4")).toBeTruthy();
      expect(screen.getByText("已应用版本 4")).toBeTruthy();
      expect(port.savedPrinterSettings).toHaveLength(0);
    });

    it("同步结果文案：已是最新 / 总部还没有下发过 / 失败原因，均为中文", async () => {
      const port = new ScreenSettingsPort();
      const { screen } = await openManagedCard("zh", port);
      const press = async () => {
        await fireEvent.press(screen.getByTestId("settings-receipt-profile-load"));
      };

      port.syncResult = { status: "up-to-date", version: 3, printer: managedPrinter };
      await press();
      await screen.findByText("已是最新");

      port.syncResult = { status: "not-published" };
      await press();
      await screen.findByText("总部还没有下发过小票资料");

      const failures = [
        ["offline", "同步失败：网络不可用"],
        ["unauthorized", "同步失败：设备认证未通过，请检查本设备是否仍已授权"],
        ["unsupported", "同步失败：服务器暂不支持小票资料下发"],
        ["invalid", "同步失败：总部下发的资料无效"],
        ["failed", "同步失败，请稍后重试"],
      ] as const;
      for (const [reason, text] of failures) {
        port.syncResult = { status: "failed", reason };
        await press();
        await screen.findByText(text);
      }
    });

    it("已应用下发资料：券使用说明与分期条款显示总部下发的正文且只读，留空提示可见（中英文）", async () => {
      const zh = await openManagedCard("zh");

      expect(zh.screen.getByText("代金券使用说明")).toBeTruthy();
      expect(zh.screen.getByText("分期条款")).toBeTruthy();
      expect(zh.screen.getByTestId("settings-receipt-voucher-terms").props.value).toBe(
        "Valid at all stores.\nNo cash refunds.",
      );
      expect(zh.screen.getByTestId("settings-receipt-installment-terms").props.value).toBe(
        "Deposit $30 minimum.",
      );
      expect(zh.screen.getByTestId("settings-receipt-voucher-terms").props.editable).toBe(false);
      expect(zh.screen.getByTestId("settings-receipt-installment-terms").props.editable).toBe(false);
      expect(zh.screen.getByTestId("settings-receipt-terms-hint")).toBeTruthy();
      expect(zh.screen.getByText(/留空＝使用默认文案/u)).toBeTruthy();

      const en = await openManagedCard("en");
      expect(en.screen.getAllByText("Voucher terms").length).toBeGreaterThan(0);
      expect(en.screen.getAllByText("Lay-by terms").length).toBeGreaterThan(0);
      expect(en.screen.getAllByText(/Leave blank to use the default wording\./u).length).toBeGreaterThan(0);
    });

    it("已应用下发资料且总部未定制条款：两个输入框为空并显示「默认文案」占位", async () => {
      const port = new ScreenSettingsPort();
      port.snapshotValue = {
        ...snapshot(),
        printer: { ...managedPrinter, voucherTerms: "", installmentTerms: "" },
      };
      const presenter = createPresenter(port);
      await presenter.load();
      const screen = await render(<SettingsScreen locale="zh" presenter={presenter} />);
      await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));
      await fireEvent.press(screen.getByTestId("settings-peripheral-tab-printer"));
      await screen.findByTestId("settings-pane-content-peripherals");

      for (const testID of ["settings-receipt-voucher-terms", "settings-receipt-installment-terms"]) {
        const field = screen.getByTestId(testID);
        expect(field.props.value).toBe("");
        expect(field.props.placeholder).toBe("默认文案");
        expect(field.props.editable).toBe(false);
      }
    });

    it("点击「立即同步」后，设置页刷新为总部新下发的券使用说明与分期条款", async () => {
      const port = new ScreenSettingsPort();
      port.syncResult = {
        status: "updated",
        version: 4,
        printer: {
          ...managedPrinter,
          voucherTerms: "New voucher rule.",
          installmentTerms: "",
          profileVersion: 4,
          profileAckedVersion: 4,
        },
      };
      const { screen } = await openManagedCard("zh", port);

      await fireEvent.press(screen.getByTestId("settings-receipt-profile-load"));

      await waitFor(() =>
        expect(screen.getByTestId("settings-receipt-voucher-terms").props.value).toBe(
          "New voucher rule.",
        ),
      );
      // 总部把分期条款清空：回到未定制（空串 + 默认文案占位）。
      expect(screen.getByTestId("settings-receipt-installment-terms").props.value).toBe("");
      expect(screen.getByText("已更新到版本 4")).toBeTruthy();
    });

    it("未下发（profileVersion=0）：六字段可编辑，按钮仍是「载入门店资料」，行为与旧版一致", async () => {
      const port = new ScreenSettingsPort();
      const presenter = createPresenter(port);
      await presenter.load();
      const screen = await render(
        <SettingsScreen locale="zh" presenter={presenter} />,
      );
      await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));
      await fireEvent.press(screen.getByTestId("settings-peripheral-tab-printer"));
      await screen.findByTestId("settings-pane-content-peripherals");

      for (const testID of profileFieldIds) {
        expect(screen.getByTestId(testID).props.editable).toBe(true);
      }
      expect(screen.getByText("从门店载入")).toBeTruthy();
      expect(screen.queryByText("立即同步")).toBeNull();
      expect(screen.queryByText("由总部下发，请在 Web 分店管理修改")).toBeNull();
      expect(screen.queryByTestId("settings-receipt-profile-managed")).toBeNull();
    });

    it("未下发：券使用说明与分期条款可本机编辑，留空提示可见，保存后写入本机设置", async () => {
      const port = new ScreenSettingsPort();
      const presenter = createPresenter(port);
      await presenter.load();
      const screen = await render(
        <SettingsScreen locale="zh" presenter={presenter} />,
      );
      await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));
      await fireEvent.press(screen.getByTestId("settings-peripheral-tab-printer"));
      await screen.findByTestId("settings-pane-content-peripherals");

      expect(screen.getByTestId("settings-receipt-voucher-terms").props.value).toBe("");
      expect(screen.getByTestId("settings-receipt-voucher-terms").props.placeholder).toBe("默认文案");
      expect(screen.getByText(/留空＝使用默认文案/u)).toBeTruthy();

      await fireEvent.changeText(
        screen.getByTestId("settings-receipt-voucher-terms"),
        "Local voucher rule.\nSecond line.",
      );
      await fireEvent.changeText(
        screen.getByTestId("settings-receipt-installment-terms"),
        "Local installment rule.",
      );
      expect(screen.getByTestId("settings-receipt-voucher-terms").props.value).toBe(
        "Local voucher rule.\nSecond line.",
      );
      expect(port.savedPrinterSettings).toHaveLength(0);

      await presenter.savePrinterSettings();

      expect(port.savedPrinterSettings).toHaveLength(1);
      expect(port.savedPrinterSettings[0]?.voucherTerms).toBe("Local voucher rule.\nSecond line.");
      expect(port.savedPrinterSettings[0]?.installmentTerms).toBe("Local installment rule.");
    });
  });

});

describe("SettingsScreen 新布局", () => {
  afterEach(async () => {
    // 主题是全局状态，切过之后要还原，避免影响其他用例。
    await act(async () => {
      applyPosTheme(DEFAULT_POS_THEME_ID);
    });
  });

  it("系统与目录提供界面主题卡片：四个主题可选，只有查看权限也能切换", async () => {
    const presenter = new SettingsPresenter({
      permissions: [SETTINGS_VIEW_PERMISSION],
      port: new ScreenSettingsPort(),
    });
    presenters.push(presenter);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    expect(screen.getByTestId("settings-theme-card")).toBeTruthy();
    expect(screen.getByText("界面主题")).toBeTruthy();
    expect(
      screen.getByText("点一下立即生效，选择保存在这台 iPad 上。"),
    ).toBeTruthy();
    // 所有主题（含新增的热卖红、午夜青等）都要出现在设置页里。
    expect(POS_THEME_IDS).toHaveLength(10);
    for (const themeId of POS_THEME_IDS) {
      const option = screen.getByTestId(`settings-theme-${themeId}`);
      expect(option.props.accessibilityState.disabled).not.toBe(true);
    }
    expect(
      screen.getByTestId("settings-theme-classic").props.accessibilityState
        .checked,
    ).toBe(true);

    await fireEvent.press(screen.getByTestId("settings-theme-ocean"));
    expect(getActivePosThemeId()).toBe("ocean");
    expect(
      screen.getByTestId("settings-theme-ocean").props.accessibilityState
        .checked,
    ).toBe(true);
    expect(
      screen.getByTestId("settings-theme-classic").props.accessibilityState
        .checked,
    ).toBe(false);
  });

  it("主题卡片的标题与说明按界面语言显示", async () => {
    const presenter = createPresenter(new ScreenSettingsPort());
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="en" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    expect(screen.getByText("Appearance")).toBeTruthy();
    expect(screen.queryByText("界面主题")).toBeNull();
    expect(screen.getByText("Ocean Blue")).toBeTruthy();
  });

  it("分区目录每项 66 高，当前分区标记为选中", async () => {
    const presenter = createPresenter(new ScreenSettingsPort());
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    for (const pane of ["general", "payments", "peripherals", "device", "hardware"]) {
      expect(
        StyleSheet.flatten(
          screen.getByTestId(`settings-nav-${pane}`).props.style,
        ).minHeight,
      ).toBe(66);
    }
    expect(
      screen.getByTestId("settings-nav-general").props.accessibilityState
        .selected,
    ).toBe(true);
    await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));
    await fireEvent.press(screen.getByTestId("settings-peripheral-tab-printer"));
    expect(
      screen.getByTestId("settings-nav-peripherals").props.accessibilityState
        .selected,
    ).toBe(true);
    expect(
      screen.getByTestId("settings-nav-general").props.accessibilityState
        .selected,
    ).toBe(false);
  });

  it("外设：打印与钱箱用开关，纸宽与小票语言用分段按钮，都只改草稿", async () => {
    const port = new ScreenSettingsPort();
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));
    await fireEvent.press(screen.getByTestId("settings-peripheral-tab-printer"));
    await screen.findByTestId("settings-pane-content-peripherals");

    const before = presenter.getState().printer;
    await fireEvent(
      screen.getByTestId("settings-printer-enabled"),
      "valueChange",
      !before.printEnabled,
    );
    await fireEvent(
      screen.getByTestId("settings-drawer-enabled"),
      "valueChange",
      !before.drawerEnabled,
    );
    expect(presenter.getState().printer.printEnabled).toBe(!before.printEnabled);
    expect(presenter.getState().printer.drawerEnabled).toBe(
      !before.drawerEnabled,
    );

    expect(
      screen.getByTestId("settings-printer-paper-80mm").props
        .accessibilityState.checked,
    ).toBe(before.paper === "80mm");
    await fireEvent.press(screen.getByTestId("settings-printer-paper-58mm"));
    expect(presenter.getState().printer.paper).toBe("58mm");
    expect(
      screen.getByTestId("settings-printer-paper-58mm").props
        .accessibilityState.checked,
    ).toBe(true);

    await fireEvent.press(screen.getByTestId("settings-printer-locale-zh-CN"));
    expect(presenter.getState().printer.locale).toBe("zh-CN");
    await fireEvent.press(screen.getByTestId("settings-printer-locale-en"));
    expect(presenter.getState().printer.locale).toBe("en");

    // 开关和分段只改草稿，点「保存」才写入。
    expect(port.savedPrinterSettings).toHaveLength(0);
    await fireEvent.press(screen.getByTestId("settings-printer-save"));
    await waitFor(() => expect(port.savedPrinterSettings).toHaveLength(1));
    expect(port.savedPrinterSettings[0]?.paper).toBe("58mm");
  });

  it("外设：小票打印机标题旁显示连接状态，客显启用改成开关", async () => {
    const port = new ScreenSettingsPort();
    const current = snapshot();
    port.snapshotValue = {
      ...current,
      hardware: { ...current.hardware, printerStatus: "disconnected" },
    };
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));
    await fireEvent.press(screen.getByTestId("settings-peripheral-tab-printer"));
    await screen.findByTestId("settings-pane-content-peripherals");

    expect(
      within(screen.getByTestId("settings-printer-status")).getByText(
        "未连接",
      ),
    ).toBeTruthy();

    // 客显在第三个页签。
    await fireEvent.press(screen.getByTestId("settings-peripheral-tab-display"));
    expect(
      within(screen.getByTestId("settings-display-status")).getByText("已连接"),
    ).toBeTruthy();
    const displaySwitch = screen.getByTestId("settings-display-enabled");
    expect(displaySwitch.props.accessibilityRole).toBe("switch");
    expect(displaySwitch.props.value).toBe(
      presenter.getState().externalDisplay.enabled,
    );
  });

  it("外设：打印机连接标签跟随顶栏实时状态，断电 / 拔线后变未连接、重连后恢复", async () => {
    const port = new ScreenSettingsPort();
    const current = snapshot();
    // 设置页快照只在加载那一刻读到「已连接」；之后断电、重连只改变顶栏同源的 shell store。
    port.snapshotValue = {
      ...current,
      hardware: { ...current.hardware, printerStatus: "connected" },
    };
    usePosShellStore.getState().setPrinter("ready");
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));
    await fireEvent.press(screen.getByTestId("settings-peripheral-tab-printer"));
    await screen.findByTestId("settings-pane-content-peripherals");
    const printerPill = () => screen.getByTestId("settings-printer-status");
    expect(within(printerPill()).getByText("已连接")).toBeTruthy();

    // 打印机断电 / 拔线：顶栏变「未连接」，卡片标签跟着变，不再停在快照的「已连接」。
    await act(async () => usePosShellStore.getState().setPrinter("disconnected"));
    expect(within(printerPill()).getByText("未连接")).toBeTruthy();
    expect(presenter.getState().hardware.printerStatus).toBe("connected");

    // 正在重连期间仍按未连接显示，自动重连成功后恢复「已连接」。
    await act(async () => usePosShellStore.getState().setPrinter("connecting"));
    expect(within(printerPill()).getByText("未连接")).toBeTruthy();
    await act(async () => usePosShellStore.getState().setPrinter("ready"));
    expect(within(printerPill()).getByText("已连接")).toBeTruthy();

    // 硬件页的打印机测试卡同源。
    await act(async () => usePosShellStore.getState().setPrinter("disconnected"));
    await fireEvent.press(screen.getByTestId("settings-nav-hardware"));
    await screen.findByTestId("settings-pane-content-hardware");
    // testID 就挂在状态文字节点本身上，within() 不匹配根节点，直接读它的文字。
    expect(
      screen.getByTestId("settings-hardware-printer-status").props.children,
    ).toBe("未连接");
  });

  it("外设：USB 打印机的设备 ID 显示 USB 图标，扫描按钮不特指蓝牙", async () => {
    const port = new ScreenSettingsPort();
    const current = snapshot();
    port.snapshotValue = {
      ...current,
      printer: { ...current.printer, peripheralId: "usb:0483-5743" },
    };
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));
    await fireEvent.press(screen.getByTestId("settings-peripheral-tab-printer"));
    await screen.findByTestId("settings-pane-content-peripherals");

    expect(screen.getByTestId("settings-printer-id-icon:usb")).toBeTruthy();
    expect(screen.queryByTestId("settings-printer-id-icon:bluetooth")).toBeNull();
    // 扫描结果同时列出 USB 与蓝牙打印机，按钮图标用通用的「搜索打印机」。
    expect(
      within(screen.getByTestId("settings-printer-scan")).getByTestId(
        "pos-icon:printer-search",
      ),
    ).toBeTruthy();

    // 改成蓝牙设备 ID 后图标切回蓝牙。
    await act(async () => presenter.setPrinterPeripheralId("ble-n160"));
    expect(screen.getByTestId("settings-printer-id-icon:bluetooth")).toBeTruthy();
    expect(screen.queryByTestId("settings-printer-id-icon:usb")).toBeNull();
  });

  it("扫码枪磁贴：三种连接方式常驻显示状态与设备，点哪块只显示哪张详情卡；已保存的枪断开时页签圆点变提醒", async () => {
    const platform = jest.replaceProperty(Platform, "OS", "android");
    const ble = fakeScannerService({
      state: "ready",
      saved: savedScanner("E4:7A:2C:90:51:C5", "BarCode Scanner BLE", "背夹 1"),
      batteryLevel: 82,
    });
    const spp = fakeScannerService();
    const presenter = createPresenter(new ScreenSettingsPort());
    await presenter.load();
    const screen = await render(
      <SettingsScreen
        bleScanner={ble.service}
        locale="zh"
        presenter={presenter}
        sppScanner={spp.service}
      />,
    );
    await screen.findByTestId("settings-pane-content-general");
    await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));

    const tileStatus = (connection: string) =>
      within(
        screen.getByTestId(`settings-scanner-connection-${connection}-status`),
      );
    const tileDetail = (connection: string) =>
      screen.getByTestId(`settings-scanner-connection-${connection}-detail`)
        .props.children;
    const checked = (connection: string) =>
      screen.getByTestId(`settings-scanner-connection-${connection}`).props
        .accessibilityState.checked;

    // 有已保存的低功耗蓝牙扫码枪：进入页签默认选中它。
    expect(checked("ble")).toBe(true);
    expect(screen.getByTestId("settings-ble-scanner-card")).toBeTruthy();
    expect(tileStatus("hid").getByText("就绪")).toBeTruthy();
    expect(tileStatus("ble").getByText("已连接")).toBeTruthy();
    expect(tileDetail("ble")).toBe("背夹 1 · 82%");
    expect(tileStatus("spp").getByText("未设置")).toBeTruthy();
    expect(tileDetail("spp")).toBe("未保存设备");
    expect(
      screen.getByTestId("settings-peripheral-tab-scanner-dot-good"),
    ).toBeTruthy();

    // 点哪块磁贴，下面只显示那一种连接方式的详情卡。
    await fireEvent.press(screen.getByTestId("settings-scanner-connection-spp"));
    expect(checked("spp")).toBe(true);
    expect(screen.getByTestId("settings-spp-scanner-card")).toBeTruthy();
    expect(screen.queryByTestId("settings-ble-scanner-card")).toBeNull();
    await fireEvent.press(screen.getByTestId("settings-scanner-connection-hid"));
    expect(screen.getByTestId("settings-keyboard-scanner-card")).toBeTruthy();
    expect(screen.queryByTestId("settings-spp-scanner-card")).toBeNull();

    // 休眠按扳机即醒，不算提醒；手动断开后磁贴变「已断开」，页签圆点变提醒。
    await act(async () => ble.setStatus({ state: "sleeping" }));
    expect(tileStatus("ble").getByText("休眠中")).toBeTruthy();
    expect(
      screen.getByTestId("settings-peripheral-tab-scanner-dot-good"),
    ).toBeTruthy();
    await act(async () => ble.setStatus({ state: "disconnected" }));
    expect(tileStatus("ble").getByText("已断开")).toBeTruthy();
    expect(
      screen.getByTestId("settings-peripheral-tab-scanner-dot-attention"),
    ).toBeTruthy();
    platform.restore();
  });

  it("同一把双模枪正在走串口：低功耗蓝牙磁贴显示已停用、不算断开，默认选中经典蓝牙", async () => {
    const platform = jest.replaceProperty(Platform, "OS", "android");
    const address = "E4:7A:2C:90:51:C5";
    const ble = fakeScannerService({
      state: "reconnecting",
      saved: savedScanner(address, "EY-016Z", null),
    });
    const spp = fakeScannerService({
      state: "ready",
      saved: savedScanner(address, "EY-016Z", null),
    });
    // 与运行时的接线一致：两条记录地址相同时由协调器停掉 BLE 链路。
    const stopPausing = pauseBleWhileSerial(ble.service, spp.service);
    ble.setStatus({ state: "disconnected" });
    const presenter = createPresenter(new ScreenSettingsPort());
    await presenter.load();
    const screen = await render(
      <SettingsScreen
        bleScanner={ble.service}
        locale="zh"
        presenter={presenter}
        sppScanner={spp.service}
      />,
    );
    await screen.findByTestId("settings-pane-content-general");
    await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));

    expect(
      screen.getByTestId("settings-scanner-connection-spp").props
        .accessibilityState.checked,
    ).toBe(true);
    expect(screen.getByTestId("settings-spp-scanner-card")).toBeTruthy();
    expect(
      within(
        screen.getByTestId("settings-scanner-connection-ble-status"),
      ).getByText("已停用"),
    ).toBeTruthy();
    // 串口连着，BLE 是故意停的：页签圆点是正常，不是提醒。
    expect(
      screen.getByTestId("settings-peripheral-tab-scanner-dot-good"),
    ).toBeTruthy();
    expect(
      screen.queryByTestId("settings-peripheral-tab-scanner-dot-attention"),
    ).toBeNull();
    stopPausing();
    platform.restore();
  });

  it("支付设置：刷卡终端与环境是分段按钮，启用与保存固定在滚动区外", async () => {
    const port = new ScreenSettingsPort();
    port.linklySetup.lineManagementSupported = true;
    const presenter = createPresenter(port);
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    await screen.findByTestId("settings-pane-content-payments");

    // 当前查看的页签用 selected 标出；环境二选一用 radio 的 checked。
    expect(
      screen.getByTestId("settings-payment-tab-square").props
        .accessibilityState.selected,
    ).toBe(true);
    expect(
      StyleSheet.flatten(
        screen.getByTestId("settings-payment-tab-square").props.style,
      ).minHeight,
    ).toBe(56);
    expect(
      screen.getByTestId("settings-square-production").props
        .accessibilityState.checked,
    ).toBe(true);
    await fireEvent.press(screen.getByTestId("settings-square-sandbox"));
    expect(
      screen.getByTestId("settings-square-sandbox").props.accessibilityState
        .checked,
    ).toBe(true);

    const scroll = within(screen.getByTestId("settings-content-scroll"));
    expect(scroll.getByTestId("settings-payment-toolbar")).toBeTruthy();
    expect(scroll.queryByTestId("settings-payment-save")).toBeNull();
    expect(scroll.queryByTestId("settings-payment-provider-square")).toBeNull();
    expect(
      StyleSheet.flatten(
        screen.getByTestId("settings-payment-save").props.style,
      ).minHeight,
    ).toBe(64);
  });

  it("危险操作按钮用红色浅底，保存支付终端选择是唯一的主按钮", async () => {
    const presenter = createPresenter(new ScreenSettingsPort());
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    for (const testID of [
      "settings-api-request-change",
      "settings-catalog-reset",
      "settings-update-restart",
    ]) {
      const style = StyleSheet.flatten(screen.getByTestId(testID).props.style);
      expect(style.minHeight).toBe(56);
      expect(style.borderColor).toBe(
        screen.getByTestId(testID).props.accessibilityState.disabled
          ? posColors.disabledBorder
          : posColors.red,
      );
    }

    await fireEvent.press(screen.getByTestId("settings-nav-payments"));
    expect(
      StyleSheet.flatten(
        screen.getByTestId("settings-payment-save").props.style,
      ).backgroundColor,
    ).toBe(posColors.accent);
    expect(
      StyleSheet.flatten(
        screen.getByTestId("settings-payment-methods-save").props.style,
      ).backgroundColor,
    ).not.toBe(posColors.accent);
  });
});

describe("SettingsScreen 收银入口（线路）", () => {
  it("运行时未接线（不传 apiEntry）时不显示该设置", async () => {
    const presenter = createPresenter(new ScreenSettingsPort());
    await presenter.load();
    const screen = await render(
      <SettingsScreen locale="en" presenter={presenter} />,
    );
    await screen.findByTestId("settings-pane-content-general");

    expect(screen.queryByTestId("settings-api-entry")).toBeNull();
  });

  it("后台未指定：显示实际在用线路与默认来源，选中「自动」", async () => {
    const presenter = createPresenter(new ScreenSettingsPort());
    await presenter.load();
    const { coordinator } = createApiEntryController();
    const screen = await render(
      <SettingsScreen apiEntry={coordinator} locale="en" presenter={presenter} />,
    );
    await screen.findByTestId("settings-api-entry");

    expect(screen.getByText("EdgeOne · pos.hotbargain.vip")).toBeTruthy();
    expect(
      screen.getByText("Auto — head office not set, default EdgeOne"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("settings-api-entry-auto").props.accessibilityState,
    ).toMatchObject({ checked: true });
    expect(screen.queryByTestId("settings-api-entry-fallback")).toBeNull();
  });

  it("手动指定覆盖后台值并立即生效；后台再下发新值不改写；选自动回到后台值", async () => {
    const presenter = createPresenter(new ScreenSettingsPort());
    await presenter.load();
    const { coordinator, selector } = createApiEntryController();
    coordinator.apply("aws");
    const screen = await render(
      <SettingsScreen apiEntry={coordinator} locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-api-entry");
    expect(screen.getByText("AWS 悉尼 · pos-syd.hotbargain.vip")).toBeTruthy();
    expect(screen.getByText("自动：后台指定为 AWS 悉尼")).toBeTruthy();

    await fireEvent.press(screen.getByTestId("settings-api-entry-direct"));
    expect(selector.getPreferredMode()).toBe("direct");
    expect(screen.getByText("直连 · hotbargain.vip")).toBeTruthy();
    expect(screen.getByText("本机手动指定")).toBeTruthy();
    expect(
      screen.getByTestId("settings-api-entry-direct").props.accessibilityState,
    ).toMatchObject({ checked: true });

    // 后台下发了别的线路：本机手动选择不变。
    await act(async () => {
      coordinator.apply("edge");
    });
    expect(selector.getPreferredMode()).toBe("direct");
    expect(screen.getByText("本机手动指定")).toBeTruthy();

    await fireEvent.press(screen.getByTestId("settings-api-entry-auto"));
    expect(selector.getPreferredMode()).toBe("edge");
    expect(screen.getByText("自动：后台指定为 EdgeOne")).toBeTruthy();
    expect(
      screen.getByTestId("settings-api-entry-auto").props.accessibilityState,
    ).toMatchObject({ checked: true });
  });

  it("首选线路不通时显示已临时切到备用线路", async () => {
    const presenter = createPresenter(new ScreenSettingsPort());
    await presenter.load();
    const { coordinator, selector } = createApiEntryController();
    coordinator.setManualMode("direct");
    selector.reportFailure("hotbargain.vip", "network");
    const screen = await render(
      <SettingsScreen apiEntry={coordinator} locale="en" presenter={presenter} />,
    );
    await screen.findByTestId("settings-api-entry");

    expect(screen.getByText("AWS Sydney · pos-syd.hotbargain.vip")).toBeTruthy();
    expect(screen.getByTestId("settings-api-entry-fallback")).toBeTruthy();
  });

  it("没有设备管理权限：只读展示，选项禁用", async () => {
    const presenter = new SettingsPresenter({
      permissions: [SETTINGS_VIEW_PERMISSION],
      port: new ScreenSettingsPort(),
    });
    presenters.push(presenter);
    await presenter.load();
    const { coordinator, selector } = createApiEntryController();
    const screen = await render(
      <SettingsScreen apiEntry={coordinator} locale="en" presenter={presenter} />,
    );
    await screen.findByTestId("settings-api-entry");

    expect(screen.getByTestId("settings-api-entry-no-permission")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("settings-api-entry-aws"));
    expect(selector.getPreferredMode()).toBe("edge");
    expect(coordinator.getSnapshot().manualMode).toBeNull();
  });

  it("使用自定义 API 地址（不在三条线路内）：提示不适用，选项禁用", async () => {
    const port = new ScreenSettingsPort();
    port.snapshotValue = { ...snapshot(), apiBaseUrl: "http://192.168.31.246:5003" };
    const presenter = createPresenter(port);
    await presenter.load();
    const { coordinator } = createApiEntryController();
    const screen = await render(
      <SettingsScreen apiEntry={coordinator} locale="en" presenter={presenter} />,
    );
    await screen.findByTestId("settings-api-entry");

    expect(screen.getByTestId("settings-api-entry-unsupported")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("settings-api-entry-aws"));
    expect(coordinator.getSnapshot().manualMode).toBeNull();
  });

  it("手动设置保存失败时提示重启后会丢失", async () => {
    const presenter = createPresenter(new ScreenSettingsPort());
    await presenter.load();
    const { coordinator, storageState } = createApiEntryController();
    storageState.fail = true;
    const screen = await render(
      <SettingsScreen apiEntry={coordinator} locale="zh" presenter={presenter} />,
    );
    await screen.findByTestId("settings-api-entry");

    await fireEvent.press(screen.getByTestId("settings-api-entry-aws"));
    await act(async () => {
      await coordinator.flush();
    });
    expect(await screen.findByTestId("settings-api-entry-save-failed")).toBeTruthy();
  });
});

function createApiEntryController() {
  const values = new Map<string, string>();
  const storageState = { fail: false };
  const storage: AsyncKeyValueStorage = {
    getItem: async (key) => values.get(key) ?? null,
    setItem: async (key, value) => {
      if (storageState.fail) throw new Error("storage unavailable");
      values.set(key, value);
    },
    removeItem: async (key) => {
      if (storageState.fail) throw new Error("storage unavailable");
      values.delete(key);
    },
  };
  const selector = new ApiTransportSelector();
  const coordinator = createApiEntryModeCoordinator({
    selector,
    storage: createAsyncStorageApiEntryModeStorage(storage),
    overrideStorage: createAsyncStorageApiEntryModeStorage(
      storage,
      API_ENTRY_OVERRIDE_STORAGE_KEY,
    ),
  });
  return { coordinator, selector, storageState, values };
}

function createPresenter(port: ScreenSettingsPort): SettingsPresenter {
  const presenter = new SettingsPresenter({
    permissions: [
      SETTINGS_VIEW_PERMISSION,
      SETTINGS_PAYMENT_TERMINAL_PERMISSION,
      SETTINGS_RECEIPT_PRINTER_PERMISSION,
      SETTINGS_CATALOG_DOWNLOAD_PERMISSION,
      SETTINGS_CATALOG_RESET_PERMISSION,
      SETTINGS_DEVICE_REGISTRATION_PERMISSION,
      SETTINGS_APP_UPDATE_PERMISSION,
      SETTINGS_CUSTOMER_DISPLAY_PERMISSION,
    ],
    port,
  });
  presenters.push(presenter);
  return presenter;
}

function screenSquareDirectPort(initial: Partial<SquareDirectView> = {}) {
  const calls: string[] = [];
  let view: SquareDirectView = {
    supported: true,
    enabled: false,
    serverState: "unknown",
    serverCheckedAtIso: null,
    credentialValidUntilIso: null,
    pendingCount: 0,
    pendingClaimCount: 0,
    ...initial,
  };
  const port: SettingsSquareDirectPort = {
    load: async () => view,
    subscribe: () => () => undefined,
    setEnabled: async (enabled) => {
      calls.push(`set:${String(enabled)}`);
      view = { ...view, enabled };
    },
    refresh: async () => {
      calls.push("refresh");
      view = { ...view, serverState: "enabled", credentialValidUntilIso: "2026-12-08T10:00:00.000Z" };
      return { outcome: "refreshed", code: null };
    },
  };
  return { calls, port };
}

class ScreenSettingsPort implements SettingsControlPort {
  public forcedReregistrations = 0;
  public readonly apiAddresses: string[] = [];
  public readonly apiAddressTests: string[] = [];
  public readonly connectedPrinters: string[] = [];
  public readonly savedPayments: SettingsPaymentSettingsInput[] = [];
  public readonly savedPrinterSettings: ReceiptPrinterSettings[] = [];
  public readonly squareSetup: SettingsSquareSetupControlPort = {
    createSquareDeviceCode: async (environment, locationId, name) => ({
      code: "PAIR-02",
      deviceId: null,
      id: "device-code-2",
      locationId,
      name,
      status: environment === "Production" ? "UNPAIRED" : "SANDBOX_TEST",
    }),
    getSquareDeviceCode: async (_environment, deviceCodeId) =>
      this.squareDeviceCodes.find((item) => item.id === deviceCodeId) ??
      this.squareDeviceCodes[0]!,
    getSquareTokenStatus: async (environment) => ({
      configured: true,
      enabled: true,
      environment,
      updatedAt: "2026-08-01T00:00:00.000Z",
    }),
    listSquareDeviceCodes: async () => this.squareDeviceCodes,
    listSquareDevices: async (_environment, locationId) =>
      this.squareDevices.map((device) => ({ ...device, locationId })),
    listSquareLocations: async () => {
      if (this.squareLocationLoadFailure) {
        throw new Error("square locations unavailable");
      }
      return this.squareLocations;
    },
  };
  public readonly linklySetup = new ScreenLinklySetupControlPort();
  public readonly linklyPairing = new ScreenLinklyPairingPort(
    this.linklySetup,
  );
  public readonly squareDeviceCodes = [
    {
      code: "PAIR-01",
      deviceId: "device-1",
      id: "device-code-1",
      locationId: "location-1",
      name: "Front Terminal",
      status: "PAIRED",
    },
  ] as const;
  public readonly squareDevices = [
    {
      code: "SQ-01",
      id: "device-1",
      locationId: "location-1",
      name: "Front Terminal",
      sandboxTest: false,
      status: "ENABLED",
    },
    {
      code: "SQ-02",
      id: "device-2",
      locationId: "location-1",
      name: "Backup Terminal",
      sandboxTest: false,
      status: "ENABLED",
    },
  ] as const;
  public squareLocations: readonly SettingsSquareLocation[] = [
    {
      country: "AU",
      currency: "AUD",
      id: "location-1",
      name: "Brisbane",
      status: "ACTIVE",
    },
    {
      country: "AU",
      currency: "AUD",
      id: "location-2",
      name: "Gold Coast",
      status: "ACTIVE",
    },
  ] as const;
  public squareLocationLoadFailure = false;
  public cashDrawerTests = 0;
  public clearedPrinterSettings = 0;
  public printerConnectionFailure = false;
  public printerConnectionError: Error | null = null;
  public printerDevices: readonly SettingsPrinterDevice[] = [
    {
      id: "printer001",
      name: "Xprinter N160",
      preferred: true,
      transport: "bluetooth",
    },
    {
      id: "printer-2",
      name: "Backup Xprinter",
      preferred: false,
      transport: "bluetooth",
    },
    {
      id: "sensor-1",
      name: "Stockroom temperature sensor",
      preferred: false,
      transport: "bluetooth-le",
    },
  ];
  public printerScanError: Error | null = null;
  public printerSettingsSaveFailure = false;
  public printerTestError: Error | null = null;
  public printerTests = 0;
  public receiptProfileValue: SettingsReceiptProfileDraft | null = null;
  public receiptProfileLoads = 0;
  public syncCalls = 0;
  public syncResult: SettingsReceiptProfileSyncResult = {
    status: "not-published",
  };
  public scannerTests = 0;
  public displayTests = 0;
  public readonly deviceResetBarcodes: string[] = [];
  public pendingWorkSnapshot: PendingWorkSnapshot = clearPendingWorkSnapshot();
  public preflightFailure = false;
  public snapshotValue: SettingsSnapshot | null = null;
  private catalogRefreshState: ReturnType<
    SettingsControlPort["getCatalogRefreshState"]
  > = { kind: "idle" };
  private readonly catalogRefreshListeners = new Set<() => void>();

  public async loadSnapshot(): Promise<SettingsSnapshot> {
    return this.snapshotValue ?? snapshot();
  }

  public getCatalogRefreshState() {
    return this.catalogRefreshState;
  }

  public subscribeCatalogRefresh(listener: () => void): () => void {
    this.catalogRefreshListeners.add(listener);
    return () => this.catalogRefreshListeners.delete(listener);
  }

  public subscribeDeviceReregistrationCommitted(): () => void {
    return () => undefined;
  }

  public publishCatalogRefresh(
    state: ReturnType<SettingsControlPort["getCatalogRefreshState"]>,
  ): void {
    this.catalogRefreshState = state;
    for (const listener of this.catalogRefreshListeners) listener();
  }

  public async downloadCatalog() {
    return {
      snapshotId: "catalog-new",
      itemCount: 20,
      activatedAt: "2026-07-28T03:00:00.000Z",
    };
  }

  public async testApiAddress(apiBaseUrl: string): Promise<boolean> {
    this.apiAddressTests.push(apiBaseUrl);
    return true;
  }

  public async previewDeviceActivationCode() {
    return {
      deviceSystem: "iPadOS",
      expiresAtUtc: "2026-08-28T00:00:00.000Z",
      isAllowed: true,
      storeCode: "BNE-02",
      storeName: "Sunnybank",
    };
  }

  public async preflightDeviceReregistration() {
    if (this.preflightFailure) {
      return { status: "blocked", reason: "safety-check-failed" } as const;
    }
    const blockers = derivePendingWorkBlockers(this.pendingWorkSnapshot);
    return blockers.length > 0
      ? ({ status: "blocked", reason: "pending-local-data", blockers } as const)
      : ({ status: "ready" } as const);
  }

  public async executeDangerousAction(
    action: SettingsDangerousConfirmation,
    _signal?: AbortSignal,
    employeeBarcode?: string,
  ): Promise<SettingsDangerousActionResult> {
    if (action.kind === "reregister-device") {
      if (action.force) {
        // 强行换店：与生产控制层一致，跳过本地待处理阻断。
        this.forcedReregistrations += 1;
      } else {
        const blockers = derivePendingWorkBlockers(this.pendingWorkSnapshot);
        if (blockers.length > 0) {
          return { status: "blocked", reason: "pending-local-data", blockers };
        }
      }
    }
    if (action.kind === "change-api-address") {
      this.apiAddresses.push(action.apiBaseUrl);
      return { status: "completed", kind: action.kind };
    }
    if (action.kind === "change-payment-settings") {
      this.savedPayments.push(action.input);
      return { status: "completed", kind: action.kind };
    }
    if (action.kind === "pair-linkly") {
      const result = await this.linklyPairing.pair(
        action.environment,
        action.terminalId,
        action.pairCode,
      );
      return result.status === "unknown"
        ? { status: "unknown", kind: action.kind }
        : { status: "completed", kind: action.kind };
    }
    if (action.kind === "reset-catalog") {
      return {
        status: "completed",
        kind: action.kind,
        catalog: { snapshotId: null, itemCount: 0, activatedAt: null },
      };
    }
    if (action.kind === "reset-device-registration") {
      this.deviceResetBarcodes.push(employeeBarcode?.trim() ?? "");
    }
    if (action.kind === "assign-linkly-terminal") {
      return {
        status: "completed",
        kind: action.kind,
        terminals: await this.linklySetup.readTerminals(
          action.environment,
        ),
      };
    }
    return { status: "completed", kind: action.kind };
  }

  public async testPaymentProvider(): Promise<void> {}

  public async savePrinterSettings(
    settings: ReceiptPrinterSettings,
  ): Promise<void> {
    if (this.printerSettingsSaveFailure) {
      throw new Error("printer settings save failed");
    }
    this.savedPrinterSettings.push(settings);
  }

  public async scanPrinters() {
    if (this.printerScanError) throw this.printerScanError;
    return this.printerDevices;
  }

  public async connectPrinter(peripheralId: string): Promise<void> {
    if (this.printerConnectionFailure) {
      throw new Error("printer connection failed");
    }
    if (this.printerConnectionError) throw this.printerConnectionError;
    this.connectedPrinters.push(peripheralId);
  }

  public async testPrinter(): Promise<void> {
    this.printerTests += 1;
    if (this.printerTestError) throw this.printerTestError;
  }

  public async loadReceiptProfile(): Promise<SettingsReceiptProfileDraft | null> {
    this.receiptProfileLoads += 1;
    return this.receiptProfileValue;
  }

  public async syncReceiptProfile(): Promise<SettingsReceiptProfileSyncResult> {
    this.syncCalls += 1;
    return this.syncResult;
  }

  public async testCashDrawer() {
    this.cashDrawerTests += 1;
    return { status: "completed" as const, errorCode: null };
  }

  public async clearSavedPrinter() {
    this.clearedPrinterSettings += 1;
    return { status: "completed" as const, errorCode: null };
  }

  public async testScanner() {
    this.scannerTests += 1;
    return { source: "hid" as const, value: "930000000001" };
  }

  public async setExternalDisplayEnabled(): Promise<void> {}

  public async testExternalDisplay(): Promise<void> {
    this.displayTests += 1;
  }

  public async checkForAppUpdate() {
    return snapshot().appUpdate;
  }
}

function clearPendingWorkSnapshot(): PendingWorkSnapshot {
  return {
    hasActiveCart: false,
    hasFulfilmentInFlight: false,
    hasSyncOrAuditInFlight: false,
    paymentConfigurationSensitiveOrderCount: 0,
    pendingDurableWriteCount: 0,
    pendingReturnCount: 0,
    pendingSaleCount: 0,
    unresolvedPaymentCount: 0,
  };
}

class ScreenLinklySetupControlPort implements SettingsLinklySetupControlPort {
  public readonly supportsTerminalAssignment = true;
  public lineManagementSupported = false;
  public ready = false;
  public multiTerminal = false;
  public busyTerminalId: string | null = null;
  public selectedTerminalId: string | null = "terminal-1";
  public selectionRevision = 1;
  public persistedHealthStatus: string | null = null;
  public persistedHealthAt: string | null = null;
  /** 模拟连不上服务器：读取线路直接失败。 */
  public terminalsError: Error | null = null;
  /** 模拟线路还在读取：放行前一直等待。 */
  public terminalsGate: Promise<void> | null = null;

  public async readState(
    environment: "Sandbox" | "Production",
  ): Promise<SettingsLinklyHealthSnapshot> {
    return {
      environment,
      storeCode: "STORE-01",
      deviceCode: "IPAD-01",
      isReady: this.ready,
      checks: [
        {
          code: "STORE_CREDENTIAL",
          isReady: true,
          message: "ready",
        },
        {
          code: "TERMINAL_SECRET",
          isReady: this.ready,
          message: this.ready ? "ready" : "missing",
        },
        {
          code: "TERMINAL_POS_ID",
          isReady: this.ready,
          message: this.ready ? "ready" : "missing",
        },
      ],
    };
  }

  public async readTerminals(
    environment: "Sandbox" | "Production",
  ): Promise<SettingsLinklyTerminalSelectionSnapshot> {
    await this.terminalsGate;
    if (this.terminalsError) throw this.terminalsError;
    return {
      environment,
      mode: "Active",
      selectedTerminalId: this.selectedTerminalId,
      selectionRevision: this.selectionRevision,
      terminals: (this.multiTerminal
        ? [
            terminal("terminal-1", 1, "前台", this.ready),
            terminal("terminal-2", 2, "退货台", true),
          ]
        : [terminal("terminal-1", 1, "前台", this.ready)]).map((item) => ({
          ...item,
          isBusy: item.terminalId === this.busyTerminalId,
          ...(item.terminalId === "terminal-2" && this.persistedHealthAt
            ? {
                lastHealthStatus: this.persistedHealthStatus,
                lastHealthAt: this.persistedHealthAt,
              }
            : {}),
        })),
      devices: [
        {
          deviceCode: "POS-01",
          deviceSystem: "iPadOS",
          isAvailable: true,
          selectedTerminalId: "terminal-1",
          selectionRevision: this.selectionRevision,
        },
        {
          deviceCode: "IPAD-02",
          deviceSystem: "iPadOS",
          isAvailable: true,
          selectedTerminalId: null,
          selectionRevision: 0,
        },
        {
          deviceCode: "LEGACY-POS",
          deviceSystem: "WPF",
          isAvailable: false,
          selectedTerminalId: "missing-terminal",
          selectionRevision: 7,
        },
      ],
      lineManagementSupported: this.lineManagementSupported,
    };
  }

  public async testTerminalConnection(
    environment: "Sandbox" | "Production",
    terminalInput: Readonly<{ terminalId: string; terminalVersion: string; assignedDeviceCode: string | null; assignmentRevision: number }>,
  ): Promise<SettingsLinklyConnectionTestResult> {
    return {
      terminalId: terminalInput.terminalId,
      environment,
      terminalVersion: terminalInput.terminalVersion,
      assignedDeviceCode: terminalInput.assignedDeviceCode,
      assignmentRevision: terminalInput.assignmentRevision,
      succeeded: true,
      status: "connected" as const,
      checkedAt: "2026-09-10T02:00:00Z",
      message: "Connected",
      responseCode: null,
    };
  }

  public async selectTerminal(
    environment: "Sandbox" | "Production",
    terminalId: string,
    expectedRevision: number,
  ): Promise<SettingsLinklyTerminalSelectionSnapshot> {
    this.selectedTerminalId = terminalId;
    this.selectionRevision = expectedRevision + 1;
    return this.readTerminals(environment);
  }

}

class ScreenLinklyPairingPort implements SettingsLinklyPairingPort {
  public readonly pairCalls: {
    environment: "Sandbox" | "Production";
    terminalId: string;
    pairCode: string;
  }[] = [];

  public constructor(private readonly setup: ScreenLinklySetupControlPort) {}

  public async pair(
    environment: "Sandbox" | "Production",
    terminalId: string,
    pairCode: string,
  ): Promise<SettingsLinklyPairResult> {
    this.pairCalls.push({ environment, terminalId, pairCode });
    this.setup.ready = true;
    return { status: "completed" };
  }
}

function terminal(
  terminalId: string,
  laneNo: number,
  displayName: string,
  ready: boolean,
) {
  return {
    terminalId,
    laneNo,
    displayName,
    pairingState: ready ? ("Ready" as const) : ("Unpaired" as const),
    isBusy: false,
    isReady: ready,
    lastHealthStatus: ready ? "ready" : null,
    lastHealthAt: null,
    assignedDeviceCode: terminalId === "terminal-1" ? "POS-01" : null,
    assignmentRevision: terminalId === "terminal-1" ? 1 : 0,
    terminalVersion: `${terminalId}-v1`,
  };
}

function savedScanner(
  peripheralId: string,
  name: string,
  alias: string | null,
): NonNullable<BleScannerStatus["saved"]> {
  return {
    version: 1,
    peripheralId,
    name,
    alias,
    profileId: null,
    serviceUuid: "00001101-0000-1000-8000-00805f9b34fb",
    notifyUuid: "00001101-0000-1000-8000-00805f9b34fb",
    autoReconnect: true,
    savedAt: "2026-12-03T00:00:00.000Z",
  };
}

/** 最小的扫码枪服务替身：只提供状态，测试里可以改状态并通知订阅者（BLE 与串口共用同一套接口）。 */
function fakeScannerService(initial: Partial<BleScannerStatus> = {}) {
  let current: BleScannerStatus = {
    state: "not-paired",
    saved: null,
    batteryLevel: null,
    rssi: null,
    lastScanAt: null,
    lastScanValue: null,
    attention: false,
    lastErrorCode: null,
    ...initial,
  };
  const listeners = new Set<(status: BleScannerStatus) => void>();
  const controller = {
    start: async () => undefined,
    resume: () => undefined,
    pause: () => undefined,
    dispose: () => undefined,
    getStatus: () => current,
    subscribeStatus: (listener: (status: BleScannerStatus) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    subscribeScans: () => () => undefined,
    startDiscovery: () => () => undefined,
    stopDiscovery: () => undefined,
    pair: async () => undefined,
    forget: async () => undefined,
    disconnect: async () => undefined,
    reconnect: async () => undefined,
    setAlias: async () => undefined,
  } satisfies BleScannerControllerPort;
  const service = new BleScannerService({
    controller,
    router: new HidScannerRouter(),
  });
  return {
    service,
    setStatus(patch: Partial<BleScannerStatus>): void {
      current = { ...current, ...patch };
      listeners.forEach((listener) => listener(current));
    },
  };
}

function snapshot(): SettingsSnapshot {
  return {
    apiBaseUrl: "https://hotbargain.vip/pos-api",
    appUpdate: {
      channel: "production",
      currentVersion: "1.0.0",
      availableVersion: null,
      updateRequired: false,
      restartAvailable: false,
    },
    catalog: {
      snapshotId: "catalog-current",
      itemCount: 10,
      activatedAt: "2026-07-27T03:00:00.000Z",
    },
    device: {
      deviceCode: "POS-01",
      storeCode: "BNE-01",
      storeName: "Brisbane",
      terminalName: "Front",
    },
    externalDisplay: {
      available: true,
      enabled: false,
      status: "connected",
    },
    hardware: {
      printerStatus: "connected",
      scannerStatus: "ready",
      externalDisplayStatus: "connected",
      lastScannerValue: null,
    },
    paymentProvider: "square",
    linkly: {
      available: true,
      blockerCode: null,
      environment: "Production",
    },
    printer: {
      ...DEFAULT_RECEIPT_PRINTER_SETTINGS,
      printEnabled: true,
      peripheralId: "printer-1",
    },
    square: {
      available: true,
      blockerCode: null,
      environment: "Production",
      deviceId: "device-1",
      locationId: "location-1",
    },
  };
}

// ───────────── 总部「收银端设置下发」：付款方式分区的状态条与受管开关 ─────────────

type ScreenPosItem = {
  key: string;
  value: boolean;
  source: string | null;
  isManaged: boolean;
  isLocked: boolean;
  isOfflineOverride: boolean;
};

function screenPosView(
  items: readonly ScreenPosItem[],
  extra: Record<string, unknown> = {},
) {
  return {
    items,
    isOnline: true,
    lastSyncedAtIso: null,
    showsOfflineBanner: false,
    hasLockedItems: items.some((item) => item.isLocked),
    ...extra,
  };
}

function managedItem(key: string, value: boolean, extra: Partial<ScreenPosItem> = {}): ScreenPosItem {
  return { key, value, source: "store", isManaged: true, isLocked: true, isOfflineOverride: false, ...extra };
}

function posSettingsPort(view: ReturnType<typeof screenPosView>) {
  return {
    view,
    syncCalls: 0,
    getView() { return this.view; },
    subscribe: () => () => undefined,
    async load() { return this.view; },
    async syncNow() {
      this.syncCalls += 1;
      return { status: "up-to-date" as const, hash: "h", ackPending: false };
    },
  };
}

/** 与界面同口径的本地 hh:mm，避免断言依赖运行机器的时区。 */
function localClock(iso: string): string {
  const parsed = new Date(iso);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`;
}

async function renderPaymentsWithPosSettings(
  posSettings: ReturnType<typeof posSettingsPort> | null,
  locale: "zh" | "en" = "zh",
) {
  const port = new ScreenSettingsPort();
  const saved: unknown[] = [];
  Object.assign(port, {
    savePaymentMethods: async (input: unknown) => { saved.push(input); },
    ...(posSettings ? { posSettings } : {}),
  });
  const presenter = createPresenter(port);
  await presenter.load();
  const screen = await render(<SettingsScreen locale={locale} presenter={presenter} />);
  await fireEvent.press(screen.getByTestId("settings-nav-payments"));
  return { screen, presenter, port, saved };
}

describe("SettingsScreen 总部设置", () => {
  it("没有总部设置端口时完全不渲染状态条与标签，开关保持原有可用状态", async () => {
    const { screen } = await renderPaymentsWithPosSettings(null);
    expect(screen.queryByTestId("settings-pos-settings-bar")).toBeNull();
    expect(screen.queryByTestId("settings-payment-method-manual-managed")).toBeNull();
    expect(screen.getByTestId("settings-payment-method-manual").props.disabled).toBe(false);
    expect(screen.getByTestId("settings-payment-method-gift").props.disabled).toBe(false);
  });

  it("在线且受管：开关灰显并显示「总部设置 · 门店」，未受管的项仍可改；状态条显示已同步 hh:mm", async () => {
    const syncedAt = "2026-11-14T03:25:00.000Z";
    const { screen } = await renderPaymentsWithPosSettings(
      posSettingsPort(
        screenPosView(
          [
            managedItem("payment.manualCard", true),
            { key: "payment.voucher", value: false, source: null, isManaged: false, isLocked: false, isOfflineOverride: false },
          ],
          { lastSyncedAtIso: syncedAt },
        ),
      ),
    );
    const manual = screen.getByTestId("settings-payment-method-manual");
    expect(manual.props.disabled).toBe(true);
    expect(manual.props.value).toBe(true);
    expect(screen.getByTestId("settings-payment-method-gift").props.disabled).toBe(false);
    expect(within(screen.getByTestId("settings-payment-method-manual-managed")).getByText("总部设置 · 门店")).toBeTruthy();
    expect(screen.queryByTestId("settings-payment-method-gift-managed")).toBeNull();
    expect(screen.queryByTestId("settings-payment-method-manual-offline-hint")).toBeNull();
    expect(screen.getByTestId("settings-pos-settings-status").props.children).toBe(`已同步 ${localClock(syncedAt)}`);
  });

  it("英文界面：来源标签为 Head office · Store / All stores / This device", async () => {
    const { screen } = await renderPaymentsWithPosSettings(
      posSettingsPort(
        screenPosView([
          managedItem("payment.manualCard", true, { source: "global" }),
          managedItem("payment.voucher", false, { source: "device" }),
        ]),
      ),
      "en",
    );
    expect(within(screen.getByTestId("settings-payment-method-manual-managed")).getByText("Head office · All stores")).toBeTruthy();
    expect(within(screen.getByTestId("settings-payment-method-gift-managed")).getByText("Head office · This device")).toBeTruthy();
  });

  it("离线且受管：可临时修改，显示离线提示与「离线临时修改」标签，状态条显示离线", async () => {
    const { screen } = await renderPaymentsWithPosSettings(
      posSettingsPort(
        screenPosView(
          [managedItem("payment.manualCard", false, { isLocked: false, isOfflineOverride: true })],
          { isOnline: false, showsOfflineBanner: true },
        ),
      ),
    );
    expect(screen.getByTestId("settings-payment-method-manual").props.disabled).toBe(false);
    expect(screen.getByText("离线可临时修改，恢复联网后将按总部设置恢复")).toBeTruthy();
    expect(within(screen.getByTestId("settings-payment-method-manual-override")).getByText("离线临时修改")).toBeTruthy();
    expect(screen.getByTestId("settings-pos-settings-status").props.children).toBe("离线：使用本机值");
  });

  it("总部还没有下发任何项：状态条显示「暂未下发」，没有标签", async () => {
    const { screen } = await renderPaymentsWithPosSettings(
      posSettingsPort(screenPosView([
        { key: "payment.manualCard", value: false, source: null, isManaged: false, isLocked: false, isOfflineOverride: false },
      ])),
    );
    expect(screen.getByTestId("settings-pos-settings-status").props.children).toBe("暂未下发");
    expect(screen.queryByTestId("settings-payment-method-manual-managed")).toBeNull();
  });

  it("「立即同步」调用端口并显示结果状态", async () => {
    const posSettings = posSettingsPort(screenPosView([managedItem("payment.manualCard", true)]));
    const { screen } = await renderPaymentsWithPosSettings(posSettings);
    await fireEvent.press(screen.getByTestId("settings-pos-settings-sync"));
    await waitFor(() => expect(posSettings.syncCalls).toBe(1));
    await waitFor(() => expect(screen.getByText("总部设置已是最新")).toBeTruthy());
  });

  it("保存时被总部锁定：提示由总部管理，草稿恢复为生效值，开关回到总部值", async () => {
    const posSettings = posSettingsPort(
      screenPosView([managedItem("payment.manualCard", false, { isLocked: false })]),
    );
    const { screen, port } = await renderPaymentsWithPosSettings(posSettings);
    await fireEvent(screen.getByTestId("settings-payment-method-manual"), "valueChange", true);
    // 保存瞬间总部锁定生效。
    posSettings.view = screenPosView([managedItem("payment.manualCard", false)]);
    Object.assign(port, {
      savePaymentMethods: async () => {
        throw Object.assign(new Error("POS_SETTING_MANAGED"), { code: "POS_SETTING_MANAGED" });
      },
    });
    await fireEvent.press(screen.getByTestId("settings-payment-methods-save"));
    await waitFor(() => expect(screen.getByText("该项由总部管理，无法修改")).toBeTruthy());
    expect(screen.getByTestId("settings-payment-method-manual").props.value).toBe(false);
  });
});

const RECEIPT_QR_KEY = "customerDisplay.receiptQr";

/** 打开「外设 → 客显」页签；posSettings 为 null 表示运行时不支持该功能（视图里没有这个键）。 */
async function renderDisplayTab(
  posSettings: (ReturnType<typeof posSettingsPort> & Record<string, unknown>) | null,
  locale: "zh" | "en" = "zh",
) {
  const port = new ScreenSettingsPort();
  if (posSettings) Object.assign(port, { posSettings });
  const presenter = createPresenter(port);
  await presenter.load();
  const screen = await render(<SettingsScreen locale={locale} presenter={presenter} />);
  await fireEvent.press(screen.getByTestId("settings-nav-peripherals"));
  await fireEvent.press(screen.getByTestId("settings-peripheral-tab-display"));
  return { screen, presenter };
}

/** 本机开关（总部没管）的视图项。 */
function localItem(key: string, value: boolean): ScreenPosItem {
  return { key, value, source: null, isManaged: false, isLocked: false, isOfflineOverride: false };
}

describe("SettingsScreen 客显小票二维码开关", () => {
  it("视图里没有这个键（运行时不支持）时不显示该行，客显页签与原来一致", async () => {
    const { screen } = await renderDisplayTab(null);
    expect(screen.getByTestId("settings-display-enabled")).toBeTruthy();
    expect(screen.queryByTestId("settings-display-receipt-qr-card")).toBeNull();

    const other = await renderDisplayTab(
      posSettingsPort(screenPosView([managedItem("payment.manualCard", true)])),
    );
    expect(other.screen.queryByTestId("settings-display-receipt-qr")).toBeNull();
  });

  it("默认关：显示标题与说明；点开关即保存，开关值跟随总部设置视图", async () => {
    const calls: boolean[] = [];
    const posSettings = Object.assign(
      posSettingsPort(screenPosView([localItem(RECEIPT_QR_KEY, false)])),
      {
        async setCustomerDisplayReceiptQr(this: { view: unknown }, enabled: boolean) {
          calls.push(enabled);
          this.view = screenPosView([localItem(RECEIPT_QR_KEY, enabled)]);
          return { outcome: "applied" as const };
        },
      },
    );
    const { screen } = await renderDisplayTab(posSettings);

    expect(screen.getByText("客显小票二维码")).toBeTruthy();
    expect(
      screen.getByText("付款完成页出现「显示小票二维码」按钮，点了客显才显示"),
    ).toBeTruthy();
    const toggle = screen.getByTestId("settings-display-receipt-qr");
    expect(toggle.props.accessibilityRole).toBe("switch");
    expect(toggle.props.value).toBe(false);
    expect(toggle.props.disabled).toBe(false);
    expect(screen.queryByTestId("settings-display-receipt-qr-managed")).toBeNull();

    await fireEvent(toggle, "valueChange", true);
    await waitFor(() => expect(calls).toEqual([true]));
    await waitFor(() =>
      expect(screen.getByTestId("settings-display-receipt-qr").props.value).toBe(true),
    );
    expect(screen.getByText("客显设置已保存")).toBeTruthy();
  });

  it("英文界面文案", async () => {
    const { screen } = await renderDisplayTab(
      posSettingsPort(screenPosView([localItem(RECEIPT_QR_KEY, true)])),
      "en",
    );
    expect(screen.getByText("Receipt QR on customer display")).toBeTruthy();
    expect(
      screen.getByText(
        "Adds a Show receipt QR button to the payment complete screen; the QR appears on the customer display only after it is tapped.",
      ),
    ).toBeTruthy();
    expect(screen.getByTestId("settings-display-receipt-qr").props.value).toBe(true);
  });

  it("总部在线锁定：开关灰显并显示来源标签，点了也不调用保存；离线时可临时修改并提示", async () => {
    const calls: boolean[] = [];
    const posSettings = Object.assign(
      posSettingsPort(screenPosView([managedItem(RECEIPT_QR_KEY, true)])),
      {
        async setCustomerDisplayReceiptQr(enabled: boolean) {
          calls.push(enabled);
          return { outcome: "applied" as const };
        },
      },
    );
    const { screen, presenter } = await renderDisplayTab(posSettings);
    const toggle = screen.getByTestId("settings-display-receipt-qr");
    expect(toggle.props.disabled).toBe(true);
    expect(toggle.props.value).toBe(true);
    expect(
      within(screen.getByTestId("settings-display-receipt-qr-managed")).getByText(
        "总部设置 · 门店",
      ),
    ).toBeTruthy();
    expect(screen.queryByTestId("settings-display-receipt-qr-offline-hint")).toBeNull();
    // 界面漏灰显时 presenter 仍然拦住。
    await act(async () => {
      await presenter.setCustomerDisplayReceiptQrEnabled(false);
    });
    expect(calls).toEqual([]);
    await waitFor(() => expect(screen.getByText("该项由总部管理，无法修改")).toBeTruthy());

    const offline = await renderDisplayTab(
      Object.assign(
        posSettingsPort(
          screenPosView(
            [managedItem(RECEIPT_QR_KEY, false, { isLocked: false, isOfflineOverride: true })],
            { isOnline: false, showsOfflineBanner: true },
          ),
        ),
        { async setCustomerDisplayReceiptQr() { return { outcome: "applied" as const }; } },
      ),
    );
    expect(offline.screen.getByTestId("settings-display-receipt-qr").props.disabled).toBe(false);
    expect(offline.screen.getByTestId("settings-display-receipt-qr-override")).toBeTruthy();
    expect(
      offline.screen.getByTestId("settings-display-receipt-qr-offline-hint"),
    ).toHaveTextContent("离线可临时修改，恢复联网后将按总部设置恢复");
  });
});
