import { createElementPagesPdfBlob, downloadElementPagesAsPdf, printElementPagesAsPdf } from '../../../Warehouse/StoreOrders/printUtils'
import { downloadBlob } from './downloadFile'
import { PDF_PAGE_SELECTOR, type PdfPaperSpec } from './sheetLogic'

/**
 * 商品陈列图 PDF 出图：把已经渲染好的页面 DOM（.planogram-pdf-page）交给分店订单 printUtils 的分页 PDF 能力
 * （html2canvas 2× → jsPDF，按纸张规格逐页写入；html2canvas / jspdf 在 printUtils 里动态 import，不进首屏，也不新增依赖）。
 */

/** 截图时的放大倍数，与 printUtils 里 html2canvas 的 scale 一致：商品图按这个密度取才不糊。 */
export const PDF_CAPTURE_SCALE = 2
/** 画图的页整页再放大这么多倍去截：A3 从约 147 dpi 提到约 220 dpi，照片和价签上的小字才清楚。 */
const DRAWING_ZOOM = 1.5
/** 画图的页超过这么多就不放大了，免得文件大到发不出去。 */
const MAX_ZOOMED_PAGES = 10

export function drawingZoom(boardPageCount: number): number {
  return boardPageCount > MAX_ZOOMED_PAGES ? 1 : DRAWING_ZOOM
}

export interface GeneratePdfArgs {
  /** 装着全部页面的容器（已经挂到 document 里，页面渲染完成）。 */
  stage: HTMLElement
  paper: PdfPaperSpec
  layoutNotReadyErrorMessage: string
  createCanvasContextErrorMessage: string
}

function pagedOptions({ paper, layoutNotReadyErrorMessage, createCanvasContextErrorMessage }: GeneratePdfArgs) {
  return {
    pageSelector: PDF_PAGE_SELECTOR,
    pageFormat: paper.format,
    layoutNotReadyErrorMessage,
    createCanvasContextErrorMessage,
  }
}

/** 等两帧布局 + 字体就绪，再截图（图片已在 SVG 里是 data URL，不需要再等网络）。 */
export async function waitForPrintStageReady(): Promise<void> {
  const nextFrame = () => new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()))
  await nextFrame()
  await nextFrame()
  try {
    await document.fonts?.ready
  } catch {
    // 个别浏览器没有字体就绪 Promise：忽略，按已有字体出图
  }
}

/** 把一个 <svg>（图片都已经是 data URL）画到画布上；svg 是矢量的，放大 pixelRatio 倍画出来仍然清楚。 */
async function drawSvg(svg: SVGSVGElement, pixelRatio: number): Promise<HTMLCanvasElement> {
  const { width, height } = svg.viewBox.baseVal
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml;charset=utf-8' }))
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(width * pixelRatio)
    canvas.height = Math.ceil(height * pixelRatio)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('canvas not available')
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, 0, 0, width * pixelRatio, height * pixelRatio)
    return canvas
  } finally {
    URL.revokeObjectURL(url)
  }
}

function jpegBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('empty image'))), 'image/jpeg', quality))
}

/** html2canvas 复制文档时会跳过带这个属性的元素。 */
const SKIP_ATTRIBUTE = 'data-html2canvas-ignore'

/**
 * 截图前先让出图容器变轻，返回恢复原样的函数。
 * html2canvas 每截一页都把整份文档复制一遍，还逐个抄下图形元素的全部样式：几百件商品、二十几页的方案要好几分钟。
 * 所以先把每张图（<svg>）画成位图放在原位，再让它跳过原来的图，以及出图容器以外的整个页面。
 */
async function lightenStage(stage: HTMLElement): Promise<() => void> {
  const undo: Array<() => void> = []
  const restore = () => undo.forEach((run) => run())
  const skip = (element: Element) => {
    element.setAttribute(SKIP_ATTRIBUTE, '')
    undo.push(() => element.removeAttribute(SKIP_ATTRIBUTE))
  }
  try {
    // 图里套着的图跟着外层一起画
    const drawings = Array.from(stage.querySelectorAll('svg')).filter((svg) => !svg.parentElement?.closest('svg'))
    for (const svg of drawings) {
      // 页面放大了几倍，位图就要多几倍的像素，截出来才不会糊
      const pixelRatio = PDF_CAPTURE_SCALE * (svg.getBoundingClientRect().width / svg.viewBox.baseVal.width)
      const canvas = await drawSvg(svg, pixelRatio)
      const image = new Image()
      image.src = URL.createObjectURL(await jpegBlob(canvas, 1))
      undo.push(() => {
        image.remove()
        URL.revokeObjectURL(image.src)
      })
      await image.decode()
      image.style.cssText = `display: block; max-width: none; width: ${canvas.width / pixelRatio}px; height: ${canvas.height / pixelRatio}px;`
      svg.before(image)
      skip(svg)
    }
    Array.from(document.body.children).filter((element) => !element.contains(stage)).forEach(skip)
    return restore
  } catch (error) {
    restore()
    throw error
  }
}

async function withLightStage<Result>(stage: HTMLElement, capture: () => Promise<Result>): Promise<Result> {
  const restore = await lightenStage(stage)
  try {
    return await capture()
  } finally {
    restore()
  }
}

export async function downloadPlanogramPdf(args: GeneratePdfArgs & { fileName: string }): Promise<void> {
  await withLightStage(args.stage, () => downloadElementPagesAsPdf(args.stage, args.fileName, pagedOptions(args)))
}

export async function printPlanogramPdf(args: GeneratePdfArgs): Promise<void> {
  await withLightStage(args.stage, () => printElementPagesAsPdf(args.stage, pagedOptions(args)))
}

/** 成品图的 JPEG 质量：文件要小到能发进聊天群，放大看又不能有明显的压缩痕迹。 */
const POSTER_QUALITY = 0.92

/** 逐张存成图片；fileNameOf 按节号起名。返回一共存了几张。 */
export async function downloadPosterImages(stage: HTMLElement, selector: string, pixelRatio: number, fileNameOf: (bay: string) => string): Promise<number> {
  const posters = Array.from(stage.querySelectorAll<SVGSVGElement>(selector))
  for (const poster of posters) downloadBlob(fileNameOf(poster.dataset.bay ?? ''), await jpegBlob(await drawSvg(poster, pixelRatio), POSTER_QUALITY))
  return posters.length
}

/** 输出 PDF Blob（不下载 / 不打印）：自动化验证用。 */
export async function createPlanogramPdfBlob(args: GeneratePdfArgs): Promise<Blob> {
  return withLightStage(args.stage, () => createElementPagesPdfBlob(args.stage, pagedOptions(args)))
}
