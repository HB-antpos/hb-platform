import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import {
  dragFrame, FIT_VIEW, handleArea, MIN_FRAME_PX, panStage, placeOnStage, RESIZE_HANDLES, rotateBox, unrotateBox, zoomStage, type FrameHandle, type StageView,
} from './cropFrame'
import { croppedPixelSize, type ImageCrop } from './displayImage'
import type { CropBox } from './imageAnalysis'
import PackageImage from './PackageImage'

/** 手柄四周多少像素内都算抓住。 */
const HANDLE_REACH_PX = 11
/** 尺寸标签大约这么宽：框右边放不下就放进框里。 */
const LABEL_WIDTH_PX = 130

type Drag = { pointerId: number; x: number; y: number } & ({ kind: 'pan'; view: StageView } | { kind: 'frame'; handle: FrameHandle; frame: CropBox })

interface CropStageProps {
  href: string
  crop: ImageCrop
  onChange: (crop: ImageCrop) => void
}

/** 在原图上画裁剪框：拖边和角改大小，拖中间移动；滚轮以指针为中心缩放，按住空格或在框外拖动是平移。换图时由外面换 key 重建。 */
export default function CropStage({ href, crop, onChange }: CropStageProps) {
  const { t } = useTranslation()
  const hostRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<Drag | null>(null)
  const [stage, setStage] = useState({ width: 0, height: 0 })
  const [view, setView] = useState<StageView>(FIT_VIEW)
  const [panning, setPanning] = useState(false)

  // 舞台上看到的是转过之后的整张图
  const whole: ImageCrop = { ...crop, x: 0, y: 0, width: 1, height: 1 }
  const image = croppedPixelSize(whole)
  const shown = placeOnStage(stage, image, view)
  const frame = rotateBox(crop, crop.rotation)
  const rect = { x: shown.x + frame.x * shown.width, y: shown.y + frame.y * shown.height, width: frame.width * shown.width, height: frame.height * shown.height }

  const latest = useRef({ stage, image })
  latest.current = { stage, image }

  useEffect(() => {
    const host = hostRef.current
    if (!host) return undefined
    const observer = new ResizeObserver(([entry]) => setStage({ width: entry.contentRect.width, height: entry.contentRect.height }))
    observer.observe(host)
    // React 的 onWheel 是被动监听，拦不住弹窗跟着滚动
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const { left, top } = host.getBoundingClientRect()
      const pointer = { x: event.clientX - left, y: event.clientY - top }
      // 捏合时浏览器给的位移小得多，系数要大一些
      const factor = Math.exp(-Math.max(-60, Math.min(60, event.deltaY)) * (event.ctrlKey ? 0.01 : 0.003))
      setView((current) => zoomStage(latest.current.stage, latest.current.image, current, factor, pointer))
    }
    host.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      observer.disconnect()
      host.removeEventListener('wheel', onWheel)
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== ' ' || (event.target instanceof Element && event.target.closest('input, textarea, button'))) return
      event.preventDefault()
      setPanning(true)
    }
    const release = (event: Event) => {
      if (!(event instanceof KeyboardEvent) || event.key === ' ') setPanning(false)
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', release)
    // 按着空格切到别的窗口时收不到松开
    window.addEventListener('blur', release)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', release)
      window.removeEventListener('blur', release)
    }
  }, [])

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button > 1 || dragRef.current) return
    const handle = (event.target as Element).getAttribute('data-handle') as FrameHandle | null
    const start = { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
    dragRef.current = handle && !panning && event.button === 0 ? { ...start, kind: 'frame', handle, frame } : { ...start, kind: 'pan', view }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const dx = event.clientX - drag.x
    const dy = event.clientY - drag.y
    if (drag.kind === 'pan') {
      setView(panStage(stage, image, { ...drag.view, x: drag.view.x + dx, y: drag.view.y + dy }))
      return
    }
    const min = { width: MIN_FRAME_PX / image.width, height: MIN_FRAME_PX / image.height }
    onChange({ ...crop, ...unrotateBox(dragFrame(drag.frame, drag.handle, dx / shown.width, dy / shown.height, min), crop.rotation) })
  }

  const handlePointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId === event.pointerId) dragRef.current = null
  }

  const size = croppedPixelSize(crop)
  const labelInside = rect.x + rect.width + LABEL_WIDTH_PX > stage.width
  const third = (ratio: number) => ({ x: rect.x + rect.width * ratio, y: rect.y + rect.height * ratio })

  return (
    <div
      ref={hostRef}
      className={`planogram-crop-stage${panning ? ' is-panning' : ''}`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
    >
      {stage.width > 0 ? (
        <svg width={stage.width} height={stage.height} aria-hidden="true">
          <PackageImage href={href} whole crop={whole} box={shown} />
          <path className="planogram-crop-shade" fillRule="evenodd" d={`M0 0H${stage.width}V${stage.height}H0ZM${rect.x} ${rect.y}h${rect.width}v${rect.height}h${-rect.width}Z`} />
          {[1 / 3, 2 / 3].map((ratio) => (
            <path key={ratio} className="planogram-crop-guide" d={`M${third(ratio).x} ${rect.y}v${rect.height}M${rect.x} ${third(ratio).y}h${rect.width}`} />
          ))}
          <rect className="planogram-crop-frame" {...rect} />
          {RESIZE_HANDLES.map((handle) => (
            <rect
              key={handle}
              className="planogram-crop-grip"
              x={rect.x + (handle.includes('w') ? 0 : handle.includes('e') ? rect.width : rect.width / 2) - 5}
              y={rect.y + (handle.includes('n') ? 0 : handle.includes('s') ? rect.height : rect.height / 2) - 5}
              width={10}
              height={10}
            />
          ))}
          {[...RESIZE_HANDLES, 'move' as const].map((handle) => (
            <rect key={handle} className="planogram-crop-hit" data-handle={handle} {...handleArea(handle, rect, HANDLE_REACH_PX)} />
          ))}
        </svg>
      ) : null}
      <span
        className="planogram-crop-size"
        style={{ left: labelInside ? Math.max(6, rect.x + 8) : rect.x + rect.width + 10, top: Math.min(Math.max(6, rect.y + 6), Math.max(6, stage.height - 30)) }}
      >
        {t('planogram.images.pixels', { size: `${Math.round(size.width)} × ${Math.round(size.height)}` })}
      </span>
    </div>
  )
}
