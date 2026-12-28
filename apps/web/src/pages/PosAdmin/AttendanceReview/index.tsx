import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  LockOutlined,
  PlusOutlined,
  SearchOutlined,
  SyncOutlined,
} from '@ant-design/icons'
import {
  Alert,
  Avatar,
  Button,
  Checkbox,
  DatePicker,
  Empty,
  Image,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Spin,
  Tabs,
  Tag,
  Typography,
  message,
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import type { Dayjs } from 'dayjs'
import dayjs from 'dayjs'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { MeasuredTable } from '../../../components/MeasuredTable'
import { registerPageMessages } from '../../../i18n/registerPageMessages'
import { notifyAttendanceReviewChanged } from '../../../layout/attendancePendingBadge'
import {
  getAttendanceReviewQueue,
  reviewAttendanceApproval,
  type AttendanceReviewView,
} from '../../../services/attendancePayrollService'
import {
  getAttendanceRecords,
  getAttendanceApprovals,
} from '../../../services/scheduleAttendanceService'
import { useAuthStore } from '../../../store/auth'
import type { AttendanceApprovalDayPreviewDto } from '../../../types/attendancePayroll'
import type {
  AttendanceApprovalDto,
  AttendanceScheduleDto,
  ReviewAttendanceApprovalPayload,
} from '../../../types/scheduleAttendance'
import ManagerOvertimeDrawer, { type ManagerOvertimeTarget } from '../AttendancePayroll/ManagerOvertimeDrawer'
import { isAttendanceErrorCode } from '../AttendancePayroll/managerOvertimeLogic'
import { formatHours } from '../AttendancePayroll/payrollLogic'
import { useAttendanceStores } from '../AttendancePayroll/useAttendanceStores'
import { validateOvertimeApproval } from '../ScheduleAttendance/attendanceRecordLogic'
import WeekPresetButtons from '../ScheduleAttendance/WeekPresetButtons'
import { weekPresetRange } from '../ScheduleAttendance/weekPresetLogic'
import messagesEn from './attendanceReviewMessages.en.json'
import messagesZh from './attendanceReviewMessages.zh.json'
import {
  REVIEW_CATEGORIES,
  avatarColorOf,
  buildDayPreviewFromRecord,
  paidHoursAfterOvertime,
  buildTimelineModel,
  canRejectItem,
  canReviewItem,
  canSelectForBatch,
  countByCategory,
  describeSubmittedTime,
  getReviewCategory,
  initialsOf,
  isSelfRequest,
  isSystemGenerated,
  pickNextApprovalGuid,
  summarizePending,
  tierOfWorkDate,
  type PendingOverview,
  type ReviewCategory,
} from './reviewLogic'
import ReviewStartModal from './ReviewStartModal'
import WeeklyMakeupDetail from './WeeklyMakeupDetail'
import WorkTimeResolveDetail from './WorkTimeResolveDetail'
import { isWorkTimeApproval } from './workTimeResolveLogic'
import './attendanceReview.css'

registerPageMessages({ zh: messagesZh, en: messagesEn })

const CATEGORY_COLORS: Record<ReviewCategory | 'Other', string> = {
  PunchAdjustment: 'blue',
  Overtime: 'orange',
  MissingClockOut: 'red',
  NoShow: 'volcano',
  MealBreak: 'cyan',
  Leave: 'purple',
  Punch: 'default',
  PaidSick: 'magenta',
  PaidAnnual: 'geekblue',
  AnnualCashOut: 'green',
  PublicHolidayPay: 'gold',
  WeeklyMakeup: 'lime',
  Other: 'default',
}

const timeOf = (value?: string) => (value ? dayjs(value).format('HH:mm') : '--')

/** 需要看当天打卡的审批类型：详情里画时间线、推算批准后工时。 */
const DAY_RECORD_SOURCES = new Set(['PunchAdjustment', 'MissingClockOut', 'NoShow', 'Overtime', 'MealBreak', 'Punch'])

/** 嵌在排班考勤页时由外层统一提供的筛选：分店来自左侧分店列表，日期范围与「考勤记录」共用。 */
export interface AttendanceReviewSharedFilters {
  /** undefined = 全部管理分店。 */
  storeCode?: string
  range: [Dayjs, Dayjs]
  onRangeChange: (range: [Dayjs, Dayjs]) => void
  /** 各店在所选范围内的待审数，外层显示在分店侧栏上。 */
  onStorePendingCounts?: (counts: Record<string, number>) => void
}

interface AttendanceReviewPageProps {
  /** 嵌在排班考勤页的子标签里时为 true：外层已有页面标题，这里不再重复渲染大标题。 */
  embedded?: boolean
  /** 有值时分店与日期由外层控制，不再显示本页自带的分店下拉。 */
  shared?: AttendanceReviewSharedFilters
}

export default function AttendanceReviewPage({ embedded = false, shared }: AttendanceReviewPageProps = {}) {
  const { t } = useTranslation()
  const access = useAuthStore((state) => state.access)
  const currentUser = useAuthStore((state) => state.currentUser)
  const currentUserGuid = currentUser?.userGUID
  const canReviewOwn = access.canReviewOwnAttendance
  const { storeOptions, storeCode: ownStoreCode, setStoreCode } = useAttendanceStores(false)
  const [view, setView] = useState<AttendanceReviewView>('pending')
  // 默认看本周（周一到周日），与考勤记录、工时、工资表的「本周」一致；范围外的待审单独提示
  const [ownRange, setOwnRange] = useState<[Dayjs, Dayjs]>(() => {
    const week = weekPresetRange('current', dayjs().format('YYYY-MM-DD'))
    return week ? [dayjs(week[0]), dayjs(week[1])] : [dayjs().subtract(14, 'day'), dayjs().add(7, 'day')]
  })
  const storeCode = shared ? shared.storeCode : ownStoreCode
  const range = shared ? shared.range : ownRange
  const setRange = shared ? shared.onRangeChange : setOwnRange
  const [pendingOverview, setPendingOverview] = useState<PendingOverview | null>(null)
  const [keywordInput, setKeywordInput] = useState('')
  const [keyword, setKeyword] = useState('')
  const [items, setItems] = useState<AttendanceApprovalDto[]>([])
  const [pendingTotal, setPendingTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [loadedAt, setLoadedAt] = useState<Dayjs | null>(null)
  const [category, setCategory] = useState<ReviewCategory | 'all'>('all')
  const [sortAsc, setSortAsc] = useState(false)
  const [selectedGuid, setSelectedGuid] = useState<string>()
  const [checkedGuids, setCheckedGuids] = useState<string[]>([])
  const [remark, setRemark] = useState('')
  const [overtimeMinutes, setOvertimeMinutes] = useState<number | null>(null)
  const [paidHours, setPaidHours] = useState<number | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [batchRejectOpen, setBatchRejectOpen] = useState(false)
  const [batchRemark, setBatchRemark] = useState('')
  const [overtimeTarget, setOvertimeTarget] = useState<ManagerOvertimeTarget | null>(null)
  const [reviewStartOpen, setReviewStartOpen] = useState(false)
  // 起算日保存后取消的待审可能都在所选日期之外：本页条数不变，也要重算「范围外还有 N 条」和各店角标
  const [overviewVersion, setOverviewVersion] = useState(0)
  const [dayRecord, setDayRecord] = useState<AttendanceScheduleDto | null>(null)
  const dayRecordRequestRef = useRef(0)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const result = await getAttendanceReviewQueue(view, {
        storeCode,
        fromDate: range[0].format('YYYY-MM-DD'),
        toDate: range[1].format('YYYY-MM-DD'),
        keyword: keyword || undefined,
        page: 1,
        pageSize: 200,
      })
      setItems(result.items)
      if (view === 'pending') {
        setPendingTotal(result.total)
        notifyAttendanceReviewChanged(result.total)
      }
      setLoadedAt(dayjs())
      setCheckedGuids([])
      setSelectedGuid((current) => (
        current && result.items.some((item) => item.approvalGuid === current) ? current : result.items[0]?.approvalGuid
      ))
    } catch (error) {
      message.error(error instanceof Error ? error.message : t('attendanceReview.messages.loadFailed'))
    } finally {
      setLoading(false)
    }
  }, [keyword, range, storeCode, t, view])

  useEffect(() => {
    void load()
  }, [load])

  // 全部待审（不限日期、不限分店）：算侧栏各店角标与「范围外还有 N 条」。走普通列表接口，不触发对账。
  const rangeFrom = range[0].format('YYYY-MM-DD')
  const rangeTo = range[1].format('YYYY-MM-DD')
  const onStorePendingCounts = shared?.onStorePendingCounts
  useEffect(() => {
    if (view !== 'pending') return undefined
    let cancelled = false
    void getAttendanceApprovals({ reviewStatus: 'Pending', page: 1, pageSize: 500 } as Parameters<typeof getAttendanceApprovals>[0])
      .then((result) => {
        if (cancelled) return
        const overview = summarizePending(result.items, rangeFrom, rangeTo, storeCode)
        setPendingOverview(overview)
        onStorePendingCounts?.(overview.byStore)
      })
      .catch(() => {
        // 只是提示，失败不打扰审核
        if (!cancelled) setPendingOverview(null)
      })
    return () => {
      cancelled = true
    }
  }, [onStorePendingCounts, overviewVersion, pendingTotal, rangeFrom, rangeTo, storeCode, view])

  useEffect(() => {
    // 本人审批记录页签只给持 ReviewSelf 的人
    if (view === 'self' && !canReviewOwn) setView('pending')
  }, [canReviewOwn, view])

  const categoryCounts = useMemo(() => countByCategory(items), [items])
  const visibleItems = useMemo(() => {
    const filtered = category === 'all' ? items : items.filter((item) => getReviewCategory(item) === category)
    return [...filtered].sort((left, right) => {
      const compare = (left.workDate ?? '').localeCompare(right.workDate ?? '')
      return sortAsc ? compare : -compare
    })
  }, [category, items, sortAsc])
  const selected = visibleItems.find((item) => item.approvalGuid === selectedGuid) ?? visibleItems[0]
  const batchableGuids = useMemo(
    () => visibleItems.filter((item) => canSelectForBatch(item, currentUserGuid)).map((item) => item.approvalGuid),
    [currentUserGuid, visibleItems],
  )

  // 切换选中条目时重置右侧表单的默认值
  useEffect(() => {
    setRemark('')
    setOvertimeMinutes(selected?.candidateOvertimeMinutes ?? null)
    setPaidHours(selected?.publicHolidayPay?.suggestedHours ?? null)
  }, [selected?.approvalGuid])

  // 选中条目的当天考勤记录（排班、班段、工时）：后端审批不带当天详情，按员工 + 工作日取 records；
  // 没有打卡查看权限或取不到时只是不画时间线，不影响审核。
  useEffect(() => {
    const requestId = ++dayRecordRequestRef.current
    setDayRecord(null)
    const workDate = selected?.workDate?.slice(0, 10)
    if (!selected || !workDate || !DAY_RECORD_SOURCES.has(selected.sourceType) || !access.canViewAttendancePunches) return
    void getAttendanceRecords({
      storeCode: selected.storeCode,
      userGuid: selected.applicantUserGuid,
      fromDate: workDate,
      toDate: workDate,
      page: 1,
      pageSize: 20,
    })
      .then((result) => {
        if (dayRecordRequestRef.current !== requestId) return
        // 漏下班、缺勤的 sourceGuid 就是排班 GUID，打卡异常按那张卡找到所在的班；其它类型取当天该员工的排班。
        // 一天可能有两个班：这三类找不到对应的班就不显示，免得把另一个班的打卡当成这条的。
        const byShift = result.items.find((item) => item.scheduleGuid === selected.sourceGuid
          || (selected.punch && item.workTime?.rawPunches.some((punch) => punch.punchGuid === selected.punch?.punchGuid)))
        setDayRecord(byShift ?? (isWorkTimeApproval(selected) && result.items.length > 1 ? null : result.items[0] ?? null))
      })
      .catch(() => undefined)
  }, [access.canViewAttendancePunches, selected?.approvalGuid])

  const dayPreview: AttendanceApprovalDayPreviewDto | undefined = useMemo(() => (
    selected && dayRecord
      ? buildDayPreviewFromRecord(dayRecord, selected)
      : undefined
  ), [dayRecord, selected])

  const categoryLabel = (value: ReviewCategory | 'Other') => t(`attendanceReview.category.${value}`)
  const tierLabel = (item: AttendanceApprovalDto) => {
    if (item.makeupWeekStart) return undefined
    const tier = tierOfWorkDate(item.workDate)
    return tier && tier !== 'weekday' ? t(`attendanceReview.tier.${tier}`) : undefined
  }
  const workDateLabel = (item: AttendanceApprovalDto) => {
    if (item.makeupWeekStart) {
      return `${dayjs(item.makeupWeekStart).format('MM-DD')} ~ ${dayjs(item.makeupWeekStart).add(6, 'day').format('MM-DD')}`
    }
    if (item.leave && item.leave.startDate !== item.leave.endDate) {
      return `${dayjs(item.leave.startDate).format('MM-DD')} ~ ${dayjs(item.leave.endDate).format('MM-DD')}`
    }
    return item.workDate
      ? `${dayjs(item.workDate).format('MM-DD')} ${t(`attendanceReview.weekdayShort.${dayjs(item.workDate).day()}`)}`
      : '--'
  }
  const submittedLabel = (item: AttendanceApprovalDto) => {
    const described = describeSubmittedTime(item.createdAt)
    if (!described) return ''
    if (described.kind === 'justNow') return t('attendanceReview.submitted.justNow')
    if (described.kind === 'minutesAgo') return t('attendanceReview.submitted.minutesAgo', { count: described.value })
    if (described.kind === 'hoursAgo') return t('attendanceReview.submitted.hoursAgo', { count: described.value })
    if (described.kind === 'yesterday') return t('attendanceReview.submitted.yesterday', { time: described.time })
    return `${described.date} ${described.time}`
  }
  const submitterLabel = (item: AttendanceApprovalDto) => {
    if (isSelfRequest(item, currentUserGuid)) return t('attendanceReview.you')
    if (isSystemGenerated(item)) return t('attendanceReview.system')
    // 店长给员工创建的加班：申请人是员工，提交的是店长
    if (item.isManagerCreated) return t('attendanceReview.manager')
    return (item.applicantName ?? '').split(/\s+/)[0]
  }

  /** 列表「内容」列：主句 + 灰色补充。 */
  const renderSummary = (item: AttendanceApprovalDto) => {
    const self = isSelfRequest(item, currentUserGuid)
    let main: ReactNode = item.detail ?? ''
    let sub: ReactNode = null
    const category = getReviewCategory(item)
    const scheduleText = item.scheduleStartTime
      ? t('attendanceReview.detail.scheduleRange', { start: item.scheduleStartTime, end: item.scheduleEndTime ?? '' })
      : ''
    if (category === 'MissingClockOut') {
      main = item.lastClockInTime
        ? t('attendanceReview.summary.missingClockOutLast', { time: item.lastClockInTime })
        : t('attendanceReview.summary.missingClockOut')
      sub = scheduleText
    } else if (category === 'NoShow') {
      main = item.rejectedScanAtLocal
        ? t('attendanceReview.summary.noShowRejectedScan', { time: timeOf(item.rejectedScanAtLocal) })
        : t('attendanceReview.summary.noShow')
      sub = scheduleText
    } else if (category === 'Punch' && item.punch) {
      const time = timeOf(item.punch.punchTimeLocal)
      if (item.punch.mayHaveMissedClockIn) {
        main = t('attendanceReview.summary.punchMayMissed', { time })
        sub = t('attendanceReview.summary.pastHalf', { schedule: scheduleText })
      } else {
        if (item.punch.status === 'Late') main = t('attendanceReview.summary.punchLate', { time, minutes: item.punch.lateMinutes ?? 0 })
        else if (item.punch.status === 'EarlyLeave') main = t('attendanceReview.summary.punchEarlyLeave', { time, minutes: item.punch.earlyLeaveMinutes ?? 0 })
        else if (item.punch.status === 'NoSchedule') main = t('attendanceReview.summary.punchNoSchedule', { time })
        else main = t('attendanceReview.summary.punchDuplicate', { time })
        sub = scheduleText
      }
    } else if (category === 'WeeklyMakeup') {
      main = t('attendanceReview.summary.weeklyMakeup', { minutes: item.makeupMinutes ?? 0 })
      sub = t('attendanceReview.summary.weeklyMakeupSub')
    } else if (category === 'PunchAdjustment' && item.adjustment) {
      const punchLabel = t(`attendanceReview.punchType.${item.adjustment.punchType ?? 'ClockIn'}`)
      main = (
        <>
          {punchLabel}{' '}
          {item.adjustment.originalPunchTimeLocal ? <del className="atr-muted">{timeOf(item.adjustment.originalPunchTimeLocal)}</del> : null}
          {' → '}<strong>{timeOf(item.adjustment.requestedPunchTimeLocal)}</strong>
        </>
      )
      sub = item.adjustment.reason
    } else if (category === 'Overtime') {
      // 后端 detail 是写死的中文，英文界面会漏出中文，且与主句重复，这里不显示；店长填的原因放副句
      main = t('attendanceReview.summary.overtime', { minutes: item.candidateOvertimeMinutes ?? 0 })
      if (item.isManagerCreated) sub = item.reviewRemark
    } else if (category === 'MealBreak' && item.mealClaim) {
      main = t('attendanceReview.summary.mealBreak', {
        expected: item.mealClaim.expectedCount,
        recorded: item.mealClaim.recordedCount,
        minutes: item.mealClaim.claimedMinutes,
      })
      sub = item.mealClaim.reason
    } else if (item.leave) {
      main = t('attendanceReview.summary.leave', {
        type: categoryLabel(category),
        days: item.leave.dayCount ?? dayjs(item.leave.endDate).diff(item.leave.startDate, 'day') + 1,
      })
      if (item.leave.paidHours) main = `${main} · ${t('attendanceReview.hoursValue', { value: formatHours(item.leave.paidHours) })}`
      if (item.leave.attachmentUrls.length) main = `${main} · ${t('attendanceReview.summary.attachments', { count: item.leave.attachmentUrls.length })}`
      if (item.leave.scheduleConflicts?.length) {
        sub = t('attendanceReview.summary.conflicts', { count: item.leave.scheduleConflicts.length, detail: item.leave.scheduleConflicts.join('、') })
      }
    } else if (category === 'PublicHolidayPay' && item.publicHolidayPay) {
      main = t('attendanceReview.summary.publicHolidayPay', { name: item.publicHolidayPay.holidayName ?? '' })
      sub = t('attendanceReview.summary.publicHolidayPaySub', {
        weeks: item.publicHolidayPay.lookbackWeeks,
        count: item.publicHolidayPay.ordinaryCount,
        hours: formatHours(item.publicHolidayPay.suggestedHours),
      })
    }
    return (
      <div className="atr-summary">
        <div className="atr-summary-main">{main}</div>
        {self && item.reviewStatus === 'Pending' && !canReviewOwn ? (
          <div className="atr-muted"><LockOutlined /> {t('attendanceReview.selfLocked')}</div>
        ) : sub ? <div className="atr-muted">{sub}</div> : null}
      </div>
    )
  }

  const renderPerson = (item: AttendanceApprovalDto) => {
    const self = isSelfRequest(item, currentUserGuid)
    return (
      <Space size={10} align="start">
        <Avatar size={32} style={{ background: avatarColorOf(item.applicantName), fontSize: 12 }}>{initialsOf(item.applicantName)}</Avatar>
        <div>
          <div>
            {item.applicantName}
            {self ? <span className="atr-muted">{t('attendanceReview.youSuffix')}</span> : null}
          </div>
        </div>
      </Space>
    )
  }

  const columns: ColumnsType<AttendanceApprovalDto> = [
    {
      title: t('attendanceReview.columns.type'),
      key: 'type',
      width: 108,
      render: (_, item) => {
        const self = isSelfRequest(item, currentUserGuid)
        const value = getReviewCategory(item)
        return (
          <Space direction="vertical" size={4}>
            <Tag color={CATEGORY_COLORS[value]}>{categoryLabel(value)}</Tag>
            {self && canReviewOwn && item.reviewStatus === 'Pending' ? <Tag color="purple">{t('attendanceReview.selfReviewTag')}</Tag> : null}
            {item.isSelfReview ? <Tag color="purple">{t('attendanceReview.selfReviewedTag')}</Tag> : null}
          </Space>
        )
      },
    },
    { title: t('attendanceReview.columns.employee'), key: 'employee', width: 200, render: (_, item) => renderPerson(item) },
    {
      title: t('attendanceReview.columns.workDate'),
      key: 'workDate',
      width: 130,
      render: (_, item) => (
        <div>
          <div>{workDateLabel(item)}</div>
          {tierLabel(item) ? <div className="atr-muted atr-small">{tierLabel(item)}</div> : null}
        </div>
      ),
    },
    { title: t('attendanceReview.columns.content'), key: 'content', render: (_, item) => renderSummary(item) },
    {
      title: t('attendanceReview.columns.submitted'),
      key: 'submitted',
      width: 120,
      render: (_, item) => (
        <div className="atr-muted">
          <div>{submitterLabel(item)}</div>
          <div>{submittedLabel(item)}</div>
        </div>
      ),
    },
    ...(view === 'pending' ? [] : [{
      title: t('attendanceReview.columns.status'),
      key: 'status',
      width: 110,
      render: (_: unknown, item: AttendanceApprovalDto) => (
        <Space direction="vertical" size={2}>
          <Tag color={item.reviewStatus === 'Approved' ? 'green' : item.reviewStatus === 'Rejected' ? 'red' : 'orange'}>
            {item.resolution ? t(`attendanceReview.resolution.${item.resolution}`) : t(`attendanceReview.status.${item.reviewStatus}`)}
          </Tag>
          {item.reviewerName ? <span className="atr-muted atr-small">{item.reviewerName}</span> : null}
        </Space>
      ),
    }]),
  ]

  // ===== 审核动作 =====

  const finishHandled = (handledGuids: string[]) => {
    const remaining = items.filter((item) => !handledGuids.includes(item.approvalGuid))
    const next = handledGuids.length === 1 ? pickNextApprovalGuid(visibleItems, handledGuids[0]) : remaining[0]?.approvalGuid
    if (view === 'pending') {
      setItems(remaining)
      const total = Math.max(0, pendingTotal - handledGuids.length)
      setPendingTotal(total)
      notifyAttendanceReviewChanged(total)
    } else {
      void load()
    }
    setCheckedGuids((current) => current.filter((guid) => !handledGuids.includes(guid)))
    setSelectedGuid(next)
  }

  const buildPayload = (item: AttendanceApprovalDto, action: 'approve' | 'reject'): ReviewAttendanceApprovalPayload | null => {
    const payload: ReviewAttendanceApprovalPayload = { reviewRemark: remark.trim() || undefined }
    if (action === 'reject' && !payload.reviewRemark) {
      message.warning(t('attendanceReview.validation.remarkRequired'))
      return null
    }
    const category = getReviewCategory(item)
    if (category === 'Overtime' && action === 'approve') {
      const minutes = overtimeMinutes ?? 0
      const error = validateOvertimeApproval({
        action,
        approvedMinutes: minutes,
        candidateMinutes: item.candidateOvertimeMinutes ?? 0,
        remark: payload.reviewRemark,
      })
      if (error) {
        message.warning(t(`attendanceReview.validation.overtime.${error}`))
        return null
      }
      payload.approvedOvertimeMinutes = minutes
    }
    if (category === 'PublicHolidayPay' && action === 'approve') {
      if (!paidHours || paidHours <= 0) {
        message.warning(t('attendanceReview.validation.paidHoursRequired'))
        return null
      }
      payload.approvedPaidHours = paidHours
    }
    return payload
  }

  const handleReview = async (action: 'approve' | 'reject') => {
    if (!selected) return
    const payload = buildPayload(selected, action)
    if (!payload) return
    setSubmitting(true)
    try {
      await reviewAttendanceApproval(selected.approvalGuid, action, payload)
      message.success(t(action === 'approve' ? 'attendanceReview.messages.approved' : 'attendanceReview.messages.rejected'))
      finishHandled([selected.approvalGuid])
    } catch (error) {
      if (isAttendanceErrorCode(error, 'OVERTIME_APPROVAL_STALE')) {
        // 改版前系统生成的加班待审：后端已自动取消，重新加载让它从列表消失
        message.warning(t('attendanceReview.messages.overtimeRetired'))
        void load()
        return
      }
      message.error(error instanceof Error ? error.message : t('attendanceReview.messages.reviewFailed'))
    } finally {
      setSubmitting(false)
    }
  }

  /** 批量只对勾选的可批量条目逐条调用（后端没有批量接口），失败的留在列表里。 */
  const runBatch = async (action: 'approve' | 'reject', reviewRemark?: string) => {
    const selectedGuids = checkedGuids.filter((guid) => batchableGuids.includes(guid))
    // 有排班的打卡异常没有「拒绝」：批量拒绝时跳过，留在列表里逐条处理
    const targets = action === 'approve' ? selectedGuids : selectedGuids.filter((guid) => {
      const item = items.find((candidate) => candidate.approvalGuid === guid)
      return item !== undefined && canRejectItem(item)
    })
    const skipped = selectedGuids.length - targets.length
    if (!targets.length) {
      if (skipped) message.warning(t('attendanceReview.messages.batchRejectSkipped', { count: skipped }))
      return
    }
    setSubmitting(true)
    const handled: string[] = []
    let failed = 0
    for (const guid of targets) {
      try {
        await reviewAttendanceApproval(guid, action, { reviewRemark })
        handled.push(guid)
      } catch {
        failed += 1
      }
    }
    setSubmitting(false)
    if (handled.length) finishHandled(handled)
    if (failed) message.warning(t('attendanceReview.messages.batchPartial', { done: handled.length, failed }))
    else message.success(t('attendanceReview.messages.batchDone', { count: handled.length }))
    if (skipped) message.warning(t('attendanceReview.messages.batchRejectSkipped', { count: skipped }))
  }

  // ===== 详情 =====

  const renderTimeline = (preview: AttendanceApprovalDayPreviewDto | undefined) => {
    const model = preview ? buildTimelineModel(preview) : undefined
    if (!preview || !model) return null
    const changed = preview.proposedSegments?.[0]
    return (
      <section className="atr-section">
        <div className="atr-section-head">
          <strong>{t('attendanceReview.detail.dayPunches')}</strong>
          {preview.segmentLimit ? (
            <span className="atr-muted">{t('attendanceReview.detail.segments', { count: preview.segments.length + (preview.proposedSegments?.length ?? 0), limit: preview.segmentLimit })}</span>
          ) : null}
        </div>
        <div className="atr-timeline">
          <div className="atr-timeline-row">
            <span className="atr-timeline-label">{t('attendanceReview.detail.schedule')}</span>
            <div className="atr-timeline-track">
              {model.schedule ? <span className="atr-bar atr-bar-schedule" style={{ left: `${model.schedule.left}%`, width: `${model.schedule.width}%` }} /> : null}
            </div>
          </div>
          <div className="atr-timeline-row">
            <span className="atr-timeline-label">{t('attendanceReview.detail.actual')}</span>
            <div className="atr-timeline-track">
              {model.actual.map((bar, index) => (
                <span key={index} className={`atr-bar atr-bar-${bar.kind}`} style={{ left: `${bar.left}%`, width: `${bar.width}%` }} />
              ))}
            </div>
          </div>
          <div className="atr-timeline-ticks">
            {model.ticks.map((tick) => <span key={tick}>{String(tick).padStart(2, '0')}</span>)}
          </div>
        </div>
        {changed ? (
          <div className="atr-muted atr-small">
            {t('attendanceReview.detail.proposedLegend', { start: changed.start, end: changed.end })}
            {preview.segments.some((segment) => segment.isSystemAutoClockOut) ? t('attendanceReview.detail.autoLegend') : ''}
          </div>
        ) : preview.segments.some((segment) => segment.isSystemAutoClockOut) ? (
          <div className="atr-muted atr-small">{t('attendanceReview.detail.autoOnlyLegend')}</div>
        ) : null}
      </section>
    )
  }

  const renderChanges = (item: AttendanceApprovalDto, preview: AttendanceApprovalDayPreviewDto | undefined) => {
    if (item.sourceType !== 'PunchAdjustment' || !item.adjustment) return null
    const punchType = item.adjustment.punchType ?? 'ClockIn'
    const replaced = preview?.replaced
    const after = timeOf(item.adjustment.requestedPunchTimeLocal)
    const before = replaced?.originalTime
      ? replaced.isSystemAutoClockOut
        ? t('attendanceReview.detail.autoTime', { time: replaced.originalTime })
        : replaced.originalTime
      : item.adjustment.originalPunchTimeLocal
        ? timeOf(item.adjustment.originalPunchTimeLocal)
        : t('attendanceReview.detail.none')
    const rows = [{
      label: `${t(`attendanceReview.punchType.${punchType}`)}${replaced ? ` #${replaced.segmentNumber}` : ''}`,
      before,
      after,
    }]
    // 旧数据里改的是系统午夜自动下班卡：批准后同日漏下班自动结案
    if (replaced?.isSystemAutoClockOut) {
      rows.push({
        label: t('attendanceReview.detail.sameDayMissingClockOut'),
        before: t('attendanceReview.detail.pendingState'),
        after: t('attendanceReview.detail.autoClosed'),
      })
    }
    return (
      <section className="atr-section">
        <strong>{t('attendanceReview.detail.changes')}</strong>
        <table className="atr-change-table">
          <thead>
            <tr><th /><th>{t('attendanceReview.detail.now')}</th><th>{t('attendanceReview.detail.after')}</th></tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.label}><td className="atr-muted">{row.label}</td><td>{row.before}</td><td className="atr-after">{row.after}</td></tr>
            ))}
          </tbody>
        </table>
        {item.adjustment.reason ? (
          <div className="atr-muted atr-small">{t('attendanceReview.detail.reason', { reason: item.adjustment.reason })}</div>
        ) : null}
      </section>
    )
  }

  const renderTypeSpecific = (item: AttendanceApprovalDto, editable: boolean) => {
    const category = getReviewCategory(item)
    if (category === 'Overtime') {
      return (
        <section className="atr-section">
          <strong>{t('attendanceReview.detail.approvedOvertime')}</strong>
          <Space>
            <InputNumber
              min={1}
              max={item.candidateOvertimeMinutes ?? 0}
              precision={0}
              value={overtimeMinutes}
              disabled={!editable}
              onChange={(value) => setOvertimeMinutes(value)}
              addonAfter={t('attendanceReview.minutesUnit')}
            />
            <span className="atr-muted">{t('attendanceReview.detail.overtimeHint', { minutes: item.candidateOvertimeMinutes ?? 0 })}</span>
          </Space>
          {item.isManagerCreated && item.reviewRemark ? <div className="atr-muted">{t('attendanceReview.detail.reason', { reason: item.reviewRemark })}</div> : null}
        </section>
      )
    }
    if (category === 'MealBreak' && item.mealClaim) {
      return (
        <section className="atr-section">
          <strong>{t('attendanceReview.detail.mealClaim')}</strong>
          <div>{t('attendanceReview.summary.mealBreak', { expected: item.mealClaim.expectedCount, recorded: item.mealClaim.recordedCount, minutes: item.mealClaim.claimedMinutes })}</div>
          {item.mealClaim.reason ? <div className="atr-muted">{t('attendanceReview.detail.reason', { reason: item.mealClaim.reason })}</div> : null}
        </section>
      )
    }
    if (category === 'PublicHolidayPay' && item.publicHolidayPay) {
      const holiday = item.publicHolidayPay
      return (
        <section className="atr-section">
          <strong>{t('attendanceReview.detail.publicHolidayPay')}</strong>
          <div>
            {t('attendanceReview.detail.publicHolidayRule', {
              date: dayjs(holiday.holidayDate).format('MM-DD'),
              name: holiday.holidayName ?? '',
              weeks: holiday.lookbackWeeks,
              count: holiday.ordinaryCount,
            })}
          </div>
          <Space>
            <InputNumber min={0} max={24} step={0.25} precision={2} value={paidHours} disabled={!editable} onChange={(value) => setPaidHours(value)} addonAfter="h" />
            <span className="atr-muted">{t('attendanceReview.detail.publicHolidayHint')}</span>
          </Space>
        </section>
      )
    }
    if (item.leave) {
      const leave = item.leave
      return (
        <section className="atr-section">
          <strong>{categoryLabel(category)}</strong>
          <div>
            {t('attendanceReview.detail.leaveRange', {
              start: dayjs(leave.startDate).format('YYYY-MM-DD'),
              end: dayjs(leave.endDate).format('YYYY-MM-DD'),
              days: leave.dayCount ?? dayjs(leave.endDate).diff(leave.startDate, 'day') + 1,
            })}
          </div>
          {leave.reason ? <div className="atr-muted">{t('attendanceReview.detail.reason', { reason: leave.reason })}</div> : null}
          {category === 'PaidSick' && leave.schedules?.length ? (
            <ul className="atr-leave-days">
              {leave.schedules.map((day) => (
                <li key={day.scheduleGuid}>
                  {dayjs(day.workDate).format('MM-DD')} {t(`attendanceReview.weekdayShort.${dayjs(day.workDate).day()}`)} · {day.startTime}–{day.endTime}
                  {' · '}{t('attendanceReview.hoursValue', { value: formatHours(day.paidHours, '0') })}
                  {day.hasPunch ? <Tag color="orange" className="atr-tag-inline">{t('attendanceReview.detail.hasPunch')}</Tag> : null}
                </li>
              ))}
            </ul>
          ) : null}
          {leave.paidHours ? (
            <div>{t(`attendanceReview.detail.paidHours.${category === 'PaidSick' ? 'sick' : category === 'PaidAnnual' ? 'annual' : category === 'AnnualCashOut' ? 'cashOut' : 'other'}`, { hours: formatHours(leave.paidHours) })}</div>
          ) : null}
          {category === 'PaidAnnual' || category === 'AnnualCashOut' ? (
            <div className="atr-muted atr-small">{t('attendanceReview.detail.annualFinanceHint')}</div>
          ) : null}
          {category === 'AnnualCashOut' ? <Alert type="warning" showIcon className="atr-inline-alert" message={t('attendanceReview.detail.cashOutCompliance')} /> : null}
          {leave.attachmentUrls.length ? (
            <div className="atr-attachments">
              <span className="atr-muted">{category === 'PaidSick' ? t('attendanceReview.detail.certificate') : t('attendanceReview.detail.attachments')}</span>
              <Image.PreviewGroup>
                <Space wrap>
                  {leave.attachmentUrls.map((url, index) => (
                    <Image key={`${url}-${index}`} src={url} width={64} height={84} className="atr-thumb" alt={t('attendanceReview.detail.certificate')} />
                  ))}
                </Space>
              </Image.PreviewGroup>
            </div>
          ) : category === 'PaidSick' ? (
            <Alert type="error" showIcon className="atr-inline-alert" message={t('attendanceReview.detail.certificateMissing')} />
          ) : null}
          {leave.scheduleConflicts?.length ? (
            <Alert
              type="warning"
              showIcon
              className="atr-inline-alert"
              message={t('attendanceReview.summary.conflicts', { count: leave.scheduleConflicts.length, detail: leave.scheduleConflicts.join('、') })}
            />
          ) : null}
        </section>
      )
    }
    if (category === 'Punch' && item.punch) {
      return (
        <section className="atr-section">
          <strong>{t('attendanceReview.detail.exception')}</strong>
          <div>{t('attendanceReview.summary.punchNoSchedule', { time: timeOf(item.punch.punchTimeLocal) })}</div>
        </section>
      )
    }
    return null
  }

  const renderAfterHours = (item: AttendanceApprovalDto, preview: AttendanceApprovalDayPreviewDto | undefined) => {
    if (!preview || preview.workedHours === undefined) return null
    const tier = tierOfWorkDate(item.workDate, preview.tier)
    const hasAfter = preview.workedHoursAfter !== undefined && item.reviewStatus === 'Pending'
    // 待审加班：计薪工时按输入框里的批准分钟实时推算（0 分钟＝只计排班内），下方小字保留当前值
    const paidAfter = getReviewCategory(item) === 'Overtime' && item.reviewStatus === 'Pending'
      ? paidHoursAfterOvertime(preview, overtimeMinutes)
      : undefined
    return (
      <section className="atr-section">
        <div className="atr-section-head">
          <strong>{hasAfter ? t('attendanceReview.detail.hoursAfter') : t('attendanceReview.detail.hoursNow')}</strong>
          <span className="atr-muted">{t('attendanceReview.detail.reviewedOnly')}</span>
        </div>
        <div className="atr-stats">
          <div className="atr-stat">
            <span>{t('attendanceReview.detail.worked')}</span>
            <strong>
              {t('attendanceReview.hoursValue', { value: formatHours(hasAfter ? preview.workedHoursAfter : preview.workedHours, '0') })}
            </strong>
            {hasAfter ? <span className="atr-stat-sub">{t('attendanceReview.detail.workedNow', { value: formatHours(preview.workedHours, '0') })}</span> : null}
          </div>
          <div className="atr-stat">
            {paidAfter !== undefined ? (
              <>
                <span>{t('attendanceReview.detail.paidAfterOvertime')}</span>
                <strong>{t('attendanceReview.hoursValue', { value: formatHours(paidAfter, '0') })}</strong>
                <span className="atr-stat-sub">{t('attendanceReview.detail.workedNow', { value: formatHours(preview.paidHours, '0') })}</span>
              </>
            ) : (
              <>
                <span>{t('attendanceReview.detail.paidNow')}</span>
                <strong>{preview.paidHours === undefined ? '--' : t('attendanceReview.hoursValue', { value: formatHours(preview.paidHours, '0') })}</strong>
              </>
            )}
          </div>
          {tier ? (
            <div className="atr-stat">
              <span>{t('attendanceReview.detail.tierLabel')}</span>
              <strong className="atr-stat-text">{t(`attendanceReview.tier.${tier}`)}</strong>
            </div>
          ) : null}
        </div>
        {hasAfter ? <div className="atr-muted atr-small">{t('attendanceReview.detail.paidAfterHint')}</div> : null}
      </section>
    )
  }

  const renderDetail = () => {
    if (!selected) {
      return <div className="atr-detail atr-detail-empty"><Empty description={t('attendanceReview.empty')} /></div>
    }
    const self = isSelfRequest(selected, currentUserGuid)
    const editable = canReviewItem(selected, currentUserGuid, canReviewOwn)
    const index = visibleItems.findIndex((item) => item.approvalGuid === selected.approvalGuid)
    const category = getReviewCategory(selected)
    const preview = dayPreview
    const previousButton = (
      <Button disabled={index <= 0} onClick={() => setSelectedGuid(visibleItems[index - 1]?.approvalGuid)}>{t('attendanceReview.actions.previous')}</Button>
    )
    const nextButton = (
      <Button disabled={index < 0 || index >= visibleItems.length - 1} onClick={() => setSelectedGuid(visibleItems[index + 1]?.approvalGuid)}>
        {t('attendanceReview.actions.next')}
      </Button>
    )
    const lockedNotice = self && !canReviewOwn && selected.reviewStatus === 'Pending'
      ? <Alert type="info" showIcon icon={<LockOutlined />} message={t('attendanceReview.selfLockedDetail')} />
      : null
    // 改计入工时、补工时有自己的表单和按钮；key 换了就重置表单
    const detailProps = {
      approval: selected,
      editable,
      canAdjust: access.canAdjustAttendancePunches,
      lockedNotice,
      previousButton,
      nextButton,
      onHandled: (guid: string) => finishHandled([guid]),
      onReload: () => void load(),
    }
    const ownDetail = category === 'WeeklyMakeup'
      ? <WeeklyMakeupDetail key={selected.approvalGuid} {...detailProps} />
      : isWorkTimeApproval(selected)
        ? <WorkTimeResolveDetail key={selected.approvalGuid} {...detailProps} record={dayRecord} />
        : null
    const scheduleStart = preview?.scheduleStart ?? selected.scheduleStartTime
    const scheduleEnd = preview?.scheduleEnd ?? selected.scheduleEndTime
    return (
      <div className="atr-detail">
        <div className="atr-detail-head">
          <Avatar size={44} style={{ background: avatarColorOf(selected.applicantName) }}>{initialsOf(selected.applicantName)}</Avatar>
          <div className="atr-detail-title">
            <div className="atr-detail-name">{selected.applicantName} · {categoryLabel(category)}</div>
            <div className="atr-muted">
              {workDateLabel(selected)}
              {tierLabel(selected) ? `（${tierLabel(selected)}）` : ''}
              {scheduleStart && category !== 'WeeklyMakeup' ? ` · ${t('attendanceReview.detail.scheduleRange', { start: scheduleStart, end: scheduleEnd ?? '' })}` : ''}
            </div>
          </div>
          <Space direction="vertical" size={4} align="end">
            <Tag color={selected.reviewStatus === 'Pending' ? 'orange' : selected.reviewStatus === 'Approved' ? 'green' : 'red'}>
              {t(`attendanceReview.status.${selected.reviewStatus}`)}
            </Tag>
            {self && canReviewOwn && selected.reviewStatus === 'Pending' ? <Tag color="purple">{t('attendanceReview.selfReviewTag')}</Tag> : null}
          </Space>
        </div>
        {ownDetail ?? (<>
        <div className="atr-detail-body">
          {lockedNotice}
          {renderTimeline(preview)}
          {renderChanges(selected, preview)}
          {renderTypeSpecific(selected, editable)}
          {renderAfterHours(selected, preview)}
          {selected.reviewStatus === 'Pending' ? (
            <section className="atr-section">
              <div className="atr-section-head">
                <strong>{t('attendanceReview.detail.remark')}</strong>
                <span className="atr-muted">{t('attendanceReview.detail.remarkHint')}</span>
              </div>
              <Input.TextArea
                rows={3}
                value={remark}
                disabled={!editable}
                placeholder={t('attendanceReview.detail.remarkPlaceholder')}
                onChange={(event) => setRemark(event.target.value)}
              />
            </section>
          ) : (
            <section className="atr-section">
              <strong>{t('attendanceReview.detail.reviewResult')}</strong>
              <div>
                {t(`attendanceReview.status.${selected.reviewStatus}`)}
                {selected.reviewerName ? ` · ${selected.reviewerName}` : ''}
                {selected.reviewedAt ? ` · ${dayjs(selected.reviewedAt).format('YYYY-MM-DD HH:mm')}` : ''}
              </div>
              {selected.reviewRemark ? <div className="atr-muted">{selected.reviewRemark}</div> : null}
            </section>
          )}
        </div>
        <div className="atr-detail-foot">
          {previousButton}
          {selected.reviewStatus === 'Pending' ? (
            <Space>
              {canRejectItem(selected) ? (
                <Button danger disabled={!editable} loading={submitting} onClick={() => void handleReview('reject')}>
                  {category === 'PublicHolidayPay'
                    ? t('attendanceReview.actions.notApplicable')
                    : t('attendanceReview.actions.reject')}
                </Button>
              ) : null}
              <Button
                type="primary"
                disabled={!editable}
                loading={submitting}
                onClick={() => void handleReview('approve')}
              >
                {t('attendanceReview.actions.approveNext')}
              </Button>
            </Space>
          ) : nextButton}
        </div>
        </>)}
      </div>
    )
  }

  const allBatchChecked = batchableGuids.length > 0 && batchableGuids.every((guid) => checkedGuids.includes(guid))
  const tabItems = [
    { key: 'pending', label: <span>{t('attendanceReview.tabs.pending')} <span className="atr-tab-count">{pendingTotal}</span></span> },
    { key: 'processed', label: t('attendanceReview.tabs.processed') },
    ...(canReviewOwn ? [{ key: 'self', label: t('attendanceReview.tabs.self') }] : []),
    { key: 'all', label: t('attendanceReview.tabs.all') },
  ]

  return (
    <div className="atr-page">
      <ManagerOvertimeDrawer
        target={overtimeTarget}
        storeOptions={storeOptions}
        onClose={() => setOvertimeTarget(null)}
        onSaved={() => void load()}
      />
      <div className="atr-header">
        <div>
          {embedded ? null : <Typography.Title level={4} className="atr-title">{t('attendanceReview.title')}</Typography.Title>}
          {loadedAt && view === 'pending' ? (
            <div className="atr-muted"><SyncOutlined /> {t('attendanceReview.reconciledHint', { time: loadedAt.format('HH:mm') })}</div>
          ) : null}
        </div>
        <Space wrap>
          {shared ? null : (
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              style={{ minWidth: 180 }}
              placeholder={t('attendanceReview.allStores')}
              options={storeOptions}
              value={storeCode}
              onChange={setStoreCode}
            />
          )}
          <WeekPresetButtons value={range} onChange={setRange} />
          <DatePicker.RangePicker
            allowClear={false}
            value={range}
            onChange={(value) => {
              if (value?.[0] && value[1]) setRange([value[0], value[1]])
            }}
          />
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => setOvertimeTarget({ mode: 'pick', storeCode, fromDate: rangeFrom, toDate: rangeTo })}
          >
            {t('attendanceReview.actions.createOvertime')}
          </Button>
          {access.canEditAttendanceSettings ? (
            <Button onClick={() => setReviewStartOpen(true)}>{t('attendanceReview.reviewStart.button')}</Button>
          ) : null}
          <Input
            allowClear
            prefix={<SearchOutlined />}
            placeholder={t('attendanceReview.searchPlaceholder')}
            value={keywordInput}
            onChange={(event) => {
              setKeywordInput(event.target.value)
              if (!event.target.value) setKeyword('')
            }}
            onPressEnter={() => setKeyword(keywordInput.trim())}
            style={{ width: 180 }}
          />
        </Space>
      </div>

      {view === 'pending' && pendingOverview && pendingOverview.outside > 0 && pendingOverview.outsideFrom ? (
        <Alert
          type="warning"
          showIcon
          className="atr-outside-alert"
          message={t('attendanceReview.outsidePending', { count: pendingOverview.outside })}
          action={(
            <Button
              size="small"
              onClick={() => {
                // 把范围扩到能看见所有待审：从最早一条到「当前范围末 / 最晚一条」中较晚者
                const from = dayjs(pendingOverview.outsideFrom)
                const toCandidate = pendingOverview.outsideTo ? dayjs(pendingOverview.outsideTo) : range[1]
                setRange([from.isBefore(range[0]) ? from : range[0], toCandidate.isAfter(range[1]) ? toCandidate : range[1]])
              }}
            >
              {t('attendanceReview.outsidePendingShow')}
            </Button>
          )}
        />
      ) : null}

      <Tabs activeKey={view} items={tabItems} onChange={(key) => {
        setView(key as AttendanceReviewView)
        setCategory('all')
      }} />

      <div className={`atr-workbench${selected?.sourceType === 'WeeklyMakeup' ? ' is-wide-detail' : ''}`}>
        <div className="atr-list">
          <div className="atr-filter-bar">
            <Space wrap size={8}>
              <Button size="small" type={category === 'all' ? 'primary' : 'default'} ghost={category === 'all'} onClick={() => setCategory('all')}>
                {t('attendanceReview.category.all')} {items.length}
              </Button>
              {REVIEW_CATEGORIES.filter((value) => categoryCounts.get(value)).map((value) => (
                <Button key={value} size="small" type={category === value ? 'primary' : 'default'} ghost={category === value} onClick={() => setCategory(value)}>
                  {categoryLabel(value)} {categoryCounts.get(value)}
                </Button>
              ))}
            </Space>
            <Button type="text" size="small" onClick={() => setSortAsc((value) => !value)}>
              {t('attendanceReview.sortByWorkDate')} {sortAsc ? <ArrowUpOutlined /> : <ArrowDownOutlined />}
            </Button>
          </div>
          {view === 'pending' ? (
            <div className="atr-batch-bar">
              <Checkbox
                checked={allBatchChecked}
                indeterminate={!allBatchChecked && checkedGuids.length > 0}
                disabled={!batchableGuids.length}
                onChange={(event) => setCheckedGuids(event.target.checked ? batchableGuids : [])}
              >
                {t('attendanceReview.batch.selected', { count: checkedGuids.length })}
              </Checkbox>
              <Button type="primary" size="small" disabled={!checkedGuids.length} loading={submitting} onClick={() => void runBatch('approve')}>
                {t('attendanceReview.batch.approve')}
              </Button>
              <Button danger size="small" disabled={!checkedGuids.length} onClick={() => {
                setBatchRemark('')
                setBatchRejectOpen(true)
              }}>
                {t('attendanceReview.batch.reject')}
              </Button>
              <span className="atr-muted atr-small">{t('attendanceReview.batch.hint')}</span>
            </div>
          ) : null}
          <Spin spinning={loading}>
            <MeasuredTable
              metricId="pos-admin.attendance-review.list"
              rowKey="approvalGuid"
              size="middle"
              columns={columns}
              dataSource={visibleItems}
              pagination={false}
              scroll={{ x: 760 }}
              locale={{ emptyText: <Empty description={t('attendanceReview.empty')} /> }}
              rowSelection={view === 'pending' ? {
                selectedRowKeys: checkedGuids,
                onChange: (keys) => setCheckedGuids(keys as string[]),
                getCheckboxProps: (item) => ({ disabled: !canSelectForBatch(item, currentUserGuid) }),
                hideSelectAll: true,
              } : undefined}
              rowClassName={(item) => [
                item.approvalGuid === selected?.approvalGuid ? 'atr-row-active' : '',
                isSelfRequest(item, currentUserGuid) && item.reviewStatus === 'Pending' && !canReviewOwn ? 'atr-row-locked' : '',
              ].join(' ')}
              onRow={(item) => ({ onClick: () => setSelectedGuid(item.approvalGuid) })}
            />
          </Spin>
        </div>
        {renderDetail()}
      </div>

      <ReviewStartModal
        open={reviewStartOpen}
        storeOptions={storeOptions}
        defaultStoreCode={storeCode}
        onClose={() => setReviewStartOpen(false)}
        onSaved={() => {
          setOverviewVersion((value) => value + 1)
          void load()
        }}
      />

      <Modal
        open={batchRejectOpen}
        title={t('attendanceReview.batch.rejectTitle', { count: checkedGuids.length })}
        okText={t('attendanceReview.batch.reject')}
        okButtonProps={{ danger: true, disabled: !batchRemark.trim(), loading: submitting }}
        onCancel={() => setBatchRejectOpen(false)}
        onOk={async () => {
          await runBatch('reject', batchRemark.trim())
          setBatchRejectOpen(false)
        }}
      >
        <Input.TextArea rows={3} value={batchRemark} placeholder={t('attendanceReview.validation.remarkRequired')} onChange={(event) => setBatchRemark(event.target.value)} />
      </Modal>
    </div>
  )
}
