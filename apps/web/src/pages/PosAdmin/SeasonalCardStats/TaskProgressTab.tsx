import { BellOutlined, DownOutlined } from '@ant-design/icons'
import { App, Button, Dropdown, Grid, Segmented, Skeleton } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { MeasuredTable } from '../../../components/MeasuredTable'
import {
  closeSeasonalCardTask,
  getSeasonalCardTask,
  getSeasonalCardTaskOptions,
  getSeasonalCardTasks,
  remindSeasonalCardTask,
} from '../../../services/seasonalCardTaskService'
import type {
  SeasonalCardTaskDetail,
  SeasonalCardTaskOptions,
  SeasonalCardTaskStoreRow,
  SeasonalCardTaskSummary,
} from '../../../types/seasonalCardTask'

import { CARD_TYPE_LABEL_KEYS, TASK_ERROR_KEYS } from './labelKeys'
import { EMPTY_VALUE, createAbortableRequestGuard, formatCount, formatMoney, isAbortError } from './logic'
import {
  TASK_STORE_FILTERS,
  canSendHoliday,
  classifyTaskError,
  filterTaskStores,
  formatDay,
  formatDayTime,
  isStaleTaskError,
  isTaskOpen,
  pickTask,
  progressWidths,
  type TaskErrorKind,
  type TaskStoreFilter,
} from './taskLogic'

export interface TaskProgressTabProps {
  /** 没有「发送填报任务」权限的账号只能看进度 */
  canManage: boolean
  /** 正在看的任务；为空时自动选进行中的那个 */
  taskGuid: string | null
  reloadTick: number
  onSelectTask: (taskGuid: string) => void
  onReload: () => void
  onEdit: (task: SeasonalCardTaskDetail) => void
  onViewStore: (storeCode: string, task: SeasonalCardTaskDetail) => void
}

const FILTER_LABEL_KEYS: Record<TaskStoreFilter, string> = {
  all: 'seasonalCardStats.status.all',
  pending: 'seasonalCardStats.tasks.filter.pending',
  completed: 'seasonalCardStats.tasks.filter.completed',
}

const SUPPLIER_COLUMN_WIDTH = 140
/** 供应商列以外各列宽度之和：容器比总宽窄时表格在卡片内横向滚动。 */
const FIXED_COLUMNS_WIDTH = 912
/** 催办全部时的「正在处理」标记；单店催办用分店编码。 */
const REMIND_ALL = '*'

