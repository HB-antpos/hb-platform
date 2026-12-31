import assert from 'node:assert/strict'

import { createBarcodeKeyBuffer } from './barcodeKeyBuffer'

// 手动推进的假时钟：按到期时间依次触发定时器。
function createClock() {
  let current = 0
  let nextId = 1
  const timers = new Map<number, { at: number; callback: () => void }>()
  return {
    now: () => current,
    setTimeoutFn: (callback: () => void, ms: number) => {
      const id = nextId++
      timers.set(id, { at: current + ms, callback })
      return id
    },
    clearTimeoutFn: (handle: unknown) => {
      timers.delete(handle as number)
    },
    advance(ms: number) {
      const target = current + ms
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, timer]) => timer.at <= target)
          .sort((a, b) => a[1].at - b[1].at)[0]
        if (!due) break
        timers.delete(due[0])
        current = due[1].at
        due[1].callback()
      }
      current = target
    },
  }
}

function setup(options: { paused?: () => boolean } = {}) {
  const clock = createClock()
  const scanned: string[] = []
  const buffer = createBarcodeKeyBuffer({
    minLength: 3,
    idleMs: 300,
    resetMs: 2000,
    isPaused: options.paused ?? (() => false),
    onScan: (value) => scanned.push(value),
    now: clock.now,
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
  })
  // 按给定间隔逐键敲入（蓝牙 HID 枪逐键发送）。
  const type = (text: string, gaps: number[] = []) => {
    ;[...text].forEach((key, index) => {
      if (index > 0) clock.advance(gaps[index - 1] ?? 30)
      buffer.handleKey({ key, editableTarget: false, ignored: false })
    })
  }
  const enter = () => buffer.handleKey({ key: 'Enter', editableTarget: false, ignored: false })
  return { clock, buffer, scanned, type, enter }
}

// 逐键枪中途偶尔停 100～250ms：仍按一个完整条码交付，不切段。
{
  const { clock, scanned, type } = setup()
  type('9300601123456', [30, 30, 120, 30, 250, 30, 30, 30, 30, 30, 30, 30])
  clock.advance(300)
  assert.deepEqual(scanned, ['9300601123456'])
}

// 带回车后缀：立即交付，不等停顿超时。
{
  const { scanned, type, enter } = setup()
  type('VAC12345')
  enter()
  assert.deepEqual(scanned, ['VAC12345'])
}

// 连扫：第二枪在第一枪查询还没返回（暂停中）时就开始敲，查询返回后才敲完 → 第二枪完整交付。
{
  let busy = false
  const { clock, scanned, type, enter } = setup({ paused: () => busy })
  type('9300601000011')
  enter()
  busy = true // 第一枪查询在途
  type('93006')
  busy = false // 查询返回
  clock.advance(30)
  type('01000028')
  enter()
  assert.deepEqual(scanned, ['9300601000011', '9300601000028'])
}

// 整枪都在暂停期间扫完：整码丢弃，也不把残留拼到下一枪前面。
{
  let busy = true
  const { clock, scanned, type, enter } = setup({ paused: () => busy })
  type('9300601000011')
  enter()
  busy = false
  clock.advance(50)
  type('9300601000028')
  enter()
  assert.deepEqual(scanned, ['9300601000028'])
}

// 没有回车后缀、停顿超时时仍在暂停：整码丢弃。
{
  let busy = true
  const { clock, scanned, type } = setup({ paused: () => busy })
  type('9300601000011')
  clock.advance(300)
  busy = false
  assert.deepEqual(scanned, [])
}

// 焦点在输入框里：按键属于用户输入，清空缓冲、不交付。
{
  const { clock, buffer, scanned, type } = setup()
  type('930')
  buffer.handleKey({ key: '0', editableTarget: true, ignored: false })
  clock.advance(300)
  assert.deepEqual(scanned, [])
}

// 太短的输入超过 resetMs 仍不够长就丢弃。
{
  const { clock, scanned, type } = setup()
  type('12')
  clock.advance(2500)
  assert.deepEqual(scanned, [])
}

// 带修饰键或已被处理的按键忽略，不打断正在收集的条码。
{
  const { clock, buffer, scanned, type } = setup()
  type('93006')
  buffer.handleKey({ key: 'c', editableTarget: false, ignored: true })
  type('01')
  clock.advance(300)
  assert.deepEqual(scanned, ['9300601'])
}

console.log('barcodeKeyBuffer.test.ts: ok')
