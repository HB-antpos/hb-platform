import {
  changeDeviceAgentDeviceStore,
  clampDeviceAgentLocationDays,
  createDefaultDeviceAgentBatteryThresholds,
  createDeviceAgentEnrollmentToken,
  createDeviceAgentKioskUnlockCode,
  getDeviceAgentBattery,
  getDeviceAgentDevices,
  getDeviceAgentKioskOverrideHistory,
  getDeviceAgentLocations,
  getDeviceAgentPolicy,
  isValidDeviceAgentBatterySampleInterval,
  locateDeviceAgentDevice,
  normalizeDeviceAgentBatteryDays,
  resetDeviceAgentLockPassword,
  revokeDeviceAgentDevice,
  ringDeviceAgentDevice,
  saveDeviceAgentPolicy,
  setDeviceAgentKioskOverride,
  stopRingDeviceAgentDevice,
} from './deviceAgentService'
import { RequestError } from '../utils/request'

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

// 形状与服务端一致即可（一段 JSON 文本）；前端只透传给二维码组件，不看里面的内容。
const PROVISIONING_QR_PAYLOAD = JSON.stringify({
  'android.app.extra.PROVISIONING_DEVICE_ADMIN_COMPONENT_NAME': 'com.hbweb.deviceagent/.AdminReceiver',
  'android.app.extra.PROVISIONING_ADMIN_EXTRAS_BUNDLE': { enrollToken: 'ABCDEFGHJKLMNPQRSTUV', storeCode: '1042' },
})

const policyData = {
  policyVersion: 3,
  document: {
    cashier: {
      enabled: true,
      targetVersionCode: 21,
      pilotVersionCode: 22,
      pilotStoreCodes: ['1042', 7],
      blockUninstall: true,
      runtimePermissions: ['android.permission.CAMERA'],
      upgradeWindow: { enabled: true, startMinutes: 1320, endMinutes: 60 },
    },
    rustdesk: { enabled: true, blockUninstall: false, reinstallIfForeignInstaller: false },
    agent: { enabled: true, allStores: false, storeCodes: ['1042', 7] },
    systemUpdate: { type: 'windowed', startMinutes: 1320, endMinutes: 300 },
    restrictions: ['no_factory_reset', 'something_else', 'no_control_apps', 'no_debugging_features', 'no_config_screen_timeout'],
    // 第二项故意给成字符串：只认真正的 true。
    screen: { keyguardDisabled: true, stayOnWhilePluggedIn: 'yes' },
    kiosk: {
      enabled: true,
      allStores: false,
      storeCodes: ['1042', 7],
      settingsAccess: 'shortcuts',
      systemUi: ['powerMenu', 'home', 'keyguard', 'systemInfo'],
      // 默认为真的开关：只有明确写 false 才算关。
      autoLaunchCashier: false,
      enrollGraceMinutes: 30,
      blockDebugging: 'no',
      browser: { enabled: false, packageName: 'com.android.chrome', startUrl: 'https://hotbargain.vip', allowedUrls: ['hotbargain.vip', 1] },
      extraPackages: ['com.android.systemui', 'com.lenovo.extra'],
      maintenancePackages: ['com.android.vending', null],
    },
    findDevice: { enabled: true, allStores: false, storeCodes: ['1042', 7] },
    // 第 2 期：提醒开关与判定阈值。阈值不是整数的、缺项的用默认值；越界的整数原样显示（交给保存前校验）；多余的键丢掉。
    battery: {
      sampleIntervalMinutes: 10,
      notify: { enabled: false, channel: 'x' },
      thresholds: { overheatC: 55, hotDayMinutes: 2.5, cycleCountWatch: '900', cycleCountAlert: 200_000, secret: 1 },
    },
  },
  updatedAtUtc: '2026-12-05T01:00:00Z',
  updatedBy: 'admin',
  problems: ['版本中心里没有 versionCode 22 的收银正式包'],
  availableAgentVersionCode: 4,
  availableCashierBuilds: [
    { versionCode: 22, appVersion: '1.0.2', completedAtUtc: '2026-12-04T05:06:00Z', artifactUrl: 'https://x' },
    { versionCode: 21, appVersion: '', completedAtUtc: null },
    { versionCode: 0, appVersion: 'bad' },
    { versionCode: '23' },
    'not-an-object',
  ],
}

