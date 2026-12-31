import type { ApiResponse } from '../types/api'
import type {
  SaveSeasonalCardTaskPayload,
  SeasonalCardTaskDetail,
  SeasonalCardTaskHolidayOption,
  SeasonalCardTaskNotifyResult,
  SeasonalCardTaskOptions,
  SeasonalCardTaskSaveResult,
  SeasonalCardTaskStoreRow,
  SeasonalCardTaskSummary,
} from '../types/seasonalCardTask'
import request, { unwrapApiData } from '../utils/request'

// 节日贺卡填报任务（后台）：看列表和进度用 SeasonalCards.Remaining.ViewAllStores，
// 发送、修改、催办、结束用 SeasonalCards.Tasks.Manage。业务错误是 HTTP 200 + success=false。
export const SEASONAL_CARD_TASK_API_BASE = '/api/react/v1/seasonal-card-remaining/admin/tasks'

const taskUrl = (taskGuid: string) => `${SEASONAL_CARD_TASK_API_BASE}/${encodeURIComponent(taskGuid)}`

// 后端不输出值为 null 的字段：这里把可空字段补成 null、列表补成空数组，界面不用到处判断 undefined。
export function normalizeTaskSummary<T extends SeasonalCardTaskSummary>(raw: T): T {
  return {
    ...raw,
    message: raw.message ?? null,
    closedAt: raw.closedAt ?? null,
    closedByName: raw.closedByName ?? null,
    suppliers: (raw.suppliers ?? []).map((item) => ({ ...item, storeCodes: item.storeCodes ?? null })),
  }
}

function normalizeStoreRow(raw: SeasonalCardTaskStoreRow): SeasonalCardTaskStoreRow {
  return {
    ...raw,
    suppliers: (raw.suppliers ?? []).map((item) => ({ ...item, totalQuantity: item.totalQuantity ?? null })),
    completedAt: raw.completedAt ?? null,
    firstSeenAt: raw.firstSeenAt ?? null,
    firstSeenByName: raw.firstSeenByName ?? null,
    lastRemindedAt: raw.lastRemindedAt ?? null,
    managerNames: raw.managerNames ?? [],
  }
}

export function normalizeTaskDetail(raw: SeasonalCardTaskDetail): SeasonalCardTaskDetail {
  return { ...normalizeTaskSummary(raw), stores: (raw.stores ?? []).map(normalizeStoreRow) }
}

function normalizeNotify(raw: SeasonalCardTaskNotifyResult): SeasonalCardTaskNotifyResult {
  return { ...raw, storesWithoutManager: raw.storesWithoutManager ?? [] }
}

function normalizeHoliday(raw: SeasonalCardTaskHolidayOption): SeasonalCardTaskHolidayOption {
  return { ...raw, activeTaskGuid: raw.activeTaskGuid ?? null, filledStores: raw.filledStores ?? [] }
}

export async function getSeasonalCardTasks(signal?: AbortSignal): Promise<SeasonalCardTaskSummary[]> {
  const response = await request.get<ApiResponse<SeasonalCardTaskSummary[]>>(SEASONAL_CARD_TASK_API_BASE, { signal })
  return (unwrapApiData(response) ?? []).map(normalizeTaskSummary)
}

export async function getSeasonalCardTask(taskGuid: string, signal?: AbortSignal): Promise<SeasonalCardTaskDetail> {
  const response = await request.get<ApiResponse<SeasonalCardTaskDetail>>(taskUrl(taskGuid), { signal })
  return normalizeTaskDetail(unwrapApiData(response))
}

export async function getSeasonalCardTaskOptions(signal?: AbortSignal): Promise<SeasonalCardTaskOptions> {
  const response = await request.get<ApiResponse<SeasonalCardTaskOptions>>(`${SEASONAL_CARD_TASK_API_BASE}/options`, { signal })
  const raw = unwrapApiData(response)
  return {
    today: raw.today,
    holidays: (raw.holidays ?? []).map(normalizeHoliday),
    suppliers: raw.suppliers ?? [],
    stores: (raw.stores ?? []).map((store) => ({ ...store, managerNames: store.managerNames ?? [] })),
  }
}

/** taskGuid 为空 = 发送新任务，否则修改这个任务。 */
export async function saveSeasonalCardTask(
  taskGuid: string | null,
  payload: SaveSeasonalCardTaskPayload,
): Promise<SeasonalCardTaskSaveResult> {
  const response = taskGuid
    ? await request.put<ApiResponse<SeasonalCardTaskSaveResult>>(taskUrl(taskGuid), payload)
    : await request.post<ApiResponse<SeasonalCardTaskSaveResult>>(SEASONAL_CARD_TASK_API_BASE, payload)
  const raw = unwrapApiData(response)
  return { task: normalizeTaskDetail(raw.task), notify: normalizeNotify(raw.notify) }
}

/** 不传分店 = 催办全部没完成的店。 */
export async function remindSeasonalCardTask(taskGuid: string, storeCodes?: string[]): Promise<SeasonalCardTaskNotifyResult> {
  const response = await request.post<ApiResponse<SeasonalCardTaskNotifyResult>>(`${taskUrl(taskGuid)}/remind`, { storeCodes })
  return normalizeNotify(unwrapApiData(response))
}

export async function closeSeasonalCardTask(taskGuid: string): Promise<SeasonalCardTaskDetail> {
  const response = await request.post<ApiResponse<SeasonalCardTaskDetail>>(`${taskUrl(taskGuid)}/close`)
  return normalizeTaskDetail(unwrapApiData(response))
}
