import assert from 'node:assert/strict'

import type { MyobPayslipCompanyStatus, MyobPayslipRow, MyobPayslipSyncCompanyResult } from '../../../types/myobPayslip'

import { isoWeekNumber } from '../AttendancePayroll/payrollLogic'

import {
  PAYSLIP_DATE_BASES,
  PAYSLIP_DEFAULT_DATE_BASIS,
  PAYSLIP_DEFAULT_PRESETS,
  PAYSLIP_MAX_RANGE_DAYS,
  PAYSLIP_PRESETS,
  addDays,
  allCompaniesFailed,
  buildPayslipCompanyNotices,
  classifyPayslipError,
  firstFailureKind,
  formatHours,
  formatMoney,
  formatPaperDate,
  formatPaperMoney,
  formatPaperNumber,
  formatPayslipPeriod,
  formatPayslipWeeks,
  inclusiveDays,
  isSameEmailAddress,
  isUnassignedPlacement,
  isValidEmailAddress,
  latestPayslipDate,
  buildPayslipPdfFilename,
  canStepPayslipWeek,
  matchPayslipPreset,
  mergePayslipStoreOptions,
  paperLineCells,
  payslipRowKey,
  payslipPresetStep,
  payslipPresetWeek,
  payslipRangeWeek,
  payslipWeekSpan,
  resolvePayslipPreset,
  stepPayslipWeek,
  summarizePayslipSync,
  sydneyToday,
  validatePayslipRange,
} from './payslipLogic'

// ───────────────────────── 日期预设 ─────────────────────────

// 默认按上班日期筛上周；切到发薪日期默认本周。前端请求总是显式带区间，不依赖后端缺省的 90 天。
assert.equal(PAYSLIP_DEFAULT_DATE_BASIS, 'period')
assert.deepEqual([...PAYSLIP_DATE_BASES], ['period', 'payment'])
assert.deepEqual(PAYSLIP_DEFAULT_PRESETS, { period: 'previousWeek', payment: 'currentWeek' })

// 上周 / 本周 / 下周：周一到周日。2026-12-17 是周四；周一、周日当天都算在本周里。
for (const today of ['2026-12-14', '2026-12-17', '2026-12-20']) {
  assert.deepEqual(resolvePayslipPreset('previousWeek', today), { from: '2026-12-07', to: '2026-12-13' }, today)
  assert.deepEqual(resolvePayslipPreset('currentWeek', today), { from: '2026-12-14', to: '2026-12-20' }, today)
  assert.deepEqual(resolvePayslipPreset('nextWeek', today), { from: '2026-12-21', to: '2026-12-27' }, today)
  // 日期框必须能选到「下周」的终点。
  assert.equal(latestPayslipDate(today), resolvePayslipPreset('nextWeek', today).to)
}
// 跨年的一周
assert.deepEqual(resolvePayslipPreset('previousWeek', '2027-01-04'), { from: '2026-12-28', to: '2027-01-03' })
// 按钮上的周号：平时连续，跨年时上周是第 53 周、本周从第 1 周重新数
const presetWeeks = (today: string) => PAYSLIP_PRESETS.slice(0, 3).map((preset) => payslipPresetWeek(preset, today))
assert.deepEqual(presetWeeks('2026-12-17'), [50, 51, 52])
assert.deepEqual(presetWeeks('2027-01-04'), [53, 1, 2])
assert.equal(matchPayslipPreset('2026-12-07', '2026-12-13', '2026-12-17'), 'previousWeek')
assert.equal(matchPayslipPreset('2026-12-14', '2026-12-20', '2026-12-17'), 'currentWeek')

