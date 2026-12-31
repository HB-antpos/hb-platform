import type {
  WpfUpdateRule,
  WpfUpdateRuleRequest,
  WpfUpdateRuleScope,
  WpfUpdateRuleStats,
} from '../../../types/wpfVersion'
import { compareWpfVersion } from './logic'

/** 规则编辑弹窗里的草稿。 */
export interface WpfRuleDraft {
  name: string
  targetVersion: string
  minimumSupportedVersion: string
  forceUpdate: boolean
  targetScope: WpfUpdateRuleScope
  targetStoreGuids: string[]
  targetDeviceRegistrationIds: number[]
}

export type WpfRuleDraftError =
  | 'NAME_REQUIRED'
  | 'NAME_TOO_LONG'
  | 'VERSION_REQUIRED'
  | 'VERSION_INACTIVE'
  | 'INVALID_VERSION_RANGE'
  | 'TARGET_REQUIRED'

export const WPF_RULE_NAME_MAX_LENGTH = 100

/** 草稿能不能提交；返回第一条不满足的原因，全部满足返回 null。口径和后端校验一致。 */
export function getWpfRuleDraftError(
  draft: WpfRuleDraft,
  activeVersions: readonly string[],
): WpfRuleDraftError | null {
  const name = draft.name.trim()
  if (!name) {
    return 'NAME_REQUIRED'
  }
  if (name.length > WPF_RULE_NAME_MAX_LENGTH) {
    return 'NAME_TOO_LONG'
  }
  const targetVersion = draft.targetVersion.trim()
  const minimumVersion = draft.minimumSupportedVersion.trim()
  if (!targetVersion || !minimumVersion) {
    return 'VERSION_REQUIRED'
  }
  if (!activeVersions.includes(targetVersion) || !activeVersions.includes(minimumVersion)) {
    return 'VERSION_INACTIVE'
  }
  const comparison = compareWpfVersion(minimumVersion, targetVersion)
  if (comparison !== null && comparison > 0) {
    return 'INVALID_VERSION_RANGE'
  }
  const targetCount = draft.targetScope === 'stores'
    ? draft.targetStoreGuids.length
    : draft.targetDeviceRegistrationIds.length
  return targetCount > 0 ? null : 'TARGET_REQUIRED'
}

export function buildWpfRuleRequest(draft: WpfRuleDraft, downgradeConfirmed: boolean): WpfUpdateRuleRequest {
  return {
    name: draft.name.trim(),
    targetVersion: draft.targetVersion.trim(),
    minimumSupportedVersion: draft.minimumSupportedVersion.trim(),
    forceUpdate: draft.forceUpdate,
    targetScope: draft.targetScope,
    targetStoreGuids: draft.targetScope === 'stores' ? draft.targetStoreGuids : [],
    targetDeviceRegistrationIds: draft.targetScope === 'devices' ? draft.targetDeviceRegistrationIds : [],
    downgradeConfirmed,
  }
}

/**
 * 已经被别的规则占用的分店（键是小写的分店 GUID，值是那条规则的名字）。
 * 一家分店只能属于一条分店规则；正在编辑的那条规则自己的分店不算被占用。
 */
export function getWpfRuleTakenStores(
  rules: readonly WpfUpdateRule[],
  editingRuleId: string | null,
): Map<string, string> {
  const taken = new Map<string, string>()
  for (const rule of rules) {
    if (rule.id === editingRuleId || rule.targetScope !== 'stores') {
      continue
    }
    for (const storeGuid of rule.targetStoreGuids) {
      taken.set(storeGuid.toLowerCase(), rule.name)
    }
  }
  return taken
}

/** 已经被别的机器规则占用的机器（键是设备注册 ID）。 */
export function getWpfRuleTakenDevices(
  rules: readonly WpfUpdateRule[],
  editingRuleId: string | null,
): Map<number, string> {
  const taken = new Map<number, string>()
  for (const rule of rules) {
    if (rule.id === editingRuleId || rule.targetScope !== 'devices') {
      continue
    }
    for (const deviceId of rule.targetDeviceRegistrationIds) {
      taken.set(deviceId, rule.name)
    }
  }
  return taken
}

export interface WpfRuleDraftConflict {
  storeGuid: string | null
  deviceRegistrationId: number | null
  ruleName: string
}

