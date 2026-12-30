/**
 * 供货状态（上架 / 下架 / 断货）在陈列图页面里怎么叫：筛选、列表、小标签、价签图例共用这一份。
 * 颜色在 Designer/tagDisplay.ts 的 TAG_TONE_COLORS，与价签底色是同一组。
 */
import type { PlanogramSupplyStatus } from '../../../types/planogram'

// 文案键必须以带引号的字面量出现：契约测试按这个形式静态扫描，才能发现缺失键。
export const SUPPLY_STATUS_TEXT: Readonly<Record<PlanogramSupplyStatus, { label: string; tip: string }>> = {
  normal: { label: 'planogram.supply.normal', tip: 'planogram.supply.normalTip' },
  delisted: { label: 'planogram.designer.tag.delisted', tip: 'planogram.designer.tag.delistedTip' },
  outOfStock: { label: 'planogram.designer.tag.outOfStock', tip: 'planogram.designer.tag.outOfStockTip' },
}
