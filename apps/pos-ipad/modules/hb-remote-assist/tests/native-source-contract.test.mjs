import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const moduleRoot = new URL("../", import.meta.url);
const appRoot = new URL("../../../", import.meta.url);
const read = (base, path) => readFile(new URL(path, base), "utf8");

const [moduleConfig, manifest, installReceiver, policy, nativeModule, contract, runtime, provisioningClient] = await Promise.all([
  read(moduleRoot, "expo-module.config.json"),
  read(moduleRoot, "android/src/main/AndroidManifest.xml"),
  read(moduleRoot, "android/src/main/java/expo/modules/hbremoteassist/HBRemoteAssistInstallReceiver.kt"),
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
});

test("manifest only asks for what installing one package needs", () => {
  // 注释里会提到「不申请 QUERY_ALL_PACKAGES」，只比对实际声明。
  const declared = manifest.replace(/<!--[\s\S]*?-->/gu, "");
  assert.match(declared, /android\.permission\.REQUEST_INSTALL_PACKAGES/u);
  assert.doesNotMatch(declared, /QUERY_ALL_PACKAGES/u);
  assert.match(declared, /<package android:name="com\.hbweb\.rustdesk" \/>/u);
  assert.match(declared, /<package android:name="com\.carriez\.flutter_hbb" \/>/u);
  // 会话安装不再把文件交给别的应用读，不需要 FileProvider；结果回调接收器不导出。
  assert.doesNotMatch(declared, /<provider/u);
  assert.match(
    declared,
    /<receiver\s+android:name="expo\.modules\.hbremoteassist\.HBRemoteAssistInstallReceiver"\s+android:exported="false"/u,
  );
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

test("install path verifies hash, package, version and signer before committing the install session", () => {
  const install = nativeModule.slice(nativeModule.indexOf("private fun installVerifiedClient"));
  const order = [
    "HBRemoteAssistPolicy.metadata(",
    "validateSha256(apk",
    "readArchiveInfo(",
    "HBRemoteAssistPolicy.validateInstall(",
    "canRequestPackageInstalls()",
    "commitInstallSession(context, apk",
  ].map((needle) => install.indexOf(needle));
  assert.ok(order.every((index) => index >= 0), `missing step: ${order}`);
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  // 启动只走固定包名，不接受 JS 传入的包名。
  assert.match(nativeModule, /getLaunchIntentForPackage\(MANAGED_CLIENT_PACKAGE\)/u);
  assert.doesNotMatch(nativeModule, /@Field var (?:packageName|fileUri)/u);
});

test("install goes through a PackageInstaller session that never marks RustDesk as a local-file install", () => {
  const session = nativeModule.slice(nativeModule.indexOf("private fun commitInstallSession"));
  // 交给系统安装器（ACTION_VIEW）的安装来源会被记为「本地文件」，安卓 13 起无障碍被「受限制的设置」拦住。
  assert.doesNotMatch(nativeModule, /Intent\.ACTION_VIEW|ACTION_INSTALL_PACKAGE|FileProvider/u);
  assert.match(session, /SessionParams\.MODE_FULL_INSTALL/u);
  assert.match(session, /setAppPackageName\(MANAGED_CLIENT_PACKAGE\)/u);
  // 绝不能自报 LOCAL_FILE / DOWNLOADED_FILE（那正是会被限制的来源）。
  assert.doesNotMatch(nativeModule, /setPackageSource/u);
  // 写进会话的字节再核一次哈希，核对通过才提交；没提交就放弃会话。
  const write = session.indexOf("session.openWrite(");
  const check = session.indexOf("hexToBytes(expectedSha256Hex)");
  const commit = session.indexOf("session.commit(");
  assert.ok(write >= 0 && write < check && check < commit, "session bytes must be hashed before commit");
  assert.match(session, /abandonSession\(sessionId\)/u);
  // 回调只投给本 App 的显式接收器。
  assert.match(session, /Intent\(context, HBRemoteAssistInstallReceiver::class\.java\)/u);
  // 接收器只在需要店员确认时拉起系统给的确认框。
  assert.match(installReceiver, /PackageInstaller\.STATUS_PENDING_USER_ACTION/u);
  assert.match(installReceiver, /Intent\.EXTRA_INTENT/u);
});

test("restricted-settings support only reads RustDesk's install source and opens its fixed app info page", () => {
  assert.match(nativeModule, /"installedFromUntrustedSource" to/u);
  assert.match(nativeModule, /getInstallSourceInfo\(MANAGED_CLIENT_PACKAGE\)\.packageSource/u);
  assert.match(nativeModule, /PACKAGE_SOURCE_LOCAL_FILE/u);
  assert.match(nativeModule, /PACKAGE_SOURCE_DOWNLOADED_FILE/u);
  const details = nativeModule.slice(nativeModule.indexOf('AsyncFunction("openClientAppDetailsSettings")'));
  assert.match(details, /Settings\.ACTION_APPLICATION_DETAILS_SETTINGS/u);
  assert.match(details, /Uri\.parse\("package:\$MANAGED_CLIENT_PACKAGE"\)/u);
  // 只引导店员放行，不尝试改 app-op 自己放行。
  assert.doesNotMatch(nativeModule, /ACCESS_RESTRICTED_SETTINGS|setMode\(/u);
});

test("device agent support asks the system who owns the device and only talks to that owner's provider", async () => {
  const kotlin = (name) => new RegExp(`const val ${name} = "([^"]+)"`, "u").exec(policy)?.[1];
  const agentRoot = new URL("../../../../device-agent-android/app/src/main/", import.meta.url);
  const [agentManifest, agentGradle] = await Promise.all([
    read(agentRoot, "AndroidManifest.xml"),
    read(agentRoot, "../../build.gradle"),
  ]);
  // 包名、接口名与设备管家工程里的声明一致：任何一边改了另一边没跟，这里先红。
  assert.equal(kotlin("DEVICE_AGENT_PACKAGE"), "com.hbweb.deviceagent");
  assert.match(agentGradle, /applicationId\s+['"]com\.hbweb\.deviceagent['"]/u);
  assert.equal(kotlin("DEVICE_AGENT_LINK_AUTHORITY"), "com.hbweb.deviceagent.cashierlink");
  assert.match(agentManifest, /android:authorities="com\.hbweb\.deviceagent\.cashierlink"/u);
  assert.equal(kotlin("DEVICE_AGENT_LINK_METHOD"), "linkCashier");
  // 看得见设备管家这个包，才能读出安装者、才能找到它的接口。
  assert.match(manifest.replace(/<!--[\s\S]*?-->/gu, ""), /<package android:name="com\.hbweb\.deviceagent" \/>/u);

  // 受管与否只问系统，不靠「装没装这个包」来猜。
  assert.match(nativeModule, /isDeviceOwnerApp\(DEVICE_AGENT_PACKAGE\)/u);
  assert.match(nativeModule, /"managedByDeviceAgent" to isManagedByDeviceAgent\(context\)/u);
  assert.match(nativeModule, /getInstallSourceInfo\(MANAGED_CLIENT_PACKAGE\)\.installingPackageName/u);

  // 报门店号与设备号：先校验形状，再确认本机受管，再确认接口确实属于设备管家，最后才调用。
  const report = nativeModule.slice(nativeModule.indexOf("private fun reportCashierToDeviceAgent"));
  const order = [
    "HBRemoteAssistPolicy.cashierLink(",
    "isManagedByDeviceAgent(context)",
    "resolveContentProvider(DEVICE_AGENT_LINK_AUTHORITY, 0)",
    "provider?.packageName != DEVICE_AGENT_PACKAGE",
    ".call(Uri.parse(",
  ].map((needle) => report.indexOf(needle));
  assert.ok(order.every((index) => index >= 0), `missing step: ${order}`);
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  // 收银 App 不拿设备管理权限，也不替管家做任何管理动作。
  assert.doesNotMatch(nativeModule, /setDeviceOwner|clearDeviceOwnerApp|BIND_DEVICE_ADMIN/u);
});
