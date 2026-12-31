import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Platform, TextInput, View, type TextInput as TextInputInstance } from "react-native";

import { HidScannerRouter } from "./hid-scanner";
import {
  getNativeHidKeyCapture,
  type HidKeysWindowFocus,
  type NativeHidKeyCapture,
  noteImeFocusRecovery,
} from "./native-hid-keys";
import type { ScannerCaptureStatus } from "./types";

import { createPosStyles, usePosThemeVersion } from "@/ui/theme";

export type HidScannerCaptureHandle = {
  focus(): void;
  blur(): void;
  getStatus(): ScannerCaptureStatus;
};

export type HidScannerCaptureProps = {
  scanner: HidScannerRouter;
  active: boolean;
  focusRequestKey?: string | number;
  onCaptureStatusChange?: (status: ScannerCaptureStatus) => void;
  onHidTextChange?: () => void;
};

/**
 * 未带回车的残段停留多久才丢弃。只用于清掉误触按键，不参与正常扫码拼码，
 * 所以取得比扫码枪整码输入时间（通常 < 150ms）宽得多，JS 线程短暂卡顿也不会把一枪拆成两段。
 */
const IDLE_DISCARD_MS = 600;
/** keyPress 回车后等 submitEditing 带回原生全文；没等到才用已收到的文本兜底提交。 */
const ENTER_FALLBACK_MS = 120;
const TERMINATOR_PATTERN = /[\r\n\t]/g;
/** 安卓上隐藏框意外失焦后，等多久再拉回焦点：留出时间让真实输入框（搜索、改价等）先拿到焦点。 */
const ANDROID_REFOCUS_DELAY_MS = 80;
/**
 * 安卓焦点巡检间隔。失焦即时拉回之外的兜底：连续 Tab 导航、弹窗关闭后焦点落到别处等情况，
 * 都可能让隐藏框在没有再次收到 blur 的情况下停在失焦状态，之后每一枪都会丢。
 */
const ANDROID_FOCUS_WATCHDOG_MS = 500;
/** 扫码启用期间多久看一次「有没有输入框用过又放开了」；连续两次都没有输入框聚焦才算放开。 */
const IME_RESET_WATCH_MS = 150;
/**
 * 启用后在这些时刻各补取一次焦点：等页面切换动画结束、新页面真正挂上窗口
 *（收银外壳淡入 180ms，付款页等根栈页面滑出约 350ms；付款后平板忙时动画会拖慢，所以再补一次）。
 */
const IME_RESET_SETTLE_DELAYS_MS: readonly number[] = [600, 1_500];
/** 扫码启用期间多久问一次原生「窗口里有没有控件拿着焦点」。 */
const IME_FOCUS_PROBE_MS = 500;

/**
 * 蓝牙 / USB HID 在 iPadOS 被当作普通键盘。组件仅在这个输入框实际聚焦时接收字符，
 * 没有焦点时通过 status=inactive 显式暴露，绝不声称存在全局捕获能力。
 *
 * 关键：输入框是「非受控」的，JS 从不回写 value。新架构下受控 TextInput 的回写与清空
 * 要带 JS 侧的事件计数，扫码枪敲字比 JS 处理快时计数对不上，原生会静默丢弃这次写入，
 * JS 却以为已清空，两边从此错位，表现为第二枪起条码被截断、或和上一枪残留拼成乱码。
 * 现在以原生回传的文本为准：记住「已消费到哪一段」，每次只取其后新增的部分，
 * 原生清空成功或被丢弃都不会串码。
 */
export const HidScannerCapture = forwardRef<HidScannerCaptureHandle, HidScannerCaptureProps>(
  (props, ref) => {
    // 安卓平板原生包带 HBHidKeys 时走原生按键拦截，不挂隐藏输入框（见 NativeKeyHidScannerCapture）；
    // iPad 与没带该模块的旧安卓原生包仍用隐藏输入框。模块有没有在进程内是固定的，这里的分支不会在渲染间变化。
    const nativeCapture = getNativeHidKeyCapture();
    if (nativeCapture) {
      return <NativeKeyHidScannerCapture {...props} ref={ref} capture={nativeCapture} />;
    }
    return <TextInputHidScannerCapture {...props} ref={ref} />;
  },
);

