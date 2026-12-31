import { RequestError } from '../../../utils/request'
import { classifyFaceImageError, createObjectUrlRegistry, type FaceImageErrorKind, type ObjectUrlApi } from '../FaceCameras/imageLogic'
import { getFaceMatchErrorCode } from './logic'

// 复核图片与登记照预览的纯逻辑（objectURL 登记表直接复用 FaceCameras/imageLogic，不复制代码）。
// 图片是敏感的生物识别信息，这里的约束（由 sourceContract / imageLogic 测试守住）：
// 1. 原图只在用户打开复核弹框 / 详情抽屉 / 「查看照片」弹框后才请求，按需逐张取，不预加载；
//    列表里只有两种缩略图（名单命中图、名单条目第 1 张参考照片），各自一页一次批量请求，见文件后半部分；
// 2. 图片字节只以 Blob → objectURL 的形式存在，关闭 / 切换 / 卸载（dispose）时一律 revoke 并清空引用；
// 3. 不写任何浏览器存储、地址栏、控制台；<img src> 永远是 objectURL，不是后端地址。

// ───────────── 复核图片错误分类 ─────────────

/** 页面上区分展示的几类失败：未配置 / 无权限 / 登录过期 / 图片已过期删除 / 图片不存在 / 其余读取失败。 */
export type ReviewImageErrorKind = 'notConfigured' | 'forbidden' | 'unauthorized' | 'gone' | 'missing' | 'failed'

/** 文案键写成字面量映射而不是模板拼接：契约测试按字面量扫描键。 */
export const REVIEW_IMAGE_ERROR_KEYS: Record<ReviewImageErrorKind, string> = {
  notConfigured: 'faceMatch.review.imageErrors.notConfigured',
  forbidden: 'faceMatch.review.imageErrors.forbidden',
  unauthorized: 'faceMatch.review.imageErrors.unauthorized',
  gone: 'faceMatch.review.imageErrors.gone',
  missing: 'faceMatch.review.imageErrors.missing',
  failed: 'faceMatch.review.imageErrors.failed',
}

/** 只看错误码与 HTTP 状态码，不读取、不返回响应体的其他内容。 */
export function classifyReviewImageError(error: unknown): ReviewImageErrorKind {
  const code = getFaceMatchErrorCode(error)
  // 后端真实错误码：私有桶未配置 / 功能未开启 → 未配置；越权（含门店范围外）→ 无权限；
  // IMAGE_GONE = 命中图或参考照片已清理或不存在；NOT_FOUND = 任务不存在或越权共用。
  // 图片存储拒绝 / 超时 / 出错、图片过大 / 格式不支持、审计写入失败都归入「读取失败」（单张失败，不影响别的图片）。
  if (code === 'FACE_MATCH_STORE_NOT_CONFIGURED' || code === 'FACE_MATCH_DISABLED') return 'notConfigured'
  if (code === 'FACE_MATCH_FORBIDDEN' || code === 'FACE_MATCH_STORE_FORBIDDEN') return 'forbidden'
  if (code === 'FACE_MATCH_IMAGE_GONE') return 'gone'
  if (code === 'FACE_MATCH_NOT_FOUND') return 'missing'
  if (error instanceof RequestError) {
    if (error.status === 403) return 'forbidden'
    if (error.status === 401) return 'unauthorized'
    if (error.status === 410) return 'gone'
    if (error.status === 404) return 'missing'
  }
  return 'failed'
}

/**
 * 名单条目「查看照片」弹框的失败文案：已清理（条目已撤回，或到期后的保留期已过）与通用读取失败用照片专用说法，
 * 其余几类（未配置 / 无权限 / 登录过期 / 不存在）沿用复核图片的文案。字面量映射，契约测试按字面量扫描键。
 */
export const ENTRY_PHOTO_ERROR_KEYS: Record<ReviewImageErrorKind, string> = {
  notConfigured: 'faceMatch.review.imageErrors.notConfigured',
  forbidden: 'faceMatch.review.imageErrors.forbidden',
  unauthorized: 'faceMatch.review.imageErrors.unauthorized',
  gone: 'faceMatch.unwelcome.photos.gone',
  missing: 'faceMatch.review.imageErrors.missing',
  failed: 'faceMatch.unwelcome.photos.failed',
}

/** 只有「读取失败」值得让用户点重试（与会话的 retryReference 口径一致）；其余失败重试结果也不会变。 */
export function isRetryableImageFailure(kind: ReviewImageErrorKind) {
  return kind === 'failed'
}

