import { renderToStaticMarkup } from 'react-dom/server'
import type { PlanogramItemDto } from '../../../../types/planogram'
import type { ItemPicture } from '../displayImage/displayImage'
import { holeCenter } from '../engine/holeGrid'
import enMessages from '../planogramMessages.en.json'
import zhMessages from '../planogramMessages.zh.json'
import { closeupExtents, CloseupSvg, OverviewSvg, printViews } from './CloseupBoard'
import { drawingZoom } from './exportPlanogramPdf'
import PlanogramPrintPages from './PlanogramPrintPages'
import PosterImages, { POSTER_CLASS } from './PosterImages'
import { fixtureDetail, fixtureItems, FIXTURE_PRODUCTS } from './sheetFixtures'
import { buildPdfModel, createPdfTranslator, DEFAULT_PDF_OPTIONS, planPdfPages, sourceFromDetail, type MessageTree, type PdfModel, type PdfOptions } from './sheetLogic'

// PDF 页面 DOM 渲染契约：用设计稿样例数据静态渲染（服务端渲染），核对页数、版面图 SVG（气泡 / 价格 / 孔位号 / 实拍图 / 冲突标红）、
// 执行清单（分组 / 列 / 双语 / 英文名回退星号）、页脚页码。出图 / 打印由真实浏览器验证（目测与真实 PDF 栅格对照）。
// 前面大半用「整架一页、不带照片」的版式作回归基线；默认版式（放大图、整架图、带照片的清单）在最后。

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}
function count(haystack: string, needle: string) {
  return haystack.split(needle).length - 1
}

const translate = createPdfTranslator(zhMessages as unknown as MessageTree, enMessages as unknown as MessageTree)
const model = buildPdfModel(sourceFromDetail(fixtureDetail()))
const options = (patch: Partial<PdfOptions> = {}): PdfOptions => ({ ...DEFAULT_PDF_OPTIONS, boardStyle: 'whole', images: false, ...patch })
const noImages = new Map<string, ItemPicture>()

interface RenderOverrides {
  model?: PdfModel
  images?: ReadonlyMap<string, ItemPicture>
  thumbs?: ReadonlyMap<string, ItemPicture>
  pageFilter?: (page: { pageNo: number }) => boolean
  zoom?: number
}

function render(patch: Partial<PdfOptions> = {}, overrides: RenderOverrides = {}) {
  const used = options(patch)
  const useModel = overrides.model ?? model
  const plan = planPdfPages(useModel, used, closeupExtents(useModel))
  return {
    plan,
    html: renderToStaticMarkup(
      <PlanogramPrintPages model={useModel} plan={plan} options={used} images={overrides.images ?? noImages} thumbs={overrides.thumbs} translate={translate} pageFilter={overrides.pageFilter} zoom={overrides.zoom} />,
    ),
  }
}
const pagesOf = (html: string) => html.split('<section ').slice(1)

// ---------- 页数与结构（A3 横向 · 中文） ----------
const { plan, html } = render()
const pages = pagesOf(html)
assert(pages.length === 3 && plan.pageCount === 3, 'A3 横向：版面图 1 页 + 清单 2 页 = 3 页')
assert(count(html, 'class="planogram-pdf-page"') === 3, '每页一个 .planogram-pdf-page（printUtils 按它逐页截图）')
assert(pages[0].includes('data-page-kind="board"') && pages[1].includes('data-page-kind="checklist"') && pages[2].includes('data-page-kind="checklist"'), '先版面图后清单')
assert(pages[0].includes('width:1218px;height:861px'), 'A3 横向页面逻辑尺寸 1218 × 861（与纸张同比例）')
assert(html.includes('第 1 页 / 共 3 页') && html.includes('第 3 页 / 共 3 页'), '页脚页码')

// ---------- 版面图页 ----------
const board = pages[0]
assert(board.includes('商品陈列图 · 文具挂板 A1'), '标题')
assert(board.includes('货架 单面洞洞板 900×1200 · 白 · 2 节') && board.includes('版本 v3 · 已发布 2026-11-04') && board.includes('制图 admin'), '页眉第二行：货架 / 版本 / 制图')
assert(board.includes('HB Admin Platform'), '右上角平台名')
assert(board.includes('比例约 1 : 5.6') && board.includes('孔距 25 × 25 · 34 列 × 41 行 / 节') && board.includes('行号自板顶 1 起'), '右上角比例 / 孔距 / 编号说明')
assert(board.includes('节 1 · 900 mm') && board.includes('节 2 · 900 mm') && board.includes('底板 · 深 300 mm'), '节标题与底板文字')
assert(board.includes('class="planogram-pdf-board-svg"') && board.includes('font-family='), 'SVG 自带字体（截图时页面 CSS 不会跟进去）')
assert(board.includes('图例') && board.includes('上货要点') && board.includes('板面利用 39%'), '图例 / 合计 / 上货要点')
assert(board.includes('校验：无越界 · 无重叠 · 间距 ≥ 0 / 0 mm（发布版 v3 已通过）'), '校验行（已发布版本）')
assert(!board.includes('role="button"') && !board.includes('data-item-guid') && !board.includes('aria-label'), '打印版面图没有交互属性')
assert(!board.includes('#1677ff" stroke-width') && !board.includes('planogram-designer-item'), '没有选中手柄 / 设计器类名')
// 序号气泡：1..52 各一个，与清单行号一一对应
assert(count(board, 'r="6.5" fill="#1f1f1f"') === 52, '52 个序号气泡')
for (const n of [1, 26, 52]) assert(board.includes(`>${n}</text>`), `气泡序号 ${n}`)
assert(board.includes('$4.00') && board.includes('$3.50'), '价签价格')
assert(board.includes('fill="#1677ff"'), '孔位列号 / 行号（蓝色）')
assert(board.includes('>1211 ×15<') || board.includes('1211 ×15'), '货号后四位 × 每钩挂数（打印格式）')
assert(board.includes('<pattern'), '孔阵')
assert(count(board, '<svg') === 1, '一页一个 SVG')

// ---------- 选项开关 ----------
const noBubbles = pagesOf(render({ bubbles: false }).html)[0]
assert(count(noBubbles, 'r="6.5" fill="#1f1f1f"') === 0, '关闭序号气泡')
const noPrice = pagesOf(render({ prices: false }).html)[0]
assert(!noPrice.includes('$4.00') && noPrice.includes('stroke="#8c8c8c"'), '关闭价格：价签框还在，价格不印')
const noCoords = pagesOf(render({ coords: false }).html)[0]
assert(!noCoords.includes('fill="#1677ff"'), '关闭孔位列 / 行号')
const boardOnly = render({ checklist: false })
assert(boardOnly.plan.pageCount === 1 && !boardOnly.html.includes('data-page-kind="checklist"'), '只导版面图')
const checklistOnly = render({ board: false })
assert(checklistOnly.plan.pageCount === 2 && !checklistOnly.html.includes('planogram-pdf-board-svg'), '只导清单')
assert(checklistOnly.html.includes('第 1 页 / 共 2 页'), '只导清单页码从 1 开始')

