import { MaterialCommunityIcons } from "@expo/vector-icons";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Image,
  Keyboard,
  Platform,
  Text,
  View,
  type TextInput,
} from "react-native";

import {
  CashierLoginController,
  CashierLoginError,
  type CashierLoginRuntime,
} from "./cashier-login-controller";
import {
  buildCashierLoginDiagnostic,
  type CashierLoginDiagnostic,
  type CashierLoginTrigger,
} from "./cashier-login-diagnostics";
import { collapseRepeatedCashierScan } from "./cashier-login-repeat-read";
import { useCashierLoginStore } from "./cashier-login-store";

import { HbposApiError } from "@/core/api/hbpos-api";
import type { AttendanceQrDisplaySource } from "@/features/attendance-audit/attendance-audit-runtime";
import {
  AttendanceQrLoginCard,
  useAttendanceQrState,
} from "@/features/attendance-audit/attendance-qr-sales-panels";
import {
  CameraScannerModal,
  type CameraScannerPort,
} from "@/features/scanner-camera/camera-scanner-modal";
import { fillCopyRecord } from "@/i18n/device-noun";
import { PosButton } from "@/ui/controls/pos-button";
import {
  PosKeyboardAwareScrollView,
  PosKeyboardAwareTextInput,
} from "@/ui/controls/pos-keyboard-aware-scroll-view";
import { PosPressable } from "@/ui/controls/pos-pressable";
import {
  applyManualKeyboardKey,
  PosManualKeyboardDock,
  usePosManualKeyboard,
} from "@/ui/keyboard/pos-manual-keyboard";
import { PosScreenFrame } from "@/ui/shell/pos-screen-frame";
import {
  createPosStyles,
  posColors,
  posTouch,
  usePosThemeVersion,
} from "@/ui/theme";

type LoginCopy = Readonly<{
  eyebrow: string;
  title: string;
  subtitle: string;
  scanTitle: string;
  inputLabel: string;
  inputHint: string;
  keyboard: string;
  showBarcode: string;
  hideBarcode: string;
  manualEntryHint: string;
  submit: string;
  submitting: string;
  cameraScan: string;
  offline: string;
  security: string;
  runtimeNotReady: string;
  locked: string;
  barcodeRequired: string;
  rejected: string;
  emergencyClockRollback: string;
  emergencyExpired: string;
  emergencyWrongStore: string;
  emergencyKeyUnknown: string;
  emergencyInvalid: string;
  networkCheck: string;
  bleScanner: string;
  remoteAssist: string;
  /** 远程协助还没配好时追加在按钮读屏标签后面（按钮右上角黄点的文字版）。 */
  remoteAssistNeedsAttention: string;
  backToEntry: string;
}>;

const rawCopy: Record<"en" | "zh", LoginCopy> = {
  en: {
    eyebrow: "CASHIER SIGN IN",
    title: "Ready for the next sale",
    subtitle:
      "Scan your cashier barcode or enter it manually. This terminal only accepts approved staff for its assigned store.",
    scanTitle: "Scan your cashier barcode",
    inputLabel: "Cashier barcode",
    inputHint: "Scan cashier barcode",
    keyboard: "Keyboard",
    showBarcode: "Show cashier barcode",
    hideBarcode: "Hide cashier barcode",
    manualEntryHint: "Scanner ready; tap the keyboard icon for manual entry.",
    submit: "Sign in to checkout",
    submitting: "Checking authorization…",
    cameraScan: "Scan with camera",
    offline: "Offline sign-in uses this {{device}}'s encrypted cashier cache.",
    security:
      "Your authorization remains in the device keychain and is never shown here.",
    runtimeNotReady:
      "This POS terminal is not ready. Complete device approval or retry startup.",
    locked: "This POS terminal has been locked by server policy.",
    barcodeRequired: "Enter or scan a cashier barcode.",
    rejected:
      "Cashier sign-in was not accepted. Check the barcode or contact a manager.",
    emergencyClockRollback:
      "The system clock is earlier than trusted time. Reconnect and synchronize before retrying emergency sign-in.",
    emergencyExpired:
      "This emergency sign-in QR has expired or is not active yet.",
    emergencyWrongStore: "This emergency sign-in QR belongs to another store.",
    emergencyKeyUnknown:
      "The emergency signing key is unavailable. Connect this device and refresh its security keys.",
    emergencyInvalid: "This emergency sign-in QR is invalid.",
    networkCheck: "Network check",
    bleScanner: "Bluetooth scanner",
    remoteAssist: "Remote help",
    remoteAssistNeedsAttention: "needs setup",
    backToEntry: "Back to home",
  },
  zh: {
    eyebrow: "收银员登录",
    title: "准备开始下一笔收银",
    subtitle:
      "请扫描收银员条码或手动输入。此终端只允许已获本门店授权的员工进入收银。",
    scanTitle: "请扫描收银员条码",
    inputLabel: "收银员条码",
    inputHint: "扫描收银员条码",
    keyboard: "键盘",
    showBarcode: "显示收银员条码",
    hideBarcode: "隐藏收银员条码",
    manualEntryHint: "默认使用扫码枪；手动输入请点键盘图标。",
    submit: "进入收银",
    submitting: "正在核验授权…",
    cameraScan: "相机扫码",
    offline: "离线登录只使用本 {{device}} 加密保存的收银员缓存。",
    security: "授权票据只保存在设备钥匙串中，不会显示在此页面。",
    runtimeNotReady: "POS 终端尚未就绪，请完成设备审批或重试启动。",
    locked: "此 POS 终端已被服务端策略锁定。",
    barcodeRequired: "请输入或扫描收银员条码。",
    rejected: "收银员登录未获批准，请检查条码或联系管理员。",
    emergencyClockRollback:
      "系统时间早于可信时间，请联网校时后再重试紧急登录。",
    emergencyExpired: "紧急登录二维码已过期或尚未生效。",
    emergencyWrongStore: "紧急登录二维码不属于当前门店。",
    emergencyKeyUnknown: "紧急登录签名密钥不可用，请联网刷新安全密钥。",
    emergencyInvalid: "紧急登录二维码无效。",
    networkCheck: "网络检测",
    bleScanner: "蓝牙扫码枪",
    remoteAssist: "远程协助",
    remoteAssistNeedsAttention: "需要配置",
    backToEntry: "返回首页",
  },
};