const deviceData = {
  deviceId: 'dev/1',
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
  lastHeartbeat: {
    agentVersionCode: 1,
    apps: [
      {
        package: 'com.hbweb.posipad',
        installedVersionCode: 20,
        installerPackage: 'com.hbweb.deviceagent',
        targetVersionCode: 21,
        lastOutcome: 'BLOCKED_BY_VERIFIER',
        lastDetail: 'x'.repeat(2000),
        failures: 2,
        nextAttemptAtMs: 1796432400000,
        upgradeWindow: { startMinutes: 1320, endMinutes: 60, note: 'x' },
        waitingForUpgradeWindow: true,
        // 平板可以上报任何多余字段，不能进前端状态
        extraHtml: '<img src=x onerror=alert(1)>',
      },
      { installedVersionCode: 1 },
      'not-an-object',
    ],
    policyProblems: ['unknown restriction', 42],
    sentAtMs: 1796432000000,
    // 收银 App 报给管家的收银机身份；多余字段同样不能进前端状态。
    cashier: { storeCode: '1042', deviceCode: 'POS_1042_0047', reportedAtMs: 1796431000000, note: 'x' },
    lockReset: { tokenRegistered: true, tokenActive: true, token: 'must-not-leak' },
    kiosk: {
      desired: true,
      state: 'LOCKED',
      lockTaskMode: 'LOCKED',
      homeIsAgent: true,
      settingsAccess: 'full',
      packages: ['com.hbweb.deviceagent', 'com.android.chrome', 3],
      browser: 'READY',
      screenLockSet: 'false',
      rustdeskAccessibilityOn: false,
      debuggingBlocked: true,
      maintenanceUntilMs: 0,
      lastChange: { atMs: 1796430000000, reason: 'POLICY', extra: 'x' },
      detail: 'd'.repeat(2000),
      unlockSecret: 'must-not-leak',
    },
    // 查找设备开着时的两节；多余字段、不是对应类型的值都不进前端状态。
    sound: {
      dnd: 'NONE',
      ringing: 'yes',
      lastRing: { startedAtMs: 1796432000000, endedAtMs: 1796432060000, endedBy: 'LOCAL_STOP', note: 'x' },
      volume: 7,
      media: { volume: 0, maxVolume: 15, muted: 'no', masterMuted: true, outputs: ['SPEAKER', 3, 'x'.repeat(500)], device: 'must-not-leak' },
    },
    wakeChannel: { state: 'CONNECTED', lastOkAtMs: 1796432100000, url: 'must-not-leak' },
    // 电池一节：current 17 个键原样；不是对应类型的值归一成 null；unavailable 只认能力类字段和四种原因。
    battery: {
      schema: 1,
      current: {
        atMs: 1796432000000,
        level: 87, status: 2, plugged: 1, health: 2,
        temperatureDeciC: 345, voltageMv: 4310,
        technology: 'Li-ion', present: true,
        cycleCount: 132, chargingState: 1, capacityLevel: null,
        chargeCounterUah: 8750000, currentNowUa: -1250000,
        thermalStatus: '0', skinTemperatureC: null, stateOfHealthPercent: 120,
        extraHtml: '<img src=x onerror=alert(1)>',
      },
      unavailable: {
        capacityLevel: 'NOT_REPORTED',
        skinTemperatureC: 'PERMISSION_DENIED',
        stateOfHealthPercent: 'SOMETHING_NEW',
        level: 'ERROR',
      },
      // 主后台本该删掉 samples；万一漏删，也不进前端状态。
      samples: { fields: ['seq'], rows: [[1]], dropped: 0 },
    },
    // 管理端接口本该删掉位置这一节；万一漏删，前端也不能把坐标放进设备状态。
    location: { latitude: -32.9, longitude: 151.7 },
    secret: 'must-not-leak',
  },
  canResetLockPassword: true,
  findDeviceInScope: true,
  findDeviceReporting: true,
  canFindDevice: true,
  latestFindCommand: {
    commandId: 20,
    type: 'ring',
    status: 'Cancelled',
    requestedBy: 'admin',
    requestedAtUtc: '2026-12-05T01:20:00Z',
    expiresAtUtc: '2026-12-05T01:30:00Z',
    deliveredAtUtc: null,
    finishedAtUtc: '2026-12-05T01:21:00Z',
    resultDetail: null,
  },
  batteryReporting: true,
  // 估算健康度：多余字段不进前端状态。
  batteryHealth: { estimatedCapacityMah: 9650, nominalCapacityMah: 10200, healthPercent: 95, statDate: '2026-12-05', secret: 'x' },
  batteryAlerts: [
    {
      id: 12, alertType: 'PLUGGED_DRAIN', severity: 1,
      openedAtUtc: '2026-12-06T03:05:00Z', lastSeenAtUtc: '2026-12-06T04:10:00Z', closedAtUtc: null,
      detail: '13:05–14:10 插着电从 62% 掉到 55%', secret: 'must-not-leak',
    },
    // 新版主后台加的类型照收（按原文显示）；级别比 2 大的按告警；没有编号、没有类型的丢掉。
    { id: 13, alertType: 'SWOLLEN', severity: 3, detail: 'x'.repeat(2000) },
    { alertType: 'OVERHEAT', severity: 2 },
    { id: 14, severity: 2 },
    'not-an-object',
  ],
  kioskState: 'LOCKED',
  kioskNeedsAttention: true,
  kioskAttentionReason: 'RUSTDESK_ACCESSIBILITY_OFF',
  // 本机锁机设置（设备级）：主后台按策略 + 本机设置算出的要求与来源。
  kioskOverride: 'lock',
  kioskOverrideNote: '单独锁这台测试机',
  kioskOverrideChangedAtUtc: '2026-12-06T09:00:00Z',
  kioskOverrideChangedBy: 'admin',
  kioskEffectiveLocked: true,
  kioskEffectiveSource: 'device',
  latestLockResetCommand: {
    commandId: 12,
    type: 'reset_lock_password',
    status: 'Failed',
    requestedBy: 'admin',
    requestedAtUtc: '2026-12-05T01:00:00Z',
    expiresAtUtc: '2026-12-06T01:00:00Z',
    deliveredAtUtc: '2026-12-05T01:10:00Z',
    finishedAtUtc: '2026-12-05T01:10:05Z',
    resultDetail: 'y'.repeat(2000),
  },
}

