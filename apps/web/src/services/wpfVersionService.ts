import type { ApiResponse, PagedResult } from '../types/api'
import type {
  CreateWpfAppReleaseRequest,
  WpfAppRelease,
  WpfAppReleasePagedResult,
  WpfAppReleaseUpdateRequest,
  WpfInstallerType,
  WpfReleasePolicyRequest,
  WpfReleaseUploadInitRequest,
  WpfReleaseUploadInitRawResult,
  WpfReleaseUploadInitResult,
  WpfTargetDeviceOption,
  WpfTargetDevicePagedResult,
  WpfTargetDeviceSummary,
  WpfTargetStoreOption,
  WpfTargetStoreSummary,
  WpfUpdateRule,
  WpfUpdateRuleImpact,
  WpfUpdateRuleImpactChange,
  WpfUpdateRuleImpactItem,
  WpfUpdateRuleImpactSource,
  WpfUpdateRuleList,
  WpfUpdateRuleRequest,
  WpfUpdateRuleScope,
  WpfUpdateRuleStats,
  WpfUpdateRuleTargetConflict,
  WpfUpdateTargetScope,
} from '../types/wpfVersion'
import request, { unwrapApiData } from '../utils/request'

const WPF_APP_RELEASES_API = '/api/wpf-app-releases'

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function getString(raw: Record<string, unknown>, key: string) {
  const value = raw[key]
  return typeof value === 'string' ? value : null
}

function hasValue(value: string | null | undefined) {
  return typeof value === 'string' && value.trim().length > 0
}

function getBoolean(raw: Record<string, unknown>, key: string) {
  const value = raw[key]
  if (typeof value === 'boolean') {
    return value
  }
  if (typeof value === 'string') {
    return value.trim().toLowerCase() === 'true'
  }
  return false
}

function getNullableBoolean(raw: Record<string, unknown>, key: string) {
  const value = raw[key]
  if (typeof value === 'boolean') {
    return value
  }
  if (typeof value === 'string') {
    const normalizedValue = value.trim().toLowerCase()
    if (normalizedValue === 'true') {
      return true
    }
    if (normalizedValue === 'false') {
      return false
    }
  }
  return null
}

function getNumber(raw: Record<string, unknown>, key: string) {
  const value = raw[key]
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value
  }
  if (typeof value === 'string') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function getStringArray(raw: Record<string, unknown>, key: string) {
  const value = raw[key]
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

function getNumberArray(raw: Record<string, unknown>, key: string) {
  const value = raw[key]
  return Array.isArray(value)
    ? value
      .map((item) => typeof item === 'number' ? item : Number(item))
      .filter((item) => Number.isInteger(item) && item > 0)
    : []
}

function normalizeWpfTargetScope(value: unknown): WpfUpdateTargetScope {
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (normalized === 'stores' || normalized === 'devices') {
      return normalized
    }
  }
  return 'all'
}

function normalizeWpfTargetStoreSummary(value: unknown): WpfTargetStoreSummary | null {
  const raw = asRecord(value)
  const storeGuid = getString(raw, 'storeGuid')?.trim() ?? ''
  if (!storeGuid) {
    return null
  }

  return {
    storeGuid,
    storeCode: getString(raw, 'storeCode')?.trim() ?? '',
    storeName: getString(raw, 'storeName')?.trim() ?? '',
  }
}

function normalizeWpfTargetDeviceSummary(value: unknown): WpfTargetDeviceSummary | null {
  const raw = asRecord(value)
  const deviceRegistrationId = getNumber(raw, 'deviceRegistrationId')
  if (!deviceRegistrationId || !Number.isInteger(deviceRegistrationId) || deviceRegistrationId <= 0) {
    return null
  }

  return {
    deviceRegistrationId,
    systemDeviceNumber: getString(raw, 'systemDeviceNumber')?.trim() ?? '',
    storeCode: getString(raw, 'storeCode')?.trim() ?? '',
    storeName: getString(raw, 'storeName')?.trim() ?? '',
    remarks: getString(raw, 'remarks')?.trim() || null,
  }
}

function normalizeWpfTargetStoreSummaries(value: unknown) {
  if (!Array.isArray(value)) {
    return []
  }

  const summaries = value
    .map(normalizeWpfTargetStoreSummary)
    .filter((item): item is WpfTargetStoreSummary => item !== null)
  return [...new Map(summaries.map((item) => [item.storeGuid.toLowerCase(), item])).values()]
    .sort((left, right) => left.storeGuid.localeCompare(right.storeGuid))
}

