import assert from 'node:assert/strict'

import type {
  SeasonalCardTaskDetail,
  SeasonalCardTaskHolidayOption,
  SeasonalCardTaskOptions,
  SeasonalCardTaskStoreRow,
} from '../../../types/seasonalCardTask'

import {
  addDays,
  applyHoliday,
  assignedStores,
  buildSavePayload,
  buildStoreChoices,
  classifyTaskError,
  createTaskForm,
  defaultDueDate,
  defaultSupplierCodes,
  editTaskForm,
  filterTaskStores,
  findFormGap,
  formatDay,
  formatDayTime,
  includeTaskEntries,
  isStaleTaskError,
  isTaskOpen,
  pickTask,
  progressWidths,
  summarizeSelection,
  visibleHolidays,
} from './taskLogic'

const SUPPLIERS = [
  { localSupplierCode: 'ART', supplierName: 'Art Wrap' },
  { localSupplierCode: 'BLO', supplierName: 'Bloomsdae' },
  { localSupplierCode: 'OCE', supplierName: 'Oceana' },
]

const holiday = (patch: Partial<SeasonalCardTaskHolidayOption>): SeasonalCardTaskHolidayOption => ({
  cardType: 1,
  seasonYear: 2026,
  isOpen: true,
  opensOn: '2026-12-25',
  closesOn: '2027-01-22',
  activeTaskGuid: null,
  filledStores: [],
  ...patch,
})

const christmas = holiday({
  filledStores: [
    { storeCode: '1002', localSupplierCodes: ['BLO', 'ART'] },
    { storeCode: '1003', localSupplierCodes: ['blo', 'ART'] },
    { storeCode: '1014', localSupplierCodes: ['BLO', 'ART', 'OCE'] },
  ],
})

const options: SeasonalCardTaskOptions = {
  today: '2027-01-04',
  holidays: [
    christmas,
    holiday({ cardType: 2, seasonYear: 2027, isOpen: false, opensOn: '2027-02-14', closesOn: '2027-03-14' }),
    holiday({ cardType: 4, seasonYear: 2027, isOpen: false, opensOn: '2027-03-28', closesOn: '2027-04-25' }),
    holiday({ cardType: 3, seasonYear: 2027, isOpen: false, opensOn: '2027-05-09', closesOn: '2027-06-06' }),
  ],
  suppliers: SUPPLIERS,
  stores: [
    { storeCode: '1002', storeName: 'Robinson Road', managerNames: ['A'], canSend: true, hasPushDevice: true },
    { storeCode: '1004', storeName: 'Campbelltown', managerNames: ['B', 'C'], canSend: true, hasPushDevice: true },
    { storeCode: '1022', storeName: 'Raymond Terrace', managerNames: ['D'], canSend: true, hasPushDevice: false },
    { storeCode: '1026', storeName: 'Charlestown', managerNames: [], canSend: false, hasPushDevice: false },
  ],
}

const storeRow = (patch: Partial<SeasonalCardTaskStoreRow>): SeasonalCardTaskStoreRow => ({
  storeCode: '1002',
  storeName: 'Robinson Road',
  isCompleted: false,
  doneSupplierCount: 0,
  suppliers: [],
  totalQuantity: 0,
  totalAmount: 0,
  completedAt: null,
  completedBeforeSent: false,
  completedLate: false,
  firstSeenAt: null,
  firstSeenByName: null,
  lastRemindedAt: null,
  managerNames: ['A'],
  hasPushDevice: true,
  ...patch,
})

const task: SeasonalCardTaskDetail = {
  taskGuid: 't1',
  seasonYear: 2026,
  cardType: 1,
  dueDate: '2027-01-02',
  closesOn: '2027-01-22',
  daysLeft: -2,
  status: 'Active',
  isWindowOpen: true,
  message: null,
  sentAt: '2027-01-01T22:12:00Z',
  sentByName: 'Admin',
  closedAt: null,
  closedByName: null,
  suppliers: [{ ...SUPPLIERS[1], storeCodes: null }, { localSupplierCode: 'OLD', supplierName: 'Stopped supplier', storeCodes: null }],
  storeCount: 3,
  completedStoreCount: 1,
  partialStoreCount: 0,
  notStartedStoreCount: 2,
  stores: [
    storeRow({ storeCode: '1026', storeName: 'Charlestown', managerNames: [], hasPushDevice: false }),
    storeRow({ storeCode: '1099', storeName: 'Closed store', managerNames: ['Z'] }),
    storeRow({ storeCode: '1002', isCompleted: true }),
  ],
}

// ───────── 日期文字 ─────────

assert.equal(formatDay('2027-01-11', 'zh'), '1月11日')
assert.equal(formatDay('2027-01-11', 'zh', true), '1月11日 周一')
assert.equal(formatDay('2027-01-11', 'en'), '11 Jan')
assert.equal(formatDay('2027-01-11', 'en', true), 'Mon 11 Jan')
assert.equal(formatDay('', 'zh'), '—')
// 后端时间可能不带 Z，仍按 UTC 解释；跨日后日期跟着本地时区走
assert.equal(formatDayTime('2027-01-03T22:12:00', 'zh', 'Australia/Sydney'), '1月4日 09:12')
assert.equal(formatDayTime(null, 'zh'), '—')
assert.equal(addDays('2026-12-31', 1), '2027-01-01')

