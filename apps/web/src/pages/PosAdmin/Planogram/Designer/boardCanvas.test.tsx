import { renderToStaticMarkup } from 'react-dom/server'
import type { ProductSpecListItemDto } from '../../../../types/planogram'
import type { DisplayImage, ImageCrop, ItemPicture } from '../displayImage/displayImage'
import { buildPlaced, validateLayout, type LayoutContext, type LayoutHook, type LayoutShelf, type LayoutSpec } from '../engine/geometry'
import BoardCanvas, { BoardPrintSvg, buildItemViews, CANVAS_IMAGE_MIN_PX, canvasImageTier, canvasMetrics, fitViewFor, printMetrics, type BoardCanvasLabels } from './BoardCanvas'
import { buildDropHint, conflictsByItem, createDesignerItem, DROP_CANDIDATE_GUID, type DesignerItem } from './designerLogic'
import { planDragArrange, type ArrangePlan } from './dragArrange'
import type { TagDisplay } from './tagDisplay'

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
assert(!render({ specs: withImages }).includes('<image'), '默认（不传）不显示商品图：历史版本预览不受影响')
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
assert(printHtml.includes('1202 ×9'), '打印版货号标签：「1202 ×9」（不是设计器的「1202·×9」）')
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
assertEqual(count(printCropped, 'stroke="#595959"'), count(printImages, 'stroke="#595959"'), '打印版保留包装描边')
assertEqual(count(printCropped, 'stroke="#999"'), count(printImages, 'stroke="#999"') - 2, '裁剪图不画吊孔标记，其它商品照旧')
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

console.log('boardCanvas.test: ok')
