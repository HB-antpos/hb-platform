import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Platform, type TextInputInstance } from "react-native";
import type { NativeSyntheticEvent, TextInputSelectionChangeEvent, TextInputSubmitEditingEvent, TextInput } from "react-native";
import { getItemAsync, setItemAsync } from "expo-secure-store";
import {
  createHidBarcodeKeyBuffer,
  createHidTextInputCapture,
  normalizeHidBarcode,
  type HidBarcodeKeyEvent,
} from "./hid-barcode-buffer";
import { createHiddenInputFocusController, type HiddenInputFocusController } from "./hid-hidden-input-focus";
import { acquireHidNativeListenerLease } from "./hid-native-listener-lifecycle";
import {
  getHidScannerForceTextInput,
  setHidScannerForceTextInput,
  setHidScannerForceTextInputIfUnset,
  subscribeHidScannerMode,
} from "./hid-scanner-mode-state";
import { createHidScannerEnabledGate } from "./hid-scanner-enabled-gate";
import { acquireBleScanLease, noteScanSource } from "./ble/ble-scan-hub";

interface UseHidBarcodeScannerOptions {
  enabled?: boolean;
  /**
   * 暂停交付但保持原生按键监听，给页面短暂忙碌（如查询请求在途）用；隐藏输入框模式下与停用相同。
   * 停用会拆掉原生监听视图，期间按下的键全部丢失，连扫时下一枪只剩后半段（残码会被当成新条码去查）。
   * 暂停期间按键照常收集：扫完时仍在暂停就整码丢弃，已恢复就交付完整条码。
   */
  paused?: boolean;
  /** 隐藏输入框模式的停顿超时；逐键接收（原生模式、iOS）时至少为 BLE_KEY_IDLE_MS。 */
  idleMs?: number;
  minLength?: number;
  /**
   * 只用隐藏 TextInput 接收扫码，不订阅原生按键监听。
   * 原生监听视图挂在 Activity 根视图上，Modal（底部弹层）是独立窗口收不到按键，弹层内必须用这个模式。
   */
  textInputOnly?: boolean;
  onScan: (barcode: string) => void | Promise<void>;
}

const STORAGE_KEY = "hid_scanner_force_text_input";
const DUPLICATE_TEXT_INPUT_SUPPRESS_MS = 100;
/**
 * 蓝牙 HID 扫码枪逐键发送且间隔不稳定（iPad 真机实测中位 33ms、单次扫码内最大 113ms）。
 * 停顿超时太短会把一个条码切成几段：前一段立刻触发查询并停掉监听，后面的字符丢失，结果就被截断。
 * 带回车 / Tab 后缀的枪会立即提交，这个超时只兜底没有后缀的枪。
 */
const BLE_KEY_IDLE_MS = 300;

let nativeModuleRef: any = null;

function getNativeModule() {
  if (nativeModuleRef !== null) {
    return nativeModuleRef;
  }
  try {
    // SDK 58 起 expo-modules-core 不在顶层 node_modules，原生模块 API 从 expo 主包取（同一实现）。
    const { requireNativeModule } = require("expo") as typeof import("expo");
    nativeModuleRef = requireNativeModule("ExpoKeyEvent");
  } catch {
    nativeModuleRef = undefined;
  }
  return nativeModuleRef;
}

async function loadPersistedMode(): Promise<boolean | null> {
  // iOS 从不自动回退隐藏输入框；旧版本被功能键误判后存下的 true 不再采信，否则已中招的 iPad 修好后仍停在回退模式。
  if (Platform.OS === "ios") {
    return null;
  }
  const currentMode = getHidScannerForceTextInput();
  if (currentMode !== null) {
    return currentMode;
  }
  try {
    const value = await getItemAsync(STORAGE_KEY);
    if (value === "true") {
      setHidScannerForceTextInputIfUnset(true);
      return true;
    }
    if (value === "false") {
      setHidScannerForceTextInputIfUnset(false);
      return false;
    }
  } catch {
    // ignore
  }
  return null;
}

async function persistForceTextInput(value: boolean) {
  setHidScannerForceTextInput(value);
  try {
    await setItemAsync(STORAGE_KEY, value ? "true" : "false");
  } catch {
    // ignore
  }
}

export function getHidScannerAvailability() {
  return getNativeModule() != null;
}

