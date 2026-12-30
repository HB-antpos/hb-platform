import { expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { Platform, ScrollView, StyleSheet, TextInput } from "react-native";

import {
  CashierLoginController,
  type CashierLoginRuntime,
  type CashierLoginStorePort,
} from "./cashier-login-controller";
import { CashierLoginScreen } from "./cashier-login-screen";

import { HbposApiError } from "@/core/api/hbpos-api";
import type { AttendanceQrState } from "@/features/attendance-audit/attendance-qr-controller";
import type { PosCashierSummary } from "@/core/runtime/production-pos-service-composition";
import { posColors } from "@/ui/theme";

let mockStatusStripProps: any;

jest.mock("@expo/vector-icons", () => ({
  MaterialCommunityIcons: ({
    name,
    testID,
  }: {
    name: string;
    testID?: string;
  }) => {
    const { View } = jest.requireActual<typeof import("react-native")>(
      "react-native",
    );

    return <View accessibilityLabel={name} testID={testID} />;
  },
}));

// 相机扫码另有 cashier-login-camera 测试；这里不传 cameraScanner，只需避免加载原生相机模块。
jest.mock("@/features/scanner-camera/camera-scanner-modal", () => ({
  CameraScannerModal: () => null,
}));

jest.mock("@/ui/shell/status-strip", () => ({
  PosStatusStrip: (props: unknown) => {
    mockStatusStripProps = props;
    return null;
  },
}));

function runtime(
  signIn: (barcode: string) => Promise<PosCashierSummary>,
): CashierLoginRuntime {
  return {
    state: { phase: "ready", device: "authorized-online" },
    services: { cashierSession: { signIn } },
  };
}

function cashier(): PosCashierSummary {
  return {
    cashierId: "C1",
    cashierName: "Cashier",
    deviceCode: "IPAD-1",
    permissions: [],
    source: "online",
    storeCode: "S1",
    userGuid: null,
  };
}

function store(): CashierLoginStorePort {
  return { clearActiveCashier: jest.fn(), setActiveCashier: jest.fn() };
}

test("登录页品牌区底部以弱提示单行显示版本号、Build、Runtime 和 OTA 且不可交互", async () => {
  const screen = await render(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      onSuccess={jest.fn()}
      runtime={runtime(async () => cashier())}
      versionInfo={{
        appVersion: "0.2.0",
        buildNumber: "12",
        runtimeVersion: "0.2.0",
        otaVersion: "a1b2c3d4",
      }}
    />,
  );

  const versionInfo = screen.getByTestId("cashier-login-version-info");
  expect(versionInfo.props.children).toBe(
    "Version 0.2.0 · Build 12 · Runtime: 0.2.0 · OTA: a1b2c3d4",
  );
  expect(versionInfo.props.numberOfLines).toBe(1);
  expect(versionInfo.props.pointerEvents).toBe("none");
  expect(versionInfo.props.selectable).toBe(false);
  expect(versionInfo.props.accessible).toBeUndefined();
  // 新布局：版本信息随品牌区排在安全提示下方，不再绝对定位压在表单上。
  const versionStyle = StyleSheet.flatten(versionInfo.props.style);
  expect(versionStyle).toMatchObject({ color: posColors.onInverse });
  expect(versionStyle.opacity).toBeLessThan(1);
  expect(versionStyle).not.toHaveProperty("position");
  const pageStyle = StyleSheet.flatten(
    screen.getByTestId("cashier-login-page").props.style,
  );
  expect(pageStyle).toMatchObject({ flexDirection: "row", padding: 12 });
  expect(pageStyle).not.toHaveProperty("paddingBottom");
});

test("登录页按新布局放大：扫码提示居中、条码框与方键 76、主按钮 88", async () => {
  const screen = await render(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      language="zh"
      onOpenNetworkCheck={jest.fn()}
      onSuccess={jest.fn()}
      runtime={runtime(async () => cashier())}
    />,
  );

  expect(screen.getByText("请扫描收银员条码")).toBeTruthy();
  expect(
    StyleSheet.flatten(screen.getByTestId("cashier-login-barcode").props.style),
  ).toMatchObject({ height: 76 });
  for (const testID of [
    "cashier-login-toggle-barcode-visibility",
    "cashier-login-show-keyboard",
  ]) {
    expect(
      StyleSheet.flatten(screen.getByTestId(testID).props.style),
    ).toMatchObject({ minHeight: 76, minWidth: 76 });
  }
  const submit = screen.getByTestId("cashier-login-submit");
  expect(StyleSheet.flatten(submit.props.style)).toMatchObject({
    backgroundColor: posColors.accent,
    minHeight: 88,
  });
  expect(submit.props.accessibilityLabel).toBe("进入收银");
  expect(
    StyleSheet.flatten(
      screen.getByTestId("cashier-login-network-check").props.style,
    ).minHeight,
  ).toBeGreaterThanOrEqual(56);
  await screen.unmount();
});

test("核验期间主按钮显示「正在核验授权…」并禁用，结束后恢复", async () => {
  let resolveSignIn: ((value: PosCashierSummary) => void) | undefined;
  const signIn = jest.fn(
    () =>
      new Promise<PosCashierSummary>((resolve) => {
        resolveSignIn = resolve;
      }),
  );
  const onSuccess = jest.fn();
  const screen = await render(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      language="zh"
      onSuccess={onSuccess}
      runtime={runtime(signIn)}
    />,
  );

  await fireEvent.changeText(
    screen.getByTestId("cashier-login-barcode"),
    "HID-BUSY",
  );
  await fireEvent.press(screen.getByTestId("cashier-login-submit"));

  const busy = screen.getByTestId("cashier-login-submit");
  expect(busy.props.accessibilityLabel).toBe("正在核验授权…");
  expect(busy.props.accessibilityState).toMatchObject({
    busy: true,
    disabled: true,
  });

  await act(async () => {
    resolveSignIn?.(cashier());
    await Promise.resolve();
  });
  await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
  expect(signIn).toHaveBeenCalledTimes(1);
  await screen.unmount();
});

test("登录屏把当前语言和切换回调传给状态条", async () => {
  const onSwitchLanguage = jest.fn();
  mockStatusStripProps = null;
  const screen = await render(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      language="en-AU"
      onSuccess={jest.fn()}
      onSwitchLanguage={onSwitchLanguage}
      runtime={runtime(async () => cashier())}
    />,
  );

  expect(mockStatusStripProps).toMatchObject({
    language: "en",
    onSwitchLanguage,
  });
  mockStatusStripProps.onSwitchLanguage();
  expect(onSwitchLanguage).toHaveBeenCalledTimes(1);
  await screen.unmount();
});

test("手动输入和 HID 回车都经同一安全 controller 成功后才进入 sales", async () => {
  const onSuccess = jest.fn();
  const signIn = jest.fn(async () => cashier());
  const screen = await render(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      language="zh"
      onSuccess={onSuccess}
      runtime={runtime(signIn)}
    />,
  );
  const input = screen.getByTestId("cashier-login-barcode");
  expect(input.props.autoFocus).toBe(true);
  expect(input.props.showSoftInputOnFocus).toBe(false);
  await act(async () => {
    fireEvent.changeText(input, " HID-123 ");
  });
  await act(async () => {
    fireEvent(input, "submitEditing", { nativeEvent: { text: " HID-123 " } });
  });

  await waitFor(() => {
    expect(signIn.mock.calls[0]).toEqual(["HID-123"]);
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });
});

test("收银员条码默认隐藏且显示按钮不改变输入值或软键盘状态", async () => {
  const screen = await render(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      language="zh"
      onSuccess={jest.fn()}
      runtime={runtime(async () => cashier())}
    />,
  );

  const input = screen.getByTestId("cashier-login-barcode");
  const visibilityButton = screen.getByTestId(
    "cashier-login-toggle-barcode-visibility",
  );
  expect(input.props.secureTextEntry).toBe(true);
  expect(input.props.showSoftInputOnFocus).toBe(false);
  expect(visibilityButton.props.accessibilityRole).toBe("button");
  expect(visibilityButton.props.accessibilityLabel).toBe("显示收银员条码");
  expect(visibilityButton.props.accessibilityState).toEqual({ disabled: false });
  expect(
    StyleSheet.flatten(visibilityButton.props.style),
  ).toMatchObject({ minHeight: 76, minWidth: 76 });

  const textInputPrototype = (
    TextInput as unknown as { prototype: { clear: jest.Mock } }
  ).prototype;
  textInputPrototype.clear.mockClear();
  await fireEvent.changeText(input, "HID-SECRET");
  await fireEvent.press(visibilityButton);
  // 非受控输入：切换显示只改 secureTextEntry，不回写、不清空原生内容。
  expect(screen.getByTestId("cashier-login-barcode").props.value).toBeUndefined();
  expect(textInputPrototype.clear).not.toHaveBeenCalled();
  expect(screen.getByTestId("cashier-login-barcode").props).toMatchObject({
    secureTextEntry: false,
    showSoftInputOnFocus: false,
  });
  expect(
    screen.getByTestId("cashier-login-toggle-barcode-visibility").props
      .accessibilityLabel,
  ).toBe("隐藏收银员条码");

  await fireEvent.press(
    screen.getByTestId("cashier-login-toggle-barcode-visibility"),
  );
  expect(screen.getByTestId("cashier-login-barcode").props).toMatchObject({
    secureTextEntry: true,
    showSoftInputOnFocus: false,
  });
  expect(textInputPrototype.clear).not.toHaveBeenCalled();
});

test("扫码默认不弹软键盘，常驻键盘按钮可手动开启且失焦后复位", async () => {
  const screen = await render(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      language="zh"
      onSuccess={jest.fn()}
      runtime={runtime(async () => cashier())}
    />,
  );

  expect(screen.getByText("默认使用扫码枪；手动输入请点键盘图标。")).toBeTruthy();
  const keyboardButton = screen.getByTestId("cashier-login-show-keyboard");
  expect(keyboardButton.props.accessibilityRole).toBe("button");
  expect(keyboardButton.props.accessibilityLabel).toBe("键盘");
  expect(
    StyleSheet.flatten(keyboardButton.props.style).minHeight,
  ).toBeGreaterThanOrEqual(44);

  expect(
    screen.getByTestId("cashier-login-barcode").props.showSoftInputOnFocus,
  ).toBe(false);
  await act(async () => {
    fireEvent.press(keyboardButton);
  });
  expect(
    screen.getByTestId("cashier-login-barcode").props.showSoftInputOnFocus,
  ).toBe(true);

  jest.useFakeTimers();
  try {
    await act(async () => {
      fireEvent.press(keyboardButton);
    });
    expect(
      screen.getByTestId("cashier-login-barcode").props.showSoftInputOnFocus,
    ).toBe(false);
    await act(() => {
      jest.runOnlyPendingTimers();
    });
    expect(
      screen.getByTestId("cashier-login-barcode").props.showSoftInputOnFocus,
    ).toBe(true);
  } finally {
    jest.useRealTimers();
  }

  await act(async () => {
    fireEvent(screen.getByTestId("cashier-login-barcode"), "blur");
  });
  expect(
    screen.getByTestId("cashier-login-barcode").props.showSoftInputOnFocus,
  ).toBe(false);
});

test("英文扫码提示完整保留，键盘入口只显示图标并让出输入宽度", async () => {
  const screen = await render(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      language="en"
      onSuccess={jest.fn()}
      runtime={runtime(async () => cashier())}
    />,
  );

  expect(screen.getByTestId("cashier-login-barcode").props.placeholder).toBe(
    "Scan cashier barcode",
  );
  expect(
    screen.getByText("Scanner ready; tap the keyboard icon for manual entry."),
  ).toBeTruthy();
  expect(screen.queryByText("Keyboard")).toBeNull();
  expect(
    screen.getByTestId("cashier-login-keyboard-icon").props.accessibilityLabel,
  ).toBe("keyboard-outline");
  const keyboardButton = screen.getByTestId("cashier-login-show-keyboard");
  expect(keyboardButton.props.accessibilityLabel).toBe("Keyboard");
  expect(StyleSheet.flatten(keyboardButton.props.style)).toMatchObject({
    minHeight: 76,
    minWidth: 76,
  });
});

test("手动软键盘聚焦时滚动表单揭示条码输入，HID 聚焦保持静默", async () => {
  const revealInput = jest
    .spyOn(
      ScrollView.prototype,
      "scrollResponderScrollNativeHandleToKeyboard",
    )
    .mockImplementation(() => undefined);
  const screen = await render(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      language="zh"
      onSuccess={jest.fn()}
      runtime={runtime(async () => cashier())}
    />,
  );

  try {
    expect(screen.getByTestId("cashier-login-keyboard-scroll").props).toMatchObject(
      {
        automaticallyAdjustKeyboardInsets: true,
        keyboardDismissMode: "interactive",
        keyboardShouldPersistTaps: "handled",
      },
    );
    await fireEvent(screen.getByTestId("cashier-login-barcode"), "focus", {
      target: 201,
    });
    expect(revealInput).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId("cashier-login-show-keyboard"));
    await waitFor(() => {
      expect(revealInput).toHaveBeenCalledTimes(1);
      expect(revealInput).toHaveBeenCalledWith(201, 16, true);
    });
  } finally {
    revealInput.mockRestore();
    await screen.unmount();
  }
});

