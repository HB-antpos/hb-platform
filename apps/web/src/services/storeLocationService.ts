import type { ApiResponse } from '../types/api'
import type {
  AttendanceLocationAnomalyQuery,
  AttendanceLocationAnomalyReportDto,
  StoreCoordinate,
  StoreLocationDto,
} from '../types/storeLocation'
import request, { unwrapApiData } from '../utils/request'

const STORE_LOCATIONS_ENDPOINT = '/api/stores/locations'

/** 已设置位置的分店；没设置的不在返回里。 */
export async function getStoreLocations(): Promise<StoreLocationDto[]> {
  const response = await request.get<ApiResponse<StoreLocationDto[]>>(STORE_LOCATIONS_ENDPOINT)
  return unwrapApiData(response) ?? []
}

export async function setStoreLocation(storeGuid: string, coordinate: StoreCoordinate): Promise<StoreLocationDto> {
  const response = await request.put<ApiResponse<StoreLocationDto>>(
    `${STORE_LOCATIONS_ENDPOINT}/${encodeURIComponent(storeGuid)}`,
    { latitude: coordinate.latitude, longitude: coordinate.longitude },
  )
  return unwrapApiData(response)
}

export async function clearStoreLocation(storeGuid: string): Promise<void> {
  const response = await request.delete<ApiResponse<boolean>>(
    `${STORE_LOCATIONS_ENDPOINT}/${encodeURIComponent(storeGuid)}`,
  )
  unwrapApiData(response)
}

export async function getAttendanceLocationAnomalies(
  query: AttendanceLocationAnomalyQuery,
): Promise<AttendanceLocationAnomalyReportDto> {
  const response = await request.get<ApiResponse<AttendanceLocationAnomalyReportDto>>(
    '/api/react/v1/attendance/location-anomalies',
    { params: { ...query } },
  )
  return unwrapApiData(response)
}
