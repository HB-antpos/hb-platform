import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// 分店库存的文案在两份页面级消息文件里：messages（整页）和 stockMessages（库存数字和来源标，订货前台、销量分析也用）。
// 键名写错不会报错，界面会直接显示原始键名，所以这里静态核对：中英文键一致、源码用到的键都存在、
// 没有没人用的键、源码里没有硬编码中文、两份文件不重复、全局语言包只有菜单键。

type Json = { [key: string]: Json | string }

const directory = 'src/pages/PosAdmin/StoreInventory'
const NAMESPACE = 'storeInventory'
const LANGUAGES = ['zh', 'en'] as const

function readJson(path: string): Json {
  return JSON.parse(readFileSync(resolve(path), 'utf8')) as Json
}

function flatten(resource: Json, prefix = ''): [string, string][] {
  return Object.entries(resource).flatMap(([key, value]): [string, string][] =>
    (typeof value === 'string' ? [[`${prefix}${key}`, value]] : flatten(value, `${prefix}${key}.`)))
}

/** 去掉注释，避免注释里的中文、示例键被当成代码。 */
function stripComments(source: string) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1')
}

function readSource(path: string) {
  return stripComments(readFileSync(resolve(path), 'utf8'))
}

const sourceNames = readdirSync(resolve(directory)).filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)).sort()
if (!['index.tsx', 'StockMarks.tsx', 'text.ts', 'logic.ts'].every((name) => sourceNames.includes(name))) {
  throw new Error(`没有扫描到页面源码：${sourceNames.join(',')}`)
}
const sources = [
  ...sourceNames.map((name) => ({ name, text: readSource(`${directory}/${name}`) })),
  // 库存那几句也用在这两个页面上。
  { name: 'ProductCardStock.tsx', text: readSource('src/pages/ShopHome/components/ProductCardStock.tsx') },
  { name: 'SalesAnalysis', text: readSource('src/pages/PosAdmin/LocalSupplierInvoiceSalesAnalysis/index.tsx') },
]

// 1) 中英文键一致、都在同一个命名空间下、两份文件不重复，占位符也一致
const bundles = ['messages', 'stockMessages'].map((file) => ({
  file,
  zh: new Map(flatten(readJson(`${directory}/${file}.zh.json`))),
  en: new Map(flatten(readJson(`${directory}/${file}.en.json`))),
}))
const placeholders = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]).sort().join(',')
const allKeys = new Set<string>()
/** 英文分单复数的键：要写全 xxx_one 和 xxx_other，中文只写 xxx。 */
const pluralKeys = new Set<string>()
for (const { file, zh, en } of bundles) {
  const baseOf = (key: string) => key.replace(/_(one|other)$/, '')
  for (const key of new Set([...zh.keys(), ...[...en.keys()].map(baseOf)])) {
    const isPlural = en.has(`${key}_one`) || en.has(`${key}_other`)
    const englishKeys = isPlural ? [`${key}_one`, `${key}_other`] : [key]
    if (!zh.has(key) || !englishKeys.every((englishKey) => en.has(englishKey)) || (isPlural && en.has(key))) {
      throw new Error(`${file} 中英文键不一致: ${key}`)
    }
    if (!key.startsWith(`${NAMESPACE}.`)) throw new Error(`${file} 的键必须在 ${NAMESPACE} 下: ${key}`)
    if (allKeys.has(key)) throw new Error(`两份文件里重复的键: ${key}`)
    for (const englishKey of englishKeys) {
      const text = en.get(englishKey)!
      if (placeholders(zh.get(key)!) !== placeholders(text)) throw new Error(`中英文占位符不一致: ${englishKey}`)
      if (/[一-鿿]/.test(text)) throw new Error(`英文文案里有中文: ${englishKey}`)
      if (/[，。；：（）「」]/.test(text)) throw new Error(`英文文案里有中文标点: ${englishKey}`)
    }
    if (isPlural) pluralKeys.add(key)
    allKeys.add(key)
  }
}
if (pluralKeys.size < 10) throw new Error(`只找到 ${pluralKeys.size} 个分单复数的键，检查后缀写法`)

