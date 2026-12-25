/**
 * 在浏览器里从一张小图（长边 240 像素）上找商品：系统建议框，以及同系列套用后的自动贴边。
 * 方案 docs/plans/2026-12-25-planogram-display-batch1-plan.md 第 3.2 节。
 * 全部是纯函数，输入就是 canvas getImageData 的像素（已经垫过白底，不看透明度）；取像素见 imagePixels.ts。
 * 门槛是照着线上两个方案的真实图片调的，换别的系列不一定准，所以结果都要人看过才保存。
 */

export interface PixelImage {
  width: number
  height: number
  /** RGBA，逐行存放。 */
  data: ArrayLike<number>
}

/** 占整张图的比例（0～1），以摆正后的图为准。 */
export interface CropBox {
  x: number
  y: number
  width: number
  height: number
}

/** 取像素时把图缩到长边这么大：再大只是更慢，边缘精度已经够用（误差约千分之四）。 */
export const ANALYSIS_SIDE = 240

/** 任一颜色通道和背景差到这么多才算商品（0～255）。 */
const FOREGROUND_DIFF = 38

// ---- 像素工具 ----

/** 像素矩形，右、下是开区间。 */
interface Rect {
  x0: number
  y0: number
  x1: number
  y1: number
}

interface Component extends Rect {
  count: number
}

function toRect(box: CropBox, image: PixelImage): Rect {
  return { x0: box.x * image.width, y0: box.y * image.height, x1: (box.x + box.width) * image.width, y1: (box.y + box.height) * image.height }
}

function toBox(rect: Rect, image: PixelImage): CropBox {
  return { x: rect.x0 / image.width, y: rect.y0 / image.height, width: (rect.x1 - rect.x0) / image.width, height: (rect.y1 - rect.y0) / image.height }
}

const areaOf = (rect: Rect) => Math.max(0, rect.x1 - rect.x0) * Math.max(0, rect.y1 - rect.y0)
const aspectOf = (rect: Rect) => (rect.x1 - rect.x0) / (rect.y1 - rect.y0)

function overlap(a: Rect, b: Rect): number {
  return Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0))
}

function iou(a: Rect, b: Rect): number {
  const shared = overlap(a, b)
  const union = areaOf(a) + areaOf(b) - shared
  return union > 0 ? shared / union : 0
}

/** 区域里和背景不一样的像素。背景取区域边上一圈的颜色中位数，所以商品只要没有把四边都占满就估得准。 */
function foregroundMask(image: PixelImage, area: Rect): Uint8Array {
  const { data, width: stride } = image
  const w = area.x1 - area.x0
  const h = area.y1 - area.y0
  const at = (x: number, y: number) => ((area.y0 + y) * stride + area.x0 + x) * 4
  const ring: number[] = []
  for (let x = 0; x < w; x += 1) ring.push(at(x, 0), at(x, h - 1))
  for (let y = 0; y < h; y += 1) ring.push(at(0, y), at(w - 1, y))
  const background = [0, 1, 2].map((channel) => ring.map((offset) => data[offset + channel]).sort((a, b) => a - b)[ring.length >> 1])
  const mask = new Uint8Array(w * h)
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const offset = at(x, y)
      const diff = Math.max(Math.abs(data[offset] - background[0]), Math.abs(data[offset + 1] - background[1]), Math.abs(data[offset + 2] - background[2]))
      if (diff > FOREGROUND_DIFF) mask[y * w + x] = 1
    }
  }
  return mask
}

/** 上下左右相连的前景块。 */
function connectedComponents(mask: Uint8Array, w: number, h: number): Component[] {
  const seen = new Uint8Array(mask.length)
  const stack = new Int32Array(mask.length)
  const result: Component[] = []
  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || seen[start]) continue
    let depth = 0
    stack[depth++] = start
    seen[start] = 1
    const found: Component = { count: 0, x0: w, y0: h, x1: 0, y1: 0 }
    while (depth > 0) {
      const index = stack[--depth]
      const x = index % w
      const y = (index - x) / w
      found.count += 1
      if (x < found.x0) found.x0 = x
      if (x >= found.x1) found.x1 = x + 1
      if (y < found.y0) found.y0 = y
      if (y >= found.y1) found.y1 = y + 1
      const push = (next: number) => {
        if (mask[next] && !seen[next]) {
          seen[next] = 1
          stack[depth++] = next
        }
      }
      if (x > 0) push(index - 1)
      if (x < w - 1) push(index + 1)
      if (y > 0) push(index - w)
      if (y < h - 1) push(index + w)
    }
    result.push(found)
  }
  return result
}

