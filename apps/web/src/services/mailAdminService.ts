import type { ApiResponse } from '../types/api'
import type { MailSendJobDto, StoreMailAccountDto, StoreMailAccountSaveRequest } from '../types/mail'
import request, { unwrapApiData } from '../utils/request'

const API_BASE = '/api/react/v1/mail/admin'

export async function listStoreMailAccounts() {
  const response = await request.get<ApiResponse<StoreMailAccountDto[]>>(`${API_BASE}/store-accounts`)
  return unwrapApiData(response)
}

/** 接入或更换分店邮箱：后端会先试登录，密码不对不保存；密码只进不出。 */
export async function saveStoreMailAccount(payload: StoreMailAccountSaveRequest) {
  const response = await request.put<ApiResponse<StoreMailAccountDto>>(`${API_BASE}/store-accounts`, payload)
  return unwrapApiData(response)
}

export async function setStoreMailAccountDisabled(id: string, disabled: boolean) {
  const response = await request.post<ApiResponse<StoreMailAccountDto>>(
    `${API_BASE}/store-accounts/${encodeURIComponent(id)}/${disabled ? 'disable' : 'enable'}`,
  )
  return unwrapApiData(response)
}

export async function listMailSendJobs(params: { accountId?: string; page: number; pageSize: number }) {
  const query = new URLSearchParams({ page: String(params.page), pageSize: String(params.pageSize) })
  if (params.accountId) query.set('accountId', params.accountId)
  const response = await request.get<ApiResponse<MailSendJobDto[]>>(`${API_BASE}/send-jobs?${query.toString()}`)
  return unwrapApiData(response)
}