// ---------- 实拍图 ----------
const picture = (data: string): ItemPicture => ({ href: `data:image/png;base64,${data}`, whole: true, crop: null })
const images = new Map([[FIXTURE_PRODUCTS.p3.code, picture('AAAA')], [FIXTURE_PRODUCTS.p9.code, picture('BBBB')]])
const withImages = pagesOf(render({ images: true }, { images }).html)[0]
// 剪刀 p3 在设计稿里出现 4 次（节 1 两次、节 2 两次），尺子 p9 1 次
assert(count(withImages, '<image') === 5, `实拍图只画有图的商品：${count(withImages, '<image')}`)
assert(withImages.includes('href="data:image/png;base64,AAAA"'), '图片以 data URL 嵌入（独立 SVG 图片不能再加载外链）')
assert(count(board, '<image') === 0, '不勾实拍图：图上没有照片')

// ---------- 执行清单（中文） ----------
const list1 = pages[1]
assert(list1.includes('执行清单 · 文具挂板 A1') && list1.includes('按「节 → 行 → 列」顺序'), '清单标题与排序说明')
assert(list1.includes('孔位：列 / 行（双钩取左脚所在孔）') && list1.includes('每钩挂数 = 单钩陈列量'), '右上角说明')
assert(list1.includes('节 1 · 第 3 行挂孔') && list1.includes('节 1 · 第 13 行挂孔'), '分组标题')
for (const header of ['货号', '商品', '挂钩', '每钩', '合计', '零售', '备注']) assert(list1.includes(`>${header}</div>`), `列名 ${header}`)
assert(!list1.includes('>条码</div>') && !list1.includes('>已上货</div>'), '默认不含条码 / 已上货列')
assert(list1.includes('XD0001203') && list1.includes('剪刀 170mm') && list1.includes('双钩带价签 200') && list1.includes('$4.00'), '首行：货号 / 名称 / 挂钩 / 零售')
assert(list1.includes('>2 / 3<'), '孔位列 / 行')
assert(count(list1, '<table') === 2, '两栏：两张表')
assert(list1.includes('12 </b>') || list1.includes('<b>12</b>') || list1.includes('<b>12'), '合计行：商品数')
assert(list1.includes('节 1：31 钩') && list1.includes('节 2：21 钩'), '每节挂钩数')
assert(list1.includes('续第 3 页（#40–#52）'), '续页提示：下一页的页码与序号范围')
assert(!pages[2].includes('续第'), '最后一页没有续页提示')
assert(list1.includes('缺货或尺寸不符时，在「备注」栏记录后回传'), '页脚说明')
assert(count(list1, 'class="pdfp-badge"') + count(pages[2], 'class="pdfp-badge"') === 52, '清单序号徽标一共 52 个（含两页）')

// 条码 / 已上货
const extra = pagesOf(render({ barcode: true, checkColumn: true }).html)
assert(extra[1].includes('>条码</div>') && extra[1].includes('>已上货</div>'), '勾选后多出条码列与已上货列')
assert(extra[1].includes('93D0001203'), '条码内容')
assert(count(extra[1], 'class="pdfp-checkbox"') > 10, '已上货列是空白方框')
assert(count(extra[1], '<table') === 1, '多了列两栏放不下 → 单栏')

// ---------- 英文 / 双语 ----------
const en = pagesOf(render({ lang: 'en' }).html)
assert(en[0].includes('Planogram · 文具挂板 A1') && en[0].includes('Legend') && en[0].includes('Set-up notes'), '英文标题 / 图例 / 要点')
assert(en[0].includes('Bay 1 · 900 mm') && en[0].includes('Base shelf · 300 mm deep'), '英文节标题 / 底板')
assert(en[0].includes('Shelf: G-S-PEG-90x30x120 · 2 bays') && en[0].includes('Hook: HK-D-PT-200'), '英文页眉：型号用编码')
assert(en[0].includes('Page 1 / 3'), '英文页码')
assert(en[0].includes('Scissors') && en[0].includes('Ballpoint'), '版面图上商品用英文名（框里按单词折行）')
assert(!en[0].includes('剪刀') && !en[0].includes('图例'), '英文版面图不夹带中文商品名 / 图例')
assert(en[1].includes('Set-up checklist · 文具挂板 A1') && en[1].includes('Bay 1 · hook row 3') && en[1].includes('>Per hook</div>') && en[1].includes('>Col/Row</div>'), '英文清单：Bay / Col / Row / Hook / Per hook')
assert(en[1].includes('Scissors 170mm') && !en[1].includes('剪刀'), '清单商品名用英文名')
assert(en[1].includes('HK-D-PT-200'), '清单挂钩列用型号编码')

const bi = pagesOf(render({ lang: 'bi' }).html)
const zhList1 = () => pages[1]
assert(bi[0].includes('>商品陈列图 / Planogram · 文具挂板 A1<'), '双语标题：方案名只写一遍')
assert(bi[0].includes('图例') && bi[0].includes('Legend'), '双语图例：中文一行、英文一行')
assert(bi[0].includes('class="is-secondary"') || bi[0].includes('is-secondary'), '英文行是次要样式')
assert(bi[1].includes('>节</div>') && bi[1].includes('>Bay</div>'), '双语列名：中文 + 英文两行')
assert(bi[1].includes('剪刀 170mm') && bi[1].includes('Scissors 170mm'), '双语商品名：中文一行、英文一行')
assert(bi[0].includes('剪刀') && bi[0].includes('Scissors'), '版面图上双语商品名（中文 + 英文）')
assert(bi[1].includes('第 1 页 / 共 3 页 / Page 1 / 3') || bi[0].includes('第 1 页 / 共 3 页 / Page 1 / 3'), '双语页脚页码')

