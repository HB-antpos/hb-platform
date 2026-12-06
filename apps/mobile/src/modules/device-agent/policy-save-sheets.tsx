// 核对并保存、别人先保存了新版：两个全局弹层，挂在 policy/_layout 里，总览和分类页都能打开。
import { useMemo, useState } from "react";
import { Alert, Pressable, StyleSheet, TextInput as NativeTextInput, View } from "react-native";
import { ActivityIndicator, Icon, Text } from "react-native-paper";
import { StatusTag } from "@/components/device-management/primitives";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { useDeviceAgentPolicyEditor, type DeviceAgentPolicyEditor } from "./policy-draft";
import { getPolicyDraftMerge, type DeviceAgentPolicyDraft } from "./policy-draft-state";
import {
  getMissingRecommendedRestrictions,
  getPolicyRisks,
  getRelockedPolicyDevices,
  isPolicyRiskCountRequired,
  type DeviceAgentPolicyRisk,
  type DeviceAgentPolicyRiskKind,
} from "./policy-impact";
import { diffPolicyStoreCodes, type DeviceAgentPolicyChange } from "./policy-logic";
import {
  DEVICE_AGENT_POLICY_CATEGORY_ICONS,
  describePolicyRisk,
  formatPolicyCategories,
  formatPolicyChange,
  formatPolicyItemLabel,
  formatPolicyValue,
  joinPolicyTexts,
  type DeviceAgentPolicyFormat,
} from "./policy-presentation";
import { parsePolicyInteger, PolicyOption } from "./policy-sheet-parts";
import type { DeviceAgentPolicyCategory } from "./policy-types";
import { usePolicyFormat } from "./policy-ui";
import { formatDeviceAgentDateTime, formatDeviceAgentTitle } from "./presentation";
import { ActionButton, DeviceAgentBanner, deviceAgentStyles, HintText } from "./ui";

/** 「锁机 · 锁这些门店」：单独看一条改动也知道是哪一类。 */
function changeTitle(change: DeviceAgentPolicyChange, { t }: DeviceAgentPolicyFormat): string {
  return `${t(`categories.${change.category}`)} · ${formatPolicyItemLabel(change, t)}`;
}

// ───────────────────────── 核对并保存 ─────────────────────────

const RISK_CATEGORIES: Record<DeviceAgentPolicyRiskKind, DeviceAgentPolicyCategory> = {
  kiosk: "kiosk",
  cashierVersion: "cashier",
  cashierAnyTime: "cashier",
  rustdeskAnyTime: "rustdesk",
  rustdeskReinstall: "rustdesk",
  systemUpdateAutomatic: "system",
  findDevice: "findDevice",
  agent: "agent",
};

export function PolicyReviewSheet() {
  const editor = useDeviceAgentPolicyEditor();
  const { draft, reviewOpen } = editor;
  // 关掉即卸载：再打开要重新逐条确认。
  return draft && reviewOpen ? <PolicyReview editor={editor} draft={draft} /> : null;
}

