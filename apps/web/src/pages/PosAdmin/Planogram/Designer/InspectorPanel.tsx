import { ColumnWidthOutlined, CopyOutlined, DeleteOutlined, QuestionCircleOutlined, ScissorOutlined } from '@ant-design/icons'
import { Alert, Button, Input, InputNumber, Select, Tooltip } from 'antd'
import { Trans, useTranslation } from 'react-i18next'
import ProductListImage from '../../../../components/ProductListImage'
import { PLANOGRAM_DECK_THICKNESS_MAX_MM, PLANOGRAM_DECK_THICKNESS_MIN_MM, type HookModelDto, type PlanogramDeckDto, type ProductSpecListItemDto } from '../../../../types/planogram'
import type { DisplayImageState } from '../displayImage/displayImage'
import type { DisplayImages } from '../displayImage/useDisplayImages'
import { deckCeilingAbove, deckFootprint, isDeckItem, isFlatItem, resolveDeckFacingQty, resolveDeckSurfaces } from '../engine/geometry'
import { boardSize } from '../engine/holeGrid'
import { resolveHookQty } from '../engine/hookQty'
import { formatNumber, type ImageReviewFilter } from '../planogramLogic'
import TagToneBadge from '../TagToneBadge'
import { conflictText, type ConflictTextEnv } from './conflictText'
import CroppedThumb from './CroppedThumb'
import { deckItemAt } from './deckText'
import { deckRowItems, findDeck, MAX_BAYS, MAX_GAP_MM, nextLocateGuid, productColor, sortChecklistItems, type DeckRef, type DesignerItem, type Slot } from './designerLogic'
import { CollapseButton, type SidePanel } from './SidePanels'
import ProductQuickActions from './ProductQuickActions'
import { tagToneOf } from './tagDisplay'
import { SalesRankBadge } from './TagModeControl'
import type { DesignerLayout } from './useDesignerLayout'
import { useDesignerStore } from './useDesignerStore'
import type { TagInsights } from './useTagInsights'

interface InspectorPanelProps {
  layout: DesignerLayout
  readOnly: boolean
  language: string
  /** 收起后面板只是隐藏，不卸载：输入到一半的内容还在。 */
  collapsed: boolean
  onToggle: (panel: SidePanel) => void
  onCopyRight: () => void
  onDistribute: () => void
  /** 删除选中的商品；选中的是层板时删层板（连同上面的商品）。 */
  onRemove: () => void
  /** 把选中的层板移到另一节 / 另一行（右栏数字框）。 */
  onMoveDeck: (to: DeckRef) => void
  /** 改选中层板的厚度（mm）。 */
  onDeckThickness: (thicknessMm: number) => void
  onLocate: (guid: string) => void
  /** 方案里各商品的陈列图。 */
  displayImages: DisplayImages
  /** 各商品的下架 / 断货状态和所选区间的销量：选中项里用文字写出来，不只靠价签颜色。 */
  tagInsights: TagInsights
  /** 能不能改图片：看编辑权限，不看方案是不是只读——图片跟着商品走，不属于方案内容。 */
  canEditImages: boolean
  onAdjustImage: (productCode: string) => void
  onReviewImages: (filter: ImageReviewFilter) => void
}

function productName(info: ProductSpecListItemDto | undefined, code: string, language: string): string {
  if (!info) return code
  return language.toLowerCase().startsWith('en') && info.englishName ? info.englishName : info.productName || code
}

/** 一格统计数字。 */
function Stat({ value, label, tone }: { value: string; label: string; tone?: 'danger' }) {
  return (
    <div className="planogram-designer-stat">
      <b className={tone === 'danger' ? 'is-danger' : undefined}>{value}</b>
      <span>{label}</span>
    </div>
  )
}

interface ImageProgressProps {
  items: readonly DesignerItem[]
  displayImages: DisplayImages
  selectedGuid: string | null
  canEdit: boolean
  onLocate: (guid: string) => void
  onReview: (filter: ImageReviewFilter) => void
}

