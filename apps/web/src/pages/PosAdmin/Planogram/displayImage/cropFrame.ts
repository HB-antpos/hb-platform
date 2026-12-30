/**
 * 裁剪弹窗里那个框的算法：拖动、旋转、按包装比例，以及图片在舞台上的缩放和平移。框的坐标都是占整张图的比例（0～1）。
 * 弹窗里看到的是转过之后的图，存库的框按没转之前的图记，两边用 rotateBox 换算。
 */

import type { CropRotation, PlacedRect } from './displayImage'
import type { CropBox } from './imageAnalysis'

/** 八个方位的手柄，或者拖动框本身。 */
export type FrameHandle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw' | 'move'

export const RESIZE_HANDLES: Exclude<FrameHandle, 'move'>[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

/** 框最小多少像素，与后端 MinCropPixels 一致。 */
export const MIN_FRAME_PX = 8

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max))

/** 拖动后的框：dx / dy 是相对按下时移动了多少（占整张图的比例），框不会超出图片，也不会小于 min。 */
export function dragFrame(start: CropBox, handle: FrameHandle, dx: number, dy: number, min: { width: number; height: number }): CropBox {
  if (handle === 'move') {
    return { ...start, x: clamp(start.x + dx, 0, 1 - start.width), y: clamp(start.y + dy, 0, 1 - start.height) }
  }
  let left = start.x
  let top = start.y
  let right = start.x + start.width
  let bottom = start.y + start.height
  if (handle.includes('w')) left = clamp(left + dx, 0, right - min.width)
  if (handle.includes('e')) right = clamp(right + dx, left + min.width, 1)
  if (handle.includes('n')) top = clamp(top + dy, 0, bottom - min.height)
  if (handle.includes('s')) bottom = clamp(bottom + dy, top + min.height, 1)
  return { x: left, y: top, width: right - left, height: bottom - top }
}

/** 图片顺时针转 rotation 度之后，同一个框在新图里的位置。 */
export function rotateBox(box: CropBox, rotation: CropRotation): CropBox {
  const { x, y, width, height } = box
  if (rotation === 90) return { x: 1 - y - height, y: x, width: height, height: width }
  if (rotation === 180) return { x: 1 - x - width, y: 1 - y - height, width, height }
  if (rotation === 270) return { x: y, y: 1 - x - width, width: height, height: width }
  return box
}

export const addRotation = (rotation: CropRotation, degrees: number) => (((rotation + degrees) % 360 + 360) % 360) as CropRotation

/** rotateBox 的反向：从弹窗里看到的框换回没转之前的图。 */
export function unrotateBox(box: CropBox, rotation: CropRotation): CropBox {
  return rotateBox(box, addRotation(0, 360 - rotation))
}

/**
 * 把框改成包装的比例：以原来的框为中心往外补，不切掉已经框住的部分；补到图片边上还不够才缩小。
 * aspect 是像素的宽 ÷ 高。
 */
export function frameToAspect(box: CropBox, aspect: number, imageWidth: number, imageHeight: number): CropBox {
  const ratio = (aspect * imageHeight) / imageWidth
  let width = Math.max(box.width, box.height * ratio)
  let height = width / ratio
  const shrink = Math.min(1, 1 / width, 1 / height)
  width *= shrink
  height *= shrink
  return {
    x: clamp(box.x + box.width / 2 - width / 2, 0, 1 - width),
    y: clamp(box.y + box.height / 2 - height / 2, 0, 1 - height),
    width,
    height,
  }
}

/** 手柄或框内部能抓住的范围：框四周往外 reach 像素，往里最多占到框的四分之一，框再小中间也留得下「移动」的位置。 */
export function handleArea(handle: FrameHandle, frame: PlacedRect, reach: number): PlacedRect {
  const span = (start: number, size: number, atStart: boolean, atEnd: boolean): [number, number] => {
    const inside = Math.min(reach, size / 4)
    if (atStart) return [start - reach, reach + inside]
    if (atEnd) return [start + size - inside, inside + reach]
    return [start + inside, size - inside * 2]
  }
  const resize = handle === 'move' ? '' : handle
  const [x, width] = span(frame.x, frame.width, resize.includes('w'), resize.includes('e'))
  const [y, height] = span(frame.y, frame.height, resize.includes('n'), resize.includes('s'))
  return { x, y, width, height }
}

interface Size {
  width: number
  height: number
}

/** zoom 1 = 整张图刚好放进舞台；x / y 是图片中心离舞台中心多少像素。 */
export interface StageView {
  zoom: number
  x: number
  y: number
}

export const FIT_VIEW: StageView = { zoom: 1, x: 0, y: 0 }
export const MAX_STAGE_ZOOM = 8
/** 图片和舞台边缘至少留这么宽，靠边的手柄才抓得到。 */
export const STAGE_PADDING_PX = 18

/** 图片（转过之后的尺寸）画在舞台的什么位置。 */
export function placeOnStage(stage: Size, image: Size, view: StageView): PlacedRect {
  const fit = Math.min((stage.width - STAGE_PADDING_PX * 2) / image.width, (stage.height - STAGE_PADDING_PX * 2) / image.height)
  const scale = Math.max(0, fit) * view.zoom
  const width = image.width * scale
  const height = image.height * scale
  return { x: stage.width / 2 + view.x - width / 2, y: stage.height / 2 + view.y - height / 2, width, height }
}

/** 平移不能把图片拖没：放得下的方向始终居中，放不下的方向最多露出边上那点留白。 */
export function panStage(stage: Size, image: Size, view: StageView): StageView {
  const { width, height } = placeOnStage(stage, image, view)
  const maxX = width <= stage.width ? 0 : (width - stage.width) / 2 + STAGE_PADDING_PX
  const maxY = height <= stage.height ? 0 : (height - stage.height) / 2 + STAGE_PADDING_PX
  return { zoom: view.zoom, x: clamp(view.x, -maxX, maxX), y: clamp(view.y, -maxY, maxY) }
}

/** 以指针所在的位置为中心缩放：指针下面那一点图片不动。 */
export function zoomStage(stage: Size, image: Size, view: StageView, factor: number, pointer: { x: number; y: number }): StageView {
  const zoom = clamp(view.zoom * factor, 1, MAX_STAGE_ZOOM)
  const ratio = zoom / view.zoom
  const fromCenter = { x: pointer.x - stage.width / 2, y: pointer.y - stage.height / 2 }
  return panStage(stage, image, { zoom, x: fromCenter.x - (fromCenter.x - view.x) * ratio, y: fromCenter.y - (fromCenter.y - view.y) * ratio })
}
