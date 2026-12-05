import { Alert, Button, Descriptions, Drawer, Empty, Grid, Space, Tag, Typography } from 'antd'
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
  getDeviceAgentCommandStage,
  getDeviceAgentDeviceStatus,
  getDeviceAgentLockResetBlocker,
  type DeviceAgentCommandStage,
} from './logic'

// 标签都是短词，不让它们在窄列里折成两行。
const LABEL_NOWRAP = { label: { whiteSpace: 'nowrap' as const } }

const COMMAND_STAGE_COLORS: Record<DeviceAgentCommandStage, string> = {
  waiting: 'blue',
  delivered: 'blue',
  done: 'green',
  failed: 'red',
  unsupported: 'red',
  unknown: 'gold',
  expired: 'default',
}

// 认识的失败原因显示成人话；其余按原文当文本显示（来自平板，不可信，不当文案键用）。
const KNOWN_LOCK_RESET_REASONS = new Set(['NO_TOKEN', 'TOKEN_NOT_ACTIVE', 'REJECTED_BY_SYSTEM', 'RESULT_NOT_REPORTED'])

interface DeviceDetailDrawerProps {
  device: DeviceAgentDevice | null
  storeLabel: string
  /** 当前账号有没有「重置受管平板锁屏密码」权限；没有就不显示按钮。 */
  canResetLockPassword: boolean
  onResetLockPassword: (device: DeviceAgentDevice) => void
  onClose: () => void
}

export default function DeviceDetailDrawer({
  device,
  storeLabel,
  canResetLockPassword,
  onResetLockPassword,
  onClose,
}: DeviceDetailDrawerProps) {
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

  const lockResetBlocker = device ? getDeviceAgentLockResetBlocker(device) : null
  const lockResetCommand = device?.latestLockResetCommand ?? null
  const lockResetStage = lockResetCommand ? getDeviceAgentCommandStage(lockResetCommand) : null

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

          <Descriptions
            bordered
            size="small"
            column={1}
            styles={LABEL_NOWRAP}
            title={t('deviceAgent.lockReset.title')}
            extra={canResetLockPassword ? (
              <Button danger size="small" disabled={lockResetBlocker !== null} onClick={() => onResetLockPassword(device)}>
                {t('deviceAgent.lockReset.action')}
              </Button>
            ) : null}
          >
            <Descriptions.Item label={t('deviceAgent.lockReset.ability')}>
              {lockResetBlocker === null ? (
                <Typography.Text type="success">{t('deviceAgent.lockReset.ready')}</Typography.Text>
              ) : (
                <Typography.Text type={lockResetBlocker === 'pending' ? undefined : 'warning'}>
                  {t(`deviceAgent.lockReset.blocked.${lockResetBlocker}`)}
                </Typography.Text>
              )}
            </Descriptions.Item>
            <Descriptions.Item label={t('deviceAgent.lockReset.latest')}>
              {lockResetCommand && lockResetStage ? (
                <Space direction="vertical" size={4}>
                  <Space size={8} wrap>
                    <Tag color={COMMAND_STAGE_COLORS[lockResetStage]} style={{ marginInlineEnd: 0 }}>
                      {t(`deviceAgent.lockReset.stage.${lockResetStage}`)}
                    </Tag>
                    <Typography.Text type="secondary">
                      {t('deviceAgent.lockReset.requestedLine', {
                        by: lockResetCommand.requestedBy || EMPTY_VALUE,
                        at: formatDeviceAgentDateTime(lockResetCommand.requestedAtUtc),
                      })}
                    </Typography.Text>
                  </Space>
                  <Typography.Text type="secondary">
                    {lockResetCommand.status === 'Pending'
                      ? t('deviceAgent.lockReset.stageHint.pending', { at: formatDeviceAgentDateTime(lockResetCommand.expiresAtUtc) })
                      : t(`deviceAgent.lockReset.stageHint.${lockResetStage}`, { at: formatDeviceAgentDateTime(lockResetCommand.finishedAtUtc) })}
                  </Typography.Text>
                  {lockResetCommand.resultDetail && lockResetStage !== 'done' ? (
                    <Typography.Text style={{ overflowWrap: 'anywhere' }}>
                      {t('deviceAgent.lockReset.reasonLine', {
                        reason: KNOWN_LOCK_RESET_REASONS.has(lockResetCommand.resultDetail)
                          ? t(`deviceAgent.lockReset.reason.${lockResetCommand.resultDetail}`)
                          : lockResetCommand.resultDetail,
                      })}
                    </Typography.Text>
                  ) : null}
                </Space>
              ) : (
                <Typography.Text type="secondary">{t('deviceAgent.lockReset.none')}</Typography.Text>
              )}
            </Descriptions.Item>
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
