import { LoadingOutlined, ReloadOutlined } from '@ant-design/icons'
import { Button, Checkbox, DatePicker, Segmented, Tooltip } from 'antd'
import dayjs from 'dayjs'
import { useTranslation } from 'react-i18next'
import { SUPPLY_STATUS_TEXT } from '../supplyStatusDisplay'
import {
  MAX_SALES_RANGE_DAYS,
  recentMonthsRange,
  SALES_RANGE_PRESET_MONTHS,
  SALES_RANK_COLORS,
  SALES_RANK_TIERS,
  salesRankLabel,
  TAG_TONE_COLORS,
  type SalesRank,
  type TagMode,
  type TagTone,
} from './tagDisplay'
import type { TagInsights } from './useTagInsights'

const ISO_DATE = 'YYYY-MM-DD'
const TONES: readonly TagTone[] = ['delisted', 'outOfStock']

interface TagModeControlProps {
  insights: TagInsights
  /** 切换价格 / 销量；不传就直接改 insights 里的模式（外层想顺手打开价签显示时自己接）。 */
  onModeChange?: (mode: TagMode) => void
  /** 日期弹层开合：全屏看图里弹层开着时，Esc 只关弹层、不退出看图。 */
  onPickerOpenChange?: (open: boolean) => void
}

/**
 * 「价签内容」一组控件：价格 / 销量切换、销量排名徽章的开关；用得到销量时多一个统计区间（默认最近 12 个月，带近几个月的快捷项，都到昨天为止）。
 * 设计器工具栏和全屏看图的工具条都用它，外层是横排的弹性容器，所以这里直接返回几个并排的子项。
 */
export default function TagModeControl({ insights, onModeChange, onPickerOpenChange }: TagModeControlProps) {
  const { t } = useTranslation()
  const { mode, range, today, loading, failed, showRanks } = insights
  const lastDay = dayjs(today)
  // 价签显示销量、或者开着销量排名时才用得到统计区间：两样东西按同一个区间算
  const usesSales = mode === 'sales' || showRanks
  return (
    <>
      <span className="planogram-designer-toolbar-label">{t('planogram.designer.tag.content')}</span>
      <Tooltip title={t('planogram.designer.tag.salesTip')}>
        <Segmented<TagMode>
          size="small"
          value={mode}
          onChange={onModeChange ?? insights.setMode}
          aria-label={t('planogram.designer.tag.content')}
          options={[
            { label: t('planogram.designer.tag.price'), value: 'price' },
            { label: t('planogram.designer.tag.sales'), value: 'sales' },
          ]}
        />
      </Tooltip>
      <Tooltip title={t('planogram.designer.tag.ranksTip')}>
        <Checkbox checked={showRanks} onChange={(event) => insights.setShowRanks(event.target.checked)}>{t('planogram.designer.tag.ranks')}</Checkbox>
      </Tooltip>
      {usesSales ? (
        <DatePicker.RangePicker
          size="small"
          className="planogram-designer-sales-range"
          allowClear={false}
          value={[dayjs(range.from), dayjs(range.to)]}
          presets={SALES_RANGE_PRESET_MONTHS.map((months) => {
            const preset = recentMonthsRange(today, months)
            return { label: t('planogram.designer.tag.recentMonths', { months }), value: [dayjs(preset.from), dayjs(preset.to)] }
          })}
          // 不能选到今天（悉尼）以后：默认区间和快捷项只到昨天，今天要在日历里手动选；选了一头以后，另一头最多离它 3 年
          disabledDate={(date, info) => date.isAfter(lastDay, 'day') || Boolean(info.from && Math.abs(date.diff(info.from, 'day')) >= MAX_SALES_RANGE_DAYS)}
          onChange={(value) => {
            if (!value?.[0] || !value[1]) return
            insights.setRange({ from: value[0].format(ISO_DATE), to: value[1].format(ISO_DATE) })
          }}
          onOpenChange={onPickerOpenChange}
          // 取数时把日历图标换成转圈：不多占位置，工具栏不会跟着跳
          suffixIcon={loading ? <LoadingOutlined /> : undefined}
          aria-label={t('planogram.designer.tag.range')}
        />
      ) : null}
      {failed ? (
        <Button size="small" type="text" danger icon={<ReloadOutlined />} onClick={insights.reload}>
          {insights.salesFailed ? t('planogram.designer.tag.salesFailed') : t('planogram.designer.tag.statusFailed')}
        </Button>
      ) : null}
    </>
  )
}

/** 销量排名徽章的图例：三档各一种颜色。鼠标停在上面说明是销量排在前百分之几。 */
export function SalesRankLegend() {
  const { t } = useTranslation()
  return (
    <span className="planogram-designer-tag-legend">
      {t('planogram.designer.tag.ranks')}
      {SALES_RANK_TIERS.map((tier) => (
        <span key={tier} title={t('planogram.designer.tag.rankTier', { top: tier })}>
          <i style={{ background: SALES_RANK_COLORS[tier].fill }} />
          {salesRankLabel(tier)}
        </span>
      ))}
    </span>
  )
}

/** 销量排名的小标签（右栏选中项用）：和画布上的徽章同一个颜色、同一行字，鼠标停在上面说明是第几名。 */
export function SalesRankBadge({ rank }: { rank: SalesRank }) {
  const color = SALES_RANK_COLORS[rank.tier]
  return (
    <span className="planogram-designer-rank-badge" style={{ background: color.fill, color: color.text }} title={rank.note}>
      {salesRankLabel(rank.tier)}
    </span>
  )
}

/** 价签底色图例：下架红、断货黄。鼠标停在上面说明各自怎么算。 */
export function TagToneLegend() {
  const { t } = useTranslation()
  return (
    <span className="planogram-designer-tag-legend">
      {t('planogram.designer.tag.legend')}
      {TONES.map((tone) => (
        <span key={tone} title={t(SUPPLY_STATUS_TEXT[tone].tip)}>
          <i style={{ background: TAG_TONE_COLORS[tone].fill }} />
          {t(SUPPLY_STATUS_TEXT[tone].label)}
        </span>
      ))}
    </span>
  )
}
