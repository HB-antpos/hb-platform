import {
  Redirect,
  type Href,
  useLocalSearchParams,
  useRouter,
} from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Text,
  View,
} from "react-native";

import { reportSwallowedError } from "@/core/logging/swallowed-error-log";
import { usePosRuntime } from "@/core/runtime/pos-runtime-context";
import { useBalloonBookingLocale } from "@/features/balloon-booking/ui/use-balloon-booking";
import { useReturnBalloonBookingNotice } from "@/features/balloon-booking/ui/use-return-balloon-booking-notice";
import {
  resolveProtectedSalesRouteGate,
  useCashierLoginStore,
} from "@/features/cashier-login";
import {
  type ReturnPresenter,
  ReturnScreen,
} from "@/features/returns";
import {
  RouteHidScannerCapture,
  useRouteBleScan,
} from "@/ui/scanner/scanner-route-bridge";
import { PosPressable } from "@/ui/controls/pos-pressable";
import { PosRouteLoadingScreen } from "@/ui/screens/pos-route-loading-screen";
import { PosScreenFrame } from "@/ui/shell/pos-screen-frame";
import { createPosStyles, usePosThemeVersion } from "@/ui/theme";

type ReturnPresenterBinding = Readonly<{
  services: object;
  cashier: object;
  presenter: ReturnPresenter;
}>;

type ReturnRouteFailure = "unavailable" | "creation";

/**
 * 退货 route 只取得组合根公开的 returns facade。View 授权、SQLCipher、
 * provider 与恢复键全部留在 createPresenter 的生产闭包中。
 */
