import { DeleteOutlined, DownloadOutlined, FileSearchOutlined, LockOutlined, PictureOutlined, UnlockOutlined } from '@ant-design/icons'
import { Alert, Button, Descriptions, Form, Input, List, Modal, Select, Skeleton, Space, Spin, Tag, Tooltip, Typography, message, theme } from 'antd'
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  DEVICE_AGENT_DEFAULT_PHOTO_DAYS,
  deleteDeviceAgentPhoto,
  downloadDeviceAgentPhoto,
  getDeviceAgentPhotoBlob,
  getDeviceAgentPhotos,
  holdDeviceAgentPhoto,
  unholdDeviceAgentPhoto,
} from '../../../services/deviceAgentService'
import type {
  DeviceAgentDevice,
  DeviceAgentLocation,
  DeviceAgentPhoto,
  DeviceAgentPhotoGroup,
  DeviceAgentPhotoList,
} from '../../../types/deviceAgent'
import { EMPTY_VALUE, formatDeviceAgentDateTime } from './cells'
import { getDeviceAgentErrorCode, getDeviceAgentLocationTime, resolveDeviceAgentErrorMessage } from './logic'
import {
  DEVICE_AGENT_PHOTO_ACTION_ERROR_CODES,
  DEVICE_AGENT_PHOTO_ACTION_REASON_MAX_LENGTH,
  DEVICE_AGENT_PHOTO_ACTION_REASON_MIN_LENGTH,
  DEVICE_AGENT_PHOTO_OUTCOME_COLORS,
  buildDeviceAgentPhotoFileName,
  checkDeviceAgentPhotoActionReason,
  createDeviceAgentPhotoImageCache,
  describeDeviceAgentPhotoSummary,
  findDeviceAgentPhotoLocation,
  formatDeviceAgentPhotoAuditActor,
  formatDeviceAgentPhotoLensStatus,
  formatDeviceAgentPhotoReasonCode,
  formatDeviceAgentPhotoRequester,
  getDeviceAgentPhotoCommandSummary,
  getDeviceAgentPhotoGroupTime,
  getDeviceAgentPhotoImageError,
  getDeviceAgentPhotoSlots,
  pickDeviceAgentPhotoAuditDays,
  replaceDeviceAgentPhoto,
  type DeviceAgentPhotoAuditOpenOptions,
  type DeviceAgentPhotoImageCache,
  type DeviceAgentPhotoSlot,
} from './photoLogic'

const LABEL_NOWRAP = { label: { whiteSpace: 'nowrap' as const } }
const PHOTO_DAY_OPTIONS = [7, 30, 90]
const GROUP_PAGE_SIZE = 5
const TILE_WIDTH = 128
const TILE_HEIGHT = 96

type PhotoAction = 'hold' | 'unhold' | 'delete'

interface PhotoRef {
  photoId: string
  commandId: number
}

interface RemotePhotosSectionProps {
  device: DeviceAgentDevice
  /** 变了就重读照片列表（下达拍照后、点刷新时）。 */
  refreshToken: number
  /** 已加载的位置记录；没有 ViewLocation 权限或还没加载时为 null，此时不显示拍照前后的位置。 */
  locationItems: readonly DeviceAgentLocation[] | null
  /** 点「在位置记录中查看」：让位置表格翻到那一条并高亮。 */
  onShowLocation: (location: DeviceAgentLocation) => void
  /** 点某组的「审计」：打开页面层的拍照审计抽屉并预填这条指令号；不传就不显示这个链接。 */
  onOpenAudit?: (options: DeviceAgentPhotoAuditOpenOptions) => void
}

function findPhoto(list: DeviceAgentPhotoList | null, ref: PhotoRef | null) {
  if (!list || !ref) {
    return null
  }
  const group = list.groups.find((item) => item.commandId === ref.commandId)
  const photo = group?.photos.find((item) => item.photoId === ref.photoId)
  return group && photo ? { group, photo } : null
}

