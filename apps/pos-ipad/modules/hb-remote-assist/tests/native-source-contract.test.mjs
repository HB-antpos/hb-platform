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
  for (const name of ["getProvisioningStatus", "provisionClient", "startClientService"]) {
    const body = nativeModule.slice(nativeModule.indexOf(`AsyncFunction("${name}")`));
    const trusted = body.indexOf("requireTrustedClient(");
    const request = body.indexOf("HBRemoteAssistProvisioningClient.request(");
    assert.ok(trusted >= 0 && trusted < request, `${name} must check the signer before talking to the client`);
  }
});

test("one-tap setup entry points launch only the pinned RustDesk page and check its signer first", () => {
  const kotlin = (name) => new RegExp(`const val ${name} = ("[^"]+"|[0-9_]+L?)`, "u").exec(policy)?.[1];
  // 与公司版 RustDesk（HB-antpos/rustdesk-hb，协议 2）的 HB_MSG_START_SERVICE 与 HbSetupActivity 一致。
  assert.equal(kotlin("PROVISIONING_MSG_START_SERVICE"), "3");
  assert.equal(kotlin("SETUP_ACTIVITY_CLASS"), '"com.carriez.flutter_hbb.HbSetupActivity"');
  const setup = nativeModule.slice(nativeModule.indexOf('AsyncFunction("launchClientSetup")'));
  const trusted = setup.indexOf("requireTrustedClient(");
  const start = setup.indexOf("context.startActivity(intent)");
  assert.ok(trusted >= 0 && trusted < start, "launchClientSetup must check the signer before starting the page");
  // 页面类名只来自固定常量，JS 不能指定要启动哪个页面。
  assert.match(setup, /setClassName\(MANAGED_CLIENT_PACKAGE, SETUP_ACTIVITY_CLASS\)/u);
  // 无障碍只负责拉起系统设置页，不尝试自行开启。
  const accessibility = nativeModule.slice(nativeModule.indexOf('AsyncFunction("openClientAccessibilitySettings")'));
  assert.match(accessibility, /Settings\.ACTION_ACCESSIBILITY_SETTINGS/u);
  assert.doesNotMatch(nativeModule, /ENABLED_ACCESSIBILITY_SERVICES|WRITE_SECURE_SETTINGS/u);
  // 登记服务协议版本要回给 JS，由它判断已装的 RustDesk 够不够新。
  assert.match(nativeModule, /"protocol" to reply\.getInt\("protocol", 0\)/u);
  // JS 侧的最低协议版本与 fork 的 HB_PROVISIONING_PROTOCOL 一致。
  assert.match(contract, /export const REMOTE_ASSIST_SETUP_MIN_PROTOCOL = 2;/u);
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
