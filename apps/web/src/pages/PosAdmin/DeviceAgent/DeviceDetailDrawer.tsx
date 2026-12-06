import { Alert, Button, Descriptions, Drawer, Empty, Grid, Space, Tag, Typography } from 'antd'
import { useTranslation } from 'react-i18next'
import type { DeviceAgentDevice } from '../../../types/deviceAgent'
import BatterySection from './BatterySection'
import {
  DeviceAgentKioskTag,
  DeviceAgentStatusTags,
  EMPTY_VALUE,
  formatDeviceAgentDateTime,
  formatDeviceAgentModel,
  formatDeviceAgentOutcome,
  formatDeviceAgentUpgradeWindow,
} from './cells'
import FindDeviceSection from './FindDeviceSection'
import { KioskOverrideEditor, KioskOverrideEffective, KioskOverrideHistory } from './KioskOverrideSection'
import {
  DEVICE_AGENT_CASHIER_PACKAGE,
  DEVICE_AGENT_RUSTDESK_PACKAGE,
  DEVICE_AGENT_SELF_PACKAGE,
  getDeviceAgentCommandStage,
  getDeviceAgentLockResetBlocker,
  isDeviceAgentKioskAttention,
  type DeviceAgentCommandStage,
} from './logic'
import type { DeviceAgentPhotoAuditOpenOptions } from './photoLogic'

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
  cancelled: 'default',
}

// 认识的失败原因显示成人话；其余按原文当文本显示（来自平板，不可信，不当文案键用）。
const KNOWN_LOCK_RESET_REASONS = new Set(['NO_TOKEN', 'TOKEN_NOT_ACTIVE', 'REJECTED_BY_SYSTEM', 'RESULT_NOT_REPORTED'])
// 锁机一节里认识的枚举值显示成人话，其余按原文当文本显示（同样来自平板，不当文案键用）。
const KNOWN_KIOSK_BROWSER_VALUES = new Set(['OFF', 'READY', 'MISSING', 'BLOCKED'])
const KNOWN_KIOSK_CHANGE_REASONS = new Set(['POLICY', 'UNLOCK_CODE', 'MAINTENANCE_EXPIRED', 'SELF_RELEASE', 'UNAUTHORIZED', 'BOOT'])
const KNOWN_KIOSK_SETTINGS_ACCESS = new Set(['full', 'none'])

interface DeviceDetailDrawerProps {
  device: DeviceAgentDevice | null
  storeLabel: string
  /** 当前账号有没有「重置受管平板锁屏密码」权限；没有就不显示按钮。 */
  canResetLockPassword: boolean
  onResetLockPassword: (device: DeviceAgentDevice) => void
  /** 当前账号能不能生成锁机应答码（与「管设备注册」同一个权限）；不能就不显示按钮。 */
  canCreateUnlockCode: boolean
  onCreateUnlockCode: (device: DeviceAgentDevice) => void
  /** 当前账号能不能改本机锁机设置（强制锁机 / 强制不锁，与「管设备注册」同一个权限）；不能就只读显示。 */
  canEditKioskOverride: boolean
  /** 当前账号有没有「查找受管平板」权限（立即定位 / 响铃）；没有就不显示按钮。 */
  canFindDevice: boolean
  /** 当前账号有没有「查看受管平板位置」权限；没有就不显示任何位置信息。 */
  canViewLocation: boolean
  /** 当前账号有没有「远程拍照（受管平板）」权限；没有就不显示拍照按钮。 */
  canTakePhoto: boolean
  /** 当前账号有没有「查看受管平板远程照片」权限；没有就不请求、不显示照片，只显示指令状态。 */
  canViewPhoto: boolean
  /** 策略的「拍完提示平板」开着没有（拍照确认框里如实告诉人）。 */
  photoNoticeAfterCapture: boolean
  /** 当前账号有没有「丢失模式（受管平板）」权限；没有就不显示「标记丢失」，丢失中的平板只显示摘要。 */
  canLostMode: boolean
  /** 当前账号有没有「查看丢失平板解锁 PIN」权限；没有就不显示按钮。 */
  canViewLostPin: boolean
  /** 查找指令下达成功后，用服务端回的这一行替换列表里的旧行。 */
  onDeviceUpdated: (device: DeviceAgentDevice) => void
  onReloadDevices: () => Promise<void>
  /** 打开页面层的拍照审计抽屉（远程照片每组的「审计」）；不传就不显示这个链接。 */
  onOpenPhotoAudit?: (options: DeviceAgentPhotoAuditOpenOptions) => void
  onClose: () => void
}

