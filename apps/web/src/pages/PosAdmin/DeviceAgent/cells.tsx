import { Space, Tag, Tooltip, Typography } from 'antd'
import type { TFunction } from 'i18next'
import type { DeviceAgentDevice, DeviceAgentHeartbeatApp, DeviceAgentKioskState } from '../../../types/deviceAgent'
import {
  formatDeviceAgentMinutes,
  getDeviceAgentAge,
  getDeviceAgentAppState,
  type DeviceAgentDeviceStatus,
} from './logic'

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

export function DeviceAgentStatusTag({ status, t }: { status: DeviceAgentDeviceStatus; t: TFunction }) {
  return (
    <Tooltip title={t(`deviceAgent.statusHint.${status}`)}>
      <Tag color={STATUS_COLORS[status]} style={{ marginInlineEnd: 0 }}>{t(`deviceAgent.status.${status}`)}</Tag>
    </Tooltip>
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
  const reason = device.kioskNeedsAttention && device.kioskAttentionReason
    ? t(`deviceAgent.kiosk.attention.${device.kioskAttentionReason}`)
    : null
  return (
    <Tooltip title={[t(`deviceAgent.kiosk.stateHint.${state}`), reason].filter(Boolean).join(' ')}>
      <Tag color={device.kioskNeedsAttention ? 'red' : KIOSK_STATE_COLORS[state]} style={{ marginInlineEnd: 0 }}>
        {t(`deviceAgent.kiosk.state.${state}`)}
      </Tag>
    </Tooltip>
  )
}

export function DeviceAgentAge({ value, t }: { value?: string | null; t: TFunction }) {
  const age = getDeviceAgentAge(value)
  if (!age) {
    return <Typography.Text type="secondary">{t('deviceAgent.age.never')}</Typography.Text>
  }
  return (
    <Tooltip title={formatDeviceAgentDateTime(value)}>
      <span>{age.unit === 'justNow' ? t('deviceAgent.age.justNow') : t(`deviceAgent.age.${age.unit}`, { count: age.count })}</span>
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
