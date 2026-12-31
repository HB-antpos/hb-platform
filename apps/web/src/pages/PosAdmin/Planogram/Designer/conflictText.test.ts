import type { TFunction } from 'i18next'
import { PLANOGRAM_CONFLICT_CODES } from '../../../../types/planogram'
import { validateLayout, type LayoutContext, type LayoutShelf, type LayoutSpec } from '../engine/geometry'
import { createPdfTranslator, type MessageTree } from '../export/sheetLogic'
import enMessages from '../planogramMessages.en.json'
import zhMessages from '../planogramMessages.zh.json'
import { conflictCodeKnown, conflictText, type ConflictTextEnv } from './conflictText'
import { createDesignerItem } from './designerLogic'

// 冲突代码 → 界面文案：每个代码中英文都有话说、占位符都填得上；层板的四种冲突各自的说法；引擎给的数字能原样写进文案。
// 取词用真实的中英文消息文件（缺键时返回键名本身、缺参数时占位符原样留着，所以两种遗漏都测得出来）。

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function assertEqual<T>(actual: T, expected: T, message: string) {
  if (actual !== expected) throw new Error(`${message}. Expected: ${String(expected)}, received: ${String(actual)}`)
}

const translate = createPdfTranslator(zhMessages as unknown as MessageTree, enMessages as unknown as MessageTree)
const tFor = (lang: 'zh' | 'en') => ((key: string, params?: Record<string, string | number>) => translate(lang, key, params)) as unknown as TFunction
const zh = tFor('zh')
const en = tFor('en')
const env: ConflictTextEnv = { bayCount: 2, gapXMm: 10, gapYMm: 12.5, holeCols: 33, holeRows: 41 }

// ---------- 每个冲突代码中英文都有文案，占位符都有值 ----------
for (const code of PLANOGRAM_CONFLICT_CODES) {
  assert(conflictCodeKnown(code), `${code} 登记了文案键`)
  for (const [lang, t] of [['zh', zh], ['en', en]] as const) {
    const text = conflictText(t, { code }, env)
    assert(!text.startsWith('planogram.'), `${lang} ${code} 有文案`)
    assert(!text.includes('{{'), `${lang} ${code} 的占位符都有值：${text}`)
  }
  assert(!/[㐀-鿿]/.test(conflictText(en, { code }, env)), `英文 ${code} 文案里不能有中文`)
}
assertEqual(conflictCodeKnown('SOMETHING_NEW'), false, '不认识的代码')
assertEqual(conflictText(zh, { code: 'SOMETHING_NEW' }, env), '未知冲突', '不认识的代码给通用说法，不把代码原样甩给用户')

// ---------- 层板的四种冲突 ----------
assertEqual(conflictText(zh, { code: 'DECK_MISSING' }, env), '这一行没有层板（层板被删掉或移走了）', '所在行没有层板')
assertEqual(conflictText(zh, { code: 'DECK_OVERFLOW' }, env), '这一层排不下，超出了板面右边（右边要留 10 mm）', '排不下：带上左右间距')
assertEqual(conflictText(zh, { code: 'DECK_BLOCKED' }, env), '挂着的商品压到了层板，或离层板不到 12.5 mm', '挂着的商品压到层板：带上上下间距')
// 净高不够：服务端返回的冲突没有 detail，用不带具体数字的说法；本地复算知道两个数字就直接写出来
assertEqual(conflictText(zh, { code: 'DECK_HEADROOM' }, env), '商品太高，顶到上一层层板或板顶（上方要留 12.5 mm）', '没有 detail')
assertEqual(conflictText(zh, { code: 'DECK_HEADROOM', detail: { height: 600, room: 490 } }, env), '商品高 600 mm，这一层最多能放 490 mm 高', '有 detail')
assertEqual(conflictText(en, { code: 'DECK_HEADROOM', detail: { height: 600, room: 490 } }, env), 'Product is 600 mm tall; this shelf board fits up to 490 mm', '英文')
assertEqual(conflictText(zh, { code: 'DECK_HEADROOM', detail: { height: 185.456, room: 0 } }, env), '商品高 185.46 mm，这一层最多能放 0 mm 高', '数字最多两位小数；一点都放不下时是 0')
assertEqual(conflictText(zh, { code: 'DECK_HEADROOM', detail: { height: 600 } }, env), '商品太高，顶到上一层层板或板顶（上方要留 12.5 mm）', 'detail 不完整：退回通用说法')

