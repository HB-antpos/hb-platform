import { renderToStaticMarkup } from 'react-dom/server'
import type { ProductSpecListItemDto } from '../../../../types/planogram'
import type { DisplayImage, ImageCrop, ItemPicture } from '../displayImage/displayImage'
import { buildPlaced, validateLayout, type LayoutContext, type LayoutHook, type LayoutShelf, type LayoutSpec } from '../engine/geometry'
import BoardCanvas, { BoardPrintSvg, buildItemViews, CANVAS_IMAGE_MIN_PX, canvasImageTier, canvasMetrics, fitViewFor, leftGaps, printMetrics, printTagContents, type BoardCanvasLabels } from './BoardCanvas'
import { buildDropHint, conflictsByItem, createDesignerItem, DROP_CANDIDATE_GUID, isDeckHint, type DesignerItem } from './designerLogic'
import { planDragArrange, type ArrangePlan } from './dragArrange'
import type { SalesRank, TagDisplay } from './tagDisplay'

// 画布渲染契约：用设计稿样例数据静态渲染（服务端渲染，不跑指针交互），核对关键几何、冲突标记、选中覆盖层、显示开关与只读。
// 指针拖动 / 拖入 / 键盘交互在真实浏览器里验证（docs 里记录的目测），这里守住「渲染不崩 + 关键元素在」。

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function assertEqual<T>(actual: T, expected: T, message: string) {
  if (actual !== expected) {
    throw new Error(`${message}. Expected: ${String(expected)}, received: ${String(actual)}`)
  }
}

function count(haystack: string, needle: string) {
  return haystack.split(needle).length - 1
}

const shelf: LayoutShelf = {
  bayWidthMm: 900, totalHeightMm: 1200, uprightWidthMm: 30, baseTopHeightMm: 150,
  holePitchXMm: 25, holePitchYMm: 25, firstHoleLeftMm: 25, firstHoleTopMm: 25, holeCols: 33, holeRows: 41,
}
const hook: LayoutHook = {
  hasPriceTagArm: true, armLengthMm: 200, dropMm: 50, tipReserveMm: 20, tagWidthMm: 52, tagHeightMm: 26, tagBottomAboveArmMm: 10, holeSpanX: 2, holeSpanY: 1, loadKg: 3,
}
const specs: Record<string, LayoutSpec> = {
  PEN: { widthMm: 90, heightMm: 185, depthMm: 20, hangHoleOffsetMm: 10, unitWeightG: 20, hookQtyOverrides: {}, retailPrice: 3.5 },
  NOTE: { widthMm: 110, heightMm: 155, depthMm: 12, hangHoleOffsetMm: 10, unitWeightG: 95, hookQtyOverrides: {}, retailPrice: 2.5 },
}
const specRows: Record<string, ProductSpecListItemDto> = {
  PEN: { productCode: 'PEN', itemNumber: 'XD0001202', barcode: '1', productName: '圆珠笔 10 支', englishName: 'Ballpoint Pen 10pk', productImage: null, retailPrice: 3.5, hasSpec: true, referencedPlanCount: 1, spec: null },
  NOTE: { productCode: 'NOTE', itemNumber: 'XD0001211', barcode: '2', productName: '笔记本 A6', englishName: null, productImage: null, retailPrice: 2.5, hasSpec: true, referencedPlanCount: 1, spec: null },
}
const ctx: LayoutContext = { shelf, hooks: { H: hook }, specs, bayCount: 2, gaps: { gapXMm: 10, gapYMm: 10 } }

const item = (guid: string, productCode: string, bayIndex: number, col: number, row: number): DesignerItem =>
  createDesignerItem({ guid, productCode, hookModelGuid: 'H', bayIndex, holeCol: col, holeRow: row })
// i1 / i2 正常；i3 挂在底部，底边越过底板面（OUT_OF_BOARD）；i4 缺参数（PRODUCT_SPEC_MISSING）
const items = [item('i1', 'PEN', 1, 5, 3), item('i2', 'NOTE', 2, 8, 3), item('i3', 'PEN', 1, 12, 38), item('i4', 'GHOST', 1, 20, 3)]
const result = validateLayout(ctx, items)
const placed = buildPlaced(ctx, items)
const conflictsByGuid = conflictsByItem(result.conflicts)

const labels: BoardCanvasLabels = {
  group: '陈列画布',
  bayTitle: (bay, width) => `节 ${bay} · ${width} mm`,
  base: '底板 · 深 300 mm',
  specChanged: '参数已变',
  float: { aria: '快捷操作', copyRight: '向右复制', distribute: '整行均分', remove: '删除' },
  itemTitle: ({ name, code, qty, conflicts }) => [`${name}(${code}) 每钩 ${qty}`, ...conflicts].join(' | '),
  deckTitle: ({ bay, row, thicknessMm, count: itemCount }) => `节 ${bay} 第 ${row} 行层板 厚 ${thicknessMm} 摆 ${itemCount}`,
}

const noop = () => undefined
function render(overrides: Partial<Parameters<typeof BoardCanvas>[0]> = {}) {
  return renderToStaticMarkup(
    <BoardCanvas
      ctx={ctx}
      items={items}
      placed={placed}
      specs={specRows}
      conflictsByGuid={conflictsByGuid}
      selectedGuid={null}
      zoom={40}
      showHoles
      showRulers
      showTags
      snapMode="hole"
      readOnly={false}
      language="zh"
      labels={labels}
      conflictText={(conflict) => `冲突:${conflict.code}`}
      externalHint={null}
      describeHint={() => ({ ok: true, line1: '✓ 可放置', line2: '圆珠笔' })}
      onSelect={noop}
      onMoveItem={noop}
      onRejectMove={noop}
      onCopyRight={noop}
      onDistribute={noop}
      onRemove={noop}
      onZoomChange={noop}
      onTabSelect={() => false}
      emptyText="没有货架"
      {...overrides}
    />,
  )
}

// ---------- 尺寸换算 ----------
const metrics = canvasMetrics(shelf, 2, 40, true)
assertEqual(metrics.scale, 0.4, '40% = 1 mm 对应 0.4 px')
assertEqual(metrics.ox, 34, '带标尺时左留白 34')
assertEqual(metrics.oy, 40, '带标尺时上留白 40')
assertEqual(metrics.width, 34 + 1800 * 0.4 + 10, '宽 = 左留白 + 两节 × 900 × 0.4 + 右留白')
assertEqual(canvasMetrics(shelf, 2, 40, false).oy, 24, '不带标尺时上留白只留节标题')

// ---------- 适应：内容 / 整节宽 / 整板 ----------
const fitArgs = { shelf, bayCount: 2, placed, viewport: { width: 1000, height: 600 }, showRulers: true }
const byGuid = (...guids: string[]) => placed.filter((entry) => guids.includes(entry.item.guid))
// 整板：宽度允许 (1000−34−10)/1800 = 53.1%，高度允许 (600−40−14)/1200 = 45.5% → 取小者
const fitBoard = fitViewFor({ ...fitArgs, mode: 'board' })
assertEqual(fitBoard.zoom, 45.5, '整板按宽高中较小者')
assertEqual(`${fitBoard.scrollLeft},${fitBoard.scrollTop}`, '0,0', '整板全看得见，不滚动')
assertEqual(fitViewFor({ ...fitArgs, mode: 'board', viewport: { width: 100, height: 100 } }).zoom, 25, '太小夹在 25%')
assertEqual(fitViewFor({ ...fitArgs, mode: 'board', bayCount: 1, viewport: { width: 4000, height: 4000 } }).zoom, 328.8, '整板可以超过 100%：(4000−54)/1200')
assertEqual(fitViewFor({ ...fitArgs, mode: 'board', bayCount: 1, viewport: { width: 9000, height: 9000 } }).zoom, 400, '最大 400%')
// 整节宽：一节 900 mm 占满宽度 (1000−44)/900 = 106.2%；第 2 节滚到它的左缘
const fitBay = fitViewFor({ ...fitArgs, mode: 'bay', bayIndex: 2 })
assertEqual(fitBay.zoom, 106.2, '整节宽只看宽度')
assertEqual(Math.round(fitBay.scrollLeft), 956, '滚到第 2 节左缘：900 × 1.062')
assertEqual(fitViewFor({ ...fitArgs, mode: 'bay', scrollbar: 15 }).zoom, 104.5, '有滚动条时先让出它的宽度，最右一列不会被盖住')
// 内容：i1 在第 1 节、i2 在第 2 节，横向范围加两边各 75 mm 留白后占满宽度；没有定位的 i4 不参与
const contentRight = 900 + 15 + (byGuid('i2')[0].geometry?.right ?? 0) + 75
const contentLeft = 15 + (byGuid('i1')[0].geometry?.left ?? 0) - 75
const fitContent = fitViewFor({ ...fitArgs, mode: 'content', placed: byGuid('i1', 'i2', 'i4') })
assertEqual(fitContent.zoom, Math.floor((956 / (contentRight - contentLeft)) * 1000) / 10, '内容：商品范围加留白占满画布')
assert(fitContent.zoom > fitBoard.zoom, '只用了上半截货架时，内容比整板大')
assertEqual(fitContent.scrollTop, 0, '商品靠近板顶：从板顶看起')
// 只放一件商品：画布再大也最多放到 200%，并滚到让它居中
const fitSingle = fitViewFor({ ...fitArgs, mode: 'content', placed: byGuid('i2'), viewport: { width: 1600, height: 900 } })
assertEqual(fitSingle.zoom, 200, '只有一件商品时不超过 200%')
const singleCenter = (900 + 15 + (byGuid('i2')[0].geometry?.centerX ?? 0)) * 2 - fitSingle.scrollLeft
assert(Math.abs(singleCenter - (1600 - 44) / 2) < 1, '单件商品横向居中')
assertEqual(fitViewFor({ ...fitArgs, mode: 'content', placed: [] }).zoom, fitBoard.zoom, '还没有商品时，内容 = 整板')

// ---------- 基本渲染 ----------
const html = render()
assert(html.includes('<svg'), '画布是 SVG')
assertEqual(count(html, 'data-item-guid='), 4, '4 个商品都要画出来（i4 缺参数用占位尺寸，保证仍看得见、点得到）')
for (const guid of ['i1', 'i2', 'i3', 'i4']) assert(html.includes(`data-item-guid="${guid}"`), `${guid} 在画布上`)
assert(html.includes('节 1 · 900 mm') && html.includes('节 2 · 900 mm'), '每一节有标题')
assert(html.includes('底板 · 深 300 mm'), '底板文字')
assert(html.includes('<pattern'), '显示孔位时有孔阵 pattern')
assert(html.includes('role="group"') && html.includes('aria-label="陈列画布"') && html.includes('tabindex="0"'), '画布可聚焦、有读屏标签')
assert(html.includes('width="764"'), 'SVG 宽度与换算一致')
assert(html.includes('圆珠笔 10 支(XD0001202) 每钩 9'), '商品有读屏名称 + 每钩挂数（建议值 ⌊180 ÷ 20⌋ = 9）')
// 价签：$3.50（圆珠笔）/ $2.50（笔记本）
assert(html.includes('$3.50') && html.includes('$2.50'), '价签显示零售价')
// 冲突：i3 越界、i4 缺参数 → 红色描边与红色徽标；正常商品是灰色描边
assert(count(html, '#ff4d4f') >= 4, '冲突商品有红框 / 红色徽标')
assert(html.includes('>!</text>'), '冲突徽标')
assert(html.includes('冲突:OUT_OF_BOARD') || html.includes('冲突:PRODUCT_SPEC_MISSING'), '冲突说明进入读屏标题')

