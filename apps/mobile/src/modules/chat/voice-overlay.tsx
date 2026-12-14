// 录音时浮在输入栏上方的提示：录了多久、松开会怎样。不挡手势。
import { StyleSheet, Text, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS } from "@/shared/theme/tokens";
import { MAX_VOICE_MS } from "./attachments";

/** 剩这么多时开始倒数。 */
const WARN_REMAINING_MS = 10_000;

const clock = (ms: number) => {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

export function VoiceOverlay({ elapsedMs, cancelling }: { elapsedMs: number; cancelling: boolean }) {
  const { t } = useAppTranslation("chat");
  const remaining = MAX_VOICE_MS - elapsedMs;
  return (
    <View pointerEvents="none" style={styles.anchor}>
      <View style={[styles.card, cancelling && styles.cardCancel]}>
        <MaterialCommunityIcons name={cancelling ? "delete-outline" : "microphone"} size={36} color={HB_COLORS.white} />
        <Text style={styles.time}>{`${clock(elapsedMs)} / ${clock(MAX_VOICE_MS)}`}</Text>
        <Text style={styles.hint}>
          {cancelling
            ? t("voice.releaseToCancel")
            : remaining <= WARN_REMAINING_MS
              ? t("voice.remaining", { count: Math.max(0, Math.ceil(remaining / 1000)) })
              : t("voice.slideToCancel")}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // 挂在输入行里，往上伸出去盖住消息列表的底部。
  anchor: { position: "absolute", left: 0, right: 0, bottom: 66, alignItems: "center" },
  card: { minWidth: 220, alignItems: "center", gap: 6, paddingHorizontal: 24, paddingVertical: 18, borderRadius: HB_RADIUS.sheet, backgroundColor: "#344054" },
  cardCancel: { backgroundColor: HB_COLORS.danger },
  time: { fontSize: 22, lineHeight: 28, fontWeight: "600", color: HB_COLORS.white, fontVariant: ["tabular-nums"] },
  hint: { fontSize: 13, lineHeight: 18, color: "rgba(255,255,255,0.85)" },
});