test("可见条码输入接管 HID 焦点，失焦和卸载都会释放", async () => {
  const onManualInputFocusChange = jest.fn();
  const screen = await render(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      language="zh"
      onManualInputFocusChange={onManualInputFocusChange}
      onSuccess={jest.fn()}
      runtime={runtime(async () => cashier())}
    />,
  );
  const input = screen.getByTestId("cashier-login-barcode");

  expect(input.props.autoFocus).toBe(true);
  await act(async () => {
    fireEvent(input, "focus");
  });
  expect(onManualInputFocusChange.mock.calls).toEqual([[true]]);

  await act(async () => {
    fireEvent(input, "blur");
  });
  expect(onManualInputFocusChange.mock.calls).toEqual([[true], [false]]);

  await act(async () => {
    fireEvent(input, "focus");
  });
  await screen.unmount();
  expect(onManualInputFocusChange.mock.calls).toEqual([
    [true],
    [false],
    [true],
    [false],
  ]);
});

test("HID Enter 登录待定时保持可见输入所有权并拒绝重复提交", async () => {
  let resolveSignIn: ((value: PosCashierSummary) => void) | undefined;
  const signIn = jest.fn(
    () =>
      new Promise<PosCashierSummary>((resolve) => {
        resolveSignIn = resolve;
      }),
  );
  const onManualInputFocusChange = jest.fn();
  const onSuccess = jest.fn();
  const screen = await render(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      language="zh"
      onManualInputFocusChange={onManualInputFocusChange}
      onSuccess={onSuccess}
      runtime={runtime(signIn)}
    />,
  );
  const input = screen.getByTestId("cashier-login-barcode");

  expect(input.props.submitBehavior).toBe("submit");
  await act(async () => {
    input.props.onFocus();
    input.props.onChangeText(" HID-PENDING ");
  });
  const activeInput = screen.getByTestId("cashier-login-barcode");
  await act(async () => {
    activeInput.props.onSubmitEditing();
    await Promise.resolve();
  });
  expect(signIn).toHaveBeenCalledTimes(1);
  expect(
    screen.getByTestId("cashier-login-toggle-barcode-visibility").props
      .accessibilityState,
  ).toEqual({ disabled: true });

  await act(async () => {
    activeInput.props.onSubmitEditing();
    activeInput.props.onBlur();
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(onManualInputFocusChange.mock.calls).toEqual([[true]]);

    resolveSignIn?.(cashier());
    await Promise.resolve();
  });
  expect(onSuccess).toHaveBeenCalledTimes(1);
});