function unionRect(rects: readonly Rect[]): Rect {
  return {
    x0: Math.min(...rects.map((rect) => rect.x0)),
    y0: Math.min(...rects.map((rect) => rect.y0)),
    x1: Math.max(...rects.map((rect) => rect.x1)),
    y1: Math.max(...rects.map((rect) => rect.y1)),
  }
}

// ---- 贴边 ----

/** 参考框向四周各扩这么多，只在这个范围里找：大字和旁边的东西基本都被挡在外面。 */
const SNAP_MARGIN = 0.12
/** 和参考框的交并比至少这么高才算贴上。 */
const SNAP_MIN_IOU = 0.62
/** 贴边后的宽高比最多比参考框宽这么多：旁边的字被并进来只会让框变宽。变窄不拦，商品本来就有大有小。 */
const SNAP_MAX_WIDER = 0.04
/** 同系列里最多比大多数宽这么多：真实图片里正常的最多宽 4.5%，并进旁边文字的宽 8.6% 以上，取中间。 */
const SERIES_MAX_WIDER = 0.065
/** 至少这么多张找到了边缘，才能说「大多数」。 */
const SERIES_MIN_VOTES = 3
const SERIES_PASSES = 3

export interface SnapResult {
  /** 贴上了是贴边后的框，没贴上是原来的参考框。 */
  box: CropBox
  snapped: boolean
}

/** 在参考框附近找到商品的边缘；找不到或者位置差得太远时返回 null。 */
function findEdges(image: PixelImage, reference: CropBox): CropBox | null {
  const prior = toRect(reference, image)
  const marginX = SNAP_MARGIN * (prior.x1 - prior.x0)
  const marginY = SNAP_MARGIN * (prior.y1 - prior.y0)
  const area: Rect = {
    x0: Math.max(0, Math.round(prior.x0 - marginX)),
    y0: Math.max(0, Math.round(prior.y0 - marginY)),
    x1: Math.min(image.width, Math.round(prior.x1 + marginX)),
    y1: Math.min(image.height, Math.round(prior.y1 + marginY)),
  }
  const w = area.x1 - area.x0
  const h = area.y1 - area.y0
  if (w < 4 || h < 4) return null
  const local: Rect = { x0: prior.x0 - area.x0, y0: prior.y0 - area.y0, x1: prior.x1 - area.x0, y1: prior.y1 - area.y0 }
  const components = connectedComponents(foregroundMask(image, area), w, h)
  const biggest = components.reduce((max, component) => Math.max(max, component.count), 0)
  // 浅色商品的中段和背景接近，会断成上下几块：把够大、且主要落在参考框里的几块合起来
  const kept = components.filter((component) => component.count >= 0.1 * biggest && overlap(component, local) >= 0.5 * areaOf(component))
  if (kept.length === 0) return null
  const found = unionRect(kept)
  const touching = Number(found.x0 <= 0) + Number(found.y0 <= 0) + Number(found.x1 >= w) + Number(found.y1 >= h)
  if (touching > 1 || iou(found, local) < SNAP_MIN_IOU) return null
  return toBox({ x0: found.x0 + area.x0, y0: found.y0 + area.y0, x1: found.x1 + area.x0, y1: found.y1 + area.y0 }, image)
}

/** 框 a 的宽高比是框 b 的几倍（两个框在同样大小的图上）。 */
const widerBy = (a: CropBox, b: CropBox) => a.width / a.height / (b.width / b.height)

/** 在一张图上贴边；没有把握就原样退回参考框。 */
export function snapToEdges(image: PixelImage, reference: CropBox): SnapResult {
  const box = findEdges(image, reference)
  return box && widerBy(box, reference) <= 1 + SNAP_MAX_WIDER ? { box, snapped: true } : { box: reference, snapped: false }
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2
}

/**
 * 同系列的图一起贴边（各图尺寸相同），按传入的顺序返回。
 * 手画的参考框总会偏几个像素，拿它当标准会把整个系列都拒掉，所以它只用来指明大概位置，宽了没有是和同系列的大多数比。
 * 每一遍用找到的中位数当新的参考位置再找，第一遍因为框偏了没找到的，后面就能找回来。
 */
export function snapSeries(images: readonly PixelImage[], reference: CropBox): SnapResult[] {
  let position = reference
  let found: (CropBox | null)[] = []
  let typical = reference
  for (let pass = 0; pass < SERIES_PASSES; pass += 1) {
    found = images.map((image) => findEdges(image, position))
    const boxes = found.filter((box): box is CropBox => box !== null)
    // 张数太少说不上「大多数」，还是和参考框比
    if (boxes.length < SERIES_MIN_VOTES) return images.map((image) => snapToEdges(image, reference))
    typical = { x: 0, y: 0, width: median(boxes.map((box) => box.width / box.height)), height: 1 }
    const ordinary = boxes.filter((box) => widerBy(box, typical) <= 1 + SERIES_MAX_WIDER)
    const middle = (key: keyof CropBox) => median(ordinary.map((box) => box[key]))
    position = { x: middle('x'), y: middle('y'), width: middle('width'), height: middle('height') }
  }
  return found.map((box) => (box && widerBy(box, typical) <= 1 + SERIES_MAX_WIDER ? { box, snapped: true } : { box: reference, snapped: false }))
}

