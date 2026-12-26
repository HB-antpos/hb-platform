import { LockOutlined, UndoOutlined } from '@ant-design/icons'
import { Alert, Button, Input, Popconfirm, Space, Spin, message } from 'antd'
import dayjs from 'dayjs'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  getAttendanceWeeklyMakeups,
  restoreAttendanceWorkTime,
  reviewAttendanceApproval,
} from '../../../services/attendancePayrollService'
import type { AttendanceMakeupDayDto, AttendanceWeeklyMakeupDto } from '../../../types/attendancePayroll'
import type { AttendanceApprovalDto } from '../../../types/scheduleAttendance'
import { isAttendanceErrorCode } from '../AttendancePayroll/managerOvertimeLogic'
import { manualEntryErrorText } from '../AttendancePayroll/manualEntryLogic'
import { formatHours } from '../AttendancePayroll/payrollLogic'
import { buildMakeupBars, pairRawPunches, summarizeMakeup } from './workTimeResolveLogic'

interface WeeklyMakeupDetailProps {
  approval: AttendanceApprovalDto
  editable: boolean
  canAdjust: boolean
  lockedNotice?: ReactNode
  previousButton: ReactNode
  nextButton: ReactNode
  onHandled: (approvalGuid: string) => void
  onReload: () => void
}

