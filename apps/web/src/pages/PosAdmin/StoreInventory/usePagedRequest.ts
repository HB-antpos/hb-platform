import { useEffect, useState } from 'react'

import { useKeyedRequest, type KeyedRequestState } from '../../../hooks/useKeyedRequest'
import { clampPage } from './logic'

const DEFAULT_PAGE_SIZE = 20

export interface PagedRequest<T> extends KeyedRequestState<T> {
  page: number
  pageSize: number
  onPageChange: (page: number, pageSize: number) => void
}

/**
 * 服务端分页的列表：换了筛选回到第一页；翻到后面、条数又变少了（刚作废、刚撤销），退回还有数据的最后一页。
 * @param filterKey 分店和筛选条件；变了就从第一页看起
 * @param version 条件没变也要重新取时换一个
 */
export function usePagedRequest<T extends { total: number }>(
  filterKey: string,
  version: number | string,
  load: (paging: { page: number; pageSize: number }, signal: AbortSignal) => Promise<T>,
  enabled: boolean,
): PagedRequest<T> {
  const [paging, setPaging] = useState({ filterKey, page: 1, pageSize: DEFAULT_PAGE_SIZE })
  const page = paging.filterKey === filterKey ? paging.page : 1
  const { pageSize } = paging
  const request = useKeyedRequest(
    JSON.stringify([filterKey, version, page, pageSize]),
    (signal) => load({ page, pageSize }, signal),
    enabled,
  )
  const shownPage = request.data && !request.loading ? clampPage(page, pageSize, request.data.total) : page
  useEffect(() => {
    if (shownPage !== page) setPaging({ filterKey, page: shownPage, pageSize })
  }, [filterKey, page, pageSize, shownPage])

  return {
    ...request,
    page,
    pageSize,
    onPageChange: (nextPage, nextPageSize) =>
      setPaging({ filterKey, page: nextPageSize === pageSize ? nextPage : 1, pageSize: nextPageSize }),
  }
}
