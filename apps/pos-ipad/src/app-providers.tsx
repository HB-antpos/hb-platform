import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PropsWithChildren } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StatusBar } from "react-native";
import { PaperProvider } from "react-native-paper";
import { SafeAreaProvider } from "react-native-safe-area-context";

import "@/i18n";
import {
  ApplicationLogErrorBoundary,
  installApplicationErrorObserver,
} from "@/core/logging/application-error-observer";
import {
  PosRuntimeProvider,
  usePosRuntime,
} from "@/core/runtime/pos-runtime-context";
import {
  AndroidApkUpdateBridge,
  AppUpdateGateBridge,
} from "@/features/app-updates";
import { BalloonBookingBridge } from "@/features/balloon-booking/balloon-booking-bridge";
import { CashierSessionInvalidationBridge } from "@/features/cashier-login";
import { OperationAuthorizationModal } from "@/features/operation-authorization/operation-authorization-modal";
import { setOpenItemTimingSink } from "@/features/sales/runtime/open-item-timing";
import { ScreenMessageBridge } from "@/features/screen-messages";
import { PosSoundProvider } from "@/ui/feedback/pos-sound-provider";
import {
  readStoredTheme,
  saveStoredTheme,
} from "@/ui/preferences/terminal-ui-preferences";
import { BleScanNoticeBridge } from "@/ui/shell/ble-scan-notice-bridge";
import { BleScannerStatusBridge } from "@/ui/shell/ble-scanner-status-bridge";
import { NetworkStatusBridge } from "@/ui/shell/network-status-bridge";
import { PeripheralStatusBridge } from "@/ui/shell/peripheral-status-bridge";
import { PosViewportFit } from "@/ui/shell/pos-viewport-fit";
import { PrinterStatusBridge } from "@/ui/shell/printer-status-bridge";
import { RuntimeStatusBridge } from "@/ui/shell/runtime-status-bridge";
import { RuntimeWorkBridge } from "@/ui/shell/runtime-work-bridge";
import { applyPosTheme, buildPosPaperTheme, type PosThemeId, usePosTheme, usePosThemeVersion } from "@/ui/theme";
import {
  PosThemeControllerContext,
  type PosThemeController,
} from "@/ui/theme-controller";

// 在任何页面渲染之前同步恢复上次选的主题，避免启动时先闪一下默认配色。
const storedThemeId = readStoredTheme();
if (storedThemeId) applyPosTheme(storedThemeId);

const persistentThemeController: PosThemeController = {
  selectTheme(themeId: PosThemeId) {
    applyPosTheme(themeId);
    void saveStoredTheme(themeId).catch(() => undefined);
  },
};

export function AppProviders({ children }: PropsWithChildren) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: 1,
            staleTime: 30_000,
          },
          mutations: {
            retry: false,
          },
        },
      }),
  );

  const activeTheme = usePosTheme();
  const paperTheme = useMemo(
    () => buildPosPaperTheme(activeTheme.id),
    [activeTheme.id],
  );

  return (
    <SafeAreaProvider>
      {/* 顶栏在所有主题下都是深色，系统状态栏文字固定用浅色。 */}
      <StatusBar barStyle="light-content" />
      <QueryClientProvider client={queryClient}>
        <PaperProvider theme={paperTheme}>
          <PosThemeControllerContext.Provider value={persistentThemeController}>
          <PosSoundProvider>
            <PosRuntimeProvider>
              <ApplicationErrorObservationBridge>
                <CashierSessionInvalidationBridge />
                <NetworkStatusBridge />
                <PeripheralStatusBridge />
                <PrinterStatusBridge />
                <BleScannerStatusBridge />
                <RuntimeStatusBridge />
                <RuntimeWorkBridge />
                <OperationAuthorizationModalBridge />
                {/* iPad 竖屏 / 小窗口时按横屏尺寸排版再整体缩小；页面和下面几个浮层都在画布里，缩放一致。 */}
                <PosViewportFit>
                {children}
                {/* 收银屏消息（总部 / 店长发来的常驻消息）：盖在所有页面之上，层级低于下面的更新提示与强制更新门。 */}
                <ScreenMessageBridge />
                {/* 气球充气预定到点提醒：和收银屏消息同一层，同一时间只显示一块。 */}
                <BalloonBookingBridge />
                {/* BLE 扫码枪扫到码但当前页面不收时的轻提示，浮在页面之上、不拦截触摸。 */}
                <BleScanNoticeBridge />
                {/* 安卓平板 APK 更新提示卡；iPad 与旧安卓包上不渲染。放在 OTA 门之前，强制 OTA 全屏门仍盖在最上层。 */}
                <AndroidApkUpdateBridge />
                <AppUpdateGateBridge />
                </PosViewportFit>
              </ApplicationErrorObservationBridge>
            </PosRuntimeProvider>
          </PosSoundProvider>
          </PosThemeControllerContext.Provider>
        </PaperProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}

function ApplicationErrorObservationBridge({ children }: PropsWithChildren) {
  usePosThemeVersion();
  const runtime = usePosRuntime();
  const applicationLogRef = useRef(runtime.services?.applicationLog ?? null);
  applicationLogRef.current = runtime.services?.applicationLog ?? null;

  useEffect(
    () => installApplicationErrorObserver(() => applicationLogRef.current),
    [],
  );

  // 「加入无码商品」分段计时 → 程序日志（诊断旁路，只含毫秒数与固定错误码，经中心日志上传）。
  useEffect(
    () =>
      setOpenItemTimingSink((report) => {
        applicationLogRef.current?.record({
          level: "Information",
          message: "iPad 手点加入无码商品耗时",
          category: "pos.open-item-timing",
          properties: { ...report },
        });
      }),
    [],
  );

  return (
    <ApplicationLogErrorBoundary applicationLog={applicationLogRef.current}>
      {children}
    </ApplicationLogErrorBoundary>
  );
}

function OperationAuthorizationModalBridge() {
  usePosThemeVersion();
  const runtime = usePosRuntime();
  const { i18n } = useTranslation();
  const authorization = runtime.services?.operationAuthorization;
  if (!authorization || authorization.status !== "available") return null;

  return (
    <OperationAuthorizationModal
      locale={i18n.resolvedLanguage ?? i18n.language}
      scanner={runtime.services?.scanner.router ?? null}
      service={authorization}
    />
  );
}
