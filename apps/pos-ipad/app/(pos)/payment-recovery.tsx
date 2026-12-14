import { Redirect, type Href, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";

import { PaymentRecoveryCenterAdapter, projectPaymentRecoveryRecord } from "@/core/runtime/payment-recovery-center-adapter";
import { usePosRuntime } from "@/core/runtime/pos-runtime-context";
import {
  isActiveCashierBoundToDevice,
  resolveProtectedSalesRouteGate,
  useCashierLoginStore,
} from "@/features/cashier-login";
import { resolveInstallmentsRuntimeFactory } from "@/features/installments";
import { paymentRecoveryText, resolvePaymentRecoveryLocale } from "@/features/payment-recovery/payment-recovery-copy";
import { PaymentRecoveryScreen } from "@/features/payment-recovery/payment-recovery-screen";
import { observeRecoveryOperations, reportRecoveryError } from "@/features/payment-recovery/recovery-error-report";
import {
  toPaymentRecoveryCenterLogDraft,
  type PaymentRecoveryCenterDiagnosticReason,
} from "@/features/payments/diagnostics/payment-diagnostics";
import { PAYMENT_PERMISSION } from "@/features/payments/runtime/payment-checkout-runtime";
import { PosPressable } from "@/ui/controls/pos-pressable";
import { PosRouteLoadingScreen } from "@/ui/screens/pos-route-loading-screen";
import { PosScreenFrame } from "@/ui/shell/pos-screen-frame";
import { usePosThemeVersion } from "@/ui/theme";

/** 每次进入重新核实设备与收银员，恢复操作只通过受保护的生产业务接口。 */
export default function PaymentRecoveryRoute() {
  usePosThemeVersion();
  const { push, dismissTo } = useRouter();
  const runtime = usePosRuntime();
  const { i18n } = useTranslation();
  const locale = resolvePaymentRecoveryLocale(i18n.resolvedLanguage ?? i18n.language);
  const cashier = useCashierLoginStore((s) => s.activeCashier);
  const clearCashier = useCashierLoginStore((s) => s.clearActiveCashier);
  const gate = resolveProtectedSalesRouteGate(runtime.state, cashier);
  const authorized = cashier?.permissions.includes(PAYMENT_PERMISSION.view) === true;
  const [binding, setBinding] = useState<{ services: object; cashier: object; adapter: PaymentRecoveryCenterAdapter } | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const adapter = binding?.services === runtime.services && binding.cashier === cashier ? binding.adapter : null;
  // 「退货」分组的只读列表服务：按 returns 服务实例记忆，保证引用稳定（面板按它重新读取）。
  const returnsService = runtime.services?.returns;
  const unfinishedReturnsService = useMemo(() => {
    if (returnsService?.status !== "available") return null;
    const list = returnsService.listUnfinishedForRecoveryCenter;
    return list ? { list: () => list() } : null;
  }, [returnsService]);
  // 「迟到的刷卡结果」分组：按恢复中心服务实例记忆，保证引用稳定（面板按它重新读取）。
  const recoveryOperations = runtime.services?.payments.recoveryCenter;
  const lateApprovalsService = useMemo(
    () =>
      recoveryOperations
        ? {
            list: () => recoveryOperations.listLateApprovals(),
            acknowledge: (input: Readonly<{ attemptId: string; note: string }>) =>
              recoveryOperations.acknowledgeLateApproval(input),
          }
        : null,
    [recoveryOperations],
  );
  const applicationLog = runtime.services?.applicationLog ?? null;
  // 诊断旁路：恢复中心打不开或把人送走时记下原因；日志失败绝不影响页面。
  const recordCenterDiagnostic = useCallback(
    (reason: PaymentRecoveryCenterDiagnosticReason, error?: unknown) => {
      try { applicationLog?.record(toPaymentRecoveryCenterLogDraft(reason, error)); } catch { /* 只丢这条诊断 */ }
    },
    [applicationLog],
  );
  // 送去销售页会因仍有待恢复付款被送回付款页，门店看起来就是「点了没反应」，所以每种离开原因都要留证。
  const leaveReason: PaymentRecoveryCenterDiagnosticReason | null =
    gate === "redirect-index" ? "runtime-not-ready"
      : gate === "redirect-login" ? "no-active-cashier"
        : !authorized ? "missing-payment-view-permission"
          : unavailable ? "recovery-center-unavailable"
            : null;
  useEffect(() => {
    if (leaveReason) recordCenterDiagnostic(leaveReason);
  }, [leaveReason, recordCenterDiagnostic]);

  useEffect(() => {
    if (gate !== "check-device-identity" || !authorized || !cashier || !runtime.services) return;
    let active = true;
    let created: PaymentRecoveryCenterAdapter | null = null;
    const services = runtime.services;
    setUnavailable(false);
    void services.deviceSession.getDeviceIdentity().then((identity) => {
      if (!active) return;
      if (!identity || !isActiveCashierBoundToDevice(cashier, identity)) {
        recordCenterDiagnostic("cashier-not-bound-to-device");
        clearCashier();
        return;
      }
      const operations = services.payments.recoveryCenter;
      if (!operations) { setUnavailable(true); return; }
      // 首次进入即耐久移交当前异常；刷新只读取，避免把正在恢复的原单再次移交。
      let initialPark: Promise<void> | null = null;
      let initialParkComplete = false;
      const ensureInitialPark = async () => {
        if (initialParkComplete) return;
        initialPark ??= operations.parkCurrent();
        try { await initialPark; initialParkComplete = true; }
        catch (error) {
          initialPark = null;
          recordCenterDiagnostic("initial-park-failed", error);
          throw error;
        }
      };
      // 诊断旁路：共享适配器会把接口异常吞成固定错误码，这里在它吞掉之前先写中心日志，再原样抛出。
      created = new PaymentRecoveryCenterAdapter(observeRecoveryOperations({
        ...operations,
        parkCurrent: () => initialParkComplete ? operations.parkCurrent() : ensureInitialPark(),
        recoverOriginalPayment: async (recordId) => {
          const result = await operations.recoverOriginalPayment(recordId);
          if (active && result !== "completed") push("/payment" as Href);
        },
        list: async () => {
          await ensureInitialPark();
          return (await operations.list()).map(projectPaymentRecoveryRecord);
        },
      }));
      setBinding({ services, cashier, adapter: created });

    }).catch((error: unknown) => {
      if (!active) return;
      recordCenterDiagnostic("device-identity-failed", error);
      setUnavailable(true);
    });
    return () => { active = false; created?.destroy(); };
  }, [gate, authorized, cashier, clearCashier, runtime.services, push, recordCenterDiagnostic]);

  if (gate === "redirect-index") return <Redirect href={"/" as Href} />;
  if (gate === "redirect-login") return <Redirect href={"/login" as Href} />;
  if (!authorized) return <Redirect href={"/sales" as Href} />;
  // 走 PosScreenFrame：在常驻外壳里登记左侧栏（高亮「恢复中心」），不可用时侧栏 / 顶栏也不消失。
  if (unavailable) return (
    <PosScreenFrame active="payment-recovery" testID="payment-recovery-unavailable">
      <View style={{ flex: 1, padding: 24, justifyContent: "center", gap: 20 }}>
        <Text>{paymentRecoveryText(locale, "state.unavailable")}</Text>
        <PosPressable onPress={() => dismissTo("/sales" as Href)} accessibilityRole="button" accessibilityLabel={paymentRecoveryText(locale, "action.backShort")} style={{ padding: 20 }}>
          <Text>{paymentRecoveryText(locale, "action.backShort")}</Text>
        </PosPressable>
      </View>
    </PosScreenFrame>
  );
  if (!adapter) return <PosRouteLoadingScreen active="payment-recovery" />;
  // 「分期」分组：被移交的分期动作。恢复 = 取回本机阻断位后进入付款页的既有恢复流程（不绕过任何守卫）。
  const parkedService = resolveInstallmentsRuntimeFactory(runtime.services ?? {})?.parkedRecovery ?? null;
  // 「退货」分组：本机未结退货。只读列表 + 深链 /returns（退货页按 hydration 恢复，恢复 / 结案仍在那里完成）。
  return <PaymentRecoveryScreen
    {...(parkedService ? { parkedInstallments: { service: parkedService, onRecovered: () => push("/payment" as Href) } } : {})}
    {...(unfinishedReturnsService
      ? { unfinishedReturns: { service: unfinishedReturnsService, onOpen: () => push("/returns" as Href) } }
      : {})}
    {...(lateApprovalsService ? { lateApprovals: lateApprovalsService } : {})}
    service={adapter}
    onBack={async () => {
      // 只有耐久保存并释放原购物车成功后才离开；失败时保留当前页供核对。
      try { await adapter.startNextSale(); dismissTo("/sales" as Href); } catch (error) {
        /* adapter 提供本地化错误状态。 */
        // 「返回销售」失败收银员会卡在恢复中心：记下原始异常（接口包装已报过的同一异常不会重复记）。
        reportRecoveryError({ action: "start-next-sale", errorCode: adapter.getState().errorCode, error, level: "Error" });
      }
    }}
  />;
}
