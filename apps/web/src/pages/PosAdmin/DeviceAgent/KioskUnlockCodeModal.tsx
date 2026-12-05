import { Alert, Button, Descriptions, Form, Input, Modal, Radio, Space, Typography, message } from 'antd'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { createDeviceAgentKioskUnlockCode } from '../../../services/deviceAgentService'
import type { DeviceAgentDevice, DeviceAgentKioskUnlockAction } from '../../../types/deviceAgent'

import { formatDeviceAgentModel } from './cells'
import {
  DEVICE_AGENT_KIOSK_UNLOCK_ACTIONS,
  normalizeDeviceAgentKioskChallenge,
  resolveDeviceAgentErrorMessage,
} from './logic'

interface UnlockFormValues {
  challenge: string
  action: DeviceAgentKioskUnlockAction
}

interface UnlockResult {
  code: string
  challenge: string
  action: DeviceAgentKioskUnlockAction
}

interface KioskUnlockCodeModalProps {
  /** 要生成应答码的平板；为 null 时弹窗关闭。 */
  device: DeviceAgentDevice | null
  storeLabel: (storeCode: string) => string
  onClose: () => void
}

/**
 * 锁机应答码：店员把平板上显示的口令报给总部，总部选好动作生成应答码，再念给店员在平板上输入。
 * 应答码只放在这个弹窗的状态里，关掉就丢，不进列表、不写日志。
 */
