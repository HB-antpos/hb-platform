import { Badge, Space, Tag, Tooltip, Typography } from 'antd'
import type { TFunction } from 'i18next'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { buildDeviceRegistrationLink } from '../../../services/deviceRegistrationService'
import type {
  DeviceAgentBatteryAlert,
  DeviceAgentBatteryAlertSeverity,
  DeviceAgentDevice,
  DeviceAgentHeartbeatApp,
  DeviceAgentKioskState,
  DeviceAgentLostCaseStatus,
} from '../../../types/deviceAgent'
import {
  getDeviceAgentBatteryAlertType,
  getDeviceAgentBatteryCellState,
  getDeviceAgentBatterySummary,
  getDeviceAgentPlugSources,
} from './batteryLogic'
import {
  formatDeviceAgentMinutes,
  getDeviceAgentAge,
  getDeviceAgentAppState,
  getDeviceAgentDeviceStatus,
  isDeviceAgentKioskAttention,
  isDeviceAgentKioskOverrideInactive,
  isDeviceAgentKioskPausedByLostMode,
  type DeviceAgentDeviceStatus,
} from './logic'
import { getDeviceAgentRegisterView, type DeviceAgentRegisterView } from './registerLogic'

export const EMPTY_VALUE = '--'

const STATUS_COLORS: Record<DeviceAgentDeviceStatus, string> = {
  revoked: 'default',
  neverReported: 'default',
  stale: 'orange',
  notOwner: 'red',
  attention: 'gold',
  healthy: 'green',
}

// 锁机状态的颜色：锁着、宽限期是计划内的；维护、等回主屏是过渡；解除、拦下、失败要人看。需处理时一律按红色显示。
const KIOSK_STATE_COLORS: Record<DeviceAgentKioskState, string> = {
  OFF: 'default',
  LOCKED: 'green',
  GRACE: 'cyan',
  PENDING_HOME: 'blue',
  MAINTENANCE: 'orange',
  SUSPENDED: 'volcano',
  SELF_RELEASED: 'volcano',
  BLOCKED: 'red',
  FAILED: 'red',
}

// 管家的安装结果枚举；平板上报了别的值（新版管家加了枚举、或内容异常）时统一显示「其他结果」，不把原文当文案键用。
const KNOWN_OUTCOMES = new Set([
  'SUCCESS',
  'IN_FLIGHT',
  'DOWNLOAD_FAILED',
  'ARTIFACT_REJECTED',
  'BLOCKED_BY_VERIFIER',
  'TIMED_OUT',
  'NEEDS_USER_ACTION',
  'INSTALL_FAILED',
  'UNINSTALL_FAILED',
])

export function formatDeviceAgentDateTime(value?: string | number | null) {
  if (value === null || value === undefined || value === '' || value === 0) {
    return EMPTY_VALUE
  }
  const timestamp = typeof value === 'number' ? value : Date.parse(value)
  return Number.isNaN(timestamp) ? EMPTY_VALUE : new Date(timestamp).toLocaleString()
}

export function formatDeviceAgentOutcome(outcome: string | null, t: TFunction) {
  if (!outcome) {
    return EMPTY_VALUE
  }
  return t(`deviceAgent.outcome.${KNOWN_OUTCOMES.has(outcome) ? outcome : 'unknown'}`)
}

export function formatDeviceAgentModel(device: DeviceAgentDevice) {
  return [device.manufacturer, device.model].filter(Boolean).join(' ') || EMPTY_VALUE
}

/** 主行 + 灰色小字副行，表格里「名称 / 编号」这类两层信息共用。 */
export function TwoLine({ primary, secondary }: { primary: string; secondary?: string | null }) {
  return (
    <div style={{ minWidth: 0 }}>
      <Typography.Text ellipsis={{ tooltip: primary }} style={{ display: 'block' }}>{primary}</Typography.Text>
      {secondary ? (
        <Typography.Text type="secondary" ellipsis={{ tooltip: secondary }} style={{ display: 'block', fontSize: 12 }}>
          {secondary}
        </Typography.Text>
      ) : null}
    </div>
  )
}

