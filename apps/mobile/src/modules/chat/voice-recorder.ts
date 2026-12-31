// 按住录音的流程：按下 → 准备 → 录音 → 松开发送 / 上滑取消 / 到一分钟自动发。
// 真正的麦克风由 use-voice-recorder.ts 注入，这里只管先后顺序：手指松开可能比麦克风准备好还早。
import { MAX_VOICE_MS, MIN_VOICE_MS } from "./attachments";

const TICK_MS = 200;

export type VoiceProblem = "voice.permissionDenied" | "voice.permissionGranted" | "voice.tooShort" | "voice.failed" | "call.errors.duringCall";

export interface VoiceRecorderState {
  /** 准备麦克风也算在录，界面上马上有反应。 */
  recording: boolean;
  elapsedMs: number;
}

export interface VoiceRecorderDeps {
  /** 麦克风权限。asked：刚弹过系统询问，手指已经离开按钮，要请他再按一次。 */
  ensurePermission: () => Promise<"granted" | "asked" | "denied">;
  start: () => Promise<void>;
  /** 停止录音，返回文件地址；没录成时返回 null。 */
  stop: () => Promise<string | null>;
  discardFile: (uri: string) => void;
  onChange: (state: VoiceRecorderState) => void;
  onRecorded: (voice: { uri: string; durationMs: number }) => void;
  onProblem: (problem: VoiceProblem) => void;
  now: () => number;
  /** 每隔一段时间执行一次，返回停止函数。 */
  repeat: (run: () => void, everyMs: number) => () => void;
}

const IDLE: VoiceRecorderState = { recording: false, elapsedMs: 0 };

export function createVoiceRecorder(deps: VoiceRecorderDeps) {
  let phase: "idle" | "starting" | "recording" | "stopping" = "idle";
  /** 还在准备时就松手或上滑了，等准备完立刻收掉。 */
  let abandoned: "release" | "cancel" | null = null;
  let startedAt = 0;
  let stopTicking = () => {};

  async function press() {
    if (phase !== "idle") return;
    phase = "starting";
    abandoned = null;
    try {
      const permission = await deps.ensurePermission();
      if (permission !== "granted") {
        phase = "idle";
        deps.onProblem(permission === "asked" ? "voice.permissionGranted" : "voice.permissionDenied");
        return;
      }
      if (!abandoned) {
        deps.onChange({ recording: true, elapsedMs: 0 });
        await deps.start();
        startedAt = deps.now();
      }
    } catch {
      await deps.stop().catch(() => null);
      phase = "idle";
      deps.onChange(IDLE);
      deps.onProblem("voice.failed");
      return;
    }
    if (abandoned) {
      // 点一下就松开：没开始录的不用停，开始了的停掉并删文件。
      if (startedAt) await discard();
      phase = "idle";
      startedAt = 0;
      deps.onChange(IDLE);
      if (abandoned === "release") deps.onProblem("voice.tooShort");
      return;
    }
    phase = "recording";
    stopTicking = deps.repeat(() => {
      const elapsedMs = deps.now() - startedAt;
      if (elapsedMs >= MAX_VOICE_MS) void finish(true);
      else deps.onChange({ recording: true, elapsedMs });
    }, TICK_MS);
  }

  async function discard() {
    const uri = await deps.stop().catch(() => null);
    if (uri) deps.discardFile(uri);
  }

  async function finish(send: boolean) {
    if (phase === "starting") {
      abandoned = send ? "release" : "cancel";
      // 手指离开就收掉浮层，不等麦克风：系统迟迟不回话时，浮层会一直挂在屏幕上。
      deps.onChange(IDLE);
      return;
    }
    if (phase !== "recording") return;
    phase = "stopping";
    stopTicking();
    const durationMs = Math.min(deps.now() - startedAt, MAX_VOICE_MS);
    startedAt = 0;
    deps.onChange(IDLE);
    if (!send || durationMs < MIN_VOICE_MS) {
      await discard();
      phase = "idle";
      if (send) deps.onProblem("voice.tooShort");
      return;
    }
    const uri = await deps.stop().catch(() => null);
    phase = "idle";
    if (uri) deps.onRecorded({ uri, durationMs: Math.round(durationMs) });
    else deps.onProblem("voice.failed");
  }

  return { press, release: () => finish(true), cancel: () => finish(false) };
}
