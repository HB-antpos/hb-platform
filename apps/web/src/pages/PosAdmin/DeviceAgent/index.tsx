import { AlertOutlined, FileSearchOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons'
import { Alert, Badge, Button, Card, Checkbox, Empty, Input, Modal, Segmented, Space, Tag, Tooltip, Typography, message } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { MeasuredTable } from '../../../components/MeasuredTable'
import PageContainer from '../../../components/PageContainer'
import { registerPageMessages } from '../../../i18n/registerPageMessages'
import {
  getDeviceAgentDevices,
  getDeviceAgentPolicy,
  resetDeviceAgentLockPassword,
  revokeDeviceAgentDevice,
} from '../../../services/deviceAgentService'
import { getStoreOptions } from '../../../services/deviceRegistrationService'
import { useAuthStore } from '../../../store/auth'
import type { DeviceAgentDevice, DeviceAgentPolicy } from '../../../types/deviceAgent'
import type { StoreOption } from '../../../types/deviceRegistration'
import { P } from '../../../types/permissions'
import { filterDeviceAgentBatteryAbnormal } from './batteryLogic'
import {
  DeviceAgentAge,
  DeviceAgentAppCell,
  DeviceAgentBatteryCell,
  DeviceAgentKioskCell,
  DeviceAgentRegisterCell,
  DeviceAgentStatusTags,
  EMPTY_VALUE,
  TwoLine,
  formatDeviceAgentModel,
} from './cells'
import ChangeStoreModal from './ChangeStoreModal'
import DeviceDetailDrawer from './DeviceDetailDrawer'
import deviceAgentMessagesEn from './deviceAgentMessages.en.json'
import deviceAgentMessagesZh from './deviceAgentMessages.zh.json'
import EnrollmentTokenModal from './EnrollmentTokenModal'
import KioskUnlockCodeModal from './KioskUnlockCodeModal'
import {
  DEVICE_AGENT_CASHIER_PACKAGE,
  DEVICE_AGENT_RUSTDESK_PACKAGE,
  countDeviceAgentAttention,
  findDeviceAgentApp,
  isDeviceAgentAttention,
  resolveDeviceAgentErrorMessage,
} from './logic'
import LostBanner from './LostBanner'
import LostCasesDrawer from './LostCasesDrawer'
import { countDeviceAgentOpenLostCases, sortDeviceAgentLostFirst } from './lostLogic'
import './lostMode.css'
import PhotoAuditDrawer, { type PhotoAuditDrawerPreset } from './PhotoAuditDrawer'
import type { DeviceAgentPhotoAuditOpenOptions } from './photoLogic'
import PolicyPanel, { type DeviceAgentPolicyDirtyState } from './PolicyPanel'
import { matchesDeviceAgentKeyword } from './registerLogic'

// 文案随本页懒加载，不占首屏的多语言包。
registerPageMessages({ zh: deviceAgentMessagesZh, en: deviceAgentMessagesEn })

type DeviceAgentViewMode = 'devices' | 'policy'

export default function DeviceAgentPage() {
  const { t } = useTranslation()
  const access = useAuthStore((state) => state.access)
  const canManage = access.canManageDeviceRegistration
  // 重置锁屏密码是单独的权限：能管设备注册的人不一定能清别人平板的密码。
  const canResetLockPassword = access.hasPermission(P.DeviceRegistration.DeviceAgentResetLockPassword)
  // 查找设备也是两个单独的权限：看位置（坐标、地图、Wi-Fi、公网 IP）与下指令（立即定位、响铃）分开授。
  const canFindDevice = access.hasPermission(P.DeviceRegistration.DeviceAgentFindDevice)
  const canViewLocation = access.hasPermission(P.DeviceRegistration.DeviceAgentViewLocation)
  // 远程拍照同样两个单独的权限：下拍照指令与看照片（列表、取图、下载、保全、删除）分开授。
  const canTakePhoto = access.hasPermission(P.DeviceRegistration.DeviceAgentTakePhoto)
  const canViewPhoto = access.hasPermission(P.DeviceRegistration.DeviceAgentViewPhoto)
  // 丢失模式也是两个单独的权限：标记丢失 / 看案件 / 已找回，与看解锁 PIN 分开授。
  const canLostMode = access.hasPermission(P.DeviceRegistration.DeviceAgentLostMode)
  const canViewLostPin = access.hasPermission(P.DeviceRegistration.DeviceAgentViewLostPin)

  const [viewMode, setViewMode] = useState<DeviceAgentViewMode>('devices')
  // 策略页有未保存修改：切到「受管平板」前先问（只切换策略页左侧的分类不会丢）。
  const [policyDirty, setPolicyDirty] = useState<DeviceAgentPolicyDirtyState | null>(null)
  const [devices, setDevices] = useState<DeviceAgentDevice[]>([])
  const [devicesLoading, setDevicesLoading] = useState(false)
  const [devicesError, setDevicesError] = useState<string | null>(null)
  const [policy, setPolicy] = useState<DeviceAgentPolicy | null>(null)
  const [policyLoading, setPolicyLoading] = useState(false)
  const [policyError, setPolicyError] = useState<string | null>(null)
  const [stores, setStores] = useState<StoreOption[]>([])
  const [keyword, setKeyword] = useState('')
  const [attentionOnly, setAttentionOnly] = useState(false)
  const [batteryAbnormalOnly, setBatteryAbnormalOnly] = useState(false)
  const [detailDeviceId, setDetailDeviceId] = useState<string | null>(null)
  const [revokeTarget, setRevokeTarget] = useState<DeviceAgentDevice | null>(null)
  const [revoking, setRevoking] = useState(false)
  const [lockResetTarget, setLockResetTarget] = useState<DeviceAgentDevice | null>(null)
  const [lockResetting, setLockResetting] = useState(false)
  const [changeStoreTarget, setChangeStoreTarget] = useState<DeviceAgentDevice | null>(null)
  const [unlockTarget, setUnlockTarget] = useState<DeviceAgentDevice | null>(null)
  const [tokenOpen, setTokenOpen] = useState(false)
  const [lostCasesOpen, setLostCasesOpen] = useState(false)
  // 拍照审计抽屉只挂一份：工具栏按钮打开时不带预设，照片组的「审计」带上指令号；每次打开 key 加一，筛选按这次的预设重来。
  const [photoAuditOpen, setPhotoAuditOpen] = useState(false)
  const [photoAuditPreset, setPhotoAuditPreset] = useState<PhotoAuditDrawerPreset>({ key: 0 })
  const openPhotoAudit = useCallback((options: DeviceAgentPhotoAuditOpenOptions = {}) => {
    setPhotoAuditPreset((current) => ({ key: current.key + 1, commandId: options.commandId, days: options.days }))
    setPhotoAuditOpen(true)
  }, [])

  const loadDevices = useCallback(async () => {
    setDevicesLoading(true)
    try {
      setDevices(await getDeviceAgentDevices())
      setDevicesError(null)
    } catch (error) {
      console.error('Load device agent devices failed', error)
      setDevicesError(t('deviceAgent.loadDevicesFailed'))
    } finally {
      setDevicesLoading(false)
    }
  }, [t])

  const loadPolicy = useCallback(async () => {
    setPolicyLoading(true)
    try {
      setPolicy(await getDeviceAgentPolicy())
      setPolicyError(null)
      return true
    } catch (error) {
      console.error('Load device agent policy failed', error)
      setPolicyError(t('deviceAgent.loadPolicyFailed'))
      return false
    } finally {
      setPolicyLoading(false)
    }
  }, [t])

  useEffect(() => {
    void loadDevices()
    void loadPolicy()
  }, [loadDevices, loadPolicy])

  useEffect(() => {
    // 门店名称只是辅助信息：读不到时列表照常显示门店号，不挡住整页。
    getStoreOptions()
      .then(setStores)
      .catch((error) => {
        console.error('Load stores for device agent failed', error)
        message.warning(t('deviceAgent.loadStoresFailed'))
      })
  }, [t])

  const storeNameMap = useMemo(
    () => new Map(stores.map((store) => [store.storeCode, store.storeName])),
    [stores],
  )
  const storeLabel = useCallback((storeCode: string) => {
    const name = storeNameMap.get(storeCode)
    return name ? `${storeCode} / ${name}` : storeCode || EMPTY_VALUE
  }, [storeNameMap])

  const attentionCount = useMemo(() => countDeviceAgentAttention(devices), [devices])
  const visibleDevices = useMemo(() => {
    const matched = devices.filter((device) => (
      (!attentionOnly || isDeviceAgentAttention(device))
      && matchesDeviceAgentKeyword(device, storeNameMap.get(device.storeCode), keyword)
    ))
    // 电池异常：只留有未结电池告警的平板，并按最高级别排序（告警在前、关注在后）。
    const listed = batteryAbnormalOnly ? filterDeviceAgentBatteryAbnormal(matched) : matched
    // 丢失的平板重新联网、还没人处理：不管怎么筛都排在最前。
    return sortDeviceAgentLostFirst(listed)
  }, [attentionOnly, batteryAbnormalOnly, devices, keyword, storeNameMap])

  const detailDevice = useMemo(
    () => devices.find((device) => device.deviceId === detailDeviceId) ?? null,
    [detailDeviceId, devices],
  )
  const currentPolicyVersion = policy?.policyVersion ?? 0
  const openLostCaseCount = useMemo(() => countDeviceAgentOpenLostCases(devices), [devices])

  const submitRevoke = async () => {
    if (!revokeTarget) {
      return
    }
    setRevoking(true)
    try {
      const revoked = await revokeDeviceAgentDevice(revokeTarget.deviceId)
      // 用服务端返回的这一行替换本地行，不必整表重读。
      setDevices((current) => current.map((device) => (device.deviceId === revoked.deviceId ? revoked : device)))
      setRevokeTarget(null)
      message.success(t('deviceAgent.revoke.success'))
    } catch (error) {
      console.error('Revoke device agent device failed', error)
      message.error(resolveDeviceAgentErrorMessage(error, t('deviceAgent.revoke.failed'), {
        DEVICE_AGENT_DEVICE_NOT_FOUND: t('deviceAgent.errors.DEVICE_AGENT_DEVICE_NOT_FOUND'),
      }))
    } finally {
      setRevoking(false)
    }
  }

  const submitLockReset = async () => {
    if (!lockResetTarget) {
      return
    }
    setLockResetting(true)
    try {
      const updated = await resetDeviceAgentLockPassword(lockResetTarget.deviceId)
      setDevices((current) => current.map((device) => (device.deviceId === updated.deviceId ? updated : device)))
      setLockResetTarget(null)
      message.success(t('deviceAgent.lockReset.success'))
    } catch (error) {
      console.error('Reset device agent lock password failed', error)
      setLockResetTarget(null)
      message.error(resolveDeviceAgentErrorMessage(error, t('deviceAgent.lockReset.failed'), {
        DEVICE_AGENT_DEVICE_NOT_FOUND: t('deviceAgent.errors.DEVICE_AGENT_DEVICE_NOT_FOUND'),
        DEVICE_AGENT_DEVICE_REVOKED: t('deviceAgent.errors.DEVICE_AGENT_DEVICE_REVOKED'),
        DEVICE_AGENT_LOCK_RESET_UNAVAILABLE: t('deviceAgent.errors.DEVICE_AGENT_LOCK_RESET_UNAVAILABLE'),
        DEVICE_AGENT_COMMAND_PENDING: t('deviceAgent.errors.DEVICE_AGENT_COMMAND_PENDING'),
        DEVICE_AGENT_LOST_MODE_ACTIVE: t('deviceAgent.errors.DEVICE_AGENT_LOST_MODE_ACTIVE'),
      }))
      // 被拒多半是页面上的状态旧了（平板刚被吊销、别人刚下达过）：重读一遍，按钮才会跟上。
      void loadDevices()
    } finally {
      setLockResetting(false)
    }
  }

  const columns: ColumnsType<DeviceAgentDevice> = [
    {
      title: t('deviceAgent.columns.store'),
      key: 'store',
      width: 150,
      render: (_, device) => {
        const name = storeNameMap.get(device.storeCode)
        return <TwoLine primary={name || device.storeCode || EMPTY_VALUE} secondary={name ? device.storeCode : null} />
      },
    },
    {
      title: t('deviceAgent.columns.register'),
      key: 'register',
      width: 240,
      render: (_, device) => <DeviceAgentRegisterCell device={device} t={t} />,
    },
    {
      title: t('deviceAgent.columns.status'),
      key: 'status',
      width: 140,
      render: (_, device) => <DeviceAgentStatusTags device={device} t={t} />,
    },
    {
      title: t('deviceAgent.columns.device'),
      key: 'device',
      width: 180,
      render: (_, device) => <TwoLine primary={formatDeviceAgentModel(device)} secondary={device.serialNumber} />,
    },
    {
      title: t('deviceAgent.columns.system'),
      key: 'system',
      width: 120,
      render: (_, device) => (
        <TwoLine
          primary={device.androidRelease ? `Android ${device.androidRelease}` : EMPTY_VALUE}
          secondary={device.securityPatch}
        />
      ),
    },
    {
      title: t('deviceAgent.columns.agent'),
      key: 'agent',
      width: 90,
      render: (_, device) => device.agentVersionName || EMPTY_VALUE,
    },
    {
      title: t('deviceAgent.columns.policy'),
      key: 'policy',
      width: 130,
      render: (_, device) => {
        if (!device.appliedPolicyVersion) {
          return <Typography.Text type="secondary">{EMPTY_VALUE}</Typography.Text>
        }
        // 已吊销的平板取不到新策略，落后是必然的，不再标出来。
        const behind = !device.revokedAtUtc && device.appliedPolicyVersion < currentPolicyVersion
        return (
          <Space size={6} wrap>
            <span>{t('deviceAgent.policyVersion', { version: device.appliedPolicyVersion })}</span>
            {behind ? (
              <Tooltip
                title={t('deviceAgent.policyLagHint', {
                  current: currentPolicyVersion,
                  applied: device.appliedPolicyVersion,
                })}
              >
                <Tag color="gold" style={{ marginInlineEnd: 0 }}>{t('deviceAgent.policyLag')}</Tag>
              </Tooltip>
            ) : null}
          </Space>
        )
      },
    },
    {
      title: t('deviceAgent.columns.cashier'),
      key: 'cashier',
      width: 150,
      render: (_, device) => <DeviceAgentAppCell app={findDeviceAgentApp(device, DEVICE_AGENT_CASHIER_PACKAGE)} t={t} />,
    },
    {
      title: t('deviceAgent.columns.rustdesk'),
      key: 'rustdesk',
      width: 150,
      render: (_, device) => <DeviceAgentAppCell app={findDeviceAgentApp(device, DEVICE_AGENT_RUSTDESK_PACKAGE)} t={t} />,
    },
    {
      title: t('deviceAgent.columns.kiosk'),
      key: 'kiosk',
      width: 120,
      render: (_, device) => <DeviceAgentKioskCell device={device} t={t} />,
    },
    {
      title: t('deviceAgent.columns.battery'),
      key: 'battery',
      width: 170,
      render: (_, device) => <DeviceAgentBatteryCell device={device} t={t} />,
    },
    {
      title: t('deviceAgent.columns.heartbeat'),
      key: 'heartbeat',
      width: 100,
      render: (_, device) => <DeviceAgentAge value={device.lastHeartbeatAtUtc} t={t} />,
    },
    {
      title: t('deviceAgent.columns.actions'),
      key: 'actions',
      width: 200,
      fixed: 'right',
      render: (_, device) => (
        // 英文按钮字更长，放不下时换行，不撑宽固定列。
        <Space size={0} wrap>
          <Button type="link" size="small" onClick={() => setDetailDeviceId(device.deviceId)}>
            {t('deviceAgent.actions.detail')}
          </Button>
          {canManage && !device.revokedAtUtc ? (
            <Button type="link" size="small" onClick={() => setChangeStoreTarget(device)}>
              {t('deviceAgent.actions.changeStore')}
            </Button>
          ) : null}
          {canManage && !device.revokedAtUtc ? (
            <Button type="link" size="small" danger onClick={() => setRevokeTarget(device)}>
              {t('deviceAgent.actions.revoke')}
            </Button>
          ) : null}
        </Space>
      ),
    },
  ]

  const filtered = Boolean(keyword.trim()) || attentionOnly || batteryAbnormalOnly

  const changeViewMode = (next: DeviceAgentViewMode) => {
    if (next === 'devices' && viewMode === 'policy' && policyDirty) {
      Modal.confirm({
        title: t('deviceAgent.policy.leave.title', { count: policyDirty.count }),
        content: t('deviceAgent.policy.leave.content', {
          categories: policyDirty.categories
            .map((category) => t(`deviceAgent.policy.categories.${category}`))
            .join(t('deviceAgent.policy.changes.values.separator')),
        }),
        okText: t('deviceAgent.policy.leave.ok'),
        okButtonProps: { danger: true },
        cancelText: t('deviceAgent.policy.leave.cancel'),
        onOk: () => {
          setPolicyDirty(null)
          setViewMode('devices')
        },
      })
      return
    }
    setViewMode(next)
  }

  return (
    <PageContainer
      compact
      title={t('deviceAgent.title')}
      subtitle={devices.length ? t('deviceAgent.subtitle', { total: devices.length, attention: attentionCount }) : undefined}
      extra={(
        <Space wrap>
          <Segmented<DeviceAgentViewMode>
            value={viewMode}
            onChange={changeViewMode}
            options={[
              { label: t('deviceAgent.views.devices'), value: 'devices' },
              {
                label: policyDirty ? (
                  <Space size={4}>
                    {t('deviceAgent.views.policy')}
                    <span className="da-policy-dirty-dot" title={t('deviceAgent.policy.nav.legendDirty')} />
                  </Space>
                ) : t('deviceAgent.views.policy'),
                value: 'policy',
              },
            ]}
          />
          <Button
            icon={<ReloadOutlined />}
            loading={viewMode === 'devices' ? devicesLoading : policyLoading}
            onClick={() => {
              void loadDevices()
              void loadPolicy()
            }}
          >
            {t('common.refresh')}
          </Button>
          {canLostMode ? (
            <Badge count={openLostCaseCount} size="small" title={t('deviceAgent.lost.cases.openCount', { count: openLostCaseCount })}>
              <Button icon={<AlertOutlined />} onClick={() => setLostCasesOpen(true)}>{t('deviceAgent.lost.cases.title')}</Button>
            </Badge>
          ) : null}
          {canViewPhoto ? (
            <Button icon={<FileSearchOutlined />} onClick={() => openPhotoAudit()}>
              {t('deviceAgent.photoAudit.open')}
            </Button>
          ) : null}
          {canManage ? (
            <Button type="primary" icon={<PlusOutlined />} onClick={() => setTokenOpen(true)}>
              {t('deviceAgent.createToken')}
            </Button>
          ) : null}
        </Space>
      )}
    >
      {/* 丢失模式横幅：两种视图都放在最上面。只有能处理的人（LostMode）才显示。 */}
      {canLostMode ? (
        <LostBanner
          devices={devices}
          storeLabel={storeLabel}
          onOpenCases={() => setLostCasesOpen(true)}
          onOpenDevice={setDetailDeviceId}
        />
      ) : null}

      {viewMode === 'devices' ? (
        <Card size="small">
          <Space direction="vertical" size={12} style={{ width: '100%' }}>
            {devicesError ? <Alert type="error" showIcon message={devicesError} /> : null}
            <Space wrap size={16}>
              <Input.Search
                allowClear
                style={{ width: 300 }}
                placeholder={t('deviceAgent.searchPlaceholder')}
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
              />
              <Checkbox checked={attentionOnly} onChange={(event) => setAttentionOnly(event.target.checked)}>
                {t('deviceAgent.attentionOnly')}
              </Checkbox>
              <Tooltip title={t('deviceAgent.batteryAbnormalOnlyHint')}>
                <Checkbox checked={batteryAbnormalOnly} onChange={(event) => setBatteryAbnormalOnly(event.target.checked)}>
                  {t('deviceAgent.batteryAbnormalOnly')}
                </Checkbox>
              </Tooltip>
            </Space>
            <MeasuredTable<DeviceAgentDevice>
              metricId="pos-admin.device-agent.devices"
              rowKey="deviceId"
              size="small"
              loading={devicesLoading}
              columns={columns}
              dataSource={visibleDevices}
              rowClassName={(device) => (device.lostCase ? 'da-lost-row' : '')}
              scroll={{ x: 1940 }}
              pagination={{ pageSize: 50, hideOnSinglePage: true, showSizeChanger: false }}
              locale={{
                emptyText: (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={t(filtered ? 'deviceAgent.emptyFiltered' : 'deviceAgent.empty')}
                  />
                ),
              }}
            />
          </Space>
        </Card>
      ) : (
        <PolicyPanel
          policy={policy}
          loading={policyLoading}
          loadError={policyError}
          stores={stores}
          devices={devices}
          canManage={canManage}
          onReload={loadPolicy}
          onPolicyChange={setPolicy}
          onDirtyChange={setPolicyDirty}
        />
      )}

      <DeviceDetailDrawer
        device={detailDevice}
        storeLabel={detailDevice ? storeLabel(detailDevice.storeCode) : EMPTY_VALUE}
        canResetLockPassword={canResetLockPassword}
        onResetLockPassword={setLockResetTarget}
        canCreateUnlockCode={canManage}
        onCreateUnlockCode={setUnlockTarget}
        canEditKioskOverride={canManage}
        canFindDevice={canFindDevice}
        canViewLocation={canViewLocation}
        canTakePhoto={canTakePhoto}
        canViewPhoto={canViewPhoto}
        // 拍照确认框要如实说「拍完会不会提示店员」：策略还没读到时按默认（提示）。
        photoNoticeAfterCapture={policy?.document.findDevice.photo.noticeAfterCapture ?? true}
        canLostMode={canLostMode}
        canViewLostPin={canViewLostPin}
        onDeviceUpdated={(updated) => {
          // 用服务端返回的这一行替换本地行，不必整表重读；抽屉读的也是这份列表，会跟着变。
          setDevices((current) => current.map((item) => (item.deviceId === updated.deviceId ? updated : item)))
        }}
        onReloadDevices={loadDevices}
        onOpenPhotoAudit={canViewPhoto ? openPhotoAudit : undefined}
        onClose={() => setDetailDeviceId(null)}
      />

      {/* 拍照审计：只有 ViewPhoto 权限才挂载；层级比详情抽屉高一层，从照片组点「审计」时盖在详情抽屉上面。 */}
      {canViewPhoto ? (
        <PhotoAuditDrawer
          open={photoAuditOpen}
          preset={photoAuditPreset}
          stores={stores}
          storeLabel={storeLabel}
          onClose={() => setPhotoAuditOpen(false)}
        />
      ) : null}

      {/* 丢失案件：只有 LostMode 权限才挂载；打开抽屉才请求。 */}
      {canLostMode ? (
        <LostCasesDrawer
          open={lostCasesOpen}
          storeLabel={storeLabel}
          canViewLostPin={canViewLostPin}
          canTakePhoto={canTakePhoto}
          canViewLocation={canViewLocation}
          onClose={() => setLostCasesOpen(false)}
          onOpenDevice={(deviceId) => {
            setLostCasesOpen(false)
            setDetailDeviceId(deviceId)
          }}
          onChanged={loadDevices}
        />
      ) : null}

      <Modal
        open={Boolean(lockResetTarget)}
        title={t('deviceAgent.lockReset.confirmTitle')}
        okText={t('deviceAgent.lockReset.confirmOk')}
        okButtonProps={{ danger: true }}
        cancelText={t('common.cancel')}
        confirmLoading={lockResetting}
        onOk={() => void submitLockReset()}
        onCancel={() => {
          if (!lockResetting) {
            setLockResetTarget(null)
          }
        }}
        destroyOnHidden
      >
        {lockResetTarget ? (
          <Space direction="vertical" size={8}>
            <span>
              {t('deviceAgent.lockReset.confirmContent', {
                store: storeLabel(lockResetTarget.storeCode),
                device: lockResetTarget.serialNumber || formatDeviceAgentModel(lockResetTarget),
              })}
            </span>
            <Typography.Text type="secondary">{t('deviceAgent.lockReset.confirmNote')}</Typography.Text>
          </Space>
        ) : null}
      </Modal>

      <Modal
        open={Boolean(revokeTarget)}
        title={t('deviceAgent.revoke.title')}
        okText={t('deviceAgent.revoke.ok')}
        okButtonProps={{ danger: true }}
        cancelText={t('common.cancel')}
        confirmLoading={revoking}
        onOk={() => void submitRevoke()}
        onCancel={() => {
          if (!revoking) {
            setRevokeTarget(null)
          }
        }}
        destroyOnHidden
      >
        {revokeTarget ? (
          <Space direction="vertical" size={8}>
            <span>
              {t('deviceAgent.revoke.content', {
                store: storeLabel(revokeTarget.storeCode),
                device: revokeTarget.serialNumber || formatDeviceAgentModel(revokeTarget),
              })}
            </span>
            {/* 丢失中的平板吊销后取不到策略，定位和远程解除都没了。只提醒、不拦：放弃找回的确实要吊销。 */}
            {revokeTarget.lostCase ? <Alert type="error" showIcon message={t('deviceAgent.revoke.lostNote')} /> : null}
            <Typography.Text type="secondary">{t('deviceAgent.revoke.scopeNote')}</Typography.Text>
            <Typography.Text type="secondary">{t('deviceAgent.revoke.kioskNote')}</Typography.Text>
          </Space>
        ) : null}
      </Modal>

      {canManage ? (
        <ChangeStoreModal
          device={changeStoreTarget}
          stores={stores}
          storeLabel={storeLabel}
          onClose={() => setChangeStoreTarget(null)}
          onChanged={(changed) => {
            // 用服务端返回的这一行替换本地行，不必整表重读；详情抽屉读的也是这份列表，会跟着变。
            setDevices((current) => current.map((device) => (device.deviceId === changed.deviceId ? changed : device)))
            setChangeStoreTarget(null)
          }}
        />
      ) : null}

      {canManage ? (
        <KioskUnlockCodeModal device={unlockTarget} storeLabel={storeLabel} onClose={() => setUnlockTarget(null)} />
      ) : null}

      {canManage ? (
        <EnrollmentTokenModal
          open={tokenOpen}
          stores={stores}
          storeLabel={storeLabel}
          onClose={() => setTokenOpen(false)}
        />
      ) : null}
    </PageContainer>
  )
}
