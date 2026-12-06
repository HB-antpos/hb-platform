import { CheckCircleFilled, ExclamationCircleFilled, RightOutlined } from '@ant-design/icons'
import { Alert, Checkbox, Col, Collapse, Form, Input, InputNumber, Radio, Row, Select, Space, Switch, Tag, Typography } from 'antd'
import { useMemo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  DeviceAgentKioskSettingsAccess,
  DeviceAgentKioskSystemUi,
  DeviceAgentPolicyDocument,
  DeviceAgentRestriction,
} from '../../../types/deviceAgent'
import {
  DEVICE_AGENT_KIOSK_MAX_GRACE_MINUTES,
  DEVICE_AGENT_KIOSK_RECOMMENDED_RESTRICTIONS,
  DEVICE_AGENT_KIOSK_SYSTEM_UI,
  DEVICE_AGENT_KIOSK_SYSTEM_UI_NEEDS_HOME,
  DEVICE_AGENT_MIN_UPGRADE_WINDOW_MINUTES,
  DEVICE_AGENT_RESTRICTIONS,
  DEVICE_AGENT_SYSTEM_UPDATE_TYPES,
  buildDeviceAgentCashierVersionOptions,
  getDeviceAgentPhotoEffectiveScope,
} from './logic'
import {
  PolicyMasterSwitch,
  PolicyScopeField,
  PolicySection,
  TimeWindowFields,
  usePolicyFormContext,
} from './policyFormParts'
import LostNoticeSection from './LostNoticeSection'
import { getDeviceAgentKioskOverrideCounts, getDeviceAgentScopeCoverage } from './policyLayoutLogic'

// 收银 App 常用到的运行时权限，仅作下拉提示；也可以直接输入其他权限名。
const SUGGESTED_RUNTIME_PERMISSIONS = [
  'android.permission.CAMERA',
  'android.permission.BLUETOOTH_CONNECT',
  'android.permission.BLUETOOTH_SCAN',
  'android.permission.POST_NOTIFICATIONS',
  'android.permission.ACCESS_FINE_LOCATION',
].map((value) => ({ label: value, value }))

const KIOSK_SETTINGS_ACCESS_OPTIONS: DeviceAgentKioskSettingsAccess[] = ['full', 'none']
export const KIOSK_ADVANCED_KEY = 'advanced'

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

function useSection<K extends keyof DeviceAgentPolicyDocument>(key: K) {
  const form = Form.useFormInstance<DeviceAgentPolicyDocument>()
  // preserve：没渲染的字段（时间段、隐藏的门店名单）也要看得到当前值。
  return Form.useWatch(key, { form, preserve: true }) as DeviceAgentPolicyDocument[K] | undefined
}

// ---------- 收银 App ----------

export function CashierPolicyForm() {
  const { t } = useTranslation()
  const { policy, storeOptions } = usePolicyFormContext()
  const cashier = useSection('cashier')
  const enabled = cashier?.enabled === true
  const windowEnabled = cashier?.upgradeWindow?.enabled === true
  const targetVersionCode = cashier?.targetVersionCode
  const pilotVersionCode = cashier?.pilotVersionCode
  // 版本号只能从版本发布中心的收银正式包里选（与保存时的校验同一口径），不再手填。
  const versionOptions = useMemo(
    () => buildDeviceAgentCashierVersionOptions(policy.availableCashierBuilds ?? [], [targetVersionCode, pilotVersionCode])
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
    [pilotVersionCode, policy.availableCashierBuilds, t, targetVersionCode],
  )
  const off = !enabled || undefined

  return (
    <>
      <PolicyMasterSwitch name={['cashier', 'enabled']} label={t('deviceAgent.policy.cashier.enabled')} />
      <PolicySection title={t('deviceAgent.policy.sections.versions')}>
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
                options={versionOptions}
                disabled={off}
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
                options={versionOptions}
                disabled={off}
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
            disabled={off}
          />
        </Form.Item>
      </PolicySection>
      <PolicySection title={t('deviceAgent.policy.sections.install')}>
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
            disabled={off}
          />
        </Form.Item>
        <Form.Item name={['cashier', 'blockUninstall']} valuePropName="checked" label={t('deviceAgent.policy.cashier.blockUninstall')}>
          <Switch disabled={off} />
        </Form.Item>
        {/* 收银中不升级：覆盖安装会直接结束正在运行的收银进程，所以把升级挡在营业时间之外。 */}
        <Form.Item
          name={['cashier', 'upgradeWindow', 'enabled']}
          valuePropName="checked"
          label={t('deviceAgent.policy.cashier.upgradeWindowEnabled')}
          extra={t('deviceAgent.policy.cashier.upgradeWindowEnabledHint')}
          style={windowEnabled ? undefined : { marginBottom: 0 }}
        >
          <Switch disabled={off} />
        </Form.Item>
        {windowEnabled ? (
          <TimeWindowFields
            base={['cashier', 'upgradeWindow']}
            startLabel={t('deviceAgent.policy.cashier.upgradeWindowStart')}
            endLabel={t('deviceAgent.policy.cashier.upgradeWindowEnd')}
            hint={t('deviceAgent.policy.cashier.upgradeWindowHint', { minutes: DEVICE_AGENT_MIN_UPGRADE_WINDOW_MINUTES })}
            disabled={!enabled}
          />
        ) : null}
      </PolicySection>
    </>
  )
}