function normalizeWpfTargetDeviceSummaries(value: unknown) {
  if (!Array.isArray(value)) {
    return []
  }

  const summaries = value
    .map(normalizeWpfTargetDeviceSummary)
    .filter((item): item is WpfTargetDeviceSummary => item !== null)
  return [...new Map(summaries.map((item) => [item.deviceRegistrationId, item])).values()]
    .sort((left, right) => left.deviceRegistrationId - right.deviceRegistrationId)
}

export function normalizeWpfInstallerType(value: unknown): WpfInstallerType | null {
  if (typeof value !== 'string') {
    return null
  }

  const normalizedValue = value.trim().toLowerCase()

  // 前端只接受更新链真实支持的 exe/msi，避免异常值透传到界面。
  if (normalizedValue === 'exe' || normalizedValue === 'msi') {
    return normalizedValue
  }

  return null
}

function getHeaders(raw: Record<string, unknown>) {
  const headers = asRecord(raw.headers ?? raw.uploadHeaders)
  return Object.fromEntries(
    Object.entries(headers).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  )
}

function normalizePathSegment(value: string) {
  return value.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
}

export function normalizeWpfVersion(value: string) {
  const trimmed = value.trim()
  const match = trimmed.match(/^v?(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?$/i)
  if (!match) {
    return trimmed
  }

  return match[4]
    ? `${match[1]}.${match[2]}.${match[3]}.${match[4]}`
    : `${match[1]}.${match[2]}.${match[3]}`
}

function buildWpfResponseError(raw: Record<string, unknown>) {
  const code = getString(raw, 'code') ?? getString(raw, 'errorCode')
  const message = getString(raw, 'message') ?? 'WPF release request failed'

  return new Error(code ? `${code}: ${message}` : message)
}

function assertWpfResponseSucceeded(payload: unknown) {
  const raw = asRecord(payload)
  const success = getNullableBoolean(raw, 'success') ?? getNullableBoolean(raw, 'isSuccess')

  // WPF 版本接口可能返回 HTTP 200 + success=false，这里统一转成抛错。
  if (success === false) {
    throw buildWpfResponseError(raw)
  }
}

function unwrapWpfResponseData<T>(payload: ApiResponse<T> | T) {
  assertWpfResponseSucceeded(payload)

  return unwrapApiData(payload)
}

function unwrapWpfReleaseListData<T>(payload: ApiResponse<T> | T) {
  assertWpfResponseSucceeded(payload)
  const raw = asRecord(payload)

  // 历史兼容形态是 { data: [], total, page, pageSize }，不能拆掉 data 后丢失同级分页字段。
  if (Array.isArray(raw.data)) {
    return raw
  }

  return unwrapApiData(payload)
}

export function buildWpfReleaseObjectKey(input: {
  channel: string
  version: string
  fileName: string
}) {
  const channel = normalizePathSegment(input.channel).toLowerCase() || 'production'
  const version = normalizePathSegment(normalizeWpfVersion(input.version))
  const fileName = normalizePathSegment(input.fileName).replace(/\s+/g, '-')
  return `wpf-releases/${channel}/${version}/${fileName}`
}

export function normalizeWpfAppRelease(raw: Record<string, unknown>): WpfAppRelease {
  return {
    id: getString(raw, 'id') ?? getString(raw, 'releaseId') ?? '',
    version: getString(raw, 'version') ?? '',
    channel: getString(raw, 'channel') ?? 'production',
    fileName: getString(raw, 'fileName') ?? '',
    fileSize: getNumber(raw, 'fileSize'),
    sha256: getString(raw, 'sha256'),
    installerType: normalizeWpfInstallerType(raw.installerType),
    installerArguments: getString(raw, 'installerArguments'),
    downloadUrl: getString(raw, 'downloadUrl'),
    objectKey: getString(raw, 'objectKey') ?? getString(raw, 'cosObjectKey'),
    releaseNotes: getString(raw, 'releaseNotes'),
    isActive: getBoolean(raw, 'isActive') || getBoolean(raw, 'active'),
    isCurrent: getBoolean(raw, 'isCurrent') || getBoolean(raw, 'current'),
    isRollback: getBoolean(raw, 'isRollback'),
    forceUpdate: getBoolean(raw, 'forceUpdate'),
    minimumSupportedVersion: getString(raw, 'minimumSupportedVersion'),
    targetVersion: getString(raw, 'targetVersion'),
    targetScope: normalizeWpfTargetScope(raw.targetScope),
    targetStoreGuids: [...new Set(getStringArray(raw, 'targetStoreGuids').map((item) => item.trim()).filter(Boolean))].sort(),
    targetDeviceRegistrationIds: [...new Set(getNumberArray(raw, 'targetDeviceRegistrationIds'))].sort((left, right) => left - right),
    // 只挑选后台约定的安全展示字段，授权码和完整硬件标识即使意外出现也不会进入页面模型。
    targetStoreSummaries: normalizeWpfTargetStoreSummaries(raw.targetStoreSummaries),
    targetDeviceSummaries: normalizeWpfTargetDeviceSummaries(raw.targetDeviceSummaries),
    policyUpdatedAt: getString(raw, 'policyUpdatedAt'),
    policyUpdatedBy: getString(raw, 'policyUpdatedBy'),
    createdAt: getString(raw, 'createdAt'),
    updatedAt: getString(raw, 'updatedAt') ?? getString(raw, 'lastModifiedAt'),
  }
}

export function normalizeWpfReleaseUploadInitResult(raw: WpfReleaseUploadInitRawResult): WpfReleaseUploadInitResult {
  const directUpload = asRecord(raw.directUpload)

  // 中文注释：直传初始化成功契约必须显式包含 directUpload，不能把 multipartUpload 误当成可直接 PUT 的地址。
  return {
    uploadUrl: getString(directUpload, 'uploadUrl') ?? getString(directUpload, 'signedUrl') ?? getString(directUpload, 'url') ?? '',
    uploadMethod: getString(directUpload, 'uploadMethod') ?? getString(directUpload, 'method') ?? 'PUT',
    objectKey: getString(asRecord(raw), 'objectKey') ?? getString(directUpload, 'objectKey') ?? getString(asRecord(raw), 'cosObjectKey') ?? '',
    downloadUrl: getString(asRecord(raw), 'downloadUrl') ?? getString(asRecord(raw), 'publicUrl') ?? getString(directUpload, 'publicUrl') ?? '',
    headers: getHeaders(directUpload),
  }
}

export async function getWpfAppReleases(params?: {
  page?: number
  pageSize?: number
  channel?: string
  includeDisabled?: boolean
}): Promise<WpfAppReleasePagedResult> {
  const page = params?.page ?? 1
  const pageSize = params?.pageSize ?? 10
  const response = await request.get<
    | ApiResponse<PagedResult<Record<string, unknown>>>
    | PagedResult<Record<string, unknown>>
    | {
        data?: Record<string, unknown>[]
        list?: Record<string, unknown>[]
        items?: Record<string, unknown>[]
        total?: number
        totalCount?: number
        page?: number
        pageSize?: number
      }
  >(WPF_APP_RELEASES_API, {
    params: {
      page,
      pageSize,
      channel: params?.channel,
      includeDisabled: params?.includeDisabled,
    },
  })

  const raw = asRecord(unwrapWpfReleaseListData(response))
  // 兼容 items/list/data 三种分页形态，避免代理层包装差异影响页面。
  const rawItems = Array.isArray(raw.items)
    ? raw.items
    : Array.isArray(raw.list)
      ? raw.list
      : Array.isArray(raw.data)
        ? raw.data
        : []

  return {
    items: rawItems.map((item) => normalizeWpfAppRelease(asRecord(item))),
    total: Number(raw.total ?? raw.totalCount ?? rawItems.length),
    page: Number(raw.page ?? page),
    pageSize: Number(raw.pageSize ?? pageSize),
  }
}

export async function initWpfReleaseUpload(input: WpfReleaseUploadInitRequest) {
  const payload = {
    ...input,
    channel: input.channel.trim().toLowerCase(),
    version: normalizeWpfVersion(input.version),
    fileName: input.fileName.trim(),
    sha256: input.sha256?.trim() || undefined,
    contentType: input.contentType || undefined,
    objectKey: buildWpfReleaseObjectKey(input),
  }
  const response = await request.post<ApiResponse<Record<string, unknown>> | Record<string, unknown>>(
    `${WPF_APP_RELEASES_API}/upload/init`,
    payload,
  )
  const uploadInit = normalizeWpfReleaseUploadInitResult(asRecord(unwrapWpfResponseData(response)))
  // 上传初始化必须返回可直接 PUT 的地址，避免后续 fetch 空 URL。
  if (!hasValue(uploadInit.uploadUrl)) {
    throw new Error('WPF release upload init response is missing uploadUrl')
  }
  // 发布记录依赖可下载地址，初始化阶段缺失时立即失败。
  if (!hasValue(uploadInit.downloadUrl)) {
    throw new Error('WPF release upload init response is missing downloadUrl')
  }
  return uploadInit
}

export async function uploadWpfReleaseFile(file: File, upload: WpfReleaseUploadInitResult) {
  // 二次防御：即使调用方绕过初始化校验，也不能向空地址发起上传。
  if (!hasValue(upload.uploadUrl)) {
    throw new Error('WPF release uploadUrl is required before uploading file')
  }

  const response = await fetch(upload.uploadUrl, {
    method: upload.uploadMethod || 'PUT',
    headers: upload.headers,
    body: file,
  })

  if (!response.ok) {
    throw new Error(`COS upload failed (${response.status})`)
  }
}

export async function createWpfAppRelease(input: CreateWpfAppReleaseRequest) {
  const payload = {
    ...input,
    version: normalizeWpfVersion(input.version),
    channel: input.channel.trim().toLowerCase(),
    fileName: input.fileName.trim(),
    sha256: input.sha256?.trim() || undefined,
    installerArguments: input.installerArguments?.trim() || undefined,
    releaseNotes: input.releaseNotes?.trim() || undefined,
    cosObjectKey: input.objectKey,
  }
  const response = await request.post<ApiResponse<Record<string, unknown>> | Record<string, unknown>>(
    WPF_APP_RELEASES_API,
    payload,
  )
  return normalizeWpfAppRelease(asRecord(unwrapWpfResponseData(response)))
}

export async function saveWpfReleasePolicy(input: WpfReleasePolicyRequest) {
  const targetScope = normalizeWpfTargetScope(input.targetScope)
  const channel = input.channel.trim().toLowerCase() || 'production'
  const payload: WpfReleasePolicyRequest = {
    channel,
    targetVersion: normalizeWpfVersion(input.targetVersion),
    minimumSupportedVersion: normalizeWpfVersion(input.minimumSupportedVersion),
    forceUpdate: input.forceUpdate,
    isRollback: input.isRollback,
    rollbackConfirmed: input.rollbackConfirmed,
    targetScope,
    targetStoreGuids: targetScope === 'stores'
      ? [...new Set(input.targetStoreGuids.map((item) => item.trim()).filter(Boolean))].sort()
      : [],
    targetDeviceRegistrationIds: targetScope === 'devices'
      ? [...new Set(input.targetDeviceRegistrationIds.filter((item) => Number.isInteger(item) && item > 0))]
        .sort((left, right) => left - right)
      : [],
  }
  const response = await request.post<ApiResponse<unknown> | unknown>(
    `${WPF_APP_RELEASES_API}/policy/${encodeURIComponent(channel)}`,
    payload,
  )
  return unwrapWpfResponseData(response)
}

function normalizeWpfTargetStoreOption(value: unknown): WpfTargetStoreOption | null {
  const raw = asRecord(value)
  const storeGuid = getString(raw, 'storeGuid')?.trim() ?? ''
  if (!storeGuid) {
    return null
  }
  return {
    storeGuid,
    storeCode: getString(raw, 'storeCode')?.trim() ?? '',
    storeName: getString(raw, 'storeName')?.trim() ?? '',
  }
}

function normalizeWpfTargetDeviceOption(value: unknown): WpfTargetDeviceOption | null {
  const raw = asRecord(value)
  const deviceRegistrationId = getNumber(raw, 'deviceRegistrationId')
  if (!deviceRegistrationId || !Number.isInteger(deviceRegistrationId) || deviceRegistrationId <= 0) {
    return null
  }
  return {
    deviceRegistrationId,
    systemDeviceNumber: getString(raw, 'systemDeviceNumber')?.trim() ?? '',
    storeCode: getString(raw, 'storeCode')?.trim() ?? '',
    storeName: getString(raw, 'storeName')?.trim() ?? '',
    remarks: getString(raw, 'remarks'),
  }
}

export async function getWpfTargetStores(): Promise<WpfTargetStoreOption[]> {
  const response = await request.get<ApiResponse<unknown> | unknown>(
    `${WPF_APP_RELEASES_API}/target-options/stores`,
  )
  const data = unwrapWpfResponseData(response)
  const raw = asRecord(data)
  const items = Array.isArray(data) ? data : Array.isArray(raw.items) ? raw.items : []
  return items
    .map(normalizeWpfTargetStoreOption)
    .filter((item): item is WpfTargetStoreOption => item !== null)
}

export async function getWpfTargetDevices(params?: {
  page?: number
  pageSize?: number
  keyword?: string
}): Promise<WpfTargetDevicePagedResult> {
  const page = params?.page ?? 1
  const pageSize = params?.pageSize ?? 50
  const response = await request.get<ApiResponse<unknown> | unknown>(
    `${WPF_APP_RELEASES_API}/target-options/devices`,
    {
      params: {
        page,
        pageSize,
        keyword: params?.keyword?.trim() || undefined,
      },
    },
  )
  const raw = asRecord(unwrapWpfResponseData(response))
  const rawItems = Array.isArray(raw.items)
    ? raw.items
    : Array.isArray(raw.data)
      ? raw.data
      : []
  const items = rawItems
    .map(normalizeWpfTargetDeviceOption)
    .filter((item): item is WpfTargetDeviceOption => item !== null)

  return {
    items,
    total: Number(raw.total ?? raw.totalCount ?? items.length),
    page: Number(raw.page ?? page),
    pageSize: Number(raw.pageSize ?? pageSize),
  }
}

export async function updateWpfAppRelease(id: string, input: WpfAppReleaseUpdateRequest) {
  const payload: WpfAppReleaseUpdateRequest = {
    ...input,
    downloadUrl: input.downloadUrl?.trim() || undefined,
    sha256: input.sha256?.trim() || undefined,
    installerArguments: input.installerArguments?.trim() || undefined,
    releaseNotes: input.releaseNotes?.trim() || undefined,
  }
  const response = await request.put<ApiResponse<Record<string, unknown>> | Record<string, unknown>>(
    `${WPF_APP_RELEASES_API}/${id}`,
    payload,
  )
  return normalizeWpfAppRelease(asRecord(unwrapWpfResponseData(response)))
}

// ---- 额外推送规则 ----

/**
 * 规则接口的业务错误。除了错误码，还带上后端给的明细：
 * 需要确认降级时是影响名单，范围冲突时是冲突的分店 / 机器和所在规则。
 */
export class WpfUpdateRuleError extends Error {
  code: string | null
  impact: WpfUpdateRuleImpact | null
  conflicts: WpfUpdateRuleTargetConflict[]

  constructor(input: {
    code: string | null
    message: string
    impact?: WpfUpdateRuleImpact | null
    conflicts?: WpfUpdateRuleTargetConflict[]
  }) {
    super(input.code ? `${input.code}: ${input.message}` : input.message)
    this.name = 'WpfUpdateRuleError'
    this.code = input.code
    this.impact = input.impact ?? null
    this.conflicts = input.conflicts ?? []
  }
}

function normalizeWpfUpdateRuleScope(value: unknown): WpfUpdateRuleScope {
  return typeof value === 'string' && value.trim().toLowerCase() === 'devices' ? 'devices' : 'stores'
}

function normalizeWpfUpdateRuleStats(value: unknown): WpfUpdateRuleStats | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const raw = asRecord(value)
  return {
    total: getNumber(raw, 'total') ?? 0,
    latest: getNumber(raw, 'latest') ?? 0,
    behind: getNumber(raw, 'behind') ?? 0,
    ahead: getNumber(raw, 'ahead') ?? 0,
    unreported: getNumber(raw, 'unreported') ?? 0,
  }
}

