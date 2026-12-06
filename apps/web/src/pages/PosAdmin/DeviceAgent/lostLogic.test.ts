import type { TFunction } from 'i18next'
import { DEVICE_AGENT_LOST_EVENT_TYPES } from '../../../services/deviceAgentService'
import type {
  DeviceAgentDevice,
  DeviceAgentLostAgentReport,
  DeviceAgentLostCaseSummary,
  DeviceAgentLostPrecheck,
} from '../../../types/deviceAgent'
import deviceAgentMessagesEn from './deviceAgentMessages.en.json'
import deviceAgentMessagesZh from './deviceAgentMessages.zh.json'
import {
  DEVICE_AGENT_LOST_AUTO_PHOTO_SKIP_REASONS,
  DEVICE_AGENT_LOST_CASE_ERROR_CODES,
  DEVICE_AGENT_LOST_EVENT_COLORS,
  DEVICE_AGENT_LOST_FOUND_REASONS,
  DEVICE_AGENT_LOST_MESSAGE_MAX_LENGTH,
  DEVICE_AGENT_LOST_MESSAGE_TEMPLATE,
  DEVICE_AGENT_LOST_PIN_ERRORS,
  DEVICE_AGENT_LOST_REASON_CODES,
  DEVICE_AGENT_LOST_SERVICE_STATES,
  DEVICE_AGENT_LOST_UNAVAILABLE_REASONS,
  DEVICE_AGENT_MARK_LOST_ERROR_CODES,
  buildDeviceAgentMarkLostPayload,
  checkDeviceAgentLostMessage,
  checkDeviceAgentLostPhone,
  checkDeviceAgentMarkLostForm,
  countDeviceAgentOpenLostCases,
  formatDeviceAgentLostEventDetail,
  formatDeviceAgentLostFoundReason,
  formatDeviceAgentLostPinError,
  formatDeviceAgentLostReason,
  getDeviceAgentLostActionBlocker,
  getDeviceAgentLostAgentStage,
  getDeviceAgentLostAutoPhotoBlocker,
  getDeviceAgentLostAutoPhotoActions,
  getDeviceAgentLostAutoPhotoState,
  getDeviceAgentLostConfirmCode,
  getDeviceAgentLostPinStage,
  getDeviceAgentLostReconnected,
  isDeviceAgentLostMessageOutdated,
  isDeviceAgentLostTabletOnline,
  isDeviceAgentLostWaitingForLock,
  isValidDeviceAgentLostPhone,
  joinDeviceAgentLostNote,
  localizeDeviceAgentLostErrors,
  sortDeviceAgentLostFirst,
  thinDeviceAgentLostTrack,
  type DeviceAgentLostAutoPhotoState,
  type DeviceAgentMarkLostFormContext,
  type DeviceAgentMarkLostFormValues,
} from './lostLogic'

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

type Messages = { [key: string]: Messages | string }

function getMessage(messages: Messages, key: string) {
  let node: Messages | string | undefined = messages
  for (const part of key.split('.')) {
    if (!node || typeof node === 'string') {
      return undefined
    }
    node = node[part]
  }
  return typeof node === 'string' ? node : undefined
}

// 用真实文案做的 t：缺键直接抛错，插值按 {{name}} 替换。
function createT(messages: Messages) {
  return ((key: string, options?: Record<string, unknown>) => {
    const template = getMessage(messages, key)
    if (template === undefined) {
      throw new Error(`缺少文案键 ${key}`)
    }
    return template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options?.[name] ?? ''))
  }) as unknown as TFunction
}
const zhT = createT(deviceAgentMessagesZh as Messages)
const enT = createT(deviceAgentMessagesEn as Messages)

const NOW = Date.parse('2026-12-07T02:00:00Z')

// ---------- 能不能标记 ----------
{
  const base = { revokedAtUtc: null, lostCase: null, canMarkLost: true, lostUnavailableReason: null }
  const lostCase = { caseId: 1 } as DeviceAgentLostCaseSummary
  assertEqual(getDeviceAgentLostActionBlocker(base), null, '主后台说能标就能点')
  assertEqual(getDeviceAgentLostActionBlocker({ ...base, revokedAtUtc: '2026-12-01T00:00:00Z', lostCase }), 'REVOKED', '吊销优先')
  assertEqual(getDeviceAgentLostActionBlocker({ ...base, lostCase }), 'ALREADY_LOST', '已经有开着的案件')
  assertEqual(getDeviceAgentLostActionBlocker({ ...base, canMarkLost: false, lostUnavailableReason: 'NOT_SUPPORTED' }), 'NOT_SUPPORTED', '用主后台给的原因')
  assertEqual(getDeviceAgentLostActionBlocker({ ...base, canMarkLost: false }), 'UNAVAILABLE', '没给原因（旧版主后台）也不能点')
}

