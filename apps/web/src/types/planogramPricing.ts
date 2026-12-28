import type { PlanogramGradeLetter } from './planogram'

// ---------------------------------------------------------------------------
// 定价现状：设计器里就地改价 / 打折 / 改等级之前看的（POST product-pricing，权限 Planogram.View，只读）。
// 真正的修改不走陈列图接口：改价、建议折扣、改等级分别调用仓库商品、价格任务、商品等级各自的原接口。
// 单独放一个文件：陈列方案自己的类型在 planogram.ts，两边各改各的。
// ---------------------------------------------------------------------------

/** 一组分店零售价：有几家启用分店现在卖这个价。 */
export interface PlanogramStorePriceGroupDto {
  /** 分店零售价（两位小数）；分店有这个商品但没填零售价时为 null。 */
  retailPrice: number | null
  storeCount: number
}

/** 一组本店折扣：有几家启用分店现在是这个折扣。 */
export interface PlanogramStoreDiscountGroupDto {
  /** 减免比例 0~1（0.2 = 减 20%）；没设折扣算 0。 */
  discountRate: number
  storeCount: number
}

/** 各启用分店现在的价格概况。 */
export interface PlanogramStorePriceSummaryDto {
  /** 启用分店里有这个商品价格的店数。 */
  storeCount: number
  /** 其中自动定价的店数：不比较零售价；但改价时勾了「同步分店零售价」，价格照样被直接改成新价。 */
  autoPricingStoreCount: number
  /** 其中标成特殊商品的店数（分店自己定价）：不发任务；但勾了「同步分店零售价」，价格照样被直接改成新价。 */
  specialStoreCount: number
  /** 其中本店折扣不为 0 的店数。 */
  discountedStoreCount: number
  minRetailPrice: number | null
  maxRetailPrice: number | null
  /** 按分店零售价分组，店数多的在前；最多 6 组，其余的店数在 otherPriceStoreCount 里。 */
  priceGroups: PlanogramStorePriceGroupDto[]
  otherPriceStoreCount: number
  /** 按本店折扣分组，店数多的在前；最多 6 组，其余的店数在 otherDiscountStoreCount 里。 */
  discountGroups: PlanogramStoreDiscountGroupDto[]
  otherDiscountStoreCount: number
}

export interface PlanogramProductPricingItemDto {
  productCode: string
  /** 主档零售价：陈列图价签上印的就是它。 */
  productRetailPrice: number | null
  /** 有没有仓库商品记录；没有的不能在陈列图里改价 / 打折（原入口「仓库商品」里也没有它）。 */
  hasWarehouseProduct: boolean
  /** 仓库零售价；没有仓库商品记录或没填时为 null。 */
  warehouseRetailPrice: number | null
  /** 分店价格任务现在按哪个零售价比较（仓库零售价优先，其次主档零售价）。 */
  targetRetailPrice: number | null
  /** 建议折扣（减免比例 0~1）；null = 未设置（不比较分店折扣），0 = 明确无折扣。 */
  suggestedDiscountRate: number | null
  grade: PlanogramGradeLetter | null
  /** 等级记录的 Id：改回「未分级」要按它删除；未分级为 null。 */
  gradeId: string | null
  stores: PlanogramStorePriceSummaryDto
  /** 还没完成的「改价格」任务有多少家店。 */
  pendingPriceUpdateStores: number
  /** 还没完成的「待换标签」任务有多少家店。 */
  pendingLabelOnlyStores: number
}

export interface PlanogramProductPricingDto {
  /** 启用分店数：改价时勾选「同步分店零售价」就是作用到这些店。 */
  activeStoreCount: number
  /** 主档里查得到的商品各一条。 */
  items: PlanogramProductPricingItemDto[]
}