type TextInputPrototypeMocks = {
  focus: jest.Mock;
  setNativeProps: jest.Mock;
};

function textInputPrototypeMocks(): TextInputPrototypeMocks {
  const prototype = (TextInput as unknown as { prototype: TextInputPrototypeMocks })
    .prototype;
  prototype.focus.mockClear();
  prototype.setNativeProps.mockClear();
  return prototype;
}

/** 渲染登录页，让条码框聚焦并扫一枪，停在「核验中」等待调用方决定结果。 */
async function renderPendingRejectedLogin() {
  let rejectSignIn: ((reason: Error) => void) | undefined;
  const signIn = jest.fn(
    () =>
      new Promise<PosCashierSummary>((_resolve, reject) => {
        rejectSignIn = reject;
      }),
  );
  const onManualInputFocusChange = jest.fn();
  const screen = await render(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      language="zh"
      onManualInputFocusChange={onManualInputFocusChange}
      onSuccess={jest.fn()}
      runtime={runtime(signIn)}
    />,
  );
  await act(async () => {
    const input = screen.getByTestId("cashier-login-barcode");
    input.props.onFocus();
    input.props.onChangeText(" HID-REJECT ");
  });
  await act(async () => {
    screen.getByTestId("cashier-login-barcode").props.onSubmitEditing();
    await Promise.resolve();
  });
  expect(signIn).toHaveBeenCalledTimes(1);
  const reject = async (): Promise<void> => {
    await act(async () => {
      rejectSignIn?.(new Error("rejected"));
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.getByTestId("cashier-login-error")).toBeTruthy(),
    );
  };
  return { onManualInputFocusChange, reject, screen };
}

async function waitPastFocusRestoreCheck(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 400));
  });
}

test("登录被拒（0256 现场）：核验期间条码框保持可编辑、焦点不离开，失败后不用拉焦点也不交出扫码", async () => {
  const textInputPrototype = textInputPrototypeMocks();
  const { onManualInputFocusChange, reject, screen } =
    await renderPendingRejectedLogin();

  // 核验中仍可编辑：安卓不会把焦点交给顶栏按钮。
  expect(screen.getByTestId("cashier-login-barcode").props.editable).toBe(true);

  await reject();
  await waitPastFocusRestoreCheck();

  expect(textInputPrototype.focus).not.toHaveBeenCalled();
  expect(textInputPrototype.setNativeProps).toHaveBeenCalledWith({
    showSoftInputOnFocus: false,
  });
  expect(
    screen.getByTestId("cashier-login-barcode").props.showSoftInputOnFocus,
  ).toBe(false);
  // 条码框一直在接扫码，隐藏捕获保持关闭。
  expect(onManualInputFocusChange.mock.calls).toEqual([[true]]);
  await screen.unmount();
});

test("核验期间条码框失焦（如点了别处）：被拒后拉回焦点，拉回成功就继续由条码框接扫码", async () => {
  const textInputPrototype = textInputPrototypeMocks();
  let editableWhenFocusRequested: boolean | undefined;
  textInputPrototype.focus.mockImplementationOnce(function (this: {
    props: { editable?: boolean; onFocus?: () => void };
  }) {
    editableWhenFocusRequested = this.props.editable;
    // 原生聚焦成功会回一个 onFocus。
    this.props.onFocus?.();
  });
  const { onManualInputFocusChange, reject, screen } =
    await renderPendingRejectedLogin();

  await act(async () => {
    screen.getByTestId("cashier-login-barcode").props.onBlur();
  });
  // 核验中失焦先不交出扫码。
  expect(onManualInputFocusChange.mock.calls).toEqual([[true]]);

  await reject();
  await waitFor(() => expect(textInputPrototype.focus).toHaveBeenCalledTimes(1));
  expect(editableWhenFocusRequested).toBe(true);
  await waitPastFocusRestoreCheck();

  expect(onManualInputFocusChange.mock.calls).toEqual([[true]]);
  await screen.unmount();
});

