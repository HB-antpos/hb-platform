import { LeftOutlined, RightOutlined } from '@ant-design/icons'
import { Alert, Button, Modal, Space, Spin, Typography, theme } from 'antd'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { fetchFaceEntryPhoto } from '../../../services/faceMatchService'
import type { FaceUnwelcomeEntry } from '../../../types/faceMatch'
import {
  ENTRY_PHOTO_ERROR_KEYS,
  createReferenceImageSession,
  isRetryableImageFailure,
  referenceSlot,
  type ReviewImageSession,
  type ReviewImageState,
  type ReviewImageStates,
} from './imageLogic'
import { stepTargetIndex } from './logic'
import { NUMERIC_STYLE } from './shared'

interface EntryPhotosModalProps {
  /** 要看照片的条目快照。父组件只在点「查看照片」后才挂载本组件，并以 entryId 作 key：换条目即重新挂载。 */
  entry: FaceUnwelcomeEntry
  onClose: () => void
}

interface EntryPhotoViewProps {
  state: ReviewImageState | undefined
  alt: string
  broken: boolean
  onBroken: () => void
  onRetry: () => void
}

/** 单张条目照片：<img src> 永远是会话里的 objectURL，不是后端地址；固定最小高度，切换时不跳动。 */
function EntryPhotoView({ state, alt, broken, onBroken, onRetry }: EntryPhotoViewProps) {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const frame = { minHeight: 320, display: 'flex', alignItems: 'center', justifyContent: 'center' } as const
  if (!state || state.status === 'loading') {
    return (
      <div style={frame}>
        <Spin tip={t('faceMatch.unwelcome.photos.loading')}>
          <div style={{ padding: 24 }} />
        </Spin>
      </div>
    )
  }
  if (state.status === 'error' || broken) {
    // 解码失败（字节损坏）按通用失败展示，但不提供重试：重拉拿到的还是同样的字节，只会多记一次审计。
    const kind = state.status === 'error' ? state.kind : 'failed'
    const retryable = state.status === 'error' && isRetryableImageFailure(state.kind)
    return (
      <div style={frame}>
        <Alert
          type={kind === 'gone' ? 'warning' : 'error'}
          showIcon
          message={t(ENTRY_PHOTO_ERROR_KEYS[kind])}
          action={retryable ? <Button size="small" onClick={onRetry}>{t('faceMatch.common.retry')}</Button> : undefined}
          style={{ width: '100%' }}
        />
      </div>
    )
  }
  return (
    <div style={{ ...frame, background: token.colorFillQuaternary, borderRadius: token.borderRadius, lineHeight: 0 }}>
      <img
        src={state.url}
        alt={alt}
        draggable={false}
        style={{ display: 'block', maxWidth: '100%', maxHeight: '60vh', objectFit: 'contain' }}
        onError={onBroken}
      />
    </div>
  )
}

/**
 * 名单条目「查看照片」弹框（敏感生物识别信息）：一次显示一张参考照片，多张时上一张 / 下一张翻页。
 * 约定（由 sourceContract / imageLogic 测试守住）：
 * 1. 挂载（用户点「查看照片」）后才请求：先取第 1 张，切到哪张才取哪张，已取过的留在会话 state 里不重复取，不预取；
 * 2. 每次读取服务端都写审计，所以失败后也不自动重拉，只有「读取失败」才给重试按钮；照片已清理（条目已撤回，或到期后的保留期已过）显示「照片已清理」；
 *    到期后仍在保留期内的条目照片还留着（等续期），照常能看；
 * 3. 图片只以 Blob → objectURL 存在于会话里；关闭 / 换条目 / 卸载时 effect 清理函数 dispose：中止在途请求并 revoke 全部 objectURL。
 */
export default function EntryPhotosModal({ entry, onClose }: EntryPhotosModalProps) {
  const { t } = useTranslation()
  const [states, setStates] = useState<ReviewImageStates>(() => new Map())
  // 字节已拿到但浏览器解码失败（内容损坏）的照片槽位。
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set())
  const [index, setIndex] = useState(0)
  const sessionRef = useRef<ReviewImageSession | null>(null)

  const entryId = entry.entryId
  const photoCount = Math.max(0, Math.trunc(entry.photoCount))

  useEffect(() => {
    if (photoCount === 0) return
    const session = createReferenceImageSession({
      referenceCount: photoCount,
      fetchReference: (photoIndex, signal) => fetchFaceEntryPhoto(entryId, photoIndex, signal),
      onChange: setStates,
    })
    sessionRef.current = session
    void session.start()
    // 关闭 / 换条目 / 卸载（含 React 严格模式的重复挂载）：中止在途请求并 revoke 全部 objectURL，state 里也不留已撤销的地址。
    return () => {
      session.dispose()
      sessionRef.current = null
      setStates(new Map())
    }
  }, [entryId, photoCount])

  const current = Math.min(index, Math.max(0, photoCount - 1))
  const slot = referenceSlot(current)

  const go = (delta: -1 | 1) => {
    const next = stepTargetIndex(current, delta, photoCount)
    setIndex(next)
    void sessionRef.current?.loadReference(next)
  }

  return (
    <Modal
      open
      width="min(720px, 96vw)"
      title={t('faceMatch.unwelcome.photos.title')}
      destroyOnHidden
      onCancel={onClose}
      styles={{ body: { maxHeight: '78vh', overflowY: 'auto' } }}
      footer={
        <Space wrap style={{ width: '100%', justifyContent: 'space-between' }}>
          {photoCount > 1 ? (
            <Space size={8}>
              <Button icon={<LeftOutlined />} disabled={current <= 0} onClick={() => go(-1)}>
                {t('faceMatch.unwelcome.photos.prev')}
              </Button>
              <Typography.Text style={NUMERIC_STYLE}>{t('faceMatch.unwelcome.photos.position', { index: current + 1, total: photoCount })}</Typography.Text>
              <Button disabled={current >= photoCount - 1} onClick={() => go(1)}>
                {t('faceMatch.unwelcome.photos.next')}
                <RightOutlined />
              </Button>
            </Space>
          ) : (
            <span />
          )}
          <Button onClick={onClose}>{t('faceMatch.review.close')}</Button>
        </Space>
      }
    >
      <Space direction="vertical" size={8} style={{ width: '100%' }}>
        <Space size={6} wrap>
          <Typography.Text type="secondary">{t('faceMatch.unwelcome.columns.evidenceRef')}</Typography.Text>
          <Typography.Text>{entry.evidenceRef}</Typography.Text>
        </Space>
        <EntryPhotoView
          // 切换照片时换 key：旧图卸载，不残留上一张的解码失败状态。
          key={slot}
          state={states.get(slot)}
          alt={t('faceMatch.unwelcome.photos.title')}
          broken={broken.has(slot)}
          onBroken={() => setBroken((currentBroken) => new Set(currentBroken).add(slot))}
          onRetry={() => void sessionRef.current?.retryReference(current)}
        />
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t('faceMatch.unwelcome.photos.sensitiveNotice')}
        </Typography.Text>
      </Space>
    </Modal>
  )
}
