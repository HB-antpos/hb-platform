// 新增 / 编辑前缀的表单（对应 Web 的 PrefixCodeFormModal）。
// 做成就地切换的一屏而不是弹窗：创建向导本身是原生 Modal，Paper 的 Portal 弹层会被它盖住。
import { useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { Button, HelperText, Icon, Switch, Text, TextInput, TouchableRipple } from "react-native-paper";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS } from "@/shared/theme/tokens";
import {
  PREFIX_CODE_MAX_LENGTH,
  PREFIX_DESCRIPTION_MAX_LENGTH,
  buildPrefixPayload,
  getPrefixApiErrorCode,
  isPrefixDescriptionTooLong,
  sanitizeSortOrderInput,
  validatePrefixCode,
  type PrefixCodeFormValues,
} from "./prefix-code-rules";
import type { SavePrefixCodePayload } from "./types";

export interface PrefixCodeFormProps {
  mode: "create" | "edit";
  initialValues: PrefixCodeFormValues;
  /** 只读显示的供应商（创建向导里管理某个供应商、或编辑已有前缀时）。 */
  fixedSupplierLabel?: string;
  /** 新增且供应商可选时：当前选中的供应商文字与打开选择器的回调。 */
  supplierPicker?: { label: string; supplierCode: string; open: () => void };
  /** 失败请抛错：表单就地提示并保持打开；成功由调用方切回列表。 */
  onSubmit: (payload: SavePrefixCodePayload) => Promise<void>;
  onCancel: () => void;
  resolveError: (error: unknown) => string;
}