// ---------- 电话与留言 ----------
for (const phone of ['02 9000 0000', '+61 2 9000 0000', '0412-345-678', '(02) 9000 0000', '1300 123 456', '1800123456', '13 12 34', '+61412345678']) {
  assert(isValidDeviceAgentLostPhone(phone), `${phone} 是合法的澳洲号码`)
}
for (const phone of ['12345', '0512345678', '+86 13800138000', '02 9000 000', '02 9000 00000', '1400123456', 'call me', '+61 02 9000 0000']) {
  assert(!isValidDeviceAgentLostPhone(phone), `${phone} 不是合法的澳洲号码`)
}
assertEqual(checkDeviceAgentLostPhone('   '), 'required', '电话必填')
assertEqual(checkDeviceAgentLostPhone(`02 9000 0000${' '.repeat(20)}`), null, '首尾空格不算长度')
assertEqual(checkDeviceAgentLostPhone(`02${' '.repeat(30)}90000000`), 'tooLong', '原文最多 30 个字符')
assertEqual(checkDeviceAgentLostPhone('123'), 'invalid', '格式不对')
assertEqual(checkDeviceAgentLostMessage(' '), 'required', '留言必填')
assertEqual(checkDeviceAgentLostMessage('字'.repeat(DEVICE_AGENT_LOST_MESSAGE_MAX_LENGTH)), null, '正好 120 字可以')
assertEqual(checkDeviceAgentLostMessage('字'.repeat(DEVICE_AGENT_LOST_MESSAGE_MAX_LENGTH + 1)), 'tooLong', '超过 120 字')
assertEqual(
  DEVICE_AGENT_LOST_MESSAGE_TEMPLATE,
  'This tablet has been reported lost. Please call the number below. 此平板已报失，请拨打下方电话。',
  '留言模板与约定第 4 节逐字一致（员工 App 用同一句）',
)
assertEqual(checkDeviceAgentLostMessage(DEVICE_AGENT_LOST_MESSAGE_TEMPLATE), null, '模板本身不超长')

