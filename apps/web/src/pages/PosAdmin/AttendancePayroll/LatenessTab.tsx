import { LockOutlined } from '@ant-design/icons'
import { DatePicker, Empty, Select, Space, Spin, Tag } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import type { Dayjs } from 'dayjs'
import dayjs from 'dayjs'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { MeasuredTable } from '../../../components/MeasuredTable'
import { getAttendanceLatenessReport } from '../../../services/attendancePayrollService'
import type { AttendanceLatenessRecordDto, AttendanceLatenessReportDto } from '../../../types/attendancePayroll'
import { minorWeeksOf, summarizeLateness, type MinorWeekRow } from './latenessLogic'
import { manualEntryErrorText } from './manualEntryLogic'
import { periodEnd } from './payrollLogic'

interface LatenessTabProps {
  storeCode?: string
  periodStart?: string
  weeks: 1 | 2
}

/** 迟到早退记录：按当时的排班和原始打卡记下，补工时、改计入工时、改排班都不会改它。只看，不能改。 */
export default function LatenessTab({ storeCode, periodStart, weeks }: LatenessTabProps) {
  const { t } = useTranslation()
  // 默认看所选的一期；自己选过日期就按自己选的，换一期再回到默认
  const [customRange, setCustomRange] = useState<[string, string] | null>(null)
  const [userGuid, setUserGuid] = useState<string>()
  const [report, setReport] = useState<AttendanceLatenessReportDto | null>(null)
  const [error, setError] = useState('')
  useEffect(() => setCustomRange(null), [periodStart, weeks])
  useEffect(() => setUserGuid(undefined), [storeCode])

  const fromDate = customRange?.[0] ?? periodStart
  const toDate = customRange?.[1] ?? (periodStart ? periodEnd(periodStart, weeks) : undefined)
  useEffect(() => {
    if (!storeCode || !fromDate || !toDate) return undefined
    let cancelled = false
    setReport(null)
    setError('')
    getAttendanceLatenessReport({ storeCode, fromDate, toDate })
      .then((data) => {
        if (!cancelled) setReport(data)
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(manualEntryErrorText(reason, t('attendancePayroll.messages.loadFailed')))
      })
    return () => {
      cancelled = true
    }
  }, [fromDate, storeCode, t, toDate])

  const employeeOptions = useMemo(() => {
    const names = new Map<string, string>()
    for (const item of [...(report?.records ?? []), ...(report?.weeks ?? [])]) names.set(item.userGuid, item.userName ?? '—')
    return [...names].map(([value, label]) => ({ value, label })).sort((left, right) => left.label.localeCompare(right.label))
  }, [report])
  const records = useMemo(
    () => (report?.records ?? []).filter((record) => !userGuid || record.userGuid === userGuid),
    [report, userGuid],
  )
  const summary = useMemo(() => summarizeLateness(records), [records])
  const minorWeeks = useMemo(() => minorWeeksOf(report, userGuid), [report, userGuid])

  const typeTag = (record: AttendanceLatenessRecordDto) => (
    <Tag color={record.isEarlyLeave ? 'purple' : 'orange'}>
      {record.isEarlyLeave ? t('attendancePayroll.lateness.earlyLeave') : t('attendancePayroll.lateness.late')}
    </Tag>
  )
  const dayText = (date: string) => t('attendancePayroll.cellDetail.subtitle', {
    weekday: t(`attendancePayroll.weekdayShort.${dayjs(date).day()}`),
    date: dayjs(date).format('MM-DD'),
  })
  const columns: ColumnsType<AttendanceLatenessRecordDto> = [
    { title: t('attendancePayroll.hours.employee'), key: 'employee', render: (_, record) => record.userName ?? '—' },
    { title: t('attendancePayroll.lateness.date'), key: 'date', render: (_, record) => dayText(record.workDate) },
    { title: t('attendancePayroll.lateness.type'), key: 'type', render: (_, record) => typeTag(record) },
    {
      title: t('attendancePayroll.lateness.schedule'),
      key: 'schedule',
      render: (_, record) => (
        <div>
          {record.scheduleStart}—{record.scheduleEnd}
          {record.isBackfilled ? <div className="atp-muted">{t('attendancePayroll.lateness.backfilled')}</div> : null}
        </div>
      ),
    },
    { title: <><LockOutlined /> {t('attendancePayroll.workTime.raw')}</>, key: 'punch', render: (_, record) => record.punchTime },
    { title: t('attendancePayroll.lateness.duration'), key: 'minutes', render: (_, record) => t('attendancePayroll.makeup.minutes', { value: record.minutes }) },
    {
      title: t('attendancePayroll.lateness.outcome'),
      key: 'outcome',
      render: (_, record) => (
        <div>
          {t(`attendancePayroll.lateness.outcomes.${record.outcome}`)}
          {record.outcome === 'Corrected' && (record.correctedByName || record.correctionReason)
            ? <div className="atp-muted">{[record.correctedByName, record.correctionReason].filter(Boolean).join(' · ')}</div>
            : null}
        </div>
      ),
    },
  ]
  const countMinutes = (count: number, value: number) => (count ? t('attendancePayroll.lateness.countMinutes', { count, minutes: value }) : '—')
  const minorColumns: ColumnsType<MinorWeekRow> = [
    {
      title: t('attendancePayroll.hours.employee'),
      key: 'employee',
      render: (_, row) => (
        <div>
          <Space size={6} wrap>
            {row.week.userName ?? '—'}
            {row.week.isFrequentMinorLate ? <Tag color="gold">{t('attendancePayroll.lateness.frequentLate')}</Tag> : null}
            {row.week.isFrequentMinorEarlyLeave ? <Tag color="gold">{t('attendancePayroll.lateness.frequentEarlyLeave')}</Tag> : null}
          </Space>
          <div className="atp-muted">{dayjs(row.week.weekStart).format('MM-DD')} ~ {dayjs(row.week.weekStart).add(6, 'day').format('MM-DD')}</div>
        </div>
      ),
    },
    { title: t('attendancePayroll.lateness.minorLate'), key: 'late', render: (_, row) => countMinutes(row.week.minorLateCount, row.week.minorLateMinutes) },
    { title: t('attendancePayroll.lateness.minorEarlyLeave'), key: 'earlyLeave', render: (_, row) => countMinutes(row.week.minorEarlyLeaveCount, row.week.minorEarlyLeaveMinutes) },
    {
      title: <><LockOutlined /> {t('attendancePayroll.workTime.raw')}</>,
      key: 'details',
      render: (_, row) => row.records.map((record) => (
        <div key={record.recordGuid}>
          {dayText(record.workDate)} {record.punchTime}
          <span className="atp-muted"> {record.isEarlyLeave
            ? t('attendancePayroll.lateness.earlyLeaveMinutes', { minutes: record.minutes })
            : t('attendancePayroll.lateness.lateMinutes', { minutes: record.minutes })}</span>
        </div>
      )),
    },
  ]

  return (
    <div className="atp-stack">
      <Space wrap size={12}>
        <DatePicker.RangePicker
          allowClear={false}
          value={fromDate && toDate ? [dayjs(fromDate), dayjs(toDate)] : null}
          onChange={(value) => {
            const [from, to] = (value ?? []) as (Dayjs | null)[]
            if (from && to) setCustomRange([from.format('YYYY-MM-DD'), to.format('YYYY-MM-DD')])
          }}
        />
        <Select
          allowClear
          showSearch
          optionFilterProp="label"
          style={{ minWidth: 180 }}
          placeholder={t('attendancePayroll.lateness.allEmployees')}
          options={employeeOptions}
          value={userGuid}
          onChange={setUserGuid}
        />
        {report ? <strong>{t('attendancePayroll.lateness.summary', { late: summary.lateCount, earlyLeave: summary.earlyLeaveCount })}</strong> : null}
      </Space>
      {error ? <Empty description={error} /> : !report ? <div className="atp-loading"><Spin /></div> : (
        <>
          <div className="atp-tab-note">{t('attendancePayroll.lateness.rule')}</div>
          <MeasuredTable
            metricId="pos-admin.attendance-payroll.lateness-records"
            rowKey="recordGuid"
            size="middle"
            columns={columns}
            dataSource={summary.records}
            pagination={{ pageSize: 50, hideOnSinglePage: true, showSizeChanger: false }}
            scroll={{ x: 860 }}
            locale={{ emptyText: <Empty description={t('attendancePayroll.lateness.empty')} /> }}
          />
          <div>
            <strong>{t('attendancePayroll.lateness.minorTitle')}</strong>
            <div className="atp-tab-note">{t('attendancePayroll.lateness.minorRule', { count: report.frequentMinorCount })}</div>
          </div>
          <MeasuredTable
            metricId="pos-admin.attendance-payroll.minor-lateness"
            rowKey={(row) => `${row.week.userGuid}|${row.week.weekStart}`}
            size="middle"
            columns={minorColumns}
            dataSource={minorWeeks}
            pagination={false}
            scroll={{ x: 760 }}
            locale={{ emptyText: <Empty description={t('attendancePayroll.lateness.minorEmpty')} /> }}
          />
        </>
      )}
    </div>
  )
}
