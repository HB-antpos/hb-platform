import { Button, type ButtonProps } from 'antd'
import { useRef } from 'react'
import { DISPLAY_IMAGE_TYPES } from './localImage'

/** 点一下就选图片文件的按钮。 */
export default function ImageFileButton({ onPick, ...buttonProps }: Omit<ButtonProps, 'onClick'> & { onPick: (file: File) => void }) {
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <>
      <Button {...buttonProps} onClick={() => inputRef.current?.click()} />
      <input
        ref={inputRef}
        type="file"
        accept={DISPLAY_IMAGE_TYPES.join(',')}
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0]
          // 清空才能连续两次选同一个文件
          event.target.value = ''
          if (file) onPick(file)
        }}
      />
    </>
  )
}
