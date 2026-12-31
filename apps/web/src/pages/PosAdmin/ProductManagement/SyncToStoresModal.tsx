import { EyeOutlined, InfoCircleOutlined, ReloadOutlined, SearchOutlined, ShopOutlined, TagOutlined, ExportOutlined } from '@ant-design/icons'
import { Alert, Button, Checkbox, Empty, Input, Modal, Radio, Space, Spin, Tag, Typography, theme } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import type { CSSProperties, ReactNode } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { MeasuredTable } from '../../../components/MeasuredTable'
import { previewSyncProductsToStores } from '../../../services/posProductService'
import type {
  SyncProductsToStoresField,
  SyncProductsToStoresMode,
  SyncProductsToStoresPreview,
  SyncProductsToStoresPreviewRow,
  SyncProductsToStoresRequest,
} from '../../../types/posProduct'
import { RequestError } from '../../../utils/request'
import {
  LABEL_AFFECTING_FIELDS,
  PREVIEW_VISIBLE_ROWS,
  SYNC_TO_STORES_FIELDS,
  SYNC_TO_STORES_I18N,
  buildPreviewStats,
  buildSyncToStoresRequest,
  createDefaultSyncToStoresState,
  filterStoresByKeyword,
  findRetailSourceMismatches,
  formatSyncDiscount,
  formatSyncMoney,
  getStoreRecordCount,
  resolveMasterFieldValue,
  resolvePreviewOutcomeView,
  storesWithRecords,
  type PreviewStatTone,
  type SyncResultView,
  type SyncStoreOption,
  type SyncToStoresFormState,
} from './syncToStoresLogic'

const I18N = SYNC_TO_STORES_I18N
/** 改条件后等用户停手再预览，避免每点一个分店就打一次接口。 */
const PREVIEW_DEBOUNCE_MS = 350

export interface SyncToStoresModalProps {
  open: boolean
  productCodes: string[]
  /** 已按当前账号可管理范围过滤过的启用分店。 */
  storeOptions: SyncStoreOption[]
  /** 「只重试失败的分店」时带入上次的选项；不传则用默认值。 */
  initialState?: SyncToStoresFormState
  submitting: boolean
  onCancel: () => void
  onSubmit: (request: SyncProductsToStoresRequest) => void
}