// ---------- 英文 / 双语清单：商品名折行不截断、表头可折行、页脚两行 ----------
assert(en[1].includes('<table class="pdfp-table is-latin-head is-en"'), '英文表格带 is-en：表头允许折行（不同机器字体宽度不同，宁可折行也不截断）')
assert(bi[1].includes('<table class="pdfp-table is-latin-head is-bi"') && !bi[1].includes('is-en'), '双语表头是固定两行（中文 + 英文），不折行；带 is-bi 收紧行距')
assert(en[1].includes('<td class="is-lines"><div>Ballpoint Pen 10pk</div></td>') && en.join('').includes('<td class="is-lines"><div>Correction Tape 2pk</div></td>'), '英文商品名完整显示，不会被截成「Ballpoint Pen 10p」')
assert(en[1].includes('<td class="is-lines"><div>Scissors 170mm</div></td>'), '放得下的名字仍是一行')
assert(en[1].includes('<td class="is-lines is-hook"><div>HK-D-PT-200</div></td>'), '英文版挂钩列只放型号编码')
assert(zhList1().includes('<td class="is-lines"><div>剪刀 170mm</div></td>'), '中文版商品名：放得下就是一行')
assert(bi[1].includes('<td class="is-lines"><div>剪刀 170mm</div><div class="is-secondary">Scissors 170mm</div></td>'), '双语商品名：中文一行、英文一行')
assert(bi[1].includes('<td class="is-lines is-hook"><div>双钩带价签 200</div><div class="is-secondary">HK-D-PT-200</div></td>'), '双语挂钩列：名称 + 型号编码两行')
// 页脚：英文 / 双语两行（高度 38 + is-multiline），中文单行（高度 24，版面与以前一致）
assert(en[0].includes('class="pdfp-foot is-multiline"') && en[0].includes('height:38px'), '英文版页脚允许两行')
assert(bi[0].includes('class="pdfp-foot is-multiline"') && bi[2].includes('class="pdfp-foot is-multiline"'), '双语版每页页脚都允许两行')
assert(pages[0].includes('class="pdfp-foot"') && pages[0].includes('height:24px') && !pages[0].includes('is-multiline'), '中文版页脚仍是单行 24')
assert([...pages, ...en, ...bi].every((page) => count(page, 'class="pdfp-brand"') === 1 && count(page, 'class="pdfp-pageno"') === 1), '每页最下面一行：左边品牌行、右边页码，说明占满上面整行')
assert(pages[0].includes('hotbargain.vip · 商品陈列图 · 文具挂板 A1 · v3') && en[0].includes('hotbargain.vip · Planogram · 文具挂板 A1 · v3'), '品牌行写方案名和版本')
assert(en[0].includes('Validation: no overflow · no overlap · gap ≥ 0 / 0 mm (published v3 passed)'), '英文页脚校验行文案完整')

// ---------- 英文名缺失：回退中文名 + 星号 + 页脚说明 ----------
const fallbackModel = buildPdfModel(sourceFromDetail(fixtureDetail({ withoutEnglish: [FIXTURE_PRODUCTS.p9.code] })))
const fallbackEn = pagesOf(render({ lang: 'en' }, { model: fallbackModel }).html)
assert(fallbackEn[0].includes('尺子 30cm*') || fallbackEn[0].includes('尺子'), '版面图上回退中文名')
assert(fallbackEn[1].includes('尺子 30cm*') || fallbackEn[2].includes('尺子 30cm*'), '清单里英文名缺失：中文名 + 星号')
assert(fallbackEn[0].includes('* No English name') && fallbackEn[1].includes('* No English name'), '页脚说明「* 无英文名」（版面图页与清单页）')
assert(fallbackEn[0].includes('class="pdfp-foot is-multiline"') && fallbackEn[1].includes('class="pdfp-foot is-multiline"'), '页脚说明所在的英文页脚允许两行，说明不会被挤掉')
const fallbackZh = pagesOf(render({ lang: 'zh' }, { model: fallbackModel }).html)
assert(!fallbackZh[0].includes('无英文名') && !fallbackZh.join('').includes('30cm*'), '中文版不加星号 / 说明')
const fallbackBi = pagesOf(render({ lang: 'bi' }, { model: fallbackModel }).html)
assert(fallbackBi[1].includes('尺子 30cm*') || fallbackBi[2].includes('尺子 30cm*'), '双语里英文行回退并加星号')

// ---------- 冲突标红 ----------
const twins = fixtureItems(2).map((item, index) => ({ ...item, guid: `t${index}`, bayIndex: 1, holeCol: 5, holeRow: 5 }))
const conflictModel = buildPdfModel(sourceFromDetail(fixtureDetail({ items: twins, status: 0, version: 2 })))
const conflictPages = pagesOf(render({}, { model: conflictModel }).html)
assert(conflictPages[0].includes('stroke="#ff4d4f"') && conflictPages[0].includes('>!</text>'), '版面图上冲突商品红框 + 红色徽标')
assert(conflictPages[0].includes('校验：有 2 处冲突，已在图上标红（发布前须解决）'), '校验行写明冲突数')
assert(conflictPages[0].includes('红框 = 冲突'), '图例里说明红框')
assert(conflictPages[1].includes('class="is-error"') && conflictPages[1].includes('pdfp-badge is-error'), '清单里冲突行标红')
assert(conflictPages[0].includes('版本 v2 · 草稿（未发布）'), '草稿版页眉')
assert(!pages[0].includes('红框 = 冲突'), '没有冲突时不加红框图例')

// ---------- 纸张 ----------
const a4l = pagesOf(render({ paper: 'a4-landscape' }).html)
assert(a4l.length === 4 && a4l[0].includes('width:861px;height:609px') && a4l[1].includes('data-page-no="2"'), 'A4 横向：版面图每页 1 节（2 页），页面 861 × 609')
assert(a4l[2].includes('width:1218px;height:861px'), 'A4 横向的清单页按 A3 横向版式排（比例相同）')
const a4p = pagesOf(render({ paper: 'a4-portrait' }).html)
assert(a4p[0].includes('width:609px;height:861px') && a4p[0].includes('pdfp-panel-wrap is-bottom') && a4p[0].includes('pdfp-head is-compact'), 'A4 纵向：竖排页面、说明栏在下方、页头紧凑')
assert(a4p[2].includes('width:861px;height:1218px') && count(a4p[2], '<table') === 1, 'A4 纵向清单单栏')

const a4pEn = pagesOf(render({ paper: 'a4-portrait', lang: 'en' }).html)
const a4pBi = pagesOf(render({ paper: 'a4-portrait', lang: 'bi' }).html)
assert(a4pEn[0].includes('height:52px') && a4pBi[0].includes('height:52px'), 'A4 纵向英文 / 双语版面图页：页脚 52（三行）')
assert(a4pBi[0].includes('校验：无越界 · 无重叠 · 间距 ≥ 0 / 0 mm（发布版 v3 已通过） / Validation: no overflow · no overlap · gap ≥ 0 / 0 mm (published v3 passed)'), 'A4 纵向双语校验行中英文都完整保留（不再只留中文）')
assert(a4pEn[2].includes('height:38px'), 'A4 纵向的清单页（861 宽）仍是两行页脚')

