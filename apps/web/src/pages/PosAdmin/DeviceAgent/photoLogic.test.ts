import type { TFunction } from 'i18next'
import type {
  DeviceAgentCommand,
  DeviceAgentDevice,
  DeviceAgentLocation,
  DeviceAgentPhoto,
  DeviceAgentPhotoGroup,
  DeviceAgentPhotoPrecheck,
} from '../../../types/deviceAgent'
import { DEVICE_AGENT_PHOTO_EVENT_TYPES } from '../../../services/deviceAgentService'
import { RequestError } from '../../../utils/request'
import deviceAgentMessagesEn from './deviceAgentMessages.en.json'
import deviceAgentMessagesZh from './deviceAgentMessages.zh.json'
import {
  DEVICE_AGENT_PHOTO_ACTION_ERROR_CODES,
  DEVICE_AGENT_PHOTO_AUDIT_DAY_OPTIONS,
  DEVICE_AGENT_PHOTO_EVENT_COLORS,
  DEVICE_AGENT_PHOTO_FAILURE_CODES,
  DEVICE_AGENT_PHOTO_LENSES,
  DEVICE_AGENT_PHOTO_LENS_STATUSES,
  DEVICE_AGENT_PHOTO_OUTCOME_COLORS,
  DEVICE_AGENT_PHOTO_REASON_CODES,
  DEVICE_AGENT_PHOTO_UNAVAILABLE_REASONS,
  DEVICE_AGENT_TAKE_PHOTO_ERROR_CODES,
  buildDeviceAgentPhotoFileName,
  checkDeviceAgentPhotoActionReason,
  checkDeviceAgentTakePhotoForm,
  createDeviceAgentPhotoAuditFilters,
  createDeviceAgentPhotoImageCache,
  describeDeviceAgentPhotoSummary,
  findDeviceAgentPhotoLocation,
  formatDeviceAgentPhotoAuditActor,
  formatDeviceAgentPhotoAuditDetail,
  formatDeviceAgentPhotoReasonCode,
  formatDeviceAgentPhotoRequester,
  getDeviceAgentPhotoActionBlocker,
  getDeviceAgentPhotoCommandSummary,
  getDeviceAgentPhotoGroupTime,
  getDeviceAgentPhotoImageError,
  getDeviceAgentPhotoNetworkLevel,
  getDeviceAgentPhotoPrecheckBlocker,
  getDeviceAgentPhotoSlots,
  isDeviceAgentPhotoAuditFiltered,
  parseDeviceAgentPhotoAuditCommandId,
  parseDeviceAgentPhotoResultDetail,
  pickDeviceAgentPhotoAuditDays,
  replaceDeviceAgentPhoto,
  toDeviceAgentPhotoEventQuery,
  type DeviceAgentPhotoCommandOutcome,
} from './photoLogic'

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

// 用真实中文文案做的 t：缺键直接抛错，插值按 {{name}} 替换。
const zhT = ((key: string, options?: Record<string, unknown>) => {
  const template = getMessage(deviceAgentMessagesZh as Messages, key)
  if (template === undefined) {
    throw new Error(`中文缺少文案键 ${key}`)
  }
  return template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options?.[name] ?? ''))
}) as unknown as TFunction

function device(overrides: Partial<DeviceAgentDevice> = {}): DeviceAgentDevice {
  return {
    deviceId: 'dev-1',
    storeCode: '1042',
    serialNumber: 'R52X1',
    manufacturer: 'samsung',
    model: 'SM-X810',
    androidRelease: '16',
    sdkInt: 36,
    securityPatch: '2026-11-01',
    agentVersionCode: 1,
    agentVersionName: '0.1.0',
    isDeviceOwner: true,
    appliedPolicyVersion: 3,
    enrolledAtUtc: '2026-12-01T00:00:00Z',
    lastHeartbeatAtUtc: '2026-12-05T01:50:00Z',
    lastHeartbeat: null,
    revokedAtUtc: null,
    revokedBy: null,
    canResetLockPassword: false,
    latestLockResetCommand: null,
    kioskState: null,
    kioskNeedsAttention: false,
    kioskAttentionReason: null,
    kioskOverride: 'follow',
    kioskOverrideNote: null,
    kioskOverrideChangedAtUtc: null,
    kioskOverrideChangedBy: null,
    kioskEffectiveLocked: false,
    kioskEffectiveSource: 'store',
    findDeviceInScope: true,
    findDeviceReporting: true,
    canFindDevice: true,
    latestFindCommand: null,
    batteryReporting: false,
    batteryAlerts: [],
    photoInScope: true,
    photoReporting: true,
    canTakePhoto: true,
    photoUnavailableReason: null,
    latestPhotoCommand: null,
    latestPhotoUploadedCount: 0,
    lostCase: null,
    canMarkLost: false,
    lostUnavailableReason: null,
    cashierRegister: null,
    batteryHealth: null,
    ...overrides,
  }
}

function command(overrides: Partial<DeviceAgentCommand> = {}): DeviceAgentCommand {
  return {
    commandId: 123,
    type: 'photo',
    status: 'Pending',
    requestedBy: 'SeanPan',
    requestedAtUtc: '2026-12-06T10:00:00Z',
    expiresAtUtc: '2026-12-06T10:30:00Z',
    deliveredAtUtc: null,
    finishedAtUtc: null,
    resultDetail: null,
    ...overrides,
  }
}

