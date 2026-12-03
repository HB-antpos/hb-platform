import assert from "node:assert/strict";
import Module from "node:module";
import React, { act } from "react";

/**
 * 蓝牙 HID 扫码枪逐键发送且间隔不稳定：单次扫码内停顿 100ms 以上时，条码不能被切开。
 * 事件格式与 expo-key-event 原生模块一致（key 是 iOS HID usage 数字串，回车 key="40"、character="\r"）。
 * 按键节奏取自 iPad 真机日志（中位 33ms、单次扫码内最大 113ms）。
 */
function mockModule(name: string, exports: object) {
  const filename = require.resolve(name);
  const module = new Module(filename);
  module.filename = filename;
  module.loaded = true;
  module.exports = exports;
  require.cache[filename] = module;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const iosUsage = (digit: string) => (digit === "0" ? "39" : String(29 + Number(digit)));

type KeyListener = (event: { key: string; character: string }) => void;
type HookResult = ReturnType<typeof import("./use-hid-barcode-scanner").useHidBarcodeScanner>;

async function run() {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const rendererReact = require.resolve("react", { paths: [require.resolve("test-renderer")] });
  if (rendererReact !== require.resolve("react")) mockModule(rendererReact, React);
  const { createRoot } = await import("test-renderer");

  const platform = { OS: "ios" };
  mockModule("react-native", {
    Platform: platform,
    AppState: {
      currentState: "active",
      addEventListener: () => ({ remove: () => undefined }),
    },
  });
  // 模拟已中招的 iPad：旧版本被功能键误判后存下了「强制隐藏输入框」。
  mockModule("expo-secure-store", {
    getItemAsync: async () => "true",
    setItemAsync: async () => undefined,
  });
  const listeners = new Set<KeyListener>();
  const nativeCalls = { start: 0, stop: 0 };
  mockModule("expo-modules-core", {
    requireNativeModule: () => ({
      addListener: (_name: string, listener: KeyListener) => {
        listeners.add(listener);
        return { remove: () => listeners.delete(listener) };
      },
      startListening: () => {
        nativeCalls.start += 1;
      },
      // 真机上 stopListening 会移除原生监听视图，之后的按键原生侧直接丢掉。
      stopListening: () => {
        nativeCalls.stop += 1;
      },
    }),
  });

  const emit = (key: string, character: string) => {
    for (const listener of [...listeners]) listener({ key, character });
  };

  const { useHidBarcodeScanner } = await import("./use-hid-barcode-scanner");
  const { setHidScannerForceTextInput } = await import("./hid-scanner-mode-state");

  const received: string[] = [];
  let result: HookResult | null = null;
  function Harness(props: { paused?: boolean }) {
    result = useHidBarcodeScanner({
      paused: props.paused,
      onScan: (barcode) => {
        received.push(barcode);
      },
    });
    return null;
  }

  const root = createRoot();
  const render = (paused: boolean) =>
    act(async () => {
      root.render(React.createElement(Harness, { paused }));
    });
  const typeDigits = (digits: string) => {
    for (const digit of digits) emit(iosUsage(digit), digit);
  };
  try {
    await render(false);
    await act(async () => {
      await sleep(20);
    });
    assert.equal((result as unknown as HookResult).mode, "native", "iOS 不采信存下的强制隐藏输入框");

    // 扫码枪在条码中途发键盘布局切换键（430，无字符）：不能切模式，也不能截断。
    typeDigits("952850382201");
    emit("430", "");
    typeDigits("2");
    emit("40", "\r");
    await act(async () => {
      await sleep(20);
    });
    assert.equal((result as unknown as HookResult).mode, "native", "iOS 无字符功能键不得切到隐藏输入框");
    assert.deepEqual(received, ["9528503822012"], "无字符功能键不得截断条码");
    received.length = 0;
    await sleep(150);

    // 连扫：上一枪的查询还在途（paused）时下一枪已开始，查询结束后才扫完——必须交付完整条码，且不拆原生监听。
    await render(true);
    typeDigits("95285");
    await render(false);
    typeDigits("03822014");
    emit("40", "\r");
    assert.deepEqual(received, ["9528503822014"], "暂停期间收到的前半段不能丢");
    assert.deepEqual(nativeCalls, { start: 1, stop: 0 }, "暂停不得移除原生监听视图");

    // 整枪都在暂停期间扫完：整码丢弃，恢复后也不能补交残段。
    received.length = 0;
    await render(true);
    typeDigits("9528503822107");
    emit("40", "\r");
    await render(false);
    assert.deepEqual(received, [], "暂停期间扫完的条码整码丢弃");
    typeDigits("9528503822109");
    emit("40", "\r");
    assert.deepEqual(received, ["9528503822109"], "恢复后下一枪照常交付");
    received.length = 0;

    // 原生按键模式：中途停顿 120ms 不能切开；回车必须立即提交，不能等超时。
    const code = "9528503822012";
    for (let index = 0; index < code.length; index += 1) {
      await sleep(index === 2 || index === 8 ? 120 : 10);
      emit(iosUsage(code[index]), code[index]);
    }
    assert.deepEqual(received, [], "停顿期间不能提前提交半个条码");
    emit("40", "\r");
    assert.deepEqual(received, [code], "回车后缀应立即提交完整条码");

    // 没有后缀的扫码枪：停顿超时兜底提交，同样不能被 120ms 停顿切开。
    received.length = 0;
    const noSuffix = "9528503822120";
    for (let index = 0; index < noSuffix.length; index += 1) {
      await sleep(index === 5 ? 120 : 10);
      emit(iosUsage(noSuffix[index]), noSuffix[index]);
    }
    await sleep(450);
    assert.deepEqual(received, [noSuffix], "无后缀时停顿超时提交一次完整条码");

    // iOS 回退到隐藏输入框模式时，逐字符写入遇到同样的停顿也不能切开。
    await act(async () => {
      setHidScannerForceTextInput(true);
    });
    assert.equal((result as unknown as HookResult).mode, "textInput");
    received.length = 0;
    let nativeText = "";
    for (let index = 0; index < code.length; index += 1) {
      await sleep(index === 4 ? 120 : 10);
      nativeText += code[index];
      (result as unknown as HookResult).textInputProps?.onChangeText(nativeText);
    }
    await sleep(450);
    assert.deepEqual(received, [code], "iOS 隐藏输入框模式不能被停顿切开");
  } finally {
    await act(async () => {
      root.unmount();
    });
  }
  console.log("use-hid-barcode-scanner-key-timing.test.ts: ok");
}

void run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
