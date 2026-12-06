import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  Collapse,
  Form,
  Input,
  InputNumber,
  Modal,
  Radio,
  Row,
  Select,
  Skeleton,
  Space,
  Switch,
  Tag,
  TimePicker,
  Typography,
  message,
} from 'antd'
import dayjs, { type Dayjs } from 'dayjs'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  DEVICE_AGENT_MAX_BATTERY_SAMPLE_INTERVAL_MINUTES,
  saveDeviceAgentPolicy,
} from '../../../services/deviceAgentService'
import type {
  DeviceAgentDevice,
  DeviceAgentKioskSettingsAccess,
  DeviceAgentKioskSystemUi,
  DeviceAgentPolicy,
  DeviceAgentPolicyDocument,
  DeviceAgentRestriction,
} from '../../../types/deviceAgent'
import type { StoreOption } from '../../../types/deviceRegistration'
import { formatDeviceAgentDateTime, formatDeviceAgentModel } from './cells'
import {
  DEVICE_AGENT_KIOSK_MAX_GRACE_MINUTES,
  DEVICE_AGENT_KIOSK_RECOMMENDED_RESTRICTIONS,
  DEVICE_AGENT_KIOSK_SYSTEM_UI,
  DEVICE_AGENT_KIOSK_SYSTEM_UI_NEEDS_HOME,
  DEVICE_AGENT_MIN_UPGRADE_WINDOW_MINUTES,
  DEVICE_AGENT_RESTRICTIONS,
  DEVICE_AGENT_SYSTEM_UPDATE_TYPES,
  buildDeviceAgentCashierVersionOptions,
  buildDeviceAgentPolicyDocument,
  getDeviceAgentConflictFeedback,
  getDeviceAgentFindDeviceScopeExpansion,
  getDeviceAgentKioskOverrideImpact,
  getDeviceAgentKioskScopeExpansion,
  getDeviceAgentMissingRecommendedRestrictions,
  getDeviceAgentPhotoScopeExpansion,
  getDeviceAgentPolicyInvalidReason,
  isDeviceAgentKioskAdvancedField,
  isDeviceAgentPolicyConflict,
  isSameDeviceAgentPolicyDocument,
  resolveDeviceAgentErrorMessage,
  validateDeviceAgentPolicyDocument,
  type DeviceAgentPolicyIssueField,
} from './logic'

interface PolicyPanelProps {
  policy: DeviceAgentPolicy | null
  loading: boolean
  loadError: string | null
  stores: StoreOption[]
  /** 受管平板列表：保存确认框里要列出单独设成「强制锁机 / 强制不锁」、这次会受影响的平板。 */
  devices: DeviceAgentDevice[]
  canManage: boolean
  /** 重新读取策略；返回是否读到了。 */
  onReload: () => Promise<boolean>
  onSaved: (policy: DeviceAgentPolicy) => void
}

// 收银 App 常用到的运行时权限，仅作下拉提示；也可以直接输入其他权限名。
const SUGGESTED_RUNTIME_PERMISSIONS = [
  'android.permission.CAMERA',
  'android.permission.BLUETOOTH_CONNECT',
  'android.permission.BLUETOOTH_SCAN',
  'android.permission.POST_NOTIFICATIONS',
  'android.permission.ACCESS_FINE_LOCATION',
].map((value) => ({ label: value, value }))

const KIOSK_SETTINGS_ACCESS_OPTIONS: DeviceAgentKioskSettingsAccess[] = ['full', 'none']
// 远程拍照范围变大时保存前必须逐条确认的四件事（法务、提前 14 天书面告知员工、入口告示与机身标签、隐私政策）。
const PHOTO_COMPLIANCE_ITEMS = ['legal', 'notice', 'sign', 'privacy'] as const
type PhotoComplianceItem = (typeof PHOTO_COMPLIANCE_ITEMS)[number]
const KIOSK_ADVANCED_KEY = 'advanced'

/**
 * 勾「最近任务」或「通知」时自动带上主屏键（系统接口本身的要求）。只在新勾上时补；
 * 之后有人特意去掉主屏键也照样允许，由保存前的校验提示，免得复选框「点了没反应」。
 */
function normalizeKioskSystemUi(
  value: DeviceAgentKioskSystemUi[] | undefined,
  previous: DeviceAgentKioskSystemUi[] | undefined,
): DeviceAgentKioskSystemUi[] {
  const next = value ?? []
  const added = next.filter((item) => !(previous ?? []).includes(item))
  return added.some((item) => DEVICE_AGENT_KIOSK_SYSTEM_UI_NEEDS_HOME.includes(item)) && !next.includes('home')
    ? [...next, 'home']
    : next
}

// 表单里时间窗存的是「从零点算起的分钟数」（与接口一致），只在时间选择器这一层换成 dayjs。
const minutesFieldProps = {
  getValueProps: (value: unknown) => ({
    value: typeof value === 'number' ? dayjs().startOf('day').add(value, 'minute') : null,
  }),
  normalize: (value: Dayjs | null) => (value ? value.hour() * 60 + value.minute() : null),
}

