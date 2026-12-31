import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const moduleRoot = new URL("../", import.meta.url);
const appRoot = new URL("../../../", import.meta.url);
const read = (base, path) => readFile(new URL(path, base), "utf8");
const kotlinDir = "android/src/main/java/expo/modules/hbsppscanner/";

const [moduleConfig, nativeModule, reader, transport] = await Promise.all([
  read(moduleRoot, "expo-module.config.json"),
  read(moduleRoot, `${kotlinDir}HBSppScannerModule.kt`),
  read(moduleRoot, `${kotlinDir}HBSppStreamReader.kt`),
  read(appRoot, "src/core/peripherals/scanner/spp/spp-scanner-transport.ts"),
]);

test("module is Android only and absent from the iPad build and older Android builds", () => {
  const config = JSON.parse(moduleConfig);
  assert.deepEqual(config.platforms, ["android"]);
  assert.deepEqual(config.android.modules, ["expo.modules.hbsppscanner.HBSppScannerModule"]);
  assert.match(transport, /Platform\.OS !== "android"/u);
  assert.match(transport, /requireOptionalNativeModule/u);
});

test("module, function and event names agree between Kotlin and TypeScript", () => {
  assert.equal(/Name\("([^"]+)"\)/u.exec(nativeModule)?.[1], "HBSppScanner");
  assert.match(transport, /SPP_SCANNER_NATIVE_MODULE_NAME = "HBSppScanner"/u);
  for (const functionName of ["listPairedDevices", "connect", "disconnect"]) {
    assert.match(nativeModule, new RegExp(`AsyncFunction\\("${functionName}"\\)`, "u"));
    assert.match(transport, new RegExp(`${functionName}\\(`, "u"));
  }
  for (const eventName of ["onSppData", "onSppDisconnected"]) {
    assert.match(nativeModule, new RegExp(`= "${eventName}"`, "u"));
    assert.match(transport, new RegExp(`"${eventName}"`, "u"));
  }
});

test("only paired devices are connected, over the standard serial service", () => {
  assert.match(nativeModule, /00001101-0000-1000-8000-00805F9B34FB/u);
  assert.match(nativeModule, /bondState != BluetoothDevice\.BOND_BONDED[\s\S]*?SPP_NOT_PAIRED/u);
  assert.match(nativeModule, /createRfcommSocketToServiceRecord/u);
  assert.doesNotMatch(nativeModule, /createInsecureRfcommSocket|createBond\s*\(|startDiscovery/u);
});

test("a JS reload closes the link so old data never reaches the new runtime", () => {
  assert.match(nativeModule, /OnDestroy \{\s*closeCurrent\(\)/u);
});

test("scan content is never logged natively", () => {
  assert.doesNotMatch(reader, /Log\./u);
  for (const line of nativeModule.split("\n").filter((value) => value.includes("Log."))) {
    assert.doesNotMatch(line, /bytes|address/u);
  }
});
