import { ArrowRightOutlined, CheckOutlined, UploadOutlined } from '@ant-design/icons'
import { Button, Spin, Tooltip } from 'antd'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { tagToneOf } from '../Designer/tagDisplay'
import { ASPECT_WARNING_DIFF, cropAspectDifference, formatAspectDifference, wholeImageUrl } from '../displayImage/displayImage'
import { PackageFigure, SourceFigure } from '../displayImage/figures'
import ImageFileButton from '../displayImage/ImageFileButton'
import ImageStateTag from '../displayImage/ImageStateTag'
import TagToneBadge from '../TagToneBadge'
import type { ReviewItem } from './imageReviewLogic'

/** 左边原图的边长，右边效果最大的宽高（像素）。 */
const SOURCE_SIDE = 138
const RESULT_SIZE = { maxWidth: 104, maxHeight: SOURCE_SIDE }
/** 左右两边用同一张图，只下载一次；右边在页面里裁。 */
const CARD_IMAGE_SIDE = 640

interface ImageReviewCardProps {
  item: ReviewItem
  canEdit: boolean
  saving: boolean
  onConfirm: (item: ReviewItem) => void
  onReplace: (item: ReviewItem) => void
  onAdjust: (item: ReviewItem, file?: File) => void
}

/** 图片校对的一张卡片：左边原图和裁剪框，右边放进包装框后的效果。 */
export default function ImageReviewCard({ item, canEdit, saving, onConfirm, onReplace, onAdjust }: ImageReviewCardProps) {
  const { t } = useTranslation()
  const { row, url, status, crop, size } = item
  const href = url && status !== 'loading' && status !== 'broken' ? wholeImageUrl(url, CARD_IMAGE_SIDE, item.version) : null
  const [failedHref, setFailedHref] = useState<string | null>(null)
  if (!row.spec) return null

  const code = row.itemNumber || row.productCode
  const { widthMm, heightMm } = row.spec
  const difference = crop ? cropAspectDifference(crop, widthMm, heightMm) : 0
  const failed = href !== null && failedHref === href
  const problem = status === 'none' ? t('planogram.images.problem.none')
    : item.problem === 'missing' ? t('planogram.images.problem.missing')
      : item.problem === 'failed' || failed ? t('planogram.images.problem.failed') : null
  const needsUpload = status === 'none' || status === 'broken' || status === 'replace'
  const note = status === 'replace' ? row.spec.imageCrop?.note : null
  const tone = tagToneOf(row.supplyStatus)

  return (
    <article className={`planogram-review-card is-${status}`} aria-label={code}>
      {/* 点图片等于点「调整」；键盘和读屏用下面的按钮 */}
      <div className={`planogram-review-figures${canEdit ? ' is-clickable' : ''}`} onClick={canEdit ? () => onAdjust(item) : undefined}>
        <div className="planogram-review-source">
          {href && !failed
            ? <SourceFigure href={href} side={SOURCE_SIDE} crop={crop} tone={status === 'confirmed' ? 'confirmed' : status === 'confident' ? 'confident' : 'unsure'} ariaLabel={code} onError={() => setFailedHref(href)} />
            : <span className="planogram-review-placeholder" style={{ width: SOURCE_SIDE, height: SOURCE_SIDE }}>{problem ?? <Spin size="small" />}</span>}
          {status === 'unsure' ? <span className="planogram-review-chip is-unsure">{t('planogram.images.unsure')}</span> : null}
        </div>
        <ArrowRightOutlined className="planogram-review-arrow" aria-hidden="true" />
        <div className="planogram-review-result" style={{ width: RESULT_SIZE.maxWidth }}>
          <PackageFigure widthMm={widthMm} heightMm={heightMm} {...RESULT_SIZE} picture={href && crop && !failed ? { href, whole: true, crop } : null} problem={needsUpload} ariaLabel={t('planogram.images.crop.preview')}>
            {needsUpload ? <span className="planogram-review-need">{t('planogram.images.needsImage')}</span> : null}
          </PackageFigure>
          {/* 把握不大的建议本来就要人工看，不再叠一个离谱的百分比 */}
          {status === 'confirmed' && Math.abs(difference) > ASPECT_WARNING_DIFF ? (
            <Tooltip title={t('planogram.images.mismatchTip')}>
              <span className="planogram-review-chip is-mismatch">{t('planogram.images.mismatch', { diff: formatAspectDifference(difference) })}</span>
            </Tooltip>
          ) : null}
        </div>
      </div>
      <div className="planogram-review-line">
        <span className="planogram-mono planogram-item-no planogram-review-code" title={code}>{code}</span>
        <ImageStateTag state={status === 'confirmed' ? 'confirmed' : status === 'replace' ? 'replace' : item.changed ? 'changed' : 'pending'} />
        {canEdit ? (
          <span className="planogram-review-actions">
            {needsUpload ? (
              <ImageFileButton type="primary" size="small" icon={<UploadOutlined />} disabled={saving} onPick={(file) => onAdjust(item, file)}>{t('planogram.images.upload')}</ImageFileButton>
            ) : null}
            {status === 'broken' ? <Button size="small" loading={saving} onClick={() => onReplace(item)}>{t('planogram.images.state.replace')}</Button> : null}
            {status === 'confident' || status === 'unsure' ? (
              <Button type="primary" size="small" icon={<CheckOutlined />} loading={saving} disabled={failed} onClick={() => onConfirm(item)}>{t('planogram.images.confirm')}</Button>
            ) : null}
            {needsUpload ? null : <Button size="small" disabled={saving || status === 'loading'} onClick={() => onAdjust(item)}>{t('planogram.images.adjust')}</Button>}
          </span>
        ) : null}
      </div>
      <div className="planogram-review-name" title={row.englishName || row.productName}>
        {tone ? <><TagToneBadge tone={tone} /> </> : null}
        {row.englishName || row.productName}
      </div>
      <div className="planogram-review-meta">
        {note ? t('planogram.images.reason', { note }) : (
          <>
            {t('planogram.images.package', { size: `${widthMm}×${heightMm}` })}
            {size ? ` · ${t('planogram.images.original', { size: `${size.width}×${size.height}` })}` : null}
          </>
        )}
      </div>
    </article>
  )
}
