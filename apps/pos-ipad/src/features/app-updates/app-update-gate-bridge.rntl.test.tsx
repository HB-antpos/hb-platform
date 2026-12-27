import { afterEach, expect, jest, test } from "@jest/globals";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { AppUpdateGateBridge } from "./app-update-gate-bridge";
import { resetRestartBlockReportForTest } from "./restart-block-diagnostics";

import { usePosShellStore } from "@/ui/shell/pos-shell-store";

let mockRuntime: any;
let mockPathname = "/sales";
const mockPush = jest.fn();

jest.mock("@/core/runtime/pos-runtime-context", () => ({
  usePosRuntime: () => mockRuntime,
}));

jest.mock("expo-router", () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push: mockPush }),
}));

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "zh", resolvedLanguage: "zh" },
  }),
}));

afterEach(async () => {
  await cleanup();
  resetRestartBlockReportForTest();
  jest.useRealTimers();
  jest.restoreAllMocks();
  mockRuntime = null;
  mockPathname = "/sales";
  mockPush.mockReset();
  usePosShellStore.getState().reset();
});

test("required 安全后显示不可关闭的全屏门，UI 只触发持租约的 orchestrator", async () => {
  const updates = updateService({
    key: "native:required:2.0.0",
    kind: "native",
    requirement: "required",
    phase: "blocking",
    blocking: true,
    releaseMessage: "必须升级。",
    appStoreUrl: "https://apps.apple.com/au/app/hb-pos/id123456789",
  });
  updates.performSelectedUpdate.mockResolvedValue({
    action: "open-app-store",
    url: "https://apps.apple.com/au/app/hb-pos/id123456789",
  });
  mockRuntime = { services: { appUpdates: updates } };

  const screen = await render(<AppUpdateGateBridge />);
  expect(screen.getByTestId("app-update-blocking-gate")).toBeTruthy();
  expect(screen.queryByTestId("app-update-dismiss")).toBeNull();
  expect(screen.getByTestId("app-update-settings-entry")).toBeTruthy();
  expect(screen.getByTestId("app-update-support-entry")).toBeTruthy();
  expect(screen.getByTestId("app-update-registration-entry")).toBeTruthy();

  await act(async () => {
    fireEvent.press(screen.getByTestId("app-update-action"));
    await new Promise((resolve) => setImmediate(resolve));
  });
  await waitFor(() =>
    expect(updates.performSelectedUpdate).toHaveBeenCalledTimes(1),
  );
});

test("required 业务门提供只读设置、支持和注册入口，且升级动作始终保留", async () => {
  const updates = updateService({
    key: "native:required:2.0.0",
    kind: "native",
    requirement: "required",
    phase: "blocking",
    blocking: true,
    releaseMessage: "必须升级。",
    appStoreUrl: "https://apps.apple.com/au/app/hb-pos/id123456789",
  });
  mockRuntime = { services: { appUpdates: updates } };

  const screen = await render(<AppUpdateGateBridge />);
  await act(async () => {
    fireEvent.press(screen.getByTestId("app-update-settings-entry"));
  });
  expect(mockPush).toHaveBeenLastCalledWith(
    "/update-recovery?section=settings",
  );
  await act(async () => {
    fireEvent.press(screen.getByTestId("app-update-support-entry"));
  });
  expect(mockPush).toHaveBeenLastCalledWith(
    "/update-recovery?section=support",
  );
  await act(async () => {
    fireEvent.press(
      screen.getByTestId("app-update-registration-entry"),
    );
  });
  expect(mockPush).toHaveBeenLastCalledWith("/registration");
  expect(screen.getByTestId("app-update-action")).toBeTruthy();
});

test.each(["/registration", "/update-recovery"])(
  "required 在恢复与支持路由 %s 不覆盖页面交互，同时保留升级入口",
  async (pathname) => {
    mockPathname = pathname;
    const updates = updateService({
      key: "ota:required:policy-42:update-id",
      kind: "ota",
      requirement: "required",
      phase: "blocking",
      blocking: true,
      releaseMessage: null,
      appStoreUrl: null,
    });
    mockRuntime = { services: { appUpdates: updates } };

    const screen = await render(<AppUpdateGateBridge />);
    expect(screen.queryByTestId("app-update-blocking-gate")).toBeNull();
    expect(
      screen.getByTestId("app-update-recovery-access").props
        .pointerEvents,
    ).toBe("box-none");
    expect(screen.getByTestId("app-update-action")).toBeTruthy();
  },
);

