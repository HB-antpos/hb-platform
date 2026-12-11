import { router, type Href, useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Keyboard, Platform } from "react-native";

import { reportSwallowedError } from "@/core/logging/swallowed-error-log";
import type { RoutedScanEvent } from "@/core/peripherals/scanner";
import type { ExpoPosUpdateIdentity } from "@/core/runtime/expo-pos-runtime";
import {
  type NativeAppVersion,
  otaVersionLabel,
  UNKNOWN_NATIVE_APP_VERSION,
} from "@/core/runtime/native-app-version";
import { usePosRuntime } from "@/core/runtime/pos-runtime-context";
import {
  resolveAttendanceAuditRuntimeFactory,
  type AttendanceQrDisplaySource,
} from "@/features/attendance-audit/attendance-audit-runtime";
import {
  buildCashierLoginDiagnostic,
  type CashierLoginDiagnostic,
  type CashierLoginVersionInfo,
  CashierLoginController,
  CashierLoginScreen,
  isCashierLoginRuntimeReady,
  toCashierLoginLogDraft,
  useCashierLoginStore,
} from "@/features/cashier-login";
import {
  remoteAssistNeedsAttention,
  RemoteAssistLoginDialog,
} from "@/features/remote-assist/remote-assist-login-dialog";
import { resolveRemoteAssistService } from "@/features/remote-assist/remote-assist-runtime";
import { useRemoteAssistSetup } from "@/features/remote-assist/use-remote-assist-setup";
import { BleScannerLoginPanel } from "@/features/settings/ble-scanner-settings";
import { toggleAppLanguage } from "@/i18n";
import {
  RouteHidScannerCapture,
  useRouteBleScan,
} from "@/ui/scanner/scanner-route-bridge";
import { usePosThemeVersion } from "@/ui/theme";

