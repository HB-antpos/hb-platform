/**
 * 设计器里对选中商品的就地操作（纯逻辑，右栏用）：谁能操作、改等级该调哪个接口、改完怎么让价签和等级标签跟着变。
 *
 * 这些操作改的是商品本身，不是陈列方案，所以一律走原入口的接口，权限、审计、分店价格任务都和原入口一样：
 * - 改价：仓库商品的行内改价（PATCH product-warehouse/{code}），见 productPricingLogic.ts；
 * - 打折：价格任务的建议折扣（PUT store-price-update-tasks/suggested-discounts），同上；
 * - 改等级：商品等级（POST product-grades，改回未分级是 DELETE product-grades/{id}）。
 * 陈列图自己只有一个只读接口（product-pricing）用来看现状。
 */
import type { PlanogramGradeLetter, PlanogramProductGrade, ProductSpecListItemDto } from '../../../../types/planogram'
import { PLANOGRAM_GRADE_NONE } from '../../../../types/planogram'
import type { PlanogramProductPricingDto } from '../../../../types/planogramPricing'

// ---------------------------------------------------------------------------
// 谁能操作
// ---------------------------------------------------------------------------

export interface ProductActionAccess {
  /** 改零售价：原接口只放行这两个角色。 */
  canChangePrice: boolean
  /** 改建议折扣：比改价多放行仓库员工。 */
  canChangeDiscount: boolean
  /** 改等级。 */
  canChangeGrade: boolean
}

// 三个原接口都是按角色名放行的（后端 [Authorize(Roles = "…")]，角色名要一字不差），不是按权限码。
// 陈列图其它按钮都看权限码，只有这里例外：界面必须跟原接口的门禁一致，否则按钮能点、保存却被拒。
const PRICE_ROLES: readonly string[] = ['Admin', 'WarehouseManager']
const DISCOUNT_ROLES: readonly string[] = ['Admin', 'WarehouseManager', 'WarehouseStaff']
const GRADE_ROLES: readonly string[] = ['Admin', 'WarehouseManager']

export function productActionAccess(roleNames: readonly string[] | null | undefined): ProductActionAccess {
  const roles = new Set(roleNames ?? [])
  const any = (allowed: readonly string[]) => allowed.some((role) => roles.has(role))
  return { canChangePrice: any(PRICE_ROLES), canChangeDiscount: any(DISCOUNT_ROLES), canChangeGrade: any(GRADE_ROLES) }
}

// ---------------------------------------------------------------------------
// 改完之后：让价签、右栏、商品库卡片跟着变
// ---------------------------------------------------------------------------

/**
 * 保存成功后要改到商品资料上的内容；没出现的字段不动。
 * 用补丁而不是整行：保存是异步的，回来时设计器里那一行可能已经被别的操作更新过（比如刚改了价又改等级），
 * 补丁打在最新的那一行上，才不会把刚改好的另一项盖回去。
 */
export interface ProductRowPatch {
  /** 新零售价：改价接口把主档零售价一起改成了它，价签上的数字来自这里。 */
  retailPrice?: number
  /** 新等级；null = 未分级。 */
  grade?: PlanogramGradeLetter | null
}

export function patchProductRow(row: ProductSpecListItemDto, patch: ProductRowPatch): ProductSpecListItemDto {
  return {
    ...row,
    ...(patch.retailPrice === undefined ? {} : { retailPrice: patch.retailPrice }),
    ...(patch.grade === undefined ? {} : { grade: patch.grade }),
  }
}

// ---------------------------------------------------------------------------
// 改等级
// ---------------------------------------------------------------------------

/** 下拉里的值：字母，或「未分级」。 */
export function gradeSelectValue(grade: PlanogramGradeLetter | null | undefined): PlanogramProductGrade {
  return grade ?? PLANOGRAM_GRADE_NONE
}

/** 下拉选出来的值 → 要保存的等级；「未分级」是 null。 */
export function gradeFromSelect(value: PlanogramProductGrade): PlanogramGradeLetter | null {
  return value === PLANOGRAM_GRADE_NONE ? null : value
}

/** 改等级要用到的接口，由调用方传进来（测试里换成替身）。 */
export interface GradeChangeServices {
  /** 商品等级的原接口：没有记录就新建，有就更新。 */
  createOrUpdateProductGrade: (input: { productCode: string; grade: string }) => Promise<unknown>
  /** 商品等级的原接口：按记录 Id 删除 = 改回未分级。 */
  deleteProductGrade: (id: string) => Promise<unknown>
  /** 陈列图的定价现状（只读）：改回未分级前用它查这条等级记录的 Id。 */
  getProductPricing: (productCodes: string[]) => Promise<Pick<PlanogramProductPricingDto, 'items'>>
}

export interface GradeChangeResult {
  grade: PlanogramGradeLetter | null
  /** 这次真的改了数据；false = 本来就是未分级，什么都没发。 */
  changed: boolean
}

/**
 * 把一个商品的等级改成 next（null = 未分级），调用的就是「商品等级管理」页用的那两个接口。
 * 改回未分级要按记录 Id 删除：Id 现查，不用页面上可能过期的那份。
 */
export async function runGradeChange(services: GradeChangeServices, productCode: string, next: PlanogramGradeLetter | null): Promise<GradeChangeResult> {
  if (next) {
    await services.createOrUpdateProductGrade({ productCode, grade: next })
    return { grade: next, changed: true }
  }
  const pricing = await services.getProductPricing([productCode])
  const gradeId = pricing.items.find((item) => item.productCode === productCode)?.gradeId
  // 查不到等级记录：它已经是未分级（比如别人刚清掉），不用再删
  if (!gradeId) return { grade: null, changed: false }
  await services.deleteProductGrade(gradeId)
  return { grade: null, changed: true }
}
