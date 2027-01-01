import * as Crypto from "expo-crypto";
import { Redirect, type Href, useFocusEffect, useRouter } from "expo-router";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import type { NewTransactionGate } from "@/core/contracts/app-updates";
import type { CameraScanMode } from "@/core/contracts/scanner";
import { reportAutoPark } from "@/core/logging/auto-park-log";
import { reportSwallowedError } from "@/core/logging/swallowed-error-log";
import { businessStartupClock } from "@/core/performance/business-startup-clock";
import { foregroundActivityPacer } from "@/core/performance/foreground-activity-pacer";
import {
  formatAppVersionLabel,
  otaVersionLabel,
  UNKNOWN_NATIVE_APP_VERSION,
} from "@/core/runtime/native-app-version";
import {
  autoParkInterruptedRecovery,
  autoParkReasonOf,
  type AutoParkKind,
  type AutoParkResult,
} from "@/core/runtime/interrupted-recovery-auto-park";
import { usePosRuntime } from "@/core/runtime/pos-runtime-context";
import type { PosAuthorizedFulfilmentActionResult } from "@/core/runtime/production-pos-service-composition";
import {
  resolveAttendanceAuditRuntimeFactory,
  type AttendanceQrDisplaySource,
} from "@/features/attendance-audit/attendance-audit-runtime";
import { useCompletedSaleBalloonBooking } from "@/features/balloon-booking/ui/use-completed-sale-balloon-booking";
import {
  resolveProtectedSalesRouteGate,
  useCashierLoginStore,
} from "@/features/cashier-login";
import { canDownloadCatalog } from "@/features/catalog/maintenance";
import {
  CashMovementPresenter,
  CashMovementScreen,
} from "@/features/cash-movement";
import { DAILY_CLOSE_VIEW_PERMISSION } from "@/features/daily-close";
import { MANUAL_DRAWER_BLOCK_CODES } from "@/features/fulfilment/manual-drawer-block";
import {
  INSTALLMENTS_VIEW_PERMISSION,
  resolveInstallmentsRuntimeFactory,
} from "@/features/installments";
import { LOCAL_HISTORY_VIEW_PERMISSION } from "@/features/local-history/local-history-presenter";
import { registerPosDestinationGuard } from "@/features/navigation/pos-destination-access";
import { createCompletedReceiptPrinter } from "@/features/payments/completed-receipt-printer";
import {
  clearPaymentComplete,
  clearPaymentCompleteOnLeave,
  keepPaymentCompleteOnNextLeave,
  usePaymentComplete,
} from "@/features/payments/payment-complete-handoff";
import { PaymentCompleteCard } from "@/features/payments/ui/payment-complete-card";
import { useReceiptQrControl } from "@/features/receipt-share/use-receipt-qr-control";
import { REMOTE_HISTORY_VIEW_PERMISSION } from "@/features/remote-history";
import { scanTiming } from "@/features/sales/runtime/scan-timing";
import { resolveTrustedProductImageUri } from "@hb/pos-domain/features/sales/runtime/trusted-product-image-uri";
import {
  resolveSalesLocale,
  type SalesCartProductDetails,
  type SalesPresenter,
  SalesScreen,
  type SalesUtilityActionResult,
} from "@/features/sales/ui";
import { bindSalesLookupSelectionLog } from "@/features/sales/ui/sales-lookup-selection-log";
import { SETTINGS_VIEW_PERMISSION } from "@/features/settings";
import { SPECIAL_PRODUCTS_VIEW_PERMISSION } from "@/features/special-products";
import { toggleAppLanguage } from "@/i18n";
import { PosPressable } from "@/ui/controls/pos-pressable";
import { usePosSound } from "@/ui/feedback/pos-sound-context";
import {
  readCameraScanMode,
  saveCameraScanMode,
} from "@/ui/preferences/terminal-ui-preferences";
import { takePendingSalesScan } from "@/ui/scanner/pending-scan-handoff";
import {
  RouteHidScannerCapture,
  useRouteBleScan,
} from "@/ui/scanner/scanner-route-bridge";
import { BootstrapScreen } from "@/ui/screens/bootstrap-screen";
import { useRecoveryCenterPendingCount } from "@/features/payment-recovery/use-recovery-center-pending-count";
import { usePosNavigation } from "@/ui/shell/pos-navigation-context";
import { PosStatusStrip } from "@/ui/shell/status-strip";
import { createPosStyles, usePosThemeVersion } from "@/ui/theme";

type SalesPresenterBinding = Readonly<{
  services: object;
  cashier: object;
  presenter: SalesPresenter;
}>;

type SalesBootstrapFailureStage =
  | "payment-recovery"
  | "installment-recovery"
  | "presenter";

const UNCHECKED_UPDATE_GATE: NewTransactionGate = Object.freeze({
  state: "unchecked",
  canStartNewTransaction: true,
  canContinueRecovery: true,
});