const originalFetch = globalThis.fetch
const calls: Array<{ url: string; init?: RequestInit }> = []
// 保存后的回包故意不带 agent、screen、availableAgentVersionCode 与收银的升级时间段：旧版主后台就是这样回的。
let policyPutResponse: () => Response = () => json({
  success: true,
  data: {
    ...policyData,
    policyVersion: 4,
    document: {
      ...policyData.document,
      agent: undefined,
      screen: undefined,
      kiosk: undefined,
      findDevice: undefined,
      battery: undefined,
      cashier: { ...policyData.document.cashier, upgradeWindow: undefined },
    },
    availableAgentVersionCode: undefined,
  },
})

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  calls.push({ url, init })
  const method = init?.method ?? 'GET'

  if (url.endsWith('/api/device-agent/admin/devices')) {
    return json({
      success: true,
      data: [
        deviceData,
        // 从未上报的平板：心跳相关字段全是 null（服务端也可能直接不带这些字段）
        // 锁机状态不在白名单里的（新版管家加了状态、或内容异常）当没有。
        {
          deviceId: 'dev-2',
          storeCode: '1017',
          enrolledAtUtc: '2026-12-04T00:00:00Z',
          lastHeartbeat: null,
          kioskState: 'HACKED',
          kioskNeedsAttention: 'yes',
          kioskAttentionReason: 'WHATEVER',
          // 估算满电不是正数：整项当没有。
          batteryHealth: { estimatedCapacityMah: 0, nominalCapacityMah: 10200, healthPercent: 0, statDate: '2026-12-05' },
          // 本机锁机设置的值认不出：按跟随策略、不锁、来源 policyOff。
          kioskOverride: 'FORCE',
          kioskEffectiveLocked: 'true',
          kioskEffectiveSource: 'schedule',
        },
        // 旧版收银 App 不报身份（cashier 为 null），或只报了一半：都当没对上。
        // 同一台上的应用项是旧版管家的形状（没有升级时间段两项），另一项的时间段不合法：都按没有处理。
        {
          deviceId: 'dev-3',
          storeCode: '1012',
          lastHeartbeat: {
            apps: [
              { package: 'com.hbweb.posipad', installedVersionCode: 20, targetVersionCode: 21 },
              {
                package: 'com.hbweb.rustdesk',
                upgradeWindow: { startMinutes: 1320, endMinutes: 1440 },
                waitingForUpgradeWindow: 'yes',
              },
            ],
            cashier: { storeCode: '1012' },
            kiosk: 'LOCKED',
          },
          // 机型对照表里没有标称容量：健康度一律为 null（即使服务端误带了）；日期格式不对当没有。
          batteryHealth: { estimatedCapacityMah: 9650.4, nominalCapacityMah: null, healthPercent: 95, statDate: '12/05/2026' },
        },
        { storeCode: 'no-id' },
      ],
    })
  }
  if (url.endsWith('/api/device-agent/admin/policy') && method === 'GET') {
    return json({ success: true, data: policyData })
  }
  if (url.endsWith('/api/device-agent/admin/policy') && method === 'PUT') {
    return policyPutResponse()
  }
  if (url.endsWith('/api/device-agent/admin/enrollment-tokens')) {
    // 服务器没放管家安装包时不带二维码内容：用有效期 60 分钟那次请求模拟。
    const withQr = readBody({ init }).validMinutes !== 60
    return json({
      success: true,
      data: {
        token: 'ABCDE-FGHJK-LMNPQ-RSTUV',
        storeCode: '1042',
        expiresAtUtc: '2026-12-06T01:00:00Z',
        ...(withQr ? { provisioningQrPayload: PROVISIONING_QR_PAYLOAD } : {}),
      },
    })
  }
  if (url.includes('/reset-lock-password')) {
    return json({
      success: true,
      data: {
        ...deviceData,
        latestLockResetCommand: { commandId: 13, status: 'SomethingNew', requestedBy: 'admin' },
      },
    })
  }
  if (url.includes('/locations?')) {
    return json({
      success: true,
      data: {
        deviceId: 'dev/1',
        storeCode: '1042',
        lastHeartbeatAtUtc: '2026-12-05T01:50:00Z',
        items: [
          {
            id: 3,
            reason: 'locate',
            capturedAtUtc: '2026-12-05T01:40:00Z',
            receivedAtUtc: '2026-12-05T01:40:05Z',
            latitude: -32.9283,
            longitude: 151.7817,
            accuracyMeters: 35,
            provider: 'fused',
            isStale: false,
            wifiSsid: 'HB-Store',
            wifiBssid: 'aa:bb:cc:dd:ee:ff',
            clientIp: '1.2.3.4',
            batteryPercent: 87,
            charging: true,
            errorCode: null,
            extraHtml: '<img src=x onerror=alert(1)>',
          },
          // 只有一半坐标、精度为负、电量越界：坐标当没有，其余照收。
          { id: 2, reason: 'periodic', receivedAtUtc: '2026-12-05T01:00:00Z', latitude: -32.9, accuracyMeters: -1, batteryPercent: 120, isStale: 'true', wifiSsid: 'w'.repeat(300) },
          // 纬度越界：当没有坐标。
          { id: 1, latitude: 95, longitude: 151.7, errorCode: 'NO_FIX' },
          { reason: 'no-id' },
          'not-an-object',
        ],
      },
    })
  }
  if (url.includes('/battery?')) {
    // 天数原样回（30 天那次故意不回 days，看前端是否按请求的天数兜底）。
    const days = Number(new URL(url, 'http://localhost').searchParams.get('days'))
    return json({
      success: true,
      data: {
        deviceId: 'dev/1',
        storeCode: '1042',
        ...(days === 30 ? {} : { days }),
        lastHeartbeatAtUtc: '2026-12-06T04:10:00Z',
        samples: days === 30 ? [] : [
          // 故意乱序：前端要按时间排成升序。
          { sampledAtUtc: '2026-12-06T04:05:00Z', level: 88, status: 2, plugged: 1, temperatureDeciC: 344, voltageMv: 4312, health: 2, chargingState: 1, thermalStatus: 0, seq: 9 },
          { sampledAtUtc: '2026-12-06T03:55:00Z', level: 140, status: null, plugged: 0, temperatureDeciC: '330' },
          { sampledAtUtc: 'not-a-time', level: 50 },
          { level: 50 },
        ],
        daily: [
          { statDate: '2026-12-05', sampleCount: 250, pluggedMinutes: 1200, minLevel: 40, maxLevel: 100, maxTemperatureDeciC: 412, avgTemperatureDeciC: 330, minutesAtOrAbove42C: 15, minutesAtOrAbove45C: 0, pluggedNotChargingMinutes: 0, maxPluggedDropIn60Min: 2, lastHealth: 2, lastCycleCount: 132, maxThermalStatus: 1, estimatedCapacityMah: 9650 },
          // 计数类缺失按 0，其余缺失为 null；日期不是 yyyy-MM-dd 的丢掉。
          { statDate: '2026-12-03', minLevel: null },
          { statDate: '12/04/2026', sampleCount: 1 },
        ],
        alerts: [
          { id: 12, alertType: 'PLUGGED_DRAIN', severity: 1, openedAtUtc: '2026-12-06T03:05:00Z', closedAtUtc: null },
          { id: 9, alertType: 'OVERHEAT', severity: 2, openedAtUtc: '2026-11-20T03:05:00Z', closedAtUtc: '2026-11-20T05:00:00Z' },
        ],
      },
    })
  }
  if (/\/devices\/[^/]+\/(locate|ring|stop-ring)$/.test(url)) {
    // 服务端回更新后的这一行，里面带着刚下的这条指令。
    const type = url.endsWith('/stop-ring') ? 'stop_ring' : url.endsWith('/ring') ? 'ring' : 'locate'
    return json({
      success: true,
      data: { ...deviceData, latestFindCommand: { commandId: 21, type, status: 'Pending', requestedBy: 'admin' } },
    })
  }
  if (url.endsWith('/kiosk-override') && method === 'PUT') {
    // 服务端回改后的这一行：模式和备注取自请求正文。
    const body = readBody({ init })
    return json({
      success: true,
      data: {
        ...deviceData,
        kioskOverride: body.mode,
        kioskOverrideNote: body.note,
        kioskEffectiveLocked: body.mode === 'lock',
        kioskEffectiveSource: body.mode === 'follow' ? 'store' : 'device',
      },
    })
  }
  if (url.endsWith('/kiosk-override/history')) {
    return json({
      success: true,
      data: [
        { id: 7, storeCode: '1042', fromMode: 'follow', toMode: 'lock', note: '测试机', changedBy: 'admin', changedAtUtc: '2026-12-06T09:00:00Z', secret: 'must-not-leak' },
        // 认不出的模式按跟随策略；缺的字段归一成 null。
        { id: 6, storeCode: '1017', fromMode: 'weird', toMode: 'unlock' },
        // 没有编号、不是对象的丢掉。
        { fromMode: 'lock', toMode: 'follow' },
        'not-an-object',
        // 服务端最多回 50 条：多出来的不进前端状态。
        ...Array.from({ length: 60 }, (_, index) => ({ id: 100 + index, fromMode: 'follow', toMode: 'lock' })),
      ],
    })
  }
  if (url.endsWith('/kiosk-unlock-code')) {
    // 用口令区分服务端回什么：正常回 8 位数字；BADCODE1 模拟回了别的形状。
    const body = readBody({ init })
    return json({ success: true, data: { code: body.challenge === 'BADCODE1' ? '12ab' : '37580618' } })
  }
  if (url.endsWith('/store')) {
    // 服务端回改后的这一行：门店号取自请求正文。
    return json({ success: true, data: { ...deviceData, storeCode: readBody({ init }).storeCode } })
  }
  if (url.includes('/revoke')) {
    return json({ success: true, data: { ...deviceData, revokedAtUtc: '2026-12-05T02:00:00Z', revokedBy: 'admin' } })
  }
  return json({ success: false, message: 'unexpected' }, 500)
}) as typeof fetch

