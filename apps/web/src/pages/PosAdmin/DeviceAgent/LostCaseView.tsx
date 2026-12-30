import { EyeOutlined, ReloadOutlined } from '@ant-design/icons'
import { Alert, Button, Descriptions, Grid, List, Skeleton, Space, Tag, Tooltip, Typography, message } from 'antd'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { acknowledgeDeviceAgentLostCase, getDeviceAgentLostCase } from '../../../services/deviceAgentService'
import type { DeviceAgentLostCase, DeviceAgentLostCaseDetail, DeviceAgentLostEvent } from '../../../types/deviceAgent'
import { DeviceAgentLostTag, EMPTY_VALUE, formatDeviceAgentDateTime } from './cells'
import { LostAutoPhotoModal, LostEditModal, LostForceCloseModal, LostFoundModal, LostPinModal } from './LostCaseModals'
import {
  DEVICE_AGENT_LOST_CASE_ERROR_CODES,
  DEVICE_AGENT_LOST_EVENT_COLORS,
  DEVICE_AGENT_LOST_SERVICE_STATES,
  formatDeviceAgentLostEventDetail,
  formatDeviceAgentLostFoundReason,
  formatDeviceAgentLostPinError,
  formatDeviceAgentLostReason,
  getDeviceAgentLostAgentStage,
  getDeviceAgentLostAutoPhotoActions,
  getDeviceAgentLostAutoPhotoState,
  getDeviceAgentLostPinStage,
  isDeviceAgentLostMessageOutdated,
  isDeviceAgentLostWaitingForLock,
  joinDeviceAgentLostNote,
  localizeDeviceAgentLostErrors,
} from './lostLogic'
import LostTrackBlock from './LostTrackBlock'
import { getDeviceAgentKnownValue, resolveDeviceAgentErrorMessage } from './logic'
import { formatDeviceAgentPhotoAuditActor } from './photoLogic'

const LABEL_NOWRAP = { label: { whiteSpace: 'nowrap' as const } }
const EVENT_PAGE_SIZE = 10
const ANYWHERE = { overflowWrap: 'anywhere' as const }

interface LostCaseViewProps {
  caseId: number
  deviceText: string
  /** 当前账号有没有 ViewLostPin 权限；没有就不显示「查看解锁 PIN」。 */
  canViewLostPin: boolean
  /** 当前账号有没有 TakePhoto 权限；没有就不能给自动拍照续期；停止不看它。 */
  canTakePhoto: boolean
  /** 当前账号有没有 ViewLocation 权限；没有就不请求、不显示轨迹。 */
  canViewLocation: boolean
  /** 外面点了刷新：每变一次就重读案件和轨迹。 */
  refreshToken?: number
  /** 案件变了（标记已处理、已找回……）：让外面重读设备列表。 */
  onChanged: () => Promise<void>
}

/**
 * 一个丢失案件的全部内容：状态、平板执行情况、操作、自动拍照、轨迹、时间线。
 * 平板详情和「丢失案件」抽屉共用；只给有 LostMode 权限的人渲染（外面判断），渲染了才请求。不自动轮询，靠人点刷新。
 */