function PolicyReview({ editor, draft }: { editor: DeviceAgentPolicyEditor; draft: DeviceAgentPolicyDraft }) {
  const { changes, devices, devicesFailed, saving, saveError, save, closeReview, refresh } = editor;
  const format = usePolicyFormat();
  const { t } = format;
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [counts, setCounts] = useState<Readonly<Record<string, string>>>({});

  const risks = useMemo(
    () => getPolicyRisks(draft.base.document, draft.document, changes, devices ?? [], draft.latest.availableAgentVersionCode),
    [draft, changes, devices],
  );
  // 确认跟着这条风险当时的内容走：平板列表刷新后影响的台数变了，原来的勾作废，要重新看过。
  const riskId = (risk: DeviceAgentPolicyRisk) => JSON.stringify(risk);
  const isConfirmed = (risk: DeviceAgentPolicyRisk) =>
    isPolicyRiskCountRequired(risk)
      ? parsePolicyInteger((counts[riskId(risk)] ?? "").trim()) === risk.affected
      : checked.has(riskId(risk));
  const remaining = risks.filter((risk) => !isConfirmed(risk)).length;
  const covered = new Set(risks.flatMap((risk) => risk.itemKeys));
  const others = changes.filter((change) => !covered.has(change.key));
  // 平板列表没读到就算不出影响几台，影响大的改动不能蒙着眼保存。
  const impactUnknown = risks.length > 0 && devices === null;
  const recommended = changes.some((change) => change.category === "kiosk" || change.category === "system")
    ? getMissingRecommendedRestrictions(draft.document)
    : [];
  const relocked = getRelockedPolicyDevices(draft.document, devices ?? []);
  const version = draft.base.policyVersion + 1;
  const irreversible = risks.some((risk) => describePolicyRisk(risk, changes, format).irreversible);

  const toggle = (id: string) =>
    setChecked((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <BusinessSheet
      visible
      title={t("review.title", { version })}
      subtitle={devices ? t("review.subtitle", { count: devices.length }) : t("review.subtitleNoCount")}
      onDismiss={closeReview}
      dismissable={!saving}
      keepBelowStatusBar
      footer={(
        <>
          {saveError ? <HintText tone="danger">{saveError}</HintText> : null}
          {remaining > 0 && !impactUnknown ? <Text style={styles.remaining}>{t("review.remaining", { count: remaining })}</Text> : null}
          <View style={deviceAgentStyles.buttonRow}>
            <View style={styles.backButton}>
              <ActionButton label={t("review.back")} disabled={saving} onPress={closeReview} />
            </View>
            <View style={styles.saveButton}>
              <SaveButton
                label={t(saving ? "review.saving" : "review.save", { version })}
                danger={irreversible}
                disabled={remaining > 0 || impactUnknown || changes.length === 0}
                loading={saving}
                onPress={() => void save()}
              />
            </View>
          </View>
        </>
      )}
    >
      {impactUnknown ? (
        <View style={styles.block}>
          <DeviceAgentBanner tone="warn" title={t("review.devicesMissing")} lines={[t("review.devicesMissingHint")]} />
          {devicesFailed ? <ActionButton label={t("review.retry")} icon="refresh" onPress={refresh} /> : <ActivityIndicator />}
        </View>
      ) : risks.length > 0 ? (
        <View style={styles.block}>
          <Text style={styles.sectionTitle}>{t("review.risks", { count: risks.length })}</Text>
          {risks.map((risk) => {
            const id = riskId(risk);
            return (
              <RiskCard
                key={risk.kind}
                risk={risk}
                changes={changes}
                format={format}
                checked={checked.has(id)}
                count={counts[id] ?? ""}
                onToggle={() => toggle(id)}
                onCount={(text) => setCounts((current) => ({ ...current, [id]: text }))}
              />
            );
          })}
        </View>
      ) : null}
      {relocked.length > 0 ? (
        <DeviceAgentBanner
          tone="warn"
          title={t("review.relockTitle", { count: relocked.length })}
          lines={[t("review.relockContent", { devices: joinPolicyTexts(relocked.map(formatDeviceAgentTitle), t) })]}
        />
      ) : null}
      {recommended.length > 0 ? (
        <DeviceAgentBanner
          tone="info"
          title={t("review.recommendedTitle")}
          lines={[t("review.recommendedContent", { items: joinPolicyTexts(recommended.map((name) => t(`items.restrictions.${name}`)), t) })]}
        />
      ) : null}
      {others.length > 0 ? (
        <View style={styles.block}>
          <Text style={styles.sectionTitle}>{t(risks.length > 0 ? "review.others" : "review.allChanges", { count: others.length })}</Text>
          <View style={styles.changeCard}>
            {others.map((change, index) => (
              <View key={change.key} style={[styles.change, index > 0 && styles.changeDivided]} accessible>
                <Text style={styles.changeTitle}>{changeTitle(change, format)}</Text>
                <Text style={styles.changeValue}>
                  {`${formatPolicyValue(change.before, change.key, format)} → `}
                  <Text style={styles.changeAfter}>{formatPolicyValue(change.after, change.key, format)}</Text>
                </Text>
              </View>
            ))}
          </View>
        </View>
      ) : null}
    </BusinessSheet>
  );
}

/** 含不能撤回的改动时用实心红按钮（ActionButton 的 danger 是描边款，这里要更重）。 */
function SaveButton({
  label,
  danger,
  disabled,
  loading,
  onPress,
}: {
  label: string;
  danger: boolean;
  disabled: boolean;
  loading: boolean;
  onPress: () => void;
}) {
  if (!danger) return <ActionButton label={label} variant="primary" disabled={disabled} loading={loading} onPress={onPress} />;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled || loading, busy: loading }}
      disabled={disabled || loading}
      onPress={onPress}
      style={({ pressed }) => [styles.dangerButton, disabled && !loading && styles.disabled, pressed && styles.pressed]}
    >
      {loading ? <ActivityIndicator size="small" color={HB_COLORS.white} /> : null}
      <Text style={styles.dangerButtonText} numberOfLines={1}>{label}</Text>
    </Pressable>
  );
}

