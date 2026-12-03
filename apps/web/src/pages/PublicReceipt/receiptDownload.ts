import { receiptFileName, receiptPdfPageSize } from './receiptPending'

/**
 * 把页面上的小票纸面存成图片 / PDF。
 * html2canvas 与 jspdf 都只在顾客点按钮时才动态加载：它们在单独的 pdf 分包里，不能进公开页的首屏。
 */

/** 手机屏幕上小票字号很小，放大 3 倍截图，存下来的图片放大看也清楚。 */
const CAPTURE_SCALE = 3

async function captureReceipt(paper: HTMLElement): Promise<HTMLCanvasElement> {
  const { default: html2canvas } = await import('html2canvas')
  return html2canvas(paper, {
    backgroundColor: '#ffffff',
    scale: CAPTURE_SCALE,
    logging: false,
  })
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Receipt image is empty'))), 'image/png')
  })
}

function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  anchor.rel = 'noopener'
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  // 留一点时间让浏览器开始下载，再释放地址。
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/**
 * 保存成图片。手机上优先走系统分享面板（可以直接「存储图像」到相册），不支持或顾客取消分享之外的失败再退回普通下载。
 */
export async function saveReceiptImage(paper: HTMLElement, shortCode: string): Promise<void> {
  const fileName = receiptFileName(shortCode, 'png')
  const blob = await canvasToPngBlob(await captureReceipt(paper))
  const file = new File([blob], fileName, { type: 'image/png' })
  if (typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: 'Hot Bargain receipt' })
      return
    } catch (error) {
      // 顾客自己关掉分享面板不算失败，也不该再弹一次下载。
      if (error instanceof DOMException && error.name === 'AbortError') {
        return
      }
    }
  }
  downloadBlob(blob, fileName)
}

/** 下载成 PDF：一页、80mm 宽，内容是同一张截图。 */
export async function saveReceiptPdf(paper: HTMLElement, shortCode: string): Promise<void> {
  const canvas = await captureReceipt(paper)
  const { default: jsPDF } = await import('jspdf')
  const { widthMm, heightMm } = receiptPdfPageSize(canvas.width, canvas.height)
  const pdf = new jsPDF({
    unit: 'mm',
    format: [widthMm, heightMm],
    orientation: heightMm >= widthMm ? 'portrait' : 'landscape',
    compress: true,
  })
  pdf.addImage(canvas.toDataURL('image/png'), 'PNG', 0, 0, widthMm, heightMm, undefined, 'FAST')
  pdf.save(receiptFileName(shortCode, 'pdf'))
}