export default function LostCaseView({
  caseId,
  deviceText,
  canViewLostPin,
  canTakePhoto,
  canViewLocation,
  refreshToken = 0,
  onChanged,
}: LostCaseViewProps) {
  const { t } = useTranslation()
  const columns = Grid.useBreakpoint().md ? 2 : 1
  const [detail, setDetail] = useState<DeviceAgentLostCaseDetail | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [trackToken, setTrackToken] = useState(0)
  const [acknowledging, setAcknowledging] = useState(false)
  const [pinOpen, setPinOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [foundOpen, setFoundOpen] = useState(false)
  const [forceCloseOpen, setForceCloseOpen] = useState(false)
  const [autoPhotoAction, setAutoPhotoAction] = useState<'extend' | 'stop' | null>(null)
  // 关键并发处理：操作后重读、连点刷新时只认最后一次请求的结果。
  const requestIdRef = useRef(0)

  const load = useCallback(async () => {
    const requestId = requestIdRef.current + 1
    requestIdRef.current = requestId
    setLoading(true)
    try {
      const loaded = await getDeviceAgentLostCase(caseId)
      if (requestIdRef.current !== requestId) {
        return
      }
      setDetail(loaded)
      setLoadError(null)
    } catch (error) {
      if (requestIdRef.current !== requestId) {
        return
      }
      console.error('Load device agent lost case failed', error)
      setLoadError(resolveDeviceAgentErrorMessage(
        error,
        t('deviceAgent.lost.loadFailed'),
        localizeDeviceAgentLostErrors(DEVICE_AGENT_LOST_CASE_ERROR_CODES, t),
      ))
    } finally {
      if (requestIdRef.current === requestId) {
        setLoading(false)
      }
    }
  }, [caseId, t])

  useEffect(() => {
    void load()
  }, [load, refreshToken])

  useEffect(() => () => {
    // 抽屉关掉或换了案件：让还在路上的请求作废。
    requestIdRef.current += 1
  }, [])

  const refresh = () => {
    setTrackToken((value) => value + 1)
    void load()
    void onChanged()
  }

  // 操作成功：先用主后台回的案件更新，再重读（时间线多了一条），设备列表也跟着重读。
  const applyUpdated = (updated: DeviceAgentLostCase, successText: string) => {
    setDetail((current) => (current ? { ...current, ...updated } : current))
    message.success(successText)
    void load()
    void onChanged()
  }

  const acknowledge = async () => {
    setAcknowledging(true)
    try {
      applyUpdated(await acknowledgeDeviceAgentLostCase(caseId), t('deviceAgent.lost.acknowledge.success'))
    } catch (error) {
      console.error('Acknowledge device agent lost case failed', error)
      message.error(resolveDeviceAgentErrorMessage(
        error,
        t('deviceAgent.lost.acknowledge.failed'),
        localizeDeviceAgentLostErrors(DEVICE_AGENT_LOST_CASE_ERROR_CODES, t),
      ))
      refresh()
    } finally {
      setAcknowledging(false)
    }
  }

  if (!detail) {
    return loadError ? (
      <Alert
        type="error"
        showIcon
        message={loadError}
        action={<Button size="small" loading={loading} onClick={() => void load()}>{t('common.retry')}</Button>}
      />
    ) : <Skeleton active paragraph={{ rows: 6 }} />
  }

  const open = detail.status === 'OPEN'
  const closed = detail.status === 'CLOSED'
  const agent = detail.agent
  const agentStage = getDeviceAgentLostAgentStage(detail.caseId, agent)
  const pinStage = getDeviceAgentLostPinStage(detail, agent)
  const autoPhotoState = getDeviceAgentLostAutoPhotoState(detail)
  const byAt = (by: string | null, at: string | null) => `${by || EMPTY_VALUE} · ${formatDeviceAgentDateTime(at)}`
  const textOrEmpty = (value: string | null) => <span style={ANYWHERE}>{value || EMPTY_VALUE}</span>

  const pinText = () => {
    if (pinStage === 'applied') {
      return t('deviceAgent.lost.pinStage.applied', { at: formatDeviceAgentDateTime(detail.pinAppliedAtUtc) })
    }
    if (pinStage === 'failed' || pinStage === 'clearFailed') {
      return (
        <Typography.Text type="danger">
          {t(`deviceAgent.lost.pinStage.${pinStage}`, { reason: formatDeviceAgentLostPinError(agent?.pinError, t) })}
        </Typography.Text>
      )
    }
    return <Typography.Text type={pinStage === 'waiting' ? 'warning' : 'secondary'}>{t(`deviceAgent.lost.pinStage.${pinStage}`)}</Typography.Text>
  }

  const lockText = () => {
    if (detail.lockedAtUtc) {
      // 结了案的平板已经解除，只说「锁上过」，不写「已锁」。
      return t(detail.status === 'CLOSED' ? 'deviceAgent.lost.lockedBefore' : 'deviceAgent.lost.locked', {
        at: formatDeviceAgentDateTime(detail.lockedAtUtc),
      })
    }
    return (
      <Typography.Text type={open ? 'warning' : 'secondary'}>
        {t(open ? 'deviceAgent.lost.waitingForLock' : 'deviceAgent.lost.neverLocked')}
      </Typography.Text>
    )
  }

  const statusAlert = () => {
    if (detail.status === 'RELEASING') {
      // 平板吊销了、刷机重新登记了就永远等不到确认，在这里给一条出路。
      return (
        <Alert
          type="warning"
          showIcon
          message={t('deviceAgent.lost.releasingTitle')}
          description={(
            <>
              <div>{t('deviceAgent.lost.releasingHint')}</div>
              <div>{t('deviceAgent.lost.forceClose.hint')}</div>
            </>
          )}
          action={<Button size="small" danger onClick={() => setForceCloseOpen(true)}>{t('deviceAgent.lost.forceClose.action')}</Button>}
        />
      )
    }
    if (isDeviceAgentLostWaitingForLock(detail)) {
      return <Alert type="warning" showIcon message={t('deviceAgent.lost.waitingForLockTitle')} description={t('deviceAgent.lost.waitingForLockHint')} />
    }
    return null
  }

  const actions = (
    <Space size={4} wrap>
      {canViewLostPin && !closed ? (
        <Tooltip title={detail.pinAvailable ? null : t('deviceAgent.errors.DEVICE_AGENT_LOST_PIN_UNAVAILABLE')}>
          <Button size="small" icon={<EyeOutlined />} disabled={!detail.pinAvailable} onClick={() => setPinOpen(true)}>
            {t('deviceAgent.lost.pin.action')}
          </Button>
        </Tooltip>
      ) : null}
      {open ? <Button size="small" onClick={() => setEditOpen(true)}>{t('deviceAgent.lost.edit.action')}</Button> : null}
      {open ? (
        <Button size="small" type="primary" onClick={() => setFoundOpen(true)}>{t('deviceAgent.lost.found.action')}</Button>
      ) : null}
      <Tooltip title={t('deviceAgent.lost.refreshHint')}>
        <Button size="small" icon={<ReloadOutlined />} loading={loading} aria-label={t('common.refresh')} onClick={refresh} />
      </Tooltip>
    </Space>
  )

  const agentBlock = () => {
    if (agentStage !== 'current' || !agent) {
      return (
        <Descriptions bordered size="small" column={1} styles={LABEL_NOWRAP} title={t('deviceAgent.lost.agent.title')}>
          <Descriptions.Item label={t('deviceAgent.lost.agent.progress')}>
            <Typography.Text type={open ? 'warning' : 'secondary'}>
              {t(`deviceAgent.lost.agent.${agentStage === 'notReported' ? 'notReported' : 'otherCase'}`, {
                at: formatDeviceAgentDateTime(agent?.reportedAtUtc),
              })}
            </Typography.Text>
          </Descriptions.Item>
        </Descriptions>
      )
    }
    const service = getDeviceAgentKnownValue(agent.service, DEVICE_AGENT_LOST_SERVICE_STATES)
    const serviceOk = service === 'RUNNING' || service === 'DISABLED'
    let messageText: ReactNode = t('deviceAgent.lost.agent.messageShown')
    if (agent.lockInfoApplied !== true) {
      messageText = <Typography.Text type="warning">{t('deviceAgent.lost.agent.messageNotShown')}</Typography.Text>
    } else if (isDeviceAgentLostMessageOutdated(detail, agent)) {
      messageText = <Typography.Text type="warning">{t('deviceAgent.lost.agent.messageOutdated')}</Typography.Text>
    }
    return (
      <Descriptions bordered size="small" column={columns} styles={LABEL_NOWRAP} title={t('deviceAgent.lost.agent.title')}>
        {/* 重启后没解锁：定位、拍照都跑不了，先说这一条。 */}
        {agent.userUnlocked === false ? (
          <Descriptions.Item label={t('deviceAgent.lost.agent.unlocked')} span={2}>
            <Typography.Text type="danger">{t('deviceAgent.lost.agent.notUnlocked')}</Typography.Text>
          </Descriptions.Item>
        ) : null}
        <Descriptions.Item label={t('deviceAgent.lost.fields.message')} span={2}>{messageText}</Descriptions.Item>
        <Descriptions.Item label={t('deviceAgent.lost.agent.service')} span={2}>
          <Space size={8} wrap>
            <Typography.Text type={serviceOk || !agent.service ? undefined : 'danger'}>
              {service ? t(`deviceAgent.lost.service.${service}`) : agent.service || t('deviceAgent.detail.unknown')}
            </Typography.Text>
            {service === 'RUNNING' && agent.intervalSeconds ? (
              <Typography.Text type="secondary">
                {t('deviceAgent.lost.agent.interval', { minutes: Math.round(agent.intervalSeconds / 6) / 10 })}
              </Typography.Text>
            ) : null}
          </Space>
        </Descriptions.Item>
        {detail.trackLocation ? (
          <>
            <Descriptions.Item label={t('deviceAgent.lost.agent.lastFix')}>{formatDeviceAgentDateTime(agent.lastFixAtUtc)}</Descriptions.Item>
            <Descriptions.Item label={t('deviceAgent.lost.agent.queued')}>
              {agent.queued === null ? EMPTY_VALUE : t('deviceAgent.lost.agent.queuedValue', { count: agent.queued })}
              {agent.queued && agent.oldestQueuedAtUtc ? (
                <Typography.Text type="secondary" style={{ display: 'block' }}>
                  {t('deviceAgent.lost.agent.oldestQueued', { at: formatDeviceAgentDateTime(agent.oldestQueuedAtUtc) })}
                </Typography.Text>
              ) : null}
            </Descriptions.Item>
          </>
        ) : null}
        <Descriptions.Item label={t('deviceAgent.lost.agent.reportedAt')} span={2}>
          {formatDeviceAgentDateTime(agent.reportedAtUtc)}
        </Descriptions.Item>
      </Descriptions>
    )
  }

  // 自动拍照：停止只要 LostMode，续期要 LostMode + TakePhoto；标记时没勾的不能补开（约定第 3 节），只写一句说明。
  const autoPhotoBlock = () => {
    const { canExtend, canStop } = getDeviceAgentLostAutoPhotoActions(autoPhotoState, canTakePhoto)
    return (
      <Space size={8} wrap>
        <Typography.Text type={autoPhotoState === 'active' ? 'success' : 'secondary'}>
          {t(`deviceAgent.lost.autoPhoto.state.${autoPhotoState}`, { until: formatDeviceAgentDateTime(detail.autoPhotoUntilUtc) })}
        </Typography.Text>
        {detail.lastAutoPhotoAtUtc ? (
          <Typography.Text type="secondary">
            {t('deviceAgent.lost.autoPhoto.last', { at: formatDeviceAgentDateTime(detail.lastAutoPhotoAtUtc) })}
          </Typography.Text>
        ) : null}
        {canExtend ? (
          <Button size="small" onClick={() => setAutoPhotoAction('extend')}>{t('deviceAgent.lost.autoPhoto.extend')}</Button>
        ) : null}
        {canStop ? (
          <Button size="small" danger onClick={() => setAutoPhotoAction('stop')}>{t('deviceAgent.lost.autoPhoto.stop')}</Button>
        ) : null}
      </Space>
    )
  }

  const trackBlock = () => {
    // 「员工未归还」只锁屏和留言：没有轨迹，也不去请求。
    if (!detail.trackLocation) {
      return <Typography.Text type="secondary">{t('deviceAgent.lost.track.disabled')}</Typography.Text>
    }
    return <LostTrackBlock caseId={detail.caseId} refreshToken={refreshToken + trackToken} />
  }

  return (
    <Space direction="vertical" size={12} style={{ width: '100%' }}>
      {loadError ? <Alert type="error" showIcon message={loadError} /> : null}
      {detail.reconnectUnacknowledged && !closed ? (
        <Alert
          type="error"
          showIcon
          message={t('deviceAgent.lost.reconnect.title', { at: formatDeviceAgentDateTime(detail.lastReconnectAtUtc) })}
          description={t('deviceAgent.lost.reconnect.hint')}
          action={(
            <Button size="small" danger loading={acknowledging} onClick={() => void acknowledge()}>
              {t('deviceAgent.lost.acknowledge.action')}
            </Button>
          )}
        />
      ) : null}
      {statusAlert()}

      <Descriptions
        bordered
        size="small"
        column={columns}
        styles={LABEL_NOWRAP}
        title={(
          <Space size={8} wrap>
            <span>{t('deviceAgent.lost.title')}</span>
            <DeviceAgentLostTag status={detail.status} t={t} />
            <Typography.Text type="secondary" style={{ fontWeight: 400 }}>{t('deviceAgent.lost.caseNumber', { id: detail.caseId })}</Typography.Text>
          </Space>
        )}
        extra={actions}
      >
        <Descriptions.Item label={t('deviceAgent.lost.fields.reason')} span={2}>
          {textOrEmpty(joinDeviceAgentLostNote(formatDeviceAgentLostReason(detail.reasonCode, t), detail.reasonNote, t))}
        </Descriptions.Item>
        <Descriptions.Item label={t('deviceAgent.lost.fields.marked')} span={2}>{byAt(detail.markedBy, detail.markedAtUtc)}</Descriptions.Item>
        {detail.foundAtUtc ? (
          <Descriptions.Item label={t('deviceAgent.lost.fields.found')} span={2}>
            <div>{byAt(detail.foundBy, detail.foundAtUtc)}</div>
            <Typography.Text type="secondary" style={ANYWHERE}>
              {joinDeviceAgentLostNote(formatDeviceAgentLostFoundReason(detail.foundReason, t), detail.foundNote, t)}
            </Typography.Text>
          </Descriptions.Item>
        ) : null}
        {detail.closedAtUtc ? (
          <Descriptions.Item label={t('deviceAgent.lost.fields.closed')} span={2}>
            <div>{formatDeviceAgentDateTime(detail.closedAtUtc)}</div>
            {detail.retainUntilUtc ? (
              <Typography.Text type="secondary">
                {t('deviceAgent.lost.retainUntil', { at: formatDeviceAgentDateTime(detail.retainUntilUtc) })}
              </Typography.Text>
            ) : null}
          </Descriptions.Item>
        ) : null}
        <Descriptions.Item label={t('deviceAgent.lost.fields.phone')} span={2}>{textOrEmpty(detail.contactPhone)}</Descriptions.Item>
        <Descriptions.Item label={t('deviceAgent.lost.fields.message')} span={2}>{textOrEmpty(detail.message)}</Descriptions.Item>
        <Descriptions.Item label={t('deviceAgent.lost.fields.pin')} span={2}>{pinText()}</Descriptions.Item>
        <Descriptions.Item label={t('deviceAgent.lost.fields.lock')} span={2}>{lockText()}</Descriptions.Item>
        <Descriptions.Item label={t('deviceAgent.lost.fields.lastContact')}>{formatDeviceAgentDateTime(detail.lastContactAtUtc)}</Descriptions.Item>
        <Descriptions.Item label={t('deviceAgent.lost.fields.reconnects')}>
          {t('deviceAgent.lost.reconnect.count', { count: detail.reconnectCount })}
        </Descriptions.Item>
        <Descriptions.Item label={t('deviceAgent.lost.autoPhoto.title')} span={2}>{autoPhotoBlock()}</Descriptions.Item>
      </Descriptions>

      {/* 已结案的平板早就不在这个案件里了，最近上报说的是现在，不是这个案件。 */}
      {closed ? null : agentBlock()}

      {canViewLocation ? (
        <Descriptions size="small" column={1} title={t('deviceAgent.lost.track.title')}>
          <Descriptions.Item>
            <div style={{ width: '100%' }}>{trackBlock()}</div>
          </Descriptions.Item>
        </Descriptions>
      ) : null}

      <Descriptions size="small" column={1} title={t('deviceAgent.lost.events.title')}>
        <Descriptions.Item>
          <List<DeviceAgentLostEvent>
            size="small"
            style={{ width: '100%' }}
            dataSource={detail.events}
            rowKey="id"
            locale={{ emptyText: t('deviceAgent.lost.events.empty') }}
            pagination={detail.events.length > EVENT_PAGE_SIZE
              ? { pageSize: EVENT_PAGE_SIZE, size: 'small', showSizeChanger: false }
              : false}
            renderItem={(event) => {
              const text = formatDeviceAgentLostEventDetail(event, t, formatDeviceAgentDateTime)
              return (
                <List.Item style={{ paddingInline: 0 }}>
                  <Space direction="vertical" size={2} style={{ width: '100%' }}>
                    <Space size={8} wrap>
                      <Tag color={DEVICE_AGENT_LOST_EVENT_COLORS[event.eventType]} style={{ marginInlineEnd: 0 }}>
                        {t(`deviceAgent.lost.events.type.${event.eventType}`)}
                      </Tag>
                      <Typography.Text type="secondary">
                        {byAt(formatDeviceAgentPhotoAuditActor(event.actor, t), event.atUtc)}
                      </Typography.Text>
                    </Space>
                    {text ? <Typography.Text style={ANYWHERE}>{text}</Typography.Text> : null}
                  </Space>
                </List.Item>
              )
            }}
          />
        </Descriptions.Item>
      </Descriptions>

      {canViewLostPin ? (
        <LostPinModal
          open={pinOpen}
          caseId={detail.caseId}
          deviceText={deviceText}
          onClose={() => setPinOpen(false)}
          onViewed={() => void load()}
        />
      ) : null}
      <LostEditModal
        open={editOpen}
        lostCase={detail}
        onClose={() => setEditOpen(false)}
        onDone={(updated) => {
          setEditOpen(false)
          applyUpdated(updated, t('deviceAgent.lost.edit.success'))
        }}
        onRejected={refresh}
      />
      <LostAutoPhotoModal
        action={autoPhotoAction}
        lostCase={detail}
        onClose={() => setAutoPhotoAction(null)}
        onDone={(updated) => {
          applyUpdated(updated, t(`deviceAgent.lost.autoPhoto.${autoPhotoAction === 'stop' ? 'stopSuccess' : 'extendSuccess'}`))
          setAutoPhotoAction(null)
        }}
        onRejected={refresh}
      />
      <LostForceCloseModal
        open={forceCloseOpen}
        lostCase={detail}
        deviceText={deviceText}
        onClose={() => setForceCloseOpen(false)}
        onDone={(updated) => {
          setForceCloseOpen(false)
          applyUpdated(updated, t('deviceAgent.lost.forceClose.success'))
        }}
        onRejected={refresh}
      />
      <LostFoundModal
        open={foundOpen}
        lostCase={detail}
        deviceText={deviceText}
        onClose={() => setFoundOpen(false)}
        onDone={(updated) => {
          setFoundOpen(false)
          applyUpdated(updated, t(updated.status === 'CLOSED' ? 'deviceAgent.lost.found.successClosed' : 'deviceAgent.lost.found.success'))
        }}
        onRejected={refresh}
      />
    </Space>
  )
}
