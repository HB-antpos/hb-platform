import {
  DEVICE_AGENT_DEFAULT_PHOTO_DAYS,
  DEVICE_AGENT_PHOTO_EVENT_TYPES,
  buildDeviceAgentPhotoEventParams,
  clampDeviceAgentPhotoDays,
  clampDeviceAgentPhotoEventDays,
  createDefaultDeviceAgentFindDevicePhotoPolicy,
  deleteDeviceAgentPhoto,
  downloadDeviceAgentPhoto,
  getDeviceAgentDevices,
  getDeviceAgentPhotoBlob,
  getDeviceAgentPhotoEvents,
  getDeviceAgentPhotoPrecheck,
  getDeviceAgentPhotos,
  getDeviceAgentPolicy,
  holdDeviceAgentPhoto,
  takeDeviceAgentPhoto,
  unholdDeviceAgentPhoto,
} from './deviceAgentService'
import { RequestError } from '../utils/request'

// 远程拍照第 1 期的接口约定（四端约定 5.1–5.7）：路径、字段名、错误码逐字核对。
// 第 2 期拍照审计明细（第 2 期约定第 2 节）：参数夹取与响应白名单规范化也在这里核对。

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

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function readBody(call: { init?: RequestInit }) {
  return JSON.parse(String(call.init?.body)) as Record<string, unknown>
}

async function rejects(run: () => Promise<unknown>) {
  try {
    await run()
  } catch (error) {
    return error
  }
  throw new Error('应当失败却成功了')
}

const photoCommand = {
  commandId: 123,
  type: 'photo',
  status: 'Done',
  requestedBy: 'SeanPan',
  requestedAtUtc: '2026-12-06T10:00:00Z',
  expiresAtUtc: '2026-12-06T10:30:00Z',
  deliveredAtUtc: '2026-12-06T10:00:01Z',
  finishedAtUtc: '2026-12-06T10:00:15Z',
  resultDetail: 'front:OK back:OK,dark',
}

const deviceBase = {
  deviceId: 'dev/1',
  storeCode: '1042',
  enrolledAtUtc: '2026-12-01T00:00:00Z',
  lastHeartbeat: null,
}

const photoItem = (overrides: Record<string, unknown> = {}) => ({
  photoId: '6f1c2d3e-0000-4000-8000-000000000001',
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
})

const policyDocument = {
  cashier: { enabled: false, targetVersionCode: null, pilotVersionCode: null, pilotStoreCodes: [], blockUninstall: false, runtimePermissions: [] },
  rustdesk: { enabled: false },
  agent: { enabled: false, allStores: false, storeCodes: [] },
  systemUpdate: { type: 'none' },
  restrictions: [],
}

