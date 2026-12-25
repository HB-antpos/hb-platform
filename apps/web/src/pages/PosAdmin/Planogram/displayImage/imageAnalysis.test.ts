import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { inflateSync } from 'node:zlib'

import { aspectDifference, snapSeries, snapToEdges, suggestCrop, type CropBox, type PixelImage } from './imageAnalysis'

// 自动贴边和系统建议框：主要用 42 张线上真实商品图当固定用例（来源和格式见 fixtures/series-tiles.json 开头的说明）。

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function assertEqual<T>(actual: T, expected: T, message: string) {
  if (actual !== expected) throw new Error(`${message}：期望 ${String(expected)}，实际 ${String(actual)}`)
}

type BoxTuple = [number, number, number, number]
interface Fixture {
  columns: number
  side: number
  series: { prefix: string; packageMm: [number, number]; reference: string; start: BoxTuple }[]
  tiles: { item: string; snapped: boolean; box: BoxTuple; hand: BoxTuple }[]
}

const toBox = ([x, y, width, height]: BoxTuple): CropBox => ({ x, y, width, height })

function iou(a: CropBox, b: CropBox): number {
  const w = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
  const h = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
  return (w * h) / (a.width * a.height + b.width * b.height - w * h)
}

/** 只解这一张图用到的格式：8 位调色板、不隔行。 */
function decodePalettePng(path: string): PixelImage {
  const file = readFileSync(path)
  const width = file.readUInt32BE(16)
  const height = file.readUInt32BE(20)
  assert(file[24] === 8 && file[25] === 3 && file[28] === 0, '用例图必须是 8 位调色板、不隔行的 PNG')
  let palette = Buffer.alloc(0)
  const parts: Buffer[] = []
  for (let offset = 8; offset < file.length; ) {
    const length = file.readUInt32BE(offset)
    const type = file.toString('latin1', offset + 4, offset + 8)
    const body = file.subarray(offset + 8, offset + 8 + length)
    if (type === 'PLTE') palette = Buffer.from(body)
    if (type === 'IDAT') parts.push(Buffer.from(body))
    offset += 12 + length
  }
  const raw = inflateSync(Buffer.concat(parts))
  const lines = new Uint8Array(width * height)
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (width + 1)]
    for (let x = 0; x < width; x += 1) {
      const left = x > 0 ? lines[y * width + x - 1] : 0
      const up = y > 0 ? lines[(y - 1) * width + x] : 0
      const corner = x > 0 && y > 0 ? lines[(y - 1) * width + x - 1] : 0
      const p = left + up - corner
      const paeth = Math.abs(p - left) <= Math.abs(p - up) && Math.abs(p - left) <= Math.abs(p - corner) ? left : Math.abs(p - up) <= Math.abs(p - corner) ? up : corner
      const predicted = [0, left, up, (left + up) >> 1, paeth][filter]
      lines[y * width + x] = raw[y * (width + 1) + 1 + x] + predicted
    }
  }
  const data = new Uint8ClampedArray(width * height * 4)
  lines.forEach((index, pixel) => {
    data[pixel * 4] = palette[index * 3]
    data[pixel * 4 + 1] = palette[index * 3 + 1]
    data[pixel * 4 + 2] = palette[index * 3 + 2]
    data[pixel * 4 + 3] = 255
  })
  return { width, height, data }
}

const folder = 'src/pages/PosAdmin/Planogram/displayImage/fixtures'
const fixture = JSON.parse(readFileSync(resolve(`${folder}/series-tiles.json`), 'utf8')) as Fixture
const sheet = decodePalettePng(resolve(`${folder}/series-tiles.png`))

function tileOf(item: string): PixelImage {
  const index = fixture.tiles.findIndex((tile) => tile.item === item)
  assert(index >= 0, `用例里没有 ${item}`)
  const { side, columns } = fixture
  const data = new Uint8ClampedArray(side * side * 4)
  for (let y = 0; y < side; y += 1) {
    const from = ((Math.floor(index / columns) * side + y) * sheet.width + (index % columns) * side) * 4
    data.set((sheet.data as Uint8ClampedArray).subarray(from, from + side * 4), y * side * 4)
  }
  return { width: side, height: side, data }
}