export function normalizeWpfUpdateRule(value: unknown): WpfUpdateRule {
  const raw = asRecord(value)
  return {
    id: getString(raw, 'id') ?? '',
    channel: getString(raw, 'channel') ?? 'production',
    name: getString(raw, 'name') ?? '',
    targetVersion: getString(raw, 'targetVersion') ?? '',
    minimumSupportedVersion: getString(raw, 'minimumSupportedVersion'),
    forceUpdate: getBoolean(raw, 'forceUpdate'),
    targetScope: normalizeWpfUpdateRuleScope(raw.targetScope),
    targetStoreGuids: [...new Set(getStringArray(raw, 'targetStoreGuids').map((item) => item.trim()).filter(Boolean))].sort(),
    targetDeviceRegistrationIds: [...new Set(getNumberArray(raw, 'targetDeviceRegistrationIds'))].sort((left, right) => left - right),
    targetStoreSummaries: normalizeWpfTargetStoreSummaries(raw.targetStoreSummaries),
    targetDeviceSummaries: normalizeWpfTargetDeviceSummaries(raw.targetDeviceSummaries),
    updatedAt: getString(raw, 'updatedAt'),
    updatedBy: getString(raw, 'updatedBy'),
    stats: normalizeWpfUpdateRuleStats(raw.stats),
  }
}