// ───────── 发送表单默认值 ─────────

assert.deepEqual(defaultSupplierCodes(christmas, SUPPLIERS), ['ART', 'BLO'], '过半数店都填了的才默认带上，编码不分大小写')
assert.deepEqual(defaultSupplierCodes(holiday({}), SUPPLIERS), [], '没有店填过时留空')
assert.equal(defaultDueDate('2027-01-04', '2027-01-22'), '2027-01-11', '默认给一周')
assert.equal(defaultDueDate('2027-01-18', '2027-01-22'), '2027-01-22', '不超过窗口最后一天')

const created = createTaskForm(options)
assert.deepEqual(created, {
  cardType: 1,
  supplierCodes: ['ART', 'BLO'],
  supplierStores: {},
  dueDate: '2027-01-11',
  storeCodes: ['1002', '1004', '1022'],
  message: '',
}, '默认选开放中的节日和全部有店长账号的店')

const taken = createTaskForm({ ...options, holidays: [{ ...christmas, activeTaskGuid: 't1' }, ...options.holidays.slice(1)] })
assert.equal(taken.cardType, null, '已有进行中的任务时不能再发一个')
assert.equal(findFormGap(taken), 'holiday')

assert.deepEqual(visibleHolidays(options).map((item) => item.cardType), [1, 2, 4], '没开放的只列最近两个')

const switched = applyHoliday({ ...created, message: 'hi', storeCodes: ['1004'] }, options.holidays[1], options)
assert.deepEqual([switched.cardType, switched.supplierCodes, switched.dueDate], [2, [], '2027-01-11'])
assert.deepEqual([switched.message, switched.storeCodes], ['hi', ['1004']], '换节日保留分店和给店长的话')

assert.equal(findFormGap(created), null)
assert.equal(findFormGap({ ...created, supplierCodes: [] }), 'suppliers')
assert.equal(findFormGap({ ...created, dueDate: '' }), 'dueDate')
assert.equal(findFormGap({ ...created, storeCodes: [] }), 'stores')

assert.deepEqual(buildSavePayload({ ...created, cardType: 1, message: '  ', storeCodes: ['1022', '1002'] }), {
  cardType: 1,
  dueDate: '2027-01-11',
  message: null,
  localSupplierCodes: ['ART', 'BLO'],
  storeCodes: ['1002', '1022'],
  supplierStores: [],
}, '空白的话按没写处理，分店按编码顺序提交')

// ───────── 分店状态与人数预估 ─────────

const choices = buildStoreChoices(options, created, null)
assert.deepEqual(
  choices.map((choice) => [choice.storeCode, choice.state]),
  [['1026', 'blocked'], ['1022', 'noPush'], ['1002', 'filled'], ['1004', 'ready']],
  '发不了的最前，其次收不到推送的，其余按编码',
)
assert.deepEqual(summarizeSelection(choices, created.storeCodes, null), { selected: 3, filled: 1, popup: 2, notify: 2 })
assert.equal(
  buildStoreChoices(options, { ...created, supplierCodes: ['ART', 'BLO', 'OCE'] }, null).find((item) => item.storeCode === '1002')?.state,
  'ready',
  '多加一家供应商后，之前填完的店又变成没填完',
)
assert.equal(
  buildStoreChoices(options, { ...created, supplierCodes: [] }, null).some((item) => item.state === 'filled'),
  false,
  '没选供应商时谁都不算填完',
)

// ───────── 修改任务 ─────────

const editOptions = includeTaskEntries(options, task)
assert.equal(includeTaskEntries(options, null), options)
assert.ok(editOptions.suppliers.some((supplier) => supplier.localSupplierCode === 'OLD'), '停用的供应商仍显示')
assert.ok(editOptions.stores.some((store) => store.storeCode === '1099'), '停用的分店仍显示')
assert.equal(editOptions.stores.filter((store) => store.storeCode === '1002').length, 1, '已有的不重复')

const editing = editTaskForm(task)
assert.deepEqual(editing.storeCodes, ['1026', '1099', '1002'])
assert.equal(editing.dueDate, '2027-01-02', '已过期的截止日期原样带出')

const editChoices = buildStoreChoices(editOptions, editing, task)
assert.equal(editChoices.find((item) => item.storeCode === '1026')?.state, 'unreachable', '任务里的店没了店长账号仍可保留，但标明通知不到')
assert.equal(summarizeSelection(editChoices, editing.storeCodes, task).notify, 1, '原来填完、现在又没填完的店会收到通知')
assert.equal(
  summarizeSelection(editChoices, [...editing.storeCodes, '1004'], task).notify,
  2,
  '新加的店会收到通知，原来就没填完的店不重复打扰',
)

// ───────── 供应商只指定给部分分店 ─────────

