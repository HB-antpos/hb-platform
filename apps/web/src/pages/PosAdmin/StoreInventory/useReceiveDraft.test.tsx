import assert from 'node:assert/strict'
import type { ReactElement } from 'react'
import { createRoot } from 'react-dom/client'

import type { ReceiptDetail, ReceiptLine } from '../../../types/storeInventory'
import { useReceiveDraft, type ReceiptTarget, type ReceiveForm } from './useReceiveDraft'

// 核对实收：没改过的行不交、由接口按单据入，所以入库必须带着核对时的那一版；单据在别处变过时一行都不入，
// 重新取来再核对，没变的格子留着填过的。用真实 React 调度执行（Web 没有 jsdom，做法见 listStockHooks.test.tsx）。

const settle = async () => {
  for (let turn = 0; turn < 12; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve))
}

const line = (lineGuid: string, quantity: number): ReceiptLine => ({
  lineGuid, state: 'ready', productCode: `P-${lineGuid}`, documentQuantity: quantity, receivedQuantity: 0, remainingQuantity: quantity, children: [],
})
const detailOf = (documentGuid: string, version: string, lines: ReceiptLine[]) =>
  ({ document: { documentType: 'invoice', documentGuid }, storeCode: '1013', version, lines }) as ReceiptDetail

// ---- 假接口：只认最新的那一版 ----
let current = detailOf('D1', 'v1', [line('mug', 24), line('card', 60)])
let busy = false
const requests: { path: string; body?: { version?: string; lines?: unknown[] } }[] = []
const originalFetch = globalThis.fetch
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = String(input).replace('/api/react/v1/store-inventory/receipts/invoice/', '')
  const body = init?.body ? JSON.parse(String(init.body)) : undefined
  requests.push(body ? { path, body } : { path })
  const reply = (status: number, content: object) =>
    new Response(JSON.stringify(content), { status, headers: { 'Content-Type': 'application/json' } })
  if (!body) return reply(200, { success: true, data: { ...current, document: { ...current.document, documentGuid: path } } })
  if (busy) return reply(409, { success: false, errorCode: 'INVENTORY_BUSY', message: '库存正在更新' })
  if (body.version !== current.version) return reply(409, { success: false, errorCode: 'DOCUMENT_CHANGED', message: '核对之后这张单有变化' })
  return reply(200, { success: true, data: { status: 'received', lineCount: 2, quantity: 84 } })
}) as typeof fetch

let form!: ReceiveForm
let changes = 0
const onChangedElsewhere = () => { changes += 1 }
function Harness({ target }: { target: ReceiptTarget | null }) {
  form = useReceiveDraft(target, onChangedElsewhere)
  return null
}
function mount(element: ReactElement) {
  const noop = () => {}
  const eventTarget = { addEventListener: noop, removeEventListener: noop }
  const container = { ...eventTarget, nodeType: 1, tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', textContent: '', ownerDocument: eventTarget }
  const root = createRoot(container as unknown as HTMLElement)
  root.render(element)
  return root
}
const open = (documentGuid: string): ReceiptTarget => ({ documentType: 'invoice', documentGuid })
const errorCodeOf = (error: unknown) => (error as { payload?: { errorCode?: string } }).payload?.errorCode
const submitFails = async (errorCode: string) => {
  await assert.rejects(form.submit(form.detail!), (error: unknown) => errorCodeOf(error) === errorCode)
  await settle()
}

Reflect.set(globalThis, 'window', { HTMLIFrameElement: class {} })
const root = mount(<Harness target={null} />)
try {
  await settle()
  assert.deepEqual([requests, form.detail, form.draft], [[], null, {}], '没打开时不请求')

  const first = open('D1')
  root.render(<Harness target={first} />)
  await settle()
  assert.deepEqual(form.draft, { mug: 24, card: 60 })
  form.fill({ mug: 20 })
  form.fill({ card: 50 })
  await settle()

  // 库存正忙：单据没变，填好的留着，再点一次就行。
  busy = true
  requests.length = 0
  await submitFails('INVENTORY_BUSY')
  assert.deepEqual([requests.length, changes, form.draft], [1, 0, { mug: 20, card: 50 }])
  busy = false

  // 核对到一半，别人把贺卡改成 48、又加了一行：一行都不入，重新取来接着核对。
  current = detailOf('D1', 'v2', [line('mug', 24), line('card', 48), line('pen', 6)])
  requests.length = 0
  await submitFails('DOCUMENT_CHANGED')
  assert.deepEqual(requests, [
    { path: 'D1/receive', body: { version: 'v1', lines: [{ lineGuid: 'mug', quantity: 20 }, { lineGuid: 'card', quantity: 50 }] } },
    { path: 'D1' },
  ])
  assert.deepEqual([changes, form.draft], [1, { mug: 20, card: 48, pen: 6 }], '没变的留着填过的，变了的换成新的数')
  requests.length = 0
  assert.equal((await form.submit(form.detail!)).status, 'received')
  assert.deepEqual(requests, [{ path: 'D1/receive', body: { version: 'v2', lines: [{ lineGuid: 'mug', quantity: 20 }] } }])

  // 关上之后内容留着（收起的动画里不能先空掉）；再打开同一张，重新取、从单据上的数开始。
  root.render(<Harness target={null} />)
  await settle()
  assert.equal(form.detail?.version, 'v2')
  requests.length = 0
  root.render(<Harness target={open('D1')} />)
  await settle()
  assert.deepEqual([requests, form.draft], [[{ path: 'D1' }], { mug: 24, card: 48, pen: 6 }])

  // 换一张单：新的取到之前不显示上一张的。
  form.fill({ mug: 1 })
  root.render(<Harness target={open('D2')} />)
  const shown: (string | undefined)[] = []
  for (let turn = 0; turn < 12; turn += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve))
    if (requests[requests.length - 1].path === 'D2') shown.push(form.detail?.document.documentGuid)
  }
  assert.deepEqual([...new Set(shown)], [undefined, 'D2'])
  assert.equal(form.draft.mug, 24)
} finally {
  root.unmount()
  globalThis.fetch = originalFetch
  Reflect.deleteProperty(globalThis, 'window')
}

console.log('storeInventory useReceiveDraft.test: ok')