/** 这几类失败对同一任务的其余图片也必然成立，不必再逐张请求（单张被清理 / 不存在不算：其余图片可能还在）。 */
export function isSharedImageFailure(kind: ReviewImageErrorKind) {
  return kind === 'notConfigured' || kind === 'forbidden' || kind === 'unauthorized'
}

// ───────────── 复核图片会话 ─────────────

export const CAPTURE_SLOT = 'capture'

export function referenceSlot(index: number) {
  return `reference-${index}`
}

export type ReviewImageState =
  | { status: 'loading' }
  | { status: 'loaded'; url: string }
  | { status: 'error'; kind: ReviewImageErrorKind }

export type ReviewImageStates = ReadonlyMap<string, ReviewImageState>

export interface ReviewImageSession {
  /** 开始加载：先现场抓拍（没有传 fetchCapture 则跳过），再第一张参考照片（其余参考照片在切换时才取）。 */
  start: () => Promise<void>
  /** 按需加载某张参考照片；已加载 / 加载中的不重复请求。 */
  loadReference: (index: number) => Promise<void>
  /**
   * 重试某张读取失败的参考照片：只对「读取失败」（网络 / 存储 / 服务端临时错误）生效；
   * 已清理、不存在、无权限、未配置、登录过期这类重试也不会变的失败不再发请求（避免多记审计）。
   */
  retryReference: (index: number) => Promise<void>
  /** 关闭 / 切换 / 卸载：中止在途请求，revoke 全部 objectURL，清空状态，此后不再回调。 */
  dispose: () => void
  getStates: () => ReviewImageStates
}

export interface ReviewImageSessionOptions {
  referenceCount: number
  /** 现场抓拍的读取；不传表示本会话只看参考照片（例如抓拍详情抽屉里已经有自己的人脸小图，只需要名单目标图）。 */
  fetchCapture?: (signal: AbortSignal) => Promise<Blob>
  fetchReference: (index: number, signal: AbortSignal) => Promise<Blob>
  onChange: (states: ReviewImageStates) => void
  urlApi?: ObjectUrlApi
}

/**
 * 一次「复核弹框」对应一个会话。图片按需逐张请求；遇到未配置 / 无权限 / 登录过期 / 已过期这类对其余图片
 * 同样成立的失败，后续图片直接标记同样的失败，不再逐张重试。
 */
export function createReviewImageSession(options: ReviewImageSessionOptions): ReviewImageSession {
  const registry = createObjectUrlRegistry(options.urlApi)
  const controller = new AbortController()
  let disposed = false
  let states = new Map<string, ReviewImageState>()
  let sharedFailure: ReviewImageErrorKind | null = null
  const requested = new Set<string>()

  function update(slot: string, state: ReviewImageState) {
    if (disposed) return
    states = new Map(states).set(slot, state)
    options.onChange(states)
  }

  async function load(slot: string, fetcher: (signal: AbortSignal) => Promise<Blob>) {
    if (disposed || requested.has(slot)) return
    requested.add(slot)
    if (sharedFailure) {
      update(slot, { status: 'error', kind: sharedFailure })
      return
    }
    update(slot, { status: 'loading' })
    try {
      const blob = await fetcher(controller.signal)
      // 关闭后才返回的响应：registry 已 dispose，拿不到 URL，blob 随之丢弃。
      const url = registry.set(slot, blob)
      if (disposed || url === null) return
      update(slot, { status: 'loaded', url })
    } catch (error) {
      if (disposed || controller.signal.aborted) return
      const kind = classifyReviewImageError(error)
      if (isSharedImageFailure(kind)) sharedFailure = kind
      update(slot, { status: 'error', kind })
    }
  }

  function loadReference(index: number) {
    if (!Number.isInteger(index) || index < 0 || index >= options.referenceCount) return Promise.resolve()
    return load(referenceSlot(index), (signal) => options.fetchReference(index, signal))
  }

  function retryReference(index: number) {
    if (disposed || !Number.isInteger(index) || index < 0 || index >= options.referenceCount) return Promise.resolve()
    const slot = referenceSlot(index)
    const current = states.get(slot)
    // 只有已结束且是「读取失败」的槽位才允许重来；加载中 / 已加载 / 其他失败一律不重复请求。
    if (current?.status !== 'error' || current.kind !== 'failed') return Promise.resolve()
    requested.delete(slot)
    return loadReference(index)
  }

  async function start() {
    if (options.fetchCapture) await load(CAPTURE_SLOT, options.fetchCapture)
    if (options.referenceCount > 0) await loadReference(0)
  }

  return {
    start,
    loadReference,
    retryReference,
    getStates: () => states,
    dispose() {
      if (disposed) return
      disposed = true
      controller.abort()
      registry.dispose()
      states = new Map()
    },
  }
}

