import type { ConfigContext, ExpoConfig } from "expo/config";

const supportedInterfaceOrientations = [
  "UIInterfaceOrientationLandscapeLeft",
  "UIInterfaceOrientationLandscapeRight",
];
// iPad 多任务（可缩放场景）必须声明全部四个方向，否则 App Store 上传报 ITMS-90474；
// 实际界面方向由 expo-screen-orientation 的 initialOrientation 锁成横屏。
const iPadMultitaskingInterfaceOrientations = [
  "UIInterfaceOrientationPortrait",
  "UIInterfaceOrientationPortraitUpsideDown",
  ...supportedInterfaceOrientations,
];
// 澳洲供应商订货里的 TXK 整站只有 http（没有 https 版本），只给这一个域名开明文例外，其余网站仍强制 https。
// 这一整块会替换 Expo 模板生成的默认值，所以模板里的两项必须原样写回：
// NSAllowsArbitraryLoads=false（不全局放开明文）、NSAllowsLocalNetworking=true（局域网支付终端、开发包连 Metro）。
// 员工移动端 apps/mobile/app.config.ts 有同样一份，两边要一致。
const appTransportSecurity = {
  NSAllowsArbitraryLoads: false,
  NSAllowsLocalNetworking: true,
  NSExceptionDomains: {
    "txkorders.inzantsales.com": {
      NSExceptionAllowsInsecureHTTPLoads: true,
      NSIncludesSubdomains: false,
    },
  },
};
// 系统权限弹窗的用途说明。App 界面只在系统语言为中文时显示中文，其余一律英文（见 src/i18n/index.ts），
// 弹窗必须跟着同一规则走：Info.plist 默认英文，中文系统由下面的 locales 覆盖。
// App Store 曾因弹窗写死中文、界面却是英文而拒审（Guideline 4）。两份的键必须一致。
const iosPermissionPromptsEn = {
  NSBluetoothAlwaysUsageDescription:
    "HB POS uses Bluetooth to connect to the store's receipt printer, cash drawer and barcode scanner.",
  NSCameraUsageDescription:
    "HB POS uses the camera to scan barcodes and QR codes, such as product barcodes and staff sign-in codes.",
  NSLocalNetworkUsageDescription:
    "HB POS connects to supported payment terminals on the store's local network.",
  NSFaceIDUsageDescription:
    "HB POS uses Face ID to unlock credentials saved on this iPad.",
};
const iosPermissionPromptsZh: typeof iosPermissionPromptsEn = {
  NSBluetoothAlwaysUsageDescription: "HB POS 使用蓝牙连接门店小票打印机、钱箱和蓝牙扫码枪。",
  NSCameraUsageDescription: "HB POS 使用相机扫描条码和二维码，例如商品条码和员工登录码。",
  NSLocalNetworkUsageDescription: "HB POS 需要访问门店局域网中受支持的支付终端。",
  NSFaceIDUsageDescription: "HB POS 使用 Face ID 解锁保存在这台 iPad 上的凭据。",
};
// Expo 配置在独立 Node 上下文中加载，无法直接解析应用源码的 TS 模块。
const defaultHbposApiBaseUrl = "https://hotbargain.vip/pos-api";
const localHbposApiBaseUrl = "http://192.168.31.246:5003";
const legacyLocalHbposApiBaseUrl = "http://192.168.31.246:5159";
const posIpadProductionChannel = "pos-ipad-production";
const posIpadAppVersion = "0.2.0";

