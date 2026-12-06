import {
  EllipsisOutlined,
  InfoCircleOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
} from '@ant-design/icons'
import { Alert, Button, Dropdown, Input, Modal, Segmented, Select, Spin, Tooltip, message } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router-dom'

import ActiveFilterBar from '../../../components/listToolbar/ActiveFilterBar'
import type { ActiveFilterItem } from '../../../components/listToolbar/ActiveFilterBar'
import SelectionActionBar from '../../../components/listToolbar/SelectionActionBar'
import { MeasuredTable } from '../../../components/MeasuredTable'
import PageContainer from '../../../components/PageContainer'
import { registerPageMessages } from '../../../i18n/registerPageMessages'
import {
  DEVICE_REGISTRATION_PATH,
  activateDevice,
  disableDevice,
  getDeviceRegistrations,
  getStoreOptions,
  isDeviceRuntimeOnline,
  lockDevice,
  readDeviceRegistrationKeyword,
} from '../../../services/deviceRegistrationService'
import { useAuthStore } from '../../../store/auth'
import { getPosApiEntryStores } from '../../../services/posApiEntryService'
import type { DeviceRegistrationItem, StoreOption } from '../../../types/deviceRegistration'
import type { PosApiEntryStoreItem } from '../../../types/posApiEntry'
import { P } from '../../../types/permissions'
import { createLatestRequestGuard, runLatestGuardedRequest } from '../../../utils/latestRequestGuard'
import StoreSidebarLayout from '../ScheduleAttendance/StoreSidebarLayout'
import { useStoreSidebar } from '../ScheduleAttendance/useStoreSidebar'

import AppUsagePanel from './AppUsagePanel'
import DeviceActivationCodePanel from './DeviceActivationCodePanel'
import EmergencyLoginModal from './EmergencyLoginModal'
import PosApiEntryPanel from './PosApiEntryPanel'
import { formatDeviceSystemLabel, supportsTransactionGate } from './deviceSystemOptions'
import {
  DeviceStatusPill,
  DeviceTypeTag,
  EMPTY_VALUE,
  OnlineDot,
  RelativeTime,
  StoreCell,
  formatDateTime,
  formatStoreLabel,
} from './deviceCells'
import DeviceDetailDrawer from './DeviceDetailDrawer'
import {
  DEVICE_STATUS_ACTIONS,
  DEVICE_STATUS_TABS,
  buildCountedOptions,
  buildVersionFilterOptions,
  compareDateDesc,
  compareDottedVersion,
  countDevicesByStatus,
  countDevicesByStore,
  filterDevicesByStatus,
  filterDevicesExceptStatus,
  formatDateOnly,
  getBatchActionTargets,
  getDeviceStatusActions,
  getUptimeParts,
  isRustDeskVersionOutdated,
  runWithConcurrency,
  shouldWarnLongUptime,
  type CountedOption,
  type DeviceOnlineFilter,
  type DeviceStatusAction,
  type DeviceStatusTab,
  VERSION_FILTER_NONE,
  VERSION_FILTER_OUTDATED,
} from './deviceManagementLogic'
import { DeviceRouteCell, MODE_LABEL_KEY } from './posApiEntryCells'
import {
  POS_API_ENTRY_MODES,
  buildPreferredModeMap,
  getDeviceRouteState,
  lookupPreferredMode,
  matchesRouteFilter,
  type DeviceRouteFilter,
} from './posApiEntryLogic'
import './deviceManagement.css'
import deviceManagementMessagesEn from './deviceManagementMessages.en.json'
import deviceManagementMessagesZh from './deviceManagementMessages.zh.json'

// 页面级文案随页面代码块懒加载，不进首屏 i18n 包（首屏 gzip 预算很紧）。
registerPageMessages({ zh: deviceManagementMessagesZh, en: deviceManagementMessagesEn })

/**
 * 生产全部门店约 280 台设备：一次拉全量，分店、状态页签计数、类型/系统/在线/关键字筛选都在本地完成，
 * 计数才准确——左侧分店列表每家店的台数也靠这份全量算出来（若交给后端按分店筛选，选中一家后其余店的台数就没了）。
 * 旧版固定取 200 条，不选分店时已经在截断。
 */
const REGISTERED_FETCH_SIZE = 1000
const POLL_INTERVAL_MS = 15_000
/** 批量状态操作的并发请求数（后端只有单台接口）。 */
const BATCH_CONCURRENCY = 4
const BATCH_MESSAGE_KEY = 'device-batch-status'
/** 失败提示里最多列出的设备编号数。 */
const BATCH_FAILED_PREVIEW = 5

const STATUS_ACTION_REQUEST: Record<DeviceStatusAction, (id: number) => Promise<unknown>> = {
  activate: activateDevice,
  disable: disableDevice,
  lock: lockDevice,
}

type DeviceRegistrationViewMode = 'registered' | 'appUsage' | 'activationCodes' | 'posApiEntry' | 'posApiUsage'

// 线路用量带图表与大表格，只有切到该视图时才加载，不进设备管理页的首屏代码
const PosApiEntryUsagePanel = lazy(() => import('./PosApiEntryUsagePanel'))

// 文案键写成字面量，页面文案契约测试才能扫描到并校验中英文都存在
const BATCH_ACTION_LABEL_KEY: Record<DeviceStatusAction, string> = {
  activate: 'posAdmin.devices.mgmt.batch.actions.activate',
  disable: 'posAdmin.devices.mgmt.batch.actions.disable',
  lock: 'posAdmin.devices.mgmt.batch.actions.lock',
}
const BATCH_CONFIRM_TITLE_KEY: Record<DeviceStatusAction, string> = {
  activate: 'posAdmin.devices.mgmt.batch.confirmActivateTitle',
  disable: 'posAdmin.devices.mgmt.batch.confirmDisableTitle',
  lock: 'posAdmin.devices.mgmt.batch.confirmLockTitle',
}
// 禁用/锁定的影响说明与单台确认框共用
const BATCH_CONFIRM_CONTENT_KEY: Record<DeviceStatusAction, string> = {
  activate: 'posAdmin.devices.mgmt.batch.confirmActivateContent',
  disable: 'posAdmin.devices.mgmt.confirmDisableContent',
  lock: 'posAdmin.devices.mgmt.confirmLockContent',
}
const BATCH_SUCCESS_KEY: Record<DeviceStatusAction, string> = {
  activate: 'posAdmin.devices.mgmt.batch.activateSucceeded',
  disable: 'posAdmin.devices.mgmt.batch.disableSucceeded',
  lock: 'posAdmin.devices.mgmt.batch.lockSucceeded',
}

