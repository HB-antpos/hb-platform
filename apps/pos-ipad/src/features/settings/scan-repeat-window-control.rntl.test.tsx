import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render } from "@testing-library/react-native";

import { ScanRepeatWindowControl } from "./scan-repeat-window-control";

import {
  ScanRepeatWindowSetting,
  type ScanRepeatWindowStorage,
} from "@/core/peripherals/scanner/scan-repeat-window-setting";
import { usePosSound } from "@/ui/feedback/pos-sound-context";

jest.mock("@/ui/feedback/pos-sound-context", () => ({ usePosSound: jest.fn() }));

const mockUsePosSound = jest.mocked(usePosSound);

beforeEach(() => {
  mockUsePosSound.mockReturnValue({ play: jest.fn() } as never);
});

function createSetting(initial: number | null = null) {
  let stored = initial;
  const save = jest.fn(async (value: number) => {
    stored = value;
  });
  const storage: ScanRepeatWindowStorage = {
    load: async () => stored,
    save,
  };
  return { setting: new ScanRepeatWindowSetting(storage), save };
}

function isDisabled(element: { props: { accessibilityState?: { disabled?: boolean } } }) {
  return element.props.accessibilityState?.disabled === true;
}

test("显示当前窗口，点「加长」保存并立即显示新值", async () => {
  const { setting, save } = createSetting();
  const rendered = await render(
    <ScanRepeatWindowControl disabled={false} locale="zh" setting={setting} />,
  );
  expect(rendered.getByTestId("settings-scan-repeat-window-value").props.children).toBe(
    "600 毫秒",
  );
  expect(rendered.getByText("默认 600 毫秒")).toBeTruthy();

  await act(async () => {
    fireEvent.press(rendered.getByTestId("settings-scan-repeat-window-increase"));
  });
  expect(save).toHaveBeenCalledWith(700);
  expect(setting.currentMs).toBe(700);
  expect(rendered.getByTestId("settings-scan-repeat-window-value").props.children).toBe(
    "700 毫秒",
  );

  await act(async () => {
    fireEvent.press(rendered.getByTestId("settings-scan-repeat-window-decrease"));
  });
  expect(save).toHaveBeenLastCalledWith(600);
});

test("到上下限时对应按钮禁用；无权限时两个按钮都禁用", async () => {
  const { setting } = createSetting(1000);
  await setting.load();
  const rendered = await render(
    <ScanRepeatWindowControl disabled={false} locale="en" setting={setting} />,
  );
  expect(rendered.getByTestId("settings-scan-repeat-window-value").props.children).toBe(
    "1000 ms",
  );
  expect(isDisabled(rendered.getByTestId("settings-scan-repeat-window-increase"))).toBe(true);
  expect(isDisabled(rendered.getByTestId("settings-scan-repeat-window-decrease"))).toBe(false);

  await rendered.rerender(
    <ScanRepeatWindowControl disabled locale="en" setting={setting} />,
  );
  expect(isDisabled(rendered.getByTestId("settings-scan-repeat-window-increase"))).toBe(true);
  expect(isDisabled(rendered.getByTestId("settings-scan-repeat-window-decrease"))).toBe(true);
});

test("保存失败显示提示，数值保持原值", async () => {
  const storage: ScanRepeatWindowStorage = {
    load: async () => null,
    save: async () => {
      throw new Error("disk full");
    },
  };
  const setting = new ScanRepeatWindowSetting(storage);
  const rendered = await render(
    <ScanRepeatWindowControl disabled={false} locale="zh" setting={setting} />,
  );
  await act(async () => {
    fireEvent.press(rendered.getByTestId("settings-scan-repeat-window-increase"));
  });
  expect(rendered.getByTestId("settings-scan-repeat-window-error")).toBeTruthy();
  expect(rendered.getByTestId("settings-scan-repeat-window-value").props.children).toBe(
    "600 毫秒",
  );
});
