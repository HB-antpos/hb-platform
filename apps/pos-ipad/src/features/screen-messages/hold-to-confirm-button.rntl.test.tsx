import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { act, cleanup, fireEvent, render } from "@testing-library/react-native";

import {
  HoldToConfirmButton,
  SCREEN_MESSAGE_HOLD_MS,
} from "./hold-to-confirm-button";

const LABELS = {
  busyLabel: "正在确认…",
  holdingLabel: "继续按住…",
  label: "按住 2 秒，确认已看到",
};

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(async () => {
  await cleanup();
  jest.useRealTimers();
});

async function advance(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}

test("按住满 2 秒才确认一次；按住过程中文字变成「继续按住…」", async () => {
  const onConfirmed = jest.fn();
  const screen = await render(
    <HoldToConfirmButton {...LABELS} onConfirmed={onConfirmed} />,
  );
  const button = screen.getByTestId("screen-message-hold");
  expect(screen.getByText(LABELS.label)).toBeTruthy();

  await act(async () => {
    fireEvent(button, "pressIn");
  });
  expect(screen.getByText(LABELS.holdingLabel)).toBeTruthy();

  await advance(SCREEN_MESSAGE_HOLD_MS - 1);
  expect(onConfirmed).not.toHaveBeenCalled();
  await advance(1);
  expect(onConfirmed).toHaveBeenCalledTimes(1);
  // 走满后复位；之后才松手不会再触发第二次。
  expect(screen.getByText(LABELS.label)).toBeTruthy();
  await act(async () => {
    fireEvent(button, "pressOut");
  });
  await advance(SCREEN_MESSAGE_HOLD_MS * 2);
  expect(onConfirmed).toHaveBeenCalledTimes(1);
});

test("提前松手回到初始状态，之前按过的时间不累计", async () => {
  const onConfirmed = jest.fn();
  const screen = await render(
    <HoldToConfirmButton {...LABELS} onConfirmed={onConfirmed} />,
  );
  const button = screen.getByTestId("screen-message-hold");

  await act(async () => {
    fireEvent(button, "pressIn");
  });
  await advance(SCREEN_MESSAGE_HOLD_MS - 100);
  await act(async () => {
    fireEvent(button, "pressOut");
  });
  expect(screen.getByText(LABELS.label)).toBeTruthy();
  await advance(SCREEN_MESSAGE_HOLD_MS * 2);
  expect(onConfirmed).not.toHaveBeenCalled();

  // 重新按：必须从头再满 2 秒。
  await act(async () => {
    fireEvent(button, "pressIn");
  });
  await advance(SCREEN_MESSAGE_HOLD_MS - 100);
  expect(onConfirmed).not.toHaveBeenCalled();
  await advance(100);
  expect(onConfirmed).toHaveBeenCalledTimes(1);
});

test("单击（含实体键盘回车、扫码枪回车触发的点击）不会确认，按钮也不参与键盘焦点", async () => {
  const onConfirmed = jest.fn();
  const screen = await render(
    <HoldToConfirmButton {...LABELS} onConfirmed={onConfirmed} />,
  );
  const button = screen.getByTestId("screen-message-hold");

  await act(async () => {
    fireEvent.press(button);
  });
  await advance(SCREEN_MESSAGE_HOLD_MS * 2);
  expect(onConfirmed).not.toHaveBeenCalled();
  expect(button.props.focusable).toBe(false);
});

test("请求在路上：显示「正在确认…」并禁用，再按也不会重复确认", async () => {
  const onConfirmed = jest.fn();
  const screen = await render(
    <HoldToConfirmButton {...LABELS} busy onConfirmed={onConfirmed} />,
  );
  const button = screen.getByTestId("screen-message-hold");
  expect(screen.getByText(LABELS.busyLabel)).toBeTruthy();
  expect(button.props.accessibilityState).toEqual({ busy: true, disabled: true });

  await act(async () => {
    fireEvent(button, "pressIn");
  });
  await advance(SCREEN_MESSAGE_HOLD_MS * 2);
  expect(onConfirmed).not.toHaveBeenCalled();
});

test("按到一半卡片被撤掉（卸载）：不会在看不见的地方发出确认", async () => {
  const onConfirmed = jest.fn();
  const screen = await render(
    <HoldToConfirmButton {...LABELS} onConfirmed={onConfirmed} />,
  );
  await act(async () => {
    fireEvent(screen.getByTestId("screen-message-hold"), "pressIn");
  });
  await advance(SCREEN_MESSAGE_HOLD_MS / 2);
  await screen.unmount();
  await advance(SCREEN_MESSAGE_HOLD_MS * 2);
  expect(onConfirmed).not.toHaveBeenCalled();
});
