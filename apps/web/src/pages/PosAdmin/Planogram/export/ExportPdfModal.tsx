import { DownloadOutlined, PictureOutlined, PrinterOutlined, WarningOutlined } from '@ant-design/icons'
import { Alert, Button, Checkbox, Input, Modal, Segmented, Select, Spin, Tooltip, message } from 'antd'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { getPlan, getPlanVersion, listPlanVersions } from '../../../../services/planogramService'
import { cropImageSource, wholeImageUrl, type DisplayImage, type ItemPicture } from '../displayImage/displayImage'
import { useDisplayImages } from '../displayImage/useDisplayImages'
import { isFlatItem } from '../engine/geometry'
import { formatUpdatedAt, planogramErrorText, resolvePlanogramError } from '../planogramLogic'
import { usePlanogramRequest } from '../usePlanogramRequest'
import { closeupExtents } from './CloseupBoard'
import { downloadPlanogramPdf, downloadPosterImages, drawingZoom, PDF_CAPTURE_SCALE, printPlanogramPdf, waitForPrintStageReady } from './exportPlanogramPdf'
import PlanogramPrintPages from './PlanogramPrintPages'
import PosterImages, { POSTER_CLASS, POSTER_PIXEL_RATIO, POSTER_PX_PER_MM } from './PosterImages'
import { loadPdfImages } from './sheetImages'
import {
  buildHeaderPreviewLine,
  buildPdfFileName,
  buildPdfModel,
  DEFAULT_PDF_OPTIONS,
  hasPdfContent,
  makePdfText,
  normalizePdfFileName,
  pageFrameOf,
  PDF_PAPERS,
  planPdfPages,
  posterFileName,
  sourceFromDetail,
  sourceFromSnapshot,
  suggestPaper,
  type PdfBoardStyle,
  type PdfLang,
  type PdfModel,
  type PdfOptions,
  type PdfPagePlan,
  type PdfPaper,
  type PdfPlan,
  type PdfScaleMode,
} from './sheetLogic'
import { translatePdf } from './sheetText'
import './exportModal.css'

/** 缩略图宽度（px）：把第 1 页按纸张等比缩到这个宽度。 */
const THUMB_WIDTH = 276
/** 缩略图里一件商品只有几十像素宽，取最小的一档图就够。 */
const PREVIEW_IMAGE_PX = 80
const NO_IMAGES: ReadonlyMap<string, ItemPicture> = new Map()

/** 缩略图直接用图片网址，不必像出图那样先把图片全部取下来。 */
function previewPicture({ url, crop, version }: DisplayImage): ItemPicture | null {
  if (!url) return null
  return crop ? { ...cropImageSource(url, crop, PREVIEW_IMAGE_PX, version), crop } : { href: wholeImageUrl(url, PREVIEW_IMAGE_PX, version), whole: true, crop: null }
}

interface ExportPdfModalProps {
  planGuid: string
  planName: string
  /** 设计器里有未保存改动：「当前已保存版本」置灰（导出的是服务端已保存的内容），提示先保存。 */
  dirty?: boolean
  /** 预选的已发布版本（版本抽屉里点「导出 PDF」传入）；缺省 = 当前已保存版本。 */
  initialVersion?: number | null
  onClose: () => void
}

/** 下载 PDF / 打印 PDF / 下载成品图（每节一张图片）。 */
type ExportMode = 'download' | 'print' | 'poster'

interface ExportJob {
  mode: ExportMode
  model: PdfModel
  plan: PdfPlan
  options: PdfOptions
  images: ReadonlyMap<string, ItemPicture>
  thumbs: ReadonlyMap<string, ItemPicture>
  fileName: string
  failedImages: number
}

type Phase = 'idle' | 'images' | 'render'

/**
 * 导出版面图 PDF 弹窗（设计图 04）：导出版本 / 纸张 / 版面 / 内容 / 语言 / 页眉预览 / 文件名 + 右侧第 1 页缩略图与合计；「下载成品图」「打印」「下载 PDF」。
 * 页面 DOM 与缩略图是同一个 PlanogramPrintPages；出图时把全部页面挂到屏幕外容器，交给 printUtils 的分页 PDF（html2canvas / jspdf 动态加载，不进首屏）。
 * 数据来源统一是发布快照形状：已发布版本取 getPlanVersion；「当前已保存版本」取 getPlan 再组装成同形状。
 */