// ---------- 远程协助（RustDesk） ----------

export function RustdeskPolicyForm() {
  const { t } = useTranslation()
  const { policy, storeOptions } = usePolicyFormContext()
  const rustdesk = useSection('rustdesk')
  const enabled = rustdesk?.enabled === true
  const windowEnabled = rustdesk?.upgradeWindow?.enabled === true
  // 试点包没就绪时不能新加试点门店；已经选了的要留着输入框，才能清掉。
  const pilotMissing = policy.availableRustdeskPilotVersionCode === null
  const pilotStoresSelected = (rustdesk?.pilotStoreCodes?.length ?? 0) > 0
  const off = !enabled || undefined

  return (
    <>
      <Typography.Paragraph type={policy.availableRustdeskVersionCode === null ? 'warning' : 'secondary'} style={{ marginBottom: 12 }}>
        {policy.availableRustdeskVersionCode === null
          ? t('deviceAgent.policy.rustdesk.unavailable')
          : t('deviceAgent.policy.rustdesk.available', {
            stable: policy.availableRustdeskVersionCode,
            pilot: policy.availableRustdeskPilotVersionCode ?? t('deviceAgent.policy.rustdesk.pilotNone'),
          })}
      </Typography.Paragraph>
      <PolicyMasterSwitch name={['rustdesk', 'enabled']} label={t('deviceAgent.policy.rustdesk.enabled')} />
      <PolicySection title={t('deviceAgent.policy.sections.install')}>
        <Row gutter={16}>
          <Col xs={24} md={12}>
            <Form.Item name={['rustdesk', 'blockUninstall']} valuePropName="checked" label={t('deviceAgent.policy.rustdesk.blockUninstall')}>
              <Switch disabled={off} />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item
              name={['rustdesk', 'reinstallIfForeignInstaller']}
              valuePropName="checked"
              label={t('deviceAgent.policy.rustdesk.reinstallIfForeignInstaller')}
              extra={t('deviceAgent.policy.rustdesk.reinstallHint')}
            >
              <Switch disabled={off} />
            </Form.Item>
          </Col>
        </Row>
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
            disabled={!enabled || (pilotMissing && !pilotStoresSelected) || undefined}
          />
        </Form.Item>
        {/* 覆盖升级会断开正在进行的远程协助，与收银 App 一样可以把升级挡在营业时间之外。 */}
        <Form.Item
          name={['rustdesk', 'upgradeWindow', 'enabled']}
          valuePropName="checked"
          label={t('deviceAgent.policy.rustdesk.upgradeWindowEnabled')}
          extra={t('deviceAgent.policy.rustdesk.upgradeWindowEnabledHint')}
          style={windowEnabled ? undefined : { marginBottom: 0 }}
        >
          <Switch disabled={off} />
        </Form.Item>
        {windowEnabled ? (
          <TimeWindowFields
            base={['rustdesk', 'upgradeWindow']}
            startLabel={t('deviceAgent.policy.cashier.upgradeWindowStart')}
            endLabel={t('deviceAgent.policy.cashier.upgradeWindowEnd')}
            hint={t('deviceAgent.policy.cashier.upgradeWindowHint', { minutes: DEVICE_AGENT_MIN_UPGRADE_WINDOW_MINUTES })}
            disabled={!enabled}
          />
        ) : null}
      </PolicySection>
    </>
  )
}

// ---------- 设备管家升级 ----------

