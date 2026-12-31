// 图片、语音和文件气泡。已发出的和「发送中」的共用，区别只在文件从哪里来。
import { useState } from "react";
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { HB_COLORS } from "@/shared/theme/tokens";
import { localImageUri } from "./attachment-files";
import { describeFile, fileIconOf, fitImage, formatDuration, type AttachmentInfo } from "./attachments";
import type { ChatTranslate } from "./display";
import { isAttachmentGone } from "./errors";
import { useIsVoiceHeard } from "./heard-voices";
import { useAttachmentUrl } from "./hooks";
import { CHAT_COLORS } from "./ui";
import { useVoicePlayer } from "./voice-player";

export function ImageBubble({ t, attachment, label, side, onOpen, onLongPress }: {
  t: ChatTranslate;
  attachment: AttachmentInfo;
  /** 读屏用：谁发的图片。 */
  label: string;
  /** 固定成这么大的方块；不传就按图片原来的比例。 */
  side?: number;
  onOpen: (uri: string) => void;
  onLongPress: () => void;
}) {
  const local = localImageUri(attachment.attachmentId);
  const remote = useAttachmentUrl(attachment.attachmentId, !local);
  const uri = local ?? remote.data ?? null;
  // 地址过期或网络断了会加载失败，点一下重新要地址。
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const failed = remote.isError || (uri !== null && failedUri === uri);
  const gone = isAttachmentGone(remote.error);
  const size = side ? { width: side, height: side } : fitImage(attachment.width, attachment.height);
  return (
    <Pressable
      accessibilityRole="imagebutton"
      accessibilityLabel={label}
      delayLongPress={350}
      onLongPress={onLongPress}
      onPress={() => {
        if (gone) return;
        if (failed) {
          setFailedUri(null);
          void remote.refetch();
        } else if (uri) onOpen(uri);
      }}
      style={({ pressed }) => [styles.image, size, pressed && styles.pressed]}
    >
      {uri && !failed ? (
        <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" onError={() => setFailedUri(uri)} />
      ) : failed ? (
        <>
          <MaterialCommunityIcons name={gone ? "image-off-outline" : "refresh"} size={24} color={HB_COLORS.textSecondary} />
          <Text style={styles.hint}>{t(gone ? "attachment.expired" : "attachment.reload")}</Text>
        </>
      ) : (
        <ActivityIndicator color={HB_COLORS.textSecondary} />
      )}
    </Pressable>
  );
}

/** 还没发出去的图片：直接显示手机上的文件。 */
export function LocalImage({ uri, width, height }: { uri: string; width: number; height: number }) {
  return (
    <View style={[styles.image, fitImage(width, height)]}>
      <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" />
    </View>
  );
}

/** 柱子的高低只是装饰，服务端不存波形。 */
const BARS = [8, 14, 20, 11, 17, 22, 13, 18, 9, 15];

export function VoiceBubble({ t, messageId, mine, durationMs, onPress, onLongPress }: {
  t: ChatTranslate;
  /** 还没发出去的没有编号，不能播放。 */
  messageId: string | null;
  mine: boolean;
  durationMs: number;
  onPress?: () => void;
  onLongPress?: () => void;
}) {
  const active = useVoicePlayer((state) => messageId !== null && state.messageId === messageId);
  const loading = useVoicePlayer((state) => active && state.loading);
  // 取整到第几根柱子，播放时每秒只重画几次。
  const played = useVoicePlayer((state) => (active ? Math.ceil(state.progress * BARS.length) : 0));
  const heard = useIsVoiceHeard(messageId ?? "");
  const unheard = !mine && messageId !== null && !heard;
  const duration = formatDuration(durationMs);
  const color = mine ? HB_COLORS.white : HB_COLORS.action;
  // 录得越长气泡越宽。
  const bars = BARS.slice(0, Math.min(BARS.length, 5 + Math.floor(durationMs / 4000)));
  return (
    <View style={styles.voiceLine}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[t(active ? "voice.stop" : "voice.play", { duration }), unheard ? t("voice.unheard") : ""].filter(Boolean).join(", ")}
        disabled={!onPress}
        delayLongPress={350}
        onPress={onPress}
        onLongPress={onLongPress}
        style={({ pressed }) => [styles.voice, mine ? styles.voiceMine : styles.voiceOther, pressed && styles.pressed]}
      >
        {loading ? (
          <ActivityIndicator size={26} color={color} />
        ) : (
          <MaterialCommunityIcons name={active ? "pause-circle" : "play-circle"} size={26} color={color} />
        )}
        <View style={styles.bars}>
          {bars.map((height, index) => (
            <View
              key={index}
              style={{ width: 3, height, borderRadius: 2, backgroundColor: color, opacity: !active || index < played ? 1 : 0.4 }}
            />
          ))}
        </View>
        <Text style={[styles.duration, mine && styles.durationMine]}>{duration}</Text>
      </Pressable>
      {unheard ? <View style={styles.unheard} /> : null}
    </View>
  );
}

