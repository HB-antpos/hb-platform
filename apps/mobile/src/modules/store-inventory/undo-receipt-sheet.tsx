// 撤销入库：先说清楚会减回去（退货单是加回来）多少、选原因，确认后才撤。单据页和入库列表共用。
import { useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { Button, Text } from "react-native-paper";
import { useQueryClient } from "@tanstack/react-query";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { ChipRow, PACK_COLORS, packStyles } from "@/modules/packing/components/pack-ui";
import { useSubmitLock } from "@/modules/store-cash/use-submit-lock";
import { undoReceipt } from "./api";
import { isChangedElsewhere } from "./errors";
import { documentTitle, undoReasonLabel } from "./labels";
import { formatQuantity } from "./logic";
import type { ReceiptDocument, UndoReason } from "./types";
import { NoteCard, useInventoryText } from "./ui";
import { refreshInventory } from "./use-store-inventory";

const REASONS: readonly UndoReason[] = ["wrong-document", "wrong-quantity", "goods-returned", "other"];
const MAX_NOTE_LENGTH = 300;

export function UndoReceiptSheet({ document, storeName, onClose, onDone }: {
  document: ReceiptDocument;
  storeName: string;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const { t, errorText } = useInventoryText();
  const queryClient = useQueryClient();
  const { busy, run } = useSubmitLock();
  const [reason, setReason] = useState<UndoReason>("wrong-document");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

  const submit = () => run(async () => {
    setError("");
    try {
      const outcome = await undoReceipt(document.documentType, document.documentGuid, reason, reason === "other" ? note : "");
      // 等各页的数都换成新的再收起来，不然会先看到一眼旧的。
      await refreshInventory(queryClient);
      const quantity = formatQuantity(Math.abs(outcome.quantity));
      onDone(outcome.quantity > 0 ? t("undo.doneReturn", { quantity }) : t("undo.done", { quantity }));
    } catch (submitError) {
      setError(errorText(submitError));
      if (isChangedElsewhere(submitError)) void refreshInventory(queryClient);
    }
  });

  const received = {
    count: document.receivedLineCount,
    quantity: formatQuantity(Math.abs(document.receivedQuantity)),
    store: storeName,
  };
  return (
    <BusinessSheet
      visible
      keepBelowStatusBar
      title={t("undo.title")}
      subtitle={documentTitle(document, t)}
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
            buttonColor={PACK_COLORS.danger}
            textColor={PACK_COLORS.white}
            loading={busy}
            disabled={busy}
            onPress={() => void submit()}
            style={[packStyles.button, packStyles.flex]}
            contentStyle={packStyles.buttonContent}
          >
            {t("undo.confirm")}
          </Button>
        </View>
      )}
    >
      <Text style={styles.description}>
        {document.receivedQuantity < 0 ? t("undo.descriptionReturn", received) : t("undo.description", received)}
      </Text>
      <Text style={styles.label}>{t("undo.reason")}</Text>
      <ChipRow
        label={t("undo.reason")}
        options={REASONS.map((key) => ({ key, label: undoReasonLabel(key, t) }))}
        value={reason}
        onChange={setReason}
      />
      {reason === "other" ? (
        <TextInput
          accessibilityLabel={t("undo.note")}
          placeholder={t("undo.note")}
          placeholderTextColor={PACK_COLORS.textSecondary}
          value={note}
          onChangeText={setNote}
          maxLength={MAX_NOTE_LENGTH}
          editable={!busy}
          multiline
          style={[packStyles.textInput, styles.note]}
        />
      ) : null}
      <NoteCard>{t("undo.lockedHint")}</NoteCard>
      {error ? <Text accessibilityLiveRegion="polite" style={packStyles.errorText}>{error}</Text> : null}
    </BusinessSheet>
  );
}

const styles = StyleSheet.create({
  description: { fontSize: 14, lineHeight: 21, color: PACK_COLORS.ink },
  label: { fontSize: 13, lineHeight: 18, color: PACK_COLORS.textSecondary },
  note: { paddingVertical: 12, textAlignVertical: "top" },
});
