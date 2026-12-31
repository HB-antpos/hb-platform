import assert from 'node:assert/strict'

import { classifyTaskError } from '../pages/PosAdmin/SeasonalCardStats/taskLogic'

import {
  closeSeasonalCardTask,
  getSeasonalCardTask,
  getSeasonalCardTaskOptions,
  getSeasonalCardTasks,
  remindSeasonalCardTask,
  saveSeasonalCardTask,
} from './seasonalCardTaskService'

const BASE = '/api/react/v1/seasonal-card-remaining/admin/tasks'
const originalFetch = globalThis.fetch
const calls: { url: string; init?: RequestInit }[] = []
let body: unknown

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  calls.push({ url: String(input), init })
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}) as typeof fetch

const lastCall = () => {
  const { url, init } = calls[calls.length - 1]
  return {
    path: new URL(url, 'http://localhost').pathname,
    method: init?.method,
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
  }
}

// 线上后端不输出值为 null 的字段，造数也照样省略。
const rawTask = {
  taskGuid: 't 1',
  seasonYear: 2026,
  cardType: 1,
  dueDate: '2027-01-11',
  closesOn: '2027-01-22',
  daysLeft: 4,
  status: 'Active',
  isWindowOpen: true,
  sentAt: '2027-01-03T22:12:00Z',
  sentByName: 'Admin',
  suppliers: [{ localSupplierCode: 'ART', supplierName: 'Art Wrap' }],
  storeCount: 1,
  completedStoreCount: 0,
  partialStoreCount: 0,
  notStartedStoreCount: 1,
  stores: [
    {
      storeCode: '1013',
      storeName: 'Orion',
      isCompleted: false,
      doneSupplierCount: 0,
      suppliers: [{ localSupplierCode: 'ART', supplierName: 'Art Wrap', isDone: false }],
      totalQuantity: 0,
      totalAmount: 0,
      completedBeforeSent: false,
      completedLate: false,
      managerNames: [],
      hasPushDevice: false,
    },
  ],
}
const rawNotify = { pendingStoreCount: 1, notifiedUserCount: 2, failedUserCount: 0 }
const payload = { cardType: 1 as const, dueDate: '2027-01-11', message: null, localSupplierCodes: ['ART'], storeCodes: ['1013'], supplierStores: [] }

try {
  body = { success: true, data: [rawTask] }
  const tasks = await getSeasonalCardTasks()
  assert.deepEqual([lastCall().path, lastCall().method], [BASE, 'GET'])
  assert.deepEqual([tasks[0].message, tasks[0].closedAt, tasks[0].closedByName], [null, null, null], '后端省略的空字段补成 null')
  assert.equal(tasks[0].suppliers[0].storeCodes, null, '供应商没有指定分店 = null')

  body = { success: true, data: rawTask }
  const detail = await getSeasonalCardTask('t 1')
  assert.equal(lastCall().path, `${BASE}/t%201`, '任务号做 URL 编码')
  const [store] = detail.stores
  assert.deepEqual([store.completedAt, store.firstSeenAt, store.lastRemindedAt, store.suppliers[0].totalQuantity], [null, null, null, null])

  body = { success: true, data: { today: '2027-01-04', holidays: [{ cardType: 1, seasonYear: 2026, isOpen: true }] } }
  const options = await getSeasonalCardTaskOptions()
  assert.equal(lastCall().path, `${BASE}/options`)
  assert.deepEqual([options.holidays[0].activeTaskGuid, options.holidays[0].filledStores, options.stores], [null, [], []])

  body = { success: true, data: { task: rawTask, notify: rawNotify } }
  const saved = await saveSeasonalCardTask(null, payload)
  assert.deepEqual(lastCall(), { path: BASE, method: 'POST', body: payload }, '没有任务号 = 发送')
  assert.deepEqual(saved.notify.storesWithoutManager, [])
  await saveSeasonalCardTask('t1', payload)
  assert.deepEqual(lastCall(), { path: `${BASE}/t1`, method: 'PUT', body: payload }, '有任务号 = 修改')

  body = { success: true, data: rawNotify }
  await remindSeasonalCardTask('t1', ['1013'])
  assert.deepEqual(lastCall(), { path: `${BASE}/t1/remind`, method: 'POST', body: { storeCodes: ['1013'] } })
  await remindSeasonalCardTask('t1')
  assert.deepEqual(lastCall().body, {}, '不带分店 = 催办全部没完成的店')

  body = { success: true, data: { ...rawTask, status: 'Closed' } }
  assert.equal((await closeSeasonalCardTask('t1')).status, 'Closed')
  assert.deepEqual([lastCall().path, lastCall().method], [`${BASE}/t1/close`, 'POST'])

  // 业务错误是 HTTP 200 + success=false：必须抛出，且页面能认出错误码
  body = { success: false, message: '已经有一个进行中的任务', errorCode: 'TASK_ALREADY_ACTIVE' }
  await assert.rejects(saveSeasonalCardTask(null, payload), (error) => classifyTaskError(error) === 'alreadyActive')
} finally {
  globalThis.fetch = originalFetch
}

console.log('seasonalCardTaskService.test: ok')