export default function ReturnsRoute() {
  usePosThemeVersion();
  const { dismissTo } = useRouter();
  const params = useLocalSearchParams<{
    orderRef?: string | string[];
  }>();
  const initialReceiptQuery = routeOrderRef(params.orderRef);
  const runtime = usePosRuntime();
  const { i18n } = useTranslation();
  const activeCashier = useCashierLoginStore((state) => state.activeCashier);
  const gate = resolveProtectedSalesRouteGate(runtime.state, activeCashier);
  const [binding, setBinding] =
    useState<ReturnPresenterBinding | null>(null);
  const [failure, setFailure] = useState<ReturnRouteFailure | null>(null);
  const [retryEpoch, setRetryEpoch] = useState(0);
  const presenter =
    binding?.services === runtime.services &&
    binding.cashier === activeCashier
      ? binding.presenter
      : null;
  // 这张单还有没充的气球预定时，退货页上提醒一句。
  const orderNotice = useReturnBalloonBookingNotice({
    locale: useBalloonBookingLocale(),
    presenter,
    service: runtime.services?.balloonBooking,
  });
  // 退货页上是否有可见输入框（小票号 / 商品码 / OPENITEM / 主管处理说明）正拿着焦点（有光标）。
  const [manualInputActive, setManualInputActive] = useState(false);
  const hidRestoreTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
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
      // 输入框交接会先 blur 再 focus；下一轮事件循环才恢复 HID 捕获，避免隐藏输入抢走刚交接的焦点。
      hidRestoreTimer.current = setTimeout(() => {
        hidRestoreTimer.current = null;
        setManualInputActive(false);
      }, 0);
    },
    [clearHidRestoreTimer],
  );
  useEffect(() => clearHidRestoreTimer, [clearHidRestoreTimer]);
  // 扫码枪（HID 键盘模式 / BLE 数据模式 / 安卓原生按键拦截）收到的整码统一从这里进入退货流程：
  // 有小票退货扫小票条码（订单 GUID 末 8 位短码）查单，无小票退货扫商品码加行。
  // 提交中、结果页、主管处理等阶段不处理，避免打断正在进行的退款。
  // 用 useCallback 固定引用：RouteHidScannerCapture 的订阅 effect 依赖它，每次渲染换引用会反复释放 / 重申请租约。
  const handleScan = useCallback(
    (value: string): void => {
      if (!presenter) return;
      const state = presenter.getState();
      if (state.busy) return;
      if (state.phase !== "search" && state.phase !== "selecting") return;
      if (state.mode === "receipt") void presenter.loadReceipt(value);
      else void presenter.addNoReceiptProduct(value);
    },
    [presenter],
  );
  // 可见输入框有焦点时，键盘模式的枪照旧往输入框打字（回车走输入框自己的提交），隐藏 HID 输入框让位；
  // 但 BLE 数据模式的码只投递给持有 product 场景租约的页面，所以让位期间单独持有租约、只收 BLE 来源的码。
  // 与下面 RouteHidScannerCapture 的启用条件互斥：两边同时持有 product 租约会让同一个 BLE 码处理两次。
  useRouteBleScan({
    path: "/returns",
    enabled: presenter !== null && manualInputActive,
    onScan: handleScan,
  });

  useEffect(() => {
    if (
      gate !== "check-device-identity" ||
      !activeCashier ||
      !runtime.services
    ) {
      setBinding(null);
      setFailure(null);
      return undefined;
    }

    const services = runtime.services;
    const cashier = activeCashier;
    const returns = services.returns;
    setBinding(null);
    if (returns.status !== "available") {
      setFailure("unavailable");
      return undefined;
    }

    let cancelled = false;
    let createdPresenter: ReturnPresenter | null = null;
    setFailure(null);
    // 通过 microtask 同时归一化 Promise rejection 与工厂同步抛错。
    void Promise.resolve().then(() => returns.createPresenter()).then(
      (nextPresenter) => {
        if (cancelled) {
          nextPresenter.destroy();
          return;
        }
        createdPresenter = nextPresenter;
        setBinding({
          services,
          cashier,
          presenter: nextPresenter,
        });
      },
      (error: unknown) => {
        if (cancelled) return;
        if (isViewPermissionDenied(error)) {
          // View 拒绝不是登录失效：保留 cashier，只退出退货工作区。
          reportSwallowedError({ area: "return", action: "open-returns-denied", error });
          dismissTo("/sales" as Href);
          return;
        }
        // 退货页打不开（界面只显示通用失败 + 重试）：原始异常写中心日志。
        reportSwallowedError({
          area: "return",
          action: "create-presenter",
          error,
          level: "Error",
          context: { failure: "creation" },
        });
        setFailure("creation");
      },
    );

    return () => {
      cancelled = true;
      createdPresenter?.destroy();
      createdPresenter = null;
    };
  }, [
    activeCashier,
    gate,
    retryEpoch,
    dismissTo,
    runtime.services,
  ]);

  if (gate === "redirect-index") {
    return <Redirect href={"/" as Href} />;
  }
  if (gate === "redirect-login") {
    return <Redirect href={"/login" as Href} />;
  }
  if (failure) {
    return (
      <ReturnRouteError
        failure={failure}
        language={i18n.resolvedLanguage ?? i18n.language}
        onBack={() => dismissTo("/sales" as Href)}
        {...(failure === "creation"
          ? {
              onRetry: () => {
                setFailure(null);
                setRetryEpoch((value) => value + 1);
              },
            }
          : {})}
      />
    );
  }
  if (!presenter) {
    return <PosRouteLoadingScreen active="returns" />;
  }

  return (
    <>
      {/* 全局捕获 HID 扫码枪：不要求光标在输入框内。可见输入框聚焦时让位（见 useRouteBleScan 处的说明）。 */}
      <RouteHidScannerCapture
        context="product"
        enabled={!manualInputActive}
        onScan={handleScan}
        path="/returns"
      />
      <ReturnScreen
        {...(initialReceiptQuery ? { initialReceiptQuery } : {})}
        onBack={() => dismissTo("/sales" as Href)}
        onManualInputFocusChange={handleManualInputFocusChange}
        {...(orderNotice ? { orderNotice } : {})}
        presenter={presenter}
      />
    </>
  );
}

function routeOrderRef(value: string | string[] | undefined): string | null {
  const candidate = Array.isArray(value) ? value[0] : value;
  if (typeof candidate !== "string") return null;
  const normalized = candidate.trim();
  return normalized.length > 0 && normalized.length <= 128
    ? normalized
    : null;
}

