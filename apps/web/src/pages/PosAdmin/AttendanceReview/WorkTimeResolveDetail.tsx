import { EditOutlined, LockOutlined, UndoOutlined } from '@ant-design/icons'
import { Alert, Button, Input, Popconfirm, Radio, Space, Spin, TimePicker, message } from 'antd'
import dayjs from 'dayjs'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  previewAttendanceApprovalResolution,
  resolveAttendanceApproval,
  restoreAttendanceWorkTime,
  reviewAttendanceApproval,
} from '../../../services/attendancePayrollService'
import type { AttendanceApprovalResolvePreviewDto } from '../../../types/attendancePayroll'
import type { AttendanceApprovalDto, AttendanceScheduleDto } from '../../../types/scheduleAttendance'
import { isAttendanceErrorCode } from '../AttendancePayroll/managerOvertimeLogic'
import { manualEntryErrorText } from '../AttendancePayroll/manualEntryLogic'
import { formatHours } from '../AttendancePayroll/payrollLogic'
import { toClock } from './reviewLogic'
import {
  buildResolvePayload,
  clampToSchedule,
  defaultResolveTimes,
  hasTimeChange,
  pairRawPunches,
  scheduleMidpoint,
  workTimePairs,
  type ResolveMode,
  type ResolveTimes,
} from './workTimeResolveLogic'

const PREVIEW_DELAY_MS = 350
const REASON_MAX_LENGTH = 400

type PreviewState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; data: AttendanceApprovalResolvePreviewDto }
  | { status: 'error'; text: string }

interface WorkTimeResolveDetailProps {
  approval: AttendanceApprovalDto
  /** 当天考勤记录；没有打卡查看权限或没取到时为 null，只用审核卡自带的信息。 */
  record: AttendanceScheduleDto | null
  /** 能审这条（不是本人，或有「审核本人申请」权限）。 */
  editable: boolean
  /** 有「补卡与修改管理分店打卡」权限；没有时只能确认缺勤 / 按打卡计算。 */
  canAdjust: boolean
  lockedNotice?: ReactNode
  previousButton: ReactNode
  nextButton: ReactNode
  onHandled: (approvalGuid: string) => void
  onReload: () => void
}

