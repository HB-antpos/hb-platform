import { ArrowLeftOutlined, FilePdfOutlined } from '@ant-design/icons'
import { Alert, Button } from 'antd'
import { useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { PlanogramSnapshotDto } from '../../../../types/planogram'
import { useDisplayImages } from '../displayImage/useDisplayImages'
import { buildPlaced } from '../engine/geometry'
import { buildPdfModel, sourceFromSnapshot } from '../export/sheetLogic'
import { formatUpdatedAt } from '../planogramLogic'
import BoardCanvas, { type BoardCanvasHandle, type BoardCanvasLabels } from './BoardCanvas'
import { useCanvasZoom } from './canvasHooks'
import type { DisplayConflict } from './useDesignerLayout'
import { FitButtons, ZoomStepper } from './ZoomControls'

interface VersionPreviewProps {
  snapshot: PlanogramSnapshotDto
  language: string
  /** 与设计器主画布同一套画布文案。 */
  labels: BoardCanvasLabels
  conflictText: (conflict: DisplayConflict) => string
  onBack: () => void
  onExportPdf: () => void
}

const noop = () => undefined
const noHint = () => ({ ok: true, line1: '' })

/**
 * 历史版本只读预览：用 getPlanVersion 的快照数据，在同一个 BoardCanvas 的只读模式里显示（占位几何与设计器同一套）。
 * 不进入编辑、不碰当前草稿的 store（设计器主体只是被隐藏，返回后原样还在）；顶部横幅说明版本信息，可返回当前草稿或导出该版本 PDF。
 */
export default function VersionPreview({ snapshot, language, labels, conflictText, onBack, onExportPdf }: VersionPreviewProps) {
  const { t } = useTranslation()
  // 快照 → 画布输入：与 PDF 同一个模型（布局上下文、商品行、冲突、序号），不再另组一份
  const model = useMemo(() => buildPdfModel(sourceFromSnapshot(snapshot)), [snapshot])
  const placed = useMemo(() => (model.ctx ? buildPlaced(model.ctx, model.items) : []), [model])
  const displayImages = useDisplayImages(useMemo(() => Object.values(model.specs), [model]))
  const [selectedGuid, setSelectedGuid] = useState<string | null>(null)
  const canvasRef = useRef<BoardCanvasHandle | null>(null)
  // 默认视图与设计器一致：有商品时适应内容，空方案看整板
  const view = useCanvasZoom(canvasRef, model.items.length > 0 ? 'content' : 'board')

  return (
    <div className="planogram-designer-preview">
      <Alert
        type="info"
        showIcon
        message={t('planogram.versions.previewBanner', { version: snapshot.version, time: formatUpdatedAt(snapshot.publishedAt, true), by: snapshot.publishedBy || '—' })}
        description={t('planogram.versions.previewNote')}
        action={
          <span className="planogram-designer-preview-actions">
            <Button size="small" icon={<FilePdfOutlined />} onClick={onExportPdf}>{t('planogram.versions.exportThis')}</Button>
            <Button size="small" type="primary" icon={<ArrowLeftOutlined />} onClick={onBack}>{t('planogram.versions.backToDraft')}</Button>
          </span>
        }
      />
      <div className="planogram-designer-toolbar" role="toolbar" aria-label={t('planogram.designer.toolbar.aria')}>
        <span className="planogram-designer-toolbar-label">{t('planogram.designer.toolbar.zoom')}</span>
        <ZoomStepper zoom={view.zoom} onStep={view.step} />
        <span className="planogram-designer-toolbar-label">{t('planogram.designer.toolbar.fit')}</span>
        <FitButtons fitMode={view.fitMode} onFit={view.fit} />
        <span className="planogram-designer-toolbar-end planogram-muted-text planogram-small">
          {t('planogram.versions.previewStats', { sku: snapshot.stats.skuCount, hooks: snapshot.stats.itemCount, units: snapshot.stats.unitCount })}
        </span>
      </div>
      <div className="planogram-designer-canvas-card">
        <BoardCanvas
          ref={canvasRef}
          ctx={model.ctx}
          items={model.items}
          placed={placed}
          specs={model.specs}
          conflictsByGuid={model.conflictsByGuid}
          selectedGuid={selectedGuid}
          zoom={view.zoom}
          showHoles
          showRulers
          showTags
          showImages
          displayImages={displayImages}
          snapMode="hole"
          readOnly
          language={language}
          labels={labels}
          conflictText={conflictText}
          externalHint={null}
          describeHint={noHint}
          onSelect={setSelectedGuid}
          onMoveItem={noop}
          onRejectMove={noop}
          onCopyRight={noop}
          onDistribute={noop}
          onRemove={noop}
          onZoomChange={view.onZoomChange}
          onViewportResize={view.onViewportResize}
          onTabSelect={() => false}
          emptyText={t('planogram.designer.canvas.noShelf')}
        />
      </div>
    </div>
  )
}
