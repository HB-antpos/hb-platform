import { CheckOutlined, ReloadOutlined } from '@ant-design/icons'
import { Alert, Button, Empty, Pagination, Spin, Switch, Tooltip, message } from 'antd'
import { useKeepAliveContext } from 'keepalive-for-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { batchSaveProductImages, listProductSpecs } from '../../../../services/planogramService'
import type { PlanogramPaged, ProductImageBatchItemInput, ProductSpecListItemDto, ProductSpecListQuery, ProductSpecScopeFilter } from '../../../../types/planogram'
import { scopeFilterKey } from '../categoryFilter/categoryFilterLogic'
import CropDialog from '../displayImage/CropDialog'
import { currentImageUrl, resolveDisplayImage } from '../displayImage/displayImage'
import { isImageLastModifiedSettled, loadImageLastModified, useImageLastModified } from '../displayImage/imageLastModified'
import { reportImageSaveError } from '../displayImage/imageSaveError'
import { useAnalysisImages } from '../displayImage/useAnalysisImages'
import { effectivePage, newerRow, planogramErrorText, resolvePlanogramError, type ImageReviewFilter, type ImageReviewQuery, type PagingState } from '../planogramLogic'
import { useOnReturn } from '../useOnReturn'
import { usePlanogramRequest } from '../usePlanogramRequest'
import ImageReviewCard from './ImageReviewCard'
import { confirmInput, hasLeftFilter, needsReplacementInput, reviewFilterStatus, REVIEW_PAGE_SIZE, summarizeReview, toReviewItem, type ReviewItem } from './imageReviewLogic'
import './imageReview.css'

interface ImageReviewProps {
  canEdit: boolean
  keyword: string
  scope: ProductSpecScopeFilter
  review: ImageReviewQuery
  onReviewChange: (review: ImageReviewQuery) => void
  /** 搜索框和分类 / 等级 / 上下架筛选与列表视图共用，由外面传入。 */
  searchInput: ReactNode
  scopeControls: ReactNode
}

type ReviewCounts = Record<ImageReviewFilter, number> & { used: number }

/** 各状态的商品数：每个只取总数（pageSize = 1）。 */
async function loadCounts(base: ProductSpecListQuery, usedOnly: boolean, signal: AbortSignal): Promise<ReviewCounts> {
  const count = (extra: Partial<ProductSpecListQuery>) => listProductSpecs({ ...base, ...extra }, signal).then((result) => result.total)
  const [pending, confirmed, replace, used] = await Promise.all([
    count({ imageStatus: reviewFilterStatus('pending'), usedInPlansOnly: usedOnly }),
    count({ imageStatus: reviewFilterStatus('confirmed'), usedInPlansOnly: usedOnly }),
    count({ imageStatus: reviewFilterStatus('replace'), usedInPlansOnly: usedOnly }),
    count({ usedInPlansOnly: true }),
  ])
  return { all: pending + confirmed + replace, pending, confirmed, replace, used }
}

type SpecPage = PlanogramPaged<ProductSpecListItemDto>

/** 裁剪弹窗开着哪个商品；productCode 为空 = 正在翻页，等新的一页到了再打开（往后翻开第一个没看过的，往前翻开最后一个）。 */
interface Editing {
  productCode: string | null
  file?: File
  step?: 1 | -1
  from?: SpecPage | null
  seen?: ReadonlySet<string>
}

