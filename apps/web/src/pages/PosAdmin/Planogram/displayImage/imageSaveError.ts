import { message } from 'antd'
import { normalizeProductSpecItem } from '../../../../services/planogramService'
import type { ProductSpecListItemDto } from '../../../../types/planogram'
import { planogramErrorText, resolvePlanogramError, type ResolvedPlanogramError } from '../planogramLogic'

/** 因为图片刚在别处改过才没有保存的，后端会带回这些商品现在的内容；别的错误没有。 */
export function changedElsewhere(failure: ResolvedPlanogramError): ProductSpecListItemDto[] {
  if (failure.kind !== 'error' || failure.code !== 'PLANOGRAM_IMAGE_STALE' || !Array.isArray(failure.details)) return []
  return failure.details.map(normalizeProductSpecItem).filter((row) => row.productCode)
}

/** 图片设置没有保存成功：提示原因，并返回刚在别处改过的商品，页面要换成它们再让用户看一遍。 */
export function reportImageSaveError(error: unknown, language: string, translate: (key: string) => string): ProductSpecListItemDto[] {
  const failure = resolvePlanogramError(error)
  if (failure.kind === 'error') message.error(planogramErrorText(failure, language, translate))
  return changedElsewhere(failure)
}
