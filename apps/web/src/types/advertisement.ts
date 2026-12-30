export type AdvertisementMediaType = 'Image' | 'Video'

/**
 * 广告版式：决定客显在哪个广告位播放。
 * - Landscape 横版：只在空闲全屏播放
 * - Portrait 竖版：只在收银时右侧广告位播放
 * - Any 通用：两处都播（旧广告一律为 Any）
 */
export type AdvertisementOrientation = 'Landscape' | 'Portrait' | 'Any'

/** 有客显、会播广告的收银端；手持端不播广告，不能作为投放目标。 */
export type AdvertisementDeviceSystem = 'Windows' | 'AndroidTablet' | 'iPadOS'

export interface AdvertisementStoreItemDto {
  storeCode: string
  storeName?: string
}

/** 广告后台分店选择器的选项（GET /api/react/v1/advertisements/store-options）。 */
export interface AdvertisementStoreOptionDto {
  storeCode: string
  storeName?: string | null
  brandName?: string | null
}

/** 「指定单台」选择器的选项（GET /api/react/v1/advertisements/device-options），只含启用中的设备。 */
export interface AdvertisementDeviceOptionDto {
  deviceCode: string
  deviceSystem: AdvertisementDeviceSystem
  storeCode: string
  storeName?: string | null
  remarks?: string | null
  /** UTC，带 Z。 */
  lastHeartbeatAt?: string | null
}

export interface AdvertisementListDto {
  id: string
  title: string
  description?: string
  mediaType: AdvertisementMediaType
  mediaUrl: string
  thumbnailUrl?: string
  objectKey?: string
  originalFileName?: string
  contentType?: string
  fileSize?: number
  /** 服务端对旧数据也返回 Any；service 层对缺省/未知值统一兜底为 Any。 */
  orientation: AdvertisementOrientation
  /** 素材像素宽高，旧数据或读取失败时为 null。 */
  mediaWidth?: number | null
  mediaHeight?: number | null
  /** 投放设备：按类型或指定单台，二选一；都为空 = 全部设备。service 层把缺省兜底为空数组。 */
  targetDeviceSystems: AdvertisementDeviceSystem[]
  targetDeviceCodes: string[]
  effectiveStart: string
  effectiveEnd: string
  isEnabled: boolean
  sortOrder: number
  stores: AdvertisementStoreItemDto[]
}

export type AdvertisementDetailDto = AdvertisementListDto

export interface CreateAdvertisementDto {
  title: string
  description?: string
  mediaType: AdvertisementMediaType
  mediaUrl: string
  thumbnailUrl?: string
  objectKey?: string
  originalFileName?: string
  contentType?: string
  fileSize?: number
  orientation: AdvertisementOrientation
  /** 素材像素宽高：两者要么都有、要么都为 null。 */
  mediaWidth: number | null
  mediaHeight: number | null
  /** 两项都必须传：服务端把「两项都不传」当作旧客户端、保持原值，漏传会导致改不回「全部设备」。 */
  targetDeviceSystems: AdvertisementDeviceSystem[]
  targetDeviceCodes: string[]
  effectiveStart: string
  effectiveEnd: string
  isEnabled: boolean
  sortOrder: number
  stores: AdvertisementStoreItemDto[]
}

export type UpdateAdvertisementDto = CreateAdvertisementDto

export interface AdvertisementGridResult {
  items: AdvertisementListDto[]
  total: number
}

export interface AdvertisementUploadSignatureRequest {
  fileName: string
  contentType: string
  fileSize: number
  mediaType: AdvertisementMediaType
}

export interface AdvertisementUploadSignatureResponse {
  url: string
  mediaUrl?: string
  uploadUrl?: string
  objectKey: string
  headers?: Record<string, string>
}

export interface AdvertisementPayloadInput {
  title: string
  description?: string | null
  mediaType: AdvertisementMediaType
  mediaUrl: string
  thumbnailUrl?: string | null
  objectKey?: string | null
  originalFileName?: string | null
  contentType?: string | null
  fileSize?: number | null
  orientation?: AdvertisementOrientation | string | null
  mediaWidth?: number | null
  mediaHeight?: number | null
  targetDeviceSystems?: AdvertisementDeviceSystem[]
  targetDeviceCodes?: string[]
  effectiveStart: string | { toISOString: () => string }
  effectiveEnd: string | { toISOString: () => string }
  isEnabled?: boolean
  sortOrder?: number | null
  stores?: Array<string | AdvertisementStoreItemDto>
}
