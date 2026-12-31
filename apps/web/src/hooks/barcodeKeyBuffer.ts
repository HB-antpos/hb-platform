/**
 * 键盘模式扫码枪的按键缓冲（不依赖 DOM，便于在 Node 里测时序）。
 *
 * 扫码枪把条码当成一串按键敲进来：带回车后缀的立即提交，没有后缀的按停顿超时提交。
 * 「暂停」只影响交付、不影响收集：页面忙（查询在途）时照常收键，扫完时仍在忙就整码丢弃，
 * 已恢复就交付完整条码。不能在忙时清空缓冲或停止收键，否则连扫的下一枪只剩后半段，残码会被当成新条码。
 */

export interface BarcodeKeyInput {
  key: string
  /** 焦点在可编辑元素里（输入框等）：按键属于用户输入，不算扫码。 */
  editableTarget: boolean
  /** 已被别的监听处理过，或带 Ctrl / Meta / Alt 修饰键。 */
  ignored: boolean
}

export interface BarcodeKeyBufferOptions {
  minLength: number
  idleMs: number
  resetMs: number
  isPaused: () => boolean
  onScan: (value: string) => void
  now?: () => number
  setTimeoutFn?: (callback: () => void, ms: number) => unknown
  clearTimeoutFn?: (handle: unknown) => void
}

export function createBarcodeKeyBuffer({
  minLength,
  idleMs,
  resetMs,
  isPaused,
  onScan,
  now = () => Date.now(),
  setTimeoutFn = (callback, ms) => setTimeout(callback, ms),
  clearTimeoutFn = (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}: BarcodeKeyBufferOptions) {
  let buffer = ''
  let startedAt: number | null = null
  let timer: unknown = null

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeoutFn(timer)
      timer = null
    }
  }

  const reset = () => {
    clearTimer()
    buffer = ''
    startedAt = null
  }

  const submit = () => {
    clearTimer()
    const value = buffer.trim()
    buffer = ''
    startedAt = null
    // 扫完这一刻页面还在忙：整码丢弃（不交付半截，也不留到下一枪拼接）。
    if (value.length >= minLength && !isPaused()) {
      onScan(value)
    }
  }

  const handleIdle = () => {
    clearTimer()
    const value = buffer.trim()
    if (!value) {
      reset()
      return
    }
    if (value.length >= minLength) {
      submit()
      return
    }
    // 太短：可能是手动按键，也可能是枪还没敲完；超过 resetMs 仍不够长就清掉。
    const elapsed = startedAt === null ? 0 : now() - startedAt
    if (elapsed >= resetMs) {
      reset()
      return
    }
    timer = setTimeoutFn(handleIdle, idleMs)
  }

  return {
    handleKey({ key, editableTarget, ignored }: BarcodeKeyInput) {
      if (ignored) {
        return
      }
      if (editableTarget) {
        reset()
        return
      }
      if (key === 'Enter') {
        if (buffer) {
          submit()
        }
        return
      }
      if (key === 'Escape') {
        reset()
        return
      }
      if (key.length !== 1) {
        return
      }
      if (!buffer) {
        startedAt = now()
      }
      buffer += key
      clearTimer()
      timer = setTimeoutFn(handleIdle, idleMs)
    },
    reset,
  }
}