function precheck(overrides: Partial<DeviceAgentPhotoPrecheck> = {}): DeviceAgentPhotoPrecheck {
  return {
    canTakePhoto: true,
    unavailableReason: null,
    quotaLimit: 3,
    quotaRemaining: 2,
    quotaNextSlotAtUtc: '2026-12-07T01:00:00Z',
    commandPending: false,
    network: 'STORE',
    networkObservedAtUtc: '2026-12-06T10:00:00Z',
    ...overrides,
  }
}

function photo(overrides: Partial<DeviceAgentPhoto> = {}): DeviceAgentPhoto {
  return {
    photoId: 'p-front',
    commandId: 123,
    lens: 'front',
    capturedAtUtc: '2026-12-06T10:00:12Z',
    receivedAtUtc: '2026-12-06T10:00:20Z',
    width: 1600,
    height: 1200,
    bytes: 234567,
    isDark: false,
    expiresAtUtc: '2027-01-05T10:00:20Z',
    held: false,
    heldBy: null,
    heldAtUtc: null,
    holdReason: null,
    state: 'AVAILABLE',
    removedAtUtc: null,
    ...overrides,
  }
}

function group(overrides: Partial<DeviceAgentPhotoGroup> = {}): DeviceAgentPhotoGroup {
  return {
    commandId: 123,
    status: 'Done',
    resultDetail: 'front:OK back:OK',
    requestedBy: 'SeanPan',
    requestedAtUtc: '2026-12-06T10:00:00Z',
    finishedAtUtc: '2026-12-06T10:00:15Z',
    expiresAtUtc: '2026-12-06T10:30:00Z',
    storeCode: '1042',
    reasonCode: 'NOT_FOUND_IN_STORE',
    reasonNote: null,
    viewCount: 0,
    viewers: [],
    photos: [photo(), photo({ photoId: 'p-back', lens: 'back' })],
    ...overrides,
  }
}

function location(overrides: Partial<DeviceAgentLocation> = {}): DeviceAgentLocation {
  return {
    id: 1,
    reason: 'periodic',
    capturedAtUtc: '2026-12-06T10:00:00Z',
    receivedAtUtc: '2026-12-06T10:00:05Z',
    latitude: -33.8,
    longitude: 151.2,
    accuracyMeters: 20,
    provider: 'fused',
    isStale: false,
    wifiSsid: 'HB-1042',
    wifiBssid: 'aa:bb:cc:dd:ee:ff',
    clientIp: '1.2.3.4',
    batteryPercent: 80,
    charging: true,
    errorCode: null,
    ...overrides,
  }
}

// ---------- 拍照确认框的本地校验 ----------
{
  const empty = checkDeviceAgentTakePhotoForm({ reasonCode: null, note: '', acknowledged: false })
  assert(empty.reasonMissing && empty.acknowledgedMissing && !empty.valid, '没选理由、没勾知情：不能提交')
  assertEqual(empty.note, null, '没选「其它」时说明可以不写')
  assert(checkDeviceAgentTakePhotoForm({ reasonCode: 'NOT_FOUND_IN_STORE', note: '', acknowledged: true }).valid, '店内找不到 + 勾知情即可提交')
  assertEqual(
    checkDeviceAgentTakePhotoForm({ reasonCode: 'OTHER', note: '  短说明  ', acknowledged: true }).note,
    'tooShort',
    '选「其它」时去首尾空格后不足 10 个字',
  )
  assert(
    checkDeviceAgentTakePhotoForm({ reasonCode: 'OTHER', note: ' 0123456789 ', acknowledged: true }).valid,
    '选「其它」时去首尾空格后正好 10 个字合格',
  )
  assertEqual(
    checkDeviceAgentTakePhotoForm({ reasonCode: 'SUSPECTED_STOLEN', note: 'x'.repeat(201), acknowledged: true }).note,
    'tooLong',
    '任何理由下说明最多 200 字',
  )
  assert(
    !checkDeviceAgentTakePhotoForm({ reasonCode: 'SUSPECTED_STOLEN', note: '', acknowledged: false }).valid,
    '没勾知情不能提交',
  )
  assert(
    checkDeviceAgentTakePhotoForm({ reasonCode: 'BOGUS' as never, note: '', acknowledged: true }).reasonMissing,
    '认不出的理由码按没选',
  )
}

// ---------- 保全 / 取消保全 / 删除的理由 ----------
assertEqual(checkDeviceAgentPhotoActionReason('  abc  '), 'tooShort', '去首尾空格后不足 4 字')
assertEqual(checkDeviceAgentPhotoActionReason('交给警方'), null, '4 个字合格')
assertEqual(checkDeviceAgentPhotoActionReason('x'.repeat(200)), null, '200 字合格')
assertEqual(checkDeviceAgentPhotoActionReason('x'.repeat(201)), 'tooLong', '超过 200 字')

