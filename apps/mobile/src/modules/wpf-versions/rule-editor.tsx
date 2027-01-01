import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import {
  ActivityIndicator,
  Button,
  Checkbox,
  HelperText,
  Icon,
  Searchbar,
  SegmentedButtons,
  Switch,
  Text,
  TextInput,
} from "react-native-paper";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import {
  PrimaryButton,
  SecondaryButton,
  TextLink,
  ui,
} from "@/modules/app-downloads/ui";
import { listSeparator, quoteName } from "@/shared/i18n/punctuation";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { sortStoresByName } from "@/shared/utils/name-sort";
import {
  WpfUpdateRuleError,
  deleteWpfUpdateRule,
  getWpfTargetDevices,
  getWpfTargetStores,
  previewWpfUpdateRuleImpact,
  saveWpfUpdateRule,
} from "./api";
import {
  compareVersions,
  createLatestRequestGuard,
  filterStoresByKeyword,
  getErrorMessage,
  getStoreLabel,
  normalizeVersion,
} from "./logic";
import {
  buildWpfRuleRequest,
  canSubmitWpfRuleChange,
  createWpfRuleDraft,
  findWpfRuleDraftConflicts,
  getVisibleWpfImpactItems,
  getWpfImpactSummary,
  getWpfRuleDraftErrors,
  getWpfRuleErrorKey,
  getWpfRuleTakenDevices,
  getWpfRuleTakenStores,
  mergeWpfDeviceOptions,
  mergeWpfStoreOptions,
  wpfImpactNeedsDowngradeConfirm,
  type WpfImpactSummaryKind,
  type WpfRuleDraft,
  type WpfRuleDraftField,
} from "./rule-logic";
import type {
  WpfDeviceOption,
  WpfStoreOption,
  WpfUpdateRule,
  WpfUpdateRuleImpact,
  WpfUpdateRuleImpactItem,
  WpfUpdateRuleTargetConflict,
} from "./types";

/**
 * 推送规则的新增、修改、删除（手机端）。
 * 新增和修改共用一张表，分两步：先填规则，再单独一屏看「保存后哪些机器升级、降级」并保存。
 * 删除也先看影响。哪台机器升降级由后台的影响预览接口算，这里只展示；
 * 会降级时必须勾确认才放行，后台保存时还会再核对一次。
 */

const DEVICE_PAGE_SIZE = 30;
/** 表单里最多列出多少个可点选的已启用版本。 */
const QUICK_VERSION_LIMIT = 8;

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** 后台报错：认得的错误码换成整句说明，认不出的用后台原话。 */
function ruleErrorText(error: unknown, t: Translate, fallbackKey: string) {
  const key =
    error instanceof WpfUpdateRuleError ? getWpfRuleErrorKey(error.code) : null;
  return key ? t(key) : getErrorMessage(error, t(fallbackKey));
}

function deviceNumber(device: {
  systemDeviceNumber: string;
  deviceRegistrationId: number;
}) {
  return device.systemDeviceNumber || `#${device.deviceRegistrationId}`;
}

function deviceRowLabel(device: WpfDeviceOption) {
  return [
    deviceNumber(device),
    [device.storeCode, device.storeName].filter(Boolean).join(" "),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** 红色主按钮：删除规则、确认降级后的保存。公共 PrimaryButton 只有品牌色，这里单独做一个。 */
function DangerButton({
  label,
  onPress,
  disabled,
  loading,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  loading?: boolean;
}) {
  return (
    <Button
      mode="contained"
      onPress={onPress}
      disabled={disabled || loading}
      loading={loading}
      buttonColor={HB_COLORS.danger}
      textColor={HB_COLORS.white}
      style={[styles.button, ui.flexText]}
      contentStyle={styles.buttonContent}
      labelStyle={styles.buttonLabel}
    >
      {label}
    </Button>
  );
}

/** 勾选列表里的一行：方框 + 名称 + 一行小字说明（被别的规则占用、机器备注）。 */
function TargetRow({
  label,
  note,
  checked,
  disabled,
  onPress,
}: {
  label: string;
  note?: string | null;
  checked: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked, disabled: Boolean(disabled) }}
      accessibilityLabel={[label, note].filter(Boolean).join(", ")}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.targetRow, pressed && styles.pressed]}
    >
      <View pointerEvents="none">
        <Checkbox.Android
          status={checked ? "checked" : "unchecked"}
          disabled={disabled}
          color={HB_COLORS.action}
        />
      </View>
      <View style={ui.flexText}>
        <Text style={[ui.body, disabled && styles.disabledText]}>{label}</Text>
        {note ? <Text style={ui.caption}>{note}</Text> : null}
      </View>
    </Pressable>
  );
}

/** 「我确认……降级」勾选框：黄底，勾了才放行。 */
function DowngradeConfirmBox({
  label,
  checked,
  disabled,
  onToggle,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onToggle: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked, disabled: Boolean(disabled) }}
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onToggle}
      style={styles.confirmBox}
    >
      <View pointerEvents="none">
        <Checkbox.Android
          status={checked ? "checked" : "unchecked"}
          color={HB_COLORS.danger}
        />
      </View>
      <Text style={[styles.confirmBoxText, ui.flexText]}>{label}</Text>
    </Pressable>
  );
}

const summaryTone: Record<
  WpfImpactSummaryKind,
  { box: { backgroundColor: string }; text: { color: string } }
> = {
  upgrade: { box: { backgroundColor: "#ECFDF3" }, text: { color: HB_COLORS.success } },
  downgrade: { box: { backgroundColor: "#FEF3F2" }, text: { color: HB_COLORS.danger } },
  unchanged: { box: { backgroundColor: HB_COLORS.surfaceMuted }, text: { color: "#344054" } },
  notTargeted: { box: { backgroundColor: "#FFFAEB" }, text: { color: HB_COLORS.warning } },
  unreported: { box: { backgroundColor: HB_COLORS.surfaceMuted }, text: { color: "#344054" } },
};

