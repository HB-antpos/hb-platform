import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import {
  PENDING_RETRY_DELAYS_MS,
  isWellFormedReceiptToken,
  pendingRetryDelay,
  receiptFileName,
  receiptPdfPageSize,
} from './receiptPending'

// —— 「小票还在路上」的自动重试节奏 ——
// 总等待约 30 秒；间隔只增不减，正常情况头一两次就能拿到。
const totalWaitMs = PENDING_RETRY_DELAYS_MS.reduce((sum, delay) => sum + delay, 0)
assert.equal(totalWaitMs, 30_000, '自动重试总共等 30 秒')
PENDING_RETRY_DELAYS_MS.forEach((delay, index) => {
  if (index > 0) assert.ok(delay >= PENDING_RETRY_DELAYS_MS[index - 1], '重试间隔逐步拉长')
})
// 一位顾客最多发 1 次首发 + 5 次重试，远低于公开接口每 IP 每分钟 30 次的限流（门店 Wi-Fi 多人共用出口 IP）。
assert.ok(PENDING_RETRY_DELAYS_MS.length + 1 <= 6, '单个页面的请求数要远低于限流')

assert.equal(pendingRetryDelay(0), 2000)
assert.equal(pendingRetryDelay(PENDING_RETRY_DELAYS_MS.length - 1), 12000)
// 次数用完、或传入不合法的次数：不再自动重试，页面改显示「打不开」。
assert.equal(pendingRetryDelay(PENDING_RETRY_DELAYS_MS.length), null)
assert.equal(pendingRetryDelay(-1), null)
assert.equal(pendingRetryDelay(1.5), null)

// —— 令牌格式预检：与后端 PosReceiptTokenFormat 同一规则 ——
assert.equal(isWellFormedReceiptToken('PVB5A3S1KCWH'), true)
assert.equal(isWellFormedReceiptToken('  pvb5a3s1kcwh '), true, '小写与首尾空白按同一令牌处理')
assert.equal(isWellFormedReceiptToken('PVB5A3S1KCW'), false, '少一位')
assert.equal(isWellFormedReceiptToken('PVB5A3S1KCWHH'), false, '多一位')
for (const confusable of ['I', 'L', 'O', 'U']) {
  assert.equal(isWellFormedReceiptToken(`PVB5A3S1KCW${confusable}`), false, `${confusable} 不在字母表`)
}
assert.equal(isWellFormedReceiptToken('PVB5A3S1KCW!'), false)
assert.equal(isWellFormedReceiptToken(''), false)

// —— 下载文件名 ——
assert.equal(receiptFileName('7F3A9C2E', 'png'), 'HotBargain-receipt-7F3A9C2E.png')
assert.equal(receiptFileName('7F3A9C2E', 'pdf'), 'HotBargain-receipt-7F3A9C2E.pdf')
assert.equal(receiptFileName('../7F3A/9C2E?', 'png'), 'HotBargain-receipt-7F3A9C2E.png', '只保留字母数字')
assert.equal(receiptFileName('', 'pdf'), 'HotBargain-receipt.pdf')

// —— PDF 页面：80mm 宽，高按截图比例 ——
assert.deepEqual(receiptPdfPageSize(990, 2475), { widthMm: 80, heightMm: 200 })
assert.deepEqual(receiptPdfPageSize(990, 100), { widthMm: 80, heightMm: 20 }, '高度不低于 20mm')
assert.deepEqual(receiptPdfPageSize(0, 100), { widthMm: 80, heightMm: 80 }, '截图尺寸不合法时退回方形页面')

// —— 源码契约 ——
const pageSource = readFileSync(resolve('src/pages/PublicReceipt/index.tsx'), 'utf8')
const downloadSource = readFileSync(resolve('src/pages/PublicReceipt/receiptDownload.ts'), 'utf8')

// 截图 / PDF 库只能动态加载：公开页首屏不能带上 pdf 分包（包体门禁 forbiddenInitialPatterns 含 pdf）。
assert.ok(
  downloadSource.includes("import('html2canvas')") && downloadSource.includes("import('jspdf')"),
  'html2canvas / jspdf 必须动态 import',
)
assert.ok(
  !/^import .* from ['"](html2canvas|jspdf)['"]/m.test(downloadSource),
  'html2canvas / jspdf 不能静态 import',
)
assert.ok(pageSource.includes("import('./receiptDownload')"), '下载模块本身也要在点击时才加载')
assert.ok(!/^import .* from ['"]\.\/receiptDownload['"]/m.test(pageSource), '页面不能静态 import 下载模块')

// 公开页仍然不走带登录态、会上报 URL 的 utils/request（URL 里是令牌）。
assert.ok(!pageSource.includes('utils/request'), '公开页不能引入 utils/request')
// 404 先进「准备中」再下结论，并保留手动重试入口。
assert.ok(pageSource.includes("kind: 'preparing'") && pageSource.includes('pendingRetryDelay('), '404 先自动重试')

console.log('PublicReceipt receiptPending tests passed')
