import { useEffect, useState } from "react";
import { Stack } from "expo-router";
import Constants from "expo-constants";
import * as SplashScreen from "expo-splash-screen";
import { Image, Platform, StyleSheet, Text, View } from "react-native";
import { PaperProvider } from "react-native-paper";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { I18nextProvider } from "react-i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { StatusBar } from "expo-status-bar";
import { installPrinterLinkDiagnostics } from "@/modules/printer/link-diagnostics-runtime";
import { usePrinterAutoConnect } from "@/modules/printer/use-printer-auto-connect";
import { useBleScannerAutoStart } from "@/modules/scanner/ble/use-ble-scanner-auto-start";
import { BleScannerNoticeHost } from "@/modules/scanner/ble/BleScannerNoticeHost";
import { waitForStartupReadiness } from "@/modules/startup/startup-readiness";
import {
  shouldRunAutomaticAppUpdatesForProfile,
  shouldRunMobileOtaCheck,
} from "@/modules/updates/app-build-profile";
import { backgroundDownloadGate } from "@/modules/updates/background-download-gate";
import { IosNativeUpdateBoundary } from "@/modules/updates/IosNativeUpdateBoundary";
import { AndroidNativeUpdateBoundary } from "@/modules/updates/AndroidNativeUpdateBoundary";
import { MobileOtaUpdateBoundary } from "@/modules/updates/MobileOtaUpdateBoundary";
import {
  deriveIosNativeOtaBarrier,
  shouldEnableIosNativeUpdate,
  shouldPauseAutomaticOtaForIosNativeUpdate,
} from "@/modules/updates/ios-native-app-update";
import {
  hydrateAutoUpdatePreference,
  isAutoUpdateAllowed,
  useAutoUpdatePreferenceStore,
} from "@/modules/updates/auto-update-preference";
import { useAutomaticNativeAppUpdate } from "@/modules/updates/use-automatic-native-app-update";
import { NativeAppUpdateStatus } from "@/modules/updates/NativeAppUpdateStatus";
import { useIosNativeAppUpdate } from "@/modules/updates/use-ios-native-app-update";
import { useMobileOtaUpdate } from "@/modules/updates/use-mobile-ota-update";
import { i18n, initI18n } from "@/shared/i18n/i18n";
import { queryClient } from "@/shared/api/query-client";
import { installGlobalErrorLogging, reportApplicationLog } from "@/shared/logging/log-center-runtime";
import { useDeviceStore } from "@/store/device-store";
import { useAuthStore } from "@/store/auth-store";
import { NetworkRecoveryProvider } from "@/shared/network";
import { IosReviewBanner } from "@/modules/ios-review/IosReviewBanner";
import { hbLightTheme } from "@/shared/theme/theme";
import { CallHost } from "@/modules/chat/call-host";
import "@/modules/attendance/location-tracking";
import { useForegroundShiftLocationSample } from "@/modules/attendance/use-foreground-shift-location";
import { useLegacyLocationTrackingCleanup } from "@/modules/attendance/use-legacy-location-cleanup";

const MIN_SPLASH_VISIBLE_MS = 900;

SplashScreen.preventAutoHideAsync().catch(() => {
  // 启动画面可能已经被系统隐藏，忽略即可，避免启动流程被异常打断。
});

SplashScreen.setOptions({
  duration: 700,
  fade: true,
});

