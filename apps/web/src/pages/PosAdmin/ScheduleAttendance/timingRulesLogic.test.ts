import assert from 'node:assert/strict'

import type { AttendanceTimingRuleScopeDto, AttendanceTimingRuleValues, AttendanceTimingRuleVersionDto } from '../../../types/scheduleAttendance'
import { normalizeAttendanceTimingRules } from '../../../services/scheduleAttendanceService'
import { canRestoreTimingDefault, getLaterScheduledDates, getScheduledVersions, getTimingRuleDraft, TIMING_RULE_FIELDS } from './timingRulesLogic'
import zh from './scheduleAttendanceMessages.zh.json'
import en from './scheduleAttendanceMessages.en.json'

const none: AttendanceTimingRuleValues = { lateGraceMinutes: null, earlyLeaveGraceMinutes: null, earlyArrivalTagMinutes: null, lateLeaveTagMinutes: null, severeLateMinutes: null }
const version = (effectiveDate: string, state: AttendanceTimingRuleVersionDto['state'], values: Partial<AttendanceTimingRuleValues> = {}): AttendanceTimingRuleVersionDto => ({
  ruleGuid: effectiveDate, effectiveDate, state, createdAt: '2026-12-15T00:00:00Z', ...none, ...values,
})
const scope = (versions: AttendanceTimingRuleVersionDto[], overrides: Partial<AttendanceTimingRuleValues> = {}): AttendanceTimingRuleScopeDto => ({
  storeCode: '1013',
  current: { lateGraceMinutes: 5, earlyLeaveGraceMinutes: 5, earlyArrivalTagMinutes: 15, lateLeaveTagMinutes: 15, severeLateMinutes: 15 },
  overrides: { ...none, ...overrides },
  versions,
})

// ---------- 编辑初值 ----------
assert.deepEqual(getTimingRuleDraft(undefined, '2026-12-16'), { effectiveDate: '2026-12-16', values: none }, '新分店：五项都跟随默认')
const active = scope([version('2026-12-01', 'Current', { lateGraceMinutes: 10 })], { lateGraceMinutes: 10 })
assert.deepEqual(getTimingRuleDraft(active, '2026-12-16'), { effectiveDate: '2026-12-16', values: { ...none, lateGraceMinutes: 10 } }, '已生效：取当前值，从最早可选日改起')
const planned = scope([version('2027-01-05', 'Scheduled', { lateGraceMinutes: 0 }), version('2026-12-20', 'Scheduled', { lateGraceMinutes: 20 })])
assert.deepEqual(getTimingRuleDraft(planned, '2026-12-16'), { effectiveDate: '2027-01-05', values: { ...none, lateGraceMinutes: 0 } }, '有待生效：改最后那一版，0 分钟不能当成没设')
const company = { ...scope([version('2026-12-20', 'Scheduled', { lateGraceMinutes: 8, earlyLeaveGraceMinutes: 5, earlyArrivalTagMinutes: 15, lateLeaveTagMinutes: 15 })]), storeCode: '' }
assert.equal(getTimingRuleDraft(company, '2026-12-16').values.severeLateMinutes, 15, '全公司旧版本没有严重迟到：用生效中的值补上，不能留空存不了')
assert.equal(getTimingRuleDraft(company, '2026-12-16').values.lateGraceMinutes, 8)

// ---------- 待生效提醒 ----------
assert.deepEqual(getScheduledVersions(planned).map((item) => item.effectiveDate), ['2026-12-20', '2027-01-05'], '按生效日从早到晚')
assert.deepEqual(getLaterScheduledDates(planned, '2026-12-20'), ['2027-01-05'], '同一天会被替换，不算在后面')
assert.deepEqual(getLaterScheduledDates(undefined, '2026-12-20'), [])

// ---------- 恢复默认 ----------
assert.equal(canRestoreTimingDefault(active), true)
assert.equal(canRestoreTimingDefault(planned), true, '还没生效的覆盖也能恢复')
assert.equal(canRestoreTimingDefault(scope([version('2026-12-20', 'Scheduled')], { lateGraceMinutes: 10 })), false, '已安排恢复')
assert.equal(canRestoreTimingDefault(scope([version('2026-12-01', 'Current')])), false, '已经是默认')

// ---------- 接口归一化 ----------
const normalized = normalizeAttendanceTimingRules({
  canEdit: true,
  earliestEffectiveDate: '2026-12-16T00:00:00',
  company: { storeCode: '', current: active.current, overrides: active.current, versions: [] },
  stores: [{ storeCode: '1013', current: active.current, overrides: { lateGraceMinutes: 0 }, versions: [{ ruleGuid: 'r', effectiveDate: '2026-12-20T00:00:00', state: 'Scheduled' }] }],
})
assert.equal(normalized.earliestEffectiveDate, '2026-12-16', '日期统一成 YYYY-MM-DD')
assert.deepEqual(normalized.stores[0].overrides, { ...none, lateGraceMinutes: 0 }, '缺少的项归一成 null，0 保留')
assert.equal(normalized.stores[0].versions[0].effectiveDate, '2026-12-20')

// ---------- 文案 ----------
const zhText = zh.posAdmin.scheduleAttendance.timingRules
const enText = en.posAdmin.scheduleAttendance.timingRules
assert.deepEqual(Object.keys(zhText).sort(), Object.keys(enText).sort(), '中英文文案键必须一致')
for (const { key } of TIMING_RULE_FIELDS) assert.ok(zhText[key] && enText[key], `${key} 必须有中英文名称`)

console.log('timingRulesLogic.test: ok')
