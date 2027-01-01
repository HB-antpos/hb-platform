import assert from 'node:assert/strict'
import { createRoot } from 'react-dom/client'

import { useKeyedRequest, type KeyedRequestState } from './useKeyedRequest'

// 按「查询键」取数：换键、换回来、隐藏再显示、失败重试。用真实 React 调度执行（Web 没有 jsdom）。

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
function Harness({ name, enabled }: { name: string | null; enabled: boolean }) {
  state = useKeyedRequest(name, load(name ?? ''), enabled)
  return null
}
const root = createRoot({
  ...events, nodeType: 1, tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', textContent: '', ownerDocument: events,
} as unknown as HTMLElement)
const show = async (name: string | null, enabled = true) => {
  root.render(<Harness name={name} enabled={enabled} />)
  await settle()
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

// 取的途中藏起来：中止，回来接着取。
await show('1020')
await show('1020', false)
assert.equal(requests[3].signal.aborted, true)
await show('1020')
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
root.unmount()
Reflect.deleteProperty(globalThis, 'window')

console.log('useKeyedRequest.test: ok')