// A4 纵向双语清单页：页头折 4 行以上，合计行下移到 152、表格下移到 208（实测页头底边 144），不再压在页头上；英文 / 中文位置不变
const a4pBiChecklist = a4pBi.find((page) => page.includes('data-page-kind="checklist"')) ?? ''
assert(a4pBiChecklist.includes('class="pdfp-summary" style="left:34px;right:34px;top:152px"'), 'A4 纵向双语清单页合计行顶边 152')
assert(a4pBiChecklist.includes('class="pdfp-tables" style="left:34px;right:34px;top:208px;gap:16px"'), 'A4 纵向双语清单页表格顶边 208')
const a4pEnChecklist = a4pEn.find((page) => page.includes('data-page-kind="checklist"')) ?? ''
assert(a4pEnChecklist.includes('class="pdfp-summary" style="left:34px;right:34px;top:106px"') && a4pEnChecklist.includes('top:142px;gap:16px'), 'A4 纵向英文清单页合计行 / 表格位置不变')

// ---------- 预览缩略图只渲染第 1 页 ----------
const first = render({}, { pageFilter: (page) => page.pageNo === 1 })
assert(count(first.html, 'class="planogram-pdf-page"') === 1 && first.plan.pageCount === 3, '缩略图只渲染第 1 页，页码仍写「共 3 页」')

// ---------- 空方案 ----------
const emptyModel = buildPdfModel(sourceFromDetail(fixtureDetail({ items: [] })))
const empty = render({}, { model: emptyModel })
assert(empty.plan.pageCount === 2 && empty.html.includes('这个方案还没有商品'), '空方案：版面图 + 一页空清单')

// ---------- 层板 / 底板上的商品 ----------
// 节 1：第 3 行挂着两把剪刀；第 20 行一块 30 mm 层板，上面摆两本便利贴；底板上一台订书机。节 2：底板上一把尺子。
const deckPlan = [{ bayIndex: 1, holeRow: 20, thicknessMm: 30 }]
const onDeck = (guid: string, bayIndex: number, row: number, order: number, pid: string, perHookQty: number | null): PlanogramItemDto => ({
  guid, bayIndex, face: 0, itemType: 2, productCode: FIXTURE_PRODUCTS[pid].code, hookModelGuid: '', holeCol: order, holeRow: row, perHookQty, sortOrder: 0,
})
const standing = [onDeck('deck-a', 1, 20, 1, 'p5', 3), onDeck('deck-b', 1, 20, 2, 'p5', null), onDeck('base-1', 1, 0, 1, 'p12', 2), onDeck('base-2', 2, 0, 1, 'p9', null)]
const mixedModel = buildPdfModel(sourceFromDetail(fixtureDetail({ items: [...fixtureItems(2), ...standing], decks: deckPlan })))
const deckOnlyModel = buildPdfModel(sourceFromDetail(fixtureDetail({ items: standing, decks: deckPlan })))
const DECK_RECT = 'fill="#e0e0e0" stroke="#595959" stroke-width="0.9"'
const HOOK_CELL = '<td class="is-lines is-hook">'

// 只有挂钩商品的方案：输出里没有任何层板相关的内容（上面的断言已经逐项核对过原有文字）
assert(!html.includes('层板') && !html.includes(DECK_RECT), '只有挂钩商品：没有层板图形 / 图例 / 说明')
assert(!en.join('').includes('helf board') && !bi.join('').includes('层板'), '英文 / 双语同样没有')

// ---- 两种都有（中文） ----
const mixed = pagesOf(render({}, { model: mixedModel }).html)
assert(mixed.length === 2, '版面图 1 页 + 清单 1 页')
const mixedBoard = mixed[0]
assert(count(mixedBoard, DECK_RECT) === 1, '版面图上画出第 1 节那块层板（打印线条）')
assert(count(mixedBoard, 'r="6.5" fill="#1f1f1f"') === 6, '6 个序号气泡：挂着的和摆着的都有')
assert(mixedBoard.includes('▭ 价签架') && mixedBoard.includes('▬ 层板（商品摆在上面）') && mixedBoard.includes('方格内：名称 / 货号 × 每钩挂数（窄的只写末 4 位）'), '图例：价签架和层板都写')
assert(mixedBoard.indexOf('▭ 价签架') < mixedBoard.indexOf('▬ 层板') && mixedBoard.indexOf('▬ 层板') < mixedBoard.indexOf('方格内'), '「层板」排在价签架之后、方格说明之前')
assert(mixedBoard.includes('商品 12 种 · 挂钩 2 个 · 层板面位 4 个') && mixedBoard.includes('陈列 433 件 · 零售总值'), '合计：挂钩数和面位数分开写，件数不再叫「挂货」')
assert(mixedBoard.includes('挂钩 双钩带价签 200') && mixedBoard.includes('1. 先按清单核对挂钩型号与孔位'), '页眉和要点照常写挂钩')
const mixedList = mixed[1]
for (const title of ['节 1 · 第 3 行挂孔', '节 1 · 第 20 行层板', '节 1 · 底板', '节 2 · 底板']) assert(mixedList.includes(`>${title}</td>`), `分组标题 ${title}`)
assert(mixedList.indexOf('节 1 · 第 3 行挂孔') < mixedList.indexOf('节 1 · 第 20 行层板') && mixedList.indexOf('节 1 · 第 20 行层板') < mixedList.indexOf('节 1 · 底板'), '自上而下：挂孔 → 层板 → 底板')
assert(mixedList.includes('>2 / 3<') && mixedList.includes('>7 / 3<'), '挂钩商品仍写「列 / 行」')
assert(!mixedList.includes('/ 20<') && !mixedList.includes('/ 0<'), '层板 / 底板上的商品不写「列 / 行」')
// 一行的开头：序号徽标 → 节 → 位置
const rowStart = (no: number, bay: number, pos: string) => `<span class="pdfp-badge">${no}</span></td><td class="is-c">${bay}</td><td class="is-c">${pos}</td>`
assert(mixedList.includes(rowStart(3, 1, '1')) && mixedList.includes(rowStart(4, 1, '2')), '层板上的两件：左起第 1、第 2 个')
assert(mixedList.includes(rowStart(5, 1, '1')) && mixedList.includes(rowStart(6, 2, '1')), '两节底板上各一件')
assert(count(mixedList, `${HOOK_CELL}<div>层板</div></td>`) === 2 && count(mixedList, `${HOOK_CELL}<div>底板</div></td>`) === 2, '挂钩一栏写摆在哪里')
assert(count(mixedList, `${HOOK_CELL}<div>双钩带价签 200</div></td>`) === 2, '挂钩商品照常写挂钩名称')
assert(mixedList.includes(`${HOOK_CELL}<div>层板</div></td><td class="is-c">3</td><td class="is-c"><b>3</b></td>`), '每钩一栏 = 每面位件数（3 件）')
assert(mixedList.includes('<b>2</b>挂钩') && mixedList.includes('<b>4</b>层板面位') && mixedList.includes('节 1：2 钩'), '合计行：挂钩 2、层板面位 4，每节挂钩数只数挂钩')
assert(mixedList.includes('孔位：列 / 行（双钩取左脚所在孔）') && mixedList.includes('<div>层板 / 底板上的商品：左起第几个，每钩一栏 = 每面位件数</div>'), '右上角说明：挂钩的两句之外再加一句层板的')