/** 图片校对：每个商品左边是原图和裁剪框、右边是放进包装框的效果；把握大的一起确认，其余逐个看。 */
export default function ImageReview({ canEdit, keyword, scope, review, onReviewChange, searchInput, scopeControls }: ImageReviewProps) {
  const { t, i18n } = useTranslation()
  const filterKey = `${keyword}|${scopeFilterKey(scope)}|${review.filter}|${review.usedOnly}`
  const [paging, setPaging] = useState<PagingState>({ page: 1, pageSize: REVIEW_PAGE_SIZE, filterKey })
  const page = effectivePage(paging, filterKey)
  const setPage = (next: number) => setPaging({ page: next, pageSize: REVIEW_PAGE_SIZE, filterKey })

  const base = useMemo<ProductSpecListQuery>(() => ({ keyword: keyword || undefined, status: 'set', ...scope, page: 1, pageSize: 1 }), [keyword, scope])
  const query: ProductSpecListQuery = {
    ...base, imageStatus: reviewFilterStatus(review.filter), usedInPlansOnly: review.usedOnly, sortByItemNumber: true, page, pageSize: REVIEW_PAGE_SIZE,
  }
  const request = usePlanogramRequest<SpecPage>(JSON.stringify(query), (signal) => listProductSpecs(query, signal))
  const counts = usePlanogramRequest<ReviewCounts>(JSON.stringify([base, review.usedOnly]), (signal) => loadCounts(base, review.usedOnly, signal))
  const { data } = request
  const total = data?.total ?? 0

  // 变了的行先盖在列表上，商品留在原位变绿；不立刻重新取数，免得卡片在眼前跳走
  const [changedRows, setChangedRows] = useState<ReadonlyMap<string, ProductSpecListItemDto>>(new Map())
  const rows = useMemo(() => (data?.items ?? []).map((row) => newerRow(changedRows.get(row.productCode), row)), [changedRows, data])
  const applyRows = (changed: ProductSpecListItemDto[]) => {
    setChangedRows((current) => new Map([...current, ...changed.map((row) => [row.productCode, row] as const)]))
    counts.reload()
  }

  // ---------- 图片 ----------
  const [retryToken, setRetryToken] = useState(0)
  const lastModifiedOf = useImageLastModified(rows.map(currentImageUrl))
  const analysisOf = useAnalysisImages(rows.flatMap((row) => {
    const image = resolveDisplayImage(row, lastModifiedOf)
    const version = image.url ? lastModifiedOf(image.url) : null
    // 已确认的直接用存着的框，不用再识别；修改时间没查完先等等，免得取到缓存里的旧图
    return image.url && !image.crop && version !== null && isImageLastModifiedSettled(image.url) ? [{ url: image.url, version }] : []
  }), retryToken)
  const items = rows.map((row) => {
    const url = currentImageUrl(row)
    return toReviewItem(row, {
      lastModifiedOf,
      settled: url !== null && isImageLastModifiedSettled(url),
      analysis: url ? analysisOf({ url, version: lastModifiedOf(url) }) : undefined,
    })
  })
  const summary = summarizeReview(items)

  // ---------- 确认 / 标需换图 ----------
  const [savingCodes, setSavingCodes] = useState<ReadonlySet<string>>(new Set())
  /** 有保存还没回来时不让翻页：还不知道哪些商品会离开当前筛选，直接翻会跳过补上来的那几个。 */
  const saving = savingCodes.size > 0
  const save = async (inputs: ProductImageBatchItemInput[]) => {
    const codes = inputs.map((input) => input.productCode)
    setSavingCodes((current) => new Set([...current, ...codes]))
    try {
      const saved = await batchSaveProductImages(inputs)
      applyRows(saved)
      if (saved.length > 1) message.success(t('planogram.images.confirmedCount', { count: saved.length }))
    } catch (error) {
      // 刚在别处改过的换成最新的内容，卡片还在原位，用户看过再确认
      const changed = reportImageSaveError(error, i18n.language, t)
      if (changed.length > 0) applyRows(changed)
    }
    setSavingCodes((current) => new Set([...current].filter((code) => !codes.includes(code))))
  }
  const confirmAll = (targets: ReviewItem[]) => void save(targets.flatMap((item) => confirmInput(item) ?? []))
  const confident = items.filter((item) => item.status === 'confident')

  // ---------- 翻页 ----------
  const hasNextPage = page * REVIEW_PAGE_SIZE < total
  /** 往后翻：本页有商品已经离开当前筛选时，后面的会往前补，重新取本页才不会漏。 */
  const turnPage = (step: 1 | -1) => {
    const refill = step === 1 && hasLeftFilter(rows, review.filter)
    if (refill) request.reload()
    else setPage(page + step)
    return refill
  }
  // 停在最后一页时这一页的商品都处理完了，刷新后会变成空页：退到现在的最后一页
  const lastPage = Math.max(1, Math.ceil(total / REVIEW_PAGE_SIZE))
  useEffect(() => {
    if (data && data.items.length === 0 && !request.loading && page > lastPage) setPaging({ page: lastPage, pageSize: REVIEW_PAGE_SIZE, filterKey })
  }, [data, filterKey, lastPage, page, request.loading])

  // ---------- 裁剪弹窗 ----------
  const [editing, setEditing] = useState<Editing | null>(null)
  const openPage = (step: 1 | -1) => {
    const refill = turnPage(step)
    setEditing({ productCode: null, step, from: data, seen: new Set(refill ? rows.map((row) => row.productCode) : []) })
  }
  useEffect(() => {
    if (!editing || editing.productCode !== null || request.loading || data === editing.from) return
    const next = editing.step === -1 ? rows[rows.length - 1] : rows.find((row) => !editing.seen?.has(row.productCode))
    setEditing(next ? { productCode: next.productCode } : null)
    if (!next && data) message.info(t('planogram.images.noMore'))
  }, [data, editing, request.loading, rows, t])
  const editingIndex = editing?.productCode ? rows.findIndex((row) => row.productCode === editing.productCode) : -1
  const openAt = (index: number) => setEditing({ productCode: rows[index].productCode })
  const adjust = (item: ReviewItem, file?: File) => setEditing({ productCode: item.row.productCode, file })

  const error = request.error ? resolvePlanogramError(request.error) : null
  const refresh = () => {
    request.reload()
    counts.reload()
    // 刚在别处换过图的，点刷新就要看到新图
    void loadImageLastModified(rows.map(currentImageUrl), true)
    setRetryToken((value) => value + 1)
  }
  // ---------- 切到别的页签再回来 ----------
  const { active } = useKeepAliveContext()
  // 期间可能在设计器里调过图片：不重新取的话，点「确认把握大的」就是照着旧内容确认
  useOnReturn(active, refresh)
  // 裁剪弹窗挂在 body 下，切走时要收掉，否则会盖在别的页面上
  useEffect(() => {
    if (!active) setEditing(null)
  }, [active])

  const filters: { value: ImageReviewFilter; label: string }[] = [
    { value: 'all', label: t('planogram.images.filter.all') },
    { value: 'pending', label: t('planogram.images.state.pending') },
    { value: 'confirmed', label: t('planogram.images.state.confirmed') },
    { value: 'replace', label: t('planogram.images.state.replace') },
  ]

  return (
    <div className="planogram-pane">
      <div className="planogram-toolbar">
        {searchInput}
        <span className="planogram-grade-chips" role="group" aria-label={t('planogram.images.filter.label')}>
          {filters.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              className={`planogram-grade-chip${review.filter === value ? ' is-on' : ''}`}
              aria-pressed={review.filter === value}
              onClick={() => onReviewChange({ ...review, filter: value })}
            >
              {label}{counts.data ? <b>{counts.data[value]}</b> : null}
            </button>
          ))}
        </span>
        {scopeControls}
        <div className="planogram-toolbar-actions">
          <label className="planogram-review-used">
            <Switch size="small" checked={review.usedOnly} onChange={(usedOnly) => onReviewChange({ ...review, usedOnly })} />
            {t('planogram.images.filter.usedOnly')}{counts.data ? ` (${counts.data.used})` : null}
          </label>
          <Tooltip title={t('planogram.common.refresh')}>
            <Button icon={<ReloadOutlined />} aria-label={t('planogram.common.refresh')} loading={request.loading} onClick={refresh} />
          </Tooltip>
        </div>
      </div>
      {error?.kind === 'error' ? (
        <Alert type="error" showIcon message={planogramErrorText(error, i18n.language, (key) => t(key))} action={<a onClick={refresh}>{t('planogram.common.retry')}</a>} />
      ) : null}
      {rows.length > 0 ? (
        <div className="planogram-review-bar">
          <span>
            <Trans i18nKey="planogram.images.pageSummary" values={{ count: rows.length, pending: summary.pending }} components={{ b: <b /> }} />
            {summary.attention > 0 ? <Trans i18nKey="planogram.images.pageAttention" values={{ count: summary.attention }} components={{ b: <b /> }} /> : null}
          </span>
          {canEdit && confident.length > 0 ? (
            <Button type="primary" size="small" icon={<CheckOutlined />} loading={savingCodes.size > 1} disabled={saving || request.loading} onClick={() => confirmAll(confident)}>
              {t('planogram.images.confirmConfident', { count: confident.length })}
            </Button>
          ) : null}
          {summary.loading > 0 ? <span className="planogram-muted-text"><Spin size="small" /> {t('planogram.images.recognizing', { count: summary.loading })}</span> : null}
          <span className="planogram-review-legend">
            <span><i className="is-confirmed" />{t('planogram.images.state.confirmed')}</span>
            <span><i className="is-confident" />{t('planogram.images.legend.confident')}</span>
            <span><i className="is-unsure" />{t('planogram.images.legend.unsure')}</span>
          </span>
          <Pagination
            size="small"
            showLessItems
            className="planogram-review-pages"
            current={page}
            pageSize={REVIEW_PAGE_SIZE}
            total={total}
            disabled={saving}
            showSizeChanger={false}
            onChange={(next) => (next === page + 1 ? turnPage(1) : setPage(next))}
          />
        </div>
      ) : null}
      <Spin spinning={request.loading}>
        {rows.length > 0 ? (
          <div className="planogram-review-grid">
            {items.map((item) => (
              <ImageReviewCard
                key={item.row.productCode}
                item={item}
                canEdit={canEdit}
                saving={savingCodes.has(item.row.productCode)}
                onConfirm={(target) => confirmAll([target])}
                onReplace={(target) => void save([needsReplacementInput(target)])}
                onAdjust={adjust}
              />
            ))}
          </div>
        ) : (
          <div className="planogram-review-empty">
            {data ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('planogram.images.empty')} /> : null}
          </div>
        )}
      </Spin>
      {editing && (editing.productCode === null || editingIndex >= 0) ? (
        <CropDialog
          row={rows[editingIndex] ?? null}
          file={editing.file}
          position={editingIndex >= 0 ? { index: (page - 1) * REVIEW_PAGE_SIZE + editingIndex + 1, total } : undefined}
          onPrev={editingIndex > 0 ? () => openAt(editingIndex - 1) : editingIndex === 0 && page > 1 ? () => openPage(-1) : undefined}
          onNext={editingIndex < 0 ? undefined : editingIndex < rows.length - 1 ? () => openAt(editingIndex + 1) : hasNextPage ? () => openPage(1) : undefined}
          busy={saving}
          onRowsChanged={applyRows}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </div>
  )
}
