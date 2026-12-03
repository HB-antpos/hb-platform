import { DeleteOutlined, PictureOutlined } from '@ant-design/icons'
import { Spin, Tooltip, theme } from 'antd'
import { useTranslation } from 'react-i18next'

import type { HitThumbnailState } from './imageLogic'
import type { EntryThumbnailPlan } from './logic'

interface EntryThumbnailProps {
  /** 这个条目的缩略图来源（logic.planEntryThumbnail）：只有 request 才会用到 state。 */
  plan: EntryThumbnailPlan
  /** 来自 useEntryThumbnails 的状态；plan 为 request 而状态还没到时按加载中处理。 */
  state: HitThumbnailState | undefined
}

/**
 * 名单条目列表里的缩略图（40×40，条目第 1 张参考照片）：<img src> 永远是会话里的 objectURL，不是后端地址。
 * 照片已清理（已撤回 / 保留期已过）的条目不请求，直接显示「已删除」占位；没有照片或这次读不到的显示普通占位。
 * 占位与「名单命中」列表的过期占位同一种样式：同尺寸虚线框，文字放悬停提示，不挤占相邻列。
 */
export default function EntryThumbnail({ plan, state }: EntryThumbnailProps) {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const frame = {
    width: 40,
    height: 40,
    borderRadius: token.borderRadius,
    overflow: 'hidden',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  } as const
  const placeholder = { ...frame, border: `1px dashed ${token.colorBorder}`, color: token.colorTextQuaternary } as const

  if (plan === 'gone') {
    return (
      <Tooltip title={t('faceMatch.unwelcome.thumb.gone')}>
        <div aria-label={t('faceMatch.unwelcome.thumb.gone')} style={placeholder}>
          <DeleteOutlined style={{ fontSize: 16 }} />
        </div>
      </Tooltip>
    )
  }
  if (plan === 'placeholder') {
    return (
      <Tooltip title={t('faceMatch.unwelcome.thumb.none')}>
        <div aria-label={t('faceMatch.unwelcome.thumb.none')} style={placeholder}>
          <PictureOutlined style={{ fontSize: 16 }} />
        </div>
      </Tooltip>
    )
  }
  if (!state || state.status === 'loading') {
    return (
      <div style={{ ...frame, background: token.colorFillQuaternary }}>
        <Spin size="small" />
      </div>
    )
  }
  if (state.status === 'none') {
    // 取了但没拿到（整批失败、无权限、刚被清理）：不弹错、不重试，原图仍可从「查看照片」按需读取。
    return (
      <Tooltip title={t('faceMatch.unwelcome.thumb.unavailable')}>
        <div aria-label={t('faceMatch.unwelcome.thumb.unavailable')} style={placeholder}>
          <PictureOutlined style={{ fontSize: 16 }} />
        </div>
      </Tooltip>
    )
  }
  return (
    <div style={{ ...frame, background: token.colorFillQuaternary }}>
      <img
        src={state.url}
        alt={t('faceMatch.unwelcome.thumb.alt')}
        draggable={false}
        style={{ display: 'block', width: 40, height: 40, objectFit: 'cover' }}
      />
    </div>
  )
}