function ReturnRouteError({
  failure,
  language,
  onBack,
  onRetry,
}: Readonly<{
  failure: ReturnRouteFailure;
  language: string;
  onBack(): void;
  onRetry?: () => void;
}>) {
  usePosThemeVersion();
  const chinese = language.toLowerCase().startsWith("zh");
  const unavailable = failure === "unavailable";
  return (
    // 走 PosScreenFrame：在常驻外壳里登记左侧栏（高亮「退货」），出错时侧栏 / 顶栏也不消失。
    <PosScreenFrame
      active="returns"
      contentStyle={styles.safeArea}
      testID="returns-route-error"
    >
      <View accessibilityRole="alert" style={styles.errorPanel}>
        <Text style={styles.eyebrow}>
          {chinese ? "退货工作区" : "RETURNS WORKSPACE"}
        </Text>
        <Text style={styles.title}>
          {unavailable
            ? chinese
              ? "退货服务暂不可用"
              : "Returns are unavailable"
            : chinese
              ? "无法打开退货"
              : "Returns could not be opened"}
        </Text>
        <Text style={styles.hint}>
          {unavailable
            ? chinese
              ? "当前终端尚未配置完整的退货与主管授权服务。"
              : "This terminal is not configured with the required returns and supervisor services."
            : chinese
              ? "本次退货初始化失败。可重试，或返回销售继续收银。"
              : "Returns initialization failed. Retry, or return to sales to keep trading."}
        </Text>
        <View style={styles.actions}>
          {onRetry ? (
            <RouteButton
              label={chinese ? "重试" : "Retry"}
              onPress={onRetry}
              testID="returns-route-retry"
            />
          ) : null}
          <RouteButton
            label={chinese ? "返回销售" : "Back to sales"}
            onPress={onBack}
            secondary={Boolean(onRetry)}
            sound="navigate"
            testID="returns-route-back"
          />
        </View>
      </View>
    </PosScreenFrame>
  );
}

function RouteButton({
  label,
  onPress,
  secondary = false,
  sound = "tap",
  testID,
}: Readonly<{
  label: string;
  onPress(): void;
  secondary?: boolean;
  sound?: "tap" | "navigate";
  testID: string;
}>) {
  usePosThemeVersion();
  return (
    <PosPressable
      accessibilityLabel={label}
      accessibilityRole="button"
      onPress={onPress}
      sound={sound}
      style={({ pressed }) => [
        styles.button,
        secondary && styles.buttonSecondary,
        pressed && styles.buttonPressed,
      ]}
      testID={testID}
    >
      <Text
        style={[
          styles.buttonText,
          secondary && styles.buttonSecondaryText,
        ]}
      >
        {label}
      </Text>
    </PosPressable>
  );
}

function isViewPermissionDenied(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as Readonly<{ code?: unknown }>).code ===
      "RETURN_VIEW_FORBIDDEN"
  );
}

const styles = createPosStyles((colors) => ({
  actions: {
    flexDirection: "row",
    gap: 10,
    marginTop: 8,
  },
  button: {
    alignItems: "center",
    backgroundColor: colors.orange,
    borderColor: colors.orange,
    borderRadius: 10,
    borderWidth: 1.5,
    justifyContent: "center",
    minHeight: 64,
    minWidth: 160,
    paddingHorizontal: 22,
  },
  buttonPressed: {
    opacity: 0.72,
  },
  buttonSecondary: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
  },
  buttonSecondaryText: {
    color: colors.ink,
  },
  buttonText: {
    color: colors.onAccent,
    fontSize: 18,
    fontWeight: "900",
  },
  errorPanel: {
    alignItems: "flex-start",
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: 14,
    borderWidth: 1,
    gap: 12,
    maxWidth: 600,
    padding: 28,
    width: "100%",
  },
  eyebrow: {
    color: colors.orange,
    fontSize: 12,
    fontWeight: "900",
    letterSpacing: 1,
  },
  hint: {
    color: colors.mutedInk,
    fontSize: 16,
    lineHeight: 24,
    maxWidth: 480,
  },
  safeArea: {
    alignItems: "center",
    backgroundColor: colors.canvas,
    flex: 1,
    justifyContent: "center",
    padding: 24,
  },
  title: {
    color: colors.ink,
    fontSize: 26,
    fontWeight: "900",
  },
}));
