import assert from 'node:assert/strict'

import {
  addRotation, dragFrame, FIT_VIEW, frameToAspect, handleArea, MAX_STAGE_ZOOM, panStage, placeOnStage, RESIZE_HANDLES, rotateBox, STAGE_PADDING_PX, unrotateBox, zoomStage, type StageView,
} from './cropFrame'
import type { CropBox } from './imageAnalysis'
import { uprightSize } from './imagePixels'

const near = (actual: CropBox, expected: CropBox, message: string) => {
  for (const key of ['x', 'y', 'width', 'height'] as const) assert.ok(Math.abs(actual[key] - expected[key]) < 1e-9, `${message}：${key} 期望 ${expected[key]}，实际 ${actual[key]}`)
}

const start: CropBox = { x: 0.2, y: 0.3, width: 0.4, height: 0.5 }
const min = { width: 0.05, height: 0.05 }

// 1) 移动：碰到图片边就停住，框的大小不变
near(dragFrame(start, 'move', 0.1, -0.1, min), { x: 0.3, y: 0.2, width: 0.4, height: 0.5 }, '移动')
near(dragFrame(start, 'move', 9, 9, min), { x: 0.6, y: 0.5, width: 0.4, height: 0.5 }, '移动到右下角')
near(dragFrame(start, 'move', -9, -9, min), { x: 0, y: 0, width: 0.4, height: 0.5 }, '移动到左上角')

// 2) 拉边和角：只动拉着的那一边，不超出图片，也不会拉反
near(dragFrame(start, 'e', 0.1, 0.9, min), { x: 0.2, y: 0.3, width: 0.5, height: 0.5 }, '拉右边不影响上下')
near(dragFrame(start, 'nw', -0.1, 0.1, min), { x: 0.1, y: 0.4, width: 0.5, height: 0.4 }, '拉左上角')
near(dragFrame(start, 'se', 9, 9, min), { x: 0.2, y: 0.3, width: 0.8, height: 0.7 }, '拉右下角到图片边')
near(dragFrame(start, 'w', 9, 0, min), { x: 0.55, y: 0.3, width: 0.05, height: 0.5 }, '左边往右拉过头：停在最小宽度')
near(dragFrame(start, 'n', 0, 9, min), { x: 0.2, y: 0.75, width: 0.4, height: 0.05 }, '上边往下拉过头')

// 3) 旋转：转过去再转回来是同一个框
for (const rotation of [0, 90, 180, 270] as const) near(unrotateBox(rotateBox(start, rotation), rotation), start, `转 ${rotation} 度再转回来`)
near(rotateBox({ x: 0, y: 0, width: 0.1, height: 0.2 }, 90), { x: 0.8, y: 0, width: 0.2, height: 0.1 }, '左上角顺时针转 90 度到右上角')
near(rotateBox(rotateBox(start, 90), 90), rotateBox(start, 180), '转两次 90 度等于转 180 度')
assert.equal(addRotation(270, 90), 0)
assert.equal(addRotation(0, 360), 0)
assert.equal(addRotation(90, -180), 270)

// 4) 按包装比例：往外补，不切掉已经框住的部分
const wide = frameToAspect({ x: 0.3, y: 0.2, width: 0.274, height: 0.704 }, 40 / 120, 500, 500)
assert.ok(Math.abs((wide.width * 500) / (wide.height * 500) - 1 / 3) < 1e-9, '比例等于包装比例')
assert.ok(wide.width >= 0.274 - 1e-9 && wide.height >= 0.704 - 1e-9, '补大而不是切小')
const limited = frameToAspect({ x: 0, y: 0, width: 1, height: 0.5 }, 0.5, 400, 400)
near(limited, { x: 0.25, y: 0, width: 0.5, height: 1 }, '补到图片边还不够才缩小')
const landscape = frameToAspect({ x: 0.4, y: 0.4, width: 0.1, height: 0.1 }, 1, 800, 400)
assert.ok(Math.abs(landscape.width * 800 - landscape.height * 400) < 1e-9, '非正方形的图也按像素算比例')

// 5) 手机照片：存储桶报的宽高没摆正，按小图的横竖对调
assert.deepEqual(uprightSize({ width: 5712, height: 4284 }, { width: 180, height: 240 }), { width: 4284, height: 5712 })
assert.deepEqual(uprightSize({ width: 2000, height: 1500 }, { width: 240, height: 180 }), { width: 2000, height: 1500 })
assert.deepEqual(uprightSize({ width: 500, height: 500 }, { width: 240, height: 240 }), { width: 500, height: 500 })

// 6) 抓取范围：九块互不重叠，框再小中间也留得下「移动」
for (const frame of [{ x: 100, y: 50, width: 200, height: 300 }, { x: 10, y: 10, width: 12, height: 8 }]) {
  const areas = [...RESIZE_HANDLES, 'move' as const].map((handle) => ({ handle, ...handleArea(handle, frame, 11) }))
  for (const a of areas) {
    assert.ok(a.width > 0 && a.height > 0, `${a.handle} 要抓得到`)
    for (const b of areas) {
      if (a === b) continue
      const overlaps = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 1e-9 && Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 1e-9
      assert.ok(!overlaps, `${a.handle} 和 ${b.handle} 不能重叠`)
    }
  }
}
near(handleArea('move', { x: 0, y: 0, width: 12, height: 8 }, 11), { x: 3, y: 2, width: 6, height: 4 }, '小框中间一半用来移动')

// 7) 舞台：整张图放得下并居中；滚轮缩放时指针下面那一点不动；放大后才能平移，也不会把图拖没
const stage = { width: 800, height: 536 }
const image = { width: 500, height: 500 }
const fitted = placeOnStage(stage, image, FIT_VIEW)
near(fitted, { x: 150, y: STAGE_PADDING_PX, width: 500, height: 500 }, '默认整张图居中')
const pointer = { x: 300, y: 200 }
const zoomed = zoomStage(stage, image, FIT_VIEW, 3, pointer)
const placed = placeOnStage(stage, image, zoomed)
assert.ok(Math.abs((pointer.x - placed.x) / placed.width - (pointer.x - fitted.x) / fitted.width) < 1e-9, '指针下面还是原来那一点（横向）')
assert.ok(Math.abs((pointer.y - placed.y) / placed.height - (pointer.y - fitted.y) / fitted.height) < 1e-9, '指针下面还是原来那一点（纵向）')
assert.equal(zoomStage(stage, image, zoomed, 100, pointer).zoom, MAX_STAGE_ZOOM)
const centered = (view: StageView) => view.zoom === 1 && view.x === 0 && view.y === 0
assert.ok(centered(zoomStage(stage, image, zoomed, 0.01, pointer)), '缩到底回到整张图居中')
assert.ok(centered(panStage(stage, image, { zoom: 1, x: 90, y: -40 })), '放得下时不能平移')
const dragged = placeOnStage(stage, image, panStage(stage, image, { zoom: 4, x: 99999, y: -99999 }))
assert.ok(Math.abs(dragged.x - STAGE_PADDING_PX) < 1e-9 && Math.abs(dragged.y + dragged.height - (stage.height - STAGE_PADDING_PX)) < 1e-9, '拖到底只露出一点留白')
assert.ok(placeOnStage({ width: 0, height: 0 }, image, FIT_VIEW).width === 0, '还没量到舞台大小时不出负数')

console.log('ok cropFrame')
