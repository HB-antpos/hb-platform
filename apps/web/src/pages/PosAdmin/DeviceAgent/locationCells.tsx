import { Space, Tag, Tooltip, Typography } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import type { TFunction } from 'i18next'
import type { DeviceAgentLocation } from '../../../types/deviceAgent'
import { EMPTY_VALUE, formatDeviceAgentDateTime } from './cells'
import type { DeviceLocationMapPoint } from './DeviceLocationMap'
import {
  DEVICE_AGENT_LOCATION_REASONS,
  getDeviceAgentKnownValue,
  getDeviceAgentLocationError,
  getDeviceAgentLocationTime,
  type DeviceAgentLocationPoint,
} from './logic'

// 位置记录的显示：「查找设备 › 位置」和「丢失模式 › 轨迹」共用，同一条记录两处看起来一样。

const REASON_COLORS: Partial<Record<(typeof DEVICE_AGENT_LOCATION_REASONS)[number], string>> = {
  locate: 'blue',
  lost: 'red',
}

export function formatDeviceAgentCoordinate(value: number) {
  return value.toFixed(6)
}

/** 取不到坐标的原因：没有错误返回 null；认不出的错误码附原文。 */
export function formatDeviceAgentLocationError(code: string | null, t: TFunction) {
  const error = getDeviceAgentLocationError(code)
  if (!error) {
    return null
  }
  return error === 'other'
    ? t('deviceAgent.findDevice.location.error.other', { code })
    : t(`deviceAgent.findDevice.location.error.${error}`)
}

export function DeviceAgentLocationReasonTag({ location, t }: { location: DeviceAgentLocation; t: TFunction }) {
  const reason = getDeviceAgentKnownValue(location.reason, DEVICE_AGENT_LOCATION_REASONS)
  if (!reason && !location.reason) {
    return null
  }
  return (
    <Tag color={reason ? REASON_COLORS[reason] : undefined} style={{ marginInlineEnd: 0 }}>
      {reason ? t(`deviceAgent.findDevice.location.reason.${reason}`) : location.reason}
    </Tag>
  )
}

export function DeviceAgentLocationCoordinates({ location, t }: { location: DeviceAgentLocation; t: TFunction }) {
  if (location.latitude === null || location.longitude === null) {
    return (
      <Typography.Text type="warning">
        {formatDeviceAgentLocationError(location.errorCode, t) ?? t('deviceAgent.findDevice.location.noCoordinates')}
      </Typography.Text>
    )
  }
  return (
    <Space size={[8, 4]} wrap>
      <Typography.Text
        copyable={{ text: `${formatDeviceAgentCoordinate(location.latitude)},${formatDeviceAgentCoordinate(location.longitude)}` }}
      >
        {`${formatDeviceAgentCoordinate(location.latitude)}, ${formatDeviceAgentCoordinate(location.longitude)}`}
      </Typography.Text>
      {location.accuracyMeters === null ? null : (
        <Typography.Text type="secondary" style={{ whiteSpace: 'nowrap' }}>
          {t('deviceAgent.findDevice.location.accuracyValue', { meters: Math.round(location.accuracyMeters) })}
        </Typography.Text>
      )}
      {location.isStale ? (
        <Tooltip title={t('deviceAgent.findDevice.location.staleHint')}>
          <Tag color="gold" style={{ marginInlineEnd: 0 }}>{t('deviceAgent.findDevice.location.stale')}</Tag>
        </Tooltip>
      ) : null}
    </Space>
  )
}

export function formatDeviceAgentLocationWifi(location: DeviceAgentLocation, t: TFunction) {
  if (!location.wifiSsid && !location.wifiBssid) {
    return t('deviceAgent.findDevice.location.wifiNone')
  }
  return [location.wifiSsid, location.wifiBssid ? `(${location.wifiBssid})` : null].filter(Boolean).join(' ')
}

export function formatDeviceAgentLocationBattery(location: DeviceAgentLocation, t: TFunction) {
  if (location.batteryPercent === null) {
    return EMPTY_VALUE
  }
  return location.charging
    ? t('deviceAgent.findDevice.location.batteryCharging', { percent: location.batteryPercent })
    : t('deviceAgent.findDevice.location.batteryValue', { percent: location.batteryPercent })
}

export function createDeviceAgentLocationColumns(t: TFunction): ColumnsType<DeviceAgentLocation> {
  return [
    {
      title: t('deviceAgent.findDevice.location.columns.time'),
      key: 'time',
      width: 150,
      render: (_, location) => (
        <Space direction="vertical" size={2}>
          <span>{formatDeviceAgentDateTime(getDeviceAgentLocationTime(location))}</span>
          <DeviceAgentLocationReasonTag location={location} t={t} />
        </Space>
      ),
    },
    {
      title: t('deviceAgent.findDevice.location.columns.position'),
      key: 'position',
      render: (_, location) => <DeviceAgentLocationCoordinates location={location} t={t} />,
    },
    {
      title: t('deviceAgent.findDevice.location.columns.network'),
      key: 'network',
      width: 160,
      render: (_, location) => (
        <Space direction="vertical" size={2} style={{ minWidth: 0 }}>
          <span style={{ overflowWrap: 'anywhere' }}>{formatDeviceAgentLocationWifi(location, t)}</span>
          {location.clientIp ? <Typography.Text type="secondary">{location.clientIp}</Typography.Text> : null}
        </Space>
      ),
    },
    {
      title: t('deviceAgent.findDevice.location.columns.battery'),
      key: 'battery',
      width: 116,
      // 「90%（充电中）」别在括号中间折行。
      render: (_, location) => <span style={{ whiteSpace: 'nowrap' }}>{formatDeviceAgentLocationBattery(location, t)}</span>,
    },
  ]
}

/** 地图上的点与提示框文字：时间 + 精度 + 是否旧位置。 */
export function toDeviceLocationMapPoints(track: DeviceAgentLocationPoint[], t: TFunction): DeviceLocationMapPoint[] {
  return track.map((point) => ({
    key: point.key,
    latitude: point.latitude,
    longitude: point.longitude,
    accuracyMeters: point.accuracyMeters,
    label: [
      formatDeviceAgentDateTime(point.at),
      point.accuracyMeters === null
        ? null
        : t('deviceAgent.findDevice.location.accuracyValue', { meters: Math.round(point.accuracyMeters) }),
      point.isStale ? t('deviceAgent.findDevice.location.stale') : null,
    ].filter(Boolean).join(' · '),
  }))
}
