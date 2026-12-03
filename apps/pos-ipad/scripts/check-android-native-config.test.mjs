import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const expoCli = createRequire(import.meta.url).resolve("expo/bin/cli");
const execFileAsync = promisify(execFile);

async function read(relativePath) {
  return readFile(path.join(appRoot, relativePath), "utf8");
}

async function readJson(relativePath) {
  return JSON.parse(await read(relativePath));
}

function createCleanExpoEnvironment() {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(?:EAS_|EXPO_PUBLIC_HBPOS_)/u.test(name),
    ),
  );
}

let androidModResultsPromise;

async function resolveAndroidModResults() {
  // 在内存中执行 config plugin，避免依赖或写入被忽略的原生工程目录。
  androidModResultsPromise ??= execFileAsync(
    expoCli,
    ["config", "--type", "introspect", "--json"],
    {
      cwd: appRoot,
      env: createCleanExpoEnvironment(),
      maxBuffer: 10 * 1024 * 1024,
    },
  ).then(({ stdout }) => JSON.parse(stdout)?._internal?.modResults?.android);

  const modResults = await androidModResultsPromise;
  assert.ok(modResults, "Expo introspection 未返回 Android modResults");
  return modResults;
}

async function resolveAndroidManifest() {
  const manifest = (await resolveAndroidModResults())?.manifest?.manifest;

  assert.ok(manifest, "Expo introspection 未返回 Android manifest");
  return manifest;
}

async function resolveAndroidStyles() {
  const styles = (await resolveAndroidModResults())?.styles;

  assert.ok(styles, "Expo introspection 未返回 Android styles");
  return styles;
}

test("Expo introspection 生成的 AndroidManifest 全局禁用系统与云备份", async () => {
  const [manifest, appConfig] = await Promise.all([
    resolveAndroidManifest(),
    read("app.config.ts"),
  ]);
  const [application] = manifest.application ?? [];

  assert.ok(application, "Expo introspection 未返回 application 节点");
  assert.equal(application.$?.["android:allowBackup"], "false");
  // expo-secure-store 只关掉它自带的备份规则改写，全局 allowBackup=false 才是真正的关闭开关。
  assert.match(appConfig, /allowBackup:\s*false/);
});

test("Android 30 生成配置满足通知、相机与启动样式 lint 契约", async () => {
  const [manifest, styles] = await Promise.all([
    resolveAndroidManifest(),
    resolveAndroidStyles(),
  ]);
  const permissions = manifest["uses-permission"] ?? [];
  const cameraFeatures = (manifest["uses-feature"] ?? []).filter(
    (entry) => entry?.$?.["android:name"] === "android.hardware.camera",
  );
  const splashStyle = (styles.resources?.style ?? []).find(
    (entry) => entry?.$?.name === "Theme.App.SplashScreen",
  );
  const splashBehavior = (splashStyle?.item ?? []).find(
    (entry) =>
      entry?.$?.name === "android:windowSplashScreenBehavior",
  );

  assert.deepEqual(
    {
      postNotificationsPermissionCount: permissions.filter(
        (entry) =>
          entry?.$?.["android:name"] ===
          "android.permission.POST_NOTIFICATIONS",
      ).length,
      cameraFeatureCount: cameraFeatures.length,
      cameraRequired: cameraFeatures[0]?.$?.["android:required"],
      splashTargetApi: splashBehavior?.$?.["tools:targetApi"],
    },
    {
      postNotificationsPermissionCount: 1,
      cameraFeatureCount: 1,
      cameraRequired: "false",
      splashTargetApi: "33",
    },
  );
});