export default function PolicyPanel({
  policy,
  loading,
  loadError,
  stores,
  devices,
  canManage,
  onReload,
  onSaved,
}: PolicyPanelProps) {
  const { t } = useTranslation()
  const [form] = Form.useForm<DeviceAgentPolicyDocument>()
  const [pendingDocument, setPendingDocument] = useState<DeviceAgentPolicyDocument | null>(null)
  const [saving, setSaving] = useState(false)
  // 远程拍照合规确认框里勾上的项；每次打开保存确认框都从全不勾开始。
  const [photoCompliance, setPhotoCompliance] = useState<ReadonlySet<PhotoComplianceItem>>(() => new Set())
  // 锁机「高级」折叠区：受控展开，校验出错的字段在里面时自动展开，提示才看得见。
  const [kioskAdvancedOpen, setKioskAdvancedOpen] = useState(false)
  // preserve: 时间窗两个字段只在「指定时间段」模式下渲染，未渲染时也要算进「是否改过」。
  const watched = Form.useWatch([], { form, preserve: true }) as DeviceAgentPolicyDocument | undefined

  useEffect(() => {
    // 读到新的策略（首次加载、保存成功、冲突后重读）就整表重置成权威内容。
    if (policy) {
      form.resetFields()
      form.setFieldsValue(policy.document)
    }
  }, [form, policy])

  const storeOptions = useMemo(
    () => stores.map((store) => ({ label: `${store.storeCode} / ${store.storeName}`, value: store.storeCode })),
    [stores],
  )
  const storeNameMap = useMemo(() => new Map(stores.map((store) => [store.storeCode, store.storeName])), [stores])
  const targetVersionCode = watched?.cashier?.targetVersionCode
  const pilotVersionCode = watched?.cashier?.pilotVersionCode
  // 版本号只能从版本发布中心的收银正式包里选（与保存时的校验同一口径），不再手填。
  const cashierVersionOptions = useMemo(
    () => buildDeviceAgentCashierVersionOptions(policy?.availableCashierBuilds ?? [], [targetVersionCode, pilotVersionCode])
      .map((option) => {
        const date = option.completedAtUtc ? new Date(option.completedAtUtc) : null
        const extras = option.missing
          ? [t('deviceAgent.policy.cashier.versionMissing')]
          : [option.appVersion, date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString() : null].filter(Boolean)
        return {
          value: option.versionCode,
          label: extras.length > 0 ? `${option.versionCode}（${extras.join(' · ')}）` : String(option.versionCode),
        }
      }),
    [pilotVersionCode, policy?.availableCashierBuilds, t, targetVersionCode],
  )
  const localizedErrors = useMemo<Record<string, string>>(() => ({
    DEVICE_AGENT_INVALID_REQUEST: t('deviceAgent.errors.DEVICE_AGENT_INVALID_REQUEST'),
    DEVICE_AGENT_POLICY_SAVE_FAILED: t('deviceAgent.errors.DEVICE_AGENT_POLICY_SAVE_FAILED'),
  }), [t])

  if (!policy) {
    return loadError && !loading
      ? <Alert type="error" showIcon message={loadError} action={<Button size="small" onClick={() => void onReload()}>{t('common.retry')}</Button>} />
      : <Card size="small"><Skeleton active paragraph={{ rows: 6 }} /></Card>
  }

  const neverSaved = policy.policyVersion === 0
  const dirty = Boolean(watched) && !isSameDeviceAgentPolicyDocument(watched as DeviceAgentPolicyDocument, policy.document)
  const windowed = watched?.systemUpdate?.type === 'windowed'
  const cashierEnabled = watched?.cashier?.enabled === true
  const upgradeWindowEnabled = watched?.cashier?.upgradeWindow?.enabled === true
  const rustdeskEnabled = watched?.rustdesk?.enabled === true
  const rustdeskWindowEnabled = watched?.rustdesk?.upgradeWindow?.enabled === true
  // 试点包没就绪时不能新加试点门店；已经选了的要留着输入框，才能清掉。
  const rustdeskPilotMissing = policy.availableRustdeskPilotVersionCode === null
  const rustdeskPilotStoresSelected = (watched?.rustdesk?.pilotStoreCodes?.length ?? 0) > 0
  const agentEnabled = watched?.agent?.enabled === true
  const agentAllStores = watched?.agent?.allStores === true
  // 服务器上没有管家安装包时不能新启用；已经启用的要留着开关，才能关掉。
  const agentArtifactMissing = policy.availableAgentVersionCode === null
  const kioskAllStores = watched?.kiosk?.allStores === true
  const findDeviceEnabled = watched?.findDevice?.enabled === true
  const findDeviceAllStores = watched?.findDevice?.allStores === true
  // 旧策略没有 photo 一节时按关处理（读取时已补成默认值）。
  const photoEnabled = watched?.findDevice?.photo?.enabled === true
  const photoAllStores = watched?.findDevice?.photo?.allStores === true
  const kioskSettingsAccess: DeviceAgentKioskSettingsAccess = watched?.kiosk?.settingsAccess === 'none' ? 'none' : 'full'
  // 保存确认框里的两类提醒：锁机范围变大了（列出新加的门店）、整包放行设置却没勾全「强烈建议」的限制项。
  const kioskScopeExpansion = pendingDocument ? getDeviceAgentKioskScopeExpansion(policy.document, pendingDocument) : null
  // 单独设置过的平板：总开关从关打开时「强制锁机」的也会锁上；新加进范围的门店里「强制不锁」的不会锁。
  const kioskOverrideImpact = pendingDocument
    ? getDeviceAgentKioskOverrideImpact(policy.document, pendingDocument, devices)
    : null
  // 查找设备范围变大了：这些门店的平板会开始上报位置，保存前再提醒一次张贴告示。
  const findDeviceScopeExpansion = pendingDocument
    ? getDeviceAgentFindDeviceScopeExpansion(policy.document, pendingDocument)
    : null
  // 远程拍照从关变开、或真正生效的范围（查找设备 ∩ 拍照）变大：保存前四项合规确认全勾才放行。
  const photoScopeExpansion = pendingDocument ? getDeviceAgentPhotoScopeExpansion(policy.document, pendingDocument) : null
  const photoComplianceMissing = photoScopeExpansion !== null
    && PHOTO_COMPLIANCE_ITEMS.some((item) => !photoCompliance.has(item))
  const missingRecommended = pendingDocument ? getDeviceAgentMissingRecommendedRestrictions(pendingDocument) : []
  const formatStore = (storeCode: string) => {
    const name = storeNameMap.get(storeCode)
    return name ? `${storeCode} / ${name}` : storeCode
  }
  // 确认框里的一台平板：序列号（没有就型号）+ 门店；门店可能有 200 家、平板更多，列表限高滚动。
  const deviceTags = (items: DeviceAgentDevice[]) => (
    <div style={{ maxHeight: 160, overflowY: 'auto' }}>
      <Space size={[4, 4]} wrap>
        {items.map((device) => (
          <Tag key={device.deviceId} style={{ marginInlineEnd: 0 }}>
            {`${device.serialNumber || formatDeviceAgentModel(device)} · ${formatStore(device.storeCode)}`}
          </Tag>
        ))}
      </Space>
    </div>
  )

  const restrictionTag = (item: DeviceAgentRestriction) => {
    if (item === 'no_safe_boot') {
      return <Tag color="red" style={{ marginInlineEnd: 0 }}>{t('deviceAgent.policy.restrictions.tags.kioskRequired')}</Tag>
    }
    if (item === 'no_factory_reset') {
      return <Tag color="red" style={{ marginInlineEnd: 0 }}>{t('deviceAgent.policy.restrictions.tags.kioskFullSettingsRequired')}</Tag>
    }
    return DEVICE_AGENT_KIOSK_RECOMMENDED_RESTRICTIONS.includes(item)
      ? <Tag color="gold" style={{ marginInlineEnd: 0 }}>{t('deviceAgent.policy.restrictions.tags.kioskRecommended')}</Tag>
      : null
  }

  const requestSave = () => {
    const document = buildDeviceAgentPolicyDocument(form.getFieldsValue(true) as DeviceAgentPolicyDocument)
    const issues = validateDeviceAgentPolicyDocument(document)
    if (issues.length > 0) {
      // 把每条问题挂到对应输入框下面，并滚到第一条。同一个输入框可能有几条（例如限制项同时缺两条必选），合并后一起挂。
      const grouped = new Map<string, { name: DeviceAgentPolicyIssueField; errors: string[] }>()
      for (const issue of issues) {
        const key = issue.field.join('.')
        const entry = grouped.get(key) ?? { name: issue.field, errors: [] }
        entry.errors.push(t(`deviceAgent.policy.issues.${issue.code}`, {
          minutes: DEVICE_AGENT_MIN_UPGRADE_WINDOW_MINUTES,
          value: issue.value ?? '',
        }))
        grouped.set(key, entry)
      }
      form.setFields([...grouped.values()])
      const scrollToFirst = () => form.scrollToField(issues[0].field, { block: 'center' })
      if (issues.some((issue) => isDeviceAgentKioskAdvancedField(issue.field)) && !kioskAdvancedOpen) {
        // 出错的字段在折叠起来的「高级」里：先展开，下一轮渲染后再滚过去。
        setKioskAdvancedOpen(true)
        window.setTimeout(scrollToFirst, 0)
      } else {
        scrollToFirst()
      }
      return
    }
    setPhotoCompliance(new Set())
    setPendingDocument(document)
  }

  const confirmSave = async () => {
    if (!pendingDocument || photoComplianceMissing) {
      return
    }
    setSaving(true)
    try {
      const saved = await saveDeviceAgentPolicy(policy.policyVersion, pendingDocument)
      setPendingDocument(null)
      onSaved(saved)
      message.success(t(
        saved.policyVersion === policy.policyVersion ? 'deviceAgent.policy.unchanged' : 'deviceAgent.policy.saved',
        { version: saved.policyVersion },
      ))
    } catch (error) {
      console.error('Save device agent policy failed', error)
      setPendingDocument(null)
      if (isDeviceAgentPolicyConflict(error)) {
        // 关键并发处理：版本对不上时只重新读取权威内容，绝不自动重放这次写入；按真实读取结果提示，不误报「已载入」。
        const feedback = getDeviceAgentConflictFeedback(
          await onReload(),
          t('deviceAgent.policy.conflict'),
          t('deviceAgent.policy.conflictRefreshFailed'),
        )
        if (feedback.type === 'warning') {
          message.warning(feedback.message)
        } else {
          message.error(feedback.message)
        }
      } else {
        const reason = getDeviceAgentPolicyInvalidReason(error)
        message.error(reason
          ? t('deviceAgent.policy.invalid', { reason })
          : resolveDeviceAgentErrorMessage(error, t('deviceAgent.policy.saveFailed'), localizedErrors))
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <Space direction="vertical" size={12} style={{ width: '100%', maxWidth: 920 }}>
      {neverSaved ? (
        <Alert
          type="info"
          showIcon
          message={t('deviceAgent.policy.neverSavedTitle')}
          description={t('deviceAgent.policy.neverSavedContent')}
        />
      ) : (
        <Typography.Text type="secondary">
          {t('deviceAgent.policy.versionLine', { version: policy.policyVersion })}
          {policy.updatedAtUtc
            ? ` · ${t('deviceAgent.policy.updatedLine', {
                by: policy.updatedBy || '--',
                at: formatDeviceAgentDateTime(policy.updatedAtUtc),
              })}`
            : ''}
        </Typography.Text>
      )}
      {policy.problems.length > 0 ? (
        <Alert
          type="warning"
          showIcon
          message={t('deviceAgent.policy.problemsTitle')}
          description={(
            <ul style={{ margin: 0, paddingInlineStart: 18 }}>
              {policy.problems.map((problem) => <li key={problem}>{problem}</li>)}
            </ul>
          )}
        />
      ) : null}
      {canManage ? null : <Alert type="info" showIcon message={t('deviceAgent.policy.readOnly')} />}

      <Form<DeviceAgentPolicyDocument> form={form} layout="vertical" disabled={!canManage || saving}>
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Card size="small" title={t('deviceAgent.policy.cashier.title')}>
            <Form.Item name={['cashier', 'enabled']} valuePropName="checked" label={t('deviceAgent.policy.cashier.enabled')}>
              <Switch />
            </Form.Item>
            <Row gutter={16}>
              <Col xs={24} md={12}>
                <Form.Item
                  name={['cashier', 'targetVersionCode']}
                  label={t('deviceAgent.policy.cashier.targetVersionCode')}
                  extra={t('deviceAgent.policy.cashier.targetVersionCodeHint')}
                >
                  <Select
                    allowClear
                    showSearch
                    optionFilterProp="label"
                    placeholder={t('deviceAgent.policy.cashier.versionPlaceholder')}
                    notFoundContent={t('deviceAgent.policy.cashier.versionNone')}
                    options={cashierVersionOptions}
                    disabled={!cashierEnabled || undefined}
                  />
                </Form.Item>
              </Col>
              <Col xs={24} md={12}>
                <Form.Item
                  name={['cashier', 'pilotVersionCode']}
                  label={t('deviceAgent.policy.cashier.pilotVersionCode')}
                  extra={t('deviceAgent.policy.cashier.pilotVersionCodeHint')}
                >
                  <Select
                    allowClear
                    showSearch
                    optionFilterProp="label"
                    placeholder={t('deviceAgent.policy.cashier.versionPlaceholder')}
                    notFoundContent={t('deviceAgent.policy.cashier.versionNone')}
                    options={cashierVersionOptions}
                    disabled={!cashierEnabled || undefined}
                  />
                </Form.Item>
              </Col>
            </Row>
            <Form.Item name={['cashier', 'pilotStoreCodes']} label={t('deviceAgent.policy.cashier.pilotStoreCodes')}>
              <Select
                mode="multiple"
                allowClear
                optionFilterProp="label"
                placeholder={t('deviceAgent.policy.cashier.pilotStoreCodesPlaceholder')}
                options={storeOptions}
                disabled={!cashierEnabled || undefined}
              />
            </Form.Item>
            <Form.Item
              name={['cashier', 'runtimePermissions']}
              label={t('deviceAgent.policy.cashier.runtimePermissions')}
              extra={t('deviceAgent.policy.cashier.runtimePermissionsHint')}
            >
              <Select
                mode="tags"
                allowClear
                tokenSeparators={[',', ' ', '\n']}
                placeholder={t('deviceAgent.policy.cashier.runtimePermissionsPlaceholder')}
                options={SUGGESTED_RUNTIME_PERMISSIONS}
                disabled={!cashierEnabled || undefined}
              />
            </Form.Item>
            <Form.Item
              name={['cashier', 'blockUninstall']}
              valuePropName="checked"
              label={t('deviceAgent.policy.cashier.blockUninstall')}
            >
              <Switch disabled={!cashierEnabled || undefined} />
            </Form.Item>
            {/* 收银中不升级：覆盖安装会直接结束正在运行的收银进程，所以把升级挡在营业时间之外。 */}
            <Form.Item
              name={['cashier', 'upgradeWindow', 'enabled']}
              valuePropName="checked"
              label={t('deviceAgent.policy.cashier.upgradeWindowEnabled')}
              extra={t('deviceAgent.policy.cashier.upgradeWindowEnabledHint')}
              style={upgradeWindowEnabled ? undefined : { marginBottom: 0 }}
            >
              <Switch disabled={!cashierEnabled || undefined} />
            </Form.Item>
            {upgradeWindowEnabled ? (
              <>
                <Space size={16} wrap align="start">
                  <Form.Item
                    name={['cashier', 'upgradeWindow', 'startMinutes']}
                    label={t('deviceAgent.policy.cashier.upgradeWindowStart')}
                    style={{ marginBottom: 8 }}
                    {...minutesFieldProps}
                  >
                    <TimePicker format="HH:mm" minuteStep={5} needConfirm={false} disabled={!cashierEnabled || undefined} />
                  </Form.Item>
                  <Form.Item
                    name={['cashier', 'upgradeWindow', 'endMinutes']}
                    label={t('deviceAgent.policy.cashier.upgradeWindowEnd')}
                    style={{ marginBottom: 8 }}
                    {...minutesFieldProps}
                  >
                    <TimePicker format="HH:mm" minuteStep={5} needConfirm={false} disabled={!cashierEnabled || undefined} />
                  </Form.Item>
                </Space>
                <Typography.Text type="secondary" style={{ display: 'block' }}>
                  {t('deviceAgent.policy.cashier.upgradeWindowHint', { minutes: DEVICE_AGENT_MIN_UPGRADE_WINDOW_MINUTES })}
                </Typography.Text>
              </>
            ) : null}
          </Card>

          <Card size="small" title={t('deviceAgent.policy.rustdesk.title')}>
            <Form.Item name={['rustdesk', 'enabled']} valuePropName="checked" label={t('deviceAgent.policy.rustdesk.enabled')}>
              <Switch />
            </Form.Item>
            <Row gutter={16}>
              <Col xs={24} md={12}>
                <Form.Item
                  name={['rustdesk', 'blockUninstall']}
                  valuePropName="checked"
                  label={t('deviceAgent.policy.rustdesk.blockUninstall')}
                  style={{ marginBottom: 0 }}
                >
                  <Switch disabled={!rustdeskEnabled || undefined} />
                </Form.Item>
              </Col>
              <Col xs={24} md={12}>
                <Form.Item
                  name={['rustdesk', 'reinstallIfForeignInstaller']}
                  valuePropName="checked"
                  label={t('deviceAgent.policy.rustdesk.reinstallIfForeignInstaller')}
                  extra={t('deviceAgent.policy.rustdesk.reinstallHint')}
                  style={{ marginBottom: 0 }}
                >
                  <Switch disabled={!rustdeskEnabled || undefined} />
                </Form.Item>
              </Col>
            </Row>
            <Typography.Paragraph
              type={policy.availableRustdeskVersionCode === null ? 'warning' : 'secondary'}
              style={{ margin: '16px 0 12px' }}
            >
              {policy.availableRustdeskVersionCode === null
                ? t('deviceAgent.policy.rustdesk.unavailable')
                : t('deviceAgent.policy.rustdesk.available', {
                  stable: policy.availableRustdeskVersionCode,
                  pilot: policy.availableRustdeskPilotVersionCode ?? t('deviceAgent.policy.rustdesk.pilotNone'),
                })}
            </Typography.Paragraph>
            <Form.Item
              name={['rustdesk', 'pilotStoreCodes']}
              label={t('deviceAgent.policy.rustdesk.pilotStoreCodes')}
              extra={t('deviceAgent.policy.rustdesk.pilotHint')}
            >
              <Select
                mode="multiple"
                allowClear
                optionFilterProp="label"
                placeholder={t('deviceAgent.policy.rustdesk.pilotStoreCodesPlaceholder')}
                options={storeOptions}
                disabled={!rustdeskEnabled || (rustdeskPilotMissing && !rustdeskPilotStoresSelected) || undefined}
              />
            </Form.Item>
            {/* 覆盖升级会断开正在进行的远程协助，与收银 App 一样可以把升级挡在营业时间之外。 */}
            <Form.Item
              name={['rustdesk', 'upgradeWindow', 'enabled']}
              valuePropName="checked"
              label={t('deviceAgent.policy.rustdesk.upgradeWindowEnabled')}
              extra={t('deviceAgent.policy.rustdesk.upgradeWindowEnabledHint')}
              style={rustdeskWindowEnabled ? undefined : { marginBottom: 0 }}
            >
              <Switch disabled={!rustdeskEnabled || undefined} />
            </Form.Item>
            {rustdeskWindowEnabled ? (
              <>
                <Space size={16} wrap align="start">
                  <Form.Item
                    name={['rustdesk', 'upgradeWindow', 'startMinutes']}
                    label={t('deviceAgent.policy.cashier.upgradeWindowStart')}
                    style={{ marginBottom: 8 }}
                    {...minutesFieldProps}
                  >
                    <TimePicker format="HH:mm" minuteStep={5} needConfirm={false} disabled={!rustdeskEnabled || undefined} />
                  </Form.Item>
                  <Form.Item
                    name={['rustdesk', 'upgradeWindow', 'endMinutes']}
                    label={t('deviceAgent.policy.cashier.upgradeWindowEnd')}
                    style={{ marginBottom: 8 }}
                    {...minutesFieldProps}
                  >
                    <TimePicker format="HH:mm" minuteStep={5} needConfirm={false} disabled={!rustdeskEnabled || undefined} />
                  </Form.Item>
                </Space>
                <Typography.Text type="secondary" style={{ display: 'block' }}>
                  {t('deviceAgent.policy.cashier.upgradeWindowHint', { minutes: DEVICE_AGENT_MIN_UPGRADE_WINDOW_MINUTES })}
                </Typography.Text>
              </>
            ) : null}
          </Card>

          <Card size="small" title={t('deviceAgent.policy.agent.title')}>
            <Typography.Paragraph type={agentArtifactMissing ? 'warning' : 'secondary'} style={{ marginBottom: 12 }}>
              {agentArtifactMissing
                ? t('deviceAgent.policy.agent.unavailable')
                : t('deviceAgent.policy.agent.available', { versionCode: policy.availableAgentVersionCode })}
            </Typography.Paragraph>
            <Form.Item
              name={['agent', 'enabled']}
              valuePropName="checked"
              label={t('deviceAgent.policy.agent.enabled')}
              extra={t('deviceAgent.policy.agent.enabledHint')}
            >
              <Switch disabled={(agentArtifactMissing && !agentEnabled) || undefined} />
            </Form.Item>
            <Form.Item
              name={['agent', 'storeCodes']}
              label={t('deviceAgent.policy.agent.storeCodes')}
              extra={t('deviceAgent.policy.agent.storeCodesHint')}
            >
              <Select
                mode="multiple"
                allowClear
                optionFilterProp="label"
                placeholder={t('deviceAgent.policy.agent.storeCodesPlaceholder')}
                options={storeOptions}
                disabled={!agentEnabled || agentAllStores || undefined}
              />
            </Form.Item>
            <Form.Item
              name={['agent', 'allStores']}
              valuePropName="checked"
              label={t('deviceAgent.policy.agent.allStores')}
              extra={t('deviceAgent.policy.agent.allStoresHint')}
              style={{ marginBottom: 0 }}
            >
              <Switch disabled={!agentEnabled || undefined} />
            </Form.Item>
          </Card>

          {/* 锁机：把平板锁成只能用收银。范围写法与管家自升级一致；没启用时各项照样保存和校验（方便先配好再开），只是不下发。 */}
          <Card size="small" title={t('deviceAgent.policy.kiosk.title')}>
            <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
              {t('deviceAgent.policy.kiosk.agentNote')}
            </Typography.Paragraph>
            <Form.Item
              name={['kiosk', 'enabled']}
              valuePropName="checked"
              label={t('deviceAgent.policy.kiosk.enabled')}
              extra={t('deviceAgent.policy.kiosk.enabledHint')}
            >
              <Switch />
            </Form.Item>
            <Form.Item
              name={['kiosk', 'storeCodes']}
              label={t('deviceAgent.policy.kiosk.storeCodes')}
              extra={t('deviceAgent.policy.kiosk.storeCodesHint')}
            >
              <Select
                mode="multiple"
                allowClear
                optionFilterProp="label"
                placeholder={t('deviceAgent.policy.kiosk.storeCodesPlaceholder')}
                options={storeOptions}
                disabled={kioskAllStores || undefined}
              />
            </Form.Item>
            <Form.Item
              name={['kiosk', 'allStores']}
              valuePropName="checked"
              label={t('deviceAgent.policy.kiosk.allStores')}
              extra={t('deviceAgent.policy.kiosk.allStoresHint')}
            >
              <Switch />
            </Form.Item>
            <Form.Item
              name={['kiosk', 'settingsAccess']}
              label={t('deviceAgent.policy.kiosk.settingsAccess')}
              extra={t(`deviceAgent.policy.kiosk.settingsAccessHint.${kioskSettingsAccess}`)}
              style={kioskSettingsAccess === 'full' ? { marginBottom: 12 } : undefined}
            >
              <Radio.Group
                options={KIOSK_SETTINGS_ACCESS_OPTIONS.map((value) => ({
                  label: t(`deviceAgent.policy.kiosk.settingsAccessOptions.${value}`),
                  value,
                }))}
              />
            </Form.Item>
            {kioskSettingsAccess === 'full' ? (
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 16 }}
                message={t('deviceAgent.policy.kiosk.settingsGapsTitle')}
                description={(
                  <ul style={{ margin: 0, paddingInlineStart: 18 }}>
                    <li>{t('deviceAgent.policy.kiosk.settingsGapLockScreen')}</li>
                    <li>{t('deviceAgent.policy.kiosk.settingsGapRustdesk')}</li>
                    <li>{t('deviceAgent.policy.kiosk.settingsGapScreenReader')}</li>
                  </ul>
                )}
              />
            ) : null}
            <Form.Item
              name={['kiosk', 'systemUi']}
              label={t('deviceAgent.policy.kiosk.systemUi')}
              extra={t('deviceAgent.policy.kiosk.systemUiHint')}
              normalize={normalizeKioskSystemUi}
            >
              <Checkbox.Group
                style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
                options={DEVICE_AGENT_KIOSK_SYSTEM_UI.map((item) => ({
                  label: t(`deviceAgent.policy.kiosk.systemUiOptions.${item}`),
                  value: item,
                }))}
              />
            </Form.Item>
            <Row gutter={16}>
              <Col xs={24} md={12}>
                <Form.Item
                  name={['kiosk', 'autoLaunchCashier']}
                  valuePropName="checked"
                  label={t('deviceAgent.policy.kiosk.autoLaunchCashier')}
                >
                  <Switch />
                </Form.Item>
              </Col>
              <Col xs={24} md={12}>
                <Form.Item
                  name={['kiosk', 'enrollGraceMinutes']}
                  label={t('deviceAgent.policy.kiosk.enrollGraceMinutes')}
                  extra={t('deviceAgent.policy.kiosk.enrollGraceMinutesHint')}
                >
                  <InputNumber min={0} max={DEVICE_AGENT_KIOSK_MAX_GRACE_MINUTES} precision={0} style={{ width: 160 }} />
                </Form.Item>
              </Col>
            </Row>
            <Form.Item
              name={['kiosk', 'blockDebugging']}
              valuePropName="checked"
              label={t('deviceAgent.policy.kiosk.blockDebugging')}
              extra={t('deviceAgent.policy.kiosk.blockDebuggingHint')}
            >
              <Switch />
            </Form.Item>
            <Row gutter={16}>
              <Col xs={24} md={8}>
                <Form.Item
                  name={['kiosk', 'browser', 'enabled']}
                  valuePropName="checked"
                  label={t('deviceAgent.policy.kiosk.browserEnabled')}
                  extra={t('deviceAgent.policy.kiosk.browserEnabledHint')}
                >
                  <Switch />
                </Form.Item>
              </Col>
              <Col xs={24} md={16}>
                <Form.Item
                  name={['kiosk', 'browser', 'startUrl']}
                  label={t('deviceAgent.policy.kiosk.startUrl')}
                  extra={t('deviceAgent.policy.kiosk.startUrlHint')}
                >
                  <Input allowClear inputMode="url" placeholder={t('deviceAgent.policy.kiosk.startUrlPlaceholder')} />
                </Form.Item>
              </Col>
            </Row>
            {/* forceRender：折叠着也要把字段挂到表单上，校验和「是否改过」才算得到。 */}
            <Collapse
              ghost
              size="small"
              activeKey={kioskAdvancedOpen ? [KIOSK_ADVANCED_KEY] : []}
              onChange={(key) => setKioskAdvancedOpen((Array.isArray(key) ? key : [key]).includes(KIOSK_ADVANCED_KEY))}
              items={[
                {
                  key: KIOSK_ADVANCED_KEY,
                  label: t('deviceAgent.policy.kiosk.advanced'),
                  forceRender: true,
                  children: (
                    <>
                      <Form.Item
                        name={['kiosk', 'browser', 'allowedUrls']}
                        label={t('deviceAgent.policy.kiosk.allowedUrls')}
                        extra={t('deviceAgent.policy.kiosk.allowedUrlsHint')}
                      >
                        <Select
                          mode="tags"
                          allowClear
                          open={false}
                          tokenSeparators={[',', ' ', '\n']}
                          placeholder={t('deviceAgent.policy.kiosk.allowedUrlsPlaceholder')}
                        />
                      </Form.Item>
                      <Form.Item
                        name={['kiosk', 'browser', 'packageName']}
                        label={t('deviceAgent.policy.kiosk.browserPackage')}
                        extra={t('deviceAgent.policy.kiosk.browserPackageHint')}
                      >
                        <Input style={{ maxWidth: 360 }} />
                      </Form.Item>
                      <Form.Item
                        name={['kiosk', 'extraPackages']}
                        label={t('deviceAgent.policy.kiosk.extraPackages')}
                        extra={t('deviceAgent.policy.kiosk.extraPackagesHint')}
                      >
                        <Select
                          mode="tags"
                          allowClear
                          open={false}
                          tokenSeparators={[',', ' ', '\n']}
                          placeholder={t('deviceAgent.policy.kiosk.packagesPlaceholder')}
                        />
                      </Form.Item>
                      <Form.Item
                        name={['kiosk', 'maintenancePackages']}
                        label={t('deviceAgent.policy.kiosk.maintenancePackages')}
                        extra={t('deviceAgent.policy.kiosk.maintenancePackagesHint')}
                        style={{ marginBottom: 0 }}
                      >
                        <Select
                          mode="tags"
                          allowClear
                          open={false}
                          tokenSeparators={[',', ' ', '\n']}
                          placeholder={t('deviceAgent.policy.kiosk.packagesPlaceholder')}
                        />
                      </Form.Item>
                    </>
                  ),
                },
              ]}
            />
          </Card>

          {/* 查找设备（定位上报、立即定位、远程响铃）：范围写法与管家自升级一致，门店留空不代表全部。 */}
          <Card size="small" title={t('deviceAgent.policy.findDevice.title')}>
            <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
              {t('deviceAgent.policy.findDevice.agentNote')}
            </Typography.Paragraph>
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 16 }}
              message={t('deviceAgent.policy.findDevice.noticeTitle')}
              description={(
                <ul style={{ margin: 0, paddingInlineStart: 18 }}>
                  <li>{t('deviceAgent.policy.findDevice.noticeSign')}</li>
                  <li>{t('deviceAgent.policy.findDevice.noticePrivacy')}</li>
                  <li>{t('deviceAgent.policy.findDevice.noticePermissions')}</li>
                </ul>
              )}
            />
            <Form.Item
              name={['findDevice', 'enabled']}
              valuePropName="checked"
              label={t('deviceAgent.policy.findDevice.enabled')}
              extra={t('deviceAgent.policy.findDevice.enabledHint')}
            >
              <Switch />
            </Form.Item>
            <Form.Item
              name={['findDevice', 'storeCodes']}
              label={t('deviceAgent.policy.findDevice.storeCodes')}
              extra={t('deviceAgent.policy.findDevice.storeCodesHint')}
            >
              <Select
                mode="multiple"
                allowClear
                optionFilterProp="label"
                placeholder={t('deviceAgent.policy.findDevice.storeCodesPlaceholder')}
                options={storeOptions}
                disabled={!findDeviceEnabled || findDeviceAllStores || undefined}
              />
            </Form.Item>
            <Form.Item
              name={['findDevice', 'allStores']}
              valuePropName="checked"
              label={t('deviceAgent.policy.findDevice.allStores')}
              extra={t('deviceAgent.policy.findDevice.allStoresHint')}
              style={{ marginBottom: 0 }}
            >
              <Switch disabled={!findDeviceEnabled || undefined} />
            </Form.Item>

            {/* 远程拍照：查找设备的子功能，只有同时在查找设备范围里的门店才生效；旧策略没有这一节按关。 */}
            <Typography.Title level={5} style={{ marginTop: 24, marginBottom: 8 }}>
              {t('deviceAgent.policy.findDevice.photo.title')}
            </Typography.Title>
            <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
              {t('deviceAgent.policy.findDevice.photo.note')}
            </Typography.Paragraph>
            <Form.Item
              name={['findDevice', 'photo', 'enabled']}
              valuePropName="checked"
              label={t('deviceAgent.policy.findDevice.photo.enabled')}
              extra={findDeviceEnabled
                ? t('deviceAgent.policy.findDevice.photo.enabledHint')
                : t('deviceAgent.policy.findDevice.photo.needsFindDevice')}
            >
              {/* 查找设备关着时不能新打开；已经开着的留着开关，才能关掉。 */}
              <Switch disabled={(!findDeviceEnabled && !photoEnabled) || undefined} />
            </Form.Item>
            <Form.Item
              name={['findDevice', 'photo', 'storeCodes']}
              label={t('deviceAgent.policy.findDevice.photo.storeCodes')}
              extra={t('deviceAgent.policy.findDevice.photo.storeCodesHint')}
            >
              <Select
                mode="multiple"
                allowClear
                optionFilterProp="label"
                placeholder={t('deviceAgent.policy.findDevice.photo.storeCodesPlaceholder')}
                options={storeOptions}
                disabled={!photoEnabled || photoAllStores || undefined}
              />
            </Form.Item>
            <Row gutter={16}>
              <Col xs={24} md={12}>
                <Form.Item
                  name={['findDevice', 'photo', 'allStores']}
                  valuePropName="checked"
                  label={t('deviceAgent.policy.findDevice.photo.allStores')}
                  extra={t('deviceAgent.policy.findDevice.photo.allStoresHint')}
                  style={{ marginBottom: 0 }}
                >
                  <Switch disabled={!photoEnabled || undefined} />
                </Form.Item>
              </Col>
              <Col xs={24} md={12}>
                <Form.Item
                  name={['findDevice', 'photo', 'noticeAfterCapture']}
                  valuePropName="checked"
                  label={t('deviceAgent.policy.findDevice.photo.noticeAfterCapture')}
                  extra={t('deviceAgent.policy.findDevice.photo.noticeAfterCaptureHint')}
                  style={{ marginBottom: 0 }}
                >
                  <Switch disabled={!photoEnabled || undefined} />
                </Form.Item>
              </Col>
            </Row>
          </Card>

          <Card size="small" title={t('deviceAgent.policy.systemUpdate.title')}>
            <Form.Item
              name={['systemUpdate', 'type']}
              label={t('deviceAgent.policy.systemUpdate.type')}
              style={windowed ? undefined : { marginBottom: 0 }}
            >
              <Select
                style={{ maxWidth: 320 }}
                options={DEVICE_AGENT_SYSTEM_UPDATE_TYPES.map((type) => ({
                  label: t(`deviceAgent.policy.systemUpdate.types.${type}`),
                  value: type,
                }))}
              />
            </Form.Item>
            {windowed ? (
              <>
                <Space size={16} wrap align="start">
                  <Form.Item
                    name={['systemUpdate', 'startMinutes']}
                    label={t('deviceAgent.policy.systemUpdate.start')}
                    style={{ marginBottom: 8 }}
                    {...minutesFieldProps}
                  >
                    <TimePicker format="HH:mm" minuteStep={5} needConfirm={false} />
                  </Form.Item>
                  <Form.Item
                    name={['systemUpdate', 'endMinutes']}
                    label={t('deviceAgent.policy.systemUpdate.end')}
                    style={{ marginBottom: 8 }}
                    {...minutesFieldProps}
                  >
                    <TimePicker format="HH:mm" minuteStep={5} needConfirm={false} />
                  </Form.Item>
                </Space>
                <Typography.Text type="secondary" style={{ display: 'block' }}>
                  {t('deviceAgent.policy.systemUpdate.windowHint')}
                </Typography.Text>
              </>
            ) : null}
          </Card>

          {/* 关锁屏、插电常亮：安卓 16 一上锁屏就结束录屏，远程协助会黑屏。 */}
          <Card size="small" title={t('deviceAgent.policy.screen.title')}>
            <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
              {t('deviceAgent.policy.screen.agentNote')}
            </Typography.Paragraph>
            <Row gutter={16}>
              <Col xs={24} md={12}>
                <Form.Item
                  name={['screen', 'keyguardDisabled']}
                  valuePropName="checked"
                  label={t('deviceAgent.policy.screen.keyguardDisabled')}
                  extra={t('deviceAgent.policy.screen.keyguardDisabledHint')}
                  style={{ marginBottom: 0 }}
                >
                  <Switch />
                </Form.Item>
              </Col>
              <Col xs={24} md={12}>
                <Form.Item
                  name={['screen', 'stayOnWhilePluggedIn']}
                  valuePropName="checked"
                  label={t('deviceAgent.policy.screen.stayOnWhilePluggedIn')}
                  extra={t('deviceAgent.policy.screen.stayOnWhilePluggedInHint')}
                  style={{ marginBottom: 0 }}
                >
                  <Switch />
                </Form.Item>
              </Col>
            </Row>
          </Card>

          {/* 电池采样：插着电按这个间隔采；没插电至少 15 分钟一次；0 只在每次同步时采一条。管家按这一项排采样闹钟。 */}
          <Card size="small" title={t('deviceAgent.policy.battery.title')}>
            <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
              {t('deviceAgent.policy.battery.agentNote')}
            </Typography.Paragraph>
            <Form.Item
              name={['battery', 'sampleIntervalMinutes']}
              label={t('deviceAgent.policy.battery.sampleIntervalMinutes')}
              extra={t('deviceAgent.policy.battery.sampleIntervalMinutesHint')}
              style={{ marginBottom: 0 }}
            >
              <InputNumber min={0} max={DEVICE_AGENT_MAX_BATTERY_SAMPLE_INTERVAL_MINUTES} precision={0} style={{ width: 160 }} />
            </Form.Item>
          </Card>

          <Card size="small" title={t('deviceAgent.policy.restrictions.title')}>
            <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
              {t('deviceAgent.policy.restrictions.kioskNote')}
            </Typography.Paragraph>
            <Form.Item name="restrictions" style={{ marginBottom: 0 }}>
              <Checkbox.Group
                style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
                options={DEVICE_AGENT_RESTRICTIONS.map((item) => ({
                  label: (
                    <Space size={6} wrap>
                      <span>{t(`deviceAgent.policy.restrictions.options.${item}`)}</span>
                      {restrictionTag(item)}
                    </Space>
                  ),
                  value: item,
                }))}
              />
            </Form.Item>
          </Card>
        </Space>
      </Form>

      {canManage ? (
        <Space wrap>
          {/* 还没保存过策略时，默认内容也允许直接保存成第一版 */}
          <Button type="primary" disabled={!dirty && !neverSaved} loading={saving} onClick={requestSave}>
            {t('deviceAgent.policy.save')}
          </Button>
          <Button
            disabled={!dirty || saving}
            onClick={() => {
              form.resetFields()
              form.setFieldsValue(policy.document)
            }}
          >
            {t('deviceAgent.policy.discard')}
          </Button>
        </Space>
      ) : null}

      <Modal
        open={Boolean(pendingDocument)}
        title={t('deviceAgent.policy.confirmTitle')}
        okText={t('deviceAgent.policy.save')}
        cancelText={t('common.cancel')}
        okButtonProps={{ disabled: photoComplianceMissing }}
        confirmLoading={saving}
        onOk={() => void confirmSave()}
        onCancel={() => {
          if (!saving) {
            setPendingDocument(null)
          }
        }}
        destroyOnHidden
      >
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <span>{t('deviceAgent.policy.confirmContent')}</span>
          {kioskScopeExpansion ? (
            <Alert
              type="warning"
              showIcon
              message={t('deviceAgent.policy.confirmKioskScopeTitle')}
              description={(
                <Space direction="vertical" size={8} style={{ width: '100%' }}>
                  {kioskScopeExpansion.allStores ? (
                    <span>{t('deviceAgent.policy.confirmKioskAllStores')}</span>
                  ) : (
                    <>
                      <span>{t('deviceAgent.policy.confirmKioskStores')}</span>
                      {/* 门店最多 200 家：列表限高滚动，不把确认按钮挤出屏幕。 */}
                      <div style={{ maxHeight: 160, overflowY: 'auto' }}>
                        <Space size={[4, 4]} wrap>
                          {kioskScopeExpansion.addedStoreCodes.map((code) => (
                            <Tag key={code} style={{ marginInlineEnd: 0 }}>{formatStore(code)}</Tag>
                          ))}
                        </Space>
                      </div>
                    </>
                  )}
                  <Typography.Text strong>{t('deviceAgent.policy.confirmKioskEffect')}</Typography.Text>
                </Space>
              )}
            />
          ) : null}
          {kioskOverrideImpact ? (
            <Alert
              type="warning"
              showIcon
              message={t('deviceAgent.policy.confirmKioskOverrideTitle')}
              description={(
                <Space direction="vertical" size={8} style={{ width: '100%' }}>
                  {kioskOverrideImpact.forcedLock.length > 0 ? (
                    <>
                      <span>{t('deviceAgent.policy.confirmKioskForcedLock')}</span>
                      {deviceTags(kioskOverrideImpact.forcedLock)}
                    </>
                  ) : null}
                  {kioskOverrideImpact.forcedUnlock.length > 0 ? (
                    <>
                      <span>{t('deviceAgent.policy.confirmKioskForcedUnlock')}</span>
                      {deviceTags(kioskOverrideImpact.forcedUnlock)}
                    </>
                  ) : null}
                </Space>
              )}
            />
          ) : null}
          {findDeviceScopeExpansion ? (
            <Alert
              type="warning"
              showIcon
              message={t('deviceAgent.policy.confirmFindDeviceTitle')}
              description={(
                <Space direction="vertical" size={8} style={{ width: '100%' }}>
                  {findDeviceScopeExpansion.allStores ? (
                    <span>{t('deviceAgent.policy.confirmFindDeviceAllStores')}</span>
                  ) : (
                    <>
                      <span>{t('deviceAgent.policy.confirmFindDeviceStores')}</span>
                      <div style={{ maxHeight: 160, overflowY: 'auto' }}>
                        <Space size={[4, 4]} wrap>
                          {findDeviceScopeExpansion.addedStoreCodes.map((code) => (
                            <Tag key={code} style={{ marginInlineEnd: 0 }}>{formatStore(code)}</Tag>
                          ))}
                        </Space>
                      </div>
                    </>
                  )}
                  <Typography.Text strong>{t('deviceAgent.policy.confirmFindDeviceEffect')}</Typography.Text>
                </Space>
              )}
            />
          ) : null}
          {photoScopeExpansion ? (
            <Alert
              type="error"
              showIcon
              message={t('deviceAgent.policy.confirmPhoto.title')}
              description={(
                <Space direction="vertical" size={8} style={{ width: '100%' }}>
                  {photoScopeExpansion.turnedOn ? <span>{t('deviceAgent.policy.confirmPhoto.turnedOn')}</span> : null}
                  {photoScopeExpansion.allStores ? (
                    <span>{t('deviceAgent.policy.confirmPhoto.allStores')}</span>
                  ) : photoScopeExpansion.addedStoreCodes.length > 0 ? (
                    <>
                      <span>{t('deviceAgent.policy.confirmPhoto.stores')}</span>
                      <div style={{ maxHeight: 160, overflowY: 'auto' }}>
                        <Space size={[4, 4]} wrap>
                          {photoScopeExpansion.addedStoreCodes.map((code) => (
                            <Tag key={code} style={{ marginInlineEnd: 0 }}>{formatStore(code)}</Tag>
                          ))}
                        </Space>
                      </div>
                    </>
                  ) : null}
                  <Typography.Text strong>{t('deviceAgent.policy.confirmPhoto.complianceTitle')}</Typography.Text>
                  <Space direction="vertical" size={6} style={{ width: '100%' }}>
                    {PHOTO_COMPLIANCE_ITEMS.map((item) => (
                      <Checkbox
                        key={item}
                        checked={photoCompliance.has(item)}
                        disabled={saving}
                        onChange={(event) => {
                          setPhotoCompliance((current) => {
                            const next = new Set(current)
                            if (event.target.checked) {
                              next.add(item)
                            } else {
                              next.delete(item)
                            }
                            return next
                          })
                        }}
                      >
                        {t(`deviceAgent.policy.confirmPhoto.${item}`)}
                      </Checkbox>
                    ))}
                  </Space>
                  {photoComplianceMissing ? (
                    <Typography.Text type="secondary">{t('deviceAgent.policy.confirmPhoto.allRequired')}</Typography.Text>
                  ) : null}
                </Space>
              )}
            />
          ) : null}
          {missingRecommended.length > 0 ? (
            <Alert
              type="warning"
              showIcon
              message={t('deviceAgent.policy.confirmMissingRecommendedTitle')}
              description={(
                <>
                  <ul style={{ margin: 0, paddingInlineStart: 18 }}>
                    {missingRecommended.map((item) => (
                      <li key={item}>{t(`deviceAgent.policy.restrictions.options.${item}`)}</li>
                    ))}
                  </ul>
                  <Typography.Text type="secondary">{t('deviceAgent.policy.confirmMissingRecommendedNote')}</Typography.Text>
                </>
              )}
            />
          ) : null}
        </Space>
      </Modal>
    </Space>
  )
}
