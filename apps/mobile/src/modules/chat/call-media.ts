// 和 LiveKit（通话服务器）打交道的只有这一个文件：连接、收发声音和画面、切听筒和免提。
// LiveKit 在旧安装包里一加载就报错（没有它的原生部分），所以用到时才 require，而且要先确认原生通话模块在。
import { Platform } from "react-native";
import type { VideoTrackProps } from "@livekit/react-native";
import type { LocalVideoTrack, Participant, Room } from "livekit-client";
import HBCall from "../../../modules/hb-intercom/src/HBCallModule";

/** 断了以后最多重连这么久；服务端也是这么久没看到人就当他走了。 */
const RECONNECT_LIMIT_MS = 30_000;

export interface CallTile {
  userGuid: string;
  name: string;
  mine: boolean;
  micOff: boolean;
  speaking: boolean;
  /** 没开摄像头时为空，界面画头像。 */
  video: NonNullable<VideoTrackProps["trackRef"]> | null;
}

export interface CallMediaHandlers {
  onTiles: (tiles: CallTile[]) => void;
  onReconnecting: (reconnecting: boolean) => void;
  onWeak: (weak: boolean) => void;
  /** replaced：同一个账号在另一台手机上进来了；removed：被请出或者电话结束；lost：断线太久。 */
  onClosed: (reason: "replaced" | "removed" | "lost") => void;
}

function load() {
  const livekitPackages = require("./call-livekit") as typeof import("./call-livekit");
  // 苹果的声音由系统来电界面开关，不让 LiveKit 自己碰，不然锁屏接听会没有声音。
  livekitPackages.reactNative.registerGlobals({ autoConfigureAudioSession: false });
  return livekitPackages;
}

let loaded: ReturnType<typeof load> | null = null;
const livekit = () => (loaded ??= load());

/** 通话画面用的组件。只有正在通话（已经加载过 LiveKit）时才会用到。 */
export const getVideoView = () => livekit().reactNative.VideoTrack;

// ---- 声音

let audioActive = false;

/**
 * 苹果：系统说可以开声音了 / 要收回去了。开之前 LiveKit 不能碰声音。
 * 通话还没连上时先记着，连的时候再用。
 */
export function setCallAudioActive(active: boolean) {
  if (audioActive === active) return;
  audioActive = active;
  if (loaded) applyAppleAudio();
}

function applyAppleAudio() {
  if (Platform.OS !== "ios") return;
  const { AudioDeviceModule, AudioEngineAvailability, RTCAudioSession } = livekit().webrtc;
  if (audioActive) RTCAudioSession.audioSessionDidActivate();
  else RTCAudioSession.audioSessionDidDeactivate();
  void AudioDeviceModule.setEngineAvailability(audioActive ? AudioEngineAvailability.default : AudioEngineAvailability.none).catch(
    () => undefined,
  );
}

async function startAudio(speaker: boolean) {
  if (Platform.OS === "ios") {
    applyAppleAudio();
    return;
  }
  const { AudioSession, AndroidAudioTypePresets } = livekit().reactNative;
  await AudioSession.configureAudio({
    android: {
      // 接着耳机就走耳机；没接时视频默认外放、语音默认听筒。
      preferredOutputList: speaker
        ? ["bluetooth", "headset", "speaker", "earpiece"]
        : ["bluetooth", "headset", "earpiece", "speaker"],
      audioTypeOptions: AndroidAudioTypePresets.communication,
    },
  });
  await AudioSession.startAudioSession();
}

/** 免提开 / 关。关掉时回到耳机，没接耳机回到听筒。 */
export async function setCallSpeaker(on: boolean) {
  if (HBCall?.setSpeaker) {
    await HBCall.setSpeaker(on);
    return;
  }
  const { AudioSession } = livekit().reactNative;
  if (on) {
    await AudioSession.selectAudioOutput("speaker");
    return;
  }
  const outputs = await AudioSession.getAudioOutputs();
  const quiet = ["bluetooth", "headset", "earpiece"].find((output) => outputs.includes(output));
  if (quiet) await AudioSession.selectAudioOutput(quiet);
}

// ---- 一通电话

export type CallMedia = ReturnType<typeof createCallMedia>;

