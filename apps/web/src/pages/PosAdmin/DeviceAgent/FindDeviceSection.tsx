import { AimOutlined, CameraOutlined, EnvironmentOutlined, ReloadOutlined, SoundOutlined, StopOutlined } from '@ant-design/icons'
import { Alert, Button, Descriptions, Grid, Modal, Select, Skeleton, Space, Tag, Tooltip, Typography, message, theme } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { MeasuredTable } from '../../../components/MeasuredTable'
import {
  DEVICE_AGENT_DEFAULT_LOCATION_DAYS,
  getDeviceAgentLocations,
  locateDeviceAgentDevice,
  ringDeviceAgentDevice,
  stopRingDeviceAgentDevice,
} from '../../../services/deviceAgentService'
import type {
  DeviceAgentCommand,
  DeviceAgentDevice,
  DeviceAgentFindCommandType,
  DeviceAgentLocation,
  DeviceAgentLocationHistory,
} from '../../../types/deviceAgent'
import { EMPTY_VALUE, formatDeviceAgentDateTime, formatDeviceAgentModel } from './cells'
import type { DeviceLocationMapPoint } from './DeviceLocationMap'
import RemotePhotosSection from './RemotePhotosSection'
import TakePhotoModal from './TakePhotoModal'
import {
  DEVICE_AGENT_DND_VALUES,
  DEVICE_AGENT_LOCATION_REASONS,
  DEVICE_AGENT_RING_END_REASONS,
  DEVICE_AGENT_WAKE_CHANNEL_STATES,
  buildDeviceAgentLocationTrack,
  getDeviceAgentCommandDelivery,
  getDeviceAgentCommandStage,
  getDeviceAgentFindActionBlocker,
  getDeviceAgentFindCommandType,
  getDeviceAgentFindDeviceStatus,
  getDeviceAgentFindResultDetail,
  getDeviceAgentKnownValue,
  getDeviceAgentLocationError,
  getDeviceAgentLocationTime,
  getDeviceAgentNoCoordinatesReason,
  getDeviceAgentRingState,
  isDeviceAgentSilentDnd,
  resolveDeviceAgentErrorMessage,
  type DeviceAgentCommandStage,
} from './logic'
import {
  DEVICE_AGENT_PHOTO_OUTCOME_COLORS,
  describeDeviceAgentPhotoSummary,
  getDeviceAgentPhotoActionBlocker,
  getDeviceAgentPhotoCommandSummary,
  type DeviceAgentPhotoAuditOpenOptions,
} from './photoLogic'

// 地图（含 Leaflet 与 OSM 图块）只在点了「显示地图」后才加载，不进设备管家页的主 chunk。
const DeviceLocationMap = lazy(() => import('./DeviceLocationMap'))

const LABEL_NOWRAP = { label: { whiteSpace: 'nowrap' as const } }
const LOCATION_DAY_OPTIONS = [1, 7, 30, 90]
const LOCATION_PAGE_SIZE = 10

const STAGE_COLORS: Record<DeviceAgentCommandStage, string> = {
  waiting: 'blue',
  delivered: 'blue',
  done: 'green',
  failed: 'red',
  unsupported: 'red',
  unknown: 'gold',
  expired: 'default',
  cancelled: 'default',
}

interface FindDeviceSectionProps {
  device: DeviceAgentDevice
  storeLabel: string
  /** 当前账号有没有 FindDevice 权限（立即定位 / 响铃）；没有就不显示按钮。 */
  canFindDevice: boolean
  /** 当前账号有没有 ViewLocation 权限；没有就不请求、也不显示任何位置信息。 */
  canViewLocation: boolean
  /** 当前账号有没有 TakePhoto 权限（远程拍照）；没有就不显示「拍照」按钮。 */
  canTakePhoto: boolean
  /** 当前账号有没有 ViewPhoto 权限；没有就不请求照片列表，只显示最近一次拍照指令的状态。 */
  canViewPhoto: boolean
  /** 策略的「拍完提示平板」：拍照确认框里据此告诉人店员会不会看到提示。 */
  photoNoticeAfterCapture: boolean
  /** 指令下达成功后，用服务端回的这一行替换列表里的旧行。 */
  onDeviceUpdated: (device: DeviceAgentDevice) => void
  /** 重新读取设备列表（下指令被拒、或点刷新时）。 */
  onReloadDevices: () => Promise<void>
  /** 打开页面层的拍照审计抽屉（远程照片每组的「审计」）；不传就不显示这个链接。 */
  onOpenPhotoAudit?: (options: DeviceAgentPhotoAuditOpenOptions) => void
}

