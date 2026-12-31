import type { DeviceAgentLostNotice, DeviceAgentLostNoticeText, DeviceAgentLostReasonCode } from '../../../types/deviceAgent'

// 平板丢失时屏幕上的字：电话与留言的校验、策略里的默认文字、标记丢失时按理由预填。
// 单独成文件：策略表单（logic.ts）和丢失模式（lostLogic.ts）都要用，放在任何一边都会循环引用。

/** 锁屏留言最多几个字；电话原文最多几个字符；全屏页大标题最多几个字符（再长就要缩到看不清）。 */
export const DEVICE_AGENT_LOST_MESSAGE_MAX_LENGTH = 120
export const DEVICE_AGENT_LOST_PHONE_MAX_LENGTH = 30
export const DEVICE_AGENT_LOST_TITLE_EN_MAX_LENGTH = 40
export const DEVICE_AGENT_LOST_TITLE_ZH_MAX_LENGTH = 20

// ---------- 电话与留言 ----------

// 澳洲号码：先去掉空格、连字符、括号，再按三种形状认（与主后台、员工 App 同一规则，约定第 3 节）。
const PHONE_PATTERNS = [/^(\+61|0)[2-478]\d{8}$/, /^1[38]00\d{6}$/, /^13\d{4}$/]

export function isValidDeviceAgentLostPhone(phone: string) {
  const compact = phone.replace(/[ ()-]/g, '')
  return PHONE_PATTERNS.some((pattern) => pattern.test(compact))
}

export type DeviceAgentLostPhoneIssue = 'required' | 'tooLong' | 'invalid'
export type DeviceAgentLostMessageIssue = 'required' | 'tooLong'

export function checkDeviceAgentLostPhone(phone: string): DeviceAgentLostPhoneIssue | null {
  const trimmed = phone.trim()
  if (!trimmed) {
    return 'required'
  }
  if (trimmed.length > DEVICE_AGENT_LOST_PHONE_MAX_LENGTH) {
    return 'tooLong'
  }
  return isValidDeviceAgentLostPhone(trimmed) ? null : 'invalid'
}

export function checkDeviceAgentLostMessage(message: string): DeviceAgentLostMessageIssue | null {
  const trimmed = message.trim()
  if (!trimmed) {
    return 'required'
  }
  return trimmed.length > DEVICE_AGENT_LOST_MESSAGE_MAX_LENGTH ? 'tooLong' : null
}

// ---------- 策略里的丢失提示 ----------

/** 两套文字：报失（被盗、找不到、其它）和员工未归还。 */
export const DEVICE_AGENT_LOST_NOTICE_KINDS = ['lost', 'notReturned'] as const
export type DeviceAgentLostNoticeKind = (typeof DEVICE_AGENT_LOST_NOTICE_KINDS)[number]

export const DEVICE_AGENT_LOST_NOTICE_TEXT_LIMITS: Record<keyof DeviceAgentLostNoticeText, number> = {
  titleEn: DEVICE_AGENT_LOST_TITLE_EN_MAX_LENGTH,
  titleZh: DEVICE_AGENT_LOST_TITLE_ZH_MAX_LENGTH,
  message: DEVICE_AGENT_LOST_MESSAGE_MAX_LENGTH,
}

export interface DeviceAgentLostNoticeIssue {
  code: 'lostNoticePhoneInvalid' | 'lostNoticeTextTooLong'
  field: ['contactPhone'] | [DeviceAgentLostNoticeKind, keyof DeviceAgentLostNoticeText]
  value?: number
}

/** 保存前校验（与主后台同一口径）。默认电话可以留空；文字留空的在规整时已补成默认。 */
export function validateDeviceAgentLostNotice(notice: DeviceAgentLostNotice): DeviceAgentLostNoticeIssue[] {
  const issues: DeviceAgentLostNoticeIssue[] = []
  if (notice.contactPhone && checkDeviceAgentLostPhone(notice.contactPhone)) {
    issues.push({ code: 'lostNoticePhoneInvalid', field: ['contactPhone'] })
  }
  for (const kind of DEVICE_AGENT_LOST_NOTICE_KINDS) {
    for (const key of ['titleEn', 'titleZh', 'message'] as const) {
      const max = DEVICE_AGENT_LOST_NOTICE_TEXT_LIMITS[key]
      if (notice[kind][key].length > max) {
        issues.push({ code: 'lostNoticeTextTooLong', field: [kind, key], value: max })
      }
    }
  }
  return issues
}

/** 这个理由用哪一套文字；还没选理由时先按报失。 */
export function getDeviceAgentLostNoticeText(
  notice: DeviceAgentLostNotice,
  reasonCode: DeviceAgentLostReasonCode | null,
): DeviceAgentLostNoticeText {
  return reasonCode === 'NOT_RETURNED' ? notice.notReturned : notice.lost
}

/**
 * 按策略和理由预填电话、留言。人改过的不动：电话只在空着时填；留言只在空着、或还是某一套预填的原文时换，
 * 这样先选「被盗」再改成「员工未归还」，留言会跟着换，自己写的留言不会丢。
 */
export function prefillDeviceAgentLostMessage<T extends { contactPhone: string; message: string }>(
  values: T,
  notice: DeviceAgentLostNotice,
  reasonCode: DeviceAgentLostReasonCode | null,
): T {
  const message = values.message.trim()
  const untouched = !message || DEVICE_AGENT_LOST_NOTICE_KINDS.some((kind) => notice[kind].message === message)
  return {
    ...values,
    contactPhone: values.contactPhone.trim() ? values.contactPhone : notice.contactPhone,
    message: untouched ? getDeviceAgentLostNoticeText(notice, reasonCode).message : values.message,
  }
}

/** 预览里的留言分行，与平板一致：自己换了行就照写的；英文后面接着中文的，在第一个汉字前换行。 */
export function splitDeviceAgentLostMessage(message: string) {
  const text = message.trim()
  if (text.includes('\n')) {
    return text
  }
  const matched = /^(.*?[^\s「『《（“‘【])\s*([「『《（“‘【]*\p{Script=Han}.*)$/u.exec(text)
  return matched && !/^\p{Script=Han}/u.test(text) ? `${matched[1]}\n${matched[2]}` : text
}
