import { Alert, Spin } from 'antd'
import { useEffect, useRef, useState } from 'react'
import type { Map as LeafletMap } from 'leaflet'
import 'leaflet/dist/leaflet.css'

// 本组件由详情抽屉 lazy() 按需加载，Leaflet 本体再在挂载后动态导入：
// 不进首屏，也不进设备管家页的主 chunk；只有点了「显示地图」才会去请求 OSM 图块。
// 为了不和页面共用运行时模块（共享模块会被并进页面 chunk、反过来被本 chunk 静态引用），这里只依赖 antd / react / leaflet，文案全部由外面传进来。

export interface DeviceLocationMapPoint {
  key: string
  latitude: number
  longitude: number
  /** 精度半径（米）；只给最新点画精度圆。 */
  accuracyMeters: number | null
  /** 鼠标悬停时显示的文字（时间、精度等），纯文本。 */
  label: string
}

interface DeviceLocationMapProps {
  /** 从旧到新；最后一个是最新位置。 */
  points: DeviceLocationMapPoint[]
  ariaLabel: string
  loadFailedText: string
  tileLoadFailedText: string
}

const TRACK_COLOR = '#1677ff'
const LATEST_COLOR = '#ff4d4f'

// Leaflet 遇到字符串提示会当 HTML 解析；文字里有平板上报的内容，所以包成元素、按纯文本放进去。
function textTooltip(text: string) {
  const element = document.createElement('span')
  element.textContent = text
  return element
}

export default function DeviceLocationMap({ points, ariaLabel, loadFailedText, tileLoadFailedText }: DeviceLocationMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [tileLoadFailed, setTileLoadFailed] = useState(false)

  useEffect(() => {
    let disposed = false
    let map: LeafletMap | undefined

    setLoading(true)
    setLoadFailed(false)
    setTileLoadFailed(false)

    const initializeMap = async () => {
      try {
        const leafletModule = await import('leaflet')
        if (disposed || !containerRef.current) return

        const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
        map = leafletModule.map(containerRef.current, {
          zoomAnimation: !reducedMotion,
          fadeAnimation: !reducedMotion,
          markerZoomAnimation: !reducedMotion,
        })

        const tileLayer = leafletModule.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
          maxZoom: 19,
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
        })
        tileLayer.on('tileerror', () => {
          if (!disposed) setTileLoadFailed(true)
        })
        tileLayer.addTo(map)

        const latLngs = points.map((point) => leafletModule.latLng(point.latitude, point.longitude))
        const lastIndex = points.length - 1

        // 轨迹线在最底下，历史点是小圆点，最新点最后画（压在最上面）并带精度圆。
        if (latLngs.length >= 2) {
          leafletModule.polyline(latLngs, { color: TRACK_COLOR, opacity: 0.6, weight: 3 }).addTo(map)
        }
        points.forEach((point, index) => {
          if (index === lastIndex) return
          leafletModule.circleMarker(latLngs[index], {
            radius: 4,
            color: TRACK_COLOR,
            fillColor: TRACK_COLOR,
            fillOpacity: 0.8,
            weight: 1,
          })
            .bindTooltip(textTooltip(point.label), { direction: 'top' })
            .addTo(map!)
        })

        const latest = points[lastIndex]
        if (latest) {
          const latestLatLng = latLngs[lastIndex]
          if (typeof latest.accuracyMeters === 'number' && latest.accuracyMeters > 0) {
            leafletModule.circle(latestLatLng, {
              radius: latest.accuracyMeters,
              color: LATEST_COLOR,
              fillColor: LATEST_COLOR,
              fillOpacity: 0.08,
              opacity: 0.4,
              weight: 1,
              interactive: false,
            }).addTo(map)
          }
          leafletModule.circleMarker(latestLatLng, {
            radius: 8,
            color: '#ffffff',
            fillColor: LATEST_COLOR,
            fillOpacity: 1,
            weight: 2,
          })
            .bindTooltip(textTooltip(latest.label), { direction: 'top' })
            .addTo(map)
        }

        if (latLngs.length >= 2) {
          map.fitBounds(leafletModule.latLngBounds(latLngs), {
            animate: !reducedMotion,
            maxZoom: 18,
            padding: [28, 28],
          })
        } else if (latLngs[0]) {
          // 只有一个点：按精度圆的大小大致取景，没有精度时给街区级别。
          const accuracy = latest?.accuracyMeters ?? 0
          if (accuracy > 0) {
            map.fitBounds(leafletModule.latLng(latLngs[0]).toBounds(accuracy * 2.5), { animate: !reducedMotion, maxZoom: 18 })
          } else {
            map.setView(latLngs[0], 17, { animate: !reducedMotion })
          }
        }

        if (!disposed) setLoading(false)
      } catch (error) {
        console.error('Device agent location map initialization failed', error)
        if (!disposed) {
          setLoading(false)
          setLoadFailed(true)
        }
      }
    }

    void initializeMap()
    return () => {
      disposed = true
      map?.remove()
    }
  }, [points])

  if (loadFailed) {
    return <Alert type="warning" showIcon message={loadFailedText} />
  }

  return (
    <div style={{ position: 'relative' }}>
      {tileLoadFailed ? (
        <Alert type="warning" showIcon message={tileLoadFailedText} style={{ marginBottom: 8 }} />
      ) : null}
      <div
        ref={containerRef}
        role="region"
        aria-label={ariaLabel}
        style={{
          width: '100%',
          height: 320,
          border: '1px solid #f0f0f0',
          borderRadius: 8,
          overflow: 'hidden',
        }}
      />
      {loading ? (
        <div
          style={{
            position: 'absolute',
            inset: tileLoadFailed ? 48 : 0,
            display: 'grid',
            placeItems: 'center',
            background: 'rgba(255, 255, 255, 0.7)',
            pointerEvents: 'none',
          }}
        >
          <Spin />
        </div>
      ) : null}
    </div>
  )
}
