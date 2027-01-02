import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// 供应商订货推荐的文案在页面自己的消息文件里（messages.zh / messages.en），随页面懒加载。
// 键名写错不会报错，界面会直接显示原始键名，所以这里静态核对：中英文键一致、源码用到的键都存在、
// 没有没人用的键、源码里没有硬编码中文、全局语言包只有菜单键、不和分店库存的命名空间混用。

type Json = { [key: string]: Json | string }

const directory = 'src/pages/PosAdmin/StoreReorder'
const NAMESPACE = 'storeReorder'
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

const sourceNames = readdirSync(resolve(directory)).filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)).sort()
if (!['index.tsx', 'SupplierPanel.tsx', 'OpportunityBlock.tsx', 'text.ts', 'logic.ts', 'export.ts'].every((name) => sourceNames.includes(name))) {
  throw new Error(`没有扫描到页面源码：${sourceNames.join(',')}`)
}
const sources = sourceNames.map((name) => ({ name, text: stripComments(readFileSync(resolve(`${directory}/${name}`), 'utf8')) }))

// 1) 中英文键一致、都在同一个命名空间下，占位符也一致
const zh = new Map(flatten(readJson(`${directory}/messages.zh.json`)))
const en = new Map(flatten(readJson(`${directory}/messages.en.json`)))
const placeholders = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]).sort().join(',')
const allKeys = new Set<string>()
/** 英文分单复数的键：要写全 xxx_one 和 xxx_other，中文只写 xxx。 */
const pluralKeys = new Set<string>()
const baseOf = (key: string) => key.replace(/_(one|other)$/, '')
for (const key of new Set([...zh.keys(), ...[...en.keys()].map(baseOf)])) {
  const isPlural = en.has(`${key}_one`) || en.has(`${key}_other`)
  const englishKeys = isPlural ? [`${key}_one`, `${key}_other`] : [key]
  if (!zh.has(key) || !englishKeys.every((englishKey) => en.has(englishKey)) || (isPlural && en.has(key))) {
    throw new Error(`中英文键不一致: ${key}`)
  }
  if (!key.startsWith(`${NAMESPACE}.`)) throw new Error(`键必须在 ${NAMESPACE} 下: ${key}`)
  for (const englishKey of englishKeys) {
    const text = en.get(englishKey)!
    if (placeholders(zh.get(key)!) !== placeholders(text)) throw new Error(`中英文占位符不一致: ${englishKey}`)
    if (/[一-鿿]/.test(text)) throw new Error(`英文文案里有中文: ${englishKey}`)
    if (/[，。；：（）「」]/.test(text)) throw new Error(`英文文案里有中文标点: ${englishKey}`)
  }
  if (isPlural) pluralKeys.add(key)
  allKeys.add(key)
}
if (pluralKeys.size < 20) throw new Error(`只找到 ${pluralKeys.size} 个分单复数的键，检查后缀写法`)

// 1.1) 文案里的换行只出现在表头（网页上分两行，导出 Excel 时直接去掉）：该留的空格写在换行前面，
//      英文换行前必须有空格（不然去掉换行两个词就粘在一起），换行后面不留空格，也不连着两个空格。
const multiline = [...zh, ...en].filter(([, text]) => text.includes('\n'))
if (multiline.length < 16) throw new Error(`只找到 ${multiline.length} 条带换行的表头文案`)
for (const [key, text] of multiline) {
  if (!/\.columns\.\w+$/.test(key)) throw new Error(`只有表头文案可以带换行: ${key}`)
  if (/\n[ \n]|  |^\n|\n$/.test(text)) throw new Error(`换行后面不留空格、不连着空行: ${key}`)
}
for (const [key, text] of en) {
  if (/[^ ]\n/.test(text)) throw new Error(`英文换行前要留一个空格: ${key}`)
}