test("核验期间失焦、被拒后焦点拉不回：稍后把扫码交给隐藏捕获，下一枪不会无处可去", async () => {
  const textInputPrototype = textInputPrototypeMocks();
  const { onManualInputFocusChange, reject, screen } =
    await renderPendingRejectedLogin();

  await act(async () => {
    screen.getByTestId("cashier-login-barcode").props.onBlur();
  });
  await reject();
  // focus() 落空：没有 onFocus 回来。
  await waitFor(() => expect(textInputPrototype.focus).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(onManualInputFocusChange.mock.calls).toEqual([[true], [false]]),
  );

  // 之后收银员点回条码框，扫码重新由条码框接。
  await act(async () => {
    screen.getByTestId("cashier-login-barcode").props.onFocus();
  });
  expect(onManualInputFocusChange.mock.calls).toEqual([[true], [false], [true]]);
  await screen.unmount();
});

test("登录提交后清空已扫描内容，失败重试不会与下一条码拼接", async () => {
  const signIn = jest.fn(async () => {
    throw new Error("rejected");
  });
  const textInputPrototype = (
    TextInput as unknown as { prototype: { clear: jest.Mock } }
  ).prototype;
  textInputPrototype.clear.mockClear();
  const screen = await render(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      language="zh"
      onSuccess={jest.fn()}
      runtime={runtime(signIn)}
    />,
  );

  await fireEvent.changeText(
    screen.getByTestId("cashier-login-barcode"),
    "HID-FIRST",
  );
  await fireEvent.press(
    screen.getByTestId("cashier-login-toggle-barcode-visibility"),
  );
  expect(screen.getByTestId("cashier-login-barcode").props.secureTextEntry).toBe(
    false,
  );
  await act(async () => {
    screen.getByTestId("cashier-login-barcode").props.onSubmitEditing();
  });
  await waitFor(() => {
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("cashier-login-error")).toBeTruthy();
  });
  // 提交时请求原生清空；测试环境的 clear() 是空实现，正好模拟「清空被原生丢弃」。
  expect(textInputPrototype.clear).toHaveBeenCalled();
  expect(screen.getByTestId("cashier-login-barcode").props.secureTextEntry).toBe(
    true,
  );

  await act(async () => {
    // 原生仍留着上一枪，下一枪接在后面回传；只取新增部分，不拼接。
    fireEvent.changeText(
      screen.getByTestId("cashier-login-barcode"),
      "HID-FIRSTHID-SECOND",
    );
  });
  await act(async () => {
    screen.getByTestId("cashier-login-barcode").props.onSubmitEditing();
  });
  await waitFor(() => {
    expect(signIn.mock.calls).toEqual([["HID-FIRST"], ["HID-SECOND"]]);
  });
  await screen.unmount();
});

test("USB 枪回车以原生回传全文为准：JS 镜像还没追上最后几位也不会提交残码", async () => {
  const signIn = jest.fn(async () => cashier());
  const screen = await render(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      language="zh"
      onSuccess={jest.fn()}
      runtime={runtime(signIn)}
    />,
  );
  const input = screen.getByTestId("cashier-login-barcode");
  await act(async () => {
    fireEvent.changeText(input, "10427");
  });
  await act(async () => {
    fireEvent(screen.getByTestId("cashier-login-barcode"), "submitEditing", {
      nativeEvent: { text: "1042701" },
    });
  });
  await waitFor(() => expect(signIn.mock.calls).toEqual([["1042701"]]));
  await screen.unmount();
});

test("回车与停顿自动提交先后到达同一枪时只提交一次", async () => {
  let resolveSignIn: ((value: PosCashierSummary) => void) | undefined;
  const signIn = jest.fn(
    () =>
      new Promise<PosCashierSummary>((resolve) => {
        resolveSignIn = resolve;
      }),
  );
  const screen = await render(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      language="zh"
      onSuccess={jest.fn()}
      runtime={runtime(signIn)}
    />,
  );
  await act(async () => {
    fireEvent.changeText(screen.getByTestId("cashier-login-barcode"), "1042701");
  });
  await act(async () => {
    fireEvent(screen.getByTestId("cashier-login-barcode"), "submitEditing", {
      nativeEvent: { text: "1042701" },
    });
  });
  await act(async () => {
    resolveSignIn?.(cashier());
    await Promise.resolve();
  });
  // 同一次回车再次到达：原生全文已全部记为已提交，取到空串，controller 直接以 BARCODE_REQUIRED 拒绝而不打服务端。
  await act(async () => {
    screen.getByTestId("cashier-login-barcode").props.onSubmitEditing({
      nativeEvent: { text: "1042701" },
    });
    await Promise.resolve();
  });
  expect(signIn.mock.calls).toEqual([["1042701"]]);
  await screen.unmount();
});

test("扫码枪一码连读两遍：登录只提交第一遍，并留一条带重复长度的诊断", async () => {
  // 整码两遍（26 位）与第一遍回车处理前只挤进第二遍开头 2 位（15 位），都是线上出现过的长度。
  const code = "2900000000012";
  for (const nativeText of [code + code, code + code.slice(0, 2)]) {
    const signIn = jest.fn(async () => cashier());
    const onLoginDiagnostic = jest.fn();
    const onSuccess = jest.fn();
    const screen = await render(
      <CashierLoginScreen
        controller={new CashierLoginController(store())}
        language="zh"
        onLoginDiagnostic={onLoginDiagnostic}
        onSuccess={onSuccess}
        runtime={runtime(signIn)}
      />,
    );
    await act(async () => {
      fireEvent.changeText(
        screen.getByTestId("cashier-login-barcode"),
        nativeText,
      );
    });
    await act(async () => {
      fireEvent(screen.getByTestId("cashier-login-barcode"), "submitEditing", {
        nativeEvent: { text: nativeText },
      });
    });
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(signIn.mock.calls).toEqual([[code]]);
    expect(onLoginDiagnostic).toHaveBeenCalledTimes(1);
    expect(onLoginDiagnostic.mock.calls[0]?.[0]).toMatchObject({
      outcome: "accepted-after-mismatch",
      submittedLength: 13,
      trace: {
        nativeTextLength: nativeText.length,
        repeatedReadLength: nativeText.length - code.length,
        staleNativePrefixLength: 0,
      },
    });
    await screen.unmount();
  }
});

