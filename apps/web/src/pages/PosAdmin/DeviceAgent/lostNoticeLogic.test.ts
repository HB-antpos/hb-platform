import {
  createDefaultDeviceAgentLostNotice,
  normalizeDeviceAgentLostNotice,
} from '../../../services/deviceAgentService'
import type { DeviceAgentPolicyDocument } from '../../../types/deviceAgent'
import { buildDeviceAgentPolicyDocument, validateDeviceAgentPolicyDocument } from './logic'
import {
  DEVICE_AGENT_LOST_MESSAGE_MAX_LENGTH,
  checkDeviceAgentLostMessage,
  checkDeviceAgentLostPhone,
  isValidDeviceAgentLostPhone,
  prefillDeviceAgentLostMessage,
  splitDeviceAgentLostMessage,
  validateDeviceAgentLostNotice,
} from './lostNoticeLogic'

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message)
  }
}

function assertEqual<T>(actual: T, expected: T, message: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
  }
}

const notice = createDefaultDeviceAgentLostNotice()

// ---------- 电话与留言 ----------
for (const phone of ['02 9000 0000', '+61 2 9000 0000', '0412-345-678', '(02) 9000 0000', '1300 123 456', '1800123456', '13 12 34', '+61412345678']) {
  assert(isValidDeviceAgentLostPhone(phone), `${phone} 是合法的澳洲号码`)
}
for (const phone of ['12345', '0512345678', '+86 13800138000', '02 9000 000', '02 9000 00000', '1400123456', 'call me', '+61 02 9000 0000']) {
  assert(!isValidDeviceAgentLostPhone(phone), `${phone} 不是合法的澳洲号码`)
}
assertEqual(checkDeviceAgentLostPhone('   '), 'required', '电话必填')
assertEqual(checkDeviceAgentLostPhone(`02 9000 0000${' '.repeat(20)}`), null, '首尾空格不算长度')
assertEqual(checkDeviceAgentLostPhone(`02${' '.repeat(30)}90000000`), 'tooLong', '原文最多 30 个字符')
assertEqual(checkDeviceAgentLostPhone('123'), 'invalid', '格式不对')
assertEqual(checkDeviceAgentLostMessage(' '), 'required', '留言必填')
assertEqual(checkDeviceAgentLostMessage('字'.repeat(DEVICE_AGENT_LOST_MESSAGE_MAX_LENGTH)), null, '正好 120 字可以')
assertEqual(checkDeviceAgentLostMessage('字'.repeat(DEVICE_AGENT_LOST_MESSAGE_MAX_LENGTH + 1)), 'tooLong', '超过 120 字')
assertEqual(
  notice.lost.message,
  'This tablet has been reported lost. Please call the number below. 此平板已报失，请拨打下方电话。',
  '留言模板与约定第 4 节逐字一致（员工 App 用同一句）',
)
assertEqual(checkDeviceAgentLostMessage(notice.lost.message), null, '模板本身不超长')
assertEqual(checkDeviceAgentLostMessage(notice.notReturned.message), null, '员工未归还的默认留言也不超长')

// ---------- 读取与规整 ----------
assertEqual(normalizeDeviceAgentLostNotice(undefined), notice, '没有这一节：全用默认文字，没有默认电话')
assertEqual(normalizeDeviceAgentLostNotice({ contactPhone: 1300, lost: null, notReturned: [] }), notice, '类型不对按没有')
assertEqual(
  normalizeDeviceAgentLostNotice({ contactPhone: ' 1300 123 456 ', lost: { titleEn: ' Hot\n Bargain ', titleZh: ' ', message: ' hi ' } }),
  { contactPhone: '1300 123 456', lost: { titleEn: 'Hot Bargain', titleZh: '丢失的平板', message: 'hi' }, notReturned: notice.notReturned },
  '去空格、标题并成一行、留空的补默认',
)

// ---------- 保存前校验 ----------
assertEqual(validateDeviceAgentLostNotice(notice), [], '默认值能保存，电话可以留空')
assertEqual(
  validateDeviceAgentLostNotice({
    contactPhone: '12345',
    lost: { ...notice.lost, titleEn: 'a'.repeat(41) },
    notReturned: { ...notice.notReturned, titleZh: '平'.repeat(21), message: 'a'.repeat(121) },
  }).map((issue) => `${issue.code}@${issue.field.join('.')}:${issue.value ?? ''}`),
  [
    'lostNoticePhoneInvalid@contactPhone:',
    'lostNoticeTextTooLong@lost.titleEn:40',
    'lostNoticeTextTooLong@notReturned.titleZh:20',
    'lostNoticeTextTooLong@notReturned.message:120',
  ],
  '电话格式和三种文字的上限',
)
{
  const document = buildDeviceAgentPolicyDocument({
    findDevice: { enabled: false, allStores: false, storeCodes: [], lostNotice: { ...notice, contactPhone: 'x' } },
  } as unknown as DeviceAgentPolicyDocument)
  assertEqual(
    validateDeviceAgentPolicyDocument(document).map((issue) => issue.field.join('.')),
    ['findDevice.lostNotice.contactPhone'],
    '策略校验把问题挂到对应输入框；查找设备关着也查',
  )
}

// ---------- 标记丢失时预填 ----------
{
  const custom = { ...notice, contactPhone: '1300 123 456' }
  const empty = { contactPhone: '', message: '', note: '保留' }
  const opened = prefillDeviceAgentLostMessage(empty, custom, null)
  assertEqual(opened, { contactPhone: '1300 123 456', message: notice.lost.message, note: '保留' }, '打开时填默认电话和报失留言')
  const switched = prefillDeviceAgentLostMessage(opened, custom, 'NOT_RETURNED')
  assertEqual(switched.message, notice.notReturned.message, '没改过的留言跟着理由换')
  assertEqual(prefillDeviceAgentLostMessage(switched, custom, 'STOLEN').message, notice.lost.message, '换回来也跟着换')
  const edited = { ...switched, contactPhone: '0412 345 678', message: '自己写的留言' }
  assertEqual(prefillDeviceAgentLostMessage(edited, custom, 'STOLEN'), edited, '人改过的电话和留言不动')
}

// ---------- 预览分行（与平板一致） ----------
assertEqual(splitDeviceAgentLostMessage(notice.lost.message), 'This tablet has been reported lost. Please call the number below.\n此平板已报失，请拨打下方电话。', '在第一个汉字前换行')
assertEqual(splitDeviceAgentLostMessage('Please call us. 「请联系我们」'), 'Please call us.\n「请联系我们」', '引号跟着中文走')
assertEqual(splitDeviceAgentLostMessage('请联系 Hot Bargain 门店'), '请联系 Hot Bargain 门店', '中文开头的不动')
assertEqual(splitDeviceAgentLostMessage('a 甲\nb 乙'), 'a 甲\nb 乙', '自己换了行就照写的')
assertEqual(splitDeviceAgentLostMessage('Please call us'), 'Please call us', '只有英文')

console.log('lostNoticeLogic.test: ok')
