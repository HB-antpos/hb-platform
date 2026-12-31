import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// 分店商品价格页的「多码 / 套装」入口和共用维护弹窗，新增文案放在页面级消息文件里懒注册。
// 拆开后键名写错不会报错、界面会直接显示原始键名，所以这里静态核对：
// 源码里新命名空间的字面量键必须在中英文页面消息里都存在，两份文件键集合一致，且确实注册了。

type Json = { [key: string]: Json | string }

function readJson(path: string): Json {
  return JSON.parse(readFileSync(resolve(path), 'utf8')) as Json
}

function getLeaf(resource: Json, path: string): string | undefined {
  let node: Json | string | undefined = resource
  for (const segment of path.split('.')) {
    if (typeof node !== 'object' || node === null) return undefined
    node = node[segment]
  }
  return typeof node === 'string' ? node : undefined
}

function flattenKeys(resource: Json, prefix = ''): string[] {
  return Object.entries(resource).flatMap(([key, value]) =>
    typeof value === 'string' ? [`${prefix}${key}`] : flattenKeys(value, `${prefix}${key}.`),
  )
}

const modalDirectory = 'src/pages/PosAdmin/LocalSupplierInvoices/InvoiceEdit'
const pageDirectory = 'src/pages/PosAdmin/StoreProductPrice'
const modalSource = readFileSync(resolve(`${modalDirectory}/ProductSetCodeMaintenanceModal.tsx`), 'utf8')
const pageSource = readFileSync(resolve(`${pageDirectory}/index.tsx`), 'utf8')

const globalMessages = { zh: readJson('src/i18n/locales/zh.json'), en: readJson('src/i18n/locales/en.json') }
const bundles = [
  {
    name: '多码 / 套装弹窗',
    prefix: 'posAdmin.setCodeMaintenance.',
    source: modalSource,
    zh: readJson(`${modalDirectory}/setCodeMaintenanceMessages.zh.json`),
    en: readJson(`${modalDirectory}/setCodeMaintenanceMessages.en.json`),
    importName: 'setCodeMaintenanceMessages',
  },
  {
    name: '分店商品价格页',
    prefix: 'posAdmin.productPrice.setCodes.',
    source: pageSource,
    zh: readJson(`${pageDirectory}/setCodeMessages.zh.json`),
    en: readJson(`${pageDirectory}/setCodeMessages.en.json`),
    importName: 'setCodeMessages',
  },
]

const literalKeys = (source: string) =>
  Array.from(source.matchAll(/\bt\(\s*'([^']+)'/g), (match) => match[1])

for (const bundle of bundles) {
  // 1) 中英文键集合一致
  const zhKeys = flattenKeys(bundle.zh).sort()
  const enKeys = flattenKeys(bundle.en).sort()
  assert.deepEqual(zhKeys, enKeys, `${bundle.name}中英文页面消息键集合不一致`)

  // 2) 注册了这两份文件
  assert.ok(bundle.source.includes('registerPageMessages('), `${bundle.name}没有调用 registerPageMessages`)
  assert.ok(bundle.source.includes(`from './${bundle.importName}.zh.json'`), `${bundle.name}没有导入中文页面消息`)
  assert.ok(bundle.source.includes(`from './${bundle.importName}.en.json'`), `${bundle.name}没有导入英文页面消息`)

  // 3) 源码里新命名空间的键都有中英文
  const usedKeys = literalKeys(bundle.source).filter((key) => key.startsWith(bundle.prefix))
  assert.ok(usedKeys.length > 0, `${bundle.name}应使用 ${bundle.prefix} 命名空间的文案`)
  for (const key of usedKeys) {
    assert.ok(getLeaf(bundle.zh, key), `${bundle.name}缺少中文文案：${key}`)
    assert.ok(getLeaf(bundle.en, key), `${bundle.name}缺少英文文案：${key}`)
  }

  // 4) 页面消息不能覆盖全局已有的键（registerPageMessages 不覆盖已有键，写了也不会生效）
  for (const key of zhKeys) {
    assert.equal(getLeaf(globalMessages.zh, key), undefined, `${bundle.name}的页面消息与全局文案重名：${key}`)
  }
}

// 5) 价格页与弹窗复用的全局键必须中英文都在（套装标签修正、商品类型筛选、操作列等）
const reusedGlobalKeys = [
  'posAdmin.products.setProduct',
  'posAdmin.productPrice.multiCodeProductType',
  'posAdmin.productPrice.productType',
  'posAdmin.productPrice.normalProduct',
  'column.action',
  'common.cancel',
]
for (const key of reusedGlobalKeys) {
  assert.ok(getLeaf(globalMessages.zh, key), `全局中文缺少：${key}`)
  assert.ok(getLeaf(globalMessages.en, key), `全局英文缺少：${key}`)
}

// 6) ProductType 1 是套装：价格页不得再把它显示成「称重」
assert.ok(
  pageSource.includes("1: { labelKey: 'posAdmin.products.setProduct'"),
  '分店商品价格页的商品类型 1 应显示为套装',
)
assert.equal(pageSource.includes('posAdmin.productPrice.weighProduct'), false, '商品类型映射不应再引用「称重」')

// 7) 价格页复用进货单的维护弹窗，并按权限只读、按子项条码定位
assert.ok(
  pageSource.includes("import ProductSetCodeMaintenanceModal from '../LocalSupplierInvoices/InvoiceEdit/ProductSetCodeMaintenanceModal'"),
  '价格页应复用进货单的多码 / 套装维护弹窗',
)
assert.ok(pageSource.includes('readOnly={!canEditSetCodes}'), '非超级管理员打开弹窗必须只读')
assert.ok(pageSource.includes('const canEditSetCodes = access.isAdmin'), '只有超级管理员能保存多码 / 套装快照')
assert.ok(pageSource.includes('focusBarcode={setCodeTarget?.focusBarcode}'), '子项条码命中时应把命中条码传给弹窗定位')
