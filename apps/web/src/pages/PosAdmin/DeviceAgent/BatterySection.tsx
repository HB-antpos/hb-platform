import { ReloadOutlined } from '@ant-design/icons'
import { Alert, Button, Descriptions, Empty, Grid, List, Segmented, Skeleton, Space, Spin, Tag, Tooltip, Typography } from 'antd'
import type { ReactNode } from 'react'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { DEVICE_AGENT_BATTERY_DAYS, getDeviceAgentBattery } from '../../../services/deviceAgentService'
import type {
  DeviceAgentBatteryAlert,
  DeviceAgentBatteryDays,
  DeviceAgentBatteryHistory,
  DeviceAgentDevice,
} from '../../../types/deviceAgent'
import {
  getDeviceAgentBatteryCellState,
  getDeviceAgentBatteryCodeKey,
  getDeviceAgentBatteryFieldState,
  sortDeviceAgentBatteryAlerts,
  formatDeviceAgentBatteryCharge,
  formatDeviceAgentBatteryCurrent,
  formatDeviceAgentBatteryPercent,
  formatDeviceAgentBatteryTemperature,
  formatDeviceAgentBatteryVoltage,
  formatDeviceAgentCelsius,
  type DeviceAgentBatteryCodeField,
  type DeviceAgentBatteryNumericField,
} from './batteryLogic'
import { getDeviceAgentBatteryHealthMessage } from './batteryPolicyLogic'
import {
  DEVICE_AGENT_BATTERY_SEVERITY_COLORS,
  EMPTY_VALUE,
  formatDeviceAgentBatteryAlertType,
  formatDeviceAgentDateTime,
  formatDeviceAgentPlugType,
} from './cells'
import { resolveDeviceAgentErrorMessage } from './logic'

// 曲线（手写 SVG 和它的计算）按需加载：不进设备管家页的主 chunk，更不进首屏。
const BatteryChart = lazy(() => import('./BatteryChart'))

const LABEL_NOWRAP = { label: { whiteSpace: 'nowrap' as const } }
// 健康状态里需要人看的取值：过热、损坏、过压、未知故障、过冷。
const ABNORMAL_HEALTH = new Set([3, 4, 5, 6, 7])

interface BatterySectionProps {
  device: DeviceAgentDevice
}

interface LoadedHistory {
  data: DeviceAgentBatteryHistory
  /** 读到的时刻：曲线的横轴截到这里（不在渲染时取当前时间）。 */
  loadedAtMs: number
}

/**
 * 详情抽屉里的「电池」一节：当前状态（来自列表里的心跳原文）、告警、曲线。
 * 告警（含最近 30 天结案的）和曲线走单独的接口，打开详情时才取，换时间范围时重取。
 */
