// 语音消息用的系统声音设置。录音、播放时各切一次，用完还原，不影响扫码提示音。
import { AudioQuality, IOSOutputFormat, setAudioModeAsync, type AudioMode, type RecordingOptions } from "expo-audio";

/** 说话用单声道就够：一分钟约 250 KB，服务端上限 2 MB。两端都是 AAC，互相能放。 */
export const VOICE_RECORDING_OPTIONS: RecordingOptions = {
  extension: ".m4a",
  sampleRate: 22050,
  numberOfChannels: 1,
  bitRate: 32000,
  android: { outputFormat: "mpeg4", audioEncoder: "aac" },
  ios: { outputFormat: IOSOutputFormat.MPEG4AAC, audioQuality: AudioQuality.MEDIUM },
  web: {},
};

const BASE: Pick<AudioMode, "shouldPlayInBackground" | "shouldRouteThroughEarpiece"> = {
  shouldPlayInBackground: false,
  shouldRouteThroughEarpiece: false,
};

export const enterRecordingMode = () =>
  setAudioModeAsync({ ...BASE, allowsRecording: true, playsInSilentMode: true, interruptionMode: "doNotMix" });

/** 手机静音时也要能听到：是人自己点的播放。 */
export const enterPlaybackMode = () =>
  setAudioModeAsync({ ...BASE, allowsRecording: false, playsInSilentMode: true, interruptionMode: "duckOthers" });

export const restoreAudioMode = () =>
  setAudioModeAsync({ ...BASE, allowsRecording: false, playsInSilentMode: false, interruptionMode: "mixWithOthers" }).catch(() => undefined);
