import { CheckOutlined, PaperClipOutlined } from '@ant-design/icons'
import { Avatar, Button, Empty, Popover, Space, Spin, Tag, message } from 'antd'
import dayjs from 'dayjs'
import { useEffect, useMemo, useState, type KeyboardEvent, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { reviewAttendanceApproval } from '../../../services/attendancePayrollService'
import type {
  AttendanceHoursAlertDto,
  AttendanceHoursDayDto,
  AttendanceHoursDayHeaderDto,
  AttendanceHoursEmployeeDto,
  AttendanceHoursResultDto,
  AttendanceOvertimeShiftDto,
} from '../../../types/attendancePayroll'
import { avatarColorOf, initialsOf } from '../AttendanceReview/reviewLogic'
import BirthdayRateReviewBanner from './BirthdayRateReviewBanner'
import { CellDetailContent } from './HoursCellPopover'
import { buildCellDetail } from './hoursCellDetailLogic'
import type { ManualEntryPreset } from './ManualEntryDrawer'
import { cellOvertimeBadges, toOvertimeShift } from './managerOvertimeLogic'
import { collectMissingPunches, manualEntryCellKind } from './manualEntryLogic'
import { EMPLOYMENT_TYPE_TAG_COLORS, MANAGER_TAG_COLOR, cellHoursText, employeeDisplayName, formatHours, isoWeekNumber, round2, showsAgeBadge, summarizeEmployeeHours, type BirthdayRateReview } from './payrollLogic'

interface HoursTabProps {
  data: AttendanceHoursResultDto | null
  loading: boolean
  weeks: 1 | 2
  includePending: boolean
  mergeStores: boolean
  canReview: boolean
  onMergeStoresChange: (value: boolean) => void
  onReload: () => void
  onOpenRates?: () => void
  /** 生日后时薪还没更新的待办（已按本期筛过：生日 ≤ 本期末）；没有查看时薪权限时不传。 */
  rateReviews?: readonly BirthdayRateReview[]
  /** 手动补录工时：没权限 / 本期已锁定时不传（页面上就没有任何补录入口）。 */
  manualEntry?: {
    onOpen: (preset?: ManualEntryPreset) => void
    onRevoke: (userGuid: string, date: string) => Promise<void>
    /** 撤销补录建的假（带薪病假 / 年假）；传的是请假记录的 leaveGuid。 */
    onRevokeLeave: (leaveGuid: string) => Promise<void>
  }
  /** 店长创建 / 修改 / 撤销加班：没有审核权限或本期已锁定时不传。 */
  overtime?: {
    onOpen: (shift: AttendanceOvertimeShiftDto, editingGuid?: string) => void
    onRevoke: (approvalGuid: string) => Promise<void>
  }
  /** 恢复按打卡计算：没有补录权限或本期已锁定时不传。 */
  onRestoreWorkTime?: (scheduleGuid: string) => Promise<void>
  /** 从工资表点某一天跳过来：滚动到该员工该日的格子并闪一下；nonce 变化才重新触发。 */
  flashCell?: { userGuid: string; date: string; nonce: number } | null
}

const TOTAL_KEYS = ['weekday', 'saturday', 'sunday', 'publicHoliday', 'leave', 'total'] as const

/** 另一店角标：店号短（≤5 位）直接用店号，否则取店名前两个词首字母；完整店名放 title。 */
function storeAbbreviation(name?: string, code?: string) {
  if (code && code.length <= 5) return code.toUpperCase()
  const words = (name ?? code ?? '').split(/\s+/).filter(Boolean)
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase()
  return (words[0] ?? '').slice(0, 2).toUpperCase()
}

export default function HoursTab(props: HoursTabProps) {
  const { data, loading, weeks, mergeStores, canReview } = props
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [dismissed, setDismissed] = useState<string[]>([])
  const [acting, setActing] = useState<string>()
  const manualEntry = props.manualEntry
  const today = dayjs().format('YYYY-MM-DD')
  const flashCell = props.flashCell
  const [flashing, setFlashing] = useState<string | null>(null)
  // 从工资表跳来：等表格渲染出来后滚到那一格并闪 2 秒
  useEffect(() => {
    if (!flashCell || !data) return undefined
    const key = `${flashCell.userGuid}|${flashCell.date}`
    const frame = window.requestAnimationFrame(() => {
      document.querySelector(`[data-cell="${CSS.escape(key)}"]`)?.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' })
      setFlashing(key)
    })
    const timer = window.setTimeout(() => setFlashing(null), 2200)
    return () => {
      window.cancelAnimationFrame(frame)
      window.clearTimeout(timer)
    }
    // data 变化（重载）不应再次闪烁：只跟 nonce
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flashCell?.nonce, Boolean(data)])

  const employees = data?.employees ?? []
  const days = data?.days ?? []
  const totalsByEmployee = useMemo(
    () => new Map(employees.map((employee) => [employee.userGuid, summarizeEmployeeHours(employee)])),
    [employees],
  )
  const grand = useMemo(() => {
    const sums = { weekday: 0, saturday: 0, sunday: 0, publicHoliday: 0, leave: 0, total: 0, sick: 0, annual: 0, cashOut: 0, publicHolidayPay: 0 }
    for (const totals of totalsByEmployee.values()) {
      for (const key of Object.keys(sums) as (keyof typeof sums)[]) sums[key] += totals[key]
    }
    return Object.fromEntries(Object.entries(sums).map(([key, value]) => [key, round2(value)])) as typeof sums
  }, [totalsByEmployee])
  /** 每天合计只算计薪工时（与设计一致）；带薪假在右侧「带薪假」列单独合计。 */
  const dayTotals = useMemo(() => days.map((_, index) => round2(employees.reduce(
    (sum, employee) => sum + (employee.days[index]?.paidHours ?? 0),
    0,
  ))), [days, employees])
  const missingPunches = useMemo(() => collectMissingPunches(employees), [employees])
  const publicHolidayPending = useMemo(
    () => employees.reduce((count, employee) => count + employee.days.filter((day) => day.publicHolidayPay?.state === 'Pending').length, 0),
    [employees],
  )
  // 待确认的缺勤（整班未打卡）条数：一天按一条算，和待处理卡片的说明对应
  const noShowPending = useMemo(
    () => employees.reduce((count, employee) => count + employee.days.filter((day) => day.pending.includes('NoShow')).length, 0),
    [employees],
  )

  const weekGroups = useMemo(() => {
    const groups: { label: string; days: AttendanceHoursDayHeaderDto[] }[] = []
    for (let index = 0; index < days.length; index += 7) {
      const slice = days.slice(index, index + 7)
      if (!slice.length) continue
      groups.push({
        label: t('attendancePayroll.hours.weekGroup', {
          week: isoWeekNumber(slice[0].date),
          from: dayjs(slice[0].date).format('MM-DD'),
          to: dayjs(slice[slice.length - 1].date).format('MM-DD'),
        }),
        days: slice,
      })
    }
    return groups
  }, [days, t])

  // 员工资料没填类型时不显示类型标签
  const typeLabel = (employee: AttendanceHoursEmployeeDto) => (employee.employmentType ? t(`attendancePayroll.employmentType.${employee.employmentType}`) : null)

  const confirmHolidayPay = async (alert: AttendanceHoursAlertDto, approve: boolean) => {
    if (!alert.approvalGuid) return
    setActing(alert.approvalGuid)
    try {
      await reviewAttendanceApproval(alert.approvalGuid, approve ? 'approve' : 'reject', approve
        ? { approvedPaidHours: alert.hours ?? undefined }
        // 「不适用」= 拒绝该待处理，备注写明原因
        : { reviewRemark: t('attendancePayroll.alerts.notApplicableRemark') })
      message.success(t('attendancePayroll.alerts.holidayDone'))
      props.onReload()
    } catch (error) {
      message.error(error instanceof Error ? error.message : t('attendancePayroll.messages.actionFailed'))
    } finally {
      setActing(undefined)
    }
  }

  const alertKey = (alert: AttendanceHoursAlertDto) => `${alert.type}|${alert.userGuid ?? ''}|${alert.date ?? ''}`
  const visibleAlerts = (data?.alerts ?? []).filter((alert) => !dismissed.includes(alertKey(alert)))
  const dismiss = (alert: AttendanceHoursAlertDto) => setDismissed((current) => [...current, alertKey(alert)])
  // 生日提醒是否要核对时薪：后端新字段 rateReview（含刚满 21 岁）；旧后端没有时退回 isMinor
  const needsRateReview = (alert: AttendanceHoursAlertDto) => alert.rateReview ?? alert.isMinor ?? false
  // 待办条：本期内已有一条还没关掉的生日提醒（它自带「打开时薪表」）的人不再重复出一条；
  // 提醒被点「知道了」之后待办仍在，直到时薪改好 —— 这正是待办要保证的事。
  const alertedBirthdayUsers = new Set(
    visibleAlerts.filter((alert) => alert.type === 'Birthday' && needsRateReview(alert)).map((alert) => alert.userGuid),
  )
  const pendingRateReviews = (props.rateReviews ?? []).filter((review) => !alertedBirthdayUsers.has(review.userGuid))

  const renderAlert = (alert: AttendanceHoursAlertDto) => {
    const key = alertKey(alert)
    if (alert.type === 'MultiStore') {
      const people = new Set((alert.otherStoreItems ?? []).map((item) => item.userGuid)).size
      const detail = (alert.otherStoreItems ?? [])
        .map((item) => t('attendancePayroll.alerts.multiStoreItem', {
          name: item.userName,
          date: dayjs(item.date).format('MM-DD'),
          store: item.storeName ?? item.storeCode,
          hours: formatHours(item.hours),
        }))
        .join(t('attendancePayroll.listSeparator'))
      return (
        <div key={key} className="atp-alert atp-alert-store">
          <div className="atp-alert-text">
            <strong>{t('attendancePayroll.alerts.multiStoreTitle', { count: people })}</strong>
            {detail}{t('attendancePayroll.alerts.multiStoreTail')}
          </div>
          <Space>
            <Button size="small" onClick={() => dismiss(alert)}>{t('attendancePayroll.alerts.keepSeparate')}</Button>
            <Button size="small" type="primary" onClick={() => props.onMergeStoresChange(true)}>{t('attendancePayroll.alerts.merge')}</Button>
          </Space>
        </div>
      )
    }
    if (alert.type === 'PublicHolidayPay') {
      return (
        <div key={key} className="atp-alert atp-alert-holiday">
          <div className="atp-alert-text">
            <strong>{t('attendancePayroll.alerts.holidayTitle', { date: dayjs(alert.date).format('MM-DD'), name: alert.holidayName ?? '' })}</strong>
            {t('attendancePayroll.alerts.holidayBody', {
              name: alert.userName,
              type: alert.employmentType ? t(`attendancePayroll.employmentType.${alert.employmentType}`) : '',
              weeks: alert.lookbackWeeks,
              count: alert.ordinaryCount,
              weekday: t(`attendancePayroll.weekdayShort.${dayjs(alert.date).day()}`),
              min: alert.minCount,
              hours: formatHours(alert.hours),
            })}
          </div>
          {canReview && alert.approvalGuid ? (
            <Space>
              <Button size="small" loading={acting === alert.approvalGuid} onClick={() => void confirmHolidayPay(alert, false)}>
                {t('attendancePayroll.alerts.notApplicable')}
              </Button>
              <Button size="small" type="primary" loading={acting === alert.approvalGuid} onClick={() => void confirmHolidayPay(alert, true)}>
                {t('attendancePayroll.alerts.confirmHoliday', { hours: formatHours(alert.hours) })}
              </Button>
            </Space>
          ) : null}
        </div>
      )
    }
    return (
      <div key={key} className="atp-alert atp-alert-birthday">
        <div className="atp-alert-text">
          <strong>
            {t('attendancePayroll.alerts.birthdayTitle', { name: alert.userName, date: dayjs(alert.date).format('MM-DD'), age: alert.ageYears })}
            {alert.isMinor
              ? t('attendancePayroll.alerts.minorSuffix')
              : needsRateReview(alert) ? t('attendancePayroll.alerts.rateReviewSuffix', { age: alert.ageYears }) : ''}
          </strong>
          {needsRateReview(alert) ? t('attendancePayroll.alerts.birthdayMinorBody') : ''}
        </div>
        <Space>
          <Button size="small" onClick={() => dismiss(alert)}>{t('attendancePayroll.alerts.gotIt')}</Button>
          {props.onOpenRates && needsRateReview(alert) ? (
            <Button size="small" type="primary" onClick={props.onOpenRates}>{t('attendancePayroll.alerts.openRates')}</Button>
          ) : null}
        </Space>
      </div>
    )
  }

  /** 单元格：数字 + 角标；休息、不能上班、待审用不同底色。 */
  const renderCell = (employee: AttendanceHoursEmployeeDto, day: AttendanceHoursDayDto, header: AttendanceHoursDayHeaderDto, weekStart: boolean) => {
    // 带薪公假待确认单独用「公 待确认」角标，不再叠「待审」
    const pending = day.pending.some((type) => type !== 'PublicHolidayPay')
    const holidayPay = day.publicHolidayPay
    // 工时为 0 / 没数据都不显示数字（落到下面的「休 / 不能上班」），不再出现一片 0
    let value: string | null = cellHoursText(day.paidHours)
    if (value === null && day.leave && day.leave.type !== 'AnnualCashOut') value = cellHoursText(day.leave.hours)
    if (value === null && holidayPay?.state === 'Confirmed') value = cellHoursText(holidayPay.hours)
    if (value === null && holidayPay?.state === 'Pending') value = '?'
    const classes = ['atp-cell']
    if (pending || holidayPay?.state === 'Pending') classes.push('atp-cell-pending')
    else if (day.leave?.type === 'PaidSick') classes.push('atp-cell-sick')
    else if (day.leave?.type === 'PaidAnnual') classes.push('atp-cell-annual')
    else if (value === null && day.isUnavailable) classes.push('atp-cell-unavailable')
    else if (value === null) classes.push('atp-cell-rest')
    if (header.isPublicHoliday && value === null) classes.push('atp-cell-holiday')
    // 手动补录：未打卡班 = 琥珀色「未打卡 ＋」；没排班也没打卡 = 休息格悬停出现「＋ 补录」
    const entryKind = manualEntry ? manualEntryCellKind(day, { enabled: true, today }) : 'none'
    const openEntry = () => manualEntry?.onOpen({ userGuid: employee.userGuid, dates: [day.date] })
    if (entryKind === 'missing') classes.push('atp-cell-missing')
    if (entryKind === 'addable') classes.push('atp-cell-addable')
    if (day.manualEntry || day.leave?.manualEntry) classes.push('atp-cell-manual')

    const badges: ReactElement[] = []
    if (header.isPublicHoliday && (day.paidHours ?? 0) > 0) badges.push(<span key="ph" className="atp-badge atp-badge-holiday">{t('attendancePayroll.badges.publicHoliday')}</span>)
    if (holidayPay?.state === 'Confirmed') {
      badges.push(<span key="php" className="atp-badge atp-badge-holiday">{t('attendancePayroll.badges.publicHoliday')} <CheckOutlined /></span>)
    }
    if (holidayPay?.state === 'Pending') badges.push(<span key="phq" className="atp-badge atp-badge-pending">{t('attendancePayroll.badges.holidayPending')}</span>)
    if (day.leave?.type === 'PaidSick') {
      badges.push(<span key="sick" className="atp-badge atp-badge-sick">{t('attendancePayroll.badges.sick')}{day.leave.hasCertificate ? <PaperClipOutlined /> : null}</span>)
      // 补录的病假可以没有医嘱：格子上直接标出来，方便事后核对
      if (day.leave.manualEntry && !day.leave.hasCertificate) {
        badges.push(<span key="nocert" className="atp-badge atp-badge-pending">{t('attendancePayroll.manualLeave.noCertificateBadge')}</span>)
      }
    }
    if (day.leave?.type === 'PaidAnnual') badges.push(<span key="annual" className="atp-badge atp-badge-annual">{t('attendancePayroll.badges.annual')}</span>)
    if (day.leave?.type === 'AnnualCashOut') {
      badges.push(<span key="cash" className="atp-badge atp-badge-cashout">{t('attendancePayroll.badges.cashOut')} {formatHours(day.leave.hours)}</span>)
    }
    for (const other of day.otherStores) {
      badges.push(<span key={`o-${other.storeCode}`} className="atp-badge atp-badge-store" title={other.storeName ?? other.storeCode}>{storeAbbreviation(other.storeName, other.storeCode)} {formatHours(other.hours)}</span>)
    }
    if (day.isBirthday) badges.push(<span key="bday" className="atp-badge atp-badge-birthday" role="img" aria-label={t('attendancePayroll.legend.birthday')}>🎂</span>)
    if (pending) badges.push(<span key="pend" className="atp-badge atp-badge-pending">{t('attendancePayroll.badges.pending')}</span>)
    const overtimeBadges = cellOvertimeBadges(day)
    if (overtimeBadges.overtime > 0) {
      badges.push(<span key="ot" className="atp-badge atp-badge-overtime">{t('attendancePayroll.badges.overtime', { minutes: overtimeBadges.overtime })}</span>)
    }
    if (overtimeBadges.outside > 0) {
      badges.push(<span key="outside" className="atp-badge atp-badge-outside">{t('attendancePayroll.badges.outside', { minutes: overtimeBadges.outside })}</span>)
    }
    // 已确认的缺勤直接显示「缺勤」文字，不再叠一个 ✓；加班有自己的「加班 N」标，也不叠
    if (!pending && day.approvedMarks.some((type) => type !== 'NoShow' && !(type === 'Overtime' && overtimeBadges.overtime > 0))) badges.push(<span key="ok" className="atp-badge atp-badge-ok"><CheckOutlined /></span>)
    // 「补」角标：补录的打卡（撤销 = 按员工 + 日期）或补录的假（撤销 = 按请假记录）；
    // 原因 / 补录人 / 时间与撤销按钮都在单元格气泡里（鼠标放在格子上就能看到）
    const manualLeaveGuid = day.leave?.manualEntry ? day.leave.leaveGuid : undefined
    const manualTrace = day.manualEntry ?? day.leave?.manualEntry
    if (manualTrace) {
      badges.push(<span key="manual" className="atp-badge atp-badge-manual">{t('attendancePayroll.manualEntry.badge')}</span>)
    }

    const restText = day.noShowConfirmed
      ? t('attendancePayroll.hours.noShow')
      // 打过卡、店长选了「这段不计工时」：没有数字，但不能写成「休」
      : day.shifts?.some((shift) => shift.workTime?.isSegmentExcluded) ? t('attendancePayroll.workTime.excludedShort')
      : day.isUnavailable ? t('attendancePayroll.hours.unavailable') : t('attendancePayroll.hours.rest')
    if (day.noShowConfirmed && value === null) classes.push('atp-cell-noshow')
    const flashKey = `${employee.userGuid}|${day.date}`
    const cellNode = (
      <div
        data-cell={flashKey}
        className={[...classes, flashing === flashKey ? 'atp-cell-flash' : ''].filter(Boolean).join(' ')}
        {...(entryKind !== 'none'
          ? {
            role: 'button',
            tabIndex: 0,
            onClick: openEntry,
            onKeyDown: (event: KeyboardEvent) => { if (event.key === 'Enter') openEntry() },
          }
          : {})}
      >
        {entryKind === 'missing' ? (
          <span className="atp-cell-missing-text">
            {t('attendancePayroll.manualEntry.cellMissing')}
            {day.scheduleStart && day.scheduleEnd ? <small>{t('attendancePayroll.manualEntry.cellScheduled', { start: day.scheduleStart, end: day.scheduleEnd })}</small> : null}
          </span>
        ) : value !== null ? <span className="atp-cell-value">{value}</span> : <span className="atp-cell-rest-text">{restText}</span>}
        {entryKind === 'addable' ? <span className="atp-cell-add-text">{t('attendancePayroll.manualEntry.cellAdd')}</span> : null}
        {badges.length ? <span className="atp-cell-badges">{badges}</span> : null}
      </div>
    )
    const overtimeShiftAt = (index: number) => {
      const shift = day.shifts?.[index]
      return shift ? toOvertimeShift(shift, { storeCode: data?.storeCode ?? '', userGuid: employee.userGuid, userName: employee.userName, workDate: day.date }) : null
    }
    const openOvertime = (index: number, editingGuid?: string) => {
      const shift = overtimeShiftAt(index)
      if (shift) props.overtime?.onOpen(shift, editingGuid)
    }
    // 悬停气泡：该格对应的打卡记录（排班 / 班段 / 来源 / 偏差 / 用餐扣除）与补录留痕；休息格没有内容就不弹
    const showPopover = buildCellDetail(day).hasContent
    return (
      <td key={day.date} className={[weekStart ? 'atp-week-divider' : '', header.isPublicHoliday ? 'atp-col-holiday' : ''].join(' ')}>
        {showPopover ? (
          <Popover
            trigger="hover"
            placement="bottom"
            mouseEnterDelay={0.35}
            destroyOnHidden
            classNames={{ root: 'atp-cell-pop' }}
            content={(
              <CellDetailContent
                employeeName={employeeDisplayName(employee.userName, employee.nickname)}
                day={day}
                trace={manualTrace}
                overtime={props.overtime ? {
                  onCreate: (index) => openOvertime(index),
                  onEdit: openOvertime,
                  onRevoke: props.overtime.onRevoke,
                } : undefined}
                onRestore={props.onRestoreWorkTime}
                noCertificate={Boolean(manualLeaveGuid && day.leave?.type === 'PaidSick' && !day.leave.hasCertificate)}
                onAddHours={entryKind === 'missing' ? openEntry : undefined}
                onRevoke={manualEntry && manualTrace
                  ? () => (manualLeaveGuid ? manualEntry.onRevokeLeave(manualLeaveGuid) : manualEntry.onRevoke(employee.userGuid, day.date))
                  : undefined}
                revokeConfirmTitle={manualLeaveGuid ? t('attendancePayroll.manualLeave.revokeConfirm') : t('attendancePayroll.manualEntry.revokeConfirm')}
              />
            )}
          >
            {cellNode}
          </Popover>
        ) : cellNode}
      </td>
    )
  }

  // 工时统计只列「本期有工时」的人：一个工时都没有的人不在表里，要从这里选人补录
  const addEmployeeButton = manualEntry ? (
    <div className="atp-me-add-row">
      <Button type="dashed" onClick={() => manualEntry.onOpen()}>
        {t('attendancePayroll.manualEntry.addEmployee')}
      </Button>
    </div>
  ) : null

  if (!data && loading) return <div className="atp-loading"><Spin /></div>
  if (!data) return <Empty description={t('attendancePayroll.empty')} />

  const minorLabel = (employee: AttendanceHoursEmployeeDto) => (
    showsAgeBadge(employee.ageYears)
      ? <Tag color="gold" className="atp-tag">{t('attendancePayroll.ageYears', { age: employee.ageYears })}</Tag>
      : null
  )

  return (
    <Spin spinning={loading}>
      <div className="atp-stack">
        {visibleAlerts.map(renderAlert)}
        <BirthdayRateReviewBanner reviews={pendingRateReviews} onOpenRates={props.onOpenRates} />
        {manualEntry && missingPunches.length > 0 ? (
          <div className="atp-alert atp-alert-missing">
            <div className="atp-alert-text">
              <strong>{t('attendancePayroll.manualEntry.bannerTitle', { count: missingPunches.length })}</strong>
              {t('attendancePayroll.manualEntry.bannerNote')}
              {missingPunches.map((item) => (
                <Button
                  key={`${item.userGuid}|${item.date}`}
                  size="small"
                  className="atp-me-banner-chip"
                  onClick={() => manualEntry.onOpen({ userGuid: item.userGuid, dates: [item.date] })}
                >
                  {t('attendancePayroll.manualEntry.bannerItem', { name: item.userName, date: dayjs(item.date).format('MM-DD') })}
                </Button>
              ))}
            </div>
            <Button size="small" type="primary" onClick={() => manualEntry.onOpen({ userGuid: missingPunches[0].userGuid, dates: [missingPunches[0].date] })}>
              {t('attendancePayroll.manualEntry.bannerGo')}
            </Button>
          </div>
        ) : null}
        {mergeStores ? (
          <div className="atp-alert atp-alert-store">
            <div className="atp-alert-text">{t('attendancePayroll.alerts.merged')}</div>
            <Button size="small" onClick={() => props.onMergeStoresChange(false)}>{t('attendancePayroll.alerts.unmerge')}</Button>
          </div>
        ) : null}

        <div className="atp-stats">
          <div className="atp-stat">
            <span className="atp-stat-label">{t('attendancePayroll.hours.statPaid')}</span>
            <strong className="atp-stat-value">{formatHours(round2(grand.total - grand.leave), '0')} h</strong>
            <span className="atp-stat-sub">
              {t('attendancePayroll.hours.statPaidSub', { people: employees.length, weeks })}
              {mergeStores ? t('attendancePayroll.hours.withOtherStores') : t('attendancePayroll.hours.withoutOtherStores')}
            </span>
          </div>
          <div className="atp-stat">
            <span className="atp-stat-label">{t('attendancePayroll.hours.statTiers')}</span>
            <strong className="atp-stat-value atp-stat-value-small">
              {t('attendancePayroll.hours.tiersLine', {
                weekday: formatHours(grand.weekday, '0'),
                saturday: formatHours(grand.saturday, '0'),
                sunday: formatHours(grand.sunday, '0'),
                publicHoliday: formatHours(grand.publicHoliday, '0'),
              })}
            </strong>
            <span className="atp-stat-sub">{t('attendancePayroll.hours.tiersSub')}</span>
          </div>
          <div className="atp-stat">
            <span className="atp-stat-label">{t('attendancePayroll.hours.statLeave')}</span>
            <strong className="atp-stat-value">{formatHours(grand.leave, '0')} h</strong>
            <span className="atp-stat-sub">
              {t('attendancePayroll.hours.leaveSub', {
                sick: formatHours(grand.sick, '0'),
                annual: formatHours(grand.annual, '0'),
                publicHoliday: formatHours(grand.publicHolidayPay, '0'),
                cashOut: formatHours(grand.cashOut, '0'),
              })}
            </span>
          </div>
          <div className={`atp-stat ${data.pendingCount > 0 ? 'atp-stat-warn' : ''}`}>
            <span className="atp-stat-label">{t('attendancePayroll.hours.statPending')}</span>
            <strong className="atp-stat-value">
              {t('attendancePayroll.hours.pendingCount', { count: data.pendingCount })}
              {data.pendingCount > 0 ? (
                <Button type="link" size="small" onClick={() => navigate('/pos-admin/schedule-attendance?tab=review')}>{t('attendancePayroll.hours.goReview')}</Button>
              ) : null}
            </strong>
            <span className="atp-stat-sub">
              {data.pendingCount > 0
                ? noShowPending > 0
                  ? t('attendancePayroll.hours.pendingSubWithNoShow', { count: publicHolidayPending, noShow: noShowPending })
                  : t('attendancePayroll.hours.pendingSub', { count: publicHolidayPending })
                : t('attendancePayroll.hours.pendingClear')}
            </span>
          </div>
        </div>

        {employees.length ? (
          <div className="atp-grid-wrap">
            <table className="atp-grid">
              <thead>
                <tr>
                  <th rowSpan={2} className="atp-sticky atp-employee-col">{t('attendancePayroll.hours.employee')}</th>
                  {weekGroups.map((group, index) => (
                    <th key={group.label} colSpan={group.days.length} className={index > 0 ? 'atp-week-divider' : undefined}>{group.label}</th>
                  ))}
                  <th colSpan={TOTAL_KEYS.length} className="atp-week-divider">{t('attendancePayroll.hours.totalsHead', { weeks })}</th>
                </tr>
                <tr>
                  {days.map((day, index) => {
                    const weekday = dayjs(day.date).day()
                    const tierHint = day.isPublicHoliday
                      ? t('attendancePayroll.hours.holidayRate')
                      : weekday === 6
                        ? t('attendancePayroll.hours.saturdayRate')
                        : weekday === 0 ? t('attendancePayroll.hours.sundayRate') : ''
                    return (
                      <th
                        key={day.date}
                        className={[
                          index > 0 && index % 7 === 0 ? 'atp-week-divider' : '',
                          day.isPublicHoliday ? 'atp-col-holiday atp-head-holiday' : '',
                          weekday === 6 || weekday === 0 ? 'atp-head-weekend' : '',
                        ].join(' ')}
                        title={day.holidayName}
                      >
                        <div>{t(`attendancePayroll.weekdayShort.${weekday}`)} {dayjs(day.date).format('MM-DD')}</div>
                        {tierHint ? <div className="atp-head-hint">{tierHint}</div> : null}
                      </th>
                    )
                  })}
                  {TOTAL_KEYS.map((key, index) => (
                    <th key={key} className={[index === 0 ? 'atp-week-divider' : '', key === 'publicHoliday' ? 'atp-col-holiday' : ''].join(' ')}>
                      {t(`attendancePayroll.tierShort.${key}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {employees.map((employee) => {
                  const totals = totalsByEmployee.get(employee.userGuid)!
                  return (
                    <tr key={employee.userGuid}>
                      <td className="atp-sticky atp-employee-col">
                        <div className="atp-person">
                          <Avatar size={30} style={{ background: avatarColorOf(employee.userName), fontSize: 12 }}>{initialsOf(employee.userName)}</Avatar>
                          <div>
                            <div className="atp-person-name">{employeeDisplayName(employee.userName, employee.nickname)}</div>
                            <Space size={4} wrap>
                              {typeLabel(employee) ? <Tag color={employee.employmentType ? EMPLOYMENT_TYPE_TAG_COLORS[employee.employmentType] : undefined} className="atp-tag">{typeLabel(employee)}</Tag> : null}
                              {employee.isManager ? <Tag color={MANAGER_TAG_COLOR} className="atp-tag">{t('attendancePayroll.manager')}</Tag> : null}
                              {minorLabel(employee)}
                              {employee.hasOtherStores ? <Tag color="cyan" className="atp-tag">{t('attendancePayroll.multiStore')}</Tag> : null}
                            </Space>
                          </div>
                        </div>
                      </td>
                      {employee.days.map((day, index) => renderCell(employee, day, days[index], index > 0 && index % 7 === 0))}
                      {TOTAL_KEYS.map((key, index) => (
                        <td
                          key={key}
                          className={['atp-num', index === 0 ? 'atp-week-divider' : '', key === 'total' ? 'atp-num-strong' : '', key === 'publicHoliday' ? 'atp-col-holiday' : ''].join(' ')}
                        >
                          {formatHours(totals[key])}
                        </td>
                      ))}
                    </tr>
                  )
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td className="atp-sticky atp-employee-col">{t('attendancePayroll.hours.footer', { count: employees.length })}</td>
                  {dayTotals.map((value, index) => (
                    <td key={days[index].date} className={['atp-num', index > 0 && index % 7 === 0 ? 'atp-week-divider' : ''].join(' ')}>{formatHours(value)}</td>
                  ))}
                  {TOTAL_KEYS.map((key, index) => (
                    <td key={key} className={['atp-num', index === 0 ? 'atp-week-divider' : '', key === 'total' ? 'atp-num-strong' : ''].join(' ')}>
                      {formatHours(grand[key])}
                    </td>
                  ))}
                </tr>
              </tfoot>
            </table>
            <div className="atp-legend">
              <span><span className="atp-badge atp-badge-holiday">{t('attendancePayroll.badges.publicHoliday')}</span> {t('attendancePayroll.legend.publicHoliday')}</span>
              <span><span className="atp-badge atp-badge-holiday">{t('attendancePayroll.badges.publicHoliday')} 7.6</span> {t('attendancePayroll.legend.publicHolidayPay')}</span>
              <span><span className="atp-badge atp-badge-sick">{t('attendancePayroll.badges.sick')}</span> {t('attendancePayroll.legend.sick')}</span>
              <span><span className="atp-badge atp-badge-annual">{t('attendancePayroll.badges.annual')}</span> {t('attendancePayroll.legend.annual')}</span>
              <span><span className="atp-badge atp-badge-cashout">{t('attendancePayroll.badges.cashOut')}</span> {t('attendancePayroll.legend.cashOut')}</span>
              <span><span className="atp-badge atp-badge-birthday">🎂</span> {t('attendancePayroll.legend.birthday')}</span>
              <span><span className="atp-badge atp-badge-store">SB 4</span> {t('attendancePayroll.legend.otherStore')}</span>
              <span><span className="atp-badge atp-badge-pending">{t('attendancePayroll.badges.pending')}</span> {t('attendancePayroll.legend.pending')}</span>
              <span><span className="atp-badge atp-badge-outside">{t('attendancePayroll.badges.outside', { minutes: 45 })}</span> {t('attendancePayroll.legend.outside')}</span>
              <span><span className="atp-badge atp-badge-overtime">{t('attendancePayroll.badges.overtime', { minutes: 30 })}</span> {t('attendancePayroll.legend.overtime')}</span>
            </div>
            <div className="atp-legend-note">{t('attendancePayroll.legend.note')}</div>
            {addEmployeeButton}
          </div>
        ) : (
          <>
            <Empty description={t('attendancePayroll.empty')} />
            {addEmployeeButton}
          </>
        )}
      </div>
    </Spin>
  )
}