/** 组合根确认当前收银员后，路由只创建其受限销售 presenter。 */
export default function SalesRoute() {
  usePosThemeVersion();
  const { push, replace } = useRouter();
  const runtime = usePosRuntime();
  const { i18n } = useTranslation();
  const activeCashier = useCashierLoginStore((state) => state.activeCashier);
  const clearActiveCashier = useCashierLoginStore(
    (state) => state.clearActiveCashier,
  );
  const gate = resolveProtectedSalesRouteGate(runtime.state, activeCashier);
  const subscribeUpdateGate = useCallback(
    (listener: () => void) =>
      runtime.services?.appUpdates.subscribe(listener) ?? (() => undefined),
    [runtime.services],
  );
  const getUpdateGate = useCallback(
    () => runtime.services?.appUpdates.getGate() ?? UNCHECKED_UPDATE_GATE,
    [runtime.services],
  );
  const updateGate = useSyncExternalStore(
    subscribeUpdateGate,
    getUpdateGate,
    getUpdateGate,
  );
  // 目录后台更新（含注册后首次全量导入）期间在搜索框提示「扫码可能稍慢」。
  // 旧测试替身可能没有 catalogRefresh，按「未在更新」处理。
  const catalogRefresh = runtime.services?.catalogRefresh;
  const subscribeCatalogRefresh = useCallback(
    (listener: () => void) =>
      catalogRefresh?.subscribe(listener) ?? (() => undefined),
    [catalogRefresh],
  );
  const getCatalogUpdating = useCallback(
    () => catalogRefresh?.getState().kind === "running",
    [catalogRefresh],
  );
  const catalogUpdating = useSyncExternalStore(
    subscribeCatalogRefresh,
    getCatalogUpdating,
    getCatalogUpdating,
  );
  const [binding, setBinding] = useState<SalesPresenterBinding | null>(null);
  const [cameraScanMode, setCameraScanMode] =
    useState<CameraScanMode>(readCameraScanMode);
  const [cameraScannerActive, setCameraScannerActive] = useState(false);
  const [manualInputActive, setManualInputActive] = useState(false);
  const navigation = usePosNavigation();
  const hidRestoreTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [bootstrapAttempt, setBootstrapAttempt] = useState(0);
  const [bootstrapFailure, setBootstrapFailure] =
    useState<SalesBootstrapFailureStage | null>(null);
  const clearHidRestoreTimer = useCallback(() => {
    if (hidRestoreTimer.current !== null) {
      clearTimeout(hidRestoreTimer.current);
      hidRestoreTimer.current = null;
    }
  }, []);
  const handleManualInputFocusChange = useCallback(
    (focused: boolean) => {
      clearHidRestoreTimer();
      if (focused) {
        setManualInputActive(true);
        return;
      }
      // 输入框交接会先 blur 再 focus；下一轮事件循环才恢复 HID，避免隐藏输入抢焦点。
      hidRestoreTimer.current = setTimeout(() => {
        hidRestoreTimer.current = null;
        setManualInputActive(false);
      }, 0);
    },
    [clearHidRestoreTimer],
  );
  const presenter =
    binding?.services === runtime.services && binding.cashier === activeCashier
      ? binding.presenter
      : null;
  const scanner = runtime.services?.scanner.router ?? null;
  const operationAuthorization = runtime.services?.operationAuthorization;
  // 现金存入 / 取出：开关只决定「钱箱」入口是否显示，默认关；services 没提供该字段时（旧 mock）等同关闭。
  const cashMovementService = runtime.services?.cashMovement;
  const subscribeCashMovementEnabled = useCallback(
    (listener: () => void) =>
      cashMovementService?.subscribeCashMovementEnabled(listener) ??
      (() => undefined),
    [cashMovementService],
  );
  const getCashMovementEnabled = useCallback(
    () => cashMovementService?.isCashMovementEnabled() ?? false,
    [cashMovementService],
  );
  const cashMovementEnabled = useSyncExternalStore(
    subscribeCashMovementEnabled,
    getCashMovementEnabled,
    getCashMovementEnabled,
  );
  const [cashMovementPresenter, setCashMovementPresenter] =
    useState<CashMovementPresenter | null>(null);
  const [cashMovementAuthorizationPending, setCashMovementAuthorizationPending] =
    useState(false);
  const openCashMovement = useCallback(() => {
    if (!cashMovementService) return;
    try {
      // 运行时绑定当前收银员会话；没有可信会话时 createRuntime 会抛错，此时不打开弹窗。
      setCashMovementPresenter(
        new CashMovementPresenter({
          runtime: cashMovementService.createRuntime(),
          createId: () => Crypto.randomUUID(),
        }),
      );
    } catch (error) {
      // 中文注释：点「现金进出」没反应时，原因（多为无可信收银员会话）写中心日志。
      reportSwallowedError({
        area: "cash-movement",
        action: "open-dialog",
        error,
      });
      setCashMovementPresenter(null);
    }
  }, [cashMovementService]);
  const closeCashMovement = useCallback(() => {
    setCashMovementPresenter(null);
  }, []);
  useEffect(() => {
    if (!cashMovementPresenter) return undefined;
    return () => cashMovementPresenter.destroy();
  }, [cashMovementPresenter]);
  useEffect(() => {
    // 收银员换人 / 锁屏（销售 presenter 失效）或开关被总部关闭时，钱箱弹窗随之关闭。
    if (!presenter || !cashMovementEnabled) setCashMovementPresenter(null);
  }, [cashMovementEnabled, presenter]);
  useEffect(() => {
    if (
      !cashMovementPresenter ||
      !operationAuthorization ||
      operationAuthorization.status !== "available"
    ) {
      setCashMovementAuthorizationPending(false);
      return undefined;
    }
    // 主管授权弹窗是独立的全屏 Modal：期间临时隐藏钱箱弹窗，状态保存在 presenter 里，授权结束后原样恢复。
    const update = () =>
      setCashMovementAuthorizationPending(
        operationAuthorization.getState().kind === "awaiting-supervisor",
      );
    update();
    return operationAuthorization.subscribe(update);
  }, [cashMovementPresenter, operationAuthorization]);
  useFocusEffect(
    useCallback(() => {
      // 支付页位于同一导航栈时销售路由不会卸载；回焦必须释放结账冻结态。
      presenter?.releasePreparedCheckout();
      return () => {
        // 路由失焦时立即关闭相机会话，不能让后台页面继续持有镜头或扫码上下文。
        setCameraScannerActive(false);
      };
    }, [presenter]),
  );
  // 刚付完的这一单：付款页完成后立即回到这里，找零和小票动作显示在购物车位置的卡片上。
  const offeredPayment = usePaymentComplete();
  const completedPayment =
    offeredPayment && offeredPayment.cashier === activeCashier
      ? offeredPayment
      : null;
  useFocusEffect(
    // 进了别的页面（退货、历史、锁屏……）就不再保留上一单的卡片；去登记充气预定的除外。
    useCallback(() => clearPaymentCompleteOnLeave, []),
  );
  useEffect(() => {
    if (!completedPayment || !presenter) return undefined;
    // 开始下一单（扫码、特殊商品、取挂单……）就关掉卡片。按「购物车变过且有商品」判断，
    // 不用「购物车非空」：分期续付时购物车里可能本来就有还没结的商品，找零仍要看得到。
    const { revision } = presenter.getState().cart;
    return presenter.subscribe(() => {
      const { cart } = presenter.getState();
      if (cart.lines.length > 0 && cart.revision !== revision) {
        clearPaymentComplete();
      }
    });
  }, [completedPayment, presenter]);
  const printCompletedReceipt = useMemo(
    () =>
      runtime.services && completedPayment
        ? createCompletedReceiptPrinter(
            runtime.services,
            completedPayment.ledger,
          )
        : undefined,
    [completedPayment, runtime.services],
  );
  const customerDisplay = runtime.services?.customerDisplay;
  const receiptQr = useReceiptQrControl({
    service: runtime.services?.receiptQr ?? null,
    display: customerDisplay?.status === "available" ? customerDisplay : null,
    // 只对普通订单开放：分期的「订单号」是分期单号，没有随订单上传登记的小票令牌，扫出来的链接打不开。
    order:
      completedPayment?.ledger === "regular"
        ? {
            orderGuid: completedPayment.orderGuid,
            changeCents: completedPayment.summary.changeCents,
            totalCents: completedPayment.totalCents,
          }
        : null,
  });
  const balloonBooking = useCompletedSaleBalloonBooking({
    locale: resolveSalesLocale(i18n.resolvedLanguage ?? i18n.language),
    onBook: (orderGuid) => {
      keepPaymentCompleteOnNextLeave();
      push(`/balloon-booking-new?orderGuid=${encodeURIComponent(orderGuid)}` as Href);
    },
    onView: (bookingGuid) => {
      keepPaymentCompleteOnNextLeave();
      push(`/balloon-bookings?bookingGuid=${encodeURIComponent(bookingGuid)}` as Href);
    },
    // 分期单还没付清，不能登记。
    orderGuid:
      completedPayment?.ledger === "regular" ? completedPayment.orderGuid : null,
    service: runtime.services?.balloonBooking,
  });
  // 恢复中心入口的未结数量角标（付款 + 分期 + 退货）；presenter 就绪（已通过启动恢复检查 / 自动暂存）后才读取。
  const recoveryPendingCount = useRecoveryCenterPendingCount(
    runtime.services?.recoveryCenterSummary,
    presenter !== null,
  );
  const attendanceFactory = runtime.services
    ? resolveAttendanceAuditRuntimeFactory(runtime.services)
    : null;
  const [attendanceQr, setAttendanceQr] =
    useState<AttendanceQrDisplaySource | null>(null);
  useFocusEffect(
    useCallback(() => {
      // 考勤码只在收银页聚焦时运行：进考勤页、付款页或锁屏时销毁，
      // 保证同一时刻只有一个控制器使用本机签名身份与缓存（考勤页有自己的那一个）。
      // 有 presenter 说明收银员与设备绑定已核对；控制器内部再按收银员 lease 守卫。
      if (!presenter || !attendanceFactory?.createQrController) {
        return undefined;
      }
      let source: AttendanceQrDisplaySource;
      try {
        source = attendanceFactory.createQrController();
      } catch {
        // 没有可用的收银员 lease 等：不显示考勤码，不影响收银。
        return undefined;
      }
      source.start();
      setAttendanceQr(source);
      return () => {
        source.destroy();
        setAttendanceQr((current) => (current === source ? null : current));
      };
    }, [attendanceFactory, presenter]),
  );
  const addScannedProduct = useCallback(
    (
      barcode: string,
      source: "hid" | "camera" = "hid",
    ): Promise<boolean> => {
      if (!presenter || presenter.getState().phase !== "selling") {
        return Promise.resolve(false);
      }
      // 路由扫码不触碰触屏草稿；每次 HID/相机输入独立启动 lookup。
      return presenter.addScannedLookupCode(barcode, source);
    },
    [presenter],
  );
  const handleRoutedScan = useCallback(
    (barcode: string, source: "hid" | "camera" | "ble" = "hid"): void => {
      // HID 路由不能等待在线目录续作；Presenter 自己维护 pending 生命周期。
      // BLE 扫码枪与键盘模式扫码枪同属「扫码枪」：查码来源记为 hid，沿用同一套扫码计时与统计口径。
      void addScannedProduct(barcode, source === "camera" ? "camera" : "hid");
    },
    [addScannedProduct],
  );
  // 搜索框 / 数量等可见输入框聚焦（有光标）时，隐藏 HID 输入框会让出焦点并释放 product 场景租约；
  // 键盘模式的枪照旧往可见输入框打字，但 BLE 数据模式的码只投递给持有租约的页面，
  // 没有租约就被路由器丢弃（acceptBleText 返回 false），表现为「有光标时蓝牙枪扫不进」。
  // 所以只在隐藏输入让位给可见输入框期间，单独持有 product 租约、只收 BLE 来源的码，按扫码加购。
  // 与 RouteHidScannerCapture 的启用条件互斥：两边同时持有 product 租约会让同一个 BLE 码加购两次。
  useRouteBleScan({
    enabled:
      manualInputActive &&
      !cameraScannerActive &&
      cashMovementPresenter === null,
    onScan: (value) => handleRoutedScan(value, "ble"),
    path: "/sales",
  });
  const noteHidTextChange = useCallback(() => {
    scanTiming.noteHidCharacter();
    // 中文注释：扫码首个字符就通知后台目录导入让路，后续查商品不必排在导入大事务后面。
    foregroundActivityPacer.noteForegroundActivity();
  }, []);
  // 付款完成、切回收银页途中扫到的商品码：收银页聚焦后自动加购。放在 releasePreparedCheckout 的聚焦回调之后，
  // 这时结账冻结态已释放、presenter 回到 selling；码有 15 秒有效期，过期不再自动加购。
  useFocusEffect(
    useCallback(() => {
      if (!presenter) return;
      const pending = takePendingSalesScan();
      if (pending) handleRoutedScan(pending.value, pending.source);
    }, [handleRoutedScan, presenter]),
  );
  const handleCameraScan = useCallback(
    (barcode: string): Promise<boolean> =>
      addScannedProduct(barcode, "camera"),
    [addScannedProduct],
  );
  const closeCameraScanner = useCallback(() => {
    setCameraScannerActive(false);
  }, []);
  const openCameraScanner = useCallback(() => {
    if (!scanner || !presenter || presenter.getState().phase !== "selling") {
      return;
    }
    setCameraScannerActive(true);
  }, [presenter, scanner]);
  const handleCameraScanModeChange = useCallback(
    (nextMode: CameraScanMode) => {
      if (cameraScannerActive || nextMode === cameraScanMode) return;
      setCameraScanMode(nextMode);
      void saveCameraScanMode(nextMode).catch(() => undefined);
    },
    [cameraScanMode, cameraScannerActive],
  );
  const handleSwitchLanguage = useCallback(() => {
    void toggleAppLanguage();
  }, []);
  const resolveCartProductDetails = useCallback(
    async (input: Readonly<{ productCode: string; lookupCode: string }>) => {
      const services = runtime.services;
      if (!services) return null;
      const findExactCandidates = services.catalog.findExactCandidates;
      return resolveTrustedCartProductDetails({
        ...input,
        apiBaseUrl: services.apiBaseUrl,
        findExact: services.catalog.findExact,
        ...(findExactCandidates ? { findExactCandidates } : {}),
      });
    },
    [runtime.services],
  );
  const resolveCartProductImage = useCallback(
    async (input: Readonly<{ productCode: string; lookupCode: string }>) =>
      (await resolveCartProductDetails(input))?.imageUri ?? null,
    [resolveCartProductDetails],
  );

  useEffect(() => clearHidRestoreTimer, [clearHidRestoreTimer]);

  useEffect(() => {
    if (!presenter) return undefined;
    // 左侧栏在每个页面都能点「挂单管理」：取单会替换购物车，所以这项检查
    // 登记到全局，从别的页面跳过去时也会先拦下一码多商品的待选。
    return registerPosDestinationGuard("held-orders", () =>
      presenter.requireNoPendingLookupSelections(),
    );
  }, [presenter]);

  useEffect(() => {
    if (!cameraScannerActive || !scanner || !presenter) return undefined;
    // 相机直接提交 Presenter；关闭 HID 订阅并单独占用 product 上下文，避免同码双投递。
    return scanner.acquireContext("product");
  }, [cameraScannerActive, presenter, scanner]);

  useEffect(() => {
    if (
      !cameraScannerActive ||
      !operationAuthorization ||
      operationAuthorization.status !== "available"
    ) {
      return undefined;
    }
    const closeForSupervisorAuthorization = () => {
      if (
        operationAuthorization.getState().kind === "awaiting-supervisor"
      ) {
        setCameraScannerActive(false);
      }
    };
    closeForSupervisorAuthorization();
    return operationAuthorization.subscribe(closeForSupervisorAuthorization);
  }, [cameraScannerActive, operationAuthorization]);

  useEffect(() => {
    if (cameraScannerActive && (!scanner || !presenter)) {
      setCameraScannerActive(false);
    }
  }, [cameraScannerActive, presenter, scanner]);

  useEffect(() => {
    if (
      gate !== "check-device-identity" ||
      !activeCashier ||
      !runtime.services
    ) {
      setBinding(null);
      return undefined;
    }

    let cancelled = false;
    let createdPresenter: SalesPresenter | null = null;
    const services = runtime.services;
    const cashier = activeCashier;
    const handleCurrentCashierRequired = (error: unknown): boolean => {
      if (!isCurrentCashierRequired(error)) return false;
      // HMR/换班可能让旧恢复 Promise 迟到；只允许清除启动本次检查的同一投影。
      if (
        !cancelled &&
        useCashierLoginStore.getState().activeCashier === cashier
      ) {
        clearActiveCashier();
      }
      return true;
    };
    setBinding(null);
    setBootstrapFailure(null);
    const failBootstrap = (
      stage: SalesBootstrapFailureStage,
      error: unknown,
    ): void => {
      if (cancelled) return;
      businessStartupClock.fail();
      // 初始化故障不等同于 401/403；会话失效只能由全局 invalidation bridge 处理。
      (
        services as typeof services & {
          applicationLog?: {
            record(entry: {
              category: string;
              error: unknown;
              level: "Error";
              message: string;
              properties: { stage: SalesBootstrapFailureStage };
            }): void;
          };
        }
      ).applicationLog?.record({
          level: "Error",
          message: "Sales bootstrap failed.",
          category: "sales.bootstrap",
          error,
          properties: { stage },
        });
      setBootstrapFailure(stage);
    };
    const createSalesPresenter = () => {
      try {
        createdPresenter = services.sales.createPresenter();
        if (cancelled) {
          createdPresenter.destroy();
          createdPresenter = null;
        } else {
          // 一码多商品待选日志随 presenter 生命周期绑定；destroy 时自动清理监听。
          bindSalesLookupSelectionLog(
            createdPresenter,
            (
              services as typeof services & {
                applicationLog?: Parameters<
                  typeof bindSalesLookupSelectionLog
                >[1];
              }
            ).applicationLog,
          );
          setBinding({ services, cashier, presenter: createdPresenter });
        }
      } catch (error: unknown) {
        // 收银员会话已失效时回登录页；进重试页只会一直失败。
        if (handleCurrentCashierRequired(error)) return;
        failBootstrap("presenter", error);
      }
    };

    // 两套支付账本都可能持有活动购物车或外部授权。普通支付先检查并拥有
    // 恢复优先权；只有确认其稳定后才读取分期账本，期间绝不短暂开放销售编辑。
    void (async () => {
      let blocked = false;
      if (services.payments.status === "available") {
        try {
          blocked = await withinStartupCheckLimit(
            services.payments.hasRecoveryRequired(),
          );
        } catch (error: unknown) {
          if (handleCurrentCashierRequired(error)) return;
          failBootstrap("payment-recovery", error);
          return;
        }
      }
      let blockedKind: AutoParkKind | null = blocked ? "payment" : null;
      if (!blocked) {
        try {
          const installmentFactory =
            resolveInstallmentsRuntimeFactory(services);
          if (
            installmentFactory &&
            await withinStartupCheckLimit(
              installmentFactory.hasRecoveryRequired(),
            )
          ) {
            blockedKind = "installment";
          }
        } catch (error: unknown) {
          if (handleCurrentCashierRequired(error)) return;
          failBootstrap("installment-recovery", error);
          return;
        }
      }
      if (blockedKind) {
        // 中断遗留的未结付款 / 分期：先自动移交到恢复中心，再放行销售页（不弹任何阻断窗口）。
        // 暂存失败、必须保持阻塞的类型（新建分期首付等）、付款页仍开着 / 支付进行中，一律回落旧行为：
        // 送回付款页，并把原因写中心日志（category = recovery.auto-park）。
        let result: AutoParkResult;
        try {
          result = await withinStartupCheckLimit(
            autoParkInterruptedRecovery(
              {
                payments:
                  services.payments.status === "available"
                    ? services.payments
                    : null,
                installments: resolveInstallmentsRuntimeFactory(services),
              },
              blockedKind,
            ),
          );
        } catch (error: unknown) {
          if (handleCurrentCashierRequired(error)) return;
          result = {
            parked: false,
            kind: blockedKind,
            stage: "park",
            reason: autoParkReasonOf(error),
            parkedKinds: [],
          };
        }
        if (cancelled) return;
        reportAutoPark(
          services.applicationLog
            ? (draft) => services.applicationLog?.record(draft)
            : undefined,
          result,
        );
        if (!result.parked) {
          replace("/payment" as Href);
          return;
        }
      }
      if (!cancelled) createSalesPresenter();
    })();
    return () => {
      cancelled = true;
      createdPresenter?.destroy();
      createdPresenter = null;
    };
  }, [
    activeCashier,
    bootstrapAttempt,
    clearActiveCashier,
    gate,
    replace,
    runtime.services,
  ]);

  const retryBootstrap = useCallback(() => {
    setBootstrapFailure(null);
    setBootstrapAttempt((attempt) => attempt + 1);
  }, []);

  if (gate === "redirect-index") {
    return <Redirect href={"/" as Href} />;
  }
  if (gate === "redirect-login") {
    return <Redirect href={"/login" as Href} />;
  }
  if (bootstrapFailure) {
    return (
      <SalesBootstrapFailureScreen
        language={i18n.resolvedLanguage ?? i18n.language}
        onRetry={retryBootstrap}
        stage={bootstrapFailure}
      />
    );
  }
  if (!presenter || !runtime.services) {
    return <BootstrapScreen />;
  }
  const services = runtime.services;
  const appStoreUrl = services.appUpdates.getPolicy()?.appStoreUrl ?? null;
  const appVersionLabel = formatAppVersionLabel(
    services.nativeAppVersion ?? UNKNOWN_NATIVE_APP_VERSION,
    otaVersionLabel(services.updateIdentity),
  );

  return (
    <>
      <RouteHidScannerCapture
        context="product"
        enabled={
          !cameraScannerActive &&
          !manualInputActive &&
          cashMovementPresenter === null
        }
        onHidTextChange={noteHidTextChange}
        onScan={handleRoutedScan}
        path="/sales"
      />
      <SalesStartupMilestones
        newTransactionGate={updateGate}
        presenter={presenter}
      />
      <SalesSoundBridge presenter={presenter} />
      <SalesScreen
        appVersionLabel={appVersionLabel}
        attendanceQr={attendanceQr}
        catalogUpdating={catalogUpdating}
        {...(scanner
          ? {
              cameraScanner: {
                active: cameraScannerActive,
                mode: cameraScanMode,
                scanner,
                onClose: closeCameraScanner,
                onModeChange: handleCameraScanModeChange,
                onOpen: openCameraScanner,
                onScan: handleCameraScan,
              },
            }
          : {})}
        locale={resolveSalesLocale(i18n.resolvedLanguage ?? i18n.language)}
        newTransactionGate={updateGate}
        {...(completedPayment
          ? {
              paymentCompleteCard: (
                <PaymentCompleteCard
                  {...(balloonBooking ? { balloonBooking } : {})}
                  locale={resolveSalesLocale(
                    i18n.resolvedLanguage ?? i18n.language,
                  )}
                  {...(printCompletedReceipt
                    ? { onPrintReceipt: printCompletedReceipt }
                    : {})}
                  orderGuid={completedPayment.orderGuid}
                  {...(receiptQr ? { receiptQr } : {})}
                  summary={completedPayment.summary}
                />
              ),
            }
          : {})}
        onManualInputFocusChange={handleManualInputFocusChange}
        resolveCartProductDetails={resolveCartProductDetails}
        resolveCartProductImage={resolveCartProductImage}
        {...(services.catalog.findSetSale
          ? { resolveCartSetSale: services.catalog.findSetSale }
          : {})}
        onSwitchLanguage={handleSwitchLanguage}
        {...(navigation?.model.onPinnedChange
          ? { onPinnedDestinationsChange: navigation.model.onPinnedChange }
          : {})}
        {...(navigation ? { pinnedDestinations: navigation.model.pinned } : {})}
        {...(navigation?.model.ordering
          ? { orderingEntry: navigation.model.ordering }
          : {})}
        {...(appStoreUrl
          ? {
              onOpenRequiredUpdate: () => {
                void services.appUpdates
                  .performSelectedUpdate()
                  .catch(() => undefined);
              },
            }
          : {})}
        {...(activeCashier?.permissions.includes(DAILY_CLOSE_VIEW_PERMISSION)
          ? {
              onOpenDailyClose: () => push("/daily-close" as Href),
            }
          : {})}
        onOpenHeldOrders={() => push("/held-orders" as Href)}
        onOpenReturns={() => push("/returns" as Href)}
        {...(activeCashier?.permissions.includes(REMOTE_HISTORY_VIEW_PERMISSION)
          ? {
              onOpenRemoteHistory: () => push("/remote-history" as Href),
            }
          : {})}
        {...(activeCashier?.permissions.includes(LOCAL_HISTORY_VIEW_PERMISSION)
          ? {
              onOpenLocalHistory: () => push("/local-history" as Href),
            }
          : {})}
        {...(activeCashier?.permissions.includes(
          SPECIAL_PRODUCTS_VIEW_PERMISSION,
        )
          ? {
              onOpenSpecialProducts: () => push("/special-products" as Href),
            }
          : {})}
        {...(activeCashier?.permissions.includes(INSTALLMENTS_VIEW_PERMISSION)
          ? {
              onOpenInstallments: () => push("/installments" as Href),
            }
          : {})}
        {...(activeCashier?.permissions.includes(SETTINGS_VIEW_PERMISSION)
          ? {
              onOpenSettings: () => push("/settings" as Href),
            }
          : {})}
        onOpenAttendanceAudit={() => push("/attendance-audit" as Href)}
        onOpenCashDrawer={async () =>
          mapSalesUtilityResult(
            await services.fulfilment.openCashDrawer.execute(),
          )
        }
        {...(cashMovementEnabled && cashMovementService
          ? { onOpenCashMovement: openCashMovement }
          : {})}
        onOpenPayment={(cart) => {
          if (
            cart.lines.length === 0 ||
            !Number.isSafeInteger(cart.revision) ||
            cart.revision < 0 ||
            !Number.isSafeInteger(cart.actualAmount.cents) ||
            cart.actualAmount.cents <= 0
          ) {
            presenter.releasePreparedCheckout();
            return;
          }
          try {
            push({
              pathname: "/payment",
              params: {
                checkoutIntentId: Crypto.randomUUID(),
                revision: String(cart.revision),
                totalCents: String(cart.actualAmount.cents),
              },
            } as unknown as Href);
          } catch (error) {
            // 跳付款页失败只会静默退回收银态，收银员无法结账；原始异常写中心日志。
            reportSwallowedError({
              area: "sales",
              action: "navigate-payment",
              error,
              level: "Error",
            });
            presenter.releasePreparedCheckout();
          }
        }}
        onReprintReceipt={async () =>
          mapSalesUtilityResult(
            await services.fulfilment.reprint.execute(),
          )
        }
        onOpenSyncHistory={() => push("/sync-history" as Href)}
        onOpenPaymentRecovery={() => push("/payment-recovery" as Href)}
        recoveryPendingCount={recoveryPendingCount}
        // 订货助手按设备绑定分店授权、不看收银员权限（同 pos-destination-access），所以总是传。
        presenter={presenter}
        {...(activeCashier && canDownloadCatalog(activeCashier.permissions)
          ? {
              onOpenCatalogMaintenance: () =>
                push("/catalog-maintenance" as Href),
            }
          : {})}
      />
      {cashMovementPresenter ? (
        <CashMovementScreen
          onClose={closeCashMovement}
          presenter={cashMovementPresenter}
          visible={!cashMovementAuthorizationPending}
        />
      ) : null}
    </>
  );
}