// ---------- 「拍照」按钮能不能点 ----------
assertEqual(getDeviceAgentPhotoActionBlocker(device()), null, '能拍、没有在等的指令：可以点')
assertEqual(getDeviceAgentPhotoActionBlocker(device({ revokedAtUtc: '2026-12-06T00:00:00Z', canTakePhoto: true })), 'REVOKED', '已吊销优先')
assertEqual(
  getDeviceAgentPhotoActionBlocker(device({ canTakePhoto: false, photoUnavailableReason: 'PERMISSION_NOT_GRANTED' })),
  'PERMISSION_NOT_GRANTED',
  '主后台给的原因原样带出',
)
assertEqual(getDeviceAgentPhotoActionBlocker(device({ canTakePhoto: false })), 'UNAVAILABLE', '不能拍却没给原因')
assertEqual(
  getDeviceAgentPhotoActionBlocker(device({ latestPhotoCommand: command({ status: 'Pending' }) })),
  'PENDING',
  '上一条拍照指令还在等',
)
assertEqual(
  getDeviceAgentPhotoActionBlocker(device({ latestPhotoCommand: command({ status: 'Done' }) })),
  null,
  '上一条已经有结果：可以再拍',
)

// ---------- 拍照前查一下 ----------
assertEqual(getDeviceAgentPhotoPrecheckBlocker(precheck()), null, '能拍、还有次数')
assertEqual(getDeviceAgentPhotoPrecheckBlocker(precheck({ canTakePhoto: false, quotaRemaining: 0 })), 'unavailable', '不能拍优先')
assertEqual(getDeviceAgentPhotoPrecheckBlocker(precheck({ commandPending: true })), 'pending', '已有一条在等')
assertEqual(getDeviceAgentPhotoPrecheckBlocker(precheck({ quotaRemaining: 0 })), 'quota', '24 小时内次数用完')
assertEqual(getDeviceAgentPhotoNetworkLevel('AWAY'), 'danger', '可能不在门店：红字')
assertEqual(getDeviceAgentPhotoNetworkLevel('UNKNOWN'), 'muted', '无法判断：灰字')
assertEqual(getDeviceAgentPhotoNetworkLevel('STORE'), 'normal', '在门店网络')

// ---------- 指令结果解析 ----------
assertEqual(parseDeviceAgentPhotoResultDetail(null), null, '没有结果')
assertEqual(parseDeviceAgentPhotoResultDetail('   '), null, '空白结果')
{
  const parsed = parseDeviceAgentPhotoResultDetail('front:OK,dark back:CAMERA_IN_USE')
  assert(parsed?.kind === 'lenses', '两只镜头的结果')
  assertEqual(parsed.front?.status, 'OK', '前摄拍到')
  assertEqual(parsed.front?.dark, true, '前摄画面很暗')
  assertEqual(parsed.back?.status, 'CAMERA_IN_USE', '后摄相机被占用')
  assertEqual(parsed.back?.dark, false, '后摄没标暗')
}
{
  const parsed = parseDeviceAgentPhotoResultDetail('back:OK')
  assert(parsed?.kind === 'lenses' && parsed.front === null && parsed.back?.status === 'OK', '只有一只镜头的结果')
}
{
  const parsed = parseDeviceAgentPhotoResultDetail('front:WEIRD back:OK')
  assert(parsed?.kind === 'lenses' && parsed.front?.status === null && parsed.front.raw === 'WEIRD', '认不出的镜头状态保留原文')
}
{
  const parsed = parseDeviceAgentPhotoResultDetail('NOT_UNLOCKED')
  assert(parsed?.kind === 'code' && parsed.code === 'NOT_UNLOCKED', '整体原因码')
}
assertEqual(parseDeviceAgentPhotoResultDetail('front:OK front:OK')?.kind, 'text', '同一只镜头出现两次不猜，按原文')
assertEqual(parseDeviceAgentPhotoResultDetail('something broke')?.kind, 'text', '读不懂的按原文')
assertEqual(parseDeviceAgentPhotoResultDetail('deviceAgent.photo.ready')?.kind, 'text', '平板回的内容不能当文案键用')

