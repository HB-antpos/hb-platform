import { CheckCircleFilled, CheckOutlined, ExclamationCircleFilled, InfoCircleOutlined } from '@ant-design/icons'
import { Alert, Button, Checkbox, Modal, Spin, Switch, Tag, message } from 'antd'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { batchSaveProductImages, listProductSpecs } from '../../../../services/planogramService'
import type { ProductSpecListItemDto } from '../../../../types/planogram'
import { PRODUCT_IMAGE_BATCH_MAX } from '../../../../types/planogram'
import { formatDimensions, planogramErrorText, resolvePlanogramError } from '../planogramLogic'
import { usePlanogramRequest } from '../usePlanogramRequest'
import { cropImageSource, currentImageUrl, wholeImageUrl } from './displayImage'
import { PackageFigure, SourceFigure } from './figures'
import { reportImageSaveError } from './imageSaveError'
import { isImageLastModifiedSettled, useImageLastModified } from './imageLastModified'
import { applySnap, isPickedByDefault, sameSeries, seriesConfirmInput, snapEntries, toSeriesEntry, type SeriesEntry, type SeriesReference } from './seriesLogic'
import { useAnalysisImages } from './useAnalysisImages'

/** 小卡片里商品最大的显示尺寸（像素）。 */
const CARD_FIGURE = { maxWidth: 92, maxHeight: 128 }
const CARD_IMAGE_PX = 160
const REFERENCE_SIDE = 236

interface SeriesApplyDialogProps {
  prefix: string
  reference: SeriesReference
  onCancel: () => void
  onApplied: (rows: ProductSpecListItemDto[]) => void
  /** 有商品的图片刚在别处改过、整批没有保存：带上它们现在的内容。 */
  onStale: (rows: ProductSpecListItemDto[]) => void
}