test("恢复页上更新入口停靠在右下角，不盖住页头的设备注册；注册页仍在右上角", async () => {
  const updates = updateService({
    key: "native:required:2.0.0",
    kind: "native",
    requirement: "required",
    phase: "blocking",
    blocking: true,
    releaseMessage: null,
    appStoreUrl: "https://apps.apple.com/app/id123",
  });
  mockRuntime = { services: { appUpdates: updates } };

  mockPathname = "/update-recovery";
  const recovery = await render(<AppUpdateGateBridge />);
  expect(
    StyleSheet.flatten(
      recovery.getByTestId("app-update-recovery-access").props.style,
    ),
  ).toEqual(
    expect.objectContaining({
      alignItems: "flex-end",
      justifyContent: "flex-end",
    }),
  );
  // 停靠条只保留升级主按钮，不重复提供设置 / 支持 / 注册入口。
  expect(recovery.getByText("打开 App Store")).toBeTruthy();
  expect(recovery.queryByTestId("app-update-settings-entry")).toBeNull();
  expect(recovery.queryByTestId("app-update-dismiss")).toBeNull();
  await recovery.unmount();

  mockPathname = "/registration";
  const registration = await render(<AppUpdateGateBridge />);
  expect(
    StyleSheet.flatten(
      registration.getByTestId("app-update-recovery-access").props.style,
    ),
  ).toEqual(
    expect.objectContaining({
      alignItems: "flex-end",
      justifyContent: "flex-start",
    }),
  );
  expect(registration.getByTestId("app-update-action")).toBeTruthy();
});

test("升级执行中主按钮禁用并显示正在更新，失败后给出稳定提示", async () => {
  const updates = updateService({
    key: "ota:required:policy-42:update-id",
    kind: "ota",
    requirement: "required",
    phase: "blocking",
    blocking: true,
    releaseMessage: null,
    appStoreUrl: null,
  });
  let finish: (value: unknown) => void = () => undefined;
  updates.performSelectedUpdate.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  mockRuntime = { services: { appUpdates: updates } };

  const screen = await render(<AppUpdateGateBridge />);
  expect(screen.getByText("安装更新")).toBeTruthy();
  await act(async () => {
    fireEvent.press(screen.getByTestId("app-update-action"));
  });
  expect(screen.getByText("正在更新…")).toBeTruthy();
  expect(
    screen.getByTestId("app-update-action").props.accessibilityState
      ?.disabled,
  ).toBe(true);

  await act(async () => {
    finish({ action: "blocked" });
  });
  await waitFor(() =>
    expect(
      screen.getByText("请先完成当前交易或支付恢复，再执行更新。"),
    ).toBeTruthy(),
  );
  expect(
    screen.getByTestId("app-update-action").props.accessibilityState
      ?.disabled,
  ).toBe(false);
});

test.each(["/login", "/settings", "/sync-history"])(
  "required 不放开完整业务路由 %s",
  async (pathname) => {
    mockPathname = pathname;
    const updates = updateService({
      key: "native:required:2.0.0",
      kind: "native",
      requirement: "required",
      phase: "blocking",
      blocking: true,
      releaseMessage: null,
      appStoreUrl: "https://apps.apple.com/app/id123",
    });
    mockRuntime = { services: { appUpdates: updates } };

    const screen = await render(<AppUpdateGateBridge />);
    expect(screen.getByTestId("app-update-blocking-gate")).toBeTruthy();
    expect(
      screen.queryByTestId("app-update-recovery-access"),
    ).toBeNull();
  },
);

test("optional 主动提示发现新版，但允许稍后处理且不形成全屏阻断", async () => {
  const updates = updateService({
    key: "ota:optional:policy-42:update-id",
    kind: "ota",
    requirement: "optional",
    phase: "prompt",
    blocking: false,
    releaseMessage: null,
    appStoreUrl: null,
  });
  mockRuntime = { services: { appUpdates: updates } };

  const screen = await render(<AppUpdateGateBridge />);
  expect(screen.getByTestId("app-update-optional-prompt")).toBeTruthy();
  await act(async () => {
    fireEvent.press(screen.getByTestId("app-update-dismiss"));
  });
  await waitFor(() => {
    expect(screen.queryByTestId("app-update-optional-prompt")).toBeNull();
  });
});

