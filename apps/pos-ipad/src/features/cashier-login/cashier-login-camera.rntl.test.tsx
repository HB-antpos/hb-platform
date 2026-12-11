/* eslint-disable @typescript-eslint/no-require-imports -- 相机原生模块必须先 mock 再加载登录屏。 */
import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { Platform, TextInput } from "react-native";

import {
  CashierLoginController,
  type CashierLoginRuntime,
} from "./cashier-login-controller";

import { HidScannerRouter } from "@/core/peripherals/scanner";
import type { PosCashierSummary } from "@/core/runtime/production-pos-service-composition";

let mockLanguage: "en" | "zh" = "zh";
let mockPermission: { granted: boolean; status: string } = {
  granted: true,
  status: "granted",
};
const mockRequestPermission = jest.fn(async () => undefined);

jest.doMock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: mockLanguage, resolvedLanguage: mockLanguage },
  }),
}));

jest.doMock("expo-camera", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    CameraView: (props: Record<string, unknown>) =>
      React.createElement(View, props),
    useCameraPermissions: () => [mockPermission, mockRequestPermission],
  };
});

jest.doMock("@/ui/shell/status-strip", () => ({ PosStatusStrip: () => null }));

const { CashierLoginScreen } =
  require("./cashier-login-screen") as typeof import("./cashier-login-screen");

// 合法 EAN-13 样例，与员工码生成规则（12 位随机数 + 校验位）一致。
const BARCODE = "2901234567891";
const ACTIVATION_CODE = "HBDEV1-ABCDEFGH";

const cashier = (): PosCashierSummary => ({
  cashierId: "C1",
  cashierName: "Cashier",
  deviceCode: "IPAD-1",
  permissions: [],
  source: "online",
  storeCode: "S1",
  userGuid: null,
});

type SignIn = (barcode: string) => Promise<PosCashierSummary>;

function runtime(
  signIn: SignIn,
  phase: "ready" | "ready-offline" = "ready",
): CashierLoginRuntime {
  return {
    state: {
      phase,
      device: phase === "ready" ? "authorized-online" : "authorized-local",
    },
    services: { cashierSession: { signIn } },
  };
}

async function renderLogin(
  signIn: SignIn,
  options: { phase?: "ready" | "ready-offline"; withScanner?: boolean } = {},
) {
  const scanner = new HidScannerRouter();
  // 生产里由登录路由持有 cashier-login 场景（useRouteBleScan）。
  scanner.acquireContext("cashier-login");
  const onSuccess = jest.fn();
  const onLoginDiagnostic = jest.fn();
  const onManualInputFocusChange = jest.fn();
  const screen = await render(
    <CashierLoginScreen
      cameraScanner={options.withScanner === false ? null : scanner}
      controller={
        new CashierLoginController({
          clearActiveCashier: jest.fn(),
          setActiveCashier: jest.fn(),
        })
      }
      language={mockLanguage}
      onLoginDiagnostic={onLoginDiagnostic}
      onManualInputFocusChange={onManualInputFocusChange}
      onSuccess={onSuccess}
      runtime={runtime(signIn, options.phase)}
    />,
  );
  return { onLoginDiagnostic, onManualInputFocusChange, onSuccess, scanner, screen };
}

type LoginScreen = Awaited<ReturnType<typeof renderLogin>>["screen"];

async function openCamera(screen: LoginScreen) {
  await fireEvent.press(screen.getByTestId("cashier-login-camera-scan"));
  return screen.findByTestId("camera-scanner-preview");
}

/** 相机每帧都会回调：一次送进多帧同一个码，模拟码停在镜头前。 */
async function readFrames(
  preview: Awaited<ReturnType<typeof openCamera>>,
  values: readonly string[],
): Promise<void> {
  const onBarcodeScanned = preview.props.onBarcodeScanned as (result: {
    data: string;
  }) => void;
  await act(async () => {
    for (const data of values) onBarcodeScanned({ data });
    await Promise.resolve();
  });
}

/** RN 的 jest 环境里 focus 本来就是共享 mock（什么都不做，也不回 onFocus）；只清零计数。 */
function textInputFocusMock() {
  const focus = (TextInput.prototype as unknown as { focus: jest.Mock }).focus;
  focus.mockClear();
  return focus;
}

beforeEach(() => {
  mockLanguage = "zh";
  mockPermission = { granted: true, status: "granted" };
});

test("没有扫码服务时不显示相机入口，原有登录方式照常", async () => {
  const signIn = jest.fn<SignIn>(async () => cashier());
  const { onSuccess, screen } = await renderLogin(signIn, { withScanner: false });

  expect(screen.queryByTestId("cashier-login-camera-scan")).toBeNull();
  await fireEvent.changeText(screen.getByTestId("cashier-login-barcode"), BARCODE);
  await fireEvent.press(screen.getByTestId("cashier-login-submit"));
  await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
  await screen.unmount();
});

