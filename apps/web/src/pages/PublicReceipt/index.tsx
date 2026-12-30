import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useParams } from 'react-router-dom'

import { fetchPublicReceipt } from '../../services/publicReceiptService'
import type { PosReceiptDocument } from '../../types/posmSalesOrder'
import ReceiptPaper from '../PosmSalesOrders/receipt/ReceiptPaper'

import { isWellFormedReceiptToken, pendingRetryDelay } from './receiptPending'

import './publicReceipt.css'

type LoadState =
  | { kind: 'loading' }
  /** 接口返回 404，但还在自动重试的窗口内：订单可能还没从收银机传到服务器。 */
  | { kind: 'preparing' }
  | { kind: 'ready'; document: PosReceiptDocument }
  | { kind: 'gone' }
  | { kind: 'error' }

type DownloadKind = 'image' | 'pdf'

/** 从纸面行里取合计（"Total(inc GST)   $23.85"），用来在页头显示金额；取不到就不显示。 */
function readTotal(document: PosReceiptDocument): string | null {
  const line = document.lines.find((candidate) => candidate.text.startsWith('Total(inc GST)'))
  return line?.text.match(/\$-?\d[\d,]*\.\d{2}$/)?.[0] ?? null
}

/**
 * 客人扫码打开的在线小票（免登录、只读、英文）。
 * 页面不带登录态，也不请求任何需要登录的接口；令牌无效 / 过期 / 被撤销统一显示「打不开」，不区分原因。
 * 刚在客显上扫码时订单可能还没上传到服务器，所以 404 会先自动重试一小会儿，再下结论。
 */
export default function PublicReceiptPage() {
  const { token = '' } = useParams()
  const [state, setState] = useState<LoadState>({ kind: 'loading' })
  // 重试只重新发起请求，不整页刷新。
  const [attempt, setAttempt] = useState(0)
  const [downloading, setDownloading] = useState<DownloadKind | null>(null)
  const [downloadFailed, setDownloadFailed] = useState(false)
  const paperRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    // 公开页不该被搜索引擎收录；也不向外部站点发送 Referer（链接里有令牌）。
    const robots = document.createElement('meta')
    robots.name = 'robots'
    robots.content = 'noindex,nofollow'
    const referrer = document.createElement('meta')
    referrer.name = 'referrer'
    referrer.content = 'no-referrer'
    document.head.append(robots, referrer)
    const previousTitle = document.title
    document.title = 'Receipt | Hot Bargain'
    return () => {
      robots.remove()
      referrer.remove()
      document.title = previousTitle
    }
  }, [])

  useEffect(() => {
    // 格式都不对的链接不可能有效：不发请求、也不让顾客白等。
    if (!isWellFormedReceiptToken(token)) {
      setState({ kind: 'gone' })
      return undefined
    }

    const controller = new AbortController()
    let timer: number | undefined
    let retriesDone = 0
    setState({ kind: 'loading' })

    const load = () => {
      fetchPublicReceipt(token, controller.signal)
        .then((receipt) => {
          if (controller.signal.aborted) return
          if (receipt) {
            setState({ kind: 'ready', document: receipt })
            return
          }
          // 404：先当作「小票还在路上」，按节奏自动重试；次数用完才显示打不开。
          const delay = pendingRetryDelay(retriesDone)
          if (delay === null) {
            setState({ kind: 'gone' })
            return
          }
          retriesDone += 1
          setState({ kind: 'preparing' })
          timer = window.setTimeout(load, delay)
        })
        .catch(() => {
          if (!controller.signal.aborted) setState({ kind: 'error' })
        })
    }
    load()

    return () => {
      controller.abort()
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [token, attempt])

  const handleDownload = async (kind: DownloadKind, shortCode: string) => {
    // 只截小票纸面本身，不带外层的阴影与页面背景。
    const paper = paperRef.current?.querySelector<HTMLElement>('.posm-receipt-paper')
    if (!paper || downloading) return
    setDownloading(kind)
    setDownloadFailed(false)
    try {
      // 截图 / PDF 库体积大，点了按钮才加载，不进公开页首屏。
      const { saveReceiptImage, saveReceiptPdf } = await import('./receiptDownload')
      await (kind === 'image' ? saveReceiptImage(paper, shortCode) : saveReceiptPdf(paper, shortCode))
    } catch {
      setDownloadFailed(true)
    } finally {
      setDownloading(null)
    }
  }

  const total = state.kind === 'ready' ? readTotal(state.document) : null
  return (
    <div className="public-receipt-page">
      <header className="public-receipt-header">
        <strong>Hot Bargain</strong>
        <span>E-receipt</span>
      </header>

      {state.kind === 'loading' ? <p className="public-receipt-note">Loading your receipt…</p> : null}

      {state.kind === 'preparing' ? (
        <div className="public-receipt-state" role="status" aria-live="polite">
          <strong>Getting your receipt ready…</strong>
          <span>This usually takes a few seconds after payment. Keep this page open.</span>
        </div>
      ) : null}

      {state.kind === 'gone' ? (
        <div className="public-receipt-state" role="alert">
          <strong>This receipt isn&apos;t available</strong>
          <span>
            If you&apos;ve just paid, it can take a few minutes to arrive. Otherwise the link may have expired or been
            replaced. Please ask the store for a new QR code.
          </span>
          <button type="button" onClick={() => setAttempt((value) => value + 1)}>
            Try again
          </button>
        </div>
      ) : null}

      {state.kind === 'error' ? (
        <div className="public-receipt-state" role="alert">
          <strong>We couldn&apos;t load this receipt</strong>
          <span>Please check your connection and try again.</span>
          <button type="button" onClick={() => setAttempt((value) => value + 1)}>
            Try again
          </button>
        </div>
      ) : null}

      {state.kind === 'ready' ? (
        <>
          <section className="public-receipt-summary">
            <div className={state.document.statusKind === 'refund' ? 'is-refund' : 'is-paid'}>
              <small>{state.document.statusKind === 'refund' ? 'Refund' : 'Paid'}</small>
              {total ? <strong>{total}</strong> : null}
            </div>
          </section>
          <main className="public-receipt-paper" ref={paperRef}>
            <ReceiptPaper document={state.document} />
          </main>
          <div className="public-receipt-actions">
            <button
              type="button"
              disabled={downloading !== null}
              onClick={() => void handleDownload('image', state.document.shortCode)}
            >
              {downloading === 'image' ? 'Saving…' : 'Save as image'}
            </button>
            <button
              type="button"
              className="is-secondary"
              disabled={downloading !== null}
              onClick={() => void handleDownload('pdf', state.document.shortCode)}
            >
              {downloading === 'pdf' ? 'Preparing…' : 'Download PDF'}
            </button>
            <button type="button" className="is-quiet" onClick={() => window.print()}>
              Print
            </button>
          </div>
          {downloadFailed ? (
            <p className="public-receipt-note is-error" role="alert">
              We couldn&apos;t create the file. Please try again, or use Print.
            </p>
          ) : null}
          {createPortal(
            <div id="posm-receipt-print-root">
              <ReceiptPaper document={state.document} variant="print" />
            </div>,
            document.body,
          )}
        </>
      ) : null}
    </div>
  )
}
