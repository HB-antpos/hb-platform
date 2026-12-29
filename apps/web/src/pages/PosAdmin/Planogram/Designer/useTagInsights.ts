import { useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getProductInsights } from '../../../../services/planogramService'
import type { PlanogramProductInsightsDto } from '../../../../types/planogram'
import { formatSydneyIsoDate } from '../../../../utils/sydneyDate'
import { formatNumber } from '../planogramLogic'
import { useDebouncedValue, usePlanogramRequest } from '../usePlanogramRequest'
import {
  buildSalesRanks,
  buildTagDisplays,
  DEFAULT_SALES_MONTHS,
  EMPTY_SALES_RANKS,
  EMPTY_TAG_LOOKUP,
  indexInsights,
  recentMonthsRange,
  resolveInsightLookup,
  type SalesRange,
  type SalesRank,
  type TagDisplay,
  type TagInsightLookup,
  type TagMode,
} from './tagDisplay'

/** 连着放商品、连点快捷区间时，停下来这么久再去取（毫秒）。 */
const REQUEST_DELAY_MS = 300

export interface TagInsights {
  mode: TagMode
  range: SalesRange
  /** 悉尼今天（YYYY-MM-DD）：区间不能选到今天以后；默认区间和快捷区间截止到它的前一天。 */
  today: string
  /** 画不画销量排名徽章（每次打开设计器都是开，不记忆）。 */
  showRanks: boolean
  /** 正在取当前条件下的数据（供货状态或销量）。 */
  loading: boolean
  /** 没取到（可以重试）。 */
  failed: boolean
  /** 没取到的是销量（提示语用）；只是供货状态没取到时为 false。 */
  salesFailed: boolean
  /** 各商品的价签要改的地方，按商品编码取；没有的商品照常显示零售价、白底。 */
  displays: ReadonlyMap<string, TagDisplay>
  /** 供货状态，以及所选区间的销量（价签显示销量、或者开着销量排名时才有）。 */
  lookup: TagInsightLookup
  /** 各商品在本方案里的销量排名，按商品编码取；只有销量排在前 30% 的，徽章关着或销量还没取到时是空的。 */
  ranks: ReadonlyMap<string, SalesRank>
  /** 方案里有没有下架 / 断货的商品（全屏看图据此决定要不要放图例）。 */
  hasTone: boolean
  setMode: (mode: TagMode) => void
  setRange: (range: SalesRange) => void
  setShowRanks: (show: boolean) => void
  reload: () => void
}

/**
 * 价签的显示内容和取数：价格 / 销量、销量区间、销量排名徽章，以及方案里各商品的供货状态和区间销量。
 * 设计器主画布和全屏看图共用一份。每次打开设计器都从「价格 + 最近 12 个月（到昨天为止）+ 显示销量排名」开始，不记忆上次的选择。
 * 供货状态和销量分两个请求取（见下）；价签显示价格、销量排名也关着时不查销量。
 * 换区间、方案里的商品有增减时重新取，只挪位置不取。
 */