test("required 交易未安全时不盖住恢复页面，并持续复查直到安全", async () => {
  jest.useFakeTimers();
  const updates = updateService({
    key: "ota:required:policy-42:update-id",
    kind: "ota",
    requirement: "required",
    phase: "waiting-for-safe",
    blocking: false,
    releaseMessage: null,
    appStoreUrl: null,
  });
  mockRuntime = { services: { appUpdates: updates } };

  const screen = await render(<AppUpdateGateBridge />);
  expect(screen.queryByTestId("app-update-blocking-gate")).toBeNull();
  await act(async () => {
    jest.advanceTimersByTime(1_000);
  });
  expect(updates.refreshSafety).toHaveBeenCalled();
});

function updateService(presentation: any): any {
  return {
    getPresentation: jest.fn(() => presentation),
    subscribePresentation: jest.fn(() => () => undefined),
    refreshSafety: jest.fn(async () => presentation),
    performSelectedUpdate: jest.fn(async () => ({
      action: "none",
      reason: "no-update",
    })),
    canRestartInProcess: jest.fn(() => false),
    restartToApplyDownloadedUpdate: jest.fn(
      () => new Promise<never>(() => undefined),
    ),
    // iPad 默认：不启用后台下载。
    isBackgroundDownloadEnabled: jest.fn(() => false),
    getBackgroundDownload: jest.fn(() => ({ state: "idle" })),
    subscribeBackgroundDownload: jest.fn(() => () => undefined),
    retryBackgroundDownload: jest.fn(),
    postponeRequiredUpdate: jest.fn(() => true),
    readApplySafety: jest.fn(async () => ({ canRestart: true, reason: null })),
  };
}