// ---------- 标记表单 ----------
{
  const precheck: DeviceAgentLostPrecheck = {
    canMarkLost: true,
    unavailableReason: null,
    canSetPin: true,
    lastContactAtUtc: '2026-12-07T01:59:00Z',
    network: 'AWAY',
    likelyInUse: false,
    kioskState: 'LOCKED',
    autoPhotoAvailable: true,
    confirmCodeSource: 'SERIAL',
  }
  const context: DeviceAgentMarkLostFormContext = {
    device: { deviceId: '0123456789abcdef0123456789abcdef', serialNumber: 'HA2PLL59' },
    precheck,
    canTakePhoto: true,
  }
  const values: DeviceAgentMarkLostFormValues = {
    reasonCode: 'STOLEN',
    note: '  ',
    contactPhone: ' 02 9000 0000 ',
    message: ` ${DEVICE_AGENT_LOST_MESSAGE_TEMPLATE} `,
    autoPhoto: false,
    acknowledgedAutoPhoto: false,
    confirmCode: 'll59',
    acknowledged: true,
    acknowledgedInStore: false,
  }
  const valid = (next: Partial<DeviceAgentMarkLostFormValues>, nextContext = context) =>
    checkDeviceAgentMarkLostForm({ ...values, ...next }, nextContext).valid

  assert(valid({}), '填全了就能提交')
  const payload = buildDeviceAgentMarkLostPayload(values, context)
  assert(payload, '能提交时给出正文')
  assertEqual(JSON.stringify(payload), JSON.stringify({
    reasonCode: 'STOLEN',
    reasonNote: null,
    contactPhone: '02 9000 0000',
    message: DEVICE_AGENT_LOST_MESSAGE_TEMPLATE,
    autoPhoto: false,
    acknowledgedAutoPhoto: false,
    serialLast4: 'LL59',
    acknowledged: true,
    acknowledgedInStore: false,
  }), '正文：去首尾空格、空说明为 null、确认码按设备原文')

  assert(!valid({ reasonCode: null }), '理由必选')
  assert(!valid({ acknowledged: false }), '「我知道平板会立刻锁上」必勾')
  assert(!valid({ contactPhone: '123' }) && !valid({ message: '' }), '电话、留言不对不能提交')
  assertEqual(checkDeviceAgentMarkLostForm({ ...values, reasonCode: 'OTHER', note: ' 九个字九个字九个字 ' }, context).note, 'tooShort', '选「其它」说明至少 10 个字（去空格后算）')
  assert(valid({ reasonCode: 'OTHER', note: '十个字十个字十个字十' }), '选「其它」写满 10 个字可以')
  assertEqual(checkDeviceAgentMarkLostForm({ ...values, note: '字'.repeat(201) }, context).note, 'tooLong', '说明最多 200 字')

  assertEqual(checkDeviceAgentMarkLostForm({ ...values, confirmCode: 'L5' }, context).confirmCode, 'incomplete', '没输满 4 位不标红')
  assertEqual(checkDeviceAgentMarkLostForm({ ...values, confirmCode: 'LL58' }, context).confirmCode, 'mismatch', '对不上序列号')
  assertEqual(getDeviceAgentLostConfirmCode(context.device, 'DEVICE_ID'), 'cdef', '没有序列号用设备编号后 4 位')
  assertEqual(getDeviceAgentLostConfirmCode({ deviceId: 'x1', serialNumber: null }, 'SERIAL'), '', '没有序列号却要比序列号：拿不到确认码')
  assert(
    !valid({ confirmCode: '' }, { ...context, device: { deviceId: 'x1', serialNumber: null } }),
    '拿不到确认码时空输入不能算通过',
  )

  const inUse = { ...context, precheck: { ...precheck, likelyInUse: true } }
  assert(!valid({}, inUse), '很可能正在使用时要多勾一项')
  assert(valid({ acknowledgedInStore: true }, inUse), '多勾了就可以')
  assertEqual(buildDeviceAgentMarkLostPayload({ ...values, acknowledgedInStore: true }, inUse)?.acknowledgedInStore, true, '多勾的一项要提交')
  assertEqual(buildDeviceAgentMarkLostPayload({ ...values, acknowledgedInStore: true }, context)?.acknowledgedInStore, false, '没提示过的不提交 true')
  assert(valid({}, { ...context, precheck: { ...precheck, canSetPin: false } }), '设不了 PIN 仍可标记')

  assert(!valid({ autoPhoto: true }), '勾自动拍照要再确认一句')
  assert(valid({ autoPhoto: true, acknowledgedAutoPhoto: true }), '确认了就可以')
  assertEqual(buildDeviceAgentMarkLostPayload({ ...values, autoPhoto: true, acknowledgedAutoPhoto: true }, context)?.autoPhoto, true, '自动拍照提交 true')
  // 先勾了自动拍照、再改成「员工未归还」：勾选作废，不能带着 true 提交，也不再要求确认那一句。
  const notReturned = { ...values, autoPhoto: true, acknowledgedAutoPhoto: true, reasonCode: 'NOT_RETURNED' as const }
  const notReturnedPayload = buildDeviceAgentMarkLostPayload(notReturned, context)
  assert(notReturnedPayload && !notReturnedPayload.autoPhoto && !notReturnedPayload.acknowledgedAutoPhoto, '「员工未归还」不提交自动拍照')
  assert(valid({ autoPhoto: true, reasonCode: 'NOT_RETURNED' }), '「员工未归还」不要求自动拍照的确认')

  const blocker = (reasonCode: DeviceAgentMarkLostFormValues['reasonCode'], canTakePhoto: boolean, autoPhotoAvailable: boolean) =>
    getDeviceAgentLostAutoPhotoBlocker({ reasonCode, canTakePhoto, autoPhotoAvailable })
  assertEqual(blocker('STOLEN', true, true), null, '都满足可以勾')
  assertEqual(blocker(null, true, true), null, '还没选理由时不拦')
  assertEqual(blocker('NOT_RETURNED', false, false), 'noPermission', '先说没权限')
  assertEqual(blocker('NOT_RETURNED', true, false), 'notReturned', '再说理由不允许')
  assertEqual(blocker('MISSING', true, false), 'notInScope', '门店不在拍照范围')
}

