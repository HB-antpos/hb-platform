import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// 盘点、自用和损耗、预测校验三个子目录的约定：和顶层的 messagesContract、sourceContract 是同样的规矩，读源码静态核对。

const root = 'src/pages/PosAdmin/StoreInventory'
const TABS = [
  { folder: 'stocktake', namespace: 'storeStocktake', tables: ['stocktake-areas', 'stocktake-counts', 'stocktake-lines'] },
  { folder: 'adjustments', namespace: 'storeStockAdjust', tables: ['adjustment-stores', 'adjustments'] },
  { folder: 'forecastCheck', namespace: 'storeForecastCheck', tables: ['forecast-items', 'forecast-suppliers'] },
]

type Json = { [key: string]: Json | string }
const read = (path: string) => readFileSync(resolve(path), 'utf8')
const flatten = (resource: Json, prefix = ''): [string, string][] => Object.entries(resource).flatMap(([key, value]): [string, string][] =>
  (typeof value === 'string' ? [[`${prefix}${key}`, value]] : flatten(value, `${prefix}${key}.`)))
const readMessages = (path: string) => new Map(flatten(JSON.parse(read(path)) as Json))
/** 去掉注释，避免注释里的中文、示例键被当成代码。 */
const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1')
const placeholders = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]).sort().join(',')

/** 键 → 英文分不分单复数。分的写成 xxx_one、xxx_other 两句，中文只有 xxx。 */
function checkMessages(path: string, namespace: string): Map<string, boolean> {
  const zh = readMessages(`${path}.zh.json`)
  const en = readMessages(`${path}.en.json`)
  const keys = new Map<string, boolean>()
  for (const key of new Set([...zh.keys(), ...[...en.keys()].map((name) => name.replace(/_(one|other)$/, ''))])) {
    const isPlural = en.has(`${key}_one`) || en.has(`${key}_other`)
    assert.ok(key.startsWith(`${namespace}.`), `${path} 的键必须在 ${namespace} 下：${key}`)
    assert.ok(zh.has(key) && !(isPlural && en.has(key)), `${path} 中英文键不一致：${key}`)
    for (const name of isPlural ? [`${key}_one`, `${key}_other`] : [key]) {
      const text = en.get(name) ?? assert.fail(`${path} 缺少英文：${name}`)
      assert.equal(placeholders(text), placeholders(zh.get(key)!), `中英文占位符不一致：${name}`)
      assert.ok(!/[一-鿿，。；：（）「」]/.test(text), `英文里有中文：${name}`)
      assert.ok(!/\bbranch/i.test(text), `英文里分店叫 store：${name}`)
    }
    keys.set(key.slice(namespace.length + 1), isPlural)
  }
  return keys
}

const sharedKeys = new Map([...checkMessages(`${root}/messages`, 'storeInventory'), ...checkMessages(`${root}/stockMessages`, 'storeInventory')])