function SalesBootstrapFailureScreen({
  language,
  onRetry,
  stage,
}: Readonly<{
  language: string;
  onRetry(): void;
  stage: SalesBootstrapFailureStage;
}>) {
  usePosThemeVersion();
  const zh = language.toLowerCase().startsWith("zh");
  const code = bootstrapFailureCode(stage);
  return (
    <SafeAreaView
      accessibilityRole="alert"
      style={bootstrapFailureStyles.page}
      testID={`sales-bootstrap-failed-${stage}`}
    >
      <PosStatusStrip />
      <View style={bootstrapFailureStyles.body}>
        <View style={bootstrapFailureStyles.panel}>
          <Text style={bootstrapFailureStyles.title}>
            {zh ? "收银初始化未完成" : "Sales is not ready"}
          </Text>
          <Text style={bootstrapFailureStyles.message}>
            {zh
              ? "收银员会话仍有效。请重试；若问题持续，请联系支持人员并提供以下代码。"
              : "Your cashier session is still active. Retry, or contact support with the code below if the problem continues."}
          </Text>
          <Text style={bootstrapFailureStyles.code}>{code}</Text>
          <PosPressable
            accessibilityLabel={zh ? "重试进入收银" : "Retry sales startup"}
            accessibilityRole="button"
            onPress={onRetry}
            style={bootstrapFailureStyles.retry}
            testID="sales-bootstrap-retry"
          >
            <Text style={bootstrapFailureStyles.retryLabel}>
              {zh ? "重试" : "Retry"}
            </Text>
          </PosPressable>
        </View>
      </View>
    </SafeAreaView>
  );
}

