import { Alert, Button, Checkbox, Form, Input, Modal, Radio, Space, Typography, message } from 'antd'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  editDeviceAgentLostCase,
  forceCloseDeviceAgentLostCase,
  getDeviceAgentLostPin,
  markDeviceAgentFound,
  updateDeviceAgentLostAutoPhoto,
} from '../../../services/deviceAgentService'
import type { DeviceAgentLostCase, DeviceAgentLostFoundReason, DeviceAgentLostPin } from '../../../types/deviceAgent'
import { formatDeviceAgentDateTime } from './cells'
import { resolveDeviceAgentErrorMessage } from './logic'
import LostMessageFields from './LostMessageFields'
import {
  DEVICE_AGENT_LOST_AUTO_PHOTO_HOURS,
  DEVICE_AGENT_LOST_CASE_ERROR_CODES,
  DEVICE_AGENT_LOST_FOUND_REASONS,
  DEVICE_AGENT_LOST_NOTE_MAX_LENGTH,
  DEVICE_AGENT_LOST_PIN_VISIBLE_SECONDS,
  isDeviceAgentLostTabletOnline,
  localizeDeviceAgentLostErrors,
} from './lostLogic'
import { checkDeviceAgentLostMessage, checkDeviceAgentLostPhone } from './lostNoticeLogic'

// 丢失案件上的几个弹窗：查看解锁 PIN、修改电话和留言、续期 / 停止自动拍照、已找回、强制结案。

interface LostPinModalProps {
  open: boolean
  caseId: number
  deviceText: string
  onClose: () => void
  /** 看过一次（案件里多了一条「查看」记录）。 */
  onViewed: () => void
}

/**
 * 查看解锁 PIN：打开弹窗不请求，点「查看」才请求（服务端每次都记一条）。
 * PIN 只放在本组件的 state 里：30 秒后自动清掉，关弹窗、卸载也清掉；不提供复制，不写日志，不进任何本地存储。
 */
export function LostPinModal({ open, caseId, deviceText, onClose, onViewed }: LostPinModalProps) {
  const { t } = useTranslation()
  const [shown, setShown] = useState<(DeviceAgentLostPin & { hideAt: number }) | null>(null)
  const [secondsLeft, setSecondsLeft] = useState(0)
  const [expired, setExpired] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  // 关键安全处理：关掉弹窗后才回来的响应作废，不能把 PIN 又放回 state。
  const requestIdRef = useRef(0)

  useEffect(() => {
    if (open) {
      return
    }
    requestIdRef.current += 1
    setShown(null)
    setExpired(false)
    setLoading(false)
    setLoadError(null)
  }, [open])

  useEffect(() => () => {
    requestIdRef.current += 1
  }, [])

  useEffect(() => {
    if (!shown) {
      return undefined
    }
    // 按「到点时刻」算剩余秒数，不按次数减：标签页在后台时定时器会变慢，回来也不会多显示。
    const tick = () => {
      const left = Math.ceil((shown.hideAt - Date.now()) / 1000)
      if (left <= 0) {
        setShown(null)
        setExpired(true)
      } else {
        setSecondsLeft(left)
      }
    }
    tick()
    const timer = window.setInterval(tick, 500)
    return () => window.clearInterval(timer)
  }, [shown])

  const view = async () => {
    const requestId = requestIdRef.current + 1
    requestIdRef.current = requestId
    setLoading(true)
    setExpired(false)
    setLoadError(null)
    try {
      const loaded = await getDeviceAgentLostPin(caseId)
      if (requestIdRef.current === requestId) {
        setShown({ ...loaded, hideAt: Date.now() + DEVICE_AGENT_LOST_PIN_VISIBLE_SECONDS * 1000 })
      }
      onViewed()
    } catch (error) {
      if (requestIdRef.current !== requestId) {
        return
      }
      // 这里不把错误对象写进控制台：它可能带着响应内容。
      setLoadError(resolveDeviceAgentErrorMessage(
        error,
        t('deviceAgent.lost.pin.failed'),
        localizeDeviceAgentLostErrors(DEVICE_AGENT_LOST_CASE_ERROR_CODES, t),
      ))
    } finally {
      if (requestIdRef.current === requestId) {
        setLoading(false)
      }
    }
  }

  return (
    <Modal
      open={open}
      title={t('deviceAgent.lost.pin.title')}
      width={440}
      onCancel={onClose}
      footer={[
        <Button key="close" onClick={onClose}>{t('common.close')}</Button>,
        shown ? null : (
          <Button key="view" type="primary" loading={loading} onClick={() => void view()}>
            {t(expired ? 'deviceAgent.lost.pin.viewAgain' : 'deviceAgent.lost.pin.view')}
          </Button>
        ),
      ]}
      destroyOnHidden
    >
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        <span>{t('deviceAgent.lost.pin.target', { device: deviceText })}</span>
        {loadError ? <Alert type="error" showIcon message={loadError} /> : null}
        {shown ? (
          <Space direction="vertical" size={4} style={{ width: '100%', alignItems: 'center', textAlign: 'center', padding: '8px 0' }}>
            {/* 分成两组念更不容易出错。 */}
            <Typography.Text style={{ fontSize: 32, fontWeight: 600, letterSpacing: 4, fontVariantNumeric: 'tabular-nums' }}>
              {`${shown.pin.slice(0, 4)} ${shown.pin.slice(4)}`}
            </Typography.Text>
            <Typography.Text type="secondary">{t('deviceAgent.lost.pin.hideIn', { seconds: secondsLeft })}</Typography.Text>
            <Typography.Text type={shown.pinAppliedAtUtc ? 'secondary' : 'warning'}>
              {shown.pinAppliedAtUtc
                ? t('deviceAgent.lost.pin.applied', { at: formatDeviceAgentDateTime(shown.pinAppliedAtUtc) })
                : t('deviceAgent.lost.pin.notApplied')}
            </Typography.Text>
          </Space>
        ) : (
          <Typography.Text type="secondary">
            {t(expired ? 'deviceAgent.lost.pin.expired' : 'deviceAgent.lost.pin.intro', {
              seconds: DEVICE_AGENT_LOST_PIN_VISIBLE_SECONDS,
            })}
          </Typography.Text>
        )}
        <Typography.Text type="secondary">{t('deviceAgent.lost.pin.audited')}</Typography.Text>
      </Space>
    </Modal>
  )
}

