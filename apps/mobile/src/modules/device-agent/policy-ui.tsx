// 策略编辑页共用的行、卡片与底部保存栏。行自己从草稿里查「改没改、有没有问题」：改过的行变黄并写明原来的值，有问题的写红字。
// 只有查看权限时，同样的行去掉开关和箭头，只显示当前值。
import { Children, type ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useRouter, type Href } from "expo-router";
import { Icon, Switch, Text } from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusTag, TONE_COLORS } from "@/components/device-management/primitives";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { useDeviceAgentPolicyEditor } from "./policy-draft";
import { getPolicyDraftMerge, isPolicyDraftStale } from "./policy-draft-state";
import { getPolicyScopeCoverage } from "./policy-impact";
import { diffPolicyStoreCodes, normalizePolicyStoreCode, sortPolicyCategories } from "./policy-logic";
import {
  formatPolicyCategories,
  formatPolicyIssue,
  formatPolicyValue,
  type DeviceAgentPolicyFormat,
} from "./policy-presentation";
import type { DeviceAgentPolicyCategory, DeviceAgentStoreScope } from "./policy-types";
import type { DeviceAgentTone } from "./presentation";
import { buildDeviceAgentPolicyCategoryHref } from "./routes";
import { ActionButton, DeviceAgentBanner } from "./ui";

/** 把值写成字要用到的三样：文案、门店名、版本名。 */
export function usePolicyFormat(): DeviceAgentPolicyFormat {
  const { t } = useAppTranslation("deviceAgentPolicy");
  const { draft, storeLabel } = useDeviceAgentPolicyEditor();
  return { t, storeLabel, builds: draft?.latest.availableCashierBuilds ?? [] };
}

// ───────────────────────── 卡片与行 ─────────────────────────

/** 卡片上方的小标题；右侧可放「已开 2 / 14」或文字按钮。 */
export function PolicySectionTitle({ title, right }: { title: string; right?: ReactNode }) {
  return (
    <View style={styles.sectionTitleRow}>
      <Text style={styles.sectionTitle} accessibilityRole="header">{title}</Text>
      {typeof right === "string" ? <Text style={styles.sectionMeta}>{right}</Text> : right}
    </View>
  );
}

/** 白底卡片，子项之间自动画分隔线（条件渲染掉的不占线）。 */
export function PolicyCard({ children }: { children: ReactNode }) {
  return (
    <View style={styles.card}>
      {Children.toArray(children).map((child, index) => (
        <View key={index} style={index > 0 ? styles.divided : undefined}>{child}</View>
      ))}
    </View>
  );
}

export function PolicyTextButton({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" hitSlop={10} onPress={onPress} style={({ pressed }) => pressed && styles.pressed}>
      <Text style={styles.textButton}>{label}</Text>
    </Pressable>
  );
}

interface PolicyRowProps {
  /** 这一行管着哪几个改动项：决定变不变黄、下面写不写红字。 */
  itemKeys: string[];
  /** 不传就用改动项自己的名称（items.*）。 */
  label?: string;
  hint?: string | null;
  tag?: { tone: DeviceAgentTone; label: string } | null;
  /** 「已改 · 原来 X」里的 X；不传就按改动项的旧值写，传 null 表示这一行不写（同一项拆成两行时只写一次）。 */
  before?: string | null;
}

function usePolicyRowState({ itemKeys, before }: Pick<PolicyRowProps, "itemKeys" | "before">) {
  const format = usePolicyFormat();
  const { changes, issues } = useDeviceAgentPolicyEditor();
  const changed = changes.filter((change) => itemKeys.includes(change.key));
  const beforeText = before === undefined && changed.length > 0 ? formatPolicyValue(changed[0].before, changed[0].key, format) : before;
  return {
    format,
    changed: changed.length > 0,
    changedText: changed.length > 0 && beforeText ? format.t("row.changed", { value: beforeText }) : null,
    issueTexts: [...new Set(issues.filter((issue) => itemKeys.includes(issue.itemKey)).map((issue) => formatPolicyIssue(issue, format.t)))],
  };
}