// 上一周 / 下一周：占 previousWeek / nextWeek 的位置，以当前显示的那一周为基准翻页
assert.deepEqual(PAYSLIP_PRESETS.map(payslipPresetStep), [-1, null, 1, null, null, null, null, null])
{
  const today = '2026-12-17'
  // 默认显示上周（第 50 周）：上一周是第 49 周、下一周是第 51 周
  const prev = stepPayslipWeek('2026-12-07', '2026-12-13', -1, today)
  const next = stepPayslipWeek('2026-12-07', '2026-12-13', 1, today)
  assert.deepEqual(prev, { from: '2026-11-30', to: '2026-12-06' })
  assert.deepEqual(next, { from: '2026-12-14', to: '2026-12-20' })
  assert.deepEqual([payslipRangeWeek(prev), payslipRangeWeek(next)], [49, 51])
  // 连着点上一周：一周一周往前翻，能翻过年
  let week = { from: '2026-12-07', to: '2026-12-13' }
  for (let i = 0; i < 50; i += 1) {
    week = stepPayslipWeek(week.from, week.to, -1, today)
  }
  assert.deepEqual(week, { from: '2025-12-22', to: '2025-12-28' })
  assert.equal(payslipRangeWeek(week), 52)
  // 不是整周（最近两周、财年、自定义的半周）时以本周为基准，也就是日历上的上周 / 下周
  for (const [from, to] of [['2026-12-03', '2026-12-17'], ['2026-07-01', '2026-12-17'], ['2026-12-08', '2026-12-14'], ['2026-12-07', '2026-12-20']]) {
    assert.deepEqual(stepPayslipWeek(from, to, -1, today), resolvePayslipPreset('previousWeek', today), `${from}~${to}`)
    assert.deepEqual(stepPayslipWeek(from, to, 1, today), resolvePayslipPreset('nextWeek', today), `${from}~${to}`)
  }
  // 区间不完整时也退回本周为基准，不会算出非法日期
  assert.deepEqual(stepPayslipWeek('', '', 1, today), resolvePayslipPreset('nextWeek', today))
  // 往后最多翻到下周：显示本周时还能点下一周，显示下周时下一周置灰
  assert.equal(canStepPayslipWeek(stepPayslipWeek('2026-12-14', '2026-12-20', 1, today), today), true)
  assert.equal(canStepPayslipWeek(stepPayslipWeek('2026-12-21', '2026-12-27', 1, today), today), false)
  // 往前没有下限
  assert.equal(canStepPayslipWeek(stepPayslipWeek('2026-12-21', '2026-12-27', -1, today), today), true)
}

// 最近一周：今天往前 7 天（含首尾 8 天），不是上周。
assert.deepEqual(resolvePayslipPreset('lastWeek', '2026-11-02'), { from: '2026-10-26', to: '2026-11-02' })
assert.deepEqual(resolvePayslipPreset('lastWeek', '2026-10-29'), { from: '2026-10-22', to: '2026-10-29' })
assert.deepEqual(resolvePayslipPreset('last3Months', '2026-10-29'), { from: '2026-07-31', to: '2026-10-29' })
assert.deepEqual(resolvePayslipPreset('last2Weeks', '2026-10-29'), { from: '2026-10-15', to: '2026-10-29' })

// 澳洲财年：7 月 1 日起。10 月属于「2026-07-01 起」的本财年，上财年是 2025-07-01 ~ 2026-06-30。
assert.deepEqual(resolvePayslipPreset('thisFinancialYear', '2026-10-29'), { from: '2026-07-01', to: '2026-10-29' })
assert.deepEqual(resolvePayslipPreset('lastFinancialYear', '2026-10-29'), { from: '2025-07-01', to: '2026-06-30' })
// 6 月仍属于上一个 7 月开始的财年；7 月 1 日当天切换。
assert.deepEqual(resolvePayslipPreset('thisFinancialYear', '2026-06-30'), { from: '2025-07-01', to: '2026-06-30' })
assert.deepEqual(resolvePayslipPreset('lastFinancialYear', '2026-06-30'), { from: '2024-07-01', to: '2025-06-30' })
assert.deepEqual(resolvePayslipPreset('thisFinancialYear', '2026-07-01'), { from: '2026-07-01', to: '2026-07-01' })
assert.deepEqual(resolvePayslipPreset('lastFinancialYear', '2026-07-01'), { from: '2025-07-01', to: '2026-06-30' })

// 所有预设都不超过后端单次区间上限。
for (const today of ['2026-01-01', '2026-06-30', '2026-07-01', '2026-10-29', '2026-12-31']) {
  for (const preset of PAYSLIP_PRESETS) {
    const range = resolvePayslipPreset(preset, today)
    assert.equal(validatePayslipRange(range.from, range.to), 'ok', `${preset} @ ${today}`)
  }
}

// 预设高亮：恰好等于预设才高亮，自定义区间不高亮。
assert.equal(matchPayslipPreset('2026-07-31', '2026-10-29', '2026-10-29'), 'last3Months')
assert.equal(matchPayslipPreset('2026-10-26', '2026-11-02', '2026-11-02'), 'lastWeek')
// 一周与两周不会互相误高亮。
assert.equal(matchPayslipPreset('2026-10-19', '2026-11-02', '2026-11-02'), 'last2Weeks')
assert.equal(matchPayslipPreset('2026-07-30', '2026-10-29', '2026-10-29'), null)