HidScannerCapture.displayName = "HidScannerCapture";

/**
 * 安卓：扫码枪按键由原生模块在 Activity 窗口层截下、拼成整码后交过来，不靠隐藏输入框收码。
 * 没有输入框聚焦时输入法（三星键盘）不弹实体键盘工具栏、不吃回车、连扫不丢字符，
 * 也不依赖焦点——回车 / Tab 到不了按钮，焦点在哪都能收到整码。
 *
 * 但按键仍是先问输入法、再到窗口层：只要用过普通文本框，放开后输入法可能继续吃键，见 ImeResetAnchor。
 */
export const NativeKeyHidScannerCapture = forwardRef<
  HidScannerCaptureHandle,
  HidScannerCaptureProps & Readonly<{ capture: NativeHidKeyCapture }>
>(({ active, capture, onCaptureStatusChange, onHidTextChange, scanner }, ref) => {
  // 回调可能每次渲染都是新函数，放进 ref，避免因此反复释放 / 申请原生拦截。
  const onHidTextChangeRef = useRef(onHidTextChange);
  onHidTextChangeRef.current = onHidTextChange;
  const onCaptureStatusChangeRef = useRef(onCaptureStatusChange);
  onCaptureStatusChangeRef.current = onCaptureStatusChange;

  useImperativeHandle(ref, () => ({
    // 原生拦截不依赖焦点，focus / blur 无事可做。
    focus() {},
    blur() {},
    getStatus: () => scanner.getCaptureStatus(),
  }), [scanner]);

  useEffect(() => {
    if (!active) {
      scanner.setCaptureActive(false);
      onCaptureStatusChangeRef.current?.(scanner.getCaptureStatus());
      return undefined;
    }
    scanner.setCaptureActive(true);
    onCaptureStatusChangeRef.current?.(scanner.getCaptureStatus());
    const release = capture.acquire((value) => {
      // 扫码耗时指标从「最后一个字符进入 JS」算起；原生整码一次到达，这里记一次即可。
      onHidTextChangeRef.current?.();
      // 页面切换时旧页面的清理可能把共用路由器的捕获状态关掉；整码只会交给栈顶（当前页），这里补开。
      scanner.setCaptureActive(true);
      scanner.submitTextInput(value);
    });
    return () => {
      release();
      scanner.setCaptureActive(false);
      onCaptureStatusChangeRef.current?.(scanner.getCaptureStatus());
    };
  }, [active, capture, scanner]);

  return <ImeResetAnchor active={active} probeWindowFocus={capture.getWindowFocus} />;
});

NativeKeyHidScannerCapture.displayName = "NativeKeyHidScannerCapture";

/**
 * 让输入法别再吃扫码枪的按键。
 *
 * 现象（2026-12-09 门店反馈）：用过输入框后扫码没反应，要再点一下「搜索商品」才扫得进。
 * 原因：安卓把实体按键先交给输入法，输入法不要才轮到窗口层的扫码拦截。手指点过的输入框放开焦点或被卸载后，
 * 如果没有别的控件接过焦点，系统不会通知输入法，它仍以为文本框还在，继续把数字键吃掉：
 * 放开焦点丢第一枪，输入框被卸载则之后每一枪都丢。
 * 做法：扫码启用时、以及期间每次有输入框用过又放开后，让一个看不见的普通视图取得焦点，
 * 系统就会告诉输入法「现在没有文本框」，按键原样放行。
 *
 * - hasTVPreferredFocus 由 false 变 true 时，原生会立即 requestFocus()；RN 里只有它能让普通视图主动取焦点。
 * - 有输入框聚焦时绝不取焦点，收银员打字不受影响。
 *
 * 2026-12-18 门店反馈（1013 安卓大屏）：付款成功页、退款页手点「返回」回到收银页后，每一枪都没反应，
 * 顶栏仍显示「扫码 就绪」，点空白处没用、点一下搜索框才恢复。当天日志里同一时段记到「窗口有焦点、
 * 却没有任何控件拿着焦点」，扫码按键一个也没进到原生拦截——锚点那一次取焦点没生效（推断：页面切换时
 * 新页面还没挂上窗口），而原逻辑每次启用只取一次，之后再没人补。所以再加三道保险：
 * 1. 两个锚点轮流取焦点：焦点真的从一个视图移到另一个，系统一定重新通知输入法；
 *    同一个锚点再要一次焦点是空操作，焦点状态若已错乱就补不回来。
 * 2. 启用后等页面切换动画结束再补取（0.6 秒、1.5 秒各一次）。
 *    补充（同日）：进退货页什么都不点、直接返回也一样扫不了，所以不论之前用没用过输入框都补。
 * 3. 扫码启用期间定时问原生「窗口里有没有控件拿着焦点」，没有就重新取，并记一次补焦点次数。
 */