// ---------- 指令摘要 ----------
{
  const waiting = getDeviceAgentPhotoCommandSummary(command(), 0)
  assertEqual(waiting.outcome, 'waiting', '还没被取走')
  assertEqual(
    getDeviceAgentPhotoCommandSummary(command({ deliveredAtUtc: '2026-12-06T10:00:01Z' }), 0).outcome,
    'delivered',
    '平板已取走、正在拍',
  )
  assertEqual(getDeviceAgentPhotoCommandSummary({ status: 'Pending', resultDetail: null }, 0).outcome, 'waiting', '照片组没有取走时间：按等平板取走')

  const done = getDeviceAgentPhotoCommandSummary(command({ status: 'Done', resultDetail: 'front:OK back:OK' }), 2)
  assertEqual(done.outcome, 'captured', '两张都传上来了')
  assertEqual(done.capturedCount, 2, '拍到两张')
  const describedDone = describeDeviceAgentPhotoSummary(done, zhT)
  assertEqual(describedDone.headline, '已拍到 2 张', '已拍到 N 张')
  assertEqual(describedDone.details.length, 0, '全部正常时没有补充行')

  const partial = getDeviceAgentPhotoCommandSummary(command({ status: 'Done', resultDetail: 'front:OK back:OK' }), 1)
  assertEqual(partial.outcome, 'awaitingUpload', '只传上来一张：等平板上传')
  const describedPartial = describeDeviceAgentPhotoSummary(partial, zhT)
  assertEqual(describedPartial.headline, '已拍到，等平板上传', '等平板上传的主状态')
  assertEqual(describedPartial.details[0], '已传上来 1 / 2 张', '上传进度')

  const noneYet = getDeviceAgentPhotoCommandSummary(command({ status: 'Done', resultDetail: 'front:OK back:OK' }), 0)
  assertEqual(noneYet.outcome, 'awaitingUpload', '一张都还没到：等平板上传')

  const oneLens = getDeviceAgentPhotoCommandSummary(command({ status: 'Done', resultDetail: 'front:OK,dark back:CAMERA_IN_USE' }), 1)
  assertEqual(oneLens.outcome, 'captured', '只拍到前摄且已传上来')
  assertEqual(oneLens.capturedCount, 1, '拍到 1 张')
  assertEqual(oneLens.lensIssues.length, 1, '后摄没拍到')
  assertEqual(oneLens.darkLenses.join(','), 'front', '前摄很暗')
  const describedOneLens = describeDeviceAgentPhotoSummary(oneLens, zhT)
  assertEqual(describedOneLens.headline, '已拍到 1 张', '只拍到一张')
  assert(describedOneLens.details.some((line) => line.startsWith('后摄：相机被占用')), '写明后摄为什么没拍到')
  assert(describedOneLens.details.some((line) => line.startsWith('画面很暗：前摄')), '写明哪只很暗')
  assert(
    !describeDeviceAgentPhotoSummary(oneLens, zhT, { lensIssues: false }).details.some((line) => line.startsWith('后摄')),
    '照片组里每格自己写原因，可以不重复',
  )

  const unreadable = getDeviceAgentPhotoCommandSummary(command({ status: 'Done', resultDetail: 'weird stuff' }), 1)
  assertEqual(unreadable.outcome, 'captured', '结果读不懂时以已经传上来的为准')
  assertEqual(unreadable.capturedCount, 1, '读不懂时按传上来的张数')
  assert(describeDeviceAgentPhotoSummary(unreadable, zhT).details.includes('结果：weird stuff'), '读不懂的结果照原文给出')

  const unreadableNothing = getDeviceAgentPhotoCommandSummary(command({ status: 'Done', resultDetail: null }), 0)
  assertEqual(unreadableNothing.outcome, 'awaitingUpload', '做完了但一张都没到：等平板上传')

  const busy = getDeviceAgentPhotoCommandSummary(command({ status: 'Failed', resultDetail: 'front:CAMERA_IN_USE back:CAMERA_IN_USE' }), 0)
  assertEqual(busy.outcome, 'failed', '两只都没拍到')
  assertEqual(
    describeDeviceAgentPhotoSummary(busy, zhT).headline,
    '拍照失败：相机被占用（收银 App 可能正在扫码），稍后再试',
    '两只原因一样只说一次',
  )

  const mixed = getDeviceAgentPhotoCommandSummary(command({ status: 'Failed', resultDetail: 'front:TIMEOUT back:NO_CAMERA' }), 0)
  assertEqual(
    describeDeviceAgentPhotoSummary(mixed, zhT).headline,
    '拍照失败：前摄：超时; 后摄：没有这一朝向的镜头',
    '两只原因不同分别说',
  )

  const disabled = getDeviceAgentPhotoCommandSummary(command({ status: 'Failed', resultDetail: 'DISABLED' }), 0)
  assertEqual(disabled.failureCode, 'DISABLED', '整体原因码')
  assertEqual(
    describeDeviceAgentPhotoSummary(disabled, zhT).headline,
    '拍照失败：平板上的拍照还没打开（新策略可能还没同步到平板）',
    '整体原因码翻成中文',
  )
  assertEqual(
    describeDeviceAgentPhotoSummary(getDeviceAgentPhotoCommandSummary(command({ status: 'Failed', resultDetail: 'oops' }), 0), zhT).headline,
    '拍照失败：oops',
    '认不出的失败原因照原文',
  )
  assertEqual(
    describeDeviceAgentPhotoSummary(getDeviceAgentPhotoCommandSummary(command({ status: 'Failed' }), 0), zhT).headline,
    '拍照失败',
    '没有原因时只写拍照失败',
  )

  const lost = getDeviceAgentPhotoCommandSummary(command({ status: 'Unknown', resultDetail: 'RESULT_NOT_REPORTED' }), 0)
  assertEqual(lost.outcome, 'unknown', '平板没报回结果')
  assertEqual(describeDeviceAgentPhotoSummary(lost, zhT).details.length, 0, '「没报回结果」不重复说两遍')
  assertEqual(getDeviceAgentPhotoCommandSummary(command({ status: 'Expired' }), 0).outcome, 'expired', '一直没来取')
  assertEqual(getDeviceAgentPhotoCommandSummary(command({ status: 'Unsupported' }), 0).outcome, 'unsupported', '管家太旧')
}

