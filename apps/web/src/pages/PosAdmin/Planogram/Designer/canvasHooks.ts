import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { BoardCanvasHandle, FitMode } from './BoardCanvas'
import { boxesInView, nextZoomLevel, type ItemBox } from './designerLogic'

/** 要赶在绘制之前执行，否则会先闪一下旧的画面；单测里是静态渲染，没有 window，用 useEffect 免得报警告。 */
export const useBeforePaint = typeof window === 'undefined' ? useEffect : useLayoutEffect

/** 每帧执行一次 step，直到 active 变为 false：拖动时指针停在画布边缘不动，也要持续滚动。 */
export function useFrameLoop(active: boolean, step: () => void) {
  const latest = useRef(step)
  latest.current = step
  useEffect(() => {
    if (!active) return undefined
    let frame = 0
    const tick = () => {
      latest.current()
      frame = window.requestAnimationFrame(tick)
    }
    frame = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(frame)
  }, [active])
}

/** 每张图最近加载好的是哪个尺寸；键是去掉缩放参数的地址，换了图或改了裁剪框就对不上，不会拿旧画面来垫。 */
const loadedSizes = new Map<string, string>()
const withoutSize = (href: string) => href.replace(/\/thumbnail\/[^/]+/, '')

/**
 * 刚挂上的商品先用页面里已经加载过的尺寸，画出来了再换成要的尺寸：打开全屏时马上有图，不用对着空货架等高清图。
 * 换地址时浏览器会把旧图留到新图加载完，所以不用自己叠两层。
 */
export function useInstantImage(href: string | null, onFail?: (href: string) => void) {
  const [stopgap, setStopgap] = useState(() => (href && loadedSizes.get(withoutSize(href))) || null)
  const shown = href && (stopgap ?? href)
  return {
    href: shown,
    onLoad: () => {
      if (shown) loadedSizes.set(withoutSize(shown), shown)
      setStopgap(null)
    },
    onError: () => {
      // 垫底的就是要的那张时，再取一次也一样，直接算失败，否则会一直空着、退不回色块
      if (stopgap && stopgap !== href) setStopgap(null)
      else if (href) onFail?.(href)
    },
  }
}

/** 可视区域外多算一圈（px）：滚动时图能提前换好。 */
const IN_VIEW_MARGIN_PX = 200
const NONE: ReadonlySet<string> = new Set()

/**
 * 画布上看得见哪些商品。裁剪图只有看得见的才取高清，其余先取最小档，滚到了再换，省流量。
 * 同一缩放下看过的一直保留，来回滚动不会忽清忽糊；换了缩放重新算，否则放大到 400% 时整个货架都会去取最大档。
 */
export function useItemsInView(scrollRef: { readonly current: HTMLElement | null }, boxes: readonly ItemBox[]): ReadonlySet<string> {
  const [guids, setGuids] = useState(NONE)
  const seen = useRef(NONE)
  const latestBoxes = useRef(boxes)
  latestBoxes.current = boxes
  const measure = useCallback((keepSeen: boolean) => {
    const scroll = scrollRef.current
    if (!scroll) return
    // 没有裁剪图就不去读滚动位置，免得每次改动都让浏览器多算一遍布局
    const found = latestBoxes.current.length > 0 ? boxesInView(latestBoxes.current, scroll, IN_VIEW_MARGIN_PX) : NONE
    const next = keepSeen ? new Set([...seen.current, ...found]) : found
    // 滚动时每一帧都会到这里：没有新露出来的商品就别碰状态，整块画布不用重画
    if (next.size === seen.current.size && [...next].every((guid) => seen.current.has(guid))) return
    seen.current = next
    setGuids(next)
  }, [scrollRef])
  // 缩放、商品变了：绘制之前就量好，不会先按最小档取一次、马上又取高清
  useBeforePaint(() => measure(false), [boxes, measure])
  useEffect(() => {
    const scroll = scrollRef.current
    if (!scroll) return undefined
    let frame = 0
    const schedule = () => {
      if (frame !== 0) return
      frame = window.requestAnimationFrame(() => {
        frame = 0
        measure(true)
      })
    }
    scroll.addEventListener('scroll', schedule, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule)
    observer?.observe(scroll)
    return () => {
      window.cancelAnimationFrame(frame)
      scroll.removeEventListener('scroll', schedule)
      observer?.disconnect()
    }
  }, [measure, scrollRef])
  return guids
}

export interface CanvasZoom {
  zoom: number
  /** 当前的适应方式。手动缩放后为 null：按钮都不高亮，画布尺寸再变也不自动重新适应。 */
  fitMode: FitMode | null
  fit: (mode: FitMode) => void
  /** 加减按钮：跳到相邻档位。 */
  step: (direction: 1 | -1) => void
  /** 下面两个原样传给 BoardCanvas。 */
  onZoomChange: (zoom: number) => void
  onViewportResize: () => void
}

/**
 * 画布的缩放状态，设计器 / 全屏看图 / 历史版本预览共用。
 * 首次画出货架时按 initialMode 适应；之后只要还停在某个适应方式上，画布尺寸变了（窗口缩放、收起左右栏）就自动重新适应。
 */
export function useCanvasZoom(canvasRef: { readonly current: BoardCanvasHandle | null }, initialMode: FitMode): CanvasZoom {
  const [view, setView] = useState<{ zoom: number; fitMode: FitMode | null }>({ zoom: 40, fitMode: initialMode })
  const viewRef = useRef(view)
  viewRef.current = view
  /** 已经适应过一次：之后的自动适应只对齐左右，上下停在原来看的那一行。 */
  const fittedRef = useRef(false)

  const applyFit = useCallback((mode: FitMode, keepRow: boolean) => {
    const zoom = canvasRef.current?.fit(mode, keepRow) ?? null
    if (zoom !== null) fittedRef.current = true
    // 画布还没有尺寸（保活页面在后台）时先记下方式，等有了尺寸会再通知一次
    setView((current) => ({ zoom: zoom ?? current.zoom, fitMode: mode }))
  }, [canvasRef])

  const fit = useCallback((mode: FitMode) => applyFit(mode, false), [applyFit])
  const onViewportResize = useCallback(() => {
    if (viewRef.current.fitMode) applyFit(viewRef.current.fitMode, fittedRef.current)
  }, [applyFit])
  const onZoomChange = useCallback((zoom: number) => setView({ zoom, fitMode: null }), [])
  const step = useCallback((direction: 1 | -1) => canvasRef.current?.zoomTo(nextZoomLevel(viewRef.current.zoom, direction)), [canvasRef])
  return { ...view, fit, step, onZoomChange, onViewportResize }
}