// ---------- 显示开关 ----------
const noHoles = render({ showHoles: false })
assert(!noHoles.includes('<pattern'), '关闭孔位后没有孔阵 pattern')
const noRulers = render({ showRulers: false })
assert(!noRulers.includes('>300</text>') && html.includes('>300</text>'), '标尺刻度只在开启时出现')
const noTags = render({ showTags: false })
assert(!noTags.includes('$3.50') && !noTags.includes('$2.50'), '关闭价签后不画价格')
// 缩放到 25%：孔距 25 mm × 0.25 = 6.25 px 仍画孔阵；再缩小到孔距 < 4 px 才省略（这里货架孔距固定 25，所以 25% 仍有）
assert(render({ zoom: 25 }).includes('<pattern'), '25% 缩放仍画孔阵')

// ---------- 价签内容：销量代替价格、下架红底 / 断货黄底 ----------
assert(!html.includes('#cf1322') && !html.includes('#fadb14'), '不传价签显示时没有红 / 黄底色')
assertEqual(count(html, 'fill="#fff" stroke="#8c8c8c" stroke-width="0.7"'), 3, '平时价签是白底灰边：i1、i2、i3 各一个，缺参数的 i4 没有价签')
// 圆珠笔（i1、i3）：下架 + 显示销量；笔记本（i2）：断货、仍显示价格；缺参数的 i4 也下架
const tagDisplays = new Map<string, TagDisplay>([
  ['PEN', { text: '1280', tone: 'delisted', note: '下架 | 销量 1280 件' }],
  ['NOTE', { text: null, tone: 'outOfStock', note: '断货' }],
  ['GHOST', { text: '—', tone: 'delisted', note: '下架' }],
])
const tagged = render({ tagDisplays })
assertEqual(count(tagged, '>1280</text>'), 2, '价签上的字换成销量（圆珠笔挂了两处）')
assert(!tagged.includes('$3.50') && tagged.includes('$2.50'), '给了字的商品不再显示价格，没给字的照常显示零售价')
assertEqual(count(tagged, 'fill="#cf1322" stroke="#a8071a"'), 2, '下架：红底深红边（缺参数的 i4 没有价签，不画）')
assertEqual(count(tagged, 'fill="#fadb14" stroke="#d4b106"'), 1, '断货：黄底')
assertEqual(count(tagged, 'fill="#fff" stroke="#8c8c8c" stroke-width="0.7"'), 0, '三个价签都换了底色')
assertEqual(count(tagged, 'font-weight="700" fill="#fff">1280</text>'), 2, '红底上的字是白色')
assert(tagged.includes('font-weight="700" fill="#1f1f1f">$2.50</text>'), '黄底上的字是深色')
// 底色不是唯一的表达方式：状态和销量写进悬浮提示和读屏名称（各一份）
assertEqual(count(tagged, '圆珠笔 10 支(XD0001202) 每钩 9 | 下架 | 销量 1280 件'), 2, 'i1：悬浮提示 + 读屏名称各一份')
assertEqual(count(tagged, '冲突:OUT_OF_BOARD | 下架 | 销量 1280 件'), 2, 'i3 有冲突：状态接在冲突说明后面')
assertEqual(count(tagged, '笔记本 A6(XD0001211) 每钩'), count(tagged, ' | 断货'), '笔记本的提示和读屏名称都带「断货」')
assert(/data-item-guid="i4"[^>]*aria-label="[^"]* \| 下架"/.test(tagged), '缺参数的商品没有价签，状态仍写进读屏名称')
// 关掉价签：底色跟着价签一起不画，读屏名称里还有
const taggedNoTags = render({ tagDisplays, showTags: false })
assert(!taggedNoTags.includes('#cf1322') && !taggedNoTags.includes('#fadb14') && !taggedNoTags.includes('>1280</text>'), '关闭价签后没有底色和销量')
assert(taggedNoTags.includes('每钩 9 | 下架 | 销量 1280 件'), '关闭价签后读屏名称仍带状态')
// 看图模式不弹浏览器自带提示，读屏名称保留
const taggedPlain = render({ tagDisplays, plain: true, readOnly: true })
assertEqual(count(taggedPlain, ' | 下架 | 销量 1280 件'), 2, '看图模式：只有读屏名称（两处圆珠笔），没有悬浮提示')
assertEqual(count(taggedPlain, 'fill="#cf1322" stroke="#a8071a"'), 2, '看图模式同样有底色')
// 实景画法把货号印在价签上：货号小字跟着换颜色
const taggedRealistic = render({ tagDisplays, realistic: true, zoom: 120 })
assert(taggedRealistic.includes('fill="#fff" font-family="Menlo, Consolas, monospace">XD0001202</text>'), '红底上的货号是白字')
assert(taggedRealistic.includes('fill="rgba(0,0,0,.65)" font-family="Menlo, Consolas, monospace">XD0001211</text>'), '黄底上的货号是深色字')
assert(render({ realistic: true, zoom: 120 }).includes('fill="rgba(0,0,0,.6)" font-family="Menlo, Consolas, monospace">XD0001202</text>'), '平时价签上的货号颜色不变')

// ---------- 选中覆盖层 + 浮动工具条 ----------
const selected = render({ selectedGuid: 'i1' })
assert(selected.includes('#1677ff'), '选中项有蓝色描边 / 手柄')
assertEqual(count(selected, 'fill="#fff" stroke="#1677ff"'), 4, '选中覆盖层画 4 个角手柄')
assert(selected.includes('role="toolbar"') && selected.includes('向右复制') && selected.includes('整行均分'), '可编辑时显示浮动工具条')
assert(!render({ selectedGuid: 'i1', readOnly: true }).includes('role="toolbar"'), '只读时不显示浮动工具条')
assert(!render({ selectedGuid: 'i4' }).includes('role="toolbar"'), '没有占位几何（缺参数）的条目不显示浮动工具条')
// 工具条的位置：没多放按钮时和原来一样（按 180 px 宽居中，不超出画布）
const floatLeft = Math.max(4, Math.min(metrics.width - 190, metrics.ox + (15 + (byGuid('i1')[0].geometry?.centerX ?? 0)) * metrics.scale - 90))
assert(selected.includes(`left:${floatLeft}px`), '没多放按钮时浮动工具条的位置不变')
// 外层往工具条最前面多放的按钮（全屏看图里的「改价 / 打折」）：排在复制前面；不传、只读、没选中时都不出现
const priceButton = <button type="button">改价 / 打折</button>
const withExtra = render({ selectedGuid: 'i1', floatExtra: priceButton })
assert(withExtra.includes('改价 / 打折') && withExtra.indexOf('改价 / 打折') < withExtra.indexOf('向右复制'), '多放的按钮在工具条最前面')
assert(withExtra.includes('向右复制') && withExtra.includes('整行均分') && withExtra.includes('aria-label="删除"'), '多放按钮以后复制、均分、删除都还在')
assert(!selected.includes('改价 / 打折'), '不传就只有复制、均分、删除')
assert(!render({ selectedGuid: 'i1', readOnly: true, floatExtra: priceButton }).includes('改价 / 打折'), '只读时多放的按钮也不出现')
assert(!render({ floatExtra: priceButton }).includes('改价 / 打折'), '没选中商品时没有工具条，多放的按钮也不出现')
// 外层自己画悬停卡片时（全屏看图的编辑模式）：不弹浏览器自带提示；读屏名称、冲突标记、选中手柄都照旧
const noTip = render({ selectedGuid: 'i1', labels: { ...labels, hideItemTip: true } })
assert(!noTip.includes('<title>') && noTip.includes('aria-label="圆珠笔 10 支(XD0001202)'), '不弹自带提示时读屏名称保留')
assert(noTip.includes('#ff4d4f') && noTip.includes('>!</text>') && count(noTip, 'fill="#fff" stroke="#1677ff"') === 4, '不弹自带提示不等于看图模式：冲突照常标红，选中有手柄')
// 选中不改变商品的 DOM 顺序（否则浏览器会丢掉 pointer capture）：选中前后 data-item-guid 的出现顺序一致
const order = (markup: string) => [...markup.matchAll(/data-item-guid="([^"]+)"/g)].map((match) => match[1]).join(',')
assertEqual(order(selected), order(html), '选中不重排商品 DOM')
// 冲突项被放到后面画（红框不被盖住）
assert(order(html).indexOf('i3') > order(html).indexOf('i1'), '有冲突的商品后画')

// ---------- 落点幽灵 ----------
const ok = buildDropHint(ctx, placed, { xMm: 915 + 600, yMm: 301 }, { productCode: 'NOTE', hookModelGuid: 'H' })
assert(ok !== null, '能算出落点')
const ghostHtml = render({ externalHint: ok })
assert(ghostHtml.includes('✓ 可放置') && ghostHtml.includes('stroke-dasharray="4 3"'), '落点提示：气泡文字 + 虚线幽灵框')
const bad = buildDropHint(ctx, placed, { xMm: 15 + 25 * 4 + 5, yMm: 75 + 20 }, { productCode: 'PEN', hookModelGuid: 'H' })
assert(bad !== null && !bad.ok, '压在已有商品上不可放')
assert(render({ externalHint: bad, describeHint: () => ({ ok: false, line1: '✕ 不可放置' }) }).includes('✕ 不可放置'), '不可放置的气泡')

// ---------- 商品图开关 ----------
assertEqual(canvasImageTier(30, 1), 72, '方块 30 px → 72 档缩略图')
assertEqual(canvasImageTier(74, 2), 160, '高清屏按 2 倍像素取档：148 → 160')
assertEqual(canvasImageTier(500, 3), 320, '超过最大档取 320（像素密度最多按 2 倍算）')
assertEqual(CANVAS_IMAGE_MIN_PX, 28, '方块高度不足 28 px 不加载图片')
const cosImage = 'https://hb-1250000000.cos.ap-sydney.myqcloud.com/products/pen.jpg'
const withImages = { ...specRows, PEN: { ...specRows.PEN, productImage: cosImage } }
const imageOn = render({ specs: withImages, showImages: true })
assertEqual(count(imageOn, '<image'), 2, '开启商品图：圆珠笔出现 2 次 → 2 张图；笔记本没有图仍是色块')
assert(imageOn.includes(`${cosImage}?imageMogr2/thumbnail/160x160/format/webp`), '用 COS 缩略图（74 px 高的方块取 160 档）')
assert(count(imageOn, '<tspan') < count(html, '<tspan'), '显示商品图时名称收起（读屏标题里仍有名称）')
assert(imageOn.includes('圆珠笔 10 支(XD0001202)'), '悬浮 / 读屏标题保留名称')
assert(!render({ specs: withImages }).includes('<image'), '默认（不传）不显示商品图')
assert(!render({ specs: withImages, showImages: false }).includes('<image'), '关闭商品图：只画色块')
// 185 mm 高的圆珠笔在 25% 时约 46 px，仍显示；把高度换算成 < 28 px 的缩放不存在（最小 25%），所以用一个矮商品验证阈值
const shortSpecs = { ...specs, PEN: { ...specs.PEN, heightMm: 100 } }
const shortCtx: LayoutContext = { ...ctx, specs: shortSpecs }
assert(!render({ ctx: shortCtx, specs: withImages, showImages: true, zoom: 25 }).includes('<image'), '方块太小（100 mm × 25% = 25 px）退回色块')