function ImeResetAnchor({
  active,
  probeWindowFocus,
}: Readonly<{
  active: boolean;
  /** 读主窗口焦点（vc22 起的原生包才有）；没有时只靠启用时和补取的那两次。 */
  probeWindowFocus?: (() => Promise<HidKeysWindowFocus>) | undefined;
}>) {
  // 现在该拿焦点的锚点；null 表示两个都不拿（有输入框在用，或扫码已停用）。
  const [holder, setHolder] = useState<ImeAnchorSlot | null>(null);
  // 上一次拿焦点的锚点：下次换另一个，保证每次都是真的焦点转移。
  const lastHolderRef = useRef<ImeAnchorSlot>(1);
  const probeRef = useRef(probeWindowFocus);
  probeRef.current = probeWindowFocus;

  useEffect(() => {
    if (!active) return undefined;
    let disposed = false;
    const inputFocused = (): boolean => TextInput.State.currentlyFocusedInput() != null;
    const takeFocus = (): void => {
      const next: ImeAnchorSlot = lastHolderRef.current === 0 ? 1 : 0;
      lastHolderRef.current = next;
      setHolder(next);
    };
    // 刚启用时不知道之前用过什么输入框，一律先取一次焦点。
    let pending = true;
    let settled = true;
    const check = (): void => {
      if (inputFocused()) {
        pending = true;
        settled = false;
        // 两个锚点都先回到 false，放开后才能再次由 false 变 true。
        setHolder(null);
        return;
      }
      if (!pending) return;
      if (!settled) {
        // 从一个输入框切到另一个时，中间会短暂没有焦点：多等一轮，避免抢走后一个的焦点。
        settled = true;
        return;
      }
      pending = false;
      takeFocus();
    };
    check();
    const watch = setInterval(check, IME_RESET_WATCH_MS);
    // 页面切换时第一次取焦点可能落空，动画结束后换另一个锚点再取（两次：付款后平板忙、动画可能拖慢）。
    // 不看之前用没用过输入框：进退货页什么都不点直接返回也会坏，输入法的旧会话不一定来自这一次。
    // 正在等输入框放开（pending）时不补，交给上面的巡检。
    const settles = IME_RESET_SETTLE_DELAYS_MS.map((delay) =>
      setTimeout(() => {
        if (pending || inputFocused()) return;
        takeFocus();
      }, delay),
    );
    let probing = false;
    const probe = setInterval(() => {
      const readFocus = probeRef.current;
      if (!readFocus || probing || pending || inputFocused()) return;
      probing = true;
      readFocus().then(
        (focus) => {
          probing = false;
          if (disposed || pending || inputFocused()) return;
          // 只处理「窗口有焦点、却没有任何控件拿着焦点」：弹窗盖着（窗口没焦点）、
          // 或焦点在别的控件上都不动，免得和弹窗、原生输入框抢。
          if (focus?.windowFocused !== true || focus.focusedView != null) return;
          takeFocus();
          noteImeFocusRecovery();
        },
        () => {
          probing = false;
        },
      );
    }, IME_FOCUS_PROBE_MS);
    return () => {
      disposed = true;
      clearInterval(watch);
      settles.forEach(clearTimeout);
      clearInterval(probe);
      setHolder(null);
    };
  }, [active]);

  return (
    <>
      <ImeAnchorView focused={holder === 0} />
      <ImeAnchorView focused={holder === 1} />
    </>
  );
}

type ImeAnchorSlot = 0 | 1;

function ImeAnchorView({ focused }: Readonly<{ focused: boolean }>) {
  return (
    <View
      accessible={false}
      collapsable={false}
      hasTVPreferredFocus={focused}
      importantForAccessibility="no"
      pointerEvents="none"
      style={styles.imeResetAnchor}
    />
  );
}

