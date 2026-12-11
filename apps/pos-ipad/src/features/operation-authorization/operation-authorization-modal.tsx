import { MaterialCommunityIcons } from "@expo/vector-icons";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Modal, StyleSheet, Text, View, type TextInput } from "react-native";

import {
  operationAuthorizationActionCopyKey,
  operationAuthorizationFailureCopyKey,
  operationAuthorizationText,
  resolveOperationAuthorizationLocale,
  type OperationAuthorizationCopyKey,
} from "./operation-authorization-copy";
import type {
  OperationAuthorizationPublicState,
  OperationAuthorizationService,
} from "./operation-authorization-service";

import type { HidScannerRouter } from "@/core/peripherals/scanner";
import { collapseRepeatedCashierScan } from "@/features/cashier-login/cashier-login-repeat-read";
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
import { createPosStyles, posColors, usePosThemeVersion } from "@/ui/theme";

export const OPERATION_AUTHORIZATION_MIN_TOUCH_TARGET = 44;

export type OperationAuthorizationModalService = Pick<
  OperationAuthorizationService,
  "cancel" | "getState" | "submitSupervisorBarcode" | "subscribe"
>;

export type OperationAuthorizationScannerPort = Pick<
  HidScannerRouter,
  "captureSupervisorBarcode"
>;

