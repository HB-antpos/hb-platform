import { ControlOutlined } from '@ant-design/icons'
import { Button, Form, InputNumber, message, Modal, Skeleton } from 'antd'
import { useEffect, useState } from 'react'

import { useKeyedRequest } from '../../../../hooks/useKeyedRequest'
import { getStocktakeThresholds, saveStocktakeThresholds } from '../../../../services/storeStocktakeService'
import type { StocktakeThresholds } from '../../../../types/storeStocktake'
import { formatMoney, formatQuantity, round2 } from '../logic'
import { LoadErrorAlert } from '../parts'
import type { Tr } from '../text'
import { useStocktakeText } from './text'

/** 和接口的限制一致。 */
const MAX_THRESHOLD = 100_000

type Draft = { [K in 'largeQuantity' | 'largeAmount']: number | null }

/** 「差得多」的门槛：差几件、差多少钱算差得多。只有能管理分店库存的账号看得到。 */
export default function ThresholdsButton({ storeCode, active, tr, errorText }: {
  storeCode: string
  active: boolean
  tr: Tr
  errorText: (error: unknown) => string | null
}) {
  const t = useStocktakeText()
  const [open, setOpen] = useState(false)
  const [times, setTimes] = useState(0)
  const [saving, setSaving] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  // 每次打开都重新取：别人可能改过。
  const { data, error, loading, reload } = useKeyedRequest(
    times === 0 ? null : JSON.stringify([storeCode, times]),
    (signal) => getStocktakeThresholds(storeCode, signal),
    open && active,
  )
  useEffect(() => setDraft(data ? { largeQuantity: data.largeQuantity, largeAmount: data.largeAmount } : null), [data])
  const loadError = error ? errorText(error) : null

  const save = async (change: { largeQuantity?: number; largeAmount?: number }, describe: (saved: StocktakeThresholds) => string) => {
    setSaving(true)
    try {
      message.success(describe(await saveStocktakeThresholds(storeCode, change)))
      setOpen(false)
    } catch (saveError) {
      const text = errorText(saveError)
      if (text) message.error(text)
    } finally {
      setSaving(false)
    }
  }
  const facts = ({ largeQuantity, largeAmount }: StocktakeThresholds) => ({
    quantity: formatQuantity(largeQuantity),
    amount: formatMoney(largeAmount),
  })

  const field = (key: keyof Draft, label: string, prefix?: string) => (
    <Form.Item label={label}>
      <InputNumber<number>
        aria-label={label}
        style={{ width: '100%' }}
        prefix={prefix}
        min={0.01}
        max={MAX_THRESHOLD}
        controls={false}
        value={draft?.[key]}
        onChange={(value) => setDraft((current) => current && { ...current, [key]: typeof value === 'number' ? round2(value) : null })}
      />
    </Form.Item>
  )

  return (
    <>
      <Button
        size="small"
        icon={<ControlOutlined />}
        onClick={() => {
          setTimes((value) => value + 1)
          setOpen(true)
        }}
      >
        {t('thresholds.title')}
      </Button>
      <Modal
        open={open && active}
        width={420}
        title={t('thresholds.title')}
        // 还在保存时关不掉：关掉又重新打开，保存完会把新打开的关掉。
        onCancel={saving ? undefined : () => setOpen(false)}
        footer={(
          <div className="store-stocktake-thresholds-footer">
            <Button
              disabled={saving || loading || !data || data.isDefault}
              // 两个都不传 = 恢复默认，以后默认值改了也跟着走。
              onClick={() => void save({}, (saved) => t('thresholds.wasReset', facts(saved)))}
            >
              {t('thresholds.reset')}
            </Button>
            <Button disabled={saving} onClick={() => setOpen(false)}>{tr('actions.cancel')}</Button>
            <Button
              type="primary"
              loading={saving}
              disabled={loading || !draft?.largeQuantity || !draft.largeAmount}
              onClick={() => void save(
                { largeQuantity: draft!.largeQuantity!, largeAmount: draft!.largeAmount! },
                (saved) => t('thresholds.saved', facts(saved)),
              )}
            >
              {tr('actions.save')}
            </Button>
          </div>
        )}
      >
        <p className="store-stocktake-explain">{t('thresholds.hint')}</p>
        {loadError ? <LoadErrorAlert message={loadError} tr={tr} onRetry={reload} /> : null}
        {!draft && !loadError ? <Skeleton active title={false} paragraph={{ rows: 4 }} /> : null}
        {draft ? (
          <Form layout="vertical">
            {field('largeQuantity', t('thresholds.quantity'))}
            {field('largeAmount', t('thresholds.amount'), '$')}
          </Form>
        ) : null}
      </Modal>
    </>
  )
}