// ---------- 列表与提醒 ----------
{
  const device = (deviceId: string, lostCase: Partial<DeviceAgentLostCaseSummary> | null) =>
    ({ deviceId, lostCase } as unknown as DeviceAgentDevice)
  const devices = [
    device('a', null),
    device('b', { caseId: 1, status: 'OPEN', reconnectUnacknowledged: false }),
    device('c', { caseId: 2, status: 'OPEN', reconnectUnacknowledged: true, lastReconnectAtUtc: '2026-12-07T01:00:00Z' }),
    device('d', { caseId: 3, status: 'OPEN', reconnectUnacknowledged: true, lastReconnectAtUtc: '2026-12-07T01:30:00Z' }),
  ]
  const ids = (list: DeviceAgentDevice[]) => list.map((item) => item.deviceId).join('')
  assertEqual(ids(getDeviceAgentLostReconnected(devices)), 'dc', '只列没处理的重新联网，最近的在前')
  assertEqual(ids(sortDeviceAgentLostFirst(devices)), 'dcab', '没处理的排最前，其余保持原来的顺序')
  assertEqual(ids(devices), 'abcd', '不改传进来的数组')
  assertEqual(sortDeviceAgentLostFirst(devices.slice(0, 2)).length, 2, '没有要提醒的照原样')
  assertEqual(countDeviceAgentOpenLostCases(devices), 3, '开着的案件数')
}
assert(isDeviceAgentLostTabletOnline('2026-12-07T01:55:00Z', NOW), '10 分钟内联系过算在线')
assert(!isDeviceAgentLostTabletOnline('2026-12-07T01:50:00Z', NOW), '满 10 分钟没联系算离线')
assert(!isDeviceAgentLostTabletOnline(null, NOW) && !isDeviceAgentLostTabletOnline('坏的', NOW), '没联系过、读不懂按离线')

// ---------- 自动拍照 ----------
{
  const state = (status: 'OPEN' | 'RELEASING' | 'CLOSED', autoPhoto: boolean, autoPhotoUntilUtc: string | null) =>
    getDeviceAgentLostAutoPhotoState({ status, autoPhoto, autoPhotoUntilUtc }, NOW)
  assertEqual(state('OPEN', false, null), 'notEnabled', '标记时没勾')
  assertEqual(state('OPEN', true, '2026-12-08T00:00:00Z'), 'active', '生效中')
  assertEqual(state('OPEN', true, '2026-12-07T02:00:00Z'), 'expired', '到点就停')
  assertEqual(state('OPEN', false, '2026-12-08T00:00:00Z'), 'stopped', '有人停了')
  assertEqual(state('RELEASING', true, '2026-12-08T00:00:00Z'), 'ended', '点了「已找回」就不再拍')
  assertEqual(state('CLOSED', true, '2026-12-08T00:00:00Z'), 'ended', '结案就不再拍')
  const actions = (value: DeviceAgentLostAutoPhotoState, canTakePhoto: boolean) => {
    const { canExtend, canStop } = getDeviceAgentLostAutoPhotoActions(value, canTakePhoto)
    return `${canExtend ? '续期' : ''}|${canStop ? '停止' : ''}`
  }
  assertEqual(actions('active', false), '|停止', '没有 TakePhoto 也能停止、不能续期')
  assertEqual(actions('active', true), '续期|停止', '有 TakePhoto 两个都能')
  for (const value of ['expired', 'stopped'] as const) {
    assertEqual(actions(value, true), '续期|', '已经停了的只能续期')
    assertEqual(actions(value, false), '|', '已经停了、又没有 TakePhoto，没有可点的')
  }
  for (const value of ['notEnabled', 'ended'] as const) {
    assertEqual(actions(value, true), '|', '没开过、已找回的都不能动')
  }
}

