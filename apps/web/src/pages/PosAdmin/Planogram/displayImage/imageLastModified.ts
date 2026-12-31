/**
 * 图片在存储桶里的修改时间。
 * 裁剪框是照着某一张图画的，同名覆盖后地址不变，只有修改时间会变，所以判断框还有没有效必须查它。
 * 和 utils/productImageVersions 的区别：那边只关心 31 天内换过的图（用来换缓存），这里不管多久以前都要知道。
 */

import { useKeepAliveContext } from 'keepalive-for-react'
import { useEffect, useMemo, useSyncExternalStore } from 'react'

import { IMAGE_LAST_MODIFIED_BATCH_SIZE, listImageLastModified } from '../../../../services/planogramService'
import { canCropOnServer, type ImageLastModifiedLookup } from './displayImage'

/** 同一张图查过之后多久内不再重复查，与后端的缓存时长一致。 */
const RECHECK_MS = 10 * 60 * 1000

type Fetcher = typeof listImageLastModified

interface Check {
  fresh: boolean
  done: Promise<void>
}

/** null = 桶里没有这张图。 */
const known = new Map<string, string | null>()
const checkedAt = new Map<string, number>()
/** 问过至少一次（不管成没成功）：界面据此决定可以开始显示图片了。 */
const settled = new Set<string>()
const inFlight = new Map<string, Check>()
const listeners = new Set<() => void>()
let revision = 0
let fetcher: Fetcher = listImageLastModified
let now = () => Date.now()

async function runCheck(check: Check, urls: string[]): Promise<void> {
  // 没查成的只比图片地址，框按有效处理；不记时间，下次还会再查
  const result = await fetcher(urls, check.fresh).catch(() => null)
  const gone = new Set(result?.missing)
  for (const url of urls) {
    // 期间又发起了一次现查：以那次为准，别让这次可能来自缓存的结果盖掉它
    if (inFlight.get(url) !== check) continue
    inFlight.delete(url)
    settled.add(url)
    if (result?.versions[url]) known.set(url, result.versions[url])
    else if (gone.has(url)) known.set(url, null)
    // 没说有、也没说没有，就是这次没查成
    else continue
    checkedAt.set(url, now())
  }
  revision += 1
  listeners.forEach((listener) => listener())
}

/**
 * 查一批图片的修改时间；近期查过的跳过，正在查的一起等。不会抛错。
 * force = 前后端的缓存都不用，现查一次：马上要照着图画框，或者用户点了刷新。缓存里的旧时间会让新画的框过几分钟就失效。
 */
export function loadImageLastModified(urls: readonly (string | null | undefined)[], force = false): Promise<void> {
  const waits = new Set<Promise<void>>()
  const fresh = new Set<string>()
  for (const raw of urls) {
    const url = raw?.trim()
    // 外链查不了，也没有同名覆盖的问题
    if (!url || !canCropOnServer(url)) continue
    const running = inFlight.get(url)
    if (running && (running.fresh || !force)) {
      waits.add(running.done)
      continue
    }
    const checked = checkedAt.get(url)
    if (force || checked === undefined || now() - checked >= RECHECK_MS) fresh.add(url)
  }
  const queue = [...fresh]
  // 一批查完再查下一批：后端每张图都要去问一次存储桶，几百张一起问太猛
  let previous: Promise<void> | null = null
  for (let start = 0; start < queue.length; start += IMAGE_LAST_MODIFIED_BATCH_SIZE) {
    const batch = queue.slice(start, start + IMAGE_LAST_MODIFIED_BATCH_SIZE)
    const check: Check = { fresh: force, done: Promise.resolve() }
    batch.forEach((url) => inFlight.set(url, check))
    check.done = previous ? previous.then(() => runCheck(check, batch)) : runCheck(check, batch)
    previous = check.done
    waits.add(check.done)
  }
  return Promise.all(waits).then(() => undefined)
}

export const getImageLastModified: ImageLastModifiedLookup = (url) => known.get(url)

export function isImageLastModifiedSettled(url: string): boolean {
  return !canCropOnServer(url) || settled.has(url)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const getRevision = () => revision

/** 登记当前要显示的图片地址；返回的函数在查到新结果后会换成新的引用，可以直接放进 useMemo 的依赖。 */
export function useImageLastModified(urls: readonly (string | null | undefined)[]): ImageLastModifiedLookup {
  const current = useSyncExternalStore(subscribe, getRevision)
  // 地址列表每次渲染都是新数组，拼成字符串才能判断是不是真的变了
  const key = [...new Set(urls.filter(Boolean))].join('\n')
  // 页签可能开着放了半天，切回来时再查一遍；近期查过的会跳过
  const { active } = useKeepAliveContext()
  useEffect(() => {
    if (key) void loadImageLastModified(key.split('\n'))
  }, [active, key])
  return useMemo<ImageLastModifiedLookup>(() => (url) => (current >= 0 ? getImageLastModified(url) : undefined), [current])
}

/** 仅供测试：替换请求函数与时钟，并清空内部状态。 */
export function resetImageLastModifiedForTest(options: { fetcher?: Fetcher; now?: () => number } = {}) {
  known.clear()
  checkedAt.clear()
  settled.clear()
  inFlight.clear()
  listeners.clear()
  revision = 0
  fetcher = options.fetcher ?? listImageLastModified
  now = options.now ?? (() => Date.now())
}
