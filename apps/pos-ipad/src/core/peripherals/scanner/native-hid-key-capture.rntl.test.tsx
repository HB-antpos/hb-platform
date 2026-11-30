import { expect, jest, test } from "@jest/globals";
import { act, render } from "@testing-library/react-native";

import { NativeKeyHidScannerCapture } from "./hid-scanner-capture";
import { HidScannerRouter } from "./hid-scanner";
import {
  createNativeHidKeyCapture,
  HID_KEYS_SCAN_EVENT,
  type HidKeysNativeModule,
  type HidKeysScanEvent,
} from "./native-hid-keys";

/** 模拟 HBHidKeys 原生模块：记录开关调用，并能像原生一样发 onScan 事件。 */
function createFakeModule() {
  const listeners = new Set<(event: HidKeysScanEvent) => void>();
  const setCaptureEnabled = jest.fn<(enabled: boolean) => void>();
  const module: HidKeysNativeModule = {
    setCaptureEnabled,
    addListener(eventName, listener) {
      expect(eventName).toBe(HID_KEYS_SCAN_EVENT);
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
  };
  return {
    module,
    setCaptureEnabled,
    listenerCount: () => listeners.size,
    emit(event: HidKeysScanEvent) {
      for (const listener of [...listeners]) listener(event);
    },
  };
}

test("整码只交给最后申请的接收方；全部释放后关闭原生拦截并退订", () => {
  const fake = createFakeModule();
  const capture = createNativeHidKeyCapture(fake.module);
  const first = jest.fn<(value: string) => void>();
  const second = jest.fn<(value: string) => void>();

  const releaseFirst = capture.acquire(first);
  const releaseSecond = capture.acquire(second);
  expect(fake.setCaptureEnabled).toHaveBeenLastCalledWith(true);
  expect(fake.listenerCount()).toBe(1);

  // 页面切换瞬间两页同时启用：同一枪只交给新页面，不会加购两次。
  fake.emit({ value: "9528503822011" });
  expect(second).toHaveBeenCalledWith("9528503822011");
  expect(first).not.toHaveBeenCalled();

  releaseSecond();
  fake.emit({ value: "9528503822010" });
  expect(first).toHaveBeenCalledWith("9528503822010");
  expect(fake.setCaptureEnabled).not.toHaveBeenLastCalledWith(false);

  releaseFirst();
  releaseFirst();
  expect(fake.setCaptureEnabled).toHaveBeenLastCalledWith(false);
  expect(fake.listenerCount()).toBe(0);
});

test("忽略空值和非字符串的事件", () => {
  const fake = createFakeModule();
  const capture = createNativeHidKeyCapture(fake.module);
  const onScan = jest.fn<(value: string) => void>();
  capture.acquire(onScan);

  fake.emit({ value: "" });
  fake.emit({ value: 123 });
  fake.emit({});
  expect(onScan).not.toHaveBeenCalled();
});

test("原生拦截版扫码捕获：启用时申请拦截，整码经路由器投递，连扫不丢码，停用时释放", async () => {
  const fake = createFakeModule();
  const capture = createNativeHidKeyCapture(fake.module);
  const scanner = new HidScannerRouter();
  const routed: string[] = [];
  scanner.subscribeRouted((event) => routed.push(event.value));
  const onHidTextChange = jest.fn();
  const statuses: string[] = [];

  const screen = await render(
    <NativeKeyHidScannerCapture
      active
      capture={capture}
      onCaptureStatusChange={(status) => statuses.push(status)}
      onHidTextChange={onHidTextChange}
      scanner={scanner}
    />,
  );

  expect(fake.setCaptureEnabled).toHaveBeenLastCalledWith(true);
  expect(scanner.getCaptureStatus()).toBe("capturing");
  expect(statuses.at(-1)).toBe("capturing");

  // 连扫三枪不同的码（同一枪重复在 300ms 内会被跨来源去重，这里用不同的码）。
  await act(async () => {
    fake.emit({ value: "9528503822011" });
    fake.emit({ value: "9528503822010" });
    fake.emit({ value: "9528503822109" });
  });
  expect(routed).toEqual(["9528503822011", "9528503822010", "9528503822109"]);
  expect(onHidTextChange).toHaveBeenCalledTimes(3);

  await screen.rerender(
    <NativeKeyHidScannerCapture
      active={false}
      capture={capture}
      onCaptureStatusChange={(status) => statuses.push(status)}
      onHidTextChange={onHidTextChange}
      scanner={scanner}
    />,
  );
  expect(fake.setCaptureEnabled).toHaveBeenLastCalledWith(false);
  expect(scanner.getCaptureStatus()).toBe("inactive");
  expect(statuses.at(-1)).toBe("inactive");

  // 停用后原生事件不再进路由器。
  fake.emit({ value: "9528503822102" });
  expect(routed).toHaveLength(3);
});

test("原生拦截版不渲染隐藏输入框", async () => {
  const fake = createFakeModule();
  const screen = await render(
    <NativeKeyHidScannerCapture
      active
      capture={createNativeHidKeyCapture(fake.module)}
      scanner={new HidScannerRouter()}
    />,
  );
  expect(screen.toJSON()).toBeNull();
});
