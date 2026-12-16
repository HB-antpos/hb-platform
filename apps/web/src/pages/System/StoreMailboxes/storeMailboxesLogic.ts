import type { MailSendJobStatus, StoreMailAccountDto, StoreMailAccountStatus } from '../../../types/mail'

const EMAIL_REGEXP = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/

/** 接入表单校验：返回错误文案的 i18n key，通过返回 null。 */
export function validateStoreMailboxForm(values: {
  storeCode?: string
  address?: string
  password?: string
}): 'storeRequired' | 'addressInvalid' | 'passwordRequired' | null {
  if (!values.storeCode?.trim()) return 'storeRequired'
  if (!EMAIL_REGEXP.test(values.address?.trim() ?? '')) return 'addressInvalid'
  if (!values.password) return 'passwordRequired'
  return null
}

export const ACCOUNT_STATUS_COLOR: Record<StoreMailAccountStatus, string> = {
  active: 'green',
  disabled: 'default',
  auth_failed: 'red',
}

export const SEND_JOB_STATUS_COLOR: Record<MailSendJobStatus, string> = {
  sending: 'blue',
  sent: 'green',
  failed: 'red',
  bounced: 'orange',
}

/** 把没接入邮箱的分店也列出来（状态 = 未接入），方便一眼看出哪几家店还没配。 */
export function buildMailboxRows(
  stores: { value: string; label: string }[],
  accounts: StoreMailAccountDto[],
): { storeCode: string; storeName: string; account: StoreMailAccountDto | null }[] {
  const byStore = new Map(accounts.map((account) => [account.storeCode.toLowerCase(), account]))
  return stores.map((store) => ({
    storeCode: store.value,
    storeName: store.label,
    account: byStore.get(store.value.toLowerCase()) ?? null,
  }))
}