function normalizeImpactSource(value: unknown): WpfUpdateRuleImpactSource {
  return value === 'rule' || value === 'default' ? value : 'none'
}

function normalizeImpactChange(value: unknown): WpfUpdateRuleImpactChange {
  return value === 'upgrade' || value === 'downgrade' || value === 'notTargeted' ? value : 'unchanged'
}

function normalizeWpfUpdateRuleImpactItem(value: unknown): WpfUpdateRuleImpactItem | null {
  const raw = asRecord(value)
  const deviceRegistrationId = getNumber(raw, 'deviceRegistrationId')
  if (!deviceRegistrationId || deviceRegistrationId <= 0) {
    return null
  }
  return {
    deviceRegistrationId,
    systemDeviceNumber: getString(raw, 'systemDeviceNumber')?.trim() ?? '',
    storeCode: getString(raw, 'storeCode')?.trim() ?? '',
    storeName: getString(raw, 'storeName')?.trim() ?? '',
    currentVersion: getString(raw, 'currentVersion'),
    beforeSource: normalizeImpactSource(raw.beforeSource),
    beforeRuleName: getString(raw, 'beforeRuleName'),
    beforeTargetVersion: getString(raw, 'beforeTargetVersion'),
    afterSource: normalizeImpactSource(raw.afterSource),
    afterRuleName: getString(raw, 'afterRuleName'),
    afterTargetVersion: getString(raw, 'afterTargetVersion'),
    change: normalizeImpactChange(raw.change),
  }
}

