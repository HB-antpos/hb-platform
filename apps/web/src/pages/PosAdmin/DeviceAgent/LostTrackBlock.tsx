import { EnvironmentOutlined } from '@ant-design/icons'
import { Alert, Button, Skeleton, Space, Typography } from 'antd'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { MeasuredTable } from '../../../components/MeasuredTable'
import { getDeviceAgentLostLocations } from '../../../services/deviceAgentService'
import type { DeviceAgentLocation, DeviceAgentLostTrack } from '../../../types/deviceAgent'
import { createDeviceAgentLocationColumns, toDeviceLocationMapPoints } from './locationCells'
import { buildDeviceAgentLocationTrack, resolveDeviceAgentErrorMessage } from './logic'
import { DEVICE_AGENT_LOST_CASE_ERROR_CODES, localizeDeviceAgentLostErrors, thinDeviceAgentLostTrack } from './lostLogic'

// 地图沿用「查找设备 › 位置」的组件，同样只在点了「显示地图」后才加载。
const DeviceLocationMap = lazy(() => import('./DeviceLocationMap'))

// 下面还有时间线，一页少放几条，别把它推得太远。
const TRACK_PAGE_SIZE = 5

interface LostTrackBlockProps {
  caseId: number
  /** 每变一次就重读一遍轨迹。 */
  refreshToken: number
}

/** 丢失案件的轨迹。只在有 ViewLocation 权限、而且这个案件要定位时才渲染（外面判断），渲染了才请求。 */
export default function LostTrackBlock({ caseId, refreshToken }: LostTrackBlockProps) {
  const { t } = useTranslation()
  const [track, setTrack] = useState<DeviceAgentLostTrack | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [mapVisible, setMapVisible] = useState(false)
  // 关键并发处理：连点刷新时只认最后一次请求的结果。
  const requestIdRef = useRef(0)

  const load = useCallback(async () => {
    const requestId = requestIdRef.current + 1
    requestIdRef.current = requestId
    setLoading(true)
    try {
      const loaded = await getDeviceAgentLostLocations(caseId)
      if (requestIdRef.current !== requestId) {
        return
      }
      setTrack(loaded)
      setLoadError(null)
    } catch (error) {
      if (requestIdRef.current !== requestId) {
        return
      }
      console.error('Load device agent lost track failed', error)
      setLoadError(resolveDeviceAgentErrorMessage(
        error,
        t('deviceAgent.lost.track.loadFailed'),
        localizeDeviceAgentLostErrors(DEVICE_AGENT_LOST_CASE_ERROR_CODES, t),
      ))
    } finally {
      if (requestIdRef.current === requestId) {
        setLoading(false)
      }
    }
  }, [caseId, t])

  useEffect(() => {
    void load()
  }, [load, refreshToken])

  useEffect(() => () => {
    requestIdRef.current += 1
  }, [])

  const items = useMemo(() => track?.items ?? [], [track])
  const points = useMemo(() => buildDeviceAgentLocationTrack(items), [items])
  const mapPoints = useMemo(() => toDeviceLocationMapPoints(thinDeviceAgentLostTrack(points), t), [points, t])

  if (!track) {
    return loadError ? (
      <Alert
        type="error"
        showIcon
        message={loadError}
        action={<Button size="small" loading={loading} onClick={() => void load()}>{t('common.retry')}</Button>}
      />
    ) : <Skeleton active title={false} paragraph={{ rows: 3 }} />
  }

  return (
    <Space direction="vertical" size={12} style={{ width: '100%' }}>
      {loadError ? <Alert type="error" showIcon message={loadError} /> : null}
      {track.truncated ? <Alert type="info" showIcon message={t('deviceAgent.lost.track.truncated', { count: items.length })} /> : null}
      {items.length === 0 ? (
        <Typography.Text type="secondary">{t('deviceAgent.lost.track.empty')}</Typography.Text>
      ) : (
        <>
          <Space size={8} wrap>
            <Typography.Text>{t('deviceAgent.lost.track.count', { count: items.length, points: points.length })}</Typography.Text>
            {points.length > 0 && !mapVisible ? (
              <>
                <Button size="small" icon={<EnvironmentOutlined />} onClick={() => setMapVisible(true)}>
                  {t('deviceAgent.findDevice.location.showMap')}
                </Button>
                <Typography.Text type="secondary">{t('deviceAgent.findDevice.location.showMapHint')}</Typography.Text>
              </>
            ) : null}
          </Space>
          {points.length > 0 && mapVisible ? (
            <>
              <Suspense fallback={<Skeleton active paragraph={{ rows: 6 }} />}>
                <DeviceLocationMap
                  points={mapPoints}
                  ariaLabel={t('deviceAgent.lost.track.mapAria')}
                  loadFailedText={t('deviceAgent.findDevice.location.mapLoadFailed')}
                  tileLoadFailedText={t('deviceAgent.findDevice.location.mapTileLoadFailed')}
                />
              </Suspense>
              {mapPoints.length < points.length ? (
                <Typography.Text type="secondary">{t('deviceAgent.lost.track.thinned', { count: mapPoints.length })}</Typography.Text>
              ) : null}
            </>
          ) : null}
          <MeasuredTable<DeviceAgentLocation>
            metricId="pos-admin.device-agent.lost-track"
            rowKey="id"
            size="small"
            columns={createDeviceAgentLocationColumns(t)}
            dataSource={items}
            loading={loading}
            scroll={{ x: 560 }}
            pagination={{ pageSize: TRACK_PAGE_SIZE, hideOnSinglePage: true, showSizeChanger: false, size: 'small' }}
          />
        </>
      )}
    </Space>
  )
}