function DeviceAgentStatusTag({ status, t }: { status: DeviceAgentDeviceStatus; t: TFunction }) {
  return (
    <Tooltip title={t(`deviceAgent.statusHint.${status}`)}>
      <Tag color={STATUS_COLORS[status]} style={{ marginInlineEnd: 0 }}>{t(`deviceAgent.status.${status}`)}</Tag>
    </Tooltip>
  )
}

/** 丢失案件状态标签的颜色：丢失中用实心红，在一排浅色标签里一眼能看到；等平板确认解除橙色；已结案灰色。 */
const LOST_STATUS_COLORS: Record<DeviceAgentLostCaseStatus, string> = {
  OPEN: 'red-inverse',
  RELEASING: 'orange',
  CLOSED: 'default',
}

/** 「丢失中 / 等平板确认解除 / 已结案」标签：列表、详情抽屉、丢失案件共用。 */
export function DeviceAgentLostTag({ status, t }: { status: DeviceAgentLostCaseStatus; t: TFunction }) {
  return (
    <Tooltip title={t(`deviceAgent.lost.statusHint.${status}`)}>
      <Tag color={LOST_STATUS_COLORS[status]} style={{ marginInlineEnd: 0 }}>{t(`deviceAgent.lost.status.${status}`)}</Tag>
    </Tooltip>
  )
}

/** 一台平板的状态标签：丢失的先标丢失；这时「正常」只会让人误会，不显示，别的异常照样显示。 */
export function DeviceAgentStatusTags({ device, t }: { device: DeviceAgentDevice; t: TFunction }) {
  const status = getDeviceAgentDeviceStatus(device)
  if (!device.lostCase) {
    return <DeviceAgentStatusTag status={status} t={t} />
  }
  return (
    <Space size={4} wrap>
      <DeviceAgentLostTag status={device.lostCase.status} t={t} />
      {status === 'healthy' ? null : <DeviceAgentStatusTag status={status} t={t} />}
    </Space>
  )
}

/**
 * 锁机状态标签（列表的「锁机」列、详情抽屉共用）。状态与「需处理」由主后台按白名单判定；
 * 提示里先写状态的含义，需处理时再写原因。没上报过锁机状态（旧版管家）显示 --。
 */
export function DeviceAgentKioskTag({ device, t }: { device: DeviceAgentDevice; t: TFunction }) {
  const state = device.kioskState
  if (!state) {
    return <Typography.Text type="secondary">{EMPTY_VALUE}</Typography.Text>
  }
  // 丢失模式中没锁机是计划内的：用灰色标签说清楚，不显示红色的「锁不上」。
  if (isDeviceAgentKioskPausedByLostMode(device)) {
    return (
      <Tooltip title={t('deviceAgent.kiosk.lostPausedHint')}>
        <Tag style={{ marginInlineEnd: 0 }}>{t('deviceAgent.kiosk.lostPaused')}</Tag>
      </Tooltip>
    )
  }
  const needsAttention = isDeviceAgentKioskAttention(device)
  const reason = needsAttention && device.kioskAttentionReason
    ? t(`deviceAgent.kiosk.attention.${device.kioskAttentionReason}`)
    : null
  return (
    <Tooltip title={[t(`deviceAgent.kiosk.stateHint.${state}`), reason].filter(Boolean).join(' ')}>
      <Tag color={needsAttention ? 'red' : KIOSK_STATE_COLORS[state]} style={{ marginInlineEnd: 0 }}>
        {t(`deviceAgent.kiosk.state.${state}`)}
      </Tag>
    </Tooltip>
  )
}

/**
 * 本机锁机设置的小标签（列表「锁机」列、详情共用）：跟随策略时不显示；单独设成强制锁机 / 强制不锁的才标出来。
 * 策略里锁机总开关关着时本机设置不起作用，标签改成灰色，提示里说明。
 */
export function DeviceAgentKioskOverrideTag({ device, t }: { device: DeviceAgentDevice; t: TFunction }) {
  if (device.kioskOverride === 'follow') {
    return null
  }
  const inactive = isDeviceAgentKioskOverrideInactive(device)
  const hint = [
    t(`deviceAgent.kioskOverride.tagHint.${device.kioskOverride}`),
    inactive ? t('deviceAgent.kioskOverride.tagInactiveHint') : null,
  ].filter(Boolean).join(' ')
  return (
    <Tooltip title={hint}>
      <Tag color={inactive ? 'default' : 'purple'} style={{ marginInlineEnd: 0 }}>
        {t(`deviceAgent.kioskOverride.tag.${device.kioskOverride}`)}
      </Tag>
    </Tooltip>
  )
}