export default function RootLayout() {
  const [appReady, setAppReady] = useState(false);
  const [startupError, setStartupError] = useState<unknown>(null);
  const sessionKind = useAuthStore((state) => state.sessionKind);
  const iosReviewOfflineGuardActive = useAuthStore(
    (state) => state.iosReviewOfflineGuardActive
  );
  const hydrateIosReviewSession = useAuthStore(
    (state) => state.hydrateIosReviewSession
  );
  const isIosReviewSession = sessionKind === "iosReview";
  const sideEffectsEnabled =
    appReady && !startupError && !iosReviewOfflineGuardActive;
  const nativeAppBuildProfile =
    Constants.expoConfig?.extra?.nativeAppBuildProfile;
  const automaticUpdatesEnabled =
    sideEffectsEnabled &&
    shouldRunAutomaticAppUpdatesForProfile(
      nativeAppBuildProfile
    );
  // OTA 是唯一不等登录的更新通道：审核构建未登录时 sideEffectsEnabled 为假，下载闸门也还没接上登录状态，
  // 所以未登录的 iPhone 能当场下载并提示重启；其余副作用仍等登录，审核演示会话里 OTA 也会停止。
  const mobileOtaCheckEnabled = shouldRunMobileOtaCheck({
    appReady,
    startupFailed: Boolean(startupError),
    isIosReviewSession,
    profile: nativeAppBuildProfile,
  });
  const iosNativeUpdateEnabled =
    sideEffectsEnabled &&
    shouldEnableIosNativeUpdate({
      platform: Platform.OS,
      buildProfile: nativeAppBuildProfile,
      isDevelopment: __DEV__,
      reviewGuardActive: iosReviewOfflineGuardActive,
    });
  // 设置页「自动更新」开关：关闭只停可选更新的自动检查 / 下载 / 提醒，强制更新照常拦截；
  // 读盘完成前按「关」处理，启动就绪任务里会先读盘，所以实际不会误关已开启的用户。
  const autoUpdateAllowed = useAutoUpdatePreferenceStore(isAutoUpdateAllowed);
  const iosNativeUpdate = useIosNativeAppUpdate({
    enabled: iosNativeUpdateEnabled,
    autoUpdate: autoUpdateAllowed,
  });
  const pauseAutomaticOta = shouldPauseAutomaticOtaForIosNativeUpdate({
    enabled: iosNativeUpdateEnabled,
    initialized: iosNativeUpdate.initialized,
    state: iosNativeUpdate.decision?.state ?? null,
    optionalPromptActive: iosNativeUpdate.optionalPromptActive,
  });

  // 可选更新（安装包 / OTA）等登录完成并空闲后再下载：把后台下载闸门接到登录状态上，
  // 必须先于下面各更新通道的检查注册。强制更新不受闸门影响。
  useEffect(() => {
    if (!sideEffectsEnabled) {
      return;
    }
    backgroundDownloadGate.bind(useAuthStore.getState().isAuthenticated);
    const unsubscribe = useAuthStore.subscribe((current, previous) => {
      if (current.isAuthenticated !== previous.isAuthenticated) {
        backgroundDownloadGate.setAuthenticated(current.isAuthenticated);
      }
    });
    return () => {
      unsubscribe();
      backgroundDownloadGate.unbind();
    };
  }, [sideEffectsEnabled]);

  // 蓝牙链路诊断必须先于自动重连安装，挂载后第一次状态同步的事件才不会漏记。
  useEffect(() => {
    if (!sideEffectsEnabled) {
      return;
    }
    return installPrinterLinkDiagnostics();
  }, [sideEffectsEnabled]);
  usePrinterAutoConnect({ enabled: sideEffectsEnabled });
  // BLE 扫码枪：保存过才自动连接；与打印机同一开关，iOS 审核态不扫描不连接。
  useBleScannerAutoStart({ enabled: sideEffectsEnabled });
  // 班中后台定位已取消：启动就绪与每次回前台时，收掉旧版本留下的后台定位任务与本地残留（没有就什么都不做）。
  useLegacyLocationTrackingCleanup({ enabled: sideEffectsEnabled });
  // 班中（已上班、未下班）每次打开 App / 回到前台时，在前台取一次位置并上传（间隔 ≥10 分钟、不弹权限框、无后台定位）。
  useForegroundShiftLocationSample({ enabled: sideEffectsEnabled });
  // Android 原生包检查先注册 effect；共享互斥会让 APK 提示优先于 OTA optional。
  const nativeAppUpdate = useAutomaticNativeAppUpdate({
    enabled: automaticUpdatesEnabled,
    autoUpdate: autoUpdateAllowed,
  });
  const mobileOtaUpdate = useMobileOtaUpdate({
    enabled: mobileOtaCheckEnabled && !pauseAutomaticOta,
    autoUpdate: autoUpdateAllowed,
    beforeCheck: iosNativeUpdateEnabled
      ? async () => {
          const receipt = await iosNativeUpdate.recheck();
          // null 只表示检查被取消/失效；真实离线会携带 source=none 的 receipt 并按既定策略放行。
          return deriveIosNativeOtaBarrier(
            receipt,
            iosNativeUpdate.getCheckEpoch(),
          );
        }
      : undefined,
    getEpoch: iosNativeUpdateEnabled
      ? iosNativeUpdate.getCheckEpoch
      : undefined,
  });

  useEffect(() => {
    if (!sideEffectsEnabled) {
      return;
    }
    return installGlobalErrorLogging();
  }, [sideEffectsEnabled]);

  useEffect(() => {
    let mounted = true;

    async function prepareApp() {
      const prepareReviewAwareDeviceState = async () => {
        // 关键位置：先恢复审核 marker，避免读取并恢复普通设备绑定会话。
        await hydrateIosReviewSession();
        await useDeviceStore.getState().hydrate();
      };

      // 等待语言与设备缓存完成，避免启动页过早消失后露出空白过渡。
      const result = await waitForStartupReadiness(
        [
          initI18n(),
          prepareReviewAwareDeviceState(),
          // 自动更新开关读盘：先于更新通道启动，避免已关闭的用户在冷启动被默认值触发可选更新。
          hydrateAutoUpdatePreference(),
        ],
        MIN_SPLASH_VISIBLE_MS,
      );

      if (!mounted) {
        return;
      }

      if (result.ok) {
        setAppReady(true);
      } else {
        console.warn("[startup] prepare app before splash hide failed", result.error);
        const startupError = result.error instanceof Error ? result.error : new Error(String(result.error));
        reportApplicationLog({
          level: "Critical",
          message: "移动端启动准备失败",
          sourceType: "app.startup",
          exceptionType: startupError.name,
          exceptionMessage: startupError.message,
          stackTrace: startupError.stack,
        });
        setStartupError(result.error);
      }
    }

    void prepareApp();

    return () => {
      mounted = false;
    };
  }, [hydrateIosReviewSession]);

  useEffect(() => {
    if (!appReady && !startupError) {
      return;
    }

    const frame = requestAnimationFrame(() => {
      void SplashScreen.hideAsync();
    });

    return () => {
      cancelAnimationFrame(frame);
    };
  }, [appReady, startupError]);

  if (startupError) {
    return (
      <View style={styles.splashFallback}>
        <StatusBar style="dark" />
        <Image
          source={require("../assets/splash-logo.png")}
          style={styles.splashLogo}
          resizeMode="contain"
        />
        {/* 启动失败时 i18n 可能尚未初始化，固定显示中英双语 */}
        <Text style={styles.startupErrorText}>{"启动失败，请重新打开应用\nThe app couldn't start. Please close and reopen it."}</Text>
      </View>
    );
  }

  if (!appReady) {
    return (
      <View style={styles.splashFallback}>
        <StatusBar style="dark" />
        <Image
          source={require("../assets/splash-logo.png")}
          style={styles.splashLogo}
          resizeMode="contain"
        />
      </View>
    );
  }

  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <PaperProvider theme={hbLightTheme}>
            {/* 浅色业务页面统一使用深色系统图标，避免白底白字看不清。 */}
            <StatusBar style="dark" />
            {/* 网络恢复补传：启动就绪且非 iOS 审核态时启用。
                离线期间的请求入队后，由 App 前台切换与指数退避自动补传。 */}
            <NetworkRecoveryProvider enabled={sideEffectsEnabled}>
              <IosNativeUpdateBoundary
                enabled={iosNativeUpdateEnabled}
                initialized={iosNativeUpdate.initialized}
                checking={iosNativeUpdate.checking}
                decision={iosNativeUpdate.decision}
                onOpenRequiredUpdate={iosNativeUpdate.openRequiredUpdate}
                onRetryRequiredUpdate={() => {
                  void iosNativeUpdate.recheck();
                }}
              >
                {/* 安卓原生强制更新优先于 OTA：旧原生包无法承接后续 OTA，拦截页包住 OTA 层与全部路由。 */}
                <AndroidNativeUpdateBoundary
                  enabled={automaticUpdatesEnabled}
                  decision={nativeAppUpdate.requiredDecision}
                  phase={nativeAppUpdate.phase}
                  progress={nativeAppUpdate.progress}
                  readyToInstall={nativeAppUpdate.readyToInstall}
                  onInstall={nativeAppUpdate.installRequired}
                  onRetry={nativeAppUpdate.retry}
                >
                <MobileOtaUpdateBoundary onManualCheck={mobileOtaUpdate.checkManually}>
                  <View style={styles.appContent}>
                    <NativeAppUpdateStatus
                      phase={nativeAppUpdate.phase}
                      progress={nativeAppUpdate.progress}
                      onRetry={nativeAppUpdate.retry}
                      onDismiss={nativeAppUpdate.dismiss}
                    />
                    <Stack screenOptions={{ headerShown: false }}>
                      <Stack.Screen name="index" />
                      <Stack.Screen name="(auth)" />
                      <Stack.Screen name="(shell)" />
                    </Stack>
                    {isIosReviewSession ? <IosReviewBanner /> : null}
                    <BleScannerNoticeHost />
                  </View>
                </MobileOtaUpdateBoundary>
                </AndroidNativeUpdateBoundary>
              </IosNativeUpdateBoundary>
            </NetworkRecoveryProvider>
          </PaperProvider>
          {/* 通话页盖在所有页面、更新拦截页上面；没登录时（锁屏接听、App 刚启动）也要能显示。 */}
          <CallHost />
        </I18nextProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  appContent: {
    flex: 1,
  },
  splashFallback: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#F8FBFF",
  },
  splashLogo: {
    width: 210,
    height: 210,
  },
  startupErrorText: {
    marginTop: 16,
    color: "#334155",
    fontSize: 15,
    lineHeight: 22,
    textAlign: "center",
  },
});
