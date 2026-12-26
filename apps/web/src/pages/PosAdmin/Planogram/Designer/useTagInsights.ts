import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getProductInsights } from '../../../../services/planogramService'
import type { PlanogramProductInsightsDto } from '../../../../types/planogram'
import { formatSydneyIsoDate } from '../../../../utils/sydneyDate'
import { formatNumber } from '../planogramLogic'
import { useDebouncedValue, usePlanogramRequest } from '../usePlanogramRequest'
import {
  buildTagDisplays,
  DEFAULT_SALES_MONTHS,
  recentMonthsRange,
  resolveInsightLookup,
  type SalesRange,
  type TagDisplay,
  type TagInsightLookup,
  type TagMode,
} from './tagDisplay'

/** 连着放商品、连点快捷区间时，停下来这么久再去取（毫秒）。 */
const REQUEST_DELAY_MS = 300

export interface TagInsights {
  mode: TagMode
  range: SalesRange
  /** 悉尼今天（YYYY-MM-DD）：区间不能选到今天以后，快捷区间也从这天往前算。 */
  today: string
  /** 正在取当前条件下的数据。 */
  loading: boolean
  /** 没取到（可以重试）。 */
  failed: boolean
  /** 各商品的价签要改的地方，按商品编码取；没有的商品照常显示零售价、白底。 */
  displays: ReadonlyMap<string, TagDisplay>
  lookup: TagInsightLookup
  /** 方案里有没有下架 / 断货的商品（全屏看图据此决定要不要放图例）。 */
  hasTone: boolean
  setMode: (mode: TagMode) => void
  setRange: (range: SalesRange) => void
  reload: () => void
}

/**
 * 价签的显示内容和取数：价格 / 销量、销量区间，以及方案里各商品的供货状态和区间销量。
 * 设计器主画布和全屏看图共用一份（一个请求）。每次打开设计器都从「价格 + 最近 12 个月」开始，不记忆上次的选择。
 * 价格模式只取供货状态（不查销量）；切到销量、换区间、方案里的商品有增减时重新取，只挪位置不取。
 */
export function useTagInsights(
  items: readonly { productCode: string }[],
  enabled: boolean,
  /** 取数函数；测试里换成可控的替身。 */
  load: typeof getProductInsights = getProductInsights,
): TagInsights {
  const { t } = useTranslation()
  const [mode, setMode] = useState<TagMode>('price')
  const [today] = useState(() => formatSydneyIsoDate())
  const [range, setRange] = useState<SalesRange>(() => recentMonthsRange(today, DEFAULT_SALES_MONTHS))

  const codesKey = useMemo(() => [...new Set(items.map((item) => item.productCode))].sort().join('\n'), [items])
  const codes = useMemo(() => (codesKey ? codesKey.split('\n') : []), [codesKey])
  const wantSales = mode === 'sales'
  // 查询键本身就带着请求参数：第一行是区间（只要状态时为空），后面每行一个商品编码
  const requestKey = codesKey ? `${wantSales ? `${range.from}~${range.to}` : ''}\n${codesKey}` : null
  const settledKey = useDebouncedValue(requestKey, REQUEST_DELAY_MS)
  const request = usePlanogramRequest(
    settledKey,
    (signal) => {
      const [period, ...productCodes] = (settledKey ?? '').split('\n')
      const [salesFrom = null, salesTo = null] = period ? period.split('~') : []
      return load({ productCodes, salesFrom, salesTo }, signal)
    },
    enabled,
  )

  // 最近一次取到的结果。接口失败时 usePlanogramRequest 会把数据清空（免得旧数据冒充新条件下的结果），
  // 这里另留一份，只为失败时还知道哪些商品下架 / 断货（见 resolveInsightLookup）。
  // 渲染时比对并更新 state 是 React 认可的「记住上一次的值」写法：当场重算，不会先画出一帧没有底色的画面。
  const [lastData, setLastData] = useState<PlanogramProductInsightsDto | null>(null)
  if (request.data && request.data !== lastData) setLastData(request.data)

  const lookup = useMemo(() => resolveInsightLookup(request.data, lastData, wantSales ? range : null), [lastData, range, request.data, wantSales])
  // 防抖还没到点也算在取：这时手里的数据已经对不上当前条件
  const loading = requestKey !== null && (request.loading || settledKey !== requestKey)
  const displays = useMemo(
    () =>
      buildTagDisplays({
        codes,
        mode,
        lookup,
        loading,
        labels: {
          status: (tone) => t(tone === 'delisted' ? 'planogram.designer.tag.delisted' : 'planogram.designer.tag.outOfStock'),
          sales: (quantity) => t('planogram.designer.tag.salesNote', { qty: formatNumber(quantity) }),
        },
      }),
    [codes, loading, lookup, mode, t],
  )
  const hasTone = useMemo(() => [...displays.values()].some((display) => display.tone !== null), [displays])

  return {
    mode,
    range,
    today,
    loading,
    failed: requestKey !== null && !loading && Boolean(request.error),
    displays,
    lookup,
    hasTone,
    setMode,
    setRange,
    reload: request.reload,
  }
}
