/**
 * 公开小票页的纯逻辑：「小票还在路上」的重试节奏、令牌格式预检、下载文件名与 PDF 页面尺寸。
 * 不依赖 DOM 与网络，方便单测。
 */

/**
 * 顾客在客显上扫码时，订单可能还没从收银机传到服务器。公开接口对「还没到」和「不存在」都返回 404（故意不区分），
 * 所以页面先按「还在路上」自动重试几次，总共约 30 秒；仍然没有才告诉顾客打不开。
 * 间隔逐步拉长：正常情况一两次就能拿到；门店 Wi-Fi 下多位顾客共用一个出口 IP，也不会撞到接口每分钟 30 次的限流。
 */
export const PENDING_RETRY_DELAYS_MS: readonly number[] = [2000, 3000, 5000, 8000, 12000]

/** 已经自动重试过 retriesDone 次后，下一次重试前要等多久；返回 null 表示不再自动重试。 */
export function pendingRetryDelay(retriesDone: number): number | null {
  if (!Number.isInteger(retriesDone) || retriesDone < 0 || retriesDone >= PENDING_RETRY_DELAYS_MS.length) {
    return null
  }
  return PENDING_RETRY_DELAYS_MS[retriesDone]
}

/**
 * 令牌格式预检：12 位 Crockford Base32（不含 I L O U），大小写都接受，与后端 PosReceiptTokenFormat 同一规则。
 * 格式不对的链接不可能有效，直接显示「打不开」，不必白等 30 秒、也不发请求。
 */
export function isWellFormedReceiptToken(token: string): boolean {
  return /^[0-9A-HJKMNP-TV-Z]{12}$/i.test(token.trim())
}

/** 下载文件名：只保留小票短码里的字母数字，避免把奇怪字符带进文件系统。 */
export function receiptFileName(shortCode: string, extension: 'png' | 'pdf'): string {
  const safeCode = shortCode.replace(/[^0-9A-Za-z]/g, '').slice(0, 16)
  return `HotBargain-receipt${safeCode ? `-${safeCode}` : ''}.${extension}`
}

/** 80mm 热敏纸的纸宽：PDF 页面按它出，打印出来与纸质小票同宽。 */
export const RECEIPT_PDF_WIDTH_MM = 80

/**
 * PDF 页面尺寸：宽固定 80mm，高按截图的宽高比换算，整张小票放在一页里不分页。
 * 截图尺寸不合法时退回一个 80mm 见方的页面，保证不会生成 0 高度的 PDF。
 */
export function receiptPdfPageSize(canvasWidth: number, canvasHeight: number): { widthMm: number; heightMm: number } {
  if (!(canvasWidth > 0) || !(canvasHeight > 0)) {
    return { widthMm: RECEIPT_PDF_WIDTH_MM, heightMm: RECEIPT_PDF_WIDTH_MM }
  }
  const heightMm = Math.max(20, Math.round(((RECEIPT_PDF_WIDTH_MM * canvasHeight) / canvasWidth) * 100) / 100)
  return { widthMm: RECEIPT_PDF_WIDTH_MM, heightMm }
}
