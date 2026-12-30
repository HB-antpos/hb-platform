import { Alert, Button, Checkbox, Form, Input, Modal, Radio, Skeleton, Space, Typography, message } from 'antd'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getDeviceAgentPhotoPrecheck, takeDeviceAgentPhoto } from '../../../services/deviceAgentService'
import type {
  DeviceAgentDevice,
  DeviceAgentPhotoPrecheck,
  DeviceAgentPhotoReasonCode,
} from '../../../types/deviceAgent'
import { formatDeviceAgentDateTime } from './cells'
import { resolveDeviceAgentErrorMessage, type DeviceAgentCommandDelivery } from './logic'
import {
  DEVICE_AGENT_PHOTO_NOTE_MAX_LENGTH,
  DEVICE_AGENT_PHOTO_NOTE_MIN_LENGTH,
  DEVICE_AGENT_PHOTO_REASON_CODES,
  DEVICE_AGENT_TAKE_PHOTO_ERROR_CODES,
  checkDeviceAgentTakePhotoForm,
  getDeviceAgentPhotoNetworkLevel,
  getDeviceAgentPhotoPrecheckBlocker,
} from './photoLogic'

interface TakePhotoModalProps {
  open: boolean
  device: DeviceAgentDevice
  storeLabel: string
  deviceText: string
  delivery: DeviceAgentCommandDelivery
  /** 策略的「拍完提示平板」开着没有：确认框里如实告诉人店员会不会看到提示。 */
  noticeAfterCapture: boolean
  onClose: () => void
  /** 指令下达成功：服务端回的这一行。 */
  onTaken: (device: DeviceAgentDevice) => void
  /** 被拒：页面上的状态多半旧了，重读设备列表。 */
  onRejected: () => void
}

/**
 * 拍照确认框：打开时先问主后台「现在能不能拍、还剩几次、平板在不在门店」，再让人选理由、勾选知情，才下指令。
 * 指令一旦下达不能撤回，所以本地先把能拦的都拦住（主后台仍会再校验一次）。
 */
