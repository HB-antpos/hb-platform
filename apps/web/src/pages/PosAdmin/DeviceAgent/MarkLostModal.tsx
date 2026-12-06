import { Alert, Button, Checkbox, Descriptions, Form, Input, Modal, Radio, Skeleton, Space, Typography, message } from 'antd'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getDeviceAgentLostPrecheck, markDeviceAgentLost } from '../../../services/deviceAgentService'
import type {
  DeviceAgentDevice,
  DeviceAgentLostCase,
  DeviceAgentLostPrecheck,
  DeviceAgentLostReasonCode,
} from '../../../types/deviceAgent'
import { EMPTY_VALUE, formatDeviceAgentDateTime } from './cells'
import { resolveDeviceAgentErrorMessage } from './logic'
import LostMessageFields from './LostMessageFields'
import {
  DEVICE_AGENT_LOST_AUTO_PHOTO_HOURS,
  DEVICE_AGENT_LOST_CONFIRM_CODE_LENGTH,
  DEVICE_AGENT_LOST_NOTE_MAX_LENGTH,
  DEVICE_AGENT_LOST_NOTE_MIN_LENGTH,
  DEVICE_AGENT_LOST_REASON_CODES,
  DEVICE_AGENT_MARK_LOST_ERROR_CODES,
  buildDeviceAgentMarkLostPayload,
  checkDeviceAgentMarkLostForm,
  localizeDeviceAgentLostErrors,
  type DeviceAgentMarkLostFormValues,
} from './lostLogic'
import { getDeviceAgentLostNoticeText, prefillDeviceAgentLostMessage } from './lostNoticeLogic'

interface MarkLostModalProps {
  open: boolean
  device: DeviceAgentDevice
  storeLabel: string
  deviceText: string
  /** 当前账号有没有 TakePhoto 权限；没有就勾不了自动拍照。 */
  canTakePhoto: boolean
  onClose: () => void
  onMarked: (lostCase: DeviceAgentLostCase) => void
  /** 被拒：页面上的状态多半旧了，重读设备列表。 */
  onRejected: () => void
}

function createEmptyValues(): DeviceAgentMarkLostFormValues {
  return {
    reasonCode: null,
    note: '',
    contactPhone: '',
    message: '',
    autoPhoto: false,
    acknowledgedAutoPhoto: false,
    confirmCode: '',
    acknowledged: false,
    acknowledgedInStore: false,
  }
}

/**
 * 标记丢失：打开时先问主后台「能不能标、能不能设 PIN、是不是正在用」，再填理由、电话、留言，最后输序列号后 4 位并勾选。
 * 标错会让门店整台平板停用，所以本地先把能拦的都拦住（主后台仍会再校验一次）。
 */
