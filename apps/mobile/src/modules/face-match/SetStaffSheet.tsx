// 抓拍详情「设为员工」覆盖层：搜本店员工 → 缺同意时就地记录电子同意 → 把这张抓拍照登记到员工名下。
//
// 做成详情内的覆盖层而不是新页面 / 新 Modal：人脸预览由详情把已读到的图片传进来（本组件不读图、不持有图片字节），
// 应用离开前台时详情整体关闭，本覆盖层随之丢弃。员工名单只放本组件 state，不进 react-query 缓存。
import { useEffect, useState, type ReactNode } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { Button, HelperText, IconButton, Text, TextInput } from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MonthDatePicker } from "@/components/attendance/MonthDatePicker";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { faceMatchApi } from "./api";
import { CONSENT_VERSION_MAX_LENGTH, NSW_NOTICE_MIN_DAYS, STAFF_KEYWORD_MAX_LENGTH } from "./constants";
import { todayYmd } from "./dates";
import { useFaceErrorMessage, useIssueText } from "./shared";
import {
  EMPTY_CONSENT_FORM,
  resolveStaffEnrollPlan,
  submitStaffEnrollment,
  validateConsentForm,
  type ConsentFormValues,
} from "./staff-enroll";
import type { FaceConsent, FaceEnrollment, FaceStaffCandidate } from "./types";
import { Notice, Tag } from "./ui";

type Loadable<T> = { status: "loading" } | { status: "loaded"; value: T } | { status: "error"; error: unknown };

const SEARCH_DEBOUNCE_MS = 300;

interface Props {
  source: { captureId: string; imageId: string; storeCode: string };
  storeLabel: string;
  /** 详情页已经读到的人脸小图（只负责展示）。 */
  preview: ReactNode;
  /** 提交中为 true：详情页据此忽略安卓返回键，避免提交到一半界面消失。 */
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
}

