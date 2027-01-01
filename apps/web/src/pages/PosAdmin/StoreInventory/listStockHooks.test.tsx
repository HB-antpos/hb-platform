import assert from 'node:assert/strict'
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'

import type { ReceiptStatusInfo } from '../../../types/storeInventory'
import type { ReceiptRow, ReceiptStatusColumn } from './useReceiptStatusColumn'
import type { StoreStocks } from './useStoreStocks'

// 别的页面顺带用到库存的两个钩子：进货单 / 仓库订单列表的「入库状态」列，商品卡和销量分析的「当前库存」。
// 最要紧的是没启用库存的店：不出现、不请求，和没有这个功能时完全一样。
// 用真实 React 调度执行（Web 没有 jsdom，做法见 useReceiptProfileStatuses.test.tsx）；文案用真实的中文。

// i18n 一加载就读 localStorage，要先放好再引入页面代码。
Object.defineProperty(globalThis, 'localStorage', { value: { getItem: (key: string) => (key === 'lang' ? 'zh' : null), setItem: () => {} }, configurable: true })
Reflect.set(globalThis, 'window', { HTMLIFrameElement: class {} })
const { useAuthStore } = await import('../../../store/auth')
const { P } = await import('../../../types/permissions')
const { buildAccess } = await import('../../../utils/access')
const { useReceiptStatusColumn } = await import('./useReceiptStatusColumn')
const { useStoreStocks } = await import('./useStoreStocks')

const settle = async () => {
  for (let turn = 0; turn < 12; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve))
}

const requests: { path: string; body: { productCodes?: string[]; documentGuids?: string[]; documentType?: string; storeCode?: string } }[] = []
let enabledStores: string[] = []
let failing = false
const statuses = new Map<string, Partial<ReceiptStatusInfo>>()
const originalFetch = globalThis.fetch
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = String(input).replace('/api/react/v1/store-inventory/', '')
  const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  if (path.startsWith('/')) return reply(200, {})
  const body = init?.body ? JSON.parse(String(init.body)) : {}
  requests.push({ path, body })
  await new Promise<void>((resolve) => setImmediate(resolve))
  if (path === 'settings/stores') {
    return reply(200, {
      success: true,
      data: { canManage: false, stores: ['1013', '1020'].map((storeCode) => ({ storeCode, storeName: storeCode, isEnabled: enabledStores.includes(storeCode) })) },
    })
  }
  if (failing) return reply(500, { success: false, message: 'boom' })
  if (path === 'stocks/query') {
    return reply(200, {
      success: true,
      data: {
        storeCode: body.storeCode,
        enabled: true,
        salesSyncedAt: '2026-06-30T14:30:00',
        items: (body.productCodes as string[]).filter((code) => code !== 'NO-DATA').map((productCode) => ({ productCode, source: 'counted', quantity: 5 })),
      },
    })
  }
  return reply(200, {
    success: true,
    data: (body.documentGuids as string[]).filter((guid) => statuses.has(guid)).map((documentGuid) => ({ documentGuid, ...statuses.get(documentGuid) })),
  })
}) as typeof fetch

function signIn(userGUID: string, permissions: string[], enabled: string[]) {
  enabledStores = enabled
  const currentUser = { userGUID, username: userGUID, email: '', permissions, exactPermissions: permissions, roleNames: ['StoreManager'], storeNames: [] }
  useAuthStore.setState({ currentUser, access: buildAccess(currentUser) })
  requests.length = 0
}

const roots: Root[] = []
function mount(element: ReactElement) {
  const noop = () => {}
  const eventTarget = { addEventListener: noop, removeEventListener: noop }
  const container = { ...eventTarget, nodeType: 1, tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', textContent: '', ownerDocument: eventTarget }
  const root = createRoot(container as unknown as HTMLElement)
  roots.push(root)
  root.render(element)
  return root
}

let column!: ReceiptStatusColumn
const changed: string[] = []
const onChanged = (documentGuid: string) => changed.push(documentGuid)
function ColumnHarness({ rows, active }: { rows: ReceiptRow[]; active: boolean }) {
  column = useReceiptStatusColumn('invoice', rows, active, onChanged)
  return null
}
let stocks!: StoreStocks
function StocksHarness({ storeCode, codes }: { storeCode?: string; codes: string[] }) {
  stocks = useStoreStocks(storeCode, codes)
  return null
}

const textOf = (node: ReactNode) => renderToStaticMarkup(<>{node}</>).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|')
/** 找到某个子组件的元素，直接调它的属性：没有 DOM，点不了。 */
function findElement(node: ReactNode, matches: (element: ReactElement<Record<string, unknown>>) => boolean): ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) return node.map((child) => findElement(child, matches)).find(Boolean) ?? null
  if (!isValidElement<Record<string, unknown>>(node)) return null
  return matches(node) ? node : findElement(node.props.children as ReactNode, matches)
}

const invoice = (documentGuid: string, storeCode: string): ReceiptRow => ({ documentGuid, storeCode, storeName: storeCode })
const rows = [invoice('D1', '1013'), invoice('D2', '1020'), invoice('D3', '1013'), invoice('D4', '1013')]
const paths = () => requests.map((request) => request.path)

