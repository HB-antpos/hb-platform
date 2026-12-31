import {
  acknowledgeDeviceAgentLostCase,
  editDeviceAgentLostCase,
  forceCloseDeviceAgentLostCase,
  getDeviceAgentDevices,
  getDeviceAgentLostCase,
  getDeviceAgentLostCases,
  getDeviceAgentLostLocations,
  getDeviceAgentLostPin,
  getDeviceAgentLostPrecheck,
  markDeviceAgentFound,
  markDeviceAgentLost,
  updateDeviceAgentLostAutoPhoto,
} from './deviceAgentService'
import { RequestError } from '../utils/request'

// 丢失模式的管理端接口（四端约定第 3 节）：路径、方法、正文字段名、响应的白名单规范化。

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

async function rejects(run: () => Promise<unknown>) {
  try {
    await run()
  } catch (error) {
    return error
  }
  throw new Error('应当失败却成功了')
}

const ADMIN = '/api/device-agent/admin'
const originalFetch = globalThis.fetch
const calls: { url: string; init?: RequestInit }[] = []
let nextData: unknown = null
let nextFailure: { status: number; body: unknown } | null = null

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  calls.push({ url: String(input), init })
  const failure = nextFailure
  nextFailure = null
  return new Response(JSON.stringify(failure ? failure.body : { success: true, data: nextData }), {
    status: failure?.status ?? 200,
    headers: { 'content-type': 'application/json' },
  })
}) as typeof fetch

function respond(data: unknown) {
  nextData = data
}

function lastCall() {
  const call = calls[calls.length - 1]
  assert(call, '应当发过请求')
  return { url: call.url, method: call.init?.method ?? 'GET', cache: call.init?.cache, body: call.init?.body ? JSON.parse(String(call.init.body)) as unknown : undefined }
}

const lostCase = {
  caseId: 42,
  deviceId: 'dev-1',
  serialNumber: 'HA2PLL59',
  model: 'Lenovo TB335FC',
  storeCode: '1042',
  status: 'OPEN',
  reasonCode: 'STOLEN',
  reasonNote: null,
  contactPhone: '02 9000 0000',
  message: 'Please call',
  rev: 3,
  trackLocation: true,
  pinAvailable: true,
  pinAppliedAtUtc: '2026-12-07T01:00:05Z',
  lockedAtUtc: null,
  autoPhoto: false,
  autoPhotoUntilUtc: null,
  lastAutoPhotoAtUtc: null,
  lastContactAtUtc: '2026-12-07T01:10:00Z',
  lastReconnectAtUtc: null,
  reconnectCount: 0,
  reconnectUnacknowledged: false,
  markedBy: 'SeanPan',
  markedAtUtc: '2026-12-07T01:00:00Z',
  foundBy: null,
  foundAtUtc: null,
  foundReason: null,
  foundNote: null,
  closedAtUtc: null,
  retainUntilUtc: null,
}

