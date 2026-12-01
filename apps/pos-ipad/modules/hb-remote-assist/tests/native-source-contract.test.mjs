import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const moduleRoot = new URL("../", import.meta.url);
const appRoot = new URL("../../../", import.meta.url);
const read = (base, path) => readFile(new URL(path, base), "utf8");

const [moduleConfig, manifest, paths, policy, nativeModule, contract, runtime, provisioningClient] = await Promise.all([
  read(moduleRoot, "expo-module.config.json"),
  read(moduleRoot, "android/src/main/AndroidManifest.xml"),
  read(moduleRoot, "android/src/main/res/xml/hb_remote_assist_paths.xml"),
  read(moduleRoot, "android/src/main/java/expo/modules/hbremoteassist/HBRemoteAssistPolicy.kt"),
  read(moduleRoot, "android/src/main/java/expo/modules/hbremoteassist/HBRemoteAssistModule.kt"),
  read(appRoot, "src/features/remote-assist/remote-assist-contract.ts"),
  read(appRoot, "src/features/remote-assist/remote-assist-native.ts"),
  read(moduleRoot, "android/src/main/java/expo/modules/hbremoteassist/HBRemoteAssistProvisioningClient.kt"),
]);

test("module is Android only and never linked into the iPad build", () => {
  assert.deepEqual(JSON.parse(moduleConfig).platforms, ["android"]);
  assert.match(runtime, /Platform\.OS !== "android"/u);
  assert.match(runtime, /requireOptionalNativeModule<RemoteAssistNativePort>\("HBRemoteAssist"\)/u);
  assert.match(nativeModule, /Name\("HBRemoteAssist"\)/u);
});

test("managed package, apk directory and file name agree between Kotlin and TypeScript", () => {
  const kotlin = (name) => new RegExp(`const val ${name} = "([^"]+)"`, "u").exec(policy)?.[1];
  const ts = (name) => new RegExp(`export const ${name} = "([^"]+)"`, "u").exec(contract)?.[1];
  assert.equal(kotlin("MANAGED_CLIENT_PACKAGE"), "com.hbweb.rustdesk");
  assert.equal(ts("MANAGED_RUSTDESK_PACKAGE"), "com.hbweb.rustdesk");
  assert.equal(kotlin("CLIENT_APK_DIRECTORY"), ts("REMOTE_ASSIST_APK_DIRECTORY"));
  assert.equal(kotlin("CLIENT_APK_FILE_NAME"), ts("REMOTE_ASSIST_APK_FILE_NAME"));
  assert.match(paths, new RegExp(`path="${kotlin("CLIENT_APK_DIRECTORY")}/"`, "u"));
});

test("manifest only asks for what installing one package needs", () => {
  // 注释里会提到「不申请 QUERY_ALL_PACKAGES」，只比对实际声明。
  const declared = manifest.replace(/<!--[\s\S]*?-->/gu, "");
  assert.match(declared, /android\.permission\.REQUEST_INSTALL_PACKAGES/u);
  assert.doesNotMatch(declared, /QUERY_ALL_PACKAGES/u);
  assert.match(declared, /<package android:name="com\.hbweb\.rustdesk" \/>/u);
  assert.match(declared, /<package android:name="com\.carriez\.flutter_hbb" \/>/u);
  // 子类 provider，避免和其他依赖的 androidx FileProvider 按 android:name 合并冲突。
  assert.match(declared, /android:name="expo\.modules\.hbremoteassist\.HBRemoteAssistFileProvider"/u);
  assert.match(declared, /android:exported="false"/u);
  assert.match(paths, /<cache-path /u);
  assert.doesNotMatch(paths, /<(?:root|external|files)-path/u);
});

test("provisioning binds only the pinned client service and checks its signer first", () => {
  const kotlin = (name) => new RegExp(`const val ${name} = ("[^"]+"|[0-9_]+L?)`, "u").exec(policy)?.[1];
  // 与公司版 RustDesk（HB-antpos/rustdesk-hb）的 HbProvisioningService 与协议常量一致。
  assert.equal(kotlin("PROVISIONING_SERVICE_CLASS"), '"com.carriez.flutter_hbb.HbProvisioningService"');
  assert.equal(kotlin("PROVISIONING_MSG_STATUS"), "1");
  assert.equal(kotlin("PROVISIONING_MSG_PROVISION"), "2");
  assert.match(provisioningClient, /setClassName\(MANAGED_CLIENT_PACKAGE, PROVISIONING_SERVICE_CLASS\)/u);
  for (const name of ["getProvisioningStatus", "provisionClient"]) {
    const body = nativeModule.slice(nativeModule.indexOf(`AsyncFunction("${name}")`));
    const trusted = body.indexOf("requireTrustedClient(");
    const request = body.indexOf("HBRemoteAssistProvisioningClient.request(");
    assert.ok(trusted >= 0 && trusted < request, `${name} must check the signer before talking to the client`);
  }
});

test("install path verifies hash, package, version and signer before launching the system installer", () => {
  const install = nativeModule.slice(nativeModule.indexOf("private fun installVerifiedClient"));
  const order = [
    "HBRemoteAssistPolicy.metadata(",
    "validateSha256(apk",
    "readArchiveInfo(",
    "HBRemoteAssistPolicy.validateInstall(",
    "canRequestPackageInstalls()",
    "context.startActivity(intent)",
  ].map((needle) => install.indexOf(needle));
  assert.ok(order.every((index) => index >= 0), `missing step: ${order}`);
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  // 启动只走固定包名，不接受 JS 传入的包名。
  assert.match(nativeModule, /getLaunchIntentForPackage\(MANAGED_CLIENT_PACKAGE\)/u);
  assert.doesNotMatch(nativeModule, /@Field var (?:packageName|fileUri)/u);
});
