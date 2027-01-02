import { Form, Input, message, Modal, type InputRef } from 'antd'
import { useEffect, useRef, useState } from 'react'

import { createStocktakeArea, removeStocktakeArea, updateStocktakeArea } from '../../../../services/storeStocktakeService'
import type { StocktakeArea } from '../../../../types/storeStocktake'
import { isChangedElsewhere } from '../logic'
import type { Tr } from '../text'
import { useStocktakeText } from './text'

const MAX_NAME_LENGTH = 50

export type AreaTask =
  | { kind: 'create' }
  | { kind: 'rename' | 'deactivate' | 'remove'; area: StocktakeArea }

/** 新增、改名、停用、删除一个区域。停用和删除要先说清楚会怎样，再确认。 */
export default function AreaDialog({ task, open, storeCode, tr, errorText, onClose, onChanged }: {
  task: AreaTask
  open: boolean
  storeCode: string
  tr: Tr
  errorText: (error: unknown) => string | null
  onClose: () => void
  onChanged: () => void
}) {
  const t = useStocktakeText()
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const inputRef = useRef<InputRef>(null)
  // 每打开一次从头填：改名先带上现在的名字。
  useEffect(() => setName(task.kind === 'rename' ? task.area.name : ''), [task])

  const isNaming = task.kind === 'create' || task.kind === 'rename'
  const trimmed = name.trim()
  const unchanged = task.kind === 'rename' && trimmed === task.area.name

  const run = async (): Promise<string> => {
    switch (task.kind) {
      case 'create':
        return t('areaDialog.added', { area: (await createStocktakeArea(storeCode, trimmed)).name })
      case 'rename':
        return t('areaDialog.renamed', { area: (await updateStocktakeArea(task.area.areaGuid, { name: trimmed })).name })
      case 'deactivate':
        await updateStocktakeArea(task.area.areaGuid, { isActive: false })
        return t('areaDialog.deactivated', { area: task.area.name })
      case 'remove':
        return await removeStocktakeArea(task.area.areaGuid)
          ? t('areaDialog.removed', { area: task.area.name })
          : t('areaDialog.keptInactive', { area: task.area.name })
    }
  }

  const submit = async () => {
    if (saving || (isNaming && (!trimmed || unchanged))) return
    setSaving(true)
    try {
      message.success(await run())
      onClose()
      onChanged()
    } catch (error) {
      const text = errorText(error)
      if (text) message.error(text)
      if (isChangedElsewhere(error)) onChanged()
    } finally {
      setSaving(false)
    }
  }

  const titles = {
    create: () => t('areas.add'),
    rename: (area: StocktakeArea) => t('areaDialog.renameTitle', { area: area.name }),
    deactivate: (area: StocktakeArea) => t('areaDialog.deactivateTitle', { area: area.name }),
    remove: (area: StocktakeArea) => t('areaDialog.removeTitle', { area: area.name }),
  }
  const okTexts = {
    create: t('areas.add'),
    rename: tr('actions.save'),
    deactivate: t('areas.deactivate'),
    remove: t('areas.remove'),
  }

  return (
    <Modal
      open={open}
      width={440}
      title={task.kind === 'create' ? titles.create() : titles[task.kind](task.area)}
      okText={okTexts[task.kind]}
      okButtonProps={{ danger: !isNaming, disabled: isNaming && (!trimmed || unchanged) }}
      cancelText={tr('actions.cancel')}
      confirmLoading={saving}
      destroyOnHidden
      // 弹窗画出来之前输入框是藏着的，autoFocus 不起作用，要等打开了再把光标放进去。
      afterOpenChange={(opened) => opened && inputRef.current?.focus({ cursor: 'end' })}
      onOk={submit}
      // 还在保存时关不掉：关掉又打开别的区域，保存完会把那个关掉。
      onCancel={saving ? undefined : onClose}
    >
      {isNaming ? (
        <Form layout="vertical" onFinish={submit}>
          <Form.Item label={t('areaDialog.name')} style={{ marginBottom: 0 }}>
            <Input
              ref={inputRef}
              aria-label={t('areaDialog.name')}
              placeholder={t('areaDialog.namePlaceholder')}
              maxLength={MAX_NAME_LENGTH}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </Form.Item>
        </Form>
      ) : (
        <p className="store-stocktake-explain">
          {task.kind === 'deactivate' ? t('areaDialog.deactivateHint') : t('areaDialog.removeHint')}
        </p>
      )}
    </Modal>
  )
}
