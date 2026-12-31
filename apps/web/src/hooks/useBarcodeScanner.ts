import { useEffect, useRef } from 'react'

import { createBarcodeKeyBuffer } from './barcodeKeyBuffer'

interface UseBarcodeScannerOptions {
  enabled: boolean
  /**
   * 暂停交付但保持监听，给页面短暂忙碌（如查询请求在途）用。
   * 不要把忙碌写进 enabled：停用会清空缓冲、停止收键，连扫时下一枪只剩后半段，残码会被当成新条码去查。
   * 暂停期间照常收键：扫完时仍在暂停就整码丢弃，已恢复就交付完整条码。
   */
  paused?: boolean
  minLength?: number
  idleMs?: number
  resetMs?: number
  onScan?: (value: string) => void
}

function isEditableElement(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) {
    return false
  }

  if (target.isContentEditable) {
    return true
  }

  const tagName = target.tagName.toLowerCase()
  if (tagName === 'input' || tagName === 'textarea' || tagName === 'select') {
    return true
  }

  return Boolean(target.closest('input, textarea, select, [contenteditable="true"], .ant-input, .ant-input-affix-wrapper'))
}

export function useBarcodeScanner({
  enabled,
  paused = false,
  minLength = 3,
  idleMs = 300,
  resetMs = 2000,
  onScan,
}: UseBarcodeScannerOptions) {
  const onScanRef = useRef(onScan)
  onScanRef.current = onScan
  // 渲染期同步更新：忙碌状态一变，正在收集的这一枪按最新状态决定交付或丢弃。
  const pausedRef = useRef(paused)
  pausedRef.current = paused

  useEffect(() => {
    if (!enabled) {
      return undefined
    }

    const buffer = createBarcodeKeyBuffer({
      minLength,
      idleMs,
      resetMs,
      isPaused: () => pausedRef.current,
      onScan: (value) => {
        setTimeout(() => onScanRef.current?.(value), 0)
      },
      setTimeoutFn: (callback, ms) => window.setTimeout(callback, ms),
      clearTimeoutFn: (handle) => window.clearTimeout(handle as number),
    })

    const handleKeyDown = (event: KeyboardEvent) => {
      buffer.handleKey({
        key: event.key,
        ignored: event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey,
        editableTarget: isEditableElement(event.target),
      })
    }

    window.addEventListener('keydown', handleKeyDown, true)

    return () => {
      window.removeEventListener('keydown', handleKeyDown, true)
      buffer.reset()
    }
  }, [enabled, idleMs, minLength, resetMs])
}