const scoped = { ...created, cardType: 1 as const, supplierCodes: ['ART', 'BLO', 'OCE'], supplierStores: { OCE: ['1022', '1004', '1099'] } }
assert.equal(assignedStores(scoped, 'ART'), null, '没指定 = 所有分店')
assert.deepEqual(assignedStores(scoped, 'OCE'), ['1004', '1022'], '只算任务里选中的分店')
assert.deepEqual(buildSavePayload(scoped).supplierStores, [{ localSupplierCode: 'OCE', storeCodes: ['1004', '1022'] }])
assert.deepEqual(buildSavePayload({ ...scoped, supplierCodes: ['ART'] }).supplierStores, [], '去掉的供应商不再提交')
assert.equal(
  buildStoreChoices(options, scoped, null).find((item) => item.storeCode === '1002')?.state,
  'filled',
  'Oceana 没指定给 1002，它填完另外两家就算完成',
)
assert.equal(findFormGap(scoped), null)
assert.equal(findFormGap({ ...scoped, supplierStores: { OCE: [] } }), 'supplierStores', '选了指定分店却没挑，不能当成所有分店')
assert.equal(findFormGap({ ...scoped, supplierStores: { OCE: ['1099'] } }), 'supplierStores', '指定的店都不在任务里')
assert.equal(findFormGap({ ...scoped, supplierCodes: ['OCE'] }), 'idleStores', '1002 一家供应商都不用填')

const running: SeasonalCardTaskDetail = {
  ...task,
  suppliers: SUPPLIERS.slice(0, 2).map((supplier) => ({ ...supplier, storeCodes: null })),
  stores: [
    storeRow({ storeCode: '1002', isCompleted: true, suppliers: SUPPLIERS.slice(0, 2).map((item) => ({ ...item, isDone: true, totalQuantity: 1 })) }),
    ...['1004', '1022'].map((storeCode) =>
      storeRow({ storeCode, suppliers: SUPPLIERS.slice(0, 2).map((item) => ({ ...item, isDone: false, totalQuantity: null })) }),
    ),
  ],
}
const runningForm = { ...editTaskForm(running), supplierCodes: ['ART', 'BLO', 'OCE'] }
const notifyCount = (form: typeof runningForm) =>
  summarizeSelection(buildStoreChoices(options, form, running), form.storeCodes, running).notify
assert.equal(notifyCount({ ...runningForm, supplierStores: { OCE: ['1004'] } }), 1, '专门指定给没填完的店：只通知这一家')
assert.equal(notifyCount(runningForm), 1, '所有店都加：只通知原来已经填完的店')
assert.equal(notifyCount({ ...runningForm, supplierCodes: ['ART', 'BLO'] }), 0, '没有新要求就不通知')
assert.deepEqual(
  editTaskForm({ ...running, suppliers: [{ ...SUPPLIERS[0], storeCodes: null }, { ...SUPPLIERS[2], storeCodes: ['1004'] }] }).supplierStores,
  { OCE: ['1004'] },
  '修改时带出原来指定的分店',
)

// ───────── 进度 ─────────

const closed = { ...task, taskGuid: 't2', status: 'Closed' as const }
assert.equal(pickTask([closed, task], null)?.taskGuid, 't1', '默认看进行中的任务')
assert.equal(pickTask([closed, task], 't2')?.taskGuid, 't2')
assert.equal(pickTask([closed], null)?.taskGuid, 't2', '没有进行中的就看最近一个')
assert.equal(pickTask([], null), null)

assert.equal(isTaskOpen(task), true)
assert.equal(isTaskOpen(closed), false)
assert.equal(isTaskOpen({ status: 'Active', isWindowOpen: false }), false, '填报窗口关了就不能再催办和修改')

assert.equal(filterTaskStores(task.stores, 'all').length, 3)
assert.deepEqual(filterTaskStores(task.stores, 'pending').map((row) => row.storeCode), ['1026', '1099'])
assert.deepEqual(filterTaskStores(task.stores, 'completed').map((row) => row.storeCode), ['1002'])

assert.deepEqual(progressWidths({ storeCount: 20, completedStoreCount: 10, partialStoreCount: 5 }), { completed: 50, partial: 25 })
assert.deepEqual(progressWidths({ storeCount: 0, completedStoreCount: 0, partialStoreCount: 0 }), { completed: 0, partial: 0 })

// ───────── 错误分类 ─────────

const businessError = (errorCode: string) => ({ status: 200, payload: { success: false, errorCode } })
assert.equal(classifyTaskError({ status: 403 }), 'forbidden')
assert.equal(classifyTaskError(businessError('TASK_ALREADY_ACTIVE')), 'alreadyActive')
assert.equal(classifyTaskError(businessError('STORE_WITHOUT_MANAGER')), 'storeWithoutManager')
assert.equal(classifyTaskError(businessError('SOMETHING_NEW')), 'failed')
assert.equal(classifyTaskError(new Error('network')), 'failed')
assert.equal(isStaleTaskError('alreadyActive'), true, '别人已经发过：关掉抽屉重新加载')
assert.equal(isStaleTaskError('storeWithoutManager'), false, '能改好的错误保留抽屉里的内容')
assert.equal(isStaleTaskError('failed'), false)

console.log('taskLogic.test: ok')