export function useHidBarcodeScanner({
  enabled = true,
  paused = false,
  idleMs = 50,
  minLength = 3,
  textInputOnly = false,
  onScan,
}: UseHidBarcodeScannerOptions) {
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;
  const minLengthRef = useRef(minLength);
  minLengthRef.current = minLength;
  // accepting 决定是否交付扫码结果；enabled 只额外决定原生按键监听是否保持（暂停时保持）。
  const accepting = enabled && !paused;

  const textInputRef = useRef<TextInputInstance>(null);
  const focusTargetRef = useRef<() => void>(() => {});
  const focusControllerRef = useRef<HiddenInputFocusController | null>(null);
  const enabledGateRef = useRef(createHidScannerEnabledGate(accepting));
  enabledGateRef.current.setEnabled(accepting);

  const [forceTextInput, setForceTextInput] = useState<boolean>(() => getHidScannerForceTextInput() === true);
  const lastSubmittedRef = useRef("");
  const lastSubmittedTimeRef = useRef(0);

  const switchToTextInputMode = useCallback(() => {
    if (getHidScannerForceTextInput() === true) {
      return;
    }
    console.log("[HID-Scanner] scanner uses unmapped keyCodes, switching to TextInput mode");
    void persistForceTextInput(true);
  }, []);

  const nativeKeyBuffer = useMemo(() => createHidBarcodeKeyBuffer({
    idleMs: Math.max(idleMs, BLE_KEY_IDLE_MS),
    minLength,
    onBarcode: (barcode) => {
      // 跨来源去重：同码 300ms 内 BLE 已经来过（同一把枪两种模式都开着）就跳过。
      if (enabledGateRef.current.isEnabled() && noteScanSource(barcode, "hid")) {
        onScanRef.current?.(barcode);
      }
    },
    // iOS 原生按键里可打印键总带字符，无字符的只会是功能键：不回退隐藏输入框（见 loadPersistedMode）。
    onFallbackToTextInput: Platform.OS === "android" ? switchToTextInputMode : undefined,
  }), [idleMs, minLength, switchToTextInputMode]);

  // 隐藏输入框只在扫码场景抢焦点，避免覆盖用户正在编辑的可见输入框。
  focusTargetRef.current = () => {
    if (accepting) {
      textInputRef.current?.focus();
    }
  };

  if (!focusControllerRef.current) {
    focusControllerRef.current = createHiddenInputFocusController(() => focusTargetRef.current());
  }

  const submitBarcode = useCallback(
    (rawValue: string) => {
      if (!enabledGateRef.current.isEnabled()) {
        return;
      }
      // rawValue 已是原生文本里扣掉已消费前缀后的新增部分（见 createHidTextInputCapture）。
      const barcode = normalizeHidBarcode(rawValue);
      if (!barcode || barcode.length < minLength) {
        return;
      }

      const now = Date.now();
      if (barcode === lastSubmittedRef.current && now - lastSubmittedTimeRef.current < DUPLICATE_TEXT_INPUT_SUPPRESS_MS) {
        return;
      }
      lastSubmittedRef.current = barcode;
      lastSubmittedTimeRef.current = now;

      // 跨来源去重：同码 300ms 内 BLE 已经来过就跳过（上面的去重状态仍照常更新）。
      if (!noteScanSource(barcode, "hid")) {
        return;
      }
      onScanRef.current?.(barcode);
    },
    [minLength],
  );
  const submitBarcodeRef = useRef(submitBarcode);
  submitBarcodeRef.current = submitBarcode;

  // 隐藏 TextInput 是非受控的：JS 不回写 value，清空走 ref.clear()，提交以原生回传文本为准并按已消费前缀取差量。
  // iOS 的隐藏输入框同样是蓝牙键盘逐字符写入；安卓斑马 DataWedge 整段写入，保持原超时免得变慢。
  const textInputCapture = useMemo(() => createHidTextInputCapture({
    idleMs: Platform.OS === "ios" ? Math.max(idleMs, BLE_KEY_IDLE_MS) : idleMs,
    onText: (pendingText) => submitBarcodeRef.current(pendingText),
    clearNative: () => textInputRef.current?.clear(),
    captureSubmission: () => enabledGateRef.current.captureSubmission(),
  }), [idleMs]);

  const handleTextInputChange = useCallback(
    (nextValue: string) => {
      if (!enabledGateRef.current.isEnabled()) {
        textInputCapture.discard(nextValue);
        return;
      }
      // 隐藏 TextInput 模式兼容不能提供 character 的扫码枪，仍按输入停顿自动提交。
      textInputCapture.handleChangeText(nextValue);
    },
    [textInputCapture],
  );

  // 安卓 JS 清空成功只派发选区事件（光标回到 0），用它确认清空生效，避免整段写入时把以上一枪开头的新码截掉。
  const handleTextInputSelectionChange = useCallback(
    (event: TextInputSelectionChangeEvent) => {
      const selection = event.nativeEvent?.selection;
      if (!selection) {
        return;
      }
      textInputCapture.handleSelectionChange(selection.start, selection.end);
    },
    [textInputCapture],
  );

  const handleTextInputSubmit = useCallback(
    (event: TextInputSubmitEditingEvent) => {
      if (!enabledGateRef.current.isEnabled()) {
        textInputCapture.discard(event.nativeEvent.text);
        return;
      }
      textInputCapture.handleSubmitEditing(event.nativeEvent.text);
    },
    [textInputCapture],
  );

  const focusHiddenInput = useCallback(() => {
    focusControllerRef.current?.focusIfAllowed();
  }, []);

  const pauseHiddenInputFocus = useCallback(() => {
    focusControllerRef.current?.pauseHiddenInputFocus();
  }, []);

  const resumeHiddenInputFocus = useCallback((options?: { refocus?: boolean }) => {
    focusControllerRef.current?.resumeHiddenInputFocus(options);
  }, []);

  useEffect(() => {
    return subscribeHidScannerMode(setForceTextInput);
  }, []);

  useEffect(() => {
    void loadPersistedMode();
  }, []);

  useEffect(() => {
    if (!accepting) {
      return;
    }

    const interval = setInterval(() => {
      focusHiddenInput();
    }, 3000);

    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        setTimeout(() => focusHiddenInput(), 100);
      }
    });

    return () => {
      clearInterval(interval);
      subscription.remove();
    };
  }, [accepting, focusHiddenInput]);

  useEffect(() => {
    if ((forceTextInput || textInputOnly) && accepting) {
      setTimeout(() => focusHiddenInput(), 50);
    }
  }, [forceTextInput, textInputOnly, accepting, focusHiddenInput]);

  useEffect(() => {
    if (accepting) {
      return;
    }

    // 停用 / 暂停时丢弃输入框里的半段 / 残留并尽力清空，重新启用后按差量取新码。
    textInputCapture.discard();
    lastSubmittedRef.current = "";
    lastSubmittedTimeRef.current = 0;
    textInputRef.current?.blur();
  }, [accepting, textInputCapture]);

  useEffect(() => {
    if (enabled) {
      return;
    }

    // 原生按键缓冲只在真正停用（拆掉监听）时清空：暂停期间要留住下一枪已收到的前半段。
    nativeKeyBuffer.dispose();
  }, [enabled, nativeKeyBuffer]);

  useEffect(() => {
    return () => {
      textInputCapture.dispose();
    };
  }, [textInputCapture]);

  useEffect(() => {
    return () => {
      nativeKeyBuffer.dispose();
    };
  }, [nativeKeyBuffer]);

  // BLE 扫码枪：启用中的 hook 持有一份租约，BLE 码只投给最后一个启用的 hook（见 ble-scan-hub）。
  // 与键盘模式无关：textInputOnly（弹层内）同样接收 BLE 码，因为 BLE 不受原生 Modal 窗口限制。
  useEffect(() => {
    if (!accepting) {
      return;
    }
    const lease = acquireBleScanLease((value) => {
      // 渲染期已同步更新闸门：effect 清理前的空档里也不能把码投给已停用的页面。
      if (!enabledGateRef.current.isEnabled()) {
        return false;
      }
      // 过短的码按页面原规则忽略，但算已处理，避免误报「当前页面不接收扫码」。
      if (value.length >= minLengthRef.current) {
        void onScanRef.current?.(value);
      }
      return true;
    });
    return () => lease.release();
  }, [accepting]);

  useEffect(() => {
    const mod = getNativeModule();
    if (!mod) {
      return;
    }

    const onKeyPress = (event: HidBarcodeKeyEvent) => {
      if (!enabled) {
        return;
      }

      // 暂停期间也收集：交付与否在扫完时由 enabledGate 判定（整码交付或整码丢弃）。
      nativeKeyBuffer.handleKeyPress(event);
    };

    const lease = acquireHidNativeListenerLease({
      module: mod,
      enabled,
      nativeMode: !forceTextInput && !textInputOnly,
      onKeyPress,
    });

    return () => lease.release();
  }, [forceTextInput, textInputOnly, enabled, nativeKeyBuffer]);

  if (getNativeModule() && !forceTextInput && !textInputOnly) {
    return {
      mode: "native" as const,
      textInputProps: null,
      focusHiddenInput: null,
      pauseHiddenInputFocus,
      resumeHiddenInputFocus,
    };
  }

  return {
    mode: "textInput" as const,
    textInputProps: {
      ref: textInputRef,
      onChangeText: handleTextInputChange,
      onSelectionChange: handleTextInputSelectionChange,
      onSubmitEditing: handleTextInputSubmit,
      autoCapitalize: "none" as const,
      autoCorrect: false,
      editable: accepting,
      blurOnSubmit: false,
      showSoftInputOnFocus: false,
      caretHidden: true,
      contextMenuHidden: true,
    },
    focusHiddenInput,
    pauseHiddenInputFocus,
    resumeHiddenInputFocus,
  };
}
