import { useMemo } from 'react'
import type { ProductSpecListItemDto } from '../../../../types/planogram'
import { currentImageUrl, resolveDisplayImage, type DisplayImage } from './displayImage'
import { useImageLastModified } from './imageLastModified'

/** 商品编码 → 现在用哪张图、裁剪框还有没有效。 */
export type DisplayImages = ReadonlyMap<string, DisplayImage>

/**
 * 一批商品的陈列图。商品和查到的修改时间都没变时返回同一个 Map，里面的裁剪框也是同一个对象：
 * 画布靠引用判断哪件商品要重画，不这样做的话拖动一件会让整板一起重画。
 */
export function useDisplayImages(products: readonly ProductSpecListItemDto[]): DisplayImages {
  const lastModifiedOf = useImageLastModified(products.map(currentImageUrl))
  return useMemo(() => new Map(products.map((product) => [product.productCode, resolveDisplayImage(product, lastModifiedOf)])), [lastModifiedOf, products])
}

/** 方案里用到的商品，每个只列一次；只挪动位置时返回同一个数组。 */
export function usePlanProducts(items: readonly { productCode: string }[], specs: Readonly<Record<string, ProductSpecListItemDto>>): readonly ProductSpecListItemDto[] {
  const key = [...new Set(items.map((item) => item.productCode))].sort().join('\n')
  return useMemo(() => key.split('\n').flatMap((code) => specs[code] ?? []), [key, specs])
}
