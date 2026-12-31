import { Alert, App, Button, Checkbox, DatePicker, Drawer, Input, Select, Skeleton } from 'antd'
import dayjs from 'dayjs'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { getSeasonalCardTaskOptions, saveSeasonalCardTask } from '../../../services/seasonalCardTaskService'
import type { SeasonalCardTaskDetail, SeasonalCardTaskHolidayOption, SeasonalCardTaskOptions } from '../../../types/seasonalCardTask'

import { createAbortableRequestGuard, isAbortError } from './logic'
import {
  MAX_MESSAGE_LENGTH,
  applyHoliday,
  assignedStores,
  buildSavePayload,
  buildStoreChoices,
  canSendHoliday,
  classifyTaskError,
  createTaskForm,
  editTaskForm,
  findFormGap,
  formatDay,
  includeTaskEntries,
  isStaleTaskError,
  summarizeSelection,
  visibleHolidays,
  type TaskErrorKind,
  type TaskFormGap,
  type TaskFormState,
  type TaskStoreChoice,
} from './taskLogic'
import { CARD_TYPE_LABEL_KEYS, TASK_ERROR_KEYS } from './labelKeys'

/** task 为空 = 发送新任务，否则修改这个任务。 */
export interface TaskFormTarget {
  task: SeasonalCardTaskDetail | null
}

export interface TaskFormDrawerProps {
  /** 为空时抽屉关闭 */
  target: TaskFormTarget | null
  /** 页面被缓存（切到别的标签页）时为 false：抽屉挂在 body 上，必须先收起，已填的内容保留。 */
  active: boolean
  onClose: () => void
  onSaved: (taskGuid: string) => void
  /** 任务已经被别人发送、修改或结束：关掉抽屉并重新加载进度。 */
  onStale: () => void
}

const DATE_FORMAT = 'YYYY-MM-DD'

const GAP_KEYS: Record<TaskFormGap, string> = {
  holiday: 'seasonalCardStats.tasks.form.gapHoliday',
  suppliers: 'seasonalCardStats.tasks.form.gapSuppliers',
  dueDate: 'seasonalCardStats.tasks.form.gapDueDate',
  stores: 'seasonalCardStats.tasks.form.gapStores',
  supplierStores: 'seasonalCardStats.tasks.form.gapSupplierStores',
  idleStores: 'seasonalCardStats.tasks.form.gapIdleStores',
}