export default function TakePhotoModal({
  open,
  device,
  storeLabel,
  deviceText,
  delivery,
  noticeAfterCapture,
  onClose,
  onTaken,
  onRejected,
}: TakePhotoModalProps) {
  const { t } = useTranslation()
  const [precheck, setPrecheck] = useState<DeviceAgentPhotoPrecheck | null>(null)
  const [precheckLoading, setPrecheckLoading] = useState(false)
  const [precheckError, setPrecheckError] = useState<string | null>(null)
  const [reasonCode, setReasonCode] = useState<DeviceAgentPhotoReasonCode | null>(null)
  const [note, setNote] = useState('')
  const [noteTouched, setNoteTouched] = useState(false)
  const [acknowledged, setAcknowledged] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  // 关键并发处理：重开确认框、被拒后重查时只认最后一次检查的结果。
  const precheckRequestIdRef = useRef(0)

  const deviceId = device.deviceId
  const loadPrecheck = useCallback(async () => {
    const requestId = precheckRequestIdRef.current + 1
    precheckRequestIdRef.current = requestId
    setPrecheckLoading(true)
    try {
      const loaded = await getDeviceAgentPhotoPrecheck(deviceId)
      if (precheckRequestIdRef.current === requestId) {
        setPrecheck(loaded)
        setPrecheckError(null)
      }
    } catch (error) {
      if (precheckRequestIdRef.current !== requestId) {
        return
      }
      console.error('Device agent photo precheck failed', error)
      setPrecheck(null)
      setPrecheckError(resolveDeviceAgentErrorMessage(error, t('deviceAgent.photo.confirm.precheckFailed'), {
        DEVICE_AGENT_DEVICE_NOT_FOUND: t('deviceAgent.errors.DEVICE_AGENT_DEVICE_NOT_FOUND'),
      }))
    } finally {
      if (precheckRequestIdRef.current === requestId) {
        setPrecheckLoading(false)
      }
    }
  }, [deviceId, t])

  useEffect(() => {
    if (!open) {
      // 关掉确认框：还在路上的检查作废。
      precheckRequestIdRef.current += 1
      return
    }
    // 每次打开都从空白开始：理由、说明、勾选都不沿用上一次的。
    setPrecheck(null)
    setPrecheckError(null)
    setReasonCode(null)
    setNote('')
    setNoteTouched(false)
    setAcknowledged(false)
    void loadPrecheck()
  }, [loadPrecheck, open])

  const formCheck = checkDeviceAgentTakePhotoForm({ reasonCode, note, acknowledged })
  const precheckBlocker = precheck ? getDeviceAgentPhotoPrecheckBlocker(precheck) : null
  const canSubmit = Boolean(precheck) && !precheckLoading && precheckBlocker === null && formCheck.valid
  // 说明的错误提示：选了「其它」后一开始就给要求，写过之后才标红，免得一打开就满屏红字。
  const noteError = formCheck.note && (noteTouched || formCheck.note === 'tooLong')
    ? t(formCheck.note === 'tooShort' ? 'deviceAgent.photo.confirm.noteTooShort' : 'deviceAgent.photo.confirm.noteTooLong', {
        min: DEVICE_AGENT_PHOTO_NOTE_MIN_LENGTH,
        max: DEVICE_AGENT_PHOTO_NOTE_MAX_LENGTH,
      })
    : null

  const submit = async () => {
    if (!canSubmit || !reasonCode) {
      setNoteTouched(true)
      return
    }
    setSubmitting(true)
    try {
      const updated = await takeDeviceAgentPhoto(deviceId, { reasonCode, reasonNote: note, acknowledged: true })
      onTaken(updated)
    } catch (error) {
      console.error('Device agent take photo failed', error)
      const localized = Object.fromEntries(DEVICE_AGENT_TAKE_PHOTO_ERROR_CODES.map((code) => [code, t(`deviceAgent.errors.${code}`)]))
      message.error(resolveDeviceAgentErrorMessage(error, t('deviceAgent.photo.failed'), localized))
      // 被拒多半是状态旧了（别人刚拍过、次数刚用完、策略刚改）：设备行和次数都重读，确认框留着让人看清原因。
      onRejected()
      void loadPrecheck()
    } finally {
      setSubmitting(false)
    }
  }

  const unavailableReasonText = () => {
    const reason = precheck?.unavailableReason ?? device.photoUnavailableReason
    return t(`deviceAgent.photo.blocked.${reason ?? 'UNAVAILABLE'}`)
  }

  const networkBlock = () => {
    if (!precheck) {
      return null
    }
    const level = getDeviceAgentPhotoNetworkLevel(precheck.network)
    const observed = precheck.networkObservedAtUtc
      ? `（${t('deviceAgent.photo.confirm.networkObservedAt', { at: formatDeviceAgentDateTime(precheck.networkObservedAtUtc) })}）`
      : ''
    if (level === 'danger') {
      // 平板可能被带离门店：照片可能拍到下班的员工（NSW 职场监控法第 16 条），用红色醒目提醒。
      return <Alert type="error" showIcon message={t('deviceAgent.photo.confirm.networkAway')} description={observed || undefined} />
    }
    return (
      <Typography.Text type="secondary">
        {t(level === 'normal' ? 'deviceAgent.photo.confirm.networkStore' : 'deviceAgent.photo.confirm.networkUnknown')}
        {level === 'normal' ? observed : ''}
      </Typography.Text>
    )
  }

  const precheckBlock = () => {
    if (precheckLoading && !precheck) {
      return <Skeleton active title={false} paragraph={{ rows: 2 }} />
    }
    if (!precheck) {
      return precheckError ? (
        <Alert
          type="error"
          showIcon
          message={precheckError}
          action={<Button size="small" onClick={() => void loadPrecheck()}>{t('common.retry')}</Button>}
        />
      ) : null
    }
    return (
      <Space direction="vertical" size={8} style={{ width: '100%' }}>
        {precheckBlocker === 'unavailable' ? (
          <Alert type="warning" showIcon message={t('deviceAgent.photo.confirm.unavailable', { reason: unavailableReasonText() })} />
        ) : null}
        {precheckBlocker === 'pending' ? (
          <Alert type="info" showIcon message={t('deviceAgent.photo.confirm.pending')} />
        ) : null}
        {networkBlock()}
        {precheck.quotaRemaining > 0 ? (
          <Typography.Text>
            {t('deviceAgent.photo.confirm.quota', { remaining: precheck.quotaRemaining, limit: precheck.quotaLimit })}
          </Typography.Text>
        ) : (
          <Typography.Text type="danger">
            {t('deviceAgent.photo.confirm.quotaExhausted', { limit: precheck.quotaLimit })}
            {precheck.quotaNextSlotAtUtc
              ? ` ${t('deviceAgent.photo.confirm.quotaNext', { at: formatDeviceAgentDateTime(precheck.quotaNextSlotAtUtc) })}`
              : ''}
          </Typography.Text>
        )}
      </Space>
    )
  }

  return (
    <Modal
      open={open}
      title={t('deviceAgent.photo.confirm.title')}
      okText={t('deviceAgent.photo.confirm.ok')}
      okButtonProps={{ danger: true, disabled: !canSubmit }}
      cancelText={t('common.cancel')}
      confirmLoading={submitting}
      onOk={() => void submit()}
      onCancel={() => {
        if (!submitting) {
          onClose()
        }
      }}
      destroyOnHidden
    >
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        <span>{t('deviceAgent.photo.confirm.target', { store: storeLabel, device: deviceText })}</span>
        <Typography.Text strong>
          {t(noticeAfterCapture ? 'deviceAgent.photo.confirm.intro' : 'deviceAgent.photo.confirm.introNoNotice')}
        </Typography.Text>
        {delivery === 'instant' ? null : (
          <Typography.Text type="secondary">{t('deviceAgent.photo.confirm.nextSync')}</Typography.Text>
        )}
        {precheckBlock()}
        <Form layout="vertical" component="div" disabled={submitting}>
          <Form.Item label={t('deviceAgent.photo.confirm.reason')} required style={{ marginBottom: 12 }}>
            <Radio.Group
              value={reasonCode}
              onChange={(event) => setReasonCode(event.target.value as DeviceAgentPhotoReasonCode)}
              options={DEVICE_AGENT_PHOTO_REASON_CODES.map((code) => ({
                value: code,
                label: t(`deviceAgent.photo.confirm.reasons.${code}`),
              }))}
            />
          </Form.Item>
          <Form.Item
            label={t(reasonCode === 'OTHER' ? 'deviceAgent.photo.confirm.note' : 'deviceAgent.photo.confirm.noteOptional')}
            required={reasonCode === 'OTHER'}
            validateStatus={noteError ? 'error' : undefined}
            help={noteError ?? (reasonCode === 'OTHER'
              ? t('deviceAgent.photo.confirm.noteRequiredHint', { min: DEVICE_AGENT_PHOTO_NOTE_MIN_LENGTH })
              : undefined)}
            style={{ marginBottom: 12 }}
          >
            <Input.TextArea
              value={note}
              onChange={(event) => setNote(event.target.value)}
              onBlur={() => setNoteTouched(true)}
              maxLength={DEVICE_AGENT_PHOTO_NOTE_MAX_LENGTH}
              showCount
              autoSize={{ minRows: 2, maxRows: 4 }}
              placeholder={t('deviceAgent.photo.confirm.notePlaceholder')}
            />
          </Form.Item>
          <Checkbox checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)}>
            {t('deviceAgent.photo.confirm.acknowledge')}
          </Checkbox>
        </Form>
      </Space>
    </Modal>
  )
}
