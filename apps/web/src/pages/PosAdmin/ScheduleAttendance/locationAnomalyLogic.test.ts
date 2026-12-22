import { readFileSync } from 'node:fs'
import path from 'node:path'
import { PUNCH_DISTANCE_THRESHOLD_METERS, STORE_LOCATION_BOUNDS } from '../../System/Stores/storeLocationLogic'
import {
  LOCATION_ANOMALY_MAX_DAYS,
  distanceParts,
  employeeDisplayName,
  isLocationAnomalyRangeTooLong,
  storeDisplayName,
} from './locationAnomalyLogic'

function assertEqual<T>(actual: T, expected: T, message: string) {
  if (actual !== expected) throw new Error(`${message}. Expected: ${String(expected)}, received: ${String(actual)}`)
}

const text = (meters: number) => Object.values(distanceParts(meters)).join(':')
assertEqual(text(201), 'meters:201', '刚超过 200 米按米显示')
assertEqual(text(999), 'meters:999', '不到 1 公里按米')
assertEqual(text(1000), 'kilometers:1.0', '1 公里起按公里')
assertEqual(text(12345), 'kilometers:12.3', '公里保留一位小数')

// 首尾两天都算在内
assertEqual(isLocationAnomalyRangeTooLong(LOCATION_ANOMALY_MAX_DAYS - 1), false, '正好 93 天可以查')
assertEqual(isLocationAnomalyRangeTooLong(LOCATION_ANOMALY_MAX_DAYS), true, '94 天不可以')

assertEqual(storeDisplayName({ storeCode: '1002', storeName: ' ' }), '1002', '没有店名时显示代码')
assertEqual(employeeDisplayName({ employeeName: null }), '--', '查不到姓名时显示占位')

// 前端的阈值、范围、天数上限都是后端常量的副本，改一边忘了另一边要报错
const backend = (file: string) => readFileSync(path.resolve(process.cwd(), '../../services/backend/BlazorApp.Api/Services', file), 'utf8')
const readNumber = (source: string, name: string) => Number(new RegExp(`\\b${name}\\s*=\\s*(-?[\\d.]+)`).exec(source)?.[1])
assertEqual(
  readNumber(backend('Attendance/AttendancePunchLocationEvaluator.cs'), 'ThresholdMeters'),
  PUNCH_DISTANCE_THRESHOLD_METERS,
  '异常距离与后端一致',
)
assertEqual(
  readNumber(backend('React/AttendanceReactService.LocationAnomalies.cs'), 'LocationAnomalyMaxDays'),
  LOCATION_ANOMALY_MAX_DAYS,
  '最长天数与后端一致',
)
const locationService = backend('StoreLocations/StoreLocationService.cs')
assertEqual(readNumber(locationService, 'MinLatitude'), STORE_LOCATION_BOUNDS.minLatitude, '最小纬度与后端一致')
assertEqual(readNumber(locationService, 'MaxLatitude'), STORE_LOCATION_BOUNDS.maxLatitude, '最大纬度与后端一致')
assertEqual(readNumber(locationService, 'MinLongitude'), STORE_LOCATION_BOUNDS.minLongitude, '最小经度与后端一致')
assertEqual(readNumber(locationService, 'MaxLongitude'), STORE_LOCATION_BOUNDS.maxLongitude, '最大经度与后端一致')

console.log('locationAnomalyLogic.test.ts passed')