test.each(["ready", "ready-offline"] as const)(
  "相机扫到员工条码后走同一个 controller 登录（%s），同一个码连续识别只登录一次",
  async (phase) => {
    let resolveSignIn: ((value: PosCashierSummary) => void) | undefined;
    const signIn = jest.fn<SignIn>(
      () => new Promise((resolve) => { resolveSignIn = resolve; }),
    );
    const { onLoginDiagnostic, onSuccess, screen } = await renderLogin(signIn, {
      phase,
    });

    const preview = await openCamera(screen);
    await readFrames(preview, [`${BARCODE}\r\n`, BARCODE, BARCODE, BARCODE]);

    expect(signIn.mock.calls).toEqual([[BARCODE]]);
    // 扫到就关相机；核验期间入口不能再点开第二次。
    expect(screen.queryByTestId("camera-scanner-modal")).toBeNull();
    expect(
      screen.getByTestId("cashier-login-camera-scan").props.accessibilityState,
    ).toEqual({ disabled: true });

    await act(async () => resolveSignIn?.(cashier()));
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(onLoginDiagnostic).not.toHaveBeenCalled();
    await screen.unmount();
  },
);

test("登录被拒后显示原有错误提示，可以再开相机重扫；条码不出现在界面和诊断里", async () => {
  const signIn = jest
    .fn<SignIn>()
    .mockRejectedValueOnce(new Error("rejected"))
    .mockResolvedValueOnce(cashier());
  const { onLoginDiagnostic, onSuccess, screen } = await renderLogin(signIn);

  await readFrames(await openCamera(screen), [BARCODE]);
  expect(await screen.findByText("收银员登录未获批准，请检查条码或联系管理员。")).toBeTruthy();
  expect(JSON.stringify(screen.toJSON())).not.toContain(BARCODE);
  expect(onLoginDiagnostic).toHaveBeenCalledTimes(1);
  expect(onLoginDiagnostic.mock.calls[0]?.[0]).toMatchObject({
    characterClass: "digits",
    outcome: "rejected",
    submittedLength: BARCODE.length,
    trigger: "camera",
  });
  expect(JSON.stringify(onLoginDiagnostic.mock.calls)).not.toContain(BARCODE);

  // 同一个码重扫也要能再提交一次。
  await readFrames(await openCamera(screen), [BARCODE]);
  await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
  expect(signIn.mock.calls).toEqual([[BARCODE], [BARCODE]]);
  await screen.unmount();
});

test("疑似设备开通码不当员工条码提交，相机继续等下一个码", async () => {
  const signIn = jest.fn<SignIn>(async () => cashier());
  const { onSuccess, screen } = await renderLogin(signIn);

  const preview = await openCamera(screen);
  await readFrames(preview, [ACTIVATION_CODE, ` ${ACTIVATION_CODE.toLowerCase()}`]);
  expect(signIn).not.toHaveBeenCalled();
  expect(screen.getByTestId("camera-scanner-modal")).toBeTruthy();

  await readFrames(preview, [BARCODE]);
  await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
  expect(signIn.mock.calls).toEqual([[BARCODE]]);
  await screen.unmount();
});

test.each([
  {
    language: "zh" as const,
    body: /设置中允许本应用使用相机后重试；也可以关闭此窗口，改用扫码枪或键盘登录/u,
  },
  {
    language: "en" as const,
    body: /close this window and sign in with the scanner or keyboard/u,
  },
])("相机权限被拒（$language）：提示怎么开、也告诉还能用扫码枪；关掉后原有登录照常", async ({ body, language }) => {
  mockLanguage = language;
  mockPermission = { granted: false, status: "denied" };
  const signIn = jest.fn<SignIn>(async () => cashier());
  const { onSuccess, screen } = await renderLogin(signIn);

  await fireEvent.press(screen.getByTestId("cashier-login-camera-scan"));
  expect(screen.getByTestId("camera-scanner-permission-denied")).toBeTruthy();
  expect(screen.getByText(body)).toBeTruthy();
  expect(screen.queryByTestId("camera-scanner-preview")).toBeNull();

  await fireEvent.press(screen.getByTestId("camera-scanner-close"));
  expect(screen.queryByTestId("camera-scanner-modal")).toBeNull();
  await fireEvent(screen.getByTestId("cashier-login-barcode"), "submitEditing", {
    nativeEvent: { text: BARCODE },
  });
  await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
  expect(signIn.mock.calls).toEqual([[BARCODE]]);

  await screen.unmount();
});

test("去系统设置里允许相机后回来再点，直接打开取景（每次打开重新读权限）", async () => {
  mockPermission = { granted: false, status: "denied" };
  const { screen } = await renderLogin(async () => cashier());
  await fireEvent.press(screen.getByTestId("cashier-login-camera-scan"));
  expect(screen.getByTestId("camera-scanner-permission-denied")).toBeTruthy();
  await fireEvent.press(screen.getByTestId("camera-scanner-close"));

  mockPermission = { granted: true, status: "granted" };
  expect(await openCamera(screen)).toBeTruthy();
  await screen.unmount();
});