export default function TaskFormDrawer({ target, active, onClose, onSaved, onStale }: TaskFormDrawerProps) {
  const { t, i18n } = useTranslation()
  const language = i18n.resolvedLanguage
  const { message } = App.useApp()
  const idPrefix = useId()

  // 关闭动画期间 target 已经是空：标题和内容沿用最后一次打开的，避免闪一下「发送」。
  const [session, setSession] = useState<TaskFormTarget | null>(target)
  const [options, setOptions] = useState<SeasonalCardTaskOptions | null>(null)
  const [form, setForm] = useState<TaskFormState | null>(null)
  const [loadError, setLoadError] = useState<TaskErrorKind | null>(null)
  const [loadTick, setLoadTick] = useState(0)
  const [saving, setSaving] = useState(false)
  /** 分店清单下面还有几家没露出来：很多电脑平时不显示滚动条，要用文字提示 */
  const [hiddenStoreCount, setHiddenStoreCount] = useState(0)
  const storeListRef = useRef<HTMLDivElement>(null)
  const [guard] = useState(createAbortableRequestGuard)
  const task = session?.task ?? null

  // 每次打开都重新取选项：店长账号、推送设备、已填情况随时在变。
  useEffect(() => {
    if (!target) {
      guard.abort()
      return
    }
    setSession(target)
    setOptions(null)
    setForm(null)
    setLoadError(null)
    const { requestId, signal } = guard.begin()
    getSeasonalCardTaskOptions(signal)
      .then((data) => {
        if (!guard.isLatest(requestId)) return
        setOptions(includeTaskEntries(data, target.task))
        setForm(target.task ? editTaskForm(target.task) : createTaskForm(data))
      })
      .catch((error) => {
        if (isAbortError(error) || !guard.isLatest(requestId)) return
        console.error(error)
        setLoadError(classifyTaskError(error))
      })
  }, [target, loadTick, guard])

  useEffect(() => () => guard.abort(), [guard])

  const choices = useMemo(() => (options && form ? buildStoreChoices(options, form, task) : []), [options, form, task])
  const selection = summarizeSelection(choices, form?.storeCodes ?? [], task)
  const selectable = choices.filter((choice) => choice.state !== 'blocked')
  const gap = form ? findFormGap(form) : null
  const holiday = options?.holidays.find((item) => item.cardType === form?.cardType) ?? null

  // 按实际行高算，手机上一行会变成两行高
  const measureStoreList = useCallback(() => {
    const list = storeListRef.current
    if (!list?.childElementCount) return
    const rowHeight = list.scrollHeight / list.childElementCount
    setHiddenStoreCount(Math.round((list.scrollHeight - list.scrollTop - list.clientHeight) / rowHeight))
  }, [])
  useLayoutEffect(measureStoreList, [measureStoreList, choices.length, active])

  const patchForm = (patch: Partial<TaskFormState>) => setForm((current) => (current ? { ...current, ...patch } : current))

  const toggleStore = (storeCode: string, checked: boolean) => {
    const current = form?.storeCodes ?? []
    patchForm({ storeCodes: checked ? [...current, storeCode] : current.filter((code) => code !== storeCode) })
  }

  /** storeCodes 为 null = 所有分店都要填 */
  const assignSupplier = (supplierCode: string, storeCodes: string[] | null) => {
    if (!form) return
    const supplierStores = { ...form.supplierStores }
    if (storeCodes) supplierStores[supplierCode] = storeCodes
    else delete supplierStores[supplierCode]
    patchForm({ supplierStores })
  }

  const submit = async () => {
    if (!form?.cardType || gap || saving) return
    setSaving(true)
    try {
      const { task: saved, notify } = await saveSeasonalCardTask(
        task?.taskGuid ?? null,
        buildSavePayload({ ...form, cardType: form.cardType }),
      )
      const count = notify.notifiedUserCount
      if (task) {
        message.success(
          count > 0 ? t('seasonalCardStats.tasks.form.updatedNotified', { count }) : t('seasonalCardStats.tasks.form.updated'),
        )
      } else {
        message.success(
          count > 0 ? t('seasonalCardStats.tasks.form.sentNotified', { count }) : t('seasonalCardStats.tasks.form.sent'),
        )
      }
      // 推送没发出去不影响任务，但要让发送人知道有人只能等打开 App 才看到。
      if (notify.failedUserCount > 0) {
        message.warning(t('seasonalCardStats.tasks.notifyFailed', { count: notify.failedUserCount }))
      }
      onSaved(saved.taskGuid)
    } catch (error) {
      console.error(error)
      const kind = classifyTaskError(error)
      message.error(t(TASK_ERROR_KEYS[kind]))
      if (isStaleTaskError(kind)) onStale()
    } finally {
      setSaving(false)
    }
  }

  const holidayHint = (item: SeasonalCardTaskHolidayOption) => {
    if (!item.isOpen) return t('seasonalCardStats.tasks.form.opensOn', { date: formatDay(item.opensOn, language) })
    if (item.activeTaskGuid && item.activeTaskGuid !== task?.taskGuid) return t('seasonalCardStats.tasks.form.holidayTaken')
    return t('seasonalCardStats.tasks.form.openUntil', { date: formatDay(item.closesOn, language) })
  }

  const storeStateText = (choice: TaskStoreChoice) => {
    if (choice.state === 'blocked') return t('seasonalCardStats.tasks.form.storeBlocked')
    if (choice.state === 'unreachable') return t('seasonalCardStats.tasks.form.storeUnreachable')
    if (choice.state === 'noPush') return t('seasonalCardStats.tasks.form.storeNoPush')
    if (choice.state === 'filled') return t('seasonalCardStats.tasks.form.storeFilled')
    return t('seasonalCardStats.tasks.form.storeManagers', { count: choice.managerCount })
  }

  const footerNote = () => {
    if (!form) return null
    if (gap) return t(GAP_KEYS[gap])
    if (!task) return t('seasonalCardStats.tasks.form.sendSummary', { popup: selection.popup, filled: selection.filled })
    return selection.notify > 0
      ? t('seasonalCardStats.tasks.form.updateNotify', { count: selection.notify })
      : t('seasonalCardStats.tasks.form.updateSilent')
  }

  // 每家选中的供应商一行：所有分店都要填，还是只指定几家。
  const renderSupplierStores = (currentOptions: SeasonalCardTaskOptions, currentForm: TaskFormState) => {
    const storeOptions = [...currentOptions.stores]
      .filter((store) => currentForm.storeCodes.includes(store.storeCode))
      .sort((left, right) => left.storeCode.localeCompare(right.storeCode, 'en', { numeric: true }))
      .map((store) => ({ value: store.storeCode, label: `${store.storeCode} ${store.storeName}` }))
    return (
      <div className="seasonal-card-stats-task-field" role="group" aria-labelledby={`${idPrefix}-supplier-stores`}>
        <strong id={`${idPrefix}-supplier-stores`}>{t('seasonalCardStats.tasks.form.supplierStores')}</strong>
        <ul className="seasonal-card-stats-task-supplier-stores">
          {currentForm.supplierCodes.map((code) => {
            const name = currentOptions.suppliers.find((supplier) => supplier.localSupplierCode === code)?.supplierName || code
            const assigned = assignedStores(currentForm, code)
            return (
              <li key={code}>
                <span title={name}>{name}</span>
                <Select<'all' | 'some'>
                  aria-label={t('seasonalCardStats.tasks.form.supplierScopeLabel', { supplier: name })}
                  value={assigned ? 'some' : 'all'}
                  options={[
                    { value: 'all', label: t('seasonalCardStats.tasks.form.supplierAllStores') },
                    { value: 'some', label: t('seasonalCardStats.tasks.form.supplierSomeStores') },
                  ]}
                  onChange={(scope) => assignSupplier(code, scope === 'some' ? [] : null)}
                />
                {assigned ? (
                  <Select<string[]>
                    className="seasonal-card-stats-task-supplier-store-picker"
                    aria-label={t('seasonalCardStats.tasks.form.supplierStoresLabel', { supplier: name })}
                    mode="multiple"
                    placeholder={t('seasonalCardStats.tasks.form.supplierStoresPlaceholder')}
                    value={assigned}
                    options={storeOptions}
                    optionFilterProp="label"
                    onChange={(storeCodes: string[]) => assignSupplier(code, storeCodes)}
                  />
                ) : null}
              </li>
            )
          })}
        </ul>
      </div>
    )
  }

  const renderFields = (currentOptions: SeasonalCardTaskOptions, currentForm: TaskFormState) => (
    <>
      <div className="seasonal-card-stats-task-field">
        <label htmlFor={`${idPrefix}-suppliers`}>{t('seasonalCardStats.tasks.form.suppliers')}</label>
        <Select<string[]>
          id={`${idPrefix}-suppliers`}
          mode="multiple"
          allowClear
          showSearch
          placeholder={t('seasonalCardStats.tasks.form.suppliersPlaceholder')}
          value={currentForm.supplierCodes}
          options={currentOptions.suppliers.map((supplier) => ({
            value: supplier.localSupplierCode,
            label: supplier.supplierName || supplier.localSupplierCode,
          }))}
          // 搜索同时匹配名称与编码
          filterOption={(input, option) =>
            `${option?.label ?? ''} ${option?.value ?? ''}`.toLowerCase().includes(input.trim().toLowerCase())
          }
          onChange={(supplierCodes: string[]) => patchForm({ supplierCodes })}
        />
        <small>{t('seasonalCardStats.tasks.form.suppliersHint')}</small>
      </div>

      {currentForm.supplierCodes.length ? renderSupplierStores(currentOptions, currentForm) : null}

      <div className="seasonal-card-stats-task-field">
        <label htmlFor={`${idPrefix}-due`}>{t('seasonalCardStats.tasks.form.dueDate')}</label>
        <DatePicker
          id={`${idPrefix}-due`}
          className="seasonal-card-stats-task-date"
          format={`${DATE_FORMAT} ddd`}
          allowClear={false}
          inputReadOnly
          value={currentForm.dueDate ? dayjs(currentForm.dueDate) : null}
          disabled={!holiday}
          disabledDate={(day) => {
            const iso = day.format(DATE_FORMAT)
            return iso < currentOptions.today || (holiday !== null && iso > holiday.closesOn)
          }}
          onChange={(day) => patchForm({ dueDate: day ? day.format(DATE_FORMAT) : '' })}
        />
        {holiday ? (
          <small>{t('seasonalCardStats.tasks.form.dueDateHint', { date: formatDay(holiday.closesOn, language) })}</small>
        ) : null}
      </div>

      <div className="seasonal-card-stats-task-field" role="group" aria-labelledby={`${idPrefix}-stores`}>
        <div className="seasonal-card-stats-task-selected">
          <strong id={`${idPrefix}-stores`}>{t('seasonalCardStats.tasks.form.stores')}</strong>
          <span>{t('seasonalCardStats.tasks.form.selectedStores', { count: selection.selected })}</span>
          {selection.selected < selectable.length ? (
            <Button type="link" size="small" onClick={() => patchForm({ storeCodes: selectable.map((choice) => choice.storeCode) })}>
              {t('seasonalCardStats.tasks.form.selectAll')}
            </Button>
          ) : null}
          {selection.selected > 0 ? (
            <Button type="link" size="small" onClick={() => patchForm({ storeCodes: [] })}>
              {t('seasonalCardStats.tasks.form.clearStores')}
            </Button>
          ) : null}
        </div>
        <div
          ref={storeListRef}
          className="seasonal-card-stats-task-stores"
          onScroll={measureStoreList}
        >
          {choices.map((choice) => (
            <Checkbox
              key={choice.storeCode}
              className={`seasonal-card-stats-task-store is-${choice.state}`}
              checked={currentForm.storeCodes.includes(choice.storeCode)}
              disabled={choice.state === 'blocked'}
              onChange={(event) => toggleStore(choice.storeCode, event.target.checked)}
            >
              <span className="seasonal-card-stats-code">{choice.storeCode}</span>
              <span className="seasonal-card-stats-store-name" title={choice.storeName}>
                {choice.storeName}
              </span>
              <small>{storeStateText(choice)}</small>
            </Checkbox>
          ))}
        </div>
        {hiddenStoreCount > 0 ? <small>{t('seasonalCardStats.tasks.form.moreStores', { count: hiddenStoreCount })}</small> : null}
      </div>

      <div className="seasonal-card-stats-task-field">
        <label htmlFor={`${idPrefix}-message`}>
          {t('seasonalCardStats.tasks.form.message')} <small>{t('seasonalCardStats.tasks.form.messageHint')}</small>
        </label>
        <Input.TextArea
          id={`${idPrefix}-message`}
          rows={3}
          maxLength={MAX_MESSAGE_LENGTH}
          placeholder={t('seasonalCardStats.tasks.form.messagePlaceholder')}
          value={currentForm.message}
          onChange={(event) => patchForm({ message: event.target.value })}
        />
      </div>
    </>
  )

  const renderForm = (currentOptions: SeasonalCardTaskOptions, currentForm: TaskFormState) => {
    // 修改时不能换节日，只显示这个任务的节日。
    const holidays = task
      ? currentOptions.holidays.filter((item) => item.cardType === task.cardType)
      : visibleHolidays(currentOptions)
    // 一个能发的节日都没有时，下面的供应商、日期、分店填了也没用，只说明原因
    const sendable = Boolean(task) || holidays.some(canSendHoliday)
    return (
      <div className="seasonal-card-stats-task-form">
        <fieldset className="seasonal-card-stats-task-field">
          <legend>{t('seasonalCardStats.tasks.form.holiday')}</legend>
          <div className="seasonal-card-stats-task-holidays">
            {holidays.map((item) => (
              <label key={item.cardType} className="seasonal-card-stats-task-holiday">
                <input
                  type="radio"
                  name={`${idPrefix}-holiday`}
                  checked={currentForm.cardType === item.cardType}
                  disabled={!task && !canSendHoliday(item)}
                  onChange={() => setForm(applyHoliday(currentForm, item, currentOptions))}
                />
                <span>
                  {item.seasonYear} {t(CARD_TYPE_LABEL_KEYS[item.cardType])}
                </span>
                <small>{holidayHint(item)}</small>
              </label>
            ))}
          </div>
        </fieldset>
        {sendable ? renderFields(currentOptions, currentForm) : null}
        {!sendable && holidays.some((item) => item.activeTaskGuid) ? (
          <Alert type="info" showIcon message={t('seasonalCardStats.tasks.form.takenHint')} />
        ) : null}
      </div>
    )
  }

  return (
    <Drawer
      rootClassName="seasonal-card-stats-drawer"
      open={Boolean(target) && active}
      width={600}
      // 填到一半误点遮罩不丢内容，只能用关闭或取消离开
      maskClosable={false}
      keyboard={!saving}
      onClose={onClose}
      title={task ? t('seasonalCardStats.tasks.form.editTitle') : t('seasonalCardStats.tasks.form.sendTitle')}
      footer={
        <div className="seasonal-card-stats-task-footer">
          <span aria-live="polite">{footerNote()}</span>
          <Button onClick={onClose} disabled={saving}>
            {t('seasonalCardStats.tasks.form.cancel')}
          </Button>
          <Button type="primary" loading={saving} disabled={!form || gap !== null} onClick={submit}>
            {task
              ? t('seasonalCardStats.tasks.form.save')
              : t('seasonalCardStats.tasks.form.submit', { count: selection.selected })}
          </Button>
        </div>
      }
    >
      {loadError ? (
        <Alert
          type="error"
          showIcon
          message={loadError === 'forbidden' ? t(TASK_ERROR_KEYS.forbidden) : t('seasonalCardStats.tasks.errors.optionsFailed')}
          action={
            loadError === 'forbidden' ? undefined : (
              <Button size="small" onClick={() => setLoadTick((tick) => tick + 1)}>
                {t('seasonalCardStats.errors.retry')}
              </Button>
            )
          }
        />
      ) : options && form ? (
        renderForm(options, form)
      ) : (
        <Skeleton active paragraph={{ rows: 12 }} aria-busy="true" />
      )}
    </Drawer>
  )
}
