import { Redirect, type Href, useRouter } from "expo-router";
import { useEffect, useState } from "react";

import { reportSwallowedError } from "@/core/logging/swallowed-error-log";
import { usePosRuntime } from "@/core/runtime/pos-runtime-context";
import {
  AttendanceAuditScreen,
  AttendanceAuditUnavailableScreen,
  resolveAttendanceAuditRuntimeFactory,
  type AttendanceAuditPresenter,
} from "@/features/attendance-audit";
import {
  isActiveCashierBoundToDevice,
  resolveProtectedSalesRouteGate,
  useCashierLoginStore,
} from "@/features/cashier-login";
import { PosRouteLoadingScreen } from "@/ui/screens/pos-route-loading-screen";
import { usePosShellStore } from "@/ui/shell/pos-shell-store";
import { usePosThemeVersion } from "@/ui/theme";

type AttendanceAuditBinding = Readonly<{
  cashier: object;
  presenter: AttendanceAuditPresenter;
  services: object;
}>;

/**
 * 考勤与审计复用销售路由的设备/收银员 lease。Audit.View 只控制审计区，
 * 不阻止 WPF 等价的考勤 QR；可信身份和权限只能由零参数组合根注入。
 */
export default function AttendanceAuditRoute() {
  usePosThemeVersion();
  const router = useRouter();
  const runtime = usePosRuntime();
  const activeCashier = useCashierLoginStore(
    (state) => state.activeCashier,
  );
  const clearActiveCashier = useCashierLoginStore(
    (state) => state.clearActiveCashier,
  );
  const gate = resolveProtectedSalesRouteGate(
    runtime.state,
    activeCashier,
  );
  const factory = runtime.services
    ? resolveAttendanceAuditRuntimeFactory(runtime.services)
    : null;
  const [binding, setBinding] =
    useState<AttendanceAuditBinding | null>(null);
  const [runtimeUnavailable, setRuntimeUnavailable] = useState(false);
  const presenter =
    binding?.services === runtime.services &&
    binding.cashier === activeCashier
      ? binding.presenter
      : null;

  useEffect(() => {
    if (
      gate !== "check-device-identity" ||
      !activeCashier ||
      !runtime.services
    ) {
      setBinding(null);
      setRuntimeUnavailable(false);
      return undefined;
    }

    let cancelled = false;
    let createdPresenter: AttendanceAuditPresenter | null = null;
    const cashier = activeCashier;
    const services = runtime.services;
    setBinding(null);
    setRuntimeUnavailable(false);
    void services.deviceSession
      .getDeviceIdentity()
      .then((identity) => {
        if (cancelled) return;
        if (
          !identity ||
          !isActiveCashierBoundToDevice(cashier, identity)
        ) {
          clearActiveCashier();
          return;
        }
        if (!factory) {
          setRuntimeUnavailable(true);
          return;
        }
        try {
          createdPresenter = factory.createPresenter();
        } catch (error) {
          // 中文注释：页面组合失败只显示「不可用」，原始异常写中心日志。
          reportSwallowedError({ area: "attendance", action: "create-presenter", error });
          setRuntimeUnavailable(true);
          return;
        }
        if (cancelled) {
          createdPresenter.destroy();
          createdPresenter = null;
          return;
        }
        setBinding({ cashier, presenter: createdPresenter, services });
      })
      .catch((error: unknown) => {
        // 中文注释：读设备身份 / 绑定页面失败会登出收银员，原始异常写中心日志。
        reportSwallowedError({ area: "attendance", action: "bind-page", error });
        if (!cancelled) clearActiveCashier();
      });

    return () => {
      cancelled = true;
      createdPresenter?.destroy();
      createdPresenter = null;
    };
  }, [
    activeCashier,
    clearActiveCashier,
    factory,
    gate,
    runtime.services,
  ]);

  // 网络信号来源：connectivity 由 NetworkStatusBridge 后端探测驱动，
  // 后端恢复后自动翻转为 online；runtime.state.backend 启动后不更新。
  const connectivity = usePosShellStore(
    (state) => state.connectivity,
  );

  useEffect(() => {
    if (!presenter) return;
    // checking 视为在线（未知时乐观）；考勤审计上传由后台调度器消费此门禁，
    // 恢复后自动继续上传，无需手动重试。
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
  if (runtimeUnavailable) {
    return (
      <AttendanceAuditUnavailableScreen
        onBack={() => router.dismissTo("/sales" as Href)}
      />
    );
  }
  if (!presenter) {
    return <PosRouteLoadingScreen active="attendance-audit" />;
  }

  return (
    <AttendanceAuditScreen
      onBack={() => router.dismissTo("/sales" as Href)}
      presenter={presenter}
    />
  );
}