export default function SyncToStoresModal({
  open,
  productCodes,
  storeOptions,
  initialState,
  submitting,
  onCancel,
  onSubmit,
}: SyncToStoresModalProps) {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const [state, setState] = useState<SyncToStoresFormState>(() => initialState ?? createDefaultSyncToStoresState())
  const [storeKeyword, setStoreKeyword] = useState('')
  const [preview, setPreview] = useState<SyncProductsToStoresPreview | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const previewSeqRef = useRef(0)

  // 每次打开都从头开始（或带入重试的选项），不沿用上一次弹窗里的勾选。
  useEffect(() => {
    if (!open) return
    setState(initialState ?? createDefaultSyncToStoresState())
    setStoreKeyword('')
    setPreview(null)
    setPreviewError(null)
  }, [open, initialState])

  const request = useMemo(() => buildSyncToStoresRequest(productCodes, state), [productCodes, state])
  const requestKey = JSON.stringify(request)

  // 预览：分店为空时后端只回商品主档值和各店已有记录数，用来标「无记录」。
  useEffect(() => {
    if (!open || !productCodes.length) return
    const seq = ++previewSeqRef.current
    const controller = new AbortController()
    const previewRequest: SyncProductsToStoresRequest = request.fields.length ? request : { ...request, storeCodes: [] }
    setPreviewLoading(true)
    const timer = window.setTimeout(() => {
      previewSyncProductsToStores(previewRequest, controller.signal)
        .then((data) => {
          if (seq !== previewSeqRef.current) return
          setPreview(data)
          setPreviewError(null)
        })
        .catch((error: unknown) => {
          if (seq !== previewSeqRef.current || controller.signal.aborted) return
          if (error instanceof RequestError && error.status === 499) return
          setPreviewError(error instanceof Error && error.message ? error.message : t(`${I18N}.preview.failed`))
        })
        .finally(() => {
          if (seq === previewSeqRef.current) setPreviewLoading(false)
        })
    }, PREVIEW_DEBOUNCE_MS)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
    // requestKey 已涵盖 request 的全部内容。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, requestKey])

  const products = preview?.products ?? []
  const recordCounts = preview?.storeRecordCounts ?? {}
  const visibleStores = useMemo(() => filterStoresByKeyword(storeOptions, storeKeyword), [storeOptions, storeKeyword])
  const storeCodesWithRecords = useMemo(() => storesWithRecords(storeOptions, recordCounts), [storeOptions, recordCounts])
  const selectedSet = useMemo(() => new Set(state.storeCodes), [state.storeCodes])
  const allSelected = storeOptions.length > 0 && storeOptions.every((option) => selectedSet.has(option.value))
  const someSelected = state.storeCodes.length > 0 && !allSelected
  const onlyWithRecordsSelected =
    storeCodesWithRecords.length > 0 &&
    state.storeCodes.length === storeCodesWithRecords.length &&
    storeCodesWithRecords.every((code) => selectedSet.has(code))
  const storeNameByCode = useMemo(() => new Map(storeOptions.map((option) => [option.value, option.label])), [storeOptions])

  const update = (patch: Partial<SyncToStoresFormState>) => setState((current) => ({ ...current, ...patch }))
  const toggleStore = (code: string, checked: boolean) =>
    setState((current) => ({
      ...current,
      // 保持分店原有顺序，方便和预览表对照。
      storeCodes: checked
        ? storeOptions.map((option) => option.value).filter((value) => value === code || current.storeCodes.includes(value))
        : current.storeCodes.filter((value) => value !== code),
    }))
  const toggleField = (field: SyncProductsToStoresField, checked: boolean) =>
    setState((current) => ({
      ...current,
      fields: checked ? SYNC_TO_STORES_FIELDS.filter((item) => item === field || current.fields.includes(item)) : current.fields.filter((item) => item !== field),
    }))

  const headerProduct = products.length === 1 ? products[0] : null
  const retailMismatches = findRetailSourceMismatches(products)
  const hasLabelFields = state.fields.some((field) => LABEL_AFFECTING_FIELDS.has(field))
  const canSubmit = productCodes.length > 0 && state.storeCodes.length > 0 && state.fields.length > 0 && !submitting

  const sectionTitle = (index: number, title: string, extra?: ReactNode, right?: ReactNode) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '16px 0 8px' }}>
      <span style={stepBadgeStyle(token.colorPrimary)}>{index}</span>
      <Typography.Text strong>{title}</Typography.Text>
      {extra ? <Typography.Text type="secondary" style={{ fontSize: 12 }}>{extra}</Typography.Text> : null}
      {right ? <span style={{ marginLeft: 'auto' }}>{right}</span> : null}
    </div>
  )

  const renderMasterValue = (field: SyncProductsToStoresField) => {
    if (field === 'isSpecialProduct') return <Typography.Text type="secondary">{t(`${I18N}.fields.perProduct`)}</Typography.Text>
    const value = resolveMasterFieldValue(products, field)
    if (value.kind === 'unknown') return <Typography.Text type="secondary">--</Typography.Text>
    if (value.kind === 'mixed') return <Typography.Text type="secondary">{t(`${I18N}.fields.perProduct`)}</Typography.Text>
    if (value.kind === 'missing') {
      return (
        <Typography.Text type="secondary">
          {field === 'discountRate' ? t(`${I18N}.fields.discountNotSet`) : t(`${I18N}.fields.emptySkip`)}
        </Typography.Text>
      )
    }
    if (field === 'isAutoPricing') return <span>{value.text === 'yes' ? t(`${I18N}.yes`) : t(`${I18N}.no`)}</span>
    return <Typography.Text strong={field === 'retailPrice'}>{value.text}</Typography.Text>
  }

  const previewBody = (() => {
    if (!state.fields.length) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t(`${I18N}.preview.noFields`)} />
    if (!state.storeCodes.length) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t(`${I18N}.preview.noStores`)} />
    if (previewError) {
      return <Alert type="error" showIcon message={t(`${I18N}.preview.failed`)} description={previewError} />
    }
    if (!preview || !preview.totalStores) {
      return <div style={{ padding: 48, textAlign: 'center' }}><Spin /></div>
    }
    const stats = buildPreviewStats(preview, state.mode)
    const rows = preview.rows.slice(0, PREVIEW_VISIBLE_ROWS)
    return (
      <>
        <div style={{ display: 'grid', gridTemplateColumns: `repeat(${Math.min(stats.length, 5)}, minmax(0, 1fr))`, gap: 8, marginBottom: 12 }}>
          {stats.map((stat) => (
            <div key={stat.key} style={{ padding: '4px 0' }}>
              <div style={{ fontSize: 22, fontWeight: 600, lineHeight: 1.2, fontVariantNumeric: 'tabular-nums', color: statColor(stat.tone, stat.value, token) }}>
                {stat.value}
              </div>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>{t(`${I18N}.stats.${stat.key}`)}</Typography.Text>
            </div>
          ))}
        </div>
        <MeasuredTable<SyncProductsToStoresPreviewRow>
          metricId="pos-admin.product-management.sync-to-stores-preview"
          size="small"
          pagination={false}
          rowKey={(row) => `${row.storeCode}|${row.productCode}`}
          columns={buildPreviewColumns(
            preview.totalProducts > 1,
            state.fields.includes('discountRate') && preview.rows.some((row) => row.discountRateBefore != null || row.discountRateAfter != null),
            storeNameByCode,
            t,
            token.colorTextTertiary,
          )}
          dataSource={rows}
          scroll={{ y: 320 }}
        />
        <Typography.Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 8 }}>
          {preview.totalRows > rows.length
            ? t(`${I18N}.preview.truncated`, { total: preview.totalRows, shown: rows.length })
            : t(`${I18N}.preview.total`, { total: preview.totalRows })}
        </Typography.Text>
      </>
    )
  })()

  const modeAlert = (() => {
    if (!preview || !state.storeCodes.length || !hasLabelFields) return null
    if (state.mode === 'DirectUpdate' && preview.retailChangedStoreCount > 0) {
      const price = headerProduct ? formatSyncMoney(headerProduct.retailPrice) : ''
      return (
        <Alert
          type="warning"
          showIcon
          style={{ marginTop: 12 }}
          message={price
            ? t(`${I18N}.alerts.directSingle`, { count: preview.retailChangedStoreCount, price })
            : t(`${I18N}.alerts.direct`, { count: preview.retailChangedStoreCount })}
        />
      )
    }
    if (state.mode === 'NotifyStores' && preview.priceUpdateCount > 0) {
      return <Alert type="info" showIcon style={{ marginTop: 12 }} message={t(`${I18N}.alerts.notify`, { count: preview.priceUpdateCount })} />
    }
    return null
  })()

  return (
    <Modal
      open={open}
      width={1240}
      destroyOnHidden
      onCancel={onCancel}
      title={
        <Space size={8}>
          <ShopOutlined style={{ color: token.colorPrimary }} />
          <span>{t(`${I18N}.title`)}</span>
          <Typography.Text type="secondary" style={{ fontWeight: 400 }}>
            {t(`${I18N}.selectedProducts`, { count: productCodes.length })}
          </Typography.Text>
        </Space>
      }
      styles={{ body: { maxHeight: '74vh', overflowY: 'auto', overflowX: 'hidden' } }}
      footer={
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            <InfoCircleOutlined /> {t(`${I18N}.footerHint`)}
          </Typography.Text>
          <Space>
            <Button onClick={onCancel}>{t(`${I18N}.cancel`)}</Button>
            <Button type="primary" disabled={!canSubmit} loading={submitting} onClick={() => onSubmit(request)}>
              {t(`${I18N}.confirm`, { count: state.storeCodes.length })}
            </Button>
          </Space>
        </div>
      }
    >
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 440px) minmax(0, 1fr)', gap: 24, alignItems: 'start' }}>
        <div>
          <div style={{ padding: '10px 12px', borderRadius: token.borderRadiusLG, background: token.colorFillQuaternary }}>
            {headerProduct ? (
              <>
                <Typography.Text strong>{headerProduct.itemNumber || '--'}</Typography.Text>{' '}
                <Typography.Text>{headerProduct.productName}</Typography.Text>
              </>
            ) : (
              <Typography.Text>
                {products.length
                  ? t(`${I18N}.productList`, { count: productCodes.length, items: products.slice(0, 6).map((item) => item.itemNumber || item.productCode).join('、') })
                  : t(`${I18N}.selectedProducts`, { count: productCodes.length })}
              </Typography.Text>
            )}
          </div>

          {sectionTitle(
            1,
            t(`${I18N}.stores.title`),
            t(`${I18N}.stores.selected`, { selected: state.storeCodes.length, total: storeOptions.length }),
            <Input
              allowClear
              size="small"
              prefix={<SearchOutlined />}
              placeholder={t(`${I18N}.stores.search`)}
              value={storeKeyword}
              onChange={(event) => setStoreKeyword(event.target.value)}
              style={{ width: 150 }}
            />,
          )}
          <div style={{ border: `1px solid ${token.colorBorderSecondary}`, borderRadius: token.borderRadiusLG, padding: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 8 }}>
              <Checkbox
                checked={allSelected}
                indeterminate={someSelected}
                disabled={!storeOptions.length}
                onChange={(event) => update({ storeCodes: event.target.checked ? storeOptions.map((option) => option.value) : [] })}
              >
                {t(`${I18N}.stores.selectAll`, { count: storeOptions.length })}
              </Checkbox>
              <Checkbox
                checked={onlyWithRecordsSelected}
                disabled={!storeCodesWithRecords.length}
                onChange={(event) => update({ storeCodes: event.target.checked ? storeCodesWithRecords : [] })}
              >
                {t(`${I18N}.stores.onlyWithRecords`, { count: storeCodesWithRecords.length })}
              </Checkbox>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '6px 8px', maxHeight: 176, overflowY: 'auto', overflowX: 'hidden' }}>
              {visibleStores.map((option) => {
                const recordCount = getStoreRecordCount(recordCounts, option.value)
                const showNoRecord = preview !== null && recordCount === 0
                const showPartial = preview !== null && productCodes.length > 1 && recordCount > 0 && recordCount < productCodes.length
                const checked = selectedSet.has(option.value)
                // 勾选框不带文字：antd 的文字区不能收缩，长店名 + 「无记录」会把格子撑出横向滚动条。
                return (
                  <div
                    key={option.value}
                    role="checkbox"
                    aria-checked={checked}
                    tabIndex={-1}
                    onClick={() => toggleStore(option.value, !checked)}
                    style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, cursor: 'pointer' }}
                    title={`${option.label} (${option.value})`}
                  >
                    <Checkbox checked={checked} onClick={(event) => event.stopPropagation()} onChange={(event) => toggleStore(option.value, event.target.checked)} />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>{option.label}</span>
                    {showNoRecord ? <Tag style={tinyTagStyle}>{t(`${I18N}.stores.noRecord`)}</Tag> : null}
                    {showPartial ? <Tag style={tinyTagStyle}>{`${recordCount}/${productCodes.length}`}</Tag> : null}
                  </div>
                )
              })}
              {!visibleStores.length ? <Typography.Text type="secondary">{t(`${I18N}.stores.empty`)}</Typography.Text> : null}
            </div>
          </div>

          {sectionTitle(2, t(`${I18N}.fields.title`), t(`${I18N}.fields.hint`))}
          <div style={{ border: `1px solid ${token.colorBorderSecondary}`, borderRadius: token.borderRadiusLG }}>
            <div style={{ ...fieldRowStyle, background: token.colorFillQuaternary, fontWeight: 600, fontSize: 12 }}>
              <span>{t(`${I18N}.fields.field`)}</span>
              <span style={{ textAlign: 'right' }}>{t(`${I18N}.fields.master`)}</span>
              <span style={{ textAlign: 'center' }}>{t(`${I18N}.fields.affectsLabel`)}</span>
            </div>
            {SYNC_TO_STORES_FIELDS.map((field) => (
              <div key={field} style={{ ...fieldRowStyle, borderTop: `1px solid ${token.colorBorderSecondary}` }}>
                <Checkbox checked={state.fields.includes(field)} onChange={(event) => toggleField(field, event.target.checked)}>
                  {t(`${I18N}.fields.${field}`)}
                  {field === 'discountRate' || field === 'isSpecialProduct' ? (
                    <Typography.Text type="secondary" style={{ fontSize: 12, marginLeft: 4 }}>{t(`${I18N}.fields.${field}Note`)}</Typography.Text>
                  ) : null}
                </Checkbox>
                <span style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{renderMasterValue(field)}</span>
                <span style={{ textAlign: 'center' }}>
                  {LABEL_AFFECTING_FIELDS.has(field)
                    ? <Tag color="orange" style={{ marginInlineEnd: 0 }}>{t(`${I18N}.yes`)}</Tag>
                    : <Typography.Text type="secondary">{t(`${I18N}.no`)}</Typography.Text>}
                </span>
              </div>
            ))}
          </div>

          {sectionTitle(3, t(`${I18N}.mode.title`))}
          <Radio.Group value={state.mode} onChange={(event) => update({ mode: event.target.value as SyncProductsToStoresMode })} style={{ width: '100%' }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              {(['DirectUpdate', 'NotifyStores'] as const).map((mode) => {
                const active = state.mode === mode
                return (
                  <div
                    key={mode}
                    onClick={() => update({ mode })}
                    style={{
                      cursor: 'pointer',
                      padding: 12,
                      borderRadius: token.borderRadiusLG,
                      border: `1px solid ${active ? token.colorPrimary : token.colorBorderSecondary}`,
                      background: active ? token.colorPrimaryBg : token.colorBgContainer,
                    }}
                  >
                    <Radio value={mode}><Typography.Text strong>{t(`${I18N}.mode.${mode}.title`)}</Typography.Text></Radio>
                    <div style={{ fontSize: 12, color: token.colorTextSecondary, margin: '6px 0 0 24px', lineHeight: 1.6 }}>
                      {t(`${I18N}.mode.${mode}.description`)}
                    </div>
                    {mode === 'DirectUpdate' ? (
                      <div style={{ margin: '8px 0 0 24px' }} onClick={(event) => event.stopPropagation()}>
                        <Checkbox
                          checked={state.onlyFillEmpty}
                          disabled={state.mode !== 'DirectUpdate'}
                          onChange={(event) => update({ onlyFillEmpty: event.target.checked })}
                        >
                          <span style={{ fontSize: 12 }}>{t(`${I18N}.mode.onlyFillEmpty`)}</span>
                        </Checkbox>
                      </div>
                    ) : null}
                  </div>
                )
              })}
            </div>
          </Radio.Group>
          <Space direction="vertical" size={4} style={{ marginTop: 12 }}>
            <Checkbox checked={state.skipSpecialProducts} onChange={(event) => update({ skipSpecialProducts: event.target.checked })}>
              {t(`${I18N}.options.skipSpecial`)}
            </Checkbox>
            <Checkbox
              checked={state.mode === 'NotifyStores' ? true : state.createPriceTasks}
              disabled={state.mode === 'NotifyStores'}
              onChange={(event) => update({ createPriceTasks: event.target.checked })}
            >
              {t(state.mode === 'NotifyStores' ? `${I18N}.options.createTasksNotify` : `${I18N}.options.createTasks`)}
            </Checkbox>
          </Space>
        </div>

        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
            <EyeOutlined style={{ color: token.colorPrimary }} />
            <Typography.Text strong>{t(`${I18N}.preview.title`)}</Typography.Text>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>{t(`${I18N}.preview.hint`)}</Typography.Text>
            {previewLoading ? <Spin size="small" style={{ marginLeft: 'auto' }} /> : null}
          </div>
          <div style={{ border: `1px solid ${token.colorBorderSecondary}`, borderRadius: token.borderRadiusLG, padding: 12, opacity: previewLoading && preview ? 0.6 : 1, transition: 'opacity 120ms' }}>
            {previewBody}
          </div>
          {modeAlert}
          {retailMismatches.length && state.fields.includes('retailPrice') ? (
            <Alert
              type="info"
              showIcon
              style={{ marginTop: 12 }}
              message={
                <div style={{ fontSize: 12 }}>
                  <div>{t(`${I18N}.alerts.retailSource`)}</div>
                  {retailMismatches.slice(0, 5).map((item) => (
                    <div key={item.productCode} style={{ fontVariantNumeric: 'tabular-nums' }}>
                      {t(`${I18N}.alerts.retailSourceItem`, {
                        item: item.itemNumber || item.productCode,
                        warehouse: formatSyncMoney(item.retailPrice),
                        product: formatSyncMoney(item.productRetailPrice),
                      })}
                    </div>
                  ))}
                </div>
              }
            />
          ) : null}
          {preview && !preview.priceTasksAvailable && hasLabelFields ? (
            <Alert type="warning" showIcon style={{ marginTop: 12 }} message={t(`${I18N}.alerts.tasksUnavailable`)} />
          ) : null}
        </div>
      </div>
    </Modal>
  )
}

