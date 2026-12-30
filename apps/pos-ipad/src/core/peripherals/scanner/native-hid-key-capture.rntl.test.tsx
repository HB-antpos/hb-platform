import { afterEach, expect, jest, test } from "@jest/globals";
import { act, render } from "@testing-library/react-native";
import { TextInput } from "react-native";

import { NativeKeyHidScannerCapture } from "./hid-scanner-capture";
import { HidScannerRouter } from "./hid-scanner";
import {
  createNativeHidKeyCapture,
  drainImeFocusRecoveries,
  HID_KEYS_SCAN_EVENT,
  type HidKeysNativeModule,
  type HidKeysScanEvent,
  type HidKeysWindowFocus,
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

/**
 * 输入法复位（ImeResetAnchor）：Jest 里没有真实焦点，用 currentlyFocusedInput 模拟「现在有没有输入框聚焦」。
 * 输入法吃不吃键只能在真机 / 模拟器上验，这里守住的是时机：该取焦点时取，收银员打字时绝不抢。
 */
async function renderImeReset(
  inputFocused = false,
  windowFocus?: () => Promise<HidKeysWindowFocus>,
) {
  jest.useFakeTimers();
  drainImeFocusRecoveries();
  type Focused = ReturnType<typeof TextInput.State.currentlyFocusedInput>;
  let focused = inputFocused;
  // RN 的类型声明漏了「没有任何输入框聚焦」时返回的 null。
  jest
    .spyOn(TextInput.State, "currentlyFocusedInput")
    .mockImplementation(() => (focused ? {} : null) as Focused);
  const fake = createFakeModule();
  const getWindowFocus = windowFocus ? jest.fn(windowFocus) : undefined;
  const capture = createNativeHidKeyCapture(
    getWindowFocus ? { ...fake.module, getWindowFocus } : fake.module,
  );
  const scanner = new HidScannerRouter();
  const ui = (active: boolean) => (
    <NativeKeyHidScannerCapture active={active} capture={capture} scanner={scanner} />
  );
  const screen = await render(ui(true));
  const anchors = () =>
    screen.container.queryAll((node) => typeof node.props.hasTVPreferredFocus === "boolean");
  return {
    screen,
    getWindowFocus,
    /** 普通视图已取得焦点（原生只在这个属性由 false 变 true 时取焦点）。 */
    anchored: () =>
      screen.container.queryAll((node) => node.props.hasTVPreferredFocus === true).length === 1,
    /** 现在拿焦点的是第几个锚点；-1 表示都没拿。 */
    holder: () => anchors().findIndex((node) => node.props.hasTVPreferredFocus === true),
    setInputFocused: (next: boolean) => { focused = next; },
    advance: (ms: number) => act(async () => { jest.advanceTimersByTime(ms); }),
    setActive: (active: boolean) => screen.rerender(ui(active)),
  };
}

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test("输入法复位：启用扫码时让普通视图取得焦点，且页面上没有隐藏输入框", async () => {
  const ime = await renderImeReset();
  expect(ime.anchored()).toBe(true);
  // 有隐藏输入框就会让输入法重新介入（弹工具栏、吃回车），原生拦截版不能再有。
  expect(ime.screen.container.queryAll((node) => node.type === "TextInput")).toHaveLength(0);
});

test("输入法复位：输入框用着时绝不抢焦点，放开后再取一次", async () => {
  const ime = await renderImeReset();
  ime.setInputFocused(true);
  await ime.advance(5_000);
  expect(ime.anchored()).toBe(false);

  ime.setInputFocused(false);
  await ime.advance(300);
  expect(ime.anchored()).toBe(true);
});

test("输入法复位：启用时已有输入框聚焦（如登录框自动聚焦），等它放开才取焦点", async () => {
  const ime = await renderImeReset(true);
  await ime.advance(5_000);
  expect(ime.anchored()).toBe(false);

  ime.setInputFocused(false);
  await ime.advance(300);
  expect(ime.anchored()).toBe(true);
});

test("输入法复位：从一个输入框切到另一个，中间短暂没有焦点时不抢", async () => {
  const ime = await renderImeReset();
  ime.setInputFocused(true);
  await ime.advance(150);
  ime.setInputFocused(false);
  await ime.advance(150);
  expect(ime.anchored()).toBe(false);
  ime.setInputFocused(true);
  await ime.advance(5_000);
  expect(ime.anchored()).toBe(false);
});

test("输入法复位：停用时复位属性，重新启用时才能再次取得焦点", async () => {
  const ime = await renderImeReset();
  await ime.setActive(false);
  expect(ime.anchored()).toBe(false);
  await ime.advance(5_000);
  expect(ime.anchored()).toBe(false);

  await ime.setActive(true);
  expect(ime.anchored()).toBe(true);
});

// 2026-12-18 门店反馈：手点「返回」回到收银页后第一次取焦点可能落空。动画结束后换另一个锚点再取一次，
// 每次都是真的焦点转移（同一个锚点再要焦点是空操作）。
test("输入法复位：启用后等页面切换动画结束，换另一个锚点再取两次焦点（没用过输入框也取）", async () => {
  const ime = await renderImeReset();
  const first = ime.holder();
  expect(first).toBeGreaterThanOrEqual(0);
  await ime.advance(700);
  expect(ime.anchored()).toBe(true);
  const second = ime.holder();
  expect(second).not.toBe(first);
  await ime.advance(900);
  expect(ime.anchored()).toBe(true);
  expect(ime.holder()).not.toBe(second);
  // 之后焦点没出问题就不再动。
  const settled = ime.holder();
  await ime.advance(10_000);
  expect(ime.holder()).toBe(settled);
});

test("输入法复位：窗口有焦点却没有控件拿焦点时，换锚点重新取焦点并记一次补焦点", async () => {
  let focus: HidKeysWindowFocus = { windowFocused: true, focusedView: "ReactViewGroup" };
  const ime = await renderImeReset(false, () => Promise.resolve(focus));
  await ime.advance(2_000);
  expect(ime.getWindowFocus).toHaveBeenCalled();
  expect(drainImeFocusRecoveries()).toBe(0);

  const before = ime.holder();
  focus = { windowFocused: true, focusedView: null };
  await ime.advance(500);
  await ime.advance(0);
  expect(ime.anchored()).toBe(true);
  expect(ime.holder()).not.toBe(before);
  expect(drainImeFocusRecoveries()).toBeGreaterThanOrEqual(1);
});

test("输入法复位：弹窗盖着（窗口没焦点）或焦点在别的控件上时不动", async () => {
  let focus: HidKeysWindowFocus = { windowFocused: false, focusedView: null };
  const ime = await renderImeReset(false, () => Promise.resolve(focus));
  await ime.advance(2_000);
  const holder = ime.holder();
  await ime.advance(3_000);
  expect(ime.holder()).toBe(holder);

  focus = { windowFocused: true, focusedView: "ReactEditText" };
  await ime.advance(3_000);
  expect(ime.holder()).toBe(holder);
  expect(drainImeFocusRecoveries()).toBe(0);
});

test("输入法复位：输入框用着时不读窗口焦点，也不抢", async () => {
  const ime = await renderImeReset(true, () =>
    Promise.resolve({ windowFocused: true, focusedView: null }),
  );
  await ime.advance(5_000);
  expect(ime.getWindowFocus).not.toHaveBeenCalled();
  expect(ime.anchored()).toBe(false);
});

test("输入法复位：停用后不再读窗口焦点，迟到的结果也不动锚点", async () => {
  let resolveFocus: ((focus: HidKeysWindowFocus) => void) | null = null;
  const ime = await renderImeReset(false, () =>
    new Promise<HidKeysWindowFocus>((resolve) => { resolveFocus = resolve; }),
  );
  await ime.advance(1_000);
  expect(ime.getWindowFocus).toHaveBeenCalledTimes(1);
  await ime.setActive(false);
  await act(async () => { resolveFocus?.({ windowFocused: true, focusedView: null }); });
  await ime.advance(5_000);
  expect(ime.anchored()).toBe(false);
  expect(ime.getWindowFocus).toHaveBeenCalledTimes(1);
  expect(drainImeFocusRecoveries()).toBe(0);
});

test("旧原生包没有读窗口焦点的方法时，拦截照常、不报错", () => {
  const capture = createNativeHidKeyCapture(createFakeModule().module);
  expect(capture.getWindowFocus).toBeUndefined();
});