function availablePhotoIds(list: DeviceAgentPhotoList) {
  return list.groups.flatMap((group) => group.photos.filter((photo) => photo.state === 'AVAILABLE').map((photo) => photo.photoId))
}

/**
 * 「远程照片」小节：只给有 ViewPhoto 权限的人渲染（没有权限不挂载，也就不请求照片列表）。
 * 照片不自动加载：每取一张图主后台都记一条「查看」，所以要人点「显示照片」才取；
 * 取到的字节只以 blob: 地址存在内存里，缩略图和大图共用一份，刷新后不在列表里的、卸载时全部 revoke。
 */
export default function RemotePhotosSection({
  device,
  refreshToken,
  locationItems,
  onShowLocation,
  onOpenAudit,
}: RemotePhotosSectionProps) {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const deviceId = device.deviceId

  const [days, setDays] = useState(DEVICE_AGENT_DEFAULT_PHOTO_DAYS)
  const [list, setList] = useState<DeviceAgentPhotoList | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [page, setPage] = useState(1)
  // 点过「显示照片」的组：刷新后新传上来的照片也自动取。
  const [openedGroups, setOpenedGroups] = useState<ReadonlySet<number>>(() => new Set())
  const [preview, setPreview] = useState<PhotoRef | null>(null)
  const [reasonTarget, setReasonTarget] = useState<(PhotoRef & { action: PhotoAction }) | null>(null)
  const [reason, setReason] = useState('')
  const [reasonTouched, setReasonTouched] = useState(false)
  const [actionSubmitting, setActionSubmitting] = useState(false)
  const [downloadTarget, setDownloadTarget] = useState<(PhotoRef & { lens: DeviceAgentPhoto['lens'] }) | null>(null)
  const [downloading, setDownloading] = useState(false)
  const [cache, setCache] = useState<DeviceAgentPhotoImageCache | null>(null)
  // 缓存里的图取到 / 失败 / 释放后加一，让界面重画。
  const [, setCacheVersion] = useState(0)
  // 关键并发处理：换天数、连点刷新时只认最后一次请求的结果。
  const listRequestIdRef = useRef(0)

  // 取图缓存跟着组件的生命周期走：卸载时中止在途请求、释放全部 blob: 地址（StrictMode 下先建后拆再建也安全）。
  useEffect(() => {
    const created = createDeviceAgentPhotoImageCache({
      fetchBlob: (photoId, signal) => getDeviceAgentPhotoBlob(photoId, signal),
      onChange: () => setCacheVersion((value) => value + 1),
    })
    setCache(created)
    return () => {
      created.dispose()
      // 抽屉关掉、换平板：还在路上的列表请求作废。
      listRequestIdRef.current += 1
    }
  }, [])

  const actionErrorMessages = useMemo(
    () => Object.fromEntries(DEVICE_AGENT_PHOTO_ACTION_ERROR_CODES.map((code) => [code, t(`deviceAgent.errors.${code}`)])),
    [t],
  )

  const loadPhotos = useCallback(async (requestedDays: number) => {
    const requestId = listRequestIdRef.current + 1
    listRequestIdRef.current = requestId
    setLoading(true)
    try {
      const loaded = await getDeviceAgentPhotos(deviceId, requestedDays)
      if (listRequestIdRef.current !== requestId) {
        return
      }
      setList(loaded)
      setLoadError(null)
    } catch (error) {
      if (listRequestIdRef.current !== requestId) {
        return
      }
      console.error('Load device agent photos failed', error)
      setLoadError(resolveDeviceAgentErrorMessage(error, t('deviceAgent.photo.list.loadFailed'), {
        DEVICE_AGENT_DEVICE_NOT_FOUND: t('deviceAgent.errors.DEVICE_AGENT_DEVICE_NOT_FOUND'),
      }))
    } finally {
      if (listRequestIdRef.current === requestId) {
        setLoading(false)
      }
    }
  }, [deviceId, t])

  useEffect(() => {
    void loadPhotos(days)
  }, [days, loadPhotos, refreshToken])

  // 列表换了：只留新列表里还能看的照片的 blob: 地址（已删、已过期、超出天数的释放掉），已展开的组把新到的照片取上来。
  useEffect(() => {
    if (!cache || !list) {
      return
    }
    cache.retain(availablePhotoIds(list))
    for (const group of list.groups) {
      if (!openedGroups.has(group.commandId)) {
        continue
      }
      for (const photo of group.photos) {
        if (photo.state === 'AVAILABLE') {
          void cache.load(photo.photoId)
        }
      }
    }
  }, [cache, list, openedGroups])

  const previewTarget = findPhoto(list, preview)
  const previewImage = previewTarget ? cache?.get(previewTarget.photo.photoId) : undefined
  const reasonPhoto = findPhoto(list, reasonTarget)
  const reasonIssue = checkDeviceAgentPhotoActionReason(reason)

  const openGroup = (commandId: number) => {
    setOpenedGroups((current) => new Set(current).add(commandId))
  }

  const openReasonModal = (photo: DeviceAgentPhoto, action: PhotoAction) => {
    setReason('')
    setReasonTouched(false)
    setReasonTarget({ photoId: photo.photoId, commandId: photo.commandId, action })
  }

  const submitReason = async () => {
    if (!reasonTarget || reasonIssue) {
      setReasonTouched(true)
      return
    }
    const { action, photoId } = reasonTarget
    setActionSubmitting(true)
    try {
      let updated: DeviceAgentPhoto
      if (action === 'hold') {
        updated = await holdDeviceAgentPhoto(photoId, reason)
      } else if (action === 'unhold') {
        updated = await unholdDeviceAgentPhoto(photoId, reason)
      } else {
        updated = await deleteDeviceAgentPhoto(photoId, reason)
      }
      setList((current) => (current ? { ...current, groups: replaceDeviceAgentPhoto(current.groups, updated) } : current))
      if (updated.state !== 'AVAILABLE') {
        // 删掉了：这张的字节立刻从内存释放，大图也关掉。
        cache?.remove(photoId)
        setPreview((current) => (current?.photoId === photoId ? null : current))
      }
      setReasonTarget(null)
      message.success(t(`deviceAgent.photo.list.success.${action}`))
    } catch (error) {
      console.error('Device agent photo action failed', action, error)
      message.error(resolveDeviceAgentErrorMessage(error, t('deviceAgent.photo.list.actionFailed'), actionErrorMessages))
      const code = getDeviceAgentErrorCode(error)
      if (code === 'DEVICE_AGENT_PHOTO_NOT_FOUND' || code === 'DEVICE_AGENT_PHOTO_HELD') {
        // 页面上的照片状态旧了（别人刚删 / 刚保全）：关掉弹窗、重读列表。
        setReasonTarget(null)
        void loadPhotos(days)
      }
    } finally {
      setActionSubmitting(false)
    }
  }

  const confirmDownload = async () => {
    if (!downloadTarget) {
      return
    }
    setDownloading(true)
    try {
      // 下载单独再取一次（带 download=1），主后台据此记一条「下载」；不拿缩略图的 blob 代替。
      const blob = await downloadDeviceAgentPhoto(downloadTarget.photoId)
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = buildDeviceAgentPhotoFileName(deviceId, downloadTarget.commandId, downloadTarget.lens)
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      URL.revokeObjectURL(url)
      setDownloadTarget(null)
    } catch (error) {
      console.error('Device agent photo download failed', error)
      const imageError = getDeviceAgentPhotoImageError(error)
      if (imageError === 'gone') {
        message.error(t('deviceAgent.photo.list.imageError.gone'))
        setDownloadTarget(null)
        void loadPhotos(days)
      } else {
        message.error(resolveDeviceAgentErrorMessage(error, t('deviceAgent.photo.list.downloadFailed'), actionErrorMessages))
      }
    } finally {
      setDownloading(false)
    }
  }

  const tileStyle: CSSProperties = {
    width: TILE_WIDTH,
    height: TILE_HEIGHT,
    borderRadius: token.borderRadiusSM,
    border: `1px solid ${token.colorBorderSecondary}`,
    background: token.colorFillQuaternary,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    textAlign: 'center',
    padding: 4,
  }
  const smallText: CSSProperties = { fontSize: token.fontSizeSM }

  const wifiText = (location: DeviceAgentLocation) => {
    if (!location.wifiSsid && !location.wifiBssid) {
      return t('deviceAgent.findDevice.location.wifiNone')
    }
    return [location.wifiSsid, location.wifiBssid ? `(${location.wifiBssid})` : null].filter(Boolean).join(' ')
  }

  const reasonText = (group: DeviceAgentPhotoGroup) => {
    const label = formatDeviceAgentPhotoReasonCode(group.reasonCode, t) ?? EMPTY_VALUE
    return group.reasonNote
      ? t('deviceAgent.photo.list.reasonWithNote', { reason: label, note: group.reasonNote })
      : t('deviceAgent.photo.list.reasonLine', { reason: label })
  }

  const photoImage = (photo: DeviceAgentPhoto, opened: boolean): ReactNode => {
    if (photo.state !== 'AVAILABLE') {
      return (
        <Space direction="vertical" size={2} align="center">
          <Tag style={{ marginInlineEnd: 0 }}>{t(`deviceAgent.photo.list.state.${photo.state}`)}</Tag>
          {photo.removedAtUtc ? (
            <Typography.Text type="secondary" style={smallText}>
              {t('deviceAgent.photo.list.removedAt', { at: formatDeviceAgentDateTime(photo.removedAtUtc) })}
            </Typography.Text>
          ) : null}
        </Space>
      )
    }
    if (!opened) {
      return <PictureOutlined style={{ fontSize: 24, color: token.colorTextQuaternary }} aria-hidden />
    }
    const image = cache?.get(photo.photoId)
    if (!image || image.status === 'loading') {
      return <Spin size="small" />
    }
    if (image.status === 'error') {
      return (
        <Space direction="vertical" size={4} align="center">
          <Typography.Text type="danger" style={smallText}>{t(`deviceAgent.photo.list.imageError.${image.error}`)}</Typography.Text>
          {image.error === 'gone' ? null : (
            <Button size="small" onClick={() => void cache?.load(photo.photoId, { retry: true })}>{t('common.retry')}</Button>
          )}
        </Space>
      )
    }
    const lensLabel = t(`deviceAgent.photo.lens.${photo.lens}`)
    return (
      <button
        type="button"
        onClick={() => setPreview({ photoId: photo.photoId, commandId: photo.commandId })}
        aria-label={`${t('deviceAgent.photo.list.openPreview')} · ${lensLabel}`}
        style={{ padding: 0, margin: -4, border: 0, background: 'none', cursor: 'zoom-in', width: TILE_WIDTH, height: TILE_HEIGHT }}
      >
        <img
          src={image.url}
          alt={lensLabel}
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
        />
      </button>
    )
  }

  const photoActions = (photo: DeviceAgentPhoto) => {
    if (photo.state !== 'AVAILABLE') {
      return null
    }
    const deleteButton = (
      <Button
        size="small"
        type="text"
        danger
        icon={<DeleteOutlined />}
        disabled={photo.held}
        aria-label={t('deviceAgent.photo.list.actions.delete')}
        onClick={() => openReasonModal(photo, 'delete')}
      />
    )
    return (
      <Space size={0}>
        <Tooltip title={t('deviceAgent.photo.list.actions.download')}>
          <Button
            size="small"
            type="text"
            icon={<DownloadOutlined />}
            aria-label={t('deviceAgent.photo.list.actions.download')}
            onClick={() => setDownloadTarget({ photoId: photo.photoId, commandId: photo.commandId, lens: photo.lens })}
          />
        </Tooltip>
        <Tooltip title={t(photo.held ? 'deviceAgent.photo.list.actions.unhold' : 'deviceAgent.photo.list.actions.hold')}>
          <Button
            size="small"
            type="text"
            icon={photo.held ? <UnlockOutlined /> : <LockOutlined />}
            aria-label={t(photo.held ? 'deviceAgent.photo.list.actions.unhold' : 'deviceAgent.photo.list.actions.hold')}
            onClick={() => openReasonModal(photo, photo.held ? 'unhold' : 'hold')}
          />
        </Tooltip>
        {/* 保全中的照片不能删：按钮置灰，悬停说明先取消保全。 */}
        <Tooltip title={photo.held ? t('deviceAgent.photo.list.deleteHeldHint') : t('deviceAgent.photo.list.actions.delete')}>
          {deleteButton}
        </Tooltip>
      </Space>
    )
  }

  const slotBlock = (slot: DeviceAgentPhotoSlot, opened: boolean) => {
    const lensLabel = t(`deviceAgent.photo.lens.${slot.lens}`)
    const photo = slot.kind === 'photo' ? slot.photo : null
    let body: ReactNode
    if (photo) {
      body = photoImage(photo, opened)
    } else if (slot.kind === 'notCaptured' && slot.result) {
      body = (
        <Typography.Text type="warning" style={smallText}>
          {t('deviceAgent.photo.list.slot.notCaptured', {
            reason: formatDeviceAgentPhotoLensStatus(slot.result.status, slot.result.raw, t),
          })}
        </Typography.Text>
      )
    } else if (slot.kind === 'awaitingUpload') {
      body = <Typography.Text style={smallText}>{t('deviceAgent.photo.list.slot.awaitingUpload')}</Typography.Text>
    } else if (slot.kind === 'noCamera') {
      body = <Typography.Text type="secondary" style={smallText}>{t('deviceAgent.photo.list.slot.noCamera')}</Typography.Text>
    } else {
      body = <Typography.Text type="secondary" style={smallText}>{t('deviceAgent.photo.list.slot.none')}</Typography.Text>
    }
    return (
      <div key={slot.lens} style={{ width: TILE_WIDTH }}>
        <Space size={4} wrap style={{ marginBottom: 4 }}>
          <Typography.Text type="secondary" style={smallText}>{lensLabel}</Typography.Text>
          {photo?.isDark ? (
            <Tooltip title={t('deviceAgent.photo.darkHint')}>
              <Tag color="gold" style={{ marginInlineEnd: 0 }}>{t('deviceAgent.photo.dark')}</Tag>
            </Tooltip>
          ) : null}
          {photo?.held ? (
            <Tooltip
              title={t('deviceAgent.photo.list.heldLine', {
                // 丢失模式自动拍的照片由系统保全（heldBy = system），显示成「系统」。
                by: formatDeviceAgentPhotoAuditActor(photo.heldBy, t) ?? EMPTY_VALUE,
                at: formatDeviceAgentDateTime(photo.heldAtUtc),
                reason: photo.holdReason || EMPTY_VALUE,
              })}
            >
              <Tag color="purple" style={{ marginInlineEnd: 0 }}>{t('deviceAgent.photo.list.held')}</Tag>
            </Tooltip>
          ) : null}
        </Space>
        <div style={tileStyle}>{body}</div>
        {photo && photo.state === 'AVAILABLE' ? (
          <>
            {photo.held ? null : (
              <Typography.Text type="secondary" style={{ ...smallText, display: 'block', marginTop: 4 }}>
                {t('deviceAgent.photo.list.expiresAt', { at: formatDeviceAgentDateTime(photo.expiresAtUtc) })}
              </Typography.Text>
            )}
            {photoActions(photo)}
          </>
        ) : null}
      </div>
    )
  }

  const groupBlock = (group: DeviceAgentPhotoGroup) => {
    const summary = getDeviceAgentPhotoCommandSummary(group, group.photos.length)
    const text = describeDeviceAgentPhotoSummary(summary, t, { lensIssues: false })
    const groupTime = getDeviceAgentPhotoGroupTime(group)
    const opened = openedGroups.has(group.commandId)
    const hasAvailable = group.photos.some((photo) => photo.state === 'AVAILABLE')
    const location = locationItems ? findDeviceAgentPhotoLocation(locationItems, groupTime) : null
    return (
      <Space direction="vertical" size={6} style={{ width: '100%' }}>
        <Space size={8} wrap>
          <Typography.Text strong>{formatDeviceAgentDateTime(groupTime)}</Typography.Text>
          <Tag color={DEVICE_AGENT_PHOTO_OUTCOME_COLORS[summary.outcome]} style={{ marginInlineEnd: 0 }}>{text.headline}</Tag>
          <Typography.Text type="secondary">
            {t('deviceAgent.photo.requestedLine', {
              by: formatDeviceAgentPhotoRequester(group.requestedBy, t) ?? EMPTY_VALUE,
              at: formatDeviceAgentDateTime(group.requestedAtUtc),
            })}
          </Typography.Text>
          {/* 这条指令的全部审计（下达、上传、查看、下载、保全、删除）：天数取盖得住下达时间的最小选项。 */}
          {onOpenAudit ? (
            <Button
              size="small"
              type="link"
              icon={<FileSearchOutlined />}
              style={{ paddingInline: 0 }}
              onClick={() => onOpenAudit({
                commandId: group.commandId,
                days: pickDeviceAgentPhotoAuditDays(group.requestedAtUtc),
              })}
            >
              {t('deviceAgent.photoAudit.groupLink')}
            </Button>
          ) : null}
        </Space>
        <Typography.Text style={{ overflowWrap: 'anywhere' }}>{reasonText(group)}</Typography.Text>
        <Space size={[12, 2]} wrap>
          <Typography.Text type="secondary">{t('deviceAgent.photo.list.store', { store: group.storeCode || EMPTY_VALUE })}</Typography.Text>
          <Typography.Text type="secondary" style={{ overflowWrap: 'anywhere' }}>
            {group.viewCount > 0
              ? t('deviceAgent.photo.list.views', { count: group.viewCount, viewers: group.viewers.join(', ') || EMPTY_VALUE })
              : t('deviceAgent.photo.list.viewsNone')}
          </Typography.Text>
        </Space>
        {/* 拍照前后 15 分钟内最近的位置记录：只在有 ViewLocation 权限、且位置记录已加载时显示。 */}
        {locationItems ? (
          location ? (
            <Space size={8} wrap>
              <Typography.Text type="secondary" style={{ overflowWrap: 'anywhere' }}>
                {t('deviceAgent.photo.list.location', {
                  wifi: wifiText(location),
                  at: formatDeviceAgentDateTime(getDeviceAgentLocationTime(location)),
                })}
              </Typography.Text>
              <Button size="small" type="link" style={{ paddingInline: 0 }} onClick={() => onShowLocation(location)}>
                {t('deviceAgent.photo.list.showLocation')}
              </Button>
            </Space>
          ) : (
            <Typography.Text type="secondary">{t('deviceAgent.photo.list.locationNone')}</Typography.Text>
          )
        ) : null}
        {text.details.map((line) => (
          <Typography.Text key={line} type="secondary" style={{ overflowWrap: 'anywhere' }}>{line}</Typography.Text>
        ))}
        <Space size={16} wrap align="start">
          {getDeviceAgentPhotoSlots(group).map((slot) => slotBlock(slot, opened))}
        </Space>
        {hasAvailable && !opened ? (
          <Space size={8} wrap>
            <Button size="small" icon={<PictureOutlined />} onClick={() => openGroup(group.commandId)}>
              {t('deviceAgent.photo.list.show')}
            </Button>
            <Typography.Text type="secondary">{t('deviceAgent.photo.list.showHint')}</Typography.Text>
          </Space>
        ) : null}
      </Space>
    )
  }

  const listBlock = () => {
    if (!list && loading) {
      return <Skeleton active paragraph={{ rows: 3 }} />
    }
    if (!list) {
      return loadError ? (
        <Alert
          type="error"
          showIcon
          message={loadError}
          action={<Button size="small" onClick={() => void loadPhotos(days)}>{t('common.retry')}</Button>}
        />
      ) : null
    }
    return (
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        {loadError ? <Alert type="error" showIcon message={loadError} /> : null}
        <Typography.Text type="secondary">{t('deviceAgent.photo.list.retention', { days: list.retentionDays })}</Typography.Text>
        {list.groups.length === 0 ? (
          <Typography.Text type="secondary">{t('deviceAgent.photo.list.empty', { days })}</Typography.Text>
        ) : (
          <List<DeviceAgentPhotoGroup>
            size="small"
            bordered
            loading={loading}
            dataSource={list.groups}
            rowKey="commandId"
            renderItem={(group) => <List.Item>{groupBlock(group)}</List.Item>}
            pagination={list.groups.length > GROUP_PAGE_SIZE ? {
              current: page,
              onChange: setPage,
              pageSize: GROUP_PAGE_SIZE,
              size: 'small',
              showSizeChanger: false,
            } : false}
          />
        )}
      </Space>
    )
  }

  const reasonError = reasonIssue && reasonTouched
    ? t(reasonIssue === 'tooShort' ? 'deviceAgent.photo.list.reasonModal.tooShort' : 'deviceAgent.photo.list.reasonModal.tooLong', {
        min: DEVICE_AGENT_PHOTO_ACTION_REASON_MIN_LENGTH,
        max: DEVICE_AGENT_PHOTO_ACTION_REASON_MAX_LENGTH,
      })
    : null
  const reasonAction = reasonTarget?.action ?? 'hold'

  return (
    <>
      <Descriptions
        size="small"
        column={1}
        styles={LABEL_NOWRAP}
        title={t('deviceAgent.photo.list.title')}
        extra={(
          <Select
            size="small"
            value={days}
            onChange={(value) => {
              setDays(value)
              setPage(1)
            }}
            style={{ width: 120 }}
            aria-label={t('deviceAgent.photo.list.daysLabel')}
            options={PHOTO_DAY_OPTIONS.map((value) => ({
              value,
              label: t(`deviceAgent.photo.list.daysOptions.${value}`),
            }))}
          />
        )}
      >
        <Descriptions.Item>
          <div style={{ width: '100%' }}>{listBlock()}</div>
        </Descriptions.Item>
      </Descriptions>

      {/* 大图：直接用缩略图取到的 blob: 地址，不再请求。 */}
      <Modal
        open={Boolean(previewTarget)}
        title={previewTarget ? t('deviceAgent.photo.list.previewTitle', {
          lens: t(`deviceAgent.photo.lens.${previewTarget.photo.lens}`),
          at: formatDeviceAgentDateTime(previewTarget.photo.capturedAtUtc ?? previewTarget.photo.receivedAtUtc),
        }) : null}
        width={760}
        onCancel={() => setPreview(null)}
        footer={previewTarget ? (
          <Space>
            <Button
              icon={<DownloadOutlined />}
              onClick={() => setDownloadTarget({
                photoId: previewTarget.photo.photoId,
                commandId: previewTarget.photo.commandId,
                lens: previewTarget.photo.lens,
              })}
            >
              {t('deviceAgent.photo.list.actions.download')}
            </Button>
            <Button type="primary" onClick={() => setPreview(null)}>{t('common.close')}</Button>
          </Space>
        ) : null}
        destroyOnHidden
      >
        {previewTarget ? (
          <Space direction="vertical" size={8} style={{ width: '100%' }}>
            {previewImage?.status === 'loaded' ? (
              <img
                src={previewImage.url}
                alt={t(`deviceAgent.photo.lens.${previewTarget.photo.lens}`)}
                style={{ display: 'block', maxWidth: '100%', maxHeight: '70vh', margin: '0 auto' }}
              />
            ) : (
              <Typography.Text type="secondary">{t('deviceAgent.photo.list.imageError.gone')}</Typography.Text>
            )}
            {previewTarget.photo.width && previewTarget.photo.height ? (
              <Typography.Text type="secondary">
                {t('deviceAgent.photo.list.size', {
                  width: previewTarget.photo.width,
                  height: previewTarget.photo.height,
                  kb: previewTarget.photo.bytes === null ? EMPTY_VALUE : Math.max(1, Math.round(previewTarget.photo.bytes / 1024)),
                })}
              </Typography.Text>
            ) : null}
            {previewTarget.photo.isDark ? (
              <Typography.Text type="warning">{`${t('deviceAgent.photo.dark')}：${t('deviceAgent.photo.darkHint')}`}</Typography.Text>
            ) : null}
          </Space>
        ) : null}
      </Modal>

      {/* 保全 / 取消保全 / 删除：都要写理由（4–200 字），记进审计。 */}
      <Modal
        open={Boolean(reasonTarget && reasonPhoto)}
        title={t(`deviceAgent.photo.list.reasonModal.title.${reasonAction}`)}
        okText={t(`deviceAgent.photo.list.actions.${reasonAction}`)}
        okButtonProps={{ danger: reasonAction === 'delete', disabled: Boolean(reasonIssue) }}
        cancelText={t('common.cancel')}
        confirmLoading={actionSubmitting}
        onOk={() => void submitReason()}
        onCancel={() => {
          if (!actionSubmitting) {
            setReasonTarget(null)
          }
        }}
        destroyOnHidden
      >
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Typography.Text type={reasonAction === 'delete' ? 'danger' : undefined}>
            {t(`deviceAgent.photo.list.reasonModal.intro.${reasonAction}`)}
          </Typography.Text>
          <Form layout="vertical" component="div" disabled={actionSubmitting}>
            <Form.Item
              label={t('deviceAgent.photo.list.reasonModal.reason')}
              required
              validateStatus={reasonError ? 'error' : undefined}
              help={reasonError ?? undefined}
              style={{ marginBottom: 0 }}
            >
              <Input.TextArea
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                onBlur={() => setReasonTouched(true)}
                maxLength={DEVICE_AGENT_PHOTO_ACTION_REASON_MAX_LENGTH}
                showCount
                autoSize={{ minRows: 2, maxRows: 4 }}
                placeholder={t('deviceAgent.photo.list.reasonModal.placeholder')}
              />
            </Form.Item>
          </Form>
        </Space>
      </Modal>

      {/* 下载：不用写理由，但要先说明会记审计。 */}
      <Modal
        open={Boolean(downloadTarget)}
        title={t('deviceAgent.photo.list.downloadConfirm.title')}
        okText={t('deviceAgent.photo.list.downloadConfirm.ok')}
        cancelText={t('common.cancel')}
        confirmLoading={downloading}
        onOk={() => void confirmDownload()}
        onCancel={() => {
          if (!downloading) {
            setDownloadTarget(null)
          }
        }}
        destroyOnHidden
      >
        <Typography.Paragraph style={{ marginBottom: 0 }}>{t('deviceAgent.photo.list.downloadConfirm.content')}</Typography.Paragraph>
      </Modal>
    </>
  )
}
