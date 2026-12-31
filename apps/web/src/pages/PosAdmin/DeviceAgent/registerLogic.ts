import type { DeviceAgentCashierRegister, DeviceAgentDevice } from '../../../types/deviceAgent'

/**
 * 「收银端」这一项怎么显示。登记状态、要不要处理都由主后台判定，这里只决定用哪句话、什么颜色、ID 能不能点。
 * textKey 同时用在列表的短句（register.summary.*）和详情的整句（register.detail.*）上，两组文案的键必须一致。
 */
export interface DeviceAgentRegisterView {
  deviceCode: string | null
  /** ID 能不能点进「设备管理」。已吊销的只是历史，登记表里没有的点进去也是空的，都不给链接。 */
  linkable: boolean
  tone: 'online' | 'muted' | 'warning'
  textKey: DeviceAgentRegisterTextKey
}

export type DeviceAgentRegisterTextKey = Exclude<DeviceAgentCashierRegister['state'], 'OK'> | 'ONLINE' | 'OFFLINE' | 'NEVER_ONLINE'

export function getDeviceAgentRegisterView(register: DeviceAgentCashierRegister): DeviceAgentRegisterView {
  const { deviceCode, state } = register
  const textKey: DeviceAgentRegisterTextKey = state !== 'OK'
    ? state
    : register.online
      ? 'ONLINE'
      : register.lastSeenAtUtc ? 'OFFLINE' : 'NEVER_ONLINE'
  return {
    deviceCode,
    linkable: Boolean(deviceCode) && state !== 'REVOKED' && state !== 'NOT_REGISTERED',
    // 同一个 ID 有两条管家记录：不算要处理，但要看得出这条是旧的。
    tone: textKey === 'ONLINE' ? 'online' : register.needsAttention || state === 'SUPERSEDED' ? 'warning' : 'muted',
    textKey,
  }
}

/** 列表搜索：门店号、门店名、收银端 ID、厂商、型号、序列号，任一项包含关键字就算。 */
export function matchesDeviceAgentKeyword(device: DeviceAgentDevice, storeName: string | undefined, keyword: string) {
  const needle = keyword.trim().toLowerCase()
  if (!needle) {
    return true
  }
  return [
    device.storeCode,
    storeName,
    device.cashierRegister?.deviceCode,
    device.manufacturer,
    device.model,
    device.serialNumber,
  ].some((value) => value?.toLowerCase().includes(needle))
}