/** 让展示状态可由测试推送（模拟 orchestrator 推迟、放行或到点重新强制）。 */
function livePresentation(updates: any, initial: any) {
  let current = initial;
  const listeners = new Set<(value: any) => void>();
  updates.getPresentation.mockImplementation(() => current);
  updates.subscribePresentation.mockImplementation(
    (listener: (value: any) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  );
  return (next: any) => {
    current = Object.freeze(next);
    for (const listener of listeners) listener(current);
  };
}

/** 安卓平板：后台下载打开，下载状态可由测试推送。 */
function androidUpdateService(presentation: any, initialDownload: any = { state: "idle" }) {
  const updates = updateService(presentation);
  let download = initialDownload;
  const listeners = new Set<(value: any) => void>();
  updates.isBackgroundDownloadEnabled.mockReturnValue(true);
  updates.getBackgroundDownload.mockImplementation(() => download);
  updates.subscribeBackgroundDownload.mockImplementation(
    (listener: (value: any) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  );
  updates.canRestartInProcess.mockReturnValue(true);
  return {
    updates,
    pushDownload(next: any) {
      download = next;
      for (const listener of listeners) listener(next);
    },
  };
}

const OTA_OPTIONAL_PROMPT = Object.freeze({
  key: "ota:optional:policy-42:update-id",
  kind: "ota",
  requirement: "optional",
  phase: "prompt",
  blocking: false,
  releaseMessage: null,
  appStoreUrl: null,
});

const OTA_OPTIONAL_DOWNLOADED = Object.freeze({
  ...OTA_OPTIONAL_PROMPT,
  phase: "restart-pending",
});

test("安卓：可选 OTA 后台下载中不弹卡，只在顶栏胶囊显示进度；失败后胶囊可点重试", async () => {
  const { updates, pushDownload } = androidUpdateService(OTA_OPTIONAL_PROMPT, {
    state: "downloading",
    key: OTA_OPTIONAL_PROMPT.key,
    percent: null,
  });
  mockRuntime = { services: { appUpdates: updates } };

  const screen = await render(<AppUpdateGateBridge />);
  expect(screen.queryByTestId("app-update-optional-prompt")).toBeNull();
  expect(usePosShellStore.getState().appUpdate).toEqual({
    state: "downloading",
    percent: null,
  });
  expect(usePosShellStore.getState().appUpdatePress).toBeNull();

  await act(async () => {
    pushDownload({ state: "downloading", key: OTA_OPTIONAL_PROMPT.key, percent: 42 });
  });
  expect(usePosShellStore.getState().appUpdate).toEqual({
    state: "downloading",
    percent: 42,
  });

  await act(async () => {
    pushDownload({ state: "failed", key: OTA_OPTIONAL_PROMPT.key });
  });
  expect(screen.queryByTestId("app-update-optional-prompt")).toBeNull();
  expect(usePosShellStore.getState().appUpdate).toEqual({ state: "failed" });
  await act(async () => {
    usePosShellStore.getState().appUpdatePress?.();
  });
  expect(updates.retryBackgroundDownload).toHaveBeenCalledTimes(1);

  // 卸载时收起胶囊。
  await cleanup();
  expect(usePosShellStore.getState().appUpdate).toBeNull();
});

test("安卓：已下载好但交易未结束时不弹卡；交易结束后自动弹出「立即重启 / 稍后」", async () => {
  jest.useFakeTimers();
  const { updates } = androidUpdateService(OTA_OPTIONAL_DOWNLOADED);
  updates.readApplySafety.mockResolvedValue({
    canRestart: false,
    reason: "active-cart",
  });
  mockRuntime = { services: { appUpdates: updates } };

  const screen = await render(<AppUpdateGateBridge />);
  await act(async () => {
    await Promise.resolve();
  });
  expect(screen.queryByTestId("app-update-optional-prompt")).toBeNull();
  expect(usePosShellStore.getState().appUpdate).toEqual({ state: "ready" });

  updates.readApplySafety.mockResolvedValue({ canRestart: true, reason: null });
  await act(async () => {
    jest.advanceTimersByTime(3_000);
    await Promise.resolve();
  });
  expect(screen.getByTestId("app-update-optional-prompt")).toBeTruthy();
  expect(screen.getByText("更新已下载，重启 HB POS 后生效")).toBeTruthy();
  expect(screen.getByTestId("app-update-restart")).toBeTruthy();

  // 又开始一笔交易：自动弹出的卡收起，不挡购物车。
  updates.readApplySafety.mockResolvedValue({
    canRestart: false,
    reason: "active-cart",
  });
  await act(async () => {
    jest.advanceTimersByTime(3_000);
    await Promise.resolve();
  });
  expect(screen.queryByTestId("app-update-optional-prompt")).toBeNull();
});

test("安卓：新 APK 已下载好时，OTA 下完也不自动弹卡（先装 APK，两张卡不叠在一起）", async () => {
  const { updates } = androidUpdateService(OTA_OPTIONAL_DOWNLOADED);
  usePosShellStore.getState().setApkUpdate({ state: "ready" }, () => undefined);
  mockRuntime = { services: { appUpdates: updates } };

  const screen = await render(<AppUpdateGateBridge />);
  await act(async () => {
    await Promise.resolve();
  });
  expect(screen.queryByTestId("app-update-optional-prompt")).toBeNull();

  await act(async () => {
    usePosShellStore.getState().setApkUpdate(null, null);
  });
  expect(screen.getByTestId("app-update-optional-prompt")).toBeTruthy();
});

test("安卓：交易中点顶栏「新版已就绪」打开卡片，说明要先收口且立即重启不可点；「稍后」收起", async () => {
  const { updates } = androidUpdateService(OTA_OPTIONAL_DOWNLOADED);
  updates.readApplySafety.mockResolvedValue({
    canRestart: false,
    reason: "unresolved-payment",
    detail: "payment-linkly-ack",
  });
  const record = jest.fn();
  mockRuntime = { services: { appUpdates: updates, applicationLog: { record } } };

  const screen = await render(<AppUpdateGateBridge />);
  await act(async () => {
    await Promise.resolve();
  });
  expect(screen.queryByTestId("app-update-optional-prompt")).toBeNull();

  await act(async () => {
    usePosShellStore.getState().appUpdatePress?.();
    await Promise.resolve();
  });
  expect(screen.getByTestId("app-update-optional-prompt")).toBeTruthy();
  // 写明卡在哪本账、去哪处理，并带原因代码；同时上报中心日志。
  expect(
    screen.getByText(
      "本机还有未结清的付款。 有一笔 Linkly 刷卡在等终端确认，请保持联网稍后再试。 [payment-linkly-ack]",
    ),
  ).toBeTruthy();
  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({
      category: "app-update.restart-blocked",
      properties: { reason: "unresolved-payment", detail: "payment-linkly-ack", source: "ota-card" },
    }),
  );
  expect(
    screen.getByTestId("app-update-restart").props.accessibilityState?.disabled,
  ).toBe(true);

  await act(async () => {
    fireEvent.press(screen.getByTestId("app-update-dismiss"));
  });
  expect(screen.queryByTestId("app-update-optional-prompt")).toBeNull();
  // 收起后胶囊仍在，可再次打开。
  expect(usePosShellStore.getState().appUpdate).toEqual({ state: "ready" });
});

test("安卓：重启被后台同步挡住时提示稍等几秒，而不是让店员去收口交易", async () => {
  const { updates } = androidUpdateService(OTA_OPTIONAL_DOWNLOADED);
  updates.readApplySafety.mockResolvedValue({
    canRestart: false,
    reason: "sync-audit-in-flight",
  });
  updates.restartToApplyDownloadedUpdate.mockResolvedValue({
    action: "blocked",
    reason: "sync-audit-in-flight",
  });
  mockRuntime = { services: { appUpdates: updates } };

  const screen = await render(<AppUpdateGateBridge />);
  await act(async () => {
    await Promise.resolve();
  });
  // 只是后台在同步，不算交易进行中：卡片照常弹出。
  expect(screen.getByTestId("app-update-optional-prompt")).toBeTruthy();
  await act(async () => {
    fireEvent.press(screen.getByTestId("app-update-restart"));
    await new Promise((resolve) => setImmediate(resolve));
  });
  expect(screen.getByText("正在同步数据，请稍等几秒再试。")).toBeTruthy();
});

test("安卓强制更新：全屏门上显示下载进度与「正在下载…」；失败后先放行，改由顶栏胶囊重试", async () => {
  const required = Object.freeze({
    key: "ota:required:policy-42:update-id",
    kind: "ota",
    requirement: "required",
    phase: "blocking",
    blocking: true,
    releaseMessage: null,
    appStoreUrl: null,
  });
  const { updates, pushDownload } = androidUpdateService(required, {
    state: "downloading",
    key: required.key,
    percent: 64,
  });
  const pushPresentation = livePresentation(updates, required);
  mockRuntime = { services: { appUpdates: updates } };

  const screen = await render(<AppUpdateGateBridge />);
  expect(screen.getByTestId("app-update-blocking-gate")).toBeTruthy();
  expect(screen.getByTestId("app-update-download-progress")).toBeTruthy();
  expect(screen.getByRole("progressbar")).toBeTruthy();
  expect(screen.getByText("64%")).toBeTruthy();
  expect(screen.getByText("正在下载…")).toBeTruthy();
  expect(
    screen.getByTestId("app-update-action").props.accessibilityState?.disabled,
  ).toBe(true);

  // orchestrator 在下载失败时把强制降为可选（先放行收银）。
  await act(async () => {
    pushDownload({ state: "failed", key: required.key });
    pushPresentation({
      ...required,
      requirement: "optional",
      phase: "prompt",
      blocking: false,
    });
  });
  expect(screen.queryByTestId("app-update-blocking-gate")).toBeNull();
  expect(screen.queryByTestId("app-update-optional-prompt")).toBeNull();
  expect(usePosShellStore.getState().appUpdate).toEqual({ state: "failed" });
  await act(async () => {
    usePosShellStore.getState().appUpdatePress?.();
  });
  expect(updates.retryBackgroundDownload).toHaveBeenCalledTimes(1);
  expect(updates.performSelectedUpdate).not.toHaveBeenCalled();
});

test("iPad：不启用后台下载时不写顶栏更新胶囊，交易空闲时可选 OTA 直接弹「安装更新」", async () => {
  const updates = updateService(OTA_OPTIONAL_PROMPT);
  mockRuntime = { services: { appUpdates: updates } };

  const screen = await render(<AppUpdateGateBridge />);
  await waitFor(() =>
    expect(screen.getByTestId("app-update-optional-prompt")).toBeTruthy(),
  );
  expect(screen.getByTestId("app-update-action")).toBeTruthy();
  expect(usePosShellStore.getState().appUpdate).toBeNull();
  // 只读核验交易安全（定时后台检查可能落在交易中途），不进租约、不订阅后台下载。
  expect(updates.readApplySafety).toHaveBeenCalled();
  expect(updates.subscribeBackgroundDownload).not.toHaveBeenCalled();
});

test("iPad：定时检查在交易中途发现可选更新时先不弹卡，交易结束后自动弹出，下一单开始又收起", async () => {
  jest.useFakeTimers();
  const updates = updateService(OTA_OPTIONAL_PROMPT);
  updates.readApplySafety.mockResolvedValue({
    canRestart: false,
    reason: "active-cart",
  });
  mockRuntime = { services: { appUpdates: updates } };

  const screen = await render(<AppUpdateGateBridge />);
  await act(async () => {
    await Promise.resolve();
  });
  expect(screen.queryByTestId("app-update-optional-prompt")).toBeNull();
  expect(updates.performSelectedUpdate).not.toHaveBeenCalled();

  updates.readApplySafety.mockResolvedValue({ canRestart: true, reason: null });
  await act(async () => {
    jest.advanceTimersByTime(3_000);
    await Promise.resolve();
  });
  expect(screen.getByTestId("app-update-optional-prompt")).toBeTruthy();

  updates.readApplySafety.mockResolvedValue({
    canRestart: false,
    reason: "active-cart",
  });
  await act(async () => {
    jest.advanceTimersByTime(3_000);
    await Promise.resolve();
  });
  expect(screen.queryByTestId("app-update-optional-prompt")).toBeNull();
});

test("旧原生包 OTA 已下载等待重开：可选提示只剩「稍后」，没有安装或重启按钮", async () => {
  const updates = updateService({
    key: "ota:optional:policy-42:update-id",
    kind: "ota",
    requirement: "optional",
    phase: "restart-pending",
    blocking: false,
    releaseMessage: "修复扫码提示。",
    appStoreUrl: null,
  });
  mockRuntime = { services: { appUpdates: updates } };

  const screen = await render(<AppUpdateGateBridge />);
  expect(screen.getByTestId("app-update-optional-prompt")).toBeTruthy();
  expect(screen.getByText("更新已下载，重开 HB POS 后生效")).toBeTruthy();
  expect(screen.queryByTestId("app-update-action")).toBeNull();
  expect(screen.queryByTestId("app-update-restart")).toBeNull();
  expect(screen.getByText("稍后")).toBeTruthy();

  await act(async () => {
    fireEvent.press(screen.getByTestId("app-update-dismiss"));
  });
  expect(screen.queryByTestId("app-update-optional-prompt")).toBeNull();
  expect(updates.performSelectedUpdate).not.toHaveBeenCalled();
});

test("强制 OTA 已下载等待重开：保持全屏阻断与只读入口，但没有安装按钮", async () => {
  const updates = updateService({
    key: "ota:required:policy-42:update-id",
    kind: "ota",
    requirement: "required",
    phase: "restart-pending",
    blocking: true,
    releaseMessage: null,
    appStoreUrl: null,
  });
  mockRuntime = { services: { appUpdates: updates } };

  const screen = await render(<AppUpdateGateBridge />);
  expect(screen.getByTestId("app-update-blocking-gate")).toBeTruthy();
  expect(screen.getByText("更新已下载，重开 HB POS 后生效")).toBeTruthy();
  expect(screen.getByTestId("app-update-settings-entry")).toBeTruthy();
  expect(screen.queryByTestId("app-update-action")).toBeNull();
  expect(screen.queryByTestId("app-update-restart")).toBeNull();
  expect(screen.queryByTestId("app-update-dismiss")).toBeNull();
});

test("带 reload 修复的原生包：可选更新下载后给「立即重启」和「稍后」", async () => {
  const updates = updateService({
    key: "ota:optional:policy-42:update-id",
    kind: "ota",
    requirement: "optional",
    phase: "restart-pending",
    blocking: false,
    releaseMessage: "修复扫码提示。",
    appStoreUrl: null,
  });
  updates.canRestartInProcess.mockReturnValue(true);
  mockRuntime = { services: { appUpdates: updates } };

  const screen = await render(<AppUpdateGateBridge />);
  expect(screen.getByText("更新已下载，重启 HB POS 后生效")).toBeTruthy();
  expect(screen.getByText("立即重启")).toBeTruthy();
  expect(screen.getByText("稍后")).toBeTruthy();
  expect(screen.queryByTestId("app-update-action")).toBeNull();

  await act(async () => {
    fireEvent.press(screen.getByTestId("app-update-restart"));
    await new Promise((resolve) => setImmediate(resolve));
  });
  expect(updates.restartToApplyDownloadedUpdate).toHaveBeenCalledTimes(1);
  // reload 进行中：按钮保持「正在重启…」并禁用，「稍后」也不能再点。
  expect(screen.getByText("正在重启…")).toBeTruthy();
  expect(
    screen.getByTestId("app-update-dismiss").props.accessibilityState
      ?.disabled,
  ).toBe(true);
  expect(updates.performSelectedUpdate).not.toHaveBeenCalled();
});

test("「稍后」收起待重启提示且不触发重启", async () => {
  const updates = updateService({
    key: "ota:optional:policy-42:update-id",
    kind: "ota",
    requirement: "optional",
    phase: "restart-pending",
    blocking: false,
    releaseMessage: null,
    appStoreUrl: null,
  });
  updates.canRestartInProcess.mockReturnValue(true);
  mockRuntime = { services: { appUpdates: updates } };

  const screen = await render(<AppUpdateGateBridge />);
  await act(async () => {
    fireEvent.press(screen.getByTestId("app-update-dismiss"));
  });
  expect(screen.queryByTestId("app-update-optional-prompt")).toBeNull();
  expect(updates.restartToApplyDownloadedUpdate).not.toHaveBeenCalled();
});

test("强制更新下载后：全屏门里给「立即重启」，没有「稍后」；有交易未完成时提示先收口", async () => {
  const updates = updateService({
    key: "ota:required:policy-42:update-id",
    kind: "ota",
    requirement: "required",
    phase: "restart-pending",
    blocking: true,
    releaseMessage: null,
    appStoreUrl: null,
  });
  updates.canRestartInProcess.mockReturnValue(true);
  updates.restartToApplyDownloadedUpdate.mockResolvedValue({
    action: "blocked",
    reason: "active-cart",
  });
  mockRuntime = { services: { appUpdates: updates } };

  const screen = await render(<AppUpdateGateBridge />);
  expect(screen.getByTestId("app-update-blocking-gate")).toBeTruthy();
  expect(screen.queryByTestId("app-update-dismiss")).toBeNull();

  await act(async () => {
    fireEvent.press(screen.getByTestId("app-update-restart"));
    await new Promise((resolve) => setImmediate(resolve));
  });
  expect(
    screen.getByText("请先完成当前交易或支付恢复，再执行更新。"),
  ).toBeTruthy();
  expect(screen.getByText("立即重启")).toBeTruthy();
});

test("reload 失败时提示改为上滑关闭后重开", async () => {
  const updates = updateService({
    key: "ota:optional:policy-42:update-id",
    kind: "ota",
    requirement: "optional",
    phase: "restart-pending",
    blocking: false,
    releaseMessage: null,
    appStoreUrl: null,
  });
  updates.canRestartInProcess.mockReturnValue(true);
  updates.restartToApplyDownloadedUpdate.mockRejectedValue(
    new Error("reload failed"),
  );
  mockRuntime = { services: { appUpdates: updates } };

  const screen = await render(<AppUpdateGateBridge />);
  await act(async () => {
    fireEvent.press(screen.getByTestId("app-update-restart"));
    await new Promise((resolve) => setImmediate(resolve));
  });
  expect(
    screen.getByText("重启失败，请从屏幕底部上滑关闭 HB POS 后重新打开。"),
  ).toBeTruthy();
});

const OTA_REQUIRED_BLOCKING = Object.freeze({
  key: "ota:required:policy-42:update-id",
  kind: "ota",
  requirement: "required",
  phase: "blocking",
  blocking: true,
  releaseMessage: null,
  appStoreUrl: null,
  postponesLeft: 3,
});

const OTA_REQUIRED_DEFERRED = Object.freeze({
  ...OTA_REQUIRED_BLOCKING,
  requirement: "optional",
  phase: "prompt",
  blocking: false,
  postponesLeft: undefined,
});

test("强制 OTA：显示剩余次数并可「30 分钟后再提醒」，推迟后收起，到点重新整页弹出；次数用完只剩更新", async () => {
  const updates = updateService(OTA_REQUIRED_BLOCKING);
  const pushPresentation = livePresentation(updates, OTA_REQUIRED_BLOCKING);
  updates.postponeRequiredUpdate.mockImplementation(() => {
    pushPresentation(OTA_REQUIRED_DEFERRED);
    return true;
  });
  mockRuntime = { services: { appUpdates: updates } };

  const screen = await render(<AppUpdateGateBridge />);
  expect(screen.getByText("还可以推迟 3 次。")).toBeTruthy();
  expect(
    screen.getByText(
      "当前交易已经收完，可以更新了。正忙的话可以先推迟，稍后会再提醒。",
    ),
  ).toBeTruthy();
  expect(screen.getByText("30 分钟后再提醒")).toBeTruthy();
  await act(async () => {
    fireEvent.press(screen.getByTestId("app-update-postpone"));
    await Promise.resolve();
  });
  expect(updates.postponeRequiredUpdate).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId("app-update-blocking-gate")).toBeNull();
  expect(screen.queryByTestId("app-update-optional-prompt")).toBeNull();

  await act(async () => {
    pushPresentation({ ...OTA_REQUIRED_BLOCKING, postponesLeft: 0 });
  });
  expect(screen.getByTestId("app-update-blocking-gate")).toBeTruthy();
  expect(screen.queryByTestId("app-update-postpone")).toBeNull();
  expect(
    screen.getByText("推迟次数已用完，请现在更新后继续收银。"),
  ).toBeTruthy();
  expect(screen.getByTestId("app-update-action")).toBeTruthy();
});

