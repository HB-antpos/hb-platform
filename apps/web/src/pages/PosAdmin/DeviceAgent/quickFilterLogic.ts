import type { DeviceAgentDevice } from '../../../types/deviceAgent'
import { filterDeviceAgentBatteryAbnormal, getDeviceAgentBatteryMaxSeverity } from './batteryLogic'
import {
  DEVICE_AGENT_CASHIER_PACKAGE,
  findDeviceAgentApp,
  getDeviceAgentAppState,
  getDeviceAgentDeviceStatus,
  isDeviceAgentAttention,
} from './logic'
import { sortDeviceAgentLostFirst } from './lostLogic'

/** 设备管家页签的路径（与 routes.tsx 一致）：只有在这个页签上才同步地址栏。 */
export const DEVICE_AGENT_PATH = '/system/device-agent'

/**
 * 受管平板列表的「常用过滤」，一次只选一个。按钮从左到右就是这个顺序；已吊销单独放在最后。
 * - active：在管（没吊销）——默认，已吊销的历史记录不混进来；
 * - attention：需要关注（与标题里的数字同一口径，含吊销后丢失案件还开着的）；
 * - cashierUpgrade：收银 App 没装到目标版本（装不上、等升级时间段、还没轮到）；
 * - unlocked：平板报上来的锁机状态不是「已锁」（含策略没要求锁的）；
 * - lost：有开着的丢失案件（吊销了也算：案件还要人结）；
 * - stale：失联，超过 24 小时没上报；
 * - batteryAbnormal：有未结电池告警，告警在前、关注在后；
 * - revoked：已吊销，按吊销时间倒序。
 */
export const DEVICE_AGENT_QUICK_FILTERS = [
  'active',
  'attention',
  'cashierUpgrade',
  'unlocked',
  'lost',
  'stale',
  'batteryAbnormal',
  'revoked',
] as const

export type DeviceAgentQuickFilter = (typeof DEVICE_AGENT_QUICK_FILTERS)[number]

export const DEVICE_AGENT_DEFAULT_QUICK_FILTER: DeviceAgentQuickFilter = 'active'

export function isDeviceAgentQuickFilter(value: string | null | undefined): value is DeviceAgentQuickFilter {
  return (DEVICE_AGENT_QUICK_FILTERS as readonly string[]).includes(value ?? '')
}

export function matchesDeviceAgentQuickFilter(
  device: DeviceAgentDevice,
  filter: DeviceAgentQuickFilter,
  now = Date.now(),
): boolean {
  const revoked = Boolean(device.revokedAtUtc)
  switch (filter) {
    case 'active':
      return !revoked
    case 'attention':
      return isDeviceAgentAttention(device, now)
    case 'cashierUpgrade': {
      if (revoked) {
        return false
      }
      // 策略没管收银 App（unmanaged）或已是目标版本（upToDate）的不算。
      const state = getDeviceAgentAppState(findDeviceAgentApp(device, DEVICE_AGENT_CASHIER_PACKAGE))
      return state === 'failed' || state === 'waitingWindow' || state === 'pending'
    }
    case 'unlocked':
      // 旧版管家没报过锁机状态（null）：不知道锁没锁，不算进来。
      return !revoked && device.kioskState !== null && device.kioskState !== 'LOCKED'
    case 'lost':
      return Boolean(device.lostCase)
    case 'stale':
      // 总体状态里「已吊销」排在「失联」前面，吊销的不会算成失联。
      return getDeviceAgentDeviceStatus(device, now) === 'stale'
    case 'batteryAbnormal':
      return !revoked && getDeviceAgentBatteryMaxSeverity(device) > 0
    case 'revoked':
      return revoked
  }
}

/** 每个常用过滤下有几台（按传进来的列表算：调用方先按搜索框和门店筛好）。 */
export function countDeviceAgentQuickFilters(
  devices: DeviceAgentDevice[],
  now = Date.now(),
): Record<DeviceAgentQuickFilter, number> {
  const counts = Object.fromEntries(DEVICE_AGENT_QUICK_FILTERS.map((filter) => [filter, 0])) as Record<DeviceAgentQuickFilter, number>
  for (const device of devices) {
    for (const filter of DEVICE_AGENT_QUICK_FILTERS) {
      if (matchesDeviceAgentQuickFilter(device, filter, now)) {
        counts[filter] += 1
      }
    }
  }
  return counts
}

