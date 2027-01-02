import { addStoreOrderCartItem, getActiveStoreOrderCart } from '../../../services/storeOrderService'
import type { PlaceReorderLine } from '../../../types/storeReorder'
import { RequestError } from '../../../utils/request'
import { cartQuantities, planCartTopUp } from './logic'

/**
 * 仓库（中国货）的商品不标「已下单」，而是加进现有的订货购物车，之后照常在订货前台提交。
 * 这里只调用购物车现成的接口，不改它。
 */

export const CART_FAILED = 'REORDER_CART_FAILED'
export const CART_NOT_ALLOWED = 'REORDER_CART_NOT_ALLOWED'

/**
 * 购物车的接口失败时只有一句中文说明、没有错误码：补一个，报错文字才能按中英文分开给。取消和断网的照原样。
 * productCode：加到哪个商品时失败的，页面上要说出是哪一个。
 */
function asCartError(error: unknown, productCode?: string): unknown {
  if (!(error instanceof RequestError)) return error
  const raw = (error.payload ?? {}) as { message?: unknown }
  const message = typeof raw.message === 'string' ? raw.message.trim() : ''
  return new RequestError(message || error.message, error.status, {
    errorCode: error.status === 403 ? CART_NOT_ALLOWED : CART_FAILED,
    message,
    productCode,
  })
}

/** 是加哪个商品时没成功的；不是加购物车出的错（或者是读购物车那一步）为空。 */
export function failedCartProduct(error: unknown): string | null {
  const productCode = ((error ?? {}) as { payload?: { productCode?: unknown } }).payload?.productCode
  return typeof productCode === 'string' && productCode ? productCode : null
}

/** 这家店订货购物车里每个商品现在有多少；没有购物车就是空的。 */
export async function loadCartQuantities(storeCode: string): Promise<Map<string, number>> {
  try {
    return cartQuantities((await getActiveStoreOrderCart(storeCode))?.items ?? [])
  } catch (error) {
    throw asCartError(error)
  }
}

export interface CartTopUpResult {
  /** 往购物车里加了几个商品 */
  added: number
  /** 购物车里已经够了、没有再加的有几个 */
  alreadyEnough: number
}

/**
 * 把购物车补到这些数量。先取一次购物车现在的内容，只补差额：重复点、加到一半失败了再点，都不会加重。
 * 哪一个加不进去（停供了、仓库里没有这个商品）就停在那里，报错里带着是哪个商品；前面已经加进去的留着。
 */
export async function topUpCart(storeCode: string, lines: readonly PlaceReorderLine[]): Promise<CartTopUpResult> {
  const plan = planCartTopUp(lines, await loadCartQuantities(storeCode))
  // 一个一个加：同一张购物车并发写会互相顶掉。
  for (const add of plan.adds) {
    try {
      await addStoreOrderCartItem({ storeCode, ...add })
    } catch (error) {
      throw asCartError(error, add.productCode)
    }
  }
  return { added: plan.adds.length, alreadyEnough: plan.alreadyEnough }
}
