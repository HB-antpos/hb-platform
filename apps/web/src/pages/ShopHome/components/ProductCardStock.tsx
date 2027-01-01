import type { StockItem } from '../../../types/storeInventory'
import { formatSydneyIsoDate } from '../../../utils/sydneyDate'
import { OversoldMark, StockChildren, StockQuantity, StockSourceMark } from '../../PosAdmin/StoreInventory/StockMarks'
import { useStoreInventoryText } from '../../PosAdmin/StoreInventory/stockText'
import './productCardStock.css'

/** 商品卡上本店现在还有多少：数量、从哪来的、算到几点；套装点「合 N 套」看各子项。 */
export default function ProductCardStock({ item, asOf }: { item: StockItem; asOf?: string }) {
  const tr = useStoreInventoryText()
  return (
    <div className="shop-product-stock">
      <div className="shop-product-stock-row">
        <span className="shop-product-activity-label">{tr('brief.title')}</span>
        <StockQuantity figures={item} />
      </div>
      <div className="shop-product-stock-row">
        <span className="shop-product-activity-sales-since">{asOf ? tr('brief.asOf', { time: asOf }) : null}</span>
        <span className="shop-product-stock-marks">
          <OversoldMark figures={item} tr={tr} />
          <StockSourceMark figures={item} today={formatSydneyIsoDate()} tr={tr} />
        </span>
      </div>
      <StockChildren item={item} tr={tr} />
    </div>
  )
}