export default function MarkLostModal({
  open,
  device,
  storeLabel,
  deviceText,
  canTakePhoto,
  onClose,
  onMarked,
  onRejected,
}: MarkLostModalProps) {
  const { t } = useTranslation()
  const [precheck, setPrecheck] = useState<DeviceAgentLostPrecheck | null>(null)
  const [precheckLoading, setPrecheckLoading] = useState(false)
  const [precheckError, setPrecheckError] = useState<string | null>(null)
  const [values, setValues] = useState<DeviceAgentMarkLostFormValues>(createEmptyValues)
  const [noteTouched, setNoteTouched] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  // 关键并发处理：重开弹窗、被拒后重查时只认最后一次检查的结果。
  const precheckRequestIdRef = useRef(0)

  const patch = (next: Partial<DeviceAgentMarkLostFormValues>) => setValues((current) => ({ ...current, ...next }))

  const deviceId = device.deviceId
  const loadPrecheck = useCallback(async () => {
    const requestId = precheckRequestIdRef.current + 1
    precheckRequestIdRef.current = requestId
    setPrecheckLoading(true)
    try {
      const loaded = await getDeviceAgentLostPrecheck(deviceId)
      if (precheckRequestIdRef.current === requestId) {
        setPrecheck(loaded)
        setPrecheckError(null)
        // 电话和留言按策略里设的预填；被拒后重查时，人改过的不动。
        setValues((current) => prefillDeviceAgentLostMessage(current, loaded.notice, current.reasonCode))
      }
    } catch (error) {
      if (precheckRequestIdRef.current !== requestId) {
        return
      }
      console.error('Device agent lost precheck failed', error)
      setPrecheck(null)
      setPrecheckError(resolveDeviceAgentErrorMessage(error, t('deviceAgent.lost.mark.precheckFailed'), {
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
      // 关掉弹窗：还在路上的检查作废。
      precheckRequestIdRef.current += 1
      return
    }
    // 每次打开都从空白开始：理由、电话、勾选都不沿用上一次的；检查回来后再预填电话和留言。
    setPrecheck(null)
    setPrecheckError(null)
    setValues(createEmptyValues())
    setNoteTouched(false)
    void loadPrecheck()
  }, [loadPrecheck, open])

  const check = precheck ? checkDeviceAgentMarkLostForm(values, { device, precheck, canTakePhoto }) : null
  const canSubmit = Boolean(precheck?.canMarkLost && check?.valid) && !precheckLoading
  // 说明的错误提示：选了「其它」后先给要求，写过之后才标红。
  const noteError = check?.note && (noteTouched || check.note === 'tooLong')
    ? t(check.note === 'tooShort' ? 'deviceAgent.lost.mark.noteTooShort' : 'deviceAgent.lost.mark.noteTooLong', {
        min: DEVICE_AGENT_LOST_NOTE_MIN_LENGTH,
        max: DEVICE_AGENT_LOST_NOTE_MAX_LENGTH,
      })
    : null

  const submit = async () => {
    const payload = precheck ? buildDeviceAgentMarkLostPayload(values, { device, precheck, canTakePhoto }) : null
    if (!canSubmit || !payload) {
      return
    }
    setSubmitting(true)
    try {
      onMarked(await markDeviceAgentLost(deviceId, payload))
    } catch (error) {
      console.error('Mark device agent lost failed', error)
      message.error(resolveDeviceAgentErrorMessage(
        error,
        t('deviceAgent.lost.mark.failed'),
        localizeDeviceAgentLostErrors(DEVICE_AGENT_MARK_LOST_ERROR_CODES, t),
      ))
      // 被拒多半是状态旧了（别人刚标过、平板刚回到店里）：设备行和检查结果都重读，弹窗留着、填过的不丢。
      onRejected()
      void loadPrecheck()
    } finally {
      setSubmitting(false)
    }
  }

  const precheckBlock = (current: DeviceAgentLostPrecheck) => (
    <Space direction="vertical" size={8} style={{ width: '100%' }}>
      {current.canMarkLost ? null : (
        <Alert
          type="warning"
          showIcon
          message={t('deviceAgent.lost.mark.unavailable', {
            reason: t(`deviceAgent.lost.blocked.${current.unavailableReason ?? 'UNAVAILABLE'}`),
          })}
        />
      )}
      {current.likelyInUse ? (
        <Alert type="error" showIcon message={t('deviceAgent.lost.mark.likelyInUse')} />
      ) : null}
      {current.canSetPin ? null : (
        <Alert
          type="error"
          showIcon
          // 「员工未归还」本来就不定位：设不了 PIN 时连锁也锁不住，只剩留言，不能照抄「只能定位」。
          message={t(values.reasonCode === 'NOT_RETURNED'
            ? 'deviceAgent.lost.mark.cannotSetPinNotReturned'
            : 'deviceAgent.lost.mark.cannotSetPin')}
        />
      )}
      <Descriptions
        size="small"
        column={1}
        items={[
          {
            key: 'contact',
            label: t('deviceAgent.lost.fields.lastContact'),
            children: current.lastContactAtUtc ? formatDeviceAgentDateTime(current.lastContactAtUtc) : EMPTY_VALUE,
          },
          {
            key: 'network',
            label: t('deviceAgent.lost.mark.network'),
            children: t(`deviceAgent.lost.mark.networkValue.${current.network}`),
          },
          {
            key: 'kiosk',
            label: t('deviceAgent.columns.kiosk'),
            children: current.kioskState ? t(`deviceAgent.kiosk.state.${current.kioskState}`) : EMPTY_VALUE,
          },
        ]}
      />
    </Space>
  )

  const autoPhotoBlock = () => {
    if (!check) {
      return null
    }
    const blocker = check.autoPhotoBlocker
    return (
      <Form.Item label={t('deviceAgent.lost.autoPhoto.title')} style={{ marginBottom: 12 }}>
        <Space direction="vertical" size={4} style={{ width: '100%' }}>
          <Checkbox
            checked={check.autoPhoto}
            disabled={blocker !== null}
            // 取消勾选时把「再确认一句」也清掉，重新勾上要重新确认。
            onChange={(event) => patch({ autoPhoto: event.target.checked, acknowledgedAutoPhoto: false })}
          >
            {t('deviceAgent.lost.mark.autoPhoto')}
          </Checkbox>
          <Typography.Text type="secondary">
            {blocker
              ? t(`deviceAgent.lost.mark.autoPhotoBlocked.${blocker}`)
              : t('deviceAgent.lost.mark.autoPhotoHint', { hours: DEVICE_AGENT_LOST_AUTO_PHOTO_HOURS })}
          </Typography.Text>
          {check.autoPhoto ? (
            <Checkbox
              checked={values.acknowledgedAutoPhoto}
              onChange={(event) => patch({ acknowledgedAutoPhoto: event.target.checked })}
            >
              {t('deviceAgent.lost.autoPhoto.acknowledge')}
            </Checkbox>
          ) : null}
        </Space>
      </Form.Item>
    )
  }

  const formBlock = (current: DeviceAgentLostPrecheck) => {
    const byDeviceId = current.confirmCodeSource === 'DEVICE_ID'
    const codeMismatch = check?.confirmCode === 'mismatch'
    const noticeText = getDeviceAgentLostNoticeText(current.notice, values.reasonCode)
    return (
      <Form layout="vertical" component="div" disabled={submitting}>
        <Form.Item
          label={t('deviceAgent.lost.fields.reason')}
          required
          extra={values.reasonCode === 'NOT_RETURNED'
            ? <Typography.Text type="warning">{t('deviceAgent.lost.mark.notReturnedNote')}</Typography.Text>
            : undefined}
          style={{ marginBottom: 12 }}
        >
          <Radio.Group
            value={values.reasonCode}
            onChange={(event) => {
              const reasonCode = event.target.value as DeviceAgentLostReasonCode
              // 「员工未归还」用另一套留言：没改过的留言跟着理由换。
              setValues((values) => prefillDeviceAgentLostMessage({ ...values, reasonCode }, current.notice, reasonCode))
            }}
            options={DEVICE_AGENT_LOST_REASON_CODES.map((code) => ({
              value: code,
              label: t(`deviceAgent.lost.reasons.${code}`),
            }))}
          />
        </Form.Item>
        <Form.Item
          label={t(values.reasonCode === 'OTHER' ? 'deviceAgent.lost.mark.note' : 'deviceAgent.lost.mark.noteOptional')}
          required={values.reasonCode === 'OTHER'}
          validateStatus={noteError ? 'error' : undefined}
          help={noteError ?? (values.reasonCode === 'OTHER'
            ? t('deviceAgent.lost.mark.noteRequiredHint', { min: DEVICE_AGENT_LOST_NOTE_MIN_LENGTH })
            : undefined)}
        >
          <Input.TextArea
            value={values.note}
            onChange={(event) => patch({ note: event.target.value })}
            onBlur={() => setNoteTouched(true)}
            maxLength={DEVICE_AGENT_LOST_NOTE_MAX_LENGTH}
            showCount
            autoSize={{ minRows: 2, maxRows: 4 }}
            placeholder={t('deviceAgent.lost.mark.notePlaceholder')}
          />
        </Form.Item>
        <LostMessageFields
          contactPhone={values.contactPhone}
          message={values.message}
          messageHint={t('deviceAgent.lost.mark.titleHint', {
            titleEn: noticeText.titleEn,
            titleZh: noticeText.titleZh,
          })}
          onChange={patch}
        />
        {autoPhotoBlock()}
        <Form.Item
          label={t(byDeviceId ? 'deviceAgent.lost.mark.confirmDeviceId' : 'deviceAgent.lost.mark.confirmSerial')}
          required
          validateStatus={codeMismatch ? 'error' : undefined}
          help={codeMismatch ? t('deviceAgent.lost.mark.confirmMismatch') : undefined}
          extra={byDeviceId ? t('deviceAgent.lost.mark.confirmDeviceIdHint', { deviceId }) : undefined}
        >
          <Input
            value={values.confirmCode}
            onChange={(event) => patch({ confirmCode: event.target.value })}
            maxLength={DEVICE_AGENT_LOST_CONFIRM_CODE_LENGTH}
            autoComplete="off"
            style={{ width: 140, fontFamily: 'monospace', letterSpacing: 2 }}
          />
        </Form.Item>
        <Space direction="vertical" size={8}>
          <Checkbox checked={values.acknowledged} onChange={(event) => patch({ acknowledged: event.target.checked })}>
            {t('deviceAgent.lost.mark.acknowledge')}
          </Checkbox>
          {current.likelyInUse ? (
            <Checkbox
              checked={values.acknowledgedInStore}
              onChange={(event) => patch({ acknowledgedInStore: event.target.checked })}
            >
              <Typography.Text type="danger">{t('deviceAgent.lost.mark.acknowledgeInStore')}</Typography.Text>
            </Checkbox>
          ) : null}
        </Space>
      </Form>
    )
  }

  const body = () => {
    if (!precheck) {
      return precheckError ? (
        <Alert
          type="error"
          showIcon
          message={precheckError}
          action={<Button size="small" loading={precheckLoading} onClick={() => void loadPrecheck()}>{t('common.retry')}</Button>}
        />
      ) : <Skeleton active title={false} paragraph={{ rows: 4 }} />
    }
    return (
      <>
        {precheckBlock(precheck)}
        {/* 不能标记时不给表单：填了也提交不了。 */}
        {precheck.canMarkLost ? formBlock(precheck) : null}
      </>
    )
  }

  return (
    <Modal
      open={open}
      title={t('deviceAgent.lost.mark.title')}
      okText={t('deviceAgent.lost.mark.action')}
      okButtonProps={{ danger: true, disabled: !canSubmit }}
      cancelText={t('common.cancel')}
      confirmLoading={submitting}
      width={560}
      maskClosable={false}
      onOk={() => void submit()}
      onCancel={() => {
        if (!submitting) {
          onClose()
        }
      }}
      destroyOnHidden
    >
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        <span>{t('deviceAgent.lost.mark.target', { store: storeLabel, device: deviceText })}</span>
        <Typography.Text type="secondary">{t('deviceAgent.lost.mark.intro')}</Typography.Text>
        {body()}
      </Space>
    </Modal>
  )
}