// ---------- 照片组的两格 ----------
{
  const full = getDeviceAgentPhotoSlots(group())
  assertEqual(full.map((slot) => slot.kind).join(','), 'photo,photo', '两张都在')
  assertEqual(full.map((slot) => slot.lens).join(','), 'front,back', '前摄在前')

  const waitingBack = getDeviceAgentPhotoSlots(group({ photos: [photo()] }))
  assertEqual(waitingBack.map((slot) => slot.kind).join(','), 'photo,awaitingUpload', '后摄拍到了还没传上来')

  const busyBack = getDeviceAgentPhotoSlots(group({ resultDetail: 'front:OK back:CAMERA_IN_USE', photos: [photo()] }))
  assertEqual(busyBack[1].kind, 'notCaptured', '后摄没拍到')
  assertEqual(busyBack[1].result?.status, 'CAMERA_IN_USE', '没拍到的原因')

  const noBack = getDeviceAgentPhotoSlots(group({ resultDetail: 'front:OK back:NO_CAMERA', photos: [photo()] }))
  assertEqual(noBack[1].kind, 'noCamera', '没有后摄')

  const pending = getDeviceAgentPhotoSlots(group({ status: 'Pending', resultDetail: null, photos: [] }))
  assertEqual(pending.map((slot) => slot.kind).join(','), 'none,none', '还在等平板：两格都空')

  const failed = getDeviceAgentPhotoSlots(group({ status: 'Failed', resultDetail: 'DISABLED', photos: [] }))
  assertEqual(failed.map((slot) => slot.kind).join(','), 'none,none', '整条失败：两格都空')

  const unreadable = getDeviceAgentPhotoSlots(group({ resultDetail: null, photos: [] }))
  assertEqual(unreadable.map((slot) => slot.kind).join(','), 'awaitingUpload,awaitingUpload', '做完了但结果读不懂：等照片')

  const deleted = getDeviceAgentPhotoSlots(group({ photos: [photo({ state: 'DELETED', removedAtUtc: '2026-12-07T00:00:00Z' })] }))
  assertEqual(deleted[0].kind, 'photo', '删掉的照片仍占一格（显示已删除）')
  assertEqual(deleted[0].photo?.state, 'DELETED', '带着照片状态')
}

// ---------- 照片组时间与就近位置 ----------
assertEqual(
  getDeviceAgentPhotoGroupTime(group({ photos: [photo({ capturedAtUtc: '2026-12-06T10:00:14Z' }), photo({ capturedAtUtc: '2026-12-06T10:00:12Z' })] })),
  '2026-12-06T10:00:12.000Z',
  '取最早一张照片的拍摄时间',
)
assertEqual(getDeviceAgentPhotoGroupTime(group({ photos: [] })), '2026-12-06T10:00:15Z', '没有照片用完成时间')
assertEqual(getDeviceAgentPhotoGroupTime(group({ photos: [], finishedAtUtc: null })), '2026-12-06T10:00:00Z', '再没有用下达时间')
{
  const items = [
    location({ id: 3, capturedAtUtc: '2026-12-06T10:20:00Z' }),
    location({ id: 2, capturedAtUtc: '2026-12-06T10:05:00Z' }),
    location({ id: 1, capturedAtUtc: '2026-12-06T09:50:00Z' }),
  ]
  assertEqual(findDeviceAgentPhotoLocation(items, '2026-12-06T10:00:12Z')?.id, 2, '前后 15 分钟内取最近的一条')
  assertEqual(findDeviceAgentPhotoLocation(items, '2026-12-06T11:00:00Z'), null, '15 分钟内没有记录')
  assertEqual(findDeviceAgentPhotoLocation(items, null), null, '没有拍照时间')
  assertEqual(
    findDeviceAgentPhotoLocation([location({ id: 9, capturedAtUtc: null, receivedAtUtc: '2026-12-06T10:01:00Z' })], '2026-12-06T10:00:00Z')?.id,
    9,
    '没取到位置的记录按主后台收到时间算',
  )
}

// ---------- 下载文件名、替换照片、取图失败分类 ----------
assertEqual(buildDeviceAgentPhotoFileName('dev-1', 123, 'front'), 'device-dev-1-123-front.jpg', '与主后台同一格式')
assertEqual(buildDeviceAgentPhotoFileName('a/b:c', 7, 'back'), 'device-a_b_c-7-back.jpg', '不能进文件名的字符换成下划线')
{
  const groups = [group(), group({ commandId: 124, photos: [photo({ photoId: 'other', commandId: 124 })] })]
  const updated = replaceDeviceAgentPhoto(groups, photo({ held: true, heldBy: 'SeanPan' }))
  assertEqual(updated[0].photos[0].held, true, '替换成服务端回的那张')
  assertEqual(updated[0].photos[1], groups[0].photos[1], '同组其他照片不动')
  assertEqual(updated[1], groups[1], '别的组原样返回')
}
assertEqual(
  getDeviceAgentPhotoImageError(new RequestError('x', 404, { errorCode: 'DEVICE_AGENT_PHOTO_NOT_FOUND' })),
  'gone',
  '已删除 / 已过期',
)
assertEqual(getDeviceAgentPhotoImageError(new RequestError('x', 404)), 'gone', '404 也按不在了')
assertEqual(
  getDeviceAgentPhotoImageError(new RequestError('x', 503, { errorCode: 'DEVICE_AGENT_PHOTO_STORAGE_UNAVAILABLE' })),
  'storage',
  '存储读不出来',
)
assertEqual(getDeviceAgentPhotoImageError(new RequestError('x', 403)), 'failed', '其余按加载失败')
assertEqual(getDeviceAgentPhotoImageError(new Error('network')), 'failed', '网络错误按加载失败')