/** 套用到同系列：把刚框好的范围套到同前缀、同尺寸的图上，在附近自动贴边，看一眼效果再一次确认。 */
export default function SeriesApplyDialog({ prefix, reference, onCancel, onApplied, onStale }: SeriesApplyDialogProps) {
  const { t, i18n } = useTranslation()
  const [snap, setSnap] = useState(true)
  const [choices, setChoices] = useState<Readonly<Record<string, boolean>>>({})
  const [saving, setSaving] = useState(false)

  const request = usePlanogramRequest(`series:${prefix}`, (signal) => (
    listProductSpecs({ keyword: prefix, status: 'set', page: 1, pageSize: PRODUCT_IMAGE_BATCH_MAX, sortByItemNumber: true }, signal)
  ))
  const rows = sameSeries(request.data?.items ?? [], prefix)
  const lastModifiedOf = useImageLastModified(rows.map(currentImageUrl))
  const targetOf = (row: ProductSpecListItemDto) => {
    const url = currentImageUrl(row)
    const version = url ? lastModifiedOf(url) : null
    return url && version !== null && isImageLastModifiedSettled(url) ? { url, version } : null
  }
  const analysisOf = useAnalysisImages(rows.flatMap((row) => targetOf(row) ?? []))
  const base = rows.map((row) => {
    const target = targetOf(row)
    return toSeriesEntry(row, reference, lastModifiedOf, target ? analysisOf(target) : undefined)
  })
  const loadingCount = base.filter((entry) => entry.loading).length
  const waiting = request.loading || loadingCount > 0
  // 几十张图贴一遍要几十毫秒，只在图片都读完、或者图片换了的时候算
  const snapKey = waiting ? null : base.map((entry) => `${entry.row.productCode}|${entry.version}|${entry.pixels !== null}`).join('\n')
  const snapResults = useMemo(() => (snapKey === null ? null : snapEntries(base, reference)), [snapKey, reference])
  const entries = snap && snapResults ? base.map((entry) => applySnap(entry, snapResults)) : base

  const usable = entries.filter((entry) => entry.crop !== null)
  const excluded = entries.filter((entry) => entry.excluded !== null)
  const isPicked = (entry: SeriesEntry) => entry.crop !== null && (entry.isReference || (choices[entry.row.productCode] ?? isPickedByDefault(entry, snap)))
  const picked = usable.filter(isPicked)
  const others = usable.filter((entry) => !entry.isReference)
  const unsnapped = snap && !waiting ? others.filter((entry) => !entry.snapped).length : 0
  const self = entries.find((entry) => entry.isReference)
  const { naturalWidth, naturalHeight } = reference.crop
  const pixels = t('planogram.images.pixels', { size: `${naturalWidth} × ${naturalHeight}` })

  const apply = async () => {
    setSaving(true)
    try {
      const saved = await batchSaveProductImages(picked.flatMap((entry) => seriesConfirmInput(entry) ?? []))
      message.success(t('planogram.images.confirmedCount', { count: saved.length }))
      onApplied(saved)
    } catch (error) {
      const changed = reportImageSaveError(error, i18n.language, t)
      setSaving(false)
      if (changed.length === 0) return
      // 重新取一遍让用户再看；勾选也回到默认，别处刚确认过的不能带着之前的勾被一起盖掉
      setChoices({})
      request.reload()
      onStale(changed)
    }
  }

  const loadError = request.error ? resolvePlanogramError(request.error) : null
  const reasonText = (entry: SeriesEntry) => {
    if (entry.excluded === 'size' && entry.size) return t('planogram.images.pixels', { size: `${entry.size.width} × ${entry.size.height}` })
    if (entry.excluded === 'dedicated') return t('planogram.images.series.reason.dedicated')
    return entry.excluded === 'none' ? t('planogram.images.problem.none') : t('planogram.images.problem.failed')
  }

  const renderCard = (entry: SeriesEntry) => {
    const { row, crop, url } = entry
    if (!crop || !url || !row.spec) return null
    const name = row.itemNumber || row.productCode
    const missed = snap && !entry.isReference && !entry.snapped
    // 已经处理过的默认不勾，把原因写出来
    const known = entry.state === 'confirmed' ? t('planogram.images.state.confirmed') : entry.state === 'replace' ? t('planogram.images.state.replace') : null
    const outcome = !snap ? t('planogram.images.series.reference') : missed ? t('planogram.images.series.unsnapped') : t('planogram.images.series.snapped')
    return (
      <label key={row.productCode} className={`planogram-series-card${missed ? ' is-missed' : ''}`} title={formatDimensions([row.spec.widthMm, row.spec.heightMm])}>
        <Checkbox
          checked={isPicked(entry)}
          disabled={entry.isReference}
          aria-label={name}
          onChange={(event) => setChoices((current) => ({ ...current, [row.productCode]: event.target.checked }))}
        />
        <PackageFigure widthMm={row.spec.widthMm} heightMm={row.spec.heightMm} {...CARD_FIGURE} picture={{ ...cropImageSource(url, crop, CARD_IMAGE_PX, entry.version), crop }} ariaLabel={name} />
        <span className="planogram-mono planogram-series-code">{name}</span>
        <span className={`planogram-series-state${!entry.isReference && (missed || known) ? ' is-warn' : ''}`}>
          {entry.isReference ? t('planogram.images.series.self') : known ?? outcome}
        </span>
      </label>
    )
  }

  return (
    <Modal
      open
      className="planogram-series-dialog"
      width="min(1240px, calc(100vw - 48px))"
      style={{ top: 32 }}
      title={(
        <span className="planogram-crop-heading">
          {t('planogram.images.series.title')}
          <Tag color="blue" className="planogram-mono">{prefix}</Tag>
          {waiting ? null : <span className="planogram-crop-heading-name">{t('planogram.images.series.scope', { pixels, count: usable.length })}</span>}
        </span>
      )}
      maskClosable={false}
      keyboard={!saving}
      closable={!saving}
      onCancel={onCancel}
      footer={(
        <div className="planogram-crop-footer">
          <span className="planogram-muted-text">
            {unsnapped > 0 ? t('planogram.images.series.footUnsnapped', { count: unsnapped }) : t('planogram.images.series.foot')}
          </span>
          <div className="planogram-crop-actions">
            <Button disabled={saving} onClick={onCancel}>{t('planogram.common.cancel')}</Button>
            <Button type="primary" icon={<CheckOutlined />} loading={saving} disabled={picked.length === 0 || waiting} onClick={() => void apply()}>
              {t('planogram.images.series.submit', { count: picked.length })}
            </Button>
          </div>
        </div>
      )}
    >
      {loadError?.kind === 'error' ? (
        <Alert type="error" showIcon message={planogramErrorText(loadError, i18n.language, (key) => t(key))} action={<a onClick={request.reload}>{t('planogram.common.retry')}</a>} />
      ) : null}
      <div className="planogram-series-body">
        <div className="planogram-series-side">
          <div className="planogram-crop-title">{t('planogram.images.series.reference')}</div>
          <div className="planogram-series-reference">
            {self?.url ? <SourceFigure href={wholeImageUrl(self.url, 640, self.version)} side={REFERENCE_SIDE} crop={reference.crop} tone="reference" ariaLabel={t('planogram.images.series.reference')} /> : null}
          </div>
          <div className="planogram-crop-caption">{t('planogram.images.series.referenceNote', { item: self?.row.itemNumber ?? '' })}</div>
          <label className="planogram-series-snap">
            <span className="planogram-crop-title">{t('planogram.images.series.snap')}</span>
            <Switch checked={snap} onChange={setSnap} />
          </label>
          <p className="planogram-crop-note">{t('planogram.images.series.snapNote')}</p>
        </div>
        <div className="planogram-series-main">
          {waiting ? (
            <div className="planogram-crop-waiting">
              <Spin />
              {loadingCount > 0 ? <span className="planogram-muted-text">{t('planogram.images.recognizing', { count: loadingCount })}</span> : null}
            </div>
          ) : (
            <>
              <div className="planogram-series-head">
                <Checkbox
                  checked={others.length > 0 && others.every(isPicked)}
                  indeterminate={others.some(isPicked) && !others.every(isPicked)}
                  disabled={others.length === 0}
                  onChange={(event) => setChoices(Object.fromEntries(others.map((entry) => [entry.row.productCode, event.target.checked])))}
                >
                  {t('planogram.images.series.all')}
                </Checkbox>
                <span className="planogram-muted-text">{t('planogram.images.series.picked', { count: picked.length, total: usable.length })}</span>
                <span className="planogram-series-legend">
                  {snap ? (
                    <>
                      <span><CheckCircleFilled className="planogram-crop-good" /> {t('planogram.images.series.snapped')} {others.length - unsnapped}</span>
                      <span><ExclamationCircleFilled className="planogram-warn-text" /> {t('planogram.images.series.unsnapped')} {unsnapped}</span>
                    </>
                  ) : null}
                  <span className="planogram-muted-text">{t('planogram.images.series.packageNote')}</span>
                </span>
              </div>
              <div className="planogram-series-grid">{usable.map(renderCard)}</div>
              {excluded.length > 0 ? (
                <div className="planogram-series-excluded">
                  <div><InfoCircleOutlined /> {t('planogram.images.series.excluded', { count: excluded.length })}</div>
                  <div className="planogram-series-excluded-list">
                    {excluded.map((entry) => (
                      <span key={entry.row.productCode} className="planogram-series-excluded-item">
                        {entry.url && entry.excluded !== 'broken'
                          ? <SourceFigure href={wholeImageUrl(entry.url, 160, entry.version)} side={48} ariaLabel={entry.row.itemNumber ?? ''} />
                          : <span className="planogram-thumb" aria-hidden="true" />}
                        <span>
                          <span className="planogram-mono planogram-item-no">{entry.row.itemNumber}</span>
                          <span className="planogram-muted-text planogram-small">{reasonText(entry)}</span>
                        </span>
                      </span>
                    ))}
                  </div>
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>
    </Modal>
  )
}