const originalFetch = globalThis.fetch
const calls: { url: string; init?: RequestInit }[] = []
let policyFindDevice: unknown = {
  enabled: true,
  allStores: false,
  storeCodes: ['1042'],
  // allStores 故意给成字符串：只认真正的 true；拍完提示明确写 false 才算关。
  photo: { enabled: true, allStores: 'yes', storeCodes: ['1042', 7], noticeAfterCapture: false, extra: 'x' },
}

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  calls.push({ url, init })
  const method = init?.method ?? 'GET'

  if (url.endsWith('/api/device-agent/admin/devices')) {
    return json({
      success: true,
      data: [
        {
          ...deviceBase,
          photoInScope: true,
          photoReporting: true,
          canTakePhoto: true,
          photoUnavailableReason: null,
          latestPhotoCommand: photoCommand,
          latestPhotoUploadedCount: 1,
        },
        // 旧版主后台：没有拍照这几个字段。
        { ...deviceBase, deviceId: 'dev-2' },
        // 内容异常：只认真正的 true、认得出的原因、非负的张数。
        {
          ...deviceBase,
          deviceId: 'dev-3',
          photoInScope: 'yes',
          canTakePhoto: 1,
          photoUnavailableReason: 'HACKED',
          latestPhotoCommand: { type: 'photo' },
          latestPhotoUploadedCount: -2,
        },
        { ...deviceBase, deviceId: 'dev-4', canTakePhoto: false, photoUnavailableReason: 'PERMISSION_NOT_GRANTED' },
      ],
    })
  }
  if (url.endsWith('/api/device-agent/admin/policy') && method === 'GET') {
    return json({
      success: true,
      data: {
        policyVersion: 5,
        document: { ...policyDocument, findDevice: policyFindDevice },
        updatedAtUtc: null,
        updatedBy: null,
        problems: [],
        availableCashierBuilds: [],
      },
    })
  }
  const precheckMatch = /\/devices\/([^/]+)\/photo-precheck$/.exec(url)
  if (precheckMatch) {
    const id = decodeURIComponent(precheckMatch[1])
    if (id === 'odd') {
      return json({ success: true, data: { canTakePhoto: 'yes', quotaLimit: 0, quotaRemaining: 'two', network: 'MARS' } })
    }
    if (id === 'over') {
      return json({ success: true, data: { canTakePhoto: true, quotaLimit: 3, quotaRemaining: 7.8, network: 'AWAY' } })
    }
    return json({
      success: true,
      data: {
        canTakePhoto: true,
        unavailableReason: null,
        quotaLimit: 3,
        quotaRemaining: 2,
        quotaNextSlotAtUtc: '2026-12-07T01:00:00Z',
        commandPending: false,
        network: 'STORE',
        networkObservedAtUtc: '2026-12-06T10:00:00Z',
      },
    })
  }
  if (/\/devices\/[^/]+\/photo$/.test(url)) {
    const body = readBody({ init })
    if (body.reasonCode === 'SUSPECTED_STOLEN') {
      return json({ success: false, errorCode: 'DEVICE_AGENT_PHOTO_QUOTA_EXCEEDED', message: '24 小时内的次数用完了' }, 409)
    }
    return json({ success: true, data: { ...deviceBase, canTakePhoto: true, latestPhotoCommand: { ...photoCommand, status: 'Pending' } } })
  }
  if (/\/devices\/[^/]+\/photos\?/.test(url)) {
    return json({
      success: true,
      data: {
        deviceId: 'dev/1',
        storeCode: '1042',
        retentionDays: 30,
        groups: [
          {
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
            viewCount: 2,
            viewers: ['SeanPan', 42, 'Amy'],
            // 后摄排在前面、夹着几条不合格的：前端要按前摄在前排好，丢掉不合格的。
            photos: [
              photoItem({ photoId: '6f1c2d3e-0000-4000-8000-000000000002', lens: 'back', state: 'DELETED', removedAtUtc: '2026-12-07T00:00:00Z' }),
              photoItem({ secret: 'must-not-leak', url: 'https://cos.example/x.jpg' }),
              photoItem({ photoId: '../etc/passwd' }),
              photoItem({ photoId: 'p3', lens: 'side' }),
              photoItem({ photoId: 'p4', commandId: 'x' }),
            ],
          },
          {
            commandId: 124,
            status: 'SomethingNew',
            resultDetail: null,
            requestedBy: 'Amy',
            requestedAtUtc: '2026-12-05T10:00:00Z',
            reasonCode: 'OTHER',
            reasonNote: '最后一次见到是在仓库门口',
            viewCount: -1,
            photos: [photoItem({ photoId: 'p5', commandId: 124, state: 'GONE', width: 0, bytes: 'big' })],
          },
          { status: 'Done' },
          'not-an-object',
        ],
      },
    })
  }
  if (/\/photos\/[^/?]+(\?download=1)?$/.test(url) && method === 'GET') {
    const id = decodeURIComponent(/\/photos\/([^/?]+)/.exec(url)?.[1] ?? '')
    if (id === 'gone') {
      return json({ success: false, errorCode: 'DEVICE_AGENT_PHOTO_NOT_FOUND', message: 'not found' }, 404)
    }
    if (id === 'storage') {
      return json({ success: false, errorCode: 'DEVICE_AGENT_PHOTO_STORAGE_UNAVAILABLE', message: 'cos' }, 503)
    }
    if (id === 'json-error') {
      return json({ success: false, errorCode: 'DEVICE_AGENT_PHOTO_NOT_FOUND', message: 'not found' })
    }
    return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { status: 200, headers: { 'content-type': 'image/jpeg' } })
  }
  const actionMatch = /\/photos\/([^/]+)\/(hold|unhold|delete)$/.exec(url)
  if (actionMatch && method === 'POST') {
    const [, id, action] = actionMatch
    if (id === 'held') {
      return json({ success: false, errorCode: 'DEVICE_AGENT_PHOTO_HELD', message: 'held' }, 409)
    }
    if (id === 'empty') {
      return json({ success: true, data: null })
    }
    return json({
      success: true,
      data: photoItem({
        photoId: decodeURIComponent(id),
        held: action === 'hold',
        heldBy: action === 'hold' ? 'SeanPan' : null,
        state: action === 'delete' ? 'DELETED' : 'AVAILABLE',
        removedAtUtc: action === 'delete' ? '2026-12-07T00:00:00Z' : null,
      }),
    })
  }
  if (/\/api\/device-agent\/admin\/photo-events(\?|$)/.test(url) && method === 'GET') {
    const params = new URL(url, 'http://localhost').searchParams
    if (params.get('actor') === 'bad') {
      return json({ success: false, errorCode: 'DEVICE_AGENT_INVALID_REQUEST', message: 'bad' }, 400)
    }
    if (params.get('actor') === 'legacy') {
      // 内容异常：页码、条数、天数、总数都读不懂，items 不是数组。
      return json({ success: true, data: { days: 'x', page: -4, pageSize: 9999, total: 'many', items: 'nope' } })
    }
    return json({
      success: true,
      data: {
        days: 30,
        page: 2,
        pageSize: 2,
        total: 1,
        items: [
          {
            id: 456,
            atUtc: '2026-12-06T10:00:00Z',
            eventType: 'VIEWED',
            actor: 'SeanPan',
            clientIp: '1.2.3.4',
            commandId: 123,
            deviceId: 'HB-xxxx',
            serialNumber: 'HA2PLL59',
            storeCode: '1042',
            reasonCode: null,
            detail: null,
            photoId: '6f1c2d3e-0000-4000-8000-000000000001',
            lens: 'front',
            secret: 'must-not-leak',
          },
          {
            id: 455,
            atUtc: '2026-12-06T09:59:00Z',
            eventType: 'HACKED',
            actor: 'x'.repeat(300),
            clientIp: null,
            commandId: -3,
            storeCode: '1042',
            reasonCode: 'SUSPECTED_STOLEN',
            detail: 'y'.repeat(800),
            photoId: '../etc/passwd',
            lens: 'side',
          },
          { eventType: 'VIEWED' },
          { id: 'abc', eventType: 'VIEWED' },
          'not-an-object',
        ],
      },
    })
  }
  throw new Error(`unexpected request ${method} ${url}`)
}) as typeof fetch

