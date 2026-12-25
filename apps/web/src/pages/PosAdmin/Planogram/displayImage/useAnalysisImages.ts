import { useCallback, useEffect, useRef, useState } from 'react'
import { suggestCrop, type CropSuggestion } from './imageAnalysis'
import { ImageLoadError, loadAnalysisImage, type AnalysisImage } from './imagePixels'

export interface AnalysisTarget {
  url: string
  version: string | null | undefined
}

/** missing 图片不存在 / failed 打不开。还没有结果时查到的是 undefined。 */
export type AnalysisResult = { status: 'ready'; image: AnalysisImage } | { status: 'missing' | 'failed' }

/** 同时取几张：再多浏览器也只是排队，还会挤掉页面上的其他图片。 */
const CONCURRENCY = 6

const keyOf = (target: AnalysisTarget) => `${target.url}|${target.version ?? ''}`

/**
 * 取一批图片的像素和尺寸，返回按图片查结果的函数（有新结果时换成新的引用，可以放进 useMemo 的依赖）。
 * 换页后上一页没开始取的就不取了；retryToken 变化时重新取打不开的那些。
 */
export function useAnalysisImages(targets: readonly AnalysisTarget[], retryToken: unknown = null): (target: AnalysisTarget) => AnalysisResult | undefined {
  const [results, setResults] = useState<ReadonlyMap<string, AnalysisResult>>(new Map())
  const startedRef = useRef(new Set<string>())
  const aliveRef = useRef(true)
  const latest = useRef({ targets, results })
  latest.current = { targets, results }

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  useEffect(() => {
    latest.current.results.forEach((result, key) => {
      if (result.status !== 'ready') startedRef.current.delete(key)
    })
  }, [retryToken])

  const wanted = targets.map(keyOf).join('\n')
  useEffect(() => {
    let cancelled = false
    const queue = latest.current.targets.filter((target) => !startedRef.current.has(keyOf(target)))
    const work = async () => {
      for (let target = queue.shift(); target && !cancelled; target = queue.shift()) {
        const key = keyOf(target)
        if (startedRef.current.has(key)) continue
        startedRef.current.add(key)
        const result = await loadAnalysisImage(target.url, target.version).then(
          (image): AnalysisResult => ({ status: 'ready', image }),
          (error: unknown): AnalysisResult => ({ status: error instanceof ImageLoadError ? error.reason : 'failed' }),
        )
        // 已经开始的就算换了页也留下结果，翻回来不用重新取
        if (aliveRef.current) setResults((current) => new Map(current).set(key, result))
      }
    }
    for (let index = 0; index < CONCURRENCY; index += 1) void work()
    return () => {
      cancelled = true
    }
  }, [wanted, retryToken])

  return useCallback((target: AnalysisTarget) => results.get(keyOf(target)), [results])
}

const suggestions = new WeakMap<AnalysisImage, Map<string, CropSuggestion | null>>()

/** 系统建议框；同一张图、同样的包装尺寸只算一次。读不到像素时没有建议。 */
export function suggestionFor(image: AnalysisImage, packageWidthMm: number, packageHeightMm: number): CropSuggestion | null {
  if (!image.pixels) return null
  const known = suggestions.get(image) ?? new Map<string, CropSuggestion | null>()
  suggestions.set(image, known)
  const key = `${packageWidthMm}x${packageHeightMm}`
  let suggestion = known.get(key)
  if (suggestion === undefined) {
    suggestion = suggestCrop(image.pixels, packageWidthMm, packageHeightMm)
    known.set(key, suggestion)
  }
  return suggestion
}
