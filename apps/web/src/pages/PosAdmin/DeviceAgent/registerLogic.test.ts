import { getDeviceAgentDevices } from '../../../services/deviceAgentService'
import {
  DEVICE_REGISTRATION_PATH,
  buildDeviceRegistrationLink,
  readDeviceRegistrationKeyword,
} from '../../../services/deviceRegistrationService'
import type { DeviceAgentCashierRegister, DeviceAgentCashierRegisterState } from '../../../types/deviceAgent'
import deviceAgentMessagesEn from './deviceAgentMessages.en.json'
import deviceAgentMessagesZh from './deviceAgentMessages.zh.json'
import { getDeviceAgentDeviceStatus, isDeviceAgentAttention } from './logic'
import { getDeviceAgentRegisterView, matchesDeviceAgentKeyword } from './registerLogic'

// 设备管家的「收银端」：主后台返回的归一化、怎么显示、能不能搜到、算不算需处理，以及点 ID 跳「设备管理」的地址。

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message)
  }
}

function assertEqual<T>(actual: T, expected: T, message: string) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${String(expected)}, got ${String(actual)}`)
  }
}

const CODE = 'POS_1042_0713'
const NOW = Date.parse('2026-12-07T01:00:00Z')

function register(overrides: Partial<DeviceAgentCashierRegister> = {}): DeviceAgentCashierRegister {
  return {
    deviceCode: CODE,
    state: 'OK',
    needsAttention: false,
    storeCode: '1042',
    online: true,
    lastSeenAtUtc: '2026-12-07T00:59:50Z',
    reportedAtUtc: '2026-12-06T21:21:00Z',
    installedAppVersionCode: 22,
    minimumAppVersionCode: 22,
    ...overrides,
  }
}

// ---------- 怎么显示 ----------
const online = getDeviceAgentRegisterView(register())
assertEqual(online.textKey, 'ONLINE', '登记启用且在线')
assertEqual(online.tone, 'online', '在线带绿点')
assertEqual(online.linkable, true, '有 ID 就能点')
assertEqual(getDeviceAgentRegisterView(register({ online: false })).textKey, 'OFFLINE', '离线写上次在线')
assertEqual(getDeviceAgentRegisterView(register({ online: false, lastSeenAtUtc: null })).textKey, 'NEVER_ONLINE', '从没连过另写一句')

const withCode: DeviceAgentCashierRegisterState[] = ['STORE_MISMATCH', 'DISABLED', 'LOCKED', 'PENDING']
for (const state of withCode) {
  // 登记停用时心跳可能还新鲜：要说登记状态，不能显示成在线。
  const view = getDeviceAgentRegisterView(register({ state, needsAttention: true, online: true }))
  assertEqual(view.textKey, state, `${state} 说登记状态`)
  assertEqual(view.tone, 'warning', `${state} 用提醒色`)
  assertEqual(view.linkable, true, `${state} 能点进设备管理去处理`)
}
assertEqual(getDeviceAgentRegisterView(register({ state: 'SUPERSEDED' })).tone, 'warning', '被更新的记录取代也要看得出来')
assertEqual(getDeviceAgentRegisterView(register({ state: 'UNKNOWN', online: false })).tone, 'muted', '查不到状态不吓人')
assertEqual(getDeviceAgentRegisterView(register({ state: 'REVOKED' })).linkable, false, '吊销后的 ID 只当历史，不给链接')
assertEqual(getDeviceAgentRegisterView(register({ state: 'NOT_REGISTERED', needsAttention: true })).linkable, false, '登记表里没有的点了也是空的')
const missing = getDeviceAgentRegisterView(register({ state: 'APP_TOO_OLD', deviceCode: null, online: false, installedAppVersionCode: 20 }))
assertEqual(missing.linkable, false, '没有 ID 就没有链接')
assertEqual(missing.tone, 'muted', '没报上来不算要处理')

// ---------- 中英文案齐全，占位符也一致 ----------
const allStates: DeviceAgentCashierRegisterState[] = [
  'STORE_MISMATCH', 'DISABLED', 'LOCKED', 'PENDING', 'NOT_REGISTERED', 'SUPERSEDED', 'UNKNOWN', 'REVOKED',
  'NO_HEARTBEAT', 'APP_MISSING', 'APP_TOO_OLD', 'NOT_REPORTED',
]
const textKeys = ['ONLINE', 'OFFLINE', 'NEVER_ONLINE', ...allStates]
const placeholders = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]).sort().join(',')
for (const kind of ['summary', 'detail'] as const) {
  const zh = deviceAgentMessagesZh.deviceAgent.register[kind] as Record<string, string>
  const en = deviceAgentMessagesEn.deviceAgent.register[kind] as Record<string, string>
  assertEqual(Object.keys(zh).sort().join(), [...textKeys].sort().join(), `中文 register.${kind} 的键与状态一一对应`)
  assertEqual(Object.keys(en).sort().join(), [...textKeys].sort().join(), `英文 register.${kind} 的键与状态一一对应`)
  for (const key of textKeys) {
    assertEqual(placeholders(en[key]), placeholders(zh[key]), `register.${kind}.${key} 中英文占位符一致`)
  }
}

// ---------- 跳到「设备管理」 ----------
const link = new URL(buildDeviceRegistrationLink(CODE), 'https://example.test')
assertEqual(readDeviceRegistrationKeyword(link.pathname, link.search), CODE, '生成的地址读回来是同一个 ID')
assertEqual(readDeviceRegistrationKeyword(`${DEVICE_REGISTRATION_PATH}/`, '?keyword=%20a%26b%20'), 'a&b', '末尾斜杠、转义和空白都认')
assertEqual(readDeviceRegistrationKeyword('/system/device-agent', '?keyword=x'), null, '保活时别的页面的同名参数不认')
assertEqual(readDeviceRegistrationKeyword(DEVICE_REGISTRATION_PATH, '?keyword=%20'), null, '空关键字当没有')
assertEqual(readDeviceRegistrationKeyword(DEVICE_REGISTRATION_PATH, ''), null, '没带参数')

async function main() {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => new Response(JSON.stringify({
    success: true,
    data: [
      {
        deviceId: 'a',
        storeCode: '1028',
        serialNumber: 'HA2EXAM1',
        lastHeartbeatAtUtc: new Date(NOW).toISOString(),
        isDeviceOwner: true,
        cashierRegister: {
          ...register({ state: 'STORE_MISMATCH', needsAttention: true, storeCode: '1017', deviceCode: 'POS_1017_0211' }),
          hardwareId: 'must-not-pass',
        },
      },
      { deviceId: 'b', storeCode: '1042' },
      { deviceId: 'c', storeCode: '1042', cashierRegister: { deviceCode: '', state: 'SOMETHING_NEW', online: 'true', needsAttention: 'yes' } },
    ],
  }), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch
  try {
    const [mismatch, oldBackend, unknown] = await getDeviceAgentDevices()
    assertEqual(mismatch.cashierRegister?.state, 'STORE_MISMATCH', '认识的状态原样保留')
    assert(!('hardwareId' in (mismatch.cashierRegister ?? {})), '只取约定里的字段')
    assertEqual(oldBackend.cashierRegister, null, '旧版主后台不返回这一节')
    assertEqual(unknown.cashierRegister?.state, 'UNKNOWN', '认不出的状态按未知')
    assertEqual(unknown.cashierRegister?.deviceCode, null, '空 ID 当没有')
    assertEqual(unknown.cashierRegister?.online, false, '字符串不算 true')
    assertEqual(unknown.cashierRegister?.needsAttention, false, '字符串不算 true')

    // ---------- 需处理 ----------
    assertEqual(getDeviceAgentDeviceStatus(mismatch, NOW), 'attention', '门店不一致标需处理')
    assertEqual(isDeviceAgentAttention(mismatch, NOW), true, '计入需要关注')
    assertEqual(getDeviceAgentDeviceStatus({ ...mismatch, cashierRegister: register() }, NOW), 'healthy', '收银端正常不影响状态')
    assertEqual(getDeviceAgentDeviceStatus({ ...mismatch, cashierRegister: null }, NOW), 'healthy', '没有这一节不影响状态')
    assertEqual(
      getDeviceAgentDeviceStatus({ ...mismatch, revokedAtUtc: '2026-12-06T00:00:00Z' }, NOW),
      'revoked',
      '已吊销优先',
    )

    // ---------- 搜索 ----------
    assert(matchesDeviceAgentKeyword(mismatch, 'Kotara', ' pos_1017 '), '收银端 ID 不分大小写、可只输一段')
    assert(matchesDeviceAgentKeyword(mismatch, 'Kotara', 'kotara'), '门店名照旧能搜')
    assert(matchesDeviceAgentKeyword(mismatch, undefined, 'ha2exam'), '序列号照旧能搜')
    assert(matchesDeviceAgentKeyword(oldBackend, undefined, ''), '没输关键字全部显示')
    assert(!matchesDeviceAgentKeyword(oldBackend, undefined, 'POS_'), '没有 ID 的不会被 ID 搜到')
  } finally {
    globalThis.fetch = originalFetch
  }
  console.log('deviceAgent registerLogic.test: ok')
}

await main()