/** 漏下班、缺勤、有排班的打卡异常：原始打卡只读，店长只改「计入工时」。父组件用 key=approvalGuid 重置表单。 */
export default function WorkTimeResolveDetail(props: WorkTimeResolveDetailProps) {
  const { approval, record, editable, canAdjust } = props
  const { t } = useTranslation()
  const pending = approval.reviewStatus === 'Pending'
  const isMissing = approval.sourceType === 'MissingClockOut'
  const isNoShow = approval.sourceType === 'NoShow'
  const isPunch = approval.sourceType === 'Punch'
  const scheduleStart = approval.scheduleStartTime?.slice(0, 5) ?? toClock(record?.startTime)
  const scheduleEnd = approval.scheduleEndTime?.slice(0, 5) ?? toClock(record?.endTime)
  const rejectedScan = toClock(approval.rejectedScanAtLocal)

  const trace = record?.workTime
  const rawPairs = useMemo(() => {
    if (trace) return pairRawPunches(trace.rawPunches)
    // 没取到当天记录：至少把审核卡自带的那张卡显示出来
    if (approval.lastClockInTime) return [{ clockIn: approval.lastClockInTime }]
    const punchTime = toClock(approval.punch?.punchTimeLocal)
    return punchTime ? [approval.punch?.punchType === 'ClockOut' ? { clockOut: punchTime } : { clockIn: punchTime }] : []
  }, [approval, trace])
  const currentPairs = useMemo(() => {
    const pairs = workTimePairs(record)
    return pairs.length ? pairs : rawPairs
  }, [rawPairs, record])

  const [mode, setMode] = useState<ResolveMode>(isMissing || rejectedScan ? 'edit' : 'confirm')
  // 店长没动过时间之前用默认值：打卡异常的默认时间要等当天记录取回来才准
  const [editedTimes, setEditedTimes] = useState<ResolveTimes | null>(null)
  const times = editedTimes ?? defaultResolveTimes(approval, currentPairs)
  const [reason, setReason] = useState('')
  const [preview, setPreview] = useState<PreviewState>({ status: 'idle' })
  const [sick, setSick] = useState<{ eligible: boolean; minutes?: number; text?: string } | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [refreshNonce, setRefreshNonce] = useState(0)
  const requestRef = useRef(0)

  const canEdit = pending && editable && canAdjust
  const unchanged = isPunch && mode === 'edit' && !hasTimeChange(times, currentPairs)
  const payload = mode === 'confirm' || unchanged ? null : buildResolvePayload(approval.sourceType, mode, times)
  const payloadKey = payload ? JSON.stringify(payload) : ''

  // 改时间后稍等再预览；只认最后一次请求的结果
  useEffect(() => {
    const requestId = ++requestRef.current
    if (!canEdit || !payloadKey) {
      setPreview({ status: 'idle' })
      return undefined
    }
    setPreview({ status: 'loading' })
    const timer = window.setTimeout(() => {
      previewAttendanceApprovalResolution(approval.approvalGuid, JSON.parse(payloadKey))
        .then((data) => {
          if (requestRef.current === requestId) setPreview({ status: 'ready', data })
        })
        .catch((error: unknown) => {
          if (requestRef.current === requestId) {
            setPreview({ status: 'error', text: manualEntryErrorText(error, t('attendanceReview.resolve.previewFailed')) })
          }
        })
    }, PREVIEW_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [approval.approvalGuid, canEdit, payloadKey, refreshNonce, t])

  // 缺勤：先问一次后端这个人能不能转病假、能转多少小时（临时员工没有带薪病假）
  useEffect(() => {
    if (!canEdit || !isNoShow) return undefined
    let cancelled = false
    previewAttendanceApprovalResolution(approval.approvalGuid, { action: 'ConvertSickLeave' })
      .then((data) => {
        if (!cancelled) setSick({ eligible: true, minutes: data.paidMinutesAfter })
      })
      .catch((error: unknown) => {
        if (cancelled) return
        setSick({
          eligible: false,
          text: isAttendanceErrorCode(error, 'PAID_LEAVE_NOT_ELIGIBLE')
            ? t('attendanceReview.resolve.sickNotEligible')
            : manualEntryErrorText(error, t('attendanceReview.resolve.previewFailed')),
        })
      })
    return () => {
      cancelled = true
    }
  }, [approval.approvalGuid, canEdit, isNoShow, t])

  const hoursText = useCallback(
    (minutes: number) => t('attendanceReview.hoursValue', { value: formatHours(minutes / 60, '0') }),
    [t],
  )

  const handleError = (error: unknown) => {
    if (isAttendanceErrorCode(error, 'RESOLVE_PREVIEW_STALE')) {
      // 打卡或排班刚变过：重算后让店长核对，不自动重交
      message.warning(manualEntryErrorText(error, t('attendanceReview.messages.reviewFailed')))
      setRefreshNonce((value) => value + 1)
      return
    }
    message.error(manualEntryErrorText(error, t('attendanceReview.messages.reviewFailed')))
    if (isAttendanceErrorCode(error, 'APPROVAL_ALREADY_REVIEWED')) props.onReload()
  }

  const run = async (action: () => Promise<unknown>, doneText: string) => {
    setSubmitting(true)
    try {
      await action()
      message.success(doneText)
      props.onHandled(approval.approvalGuid)
    } catch (error) {
      handleError(error)
    } finally {
      setSubmitting(false)
    }
  }

  const requireReason = () => {
    if (reason.trim()) return true
    message.warning(t('attendanceReview.resolve.reasonRequired'))
    return false
  }

  const save = () => {
    if (mode === 'confirm') {
      void run(
        () => reviewAttendanceApproval(approval.approvalGuid, 'approve', { reviewRemark: reason.trim() || undefined }),
        isNoShow ? t('attendanceReview.resolve.doneNoShow') : t('attendanceReview.resolve.doneByPunch'),
      )
      return
    }
    if (!payload || preview.status !== 'ready' || !requireReason()) return
    const { previewRevision } = preview.data
    void run(
      () => resolveAttendanceApproval(approval.approvalGuid, { ...payload, reason: reason.trim(), previewRevision }),
      mode === 'sick' ? t('attendanceReview.resolve.doneSick') : t('attendanceReview.resolve.doneEdited'),
    )
  }

  const excludeSegment = () => {
    if (!requireReason()) return
    void run(
      () => resolveAttendanceApproval(approval.approvalGuid, { action: 'ExcludeSegment', reason: reason.trim() }),
      t('attendanceReview.resolve.doneExcluded'),
    )
  }

  const restore = async () => {
    if (!record) return
    setSubmitting(true)
    try {
      await restoreAttendanceWorkTime({ scheduleGuid: record.scheduleGuid })
      message.success(t('attendanceReview.resolve.restored'))
      props.onReload()
    } catch (error) {
      message.error(manualEntryErrorText(error, t('attendanceReview.messages.reviewFailed')))
    } finally {
      setSubmitting(false)
    }
  }

  const timeInput = (field: keyof ResolveTimes, label: string) => (
    <TimePicker
      format="HH:mm"
      allowClear={false}
      needConfirm={false}
      aria-label={label}
      disabled={!canEdit}
      value={times[field] ? dayjs(`2000-01-01T${times[field]}`) : null}
      onChange={(value) => setEditedTimes({ ...times, [field]: value ? value.format('HH:mm') : null })}
    />
  )

  const punchText = (clock?: string) => clock ?? <span className="atr-not-punched">{t('attendanceReview.resolve.notPunched')}</span>
  const pairText = (clockIn?: string, clockOut?: string) => <>{punchText(clockIn)} — {punchText(clockOut)}</>
  const paidText = (clock: string) => clampToSchedule(clock, scheduleStart, scheduleEnd)

  // ===== 对照表：左边员工打的卡（只读），右边拿来算工资的时间 =====
  const rowCount = Math.max(rawPairs.length, currentPairs.length)
  const firstIn = currentPairs[0]?.clockIn
  const compareTable = rowCount > 0 ? (
    <table className="atr-compare">
      <thead>
        <tr>
          <th><LockOutlined /> {t('attendanceReview.resolve.rawPunches')}</th>
          <th><EditOutlined /> {t('attendanceReview.resolve.workTime')}</th>
        </tr>
      </thead>
      <tbody>
        {Array.from({ length: rowCount }, (_, index) => {
          const raw = rawPairs[index]
          const work = currentPairs[index]
          const editing = pending && isMissing && index === rowCount - 1
          return (
            <tr key={index}>
              <td className="atr-compare-raw">{raw ? pairText(raw.clockIn, raw.clockOut) : t('attendanceReview.resolve.notPunched')}</td>
              <td>
                {editing ? (
                  <Space size={6} wrap>
                    <span>{work?.clockIn ? paidText(work.clockIn) : '--'} —</span>
                    {timeInput('clockOut', t('attendanceReview.resolve.clockOut'))}
                  </Space>
                ) : work ? pairText(work.clockIn && paidText(work.clockIn), work.clockOut && paidText(work.clockOut)) : '--'}
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  ) : null

  const rawLine = (
    <div className="atr-raw-line">
      <span className="atr-muted"><LockOutlined /> {t('attendanceReview.resolve.rawPunches')}</span>
      <strong>
        {rawPairs.length
          ? rawPairs.map((pair, index) => <span key={index}>{index > 0 ? '；' : ''}{pairText(pair.clockIn, pair.clockOut)}</span>)
          : <span className="atr-not-punched">{t('attendanceReview.resolve.notPunched')}</span>}
      </strong>
    </div>
  )

  const makeupLost = preview.status === 'ready' && preview.data.makeupMinutesLost > 0 ? (
    <Alert type="warning" showIcon className="atr-inline-alert" message={t('attendanceReview.resolve.makeupLost', { minutes: preview.data.makeupMinutesLost })} />
  ) : null

  const renderPaidChange = () => {
    if (mode === 'confirm' && isPunch) return null
    let value: ReactNode
    if (mode === 'confirm') value = hoursText(0)
    else if (preview.status === 'ready') {
      value = mode === 'sick'
        ? hoursText(preview.data.paidMinutesAfter)
        : <>{hoursText(preview.data.paidMinutesBefore)} → {hoursText(preview.data.paidMinutesAfter)}</>
    } else if (preview.status === 'loading') value = <Spin size="small" />
    else value = '--'
    return (
      <section className="atr-section">
        <div className="atr-paid-change">
          <span>{mode === 'sick' ? t('attendanceReview.resolve.paidSick') : t('attendanceReview.resolve.paidToday')}</span>
          <strong>{value}</strong>
        </div>
        {preview.status === 'error' ? <Alert type="error" showIcon className="atr-inline-alert" message={preview.text} /> : null}
        {makeupLost}
      </section>
    )
  }

  const option = (value: ResolveMode, title: string, note: ReactNode, disabled = false, extra?: ReactNode) => (
    <div className={`atr-option${mode === value ? ' is-active' : ''}${disabled ? ' is-disabled' : ''}`}>
      <Radio value={value} disabled={disabled}>
        <span className="atr-option-title">{title}</span>
        <span className="atr-option-note">{note}</span>
      </Radio>
      {mode === value && extra ? <div className="atr-option-extra">{extra}</div> : null}
    </div>
  )

  const timeRange = (
    <Space size={8} wrap>
      {timeInput('clockIn', t('attendanceReview.resolve.clockIn'))}
      <span>—</span>
      {timeInput('clockOut', t('attendanceReview.resolve.clockOut'))}
    </Space>
  )

  const adjustLocked = !canAdjust
  const renderOptions = () => (
    <Radio.Group
      className="atr-options"
      value={mode}
      disabled={!editable}
      onChange={(event) => setMode(event.target.value as ResolveMode)}
    >
      {isNoShow ? (
        <>
          {option('confirm', t('attendanceReview.resolve.confirmNoShow'), t('attendanceReview.resolve.confirmNoShowNote'))}
          {option(
            'edit',
            t('attendanceReview.resolve.enterWorkTime'),
            rejectedScan ? t('attendanceReview.resolve.enterWorkTimeScanNote') : t('attendanceReview.resolve.enterWorkTimeNote'),
            adjustLocked,
            timeRange,
          )}
          {option(
            'sick',
            t('attendanceReview.resolve.sickLeave'),
            sick && !sick.eligible
              ? sick.text
              : sick?.minutes !== undefined
                ? t('attendanceReview.resolve.sickLeaveNote', { hours: hoursText(sick.minutes) })
                : t('attendanceReview.resolve.sickLeaveChecking'),
            adjustLocked || !sick?.eligible,
          )}
        </>
      ) : (
        <>
          {option(
            'confirm',
            t('attendanceReview.resolve.byPunch'),
            record?.payrollPaidMinutes !== undefined
              ? t('attendanceReview.resolve.byPunchNote', { hours: hoursText(record.payrollPaidMinutes) })
              : t('attendanceReview.resolve.byPunchNoteShort'),
          )}
          {option('edit', t('attendanceReview.resolve.editWorkTime'), t('attendanceReview.resolve.editWorkTimeNote'), adjustLocked, timeRange)}
        </>
      )}
    </Radio.Group>
  )

  const renderNotice = () => {
    if (isNoShow && rejectedScan) {
      return (
        <Alert
          type="error"
          showIcon
          className="atr-inline-alert"
          message={t('attendanceReview.resolve.rejectedScan', { time: rejectedScan })}
          description={t('attendanceReview.resolve.rejectedScanNote')}
        />
      )
    }
    if (!isPunch || !approval.punch) return null
    const time = toClock(approval.punch.punchTimeLocal) ?? '--'
    if (approval.punch.mayHaveMissedClockIn) {
      return (
        <Alert
          type="warning"
          showIcon
          className="atr-inline-alert"
          message={t('attendanceReview.resolve.mayMissed')}
          description={t('attendanceReview.resolve.mayMissedNote', { time, half: scheduleMidpoint(scheduleStart, scheduleEnd) ?? '--' })}
        />
      )
    }
    return (
      <div>
        {approval.punch.status === 'EarlyLeave'
          ? t('attendanceReview.resolve.earlyLeaveLine', { time, minutes: approval.punch.earlyLeaveMinutes ?? 0 })
          : approval.punch.status === 'Late'
            ? t('attendanceReview.resolve.lateLine', { time, minutes: approval.punch.lateMinutes ?? 0 })
            : t('attendanceReview.resolve.duplicateLine', { time })}
      </div>
    )
  }

  // ===== 已处理：结果 + 对照 + 恢复 =====
  if (!pending) {
    return (
      <>
        <div className="atr-detail-body">
          <section className="atr-section">{compareTable ?? rawLine}</section>
          {trace?.edits.length ? (
            <section className="atr-section">
              <strong>{t('attendanceReview.resolve.editTrail')}</strong>
              {trace.edits.map((edit) => (
                <div key={`${edit.punchType}-${edit.at}`}>
                  {t('attendanceReview.resolve.editTrailLine', {
                    punch: edit.punchType === 'ClockIn' ? t('attendanceReview.resolve.clockIn') : t('attendanceReview.resolve.clockOut'),
                    from: edit.originalTime ?? t('attendanceReview.resolve.notPunched'),
                    to: edit.time,
                  })}
                  <div className="atr-muted atr-small">
                    {[edit.byName, dayjs(edit.at).format('MM-DD HH:mm'), edit.reason].filter(Boolean).join(' · ')}
                  </div>
                </div>
              ))}
            </section>
          ) : null}
          <section className="atr-section">
            <strong>{t('attendanceReview.detail.reviewResult')}</strong>
            <div>
              {approval.resolution ? t(`attendanceReview.resolution.${approval.resolution}`) : t(`attendanceReview.status.${approval.reviewStatus}`)}
              {approval.reviewerName ? ` · ${approval.reviewerName}` : ''}
              {approval.reviewedAt ? ` · ${dayjs(approval.reviewedAt).format('YYYY-MM-DD HH:mm')}` : ''}
            </div>
            {approval.reviewRemark ? <div className="atr-muted">{approval.reviewRemark}</div> : null}
            {trace?.canRestore && canAdjust ? (
              <Popconfirm title={t('attendanceReview.resolve.restoreConfirm')} onConfirm={() => void restore()}>
                <Button className="atr-restore" icon={<UndoOutlined />} loading={submitting}>{t('attendanceReview.resolve.restore')}</Button>
              </Popconfirm>
            ) : null}
          </section>
        </div>
        <div className="atr-detail-foot">{props.previousButton}{props.nextButton}</div>
      </>
    )
  }

  const editLabel = isMissing
    ? t('attendanceReview.resolve.saveClockOut', { end: times.clockOut ? paidText(times.clockOut) : '--' })
    : t('attendanceReview.resolve.saveRange', {
      start: times.clockIn ? paidText(times.clockIn) : '--',
      end: times.clockOut ? paidText(times.clockOut) : '--',
    })
  const primaryLabel = mode === 'edit'
    ? editLabel
    : mode === 'sick'
      ? t('attendanceReview.resolve.saveSick', { hours: hoursText(sick?.minutes ?? 0) })
      : isNoShow ? t('attendanceReview.resolve.confirmNoShow') : t('attendanceReview.resolve.byPunch')
  const reasonRequired = mode !== 'confirm'

  return (
    <>
      <div className="atr-detail-body">
        {props.lockedNotice}
        {isMissing ? (
          <section className="atr-section">
            {compareTable}
            <div className="atr-muted atr-small">
              {scheduleEnd ? t('attendanceReview.resolve.clockOutHint', { end: scheduleEnd }) : null}
              {firstIn && paidText(firstIn) !== firstIn
                ? ` ${t('attendanceReview.resolve.earlyHint', { time: firstIn, start: scheduleStart })}`
                : null}
            </div>
          </section>
        ) : (
          <section className="atr-section">
            {rawLine}
            {renderNotice()}
            {renderOptions()}
          </section>
        )}
        {adjustLocked ? (
          <Alert type="info" showIcon className="atr-inline-alert" message={t('attendanceReview.resolve.adjustPermissionRequired')} />
        ) : null}
        <section className="atr-section">
          <div className="atr-section-head">
            <strong>
              {t('attendanceReview.resolve.reason')}
              {reasonRequired ? <span className="atr-required"> *</span> : null}
            </strong>
            {reasonRequired ? null : <span className="atr-muted">{t('attendanceReview.resolve.optional')}</span>}
          </div>
          <Input.TextArea
            rows={2}
            maxLength={REASON_MAX_LENGTH}
            value={reason}
            disabled={!editable || (isMissing && adjustLocked)}
            placeholder={t('attendanceReview.resolve.reasonPlaceholder')}
            onChange={(event) => setReason(event.target.value)}
          />
        </section>
        {unchanged ? <div className="atr-muted atr-small">{t('attendanceReview.resolve.unchanged')}</div> : renderPaidChange()}
      </div>
      <div className="atr-detail-foot">
        {props.previousButton}
        <Space>
          {isMissing ? (
            <Button danger disabled={!canEdit} loading={submitting} onClick={excludeSegment}>{t('attendanceReview.resolve.exclude')}</Button>
          ) : null}
          <Button
            type="primary"
            loading={submitting}
            disabled={!editable || (mode !== 'confirm' && (!canAdjust || preview.status !== 'ready'))}
            onClick={save}
          >
            {primaryLabel}
          </Button>
        </Space>
      </div>
    </>
  )
}