// 「本 iPad」按设备换称呼：iPad 上原文不变，安卓平板显示「本平板」。设备类型在进程内固定，模块加载时换一次即可。
const copy: Record<"en" | "zh", LoginCopy> = {
  en: fillCopyRecord(rawCopy.en, "en"),
  zh: fillCopyRecord(rawCopy.zh, "zh"),
};

export type CashierLoginVersionInfo = Readonly<{
  appVersion: string;
  buildNumber: string;
  runtimeVersion: string;
  otaVersion: string;
}>;

const DEFAULT_VERSION_INFO: CashierLoginVersionInfo = Object.freeze({
  appVersion: "unknown",
  buildNumber: "unknown",
  runtimeVersion: "unknown",
  otaVersion: "embedded",
});

export function CashierLoginScreen({
  attendanceQr = null,
  cameraScanner = null,
  controller,
  language = "zh",
  onLoginDiagnostic,
  onBackToEntry,
  onManualInputFocusChange,
  onOpenBleScanner,
  onOpenNetworkCheck,
  onOpenRemoteAssist,
  onSwitchLanguage,
  onSuccess,
  remoteAssistNeedsAttention = false,
  remoteAssistOpen = false,
  runtime,
  versionInfo = DEFAULT_VERSION_INFO,
}: Readonly<{
  /**
   * 员工打卡二维码（路由在登录页聚焦时创建、失焦时销毁）。不传或为 null 时左栏保持原来的品牌介绍；
   * 设备还没授权 / 终端未就绪时也不显示，避免在没有设备身份时展示考勤区。
   */
  attendanceQr?: AttendanceQrDisplaySource | null;
  /** 扫码路由器：传了才显示「相机扫码」按钮。扫到的码走与条码框相同的 submit，不另写登录逻辑。 */
  cameraScanner?: CameraScannerPort | null;
  controller?: CashierLoginController;
  language?: string;
  /** 扫码登录被拒、或原生与 JS 输入错位后才成功时回调脱敏诊断（不含条码内容），由路由写进中心日志。 */
  onLoginDiagnostic?(diagnostic: CashierLoginDiagnostic): void;
  onManualInputFocusChange?(focused: boolean): void;
  /** 回到首页（「收银 / 订货」两个入口）；不传则不显示按钮。 */
  onBackToEntry?(): void;
  /** 打开蓝牙扫码枪面板（配对 / 连接 / 测试）；登录前就能用。原生包不带 BLE 服务时不传，按钮不显示。 */
  onOpenBleScanner?(): void;
  /** 打开只读网络检测页；登录前就能用，不受终端就绪状态限制。 */
  onOpenNetworkCheck?(): void;
  /** 打开「远程协助」对话框；登录前就能用。只在安卓平板、原生带远程协助模块时传，不传则不显示按钮。 */
  onOpenRemoteAssist?(): void;
  onSwitchLanguage?: () => void;
  onSuccess(): void;
  /** 远程协助确定还没配好：按钮右上角挂小黄点，读屏标签追加「需要配置」。 */
  remoteAssistNeedsAttention?: boolean;
  /** 路由层的远程协助对话框是否开着；从开变关时把焦点拉回条码框，下一枪照常进框。 */
  remoteAssistOpen?: boolean;
  runtime: CashierLoginRuntime;
  versionInfo?: CashierLoginVersionInfo;
}>) {
  usePosThemeVersion();
  const store = useCashierLoginStore;
  const defaultController = useMemo(
    () => new CashierLoginController(store.getState()),
    [store],
  );
  const activeController = controller ?? defaultController;
  const barcodeRef = useRef<TextInput>(null);
  const keyboardRequestedRef = useRef(false);
  const manualInputActiveRef = useRef(false);
  // 条码框此刻是否真的有焦点：只认原生回来的 onFocus / onBlur 事件，不认 focus() 调用。
  const barcodeFocusedRef = useRef(false);
  const focusRestoreCheckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const manualInputFocusChangeRef = useRef(onManualInputFocusChange);
  manualInputFocusChangeRef.current = onManualInputFocusChange;
  const submittingRef = useRef(false);
  const keyboardRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  // 关键：条码输入框是「非受控」的，JS 从不回写 value。RN 新架构下受控 TextInput 的回写 / 清空
  // 要带 JS 侧事件计数，USB 扫码枪敲字比 JS 处理快时计数对不上，原生会静默丢弃这次写入，
  // JS 却以为已清空，下一枪就和残留拼成错码（服务端表现为「收银员条码无效」）。
  // 现在以原生回传文本为准：记住已提交过的原生前缀，每次只取其后新增的部分（同 #1400 隐藏扫码框）。
  // barcode 只是「原生文本中未提交部分」的显示镜像，用于样式与诊断，不再作为提交来源。
  const [barcode, setBarcode] = useState("");
  const nativeTextRef = useRef("");
  const consumedTextRef = useRef("");
  const previousSubmittedRef = useRef<string | null>(null);
  const inputTraceRef = useRef({ firstAt: 0, lastAt: 0, maxGapMs: 0, changes: 0 });
  const onLoginDiagnosticRef = useRef(onLoginDiagnostic);
  onLoginDiagnosticRef.current = onLoginDiagnostic;
  const [barcodeVisible, setBarcodeVisible] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restoreScannerFocusAfterFailure, setRestoreScannerFocusAfterFailure] =
    useState(false);
  const [showSoftInputOnFocus, setShowSoftInputOnFocus] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  // 安卓平板：USB / 蓝牙扫码枪被系统当作实体键盘，系统软键盘不会弹出；
  // 手输改用 App 内键盘，键盘面板直接改这份草稿（不经过系统输入法，也不碰下面非受控的原生输入框）。
  const manualKeyboard = usePosManualKeyboard();
  const [manualDraft, setManualDraft] = useState("");
  const locale = language.toLowerCase().startsWith("zh") ? "zh" : "en";
  const text = copy[locale];
  const blocked = !isCashierLoginRuntimeReady(runtime);
  const attendanceQrState = useAttendanceQrState(blocked ? null : attendanceQr);

  const clearKeyboardRefreshTimer = useCallback((): void => {
    if (keyboardRefreshTimerRef.current === null) return;
    clearTimeout(keyboardRefreshTimerRef.current);
    keyboardRefreshTimerRef.current = null;
  }, []);

  const resetToScannerMode = useCallback((): void => {
    clearKeyboardRefreshTimer();
    keyboardRequestedRef.current = false;
    setShowSoftInputOnFocus(false);
  }, [clearKeyboardRefreshTimer]);

  const requestManualKeyboard = (): void => {
    if (manualKeyboard.supported) {
      toggleManualKeyboard();
      return;
    }
    keyboardRequestedRef.current = true;
    if (!showSoftInputOnFocus) {
      setShowSoftInputOnFocus(true);
      return;
    }
    // 键盘被手动收起但输入仍聚焦时，先回到扫码模式再刷新原生输入视图。
    setShowSoftInputOnFocus(false);
  };

  const toggleManualKeyboard = (): void => {
    setManualDraft("");
    if (manualKeyboard.visible) {
      manualKeyboard.close();
      return;
    }
    // 释放可见输入框的焦点并通知路由：此后扫码枪的整码由路由层的 HID 捕获接收并登录，
    // 与 App 内键盘互不影响；收起键盘后输入框重新挂载并自动聚焦，回到原来的扫码状态。
    barcodeRef.current?.blur();
    handleBarcodeBlur();
    manualKeyboard.open();
  };

  const notifyManualInputFocused = (): void => {
    barcodeFocusedRef.current = true;
    if (manualInputActiveRef.current) return;
    manualInputActiveRef.current = true;
    manualInputFocusChangeRef.current?.(true);
  };

  /** 可见条码框不再接扫码：通知路由层启用隐藏扫码捕获，由它接下一枪。 */
  const releaseManualInput = (): void => {
    if (!manualInputActiveRef.current) return;
    manualInputActiveRef.current = false;
    manualInputFocusChangeRef.current?.(false);
  };

  const clearFocusRestoreCheck = (): void => {
    if (focusRestoreCheckTimerRef.current === null) return;
    clearTimeout(focusRestoreCheckTimerRef.current);
    focusRestoreCheckTimerRef.current = null;
  };

  const handleBarcodeBlur = (): void => {
    barcodeFocusedRef.current = false;
    resetToScannerMode();
    // 核验期间失焦（如点了别处）先不交出扫码：成功会直接离开本页；
    // 失败由下面的恢复逻辑拉回焦点，拉不回再交给隐藏扫码捕获。
    if (submittingRef.current) return;
    releaseManualInput();
  };

  useEffect(() => {
    if (showSoftInputOnFocus || !keyboardRequestedRef.current) return;
    keyboardRefreshTimerRef.current = setTimeout(() => {
      keyboardRefreshTimerRef.current = null;
      setShowSoftInputOnFocus(true);
    }, 0);
    return clearKeyboardRefreshTimer;
  }, [clearKeyboardRefreshTimer, showSoftInputOnFocus]);

  useEffect(() => {
    if (!showSoftInputOnFocus || !keyboardRequestedRef.current) return;
    keyboardRequestedRef.current = false;
    barcodeRef.current?.focus();
  }, [showSoftInputOnFocus]);

  useEffect(
    () => () => {
      clearKeyboardRefreshTimer();
      if (focusRestoreCheckTimerRef.current !== null) {
        clearTimeout(focusRestoreCheckTimerRef.current);
        focusRestoreCheckTimerRef.current = null;
      }
      if (!manualInputActiveRef.current) return;
      manualInputActiveRef.current = false;
      manualInputFocusChangeRef.current?.(false);
    },
    [clearKeyboardRefreshTimer],
  );

  // 远程协助对话框关上后，复用下面「被拒后拉回焦点」的同一套逻辑（含拉不回时交给隐藏扫码捕获的兜底），
  // 不另写一份焦点处理，免得两条路径对 12-09 那次「焦点跳到顶栏」的修复各管各的。
  const remoteAssistWasOpenRef = useRef(remoteAssistOpen);
  useEffect(() => {
    const wasOpen = remoteAssistWasOpenRef.current;
    remoteAssistWasOpenRef.current = remoteAssistOpen;
    if (wasOpen && !remoteAssistOpen) setRestoreScannerFocusAfterFailure(true);
  }, [remoteAssistOpen]);

  useEffect(() => {
    if (!restoreScannerFocusAfterFailure || submitting || blocked) {
      return;
    }
    setRestoreScannerFocusAfterFailure(false);
    resetToScannerMode();
    // 提交时的 clear() 可能被原生丢弃（非受控框），核验期间连读的残码也会留在框里；
    // 若原生里仍只有已提交 / 已作废的内容，补一次清空。
    if (
      nativeTextRef.current.length > 0 &&
      nativeTextRef.current === consumedTextRef.current
    ) {
      barcodeRef.current?.clear();
    }
    barcodeRef.current?.setNativeProps({ showSoftInputOnFocus: false });
    // 核验期间条码框保持可编辑，正常情况下焦点一直在框里，下一枪直接进框，不用再拉。
    if (barcodeFocusedRef.current) return;
    barcodeRef.current?.focus();
    // 兜底（2026-12-09 0256 实测）：安卓上焦点一旦被顶栏按钮拿走，focus() 可能落空，
    // 页面又以为条码框在用、不启用隐藏扫码捕获，之后每一枪都无处可去。
    // 下一轮仍没收到 onFocus，就把扫码交给隐藏捕获，保证下一枪有人接。
    if (focusRestoreCheckTimerRef.current !== null) {
      clearTimeout(focusRestoreCheckTimerRef.current);
    }
    focusRestoreCheckTimerRef.current = setTimeout(() => {
      focusRestoreCheckTimerRef.current = null;
      if (barcodeFocusedRef.current || !manualInputActiveRef.current) return;
      manualInputActiveRef.current = false;
      manualInputFocusChangeRef.current?.(false);
    }, FOCUS_RESTORE_CHECK_MS);
  }, [
    blocked,
    resetToScannerMode,
    restoreScannerFocusAfterFailure,
    submitting,
  ]);

  /** 原生文本里尚未提交的部分；原生已被清空（不再以已提交前缀开头）时整段都算新输入。 */
  const pendingTextOf = (nativeText: string): string => {
    const consumed = consumedTextRef.current;
    if (!nativeText.startsWith(consumed)) {
      consumedTextRef.current = "";
      return nativeText;
    }
    return nativeText.slice(consumed.length);
  };

  const handleBarcodeChange = (nextValue: string): void => {
    // 收到变化事件说明原生内容确实变了；不比已提交前缀长，只能是原生已清空后重新输入。
    if (nextValue.length <= consumedTextRef.current.length) {
      consumedTextRef.current = "";
    }
    nativeTextRef.current = nextValue;
    // 核验期间条码框保持可编辑（保住扫码焦点），这时进来的字（同一枪连读的剩余数字，或核验中又扫的一枪）
    // 一律记为已提交作废，免得登录失败后留在框里，被当成新条码提交或拼进下一枪。
    if (submittingRef.current) {
      consumedTextRef.current = nextValue;
      return;
    }
    const pending = pendingTextOf(nextValue);
    // 记录本次输入节奏，供诊断判断「一枪是否被拆成多段送达」。
    const now = Date.now();
    const trace = inputTraceRef.current;
    if (pending.length === 0 || trace.changes === 0) {
      inputTraceRef.current = { firstAt: now, lastAt: now, maxGapMs: 0, changes: 1 };
    } else {
      inputTraceRef.current = {
        firstAt: trace.firstAt,
        lastAt: now,
        maxGapMs: Math.max(trace.maxGapMs, now - trace.lastAt),
        changes: trace.changes + 1,
      };
    }
    setBarcode(pending);
  };

  const submit = async (
    trigger: CashierLoginTrigger,
    nativeText?: string,
    detachedText?: string,
  ) => {
    if (submittingRef.current || blocked) {
      setError(blocked ? readinessError(runtime, text) : error);
      return;
    }
    setError(null);
    // 开始提交就收起相机：相机开着时扫码枪也可能先扫到，免得同一个人再被相机交一次码。
    setCameraOpen(false);
    // detachedText 不为 undefined = 来自 App 内键盘的草稿或相机：与原生输入框无关，不动原生文本 / 已提交前缀。
    const fromDetachedInput = detachedText !== undefined;
    // 回车以 onSubmitEditing 带回的原生全文为准；按钮 / 停顿自动提交没有事件，用最近一次原生回传文本。
    const fullNativeText = fromDetachedInput
      ? ""
      : (nativeText ?? nativeTextRef.current);
    if (!fromDetachedInput) nativeTextRef.current = fullNativeText;
    const pendingText = fromDetachedInput
      ? detachedText
      : pendingTextOf(fullNativeText);
    // 扫码枪一码连读两遍时只取第一遍；应用内键盘是逐键手输、相机一次只交一个整码，不做处理。
    const submittedBarcode = fromDetachedInput
      ? pendingText
      : collapseRepeatedCashierScan(pendingText);
    const trace = inputTraceRef.current;
    const inputTrace = {
      nativeTextLength: fullNativeText.length,
      staleNativePrefixLength: fromDetachedInput
        ? 0
        : fullNativeText.length - pendingText.length,
      repeatedReadLength: pendingText.length - submittedBarcode.length,
      jsMirrorMatched: fromDetachedInput || barcode === pendingText,
      inputDurationMs: trace.changes > 0 ? Math.max(0, Date.now() - trace.firstAt) : 0,
      maxCharacterGapMs: trace.maxGapMs,
      changeEvents: trace.changes,
    };
    // 先同步记为已提交：同一次回车重复到达时第二次取到空串；再尽力清空原生输入框，
    // 被原生丢弃也无妨，下一枪按差量只取新增部分，不会和这次拼接。
    if (!fromDetachedInput) consumedTextRef.current = fullNativeText;
    inputTraceRef.current = { firstAt: 0, lastAt: 0, maxGapMs: 0, changes: 0 };
    if (fullNativeText) barcodeRef.current?.clear();
    setBarcode("");
    setManualDraft("");
    setBarcodeVisible(false);
    const previousSubmitted = previousSubmittedRef.current;
    previousSubmittedRef.current = submittedBarcode.trim();
    clearFocusRestoreCheck();
    submittingRef.current = true;
    setSubmitting(true);
    try {
      await activeController.login(submittedBarcode, runtime);
      if (
        inputTrace.staleNativePrefixLength > 0 ||
        inputTrace.repeatedReadLength > 0 ||
        !inputTrace.jsMirrorMatched
      ) {
        // 成功但原生与 JS 已错位，或去掉了连读的第二遍：说明修复兜住了问题，留一条记录便于现场核实。
        onLoginDiagnosticRef.current?.(
          buildCashierLoginDiagnostic({
            outcome: "accepted-after-mismatch",
            trigger,
            submitted: submittedBarcode,
            previousSubmitted,
            error: null,
            trace: inputTrace,
          }),
        );
      }
      onSuccess();
    } catch (nextError: unknown) {
      // 空框点按钮只是操作提示，不是扫码问题，不写诊断。
      const emptyButtonPress =
        trigger === "button" &&
        nextError instanceof CashierLoginError &&
        nextError.code === "BARCODE_REQUIRED";
      if (!emptyButtonPress) onLoginDiagnosticRef.current?.(
        buildCashierLoginDiagnostic({
          outcome: "rejected",
          trigger,
          submitted: submittedBarcode,
          previousSubmitted,
          error: nextError,
          trace: inputTrace,
        }),
      );
      setError(errorText(nextError, text));
      setRestoreScannerFocusAfterFailure(true);
      Keyboard.dismiss();
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  // 页面登录大按钮和 App 内键盘的登录键共用：键盘打开时原生输入框已卸载，内容只在键盘草稿里，必须提交草稿。
  const submitFromButton = (): void => {
    void submit(
      "button",
      undefined,
      manualKeyboard.visible ? manualDraft : undefined,
    );
  };

  const openCameraScanner = (): void => {
    // 只在系统软键盘开着时收键盘（免得盖住取景框）；扫码模式下不动焦点，
    // 关掉相机后条码框仍拿着焦点，扫码枪下一枪直接进框。
    if (showSoftInputOnFocus) Keyboard.dismiss();
    setError(null);
    setCameraOpen(true);
  };

  const closeCameraScanner = (): void => {
    setCameraOpen(false);
    // 扫到码时弹窗先交码再关闭，此时登录已在提交：失败由 submit 负责拉回焦点，成功会离开本页。
    // 其余情况（取消、相机打不开）复用同一套焦点恢复，保证扫码枪下一枪有人接。
    if (!submittingRef.current) setRestoreScannerFocusAfterFailure(true);
  };

  const inputLocked = submitting || blocked;

  return (
    <PosScreenFrame
      language={locale}
      {...(onSwitchLanguage ? { onSwitchLanguage } : {})}
      // 登录前不允许跳去其他页面，这一页不显示左侧栏。
      rail="none"
    >
      <View style={styles.page} testID="cashier-login-page">
        {/* 左侧深色品牌区：Logo、眉标、标题、说明；安全提示和版本信息压在底部。 */}
        <View style={styles.brandPanel}>
          {attendanceQrState ? (
            // 有考勤码：品牌区收成一行放在顶上，腾出位置给「员工打卡」大码；
            // 右侧收银员登录表单不受影响。
            <>
              <View style={styles.brandHeaderCompact}>
                <Image
                  accessibilityIgnoresInvertColors
                  accessible={false}
                  resizeMode="contain"
                  source={require("../../../assets/icon.png")}
                  style={styles.brandMarkCompact}
                />
                <View style={styles.brandHeaderCopy}>
                  <Text style={styles.eyebrowCompact}>{text.eyebrow}</Text>
                  <Text numberOfLines={1} style={styles.titleCompact}>
                    {text.title}
                  </Text>
                </View>
              </View>
              <AttendanceQrLoginCard
                language={locale}
                state={attendanceQrState}
              />
            </>
          ) : (
            <>
              <Image
                accessibilityIgnoresInvertColors
                accessible={false}
                resizeMode="contain"
                source={require("../../../assets/icon.png")}
                style={styles.brandMark}
              />
              <Text style={styles.eyebrow}>{text.eyebrow}</Text>
              <Text style={styles.title}>{text.title}</Text>
              <Text style={styles.subtitle}>{text.subtitle}</Text>
            </>
          )}
          <View style={styles.brandSpacer} />
          <View style={styles.securityNote}>
            <MaterialCommunityIcons
              accessible={false}
              color={posColors.onInverse}
              name="shield-lock-outline"
              size={20}
              style={styles.securityIcon}
            />
            <View style={styles.securityCopy}>
              <Text style={styles.securityText}>{text.security}</Text>
              <Text style={styles.securityText}>{text.offline}</Text>
            </View>
          </View>
          <Text
            numberOfLines={1}
            pointerEvents="none"
            selectable={false}
            style={styles.versionInfo}
            testID="cashier-login-version-info"
          >
            {`Version ${versionInfo.appVersion} · Build ${versionInfo.buildNumber} · Runtime: ${versionInfo.runtimeVersion} · OTA: ${versionInfo.otaVersion}`}
          </Text>
        </View>

        {/* 右侧表单：条码输入留在键盘感知滚动容器内，手动键盘弹出时能把输入框滚出来。 */}
        <View style={styles.formColumn}>
          <PosKeyboardAwareScrollView
            contentContainerStyle={styles.formPanelContent}
            showsVerticalScrollIndicator={false}
            style={styles.formPanel}
            testID="cashier-login-keyboard-scroll"
          >
            <View style={styles.scanPrompt}>
              <MaterialCommunityIcons
                accessible={false}
                color={posColors.accent}
                name="barcode-scan"
                size={84}
              />
              <Text accessibilityRole="header" style={styles.scanTitle}>
                {text.scanTitle}
              </Text>
              <Text style={styles.scanHint}>{text.manualEntryHint}</Text>
            </View>

            <View>
              <Text style={styles.inputLabel}>{text.inputLabel}</Text>
              <View style={styles.inputRow}>
                <View style={styles.inputContainer}>
                  {manualKeyboard.visible ? (
                    // App 内键盘模式：用只读展示框代替原生输入框，草稿由键盘面板维护。
                    <View
                      style={[
                        styles.input,
                        styles.manualDraftBox,
                        inputLocked && styles.inputDisabled,
                      ]}
                      testID="cashier-login-manual-draft"
                    >
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.manualDraftText,
                          manualDraft.length === 0 && styles.manualDraftPlaceholder,
                          manualDraft.length > 0 && styles.inputFilled,
                          manualDraft.length > 0 &&
                            !barcodeVisible &&
                            styles.inputMasked,
                          inputLocked && styles.manualDraftTextDisabled,
                        ]}
                      >
                        {manualDraft.length === 0
                          ? text.inputHint
                          : barcodeVisible
                            ? manualDraft
                            : "\u2022".repeat(manualDraft.length)}
                      </Text>
                    </View>
                  ) : (
                    <PosKeyboardAwareTextInput
                      ref={barcodeRef}
                      accessibilityLabel={text.inputLabel}
                      autoFocus
                      autoCapitalize="characters"
                      // 蓝牙扫码枪不带回车时按扫码节奏自动提交（等效回车，对齐手持）；手动输入间隔大，不触发。
                      // 不启用 mediumSpeedHidSubmit：iPad 蓝牙 HID 连发很快，且软键盘手输不应被慢速判定误提交。
                      autoSubmitOnScanIdle
                      // 员工码是纯数字：iPad 软键盘默认停在数字层（仍可切到字母）。
                      // 安卓不能设：数字键盘会让系统过滤掉字母，扫码枪扫紧急登录码会丢字；安卓手输走下面的 App 内键盘。
                      keyboardType={
                        Platform.OS === "ios"
                          ? "numbers-and-punctuation"
                          : "default"
                      }
                      autoCorrect={false}
                      // 核验期间不能设成不可编辑：安卓会把焦点交给顶栏按钮且拉不回来，
                      // 登录被拒后扫码再也进不了框（2026-12-09 0256）。核验中进来的字在 handleBarcodeChange 里作废。
                      editable={!blocked}
                      onBlur={handleBarcodeBlur}
                      onChangeText={handleBarcodeChange}
                      onFocus={notifyManualInputFocused}
                      // 有事件 = 真实回车（USB 枪回车后缀 / 键盘），取原生全文；无事件 = 扫码节奏停顿自动提交。
                      onSubmitEditing={(event) =>
                        void submit(
                          event?.nativeEvent ? "enter" : "scan-idle",
                          event?.nativeEvent?.text,
                        )
                      }
                      placeholder={text.inputHint}
                      placeholderTextColor={posColors.placeholder}
                      returnKeyType="go"
                      secureTextEntry={!barcodeVisible}
                      showSoftInputOnFocus={showSoftInputOnFocus}
                      style={[
                        styles.input,
                        // 占位提示用正文字号；有内容后放大，遮罩圆点再拉开间距便于数位数。
                        barcode.length > 0 && styles.inputFilled,
                        barcode.length > 0 && !barcodeVisible && styles.inputMasked,
                        inputLocked && styles.inputDisabled,
                      ]}
                      submitBehavior="submit"
                      testID="cashier-login-barcode"
                      // 不传 value：非受控，见 nativeTextRef 处注释。
                    />
                  )}
                  <View pointerEvents="none" style={styles.inputIcon}>
                    <MaterialCommunityIcons
                      accessible={false}
                      color={inputLocked ? posColors.disabledInk : posColors.ink}
                      name="account-key-outline"
                      size={32}
                    />
                  </View>
                </View>
                <PosPressable
                  accessibilityLabel={
                    barcodeVisible ? text.hideBarcode : text.showBarcode
                  }
                  accessibilityRole="button"
                  accessibilityState={{ disabled: inputLocked }}
                  disabled={inputLocked}
                  onPress={() => setBarcodeVisible((visible) => !visible)}
                  sound="navigate"
                  style={({ pressed }) => [
                    styles.squareKey,
                    inputLocked && styles.squareKeyDisabled,
                    pressed && !inputLocked && styles.pressed,
                  ]}
                  testID="cashier-login-toggle-barcode-visibility"
                >
                  <MaterialCommunityIcons
                    accessible={false}
                    color={inputLocked ? posColors.disabledInk : posColors.ink}
                    name={barcodeVisible ? "eye-off-outline" : "eye-outline"}
                    size={32}
                  />
                </PosPressable>
                <PosPressable
                  accessibilityLabel={text.keyboard}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: inputLocked }}
                  disabled={inputLocked}
                  onPress={requestManualKeyboard}
                  sound="navigate"
                  style={({ pressed }) => [
                    styles.squareKey,
                    inputLocked && styles.squareKeyDisabled,
                    pressed && !inputLocked && styles.pressed,
                  ]}
                  testID="cashier-login-show-keyboard"
                >
                  <MaterialCommunityIcons
                    accessible={false}
                    color={inputLocked ? posColors.disabledInk : posColors.ink}
                    name="keyboard-outline"
                    size={32}
                    testID="cashier-login-keyboard-icon"
                  />
                </PosPressable>
              </View>
              {/* 出错提示紧跟在输入框下方，扫码后不用移开视线。 */}
              {error ? (
                <View
                  accessibilityRole="alert"
                  style={styles.errorBanner}
                  testID="cashier-login-error"
                >
                  <MaterialCommunityIcons
                    accessible={false}
                    color={posColors.red}
                    name="alert-circle-outline"
                    size={24}
                  />
                  <Text style={styles.errorText}>{error}</Text>
                </View>
              ) : null}
            </View>

            <View style={styles.primaryActions}>
              <PosButton
                disabled={blocked}
                icon="login"
                label={submitting ? text.submitting : text.submit}
                loading={submitting}
                onPress={submitFromButton}
                size="primary"
                style={styles.submitButton}
                testID="cashier-login-submit"
                tone="primary"
              />
              {cameraScanner ? (
                // 与主按钮同一行、等高：不占表单高度，字号小一档，不和主操作抢。
                <PosButton
                  disabled={inputLocked}
                  icon="camera-outline"
                  label={text.cameraScan}
                  onPress={openCameraScanner}
                  size="large"
                  sound="navigate"
                  style={styles.cameraButton}
                  testID="cashier-login-camera-scan"
                  tone="secondary"
                />
              ) : null}
            </View>
            {onOpenNetworkCheck || onOpenBleScanner || onOpenRemoteAssist || onBackToEntry ? (
              // 次要入口横排一行、等分宽度，与上面的条码框和主按钮同宽；原先各自居中竖排成一根窄柱子。
              <View style={styles.secondaryActions}>
                {onOpenNetworkCheck ? (
                  <PosButton
                    disabled={submitting}
                    icon="access-point-network"
                    label={text.networkCheck}
                    numberOfLines={2}
                    onPress={onOpenNetworkCheck}
                    size="medium"
                    sound="navigate"
                    style={styles.secondaryActionButton}
                    testID="cashier-login-network-check"
                    tone="quiet"
                  />
                ) : null}
                {onOpenBleScanner ? (
                  <PosButton
                    disabled={submitting}
                    icon="barcode-scan"
                    label={text.bleScanner}
                    numberOfLines={2}
                    onPress={onOpenBleScanner}
                    size="medium"
                    sound="navigate"
                    style={styles.secondaryActionButton}
                    testID="cashier-login-ble-scanner"
                    tone="quiet"
                  />
                ) : null}
                {onOpenRemoteAssist ? (
                  // 外面包一层只为挂右上角黄点（PosButton 不带角标）；等分宽度的规则放在外层，按钮随外层撑满。
                  <View style={[styles.secondaryActionButton, styles.secondaryActionSlot]}>
                    <PosButton
                      accessibilityLabel={
                        remoteAssistNeedsAttention
                          ? `${text.remoteAssist}${locale === "zh" ? "，" : ", "}${text.remoteAssistNeedsAttention}`
                          : text.remoteAssist
                      }
                      disabled={submitting}
                      icon="headset"
                      label={text.remoteAssist}
                      numberOfLines={2}
                      onPress={onOpenRemoteAssist}
                      size="medium"
                      sound="navigate"
                      testID="cashier-login-remote-assist"
                      tone="quiet"
                    />
                    {remoteAssistNeedsAttention ? (
                      <View
                        accessible={false}
                        pointerEvents="none"
                        style={styles.attentionDot}
                        testID="cashier-login-remote-assist-attention"
                      />
                    ) : null}
                  </View>
                ) : null}
                {onBackToEntry ? (
                  <PosButton
                    disabled={submitting}
                    icon="home-outline"
                    label={text.backToEntry}
                    numberOfLines={2}
                    onPress={onBackToEntry}
                    size="medium"
                    sound="navigate"
                    style={styles.secondaryActionButton}
                    testID="cashier-login-back-to-entry"
                    tone="quiet"
                  />
                ) : null}
              </View>
            ) : null}
          </PosKeyboardAwareScrollView>
          {manualKeyboard.visible ? (
            <PosManualKeyboardDock
              defaultLayout="number"
              disabled={inputLocked}
              locale={locale}
              onClose={manualKeyboard.close}
              onEditKey={(key) =>
                setManualDraft((draft) => applyManualKeyboardKey(draft, key))
              }
              onSubmit={submitFromButton}
              submitLabel={text.submit}
              testID="cashier-login-manual-keyboard"
            />
          ) : null}
        </View>
      </View>
      {cameraOpen && cameraScanner ? (
        // 打开时才挂载：每次都重新读取相机权限，去系统设置里允许后回来再点就能用。
        <CameraScannerModal
          allowCameraSwitch
          context="cashier-login"
          onClose={closeCameraScanner}
          onScan={(value) => void submit("camera", undefined, value)}
          scanner={cameraScanner}
          visible
        />
      ) : null}
    </PosScreenFrame>
  );
}