export function useTagInsights(
  items: readonly { productCode: string }[],
  enabled: boolean,
  /** 取数函数；测试里换成可控的替身。 */
  load: typeof getProductInsights = getProductInsights,
): TagInsights {
  const { t } = useTranslation()
  const [mode, setMode] = useState<TagMode>('price')
  const [showRanks, setShowRanks] = useState(true)
  const [today] = useState(() => formatSydneyIsoDate())
  const [range, setRange] = useState<SalesRange>(() => recentMonthsRange(today, DEFAULT_SALES_MONTHS))

  const codesKey = useMemo(() => [...new Set(items.map((item) => item.productCode))].sort().join('\n'), [items])
  const codes = useMemo(() => (codesKey ? codesKey.split('\n') : []), [codesKey])
  // 价签显示销量、或者要标销量排名时才查销量
  const wantSales = mode === 'sales' || showRanks

  // 供货状态和销量分两个请求取。销量查的是统计表，营业时段每半小时整天重写一次，赶上重写时查询要等、等久了会超时；
  // 供货状态查得快、和区间无关，不能搭在销量那个请求上跟着等——销量排名默认开着，
  // 搭在一起的话每次打开设计器，下架 / 断货的底色都可能迟迟不出来。
  // 查询键本身就带着请求参数：状态的键是每行一个商品编码；销量的键第一行是区间，后面每行一个商品编码。
  const statusKey = codesKey || null
  const salesKey = codesKey && wantSales ? `${range.from}~${range.to}\n${codesKey}` : null
  const settledStatusKey = useDebouncedValue(statusKey, REQUEST_DELAY_MS)
  const settledSalesKey = useDebouncedValue(salesKey, REQUEST_DELAY_MS)
  const statusRequest = usePlanogramRequest(
    settledStatusKey,
    (signal) => load({ productCodes: (settledStatusKey ?? '').split('\n'), salesFrom: null, salesTo: null }, signal),
    enabled,
  )
  const salesRequest = usePlanogramRequest(
    settledSalesKey,
    (signal) => {
      const [period, ...productCodes] = (settledSalesKey ?? '').split('\n')
      const [salesFrom, salesTo] = period.split('~')
      return load({ productCodes, salesFrom, salesTo }, signal)
    },
    enabled,
  )

  // 最近一次取到的供货状态。接口失败时 usePlanogramRequest 会把数据清空（免得旧数据冒充新条件下的结果），
  // 这里另留一份，只为失败时还知道哪些商品下架 / 断货（见 resolveInsightLookup）。
  // 渲染时比对并更新 state 是 React 认可的「记住上一次的值」写法：当场重算，不会先画出一帧没有底色的画面。
  const [lastStatus, setLastStatus] = useState<PlanogramProductInsightsDto | null>(null)
  if (statusRequest.data && statusRequest.data !== lastStatus) setLastStatus(statusRequest.data)

  const status = useMemo(() => resolveInsightLookup(statusRequest.data, lastStatus, null).status, [lastStatus, statusRequest.data])
  // 销量只认当前所选区间的：不查销量、换了区间新数还没到、这次没取到时都是空的
  const sales = useMemo(() => (wantSales ? indexInsights(salesRequest.data, range).sales : EMPTY_TAG_LOOKUP.sales), [range, salesRequest.data, wantSales])
  const lookup = useMemo<TagInsightLookup>(() => ({ status, sales }), [sales, status])

  // 防抖还没到点也算在取：这时手里的数据已经对不上当前条件
  const statusLoading = statusKey !== null && (statusRequest.loading || settledStatusKey !== statusKey)
  const salesLoading = salesKey !== null && (salesRequest.loading || settledSalesKey !== salesKey)
  const statusFailed = statusKey !== null && !statusLoading && Boolean(statusRequest.error)
  const salesFailed = salesKey !== null && !salesLoading && Boolean(salesRequest.error)

  const displays = useMemo(
    () =>
      buildTagDisplays({
        codes,
        mode,
        lookup,
        loading: salesLoading,
        labels: {
          status: (tone) => t(tone === 'delisted' ? 'planogram.designer.tag.delisted' : 'planogram.designer.tag.outOfStock'),
          sales: (quantity) => t('planogram.designer.tag.salesNote', { qty: formatNumber(quantity) }),
        },
      }),
    [codes, lookup, mode, salesLoading, t],
  )
  const hasTone = useMemo(() => [...displays.values()].some((display) => display.tone !== null), [displays])
  // 排名在方案里用到的全部商品之间排（合并了几个小分类的方案也是整个方案一起排）；标出销量排在前 10% / 20% / 30% 的
  const ranks = useMemo(
    () => (showRanks ? buildSalesRanks(codes, sales, (rank, tier, total) => t('planogram.designer.tag.rankNote', { rank, top: tier, total })) : EMPTY_SALES_RANKS),
    [codes, sales, showRanks, t],
  )

  const reloadStatus = statusRequest.reload
  const reloadSales = salesRequest.reload
  const reload = useCallback(() => {
    reloadStatus()
    reloadSales()
  }, [reloadSales, reloadStatus])

  return {
    mode,
    range,
    today,
    showRanks,
    loading: statusLoading || salesLoading,
    failed: statusFailed || salesFailed,
    salesFailed,
    displays,
    lookup,
    ranks,
    hasTone,
    setMode,
    setRange,
    setShowRanks,
    reload,
  }
}
