import { afterEach, expect, jest, test } from "@jest/globals";
import { act, cleanup, render } from "@testing-library/react-native";
import { Alert } from "react-native";

import { usePosShellStore } from "./pos-shell-store";
import { RestartReminderBridge } from "./restart-reminder-bridge";

// 测试都注入 readUptimeMilliseconds，不会走到原生适配器；mock 只为避免 Jest 加载 expo 原生模块。
jest.mock("@/core/peripherals/attendance-security/native", () => ({
  createExpoAttendanceSecurityAdapter: () => {
    throw new Error("native adapter must not be used in this test");
  },
}));

const DAY_MS = 24 * 60 * 60 * 1000;

afterEach(async () => {
  await cleanup();
  usePosShellStore.getState().reset();
  jest.restoreAllMocks();
});

test("运行不满 7 天或读取失败时顶栏没有提醒", async () => {
  await render(
    <RestartReminderBridge readUptimeMilliseconds={() => 2 * DAY_MS} />,
  );
  expect(usePosShellStore.getState().restartReminder).toBeNull();
  await cleanup();

  await render(
    <RestartReminderBridge
      readUptimeMilliseconds={() => {
        throw new Error("native module missing");
      }}
    />,
  );
  expect(usePosShellStore.getState().restartReminder).toBeNull();
  expect(usePosShellStore.getState().restartReminderPress).toBeNull();
});

test("运行满 7 天出现 warn；点开说明，选「今日不再提醒」后当天隐藏", async () => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
  await render(
    <RestartReminderBridge readUptimeMilliseconds={() => 8 * DAY_MS} />,
  );

  expect(usePosShellStore.getState().restartReminder).toEqual({
    level: "warn",
    days: 8,
  });

  await act(async () => usePosShellStore.getState().restartReminderPress?.());
  expect(alert).toHaveBeenCalledTimes(1);
  const buttons = alert.mock.calls[0]?.[2] ?? [];
  expect(buttons).toHaveLength(2);

  await act(async () => buttons[0]?.onPress?.());
  expect(usePosShellStore.getState().restartReminder).toBeNull();
});

test("运行满 10 天升级为 urgent，说明里没有「今日不再提醒」", async () => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
  await render(
    <RestartReminderBridge readUptimeMilliseconds={() => 11 * DAY_MS} />,
  );

  expect(usePosShellStore.getState().restartReminder).toEqual({
    level: "urgent",
    days: 11,
  });
  await act(async () => usePosShellStore.getState().restartReminderPress?.());
  expect(alert.mock.calls[0]?.[2]).toHaveLength(1);
});

test("卸载时清掉顶栏提醒", async () => {
  const view = await render(
    <RestartReminderBridge readUptimeMilliseconds={() => 8 * DAY_MS} />,
  );
  expect(usePosShellStore.getState().restartReminder).not.toBeNull();
  await view.unmount();
  expect(usePosShellStore.getState().restartReminder).toBeNull();
});