/** 点一下下载并打开。文件名最多两行，截掉时看下面那行也知道是什么格式。 */
export function FileBubble({ t, mine, name, sizeBytes, onOpen, onLongPress }: {
  t: ChatTranslate;
  mine: boolean;
  name: string;
  sizeBytes: number;
  /** 打开或失败才结束，期间转圈。还没发出去的不传，不能点。 */
  onOpen?: () => Promise<void>;
  onLongPress?: () => void;
}) {
  const [opening, setOpening] = useState(false);
  const color = mine ? HB_COLORS.white : HB_COLORS.action;
  const meta = describeFile(name, sizeBytes);
  const open = async () => {
    if (!onOpen || opening) return;
    setOpening(true);
    await onOpen();
    setOpening(false);
  };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[t("file.open", { name }), meta].filter(Boolean).join(", ")}
      accessibilityState={{ busy: opening }}
      disabled={!onOpen}
      delayLongPress={350}
      onPress={() => void open()}
      onLongPress={onLongPress}
      style={({ pressed }) => [styles.file, mine ? styles.voiceMine : styles.voiceOther, pressed && styles.pressed]}
    >
      <View style={styles.fileIcon}>
        {opening ? <ActivityIndicator size={26} color={color} /> : <MaterialCommunityIcons name={fileIconOf(name)} size={32} color={color} />}
      </View>
      <View style={styles.fileText}>
        <Text style={[styles.fileName, mine && styles.durationMine]} numberOfLines={2}>{name}</Text>
        {meta ? <Text style={[styles.fileMeta, mine && styles.fileMetaMine]} numberOfLines={1}>{meta}</Text> : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  image: {
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    borderRadius: 14,
    overflow: "hidden",
    backgroundColor: HB_COLORS.outlineMuted,
  },
  hint: { paddingHorizontal: 6, fontSize: 12, lineHeight: 16, textAlign: "center", color: HB_COLORS.textSecondary },
  voiceLine: { flexDirection: "row", alignItems: "center", gap: 8 },
  voice: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44, paddingHorizontal: 12, borderRadius: 14 },
  voiceOther: { backgroundColor: HB_COLORS.white, borderWidth: 1, borderColor: HB_COLORS.outlineMuted },
  voiceMine: { backgroundColor: HB_COLORS.action },
  bars: { flexDirection: "row", alignItems: "center", gap: 3, height: 24 },
  duration: { fontSize: 15, lineHeight: 20, color: HB_COLORS.textPrimary, fontVariant: ["tabular-nums"] },
  durationMine: { color: HB_COLORS.white },
  file: { flexDirection: "row", alignItems: "center", gap: 10, width: 240, maxWidth: "100%", minHeight: 44, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 14 },
  // 转圈和图标大小不同，占一样宽，文件名不会左右跳。
  fileIcon: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  fileText: { flex: 1, minWidth: 0, gap: 2 },
  fileName: { fontSize: 15, lineHeight: 20, color: HB_COLORS.textPrimary },
  fileMeta: { fontSize: 12, lineHeight: 16, color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  fileMetaMine: { color: HB_COLORS.white, opacity: 0.85 },
  unheard: { width: 8, height: 8, borderRadius: 4, backgroundColor: CHAT_COLORS.unread },
  pressed: { opacity: 0.72 },
});
