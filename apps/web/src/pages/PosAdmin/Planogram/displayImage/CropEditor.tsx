import {
  CheckCircleOutlined, CheckOutlined, ColumnWidthOutlined, CopyOutlined, LeftOutlined, RightOutlined, RotateRightOutlined, StopOutlined, UndoOutlined, UploadOutlined,
  WarningOutlined,
} from '@ant-design/icons'
import { Alert, Button, Input, Popover, Spin, Tag, message } from 'antd'
import type { TextAreaRef } from 'antd/es/input/TextArea'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { saveProductImage, uploadDisplayImage } from '../../../../services/planogramService'
import type { ProductDisplaySpecDto, ProductSpecListItemDto } from '../../../../types/planogram'
import { PRODUCT_IMAGE_CONFIRMED, PRODUCT_IMAGE_NEEDS_REPLACEMENT } from '../../../../types/planogram'
import { formatDimensions } from '../planogramLogic'
import { addRotation, frameToAspect, rotateBox, unrotateBox } from './cropFrame'
import CropStage from './CropStage'
import {
  ASPECT_WARNING_DIFF, clearZoomPercent, cropAspectDifference, croppedPixelSize, currentImageUrl, formatAspectDifference, placeInPackage, resolveDisplayImage, toCropDto,
  wholeImageCrop, wholeImageUrl, type ImageCrop,
} from './displayImage'
import { ShelfFigure } from './figures'
import ImageFileButton from './ImageFileButton'
import { reportImageSaveError } from './imageSaveError'
import { getImageLastModified, loadImageLastModified, useImageLastModified } from './imageLastModified'
import { checkDisplayImageFile, openLocalImage, type LocalImage } from './localImage'
import type { SeriesReference } from './seriesLogic'
import { suggestionFor, useAnalysisImages } from './useAnalysisImages'

/** 舞台用的图长边最多这么多像素：放大看边缘够清楚，又不用下载几 MB 的原图。 */
const STAGE_IMAGE_SIDE = 1600
const NOTE_MAX = 200
/** 设计器最多放大到 400%，再清楚也用不上。 */
const CLEAR_ZOOM_MAX = 400
const PREVIEW = { width: 300, height: 330 }

export interface CropEditorProps {
  row: ProductSpecListItemDto
  spec: ProductDisplaySpecDto
  /** 打开时就带着选好的陈列专用图。 */
  initialFile?: File
  position?: { index: number; total: number }
  onPrev?: () => void
  onNext?: () => void
  /** 同系列（货号前缀相同）的前缀和商品数；只有它自己时没有。 */
  series: { prefix: string; count: number } | null
  onApplySeries: (reference: SeriesReference) => void
  /** 上面盖着别的弹窗时不响应快捷键。 */
  paused: boolean
  /** 外面还有保存没回来：先不提交也不换商品。 */
  busy: boolean
  /** 商品资料变了：保存成功，或者没保存成、换成别处刚改过的内容。 */
  onRowsChanged: (rows: ProductSpecListItemDto[]) => void
  onClose: () => void
}