export function OperationAuthorizationModal({
  locale: localeInput = "zh",
  scanner,
  service,
}: Readonly<{
  locale?: string;
  /** 扫码路由器；必填是为了防止漏接线后蓝牙扫码枪在弹窗里无声失效。没有扫码服务时传 null。 */
  scanner: OperationAuthorizationScannerPort | null;
  service: OperationAuthorizationModalService;
}>) {
  usePosThemeVersion();
  const subscribe = useCallback(
    (notify: () => void) => service.subscribe(() => notify()),
    [service],
  );
  // Service state objects are intentionally ephemeral; cache equal snapshots so
  // useSyncExternalStore sees a stable value between real state transitions.
  const getSnapshot = useMemo(() => {
    let cached = service.getState();
    return () => {
      const next = service.getState();
      if (!samePublicState(cached, next)) cached = next;
      return cached;
    };
  }, [service]);
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const locale = resolveOperationAuthorizationLocale(localeInput);
  const t = useCallback(
    (
      key: OperationAuthorizationCopyKey,
      values?: Readonly<Record<string, string | number>>,
    ) => operationAuthorizationText(locale, key, values),
    [locale],
  );
  const inputRef = useRef<TextInput>(null);
  const keyboardRequestedRef = useRef(false);
  const keyboardRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const submittingRef = useRef(false);
  const submissionGenerationRef = useRef(0);
  const [barcode, setBarcode] = useState("");
  const [feedbackKey, setFeedbackKey] =
    useState<OperationAuthorizationCopyKey | null>(null);
  const [showSoftInputOnFocus, setShowSoftInputOnFocus] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // 安卓平板插着扫码枪时系统不弹软键盘：手输改用 App 内键盘，直接改下面受控的 barcode。
  const manualKeyboard = usePosManualKeyboard();
  const closeManualKeyboard = manualKeyboard.close;
  const awaiting = state.kind === "awaiting-supervisor";
  const verifying = awaiting && (state.verifying || submitting);
  const actionId = awaiting ? state.actionId : null;
  const actionCopyKey = awaiting
    ? operationAuthorizationActionCopyKey(state.action, state.screen)
    : null;
  let actionLabel = "";
  if (awaiting) actionLabel = actionCopyKey ? t(actionCopyKey) : state.action;

  const focusScanner = useCallback(() => {
    const timer = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, []);

  const clearKeyboardRefreshTimer = useCallback(() => {
    if (keyboardRefreshTimerRef.current === null) return;
    clearTimeout(keyboardRefreshTimerRef.current);
    keyboardRefreshTimerRef.current = null;
  }, []);

  const resetToScannerMode = useCallback(() => {
    clearKeyboardRefreshTimer();
    keyboardRequestedRef.current = false;
    inputRef.current?.setNativeProps({ showSoftInputOnFocus: false });
    setShowSoftInputOnFocus(false);
  }, [clearKeyboardRefreshTimer]);

  const requestManualKeyboard = useCallback(() => {
    if (verifying) return;
    if (manualKeyboard.supported) {
      manualKeyboard.toggle();
      // 输入框保持聚焦：扫码枪的字符仍打进同一个输入框，与键盘面板互不冲突。
      inputRef.current?.focus();
      return;
    }
    keyboardRequestedRef.current = true;
    inputRef.current?.setNativeProps({ showSoftInputOnFocus: false });
    if (!showSoftInputOnFocus) {
      setShowSoftInputOnFocus(true);
      return;
    }
    // 软键盘被手动收起但输入仍聚焦时，先切回扫码模式再刷新原生输入视图。
    setShowSoftInputOnFocus(false);
  }, [manualKeyboard, showSoftInputOnFocus, verifying]);

  useEffect(() => {
    submissionGenerationRef.current += 1;
    resetToScannerMode();
    closeManualKeyboard();
    setBarcode("");
    setFeedbackKey(null);
    submittingRef.current = false;
    setSubmitting(false);
  }, [actionId, closeManualKeyboard, resetToScannerMode]);

  useEffect(() => {
    if (!awaiting || verifying) {
      resetToScannerMode();
      return undefined;
    }
    return focusScanner();
  }, [awaiting, focusScanner, resetToScannerMode, verifying]);

  useEffect(() => {
    if (showSoftInputOnFocus || !keyboardRequestedRef.current) return undefined;
    keyboardRefreshTimerRef.current = setTimeout(() => {
      keyboardRefreshTimerRef.current = null;
      setShowSoftInputOnFocus(true);
    }, 0);
    return clearKeyboardRefreshTimer;
  }, [clearKeyboardRefreshTimer, showSoftInputOnFocus]);

  useEffect(() => {
    if (
      !awaiting ||
      verifying ||
      !showSoftInputOnFocus ||
      !keyboardRequestedRef.current
    ) {
      return;
    }
    keyboardRequestedRef.current = false;
    inputRef.current?.setNativeProps({ showSoftInputOnFocus: true });
    inputRef.current?.focus();
  }, [awaiting, showSoftInputOnFocus, verifying]);

  useEffect(() => clearKeyboardRefreshTimer, [clearKeyboardRefreshTimer]);

  const submitBarcode = useCallback(
    async (barcodeInput: string) => {
      const submittedActionId = actionId;
      if (
        !awaiting ||
        !submittedActionId ||
        verifying ||
        submittingRef.current
      ) {
        return;
      }

      resetToScannerMode();
      // 原值只活在本次调用栈内；受控输入与原生输入缓冲在网络请求前立即清空。
      // 主管码与登录用的是同一种员工条码：扫码枪一码连读两遍时只取第一遍。
      const normalizedBarcode = collapseRepeatedCashierScan(
        barcodeInput.replace(/[\r\n].*$/s, "").trim(),
      );
      setBarcode("");
      inputRef.current?.clear();
      if (!normalizedBarcode) {
        setFeedbackKey("barcodeRequired");
        focusScanner();
        return;
      }

      const submissionGeneration = submissionGenerationRef.current + 1;
      submissionGenerationRef.current = submissionGeneration;
      submittingRef.current = true;
      setSubmitting(true);
      setFeedbackKey(null);
      try {
        const result = await service.submitSupervisorBarcode(normalizedBarcode);
        const stillCurrent = isCurrentSubmission(
          service,
          submittedActionId,
          submissionGeneration,
          submissionGenerationRef.current,
        );
        if (
          stillCurrent &&
          result.consumed &&
          result.outcome === "denied" &&
          result.reason
        ) {
          setFeedbackKey(operationAuthorizationFailureCopyKey(result.reason));
        } else if (
          stillCurrent &&
          result.consumed &&
          result.outcome !== "authorized" &&
          result.outcome !== "cancelled" &&
          result.outcome !== "duplicate-ignored"
        ) {
          setFeedbackKey("validationFailed");
        }
      } catch {
        if (
          isCurrentSubmission(
            service,
            submittedActionId,
            submissionGeneration,
            submissionGenerationRef.current,
          )
        ) {
          setFeedbackKey("validationFailed");
        }
      } finally {
        if (submissionGenerationRef.current === submissionGeneration) {
          submittingRef.current = false;
          setSubmitting(false);
          const current = service.getState();
          if (
            current.kind === "awaiting-supervisor" &&
            current.actionId === submittedActionId
          ) {
            focusScanner();
          }
        }
      }
    },
    [
      actionId,
      awaiting,
      focusScanner,
      resetToScannerMode,
      service,
      verifying,
    ],
  );

  const handleChangeText = useCallback(
    (value: string) => {
      // 核验期间输入框保持可编辑（保住扫码焦点），这时进来的字（同一枪连读的剩余数字，或核验中又扫的一枪）
      // 一律不收，受控输入框会回到空值，免得被拒后留在框里拼进下一枪。
      if (submittingRef.current) return;
      const terminator = value.search(/[\r\n]/);
      if (terminator >= 0) {
        void submitBarcode(value.slice(0, terminator));
        return;
      }
      setBarcode(value);
    },
    [submitBarcode],
  );

  // BLE 数据模式的扫码枪不经过键盘，打不进上面的输入框：等待主管期间在扫码路由器登记接收器，整码直接提交。
  // 提交函数随核验状态变化，放进 ref，避免因此反复释放 / 重新申请扫码场景；核验中的重复扫码由提交函数忽略。
  const submitBarcodeRef = useRef(submitBarcode);
  submitBarcodeRef.current = submitBarcode;
  useEffect(() => {
    if (!scanner || !actionId) return undefined;
    return scanner.captureSupervisorBarcode((value) => {
      void submitBarcodeRef.current(value);
    });
  }, [actionId, scanner]);

  const cancel = useCallback(() => {
    submissionGenerationRef.current += 1;
    resetToScannerMode();
    submittingRef.current = false;
    setSubmitting(false);
    setBarcode("");
    inputRef.current?.clear();
    setFeedbackKey(null);
    if (actionId) service.cancel(actionId);
  }, [actionId, resetToScannerMode, service]);

  if (!awaiting) return null;

  return (
    <Modal
      animationType="fade"
      onRequestClose={cancel}
      presentationStyle="overFullScreen"
      statusBarTranslucent
      supportedOrientations={["landscape-left", "landscape-right"]}
      transparent
      visible
    >
      <View
        accessibilityViewIsModal
        style={styles.overlay}
        testID="operation-authorization-modal"
      >
        <PosPressable
          accessible={false}
          onPress={cancel}
          sound="navigate"
          style={styles.backdropDismissArea}
          testID="operation-authorization-backdrop"
        />
        {/* 居中弹窗：外层只负责圆角与投影，输入仍在键盘感知滚动容器里。 */}
        <View style={styles.panelFrame}>
          <PosKeyboardAwareScrollView
            contentContainerStyle={styles.panelContent}
            showsVerticalScrollIndicator={false}
            style={styles.panel}
            testID="operation-authorization-keyboard-scroll"
          >
            <Text style={styles.eyebrow}>{t("eyebrow")}</Text>
            <Text accessibilityRole="header" style={styles.title}>
              {t("title")}
            </Text>
            <Text style={styles.description}>{t("description")}</Text>
            {/* 黄色条写明在批准哪一项，主管扫码前先看清。 */}
            <View style={styles.requestedAction}>
              <MaterialCommunityIcons
                accessible={false}
                color={posColors.yellowInk}
                name="shield-account-outline"
                size={24}
              />
              <Text numberOfLines={2} style={styles.requestedActionText}>
                {t("requestedAction", { action: actionLabel })}
              </Text>
            </View>

            <View>
              <Text style={styles.inputLabel}>{t("inputLabel")}</Text>
              <View style={styles.inputRow}>
                <View style={styles.inputContainer}>
                  <PosKeyboardAwareTextInput
                    ref={inputRef}
                    accessibilityLabel={t("inputLabel")}
                    autoCapitalize="none"
                    autoComplete="off"
                    autoCorrect={false}
                    autoFocus
                    blurOnSubmit={false}
                    // 核验期间不能设成不可编辑：安卓会把焦点交给弹窗里别的按钮，被拒后 focusScanner 拉不回来，
                    // 弹窗又收不到窗口层的原生扫码，再扫主管卡就无处可去（同登录页，2026-12-09）。
                    // 核验中进来的字由 handleChangeText 忽略，受控输入框随即回到空值。
                    editable
                    onBlur={resetToScannerMode}
                    onChangeText={handleChangeText}
                    onSubmitEditing={(event) =>
                      void submitBarcode(event.nativeEvent.text || barcode)
                    }
                    placeholder={t("inputHint")}
                    placeholderTextColor={posColors.placeholder}
                    returnKeyType="done"
                    secureTextEntry
                    selectTextOnFocus={false}
                    showSoftInputOnFocus={
                      manualKeyboard.supported ? false : showSoftInputOnFocus
                    }
                    style={[
                      styles.input,
                      // 占位提示用正文字号；有内容后放大遮罩圆点并拉开间距。
                      barcode.length > 0 && styles.inputFilled,
                      verifying && styles.inputDisabled,
                    ]}
                    testID="operation-authorization-barcode"
                    textContentType="none"
                    value={barcode}
                  />
                  <View pointerEvents="none" style={styles.inputIcon}>
                    <MaterialCommunityIcons
                      accessible={false}
                      color={verifying ? posColors.disabledInk : posColors.ink}
                      name="barcode-scan"
                      size={32}
                    />
                  </View>
                </View>
                <PosPressable
                  accessibilityLabel={t("keyboard")}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: verifying }}
                  disabled={verifying}
                  onPress={requestManualKeyboard}
                  sound="navigate"
                  style={({ pressed }) => [
                    styles.keyboardButton,
                    verifying && styles.keyboardButtonDisabled,
                    pressed && !verifying && styles.pressed,
                  ]}
                  testID="operation-authorization-show-keyboard"
                >
                  <MaterialCommunityIcons
                    accessible={false}
                    color={verifying ? posColors.disabledInk : posColors.ink}
                    name="keyboard-outline"
                    size={32}
                  />
                </PosPressable>
              </View>

              {feedbackKey ? (
                <View
                  accessibilityLiveRegion="polite"
                  accessibilityRole="alert"
                  style={styles.feedback}
                  testID="operation-authorization-feedback"
                >
                  <MaterialCommunityIcons
                    accessible={false}
                    color={posColors.red}
                    name="alert-circle-outline"
                    size={24}
                  />
                  <Text style={styles.feedbackText}>{t(feedbackKey)}</Text>
                </View>
              ) : null}
            </View>

            <Text style={styles.privacy}>{t("privacy")}</Text>
            <View style={styles.actions}>
              {/* 核验期间「取消」保持可点，随时可以放弃本次授权。 */}
              <PosButton
                label={t("cancel")}
                onPress={cancel}
                size="large"
                sound="navigate"
                style={styles.cancelButton}
                testID="operation-authorization-cancel"
              />
              <PosButton
                // loading 只负责转圈；无障碍状态沿用原来的 { disabled }。
                accessibilityState={{ disabled: verifying }}
                fill
                icon="shield-check-outline"
                label={t(verifying ? "verifying" : "submit")}
                loading={verifying}
                onPress={() => void submitBarcode(barcode)}
                size="large"
                testID="operation-authorization-submit"
                tone="primary"
              />
            </View>
          </PosKeyboardAwareScrollView>
        </View>
        {/* 键盘面板在弹窗面板下方、贴屏幕底部（抵消遮罩 32 的内边距）；弹窗面板自己会收缩并可滚动。 */}
        {manualKeyboard.visible ? (
          <PosManualKeyboardDock
            bleed={32}
            disabled={verifying}
            locale={locale}
            onClose={manualKeyboard.close}
            onEditKey={(key) =>
              setBarcode((draft) => applyManualKeyboardKey(draft, key))
            }
            onSubmit={() => void submitBarcode(barcode)}
            submitLabel={t("submit")}
            testID="operation-authorization-manual-keyboard"
          />
        ) : null}
      </View>
    </Modal>
  );
}