// 2) 源码用到的键都存在：tr('xxx')，和按错误码查的 'errors.xxx'
const usedKeys = new Set<string>()
for (const { text } of sources) {
  for (const match of text.matchAll(/\btr\(\s*['"`]([A-Za-z0-9_.]+)['"`]/g)) usedKeys.add(`${NAMESPACE}.${match[1]}`)
  for (const match of text.matchAll(/['"`](errors\.[A-Za-z]+)['"`]/g)) usedKeys.add(`${NAMESPACE}.${match[1]}`)
}
if (usedKeys.size < 250) throw new Error(`只扫描到 ${usedKeys.size} 个文案键，检查正则或源码路径是否失效`)
for (const key of usedKeys) {
  if (!allKeys.has(key)) throw new Error(`源码用了不存在的文案键: ${key}`)
}

// 键不能拼出来：拼出来的键这里扫不到，写错了也发现不了
for (const { name, text } of sources) {
  const dynamic = text.match(/\btr\(\s*(?:`[^`]*\$\{|[A-Za-z_$][\w$.]*\s*[,)+])/)
  if (dynamic) throw new Error(`${name} 里的文案键是拼出来的：${dynamic[0]}`)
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

// 4) 文案随页面注册；库存数字和来源那几句用分店库存的那一小份（stockText），不带它的整页文案
const sourceOf = (name: string) => sources.find((source) => source.name === name)!.text
const textSource = sourceOf('text.ts')
if (!textSource.includes('registerPageMessages({ zh, en })') || !LANGUAGES.every((language) => textSource.includes(`from './messages.${language}.json'`))) {
  throw new Error('text.ts 没有注册 messages')
}
for (const { name, text } of sources) {
  if (/from '\.\.\/StoreInventory\/(?:text|parts)'/.test(text)) throw new Error(`${name} 不能引用分店库存的整页文案（text / parts）`)
}

// 5) 全局语言包只有菜单键
const menus = LANGUAGES.map((language) => {
  const messages = readJson(`src/i18n/locales/${language}.json`)
  if (NAMESPACE in messages) throw new Error(`页面文案不能写进全局 ${language} 语言包`)
  return (messages.menu as Json)[NAMESPACE]
})
if (menus.join('|') !== '供应商订货推荐|Reorder suggestions') throw new Error(`菜单文案不对: ${menus.join('|')}`)

// 6) 源码里没有硬编码中文
for (const { name, text } of sources) {
  const literal = text.match(/[一-鿿]+/)
  if (literal) throw new Error(`${name} 里有写死的中文「${literal[0]}」，请放进消息文件`)
}

// 7) 定好的叫法：四种状态、最小订货量、别店好卖；英文里分店叫 store、货号叫 Item no.、进货价叫 Cost
const expected: [string, string, string][] = [
  ['title', '供应商订货推荐', 'Reorder suggestions'],
  ['status.due', '该订了', 'Order now'],
  ['status.wait', '可以等', 'Can wait'],
  ['status.ordered', '已订够了', 'On order'],
  ['status.noStock', '库存没数', 'No stock data'],
  ['items.columns.inner', '最小订货量', 'Min order qty'],
  ['inner.title', '最小订货量', 'Min order qty'],
  ['opportunities.title', '别的店好卖、本店没有', 'Selling well in other stores, not stocked here'],
  ['export.columns.itemNumber', '货号', 'Item no.'],
  ['export.columns.cost', '进货价', 'Cost'],
  ['store', '分店', 'Store'],
]
// 表头里给网页分行用的换行不算在用词里。
const oneLine = (text: string | undefined) => text?.replace(/\n/g, '')
for (const [key, chinese, english] of expected) {
  if (oneLine(zh.get(`${NAMESPACE}.${key}`)) !== chinese || oneLine(en.get(`${NAMESPACE}.${key}`)) !== english) {
    throw new Error(`${key} 应写「${chinese}」/「${english}」`)
  }
}
for (const [key, text] of en) {
  if (/\bbranch/i.test(text)) throw new Error(`英文里分店叫 store，不叫 branch: ${key}`)
  // 澳式拼写
  if (/\b(?:color|favorite|center|canceled|organiz|recogniz|customiz|prioritiz)/i.test(text)) throw new Error(`英文用澳式拼写: ${key}`)
}

console.log('storeReorder messagesContract.test: ok')
