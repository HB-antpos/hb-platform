import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  Form,
  Modal,
  Row,
  Select,
  Skeleton,
  Space,
  Switch,
  TimePicker,
  Typography,
  message,
} from 'antd'
import dayjs, { type Dayjs } from 'dayjs'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { saveDeviceAgentPolicy } from '../../../services/deviceAgentService'
import type { DeviceAgentPolicy, DeviceAgentPolicyDocument } from '../../../types/deviceAgent'
import type { StoreOption } from '../../../types/deviceRegistration'
import { formatDeviceAgentDateTime } from './cells'
import {
  DEVICE_AGENT_MIN_UPGRADE_WINDOW_MINUTES,
  DEVICE_AGENT_RESTRICTIONS,
  DEVICE_AGENT_SYSTEM_UPDATE_TYPES,
  buildDeviceAgentCashierVersionOptions,
  buildDeviceAgentPolicyDocument,
  getDeviceAgentConflictFeedback,
  getDeviceAgentPolicyInvalidReason,
  isDeviceAgentPolicyConflict,
  isSameDeviceAgentPolicyDocument,
  resolveDeviceAgentErrorMessage,
  validateDeviceAgentPolicyDocument,
} from './logic'

interface PolicyPanelProps {
  policy: DeviceAgentPolicy | null
  loading: boolean
  loadError: string | null
  stores: StoreOption[]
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
  canManage,
  onReload,
  onSaved,
}: PolicyPanelProps) {
  const { t } = useTranslation()
  const [form] = Form.useForm<DeviceAgentPolicyDocument>()
  const [pendingDocument, setPendingDocument] = useState<DeviceAgentPolicyDocument | null>(null)
  const [saving, setSaving] = useState(false)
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
  const agentEnabled = watched?.agent?.enabled === true
  const agentAllStores = watched?.agent?.allStores === true
  // 服务器上没有管家安装包时不能新启用；已经启用的要留着开关，才能关掉。
  const agentArtifactMissing = policy.availableAgentVersionCode === null

  const requestSave = () => {
    const document = buildDeviceAgentPolicyDocument(form.getFieldsValue(true) as DeviceAgentPolicyDocument)
    const issues = validateDeviceAgentPolicyDocument(document)
    if (issues.length > 0) {
      // 把每条问题挂到对应输入框下面，并滚到第一条。
      form.setFields(issues.map((issue) => ({
        name: issue.field,
        errors: [t(`deviceAgent.policy.issues.${issue.code}`, { minutes: DEVICE_AGENT_MIN_UPGRADE_WINDOW_MINUTES })],
      })))
      form.scrollToField(issues[0].field, { block: 'center' })
      return
    }
    setPendingDocument(document)
  }

  const confirmSave = async () => {
    if (!pendingDocument) {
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

          <Card size="small" title={t('deviceAgent.policy.restrictions.title')}>
            <Form.Item name="restrictions" style={{ marginBottom: 0 }}>
              <Checkbox.Group
                style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
                options={DEVICE_AGENT_RESTRICTIONS.map((item) => ({
                  label: t(`deviceAgent.policy.restrictions.options.${item}`),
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
        confirmLoading={saving}
        onOk={() => void confirmSave()}
        onCancel={() => {
          if (!saving) {
            setPendingDocument(null)
          }
        }}
        destroyOnHidden
      >
        {t('deviceAgent.policy.confirmContent')}
      </Modal>
    </Space>
  )
}
