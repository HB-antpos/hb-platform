import { useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { Button, Text } from "react-native-paper";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { MAX_REMARK_LENGTH, normalizeRemark } from "../packing-logic";
import { PACK_COLORS, packStyles } from "./pack-ui";

interface RemarkSheetProps {
  visible: boolean;
  title: string;
  /** 箱号 / 托盘号。 */
  subtitle: string;
  hint: string;
  initial: string | null;
  saving: boolean;
  errorMessage?: string | null;
  onDismiss: () => void;
  /** null = 删掉备注。 */
  onSave: (remark: string | null) => void;
}

/** 填写 / 修改备注（箱、托盘共用）；清空后保存就是删掉备注。 */
export function RemarkSheet({ visible, ...props }: RemarkSheetProps) {
  // 打开时才挂载，输入框每次都从现值开始，中途关闭不留草稿。
  return visible ? <RemarkSheetContent {...props} /> : null;
}

function RemarkSheetContent({
  title,
  subtitle,
  hint,
  initial,
  saving,
  errorMessage,
  onDismiss,
  onSave,
}: Omit<RemarkSheetProps, "visible">) {
  const { t } = useAppTranslation("packing");
  const [text, setText] = useState(initial ?? "");
  return (
    <BusinessSheet
      visible
      title={title}
      subtitle={subtitle}
      onDismiss={onDismiss}
      dismissable={!saving}
      footer={
        <View style={packStyles.buttons}>
          <Button
            mode="outlined"
            disabled={saving}
            onPress={onDismiss}
            style={[packStyles.button, packStyles.flexSmall]}
            contentStyle={packStyles.buttonContent}
          >
            {t("actions.cancel")}
          </Button>
          <Button
            mode="contained"
            loading={saving}
            disabled={saving}
            onPress={() => onSave(normalizeRemark(text))}
            style={[packStyles.button, packStyles.flex]}
            contentStyle={packStyles.buttonContent}
          >
            {t("remark.save")}
          </Button>
        </View>
      }
    >
      <View style={styles.body}>
        <TextInput
          accessibilityLabel={title}
          placeholder={t("remark.placeholder")}
          placeholderTextColor={PACK_COLORS.inkMuted}
          value={text}
          onChangeText={setText}
          maxLength={MAX_REMARK_LENGTH}
          multiline
          autoFocus
          editable={!saving}
          textAlignVertical="top"
          style={styles.input}
        />
        <View style={styles.foot}>
          <Text style={[packStyles.muted, styles.hint]}>{hint}</Text>
          <Text style={[packStyles.muted, styles.count]}>{`${text.length} / ${MAX_REMARK_LENGTH}`}</Text>
        </View>
        {errorMessage ? <Text style={packStyles.errorText}>{errorMessage}</Text> : null}
      </View>
    </BusinessSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 8 },
  input: {
    minHeight: 96,
    maxHeight: 180,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: PACK_COLORS.action,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    lineHeight: 23,
    color: PACK_COLORS.ink,
    backgroundColor: PACK_COLORS.white,
  },
  foot: { flexDirection: "row", gap: 12 },
  hint: { flex: 1 },
  count: { fontVariant: ["tabular-nums"] },
});