/** 列表「锁机」列：平板上报的锁机状态，下面再标出单独设置过的平板。 */
export function DeviceAgentKioskCell({ device, t }: { device: DeviceAgentDevice; t: TFunction }) {
  if (device.kioskOverride === 'follow') {
    return <DeviceAgentKioskTag device={device} t={t} />
  }
  return (
    <Space direction="vertical" size={4}>
      <DeviceAgentKioskTag device={device} t={t} />
      <DeviceAgentKioskOverrideTag device={device} t={t} />
    </Space>
  )
}

function formatDeviceAgentAge(value: string | null | undefined, t: TFunction) {
  const age = getDeviceAgentAge(value)
  if (!age) {
    return t('deviceAgent.age.never')
  }
  return age.unit === 'justNow' ? t('deviceAgent.age.justNow') : t(`deviceAgent.age.${age.unit}`, { count: age.count })
}

function formatRegisterText(device: DeviceAgentDevice, view: DeviceAgentRegisterView, kind: 'summary' | 'detail', t: TFunction) {
  const register = device.cashierRegister
  return t(`deviceAgent.register.${kind}.${view.textKey}`, {
    age: formatDeviceAgentAge(register?.lastSeenAtUtc, t),
    registerStore: register?.storeCode || EMPTY_VALUE,
    deviceStore: device.storeCode || EMPTY_VALUE,
    installed: register?.installedAppVersionCode ?? EMPTY_VALUE,
    minimum: register?.minimumAppVersionCode ?? EMPTY_VALUE,
  })
}

/** 收银端 ID：能点的打开「设备管理」并按它筛好；还没报上来、或已吊销的是灰字。 */
function DeviceAgentRegisterCode({ view, t }: { view: DeviceAgentRegisterView; t: TFunction }) {
  if (!view.deviceCode) {
    return <Typography.Text type="secondary">{t('deviceAgent.register.notReported')}</Typography.Text>
  }
  if (!view.linkable) {
    return (
      <Typography.Text type={view.textKey === 'REVOKED' ? 'secondary' : undefined} style={{ overflowWrap: 'anywhere' }}>
        {view.deviceCode}
      </Typography.Text>
    )
  }
  return (
    <Link
      to={buildDeviceRegistrationLink(view.deviceCode)}
      title={t('deviceAgent.register.openHint')}
      style={{ overflowWrap: 'anywhere' }}
    >
      {view.deviceCode}
    </Link>
  )
}

/** 列表「收银端」列：第一行 ID，第二行登记状态，没报上来时说明原因。整句解释放在悬停提示里。 */
export function DeviceAgentRegisterCell({ device, t }: { device: DeviceAgentDevice; t: TFunction }) {
  const view = device.cashierRegister ? getDeviceAgentRegisterView(device.cashierRegister) : null
  // 旧版主后台没有这一项；吊销前就没报过 ID 的也没什么可说。
  if (!view || (view.textKey === 'REVOKED' && !view.deviceCode)) {
    return <Typography.Text type="secondary">{EMPTY_VALUE}</Typography.Text>
  }
  return (
    <div style={{ minWidth: 0 }}>
      <DeviceAgentRegisterCode view={view} t={t} />
      <Tooltip title={formatRegisterText(device, view, 'detail', t)}>
        <Typography.Text
          type={view.tone === 'warning' ? 'warning' : 'secondary'}
          style={{ display: 'block', fontSize: 12 }}
        >
          {view.tone === 'online' ? <Badge status="success" style={{ marginInlineEnd: 6 }} /> : null}
          {formatRegisterText(device, view, 'summary', t)}
        </Typography.Text>
      </Tooltip>
    </div>
  )
}