export default function KioskUnlockCodeModal({ device, storeLabel, onClose }: KioskUnlockCodeModalProps) {
  const { t } = useTranslation()
  const [form] = Form.useForm<UnlockFormValues>()
  const [submitting, setSubmitting] = useState(false)
  const [result, setResult] = useState<UnlockResult | null>(null)
  const action = Form.useWatch('action', form)
  const localizedErrors = useMemo<Record<string, string>>(() => ({
    DEVICE_AGENT_INVALID_REQUEST: t('deviceAgent.unlock.invalidRequest'),
    DEVICE_AGENT_DEVICE_NOT_FOUND: t('deviceAgent.errors.DEVICE_AGENT_DEVICE_NOT_FOUND'),
  }), [t])

  const close = () => {
    if (submitting) {
      return
    }
    // 表单实例和结果挂在本组件上，弹窗内容销毁后仍会留着；关闭时清掉，下次打开不会看到上一台平板的应答码。
    form.resetFields()
    setResult(null)
    onClose()
  }

  const submit = async (values: UnlockFormValues) => {
    const challenge = normalizeDeviceAgentKioskChallenge(values.challenge ?? '')
    if (!device || !challenge) {
      return
    }
    setSubmitting(true)
    try {
      const code = await createDeviceAgentKioskUnlockCode(device.deviceId, challenge, values.action)
      setResult({ code, challenge, action: values.action })
    } catch (error) {
      console.error('Create kiosk unlock code failed', error)
      message.error(resolveDeviceAgentErrorMessage(error, t('deviceAgent.unlock.failed'), localizedErrors))
    } finally {
      setSubmitting(false)
    }
  }

  const footer = result
    ? [
        <Button
          key="again"
          onClick={() => {
            // 再生成一个：口令一般会换，清掉口令，保留动作。
            form.setFieldValue('challenge', '')
            setResult(null)
          }}
        >
          {t('deviceAgent.unlock.again')}
        </Button>,
        <Button key="done" type="primary" onClick={close}>{t('deviceAgent.unlock.done')}</Button>,
      ]
    : [
        <Button key="cancel" onClick={close} disabled={submitting}>{t('common.cancel')}</Button>,
        <Button key="generate" type="primary" loading={submitting} onClick={() => form.submit()}>
          {t('deviceAgent.unlock.generate')}
        </Button>,
      ]

  return (
    <Modal
      open={Boolean(device)}
      title={t('deviceAgent.unlock.title')}
      footer={footer}
      onCancel={close}
      maskClosable={false}
      destroyOnHidden
    >
      {device ? (
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Descriptions
            size="small"
            column={1}
            items={[
              {
                key: 'device',
                label: t('deviceAgent.unlock.device'),
                children: `${storeLabel(device.storeCode)} · ${device.serialNumber || formatDeviceAgentModel(device)}`,
              },
            ]}
          />
          {device.revokedAtUtc ? <Alert type="info" showIcon message={t('deviceAgent.unlock.revokedNote')} /> : null}
          {result ? (
            <Space direction="vertical" size={4} style={{ width: '100%', alignItems: 'center', textAlign: 'center', padding: '8px 0' }}>
              <Typography.Text type="secondary">{t('deviceAgent.unlock.codeTitle')}</Typography.Text>
              {/* 分成两组念更不容易出错；复制的是不带空格的原文。 */}
              <Typography.Text
                copyable={{ text: result.code }}
                style={{ fontSize: 32, fontWeight: 600, letterSpacing: 4, fontVariantNumeric: 'tabular-nums' }}
              >
                {`${result.code.slice(0, 4)} ${result.code.slice(4)}`}
              </Typography.Text>
              <Typography.Text type="secondary">
                {t('deviceAgent.unlock.codeFor', {
                  challenge: result.challenge,
                  action: t(`deviceAgent.unlock.actions.${result.action}`),
                })}
              </Typography.Text>
              <Typography.Paragraph type="secondary" style={{ marginBottom: 0, marginTop: 8 }}>
                {t('deviceAgent.unlock.codeHint')}
              </Typography.Paragraph>
            </Space>
          ) : null}
          {/* 出了应答码后表单只是藏起来、不卸载：「再生成一个」要接着用同一个表单（保留动作、清掉口令）。 */}
          <div hidden={Boolean(result)}>
            <Space direction="vertical" size={12} style={{ width: '100%' }}>
              <Typography.Paragraph style={{ marginBottom: 0 }}>{t('deviceAgent.unlock.intro')}</Typography.Paragraph>
              <Form<UnlockFormValues>
                form={form}
                layout="vertical"
                requiredMark={false}
                disabled={submitting}
                onFinish={(values) => void submit(values)}
              >
                <Form.Item
                  name="challenge"
                  label={t('deviceAgent.unlock.challenge')}
                  rules={[
                    { required: true, message: t('deviceAgent.unlock.challengeRequired') },
                    {
                      validator: (_, value: string | undefined) => (
                        !value || normalizeDeviceAgentKioskChallenge(value)
                          ? Promise.resolve()
                          : Promise.reject(new Error(t('deviceAgent.unlock.challengeInvalid')))
                      ),
                    },
                  ]}
                >
                  <Input
                    autoFocus
                    autoComplete="off"
                    maxLength={16}
                    placeholder={t('deviceAgent.unlock.challengePlaceholder')}
                    style={{ maxWidth: 240, fontFamily: 'monospace', textTransform: 'uppercase', letterSpacing: 2 }}
                  />
                </Form.Item>
                <Form.Item
                  name="action"
                  label={t('deviceAgent.unlock.action')}
                  rules={[{ required: true, message: t('deviceAgent.unlock.actionRequired') }]}
                  extra={action
                    ? t(`deviceAgent.unlock.actionHints.${action === 'suspend' ? 'suspend' : 'maintenance'}`)
                    : undefined}
                  style={{ marginBottom: 0 }}
                >
                  <Radio.Group style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {DEVICE_AGENT_KIOSK_UNLOCK_ACTIONS.map((item) => (
                      <Radio key={item} value={item}>{t(`deviceAgent.unlock.actions.${item}`)}</Radio>
                    ))}
                  </Radio.Group>
                </Form.Item>
              </Form>
            </Space>
          </div>
        </Space>
      ) : null}
    </Modal>
  )
}