try {
  // ---- 没有库存权限：一个请求都不发 ----
  signIn('no-permission', [P.LocalPurchase.View], ['1013'])
  const first = mount(<><ColumnHarness rows={rows} active /><StocksHarness storeCode="1013" codes={['P1']} /></>)
  await settle()
  assert.deepEqual(paths(), [], '没有查看库存权限的账号不请求')
  assert.deepEqual([column.visible, column.drawer, stocks.inUse, stocks.find('P1')], [false, null, false, undefined])
  first.unmount()

  // ---- 有权限，但一家店都没启用：只问一次哪些店启用了，别的都不请求 ----
  signIn('not-enabled', [P.Inventory.View, P.Inventory.Receive], [])
  const second = mount(<><ColumnHarness rows={rows} active /><StocksHarness storeCode="1013" codes={['P1']} /></>)
  await settle()
  assert.deepEqual(paths(), ['settings/stores'])
  assert.deepEqual([column.visible, column.drawer, stocks.inUse], [false, null, false])
  second.unmount()

  // ---- 启用了 1013，没启用 1020 ----
  signIn('enabled', [P.Inventory.View, P.Inventory.Receive], ['1013'])
  statuses.set('D1', { status: 'pending', canReceive: true, canUndo: false })
  statuses.set('D3', { status: 'received', canReceive: false, canUndo: true })
  const third = mount(<ColumnHarness rows={rows} active={false} />)
  await settle()
  assert.deepEqual(paths(), ['settings/stores'], '页面被保活隐藏时不取状态')
  assert.equal(column.visible, true)
  third.render(<ColumnHarness rows={rows} active />)
  await settle()
  assert.deepEqual(requests[1], { path: 'receipts/statuses', body: { documentType: 'invoice', documentGuids: ['D1', 'D3', 'D4'] } }, '只问启用了的店的单据')
  assert.match(textOf(column.renderCell(rows[0])), /^\|待入库\|入库\|$/, '待入库带「入库」')
  assert.match(textOf(column.renderCell(rows[2])), /^\|已入库\|撤销入库\|$/, '已入库带「撤销入库」')
  assert.equal(textOf(column.renderCell(rows[1])), '|—|', '没启用的店显示「—」，不显示单据自己的状态')
  assert.equal(textOf(column.renderCell(rows[3])), '|—|', '接口没返回的单（没完成、启用之前）也是「—」')

  // 撤销成功之后：状态重新取，并告诉列表是哪一张。
  statuses.set('D3', { status: 'pending', canReceive: true, canUndo: false })
  const undo = findElement(column.renderCell(rows[2]), (element) => typeof element.props.onChanged === 'function')
  ;(undo!.props.onChanged as () => void)()
  await settle()
  assert.deepEqual(changed, ['D3'])
  assert.equal(requests.length, 3)
  assert.match(textOf(column.renderCell(rows[2])), /待入库/)

  // 列表静默刷新（单号没变）、从别的页面切回来，都要重新取。
  third.render(<ColumnHarness rows={[...rows]} active />)
  await settle()
  assert.equal(requests.length, 4)
  third.render(<ColumnHarness rows={rows} active={false} />)
  await settle()
  third.render(<ColumnHarness rows={rows} active />)
  await settle()
  assert.equal(requests.length, 5)

  // 取不到：格子里给「重试」，不弹报错。
  failing = true
  third.render(<ColumnHarness rows={[...rows]} active />)
  await settle()
  assert.equal(textOf(column.renderCell(rows[0])), '|重试|')
  failing = false
  const retry = findElement(column.renderCell(rows[0]), (element) => typeof element.props.onClick === 'function')
  ;(retry!.props.onClick as () => void)()
  await settle()
  assert.match(textOf(column.renderCell(rows[0])), /待入库/)
  third.unmount()

  // ---- 商品卡、销量分析的库存 ----
  requests.length = 0
  const fourth = mount(<StocksHarness storeCode="1013" codes={['p1', 'NO-DATA']} />)
  await settle()
  assert.deepEqual(requests, [{ path: 'stocks/query', body: { storeCode: '1013', productCodes: ['p1', 'NO-DATA'] } }], '5 分钟内不重复问哪些店启用了')
  assert.equal(stocks.find(' P1 ')?.quantity, 5, '商品编码不分大小写')
  assert.equal(stocks.find('NO-DATA'), undefined, '没有库存数据的商品')
  assert.match(stocks.asOf ?? '', /14:30$/)

  // 换到没启用的店：马上不显示，也不请求。
  fourth.render(<StocksHarness storeCode="1020" codes={['p1']} />)
  await settle()
  assert.deepEqual([stocks.inUse, stocks.find('p1'), stocks.asOf, requests.length], [false, undefined, undefined, 1])
  fourth.unmount()

  // 换到另一家启用的店：新的没到之前，不能显示上一家店的数。
  signIn('two-stores', [P.Inventory.Manage], ['1013', '1020'])
  const fifth = mount(<StocksHarness storeCode="1013" codes={['P1']} />)
  await settle()
  assert.equal(stocks.find('P1')?.quantity, 5)
  failing = true
  const shown: (number | undefined)[] = []
  fifth.render(<StocksHarness storeCode="1020" codes={['P1']} />)
  for (let turn = 0; turn < 12; turn += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve))
    if (requests[requests.length - 1]?.body.storeCode === '1020') shown.push(stocks.find('P1')?.quantity)
  }
  assert.ok(shown.length > 0 && shown.every((quantity) => quantity === undefined), `换店后还在显示上一家店的库存：${shown.join()}`)
  assert.deepEqual([stocks.failed, stocks.inUse], [true, true], '取不到只记下来，不弹报错')
} finally {
  for (const root of roots) root.unmount()
  globalThis.fetch = originalFetch
  Reflect.deleteProperty(globalThis, 'window')
}

console.log('storeInventory listStockHooks.test: ok')