/** 整周补工时：按天列出缺多少、能补多少，由店长批准或不补。父组件用 key=approvalGuid 重置。 */
export default function WeeklyMakeupDetail(props: WeeklyMakeupDetailProps) {
  const { approval, editable, canAdjust } = props
  const { t } = useTranslation()
  const pending = approval.reviewStatus === 'Pending'
  const [week, setWeek] = useState<AttendanceWeeklyMakeupDto | null>(null)
  const [loadError, setLoadError] = useState('')
  const [loadNonce, setLoadNonce] = useState(0)
  const [remark, setRemark] = useState('')
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    if (!approval.makeupWeekStart) return undefined
    let cancelled = false
    setLoadError('')
    getAttendanceWeeklyMakeups({ storeCode: approval.storeCode, userGuid: approval.applicantUserGuid, weekStart: approval.makeupWeekStart, weeks: 1 })
      .then((list) => {
        if (!cancelled) setWeek(list.find((item) => item.weekStart === approval.makeupWeekStart) ?? null)
      })
      .catch((error: unknown) => {
        if (!cancelled) setLoadError(manualEntryErrorText(error, t('attendanceReview.makeup.loadFailed')))
      })
    return () => {
      cancelled = true
    }
  }, [approval.applicantUserGuid, approval.makeupWeekStart, approval.storeCode, loadNonce, t])

  const totals = useMemo(() => (week ? summarizeMakeup(week) : null), [week])
  const hoursText = (minutes: number) => t('attendanceReview.hoursValue', { value: formatHours(minutes / 60, '0') })
  const weekday = (date: string) => t(`attendanceReview.weekdayShort.${dayjs(date).day()}`)

  const review = async (action: 'approve' | 'reject') => {
    setSubmitting(true)
    try {
      await reviewAttendanceApproval(approval.approvalGuid, action, { reviewRemark: remark.trim() || undefined })
      message.success(action === 'approve' ? t('attendanceReview.makeup.approved') : t('attendanceReview.makeup.declined'))
      props.onHandled(approval.approvalGuid)
    } catch (error) {
      message.error(manualEntryErrorText(error, t('attendanceReview.messages.reviewFailed')))
      // 合计刚变过、不够了或还有没处理完的：重取这一周，让店长按新数字再看
      if (['MAKEUP_BLOCKED', 'MAKEUP_CHANGED', 'MAKEUP_NOT_ENOUGH'].some((code) => isAttendanceErrorCode(error, code))) {
        setLoadNonce((value) => value + 1)
      } else if (isAttendanceErrorCode(error, 'APPROVAL_ALREADY_REVIEWED')) {
        props.onReload()
      }
    } finally {
      setSubmitting(false)
    }
  }

  const reopen = async () => {
    setSubmitting(true)
    try {
      await restoreAttendanceWorkTime({ approvalGuid: approval.approvalGuid })
      message.success(t('attendanceReview.makeup.reopened'))
      props.onReload()
    } catch (error) {
      message.error(manualEntryErrorText(error, t('attendanceReview.messages.reviewFailed')))
    } finally {
      setSubmitting(false)
    }
  }

  const dayNote = (day: AttendanceMakeupDayDto) => {
    if (!day.isCompleted) return t('attendanceReview.makeup.notCompleted')
    const notes = [
      day.lateMinutes ? t('attendanceReview.makeup.late', { minutes: day.lateMinutes }) : '',
      day.earlyLeaveMinutes ? t('attendanceReview.makeup.earlyLeave', { minutes: day.earlyLeaveMinutes }) : '',
      day.earlyArrivalMinutes ? t('attendanceReview.makeup.earlyArrival', { minutes: day.earlyArrivalMinutes }) : '',
      day.lateDepartureMinutes ? t('attendanceReview.makeup.lateDeparture', { minutes: day.lateDepartureMinutes }) : '',
      day.usedByOvertimeMinutes ? t('attendanceReview.makeup.usedByOvertime', { minutes: day.usedByOvertimeMinutes }) : '',
    ].filter(Boolean)
    return notes.length ? notes.join('；') : t('attendanceReview.makeup.onTime')
  }

  const renderWeek = () => {
    if (loadError) {
      return <Alert type="error" showIcon message={loadError} action={<Button size="small" onClick={() => setLoadNonce((value) => value + 1)}>{t('attendanceReview.makeup.retry')}</Button>} />
    }
    if (!week || !totals) return <div className="atr-makeup-loading"><Spin /></div>
    return (
      <>
        {pending && week.blockers.length ? (
          <Alert
            type="warning"
            showIcon
            className="atr-inline-alert"
            message={t('attendanceReview.makeup.blocked', { count: week.blockers.length })}
            description={week.blockers
              .map((blocker) => `${dayjs(blocker.workDate).format('MM-DD')} ${t(`attendanceReview.category.${blocker.sourceType}`)}`)
              .join('；')}
          />
        ) : null}
        <table className="atr-makeup-table">
          <thead>
            <tr>
              <th>{t('attendanceReview.makeup.day')}</th>
              <th><LockOutlined /> {t('attendanceReview.resolve.rawPunches')}</th>
              <th className="atr-num">{t('attendanceReview.makeup.short')}</th>
              <th className="atr-num">{t('attendanceReview.makeup.available')}</th>
            </tr>
          </thead>
          <tbody>
            {week.days.map((day) => (
              <tr key={day.scheduleGuid}>
                <td>
                  <div>{weekday(day.workDate)} {dayjs(day.workDate).format('MM-DD')}</div>
                  <div className="atr-muted atr-small">{day.scheduleStart}—{day.scheduleEnd}</div>
                </td>
                <td>
                  <div>
                    {pairRawPunches(day.rawPunches)
                      .map((pair) => `${pair.clockIn ?? t('attendanceReview.resolve.notPunched')} — ${pair.clockOut ?? t('attendanceReview.resolve.notPunched')}`)
                      .join('；') || t('attendanceReview.resolve.notPunched')}
                  </div>
                  <div className="atr-makeup-track" aria-hidden="true">
                    {buildMakeupBars(day).map((bar, index) => (
                      <span key={index} className={`atr-makeup-bar atr-makeup-${bar.kind}`} style={{ left: `${bar.left}%`, width: `${bar.width}%` }} />
                    ))}
                  </div>
                  <div className="atr-muted atr-small">{dayNote(day)}</div>
                </td>
                <td className="atr-num atr-makeup-short-text">{day.isCompleted && day.shortMinutes ? day.shortMinutes : '—'}</td>
                <td className="atr-num atr-makeup-available-text">{day.isCompleted && day.availableMinutes ? day.availableMinutes : '—'}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={2}>{t('attendanceReview.makeup.total')}</td>
              <td className="atr-num atr-makeup-short-text">{week.shortMinutes}</td>
              <td className="atr-num atr-makeup-available-text">{week.availableMinutes}</td>
            </tr>
          </tfoot>
        </table>
        <div className="atr-makeup-legend">
          <span><i className="atr-makeup-work" />{t('attendanceReview.makeup.legendWork')}</span>
          <span><i className="atr-makeup-short" />{t('attendanceReview.makeup.legendShort')}</span>
          <span><i className="atr-makeup-available" />{t('attendanceReview.makeup.legendAvailable')}</span>
          <span><i className="atr-makeup-overtime" />{t('attendanceReview.makeup.legendOvertime')}</span>
        </div>
        <section className="atr-section atr-makeup-sum">
          <strong>{t('attendanceReview.makeup.weekTotal')}</strong>
          <div>{t('attendanceReview.makeup.shortLine', { late: totals.late, earlyLeave: totals.earlyLeave, total: week.shortMinutes })}</div>
          <div>
            {t('attendanceReview.makeup.availableLine', { earlyArrival: totals.earlyArrival, lateDeparture: totals.lateDeparture })}
            {totals.usedByOvertime ? t('attendanceReview.makeup.availableOvertime', { minutes: totals.usedByOvertime }) : ''}
            {t('attendanceReview.makeup.availableTotal', { total: week.availableMinutes })}
          </div>
          <div className={totals.enough ? 'atr-makeup-enough' : 'atr-makeup-not-enough'}>
            {totals.enough
              ? t('attendanceReview.makeup.enough', { available: week.availableMinutes, short: week.shortMinutes })
              : week.availableMinutes === week.shortMinutes
                ? t('attendanceReview.makeup.equal')
                : t('attendanceReview.makeup.notEnough', { available: week.availableMinutes, short: week.shortMinutes })}
          </div>
          {totals.enough ? <div className="atr-muted atr-small">{t('attendanceReview.makeup.leftover', { minutes: totals.leftover })}</div> : null}
          <div className="atr-paid-change">
            <span>{t('attendanceReview.makeup.weekPaid')}</span>
            <strong>{hoursText(week.paidMinutesBefore)} → {hoursText(week.paidMinutesAfter)}</strong>
          </div>
          <div className="atr-muted atr-small">{t('attendanceReview.makeup.recordKept')}</div>
        </section>
      </>
    )
  }

  const canApprove = editable && Boolean(week && totals?.enough && week.blockers.length === 0)

  return (
    <>
      <div className="atr-detail-body">
        {props.lockedNotice}
        {/* 批准后打卡或加班又变了，系统退回待审并写明原因 */}
        {pending && approval.reviewRemark ? <Alert type="warning" showIcon className="atr-inline-alert" message={approval.reviewRemark} /> : null}
        <section className="atr-section">{renderWeek()}</section>
        {pending ? (
          <section className="atr-section">
            <div className="atr-section-head">
              <strong>{t('attendanceReview.detail.remark')}</strong>
              <span className="atr-muted">{t('attendanceReview.resolve.optional')}</span>
            </div>
            <Input.TextArea rows={2} maxLength={400} value={remark} disabled={!editable} onChange={(event) => setRemark(event.target.value)} />
          </section>
        ) : (
          <section className="atr-section">
            <strong>{t('attendanceReview.detail.reviewResult')}</strong>
            <div>
              {approval.resolution ? t(`attendanceReview.resolution.${approval.resolution}`) : t(`attendanceReview.status.${approval.reviewStatus}`)}
              {approval.reviewerName ? ` · ${approval.reviewerName}` : ''}
              {approval.reviewedAt ? ` · ${dayjs(approval.reviewedAt).format('YYYY-MM-DD HH:mm')}` : ''}
            </div>
            {approval.reviewRemark ? <div className="atr-muted">{approval.reviewRemark}</div> : null}
            {canAdjust && (approval.reviewStatus === 'Approved' || approval.reviewStatus === 'Rejected') ? (
              <Popconfirm title={t('attendanceReview.makeup.reopenConfirm')} onConfirm={() => void reopen()}>
                <Button className="atr-restore" icon={<UndoOutlined />} loading={submitting}>{t('attendanceReview.makeup.reopen')}</Button>
              </Popconfirm>
            ) : null}
          </section>
        )}
      </div>
      <div className="atr-detail-foot">
        {props.previousButton}
        {pending ? (
          <Space>
            <Button disabled={!editable} loading={submitting} onClick={() => void review('reject')}>{t('attendanceReview.makeup.decline')}</Button>
            <Button type="primary" disabled={!canApprove} loading={submitting} onClick={() => void review('approve')}>
              {t('attendanceReview.makeup.approve', { minutes: week?.makeupMinutes || week?.shortMinutes || approval.makeupMinutes || 0 })}
            </Button>
          </Space>
        ) : props.nextButton}
      </div>
    </>
  )
}
