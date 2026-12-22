export interface StoreLocationDto {
  storeGuid: string
  latitude: number
  longitude: number
  updatedAtUtc?: string
  updatedBy?: string | null
}

export interface StoreCoordinate {
  latitude: number
  longitude: number
}

export interface AttendanceLocationAnomalyQuery {
  storeCode?: string
  /** YYYY-MM-DD，含当天。 */
  fromDate: string
  /** YYYY-MM-DD，含当天。 */
  toDate: string
}

export interface AttendanceStoreWithoutLocationDto {
  storeCode: string
  storeName?: string | null
  punchCount: number
}

export interface AttendanceLocationAnomalyDto {
  punchGuid: string
  storeCode: string
  storeName?: string | null
  userGuid: string
  employeeName?: string | null
  workDate: string
  punchType: string
  punchTimeLocal: string
  distanceMeters: number
  accuracyMeters?: number | null
  /** 扣掉定位误差后可能并没有超过阈值。 */
  isUncertain: boolean
  punchLatitude: number
  punchLongitude: number
  storeLatitude: number
  storeLongitude: number
}

export interface AttendanceLocationAnomalyReportDto {
  thresholdMeters: number
  checkedCount: number
  noLocationCount: number
  storesWithoutLocation: AttendanceStoreWithoutLocationDto[]
  items: AttendanceLocationAnomalyDto[]
}
