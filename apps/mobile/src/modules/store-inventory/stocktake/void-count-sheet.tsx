// 作废一张盘点单：没提交的是不盘了，提交过的库存会退回去。录数量页和单张页共用。
import { useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { Button, Text } from "react-native-paper";
import { useQueryClient } from "@tanstack/react-query";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { PACK_COLORS, packStyles } from "@/modules/packing/components/pack-ui";
import { useSubmitLock } from "@/modules/store-cash/use-submit-lock";
import { refreshInventory } from "../use-store-inventory";
import { voidCount } from "./api";
import { useStocktakeText } from "./text";
import type { CountSummary } from "./types";

const MAX_REASON_LENGTH = 200;

export function VoidCountSheet({ count, title, onClose, onDone }: {
  /** status 是页面上看到的：点作废时别人刚好提交了，后端会拒绝，不会把提交过的也作废掉 */
  count: Pick<CountSummary, "countGuid" | "status" | "lineCount">;
  title: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t, tr, errorText } = useStocktakeText();
  const queryClient = useQueryClient();
  const { busy, run } = useSubmitLock();
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");

  const submit = () => run(async () => {
    setError("");
    try {
      await voidCount(count.countGuid, count.status, reason);
      onDone();
    } catch (voidError) {
      setError(errorText(voidError));
    }
    // 没成也要重新取：多半是别人刚动过这张单。
    void refreshInventory(queryClient);
  });

  return (
    <BusinessSheet
      visible
      keepBelowStatusBar
      title={t("void.title")}
      subtitle={title}
      dismissable={!busy}
      onDismiss={onClose}
      footer={(
        <View style={packStyles.buttons}>
          <Button
            mode="outlined"
            disabled={busy}
            onPress={onClose}
            style={[packStyles.button, packStyles.flex]}
            contentStyle={packStyles.buttonContent}
          >
            {tr("common:actions.cancel")}
          </Button>
          <Button
            mode="contained"
            buttonColor={PACK_COLORS.danger}
            textColor={PACK_COLORS.white}
            loading={busy}
            disabled={busy}
            onPress={() => void submit()}
            style={[packStyles.button, packStyles.flex]}
            contentStyle={packStyles.buttonContent}
          >
            {t("void.confirm")}
          </Button>
        </View>
      )}
    >
      <Text style={styles.description}>
        {count.status === "submitted" ? t("void.submitted") : t("void.open", { count: count.lineCount })}
      </Text>
      <TextInput
        accessibilityLabel={t("void.reason")}
        placeholder={t("void.reason")}
        placeholderTextColor={PACK_COLORS.textSecondary}
        value={reason}
        onChangeText={setReason}
        maxLength={MAX_REASON_LENGTH}
        editable={!busy}
        multiline
        style={[packStyles.textInput, styles.reason]}
      />
      {error ? <Text accessibilityLiveRegion="polite" style={packStyles.errorText}>{error}</Text> : null}
    </BusinessSheet>
  );
}

const styles = StyleSheet.create({
  description: { fontSize: 14, lineHeight: 21, color: PACK_COLORS.ink },
  reason: { paddingVertical: 12, textAlignVertical: "top" },
});
