import { Alert, DatePicker, Form, Modal, Typography } from 'antd'
import dayjs from 'dayjs'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { renewUnwelcomeEntry } from '../../../services/faceMatchService'
import type { FaceUnwelcomeEntry } from '../../../types/faceMatch'
import { formatDateTime } from '../FaceCameras/logic'
import {
  DATE_FORMAT,
  UNWELCOME_MAX_EXPIRY_MONTHS,
  expiryToUtcIso,
  isEntryInRenewalGrace,
  isRenewAtMax,
  maxExpiryDay,
  renewMinDay,
  validateRenewExpiry,
} from './logic'
import { NUMERIC_STYLE } from './shared'

interface RenewEntryModalProps {
  /** 要续期的条目快照。父组件只在点「续期」后才挂载本组件（挂载即打开，关闭即卸载），并以 entryId 作 key。 */
  entry: FaceUnwelcomeEntry
  /** 错误 → 文案（调用方负责翻译，统一经 describeFaceMatchError）。 */
  describeError: (error: unknown) => string
  /** 续期成功后通知列表刷新。 */
  onRenewed: (renewed: FaceUnwelcomeEntry) => void
  onClose: () => void
}

/**
 * 名单条目续期：选一个新的到期日，确认后提交（本弹框就是续期的二次确认）。
 * 生效中的条目只是把到期日往后延；已到期、参考照片还留着的条目续期后会重新建档并恢复生效。
 * 日期规则与提交条目一致，再加一条「必须晚于原到期日」：最早 = max(明天, 原到期日的后一天)，最晚 = 今天起 12 个月；
 * 提交的是所选日期当天本地 0 点对应的 UTC 时刻（与提交条目共用 expiryToUtcIso）。前端先校验，服务端强制。
 * 原到期日已顶到上限时没有可选日期：只提示、不能提交。
 */
export default function RenewEntryModal({ entry, describeError, onRenewed, onClose }: RenewEntryModalProps) {
  const { t } = useTranslation()
  const [expiresOn, setExpiresOn] = useState('')
  const [showErrors, setShowErrors] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)

  const earliest = renewMinDay(entry.expiresAtUtc)
  const latest = maxExpiryDay()
  const atMax = isRenewAtMax(entry.expiresAtUtc)
  const issue = validateRenewExpiry(expiresOn, entry.expiresAtUtc)
  const invalid = showErrors && issue !== null
  // 与列表「到期日」列同一种写法：本地时区的日历日。
  const currentExpiry = formatDateTime(entry.expiresAtUtc).slice(0, 10)

  const submit = async () => {
    setShowErrors(true)
    if (atMax || issue) return
    setSubmitting(true)
    setErrorText(null)
    try {
      onRenewed(await renewUnwelcomeEntry(entry.entryId, expiryToUtcIso(expiresOn)))
      onClose()
    } catch (error) {
      setErrorText(describeError(error))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal
      open
      title={t('faceMatch.unwelcome.renew.title')}
      okText={t('faceMatch.unwelcome.renew.ok')}
      cancelText={t('faceMatch.common.cancel')}
      okButtonProps={{ disabled: atMax }}
      confirmLoading={submitting}
      cancelButtonProps={{ disabled: submitting }}
      maskClosable={false}
      keyboard={!submitting}
      closable={!submitting}
      destroyOnHidden
      onOk={() => void submit()}
      onCancel={() => {
        if (!submitting) onClose()
      }}
    >
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
        message={
          isEntryInRenewalGrace(entry)
            ? t('faceMatch.unwelcome.renew.contentExpired', { until: formatDateTime(entry.renewableUntilUtc).slice(0, 10) })
            : t('faceMatch.unwelcome.renew.contentActive', { months: UNWELCOME_MAX_EXPIRY_MONTHS })
        }
      />
      <Form layout="vertical" autoComplete="off">
        <Form.Item label={t('faceMatch.unwelcome.renew.currentExpiry')} style={{ marginBottom: 12 }}>
          <Typography.Text style={NUMERIC_STYLE}>{currentExpiry}</Typography.Text>
        </Form.Item>
        {atMax ? (
          <Alert type="warning" showIcon message={t('faceMatch.unwelcome.renew.atMax')} />
        ) : (
          <Form.Item
            label={t('faceMatch.unwelcome.renew.expiresOn')}
            required
            extra={t('faceMatch.unwelcome.renew.expiresHint', { earliest: earliest.format(DATE_FORMAT), latest: latest.format(DATE_FORMAT) })}
            validateStatus={invalid ? 'error' : undefined}
            help={invalid && issue ? t(issue.key, issue.params) : undefined}
          >
            <DatePicker
              style={{ width: '100%' }}
              format={DATE_FORMAT}
              value={expiresOn ? dayjs(expiresOn, DATE_FORMAT) : null}
              defaultPickerValue={earliest}
              disabledDate={(date) => date.isBefore(earliest, 'day') || date.isAfter(latest, 'day')}
              onChange={(date) => setExpiresOn(date ? date.format(DATE_FORMAT) : '')}
            />
          </Form.Item>
        )}
      </Form>
      {errorText ? <Alert type="error" showIcon message={errorText} /> : null}
    </Modal>
  )
}