function buildOtaUpdateConfiguration(): Readonly<{
  buildProfile: string;
  automaticOtaChecks: boolean;
  updates: NonNullable<ExpoConfig["updates"]>;
  easProjectId: string | null;
  runtimeVersion: NonNullable<ExpoConfig["runtimeVersion"]>;
}> {
  const rawBuildProfile =
    process.env.EAS_BUILD_PROFILE?.trim() ||
    process.env.EXPO_PUBLIC_HBPOS_BUILD_PROFILE?.trim() ||
    "development";
  // 「production-xxx」是 production 的变体档位（以前的 production-zeller 已随 Zeller 正式版全面开放移除，
  // 目前 eas.json 里没有变体档位）。生产保护（缺 projectId 直接失败、日志中心环境等）必须一视同仁，
  // 所以仍统一归一成 production，不能让新加一个档位名就绕开。
  const buildProfile = rawBuildProfile.startsWith("production-")
    ? "production"
    : rawBuildProfile;
  const easProjectId =
    process.env.EXPO_PUBLIC_HBPOS_EAS_PROJECT_ID?.trim() || null;
  const updatesUrl =
    process.env.EXPO_PUBLIC_HBPOS_UPDATES_URL?.trim() || null;
  const explicitRuntimeVersion =
    process.env.EXPO_PUBLIC_HBPOS_RUNTIME_VERSION?.trim() || null;
  const production = buildProfile === "production";
  if (
    production &&
    (!easProjectId || !updatesUrl)
  ) {
    throw new Error(
      "Production HB POS requires EXPO_PUBLIC_HBPOS_EAS_PROJECT_ID and EXPO_PUBLIC_HBPOS_UPDATES_URL.",
    );
  }
  if ((easProjectId === null) !== (updatesUrl === null)) {
    throw new Error(
      "HB POS EAS projectId and updates URL must be configured together.",
    );
  }
  if (
    easProjectId &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
      easProjectId,
    )
  ) {
    throw new Error("HB POS EAS projectId must be a UUID.");
  }
  if (updatesUrl) {
    const parsed = new URL(updatesUrl);
    if (
      parsed.protocol !== "https:" ||
      parsed.hostname !== "u.expo.dev" ||
      parsed.port ||
      parsed.pathname !== `/${easProjectId}` ||
      parsed.search ||
      parsed.hash ||
      parsed.username ||
      parsed.password
    ) {
      throw new Error(
        "HB POS updates URL must exactly match the configured EAS project.",
      );
    }
  }
  if (
    explicitRuntimeVersion &&
    (
      explicitRuntimeVersion.length > 120 ||
      !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/u.test(explicitRuntimeVersion)
    )
  ) {
    throw new Error("HB POS runtimeVersion is invalid.");
  }
  if (
    explicitRuntimeVersion &&
    explicitRuntimeVersion !== posIpadAppVersion
  ) {
    throw new Error(
      `HB POS runtimeVersion 必须与当前 appVersion ${posIpadAppVersion} 一致。`,
    );
  }
  const configured = easProjectId !== null && updatesUrl !== null;
  const updates: NonNullable<ExpoConfig["updates"]> = {
    // 所有 EAS 检查都由门店策略状态机显式触发，启动时绝不绕过后台策略。
    checkAutomatically: "NEVER",
    requestHeaders: {
      "expo-channel-name": posIpadProductionChannel,
    },
    ...(updatesUrl ? { url: updatesUrl } : {}),
  };
  return Object.freeze({
    buildProfile,
    automaticOtaChecks:
      configured &&
      (buildProfile === "preview" || buildProfile === "production"),
    updates,
    easProjectId,
    // OTA 发布脚本显式注入目标 runtime；普通原生构建仍按 App 版本生成。
    runtimeVersion:
      explicitRuntimeVersion ?? ({ policy: "appVersion" } as const),
  });
}

function buildHbposApiConfiguration(): Readonly<{
  apiBaseUrl: string;
  trustedApiOrigins: readonly string[];
}> {
  const apiBaseUrl =
    process.env.EXPO_PUBLIC_HBPOS_API_URL?.trim() ||
    defaultHbposApiBaseUrl;
  const candidates = [
    apiBaseUrl,
    localHbposApiBaseUrl,
    legacyLocalHbposApiBaseUrl,
    ...(process.env.EXPO_PUBLIC_HBPOS_TRUSTED_API_ORIGINS ?? "")
      .split(",")
      .map((value: string) => value.trim())
      .filter(Boolean),
  ];
  return Object.freeze({
    apiBaseUrl,
    trustedApiOrigins: Object.freeze([
      ...new Set(candidates.map((value) => new URL(value).origin)),
    ]),
  });
}

function buildLogCenterConfiguration(
  buildProfile: string,
): Readonly<{
  enabled: boolean;
  ingestUrl: string;
  writeKey: string;
  environment: string;
}> {
  return Object.freeze({
    enabled:
      process.env.EXPO_PUBLIC_HBPOS_LOG_CENTER_ENABLED?.trim().toLowerCase() ===
      "true",
    ingestUrl:
      process.env.EXPO_PUBLIC_HBPOS_LOG_CENTER_INGEST_URL?.trim() ?? "",
    // 这是受限、可撤销的仅写凭据；绝不把服务端 hash 或管理凭据放入安装包。
    writeKey:
      process.env.EXPO_PUBLIC_HBPOS_LOG_CENTER_WRITE_KEY?.trim() ?? "",
    environment:
      process.env.EXPO_PUBLIC_HBPOS_LOG_CENTER_ENVIRONMENT?.trim() ??
      buildProfile,
  });
}

