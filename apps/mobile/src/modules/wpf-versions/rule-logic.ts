import { compareVersions, normalizeVersion } from "./logic";
import type {
  WpfDeviceSummary,
  WpfStoreSummary,
  WpfUpdateRule,
  WpfUpdateRuleImpact,
  WpfUpdateRuleImpactItem,
  WpfUpdateRuleRequest,
  WpfUpdateRuleScope,
} from "./types";

// ---------------------------------------------------------------------------
// 推送规则的新增、修改、删除：表单草稿、校验、占用和冲突、影响名单。
// 都是纯计算，口径和 Web 后台的 ruleLogic.ts、后端校验一致；哪台机器升级或降级由后台算，这里不推演。
// ---------------------------------------------------------------------------

/** 规则表单里的草稿。 */
export interface WpfRuleDraft {
  name: string;
  targetVersion: string;
  minimumSupportedVersion: string;
  forceUpdate: boolean;
  targetScope: WpfUpdateRuleScope;
  targetStoreGuids: string[];
  targetDeviceRegistrationIds: number[];
}

export const WPF_RULE_NAME_MAX_LENGTH = 100;
/** 影响名单超过这个数先折叠，点「显示全部」再展开。 */
export const WPF_RULE_IMPACT_COLLAPSED_COUNT = 8;

/**
 * 打开表单时的草稿：修改时带回原规则；新增时最低支持版本默认跟默认策略一致，
 * 避免顺手把最低版本抬高、让这些机器变成强制更新。
 */
export function createWpfRuleDraft(
  rule: WpfUpdateRule | null,
  defaultMinimumVersion?: string | null,
): WpfRuleDraft {
  if (!rule)
    return {
      name: "",
      targetVersion: "",
      minimumSupportedVersion: normalizeVersion(defaultMinimumVersion ?? ""),
      forceUpdate: false,
      targetScope: "stores",
      targetStoreGuids: [],
      targetDeviceRegistrationIds: [],
    };
  return {
    name: rule.name,
    targetVersion: normalizeVersion(rule.targetVersion),
    minimumSupportedVersion: normalizeVersion(
      rule.minimumSupportedVersion || rule.targetVersion,
    ),
    forceUpdate: rule.forceUpdate,
    targetScope: rule.targetScope,
    targetStoreGuids:
      rule.targetScope === "stores" ? [...rule.targetStoreGuids] : [],
    targetDeviceRegistrationIds:
      rule.targetScope === "devices"
        ? [...rule.targetDeviceRegistrationIds]
        : [],
  };
}

export type WpfRuleDraftField =
  | "name"
  | "targetVersion"
  | "minimumVersion"
  | "targets";

export type WpfRuleDraftErrorKey =
  | "nameRequired"
  | "nameTooLong"
  | "targetVersionRequired"
  | "targetVersionInactive"
  | "minimumVersionRequired"
  | "minimumVersionInactive"
  | "minimumAboveTarget"
  | "storesRequired"
  | "devicesRequired";

export type WpfRuleDraftErrors = Partial<
  Record<WpfRuleDraftField, WpfRuleDraftErrorKey>
>;

/**
 * 草稿每个字段各自的问题（界面把红字放在对应字段下面）；全部通过时是空对象。
 * activeVersions 是当前通道已启用的版本（已去掉 v 前缀）。
 */
export function getWpfRuleDraftErrors(
  draft: WpfRuleDraft,
  activeVersions: readonly string[],
): WpfRuleDraftErrors {
  const errors: WpfRuleDraftErrors = {};
  const name = draft.name.trim();
  if (!name) errors.name = "nameRequired";
  else if (name.length > WPF_RULE_NAME_MAX_LENGTH) errors.name = "nameTooLong";

  const targetVersion = normalizeVersion(draft.targetVersion);
  const minimumVersion = normalizeVersion(draft.minimumSupportedVersion);
  if (!targetVersion) errors.targetVersion = "targetVersionRequired";
  else if (!activeVersions.includes(targetVersion))
    errors.targetVersion = "targetVersionInactive";
  if (!minimumVersion) errors.minimumVersion = "minimumVersionRequired";
  else if (!activeVersions.includes(minimumVersion))
    errors.minimumVersion = "minimumVersionInactive";
  else if (targetVersion) {
    const comparison = compareVersions(minimumVersion, targetVersion);
    if (comparison !== null && comparison > 0)
      errors.minimumVersion = "minimumAboveTarget";
  }

  if (draft.targetScope === "devices") {
    if (draft.targetDeviceRegistrationIds.length === 0)
      errors.targets = "devicesRequired";
  } else if (draft.targetStoreGuids.length === 0)
    errors.targets = "storesRequired";
  return errors;
}