/** 详情里的「收银端 ID」：ID、整句状态（哪里不对、去哪里改），以及收银 App 什么时候报的。 */
export function DeviceAgentRegisterDetail({ device, t }: { device: DeviceAgentDevice; t: TFunction }) {
  const view = device.cashierRegister ? getDeviceAgentRegisterView(device.cashierRegister) : null
  if (!view || (view.textKey === 'REVOKED' && !view.deviceCode)) {
    return <Typography.Text type="secondary">{EMPTY_VALUE}</Typography.Text>
  }
  return (
    <Space direction="vertical" size={2}>
      {view.deviceCode ? <DeviceAgentRegisterCode view={view} t={t} /> : null}
      <Typography.Text type={view.tone === 'warning' ? 'warning' : view.deviceCode ? undefined : 'secondary'}>
        {view.tone === 'online' ? <Badge status="success" style={{ marginInlineEnd: 6 }} /> : null}
        {formatRegisterText(device, view, 'detail', t)}
      </Typography.Text>
      {device.cashierRegister?.reportedAtUtc ? (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t('deviceAgent.register.reportedAt', { time: formatDeviceAgentDateTime(device.cashierRegister.reportedAtUtc) })}
        </Typography.Text>
      ) : null}
    </Space>
  )
}

export function DeviceAgentAge({ value, t }: { value?: string | null; t: TFunction }) {
  if (!getDeviceAgentAge(value)) {
    return <Typography.Text type="secondary">{t('deviceAgent.age.never')}</Typography.Text>
  }
  return (
    <Tooltip title={formatDeviceAgentDateTime(value)}>
      <span>{formatDeviceAgentAge(value, t)}</span>
    </Tooltip>
  )
}

/** 升级时间段显示成「22:00–01:00」；没有时间段返回 null。 */
export function formatDeviceAgentUpgradeWindow(app: DeviceAgentHeartbeatApp) {
  return app.upgradeWindow
    ? `${formatDeviceAgentMinutes(app.upgradeWindow.startMinutes)}–${formatDeviceAgentMinutes(app.upgradeWindow.endMinutes)}`
    : null
}

/**
 * 列表里一个受管应用的单元格：已到位只显示版本号；没到位显示「已装 → 目标」并标出是在等、在等升级时间段，还是失败了。
 * 失败原因（平板上报的原文）只放在提示里当纯文本展示。
 */
export function DeviceAgentAppCell({ app, t }: { app: DeviceAgentHeartbeatApp | null; t: TFunction }) {
  if (!app) {
    return <Typography.Text type="secondary">{EMPTY_VALUE}</Typography.Text>
  }
  const state = getDeviceAgentAppState(app)
  const installed = app.installedVersionCode === null ? t('deviceAgent.app.notInstalled') : String(app.installedVersionCode)
  if (state === 'unmanaged') {
    return (
      <Space size={6} wrap>
        <span>{installed}</span>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>{t('deviceAgent.app.unmanaged')}</Typography.Text>
      </Space>
    )
  }
  if (state === 'upToDate') {
    return <span>{installed}</span>
  }
  const failed = state === 'failed'
  const waitingWindow = state === 'waitingWindow'
  const upgradeWindow = formatDeviceAgentUpgradeWindow(app)
  let hint: string
  if (failed) {
    hint = [
      formatDeviceAgentOutcome(app.lastOutcome, t),
      app.lastDetail,
      app.failures > 1 ? t('deviceAgent.app.failuresHint', { count: app.failures }) : null,
    ].filter(Boolean).join(' · ')
  } else if (waitingWindow) {
    // 按计划等待：告诉人什么时候会装，免得以为卡住了。
    hint = upgradeWindow
      ? t('deviceAgent.app.waitingWindowHint', { window: upgradeWindow })
      : t('deviceAgent.app.waitingWindowHintNoWindow')
  } else {
    hint = formatDeviceAgentOutcome(app.lastOutcome, t)
  }
  let label = 'deviceAgent.app.pending'
  if (failed) {
    label = 'deviceAgent.app.failed'
  } else if (waitingWindow) {
    label = 'deviceAgent.app.waitingWindow'
  }
  return (
    <Space size={6} wrap>
      <span>{`${installed} → ${app.targetVersionCode}`}</span>
      <Tooltip title={hint === EMPTY_VALUE ? undefined : hint}>
        <Tag color={failed ? 'red' : 'blue'} style={{ marginInlineEnd: 0 }}>
          {t(label)}
        </Tag>
      </Tooltip>
    </Space>
  )
}

