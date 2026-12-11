import { useEffect, useState } from "react";
import { NativeEventEmitter, NativeModules } from "react-native";

/**
 * 电源状态来源：读一次当前状态，并在插电 / 拔电时收到通知。
 * 状态值沿用原生模块的写法：unplugged（没接电源）、charging、full、unknown。
 */
export type PowerStateSource = Readonly<{
  read(): Promise<string | undefined>;
  subscribe(listener: (batteryState: string | undefined) => void): () => void;
}>;

/** react-native-device-info 的原生模块里这里用到的部分。 */
export type PowerStateNativeModule = {
  getPowerState(): Promise<{ batteryState?: unknown } | null | undefined>;
  addListener(eventName: string): void;
  removeListeners(count: number): void;
};

const POWER_STATE_EVENT = "RNDeviceInfo_powerStateDidChange";

function batteryStateOf(payload: { batteryState?: unknown } | null | undefined): string | undefined {
  const value = payload?.batteryState;
  return typeof value === "string" ? value : undefined;
}

/**
 * 取电源状态来源；原生包里没有这个模块时返回 null（调用方按「不知道」处理）。
 *
 * 中文注释：
 * 这里故意直接读原生模块，不 import react-native-device-info 的 JS 入口：
 * 那个入口在原生模块缺失时一导入就抛错。大屏的热更新按 App 版本号下发，同一版本号下
 * 可能还有没带这个原生模块的旧安装包，根布局里静态导入会让那些平板一启动就崩。
 */
export function loadPowerStateSource(
  native: PowerStateNativeModule | null | undefined = NativeModules.RNDeviceInfo as
    | PowerStateNativeModule
    | null
    | undefined,
): PowerStateSource | null {
  if (!native || typeof native.getPowerState !== "function") return null;
  return {
    async read() {
      return batteryStateOf(await native.getPowerState());
    },
    subscribe(listener) {
      const subscription = new NativeEventEmitter(native).addListener(
        POWER_STATE_EVENT,
        (payload: { batteryState?: unknown } | null | undefined) => {
          listener(batteryStateOf(payload));
        },
      );
      return () => {
        subscription.remove();
      };
    },
  };
}

/** 当前电源状态；还没读到、读取失败或没有来源时是 undefined。 */
export function useBatteryState(source: PowerStateSource | null): string | undefined {
  const [batteryState, setBatteryState] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (!source) return undefined;
    // 插拔通知比第一次读取先到时，以通知为准，不让较旧的读取结果盖回去。
    let settled = false;
    const unsubscribe = source.subscribe((next) => {
      settled = true;
      setBatteryState(next);
    });
    source.read().then(
      (initial) => {
        if (!settled) setBatteryState(initial);
      },
      // 读不到就保持 undefined：调用方按接着电处理，屏幕照旧常亮。
      () => undefined,
    );
    return () => {
      settled = true;
      unsubscribe();
    };
  }, [source]);

  return batteryState;
}
