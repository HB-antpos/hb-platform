import assert from 'node:assert/strict'

import type { StocktakeStatus } from '../../../../types/storeStocktake'
import { errorCodeOf } from '../logic'
import { fakeInventoryApi, mount, ok, refused, settle } from '../hookHarness.fixture'
import { useCountDetail, type CountDetailState, type CountTarget } from './useCountDetail'

// 看一张盘点单、作废它。提交过的单，差异以后还会变，所以每次打开都重新取；
// 作废要带上看到的状态：确认的时候店里刚好提交了，不能按「还没提交」作废，换成新的看过差异再决定。

const statuses = new Map<string, StocktakeStatus>([['C1', 'in-progress'], ['C2', 'submitted']])
let busy = false
const api = fakeInventoryApi(({ method, path, body }) => {
  const countGuid = path.split('/')[2]
  const status = statuses.get(countGuid)!
  if (method === 'GET') return ok({ count: { countGuid, status }, lines: [], unclaimed: [] })
  if (busy) return refused('INVENTORY_BUSY')
  if ((body as { status: StocktakeStatus }).status !== status) return refused('COUNT_CHANGED')
  statuses.set(countGuid, 'voided')
  return ok({ countGuid, status: 'voided' })
})

let state!: CountDetailState
let changes = 0
const onChangedElsewhere = () => { changes += 1 }
function Harness({ target }: { target: CountTarget | null }) {
  state = useCountDetail(target, onChangedElsewhere)
  return null
}
const voidFails = async (errorCode: string) => {
  await assert.rejects(state.voidCount(state.detail!, '区域选错了'), (error: unknown) => errorCodeOf(error) === errorCode)
  await settle()
}

const root = mount(<Harness target={null} />)
try {
  await settle()
  assert.deepEqual([api.take(), state.detail], [[], null], '没打开时不请求')

  const first = { countGuid: 'C1' }
  root.render(<Harness target={first} />)
  await settle()
  assert.deepEqual([api.take(), state.detail?.count.status], [['GET stocktake/counts/C1'], 'in-progress'])
  root.render(<Harness target={first} />)
  await settle()
  assert.deepEqual(api.take(), [], '页面重画不重新取')

  // 关上之后内容留着，收起的动画里不能先空掉；再打开同一张，要重新取。
  root.render(<Harness target={null} />)
  await settle()
  assert.deepEqual([api.take(), state.detail?.count.countGuid], [[], 'C1'])
  root.render(<Harness target={{ countGuid: 'C1' }} />)
  await settle()
  assert.deepEqual(api.take(), ['GET stocktake/counts/C1'])

  // 库存正忙：单子没变，再点一次就行，不用重新取。
  busy = true
  await voidFails('INVENTORY_BUSY')
  assert.deepEqual([api.take(), changes], [['POST stocktake/counts/C1/void'], 0])
  busy = false

  // 要确认作废时店里刚好提交了：不作废，换成提交后的样子，外面的列表也要换。
  statuses.set('C1', 'submitted')
  await voidFails('COUNT_CHANGED')
  assert.deepEqual(api.sent[0].body, { status: 'in-progress', reason: '区域选错了' }, '带上看到的状态')
  assert.deepEqual([api.take(), changes], [['POST stocktake/counts/C1/void', 'GET stocktake/counts/C1'], 1])
  assert.equal(state.detail?.count.status, 'submitted')
  await state.voidCount(state.detail!, '区域选错了')
  assert.deepEqual(api.sent[0].body, { status: 'submitted', reason: '区域选错了' })
  assert.deepEqual([api.take(), statuses.get('C1')], [['POST stocktake/counts/C1/void'], 'voided'])

  // 换一张单：新的取到之前不显示上一张的。
  root.render(<Harness target={{ countGuid: 'C2' }} />)
  const shown: (string | undefined)[] = []
  for (let turn = 0; turn < 12; turn += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve))
    if (api.sent.length > 0) shown.push(state.detail?.count.countGuid)
  }
  assert.deepEqual([...new Set(shown)], [undefined, 'C2'])
} finally {
  root.unmount()
  api.restore()
}

console.log('storeInventory stocktake/useCountDetail.test: ok')