export function isWpfRuleDraftValid(
  draft: WpfRuleDraft,
  activeVersions: readonly string[],
) {
  return Object.keys(getWpfRuleDraftErrors(draft, activeVersions)).length === 0;
}

export function buildWpfRuleRequest(
  draft: WpfRuleDraft,
  downgradeConfirmed: boolean,
): WpfUpdateRuleRequest {
  return {
    name: draft.name.trim(),
    targetVersion: normalizeVersion(draft.targetVersion),
    minimumSupportedVersion: normalizeVersion(draft.minimumSupportedVersion),
    forceUpdate: draft.forceUpdate,
    targetScope: draft.targetScope,
    targetStoreGuids:
      draft.targetScope === "stores" ? [...draft.targetStoreGuids] : [],
    targetDeviceRegistrationIds:
      draft.targetScope === "devices"
        ? [...draft.targetDeviceRegistrationIds]
        : [],
    downgradeConfirmed,
  };
}

/**
 * 已经被别的分店规则占用的分店（键是小写的分店标识，值是那条规则的名字）。
 * 一家分店只能属于一条分店规则；正在修改的那条规则自己的分店不算被占用。
 */
export function getWpfRuleTakenStores(
  rules: readonly WpfUpdateRule[],
  editingRuleId: string | null,
): Map<string, string> {
  const taken = new Map<string, string>();
  for (const rule of rules) {
    if (rule.id === editingRuleId || rule.targetScope !== "stores") continue;
    for (const storeGuid of rule.targetStoreGuids)
      taken.set(storeGuid.toLowerCase(), rule.name);
  }
  return taken;
}

/** 已经被别的机器规则占用的机器（键是机器登记号）。 */
export function getWpfRuleTakenDevices(
  rules: readonly WpfUpdateRule[],
  editingRuleId: string | null,
): Map<number, string> {
  const taken = new Map<number, string>();
  for (const rule of rules) {
    if (rule.id === editingRuleId || rule.targetScope !== "devices") continue;
    for (const deviceId of rule.targetDeviceRegistrationIds)
      taken.set(deviceId, rule.name);
  }
  return taken;
}

export interface WpfRuleDraftConflict {
  storeGuid: string | null;
  deviceRegistrationId: number | null;
  ruleName: string;
}

/**
 * 草稿里选中的目标有哪些已经在别的规则里；有冲突时不能往下走。
 * 正常情况下被占用的选项点不了，这里兜的是「表单开着的时候别人刚建了规则」。
 */
export function findWpfRuleDraftConflicts(
  draft: Pick<
    WpfRuleDraft,
    "targetScope" | "targetStoreGuids" | "targetDeviceRegistrationIds"
  >,
  rules: readonly WpfUpdateRule[],
  editingRuleId: string | null,
): WpfRuleDraftConflict[] {
  if (draft.targetScope === "stores") {
    const taken = getWpfRuleTakenStores(rules, editingRuleId);
    return draft.targetStoreGuids
      .filter((storeGuid) => taken.has(storeGuid.toLowerCase()))
      .map((storeGuid) => ({
        storeGuid,
        deviceRegistrationId: null,
        ruleName: taken.get(storeGuid.toLowerCase()) ?? "",
      }));
  }
  const taken = getWpfRuleTakenDevices(rules, editingRuleId);
  return draft.targetDeviceRegistrationIds
    .filter((deviceId) => taken.has(deviceId))
    .map((deviceId) => ({
      storeGuid: null,
      deviceRegistrationId: deviceId,
      ruleName: taken.get(deviceId) ?? "",
    }));
}

/**
 * 分店选项：正在修改的规则原来选中的分店排前面（即使它后来停用、不在可选列表里也要能看到、能取消），
 * 后面接可选列表，按分店标识去重。
 */
export function mergeWpfStoreOptions<T extends WpfStoreSummary>(
  pinned: readonly T[],
  options: readonly T[],
): T[] {
  const merged = new Map<string, T>();
  for (const store of [...pinned, ...options]) {
    const key = store.storeGuid.toLowerCase();
    if (!merged.has(key)) merged.set(key, store);
  }
  return [...merged.values()];
}

/**
 * 机器选项：已经勾上的机器排前面（机器列表是分页加搜索的，勾过的机器不一定在当前这一页里），
 * 后面接当前搜到的机器，按登记号去重。
 */