test("强制 OTA：安装过程中不能推迟；已下载等重启时仍可推迟", async () => {
  const updates = updateService(OTA_REQUIRED_BLOCKING);
  const pushPresentation = livePresentation(updates, OTA_REQUIRED_BLOCKING);
  let finish: (value: any) => void = () => undefined;
  updates.performSelectedUpdate.mockImplementation(
    () => new Promise((resolve) => (finish = resolve)),
  );
  updates.canRestartInProcess.mockReturnValue(true);
  mockRuntime = { services: { appUpdates: updates } };

  const screen = await render(<AppUpdateGateBridge />);
  await act(async () => {
    fireEvent.press(screen.getByTestId("app-update-action"));
  });
  expect(
    screen.getByTestId("app-update-postpone").props.accessibilityState
      ?.disabled,
  ).toBe(true);

  await act(async () => {
    pushPresentation({ ...OTA_REQUIRED_BLOCKING, phase: "restart-pending" });
    finish({ action: "ota", result: { state: "downloaded", reason: null } });
    await Promise.resolve();
  });
  expect(screen.getByTestId("app-update-restart")).toBeTruthy();
  await act(async () => {
    fireEvent.press(screen.getByTestId("app-update-postpone"));
  });
  expect(updates.postponeRequiredUpdate).toHaveBeenCalledTimes(1);
});