// 1) 单张贴边：在参考商品上贴一次边当参考框，再贴同系列的每一张
const blocked: string[] = []
for (const series of fixture.series) {
  const reference = snapToEdges(tileOf(series.reference), toBox(series.start))
  assert(reference.snapped, `${series.reference} 自己应该能贴上边`)
  for (const tile of fixture.tiles.filter((entry) => entry.item.startsWith(series.prefix))) {
    const result = snapToEdges(tileOf(tile.item), reference.box)
    assertEqual(result.snapped, tile.snapped, `${tile.item} 有没有贴上边`)
    // 和参考脚本最多差 1 个像素（1 / 240）
    const expected = toBox(tile.box)
    for (const key of ['x', 'y', 'width', 'height'] as const) {
      assert(Math.abs(result.box[key] - expected[key]) < 0.0043, `${tile.item} 的 ${key}：期望 ${expected[key]}，实际 ${result.box[key]}`)
    }
    // 不管有没有贴上，用到的框和人工框都要对得上：没贴上的退回参考框，效果同样没问题
    const match = iou(result.box, toBox(tile.hand))
    assert(match >= 0.85, `${tile.item} 和人工框的重合度只有 ${match.toFixed(3)}`)
    if (!result.snapped) blocked.push(tile.item)
  }
}
// 这两张的包装右边紧挨着大字，贴边时会把字一起框进来，必须被「不能明显变宽」拦下
assertEqual(blocked.sort().join(','), 'HB038-103,HB038-115', '被拦下的图')

// 1b) 整个系列一起贴边：参考框换成人工画的（有的窄了 15%，切掉了商品两侧），结果不能跟着变差
for (const { prefix } of fixture.series) {
  const tiles = fixture.tiles.filter((entry) => entry.item.startsWith(prefix))
  const images = tiles.map((tile) => tileOf(tile.item))
  const expected = tiles.filter((tile) => !tile.snapped).map((tile) => tile.item).join(',')
  for (const drawn of [tiles[0], tiles[Math.floor(tiles.length / 2)], tiles[tiles.length - 1]]) {
    const results = snapSeries(images, toBox(drawn.hand))
    assertEqual(tiles.filter((_, index) => !results[index].snapped).map((tile) => tile.item).join(','), expected, `用 ${drawn.item} 的人工框套用时没贴上的`)
    tiles.forEach((tile, index) => {
      if (!tile.snapped) return
      const match = iou(results[index].box, toBox(tile.box))
      assert(match >= 0.95, `用 ${drawn.item} 的人工框套用时，${tile.item} 的重合度只有 ${match.toFixed(3)}`)
    })
  }
}

// 2) 系统建议框：框对的比例和把握大的可信度不能退步
const suggestions = fixture.series.map((series) => {
  const tiles = fixture.tiles.filter((entry) => entry.item.startsWith(series.prefix))
  const results = tiles.map((tile) => {
    const suggestion = suggestCrop(tileOf(tile.item), series.packageMm[0], series.packageMm[1])
    assert(suggestion, `${tile.item} 应该给得出建议框`)
    return { item: tile.item, right: iou(suggestion.box, toBox(tile.hand)) >= 0.8, confident: suggestion.confident }
  })
  return { prefix: series.prefix, total: results.length, right: results.filter((entry) => entry.right).length, wrongButConfident: results.filter((entry) => entry.confident && !entry.right).map((entry) => entry.item) }
})
for (const entry of suggestions) {
  assert(entry.right / entry.total >= 0.84, `${entry.prefix} 的建议框只对了 ${entry.right} / ${entry.total}`)
  // 把握大的可以一键确认，不会再逐张看，所以一张都不能错
  assertEqual(entry.wrongButConfident.join(','), '', `${entry.prefix} 把握大却框错的`)
}