test("核验期间挤进来的第二遍剩余数字作废：登录失败后不会留在框里，也不会拼进下一枪", async () => {
  let rejectSignIn: ((reason: Error) => void) | undefined;
  const signIn = jest
    .fn<(barcode: string) => Promise<PosCashierSummary>>()
    .mockImplementationOnce(
      () =>
        new Promise<PosCashierSummary>((_resolve, reject) => {
          rejectSignIn = reject;
        }),
    )
    .mockResolvedValueOnce(cashier());
  const onSuccess = jest.fn();
  const screen = await render(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      language="zh"
      onSuccess={onSuccess}
      runtime={runtime(signIn)}
    />,
  );
  const first = "2900000000012";
  const second = "2900000000029";
  const input = screen.getByTestId("cashier-login-barcode");
  await act(async () => {
    input.props.onChangeText(first + first.slice(0, 2));
  });
  await act(async () => {
    screen.getByTestId("cashier-login-barcode").props.onSubmitEditing({
      nativeEvent: { text: first + first.slice(0, 2) },
    });
    await Promise.resolve();
  });
  // 核验期间（条码框保持可编辑），第二遍又挤进 4 位（原生清空被丢弃，接在旧内容后面）。
  const residue = first + first.slice(0, 6);
  await act(async () => {
    screen.getByTestId("cashier-login-barcode").props.onChangeText(residue);
  });
  await act(async () => {
    rejectSignIn?.(new Error("rejected"));
    await Promise.resolve();
    await Promise.resolve();
  });
  await waitFor(() =>
    expect(screen.getByTestId("cashier-login-error")).toBeTruthy(),
  );

  // 点登录按钮：剩余的 4 位已作废，只提示扫码，不发请求。
  await fireEvent.press(screen.getByTestId("cashier-login-submit"));
  await waitFor(() =>
    expect(screen.getByText("请输入或扫描收银员条码。")).toBeTruthy(),
  );
  expect(signIn.mock.calls).toEqual([[first]]);

  // 下一枪只取新增部分。
  await act(async () => {
    fireEvent.changeText(
      screen.getByTestId("cashier-login-barcode"),
      residue + second,
    );
  });
  await act(async () => {
    fireEvent(screen.getByTestId("cashier-login-barcode"), "submitEditing", {
      nativeEvent: { text: residue + second },
    });
  });
  await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
  expect(signIn.mock.calls).toEqual([[first], [second]]);
  await screen.unmount();
});

test("应用内键盘手输的内容不按连读处理，原样提交", async () => {
  const original = Platform.OS;
  Platform.OS = "android";
  try {
    const signIn = jest.fn(async () => cashier());
    const screen = await render(
      <CashierLoginScreen
        controller={new CashierLoginController(store())}
        language="zh"
        onSuccess={jest.fn()}
        runtime={runtime(signIn)}
      />,
    );
    await fireEvent.press(screen.getByTestId("cashier-login-show-keyboard"));
    for (let index = 0; index < 14; index += 1) {
      await fireEvent.press(
        screen.getByTestId("cashier-login-manual-keyboard-key-1"),
      );
    }
    await fireEvent.press(screen.getByTestId("cashier-login-submit"));
    await waitFor(() => expect(signIn.mock.calls).toEqual([["1".repeat(14)]]));
    await screen.unmount();
  } finally {
    Platform.OS = original;
  }
});

test("扫码登录被拒时回调脱敏诊断：只有长度、类别、与上一枪的关系，不含条码内容", async () => {
  const signIn = jest.fn(async () => {
    throw new HbposApiError("rejected", {
      kind: "http",
      status: 401,
      code: "CASHIER_LOGIN_FAILED",
    });
  });
  const onLoginDiagnostic = jest.fn();
  const screen = await render(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      language="zh"
      onLoginDiagnostic={onLoginDiagnostic}
      onSuccess={jest.fn()}
      runtime={runtime(signIn)}
    />,
  );

  await act(async () => {
    fireEvent.changeText(screen.getByTestId("cashier-login-barcode"), "1042701");
  });
  await act(async () => {
    fireEvent(screen.getByTestId("cashier-login-barcode"), "submitEditing", {
      nativeEvent: { text: "1042701" },
    });
  });
  await waitFor(() => expect(onLoginDiagnostic).toHaveBeenCalledTimes(1));
  // 第二枪被截断（原生清空被丢弃 + 只送到前 4 位）。
  await act(async () => {
    fireEvent.changeText(
      screen.getByTestId("cashier-login-barcode"),
      "10427011042",
    );
  });
  await act(async () => {
    fireEvent(screen.getByTestId("cashier-login-barcode"), "submitEditing", {
      nativeEvent: { text: "10427011042" },
    });
  });
  await waitFor(() => expect(onLoginDiagnostic).toHaveBeenCalledTimes(2));

  expect(signIn.mock.calls).toEqual([["1042701"], ["1042"]]);
  const [first] = onLoginDiagnostic.mock.calls[0] as [Record<string, unknown>];
  expect(first).toMatchObject({
    outcome: "rejected",
    trigger: "enter",
    submittedLength: 7,
    characterClass: "digits",
    relationToPrevious: "none",
    errorCode: "http:401:CASHIER_LOGIN_FAILED",
    trace: expect.objectContaining({
      nativeTextLength: 7,
      staleNativePrefixLength: 0,
      jsMirrorMatched: true,
    }),
  });
  const [second] = onLoginDiagnostic.mock.calls[1] as [Record<string, unknown>];
  expect(second).toMatchObject({
    submittedLength: 4,
    relationToPrevious: "prefix-of-previous",
    trace: expect.objectContaining({
      nativeTextLength: 11,
      staleNativePrefixLength: 7,
    }),
  });
  for (const [diagnostic] of onLoginDiagnostic.mock.calls) {
    expect(JSON.stringify(diagnostic)).not.toMatch(/1042/u);
  }
  await screen.unmount();
});

test("原生清空被丢弃但差量提交后登录成功：留一条 accepted-after-mismatch 诊断", async () => {
  const signIn = jest
    .fn<(barcode: string) => Promise<PosCashierSummary>>()
    .mockRejectedValueOnce(new Error("rejected"))
    .mockResolvedValueOnce(cashier());
  const onLoginDiagnostic = jest.fn();
  const onSuccess = jest.fn();
  const screen = await render(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      language="zh"
      onLoginDiagnostic={onLoginDiagnostic}
      onSuccess={onSuccess}
      runtime={runtime(signIn)}
    />,
  );
  await act(async () => {
    fireEvent.changeText(screen.getByTestId("cashier-login-barcode"), "WRONG");
  });
  await act(async () => {
    fireEvent(screen.getByTestId("cashier-login-barcode"), "submitEditing", {
      nativeEvent: { text: "WRONG" },
    });
  });
  await waitFor(() => expect(onLoginDiagnostic).toHaveBeenCalledTimes(1));
  await act(async () => {
    fireEvent.changeText(screen.getByTestId("cashier-login-barcode"), "WRONG1042701");
  });
  await act(async () => {
    fireEvent(screen.getByTestId("cashier-login-barcode"), "submitEditing", {
      nativeEvent: { text: "WRONG1042701" },
    });
  });
  await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
  expect(signIn.mock.calls).toEqual([["WRONG"], ["1042701"]]);
  expect(onLoginDiagnostic).toHaveBeenCalledTimes(2);
  expect(onLoginDiagnostic.mock.calls[1]?.[0]).toMatchObject({
    outcome: "accepted-after-mismatch",
    trigger: "enter",
    submittedLength: 7,
    errorCode: "none",
    trace: expect.objectContaining({ staleNativePrefixLength: 5 }),
  });
  await screen.unmount();
});