// ---------- 校对过的图片：只画裁剪框里的商品，铺满包装框 ----------
const crop: ImageCrop = { x: 0.25, y: 0.1, width: 0.4, height: 0.8, naturalWidth: 1000, naturalHeight: 1000, rotation: 0 }
const penImage = (patch: Partial<DisplayImage> = {}) => new Map<string, DisplayImage>([['PEN', { url: cosImage, dedicated: false, state: 'confirmed', crop, version: '1700000000', ...patch }]])
const shown = { specs: withImages, showImages: true }
/** 一件商品的那段 SVG。 */
const itemMarkup = (markup: string, guid: string) => markup.split('data-item-guid="').find((part) => part.startsWith(`${guid}"`)) ?? ''

const croppedOn = render({ ...shown, displayImages: penImage(), selectedGuid: 'i2' })
const pen1 = itemMarkup(croppedOn, 'i1')
assert(pen1.includes(`${cosImage}?imageMogr2/cut/400x800x250x100/thumbnail/80x/format/webp&amp;v=1700000000`), '只取商品那一块；看不见（静态渲染量不出位置）时取最小档')
assert(/<rect [^>]*fill="transparent" stroke="none"/.test(pen1) && pen1.indexOf('fill="transparent"') < pen1.indexOf('<image'), '不衬白底、不描边；透明的包装框还在，点击和悬停靠它')
assert(!pen1.includes('stroke="#999"') && itemMarkup(imageOn, 'i1').includes('stroke="#999"'), '裁剪图上本来就有吊孔，不再画吊孔标记')
assert(pen1.includes('1202·×9') && pen1.includes('stroke="#d9d9d9"') && !pen1.includes('opacity="0.82"'), '货号是贴在底部的小标签，不是整条白底')
const pen3 = itemMarkup(croppedOn, 'i3')
assert(pen3.lastIndexOf('stroke="#ff4d4f"') > pen3.indexOf('<image'), '冲突的红框画在图上面，不会被图盖住')
const selectedPen = itemMarkup(render({ ...shown, displayImages: penImage(), selectedGuid: 'i1' }), 'i1')
assert(selectedPen.indexOf('stroke="#1677ff"') > selectedPen.indexOf('<image'), '选中的蓝框也画在图上面')
assert(render({ ...shown, displayImages: penImage({ url: 'https://supplier.example/pen.jpg', version: null }) }).includes('overflow="hidden"><image'), '外链图存储桶裁不了，在页面里裁')
assertEqual(render({ ...shown, displayImages: penImage({ state: 'pending', crop: null, version: null }) }), imageOn, '没校对的商品和原来画得一模一样')
const replaced = render({ ...shown, displayImages: penImage({ url: `${cosImage}-new.jpg`, dedicated: true, state: 'pending', crop: null }) })
assert(replaced.includes(`${cosImage}-new.jpg?imageMogr2/thumbnail/160x160/format/webp&amp;v=1700000000`), '换了陈列专用图、还没校对：显示新图，地址带版本号')
assert(!render({ specs: withImages, displayImages: penImage() }).includes('<image'), '关掉商品图时裁剪图也不画')

// ---------- 实景画法 ----------
const realistic = { ...shown, displayImages: penImage(), realistic: true, plain: true, readOnly: true, zoom: 150 }
const real = render(realistic)
const shadowId = real.match(/<filter id="([^"]+)"/)?.[1]
assert(shadowId && count(real, `<g filter="url(#${shadowId})">`) === 2, '两支校对过的圆珠笔带阴影')
assert(!itemMarkup(real, 'i2').includes('filter='), '没校对的商品是整张图或色块，不加阴影')
assert(!croppedOn.includes('<filter') && !croppedOn.includes('filter='), '平时的画法没有阴影')
assert(real.includes('>XD0001202</text>') && real.includes('>XD0001211</text>') && !real.includes('1202·×9'), '完整货号印在价签上，不压住商品')
assert(!croppedOn.includes('>XD0001202</text>'), '平时价签上只有价格')
const realNoCodes = render({ ...realistic, showCodes: false })
assert(realNoCodes.includes('$3.50') && !realNoCodes.includes('>XD0001202</text>') && !realNoCodes.includes('1202·×9'), '关掉货号：价签只印价格')
assert(render({ ...realistic, showTags: false }).includes('1202·×9'), '关掉价签：货号退回商品底部')
const smallReal = render({ ...realistic, zoom: 40 })
assert(!smallReal.includes('>XD0001202</text>') && !smallReal.includes('1202·×9') && smallReal.includes('$3.50'), '价签太小印不下货号：只印价格，也不改贴到商品上')

// ---------- 100% 以上字号跟着放大 ----------
// 价签字号：100% 时到上限 12；200% 时上限放宽到 24（26 mm 高的价签放得下），不会越放大字显得越小
assert(render({ zoom: 100 }).includes('font-size="12"') && !render({ zoom: 100 }).includes('font-size="24"'), '100% 时价签字号上限 12')
assert(render({ zoom: 200 }).includes('font-size="24"'), '200% 时价签字号上限跟着翻倍')