async function main() {
  // 设备行：案件摘要
  respond([
    {
      deviceId: 'a',
      lostCase: { caseId: 42, status: 'RELEASING', reasonCode: 'STOLEN', reconnectUnacknowledged: true, autoPhoto: 'yes', contactPhone: '02', pin: '12345678' },
      canMarkLost: false,
      lostUnavailableReason: 'ALREADY_LOST',
    },
    { deviceId: 'b' },
    { deviceId: 'c', lostCase: { caseId: 7, status: 'CLOSED' }, canMarkLost: 'true', lostUnavailableReason: 'HACKED' },
    { deviceId: 'd', lostCase: { caseId: 8, status: 'SOMETHING_NEW' } },
  ])
  const devices = await getDeviceAgentDevices()
  assertEqual(devices[0].lostCase?.status, 'RELEASING', '等平板确认解除')
  assertEqual(devices[0].lostCase?.reconnectUnacknowledged, true, '没处理的重新联网')
  assertEqual(devices[0].lostCase?.autoPhoto, false, '布尔值只认真正的 true')
  assert(!('pin' in (devices[0].lostCase ?? {})), '摘要只取约定里的字段，万一带了 PIN 也不进状态')
  assertEqual(devices[0].lostUnavailableReason, 'ALREADY_LOST', '不能标记的原因')
  assertEqual(devices[1].lostCase, null, '旧版主后台不返回：没有案件')
  assertEqual(devices[1].canMarkLost, false, '旧版主后台不返回：不能标记')
  assertEqual(devices[2].lostCase, null, '已结案的不算丢失中')
  assertEqual(devices[2].canMarkLost, false, '字符串不算 true')
  assertEqual(devices[2].lostUnavailableReason, null, '认不出的原因归 null')
  assertEqual(devices[3].lostCase?.status, 'OPEN', '认不出的状态按丢失中，宁可多提醒')

  // 预检
  respond({ canMarkLost: true, unavailableReason: null, canSetPin: false, lastContactAtUtc: '2026-12-07T01:00:00Z', network: 'STORE', likelyInUse: true, kioskState: 'LOCKED', autoPhotoAvailable: false, confirmCodeSource: 'DEVICE_ID' })
  const precheck = await getDeviceAgentLostPrecheck('dev/1')
  assertEqual(lastCall().url, `${ADMIN}/devices/dev%2F1/lost-precheck`, '预检路径，设备编号要转义')
  assertEqual(lastCall().cache, 'no-store', '预检不缓存')
  assert(precheck.canMarkLost && !precheck.canSetPin && precheck.likelyInUse && !precheck.autoPhotoAvailable, '预检布尔值')
  assertEqual(precheck.confirmCodeSource, 'DEVICE_ID', '用设备编号确认')
  assertEqual(precheck.notice.lost.titleEn, 'Lost tablet', '旧版主后台不返回丢失提示：用默认文字')
  respond({})
  const emptyPrecheck = await getDeviceAgentLostPrecheck('dev-1')
  assert(!emptyPrecheck.canMarkLost && emptyPrecheck.network === 'UNKNOWN' && emptyPrecheck.confirmCodeSource === 'SERIAL', '空响应按最保守的处理')

  // 标记
  respond({ ...lostCase, pin: '12345678' })
  const marked = await markDeviceAgentLost('dev-1', {
    reasonCode: 'STOLEN', reasonNote: '  ', contactPhone: ' 02 9000 0000 ', message: ' Please call ', autoPhoto: false,
    acknowledgedAutoPhoto: true, serialLast4: ' LL59 ', acknowledged: true, acknowledgedInStore: false,
  })
  assertEqual(`${lastCall().method} ${lastCall().url}`, `POST ${ADMIN}/devices/dev-1/lost`, '标记路径')
  assertEqual(JSON.stringify(lastCall().body), JSON.stringify({
    reasonCode: 'STOLEN', reasonNote: null, contactPhone: '02 9000 0000', message: 'Please call', autoPhoto: false,
    acknowledgedAutoPhoto: false, serialLast4: 'LL59', acknowledged: true, acknowledgedInStore: false,
  }), '标记正文')
  assertEqual(marked.caseId, 42, '回案件')
  assert(!('pin' in marked), '案件里万一带了 PIN 也不进状态')

  nextFailure = { status: 409, body: { success: false, message: '这台平板已经在丢失模式中', errorCode: 'DEVICE_AGENT_LOST_MODE_ACTIVE' } }
  const rejected = await rejects(() => markDeviceAgentLost('dev-1', {
    reasonCode: 'STOLEN', reasonNote: null, contactPhone: '02 9000 0000', message: 'x', autoPhoto: false,
    acknowledgedAutoPhoto: false, serialLast4: 'LL59', acknowledged: true, acknowledgedInStore: false,
  }))
  assert(rejected instanceof RequestError && (rejected.payload as { errorCode?: string }).errorCode === 'DEVICE_AGENT_LOST_MODE_ACTIVE', '错误码要能取到')

  // 列表与详情
  respond([lostCase, { caseId: 0 }, { ...lostCase, caseId: 41, status: 'CLOSED' }])
  const cases = await getDeviceAgentLostCases('closed', 9999)
  assertEqual(lastCall().url, `${ADMIN}/lost-cases?status=closed&days=366`, '天数夹在 1–366')
  assertEqual(cases.map((item) => item.caseId).join(), '42,41', '没有合法案件号的丢掉')
  await getDeviceAgentLostCases()
  assertEqual(lastCall().url, `${ADMIN}/lost-cases?status=open&days=90`, '默认看开着的、90 天')

  respond({
    ...lostCase,
    agent: { state: 'ACTIVE', caseId: 42, rev: 2, userUnlocked: true, pinApplied: true, service: 'RUNNING', intervalSeconds: 120, queued: 37.9, reportedAtUtc: '2026-12-07T01:10:00Z' },
    events: [
      { id: 2, eventType: 'PIN_VIEWED', actor: 'SeanPan', clientIp: '1.2.3.4', detail: null, commandId: null, atUtc: '2026-12-07T01:05:00Z' },
      { id: 1, eventType: 'BRAND_NEW', actor: 'system', atUtc: '2026-12-07T01:00:00Z' },
      { eventType: 'MARKED' },
    ],
  })
  const detail = await getDeviceAgentLostCase(42)
  assertEqual(lastCall().url, `${ADMIN}/lost-cases/42`, '详情路径')
  assertEqual(detail.agent?.queued, 37, '排队条数取整')
  assertEqual(detail.agent?.pinError, null, '没报的为 null')
  assertEqual(detail.events.length, 2, '没有编号的事件丢掉')
  assertEqual(detail.events[1].eventType, 'UNKNOWN', '认不出的事件归 UNKNOWN，不当文案键用')
  respond(lostCase)
  assertEqual((await getDeviceAgentLostCase(42)).agent, null, '平板没上报过')

  // 各个操作
  respond(lostCase)
  await editDeviceAgentLostCase(42, ' 1300 123 456 ', ' hi ')
  assertEqual(`${lastCall().method} ${lastCall().url} ${JSON.stringify(lastCall().body)}`, `POST ${ADMIN}/lost-cases/42/edit {"contactPhone":"1300 123 456","message":"hi"}`, '改留言')
  await acknowledgeDeviceAgentLostCase(42)
  assertEqual(`${lastCall().method} ${lastCall().url}`, `POST ${ADMIN}/lost-cases/42/acknowledge`, '知道了')
  await updateDeviceAgentLostAutoPhoto(42, 'extend', true)
  assertEqual(`${lastCall().url} ${JSON.stringify(lastCall().body)}`, `${ADMIN}/lost-cases/42/auto-photo {"action":"extend","acknowledged":true}`, '续期')
  await updateDeviceAgentLostAutoPhoto(42, 'stop', false)
  assertEqual(JSON.stringify(lastCall().body), '{"action":"stop","acknowledged":false}', '停止')
  await markDeviceAgentFound(42, 'MISTAKEN', '  ')
  assertEqual(`${lastCall().url} ${JSON.stringify(lastCall().body)}`, `${ADMIN}/lost-cases/42/found {"reasonCode":"MISTAKEN","note":null}`, '误标')
  await forceCloseDeviceAgentLostCase(42, ' 已吊销 ', true)
  assertEqual(`${lastCall().method} ${lastCall().url} ${JSON.stringify(lastCall().body)}`, `POST ${ADMIN}/lost-cases/42/force-close {"note":"已吊销","acknowledged":true}`, '强制结案')
  respond(null)
  assert(await rejects(() => acknowledgeDeviceAgentLostCase(42)) instanceof Error, '没有案件的响应按失败处理')

  // 解锁 PIN：POST 空对象；每次请求都会记一条「查看」，所以看一次只能发一次。
  respond({ pin: '48302917', pinAppliedAtUtc: null })
  const callsBeforePin = calls.length
  const pin = await getDeviceAgentLostPin(42)
  assertEqual(calls.length - callsBeforePin, 1, '看一次 PIN 只发一次请求')
  assertEqual(`${lastCall().method} ${lastCall().url} ${JSON.stringify(lastCall().body)}`, `POST ${ADMIN}/lost-cases/42/pin {}`, 'PIN 路径、方法和正文')
  assertEqual(lastCall().cache, 'no-store', 'PIN 不缓存')
  assertEqual(pin.pin, '48302917', '8 位数字')
  assertEqual(pin.pinAppliedAtUtc, null, '平板还没确认')
  for (const bad of ['1234567', '123456789', '1234abcd', 12345678, null]) {
    respond({ pin: bad })
    const error = await rejects(() => getDeviceAgentLostPin(42))
    assert(error instanceof Error && !error.message.includes(String(bad ?? '1234')), '形状不对按失败处理，错误信息里不带内容')
  }

  // 轨迹
  respond({ caseId: 42, deviceId: 'dev-1', storeCode: '1042', truncated: true, items: [
    { id: 2, capturedAtUtc: '2026-12-07T01:10:00Z', receivedAtUtc: '2026-12-07T01:10:02Z', latitude: -33.8, longitude: 151.2, reason: 'lost' },
    { id: 1, errorCode: 'NO_FIX', receivedAtUtc: '2026-12-07T01:08:00Z', reason: 'lost' },
  ] })
  const track = await getDeviceAgentLostLocations(42)
  assertEqual(lastCall().url, `${ADMIN}/lost-cases/42/locations`, '轨迹路径')
  assertEqual(lastCall().cache, 'no-store', '轨迹不缓存')
  assert(track.truncated && track.items.length === 2 && track.items[0].latitude === -33.8 && track.items[1].latitude === null, '轨迹条目')
}

main()
  .then(() => console.log('deviceAgentLostService.test: ok'))
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(() => {
    globalThis.fetch = originalFetch
  })