// ---------- 取图缓存：不重复请求、失败不自动重试、及时 revoke ----------
{
  interface Pending {
    photoId: string
    signal: AbortSignal
    resolve: (blob: Blob) => void
    reject: (error: unknown) => void
  }
  const requests: Pending[] = []
  const created: string[] = []
  const revoked: string[] = []
  let changes = 0
  let urlSeq = 0
  const cache = createDeviceAgentPhotoImageCache({
    fetchBlob: (photoId, signal) => new Promise<Blob>((resolve, reject) => {
      requests.push({ photoId, signal, resolve, reject })
    }),
    onChange: () => {
      changes += 1
    },
    urlApi: {
      createObjectURL: () => {
        urlSeq += 1
        const url = `blob:test-${urlSeq}`
        created.push(url)
        return url
      },
      revokeObjectURL: (url) => {
        revoked.push(url)
      },
    },
  })
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

  const first = cache.load('a')
  void cache.load('a')
  assertEqual(requests.length, 1, '同一张正在取时不重复请求')
  assertEqual(cache.get('a')?.status, 'loading', '取图中')
  requests[0].resolve(new Blob(['x'], { type: 'image/jpeg' }))
  await first
  const loaded = cache.get('a')
  assert(loaded?.status === 'loaded' && loaded.url === 'blob:test-1', '取到后给 blob: 地址')
  await cache.load('a')
  assertEqual(requests.length, 1, '已经取到的不再请求（大图复用缩略图的 blob）')
  assert(changes >= 2, '取图开始和结束都通知重画')

  const failing = cache.load('b')
  requests[1].reject(new RequestError('x', 503))
  await failing
  const failed = cache.get('b')
  assert(failed?.status === 'error' && failed.error === 'storage', '取图失败记下原因')
  await cache.load('b')
  assertEqual(requests.length, 2, '失败过的不自动重试（每次请求都记一条查看）')
  const retry = cache.load('b', { retry: true })
  assertEqual(requests.length, 3, '点重试才再取')
  requests[2].resolve(new Blob(['y']))
  await retry

  cache.retain(['b'])
  assertEqual(cache.get('a'), undefined, '刷新后不在列表里的照片从缓存去掉')
  assert(revoked.includes('blob:test-1'), '去掉时 revoke 它的 blob: 地址')

  cache.remove('b')
  assertEqual(cache.get('b'), undefined, '删掉的照片从缓存去掉')
  assert(revoked.includes('blob:test-2'), '删掉时 revoke')

  const late = cache.load('c')
  const lateRequest = requests[3]
  cache.dispose()
  assert(lateRequest.signal.aborted, '卸载时中止在途请求')
  const changesBefore = changes
  lateRequest.resolve(new Blob(['z']))
  await late
  await flush()
  assertEqual(created.length, 2, '卸载后迟到的字节不再生成 blob: 地址')
  assertEqual(changes, changesBefore, '卸载后不再回调')
  await cache.load('d')
  assertEqual(requests.length, 4, '卸载后不再请求')
}

{
  // 卸载时把还留着的 blob: 地址全部 revoke。
  const revoked: string[] = []
  const cache = createDeviceAgentPhotoImageCache({
    fetchBlob: async () => new Blob(['x']),
    onChange: () => undefined,
    urlApi: { createObjectURL: () => 'blob:keep', revokeObjectURL: (url) => revoked.push(url) },
  })
  await cache.load('a')
  cache.dispose()
  assertEqual(revoked.join(','), 'blob:keep', '卸载时 revoke 全部')
}