/** 启动恢复检查的上限；分期检查含网络确认，超时就进入可重试的失败页，不能一直停在加载页。 */
const STARTUP_RECOVERY_CHECK_TIMEOUT_MS = 30_000;

function withinStartupCheckLimit<T>(check: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        Object.assign(new Error("Sales startup recovery check timed out."), {
          code: "SALES_STARTUP_RECOVERY_CHECK_TIMEOUT",
        }),
      );
    }, STARTUP_RECOVERY_CHECK_TIMEOUT_MS);
    check.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function bootstrapFailureCode(stage: SalesBootstrapFailureStage): string {
  switch (stage) {
    case "payment-recovery":
      return "PAYMENT_RECOVERY_CHECK_FAILED";
    case "installment-recovery":
      return "INSTALLMENT_RECOVERY_CHECK_FAILED";
    case "presenter":
      return "SALES_PRESENTER_INITIALIZATION_FAILED";
  }
}

function isCurrentCashierRequired(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    error.code === "CURRENT_CASHIER_REQUIRED"
  );
}

function SalesStartupMilestones({
  newTransactionGate,
  presenter,
}: Readonly<{
  newTransactionGate: NewTransactionGate;
  presenter: SalesPresenter;
}>) {
  useEffect(() => {
    // effect 仅在完整 SalesScreen 树提交后运行，代表销售页首帧已提交。
    businessStartupClock.markSalesFirstFrameCommitted();
  }, []);

  useEffect(() => {
    const markWhenInteractive = (): void => {
      const state = presenter.getState();
      const canEditCurrentTransaction =
        state.cart.lines.length > 0 ||
        newTransactionGate.canStartNewTransaction;
      if (
        state.phase === "selling" &&
        state.capabilities.catalog &&
        state.capabilities.cartEditing &&
        canEditCurrentTransaction
      ) {
        businessStartupClock.markSalesInteractive();
      }
    };
    markWhenInteractive();
    return presenter.subscribe(markWhenInteractive);
  }, [newTransactionGate.canStartNewTransaction, presenter]);

  return null;
}