export function normalizeWpfUpdateRuleImpact(value: unknown): WpfUpdateRuleImpact {
  const raw = asRecord(value)
  return {
    upgradeCount: getNumber(raw, 'upgradeCount') ?? 0,
    downgradeCount: getNumber(raw, 'downgradeCount') ?? 0,
    unchangedCount: getNumber(raw, 'unchangedCount') ?? 0,
    notTargetedCount: getNumber(raw, 'notTargetedCount') ?? 0,
    unreportedCount: getNumber(raw, 'unreportedCount') ?? 0,
    items: (Array.isArray(raw.items) ? raw.items : [])
      .map(normalizeWpfUpdateRuleImpactItem)
      .filter((item): item is WpfUpdateRuleImpactItem => item !== null),
  }
}

function normalizeWpfUpdateRuleConflicts(value: unknown): WpfUpdateRuleTargetConflict[] {
  if (!Array.isArray(value)) {
    return []
  }
  return value.map((item) => {
    const raw = asRecord(item)
    return {
      storeGuid: getString(raw, 'storeGuid'),
      deviceRegistrationId: getNumber(raw, 'deviceRegistrationId'),
      ruleId: getString(raw, 'ruleId') ?? '',
      ruleName: getString(raw, 'ruleName'),
    }
  })
}