// ---------- 货号标签不能比包装宽 ----------
// 圆珠笔 90 mm 在 40% 时 36 px 宽：「1202·×9」7 个字符按包装宽度缩到 (36−3)/(7×0.6) = 7.86 px
const footFonts = [...html.matchAll(/font-size="([\d.]+)"[^>]*font-family="Menlo[^>]*>1202·×9</g)].map((match) => Number(match[1]))
assert(footFonts.length === 2 && footFonts.every((size) => size * 0.6 * 7 <= 36), '窄包装上的货号标签缩小到放得下')
const thinSpecs = { ...specs, PEN: { ...specs.PEN, widthMm: 40 } }
assert(!render({ ctx: { ...ctx, specs: thinSpecs } }).includes('1202·×9'), '包装只有 16 px 宽时字号小于 6 px，不画货号')

// ---------- 货号开关与看图模式 ----------
assert(html.includes('1202·×9') && !render({ showCodes: false }).includes('1202·×9'), '「货号」开关：默认显示，关掉后不画')
const positioned = items.filter((entry) => entry.guid !== 'i4')
const plainHtml = render({ plain: true, readOnly: true, items: positioned, selectedGuid: 'i1' })
assert(render({ items: positioned }).includes('#ff4d4f') && !plainHtml.includes('#ff4d4f') && !plainHtml.includes('>!</text>'), '看图模式不标冲突（i3 越界也不标红）')
assert(!plainHtml.includes('<title>') && plainHtml.includes('aria-label="圆珠笔 10 支(XD0001202)'), '看图模式不弹浏览器自带提示，读屏名称保留')
assert(plainHtml.includes('stroke="#1677ff"') && count(plainHtml, 'fill="#fff" stroke="#1677ff"') === 0, '看图模式选中只有蓝框，没有手柄')
assert(plainHtml.includes('节 2 · 900 mm') && !render({ plain: true, ctx: { ...ctx, bayCount: 1 }, items: [items[0]] }).includes('节 1 · 900 mm'), '看图模式只有一节时不写节标题')

// ---------- 销量排名徽章：TOP 10% / TOP 20% / TOP 30%（销量排在本方案商品的前百分之几） ----------
assert(!html.includes('data-rank-tier'), '不传销量排名时不画徽章（历史版本预览不受影响）')
// 方案里 40 个商品：圆珠笔（i1、i3）第 1 名是前 10%，笔记本（i2）第 6 名是前 20%，缺参数的 i4 第 11 名是前 30%
const salesRanks = new Map<string, SalesRank>([
  ['PEN', { rank: 1, total: 40, tier: 10, note: '本方案 40 个商品里销量第 1 名（前 10%）' }],
  ['NOTE', { rank: 6, total: 40, tier: 20, note: '本方案 40 个商品里销量第 6 名（前 20%）' }],
  ['GHOST', { rank: 11, total: 40, tier: 30, note: '本方案 40 个商品里销量第 11 名（前 30%）' }],
])
/** 一件商品的包装框和它的排名徽章：位置大小、底色、上面的字。 */
const rankBadge = (markup: string, guid: string) => {
  const part = itemMarkup(markup, guid)
  const box = part.match(/<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)" rx="1.5"/)
  const badge = part.match(/<g pointer-events="none" data-rank-tier="(\d+)"><rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)" rx="([\d.]+)" fill="(#[0-9a-f]{6})" stroke="#fff" stroke-width="1"><\/rect>(?:<text [^>]*font-size="([\d.]+)"[^>]*fill="(#[0-9a-f]{3,6})">([^<]*)<\/text>)?<\/g>/)
  if (!box || !badge) return null
  const [x, y, w, h] = box.slice(1, 5).map(Number)
  return {
    tier: Number(badge[1]),
    // 相对包装左上角的位置
    dx: Number(badge[2]) - x,
    dy: Number(badge[3]) - y,
    w: Number(badge[4]),
    h: Number(badge[5]),
    rx: Number(badge[6]),
    fill: badge[7],
    font: badge[8] === undefined ? null : Number(badge[8]),
    textFill: badge[9] ?? null,
    text: badge[10] ?? '',
    boxW: w,
    boxH: h,
  }
}
const near = (actual: number, expected: number) => Math.abs(actual - expected) < 1e-6

const ranked = render({ salesRanks })
assertEqual(count(ranked, 'data-rank-tier="10"'), 2, '圆珠笔挂了两处：两个前 10% 的徽章')
assertEqual(count(ranked, 'data-rank-tier="20"'), 1, '笔记本一个前 20% 的徽章')
assertEqual(count(ranked, 'data-rank-tier="30"'), 1, '缺参数的商品照样标（它也卖出过）')
// 三档三种颜色：紫、青、橄榄绿，白字
assertEqual(count(ranked, 'fill="#722ed1" stroke="#fff"'), 2, '前 10% 紫底白边')
assertEqual(count(ranked, 'fill="#007a85" stroke="#fff"'), 1, '前 20% 青底')
assertEqual(count(ranked, 'fill="#5b7a00" stroke="#fff"'), 1, '前 30% 橄榄绿底')
// 40% 时字号 7：「TOP 10%」要 7 × 5 + 6 = 41 px，36 px 宽的圆珠笔、44 px 宽的笔记本都放不下，只写「10%」「20%」（7 × 2.5 + 6 = 23.5 px）。
// 百分号不省：光写「10」会被当成第 10 名
assertEqual(count(ranked, '>10%</text>'), 2, '40% 时圆珠笔写「10%」')
assertEqual(count(ranked, '>20%</text>'), 1, '40% 时笔记本写「20%」')
assert(!ranked.includes('>TOP '), '40% 时放不下「TOP」')
const pen1Badge = rankBadge(ranked, 'i1')
assert(pen1Badge !== null, 'i1 有徽章')
assertEqual(pen1Badge.text, '10%', 'i1 徽章上的字')
assertEqual(pen1Badge.font, 7, '字号不小于 7')
assertEqual(pen1Badge.textFill, '#fff', '白字')
assert(near(pen1Badge.dx, 2) && near(pen1Badge.dy, 2), `徽章在包装左上角里面 2 px（实际 ${pen1Badge.dx}, ${pen1Badge.dy}）`)
assert(near(pen1Badge.w, 23.5) && near(pen1Badge.h, 11) && near(pen1Badge.rx, 5.5), '圆角色块：高 7 + 4 = 11，两头是半圆')
assert(pen1Badge.dx + pen1Badge.w <= pen1Badge.boxW - 2 + 1e-6, '徽章不冒出包装右边')
// 缺参数的商品按 60 mm 宽画（40% 时 24 px），连「30%」也放不下：只画色点
const ghostBadge = rankBadge(ranked, 'i4')
assert(ghostBadge !== null && ghostBadge.text === '' && near(ghostBadge.w, 8) && ghostBadge.fill === '#5b7a00', '缺参数的商品：橄榄绿色点')
// 放得下就写全：70% 时字号 10，圆珠笔 63 px 宽，「TOP 10%」（10 × 5 + 6 = 56 px）放得下
const rankedWide = render({ salesRanks, zoom: 70 })
const widePen = rankBadge(rankedWide, 'i1')
assert(widePen !== null && widePen.text === 'TOP 10%' && widePen.font === 10, `70% 时写「TOP 10%」（实际 ${widePen?.text}）`)
assert(near(widePen.w, 56) && near(widePen.h, 14) && near(widePen.rx, 7), '写全时徽章宽 56、高 14')
assert(widePen.dx + widePen.w <= widePen.boxW - 2 + 1e-6, '写全时也不冒出包装右边')
assertEqual(count(rankedWide, '>TOP 10%</text>'), 2, '两处圆珠笔都写「TOP 10%」')
assertEqual(count(rankedWide, '>TOP 20%</text>'), 1, '笔记本写「TOP 20%」')
assertEqual(rankBadge(rankedWide, 'i4')?.text, '30%', '缺参数的商品 70% 时 42 px 宽：写「30%」')
// 徽章画在价签后面（压在价签上面），不挡指针
const pen1Ranked = itemMarkup(ranked, 'i1')
assert(pen1Ranked.indexOf('data-rank-tier') > pen1Ranked.indexOf('$3.50'), '徽章画在价签之后')
// 颜色不是唯一的表达方式：第几名、前百分之几写进悬浮提示和读屏名称
assertEqual(count(ranked, '圆珠笔 10 支(XD0001202) 每钩 9 | 本方案 40 个商品里销量第 1 名（前 10%）'), 2, 'i1：悬浮提示 + 读屏名称各一份')
assertEqual(count(ranked, '冲突:OUT_OF_BOARD | 本方案 40 个商品里销量第 1 名（前 10%）'), 2, 'i3 有冲突：名次接在冲突说明后面')
assert(/data-item-guid="i2"[^>]*aria-label="[^"]* \| 本方案 40 个商品里销量第 6 名（前 20%）"/.test(ranked), '笔记本的读屏名称带名次')
// 和下架 / 销量一起：状态、销量在前，名次在后
const rankedTagged = render({ salesRanks, tagDisplays })
assertEqual(count(rankedTagged, '每钩 9 | 下架 | 销量 1280 件 | 本方案 40 个商品里销量第 1 名（前 10%）'), 2, '价签说明在前，名次在后')
assertEqual(count(rankedTagged, 'fill="#cf1322" stroke="#a8071a"'), 2, '下架的红底不受徽章影响')
assertEqual(count(rankedTagged, 'data-rank-tier="10"'), 2, '下架的商品也标排名（卖得好却下架了，正要看见）')
// 徽章和价签开关无关
const rankedNoTags = render({ salesRanks, showTags: false })
assertEqual(count(rankedNoTags, 'data-rank-tier='), 4, '关掉价签：徽章还在')
assert(!rankedNoTags.includes('$3.50'), '关掉价签：价格不画')
// 再窄只画色点：25% 时圆珠笔 22.5 px 宽，连「10%」（要 23.5 + 两边各 2）也放不下。这里圆珠笔显示商品图（包装上不写名称）
const rankedSmall = render({ salesRanks, zoom: 25, ...shown })
const smallPen = rankBadge(rankedSmall, 'i1')
assert(smallPen !== null, '25% 时徽章还在')
assertEqual(smallPen.text, '', '放不下「10%」：只画色点')
assert(near(smallPen.w, 8) && near(smallPen.h, 8) && near(smallPen.rx, 4), '色点是 8 px 的圆')
assertEqual(smallPen.fill, '#722ed1', '色点的颜色就是这一档的颜色')
assert(['i1', 'i2', 'i3', 'i4'].every((guid) => rankBadge(rankedSmall, guid)?.text === ''), '25% 时四个徽章都只画色点：缩到一屏几节也分得出三档')
assertEqual(rankBadge(rankedSmall, 'i2')?.fill, '#007a85', '笔记本的色点是前 20% 的颜色')
// 包装本身窄也一样：圆珠笔改成 40 mm 宽，40% 时 16 px
const rankedThin = rankBadge(render({ salesRanks, ctx: { ...ctx, specs: thinSpecs } }), 'i1')
assert(rankedThin !== null, '16 px 宽的包装也有标记')
assertEqual(rankedThin.text, '', '放不下字：只画色点')
assert(near(rankedThin.w, 8) && near(rankedThin.h, 8) && near(rankedThin.rx, 4), '色点是 8 px 的圆')
assertEqual(rankedThin.fill, '#722ed1', '色点的颜色就是这一档的颜色')
assert(rankedThin.dx + rankedThin.w <= rankedThin.boxW - 2 + 1e-6, '色点不冒出包装')
// 包装太矮（徽章会盖掉一半以上）：也只画色点。圆珠笔改成 50 mm 高，40% 时 20 px，不到徽章高 11 的两倍
const rankedShort = rankBadge(render({ salesRanks, ctx: { ...ctx, specs: { ...specs, PEN: { ...specs.PEN, heightMm: 50 } } } }), 'i1')
assert(rankedShort !== null && rankedShort.text === '' && near(rankedShort.h, 8), '矮包装只画色点，不盖住商品')
// 没有商品图时包装正中写着名称：带字的徽章会压住名称第一行，只画色点（名称比徽章上的字要紧，名次在悬浮提示里）。
// 圆珠笔改成 100 mm 高（40% 时 40 px）：显示商品图时包装上不写名称，照常写「10%」；不显示商品图时名称顶到了徽章的位置
const squatArgs = { salesRanks, ctx: shortCtx, items: positioned, placed: buildPlaced(shortCtx, positioned) }
const squatShown = render({ ...squatArgs, ...shown })
assert(itemMarkup(squatShown, 'i1').includes('<image'), '40 px 高的圆珠笔显示商品图')
assertEqual(rankBadge(squatShown, 'i1')?.text, '10%', '显示商品图：照常写字')
const squatNamed = rankBadge(render(squatArgs), 'i1')
assert(squatNamed !== null && squatNamed.text === '' && near(squatNamed.w, 8) && near(squatNamed.h, 8), `不显示商品图、名称顶到了徽章的位置：只画色点（实际 ${squatNamed?.text}）`)
assertEqual(squatNamed.fill, '#722ed1', '色点的颜色还是这一档的')
assertEqual(pen1Badge.text, '10%', '185 mm 高的圆珠笔名称在包装中间、离徽章够远：照常写字')
// 放大到 200%：字号跟着放大到 20，徽章 20 × 5 + 6 = 106 宽、24 高
const rankedBig = rankBadge(render({ salesRanks, zoom: 200 }), 'i1')
assert(rankedBig !== null && rankedBig.text === 'TOP 10%' && rankedBig.font === 20, '200% 时字号上限跟着翻倍')
assert(near(rankedBig.w, 106) && near(rankedBig.h, 24), '200% 时徽章跟着放大')
// 价签压在包装顶边上、正好挡在徽章的位置：徽章挪到价签下面。
// 价签底边高于挂货臂 0 mm → 价签底比包装顶低 10 mm（40% 时 4 px），徽章从包装顶下 2 px 挪到价签底下 2 px（= 6 px）
const lowTagCtx: LayoutContext = { ...ctx, hooks: { H: { ...hook, tagBottomAboveArmMm: 0 } } }
const lowTag = render({ salesRanks, ctx: lowTagCtx, items: positioned, placed: buildPlaced(lowTagCtx, positioned) })
const lowTagBadge = rankBadge(lowTag, 'i1')
assert(lowTagBadge !== null && near(lowTagBadge.dy, 6), `价签挡住时徽章挪到价签下面（实际 ${lowTagBadge?.dy}）`)
assert(near(lowTagBadge.dx, 2) && lowTagBadge.text === '10%', '左右位置不变，字照写')
// 关掉价签就没有东西挡：回到左上角
const lowTagHidden = rankBadge(render({ salesRanks, ctx: lowTagCtx, items: positioned, placed: buildPlaced(lowTagCtx, positioned), showTags: false }), 'i1')
assert(lowTagHidden !== null && near(lowTagHidden.dy, 2), '关掉价签：徽章回到左上角')
// 挪到价签下面以后才碰到名称：也退成色点（色点同样被价签挡着，留在价签下面）。
// 圆珠笔改成 135 mm 高（40% 时 54 px）、不显示商品图：名称两行，第一行顶边在包装顶下约 15.9 px。
// 徽章在左上角时底边在 13 px，碰不到；被价签挤下去以后底边在 17 px，碰到了
const midSpecs = { ...specs, PEN: { ...specs.PEN, heightMm: 135 } }
const midCtx: LayoutContext = { ...ctx, specs: midSpecs }
const midLowCtx: LayoutContext = { ...lowTagCtx, specs: midSpecs }
const midBadge = rankBadge(render({ salesRanks, ctx: midCtx, items: positioned, placed: buildPlaced(midCtx, positioned) }), 'i1')
assert(midBadge !== null && midBadge.text === '10%' && near(midBadge.dy, 2), `价签没挡着：徽章在左上角，离名称够远，照常写字（实际 ${midBadge?.text} @ ${midBadge?.dy}）`)
const midLowBadge = rankBadge(render({ salesRanks, ctx: midLowCtx, items: positioned, placed: buildPlaced(midLowCtx, positioned) }), 'i1')
assert(midLowBadge !== null && midLowBadge.text === '' && near(midLowBadge.h, 8), `挤到价签下面会压住名称：退成色点（实际 ${midLowBadge?.text} 高 ${midLowBadge?.h}）`)
assert(near(midLowBadge.dy, 6) && near(midLowBadge.dx, 2), `色点留在价签下面（实际 ${midLowBadge.dy}）`)
// 左上角有「参数已变」徽标（半径 7）：徽章往右让开 7 px；70% 时 63 px 宽的圆珠笔就放不下「TOP 10%」了（9 + 56 + 2 > 63），改写「10%」
const changedItems = [{ ...items[0], specChanged: true }, items[1]]
const changed = render({ salesRanks, zoom: 70, items: changedItems, placed: buildPlaced(ctx, changedItems) })
const changedBadge = rankBadge(changed, 'i1')
assert(changed.includes('>↻</text>'), '参数已变的徽标在')
assert(changedBadge !== null && near(changedBadge.dx, 9), '徽章让开「参数已变」徽标')
assertEqual(changedBadge.text, '10%', '让开以后放不下「TOP 10%」：只写「10%」，不冒出包装')
assert(near(changedBadge.w, 31), '「10%」的徽章宽 10 × 2.5 + 6 = 31')
assert(changedBadge.dx + changedBadge.w <= changedBadge.boxW - 2 + 1e-6, '让开以后也不冒出包装右边')
// 看图模式（全屏）：徽章照画，不弹浏览器自带提示，读屏名称里有名次；看图模式不画「参数已变」徽标，徽章也不用让
const rankedPlain = render({ salesRanks, zoom: 70, plain: true, readOnly: true, items: changedItems, placed: buildPlaced(ctx, changedItems) })
assertEqual(count(rankedPlain, 'data-rank-tier='), 2, '看图模式同样有徽章')
assert(!rankedPlain.includes('<title>') && rankedPlain.includes(' | 本方案 40 个商品里销量第 1 名（前 10%）"'), '看图模式：名次只进读屏名称')
const plainBadge = rankBadge(rankedPlain, 'i1')
assert(plainBadge !== null && near(plainBadge.dx, 2) && plainBadge.text === 'TOP 10%', '看图模式不画「参数已变」，徽章不用让')
// 徽章不改变商品的 DOM 顺序（否则拖动时浏览器会丢掉 pointer capture）
assertEqual(order(ranked), order(html), '加了徽章不重排商品 DOM')

// ---------- 预览框 / 对调插入预览 ----------
const batchBoxes = render({ previewBoxes: [{ key: 'b1', bayIndex: 1, leftMm: 400, topMm: 400, widthMm: 90, heightMm: 185, tone: 'ghost' }] })
assert(batchBoxes.includes('stroke-dasharray="5 3"') && batchBoxes.includes('fill="#f6ffed"'), '多选落点预览：绿色虚线框')
// 从商品库拖笔记本压到 i1 上：新商品一律插入，i1 后移
// 指针在第 1 节板面 x = 100（第 4 列附近）、第 3 行：笔记本占位 57.5～167.5，压住 i1（圆珠笔 92.5～182.5）
const insertHint = buildDropHint(ctx, placed, { xMm: 15 + 100, yMm: 75 }, { productCode: 'NOTE', hookModelGuid: 'H' })
assert(insertHint !== null && insertHint.bayIndex === 1, '能算出拖入落点')
const insertPlan = planDragArrange({
  ctx,
  items,
  hint: insertHint,
  dragged: createDesignerItem({ guid: DROP_CANDIDATE_GUID, productCode: 'NOTE', hookModelGuid: 'H', bayIndex: insertHint.bayIndex, holeCol: insertHint.holeCol, holeRow: insertHint.holeRow }),
  isNew: true,
})
assertEqual(insertPlan.kind, 'insert', '新商品压住 i1：插入')
let describedPlan: ArrangePlan | null = null
const insertHtml = render({
  externalHint: insertHint,
  externalPlan: insertPlan,
  describeHint: (_hint, plan) => {
    describedPlan = plan
    return { ok: true, line1: '↦ 插入', line2: '后移 1 个' }
  },
})
assertEqual((describedPlan as ArrangePlan | null)?.kind, 'insert', '提示文案拿到重排结果')
assert(insertHtml.includes('↦ 插入') && insertHtml.includes('fill="#e6f4ff"'), '被后移的商品在新位置画蓝色虚线框')
assert(insertHtml.includes('width="3"') && insertHtml.includes('fill="#1677ff"'), '插入点画蓝色竖线')
assert(/data-item-guid="i1"[^>]*opacity="0.4"|opacity="0.4"[^>]*data-item-guid="i1"/.test(insertHtml), '被挪动的 i1 原位置淡化')

// ---------- 没有货架 ----------
const empty = render({ ctx: null, items: [], placed: [] })
assert(empty.includes('没有货架') && !empty.includes('<svg'), '货架型号缺失时显示说明文字而不是画空画布')

// ---------- 英文名 ----------
assert(render({ language: 'en' }).includes('Ballpoint Pen 10pk(XD0001202)'), '英文界面优先英文名，没有英文名回退中文名')
assert(render({ language: 'en' }).includes('笔记本 A6(XD0001211)'), '没有英文名时回退中文名')

// ---------- 批 3：打印（PDF）模式 ----------
const pm = printMetrics(shelf, 2, 0.5)
assertEqual(pm.ox, 36, '打印版左留白 36（标尺 + 行号栏）')
assertEqual(pm.oy, 44, '打印版上留白 44（标尺 + 节标题）')
assertEqual(pm.width, 36 + 1800 * 0.5 + 10, '打印版宽 = 左留白 + 两节 + 右留白 10')
assertEqual(pm.height, 44 + 1200 * 0.5 + 10, '打印版高')

const printNumbers = new Map([['i1', 1], ['i2', 2], ['i3', 3], ['i4', 4]])
const printNames = (info: ProductSpecListItemDto | undefined, code: string) => ({ primary: info?.productName ?? code, secondary: info?.englishName ?? null })
function renderPrint(overrides: Partial<Parameters<typeof BoardPrintSvg>[0]> = {}) {
  return renderToStaticMarkup(
    <BoardPrintSvg
      ctx={ctx}
      items={items}
      specs={specRows}
      conflictsByGuid={conflictsByGuid}
      numbers={printNumbers}
      bayFrom={1}
      bayTo={2}
      scale={0.5}
      options={{ bubbles: true, prices: true, coords: true }}
      images={new Map()}
      lang="zh"
      nameOf={printNames}
      labels={{ bayTitle: (bay, width) => `节 ${bay} · ${width} mm`, base: '底板 · 深 300 mm' }}
      rowLabel={(row) => row}
      {...overrides}
    />,
  )
}
const printHtml = renderPrint()
assert(printHtml.includes('<svg') && printHtml.includes('font-family='), '打印版是带字体的 SVG')
for (const forbidden of ['data-item-guid', 'role="button"', 'tabindex', 'class="planogram-designer', 'aria-label', 'aria-pressed']) assert(!printHtml.includes(forbidden), `打印版没有交互属性 / 设计器类名：${forbidden}`)
assert(!printHtml.includes('#1677ff" stroke-width') && !printHtml.includes('stroke="#1677ff"'), '没有选中手柄')
assertEqual(count(printHtml, 'r="6.5" fill="#1f1f1f"'), 4, '序号气泡：每个商品一个（含有冲突的）')
for (const n of [1, 2, 3, 4]) assert(printHtml.includes(`>${n}</text>`), `气泡序号 ${n}`)
// 货号从全到短：放得下就印完整货号，窄了先省「× 件数」，再窄才印末四位
assertEqual(count(printHtml, '>XD0001202</text>'), 2, '45 px 宽的包装：印完整货号')
assertEqual(count(renderPrint({ scale: 0.4 }), '>1202 ×9</text>'), 2, '36 px 宽：末四位 × 件数')
assertEqual(count(renderPrint({ scale: 0.3 }), '>1202</text>'), 2, '27 px 宽：只印末四位')
const printLarge = renderPrint({ scale: 1 })
assertEqual(count(printLarge, '>XD0001202 ×9</text>'), 2, '放大图：完整货号 × 件数，印在价签上')
assert(printHtml.includes('$3.50') && printHtml.includes('$2.50'), '价签价格')
assert(count(printHtml, '#ff4d4f') >= 2, '冲突商品在打印版里仍标红')
assert(printHtml.includes('fill="#1677ff"'), '孔位列号 / 行号（蓝色）')
assert(printHtml.includes('>6</text>') && printHtml.includes('>31</text>'), '列号每 5 列一个：1、6、…、31')
assert(!renderPrint({ options: { bubbles: false, prices: true, coords: true } }).includes('r="6.5" fill="#1f1f1f"'), '关闭气泡')
const printNoPrice = renderPrint({ options: { bubbles: true, prices: false, coords: true } })
assert(!printNoPrice.includes('$3.50') && printNoPrice.includes('stroke="#8c8c8c"'), '关闭价格：价签框仍在，价格不印')
assert(!renderPrint({ options: { bubbles: true, prices: true, coords: false } }).includes('fill="#1677ff"'), '关闭孔位列 / 行号')
// 行号起算 = 自底板：显示行号倒着数（标签每 5 行：显示 1、6、11…）
const fromBase = renderPrint({ rowLabel: (row) => 41 - row + 1 })
assert(fromBase.includes('>41</text>') === false || fromBase.includes('>36</text>'), '自底板起算时行号标签按倒数')
// 实拍图：只画有图的商品，data URL 直接嵌入
const printImage = (picture: Partial<ItemPicture> = {}) => new Map<string, ItemPicture>([['PEN', { href: 'data:image/png;base64,AAAA', whole: true, crop: null, ...picture }]])
const printImages = renderPrint({ images: printImage() })
assertEqual(count(printImages, '<image'), 2, '圆珠笔出现 2 次（i1、i3）→ 2 张图；其它商品没有图不画')
assert(printImages.includes('href="data:image/png;base64,AAAA"'), '图片以 data URL 嵌入')
const printCropped = renderPrint({ images: printImage({ whole: false, crop }) })
assertEqual(count(printCropped, 'preserveAspectRatio="none"'), 2, '裁剪图铺满包装框')
for (const [name, markup] of [['没裁剪的照片', printImages], ['裁剪图', printCropped]] as const) {
  assertEqual(count(markup, 'stroke="#bfbfbf" stroke-width="0.6"'), 1, `${name}：外面描一圈浅灰边，白包装才看得出多大（i3 有冲突，仍描红）`)
  assertEqual(count(markup, 'stroke="#999"'), count(printHtml, 'stroke="#999"') - 2, `${name}：不画吊孔标记，其它商品照旧`)
  assert(!markup.includes('>圆珠笔') && printHtml.includes('>圆珠笔') && markup.includes('>笔记本'), `${name}：不把名称压在照片上，没有照片的照写`)
  assertEqual(count(markup, '>XD0001202</text>'), 0, `${name}：标了序号就不再贴货号，按序号去清单里查`)
}
assertEqual(count(renderPrint({ images: printImage(), options: { bubbles: false, prices: true, coords: true } }), '>XD0001202 ×9</text>'), 2, '不标序号时，照片上要有货号才认得出')
assertEqual(count(renderPrint({ images: printImage({ crop }) }), 'overflow="hidden"'), 2, '拿到的是原图时在页面里裁')
// 只画本页的节：第 2 节单独一页
const bay2 = renderPrint({ bayFrom: 2, bayTo: 2 })
assert(bay2.includes('节 2 · 900 mm') && !bay2.includes('节 1 · 900 mm'), '只画第 2 节的标题')
assertEqual(count(bay2, 'r="6.5" fill="#1f1f1f"'), 1, '第 2 节只有 i2 一个气泡')
assert(bay2.includes('>900</text>') && bay2.includes('>1200</text>') && bay2.includes('>1800</text>'), '标尺显示整体坐标：第 2 节页从 900 起、到 1800')
assert(bay2.includes(`width="${36 + 900 * 0.5 + 10}"`), '单节页 SVG 宽度只含 1 节')
// 打印用的条目视图与设计器同一个函数：显示名 / 价格 / 冲突一致
const views = buildItemViews({ ctx, items, specs: specRows, conflictsByGuid, conflictText: (conflict) => conflict.code, nameOf: printNames })
assertEqual(views.length, 4, '4 个条目都有视图')
assertEqual(views[0].name, '圆珠笔 10 支', '主显示名')
assertEqual(views[0].secondaryName, 'Ballpoint Pen 10pk', '双语时的第二行')
assertEqual(views[0].qty, 9, '每钩挂数与设计器一致（建议值 ⌊180 ÷ 20⌋）')
assert(views[2].hasError && views[3].hasError, '越界 / 缺参数条目 hasError')

// ---------- 层板：层板本身 + 摆在层板 / 底板上的商品 ----------
// 方案里没有层板时，层板这一层什么都不输出（上面所有用例都是这样）
assert(!html.includes('data-deck-key') && !html.includes('fill="#e0e0e0"') && !printHtml.includes('fill="#e0e0e0"'), '没有层板的方案：画布和打印版都不多出任何元素')

const deckItem = (guid: string, productCode: string, bayIndex: number, order: number, row: number, perFacingQty?: number): DesignerItem =>
  createDesignerItem({ guid, productCode, hookModelGuid: '', itemType: 2, bayIndex, holeCol: order, holeRow: row, perHookQty: perFacingQty })
// 第 1 节第 20 行有一块 30 mm 厚的层板：上表面 = 25 + 19 × 25 = 500，下表面 = 530
const deckCtx: LayoutContext = { ...ctx, decks: [{ bayIndex: 1, holeRow: 20, thicknessMm: 30 }] }
// d1 / d2 挨着摆在层板上；d3 摆在第 2 节底板上，一个面位 3 件；d4 所在的第 30 行没有层板（DECK_MISSING）
const deckItems = [deckItem('d1', 'PEN', 1, 1, 20), deckItem('d2', 'NOTE', 1, 2, 20), deckItem('d3', 'PEN', 2, 1, 0, 3), deckItem('d4', 'NOTE', 1, 1, 30)]
const deckPlaced = buildPlaced(deckCtx, deckItems)
const deckConflicts = conflictsByItem(validateLayout(deckCtx, deckItems).conflicts)
assertEqual([...deckConflicts.keys()].join(','), 'd4', '只有 d4 有冲突')
assertEqual(deckConflicts.get('d4')?.[0]?.code, 'DECK_MISSING', 'd4 所在的行没有层板')
const deckArgs = { ctx: deckCtx, items: deckItems, placed: deckPlaced, conflictsByGuid: deckConflicts }

// 条目视图：位置用引擎排好的那一份（从左到右挨着排，底边落在支撑面上）
const deckViews = buildItemViews({ ctx: deckCtx, items: deckItems, specs: specRows, conflictsByGuid: deckConflicts, conflictText: (conflict) => conflict.code, nameOf: printNames })
const deckView = (guid: string) => {
  const view = deckViews.find((candidate) => candidate.item.guid === guid)
  assert(view, `${guid} 有条目视图`)
  return view
}
assertEqual(deckViews.length, 4, '4 个层板商品都有视图（没有层板托着的也画出来）')
assert(deckViews.every((view) => view.onDeck && view.holeSpanX === 0), '层板商品不用挂钩：没有孔点')
assertEqual(`${deckView('d1').geometry.left},${deckView('d1').geometry.right},${deckView('d1').geometry.productTop},${deckView('d1').geometry.bottom}`, '10,100,315,500', 'd1：离左边一个间距，底边在层板上表面')
assertEqual(`${deckView('d2').geometry.left},${deckView('d2').geometry.right},${deckView('d2').geometry.productTop}`, '110,220,345', 'd2：挨着 d1，中间隔一个间距')
assertEqual(deckView('d3').geometry.bottom, 1050, 'd3 在底板上：底边 = 板面高')
assertEqual(`${deckView('d1').qty},${deckView('d3').qty}`, '1,3', '件数 = 每面位件数（不填按 1）')
// 价签贴在托着它的那块板的前沿：最大 80 × 26（和挂钩的价签架同宽，A3 打印才印得出价格），离板的上沿 2 mm；没有板托着就不画
assertEqual(JSON.stringify(deckView('d1').tag), JSON.stringify({ widthMm: 80, heightMm: 26, topMm: 502 }), '层板商品的价签贴在层板前沿')
assert(deckViews.every((view) => !view.tag || view.tag.widthMm <= view.geometry.right - view.geometry.left), '价签不比包装宽：相邻商品的价签不会叠在一起')
assertEqual(deckView('d3').tag?.topMm, 1052, '底板上的商品：价签贴在底板前沿')
assert(deckView('d4').tag === null && deckView('d4').hasError, '没有层板托着：不画价签，标红')
assertEqual(`${deckView('d4').geometry.left},${deckView('d4').geometry.bottom}`, '10,750', '没有层板托着的商品画在它那一行孔的高度上（25 + 29 × 25），仍然看得见、点得到')

// 可编辑：层板是可以选中、上下拖的按钮
const deckLabels: BoardCanvasLabels = { ...labels, itemTitle: ({ code, onDeck, col, row }) => `${onDeck ? '层板' : '挂钩'}:${code}:${row}:${col}` }
const deckHtml = render({ ...deckArgs, onSelectDeck: noop })
assertEqual(count(deckHtml, 'data-deck-key='), 1, '一块层板一个可点的图形')
assert(deckHtml.includes('data-deck-key="1:20"') && deckHtml.includes('class="planogram-designer-deck"'), '层板带节:行的标识和专用的鼠标样式')
// 40% 缩放：x = 34 + 15 × 0.4，y = 40 + 500 × 0.4，宽 = 870 × 0.4，高 = 30 × 0.4
assert(deckHtml.includes('<rect x="40" y="240" width="348" height="12" fill="#e0e0e0" stroke="#a6a6a6" stroke-width="1"'), '层板横着占满一节的板面，上表面对齐第 20 行孔，向下画出厚度')
assertEqual(count(deckHtml, '节 1 第 20 行层板 厚 30 摆 2'), 2, '层板的悬浮提示 + 读屏名称：位置、厚度、上面摆了几个')
assert(/data-deck-key="1:20"[^>]*aria-pressed="false"/.test(deckHtml), '没选中的层板')
assert(deckHtml.indexOf('data-deck-key=') < deckHtml.indexOf('data-item-guid='), '层板画在商品下面一层')
for (const guid of ['d1', 'd2', 'd3', 'd4']) assert(deckHtml.includes(`data-item-guid="${guid}"`), `${guid} 在画布上`)
const d1Markup = itemMarkup(deckHtml, 'd1')
assert(!d1Markup.includes('<circle') && !d1Markup.includes('stroke="#999"'), '层板商品不画挂钩孔点和吊孔')
assert(d1Markup.includes('$3.50') && itemMarkup(deckHtml, 'd3').includes('$3.50'), '层板 / 底板前沿的价签印价格')
assert(itemMarkup(deckHtml, 'd4').includes('stroke="#ff4d4f"') && deckHtml.includes('冲突:DECK_MISSING'), '没有层板托着的商品标红，原因进读屏名称')
assert(!itemMarkup(deckHtml, 'd4').includes('$2.50'), '没有层板托着的商品不画价签')
// 层板太薄（10 mm × 0.4 = 4 px）：价签只剩底色，不印字
const thinDeck = render({ ...deckArgs, ctx: { ...deckCtx, decks: [{ bayIndex: 1, holeRow: 20, thicknessMm: 10 }] } })
assert(!itemMarkup(thinDeck, 'd1').includes('$3.50') && itemMarkup(thinDeck, 'd1').includes('stroke="#8c8c8c" stroke-width="0.7"'), '层板太薄时价签不印字')
// 包装很窄（46 mm × 0.4 = 18.4 px，过了 18 px 的下限）：价签比「$3.50」这几个字（5 × 6.45 × 0.6 ≈ 19.3 px）还窄，只画底色，不让字冒出去压到旁边的价签
const narrowCtx: LayoutContext = { ...deckCtx, specs: { ...specs, PEN: { ...specs.PEN, widthMm: 46 } } }
const narrowDeck = render({ ...deckArgs, ctx: narrowCtx, placed: buildPlaced(narrowCtx, deckItems) })
assert(!itemMarkup(narrowDeck, 'd1').includes('$3.50') && itemMarkup(narrowDeck, 'd1').includes('stroke="#8c8c8c" stroke-width="0.7"'), '层板商品的价签比价格文字还窄：只画底色')
assert(itemMarkup(narrowDeck, 'd2').includes('$2.50'), '同一层里够宽的价签照常印价格')
// 实景画法把货号印在价签上：层板前沿的价签只有 26 mm 高，缩小到放不下两行（40% → 10.4 px）时只印价格，不把货号叠在价格上
const deckRealSmall = itemMarkup(render({ ...deckArgs, realistic: true, zoom: 40 }), 'd1')
assert(deckRealSmall.includes('$3.50') && !deckRealSmall.includes('>XD0001202</text>'), '实景 · 缩小：层板价签只印价格')
const deckRealBig = itemMarkup(render({ ...deckArgs, realistic: true, zoom: 100 }), 'd1')
assert(deckRealBig.includes('$3.50') && deckRealBig.includes('>XD0001202</text>'), '实景 · 100%：层板价签上价格和货号两行都印')
// 两行都印的时候不能叠在一起：货号的字顶（基线 − 0.73 × 字号）要落在价格基线下面，至少空 1 px
const deckTagLineGap = (markup: string): number | null => {
  const price = /<text x="[^"]*" y="([^"]*)" font-size="[^"]*"[^>]*>\$3\.50<\/text>/.exec(markup)
  const code = /<text x="[^"]*" y="([^"]*)" font-size="([^"]*)"[^>]*>XD0001202<\/text>/.exec(markup)
  return price && code ? Number(code[1]) - 0.73 * Number(code[2]) - Number(price[1]) : null
}
// 53% 是片材架「适应内容」的缩放（26 mm → 13.8 px）：以前这一档两行叠在一起，现在只印价格；到 70%（18.2 px）才印两行
for (const zoom of [53, 60, 69]) {
  const markup = itemMarkup(render({ ...deckArgs, realistic: true, zoom }), 'd1')
  assert(markup.includes('$3.50') && !markup.includes('>XD0001202</text>'), `实景 · ${zoom}%：层板价签放不下两行，只印价格`)
}
for (const zoom of [70, 85, 100, 150]) {
  const gap = deckTagLineGap(itemMarkup(render({ ...deckArgs, realistic: true, zoom }), 'd1'))
  assert(gap !== null && gap >= 1, `实景 · ${zoom}%：价格和货号两行都印，而且不叠在一起（空 ${gap?.toFixed(2)} px）`)
}
// 悬浮提示知道这是层板商品：行 = 层板所在的行（0 = 底板），列 = 左起第几个
const deckTitled = render({ ...deckArgs, labels: deckLabels })
assert(deckTitled.includes('层板:XD0001202:20:1') && deckTitled.includes('层板:XD0001211:20:2') && deckTitled.includes('层板:XD0001202:0:1'), '层板商品的标题拿到 onDeck + 所在层 + 左起顺序')
assert(render({ labels: deckLabels }).includes('挂钩:XD0001202:3:5'), '挂钩商品的标题不受影响')

// 选中层板：蓝色描边；和选中商品互不影响
const deckSelected = render({ ...deckArgs, onSelectDeck: noop, selectedDeck: { bayIndex: 1, holeRow: 20 } })
assert(/data-deck-key="1:20"[^>]*aria-pressed="true"/.test(deckSelected), '选中的层板 aria-pressed')
assert(deckSelected.includes('fill="#e0e0e0" stroke="#1677ff" stroke-width="2"'), '选中的层板蓝色描边')
assert(!render({ ...deckArgs, onSelectDeck: noop, selectedDeck: { bayIndex: 2, holeRow: 20 } }).includes('stroke="#1677ff"'), '选中的不是这一块：不描蓝边')
// 选中层板上的商品：有浮动工具条，但没有「整行均分」（那是按孔位排的）
const deckItemSelected = render({ ...deckArgs, onSelectDeck: noop, selectedGuid: 'd1' })
assert(deckItemSelected.includes('role="toolbar"') && deckItemSelected.includes('向右复制') && !deckItemSelected.includes('整行均分'), '层板商品的浮动工具条没有整行均分')
assertEqual(count(deckItemSelected, 'fill="#fff" stroke="#1677ff"'), 4, '层板商品选中同样画 4 个角手柄')
assert(!render({ ...deckArgs, onSelectDeck: noop, selectedGuid: 'd4' }).includes('role="toolbar"'), '没有层板托着的商品没有占位几何，不显示浮动工具条')

// 只读 / 没传 onSelectDeck：层板是静态图形（看得见，不能选不能拖）
for (const [name, markup] of [['只读', render({ ...deckArgs, onSelectDeck: noop, readOnly: true })], ['没传 onSelectDeck', render(deckArgs)]] as const) {
  assert(!markup.includes('data-deck-key') && !markup.includes('planogram-designer-deck'), `${name}：层板不可点`)
  assert(markup.includes('fill="#e0e0e0" stroke="#a6a6a6"') && markup.includes('节 1 第 20 行层板 厚 30 摆 2'), `${name}：层板照画，悬浮提示还在`)
}
// 看图模式：不弹浏览器自带提示
const deckPlain = render({ ...deckArgs, plain: true, readOnly: true })
assert(deckPlain.includes('fill="#e0e0e0"') && !deckPlain.includes('<title>') && !deckPlain.includes('第 20 行层板'), '看图模式的层板没有悬浮提示')

// 拖到层板上：落在指针下面最近的一层，按指针的左右位置插进去（指针 = 包装底边中点）
// 指针在板面 x = 105（d1 中线 55 的右边、d2 中线 165 的左边）、y = 480：笔记本落在第 20 行层板上，插到 d1 和 d2 之间
const deckHint = buildDropHint(deckCtx, deckPlaced, { xMm: 15 + 105, yMm: 480 }, { productCode: 'NOTE', hookModelGuid: '', itemType: 2 })
assert(deckHint !== null && isDeckHint(deckHint) && deckHint.ok, '能算出层板上的落点')
assertEqual(`${deckHint.bayIndex}:${deckHint.holeRow}:${deckHint.holeCol}`, '1:20:2', '落在第 1 节第 20 行层板，左起第 2 个')
const deckPlan = planDragArrange({
  ctx: deckCtx,
  items: deckItems,
  hint: deckHint,
  dragged: createDesignerItem({ guid: DROP_CANDIDATE_GUID, productCode: 'NOTE', hookModelGuid: '', itemType: 2, bayIndex: deckHint.bayIndex, holeCol: deckHint.holeCol, holeRow: deckHint.holeRow }),
  isNew: true,
})
assert(deckPlan.kind === 'insert' && deckPlan.onDeck === true && deckPlan.shiftCount === 1, '插到中间：d2 后移')
const deckHintHtml = render({ ...deckArgs, externalHint: deckHint, externalPlan: deckPlan, describeHint: () => ({ ok: true, line1: '✓ 可放置 层板', line2: '后移 1 个' }) })
assert(deckHintHtml.includes('✓ 可放置 层板') && deckHintHtml.includes('stroke-dasharray="4 3"'), '层板落点：气泡文字 + 虚线幽灵框')
assert(deckHintHtml.includes('fill="#e6f4ff"'), '被后移的 d2 在新位置画蓝色虚线框')
assert(/data-item-guid="d2"[^>]*opacity="0.4"/.test(deckHintHtml) && /data-item-guid="d1"[^>]*opacity="1"/.test(deckHintHtml), '被挪动的 d2 原位置淡化，d1 不动')
assert(!deckHintHtml.includes('width="3"'), '层板落点不画「插到这里」的竖线：虚影本身就在最终位置上')

// 打印版：层板是不带交互属性的静态图形，只画本页的节
const deckNumbers = new Map([['d1', 1], ['d2', 2], ['d3', 3], ['d4', 4]])
const deckPrint = renderPrint({ ctx: deckCtx, items: deckItems, conflictsByGuid: deckConflicts, numbers: deckNumbers })
assertEqual(count(deckPrint, 'fill="#e0e0e0" stroke="#595959" stroke-width="0.9"'), 1, '打印版画层板（深一点的描边）')
for (const forbidden of ['data-deck-key', 'data-item-guid', 'role="button"', 'tabindex', 'class="planogram-designer', 'aria-label', 'aria-pressed', '<title>']) assert(!deckPrint.includes(forbidden), `打印版的层板没有交互属性：${forbidden}`)
assertEqual(count(deckPrint, 'r="6.5" fill="#1f1f1f"'), 4, '层板商品同样有序号气泡')
assert(!renderPrint({ ctx: deckCtx, items: deckItems, conflictsByGuid: deckConflicts, numbers: deckNumbers, bayFrom: 2, bayTo: 2 }).includes('fill="#e0e0e0"'), '第 2 节那一页没有第 1 节的层板')

// ---------- 打印版：序号圆点放哪 ----------
const BUBBLE = /<circle cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)" fill="#1f1f1f"/g
const bubblesIn = (markup: string) => [...markup.matchAll(BUBBLE)].map((match) => ({ at: match.index, cx: Number(match[1]), cy: Number(match[2]), r: Number(match[3]) }))
// 商品先全部画完再画圆点：排得紧时，下一排的挂钩孔、价签正好落在上一排商品的底边上
for (const [name, markup] of [['没有照片', printHtml], ['有照片', printCropped], ['层板', deckPrint]] as const) {
  const bubbles = bubblesIn(markup)
  assertEqual(bubbles.length, 4, `${name}：4 个圆点`)
  for (const shape of ['fill="#595959"', 'stroke="#8c8c8c"', '<image']) assert(markup.lastIndexOf(shape) < bubbles[0].at, `${name}：圆点在最上面，不会被 ${shape} 盖住`)
}
// i1 的包装：左 = 36 + 孔心 137.5 × 0.5 − 22.5 + 立柱 7.5，底 = 44 + 孔心 75 − 10 + 185 再缩一半
const [plainBubble] = bubblesIn(printHtml)
const [photoBubble] = bubblesIn(printCropped)
const i1Left = plainBubble.cx - 1
const i1Bottom = plainBubble.cy + 1
assertEqual(photoBubble.cx, i1Left - photoBubble.r - 1, '有照片、左边空着：圆点整个在包装外面，不挡照片')
assertEqual(photoBubble.cy, i1Bottom - photoBubble.r, '底边和包装对齐')
assert(bubblesIn(renderPrint({ numbers: new Map([['i1', 100]]) }))[0].r > plainBubble.r, '三位数的圆点大一点')
assert(bubblesIn(printLarge)[0].r > plainBubble.r, '图放大，圆点跟着大一点')

// 圆点能占的空隙：同一节里、同一高度上，到左边最近的包装或价签
const gapItems = [item('a', 'PEN', 1, 5, 3), item('b', 'PEN', 1, 10, 3), item('c', 'PEN', 1, 5, 20), item('d', 'PEN', 2, 5, 3)]
const gapViews = buildItemViews({ ctx, items: gapItems, specs: specRows, conflictsByGuid: new Map(), conflictText: () => '', nameOf: printNames })
const gaps = leftGaps(gapViews, 30)
assertEqual(gaps.get('b'), 35, 'b 到 a：隔 5 个孔（125 mm）减去包装宽 90 mm')
for (const guid of ['a', 'c', 'd']) assertEqual(gaps.get(guid), Infinity, `${guid}：左边没有东西（别的排、别的节不算）`)

// 图例按价签上印得下什么来写
const contents = (scale: number, guid = 'a') => JSON.stringify(printTagContents(gapViews.find((view) => view.item.guid === guid)!, scale))
assertEqual(contents(0.3), '{"price":false,"code":false}', '价签太小：什么都印不下')
assertEqual(contents(0.5), '{"price":true,"code":false}', '先保证价格')
assertEqual(contents(1), '{"price":true,"code":true}', '放大图：价格和货号都印得下')
assertEqual(JSON.stringify(printTagContents(views[3], 1)), '{"price":false,"code":false}', '缺参数的商品没有价签')

// ---------- 平放：包装框是叠起来的那一条，图片压扁铺满 ----------
// 圆珠笔厚 20、笔记本厚 12。f1：圆珠笔平放 1 件（不到 30 按 30 画）；f2：笔记本平放叠 5 件（12 × 5 = 60）；u1：圆珠笔立着摆
const flatItem = (guid: string, productCode: string, order: number, qty?: number): DesignerItem =>
  createDesignerItem({ guid, productCode, hookModelGuid: '', itemType: 3, bayIndex: 1, holeCol: order, holeRow: 20, perHookQty: qty })
const flatItems = [flatItem('f1', 'PEN', 1), flatItem('f2', 'NOTE', 2, 5), deckItem('u1', 'PEN', 1, 3, 20)]
const flatPlaced = buildPlaced(deckCtx, flatItems)
const flatConflicts = conflictsByItem(validateLayout(deckCtx, flatItems).conflicts)
assertEqual(flatConflicts.size, 0, '三件都放得下')
const flatArgs = { ctx: deckCtx, items: flatItems, placed: flatPlaced, conflictsByGuid: flatConflicts }
const flatViews = buildItemViews({ ctx: deckCtx, items: flatItems, specs: specRows, conflictsByGuid: flatConflicts, conflictText: (conflict) => conflict.code, nameOf: printNames })
const flatBox = (guid: string) => {
  const view = flatViews.find((candidate) => candidate.item.guid === guid)
  assert(view, `${guid} 有条目视图`)
  return `${view.flat}|${view.specWidthMm}x${view.specHeightMm}|${view.geometry.left}～${view.geometry.right}|${view.geometry.productTop}～${view.geometry.bottom}|×${view.qty}`
}
assertEqual(flatBox('f1'), 'true|90x30|10～100|470～500|×1', 'f1：宽还是包装宽，高按 30；底边落在层板上')
assertEqual(flatBox('f2'), 'true|110x60|110～220|440～500|×5', 'f2：高 = 厚 12 × 5 件；件数是这一叠的件数')
assertEqual(flatBox('u1'), 'false|90x185|230～320|315～500|×1', 'u1：立着摆的还是包装宽 × 高')
assert(views.every((view) => !view.flat) && deckViews.every((view) => !view.flat), '挂钩商品和立放的层板商品都不是平放')
assertEqual(JSON.stringify(flatViews[0].tag), JSON.stringify({ widthMm: 80, heightMm: 26, topMm: 502 }), '平放的商品价签同样贴在层板前沿')

// 40%：f1 那一条 90 × 30 mm = 36 × 12 px；f2 110 × 60 mm = 44 × 24 px；u1 90 × 185 mm = 36 × 74 px
const flatHtml = render(flatArgs)
assert(itemMarkup(flatHtml, 'f1').includes('width="36" height="12" rx="1.5"'), 'f1 的包装框是 36 × 12 的一条')
assert(itemMarkup(flatHtml, 'f2').includes('width="44" height="24" rx="1.5"'), 'f2 的包装框是 44 × 24 的一条')
assert(itemMarkup(flatHtml, 'u1').includes('width="36" height="74" rx="1.5"'), '立着摆的包装框不变')
assert(!itemMarkup(flatHtml, 'f1').includes('<tspan') && !itemMarkup(flatHtml, 'f2').includes('<tspan') && itemMarkup(flatHtml, 'u1').includes('<tspan'), '条带里放不下名称就不印（免得字压出框外），立着摆的照常印')
assert(itemMarkup(flatHtml, 'f1').includes('圆珠笔 10 支(XD0001202)') && itemMarkup(flatHtml, 'f2').includes('笔记本 A6(XD0001211)'), '名称还在悬浮提示 / 读屏名称里')
assert(itemMarkup(flatHtml, 'f1').includes('1202·×1') && itemMarkup(flatHtml, 'f2').includes('1211·×5'), '货号和这一叠的件数印在条带里')
assert(itemMarkup(flatHtml, 'f1').includes('$3.50') && !itemMarkup(flatHtml, 'f1').includes('<circle') && !itemMarkup(flatHtml, 'f1').includes('stroke="#999"'), '平放的商品同样有前沿价签，没有挂钩孔点和吊孔')
// 100%：f2 那一叠 60 px 高，印得下一行名称；f1 只有 30 px，仍印不下
const flatBig = render({ ...flatArgs, zoom: 100 })
assert(itemMarkup(flatBig, 'f2').includes('<tspan') && !itemMarkup(flatBig, 'f1').includes('<tspan'), '放大以后够高的那一叠印名称')

// 商品图：平放的一条又宽又矮，够不够大按宽判断（36 px ≥ 28，虽然只有 12 px 高）；没校对的整张图压扁铺满
const flatImages = render({ ...flatArgs, ...shown })
assert(itemMarkup(flatImages, 'f1').includes('<image') && itemMarkup(flatImages, 'f1').includes('preserveAspectRatio="none"'), '平放的整张图压扁铺满那一条')
assert(itemMarkup(flatImages, 'u1').includes('preserveAspectRatio="xMidYMid meet"'), '立着摆的整张图仍等比放在包装框里')
assert(!itemMarkup(flatImages, 'f1').includes('1202·×1'), '12 px 高的条带放不下货号小标签（要 6.4 + 6 px）：不印，免得标签冒出条带')
assert(itemMarkup(render({ ...flatArgs, ...shown, zoom: 50 }), 'f1').includes('1202·×1'), '50% 时条带 15 px 高，货号小标签放得下')
assert(!itemMarkup(render({ ...flatArgs, ...shown, zoom: 25 }), 'f1').includes('<image'), '条带只有 22.5 px 宽时退回色块')
// 校对过的图（裁剪框 400 × 800 px）：立着摆等比放进 36 × 74 的框（36 × 72）；平放的不按比例，铺满 36 × 12 的整条
const flatCropped = render({ ...flatArgs, ...shown, displayImages: penImage() })
assert(itemMarkup(flatCropped, 'f1').includes('width="36" height="12" preserveAspectRatio="none"'), '平放：裁剪图铺满整条')
assert(itemMarkup(flatCropped, 'u1').includes('width="36" height="72" preserveAspectRatio="none"'), '立放：裁剪图等比')
const flatExternal = itemMarkup(render({ ...flatArgs, ...shown, displayImages: penImage({ url: 'https://supplier.example/pen.jpg', version: null }) }), 'f1')
assert(flatExternal.includes('viewBox="0 0 400 800" preserveAspectRatio="none" overflow="hidden"'), '外链图在页面里裁：裁出来的那一块同样压扁铺满')

// 拖到层板上的虚影：按落点的占位画（笔记本平放叠 5 件 = 110 × 60 mm → 44 × 24 px），不是整张包装（155 mm 高）
const flatHint = buildDropHint(deckCtx, flatPlaced, { xMm: 15 + 400, yMm: 480 }, { productCode: 'NOTE', hookModelGuid: '', itemType: 3, perHookQty: 5 })
assert(flatHint !== null && isDeckHint(flatHint) && flatHint.ok && flatHint.itemType === 3, '平放的落点')
assertEqual(`${flatHint.holeCol}|${flatHint.geometry?.left}～${flatHint.geometry?.right}|${flatHint.geometry?.productTop}`, '4|330～440|440', '排在 u1 后面，高 60')
assert(render({ ...flatArgs, externalHint: flatHint }).includes('width="44" height="24" rx="1.5" fill="#f6ffed"'), '虚影是一条，不是整张包装')

// 打印版：同一组占位。比例 0.5：f1 45 × 15 px，图片四周各让 1 px
const flatNumbers = new Map([['f1', 1], ['f2', 2], ['u1', 3]])
const flatPrint = renderPrint({ ctx: deckCtx, items: flatItems, conflictsByGuid: flatConflicts, numbers: flatNumbers, images: printImage() })
assertEqual(count(flatPrint, 'r="6.5" fill="#1f1f1f"'), 3, '平放的商品同样有序号气泡')
assert(flatPrint.includes('width="43" height="13" preserveAspectRatio="none"'), '打印版：平放的整张图压扁铺满那一条')
assertEqual(count(flatPrint, 'preserveAspectRatio="xMidYMid meet"'), 1, '打印版：立着摆的整张图仍等比')
assert(renderPrint({ ctx: deckCtx, items: flatItems, conflictsByGuid: flatConflicts, numbers: flatNumbers, images: printImage({ whole: false, crop }) }).includes('width="45" height="15" preserveAspectRatio="none"'), '打印版：平放的裁剪图铺满整条')

// ---------- 销量排名徽章贴在平放的条带上：条带再矮，徽章也不冒到下面的层板前沿上 ----------
// 圆珠笔（f1、u1）前 10%，笔记本（f2）前 20%
/** 徽章离条带底边还剩多少（负数 = 冒出去了）。 */
const flatSpare = (badge: NonNullable<ReturnType<typeof rankBadge>>) => badge.boxH - (badge.dy + badge.h)
// 40%：f1 那一条 12 px 高，8 px 的色点放得下，还在顶边下 2 px
const flatRank = render({ ...flatArgs, salesRanks })
const flatRankF1 = rankBadge(flatRank, 'f1')
assert(flatRankF1 !== null && flatRankF1.text === '' && near(flatRankF1.h, 8) && near(flatRankF1.dy, 2), `40% 时 12 px 高的条带：8 px 的色点，位置不变（实际 ${flatRankF1?.h} @ ${flatRankF1?.dy}）`)
assert(near(flatSpare(flatRankF1), 2), '40% 时色点离条带底边 2 px')
// f2 那一叠 24 px 高，带字的徽章（高 11）盖不到一半：照常写字；44 px 宽放不下「TOP 20%」，写「20%」。立着摆的 u1 不受影响
const flatRankF2 = rankBadge(flatRank, 'f2')
assert(flatRankF2 !== null && flatRankF2.text === '20%' && near(flatRankF2.h, 11) && near(flatRankF2.dy, 2), `24 px 高的一叠写「20%」（实际 ${flatRankF2?.text} 高 ${flatRankF2?.h}）`)
assertEqual(flatRankF2.fill, '#007a85', '前 20% 的颜色')
assertEqual(rankBadge(flatRank, 'u1')?.text, '10%', '立着摆的照常写字')
// 25%（最小缩放）：f1 那一条只有 7.5 px 高，比 8 px 的色点还矮——色点缩到 5.5 px、上下各留 1 px
const flatRankTiny = rankBadge(render({ ...flatArgs, salesRanks, zoom: 25 }), 'f1')
assert(flatRankTiny !== null && flatRankTiny.text === '', '25% 时条带上只画色点')
assert(near(flatRankTiny.h, 5.5) && near(flatRankTiny.w, 5.5) && near(flatRankTiny.rx, 2.75), `色点跟着条带缩小，还是圆的（实际 ${flatRankTiny.w} × ${flatRankTiny.h}）`)
assert(near(flatRankTiny.dy, 1) && near(flatSpare(flatRankTiny), 1), `色点在条带里上下居中，不冒到层板上（实际离顶 ${flatRankTiny.dy}、离底 ${flatSpare(flatRankTiny)}）`)
assertEqual(flatRankTiny.fill, '#722ed1', '缩小的色点还是这一档的颜色')
// 33%：9.9 px 高，色点 7.9 px，同样上下各留 1 px
const flatRankLow = rankBadge(render({ ...flatArgs, salesRanks, zoom: 33 }), 'f1')
assert(flatRankLow !== null && near(flatRankLow.h, 7.9) && near(flatRankLow.dy, 1) && near(flatSpare(flatRankLow), 1), `33% 时色点 7.9 px（实际 ${flatRankLow?.h} @ ${flatRankLow?.dy}）`)
// 各档缩放下平放的两条都不冒出条带（上、下、右三边）
for (const zoom of [25, 33, 40, 50, 67, 80, 100, 150, 200, 400]) {
  const markup = render({ ...flatArgs, salesRanks, zoom })
  for (const guid of ['f1', 'f2']) {
    const badge = rankBadge(markup, guid)
    assert(badge !== null, `${zoom}% 时 ${guid} 有徽章`)
    assert(badge.dy >= 0 && flatSpare(badge) >= -1e-6 && badge.dx + badge.w <= badge.boxW - 2 + 1e-6, `${zoom}% 时 ${guid} 的徽章在条带里面（离顶 ${badge.dy}、离底 ${flatSpare(badge)}）`)
  }
}
// 放大到 100%：f1 那一条 90 × 30 px，够高（≥ 徽章高 14 的两倍）也够宽，写「TOP 10%」
const flatRankBig = rankBadge(render({ ...flatArgs, salesRanks, zoom: 100 }), 'f1')
assert(flatRankBig !== null && flatRankBig.text === 'TOP 10%' && near(flatRankBig.dy, 2), `100% 时条带上写「TOP 10%」（实际 ${flatRankBig?.text}）`)

console.log('boardCanvas.test: ok')
