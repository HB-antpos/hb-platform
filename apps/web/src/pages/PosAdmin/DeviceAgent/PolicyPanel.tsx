import {
  AimOutlined,
  CloseCircleFilled,
  CloudSyncOutlined,
  DesktopOutlined,
  EditOutlined,
  LockOutlined,
  ReloadOutlined,
  SaveOutlined,
  SettingOutlined,
  ShopOutlined,
  ThunderboltOutlined,
  WarningFilled,
} from '@ant-design/icons'
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Form,
  Modal,
  Skeleton,
  Space,
  Tag,
  Typography,
  message,
} from 'antd'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { getDeviceAgentPolicy, saveDeviceAgentPolicy } from '../../../services/deviceAgentService'
import { useTabsStore } from '../../../store/tabs'
import type { DeviceAgentDevice, DeviceAgentPolicy, DeviceAgentPolicyDocument } from '../../../types/deviceAgent'
import type { StoreOption } from '../../../types/deviceRegistration'
import BatteryPolicyCard from './BatteryPolicyCard'
import { formatDeviceAgentDateTime, formatDeviceAgentModel } from './cells'
import {
  DEVICE_AGENT_MIN_UPGRADE_WINDOW_MINUTES,
  buildDeviceAgentPolicyDocument,
  getDeviceAgentConflictFeedback,
  getDeviceAgentFindDeviceScopeExpansion,
  getDeviceAgentKioskOverrideImpact,
  getDeviceAgentKioskScopeExpansion,
  getDeviceAgentMissingRecommendedRestrictions,
  getDeviceAgentPhotoScopeExpansion,
  getDeviceAgentPolicyInvalidReason,
  isDeviceAgentBatteryThresholdField,
  isDeviceAgentKioskAdvancedField,
  isDeviceAgentPolicyConflict,
  isSameDeviceAgentPolicyDocument,
  resolveDeviceAgentErrorMessage,
  validateDeviceAgentPolicyDocument,
  type DeviceAgentPolicyIssueField,
} from './logic'
import {
  AgentPolicyForm,
  CashierPolicyForm,
  FindDevicePolicyForm,
  KioskPolicyForm,
  RustdeskPolicyForm,
  SystemPolicyForm,
} from './PolicyCategoryForms'
import PolicyChangeTable, { CopyPolicyChangesButton } from './PolicyChangeTable'
import { PolicyFormContext, type PolicyFormContextValue } from './policyFormParts'
import {
  DEVICE_AGENT_POLICY_CATEGORIES,
  DEVICE_AGENT_POLICY_CATEGORY_GROUPS,
  countDeviceAgentPolicyIssuesByCategory,
  diffDeviceAgentPolicyDocuments,
  getDeviceAgentPolicyChangedCategories,
  getDeviceAgentPolicyFieldCategory,
  isNewerDeviceAgentPolicyVersion,
  sortDeviceAgentPolicyCategories,
  type DeviceAgentPolicyCategory,
  type DeviceAgentPolicyChange,
} from './policyLayoutLogic'
import './policyPanel.css'

/** 策略页有未保存修改时报给页面：切到「受管平板」前要先问一句。 */
export interface DeviceAgentPolicyDirtyState {
  count: number
  categories: DeviceAgentPolicyCategory[]
}

interface PolicyPanelProps {
  policy: DeviceAgentPolicy | null
  loading: boolean
  loadError: string | null
  stores: StoreOption[]
  /** 受管平板：「生效范围」下面那行覆盖几台按它数。 */
  devices: DeviceAgentDevice[]
  canManage: boolean
  /** 重新读取策略；返回是否读到了。 */
  onReload: () => Promise<boolean>
  /** 读到了新的策略（保存成功、查版本号发现别人存了新版）：交给页面统一保存。 */
  onPolicyChange: (policy: DeviceAgentPolicy) => void
  onDirtyChange?: (state: DeviceAgentPolicyDirtyState | null) => void
}

// 远程拍照范围变大时保存前必须逐条确认的四件事（法务、提前 14 天书面告知员工、入口告示与机身标签、隐私政策）。
const PHOTO_COMPLIANCE_ITEMS = ['legal', 'notice', 'sign', 'privacy'] as const
type PhotoComplianceItem = (typeof PHOTO_COMPLIANCE_ITEMS)[number]

// 每分钟查一次服务器上的版本号；切回页面（窗口重新获得焦点）时也查一次。
const POLICY_VERSION_CHECK_INTERVAL_MS = 60_000

const CATEGORY_ICONS: Record<DeviceAgentPolicyCategory, ReactNode> = {
  cashier: <ShopOutlined />,
  rustdesk: <DesktopOutlined />,
  agent: <CloudSyncOutlined />,
  kiosk: <LockOutlined />,
  system: <SettingOutlined />,
  findDevice: <AimOutlined />,
  battery: <ThunderboltOutlined />,
}