function isCurrentSubmission(
  service: OperationAuthorizationModalService,
  actionId: string,
  submissionGeneration: number,
  currentGeneration: number,
): boolean {
  if (submissionGeneration !== currentGeneration) return false;
  const state = service.getState();
  return state.kind === "awaiting-supervisor" && state.actionId === actionId;
}

function samePublicState(
  left: OperationAuthorizationPublicState,
  right: OperationAuthorizationPublicState,
): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === "idle" || right.kind === "idle") return true;
  return (
    left.actionId === right.actionId &&
    left.permissionCode === right.permissionCode &&
    left.screen === right.screen &&
    left.action === right.action &&
    left.verifying === right.verifying
  );
}

/** 主管条码输入框与键盘方键的统一高度。 */
const BARCODE_FIELD_HEIGHT = 76;

const styles = createPosStyles((colors) => ({
  overlay: {
    alignItems: "center",
    backgroundColor: colors.overlay,
    flex: 1,
    justifyContent: "center",
    padding: 32,
  },
  backdropDismissArea: {
    ...StyleSheet.absoluteFillObject,
  },
  panelFrame: {
    backgroundColor: colors.canvas,
    borderRadius: 16,
    // 键盘弹出、可用高度不够时整体收缩，由内部滚动容器滚动。
    flexShrink: 1,
    maxWidth: 640,
    shadowColor: colors.shadow,
    shadowOffset: { height: 24, width: 0 },
    shadowOpacity: 0.35,
    shadowRadius: 30,
    width: "100%",
  },
  panel: {
    borderRadius: 16,
    // 弹窗高度跟随内容，不撑满整屏。
    flexGrow: 0,
  },
  panelContent: {
    gap: 14,
    padding: 22,
  },
  eyebrow: {
    color: colors.accent,
    fontSize: 13,
    fontWeight: "900",
    letterSpacing: 2,
  },
  title: { color: colors.ink, fontSize: 26, fontWeight: "900" },
  description: {
    color: colors.mutedInk,
    fontSize: 16,
    fontWeight: "700",
    lineHeight: 23,
  },
  requestedAction: {
    alignItems: "center",
    backgroundColor: colors.yellowSoft,
    borderColor: colors.yellowBorder,
    borderRadius: 10,
    borderWidth: 1.5,
    flexDirection: "row",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  requestedActionText: {
    color: colors.yellowInk,
    flex: 1,
    fontSize: 15,
    fontWeight: "800",
    lineHeight: 21,
  },
  inputLabel: {
    color: colors.mutedInk,
    fontSize: 14,
    fontWeight: "800",
    marginBottom: 5,
  },
  inputRow: {
    flexDirection: "row",
    gap: 10,
  },
  inputContainer: { flex: 1, minWidth: 0 },
  input: {
    backgroundColor: colors.surface,
    borderColor: colors.borderStrong,
    borderRadius: 12,
    borderWidth: 2.5,
    color: colors.ink,
    fontSize: 19,
    fontWeight: "600",
    minHeight: BARCODE_FIELD_HEIGHT,
    paddingLeft: 62,
    paddingRight: 18,
  },
  inputFilled: { fontSize: 26, fontWeight: "900", letterSpacing: 6 },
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
  keyboardButton: {
    alignItems: "center",
    backgroundColor: colors.surface,
    borderColor: colors.borderStrong,
    borderRadius: 12,
    borderWidth: 1.5,
    justifyContent: "center",
    minHeight: BARCODE_FIELD_HEIGHT,
    minWidth: BARCODE_FIELD_HEIGHT,
  },
  keyboardButtonDisabled: {
    backgroundColor: colors.disabledSurface,
    borderColor: colors.disabledBorder,
  },
  pressed: { opacity: 0.72 },
  feedback: {
    alignItems: "center",
    backgroundColor: colors.redSoft,
    borderColor: colors.redBorder,
    borderRadius: 10,
    borderWidth: 1.5,
    flexDirection: "row",
    gap: 10,
    marginTop: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  feedbackText: {
    color: colors.red,
    flex: 1,
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 21,
  },
  privacy: {
    color: colors.mutedInk,
    fontSize: 12,
    fontWeight: "600",
    lineHeight: 18,
  },
  actions: {
    flexDirection: "row",
    gap: 12,
    marginTop: 4,
  },
  cancelButton: { width: 180 },
}));
