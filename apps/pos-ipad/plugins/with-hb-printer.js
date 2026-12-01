const {
  AndroidConfig,
  createRunOncePlugin,
  withAndroidManifest,
  withInfoPlist,
} = require("@expo/config-plugins");

const USB_DEVICE_ATTACHED_ACTION =
  "android.hardware.usb.action.USB_DEVICE_ATTACHED";
// 资源文件随 hb-printer 原生模块打包：modules/hb-printer/android/src/main/res/xml/。
const USB_PRINTER_DEVICE_FILTER = "@xml/hb_usb_printer_device_filter";
const USB_HOST_FEATURE = "android.hardware.usb.host";

// 与 app.config.ts 及 react-native-ble-plx 插件的蓝牙用途说明保持同一句（打印机、钱箱与 BLE 扫码枪共用）。
const BLUETOOTH_USAGE = "HB POS 使用蓝牙连接门店小票打印机、钱箱和蓝牙扫码枪。";
// 与手持端同一套安卓蓝牙权限矩阵：Android 11 及以下走旧蓝牙 + 定位，Android 12+ 走 SCAN/CONNECT。
const ANDROID_PERMISSION_MATRIX = [
  {
    name: "android.permission.BLUETOOTH",
    attributes: { "android:maxSdkVersion": "30" },
  },
  {
    name: "android.permission.BLUETOOTH_ADMIN",
    attributes: { "android:maxSdkVersion": "30" },
  },
  {
    name: "android.permission.ACCESS_FINE_LOCATION",
    attributes: { "android:maxSdkVersion": "30" },
  },
  {
    name: "android.permission.BLUETOOTH_SCAN",
    attributes: { "android:usesPermissionFlags": "neverForLocation" },
  },
  {
    name: "android.permission.BLUETOOTH_CONNECT",
    attributes: {},
  },
];

function withoutNamed(entries, name) {
  return (entries ?? []).filter((entry) => entry?.$?.["android:name"] !== name);
}

/**
 * 安卓平板 USB 小票机：主 Activity 声明 USB_DEVICE_ATTACHED + 打印机类过滤。
 * 没有这条声明时，系统授权框没有「始终」选项，打印机每次断电重开都要在收银时重新点授权；
 * 有了它，店员勾一次「始终用 HB POS 打开」，之后插上即自动授权。
 * USB Host 声明为非必需，不影响没有 USB 主机能力的设备安装。
 */
function applyUsbPrinterAttach(androidManifest) {
  const manifest = androidManifest.manifest;
  const features = withoutNamed(manifest["uses-feature"], USB_HOST_FEATURE);
  features.push({
    $: { "android:name": USB_HOST_FEATURE, "android:required": "false" },
  });
  manifest["uses-feature"] = features;

  const activity = AndroidConfig.Manifest.getMainActivityOrThrow(androidManifest);
  // 先去掉同一动作的旧声明再写入，重复 prebuild 结果不变。
  const filters = (activity["intent-filter"] ?? []).filter(
    (filter) =>
      !(filter.action ?? []).some(
        (action) => action?.$?.["android:name"] === USB_DEVICE_ATTACHED_ACTION,
      ),
  );
  filters.push({
    action: [{ $: { "android:name": USB_DEVICE_ATTACHED_ACTION } }],
  });
  activity["intent-filter"] = filters;

  const metaData = withoutNamed(activity["meta-data"], USB_DEVICE_ATTACHED_ACTION);
  metaData.push({
    $: {
      "android:name": USB_DEVICE_ATTACHED_ACTION,
      "android:resource": USB_PRINTER_DEVICE_FILTER,
    },
  });
  activity["meta-data"] = metaData;
  return androidManifest;
}

/**
 * 本地 Expo Module 由 autolinking 编译进 iOS 与 Android；插件声明系统权限，
 * 以及安卓 USB 小票机插入时的主 Activity 过滤（见 applyUsbPrinterAttach）。
 * 后台 BLE 默认关闭，避免收银前台应用在没有明确产品需求时常驻扫描；
 * Android 不声明后台定位或前台服务。
 */
function withHbPrinter(config, { backgroundBle = false } = {}) {
  config = withInfoPlist(config, (nextConfig) => {
    nextConfig.modResults.NSBluetoothAlwaysUsageDescription = BLUETOOTH_USAGE;
    if (backgroundBle) {
      const modes = new Set(nextConfig.modResults.UIBackgroundModes ?? []);
      modes.add("bluetooth-central");
      nextConfig.modResults.UIBackgroundModes = [...modes];
    }
    return nextConfig;
  });

  config = withAndroidManifest(config, (nextConfig) => {
    const manifest = nextConfig.modResults.manifest;
    const permissions = manifest["uses-permission"] ?? [];
    for (const permission of ANDROID_PERMISSION_MATRIX) {
      // 先去掉同名声明再写入，保证最终清单里每个蓝牙权限只有这一份属性。
      const retained = permissions.filter(
        (entry) => entry?.$?.["android:name"] !== permission.name,
      );
      retained.push({
        $: {
          "android:name": permission.name,
          ...permission.attributes,
        },
      });
      permissions.splice(0, permissions.length, ...retained);
    }
    manifest["uses-permission"] = permissions;
    applyUsbPrinterAttach(nextConfig.modResults);
    return nextConfig;
  });

  return config;
}

module.exports = createRunOncePlugin(withHbPrinter, "with-hb-printer", "0.3.0");
