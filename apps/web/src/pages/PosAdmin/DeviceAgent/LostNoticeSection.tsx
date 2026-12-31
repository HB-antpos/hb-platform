import { Form, Input, Typography } from 'antd'
import { useTranslation } from 'react-i18next'
import { createDefaultDeviceAgentLostNotice, normalizeDeviceAgentLostNotice } from '../../../services/deviceAgentService'
import type { DeviceAgentPolicyDocument } from '../../../types/deviceAgent'
import {
  DEVICE_AGENT_LOST_NOTICE_KINDS,
  DEVICE_AGENT_LOST_NOTICE_TEXT_LIMITS,
  DEVICE_AGENT_LOST_PHONE_MAX_LENGTH,
  splitDeviceAgentLostMessage,
  type DeviceAgentLostNoticeKind,
} from './lostNoticeLogic'
import { PolicySection } from './policyFormParts'

const BASE = ['findDevice', 'lostNotice'] as const
const DEFAULTS = createDefaultDeviceAgentLostNotice()

/**
 * 平板全屏页的缩小预览。中英文同屏、不随界面语言变；最下面的「已锁定」两行是平板自己写的告知内容，后台改不掉，
 * 照样画出来，免得总部以为漏了又在留言里写一遍。
 */
function LostNoticePreview({ kind }: { kind: DeviceAgentLostNoticeKind }) {
  const { t } = useTranslation()
  const form = Form.useFormInstance<DeviceAgentPolicyDocument>()
  // 留空的按默认显示，与保存后平板上看到的一致。
  const notice = normalizeDeviceAgentLostNotice(Form.useWatch([...BASE], { form, preserve: true }))
  const text = notice[kind]
  return (
    <div className={`da-lost-preview is-${kind}`} role="img" aria-label={t('deviceAgent.policy.findDevice.lostNotice.preview')}>
      <div className="da-lost-preview-title">
        <span>{text.titleEn}</span>
        <span className="da-lost-preview-title-zh">{text.titleZh}</span>
      </div>
      <div className="da-lost-preview-message">{splitDeviceAgentLostMessage(text.message)}</div>
      <div className="da-lost-preview-phone">
        {notice.contactPhone || t('deviceAgent.policy.findDevice.lostNotice.previewNoPhone')}
      </div>
      <div className="da-lost-preview-fixed">
        {kind === 'lost'
          ? 'It is locked. It may be sending its location and taking photos.\n本设备已锁定，可能正在定位和拍照。'
          : 'This tablet is locked.\n本设备已锁定。'}
      </div>
    </div>
  )
}

/** 平板丢失时显示什么：默认电话，以及报失、员工未归还两套文字。查找设备关着也能先填好。 */
export default function LostNoticeSection() {
  const { t } = useTranslation()
  return (
    <PolicySection title={t('deviceAgent.policy.findDevice.lostNotice.title')}>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
        {t('deviceAgent.policy.findDevice.lostNotice.note')}
      </Typography.Paragraph>
      <Form.Item
        name={[...BASE, 'contactPhone']}
        label={t('deviceAgent.policy.findDevice.lostNotice.contactPhone')}
        extra={t('deviceAgent.policy.findDevice.lostNotice.contactPhoneHint')}
      >
        <Input
          maxLength={DEVICE_AGENT_LOST_PHONE_MAX_LENGTH}
          inputMode="tel"
          autoComplete="off"
          allowClear
          placeholder="02 9000 0000"
          style={{ maxWidth: 240 }}
        />
      </Form.Item>
      <div className="da-lost-notice-kinds">
        {DEVICE_AGENT_LOST_NOTICE_KINDS.map((kind) => (
          <div key={kind} className="da-lost-notice-kind">
            <Typography.Text strong>{t(`deviceAgent.policy.findDevice.lostNotice.kinds.${kind}`)}</Typography.Text>
            <LostNoticePreview kind={kind} />
            {(['titleEn', 'titleZh'] as const).map((key) => (
              <Form.Item key={key} name={[...BASE, kind, key]} label={t(`deviceAgent.policy.findDevice.lostNotice.${key}`)}>
                <Input
                  maxLength={DEVICE_AGENT_LOST_NOTICE_TEXT_LIMITS[key]}
                  showCount
                  placeholder={DEFAULTS[kind][key]}
                />
              </Form.Item>
            ))}
            <Form.Item
              name={[...BASE, kind, 'message']}
              label={t('deviceAgent.policy.findDevice.lostNotice.message')}
              style={{ marginBottom: 12 }}
            >
              <Input.TextArea
                maxLength={DEVICE_AGENT_LOST_NOTICE_TEXT_LIMITS.message}
                showCount
                autoSize={{ minRows: 3, maxRows: 5 }}
                placeholder={DEFAULTS[kind].message}
              />
            </Form.Item>
          </div>
        ))}
      </div>
    </PolicySection>
  )
}
