import type {
  AttendanceTimingRuleScopeDto,
  AttendanceTimingRuleValues,
  AttendanceTimingRuleVersionDto,
} from '../../../types/scheduleAttendance'

/** 五项规则，顺序即页面显示顺序。两个标签和严重迟到最小 1：设成 0 的话，准点打卡也会显示「早到 / 晚走」、算成严重迟到。 */
export const TIMING_RULE_FIELDS = [
  { key: 'lateGraceMinutes', min: 0 },
  { key: 'severeLateMinutes', min: 1 },
  { key: 'earlyLeaveGraceMinutes', min: 0 },
  { key: 'earlyArrivalTagMinutes', min: 1 },
  { key: 'lateLeaveTagMinutes', min: 1 },
] as const satisfies readonly { key: keyof AttendanceTimingRuleValues; min: number }[]

export const TIMING_RULE_MAX_MINUTES = 120

export const hasTimingOverride = (values: AttendanceTimingRuleValues) =>
  TIMING_RULE_FIELDS.some(({ key }) => values[key] !== null)

/** 最后排定的那一版待生效改动。 */
const getLastScheduled = (scope: AttendanceTimingRuleScopeDto): AttendanceTimingRuleVersionDto | undefined => {
  const scheduled = getScheduledVersions(scope)
  return scheduled[scheduled.length - 1]
}

export const getScheduledVersions = (scope: AttendanceTimingRuleScopeDto) =>
  scope.versions
    .filter((item) => item.state === 'Scheduled')
    .sort((left, right) => left.effectiveDate.localeCompare(right.effectiveDate))

/**
 * 打开编辑框时的初值：以最新安排的一版为准（可能还没生效）。
 * 已有待生效版本时带上它的生效日，直接保存就是改那一版；否则默认最早可选日期。
 * 全公司默认五项都要有值：以前存的版本没有「严重迟到」，用现在实际生效的值补上。
 */
export function getTimingRuleDraft(
  scope: AttendanceTimingRuleScopeDto | undefined,
  earliestEffectiveDate: string,
): { effectiveDate: string; values: AttendanceTimingRuleValues } {
  const latest = scope ? getLastScheduled(scope) : undefined
  const source = latest ?? scope?.overrides
  return {
    effectiveDate: latest?.effectiveDate ?? earliestEffectiveDate,
    values: Object.fromEntries(TIMING_RULE_FIELDS.map(({ key }) => [
      key,
      source?.[key] ?? (scope?.storeCode === '' ? scope.current[key] : null),
    ])) as unknown as AttendanceTimingRuleValues,
  }
}

/** 选定生效日之后还排着的改动：到那天会换成那一版，保存前要提醒。 */
export const getLaterScheduledDates = (scope: AttendanceTimingRuleScopeDto | undefined, effectiveDate: string) =>
  scope ? getScheduledVersions(scope).map((item) => item.effectiveDate).filter((date) => date > effectiveDate) : []

/** 现在或以后还有单独规则的分店才需要「恢复默认」；已安排好恢复的不再重复提示。 */
export function canRestoreTimingDefault(scope: AttendanceTimingRuleScopeDto) {
  const scheduled = getScheduledVersions(scope)
  return hasTimingOverride(getLastScheduled(scope) ?? scope.overrides) || scheduled.some(hasTimingOverride)
}