// 2) 源码用到的键都存在：tr('xxx')，和按错误码查的 'errors.xxx'
const usedKeys = new Set<string>()
for (const { text } of sources) {
  for (const match of text.matchAll(/\btr\(\s*['"`]([A-Za-z0-9_.]+)['"`]/g)) usedKeys.add(`${NAMESPACE}.${match[1]}`)
  for (const match of text.matchAll(/['"`](errors\.[A-Za-z]+)['"`]/g)) usedKeys.add(`${NAMESPACE}.${match[1]}`)
}
if (usedKeys.size < 150) throw new Error(`只扫描到 ${usedKeys.size} 个文案键，检查正则或源码路径是否失效`)
for (const key of usedKeys) {
  if (!allKeys.has(key)) throw new Error(`源码用了不存在的文案键: ${key}`)
}

// 分单复数的句子，调用时必须带 count，不然英文会直接显示键名
for (const { name, text } of sources) {
  for (const match of text.matchAll(/\btr\(\s*'([A-Za-z0-9_.]+)'\s*(?:,\s*\{([^}]*)\})?/g)) {
    if (pluralKeys.has(`${NAMESPACE}.${match[1]}`) && !/\bcount\b/.test(match[2] ?? '')) {
      throw new Error(`${name} 调用 ${match[1]} 没有带 count`)
    }
  }
}

// 3) 没有没人用的键
for (const key of allKeys) {
  if (!usedKeys.has(key)) throw new Error(`没有源码用到这个文案键，请删掉: ${key}`)
}

// 4) 订货前台、销量分析只带那一小份，不能把整页文案也带上
const sourceOf = (name: string) => sources.find((source) => source.name === name)!.text
for (const name of ['ProductCardStock.tsx', 'SalesAnalysis', 'StockMarks.tsx', 'useStoreStocks.ts', 'labels.ts', 'logic.ts', 'stockText.ts']) {
  if (/from '(?:\.|\.\.)(?:\/[\w.]+)*\/(?:text|parts)'/.test(sourceOf(name))) throw new Error(`${name} 不能引用整页文案（text / parts）`)
}
for (const [name, file] of [['text.ts', 'messages'], ['stockText.ts', 'stockMessages']]) {
  const text = sourceOf(name)
  if (!text.includes('registerPageMessages({ zh, en })') || !LANGUAGES.every((language) => text.includes(`from './${file}.${language}.json'`))) {
    throw new Error(`${name} 没有注册 ${file}`)
  }
}

// 5) 全局语言包只有菜单键
const menus = LANGUAGES.map((language) => {
  const messages = readJson(`src/i18n/locales/${language}.json`)
  if (NAMESPACE in messages) throw new Error(`页面文案不能写进全局 ${language} 语言包`)
  return (messages.menu as Json)[NAMESPACE]
})
if (menus.join('|') !== '分店库存|Store stock') throw new Error(`菜单文案不对: ${menus.join('|')}`)

// 6) 源码里没有硬编码中文
for (const { name, text } of sources.filter((source) => source.name !== 'SalesAnalysis')) {
  const literal = text.match(/[一-鿿]+/)
  if (literal) throw new Error(`${name} 里有写死的中文「${literal[0]}」，请放进消息文件`)
}

// 7) 用户定的叫法：预测、实盘、入库累计；英文不叫 branch
const zhStock = bundles[1].zh
for (const [key, text] of [['counted', '实盘'], ['accumulated', '入库累计'], ['predicted', '预测'], ['none', '无库存数据']]) {
  if (zhStock.get(`${NAMESPACE}.source.${key}`) !== text) throw new Error(`来源 ${key} 应写「${text}」`)
}
for (const { file, en } of bundles) {
  for (const [key, text] of en) {
    if (/\bbranch/i.test(text)) throw new Error(`${file} 英文里分店叫 store，不叫 branch: ${key}`)
  }
}

console.log('storeInventory messagesContract.test: ok')