// ---- 两种都有（英文 / 双语） ----
const mixedEn = pagesOf(render({ lang: 'en' }, { model: mixedModel }).html)
assert(mixedEn[0].includes('▬ Shelf board (products on top)') && mixedEn[0].includes('12 products · 2 hooks · 4 shelf facings'), '英文图例 / 合计')
assert(mixedEn[1].includes('>Bay 1 · shelf board on row 20</td>') && mixedEn[1].includes('>Bay 2 · base shelf</td>'), '英文分组标题')
assert(count(mixedEn[1], `${HOOK_CELL}<div>Shelf board</div></td>`) === 2 && count(mixedEn[1], `${HOOK_CELL}<div>Base shelf</div></td>`) === 2, '英文挂钩一栏')
assert(mixedEn[1].includes('<b>4</b>shelf facings') && mixedEn[1].includes('<div>On shelf boards: position from the left; Per hook = units per facing</div>'), '英文合计行 / 右上角说明')
assert(!mixedEn.join('').includes('层板') && !mixedEn.join('').includes('底板'), '英文版不夹带中文')
const mixedBi = pagesOf(render({ lang: 'bi' }, { model: mixedModel }).html)
assert(mixedBi[0].includes('<div>▬ 层板（商品摆在上面）</div><div class="is-secondary">▬ Shelf board (products on top)</div>'), '双语图例：中文一行、英文一行')
assert(mixedBi[1].includes('>节 1 · 第 20 行层板 / Bay 1 · shelf board on row 20</td>'), '双语分组标题')
assert(mixedBi[1].includes(`${HOOK_CELL}<div>层板</div><div class="is-secondary">Shelf board</div></td>`), '双语挂钩一栏：中文 + 英文两行')
assert(
  mixedBi[1].includes('<div>层板 / 底板上的商品：左起第几个，每钩一栏 = 每面位件数</div><div>On shelf boards: position from the left; Per hook = units per facing</div>'),
  '双语右上角说明：层板这一句中英文各占一行（拼成一句会折成三行）',
)

// ---- 只有层板 / 底板上的商品 ----
const deckOnly = pagesOf(render({}, { model: deckOnlyModel }).html)
const deckBoard = deckOnly[0]
assert(deckBoard.includes('货架 单面洞洞板 900×1200 · 白 · 2 节') && deckBoard.includes('版本 v3 · 已发布 2026-11-04'), '页眉：货架 / 版本')
assert(!deckBoard.includes('挂钩 —') && !deckBoard.includes('挂钩 双钩'), '页眉不写挂钩（方案里没有）')
assert(!deckBoard.includes('价签架') && deckBoard.includes('▬ 层板（商品摆在上面）') && deckBoard.includes('方格内：名称 / 货号 × 件数（窄的只写末 4 位）'), '图例：没有价签架，「层板」顶替它；方格说明不提「每钩」')
assert(deckBoard.includes('商品 12 种 · 层板面位 4 个') && !deckBoard.includes('挂钩 0 个') && deckBoard.includes('陈列 433 件'), '合计：只写面位数')
assert(deckBoard.includes('1. 先按清单把层板装到所写的孔行') && deckBoard.includes('2. 自左向右摆放，价格以系统为准'), '上货要点换成层板的说法')
assert(![html, deckBoard, mixedBoard, en.join('')].some((text) => text.includes('执行记录') || /execution log|photograph/i.test(text)), '「拍照回传至执行记录」的功能还没做，不印')
assert(!deckBoard.includes('核对挂钩型号') && !deckBoard.includes('价签架朝外'), '不再提挂钩型号 / 价签架')
assert(!deckBoard.includes('挂孔位置') && mixedBoard.includes('● 挂孔位置'), '图例：只有层板商品时版面图上没有孔点，不写「挂孔位置」；有挂钩商品时照写')
assert(count(deckBoard, DECK_RECT) === 1 && count(deckBoard, 'r="6.5" fill="#1f1f1f"') === 4, '版面图：1 块层板、4 个序号气泡')
const deckList = deckOnly[1]
assert(!deckList.includes('孔位：列 / 行') && !deckList.includes('每钩挂数 = 单钩陈列量'), '右上角不写挂钩的两句')
assert(deckList.includes('<div>层板 / 底板上的商品：左起第几个，每钩一栏 = 每面位件数</div>'), '只写层板这一句')
assert(!deckList.includes('</b>挂钩') && deckList.includes('<b>4</b>层板面位'), '合计行不写「0 挂钩」')
assert(!deckList.includes('行挂孔') && deckList.includes('>节 1 · 第 20 行层板</td>'), '没有挂孔分组')
const deckOnlyEn = pagesOf(render({ lang: 'en' }, { model: deckOnlyModel }).html)
assert(!deckOnlyEn[0].includes('Hook:') && !deckOnlyEn[0].includes('Price tag holder'), '英文页眉 / 图例同样不提挂钩和价签架')
assert(deckOnlyEn[0].includes('12 products · 4 shelf facings') && deckOnlyEn[0].includes('1. Fit shelf boards on the hole rows listed') && deckOnlyEn[0].includes('Box: name / code × qty (last 4 if narrow)'), '英文合计 / 要点 / 方格说明')

// ---- 加了层板但上面还没摆商品：图例交代层板，其余和只有挂钩商品时一样 ----
const boardsOnly = pagesOf(render({}, { model: buildPdfModel(sourceFromDetail(fixtureDetail({ items: fixtureItems(2), decks: deckPlan }))) }).html)
assert(count(boardsOnly[0], DECK_RECT) === 1 && boardsOnly[0].includes('▬ 层板（商品摆在上面）') && boardsOnly[0].includes('▭ 价签架'), '空层板也画出来，图例里有')
assert(boardsOnly[0].includes('商品 12 种 · 挂钩 2 个') && !boardsOnly[0].includes('层板面位') && boardsOnly[0].includes('挂货 433 件'), '合计不变')
assert(!boardsOnly[1].includes('层板'), '清单里没有层板的内容')