/** 这个方案的图片校对到哪了，按不同商品数计；没有图片的也算待校对。 */
function ImageProgress({ items, displayImages, selectedGuid, canEdit, onLocate, onReview }: ImageProgressProps) {
  const { t } = useTranslation()
  if (displayImages.size === 0) return null
  const states = [...displayImages.values()].map((image) => image.state)
  const count = (...wanted: DisplayImageState[]) => states.filter((state) => wanted.includes(state)).length
  const pending = count('pending', 'none')
  const replace = count('replace')
  const changed = count('changed')
  // 「图片已更换」在校对页里没有单独的筛选：直接在画布上一个个找过去，每个商品只停一次
  const locateChanged = () => {
    const codes = new Set<string>()
    const guids = sortChecklistItems(items).filter((item) => {
      if (displayImages.get(item.productCode)?.state !== 'changed' || codes.has(item.productCode)) return false
      codes.add(item.productCode)
      return true
    }).map((item) => item.guid)
    const next = nextLocateGuid(guids, selectedGuid)
    if (next) onLocate(next)
  }
  return (
    <div className="planogram-designer-image-progress">
      <span><Trans i18nKey="planogram.designer.images.confirmed" values={{ count: count('confirmed') }} components={{ b: <b /> }} /></span>
      {pending > 0 ? <span><Trans i18nKey="planogram.designer.images.pending" values={{ count: pending }} components={{ b: <b className="is-todo" /> }} /></span> : null}
      {replace > 0 ? <span><Trans i18nKey="planogram.designer.images.replace" values={{ count: replace }} components={{ b: <b className="is-todo" /> }} /></span> : null}
      {changed > 0 ? (
        <Tooltip title={t('planogram.designer.images.changedTip')}>
          <Button type="link" size="small" className="planogram-inline-link" onClick={locateChanged}>{t('planogram.designer.images.changed', { count: changed })}</Button>
        </Tooltip>
      ) : null}
      {canEdit && pending + replace > 0 ? (
        <Button type="link" size="small" className="planogram-inline-link planogram-designer-image-review" onClick={() => onReview(pending > 0 ? 'pending' : 'replace')}>
          {t('planogram.designer.images.review')}
        </Button>
      ) : null}
    </div>
  )
}