export default function ExportPdfModal({ planGuid, planName, dirty = false, initialVersion = null, onClose }: ExportPdfModalProps) {
  const { t, i18n } = useTranslation()
  const tRef = useRef(t)
  tRef.current = t
  const language = i18n.language

  // ---- 数据：当前已保存版本 + 已发布版本列表 + 选中的已发布版本快照 ----
  const currentRequest = usePlanogramRequest(`export-current:${planGuid}`, (signal) => getPlan(planGuid, signal))
  const versionsRequest = usePlanogramRequest(`export-versions:${planGuid}`, (signal) => listPlanVersions(planGuid, signal))
  const versions = useMemo(() => versionsRequest.data ?? [], [versionsRequest.data])

  const [choice, setChoice] = useState<'current' | number>(initialVersion ?? 'current')
  // 有未保存改动时不能选「当前已保存版本」：版本列表到了就自动换成最近一次发布的版本
  useEffect(() => {
    if (dirty && choice === 'current' && versions.length > 0) setChoice(versions[0].version)
  }, [choice, dirty, versions])
  const snapshotRequest = usePlanogramRequest(typeof choice === 'number' ? `export-snapshot:${planGuid}:${choice}` : null, (signal) => getPlanVersion(planGuid, choice as number, signal))

  const source = useMemo(() => {
    if (choice === 'current') return currentRequest.data ? sourceFromDetail(currentRequest.data) : null
    return snapshotRequest.data ? sourceFromSnapshot(snapshotRequest.data) : null
  }, [choice, currentRequest.data, snapshotRequest.data])
  const model = useMemo(() => (source ? buildPdfModel(source) : null), [source])

  const activeRequest = choice === 'current' ? currentRequest : snapshotRequest
  const loadError = useMemo(() => {
    if (!activeRequest.error) return null
    const resolved = resolvePlanogramError(activeRequest.error)
    return resolved.kind === 'error' ? planogramErrorText(resolved, language, (key) => t(key)) : null
  }, [activeRequest.error, language, t])

  // ---- 选项 ----
  const [chosen, setChosen] = useState<PdfOptions>(DEFAULT_PDF_OPTIONS)
  const patch = useCallback((next: Partial<PdfOptions>) => setChosen((current) => ({ ...current, ...next })), [])
  const extents = useMemo(() => (model ? closeupExtents(model) : []), [model])
  // 没选过纸张时，方向跟着方案走（换版本、换版面都会重算）；选过就一直用选的
  const [paperChosen, setPaperChosen] = useState(false)
  const options = useMemo<PdfOptions>(
    () => (model && !paperChosen ? { ...chosen, paper: suggestPaper(model, chosen, extents) } : chosen),
    [chosen, extents, model, paperChosen],
  )
  const plan = useMemo(() => (model ? planPdfPages(model, options, extents) : null), [extents, model, options])
  const products = useMemo(() => (model ? Object.values(model.specs) : []), [model])
  const displayImages = useDisplayImages(products)
  const previewImages = useMemo(() => {
    if (!options.images) return NO_IMAGES
    return new Map([...displayImages].flatMap(([code, image]) => {
      const picture = previewPicture(image)
      return picture ? [[code, picture] as const] : []
    }))
  }, [displayImages, options.images])
  const text = useMemo(() => makePdfText(options.lang, translatePdf), [options.lang])
  const headerLine = useMemo(() => (model ? buildHeaderPreviewLine(model, text) : ''), [model, text])

  // 文件名：没改过就跟着版本 / 语言变化；用户改过就保持用户的
  const [fileNameDraft, setFileNameDraft] = useState<string | null>(null)
  const defaultFileName = useMemo(
    () => buildPdfFileName({ planName: model?.source.snapshot.plan.name ?? planName, version: model?.source.snapshot.version ?? 1, lang: options.lang }),
    [model, options.lang, planName],
  )
  const fileName = fileNameDraft ?? defaultFileName

  // ---- 出图 ----
  const [busy, setBusy] = useState<null | ExportMode>(null)
  const [phase, setPhase] = useState<Phase>('idle')
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [job, setJob] = useState<ExportJob | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  useEffect(() => () => abortRef.current?.abort(), [])

  const finish = useCallback(() => {
    setJob(null)
    setBusy(null)
    setPhase('idle')
    setProgress(null)
  }, [])

  const runExport = async (mode: ExportMode) => {
    if (!model || !plan || busy || (mode !== 'poster' && !hasPdfContent(options))) return
    setBusy(mode)
    const controller = new AbortController()
    abortRef.current = controller
    try {
      let images: ReadonlyMap<string, ItemPicture> = NO_IMAGES
      let thumbs: ReadonlyMap<string, ItemPicture> = NO_IMAGES
      let failedImages = 0
      if (options.images) {
        setPhase('images')
        // 只导清单时不画版面图，取小图就够
        const boardScale = options.board ? (plan.closeup ?? plan.boardLayout).scale : 0
        const result = await loadPdfImages(model.source.snapshot.products, {
          pxPerMm: mode === 'poster' ? POSTER_PX_PER_MM : boardScale * PDF_CAPTURE_SCALE * drawingZoom(plan.boardPageCount),
          flatCodes: new Set(model.items.filter(isFlatItem).map((item) => item.productCode)),
          signal: controller.signal,
          onProgress: (done, total) => setProgress({ done, total }),
        })
        images = result.images
        thumbs = result.thumbs
        failedImages = result.failed.length
      }
      if (controller.signal.aborted) return
      setPhase('render')
      setJob({ mode, model, plan, options, images, thumbs, fileName: normalizePdfFileName(fileName, defaultFileName), failedImages })
    } catch {
      message.error(t('planogram.export.errors.generate'))
      finish()
    }
  }

  useEffect(() => {
    if (!job) return undefined
    let cancelled = false
    void (async () => {
      try {
        await waitForPrintStageReady()
        const stage = stageRef.current
        if (!stage || cancelled) return
        const args = {
          stage,
          paper: job.plan.paper,
          layoutNotReadyErrorMessage: tRef.current('planogram.export.errors.notReady'),
          createCanvasContextErrorMessage: tRef.current('planogram.export.errors.canvas'),
        }
        if (job.mode === 'poster') {
          const count = await downloadPosterImages(stage, `.${POSTER_CLASS}`, POSTER_PIXEL_RATIO, (bay) => posterFileName(job.fileName, bay))
          if (!cancelled) message.success(tRef.current('planogram.export.posterDone', { count }))
        } else if (job.mode === 'download') {
          await downloadPlanogramPdf({ ...args, fileName: job.fileName })
          if (!cancelled) message.success(tRef.current('planogram.export.downloaded', { name: job.fileName }))
        } else {
          await printPlanogramPdf(args)
        }
        if (!cancelled && job.failedImages > 0) message.warning(tRef.current('planogram.export.imagesFailed', { count: job.failedImages }))
      } catch (error) {
        console.error(error)
        if (!cancelled) message.error(tRef.current('planogram.export.errors.generate'))
      } finally {
        if (!cancelled) finish()
      }
    })()
    return () => {
      cancelled = true
    }
  }, [finish, job])

  const handleCancel = () => {
    abortRef.current?.abort()
    onClose()
  }

  // ---- 派生展示 ----
  // 缩略图：第 1 页（版面图页或清单页，两者逻辑尺寸可能不同）按宽度等比缩到 THUMB_WIDTH
  const firstFrame = plan && plan.pages[0] ? pageFrameOf(plan.paper, plan.pages[0].kind) : PDF_PAPERS[options.paper].board
  const thumbScale = THUMB_WIDTH / firstFrame.widthPx
  const conflictCount = model?.errorCount ?? 0
  const currentVersionLabel = currentRequest.data ? t('planogram.export.versionCurrent', { version: currentRequest.data.header.version }) : t('planogram.export.versionCurrentLoading')
  const versionOptions = [
    {
      value: 'current' as const,
      disabled: dirty,
      label: currentVersionLabel,
    },
    ...versions.map((entry) => ({
      value: entry.version,
      label: t('planogram.export.versionPublished', { version: entry.version, date: formatUpdatedAt(entry.publishedAt, true), by: entry.publishedBy || '—' }),
    })),
  ]
  const contentMissing = !hasPdfContent(options)
  const blockedByDirty = dirty && versions.length === 0 && !versionsRequest.loading
  const canExport = Boolean(model && plan) && !contentMissing && !blockedByDirty && !busy
  // 成品图和勾选的 PDF 内容无关，只要有商品可画
  const canExportPoster = extents.length > 0 && !blockedByDirty && !busy

  /** 每一种页各是第几页到第几页。 */
  const pageLine = (kind: PdfPagePlan['kind']): string | null => {
    const numbers = plan?.pages.filter((page) => page.kind === kind).map((page) => page.pageNo) ?? []
    if (numbers.length === 0) return null
    const [from, to] = [numbers[0], numbers[numbers.length - 1]]
    const rows = plan?.rowCount ?? 0
    switch (kind) {
      case 'overview':
        return t('planogram.export.previewOverview', { page: from })
      case 'closeup':
        return from === to ? t('planogram.export.previewCloseupOne', { page: from }) : t('planogram.export.previewCloseup', { from, to })
      case 'board':
        return from === to ? t('planogram.export.previewBoardOne', { page: from }) : t('planogram.export.previewBoard', { from, to })
      default:
        return from === to ? t('planogram.export.previewChecklistOne', { page: from, rows }) : t('planogram.export.previewChecklist', { from, to, rows })
    }
  }

  const busyText = phase === 'images' ? t('planogram.export.progressImages', { done: progress?.done ?? 0, total: progress?.total ?? 0 }) : t('planogram.export.progressRender')

  return (
    <Modal
      open
      width={900}
      title={t('planogram.export.title', { name: planName })}
      onCancel={handleCancel}
      maskClosable={false}
      keyboard={!busy}
      destroyOnHidden
      className="planogram-export-modal"
      footer={
        <div className="planogram-export-footer">
          <span className="planogram-export-footer-note">
            {conflictCount > 0 ? (
              <span className="planogram-export-conflict"><WarningOutlined aria-hidden="true" /> {t('planogram.export.conflictWarn', { count: conflictCount })}</span>
            ) : null}
          </span>
          <Button onClick={handleCancel}>{t('planogram.common.cancel')}</Button>
          <Tooltip title={t('planogram.export.posterHint')}>
            <Button icon={<PictureOutlined />} disabled={!canExportPoster} loading={busy === 'poster'} onClick={() => void runExport('poster')}>{t('planogram.export.poster')}</Button>
          </Tooltip>
          <Button icon={<PrinterOutlined />} disabled={!canExport} loading={busy === 'print'} onClick={() => void runExport('print')}>{t('planogram.export.print')}</Button>
          <Button type="primary" icon={<DownloadOutlined />} disabled={!canExport} loading={busy === 'download'} onClick={() => void runExport('download')}>{t('planogram.export.download')}</Button>
        </div>
      }
    >
      <div className="planogram-export">
        <div className="planogram-export-form">
          {dirty ? <Alert className="planogram-export-alert" type="warning" showIcon message={blockedByDirty ? t('planogram.export.dirtyNoVersion') : t('planogram.export.dirtyHint')} /> : null}
          {loadError ? <Alert className="planogram-export-alert" type="error" showIcon message={loadError} action={<a onClick={activeRequest.reload}>{t('planogram.common.retry')}</a>} /> : null}

          <div className="planogram-export-row">
            <label className="planogram-export-label" htmlFor="planogram-export-version">{t('planogram.export.version')}</label>
            <Select
              id="planogram-export-version"
              className="planogram-export-version"
              value={choice}
              onChange={(value) => setChoice(value)}
              options={versionOptions}
              loading={versionsRequest.loading || currentRequest.loading}
              disabled={Boolean(busy)}
            />
          </div>

          <div className="planogram-export-row">
            <span className="planogram-export-label">{t('planogram.export.paper')}</span>
            <Segmented<PdfPaper>
              value={options.paper}
              onChange={(value) => {
                setPaperChosen(true)
                patch({ paper: value })
              }}
              disabled={Boolean(busy)}
              aria-label={t('planogram.export.paper')}
              options={[
                { label: t('planogram.export.paperA3L'), value: 'a3-landscape' },
                { label: t('planogram.export.paperA3P'), value: 'a3-portrait' },
                { label: t('planogram.export.paperA4L'), value: 'a4-landscape' },
                { label: t('planogram.export.paperA4P'), value: 'a4-portrait' },
              ]}
            />
          </div>
          {model && !paperChosen ? (
            <div className="planogram-export-row is-note">
              <span className="planogram-export-label" />
              <span className="planogram-export-muted">{t('planogram.export.paperSuggested')}</span>
            </div>
          ) : null}

          <div className="planogram-export-row">
            <span className="planogram-export-label">{t('planogram.export.layout')}</span>
            <Segmented<PdfBoardStyle>
              value={options.boardStyle}
              onChange={(value) => patch({ boardStyle: value })}
              disabled={Boolean(busy) || !options.board}
              aria-label={t('planogram.export.layout')}
              options={[
                { label: t('planogram.export.layoutCloseup'), value: 'closeup' },
                { label: t('planogram.export.layoutWhole'), value: 'whole' },
              ]}
            />
            {plan?.closeup && options.board ? <span className="planogram-export-muted">{t('planogram.export.layoutCloseupInfo', { ratio: plan.closeup.ratio })}</span> : null}
          </div>

          {/* 放大图的比例是自动算的；整架画在一页上才需要选 */}
          {options.boardStyle === 'whole' ? (
            <div className="planogram-export-row">
              <span className="planogram-export-label">{t('planogram.export.scale')}</span>
              <Segmented<PdfScaleMode>
                value={options.scale}
                onChange={(value) => patch({ scale: value })}
                disabled={Boolean(busy) || !options.board}
                aria-label={t('planogram.export.scale')}
                options={[
                  { label: options.scale === 'auto' && plan ? t('planogram.export.scaleAuto', { ratio: plan.boardLayout.ratio }) : t('planogram.export.scaleAutoShort'), value: 'auto' },
                  { label: t('planogram.export.scale5'), value: '1:5' },
                  { label: t('planogram.export.scale10'), value: '1:10' },
                ]}
              />
              {plan && options.board ? <span className="planogram-export-muted">{t('planogram.export.baysPerPage', { count: plan.boardLayout.baysPerPage })}</span> : null}
            </div>
          ) : null}
          {plan && options.board && options.boardStyle === 'whole' && plan.boardLayout.adjusted ? (
            <div className="planogram-export-row is-note">
              <span className="planogram-export-label" />
              <span className="planogram-export-warn">{t('planogram.export.scaleAdjusted', { ratio: plan.boardLayout.ratio })}</span>
            </div>
          ) : null}

          <div className="planogram-export-row is-top">
            <span className="planogram-export-label">{t('planogram.export.content')}</span>
            <div className="planogram-export-checks" role="group" aria-label={t('planogram.export.content')}>
              <Checkbox checked={options.board} disabled={Boolean(busy)} onChange={(event) => patch({ board: event.target.checked })}>{t('planogram.export.contentBoard')}</Checkbox>
              <Checkbox checked={options.checklist} disabled={Boolean(busy)} onChange={(event) => patch({ checklist: event.target.checked })}>{t('planogram.export.contentChecklist')}</Checkbox>
              <Checkbox checked={options.bubbles} disabled={Boolean(busy) || !options.board} onChange={(event) => patch({ bubbles: event.target.checked })}>{t('planogram.export.contentBubbles')}</Checkbox>
              <Checkbox checked={options.prices} disabled={Boolean(busy) || !options.board} onChange={(event) => patch({ prices: event.target.checked })}>{t('planogram.export.contentPrices')}</Checkbox>
              <Checkbox checked={options.coords} disabled={Boolean(busy) || !options.board} onChange={(event) => patch({ coords: event.target.checked })}>{t('planogram.export.contentCoords')}</Checkbox>
              <Checkbox checked={options.images} disabled={Boolean(busy)} onChange={(event) => patch({ images: event.target.checked })}>{t('planogram.export.contentImages')}</Checkbox>
              <Checkbox checked={options.barcode} disabled={Boolean(busy) || !options.checklist} onChange={(event) => patch({ barcode: event.target.checked })}>{t('planogram.export.contentBarcode')}</Checkbox>
              <Checkbox checked={options.checkColumn} disabled={Boolean(busy) || !options.checklist} onChange={(event) => patch({ checkColumn: event.target.checked })}>{t('planogram.export.contentCheck')}</Checkbox>
            </div>
          </div>
          {contentMissing ? (
            <div className="planogram-export-row is-note">
              <span className="planogram-export-label" />
              <span className="planogram-export-warn">{t('planogram.export.contentNeedOne')}</span>
            </div>
          ) : null}

          <div className="planogram-export-row">
            <span className="planogram-export-label">{t('planogram.export.lang')}</span>
            <Segmented<PdfLang>
              value={options.lang}
              onChange={(value) => patch({ lang: value })}
              disabled={Boolean(busy)}
              aria-label={t('planogram.export.lang')}
              options={[
                { label: t('planogram.export.langZh'), value: 'zh' },
                { label: t('planogram.export.langEn'), value: 'en' },
                { label: t('planogram.export.langBi'), value: 'bi' },
              ]}
            />
          </div>

          <div className="planogram-export-row is-top">
            <span className="planogram-export-label">{t('planogram.export.header')}</span>
            <span className="planogram-export-muted planogram-export-header-line">{headerLine || '—'}</span>
          </div>

          <div className="planogram-export-row">
            <label className="planogram-export-label" htmlFor="planogram-export-file">{t('planogram.export.fileName')}</label>
            <Input
              id="planogram-export-file"
              value={fileName}
              disabled={Boolean(busy)}
              maxLength={160}
              onChange={(event) => setFileNameDraft(event.target.value)}
              onBlur={() => {
                if (fileNameDraft !== null && !fileNameDraft.trim()) setFileNameDraft(null)
              }}
            />
          </div>

          <div className="planogram-export-note">{t('planogram.export.note')}</div>
        </div>

        <aside className="planogram-export-side" aria-label={t('planogram.export.previewAria')}>
          <div className="planogram-export-preview-card">
            <div className="planogram-export-preview-title">{t('planogram.export.previewTitle', { total: plan?.pageCount ?? 0 })}</div>
            {model && plan && plan.pageCount > 0 ? (
              <div className="planogram-export-thumb" style={{ width: THUMB_WIDTH, height: firstFrame.heightPx * thumbScale }} aria-hidden="true">
                <div style={{ width: firstFrame.widthPx, height: firstFrame.heightPx, transform: `scale(${thumbScale})`, transformOrigin: 'top left' }}>
                  <PlanogramPrintPages model={model} plan={plan} options={options} images={previewImages} translate={translatePdf} pageFilter={(page) => page.pageNo === 1} />
                </div>
              </div>
            ) : (
              <div className="planogram-export-thumb is-empty" style={{ width: THUMB_WIDTH, height: firstFrame.heightPx * thumbScale }}>
                {activeRequest.loading || (!model && !loadError) ? <Spin /> : <span className="planogram-export-muted">{t('planogram.export.previewEmpty')}</span>}
              </div>
            )}
          </div>
          {plan ? (
            <div className="planogram-export-preview-card is-plain">
              {(['overview', 'closeup', 'board', 'checklist'] as const).map((kind) => {
                const line = pageLine(kind)
                return line ? <div key={kind}>{line}</div> : null
              })}
            </div>
          ) : null}
          {model ? (
            <div className="planogram-export-stats">
              {t('planogram.export.previewStats', { sku: model.stats.skuCount, hooks: model.stats.itemCount, units: model.stats.unitCount })}
            </div>
          ) : null}
        </aside>
      </div>

      {busy ? (
        <div className="planogram-export-busy" role="status" aria-live="polite">
          <Spin size="small" /> <span>{busyText}</span>
        </div>
      ) : null}

      {/* 出图用的屏幕外容器：只在导出期间挂载（全部页面），截图完成立即卸载 */}
      {job
        ? createPortal(
            <div ref={stageRef} className="planogram-pdf-stage" aria-hidden="true">
              {job.mode === 'poster'
                ? <PosterImages model={job.model} options={job.options} images={job.images} translate={translatePdf} />
                : <PlanogramPrintPages model={job.model} plan={job.plan} options={job.options} images={job.images} thumbs={job.thumbs} translate={translatePdf} zoom={drawingZoom(job.plan.boardPageCount)} />}
            </div>,
            document.body,
          )
        : null}
    </Modal>
  )
}