export function createCallMedia(handlers: CallMediaHandlers) {
  const { client } = livekit();
  const { ConnectionQuality, DisconnectReason, RoomEvent, Track, VideoPresets } = client;
  const room: Room = new client.Room({
    // 按画面在屏幕上的大小要清晰度，看不见的不要：人多时自动降到 360p 左右，省流量也不发烫。
    adaptiveStream: true,
    dynacast: true,
    // 收和发各用一条连接。新版默认合成一条：安卓上自己一开麦克风、摄像头就要重新协商，
    // 对方的画面会跟着停住，缩成小窗再展开就是黑的（安卓模拟器里实测过）。
    singlePeerConnection: false,
    videoCaptureDefaults: { facingMode: "user", resolution: VideoPresets.h540.resolution },
    reconnectPolicy: {
      nextRetryDelayInMs: ({ elapsedMs, retryCount }) =>
        elapsedMs > RECONNECT_LIMIT_MS ? null : Math.min(300 * 2 ** retryCount, 4_000),
    },
  });
  let closed = false;

  const tileOf = (participant: Participant, mine: boolean): CallTile => {
    const camera = participant.getTrackPublication(Track.Source.Camera);
    const microphone = participant.getTrackPublication(Track.Source.Microphone);
    return {
      userGuid: participant.identity,
      name: participant.name ?? "",
      mine,
      micOff: !microphone || microphone.isMuted,
      speaking: participant.isSpeaking,
      video: camera?.track && !camera.isMuted ? { participant, publication: camera, source: Track.Source.Camera } : null,
    };
  };

  // 一次变化常常连着来好几个事件，攒到一起只算一遍。
  let scheduled = false;
  const refresh = () => {
    if (scheduled || closed) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (closed) return;
      const others = [...room.remoteParticipants.values()]
        .sort((left, right) => (left.joinedAt?.getTime() ?? 0) - (right.joinedAt?.getTime() ?? 0))
        .map((participant) => tileOf(participant, false));
      handlers.onTiles([...others, tileOf(room.localParticipant, true)]);
    });
  };

  for (const event of [
    RoomEvent.ParticipantConnected,
    RoomEvent.ParticipantDisconnected,
    RoomEvent.TrackSubscribed,
    RoomEvent.TrackUnsubscribed,
    RoomEvent.TrackMuted,
    RoomEvent.TrackUnmuted,
    RoomEvent.LocalTrackPublished,
    RoomEvent.LocalTrackUnpublished,
    RoomEvent.ActiveSpeakersChanged,
  ] as const) {
    room.on(event, refresh);
  }
  room.on(RoomEvent.Reconnecting, () => handlers.onReconnecting(true));
  room.on(RoomEvent.Reconnected, () => {
    handlers.onReconnecting(false);
    refresh();
  });
  room.on(RoomEvent.ConnectionQualityChanged, (quality, participant) => {
    if (participant.isLocal) handlers.onWeak(quality === ConnectionQuality.Poor || quality === ConnectionQuality.Lost);
  });
  room.on(RoomEvent.Disconnected, (reason) => {
    if (closed) return;
    closed = true;
    handlers.onClosed(
      reason === DisconnectReason.DUPLICATE_IDENTITY
        ? "replaced"
        : reason === DisconnectReason.PARTICIPANT_REMOVED || reason === DisconnectReason.ROOM_DELETED
          ? "removed"
          : "lost",
    );
  });

  const cameraTrack = () => room.localParticipant.getTrackPublication(Track.Source.Camera)?.track as LocalVideoTrack | undefined;

  return {
    /** 连上并开麦克风。连不上会抛错。 */
    async connect(url: string, token: string, { speaker, muted }: { speaker: boolean; muted: boolean }): Promise<void> {
      await startAudio(speaker);
      await room.connect(url, token);
      if (closed) return;
      refresh();
      await room.localParticipant.setMicrophoneEnabled(!muted);
    },

    async setMuted(muted: boolean): Promise<void> {
      await room.localParticipant.setMicrophoneEnabled(!muted);
    },

    async setCamera(on: boolean, front: boolean): Promise<void> {
      await room.localParticipant.setCameraEnabled(on, { facingMode: front ? "user" : "environment" });
      refresh();
    },

    /** 前后摄像头互换。摄像头关着时不用做什么，下次打开按新的来。 */
    async flip(front: boolean): Promise<void> {
      await cameraTrack()?.restartTrack({ facingMode: front ? "user" : "environment" });
      refresh();
    },

    async close(): Promise<void> {
      closed = true;
      await room.disconnect().catch(() => undefined);
      if (Platform.OS !== "ios") await livekit().reactNative.AudioSession.stopAudioSession().catch(() => undefined);
    },
  };
}