interface LostCaseActionModalProps {
  open: boolean
  lostCase: DeviceAgentLostCase
  onClose: () => void
  /** 主后台已接受：用它回的案件更新页面。 */
  onDone: (updated: DeviceAgentLostCase) => void
  /** 被拒：案件状态多半已经变了，重读。 */
  onRejected: () => void
}

// 几个会改案件的弹窗共用的提交过程：防连点、失败按错误码提示并让外面重读。
function useLostCaseSubmit({ onDone, onRejected }: Pick<LostCaseActionModalProps, 'onDone' | 'onRejected'>) {
  const { t } = useTranslation()
  const [submitting, setSubmitting] = useState(false)
  const submit = async (action: () => Promise<DeviceAgentLostCase>, failedText: string) => {
    setSubmitting(true)
    try {
      onDone(await action())
    } catch (error) {
      console.error('Device agent lost case action failed', error)
      message.error(resolveDeviceAgentErrorMessage(
        error,
        failedText,
        localizeDeviceAgentLostErrors(DEVICE_AGENT_LOST_CASE_ERROR_CODES, t),
      ))
      onRejected()
    } finally {
      setSubmitting(false)
    }
  }
  return { submitting, submit }
}

/** 修改锁屏上的电话和留言：平板在线时几秒内更新，离线的等联网后更新。 */
export function LostEditModal({ open, lostCase, onClose, onDone, onRejected }: LostCaseActionModalProps) {
  const { t } = useTranslation()
  const { submitting, submit } = useLostCaseSubmit({ onDone, onRejected })
  const { contactPhone, message: lostMessage } = lostCase
  const [values, setValues] = useState({ contactPhone, message: lostMessage })
  const latestRef = useRef(lostCase)
  latestRef.current = lostCase

  useEffect(() => {
    // 每次打开都从案件现在的内容开始改；开着时案件被重读，不冲掉正在改的内容（所以从 ref 里取，只跟着 open 变）。
    if (open) {
      setValues({ contactPhone: latestRef.current.contactPhone, message: latestRef.current.message })
    }
  }, [open])

  const changed = values.contactPhone.trim() !== contactPhone || values.message.trim() !== lostMessage
  const valid = checkDeviceAgentLostPhone(values.contactPhone) === null && checkDeviceAgentLostMessage(values.message) === null
  return (
    <Modal
      open={open}
      title={t('deviceAgent.lost.edit.title')}
      okText={t('common.save')}
      okButtonProps={{ disabled: !changed || !valid }}
      cancelText={t('common.cancel')}
      confirmLoading={submitting}
      maskClosable={false}
      onOk={() => void submit(
        () => editDeviceAgentLostCase(lostCase.caseId, values.contactPhone, values.message),
        t('deviceAgent.lost.edit.failed'),
      )}
      onCancel={() => {
        if (!submitting) {
          onClose()
        }
      }}
      destroyOnHidden
    >
      <Form layout="vertical" component="div" disabled={submitting}>
        <LostMessageFields
          contactPhone={values.contactPhone}
          message={values.message}
          onChange={(next) => setValues((current) => ({ ...current, ...next }))}
        />
        <Typography.Text type="secondary">{t('deviceAgent.lost.edit.hint')}</Typography.Text>
      </Form>
    </Modal>
  )
}