function revokedTime(device: DeviceAgentDevice) {
  const time = device.revokedAtUtc ? Date.parse(device.revokedAtUtc) : Number.NaN
  return Number.isNaN(time) ? 0 : time
}

/**
 * 按常用过滤筛出列表要显示的平板并排好序：电池异常按告警级别，已吊销按吊销时间倒序，其余保持接口顺序。
 * 不管选哪个，丢失后重新联网、还没人处理的平板都排在最前。
 */
export function applyDeviceAgentQuickFilter(
  devices: DeviceAgentDevice[],
  filter: DeviceAgentQuickFilter,
  now = Date.now(),
): DeviceAgentDevice[] {
  const matched = devices.filter((device) => matchesDeviceAgentQuickFilter(device, filter, now))
  if (filter === 'batteryAbnormal') {
    return sortDeviceAgentLostFirst(filterDeviceAgentBatteryAbnormal(matched))
  }
  if (filter === 'revoked') {
    // sort 稳定：吊销时间相同的保持接口顺序。
    return sortDeviceAgentLostFirst([...matched].sort((left, right) => revokedTime(right) - revokedTime(left)))
  }
  return sortDeviceAgentLostFirst(matched)
}

/** 记在地址栏里的列表条件：常用过滤 + 门店（搜索框不记，免得边打字边改地址）。 */
export interface DeviceAgentListQuery {
  filter: DeviceAgentQuickFilter
  storeCode: string | null
}

export const DEVICE_AGENT_DEFAULT_LIST_QUERY: DeviceAgentListQuery = {
  filter: DEVICE_AGENT_DEFAULT_QUICK_FILTER,
  storeCode: null,
}

const FILTER_PARAM = 'filter'
const STORE_PARAM = 'store'

/** 地址栏里有没有带列表条件（不管值认不认得）。 */
export function hasDeviceAgentListQuery(search: string) {
  const params = new URLSearchParams(search)
  return params.has(FILTER_PARAM) || params.has(STORE_PARAM)
}

/** 读地址栏里的列表条件；没带或认不出的按默认（在管、全部门店）。 */
export function readDeviceAgentListQuery(search: string): DeviceAgentListQuery {
  const params = new URLSearchParams(search)
  const filter = params.get(FILTER_PARAM)
  const storeCode = params.get(STORE_PARAM)?.trim()
  return {
    filter: isDeviceAgentQuickFilter(filter) ? filter : DEVICE_AGENT_DEFAULT_QUICK_FILTER,
    storeCode: storeCode || null,
  }
}

/** 把列表条件写回查询串：默认值不写，地址栏里别的参数原样保留。返回带「?」的串，或空串。 */
export function writeDeviceAgentListQuery(search: string, query: DeviceAgentListQuery): string {
  const params = new URLSearchParams(search)
  if (query.filter === DEVICE_AGENT_DEFAULT_QUICK_FILTER) {
    params.delete(FILTER_PARAM)
  } else {
    params.set(FILTER_PARAM, query.filter)
  }
  if (query.storeCode) {
    params.set(STORE_PARAM, query.storeCode)
  } else {
    params.delete(STORE_PARAM)
  }
  const text = params.toString()
  return text ? `?${text}` : ''
}

/**
 * 页签保活时地址栏怎么同步：
 * - adopt：地址栏带着别处来的条件（转发的链接、刚打开），以地址栏为准，套到页面上；
 * - write：页面上的条件要写回地址栏（点了按钮、换了门店，或从别的页签切回来地址栏是空的）；
 * - none：已经一致。
 * syncedSearch 是上次写进或读过的查询串，用来分清「地址栏是我们自己写的」还是「外面来的新链接」。
 */
export function resolveDeviceAgentListQuerySync(options: {
  search: string
  syncedSearch: string
  query: DeviceAgentListQuery
}): { action: 'adopt'; query: DeviceAgentListQuery } | { action: 'write'; search: string } | { action: 'none' } {
  const { search, syncedSearch, query } = options
  if (search !== syncedSearch && hasDeviceAgentListQuery(search)) {
    return { action: 'adopt', query: readDeviceAgentListQuery(search) }
  }
  const wanted = writeDeviceAgentListQuery(search, query)
  return wanted === search ? { action: 'none' } : { action: 'write', search: wanted }
}