// 日期运算跨月 / 闰年。
assert.equal(addDays('2026-03-01', -1), '2026-02-28')
assert.equal(addDays('2028-03-01', -1), '2028-02-29')
assert.equal(inclusiveDays('2026-10-29', '2026-10-29'), 1)
assert.equal(inclusiveDays('2024-10-29', '2026-10-29'), 731)

// 悉尼「今天」：UTC 20:00 已经是悉尼次日（夏令时 UTC+11）。
assert.equal(sydneyToday(new Date('2026-10-28T20:00:00Z')), '2026-10-29')
assert.equal(sydneyToday(new Date('2026-06-30T13:00:00Z')), '2026-06-30') // 冬令时 UTC+10：23:00
assert.equal(sydneyToday(new Date('2026-06-30T14:00:00Z')), '2026-07-01')

// 区间校验：与后端一致（含首尾 731 天上限）。
assert.equal(PAYSLIP_MAX_RANGE_DAYS, 731)
assert.equal(validatePayslipRange('2024-10-29', '2026-10-29'), 'ok')
assert.equal(validatePayslipRange('2024-10-28', '2026-10-29'), 'tooLong')
assert.equal(validatePayslipRange('2026-10-30', '2026-10-29'), 'reversed')
assert.equal(validatePayslipRange('', '2026-10-29'), 'incomplete')
assert.equal(validatePayslipRange('2026-10-01', '10/29/2026'), 'incomplete')

// ───────────────────────── 格式化 ─────────────────────────

assert.equal(formatMoney(1812.4), '$ 1,812.40')
assert.equal(formatMoney(-246), '−$ 246.00')
assert.equal(formatMoney(0), '$ 0.00')
assert.equal(formatMoney(58240.5), '$ 58,240.50')
// 缺失显示 —，不是 0：「没有」和「零」不能混。
assert.equal(formatMoney(null), '—')
assert.equal(formatMoney(undefined), '—')
assert.equal(formatMoney(Number.NaN), '—')
assert.equal(formatHours(56.5), '56.50')
assert.equal(formatHours(null), '—')

assert.equal(formatPayslipPeriod('2026-10-06', '2026-10-19'), '10-06 ~ 10-19')
assert.equal(formatPayslipPeriod('2025-12-29', '2026-01-11'), '2025-12-29 ~ 2026-01-11') // 跨年显示完整日期
assert.equal(formatPayslipPeriod(null, null), '—')
assert.equal(formatPayslipPeriod('2026-10-06', null), '2026-10-06 ~ —')

// 年周：按工资周期（上班日期）算 ISO 周，周一为第一天。
assert.deepEqual(payslipWeekSpan('2026-12-07', '2026-12-13'), { year: 2026, week: 50, endYear: 2026, endWeek: 50 })
assert.deepEqual(payslipWeekSpan('2026-11-30', '2026-12-06'), { year: 2026, week: 49, endYear: 2026, endWeek: 49 })
// 跨年周：年份跟着周四走，整周都是 2026 年第 53 周，下一周才是 2027 年第 1 周。
assert.deepEqual(payslipWeekSpan('2026-12-28', '2027-01-03'), { year: 2026, week: 53, endYear: 2026, endWeek: 53 })
assert.deepEqual(payslipWeekSpan('2025-12-29', '2026-01-04'), { year: 2026, week: 1, endYear: 2026, endWeek: 1 })
assert.deepEqual(payslipWeekSpan('2026-12-28', '2027-01-10'), { year: 2026, week: 53, endYear: 2027, endWeek: 1 })
// 只有一端有日期时按那一端算；都没有返回 null。
assert.deepEqual(payslipWeekSpan('2026-12-07', null), { year: 2026, week: 50, endYear: 2026, endWeek: 50 })
assert.deepEqual(payslipWeekSpan(null, '2026-12-13'), { year: 2026, week: 50, endYear: 2026, endWeek: 50 })
assert.equal(payslipWeekSpan(null, null), null)
// 周号必须与「工时与工资」页签同一口径：逐日对照三年（含 53 周的 2026 年）。
for (let date = '2025-01-01'; date <= '2027-12-31'; date = addDays(date, 1)) {
  assert.equal(payslipWeekSpan(date, date)?.week, isoWeekNumber(date), date)
}