/** 右栏：选中项（商品或层板）属性 / 方案信息 / 统计与冲突清单。所有数字输入都是受控的，改动走 store（一次操作一个撤销快照）。 */
export default function InspectorPanel(props: InspectorPanelProps) {
  const { layout, readOnly, language, collapsed, onToggle, onCopyRight, onDistribute, onRemove, onMoveDeck, onDeckThickness, onLocate, displayImages, tagInsights, canEditImages, onAdjustImage, onReviewImages } = props
  const { t } = useTranslation()
  const specs = useDesignerStore((state) => state.specs)
  const hooks = useDesignerStore((state) => state.hooks)
  const selectedGuid = useDesignerStore((state) => state.selectedGuid)
  const selectedDeck = useDesignerStore((state) => state.selectedDeck)
  const setHeader = useDesignerStore((state) => state.setHeader)
  const patchItem = useDesignerStore((state) => state.patchItem)
  const moveItem = useDesignerStore((state) => state.moveItem)
  const { doc, shelf, ctx, stats, conflicts, conflictsByGuid } = layout

  const item: DesignerItem | undefined = selectedGuid ? doc.items.find((candidate) => candidate.guid === selectedGuid) : undefined
  const info = item ? specs[item.productCode] : undefined
  const hook: HookModelDto | undefined = item ? hooks.find((candidate) => candidate.guid === item.hookModelGuid) : undefined
  const entry = item ? layout.placed.find((candidate) => candidate.item.guid === item.guid) : undefined
  // 选中的层板（和选中的商品互斥）
  const deck = selectedDeck ? findDeck(doc.decks, selectedDeck) : undefined
  // 摆在层板 / 底板上的面位数：有的话和挂钩分开报
  const deckFacings = doc.items.filter(isDeckItem).length
  const env: ConflictTextEnv = {
    bayCount: doc.bayCount,
    gapXMm: doc.gapXMm,
    gapYMm: doc.gapYMm,
    holeCols: shelf?.holeCols ?? 0,
    holeRows: shelf?.holeRows ?? 0,
  }

  const move = (slot: Partial<Slot>) => {
    if (!item) return
    moveItem(item.guid, { bayIndex: slot.bayIndex ?? item.bayIndex, holeCol: slot.holeCol ?? item.holeCol, holeRow: slot.holeRow ?? item.holeRow }, { coalesce: true })
  }

  // ---------- 选中的层板 ----------
  const renderDeck = (target: PlanogramDeckDto) => {
    const surfaces = ctx ? resolveDeckSurfaces(ctx.shelf, ctx.decks) : null
    const surface = surfaces?.get(target.bayIndex)?.find((candidate) => candidate.holeRow === target.holeRow)
    // 上方净高：到上一层层板的下表面（没有就到板顶）；摆上去的商品还要再留出上下间距
    const room = surfaces && surface ? surface.top - deckCeilingAbove(surfaces, target.bayIndex, surface.top) : null
    const count = deckRowItems(doc.items, target).length
    return (
      <>
        <div className="planogram-designer-field is-block" role="group" aria-label={t('planogram.designer.inspector.position')}>
          <span className="planogram-designer-field-grid is-2">
            <InputNumber size="small" min={1} max={Math.max(1, doc.bayCount)} precision={0} disabled={readOnly} value={target.bayIndex} prefix={<span className="planogram-unit">{t('planogram.designer.inspector.bay')}</span>} aria-label={t('planogram.designer.inspector.bay')} onChange={(value) => value !== null && onMoveDeck({ bayIndex: value, holeRow: target.holeRow })} />
            <InputNumber size="small" min={1} max={Math.max(1, shelf?.holeRows ?? 1)} precision={0} disabled={readOnly} value={target.holeRow} prefix={<span className="planogram-unit">{t('planogram.designer.inspector.row')}</span>} aria-label={t('planogram.designer.inspector.row')} onChange={(value) => value !== null && onMoveDeck({ bayIndex: target.bayIndex, holeRow: value })} />
          </span>
        </div>
        <div className="planogram-designer-field">
          <span className="planogram-designer-field-label">{t('planogram.designer.inspector.deckThickness')}</span>
          <InputNumber
            size="small"
            className="planogram-designer-field-control"
            min={PLANOGRAM_DECK_THICKNESS_MIN_MM}
            max={PLANOGRAM_DECK_THICKNESS_MAX_MM}
            precision={0}
            disabled={readOnly}
            value={target.thicknessMm}
            suffix={<span className="planogram-unit">mm</span>}
            aria-label={t('planogram.designer.inspector.deckThickness')}
            onChange={(value) => value !== null && onDeckThickness(value)}
          />
        </div>
        <div className="planogram-designer-hint">
          {room !== null ? (
            <div>{t('planogram.designer.inspector.deckInfo', { room: formatNumber(room), fit: formatNumber(Math.max(0, room - doc.gapYMm)), count })}</div>
          ) : null}
          <div>{t('planogram.designer.inspector.deckHint')}</div>
        </div>
        {readOnly ? null : (
          <div className="planogram-designer-actions">
            <Button size="small" danger icon={<DeleteOutlined />} onClick={onRemove} className="planogram-designer-actions-end">{t('planogram.designer.inspector.deckRemove')}</Button>
          </div>
        )}
      </>
    )
  }

  // ---------- 选中项 ----------
  const renderSelected = () => {
    if (deck) return renderDeck(deck)
    if (!item) {
      return <p className="planogram-designer-empty-note">{t('planogram.designer.inspector.emptyHint')}</p>
    }
    const spec = info?.spec
    // 摆在层板 / 底板上的商品：不用挂钩、没有孔位，位置由这一层的先后顺序决定
    const onDeck = isDeckItem(item)
    const resolved = hook && spec ? resolveHookQty(hook, spec.depthMm, spec.hookQtyOverrides) : null
    const itemConflicts = conflictsByGuid.get(item.guid) ?? []
    const geometry = entry?.geometry
    const board = shelf ? boardSize(shelf) : null
    const hookOptions = hooks
      .filter((candidate) => candidate.isActive || candidate.guid === item.hookModelGuid)
      .map((candidate) => ({
        value: candidate.guid,
        label: candidate.isActive
          ? t('planogram.designer.hookOption', { name: candidate.name, arm: formatNumber(candidate.armLengthMm) })
          : t('planogram.designer.hookOptionInactive', { name: candidate.name }),
      }))
    const qtyAuto = resolved?.effective ?? 0
    const tone = tagToneOf(tagInsights.lookup.status.get(item.productCode))
    // 手里有这个商品的销量才写：价签在显示销量、或者开着销量排名时才会去查，并且要已经取到
    const sales = tagInsights.lookup.sales.get(item.productCode)
    // 在本方案里的销量排名（销量排在前 30% 的才有）
    const rank = tagInsights.ranks.get(item.productCode)
    const uncropped = info?.productImage ? (
      <ProductListImage src={info.productImage} size={38} radius={6} />
    ) : (
      <div className="planogram-designer-thumb" style={{ width: 38, height: 38, background: productColor(item.productCode) }}>
        {productName(info, item.productCode, language).slice(0, 2)}
      </div>
    )
    const head = (
      <div className="planogram-designer-selected-head">
        <CroppedThumb key={item.productCode} image={displayImages.get(item.productCode)} maxWidth={52} maxHeight={132} fallback={uncropped} />
        <div className="planogram-designer-selected-text">
          <div className="planogram-designer-selected-name">{productName(info, item.productCode, language)}</div>
          <div className="planogram-muted-text planogram-small planogram-mono">
            {info?.itemNumber || item.productCode}{info ? ` · $${info.retailPrice.toFixed(2)}` : ''}
          </div>
          {tone || rank || sales !== undefined ? (
            <div className="planogram-designer-selected-tag">
              {tone ? <TagToneBadge tone={tone} /> : null}
              {rank ? <SalesRankBadge rank={rank} /> : null}
              {rank ? <span className="planogram-muted-text planogram-small">{t('planogram.designer.tag.rankPlace', { rank: rank.rank, total: rank.total })}</span> : null}
              {sales !== undefined ? <span className="planogram-muted-text planogram-small">{t('planogram.designer.tag.salesNote', { qty: formatNumber(sales) })}</span> : null}
            </div>
          ) : null}
          {spec ? (
            <div className="planogram-muted-text planogram-small">
              {t('planogram.designer.inspector.package', { w: formatNumber(spec.widthMm), h: formatNumber(spec.heightMm), t: formatNumber(spec.depthMm) })}
            </div>
          ) : null}
          {spec && canEditImages ? (
            <Button size="small" icon={<ScissorOutlined />} className="planogram-designer-adjust-image" onClick={() => onAdjustImage(item.productCode)}>{t('planogram.designer.images.adjust')}</Button>
          ) : null}
        </div>
      </div>
    )
    const changedAlert = item.specChanged ? <Alert className="planogram-designer-mini-alert" type="warning" showIcon message={t('planogram.designer.inspector.specChanged')} /> : null
    const conflictList = itemConflicts.length > 0 ? (
      <ul className="planogram-designer-conflict-list is-inline">
        {itemConflicts.map((conflict, index) => (
          <li key={`${conflict.code}-${conflict.otherItemGuid ?? ''}-${index}`} className={conflict.severity === 'error' ? 'is-error' : 'is-warn'}>
            {conflictText(t, conflict, env)}
          </li>
        ))}
      </ul>
    ) : null
    if (onDeck) {
      // 平放：正面看到的是叠起来的那一条，件数是「这一叠摞几件」；立放：件数是「一个面位里前后摆几件」
      const flat = isFlatItem(item)
      const qtyLabel = flat ? t('planogram.designer.inspector.perStack') : t('planogram.designer.inspector.perFacing')
      const qtyNote = !spec
        ? t('planogram.designer.inspector.deckItemNoSpec')
        : flat
          ? t('planogram.designer.inspector.perStackNote', { count: resolveDeckFacingQty(item), height: formatNumber(deckFootprint(spec, item).heightMm) })
          : t('planogram.designer.inspector.perFacingNote', { count: resolveDeckFacingQty(item) })
      return (
        <>
          {head}
          {changedAlert}
          <div className="planogram-designer-field">
            <span className="planogram-designer-field-label">{t('planogram.designer.inspector.deckPose')}</span>
            <Select
              size="small"
              className="planogram-designer-field-control is-wide"
              disabled={readOnly}
              value={flat ? 3 : 2}
              aria-label={t('planogram.designer.inspector.deckPose')}
              options={[
                { value: 2, label: t('planogram.designer.inspector.deckPoseUpright') },
                { value: 3, label: t('planogram.designer.inspector.deckPoseFlat') },
              ]}
              onChange={(value) => patchItem(item.guid, { itemType: value === 3 ? 3 : 2 })}
            />
          </div>
          <div className="planogram-designer-field">
            <span className="planogram-designer-field-label">{qtyLabel}</span>
            <InputNumber
              size="small"
              className="planogram-designer-field-control"
              min={1}
              max={999}
              precision={0}
              disabled={readOnly}
              value={item.perHookQty}
              placeholder="1"
              aria-label={qtyLabel}
              onChange={(value) => patchItem(item.guid, { perHookQty: value === null ? null : Math.max(1, Math.round(value)) })}
            />
          </div>
          <div className="planogram-designer-hint">
            <div>{deckItemAt(t, item)}</div>
            <div>{qtyNote}</div>
            <div>{t('planogram.designer.inspector.deckItemHint')}</div>
          </div>
          {conflictList}
          {readOnly ? null : (
            <div className="planogram-designer-actions">
              <Button size="small" icon={<CopyOutlined />} onClick={onCopyRight}>{t('planogram.designer.float.copyRight')}</Button>
              <Button size="small" danger icon={<DeleteOutlined />} onClick={onRemove} className="planogram-designer-actions-end">{t('planogram.designer.float.remove')}</Button>
            </div>
          )}
        </>
      )
    }
    return (
      <>
        {head}
        {changedAlert}
        <div className="planogram-designer-field">
          <span className="planogram-designer-field-label">{t('planogram.designer.inspector.hook')}</span>
          <Select
            size="small"
            className="planogram-designer-field-control is-wide"
            value={item.hookModelGuid}
            disabled={readOnly}
            aria-label={t('planogram.designer.inspector.hook')}
            options={hookOptions.length > 0 ? hookOptions : [{ value: item.hookModelGuid, label: item.hookModelGuid }]}
            onChange={(value) => patchItem(item.guid, { hookModelGuid: value })}
          />
        </div>
        <div className="planogram-designer-field is-block" role="group" aria-label={t('planogram.designer.inspector.position')}>
          <span className="planogram-designer-field-grid is-3">
            <InputNumber size="small" min={1} max={MAX_BAYS} precision={0} disabled={readOnly} value={item.bayIndex} prefix={<span className="planogram-unit">{t('planogram.designer.inspector.bay')}</span>} aria-label={t('planogram.designer.inspector.bay')} onChange={(value) => value !== null && move({ bayIndex: value })} />
            <InputNumber size="small" min={1} max={Math.max(1, shelf?.holeCols ?? 1)} precision={0} disabled={readOnly} value={item.holeCol} prefix={<span className="planogram-unit">{t('planogram.designer.inspector.col')}</span>} aria-label={t('planogram.designer.inspector.col')} onChange={(value) => value !== null && move({ holeCol: value })} />
            <InputNumber size="small" min={1} max={Math.max(1, shelf?.holeRows ?? 1)} precision={0} disabled={readOnly} value={item.holeRow} prefix={<span className="planogram-unit">{t('planogram.designer.inspector.row')}</span>} aria-label={t('planogram.designer.inspector.row')} onChange={(value) => value !== null && move({ holeRow: value })} />
          </span>
        </div>
        <div className="planogram-designer-field">
          <span className="planogram-designer-field-label">{t('planogram.designer.inspector.perHook')}</span>
          <InputNumber
            size="small"
            className="planogram-designer-field-control"
            min={1}
            max={999}
            precision={0}
            disabled={readOnly}
            value={item.perHookQty}
            placeholder={qtyAuto > 0 ? t('planogram.designer.inspector.perHookAuto', { count: qtyAuto }) : undefined}
            aria-label={t('planogram.designer.inspector.perHook')}
            onChange={(value) => patchItem(item.guid, { perHookQty: value === null ? null : Math.max(1, Math.round(value)) })}
          />
        </div>
        <div className="planogram-designer-hint">
          {hook && spec && resolved ? (
            <>
              {t('planogram.designer.inspector.suggest', {
                count: resolved.auto,
                arm: formatNumber(hook.armLengthMm),
                reserve: formatNumber(hook.tipReserveMm),
                depth: formatNumber(spec.depthMm),
              })}{' '}
              {t('planogram.designer.inspector.hookTotal', { count: item.perHookQty ?? resolved.effective })}
            </>
          ) : (
            t('planogram.designer.inspector.noSpecHint')
          )}
          {geometry && board ? (
            <div>
              {t('planogram.designer.inspector.clearance', {
                left: formatNumber(geometry.left),
                right: formatNumber(board.widthMm - geometry.right),
                top: formatNumber(geometry.top),
                bottom: formatNumber(board.heightMm - geometry.bottom),
                gapX: formatNumber(doc.gapXMm),
                gapY: formatNumber(doc.gapYMm),
              })}
            </div>
          ) : null}
        </div>
        {conflictList}
        {readOnly ? null : (
          <div className="planogram-designer-actions">
            <Button size="small" icon={<CopyOutlined />} onClick={onCopyRight}>{t('planogram.designer.float.copyRight')}</Button>
            <Button size="small" icon={<ColumnWidthOutlined />} onClick={onDistribute}>{t('planogram.designer.float.distribute')}</Button>
            <Button size="small" danger icon={<DeleteOutlined />} onClick={onRemove} className="planogram-designer-actions-end">{t('planogram.designer.float.remove')}</Button>
          </div>
        )}
      </>
    )
  }

  // ---------- 冲突清单（统计卡片里，最多列 8 个条目，点击定位） ----------
  const errorGuids = layout.locateList
  const conflictRows = errorGuids.slice(0, 8).map((guid) => {
    const target = doc.items.find((candidate) => candidate.guid === guid)
    const list = conflictsByGuid.get(guid) ?? []
    const first = list.find((candidate) => candidate.severity === 'error') ?? list[0]
    if (!target || !first) return null
    // 层板商品写「第几行层板 · 左起第几个」，挂钩商品写「节·列·行」
    const where = isDeckItem(target) ? deckItemAt(t, target) : t('planogram.designer.stats.conflictAt', { at: `${target.bayIndex}·${target.holeCol}·${target.holeRow}` })
    return { guid, name: productName(specs[target.productCode], target.productCode, language), text: conflictText(t, first, env), where }
  }).filter((row): row is { guid: string; name: string; text: string; where: string } => row !== null)

  return (
    <div className="planogram-designer-right" hidden={collapsed}>
      <section className="planogram-designer-card-box" aria-label={deck ? t('planogram.designer.inspector.deck') : t('planogram.designer.inspector.selected')}>
        <h3>
          {deck ? t('planogram.designer.inspector.deck') : t('planogram.designer.inspector.selected')}
          <span className="planogram-designer-right-end">
            {/* 挂钩商品在标题右边写孔位；层板商品的位置文字长，写在下面 */}
            {item && !deck && !isDeckItem(item) ? <span className="planogram-muted-text planogram-small">{t('planogram.designer.inspector.at', { bay: item.bayIndex, col: item.holeCol, row: item.holeRow })}</span> : null}
            <CollapseButton panel="inspector" onToggle={onToggle} />
          </span>
        </h3>
        {renderSelected()}
      </section>
      <ProductQuickActions info={info} />

      <section className="planogram-designer-card-box" aria-label={t('planogram.designer.inspector.plan')}>
        <h3>{t('planogram.designer.inspector.plan')}</h3>
        <div className="planogram-designer-field">
          <span className="planogram-designer-field-label">{t('planogram.designer.inspector.name')}</span>
          <Input
            size="small"
            className="planogram-designer-field-control is-wide"
            value={doc.name}
            maxLength={100}
            disabled={readOnly}
            status={doc.name.trim() ? undefined : 'error'}
            aria-label={t('planogram.designer.inspector.name')}
            onChange={(event) => setHeader({ name: event.target.value })}
          />
        </div>
        <div className="planogram-designer-field">
          <span className="planogram-designer-field-label">{t('planogram.designer.inspector.notes')}</span>
          <Input
            size="small"
            className="planogram-designer-field-control is-wide"
            value={doc.notes}
            maxLength={500}
            disabled={readOnly}
            aria-label={t('planogram.designer.inspector.notes')}
            onChange={(event) => setHeader({ notes: event.target.value })}
          />
        </div>
        <div className="planogram-designer-field">
          <span className="planogram-designer-field-label">{t('planogram.designer.inspector.shelfBays')}</span>
          <span className="planogram-designer-field-text" title={shelf ? shelf.name : undefined}>
            {shelf ? `${shelf.name} · ${t('planogram.designer.bays', { count: doc.bayCount })}` : t('planogram.designer.inspector.noShelf')}
          </span>
        </div>
        <div className="planogram-designer-field is-block">
          <span className="planogram-designer-field-label">
            {t('planogram.designer.inspector.gap')}{' '}
            <Tooltip title={t('planogram.designer.inspector.gapNote')}>
              <QuestionCircleOutlined className="planogram-muted-text" aria-label={t('planogram.designer.inspector.gapNote')} tabIndex={0} />
            </Tooltip>
          </span>
          <span className="planogram-designer-field-grid is-2">
            <InputNumber size="small" min={0} max={MAX_GAP_MM} precision={0} disabled={readOnly} value={doc.gapXMm} prefix={<span className="planogram-unit">{t('planogram.designer.inspector.gapX')}</span>} suffix={<span className="planogram-unit">mm</span>} aria-label={t('planogram.designer.inspector.gapX')} onChange={(value) => value !== null && setHeader({ gapXMm: value })} />
            <InputNumber size="small" min={0} max={MAX_GAP_MM} precision={0} disabled={readOnly} value={doc.gapYMm} prefix={<span className="planogram-unit">{t('planogram.designer.inspector.gapY')}</span>} suffix={<span className="planogram-unit">mm</span>} aria-label={t('planogram.designer.inspector.gapY')} onChange={(value) => value !== null && setHeader({ gapYMm: value })} />
          </span>
        </div>
      </section>

      <section className="planogram-designer-card-box" aria-label={t('planogram.designer.stats.title')}>
        <h3>{t('planogram.designer.stats.title')}</h3>
        <div className="planogram-designer-stats">
          <Stat value={String(stats.skuCount)} label={t('planogram.designer.stats.sku')} />
          <Stat value={String(stats.itemCount - deckFacings)} label={t('planogram.designer.stats.hooks')} />
          {deckFacings > 0 ? <Stat value={String(deckFacings)} label={t('planogram.designer.stats.deckFacings')} /> : null}
          <Stat value={String(stats.unitCount)} label={t('planogram.designer.stats.units')} />
          <Stat value={`${stats.fillPercent}%`} label={t('planogram.designer.stats.fill')} />
          <Stat value={String(stats.conflictCount)} label={t('planogram.designer.stats.conflicts')} tone={stats.conflictCount > 0 ? 'danger' : undefined} />
          <Stat value={`$${formatNumber(stats.retailValue)}`} label={t('planogram.designer.stats.value')} />
        </div>
        <ImageProgress items={doc.items} displayImages={displayImages} selectedGuid={selectedGuid} canEdit={canEditImages} onLocate={onLocate} onReview={onReviewImages} />
        {ctx && conflicts.some((entry) => entry.severity === 'warn') ? (
          <div className="planogram-field-note planogram-warn-text">{t('planogram.designer.stats.warnCount', { count: new Set(conflicts.filter((entry) => entry.severity === 'warn').map((entry) => entry.itemGuid)).size })}</div>
        ) : null}
        {conflictRows.length > 0 ? (
          <ul className="planogram-designer-conflict-list" aria-label={t('planogram.designer.stats.conflictList')}>
            {conflictRows.map((row) => (
              <li key={row.guid}>
                <button type="button" onClick={() => onLocate(row.guid)}>
                  <span className="planogram-designer-conflict-name">{row.name}</span>
                  <span className="planogram-muted-text planogram-small">{row.where} · {row.text}</span>
                </button>
              </li>
            ))}
            {errorGuids.length > conflictRows.length ? (
              <li className="planogram-muted-text planogram-small">{t('planogram.designer.stats.conflictMore', { count: errorGuids.length - conflictRows.length })}</li>
            ) : null}
          </ul>
        ) : null}
      </section>
    </div>
  )
}