export type ReferenceImageSessionOptions = Omit<ReviewImageSessionOptions, 'fetchCapture'>

/**
 * 只看名单参考照片（目标图）的会话：「抓拍与比对」详情抽屉用，抽屉自己已经有人脸小图与背景图，不需要再读命中抓拍。
 * 就是不带 fetchCapture 的复核会话——开始时只取第 1 张，其余切换时才取，晚到的响应 / dispose 后的登记 / 共用失败的处理与复核弹框完全一致，
 * 不另写一份生命周期代码。读取走复核任务的参考照片接口（需 FaceMatch.Unwelcome.Review，服务端每次读取写审计）。
 */
export function createReferenceImageSession(options: ReferenceImageSessionOptions): ReviewImageSession {
  return createReviewImageSession(options)
}

// ───────────── 抓拍与比对结果的图片会话 ─────────────

// 「抓拍与比对」详情抽屉只读两张图：人脸小图 + 背景大图。约束同上：用户点「查看」打开抽屉后才请求（列表里没有任何真实照片），
// 逐张顺序读取、每次读取服务端都写审计；图片只以 objectURL 存在，抽屉关闭 / 切换 / 卸载（dispose）时撤销。

export type ResultImageSlot = 'face' | 'scene'

/** 失败分类沿用摄像机页的图片错误码（FACE_IMAGE_*）与状态码分类：未配置 / 暂未转存 / 无权限 / 登录过期 / 不存在 / 其余读取失败。 */
export type ResultImageErrorKind = FaceImageErrorKind

/** 文案键写成字面量映射而不是模板拼接：契约测试按字面量扫描键。 */
export const RESULT_IMAGE_ERROR_KEYS: Record<ResultImageErrorKind, string> = {
  notConfigured: 'faceMatch.results.imageErrors.notConfigured',
  local: 'faceMatch.results.imageErrors.local',
  forbidden: 'faceMatch.results.imageErrors.forbidden',
  unauthorized: 'faceMatch.results.imageErrors.unauthorized',
  missing: 'faceMatch.results.imageErrors.missing',
  failed: 'faceMatch.results.imageErrors.failed',
}

export function classifyResultImageError(error: unknown): ResultImageErrorKind {
  return classifyFaceImageError(error)
}

/** 这几类失败对同一抓拍的另一张图必然同样成立，不必再请求（审计也不必多记一次）。 */
export function isSharedResultImageFailure(kind: ResultImageErrorKind) {
  return kind === 'notConfigured' || kind === 'forbidden' || kind === 'unauthorized'
}

export type ResultImageState =
  | { status: 'loading' }
  | { status: 'loaded'; url: string }
  | { status: 'error'; kind: ResultImageErrorKind }

export type ResultImageStates = ReadonlyMap<ResultImageSlot, ResultImageState>

export interface ResultImageSession {
  /** 开始加载：先人脸小图，再背景大图；没有传 fetcher 的槽位不请求。 */
  start: () => Promise<void>
  dispose: () => void
  getStates: () => ResultImageStates
}

export interface ResultImageSessionOptions {
  fetchers: Partial<Record<ResultImageSlot, (signal: AbortSignal) => Promise<Blob>>>
  onChange: (states: ResultImageStates) => void
  urlApi?: ObjectUrlApi
}