// 文案：单周 / 同年多周 / 跨年各选一个键。
const weekKey = (start: string | null, end: string | null) => formatPayslipWeeks((key) => key, start, end)
assert.equal(weekKey('2026-12-07', '2026-12-13'), 'payslips.weeks.single')
assert.equal(weekKey('2026-11-30', '2026-12-13'), 'payslips.weeks.range')
assert.equal(weekKey('2026-12-28', '2027-01-03'), 'payslips.weeks.single')
assert.equal(weekKey('2026-12-28', '2027-01-10'), 'payslips.weeks.acrossYears')
assert.equal(weekKey(null, null), '')

// ───────────────────────── 行与归类 ─────────────────────────

function row(overrides: Partial<MyobPayslipRow> = {}): MyobPayslipRow {
  return {
    connectionGuid: 'c1',
    companyName: 'Investment',
    employeeUid: 'e1',
    employeeName: 'Jane',
    displayId: 'E1',
    userGuid: 'u1',
    paymentDate: '2026-10-23',
    periodStart: '2026-10-06',
    periodEnd: '2026-10-19',
    payFrequency: 'Fortnightly',
    grossPay: 1000,
    taxTotal: -200,
    netPay: 800,
    placement: 'Attendance',
    stores: [{ storeCode: '1002', storeLabel: '1002 Wallsend' }],
    ...overrides,
  }
}

// 同一员工同一支付日的两张不同周期的单必须有不同的键。
assert.notEqual(payslipRowKey(row()), payslipRowKey(row({ periodStart: '2026-09-29' })))
assert.notEqual(payslipRowKey(row()), payslipRowKey(row({ connectionGuid: 'c2' })))
assert.equal(isUnassignedPlacement('Unbound'), true)
assert.equal(isUnassignedPlacement('Unknown'), true)
assert.equal(isUnassignedPlacement('Attendance'), false)
assert.equal(isUnassignedPlacement('Inferred'), false)

// ───────────────────────── 错误归类 ─────────────────────────

assert.equal(classifyPayslipError('MYOB_NEEDS_REAUTHORIZATION', 'x'), 'reauth')
assert.equal(classifyPayslipError('MYOB_API_CALL_FAILED', 'MYOB 工资单报表接口返回 401'), 'reauth')
assert.equal(classifyPayslipError('MYOB_API_CALL_FAILED', 'MYOB 工资单报表接口返回 403'), 'forbidden')
assert.equal(classifyPayslipError('MYOB_API_CALL_FAILED', 'MYOB 工资单报表接口返回 503'), 'unavailable')
assert.equal(classifyPayslipError('MYOB_API_CALL_FAILED', 'MYOB 工资单报表接口返回 429'), 'unavailable')
assert.equal(classifyPayslipError('MYOB_API_CALL_FAILED', '无法连接 MYOB 服务'), 'unavailable')
assert.equal(classifyPayslipError('MYOB_API_CALL_FAILED', '连接 MYOB 服务超时'), 'unavailable')
assert.equal(classifyPayslipError('MYOB_API_CALL_FAILED', 'MYOB 工资单报表接口返回 404'), 'other')
assert.equal(classifyPayslipError(null, null), 'other')
// 本地还没有这家公司的数据（首次同步没完成）：单独一类，不当作 MYOB 出错（即使消息里碰巧有状态码）。
assert.equal(classifyPayslipError('MYOB_PAYSLIP_SYNC_PENDING', null), 'syncPending')
assert.equal(classifyPayslipError('MYOB_PAYSLIP_SYNC_PENDING', '返回 503'), 'syncPending')

function status(overrides: Partial<MyobPayslipCompanyStatus>): MyobPayslipCompanyStatus {
  return {
    connectionGuid: 'c',
    connectionName: 'C',
    ok: true,
    count: 1,
    errorCode: null,
    errorMessage: null,
    lastSyncedAt: '2026-11-17T02:00:00.0000000Z',
    syncing: false,
    historyIncomplete: false,
    syncError: null,
    ...overrides,
  }
}
assert.equal(allCompaniesFailed([]), false) // 没有公司不算「全部失败」
assert.equal(allCompaniesFailed([status({}), status({ ok: false })]), false) // 一家成功就照常显示
assert.equal(allCompaniesFailed([status({ ok: false }), status({ ok: false })]), true)
assert.equal(
  firstFailureKind([status({}), status({ ok: false, errorCode: 'MYOB_API_CALL_FAILED', errorMessage: '返回 503' })]),
  'unavailable',
)
assert.equal(firstFailureKind([status({})]), 'other')
assert.equal(firstFailureKind([status({ ok: false, errorCode: 'MYOB_PAYSLIP_SYNC_PENDING' })]), 'syncPending')

