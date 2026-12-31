// 贺卡填报任务（发送抽屉 + 任务进度）的纯函数：日期文字、发送表单默认值、分店状态与人数预估、
// 进度筛选、错误分类。和 logic.ts 一样不依赖 React / antd / dayjs / i18n，方便在 Node 里单测。

import type { SeasonalCardType } from '../../../types/seasonalCardStats'
import type {
  SaveSeasonalCardTaskPayload,
  SeasonalCardTaskDetail,
  SeasonalCardTaskHolidayOption,
  SeasonalCardTaskOptions,
  SeasonalCardTaskStoreRow,
  SeasonalCardTaskSummary,
  SeasonalCardTaskSupplierRef,
} from '../../../types/seasonalCardTask'

import { EMPTY_VALUE, formatLocalTime, readErrorCode } from './logic'

/** 截止日期默认给一周；窗口剩不到一周时取窗口最后一天。 */
export const DEFAULT_DUE_DAYS = 7
/** 与后端 MaxMessageLength 一致。 */
export const MAX_MESSAGE_LENGTH = 300
/** 还没开放的节日只列最近两个，提示什么时候能发就够了。 */
const UPCOMING_HOLIDAY_COUNT = 2

const sameCode = (code: string) => code.trim().toLowerCase()

// ───────────────────────── 日期文字 ─────────────────────────

const dayFormatters = new Map<string, Intl.DateTimeFormat>()

function dayPart(date: Date, locale: string, part: 'day' | 'weekday'): string {
  const cacheKey = `${locale}-${part}`
  let formatter = dayFormatters.get(cacheKey)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(
      locale,
      part === 'weekday'
        ? { timeZone: 'UTC', weekday: 'short' }
        : { timeZone: 'UTC', day: 'numeric', month: locale === 'zh-CN' ? 'long' : 'short' },
    )
    dayFormatters.set(cacheKey, formatter)
  }
  return formatter.format(date)
}

/** `yyyy-MM-dd` → 「1月11日」/「11 Jan」，可带周几。日期没有时区，固定按 UTC 算，换电脑时区也不会差一天。 */
export function formatDay(isoDate: string, language: string | undefined, withWeekday = false): string {
  const date = new Date(`${isoDate}T00:00:00Z`)
  if (Number.isNaN(date.getTime())) return EMPTY_VALUE
  const chinese = language?.startsWith('zh') ?? false
  const locale = chinese ? 'zh-CN' : 'en-AU'
  const day = dayPart(date, locale, 'day')
  if (!withWeekday) return day
  const weekday = dayPart(date, locale, 'weekday')
  return chinese ? `${day} ${weekday}` : `${weekday} ${day}`
}

/** UTC 时间 → 本机时区的「1月4日 09:12」（timeZone 只给单测固定时区用）。 */
export function formatDayTime(value: string | null, language: string | undefined, timeZone?: string): string {
  const local = formatLocalTime(value, 'full', timeZone)
  return local === EMPTY_VALUE ? EMPTY_VALUE : `${formatDay(local.slice(0, 10), language)} ${local.slice(11)}`
}