export default ({ config }: ConfigContext): ExpoConfig => {
  const hbpos = buildHbposApiConfiguration();
  const ota = buildOtaUpdateConfiguration();
  const logCenter = buildLogCenterConfiguration(ota.buildProfile);
  // 与客户端启用条件一致：未配置 DSN 时不注入原生源码地图上传任务，
  // 否则 EAS 上缺 SENTRY_ORG 会让 Xcode 阶段的 sentry-cli 上传直接失败。
  const sentryPlugins: NonNullable<ExpoConfig["plugins"]> =
    process.env.EXPO_PUBLIC_HBPOS_SENTRY_DSN?.trim()
      ? [[
          "@sentry/react-native/expo",
          {
            ...(process.env.SENTRY_ORG?.trim()
              ? { organization: process.env.SENTRY_ORG.trim() }
              : {}),
            project: process.env.SENTRY_PROJECT?.trim() || "hb-pos-ipad",
            url: process.env.SENTRY_URL?.trim() || "https://sentry.io/",
          },
        ]]
      : [];
  return ({
  ...config,
  name: "HB POS",
  slug: "hb-pos-ipad",
  version: posIpadAppVersion,
  icon: "./assets/icon.png",
  scheme: "hbpos-ipad",
  // 同一个大屏收银 App 同时出 iPad 与安卓平板；安卓平板的客显（外接 HDMI / USB-C 屏）用 Presentation 承载第二个 React surface。
  platforms: ["ios", "android"],
  // 只放进 ios 分支，安卓不生成这些字符串。iOS 不会把繁体系统匹配到简体目录，而 App 对所有中文系统都显示中文，
  // 所以繁体目录也要列出、共用同一份文案；英文目录显式声明，避免只剩中文目录时其它语言的系统选错。
  locales: {
    en: { ios: iosPermissionPromptsEn },
    "zh-Hans": { ios: iosPermissionPromptsZh },
    "zh-Hant": { ios: iosPermissionPromptsZh },
  },
  orientation: "landscape",
  userInterfaceStyle: "light",
  newArchEnabled: true,
  runtimeVersion: ota.runtimeVersion,
  updates: ota.updates,
  ios: {
    bundleIdentifier: "com.hbweb.posipad",
    buildNumber: "1",
    supportsTablet: true,
    // HB POS 是门店 iPad 专用应用；避免 App Store 将二进制识别为通用 App 并要求 iPhone 素材。
    isTabletOnly: true,
    // 不能声明全屏：iPadOS 26 起声明 UIRequiresFullScreen 的 App 被系统当作「不可缩放」，
    // 接外屏时只镜像主画面、从不创建 ExternalDisplayNonInteractive 场景，客显永远「未连接」
    // （iPadOS 27 真机日志：`No resizable app because com.hbweb.posipad isn't resizable`）。
    // 关闭后 Expo 会把 iPad 四个方向全部写进 Info.plist（App Store 多任务校验 ITMS-90474 要求），
    // 横屏改由下方 expo-screen-orientation 的 initialOrientation 在原生层锁定。
    requireFullScreen: false,
    infoPlist: {
      UISupportedInterfaceOrientations: supportedInterfaceOrientations,
      "UISupportedInterfaceOrientations~ipad": iPadMultitaskingInterfaceOrientations,
      // 相机、Face ID、蓝牙插件会再写一遍同名键并覆盖这里，所以下面各插件也引用同一份文案。
      ...iosPermissionPromptsEn,
      NSAppTransportSecurity: appTransportSecurity,
    },
  },
  android: {
    // 与 iOS bundleIdentifier 同名；安卓平板与手持端（com.hbweb.poshandheld）是两个独立 App。
    package: "com.hbweb.posipad",
    versionCode: 1,
    // POS 不允许系统或云端恢复任何应用数据，避免凭据与业务状态跨设备复制。
    allowBackup: false,
    adaptiveIcon: {
      foregroundImage: "./assets/icon.png",
      backgroundColor: "#F4F1EA",
    },
    blockedPermissions: [
      "android.permission.RECORD_AUDIO",
      "android.permission.ACCESS_BACKGROUND_LOCATION",
    ],
  },
  plugins: [
    "expo-router",
    "expo-localization",
    // 写入 EXDefaultScreenOrientationMask：收银界面只按横屏设计，Info.plist 为多任务列了四个方向，
    // 这里让原生根控制器与 supportedInterfaceOrientationsFor 默认只允许横屏。
    ["expo-screen-orientation", { initialOrientation: "LANDSCAPE" }],
    ...sentryPlugins,
    [
      "expo-audio",
      {
        // POS 仅播放短提示音，绝不申请麦克风或 Android 录音权限。
        microphonePermission: false,
        recordAudioAndroid: false,
      },
    ],
    [
      "expo-camera",
      {
        cameraPermission: iosPermissionPromptsEn.NSCameraUsageDescription,
        // 相机仅用于扫码，禁用所有麦克风与录音权限。
        microphonePermission: false,
        recordAudioAndroid: false,
      },
    ],
    [
      "expo-secure-store",
      {
        configureAndroidBackup: false,
        faceIDPermission: iosPermissionPromptsEn.NSFaceIDUsageDescription,
      },
    ],
    [
      "expo-sqlite",
      {
        useSQLCipher: true,
        enableFTS: true,
      },
    ],
    [
      "expo-build-properties",
      {
        ios: {
          buildReactNativeFromSource: true,
          deploymentTarget: "17.0",
        },
        android: {
          // 与手持端一致支持 Android 10+；打印机与考勤原生模块对 Android 12/13 新 API 均有版本分支。
          minSdkVersion: 29,
        },
      },
    ],
    "./plugins/with-rn-fmt-xcode26",
    // Xcode 27 不再接受部署版本低于 iOS 15 的 Pod 目标，统一抬到 app 的 17.0。
    "./plugins/with-pods-deployment-target-floor",
    [
      "./plugins/with-hb-printer",
      {
        backgroundBle: false,
      },
    ],
    "./plugins/with-hb-external-display",
    "./plugins/with-android-platform-contract",
    [
      // BLE 扫码枪（GATT notify）。只在前台使用：不开后台蓝牙模式、不加 UIBackgroundModes。
      "react-native-ble-plx",
      {
        isBackgroundEnabled: false,
        modes: [],
        // Android 12+ 扫描声明不用于定位，免去定位权限弹窗；Android 11 及以下仍按系统要求申请定位。
        neverForLocation: true,
        bluetoothAlwaysPermission:
          iosPermissionPromptsEn.NSBluetoothAlwaysUsageDescription,
      },
    ],
  ],
  experiments: {
    typedRoutes: true,
  },
  extra: {
    hbpos: {
      apiBaseUrl: hbpos.apiBaseUrl,
      // 只允许签名构建中声明的 origin；持久化设置不能扩张凭据发送边界。
      trustedApiOrigins: hbpos.trustedApiOrigins,
      businessTimeZone:
        process.env.EXPO_PUBLIC_HBPOS_BUSINESS_TIME_ZONE?.trim() ??
        "Australia/Brisbane",
      buildProfile: ota.buildProfile,
      automaticOtaChecks: ota.automaticOtaChecks,
      logCenter,
    },
    ...(ota.easProjectId
      ? { eas: { projectId: ota.easProjectId } }
      : {}),
    payments: {
      // 这里只允许公开的终端选择；provider token/secret 始终保留在 Hbpos.Api。
      provider:
        process.env.EXPO_PUBLIC_HBPOS_CARD_PROVIDER?.trim().toLowerCase() ??
        "",
      square: {
        environment:
          process.env.EXPO_PUBLIC_HBPOS_SQUARE_ENVIRONMENT?.trim() ?? "",
        deviceId:
          process.env.EXPO_PUBLIC_HBPOS_SQUARE_DEVICE_ID?.trim() ?? "",
        locationId:
          process.env.EXPO_PUBLIC_HBPOS_SQUARE_LOCATION_ID?.trim() ?? "",
      },
      linkly: {
        environment:
          process.env.EXPO_PUBLIC_HBPOS_LINKLY_ENVIRONMENT?.trim() ?? "",
      },
      voucher: {
        enabled:
          process.env.EXPO_PUBLIC_HBPOS_VOUCHER_ENABLED?.trim()
            .toLowerCase() === "true",
      },
    },
  },
  });
};