try {
  // ---------- 5.1 设备行新增字段 ----------
  const devices = await getDeviceAgentDevices()
  const [ready, legacy, odd, noPermission] = devices
  assertEqual(ready.photoInScope, true, '在拍照范围')
  assertEqual(ready.photoReporting, true, '在上报相机状态')
  assertEqual(ready.canTakePhoto, true, '能拍')
  assertEqual(ready.photoUnavailableReason, null, '能拍时没有原因')
  assertEqual(ready.latestPhotoCommand?.commandId, 123, '最近一条拍照指令')
  assertEqual(ready.latestPhotoCommand?.type, 'photo', '指令类型 photo')
  assertEqual(ready.latestPhotoCommand?.resultDetail, 'front:OK back:OK,dark', '结果原样保留给解析')
  assertEqual(ready.latestPhotoUploadedCount, 1, '已经传上来的张数')
  assertEqual(legacy.photoInScope, false, '旧版主后台没有这些字段：不在范围')
  assertEqual(legacy.canTakePhoto, false, '旧版主后台：不能拍')
  assertEqual(legacy.latestPhotoCommand, null, '旧版主后台：没有拍照指令')
  assertEqual(legacy.latestPhotoUploadedCount, 0, '旧版主后台：0 张')
  assertEqual(odd.photoInScope, false, '不是布尔 true 的不算')
  assertEqual(odd.canTakePhoto, false, '1 不算 true')
  assertEqual(odd.photoUnavailableReason, null, '认不出的原因不当文案键用')
  assertEqual(odd.latestPhotoCommand, null, '没有指令号的指令丢掉')
  assertEqual(odd.latestPhotoUploadedCount, 0, '负数张数按 0')
  assertEqual(noPermission.photoUnavailableReason, 'PERMISSION_NOT_GRANTED', '认得出的原因原样带出')

  // ---------- 5.7 策略正文 findDevice.photo ----------
  const policy = await getDeviceAgentPolicy()
  assertEqual(
    JSON.stringify(policy.document.findDevice.photo),
    JSON.stringify({ enabled: true, allStores: false, storeCodes: ['1042'], noticeAfterCapture: false }),
    '拍照策略：只认真正的 true，门店只收字符串，多余字段不进前端状态',
  )
  policyFindDevice = { enabled: true, allStores: true, storeCodes: [] }
  const legacyPolicy = await getDeviceAgentPolicy()
  assertEqual(
    JSON.stringify(legacyPolicy.document.findDevice.photo),
    JSON.stringify(createDefaultDeviceAgentFindDevicePhotoPolicy()),
    '旧正文没有 photo：按关，拍完提示默认开',
  )
  assertEqual(createDefaultDeviceAgentFindDevicePhotoPolicy().noticeAfterCapture, true, '默认拍完提示平板')
  policyFindDevice = { enabled: true, allStores: true, storeCodes: [], photo: { enabled: true, allStores: true, noticeAfterCapture: 'no' } }
  const stringNotice = await getDeviceAgentPolicy()
  assertEqual(stringNotice.document.findDevice.photo.noticeAfterCapture, true, '拍完提示只有明确写 false 才算关')
  policyFindDevice = { enabled: true, allStores: true, storeCodes: [], photo: 'on' }
  assertEqual((await getDeviceAgentPolicy()).document.findDevice.photo.enabled, false, 'photo 不是对象按关')

  // ---------- 5.2 拍照前查一下 ----------
  calls.length = 0
  const precheck = await getDeviceAgentPhotoPrecheck('dev/1')
  assert(calls[0].url.endsWith('/api/device-agent/admin/devices/dev%2F1/photo-precheck'), '拍照前检查：路径与设备编号转义')
  assertEqual(calls[0].init?.method ?? 'GET', 'GET', '拍照前检查用 GET')
  assertEqual(calls[0].init?.cache, 'no-store', '拍照前检查不让浏览器缓存')
  assertEqual(precheck.canTakePhoto, true, '能拍')
  assertEqual(precheck.quotaLimit, 3, '24 小时共 3 次')
  assertEqual(precheck.quotaRemaining, 2, '还剩 2 次')
  assertEqual(precheck.quotaNextSlotAtUtc, '2026-12-07T01:00:00Z', '下一次可拍时间')
  assertEqual(precheck.commandPending, false, '没有在等的')
  assertEqual(precheck.network, 'STORE', '在门店网络')
  assertEqual(precheck.networkObservedAtUtc, '2026-12-06T10:00:00Z', '依据的位置记录时间')
  const oddPrecheck = await getDeviceAgentPhotoPrecheck('odd')
  assertEqual(oddPrecheck.canTakePhoto, false, '不是布尔 true 不算能拍')
  assertEqual(oddPrecheck.quotaLimit, 3, '读不懂的总次数按 3')
  assertEqual(oddPrecheck.quotaRemaining, 0, '读不懂的剩余次数按 0，先拦着')
  assertEqual(oddPrecheck.network, 'UNKNOWN', '认不出的网络结论按无法判断')
  assertEqual(oddPrecheck.quotaNextSlotAtUtc, null, '没有下一次可拍时间')
  const overPrecheck = await getDeviceAgentPhotoPrecheck('over')
  assertEqual(overPrecheck.quotaRemaining, 3, '剩余次数不超过总次数')
  assertEqual(overPrecheck.network, 'AWAY', '可能不在门店')

  // ---------- 5.3 下拍照指令 ----------
  calls.length = 0
  const taken = await takeDeviceAgentPhoto('dev/1', { reasonCode: 'OTHER', reasonNote: '  最后一次见到是在仓库门口  ', acknowledged: true })
  assert(calls[0].url.endsWith('/api/device-agent/admin/devices/dev%2F1/photo'), '拍照：路径与设备编号转义')
  assertEqual(calls[0].init?.method, 'POST', '拍照用 POST')
  assertEqual(
    JSON.stringify(readBody(calls[0])),
    JSON.stringify({ reasonCode: 'OTHER', reasonNote: '最后一次见到是在仓库门口', acknowledged: true }),
    '正文字段逐字与约定一致，说明去首尾空格',
  )
  assertEqual(taken.latestPhotoCommand?.status, 'Pending', '返回带着刚下的这条拍照指令')
  calls.length = 0
  await takeDeviceAgentPhoto('dev/1', { reasonCode: 'NOT_FOUND_IN_STORE', reasonNote: '   ', acknowledged: true })
  assertEqual(readBody(calls[0]).reasonNote, null, '空着的说明传 null')
  const quotaError = await rejects(() => takeDeviceAgentPhoto('dev/1', { reasonCode: 'SUSPECTED_STOLEN', reasonNote: null, acknowledged: true }))
  assert(quotaError instanceof RequestError, '被拒时抛 RequestError')
  assertEqual(quotaError.status, 409, '保留 HTTP 状态码')
  assertEqual((quotaError.payload as { errorCode?: string }).errorCode, 'DEVICE_AGENT_PHOTO_QUOTA_EXCEEDED', '保留错误码')

  // ---------- 5.4 照片列表 ----------
  calls.length = 0
  const list = await getDeviceAgentPhotos('dev/1')
  assert(calls[0].url.endsWith('/api/device-agent/admin/devices/dev%2F1/photos?days=30'), '照片列表：默认 30 天')
  assertEqual(calls[0].init?.cache, 'no-store', '照片列表不让浏览器缓存')
  assertEqual(DEVICE_AGENT_DEFAULT_PHOTO_DAYS, 30, '默认 30 天')
  assertEqual(list.retentionDays, 30, '保留天数')
  assertEqual(list.groups.map((group) => group.commandId).join(','), '123,124', '没有指令号、不是对象的组丢掉')
  const [first, second] = list.groups
  assertEqual(first.photos.map((photo) => photo.lens).join(','), 'front,back', '前摄在前')
  assertEqual(first.photos.length, 2, '照片编号不合法、镜头不对、没有指令号的丢掉')
  assert(!('secret' in first.photos[0]) && !('url' in first.photos[0]), '照片里的多余字段（含存储地址）不进前端状态')
  assertEqual(first.photos[1].state, 'DELETED', '删掉的照片仍列出')
  assertEqual(first.photos[1].removedAtUtc, '2026-12-07T00:00:00Z', '删除时间')
  assertEqual(first.viewers.join(','), 'SeanPan,Amy', '看过的人只收字符串')
  assertEqual(first.viewCount, 2, '看过次数')
  assertEqual(second.status, 'Unknown', '认不出的指令状态按结果不明')
  assertEqual(second.viewCount, 0, '负数次数按 0')
  assertEqual(second.reasonNote, '最后一次见到是在仓库门口', '理由说明')
  assertEqual(second.photos[0].state, 'UNKNOWN', '认不出的照片状态当不能取图')
  assertEqual(second.photos[0].width, null, '0 宽当没有')
  assertEqual(second.photos[0].bytes, null, '不是数字的大小当没有')
  calls.length = 0
  await getDeviceAgentPhotos('dev/1', 365)
  assert(calls[0].url.endsWith('/photos?days=90'), '天数最多 90')
  assertEqual(clampDeviceAgentPhotoDays(0), 1, '天数最少 1')
  assertEqual(clampDeviceAgentPhotoDays(Number.NaN), 30, '读不懂的天数按 30')

  // ---------- 5.5 取图 ----------
  calls.length = 0
  const blob = await getDeviceAgentPhotoBlob('6f1c2d3e-0000-4000-8000-000000000001')
  assert(calls[0].url.endsWith('/api/device-agent/admin/photos/6f1c2d3e-0000-4000-8000-000000000001'), '取图路径，不带 download')
  assertEqual(calls[0].init?.cache, 'no-store', '取图不让浏览器缓存')
  assertEqual(calls[0].init?.credentials, 'include', '取图带登录态')
  assertEqual(blob.size, 4, '按 Blob 取回图片字节')
  assertEqual(blob.type, 'image/jpeg', 'JPEG')
  calls.length = 0
  await downloadDeviceAgentPhoto('6f1c2d3e-0000-4000-8000-000000000001')
  assert(calls[0].url.endsWith('/photos/6f1c2d3e-0000-4000-8000-000000000001?download=1'), '下载带 download=1，服务端据此记「下载」')
  const goneError = await rejects(() => getDeviceAgentPhotoBlob('gone'))
  assert(goneError instanceof RequestError && goneError.status === 404, '已删除 / 已过期：404')
  assertEqual((goneError.payload as { errorCode?: string }).errorCode, 'DEVICE_AGENT_PHOTO_NOT_FOUND', '404 带错误码')
  const storageError = await rejects(() => getDeviceAgentPhotoBlob('storage'))
  assert(storageError instanceof RequestError && storageError.status === 503, '存储读不出来：503')
  const jsonError = await rejects(() => getDeviceAgentPhotoBlob('json-error'))
  assert(jsonError instanceof RequestError, '200 却回 JSON 业务失败：不能当图片')
  assertEqual((jsonError.payload as { errorCode?: string }).errorCode, 'DEVICE_AGENT_PHOTO_NOT_FOUND', 'JSON 业务失败保留错误码')
  const controller = new AbortController()
  calls.length = 0
  await getDeviceAgentPhotoBlob('6f1c2d3e-0000-4000-8000-000000000001', controller.signal)
  assertEqual(calls[0].init?.signal, controller.signal, '取图可以中止（关掉抽屉、照片被删）')

  // ---------- 5.6 保全 / 取消保全 / 删除 ----------
  for (const [run, action] of [
    [holdDeviceAgentPhoto, 'hold'],
    [unholdDeviceAgentPhoto, 'unhold'],
    [deleteDeviceAgentPhoto, 'delete'],
  ] as const) {
    calls.length = 0
    const updated = await run('6f1c2d3e-0000-4000-8000-000000000001', '  交给警方  ')
    assert(calls[0].url.endsWith(`/api/device-agent/admin/photos/6f1c2d3e-0000-4000-8000-000000000001/${action}`), `${action}：路径`)
    assertEqual(calls[0].init?.method, 'POST', `${action} 用 POST`)
    assertEqual(JSON.stringify(readBody(calls[0])), JSON.stringify({ reason: '交给警方' }), `${action}：正文只有理由，去首尾空格`)
    assertEqual(updated.photoId, '6f1c2d3e-0000-4000-8000-000000000001', `${action} 返回更新后的这一张`)
  }
  const held = await holdDeviceAgentPhoto('p1', '交给警方')
  assertEqual(held.held, true, '保全后 held 为 true')
  const deleted = await deleteDeviceAgentPhoto('p1', '误拍到顾客')
  assertEqual(deleted.state, 'DELETED', '删除后状态 DELETED')
  const heldError = await rejects(() => deleteDeviceAgentPhoto('held', '误拍到顾客'))
  assert(heldError instanceof RequestError && heldError.status === 409, '保全中的照片不能删：409')
  assertEqual((heldError.payload as { errorCode?: string }).errorCode, 'DEVICE_AGENT_PHOTO_HELD', '错误码 DEVICE_AGENT_PHOTO_HELD')
  await rejects(() => holdDeviceAgentPhoto('empty', '交给警方'))

  // ---------- 第 2 期：拍照审计明细 ----------
  assertEqual(
    DEVICE_AGENT_PHOTO_EVENT_TYPES.join(','),
    'REQUESTED,UPLOADED,VIEWED,DOWNLOADED,HELD,UNHELD,DELETED,PURGED',
    '事件类型与约定一致',
  )
  calls.length = 0
  const events = await getDeviceAgentPhotoEvents()
  assert(calls[0].url.endsWith('/api/device-agent/admin/photo-events?days=30&page=1&pageSize=50'), `审计：默认 30 天、第 1 页、每页 50，空筛选不带：${calls[0].url}`)
  assertEqual(calls[0].init?.method ?? 'GET', 'GET', '审计用 GET')
  assertEqual(calls[0].init?.cache, 'no-store', '审计不让浏览器缓存')
  assertEqual(events.page, 2, '页码按服务端回的')
  assertEqual(events.pageSize, 2, '每页条数按服务端回的')
  assertEqual(events.days, 30, '天数按服务端回的')
  assertEqual(events.items.map((item) => item.id).join(','), '456,455', '没有合法编号、不是对象的行丢掉')
  assertEqual(events.total, 4, '总数不小于已翻过的条数加本页条数')
  const [viewed, odd2] = events.items
  assertEqual(viewed.eventType, 'VIEWED', '认得出的事件类型')
  assertEqual(viewed.actor, 'SeanPan', '操作人')
  assertEqual(viewed.clientIp, '1.2.3.4', 'IP')
  assertEqual(viewed.commandId, 123, '指令号')
  assertEqual(viewed.deviceId, 'HB-xxxx', '设备编号')
  assertEqual(viewed.serialNumber, 'HA2PLL59', '序列号')
  assertEqual(viewed.storeCode, '1042', '门店')
  assertEqual(viewed.photoId, '6f1c2d3e-0000-4000-8000-000000000001', '照片编号')
  assertEqual(viewed.lens, 'front', '镜头')
  assert(!('secret' in viewed), '多余字段不进前端状态')
  assertEqual(odd2.eventType, 'UNKNOWN', '认不出的事件类型当未知')
  assertEqual(odd2.actor?.length, 101, '操作人截到 100 字加省略号')
  assertEqual(odd2.detail?.length, 501, '说明截到 500 字加省略号')
  assertEqual(odd2.commandId, null, '不是正整数的指令号当没有')
  assertEqual(odd2.deviceId, '', '没有设备编号回空字符串')
  assertEqual(odd2.serialNumber, null, '没有序列号回 null')
  assertEqual(odd2.photoId, null, '不是 GUID 形状的照片编号当没有')
  assertEqual(odd2.lens, null, '镜头只认 front / back')
  assertEqual(odd2.reasonCode, 'SUSPECTED_STOLEN', '理由代码原样带出')

  calls.length = 0
  await getDeviceAgentPhotoEvents({
    days: 999,
    storeCode: '  1042  ',
    deviceId: 'dev/1',
    eventType: 'DELETED',
    actor: ' SeanPan ',
    commandId: 123,
    page: 3,
    pageSize: 500,
  })
  assert(
    calls[0].url.endsWith('/photo-events?days=366&storeCode=1042&deviceId=dev%2F1&eventType=DELETED&actor=SeanPan&commandId=123&page=3&pageSize=200'),
    `审计：天数最多 366、每页最多 200、文本去首尾空格：${calls[0].url}`,
  )
  const legacyEvents = await getDeviceAgentPhotoEvents({ actor: 'legacy', page: 3, pageSize: 20, days: 7 })
  assertEqual(legacyEvents.items.length, 0, 'items 不是数组按空')
  assertEqual(legacyEvents.days, 7, '读不懂的天数按这次请求的')
  assertEqual(legacyEvents.page, 1, '页码最少 1')
  assertEqual(legacyEvents.pageSize, 200, '每页条数最多 200')
  assertEqual(legacyEvents.total, 0, '读不懂的总数按 0')
  const invalidError = await rejects(() => getDeviceAgentPhotoEvents({ actor: 'bad' }))
  assert(invalidError instanceof RequestError && invalidError.status === 400, '参数不合法：400')
  assertEqual((invalidError.payload as { errorCode?: string }).errorCode, 'DEVICE_AGENT_INVALID_REQUEST', '错误码 DEVICE_AGENT_INVALID_REQUEST')

  // 参数夹取：与服务端同一口径，坏值不带（等于「全部」），不让整条请求变成 400。
  const clamped = buildDeviceAgentPhotoEventParams({
    days: 0,
    page: -2,
    pageSize: 0,
    commandId: 1.5,
    eventType: 'HACKED' as never,
    storeCode: '   ',
    deviceId: 'd'.repeat(80),
    actor: 'a'.repeat(120),
  })
  assertEqual(clamped.days, 1, '天数最少 1')
  assertEqual(clamped.page, 1, '页码最少 1')
  assertEqual(clamped.pageSize, 1, '每页最少 1')
  assertEqual(clamped.commandId, undefined, '指令号只认正整数')
  assertEqual(clamped.eventType, undefined, '事件类型只认白名单')
  assertEqual(clamped.storeCode, undefined, '空白门店不带')
  assertEqual(clamped.deviceId?.length, 64, '设备编号截到 64 字')
  assertEqual(clamped.actor?.length, 100, '操作人截到 100 字')
  assertEqual(buildDeviceAgentPhotoEventParams({ storeCode: 'S'.repeat(50) }).storeCode?.length, 40, '门店截到 40 字')
  assertEqual(buildDeviceAgentPhotoEventParams({ commandId: 0 }).commandId, undefined, '指令号 0 不带')
  assertEqual(buildDeviceAgentPhotoEventParams({ commandId: -5 }).commandId, undefined, '负的指令号不带')
  assertEqual(buildDeviceAgentPhotoEventParams({ commandId: Number.NaN }).commandId, undefined, 'NaN 指令号不带')
  assertEqual(buildDeviceAgentPhotoEventParams({ pageSize: Number.POSITIVE_INFINITY }).pageSize, 50, '读不懂的每页条数按 50')
  assertEqual(buildDeviceAgentPhotoEventParams({ page: 2.4 }).page, 2, '页码取整')
  assertEqual(clampDeviceAgentPhotoEventDays(Number.NaN), 30, '读不懂的天数按 30')
  assertEqual(clampDeviceAgentPhotoEventDays(366.4), 366, '366 天可以')
  assertEqual(clampDeviceAgentPhotoEventDays(400), 366, '天数最多 366')
} finally {
  globalThis.fetch = originalFetch
}

console.log('deviceAgentPhotoService.test: ok')