/** 草稿里选中的目标有哪些已经在别的规则里；有冲突时不能保存。 */
export function findWpfRuleDraftConflicts(
  draft: Pick<WpfRuleDraft, 'targetScope' | 'targetStoreGuids' | 'targetDeviceRegistrationIds'>,
  rules: readonly WpfUpdateRule[],
  editingRuleId: string | null,
): WpfRuleDraftConflict[] {
  if (draft.targetScope === 'stores') {
    const taken = getWpfRuleTakenStores(rules, editingRuleId)
    return draft.targetStoreGuids
      .filter((storeGuid) => taken.has(storeGuid.toLowerCase()))
      .map((storeGuid) => ({
        storeGuid,
        deviceRegistrationId: null,
        ruleName: taken.get(storeGuid.toLowerCase()) ?? '',
      }))
  }

  const taken = getWpfRuleTakenDevices(rules, editingRuleId)
  return draft.targetDeviceRegistrationIds
    .filter((deviceId) => taken.has(deviceId))
    .map((deviceId) => ({
      storeGuid: null,
      deviceRegistrationId: deviceId,
      ruleName: taken.get(deviceId) ?? '',
    }))
}

/** 把某个版本当作目标版本或最低支持版本的规则；被规则用着的版本不能禁用。 */
export function getWpfRulesUsingVersion(rules: readonly WpfUpdateRule[], version: string): WpfUpdateRule[] {
  const normalized = version.trim()
  if (!normalized) {
    return []
  }
  return rules.filter((rule) => (
    isSameWpfVersion(rule.targetVersion, normalized)
    || isSameWpfVersion(rule.minimumSupportedVersion, normalized)
  ))
}

function isSameWpfVersion(left: string | null | undefined, right: string) {
  return Boolean(left?.trim()) && compareWpfVersion(left!.trim(), right) === 0
}

/** 「到位」占比（0–100 的整数），没有机器时为 0。 */
export function getWpfRuleLatestPercent(stats: WpfUpdateRuleStats | null): number {
  if (!stats || stats.total <= 0) {
    return 0
  }
  return Math.round((stats.latest / stats.total) * 100)
}

/** 后端规则接口的错误码对应的文案 key 和默认中文；认不出的错误码返回 null。 */
export function getWpfRuleErrorCopy(code: string | null | undefined): { key: string; text: string } | null {
  switch (code) {
    case 'WPF_RULE_NAME_REQUIRED':
      return { key: 'system.wpfVersions.rules.errors.nameRequired', text: '请填写规则名称' }
    case 'WPF_RULE_NAME_TOO_LONG':
      return { key: 'system.wpfVersions.rules.errors.nameTooLong', text: '规则名称不能超过 100 个字' }
    case 'WPF_RULE_SCOPE_INVALID':
      return { key: 'system.wpfVersions.rules.errors.scopeInvalid', text: '额外规则只能指定分店或指定机器' }
    case 'WPF_RULE_NOT_FOUND':
      return { key: 'system.wpfVersions.rules.errors.notFound', text: '这条规则已经不存在，请刷新后再试' }
    case 'WPF_RULE_TARGET_CONFLICT':
      return { key: 'system.wpfVersions.rules.errors.targetConflict', text: '选中的分店或机器已经在别的规则里' }
    case 'WPF_RULE_DOWNGRADE_CONFIRMATION_REQUIRED':
      return { key: 'system.wpfVersions.rules.errors.downgradeConfirm', text: '有机器会被降级，请先确认' }
    case 'TARGET_STORES_REQUIRED':
    case 'TARGET_DEVICES_REQUIRED':
      return { key: 'system.wpfVersions.targetRequired', text: '指定范围时请至少选择一个目标' }
    case 'TARGET_STORES_INVALID':
      return { key: 'system.wpfVersions.rules.errors.storesInvalid', text: '选中的分店里有已停用或不存在的，请重新选择' }
    case 'TARGET_DEVICES_INVALID':
      return { key: 'system.wpfVersions.rules.errors.devicesInvalid', text: '选中的机器里有已停用或不是 Windows 收银机的，请重新选择' }
    case 'INVALID_VERSION_RANGE':
      return { key: 'system.wpfVersions.invalidVersionRange', text: '最低支持版本不能高于目标版本' }
    case 'TARGET_RELEASE_NOT_FOUND':
    case 'MINIMUM_SUPPORTED_RELEASE_NOT_FOUND':
      return { key: 'system.wpfVersions.rules.errors.releaseNotFound', text: '选中的版本没有登记或已被禁用' }
    case 'WPF_RELEASE_REFERENCED_BY_RULE':
      return { key: 'system.wpfVersions.rules.errors.releaseReferenced', text: '这个版本还被推送规则使用，不能禁用' }
    default:
      return null
  }
}