export default function BatterySection({ device }: BatterySectionProps) {
  const { t } = useTranslation()
  const columns = Grid.useBreakpoint().md ? 2 : 1
  const battery = device.lastHeartbeat?.battery ?? null
  const current = battery?.current ?? null
  const cellState = getDeviceAgentBatteryCellState(device)

  const [days, setDays] = useState<DeviceAgentBatteryDays>(1)
  const [history, setHistory] = useState<LoadedHistory | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // 关键并发处理：换时间范围、连点刷新时只认最后一次请求的结果，旧响应不能覆盖新内容。
  const requestIdRef = useRef(0)

  const deviceId = device.deviceId
  const load = useCallback(async (requestedDays: DeviceAgentBatteryDays) => {
    const requestId = requestIdRef.current + 1
    requestIdRef.current = requestId
    setLoading(true)
    try {
      const data = await getDeviceAgentBattery(deviceId, requestedDays)
      if (requestIdRef.current !== requestId) {
        return
      }
      setHistory({ data, loadedAtMs: Date.now() })
      setError(null)
    } catch (loadError) {
      if (requestIdRef.current !== requestId) {
        return
      }
      console.error('Load device agent battery failed', loadError)
      setError(resolveDeviceAgentErrorMessage(loadError, t('deviceAgent.battery.loadFailed'), {
        DEVICE_AGENT_DEVICE_NOT_FOUND: t('deviceAgent.errors.DEVICE_AGENT_DEVICE_NOT_FOUND'),
      }))
    } finally {
      if (requestIdRef.current === requestId) {
        setLoading(false)
      }
    }
  }, [deviceId, t])

  useEffect(() => {
    void load(days)
  }, [days, load])

  useEffect(() => () => {
    // 抽屉关掉或换了平板：让还在路上的请求作废。
    requestIdRef.current += 1
  }, [deviceId])

  // 接口读到之前先用列表里的未结告警顶上；读到之后换成接口给的（含最近 30 天结案的）。
  const alerts = useMemo(
    () => sortDeviceAgentBatteryAlerts(history ? history.data.alerts : device.batteryAlerts),
    [device.batteryAlerts, history],
  )

  const fieldText = (field: DeviceAgentBatteryNumericField, format: (value: number) => ReactNode): ReactNode => {
    if (!battery) {
      return EMPTY_VALUE
    }
    const state = getDeviceAgentBatteryFieldState(battery, field)
    if (state.kind === 'value') {
      return format(state.value) ?? EMPTY_VALUE
    }
    if (state.kind === 'unavailable') {
      return <Typography.Text type="secondary">{t(`deviceAgent.battery.unavailable.${state.reason}`)}</Typography.Text>
    }
    return EMPTY_VALUE
  }

  // 枚举字段：认识的取值翻成人话，认不出的写「未知取值（n）」，不把平板上报的数字当文案键用。
  const codeText = (field: DeviceAgentBatteryCodeField) => (value: number) => {
    const key = getDeviceAgentBatteryCodeKey(field, value)
    return key ? t(`deviceAgent.battery.values.${field}.${key}`) : t('deviceAgent.battery.unknownCode', { value })
  }

  // 估算健康度（来自每日汇总，与当前心跳无关）：只显示、不告警，所以文字始终带着「估算，仅供参考」。
  const healthItem = () => {
    const health = getDeviceAgentBatteryHealthMessage(device.batteryHealth)
    return (
      // filled：独占剩下的整行（两栏、一栏布局都不越界），长句不挤在半栏里。
      <Descriptions.Item label={t('deviceAgent.battery.fields.healthEstimate')} span="filled">
        {health.key === 'deviceAgent.battery.health.none' ? (
          <Typography.Text type="secondary">{t('deviceAgent.battery.health.none')}</Typography.Text>
        ) : (
          <Space direction="vertical" size={0}>
            <span>{t(health.key, health.params)}</span>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>{t('deviceAgent.battery.health.hint')}</Typography.Text>
          </Space>
        )}
      </Descriptions.Item>
    )
  }

  const stateBlock = () => {
    if (!current) {
      let text = t('deviceAgent.battery.neverReported')
      if (cellState === 'notReporting') {
        text = t('deviceAgent.battery.notReported')
      } else if (cellState === 'unreadable') {
        text = t('deviceAgent.battery.unreadable')
      }
      return (
        <>
          <Descriptions.Item label={t('deviceAgent.battery.fields.state')}>
            <Typography.Text type="secondary">{text}</Typography.Text>
          </Descriptions.Item>
          {/* 读不到当前状态时，有估算结果照样显示；没有就不多写一行「暂无估算」。 */}
          {device.batteryHealth ? healthItem() : null}
        </>
      )
    }
    return (
      <>
        <Descriptions.Item label={t('deviceAgent.battery.fields.level')}>
          {fieldText('level', formatDeviceAgentBatteryPercent)}
        </Descriptions.Item>
        <Descriptions.Item label={t('deviceAgent.battery.fields.status')}>
          {fieldText('status', codeText('status'))}
        </Descriptions.Item>
        <Descriptions.Item label={t('deviceAgent.battery.fields.plugged')}>
          {formatDeviceAgentPlugType(current.plugged, t)}
        </Descriptions.Item>
        <Descriptions.Item label={t('deviceAgent.battery.fields.temperature')}>
          {fieldText('temperatureDeciC', formatDeviceAgentBatteryTemperature)}
        </Descriptions.Item>
        <Descriptions.Item label={t('deviceAgent.battery.fields.voltage')}>
          {fieldText('voltageMv', formatDeviceAgentBatteryVoltage)}
        </Descriptions.Item>
        <Descriptions.Item label={t('deviceAgent.battery.fields.health')}>
          {fieldText('health', (value) => (
            <Typography.Text type={ABNORMAL_HEALTH.has(value) ? 'danger' : undefined}>{codeText('health')(value)}</Typography.Text>
          ))}
        </Descriptions.Item>
        <Descriptions.Item label={t('deviceAgent.battery.fields.cycleCount')}>
          {fieldText('cycleCount', (value) => String(value))}
        </Descriptions.Item>
        <Descriptions.Item label={t('deviceAgent.battery.fields.chargingState')}>
          {fieldText('chargingState', codeText('chargingState'))}
        </Descriptions.Item>
        <Descriptions.Item label={t('deviceAgent.battery.fields.thermalStatus')}>
          {fieldText('thermalStatus', codeText('thermalStatus'))}
        </Descriptions.Item>
        <Descriptions.Item label={t('deviceAgent.battery.fields.capacityLevel')}>
          {fieldText('capacityLevel', codeText('capacityLevel'))}
        </Descriptions.Item>
        <Descriptions.Item label={t('deviceAgent.battery.fields.chargeCounter')}>
          {fieldText('chargeCounterUah', formatDeviceAgentBatteryCharge)}
        </Descriptions.Item>
        <Descriptions.Item label={t('deviceAgent.battery.fields.currentNow')}>
          {fieldText('currentNowUa', (value) => (
            <Tooltip title={t('deviceAgent.battery.currentNowHint')}>
              <span>{formatDeviceAgentBatteryCurrent(value)}</span>
            </Tooltip>
          ))}
        </Descriptions.Item>
        <Descriptions.Item label={t('deviceAgent.battery.fields.skinTemperature')}>
          {fieldText('skinTemperatureC', formatDeviceAgentCelsius)}
        </Descriptions.Item>
        <Descriptions.Item label={t('deviceAgent.battery.fields.stateOfHealth')}>
          {fieldText('stateOfHealthPercent', formatDeviceAgentBatteryPercent)}
        </Descriptions.Item>
        {healthItem()}
        <Descriptions.Item label={t('deviceAgent.battery.fields.sampledAt')} span={2}>
          {formatDeviceAgentDateTime(current.atMs)}
        </Descriptions.Item>
      </>
    )
  }

  const alertItem = (alert: DeviceAgentBatteryAlert) => {
    const open = !alert.closedAtUtc
    return (
      <List.Item>
        <Space direction="vertical" size={2} style={{ width: '100%' }}>
          <Space size={8} wrap>
            <Tag
              color={open ? DEVICE_AGENT_BATTERY_SEVERITY_COLORS[alert.severity] : undefined}
              style={{ marginInlineEnd: 0 }}
            >
              {formatDeviceAgentBatteryAlertType(alert.alertType, t)}
            </Tag>
            <Typography.Text type={open ? (alert.severity === 2 ? 'danger' : 'warning') : 'secondary'}>
              {t(`deviceAgent.battery.severity.${alert.severity}`)}
            </Typography.Text>
            <Typography.Text type="secondary">
              {t(open ? 'deviceAgent.battery.alerts.open' : 'deviceAgent.battery.alerts.closed')}
            </Typography.Text>
          </Space>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {[
              t('deviceAgent.battery.alerts.timeLine', {
                opened: formatDeviceAgentDateTime(alert.openedAtUtc),
                lastSeen: formatDeviceAgentDateTime(alert.lastSeenAtUtc),
              }),
              open ? null : t('deviceAgent.battery.alerts.closedLine', { at: formatDeviceAgentDateTime(alert.closedAtUtc) }),
            ].filter(Boolean).join(' · ')}
          </Typography.Text>
          {/* 主后台写好的证据说明，原样当文本显示。 */}
          {alert.detail ? <Typography.Text style={{ overflowWrap: 'anywhere' }}>{alert.detail}</Typography.Text> : null}
        </Space>
      </List.Item>
    )
  }

  const chartBlock = () => {
    if (!history) {
      if (loading) {
        return <Skeleton active paragraph={{ rows: 4 }} />
      }
      return error ? (
        <Alert
          type="error"
          showIcon
          message={error}
          action={<Button size="small" onClick={() => void load(days)}>{t('common.retry')}</Button>}
        />
      ) : null
    }
    const data = history.data
    // 按接口回来的天数画（换范围时新数据到之前，图和提示都保持上一份的口径，外面套着加载中）。
    const daily = data.days === 30
    const empty = daily ? data.daily.length === 0 : data.samples.length === 0
    return (
      <Space direction="vertical" size={8} style={{ width: '100%' }}>
        {error ? <Alert type="error" showIcon message={error} /> : null}
        <Spin spinning={loading}>
          {empty ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={daily ? (
                <Space direction="vertical" size={0}>
                  <span>{t('deviceAgent.battery.chart.emptyDaily')}</span>
                  <Typography.Text type="secondary">{t('deviceAgent.battery.chart.emptyDailyHint')}</Typography.Text>
                </Space>
              ) : t('deviceAgent.battery.chart.empty')}
            />
          ) : (
            <Suspense fallback={<Skeleton active paragraph={{ rows: 4 }} />}>
              <BatteryChart history={data} nowMs={history.loadedAtMs} />
            </Suspense>
          )}
        </Spin>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t(daily ? 'deviceAgent.battery.chart.dailyHint' : 'deviceAgent.battery.chart.gapHint')}
        </Typography.Text>
      </Space>
    )
  }

  return (
    <Space direction="vertical" size={12} style={{ width: '100%' }}>
      <Descriptions
        bordered
        size="small"
        column={current ? columns : 1}
        styles={LABEL_NOWRAP}
        title={t('deviceAgent.battery.title')}
        extra={(
          // 刷新：告警和曲线一起重读（当前状态跟着设备列表走，页面顶上的刷新会更新它）。
          <Tooltip title={t('deviceAgent.battery.refreshHint')}>
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={loading}
              aria-label={t('common.refresh')}
              onClick={() => void load(days)}
            />
          </Tooltip>
        )}
      >
        {stateBlock()}
      </Descriptions>

      <Descriptions size="small" column={1} title={t('deviceAgent.battery.alerts.title')}>
        <Descriptions.Item>
          <div style={{ width: '100%' }}>
            {alerts.length > 0 ? (
              <List size="small" bordered dataSource={alerts} rowKey="id" renderItem={alertItem} />
            ) : (
              <Typography.Text type="secondary">
                {t(history ? 'deviceAgent.battery.alerts.none' : 'deviceAgent.battery.alerts.noneOpenOnly')}
              </Typography.Text>
            )}
          </div>
        </Descriptions.Item>
      </Descriptions>

      <Descriptions
        size="small"
        column={1}
        title={t('deviceAgent.battery.chart.title')}
        extra={(
          <Segmented<DeviceAgentBatteryDays>
            size="small"
            value={days}
            onChange={setDays}
            aria-label={t('deviceAgent.battery.chart.daysLabel')}
            options={DEVICE_AGENT_BATTERY_DAYS.map((value) => ({
              value,
              label: t(`deviceAgent.battery.chart.days.${value}`),
            }))}
          />
        )}
      >
        <Descriptions.Item>
          <div style={{ width: '100%', minWidth: 0 }}>{chartBlock()}</div>
        </Descriptions.Item>
      </Descriptions>
    </Space>
  )
}
