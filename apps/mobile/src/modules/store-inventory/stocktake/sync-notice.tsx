import { Alert, Pressable, StyleSheet, View } from "react-native";
import { Text } from "react-native-paper";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { PACK_COLORS } from "@/modules/packing/components/pack-ui";
import { leftCount } from "./draft";
import type { CountState } from "./session";
import { useStocktakeText } from "./text";

/** 没传上去是因为什么、人要不要做点什么。一切正常时不显示。 */
export function SyncNotice({ count, onRetry, onForget }: {
  count: Pick<CountState, "failure" | "draft">;
  onRetry: () => void;
  /** 单子没了：把手机上剩下的清掉 */
  onForget: () => void;
}) {
  const { t, tr, errorText } = useStocktakeText();
  const { failure } = count;
  const left = leftCount(count.draft);
  // 清掉就没了，换了店上班的还能等回到那家店再传：先问一句。
  const confirmForget = () => Alert.alert(t("sync.clearTitle", { count: left }), t("sync.clearMessage"), [
    { text: tr("common:actions.cancel"), style: "cancel" },
    { text: t("sync.clear"), style: "destructive", onPress: onForget },
  ]);
  switch (failure?.kind) {
    case undefined:
      return null;
    case "offline":
      return <ActionNote>{t("sync.offline")}</ActionNote>;
    case "busy":
      return <ActionNote>{t("sync.busy")}</ActionNote>;
    case "denied":
      return <ActionNote actionLabel={t("sync.retry")} onAction={onRetry}>{t("sync.denied")}</ActionNote>;
    case "gone":
      return <ActionNote actionLabel={t("sync.clear")} onAction={confirmForget}>{t("sync.gone", { count: left })}</ActionNote>;
    default:
      return (
        <ActionNote actionLabel={t("sync.retry")} onAction={onRetry}>
          {t("sync.failed", { reason: errorText(failure?.error) })}
        </ActionNote>
      );
  }
}

/** 橙底的提醒，右边可以带一个按钮。 */
function ActionNote({ children, actionLabel, onAction }: { children: string; actionLabel?: string; onAction?: () => void }) {
  return (
    <View style={styles.note} accessibilityLiveRegion="polite">
      <MaterialCommunityIcons name="alert-outline" size={18} color={PACK_COLORS.warning} />
      <Text style={styles.text}>{children}</Text>
      {actionLabel ? (
        <Pressable accessibilityRole="button" onPress={onAction} hitSlop={8} style={styles.action}>
          <Text style={styles.actionText}>{actionLabel}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  note: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: PACK_COLORS.warningBorder,
    backgroundColor: PACK_COLORS.warningBg,
  },
  text: { flex: 1, fontSize: 13, lineHeight: 18, color: PACK_COLORS.warning },
  action: { minHeight: 28, justifyContent: "center" },
  actionText: { fontSize: 13, lineHeight: 18, fontWeight: "700", color: PACK_COLORS.action },
});