function SalesSoundBridge({ presenter }: Readonly<{ presenter: SalesPresenter }>) {
  const { play } = usePosSound();
  useEffect(
    () =>
      presenter.subscribeFeedback((event) => {
        switch (event.kind) {
          case "query-found":
          case "query-empty":
          case "query-error":
          case "choice-needed":
            play(event.kind);
            return;
          case "added":
            play("cart-added");
            return;
          case "incremented":
            play("cart-incremented");
            return;
          case "not-found":
            play("cart-not-found");
            return;
          case "failed-blocked":
            play("cart-failed-blocked");
            return;
          case "lookup-in-progress":
            // 同码补查进行中的重复扫码只提示「正在查询」，不再发加购 / 失败音（对齐 WPF）。
            return;
        }
      }),
    [play, presenter],
  );
  return null;
}

const bootstrapFailureStyles = createPosStyles((colors) => ({
  body: {
    alignItems: "center",
    flex: 1,
    justifyContent: "center",
    padding: 32,
    width: "100%",
  },
  code: {
    color: colors.red,
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.4,
    marginBottom: 24,
  },
  message: {
    color: colors.mutedInk,
    fontSize: 16,
    lineHeight: 24,
    marginBottom: 16,
  },
  page: {
    backgroundColor: colors.canvas,
    flex: 1,
  },
  panel: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: 14,
    borderWidth: 1,
    maxWidth: 560,
    padding: 32,
    width: "100%",
  },
  retry: {
    alignItems: "center",
    backgroundColor: colors.accent,
    borderBottomColor: colors.accentPressed,
    borderBottomWidth: 4,
    borderRadius: 12,
    justifyContent: "center",
    marginTop: 8,
    // 这一页只有「重试」一个出路，按主按钮的尺寸给足点击面积。
    minHeight: 72,
    paddingHorizontal: 20,
  },
  retryLabel: {
    color: colors.onAccent,
    fontSize: 21,
    fontWeight: "900",
  },
  title: {
    color: colors.ink,
    fontSize: 24,
    fontWeight: "900",
    marginBottom: 12,
  },
}));