/** 电池告警级别的颜色：1 关注橙色、2 告警红色。 */
export const DEVICE_AGENT_BATTERY_SEVERITY_COLORS: Record<DeviceAgentBatteryAlertSeverity, string> = {
  1: 'orange',
  2: 'red',
}

/** 告警类型的文字：认识的翻成人话，认不出的（新版主后台加了类型）按原文显示。 */
export function formatDeviceAgentBatteryAlertType(alertType: string, t: TFunction) {
  const known = getDeviceAgentBatteryAlertType(alertType)
  return known ? t(`deviceAgent.battery.alertType.${known}`) : alertType
}

/** 插电类型：「交流」「USB + 无线」；0 为「未插电」；读不到为 --。 */
export function formatDeviceAgentPlugType(plugged: number | null | undefined, t: TFunction) {
  const sources = getDeviceAgentPlugSources(plugged)
  if (sources === null) {
    return EMPTY_VALUE
  }
  return sources.length === 0
    ? t('deviceAgent.battery.plugSource.none')
    : sources.map((source) => t(`deviceAgent.battery.plugSource.${source}`)).join(' + ')
}

/**
 * 一条电池告警的标签：颜色按级别；已结案的不上色（只在详情里出现）。提示里写级别和主后台给的证据原文。
 */
export function DeviceAgentBatteryAlertTag({ alert, t }: { alert: DeviceAgentBatteryAlert; t: TFunction }) {
  const hint = [t(`deviceAgent.battery.severity.${alert.severity}`), alert.detail].filter(Boolean).join(' · ')
  return (
    <Tooltip title={hint}>
      <Tag
        color={alert.closedAtUtc ? undefined : DEVICE_AGENT_BATTERY_SEVERITY_COLORS[alert.severity]}
        style={{ marginInlineEnd: 0 }}
      >
        {formatDeviceAgentBatteryAlertType(alert.alertType, t)}
      </Tag>
    </Tooltip>
  )
}

/**
 * 列表「电池」列：「87% · 插电 · 34.5 ℃」，插电类型和采样时间放在提示里；有未结告警时在下面列出告警标签。
 * 没有电池数据时显示 --，提示里写原因（管家版本过旧 / 读不懂）。
 */
export function DeviceAgentBatteryCell({ device, t }: { device: DeviceAgentDevice; t: TFunction }) {
  const state = getDeviceAgentBatteryCellState(device)
  const current = device.lastHeartbeat?.battery?.current ?? null
  let main: ReactNode
  if (state === 'ok' && current) {
    const summary = getDeviceAgentBatterySummary(current)
    const text = [
      summary.level,
      summary.plugged === null ? null : t(`deviceAgent.battery.plugged.${summary.plugged ? 'yes' : 'no'}`),
      summary.temperature,
    ].filter(Boolean).join(' · ') || EMPTY_VALUE
    main = (
      <Tooltip
        title={t('deviceAgent.battery.cellHint', {
          plug: formatDeviceAgentPlugType(current.plugged, t),
          at: formatDeviceAgentDateTime(current.atMs),
        })}
      >
        <span style={{ whiteSpace: 'nowrap' }}>{text}</span>
      </Tooltip>
    )
  } else {
    let hint: string | null = null
    if (state === 'notReporting') {
      hint = t('deviceAgent.battery.notReported')
    } else if (state === 'unreadable') {
      hint = t('deviceAgent.battery.unreadable')
    }
    main = (
      <Tooltip title={hint}>
        <Typography.Text type="secondary">{EMPTY_VALUE}</Typography.Text>
      </Tooltip>
    )
  }
  if (device.batteryAlerts.length === 0) {
    return main
  }
  return (
    <Space direction="vertical" size={4}>
      {main}
      <Space size={[4, 4]} wrap>
        {device.batteryAlerts.map((alert) => <DeviceAgentBatteryAlertTag key={alert.id} alert={alert} t={t} />)}
      </Space>
    </Space>
  )
}
