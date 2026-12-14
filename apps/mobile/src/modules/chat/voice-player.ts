// 播放语音消息。整个 App 同时只放一条：点另一条、开始录音、离开聊天页都会停掉正在放的。
import { createAudioPlayer, type AudioPlayer } from "expo-audio";
import { create } from "zustand";
import { enterPlaybackMode, restoreAudioMode } from "./voice-audio";

interface VoicePlayerState {
  /** 正在放（或正在加载）哪一条。 */
  messageId: string | null;
  loading: boolean;
  /** 0 到 1。 */
  progress: number;
}

const STOPPED: VoicePlayerState = { messageId: null, loading: false, progress: 0 };

export const useVoicePlayer = create<VoicePlayerState>(() => STOPPED);

let player: AudioPlayer | null = null;
/** 每次播放或停止都加一，晚回来的加载结果据此作废。 */
let turn = 0;

export function stopVoice() {
  turn += 1;
  if (player) {
    player.remove();
    player = null;
    void restoreAudioMode();
  }
  if (useVoicePlayer.getState().messageId) useVoicePlayer.setState(STOPPED);
}

/** loadUrl 抛错时停下并原样抛出，由页面提示（过期、断网）。放不出来也按失败抛。 */
export async function playVoice(messageId: string, durationMs: number, loadUrl: () => Promise<string>): Promise<void> {
  stopVoice();
  const mine = turn;
  useVoicePlayer.setState({ messageId, loading: true, progress: 0 });
  try {
    const uri = await loadUrl();
    if (mine !== turn) return;
    await enterPlaybackMode();
    if (mine !== turn) return;
    const current = createAudioPlayer({ uri }, { updateInterval: 200 });
    player = current;
    await new Promise<void>((resolve, reject) => {
      current.addListener("playbackStatusUpdate", (status) => {
        if (mine !== turn) return resolve();
        if (status.error) return reject(new Error("CHAT_VOICE_FAILED"));
        if (status.didJustFinish) {
          stopVoice();
          return resolve();
        }
        if (status.playing) {
          const total = status.duration > 0 ? status.duration * 1000 : durationMs;
          useVoicePlayer.setState({ loading: false, progress: total > 0 ? Math.min(1, (status.currentTime * 1000) / total) : 0 });
          // 开始出声就算放成功了；后面再出错也会走到上面停掉。
          resolve();
        }
      });
      current.play();
    });
  } catch (error) {
    if (mine !== turn) return;
    stopVoice();
    throw error;
  }
}