function mapSalesUtilityResult(
  result: PosAuthorizedFulfilmentActionResult,
): SalesUtilityActionResult {
  switch (result.state) {
    case "Printed":
    case "Completed":
      return { kind: "completed" };
    case "not-found":
      if (result.errorCode === MANUAL_DRAWER_BLOCK_CODES.disabled) {
        return { kind: "not-found", drawerBlock: "disabled" };
      }
      if (result.errorCode === MANUAL_DRAWER_BLOCK_CODES.printerMissing) {
        return { kind: "not-found", drawerBlock: "printer-missing" };
      }
      return { kind: "not-found" };
    case "denied":
      return { kind: "denied" };
    case "not-retryable":
      return { kind: "unavailable" };
    case "Ambiguous":
    case "Unknown":
    case "recovery-required":
      return { kind: "unknown" };
    case "Failed":
    default:
      return { kind: "failed" };
  }
}

type TrustedCartProductMatch = Readonly<{
  productCode: string;
  lookupCode: string;
  barcode: string | null;
  productImage: string | null;
}>;

type TrustedCartProductResolverInput = Readonly<{
  productCode: string;
  lookupCode: string;
  apiBaseUrl: string;
  findExact(lookupCode: string): Promise<TrustedCartProductMatch | null>;
  findExactCandidates?(
    lookupCode: string,
  ): Promise<readonly TrustedCartProductMatch[]>;
}>;