test("printer and attendance Expo modules autolink Apple and Android without ReactPackage", async () => {
  const [printerConfig, attendanceConfig, printerSource, attendanceSource] =
    await Promise.all([
      readJson("modules/hb-printer/expo-module.config.json"),
      readJson("modules/hb-attendance-security/expo-module.config.json"),
      read(
        "modules/hb-printer/android/src/main/java/expo/modules/hbprinter/HbPrinterModule.kt",
      ),
      read(
        "modules/hb-attendance-security/android/src/main/java/expo/modules/hbattendancesecurity/HBAttendanceSecurityModule.kt",
      ),
    ]);

  assert.deepEqual(new Set(printerConfig.platforms), new Set(["apple", "android"]));
  assert.deepEqual(printerConfig.apple?.modules, ["HbPrinterModule"]);
  assert.deepEqual(printerConfig.android?.modules, [
    "expo.modules.hbprinter.HbPrinterModule",
  ]);
  assert.deepEqual(
    new Set(attendanceConfig.platforms),
    new Set(["apple", "android"]),
  );
  assert.deepEqual(attendanceConfig.apple?.modules, [
    "HBAttendanceSecurityModule",
  ]);
  assert.deepEqual(attendanceConfig.android?.modules, [
    "expo.modules.hbattendancesecurity.HBAttendanceSecurityModule",
  ]);

  const nativeSources = `${printerSource}\n${attendanceSource}`;
  assert.doesNotMatch(nativeSources, /ReactPackage|ReactContextBaseJavaModule/);
  assert.match(printerSource, /Name\("HbPrinter"\)/);
  assert.match(attendanceSource, /Name\("HBAttendanceSecurity"\)/);
});