/** 续期 / 停止自动拍照。续期要再确认一次「平板很可能已不在员工手里」，停止只要点一下确认。 */
export function LostAutoPhotoModal({
  action,
  lostCase,
  onClose,
  onDone,
  onRejected,
}: Omit<LostCaseActionModalProps, 'open'> & { action: 'extend' | 'stop' | null }) {
  const { t } = useTranslation()
  const { submitting, submit } = useLostCaseSubmit({ onDone, onRejected })
  const [acknowledged, setAcknowledged] = useState(false)
  // 关闭动画期间 action 已经是 null：按上一次的内容显示，免得文字闪一下。
  const lastActionRef = useRef<'extend' | 'stop'>('extend')
  if (action) {
    lastActionRef.current = action
  }
  const current = action ?? lastActionRef.current

  useEffect(() => {
    setAcknowledged(false)
  }, [action])

  return (
    <Modal
      open={action !== null}
      title={t(`deviceAgent.lost.autoPhoto.${current}Title`)}
      okText={t(`deviceAgent.lost.autoPhoto.${current}`)}
      okButtonProps={{ danger: current === 'stop', disabled: current === 'extend' && !acknowledged }}
      cancelText={t('common.cancel')}
      confirmLoading={submitting}
      onOk={() => {
        if (action) {
          void submit(
            () => updateDeviceAgentLostAutoPhoto(lostCase.caseId, action, action === 'extend' && acknowledged),
            t('deviceAgent.lost.autoPhoto.failed'),
          )
        }
      }}
      onCancel={() => {
        if (!submitting) {
          onClose()
        }
      }}
      destroyOnHidden
    >
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        <span>{t(`deviceAgent.lost.autoPhoto.${current}Content`, { hours: DEVICE_AGENT_LOST_AUTO_PHOTO_HOURS })}</span>
        {current === 'extend' ? (
          <Checkbox checked={acknowledged} disabled={submitting} onChange={(event) => setAcknowledged(event.target.checked)}>
            {t('deviceAgent.lost.autoPhoto.acknowledge')}
          </Checkbox>
        ) : null}
      </Space>
    </Modal>
  )
}

