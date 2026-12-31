// 录语音的接线：麦克风、权限、App 切到后台时收掉。流程在 voice-recorder.ts。
import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync, useAudioRecorder } from "expo-audio";
import { useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import { deleteCacheFile } from "./attachment-files";
import { MAX_VOICE_MS } from "./attachments";
import { isInCall } from "./call-store";
import type { AttachmentFile } from "./types";
import { enterRecordingMode, restoreAudioMode, VOICE_RECORDING_OPTIONS } from "./voice-audio";
import { stopVoice } from "./voice-player";
import { createVoiceRecorder, type VoiceProblem, type VoiceRecorderState } from "./voice-recorder";

export function useVoiceRecorder(onRecorded: (file: AttachmentFile) => void, onProblem: (problem: VoiceProblem) => void) {
  const native = useAudioRecorder(VOICE_RECORDING_OPTIONS);
  const [state, setState] = useState<VoiceRecorderState>({ recording: false, elapsedMs: 0 });
  const callbacks = useRef({ onRecorded, onProblem });
  callbacks.current = { onRecorded, onProblem };

  const recorder = useMemo(
    () =>
      createVoiceRecorder({
        ensurePermission: async () => {
          const current = await getRecordingPermissionsAsync();
          if (current.granted) return "granted";
          if (!current.canAskAgain) return "denied";
          return (await requestRecordingPermissionsAsync()).granted ? "asked" : "denied";
        },
        start: async () => {
          stopVoice();
          await enterRecordingMode();
          // 每次都带上参数，才会新建一个文件，不会把上一条盖掉。
          await native.prepareToRecordAsync(VOICE_RECORDING_OPTIONS);
          native.record({ forDuration: MAX_VOICE_MS / 1000 });
        },
        stop: async () => {
          try {
            // 到一分钟时系统可能已经自己停了。
            if (native.isRecording) await native.stop();
            return native.uri;
          } finally {
            await restoreAudioMode();
          }
        },
        discardFile: deleteCacheFile,
        onChange: setState,
        onRecorded: ({ uri, durationMs }) =>
          callbacks.current.onRecorded({ kind: "voice", uri, durationMs, width: null, height: null }),
        onProblem: (problem) => callbacks.current.onProblem(problem),
        now: () => Date.now(),
        repeat: (run, everyMs) => {
          const timer = setInterval(run, everyMs);
          return () => clearInterval(timer);
        },
      }),
    [native],
  );

  useEffect(() => {
    // 来电、切到别的 App：录一半的不发，免得把不想发的也录进去。
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "background") void recorder.cancel();
    });
    return () => {
      subscription.remove();
      void recorder.cancel();
    };
  }, [recorder]);

  // 通话时麦克风归通话用。
  const press = async () => {
    if (isInCall()) callbacks.current.onProblem("call.errors.duringCall");
    else await recorder.press();
  };
  return { ...state, press, release: recorder.release, cancel: recorder.cancel };
}