function RiskCard({
  risk,
  changes,
  format,
  checked,
  count,
  onToggle,
  onCount,
}: {
  risk: DeviceAgentPolicyRisk;
  changes: readonly DeviceAgentPolicyChange[];
  format: DeviceAgentPolicyFormat;
  checked: boolean;
  count: string;
  onToggle: () => void;
  onCount: (text: string) => void;
}) {
  const { t } = format;
  const text = describePolicyRisk(risk, changes, format);
  const color = text.irreversible ? HB_COLORS.danger : HB_COLORS.warning;
  return (
    <View style={[styles.risk, text.irreversible && styles.riskDanger]}>
      <View style={styles.riskHeader}>
        <Icon source={text.irreversible ? "shield-alert-outline" : DEVICE_AGENT_POLICY_CATEGORY_ICONS[RISK_CATEGORIES[risk.kind]]} size={20} color={color} />
        <Text style={styles.riskTitle}>{text.title}</Text>
        <StatusTag
          tone={text.irreversible ? "danger" : "warn"}
          label={text.irreversible ? t("review.irreversible") : text.tablets}
        />
      </View>
      {text.lines.map((line) => <Text key={line} style={styles.riskText}>{line}</Text>)}
      <View style={styles.riskConfirm}>
        {isPolicyRiskCountRequired(risk) ? (
          // 退不回来的改动要自己输入台数：打勾太顺手，输入数字逼着看一眼影响几台。
          <View style={styles.countRow}>
            <Text style={[styles.confirmText, styles.flex]}>{t("risk.agent.countLabel")}</Text>
            <NativeTextInput
              value={count}
              onChangeText={(next) => onCount(next.replace(/[^0-9]/g, "").slice(0, 5))}
              keyboardType="number-pad"
              accessibilityLabel={t("risk.agent.countA11y")}
              style={styles.countInput}
            />
          </View>
        ) : (
          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked }}
            accessibilityLabel={text.confirm}
            onPress={onToggle}
            style={({ pressed }) => [styles.checkRow, pressed && styles.pressed]}
          >
            <Icon
              source={checked ? "checkbox-marked" : "checkbox-blank-outline"}
              size={24}
              color={checked ? HB_COLORS.action : HB_COLORS.textSecondary}
            />
            <Text style={[styles.confirmText, styles.flex]}>{text.confirm}</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

// ───────────────────────── 别人先保存了新版 ─────────────────────────

export function PolicyConflictSheet() {
  const editor = useDeviceAgentPolicyEditor();
  const { draft, conflict } = editor;
  // 又来了更新的一版：按新版重新挂载，勾选从默认开始，不会拿着旧的对比结果去合。
  return draft && conflict ? <PolicyConflict key={draft.latest.policyVersion} editor={editor} draft={draft} /> : null;
}

function PolicyConflict({ editor, draft }: { editor: DeviceAgentPolicyEditor; draft: DeviceAgentPolicyDraft }) {
  const { conflict, closeConflict, carryToLatest, discard, changes } = editor;
  const format = usePolicyFormat();
  const { t } = format;
  const { theirCategories, both, mineOnly } = useMemo(() => getPolicyDraftMerge(draft), [draft]);
  // 只有我改的默认都带过去；两边都改了的默认用对方的，避免顺手把别人刚存的冲掉。
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set(mineOnly.map((change) => change.key)));
  const version = draft.latest.policyVersion;
  const total = both.length + mineOnly.length;
  const who = { by: draft.latest.updatedBy || t("unknownUser"), at: formatDeviceAgentDateTime(draft.latest.updatedAtUtc), version };

  const setKey = (key: string, on: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });

  const confirmDiscard = () =>
    Alert.alert(t("conflict.discardConfirmTitle"), t("conflict.discardConfirmContent", { count: changes.length, version }), [
      { text: t("leave.keep"), style: "cancel" },
      { text: t("leave.discard"), style: "destructive", onPress: discard },
    ]);

  /** 我的值；如果会把新版里的门店去掉，写明去掉谁。 */
  const mineText = (change: DeviceAgentPolicyChange) => {
    const value = formatPolicyValue(change.after, change.key, format);
    const { before, after } = change;
    const hasStores = (item: typeof before) => (item.kind === "scope" && !item.allStores) || item.kind === "stores";
    if (!hasStores(before) || !hasStores(after) || !("storeCodes" in before) || !("storeCodes" in after)) return value;
    const { removed } = diffPolicyStoreCodes(before.storeCodes, after.storeCodes);
    return removed.length > 0
      ? t("conflict.willRemove", { value, stores: joinPolicyTexts(removed.map(format.storeLabel), t) })
      : value;
  };

  return (
    <BusinessSheet
      visible
      title={conflict === "failed" ? t("conflict.titleFailed") : t("conflict.titleStale", { version })}
      subtitle={theirCategories.length > 0
        ? t("conflict.subtitle", { ...who, categories: formatPolicyCategories(theirCategories, t) })
        : t("conflict.subtitleNoChanges", who)}
      onDismiss={closeConflict}
      footer={(
        <View style={deviceAgentStyles.buttonRow}>
          {total > 0 ? (
            <View style={styles.backButton}>
              <ActionButton label={t("conflict.discard")} variant="danger" onPress={confirmDiscard} />
            </View>
          ) : null}
          <View style={styles.saveButton}>
            <ActionButton label={t("conflict.carry", { version })} variant="primary" onPress={() => carryToLatest(selected)} />
          </View>
        </View>
      )}
    >
      {total > 0 ? (
        <DeviceAgentBanner tone="info" title={t("conflict.keptTitle", { count: total })} lines={[t("conflict.keptContent", { version })]} />
      ) : (
        <DeviceAgentBanner tone="info" title={t("conflict.sameTitle", { version })} />
      )}
      {both.length > 0 ? (
        <View style={styles.block}>
          <Text style={styles.sectionTitle}>{t("conflict.both", { count: both.length })}</Text>
          {both.map((change) => {
            const useMine = selected.has(change.key);
            return (
              <View key={change.key} style={styles.risk}>
                <View style={styles.riskHeader}>
                  <Icon source="swap-horizontal" size={20} color={HB_COLORS.warning} />
                  <Text style={styles.riskTitle}>{changeTitle(change, format)}</Text>
                </View>
                <View style={styles.options} accessibilityRole="radiogroup">
                  <PolicyOption
                    role="radio"
                    selected={!useMine}
                    title={t("conflict.useTheirs", { version })}
                    hint={formatPolicyValue(change.before, change.key, format)}
                    onPress={() => setKey(change.key, false)}
                  />
                  <PolicyOption
                    role="radio"
                    selected={useMine}
                    title={t("conflict.useMine")}
                    hint={mineText(change)}
                    onPress={() => setKey(change.key, true)}
                  />
                </View>
              </View>
            );
          })}
        </View>
      ) : null}
      {mineOnly.length > 0 ? (
        <View style={styles.block}>
          <Text style={styles.sectionTitle}>{t("conflict.mineOnly", { count: mineOnly.length })}</Text>
          {mineOnly.map((change) => (
            <PolicyOption
              key={change.key}
              role="checkbox"
              selected={selected.has(change.key)}
              title={changeTitle(change, format)}
              hint={formatPolicyChange(change, format)}
              onPress={() => setKey(change.key, !selected.has(change.key))}
            />
          ))}
        </View>
      ) : null}
    </BusinessSheet>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.72 },
  disabled: { opacity: 0.45 },
  flex: { flex: 1, minWidth: 0 },
  block: { gap: HB_SPACING.xs },
  options: { gap: HB_SPACING.xs },
  sectionTitle: { fontSize: 13, lineHeight: 18, fontWeight: "600", color: HB_COLORS.textSecondary },
  remaining: { textAlign: "center", fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary },
  backButton: { flex: 2 },
  saveButton: { flex: 3 },
  dangerButton: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: HB_SPACING.xs,
    borderRadius: HB_RADIUS.control,
    backgroundColor: HB_COLORS.danger,
  },
  dangerButtonText: { flexShrink: 1, fontSize: 15, lineHeight: 20, fontWeight: "600", color: HB_COLORS.white },
  risk: {
    gap: HB_SPACING.xs,
    padding: HB_SPACING.sm,
    borderWidth: 1,
    borderColor: "#F7C948",
    borderRadius: HB_RADIUS.surface,
    backgroundColor: "#FFFCF5",
  },
  riskDanger: { borderColor: "#FDA29B", backgroundColor: "#FFFBFA" },
  riskHeader: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs },
  riskTitle: { flex: 1, minWidth: 0, fontSize: 15, lineHeight: 21, fontWeight: "700", color: HB_COLORS.textPrimary },
  riskText: { fontSize: 13.5, lineHeight: 20, color: HB_COLORS.textPrimary },
  riskConfirm: { borderTopWidth: 1, borderTopColor: HB_COLORS.outlineMuted },
  checkRow: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs, minHeight: 44, marginBottom: -HB_SPACING.xs },
  confirmText: { fontSize: 15, lineHeight: 21, fontWeight: "600", color: HB_COLORS.textPrimary },
  countRow: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.sm, paddingTop: HB_SPACING.xs },
  countInput: {
    width: 88,
    height: 44,
    paddingVertical: 0,
    textAlign: "center",
    fontSize: 18,
    fontWeight: "700",
    borderWidth: 1.5,
    borderColor: HB_COLORS.action,
    borderRadius: HB_RADIUS.control,
    color: HB_COLORS.textPrimary,
    backgroundColor: HB_COLORS.white,
  },
  changeCard: { borderWidth: 1, borderColor: HB_COLORS.outlineMuted, borderRadius: HB_RADIUS.surface, paddingHorizontal: HB_SPACING.sm },
  change: { paddingVertical: 10, gap: 2 },
  changeDivided: { borderTopWidth: 1, borderTopColor: HB_COLORS.outlineMuted },
  changeTitle: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.textPrimary },
  changeValue: { fontSize: 13.5, lineHeight: 20, color: HB_COLORS.textSecondary },
  changeAfter: { fontSize: 13.5, lineHeight: 20, fontWeight: "600", color: HB_COLORS.textPrimary },
});