/**
 * 名单里一台机器「原来走哪条 → 改走哪条」那一行。
 * thisRuleNames 是正在保存或删除的这条规则的名字（改名时新旧两个都算），
 * 命中它时直接说「这条规则」，不把整个名字再念一遍。
 */
function impactRouteText(
  item: WpfUpdateRuleImpactItem,
  t: Translate,
  thisRuleNames: readonly string[],
) {
  const isThisRule = (source: string, ruleName: string | null) =>
    source === "rule" && Boolean(ruleName) && thisRuleNames.includes(ruleName!);
  if (
    isThisRule(item.beforeSource, item.beforeRuleName) &&
    isThisRule(item.afterSource, item.afterRuleName)
  )
    return t("ruleEditor.impact.sameThisRule", {
      from: item.beforeTargetVersion ?? "-",
      to: item.afterTargetVersion ?? "-",
    });
  const sameRoute =
    item.beforeSource === item.afterSource &&
    item.beforeSource !== "none" &&
    (item.beforeSource === "default" ||
      (item.beforeRuleName ?? "") === (item.afterRuleName ?? ""));
  if (sameRoute) {
    const versions = {
      from: item.beforeTargetVersion ?? "-",
      to: item.afterTargetVersion ?? "-",
    };
    return item.beforeSource === "rule"
      ? t("ruleEditor.impact.sameRule", {
          ...versions,
          name: quoteName(item.beforeRuleName ?? ""),
        })
      : t("ruleEditor.impact.sameDefault", versions);
  }
  const side = (
    prefix: "before" | "after",
    source: WpfUpdateRuleImpactItem["beforeSource"],
    ruleName: string | null,
    version: string | null,
  ) => {
    if (isThisRule(source, ruleName))
      return t(`ruleEditor.impact.${prefix}ThisRule`);
    if (source === "rule")
      return t(`ruleEditor.impact.${prefix}Rule`, {
        name: quoteName(ruleName ?? ""),
        version: version ?? "-",
      });
    if (source === "default")
      return t(`ruleEditor.impact.${prefix}Default`, {
        version: version ?? "-",
      });
    return t(`ruleEditor.impact.${prefix}None`);
  };
  return `${side("before", item.beforeSource, item.beforeRuleName, item.beforeTargetVersion)} → ${side("after", item.afterSource, item.afterRuleName, item.afterTargetVersion)}`;
}

/**
 * 影响名单：一排总数，下面每台机器一块（机器和分店、现在版本和改后目标、原来走哪条改走哪条）。
 * 名单长时先折叠。没算出来或算失败时明说，并给重试。
 */
