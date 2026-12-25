import { MinusOutlined, PlusOutlined } from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import type { FitMode } from './BoardCanvas'
import { MAX_ZOOM, MIN_ZOOM } from './designerLogic'

/** 数字步进器：减号 / 当前值 / 加号，到头时对应按钮禁用。 */
export function Stepper({ value, label, display, min, max, disabled, onStep }: {
  value: number
  label: string
  display: string
  min: number
  max: number
  disabled?: boolean
  onStep: (direction: 1 | -1) => void
}) {
  const { t } = useTranslation()
  return (
    <span className="planogram-designer-stepper" role="group" aria-label={label}>
      <button type="button" disabled={disabled || value <= min} aria-label={t('planogram.designer.decrease', { name: label })} onClick={() => onStep(-1)}><MinusOutlined aria-hidden="true" /></button>
      <output aria-live="polite">{display}</output>
      <button type="button" disabled={disabled || value >= max} aria-label={t('planogram.designer.increase', { name: label })} onClick={() => onStep(1)}><PlusOutlined aria-hidden="true" /></button>
    </span>
  )
}

export function ZoomStepper({ zoom, onStep }: { zoom: number; onStep: (direction: 1 | -1) => void }) {
  const { t } = useTranslation()
  return <Stepper value={zoom} label={t('planogram.designer.toolbar.zoom')} display={`${Math.round(zoom)}%`} min={MIN_ZOOM} max={MAX_ZOOM} onStep={onStep} />
}

const FIT_MODES: ReadonlyArray<{ mode: FitMode; labelKey: string; tipKey: string }> = [
  { mode: 'content', labelKey: 'planogram.designer.toolbar.fitContent', tipKey: 'planogram.designer.toolbar.fitContentTip' },
  { mode: 'bay', labelKey: 'planogram.designer.toolbar.fitBay', tipKey: 'planogram.designer.toolbar.fitBayTip' },
  { mode: 'board', labelKey: 'planogram.designer.toolbar.fitBoard', tipKey: 'planogram.designer.toolbar.fitBoardTip' },
]

/**
 * 适应：内容 / 整节宽 / 整板。用普通按钮而不是 antd Segmented：滚动走开以后再点一次当前方式要能重新对齐，
 * Segmented 点已选中的一项不会触发事件。
 */
export function FitButtons({ fitMode, onFit }: { fitMode: FitMode | null; onFit: (mode: FitMode) => void }) {
  const { t } = useTranslation()
  return (
    <span className="planogram-designer-fit" role="group" aria-label={t('planogram.designer.toolbar.fit')}>
      {FIT_MODES.map(({ mode, labelKey, tipKey }) => (
        <button key={mode} type="button" aria-pressed={fitMode === mode} title={t(tipKey)} onClick={() => onFit(mode)}>{t(labelKey)}</button>
      ))}
    </span>
  )
}
