import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const moduleRoot = new URL("../", import.meta.url);
const appRoot = new URL("../../../", import.meta.url);
const read = (base, path) => readFile(new URL(path, base), "utf8");
const kotlinDir = "android/src/main/java/expo/modules/hbhidkeys/";

const [moduleConfig, nativeModule, bridge, runtime, keysModule, keyStats] = await Promise.all([
  read(moduleRoot, "expo-module.config.json"),
  read(moduleRoot, `${kotlinDir}HBInputDevicesModule.kt`),
  read(appRoot, "src/core/peripherals/scanner/native-input-devices.ts"),
  read(appRoot, "src/core/runtime/expo-pos-runtime.ts"),
  read(moduleRoot, `${kotlinDir}HBHidKeysModule.kt`),
  read(moduleRoot, `${kotlinDir}HBHidKeyStats.kt`),
]);

test("the input device monitor is registered for Android only", () => {
  const config = JSON.parse(moduleConfig);
  assert.deepEqual(config.platforms, ["android"]);
  assert.ok(config.android.modules.includes("expo.modules.hbhidkeys.HBInputDevicesModule"));
  assert.match(bridge, /Platform\.OS !== "android"/u);
  // 旧安卓原生包没有这个模块，新 JS 经 OTA 发过去时必须拿到 null 而不是抛错。
  assert.match(bridge, /requireOptionalNativeModule/u);
});

test("module and event names agree between Kotlin and TypeScript", () => {
  const kotlinName = /Name\("([^"]+)"\)/u.exec(nativeModule)?.[1];
  const tsName = /INPUT_DEVICES_NATIVE_MODULE_NAME = "([^"]+)"/u.exec(bridge)?.[1];
  assert.equal(kotlinName, "HBInputDevices");
  assert.equal(tsName, kotlinName);

  const kotlinEvent = /INPUT_DEVICE_EVENT_NAME = "([^"]+)"/u.exec(nativeModule)?.[1];
  const tsEvent = /INPUT_DEVICES_EVENT = "([^"]+)"/u.exec(bridge)?.[1];
  assert.equal(kotlinEvent, "onInputDeviceEvent");
  assert.equal(tsEvent, kotlinEvent);
  assert.match(nativeModule, /Events\(INPUT_DEVICE_EVENT_NAME\)/u);
  assert.match(nativeModule, /Function\("getInputDevices"\)/u);
});

test("the monitor watches both input devices and USB plug broadcasts, and releases them", () => {
  assert.match(nativeModule, /registerInputDeviceListener/u);
  assert.match(nativeModule, /unregisterInputDeviceListener/u);
  assert.match(nativeModule, /ACTION_USB_DEVICE_ATTACHED/u);
  assert.match(nativeModule, /ACTION_USB_DEVICE_DETACHED/u);
  assert.match(nativeModule, /unregisterReceiver/u);
  assert.match(nativeModule, /OnDestroy \{[\s\S]*?stopObserving\(\)/u);
});

test("the monitor never reads key events, so no barcode content can be recorded", () => {
  assert.doesNotMatch(nativeModule, /KeyEvent|dispatchKeyEvent|getUnicodeChar/u);
});

test("key statistics hold counts and times only, never characters or key codes", () => {
  assert.doesNotMatch(keyStats, /KeyEvent|keyCode|unicodeChar|\.characters|\bChar\b|CharSequence|StringBuilder/u);
  assert.match(keysModule, /Function\("drainKeyStats"\)/u);
  assert.match(bridge, /typeof module\?\.drainKeyStats !== "function"/u);
  // 读窗口焦点和焦点控件要在主线程，且只给类名、不给控件内容。
  assert.match(keysModule, /AsyncFunction\("getWindowFocus"\)[\s\S]*?\.runOnQueue\(Queues\.MAIN\)/u);
  assert.match(keysModule, /currentFocus\?\.javaClass\?\.simpleName/u);
});

test("every pass-through branch of the scan interceptor reports a reason", () => {
  const handleKey = /private fun handleKey\([\s\S]*?\n  \}\n/u.exec(keysModule)?.[0] ?? "";
  assert.ok(handleKey.length > 0);
  // 放行只能走 pass(...)：裸的 return false 会漏记原因。
  assert.doesNotMatch(handleKey, /return false|-> false/u);
  for (const reason of [
    "CAPTURE_OFF",
    "TEXT_FIELD_FOCUSED",
    "NON_KEYBOARD_SOURCE",
    "MULTIPLE_WITHOUT_CHARACTERS",
    "CONTROL_COMBINATION",
    "NON_BARCODE_KEY",
  ]) {
    assert.match(handleKey, new RegExp(`HidKeyPassReason\\.${reason}`, "u"));
  }
  assert.match(keysModule, /recordPass\(HidKeyPassReason\.INTERCEPT_ERROR\)[\s\S]*?throw error/u);
});

test("the POS runtime starts the log and stops it on shutdown", () => {
  assert.match(runtime, /startInputDeviceLogging\(/u);
  assert.match(runtime, /\(\) => stopInputDeviceLog\(\)/u);
});
