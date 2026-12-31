import { Modal, Spin, Tag } from 'antd'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { listProductSpecs } from '../../../../services/planogramService'
import type { ProductSpecListItemDto } from '../../../../types/planogram'
import { PRODUCT_IMAGE_BATCH_MAX } from '../../../../types/planogram'
import { usePlanogramRequest } from '../usePlanogramRequest'
import CropEditor from './CropEditor'
import { resolveDisplayImage, seriesPrefixOf } from './displayImage'
import { useImageLastModified } from './imageLastModified'
import ImageStateTag from './ImageStateTag'
import SeriesApplyDialog from './SeriesApplyDialog'
import { sameSeries, type SeriesReference } from './seriesLogic'
import './displayImage.css'

interface CropDialogProps {
  /** 正在调整的商品；null = 下一页还在加载。 */
  row: ProductSpecListItemDto | null
  /** 打开时就带着选好的陈列专用图。 */
  file?: File
  position?: { index: number; total: number }
  onPrev?: () => void
  onNext?: () => void
  /** 外面还有保存没回来：先不提交也不换商品，否则翻页会漏掉商品。 */
  busy?: boolean
  /** 商品资料变了：保存成功（一个或整个系列），或者没保存成、换成别处刚改过的内容。 */
  onRowsChanged: (rows: ProductSpecListItemDto[]) => void
  onClose: () => void
}

/** 调整一个商品的陈列图片：裁剪、旋转、换陈列专用图、标需换图，以及把框套用到同系列。图片校对页和设计器共用。 */
export default function CropDialog({ row, file, position, onPrev, onNext, busy = false, onRowsChanged, onClose }: CropDialogProps) {
  const { t } = useTranslation()
  const [reference, setReference] = useState<SeriesReference | null>(null)
  const prefix = seriesPrefixOf(row?.itemNumber)
  // 只用来显示同系列有几个；在同一个系列里切换商品时键不变，不会重复请求
  const seriesRequest = usePlanogramRequest(prefix ? `series:${prefix}` : null, (signal) => (
    listProductSpecs({ keyword: prefix ?? undefined, status: 'set', page: 1, pageSize: PRODUCT_IMAGE_BATCH_MAX, sortByItemNumber: true }, signal)
  ))
  const seriesCount = prefix ? sameSeries(seriesRequest.data?.items ?? [], prefix).length : 0
  const lastModifiedOf = useImageLastModified([])

  return (
    <>
      <Modal
        open
        className="planogram-crop-dialog"
        width="min(1240px, calc(100vw - 48px))"
        style={{ top: 32 }}
        title={(
          <span className="planogram-crop-heading">
            {t('planogram.images.crop.title')}
            {row ? (
              <>
                <span className="planogram-mono">{row.itemNumber || row.productCode}</span>
                <span className="planogram-crop-heading-name">{row.englishName || row.productName}</span>
                <ImageStateTag state={resolveDisplayImage(row, lastModifiedOf).state} />
                {row.spec?.imageCrop?.note ? <Tag>{row.spec.imageCrop.note}</Tag> : null}
              </>
            ) : null}
          </span>
        )}
        footer={null}
        maskClosable={false}
        keyboard={reference === null}
        onCancel={onClose}
      >
        {row?.spec ? (
          <CropEditor
            key={row.productCode}
            row={row}
            spec={row.spec}
            initialFile={file}
            position={position}
            onPrev={onPrev}
            onNext={onNext}
            series={prefix && seriesCount > 1 ? { prefix, count: seriesCount } : null}
            onApplySeries={setReference}
            paused={reference !== null}
            busy={busy}
            onRowsChanged={onRowsChanged}
            onClose={onClose}
          />
        ) : <div className="planogram-crop-waiting"><Spin /></div>}
      </Modal>
      {reference && prefix ? (
        <SeriesApplyDialog
          prefix={prefix}
          reference={reference}
          onCancel={() => setReference(null)}
          onApplied={(rows) => {
            onRowsChanged(rows)
            onClose()
          }}
          onStale={(rows) => {
            onRowsChanged(rows)
            // 参考商品自己也变了：框是照着旧内容画的，退回去看过最新的再套
            if (rows.some((changed) => changed.productCode === reference.productCode)) setReference(null)
          }}
        />
      ) : null}
    </>
  )
}