try {
  // ---------- 受管平板列表 ----------
  const devices = await getDeviceAgentDevices()
  assertEqual(devices.length, 3, '没有设备编号的行被丢弃')
  const [first, second] = devices
  assertEqual(first.deviceId, 'dev/1', '设备编号')
  assertEqual(first.isDeviceOwner, true, '设备所有者')
  assertEqual(first.lastHeartbeat?.apps.length, 1, '没有包名或不是对象的应用项被丢弃')
  const reportedApp = first.lastHeartbeat?.apps[0]
  assert(reportedApp, '应有一个应用')
  assertEqual(reportedApp.packageName, 'com.hbweb.posipad', '心跳里的 package 映射成 packageName')
  assertEqual(reportedApp.lastOutcome, 'BLOCKED_BY_VERIFIER', '最近一次安装结果')
  assertEqual(reportedApp.failures, 2, '连续失败次数')
  assertEqual(reportedApp.lastDetail?.length, 501, '平板上报的长文本被截断（500 字 + 省略号）')
  assert(!('extraHtml' in reportedApp), '心跳里的多余字段不进前端状态')
  assertEqual(reportedApp.upgradeWindow?.startMinutes, 1320, '升级时间段开始')
  assertEqual(reportedApp.upgradeWindow?.endMinutes, 60, '升级时间段结束')
  assert(!('note' in (reportedApp.upgradeWindow ?? {})), '升级时间段里的多余字段不进前端状态')
  assertEqual(reportedApp.waitingForUpgradeWindow, true, '正在等升级时间段')
  const [legacyApp, brokenWindowApp] = devices[2].lastHeartbeat?.apps ?? []
  assertEqual(legacyApp?.upgradeWindow, null, '旧版管家不上报升级时间段时为 null')
  assertEqual(legacyApp?.waitingForUpgradeWindow, false, '旧版管家不上报时按没有在等')
  assertEqual(brokenWindowApp?.upgradeWindow, null, '越界的时间段按没有处理')
  assertEqual(brokenWindowApp?.waitingForUpgradeWindow, false, '只有布尔值 true 才算在等')
  assert(!('secret' in (first.lastHeartbeat ?? {})), '心跳顶层的多余字段不进前端状态')
  assertEqual(first.lastHeartbeat?.policyProblems.join('|'), 'unknown restriction', '策略问题只保留字符串')
  assertEqual(first.lastHeartbeat?.cashier?.deviceCode, 'POS_1042_0047', '对应收银机的设备号')
  assertEqual(first.lastHeartbeat?.cashier?.storeCode, '1042', '对应收银机的门店号')
  assertEqual(first.lastHeartbeat?.cashier?.reportedAtMs, 1796431000000, '收银机身份的上报时间')
  assert(!('note' in (first.lastHeartbeat?.cashier ?? {})), '收银机身份里的多余字段不进前端状态')
  assertEqual(devices[2].lastHeartbeat?.cashier, null, '门店号和设备号缺一就当没对上')
  assertEqual(first.lastHeartbeat?.lockReset?.tokenActive, true, '重置令牌是否生效')
  assert(!('token' in (first.lastHeartbeat?.lockReset ?? {})), '重置准备情况里的多余字段不进前端状态')
  assertEqual(first.canResetLockPassword, true, '主后台判断能否远程重置')
  assertEqual(first.latestLockResetCommand?.status, 'Failed', '最近一条重置指令的状态')
  assertEqual(first.latestLockResetCommand?.deliveredAtUtc, '2026-12-05T01:10:00Z', '平板取走指令的时间')
  assertEqual(first.latestLockResetCommand?.resultDetail?.length, 501, '失败原因限长')
  assertEqual(second.lastHeartbeat, null, '从未上报的平板没有心跳')
  assertEqual(second.lastHeartbeatAtUtc, null, '缺失字段归一成 null')
  assertEqual(second.isDeviceOwner, null, '缺失的布尔字段归一成 null 而不是 false')
  assertEqual(second.appliedPolicyVersion, null, '缺失的数字字段归一成 null')
  const kioskReport = first.lastHeartbeat?.kiosk
  assert(kioskReport, '心跳里的锁机一节')
  assertEqual(kioskReport.state, 'LOCKED', '锁机状态原文')
  assertEqual(kioskReport.packages.join(','), 'com.hbweb.deviceagent,com.android.chrome', '放行名单只保留字符串')
  assertEqual(kioskReport.screenLockSet, null, '不是布尔的布尔字段归一成 null')
  assertEqual(kioskReport.rustdeskAccessibilityOn, false, 'RustDesk 无障碍是否开着')
  assertEqual(kioskReport.lastChangeAtMs, 1796430000000, '最近一次变化的时间')
  assertEqual(kioskReport.lastChangeReason, 'POLICY', '最近一次变化的原因')
  assertEqual(kioskReport.detail?.length, 501, '锁机原因原文限长')
  assert(!('unlockSecret' in kioskReport), '锁机一节里的多余字段不进前端状态')
  assertEqual(devices[2].lastHeartbeat?.kiosk, null, '锁机一节不是对象就当没有')
  assertEqual(first.kioskState, 'LOCKED', '主后台判定的锁机状态')
  assertEqual(first.kioskNeedsAttention, true, '主后台判定的锁机需处理')
  assertEqual(first.kioskAttentionReason, 'RUSTDESK_ACCESSIBILITY_OFF', '需处理的原因')
  assertEqual(second.kioskState, null, '认不出的锁机状态当没有')
  assertEqual(second.kioskNeedsAttention, false, '只有布尔 true 才算需处理')
  assertEqual(second.kioskAttentionReason, null, '认不出的需处理原因当没有')
  // 本机锁机设置
  assertEqual(first.kioskOverride, 'lock', '本机设置：强制锁机')
  assertEqual(first.kioskOverrideNote, '单独锁这台测试机', '最近一次设置的备注')
  assertEqual(first.kioskOverrideChangedAtUtc, '2026-12-06T09:00:00Z', '最近一次设置的时间')
  assertEqual(first.kioskOverrideChangedBy, 'admin', '最近一次设置的人')
  assertEqual(first.kioskEffectiveLocked, true, '总部要求锁')
  assertEqual(first.kioskEffectiveSource, 'device', '来源：本机强制')
  assertEqual(second.kioskOverride, 'follow', '认不出的本机设置按跟随策略')
  assertEqual(second.kioskEffectiveLocked, false, '只有布尔 true 才算要求锁')
  assertEqual(second.kioskEffectiveSource, 'policyOff', '认不出的来源按 policyOff（与不锁一致）')
  assertEqual(devices[2].kioskOverride, 'follow', '旧版主后台不返回时按跟随策略')
  assertEqual(devices[2].kioskOverrideNote, null, '旧版主后台不返回时没有备注')
  assertEqual(devices[2].kioskOverrideChangedAtUtc, null, '旧版主后台不返回时没有修改时间')
  assertEqual(devices[2].kioskEffectiveLocked, false, '旧版主后台不返回时按不锁')
  assertEqual(devices[2].kioskEffectiveSource, 'policyOff', '旧版主后台不返回时来源按 policyOff')
  // 查找设备
  assertEqual(first.findDeviceInScope, true, '查找设备覆盖这台')
  assertEqual(first.findDeviceReporting, true, '管家已开始上报')
  assertEqual(first.canFindDevice, true, '主后台判断能下查找指令')
  assertEqual(first.latestFindCommand?.type, 'ring', '最近一条查找指令的类型')
  assertEqual(first.latestFindCommand?.status, 'Cancelled', '被停止响铃取消的响铃指令')
  assertEqual(first.latestLockResetCommand?.type, 'reset_lock_password', '重置指令也带类型')
  assertEqual(second.findDeviceInScope, false, '旧版主后台不返回时按不在范围')
  assertEqual(second.findDeviceReporting, false, '旧版主后台不返回时按没上报')
  assertEqual(second.canFindDevice, false, '旧版主后台不返回时按不能下指令')
  assertEqual(second.latestFindCommand, null, '没下过查找指令')
  const soundReport = first.lastHeartbeat?.sound
  assert(soundReport, '心跳里的声音一节')
  assertEqual(soundReport.dnd, 'NONE', '勿扰档位原文')
  assertEqual(soundReport.ringing, null, '不是布尔的「正在响」归一成 null')
  assertEqual(soundReport.lastRing?.endedBy, 'LOCAL_STOP', '最近一次响铃怎么结束的')
  assertEqual(soundReport.lastRing?.endedAtMs, 1796432060000, '最近一次响铃结束时间')
  assert(!('volume' in soundReport) && !('note' in (soundReport.lastRing ?? {})), '声音一节里的多余字段不进前端状态')
  assertEqual(soundReport.media?.volume, 0, '媒体音量 0 不能被当成没有')
  assertEqual(soundReport.media?.maxVolume, 15, '媒体音量最大档')
  assertEqual(soundReport.media?.muted, null, '不是布尔的静音归一成 null')
  assertEqual(soundReport.media?.masterMuted, true, '整机静音')
  assertEqual(soundReport.media?.outputs?.length, 2, '出声位置只收文本')
  assertEqual(soundReport.media?.outputs?.[0], 'SPEAKER', '出声位置原文')
  assert((soundReport.media?.outputs?.[1].length ?? 0) <= 101, '过长的出声位置截短')
  assert(!('device' in (soundReport.media ?? {})), '媒体音量里的多余字段不进前端状态')
  assertEqual(first.lastHeartbeat?.wakeChannel?.state, 'CONNECTED', '唤醒通道状态')
  assertEqual(first.lastHeartbeat?.wakeChannel?.lastOkAtMs, 1796432100000, '唤醒通道最近一次连通')
  assert(!('url' in (first.lastHeartbeat?.wakeChannel ?? {})), '唤醒通道里的多余字段不进前端状态')
  assert(!('location' in (first.lastHeartbeat ?? {})), '心跳里的位置不进设备状态（只能走要权限的位置接口）')
  assertEqual(devices[2].lastHeartbeat?.sound, null, '查找设备关着、旧版管家：没有声音一节')
  // 电池
  const batteryReport = first.lastHeartbeat?.battery
  assert(batteryReport?.current, '心跳里的电池当前状态')
  assertEqual(batteryReport.current.level, 87, '电量')
  assertEqual(batteryReport.current.plugged, 1, '插电位掩码原值')
  assertEqual(batteryReport.current.temperatureDeciC, 345, '温度（0.1 ℃）')
  assertEqual(batteryReport.current.currentNowUa, -1250000, '电流保留符号')
  assertEqual(batteryReport.current.technology, 'Li-ion', '电池技术')
  assertEqual(batteryReport.current.thermalStatus, null, '不是数字的温控级别归一成 null')
  assertEqual(batteryReport.current.stateOfHealthPercent, null, '越界的健康百分比当没有')
  assert(!('extraHtml' in batteryReport.current), '电池当前状态里的多余字段不进前端状态')
  assert(!('samples' in batteryReport), '心跳里残留的样本不进前端状态')
  assertEqual(
    JSON.stringify(batteryReport.unavailable),
    JSON.stringify({ capacityLevel: 'NOT_REPORTED', skinTemperatureC: 'PERMISSION_DENIED' }),
    '读不到的原因只认能力类字段与四种原因',
  )
  assertEqual(devices[2].lastHeartbeat?.battery, null, '旧版管家没有电池一节')
  assertEqual(first.batteryReporting, true, '主后台判断已上报电池')
  assertEqual(second.batteryReporting, false, '旧版主后台不返回时按没上报')
  assertEqual(second.batteryAlerts.length, 0, '旧版主后台不返回时没有告警')
  assertEqual(first.batteryAlerts.map((alert) => alert.id).join(','), '12,13', '没有编号或类型的告警丢掉')
  assertEqual(first.batteryAlerts[0].alertType, 'PLUGGED_DRAIN', '告警类型')
  assertEqual(first.batteryAlerts[0].severity, 1, '关注级')
  assertEqual(first.batteryAlerts[0].closedAtUtc, null, '未结案')
  assert(!('secret' in first.batteryAlerts[0]), '告警里的多余字段不进前端状态')
  assertEqual(first.batteryAlerts[1].alertType, 'SWOLLEN', '认不出的类型照收，按原文显示')
  assertEqual(first.batteryAlerts[1].severity, 2, '比 2 大的级别按告警')
  assertEqual(first.batteryAlerts[1].detail?.length, 501, '证据说明限长')
  assertEqual(devices[2].lastHeartbeat?.wakeChannel, null, '查找设备关着、旧版管家：没有唤醒通道一节')
  // 估算健康度（第 2 期）
  const healthEstimate = first.batteryHealth
  assert(healthEstimate, '有估算结果')
  assertEqual(healthEstimate.estimatedCapacityMah, 9650, '估算满电容量')
  assertEqual(healthEstimate.nominalCapacityMah, 10200, '标称容量')
  assertEqual(healthEstimate.healthPercent, 95, '估算健康度')
  assertEqual(healthEstimate.statDate, '2026-12-05', '来自哪天的每日汇总')
  assert(!('secret' in healthEstimate), '估算健康度里的多余字段不进前端状态')
  assertEqual(second.batteryHealth, null, '估算满电不是正数：整项当没有')
  assertEqual(devices[2].batteryHealth?.estimatedCapacityMah, 9650.4, '没有标称容量时照样有估算满电')
  assertEqual(devices[2].batteryHealth?.healthPercent, null, '没有标称容量时健康度为 null')
  assertEqual(devices[2].batteryHealth?.statDate, null, '日期格式不对当没有')

  // ---------- 读策略 ----------
  const policy = await getDeviceAgentPolicy()
  assertEqual(policy.policyVersion, 3, '策略版本')
  assertEqual(policy.document.cashier.pilotStoreCodes.join(','), '1042', '试点门店只保留字符串')
  assertEqual(policy.document.cashier.upgradeWindow.enabled, true, '收银升级时间段开关')
  assertEqual(policy.document.cashier.upgradeWindow.startMinutes, 1320, '收银升级时间段开始')
  assertEqual(policy.document.cashier.upgradeWindow.endMinutes, 60, '收银升级时间段结束')
  assertEqual(policy.document.systemUpdate.type, 'windowed', '系统更新类型')
  assertEqual(policy.document.systemUpdate.startMinutes, 1320, '时间窗开始')
  assertEqual(
    policy.document.restrictions.join(','),
    'no_factory_reset,no_control_apps,no_config_screen_timeout',
    '不认识的限制项被丢弃（禁调试不在可选名单里）',
  )
  const kioskPolicy = policy.document.kiosk
  assertEqual(kioskPolicy.enabled, true, '锁机总开关')
  assertEqual(kioskPolicy.storeCodes.join(','), '1042', '锁机门店只保留字符串')
  assertEqual(kioskPolicy.settingsAccess, 'full', '认不出的系统设置放行方式按完整放行显示（保存时服务端会拒收 shortcuts）')
  assertEqual(kioskPolicy.systemUi.join(','), 'systemInfo,home,powerMenu', '系统界面按固定顺序，不认识的丢掉')
  assertEqual(kioskPolicy.autoLaunchCashier, false, '明确写 false 才关自动回收银')
  assertEqual(kioskPolicy.blockDebugging, false, '禁调试不是布尔 true 时按默认不禁')
  assertEqual(kioskPolicy.enrollGraceMinutes, 30, '宽限分钟数')
  assertEqual(kioskPolicy.browser.enabled, false, '浏览器开关')
  assertEqual(kioskPolicy.browser.startUrl, 'https://hotbargain.vip', '起始网址')
  assertEqual(kioskPolicy.browser.allowedUrls.join(','), 'hotbargain.vip', '网站名单只保留字符串')
  assertEqual(kioskPolicy.extraPackages.join(','), 'com.android.systemui,com.lenovo.extra', '额外放行')
  assertEqual(kioskPolicy.maintenancePackages.join(','), 'com.android.vending', '维护名单只保留字符串')
  assertEqual(policy.document.agent.enabled, true, '管家自升级开关')
  assertEqual(policy.document.agent.allStores, false, '管家自升级是否全部门店')
  assertEqual(policy.document.agent.storeCodes.join(','), '1042', '管家升级范围只保留字符串')
  assertEqual(policy.document.screen.keyguardDisabled, true, '关锁屏开关')
  assertEqual(policy.document.screen.stayOnWhilePluggedIn, false, '插电常亮不是布尔 true 时按不管')
  assertEqual(policy.document.findDevice.enabled, true, '查找设备开关')
  assertEqual(policy.document.findDevice.allStores, false, '查找设备是否全部门店')
  assertEqual(policy.document.findDevice.storeCodes.join(','), '1042', '查找设备门店只保留字符串')
  assertEqual(policy.document.battery.sampleIntervalMinutes, 10, '电池采样间隔')
  assertEqual(policy.document.battery.notify.enabled, false, '电池提醒开关明确关掉时读出来是关（不被默认开盖掉）')
  assert(!('channel' in policy.document.battery.notify), '提醒开关里的多余字段不进前端状态')
  const readThresholds = policy.document.battery.thresholds
  assertEqual(readThresholds.overheatC, 55, '读到的阈值原样显示')
  assertEqual(readThresholds.hotDayMinutes, 60, '不是整数的阈值用默认值')
  assertEqual(readThresholds.cycleCountWatch, 800, '字符串阈值用默认值')
  assertEqual(readThresholds.cycleCountAlert, 200_000, '越界的整数原样显示，交给保存前校验')
  assertEqual(readThresholds.lowBatteryAlertLevel, 10, '缺项的阈值用默认值')
  assertEqual(Object.keys(readThresholds).length, 15, '阈值只有 15 项，多余的键丢掉')
  assertEqual(policy.availableAgentVersionCode, 4, '服务器上的管家安装包版本号')
  assertEqual(
    policy.availableCashierBuilds.map((build) => build.versionCode).join(','),
    '22,21',
    '可选的收银正式包：版本号不是正整数的、不是对象的都丢掉',
  )
  assertEqual(policy.availableCashierBuilds[0].appVersion, '1.0.2', '包的版本名')
  assertEqual(policy.availableCashierBuilds[1].appVersion, null, '空版本名当没有')
  assert(!('artifactUrl' in policy.availableCashierBuilds[0]), '可选包里的多余字段不进前端状态')
  assertEqual(policy.problems.length, 1, '下发问题')
  assertEqual(policy.updatedBy, 'admin', '更新人')

  // ---------- 保存策略 ----------
  const saved = await saveDeviceAgentPolicy(3, policy.document)
  assertEqual(saved.policyVersion, 4, '保存后返回新版本')
  assertEqual(saved.document.agent.enabled, false, '旧版主后台不带管家自升级时按不启用')
  assertEqual(saved.document.agent.storeCodes.length, 0, '旧版主后台不带管家自升级时范围为空')
  assertEqual(saved.availableAgentVersionCode, null, '旧版主后台不带管家安装包版本号时为 null')
  assertEqual(saved.document.cashier.upgradeWindow.enabled, false, '旧版主后台不带升级时间段时按不限制')
  assertEqual(saved.document.cashier.upgradeWindow.startMinutes, null, '旧版主后台不带升级时间段时没有起止时间')
  assert(
    saved.document.screen.keyguardDisabled === false && saved.document.screen.stayOnWhilePluggedIn === false,
    '旧版主后台不带屏幕这一项时两项都按不管',
  )
  // 旧版主后台不带锁机这一节：按默认值（不启用、推荐配置）显示。
  assertEqual(saved.document.kiosk.enabled, false, '旧版主后台不带锁机时按不启用')
  assertEqual(saved.document.findDevice.enabled, false, '旧策略正文没有查找设备这一节时按关处理')
  assertEqual(saved.document.battery.sampleIntervalMinutes, 5, '旧策略正文没有电池这一节时按 5 分钟')
  assertEqual(saved.document.battery.notify.enabled, true, '旧策略正文没有电池这一节时提醒按开（默认开）')
  assertEqual(
    JSON.stringify(saved.document.battery.thresholds),
    JSON.stringify(createDefaultDeviceAgentBatteryThresholds()),
    '旧策略正文没有电池这一节时阈值按默认值',
  )
  assertEqual(saved.document.findDevice.storeCodes.length, 0, '旧策略正文没有查找设备这一节时范围为空')
  assertEqual(saved.document.kiosk.settingsAccess, 'full', '默认完整放行系统设置')
  assertEqual(saved.document.kiosk.systemUi.join(','), 'systemInfo,home,overview,powerMenu', '默认保留状态栏信息、主屏键、最近任务、关机菜单')
  assertEqual(saved.document.kiosk.blockDebugging, false, '默认不禁调试')
  assertEqual(saved.document.kiosk.enrollGraceMinutes, 120, '默认宽限 120 分钟')
  assertEqual(saved.document.kiosk.browser.packageName, 'com.android.chrome', '默认浏览器是 Chrome')
  assertEqual(saved.document.kiosk.extraPackages.join(','), 'com.android.systemui', '默认额外放行系统界面（USB 授权框要用）')
  const putCall = calls.find((call) => call.init?.method === 'PUT')
  assert(putCall, '应发出 PUT')
  assert(putCall.url.endsWith('/api/device-agent/admin/policy'), 'PUT 地址')
  const putBody = readBody(putCall)
  assertEqual(putBody.expectedPolicyVersion, 3, '带上读到的版本号做乐观锁')
  assertEqual(
    ((putBody.document as Record<string, unknown>).cashier as Record<string, unknown>).targetVersionCode,
    21,
    '策略正文原样提交',
  )
  assertEqual(
    ((putBody.document as Record<string, unknown>).agent as Record<string, unknown>).enabled,
    true,
    '管家自升级随策略正文提交',
  )
  assertEqual(
    (((putBody.document as Record<string, unknown>).cashier as Record<string, unknown>)
      .upgradeWindow as Record<string, unknown>).startMinutes,
    1320,
    '收银升级时间段随策略正文提交',
  )
  assertEqual(
    ((putBody.document as Record<string, unknown>).screen as Record<string, unknown>).keyguardDisabled,
    true,
    '关锁屏随策略正文提交',
  )
  assertEqual(
    ((putBody.document as Record<string, unknown>).kiosk as Record<string, unknown>).enabled,
    true,
    '锁机随策略正文提交',
  )
  assertEqual(
    ((putBody.document as Record<string, unknown>).findDevice as Record<string, unknown>).enabled,
    true,
    '查找设备随策略正文提交',
  )
  assertEqual(
    ((putBody.document as Record<string, unknown>).battery as Record<string, unknown>).sampleIntervalMinutes,
    10,
    '电池采样间隔随策略正文提交',
  )
  const putBattery = (putBody.document as Record<string, unknown>).battery as Record<string, Record<string, unknown>>
  assertEqual(putBattery.notify.enabled, false, '关掉的电池提醒开关随策略正文照实提交')
  assertEqual(putBattery.thresholds.overheatC, 55, '判定阈值随策略正文提交')
  assertEqual(Object.keys(putBattery.thresholds).length, 15, '判定阈值整段提交')

  // 版本冲突：HTTP 409 要以 RequestError 抛出并带上状态码与错误码，页面靠它决定「只重读、不重放」。
  policyPutResponse = () => json({
    success: false,
    message: '策略已被其他人更新',
    errorCode: 'DEVICE_AGENT_POLICY_VERSION_CONFLICT',
  }, 409)
  let conflictError: unknown
  try {
    await saveDeviceAgentPolicy(3, policy.document)
  } catch (error) {
    conflictError = error
  }
  assert(conflictError instanceof RequestError, '409 抛 RequestError')
  assertEqual(conflictError.status, 409, '保留 HTTP 状态码')
  assertEqual(
    (conflictError.payload as Record<string, unknown>).errorCode,
    'DEVICE_AGENT_POLICY_VERSION_CONFLICT',
    '保留错误码',
  )

  // ---------- 生成开通码 ----------
  const created = await createDeviceAgentEnrollmentToken({ storeCode: '1042', validMinutes: 1440, note: '  前台 2 号  ' })
  assertEqual(created.token, 'ABCDE-FGHJK-LMNPQ-RSTUV', '开通码明文')
  assertEqual(created.expiresAtUtc, '2026-12-06T01:00:00Z', '失效时间')
  assertEqual(created.provisioningQrPayload, PROVISIONING_QR_PAYLOAD, '二维码内容原样透传，不解析不改写')
  const tokenCall = calls.find((call) => call.url.endsWith('/enrollment-tokens'))
  assert(tokenCall, '应发出生成开通码请求')
  assertEqual(tokenCall.init?.method, 'POST', '生成开通码用 POST')
  const tokenBody = readBody(tokenCall)
  assertEqual(tokenBody.storeCode, '1042', '门店号')
  assertEqual(tokenBody.validMinutes, 1440, '有效分钟数')
  assertEqual(tokenBody.note, '前台 2 号', '备注去空白')

  calls.length = 0
  const withoutQr = await createDeviceAgentEnrollmentToken({ storeCode: '1042', validMinutes: 60, note: '   ' })
  assert(!('note' in readBody(calls[0])), '空备注不提交')
  assertEqual(withoutQr.provisioningQrPayload, null, '服务器没放管家安装包时没有二维码内容')

  // ---------- 吊销 ----------
  calls.length = 0
  const revoked = await revokeDeviceAgentDevice('dev/1')
  assertEqual(revoked.revokedBy, 'admin', '吊销后返回更新后的这一行')
  assert(calls[0].url.endsWith('/api/device-agent/admin/devices/dev%2F1/revoke'), '设备编号要做路径转义')
  assertEqual(calls[0].init?.method, 'POST', '吊销用 POST')

  // ---------- 重置锁屏密码 ----------
  calls.length = 0
  const afterReset = await resetDeviceAgentLockPassword('dev/1')
  assert(
    calls[0].url.endsWith('/api/device-agent/admin/devices/dev%2F1/reset-lock-password'),
    '重置锁屏密码：设备编号要做路径转义',
  )
  assertEqual(calls[0].init?.method, 'POST', '重置锁屏密码用 POST')
  assertEqual(afterReset.latestLockResetCommand?.commandId, 13, '返回带着刚下达的这条指令')
  assertEqual(afterReset.latestLockResetCommand?.status, 'Unknown', '认不出的状态按结果不明处理，不能当成已完成')

  // ---------- 改门店 ----------
  calls.length = 0
  const moved = await changeDeviceAgentDeviceStore('dev/1', '1017')
  assertEqual(moved.storeCode, '1017', '改门店后返回更新后的这一行')
  assertEqual(moved.deviceId, 'dev/1', '改门店不换设备编号')
  assert(calls[0].url.endsWith('/api/device-agent/admin/devices/dev%2F1/store'), '设备编号要做路径转义')
  assertEqual(calls[0].init?.method, 'POST', '改门店用 POST')
  assertEqual(readBody(calls[0]).storeCode, '1017', '正文带新门店号')

  // ---------- 锁机应答码 ----------
  calls.length = 0
  const unlockCode = await createDeviceAgentKioskUnlockCode('dev/1', 'ABCD2345', 'suspend')
  assertEqual(unlockCode, '37580618', '返回应答码')
  assert(calls[0].url.endsWith('/api/device-agent/admin/devices/dev%2F1/kiosk-unlock-code'), '应答码：设备编号要做路径转义')
  assertEqual(calls[0].init?.method, 'POST', '生成应答码用 POST')
  assertEqual(readBody(calls[0]).challenge, 'ABCD2345', '正文带口令')
  assertEqual(readBody(calls[0]).action, 'suspend', '正文带动作')
  let badCodeError: unknown
  try {
    await createDeviceAgentKioskUnlockCode('dev/1', 'BADCODE1', 'maintenance15')
  } catch (error) {
    badCodeError = error
  }
  assert(badCodeError instanceof Error, '服务端回的不是 8 位数字时当失败，不当应答码给人念')

  // ---------- 本机锁机设置 ----------
  calls.length = 0
  const overridden = await setDeviceAgentKioskOverride('dev/1', { mode: 'unlock', note: '  门店装修期间  ' })
  assert(calls[0].url.endsWith('/api/device-agent/admin/devices/dev%2F1/kiosk-override'), '本机锁机设置：设备编号要做路径转义')
  assertEqual(calls[0].init?.method, 'PUT', '改本机锁机设置用 PUT')
  assertEqual(readBody(calls[0]).mode, 'unlock', '正文带模式')
  assertEqual(readBody(calls[0]).note, '门店装修期间', '备注去首尾空格')
  assertEqual(overridden.kioskOverride, 'unlock', '返回改后的这一行')
  assertEqual(overridden.kioskEffectiveSource, 'device', '返回的这一行带着新的来源')
  calls.length = 0
  await setDeviceAgentKioskOverride('dev/1', { mode: 'follow', note: '   ' })
  assertEqual(readBody(calls[0]).note, null, '只有空白的备注提交 null')
  calls.length = 0
  const overrideHistory = await getDeviceAgentKioskOverrideHistory('dev/1')
  assert(
    calls[0].url.endsWith('/api/device-agent/admin/devices/dev%2F1/kiosk-override/history'),
    '修改记录：设备编号要做路径转义',
  )
  assertEqual(calls[0].init?.method ?? 'GET', 'GET', '修改记录用 GET')
  assertEqual(overrideHistory.slice(0, 2).map((item) => item.id).join(','), '7,6', '保持服务端的新在前顺序')
  assert(overrideHistory.length <= 50, '最多 50 条')
  assert(overrideHistory.every((item) => typeof item.id === 'number'), '没有编号的记录被丢弃')
  assertEqual(overrideHistory[0].toMode, 'lock', '改成的模式')
  assertEqual(overrideHistory[0].note, '测试机', '备注')
  assert(!('secret' in overrideHistory[0]), '修改记录里的多余字段不进前端状态')
  assertEqual(overrideHistory[1].fromMode, 'follow', '认不出的模式按跟随策略')
  assertEqual(overrideHistory[1].changedBy, null, '缺的操作人归一成 null')

  // ---------- 位置历史 ----------
  calls.length = 0
  const locations = await getDeviceAgentLocations('dev/1')
  assert(calls[0].url.endsWith('/api/device-agent/admin/devices/dev%2F1/locations?days=7'), '位置历史：设备编号转义，默认 7 天')
  assertEqual(calls[0].init?.method ?? 'GET', 'GET', '位置历史用 GET')
  assertEqual(locations.storeCode, '1042', '门店号')
  assertEqual(locations.lastHeartbeatAtUtc, '2026-12-05T01:50:00Z', '最近一次心跳')
  assertEqual(locations.items.map((item) => item.id).join(','), '3,2,1', '保持服务端的新在前顺序，丢掉没有编号的行')
  const [latestLocation, halfLocation, outOfRange] = locations.items
  assertEqual(latestLocation.latitude, -32.9283, '纬度')
  assertEqual(latestLocation.longitude, 151.7817, '经度')
  assertEqual(latestLocation.accuracyMeters, 35, '精度')
  assertEqual(latestLocation.reason, 'locate', '立即定位触发的记录')
  assertEqual(latestLocation.wifiBssid, 'aa:bb:cc:dd:ee:ff', 'BSSID')
  assertEqual(latestLocation.clientIp, '1.2.3.4', '公网 IP')
  assertEqual(latestLocation.charging, true, '在充电')
  assert(!('extraHtml' in latestLocation), '位置记录里的多余字段不进前端状态')
  assertEqual(halfLocation.latitude, null, '只有一半坐标时纬度当没有')
  assertEqual(halfLocation.longitude, null, '只有一半坐标时经度当没有')
  assertEqual(halfLocation.accuracyMeters, null, '没坐标时精度也不要')
  assertEqual(halfLocation.batteryPercent, null, '越界的电量当没有')
  assertEqual(halfLocation.isStale, false, '只有布尔 true 才算旧位置')
  assertEqual(halfLocation.wifiSsid?.length, 101, 'Wi-Fi 名称限长（100 字 + 省略号）')
  assertEqual(outOfRange.latitude, null, '纬度越界当没有坐标')
  assertEqual(outOfRange.errorCode, 'NO_FIX', '错误码原文')

  calls.length = 0
  await getDeviceAgentLocations('dev/1', 200)
  assert(calls[0].url.endsWith('/locations?days=90'), '天数上限 90')
  assertEqual(clampDeviceAgentLocationDays(0), 1, '天数下限 1')
  assertEqual(clampDeviceAgentLocationDays(Number.NaN), 7, '读不懂的天数回到 7')
  assertEqual(clampDeviceAgentLocationDays(29.6), 30, '天数取整')

  // ---------- 电池曲线 ----------
  calls.length = 0
  const battery = await getDeviceAgentBattery('dev/1')
  assert(calls[0].url.endsWith('/api/device-agent/admin/devices/dev%2F1/battery?days=1'), '电池曲线：设备编号转义，默认 1 天')
  assertEqual(calls[0].init?.method ?? 'GET', 'GET', '电池曲线用 GET')
  assertEqual(battery.days, 1, '天数')
  assertEqual(battery.storeCode, '1042', '门店号')
  assertEqual(battery.lastHeartbeatAtUtc, '2026-12-06T04:10:00Z', '最近一次心跳')
  assertEqual(
    battery.samples.map((sample) => sample.sampledAtUtc).join(','),
    '2026-12-06T03:55:00Z,2026-12-06T04:05:00Z',
    '样本按时间升序，时间读不懂或没有时间的丢掉',
  )
  assertEqual(battery.samples[0].level, null, '越界的电量当没有')
  assertEqual(battery.samples[0].temperatureDeciC, null, '不是数字的温度当没有')
  assertEqual(battery.samples[0].plugged, 0, '没插电')
  assert(!('seq' in battery.samples[1]), '样本里的多余字段不进前端状态')
  assertEqual(battery.daily.map((day) => day.statDate).join(','), '2026-12-03,2026-12-05', '每日汇总按日期升序，日期格式不对的丢掉')
  assertEqual(battery.daily[0].sampleCount, 0, '计数类缺失按 0')
  assertEqual(battery.daily[0].minutesAtOrAbove45C, 0, '≥ 45 ℃ 分钟数缺失按 0')
  assertEqual(battery.daily[0].maxTemperatureDeciC, null, '其余缺失为 null')
  assertEqual(battery.daily[1].maxTemperatureDeciC, 412, '最高温度')
  assertEqual(battery.daily[1].estimatedCapacityMah, 9650, '每日汇总的估算满电容量')
  assertEqual(battery.daily[0].estimatedCapacityMah, null, '旧版主后台不带估算满电容量时为 null')
  assertEqual(battery.alerts.map((alert) => alert.id).join(','), '12,9', '告警含已结案的')
  assertEqual(battery.alerts[1].closedAtUtc, '2026-11-20T05:00:00Z', '结案时间')

  calls.length = 0
  const monthly = await getDeviceAgentBattery('dev/1', 30)
  assert(calls[0].url.endsWith('/battery?days=30'), '30 天')
  assertEqual(monthly.days, 30, '服务端没回天数时按请求的天数')
  assertEqual(monthly.samples.length, 0, '30 天没有原始样本')

  calls.length = 0
  await getDeviceAgentBattery('dev/1', 14 as never)
  assert(calls[0].url.endsWith('/battery?days=1'), '只认 1 / 7 / 30，其它按 1')
  assertEqual(normalizeDeviceAgentBatteryDays(7), 7, '7 天')
  assertEqual(normalizeDeviceAgentBatteryDays('30'), 1, '字符串不认')
  assertEqual(isValidDeviceAgentBatterySampleInterval(0), true, '0 合法（只在同步时采）')
  assertEqual(isValidDeviceAgentBatterySampleInterval(60), true, '60 合法')
  assertEqual(isValidDeviceAgentBatterySampleInterval(61), false, '超过 60 不合法')
  assertEqual(isValidDeviceAgentBatterySampleInterval(1.5), false, '小数不合法')

  // ---------- 立即定位 / 响铃 / 停止响铃 ----------
  for (const [run, path, type] of [
    [locateDeviceAgentDevice, 'locate', 'locate'],
    [ringDeviceAgentDevice, 'ring', 'ring'],
    [stopRingDeviceAgentDevice, 'stop-ring', 'stop_ring'],
  ] as const) {
    calls.length = 0
    const updated = await run('dev/1')
    assert(calls[0].url.endsWith(`/api/device-agent/admin/devices/dev%2F1/${path}`), `${path}：设备编号要做路径转义`)
    assertEqual(calls[0].init?.method, 'POST', `${path} 用 POST`)
    assertEqual(updated.latestFindCommand?.commandId, 21, `${path} 返回带着刚下的这条指令`)
    assertEqual(updated.latestFindCommand?.type, type, `${path} 指令类型`)
    assertEqual(updated.latestFindCommand?.status, 'Pending', `${path} 刚下的指令在等平板`)
  }
} finally {
  globalThis.fetch = originalFetch
}

console.log('deviceAgentService.test: ok')
