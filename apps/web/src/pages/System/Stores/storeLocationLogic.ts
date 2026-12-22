import type { StoreCoordinate } from '../../../types/storeLocation'

/** 与后端 StoreLocationService 的允许范围一致：分店都在澳大利亚，用来拦住经纬度填反、漏写负号。 */
export const STORE_LOCATION_BOUNDS = {
  minLatitude: -44,
  maxLatitude: -10,
  minLongitude: 112,
  maxLongitude: 154,
} as const

/** 与后端 AttendancePunchLocationEvaluator.ThresholdMeters 一致，只用来在地图上画范围圈。 */
export const PUNCH_DISTANCE_THRESHOLD_METERS = 200

export type CoordinateParseResult =
  | { ok: true; coordinate: StoreCoordinate }
  | { ok: false; reason: 'format' | 'swapped' | 'outOfRange' }

function isInBounds(latitude: number, longitude: number) {
  return latitude >= STORE_LOCATION_BOUNDS.minLatitude
    && latitude <= STORE_LOCATION_BOUNDS.maxLatitude
    && longitude >= STORE_LOCATION_BOUNDS.minLongitude
    && longitude <= STORE_LOCATION_BOUNDS.maxLongitude
}

/** 解析「纬度, 经度」。Google Maps 右键复制出来就是这个格式，两侧可能带括号。 */
export function parseCoordinateText(text: string): CoordinateParseResult {
  const match = /^\(?\s*([+-]?\d{1,3}(?:\.\d+)?)\s*[,，\s]\s*([+-]?\d{1,3}(?:\.\d+)?)\s*\)?$/.exec(text.trim())
  if (!match) return { ok: false, reason: 'format' }

  const latitude = Number(match[1])
  const longitude = Number(match[2])
  if (isInBounds(latitude, longitude)) return { ok: true, coordinate: { latitude, longitude } }
  return { ok: false, reason: isInBounds(longitude, latitude) ? 'swapped' : 'outOfRange' }
}

/** 6 位小数约 0.1 米，足够判断 200 米。 */
export function formatCoordinate(coordinate: StoreCoordinate) {
  return `${coordinate.latitude.toFixed(6)}, ${coordinate.longitude.toFixed(6)}`
}
