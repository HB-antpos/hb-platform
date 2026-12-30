import { useTranslation } from 'react-i18next'
import { TAG_TONE_COLORS, type TagTone } from './Designer/tagDisplay'
import { SUPPLY_STATUS_TEXT } from './supplyStatusDisplay'

/**
 * 下架 / 断货的小标签：和价签同一个底色，带文字，不只靠颜色。上架的商品不标。
 * 陈列参数列表、图片校对卡片、设计器的商品库 / 右栏 / 大图卡片共用。
 */
export default function TagToneBadge({ tone }: { tone: TagTone }) {
  const { t } = useTranslation()
  const color = TAG_TONE_COLORS[tone]
  return (
    <span className="planogram-tone-badge" style={{ background: color.fill, color: color.text }} title={t(SUPPLY_STATUS_TEXT[tone].tip)}>
      {t(SUPPLY_STATUS_TEXT[tone].label)}
    </span>
  )
}