/** 后台页头 + 固定页签栏的实际高度：保存栏吸在它们下面（页签栏可以取消固定，窄屏页头也更矮）。 */
function useAdminStickyTop() {
  const pinTabsBar = useTabsStore((state) => state.pinTabsBar)
  const [top, setTop] = useState(64)
  useLayoutEffect(() => {
    const measure = () => {
      const header = document.querySelector('.admin-header')
      const pinnedTabs = document.querySelector('.tabs-shell-pinned')
      setTop(Math.round((header?.getBoundingClientRect().height ?? 0) + (pinnedTabs?.getBoundingClientRect().height ?? 0)))
    }
    measure()
    // 页签栏的固定 / 取消固定由后台外壳在同一轮渲染里改类名，下一帧再量一次兜底。
    const frame = window.requestAnimationFrame(measure)
    window.addEventListener('resize', measure)
    return () => {
      window.cancelAnimationFrame(frame)
      window.removeEventListener('resize', measure)
    }
  }, [pinTabsBar])
  return top
}

/** 元素高度（保存栏放不下时会折成两行，导航的吸顶位置跟着变）。 */
function useElementHeight(element: HTMLElement | null, fallback: number) {
  const [height, setHeight] = useState(fallback)
  useLayoutEffect(() => {
    if (!element) {
      return
    }
    const update = () => setHeight(Math.round(element.getBoundingClientRect().height))
    update()
    if (typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])
  return height
}

export default function PolicyPanel({
  policy,
  loading,
  loadError,
  stores,
  devices,
  canManage,
  onReload,
  onPolicyChange,
  onDirtyChange,
}: PolicyPanelProps) {
  const { t } = useTranslation()
  const [form] = Form.useForm<DeviceAgentPolicyDocument>()
  // 底稿：表单正在编辑的那一版。保存时带它的版本号（乐观锁），「改了哪些」也跟它比。
  // 别人保存了新版本时不自动换底稿（会冲掉正在改的内容），只在保存栏提醒，由用户选择载入。
  const [base, setBase] = useState<DeviceAgentPolicy | null>(null)
  const baseRef = useRef<DeviceAgentPolicy | null>(null)
  // 服务器上比底稿新的那一版（只在有未保存修改时记下；没修改时直接载入）。
  const [latest, setLatest] = useState<DeviceAgentPolicy | null>(null)
  // 下一份读到的策略无论如何都要载入（保存成功、冲突后重读）。
  const forceAdoptRef = useRef(false)
  const [activeCategory, setActiveCategory] = useState<DeviceAgentPolicyCategory>('cashier')
  const [pendingDocument, setPendingDocument] = useState<DeviceAgentPolicyDocument | null>(null)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  // 远程拍照合规确认框里勾上的项；每次打开保存确认框都从全不勾开始。
  const [photoCompliance, setPhotoCompliance] = useState<ReadonlySet<PhotoComplianceItem>>(() => new Set())
  // 锁机「高级」、电池「判定阈值」两个折叠区：受控展开，校验出错的字段在里面时自动展开，提示才看得见。
  const [kioskAdvancedOpen, setKioskAdvancedOpen] = useState(false)
  const [batteryThresholdsOpen, setBatteryThresholdsOpen] = useState(false)
  // 点过保存且没通过校验：之后按当前内容实时重算问题，导航上的红色数字随修改减少。
  const [showIssues, setShowIssues] = useState(false)
  const [changesOpen, setChangesOpen] = useState(false)
  const [loadLatestOpen, setLoadLatestOpen] = useState(false)
  // 版本冲突后：冲突前编辑的那一版、没存上的改动。
  const [conflict, setConflict] = useState<{ previous: DeviceAgentPolicy; lost: DeviceAgentPolicyChange[] } | null>(null)
  const [rootElement, setRootElement] = useState<HTMLDivElement | null>(null)
  const [barElement, setBarElement] = useState<HTMLDivElement | null>(null)
  const layoutRef = useRef<HTMLDivElement | null>(null)
  const stickyTop = useAdminStickyTop()
  const barHeight = useElementHeight(barElement, 54)
  const navTop = stickyTop + barHeight + 12
  // preserve：没显示的分类、折叠区和只在某些模式下渲染的字段，也要算进「是否改过」。
  const watched = Form.useWatch([], { form, preserve: true }) as DeviceAgentPolicyDocument | undefined

  const adopt = useCallback((next: DeviceAgentPolicy) => {
    baseRef.current = next
    setBase(next)
    setLatest(null)
    setShowIssues(false)
    form.resetFields()
    form.setFieldsValue(next.document)
  }, [form])

  useEffect(() => {
    if (!policy) {
      return
    }
    const current = baseRef.current
    const force = forceAdoptRef.current
    forceAdoptRef.current = false
    if (!current || force) {
      adopt(policy)
      return
    }
    // 轮询结果可能比刚保存的晚回来：比底稿旧的版本一律不理。
    if (policy.policyVersion < current.policyVersion) {
      return
    }
    const editing = !isSameDeviceAgentPolicyDocument(form.getFieldsValue(true) as DeviceAgentPolicyDocument, current.document)
    if (!editing) {
      adopt(policy)
      return
    }
    if (policy.policyVersion === current.policyVersion) {
      // 同一版（例如点了页头「刷新」）：只更新安装包等附带信息，不动正在改的内容。
      baseRef.current = policy
      setBase(policy)
      return
    }
    // 有未保存修改时别人存了新版本：保存栏变黄提醒，不覆盖表单。
    setLatest(policy)
  }, [adopt, form, policy])

  const current = base ?? policy
  const builtWatched = useMemo(() => (watched ? buildDeviceAgentPolicyDocument(watched) : null), [watched])
  const builtBase = useMemo(() => (current ? buildDeviceAgentPolicyDocument(current.document) : null), [current])
  const changes = useMemo(
    () => (builtWatched && builtBase ? diffDeviceAgentPolicyDocuments(builtBase, builtWatched) : []),
    [builtBase, builtWatched],
  )
  const dirty = Boolean(builtWatched && builtBase) && JSON.stringify(builtWatched) !== JSON.stringify(builtBase)
  const dirtyCategories = useMemo(() => getDeviceAgentPolicyChangedCategories(changes), [changes])
  const liveIssues = useMemo(
    () => (showIssues && builtWatched ? validateDeviceAgentPolicyDocument(builtWatched) : []),
    [builtWatched, showIssues],
  )
  const issueCounts = useMemo(() => countDeviceAgentPolicyIssuesByCategory(liveIssues), [liveIssues])

  // 有修改时别人存的新版本先记着；改动全撤回了就直接载入新版。
  useEffect(() => {
    if (latest && !dirty) {
      adopt(latest)
    }
  }, [adopt, dirty, latest])

  // 告诉页面现在有没有未保存修改（切到「受管平板」前要问）；离开策略页时清掉。
  const dirtyCount = changes.length
  const dirtyCategoryKey = dirtyCategories.join(',')
  useEffect(() => {
    onDirtyChange?.(dirty
      ? { count: dirtyCount, categories: dirtyCategoryKey ? (dirtyCategoryKey.split(',') as DeviceAgentPolicyCategory[]) : [] }
      : null)
  }, [dirty, dirtyCategoryKey, dirtyCount, onDirtyChange])
  useEffect(() => () => onDirtyChange?.(null), [onDirtyChange])

  // 关闭或刷新浏览器标签：有未保存修改时交给浏览器原生确认。
  useEffect(() => {
    if (!dirty) {
      return
    }
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [dirty])

  // 只读查版本号：别人存了新版本就交给页面；有修改时这里只会让保存栏变黄，不会动表单。
  const hasBase = base !== null
  useEffect(() => {
    if (!hasBase) {
      return
    }
    let disposed = false
    let checking = false
    const check = async () => {
      // 保存中、浏览器标签在后台、本页被缓存隐藏（切到了别的菜单）时都不查。
      if (checking || savingRef.current || document.visibilityState !== 'visible') {
        return
      }
      if (!rootElement || rootElement.getClientRects().length === 0) {
        return
      }
      checking = true
      try {
        const remote = await getDeviceAgentPolicy()
        const baseVersion = baseRef.current?.policyVersion ?? 0
        if (!disposed && isNewerDeviceAgentPolicyVersion(remote.policyVersion, baseVersion)) {
          onPolicyChange(remote)
        }
      } catch (error) {
        // 查不到就等下一轮，不打扰用户。
        console.warn('Check device agent policy version failed', error)
      } finally {
        checking = false
      }
    }
    const timer = window.setInterval(() => void check(), POLICY_VERSION_CHECK_INTERVAL_MS)
    const handleFocus = () => void check()
    window.addEventListener('focus', handleFocus)
    document.addEventListener('visibilitychange', handleFocus)
    return () => {
      disposed = true
      window.clearInterval(timer)
      window.removeEventListener('focus', handleFocus)
      document.removeEventListener('visibilitychange', handleFocus)
    }
  }, [hasBase, onPolicyChange, rootElement])

  const storeOptions = useMemo(
    () => stores.map((store) => ({ label: `${store.storeCode} / ${store.storeName}`, value: store.storeCode })),
    [stores],
  )
  const storeNameMap = useMemo(() => new Map(stores.map((store) => [store.storeCode, store.storeName])), [stores])
  const formatStore = useCallback((storeCode: string) => {
    const name = storeNameMap.get(storeCode)
    return name ? `${storeCode} / ${name}` : storeCode
  }, [storeNameMap])
  const localizedErrors = useMemo<Record<string, string>>(() => ({
    DEVICE_AGENT_INVALID_REQUEST: t('deviceAgent.errors.DEVICE_AGENT_INVALID_REQUEST'),
    DEVICE_AGENT_POLICY_SAVE_FAILED: t('deviceAgent.errors.DEVICE_AGENT_POLICY_SAVE_FAILED'),
  }), [t])

  /** 切到某一类；页面已经往下滚过时，把分类卡片顶端滚回保存栏下面。 */
  const selectCategory = useCallback((category: DeviceAgentPolicyCategory) => {
    setActiveCategory(category)
    const layout = layoutRef.current
    if (layout) {
      const offset = layout.getBoundingClientRect().top - navTop
      if (offset < 0) {
        window.scrollBy({ top: offset })
      }
    }
  }, [navTop])

  /** 跳到某个输入框：切到它所在的分类、展开它所在的折叠区，下一轮渲染后再滚过去。 */
  const goToField = useCallback((field: readonly string[]) => {
    setActiveCategory(getDeviceAgentPolicyFieldCategory(field))
    const issueField = field as unknown as DeviceAgentPolicyIssueField
    if (isDeviceAgentKioskAdvancedField(issueField)) {
      setKioskAdvancedOpen(true)
    }
    if (isDeviceAgentBatteryThresholdField(issueField)) {
      setBatteryThresholdsOpen(true)
    }
    window.setTimeout(() => form.scrollToField([...field], { block: 'center' }), 0)
  }, [form])

  const formContext = useMemo<PolicyFormContextValue | null>(
    () => (current ? { policy: current, storeOptions, devices, goToField } : null),
    [current, devices, goToField, storeOptions],
  )

  if (!current || !formContext) {
    return loadError && !loading
      ? <Alert type="error" showIcon message={loadError} action={<Button size="small" onClick={() => void onReload()}>{t('common.retry')}</Button>} />
      : <Card size="small"><Skeleton active paragraph={{ rows: 6 }} /></Card>
  }

  const neverSaved = current.policyVersion === 0
  const stale = latest !== null
  const categoryNames = (categories: DeviceAgentPolicyCategory[]) => categories
    .map((category) => t(`deviceAgent.policy.categories.${category}`))
    .join(t('deviceAgent.policy.changes.values.separator'))
  const issueCategories = sortDeviceAgentPolicyCategories(issueCounts.keys())
  // 保存确认框里的提醒：锁机 / 查找设备范围变大（列出新加的门店）、远程拍照范围变大（四项合规确认）、整包放行设置却没勾全「强烈建议」的限制项。
  const kioskScopeExpansion = pendingDocument ? getDeviceAgentKioskScopeExpansion(current.document, pendingDocument) : null
  // 单独设置过的平板（#1645）：总开关从关打开时「强制锁机」的也会锁上；新加进范围的门店里「强制不锁」的不会锁。
  const kioskOverrideImpact = pendingDocument ? getDeviceAgentKioskOverrideImpact(current.document, pendingDocument, devices) : null
  const findDeviceScopeExpansion = pendingDocument ? getDeviceAgentFindDeviceScopeExpansion(current.document, pendingDocument) : null
  const photoScopeExpansion = pendingDocument ? getDeviceAgentPhotoScopeExpansion(current.document, pendingDocument) : null
  const photoComplianceMissing = photoScopeExpansion !== null && PHOTO_COMPLIANCE_ITEMS.some((item) => !photoCompliance.has(item))
  const missingRecommended = pendingDocument ? getDeviceAgentMissingRecommendedRestrictions(pendingDocument) : []
  const pendingChanges = pendingDocument && builtBase ? diffDeviceAgentPolicyDocuments(builtBase, pendingDocument) : []

  const requestSave = () => {
    const document = buildDeviceAgentPolicyDocument(form.getFieldsValue(true) as DeviceAgentPolicyDocument)
    const issues = validateDeviceAgentPolicyDocument(document)
    if (issues.length > 0) {
      // 把每条问题挂到对应输入框下面。同一个输入框可能有几条（例如限制项同时缺两条必选），合并后一起挂。
      const grouped = new Map<string, { name: DeviceAgentPolicyIssueField; errors: string[] }>()
      for (const issue of issues) {
        const key = issue.field.join('.')
        const entry = grouped.get(key) ?? { name: issue.field, errors: [] }
        entry.errors.push(t(`deviceAgent.policy.issues.${issue.code}`, {
          minutes: DEVICE_AGENT_MIN_UPGRADE_WINDOW_MINUTES,
          value: issue.value ?? '',
          min: issue.min ?? '',
          max: issue.max ?? '',
        }))
        grouped.set(key, entry)
      }
      form.setFields([...grouped.values()])
      setShowIssues(true)
      // 出错的字段在折叠区里（锁机「高级」、电池「判定阈值」）：先展开，切到别的分类时提示也看得见。
      if (issues.some((issue) => isDeviceAgentKioskAdvancedField(issue.field))) {
        setKioskAdvancedOpen(true)
      }
      if (issues.some((issue) => isDeviceAgentBatteryThresholdField(issue.field))) {
        setBatteryThresholdsOpen(true)
      }
      // 切到第一处问题所在的分类并滚过去；其余分类在导航上标红色数字。
      goToField(issues[0].field)
      return
    }
    setShowIssues(false)
    setPhotoCompliance(new Set())
    setPendingDocument(document)
  }

  const confirmSave = async () => {
    if (!pendingDocument || photoComplianceMissing) {
      return
    }
    const editingBase = current
    setSaving(true)
    savingRef.current = true
    try {
      const saved = await saveDeviceAgentPolicy(editingBase.policyVersion, pendingDocument)
      setPendingDocument(null)
      forceAdoptRef.current = true
      onPolicyChange(saved)
      message.success(t(
        saved.policyVersion === editingBase.policyVersion ? 'deviceAgent.policy.unchanged' : 'deviceAgent.policy.saved',
        { version: saved.policyVersion },
      ))
    } catch (error) {
      console.error('Save device agent policy failed', error)
      const attempted = pendingDocument
      setPendingDocument(null)
      if (isDeviceAgentPolicyConflict(error)) {
        // 关键并发处理：版本对不上时只重新读取权威内容，绝不自动重放这次写入。
        // 先记下这次没存上的改动，载入新版后逐条列出来，方便对照重新改。
        const lost = diffDeviceAgentPolicyDocuments(buildDeviceAgentPolicyDocument(editingBase.document), attempted)
        forceAdoptRef.current = true
        const feedback = getDeviceAgentConflictFeedback(
          await onReload(),
          t('deviceAgent.policy.conflict'),
          t('deviceAgent.policy.conflictRefreshFailed'),
        )
        if (feedback.type === 'warning') {
          setConflict({ previous: editingBase, lost })
        } else {
          // 没读到新版：表单保持原样，按真实读取结果提示，不误报「已载入」。
          forceAdoptRef.current = false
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
      savingRef.current = false
    }
  }

  /** 导航上每类的一行摘要：开 / 关与范围，不用点开也知道现在怎么配的（按表单里的当前内容）。 */
  const describeCategory = (document: DeviceAgentPolicyDocument, category: DeviceAgentPolicyCategory) => {
    const status = (on: boolean) => t(on ? 'deviceAgent.policy.nav.on' : 'deviceAgent.policy.nav.off')
    const scopeText = (scope: { allStores: boolean; storeCodes: string[] } | undefined) => (scope?.allStores
      ? t('deviceAgent.policy.scope.all')
      : t('deviceAgent.policy.nav.stores', { count: scope?.storeCodes.length ?? 0 }))
    const join = (parts: (string | null | false)[]) => parts.filter(Boolean).join(' · ')
    switch (category) {
      case 'cashier': {
        const on = document.cashier.enabled
        return {
          enabled: on,
          text: join([
            status(on),
            on && document.cashier.targetVersionCode !== null && t('deviceAgent.policy.nav.target', { version: document.cashier.targetVersionCode }),
            on && document.cashier.pilotStoreCodes.length > 0 && t('deviceAgent.policy.nav.pilot', { count: document.cashier.pilotStoreCodes.length }),
          ]),
        }
      }
      case 'rustdesk': {
        const on = document.rustdesk.enabled
        return {
          enabled: on,
          text: join([
            status(on),
            on && document.rustdesk.pilotStoreCodes.length > 0 && t('deviceAgent.policy.nav.pilot', { count: document.rustdesk.pilotStoreCodes.length }),
          ]),
        }
      }
      case 'agent':
        return { enabled: document.agent.enabled, text: join([status(document.agent.enabled), document.agent.enabled && scopeText(document.agent)]) }
      case 'kiosk':
        return { enabled: document.kiosk.enabled, text: join([status(document.kiosk.enabled), document.kiosk.enabled && scopeText(document.kiosk)]) }
      case 'system':
        return {
          enabled: null,
          text: t('deviceAgent.policy.nav.system', {
            screen: [document.screen.keyguardDisabled, document.screen.stayOnWhilePluggedIn].filter(Boolean).length,
            restrictions: document.restrictions.length,
          }),
        }
      case 'findDevice': {
        const on = document.findDevice?.enabled === true
        return {
          enabled: on,
          text: join([
            status(on),
            on && scopeText(document.findDevice),
            on && t(document.findDevice?.photo?.enabled ? 'deviceAgent.policy.nav.photoOn' : 'deviceAgent.policy.nav.photoOff'),
          ]),
        }
      }
      case 'battery': {
        const minutes = document.battery?.sampleIntervalMinutes ?? 0
        return {
          enabled: null,
          text: join([
            minutes > 0 ? t('deviceAgent.policy.nav.sample', { minutes }) : t('deviceAgent.policy.nav.sampleOnSync'),
            t(document.battery?.notify?.enabled ? 'deviceAgent.policy.nav.notifyOn' : 'deviceAgent.policy.nav.notifyOff'),
          ]),
        }
      }
    }
  }
  const overviewDocument = builtWatched ?? builtBase ?? current.document
  const activeOverview = describeCategory(overviewDocument, activeCategory)

  const renderCategory = (category: DeviceAgentPolicyCategory) => {
    switch (category) {
      case 'cashier':
        return <CashierPolicyForm />
      case 'rustdesk':
        return <RustdeskPolicyForm />
      case 'agent':
        return <AgentPolicyForm />
      case 'kiosk':
        return <KioskPolicyForm advancedOpen={kioskAdvancedOpen} onAdvancedOpenChange={setKioskAdvancedOpen} />
      case 'system':
        return <SystemPolicyForm />
      case 'findDevice':
        return <FindDevicePolicyForm />
      case 'battery':
        // 电池：采样间隔（下发给管家）、电池提醒开关与判定阈值（只给主后台用）。
        return <BatteryPolicyCard thresholdsOpen={batteryThresholdsOpen} onThresholdsOpenChange={setBatteryThresholdsOpen} />
    }
  }

  const scopeExpansionAlert = (
    expansion: { allStores: boolean; addedStoreCodes: string[] },
    keys: { title: string; allStores: string; stores: string; effect: string },
  ) => (
    <Alert
      type="warning"
      showIcon
      message={t(keys.title)}
      description={(
        <Space direction="vertical" size={8} style={{ width: '100%' }}>
          {expansion.allStores ? <span>{t(keys.allStores)}</span> : (
            <>
              <span>{t(keys.stores)}</span>
              {/* 门店最多 200 家：列表限高滚动，不把确认按钮挤出屏幕。 */}
              <div style={{ maxHeight: 160, overflowY: 'auto' }}>
                <Space size={[4, 4]} wrap>
                  {expansion.addedStoreCodes.map((code) => <Tag key={code} style={{ marginInlineEnd: 0 }}>{formatStore(code)}</Tag>)}
                </Space>
              </div>
            </>
          )}
          <Typography.Text strong>{t(keys.effect)}</Typography.Text>
        </Space>
      )}
    />
  )

  // 确认框里的一台平板：序列号（没有就型号）+ 门店；平板可能很多，列表限高滚动。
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

  const conflictChangedCategories = conflict
    ? getDeviceAgentPolicyChangedCategories(diffDeviceAgentPolicyDocuments(
      buildDeviceAgentPolicyDocument(conflict.previous.document),
      buildDeviceAgentPolicyDocument(current.document),
    ))
    : []
  const savedByLine = (target: DeviceAgentPolicy) => ({
    version: target.policyVersion,
    by: target.updatedBy || '--',
    at: target.updatedAtUtc ? formatDeviceAgentDateTime(target.updatedAtUtc) : '--',
  })

  return (
    <div ref={setRootElement} className="da-policy">
      {neverSaved ? (
        <Alert
          type="info"
          showIcon
          message={t('deviceAgent.policy.neverSavedTitle')}
          description={t('deviceAgent.policy.neverSavedContent')}
        />
      ) : null}
      {current.problems.length > 0 ? (
        <Alert
          type="warning"
          showIcon
          message={t('deviceAgent.policy.problemsTitle')}
          description={(
            <ul style={{ margin: 0, paddingInlineStart: 18 }}>
              {current.problems.map((problem) => <li key={problem}>{problem}</li>)}
            </ul>
          )}
        />
      ) : null}
      {canManage ? null : <Alert type="info" showIcon message={t('deviceAgent.policy.readOnly')} />}

      {/* 吸顶保存栏：版本号、谁何时保存、未保存几处、保存 / 放弃，任何时候都在眼前。 */}
      <div ref={setBarElement} className={`da-policy-bar${stale ? ' is-stale' : ''}`} style={{ top: stickyTop }}>
        <div className="da-policy-bar-left">
          {stale && latest ? (
            <span className="da-policy-bar-stale">
              <WarningFilled /> {t('deviceAgent.policy.bar.stale', { ...savedByLine(latest), base: current.policyVersion })}
            </span>
          ) : (
            <span className="da-policy-bar-version">
              <Typography.Text strong>
                {neverSaved ? t('deviceAgent.policy.neverSavedTitle') : t('deviceAgent.policy.bar.version', { version: current.policyVersion })}
              </Typography.Text>
              {!neverSaved && current.updatedAtUtc ? (
                <Typography.Text type="secondary">
                  {t('deviceAgent.policy.updatedLine', {
                    by: current.updatedBy || '--',
                    at: formatDeviceAgentDateTime(current.updatedAtUtc),
                  })}
                </Typography.Text>
              ) : null}
            </span>
          )}
          {dirty && !stale ? (
            <Tag color="orange" icon={<EditOutlined />}>
              {dirtyCount > 0
                ? t('deviceAgent.policy.bar.dirty', { count: dirtyCount, categories: categoryNames(dirtyCategories) })
                : t('deviceAgent.policy.bar.dirtyOrderOnly')}
            </Tag>
          ) : null}
          {liveIssues.length > 0 ? (
            <span className="da-policy-bar-error">
              <CloseCircleFilled /> {t('deviceAgent.policy.bar.issues', { count: liveIssues.length, categories: categoryNames(issueCategories) })}
            </span>
          ) : null}
        </div>
        {canManage ? (
          <Space size={8} wrap className="da-policy-bar-actions">
            {stale && latest ? (
              <Button icon={<ReloadOutlined />} disabled={saving} onClick={() => setLoadLatestOpen(true)}>
                {t('deviceAgent.policy.bar.loadLatest', { version: latest.policyVersion })}
              </Button>
            ) : null}
            {dirty && dirtyCount > 0 && !stale ? (
              <Button type="link" onClick={() => setChangesOpen(true)}>{t('deviceAgent.policy.bar.viewChanges')}</Button>
            ) : null}
            {/* 放弃修改：退回底稿；别人已经存了新版本时直接换成新版。 */}
            <Button disabled={!dirty || saving} onClick={() => adopt(latest ?? current)}>
              {t('deviceAgent.policy.discard')}
            </Button>
            {/* 还没保存过策略时，默认内容也允许直接保存成第一版 */}
            <Button type="primary" icon={<SaveOutlined />} disabled={!dirty && !neverSaved} loading={saving} onClick={requestSave}>
              {t('deviceAgent.policy.bar.save')}
            </Button>
          </Space>
        ) : null}
      </div>

      <div ref={layoutRef} className="da-policy-layout">
        {/* 左侧分类导航，同时是策略总览；改过的分类亮蓝点，校验没过的标红色数字。 */}
        <nav className="da-policy-nav" style={{ top: navTop, maxHeight: `calc(100vh - ${navTop + 16}px)` }} aria-label={t('deviceAgent.views.policy')}>
          {DEVICE_AGENT_POLICY_CATEGORY_GROUPS.map((group) => (
            <div key={group.key}>
              <div className="da-policy-nav-group-title">{t(`deviceAgent.policy.categoryGroups.${group.key}`)}</div>
              {group.categories.map((category) => {
                const overview = describeCategory(overviewDocument, category)
                const issueCount = issueCounts.get(category) ?? 0
                return (
                  <button
                    key={category}
                    type="button"
                    className={`da-policy-nav-item${category === activeCategory ? ' is-active' : ''}`}
                    aria-current={category === activeCategory ? 'page' : undefined}
                    onClick={() => selectCategory(category)}
                  >
                    <span className="da-policy-nav-icon">{CATEGORY_ICONS[category]}</span>
                    <span className="da-policy-nav-text">
                      <span className="da-policy-nav-title">{t(`deviceAgent.policy.categories.${category}`)}</span>
                      <span className="da-policy-nav-meta" title={overview.text}>
                        {overview.enabled === null ? null : <span className={`da-policy-status-dot${overview.enabled ? ' is-on' : ''}`} />}
                        {overview.text}
                      </span>
                    </span>
                    <span className="da-policy-nav-flag">
                      {issueCount > 0 ? <Badge count={issueCount} size="small" /> : dirtyCategories.includes(category) ? (
                        <span className="da-policy-dirty-dot" title={t('deviceAgent.policy.nav.legendDirty')} />
                      ) : null}
                    </span>
                  </button>
                )
              })}
            </div>
          ))}
          <div className="da-policy-nav-legend">
            <span><span className="da-policy-dirty-dot" />{t('deviceAgent.policy.nav.legendDirty')}</span>
            <span><Badge count={1} size="small" style={{ marginInlineEnd: 6 }} />{t('deviceAgent.policy.nav.legendIssues')}</span>
          </div>
        </nav>

        <Card
          className="da-policy-card"
          title={(
            <Space size={10}>
              <span className="da-policy-card-icon">{CATEGORY_ICONS[activeCategory]}</span>
              <span>{t(`deviceAgent.policy.categories.${activeCategory}`)}</span>
              {activeOverview.enabled === null ? null : (
                <Tag color={activeOverview.enabled ? 'green' : 'default'} bordered={false}>
                  {t(activeOverview.enabled ? 'deviceAgent.policy.nav.on' : 'deviceAgent.policy.nav.off')}
                </Tag>
              )}
            </Space>
          )}
        >
          <PolicyFormContext.Provider value={formContext}>
            {/* 整份策略仍是一个表单：没显示的分类只是隐藏，字段照样挂在表单上，切分类不丢修改，保存时整份一起校验。 */}
            <Form<DeviceAgentPolicyDocument> form={form} layout="vertical" disabled={!canManage || saving}>
              {DEVICE_AGENT_POLICY_CATEGORIES.map((category) => (
                <div key={category} hidden={category !== activeCategory}>
                  {renderCategory(category)}
                </div>
              ))}
            </Form>
          </PolicyFormContext.Provider>
        </Card>
      </div>

      {/* 保存确认：先列改动摘要和「第 N 版 → 第 N+1 版」，再列范围变大提醒与远程拍照合规确认。 */}
      <Modal
        open={Boolean(pendingDocument)}
        width={720}
        title={t('deviceAgent.policy.confirmTitle')}
        okText={neverSaved ? t('deviceAgent.policy.confirmOkFirst') : t('deviceAgent.policy.confirmOk', { version: current.policyVersion + 1 })}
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
          <span>
            {neverSaved
              ? t('deviceAgent.policy.confirmFirstVersion')
              : t('deviceAgent.policy.confirmVersion', { from: current.policyVersion, to: current.policyVersion + 1 })}
            {t('deviceAgent.policy.confirmContent')}
          </span>
          {stale && latest ? (
            <Alert type="warning" showIcon message={t('deviceAgent.policy.confirmStale', savedByLine(latest))} />
          ) : null}
          {pendingChanges.length > 0 ? <PolicyChangeTable changes={pendingChanges} formatStore={formatStore} /> : null}
          {kioskScopeExpansion ? scopeExpansionAlert(kioskScopeExpansion, {
            title: 'deviceAgent.policy.confirmKioskScopeTitle',
            allStores: 'deviceAgent.policy.confirmKioskAllStores',
            stores: 'deviceAgent.policy.confirmKioskStores',
            effect: 'deviceAgent.policy.confirmKioskEffect',
          }) : null}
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
          {findDeviceScopeExpansion ? scopeExpansionAlert(findDeviceScopeExpansion, {
            title: 'deviceAgent.policy.confirmFindDeviceTitle',
            allStores: 'deviceAgent.policy.confirmFindDeviceAllStores',
            stores: 'deviceAgent.policy.confirmFindDeviceStores',
            effect: 'deviceAgent.policy.confirmFindDeviceEffect',
          }) : null}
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
                          setPhotoCompliance((previous) => {
                            const next = new Set(previous)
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

      {/* 查看改动：点分类名跳过去改。 */}
      <Modal
        open={changesOpen}
        width={720}
        title={t('deviceAgent.policy.changes.viewTitle', { count: dirtyCount })}
        onCancel={() => setChangesOpen(false)}
        footer={(
          <Space>
            <CopyPolicyChangesButton changes={changes} formatStore={formatStore} />
            <Button type="primary" onClick={() => setChangesOpen(false)}>{t('deviceAgent.policy.changes.close')}</Button>
          </Space>
        )}
        destroyOnHidden
      >
        <PolicyChangeTable
          changes={changes}
          formatStore={formatStore}
          onGoTo={(change) => {
            setChangesOpen(false)
            goToField(change.field)
          }}
        />
      </Modal>

      {/* 载入别人保存的新版本：会丢掉没保存的修改，先列出来、可以复制。 */}
      <Modal
        open={loadLatestOpen && latest !== null}
        width={720}
        title={t('deviceAgent.policy.loadLatest.title', { version: latest?.policyVersion ?? '' })}
        onCancel={() => setLoadLatestOpen(false)}
        footer={(
          <Space>
            <CopyPolicyChangesButton changes={changes} formatStore={formatStore} />
            <Button onClick={() => setLoadLatestOpen(false)}>{t('deviceAgent.policy.loadLatest.cancel')}</Button>
            <Button
              danger
              type="primary"
              onClick={() => {
                setLoadLatestOpen(false)
                if (latest) {
                  adopt(latest)
                }
              }}
            >
              {t('deviceAgent.policy.bar.loadLatest', { version: latest?.policyVersion ?? '' })}
            </Button>
          </Space>
        )}
        destroyOnHidden
      >
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <span>{t('deviceAgent.policy.loadLatest.content', { count: dirtyCount })}</span>
          <PolicyChangeTable changes={changes} formatStore={formatStore} />
        </Space>
      </Modal>

      {/* 保存时版本冲突：不自动重放，已载入新版，把没存上的改动列出来方便重做。 */}
      <Modal
        open={conflict !== null}
        width={720}
        title={(
          <Space size={8}>
            <WarningFilled style={{ color: '#faad14' }} />
            {t('deviceAgent.policy.conflictModal.title', { version: current.policyVersion })}
          </Space>
        )}
        onCancel={() => setConflict(null)}
        footer={(
          <Space>
            <CopyPolicyChangesButton changes={conflict?.lost ?? []} formatStore={formatStore} />
            <Button type="primary" onClick={() => setConflict(null)}>{t('deviceAgent.policy.conflictModal.ok')}</Button>
          </Space>
        )}
        destroyOnHidden
      >
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <span>
            {conflictChangedCategories.length > 0
              ? t('deviceAgent.policy.conflictModal.savedBy', { ...savedByLine(current), categories: categoryNames(conflictChangedCategories) })
              : t('deviceAgent.policy.conflictModal.savedByNoChanges', savedByLine(current))}
          </span>
          {conflict && conflict.lost.length > 0 ? (
            <>
              <span>{t('deviceAgent.policy.conflictModal.lostIntro', { count: conflict.lost.length, version: current.policyVersion })}</span>
              <PolicyChangeTable changes={conflict.lost} formatStore={formatStore} />
            </>
          ) : null}
        </Space>
      </Modal>
    </div>
  )
}
