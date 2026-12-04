import { Redirect, type Href, useRouter } from "expo-router";
import { useEffect, useState } from "react";

import { reportSwallowedError } from "@/core/logging/swallowed-error-log";
import { usePosRuntime } from "@/core/runtime/pos-runtime-context";
import {
  isActiveCashierBoundToDevice,
  resolveProtectedSalesRouteGate,
  type ActiveCashierSummary,
  useCashierLoginStore,
} from "@/features/cashier-login";
import {
  hasRemoteHistoryViewPermission,
  RemoteHistoryScreen,
  RemoteHistoryUnavailableScreen,
  resolveRemoteHistoryPresenterFactory,
  type RemoteHistoryPresenter,
} from "@/features/remote-history";
import { useRouteBleScan } from "@/ui/scanner/scanner-route-bridge";
import { PosRouteLoadingScreen } from "@/ui/screens/pos-route-loading-screen";
import { usePosShellStore } from "@/ui/shell/pos-shell-store";
import { usePosThemeVersion } from "@/ui/theme";

type RemoteHistoryBinding = Readonly<{
  services: object;
  cashier: ActiveCashierSummary;
  presenter: RemoteHistoryPresenter;
}>;

/**
 * 远程历史在调用 API 前再次复核已认证设备；可信门店和终端只能来自设备记录。
 */
export default function RemoteHistoryRoute() {
  usePosThemeVersion();
  const router = useRouter();
  const runtime = usePosRuntime();
  const activeCashier = useCashierLoginStore((state) => state.activeCashier);
  const clearActiveCashier = useCashierLoginStore(
    (state) => state.clearActiveCashier,
  );
  const gate = resolveProtectedSalesRouteGate(runtime.state, activeCashier);
  const authorized =
    activeCashier !== null &&
    hasRemoteHistoryViewPermission(activeCashier.permissions);
  // 网络信号来源：connectivity 由 NetworkStatusBridge 后端探测驱动，后端恢复后
  // 自动翻转为 online；变化时下方 effect 就地调用 presenter.setOnline() 翻转
  // 在线状态（不重建 presenter、不丢已加载列表），远程历史查询自动恢复可用。
  const connectivity = usePosShellStore(
    (state) => state.connectivity,
  );
  const online =
    connectivity === "online" || connectivity === "checking";
  const canOpenReturns =
    activeCashier?.permissions.includes(
      "Permissions.PosTerminal.Returns.View",
    ) === true && runtime.services?.returns.status === "available";
  const [binding, setBinding] = useState<RemoteHistoryBinding | null>(null);
  const [integrationUnavailable, setIntegrationUnavailable] = useState(false);
  const presenter =
    binding?.services === runtime.services &&
    binding.cashier === activeCashier
      ? binding.presenter
      : null;
  // BLE 扫码枪：扫小票短码 / 订单号条码，直接填入关键字并筛选；键盘模式扫码枪仍直接打进输入框。
  const [scannedKeyword, setScannedKeyword] = useState<Readonly<{
    id: number;
    value: string;
  }> | null>(null);
  useRouteBleScan({
    path: "/remote-history",
    enabled: presenter !== null,
    onScan: (value) =>
      setScannedKeyword((previous) => ({ id: (previous?.id ?? 0) + 1, value })),
  });

  useEffect(() => {
    if (
      gate !== "check-device-identity" ||
      !activeCashier ||
      !runtime.services ||
      !authorized
    ) {
      setBinding(null);
      setIntegrationUnavailable(false);
      return undefined;
    }

    let cancelled = false;
    let createdPresenter: RemoteHistoryPresenter | null = null;
    const services = runtime.services;
    const cashier = activeCashier;
    setBinding(null);
    setIntegrationUnavailable(false);
    void services.deviceSession
      .getDeviceIdentity()
      .then((identity) => {
        if (cancelled) return;
        if (!identity || !isActiveCashierBoundToDevice(cashier, identity)) {
          clearActiveCashier();
          return;
        }
        const factory = resolveRemoteHistoryPresenterFactory(services);
        if (!factory) {
          setIntegrationUnavailable(true);
          return;
        }
        try {
          createdPresenter = factory.createPresenter({
            online,
          });
        } catch (error) {
          // 中文注释：页面组合失败只显示「不可用」，原始异常写中心日志。
          reportSwallowedError({ area: "remote-history", action: "create-presenter", error });
          // Feature 组合失败不等同设备认证失败；保留会话并显示受控不可用。
          setIntegrationUnavailable(true);
          return;
        }
        if (cancelled) {
          createdPresenter.destroy();
          createdPresenter = null;
          return;
        }
        setBinding({ services, cashier, presenter: createdPresenter });
      })
      .catch((error: unknown) => {
        // 中文注释：读设备身份 / 绑定页面失败会登出收银员，原始异常写中心日志。
        reportSwallowedError({ area: "remote-history", action: "bind-page", error });
        if (!cancelled) clearActiveCashier();
      });

    return () => {
      cancelled = true;
      createdPresenter?.destroy();
      createdPresenter = null;
    };
  }, [
    activeCashier,
    authorized,
    clearActiveCashier,
    gate,
    runtime.services,
  ]);

  // 网络恢复后就地翻转 presenter 在线状态（不重建，保留已加载列表）。
  useEffect(() => {
    if (!presenter) return;
    presenter.setOnline(
      connectivity === "online" || connectivity === "checking",
    );
  }, [connectivity, presenter]);

  if (gate === "redirect-index") {
    return <Redirect href={"/" as Href} />;
  }
  if (gate === "redirect-login") {
    return <Redirect href={"/login" as Href} />;
  }
  if (!authorized) {
    return <Redirect href={"/sales" as Href} />;
  }
  if (integrationUnavailable) {
    return (
      <RemoteHistoryUnavailableScreen
        onBack={() => router.dismissTo("/sales" as Href)}
      />
    );
  }
  if (!presenter) {
    return <PosRouteLoadingScreen active="remote-history" />;
  }

  return (
    <RemoteHistoryScreen
      scannedKeyword={scannedKeyword}
      onBack={() => router.dismissTo("/sales" as Href)}
      {...(canOpenReturns
        ? {
            onRefund: (orderGuid: string) =>
              router.push({
                pathname: "/returns",
                params: { orderRef: orderGuid },
              } as Href),
          }
        : {})}
      presenter={presenter}
    />
  );
}