export function createResultImageSession(options: ResultImageSessionOptions): ResultImageSession {
  const registry = createObjectUrlRegistry(options.urlApi)
  const controller = new AbortController()
  let disposed = false
  let states = new Map<ResultImageSlot, ResultImageState>()
  let sharedFailure: ResultImageErrorKind | null = null

  function update(slot: ResultImageSlot, state: ResultImageState) {
    if (disposed) return
    states = new Map(states).set(slot, state)
    options.onChange(states)
  }

  async function load(slot: ResultImageSlot, fetcher: (signal: AbortSignal) => Promise<Blob>) {
    if (disposed) return
    if (sharedFailure) {
      update(slot, { status: 'error', kind: sharedFailure })
      return
    }
    update(slot, { status: 'loading' })
    try {
      const blob = await fetcher(controller.signal)
      // 关闭后才返回的响应：registry 已 dispose，拿不到 URL，blob 随之丢弃。
      const url = registry.set(slot, blob)
      if (disposed || url === null) return
      update(slot, { status: 'loaded', url })
    } catch (error) {
      if (disposed || controller.signal.aborted) return
      const kind = classifyResultImageError(error)
      if (isSharedResultImageFailure(kind)) sharedFailure = kind
      update(slot, { status: 'error', kind })
    }
  }

  return {
    async start() {
      for (const slot of ['face', 'scene'] as const) {
        const fetcher = options.fetchers[slot]
        if (fetcher) await load(slot, fetcher)
      }
    },
    getStates: () => states,
    dispose() {
      if (disposed) return
      disposed = true
      controller.abort()
      registry.dispose()
      states = new Map()
    },
  }
}

// ───────────── 名单命中图（Match 行没有抓拍照片，只看命中图） ─────────────

export interface HitImageSessionOptions {
  /** 读取命中图原图（GET /results/hits/{taskId}/image，服务端每次读取写审计）。 */
  fetchHit: (signal: AbortSignal) => Promise<Blob>
  onChange: (states: ReviewImageStates) => void
  urlApi?: ObjectUrlApi
}

/**
 * 详情抽屉里的命中图：就是只有「现场抓拍」一个槽位（CAPTURE_SLOT）的复核会话，不带参考照片。
 * 生命周期（晚到响应丢弃、dispose 撤销 objectURL、失败分类）与复核弹框完全一致，不另写一份。
 */
export function createHitImageSession(options: HitImageSessionOptions): ReviewImageSession {
  return createReviewImageSession({
    referenceCount: 0,
    fetchCapture: options.fetchHit,
    fetchReference: () => Promise.reject(new Error('no reference')),
    onChange: options.onChange,
    urlApi: options.urlApi,
  })
}

// ───────────── 列表缩略图（列表里仅有的真实图片：名单命中图、名单条目第 1 张参考照片） ─────────────
// 约束（由 sourceContract / imageLogic 测试守住）：
// 1. 命中图只给「有名单命中、命中图还在」的行取，Capture 行仍是占位图标；条目缩略图只给「照片还能看」的条目取（见 logic.planEntryThumbnail）；
//    一页只发一次批量请求（服务端一次请求只写一条审计）；两种缩略图走两个接口，编号不混发；
// 2. 后端返回最长边 ≤128 的 JPEG base64：这里解码成 Blob → objectURL（不拼 data: 地址），只放内存；
// 3. 换页 / 换筛选 / 卸载（dispose）时中止请求、撤销全部 objectURL；dispose 之后到达的响应直接丢弃。

export type HitThumbnailState = { status: 'loading' } | { status: 'loaded'; url: string } | { status: 'none' }

export type HitThumbnailStates = ReadonlyMap<string, HitThumbnailState>

export interface HitThumbnailItem {
  taskId: string
  status: string
  imageBase64: string | null
}

export interface HitThumbnailSessionOptions {
  taskIds: readonly string[]
  fetchBatch: (taskIds: readonly string[], signal: AbortSignal) => Promise<HitThumbnailItem[]>
  onChange: (states: HitThumbnailStates) => void
  urlApi?: ObjectUrlApi
}

export interface HitThumbnailSession {
  start: () => Promise<void>
  dispose: () => void
  getStates: () => HitThumbnailStates
}