/** 已找回 / 误标：点了以后平板联网才会真的解开；平板离线时告诉人 PIN 还能看，门店可以先解锁。 */
export function LostFoundModal({
  open,
  lostCase,
  deviceText,
  onClose,
  onDone,
  onRejected,
}: LostCaseActionModalProps & { deviceText: string }) {
  const { t } = useTranslation()
  const { submitting, submit } = useLostCaseSubmit({ onDone, onRejected })
  const [reason, setReason] = useState<DeviceAgentLostFoundReason | null>(null)
  const [note, setNote] = useState('')

  useEffect(() => {
    if (open) {
      setReason(null)
      setNote('')
    }
  }, [open])

  const online = isDeviceAgentLostTabletOnline(lostCase.lastContactAtUtc)
  return (
    <Modal
      open={open}
      title={t('deviceAgent.lost.found.title')}
      okText={t('deviceAgent.lost.found.ok')}
      okButtonProps={{ disabled: !reason }}
      cancelText={t('common.cancel')}
      confirmLoading={submitting}
      onOk={() => {
        if (reason) {
          void submit(() => markDeviceAgentFound(lostCase.caseId, reason, note), t('deviceAgent.lost.found.failed'))
        }
      }}
      onCancel={() => {
        if (!submitting) {
          onClose()
        }
      }}
      destroyOnHidden
    >
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        <span>{t('deviceAgent.lost.found.content', { device: deviceText })}</span>
        {online ? null : (
          <Alert
            type="warning"
            showIcon
            message={t('deviceAgent.lost.found.offline', { at: formatDeviceAgentDateTime(lostCase.lastContactAtUtc) })}
            description={t('deviceAgent.lost.found.offlinePin')}
          />
        )}
        <Form layout="vertical" component="div" disabled={submitting}>
          <Form.Item label={t('deviceAgent.lost.fields.reason')} required style={{ marginBottom: 12 }}>
            <Radio.Group
              value={reason}
              onChange={(event) => setReason(event.target.value as DeviceAgentLostFoundReason)}
              options={DEVICE_AGENT_LOST_FOUND_REASONS.map((code) => ({
                value: code,
                label: t(`deviceAgent.lost.foundReasons.${code}`),
              }))}
            />
          </Form.Item>
          <Form.Item label={t('deviceAgent.lost.mark.noteOptional')}>
            <Input.TextArea
              value={note}
              onChange={(event) => setNote(event.target.value)}
              maxLength={DEVICE_AGENT_LOST_NOTE_MAX_LENGTH}
              showCount
              autoSize={{ minRows: 2, maxRows: 4 }}
              placeholder={t('deviceAgent.lost.found.notePlaceholder')}
            />
          </Form.Item>
        </Form>
      </Space>
    </Modal>
  )
}

/** 强制结案：平板吊销了、刷机重新登记了，再也不会回来确认。结案会删掉 PIN，所以要写原因、再勾一次。 */
export function LostForceCloseModal({
  open,
  lostCase,
  deviceText,
  onClose,
  onDone,
  onRejected,
}: LostCaseActionModalProps & { deviceText: string }) {
  const { t } = useTranslation()
  const { submitting, submit } = useLostCaseSubmit({ onDone, onRejected })
  const [note, setNote] = useState('')
  const [acknowledged, setAcknowledged] = useState(false)

  useEffect(() => {
    if (open) {
      setNote('')
      setAcknowledged(false)
    }
  }, [open])

  return (
    <Modal
      open={open}
      title={t('deviceAgent.lost.forceClose.title')}
      okText={t('deviceAgent.lost.forceClose.action')}
      okButtonProps={{ danger: true, disabled: !note.trim() || !acknowledged }}
      cancelText={t('common.cancel')}
      confirmLoading={submitting}
      maskClosable={false}
      onOk={() => void submit(
        () => forceCloseDeviceAgentLostCase(lostCase.caseId, note, acknowledged),
        t('deviceAgent.lost.forceClose.failed'),
      )}
      onCancel={() => {
        if (!submitting) {
          onClose()
        }
      }}
      destroyOnHidden
    >
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        <span>{t('deviceAgent.lost.forceClose.content', { device: deviceText })}</span>
        <Alert
          type="warning"
          showIcon
          message={t('deviceAgent.lost.forceClose.pinTitle')}
          description={t('deviceAgent.lost.forceClose.pinHint')}
        />
        <Form layout="vertical" component="div" disabled={submitting}>
          <Form.Item label={t('deviceAgent.lost.forceClose.note')} required>
            <Input.TextArea
              value={note}
              onChange={(event) => setNote(event.target.value)}
              maxLength={DEVICE_AGENT_LOST_NOTE_MAX_LENGTH}
              showCount
              autoSize={{ minRows: 2, maxRows: 4 }}
              placeholder={t('deviceAgent.lost.forceClose.notePlaceholder')}
            />
          </Form.Item>
          <Checkbox checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)}>
            {t('deviceAgent.lost.forceClose.acknowledge')}
          </Checkbox>
        </Form>
      </Space>
    </Modal>
  )
}
