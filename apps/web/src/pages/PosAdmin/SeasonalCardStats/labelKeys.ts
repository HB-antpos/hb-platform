import type { SeasonalCardType } from '../../../types/seasonalCardStats'

import type { TaskErrorKind } from './taskLogic'

// 文案键写成字面量映射而不是模板拼接：契约测试按字面量扫描键。
export const CARD_TYPE_LABEL_KEYS: Record<SeasonalCardType, string> = {
  1: 'seasonalCardStats.cardTypes.christmas',
  2: 'seasonalCardStats.cardTypes.valentines',
  3: 'seasonalCardStats.cardTypes.mothersDay',
  4: 'seasonalCardStats.cardTypes.easter',
  5: 'seasonalCardStats.cardTypes.fathersDay',
}

export const TASK_ERROR_KEYS: Record<TaskErrorKind, string> = {
  forbidden: 'seasonalCardStats.tasks.errors.forbidden',
  alreadyActive: 'seasonalCardStats.tasks.errors.alreadyActive',
  windowClosed: 'seasonalCardStats.tasks.errors.windowClosed',
  taskClosed: 'seasonalCardStats.tasks.errors.taskClosed',
  taskChanged: 'seasonalCardStats.tasks.errors.taskChanged',
  taskNotFound: 'seasonalCardStats.tasks.errors.taskNotFound',
  dueDate: 'seasonalCardStats.tasks.errors.dueDate',
  storeWithoutManager: 'seasonalCardStats.tasks.errors.storeWithoutManager',
  choiceGone: 'seasonalCardStats.tasks.errors.choiceGone',
  supplierStores: 'seasonalCardStats.tasks.errors.supplierStores',
  nothingToRemind: 'seasonalCardStats.tasks.errors.nothingToRemind',
  failed: 'seasonalCardStats.tasks.errors.failed',
}