// ───────────────────────── 同步状态提示 ─────────────────────────

// 一切正常的公司没有提示（不打扰）。
assert.deepEqual(buildPayslipCompanyNotices([status({}), status({ connectionGuid: 'c2' })]), [])

const pending = status({ connectionGuid: 'p', connectionName: 'Pending', ok: false, count: 0, errorCode: 'MYOB_PAYSLIP_SYNC_PENDING', lastSyncedAt: null })
// 本地没数据：正在同步 > 等待首次同步（带上次失败原因的归类）> 其它失败。
assert.deepEqual(
  buildPayslipCompanyNotices([{ ...pending, syncing: true }]).map((notice) => notice.kind),
  ['syncing'],
)
const waiting = buildPayslipCompanyNotices([{ ...pending, syncError: 'MYOB 工资单报表接口返回 401' }])
assert.deepEqual(waiting.map((notice) => [notice.kind, notice.errorKind]), [['pending', 'reauth']])
assert.deepEqual(buildPayslipCompanyNotices([pending]).map((notice) => [notice.kind, notice.errorKind]), [['pending', 'other']])
assert.deepEqual(
  buildPayslipCompanyNotices([status({ ok: false, errorCode: 'MYOB_API_CALL_FAILED', errorMessage: '返回 503' })]).map((notice) => [notice.kind, notice.errorKind]),
  [['failed', 'unavailable']],
)

// 有数据：同步失败（仍显示旧数据）> 历史没回填完 > 正在同步；每家最多一条。
const stale = buildPayslipCompanyNotices([status({ syncError: 'MYOB 工资单报表接口返回 503', historyIncomplete: true, syncing: true })])
assert.deepEqual(stale.map((notice) => [notice.kind, notice.errorKind, notice.lastSyncedAt]), [['staleAfterFailure', 'unavailable', '2026-11-17T02:00:00.0000000Z']])
assert.deepEqual(buildPayslipCompanyNotices([status({ historyIncomplete: true, syncing: true })]).map((notice) => notice.kind), ['historyIncomplete'])
assert.deepEqual(buildPayslipCompanyNotices([status({ syncing: true })]).map((notice) => notice.kind), ['syncing'])

// ───────────────────────── 手动同步结果汇总 ─────────────────────────

function synced(overrides: Partial<MyobPayslipSyncCompanyResult>): MyobPayslipSyncCompanyResult {
  return { connectionGuid: 'c', connectionName: 'C', status: 'Synced', errorCode: null, errorMessage: null, backfilled: false, inserted: 0, updated: 0, removed: 0, ...overrides }
}
// 任何一家失败 → failed（点名失败的公司）；其次有公司正在别处同步 → busy；全部在冷却内 → recent。
assert.deepEqual(summarizePayslipSync({ companies: [synced({ inserted: 3 }), synced({ connectionName: 'Aus', status: 'Failed' })] }), { kind: 'failed', names: ['Aus'] })
assert.deepEqual(summarizePayslipSync({ companies: [synced({ connectionName: 'Inv', status: 'Busy' }), synced({})] }), { kind: 'busy', names: ['Inv'] })
assert.deepEqual(summarizePayslipSync({ companies: [synced({ status: 'Skipped' }), synced({ status: 'Skipped' })] }), { kind: 'recent' })
assert.deepEqual(summarizePayslipSync({ companies: [] }), { kind: 'recent' })
// 成功的几家都没变化 → upToDate；否则累计新增 / 更新 / 撤销（Skipped 的不计）。
assert.deepEqual(summarizePayslipSync({ companies: [synced({}), synced({ status: 'Skipped', inserted: 9 })] }), { kind: 'upToDate' })
assert.deepEqual(
  summarizePayslipSync({ companies: [synced({ inserted: 130, backfilled: true }), synced({ updated: 2, removed: 1 }), synced({ status: 'Skipped', inserted: 9 })] }),
  { kind: 'done', inserted: 130, updated: 2, removed: 1 },
)

// ───────────────────────── 分店下拉 ─────────────────────────

