import { Alert, Button, Space } from 'antd'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { DeviceAgentDevice } from '../../../types/deviceAgent'
import { formatDeviceAgentDateTime, formatDeviceAgentModel } from './cells'
import { countDeviceAgentOpenLostCases, getDeviceAgentLostReconnected } from './lostLogic'

interface LostBannerProps {
  devices: DeviceAgentDevice[]
  storeLabel: (storeCode: string) => string
  onOpenCases: () => void
  onOpenDevice: (deviceId: string) => void
}

/**
 * 页面顶部的横幅：有几台平板处于丢失模式，点开是案件列表；没有就不占地方。
 * 平时橙色。有平板重新联网、还没人点「知道了」时变红，并列出是哪几台，点了直接打开那台平板的详情。
 */
export default function LostBanner({ devices, storeLabel, onOpenCases, onOpenDevice }: LostBannerProps) {
  const { t } = useTranslation()
  const openCount = useMemo(() => countDeviceAgentOpenLostCases(devices), [devices])
  const reconnected = useMemo(() => getDeviceAgentLostReconnected(devices), [devices])
  if (openCount === 0) {
    return null
  }
  return (
    <Alert
      type={reconnected.length > 0 ? 'error' : 'warning'}
      showIcon
      message={t('deviceAgent.lost.banner.open', { count: openCount })}
      action={<Button size="small" onClick={onOpenCases}>{t('deviceAgent.lost.cases.title')}</Button>}
      description={reconnected.length > 0 ? (
        <Space direction="vertical" size={0} style={{ width: '100%' }}>
          <span>{t('deviceAgent.lost.banner.reconnected', { count: reconnected.length })}</span>
          {reconnected.map((device) => (
            <Button
              key={device.deviceId}
              type="link"
              size="small"
              // 门店名较长、窄屏时折行，不撑出横幅。
              style={{ padding: 0, height: 'auto', whiteSpace: 'normal', textAlign: 'start' }}
              onClick={() => onOpenDevice(device.deviceId)}
            >
              {t('deviceAgent.lost.banner.line', {
                store: storeLabel(device.storeCode),
                device: device.serialNumber || formatDeviceAgentModel(device),
                at: formatDeviceAgentDateTime(device.lostCase?.lastReconnectAtUtc),
              })}
            </Button>
          ))}
        </Space>
      ) : undefined}
    />
  )
}
