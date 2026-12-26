import { LoadingOutlined, ReloadOutlined } from '@ant-design/icons'
import { Button, DatePicker, Segmented, Tooltip } from 'antd'
import dayjs from 'dayjs'
import { useTranslation } from 'react-i18next'
import { MAX_SALES_RANGE_DAYS, recentMonthsRange, SALES_RANGE_PRESET_MONTHS, TAG_TONE_COLORS, type TagMode, type TagTone } from './tagDisplay'
import type { TagInsights } from './useTagInsights'

const ISO_DATE = 'YYYY-MM-DD'
const TONES: readonly TagTone[] = ['delisted', 'outOfStock']
const TONE_TEXT = {
  delisted: { label: 'planogram.designer.tag.delisted', tip: 'planogram.designer.tag.delistedTip' },
  outOfStock: { label: 'planogram.designer.tag.outOfStock', tip: 'planogram.designer.tag.outOfStockTip' },
} as const

interface TagModeControlProps {
  insights: TagInsights
  /** 切换价格 / 销量；不传就直接改 insights 里的模式（外层想顺手打开价签显示时自己接）。 */
  onModeChange?: (mode: TagMode) => void
  /** 日期弹层开合：全屏看图里弹层开着时，Esc 只关弹层、不退出看图。 */
  onPickerOpenChange?: (open: boolean) => void
}

/**
 * 「价签内容」一组控件：价格 / 销量切换；选销量时多一个统计区间（默认最近 12 个月，带近几个月的快捷项）。
 * 设计器工具栏和全屏看图的工具条都用它，外层是横排的弹性容器，所以这里直接返回几个并排的子项。
 */
export default function TagModeControl({ insights, onModeChange, onPickerOpenChange }: TagModeControlProps) {
  const { t } = useTranslation()
  const { mode, range, today, loading, failed } = insights
  const lastDay = dayjs(today)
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
      {mode === 'sales' ? (
        <DatePicker.RangePicker
          size="small"
          className="planogram-designer-sales-range"
          allowClear={false}
          value={[dayjs(range.from), dayjs(range.to)]}
          presets={SALES_RANGE_PRESET_MONTHS.map((months) => {
            const preset = recentMonthsRange(today, months)
            return { label: t('planogram.designer.tag.recentMonths', { months }), value: [dayjs(preset.from), dayjs(preset.to)] }
          })}
          // 不能选到今天（悉尼）以后；选了一头以后，另一头最多离它 3 年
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
          {mode === 'sales' ? t('planogram.designer.tag.salesFailed') : t('planogram.designer.tag.statusFailed')}
        </Button>
      ) : null}
    </>
  )
}

/** 价签底色图例：下架红、断货黄。鼠标停在上面说明各自怎么算。 */
export function TagToneLegend() {
  const { t } = useTranslation()
  return (
    <span className="planogram-designer-tag-legend">
      {t('planogram.designer.tag.legend')}
      {TONES.map((tone) => (
        <span key={tone} title={t(TONE_TEXT[tone].tip)}>
          <i style={{ background: TAG_TONE_COLORS[tone].fill }} />
          {t(TONE_TEXT[tone].label)}
        </span>
      ))}
    </span>
  )
}

/** 下架 / 断货的小标签（大图卡片、右栏选中项）：和价签同一个底色，带文字，不只靠颜色。 */
export function TagToneBadge({ tone }: { tone: TagTone }) {
  const { t } = useTranslation()
  const color = TAG_TONE_COLORS[tone]
  return (
    <span className="planogram-designer-tag-badge" style={{ background: color.fill, color: color.text }} title={t(TONE_TEXT[tone].tip)}>
      {t(TONE_TEXT[tone].label)}
    </span>
  )
}