const opts = mergePayslipStoreOptions(
  [],
  [
    row({ stores: [{ storeCode: '1010', storeLabel: '1010 Ten' }, { storeCode: '1002', storeLabel: '1002 Wallsend' }] }),
    row({ stores: [{ storeCode: '1003', storeLabel: '1003 Bankstown' }] }),
  ],
  null,
)
// 店号按数字序排列（1002 < 1003 < 1010）。
assert.deepEqual(opts.map((item) => item.value), ['1002', '1003', '1010'])
// 累积：筛选后行变少，下拉选项不缩水。
const kept = mergePayslipStoreOptions(opts, [row({ stores: [{ storeCode: '1002', storeLabel: '1002 Wallsend' }] })], null)
assert.deepEqual(kept.map((item) => item.value), ['1002', '1003', '1010'])
// 店长：只保留管辖分店（行里带出的别店标签不能当过滤项）。
assert.deepEqual(
  mergePayslipStoreOptions([], [row({ stores: [{ storeCode: '1002', storeLabel: '1002 Wallsend' }, { storeCode: '1005', storeLabel: '1005 Newcastle' }] })], ['1005']).map(
    (item) => item.value,
  ),
  ['1005'],
)
// 管辖分店为空数组 = 一个都不管，下拉为空（null 才表示不限分店）。
assert.deepEqual(mergePayslipStoreOptions([], [row()], []), [])

// ───────────────────────── MYOB 纸面格式 ─────────────────────────

// 日期 d/m/yyyy 不补零；带时间的 ISO 只取日期；取不到为空串。
assert.equal(formatPaperDate('2026-10-05'), '5/10/2026')
assert.equal(formatPaperDate('2026-10-29T00:00:00'), '29/10/2026')
assert.equal(formatPaperDate(null), '')
assert.equal(formatPaperDate('oops'), '')
// 金额：本期 / YTD 带 $，负数 -$138.00，时薪 4 位小数，缺失留空。
assert.equal(formatPaperMoney(11520), '$11,520.00')
assert.equal(formatPaperMoney(-138), '-$138.00')
assert.equal(formatPaperMoney(-2208), '-$2,208.00')
assert.equal(formatPaperMoney(24, 4), '$24.0000')
assert.equal(formatPaperMoney(0), '$0.00')
assert.equal(formatPaperMoney(null), '')
assert.equal(formatPaperNumber(1.15), '1.15')
assert.equal(formatPaperNumber(30), '30.00')
assert.equal(formatPaperNumber(undefined), '')
// 纸面行：Entitlement 的 YTD 是小时数（不带 $），其余带 $；金额缺失留空。
assert.deepEqual(paperLineCells({ description: 'Base Hourly', type: 'Wage', typeLabel: 'Wages', hours: 30, rate: 24, amount: 720, yearToDate: 11520 }), {
  description: 'Base Hourly',
  hours: '30.00',
  rate: '$24.00',
  amount: '$720.00',
  yearToDate: '$11,520.00',
  type: 'Wages',
})
assert.deepEqual(paperLineCells({ description: 'Annual Leave Accrual', type: 'Entitlement', typeLabel: 'Entitlement', hours: 1.15, rate: null, amount: null, yearToDate: 18.45 }), {
  description: 'Annual Leave Accrual',
  hours: '1.15',
  rate: '',
  amount: '',
  yearToDate: '18.45',
  type: 'Entitlement',
})
assert.equal(paperLineCells({ description: null, type: null, typeLabel: null, hours: null, rate: null, amount: null, yearToDate: null }).type, '')

// ───────────────────────── 下载 / 邮件 ─────────────────────────

assert.equal(buildPayslipPdfFilename('ALEX MORGAN', '2026-10-29'), 'Payslip_ALEX-MORGAN_2026-10-29.pdf')
assert.equal(buildPayslipPdfFilename('  ', '2026-10-29T00:00:00'), 'Payslip_Employee_2026-10-29.pdf')
assert.equal(buildPayslipPdfFilename('A/B:C', '2026-10-29'), 'Payslip_ABC_2026-10-29.pdf')
assert.equal(isValidEmailAddress('alex.morgan@example.com'), true)
assert.equal(isValidEmailAddress(' alex@example.com '), true)
for (const bad of ['', 'alex', 'alex@', '@example.com', 'a@b', 'a b@example.com', 'a@example.com, b@example.com', 'a@example.com;b@example.com']) {
  assert.equal(isValidEmailAddress(bad), false, `${bad} 不应通过`)
}
assert.equal(isSameEmailAddress('Alex@Example.com ', 'alex@example.com'), true)
assert.equal(isSameEmailAddress('a@example.com', 'b@example.com'), false)
assert.equal(isSameEmailAddress(null, ''), true)

console.log('payslipLogic tests passed')
