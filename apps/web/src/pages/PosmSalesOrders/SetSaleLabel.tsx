import { useTranslation } from 'react-i18next'

import { SetSaleKind, type PosmSalesOrderDetail } from '../../types/posmSalesOrder'

/** 套装行卖的是哪个子项，还是一整套。不是套装、或者旧小票还没认过的，什么都不显示，和原来一样。 */
export default function SetSaleLabel({ line }: { line: PosmSalesOrderDetail }) {
  const { t } = useTranslation()
  switch (line.setSaleKind) {
    case SetSaleKind.Child: {
      const digits = line.barcode?.trim().slice(-4)
      return (
        <span className="posm-orders-set">
          <span className="posm-orders-set-tag is-child">{t('posmSetSale.child', '子项')}</span>
          <b>{line.setItemNumber}</b>
          {digits ? (
            <span className="posm-orders-muted">{t('posmSetSale.barcodeTail', { digits, defaultValue: '条码尾号 {{digits}}' })}</span>
          ) : null}
        </span>
      )
    }
    case SetSaleKind.WholeSet:
      return (
        <span className="posm-orders-set">
          <span className="posm-orders-set-tag">{t('posmSetSale.whole', '整套')}</span>
          {line.setChildCount ? (
            <span className="posm-orders-muted">
              {t('posmSetSale.wholeNote', { total: line.setChildCount, defaultValue: '{{total}} 个子项各 1 件' })}
            </span>
          ) : null}
        </span>
      )
    case SetSaleKind.Unresolved:
      return (
        <span className="posm-orders-set">
          <span className="posm-orders-set-tag is-unresolved">{t('posmSetSale.unresolved', '没分出子项')}</span>
          <span className="posm-orders-muted">{t('posmSetSale.unresolvedNote', '几个子项的码或价格一样')}</span>
        </span>
      )
    default:
      return null
  }
}