// ---- 系统建议框 ----

/** 宽高比和登记的包装相差在这以内才算把握大。 */
export const CONFIDENT_ASPECT_DIFF = 0.1
/** 一件商品的包装分成几截（白底卡纸只看得见上下两头）时，把相距这么多像素以内的块连起来再看。 */
const JOIN_GAPS = [0, 2, 4, 7]
/** 太小的块不会是包装正面，多半是图标、文字；占整图不到 7% 的，比例再像也不算把握大。 */
const MIN_AREA_RATIO = 0.03
const CONFIDENT_AREA_RATIO = 0.07
/** 上下两截要合成一件：各自至少占整图这么大，左右两边对得齐（相差不超过较宽一截的这个比例）。 */
const MIN_PART_RATIO = 0.004
const PART_ALIGN = 0.2
/** 从一大块里抠出来的窗口要扣的分：窗口的比例天生就和包装一样，不扣的话总会赢过真正的商品。没贴上边的扣得更多。 */
const WINDOW_PENALTY = 0.7
const LOOSE_WINDOW_PENALTY = 1.9
/** 贴着图片两条以上的边，多半是台面或阴影：每多一条扣这么多，也不算把握大。 */
const EDGE_PENALTY = 0.5
/** 左边还有别的东西（至少占整图这么大），多半是框到了右边的展示图：扣分，也不算把握大。 */
const LEFT_PART_RATIO = 0.01
const LEFT_PART_PENALTY = 0.6
/**
 * 拼版图的包装正面在左边、展示图在右边：框的右边超过整图宽度这么多，多半把右边的展示图也圈了进来，不算把握大。
 * 线上抽样 600 个商品，框对的都没超过 0.65，超过 0.7 的 20 个全都框错。
 */
const RIGHT_LIMIT = 0.7

export interface CropSuggestion {
  box: CropBox
  /** 把握大：能和「确认把握大的 N 个」一起确认；把握不大的要逐个看。 */
  confident: boolean
}

/** 把前景向四周加粗 radius 像素：相距很近的块就连成一片。 */
function dilate(mask: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  if (radius === 0) return mask
  const spread = (source: Uint8Array, lines: number, length: number, at: (line: number, index: number) => number) => {
    const result = new Uint8Array(source.length)
    for (let line = 0; line < lines; line += 1) {
      let last = -Infinity
      for (let index = 0; index < length; index += 1) {
        if (source[at(line, index)]) last = index
        if (index - last <= radius) result[at(line, index)] = 1
      }
      last = Infinity
      for (let index = length - 1; index >= 0; index -= 1) {
        if (source[at(line, index)]) last = index
        if (last - index <= radius) result[at(line, index)] = 1
      }
    }
    return result
  }
  const across = spread(mask, h, w, (line, index) => line * w + index)
  return spread(across, w, h, (line, index) => index * w + line)
}

/** 前景个数的二维前缀和：任意矩形里有多少前景，四次加减就能算出来。 */
function integralOf(mask: Uint8Array, w: number, h: number): Int32Array {
  const sums = new Int32Array((w + 1) * (h + 1))
  for (let y = 0; y < h; y += 1) {
    let row = 0
    for (let x = 0; x < w; x += 1) {
      row += mask[y * w + x]
      sums[(y + 1) * (w + 1) + x + 1] = sums[y * (w + 1) + x + 1] + row
    }
  }
  return sums
}

/** 在一大块前景里滑动一个「包装比例的窗口」，取前景最密的位置；一样密取靠左、靠上的。 */
function densestWindow(rect: Rect, aspect: number, sums: Int32Array, w: number): Rect {
  const count = (x0: number, y0: number, x1: number, y1: number) => sums[y1 * (w + 1) + x1] - sums[y0 * (w + 1) + x1] - sums[y1 * (w + 1) + x0] + sums[y0 * (w + 1) + x0]
  const width = rect.x1 - rect.x0
  const height = rect.y1 - rect.y0
  const windowW = Math.max(1, Math.min(width, Math.round(height * aspect)))
  const windowH = Math.max(1, Math.min(height, Math.round(width / aspect)))
  let best: Rect = rect
  let bestCount = -1
  for (let y = rect.y0; y + windowH <= rect.y1; y += 1) {
    for (let x = rect.x0; x + windowW <= rect.x1; x += 1) {
      const found = count(x, y, x + windowW, y + windowH)
      if (found > bestCount) {
        bestCount = found
        best = { x0: x, y0: y, x1: x + windowW, y1: y + windowH }
      }
    }
  }
  return best
}

