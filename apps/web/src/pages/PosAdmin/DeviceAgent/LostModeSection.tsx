import { EyeOutlined } from '@ant-design/icons'
import { Alert, Button, Descriptions, Space, Typography, theme } from 'antd'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { DeviceAgentLostCaseSummary } from '../../../types/deviceAgent'
import { DeviceAgentLostTag, EMPTY_VALUE, formatDeviceAgentDateTime } from './cells'
import { LostPinModal } from './LostCaseModals'
import LostCaseView from './LostCaseView'
import { formatDeviceAgentLostReason } from './lostLogic'

const LABEL_NOWRAP = { label: { whiteSpace: 'nowrap' as const } }

interface LostModeSectionProps {
  /** 设备行里带的案件摘要。 */
  lostCase: DeviceAgentLostCaseSummary
  deviceText: string
  canLostMode: boolean
  canViewLostPin: boolean
  canTakePhoto: boolean
  canViewLocation: boolean
  refreshToken: number
  onChanged: () => Promise<void>
}

/**
 * 平板详情「查找设备」最上面的丢失模式小节：只在平板丢失中、或等平板确认解除时出现。
 * 有 LostMode 权限的看整个案件；没有的只看设备行自带的摘要，不请求案件接口。
 */
export default function LostModeSection({
  lostCase,
  deviceText,
  canLostMode,
  canViewLostPin,
  canTakePhoto,
  canViewLocation,
  refreshToken,
  onChanged,
}: LostModeSectionProps) {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const [pinOpen, setPinOpen] = useState(false)
  // 红框（等平板确认时橙框）圈住整个小节，和下面平时也在的内容分开。
  const frame = {
    border: `1px solid ${lostCase.status === 'OPEN' ? token.colorErrorBorder : token.colorWarningBorder}`,
    borderRadius: token.borderRadiusLG,
    padding: 12,
  }

  if (canLostMode) {
    return (
      <div style={frame}>
        <LostCaseView
          caseId={lostCase.caseId}
          deviceText={deviceText}
          canViewLostPin={canViewLostPin}
          canTakePhoto={canTakePhoto}
          canViewLocation={canViewLocation}
          refreshToken={refreshToken}
          onChanged={onChanged}
        />
      </div>
    )
  }

  return (
    <div style={frame}>
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        <Alert type="info" showIcon message={t('deviceAgent.lost.noPermission')} />
        <Descriptions
          bordered
          size="small"
          column={1}
          styles={LABEL_NOWRAP}
          title={(
            <Space size={8} wrap>
              <span>{t('deviceAgent.lost.title')}</span>
              <DeviceAgentLostTag status={lostCase.status} t={t} />
              <Typography.Text type="secondary" style={{ fontWeight: 400 }}>{t('deviceAgent.lost.caseNumber', { id: lostCase.caseId })}</Typography.Text>
            </Space>
          )}
          extra={canViewLostPin ? (
            <Button size="small" icon={<EyeOutlined />} onClick={() => setPinOpen(true)}>{t('deviceAgent.lost.pin.action')}</Button>
          ) : null}
        >
          <Descriptions.Item label={t('deviceAgent.lost.fields.reason')}>
            {formatDeviceAgentLostReason(lostCase.reasonCode, t) ?? EMPTY_VALUE}
          </Descriptions.Item>
          <Descriptions.Item label={t('deviceAgent.lost.fields.marked')}>{formatDeviceAgentDateTime(lostCase.markedAtUtc)}</Descriptions.Item>
          <Descriptions.Item label={t('deviceAgent.lost.fields.lock')}>
            {lostCase.lockedAtUtc
              ? t('deviceAgent.lost.locked', { at: formatDeviceAgentDateTime(lostCase.lockedAtUtc) })
              : t(lostCase.status === 'OPEN' ? 'deviceAgent.lost.waitingForLock' : 'deviceAgent.lost.neverLocked')}
          </Descriptions.Item>
          <Descriptions.Item label={t('deviceAgent.lost.fields.lastContact')}>{formatDeviceAgentDateTime(lostCase.lastContactAtUtc)}</Descriptions.Item>
        </Descriptions>
        {canViewLostPin ? (
          <LostPinModal
            open={pinOpen}
            caseId={lostCase.caseId}
            deviceText={deviceText}
            onClose={() => setPinOpen(false)}
            onViewed={() => undefined}
          />
        ) : null}
      </Space>
    </div>
  )
}
