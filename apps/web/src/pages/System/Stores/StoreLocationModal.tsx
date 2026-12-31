import { Alert, Button, Form, Input, Modal, Popconfirm, Typography, message } from 'antd'
import { Suspense, lazy, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { clearStoreLocation, setStoreLocation } from '../../../services/storeLocationService'
import type { StoreDto } from '../../../types/store'
import type { StoreLocationDto } from '../../../types/storeLocation'
import { PUNCH_DISTANCE_THRESHOLD_METERS, formatCoordinate, parseCoordinateText } from './storeLocationLogic'

// 地图只有打开弹窗才用得到，不进分店管理页的主代码块。
const StoreLocationMap = lazy(() => import('../../../components/StoreLocationMap'))

interface StoreLocationModalProps {
  /** null = 关闭。 */
  store: StoreDto | null
  location?: StoreLocationDto
  onClose: () => void
  /** 保存后回传新位置；清除后回传 null。 */
  onChanged: (storeGuid: string, location: StoreLocationDto | null) => void
}

const parseErrorKeys = {
  format: 'system.stores.location.errorFormat',
  swapped: 'system.stores.location.errorSwapped',
  outOfRange: 'system.stores.location.errorOutOfRange',
} as const

export default function StoreLocationModal({ store, location, onClose, onChanged }: StoreLocationModalProps) {
  const { t } = useTranslation()
  const [text, setText] = useState('')
  const [saving, setSaving] = useState(false)
  const storeGuid = store?.storeGUID

  // 只在换了分店时回填：打开期间列表重新加载，不能冲掉正在填的坐标。
  useEffect(() => {
    setText(location ? formatCoordinate(location) : '')
  }, [storeGuid])

  const parsed = text.trim() ? parseCoordinateText(text) : null
  const coordinate = parsed?.ok ? parsed.coordinate : null
  const errorText = parsed && !parsed.ok ? t(parseErrorKeys[parsed.reason]) : undefined

  const run = async (action: () => Promise<StoreLocationDto | null>, successKey: string) => {
    if (!storeGuid) return
    setSaving(true)
    try {
      onChanged(storeGuid, await action())
      message.success(t(successKey))
      onClose()
    } catch (error) {
      console.error(error)
      message.error(error instanceof Error ? error.message : t('system.stores.location.saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  const handleSave = () => {
    if (!storeGuid || !coordinate) return
    void run(() => setStoreLocation(storeGuid, coordinate), 'system.stores.location.saved')
  }

  const handleClear = () => {
    if (!storeGuid) return
    void run(async () => {
      await clearStoreLocation(storeGuid)
      return null
    }, 'system.stores.location.cleared')
  }

  return (
    <Modal
      title={t('system.stores.location.title', { name: store?.storeName ?? '' })}
      open={Boolean(store)}
      onCancel={onClose}
      width={680}
      closable={!saving}
      maskClosable={!saving}
      keyboard={!saving}
      destroyOnHidden
      footer={(
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          {location ? (
            <Popconfirm
              title={t('system.stores.location.clearConfirm')}
              okText={t('system.stores.location.clear')}
              okButtonProps={{ danger: true }}
              cancelText={t('common.cancel')}
              onConfirm={handleClear}
            >
              <Button danger type="text" disabled={saving} style={{ marginInlineEnd: 'auto' }}>
                {t('system.stores.location.clear')}
              </Button>
            </Popconfirm>
          ) : null}
          <Button disabled={saving} onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="primary" loading={saving} disabled={!coordinate} onClick={handleSave}>{t('common.save')}</Button>
        </div>
      )}
    >
      <Typography.Paragraph type="secondary">
        {t('system.stores.location.purpose', { meters: PUNCH_DISTANCE_THRESHOLD_METERS })}
      </Typography.Paragraph>
      {store?.address ? (
        <Typography.Paragraph>
          {store.address}{' '}
          <Typography.Link
            href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(store.address)}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t('system.stores.location.openGoogleMaps')}
          </Typography.Link>
        </Typography.Paragraph>
      ) : (
        <Alert type="info" showIcon message={t('system.stores.location.noAddress')} style={{ marginBottom: 16 }} />
      )}
      <Form layout="vertical">
        <Form.Item
          label={t('system.stores.location.coordinate')}
          htmlFor="store-location-coordinate"
          validateStatus={errorText ? 'error' : undefined}
          help={errorText ?? t('system.stores.location.coordinateHint')}
        >
          <Input
            id="store-location-coordinate"
            value={text}
            placeholder="-27.469770, 153.025131"
            allowClear
            autoComplete="off"
            onChange={(event) => setText(event.target.value)}
            onPressEnter={handleSave}
          />
        </Form.Item>
      </Form>
      {/* antd 的提示文字会吃掉表单项下边距，这里另外留出和地图的间隔 */}
      <div style={{ height: 12 }} />
      <Suspense fallback={<div style={{ height: 360 }} />}>
        <StoreLocationMap
          store={coordinate ? { ...coordinate, label: store?.storeName ?? '' } : null}
          radiusMeters={PUNCH_DISTANCE_THRESHOLD_METERS}
          onPick={(picked) => setText(formatCoordinate(picked))}
          ariaLabel={t('system.stores.location.mapLabel')}
          loadFailedText={t('system.stores.location.mapLoadFailed')}
          tileLoadFailedText={t('system.stores.location.tileLoadFailed')}
        />
      </Suspense>
    </Modal>
  )
}