for (const { folder, namespace, tables } of TABS) {
  const directory = `${root}/${folder}`
  const sources = readdirSync(resolve(directory))
    .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
    .map((name) => ({ name: `${folder}/${name}`, text: stripComments(read(`${directory}/${name}`)) }))
  assert.ok(['text.ts', 'filters.ts', 'logic.ts', 'export.ts'].every((name) => sources.some((source) => source.name === `${folder}/${name}`)), `没有扫描到 ${folder} 的源码`)

  // ---- 文案：t 是这个页签自己的，tr 是整页共用的；键都在、没有多余的、分单复数的都带了 count ----
  const ownKeys = checkMessages(`${directory}/messages`, namespace)
  const used = new Set<string>()
  for (const { name, text } of sources) {
    for (const [call, translate, key, params] of text.matchAll(/\b(tr?)\(\s*'([\w.]+)'\s*(?:,\s*\{([^}]*)\})?/g)) {
      const keys = translate === 't' ? ownKeys : sharedKeys
      assert.ok(keys.has(key), `${name} 用了不存在的文案键：${call}`)
      assert.ok(!keys.get(key) || /\bcount\b/.test(params ?? ''), `${name} 没有带 count，英文会直接显示键名：${call}`)
      if (translate === 't') used.add(key)
    }
    assert.ok(name.endsWith('/text.ts') || !/\btr?\(\s*(?!')\S/.test(text), `${name} 的文案键要写成字符串，拼出来的查不到对不对`)
    assert.ok(!/[一-鿿]/.test(text), `${name} 里有写死的中文，请放进消息文件`)
  }
  assert.ok(used.size >= 30, `${folder} 只扫描到 ${used.size} 个文案键，检查正则是否失效`)
  assert.deepEqual([...ownKeys.keys()].filter((key) => !used.has(key)), [], `${folder} 有没人用的文案键，请删掉`)
  const text = sources.find(({ name }) => name === `${folder}/text.ts`)!.text
  assert.ok(text.includes('registerPageMessages({ zh, en })') && ['zh', 'en'].every((language) => text.includes(`from './messages.${language}.json'`)), `${folder}/text.ts 没有注册文案`)

  for (const { name, text: source } of sources) {
    // ---- 接口只在服务层调；能不能操作以接口返回为准；不自动整页刷新 ----
    assert.ok(!source.includes('/api/') && !/utils\/request'/.test(source), `${name} 必须经服务层调用接口`)
    assert.ok(!/hasRole\(|isAdmin|isStoreManager|isWarehouseManager|roleNames/.test(source), `${name} 不能按角色推断能不能操作`)
    // 全局契约（noAutomaticReload）会扫 pages 下所有文件里的这个字面量，所以拆开写。
    assert.ok(!source.includes(['window', 'location', 'reload'].join('.')), `${name} 不能自动整页刷新`)
    // 纯逻辑和导出不带整页文案：别的页面只用库存数字时会引到它们。
    if (/\/(?:filters|logic|export)\.ts$/.test(name)) assert.ok(!/from '[./\w]*\/(?:text|parts)'/.test(source), `${name} 不能引用整页文案（text / parts）`)
  }

  // ---- 抽屉和弹窗挂在页面外面，页面藏起来时不会跟着藏：要看 active；只转手 open 的由外层负责 ----
  const owners = { 'stocktake/AreaDialog.tsx': 'AreaPanel', 'stocktake/UnclaimedDrawer.tsx': 'StocktakeTab', 'adjustments/AdjustmentDrawer.tsx': 'AdjustmentsTab' }
  for (const { name, text: source } of sources) {
    for (const [, open] of source.matchAll(/\bopen=\{([^}]*)\}/g)) {
      if (!(name in owners)) {
        assert.match(open, /&& active$/, `${name} 的抽屉要跟着页面收起来`)
        continue
      }
      assert.equal(open, 'open')
      const component = name.replace(/^.*\/|\.tsx$/g, '')
      const owner = sources.find((candidate) => candidate.name === `${folder}/${owners[name as keyof typeof owners]}.tsx`)!.text
      assert.match(owner.slice(owner.indexOf(`<${component}`)), /^<\w+[^>]*?\bopen=\{[^}]* && active\}/, `${component} 外面没有看 active`)
    }
  }

  // ---- 表格只用 MeasuredTable，每张有自己的 metricId，宽表在容器里横向滚 ----
  const found = sources.flatMap(({ text: source }) => [...source.matchAll(/<MeasuredTable[\s\S]*?\n\s*\/>/g)].map(([element]) => element))
  assert.deepEqual(found.map((element) => element.match(/metricId="([^"]+)"/)?.[1]).sort(), tables.map((name) => `pos-admin.store-inventory.${name}-table`))
  for (const element of found) assert.match(element, /scroll=\{\{ x: /, `宽表要能横向滚：${element.slice(0, 80)}`)
  for (const { name, text: source } of sources) assert.ok(!/import\s*\{[^}]*\bTable\b[^}]*\}\s*from\s*'antd'/.test(source), `${name} 不能直接用 antd 的 Table`)
}

console.log('storeInventory tabsContract.test: ok')