// ---------- 平板执行情况 ----------
{
  const agent = (overrides: Partial<DeviceAgentLostAgentReport> = {}): DeviceAgentLostAgentReport => ({
    state: 'ACTIVE', caseId: 42, rev: 1, userUnlocked: true, pinApplied: true, pinError: null, lockInfoApplied: true,
    keyguardInLockTask: null, service: 'RUNNING', intervalSeconds: 120, queued: 0, oldestQueuedAtUtc: null,
    lastFixAtUtc: null, pinCleared: null, reportedAtUtc: null, ...overrides,
  })
  assertEqual(getDeviceAgentLostAgentStage(42, null), 'notReported', '没报过')
  assertEqual(getDeviceAgentLostAgentStage(42, agent({ caseId: 41 })), 'otherCase', '还在执行上一个案件')
  assertEqual(getDeviceAgentLostAgentStage(42, agent({ state: 'NONE', caseId: null })), 'otherCase', '还没收到丢失模式')
  assertEqual(getDeviceAgentLostAgentStage(42, agent()), 'current', '正在执行本案')

  const stage = (status: 'OPEN' | 'RELEASING' | 'CLOSED', pinAppliedAtUtc: string | null, report: DeviceAgentLostAgentReport | null) =>
    getDeviceAgentLostPinStage({ caseId: 42, status, pinAppliedAtUtc }, report)
  assertEqual(stage('OPEN', null, null), 'waiting', '等平板确认')
  assertEqual(stage('OPEN', '2026-12-07T01:00:00Z', agent()), 'applied', '已设上')
  assertEqual(stage('OPEN', null, agent({ pinApplied: false, pinError: 'NO_TOKEN' })), 'failed', '平板说没设上')
  assertEqual(stage('OPEN', null, agent({ caseId: 41, pinError: 'NO_TOKEN' })), 'waiting', '别的案件的失败不能安到本案头上')
  assertEqual(stage('RELEASING', '2026-12-07T01:00:00Z', agent({ pinCleared: false, pinError: 'ILLEGAL_STATE' })), 'clearFailed', '清 PIN 失败在重试')
  assertEqual(stage('CLOSED', '2026-12-07T01:00:00Z', agent()), 'erased', '结案后 PIN 已清')

  assert(isDeviceAgentLostMessageOutdated({ caseId: 42, rev: 2 }, agent({ rev: 1 })), '平板上的留言版本落后')
  assert(!isDeviceAgentLostMessageOutdated({ caseId: 42, rev: 1 }, agent({ rev: 1 })), '版本一致')
  assert(!isDeviceAgentLostMessageOutdated({ caseId: 42, rev: 2 }, agent({ caseId: 41, rev: 1 })), '说的是别的案件时不判断')

  assert(isDeviceAgentLostWaitingForLock({ status: 'OPEN', lockedAtUtc: null }), '丢失中、没锁上要提醒')
  assert(!isDeviceAgentLostWaitingForLock({ status: 'OPEN', lockedAtUtc: '2026-12-07T01:00:00Z' }), '锁上了不提醒')
  assert(!isDeviceAgentLostWaitingForLock({ status: 'RELEASING', lockedAtUtc: null }), '在解除了不提醒')
}

// ---------- 轨迹抽稀 ----------
{
  const points = Array.from({ length: 5000 }, (_, index) => index)
  const thinned = thinDeviceAgentLostTrack(points, 600)
  assertEqual(thinned.length, 600, '最多画 600 个点')
  assertEqual(thinned[0], 0, '保留最早一个')
  assertEqual(thinned[thinned.length - 1], 4999, '保留最新一个')
  assert(thinned.every((value, index) => index === 0 || value > thinned[index - 1]), '不重复、保持先后')
  assertEqual(thinDeviceAgentLostTrack(points.slice(0, 600), 600).length, 600, '不超就不抽')
}

