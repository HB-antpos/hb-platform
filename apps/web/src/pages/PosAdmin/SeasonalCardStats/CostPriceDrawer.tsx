import { Alert, Button, Drawer, InputNumber, Skeleton, message } from 'antd'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { getSeasonalCardCostPrices, saveSeasonalCardCostPrices } from '../../../services/seasonalCardStatsService'
import type { SeasonalCardPriceOption, SeasonalCardSupplierCost } from '../../../types/seasonalCardStats'

import {
  EMPTY_VALUE,
  PRICE_OPTIONS,
  buildCostChanges,
  classifyStatsError,
  costDraftKey,
  formatLocalTime,
  formatUnitCost,
  getPriceLabel,
  isAbortError,
  type CostDraft,
} from './logic'

export interface CostPriceDrawerProps {
  open: boolean
  /** 只有管理员能改；其他有统计权限的账号只能看。 */
  canEdit: boolean
  onClose: () => void
  /** 保存成功后让统计重新计算 */
  onSaved: () => void
}

/** 贺卡成本价：供应商 × 价格档，各节日通用。只提交改动过的格子。 */
export default function CostPriceDrawer({ open, canEdit, onClose, onSaved }: CostPriceDrawerProps) {
  const { t } = useTranslation()
  const [suppliers, setSuppliers] = useState<SeasonalCardSupplierCost[] | null>(null)
  const [draft, setDraft] = useState<CostDraft>({})
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [reloadTick, setReloadTick] = useState(0)

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setSuppliers(null)
    setDraft({})
    setError(null)
    getSeasonalCardCostPrices(controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) setSuppliers(items)
      })
      .catch((reason) => {
        if (isAbortError(reason) || controller.signal.aborted) return
        console.error(reason)
        setError(
          classifyStatsError(reason) === 'forbidden'
            ? t('seasonalCardStats.errors.forbidden')
            : t('seasonalCardStats.cost.loadFailed'),
        )
      })
    return () => controller.abort()
    // t 随语言变化，不应因此重新请求并丢掉未保存的改动。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, reloadTick])

  const changes = suppliers ? buildCostChanges(suppliers, draft) : []

  const save = async () => {
    if (!changes.length || saving) return
    setSaving(true)
    try {
      await saveSeasonalCardCostPrices(changes)
      message.success(t('seasonalCardStats.cost.saved'))
      onSaved()
      onClose()
    } catch (reason) {
      console.error(reason)
      message.error(t('seasonalCardStats.cost.saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  const label = (option: SeasonalCardPriceOption) => getPriceLabel(option, t('seasonalCardStats.price.other'))

  return (
    <Drawer
      rootClassName="seasonal-card-stats-drawer"
      open={open}
      width={720}
      destroyOnHidden
      onClose={onClose}
      maskClosable={!changes.length && !saving}
      closable={{ placement: 'end', 'aria-label': t('seasonalCardStats.drawer.close') }}
      title={t('seasonalCardStats.cost.title')}
      footer={
        <div className="seasonal-card-stats-drawer-footer">
          <Button onClick={onClose} disabled={saving}>
            {t('seasonalCardStats.drawer.close')}
          </Button>
          {canEdit ? (
            <Button type="primary" loading={saving} disabled={!changes.length} onClick={save}>
              {t('seasonalCardStats.cost.save')}
            </Button>
          ) : null}
        </div>
      }
    >
      <p className="seasonal-card-stats-muted seasonal-card-stats-cost-hint">
        {canEdit ? t('seasonalCardStats.cost.hint') : t('seasonalCardStats.cost.readOnlyHint')}
      </p>
      {error ? (
        <Alert
          type="error"
          showIcon
          message={error}
          action={
            <Button size="small" onClick={() => setReloadTick((tick) => tick + 1)}>
              {t('seasonalCardStats.errors.retry')}
            </Button>
          }
        />
      ) : !suppliers ? (
        <Skeleton active aria-busy="true" />
      ) : suppliers.length ? (
        <div className="seasonal-card-stats-mini-scroll">
          <table className="seasonal-card-stats-mini-table seasonal-card-stats-cost-table">
            <thead>
              <tr>
                <th scope="col">{t('seasonalCardStats.drawer.supplier')}</th>
                {PRICE_OPTIONS.map((option) => (
                  <th key={option} scope="col" className="is-num">
                    {label(option)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {suppliers.map((supplier) => (
                <tr key={supplier.localSupplierCode}>
                  <th scope="row">
                    {supplier.supplierName}
                    <small className="seasonal-card-stats-unit">
                      {supplier.updatedAt
                        ? t('seasonalCardStats.cost.updated', {
                            time: formatLocalTime(supplier.updatedAt, 'full'),
                            name: supplier.updatedBy === 'SchemaMigration' ? t('seasonalCardStats.cost.system') : supplier.updatedBy || EMPTY_VALUE,
                          })
                        : supplier.localSupplierCode}
                    </small>
                  </th>
                  {PRICE_OPTIONS.map((option) => {
                    const key = costDraftKey(supplier.localSupplierCode, option)
                    const saved = supplier.prices[option]
                    return (
                      <td key={option} className="is-num">
                        {canEdit ? (
                          <InputNumber<number>
                            className="seasonal-card-stats-cost-input"
                            aria-label={t('seasonalCardStats.cost.inputLabel', {
                              supplier: supplier.supplierName,
                              price: label(option),
                            })}
                            controls={false}
                            min={0.0001}
                            max={9999}
                            precision={4}
                            // 库里 4 位小数，显示时去掉多余的 0；正在输入时原样显示，不打断输入。
                            // 空格子这里收到的是空串，必须单独处理，否则 Number('') 会把「未设置」显示成 0。
                            formatter={(value, info) =>
                              info.userTyping ? info.input : `${value ?? ''}` === '' ? '' : String(Number(value))
                            }
                            placeholder={t('seasonalCardStats.cost.unset')}
                            prefix="$"
                            disabled={saving}
                            value={key in draft ? draft[key] : saved}
                            onChange={(value) => setDraft((current) => ({ ...current, [key]: value }))}
                          />
                        ) : (
                          formatUnitCost(saved) ?? t('seasonalCardStats.cost.unset')
                        )}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="seasonal-card-stats-placeholder" role="note">
          {t('seasonalCardStats.cost.empty')}
        </div>
      )}
    </Drawer>
  )
}
