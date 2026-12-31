import { QRCodeSVG } from '@rc-component/qrcode'
import { Alert, Button, Descriptions, Divider, Form, Input, Modal, Select, Space, Typography, message } from 'antd'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { createDeviceAgentEnrollmentToken } from '../../../services/deviceAgentService'
import type { DeviceAgentEnrollmentTokenCreated } from '../../../types/deviceAgent'
import type { StoreOption } from '../../../types/deviceRegistration'
import { copyTextToClipboard } from '../../../utils/clipboard'
import { formatDeviceAgentDateTime } from './cells'
import {
  DEVICE_AGENT_DEFAULT_TOKEN_VALIDITY_MINUTES,
  DEVICE_AGENT_TOKEN_VALIDITY_MINUTES,
  resolveDeviceAgentErrorMessage,
} from './logic'

interface EnrollmentTokenFormValues {
  storeCode: string
  validMinutes: number
  note?: string
}

interface EnrollmentTokenModalProps {
  open: boolean
  stores: StoreOption[]
  storeLabel: (storeCode: string) => string
  onClose: () => void
}

/** 生成开通码：先填门店和有效期，生成后只显示这一次明文，关闭即从页面状态里清掉。 */
export default function EnrollmentTokenModal({ open, stores, storeLabel, onClose }: EnrollmentTokenModalProps) {
  const { t } = useTranslation()
  const [form] = Form.useForm<EnrollmentTokenFormValues>()
  const [submitting, setSubmitting] = useState(false)
  const [created, setCreated] = useState<DeviceAgentEnrollmentTokenCreated | null>(null)

  const storeOptions = useMemo(
    () => stores.map((store) => ({ label: `${store.storeCode} / ${store.storeName}`, value: store.storeCode })),
    [stores],
  )
  const localizedErrors = useMemo<Record<string, string>>(() => ({
    DEVICE_AGENT_INVALID_REQUEST: t('deviceAgent.errors.DEVICE_AGENT_INVALID_REQUEST'),
    DEVICE_AGENT_STORE_NOT_FOUND: t('deviceAgent.errors.DEVICE_AGENT_STORE_NOT_FOUND'),
  }), [t])

  const close = () => {
    // 明文开通码只活在这个弹窗里：关掉就清空，之后任何地方都查不到。
    setCreated(null)
    form.resetFields()
    onClose()
  }

  const submit = async (values: EnrollmentTokenFormValues) => {
    setSubmitting(true)
    try {
      setCreated(await createDeviceAgentEnrollmentToken(values))
    } catch (error) {
      console.error('Create device agent enrollment token failed', error)
      message.error(resolveDeviceAgentErrorMessage(error, t('deviceAgent.token.failed'), localizedErrors))
    } finally {
      setSubmitting(false)
    }
  }

  if (created) {
    return (
      <Modal
        open={open}
        title={t('deviceAgent.token.createdTitle')}
        onCancel={close}
        maskClosable={false}
        destroyOnHidden
        footer={(
          <Space wrap>
            <Button
              onClick={() => void copyTextToClipboard(created.token, {
                successMessage: t('deviceAgent.token.copied'),
                failureMessage: t('deviceAgent.token.copyFailed'),
              })}
            >
              {t('deviceAgent.token.copy')}
            </Button>
            <Button type="primary" onClick={close}>{t('common.close')}</Button>
          </Space>
        )}
      >
        <Space direction="vertical" size={16} style={{ width: '100%' }}>
          {created.provisioningQrPayload ? (
            <>
              <Typography.Text strong>{t('deviceAgent.token.qrTitle')}</Typography.Text>
              {/* 白底 + 四模块静区写进 SVG：深色主题下也能扫。内容约 530 字节，纠错取 L 让每个点更大。 */}
              <div style={{ width: '100%', maxWidth: 320, margin: '0 auto' }}>
                <QRCodeSVG
                  value={created.provisioningQrPayload}
                  size={320}
                  marginSize={4}
                  level="L"
                  title={t('deviceAgent.token.qrAlt')}
                  style={{ display: 'block', width: '100%', height: 'auto' }}
                />
              </div>
              <Typography.Paragraph style={{ marginBottom: 0 }}>
                {t('deviceAgent.token.qrHowTo', { storeCode: created.storeCode })}
              </Typography.Paragraph>
              <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
                {t('deviceAgent.token.qrWelcomeOnly')}
              </Typography.Paragraph>
              <Divider plain style={{ margin: 0 }}>{t('deviceAgent.token.manualTitle')}</Divider>
            </>
          ) : (
            <Alert type="info" showIcon message={t('deviceAgent.token.qrUnavailable')} />
          )}
          {/* 只含开通码的二维码，给管家登记页的「扫二维码」用。上面那个有 80 多个点宽，平板斜着拿不好认；
              这个只有 25 个点宽，离远、斜着都扫得到。管家两个都认，但开机向导只认上面那个。 */}
          <div style={{ width: 168, margin: '0 auto' }}>
            <QRCodeSVG
              value={created.token}
              size={168}
              marginSize={4}
              level="M"
              title={t('deviceAgent.token.codeQrAlt')}
              style={{ display: 'block' }}
            />
          </div>
          {/* 平板上可能要手敲，所以用等宽大字、5 位一组原样显示 */}
          <Typography.Text
            copyable={{ text: created.token }}
            style={{
              display: 'block',
              textAlign: 'center',
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
              fontSize: 22,
              fontWeight: 600,
              letterSpacing: 1,
              overflowWrap: 'anywhere',
            }}
          >
            {created.token}
          </Typography.Text>
          <Descriptions bordered size="small" column={1}>
            <Descriptions.Item label={t('deviceAgent.token.store')}>{storeLabel(created.storeCode)}</Descriptions.Item>
            <Descriptions.Item label={t('deviceAgent.token.expiresAt')}>
              {formatDeviceAgentDateTime(created.expiresAtUtc)}
            </Descriptions.Item>
          </Descriptions>
          <Typography.Paragraph style={{ marginBottom: 0 }}>
            {t('deviceAgent.token.howTo', { storeCode: created.storeCode })}
          </Typography.Paragraph>
          <Alert type="warning" showIcon message={t('deviceAgent.token.oneTimeWarning')} />
        </Space>
      </Modal>
    )
  }

  return (
    <Modal
      open={open}
      title={t('deviceAgent.token.title')}
      okText={t('deviceAgent.token.create')}
      cancelText={t('common.cancel')}
      confirmLoading={submitting}
      onOk={() => form.submit()}
      onCancel={close}
      destroyOnHidden
    >
      <Form<EnrollmentTokenFormValues>
        form={form}
        layout="vertical"
        initialValues={{ validMinutes: DEVICE_AGENT_DEFAULT_TOKEN_VALIDITY_MINUTES }}
        onFinish={(values) => void submit(values)}
      >
        <Form.Item
          name="storeCode"
          label={t('deviceAgent.token.store')}
          rules={[{ required: true, message: t('deviceAgent.token.storeRequired') }]}
        >
          <Select
            showSearch
            optionFilterProp="label"
            placeholder={t('deviceAgent.token.storePlaceholder')}
            options={storeOptions}
          />
        </Form.Item>
        <Form.Item name="validMinutes" label={t('deviceAgent.token.validity')}>
          <Select
            options={DEVICE_AGENT_TOKEN_VALIDITY_MINUTES.map((minutes) => ({
              label: t(`deviceAgent.token.validityOptions.${minutes}`),
              value: minutes,
            }))}
          />
        </Form.Item>
        <Form.Item name="note" label={t('deviceAgent.token.note')}>
          <Input.TextArea rows={2} maxLength={200} showCount placeholder={t('deviceAgent.token.notePlaceholder')} />
        </Form.Item>
      </Form>
    </Modal>
  )
}