test("默认前置镜头，可切换前后；某个方向打不开时自动换另一个，两个都打不开才提示相机打不开", async () => {
  const { screen } = await renderLogin(async () => cashier());
  let preview = await openCamera(screen);
  expect(preview.props.facing).toBe("front");
  await fireEvent.press(screen.getByTestId("camera-scanner-switch-camera"));
  expect(screen.getByTestId("camera-scanner-preview").props.facing).toBe("back");

  // 切过之后，关掉再开还是上次的方向。
  await fireEvent.press(screen.getByTestId("camera-scanner-close"));
  preview = await openCamera(screen);
  expect(preview.props.facing).toBe("back");

  await act(async () => preview.props.onMountError({ message: "no back camera" }));
  preview = screen.getByTestId("camera-scanner-preview");
  expect(preview.props.facing).toBe("front");
  await act(async () => preview.props.onMountError({ message: "no front camera" }));
  expect(screen.getByTestId("camera-scanner-unavailable")).toBeTruthy();
  expect(screen.getByText(/相机打不开。请关闭此窗口，改用扫码枪或键盘登录/u)).toBeTruthy();
  await screen.unmount();
});

test("扫码模式下开关相机不动条码框焦点，关掉后扫码枪下一枪照常登录", async () => {
  const focus = textInputFocusMock();
  const signIn = jest.fn<SignIn>(async () => cashier());
  const { onManualInputFocusChange, onSuccess, screen } = await renderLogin(signIn);
  await act(async () => {
    screen.getByTestId("cashier-login-barcode").props.onFocus();
  });

  await openCamera(screen);
  await fireEvent.press(screen.getByTestId("camera-scanner-close"));
  // 焦点一直在框里：不重复抢焦点，也不把扫码交出去。
  expect(focus).not.toHaveBeenCalled();
  expect(onManualInputFocusChange.mock.calls).toEqual([[true]]);

  await fireEvent.changeText(screen.getByTestId("cashier-login-barcode"), BARCODE);
  await fireEvent(screen.getByTestId("cashier-login-barcode"), "submitEditing", {
    nativeEvent: { text: BARCODE },
  });
  await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
  expect(signIn.mock.calls).toEqual([[BARCODE]]);
  await screen.unmount();
});

test("相机开着时条码框丢了焦点：关掉后拉回；拉不回就交给隐藏捕获，扫码不会没人接", async () => {
  const focus = textInputFocusMock();
  const { onManualInputFocusChange, screen } = await renderLogin(async () => cashier());
  await act(async () => {
    screen.getByTestId("cashier-login-barcode").props.onFocus();
  });
  await openCamera(screen);
  await act(async () => {
    screen.getByTestId("cashier-login-barcode").props.onBlur();
  });
  await fireEvent.press(screen.getByTestId("camera-scanner-close"));

  await waitFor(() => expect(focus).toHaveBeenCalledTimes(1));
  // focus() 落空（没有 onFocus 回来）：扫码仍归隐藏捕获。
  expect(onManualInputFocusChange.mock.calls).toEqual([[true], [false]]);
  await screen.unmount();
});

test("相机开着时扫码枪先扫到：收起相机，只登录一次", async () => {
  const signIn = jest.fn<SignIn>(() => new Promise(() => undefined));
  const { screen } = await renderLogin(signIn);
  const preview = await openCamera(screen);
  const input = screen.getByTestId("cashier-login-barcode", {
    includeHiddenElements: true,
  });
  await act(async () => {
    input.props.onSubmitEditing({ nativeEvent: { text: BARCODE } });
    preview.props.onBarcodeScanned({ data: BARCODE });
    await Promise.resolve();
  });
  expect(signIn).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId("camera-scanner-modal")).toBeNull();
  await screen.unmount();
});

test("手输键盘默认数字：安卓开 App 内数字键盘（可切字母），iPad 系统键盘停在数字层", async () => {
  const original = Platform.OS;
  try {
    Platform.OS = "android";
    const { screen } = await renderLogin(async () => cashier());
    // 安卓不能设数字 keyboardType：系统会过滤扫码枪打进来的字母（紧急登录码）。
    expect(screen.getByTestId("cashier-login-barcode").props.keyboardType).toBe("default");
    await fireEvent.press(screen.getByTestId("cashier-login-show-keyboard"));
    expect(screen.getByTestId("cashier-login-manual-keyboard-keypad")).toBeTruthy();
    expect(screen.queryByTestId("cashier-login-manual-keyboard-key-A")).toBeNull();
    await act(async () => screen.unmount());

    Platform.OS = "ios";
    const ios = await renderLogin(async () => cashier());
    expect(ios.screen.getByTestId("cashier-login-barcode").props.keyboardType).toBe(
      "numbers-and-punctuation",
    );
    await ios.screen.unmount();
  } finally {
    Platform.OS = original;
  }
});