/** 裁剪弹窗的内容：左边在原图上画框，右边实时看放到货架上的样子。换商品时由外面换 key 重建。 */
export default function CropEditor({ row, spec, initialFile, position, onPrev, onNext, series, onApplySeries, paused, busy, onRowsChanged, onClose }: CropEditorProps) {
  const { t, i18n } = useTranslation()
  const [local, setLocal] = useState<LocalImage | null>(null)
  const [opening, setOpening] = useState(initialFile !== undefined)
  const [backToOriginal, setBackToOriginal] = useState(false)
  const [draft, setDraft] = useState<{ source: string; crop: ImageCrop } | null>(null)
  const [saving, setSaving] = useState<'only' | 'next' | 'replace' | null>(null)
  const [finished, setFinished] = useState(false)
  const [replacing, setReplacing] = useState(false)
  const locked = busy || saving !== null
  const busyRef = useRef(false)
  const aliveRef = useRef(true)
  const uploadedRef = useRef<{ file: File; url: string } | null>(null)

  // ---------- 现在用哪张图 ----------
  const product = backToOriginal ? { ...row, spec: { ...spec, displayImageUrl: null } } : row
  const url = currentImageUrl(product)
  const [checkedUrl, setCheckedUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!url) return undefined
    let alive = true
    // 马上要照着图画框，修改时间必须现查：用缓存里的旧时间，刚画好的框一保存就会被当成过期
    void loadImageLastModified([url], true).then(() => {
      if (alive) setCheckedUrl(url)
    })
    return () => {
      alive = false
    }
  }, [url])
  const lastModifiedOf = useImageLastModified([url])
  const lastModified = url ? lastModifiedOf(url) : undefined
  const checked = url !== null && checkedUrl === url
  const target = url && checked && lastModified !== null ? { url, version: lastModified } : null
  const analysisOf = useAnalysisImages(target ? [target] : [])
  const analysis = target ? analysisOf(target) : undefined
  const remoteImage = analysis?.status === 'ready' ? analysis.image : null
  const image = local?.image ?? remoteImage
  const resolved = resolveDisplayImage(product, lastModifiedOf)

  // ---------- 框 ----------
  const suggestion = image ? suggestionFor(image, spec.widthMm, spec.heightMm) : null
  const whole = image ? wholeImageCrop(image.naturalWidth, image.naturalHeight) : null
  const suggested = whole && suggestion ? { ...whole, ...suggestion.box } : null
  // 图片换了，或者图片设置在别处改过，照着旧内容画的框就作废
  const imageRevision = row.imageRevision ?? null
  const sourceKey = local ? local.previewUrl : [url, lastModified, imageRevision].join('|')
  const savedCrop = local || !checked ? null : resolved.crop
  const crop = draft?.source === sourceKey ? draft.crop : savedCrop ?? suggested ?? whole
  const changeCrop = (next: ImageCrop) => setDraft({ source: sourceKey, crop: next })
  const href = local ? local.previewUrl : target ? wholeImageUrl(target.url, STAGE_IMAGE_SIDE, target.version) : null

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])
  useEffect(() => () => {
    if (local) URL.revokeObjectURL(local.previewUrl)
  }, [local])

  // ---------- 上传陈列专用图：先在本地画框，点确认才真正上传 ----------
  const pickFile = async (file: File) => {
    const problem = checkDisplayImageFile(file)
    if (problem) {
      setOpening(false)
      message.error(problem === 'type' ? t('planogram.images.crop.fileType') : t('planogram.images.crop.fileSize'))
      return
    }
    setOpening(true)
    try {
      const opened = await openLocalImage(file, STAGE_IMAGE_SIDE)
      if (aliveRef.current) setLocal(opened)
      else URL.revokeObjectURL(opened.previewUrl)
    } catch {
      message.error(t('planogram.images.crop.fileUnreadable'))
    }
    setOpening(false)
  }
  const pickFileRef = useRef(pickFile)
  pickFileRef.current = pickFile
  useEffect(() => {
    if (initialFile) void pickFileRef.current(initialFile)
  }, [initialFile])

  // ---------- 保存 ----------
  const run = async (kind: 'only' | 'next' | 'replace', save: () => Promise<ProductSpecListItemDto>) => {
    if (busyRef.current) return
    busyRef.current = true
    setSaving(kind)
    try {
      const saved = await save()
      onRowsChanged([saved])
      // 保存期间弹窗已经关掉或换了商品：数据要更新，但不能再去关别人
      if (!aliveRef.current) return
      // 等外面用保存后的数据重新渲染，再决定下一个是谁（见下面的 effect）
      if (kind === 'only') onClose()
      else setFinished(true)
    } catch (error) {
      const changed = reportImageSaveError(error, i18n.language, t)
      if (changed.length > 0) {
        // 别处刚改过：换成最新的内容重新看。自己新选的文件和照着它画的框留着，再点确认就用它
        onRowsChanged(changed)
        setBackToOriginal(false)
        setReplacing(false)
      }
    }
    busyRef.current = false
    setSaving(null)
  }
  useEffect(() => {
    if (!finished) return
    if (onNext) onNext()
    else onClose()
    // 只在保存完成那一次触发；onNext / onClose 取的是这次渲染的最新值
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finished])

  const savedDedicatedUrl = backToOriginal ? null : spec.displayImageUrl?.trim() || null
  const confirm = (kind: 'only' | 'next') => {
    if (!crop || opening || locked) return
    const settings = { imageStatus: PRODUCT_IMAGE_CONFIRMED, imageRevision }
    void run(kind, async () => {
      if (!local) return saveProductImage(row.productCode, { ...settings, displayImageUrl: savedDedicatedUrl, imageCrop: toCropDto(crop, url ?? '', lastModified) })
      // 上传成功、保存失败时再点一次，不重复上传
      const uploaded = uploadedRef.current?.file === local.file ? uploadedRef.current.url : await uploadDisplayImage(local.file)
      uploadedRef.current = { file: local.file, url: uploaded }
      await loadImageLastModified([uploaded], true)
      return saveProductImage(row.productCode, { ...settings, displayImageUrl: uploaded, imageCrop: toCropDto(crop, uploaded, getImageLastModified(uploaded)) })
    })
  }
  const markReplacement = (note: string) => {
    void run('replace', () => saveProductImage(row.productCode, {
      displayImageUrl: savedDedicatedUrl,
      imageCrop: { sourceUrl: url, sourceVersion: lastModified ?? null, note: note.trim() || null },
      imageStatus: PRODUCT_IMAGE_NEEDS_REPLACEMENT,
      imageRevision,
    }))
  }

  // ---------- 快捷键 ----------
  const keysRef = useRef<(event: KeyboardEvent) => void>(() => undefined)
  keysRef.current = (event) => {
    // 正在写需换图的原因时，按键也不能算到裁剪弹窗头上：点过小窗空白处再按回车，会把它存成已确认
    if (paused || replacing || event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return
    // 焦点在输入框或按钮上时，按键归它们
    if (event.target instanceof Element && event.target.closest('input, textarea, button, a')) return
    // 焦点还在弹窗里时 antd 自己会关；换商品后焦点可能已经不在弹窗里，这里补上
    if (event.key === 'Escape') onClose()
    else if (locked) return
    else if (event.key === 'ArrowLeft') onPrev?.()
    else if (event.key === 'ArrowRight') onNext?.()
    // 按住不放不算：会一路把没看过的都确认掉
    else if (event.key === 'Enter' && !event.repeat) confirm(onNext ? 'next' : 'only')
    else return
    event.preventDefault()
  }
  useEffect(() => {
    const listener = (event: KeyboardEvent) => keysRef.current(event)
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [])

  // ---------- 右侧的说明 ----------
  const size = crop ? croppedPixelSize(crop) : null
  const difference = crop ? cropAspectDifference(crop, spec.widthMm, spec.heightMm) : 0
  const mismatched = Math.abs(difference) > ASPECT_WARNING_DIFF
  const clearZoom = crop ? clearZoomPercent(crop, spec.widthMm, spec.heightMm) : 0
  const packageText = formatDimensions([spec.widthMm, spec.heightMm])
  const problemText = !url
    ? t('planogram.images.problem.none')
    : lastModified === null || analysis?.status === 'missing' ? t('planogram.images.problem.missing') : analysis?.status === 'failed' ? t('planogram.images.problem.failed') : null
  const sourceName = local ? t('planogram.images.crop.source.local') : resolved.dedicated ? t('planogram.images.crop.source.dedicated') : t('planogram.images.crop.source.original')
  // 框是照着商品原图画的才能套给别人；专用图只属于这一个商品
  const canApplySeries = crop !== null && !local && !resolved.dedicated && !backToOriginal

  return (
    <div
      className="planogram-crop"
      onMouseDown={(event) => {
        // 点过的按钮会留住焦点，之后按回车就变成再点它一次，而不是「确认并下一个」
        if (event.target instanceof Element && event.target.closest('button')) event.preventDefault()
      }}
    >
      <div className="planogram-crop-body">
        <div className="planogram-crop-left">
          {crop && href && !opening ? (
            <CropStage key={sourceKey} href={href} crop={crop} onChange={changeCrop} />
          ) : (
            <div className="planogram-crop-stage is-empty">{problemText && !opening ? problemText : <Spin />}</div>
          )}
          <div className="planogram-crop-tools">
            <Button icon={<RotateRightOutlined />} disabled={!crop} onClick={() => crop && changeCrop({ ...crop, rotation: addRotation(crop.rotation, 90) })}>
              {t('planogram.images.crop.rotate')}
            </Button>
            <Button
              icon={<ColumnWidthOutlined />}
              disabled={!crop}
              onClick={() => {
                if (!crop) return
                const turned = croppedPixelSize({ ...crop, width: 1, height: 1 })
                const frame = frameToAspect(rotateBox(crop, crop.rotation), spec.widthMm / spec.heightMm, turned.width, turned.height)
                changeCrop({ ...crop, ...unrotateBox(frame, crop.rotation) })
              }}
            >
              {t('planogram.images.crop.packageRatio')}
            </Button>
            <Button icon={<UndoOutlined />} disabled={!suggested} onClick={() => suggested && changeCrop(suggested)}>
              {t('planogram.images.crop.reset')}
            </Button>
            <span className="planogram-crop-divider" />
            <ImageFileButton icon={<UploadOutlined />} loading={opening} onPick={(file) => void pickFile(file)}>
              {t('planogram.images.crop.upload')}
            </ImageFileButton>
            <ReplacementButton open={replacing} onOpenChange={setReplacing} loading={saving === 'replace'} disabled={busy} onSubmit={markReplacement} />
          </div>
          <div className="planogram-crop-hint">{t('planogram.images.crop.hint')}</div>
        </div>
        <div className="planogram-crop-right">
          <div className="planogram-crop-title">{t('planogram.images.crop.preview')}</div>
          <ShelfFigure
            widthMm={spec.widthMm}
            heightMm={spec.heightMm}
            price={row.retailPrice}
            {...PREVIEW}
            picture={crop && href ? { href, whole: true, crop } : null}
            ariaLabel={t('planogram.images.crop.preview')}
          />
          <div className="planogram-crop-caption">{t('planogram.images.crop.previewNote', { size: packageText })}</div>
          {crop && size ? (
            <dl className="planogram-crop-facts">
              <div>
                <dt>{t('planogram.images.crop.fact.image')}</dt>
                <dd>{sourceName} · {t('planogram.images.pixels', { size: `${crop.naturalWidth} × ${crop.naturalHeight}` })}</dd>
              </div>
              {local || resolved.dedicated ? (
                <Button
                  type="link"
                  size="small"
                  className="planogram-crop-back"
                  onClick={() => {
                    // 刚选的文件还没上传，放弃它就回到原来那张；已经存着的专用图要保存之后才算改回
                    if (local) setLocal(null)
                    else setBackToOriginal(true)
                  }}
                >
                  {local ? t('planogram.images.crop.discardFile') : t('planogram.images.crop.useOriginal')}
                </Button>
              ) : null}
              <div>
                <dt>{t('planogram.images.crop.fact.ratio')}</dt>
                <dd>
                  {t('planogram.images.crop.ratioValue', { image: (size.width / size.height).toFixed(2), package: (spec.widthMm / spec.heightMm).toFixed(2) })}
                  {mismatched ? <Tag color="gold">{t('planogram.images.crop.ratioDiff', { diff: formatAspectDifference(difference) })}</Tag> : null}
                </dd>
              </div>
              {mismatched ? (
                <Alert
                  type="warning"
                  showIcon
                  message={difference > 0 ? t('planogram.images.crop.wider', { size: packageText }) : t('planogram.images.crop.narrower', { size: packageText })}
                />
              ) : null}
              <div>
                <dt>{t('planogram.images.crop.fact.clarity')}</dt>
                <dd>
                  {clearZoom >= 100 ? <CheckCircleOutlined className="planogram-crop-good" /> : <WarningOutlined className="planogram-warn-text" />} {t('planogram.images.crop.clearTo', { zoom: Math.min(clearZoom, CLEAR_ZOOM_MAX) })}
                </dd>
              </div>
              <p className="planogram-crop-note">
                {t('planogram.images.crop.clearNote', {
                  px: Math.round(size.width),
                  mm: Math.round(placeInPackage(size.width, size.height, { x: 0, y: 0, width: spec.widthMm, height: spec.heightMm }).width),
                })}
              </p>
            </dl>
          ) : null}
        </div>
      </div>
      <div className="planogram-crop-footer">
        {position ? (
          <div className="planogram-crop-nav">
            <Button icon={<LeftOutlined />} aria-label={t('planogram.images.crop.prev')} disabled={!onPrev || locked} onClick={onPrev} />
            <span><b>{position.index}</b> / {position.total}</span>
            <Button icon={<RightOutlined />} aria-label={t('planogram.images.crop.next')} disabled={!onNext || locked} onClick={onNext} />
            <span className="planogram-crop-keys">
              <span><kbd>←</kbd> <kbd>→</kbd> {t('planogram.images.crop.keys.switch')}</span>
              <span><kbd>↵</kbd> {onNext ? t('planogram.images.crop.confirmNext') : t('planogram.images.confirm')}</span>
              <span><kbd>Esc</kbd> {t('planogram.common.close')}</span>
            </span>
          </div>
        ) : null}
        <div className="planogram-crop-actions">
          {series ? (
            <Button
              icon={<CopyOutlined />}
              disabled={!canApplySeries || locked}
              onClick={() => crop && url && onApplySeries({ productCode: row.productCode, crop, url, version: lastModified ?? null, imageRevision })}
            >
              {t('planogram.images.crop.applySeries', { prefix: series.prefix, count: series.count })}
            </Button>
          ) : null}
          <Button type={onNext ? 'default' : 'primary'} icon={onNext ? undefined : <CheckOutlined />} disabled={!crop || opening || busy} loading={saving === 'only'} onClick={() => confirm('only')}>
            {onNext ? t('planogram.images.crop.confirmOnly') : t('planogram.images.confirm')}
          </Button>
          {onNext ? (
            <Button type="primary" icon={<CheckOutlined />} disabled={!crop || opening || busy} loading={saving === 'next'} onClick={() => confirm('next')}>
              {t('planogram.images.crop.confirmNext')}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  )
}

/** 「标记为需换图」：点开写一句原因（可以不写）再提交。 */
function ReplacementButton({ open, onOpenChange, loading, disabled, onSubmit }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  loading: boolean
  disabled: boolean
  onSubmit: (note: string) => void
}) {
  const { t } = useTranslation()
  const [note, setNote] = useState('')
  const inputRef = useRef<TextAreaRef>(null)
  useEffect(() => {
    if (!open) return undefined
    // Esc 只收起这个小窗：在捕获阶段拦下来，不然整个裁剪弹窗会跟着关掉
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      onOpenChange(false)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [onOpenChange, open])
  return (
    <Popover
      trigger="click"
      open={open}
      onOpenChange={onOpenChange}
      // 弹出动画期间拿不到焦点（autoFocus 无效），等完全打开再聚焦
      afterOpenChange={(visible) => visible && inputRef.current?.focus()}
      destroyOnHidden
      title={t('planogram.images.crop.replaceTitle')}
      content={(
        <div className="planogram-crop-replace">
          <Input.TextArea ref={inputRef} rows={2} maxLength={NOTE_MAX} value={note} placeholder={t('planogram.images.crop.replacePlaceholder')} onChange={(event) => setNote(event.target.value)} />
          <Button danger type="primary" size="small" loading={loading} disabled={disabled} onClick={() => onSubmit(note)}>{t('planogram.images.crop.replaceSubmit')}</Button>
        </div>
      )}
    >
      <Button danger icon={<StopOutlined />}>{t('planogram.images.crop.replace')}</Button>
    </Popover>
  )
}