// ---------- 拍照审计明细（第 2 期） ----------
{
  // 操作人：平板上传记 device-agent、到期清理记 system，显示成「平板」「系统」；其余登录名原样。
  assertEqual(formatDeviceAgentPhotoAuditActor('device-agent', zhT), '平板', 'device-agent 显示成平板')
  assertEqual(formatDeviceAgentPhotoAuditActor('system', zhT), '系统', 'system 显示成系统')
  assertEqual(formatDeviceAgentPhotoAuditActor('SeanPan', zhT), 'SeanPan', '登录名原样')
  assertEqual(formatDeviceAgentPhotoAuditActor(null, zhT), null, '没有操作人为 null')

  // 理由码：认识的翻成中文，认不出的按原文。
  assertEqual(formatDeviceAgentPhotoReasonCode('SUSPECTED_STOLEN', zhT), '疑似被盗或被带走', '理由码转中文')
  assertEqual(formatDeviceAgentPhotoReasonCode('NEW_REASON', zhT), 'NEW_REASON', '认不出的理由码按原文')
  assertEqual(formatDeviceAgentPhotoReasonCode('LOST_MODE_AUTO', zhT), '丢失模式自动拍照', '丢失模式自动拍的理由码')
  assertEqual(formatDeviceAgentPhotoRequester('lost-mode', zhT), '系统（丢失模式）', '自动拍照的下达人不是登录名')
  assertEqual(formatDeviceAgentPhotoRequester('SeanPan', zhT), 'SeanPan', '人下的指令显示登录名')
  assertEqual(formatDeviceAgentPhotoRequester(null, zhT), null, '没有下达人为 null')
  assertEqual(formatDeviceAgentPhotoReasonCode(null, zhT), null, '没有理由码为 null')

  // 说明：上传事件的「宽x高 字节B[ dark]」翻成人话；其余与读不懂的按原文。
  assertEqual(
    formatDeviceAgentPhotoAuditDetail({ eventType: 'UPLOADED', detail: '1600x1200 234567B dark' }, zhT),
    '1600 × 1200 · 229 KB · 画面很暗',
    '上传说明：尺寸、大小、很暗',
  )
  assertEqual(formatDeviceAgentPhotoAuditDetail({ eventType: 'UPLOADED', detail: '800x600 100B' }, zhT), '800 × 600 · 1 KB', '不足 1 KB 按 1 KB')
  assertEqual(formatDeviceAgentPhotoAuditDetail({ eventType: 'UPLOADED', detail: 'weird' }, zhT), 'weird', '读不懂的上传说明按原文')
  assertEqual(
    formatDeviceAgentPhotoAuditDetail({ eventType: 'DELETED', detail: '1600x1200 234567B' }, zhT),
    '1600x1200 234567B',
    '只有上传事件才按尺寸解析',
  )
  assertEqual(formatDeviceAgentPhotoAuditDetail({ eventType: 'HELD', detail: '  交给警方  ' }, zhT), '交给警方', '理由去首尾空格')
  assertEqual(formatDeviceAgentPhotoAuditDetail({ eventType: 'VIEWED', detail: null }, zhT), null, '没有说明为 null')

  // 从照片组点「审计」：盖得住下达时间的最小天数选项（留 1 小时余量），读不懂时用 366。
  const now = Date.parse('2026-12-06T12:00:00Z')
  const daysAgo = (days: number) => new Date(now - days * 24 * 60 * 60 * 1000).toISOString()
  assertEqual(pickDeviceAgentPhotoAuditDays(daysAgo(0.5), now), 7, '半天前 → 7 天')
  assertEqual(pickDeviceAgentPhotoAuditDays(daysAgo(6.9), now), 7, '6.9 天前 → 7 天')
  assertEqual(pickDeviceAgentPhotoAuditDays(daysAgo(6.99), now), 30, '离 7 天不到 1 小时 → 30 天')
  assertEqual(pickDeviceAgentPhotoAuditDays(daysAgo(45), now), 90, '45 天前 → 90 天')
  assertEqual(pickDeviceAgentPhotoAuditDays(daysAgo(200), now), 366, '200 天前 → 366 天')
  assertEqual(pickDeviceAgentPhotoAuditDays(daysAgo(500), now), 366, '超过一年也只能 366 天')
  assertEqual(pickDeviceAgentPhotoAuditDays('2026-12-07T00:00:00Z', now), 7, '下达时间在未来（时钟偏差）→ 7 天')
  assertEqual(pickDeviceAgentPhotoAuditDays(null, now), 366, '没有下达时间 → 366 天')
  assertEqual(pickDeviceAgentPhotoAuditDays('bad', now), 366, '读不懂的下达时间 → 366 天')

  // 指令号输入框。
  assertEqual(parseDeviceAgentPhotoAuditCommandId(''), null, '空着不按指令号筛')
  assertEqual(parseDeviceAgentPhotoAuditCommandId(' 123 '), 123, '去首尾空格')
  assertEqual(parseDeviceAgentPhotoAuditCommandId('0'), 'invalid', '0 不合格')
  assertEqual(parseDeviceAgentPhotoAuditCommandId('-1'), 'invalid', '负数不合格')
  assertEqual(parseDeviceAgentPhotoAuditCommandId('1.5'), 'invalid', '小数不合格')
  assertEqual(parseDeviceAgentPhotoAuditCommandId('12a'), 'invalid', '带字母不合格')
  assertEqual(parseDeviceAgentPhotoAuditCommandId('1234567890123456'), 'invalid', '超过 15 位不合格')

  // 打开时的预设：工具栏不带 → 默认 30 天、全部；照片组带指令号和天数；认不出的天数回到 30。
  const plain = createDeviceAgentPhotoAuditFilters()
  assertEqual(plain.days, 30, '默认 30 天')
  assertEqual(plain.commandId, '', '默认不按指令号筛')
  assertEqual(isDeviceAgentPhotoAuditFiltered(plain), false, '默认没有筛选')
  const fromGroup = createDeviceAgentPhotoAuditFilters({ commandId: 123, days: 90 })
  assertEqual(fromGroup.commandId, '123', '预填指令号')
  assertEqual(fromGroup.days, 90, '预填天数')
  assertEqual(isDeviceAgentPhotoAuditFiltered(fromGroup), true, '预填指令号算有筛选')
  assertEqual(createDeviceAgentPhotoAuditFilters({ commandId: -1, days: 45 }).commandId, '', '不合格的指令号不预填')
  assertEqual(createDeviceAgentPhotoAuditFilters({ days: 45 }).days, 30, '不在选项里的天数回到 30')
  assertEqual(isDeviceAgentPhotoAuditFiltered({ ...plain, actor: '   ' }), false, '只有空格不算筛选')
  assertEqual(isDeviceAgentPhotoAuditFiltered({ ...plain, eventType: 'VIEWED' }), true, '选了事件类型算筛选')

  // 筛选 + 分页 → 查询条件；指令号格式不对不发请求。
  const query = toDeviceAgentPhotoEventQuery({ ...fromGroup, actor: 'SeanPan', storeCode: '1042' }, 2, 100)
  assertEqual(
    JSON.stringify(query),
    JSON.stringify({ days: 90, storeCode: '1042', deviceId: '', eventType: null, actor: 'SeanPan', commandId: 123, page: 2, pageSize: 100 }),
    '筛选转成查询条件',
  )
  assertEqual(toDeviceAgentPhotoEventQuery({ ...plain, commandId: 'abc' }, 1, 50), null, '指令号格式不对不发请求')
  assertEqual(toDeviceAgentPhotoEventQuery(plain, 1, 50)?.commandId, null, '没填指令号为 null')

  // 每种事件都有颜色（含未知）。
  assertEqual(
    Object.keys(DEVICE_AGENT_PHOTO_EVENT_COLORS).sort().join(','),
    [...DEVICE_AGENT_PHOTO_EVENT_TYPES, 'UNKNOWN'].sort().join(','),
    '每种事件都有颜色',
  )
}