/** 版本下拉里的特殊选项（未上报 / 未安装 / 低于最新版）：文字取文案，右侧同样显示台数。 */
function renderSpecialVersionOption(value: string, text: string, count: number) {
  return {
    value,
    title: text,
    label: (
      <span className="dev-mgmt-option">
        <span className="dev-mgmt-option-special">{text}</span>
        <span className="dev-mgmt-option-count">{count}</span>
      </span>
    ),
  }
}

function renderCountedOption(option: CountedOption) {
  return {
    value: option.value,
    // 搜索/回显用纯文本，下拉里右侧显示台数
    title: option.value,
    label: (
      <span className="dev-mgmt-option">
        <span>{option.value}</span>
        <span className="dev-mgmt-option-count">{option.count}</span>
      </span>
    ),
  }
}

export default function DeviceRegistrationPage() {
  const { t } = useTranslation()
  const location = useLocation()
  const navigate = useNavigate()
  const access = useAuthStore((state) => state.access)
  const canManageActivationCodes = access.hasPermission(
    P.DeviceRegistration.ActivationCodesManage,
  )
  const canManageMobileActivationCodes = access.canManageMobileDeviceActivationCodes
  const canManageAnyActivationCodes =
    canManageActivationCodes || canManageMobileActivationCodes
  const canViewLegacyDeviceRegistration =
    access.isAdmin ||
    access.hasPermission(P.DeviceRegistration.View) ||
    access.hasPermission(P.DeviceRegistration.Manage)
  const canManage = access.canManageDeviceRegistration
  const canIssueEmergencyLogin = canManage && access.canManageSystemSettings

  const [viewMode, setViewMode] = useState<DeviceRegistrationViewMode>(() =>
    canViewLegacyDeviceRegistration ? 'registered' : 'activationCodes',
  )
  const [stores, setStores] = useState<StoreOption[]>([])
  const [selectedStoreCode, setSelectedStoreCode] = useState<string>()

  // 服务器返回的全部设备；页面里的 items 是它按左侧所选分店过滤后的结果
  const [allItems, setAllItems] = useState<DeviceRegistrationItem[]>([])
  const [serverTotal, setServerTotal] = useState(0)
  // 远程维护下发的 RustDesk 版本：「远程版本」列低于它时标橙。
  const [rustDeskLatestVersion, setRustDeskLatestVersion] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [statusTab, setStatusTab] = useState<DeviceStatusTab>('all')
  const [keyword, setKeyword] = useState('')
  const [deviceType, setDeviceType] = useState<string>()
  const [deviceSystem, setDeviceSystem] = useState<string>()
  const [onlineFilter, setOnlineFilter] = useState<DeviceOnlineFilter>()
  const [appVersionFilter, setAppVersionFilter] = useState<string>()
  const [rustDeskVersionFilter, setRustDeskVersionFilter] = useState<string>()
  const [routeFilter, setRouteFilter] = useState<DeviceRouteFilter>()
  // 各分店的收银入口首选：只用于「线路」列判断是否回退，加载失败静默降级为不做回退判断
  const [entryStores, setEntryStores] = useState<PosApiEntryStoreItem[]>([])
  const [pagination, setPagination] = useState({ current: 1, pageSize: 50 })

  const [actionDeviceId, setActionDeviceId] = useState<number | null>(null)
  const [drawerDeviceId, setDrawerDeviceId] = useState<number | null>(null)
  const [drawerSnapshot, setDrawerSnapshot] = useState<DeviceRegistrationItem | null>(null)
  const [emergencyOpen, setEmergencyOpen] = useState(false)
  const [selectedIds, setSelectedIds] = useState<number[]>([])
  const [batchAction, setBatchAction] = useState<DeviceStatusAction | null>(null)
  const listRequestGuardRef = useRef(createLatestRequestGuard())
  // 注意：必须声明在下面所有读取 items 的 effect / memo 之前
  const items = useMemo(
    () => (selectedStoreCode ? allItems.filter((item) => item.storeCode === selectedStoreCode) : allItems),
    [allItems, selectedStoreCode],
  )

  async function loadStores() {
    try {
      setStores(await getStoreOptions())
    } catch (error) {
      console.error(t('posAdmin.devices.loadStoresFailed'), error)
      message.error(t('posAdmin.devices.loadStoresFailed'))
    }
  }

  function loadDevices(showLoading = true) {
    return runLatestGuardedRequest(
      listRequestGuardRef.current,
      () =>
        getDeviceRegistrations({
          page: 1,
          pageSize: REGISTERED_FETCH_SIZE,
        }),
      {
        onStart: () => {
          if (showLoading) {
            setLoading(true)
          }
        },
        onSuccess: (result) => {
          setAllItems(result.devices)
          setServerTotal(result.total)
          setRustDeskLatestVersion(result.rustDeskLatestVersion ?? null)
        },
        onError: (error) => {
          console.error(t('posAdmin.devices.loadFailed'), error)
          // 后台轮询失败不弹窗，避免网络抖动时每 15 秒刷一条错误
          if (showLoading) {
            message.error(t('posAdmin.devices.loadFailed'))
          }
        },
        onSettled: () => setLoading(false),
      },
    )
  }

  useEffect(() => {
    if (canViewLegacyDeviceRegistration) {
      void loadStores()
    }
  }, [canViewLegacyDeviceRegistration])

  // 每次回到设备列表视图时取一次（用户可能刚在「收银入口」里改过首选）；不跟随 15 秒轮询
  useEffect(() => {
    if (viewMode !== 'registered' || !canViewLegacyDeviceRegistration) {
      return
    }
    let cancelled = false
    getPosApiEntryStores()
      .then((result) => {
        if (!cancelled) {
          setEntryStores(result)
        }
      })
      .catch((error) => {
        // 静默降级：拿不到首选时只显示实际线路，不判断回退
        console.error('load pos api entry stores failed', error)
        if (!cancelled) {
          setEntryStores([])
        }
      })
    return () => {
      cancelled = true
    }
  }, [viewMode, canViewLegacyDeviceRegistration])

  useEffect(() => {
    if (!canViewLegacyDeviceRegistration && viewMode !== 'activationCodes') {
      setViewMode('activationCodes')
    }
  }, [canViewLegacyDeviceRegistration, viewMode])

  useEffect(() => {
    if (viewMode !== 'registered') {
      return
    }

    void loadDevices()
    const intervalId = window.setInterval(() => {
      void loadDevices(false)
    }, POLL_INTERVAL_MS)

    return () => window.clearInterval(intervalId)
  }, [viewMode])

  useEffect(() => () => listRequestGuardRef.current.invalidate(), [])

  // 任一筛选变化都回到第一页，避免停在超出范围的空页；
  // 同时清空勾选，避免批量操作作用到已被筛掉、当前看不见的设备。
  useEffect(() => {
    setPagination((current) => (current.current === 1 ? current : { ...current, current: 1 }))
    setSelectedIds((current) => (current.length ? [] : current))
  }, [selectedStoreCode, statusTab, keyword, deviceType, deviceSystem, onlineFilter, routeFilter, viewMode])

  // 轮询/操作后重新拉取时，剔除已不在列表里的勾选（设备被删除或换了分店）
  useEffect(() => {
    setSelectedIds((current) => {
      if (!current.length) {
        return current
      }
      const loadedIds = new Set(items.map((item) => item.id))
      const next = current.filter((id) => loadedIds.has(id))
      return next.length === current.length ? current : next
    })
  }, [items])

  const storeNameMap = useMemo(
    () =>
      stores.reduce<Record<string, string>>((accumulator, store) => {
        accumulator[store.storeCode] = store.storeName
        return accumulator
      }, {}),
    [stores]
  )

  const getStoreName = (storeCode?: string | null) =>
    storeCode ? storeNameMap[storeCode] : undefined

  const preferredModeMap = useMemo(() => buildPreferredModeMap(entryStores), [entryStores])
  const getRouteState = (item: DeviceRegistrationItem) =>
    getDeviceRouteState(item, lookupPreferredMode(preferredModeMap, item.storeCode), isDeviceRuntimeOnline(item))

  const baseFiltered = useMemo(() => {
    const filtered = filterDevicesExceptStatus(
      items,
      {
        keyword,
        deviceType,
        deviceSystem,
        online: onlineFilter,
        appVersion: appVersionFilter,
        rustDeskVersion: rustDeskVersionFilter,
        rustDeskLatestVersion,
      },
      (item) => isDeviceRuntimeOnline(item),
      getStoreName,
    )
    // 线路筛选单独叠加，不改动既有的 filterDevicesExceptStatus
    return routeFilter ? filtered.filter((item) => matchesRouteFilter(getRouteState(item), routeFilter)) : filtered
  }, [items, keyword, deviceType, deviceSystem, onlineFilter, appVersionFilter, rustDeskVersionFilter, rustDeskLatestVersion, routeFilter, preferredModeMap, storeNameMap])
  const statusCounts = useMemo(() => countDevicesByStatus(baseFiltered), [baseFiltered])
  const visibleItems = useMemo(() => filterDevicesByStatus(baseFiltered, statusTab), [baseFiltered, statusTab])
  const scopeCounts = useMemo(
    () => ({
      total: items.length,
      online: items.filter((item) => isDeviceRuntimeOnline(item)).length,
      pending: countDevicesByStatus(items).pending,
    }),
    [items]
  )

  // 选项与台数取自当前分店范围的已加载设备（不受其他筛选影响），保证每个选项都能筛出数据
  const deviceTypeOptions = useMemo(
    () => buildCountedOptions(items.map((item) => item.deviceType), deviceType),
    [items, deviceType]
  )
  const deviceSystemOptions = useMemo(
    () => buildCountedOptions(items.map((item) => item.deviceSystem), deviceSystem),
    [items, deviceSystem]
  )
  // 版本下拉与类型 / 系统同口径：取当前分店范围已加载设备里真实出现的版本，按新到旧排序。
  const appVersionOptions = useMemo(
    () => buildVersionFilterOptions(items.map((item) => item.appVersion), appVersionFilter),
    [items, appVersionFilter]
  )
  const rustDeskVersionOptions = useMemo(
    () => buildVersionFilterOptions(items.map((item) => item.rustDeskClientVersion), rustDeskVersionFilter, rustDeskLatestVersion),
    [items, rustDeskVersionFilter, rustDeskLatestVersion]
  )
  const describeVersionFilter = (value: string, noneLabel: string) =>
    value === VERSION_FILTER_NONE
      ? noneLabel
      : value === VERSION_FILTER_OUTDATED
        ? t('posAdmin.devices.mgmt.versionFilter.outdated', { latest: rustDeskLatestVersion ?? '-' })
        : value

  async function executeStatusAction(item: DeviceRegistrationItem, action: DeviceStatusAction) {
    setActionDeviceId(item.id)
    try {
      if (action === 'activate') {
        await activateDevice(item.id)
        message.success(t('message.deviceEnabled', { deviceNo: item.systemDeviceNumber }))
      } else if (action === 'disable') {
        await disableDevice(item.id)
        message.success(t('message.deviceDisabled', { deviceNo: item.systemDeviceNumber }))
      } else {
        await lockDevice(item.id)
        message.success(t('message.deviceLocked', { deviceNo: item.systemDeviceNumber }))
      }

      await loadDevices()
    } catch (error) {
      console.error(t('message.deviceStatusFailed'), error)
      message.error(t('message.deviceStatusFailed'))
    } finally {
      setActionDeviceId(null)
    }
  }

  /** 启用直接执行；禁用、锁定会让门店设备立即不可用，先二次确认。 */
  function runAction(item: DeviceRegistrationItem, action: DeviceStatusAction) {
    if (!canManage) {
      return
    }
    if (action === 'activate') {
      void executeStatusAction(item, action)
      return
    }

    const deviceNo = item.systemDeviceNumber || item.hardwareId
    Modal.confirm({
      title: t(
        action === 'lock' ? 'posAdmin.devices.mgmt.confirmLockTitle' : 'posAdmin.devices.mgmt.confirmDisableTitle',
        { deviceNo },
      ),
      content: t(
        action === 'lock' ? 'posAdmin.devices.mgmt.confirmLockContent' : 'posAdmin.devices.mgmt.confirmDisableContent',
      ),
      okText: t(action === 'lock' ? 'posAdmin.devices.lock' : 'posAdmin.devices.disable'),
      okButtonProps: { danger: true },
      cancelText: t('common.cancel'),
      onOk: () => executeStatusAction(item, action),
    })
  }

  // 勾选只存 id，状态取最新一次拉取的行：轮询期间别处改了状态，批量跳过口径也跟着变
  const selectedDevices = useMemo(() => {
    const selected = new Set(selectedIds)
    return items.filter((item) => selected.has(item.id))
  }, [items, selectedIds])
  const batchTargets = useMemo(
    () =>
      Object.fromEntries(
        DEVICE_STATUS_ACTIONS.map((action) => [action, getBatchActionTargets(selectedDevices, action)]),
      ) as Record<DeviceStatusAction, DeviceRegistrationItem[]>,
    [selectedDevices],
  )

  async function executeBatchAction(action: DeviceStatusAction, targets: DeviceRegistrationItem[]) {
    setBatchAction(action)
    message.loading({
      key: BATCH_MESSAGE_KEY,
      duration: 0,
      content: t('posAdmin.devices.mgmt.batch.progress', { done: 0, total: targets.length }),
    })
    try {
      const failures = await runWithConcurrency(
        targets,
        BATCH_CONCURRENCY,
        (item) => STATUS_ACTION_REQUEST[action](item.id),
        (done, total) =>
          message.loading({
            key: BATCH_MESSAGE_KEY,
            duration: 0,
            content: t('posAdmin.devices.mgmt.batch.progress', { done, total }),
          }),
      )

      if (failures.length === 0) {
        message.success({
          key: BATCH_MESSAGE_KEY,
          content: t(BATCH_SUCCESS_KEY[action], { count: targets.length }),
        })
        setSelectedIds([])
      } else {
        failures.forEach(({ item, error }) => console.error(t('message.deviceStatusFailed'), item.id, error))
        const preview = failures
          .slice(0, BATCH_FAILED_PREVIEW)
          .map(({ item }) => item.systemDeviceNumber || item.hardwareId)
          .join('、')
        message.warning({
          key: BATCH_MESSAGE_KEY,
          duration: 8,
          content: t('posAdmin.devices.mgmt.batch.partialFailed', {
            succeeded: targets.length - failures.length,
            failed: failures.length,
            devices: failures.length > BATCH_FAILED_PREVIEW ? `${preview}…` : preview,
          }),
        })
        // 只保留失败的设备勾选，用户可以直接再点一次重试
        setSelectedIds(failures.map(({ item }) => item.id))
      }

      await loadDevices()
    } finally {
      setBatchAction(null)
    }
  }

  /** 批量操作一律二次确认，并提示会跳过多少台已处于目标状态的设备。 */
  function runBatchAction(action: DeviceStatusAction) {
    const targets = batchTargets[action]
    if (!canManage || batchAction || targets.length === 0) {
      return
    }

    const skipped = selectedDevices.length - targets.length
    Modal.confirm({
      title: t(BATCH_CONFIRM_TITLE_KEY[action], { count: targets.length }),
      content: (
        <>
          <div>{t(BATCH_CONFIRM_CONTENT_KEY[action])}</div>
          {skipped > 0 ? (
            <div className="dev-mgmt-sub" style={{ marginTop: 6 }}>
              {t('posAdmin.devices.mgmt.batch.skipped', { count: skipped })}
            </div>
          ) : null}
        </>
      ),
      okText: t(BATCH_ACTION_LABEL_KEY[action], { count: targets.length }),
      okButtonProps: { danger: action !== 'activate' },
      cancelText: t('common.cancel'),
      onOk: () => executeBatchAction(action, targets),
    })
  }

  function openDrawer(item: DeviceRegistrationItem) {
    setDrawerDeviceId(item.id)
    setDrawerSnapshot(item)
  }

  function closeDrawer() {
    setDrawerDeviceId(null)
    setDrawerSnapshot(null)
  }

  // 抽屉跟随轮询/操作后的最新行，行被筛掉时退回打开时的快照
  const drawerDevice = drawerDeviceId === null
    ? null
    : items.find((item) => item.id === drawerDeviceId) ?? drawerSnapshot

  const statusActionLabel: Record<DeviceStatusAction, string> = {
    activate: t('posAdmin.devices.enable'),
    disable: t('posAdmin.devices.disable'),
    lock: t('posAdmin.devices.lock'),
  }

  const columns = useMemo<ColumnsType<DeviceRegistrationItem>>(() => {
    const baseColumns: ColumnsType<DeviceRegistrationItem> = [
      {
        title: t('posAdmin.devices.mgmt.columns.device'),
        key: 'device',
        width: 220,
        fixed: 'left',
        render: (_value, record) => (
          <div className="dev-mgmt-two">
            <span className="dev-mgmt-strong dev-mgmt-mono">{record.systemDeviceNumber || EMPTY_VALUE}</span>
            <span className="dev-mgmt-sub dev-mgmt-mono dev-mgmt-ellipsis" title={record.hardwareId}>
              {record.hardwareId || EMPTY_VALUE}
            </span>
          </div>
        ),
      },
      {
        title: t('column.store'),
        dataIndex: 'storeCode',
        width: 170,
        render: (value: string | null | undefined, record) => (
          <StoreCell storeCode={value} storeName={getStoreName(value) ?? record.storeName} />
        ),
      },
      {
        title: t('posAdmin.devices.mgmt.columns.typeSystem'),
        key: 'typeSystem',
        width: 170,
        render: (_value, record) => (
          <div className="dev-mgmt-two">
            <span className="dev-mgmt-inline">
              <DeviceTypeTag value={record.deviceType} />
              <span className="dev-mgmt-sub">{formatDeviceSystemLabel(record.deviceSystem, t) || EMPTY_VALUE}</span>
            </span>
            {/* 客户端版本随心跳上报；没上报的设备不占第二行，避免全表出现一排空占位。 */}
            {record.appVersion ? (
              <span className="dev-mgmt-sub dev-mgmt-mono dev-mgmt-ellipsis" title={record.appVersion}>
                {record.appVersion}
              </span>
            ) : null}
            {/* 开机太久的收银机在列表里直接标出来，方便挑出该重启的；正常开机时长不占行。 */}
            {shouldWarnLongUptime(record.status, record.systemUptimeSeconds) ? (
              <span className="dev-mgmt-sub dev-mgmt-warn dev-mgmt-ellipsis">
                {t('posAdmin.devices.mgmt.uptime.listLong', {
                  count: getUptimeParts(record.systemUptimeSeconds)?.count ?? 0,
                })}
              </span>
            ) : null}
          </div>
        ),
      },
      {
        // RustDesk 客户端版本：没装 RustDesk / 没有远程维护记录的显示「未安装」，低于下发版本标橙。
        title: (
          <Tooltip title={t('posAdmin.devices.mgmt.rustDeskVersionHint', { latest: rustDeskLatestVersion ?? '-' })}>
            <span>{t('posAdmin.devices.mgmt.columns.rustDeskVersion')}</span>
          </Tooltip>
        ),
        dataIndex: 'rustDeskClientVersion',
        width: 110,
        sorter: (left, right) => {
          if (!left.rustDeskClientVersion || !right.rustDeskClientVersion) {
            return Number(Boolean(left.rustDeskClientVersion)) - Number(Boolean(right.rustDeskClientVersion))
          }
          return compareDottedVersion(left.rustDeskClientVersion, right.rustDeskClientVersion)
            ?? left.rustDeskClientVersion.localeCompare(right.rustDeskClientVersion)
        },
        render: (value: string | null | undefined) =>
          value ? (
            <span
              className={`dev-mgmt-mono${isRustDeskVersionOutdated(value, rustDeskLatestVersion) ? ' dev-mgmt-warn' : ''}`}
              title={value}
            >
              {value}
            </span>
          ) : (
            <span className="dev-mgmt-faint">{t('posAdmin.devices.mgmt.rustDeskNotInstalled')}</span>
          ),
      },
      {
        title: t('posAdmin.devices.mgmt.columns.runtime'),
        key: 'runtime',
        width: 180,
        render: (_value, record) => {
          const online = isDeviceRuntimeOnline(record)
          return (
            <div className="dev-mgmt-two">
              <span className="dev-mgmt-inline">
                <OnlineDot online={online} t={t} />
                <span className="dev-mgmt-sub">
                  <RelativeTime value={record.lastHeartbeatAt} t={t} empty={t('posAdmin.devices.mgmt.heartbeatNever')} />
                </span>
              </span>
              {online && record.currentCashierName ? (
                <Tooltip title={formatDateTime(record.cashierLoginAt)}>
                  <span className="dev-mgmt-sub dev-mgmt-ellipsis">
                    {t('posAdmin.devices.mgmt.cashier', { name: record.currentCashierName })}
                  </span>
                </Tooltip>
              ) : null}
            </div>
          )
        },
      },
      {
        // 线路：设备最近一次请求实际走的入口；与所属分店首选不同 → 回退中；WPF 版本过低 → 不认设置
        title: (
          <Tooltip title={t('posAdmin.devices.apiEntry.route.columnHint')}>
            <span>{t('posAdmin.devices.apiEntry.route.column')}</span>
          </Tooltip>
        ),
        key: 'route',
        width: 200,
        render: (_value, record) => <DeviceRouteCell state={getRouteState(record)} t={t} />,
      },
      {
        title: t('column.status'),
        dataIndex: 'status',
        width: 100,
        render: (_value: number, record) => (
          <DeviceStatusPill status={record.status} description={record.statusDescription} t={t} />
        ),
      },
      {
        title: t('posAdmin.devices.mgmt.columns.transactions'),
        dataIndex: 'allowTransactions',
        width: 80,
        render: (value: boolean, record) =>
          supportsTransactionGate(record.deviceSystem, record.deviceType) ? (
            <span className={value ? 'dev-mgmt-txn-on' : 'dev-mgmt-txn-off'}>
              {t(value ? 'posAdmin.devices.transactionsAllowed' : 'posAdmin.devices.transactionsBlocked')}
            </span>
          ) : (
            <Tooltip title={t('posAdmin.devices.mgmt.transactionsNotApplicableHint')}>
              <span className="dev-mgmt-faint">{EMPTY_VALUE}</span>
            </Tooltip>
          ),
      },
      {
        title: t('column.remarks'),
        dataIndex: 'remark',
        width: 160,
        render: (value: string | null | undefined) =>
          value ? (
            <span className="dev-mgmt-ellipsis" title={value}>{value}</span>
          ) : (
            <span className="dev-mgmt-faint">{EMPTY_VALUE}</span>
          ),
      },
      {
        title: t('posAdmin.devices.mgmt.columns.registeredAt'),
        dataIndex: 'createdAt',
        width: 120,
        sorter: (left, right) => compareDateDesc(right.createdAt, left.createdAt),
        render: (value: string | undefined) => (
          <Tooltip title={formatDateTime(value)}>
            <span className="dev-mgmt-mono">{formatDateOnly(value) ?? EMPTY_VALUE}</span>
          </Tooltip>
        ),
      },
    ]

    if (!canManage) {
      return baseColumns
    }

    return [
      ...baseColumns,
      {
        title: t('column.action'),
        key: 'actions',
        width: 150,
        fixed: 'right',
        align: 'right',
        render: (_value, record) => {
          const { primary, secondary } = getDeviceStatusActions(record.status)
          return (
            // 操作区点击不能冒泡到行点击（行点击会打开详情抽屉）
            <span className="dev-mgmt-actions" onClick={(event) => event.stopPropagation()}>
              <Button
                type="link"
                size="small"
                loading={actionDeviceId === record.id}
                onClick={() => runAction(record, primary)}
              >
                {statusActionLabel[primary]}
              </Button>
              <Button type="link" size="small" onClick={() => openDrawer(record)}>
                {t('common.edit')}
              </Button>
              <Dropdown
                trigger={['click']}
                menu={{
                  items: secondary.map((action) => ({
                    key: action,
                    label: statusActionLabel[action],
                    danger: action === 'lock',
                  })),
                  onClick: ({ key }) => runAction(record, key as DeviceStatusAction),
                }}
              >
                <Button type="text" size="small" icon={<EllipsisOutlined />} aria-label={t('common.more')} />
              </Dropdown>
            </span>
          )
        },
      },
    ]
  }, [canManage, actionDeviceId, rustDeskLatestVersion, storeNameMap, preferredModeMap, t])

  // 左侧分店列表：每家店右侧显示台数（取自全量设备，不受当前所选分店影响），「全部分店」显示总台数
  const sidebarStoreOptions = useMemo(
    () => stores.map((store) => ({ label: store.storeName || store.storeCode, value: store.storeCode })),
    [stores],
  )
  const storeBadges = useMemo(() => {
    const counts = countDevicesByStore(allItems)
    const badges: Record<string, number> = { '*': allItems.length }
    for (const store of stores) badges[store.storeCode] = counts[store.storeCode] ?? 0
    return badges
  }, [allItems, stores])
  const storeSidebar = useStoreSidebar({
    options: sidebarStoreOptions,
    value: selectedStoreCode,
    onSelect: setSelectedStoreCode,
    allowAll: true,
    badges: storeBadges,
  })

  // 所选分店不放进这里：左侧分店列表（或收起后的分店按钮）已经高亮显示，再来一枚芯片是重复信息
  const activeFilterItems: ActiveFilterItem[] = [
    ...(keyword.trim()
      ? [{
          key: 'keyword',
          label: t('common.search'),
          value: keyword.trim(),
          source: 'toolbar' as const,
          onRemove: () => setKeyword(''),
        }]
      : []),
    ...(deviceType
      ? [{
          key: 'deviceType',
          label: t('posAdmin.devices.deviceType'),
          value: deviceType,
          source: 'toolbar' as const,
          onRemove: () => setDeviceType(undefined),
        }]
      : []),
    ...(deviceSystem
      ? [{
          key: 'deviceSystem',
          label: t('posAdmin.devices.deviceSystem'),
          value: deviceSystem,
          source: 'toolbar' as const,
          onRemove: () => setDeviceSystem(undefined),
        }]
      : []),
    ...(appVersionFilter
      ? [{
          key: 'appVersion',
          label: t('posAdmin.devices.mgmt.versionFilter.appVersion'),
          value: describeVersionFilter(appVersionFilter, t('posAdmin.devices.mgmt.versionFilter.notReported')),
          source: 'toolbar' as const,
          onRemove: () => setAppVersionFilter(undefined),
        }]
      : []),
    ...(rustDeskVersionFilter
      ? [{
          key: 'rustDeskVersion',
          label: t('posAdmin.devices.mgmt.columns.rustDeskVersion'),
          value: describeVersionFilter(rustDeskVersionFilter, t('posAdmin.devices.mgmt.rustDeskNotInstalled')),
          source: 'toolbar' as const,
          onRemove: () => setRustDeskVersionFilter(undefined),
        }]
      : []),
    ...(routeFilter
      ? [{
          key: 'route',
          label: t('posAdmin.devices.apiEntry.route.filterLabel'),
          value: routeFilter === 'fallback'
            ? t('posAdmin.devices.apiEntry.route.filterFallback')
            : t(MODE_LABEL_KEY[routeFilter]),
          source: 'toolbar' as const,
          onRemove: () => setRouteFilter(undefined),
        }]
      : []),
    ...(onlineFilter
      ? [{
          key: 'online',
          label: t('posAdmin.devices.onlineStatus'),
          value: t(onlineFilter === 'online' ? 'posAdmin.devices.online' : 'posAdmin.devices.offline'),
          source: 'toolbar' as const,
          onRemove: () => setOnlineFilter(undefined),
        }]
      : []),
  ]

  // 从「设备管家」点收银端 ID 过来：清掉上次留下的筛选，只按这个 ID 筛。用完把参数从地址里去掉，
  // 否则切走再切回来、或刷新时会把用户后来改的筛选又盖掉。
  useEffect(() => {
    const linkedKeyword = readDeviceRegistrationKeyword(location.pathname, location.search)
    if (!linkedKeyword) {
      return
    }
    if (canViewLegacyDeviceRegistration) {
      clearFilters()
      setKeyword(linkedKeyword)
      setViewMode('registered')
    }
    navigate(DEVICE_REGISTRATION_PATH, { replace: true })
  }, [canViewLegacyDeviceRegistration, location.pathname, location.search, navigate])

  function clearFilters() {
    setSelectedStoreCode(undefined)
    setKeyword('')
    setDeviceType(undefined)
    setDeviceSystem(undefined)
    setOnlineFilter(undefined)
    setAppVersionFilter(undefined)
    setRustDeskVersionFilter(undefined)
    setRouteFilter(undefined)
    setStatusTab('all')
  }

  const viewOptions = [
    ...(canViewLegacyDeviceRegistration
      ? [
          { label: t('posAdmin.devices.viewRegistered'), value: 'registered' as const },
          { label: t('posAdmin.devices.viewAppUsage'), value: 'appUsage' as const },
        ]
      : []),
    ...(canManageAnyActivationCodes
      ? [{ label: t('posAdmin.devices.activation.view'), value: 'activationCodes' as const }]
      : []),
    ...(canViewLegacyDeviceRegistration
      ? [
          { label: t('posAdmin.devices.viewPosApiEntry'), value: 'posApiEntry' as const },
          { label: t('posAdmin.devices.viewPosApiUsage'), value: 'posApiUsage' as const },
        ]
      : []),
  ]

  return (
    <PageContainer
      compact
      title={t('posAdmin.devices.title')}
      subtitle={
        viewMode === 'registered' && items.length
          ? t('posAdmin.devices.mgmt.subtitle', { total: scopeCounts.total, online: scopeCounts.online })
          : undefined
      }
      extra={
        viewOptions.length > 1 ? (
          <Segmented<DeviceRegistrationViewMode>
            value={viewMode}
            onChange={(nextViewMode) => setViewMode(nextViewMode)}
            options={viewOptions}
          />
        ) : null
      }
    >
      {viewMode === 'activationCodes' ? (
        <div className="dev-mgmt-card">
          <DeviceActivationCodePanel
            canManage={canManageActivationCodes}
            canManageMobile={canManageMobileActivationCodes}
          />
        </div>
      ) : viewMode === 'posApiEntry' ? (
        <PosApiEntryPanel canManage={canManage} />
      ) : viewMode === 'posApiUsage' ? (
        <Suspense
          fallback={
            <div className="dev-mgmt-card" style={{ textAlign: 'center', padding: 48 }}>
              <Spin />
            </div>
          }
        >
          <PosApiEntryUsagePanel stores={stores} />
        </Suspense>
      ) : viewMode === 'appUsage' ? (
        <AppUsagePanel
          stores={stores}
          storeNameMap={storeNameMap}
          selectedStoreCode={selectedStoreCode}
          onStoreChange={setSelectedStoreCode}
        />
      ) : (
        <StoreSidebarLayout docked={storeSidebar.docked} sidebar={storeSidebar.sidebar}>
        <div className="dev-mgmt-card">
          <div className="dev-mgmt-toolbar">
            <Input
              allowClear
              prefix={<SearchOutlined className="dev-mgmt-faint" />}
              placeholder={t('posAdmin.devices.mgmt.searchPlaceholder')}
              style={{ width: 280 }}
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
            />
            {storeSidebar.switcher}
            <Select
              allowClear
              placeholder={t('posAdmin.devices.filterByDeviceType')}
              style={{ width: 150 }}
              value={deviceType}
              onChange={(value) => setDeviceType(value)}
              options={deviceTypeOptions.map(renderCountedOption)}
            />
            <Select
              allowClear
              placeholder={t('posAdmin.devices.filterByDeviceSystem')}
              style={{ width: 140 }}
              value={deviceSystem}
              onChange={(value) => setDeviceSystem(value)}
              options={deviceSystemOptions.map(renderCountedOption)}
            />
            <Select
              allowClear
              showSearch
              optionFilterProp="title"
              placeholder={t('posAdmin.devices.mgmt.versionFilter.appVersionPlaceholder')}
              style={{ width: 150 }}
              // 下拉面板放宽：「低于最新版 x.y.z」这类长选项右侧的台数不被截掉
              popupMatchSelectWidth={220}
              value={appVersionFilter}
              onChange={(value) => setAppVersionFilter(value)}
              options={[
                ...appVersionOptions.versions.map(renderCountedOption),
                ...(appVersionOptions.noneCount
                  ? [renderSpecialVersionOption(VERSION_FILTER_NONE, t('posAdmin.devices.mgmt.versionFilter.notReported'), appVersionOptions.noneCount)]
                  : []),
              ]}
            />
            <Select
              allowClear
              showSearch
              optionFilterProp="title"
              placeholder={t('posAdmin.devices.mgmt.versionFilter.rustDeskPlaceholder')}
              style={{ width: 150 }}
              // 下拉面板放宽：「低于最新版 x.y.z」这类长选项右侧的台数不被截掉
              popupMatchSelectWidth={220}
              value={rustDeskVersionFilter}
              onChange={(value) => setRustDeskVersionFilter(value)}
              options={[
                // 「低于最新版」放最前：找出需要升级 RustDesk 的设备是最常见的用法
                ...(rustDeskVersionOptions.outdatedCount
                  ? [renderSpecialVersionOption(
                      VERSION_FILTER_OUTDATED,
                      t('posAdmin.devices.mgmt.versionFilter.outdated', { latest: rustDeskLatestVersion ?? '-' }),
                      rustDeskVersionOptions.outdatedCount,
                    )]
                  : []),
                ...rustDeskVersionOptions.versions.map(renderCountedOption),
                ...(rustDeskVersionOptions.noneCount
                  ? [renderSpecialVersionOption(VERSION_FILTER_NONE, t('posAdmin.devices.mgmt.rustDeskNotInstalled'), rustDeskVersionOptions.noneCount)]
                  : []),
              ]}
            />
            <Select<DeviceOnlineFilter>
              allowClear
              placeholder={t('posAdmin.devices.filterByOnline')}
              style={{ width: 130 }}
              value={onlineFilter}
              onChange={(value) => setOnlineFilter(value)}
              options={[
                { label: t('posAdmin.devices.online'), value: 'online' },
                { label: t('posAdmin.devices.offline'), value: 'offline' },
              ]}
            />
            <Select<DeviceRouteFilter>
              allowClear
              placeholder={t('posAdmin.devices.apiEntry.route.filterPlaceholder')}
              style={{ width: 130 }}
              value={routeFilter}
              onChange={(value) => setRouteFilter(value)}
              options={[
                ...POS_API_ENTRY_MODES.map((mode) => ({ label: t(MODE_LABEL_KEY[mode]), value: mode })),
                { label: t('posAdmin.devices.apiEntry.route.filterFallback'), value: 'fallback' as const },
              ]}
            />
            <span className="dev-mgmt-toolbar-spacer" />
            {canIssueEmergencyLogin ? (
              <Tooltip title={!selectedStoreCode ? t('posAdmin.devices.emergencySelectStoreFirst') : undefined}>
                <Button
                  danger
                  icon={<SafetyCertificateOutlined />}
                  disabled={!selectedStoreCode}
                  onClick={() => setEmergencyOpen(true)}
                >
                  {t('posAdmin.devices.emergencyAction')}
                </Button>
              </Tooltip>
            ) : null}
            <Tooltip title={t('common.refresh')}>
              <Button
                icon={<ReloadOutlined spin={loading} />}
                aria-label={t('common.refresh')}
                onClick={() => void loadDevices()}
              />
            </Tooltip>
          </div>

          <div className="dev-mgmt-status-tabs" role="tablist">
            {DEVICE_STATUS_TABS.map((tab) => (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={statusTab === tab}
                className={`dev-mgmt-status-tab ${statusTab === tab ? 'dev-mgmt-status-tab-active' : ''}`}
                onClick={() => setStatusTab(tab)}
              >
                {t(`posAdmin.devices.mgmt.statusTabs.${tab}`)}
                <span
                  className={`dev-mgmt-status-count ${
                    tab === 'pending' && statusCounts.pending > 0 ? 'dev-mgmt-status-count-alert' : ''
                  }`}
                >
                  {statusCounts[tab]}
                </span>
              </button>
            ))}
            <Tooltip title={t('posAdmin.devices.deviceNote')} placement="topRight">
              <InfoCircleOutlined className="dev-mgmt-status-tab-info" aria-label={t('posAdmin.devices.deviceNote')} />
            </Tooltip>
          </div>

          {scopeCounts.pending > 0 && statusTab !== 'pending' ? (
            <div className="dev-mgmt-pending">
              <span className="dev-mgmt-pending-title">
                {t('posAdmin.devices.mgmt.pendingBanner', { count: scopeCounts.pending })}
              </span>
              <span className="dev-mgmt-pending-text">{t('posAdmin.devices.deviceNote')}</span>
              <Button size="small" onClick={() => setStatusTab('pending')}>
                {t('posAdmin.devices.mgmt.pendingBannerAction')}
              </Button>
            </div>
          ) : null}

          {serverTotal > allItems.length || activeFilterItems.length || selectedIds.length ? (
            <div className="dev-mgmt-bars">
              {serverTotal > allItems.length ? (
                <Alert
                  type="warning"
                  showIcon
                  message={t('posAdmin.devices.mgmt.truncated', { loaded: allItems.length, total: serverTotal })}
                />
              ) : null}
              {activeFilterItems.length ? (
                <ActiveFilterBar items={activeFilterItems} onClearAll={clearFilters} />
              ) : null}
              {/* 勾选后才出现；按钮上的台数是实际会被改动的台数（已处于目标状态的跳过） */}
              <SelectionActionBar
                selectedCount={selectedIds.length}
                onClearSelection={() => setSelectedIds([])}
              >
                {DEVICE_STATUS_ACTIONS.map((action) => {
                  const count = batchTargets[action].length
                  return (
                    <Tooltip key={action} title={count === 0 ? t('posAdmin.devices.mgmt.batch.allInStatusHint') : undefined}>
                      <Button
                        size="small"
                        danger={action === 'lock'}
                        disabled={count === 0 || (batchAction !== null && batchAction !== action)}
                        loading={batchAction === action}
                        onClick={() => runBatchAction(action)}
                      >
                        {t(BATCH_ACTION_LABEL_KEY[action], { count })}
                      </Button>
                    </Tooltip>
                  )
                })}
              </SelectionActionBar>
            </div>
          ) : null}

          <MeasuredTable<DeviceRegistrationItem>
            metricId="pos-admin.device-registration.table-2"
            className="dev-mgmt-table"
            rowKey="id"
            size="middle"
            loading={loading}
            columns={columns}
            dataSource={visibleItems}
            rowSelection={canManage ? {
              selectedRowKeys: selectedIds,
              // 跨分页保留勾选（勾选范围是当前筛选结果，筛选变化时已清空）
              preserveSelectedRowKeys: true,
              fixed: true,
              columnWidth: 44,
              getCheckboxProps: () => ({ disabled: batchAction !== null }),
              onChange: (keys) => setSelectedIds(keys.map(Number)),
            } : undefined}
            scroll={{ x: canManage ? 1594 : 1400 }}
            rowClassName={() => 'dev-mgmt-row-clickable'}
            onRow={(record) => ({
              onClick: (event) => {
                // 勾选列点击（含勾选框四周空白）只负责勾选，不打开详情抽屉
                if ((event.target as HTMLElement).closest('.ant-table-selection-column, .ant-checkbox-wrapper')) {
                  return
                }
                openDrawer(record)
              },
            })}
            locale={{
              emptyText: activeFilterItems.length || statusTab !== 'all' || selectedStoreCode ? (
                <div style={{ padding: '24px 0' }}>
                  <div className="dev-mgmt-sub">{t('posAdmin.devices.mgmt.emptyFiltered')}</div>
                  <Button type="link" onClick={clearFilters}>{t('posAdmin.devices.mgmt.clearFilters')}</Button>
                </div>
              ) : undefined,
            }}
            pagination={{
              current: pagination.current,
              pageSize: pagination.pageSize,
              showSizeChanger: true,
              pageSizeOptions: [20, 50, 100, 200],
              showTotal: (total) => t('common.totalCount', { count: total }),
              hideOnSinglePage: visibleItems.length <= 20,
              onChange: (current, pageSize) => setPagination({ current, pageSize }),
            }}
          />
        </div>
        </StoreSidebarLayout>
      )}

      <DeviceDetailDrawer
        device={drawerDevice}
        storeName={getStoreName(drawerDevice?.storeCode)}
        canManage={canManage}
        actionLoading={drawerDevice !== null && actionDeviceId === drawerDevice.id}
        onClose={closeDrawer}
        onSaved={() => {
          closeDrawer()
          void loadDevices()
        }}
        onStatusAction={runAction}
      />

      <EmergencyLoginModal
        open={emergencyOpen}
        storeCode={selectedStoreCode}
        storeLabel={formatStoreLabel(selectedStoreCode, getStoreName(selectedStoreCode))}
        onClose={() => setEmergencyOpen(false)}
      />
    </PageContainer>
  )
}
