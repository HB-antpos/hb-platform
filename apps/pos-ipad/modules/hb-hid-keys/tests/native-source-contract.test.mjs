import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const moduleRoot = new URL("../", import.meta.url);
const appRoot = new URL("../../../", import.meta.url);
const read = (base, path) => readFile(new URL(path, base), "utf8");
const kotlinDir = "android/src/main/java/expo/modules/hbhidkeys/";

const [moduleConfig, nativeModule, windowCallback, runtime, capture] = await Promise.all([
  read(moduleRoot, "expo-module.config.json"),
  read(moduleRoot, `${kotlinDir}HBHidKeysModule.kt`),
  read(moduleRoot, `${kotlinDir}HBHidKeyWindowCallback.kt`),
  read(appRoot, "src/core/peripherals/scanner/native-hid-keys.ts"),
  read(appRoot, "src/core/peripherals/scanner/hid-scanner-capture.tsx"),
]);

test("module is Android only and never linked into the iPad build", () => {
  const config = JSON.parse(moduleConfig);
  assert.deepEqual(config.platforms, ["android"]);
  assert.ok(config.android.modules.includes("expo.modules.hbhidkeys.HBHidKeysModule"));
  assert.match(runtime, /Platform\.OS !== "android"/u);
});

test("module and event names agree between Kotlin and TypeScript", () => {
  const kotlinName = /Name\("([^"]+)"\)/u.exec(nativeModule)?.[1];
  const tsName = /HID_KEYS_NATIVE_MODULE_NAME = "([^"]+)"/u.exec(runtime)?.[1];
  assert.equal(kotlinName, "HBHidKeys");
  assert.equal(tsName, kotlinName);

  const kotlinEvent = /SCAN_EVENT_NAME = "([^"]+)"/u.exec(nativeModule)?.[1];
  const tsEvent = /HID_KEYS_SCAN_EVENT = "([^"]+)"/u.exec(runtime)?.[1];
  assert.equal(kotlinEvent, "onScan");
  assert.equal(tsEvent, kotlinEvent);
  assert.match(nativeModule, /Events\(SCAN_EVENT_NAME\)/u);
  assert.match(nativeModule, /Function\("setCaptureEnabled"\)/u);
  assert.match(runtime, /setCaptureEnabled\(enabled: boolean\): void/u);
});

test("keys pass through untouched while a real text field has focus or capture is off", () => {
  // 收银员在搜索框、改价框里打字必须照旧：有文本编辑框聚焦就放行。
  // pass(...) 只记一次放行原因，返回值恒为 false。
  assert.match(nativeModule, /if \(!captureEnabled\) return pass\(HidKeyPassReason\.CAPTURE_OFF, pressed\)/u);
  assert.match(
    nativeModule,
    /currentFocus\?\.onCheckIsTextEditor\(\) == true\) \{\s*return pass\(HidKeyPassReason\.TEXT_FIELD_FOCUSED, pressed\)/u,
  );
  assert.match(nativeModule, /private fun pass\([^)]*\): Boolean \{[^}]*return false\s*\}/u);
  // 拦截出错时绝不吞键。
  assert.match(windowCallback, /catch \(_: Throwable\)[\s\S]*?false/u);
  assert.match(windowCallback, /intercepted \|\| delegate\.dispatchKeyEvent\(event\)/u);
});

test("Android uses native capture instead of the hidden TextInput when the module exists", () => {
  assert.match(capture, /getNativeHidKeyCapture\(\)/u);
  assert.match(capture, /<NativeKeyHidScannerCapture/u);
  assert.match(capture, /<TextInputHidScannerCapture/u);
});