export function AgentPolicyForm() {
  const { t } = useTranslation()
  const { policy } = usePolicyFormContext()
  const agent = useSection('agent')
  const enabled = agent?.enabled === true
  // 服务器上没有管家安装包时不能新启用；已经启用的要留着开关，才能关掉。
  const artifactMissing = policy.availableAgentVersionCode === null

  return (
    <>
      <Typography.Paragraph type={artifactMissing ? 'warning' : 'secondary'} style={{ marginBottom: 12 }}>
        {artifactMissing
          ? t('deviceAgent.policy.agent.unavailable')
          : t('deviceAgent.policy.agent.available', { versionCode: policy.availableAgentVersionCode })}
      </Typography.Paragraph>
      <PolicyMasterSwitch
        name={['agent', 'enabled']}
        label={t('deviceAgent.policy.agent.enabled')}
        hint={t('deviceAgent.policy.agent.enabledHint')}
        disabled={artifactMissing && !enabled}
      />
      {/* 管家升级后不能退回旧版：范围必须是明确选出来的，门店留空不代表全部。 */}
      <PolicyScopeField
        owner={['agent']}
        label={t('deviceAgent.policy.agent.storeCodes')}
        hint={t('deviceAgent.policy.agent.storeCodesHint')}
        allHint={t('deviceAgent.policy.agent.allStoresHint')}
        placeholder={t('deviceAgent.policy.agent.storeCodesPlaceholder')}
        disabled={!enabled}
      />
    </>
  )
}

// ---------- 锁机 ----------

/** 锁机的启用前提（跨分类）：在这里直接打勾核对，点一下跳到对应的分类去改。 */
function KioskPrerequisites() {
  const { t } = useTranslation()
  const { goToField } = usePolicyFormContext()
  const cashierEnabled = useSection('cashier')?.enabled === true
  const restrictions = useSection('restrictions') ?? []
  const settingsAccess = useSection('kiosk')?.settingsAccess === 'none' ? 'none' : 'full'
  const restrictionItem = (item: DeviceAgentRestriction) => {
    const ok = restrictions.includes(item)
    const name = t(`deviceAgent.policy.restrictions.options.${item}`)
    return {
      key: item,
      ok,
      text: t(ok ? 'deviceAgent.policy.prereq.restrictionOk' : 'deviceAgent.policy.prereq.restrictionMissing', { name }),
      link: t('deviceAgent.policy.restrictions.title'),
      field: ['restrictions'],
    }
  }
  const items = [
    {
      key: 'cashier',
      ok: cashierEnabled,
      text: t(cashierEnabled ? 'deviceAgent.policy.prereq.cashierOk' : 'deviceAgent.policy.prereq.cashierMissing'),
      link: t('deviceAgent.policy.categories.cashier'),
      field: ['cashier', 'enabled'],
    },
    restrictionItem('no_safe_boot'),
    // 整包放行系统设置时，「禁止在设置里恢复出厂」也是必选（与保存前校验同一条规则）。
    ...(settingsAccess === 'full' ? [restrictionItem('no_factory_reset')] : []),
  ]
  const allOk = items.every((item) => item.ok)

  return (
    <div className={`da-policy-prereq${allOk ? ' is-ok' : ' is-missing'}`}>
      <span className="da-policy-prereq-title">{t('deviceAgent.policy.prereq.title')}</span>
      {items.map((item) => (
        <span key={item.key} className="da-policy-prereq-item">
          {item.ok
            ? <CheckCircleFilled className="da-policy-prereq-ok" />
            : <ExclamationCircleFilled className="da-policy-prereq-missing" />}
          <span>{item.text}</span>
          <Typography.Link onClick={() => goToField(item.field)}>
            {item.link} <RightOutlined style={{ fontSize: 10 }} />
          </Typography.Link>
        </span>
      ))}
    </div>
  )
}

