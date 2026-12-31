import type { SeasonalCardType } from './seasonalCardStats'

// 节日贺卡填报任务的后台接口类型（后端 SeasonalCardTask* DTO，JSON camelCase，枚举为数字）。
// 日期一律 yyyy-MM-dd；时间一律 UTC（可能不带 Z）。后端不输出值为 null 的字段，由服务层补齐。

export interface SeasonalCardTaskSupplierRef {
  localSupplierCode: string
  supplierName: string
}

// ───────── 发送抽屉 ─────────

export interface SeasonalCardTaskFilledStore {
  storeCode: string
  localSupplierCodes: string[]
}

export interface SeasonalCardTaskHolidayOption {
  cardType: SeasonalCardType
  seasonYear: number
  /** 今天能不能发：只有填报窗口开放中的节日能发。 */
  isOpen: boolean
  opensOn: string
  /** 窗口最后一天，也是截止日期能选的最晚一天。 */
  closesOn: string
  /** 已有进行中的任务时给出任务号：只能去修改，不能再发一个。 */
  activeTaskGuid: string | null
  filledStores: SeasonalCardTaskFilledStore[]
}

export interface SeasonalCardTaskStoreOption {
  storeCode: string
  storeName: string
  managerNames: string[]
  /** 没有店长账号的店发不了。 */
  canSend: boolean
  /** false 时店长收不到推送，打开 App 仍会弹窗。 */
  hasPushDevice: boolean
}

export interface SeasonalCardTaskOptions {
  /** 悉尼今天。 */
  today: string
  holidays: SeasonalCardTaskHolidayOption[]
  suppliers: SeasonalCardTaskSupplierRef[]
  stores: SeasonalCardTaskStoreOption[]
}

export interface SaveSeasonalCardTaskPayload {
  /** 只在发送时有用；修改任务不能换节日。年份由后端按开放窗口决定。 */
  cardType: SeasonalCardType
  dueDate: string
  message: string | null
  localSupplierCodes: string[]
  storeCodes: string[]
  /** 只指定给部分分店的供应商；没列出的所有分店都要填。总是带上（可为空数组），不带会被后端当成「沿用原来的」。 */
  supplierStores: SeasonalCardTaskSupplierStores[]
}

export interface SeasonalCardTaskSupplierStores {
  localSupplierCode: string
  storeCodes: string[]
}

// ───────── 列表与进度 ─────────

export type SeasonalCardTaskStatus = 'Active' | 'Closed'

export interface SeasonalCardTaskSupplier extends SeasonalCardTaskSupplierRef {
  /** 只有这些分店要填；null = 任务里的所有分店都要填。 */
  storeCodes: string[] | null
}

export interface SeasonalCardTaskSummary {
  taskGuid: string
  seasonYear: number
  cardType: SeasonalCardType
  dueDate: string
  closesOn: string
  /** 距截止日还有几天（按悉尼今天）；负数 = 已超期。 */
  daysLeft: number
  status: SeasonalCardTaskStatus
  /** 填报窗口关闭后，即使任务没结束也不再弹窗、不能修改和催办。 */
  isWindowOpen: boolean
  message: string | null
  sentAt: string
  sentByName: string
  closedAt: string | null
  closedByName: string | null
  suppliers: SeasonalCardTaskSupplier[]
  storeCount: number
  completedStoreCount: number
  partialStoreCount: number
  notStartedStoreCount: number
}

export interface SeasonalCardTaskSupplierProgress extends SeasonalCardTaskSupplierRef {
  isDone: boolean
  /** 没填为 null；填了 0 张是 0。 */
  totalQuantity: number | null
}

export interface SeasonalCardTaskStoreRow {
  storeCode: string
  storeName: string
  isCompleted: boolean
  doneSupplierCount: number
  /** 这家店要填的供应商，按任务的供应商顺序；没指定给这家店的不在内。 */
  suppliers: SeasonalCardTaskSupplierProgress[]
  totalQuantity: number
  totalAmount: number
  completedAt: string | null
  /** 加进任务之前就已经填完，没有弹过窗。 */
  completedBeforeSent: boolean
  completedLate: boolean
  firstSeenAt: string | null
  firstSeenByName: string | null
  lastRemindedAt: string | null
  managerNames: string[]
  hasPushDevice: boolean
}

export interface SeasonalCardTaskDetail extends SeasonalCardTaskSummary {
  /** 没完成的排在前面。 */
  stores: SeasonalCardTaskStoreRow[]
}

export interface SeasonalCardTaskNotifyResult {
  pendingStoreCount: number
  notifiedUserCount: number
  /** 推送没发出去的人数；任务照常生效，他们打开 App 仍会弹窗。 */
  failedUserCount: number
  /** 现在没有店长账号、谁也通知不到的分店。 */
  storesWithoutManager: string[]
}

export interface SeasonalCardTaskSaveResult {
  task: SeasonalCardTaskDetail
  notify: SeasonalCardTaskNotifyResult
}
