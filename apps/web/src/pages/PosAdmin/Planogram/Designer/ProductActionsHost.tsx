import { useKeepAliveContext } from 'keepalive-for-react'
import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useAuthStore } from '../../../../store/auth'
import type { ProductSpecListItemDto } from '../../../../types/planogram'
import { patchProductRow, productActionAccess, type ProductActionAccess, type ProductRowPatch } from './productActions'
import { useDesignerStore, useDesignerStoreApi } from './useDesignerStore'

// 「改价 / 打折」弹窗是低频功能：独立异步块，设计器首次打开时不加载
const ProductPriceDialog = lazy(() => import('./ProductPriceDialog'))

/** 工作区的「商品资料改了」回写：更新设计器里的商品资料，并让商品库换掉自己手里的旧行。 */
export type ProductRowsChangedHandler = (rows: ProductSpecListItemDto[]) => void

export interface ProductActionsHostValue {
  /** 当前用户能改什么：跟着原接口的门禁走，不看方案是不是只读——价格和等级是商品的资料，不属于方案内容。 */
  access: ProductActionAccess
  /** 打开某个商品的「改价 / 打折」弹窗。 */
  editPrice: (productCode: string) => void
  /** 改好之后把新值打到设计器里这个商品的资料上（价签、右栏、商品库卡片跟着变）。 */
  productChanged: (productCode: string, patch: ProductRowPatch) => void
  /** 工作区登记 / 注销自己的回写函数，见 useProductRowsChanged。 */
  setRowsChangedHandler: (handler: ProductRowsChangedHandler | null) => void
}

const ProductActionsContext = createContext<ProductActionsHostValue | null>(null)

/** 右栏的卡片用。页面没包 ProductActionsHost 时返回 null：卡片不显示，不影响设计器其它部分。 */
export function useProductActions(): ProductActionsHostValue | null {
  return useContext(ProductActionsContext)
}

/**
 * 工作区用，是工作区里唯一的接入点：把自己的「商品资料改了」回写函数登记给宿主。
 * 没登记时宿主直接更新设计器里的商品资料（价签、右栏照样跟着变），只是商品库手里那一行要等它自己下次刷新。
 */
export function useProductRowsChanged(handler: ProductRowsChangedHandler): void {
  const register = useContext(ProductActionsContext)?.setRowsChangedHandler
  useEffect(() => {
    if (!register) return undefined
    register(handler)
    return () => register(null)
  }, [handler, register])
}

/**
 * 选中商品就地操作（改价 / 打折、改等级）的宿主：包在设计器工作区外面、store 的 Provider 里面。
 * - 当前用户的角色、「改价 / 打折」弹窗的开关都在这里，右栏卡片通过 context 取用，工作区不用为它传任何东西；
 * - 操作只认商品编码：选中的是挂在钩上的还是摆在别处的商品，都是同一套；
 * - 弹窗渲染在工作区外面。按键事件沿组件树冒泡（弹窗挂在 body 下也一样）：放在工作区里面，弹窗里按 Delete / 方向键
 *   会冒泡到设计器的快捷键上，删掉或移动画布上选中的商品；放在外面就到不了那里。
 */
export default function ProductActionsHost({ children }: { children: ReactNode }) {
  const { i18n } = useTranslation()
  const storeApi = useDesignerStoreApi()
  const { active } = useKeepAliveContext()
  // 改价、建议折扣、改等级调用的是仓库商品、价格任务、商品等级各自的原接口，那些接口按角色名放行：
  // 把角色名交给 productActions 判断，结果和原接口的门禁一致（陈列图自己的按钮仍然只看权限码）
  const roleNames = useAuthStore((state) => state.currentUser?.roleNames)
  const access = useMemo(() => productActionAccess(roleNames), [roleNames])
  /** 正在「改价 / 打折」的商品。 */
  const [priceCode, setPriceCode] = useState<string | null>(null)
  const closePrice = useCallback(() => setPriceCode(null), [])
  const row = useDesignerStore((state) => (priceCode ? state.specs[priceCode] : undefined))
  // 弹窗盖在整个页面上（挂在 body 下）：切到别的页签时一定要收掉，否则会挡住别的页面
  useEffect(() => {
    if (active) return
    setPriceCode(null)
  }, [active])

  const rowsChangedRef = useRef<ProductRowsChangedHandler | null>(null)
  const setRowsChangedHandler = useCallback((handler: ProductRowsChangedHandler | null) => {
    rowsChangedRef.current = handler
  }, [])
  const productChanged = useCallback((productCode: string, patch: ProductRowPatch) => {
    if (patch.retailPrice === undefined && patch.grade === undefined) return
    // 保存是异步的：把补丁打到设计器里最新的那一行上（不整行覆盖，避免盖掉刚改好的另一项）
    const current = storeApi.getState().specs[productCode]
    if (!current) return
    const rows = [patchProductRow(current, patch)]
    // 改的是商品的资料，不算方案有改动：和「调整图片」存好之后走同一条回写
    if (rowsChangedRef.current) rowsChangedRef.current(rows)
    else storeApi.getState().registerSpecs(rows)
  }, [storeApi])

  const host = useMemo<ProductActionsHostValue>(
    () => ({ access, editPrice: setPriceCode, productChanged, setRowsChangedHandler }),
    [access, productChanged, setRowsChangedHandler],
  )

  return (
    <ProductActionsContext.Provider value={host}>
      {children}
      {priceCode ? (
        <Suspense fallback={null}>
          <ProductPriceDialog key={priceCode} productCode={priceCode} row={row ?? null} language={i18n.language} access={access} onSaved={productChanged} onClose={closePrice} />
        </Suspense>
      ) : null}
    </ProductActionsContext.Provider>
  )
}