function buildPreviewColumns(
  showProduct: boolean,
  showDiscount: boolean,
  storeNameByCode: Map<string, string>,
  t: (key: string, options?: Record<string, unknown>) => string,
  mutedColor: string,
): ColumnsType<SyncProductsToStoresPreviewRow> {
  const columns: ColumnsType<SyncProductsToStoresPreviewRow> = [
    {
      // 多个商品时货号并进分店列第二行，省出一列给「结果」。
      title: showProduct ? `${t(`${I18N}.columns.store`)} / ${t(`${I18N}.columns.item`)}` : t(`${I18N}.columns.store`),
      key: 'store',
      width: showProduct ? 124 : 104,
      ellipsis: true,
      render: (_, row) => {
        const store = row.storeName || storeNameByCode.get(row.storeCode) || row.storeCode
        if (!showProduct) return store
        return (
          <div style={{ lineHeight: 1.3 }}>
            <div style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{store}</div>
            <div style={{ fontSize: 12, color: mutedColor, overflow: 'hidden', textOverflow: 'ellipsis' }} title={row.productName ?? undefined}>
              {row.itemNumber || row.productCode}
            </div>
          </div>
        )
      },
    },
  ]
  columns.push(
    {
      title: t(`${I18N}.columns.retail`),
      key: 'retail',
      width: 128,
      align: 'right',
      render: (_, row) => renderChange(row.hasRecord, row.retailPriceBefore, row.retailPriceAfter, formatSyncMoney, t, mutedColor),
    },
    {
      title: t(`${I18N}.columns.purchase`),
      key: 'purchase',
      width: 116,
      align: 'right',
      render: (_, row) => renderChange(row.hasRecord, row.purchasePriceBefore, row.purchasePriceAfter, formatSyncMoney, t, mutedColor),
    },
  )
  if (showDiscount) {
    columns.push({
      title: t(`${I18N}.columns.discount`),
      key: 'discount',
      width: 88,
      align: 'right',
      render: (_, row) => renderChange(row.hasRecord, row.discountRateBefore, row.discountRateAfter, formatSyncDiscount, t, mutedColor),
    })
  }
  columns.push(
    {
      title: t(`${I18N}.columns.autoPricing`),
      key: 'autoPricing',
      width: 76,
      render: (_, row) => {
        const yesNo = (value: boolean | null | undefined) => (value ? t(`${I18N}.yes`) : t(`${I18N}.no`))
        if (!row.hasRecord) return yesNo(row.isAutoPricingAfter)
        if (row.isAutoPricingAfter === null || row.isAutoPricingAfter === undefined || row.isAutoPricingAfter === row.isAutoPricingBefore) {
          return yesNo(row.isAutoPricingBefore)
        }
        return `${yesNo(row.isAutoPricingBefore)} → ${yesNo(row.isAutoPricingAfter)}`
      },
    },
    {
      // 不定宽：占剩余空间，保证「结果」始终在可视区。
      title: t(`${I18N}.columns.outcome`),
      key: 'outcome',
      render: (_, row) => {
        const view = resolvePreviewOutcomeView(row.outcome)
        // 已有「需改价」这次转成「待换标签」时特别说明，店员那边的任务会变样。
        const converted = row.existingTaskKind === 'PriceUpdate' && row.outcome === 'LabelOnly'
        const refreshed = !converted && !!row.existingTaskKind && (row.outcome === 'LabelOnly' || row.outcome === 'PriceUpdate')
        return (
          <span>
            <Tag color={view.color} style={{ marginInlineEnd: 4 }}>{t(`${I18N}.outcome.${view.key}`)}</Tag>
            {converted ? <Typography.Text type="secondary" style={{ fontSize: 12, display: 'block' }}>{t(`${I18N}.outcome.converted`)}</Typography.Text> : null}
            {refreshed ? <Typography.Text type="secondary" style={{ fontSize: 12, display: 'block' }}>{t(`${I18N}.outcome.refreshed`)}</Typography.Text> : null}
          </span>
        )
      },
    },
  )
  return columns
}

