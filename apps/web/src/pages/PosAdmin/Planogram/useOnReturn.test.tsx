import assert from 'node:assert/strict'
import { createRoot } from 'react-dom/client'
import { useOnReturn } from './useOnReturn'

// 切到别的页签再切回来才执行：第一次打开不执行，切走时不执行，停在本页重新渲染也不执行。

Reflect.set(globalThis, 'window', { HTMLIFrameElement: class {} })
const settle = async () => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve))
}
const noop = () => undefined
const events = { addEventListener: noop, removeEventListener: noop }
const mountPoint = () => createRoot({ ...events, nodeType: 1, tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', textContent: '', ownerDocument: events } as unknown as HTMLElement)

const calls: string[] = []
function Harness({ active, name }: { active: boolean; name: string }) {
  useOnReturn(active, () => calls.push(name))
  return null
}

const root = mountPoint()
const show = async (active: boolean, name: string) => {
  root.render(<Harness active={active} name={name} />)
  await settle()
}
await show(true, 'open')
assert.deepEqual(calls, [], '第一次打开本来就会取数')
await show(true, 'rerender')
await show(false, 'leave')
await show(false, 'hidden')
assert.deepEqual(calls, [])
await show(true, 'back')
assert.deepEqual(calls, ['back'], '切回来执行一次，用的是最新的回调')
await show(true, 'stay')
assert.deepEqual(calls, ['back'])
await show(false, 'leave')
await show(true, 'again')
assert.deepEqual(calls, ['back', 'again'], '每次切回来都执行')
root.unmount()

const background = mountPoint()
background.render(<Harness active={false} name="background" />)
await settle()
assert.deepEqual(calls, ['back', 'again'], '在后台打开的先不执行')
background.render(<Harness active name="first look" />)
await settle()
assert.deepEqual(calls, ['back', 'again', 'first look'], '后台打开时取的数，等真正看到时可能已经旧了')
background.unmount()

console.log('useOnReturn.test: ok')