export function PrefixCodeForm({ mode, initialValues, fixedSupplierLabel, supplierPicker, onSubmit, onCancel, resolveError }: PrefixCodeFormProps) {
  const { t } = useAppTranslation("domesticPurchase");
  const [values, setValues] = useState(initialValues);
  const [submitted, setSubmitted] = useState(false);
  const [nameError, setNameError] = useState("");
  const [formError, setFormError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  // state 在同一帧内不会立刻变，快速连点「保存」会重复提交，用 ref 同步拦住。
  const submittingRef = useRef(false);

  const ruleError = validatePrefixCode(values.prefixName);
  const ruleMessage = ruleError === "required"
    ? t("prefix.errors.required")
    : ruleError === "pattern"
      ? t("prefix.errors.pattern")
      : ruleError === "tooLong" ? t("prefix.errors.tooLong", { max: PREFIX_CODE_MAX_LENGTH }) : "";
  // 超长随输入即时提示；其余规则错误等点过一次保存再出现，避免一打开就满屏红字。
  const shownNameError = nameError || (ruleError === "tooLong" || submitted ? ruleMessage : "");
  const descriptionTooLong = isPrefixDescriptionTooLong(values.prefixDescription);
  const supplierCode = mode === "create" ? supplierPicker?.supplierCode ?? values.supplierCode : undefined;
  const supplierMissing = mode === "create" && !supplierCode;
  const patch = (next: Partial<PrefixCodeFormValues>) => { setValues((current) => ({ ...current, ...next })); setFormError(""); };

  const save = async () => {
    if (submittingRef.current) return;
    setSubmitted(true);
    if (ruleError || descriptionTooLong || supplierMissing) return;
    submittingRef.current = true;
    setSubmitting(true); setFormError(""); setNameError("");
    try {
      await onSubmit(buildPrefixPayload(values, supplierCode));
    } catch (error) {
      // 同一供应商下前缀重复：标在前缀字段上，比全局提示更好定位（与 Web 一致）。
      if (getPrefixApiErrorCode(error) === "PREFIX_NAME_EXISTS") setNameError(t("prefix.errors.duplicateName"));
      else setFormError(resolveError(error));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const nameLength = values.prefixName.trim().length;
  const descriptionLength = values.prefixDescription.trim().length;

  return <View style={styles.root}>
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
      <Text variant="titleMedium" style={styles.title}>
        {mode === "create" ? t("prefix.add") : t("prefix.editTitle", { name: initialValues.prefixName })}
      </Text>

      {supplierPicker && mode === "create" ? <>
        <TouchableRipple onPress={supplierPicker.open} disabled={submitting} accessibilityRole="button"
          accessibilityLabel={`${t("prefix.fields.supplier")}: ${supplierPicker.label}`} style={styles.choice}>
          <View style={styles.choiceRow}>
            <View style={styles.grow}>
              <Text variant="labelMedium" style={styles.muted}>{t("prefix.fields.supplier")}</Text>
              <Text variant="bodyLarge">{supplierPicker.label}</Text>
            </View>
            <Icon source="chevron-down" size={22} color={HB_COLORS.action} />
          </View>
        </TouchableRipple>
        {submitted && supplierMissing ? <HelperText type="error">{t("prefix.errors.supplierRequired")}</HelperText> : null}
      </> : <TextInput mode="outlined" dense disabled label={t("prefix.fields.supplier")} value={fixedSupplierLabel ?? ""} style={styles.input} />}

      <View>
        <TextInput
          mode="outlined"
          label={t("prefix.fields.prefixName")}
          value={values.prefixName}
          // 输入即转大写：所见即所存；保存时还会再整理一次首尾空白。
          onChangeText={(text) => { patch({ prefixName: text.toUpperCase() }); setNameError(""); }}
          autoCapitalize="characters"
          autoCorrect={false}
          autoFocus={mode === "create"}
          error={Boolean(shownNameError)}
          right={<TextInput.Affix text={`${nameLength} / ${PREFIX_CODE_MAX_LENGTH}`} textStyle={nameLength > PREFIX_CODE_MAX_LENGTH ? styles.over : undefined} />}
          style={[styles.input, styles.mono]}
          testID="prefix-form-name"
        />
        <HelperText type={shownNameError ? "error" : "info"}>{shownNameError || t("prefix.prefixHint")}</HelperText>
      </View>

      <View>
        <TextInput
          mode="outlined"
          label={t("prefix.fields.description")}
          value={values.prefixDescription}
          onChangeText={(prefixDescription) => patch({ prefixDescription })}
          multiline
          error={descriptionTooLong}
          style={styles.input}
        />
        <HelperText type={descriptionTooLong ? "error" : "info"} style={styles.counter}>
          {descriptionTooLong ? t("prefix.errors.descriptionTooLong", { max: PREFIX_DESCRIPTION_MAX_LENGTH }) : `${descriptionLength} / ${PREFIX_DESCRIPTION_MAX_LENGTH}`}
        </HelperText>
      </View>

      <View>
        <TextInput
          mode="outlined"
          dense
          label={t("prefix.fields.sortOrder")}
          value={values.sortOrder}
          onChangeText={(text) => patch({ sortOrder: sanitizeSortOrderInput(text) })}
          keyboardType="number-pad"
          style={styles.input}
        />
        <HelperText type="info">{t("prefix.sortHint")}</HelperText>
      </View>

      <View style={styles.switchRow}>
        <Text style={[styles.grow, styles.muted]}>{t("prefix.activeHint")}</Text>
        <Text>{t(values.isActive ? "prefix.status.active" : "prefix.status.inactive")}</Text>
        <Switch value={values.isActive} onValueChange={(isActive) => patch({ isActive })} accessibilityLabel={t("prefix.fields.status")} />
      </View>

      {formError ? <Text accessibilityRole="alert" style={styles.error}>{formError}</Text> : null}
    </ScrollView>
    <View style={styles.footer}>
      <Button disabled={submitting} onPress={onCancel} contentStyle={styles.button}>{t("prefix.actions.cancel")}</Button>
      <Button mode="contained" loading={submitting} disabled={submitting} onPress={() => void save()} contentStyle={styles.button} testID="prefix-form-save">
        {t("prefix.actions.save")}
      </Button>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { padding: 16, gap: 8, paddingBottom: 24 },
  title: { fontWeight: "700", color: HB_COLORS.textPrimary, marginBottom: 4 },
  input: { backgroundColor: HB_COLORS.white },
  mono: { fontVariant: ["tabular-nums"], letterSpacing: 1 },
  over: { color: HB_COLORS.danger },
  counter: { textAlign: "right" },
  grow: { flex: 1, gap: 2 },
  muted: { color: "#667085" },
  choice: { padding: 12, borderRadius: 8, borderWidth: 1, borderColor: HB_COLORS.outline, backgroundColor: HB_COLORS.white },
  choiceRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44 },
  switchRow: { flexDirection: "row", alignItems: "center", gap: 8, padding: 12, borderRadius: 8, backgroundColor: HB_COLORS.white, borderWidth: 1, borderColor: HB_COLORS.outlineMuted },
  error: { color: HB_COLORS.danger, lineHeight: 20 },
  footer: { flexDirection: "row", justifyContent: "space-between", paddingHorizontal: 16, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderColor: HB_COLORS.outline, backgroundColor: HB_COLORS.white },
  button: { minHeight: 44 },
});
