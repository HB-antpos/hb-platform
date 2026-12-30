// 分店邮箱（网页后台）：只管接入状态和发信记录，看不到任何邮件内容。
export type StoreMailAccountStatus = 'active' | 'disabled' | 'auth_failed'

export interface StoreMailAccountDto {
  id: string
  storeCode: string
  address: string
  status: StoreMailAccountStatus
  lastFailureReason?: string | null
  lastSuccessAtUtc?: string | null
  lastFailureAtUtc?: string | null
  updatedAtUtc: string
  updatedBy: string
}

export interface StoreMailAccountSaveRequest {
  storeCode: string
  address: string
  password: string
}

export type MailSendJobStatus = 'sending' | 'sent' | 'failed' | 'bounced'

export interface MailSendJobDto {
  id: string
  accountId: string
  address: string
  senderName: string
  toAddresses: string
  subject: string
  attachmentCount: number
  status: MailSendJobStatus
  failureReason?: string | null
  createdAtUtc: string
  finishedAtUtc?: string | null
}