/** 设备已授权且终端就绪（含离线就绪）、未被服务端锁定：登录页才显示考勤码，路由才创建它。 */
export function isCashierLoginRuntimeReady(
  runtime: CashierLoginRuntime,
): boolean {
  return (
    (runtime.state.phase === "ready" ||
      runtime.state.phase === "ready-offline") &&
    runtime.state.device !== "locked" &&
    runtime.services !== null
  );
}

function readinessError(runtime: CashierLoginRuntime, text: LoginCopy): string {
  return runtime.state.phase === "locked" || runtime.state.device === "locked"
    ? text.locked
    : text.runtimeNotReady;
}

function errorText(error: unknown, text: LoginCopy): string {
  if (error instanceof CashierLoginError) {
    switch (error.code) {
      case "BARCODE_REQUIRED":
        return text.barcodeRequired;
      case "DEVICE_LOCKED":
        return text.locked;
      case "RUNTIME_NOT_READY":
        return text.runtimeNotReady;
    }
  }
  if (error instanceof HbposApiError) {
    switch (error.code) {
      case "EMERGENCY_CLOCK_ROLLBACK":
        return text.emergencyClockRollback;
      case "EMERGENCY_TOKEN_EXPIRED":
      case "EMERGENCY_TOKEN_NOT_ACTIVE":
        return text.emergencyExpired;
      case "EMERGENCY_TOKEN_WRONG_STORE":
        return text.emergencyWrongStore;
      case "EMERGENCY_TOKEN_KEY_UNKNOWN":
        return text.emergencyKeyUnknown;
      default:
        if (error.code?.startsWith("EMERGENCY_")) {
          return text.emergencyInvalid;
        }
    }
  }
  return text.rejected;
}

