import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { act, render } from "@testing-library/react-native";
import { AppState } from "react-native";

import { REMOTE_ASSIST_SYNC_INTERVAL_MS, RemoteAssistKeeper } from "./remote-assist-keeper";
import type { RemoteAssistService } from "./remote-assist-service";

beforeEach(() => {
  jest.useFakeTimers();
  Object.defineProperty(AppState, "currentState", { configurable: true, value: "active" });
});

afterEach(() => {
  jest.useRealTimers();
});

function fakeService() {
  const sync = jest.fn(async () => {
    throw new Error("network");
  });
  return { service: { sync } as unknown as RemoteAssistService, sync };
}

test("syncs on mount and every interval while mounted, ignoring failures", async () => {
  const { service, sync } = fakeService();
  const screen = await render(<RemoteAssistKeeper service={service} />);
  expect(sync).toHaveBeenCalledTimes(1);
  await act(async () => {
    jest.advanceTimersByTime(REMOTE_ASSIST_SYNC_INTERVAL_MS * 2);
  });
  expect(sync).toHaveBeenCalledTimes(3);
  await screen.unmount();
  await act(async () => {
    jest.advanceTimersByTime(REMOTE_ASSIST_SYNC_INTERVAL_MS);
  });
  expect(sync).toHaveBeenCalledTimes(3);
});

test("does nothing without the service or while in the background", async () => {
  await render(<RemoteAssistKeeper service={null} />);
  const { service, sync } = fakeService();
  Object.defineProperty(AppState, "currentState", { configurable: true, value: "background" });
  await render(<RemoteAssistKeeper service={service} />);
  await act(async () => {
    jest.advanceTimersByTime(REMOTE_ASSIST_SYNC_INTERVAL_MS);
  });
  expect(sync).not.toHaveBeenCalled();
});
