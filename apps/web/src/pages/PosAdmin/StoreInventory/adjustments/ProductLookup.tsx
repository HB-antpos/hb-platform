import { Alert, Button, Input, type InputRef } from 'antd'
import { useEffect, useRef, useState } from 'react'

import { ProductInfo } from '../tabParts'
import type { Tr } from '../text'
import { useAdjustmentText } from './text'
import type { ProductLookupState } from './useProductLookup'
import './adjustments.css'

/** 找商品的输入框和结果提示。扫码枪就是打字加回车，所以光标一直留在这里，扫完自动全选，接着扫就会盖掉上一个。 */
export function ProductLookup({ lookup, disabled, tr, errorText }: {
  lookup: ProductLookupState
  disabled: boolean
  tr: Tr
  errorText: (error: unknown) => string | null
}) {
  const t = useAdjustmentText()
  const [code, setCode] = useState('')
  const inputRef = useRef<InputRef>(null)
  const { result, product, loading, error, clear } = lookup
  const lookupError = error ? errorText(error) : null
  // 外面清掉了（登记好一个、要接着登记下一个）：输入框跟着清空，光标回来等下一次扫码。
  const isCleared = lookup.code === ''
  useEffect(() => {
    if (!isCleared) return
    setCode('')
    // 抽屉可能还在滑进来，不让浏览器为了露出光标去滚动页面。
    inputRef.current?.focus({ preventScroll: true })
  }, [isCleared])

  const search = (value: string) => {
    if (!value.trim()) {
      clear()
      return
    }
    void lookup.search(value)
    inputRef.current?.focus({ cursor: 'all' })
  }

  return (
    <div className="store-adjust-lookup">
      {/* 不给 loading：加载中它不收回车，接连扫的第二个会丢。 */}
      <Input.Search
        ref={inputRef}
        aria-label={t('lookup.placeholder')}
        placeholder={t('lookup.placeholder')}
        enterButton={t('lookup.find')}
        allowClear
        disabled={disabled}
        value={code}
        onChange={(event) => setCode(event.target.value)}
        onSearch={search}
      />
      <div aria-live="polite">
        {loading ? <p className="store-inventory-hint">{t('lookup.searching')}</p> : null}
        {lookupError ? <Alert type="error" showIcon message={lookupError} /> : null}
        {result?.status === 'not-found' ? (
          <Alert type="warning" showIcon message={t('lookup.notFound', { code: lookup.code })} />
        ) : null}
        {result?.status === 'not-tracked' ? <Alert type="warning" showIcon message={t('lookup.notTracked')} /> : null}
        {result?.isCaseCode && product ? <Alert type="info" showIcon message={t('lookup.caseCode')} /> : null}
      </div>
      {result?.status === 'choose-product' && !product ? (
        <>
          <p className="store-inventory-hint">{t('lookup.chooseProduct', { count: result.candidates.length })}</p>
          <ul className="store-adjust-candidates">
            {result.candidates.map((candidate) => (
              <li key={candidate.productCode}>
                <ProductInfo product={candidate} tr={tr} />
                <Button size="small" onClick={() => lookup.choose(candidate)}>{t('lookup.choose')}</Button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  )
}
