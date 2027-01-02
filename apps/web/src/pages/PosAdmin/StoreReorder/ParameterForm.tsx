import { Button, Checkbox, InputNumber, message } from 'antd'
import { useEffect, useState } from 'react'

import { useKeyedRequest } from '../../../hooks/useKeyedRequest'
import { getReorderSetting, saveReorderSetting } from '../../../services/storeReorderService'
import type { ReorderSupplier } from '../../../types/storeReorder'
import {
  formatAmount,
  inheritedParameters,
  initialParameterDraft,
  isParameterDirty,
  PARAMETER_LIMITS,
  parameterDraftFor,
  planParameterSave,
  type ParameterDraft,
} from './logic'
import { LinkButton } from './parts'
import type { Tr } from './text'

type DayKey = 'orderCycleDays' | 'leadTimeDays' | 'safetyDays'

/** 只读的一行：订货周期 14 天 · 到货 7 天 · 安全 7 天 · 整单起订 $500。现在生效的设置。 */
export function ParameterText({ supplier, tr }: { supplier: ReorderSupplier; tr: Tr }) {
  return (
    <span className="store-reorder-params">
      {[
        tr('params.cycleText', { count: supplier.orderCycleDays }),
        tr('params.leadText', { count: supplier.leadTimeDays }),
        tr('params.safetyText', { count: supplier.safetyDays }),
        typeof supplier.minOrderAmount === 'number' && supplier.minOrderAmount > 0
          ? tr('params.minAmountText', { amount: formatAmount(supplier.minOrderAmount) })
          : null,
      ].filter(Boolean).join(' · ')}
    </span>
  )
}

/**
 * 订货参数（总部）：订货周期、到货天数、安全天数、整单起订金额。
 * 填的是实际在用的数；某一项清空 = 不单独设、跟上一级（输入框里的灰字就是上一级的数）。保存时每一级只存和上一级不一样的项。
 * 勾「只对这家店生效」写这家店单独的设置，不勾写供应商的默认、并且这家店不再单独设。
 * 改完要等下次重新计算才体现在建议量里。
 */
export default function ParameterForm({ storeCode, storeName, supplier, active, tr, errorText, onSaved }: {
  storeCode: string
  storeName: string
  supplier: ReorderSupplier
  active: boolean
  tr: Tr
  errorText: (error: unknown) => string | null
  onSaved: () => void
}) {
  const request = useKeyedRequest(
    JSON.stringify([storeCode, supplier.supplierCode]),
    (signal) => getReorderSetting(storeCode, supplier.supplierCode, signal),
    active,
  )
  const setting = request.data
  const [storeOnly, setStoreOnly] = useState(false)
  const [draft, setDraft] = useState<ParameterDraft | null>(null)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    if (!setting) return
    const initial = initialParameterDraft(setting)
    setStoreOnly(initial.storeOnly)
    setDraft(initial.draft)
  }, [setting])

  if (!setting || !draft) {
    // 还没取到、或者没取到：先显示现在生效的那几个数。
    return (
      <span className="store-reorder-params">
        <ParameterText supplier={supplier} tr={tr} />
        {request.error ? <LinkButton onClick={request.reload}>{tr('actions.retry')}</LinkButton> : null}
      </span>
    )
  }

  const inherited = inheritedParameters(setting, storeOnly)
  const dirty = isParameterDirty(setting, storeOnly, draft)

  const toggle = (next: boolean) => {
    setStoreOnly(next)
    // 换一级就换成那一级现在的数，免得把这家店的数不小心存成所有店的默认。
    setDraft(parameterDraftFor(setting, next))
  }

  const save = async () => {
    setSaving(true)
    try {
      for (const step of planParameterSave(setting, storeCode, storeOnly, draft)) {
        await saveReorderSetting(supplier.supplierCode, step.storeCode, step.parameters)
      }
      message.success(tr('params.saved'))
      onSaved()
    } catch (error) {
      const text = errorText(error)
      if (text) message.error(text)
    } finally {
      // 成没成都重新取：两步里只成了一步的，表单也回到服务器上现在的样子。
      request.reload()
      setSaving(false)
    }
  }

  const days = (key: DayKey, label: string, min: number) => (
    <label className="store-reorder-param">
      {label}
      <InputNumber
        size="small"
        min={min}
        max={PARAMETER_LIMITS.maxDays}
        precision={0}
        placeholder={String(inherited[key] ?? '')}
        value={draft[key]}
        onChange={(value) => setDraft({ ...draft, [key]: typeof value === 'number' ? value : null })}
      />
      {tr('params.days')}
    </label>
  )

  return (
    <div className="store-reorder-params">
      {days('orderCycleDays', tr('params.cycle'), 1)}
      {days('leadTimeDays', tr('params.lead'), 0)}
      {days('safetyDays', tr('params.safety'), 0)}
      {/* 仓库的货走订货购物车、和别的商品一起提交，这一页不核对起订金额：不给填，免得填了以为会拦。 */}
      {supplier.isWarehouse ? null : (
        <label className="store-reorder-param is-amount">
          {tr('params.minAmount')}
          <InputNumber
            size="small"
            min={0}
            max={PARAMETER_LIMITS.maxAmount}
            step={50}
            prefix="$"
            placeholder={typeof inherited.minOrderAmount === 'number' ? String(inherited.minOrderAmount) : tr('params.noMinimum')}
            value={draft.minOrderAmount}
            // 0 和清空一样：这一级不设起订金额，跟上一级（灰字）。后端也把 0 存成空。
            onChange={(value) => setDraft({ ...draft, minOrderAmount: typeof value === 'number' && value > 0 ? value : null })}
          />
        </label>
      )}
      {/* 勾选和保存放在一起换行：一行放不下时不让按钮单独掉到下一行。店名长、屏幕窄时这一组自己可以折行，不被面板裁掉。 */}
      <span className="store-reorder-param is-actions">
        <Checkbox checked={storeOnly} disabled={saving} onChange={(event) => toggle(event.target.checked)}>
          {tr('params.storeOnly', { store: storeName })}
        </Checkbox>
        <Button size="small" loading={saving} disabled={!dirty} onClick={() => void save()}>{tr('params.save')}</Button>
      </span>
      {setting.storeOverride && !storeOnly
        ? <span className="store-reorder-sub">{tr('params.willClearOverride', { store: storeName })}</span>
        : null}
    </div>
  )
}