function formatCoordinate(value: number) {
  return value.toFixed(6)
}

export default function FindDeviceSection({
  device,
  storeLabel,
  canFindDevice,
  canViewLocation,
  canTakePhoto,
  canViewPhoto,
  photoNoticeAfterCapture,
  onDeviceUpdated,
  onReloadDevices,
  onOpenPhotoAudit,
}: FindDeviceSectionProps) {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const columns = Grid.useBreakpoint().md ? 2 : 1
  const heartbeat = device.lastHeartbeat
  const sound = heartbeat?.sound ?? null
  const wakeChannel = heartbeat?.wakeChannel ?? null
  const status = getDeviceAgentFindDeviceStatus(device)
  const delivery = getDeviceAgentCommandDelivery(wakeChannel)
  const silentDnd = isDeviceAgentSilentDnd(sound)
  const ringState = getDeviceAgentRingState(sound)
  const latestCommand = device.latestFindCommand
  const latestPhotoCommand = device.latestPhotoCommand

  const [acting, setActing] = useState<DeviceAgentFindCommandType | null>(null)
  const [ringConfirmOpen, setRingConfirmOpen] = useState(false)
  const [days, setDays] = useState(DEVICE_AGENT_DEFAULT_LOCATION_DAYS)
  const [history, setHistory] = useState<DeviceAgentLocationHistory | null>(null)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [mapVisible, setMapVisible] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [photoConfirmOpen, setPhotoConfirmOpen] = useState(false)
  // 照片列表重读的信号：下达拍照、点刷新时加一，照片小节看到变化就重读。
  const [photosRefreshToken, setPhotosRefreshToken] = useState(0)
  // 位置表格受控分页 + 高亮：照片组里点「在位置记录中查看」时翻到那一页并标出那一行。
  const [locationPage, setLocationPage] = useState(1)
  const [highlightedLocationId, setHighlightedLocationId] = useState<number | null>(null)
  const [locationScrollRequest, setLocationScrollRequest] = useState(0)
  const locationTableRef = useRef<HTMLDivElement>(null)
  // 关键并发处理：换天数、连点刷新时只认最后一次请求的结果，旧响应不能覆盖新内容。
  const historyRequestIdRef = useRef(0)

  const deviceId = device.deviceId
  const loadHistory = useCallback(async (requestedDays: number) => {
    const requestId = historyRequestIdRef.current + 1
    historyRequestIdRef.current = requestId
    setHistoryLoading(true)
    try {
      const loaded = await getDeviceAgentLocations(deviceId, requestedDays)
      if (historyRequestIdRef.current !== requestId) {
        return
      }
      setHistory(loaded)
      setHistoryError(null)
      // 记录重读后行可能变了，旧的高亮作废。
      setHighlightedLocationId(null)
    } catch (error) {
      if (historyRequestIdRef.current !== requestId) {
        return
      }
      console.error('Load device agent locations failed', error)
      setHistoryError(resolveDeviceAgentErrorMessage(error, t('deviceAgent.findDevice.location.loadFailed'), {
        DEVICE_AGENT_DEVICE_NOT_FOUND: t('deviceAgent.errors.DEVICE_AGENT_DEVICE_NOT_FOUND'),
      }))
    } finally {
      if (historyRequestIdRef.current === requestId) {
        setHistoryLoading(false)
      }
    }
  }, [deviceId, t])

  useEffect(() => {
    // 没有看位置的权限：不请求位置接口。
    if (canViewLocation) {
      void loadHistory(days)
    }
  }, [canViewLocation, days, loadHistory])

  useEffect(() => () => {
    // 抽屉关掉或换了平板：让还在路上的请求作废。
    historyRequestIdRef.current += 1
  }, [deviceId])

  const items = useMemo(() => history?.items ?? [], [history])
  const track = useMemo(() => buildDeviceAgentLocationTrack(items), [items])
  // 地图提示框里的文字：时间 + 精度 + 是否旧位置。
  const mapPoints = useMemo<DeviceLocationMapPoint[]>(() => track.map((point) => ({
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
  })), [t, track])
  const latest = items[0] ?? null

  // 照片组里点「在位置记录中查看」：翻到那条记录所在的页并高亮，再滚到那一行。
  const showPhotoLocation = useCallback((location: DeviceAgentLocation) => {
    const index = items.findIndex((item) => item.id === location.id)
    if (index < 0) {
      return
    }
    setLocationPage(Math.floor(index / LOCATION_PAGE_SIZE) + 1)
    setHighlightedLocationId(location.id)
    setLocationScrollRequest((value) => value + 1)
  }, [items])

  useEffect(() => {
    if (locationScrollRequest === 0 || highlightedLocationId === null) {
      return undefined
    }
    // 等表格翻页渲染完再滚；系统设置了减少动态效果时不做平滑滚动。
    const frame = window.requestAnimationFrame(() => {
      const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
      locationTableRef.current
        ?.querySelector(`[data-row-key="${highlightedLocationId}"]`)
        ?.scrollIntoView({ block: 'center', behavior: reduceMotion ? 'auto' : 'smooth' })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [highlightedLocationId, locationScrollRequest])

  const latestPoint = track.length > 0 ? track[track.length - 1] : null
  const noCoordinatesReason = getDeviceAgentNoCoordinatesReason(items)

  const deviceText = device.serialNumber || formatDeviceAgentModel(device)

  const knownText = (value: string | null | undefined, known: readonly string[], key: string) => {
    if (!value) {
      return EMPTY_VALUE
    }
    const matched = getDeviceAgentKnownValue(value, known)
    return matched ? t(`deviceAgent.findDevice.${key}.${matched}`) : value
  }

  const runCommand = async (type: DeviceAgentFindCommandType) => {
    setActing(type)
    try {
      let updated: DeviceAgentDevice
      if (type === 'locate') {
        updated = await locateDeviceAgentDevice(deviceId)
      } else if (type === 'ring') {
        updated = await ringDeviceAgentDevice(deviceId)
      } else {
        updated = await stopRingDeviceAgentDevice(deviceId)
      }
      onDeviceUpdated(updated)
      setRingConfirmOpen(false)
      if (type === 'locate') {
        message.success(t('deviceAgent.findDevice.success.locate'))
      } else if (type === 'ring') {
        message.success(t('deviceAgent.findDevice.success.ring'))
      } else {
        message.success(t('deviceAgent.findDevice.success.stop_ring'))
      }
    } catch (error) {
      console.error('Device agent find command failed', type, error)
      setRingConfirmOpen(false)
      message.error(resolveDeviceAgentErrorMessage(error, t('deviceAgent.findDevice.failed'), {
        DEVICE_AGENT_DEVICE_NOT_FOUND: t('deviceAgent.errors.DEVICE_AGENT_DEVICE_NOT_FOUND'),
        DEVICE_AGENT_DEVICE_REVOKED: t('deviceAgent.errors.DEVICE_AGENT_DEVICE_REVOKED'),
        DEVICE_AGENT_FIND_DEVICE_UNAVAILABLE: t('deviceAgent.errors.DEVICE_AGENT_FIND_DEVICE_UNAVAILABLE'),
        DEVICE_AGENT_COMMAND_PENDING: t('deviceAgent.errors.DEVICE_AGENT_COMMAND_PENDING'),
      }))
      // 被拒多半是页面上的状态旧了（策略刚改、别人刚下过）：重读一遍，按钮才会跟上。
      void onReloadDevices()
    } finally {
      setActing(null)
    }
  }

  // 刷新：设备行（指令状态、响铃状态）和位置记录一起重读。立即定位后要等平板取走、再随心跳上报，所以由人手动点，不自动轮询。
  // 有 ViewPhoto 权限时照片列表也跟着重读（拍照后约 10 秒照片才传上来，同样靠人点刷新）。
  const refresh = async () => {
    setRefreshing(true)
    if (canViewPhoto) {
      setPhotosRefreshToken((value) => value + 1)
    }
    try {
      await Promise.all([onReloadDevices(), canViewLocation ? loadHistory(days) : Promise.resolve()])
    } finally {
      setRefreshing(false)
    }
  }

  const actionButton = (type: DeviceAgentFindCommandType) => {
    const blocker = getDeviceAgentFindActionBlocker(device, type)
    let icon = <AimOutlined />
    let label = t('deviceAgent.findDevice.actions.locate')
    if (type === 'ring') {
      icon = <SoundOutlined />
      label = t('deviceAgent.findDevice.actions.ring')
    } else if (type === 'stop_ring') {
      icon = <StopOutlined />
      label = t('deviceAgent.findDevice.actions.stop_ring')
    }
    const button = (
      <Button
        size="small"
        icon={icon}
        danger={type === 'ring'}
        disabled={blocker !== null || (acting !== null && acting !== type)}
        loading={acting === type}
        onClick={() => {
          if (type === 'ring') {
            setRingConfirmOpen(true)
          } else {
            void runCommand(type)
          }
        }}
      >
        {label}
      </Button>
    )
    return blocker === 'pending'
      ? <Tooltip title={t('deviceAgent.findDevice.pendingHint')}>{button}</Tooltip>
      : button
  }

  // 「拍照」按钮：和立即定位 / 响铃同一排；不能拍时置灰，悬停说明原因。点了先弹确认框，不直接下指令。
  const photoButton = () => {
    const blocker = getDeviceAgentPhotoActionBlocker(device)
    const button = (
      <Button
        size="small"
        icon={<CameraOutlined />}
        disabled={blocker !== null || acting !== null}
        onClick={() => setPhotoConfirmOpen(true)}
      >
        {t('deviceAgent.photo.action')}
      </Button>
    )
    return blocker
      ? <Tooltip title={t(`deviceAgent.photo.blocked.${blocker}`)}>{button}</Tooltip>
      : button
  }

  const photoAbilityText = () => {
    if (device.revokedAtUtc) {
      return <Typography.Text type="warning">{t('deviceAgent.photo.blocked.REVOKED')}</Typography.Text>
    }
    if (!device.canTakePhoto) {
      return (
        <Typography.Text type={device.photoUnavailableReason === 'NOT_REPORTING' ? undefined : 'warning'}>
          {t(`deviceAgent.photo.blocked.${device.photoUnavailableReason ?? 'UNAVAILABLE'}`)}
        </Typography.Text>
      )
    }
    // 平板能拍但当前账号没有 TakePhoto 权限时，别写「可以拍照」，免得误以为自己能操作。
    return canTakePhoto
      ? <Typography.Text type="success">{t('deviceAgent.photo.ready')}</Typography.Text>
      : <Typography.Text>{t('deviceAgent.photo.readyNoPermission')}</Typography.Text>
  }

  // 最近一次拍照：没有 ViewPhoto 的人只看到这一行（已拍到几张 / 等平板上传 / 失败原因），看不到照片。
  const photoCommandBlock = (command: DeviceAgentCommand) => {
    const summary = getDeviceAgentPhotoCommandSummary(command, device.latestPhotoUploadedCount)
    const text = describeDeviceAgentPhotoSummary(summary, t)
    return (
      <Space direction="vertical" size={4}>
        <Space size={8} wrap>
          <Tag color={DEVICE_AGENT_PHOTO_OUTCOME_COLORS[summary.outcome]} style={{ marginInlineEnd: 0 }}>{text.headline}</Tag>
          <Typography.Text type="secondary">
            {t('deviceAgent.photo.requestedLine', {
              by: command.requestedBy || EMPTY_VALUE,
              at: formatDeviceAgentDateTime(command.requestedAtUtc),
            })}
          </Typography.Text>
        </Space>
        {summary.stage === 'waiting' ? (
          <Typography.Text type="secondary">
            {t('deviceAgent.findDevice.stageHint.waiting', { at: formatDeviceAgentDateTime(command.expiresAtUtc) })}
          </Typography.Text>
        ) : null}
        {text.details.map((line) => (
          <Typography.Text key={line} type="secondary" style={{ overflowWrap: 'anywhere' }}>{line}</Typography.Text>
        ))}
      </Space>
    )
  }

  const statusText = () => {
    switch (status) {
      case 'ready':
        // 平板这边能查找，但当前账号没有 FindDevice 权限时，别写「都能下」，免得误以为自己能操作。
        return canFindDevice
          ? <Typography.Text type="success">{t('deviceAgent.findDevice.status.ready')}</Typography.Text>
          : <Typography.Text>{t('deviceAgent.findDevice.status.readyNoPermission')}</Typography.Text>
      case 'revoked':
        return <Typography.Text type="warning">{t('deviceAgent.findDevice.status.revoked')}</Typography.Text>
      case 'notInScope':
        return <Typography.Text type="warning">{t('deviceAgent.findDevice.status.notInScope')}</Typography.Text>
      case 'waitingReport':
        return <Typography.Text>{t('deviceAgent.findDevice.status.waitingReport')}</Typography.Text>
      default:
        return <Typography.Text type="warning">{t('deviceAgent.findDevice.status.unavailable')}</Typography.Text>
    }
  }

  const ringText = () => {
    if (ringState === 'notReported') {
      return <Typography.Text type="secondary">{t('deviceAgent.findDevice.notReported')}</Typography.Text>
    }
    if (ringState === 'never') {
      return <Typography.Text type="secondary">{t('deviceAgent.findDevice.ring.never')}</Typography.Text>
    }
    const lastRing = sound?.lastRing ?? null
    if (ringState === 'ringing') {
      return (
        <Space size={8} wrap>
          <Tag color="red" style={{ marginInlineEnd: 0 }}>{t('deviceAgent.findDevice.ring.ringing')}</Tag>
          {lastRing?.startedAtMs ? (
            <Typography.Text type="secondary">
              {t('deviceAgent.findDevice.ring.startedAt', { at: formatDeviceAgentDateTime(lastRing.startedAtMs) })}
            </Typography.Text>
          ) : null}
        </Space>
      )
    }
    return (
      <Typography.Text>
        {t('deviceAgent.findDevice.ring.lastLine', {
          at: formatDeviceAgentDateTime(lastRing?.startedAtMs ?? null),
          endedBy: knownText(lastRing?.endedBy, DEVICE_AGENT_RING_END_REASONS, 'ring.endedBy'),
        })}
      </Typography.Text>
    )
  }

  const commandBlock = (command: DeviceAgentCommand) => {
    const stage = getDeviceAgentCommandStage(command)
    const type = getDeviceAgentFindCommandType(command)
    const detail = command.resultDetail
    const knownDetail = getDeviceAgentFindResultDetail(detail)
    const detailText = knownDetail ? t(`deviceAgent.findDevice.resultDetail.${knownDetail}`) : detail
    let hint: string
    if (stage === 'waiting') {
      hint = t('deviceAgent.findDevice.stageHint.waiting', { at: formatDeviceAgentDateTime(command.expiresAtUtc) })
    } else {
      hint = t(`deviceAgent.findDevice.stageHint.${stage}`, { at: formatDeviceAgentDateTime(command.finishedAtUtc) })
    }
    return (
      <Space direction="vertical" size={4}>
        <Space size={8} wrap>
          <Tag style={{ marginInlineEnd: 0 }}>
            {type ? t(`deviceAgent.findDevice.actions.${type}`) : (command.type || EMPTY_VALUE)}
          </Tag>
          <Tag color={STAGE_COLORS[stage]} style={{ marginInlineEnd: 0 }}>{t(`deviceAgent.findDevice.stage.${stage}`)}</Tag>
          <Typography.Text type="secondary">
            {t('deviceAgent.findDevice.requestedLine', {
              by: command.requestedBy || EMPTY_VALUE,
              at: formatDeviceAgentDateTime(command.requestedAtUtc),
            })}
          </Typography.Text>
        </Space>
        <Typography.Text type="secondary">{hint}</Typography.Text>
        {detailText ? (
          <Typography.Text style={{ overflowWrap: 'anywhere' }}>
            {t('deviceAgent.findDevice.resultLine', { detail: detailText })}
          </Typography.Text>
        ) : null}
      </Space>
    )
  }

  const locationErrorText = (code: string | null) => {
    const error = getDeviceAgentLocationError(code)
    if (!error) {
      return null
    }
    return error === 'other'
      ? t('deviceAgent.findDevice.location.error.other', { code })
      : t(`deviceAgent.findDevice.location.error.${error}`)
  }

  const locationReasonTag = (location: DeviceAgentLocation) => {
    const reason = getDeviceAgentKnownValue(location.reason, DEVICE_AGENT_LOCATION_REASONS)
    if (!reason && !location.reason) {
      return null
    }
    return (
      <Tag color={reason === 'locate' ? 'blue' : undefined} style={{ marginInlineEnd: 0 }}>
        {reason ? t(`deviceAgent.findDevice.location.reason.${reason}`) : location.reason}
      </Tag>
    )
  }

  const coordinateText = (location: DeviceAgentLocation) => {
    if (location.latitude === null || location.longitude === null) {
      return (
        <Typography.Text type="warning">
          {locationErrorText(location.errorCode) ?? t('deviceAgent.findDevice.location.noCoordinates')}
        </Typography.Text>
      )
    }
    return (
      <Space size={[8, 4]} wrap>
        <Typography.Text copyable={{ text: `${formatCoordinate(location.latitude)},${formatCoordinate(location.longitude)}` }}>
          {`${formatCoordinate(location.latitude)}, ${formatCoordinate(location.longitude)}`}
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

  const wifiText = (location: DeviceAgentLocation) => {
    if (!location.wifiSsid && !location.wifiBssid) {
      return t('deviceAgent.findDevice.location.wifiNone')
    }
    return [location.wifiSsid, location.wifiBssid ? `(${location.wifiBssid})` : null].filter(Boolean).join(' ')
  }

  const batteryText = (location: DeviceAgentLocation) => {
    if (location.batteryPercent === null) {
      return EMPTY_VALUE
    }
    return location.charging
      ? t('deviceAgent.findDevice.location.batteryCharging', { percent: location.batteryPercent })
      : t('deviceAgent.findDevice.location.batteryValue', { percent: location.batteryPercent })
  }

  const locationColumns: ColumnsType<DeviceAgentLocation> = [
    {
      title: t('deviceAgent.findDevice.location.columns.time'),
      key: 'time',
      width: 150,
      render: (_, location) => (
        <Space direction="vertical" size={2}>
          <span>{formatDeviceAgentDateTime(getDeviceAgentLocationTime(location))}</span>
          {locationReasonTag(location)}
        </Space>
      ),
    },
    {
      title: t('deviceAgent.findDevice.location.columns.position'),
      key: 'position',
      render: (_, location) => coordinateText(location),
    },
    {
      title: t('deviceAgent.findDevice.location.columns.network'),
      key: 'network',
      width: 160,
      render: (_, location) => (
        <Space direction="vertical" size={2} style={{ minWidth: 0 }}>
          <span style={{ overflowWrap: 'anywhere' }}>{wifiText(location)}</span>
          {location.clientIp ? <Typography.Text type="secondary">{location.clientIp}</Typography.Text> : null}
        </Space>
      ),
    },
    {
      title: t('deviceAgent.findDevice.location.columns.battery'),
      key: 'battery',
      width: 116,
      // 「90%（充电中）」别在括号中间折行。
      render: (_, location) => <span style={{ whiteSpace: 'nowrap' }}>{batteryText(location)}</span>,
    },
  ]

  const locationBlock = () => {
    if (!history && historyLoading) {
      return <Skeleton active paragraph={{ rows: 3 }} />
    }
    if (!history) {
      return historyError ? (
        <Alert
          type="error"
          showIcon
          message={historyError}
          action={<Button size="small" onClick={() => void loadHistory(days)}>{t('common.retry')}</Button>}
        />
      ) : null
    }
    return (
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        {historyError ? <Alert type="error" showIcon message={historyError} /> : null}
        {latest ? (
          <Descriptions bordered size="small" column={columns} styles={LABEL_NOWRAP}>
            <Descriptions.Item label={t('deviceAgent.findDevice.location.latestAt')} span={2}>
              <Space size={8} wrap>
                <span>{formatDeviceAgentDateTime(getDeviceAgentLocationTime(latest))}</span>
                {locationReasonTag(latest)}
              </Space>
            </Descriptions.Item>
            <Descriptions.Item label={t('deviceAgent.findDevice.location.position')} span={2}>
              {coordinateText(latest)}
            </Descriptions.Item>
            {/* 最新一条没取到坐标时，告诉人地图上那个点是什么时候的。 */}
            {latestPoint && (latest.latitude === null || latest.longitude === null) ? (
              <Descriptions.Item label={t('deviceAgent.findDevice.location.lastKnown')} span={2}>
                {t('deviceAgent.findDevice.location.lastKnownValue', {
                  at: formatDeviceAgentDateTime(latestPoint.at),
                  latitude: formatCoordinate(latestPoint.latitude),
                  longitude: formatCoordinate(latestPoint.longitude),
                })}
              </Descriptions.Item>
            ) : null}
            <Descriptions.Item label={t('deviceAgent.findDevice.location.provider')}>{latest.provider || EMPTY_VALUE}</Descriptions.Item>
            <Descriptions.Item label={t('deviceAgent.findDevice.location.battery')}>{batteryText(latest)}</Descriptions.Item>
            <Descriptions.Item label={t('deviceAgent.findDevice.location.wifi')}>
              <span style={{ overflowWrap: 'anywhere' }}>{wifiText(latest)}</span>
            </Descriptions.Item>
            <Descriptions.Item label={t('deviceAgent.findDevice.location.clientIp')}>{latest.clientIp || EMPTY_VALUE}</Descriptions.Item>
            <Descriptions.Item label={t('deviceAgent.findDevice.location.lastHeartbeat')} span={2}>
              {formatDeviceAgentDateTime(history.lastHeartbeatAtUtc)}
            </Descriptions.Item>
          </Descriptions>
        ) : null}

        {noCoordinatesReason ? (
          <Alert
            type="info"
            showIcon
            message={noCoordinatesReason === 'noRecords'
              ? t('deviceAgent.findDevice.location.empty', { days })
              : t('deviceAgent.findDevice.location.noCoordinatesTitle')}
            description={noCoordinatesReason === 'noRecords'
              ? t('deviceAgent.findDevice.location.emptyHint')
              : locationErrorText(latest?.errorCode ?? null) ?? t('deviceAgent.findDevice.location.noCoordinatesUnknown')}
          />
        ) : mapVisible ? (
          <Suspense fallback={<Skeleton active paragraph={{ rows: 6 }} />}>
            <DeviceLocationMap
              points={mapPoints}
              ariaLabel={t('deviceAgent.findDevice.location.mapAria')}
              loadFailedText={t('deviceAgent.findDevice.location.mapLoadFailed')}
              tileLoadFailedText={t('deviceAgent.findDevice.location.mapTileLoadFailed')}
            />
          </Suspense>
        ) : (
          <Space size={8} wrap>
            <Button size="small" icon={<EnvironmentOutlined />} onClick={() => setMapVisible(true)}>
              {t('deviceAgent.findDevice.location.showMap')}
            </Button>
            <Typography.Text type="secondary">{t('deviceAgent.findDevice.location.showMapHint')}</Typography.Text>
          </Space>
        )}

        {items.length > 0 ? (
          <div ref={locationTableRef}>
            <MeasuredTable<DeviceAgentLocation>
              metricId="pos-admin.device-agent.locations"
              rowKey="id"
              size="small"
              columns={locationColumns}
              dataSource={items}
              loading={historyLoading}
              scroll={{ x: 560 }}
              onRow={(location) => (location.id === highlightedLocationId
                ? { style: { background: token.colorPrimaryBg } }
                : {})}
              pagination={{
                current: locationPage,
                onChange: setLocationPage,
                pageSize: LOCATION_PAGE_SIZE,
                hideOnSinglePage: true,
                showSizeChanger: false,
                size: 'small',
              }}
            />
          </div>
        ) : null}
      </Space>
    )
  }

  return (
    <Space direction="vertical" size={12} style={{ width: '100%' }}>
      <Descriptions
        bordered
        size="small"
        column={1}
        styles={LABEL_NOWRAP}
        title={t('deviceAgent.findDevice.title')}
        extra={(
          <Space size={4} wrap>
            {canFindDevice ? (
              <>
                {actionButton('locate')}
                {actionButton('ring')}
                {actionButton('stop_ring')}
              </>
            ) : null}
            {canTakePhoto ? photoButton() : null}
            {/* 刷新：指令状态、响铃状态和位置记录一起重读。抽屉盖住了页面顶上的刷新，所以这里单放一个。 */}
            <Tooltip title={t('deviceAgent.findDevice.refreshHint')}>
              <Button
                size="small"
                icon={<ReloadOutlined />}
                loading={refreshing}
                aria-label={t('common.refresh')}
                onClick={() => void refresh()}
              />
            </Tooltip>
          </Space>
        )}
      >
        <Descriptions.Item label={t('deviceAgent.findDevice.ability')}>{statusText()}</Descriptions.Item>
        {device.findDeviceReporting || sound || wakeChannel ? (
          <>
            <Descriptions.Item label={t('deviceAgent.findDevice.delivery')}>
              <Space size={8} wrap>
                <Typography.Text type={delivery === 'instant' ? 'success' : undefined}>
                  {t(delivery === 'instant' ? 'deviceAgent.findDevice.deliveryInstant' : 'deviceAgent.findDevice.deliveryNextSync')}
                </Typography.Text>
                {wakeChannel?.state ? (
                  <Typography.Text type="secondary">
                    {t('deviceAgent.findDevice.wakeChannelLine', {
                      state: knownText(wakeChannel.state, DEVICE_AGENT_WAKE_CHANNEL_STATES, 'wakeChannel'),
                      at: formatDeviceAgentDateTime(wakeChannel.lastOkAtMs),
                    })}
                  </Typography.Text>
                ) : null}
              </Space>
            </Descriptions.Item>
            <Descriptions.Item label={t('deviceAgent.findDevice.dnd')}>
              {silentDnd ? (
                <Typography.Text type="danger">{t('deviceAgent.findDevice.dndSilentWarning')}</Typography.Text>
              ) : sound ? (
                knownText(sound.dnd, DEVICE_AGENT_DND_VALUES, 'dndValue')
              ) : (
                <Typography.Text type="secondary">{t('deviceAgent.findDevice.notReported')}</Typography.Text>
              )}
            </Descriptions.Item>
            <Descriptions.Item label={t('deviceAgent.findDevice.ringLabel')}>{ringText()}</Descriptions.Item>
          </>
        ) : null}
        <Descriptions.Item label={t('deviceAgent.findDevice.latest')}>
          {latestCommand ? commandBlock(latestCommand) : (
            <Typography.Text type="secondary">{t('deviceAgent.findDevice.none')}</Typography.Text>
          )}
        </Descriptions.Item>
        {/* 远程拍照：有权限、或这台在拍照范围 / 已在上报相机状态时才显示能力行，免得没开拍照的门店多一行无关说明。 */}
        {canTakePhoto || device.photoInScope || device.photoReporting ? (
          <Descriptions.Item label={t('deviceAgent.photo.label')}>{photoAbilityText()}</Descriptions.Item>
        ) : null}
        {latestPhotoCommand || canTakePhoto ? (
          <Descriptions.Item label={t('deviceAgent.photo.latest')}>
            {latestPhotoCommand ? photoCommandBlock(latestPhotoCommand) : (
              <Typography.Text type="secondary">{t('deviceAgent.photo.none')}</Typography.Text>
            )}
          </Descriptions.Item>
        ) : null}
      </Descriptions>

      {/* 远程照片：只有 ViewPhoto 权限才渲染这一块、才请求照片列表。
          组件与设备管家页同一个 chunk（约 5 KB gzip）：单独 lazy 会让页面 chunk 被它静态引用而失去页面级入口。
          换平板时整块重建（key）：照片列表、已展开的组、取图缓存都不沿用上一台的。 */}
      {canViewPhoto ? (
        <RemotePhotosSection
          key={device.deviceId}
          device={device}
          refreshToken={photosRefreshToken}
          locationItems={canViewLocation && history ? items : null}
          onShowLocation={showPhotoLocation}
          onOpenAudit={onOpenPhotoAudit}
        />
      ) : null}

      {/* 位置：只有 ViewLocation 权限才请求和显示（地图、坐标、Wi-Fi、公网 IP 都算位置信息）。 */}
      {canViewLocation ? (
        <Descriptions
          size="small"
          column={1}
          title={t('deviceAgent.findDevice.location.title')}
          extra={(
            <Select
              size="small"
              value={days}
              onChange={(value) => {
                setDays(value)
                setLocationPage(1)
                setHighlightedLocationId(null)
              }}
              style={{ width: 120 }}
              aria-label={t('deviceAgent.findDevice.location.daysLabel')}
              options={LOCATION_DAY_OPTIONS.map((value) => ({
                value,
                label: t(`deviceAgent.findDevice.location.daysOptions.${value}`),
              }))}
            />
          )}
        >
          <Descriptions.Item>
            <div style={{ width: '100%' }}>{locationBlock()}</div>
          </Descriptions.Item>
        </Descriptions>
      ) : null}

      <Modal
        open={ringConfirmOpen}
        title={t('deviceAgent.findDevice.ringConfirmTitle')}
        okText={t('deviceAgent.findDevice.ringConfirmOk')}
        okButtonProps={{ danger: true }}
        cancelText={t('common.cancel')}
        confirmLoading={acting === 'ring'}
        onOk={() => void runCommand('ring')}
        onCancel={() => {
          if (acting !== 'ring') {
            setRingConfirmOpen(false)
          }
        }}
        destroyOnHidden
      >
        <Space direction="vertical" size={8} style={{ width: '100%' }}>
          <span>{t('deviceAgent.findDevice.ringConfirmContent', { store: storeLabel, device: deviceText })}</span>
          <Typography.Text strong>{t('deviceAgent.findDevice.ringConfirmCashier')}</Typography.Text>
          <Typography.Text type="secondary">{t('deviceAgent.findDevice.ringConfirmStop')}</Typography.Text>
          <Typography.Text type="secondary">
            {t(delivery === 'instant' ? 'deviceAgent.findDevice.ringConfirmInstant' : 'deviceAgent.findDevice.ringConfirmNextSync')}
          </Typography.Text>
          {silentDnd ? <Alert type="warning" showIcon message={t('deviceAgent.findDevice.dndSilentWarning')} /> : null}
        </Space>
      </Modal>

      {canTakePhoto ? (
        <TakePhotoModal
          open={photoConfirmOpen}
          device={device}
          storeLabel={storeLabel}
          deviceText={deviceText}
          delivery={delivery}
          noticeAfterCapture={photoNoticeAfterCapture}
          onClose={() => setPhotoConfirmOpen(false)}
          onTaken={(updated) => {
            onDeviceUpdated(updated)
            setPhotoConfirmOpen(false)
            message.success(t('deviceAgent.photo.success'))
            setPhotosRefreshToken((value) => value + 1)
          }}
          onRejected={() => void onReloadDevices()}
        />
      ) : null}
    </Space>
  )
}