/** 现值 → 新值：没变只显示现值；变了把旧值划掉、新值加粗；没记录 / 空值写「无」「空」。 */
function renderChange(
  hasRecord: boolean,
  before: number | null | undefined,
  after: number | null | undefined,
  format: (value: number | null | undefined) => string,
  t: (key: string) => string,
  mutedColor: string,
): ReactNode {
  const beforeText = format(before)
  const afterText = format(after)
  if (!afterText || afterText === beforeText) return beforeText || <span style={{ color: mutedColor }}>--</span>
  const fromText = !hasRecord ? t(`${I18N}.none`) : beforeText || t(`${I18N}.empty`)
  const strike = hasRecord && !!beforeText
  return (
    <span style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
      <span style={{ color: mutedColor, textDecoration: strike ? 'line-through' : undefined }}>{fromText}</span>
      {' → '}
      <strong>{afterText}</strong>
    </span>
  )
}

function statColor(tone: PreviewStatTone, value: number, token: ReturnType<typeof theme.useToken>['token']): string {
  if (value === 0) return token.colorTextTertiary
  switch (tone) {
    case 'warning':
      return token.colorWarning
    case 'danger':
      return token.colorError
    case 'info':
      return token.colorPrimary
    case 'muted':
      return token.colorTextSecondary
    default:
      return token.colorText
  }
}

