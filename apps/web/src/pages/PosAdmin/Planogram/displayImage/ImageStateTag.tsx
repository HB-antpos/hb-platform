import { Tag } from 'antd'
import { useTranslation } from 'react-i18next'
import type { DisplayImageState } from './displayImage'

/** 图片状态的小标签：已确认 / 需换图 / 图片已更换 / 待校对。 */
export default function ImageStateTag({ state }: { state: DisplayImageState }) {
  const { t } = useTranslation()
  if (state === 'confirmed') return <Tag color="success">{t('planogram.images.state.confirmed')}</Tag>
  if (state === 'replace') return <Tag color="error">{t('planogram.images.state.replace')}</Tag>
  if (state === 'changed') return <Tag color="warning">{t('planogram.images.state.changed')}</Tag>
  return <Tag color="warning">{t('planogram.images.state.pending')}</Tag>
}
