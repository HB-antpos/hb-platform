import { Button, Image, message, Radio } from 'antd'
import { useState } from 'react'

import { resolveStocktakeUnclaimed } from '../../../../services/storeStocktakeService'
import type { ResolveStocktakeUnclaimed, StocktakeUnclaimed } from '../../../../types/storeStocktake'
import { ProductLookup } from '../adjustments/ProductLookup'
import { useProductLookup } from '../adjustments/useProductLookup'
import { momentLabel } from '../labels'
import { formatQuantity, isChangedElsewhere } from '../logic'
import { ProductInfo } from '../tabParts'
import type { Tr } from '../text'
import { claimedProduct } from './logic'
import { useStocktakeText } from './text'

/**
 * 盘点时扫到、系统不认识的码：能处理的人给它找到商品，或者标成不用处理（点错了还能再认领）。
 * 盘点单抽屉和待认领抽屉共用。
 */
export default function UnclaimedList({ items, storeCode, canResolve, today, tr, errorText, onChanged }: {
  items: readonly StocktakeUnclaimed[]
  storeCode: string
  canResolve: boolean
  today: string
  tr: Tr
  errorText: (error: unknown) => string | null
  onChanged: () => void
}) {
  const t = useStocktakeText()
  const [claiming, setClaiming] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const resolve = async (item: StocktakeUnclaimed, resolution: ResolveStocktakeUnclaimed) => {
    setSaving(true)
    try {
      const resolved = await resolveStocktakeUnclaimed(item.unclaimedGuid, resolution)
      message.success(resolution.action === 'claim'
        ? t('unclaimed.claimDone', { product: claimedProduct(resolved) })
        : t('unclaimed.dismissDone'))
      setClaiming(null)
      onChanged()
    } catch (error) {
      const text = errorText(error)
      if (text) message.error(text)
      if (isChangedElsewhere(error)) onChanged()
    } finally {
      setSaving(false)
    }
  }

  return (
    <ul className="store-stocktake-codes">
      {items.map((item) => {
        const { unclaimedGuid, code, quantity, areaName, note, photoUrl, status } = item
        const canAct = canResolve && status !== 'claimed'
        return (
          <li key={unclaimedGuid}>
            <div className="store-stocktake-code">
              {photoUrl ? (
                // 照片地址带签名，改一个字符就打不开，不能走会换缩略图地址的商品图组件。
                <Image className="store-stocktake-photo" src={photoUrl} width={56} height={56} alt={t('unclaimed.photoOf', { code })} />
              ) : null}
              <div className="store-stocktake-code-main">
                <b>{code}</b>
                <span>
                  {[
                    areaName || tr('movements.singleCount'),
                    quantity === undefined ? null : t('unclaimed.pieces', { quantity: formatQuantity(quantity) }),
                    note,
                  ].filter(Boolean).join(' · ')}
                </span>
                <small>
                  {t('unclaimed.scanned', { time: momentLabel(item.createdAt, today, tr), name: item.createdByName || tr('system') })}
                </small>
                {status === 'pending' ? null : <ResolvedNote item={item} today={today} t={t} tr={tr} />}
              </div>
              {canAct && claiming !== unclaimedGuid ? (
                <span className="store-stocktake-code-actions">
                  <Button size="small" type="primary" ghost disabled={saving} onClick={() => setClaiming(unclaimedGuid)}>
                    {t('unclaimed.claim')}
                  </Button>
                  {status === 'pending' ? (
                    <Button size="small" disabled={saving} onClick={() => void resolve(item, { action: 'dismiss' })}>
                      {t('unclaimed.dismiss')}
                    </Button>
                  ) : null}
                </span>
              ) : null}
            </div>
            {canAct && claiming === unclaimedGuid ? (
              <ClaimForm
                storeCode={storeCode}
                saving={saving}
                t={t}
                tr={tr}
                errorText={errorText}
                onCancel={() => setClaiming(null)}
                onClaim={(productCode, setCodeId) => void resolve(item, { action: 'claim', productCode, setCodeId })}
              />
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}

/** 已经处理过的：谁什么时候认领到哪个商品、或者标成不用处理。 */
function ResolvedNote({ item, today, t, tr }: { item: StocktakeUnclaimed; today: string; t: Tr; tr: Tr }) {
  const facts = {
    time: item.resolvedAt ? momentLabel(item.resolvedAt, today, tr) : '',
    name: item.resolvedByName || tr('system'),
  }
  return (
    <small>
      {item.status === 'claimed'
        ? t('unclaimed.claimedTo', { ...facts, product: claimedProduct(item) })
        : t('unclaimed.dismissedBy', facts)}
    </small>
  )
}

/** 输货号或条码找到商品；是套装的再选哪个子项。 */
function ClaimForm({ storeCode, saving, t, tr, errorText, onCancel, onClaim }: {
  storeCode: string
  saving: boolean
  t: Tr
  tr: Tr
  errorText: (error: unknown) => string | null
  onCancel: () => void
  onClaim: (productCode: string, setCodeId: string) => void
}) {
  // 扫到的就是某个子项的码，直接选上；换了商品，上一个商品选的子项跟着清掉。
  const [setCodeId, setSetCodeId] = useState<string>()
  const lookup = useProductLookup(storeCode, (_, found) => setSetCodeId(found))
  const { product } = lookup
  const items = product?.children.filter((child) => child.isActive) ?? []

  return (
    <div className="store-stocktake-claim">
      <ProductLookup lookup={lookup} disabled={saving} tr={tr} errorText={errorText} />
      {product ? <ProductInfo product={product} tr={tr} /> : null}
      {items.length > 0 ? (
        <div>
          <p className="store-inventory-hint">{t('unclaimed.whichItem')}</p>
          <Radio.Group
            aria-label={t('unclaimed.whichItem')}
            value={setCodeId}
            options={items.map((child) => ({ value: child.setCodeId, label: child.itemNumber || child.barcode }))}
            onChange={(event) => setSetCodeId(event.target.value as string)}
          />
        </div>
      ) : null}
      <span className="store-stocktake-code-actions">
        <Button
          size="small"
          type="primary"
          loading={saving}
          disabled={!product || (items.length > 0 && !setCodeId)}
          onClick={() => onClaim(product!.productCode, setCodeId ?? '')}
        >
          {t('unclaimed.confirm')}
        </Button>
        <Button size="small" disabled={saving} onClick={onCancel}>{tr('actions.cancel')}</Button>
      </span>
    </div>
  )
}