function stepBadgeStyle(color: string): CSSProperties {
  return {
    width: 18,
    height: 18,
    borderRadius: '50%',
    background: color,
    color: '#fff',
    fontSize: 12,
    lineHeight: '18px',
    textAlign: 'center',
    flex: 'none',
  }
}

const fieldRowStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) 120px 72px',
  alignItems: 'center',
  gap: 8,
  padding: '6px 12px',
}

const tinyTagStyle: CSSProperties = { marginInlineEnd: 0, fontSize: 11, lineHeight: '16px', paddingInline: 4 }

export interface SyncToStoresResultContentProps {
  view: SyncResultView
  productCount: number
  storeCount: number
  fieldsText: string
  message?: string
  failureMessages: string[]
  storeName: (storeCode: string) => string
  onRetryFailed?: () => void
  onViewTasks?: () => void
}

/** 结果弹窗正文：分店价格块和换标签任务块分开写，失败分店单独列表，底部给重试 / 查看任务。 */
export function SyncToStoresResultContent({
  view,
  productCount,
  storeCount,
  fieldsText,
  message,
  failureMessages,
  storeName,
  onRetryFailed,
  onViewTasks,
}: SyncToStoresResultContentProps) {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const blockStyle: CSSProperties = { border: `1px solid ${token.colorBorderSecondary}`, borderRadius: token.borderRadiusLG, padding: '10px 12px' }
  const stat = (label: string, value: number, color?: string) => (
    <div key={label}>
      <div style={{ fontSize: 20, fontWeight: 600, fontVariantNumeric: 'tabular-nums', color: value ? color : token.colorTextTertiary }}>{value}</div>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>{label}</Typography.Text>
    </div>
  )
  const taskStats = view.tasks
    ? [
        { label: t(`${I18N}.result.tasks.labelOnly`), value: view.tasks.labelOnly, color: token.colorWarning },
        { label: t(`${I18N}.result.tasks.priceUpdate`), value: view.tasks.priceUpdate, color: token.colorError },
        { label: t(`${I18N}.result.tasks.converted`), value: view.tasks.converted },
        { label: t(`${I18N}.result.tasks.refreshed`), value: view.tasks.refreshed },
        { label: t(`${I18N}.result.tasks.unchanged`), value: view.tasks.unchanged },
        { label: t(`${I18N}.result.tasks.notNotified`), value: view.tasks.notNotified },
        { label: t(`${I18N}.result.tasks.closed`), value: view.tasks.closed },
      ].filter((item, index) => index < 2 || item.value > 0)
    : []

  return (
    <Space direction="vertical" size={10} style={{ width: '100%' }}>
      <Typography.Text type="secondary">
        {t(`${I18N}.result.summary`, {
          products: productCount,
          stores: storeCount,
          mode: t(`${I18N}.mode.${view.mode}.title`),
          fields: fieldsText,
        })}
      </Typography.Text>
      {message ? <Typography.Text type="secondary">{message}</Typography.Text> : null}
      <div style={blockStyle}>
        <Typography.Text strong>{t(`${I18N}.result.prices.title`)}</Typography.Text>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8, marginTop: 6 }}>
          {stat(t(`${I18N}.result.prices.updated`), view.updated)}
          {stat(t(`${I18N}.result.prices.created`), view.created, token.colorPrimary)}
          {stat(t(`${I18N}.result.prices.skippedSpecial`), view.skippedSpecial)}
          {stat(t(`${I18N}.result.prices.failedStores`), view.failedStores, token.colorError)}
        </div>
      </div>
      {view.tasks ? (
        <div style={{ ...blockStyle, background: token.colorWarningBg, borderColor: token.colorWarningBorder }}>
          <Typography.Text strong><TagOutlined /> {t(`${I18N}.result.tasks.title`)}</Typography.Text>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8, marginTop: 6 }}>
            {taskStats.map((item) => stat(item.label, item.value, item.color))}
          </div>
          {view.tasks.storeCodes.length ? (
            <Typography.Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 6 }}>
              {t(`${I18N}.result.tasks.stores`, { stores: view.tasks.storeCodes.map(storeName).join('、') })}
            </Typography.Text>
          ) : null}
        </div>
      ) : null}
      {view.taskError ? <Alert type="warning" showIcon message={t(`${I18N}.result.taskError`)} description={view.taskError} /> : null}
      {failureMessages.length ? (
        <div style={blockStyle}>
          <Typography.Text strong>{t(`${I18N}.result.failures`)}</Typography.Text>
          <div style={{ whiteSpace: 'pre-wrap', fontSize: 12, marginTop: 6, maxHeight: 160, overflowY: 'auto' }}>
            {failureMessages.join('\n')}
          </div>
        </div>
      ) : null}
      {onRetryFailed || onViewTasks ? (
        <Space wrap>
          {onRetryFailed ? (
            <Button icon={<ReloadOutlined />} onClick={onRetryFailed}>
              {t(`${I18N}.result.retryFailed`, { count: view.failedStoreCodes.length })}
            </Button>
          ) : null}
          {onViewTasks ? (
            <Button type="primary" ghost icon={<ExportOutlined />} onClick={onViewTasks}>
              {t(`${I18N}.result.viewTasks`)}
            </Button>
          ) : null}
        </Space>
      ) : null}
    </Space>
  )
}