function ImpactView({
  impact,
  loading,
  error,
  onRetry,
  thisRuleNames,
}: {
  impact: WpfUpdateRuleImpact | null;
  loading: boolean;
  error: string;
  onRetry: () => void;
  /** 正在保存或删除的这条规则的名字，名单里命中它时说「这条规则」。 */
  thisRuleNames: readonly string[];
}) {
  const { t } = useAppTranslation("wpfVersions");
  const [expanded, setExpanded] = useState(false);
  if (error)
    return (
      <View style={styles.errorNotice}>
        <Text accessibilityRole="alert" style={[ui.error, ui.flexText]}>
          {error}
        </Text>
        <TextLink
          icon="refresh"
          label={t("ruleEditor.impact.retry")}
          onPress={onRetry}
          disabled={loading}
        />
      </View>
    );
  if (!impact)
    return (
      <View style={styles.impactLoading}>
        <ActivityIndicator color={HB_COLORS.action} />
        <Text style={ui.muted}>{t("ruleEditor.impact.loading")}</Text>
      </View>
    );
  const { visible, hiddenCount } = getVisibleWpfImpactItems(
    impact.items,
    expanded,
  );
  return (
    <View style={styles.impact}>
      <View style={styles.summaryRow}>
        {getWpfImpactSummary(impact).map((part) => {
          // 0 台的项用中性色，只有真有机器时才上颜色，一眼看出有没有降级。
          const tone = summaryTone[part.count > 0 ? part.kind : "unchanged"];
          return (
            <View key={part.kind} style={[styles.summaryTag, tone.box]}>
              <Text style={[styles.summaryTagLabel, tone.text]}>
                {t(`ruleEditor.impact.count.${part.kind}`, {
                  count: part.count,
                })}
              </Text>
            </View>
          );
        })}
      </View>
      {impact.items.length === 0 ? (
        <Text style={ui.muted}>{t("ruleEditor.impact.empty")}</Text>
      ) : (
        visible.map((item) => (
          <View key={item.deviceRegistrationId} style={styles.impactItem}>
            <View style={ui.headRow}>
              <Text style={[styles.impactDevice, ui.flexText]}>
                {[
                  deviceNumber(item),
                  [item.storeCode, item.storeName].filter(Boolean).join(" "),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
              <View style={[styles.summaryTag, summaryTone[item.change].box]}>
                <Text
                  style={[styles.summaryTagLabel, summaryTone[item.change].text]}
                >
                  {t(`ruleEditor.impact.change.${item.change}`)}
                </Text>
              </View>
            </View>
            <Text style={styles.impactVersions}>
              {item.change === "notTargeted"
                ? t("ruleEditor.impact.versionLineNotTargeted", {
                    current: item.currentVersion ?? "-",
                  })
                : t("ruleEditor.impact.versionLine", {
                    current: item.currentVersion ?? "-",
                    target: item.afterTargetVersion ?? "-",
                  })}
            </Text>
            <Text style={ui.caption}>
              {impactRouteText(item, t, thisRuleNames)}
            </Text>
          </View>
        ))
      )}
      {hiddenCount > 0 ? (
        <TextLink
          icon="chevron-down"
          label={t("ruleEditor.impact.showAll", { count: impact.items.length })}
          onPress={() => setExpanded(true)}
        />
      ) : expanded ? (
        <TextLink
          icon="chevron-up"
          label={t("ruleEditor.impact.collapse")}
          onPress={() => setExpanded(false)}
        />
      ) : null}
      <Text style={ui.caption}>{t("ruleEditor.impact.note")}</Text>
    </View>
  );
}

export interface WpfRuleEditorSheetProps {
  channel: string;
  channelLabel: string;
  /** 要修改的规则；null 是新增。 */
  rule: WpfUpdateRule | null;
  /** 同通道全部规则：用来标出哪些分店、机器已经在别的规则里。 */
  rules: readonly WpfUpdateRule[];
  /** 当前通道已启用的版本（已去掉 v 前缀）。 */
  activeVersions: readonly string[];
  /** 默认策略的最低支持版本，新增规则时默认填它。 */
  defaultMinimumVersion: string | null;
  onDismiss: () => void;
  /** 保存成功：父级关掉弹层、提示、重读规则和统计。 */
  onSaved: () => void;
  /** 保存时发现规则列表已经变了（范围冲突、规则已被删）：父级重读规则。 */
  onRulesStale: () => void;
  /** 保存中通知父级锁住终端与通道切换。 */
  onBusyChange?: (busy: boolean) => void;
}

/**
 * 新增 / 修改规则的弹层。父级只在要打开时渲染它（并给新的 key），所以每次打开都是一份新草稿。
 */
export function WpfRuleEditorSheet({
  channel,
  channelLabel,
  rule,
  rules,
  activeVersions,
  defaultMinimumVersion,
  onDismiss,
  onSaved,
  onRulesStale,
  onBusyChange,
}: WpfRuleEditorSheetProps) {
  const { t, language } = useAppTranslation("wpfVersions");
  const editingRuleId = rule?.id ?? null;
  const [draft, setDraft] = useState<WpfRuleDraft>(() =>
    createWpfRuleDraft(rule, defaultMinimumVersion),
  );
  // 必填项的红字等用户碰过这个字段再出，刚打开的空表不满屏报错；填了不对的内容则马上提示。
  const [touched, setTouched] = useState<
    Partial<Record<WpfRuleDraftField, boolean>>
  >({});
  const [step, setStep] = useState<"edit" | "impact">("edit");

  const [stores, setStores] = useState<WpfStoreOption[]>([]);
  const [storeKeyword, setStoreKeyword] = useState("");
  const [devices, setDevices] = useState<WpfDeviceOption[]>([]);
  // 勾过的机器单独记一份：机器列表分页加搜索，换了关键词也不能把已勾的弄丢。
  const [selectedDevices, setSelectedDevices] = useState<WpfDeviceOption[]>(
    () => (rule?.targetScope === "devices" ? rule.targetDeviceSummaries : []),
  );
  const [deviceKeywordDraft, setDeviceKeywordDraft] = useState("");
  const [deviceKeywordApplied, setDeviceKeywordApplied] = useState("");
  const [devicePage, setDevicePage] = useState(1);
  const [deviceTotal, setDeviceTotal] = useState(0);
  const [targetLoading, setTargetLoading] = useState(false);
  const [targetError, setTargetError] = useState("");

  const [impact, setImpact] = useState<WpfUpdateRuleImpact | null>(null);
  const [impactLoading, setImpactLoading] = useState(false);
  const [impactError, setImpactError] = useState("");
  const [downgradeConfirmed, setDowngradeConfirmed] = useState(false);
  const [serverConflicts, setServerConflicts] = useState<
    WpfUpdateRuleTargetConflict[]
  >([]);
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);

  const storeGuard = useRef(createLatestRequestGuard());
  const deviceGuard = useRef(createLatestRequestGuard());
  const impactGuard = useRef(createLatestRequestGuard());
  const devicesLoadedRef = useRef(false);

  useEffect(
    () => () => {
      storeGuard.current.invalidate();
      deviceGuard.current.invalidate();
      impactGuard.current.invalidate();
    },
    [],
  );

  useEffect(() => {
    onBusyChange?.(saving);
  }, [onBusyChange, saving]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

  const loadStores = useCallback(async () => {
    const requestId = storeGuard.current.next();
    setTargetLoading(true);
    setTargetError("");
    try {
      const result = await getWpfTargetStores();
      if (storeGuard.current.isCurrent(requestId)) setStores(result);
    } catch (error) {
      if (storeGuard.current.isCurrent(requestId))
        setTargetError(getErrorMessage(error, t("targetLoadFailed")));
    } finally {
      if (storeGuard.current.isCurrent(requestId)) setTargetLoading(false);
    }
  }, [t]);

  const loadDevices = useCallback(
    async (keyword: string, nextPage: number, append: boolean) => {
      const requestId = deviceGuard.current.next();
      setTargetLoading(true);
      setTargetError("");
      try {
        const result = await getWpfTargetDevices({
          keyword,
          page: nextPage,
          pageSize: DEVICE_PAGE_SIZE,
        });
        if (!deviceGuard.current.isCurrent(requestId)) return;
        setDevices((current) =>
          mergeWpfDeviceOptions(append ? current : [], result.items),
        );
        setDevicePage(result.page);
        setDeviceTotal(result.total);
        setDeviceKeywordApplied(keyword.trim());
        devicesLoadedRef.current = true;
      } catch (error) {
        if (deviceGuard.current.isCurrent(requestId))
          setTargetError(getErrorMessage(error, t("targetLoadFailed")));
      } finally {
        if (deviceGuard.current.isCurrent(requestId)) setTargetLoading(false);
      }
    },
    [t],
  );

  // 分店一打开就读；机器等切到「指定机器」再读第一页。
  useEffect(() => {
    void loadStores();
  }, [loadStores]);
  useEffect(() => {
    if (draft.targetScope === "devices" && !devicesLoadedRef.current)
      void loadDevices("", 1, false);
  }, [draft.targetScope, loadDevices]);

  const errors = useMemo(
    () => getWpfRuleDraftErrors(draft, activeVersions),
    [activeVersions, draft],
  );
  const draftConflicts = useMemo(
    () => findWpfRuleDraftConflicts(draft, rules, editingRuleId),
    [draft, editingRuleId, rules],
  );
  const takenStores = useMemo(
    () => getWpfRuleTakenStores(rules, editingRuleId),
    [editingRuleId, rules],
  );
  const takenDevices = useMemo(
    () => getWpfRuleTakenDevices(rules, editingRuleId),
    [editingRuleId, rules],
  );

  // 分店选项：这条规则原来选中的排前面（后来停用了也要能看到、能取消），其余按名字排。
  const storeOptions = useMemo(
    () =>
      mergeWpfStoreOptions(
        rule?.targetScope === "stores" ? rule.targetStoreSummaries : [],
        sortStoresByName(stores, language),
      ),
    [language, rule, stores],
  );
  const visibleStores = useMemo(
    () => filterStoresByKeyword(storeOptions, storeKeyword),
    [storeKeyword, storeOptions],
  );
  const deviceOptions = useMemo(
    () => mergeWpfDeviceOptions(selectedDevices, devices),
    [devices, selectedDevices],
  );

  // 按版本号从新到旧（字符串排序会把 1.0.100 排在 1.0.99 前面）。
  const quickVersions = useMemo(
    () =>
      [...activeVersions]
        .sort((left, right) => compareVersions(right, left) ?? 0)
        .slice(0, QUICK_VERSION_LIMIT),
    [activeVersions],
  );

  const patchDraft = (patch: Partial<WpfRuleDraft>) =>
    setDraft((current) => ({ ...current, ...patch }));
  const touch = (field: WpfRuleDraftField) =>
    setTouched((current) =>
      current[field] ? current : { ...current, [field]: true },
    );
  /** 这个字段现在要不要出红字：碰过，或者已经填了东西但不对。 */
  const fieldError = (field: WpfRuleDraftField, hasValue: boolean) =>
    errors[field] && (touched[field] || hasValue)
      ? t(`ruleEditor.validation.${errors[field]}`)
      : "";
  const nameError = fieldError("name", Boolean(draft.name.trim()));
  const targetVersionError = fieldError(
    "targetVersion",
    Boolean(draft.targetVersion.trim()),
  );
  const minimumVersionError = fieldError(
    "minimumVersion",
    Boolean(draft.minimumSupportedVersion.trim()),
  );
  const targetsError = fieldError("targets", false);

  const storeLabelByGuid = useMemo(
    () =>
      new Map(
        storeOptions.map((store) => [
          store.storeGuid.toLowerCase(),
          getStoreLabel(store),
        ]),
      ),
    [storeOptions],
  );
  const selectedNames =
    draft.targetScope === "devices"
      ? draft.targetDeviceRegistrationIds.map((id) => {
          const device = selectedDevices.find(
            (item) => item.deviceRegistrationId === id,
          );
          return device
            ? [device.storeCode, deviceNumber(device)]
                .filter(Boolean)
                .join(" · ")
            : `#${id}`;
        })
      : draft.targetStoreGuids.map(
          (guid) => storeLabelByGuid.get(guid.toLowerCase()) ?? guid,
        );
  const selectedSummary = t(
    draft.targetScope === "devices"
      ? "ruleEditor.selectedDevices"
      : "ruleEditor.selectedStores",
    { count: selectedNames.length },
  );

  const conflictText = (conflict: {
    storeGuid: string | null;
    deviceRegistrationId: number | null;
    ruleName: string | null;
  }) => {
    const ruleName = quoteName(conflict.ruleName ?? "");
    if (conflict.deviceRegistrationId) {
      const device = deviceOptions.find(
        (item) => item.deviceRegistrationId === conflict.deviceRegistrationId,
      );
      return t("ruleEditor.deviceConflict", {
        target: device
          ? deviceNumber(device)
          : `#${conflict.deviceRegistrationId}`,
        name: ruleName,
      });
    }
    const guid = conflict.storeGuid ?? "";
    return t("ruleEditor.storeConflict", {
      target: storeLabelByGuid.get(guid.toLowerCase()) ?? guid,
      name: ruleName,
    });
  };

  const toggleStore = (storeGuid: string) => {
    touch("targets");
    setDraft((current) => ({
      ...current,
      targetStoreGuids: current.targetStoreGuids.includes(storeGuid)
        ? current.targetStoreGuids.filter((value) => value !== storeGuid)
        : [...current.targetStoreGuids, storeGuid],
    }));
  };
  const toggleDevice = (device: WpfDeviceOption) => {
    touch("targets");
    const id = device.deviceRegistrationId;
    const selected = draft.targetDeviceRegistrationIds.includes(id);
    setSelectedDevices((current) =>
      selected
        ? current.filter((item) => item.deviceRegistrationId !== id)
        : mergeWpfDeviceOptions(current, [device]),
    );
    setDraft((current) => ({
      ...current,
      targetDeviceRegistrationIds: selected
        ? current.targetDeviceRegistrationIds.filter((value) => value !== id)
        : [...current.targetDeviceRegistrationIds, id],
    }));
  };

  const loadImpact = useCallback(async () => {
    const requestId = impactGuard.current.next();
    setImpactLoading(true);
    setImpactError("");
    try {
      const result = await previewWpfUpdateRuleImpact(channel, {
        action: "save",
        ruleId: editingRuleId,
        rule: buildWpfRuleRequest(draft, false),
      });
      if (impactGuard.current.isCurrent(requestId)) setImpact(result);
    } catch (error) {
      if (!impactGuard.current.isCurrent(requestId)) return;
      setImpact(null);
      setImpactError(ruleErrorText(error, t, "ruleEditor.impact.failed"));
    } finally {
      if (impactGuard.current.isCurrent(requestId)) setImpactLoading(false);
    }
  }, [channel, draft, editingRuleId, t]);

  const canGoNext =
    Object.keys(errors).length === 0 && draftConflicts.length === 0;
  const goNext = () => {
    if (!canGoNext) return;
    // 每次进第 2 步都对着当前草稿重新算：上一次的名单和「确认降级」一律作废。
    setImpact(null);
    setDowngradeConfirmed(false);
    setServerConflicts([]);
    setSaveError("");
    setStep("impact");
    void loadImpact();
  };
  const goBack = () => {
    impactGuard.current.invalidate();
    setImpactLoading(false);
    setStep("edit");
  };

  // 名单里命中这条规则时说「这条规则」；改了名字的话，旧名（改之前）和新名（改之后）都算。
  const thisRuleNames = [rule?.name, draft.name.trim()].filter(
    (name): name is string => Boolean(name),
  );
  const needsConfirm = wpfImpactNeedsDowngradeConfirm(impact);
  const canSave = canSubmitWpfRuleChange({
    impact,
    impactLoading,
    downgradeConfirmed,
    submitting: saving,
    hasConflict: serverConflicts.length > 0,
  });

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    setSaveError("");
    try {
      await saveWpfUpdateRule(
        channel,
        editingRuleId,
        buildWpfRuleRequest(draft, downgradeConfirmed),
      );
      onSaved();
    } catch (error) {
      if (error instanceof WpfUpdateRuleError && error.impact) {
        // 看完影响之后有机器上报了新版本：以后台这次算出的名单为准，重新确认。
        setImpact(error.impact);
        setDowngradeConfirmed(false);
      }
      if (error instanceof WpfUpdateRuleError) {
        if (error.code === "WPF_RULE_TARGET_CONFLICT") {
          // 别人刚建了冲突的规则：列出是哪家店 / 哪台机器，并让父级重读规则，回到第 1 步时冲突项会被标出来。
          setServerConflicts(error.conflicts);
          onRulesStale();
        } else if (error.code === "WPF_RULE_NOT_FOUND") onRulesStale();
      }
      setSaveError(ruleErrorText(error, t, "ruleEditor.saveFailed"));
      setSaving(false);
    }
  };

  const editor = (
    <View style={styles.body}>
      <View>
        <TextInput
          label={t("ruleEditor.name")}
          placeholder={t("ruleEditor.namePlaceholder")}
          value={draft.name}
          onChangeText={(value) => patchDraft({ name: value })}
          onBlur={() => touch("name")}
          mode="outlined"
          error={Boolean(nameError)}
        />
        {nameError ? <HelperText type="error">{nameError}</HelperText> : null}
      </View>
      <View>
        <TextInput
          label={t("targetVersion")}
          value={draft.targetVersion}
          onChangeText={(value) => patchDraft({ targetVersion: value })}
          onBlur={() => touch("targetVersion")}
          mode="outlined"
          autoCapitalize="none"
          error={Boolean(targetVersionError)}
        />
        {targetVersionError ? (
          <HelperText type="error">{targetVersionError}</HelperText>
        ) : null}
      </View>
      {quickVersions.length ? (
        <View style={styles.quickVersions}>
          <Text style={ui.caption}>{t("activeVersionsHint")}</Text>
          <View style={styles.chipRow}>
            {quickVersions.map((version) => {
              const selected = normalizeVersion(draft.targetVersion) === version;
              return (
                <Pressable
                  key={version}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  onPress={() => patchDraft({ targetVersion: version })}
                  style={[styles.chip, selected && styles.chipSelected]}
                >
                  <Text
                    style={[
                      styles.chipLabel,
                      selected && styles.chipLabelSelected,
                    ]}
                  >
                    {version}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}
      <View>
        <TextInput
          label={t("minimumVersion")}
          value={draft.minimumSupportedVersion}
          onChangeText={(value) =>
            patchDraft({ minimumSupportedVersion: value })
          }
          onBlur={() => touch("minimumVersion")}
          mode="outlined"
          autoCapitalize="none"
          error={Boolean(minimumVersionError)}
        />
        {minimumVersionError ? (
          <HelperText type="error">{minimumVersionError}</HelperText>
        ) : null}
      </View>
      <View style={styles.switchRow}>
        <Text style={ui.body}>{t("forceUpdate")}</Text>
        <Switch
          value={draft.forceUpdate}
          onValueChange={(value) => patchDraft({ forceUpdate: value })}
        />
      </View>
      <Text style={styles.fieldLabel}>{t("ruleEditor.scope")}</Text>
      <SegmentedButtons
        value={draft.targetScope}
        onValueChange={(value) => {
          const targetScope = value === "devices" ? "devices" : "stores";
          if (targetScope === draft.targetScope) return;
          // 一条规则只能选一种范围；切换时清空已选，免得带着另一类目标提交。
          setSelectedDevices([]);
          setTouched((current) => ({ ...current, targets: false }));
          patchDraft({
            targetScope,
            targetStoreGuids: [],
            targetDeviceRegistrationIds: [],
          });
        }}
        buttons={[
          { value: "stores", label: t("ruleEditor.scopeStores") },
          { value: "devices", label: t("ruleEditor.scopeDevices") },
        ]}
      />
      <Text style={ui.caption}>
        {draft.targetScope === "devices"
          ? t("ruleEditor.scopeDevicesHint")
          : t("ruleEditor.scopeStoresHint")}
      </Text>
      {draftConflicts.length ? (
        <View style={styles.dangerNotice}>
          {draftConflicts.map((conflict) => (
            <Text
              key={`${conflict.storeGuid}-${conflict.deviceRegistrationId}`}
              accessibilityRole="alert"
              style={styles.dangerNoticeText}
            >
              {conflictText(conflict)}
            </Text>
          ))}
        </View>
      ) : null}
      {targetsError ? (
        <Text accessibilityRole="alert" style={ui.error}>
          {targetsError}
        </Text>
      ) : null}
      {targetError ? (
        <View style={styles.errorNotice}>
          <Text style={[ui.error, ui.flexText]}>{targetError}</Text>
          <TextLink
            icon="refresh"
            label={t("ruleEditor.impact.retry")}
            disabled={targetLoading}
            onPress={() =>
              draft.targetScope === "devices"
                ? void loadDevices(deviceKeywordApplied, 1, false)
                : void loadStores()
            }
          />
        </View>
      ) : null}
      {draft.targetScope === "stores" ? (
        <View style={styles.targetList}>
          <Searchbar
            value={storeKeyword}
            onChangeText={setStoreKeyword}
            placeholder={t("searchStores")}
          />
          {targetLoading && storeOptions.length === 0 ? (
            <ActivityIndicator style={styles.targetLoader} />
          ) : storeOptions.length > 0 && visibleStores.length === 0 ? (
            <Text style={[ui.muted, styles.targetEmpty]}>
              {t("noMatchingStores")}
            </Text>
          ) : (
            visibleStores.map((store) => {
              const takenBy = takenStores.get(store.storeGuid.toLowerCase());
              const checked = draft.targetStoreGuids.includes(store.storeGuid);
              return (
                <TargetRow
                  key={store.storeGuid}
                  label={getStoreLabel(store)}
                  note={
                    takenBy
                      ? t("ruleEditor.takenBy", { name: quoteName(takenBy) })
                      : null
                  }
                  checked={checked}
                  // 已在别的规则里的不能选；但表单开着时才被占用、已经勾上的，要让用户能去掉。
                  disabled={Boolean(takenBy) && !checked}
                  onPress={() => toggleStore(store.storeGuid)}
                />
              );
            })
          )}
        </View>
      ) : (
        <View style={styles.targetList}>
          <Searchbar
            value={deviceKeywordDraft}
            onChangeText={setDeviceKeywordDraft}
            onSubmitEditing={() =>
              !targetLoading && void loadDevices(deviceKeywordDraft, 1, false)
            }
            placeholder={t("searchDevices")}
          />
          <View style={styles.searchActions}>
            <Button
              mode="text"
              onPress={() => void loadDevices(deviceKeywordDraft, 1, false)}
              disabled={targetLoading}
            >
              {t("search")}
            </Button>
          </View>
          {targetLoading && deviceOptions.length === 0 ? (
            <ActivityIndicator style={styles.targetLoader} />
          ) : (
            deviceOptions.map((device) => {
              const takenBy = takenDevices.get(device.deviceRegistrationId);
              const checked = draft.targetDeviceRegistrationIds.includes(
                device.deviceRegistrationId,
              );
              return (
                <TargetRow
                  key={device.deviceRegistrationId}
                  label={deviceRowLabel(device)}
                  note={
                    takenBy
                      ? t("ruleEditor.takenBy", { name: quoteName(takenBy) })
                      : device.remarks
                        ? t("ruleEditor.remarks", { text: device.remarks })
                        : null
                  }
                  checked={checked}
                  disabled={Boolean(takenBy) && !checked}
                  onPress={() => toggleDevice(device)}
                />
              );
            })
          )}
          {/* 「加载更多」放在名单末尾：一页 30 台，翻到底就能接着点，不用滑回顶部。 */}
          {deviceTotal > devices.length ? (
            <Button
              mode="text"
              onPress={() =>
                void loadDevices(deviceKeywordApplied, devicePage + 1, true)
              }
              loading={targetLoading}
              disabled={targetLoading}
            >
              {t("loadMore")}
            </Button>
          ) : null}
        </View>
      )}
    </View>
  );

  const impactStep = (
    <View style={styles.body}>
      {/* 顶上一行回顾刚填的内容，不用退回去核对。 */}
      <View style={styles.recap}>
        <Text style={styles.recapName}>{draft.name.trim()}</Text>
        <Text style={ui.muted}>
          {[
            t("ruleEditor.recapTarget", {
              version: normalizeVersion(draft.targetVersion),
            }),
            t("ruleEditor.recapMinimum", {
              version: normalizeVersion(draft.minimumSupportedVersion),
            }),
            draft.forceUpdate
              ? t("ruleEditor.recapForce")
              : t("ruleEditor.recapNoForce"),
            `${
              draft.targetScope === "devices"
                ? t("ruleEditor.scopeDevices")
                : t("ruleEditor.scopeStores")
            } ${selectedNames.join(listSeparator())}`,
          ].join(" · ")}
        </Text>
      </View>
      {serverConflicts.length ? (
        <View style={styles.dangerNotice}>
          {serverConflicts.map((conflict) => (
            <Text
              key={`${conflict.storeGuid}-${conflict.deviceRegistrationId}`}
              accessibilityRole="alert"
              style={styles.dangerNoticeText}
            >
              {conflictText(conflict)}
            </Text>
          ))}
        </View>
      ) : null}
      <Text style={styles.fieldLabel}>{t("ruleEditor.impact.title")}</Text>
      <ImpactView
        impact={impact}
        loading={impactLoading}
        error={impactError}
        onRetry={() => void loadImpact()}
        thisRuleNames={thisRuleNames}
      />
      {needsConfirm && impact ? (
        <DowngradeConfirmBox
          label={t("ruleEditor.downgradeConfirm", {
            count: impact.downgradeCount,
            version: normalizeVersion(draft.targetVersion),
          })}
          checked={downgradeConfirmed}
          disabled={saving}
          onToggle={() => setDowngradeConfirmed((value) => !value)}
        />
      ) : null}
    </View>
  );

  return (
    <BusinessSheet
      visible
      keepBelowStatusBar
      title={rule ? t("ruleEditor.editTitle") : t("ruleEditor.addTitle")}
      subtitle={t("ruleEditor.subtitle", { channel: channelLabel })}
      dismissable={!saving}
      onDismiss={onDismiss}
      onBack={step === "impact" && !saving ? goBack : undefined}
      footer={
        step === "edit" ? (
          <View style={styles.footer}>
            <Text numberOfLines={1} style={ui.caption}>
              {selectedNames.length
                ? t("ruleEditor.selectedWithNames", {
                    summary: selectedSummary,
                    names: selectedNames.join(listSeparator()),
                  })
                : selectedSummary}
            </Text>
            <PrimaryButton
              label={t("ruleEditor.next")}
              onPress={goNext}
              disabled={!canGoNext}
            />
          </View>
        ) : (
          <View style={styles.footer}>
            {saveError ? (
              <Text accessibilityRole="alert" style={ui.error}>
                {saveError}
              </Text>
            ) : null}
            <View style={styles.buttonRow}>
              <SecondaryButton
                label={t("ruleEditor.back")}
                onPress={goBack}
                disabled={saving}
                style={ui.flexText}
              />
              {needsConfirm && downgradeConfirmed ? (
                // 勾了确认以后按钮变红，提醒这一下是降级。
                <DangerButton
                  label={t("ruleEditor.save")}
                  onPress={() => void save()}
                  disabled={!canSave}
                  loading={saving}
                />
              ) : (
                <PrimaryButton
                  label={t("ruleEditor.save")}
                  onPress={() => void save()}
                  disabled={!canSave}
                  loading={saving}
                  style={ui.flexText}
                />
              )}
            </View>
          </View>
        )
      }
    >
      <View style={styles.steps}>
        {(["edit", "impact"] as const).map((key, index) => {
          const done = key === "edit" && step === "impact";
          const current = key === step;
          return (
            <View key={key} style={styles.stepItem}>
              {index > 0 ? (
                <Icon source="arrow-right" size={14} color="#667085" />
              ) : null}
              <View
                style={[
                  styles.stepDot,
                  (current || done) && styles.stepDotActive,
                ]}
              >
                {done ? (
                  <Icon source="check" size={12} color={HB_COLORS.white} />
                ) : (
                  <Text
                    style={[
                      styles.stepDotLabel,
                      current && styles.stepDotLabelActive,
                    ]}
                  >
                    {index + 1}
                  </Text>
                )}
              </View>
              <Text
                style={[styles.stepLabel, current && styles.stepLabelActive]}
              >
                {key === "edit"
                  ? t("ruleEditor.stepEdit")
                  : t("ruleEditor.stepImpact")}
              </Text>
            </View>
          );
        })}
      </View>
      {step === "edit" ? editor : impactStep}
    </BusinessSheet>
  );
}

export interface WpfRuleDeleteSheetProps {
  channel: string;
  rule: WpfUpdateRule;
  onDismiss: () => void;
  /** 删除成功：父级关掉弹层、提示、重读规则和统计。 */
  onDeleted: () => void;
  /** 规则已经不存在（别人先删了）：父级重读规则。 */
  onRulesStale: () => void;
  onBusyChange?: (busy: boolean) => void;
}

/** 删除规则：先看删掉以后哪些机器会升级、降级，会降级要勾确认。 */
export function WpfRuleDeleteSheet({
  channel,
  rule,
  onDismiss,
  onDeleted,
  onRulesStale,
  onBusyChange,
}: WpfRuleDeleteSheetProps) {
  const { t } = useAppTranslation("wpfVersions");
  const [impact, setImpact] = useState<WpfUpdateRuleImpact | null>(null);
  const [impactLoading, setImpactLoading] = useState(false);
  const [impactError, setImpactError] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const impactGuard = useRef(createLatestRequestGuard());

  useEffect(() => {
    onBusyChange?.(deleting);
  }, [deleting, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

  const loadImpact = useCallback(async () => {
    const requestId = impactGuard.current.next();
    setImpactLoading(true);
    setImpactError("");
    try {
      const result = await previewWpfUpdateRuleImpact(channel, {
        action: "delete",
        ruleId: rule.id,
      });
      if (impactGuard.current.isCurrent(requestId)) setImpact(result);
    } catch (error) {
      if (!impactGuard.current.isCurrent(requestId)) return;
      setImpact(null);
      setImpactError(ruleErrorText(error, t, "ruleEditor.impact.failed"));
    } finally {
      if (impactGuard.current.isCurrent(requestId)) setImpactLoading(false);
    }
  }, [channel, rule.id, t]);

  useEffect(() => {
    const guard = impactGuard.current;
    void loadImpact();
    return () => guard.invalidate();
  }, [loadImpact]);

  const needsConfirm = wpfImpactNeedsDowngradeConfirm(impact);
  const canDelete = canSubmitWpfRuleChange({
    impact,
    impactLoading,
    downgradeConfirmed: confirmed,
    submitting: deleting,
  });

  const remove = async () => {
    if (!canDelete) return;
    setDeleting(true);
    setDeleteError("");
    try {
      await deleteWpfUpdateRule(channel, rule.id, confirmed);
      onDeleted();
    } catch (error) {
      if (error instanceof WpfUpdateRuleError && error.impact) {
        // 看完影响之后名单变了：以后台这次算出的为准，重新确认。
        setImpact(error.impact);
        setConfirmed(false);
      }
      if (
        error instanceof WpfUpdateRuleError &&
        error.code === "WPF_RULE_NOT_FOUND"
      )
        onRulesStale();
      setDeleteError(ruleErrorText(error, t, "ruleEditor.deleteFailed"));
      setDeleting(false);
    }
  };

  return (
    <BusinessSheet
      visible
      title={t("ruleEditor.deleteTitle", { name: quoteName(rule.name) })}
      dismissable={!deleting}
      onDismiss={onDismiss}
      footer={
        <View style={styles.footer}>
          {deleteError ? (
            <Text accessibilityRole="alert" style={ui.error}>
              {deleteError}
            </Text>
          ) : null}
          <View style={styles.buttonRow}>
            <SecondaryButton
              label={t("cancel")}
              onPress={onDismiss}
              disabled={deleting}
              style={ui.flexText}
            />
            <DangerButton
              label={t("ruleEditor.deleteButton")}
              onPress={() => void remove()}
              disabled={!canDelete}
              loading={deleting}
            />
          </View>
        </View>
      }
    >
      <View style={styles.body}>
        <Text style={ui.body}>{t("ruleEditor.deleteHint")}</Text>
        <ImpactView
          impact={impact}
          loading={impactLoading}
          error={impactError}
          onRetry={() => void loadImpact()}
          thisRuleNames={[rule.name]}
        />
        {needsConfirm && impact ? (
          <DowngradeConfirmBox
            label={t("ruleEditor.deleteDowngradeConfirm", {
              count: impact.downgradeCount,
            })}
            checked={confirmed}
            disabled={deleting}
            onToggle={() => setConfirmed((value) => !value)}
          />
        ) : null}
      </View>
    </BusinessSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: HB_SPACING.sm },
  footer: { gap: HB_SPACING.xs },
  buttonRow: { flexDirection: "row", gap: HB_SPACING.sm },
  button: { borderRadius: HB_RADIUS.control },
  buttonContent: { minHeight: 48, paddingHorizontal: 6 },
  buttonLabel: { fontSize: 15, fontWeight: "600" },
  steps: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
  stepItem: { flexDirection: "row", alignItems: "center", gap: 6 },
  stepDot: {
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: HB_COLORS.surfaceMuted,
  },
  stepDotActive: { backgroundColor: HB_COLORS.action },
  stepDotLabel: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "700",
    color: HB_COLORS.textSecondary,
  },
  stepDotLabelActive: { color: HB_COLORS.white },
  stepLabel: { fontSize: 13, lineHeight: 20, color: HB_COLORS.textSecondary },
  stepLabelActive: { fontWeight: "600", color: HB_COLORS.textPrimary },
  fieldLabel: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
    color: "#344054",
  },
  switchRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 48,
  },
  quickVersions: { gap: 6 },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chip: {
    minHeight: 36,
    paddingHorizontal: HB_SPACING.sm,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    justifyContent: "center",
    backgroundColor: HB_COLORS.white,
  },
  chipSelected: { borderColor: HB_COLORS.action, backgroundColor: "#EEF4FF" },
  chipLabel: {
    fontSize: 13,
    color: "#344054",
    fontVariant: ["tabular-nums"],
  },
  chipLabelSelected: { color: HB_COLORS.action, fontWeight: "600" },
  targetList: { borderRadius: HB_RADIUS.control, overflow: "hidden" },
  targetLoader: { marginVertical: HB_SPACING.md },
  targetEmpty: { paddingVertical: HB_SPACING.sm },
  targetRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xxs,
    minHeight: 48,
    paddingVertical: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: HB_COLORS.outlineMuted,
  },
  pressed: { backgroundColor: HB_COLORS.surfaceMuted },
  disabledText: { color: "#98A2B3" },
  searchActions: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  dangerNotice: {
    paddingHorizontal: HB_SPACING.sm,
    paddingVertical: 10,
    borderRadius: HB_RADIUS.control,
    backgroundColor: "#FEF3F2",
    gap: 4,
  },
  dangerNoticeText: { fontSize: 13, lineHeight: 20, color: HB_COLORS.danger },
  errorNotice: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xs,
    paddingLeft: HB_SPACING.sm,
    borderRadius: HB_RADIUS.control,
    backgroundColor: "#FEF3F2",
  },
  recap: {
    paddingHorizontal: HB_SPACING.sm,
    paddingVertical: 10,
    borderRadius: HB_RADIUS.control,
    backgroundColor: HB_COLORS.surfaceMuted,
    gap: 2,
  },
  recapName: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
    color: HB_COLORS.textPrimary,
  },
  impact: { gap: HB_SPACING.xs },
  impactLoading: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xs,
    paddingVertical: HB_SPACING.sm,
  },
  summaryRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  summaryTag: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
    flexShrink: 0,
  },
  summaryTagLabel: {
    fontSize: 12,
    lineHeight: 18,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  impactItem: {
    padding: HB_SPACING.sm,
    borderRadius: HB_RADIUS.control,
    borderWidth: 1,
    borderColor: HB_COLORS.outlineMuted,
    gap: 2,
  },
  impactDevice: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "600",
    color: HB_COLORS.textPrimary,
  },
  impactVersions: {
    fontSize: 13,
    lineHeight: 20,
    color: HB_COLORS.textPrimary,
    fontVariant: ["tabular-nums"],
  },
  confirmBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xxs,
    paddingRight: HB_SPACING.sm,
    paddingVertical: 4,
    borderRadius: HB_RADIUS.control,
    borderWidth: 1,
    borderColor: "#FEDF89",
    backgroundColor: "#FFFAEB",
  },
  confirmBoxText: { fontSize: 14, lineHeight: 20, color: "#93370D" },
});