test("空框点「进入收银」只提示，不写扫码诊断", async () => {
  const onLoginDiagnostic = jest.fn();
  const screen = await render(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      language="zh"
      onLoginDiagnostic={onLoginDiagnostic}
      onSuccess={jest.fn()}
      runtime={runtime(async () => cashier())}
    />,
  );
  await act(async () => {
    fireEvent.press(screen.getByTestId("cashier-login-submit"));
  });
  await waitFor(() =>
    expect(screen.getByText("请输入或扫描收银员条码。")).toBeTruthy(),
  );
  expect(onLoginDiagnostic).not.toHaveBeenCalled();
  await screen.unmount();
});

test("紧急二维码时钟回拨显示专用安全提示且不进入 sales", async () => {
  const onSuccess = jest.fn();
  const screen = await render(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      language="zh"
      onSuccess={onSuccess}
      runtime={runtime(async () => {
        throw new HbposApiError("rejected", {
          kind: "envelope",
          code: "EMERGENCY_CLOCK_ROLLBACK",
        });
      })}
    />,
  );
  await act(async () => {
    fireEvent.changeText(
      screen.getByTestId("cashier-login-barcode"),
      "HBPOSE2-signed",
    );
  });
  await act(async () => {
    fireEvent.press(screen.getByTestId("cashier-login-submit"));
  });

  await waitFor(() => {
    expect(screen.getByText(/系统时间早于可信时间/)).toBeTruthy();
    expect(onSuccess).not.toHaveBeenCalled();
  });
});

test("明确拒绝显示错误且不进入 sales", async () => {
  const onSuccess = jest.fn();
  const screen = await render(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      language="en"
      onSuccess={onSuccess}
      runtime={runtime(async () => {
        throw new Error("rejected");
      })}
    />,
  );
  expect(
    screen.getByText("Scanner ready; tap the keyboard icon for manual entry."),
  ).toBeTruthy();
  expect(
    screen.getByTestId("cashier-login-toggle-barcode-visibility").props
      .accessibilityLabel,
  ).toBe("Show cashier barcode");
  await act(async () => {
    fireEvent.press(screen.getByTestId("cashier-login-show-keyboard"));
  });
  expect(
    screen.getByTestId("cashier-login-barcode").props.showSoftInputOnFocus,
  ).toBe(true);
  await act(async () => {
    fireEvent.changeText(screen.getByTestId("cashier-login-barcode"), "NOPE");
  });
  await act(async () => {
    fireEvent.press(screen.getByTestId("cashier-login-submit"));
  });

  await waitFor(() => {
    expect(screen.getByText(/not accepted/)).toBeTruthy();
    expect(
      screen.getByTestId("cashier-login-barcode").props.showSoftInputOnFocus,
    ).toBe(false);
    expect(onSuccess).not.toHaveBeenCalled();
  });
});

test("登录页网络检测入口在终端未就绪时也可点，不传回调则不显示", async () => {
  const onOpenNetworkCheck = jest.fn();
  const notReady = {
    ...runtime(async () => cashier()),
    services: null,
  } as unknown as CashierLoginRuntime;
  const screen = await render(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      onOpenNetworkCheck={onOpenNetworkCheck}
      onSuccess={jest.fn()}
      runtime={notReady}
    />,
  );
  await fireEvent.press(screen.getByTestId("cashier-login-network-check"));
  expect(onOpenNetworkCheck).toHaveBeenCalledTimes(1);

  await screen.rerender(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      onSuccess={jest.fn()}
      runtime={notReady}
    />,
  );
  expect(screen.queryByTestId("cashier-login-network-check")).toBeNull();
});

