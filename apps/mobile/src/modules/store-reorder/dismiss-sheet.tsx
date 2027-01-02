// 「不要」：这家店不想进这个商品。选一个原因，确认后它从「别店好卖」里去掉，过一段时间才会再推荐。
import { useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { Button, Text } from "react-native-paper";
import { useQueryClient } from "@tanstack/react-query";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { ChipRow, PACK_COLORS, packStyles } from "@/modules/packing/components/pack-ui";
import { useSubmitLock } from "@/modules/store-cash/use-submit-lock";
import { dismissReorderOpportunity } from "./api";
import { isChangedElsewhere } from "./errors";
import { dateText, DISMISS_REASONS, dismissReasonLabel, productTitle, type DismissReason } from "./labels";
import { MAX_DISMISS_REASON_LENGTH } from "./logic";
import type { ReorderOpportunity } from "./types";
import { useReorderText } from "./ui";
import { refreshReorder } from "./use-store-reorder";

export function DismissSheet({ opportunity, storeCode, today, onClose, onDone }: {
  opportunity: ReorderOpportunity;
  storeCode: string;
  today: string;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const { t, errorText } = useReorderText();
  const queryClient = useQueryClient();
  const { busy, run } = useSubmitLock();
  const [reason, setReason] = useState<DismissReason>("noSpace");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  // 选了「其它」就要写一句，不然留下的是一条看不出原因的记录。
  const isIncomplete = reason === "other" && !note.trim();

  const submit = () => run(async () => {
    setError("");
    try {
      // 后端存的是一句话：预设的原因就存界面上看到的那句，「其它」存自己写的。
      const outcome = await dismissReorderOpportunity(
        storeCode,
        opportunity.productCode,
        reason === "other" ? note : dismissReasonLabel(reason, t),
      );
      // 等列表换成新的再收起来，不然会先看到一眼还在的旧卡片。
      await refreshReorder(queryClient);
      // 多久之内不再推荐是后台定的，这里只照接口给的日期说。
      onDone(outcome?.expiresDate ? t("dismiss.done", { date: dateText(outcome.expiresDate, today, t) }) : t("dismiss.doneNoDate"));
    } catch (submitError) {
      setError(errorText(submitError));
      if (isChangedElsewhere(submitError)) void refreshReorder(queryClient);
    }
  });

  return (
    <BusinessSheet
      visible
      keepBelowStatusBar
      title={t("dismiss.title")}
      subtitle={productTitle(opportunity)}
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
            {t("common:actions.cancel")}
          </Button>
          <Button
            mode="contained"
            loading={busy}
            disabled={busy || isIncomplete}
            onPress={() => void submit()}
            style={[packStyles.button, packStyles.flex]}
            contentStyle={packStyles.buttonContent}
          >
            {t("dismiss.confirm")}
          </Button>
        </View>
      )}
    >
      <Text style={styles.label}>{t("dismiss.reason")}</Text>
      <ChipRow
        label={t("dismiss.reason")}
        options={DISMISS_REASONS.map((key) => ({ key, label: dismissReasonLabel(key, t) }))}
        value={reason}
        onChange={setReason}
      />
      {reason === "other" ? (
        <TextInput
          accessibilityLabel={t("dismiss.note", { max: MAX_DISMISS_REASON_LENGTH })}
          placeholder={t("dismiss.note", { max: MAX_DISMISS_REASON_LENGTH })}
          placeholderTextColor={PACK_COLORS.textSecondary}
          value={note}
          onChangeText={setNote}
          maxLength={MAX_DISMISS_REASON_LENGTH}
          editable={!busy}
          multiline
          style={[packStyles.textInput, styles.note]}
        />
      ) : null}
      {error ? <Text accessibilityLiveRegion="polite" style={packStyles.errorText}>{error}</Text> : null}
    </BusinessSheet>
  );
}

const styles = StyleSheet.create({
  label: { fontSize: 13, lineHeight: 18, color: PACK_COLORS.textSecondary },
  note: { paddingVertical: 12, textAlignVertical: "top" },
});
