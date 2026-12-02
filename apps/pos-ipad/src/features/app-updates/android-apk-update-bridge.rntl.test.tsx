import { afterEach, expect, jest, test } from "@jest/globals";
import {
  act,
  cleanup,
  fireEvent,
  render,
} from "@testing-library/react-native";

import { AndroidApkUpdateBridge } from "./android-apk-update-bridge";

import { usePosShellStore } from "@/ui/shell/pos-shell-store";

let mockRuntime: any;

jest.mock("@/core/runtime/pos-runtime-context", () => ({
  usePosRuntime: () => mockRuntime,
}));

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "zh", resolvedLanguage: "zh" },
  }),
}));

afterEach(async () => {
  await cleanup();
  jest.useRealTimers();
  mockRuntime = null;
  usePosShellStore.getState().reset();
});

const TARGET = Object.freeze({
  key: "3:sha",
  versionName: "0.2.0",
  versionCode: 3,
  sha256: "b".repeat(64),
  sizeBytes: 185_657_189,
  downloadUrl: "https://hb-sales-2019-1300114625.cos.ap-singapore.myqcloud.com/x.apk",
});

function apkService(initial: any) {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    service: {
      getState: jest.fn(() => state),
      subscribe: jest.fn((listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }),
      retry: jest.fn(async () => undefined),
      install: jest.fn(async (): Promise<any> => ({ action: "launched" })),
    },
    push(next: any) {
      state = next;
      for (const listener of listeners) listener();
    },
  };
}

function orchestrator(decision: any = { canRestart: true, reason: null }) {
  return {
    readApplySafety: jest.fn(async () => decision),
  };
}

test("iPad / 旧安卓包（没有 apkUpdates）：不渲染、不写顶栏胶囊", async () => {
  mockRuntime = { services: { appUpdates: orchestrator(), apkUpdates: null } };
  const screen = await render(<AndroidApkUpdateBridge />);
  expect(screen.queryByTestId("apk-update-prompt")).toBeNull();
  expect(usePosShellStore.getState().apkUpdate).toBeNull();
});

test("后台下载中只在顶栏显示进度，不弹卡；失败后胶囊可点重试", async () => {
  const { service, push } = apkService({
    state: "downloading",
    target: TARGET,
    bytesWritten: null,
  });
  mockRuntime = { services: { appUpdates: orchestrator(), apkUpdates: service } };

  const screen = await render(<AndroidApkUpdateBridge />);
  expect(screen.queryByTestId("apk-update-prompt")).toBeNull();
  expect(usePosShellStore.getState().apkUpdate).toEqual({
    state: "downloading",
    percent: null,
  });

  await act(async () => {
    push({
      state: "downloading",
      target: TARGET,
      bytesWritten: Math.ceil(TARGET.sizeBytes * 0.42),
    });
  });
  expect(usePosShellStore.getState().apkUpdate).toEqual({
    state: "downloading",
    percent: 42,
  });
  expect(usePosShellStore.getState().apkUpdatePress).toBeNull();

  await act(async () => {
    push({ state: "failed", target: TARGET });
  });
  expect(usePosShellStore.getState().apkUpdate).toEqual({ state: "failed" });
  await act(async () => {
    usePosShellStore.getState().apkUpdatePress?.();
  });
  expect(service.retry).toHaveBeenCalledTimes(1);

  await cleanup();
  expect(usePosShellStore.getState().apkUpdate).toBeNull();
});

test("下载好后交易进行中不弹卡；交易结束自动弹「安装 / 稍后」，显示版本与大小", async () => {
  jest.useFakeTimers();
  const { service } = apkService({ state: "ready", target: TARGET });
  const updates = orchestrator({ canRestart: false, reason: "active-cart" });
  mockRuntime = { services: { appUpdates: updates, apkUpdates: service } };

  const screen = await render(<AndroidApkUpdateBridge />);
  await act(async () => {
    await Promise.resolve();
  });
  expect(screen.queryByTestId("apk-update-prompt")).toBeNull();
  expect(usePosShellStore.getState().apkUpdate).toEqual({ state: "ready" });

  updates.readApplySafety.mockResolvedValue({ canRestart: true, reason: null });
  await act(async () => {
    jest.advanceTimersByTime(3_000);
    await Promise.resolve();
  });
  expect(screen.getByTestId("apk-update-prompt")).toBeTruthy();
  expect(screen.getByText("新版安装包已下载好")).toBeTruthy();
  expect(screen.getByText("0.2.0 (3)")).toBeTruthy();
  expect(screen.getByText("177 MB")).toBeTruthy();

  await act(async () => {
    fireEvent.press(screen.getByTestId("apk-update-install"));
    await Promise.resolve();
  });
  expect(service.install).toHaveBeenCalledTimes(1);
});

test("交易中从顶栏打开卡片：说明要先收口且「安装」不可点；「稍后」收起，胶囊保留", async () => {
  const { service } = apkService({ state: "ready", target: TARGET });
  mockRuntime = {
    services: {
      appUpdates: orchestrator({
        canRestart: false,
        reason: "unresolved-payment",
        detail: "installment-payment",
      }),
      apkUpdates: service,
    },
  };

  const screen = await render(<AndroidApkUpdateBridge />);
  await act(async () => {
    await Promise.resolve();
  });
  await act(async () => {
    usePosShellStore.getState().apkUpdatePress?.();
    await Promise.resolve();
  });
  expect(screen.getByTestId("apk-update-prompt")).toBeTruthy();
  expect(
    screen.getByText(
      "本机还有未结清的付款。 有分期付款待恢复，请打开「分期管理」处理。 [installment-payment]",
    ),
  ).toBeTruthy();
  expect(
    screen.getByTestId("apk-update-install").props.accessibilityState?.disabled,
  ).toBe(true);

  await act(async () => {
    fireEvent.press(screen.getByTestId("apk-update-dismiss"));
  });
  expect(screen.queryByTestId("apk-update-prompt")).toBeNull();
  expect(usePosShellStore.getState().apkUpdate).toEqual({ state: "ready" });
});

test("安装结果：没开「安装未知应用」提示去设置；被同步挡住提示稍等；校验失败提示会重下", async () => {
  const { service } = apkService({ state: "ready", target: TARGET });
  mockRuntime = { services: { appUpdates: orchestrator(), apkUpdates: service } };
  const screen = await render(<AndroidApkUpdateBridge />);
  await act(async () => {
    await Promise.resolve();
  });

  service.install.mockResolvedValueOnce({ action: "permission-required" });
  await act(async () => {
    fireEvent.press(screen.getByTestId("apk-update-install"));
    await new Promise((resolve) => setImmediate(resolve));
  });
  expect(
    screen.getByText(
      "请在刚打开的系统设置里允许 HB POS「安装未知应用」，返回后再点「安装」。",
    ),
  ).toBeTruthy();

  service.install.mockResolvedValueOnce({
    action: "blocked",
    reason: "sync-audit-in-flight",
  });
  await act(async () => {
    fireEvent.press(screen.getByTestId("apk-update-install"));
    await new Promise((resolve) => setImmediate(resolve));
  });
  expect(screen.getByText("正在同步数据，请稍等几秒再试。")).toBeTruthy();

  service.install.mockResolvedValueOnce({ action: "failed" });
  await act(async () => {
    fireEvent.press(screen.getByTestId("apk-update-install"));
    await new Promise((resolve) => setImmediate(resolve));
  });
  expect(screen.getByText("安装包校验没有通过，已删除并会重新下载。")).toBeTruthy();
});
