import { reportRuntimeError } from '../utils/centerLogClient'

export const CHUNK_RELOAD_STORAGE_KEY = 'hb-web:chunk-reload-at'
export const CHUNK_RELOAD_WINDOW_MS = 5 * 60 * 1000
// 修复坏缓存最多等这么久；网络卡死时也要照常刷新。
const ASSET_REPAIR_TIMEOUT_MS = 5000

interface TimestampStorage {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
}

interface VitePreloadErrorEvent extends Event {
  payload?: unknown
}

export function claimChunkReload(storage: TimestampStorage, now = Date.now()) {
  try {
    const previousValue = storage.getItem(CHUNK_RELOAD_STORAGE_KEY)
    const previousReloadAt = previousValue === null ? Number.NaN : Number(previousValue)

    if (Number.isFinite(previousReloadAt) && now - previousReloadAt < CHUNK_RELOAD_WINDOW_MS) {
      return false
    }

    storage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(now))
    return true
  } catch {
    // sessionStorage 不可用时禁止自动刷新，避免在受限浏览器环境形成刷新循环。
    return false
  }
}

/**
 * 列出本次加载涉及的分包地址。
 * 浏览器只会报最上层分包的名字，真正坏掉的常是它下层的共享分包，
 * 所以要把 Vite 预加载时插入的 <link> 一起算上。
 */
function collectAssetUrls(payload: unknown) {
  const candidates = Array.from(
    document.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"], link[rel="stylesheet"]'),
    (link) => link.href,
  )
  const reportedUrl = payload instanceof Error ? payload.message.match(/https?:\/\/\S+\.(?:js|css)/)?.[0] : undefined
  if (reportedUrl) {
    candidates.push(reportedUrl)
  }

  return [...new Set(candidates)].filter((url) => url.startsWith(`${window.location.origin}/assets/`))
}

/**
 * 用服务器的正常文件覆盖浏览器里缓存的失败响应。
 * 分包文件名由内容决定，内容改回去时旧文件名会重新上线；如果浏览器曾把它的 404 长期缓存，
 * 普通刷新不会再问服务器，页面就会一直打不开。
 */
async function repairCachedAssetFailures(urls: string[]) {
  await Promise.all(urls.map(async (url) => {
    try {
      const cached = await fetch(url, { cache: 'force-cache' })
      // 读完响应体，浏览器才会把它完整写进缓存。
      await cached.arrayBuffer()
      if (!cached.ok) {
        const fresh = await fetch(url, { cache: 'reload' })
        await fresh.arrayBuffer()
      }
    } catch {
      // 断网等情况修不了，交给后面的刷新或错误页处理。
    }
  }))
}

export function registerChunkPreloadRecovery() {
  window.addEventListener('vite:preloadError', (rawEvent) => {
    const event = rawEvent as VitePreloadErrorEvent
    reportRuntimeError('unhandledrejection', event.payload ?? 'Vite preload failed', {
      pathname: window.location.pathname,
      runtimeBoundary: 'vite-preload-error',
    })

    // 不论这次会不会自动刷新都要修缓存，否则用户手动点「刷新」仍会命中坏缓存。
    const repaired = Promise.race([
      repairCachedAssetFailures(collectAssetUrls(event.payload)),
      new Promise<void>((resolve) => setTimeout(resolve, ASSET_REPAIR_TIMEOUT_MS)),
    ])

    let shouldReload = false
    try {
      shouldReload = claimChunkReload(window.sessionStorage)
    } catch {
      shouldReload = false
    }

    if (!shouldReload) {
      return
    }

    // 只拦截首次 Vite 预加载失败；后续失败继续抛给路由错误边界。
    event.preventDefault()
    void repaired.then(() => window.location.reload())
  })
}