export default function LoginRoute() {
  usePosThemeVersion();
  const runtime = usePosRuntime();
  const versionInfo = toCashierLoginVersionInfo(
    runtime.services?.updateIdentity,
    runtime.services?.nativeAppVersion,
  );
  const { i18n } = useTranslation();
  const locale = (i18n.resolvedLanguage ?? i18n.language).toLowerCase().startsWith("zh")
    ? "zh"
    : "en";
  const scanInFlight = useRef(false);
  // 可见条码框会 autoFocus，首帧先禁用隐藏输入，避免两者竞争焦点。
  const [manualInputActive, setManualInputActive] = useState(true);
  // 蓝牙扫码枪面板：原生包不带 BLE 服务（旧包）时没有入口。
  const bleScanner = runtime.services?.scanner?.ble ?? null;
  const [bleScannerOpen, setBleScannerOpen] = useState(false);
  // 登录屏的相机扫码用同一个扫码路由器：疑似设备开通码在路由器里就被拦下，不会当员工条码提交。
  const cameraScanner = runtime.services?.scanner?.router ?? null;
  const hidRestoreTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);
  const clearHidRestoreTimer = useCallback(() => {
    if (hidRestoreTimer.current === null) return;
    clearTimeout(hidRestoreTimer.current);
    hidRestoreTimer.current = null;
  }, []);
  const handleManualInputFocusChange = useCallback(
    (focused: boolean) => {
      clearHidRestoreTimer();
      if (!mountedRef.current) return;
      if (focused) {
        setManualInputActive(true);
        return;
      }
      // blur → focus 交接期间继续暂停隐藏输入，下一轮仍未聚焦才恢复 HID。
      hidRestoreTimer.current = setTimeout(() => {
        hidRestoreTimer.current = null;
        if (mountedRef.current) setManualInputActive(false);
      }, 0);
    },
    [clearHidRestoreTimer],
  );
  const applicationLog = runtime.services?.applicationLog ?? null;
  // 扫码登录诊断写进中心日志（Warning，脱敏，不含条码内容），用于排查「条码无效」类登录失败。
  const recordLoginDiagnostic = useCallback(
    (diagnostic: CashierLoginDiagnostic) => {
      applicationLog?.record(toCashierLoginLogDraft(diagnostic));
    },
    [applicationLog],
  );
  // 只在内存里留上一枪的值做截断 / 拼接比对，离开登录页即丢弃，不落盘、不上传。
  const previousScannerBarcode = useRef<string | null>(null);
  const signInFromScanner = useCallback(
    async (barcode: string, trigger: "hid-capture" | "ble") => {
      if (scanInFlight.current) return;
      scanInFlight.current = true;
      const previousSubmitted = previousScannerBarcode.current;
      previousScannerBarcode.current = barcode.trim();
      try {
        // 与手动登录共用公开 controller，扫描结果不会绕过终端状态与权限校验。
        await new CashierLoginController(useCashierLoginStore.getState()).login(
          barcode,
          runtime,
        );
        router.replace("/sales" as Href);
      } catch (error: unknown) {
        // 登录页面保留原状供收银员手动重试；不向路由层暴露认证失败详情，只写脱敏诊断。
        recordLoginDiagnostic(
          buildCashierLoginDiagnostic({
            outcome: "rejected",
            trigger,
            submitted: barcode,
            previousSubmitted,
            error,
            trace: null,
          }),
        );
      } finally {
        scanInFlight.current = false;
      }
    },
    [recordLoginDiagnostic, runtime],
  );
  // 键盘模式（HID）的枪往聚焦的输入框打字，不需要租约；但 BLE 数据模式的码只投递给持有场景租约的页面。
  // 可见条码框默认 autoFocus，隐藏输入（RouteHidScannerCapture）因此大多数时间是关的，
  // 租约也随之释放，BLE 的码会被路由器丢弃（"no screen is accepting scans"）。
  // 所以登录页单独、始终持有 cashier-login 租约（只有蓝牙面板打开时让出），只收 BLE 来源的码。
  useRouteBleScan({
    context: "cashier-login",
    enabled: !bleScannerOpen,
    onScan: (value) => {
      void signInFromScanner(value, "ble");
    },
    path: "/login",
  });
  // 隐藏输入收到的 BLE 码交给上面的订阅处理、相机码由登录屏自己提交，避免同一个码触发两次登录。
  const handleHidScan = useCallback(
    (value: string, source?: RoutedScanEvent["source"]) => {
      if (source === "ble" || source === "camera") return;
      return signInFromScanner(value, "hid-capture");
    },
    [signInFromScanner],
  );
  const handleOpenBleScanner = useCallback(() => {
    // 先收起软键盘，避免盖住面板；面板打开期间扫码交给面板自己的测试 / 配对流程。
    Keyboard.dismiss();
    setBleScannerOpen(true);
  }, []);
  const handleCloseBleScanner = useCallback(() => setBleScannerOpen(false), []);

  // 远程协助：只在安卓平板、原生带远程协助模块时有入口（iPad 没有服务，旧安卓包 supported=false）。
  // 状态在登录页常驻读取，按钮上的黄点才能反映「还没配好」；登录页没有收银员票据，
  // 服务器接口会被拒，能读到多少就显示多少（见 describeRemoteAssistLogin）。
  const remoteAssistCandidate = runtime.services
    ? resolveRemoteAssistService(runtime.services)
    : null;
  const remoteAssistService =
    Platform.OS === "android" && remoteAssistCandidate?.supported === true
      ? remoteAssistCandidate
      : null;
  const remoteAssist = useRemoteAssistSetup({ service: remoteAssistService });
  const [remoteAssistOpen, setRemoteAssistOpen] = useState(false);
  const [remoteAssistDevice, setRemoteAssistDevice] = useState<
    Readonly<{ storeCode: string; deviceCode: string }> | null
  >(null);
  const deviceSession = runtime.services?.deviceSession ?? null;
  const { refresh: refreshRemoteAssist, stopWizard } = remoteAssist;
  const handleOpenRemoteAssist = useCallback(() => {
    // 与蓝牙面板一样先收起软键盘，免得盖住对话框；扫码仍照常可以登录。
    Keyboard.dismiss();
    setRemoteAssistOpen(true);
    // 登录页可能停了很久：打开时重读一次，对话框显示的是此刻的状态。
    void refreshRemoteAssist();
    // 远程号卡片下面写「门店 xxxx · 设备编号」，方便总部对号；读不到就不写。
    void deviceSession
      ?.getDeviceIdentity()
      .then((identity) => {
        if (mountedRef.current) setRemoteAssistDevice(identity);
      })
      .catch(() => undefined);
  }, [deviceSession, refreshRemoteAssist]);
  const handleCloseRemoteAssist = useCallback(() => {
    // 关掉就收起向导：免得店员回到前台时还在背后自动拉起下一个系统页面。
    stopWizard();
    setRemoteAssistOpen(false);
  }, [stopWizard]);
  const handleSwitchLanguage = useCallback(() => {
    void toggleAppLanguage();
  }, []);

  // 员工到店时 iPad 常停在登录页：设备级考勤码不依赖收银员会话，只在设备已授权时运行。
  // 只在登录页聚焦时存在：登录进入收银页、进入网络检测页时销毁，由收银页的考勤码接力，
  // 保证同一时刻只有一个控制器在用本机签名身份。
  const attendanceFactory = runtime.services
    ? resolveAttendanceAuditRuntimeFactory(runtime.services)
    : null;
  const deviceReady = isCashierLoginRuntimeReady(runtime);
  const [attendanceQr, setAttendanceQr] =
    useState<AttendanceQrDisplaySource | null>(null);
  useFocusEffect(
    useCallback(() => {
      if (!deviceReady || !attendanceFactory?.createDeviceQrController) {
        return undefined;
      }
      let source: AttendanceQrDisplaySource;
      try {
        source = attendanceFactory.createDeviceQrController();
      } catch (error) {
        reportSwallowedError({ area: "attendance", action: "create-device-qr-controller", error });
        // 创建失败：不显示考勤码，不影响收银员登录。
        return undefined;
      }
      source.start();
      setAttendanceQr(source);
      return () => {
        source.destroy();
        setAttendanceQr((current) => (current === source ? null : current));
      };
    }, [attendanceFactory, deviceReady]),
  );

  // 没有收银员登录时，客显只在本页（收银员登录页）在前台时播广告；
  // 离开本页（回首页入口、去网络检测）即停。登录成功后的播放由运行时接手，不受这里影响。
  const customerDisplay = runtime.services?.customerDisplay;
  useFocusEffect(
    useCallback(() => {
      if (!deviceReady || customerDisplay?.status !== "available") {
        return undefined;
      }
      customerDisplay.setCashierLoginScreenActive(true);
      return () => customerDisplay.setCashierLoginScreenActive(false);
    }, [customerDisplay, deviceReady]),
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearHidRestoreTimer();
    };
  }, [clearHidRestoreTimer]);

  return (
    <>
      <RouteHidScannerCapture
        context="cashier-login"
        enabled={!manualInputActive && !bleScannerOpen}
        onScan={handleHidScan}
        path="/login"
      />
      <CashierLoginScreen
        attendanceQr={attendanceQr}
        cameraScanner={cameraScanner}
        language={i18n.resolvedLanguage ?? i18n.language}
        onBackToEntry={() => router.dismissTo("/" as Href)}
        onLoginDiagnostic={recordLoginDiagnostic}
        onManualInputFocusChange={handleManualInputFocusChange}
        {...(bleScanner ? { onOpenBleScanner: handleOpenBleScanner } : {})}
        onOpenNetworkCheck={() => router.push("/network-check" as Href)}
        {...(remoteAssistService
          ? {
              onOpenRemoteAssist: handleOpenRemoteAssist,
              remoteAssistNeedsAttention: remoteAssistNeedsAttention(remoteAssist.plan),
              remoteAssistOpen,
            }
          : {})}
        onSwitchLanguage={handleSwitchLanguage}
        onSuccess={() => router.replace("/sales" as Href)}
        // 登录屏幕只得到受限 runtime facade；不从路由注入门店、设备或授权票据。
        runtime={runtime}
        versionInfo={versionInfo}
      />
      {bleScannerOpen && bleScanner ? (
        <BleScannerLoginPanel
          locale={locale}
          onClose={handleCloseBleScanner}
          router={runtime.services?.scanner?.router}
          service={bleScanner}
        />
      ) : null}
      {remoteAssistOpen && remoteAssistService ? (
        <RemoteAssistLoginDialog
          deviceCode={remoteAssistDevice?.deviceCode ?? null}
          locale={locale}
          onClose={handleCloseRemoteAssist}
          setup={remoteAssist}
          storeCode={remoteAssistDevice?.storeCode ?? null}
        />
      ) : null}
    </>
  );
}

function toCashierLoginVersionInfo(
  identity: ExpoPosUpdateIdentity | null | undefined,
  nativeVersion: NativeAppVersion | null | undefined,
): CashierLoginVersionInfo {
  const runtimeVersion = identity?.runtimeVersion.trim() || "unknown";
  return Object.freeze({
    ...(nativeVersion ?? UNKNOWN_NATIVE_APP_VERSION),
    runtimeVersion,
    otaVersion: otaVersionLabel(identity),
  });
}