function PolicyRowText({
  label,
  hint,
  muted,
  changedText,
  issueTexts,
}: {
  label: string;
  hint?: string | null;
  muted?: boolean;
  changedText?: string | null;
  issueTexts?: string[];
}) {
  return (
    <View style={styles.rowText}>
      <Text style={[styles.rowLabel, muted && styles.rowLabelMuted]}>{label}</Text>
      {hint ? <Text style={styles.rowHint}>{hint}</Text> : null}
      {changedText ? <Text style={styles.rowChanged}>{changedText}</Text> : null}
      {issueTexts?.map((text) => <Text key={text} style={styles.rowIssue}>{text}</Text>)}
    </View>
  );
}

/** 开关行：整行可点，比只点开关好按。disabled = 现在不让改（锁机必选、没有安装包），开关置灰。 */
export function PolicySwitchRow({
  value,
  onChange,
  disabled,
  ...row
}: PolicyRowProps & { value: boolean; onChange: (value: boolean) => void; disabled?: boolean }) {
  const { canEdit } = useDeviceAgentPolicyEditor();
  const { format: { t }, changed, changedText, issueTexts } = usePolicyRowState(row);
  const label = row.label ?? t(`items.${row.itemKeys[0]}`);
  const content = (
    <>
      <PolicyRowText label={label} hint={row.hint} changedText={changedText} issueTexts={issueTexts} />
      {row.tag ? <View><StatusTag tone={row.tag.tone} label={row.tag.label} /></View> : null}
      {canEdit ? (
        // 点击交给整行处理；开关只负责显示，不然点在开关上会触发两次。
        <View pointerEvents="none" style={disabled && styles.disabled}>
          <Switch value={value} color={HB_COLORS.action} />
        </View>
      ) : (
        <Text style={styles.rowValue}>{t(value ? "values.on" : "values.off")}</Text>
      )}
    </>
  );
  if (!canEdit) return <View style={styles.row} accessible>{content}</View>;
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={[label, row.tag?.label, row.hint, changedText, ...issueTexts].filter(Boolean).join("，")}
      accessibilityState={{ checked: value, disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={() => onChange(!value)}
      style={({ pressed }) => [styles.row, changed && styles.rowHighlighted, pressed && styles.pressed]}
    >
      {content}
    </Pressable>
  );
}

/** 点开弹层改的行：右边写当前值。 */
export function PolicyValueRow({
  value,
  onPress,
  ...row
}: PolicyRowProps & { value: string; onPress: () => void }) {
  const { canEdit } = useDeviceAgentPolicyEditor();
  const { format: { t }, changed, changedText, issueTexts } = usePolicyRowState(row);
  const label = row.label ?? t(`items.${row.itemKeys[0]}`);
  const content = (
    <>
      <PolicyRowText label={label} hint={row.hint} changedText={changedText} issueTexts={issueTexts} />
      <Text style={[styles.rowValue, changed && styles.rowValueChanged]} numberOfLines={2}>{value}</Text>
      {canEdit ? <Icon source="chevron-right" size={20} color={HB_COLORS.textSecondary} /> : null}
    </>
  );
  if (!canEdit) return <View style={styles.row} accessible>{content}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[label, value, row.hint, changedText, ...issueTexts].filter(Boolean).join("，")}
      onPress={onPress}
      style={({ pressed }) => [styles.row, changed && styles.rowHighlighted, pressed && styles.pressed]}
    >
      {content}
    </Pressable>
  );
}