export default function DeviceDetailDrawer({
  device,
  storeLabel,
  canResetLockPassword,
  onResetLockPassword,
  canCreateUnlockCode,
  onCreateUnlockCode,
  canEditKioskOverride,
  canFindDevice,
  canViewLocation,
  canTakePhoto,
  canViewPhoto,
  photoNoticeAfterCapture,
  canLostMode,
  canViewLostPin,
  onDeviceUpdated,
  onReloadDevices,
  onOpenPhotoAudit,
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

  const kiosk = heartbeat?.kiosk ?? null
  // 平板上报的布尔值：没报（旧版管家或读不懂）显示「未知」。
  const kioskBoolean = (value: boolean | null, key?: string) => {
    if (value === null) {
      return t('deviceAgent.detail.unknown')
    }
    if (!key) {
      return t(value ? 'deviceAgent.detail.yes' : 'deviceAgent.detail.no')
    }
    return t(`deviceAgent.kioskDetail.${key}.${value ? 'yes' : 'no'}`)
  }
  const kioskKnownText = (value: string | null, known: Set<string>, key: string) => {
    if (!value) {
      return EMPTY_VALUE
    }
    return known.has(value) ? t(`deviceAgent.${key}.${value}`) : value
  }

  // 电池：当前状态、告警、曲线。曲线和告警打开详情时才取；按平板换一份状态（key），换了平板不会串到上一台的数据。
  const batterySection = (current: DeviceAgentDevice) => (
    <BatterySection key={`battery-${current.deviceId}`} device={current} />
  )

  // 查找设备：丢失模式、立即定位、响铃、远程拍照、位置记录。按平板换一份状态（key），换了平板不会串到上一台的位置和照片。
  const findDeviceSection = (current: DeviceAgentDevice) => (
    <FindDeviceSection
      key={current.deviceId}
      device={current}
      storeLabel={storeLabel}
      canFindDevice={canFindDevice}
      canViewLocation={canViewLocation}
      canTakePhoto={canTakePhoto}
      canViewPhoto={canViewPhoto}
      photoNoticeAfterCapture={photoNoticeAfterCapture}
      canLostMode={canLostMode}
      canViewLostPin={canViewLostPin}
      onDeviceUpdated={onDeviceUpdated}
      onReloadDevices={onReloadDevices}
      onOpenPhotoAudit={onOpenPhotoAudit}
    />
  )

  return (
    <Drawer
      open={Boolean(device)}
      title={t('deviceAgent.detail.title')}
      width={640}
      onClose={onClose}
      destroyOnHidden
      extra={device ? <DeviceAgentStatusTags device={device} t={t} /> : null}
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

          {/* 平时先电池、后查找设备；丢失中的平板反过来，打开详情先看到丢失案件。两块都带 key，换顺序不会丢状态。 */}
          {device.lostCase ? [findDeviceSection(device), batterySection(device)] : [batterySection(device), findDeviceSection(device)]}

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

          {/* 锁机：状态由主后台判定；下面的明细是平板上报的原文。应答码按钮不看上报：已吊销、离线的平板也要能解。 */}
          <Descriptions
            bordered
            size="small"
            column={columns}
            styles={LABEL_NOWRAP}
            title={t('deviceAgent.kioskDetail.title')}
            extra={canCreateUnlockCode ? (
              <Button size="small" onClick={() => onCreateUnlockCode(device)}>
                {t('deviceAgent.kioskDetail.unlockAction')}
              </Button>
            ) : null}
          >
            <Descriptions.Item label={t('deviceAgent.kioskDetail.state')} span={2}>
              <Space size={8} wrap>
                <DeviceAgentKioskTag device={device} t={t} />
                {isDeviceAgentKioskAttention(device) && device.kioskAttentionReason ? (
                  <Typography.Text type="danger">{t(`deviceAgent.kiosk.attention.${device.kioskAttentionReason}`)}</Typography.Text>
                ) : null}
                {kiosk ? null : <Typography.Text type="secondary">{t('deviceAgent.kioskDetail.notReported')}</Typography.Text>}
              </Space>
            </Descriptions.Item>
            {/* 本机锁机设置：先看总部要求（策略 + 本机设置），再改、再看谁改过；下面才是平板上报的明细。按平板换一份状态（key）。 */}
            <Descriptions.Item label={t('deviceAgent.kioskOverride.effective')} span={2}>
              <KioskOverrideEffective device={device} />
            </Descriptions.Item>
            <Descriptions.Item label={t('deviceAgent.kioskOverride.setting')} span={2}>
              <KioskOverrideEditor
                key={`kiosk-override-${device.deviceId}`}
                device={device}
                storeLabel={storeLabel}
                canEdit={canEditKioskOverride}
                onDeviceUpdated={onDeviceUpdated}
                onReloadDevices={onReloadDevices}
              />
            </Descriptions.Item>
            <Descriptions.Item label={t('deviceAgent.kioskOverride.latest')} span={2}>
              <KioskOverrideHistory key={`kiosk-override-history-${device.deviceId}`} device={device} />
            </Descriptions.Item>
            {kiosk ? (
              <>
                <Descriptions.Item label={t('deviceAgent.kioskDetail.lockTaskMode')}>{kiosk.lockTaskMode || EMPTY_VALUE}</Descriptions.Item>
                <Descriptions.Item label={t('deviceAgent.kioskDetail.homeIsAgent')}>{kioskBoolean(kiosk.homeIsAgent)}</Descriptions.Item>
                <Descriptions.Item label={t('deviceAgent.kioskDetail.settingsAccess')}>
                  {kioskKnownText(kiosk.settingsAccess, KNOWN_KIOSK_SETTINGS_ACCESS, 'policy.kiosk.settingsAccessOptions')}
                </Descriptions.Item>
                <Descriptions.Item label={t('deviceAgent.kioskDetail.browser')}>
                  {kioskKnownText(kiosk.browser, KNOWN_KIOSK_BROWSER_VALUES, 'kioskDetail.browserValue')}
                </Descriptions.Item>
                <Descriptions.Item label={t('deviceAgent.kioskDetail.screenLockSet')}>
                  {/* 平时有锁屏密码要提醒（管家会清掉）；丢失模式中是故意留着的，不提醒。 */}
                  {kiosk.screenLockSet && device.lostCase ? t('deviceAgent.kioskDetail.screenLockSetValue.lost') : (
                    <Typography.Text type={kiosk.screenLockSet ? 'warning' : undefined}>
                      {kioskBoolean(kiosk.screenLockSet, 'screenLockSetValue')}
                    </Typography.Text>
                  )}
                </Descriptions.Item>
                <Descriptions.Item label={t('deviceAgent.kioskDetail.rustdeskAccessibility')}>
                  <Typography.Text type={kiosk.rustdeskAccessibilityOn === false ? 'warning' : undefined}>
                    {kioskBoolean(kiosk.rustdeskAccessibilityOn, 'rustdeskAccessibilityValue')}
                  </Typography.Text>
                </Descriptions.Item>
                <Descriptions.Item label={t('deviceAgent.kioskDetail.debuggingBlocked')}>
                  {kioskBoolean(kiosk.debuggingBlocked, 'debuggingBlockedValue')}
                </Descriptions.Item>
                <Descriptions.Item label={t('deviceAgent.kioskDetail.maintenanceUntil')}>
                  {formatDeviceAgentDateTime(kiosk.maintenanceUntilMs)}
                </Descriptions.Item>
                <Descriptions.Item label={t('deviceAgent.kioskDetail.lastChange')} span={2}>
                  {[
                    kiosk.lastChangeAtMs ? formatDeviceAgentDateTime(kiosk.lastChangeAtMs) : null,
                    kiosk.lastChangeReason
                      ? kioskKnownText(kiosk.lastChangeReason, KNOWN_KIOSK_CHANGE_REASONS, 'kioskDetail.lastChangeReason')
                      : null,
                  ].filter(Boolean).join(' · ') || EMPTY_VALUE}
                </Descriptions.Item>
                {kiosk.detail ? (
                  <Descriptions.Item label={t('deviceAgent.kioskDetail.detail')} span={2}>
                    <span style={{ overflowWrap: 'anywhere' }}>{kiosk.detail}</span>
                  </Descriptions.Item>
                ) : null}
                <Descriptions.Item label={t('deviceAgent.kioskDetail.packages')} span={2}>
                  {kiosk.packages.length > 0 ? (
                    <Space size={[4, 4]} wrap>
                      {kiosk.packages.map((name, index) => (
                        <Typography.Text key={`${index}-${name}`} code style={{ overflowWrap: 'anywhere' }}>{name}</Typography.Text>
                      ))}
                    </Space>
                  ) : EMPTY_VALUE}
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
