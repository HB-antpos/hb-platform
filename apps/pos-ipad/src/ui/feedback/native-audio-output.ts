import type { AudioPlayer } from "expo-audio";
import { Platform } from "react-native";

/** 与 modules/hb-audio-output 的 Kotlin 端保持一致（有源码契约测试核对）。 */
export const AUDIO_OUTPUT_NATIVE_MODULE_NAME = "HBAudioOutput";

type AudioOutputNativeModule = Readonly<{
  keepOffHdmi(player: AudioPlayer): Promise<boolean>;
}>;

/**
 * 安卓平板接 HDMI 外接屏时，让该播放器仍从平板内置喇叭出声，响度跟着用户调的媒体音量走。
 * iPad 与旧安卓原生包（新 JS 经 OTA 发到旧包上）没有这个模块，什么都不做。
 */
export function keepPlayerOffHdmi(player: AudioPlayer): void {
  if (Platform.OS !== "android") return;
  try {
    // 同步 require：Node / Jest 测试不触碰 expo 原生入口。
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { requireOptionalNativeModule } = require("expo") as typeof import("expo");
    const nativeModule = requireOptionalNativeModule<AudioOutputNativeModule>(
      AUDIO_OUTPUT_NATIVE_MODULE_NAME,
    );
    // 路由只决定从哪里出声：失败就沿用系统默认，不能影响音效预载。
    void nativeModule?.keepOffHdmi(player).catch(() => undefined);
  } catch {
    // 同上。
  }
}