/** 规则接口同样可能返回 HTTP 200 + success=false；失败时保留错误码和明细。 */
function unwrapWpfRuleResponseData<T>(payload: ApiResponse<T> | T) {
  const raw = asRecord(payload)
  const success = getNullableBoolean(raw, 'success') ?? getNullableBoolean(raw, 'isSuccess')
  if (success === false) {
    const code = getString(raw, 'code') ?? getString(raw, 'errorCode')
    throw new WpfUpdateRuleError({
      code,
      message: getString(raw, 'message') ?? 'WPF update rule request failed',
      impact: code === 'WPF_RULE_DOWNGRADE_CONFIRMATION_REQUIRED' && raw.details
        ? normalizeWpfUpdateRuleImpact(raw.details)
        : null,
      conflicts: code === 'WPF_RULE_TARGET_CONFLICT' ? normalizeWpfUpdateRuleConflicts(raw.details) : [],
    })
  }
  return unwrapApiData(payload)
}

function normalizeRuleChannel(channel: string) {
  return channel.trim().toLowerCase() || 'production'
}

function buildWpfUpdateRulePayload(input: WpfUpdateRuleRequest): WpfUpdateRuleRequest {
  const targetScope = normalizeWpfUpdateRuleScope(input.targetScope)
  return {
    name: input.name.trim(),
    targetVersion: normalizeWpfVersion(input.targetVersion),
    minimumSupportedVersion: normalizeWpfVersion(input.minimumSupportedVersion),
    forceUpdate: input.forceUpdate,
    targetScope,
    // 只提交当前范围对应的那一类目标，切换范围后残留的另一类选择不会带上去。
    targetStoreGuids: targetScope === 'stores'
      ? [...new Set(input.targetStoreGuids.map((item) => item.trim()).filter(Boolean))].sort()
      : [],
    targetDeviceRegistrationIds: targetScope === 'devices'
      ? [...new Set(input.targetDeviceRegistrationIds.filter((item) => Number.isInteger(item) && item > 0))]
        .sort((left, right) => left - right)
      : [],
    downgradeConfirmed: Boolean(input.downgradeConfirmed),
  }
}

