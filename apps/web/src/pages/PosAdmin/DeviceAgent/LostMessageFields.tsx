import { Form, Input } from 'antd'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  DEVICE_AGENT_LOST_MESSAGE_MAX_LENGTH,
  DEVICE_AGENT_LOST_PHONE_MAX_LENGTH,
  checkDeviceAgentLostMessage,
  checkDeviceAgentLostPhone,
} from './lostLogic'

interface LostMessageFieldsProps {
  contactPhone: string
  message: string
  onChange: (next: { contactPhone?: string; message?: string }) => void
}

/** 锁屏上显示的电话和留言：标记丢失、修改留言两个弹窗共用，校验口径一致。填过之后才标红。 */
export default function LostMessageFields({ contactPhone, message, onChange }: LostMessageFieldsProps) {
  const { t } = useTranslation()
  const [phoneTouched, setPhoneTouched] = useState(false)
  const phoneIssue = phoneTouched ? checkDeviceAgentLostPhone(contactPhone) : null
  const messageIssue = checkDeviceAgentLostMessage(message)
  return (
    <>
      <Form.Item
        label={t('deviceAgent.lost.fields.phone')}
        required
        validateStatus={phoneIssue ? 'error' : undefined}
        help={phoneIssue ? t(`deviceAgent.lost.phoneIssue.${phoneIssue}`, { max: DEVICE_AGENT_LOST_PHONE_MAX_LENGTH }) : undefined}
        extra={t('deviceAgent.lost.phoneHint')}
      >
        <Input
          value={contactPhone}
          onChange={(event) => onChange({ contactPhone: event.target.value })}
          onBlur={() => setPhoneTouched(true)}
          maxLength={DEVICE_AGENT_LOST_PHONE_MAX_LENGTH}
          inputMode="tel"
          autoComplete="off"
          placeholder="02 9000 0000"
          style={{ maxWidth: 240 }}
        />
      </Form.Item>
      <Form.Item
        label={t('deviceAgent.lost.fields.message')}
        required
        validateStatus={messageIssue ? 'error' : undefined}
        help={messageIssue
          ? t(`deviceAgent.lost.messageIssue.${messageIssue}`, { max: DEVICE_AGENT_LOST_MESSAGE_MAX_LENGTH })
          : undefined}
      >
        <Input.TextArea
          value={message}
          onChange={(event) => onChange({ message: event.target.value })}
          maxLength={DEVICE_AGENT_LOST_MESSAGE_MAX_LENGTH}
          showCount
          autoSize={{ minRows: 2, maxRows: 4 }}
        />
      </Form.Item>
    </>
  )
}
