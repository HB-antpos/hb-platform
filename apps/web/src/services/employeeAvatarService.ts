import type { ApiResponse } from '../types/api'
import request, { unwrapApiData } from '../utils/request'

const BASE_PATH = '/api/employee-avatars'

/** 退回原因，取值与后端 EmployeeAvatarRejectReasons 一致。 */
export const AVATAR_REJECT_REASONS = ['NotSelf', 'FaceCovered', 'NotHalfBody', 'DarkOrBlurry', 'PhotoOfPhoto', 'Other'] as const
export type AvatarRejectReason = (typeof AVATAR_REJECT_REASONS)[number]

export interface AvatarReviewSummary {
  enabled: boolean
  pendingCount: number
  missingCount: number
}

export interface AvatarPerson {
  userGuid: string
  displayName: string
  fullName?: string | null
  username: string
  storeNames: string[]
}

export interface AvatarReviewItem extends AvatarPerson {
  id: string
  status: string
  submittedAtUtc: string
  autoChecked: boolean
  checkIssues: string[]
  thumbUrl?: string | null
  photoUrl?: string | null
  /** 这个人现在用的头像，第一次提交时为空。 */
  currentPhotoUrl?: string | null
}

export interface AvatarMissingItem extends AvatarPerson {
  dueAtUtc?: string | null
  lastRejected: boolean
}

/** 后端给的是 UTC，但不一定带 Z；不补上会被浏览器当成本地时间，差十来个小时。 */
export function parseUtc(value: string): Date {
  return new Date(/(Z|[+-]\d{2}:\d{2})$/i.test(value) ? value : `${value}Z`)
}

/** 审核通过的小头像，键是小写的用户编号；没有照片的人不在结果里。 */
export async function getAvatarThumbnails(userGuids: string[]): Promise<Record<string, string>> {
  const response = await request.post<ApiResponse<{ items: { userGuid: string; url: string }[] }>>(`${BASE_PATH}/thumbnails`, { userGuids })
  return Object.fromEntries(unwrapApiData(response).items.map((item) => [item.userGuid.toLowerCase(), item.url]))
}

export async function getAvatarReviewSummary() {
  return unwrapApiData(await request.get<ApiResponse<AvatarReviewSummary>>(`${BASE_PATH}/reviews/summary`))
}

export async function getPendingAvatars() {
  return unwrapApiData(await request.get<ApiResponse<AvatarReviewItem[]>>(`${BASE_PATH}/reviews/pending`))
}

export async function getMissingAvatars() {
  return unwrapApiData(await request.get<ApiResponse<AvatarMissingItem[]>>(`${BASE_PATH}/reviews/missing`))
}

export async function approveAvatar(id: string) {
  return unwrapApiData(await request.post<ApiResponse<boolean>>(`${BASE_PATH}/reviews/${encodeURIComponent(id)}/approve`))
}

export async function rejectAvatar(id: string, reason: AvatarRejectReason, note?: string) {
  return unwrapApiData(await request.post<ApiResponse<boolean>>(`${BASE_PATH}/reviews/${encodeURIComponent(id)}/reject`, { reason, note }))
}
