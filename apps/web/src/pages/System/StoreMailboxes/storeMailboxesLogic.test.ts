import type { StoreMailAccountDto } from '../../../types/mail'

import { findStoresSharingAddress } from './storeMailboxesLogic'
import storeMailboxesMessagesEn from './storeMailboxesMessages.en.json'
import storeMailboxesMessagesZh from './storeMailboxesMessages.zh.json'

function assertJson(actual: unknown, expected: unknown, message: string) {
  const left = JSON.stringify(actual)
  const right = JSON.stringify(expected)
  if (left !== right) {
    throw new Error(`${message}: expected ${right}, got ${left}`)
  }
}

const account = (storeCode: string, address: string): StoreMailAccountDto => ({
  id: `id-${storeCode}`,
  storeCode,
  address,
  status: 'active',
  updatedAtUtc: '2026-12-17T00:00:00Z',
  updatedBy: 'admin',
})

const stores = [
  { value: '1013', label: 'Orion' },
  { value: '1028', label: 'Kotara' },
  { value: '1042', label: 'TestStore' },
]
const accounts = [
  account('1013', 'orion@hotbargain.com.au'),
  account('1028', 'kotara@hotbargain.com.au'),
  // 已停用的分店不在分店列表里，只显示编号。
  account('1001', 'orion@hotbargain.com.au'),
]

assertJson(
  findStoresSharingAddress(stores, accounts, ' Orion@HotBargain.com.au ', '1042'),
  ['Orion (1013)', '1001'],
  '地址不分大小写、去掉首尾空格后匹配；不在分店列表里的只显示编号',
)
assertJson(findStoresSharingAddress(stores, accounts, 'orion@hotbargain.com.au', '1013'), ['1001'], '正在编辑的这家店自己不算')
assertJson(findStoresSharingAddress(stores, accounts, 'kotara@hotbargain.com.au', '1028'), [], '只有自己这家接了就不提醒')
assertJson(findStoresSharingAddress(stores, accounts, 'new@hotbargain.com.au', '1042'), [], '没人接过的地址不提醒')
assertJson(findStoresSharingAddress(stores, accounts, undefined, '1042'), [], '还没填地址不提醒')
assertJson(findStoresSharingAddress(stores, accounts, '   ', '1042'), [], '只填了空格不提醒')

// 中英文案的键必须一一对应，新加的共用提醒两边都要有。
const keys = (value: unknown, prefix = ''): string[] =>
  value && typeof value === 'object'
    ? Object.entries(value).flatMap(([key, child]) => keys(child, `${prefix}${key}.`))
    : [prefix]
assertJson(keys(storeMailboxesMessagesEn).sort(), keys(storeMailboxesMessagesZh).sort(), '中英文案键一致')
for (const key of ['listSeparator', 'sharedWarning', 'sharedTag', 'sharedTooltip'] as const) {
  if (!storeMailboxesMessagesZh.storeMailboxes[key] || !storeMailboxesMessagesEn.storeMailboxes[key]) {
    throw new Error(`缺少文案 storeMailboxes.${key}`)
  }
}

console.log('storeMailboxesLogic tests passed')