export default function TaskProgressTab({
  canManage,
  taskGuid,
  reloadTick,
  onSelectTask,
  onReload,
  onEdit,
  onViewStore,
}: TaskProgressTabProps) {
  const { t, i18n } = useTranslation()
  const language = i18n.resolvedLanguage
  const { message, modal } = App.useApp()
  // 窄屏不固定左右列，和「数量统计」的表格一致
  const pinColumns = Grid.useBreakpoint().md !== false

  const [tasks, setTasks] = useState<SeasonalCardTaskSummary[] | null>(null)
  const [detail, setDetail] = useState<SeasonalCardTaskDetail | null>(null)
  /** 一个任务都没有时才取：空状态要写清哪个节日可以发 */
  const [options, setOptions] = useState<SeasonalCardTaskOptions | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<TaskErrorKind | null>(null)
  const [filter, setFilter] = useState<TaskStoreFilter>('all')
  const [reminding, setReminding] = useState<string | null>(null)
  const [guard] = useState(createAbortableRequestGuard)

  useEffect(() => {
    const { requestId, signal } = guard.begin()
    const load = async () => {
      const list = await getSeasonalCardTasks(signal)
      const current = pickTask(list, taskGuid)
      const [nextDetail, nextOptions] = await Promise.all([
        current ? getSeasonalCardTask(current.taskGuid, signal) : null,
        current || !canManage ? null : getSeasonalCardTaskOptions(signal),
      ])
      if (!guard.isLatest(requestId)) return
      setTasks(list)
      setDetail(nextDetail)
      setOptions(nextOptions)
    }
    setLoading(true)
    setLoadError(null)
    load()
      .catch((error) => {
        if (isAbortError(error) || !guard.isLatest(requestId)) return
        console.error(error)
        // 失败时不保留上一次的结果，避免把旧进度当成现在的
        setTasks(null)
        setDetail(null)
        setLoadError(classifyTaskError(error))
      })
      .finally(() => {
        if (guard.isLatest(requestId)) setLoading(false)
      })
  }, [taskGuid, reloadTick, canManage, guard])

  useEffect(() => () => guard.abort(), [guard])

  // 切换任务后、新进度回来之前，不能继续显示上一个任务的内容
  const task = loading && taskGuid && detail?.taskGuid !== taskGuid ? null : detail
  const rows = useMemo(() => (task ? filterTaskStores(task.stores, filter) : []), [task, filter])

  const taskTitle = (item: SeasonalCardTaskSummary) => `${item.seasonYear} ${t(CARD_TYPE_LABEL_KEYS[item.cardType])}`
  const statusText = (item: SeasonalCardTaskSummary) => {
    if (item.status === 'Closed') return t('seasonalCardStats.tasks.status.closed')
    return item.isWindowOpen ? t('seasonalCardStats.tasks.status.active') : t('seasonalCardStats.tasks.status.windowClosed')
  }

  const handleActionError = (error: unknown) => {
    console.error(error)
    const kind = classifyTaskError(error)
    message.error(t(TASK_ERROR_KEYS[kind]))
    if (isStaleTaskError(kind)) onReload()
  }

  const remind = async (current: SeasonalCardTaskDetail, storeCode?: string) => {
    if (reminding) return
    setReminding(storeCode ?? REMIND_ALL)
    try {
      const result = await remindSeasonalCardTask(current.taskGuid, storeCode ? [storeCode] : undefined)
      if (result.notifiedUserCount > 0) {
        message.success(
          t('seasonalCardStats.tasks.reminded', { stores: result.pendingStoreCount, people: result.notifiedUserCount }),
        )
      }
      if (result.failedUserCount > 0) {
        message.warning(t('seasonalCardStats.tasks.notifyFailed', { count: result.failedUserCount }))
      }
      if (result.storesWithoutManager.length) {
        message.warning(
          t('seasonalCardStats.tasks.noManager', {
            stores: result.storesWithoutManager.join(t('seasonalCardStats.listSeparator')),
          }),
        )
      }
      // 一分钟内对同一批店重复催，后端不再发，人数全是 0：要说一声，否则像按钮没反应
      if (!result.notifiedUserCount && !result.failedUserCount && !result.storesWithoutManager.length) {
        message.info(t('seasonalCardStats.tasks.remindedJustNow'))
      }
      onReload()
    } catch (error) {
      handleActionError(error)
    } finally {
      setReminding(null)
    }
  }

  // 催办会给一批店长的手机发推送，结束任务不能撤回：两个都先确认。
  const confirmRemindAll = (current: SeasonalCardTaskDetail, count: number) =>
    modal.confirm({
      title: t('seasonalCardStats.tasks.remindConfirm.title', { count }),
      content: t('seasonalCardStats.tasks.remindConfirm.content'),
      okText: t('seasonalCardStats.tasks.remindConfirm.ok'),
      cancelText: t('seasonalCardStats.tasks.form.cancel'),
      onOk: () => remind(current),
    })

  const confirmClose = (current: SeasonalCardTaskDetail) =>
    modal.confirm({
      title: t('seasonalCardStats.tasks.closeConfirm.title', { task: taskTitle(current) }),
      content: t('seasonalCardStats.tasks.closeConfirm.content'),
      okText: t('seasonalCardStats.tasks.close'),
      okButtonProps: { danger: true },
      cancelText: t('seasonalCardStats.tasks.form.cancel'),
      onOk: async () => {
        try {
          await closeSeasonalCardTask(current.taskGuid)
          message.success(t('seasonalCardStats.tasks.closed'))
          onReload()
        } catch (error) {
          handleActionError(error)
        }
      },
    })

  if (loadError) {
    return (
      <div className="seasonal-card-stats-state is-error" role="alert">
        <strong>
          {loadError === 'forbidden' ? t('seasonalCardStats.errors.forbidden') : t('seasonalCardStats.tasks.errors.loadFailed')}
        </strong>
        {loadError === 'forbidden' ? null : <Button onClick={onReload}>{t('seasonalCardStats.errors.retry')}</Button>}
      </div>
    )
  }

  if (!task && (loading || tasks === null || tasks.length > 0)) {
    return (
      <div className="seasonal-card-stats-task-head">
        <Skeleton active paragraph={{ rows: 8 }} aria-busy="true" />
      </div>
    )
  }

  if (!task) {
    const holiday = options?.holidays.find(canSendHoliday) ?? null
    const upcoming = options?.holidays.find((item) => !item.isOpen) ?? null
    return (
      <div className="seasonal-card-stats-state seasonal-card-stats-task-empty" role="status">
        <strong>
          {holiday
            ? t('seasonalCardStats.tasks.empty.holidayTitle', {
                year: holiday.seasonYear,
                holiday: t(CARD_TYPE_LABEL_KEYS[holiday.cardType]),
              })
            : t('seasonalCardStats.tasks.empty.title')}
        </strong>
        {holiday && options ? (
          <span>
            {t('seasonalCardStats.tasks.empty.filled', { total: options.stores.length, filled: holiday.filledStores.length })}
          </span>
        ) : upcoming ? (
          <span>
            {t('seasonalCardStats.tasks.empty.upcoming', {
              year: upcoming.seasonYear,
              holiday: t(CARD_TYPE_LABEL_KEYS[upcoming.cardType]),
              date: formatDay(upcoming.opensOn, language),
            })}
          </span>
        ) : null}
      </div>
    )
  }

  const pendingCount = task.storeCount - task.completedStoreCount
  const canOperate = canManage && isTaskOpen(task)
  const widths = progressWidths(task)
  const filterCounts: Record<TaskStoreFilter, number> = {
    all: task.storeCount,
    pending: pendingCount,
    completed: task.completedStoreCount,
  }

  const dueText = () => {
    if (!isTaskOpen(task)) return null
    if (task.daysLeft > 0) return t('seasonalCardStats.tasks.meta.daysLeft', { count: task.daysLeft })
    if (task.daysLeft === 0) return t('seasonalCardStats.tasks.meta.dueToday')
    return t('seasonalCardStats.tasks.meta.overdue', { count: -task.daysLeft })
  }

  const renderSeen = (row: SeasonalCardTaskStoreRow) => {
    if (row.completedBeforeSent) return <span className="is-muted">{t('seasonalCardStats.tasks.seen.skipped')}</span>
    if (row.firstSeenAt) {
      return <span title={row.firstSeenByName ?? undefined}>{formatDayTime(row.firstSeenAt, language)}</span>
    }
    // 用旧版 App 填完的店没有弹窗记录，不算「还没看到」
    if (row.isCompleted) return EMPTY_VALUE
    return (
      <span className="is-missing">
        {t('seasonalCardStats.tasks.seen.notYet')}
        {row.managerNames.length === 0 ? (
          <span className="seasonal-card-stats-tag">{t('seasonalCardStats.tasks.seen.noManager')}</span>
        ) : row.hasPushDevice ? null : (
          <span className="seasonal-card-stats-tag">{t('seasonalCardStats.tasks.seen.noPush')}</span>
        )}
      </span>
    )
  }

  const columns: ColumnsType<SeasonalCardTaskStoreRow> = [
    {
      key: 'store',
      title: t('seasonalCardStats.columns.store'),
      width: 200,
      fixed: pinColumns ? 'left' : undefined,
      render: (_, row) => (
        <div className="seasonal-card-stats-store">
          <span className="seasonal-card-stats-code">{row.storeCode}</span>
          <span className="seasonal-card-stats-store-name" title={row.storeName || undefined}>
            {row.storeName || EMPTY_VALUE}
          </span>
        </div>
      ),
    },
    {
      key: 'status',
      title: t('seasonalCardStats.columns.status'),
      width: 132,
      render: (_, row) => (
        <span className={`seasonal-card-stats-tag ${row.isCompleted ? 'is-filled' : 'is-unfilled'}`}>
          {row.isCompleted
            ? t('seasonalCardStats.tasks.filter.completed')
            : row.doneSupplierCount > 0
              ? t('seasonalCardStats.tasks.status.partial', { count: row.suppliers.length - row.doneSupplierCount })
              : t('seasonalCardStats.tasks.status.notStarted')}
        </span>
      ),
    },
    ...task.suppliers.map((supplier) => ({
      key: `supplier-${supplier.localSupplierCode}`,
      title: supplier.supplierName || supplier.localSupplierCode,
      className: 'seasonal-card-stats-task-supplier',
      width: SUPPLIER_COLUMN_WIDTH,
      align: 'right' as const,
      render: (_: unknown, row: SeasonalCardTaskStoreRow) => {
        const progress = row.suppliers.find((item) => item.localSupplierCode === supplier.localSupplierCode)
        // 这家供应商没指定给这家店：不是「没填」，不能标红
        if (!progress) return <span className="is-muted">{t('seasonalCardStats.tasks.supplierNotAsked')}</span>
        // 填了 0 张也是填了，照样显示 0
        return progress.isDone ? (
          formatCount(progress.totalQuantity)
        ) : (
          <span className="is-missing">{t('seasonalCardStats.tasks.supplierMissing')}</span>
        )
      },
    })),
    {
      key: 'totalQuantity',
      title: t('seasonalCardStats.columns.totalQuantity'),
      width: 92,
      align: 'right',
      render: (_, row) => (row.doneSupplierCount > 0 ? <b>{formatCount(row.totalQuantity)}</b> : EMPTY_VALUE),
    },
    {
      key: 'totalAmount',
      title: t('seasonalCardStats.columns.totalAmount'),
      width: 108,
      align: 'right',
      render: (_, row) => (row.doneSupplierCount > 0 ? formatMoney(row.totalAmount) : EMPTY_VALUE),
    },
    {
      key: 'seen',
      title: t('seasonalCardStats.tasks.columns.seen'),
      className: 'seasonal-card-stats-col-gap',
      width: 184,
      render: (_, row) => (
        <div className="seasonal-card-stats-two-line">
          {renderSeen(row)}
          {row.lastRemindedAt && !row.isCompleted ? (
            <small>{t('seasonalCardStats.tasks.seen.lastReminded', { time: formatDayTime(row.lastRemindedAt, language) })}</small>
          ) : null}
        </div>
      ),
    },
    {
      key: 'completedAt',
      title: t('seasonalCardStats.tasks.columns.completedAt'),
      width: 124,
      render: (_, row) => {
        if (row.completedBeforeSent) return t('seasonalCardStats.tasks.completedBeforeSent')
        if (!row.completedAt) return EMPTY_VALUE
        return (
          <div className="seasonal-card-stats-two-line">
            <span>{formatDayTime(row.completedAt, language)}</span>
            {row.completedLate ? <small>{t('seasonalCardStats.tasks.completedLate')}</small> : null}
          </div>
        )
      },
    },
    {
      key: 'action',
      title: t('seasonalCardStats.columns.action'),
      width: 72,
      fixed: pinColumns ? 'right' : undefined,
      render: (_, row) => {
        const store = row.storeName || row.storeCode
        const canRemind = canOperate && !row.isCompleted
        return (
          <Button
            type="link"
            size="small"
            className="seasonal-card-stats-view"
            aria-label={
              canRemind
                ? t('seasonalCardStats.tasks.remindLabel', { store })
                : t('seasonalCardStats.actions.viewLabel', { store })
            }
            loading={reminding === row.storeCode}
            disabled={canRemind && reminding !== null}
            onClick={(event) => {
              // 整行可点开单店明细，按钮自己处理，避免触发两次
              event.stopPropagation()
              if (canRemind) void remind(task, row.storeCode)
              else onViewStore(row.storeCode, task)
            }}
          >
            {canRemind ? t('seasonalCardStats.tasks.remind') : t('seasonalCardStats.tasks.view')}
          </Button>
        )
      },
    },
  ]

  return (
    <>
      <div className="seasonal-card-stats-task-head">
        <div className="seasonal-card-stats-task-title">
          <h2>{taskTitle(task)}</h2>
          <span className={`seasonal-card-stats-tag${isTaskOpen(task) ? ' is-holiday' : ''}`}>{statusText(task)}</span>
          {tasks && tasks.length > 1 ? (
            <Dropdown
              trigger={['click']}
              menu={{
                selectable: true,
                selectedKeys: [task.taskGuid],
                items: tasks.map((item) => ({
                  key: item.taskGuid,
                  label: t('seasonalCardStats.tasks.switchItem', {
                    task: taskTitle(item),
                    status: statusText(item),
                    time: formatDayTime(item.sentAt, language),
                  }),
                })),
                onClick: ({ key }) => onSelectTask(key),
              }}
            >
              <Button type="text" size="small">
                {t('seasonalCardStats.tasks.switch')} <DownOutlined />
              </Button>
            </Dropdown>
          ) : null}
        </div>
        {canManage && task.status === 'Active' ? (
          <div className="seasonal-card-stats-task-actions">
            {canOperate ? <Button onClick={() => onEdit(task)}>{t('seasonalCardStats.tasks.edit')}</Button> : null}
            <Button onClick={() => confirmClose(task)}>{t('seasonalCardStats.tasks.close')}</Button>
            {canOperate && pendingCount > 0 ? (
              <Button
                type="primary"
                icon={<BellOutlined />}
                loading={reminding === REMIND_ALL}
                disabled={reminding !== null}
                onClick={() => confirmRemindAll(task, pendingCount)}
              >
                {t('seasonalCardStats.tasks.remindAll', { count: pendingCount })}
              </Button>
            ) : null}
          </div>
        ) : null}
        <div className="seasonal-card-stats-task-meta">
          <span className={task.daysLeft < 0 && isTaskOpen(task) ? 'is-overdue' : undefined}>
            {t('seasonalCardStats.tasks.meta.due')} <b>{formatDay(task.dueDate, language, true)}</b> {dueText()}
          </span>
          <span>
            {t('seasonalCardStats.columns.suppliers')}{' '}
            <b>
              {task.suppliers
                .map((supplier) => {
                  const name = supplier.supplierName || supplier.localSupplierCode
                  return supplier.storeCodes
                    ? t('seasonalCardStats.tasks.meta.supplierStores', { supplier: name, count: supplier.storeCodes.length })
                    : name
                })
                .join(t('seasonalCardStats.listSeparator'))}
            </b>
          </span>
          <span>
            {t('seasonalCardStats.tasks.meta.sent', { name: task.sentByName, time: formatDayTime(task.sentAt, language) })}
          </span>
          {task.closedAt ? (
            <span>
              {t('seasonalCardStats.tasks.meta.closed', {
                name: task.closedByName ?? EMPTY_VALUE,
                time: formatDayTime(task.closedAt, language),
              })}
            </span>
          ) : null}
          {task.message ? (
            <span className="seasonal-card-stats-task-message">
              {t('seasonalCardStats.tasks.form.message')} <b>{task.message}</b>
            </span>
          ) : null}
        </div>
        <div className="seasonal-card-stats-task-progress">
          <div className="seasonal-card-stats-kpi-value">
            <b>{formatCount(task.completedStoreCount)}</b>
            <small>{t('seasonalCardStats.tasks.progress.ofStores', { count: task.storeCount })}</small>
          </div>
          {/* 数字都写在旁边的图例里，进度条只是图形 */}
          <div className="seasonal-card-stats-task-bar" aria-hidden="true">
            <span className="is-completed" style={{ width: `${widths.completed}%` }} />
            <span className="is-partial" style={{ width: `${widths.partial}%` }} />
          </div>
          <ul className="seasonal-card-stats-task-legend">
            <li className="is-completed">{t('seasonalCardStats.tasks.progress.completed', { count: task.completedStoreCount })}</li>
            <li className="is-partial">{t('seasonalCardStats.tasks.progress.partial', { count: task.partialStoreCount })}</li>
            <li className="is-pending">{t('seasonalCardStats.tasks.progress.notStarted', { count: task.notStartedStoreCount })}</li>
          </ul>
        </div>
      </div>

      <div className="seasonal-card-stats-task-filter">
        <Segmented<TaskStoreFilter>
          aria-label={t('seasonalCardStats.tasks.filter.label')}
          value={filter}
          onChange={setFilter}
          options={TASK_STORE_FILTERS.map((key) => ({
            value: key,
            label: (
              <span className={`seasonal-card-stats-segment${key === 'pending' ? ' is-unfilled' : ''}`}>
                {t(FILTER_LABEL_KEYS[key])}
                <span className="seasonal-card-stats-count">{formatCount(filterCounts[key])}</span>
              </span>
            ),
          }))}
        />
        <span className="seasonal-card-stats-muted">{t('seasonalCardStats.tasks.filter.order')}</span>
      </div>

      <MeasuredTable<SeasonalCardTaskStoreRow>
        metricId="pos-admin.seasonal-card-stats.table-2"
        className="seasonal-card-stats-table seasonal-card-stats-task-table"
        rowKey="storeCode"
        size="middle"
        loading={loading}
        columns={columns}
        dataSource={rows}
        pagination={false}
        scroll={{ x: FIXED_COLUMNS_WIDTH + SUPPLIER_COLUMN_WIDTH * task.suppliers.length }}
        locale={{
          emptyText: (
            <div className="seasonal-card-stats-state" role="status">
              <strong>
                {filter === 'pending' ? t('seasonalCardStats.tasks.empty.allDone') : t('seasonalCardStats.empty.filteredTitle')}
              </strong>
            </div>
          ),
        }}
        rowClassName={(row) => (row.isCompleted ? '' : 'is-unfilled')}
        onRow={(row) => ({ onClick: () => onViewStore(row.storeCode, task) })}
      />
    </>
  )
}