export function SetStaffSheet({ source, storeLabel, preview, onBusyChange, onClose }: Props) {
  const { t } = useAppTranslation(["faceMatch", "common"]);
  const insets = useSafeAreaInsets();
  const describeError = useFaceErrorMessage();
  const issueText = useIssueText();
  const [keyword, setKeyword] = useState("");
  const [staffList, setStaffList] = useState<Loadable<FaceStaffCandidate[]>>({ status: "loading" });
  const [staffReload, setStaffReload] = useState(0);
  const [selected, setSelected] = useState<FaceStaffCandidate | null>(null);
  const [consents, setConsents] = useState<Loadable<FaceConsent[]>>({ status: "loading" });
  const [consentReload, setConsentReload] = useState(0);
  const [form, setForm] = useState<ConsentFormValues>(EMPTY_CONSENT_FORM);
  const [showErrors, setShowErrors] = useState(false);
  const [dateOpen, setDateOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [result, setResult] = useState<FaceEnrollment | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setStaffList({ status: "loading" });
    const timer = setTimeout(() => {
      faceMatchApi.listStaff(source.storeCode, keyword, controller.signal).then(
        (value) => !controller.signal.aborted && setStaffList({ status: "loaded", value }),
        (error: unknown) => !controller.signal.aborted && setStaffList({ status: "error", error }),
      );
    }, keyword ? SEARCH_DEBOUNCE_MS : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [keyword, source.storeCode, staffReload]);

  // 已有登记的员工直接追加照片，用不到同意记录，不必读取。
  const needsConsents = selected !== null && selected.enrollmentState !== "active";
  const selectedGuid = selected?.userGuid ?? null;
  useEffect(() => {
    if (!needsConsents || !selectedGuid) return;
    const controller = new AbortController();
    setConsents({ status: "loading" });
    faceMatchApi.listConsents(selectedGuid, controller.signal).then(
      (value) => !controller.signal.aborted && setConsents({ status: "loaded", value }),
      (error: unknown) => !controller.signal.aborted && setConsents({ status: "error", error }),
    );
    return () => controller.abort();
  }, [consentReload, needsConsents, selectedGuid]);

  const now = new Date();
  // 同意记录还没读到时不给结论（否则会闪一下「需要新同意」）。
  const plan = !selected
    ? null
    : selected.enrollmentState === "active"
      ? resolveStaffEnrollPlan(selected, [], now)
      : consents.status === "loaded"
        ? resolveStaffEnrollPlan(selected, consents.value, now)
        : null;
  const errors = selected && plan?.kind === "newConsent" ? validateConsentForm(form, selected, now) : {};
  const fieldError = (field: keyof ConsentFormValues) => (showErrors ? issueText(errors[field]) : undefined);
  const patch = (next: Partial<ConsentFormValues>) => setForm((current) => ({ ...current, ...next }));

  const select = (staff: FaceStaffCandidate | null) => {
    setSelected(staff);
    setConsents({ status: "loading" });
    setForm(EMPTY_CONSENT_FORM);
    setShowErrors(false);
    setDateOpen(false);
    setSubmitError(null);
    // 返回名单时重读一次：登记状态可能刚被别人改过。
    if (!staff) setStaffReload((value) => value + 1);
  };

  const submit = async () => {
    if (!selected || !plan || submitting) return;
    setShowErrors(true);
    if (Object.keys(errors).length > 0) return;
    setSubmitting(true);
    onBusyChange(true);
    setSubmitError(null);
    try {
      const enrollment = await submitStaffEnrollment(faceMatchApi, {
        staff: selected,
        plan,
        form,
        source,
        now: new Date(),
        onConsentRecorded: (consent) =>
          setConsents((current) => ({ status: "loaded", value: current.status === "loaded" ? [...current.value, consent] : [consent] })),
      });
      setResult(enrollment);
    } catch (error) {
      setSubmitError(describeError(error));
    } finally {
      setSubmitting(false);
      onBusyChange(false);
    }
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <IconButton icon="close" accessibilityLabel={t("review.close")} disabled={submitting} onPress={onClose} />
        <Text style={styles.headerTitle} numberOfLines={1}>
          {t("staffEnroll.title")}
        </Text>
        <View style={styles.headerSpacer} />
      </View>

      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView contentContainerStyle={[styles.body, { paddingBottom: Math.max(insets.bottom, HB_SPACING.md) }]} keyboardShouldPersistTaps="handled">
          <View style={styles.previewRow}>
            <View style={styles.previewBox}>{preview}</View>
            <View style={styles.previewText}>
              <Text style={styles.strong}>{storeLabel}</Text>
              <Text style={styles.muted}>{t("staffEnroll.intro")}</Text>
            </View>
          </View>

          {result && selected ? (
            <>
              <Notice tone="success" text={`${t("staffEnroll.successTitle")} · ${t("staffEnroll.successContent", { name: selected.displayName, count: result.photoCount })}`} />
              <Button mode="contained" onPress={onClose}>
                {t("staffEnroll.done")}
              </Button>
            </>
          ) : !selected ? (
            <>
              <TextInput
                mode="outlined"
                dense
                value={keyword}
                onChangeText={setKeyword}
                maxLength={STAFF_KEYWORD_MAX_LENGTH}
                placeholder={t("staffEnroll.search")}
                autoCapitalize="none"
                autoCorrect={false}
                left={<TextInput.Icon icon="magnify" />}
                accessibilityLabel={t("staffEnroll.search")}
              />
              {staffList.status === "loading" ? (
                <View style={styles.state}>
                  <ActivityIndicator color={HB_COLORS.brand} />
                  <Text style={styles.muted}>{t("staffEnroll.searching")}</Text>
                </View>
              ) : staffList.status === "error" ? (
                <Notice tone="danger" text={describeError(staffList.error)} action={{ label: t("staffEnroll.retry"), onPress: () => setStaffReload((value) => value + 1) }} />
              ) : staffList.value.length === 0 ? (
                <Text style={[styles.muted, styles.state]}>{t("staffEnroll.empty")}</Text>
              ) : (
                staffList.value.map((staff) => (
                  <Pressable key={staff.userGuid} accessibilityRole="button" onPress={() => select(staff)} style={styles.staffRow}>
                    <View style={styles.flex}>
                      <Text style={styles.strong} numberOfLines={1}>
                        {staff.displayName}
                      </Text>
                      {staff.email ? (
                        <Text style={styles.muted} numberOfLines={1}>
                          {staff.email}
                        </Text>
                      ) : null}
                    </View>
                    <Tag label={t(staff.enrollmentState === "active" ? "staffEnroll.enrolled" : "staffEnroll.notEnrolled")} tone={staff.enrollmentState === "active" ? "success" : "neutral"} />
                  </Pressable>
                ))
              )}
            </>
          ) : (
            <>
              <View style={styles.staffRow}>
                <View style={styles.flex}>
                  <Text style={styles.strong}>{selected.displayName}</Text>
                  {selected.email ? <Text style={styles.muted}>{selected.email}</Text> : null}
                </View>
                <Button compact disabled={submitting} onPress={() => select(null)}>
                  {t("staffEnroll.change")}
                </Button>
              </View>

              {plan === null ? (
                consents.status === "error" ? (
                  <Notice tone="danger" text={describeError(consents.error)} action={{ label: t("staffEnroll.retry"), onPress: () => setConsentReload((value) => value + 1) }} />
                ) : (
                  <View style={styles.state}>
                    <ActivityIndicator color={HB_COLORS.brand} />
                  </View>
                )
              ) : plan.kind === "append" ? (
                <Notice tone="info" text={t("staffEnroll.appendNotice", { name: selected.displayName })} />
              ) : plan.kind === "reuseConsent" ? (
                <Notice tone="info" text={t("staffEnroll.reuseNotice", { name: selected.displayName, version: plan.consent.consentVersion })} />
              ) : (
                <View style={styles.consent}>
                  <Text style={styles.strong}>{t("staffEnroll.consentTitle")}</Text>
                  <Notice tone="info" text={t("staffEnroll.purposeNotice")} />
                  <TextInput
                    mode="outlined"
                    dense
                    label={t("staffEnroll.version")}
                    value={form.consentVersion}
                    onChangeText={(consentVersion) => patch({ consentVersion })}
                    maxLength={CONSENT_VERSION_MAX_LENGTH}
                    disabled={submitting}
                    error={Boolean(fieldError("consentVersion"))}
                  />
                  <HelperText type={fieldError("consentVersion") ? "error" : "info"} visible>
                    {fieldError("consentVersion") ?? t("staffEnroll.versionHint")}
                  </HelperText>
                  {selected.requiresNswNotice ? (
                    <>
                      <Text style={styles.label}>{t("staffEnroll.noticeDate")}</Text>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ expanded: dateOpen, disabled: submitting }}
                        disabled={submitting}
                        onPress={() => setDateOpen((open) => !open)}
                        style={styles.dateField}
                      >
                        <Text style={form.nswNoticeDate ? styles.strong : styles.muted}>{form.nswNoticeDate || t("staffEnroll.noticePlaceholder")}</Text>
                        <MaterialCommunityIcons name="calendar-month-outline" size={20} color={HB_COLORS.textSecondary} />
                      </Pressable>
                      {dateOpen ? (
                        <MonthDatePicker
                          allowEmpty
                          value={form.nswNoticeDate}
                          maxDate={todayYmd(now)}
                          disabled={submitting}
                          onChange={(nswNoticeDate) => {
                            patch({ nswNoticeDate });
                            setDateOpen(false);
                          }}
                        />
                      ) : null}
                      <HelperText type={fieldError("nswNoticeDate") ? "error" : "info"} visible>
                        {fieldError("nswNoticeDate") ?? t("staffEnroll.noticeHint", { days: NSW_NOTICE_MIN_DAYS })}
                      </HelperText>
                    </>
                  ) : null}
                  <Pressable
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: form.agreed, disabled: submitting }}
                    disabled={submitting}
                    onPress={() => patch({ agreed: !form.agreed })}
                    style={styles.checkRow}
                  >
                    <MaterialCommunityIcons name={form.agreed ? "checkbox-marked" : "checkbox-blank-outline"} size={24} color={form.agreed ? HB_COLORS.action : HB_COLORS.textSecondary} />
                    <Text style={styles.checkLabel}>{t("staffEnroll.agree")}</Text>
                  </Pressable>
                  {fieldError("agreed") ? <HelperText type="error" visible>{fieldError("agreed")}</HelperText> : null}
                </View>
              )}

              {submitError ? <Notice tone="danger" text={submitError} /> : null}
              {plan ? (
                <>
                  <Text style={styles.muted}>{t("staffEnroll.qualityHint")}</Text>
                  <Button mode="contained" loading={submitting} disabled={submitting} onPress={() => void submit()}>
                    {t(plan.kind === "append" ? "staffEnroll.submitAppend" : "staffEnroll.submit")}
                  </Button>
                </>
              ) : null}
            </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { ...StyleSheet.absoluteFillObject, backgroundColor: HB_COLORS.background },
  flex: { flex: 1 },
  header: { flexDirection: "row", alignItems: "center" },
  headerTitle: { flex: 1, fontSize: 17, fontWeight: "700", color: HB_COLORS.textPrimary },
  headerSpacer: { width: 48 },
  body: { padding: HB_SPACING.md, gap: HB_SPACING.sm },
  previewRow: { flexDirection: "row", gap: HB_SPACING.sm, alignItems: "center" },
  previewBox: { width: 90, height: 120, borderRadius: HB_RADIUS.control, overflow: "hidden", backgroundColor: HB_COLORS.surfaceMuted },
  previewText: { flex: 1, gap: 4 },
  strong: { fontSize: 15, fontWeight: "700", color: HB_COLORS.textPrimary },
  muted: { fontSize: 12, lineHeight: 18, color: HB_COLORS.textSecondary },
  label: { fontSize: 13, color: HB_COLORS.textSecondary },
  state: { paddingVertical: HB_SPACING.lg, alignItems: "center", textAlign: "center", gap: HB_SPACING.xs },
  staffRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.sm,
    minHeight: 56,
    paddingHorizontal: HB_SPACING.md,
    paddingVertical: HB_SPACING.xs,
    borderRadius: HB_RADIUS.control,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: HB_COLORS.outlineMuted,
    backgroundColor: HB_COLORS.white,
  },
  consent: { gap: HB_SPACING.xs },
  dateField: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 44,
    paddingHorizontal: HB_SPACING.md,
    borderRadius: HB_RADIUS.control,
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    backgroundColor: HB_COLORS.white,
  },
  checkRow: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs, minHeight: 44 },
  checkLabel: { flex: 1, fontSize: 14, color: HB_COLORS.textPrimary },
});
