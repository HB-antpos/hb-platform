import { Platform } from "react-native";

/** 原生模块名与事件名，和 modules/hb-hid-keys 的 Kotlin 端保持一致（有源码契约测试核对）。 */
export const HID_KEYS_NATIVE_MODULE_NAME = "HBHidKeys";
export const HID_KEYS_SCAN_EVENT = "onScan";

export type HidKeysScanEvent = Readonly<{
  value?: unknown;
  deviceId?: unknown;
  deviceName?: unknown;
}>;

export type HidKeysSubscription = Readonly<{ remove(): void }>;

/** 主窗口当时有没有焦点、焦点在哪类控件上（原生只给类名；没有控件拿焦点时为 null）。 */
export type HidKeysWindowFocus = Readonly<{
  windowFocused?: unknown;
  focusedView?: unknown;
}>;

export type HidKeysNativeModule = Readonly<{
  setCaptureEnabled(enabled: boolean): void;
  addListener(
    eventName: typeof HID_KEYS_SCAN_EVENT,
    listener: (event: HidKeysScanEvent) => void,
  ): HidKeysSubscription;
  /** vc22 起的原生包才有；更早的包没有，调用方要当它可能不存在。 */
  getWindowFocus?(): Promise<HidKeysWindowFocus>;
}>;

export type NativeHidKeyCapture = Readonly<{
  /**
   * 申请原生扫码拦截并登记整码接收方，返回释放函数。
   * 只有最后一个申请者收到整码；全部释放后关闭原生拦截。
   */
  acquire(onScan: (value: string) => void): () => void;
  /** 读主窗口焦点；原生包没有这个方法时不提供。 */
  getWindowFocus?(): Promise<HidKeysWindowFocus>;
}>;

let imeFocusRecoveries = 0;

/** 记一次「发现窗口里没有任何控件拿焦点，重新让锚点取焦点」，随扫码按键汇总日志上报。 */
export function noteImeFocusRecovery(): void {
  imeFocusRecoveries += 1;
}

/** 取走自上次以来的补焦点次数。 */
export function drainImeFocusRecoveries(): number {
  const count = imeFocusRecoveries;
  imeFocusRecoveries = 0;
  return count;
}

/**
 * 只有安卓平板原生包带 HBHidKeys 模块（modules/hb-hid-keys）。iPad 上键盘模式扫码枪靠隐藏输入框，
 * 没有安卓的输入法与焦点问题，一律返回 null；没带该模块的旧安卓原生包也返回 null，退回隐藏输入框。
 */
export function loadHidKeysNativeModule(): HidKeysNativeModule | null {
  if (Platform.OS !== "android") return null;
  // 同步 require：Node / Jest 测试不触碰 expo 原生入口。
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { requireOptionalNativeModule } = require("expo") as typeof import("expo");
  return requireOptionalNativeModule<HidKeysNativeModule>(HID_KEYS_NATIVE_MODULE_NAME);
}

/**
 * 页面切换时新旧两页的扫码捕获可能短暂同时启用；整码只交给最后启用的那一个（栈顶），
 * 否则同一枪会被两页各处理一次（例如加购两次）。
 */
export function createNativeHidKeyCapture(module: HidKeysNativeModule): NativeHidKeyCapture {
  const receivers: { readonly onScan: (value: string) => void }[] = [];
  let subscription: HidKeysSubscription | null = null;

  const handleEvent = (event: HidKeysScanEvent): void => {
    const value = event?.value;
    if (typeof value !== "string" || value.length === 0) return;
    receivers.at(-1)?.onScan(value);
  };

  // 原生方法是宿主对象上的函数，经闭包调用，不拆下来单独传；同步抛错也转成失败的 Promise。
  const getWindowFocus =
    typeof module.getWindowFocus === "function"
      ? () => Promise.resolve().then(() => module.getWindowFocus!())
      : undefined;

  return {
    ...(getWindowFocus ? { getWindowFocus } : {}),
    acquire(onScan) {
      // 每次申请用独立的登记项，同一个回调重复申请也能各自释放。
      const receiver = { onScan };
      receivers.push(receiver);
      if (!subscription) {
        subscription = module.addListener(HID_KEYS_SCAN_EVENT, handleEvent);
      }
      module.setCaptureEnabled(true);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const index = receivers.lastIndexOf(receiver);
        if (index >= 0) receivers.splice(index, 1);
        if (receivers.length > 0) return;
        module.setCaptureEnabled(false);
        subscription?.remove();
        subscription = null;
      };
    },
  };
}

let sharedCapture: NativeHidKeyCapture | null | undefined;

/** 进程内共用一份原生扫码拦截；没有原生模块时为 null（调用方退回隐藏输入框）。 */
export function getNativeHidKeyCapture(): NativeHidKeyCapture | null {
  if (sharedCapture === undefined) {
    const module = loadHidKeysNativeModule();
    sharedCapture = module ? createNativeHidKeyCapture(module) : null;
  }
  return sharedCapture;
}