export async function getWpfUpdateRules(channel: string): Promise<WpfUpdateRuleList> {
  const response = await request.get<ApiResponse<unknown> | unknown>(
    `${WPF_APP_RELEASES_API}/rules`,
    { params: { channel: normalizeRuleChannel(channel) } },
  )
  const raw = asRecord(unwrapWpfRuleResponseData(response))
  return {
    rules: (Array.isArray(raw.rules) ? raw.rules : []).map(normalizeWpfUpdateRule),
    defaultPolicyStats: normalizeWpfUpdateRuleStats(raw.defaultPolicyStats),
    notTargetedCount: getNumber(raw, 'notTargetedCount') ?? 0,
  }
}

/** ruleId 为空是新增，否则是修改。 */
export async function saveWpfUpdateRule(
  channel: string,
  ruleId: string | null,
  input: WpfUpdateRuleRequest,
): Promise<WpfUpdateRule> {
  const base = `${WPF_APP_RELEASES_API}/rules/${encodeURIComponent(normalizeRuleChannel(channel))}`
  const payload = buildWpfUpdateRulePayload(input)
  const response = ruleId
    ? await request.put<ApiResponse<unknown> | unknown>(`${base}/${encodeURIComponent(ruleId)}`, payload)
    : await request.post<ApiResponse<unknown> | unknown>(base, payload)
  return normalizeWpfUpdateRule(unwrapWpfRuleResponseData(response))
}

export async function deleteWpfUpdateRule(
  channel: string,
  ruleId: string,
  downgradeConfirmed: boolean,
): Promise<void> {
  const response = await request.delete<ApiResponse<unknown> | unknown>(
    `${WPF_APP_RELEASES_API}/rules/${encodeURIComponent(normalizeRuleChannel(channel))}/${encodeURIComponent(ruleId)}`,
    { params: { downgradeConfirmed } },
  )
  unwrapWpfRuleResponseData(response)
}

/** 只读预览：这次保存（或删除）之后哪些机器会升级 / 降级。 */
export async function previewWpfUpdateRuleImpact(
  channel: string,
  input:
    | { action: 'save'; ruleId: string | null; rule: WpfUpdateRuleRequest }
    | { action: 'delete'; ruleId: string },
): Promise<WpfUpdateRuleImpact> {
  const response = await request.post<ApiResponse<unknown> | unknown>(
    `${WPF_APP_RELEASES_API}/rules/${encodeURIComponent(normalizeRuleChannel(channel))}/preview`,
    input.action === 'save'
      ? { action: 'save', ruleId: input.ruleId, rule: buildWpfUpdateRulePayload(input.rule) }
      : { action: 'delete', ruleId: input.ruleId },
  )
  return normalizeWpfUpdateRuleImpact(unwrapWpfRuleResponseData(response))
}