export function mergeWpfDeviceOptions<T extends WpfDeviceSummary>(
  selected: readonly T[],
  results: readonly T[],
): T[] {
  const merged = new Map<number, T>();
  for (const device of [...selected, ...results])
    if (!merged.has(device.deviceRegistrationId))
      merged.set(device.deviceRegistrationId, device);
  return [...merged.values()];
}

export type WpfImpactSummaryKind =
  | "upgrade"
  | "downgrade"
  | "unchanged"
  | "notTargeted"
  | "unreported";

/**
 * 影响名单上面那排总数（与 Web 同口径）：升级、降级、版本不变始终显示，
 * 不再推送、没上报版本只在有的时候显示。
 */
export function getWpfImpactSummary(
  impact: WpfUpdateRuleImpact,
): { kind: WpfImpactSummaryKind; count: number }[] {
  return [
    { kind: "upgrade" as const, count: impact.upgradeCount, always: true },
    { kind: "downgrade" as const, count: impact.downgradeCount, always: true },
    { kind: "unchanged" as const, count: impact.unchangedCount, always: true },
    {
      kind: "notTargeted" as const,
      count: impact.notTargetedCount,
      always: false,
    },
    {
      kind: "unreported" as const,
      count: impact.unreportedCount,
      always: false,
    },
  ]
    .filter((part) => part.always || part.count > 0)
    .map(({ kind, count }) => ({ kind, count }));
}

/** 有机器会被降级时，保存 / 删除前必须勾确认。 */
export function wpfImpactNeedsDowngradeConfirm(
  impact: WpfUpdateRuleImpact | null,
) {
  return (impact?.downgradeCount ?? 0) > 0;
}

/** 名单超过折叠数时先只显示前面几台（后台已把降级的排在最前面）。 */
export function getVisibleWpfImpactItems(
  items: readonly WpfUpdateRuleImpactItem[],
  expanded: boolean,
): { visible: WpfUpdateRuleImpactItem[]; hiddenCount: number } {
  if (expanded || items.length <= WPF_RULE_IMPACT_COLLAPSED_COUNT)
    return { visible: [...items], hiddenCount: 0 };
  return {
    visible: items.slice(0, WPF_RULE_IMPACT_COLLAPSED_COUNT),
    hiddenCount: items.length - WPF_RULE_IMPACT_COLLAPSED_COUNT,
  };
}

/**
 * 能不能点「保存规则」/「删除规则」：影响没算出来之前不放行（看不到会不会降级就不能保存），
 * 会降级时还要勾了确认。
 */
export function canSubmitWpfRuleChange(input: {
  impact: WpfUpdateRuleImpact | null;
  impactLoading: boolean;
  downgradeConfirmed: boolean;
  submitting: boolean;
  /** 保存时是后台返回的范围冲突；删除没有这一项。 */
  hasConflict?: boolean;
}) {
  if (input.submitting || input.impactLoading || !input.impact) return false;
  if (input.hasConflict) return false;
  return (
    !wpfImpactNeedsDowngradeConfirm(input.impact) || input.downgradeConfirmed
  );
}

/** 后台规则接口的错误码对应的文案 key（wpfVersions 命名空间下）；认不出的返回 null，界面退回后台原话。 */
export function getWpfRuleErrorKey(
  code: string | null | undefined,
): string | null {
  switch (code) {
    case "WPF_RULE_NAME_REQUIRED":
      return "ruleEditor.errors.nameRequired";
    case "WPF_RULE_NAME_TOO_LONG":
      return "ruleEditor.errors.nameTooLong";
    case "WPF_RULE_SCOPE_INVALID":
      return "ruleEditor.errors.scopeInvalid";
    case "WPF_RULE_NOT_FOUND":
      return "ruleEditor.errors.notFound";
    case "WPF_RULE_TARGET_CONFLICT":
      return "ruleEditor.errors.targetConflict";
    case "WPF_RULE_DOWNGRADE_CONFIRMATION_REQUIRED":
      return "ruleEditor.errors.downgradeConfirm";
    case "TARGET_STORES_REQUIRED":
      return "ruleEditor.errors.storesRequired";
    case "TARGET_DEVICES_REQUIRED":
      return "ruleEditor.errors.devicesRequired";
    case "TARGET_STORES_INVALID":
      return "ruleEditor.errors.storesInvalid";
    case "TARGET_DEVICES_INVALID":
      return "ruleEditor.errors.devicesInvalid";
    case "INVALID_VERSION_RANGE":
      return "ruleEditor.errors.minimumAboveTarget";
    case "TARGET_RELEASE_NOT_FOUND":
    case "MINIMUM_SUPPORTED_RELEASE_NOT_FOUND":
      return "ruleEditor.errors.releaseNotFound";
    default:
      return null;
  }
}