/** 考勤码假数据源：测试里直接推送控制器状态。 */
function attendanceSource(overrides: Partial<AttendanceQrState> = {}) {
  let state: AttendanceQrState = {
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
  const listeners = new Set<() => void>();
  return {
    destroy: jest.fn(),
    getState: () => state,
    publish(patch: Partial<AttendanceQrState>) {
      state = { ...state, ...patch };
      for (const listener of listeners) listener();
    },
    start: jest.fn(),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

test("登录页左栏显示员工打卡码：品牌区收成一行，码正中有倒计时，右侧登录表单照常", async () => {
  const source = attendanceSource();
  const screen = await render(
    <CashierLoginScreen
      attendanceQr={source}
      controller={new CashierLoginController(store())}
      language="zh"
      onSuccess={jest.fn()}
      runtime={runtime(async () => cashier())}
    />,
  );

  expect(screen.getByTestId("login-attendance-qr-card")).toBeTruthy();
  const image = screen.getByTestId("login-attendance-qr-image");
  expect(image.props.source).toEqual({ uri: "data:image/png;base64,QQ==" });
  expect(
    screen.getByTestId("login-attendance-qr-image-countdown").props
      .accessibilityLabel,
  ).toBe("剩余 12 秒");
  expect(screen.getByText("员工打卡")).toBeTruthy();
  expect(screen.getByText("在线验证")).toBeTruthy();
  expect(screen.getByText("POS 设备 IPAD-02")).toBeTruthy();
  // 品牌标题仍在，原来那段长说明让位给打卡区。
  expect(screen.getByText("准备开始下一笔收银")).toBeTruthy();
  expect(
    screen.queryByText(/此终端只允许已获本门店授权的员工进入收银/),
  ).toBeNull();
  // 右侧收银员登录表单不受影响。
  expect(screen.getByTestId("cashier-login-barcode")).toBeTruthy();
  expect(screen.getByTestId("cashier-login-submit")).toBeTruthy();

  await act(async () => {
    source.publish({ secondsRemaining: 7, online: false, statusCode: "offline-signed" });
  });
  expect(
    screen.getByTestId("login-attendance-qr-image-countdown").props
      .accessibilityLabel,
  ).toBe("剩余 7 秒");
  expect(screen.getByText("离线签名")).toBeTruthy();
});

test("登录页考勤码没有码图时按状态显示说明，不挡登录", async () => {
  const source = attendanceSource({
    kind: "unavailable",
    online: false,
    qrImageUri: null,
    secondsRemaining: 0,
    statusCode: "enable-online",
  });
  const screen = await render(
    <CashierLoginScreen
      attendanceQr={source}
      controller={new CashierLoginController(store())}
      language="zh"
      onSuccess={jest.fn()}
      runtime={runtime(async () => cashier())}
    />,
  );

  expect(screen.getByTestId("login-attendance-qr-placeholder")).toBeTruthy();
  expect(screen.getByText("请先联网启用")).toBeTruthy();
  expect(screen.queryByTestId("login-attendance-qr-image")).toBeNull();
  expect(screen.queryByTestId("attendance-qr-status")).toBeNull();

  await act(async () => {
    source.publish({
      kind: "clock-invalid",
      requiresOnlineResync: true,
      statusCode: "clock-rollback",
    });
  });
  expect(screen.getByText("时钟变化，需要校时")).toBeTruthy();
  expect(screen.getByTestId("cashier-login-submit")).toBeTruthy();
});

test("没有考勤码或终端未就绪时，登录页左栏保持原来的品牌介绍", async () => {
  const withoutQr = await render(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      language="zh"
      onSuccess={jest.fn()}
      runtime={runtime(async () => cashier())}
    />,
  );
  expect(withoutQr.queryByTestId("login-attendance-qr-card")).toBeNull();
  expect(
    withoutQr.getByText(/此终端只允许已获本门店授权的员工进入收银/),
  ).toBeTruthy();
  await withoutQr.unmount();

  // 终端未就绪（设备还没授权 / 被锁定）：传了考勤码也不显示。
  const notReady = {
    ...runtime(async () => cashier()),
    services: null,
  } as unknown as CashierLoginRuntime;
  const blocked = await render(
    <CashierLoginScreen
      attendanceQr={attendanceSource()}
      controller={new CashierLoginController(store())}
      language="zh"
      onSuccess={jest.fn()}
      runtime={notReady}
    />,
  );
  expect(blocked.queryByTestId("login-attendance-qr-card")).toBeNull();
  expect(
    blocked.getByText(/此终端只允许已获本门店授权的员工进入收银/),
  ).toBeTruthy();
});

test("登录页蓝牙扫码枪入口：传回调才显示（旧原生包不带 BLE 服务时不传），终端未就绪也可点，中英文文案", async () => {
  const onOpenBleScanner = jest.fn();
  const notReady = {
    ...runtime(async () => cashier()),
    services: null,
  } as unknown as CashierLoginRuntime;
  const screen = await render(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      language="zh"
      onOpenBleScanner={onOpenBleScanner}
      onSuccess={jest.fn()}
      runtime={notReady}
    />,
  );
  expect(screen.getByText("蓝牙扫码枪")).toBeTruthy();
  await fireEvent.press(screen.getByTestId("cashier-login-ble-scanner"));
  expect(onOpenBleScanner).toHaveBeenCalledTimes(1);
  expect(
    StyleSheet.flatten(
      screen.getByTestId("cashier-login-ble-scanner").props.style,
    ).minHeight,
  ).toBeGreaterThanOrEqual(56);

  await screen.rerender(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      language="en"
      onOpenBleScanner={onOpenBleScanner}
      onSuccess={jest.fn()}
      runtime={notReady}
    />,
  );
  expect(screen.getByText("Bluetooth scanner")).toBeTruthy();

  await screen.rerender(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      onSuccess={jest.fn()}
      runtime={notReady}
    />,
  );
  expect(screen.queryByTestId("cashier-login-ble-scanner")).toBeNull();
  await screen.unmount();
});

test("安卓平板：键盘图标改开 App 内键盘，手输草稿经同一 controller 登录；收起后恢复扫码输入框", async () => {
  const original = Platform.OS;
  Platform.OS = "android";
  try {
    const onSuccess = jest.fn();
    const signIn = jest.fn(async () => cashier());
    const screen = await render(
      <CashierLoginScreen
        controller={new CashierLoginController(store())}
        language="zh"
        onSuccess={onSuccess}
        runtime={runtime(signIn)}
      />,
    );
    expect(screen.queryByTestId("cashier-login-manual-keyboard-dock")).toBeNull();

    await fireEvent.press(screen.getByTestId("cashier-login-show-keyboard"));
    // 系统输入法在插着扫码枪时不会弹：改用面板，原生输入框让位给只读草稿框。
    expect(screen.getByTestId("cashier-login-manual-keyboard-dock")).toBeTruthy();
    expect(screen.queryByTestId("cashier-login-barcode")).toBeNull();
    expect(screen.queryByTestId("cashier-login-manual-keyboard-key-system")).toBeNull();

    // 默认数字键盘；要输字母先点「ABC」。
    await fireEvent.press(
      screen.getByTestId("cashier-login-manual-keyboard-key-letters"),
    );
    for (const key of ["H", "I", "1"]) {
      await fireEvent.press(
        screen.getByTestId(`cashier-login-manual-keyboard-key-${key}`),
      );
    }
    // 默认遮罩：只看到圆点，不泄漏条码。
    expect(screen.queryByText("HI1")).toBeNull();
    expect(screen.getByText("\u2022\u2022\u2022")).toBeTruthy();

    await fireEvent.press(
      screen.getByTestId("cashier-login-manual-keyboard-key-backspace"),
    );
    await fireEvent.press(
      screen.getByTestId("cashier-login-manual-keyboard-key-1"),
    );
    await fireEvent.press(
      screen.getByTestId("cashier-login-manual-keyboard-key-search"),
    );
    await waitFor(() => {
      expect(signIn).toHaveBeenCalledTimes(1);
      expect(signIn.mock.calls[0]).toEqual(["HI1"]);
      expect(onSuccess).toHaveBeenCalledTimes(1);
    });
  } finally {
    Platform.OS = original;
  }
});

test("安卓平板：App 内键盘打开时，点页面上的登录大按钮也提交键盘草稿；收起键盘后仍提交扫码输入框", async () => {
  const original = Platform.OS;
  Platform.OS = "android";
  try {
    const signIn = jest.fn(async () => {
      throw new Error("rejected");
    });
    const screen = await render(
      <CashierLoginScreen
        controller={new CashierLoginController(store())}
        language="en"
        onSuccess={jest.fn()}
        runtime={runtime(signIn)}
      />,
    );
    await fireEvent.press(screen.getByTestId("cashier-login-show-keyboard"));
    for (const key of ["2", "9", "1"]) {
      await fireEvent.press(
        screen.getByTestId(`cashier-login-manual-keyboard-key-${key}`),
      );
    }
    await fireEvent.press(screen.getByTestId("cashier-login-submit"));
    // 回归：大按钮曾只读原生输入框（此时已卸载、内容为空），提示「Enter or scan a cashier barcode.」且不发请求。
    await waitFor(() => expect(signIn.mock.calls).toEqual([["291"]]));
    expect(screen.queryByText("Enter or scan a cashier barcode.")).toBeNull();

    // 收起键盘后回到扫码输入框：大按钮仍取原生文本，不受键盘草稿影响。
    await fireEvent.press(screen.getByTestId("cashier-login-show-keyboard"));
    await fireEvent.changeText(
      screen.getByTestId("cashier-login-barcode"),
      "1042701",
    );
    await fireEvent.press(screen.getByTestId("cashier-login-submit"));
    await waitFor(() =>
      expect(signIn.mock.calls).toEqual([["291"], ["1042701"]]),
    );
    await screen.unmount();
  } finally {
    Platform.OS = original;
  }
});

test("安卓平板：再点键盘图标收起面板，恢复原生扫码输入框；iPad 不显示该面板", async () => {
  const original = Platform.OS;
  try {
    Platform.OS = "android";
    const screen = await render(
      <CashierLoginScreen
        controller={new CashierLoginController(store())}
        language="zh"
        onSuccess={jest.fn()}
        runtime={runtime(async () => cashier())}
      />,
    );
    await fireEvent.press(screen.getByTestId("cashier-login-show-keyboard"));
    expect(screen.queryByTestId("cashier-login-barcode")).toBeNull();
    await fireEvent.press(screen.getByTestId("cashier-login-show-keyboard"));
    expect(screen.queryByTestId("cashier-login-manual-keyboard-dock")).toBeNull();
    expect(screen.getByTestId("cashier-login-barcode")).toBeTruthy();
    await act(async () => screen.unmount());

    Platform.OS = "ios";
    const ios = await render(
      <CashierLoginScreen
        controller={new CashierLoginController(store())}
        language="zh"
        onSuccess={jest.fn()}
        runtime={runtime(async () => cashier())}
      />,
    );
    await fireEvent.press(ios.getByTestId("cashier-login-show-keyboard"));
    expect(ios.queryByTestId("cashier-login-manual-keyboard-dock")).toBeNull();
    expect(ios.getByTestId("cashier-login-barcode")).toBeTruthy();
  } finally {
    Platform.OS = original;
  }
});

test("登录页远程协助入口：传回调才显示，与其他次要按钮同尺寸同样式；没配好挂黄点、读屏说「需要配置」", async () => {
  const onOpenRemoteAssist = jest.fn();
  const notReady = {
    ...runtime(async () => cashier()),
    services: null,
  } as unknown as CashierLoginRuntime;
  const screen = await render(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      language="zh"
      onOpenBleScanner={jest.fn()}
      onOpenRemoteAssist={onOpenRemoteAssist}
      onSuccess={jest.fn()}
      runtime={notReady}
    />,
  );
  const button = screen.getByTestId("cashier-login-remote-assist");
  expect(screen.getByText("远程协助")).toBeTruthy();
  // 终端未就绪也能点（登录前就要能叫总部帮忙）。
  await fireEvent.press(button);
  expect(onOpenRemoteAssist).toHaveBeenCalledTimes(1);
  // 与蓝牙扫码枪按钮同高、同底色（quiet）。
  const remoteStyle = StyleSheet.flatten(button.props.style);
  const bleStyle = StyleSheet.flatten(
    screen.getByTestId("cashier-login-ble-scanner").props.style,
  );
  expect(remoteStyle.minHeight).toBe(bleStyle.minHeight);
  expect(remoteStyle.backgroundColor).toBe(bleStyle.backgroundColor);
  expect(remoteStyle.borderColor).toBe(bleStyle.borderColor);
  expect(screen.getAllByLabelText("headset").length).toBeGreaterThan(0);
  // 默认（已就绪或读不到）不挂黄点，读屏只读按钮名。
  expect(screen.queryByTestId("cashier-login-remote-assist-attention")).toBeNull();
  expect(button.props.accessibilityLabel).toBe("远程协助");

  await screen.rerender(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      language="zh"
      onOpenRemoteAssist={onOpenRemoteAssist}
      onSuccess={jest.fn()}
      remoteAssistNeedsAttention
      runtime={notReady}
    />,
  );
  expect(screen.getByTestId("cashier-login-remote-assist-attention")).toBeTruthy();
  expect(
    screen.getByTestId("cashier-login-remote-assist").props.accessibilityLabel,
  ).toBe("远程协助，需要配置");

  await screen.rerender(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      language="en"
      onOpenRemoteAssist={onOpenRemoteAssist}
      onSuccess={jest.fn()}
      remoteAssistNeedsAttention
      runtime={notReady}
    />,
  );
  expect(screen.getByText("Remote help")).toBeTruthy();
  expect(
    screen.getByTestId("cashier-login-remote-assist").props.accessibilityLabel,
  ).toBe("Remote help, needs setup");

  // 不传回调（iPad、旧安卓包）：不显示按钮，传了黄点也不显示。
  await screen.rerender(
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      language="zh"
      onSuccess={jest.fn()}
      remoteAssistNeedsAttention
      runtime={notReady}
    />,
  );
  expect(screen.queryByTestId("cashier-login-remote-assist")).toBeNull();
  expect(screen.queryByTestId("cashier-login-remote-assist-attention")).toBeNull();
  await screen.unmount();
});

test("远程协助对话框关上后把焦点拉回条码框；拉不回时扫码留给隐藏捕获", async () => {
  const textInputPrototype = textInputPrototypeMocks();
  const onManualInputFocusChange = jest.fn();
  const element = (open: boolean) => (
    <CashierLoginScreen
      controller={new CashierLoginController(store())}
      language="zh"
      onManualInputFocusChange={onManualInputFocusChange}
      onOpenRemoteAssist={jest.fn()}
      onSuccess={jest.fn()}
      remoteAssistOpen={open}
      runtime={runtime(async () => cashier())}
    />
  );
  const screen = await render(element(false));
  await act(async () => {
    screen.getByTestId("cashier-login-barcode").props.onFocus();
  });
  // 打开对话框时收起软键盘会让条码框失焦，扫码交给隐藏捕获。
  await screen.rerender(element(true));
  await act(async () => {
    screen.getByTestId("cashier-login-barcode").props.onBlur();
  });
  expect(onManualInputFocusChange.mock.calls).toEqual([[true], [false]]);
  // 开着的时候不抢焦点。
  expect(textInputPrototype.focus).not.toHaveBeenCalled();

  textInputPrototype.focus.mockImplementationOnce(function (this: {
    props: { onFocus?: () => void };
  }) {
    this.props.onFocus?.();
  });
  await screen.rerender(element(false));
  await waitFor(() => expect(textInputPrototype.focus).toHaveBeenCalledTimes(1));
  expect(textInputPrototype.setNativeProps).toHaveBeenCalledWith({
    showSoftInputOnFocus: false,
  });
  expect(onManualInputFocusChange.mock.calls).toEqual([[true], [false], [true]]);

  // 再开再关、这次 focus() 落空（0256 那种情况）：没收到 onFocus 就不认领扫码，隐藏捕获继续接下一枪。
  await screen.rerender(element(true));
  await act(async () => {
    screen.getByTestId("cashier-login-barcode").props.onBlur();
  });
  onManualInputFocusChange.mockClear();
  await screen.rerender(element(false));
  await waitFor(() => expect(textInputPrototype.focus).toHaveBeenCalledTimes(2));
  await waitPastFocusRestoreCheck();
  expect(onManualInputFocusChange).not.toHaveBeenCalled();
  await screen.unmount();
});
