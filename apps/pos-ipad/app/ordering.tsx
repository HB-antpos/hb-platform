import { Redirect, router, useNavigation, type Href } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { reportSwallowedError } from "@/core/logging/swallowed-error-log";
import { usePosRuntime } from "@/core/runtime/pos-runtime-context";
import {
  resolvePosEntryRoute,
  useCashierLoginStore,
} from "@/features/cashier-login";
import {
  isSalesShellMounted,
  OrderingWorkbenchScreen,
  resolveOrderingLeaveHref,
  signOutOrderingNative,
  useOrderingSessionStore,
  type OrderingSignOutReason,
} from "@/features/ordering";
import { useOrderingBleScanner } from "@/features/ordering/ordering-ble-scanner";
import { expoOrderingCrypto } from "@/features/ordering/ordering-crypto";
import type { OrderingWebBridge } from "@/features/ordering/ordering-web-bridge";
import { toggleAppLanguage } from "@/i18n";
import { useRouteBleScan } from "@/ui/scanner/scanner-route-bridge";
import { usePosThemeVersion } from "@/ui/theme";

/**
 * 订货工作台：仓库订货（hotbargain.vip/shop）+ 供应商订货助手。
 *
 * 中文注释：
 * - 没有订货登录就回订货登录页；收银员登录状态不影响这里，反过来也一样。
 * - 已注册设备：订货助手默认用本机绑定的分店（账号能访问时）。
 * - 蓝牙扫码枪：顶栏「扫码枪」或状态条「未配对」打开配对面板，打开期间本页让出扫码租约。
 * - 键盘模式扫码枪：按键进的是网页，由仓库订货网页里注入的识别脚本拼出整码，再经工作台按页签分发
 *   （见 ordering-shop-view.tsx）；供应商订货助手页签由插件脚本自己识别。
 * - 退出：先在网页窗口里作废网页会话（那份 Cookie 最新），网页不在时走原生兜底，再回首页。
 * - 去收银：不退出订货账号，直接去收银员登录页或收银页（已注册成收银机的设备才有这个按钮）。
 *   订货页也可能是从收银页「更多 › 订货」进来的：这时收银页还压在下面，去收银 / 退出都回到它。
 */
export default function OrderingRoute() {
  usePosThemeVersion();
  const runtime = usePosRuntime();
  const { i18n } = useTranslation();
  const user = useOrderingSessionStore((state) => state.user);
  const clearUser = useOrderingSessionStore((state) => state.signOut);
  const markActivity = useOrderingSessionStore((state) => state.touch);
  const activeCashier = useCashierLoginStore((state) => state.activeCashier);
  const navigation = useNavigation();
  const [deviceStoreCode, setDeviceStoreCode] = useState<string | null>(null);
  const scanHandlerRef = useRef<((barcode: string) => void) | null>(null);

  const deviceSession = runtime.services?.deviceSession ?? null;
  useEffect(() => {
    if (!deviceSession) return undefined;
    let cancelled = false;
    void deviceSession
      .getDeviceIdentity()
      .then((identity) => {
        if (!cancelled) setDeviceStoreCode(identity?.storeCode ?? null);
      })
      .catch((error: unknown) => {
        // 中文注释：读不到设备身份时订货助手不预选分店；原始异常写中心日志。
        reportSwallowedError({ area: "ordering", action: "read-device-identity", error });
      });
    return () => {
      cancelled = true;
    };
  }, [deviceSession]);

  const language = i18n.resolvedLanguage ?? i18n.language;
  const bleScanner = useOrderingBleScanner(language);
  useRouteBleScan({
    path: "/ordering",
    // 扫码枪面板打开时让出租约：面板里测试扫码的码不能再被送进网页搜索。
    enabled: user !== null && !bleScanner.open,
    onScan: (value) => scanHandlerRef.current?.(value),
  });
  const registerScanHandler = useCallback(
    (handler: ((barcode: string) => void) | null) => {
      scanHandlerRef.current = handler;
    },
    [],
  );

  // 收银入口现在通向哪：收银员登录页、收银页，或者没有收银可去（设备没注册成收银机）。
  const cashierRoute = resolvePosEntryRoute(runtime.state, activeCashier);
  // 路由栈在点按钮那一刻再读：收银页是否还压在下面决定回哪一页（见 ordering-leave.ts）。
  const leaveHref = useCallback(
    (intent: "cashier" | "sign-out") =>
      resolveOrderingLeaveHref({
        intent,
        salesShellMounted: isSalesShellMounted(navigation.getState()),
        cashierRoute,
      }),
    [cashierRoute, navigation],
  );

  const signOut = useCallback(
    async (_reason: OrderingSignOutReason, bridge: OrderingWebBridge) => {
      const loggedOut = await bridge.logout();
      if (!loggedOut) await signOutOrderingNative();
      router.dismissTo((leaveHref("sign-out") ?? "/") as Href);
      clearUser();
    },
    [clearUser, leaveHref],
  );

  // 去收银：目标页已在栈里就退回它；不在就用它顶替订货页（dismissTo 的两种情形），
  // 订货页都会被卸载、网页窗口关掉；订货账号留在内存里，由全局闲置守卫接着计时。
  const canGoCashier = leaveHref("cashier") !== null;
  const goCashier = useCallback(() => {
    const href = leaveHref("cashier");
    if (href) router.dismissTo(href as Href);
  }, [leaveHref]);

  if (!user) return <Redirect href={"/ordering-login" as Href} />;

  return (
    <>
      <OrderingWorkbenchScreen
        crypto={expoOrderingCrypto}
        deviceStoreCode={deviceStoreCode}
        language={language}
        onActivity={markActivity}
        {...(canGoCashier ? { onGoCashier: goCashier } : {})}
        {...(bleScanner.openPanel ? { onOpenBleScanner: bleScanner.openPanel } : {})}
        onSwitchLanguage={() => void toggleAppLanguage()}
        registerScanHandler={registerScanHandler}
        signOut={signOut}
        user={user}
      />
      {bleScanner.panel}
    </>
  );
}
