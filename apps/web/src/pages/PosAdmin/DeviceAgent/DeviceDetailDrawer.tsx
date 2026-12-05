import { Alert, Descriptions, Drawer, Empty, Grid, Space, Typography } from 'antd'
import { useTranslation } from 'react-i18next'
import type { DeviceAgentDevice } from '../../../types/deviceAgent'
import {
  DeviceAgentStatusTag,
  EMPTY_VALUE,
  formatDeviceAgentDateTime,
  formatDeviceAgentModel,
  formatDeviceAgentOutcome,
  formatDeviceAgentUpgradeWindow,
} from './cells'
import {
  DEVICE_AGENT_CASHIER_PACKAGE,
  DEVICE_AGENT_RUSTDESK_PACKAGE,
  DEVICE_AGENT_SELF_PACKAGE,
  getDeviceAgentDeviceStatus,
} from './logic'

// 标签都是短词，不让它们在窄列里折成两行。
const LABEL_NOWRAP = { label: { whiteSpace: 'nowrap' as const } }

interface DeviceDetailDrawerProps {
  device: DeviceAgentDevice | null
  storeLabel: string
  onClose: () => void
}

export default function DeviceDetailDrawer({ device, storeLabel, onClose }: DeviceDetailDrawerProps) {
  const { t } = useTranslation()
  // 抽屉宽度固定 640：平板及以上分两栏，手机宽度下抽屉占满屏幕，改成一栏。
  const columns = Grid.useBreakpoint().md ? 2 : 1
  const heartbeat = device?.lastHeartbeat ?? null

  // 认识的包显示成人话，其余按上报的包名原样当文本显示。
  const appTitle = (packageName: string) => {
    if (packageName === DEVICE_AGENT_CASHIER_PACKAGE) {
      return t('deviceAgent.columns.cashier')
    }
    if (packageName === DEVICE_AGENT_RUSTDESK_PACKAGE) {
      return t('deviceAgent.columns.rustdesk')
    }
    if (packageName === DEVICE_AGENT_SELF_PACKAGE) {
      return t('deviceAgent.title')
    }
    return packageName
  }

  const ownerText = device?.isDeviceOwner === true
    ? t('deviceAgent.detail.yes')
    : device?.isDeviceOwner === false
      ? t('deviceAgent.detail.no')
      : t('deviceAgent.detail.unknown')

  return (
    <Drawer
      open={Boolean(device)}
      title={t('deviceAgent.detail.title')}
      width={640}
      onClose={onClose}
      destroyOnHidden
      extra={device ? <DeviceAgentStatusTag status={getDeviceAgentDeviceStatus(device)} t={t} /> : null}
    >
      {device ? (
        <Space direction="vertical" size={16} style={{ width: '100%' }}>
          <Descriptions bordered size="small" column={columns} styles={LABEL_NOWRAP}>
            <Descriptions.Item label={t('deviceAgent.detail.store')} span={2}>{storeLabel}</Descriptions.Item>
            <Descriptions.Item label={t('deviceAgent.detail.deviceId')} span={2}>
              <Typography.Text code copyable style={{ overflowWrap: 'anywhere' }}>{device.deviceId}</Typography.Text>
            </Descriptions.Item>
            <Descriptions.Item label={t('deviceAgent.detail.enrolledAt')}>
              {formatDeviceAgentDateTime(device.enrolledAtUtc)}
            </Descriptions.Item>
            <Descriptions.Item label={t('deviceAgent.detail.lastHeartbeat')}>
              {formatDeviceAgentDateTime(device.lastHeartbeatAtUtc)}
            </Descriptions.Item>
            {device.revokedAtUtc ? (
              <>
                <Descriptions.Item label={t('deviceAgent.detail.revokedAt')}>
                  {formatDeviceAgentDateTime(device.revokedAtUtc)}
                </Descriptions.Item>
                <Descriptions.Item label={t('deviceAgent.detail.revokedBy')}>
                  {device.revokedBy || EMPTY_VALUE}
                </Descriptions.Item>
              </>
            ) : null}
          </Descriptions>

          {device.lastHeartbeatAtUtc ? (
            <>
              <Typography.Text type="secondary">{t('deviceAgent.detail.reportedNote')}</Typography.Text>
              <Descriptions bordered size="small" column={columns} styles={LABEL_NOWRAP}>
                <Descriptions.Item label={t('deviceAgent.detail.model')}>{formatDeviceAgentModel(device)}</Descriptions.Item>
                <Descriptions.Item label={t('deviceAgent.detail.serial')}>{device.serialNumber || EMPTY_VALUE}</Descriptions.Item>
                <Descriptions.Item label={t('deviceAgent.detail.android')}>
                  {device.androidRelease
                    ? `${device.androidRelease}${device.sdkInt === null ? '' : ` (API ${device.sdkInt})`}`
                    : EMPTY_VALUE}
                </Descriptions.Item>
                <Descriptions.Item label={t('deviceAgent.detail.securityPatch')}>
                  {device.securityPatch || EMPTY_VALUE}
                </Descriptions.Item>
                <Descriptions.Item label={t('deviceAgent.detail.agentVersion')}>
                  {device.agentVersionName
                    ? `${device.agentVersionName}${device.agentVersionCode === null ? '' : ` (${device.agentVersionCode})`}`
                    : EMPTY_VALUE}
                </Descriptions.Item>
                <Descriptions.Item label={t('deviceAgent.detail.deviceOwner')}>{ownerText}</Descriptions.Item>
                <Descriptions.Item label={t('deviceAgent.detail.appliedPolicy')} span={2}>
                  {device.appliedPolicyVersion
                    ? t('deviceAgent.policyVersion', { version: device.appliedPolicyVersion })
                    : EMPTY_VALUE}
                </Descriptions.Item>
                <Descriptions.Item label={t('deviceAgent.detail.cashier')} span={2}>
                  {heartbeat?.cashier ? (
                    <Space size={8} wrap>
                      <Typography.Text style={{ overflowWrap: 'anywhere' }}>
                        {t('deviceAgent.detail.cashierValue', {
                          deviceCode: heartbeat.cashier.deviceCode,
                          storeCode: heartbeat.cashier.storeCode,
                        })}
                      </Typography.Text>
                      {/* 管家登记的门店和收银机注册的门店不是同一个：多半是平板换了店没重新登记，提醒核对。 */}
                      {heartbeat.cashier.storeCode !== device.storeCode ? (
                        <Typography.Text type="warning">{t('deviceAgent.detail.cashierStoreMismatch')}</Typography.Text>
                      ) : null}
                    </Space>
                  ) : (
                    <Typography.Text type="secondary">{t('deviceAgent.detail.cashierNone')}</Typography.Text>
                  )}
                </Descriptions.Item>
              </Descriptions>

              {heartbeat && heartbeat.policyProblems.length > 0 ? (
                <Alert
                  type="warning"
                  showIcon
                  message={t('deviceAgent.detail.problems')}
                  description={(
                    <ul style={{ margin: 0, paddingInlineStart: 18 }}>
                      {heartbeat.policyProblems.map((problem, index) => (
                        <li key={`${index}-${problem}`} style={{ overflowWrap: 'anywhere' }}>{problem}</li>
                      ))}
                    </ul>
                  )}
                />
              ) : null}

              <Typography.Text strong>{t('deviceAgent.detail.apps')}</Typography.Text>
              {heartbeat && heartbeat.apps.length > 0 ? heartbeat.apps.map((app) => (
                <Descriptions
                  key={app.packageName}
                  bordered
                  size="small"
                  column={columns}
                  styles={LABEL_NOWRAP}
                  title={(
                    <Space size={8} wrap>
                      <span>{appTitle(app.packageName)}</span>
                      {appTitle(app.packageName) === app.packageName ? null : (
                        <Typography.Text type="secondary" style={{ fontSize: 12, fontWeight: 400 }}>
                          {app.packageName}
                        </Typography.Text>
                      )}
                    </Space>
                  )}
                >
                  <Descriptions.Item label={t('deviceAgent.detail.installed')}>
                    {app.installedVersionCode ?? t('deviceAgent.app.notInstalled')}
                  </Descriptions.Item>
                  <Descriptions.Item label={t('deviceAgent.detail.target')}>
                    {app.targetVersionCode ?? t('deviceAgent.app.unmanaged')}
                  </Descriptions.Item>
                  <Descriptions.Item label={t('deviceAgent.detail.installer')} span={2}>
                    <span style={{ overflowWrap: 'anywhere' }}>{app.installerPackage || EMPTY_VALUE}</span>
                  </Descriptions.Item>
                  <Descriptions.Item label={t('deviceAgent.detail.lastOutcome')}>
                    {formatDeviceAgentOutcome(app.lastOutcome, t)}
                  </Descriptions.Item>
                  <Descriptions.Item label={t('deviceAgent.detail.failures')}>{app.failures}</Descriptions.Item>
                  {app.lastDetail ? (
                    <Descriptions.Item label={t('deviceAgent.detail.outcomeDetail')} span={2}>
                      <span style={{ overflowWrap: 'anywhere' }}>{app.lastDetail}</span>
                    </Descriptions.Item>
                  ) : null}
                  {app.upgradeWindow || app.waitingForUpgradeWindow ? (
                    <Descriptions.Item label={t('deviceAgent.detail.upgradeWindow')} span={2}>
                      <Space size={8} wrap>
                        <span>{formatDeviceAgentUpgradeWindow(app) ?? EMPTY_VALUE}</span>
                        {app.waitingForUpgradeWindow ? (
                          <Typography.Text type="secondary">{t('deviceAgent.detail.upgradeWindowWaiting')}</Typography.Text>
                        ) : null}
                      </Space>
                    </Descriptions.Item>
                  ) : null}
                  {app.failures > 0 && app.nextAttemptAtMs > 0 ? (
                    <Descriptions.Item label={t('deviceAgent.detail.nextAttempt')} span={2}>
                      {formatDeviceAgentDateTime(app.nextAttemptAtMs)}
                    </Descriptions.Item>
                  ) : null}
                </Descriptions>
              )) : (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('deviceAgent.detail.noApps')} />
              )}
            </>
          ) : (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('deviceAgent.detail.noHeartbeat')} />
          )}
        </Space>
      ) : null}
    </Drawer>
  )
}