// 3) 画出来的图：规则逐条单独验证
interface Block { x: number; y: number; width: number; height: number; color?: [number, number, number] }
function draw(width: number, height: number, blocks: Block[], background: [number, number, number] = [255, 255, 255]): PixelImage {
  const data = new Uint8ClampedArray(width * height * 4)
  const paint = (block: Block, color: [number, number, number]) => {
    for (let y = block.y; y < block.y + block.height; y += 1) {
      for (let x = block.x; x < block.x + block.width; x += 1) data.set([...color, 255], (y * width + x) * 4)
    }
  }
  paint({ x: 0, y: 0, width, height }, background)
  blocks.forEach((block) => paint(block, block.color ?? [40, 40, 40]))
  return { width, height, data }
}
const relative = (block: Block, width: number, height: number): CropBox => ({ x: block.x / width, y: block.y / height, width: block.width / width, height: block.height / height })
const close = (a: CropBox, b: CropBox) => iou(a, b) > 0.97

const product: Block = { x: 40, y: 50, width: 40, height: 120 }
const shifted: CropBox = { x: 45 / 240, y: 56 / 240, width: 40 / 240, height: 120 / 240 }
const moved = snapToEdges(draw(240, 240, [product]), shifted)
assert(moved.snapped && close(moved.box, relative(product, 240, 240)), '商品稍微挪了位置，框要跟着贴到商品边上')

const empty = snapToEdges(draw(240, 240, []), shifted)
assert(!empty.snapped && empty.box === shifted, '参考框附近没有商品时退回参考框')

const wider = snapToEdges(draw(240, 240, [product, { x: 80, y: 100, width: 8, height: 20 }]), relative(product, 240, 240))
assert(!wider.snapped, '旁边的字连着商品、框会明显变宽时退回参考框')

const narrower = snapToEdges(draw(240, 240, [{ ...product, x: 43, width: 34 }]), relative(product, 240, 240))
assert(narrower.snapped, '商品本身窄一点不拦')

// 浅色商品的中段和背景接近，只看得见上下两截：合起来当一件
const split = snapToEdges(draw(240, 240, [{ x: 40, y: 50, width: 40, height: 45 }, { x: 40, y: 130, width: 40, height: 40 }]), shifted)
assert(split.snapped && close(split.box, relative(product, 240, 240)), '断成上下两截的商品要合成一件')

const collage = suggestCrop(draw(240, 180, [{ x: 10, y: 20, width: 40, height: 120 }, { x: 120, y: 20, width: 40, height: 120 }]), 40, 120)
assert(collage && collage.confident && close(collage.box, relative({ x: 10, y: 20, width: 40, height: 120 }, 240, 180)), '拼版图选最左边那件，把握大')

const rightOnly = suggestCrop(draw(240, 180, [{ x: 8, y: 60, width: 30, height: 30 }, { x: 120, y: 20, width: 40, height: 120 }]), 40, 120)
assert(rightOnly && !rightOnly.confident, '比例对得上的在右边、左边还有别的东西：不算把握大')

// 罐子、手印和外盒连成一片，整体比例碰巧和包装一样：框伸到右边的展示区，不算把握大
const swallowed = suggestCrop(draw(240, 200, [{ x: 10, y: 20, width: 200, height: 100 }, { x: 150, y: 160, width: 70, height: 20 }]), 200, 100)
assert(swallowed && !swallowed.confident, '框伸到右边的展示区：不算把握大')

const mismatch = suggestCrop(draw(240, 240, [{ x: 60, y: 60, width: 100, height: 100 }]), 40, 120)
assert(mismatch && !mismatch.confident, '宽高比和登记的包装差得多：不算把握大')

assertEqual(suggestCrop(draw(240, 240, []), 40, 120), null, '整张图没有东西时不给建议')
assertEqual(suggestCrop(draw(240, 240, [product]), 0, 120), null, '包装尺寸不对时不给建议')
assert(Math.abs(aspectDifference(137, 352, 40, 120) - 0.1676) < 0.001, '颜料管的宽高比偏差约 17%')

console.log('ok imageAnalysis')