test("iPad 强制 OTA 装失败：整页放开，改成可收起的小卡片说明原因；重新强制时不留旧错误", async () => {
  const updates = updateService(OTA_REQUIRED_BLOCKING);
  const pushPresentation = livePresentation(updates, OTA_REQUIRED_BLOCKING);
  // 先推迟过一次：失败后的小卡片不能因此被当成「已收起」而看不到。
  updates.postponeRequiredUpdate.mockImplementation(() => {
    pushPresentation(OTA_REQUIRED_DEFERRED);
    return true;
  });
  updates.performSelectedUpdate.mockImplementation(async () => {
    pushPresentation(OTA_REQUIRED_DEFERRED);
    return {
      action: "ota",
      result: { state: "unavailable", reason: "not-available" },
    };
  });
  mockRuntime = { services: { appUpdates: updates } };

  const screen = await render(<AppUpdateGateBridge />);
  await act(async () => {
    fireEvent.press(screen.getByTestId("app-update-postpone"));
  });
  await act(async () => {
    pushPresentation({ ...OTA_REQUIRED_BLOCKING, postponesLeft: 2 });
  });
  await act(async () => {
    fireEvent.press(screen.getByTestId("app-update-action"));
    await new Promise((resolve) => setImmediate(resolve));
  });
  expect(screen.queryByTestId("app-update-blocking-gate")).toBeNull();
  await waitFor(() =>
    expect(screen.getByTestId("app-update-optional-prompt")).toBeTruthy(),
  );
  const failure = "已验证的更新暂不可用，请检查网络后重试。";
  expect(screen.getByText(failure)).toBeTruthy();
  expect(screen.getByTestId("app-update-dismiss")).toBeTruthy();

  await act(async () => {
    pushPresentation({ ...OTA_REQUIRED_BLOCKING, postponesLeft: 2 });
  });
  expect(screen.getByTestId("app-update-blocking-gate")).toBeTruthy();
  expect(screen.queryByText(failure)).toBeNull();
});

test("App Store 强制更新没有推迟入口", async () => {
  const updates = updateService({
    key: "native:required:2.0.0",
    kind: "native",
    requirement: "required",
    phase: "blocking",
    blocking: true,
    releaseMessage: null,
    appStoreUrl: "https://apps.apple.com/au/app/hb-pos/id123456789",
  });
  mockRuntime = { services: { appUpdates: updates } };
  const screen = await render(<AppUpdateGateBridge />);
  expect(screen.getByTestId("app-update-blocking-gate")).toBeTruthy();
  expect(screen.queryByTestId("app-update-postpone")).toBeNull();
  expect(screen.queryByTestId("app-update-postpones")).toBeNull();
});