// ---------- 文案 ----------
assertEqual(formatDeviceAgentLostReason('STOLEN', zhT), '疑似被盗', '理由转中文')
assertEqual(formatDeviceAgentLostReason('NEW_CODE', zhT), 'NEW_CODE', '认不出的按原文')
assertEqual(formatDeviceAgentLostReason(null, zhT), null, '没有为 null')
assertEqual(formatDeviceAgentLostFoundReason('MISTAKEN', zhT), '误标', '找回理由转中文')
assertEqual(formatDeviceAgentLostPinError('TOKEN_NOT_ACTIVE', zhT), '重置令牌还没生效（要先有人用现有密码解锁一次）', 'PIN 失败原因')
assertEqual(formatDeviceAgentLostPinError(null, zhT), '原因不明', '没给原因')
assertEqual(joinDeviceAgentLostNote('其它', '掉在出租车上', zhT), '其它（掉在出租车上）', '理由接说明')
assertEqual(joinDeviceAgentLostNote('其它', null, zhT), '其它', '没有说明只写理由')
{
  const formatDateTime = (value: string) => `<${value}>`
  const detail = (eventType: Parameters<typeof formatDeviceAgentLostEventDetail>[0]['eventType'], text: string | null, commandId: number | null = null, t = zhT) =>
    formatDeviceAgentLostEventDetail({ eventType, detail: text, commandId }, t, formatDateTime)
  assertEqual(detail('LOCKED', null), null, '没有说明')
  assertEqual(detail('AUTO_PHOTO_SKIPPED', 'IN_STORE'), '平板在门店网络上', '没拍的原因')
  assertEqual(detail('AUTO_PHOTO_SKIPPED', 'UNAVAILABLE:CAMERA_DISABLED'), '平板的相机被策略停用了。', '不能拍的原因沿用拍照文案')
  assertEqual(detail('AUTO_PHOTO_SKIPPED', 'UNAVAILABLE:WHAT'), '主后台说现在不能拍照，请点刷新后再试。', '认不出的不能拍原因不当文案键')
  assertEqual(detail('PIN_FAILED', 'NO_TOKEN'), '平板上没有重置令牌', 'PIN 没设上的原因')
  assertEqual(detail('FOUND', 'MISTAKEN：看错了：是隔壁那台'), '误标（看错了：是隔壁那台）', '说明里有冒号也不截断')
  assertEqual(detail('FOUND', 'FOUND', 99), '已找回', '「已找回」附带的清密码指令号不显示')
  assertEqual(detail('MARKED', 'STOLEN：门口被拿走；自动拍照 72 小时'), '疑似被盗（门口被拿走） · 自动拍照 72 小时', '标记的说明')
  assertEqual(detail('MARKED', 'MISSING；自动拍照 72 小时', null, enT), 'Cannot be found in store · Automatic photos for 72 hours', '英文界面不出现中文后缀')
  assertEqual(detail('MARKED', '随便写的'), '随便写的', '格式对不上按原文')
  assertEqual(detail('AUTO_PHOTO_REQUESTED', null, 321), '拍照指令 #321', '自动拍照带指令号')
  assertEqual(detail('RECONNECTED', 'OFFLINE_MINUTES:59'), '断开了 59 分钟', '断开不到 1 小时')
  assertEqual(detail('RECONNECTED', 'OFFLINE_MINUTES:640'), '断开了 10 小时 40 分钟', '断开很久换成小时')
  assertEqual(detail('NOTIFIED', 'device-agent.lost-reconnected:3'), '平板重新联网，发给 3 人', '发了什么通知、几个人')
  assertEqual(detail('NOTIFIED', 'device-agent.other:3'), 'device-agent.other:3', '认不出的通知类型按原文')
  assertEqual(detail('EDITED', '电话：02 9000 0000；留言：Call us；谢谢', null, enT), 'Phone: 02 9000 0000; message: Call us；谢谢', '改了什么')
  assertEqual(detail('AUTO_PHOTO_EXTENDED', '2026-12-10T02:00:00Z'), '到 <2026-12-10T02:00:00Z>', '续到什么时候')
  assertEqual(detail('AUTO_PHOTO_EXTENDED', '坏的'), '坏的', '读不懂的时间按原文')
  assertEqual(detail('UNKNOWN', 'whatever'), 'whatever', '认不出的事件照样给说明')
}

