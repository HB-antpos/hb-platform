import { Button, Empty, Spin, Tag } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import dayjs from 'dayjs'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { MeasuredTable } from '../../../components/MeasuredTable'
import { getAttendanceWeeklyMakeups } from '../../../services/attendancePayrollService'
import type { AttendanceWeeklyMakeupDto, AttendanceWeeklyMakeupStatus } from '../../../types/attendancePayroll'
import { summarizeMakeup } from '../AttendanceReview/workTimeResolveLogic'
import { manualEntryErrorText } from './manualEntryLogic'

const STATUS_COLORS: Record<AttendanceWeeklyMakeupStatus, string> = {
  InProgress: 'blue',
  Pending: 'orange',
  Approved: 'green',
  Declined: 'default',
  NotEnough: 'default',
  Equal: 'default',
  NotStarted: 'default',
  Locked: 'default',
}

interface PeriodTabProps {
  storeCode?: string
  periodStart?: string
  weeks: 1 | 2
}

/** 每周补工时：每人每周一行，迟到早退合计与可以补的分钟、处理结果。审核在考勤审核里做。 */
export default function WeeklyMakeupTab({ storeCode, periodStart, weeks }: PeriodTabProps) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [rows, setRows] = useState<AttendanceWeeklyMakeupDto[] | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!storeCode || !periodStart) return undefined
    let cancelled = false
    setRows(null)
    setError('')
    getAttendanceWeeklyMakeups({ storeCode, weekStart: periodStart, weeks })
      .then((list) => {
        if (!cancelled) setRows(list)
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(manualEntryErrorText(reason, t('attendancePayroll.messages.loadFailed')))
      })
    return () => {
      cancelled = true
    }
  }, [periodStart, storeCode, t, weeks])

  const minutes = (value: number) => t('attendancePayroll.makeup.minutes', { value })
  const columns: ColumnsType<AttendanceWeeklyMakeupDto> = [
    {
      title: t('attendancePayroll.hours.employee'),
      key: 'employee',
      render: (_, row) => (
        <div>
          <div>{row.userName ?? '—'}</div>
          <div className="atp-muted">{dayjs(row.weekStart).format('MM-DD')} ~ {dayjs(row.weekStart).add(6, 'day').format('MM-DD')}</div>
        </div>
      ),
    },
    {
      title: t('attendancePayroll.makeup.short'),
      key: 'short',
      render: (_, row) => {
        const totals = summarizeMakeup(row)
        return (
          <div>
            <div>{minutes(row.shortMinutes)}</div>
            <div className="atp-muted">{t('attendancePayroll.makeup.shortParts', { late: totals.late, earlyLeave: totals.earlyLeave })}</div>
          </div>
        )
      },
    },
    { title: t('attendancePayroll.makeup.available'), key: 'available', render: (_, row) => minutes(row.availableMinutes) },
    {
      title: t('attendancePayroll.makeup.usedByOvertime'),
      key: 'overtime',
      render: (_, row) => {
        const used = summarizeMakeup(row).usedByOvertime
        return used ? minutes(used) : '—'
      },
    },
    {
      title: t('attendancePayroll.makeup.result'),
      key: 'result',
      render: (_, row) => (
        <div>
          <Tag color={STATUS_COLORS[row.status]}>{t(`attendancePayroll.makeup.status.${row.status}`, { minutes: row.makeupMinutes })}</Tag>
          {row.status === 'Pending' ? (
            <Button type="link" size="small" onClick={() => navigate('/pos-admin/schedule-attendance?tab=review')}>{t('attendancePayroll.hours.goReview')}</Button>
          ) : null}
          {row.reviewedByName || row.reviewRemark
            ? <div className="atp-muted">{[row.reviewedByName, row.reviewRemark].filter(Boolean).join(' · ')}</div>
            : null}
        </div>
      ),
    },
  ]

  if (error) return <Empty description={error} />
  if (!rows) return <div className="atp-loading"><Spin /></div>
  return (
    <div className="atp-stack">
      <div className="atp-tab-note">{t('attendancePayroll.makeup.rule')}</div>
      <MeasuredTable
        metricId="pos-admin.attendance-payroll.weekly-makeup"
        rowKey={(row) => `${row.userGuid}|${row.weekStart}`}
        size="middle"
        columns={columns}
        dataSource={rows}
        pagination={false}
        scroll={{ x: 760 }}
        locale={{ emptyText: <Empty description={t('attendancePayroll.makeup.empty')} /> }}
      />
    </div>
  )
}