test("Android printer keeps BLE and paired SPP as explicit opaque transports", async () => {
  const source = await read(
    "modules/hb-printer/android/src/main/java/expo/modules/hbprinter/HbPrinterModule.kt",
  );

  for (const functionName of [
    "getStatus",
    "scan",
    "connect",
    "disconnect",
    "write",
    "printText",
    "openCashDrawer",
  ]) {
    assert.match(source, new RegExp(`AsyncFunction\\(\"${functionName}\"\\)`));
  }
  assert.match(source, /"ble:"/);
  assert.match(source, /"spp:"/);
  assert.match(source, /BluetoothLeScanner|bluetoothLeScanner/);
  assert.match(source, /startDiscovery\(\)/);
  assert.match(source, /bondedDevices/);
  assert.match(source, /BluetoothDevice\.BOND_BONDED/);
  assert.match(source, /PRINTER_SPP_PAIRING_REQUIRED/);
  // 扫描结果带经典蓝牙系统配对状态，设置页据此提示「已配对 / 未配对」；BLE 恒为 null。
  assert.match(source, /"bonded" to bonded/);
  assert.match(
    source,
    /bonded = if \(transport == TransportKind\.SPP\)[\s\S]*?BOND_BONDED[\s\S]*?else \{\s*null/,
  );
  assert.match(source, /createRfcommSocketToServiceRecord/);
  assert.match(source, /BluetoothDevice\.TRANSPORT_LE/);
  // API 30 及以下扫描前必须检查定位总开关，否则 BLE 扫描静默返回空列表。
  assert.match(
    source,
    /private fun startScan[\s\S]*?checkBluetoothReady\(\)[\s\S]*?isScanLocationServiceReady\(\)[\s\S]*?PRINTER_BLUETOOTH_LOCATION_OFF[\s\S]*?scanPromise = promise/,
  );
  assert.match(
    source,
    /fun isScanLocationServiceReady\(\)[\s\S]*?VERSION_CODES\.S\) return true[\s\S]*?isLocationEnabled/,
  );
  assert.doesNotMatch(source, /createBond\s*\(/);
  assert.doesNotMatch(source, /createInsecureRfcommSocket/);
  assert.doesNotMatch(source, /ReactPackage|WritableMap|ReadableMap/);
  assert.doesNotMatch(source, /buildProductLabel|Bitmap|Canvas|ZXing/);
});

test("Android printer drops a ready SPP session when its ACL link or the adapter goes away", async () => {
  const source = await read(
    "modules/hb-printer/android/src/main/java/expo/modules/hbprinter/HbPrinterModule.kt",
  );

  // SPP socket.isConnected 只看本地状态；不听 ACL 断开，打印机重启后第一张小票会写进死连接。
  assert.match(source, /BluetoothDevice\.ACTION_ACL_DISCONNECTED/);
  assert.match(source, /BluetoothAdapter\.ACTION_STATE_CHANGED/);
  assert.match(
    source,
    /private fun startConnect[\s\S]*?ensureLinkStateReceiverRegistered\(\)[\s\S]*?connectPromise = promise/,
  );
  // 与移动端一致：断开先等 250ms，同设备 ACL_CONNECTED 取消，到期再核对 socket 身份。
  assert.match(source, /BluetoothDevice\.ACTION_ACL_CONNECTED/);
  assert.match(source, /ACL_DISCONNECT_SETTLE_MS = 250L/);
  assert.match(
    source,
    /ACTION_ACL_DISCONNECTED ->[\s\S]*?scheduleSppLinkLoss\(address\)[\s\S]*?ACTION_ACL_CONNECTED ->[\s\S]*?cancelPendingSppLinkLoss\(address\)/,
  );
  assert.match(
    source,
    /private fun scheduleSppLinkLoss[\s\S]*?isReadySppConnection\(address\)[\s\S]*?scheduler\.schedule\([\s\S]*?handleSppLinkLost\(address, socket\)[\s\S]*?ACL_DISCONNECT_SETTLE_MS/,
  );
  assert.match(
    source,
    /private fun isReadySppConnection[\s\S]*?connectedTransport == TransportKind\.SPP[\s\S]*?connectedToken\?\.address == address/,
  );
  assert.match(
    source,
    /private fun handleSppLinkLost\(address: String, socket: BluetoothSocket\)[\s\S]*?pendingSppLinkLossSocket !== socket[\s\S]*?sppSocket !== socket[\s\S]*?finishPendingOperation\([\s\S]*?"unknown"[\s\S]*?clearConnectedTransport\(\)[\s\S]*?connectionState = "disconnected"/,
  );
  assert.match(
    source,
    /private fun handleBluetoothTurnedOff[\s\S]*?failConnect\([\s\S]*?clearConnectedTransport\(\)[\s\S]*?connectionState = "disconnected"/,
  );
  assert.match(source, /OnDestroy[\s\S]*?unregisterLinkStateReceiver\(\)/);
  // 蓝牙广播由蓝牙进程发出，安卓 13 起 NOT_EXPORTED 收不到；这几个都是受保护广播，导出也无法伪造。
  assert.match(source, /registerReceiver\(linkStateReceiver, filter, Context\.RECEIVER_EXPORTED\)/);
  assert.match(source, /registerReceiver\(\s*classicScanReceiver,\s*filter,\s*Context\.RECEIVER_EXPORTED,?\s*\)/);
  // 双模打印机的低功耗链路事件既不能断开串口连接，也不能取消一次真正的串口断开。
  assert.match(source, /private val linkStateReceiver[\s\S]*?isLeLinkEvent\(intent\)[\s\S]*?scheduleSppLinkLoss/);
  assert.match(source, /private fun isLeLinkEvent[\s\S]*?EXTRA_TRANSPORT[\s\S]*?TRANSPORT_LE/);
  // 经典发现可能回报纯低功耗设备，和已配对列表用同一套过滤。
  assert.match(source, /ACTION_FOUND ->[\s\S]*?isClassicCapable\(device\)[\s\S]*?addDiscoveredDevice\(device, TransportKind\.SPP/);
  assert.equal(source.match(/isClassicCapable\(device\)/g)?.length, 2);
  // 关蓝牙与 USB 打印机无关；USB 授权广播带自定义动作，保持不导出。
  assert.match(source, /private fun handleBluetoothTurnedOff\(\) \{[\s\S]{0,200}?== TransportKind\.USB\) return/);
  assert.match(source, /registerReceiver\(usbStateReceiver, filter, Context\.RECEIVER_NOT_EXPORTED\)/);
});

test("Android SPP writes are confirmed by a status reply and stay unknown without one", async () => {
  const [source, status] = await Promise.all([
    read("modules/hb-printer/android/src/main/java/expo/modules/hbprinter/HbPrinterModule.kt"),
    read("modules/hb-printer/android/src/main/java/expo/modules/hbprinter/HbPrinterSppStatus.kt"),
  ]);

  // 只用实时状态查询（DLE EOT 1），不走纸、不开钱箱。
  assert.match(status, /val QUERY = byteArrayOf\(0x10, 0x04, 0x01\)/);
  // 先丢旧字节、写指令、再查询；有回应才记 completed，否则维持 unknown。
  assert.match(
    source,
    /private fun startSppWrite[\s\S]*?discardPending\(socket\.inputStream\)[\s\S]*?output\.write\(data\)[\s\S]*?output\.write\(HbPrinterSppStatus\.QUERY\)[\s\S]*?awaitReply\([\s\S]*?if \(confirmed\)[\s\S]*?state = "completed"[\s\S]*?state = "unknown"/,
  );
  // 指令只写一次：整个模块里没有第二处写同一份数据。
  assert.equal(source.match(/output\.write\(data\)/g)?.length, 1);
  // 不支持查询的打印机连续两次后不再白等；换连接清零。
  assert.match(source, /sppStatusMisses < HbPrinterSppStatus\.MISS_LIMIT/);
  assert.match(source, /private fun clearConnectedTransport[\s\S]*?sppStatusMisses = 0/);
});

test("Android printer adds a USB Host transport that works without Bluetooth", async () => {
  const source = await read(
    "modules/hb-printer/android/src/main/java/expo/modules/hbprinter/HbPrinterModule.kt",
  );

  assert.match(source, /"usb:"/);
  // 标识用 VID-PID：打印机断电重开后系统设备路径会变，VID/PID 不变。
  assert.match(source, /USB_ADDRESS_PATTERN = Regex\("\^\[0-9A-F\]\{4\}-\[0-9A-F\]\{4\}\$"\)/);
  assert.match(source, /"%04X-%04X", device\.vendorId, device\.productId/);
  // 只认打印机类接口（芯烨等 ESC/POS 小票机）的 bulk OUT 端点；厂商自定义类只作备选。
  assert.match(source, /UsbConstants\.USB_CLASS_PRINTER/);
  assert.match(source, /USB_ENDPOINT_XFER_BULK[\s\S]*?USB_DIR_OUT/);
  // 扫描：先列 USB，蓝牙不可用时仍返回 USB 打印机，而不是整次失败。
  assert.match(
    source,
    /private fun startScan[\s\S]*?attachedUsbPrinters\(\)[\s\S]*?checkBluetoothReady\(\)[\s\S]*?if \(usable\.isNotEmpty\(\)\)[\s\S]*?promise\.resolve/,
  );
  // 连接：USB 标识在检查蓝牙之前分流，蓝牙关着也能连。
  assert.match(
    source,
    /private fun startConnect[\s\S]*?TransportKind\.USB\) \{\s*startUsbConnect\(token, timeoutMs, promise\)[\s\S]*?requireBluetoothReady\(promise\)/,
  );
  // 授权：Android 14 要求可变 PendingIntent 用显式 Intent；结果以系统 hasPermission 为准。
  assert.match(source, /manager\.requestPermission\(/);
  assert.match(source, /setPackage\(context\.packageName\)/);
  assert.match(source, /PendingIntent\.FLAG_MUTABLE/);
  assert.match(
    source,
    /private fun handleUsbPermissionResult[\s\S]*?manager\.hasPermission\(printer\.device\)[\s\S]*?PRINTER_USB_PERMISSION_DENIED/,
  );
  assert.doesNotMatch(source, /EXTRA_PERMISSION_GRANTED/);
  assert.match(source, /registerReceiver\(usbStateReceiver, filter, Context\.RECEIVER_NOT_EXPORTED\)/);
  assert.match(source, /OnDestroy[\s\S]*?unregisterUsbReceiver\(\)/);
  // 打开：独占打印机接口，断开时释放再关闭。
  assert.match(source, /claimInterface\(printer\.usbInterface, true\)/);
  assert.match(source, /private fun clearConnectedTransport[\s\S]*?releaseInterface\(claimed\)[\s\S]*?connection\?\.close\(\)/);
  // 拔出 / 断电：清掉会话，进行中的操作只能记 unknown。
  assert.match(source, /UsbManager\.ACTION_USB_DEVICE_DETACHED/);
  assert.match(
    source,
    /private fun handleUsbDetached[\s\S]*?usbDeviceName != deviceName[\s\S]*?finishPendingOperation\([\s\S]*?"unknown"[\s\S]*?clearConnectedTransport\(\)[\s\S]*?connectionState = "disconnected"/,
  );
  // 写入：16KB 切块 bulkTransfer；全部收下记 completed，任何中断记 unknown 并断开。
  assert.match(source, /USB_BULK_CHUNK_BYTES = 16 \* 1024/);
  assert.match(source, /connection\.bulkTransfer\(endpoint, data, offset, length, USB_BULK_TIMEOUT_MS\)/);
  assert.match(
    source,
    /private fun startUsbWrite[\s\S]*?state = "completed"[\s\S]*?state = "unknown"[\s\S]*?clearConnectedTransport\(\)/,
  );
  assert.match(source, /TransportKind\.USB -> startUsbWrite\(data, normalizedId\)/);
  // 蓝牙关着但 USB 可用时，状态不能被 JS 折算成「不可用」。
  assert.match(source, /val enabled = bluetoothEnabled \|\| usbUsable/);
});

test("USB receipt printer attach filter rides on the main activity and only matches printer class", async () => {
  const [manifest, deviceFilter] = await Promise.all([
    resolveAndroidManifest(),
    read("modules/hb-printer/android/src/main/res/xml/hb_usb_printer_device_filter.xml"),
  ]);
  const usbAttached = "android.hardware.usb.action.USB_DEVICE_ATTACHED";
  const [application] = manifest.application ?? [];
  const mainActivity = (application?.activity ?? []).find((activity) =>
    (activity["intent-filter"] ?? []).some((filter) =>
      (filter.category ?? []).some(
        (category) => category?.$?.["android:name"] === "android.intent.category.LAUNCHER",
      ),
    ),
  );
  assert.ok(mainActivity, "未找到主 Activity");
  const usbFilters = (mainActivity["intent-filter"] ?? []).filter((filter) =>
    (filter.action ?? []).some((action) => action?.$?.["android:name"] === usbAttached),
  );
  const usbMetaData = (mainActivity["meta-data"] ?? []).filter(
    (entry) => entry?.$?.["android:name"] === usbAttached,
  );
  const usbHostFeatures = (manifest["uses-feature"] ?? []).filter(
    (entry) => entry?.$?.["android:name"] === "android.hardware.usb.host",
  );

  assert.equal(usbFilters.length, 1);
  assert.deepEqual(
    usbMetaData.map((entry) => entry.$["android:resource"]),
    ["@xml/hb_usb_printer_device_filter"],
  );
  assert.deepEqual(
    usbHostFeatures.map((entry) => entry.$["android:required"]),
    ["false"],
  );
  assert.match(deviceFilter, /<usb-device class="7" \/>/);
  // 不能匹配厂商自定义类，否则扩展坞上的网卡插上也会拉起 HB POS。
  assert.doesNotMatch(deviceFilter, /class="255"/);
});

test("printer operation ids are exclusive and uncertain writes never switch or replay transports", async () => {
  const source = await read(
    "modules/hb-printer/android/src/main/java/expo/modules/hbprinter/HbPrinterModule.kt",
  );

  assert.match(source, /PRINTER_OPERATION_ID_REQUIRED/);
  assert.match(source, /PRINTER_OPERATION_IN_PROGRESS/);
  assert.match(source, /PRINTER_OPERATION_ALREADY_USED/);
  assert.match(source, /operationTransportById/);
  assert.match(source, /connectedTransport/);
  assert.match(source, /state\s*=\s*"unknown"|resultPayload\([^)]*"unknown"/s);
  assert.match(source, /无法确认|unknown/);
  assert.doesNotMatch(source, /fallback|retryWrite|resend/i);
});

test("Android attendance wraps an export-once A256 key and emits only interoperable HBATE1 QR data", async () => {
  const [
    moduleSource,
    keystoreSource,
    tokenSource,
    verifierSource,
    exceptionSource,
  ] =
    await Promise.all([
      read(
        "modules/hb-attendance-security/android/src/main/java/expo/modules/hbattendancesecurity/HBAttendanceSecurityModule.kt",
      ),
      read(
        "modules/hb-attendance-security/android/src/main/java/expo/modules/hbattendancesecurity/HBAttendanceKeystore.kt",
      ),
      read(
        "modules/hb-attendance-security/android/src/main/java/expo/modules/hbattendancesecurity/HBAttendanceTokenCodec.kt",
      ),
      read(
        "modules/hb-attendance-security/android/src/main/java/expo/modules/hbattendancesecurity/HBEmergencyLoginVerifier.kt",
      ),
      read(
        "modules/hb-attendance-security/android/src/main/java/expo/modules/hbattendancesecurity/HBAttendanceSecurityException.kt",
      ),
    ]);
  const source = `${moduleSource}\n${keystoreSource}\n${tokenSource}\n${verifierSource}\n${exceptionSource}`;

  assert.match(keystoreSource, /AndroidKeyStore/);
  assert.match(keystoreSource, /KeyGenParameterSpec/);
  assert.match(keystoreSource, /KeyProperties\.PURPOSE_ENCRYPT/);
  assert.match(keystoreSource, /KeyProperties\.PURPOSE_DECRYPT/);
  assert.match(keystoreSource, /AES\/GCM\/NoPadding/);
  assert.match(keystoreSource, /SecureRandom/);
  assert.match(keystoreSource, /ATTENDANCE_KEY_SIZE\s*=\s*32/);
  assert.match(keystoreSource, /ByteArray\(ATTENDANCE_KEY_SIZE\)/);
  assert.match(keystoreSource, /encrypted|ciphertext/i);
  assert.match(keystoreSource, /nonce|iv/i);
  assert.match(keystoreSource, /SharedPreferences/);
  assert.match(keystoreSource, /consumed/i);
  assert.match(keystoreSource, /fill\(0\)/);
  assert.doesNotMatch(source, /wrappingKey\.encoded|PRIVATE KEY-----/);

  assert.match(moduleSource, /Function\("getSystemUptimeMilliseconds"\)/);
  assert.match(moduleSource, /SystemClock\.elapsedRealtime\(\)/);
  for (const functionName of [
    "createA256Identity",
    "hasA256Key",
    "readRegistrationKeyMaterial",
    "issueAttendanceQr",
    "destroyA256Key",
    "validateEs256P256PublicKey",
    "verifyEs256P256Token",
  ]) {
    assert.match(
      moduleSource,
      new RegExp(`AsyncFunction\\("${functionName}"\\)`),
    );
  }
  assert.doesNotMatch(
    moduleSource,
    /createEs256Identity|hasEs256Key|readRegistrationPublicKey|destroyEs256Key/,
  );

  assert.match(tokenSource, /HBATE1/);
  assert.doesNotMatch(tokenSource, /HBATE2/);
  assert.match(tokenSource, /AES\/GCM\/NoPadding/);
  assert.match(tokenSource, /NONCE_SIZE\s*=\s*12/);
  assert.match(tokenSource, /ByteArray\(NONCE_SIZE\)/);
  assert.match(tokenSource, /HBATE1\.\$\{input\.kid\}|TOKEN_PREFIX.*input\.kid/s);
  assert.match(tokenSource, /ByteOrder\.LITTLE_ENDIAN/);
  assert.match(tokenSource, /swapAt|toDotNetGuidBytes/);
  assert.match(tokenSource, /storeBytes\.size\.toByte\(\)/);
  assert.match(tokenSource, /deviceBytes\.size\.toByte\(\)/);
  assert.match(tokenSource, /MAX_TOKEN_LENGTH\s*=\s*600/);
  assert.match(tokenSource, /tokenId/);

  assert.match(verifierSource, /HBPOSE1-/);
  assert.match(verifierSource, /HBPOSE2-/);
  assert.match(verifierSource, /EMERGENCY_TOKEN_WRONG_STORE/);
  assert.match(verifierSource, /EMERGENCY_TOKEN_NOT_ACTIVE/);
  assert.match(verifierSource, /EMERGENCY_TOKEN_EXPIRED/);

  for (const code of [
    "ATTENDANCE_SECURITY_INVALID_ARGUMENT",
    "ATTENDANCE_KEY_NOT_FOUND",
    "ATTENDANCE_KEYCHAIN_FAILURE",
    "ATTENDANCE_KEY_GENERATION_FAILED",
    "ATTENDANCE_TOKEN_GENERATION_FAILED",
    "ATTENDANCE_QR_RENDER_FAILED",
  ]) {
    assert.match(exceptionSource, new RegExp(`"${code}"`));
  }
  assert.doesNotMatch(
    exceptionSource,
    /ATTENDANCE_KEYSTORE_FAILURE|ATTENDANCE_REGISTRATION_EXPORT_CONSUMED/,
  );
});

test("安卓蓝牙权限只声明前台 Android 11 / 12+ 矩阵，不含后台、广播或安装包权限", async () => {
  const manifest = await resolveAndroidManifest();
  const permissions = new Map(
    (manifest["uses-permission"] ?? []).map((entry) => [
      entry?.$?.["android:name"],
      entry?.$ ?? {},
    ]),
  );

  for (const name of [
    "android.permission.BLUETOOTH",
    "android.permission.BLUETOOTH_ADMIN",
    "android.permission.ACCESS_FINE_LOCATION",
  ]) {
    assert.equal(permissions.get(name)?.["android:maxSdkVersion"], "30", name);
  }
  assert.equal(
    permissions.get("android.permission.BLUETOOTH_SCAN")?.[
      "android:usesPermissionFlags"
    ],
    "neverForLocation",
  );
  assert.ok(permissions.has("android.permission.BLUETOOTH_CONNECT"));
  for (const name of [
    "android.permission.BLUETOOTH_ADVERTISE",
    "android.permission.FOREGROUND_SERVICE",
    "android.permission.REQUEST_INSTALL_PACKAGES",
  ]) {
    assert.equal(permissions.has(name), false, name);
  }
  for (const name of [
    "android.permission.RECORD_AUDIO",
    "android.permission.ACCESS_BACKGROUND_LOCATION",
  ]) {
    assert.equal(permissions.get(name)?.["tools:node"], "remove", name);
  }
});

test("安卓平板与手持端是两个独立 App：包名、考勤密钥别名不能沿用手持端", async () => {
  const [appConfig, keystoreSource, tokenSource] = await Promise.all([
    read("app.config.ts"),
    read(
      "modules/hb-attendance-security/android/src/main/java/expo/modules/hbattendancesecurity/HBAttendanceKeystore.kt",
    ),
    read(
      "modules/hb-attendance-security/android/src/main/java/expo/modules/hbattendancesecurity/HBAttendanceTokenCodec.kt",
    ),
  ]);
  const manifest = await resolveAndroidManifest();
  const [activity] = manifest.application?.[0]?.activity ?? [];

  assert.match(appConfig, /package:\s*"com\.hbweb\.posipad"/);
  // 左右两个横向都可用（支架倒装），但绝不进入竖屏。
  assert.equal(activity?.$?.["android:screenOrientation"], "sensorLandscape");
  assert.match(keystoreSource, /com\.hbweb\.posipad\.attendance\.a256\.wrap\./);
  assert.doesNotMatch(`${keystoreSource}\n${tokenSource}`, /poshandheld/i);
  // 与 iPad 端同为 Q 级纠错：收银页考勤码正中压了倒计时圆标。
  assert.match(tokenSource, /ErrorCorrectionLevel\.Q/);
});

test("客显原生模块同时链接 iOS 与安卓平板，JS 仍按可选模块加载（旧安卓包没有模块时按无外屏处理）", async () => {
  const [config, bridge, androidModule] = await Promise.all([
    readJson("modules/hb-external-display/expo-module.config.json"),
    read("src/core/peripherals/customer-display/native/external-display-native-module.ts"),
    read(
      "modules/hb-external-display/android/src/main/java/expo/modules/hbexternaldisplay/HBExternalDisplayModule.kt",
    ),
  ]);

  assert.deepEqual(new Set(config.platforms), new Set(["apple", "android"]));
  // iOS 侧保持原样：模块名与 AppDelegate subscriber 都不能动。
  assert.deepEqual(config.apple?.modules, ["HBExternalDisplayModule"]);
  assert.deepEqual(config.apple?.appDelegateSubscribers, [
    "HBExternalDisplayAppDelegateSubscriber",
  ]);
  assert.deepEqual(config.android?.modules, [
    "expo.modules.hbexternaldisplay.HBExternalDisplayModule",
  ]);
  assert.match(androidModule, /Name\("HBExternalDisplay"\)/);
  assert.doesNotMatch(androidModule, /ReactPackage|ReactContextBaseJavaModule/);
  assert.match(bridge, /requireOptionalNativeModule/);
});

test("Android BLE printer negotiates MTU, asks for a fast link and writes one chunk per callback", async () => {
  const source = await read(
    "modules/hb-printer/android/src/main/java/expo/modules/hbprinter/HbPrinterModule.kt",
  );
  // 不协商 MTU 时每包只有 20 字节，小票出纸一顿一顿（2026-11-30 Tab S10 FE 实测）。
  assert.match(source, /TARGET_ATT_MTU = 247/);
  assert.match(source, /requestMtu\(TARGET_ATT_MTU\)/);
  assert.match(source, /override fun onMtuChanged/);
  assert.match(source, /mtu - ATT_HEADER_BYTES/);
  assert.match(source, /\.chunked\(bleChunkSize\)/);
  assert.doesNotMatch(source, /\.chunked\(BLE_CHUNK_SIZE\)/);
  // 部分打印机不回 onMtuChanged：兜底定时器到点照样发现服务，且同一连接只发起一次。
  assert.match(source, /BLE_MTU_WAIT_MS/);
  assert.match(source, /bleServiceDiscoveryRequested/);
  assert.match(source, /requestConnectionPriority\(BluetoothGatt\.CONNECTION_PRIORITY_HIGH\)/);
  // 无响应写入也不能连发：安卓同一时刻只允许一个未完成的 GATT 写。
  assert.doesNotMatch(source, /while \(pendingBleChunks\.isNotEmpty\(\)/);
});

test("Android BLE no-response printers confirm delivery with a GAP device-name read barrier", async () => {
  const source = await read(
    "modules/hb-printer/android/src/main/java/expo/modules/hbprinter/HbPrinterModule.kt",
  );
  // 只支持 WRITE_NO_RESPONSE 的打印机（Kotara 平板，2026-12-02）：钱箱弹开了仍报 Unknown。
  // 写完最后一包后读一次 GAP 设备名（0x1800 / 0x2A00，规范要求可读），读成功才记 completed。
  assert.match(source, /GAP_SERVICE_UUID[\s\S]{0,80}00001800-0000-1000-8000-00805F9B34FB/);
  assert.match(source, /GAP_DEVICE_NAME_UUID[\s\S]{0,80}00002A00-0000-1000-8000-00805F9B34FB/);
  assert.match(source, /bleBarrierCharacteristic = findReadBarrierCharacteristic\(gatt\.services\)/);
  assert.match(source, /private fun startBleReadBarrier\(gatt: BluetoothGatt\)/);
  assert.match(source, /gatt\.readCharacteristic\(barrier\)/);
  // 安卓 13+ 回调带 value 的重载，12 及以下只回调旧重载：两个都要接，共用同一个处理函数。
  assert.match(source, /value: ByteArray,\s*status: Int,\s*\) \{\s*handleReadBarrierResult\(gatt, characteristic, status\)/);
  assert.match(source, /private fun handleReadBarrierResult\(/);
  // 读成功才 completed；失败、没有可读特征、系统不接受读请求、超时都必须维持 unknown（不退化）。
  assert.match(source, /BLE 无响应写入已发完，读屏障回包确认写入已按序送达打印机/);
  assert.match(source, /没有可读特征可对账/);
  assert.match(source, /读屏障未被系统接受/);
  assert.match(source, /BLE 读屏障失败（GATT 状态 \$status）/);
  // 超时要断开链路（悬空的读会卡住后续 GATT 操作），并且只认同一次操作的超时。
  assert.match(source, /BLE_READ_BARRIER_WAIT_MS/);
  assert.match(source, /pendingOperation\?\.id != operationId \|\| !bleReadBarrierPending/);
  assert.match(source, /emitStatus\("read-barrier-timeout"\)/);
  // 操作结束与断开链路时必须清掉屏障状态，迟到的回包不能改写下一次操作的结果。
  assert.match(source, /bleReadBarrierTimer\?\.cancel\(false\)[\s\S]{0,80}bleReadBarrierPending = false/);
  // 故意只读 GAP 设备名：读厂商私有特征可能触发系统配对弹窗。
  assert.doesNotMatch(source, /firstOrNull \{ it\.properties and BluetoothGattCharacteristic\.PROPERTY_READ/);
  // 无应答写入不再无条件记 unknown。
  assert.doesNotMatch(source, /BLE 无响应写入已排队，但打印机没有返回确认。"/);
});