// ---------- 文案键齐全（模板拼出来的键 pageMessagesContract 扫不到，在这里逐个核对） ----------
const outcomes: DeviceAgentPhotoCommandOutcome[] = [
  'waiting', 'delivered', 'captured', 'awaitingUpload', 'failed', 'unsupported', 'expired', 'unknown', 'cancelled',
]
assertEqual(Object.keys(DEVICE_AGENT_PHOTO_OUTCOME_COLORS).length, outcomes.length, '每种结果都有颜色')
const dynamicKeys = [
  ...[...DEVICE_AGENT_PHOTO_UNAVAILABLE_REASONS, 'UNAVAILABLE', 'PENDING'].map((reason) => `deviceAgent.photo.blocked.${reason}`),
  ...outcomes.map((outcome) => `deviceAgent.photo.outcome.${outcome}`),
  ...DEVICE_AGENT_PHOTO_FAILURE_CODES.map((code) => `deviceAgent.photo.failure.${code}`),
  ...DEVICE_AGENT_PHOTO_LENSES.map((lens) => `deviceAgent.photo.lens.${lens}`),
  ...DEVICE_AGENT_PHOTO_LENS_STATUSES.map((status) => `deviceAgent.photo.lensStatus.${status}`),
  ...DEVICE_AGENT_PHOTO_REASON_CODES.map((code) => `deviceAgent.photo.confirm.reasons.${code}`),
  ...[7, 30, 90].map((days) => `deviceAgent.photo.list.daysOptions.${days}`),
  ...['DELETED', 'EXPIRED', 'UNKNOWN'].map((state) => `deviceAgent.photo.list.state.${state}`),
  ...['gone', 'storage', 'failed'].map((error) => `deviceAgent.photo.list.imageError.${error}`),
  ...['hold', 'unhold', 'delete'].flatMap((action) => [
    `deviceAgent.photo.list.actions.${action}`,
    `deviceAgent.photo.list.reasonModal.title.${action}`,
    `deviceAgent.photo.list.reasonModal.intro.${action}`,
    `deviceAgent.photo.list.success.${action}`,
  ]),
  ...[...DEVICE_AGENT_TAKE_PHOTO_ERROR_CODES, ...DEVICE_AGENT_PHOTO_ACTION_ERROR_CODES].map((code) => `deviceAgent.errors.${code}`),
  ...[...DEVICE_AGENT_PHOTO_EVENT_TYPES, 'UNKNOWN'].map((type) => `deviceAgent.photoAudit.events.${type}`),
  ...DEVICE_AGENT_PHOTO_AUDIT_DAY_OPTIONS.map((days) => `deviceAgent.photoAudit.daysOptions.${days}`),
]
for (const key of dynamicKeys) {
  assert(getMessage(deviceAgentMessagesZh as Messages, key), `中文缺少文案键 ${key}`)
  assert(getMessage(deviceAgentMessagesEn as Messages, key), `英文缺少文案键 ${key}`)
}
// 约定 5.3：下拍照指令的 7 个错误码都要有中文提示。
assertEqual(
  [...DEVICE_AGENT_TAKE_PHOTO_ERROR_CODES].sort().join(','),
  [
    'DEVICE_AGENT_DEVICE_NOT_FOUND',
    'DEVICE_AGENT_DEVICE_REVOKED',
    'DEVICE_AGENT_PHOTO_UNAVAILABLE',
    'DEVICE_AGENT_COMMAND_PENDING',
    'DEVICE_AGENT_PHOTO_QUOTA_EXCEEDED',
    'DEVICE_AGENT_INVALID_REQUEST',
    'DEVICE_AGENT_PHOTO_STORAGE_UNAVAILABLE',
  ].sort().join(','),
  '拍照错误码与约定 5.3 一致',
)

console.log('deviceAgent photoLogic.test: ok')
