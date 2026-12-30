import dayjs from 'dayjs'
import type {
  AttendanceLatenessRecordDto,
  AttendanceLatenessReportDto,
  AttendanceLatenessWeekDto,
} from '../../../types/attendancePayroll'

/** 超过宽限的迟到、早退：上面的明细表和次数只算这些，几分钟的另外列。 */
export function summarizeLateness(records: readonly AttendanceLatenessRecordDto[]) {
  const major = records.filter((record) => !record.isMinor)
  return {
    records: major,
    lateCount: major.filter((record) => !record.isEarlyLeave).length,
    earlyLeaveCount: major.filter((record) => record.isEarlyLeave).length,
  }
}

export interface MinorWeekRow {
  week: AttendanceLatenessWeekDto
  /** 所选日期范围内的逐次记录；次数按整周算，可能比这里多。 */
  records: AttendanceLatenessRecordDto[]
}

/** 有小迟到或小早退的「员工 × 周」，附上逐次记录。 */
export function minorWeeksOf(report: AttendanceLatenessReportDto | null, userGuid?: string): MinorWeekRow[] {
  if (!report) return []
  return report.weeks
    .filter((week) => (!userGuid || week.userGuid === userGuid) && week.minorLateCount + week.minorEarlyLeaveCount > 0)
    .map((week) => {
      const weekEnd = dayjs(week.weekStart).add(6, 'day').format('YYYY-MM-DD')
      return {
        week,
        records: report.records.filter((record) => record.isMinor
          && record.userGuid === week.userGuid
          && record.storeCode === week.storeCode
          && record.workDate >= week.weekStart
          && record.workDate <= weekEnd),
      }
    })
}