/** iPad 与旧安卓原生包：隐藏输入框接收键盘模式扫码枪的字符（原 HidScannerCapture 实现）。 */
const TextInputHidScannerCapture = forwardRef<HidScannerCaptureHandle, HidScannerCaptureProps>(
  ({ active, focusRequestKey, onCaptureStatusChange, onHidTextChange, scanner }, ref) => {
    usePosThemeVersion();
    const inputRef = useRef<TextInputInstance>(null);
    const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const enterFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    // 原生输入框最近一次回传的完整文本。
    const seenTextRef = useRef("");
    // 原生文本中已经提交或丢弃过的前缀；原生清空被丢弃时，残留就是这一段。
    const consumedTextRef = useRef("");
    // 定时器回调里要读最新的 active，不能用闭包里渲染时的旧值。
    const activeRef = useRef(active);
    activeRef.current = active;
    const refocusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const clearIdleTimer = (): void => {
      if (idleTimerRef.current) {
        clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
    };
    const clearRefocusTimer = (): void => {
      if (refocusTimerRef.current) {
        clearTimeout(refocusTimerRef.current);
        refocusTimerRef.current = null;
      }
    };
    /**
     * 安卓专用：扫码启用期间，只要没有任何真实输入框（搜索、改价、手动输码）拿着焦点，
     * 就把焦点拉回隐藏框。安卓收到实体按键时若输入框没有焦点，会把焦点交给别的控件：
     * 扫码字符全部丢失，Tab 后缀还会把焦点一路带走（按钮本身已在 PosPressable 里摘掉回车点击）。
     */
    const refocusIfIdle = (): void => {
      if (!activeRef.current) return;
      if (TextInput.State.currentlyFocusedInput() != null) return;
      inputRef.current?.focus();
    };
    const scheduleAndroidRefocus = (): void => {
      if (Platform.OS !== "android") return;
      clearRefocusTimer();
      refocusTimerRef.current = setTimeout(() => {
        refocusTimerRef.current = null;
        refocusIfIdle();
      }, ANDROID_REFOCUS_DELAY_MS);
    };
    const clearEnterFallbackTimer = (): void => {
      if (enterFallbackTimerRef.current) {
        clearTimeout(enterFallbackTimerRef.current);
        enterFallbackTimerRef.current = null;
      }
    };

    /** 当前原生文本里尚未消费的部分；原生已被清空（不再以已消费前缀开头）时整段都算新输入。 */
    const pendingTextOf = (nativeText: string): string => {
      const consumed = consumedTextRef.current;
      if (!nativeText.startsWith(consumed)) {
        consumedTextRef.current = "";
        return nativeText;
      }
      return nativeText.slice(consumed.length);
    };

    /** 把原生现有文本整体记为已消费，并尽力清空原生输入框（被原生丢弃也无妨，下次按差量取）。 */
    const consumeNativeText = (nativeText: string): void => {
      consumedTextRef.current = nativeText;
      if (nativeText) {
        inputRef.current?.clear();
      }
    };

    const scheduleIdleDiscard = (): void => {
      clearIdleTimer();
      idleTimerRef.current = setTimeout(() => {
        idleTimerRef.current = null;
        // 停顿后仍未回车的残段直接丢弃；同时补一次清空，回收之前被原生丢弃的清空请求。
        consumeNativeText(seenTextRef.current);
      }, IDLE_DISCARD_MS);
    };

    const submitNativeText = (nativeText: string | undefined): void => {
      clearEnterFallbackTimer();
      const text = nativeText ?? seenTextRef.current;
      seenTextRef.current = text;
      const pending = pendingTextOf(text);
      // 先同步记为已消费：同一次回车的 keyPress 与 submitEditing 先后到达时，第二次取到空串不会重放。
      consumeNativeText(text);
      scheduleIdleDiscard();
      if (!pending) return;
      scanner.submitTextInput(pending);
    };

    const updateCaptureState = useCallback((nextFocused: boolean) => {
      scanner.setCaptureActive(active && nextFocused);
      onCaptureStatusChange?.(scanner.getCaptureStatus());
    }, [active, onCaptureStatusChange, scanner]);

    useImperativeHandle(ref, () => ({
      focus() {
        if (active) {
          inputRef.current?.focus();
        }
      },
      blur() {
        inputRef.current?.blur();
      },
      getStatus: () => scanner.getCaptureStatus(),
    }), [active, scanner]);

    useEffect(() => {
      if (!active) {
        clearRefocusTimer();
        inputRef.current?.blur();
        clearEnterFallbackTimer();
        clearIdleTimer();
        consumeNativeText(seenTextRef.current);
        updateCaptureState(false);
        return;
      }
      const focusTimer = setTimeout(() => inputRef.current?.focus(), 0);
      return () => clearTimeout(focusTimer);
    }, [active, updateCaptureState]);

    useEffect(() => {
      if (active) {
        inputRef.current?.focus();
      }
    }, [active, focusRequestKey]);

    // 安卓焦点巡检：失焦即时拉回之外的兜底，保证不会长期停在失焦状态（见 ANDROID_FOCUS_WATCHDOG_MS）。
    useEffect(() => {
      if (Platform.OS !== "android" || !active) return undefined;
      const watchdog = setInterval(refocusIfIdle, ANDROID_FOCUS_WATCHDOG_MS);
      return () => clearInterval(watchdog);
    }, [active]);

    useEffect(() => () => {
      clearIdleTimer();
      clearEnterFallbackTimer();
      clearRefocusTimer();
      scanner.setCaptureActive(false);
    }, [scanner]);

    return (
      <TextInput
        ref={inputRef}
        accessible={false}
        autoCapitalize="none"
        autoCorrect={false}
        blurOnSubmit={false}
        caretHidden
        contextMenuHidden
        editable={active}
        importantForAutofill="no"
        keyboardType="default"
        onBlur={() => {
          // 失焦时丢弃半段输入，避免重新聚焦后与下一枪拼接。
          consumeNativeText(seenTextRef.current);
          updateCaptureState(false);
          scheduleAndroidRefocus();
        }}
        onChangeText={(nextValue) => {
          if (nextValue && nextValue !== seenTextRef.current) {
            onHidTextChange?.();
          }
          seenTextRef.current = nextValue;
          // 收到变化事件就说明原生内容确实变了；不比已消费前缀长，只能是原生已清空后重新输入。
          if (nextValue.length <= consumedTextRef.current.length) {
            consumedTextRef.current = "";
          }
          const pending = pendingTextOf(nextValue);
          // 少数键盘把回车 / Tab 当字符写进文本：提交到最后一个结束符为止，剩下的半段继续等待。
          let lastTerminatorEnd = -1;
          for (const match of pending.matchAll(TERMINATOR_PATTERN)) {
            lastTerminatorEnd = (match.index ?? 0) + match[0].length;
          }
          if (lastTerminatorEnd > 0) {
            consumedTextRef.current += pending.slice(0, lastTerminatorEnd);
            scanner.submitTextInput(pending.slice(0, lastTerminatorEnd));
          }
          scheduleIdleDiscard();
        }}
        onFocus={() => updateCaptureState(true)}
        onKeyPress={(event) => {
          if (event.nativeEvent.key !== "Enter") return;
          // keyPress 不带原生全文；正常情况下紧跟着的 submitEditing 会带全文提交并取消兜底。
          clearEnterFallbackTimer();
          enterFallbackTimerRef.current = setTimeout(() => {
            enterFallbackTimerRef.current = null;
            submitNativeText(undefined);
          }, ENTER_FALLBACK_MS);
        }}
        onSubmitEditing={(event) => {
          submitNativeText(event.nativeEvent.text);
        }}
        showSoftInputOnFocus={false}
        style={styles.hiddenInput}
      />
    );
  },
);

TextInputHidScannerCapture.displayName = "TextInputHidScannerCapture";

const styles = createPosStyles((colors) => ({
  hiddenInput: {
    height: 1,
    left: -10_000,
    opacity: 0,
    position: "absolute",
    top: -10_000,
    width: 1,
  },
  // 不放到屏幕外：安卓 ScrollView 会滚到取得焦点的控件，坐标在屏幕外会把设置页拉回顶部。
  imeResetAnchor: {
    height: 1,
    left: 0,
    opacity: 0,
    position: "absolute",
    top: 0,
    width: 1,
  },
}));
