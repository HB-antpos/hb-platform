import { DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons'
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Form,
  Input,
  Modal,
  Progress,
  Segmented,
  Select,
  Space,
  Spin,
  Switch,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import dayjs from 'dayjs'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { MeasuredTable } from '../../../components/MeasuredTable'
import {
  WpfUpdateRuleError,
  deleteWpfUpdateRule,
  getWpfTargetDevices,
  getWpfTargetStores,
  getWpfUpdateRules,
  previewWpfUpdateRuleImpact,
  saveWpfUpdateRule,
} from '../../../services/wpfVersionService'
import type {
  WpfTargetDeviceOption,
  WpfTargetDeviceSummary,
  WpfTargetStoreOption,
  WpfTargetStoreSummary,
  WpfUpdateRule,
  WpfUpdateRuleImpact,
  WpfUpdateRuleImpactItem,
  WpfUpdateRuleList,
  WpfUpdateRuleScope,
  WpfUpdateRuleStats,
  WpfUpdateRuleTargetConflict,
} from '../../../types/wpfVersion'
import { createLatestRequestGuard, runLatestGuardedRequest } from '../../../utils/latestRequestGuard'
import {
  WPF_RULE_NAME_MAX_LENGTH,
  buildWpfRuleRequest,
  findWpfRuleDraftConflicts,
  getWpfRuleDraftError,
  getWpfRuleErrorCopy,
  getWpfRuleLatestPercent,
  getWpfRuleTakenDevices,
  getWpfRuleTakenStores,
  type WpfRuleDraft,
} from './ruleLogic'

const { Text } = Typography

/** 默认策略在列表最后一行展示用的摘要；默认策略本身仍由原来的表单编辑。 */
export interface WpfDefaultPolicyRow {
  targetVersion: string
  minimumSupportedVersion: string
  forceUpdate: boolean
  targetSummary: string
  updatedAt: string | null
  updatedBy: string | null
}

export interface WpfUpdateRulesCardProps {
  channel: string
  canManage: boolean
  /** 可选的已启用版本（和默认策略用同一份）。 */
  versionOptions: Array<{ label: string; value: string }>
  defaultPolicy: WpfDefaultPolicyRow | null
  /** 默认策略、版本状态变化后由页面递增，规则列表跟着重新加载（命中统计会变）。 */
  reloadToken: number
  /** 版本列表里点「新增规则」时带过来的目标版本；nonce 变化才会打开弹窗。 */
  createRequest: { version: string; nonce: number } | null
  onEditDefault: () => void
  onRulesChange: (rules: WpfUpdateRule[]) => void
  onChanged?: () => void
}

interface RuleFormValues {
  name: string
  targetVersion: string
  minimumSupportedVersion: string
  forceUpdate: boolean
  targetScope: WpfUpdateRuleScope
  targetStoreGuids: string[]
  targetDeviceRegistrationIds: number[]
}

type RuleTableRow =
  | { kind: 'rule'; key: string; rule: WpfUpdateRule }
  | { kind: 'default'; key: 'default' }

function formatDateTime(value?: string | null) {
  if (!value) {
    return '-'
  }
  const parsed = dayjs(value)
  return parsed.isValid() ? parsed.format('YYYY-MM-DD HH:mm') : value
}

function formatStoreLabel(item: WpfTargetStoreSummary | WpfTargetStoreOption) {
  return [item.storeCode, item.storeName].filter(Boolean).join(' · ') || item.storeGuid
}

function formatDeviceLabel(item: WpfTargetDeviceSummary | WpfTargetDeviceOption) {
  return [
    item.storeCode ? `[${item.storeCode}]` : '',
    item.systemDeviceNumber || `#${item.deviceRegistrationId}`,
    item.storeName,
    item.remarks,
  ].filter(Boolean).join(' · ')
}

function formatRuleTargets(rule: WpfUpdateRule) {
  if (rule.targetScope === 'stores') {
    const summaries = new Map(rule.targetStoreSummaries.map((item) => [item.storeGuid.toLowerCase(), item]))
    return rule.targetStoreGuids.map((storeGuid) => {
      const summary = summaries.get(storeGuid.toLowerCase())
      return summary ? formatStoreLabel(summary) : storeGuid
    })
  }
  const summaries = new Map(rule.targetDeviceSummaries.map((item) => [item.deviceRegistrationId, item]))
  return rule.targetDeviceRegistrationIds.map((id) => {
    const summary = summaries.get(id)
    return summary ? formatDeviceLabel(summary) : `#${id}`
  })
}

export default function WpfUpdateRulesCard({
  channel,
  canManage,
  versionOptions,
  defaultPolicy,
  reloadToken,
  createRequest,
  onEditDefault,
  onRulesChange,
  onChanged,
}: WpfUpdateRulesCardProps) {
  const { t } = useTranslation()
  const [form] = Form.useForm<RuleFormValues>()
  const [list, setList] = useState<WpfUpdateRuleList | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const listGuardRef = useRef(createLatestRequestGuard())
  const onRulesChangeRef = useRef(onRulesChange)
  onRulesChangeRef.current = onRulesChange

  // 编辑弹窗
  const [editorOpen, setEditorOpen] = useState(false)
  const [editingRule, setEditingRule] = useState<WpfUpdateRule | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [serverConflicts, setServerConflicts] = useState<WpfUpdateRuleTargetConflict[]>([])
  const [impact, setImpact] = useState<WpfUpdateRuleImpact | null>(null)
  const [impactLoading, setImpactLoading] = useState(false)
  const [impactError, setImpactError] = useState<string | null>(null)
  const [downgradeConfirmed, setDowngradeConfirmed] = useState(false)
  const impactGuardRef = useRef(createLatestRequestGuard())
  const handledCreateNonceRef = useRef<number | null>(null)

  // 目标选项（只有管理权限才会去读）
  const [stores, setStores] = useState<WpfTargetStoreOption[]>([])
  const [devices, setDevices] = useState<WpfTargetDeviceOption[]>([])
  const [optionsLoading, setOptionsLoading] = useState(false)
  const [optionsError, setOptionsError] = useState<string | null>(null)
  const deviceGuardRef = useRef(createLatestRequestGuard())
  const deviceSearchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // 删除确认
  const [deletingRule, setDeletingRule] = useState<WpfUpdateRule | null>(null)
  const [deleteImpact, setDeleteImpact] = useState<WpfUpdateRuleImpact | null>(null)
  const [deleteImpactLoading, setDeleteImpactLoading] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [deleteConfirmed, setDeleteConfirmed] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const watchedName = Form.useWatch('name', form) ?? ''
  const watchedTargetVersion = Form.useWatch('targetVersion', form) ?? ''
  const watchedMinimumVersion = Form.useWatch('minimumSupportedVersion', form) ?? ''
  const watchedForceUpdate = Form.useWatch('forceUpdate', form) ?? false
  const watchedScope = Form.useWatch('targetScope', form) ?? 'stores'
  const watchedStoreGuids = Form.useWatch('targetStoreGuids', form)
  const watchedDeviceIds = Form.useWatch('targetDeviceRegistrationIds', form)

  const rules = useMemo(() => list?.rules ?? [], [list])
  const editingRuleId = editingRule?.id ?? null

  const errorText = useCallback((error: unknown, fallback: string) => {
    if (error instanceof WpfUpdateRuleError) {
      const copy = getWpfRuleErrorCopy(error.code)
      if (copy) {
        return t(copy.key, copy.text)
      }
    }
    return error instanceof Error && error.message.trim() ? error.message : fallback
  }, [t])

  const loadRules = useCallback(async () => {
    await runLatestGuardedRequest(listGuardRef.current, () => getWpfUpdateRules(channel), {
      onStart: () => {
        setLoading(true)
        setLoadError(null)
      },
      onSuccess: (result) => {
        setList(result)
        onRulesChangeRef.current(result.rules)
      },
      onError: (error) => {
        console.error('Failed to load WPF update rules', error)
        setList(null)
        onRulesChangeRef.current([])
        setLoadError(errorText(error, t('system.wpfVersions.rules.loadFailed', '加载推送规则失败')))
      },
      onSettled: () => setLoading(false),
    })
  }, [channel, errorText, t])

  useEffect(() => {
    void loadRules()
    const guard = listGuardRef.current
    return () => guard.invalidate()
  }, [loadRules, reloadToken])

  useEffect(() => () => {
    impactGuardRef.current.invalidate()
    deviceGuardRef.current.invalidate()
    if (deviceSearchTimerRef.current) {
      clearTimeout(deviceSearchTimerRef.current)
    }
  }, [])

  const loadDevices = useCallback(async (keyword = '') => {
    await runLatestGuardedRequest(
      deviceGuardRef.current,
      () => getWpfTargetDevices({ page: 1, pageSize: 50, keyword }),
      {
        onStart: () => setOptionsLoading(true),
        onSuccess: (result) => setDevices(result.items),
        onError: (error) => {
          console.error('Failed to load WPF rule target devices', error)
          setOptionsError(errorText(error, t('system.wpfVersions.targetOptionsLoadFailed', '加载定向更新目标失败')))
        },
        onSettled: () => setOptionsLoading(false),
      },
    )
  }, [errorText, t])

  const loadTargetOptions = useCallback(async () => {
    setOptionsError(null)
    setOptionsLoading(true)
    try {
      setStores(await getWpfTargetStores())
    } catch (error) {
      console.error('Failed to load WPF rule target stores', error)
      setOptionsError(errorText(error, t('system.wpfVersions.targetOptionsLoadFailed', '加载定向更新目标失败')))
    } finally {
      setOptionsLoading(false)
    }
    await loadDevices()
  }, [errorText, loadDevices, t])

  const openEditor = useCallback((rule: WpfUpdateRule | null, presetVersion?: string) => {
    setEditingRule(rule)
    setSaveError(null)
    setServerConflicts([])
    setImpact(null)
    setImpactError(null)
    setDowngradeConfirmed(false)
    form.resetFields()
    form.setFieldsValue(rule
      ? {
        name: rule.name,
        targetVersion: rule.targetVersion,
        minimumSupportedVersion: rule.minimumSupportedVersion ?? rule.targetVersion,
        forceUpdate: rule.forceUpdate,
        targetScope: rule.targetScope,
        targetStoreGuids: rule.targetStoreGuids,
        targetDeviceRegistrationIds: rule.targetDeviceRegistrationIds,
      }
      : {
        name: '',
        targetVersion: presetVersion,
        // 新规则的最低支持版本默认跟默认策略一致，避免顺手把最低版本抬高造成强制更新。
        minimumSupportedVersion: defaultPolicy?.minimumSupportedVersion || undefined,
        forceUpdate: false,
        targetScope: 'stores',
        targetStoreGuids: [],
        targetDeviceRegistrationIds: [],
      })
    setEditorOpen(true)
    void loadTargetOptions()
  }, [defaultPolicy?.minimumSupportedVersion, form, loadTargetOptions])

  // 版本列表里的「新增规则」：每个 nonce 只响应一次。
  useEffect(() => {
    if (!createRequest || !canManage || handledCreateNonceRef.current === createRequest.nonce) {
      return
    }
    handledCreateNonceRef.current = createRequest.nonce
    openEditor(null, createRequest.version)
  }, [canManage, createRequest, openEditor])

  const closeEditor = useCallback(() => {
    impactGuardRef.current.invalidate()
    setEditorOpen(false)
    setEditingRule(null)
  }, [])

  const draft: WpfRuleDraft = useMemo(() => ({
    name: watchedName,
    targetVersion: watchedTargetVersion,
    minimumSupportedVersion: watchedMinimumVersion,
    forceUpdate: Boolean(watchedForceUpdate),
    targetScope: watchedScope,
    targetStoreGuids: watchedStoreGuids ?? [],
    targetDeviceRegistrationIds: watchedDeviceIds ?? [],
  }), [
    watchedDeviceIds,
    watchedForceUpdate,
    watchedMinimumVersion,
    watchedName,
    watchedScope,
    watchedStoreGuids,
    watchedTargetVersion,
  ])

  const editorVersionOptions = useMemo(() => {
    const options = new Map(versionOptions.map((option) => [option.value, option]))
    // 正在编辑的规则用着的版本即使不在当前分页里，也要能回显。
    for (const version of [editingRule?.targetVersion, editingRule?.minimumSupportedVersion]) {
      if (version && !options.has(version)) {
        options.set(version, { label: version, value: version })
      }
    }
    return [...options.values()]
  }, [editingRule, versionOptions])
  const activeVersions = useMemo(() => editorVersionOptions.map((option) => option.value), [editorVersionOptions])

  const draftError = useMemo(() => getWpfRuleDraftError(draft, activeVersions), [activeVersions, draft])
  const draftConflicts = useMemo(
    () => findWpfRuleDraftConflicts(draft, rules, editingRuleId),
    [draft, editingRuleId, rules],
  )

  // 影响预览只跟这几项有关：名称和强制开关不影响哪些机器升降级，改它们不用重新算。
  const impactKey = editorOpen && draftError === null && draftConflicts.length === 0
    ? JSON.stringify([
      editingRuleId,
      draft.targetVersion,
      draft.minimumSupportedVersion,
      draft.targetScope,
      draft.targetScope === 'stores' ? draft.targetStoreGuids : draft.targetDeviceRegistrationIds,
    ])
    : null
  const draftRef = useRef(draft)
  draftRef.current = draft

  useEffect(() => {
    impactGuardRef.current.invalidate()
    // 目标变了，上一次勾的「确认降级」作废，必须对着新名单重新确认。
    setDowngradeConfirmed(false)
    setServerConflicts([])
    if (impactKey === null) {
      setImpact(null)
      setImpactError(null)
      setImpactLoading(false)
      return
    }

    const timer = setTimeout(() => {
      void runLatestGuardedRequest(
        impactGuardRef.current,
        () => previewWpfUpdateRuleImpact(channel, {
          action: 'save',
          ruleId: editingRuleId,
          rule: buildWpfRuleRequest(draftRef.current, false),
        }),
        {
          onStart: () => {
            setImpactLoading(true)
            setImpactError(null)
          },
          onSuccess: setImpact,
          onError: (error) => {
            console.error('Failed to preview WPF update rule impact', error)
            setImpact(null)
            setImpactError(errorText(error, t('system.wpfVersions.rules.impactFailed', '计算影响范围失败')))
          },
          onSettled: () => setImpactLoading(false),
        },
      )
    }, 300)
    return () => clearTimeout(timer)
  }, [channel, editingRuleId, errorText, impactKey, t])

  const needsDowngradeConfirm = (impact?.downgradeCount ?? 0) > 0
  const canSave = canManage
    && draftError === null
    && draftConflicts.length === 0
    && serverConflicts.length === 0
    && !optionsError
    // 影响没算出来之前不让保存：看不到会不会降级就不能放行。
    && impact !== null
    && !impactLoading
    && (!needsDowngradeConfirm || downgradeConfirmed)

  const handleSave = async () => {
    if (!canSave) {
      return
    }
    setSaving(true)
    setSaveError(null)
    try {
      await saveWpfUpdateRule(channel, editingRuleId, buildWpfRuleRequest(draft, downgradeConfirmed))
      message.success(t('system.wpfVersions.rules.saved', '推送规则已保存'))
      closeEditor()
      onChanged?.()
      await loadRules()
    } catch (error) {
      console.error('Failed to save WPF update rule', error)
      if (error instanceof WpfUpdateRuleError && error.impact) {
        // 预览之后有机器上报了新版本：以后端这次算出的名单为准，重新确认。
        setImpact(error.impact)
        setDowngradeConfirmed(false)
      }
      if (error instanceof WpfUpdateRuleError && error.code === 'WPF_RULE_TARGET_CONFLICT') {
        setServerConflicts(error.conflicts)
        // 别人刚建了冲突的规则，列表重新拉一遍，冲突的选项会被标出来。
        void loadRules()
      }
      setSaveError(errorText(error, t('system.wpfVersions.rules.saveFailed', '保存推送规则失败')))
    } finally {
      setSaving(false)
    }
  }

  const openDelete = async (rule: WpfUpdateRule) => {
    setDeletingRule(rule)
    setDeleteImpact(null)
    setDeleteError(null)
    setDeleteConfirmed(false)
    setDeleteImpactLoading(true)
    try {
      setDeleteImpact(await previewWpfUpdateRuleImpact(channel, { action: 'delete', ruleId: rule.id }))
    } catch (error) {
      console.error('Failed to preview WPF update rule deletion', error)
      setDeleteError(errorText(error, t('system.wpfVersions.rules.impactFailed', '计算影响范围失败')))
    } finally {
      setDeleteImpactLoading(false)
    }
  }

  const handleDelete = async () => {
    if (!deletingRule) {
      return
    }
    setDeleting(true)
    setDeleteError(null)
    try {
      await deleteWpfUpdateRule(channel, deletingRule.id, deleteConfirmed)
      message.success(t('system.wpfVersions.rules.deleted', '推送规则已删除'))
      setDeletingRule(null)
      onChanged?.()
      await loadRules()
    } catch (error) {
      console.error('Failed to delete WPF update rule', error)
      if (error instanceof WpfUpdateRuleError && error.impact) {
        setDeleteImpact(error.impact)
        setDeleteConfirmed(false)
      }
      setDeleteError(errorText(error, t('system.wpfVersions.rules.deleteFailed', '删除推送规则失败')))
    } finally {
      setDeleting(false)
    }
  }

  const handleDeviceSearch = (keyword: string) => {
    if (deviceSearchTimerRef.current) {
      clearTimeout(deviceSearchTimerRef.current)
    }
    deviceSearchTimerRef.current = setTimeout(() => {
      void loadDevices(keyword)
    }, 300)
  }

  const takenStores = useMemo(() => getWpfRuleTakenStores(rules, editingRuleId), [editingRuleId, rules])
  const takenDevices = useMemo(() => getWpfRuleTakenDevices(rules, editingRuleId), [editingRuleId, rules])

  const takenSuffix = useCallback((ruleName: string) => (
    t('system.wpfVersions.rules.takenBy', '（已在规则「{{name}}」里）', { name: ruleName })
  ), [t])

  const storeOptions = useMemo(() => {
    const options = new Map<string, { label: string; value: string; disabled?: boolean }>()
    const add = (item: WpfTargetStoreSummary | WpfTargetStoreOption) => {
      const takenBy = takenStores.get(item.storeGuid.toLowerCase())
      options.set(item.storeGuid.toLowerCase(), {
        label: takenBy ? `${formatStoreLabel(item)}${takenSuffix(takenBy)}` : formatStoreLabel(item),
        value: item.storeGuid,
        disabled: Boolean(takenBy),
      })
    }
    editingRule?.targetStoreSummaries.forEach(add)
    stores.forEach(add)
    return [...options.values()]
  }, [editingRule, stores, takenStores, takenSuffix])

  const deviceOptions = useMemo(() => {
    const options = new Map<number, { label: string; value: number; disabled?: boolean }>()
    const add = (item: WpfTargetDeviceSummary | WpfTargetDeviceOption) => {
      const takenBy = takenDevices.get(item.deviceRegistrationId)
      options.set(item.deviceRegistrationId, {
        label: takenBy ? `${formatDeviceLabel(item)}${takenSuffix(takenBy)}` : formatDeviceLabel(item),
        value: item.deviceRegistrationId,
        disabled: Boolean(takenBy),
      })
    }
    editingRule?.targetDeviceSummaries.forEach(add)
    devices.forEach(add)
    for (const id of watchedDeviceIds ?? []) {
      if (!options.has(id)) {
        options.set(id, { label: `#${id}`, value: id })
      }
    }
    return [...options.values()]
  }, [devices, editingRule, takenDevices, takenSuffix, watchedDeviceIds])

  const conflictLabels = useMemo(() => {
    const storeLabels = new Map(storeOptions.map((option) => [option.value.toLowerCase(), option.label]))
    const all = [
      ...draftConflicts,
      ...serverConflicts.map((item) => ({
        storeGuid: item.storeGuid,
        deviceRegistrationId: item.deviceRegistrationId,
        ruleName: item.ruleName ?? '',
      })),
    ]
    return all.map((item) => {
      const store = item.storeGuid
        ? stores.find((candidate) => candidate.storeGuid.toLowerCase() === item.storeGuid!.toLowerCase())
        : undefined
      const target = item.storeGuid
        ? (store ? formatStoreLabel(store) : storeLabels.get(item.storeGuid.toLowerCase()) ?? item.storeGuid)
        : `#${item.deviceRegistrationId}`
      return item.storeGuid
        ? t(
          'system.wpfVersions.rules.storeConflict',
          '{{target}} 已在规则「{{name}}」里。一家分店只能属于一条分店规则，请先从那条规则里移除。',
          { target, name: item.ruleName },
        )
        : t(
          'system.wpfVersions.rules.deviceConflict',
          '机器 {{target}} 已在规则「{{name}}」里。一台机器只能属于一条机器规则，请先从那条规则里移除。',
          { target, name: item.ruleName },
        )
    })
  }, [draftConflicts, serverConflicts, storeOptions, stores, t])

  const sourceText = useCallback((source: string, ruleName: string | null, version: string | null) => {
    if (source === 'rule') {
      return `${t('system.wpfVersions.rules.sourceRule', '规则「{{name}}」', { name: ruleName ?? '' })} · ${version ?? '-'}`
    }
    if (source === 'default') {
      return `${t('system.wpfVersions.rules.defaultPolicy', '默认策略')} · ${version ?? '-'}`
    }
    return t('system.wpfVersions.rules.sourceNone', '不推送')
  }, [t])

  const impactColumns: ColumnsType<WpfUpdateRuleImpactItem> = useMemo(() => [
    {
      title: t('system.wpfVersions.rules.device', '机器'),
      dataIndex: 'systemDeviceNumber',
      width: 150,
      render: (value: string, record) => value || `#${record.deviceRegistrationId}`,
    },
    {
      title: t('system.wpfVersions.rules.store', '分店'),
      width: 170,
      render: (_, record) => [record.storeCode, record.storeName].filter(Boolean).join(' · ') || '-',
    },
    {
      title: t('system.wpfVersions.rules.currentVersion', '现在版本'),
      dataIndex: 'currentVersion',
      width: 100,
      render: (value: string | null) => value ?? '-',
    },
    {
      title: t('system.wpfVersions.rules.before', '现在命中'),
      width: 200,
      render: (_, record) => sourceText(record.beforeSource, record.beforeRuleName, record.beforeTargetVersion),
    },
    {
      title: t('system.wpfVersions.rules.after', '改动后'),
      width: 220,
      render: (_, record) => (
        <Space size={6} wrap>
          {record.change === 'downgrade'
            ? <Tag color="red">{t('system.wpfVersions.rules.downgrade', '降级')}</Tag>
            : null}
          {record.change === 'upgrade'
            ? <Tag color="green">{t('system.wpfVersions.rules.upgrade', '升级')}</Tag>
            : null}
          {record.change === 'notTargeted'
            ? <Tag color="orange">{t('system.wpfVersions.rules.notTargeted', '不再推送')}</Tag>
            : null}
          <span>{sourceText(record.afterSource, record.afterRuleName, record.afterTargetVersion)}</span>
        </Space>
      ),
    },
  ], [sourceText, t])

  const renderImpact = (
    value: WpfUpdateRuleImpact | null,
    isLoading: boolean,
    error: string | null,
    emptyHint: string,
  ) => {
    if (error) {
      return <Alert type="error" showIcon message={error} />
    }
    if (isLoading && !value) {
      return <Spin size="small" />
    }
    if (!value) {
      return <Text type="secondary">{emptyHint}</Text>
    }
    return (
      <Spin spinning={isLoading} size="small">
        <Space direction="vertical" size={8} style={{ width: '100%' }}>
          <Space size={6} wrap>
            <Tag color="green">
              {t('system.wpfVersions.rules.upgradeCount', '升级 {{count}} 台', { count: value.upgradeCount })}
            </Tag>
            <Tag color={value.downgradeCount > 0 ? 'red' : undefined}>
              {t('system.wpfVersions.rules.downgradeCount', '降级 {{count}} 台', { count: value.downgradeCount })}
            </Tag>
            <Tag>
              {t('system.wpfVersions.rules.unchangedCount', '版本不变 {{count}} 台', { count: value.unchangedCount })}
            </Tag>
            {value.notTargetedCount > 0 ? (
              <Tag color="orange">
                {t('system.wpfVersions.rules.notTargetedCount', '不再推送 {{count}} 台', { count: value.notTargetedCount })}
              </Tag>
            ) : null}
            {value.unreportedCount > 0 ? (
              <Tag>
                {t('system.wpfVersions.rules.unreportedCount', '没上报版本 {{count}} 台', { count: value.unreportedCount })}
              </Tag>
            ) : null}
          </Space>
          {value.items.length > 0 ? (
            <MeasuredTable<WpfUpdateRuleImpactItem>
              metricId="system.wpf-versions.rule-impact-table"
              size="small"
              rowKey="deviceRegistrationId"
              columns={impactColumns}
              dataSource={value.items}
              pagination={value.items.length > 8 ? { pageSize: 8, size: 'small', showSizeChanger: false } : false}
              scroll={{ x: 840 }}
            />
          ) : (
            <Text type="secondary">
              {t('system.wpfVersions.rules.impactEmpty', '没有机器的目标版本会因此变化。')}
            </Text>
          )}
          <Text type="secondary">
            {t(
              'system.wpfVersions.rules.impactNote',
              '按机器最近一次上报的版本计算；没上报过版本的机器不在名单里。',
            )}
          </Text>
        </Space>
      </Spin>
    )
  }

  const renderStats = (stats: WpfUpdateRuleStats | null) => {
    if (!stats) {
      return <Text type="secondary">-</Text>
    }
    const parts = [
      t('system.wpfVersions.rules.statsLatest', '{{count}} 台到位', { count: stats.latest }),
      stats.behind > 0
        ? t('system.wpfVersions.rules.statsBehind', '{{count}} 台待升级', { count: stats.behind })
        : null,
      stats.ahead > 0
        ? t('system.wpfVersions.rules.statsAhead', '{{count}} 台待降级', { count: stats.ahead })
        : null,
      stats.unreported > 0
        ? t('system.wpfVersions.rules.statsUnreported', '{{count}} 台没上报', { count: stats.unreported })
        : null,
    ].filter(Boolean)
    return (
      <Space direction="vertical" size={0} style={{ width: '100%' }}>
        <Text strong>{t('system.wpfVersions.rules.statsTotal', '{{count}} 台', { count: stats.total })}</Text>
        <Text type="secondary" style={{ fontSize: 12 }}>{parts.join(' · ')}</Text>
        {stats.total > 0 ? (
          <Progress percent={getWpfRuleLatestPercent(stats)} size="small" showInfo={false} />
        ) : null}
      </Space>
    )
  }

  const rows: RuleTableRow[] = useMemo(() => [
    ...rules.map((rule): RuleTableRow => ({ kind: 'rule', key: rule.id, rule })),
    { kind: 'default', key: 'default' },
  ], [rules])

  const columns: ColumnsType<RuleTableRow> = [
    {
      title: t('system.wpfVersions.rules.rule', '规则'),
      width: 220,
      render: (_, row) => (row.kind === 'default' ? (
        <Space size={6}>
          <Tag>{t('system.wpfVersions.rules.defaultTag', '默认')}</Tag>
          <Text strong>{t('system.wpfVersions.rules.defaultPolicy', '默认策略')}</Text>
        </Space>
      ) : (
        <Space size={6}>
          <Tag color={row.rule.targetScope === 'devices' ? 'purple' : 'blue'}>
            {row.rule.targetScope === 'devices'
              ? t('system.wpfVersions.rules.deviceTag', '机器')
              : t('system.wpfVersions.rules.storeTag', '分店')}
          </Tag>
          <Text strong>{row.rule.name}</Text>
        </Space>
      )),
    },
    {
      title: t('system.wpfVersions.targetScope', '更新范围'),
      width: 230,
      render: (_, row) => {
        if (row.kind === 'default') {
          return defaultPolicy
            ? (
              <Text>
                {defaultPolicy.targetSummary}
                <Text type="secondary">
                  {t('system.wpfVersions.rules.defaultScopeHint', '（没被上面规则命中的机器）')}
                </Text>
              </Text>
            )
            : <Text type="secondary">{t('system.wpfVersions.rules.defaultMissing', '还没有设置')}</Text>
        }
        const targets = formatRuleTargets(row.rule)
        const text = targets.join('；')
        return (
          <Tooltip title={targets.length > 2 ? text : undefined}>
            <Text ellipsis style={{ maxWidth: 210 }}>{text || '-'}</Text>
          </Tooltip>
        )
      },
    },
    {
      title: t('system.wpfVersions.targetVersion', '目标版本'),
      width: 100,
      render: (_, row) => (
        <Text strong>{row.kind === 'default' ? defaultPolicy?.targetVersion ?? '-' : row.rule.targetVersion}</Text>
      ),
    },
    {
      title: t('system.wpfVersions.minimumSupportedVersion', '最低支持版本'),
      width: 120,
      render: (_, row) => (row.kind === 'default'
        ? defaultPolicy?.minimumSupportedVersion ?? '-'
        : row.rule.minimumSupportedVersion ?? '-'),
    },
    {
      title: t('system.wpfVersions.forceUpdate', '强制更新'),
      width: 90,
      render: (_, row) => {
        const forced = row.kind === 'default' ? Boolean(defaultPolicy?.forceUpdate) : row.rule.forceUpdate
        return forced
          ? <Tag color="red">{t('common.yes', '是')}</Tag>
          : <Tag>{t('common.no', '否')}</Tag>
      },
    },
    {
      title: t('system.wpfVersions.rules.hitDevices', '命中机器'),
      width: 210,
      render: (_, row) => renderStats(row.kind === 'default' ? list?.defaultPolicyStats ?? null : row.rule.stats),
    },
    {
      title: t('system.wpfVersions.rules.updated', '最近修改'),
      width: 170,
      render: (_, row) => {
        const updatedAt = row.kind === 'default' ? defaultPolicy?.updatedAt : row.rule.updatedAt
        const updatedBy = row.kind === 'default' ? defaultPolicy?.updatedBy : row.rule.updatedBy
        return updatedAt ? `${formatDateTime(updatedAt)}${updatedBy ? ` · ${updatedBy}` : ''}` : '-'
      },
    },
    {
      title: t('common.actions', '操作'),
      fixed: 'right',
      width: 160,
      render: (_, row) => (row.kind === 'default' ? (
        <Button size="small" icon={<EditOutlined />} disabled={!canManage} onClick={onEditDefault}>
          {t('common.edit', '编辑')}
        </Button>
      ) : (
        <Space size={6}>
          <Button size="small" icon={<EditOutlined />} disabled={!canManage} onClick={() => openEditor(row.rule)}>
            {t('common.edit', '编辑')}
          </Button>
          <Button
            size="small"
            danger
            icon={<DeleteOutlined />}
            disabled={!canManage}
            onClick={() => void openDelete(row.rule)}
          >
            {t('common.delete', '删除')}
          </Button>
        </Space>
      )),
    },
  ]

  const deleteNeedsConfirm = (deleteImpact?.downgradeCount ?? 0) > 0

  return (
    <Card
      title={t('system.wpfVersions.rules.title', '推送规则')}
      extra={(
        <Button
          type="primary"
          icon={<PlusOutlined />}
          disabled={!canManage || loading || Boolean(loadError)}
          onClick={() => openEditor(null)}
        >
          {t('system.wpfVersions.rules.add', '新增规则')}
        </Button>
      )}
    >
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        <Alert
          type="info"
          showIcon
          message={t(
            'system.wpfVersions.rules.orderHint',
            '每台收银机只命中一条规则，从上往下找：指定机器 → 指定分店 → 默认策略。',
          )}
        />
        {loadError ? (
          <Alert
            type="error"
            showIcon
            message={loadError}
            action={<Button size="small" onClick={() => void loadRules()}>{t('common.retry', '重试')}</Button>}
          />
        ) : null}
        <MeasuredTable<RuleTableRow>
          metricId="system.wpf-versions.rules-table"
          rowKey="key"
          loading={loading}
          columns={columns}
          dataSource={rows}
          pagination={false}
          scroll={{ x: 1300 }}
        />
        {(list?.notTargetedCount ?? 0) > 0 ? (
          <Text type="secondary">
            {t(
              'system.wpfVersions.rules.notCovered',
              '另有 {{count}} 台收银机没有被任何规则或默认策略覆盖，不会收到更新。',
              { count: list?.notTargetedCount ?? 0 },
            )}
          </Text>
        ) : null}
      </Space>

      <Modal
        open={editorOpen}
        title={editingRule
          ? t('system.wpfVersions.rules.editTitle', '编辑推送规则')
          : t('system.wpfVersions.rules.addTitle', '新增推送规则')}
        width={920}
        maskClosable={false}
        onCancel={closeEditor}
        footer={(
          <Space>
            <Button onClick={closeEditor}>{t('common.cancel', '取消')}</Button>
            <Button
              type="primary"
              danger={needsDowngradeConfirm}
              loading={saving}
              disabled={!canSave}
              onClick={() => void handleSave()}
            >
              {t('system.wpfVersions.rules.save', '保存规则')}
            </Button>
          </Space>
        )}
      >
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          {optionsError ? <Alert type="error" showIcon message={optionsError} /> : null}
          <Form<RuleFormValues> form={form} name="wpfUpdateRule" layout="vertical" requiredMark={false}>
            <Form.Item
              name="name"
              label={t('system.wpfVersions.rules.name', '规则名称')}
              rules={[{ required: true, message: t('system.wpfVersions.rules.errors.nameRequired', '请填写规则名称') }]}
            >
              <Input
                maxLength={WPF_RULE_NAME_MAX_LENGTH}
                placeholder={t('system.wpfVersions.rules.namePlaceholder', '例如：Campbelltown 试装新版')}
              />
            </Form.Item>
            <Space size={16} wrap align="start">
              <Form.Item name="targetVersion" label={t('system.wpfVersions.targetVersion', '目标版本')}>
                <Select
                  style={{ width: 260 }}
                  options={editorVersionOptions}
                  placeholder={t('system.wpfVersions.selectVersion', '选择版本')}
                />
              </Form.Item>
              <Form.Item
                name="minimumSupportedVersion"
                label={t('system.wpfVersions.minimumSupportedVersion', '最低支持版本')}
                validateStatus={draftError === 'INVALID_VERSION_RANGE' ? 'error' : undefined}
                help={draftError === 'INVALID_VERSION_RANGE'
                  ? t('system.wpfVersions.invalidVersionRange', '最低支持版本不能高于目标版本')
                  : undefined}
              >
                <Select
                  style={{ width: 260 }}
                  options={editorVersionOptions}
                  placeholder={t('system.wpfVersions.selectVersion', '选择版本')}
                />
              </Form.Item>
              <Form.Item
                name="forceUpdate"
                label={t('system.wpfVersions.forceUpdate', '强制更新')}
                valuePropName="checked"
              >
                <Switch />
              </Form.Item>
            </Space>
            <Form.Item
              name="targetScope"
              label={t('system.wpfVersions.targetScope', '更新范围')}
              extra={t('system.wpfVersions.rules.scopeHint', '「全部机器」只有默认策略能选。')}
            >
              <Segmented
                options={[
                  { label: t('system.wpfVersions.targetStores', '指定分店'), value: 'stores' },
                  { label: t('system.wpfVersions.targetDevices', '指定机器'), value: 'devices' },
                ]}
              />
            </Form.Item>
            {watchedScope === 'stores' ? (
              <Form.Item name="targetStoreGuids" label={t('system.wpfVersions.targetStores', '指定分店')}>
                <Select
                  mode="multiple"
                  showSearch
                  optionFilterProp="label"
                  loading={optionsLoading}
                  status={conflictLabels.length > 0 ? 'error' : undefined}
                  options={storeOptions}
                  placeholder={t('system.wpfVersions.selectStores', '选择分店')}
                />
              </Form.Item>
            ) : (
              <Form.Item name="targetDeviceRegistrationIds" label={t('system.wpfVersions.targetDevices', '指定机器')}>
                <Select
                  mode="multiple"
                  showSearch
                  filterOption={false}
                  loading={optionsLoading}
                  status={conflictLabels.length > 0 ? 'error' : undefined}
                  options={deviceOptions}
                  placeholder={t('system.wpfVersions.searchDevices', '搜索机器编号、分店或备注')}
                  onSearch={handleDeviceSearch}
                />
              </Form.Item>
            )}
          </Form>
          {conflictLabels.length > 0 ? (
            <Alert
              type="error"
              showIcon
              message={(
                <Space direction="vertical" size={2}>
                  {conflictLabels.map((label) => <span key={label}>{label}</span>)}
                </Space>
              )}
            />
          ) : null}
          <div>
            <Text strong>{t('system.wpfVersions.rules.impactTitle', '保存后的影响')}</Text>
            <div style={{ marginTop: 8 }}>
              {renderImpact(
                impact,
                impactLoading,
                impactError,
                t('system.wpfVersions.rules.impactPending', '填好目标版本和更新范围后，这里会列出哪些机器会升级或降级。'),
              )}
            </div>
          </div>
          {needsDowngradeConfirm ? (
            <Alert
              type="warning"
              showIcon
              message={(
                <Checkbox checked={downgradeConfirmed} onChange={(event) => setDowngradeConfirmed(event.target.checked)}>
                  {t(
                    'system.wpfVersions.rules.downgradeConfirm',
                    '我确认把这 {{count}} 台机器降级到 {{version}}',
                    { count: impact?.downgradeCount ?? 0, version: draft.targetVersion },
                  )}
                </Checkbox>
              )}
            />
          ) : null}
          {saveError ? <Alert type="error" showIcon message={saveError} /> : null}
        </Space>
      </Modal>

      <Modal
        open={Boolean(deletingRule)}
        title={t('system.wpfVersions.rules.deleteTitle', '删除规则「{{name}}」？', { name: deletingRule?.name ?? '' })}
        width={920}
        maskClosable={false}
        onCancel={() => setDeletingRule(null)}
        footer={(
          <Space>
            <Button onClick={() => setDeletingRule(null)}>{t('common.cancel', '取消')}</Button>
            <Button
              type="primary"
              danger
              loading={deleting}
              disabled={!deleteImpact || deleteImpactLoading || (deleteNeedsConfirm && !deleteConfirmed)}
              onClick={() => void handleDelete()}
            >
              {t('system.wpfVersions.rules.deleteConfirmButton', '删除规则')}
            </Button>
          </Space>
        )}
      >
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Text>
            {t(
              'system.wpfVersions.rules.deleteHint',
              '删除后，这条规则里的机器会改按下一级规则或默认策略更新。',
            )}
          </Text>
          {renderImpact(deleteImpact, deleteImpactLoading, null, '')}
          {deleteNeedsConfirm ? (
            <Alert
              type="warning"
              showIcon
              message={(
                <Checkbox checked={deleteConfirmed} onChange={(event) => setDeleteConfirmed(event.target.checked)}>
                  {t(
                    'system.wpfVersions.rules.deleteDowngradeConfirm',
                    '我确认删除后这 {{count}} 台机器会被降级',
                    { count: deleteImpact?.downgradeCount ?? 0 },
                  )}
                </Checkbox>
              )}
            />
          ) : null}
          {deleteError ? <Alert type="error" showIcon message={deleteError} /> : null}
        </Space>
      </Modal>
    </Card>
  )
}