/** 点开只看不改的行：手机上不给改的项带锁图标（默认），说明类的不带。只有查看权限时也能点开。 */
export function PolicyInfoRow({ label, hint, locked = true, onPress }: { label: string; hint: string; locked?: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}，${hint}`}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      <PolicyRowText label={label} hint={hint} muted={locked} />
      {locked ? <Icon source="lock-outline" size={18} color={HB_COLORS.textSecondary} /> : null}
      <Icon source="chevron-right" size={20} color={HB_COLORS.textSecondary} />
    </Pressable>
  );
}

// ───────────────────────── 生效范围 ─────────────────────────

function StoreChip({ label, tone }: { label: string; tone: "plain" | "added" | "removed" }) {
  return (
    <View style={[styles.storeChip, tone === "added" && styles.storeChipAdded, tone === "removed" && styles.storeChipRemoved]}>
      <Text
        style={[styles.storeChipText, tone === "added" && styles.storeChipTextAdded, tone === "removed" && styles.storeChipTextRemoved]}
        numberOfLines={1}
      >
        {label}
      </Text>
    </View>
  );
}

/** 「指定门店 / 全部受管平板」+ 门店名单 + 覆盖几家几台。管家升级、锁机、查找设备三处共用。 */
export function PolicyScopeCard({
  itemKey,
  scope,
  before,
  emptyHint,
  notes = [],
  onChange,
  onEditStores,
}: {
  itemKey: string;
  scope: DeviceAgentStoreScope;
  /** 底稿里的范围，用来标「新增 / 去掉」和「原来几家几台」。 */
  before: DeviceAgentStoreScope;
  emptyHint: string;
  notes?: (string | null)[];
  onChange: (scope: DeviceAgentStoreScope) => void;
  onEditStores: () => void;
}) {
  const { canEdit, devices, storeLabel } = useDeviceAgentPolicyEditor();
  const { format: { t }, changed, issueTexts } = usePolicyRowState({ itemKeys: [itemKey] });
  const coverage = devices ? getPolicyScopeCoverage(scope, devices) : null;
  const beforeCoverage = changed && devices ? getPolicyScopeCoverage(before, devices) : null;
  // 原来就是「全部」时没有名单可比，不标新增 / 去掉。
  const { added, removed } = scope.allStores || before.allStores
    ? { added: [], removed: [] }
    : diffPolicyStoreCodes(before.storeCodes, scope.storeCodes);
  const addedCodes = new Set(added.map(normalizePolicyStoreCode));

  return (
    <View style={[styles.card, styles.scopeCard, changed && styles.rowHighlighted]}>
      <View style={styles.scopeHeader}>
        <Text style={[styles.rowLabel, styles.flexShrink]}>{t(`items.${itemKey}`)}</Text>
        {canEdit && !scope.allStores ? <PolicyTextButton label={t("scope.edit")} onPress={onEditStores} /> : null}
      </View>
      {canEdit ? (
        <View style={styles.segments} accessibilityRole="radiogroup">
          {[false, true].map((allStores) => {
            const selected = scope.allStores === allStores;
            return (
              <Pressable
                key={String(allStores)}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                onPress={() => onChange({ allStores, storeCodes: scope.storeCodes })}
                style={({ pressed }) => [styles.segment, allStores && styles.segmentDivided, selected && styles.segmentSelected, pressed && styles.pressed]}
              >
                <Text style={[styles.segmentText, selected && styles.segmentTextSelected]}>{t(allStores ? "scope.all" : "scope.stores")}</Text>
              </Pressable>
            );
          })}
        </View>
      ) : scope.allStores ? (
        <Text style={styles.rowHint}>{t("scope.all")}</Text>
      ) : null}
      {scope.allStores ? null : (
        <View style={styles.chips}>
          {scope.storeCodes.map((code) => {
            const isAdded = addedCodes.has(normalizePolicyStoreCode(code));
            return (
              <StoreChip
                key={code}
                label={isAdded ? t("scope.added", { store: storeLabel(code) }) : storeLabel(code)}
                tone={isAdded ? "added" : "plain"}
              />
            );
          })}
          {removed.map((code) => <StoreChip key={`removed-${code}`} label={t("scope.removed", { store: storeLabel(code) })} tone="removed" />)}
          {scope.storeCodes.length === 0 ? <Text style={styles.rowHint}>{emptyHint}</Text> : null}
        </View>
      )}
      {coverage ? (
        <View style={styles.coverage}>
          <Icon source="storefront-outline" size={16} color={HB_COLORS.textSecondary} />
          <Text style={[styles.rowHint, styles.flexShrink]}>
            {t(scope.allStores ? "scope.coverageAll" : "scope.coverage", { stores: coverage.stores, tablets: coverage.tablets })}
          </Text>
        </View>
      ) : null}
      {notes.map((note) => (note ? <Text key={note} style={styles.rowHint}>{note}</Text> : null))}
      {beforeCoverage ? (
        <Text style={styles.rowChanged}>
          {t(before.allStores ? "scope.beforeAll" : "scope.before", { stores: beforeCoverage.stores, tablets: beforeCoverage.tablets })}
        </Text>
      ) : null}
      {issueTexts.map((text) => <Text key={text} style={styles.rowIssue}>{text}</Text>)}
    </View>
  );
}

// ───────────────────────── 页面顶部的提示 ─────────────────────────

/** 总览和分类页都要有的提示：别人保存了新版、只有查看权限、刷新失败。 */
export function PolicyTopNotices() {
  const { t } = useAppTranslation("deviceAgentPolicy");
  const { draft, canEdit, refreshFailed, openConflict } = useDeviceAgentPolicyEditor();
  if (!draft) return null;
  const version = draft.latest.policyVersion;
  const stale = isPolicyDraftStale(draft);
  const categories = stale ? formatPolicyCategories(getPolicyDraftMerge(draft).theirCategories, t) : "";
  return (
    <>
      {canEdit ? null : <DeviceAgentBanner tone="muted" title={t("readOnly.title")} lines={[t("readOnly.content")]} />}
      {refreshFailed ? <DeviceAgentBanner tone="warn" title={t("states.refreshFailed")} /> : null}
      {stale ? (
        <View style={styles.stale}>
          <DeviceAgentBanner
            tone="warn"
            title={t("stale.title", { by: draft.latest.updatedBy || t("unknownUser"), version })}
            lines={[
              categories
                ? t("stale.content", { categories, base: draft.base.policyVersion })
                : t("stale.contentNoChanges", { base: draft.base.policyVersion }),
            ]}
          />
          <View style={styles.staleAction}>
            <ActionButton label={t("stale.action", { version })} onPress={openConflict} />
          </View>
        </View>
      ) : null}
    </>
  );
}

// ───────────────────────── 底部保存栏 ─────────────────────────

/**
 * 底部保存栏：未保存 N 处 → 核对并保存；有问题时改成「去处理」。
 * 总览没改动时整条不显示；分类页（传 category）始终显示，免得一改动页面就跳一下。
 */
export function PolicySaveBar({ category, onScrollTop }: { category?: DeviceAgentPolicyCategory; onScrollTop?: () => void }) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { t } = useAppTranslation("deviceAgentPolicy");
  const { canEdit, changes, issues, openReview } = useDeviceAgentPolicyEditor();
  if (!canEdit || (changes.length === 0 && !category)) return null;

  const blocked = issues.length > 0;
  const shown = sortPolicyCategories((blocked ? issues : changes).map((item) => item.category));
  // 当前这一类就有问题：滚到顶部看清单；否则去第一个有问题的分类。
  const goFix = () => {
    const target = category && shown.includes(category) ? category : shown[0];
    if (target === category) {
      onScrollTop?.();
      return;
    }
    const href = buildDeviceAgentPolicyCategoryHref(target) as Href;
    if (category) router.replace(href);
    else router.push(href);
  };

  return (
    <View style={[styles.bar, { paddingBottom: Math.max(insets.bottom, HB_SPACING.sm) }]}>
      <View style={styles.barText}>
        {changes.length === 0 ? (
          <Text style={styles.barClean}>{t("bar.clean")}</Text>
        ) : (
          <>
            <Text style={[styles.barTitle, { color: blocked ? HB_COLORS.danger : HB_COLORS.warning }]} numberOfLines={1}>
              {blocked ? t("bar.issues", { count: issues.length }) : t("bar.dirty", { count: changes.length })}
            </Text>
            <Text style={styles.rowHint} numberOfLines={1}>{formatPolicyCategories(shown, t)}</Text>
          </>
        )}
      </View>
      <View style={styles.barButton}>
        {blocked ? (
          <ActionButton label={t("bar.fix")} variant="primary" onPress={goFix} />
        ) : (
          <ActionButton
            label={t("bar.save")}
            icon="content-save-outline"
            variant="primary"
            disabled={changes.length === 0}
            onPress={openReview}
          />
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.72 },
  disabled: { opacity: 0.45 },
  flexShrink: { flexShrink: 1 },
  sectionTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: HB_SPACING.xs,
    marginTop: HB_SPACING.xxs,
    // 标题贴近它管的卡片：抵掉一部分 scrollContent 的 gap。
    marginBottom: -HB_SPACING.xxs,
    paddingHorizontal: HB_SPACING.xxs,
  },
  sectionTitle: { flexShrink: 1, fontSize: 13, lineHeight: 18, fontWeight: "600", color: HB_COLORS.textSecondary },
  sectionMeta: { fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  card: {
    backgroundColor: HB_COLORS.white,
    borderWidth: 1,
    borderColor: HB_COLORS.outlineMuted,
    borderRadius: HB_RADIUS.surface,
    overflow: "hidden",
  },
  divided: { borderTopWidth: 1, borderTopColor: HB_COLORS.outlineMuted },
  textButton: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.action },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xs,
    minHeight: 52,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  rowHighlighted: { backgroundColor: "#FFFAEB" },
  rowText: { flex: 1, minWidth: 0, gap: 1 },
  rowLabel: { fontSize: 15, lineHeight: 21, fontWeight: "500", color: HB_COLORS.textPrimary },
  rowLabelMuted: { color: HB_COLORS.textSecondary },
  rowHint: { fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary },
  rowChanged: { fontSize: 12.5, lineHeight: 18, fontWeight: "600", color: HB_COLORS.warning },
  rowIssue: { fontSize: 12.5, lineHeight: 18, fontWeight: "600", color: HB_COLORS.danger },
  // 值太长时换行，最多占半行，不把左边的名称挤没。
  rowValue: { flexShrink: 1, maxWidth: "50%", textAlign: "right", fontSize: 14, lineHeight: 20, color: HB_COLORS.textSecondary },
  rowValueChanged: { color: HB_COLORS.textPrimary, fontWeight: "600" },
  scopeCard: { gap: HB_SPACING.xs, paddingHorizontal: 14, paddingVertical: HB_SPACING.sm },
  scopeHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: HB_SPACING.xs },
  segments: {
    flexDirection: "row",
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    borderRadius: HB_RADIUS.control,
    overflow: "hidden",
    backgroundColor: HB_COLORS.white,
  },
  segment: { flex: 1, minHeight: 44, alignItems: "center", justifyContent: "center", paddingHorizontal: HB_SPACING.xxs },
  segmentDivided: { borderLeftWidth: 1, borderLeftColor: HB_COLORS.outline },
  segmentSelected: { backgroundColor: "#EAF2FF" },
  segmentText: { fontSize: 14, lineHeight: 20, textAlign: "center", color: HB_COLORS.textPrimary },
  segmentTextSelected: { color: HB_COLORS.action, fontWeight: "700" },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  storeChip: { maxWidth: "100%", paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, backgroundColor: HB_COLORS.surfaceMuted },
  storeChipAdded: { backgroundColor: TONE_COLORS.info.bg },
  storeChipRemoved: { backgroundColor: TONE_COLORS.warn.bg },
  storeChipText: { fontSize: 13, lineHeight: 18, color: HB_COLORS.textPrimary },
  storeChipTextAdded: { color: HB_COLORS.action, fontWeight: "600" },
  storeChipTextRemoved: { color: HB_COLORS.warning, fontWeight: "600" },
  coverage: { flexDirection: "row", alignItems: "center", gap: 6 },
  stale: { borderRadius: 10, overflow: "hidden", backgroundColor: TONE_COLORS.warn.bg },
  staleAction: { paddingHorizontal: 11, paddingBottom: 11 },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.sm,
    paddingHorizontal: HB_SPACING.md,
    paddingTop: HB_SPACING.xs,
    backgroundColor: HB_COLORS.white,
    borderTopWidth: 1,
    borderTopColor: HB_COLORS.outlineMuted,
  },
  barText: { flex: 1, minWidth: 0 },
  barTitle: { fontSize: 15, lineHeight: 21, fontWeight: "700" },
  barClean: { fontSize: 14, lineHeight: 20, color: HB_COLORS.textSecondary },
  barButton: { minWidth: 104, flexShrink: 0 },
});