// ---------- 原有冲突的说法不变 ----------
assertEqual(conflictText(zh, { code: 'HOLE_OUT_OF_RANGE' }, env), '孔位超出孔阵（33 列 × 41 行）', '孔阵尺寸')
assertEqual(conflictText(zh, { code: 'BAY_OUT_OF_RANGE' }, env), '节号超出方案的 1～2 节', '节数')
assertEqual(conflictText(zh, { code: 'OVERLAP' }, env), '与另一件商品间距不足（要求左右 10 mm、上下 12.5 mm）', '间距')
assertEqual(conflictText(zh, { code: 'OVERLOAD' }, env), '超过挂钩承重', '承重：没有 detail')
assertEqual(conflictText(zh, { code: 'OVERLOAD', detail: { qty: 9, totalKg: 3.456, limitKg: 3 } }, env), '每钩 9 件共 3.46 kg，超过挂钩承重 3 kg', '承重：有 detail')

// ---------- 引擎算出来的冲突直接拿来显示 ----------
// 板面高 1050；第 1 节第 20 行层板上表面 500；商品高 600、上下间距 10 → 这一层最多放 490
const shelf: LayoutShelf = {
  bayWidthMm: 900, totalHeightMm: 1200, uprightWidthMm: 30, baseTopHeightMm: 150,
  holePitchXMm: 25, holePitchYMm: 25, firstHoleLeftMm: 25, firstHoleTopMm: 25, holeCols: 33, holeRows: 41,
}
const tall: LayoutSpec = { widthMm: 100, heightMm: 600, depthMm: 100, hangHoleOffsetMm: 0, unitWeightG: null, hookQtyOverrides: {}, retailPrice: 1 }
const ctx: LayoutContext = { shelf, hooks: {}, specs: { TALL: tall }, bayCount: 1, gaps: { gapXMm: 10, gapYMm: 10 }, decks: [{ bayIndex: 1, holeRow: 20, thicknessMm: 30 }] }
const onDeck = (guid: string, row: number) => createDesignerItem({ guid, productCode: 'TALL', hookModelGuid: '', itemType: 2, bayIndex: 1, holeCol: 1, holeRow: row })
const localEnv: ConflictTextEnv = { bayCount: 1, gapXMm: 10, gapYMm: 10, holeCols: 33, holeRows: 41 }
const texts = (rows: number[]) => validateLayout(ctx, rows.map((row, index) => onDeck(`i${index}`, row))).conflicts.map((entry) => `${entry.itemGuid}:${conflictText(zh, entry, localEnv)}`).join(' | ')
assertEqual(texts([20]), 'i0:商品高 600 mm，这一层最多能放 490 mm 高', '层板上放不下：引擎给的两个数字原样写进文案')
assertEqual(texts([30]), 'i0:这一行没有层板（层板被删掉或移走了）', '所在行没有层板')

// ---------- 平放的商品：说的是平放之后占的高，不是包装高 ----------
assertEqual(conflictText(zh, { code: 'DECK_HEADROOM', detail: { height: 40, room: 35, flat: 1 } }, env), '平放后高 40 mm，这一层最多能放 35 mm 高', '平放')
assertEqual(conflictText(en, { code: 'DECK_HEADROOM', detail: { height: 40, room: 35, flat: 1 } }, env), 'Laid flat it is 40 mm high; this shelf board fits up to 35 mm', '平放 · 英文')
assertEqual(conflictText(zh, { code: 'DECK_HEADROOM', detail: { height: 40, flat: 1 } }, env), '商品太高，顶到上一层层板或板顶（上方要留 12.5 mm）', '平放但 detail 不完整：退回通用说法')
// 第 17 行再加一块层板（425～455）：第 20 行这一层净高 = 500 − 455 − 10 = 35。商品厚 100，平放 1 件就是 100
const lowCtx: LayoutContext = { ...ctx, decks: [{ bayIndex: 1, holeRow: 17, thicknessMm: 30 }, { bayIndex: 1, holeRow: 20, thicknessMm: 30 }] }
const flatOn20 = createDesignerItem({ guid: 'f', productCode: 'TALL', hookModelGuid: '', itemType: 3, bayIndex: 1, holeCol: 1, holeRow: 20 })
assertEqual(
  validateLayout(lowCtx, [flatOn20]).conflicts.map((entry) => conflictText(zh, entry, localEnv)).join(' | '),
  '平放后高 100 mm，这一层最多能放 35 mm 高',
  '引擎给的平放冲突直接出平放的文案',
)

console.log('conflictText.test: ok')
