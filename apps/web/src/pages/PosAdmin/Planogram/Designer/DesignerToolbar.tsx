import { CheckCircleOutlined, PlusOutlined, WarningOutlined } from '@ant-design/icons'
import { Button, Checkbox, Segmented, Select, Tooltip } from 'antd'
import { useTranslation } from 'react-i18next'
import type { ShelfModelDto } from '../../../../types/planogram'
import type { CanvasSnapMode, FitMode } from './BoardCanvas'
import { MAX_BAYS, MIN_BAYS } from './designerLogic'
import type { TagMode } from './tagDisplay'
import TagModeControl from './TagModeControl'
import type { TagInsights } from './useTagInsights'
import { FitButtons, Stepper, ZoomStepper } from './ZoomControls'

interface DesignerToolbarProps {
  shelfModels: readonly ShelfModelDto[]
  shelfModelGuid: string
  bayCount: number
  zoom: number
  fitMode: FitMode | null
  showHoles: boolean
  showRulers: boolean
  showTags: boolean
  /** 商品方块里显示商品图（每次打开设计器都是开，不记忆）。 */
  showImages: boolean
  showCodes: boolean
  /** 价签内容（价格 / 销量）、销量区间和取数状态；只读方案也能切，它不改方案。 */
  tagInsights: TagInsights
  snapMode: CanvasSnapMode
  conflictCount: number
  readOnly: boolean
  onTagModeChange: (mode: TagMode) => void
  onShelfChange: (guid: string) => void
  onBayCountChange: (count: number) => void
  /** 加一块层板（摆放不挂的商品用）；加在哪一节、哪一行由外层决定。 */
  onAddDeck: () => void
  onZoomStep: (direction: 1 | -1) => void
  onFit: (mode: FitMode) => void
  onToggle: (key: 'holes' | 'rulers' | 'tags' | 'images' | 'codes', value: boolean) => void
  onSnapChange: (mode: CanvasSnapMode) => void
  onLocate: () => void
}

/** 工具栏：货架型号 / 节数 / 加层板 / 缩放 / 显示开关 / 价签内容 / 吸附方式 / 冲突定位。切换货架或减少节数不会自动挪动商品，只会重新校验并标红。 */
export default function DesignerToolbar(props: DesignerToolbarProps) {
  const { shelfModels, shelfModelGuid, bayCount, zoom, fitMode, showHoles, showRulers, showTags, showImages, showCodes, tagInsights, snapMode, conflictCount, readOnly } = props
  const { t } = useTranslation()
  return (
    <div className="planogram-designer-toolbar" role="toolbar" aria-label={t('planogram.designer.toolbar.aria')}>
      <label className="planogram-designer-toolbar-label" htmlFor="planogram-designer-shelf">{t('planogram.designer.toolbar.shelf')}</label>
      <Select
        id="planogram-designer-shelf"
        className="planogram-designer-shelf-select"
        value={shelfModelGuid}
        disabled={readOnly}
        onChange={props.onShelfChange}
        options={shelfModels.map((model) => ({ value: model.guid, label: model.isActive ? model.name : t('planogram.designer.toolbar.shelfInactive', { name: model.name }) }))}
      />
      <span className="planogram-designer-toolbar-label">{t('planogram.designer.toolbar.bays')}</span>
      <Stepper value={bayCount} label={t('planogram.designer.toolbar.bays')} display={String(bayCount)} min={MIN_BAYS} max={MAX_BAYS} disabled={readOnly} onStep={(direction) => props.onBayCountChange(bayCount + direction)} />
      <Tooltip title={t('planogram.designer.toolbar.addDeckTip')}>
        <Button size="small" icon={<PlusOutlined />} disabled={readOnly} onClick={props.onAddDeck}>{t('planogram.designer.toolbar.addDeck')}</Button>
      </Tooltip>
      <span className="planogram-designer-vsep" aria-hidden="true" />
      <span className="planogram-designer-toolbar-label">{t('planogram.designer.toolbar.zoom')}</span>
      <ZoomStepper zoom={zoom} onStep={props.onZoomStep} />
      <span className="planogram-designer-toolbar-label">{t('planogram.designer.toolbar.fit')}</span>
      <FitButtons fitMode={fitMode} onFit={props.onFit} />
      <span className="planogram-designer-vsep" aria-hidden="true" />
      <span className="planogram-designer-toolbar-label">{t('planogram.designer.toolbar.show')}</span>
      <Checkbox checked={showHoles} onChange={(event) => props.onToggle('holes', event.target.checked)}>{t('planogram.designer.toolbar.holes')}</Checkbox>
      <Checkbox checked={showRulers} onChange={(event) => props.onToggle('rulers', event.target.checked)}>{t('planogram.designer.toolbar.rulers')}</Checkbox>
      <Checkbox checked={showTags} onChange={(event) => props.onToggle('tags', event.target.checked)}>{t('planogram.designer.toolbar.tags')}</Checkbox>
      <Checkbox checked={showImages} onChange={(event) => props.onToggle('images', event.target.checked)}>{t('planogram.designer.toolbar.images')}</Checkbox>
      <Checkbox checked={showCodes} onChange={(event) => props.onToggle('codes', event.target.checked)}>{t('planogram.designer.toolbar.codes')}</Checkbox>
      <span className="planogram-designer-vsep" aria-hidden="true" />
      <TagModeControl insights={tagInsights} onModeChange={props.onTagModeChange} />
      <span className="planogram-designer-vsep" aria-hidden="true" />
      <span className="planogram-designer-toolbar-label">{t('planogram.designer.toolbar.snap')}</span>
      <Segmented<CanvasSnapMode>
        size="small"
        value={snapMode}
        onChange={props.onSnapChange}
        aria-label={t('planogram.designer.toolbar.snap')}
        options={[
          { label: t('planogram.designer.toolbar.snapHole'), value: 'hole' },
          { label: t('planogram.designer.toolbar.snapFree'), value: 'free' },
        ]}
      />
      <span className="planogram-designer-toolbar-end">
        {conflictCount > 0 ? (
          <Button size="small" danger icon={<WarningOutlined />} onClick={props.onLocate}>
            {t('planogram.designer.toolbar.conflictLocate', { count: conflictCount })}
          </Button>
        ) : (
          <span className="planogram-designer-ok-tag"><CheckCircleOutlined aria-hidden="true" /> {t('planogram.designer.toolbar.noConflict')}</span>
        )}
      </span>
    </div>
  )
}