// ---------- 拼出来的文案键中英文都有；错误码逐字按约定第 4 节 ----------
const dynamicKeys = [
  ...['OPEN', 'RELEASING', 'CLOSED'].flatMap((status) => [`status.${status}`, `statusHint.${status}`]),
  ...[...DEVICE_AGENT_LOST_UNAVAILABLE_REASONS, 'UNAVAILABLE'].map((reason) => `blocked.${reason}`),
  ...DEVICE_AGENT_LOST_REASON_CODES.map((code) => `reasons.${code}`),
  ...DEVICE_AGENT_LOST_FOUND_REASONS.map((code) => `foundReasons.${code}`),
  ...['required', 'tooLong', 'invalid'].map((issue) => `phoneIssue.${issue}`),
  ...['required', 'tooLong'].map((issue) => `messageIssue.${issue}`),
  ...['noPermission', 'notReturned', 'notInScope'].map((blocker) => `mark.autoPhotoBlocked.${blocker}`),
  ...['STORE', 'AWAY', 'UNKNOWN'].map((network) => `mark.networkValue.${network}`),
  ...['applied', 'failed', 'waiting', 'clearFailed', 'erased'].map((stage) => `pinStage.${stage}`),
  ...DEVICE_AGENT_LOST_PIN_ERRORS.map((code) => `pinError.${code}`),
  ...DEVICE_AGENT_LOST_SERVICE_STATES.map((state) => `service.${state}`),
  ...DEVICE_AGENT_LOST_AUTO_PHOTO_SKIP_REASONS.map((reason) => `autoPhotoSkipped.${reason}`),
  ...['notEnabled', 'active', 'expired', 'stopped', 'ended'].map((state) => `autoPhoto.state.${state}`),
  ...['extend', 'stop'].flatMap((action) => [action, `${action}Title`, `${action}Content`, `${action}Success`].map((key) => `autoPhoto.${key}`)),
  ...['notReported', 'otherCase'].map((stage) => `agent.${stage}`),
  ...[...DEVICE_AGENT_LOST_EVENT_TYPES, 'UNKNOWN'].map((type) => `events.type.${type}`),
  ...['lost-locked', 'lost-reconnected', 'lost-photo-uploaded'].map((type) => `events.notification.${type}`),
  ...['open', 'closed', 'all'].flatMap((filter) => [`cases.filter.${filter}`, `cases.empty.${filter}`]),
  ...[30, 90, 366].map((days) => `cases.daysOptions.${days}`),
].map((key) => `deviceAgent.lost.${key}`)
for (const t of [zhT, enT]) {
  for (const key of dynamicKeys) {
    assert(t(key), `${key} 必须有文案`)
  }
  const localized = localizeDeviceAgentLostErrors([...DEVICE_AGENT_MARK_LOST_ERROR_CODES, ...DEVICE_AGENT_LOST_CASE_ERROR_CODES], t)
  assert(Object.values(localized).every(Boolean), '每个错误码都有提示')
}
for (const type of [...DEVICE_AGENT_LOST_EVENT_TYPES, 'UNKNOWN'] as const) {
  assert(DEVICE_AGENT_LOST_EVENT_COLORS[type], `${type} 要有颜色`)
}
const CONTRACT_ERRORS: Record<string, [string, string]> = {
  DEVICE_AGENT_LOST_MODE_UNAVAILABLE: ['这台平板现在不能标记丢失，请刷新后查看原因', 'This tablet cannot be marked as lost right now. Refresh to see why.'],
  DEVICE_AGENT_LOST_MODE_ACTIVE: ['这台平板在丢失模式中，请用「已找回」解除', 'This tablet is in lost mode. Use “Found” to end it.'],
  DEVICE_AGENT_LOST_CASE_NOT_FOUND: ['找不到这个丢失案件', 'This lost case was not found.'],
  DEVICE_AGENT_LOST_CASE_STATE: ['案件状态已变，请刷新后再试', 'The case has changed. Refresh and try again.'],
  DEVICE_AGENT_LOST_PIN_UNAVAILABLE: ['这个案件的解锁 PIN 已清除或无法读取', 'The unlock PIN for this case has been erased or cannot be read.'],
  DEVICE_AGENT_LOST_AUTO_PHOTO_UNAVAILABLE: ['这个案件现在不能自动拍照', 'Automatic photos are not available for this case right now.'],
  DEVICE_AGENT_LOST_SAVE_FAILED: ['保存失败，请稍后再试', 'Could not save. Please try again later.'],
}
for (const [code, [zh, en]] of Object.entries(CONTRACT_ERRORS)) {
  assertEqual(zhT(`deviceAgent.errors.${code}`) as string, zh, `${code} 中文`)
  assertEqual(enT(`deviceAgent.errors.${code}`) as string, en, `${code} 英文`)
}

console.log('lostLogic.test: ok')
