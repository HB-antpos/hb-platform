import type { AttendanceLocationAnomalyDto, AttendanceStoreWithoutLocationDto } from '../../../types/storeLocation'

/** 与后端 AttendanceReactService.LocationAnomalies 的上限一致（含首尾两天）。 */
export const LOCATION_ANOMALY_MAX_DAYS = 93

export function isLocationAnomalyRangeTooLong(dayDiff: number) {
  return dayDiff + 1 > LOCATION_ANOMALY_MAX_DAYS
}

/** 不到 1 公里按米，再远按公里（一位小数）。 */
export function distanceParts(meters: number): { unit: 'meters' | 'kilometers'; value: string } {
  return meters < 1000
    ? { unit: 'meters', value: String(meters) }
    : { unit: 'kilometers', value: (meters / 1000).toFixed(1) }
}

export function storeDisplayName(store: Pick<AttendanceStoreWithoutLocationDto, 'storeCode' | 'storeName'>) {
  return store.storeName?.trim() || store.storeCode
}

export function employeeDisplayName(item: Pick<AttendanceLocationAnomalyDto, 'employeeName'>) {
  return item.employeeName?.trim() || '--'
}
