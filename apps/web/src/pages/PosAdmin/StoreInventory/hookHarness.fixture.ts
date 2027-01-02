import type { ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { STORE_INVENTORY_API_BASE } from '../../../services/storeInventoryService'

// 测试用：Web 没有 jsdom，用真实的 React 调度跑钩子。被测组件只调钩子、不画东西，所以给一个假的容器就够了。

/** 等排着的渲染、假接口的返回都处理完。 */
export async function settle(): Promise<void> {
  for (let turn = 0; turn < 12; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve))
}

export function mount(element: ReactElement): Root {
  Reflect.set(globalThis, 'window', { HTMLIFrameElement: class {} })
  const noop = () => {}
  const eventTarget = { addEventListener: noop, removeEventListener: noop }
  const container = { ...eventTarget, nodeType: 1, tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', textContent: '', ownerDocument: eventTarget }
  const root = createRoot(container as unknown as HTMLElement)
  root.render(element)
  return root
}

export interface SentRequest {
  method: string
  /** 接口前缀后面那一段，不含查询参数 */
  path: string
  query: Record<string, string>
  body?: unknown
}

interface Reply {
  status: number
  content: object
}

export const ok = (data: unknown): Reply => ({ status: 200, content: { success: true, data } })
export const refused = (errorCode: string): Reply => ({ status: 409, content: { success: false, errorCode, message: errorCode } })

/** 换掉 fetch：记下发了哪些分店库存的请求，按 respond 给的回；respond 抛错 = 没收到回音。别的接口（失败时上报日志）不算在内。 */
export function fakeInventoryApi(respond: (request: SentRequest) => Reply | Promise<Reply>) {
  const sent: SentRequest[] = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(String(input), 'http://localhost')
    if (!pathname.startsWith(`${STORE_INVENTORY_API_BASE}/`)) return new Response('{}', { status: 200 })
    const request: SentRequest = {
      method: init?.method ?? 'GET',
      path: pathname.slice(STORE_INVENTORY_API_BASE.length + 1),
      query: Object.fromEntries(searchParams),
      ...(init?.body ? { body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body } : {}),
    }
    sent.push(request)
    const { status, content } = await respond(request)
    return new Response(JSON.stringify(content), { status, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch

  return {
    sent,
    /** 取走到现在为止发出的请求，写成「GET 路径」，下一次只看新发的。 */
    take: () => sent.splice(0).map(({ method, path }) => `${method} ${path}`),
    restore: () => {
      globalThis.fetch = originalFetch
      Reflect.deleteProperty(globalThis, 'window')
    },
  }
}