// ---- A4 纵向：图例多一行，下方说明栏加高 ----
const panelHeight = (page: string) => /pdfp-panel-wrap is-bottom" style="[^"]*height:(\d+)px/.exec(page)?.[1]
assert(panelHeight(a4p[0]) === '112' && panelHeight(a4pEn[0]) === '136' && panelHeight(a4pBi[0]) === '196', '只有挂钩商品：说明栏高度不变')
const a4pMixed = (lang: PdfOptions['lang']) => pagesOf(render({ paper: 'a4-portrait', lang }, { model: mixedModel }).html)[0]
assert(panelHeight(a4pMixed('zh')) === '127' && panelHeight(a4pMixed('en')) === '151' && panelHeight(a4pMixed('bi')) === '223', '两种都有：图例多一行「层板」，说明栏相应加高')
assert(panelHeight(pagesOf(render({ paper: 'a4-portrait' }, { model: deckOnlyModel }).html)[0]) === '112', '只有层板商品：「层板」顶替「价签架」，不加高')
assert(
  render({ paper: 'a4-portrait' }, { model: mixedModel }).plan.boardLayout.scale < render({ paper: 'a4-portrait' }, { model: deckOnlyModel }).plan.boardLayout.scale,
  '说明栏加高的那部分由版面图让出（比例略小），不会压到页脚',
)

// ---------------------------------------------------------------------------
// 默认版式：整架图 + 放大图（只画有商品的部分）+ 带照片的清单
// ---------------------------------------------------------------------------
assert(DEFAULT_PDF_OPTIONS.boardStyle === 'closeup' && DEFAULT_PDF_OPTIONS.images, '默认就是放大图、带照片')
const CLOSEUP: Partial<PdfOptions> = { boardStyle: 'closeup', images: true }
// 大图画在版面图上，小图给整架图和清单：两批地址不同，看得出各处用的是哪一批
const thumbs = new Map([[FIXTURE_PRODUCTS.p3.code, picture('aaaa')], [FIXTURE_PRODUCTS.p9.code, picture('bbbb')]])
const defaultPages = pagesOf(render(CLOSEUP, { images, thumbs }).html)
const kindOf = (page: string) => /data-page-kind="(\w+)"/.exec(page)?.[1]
assert(defaultPages.map(kindOf).join(' ') === 'overview closeup closeup closeup closeup checklist checklist', '整架图 1 页 → 放大图 4 页 → 清单 2 页')
const [overview, ...rest] = defaultPages
const closeups = rest.slice(0, 4)

// ---- 整架图：标出每张放大图画的是哪一块 ----
for (const page of [2, 3, 4, 5]) assert(count(overview, `>第 ${page} 页</text>`) === 1, `蓝框上写着第 ${page} 页`)
assert(overview.includes('蓝框 = 放大图在第几页') && !overview.includes('● 挂孔位置') && !overview.includes('<circle'), '图例说明蓝框；整架图缩得小，不画孔和序号')
assert(overview.includes('商品 12 种 · 挂钩 52 个') && overview.includes('上货要点'), '合计和要点写在整架图这一页')
assert(count(overview, 'base64,aaaa') === 4 && !overview.includes('base64,AAAA'), '整架图用小图')

// ---- 放大图 ----
const BUBBLE = /<circle [^>]*fill="#1f1f1f"[^>]*><\/circle><text [^>]*>(\d+)<\/text>/g
const bubblesOf = (page: string) => [...page.matchAll(BUBBLE)].map((match) => Number(match[1]))
assert(closeups.flatMap(bubblesOf).join() === Array.from({ length: 52 }, (_, index) => index + 1).join(), '序号 1～52 各出现一次，按页接着往下排')
assert(closeups[0].includes('>节 1 · 行 3—21<') && closeups[1].includes('>节 1 · 行 23—41<') && closeups[2].includes('>节 2 · 行 3—23<'), '页头写明这一页画的是哪一节、哪几行')
assert(closeups.every((page) => page.includes('只画有商品的部分') && page.includes('pdfp-head-aside')), '页头有比例和小定位图')
assert(closeups.every((page) => !page.includes('pdfp-panel')), '图例和合计已经在整架图那一页，不重复')
assert(closeups[0].includes('base64,AAAA') && !closeups[0].includes('base64,aaaa'), '放大图用大图')
assert(!closeups[0].includes('>剪刀') && closeups[0].includes('>圆珠笔 10 支<'), '有照片的不写名称；没有照片的写名称')
assert(closeups[0].includes('>XD0001203 ×12<') && closeups[0].includes('>$4.00<'), '价签上印零售价、完整货号 × 件数')
assert(!closeups[0].includes('opacity="0.35"') && !closeups[0].includes('淡色的商品画在别的页上'), '这一页没有别的页的商品')
assert(closeups[2].includes('opacity="0.35"') && closeups[2].includes('淡色的商品画在别的页上'), '露出一部分的、画在别的页上的商品：画淡，页脚说明')
for (const page of closeups) {
  const firstBubble = page.search(BUBBLE)
  assert(page.lastIndexOf('fill="#595959"') < firstBubble && page.lastIndexOf('>$') < firstBubble && page.lastIndexOf('<image') < firstBubble, '序号画在最上面：排得紧时不会被下一排的挂钩孔、价签盖住')
}
const quiet = pagesOf(render({ ...CLOSEUP, bubbles: false, coords: false, prices: false }).html)[1]
assert(bubblesOf(quiet).length === 0 && !quiet.includes('>$') && quiet.includes('价签 = 货号 × 件数') && !quiet.includes('序号 = 执行清单行号'), '关掉序号和价格：图上没有，页脚说明跟着变')
assert(!quiet.includes('<g aria-hidden="true" font-size="8" fill="#1677ff"><text'), '关掉孔位号')

// ---- 清单带照片 ----
const photoLists = defaultPages.slice(5)
assert(photoLists[0].includes('>图</div>') && count(photoLists.join(''), '<td class="is-photo">') === 52, '序号后面多一列图')
assert(count(photoLists.join(''), 'class="pdfp-photo"') === 5 && count(photoLists.join(''), 'base64,aaaa') === 4 && !photoLists.join('').includes('base64,AAAA'), '有图的才画，用小图')
assert(!list1.includes('is-photo') && !list1.includes('>图</div>'), '不勾实拍图：清单没有这一列')
const defaultEn = pagesOf(render({ ...CLOSEUP, lang: 'en' }).html)
assert(defaultEn[5].includes('<td class="is-lines"><div>Ballpoint Pen</div><div>10pk</div></td>'), '多了一列图，英文名放不下一行就折两行，不会被截成「Ballpoint Pen 10p」')
const visibleText = (html: string) => html.replace(/<[^>]+>/g, '|')
assert(!/[\u3400-\u9fff]/.test(visibleText(defaultEn.join('')).split('文具挂板 A1').join('')), '英文版除了方案名，一个中文字都没有')
assert(defaultEn[0].includes('Blue frame = page of the close-up') && defaultEn[0].includes('>Page 2</text>') && defaultEn[1].includes('>Bay 1 · rows 3–21<'), '英文整架图 / 放大图')

// ---- 只有一张放大图：没有整架图，图例和合计画在图下面，页脚不重复 ----
const single = pagesOf(render(CLOSEUP, { model: buildPdfModel(sourceFromDetail(fixtureDetail({ items: fixtureItems(2) }))) }).html)
assert(single.map(kindOf).join(' ') === 'closeup checklist', '一页放大图 + 清单')
assert(single[0].includes('pdfp-panel-wrap is-bottom') && single[0].includes('● 挂孔位置') && single[0].includes('商品 12 种 · 挂钩 2 个'), '图例、合计在图下面')
assert(count(single[0], '价签 = 零售价、货号 × 件数') === 1 && count(single[0], '序号 = 执行清单行号') === 1, '同一句话不在页脚再写一遍')

// ---- 冲突：放大图上照样标红 ----
const conflictCloseup = pagesOf(render(CLOSEUP, { model: conflictModel }).html)[0]
assert(kindOf(conflictCloseup) === 'closeup' && conflictCloseup.includes('stroke="#ff4d4f"') && conflictCloseup.includes('校验：有 2 处冲突，已在图上标红（发布前须解决）'), '红框和页脚的冲突数')

// ---- 没填厚度的商品算不出件数：写「—」，不印 0 ----
const noDepthDetail = fixtureDetail({ items: fixtureItems(2) })
const noDepthModel = buildPdfModel(sourceFromDetail({ ...noDepthDetail, productSpecs: noDepthDetail.productSpecs.map((row) => ({ ...row, spec: row.spec ? { ...row.spec, depthMm: 0, hookQtyOverrides: {} } : row.spec })) }))
assert(noDepthModel.rows.every((row) => row.perHook === 0), '没有厚度：件数算不出来')
for (const patch of [CLOSEUP, {}]) {
  const [drawing, list] = pagesOf(render(patch, { model: noDepthModel }).html)
  assert(!/×\s?0</.test(drawing) && drawing.includes('1203<'), '图上只写货号，不写 ×0')
  assert(count(list, '<td class="is-c">—</td><td class="is-c"><b>—</b></td>') === 2, '清单的每钩、合计写「—」')
}

// ---- 出图时画图的页整页放大，清单页不放大；页数太多就不放大 ----
assert([1, 10, 11, 40].map(drawingZoom).join() === '1.5,1.5,1,1', '超过 10 页不放大，免得文件太大')
const zoomed = pagesOf(render(CLOSEUP, { zoom: 1.5 }).html)
assert(zoomed.slice(0, 5).every((page) => page.includes('width:1827px;height:1291.5px') && page.includes('width:1218px;height:861px;transform:scale(1.5)')), '整架图、放大图：页面放大 1.5 倍，内容跟着放大，纸张比例不变')
assert(zoomed.slice(5).every((page) => page.includes('width:1218px;height:861px') && !page.includes('transform:scale')), '清单页不变')

// ---------- 高清成品图：有商品的每一节一张 ----------
const postersOf = (patch: Partial<PdfOptions>, target: PdfModel = model) =>
  renderToStaticMarkup(<PosterImages model={target} options={options({ ...CLOSEUP, ...patch })} images={images} translate={translate} />)
    .split(`<svg class="${POSTER_CLASS}" `)
    .slice(1)
const posters = postersOf({})
assert(posters.length === 2 && posters[0].startsWith('data-bay="1"') && posters[1].startsWith('data-bay="2"'), '2 节 2 张')
assert(posters.every((poster) => poster.includes('>商品陈列图 · 文具挂板 A1<') && poster.includes('>版本 v3 · 已发布 2026-11-04<')) && posters[1].includes('>节 2<'), '标题、第几节、版本写在图里，转发以后还看得出是哪份')
assert(posters.every((poster) => bubblesOf(poster).length === 0 && !poster.includes('fill="#1677ff"><text')), '不标序号和孔位号')
assert(count(posters.join(''), '>$') === 52 && count(posters.join(''), 'base64,AAAA') === 4, '52 件商品都画了，用大图')
assert(!postersOf({ prices: false }).join('').includes('>$'), '价格开关一样管用')
assert(postersOf({ lang: 'en' })[0].includes('>Planogram · 文具挂板 A1<') && postersOf({ lang: 'en' })[0].includes('>Bay 1<'), '跟着导出语言')
const secondBayOnly = buildPdfModel(sourceFromDetail(fixtureDetail({ items: fixtureItems(2).map((item) => ({ ...item, bayIndex: 2 })) })))
assert(postersOf({}, secondBayOnly).length === 1 && postersOf({}, secondBayOnly)[0].startsWith('data-bay="2"'), '空着的节不出图')
assert(postersOf({}, emptyModel).length === 0, '空方案没有图')

// ---- 平放的商品：清单里写明「平放」 ----
const flatStanding: PlanogramItemDto[] = [
  { ...onDeck('flat-a', 1, 20, 1, 'p5', 4), itemType: 3 },
  onDeck('up-b', 1, 20, 2, 'p5', null),
  { ...onDeck('flat-base', 1, 0, 1, 'p12', null), itemType: 3 },
]
const flatPages = pagesOf(render({}, { model: buildPdfModel(sourceFromDetail(fixtureDetail({ items: flatStanding, decks: deckPlan }))) }).html)
assert(flatPages.length === 2, '版面图 1 页 + 清单 1 页')
const flatList = flatPages[1]
assert(count(flatList, `${HOOK_CELL}<div>层板·平放</div></td>`) === 1 && count(flatList, `${HOOK_CELL}<div>底板·平放</div></td>`) === 1, '平放的在挂钩一栏写「层板·平放」「底板·平放」')
assert(count(flatList, `${HOOK_CELL}<div>层板</div></td>`) === 1, '同一层立着摆的仍写「层板」')
assert(flatList.includes(`${HOOK_CELL}<div>层板·平放</div></td><td class="is-c">4</td><td class="is-c"><b>4</b></td>`), '每钩一栏 = 这一叠的件数（4 件）')
assert(count(flatPages[0], 'r="6.5" fill="#1f1f1f"') === 3, '版面图上三件都有序号气泡')
assert(!mixedList.includes('平放'), '没有平放商品的方案：清单里不出现「平放」')

// ---- 整架图：平放的照片压扁铺满那一条，立着、挂着的照旧等比 ----
const overviewFlat = pagesOf(render(CLOSEUP, { images, thumbs, model: buildPdfModel(sourceFromDetail(fixtureDetail({ items: [...fixtureItems(), { ...onDeck('flat-p3', 2, 0, 1, 'p3', 1), itemType: 3 }] }))) }).html)[0]
assert(kindOf(overviewFlat) === 'overview' && count(overviewFlat, 'base64,aaaa') === 5, '剪刀 4 件挂着、1 件平放在底板上')
assert(count(overviewFlat, 'preserveAspectRatio="none"') === 1, '只有平放的那件压扁')

// ---------- 窄货架（片材架）：几节并排画在一页 ----------
const rackModel = buildPdfModel(
  sourceFromDetail(
    fixtureDetail({
      bayCount: 3,
      shelf: { bayWidthMm: 450, holeCols: 16 },
      decks: [1, 2, 3].map((bayIndex) => ({ bayIndex, holeRow: 20, thicknessMm: 30 })),
      items: [1, 2, 3].flatMap((bay): PlanogramItemDto[] => [{ ...onDeck(`rack-${bay}-a`, bay, 20, 1, 'p3', 2), itemType: 3 }, onDeck(`rack-${bay}-b`, bay, 20, 2, 'p5', null)]),
    }),
  ),
)
const rack = pagesOf(render(CLOSEUP, { images, model: rackModel }).html)
assert(rack.map(kindOf).join(' ') === 'closeup checklist', '三节并在一页放大图里，不用整架图')
for (const bay of [1, 2, 3]) assert(count(rack[0], `>节 ${bay}</text>`) === 1, `图上面写着节 ${bay}`)
assert(/>节 1—3 · 行 \d+—\d+</.test(rack[0]) && bubblesOf(rack[0]).join() === '1,2,3,4,5,6', '页头写节 1—3；三节的商品都在这一页')
assert(count(rack[0], DECK_RECT) === 3 && count(rack[0], 'preserveAspectRatio="none"') === 3, '三块层板都画了，平放的照片压扁铺满')
assert(!closeups.some((page) => page.includes('>节 1</text>') || page.includes('>节 2</text>')), '一页只有一节时节号写在页头，图上面不重复')
const rackEn = pagesOf(render({ ...CLOSEUP, lang: 'en' }, { model: rackModel }).html)[0]
assert(/>Bay 1–3 · rows \d+–\d+</.test(rackEn) && rackEn.includes('>Bay 2</text>'), '英文版')
const rackPosters = postersOf({}, rackModel)
// 节数多时整架图要换排：并排的几节正好跨在换排的地方，两排各框自己那几节（1 mm 画 0.1 px，框线两边各让 1 px）
assert(rackModel.ctx, '有货架')
const wrapped = renderToStaticMarkup(
  <OverviewSvg
    ctx={rackModel.ctx}
    views={printViews(rackModel, 'zh')}
    layout={{ scale: 0.1, ratio: 29, width: 92, height: 280, baysPerRow: 2, rowHeight: 140, panel: 'side' }}
    frames={[{ window: { bayFrom: 1, bayTo: 3, left: 5, right: 1345, top: 400, bottom: 1000, guids: new Set() }, label: '第 2 页' }]}
    images={noImages}
    bayLabel={String}
  />,
)
assert(count(wrapped, '>第 2 页</text>') === 2 && wrapped.includes('width="87.5" height="58" fill="none"') && wrapped.includes('width="42.5" height="58" fill="none"'), '两排都有蓝框')
assert(rackPosters.length === 3 && rackPosters.every((poster, index) => poster.startsWith(`data-bay="${index + 1}"`) && poster.includes(`>节 ${index + 1}<`)), '成品图仍是一节一张')

// 「整架一页」画窄货架：一节画出来比双语说明还窄，换成短的写法，不会两头被切掉、相邻两节叠在一起
const narrowWhole = (lang: PdfOptions['lang'], paper: PdfOptions['paper']) => pagesOf(render({ lang, paper, checklist: false }, { model: rackModel }).html)[0]
const narrowBi = narrowWhole('bi', 'a4-portrait')
assert(narrowBi.includes('>节 1 / Bay 1</text>') && !narrowBi.includes('450 mm / Bay 1'), '双语：节标题放不下时不写宽度')
assert(narrowBi.includes('>底板 / Base shelf</text>') && !narrowBi.includes('mm deep'), '双语：底板说明放不下时不写深度')
assert(narrowWhole('zh', 'a3-landscape').includes('>节 1 · 450 mm</text>'), '放得下就照写全')

// 放大图的下沿：底板只截到一小条时不写说明（免得露出半截字）；最后一行的行号贴着边也写得全
const rackCtx = rackModel.ctx
const cutAt = (bottom: number) =>
  renderToStaticMarkup(
    <CloseupSvg
      ctx={rackCtx}
      views={[]}
      window={{ bayFrom: 1, bayTo: 1, left: 0, right: 450, top: 600, bottom, guids: new Set() }}
      scale={0.5}
      numbers={null}
      prices
      rowLabel={(row) => row}
      images={noImages}
      lang="zh"
      baseLabel="底板说明"
      bayLabel={String}
    />,
  )
const { totalHeightMm, baseTopHeightMm } = rackCtx.shelf
assert(cutAt(totalHeightMm).includes('底板说明') && !cutAt(totalHeightMm - baseTopHeightMm + 20).includes('底板说明'), '整条底板都在图里才写说明')
// 这个比例每 5 行写一个行号：1、6……31
const lastRow = cutAt(holeCenter(rackCtx.shelf, 1, 31).y)
assert(lastRow.includes('>31</text>'), '图正好截到第 31 行')
const lastRowY = Math.max(...[...lastRow.matchAll(/ y="([\d.]+)" text-anchor="end"/g)].map((match) => Number(match[1])))
assert(lastRowY > 0 && lastRowY <= Number(/ height="([\d.]+)"/.exec(lastRow)?.[1]) - 1, '最后一行的行号没有伸出图外')

console.log('printPages.test: ok')
