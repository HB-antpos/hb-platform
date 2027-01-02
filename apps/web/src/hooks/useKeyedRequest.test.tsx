import assert from 'node:assert/strict'
import { createRoot } from 'react-dom/client'

import { useKeyedRequest, type KeyedRequestState } from './useKeyedRequest'

// 按「查询键」取数：换键、换回来、隐藏再显示、失败重试、取的途中键变空。用真实 React 调度执行（Web 没有 jsdom）。

Reflect.set(globalThis, 'window', { HTMLIFrameElement: class {} })
const settle = async () => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve))
}
const noop = () => undefined
const events = { addEventListener: noop, removeEventListener: noop }

/** 发出去的请求，由测试决定什么时候、怎么返回。 */
const requests: { key: string; signal: AbortSignal; resolve: (value: string) => void; reject: (error: unknown) => void }[] = []
const load = (key: string) => (signal: AbortSignal) =>
  new Promise<string>((resolve, reject) => requests.push({ key, signal, resolve, reject }))

let state!: KeyedRequestState<string>
/** 每渲染一次记一笔 loading，用来看「第一帧」：切回来、重新有键的那一帧 loading 就该是 true，不能晚一帧。 */
const frames: boolean[] = []
function Harness({ name, enabled }: { name: string | null; enabled: boolean }) {
  state = useKeyedRequest(name, load(name ?? ''), enabled)
  frames.push(state.loading)
  return null
}
const root = createRoot({
  ...events, nodeType: 1, tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', textContent: '', ownerDocument: events,
} as unknown as HTMLElement)
const show = async (name: string | null, enabled = true) => {
  root.render(<Harness name={name} enabled={enabled} />)
  await settle()
}
/** 换一次条件，回报换过去的第一帧是不是加载中。 */
const firstFrame = async (name: string | null, enabled = true) => {
  frames.length = 0
  await show(name, enabled)
  return frames[0]
}
const sent = () => requests.map((request) => request.key)
const view = () => [state.data, state.loading]

await show(null)
await show('1013', false)
assert.deepEqual([sent(), view()], [[], [null, false]], '没有键、页面藏着时不请求')

await show('1013')
assert.deepEqual([sent(), view()], [['1013'], [null, true]])
requests[0].resolve('1013 的数')
await settle()
assert.deepEqual(view(), ['1013 的数', false])

// 藏起来再显示：同一个键取过就不再取。
await show('1013', false)
await show('1013')
assert.deepEqual([sent(), view()], [['1013'], ['1013 的数', false]])

// 换到 1020，没等到结果又换回 1013：要重新取，不能一直停在加载中；1020 晚到的结果不能盖上来。
await show('1020')
assert.deepEqual([sent(), view()], [['1013', '1020'], ['1013 的数', true]], '新的没到之前留着旧的')
await show('1013')
assert.deepEqual(sent(), ['1013', '1020', '1013'])
assert.equal(requests[1].signal.aborted, true)
requests[1].resolve('1020 的数')
await settle()
assert.deepEqual(view(), ['1013 的数', true])
requests[2].resolve('1013 的新数')
await settle()
assert.deepEqual(view(), ['1013 的新数', false])

// 取的途中藏起来：中止，回来接着取。藏着是「暂停」：这个键的数还欠着，loading 不放下，回来第一帧还是 true。
await show('1020')
await show('1020', false)
assert.equal(requests[3].signal.aborted, true)
assert.deepEqual(view(), ['1013 的新数', true], '藏着的时候不放下 loading')
assert.equal(await firstFrame('1020'), true, '切回来第一帧 loading 就是 true')
assert.equal(requests.length, 5)

// 失败：不留旧数，重试能恢复。
requests[4].reject(new Error('boom'))
await settle()
assert.deepEqual([state.data, state.loading, (state.error as Error).message], [null, false, 'boom'])
state.reload()
await settle()
assert.deepEqual([state.error, state.loading], [null, true])
requests[5].resolve('1020 的数')
await settle()
assert.deepEqual(view(), ['1020 的数', false])

// 取的途中键变空（筛选清到一家店都不剩、列表变成 0 行）：这是「不取了」，不是暂停。
// 在路上的那次中止，loading 要放下，已有的数不丢；被中止的那次晚到不能盖上来，这时点重试也不发请求。
await show('1013')
assert.deepEqual([sent().length, view()], [7, ['1020 的数', true]])
await show(null)
assert.equal(requests[6].signal.aborted, true)
assert.deepEqual(view(), ['1020 的数', false], '键变空后不能一直停在加载中')
requests[6].resolve('1013 晚到的数')
state.reload()
await settle()
assert.deepEqual([sent().length, view()], [7, ['1020 的数', false]])

// 重新有键：没取完的照旧重新取，第一帧 loading 就是 true（不等 effect 再置一次）。
assert.equal(await firstFrame('1013'), true, '重新有键的第一帧 loading 就是 true')
assert.deepEqual([sent().length, view()], [8, ['1020 的数', true]])
requests[7].resolve('1013 的数')
await settle()
assert.deepEqual(view(), ['1013 的数', false])

// 取完了再变空、再回到同一个键：不重新取，数还在。
await show(null)
assert.deepEqual(view(), ['1013 的数', false])
assert.equal(await firstFrame('1013'), false)
assert.deepEqual([sent().length, view()], [8, ['1013 的数', false]])

// 抽屉那种用法：关上时键变空、同时被停用。取的途中关上也要放下 loading，再打开重新取。
await show('1020')
await show(null, false)
assert.equal(requests[8].signal.aborted, true)
assert.deepEqual(view(), ['1013 的数', false], '关上的抽屉不能一直停在加载中')
// 真实的中止是以失败回来的：这次晚到的失败不能清掉已有的数，也不能报成错误。
requests[8].reject(new Error('canceled'))
await settle()
assert.deepEqual([state.data, state.error, state.loading], ['1013 的数', null, false], '被中止的那次失败晚到，不算数')
assert.equal(await firstFrame('1020'), true)
assert.equal(sent().length, 10)
requests[9].resolve('1020 的数')
await settle()
assert.deepEqual(view(), ['1020 的数', false])
root.unmount()
Reflect.deleteProperty(globalThis, 'window')

console.log('useKeyedRequest.test: ok')
