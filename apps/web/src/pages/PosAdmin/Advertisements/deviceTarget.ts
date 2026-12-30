import type {
  AdvertisementDeviceOptionDto,
  AdvertisementDeviceSystem,
} from '../../../types/advertisement'

/** 投放设备的三种互斥方式：全部设备 / 按设备类型 / 指定单台。 */
export type DeviceTargetMode = 'all' | 'system' | 'device'

export const ADVERTISEMENT_DEVICE_SYSTEM_VALUES: readonly AdvertisementDeviceSystem[] = [
  'Windows',
  'AndroidTablet',
  'iPadOS',
]

/** 与服务端上限一致；再多就该按设备类型投放。 */
export const MAX_TARGET_DEVICES = 100

interface DeviceTargets {
  targetDeviceSystems: AdvertisementDeviceSystem[]
  targetDeviceCodes: string[]
}

export function resolveDeviceTargetMode(targets: DeviceTargets): DeviceTargetMode {
  if (targets.targetDeviceCodes.length > 0) return 'device'
  return targets.targetDeviceSystems.length > 0 ? 'system' : 'all'
}

/** 只提交当前方式的取值，切换方式后残留的旧选择不带过去。 */
export function buildDeviceTargets(
  mode: DeviceTargetMode | undefined,
  systems: AdvertisementDeviceSystem[] | undefined,
  codes: string[] | undefined,
): DeviceTargets {
  return {
    targetDeviceSystems: mode === 'system' ? (systems ?? []) : [],
    targetDeviceCodes: mode === 'device' ? (codes ?? []) : [],
  }
}

const normalizeCode = (value: string) => value.trim().toLowerCase()

export function indexDeviceOptions(options: readonly AdvertisementDeviceOptionDto[]) {
  return new Map(options.map((option) => [normalizeCode(option.deviceCode), option]))
}

export function findDeviceOption(
  index: ReadonlyMap<string, AdvertisementDeviceOptionDto>,
  deviceCode: string,
) {
  return index.get(normalizeCode(deviceCode))
}

export interface DeviceOptionGroup {
  storeCode: string
  storeName: string
  devices: AdvertisementDeviceOptionDto[]
}

/** 下拉按分店分组（店名排序）；搜索支持编号、店名、分店代码、设备类型与备注。 */
export function groupDeviceOptionsByStore(
  options: readonly AdvertisementDeviceOptionDto[],
): DeviceOptionGroup[] {
  const groups = new Map<string, DeviceOptionGroup>()
  for (const option of options) {
    const group = groups.get(option.storeCode) ?? {
      storeCode: option.storeCode,
      storeName: option.storeName?.trim() || option.storeCode,
      devices: [],
    }
    group.devices.push(option)
    groups.set(option.storeCode, group)
  }
  return [...groups.values()].sort((left, right) => left.storeName.localeCompare(right.storeName))
}

/** 所选设备所在的分店（去重、按店名排序），与服务端保存时推出的投放分店一致，只用于展示。 */
export function getStoresOfSelectedDevices(
  index: ReadonlyMap<string, AdvertisementDeviceOptionDto>,
  deviceCodes: readonly string[],
): string[] {
  const names = new Map<string, string>()
  for (const code of deviceCodes) {
    const option = findDeviceOption(index, code)
    if (option) names.set(option.storeCode, option.storeName?.trim() || option.storeCode)
  }
  return [...names.values()].sort((left, right) => left.localeCompare(right))
}