async function resolveTrustedCartProductDetails(
  input: TrustedCartProductResolverInput,
): Promise<SalesCartProductDetails | null> {
  const productCode = normalizeCatalogIdentity(input.productCode);
  const lookupCode = normalizeCatalogIdentity(input.lookupCode);
  if (!productCode || !lookupCode) return null;

  // 一码多商品时购物车行或候选可能不是目录胜出项，需在同码候选中按商品编码取图。
  const match = input.findExactCandidates
    ? (await input.findExactCandidates(lookupCode)).find(
        (candidate) => candidate.productCode.trim() === productCode,
      ) ?? null
    : await input.findExact(lookupCode);
  if (
    !match ||
    match.productCode.trim() !== productCode ||
    match.lookupCode.trim() !== lookupCode
  ) {
    return null;
  }

  return {
    barcode:
      typeof match.barcode === "string"
        ? normalizeCatalogIdentity(match.barcode)
        : null,
    imageUri: resolveTrustedProductImageUri(
      match.productImage,
      input.apiBaseUrl,
    ),
  };
}

function normalizeCatalogIdentity(value: string): string | null {
  const normalized = value.trim();
  if (
    !normalized ||
    normalized.length > 256 ||
    /[\u0000-\u001f\u007f]/u.test(normalized)
  ) {
    return null;
  }
  return normalized;
}