/** base64 → 字节；不是合法 base64（或为空）返回 null。只在内存里解码，不经过 data: 地址。 */
export function decodeThumbnailBase64(base64: string | null | undefined): Uint8Array<ArrayBuffer> | null {
  if (!base64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return null
  try {
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    return bytes
  } catch {
    return null
  }
}

export function createHitThumbnailSession(options: HitThumbnailSessionOptions): HitThumbnailSession {
  const registry = createObjectUrlRegistry(options.urlApi)
  const controller = new AbortController()
  let disposed = false
  let states: Map<string, HitThumbnailState> = new Map(options.taskIds.map((id) => [id, { status: 'loading' } as HitThumbnailState]))

  function publish(next: Map<string, HitThumbnailState>) {
    if (disposed) return
    states = next
    options.onChange(states)
  }

  return {
    async start() {
      if (disposed || options.taskIds.length === 0) return
      options.onChange(states)
      try {
        const items = await options.fetchBatch(options.taskIds, controller.signal)
        if (disposed) return
        const byId = new Map(items.map((item) => [item.taskId, item]))
        const next = new Map<string, HitThumbnailState>()
        for (const taskId of options.taskIds) {
          const item = byId.get(taskId)
          const bytes = item && item.status === 'ok' ? decodeThumbnailBase64(item.imageBase64) : null
          // 缩略图服务端固定输出 JPEG；dispose 后 registry 不再登记（返回 null），一律按没有图处理。
          const url = bytes ? registry.set(taskId, new Blob([bytes], { type: 'image/jpeg' })) : null
          next.set(taskId, url ? { status: 'loaded', url } : { status: 'none' })
        }
        publish(next)
      } catch {
        // 整批失败（网络 / 权限 / 审计写入失败）：全部退回占位，不弹错、不重试（列表其余内容不受影响）。
        if (disposed || controller.signal.aborted) return
        publish(new Map(options.taskIds.map((id) => [id, { status: 'none' } as HitThumbnailState])))
      }
    },
    getStates: () => states,
    dispose() {
      if (disposed) return
      disposed = true
      controller.abort()
      registry.dispose()
      states = new Map()
    },
  }
}

// ───────────── 名单条目缩略图（条目第 1 张参考照片） ─────────────

export interface EntryThumbnailItem {
  entryId: string
  status: string
  imageBase64: string | null
}

export interface EntryThumbnailSessionOptions {
  entryIds: readonly string[]
  /** 批量读取条目缩略图（POST /unwelcome/entries/thumbnails，服务端每个请求只写一条审计）。 */
  fetchBatch: (entryIds: readonly string[], signal: AbortSignal) => Promise<EntryThumbnailItem[]>
  onChange: (states: HitThumbnailStates) => void
  urlApi?: ObjectUrlApi
}

/**
 * 名单条目列表的缩略图会话：就是换了取数函数的命中图缩略图会话——一页一次批量请求、base64 只在内存里解码成 Blob → objectURL、
 * 整批失败退回占位、换页 / 卸载 dispose（中止请求、撤销全部 objectURL、丢弃晚到的响应）完全一致，不另写一份生命周期代码。
 * 状态表的键是条目编号。
 */
export function createEntryThumbnailSession(options: EntryThumbnailSessionOptions): HitThumbnailSession {
  return createHitThumbnailSession({
    taskIds: options.entryIds,
    fetchBatch: async (entryIds, signal) =>
      (await options.fetchBatch(entryIds, signal)).map((item) => ({ taskId: item.entryId, status: item.status, imageBase64: item.imageBase64 })),
    onChange: options.onChange,
    urlApi: options.urlApi,
  })
}

// ───────────── 登记照 / 名单照片上传预览 ─────────────

export interface PreviewItem {
  uid: string
  file: Blob
}

export interface PreviewManager {
  /** 按当前文件列表同步：新文件创建 objectURL，已移除的立即 revoke；返回 uid → URL。 */
  sync: (items: ReadonlyArray<PreviewItem>) => ReadonlyMap<string, string>
  /** 卸载：revoke 全部并拒绝再登记。 */
  dispose: () => void
  liveCount: () => number
}

/**
 * 待上传照片的本地预览：只用 objectURL（不转 dataURL、不读像素），移除一张或卸载时撤销对应 URL。
 * 与复核图片一样复用 createObjectUrlRegistry，objectURL 的创建与撤销只出现在登记表里。
 */
export function createPreviewManager(urlApi?: ObjectUrlApi): PreviewManager {
  const registry = createObjectUrlRegistry(urlApi)
  const urls = new Map<string, string>()
  return {
    sync(items) {
      const live = new Set(items.map((item) => item.uid))
      for (const uid of [...urls.keys()]) {
        if (!live.has(uid)) {
          registry.release(uid)
          urls.delete(uid)
        }
      }
      for (const item of items) {
        if (urls.has(item.uid)) continue
        const url = registry.set(item.uid, item.file)
        if (url !== null) urls.set(item.uid, url)
      }
      return new Map(urls)
    },
    dispose() {
      registry.dispose()
      urls.clear()
    },
    liveCount: () => urls.size,
  }
}

let previewSequence = 0

/** 给每个待上传文件一个稳定的临时编号（只在本页内存里用，不含文件名等内容）。 */
export function nextPreviewUid(): string {
  previewSequence += 1
  return `photo-${previewSequence}`
}
