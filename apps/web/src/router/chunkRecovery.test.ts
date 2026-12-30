import { registerChunkPreloadRecovery } from './chunkRecovery'

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message)
  }
}

const ORIGIN = 'https://web.test'
const PAGE_CHUNK = `${ORIGIN}/assets/index-PageChunk.js`
const ICON_CHUNK = `${ORIGIN}/assets/FileSearchOutlined-SameHash.js`
const REMOVED_CHUNK = `${ORIGIN}/assets/index-Removed.js`

interface Scenario {
  /** 浏览器 HTTP 缓存：地址 -> 状态码（坏缓存就是 404） */
  cache: Map<string, number>
  /** 服务器上真实存在的文件 */
  server: Set<string>
  /** 当前页面里 Vite 预加载插入的 <link> */
  links: string[]
  /** 让网络请求永远不返回，模拟断网 / 卡死 */
  hang?: boolean
  storage?: Map<string, string>
}

function setup(scenario: Scenario) {
  const storage = scenario.storage ?? new Map<string, string>()
  const listeners: ((event: Event) => void)[] = []
  const networkRequests: string[] = []
  // 记录刷新那一刻的缓存状态：必须先修好缓存再刷新，顺序反了刷新后仍会命中坏缓存。
  const reloads: Map<string, number>[] = []

  const location = {
    origin: ORIGIN,
    href: `${ORIGIN}/shop/local-supplier-invoices`,
    pathname: '/shop/local-supplier-invoices',
    reload: () => {
      reloads.push(new Map(scenario.cache))
    },
  }
  const fakeWindow = {
    addEventListener: (type: string, listener: (event: Event) => void) => {
      if (type === 'vite:preloadError') listeners.push(listener)
    },
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
    },
    location,
  }
  const fakeDocument = {
    querySelectorAll: () => scenario.links.map((href) => ({ href })),
  }
  const fakeFetch = async (input: string, init?: RequestInit) => {
    const cached = scenario.cache.get(input)
    let status = cached
    // force-cache 命中任何已缓存的响应（包括 404）；reload 一定访问服务器并覆盖缓存。
    if (init?.cache === 'reload' || cached === undefined) {
      networkRequests.push(input)
      if (scenario.hang) return new Promise<Response>(() => undefined)
      status = scenario.server.has(input) ? 200 : 404
      scenario.cache.set(input, status)
    }
    return { ok: status === 200, status, arrayBuffer: async () => new ArrayBuffer(0) } as Response
  }

  Object.assign(globalThis, { window: fakeWindow, document: fakeDocument, fetch: fakeFetch })
  registerChunkPreloadRecovery()

  return {
    storage,
    networkRequests,
    reloads,
    fail(chunkUrl: string) {
      const event = new Event('vite:preloadError', { cancelable: true }) as Event & { payload?: unknown }
      event.payload = new TypeError(`Failed to fetch dynamically imported module: ${chunkUrl}`)
      listeners.forEach((listener) => listener(event))
      return event.defaultPrevented
    },
  }
}

async function waitFor(condition: () => boolean, timeoutMs = 1000) {
  const startedAt = Date.now()
  while (!condition() && Date.now() - startedAt < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  return condition()
}

// 线上事故重现：共享图标分包的 404 被浏览器按 immutable 缓存，文件后来又以同名上线。
{
  const scenario: Scenario = {
    cache: new Map([[PAGE_CHUNK, 200], [ICON_CHUNK, 404]]),
    server: new Set([PAGE_CHUNK, ICON_CHUNK]),
    links: [PAGE_CHUNK, ICON_CHUNK],
  }
  const page = setup(scenario)

  assert(page.fail(PAGE_CHUNK), '首次预加载失败必须同步拦截，避免先抛给错误边界')
  assert(await waitFor(() => page.reloads.length > 0), '修复缓存后必须自动刷新一次')
  assert(page.reloads[0].get(ICON_CHUNK) === 200, '刷新之前必须已用服务器的正常文件覆盖缓存里的 404')
  assert(
    page.networkRequests.length === 1 && page.networkRequests[0] === ICON_CHUNK,
    '只重新下载坏掉的文件，缓存正常的分包不应重复下载',
  )
}

// 五分钟内第二次失败不再自动刷新，但仍要修缓存，这样用户点「刷新」才有用。
{
  const scenario: Scenario = {
    cache: new Map([[PAGE_CHUNK, 200], [ICON_CHUNK, 404]]),
    server: new Set([PAGE_CHUNK, ICON_CHUNK]),
    links: [PAGE_CHUNK, ICON_CHUNK],
    storage: new Map([['hb-web:chunk-reload-at', String(Date.now())]]),
  }
  const page = setup(scenario)

  assert(!page.fail(PAGE_CHUNK), '限流窗口内必须把错误继续抛给路由错误边界')
  assert(await waitFor(() => scenario.cache.get(ICON_CHUNK) === 200), '限流窗口内也必须修复坏缓存')
  assert(page.reloads.length === 0, '限流窗口内不得再次自动刷新')
}

// 旧标签页：文件在服务器上确实已删除，重取仍失败，保持原来的「自动刷新拿新版本」行为。
{
  const page = setup({ cache: new Map(), server: new Set([PAGE_CHUNK]), links: [] })

  assert(page.fail(REMOVED_CHUNK), '旧版本分包失败仍应拦截并刷新')
  assert(await waitFor(() => page.reloads.length === 1), '旧版本分包失败仍应自动刷新一次')
  assert(page.networkRequests.includes(REMOVED_CHUNK), '没有 <link> 时应从报错信息里取出分包地址')
}

// 外站资源不归本站管，不能顺手请求。
{
  const external = 'https://cdn.other.test/assets/lib.js'
  const page = setup({ cache: new Map(), server: new Set([PAGE_CHUNK]), links: [external, PAGE_CHUNK] })

  page.fail(PAGE_CHUNK)
  assert(await waitFor(() => page.reloads.length === 1), '存在外站资源时仍应自动刷新')
  assert(!page.networkRequests.includes(external), '不得请求外站资源')
}

// 网络卡死时修复不能拖住自动刷新。
{
  const originalSetTimeout = globalThis.setTimeout
  // 把修复超时压缩到立即触发，避免测试真等几秒。
  globalThis.setTimeout = ((handler: () => void, ms?: number) =>
    originalSetTimeout(handler, ms && ms >= 1000 ? 0 : ms)) as typeof setTimeout
  const page = setup({
    cache: new Map([[ICON_CHUNK, 404]]),
    server: new Set([ICON_CHUNK]),
    links: [ICON_CHUNK],
    hang: true,
  })

  page.fail(PAGE_CHUNK)
  const reloaded = await waitFor(() => page.reloads.length === 1, 500)
  globalThis.setTimeout = originalSetTimeout
  assert(reloaded, '修复超时后仍必须自动刷新')
}

console.log('chunkRecovery.test: ok')