export function addDays(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

// ───────────────────────── 发送 / 修改表单 ─────────────────────────

export interface TaskFormState {
  cardType: SeasonalCardType | null
  supplierCodes: string[]
  /**
   * 只指定给部分分店的供应商：供应商编码 → 分店编码；没有这一项 = 所有分店都要填。
   * 空数组是「选了指定分店、还没挑」，不能当成所有分店。
   */
  supplierStores: Record<string, string[]>
  /** yyyy-MM-dd；没选为空串 */
  dueDate: string
  storeCodes: string[]
  message: string
}

/** 发送抽屉里的节日：开放中的全部列出，没开放的只列最近两个。 */
export function visibleHolidays(options: SeasonalCardTaskOptions): SeasonalCardTaskHolidayOption[] {
  return [
    ...options.holidays.filter((holiday) => holiday.isOpen),
    ...options.holidays.filter((holiday) => !holiday.isOpen).slice(0, UPCOMING_HOLIDAY_COUNT),
  ]
}

export function canSendHoliday(holiday: SeasonalCardTaskHolidayOption): boolean {
  return holiday.isOpen && !holiday.activeTaskGuid
}

/**
 * 默认供应商：自己填过的分店里，过半数都报了的那几家。
 * 只有个别店多报的供应商不带进来，否则其他店会平白多一项要填。没有店填过时留空，由发送人选。
 */
export function defaultSupplierCodes(
  holiday: SeasonalCardTaskHolidayOption,
  suppliers: readonly SeasonalCardTaskSupplierRef[],
): string[] {
  const counts = new Map<string, number>()
  for (const store of holiday.filledStores) {
    for (const code of store.localSupplierCodes) counts.set(sameCode(code), (counts.get(sameCode(code)) ?? 0) + 1)
  }
  return suppliers
    .map((supplier) => supplier.localSupplierCode)
    .filter((code) => (counts.get(sameCode(code)) ?? 0) * 2 > holiday.filledStores.length)
}

export function defaultDueDate(today: string, closesOn: string): string {
  const dueDate = addDays(today, DEFAULT_DUE_DAYS)
  return dueDate > closesOn ? closesOn : dueDate
}

/** 换节日时，供应商和截止日期跟着换成新节日的默认值；分店和给店长的话保留。 */
export function applyHoliday(
  form: TaskFormState,
  holiday: SeasonalCardTaskHolidayOption,
  options: SeasonalCardTaskOptions,
): TaskFormState {
  return {
    ...form,
    cardType: holiday.cardType,
    supplierCodes: defaultSupplierCodes(holiday, options.suppliers),
    supplierStores: {},
    dueDate: defaultDueDate(options.today, holiday.closesOn),
  }
}

export function createTaskForm(options: SeasonalCardTaskOptions): TaskFormState {
  const form: TaskFormState = {
    cardType: null,
    supplierCodes: [],
    supplierStores: {},
    dueDate: '',
    storeCodes: options.stores.filter((store) => store.canSend).map((store) => store.storeCode),
    message: '',
  }
  const holiday = options.holidays.find(canSendHoliday)
  return holiday ? applyHoliday(form, holiday, options) : form
}

export function editTaskForm(task: SeasonalCardTaskDetail): TaskFormState {
  return {
    cardType: task.cardType,
    supplierCodes: task.suppliers.map((supplier) => supplier.localSupplierCode),
    supplierStores: Object.fromEntries(
      task.suppliers.flatMap((supplier) => (supplier.storeCodes ? [[supplier.localSupplierCode, supplier.storeCodes]] : [])),
    ),
    dueDate: task.dueDate,
    storeCodes: task.stores.map((store) => store.storeCode),
    message: task.message ?? '',
  }
}

/**
 * 供应商现在指定给哪些分店，null = 所有分店。只算任务里选中的分店：
 * 去掉一家店时不用再逐个供应商改，重新勾上它又会回来。
 */
export function assignedStores(form: Pick<TaskFormState, 'supplierStores' | 'storeCodes'>, supplierCode: string): string[] | null {
  const assigned = form.supplierStores[supplierCode]
  if (!assigned) return null
  const codes = new Set(assigned.map(sameCode))
  return form.storeCodes.filter((code) => codes.has(sameCode(code)))
}

/** 这家店要填的供应商。 */
function requiredSuppliers(form: TaskFormState, storeCode: string): string[] {
  return form.supplierCodes.filter((supplierCode) => {
    const assigned = form.supplierStores[supplierCode]
    return !assigned || assigned.some((code) => sameCode(code) === sameCode(storeCode))
  })
}

/** 修改任务时，任务里已有但现在停用了的供应商和分店也要能看见，否则一保存就被悄悄去掉。 */
export function includeTaskEntries(options: SeasonalCardTaskOptions, task: SeasonalCardTaskDetail | null): SeasonalCardTaskOptions {
  if (!task) return options
  const supplierCodes = new Set(options.suppliers.map((supplier) => sameCode(supplier.localSupplierCode)))
  const storeCodes = new Set(options.stores.map((store) => sameCode(store.storeCode)))
  return {
    ...options,
    suppliers: [...task.suppliers.filter((supplier) => !supplierCodes.has(sameCode(supplier.localSupplierCode))), ...options.suppliers],
    stores: [
      ...task.stores
        .filter((store) => !storeCodes.has(sameCode(store.storeCode)))
        .map((store) => ({
          storeCode: store.storeCode,
          storeName: store.storeName,
          managerNames: store.managerNames,
          canSend: store.managerNames.length > 0,
          hasPushDevice: store.hasPushDevice,
        })),
      ...options.stores,
    ],
  }
}

/**
 * blocked：没有店长账号，发不了；unreachable：已在任务里，但现在没有店长账号，通知不到；
 * noPush：收不到推送，打开 App 才弹；filled：已经填完，不会弹窗。
 */
export type TaskStoreState = 'blocked' | 'unreachable' | 'noPush' | 'filled' | 'ready'

export interface TaskStoreChoice {
  storeCode: string
  storeName: string
  managerCount: number
  state: TaskStoreState
  /** 本来就在任务里，这次有供应商专门指定给它、而它还没填：保存后会收到通知。 */
  newlyAssigned: boolean
}

// 需要留意的排前面；其余（含已填完的）按编码顺序，换供应商时名单不会跳来跳去。
const STORE_STATE_RANK: Record<TaskStoreState, number> = { blocked: 0, unreachable: 1, noPush: 2, filled: 3, ready: 3 }

export function buildStoreChoices(
  options: SeasonalCardTaskOptions,
  form: TaskFormState,
  task: SeasonalCardTaskDetail | null,
): TaskStoreChoice[] {
  const holiday = options.holidays.find((item) => item.cardType === form.cardType)
  const filledByStore = new Map(
    (holiday?.filledStores ?? []).map((store) => [sameCode(store.storeCode), new Set(store.localSupplierCodes.map(sameCode))]),
  )
  const taskStores = new Map((task?.stores ?? []).map((store) => [sameCode(store.storeCode), store]))
  const isFilled = (storeCode: string, supplierCode: string) =>
    filledByStore.get(sameCode(storeCode))?.has(sameCode(supplierCode)) ?? false
  const stateOf = (store: SeasonalCardTaskOptions['stores'][number]): TaskStoreState => {
    const inTask = taskStores.has(sameCode(store.storeCode))
    if (!store.canSend && !inTask) return 'blocked'
    const required = requiredSuppliers(form, store.storeCode)
    if (required.length && required.every((code) => isFilled(store.storeCode, code))) return 'filled'
    if (!store.canSend) return 'unreachable'
    return store.hasPushDevice ? 'ready' : 'noPush'
  }
  const isNewlyAssigned = (storeCode: string) => {
    const before = taskStores.get(sameCode(storeCode))
    if (!before) return false
    const known = new Set(before.suppliers.map((supplier) => sameCode(supplier.localSupplierCode)))
    return requiredSuppliers(form, storeCode).some(
      (code) => Boolean(form.supplierStores[code]) && !known.has(sameCode(code)) && !isFilled(storeCode, code),
    )
  }
  return options.stores
    .map((store) => ({
      storeCode: store.storeCode,
      storeName: store.storeName,
      managerCount: store.managerNames.length,
      state: stateOf(store),
      newlyAssigned: isNewlyAssigned(store.storeCode),
    }))
    .sort(
      (left, right) =>
        STORE_STATE_RANK[left.state] - STORE_STATE_RANK[right.state] ||
        left.storeCode.localeCompare(right.storeCode, 'en', { numeric: true }),
    )
}

export interface TaskSelectionSummary {
  selected: number
  filled: number
  /** 发送后会弹窗的店 */
  popup: number
  /** 修改后会收到通知的店：新加的；原来已填完、因为加了供应商又没填完的；有供应商专门指定给它的（与后端 UpdateAsync 同一口径）。 */
  notify: number
}

export function summarizeSelection(
  choices: readonly TaskStoreChoice[],
  storeCodes: readonly string[],
  task: SeasonalCardTaskDetail | null,
): TaskSelectionSummary {
  const selectedCodes = new Set(storeCodes)
  const selected = choices.filter((choice) => selectedCodes.has(choice.storeCode))
  const pending = selected.filter((choice) => choice.state !== 'filled')
  const before = new Map((task?.stores ?? []).map((store) => [sameCode(store.storeCode), store.isCompleted]))
  return {
    selected: selected.length,
    filled: selected.length - pending.length,
    popup: pending.length,
    // before 里查不到 = 新加的店；查到且为 true = 原来已填完
    notify: pending.filter((choice) => before.get(sameCode(choice.storeCode)) !== false || choice.newlyAssigned).length,
  }
}

export type TaskFormGap = 'holiday' | 'suppliers' | 'dueDate' | 'stores' | 'supplierStores' | 'idleStores'

/** 还差哪一项才能提交；都齐了返回 null。 */
export function findFormGap(form: TaskFormState): TaskFormGap | null {
  if (!form.cardType) return 'holiday'
  if (!form.supplierCodes.length) return 'suppliers'
  if (!form.dueDate) return 'dueDate'
  if (!form.storeCodes.length) return 'stores'
  if (form.supplierCodes.some((code) => assignedStores(form, code)?.length === 0)) return 'supplierStores'
  // 一家供应商都不用填的店永远完成不了
  if (form.storeCodes.some((code) => !requiredSuppliers(form, code).length)) return 'idleStores'
  return null
}

/** 分店按编码顺序提交（后端按提交顺序保存和显示），不跟着抽屉里「要留意的排前面」走。 */
export function buildSavePayload(form: TaskFormState & { cardType: SeasonalCardType }): SaveSeasonalCardTaskPayload {
  const byCode = (codes: readonly string[]) => [...codes].sort((left, right) => left.localeCompare(right, 'en', { numeric: true }))
  return {
    cardType: form.cardType,
    dueDate: form.dueDate,
    message: form.message.trim() || null,
    localSupplierCodes: form.supplierCodes,
    storeCodes: byCode(form.storeCodes),
    supplierStores: form.supplierCodes.flatMap((localSupplierCode) => {
      const assigned = assignedStores(form, localSupplierCode)
      return assigned ? [{ localSupplierCode, storeCodes: byCode(assigned) }] : []
    }),
  }
}

// ───────────────────────── 任务进度 ─────────────────────────

/** 默认看哪个任务：指定的 → 最近发送的进行中任务 → 最近发送的任务（列表已按发送时间倒序）。 */
export function pickTask(tasks: readonly SeasonalCardTaskSummary[], taskGuid: string | null): SeasonalCardTaskSummary | null {
  return tasks.find((task) => task.taskGuid === taskGuid) ?? tasks.find((task) => task.status === 'Active') ?? tasks[0] ?? null
}

/** 还能不能修改、催办：任务没结束，填报窗口也没关。 */
export function isTaskOpen(task: Pick<SeasonalCardTaskSummary, 'status' | 'isWindowOpen'>): boolean {
  return task.status === 'Active' && task.isWindowOpen
}

export type TaskStoreFilter = 'all' | 'pending' | 'completed'
export const TASK_STORE_FILTERS: readonly TaskStoreFilter[] = ['all', 'pending', 'completed']

export function filterTaskStores(rows: readonly SeasonalCardTaskStoreRow[], filter: TaskStoreFilter): SeasonalCardTaskStoreRow[] {
  if (filter === 'all') return [...rows]
  return rows.filter((row) => row.isCompleted === (filter === 'completed'))
}

/** 进度条三段的宽度百分比：已完成、填了一部分；剩下的底色就是未开始。 */
export function progressWidths(task: Pick<SeasonalCardTaskSummary, 'storeCount' | 'completedStoreCount' | 'partialStoreCount'>) {
  const percent = (count: number) => (task.storeCount > 0 ? (count / task.storeCount) * 100 : 0)
  return { completed: percent(task.completedStoreCount), partial: percent(task.partialStoreCount) }
}

// ───────────────────────── 错误分类 ─────────────────────────

export type TaskErrorKind =
  | 'forbidden'
  | 'alreadyActive'
  | 'windowClosed'
  | 'taskClosed'
  | 'taskChanged'
  | 'taskNotFound'
  | 'dueDate'
  | 'storeWithoutManager'
  | 'choiceGone'
  | 'supplierStores'
  | 'nothingToRemind'
  | 'failed'

const TASK_ERROR_KINDS: Record<string, TaskErrorKind> = {
  TASK_ALREADY_ACTIVE: 'alreadyActive',
  SEASONAL_CARD_WINDOW_CLOSED: 'windowClosed',
  TASK_CLOSED: 'taskClosed',
  TASK_CHANGED: 'taskChanged',
  TASK_NOT_FOUND: 'taskNotFound',
  INVALID_DUE_DATE: 'dueDate',
  STORE_WITHOUT_MANAGER: 'storeWithoutManager',
  STORE_NOT_FOUND: 'choiceGone',
  SUPPLIER_NOT_FOUND: 'choiceGone',
  SUPPLIER_STORE_REQUIRED: 'supplierStores',
  STORE_WITHOUT_SUPPLIER: 'supplierStores',
  NOTHING_TO_REMIND: 'nothingToRemind',
}

export function classifyTaskError(error: unknown): TaskErrorKind {
  const { status, payload } = (typeof error === 'object' && error !== null ? error : {}) as { status?: unknown; payload?: unknown }
  if (status === 403) return 'forbidden'
  return TASK_ERROR_KINDS[readErrorCode(payload) ?? ''] ?? 'failed'
}

// 页面上看到的任务已经过时：重试没有意义，要关掉抽屉、重新加载。
const STALE_KINDS: ReadonlySet<TaskErrorKind> = new Set<TaskErrorKind>([
  'alreadyActive',
  'windowClosed',
  'taskClosed',
  'taskChanged',
  'taskNotFound',
  'nothingToRemind',
])

export function isStaleTaskError(kind: TaskErrorKind): boolean {
  return STALE_KINDS.has(kind)
}
