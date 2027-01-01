import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'

import { getStoreInventoryStores } from '../services/storeInventoryService'
import { useAuthStore } from '../store/auth'
import type { StoreInventoryStores } from '../types/storeInventory'

export interface StoreInventoryStoresState {
  data: StoreInventoryStores | null
  loading: boolean
  error: unknown
}

const EMPTY_STATE: StoreInventoryStoresState = { data: null, loading: false, error: null }
const MAX_AGE_MS = 5 * 60_000

/**
 * 「这个账号能看哪几家店、各店启用了库存没有」的缓存。
 * 进货单、仓库订单、订货前台、销量分析都要先看它，才决定显不显示库存；所以按账号存一份，几分钟内共用。
 * 取不到就当作一家都没启用：页面和没有库存功能时一样，不报错。
 */
export function createStoreInventoryStoresCache(load: () => Promise<StoreInventoryStores>, now: () => number = Date.now) {
  const listeners = new Set<() => void>()
  let owner: string | null = null
  let state = EMPTY_STATE
  let loadedAt = 0
  let latestRequest = 0

  const publish = (next: StoreInventoryStoresState) => {
    state = next
    listeners.forEach((listener) => listener())
  }

  const refresh = async (userGuid: string) => {
    latestRequest += 1
    const request = latestRequest
    // 换了账号就不能再露出上一个账号的店；同一个账号重取时先留着旧的，页面不闪。
    publish({ data: owner === userGuid ? state.data : null, loading: true, error: null })
    owner = userGuid
    try {
      const data = await load()
      if (request !== latestRequest) return
      loadedAt = now()
      publish({ data, loading: false, error: null })
    } catch (error) {
      if (request === latestRequest) publish({ data: null, loading: false, error })
    }
  }

  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getSnapshot: (userGuid: string | null) => (userGuid !== null && owner === userGuid ? state : EMPTY_STATE),
    /** 没有、或者放太久了才去取；正在取的不重复取。 */
    ensure: (userGuid: string) => {
      const isFresh = owner === userGuid && (state.loading || (state.data !== null && now() - loadedAt < MAX_AGE_MS))
      return isFresh ? Promise.resolve() : refresh(userGuid)
    },
    refresh,
  }
}

const cache = createStoreInventoryStoresCache(() => getStoreInventoryStores())

/** 分店库存的分店和设置。没有查看库存权限的账号不请求（接口会拒绝），当作一家都没启用。 */
export function useStoreInventoryStores() {
  const userGuid = useAuthStore((state) => (state.access.canViewStoreInventory ? state.currentUser?.userGUID ?? null : null))
  const state = useSyncExternalStore(cache.subscribe, () => cache.getSnapshot(userGuid))

  useEffect(() => {
    if (userGuid) void cache.ensure(userGuid)
  }, [userGuid])

  const reload = useCallback(async () => {
    if (userGuid) await cache.refresh(userGuid)
  }, [userGuid])

  return useMemo(() => {
    const enabledStores = state.data?.stores.filter((store) => store.isEnabled) ?? []
    const enabledCodes = new Set(enabledStores.map((store) => store.storeCode.toUpperCase()))
    return {
      ...state,
      enabledStores,
      /** 名下有没有启用库存的店；一家都没有时，别的页面要和原来完全一样。 */
      hasEnabledStore: enabledCodes.size > 0,
      isEnabled: (storeCode: string | null | undefined) => Boolean(storeCode) && enabledCodes.has(storeCode!.trim().toUpperCase()),
      reload,
    }
  }, [reload, state])
}