/** 宽高比偏差：0.17 = 比包装宽 17%，负数是偏窄。 */
export function aspectDifference(widthPx: number, heightPx: number, packageWidthMm: number, packageHeightMm: number): number {
  return widthPx / heightPx / (packageWidthMm / packageHeightMm) - 1
}

/** 从整张图里猜包装正面在哪；找不到像样的前景时返回 null。 */
export function suggestCrop(image: PixelImage, packageWidthMm: number, packageHeightMm: number): CropSuggestion | null {
  const { width: w, height: h } = image
  if (w < 8 || h < 8 || packageWidthMm <= 0 || packageHeightMm <= 0) return null
  const aspect = packageWidthMm / packageHeightMm
  const total = w * h
  const mask = foregroundMask(image, { x0: 0, y0: 0, x1: w, y1: h })
  const sums = integralOf(mask, w, h)
  const misfit = (rect: Rect) => Math.abs(aspectOf(rect) / aspect - 1)
  const extraEdges = (rect: Rect) => Math.max(0, Number(rect.x0 <= 0) + Number(rect.y0 <= 0) + Number(rect.x1 >= w) + Number(rect.y1 >= h) - 1)
  const objects = connectedComponents(mask, w, h).filter((part) => areaOf(part) / total >= LEFT_PART_RATIO)
  const hasLeftNeighbour = (rect: Rect) => objects.some((part) => (part.x0 + part.x1) / 2 < rect.x0)
  let best: { rect: Rect; trusted: boolean; score: number } | null = null
  // 三条打分：宽高比接近登记的包装、位置靠左（拼版图的包装正面几乎都在最左边）、面积够大
  const consider = (rect: Rect, trusted: boolean, penalty: number) => {
    const area = areaOf(rect) / total
    if (area < MIN_AREA_RATIO) return
    const left = 1 - (rect.x0 + rect.x1) / 2 / w
    const edges = extraEdges(rect)
    const passed = hasLeftNeighbour(rect)
    const score = 2 * Math.max(0, 1 - misfit(rect) / 0.35) + 1.2 * left + 1.5 * Math.sqrt(area) - penalty - EDGE_PENALTY * edges - (passed ? LEFT_PART_PENALTY : 0)
    if (!best || score > best.score) best = { rect, trusted: trusted && edges === 0 && !passed && area >= CONFIDENT_AREA_RATIO && rect.x1 / w <= RIGHT_LIMIT, score }
  }
  for (const gap of JOIN_GAPS) {
    const parts = connectedComponents(dilate(mask, w, h, gap), w, h)
      .map((part): Rect => ({ x0: part.x0 + (part.x0 > 0 ? gap : 0), y0: part.y0 + (part.y0 > 0 ? gap : 0), x1: part.x1 - (part.x1 < w ? gap : 0), y1: part.y1 - (part.y1 < h ? gap : 0) }))
      .filter((part) => part.x1 - part.x0 >= 8 && part.y1 - part.y0 >= 3 && areaOf(part) / total >= MIN_PART_RATIO)
    // 白底包装的中段和背景一样白，只看得见上下两截：左右对得齐的两截当成同一件商品
    parts.forEach((a, index) => {
      for (const b of parts.slice(index + 1)) {
        const wider = Math.max(a.x1 - a.x0, b.x1 - b.x0)
        if (Math.abs(a.x0 - b.x0) <= PART_ALIGN * wider && Math.abs(a.x1 - b.x1) <= PART_ALIGN * wider) consider(unionRect([a, b]), true, 0)
      }
    })
    for (const rect of parts) {
      if (areaOf(rect) / total < MIN_AREA_RATIO) continue
      consider(rect, true, 0)
      if (misfit(rect) <= CONFIDENT_ASPECT_DIFF) continue
      // 商品和旁边的大字连成了一块：在里面找最像包装的位置，再贴一次边。
      // 这样来的框比例天生就对，过「宽高比」那一关说明不了什么，所以一律不算把握大
      const snapped = snapToEdges(image, toBox(densestWindow(rect, aspect, sums, w), image))
      consider(toRect(snapped.box, image), false, snapped.snapped ? WINDOW_PENALTY : LOOSE_WINDOW_PENALTY)
    }
  }
  if (!best) return null
  const { rect, trusted } = best as { rect: Rect; trusted: boolean }
  return { box: toBox(rect, image), confident: trusted && misfit(rect) <= CONFIDENT_ASPECT_DIFF }
}