/** 条码输入框与右侧方键的统一高度。 */
const BARCODE_FIELD_HEIGHT = 76;
// 登录失败后拉回条码框焦点，等这么久仍没收到 onFocus 就交给隐藏扫码捕获；正常 1～2 帧内就会聚焦。
const FOCUS_RESTORE_CHECK_MS = 250;

const styles = createPosStyles((colors) => ({
  page: {
    flex: 1,
    flexDirection: "row",
    gap: 12,
    minHeight: 0,
    padding: 12,
  },
  brandPanel: {
    backgroundColor: colors.inverseSurface,
    borderRadius: 14,
    flexBasis: 440,
    flexGrow: 0,
    flexShrink: 1,
    gap: 14,
    paddingHorizontal: 32,
    paddingVertical: 34,
  },
  brandMark: {
    borderRadius: 18,
    height: 76,
    width: 76,
  },
  eyebrow: {
    color: colors.onInverse,
    fontSize: 14,
    fontWeight: "900",
    letterSpacing: 2,
    opacity: 0.72,
  },
  title: {
    color: colors.onInverse,
    fontSize: 34,
    fontWeight: "900",
    lineHeight: 42,
  },
  subtitle: {
    color: colors.onInverse,
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 23,
    opacity: 0.82,
  },
  brandHeaderCompact: {
    alignItems: "center",
    borderBottomColor: "rgba(255,255,255,0.12)",
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: 12,
    paddingBottom: 14,
  },
  brandHeaderCopy: { flex: 1, minWidth: 0 },
  brandMarkCompact: {
    borderRadius: 12,
    height: 46,
    width: 46,
  },
  eyebrowCompact: {
    color: colors.onInverse,
    fontSize: 12,
    fontWeight: "900",
    letterSpacing: 2,
    opacity: 0.7,
  },
  titleCompact: {
    color: colors.onInverse,
    fontSize: 18,
    fontWeight: "900",
    marginTop: 2,
  },
  brandSpacer: { flex: 1, minHeight: 8 },
  securityNote: {
    alignItems: "flex-start",
    backgroundColor: colors.chromeChip,
    borderRadius: 10,
    flexDirection: "row",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  securityIcon: { opacity: 0.82 },
  securityCopy: { flex: 1, minWidth: 0 },
  securityText: {
    color: colors.onInverse,
    fontSize: 13,
    fontWeight: "600",
    lineHeight: 20,
    opacity: 0.82,
  },
  versionInfo: {
    color: colors.onInverse,
    fontSize: 12,
    fontVariant: ["tabular-nums"],
    fontWeight: "600",
    opacity: 0.6,
  },
  formColumn: { flex: 1, minHeight: 0, minWidth: 0 },
  formPanel: {
    flex: 1,
    minWidth: 0,
  },
  formPanelContent: {
    flexGrow: 1,
    gap: 14,
    justifyContent: "center",
    paddingHorizontal: 56,
    paddingVertical: 12,
  },
  scanPrompt: { alignItems: "center" },
  scanTitle: {
    color: colors.ink,
    fontSize: 26,
    fontWeight: "900",
    marginTop: 4,
    textAlign: "center",
  },
  scanHint: {
    color: colors.mutedInk,
    fontSize: 13,
    fontWeight: "600",
    marginTop: 6,
    textAlign: "center",
  },
  inputLabel: {
    color: colors.mutedInk,
    fontSize: 14,
    fontWeight: "800",
    marginBottom: 5,
  },
  inputRow: { flexDirection: "row", gap: 10 },
  inputContainer: { flex: 1, minWidth: 0 },
  input: {
    backgroundColor: colors.surface,
    borderColor: colors.borderStrong,
    borderRadius: 12,
    borderWidth: 2.5,
    color: colors.ink,
    fontSize: 19,
    fontWeight: "600",
    height: BARCODE_FIELD_HEIGHT,
    paddingLeft: 62,
    paddingRight: 18,
  },
  inputFilled: { fontSize: 26, fontWeight: "900" },
  manualDraftBox: { justifyContent: "center" },
  manualDraftText: { color: colors.ink, fontSize: 19, fontWeight: "600" },
  manualDraftPlaceholder: { color: colors.placeholder },
  manualDraftTextDisabled: { color: colors.disabledInk },
  inputMasked: { letterSpacing: 6 },
  inputDisabled: {
    backgroundColor: colors.disabledSurface,
    borderColor: colors.disabledBorder,
    color: colors.disabledInk,
  },
  inputIcon: {
    bottom: 0,
    justifyContent: "center",
    left: 18,
    position: "absolute",
    top: 0,
  },
  squareKey: {
    alignItems: "center",
    backgroundColor: colors.surface,
    borderColor: colors.borderStrong,
    borderRadius: 12,
    borderWidth: 1.5,
    justifyContent: "center",
    minHeight: BARCODE_FIELD_HEIGHT,
    minWidth: BARCODE_FIELD_HEIGHT,
  },
  squareKeyDisabled: {
    backgroundColor: colors.disabledSurface,
    borderColor: colors.disabledBorder,
  },
  pressed: { opacity: 0.72 },
  errorBanner: {
    alignItems: "center",
    backgroundColor: colors.redSoft,
    borderColor: colors.redBorder,
    borderRadius: 10,
    borderWidth: 1.5,
    flexDirection: "row",
    gap: 10,
    marginTop: 10,
    minHeight: posTouch.small,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  errorText: {
    color: colors.red,
    flex: 1,
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 21,
  },
  primaryActions: { flexDirection: "row", gap: 12 },
  submitButton: { flex: 1.8, minWidth: 0 },
  cameraButton: { flex: 1, minWidth: 0 },
  secondaryActions: {
    flexDirection: "row",
    gap: 12,
  },
  // minWidth: 0 让三个按钮严格等分，长英文文案折行而不是把整行撑宽。
  secondaryActionButton: {
    flex: 1,
    minWidth: 0,
  },
  // 远程协助按钮外层：给黄点定位用；按钮本身在里面撑满。
  secondaryActionSlot: { position: "relative" },
  // 「还没配好」的小黄点，位置、大小照设计图（右上角 12px，白边）。
  attentionDot: {
    backgroundColor: colors.yellow,
    borderColor: colors.surface,
    borderRadius: 7,
    borderWidth: 2,
    height: 14,
    position: "absolute",
    right: 10,
    top: 9,
    width: 14,
  },
}));
