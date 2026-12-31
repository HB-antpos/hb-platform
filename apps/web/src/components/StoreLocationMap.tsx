import { Alert, Spin } from 'antd'
import { useEffect, useRef, useState } from 'react'
import type { LayerGroup, Map as LeafletMap } from 'leaflet'
import 'leaflet/dist/leaflet.css'

interface MapCoordinate {
  latitude: number
  longitude: number
}

export interface StoreLocationMapPunch extends MapCoordinate {
  accuracyMeters?: number | null
  label: string
}

interface StoreLocationMapProps {
  store: (MapCoordinate & { label: string }) | null
  /** 分店周围的允许范围（米）。 */
  radiusMeters: number
  /** 有值时同时画出打卡位置，并用虚线连到分店。 */
  punch?: StoreLocationMapPunch
  /** 传入后可以在地图上点选位置。 */
  onPick?: (coordinate: MapCoordinate) => void
  ariaLabel: string
  loadFailedText: string
  tileLoadFailedText: string
}

const STORE_COLOR = '#1677ff'
const PUNCH_COLOR = '#ff4d4f'
// 还没设置位置时先显示整个澳大利亚，由维护的人自己放大去找，不替人猜位置。
const AUSTRALIA_BOUNDS: [[number, number], [number, number]] = [[-39.5, 114], [-11, 154]]

// Leaflet 会把字符串提示当 HTML 解析；分店名、员工名是人填的，所以包成元素按纯文本显示。
function textTooltip(text: string) {
  const element = document.createElement('span')
  element.textContent = text
  return element
}

/** 分店位置图：设置分店位置（可点选）和查看打卡位置异常共用。 */
export default function StoreLocationMap({
  store,
  radiusMeters,
  punch,
  onPick,
  ariaLabel,
  loadFailedText,
  tileLoadFailedText,
}: StoreLocationMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const layerRef = useRef<LayerGroup | null>(null)
  const [leaflet, setLeaflet] = useState<{ module: typeof import('leaflet'); map: LeafletMap } | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [tileLoadFailed, setTileLoadFailed] = useState(false)
  // 点选后父组件会立刻把新坐标传回来；这一次不重新取景，否则每点一下视野就跳走。
  const pickedRef = useRef(false)
  const onPickRef = useRef(onPick)
  onPickRef.current = onPick

  // 地图只建一次；坐标变化时只重画下面的图层。
  useEffect(() => {
    let disposed = false
    let map: LeafletMap | undefined
    let resizeObserver: ResizeObserver | undefined

    const initializeMap = async () => {
      try {
        const module = await import('leaflet')
        if (disposed || !containerRef.current) return

        const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
        map = module.map(containerRef.current, {
          zoomAnimation: !reducedMotion,
          fadeAnimation: !reducedMotion,
          markerZoomAnimation: !reducedMotion,
        })
        map.fitBounds(AUSTRALIA_BOUNDS, { animate: false })

        const tileLayer = module.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
          maxZoom: 19,
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
        })
        tileLayer.on('tileerror', () => {
          if (!disposed) setTileLoadFailed(true)
        })
        tileLayer.addTo(map)
        layerRef.current = module.layerGroup().addTo(map)

        map.on('click', (event) => {
          if (!onPickRef.current) return
          pickedRef.current = true
          const { lat, lng } = event.latlng.wrap()
          onPickRef.current({ latitude: lat, longitude: lng })
        })
        // 弹窗打开动画期间容器尺寸会变，不通知 Leaflet 的话只会加载一角图块。
        if (typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver(() => map?.invalidateSize({ animate: false }))
          resizeObserver.observe(containerRef.current)
        }
        setLeaflet({ module, map })
      } catch (error) {
        console.error('Store location map initialization failed', error)
        if (!disposed) setLoadFailed(true)
      }
    }

    void initializeMap()
    return () => {
      disposed = true
      resizeObserver?.disconnect()
      layerRef.current = null
      map?.remove()
    }
  }, [])

  const storeLatitude = store?.latitude
  const storeLongitude = store?.longitude
  const storeLabel = store?.label
  const punchLatitude = punch?.latitude
  const punchLongitude = punch?.longitude
  const punchAccuracy = punch?.accuracyMeters
  const punchLabel = punch?.label

  useEffect(() => {
    const layer = layerRef.current
    if (!leaflet || !layer) return
    const { module, map } = leaflet
    layer.clearLayers()
    if (storeLatitude === undefined || storeLongitude === undefined) return

    const storeLatLng = module.latLng(storeLatitude, storeLongitude)
    module.circle(storeLatLng, {
      radius: radiusMeters,
      color: STORE_COLOR,
      fillOpacity: 0.08,
      weight: 1,
      interactive: false,
    }).addTo(layer)
    module.circleMarker(storeLatLng, { radius: 7, color: '#ffffff', fillColor: STORE_COLOR, fillOpacity: 1, weight: 2 })
      .bindTooltip(textTooltip(storeLabel ?? ''), { direction: 'top' })
      .addTo(layer)

    const bounds = storeLatLng.toBounds(radiusMeters * 2)
    if (punchLatitude !== undefined && punchLongitude !== undefined) {
      const punchLatLng = module.latLng(punchLatitude, punchLongitude)
      bounds.extend(punchLatLng)
      module.polyline([storeLatLng, punchLatLng], { color: PUNCH_COLOR, weight: 2, opacity: 0.7, dashArray: '6 6' }).addTo(layer)
      if (typeof punchAccuracy === 'number' && punchAccuracy > 0) {
        module.circle(punchLatLng, { radius: punchAccuracy, color: PUNCH_COLOR, fillOpacity: 0.08, weight: 1, interactive: false }).addTo(layer)
      }
      module.circleMarker(punchLatLng, { radius: 7, color: '#ffffff', fillColor: PUNCH_COLOR, fillOpacity: 1, weight: 2 })
        .bindTooltip(textTooltip(punchLabel ?? ''), { direction: 'top' })
        .addTo(layer)
    }

    if (pickedRef.current) {
      pickedRef.current = false
      // 在全国视图上直接点选时，放大到能看清街道，方便再点准。
      if (map.getZoom() >= 15) return
    }
    map.fitBounds(bounds, { animate: false, maxZoom: 17, padding: [24, 24] })
  }, [leaflet, radiusMeters, storeLatitude, storeLongitude, storeLabel, punchLatitude, punchLongitude, punchAccuracy, punchLabel])

  if (loadFailed) {
    return <Alert type="warning" showIcon message={loadFailedText} />
  }

  return (
    <div>
      {tileLoadFailed ? (
        <Alert type="warning" showIcon message={tileLoadFailedText} style={{ marginBottom: 8 }} />
      ) : null}
      <Spin spinning={!leaflet}>
        <div
          ref={containerRef}
          role="application"
          aria-label={ariaLabel}
          style={{
            width: '100%',
            height: 360,
            border: '1px solid var(--ant-color-border-secondary, #f0f0f0)',
            borderRadius: 8,
            overflow: 'hidden',
            cursor: onPick ? 'crosshair' : undefined,
          }}
        />
      </Spin>
    </div>
  )
}