export function KioskPolicyForm({
  advancedOpen,
  onAdvancedOpenChange,
}: {
  advancedOpen: boolean
  onAdvancedOpenChange: (open: boolean) => void
}) {
  const { t } = useTranslation()
  const { devices } = usePolicyFormContext()
  const kiosk = useSection('kiosk')
  const settingsAccess: DeviceAgentKioskSettingsAccess = kiosk?.settingsAccess === 'none' ? 'none' : 'full'
  // #1645：平板详情里可以单台设「强制锁机 / 强制不锁」，覆盖行只按门店算，这里补一句实际会多锁 / 少锁几台。
  const kioskAllStores = kiosk?.allStores === true
  const kioskStoreCodes = kiosk?.storeCodes
  const overrideNotes = useMemo(() => {
    const counts = getDeviceAgentKioskOverrideCounts({ allStores: kioskAllStores, storeCodes: kioskStoreCodes ?? [] }, devices)
    const notes: string[] = []
    if (counts.forcedUnlockInside > 0) {
      notes.push(t('deviceAgent.policy.scope.kioskForcedUnlockInside', { count: counts.forcedUnlockInside }))
    }
    if (counts.forcedLockOutside > 0) {
      notes.push(t('deviceAgent.policy.scope.kioskForcedLockOutside', { count: counts.forcedLockOutside }))
    }
    return notes
  }, [devices, kioskAllStores, kioskStoreCodes, t])

  return (
    <>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
        {t('deviceAgent.policy.kiosk.agentNote')}
      </Typography.Paragraph>
      {/* 没启用时各项照样保存和校验（方便先配好再开），只是不下发；所以范围等字段不随总开关禁用。 */}
      <PolicySection title={t('deviceAgent.policy.sections.switchAndScope')}>
        <PolicyMasterSwitch
          name={['kiosk', 'enabled']}
          label={t('deviceAgent.policy.kiosk.enabled')}
          hint={t('deviceAgent.policy.kiosk.enabledHint')}
        />
        <KioskPrerequisites />
        <PolicyScopeField
          owner={['kiosk']}
          label={t('deviceAgent.policy.kiosk.storeCodes')}
          hint={t('deviceAgent.policy.kiosk.storeCodesHint')}
          allHint={t('deviceAgent.policy.kiosk.allStoresHint')}
          placeholder={t('deviceAgent.policy.kiosk.storeCodesPlaceholder')}
          coverageNotes={overrideNotes}
        />
      </PolicySection>

      <PolicySection title={t('deviceAgent.policy.sections.staffAccess')}>
        <Form.Item
          name={['kiosk', 'settingsAccess']}
          label={t('deviceAgent.policy.kiosk.settingsAccess')}
          extra={t(`deviceAgent.policy.kiosk.settingsAccessHint.${settingsAccess}`)}
          style={settingsAccess === 'full' ? { marginBottom: 12 } : undefined}
        >
          <Radio.Group
            options={KIOSK_SETTINGS_ACCESS_OPTIONS.map((value) => ({
              label: t(`deviceAgent.policy.kiosk.settingsAccessOptions.${value}`),
              value,
            }))}
          />
        </Form.Item>
        {settingsAccess === 'full' ? (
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
            className="da-policy-checkbox-grid"
            options={DEVICE_AGENT_KIOSK_SYSTEM_UI.map((item) => ({
              label: t(`deviceAgent.policy.kiosk.systemUiOptions.${item}`),
              value: item,
            }))}
          />
        </Form.Item>
        <Row gutter={16}>
          <Col xs={24} md={12}>
            <Form.Item name={['kiosk', 'autoLaunchCashier']} valuePropName="checked" label={t('deviceAgent.policy.kiosk.autoLaunchCashier')}>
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
      </PolicySection>

      <PolicySection title={t('deviceAgent.policy.sections.browserAndDebugging')}>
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
        <Form.Item
          name={['kiosk', 'blockDebugging']}
          valuePropName="checked"
          label={t('deviceAgent.policy.kiosk.blockDebugging')}
          extra={t('deviceAgent.policy.kiosk.blockDebuggingHint')}
        >
          <Switch />
        </Form.Item>
        {/* forceRender：折叠着也要把字段挂到表单上，校验和「是否改过」才算得到。 */}
        <Collapse
          ghost
          size="small"
          activeKey={advancedOpen ? [KIOSK_ADVANCED_KEY] : []}
          onChange={(key) => onAdvancedOpenChange((Array.isArray(key) ? key : [key]).includes(KIOSK_ADVANCED_KEY))}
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
      </PolicySection>
    </>
  )
}

// ---------- 屏幕与系统 ----------

export function SystemPolicyForm() {
  const { t } = useTranslation()
  const windowed = useSection('systemUpdate')?.type === 'windowed'

  const restrictionTag = (item: DeviceAgentRestriction): ReactNode => {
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

  return (
    <>
      {/* 关锁屏、插电常亮：安卓 16 一上锁屏就结束录屏，远程协助会黑屏。 */}
      <PolicySection title={t('deviceAgent.policy.screen.title')}>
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
            >
              <Switch />
            </Form.Item>
          </Col>
        </Row>
      </PolicySection>

      <PolicySection title={t('deviceAgent.policy.systemUpdate.title')}>
        <Form.Item name={['systemUpdate', 'type']} label={t('deviceAgent.policy.systemUpdate.type')}>
          <Select
            style={{ maxWidth: 320 }}
            options={DEVICE_AGENT_SYSTEM_UPDATE_TYPES.map((type) => ({
              label: t(`deviceAgent.policy.systemUpdate.types.${type}`),
              value: type,
            }))}
          />
        </Form.Item>
        {windowed ? (
          <TimeWindowFields
            base={['systemUpdate']}
            startLabel={t('deviceAgent.policy.systemUpdate.start')}
            endLabel={t('deviceAgent.policy.systemUpdate.end')}
            hint={t('deviceAgent.policy.systemUpdate.windowHint')}
          />
        ) : null}
      </PolicySection>

      <PolicySection title={t('deviceAgent.policy.restrictions.title')}>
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
      </PolicySection>
    </>
  )
}

// ---------- 查找设备（含远程拍照） ----------

export function FindDevicePolicyForm() {
  const { t } = useTranslation()
  const { devices } = usePolicyFormContext()
  const findDevice = useSection('findDevice')
  const enabled = findDevice?.enabled === true
  // 旧策略没有 photo 一节时按关处理（读取时已补成默认值）。
  const photoEnabled = findDevice?.photo?.enabled === true
  // 拍照真正生效的范围 = 查找设备 ∩ 拍照：覆盖台数按这个算。
  const photoCoverage = useMemo(() => {
    const effective = getDeviceAgentPhotoEffectiveScope(findDevice ? { findDevice } as DeviceAgentPolicyDocument : undefined)
    return { ...getDeviceAgentScopeCoverage(effective, devices), allStores: effective.allStores }
  }, [devices, findDevice])

  return (
    <>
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
      {/* 范围写法与管家自升级一致，门店留空不代表全部。 */}
      <PolicySection title={t('deviceAgent.policy.sections.switchAndScope')}>
        <PolicyMasterSwitch
          name={['findDevice', 'enabled']}
          label={t('deviceAgent.policy.findDevice.enabled')}
          hint={t('deviceAgent.policy.findDevice.enabledHint')}
        />
        <PolicyScopeField
          owner={['findDevice']}
          label={t('deviceAgent.policy.findDevice.storeCodes')}
          hint={t('deviceAgent.policy.findDevice.storeCodesHint')}
          allHint={t('deviceAgent.policy.findDevice.allStoresHint')}
          placeholder={t('deviceAgent.policy.findDevice.storeCodesPlaceholder')}
          disabled={!enabled}
        />
      </PolicySection>

      {/* 远程拍照：查找设备的子功能，只有同时在查找设备范围里的门店才生效；旧策略没有这一节按关。 */}
      <PolicySection title={t('deviceAgent.policy.findDevice.photo.title')}>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
          {t('deviceAgent.policy.findDevice.photo.note')}
        </Typography.Paragraph>
        {/* 查找设备关着时不能新打开；已经开着的留着开关，才能关掉。 */}
        <PolicyMasterSwitch
          name={['findDevice', 'photo', 'enabled']}
          label={t('deviceAgent.policy.findDevice.photo.enabled')}
          hint={enabled ? t('deviceAgent.policy.findDevice.photo.enabledHint') : t('deviceAgent.policy.findDevice.photo.needsFindDevice')}
          disabled={!enabled && !photoEnabled}
        />
        <PolicyScopeField
          owner={['findDevice', 'photo']}
          label={t('deviceAgent.policy.findDevice.photo.storeCodes')}
          hint={t('deviceAgent.policy.findDevice.photo.storeCodesHint')}
          allHint={t('deviceAgent.policy.findDevice.photo.allStoresHint')}
          placeholder={t('deviceAgent.policy.findDevice.photo.storeCodesPlaceholder')}
          disabled={!photoEnabled}
          coverage={photoCoverage}
          coverageLabel={t('deviceAgent.policy.scope.photoEffective')}
        />
        <Form.Item
          name={['findDevice', 'photo', 'noticeAfterCapture']}
          valuePropName="checked"
          label={t('deviceAgent.policy.findDevice.photo.noticeAfterCapture')}
          extra={t('deviceAgent.policy.findDevice.photo.noticeAfterCaptureHint')}
          style={{ marginBottom: 0 }}
        >
          <Switch disabled={!photoEnabled || undefined} />
        </Form.Item>
      </PolicySection>

      <LostNoticeSection />
    </>
  )
}
