import assert from 'node:assert/strict'
import { useRef } from 'react'

import { fakeInventoryApi, mount, ok, settle } from './hookHarness.fixture'
import type { StoreInventoryTab } from './logic'

// 盘点、自用和损耗、预测校验三个页签什么时候发请求。
// 最要紧的是没启用库存的店和原来完全一样：新接口一个都不发；启用了的，也只发正在看的那个页签的。

// i18n 一加载就读 localStorage，要先放好再引入页面代码。
Object.defineProperty(globalThis, 'localStorage', { value: { getItem: (key: string) => (key === 'lang' ? 'zh' : null), setItem: () => {} }, configurable: true })
const { useStoreInventoryStores } = await import('../../../hooks/useStoreInventoryStores')
const { useAuthStore } = await import('../../../store/auth')
const { P } = await import('../../../types/permissions')
const { buildAccess } = await import('../../../utils/access')
const { DEFAULT_ADJUSTMENT_FILTERS } = await import('./adjustments/filters')
const { useAdjustments } = await import('./adjustments/useAdjustments')
const { DEFAULT_FORECAST_FILTERS } = await import('./forecastCheck/filters')
const { useForecastCheck } = await import('./forecastCheck/useForecastCheck')
const { DEFAULT_STOCKTAKE_FILTERS } = await import('./stocktake/filters')
const { useCountDetail } = await import('./stocktake/useCountDetail')
const { useStocktake } = await import('./stocktake/useStocktake')

const TODAY = '2027-01-28'
let enabledStores: string[] = []
const api = fakeInventoryApi(({ path, query }) => {
  switch (path) {
    case 'settings/stores':
      return ok({ canManage: true, stores: ['1013', '1020'].map((storeCode) => ({ storeCode, storeName: storeCode, isEnabled: enabledStores.includes(storeCode) })) })
    case 'adjustments/summary':
      return ok({ rows: [] })
    case 'stocktake/overview':
    case 'forecast-check':
      return ok({ storeCode: query.storeCode, comparedCount: 0 })
    default:
      return ok({ items: [], total: 0, page: 1, pageSize: 20 })
  }
})

interface Showing {
  tab: StoreInventoryTab
  /** false = 切到别的页面，本页藏起来了 */
  active?: boolean
  /** 点了刷新、刚作废或登记过 */
  version?: number
}
interface TabProps {
  storeCode: string
  version: number
  active: boolean
}
const Stocktake = (props: TabProps) => {
  useStocktake({ ...props, today: TODAY, filters: DEFAULT_STOCKTAKE_FILTERS })
  return null
}
const Adjustments = (props: TabProps) => {
  useAdjustments({ ...props, today: TODAY, filters: DEFAULT_ADJUSTMENT_FILTERS, allStores: false })
  return null
}
const Forecast = (props: TabProps) => {
  useForecastCheck({ ...props, filters: DEFAULT_FORECAST_FILTERS })
  return null
}
const noop = () => {}
/** 和真页面一样接线（真页面有没有这样接，sourceContract.test.ts 看着）：启用了的店才有页签，页签只在轮到它、页面也在前台时取数。 */
function Page(showing: Showing) {
  const store = useStoreInventoryStores().enabledStores[0]
  useCountDetail(null, noop)
  return store ? <Tabs storeCode={store.storeCode} {...showing} /> : null
}
function Tabs({ storeCode, tab, active = true, version = 0 }: Showing & { storeCode: string }) {
  // antd 的页签第一次点开才挂上，之后一直留着。
  const opened = useRef(new Set<StoreInventoryTab>())
  opened.current.add(tab)
  const propsOf = (name: StoreInventoryTab) => ({ storeCode, version, active: active && tab === name })
  return (
    <>
      {opened.current.has('stocktake') ? <Stocktake {...propsOf('stocktake')} /> : null}
      {opened.current.has('adjustments') ? <Adjustments {...propsOf('adjustments')} /> : null}
      {opened.current.has('forecast') ? <Forecast {...propsOf('forecast')} /> : null}
    </>
  )
}

function signIn(userGUID: string, permissions: string[], enabled: string[]) {
  enabledStores = enabled
  const currentUser = { userGUID, username: userGUID, email: '', permissions, exactPermissions: permissions, roleNames: ['StoreManager'], storeNames: [] }
  useAuthStore.setState({ currentUser, access: buildAccess(currentUser) })
}
const root = mount(<Page tab="stocks" />)
/** 切成这样之后，新发了哪些请求。 */
const show = async (showing: Showing) => {
  root.render(<Page {...showing} />)
  await settle()
  assert.ok(api.sent.every(({ path, query }) => path === 'settings/stores' || query.storeCode === '1013'), '只问正在看的这家店')
  return api.take().sort()
}
const TABS: StoreInventoryTab[] = ['stocks', 'stocktake', 'receipts', 'adjustments', 'forecast']
const STOCKTAKE = ['GET stocktake/counts', 'GET stocktake/overview']
const ADJUSTMENTS = ['GET adjustments', 'GET adjustments/summary']
const FORECAST = ['GET forecast-check']

try {
  await settle()
  assert.deepEqual(api.take(), [], '没登录、没有查看库存权限的账号，一个都不发')

  signIn('no-store', [P.Inventory.View, P.Inventory.Count, P.Inventory.Adjust, P.Inventory.Manage], [])
  for (const [index, tab] of TABS.entries()) {
    assert.deepEqual(await show({ tab, version: index }), index === 0 ? ['GET settings/stores'] : [], `一家店都没启用：${tab} 页签不发新接口`)
  }

  await show({ tab: 'stocks' })
  signIn('one-store', [P.Inventory.View, P.Inventory.Manage], ['1013'])
  assert.deepEqual(await show({ tab: 'stocks' }), ['GET settings/stores'], '还在看「库存」，别的页签先不取')
  assert.deepEqual(await show({ tab: 'receipts' }), [])
  assert.deepEqual(await show({ tab: 'stocktake' }), STOCKTAKE)
  assert.deepEqual(await show({ tab: 'adjustments' }), ADJUSTMENTS)
  assert.deepEqual(await show({ tab: 'forecast' }), FORECAST)

  assert.deepEqual(await show({ tab: 'adjustments' }), [], '取过的切回来不重复取')
  assert.deepEqual(await show({ tab: 'stocktake' }), STOCKTAKE, '盘点例外：提交过的单，差异以后还会变，每次切回来都取一份新的')

  // 点刷新、作废了一张单：正在看的马上换，别的等切过去再换。
  assert.deepEqual(await show({ tab: 'adjustments', version: 1 }), ADJUSTMENTS)
  assert.deepEqual(await show({ tab: 'forecast', version: 1 }), FORECAST)

  // 切到别的页面：藏着的时候不发；回来时外面的 version 也会加 1，只取正在看的页签。
  assert.deepEqual(await show({ tab: 'adjustments', active: false, version: 1 }), [])
  assert.deepEqual(await show({ tab: 'adjustments', active: false, version: 2 }), [])
  assert.deepEqual(await show({ tab: 'adjustments', version: 2 }), ADJUSTMENTS)
} finally {
  root.unmount()
  api.restore()
}

console.log('storeInventory tabRequests.test: ok')
