import { CheckCircleOutlined, CopyOutlined, PlusOutlined, ScanOutlined } from '@ant-design/icons'
import {
  Alert,
  Button,
  Image,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Radio,
  Space,
  Switch,
  Tag,
  Tooltip,
  Typography,
  message,
  theme,
} from 'antd'
import type { InputRef } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import type { ClipboardEvent as ReactClipboardEvent, ReactNode } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { MeasuredTable } from '../../../../components/MeasuredTable'
import { useSnapshotSort } from '../../../../hooks/useSnapshotSort'
import { registerPageMessages } from '../../../../i18n/registerPageMessages'
import {
  getStoreProductCodePage,
  getStoreProductMaintenanceDetail,
  saveStoreProductSetCodeSnapshot,
  type ProductCodeMode,
  type StoreProductMaintenanceDetail,
} from '../../../../services/storeProductSetCodeMaintenanceService'
import { copyTextToClipboard } from '../../../../utils/clipboard'
import {
  applySetCodeColumnPaste,
  validateSetCodeDrafts,
  type SetCodeColumnPasteResult,
  type SetCodeDraftEdits,
  type SetCodeDraftRow,
  type SetCodePasteField,
} from '../../ProductManagement/setCodeColumnPaste'
import {
  resolveProductSetCodeMaintenanceLoadState,
  type LoadedSetCodeRow,
  type MaintenanceSetCodeDraftRow,
} from './productSetCodeMaintenanceLoadState'
import setCodeMaintenanceMessagesEn from './setCodeMaintenanceMessages.en.json'
import setCodeMaintenanceMessagesZh from './setCodeMaintenanceMessages.zh.json'
import {
  findBarcodeIndex,
  normalizeScannedBarcode,
  previewSetChildPurchaseAllocation,
  summarizeSetCodeChanges,
  type SetCodeChangeSummary,
  type SetCodeSnapshotRow,
} from './setCodeMaintenanceSummary'

// 进货单页与分店商品价格页共用本弹窗，新增文案随弹窗代码块懒注册，不进首屏 i18n 包
registerPageMessages({ zh: setCodeMaintenanceMessagesZh, en: setCodeMaintenanceMessagesEn })

type ProductSetCodeMaintenanceModalProps = {
  open: boolean
  productCode?: string
  storeCode?: string
  /** 只读查看：非超级管理员从分店商品价格页打开时使用，隐藏全部修改入口 */
  readOnly?: boolean
  /** 打开后高亮并滚动到这条条码（列表通过子项条码搜到商品时传入） */
  focusBarcode?: string
  onClose: () => void
  onSaved?: () => void | Promise<void>
}

const PAGE_SIZE = 100
const MAX_PAGE_COUNT = 100
const MAX_PASTE_ROWS = PAGE_SIZE * MAX_PAGE_COUNT
// 保存确认里最多逐条列出的变更数，其余合并成「另有 N 项」
const MAX_CONFIRM_LIST_ITEMS = 8
const FOCUS_ROW_CLASS = 'set-code-maintenance-focus-row'

function getRowId(row: SetCodeDraftRow) {
  return row.id || row._rowId || ''
}

function formatMoney(value?: number | null) {
  return value == null || !Number.isFinite(value) ? '-' : `$${value.toFixed(2)}`
}

function hasOwnRetailEdit(edit?: SetCodeDraftEdits[string]) {
  return Boolean(edit) && Object.prototype.hasOwnProperty.call(edit, 'setRetailPrice')
}

function createTemporaryRow(
  productCode: string,
  mode: ProductCodeMode,
  index: number,
): MaintenanceSetCodeDraftRow {
  return {
    _rowId: `invoice_set_code_${Date.now()}_${index}_${Math.random().toString(36).slice(2)}`,
    productCode,
    setBarcode: '',
    setRetailPrice: mode === 2 ? 0 : undefined,
    isActive: true,
    sourceSetType: mode,
  }
}

async function loadAllSetCodeRows(
  productCode: string,
  storeCode: string,
  type: ProductCodeMode,
): Promise<LoadedSetCodeRow[]> {
  const rowsById = new Map<string, LoadedSetCodeRow>()
  const seenPageSignatures = new Set<string>()
  let expectedTotal = 0

  for (let page = 1; page <= MAX_PAGE_COUNT; page += 1) {
    const result = await getStoreProductCodePage(productCode, {
      storeCode,
      type,
      page,
      pageSize: PAGE_SIZE,
    })
    expectedTotal = result.totalCount
    const signature = JSON.stringify(result.items.map((row) => [row.setCodeId, row.barcode, row.retailPrice]))
    if (seenPageSignatures.has(signature)) throw new Error('商品条码分页未向后推进')
    seenPageSignatures.add(signature)

    result.items.forEach((row) => {
      if (!row.setCodeId) throw new Error('商品条码缺少唯一标识')
      if (row.setType !== type) throw new Error('商品条码类型与查询类型不一致')
      rowsById.set(row.setCodeId, {
        id: row.setCodeId,
        _rowId: row.setCodeId,
        productCode: row.productCode,
        setBarcode: row.barcode ?? '',
        setPurchasePrice: row.purchasePrice ?? undefined,
        setRetailPrice: row.retailPrice ?? undefined,
        isActive: row.isActive,
        setProductCode: row.setProductCode,
      })
    })

    if (!result.hasMore) break
    if (page === MAX_PAGE_COUNT) throw new Error('商品条码分页超过安全上限')
  }

  if (rowsById.size !== expectedTotal) {
    throw new Error(`商品条码分页数量不一致：应有 ${expectedTotal} 条，实际读取 ${rowsById.size} 条`)
  }
  return Array.from(rowsById.values())
}

export default function ProductSetCodeMaintenanceModal({
  open,
  productCode,
  storeCode,
  readOnly = false,
  focusBarcode,
  onClose,
  onSaved,
}: ProductSetCodeMaintenanceModalProps) {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const [modalApi, modalContextHolder] = Modal.useModal()
  const normalizedProductCode = productCode?.trim() ?? ''
  const normalizedStoreCode = storeCode?.trim() ?? ''
  const [product, setProduct] = useState<StoreProductMaintenanceDetail | null>(null)
  const [mode, setMode] = useState<ProductCodeMode>(2)
  const [draftRows, setRows] = useState<MaintenanceSetCodeDraftRow[]>([])
  const [baselineProductType, setBaselineProductType] = useState<number | null>(null)
  const [baselineRows, setBaselineRows] = useState<MaintenanceSetCodeDraftRow[]>([])
  const [edits, setEdits] = useState<SetCodeDraftEdits>({})
  const [selectedPasteField, setSelectedPasteField] = useState<SetCodePasteField | null>(null)
  const [canSwitchMode, setCanSwitchMode] = useState(false)
  const [integrityError, setIntegrityError] = useState<string | null>(null)
  const [repairMultiCodeCount, setRepairMultiCodeCount] = useState(0)
  const [loading, setLoading] = useState(false)
  const [ready, setReady] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [scanValue, setScanValue] = useState('')
  const [highlightBarcode, setHighlightBarcode] = useState<string | undefined>(undefined)
  const requestSequenceRef = useRef(0)
  const saveInFlightRef = useRef(false)
  // 保存确认框打开期间再点「保存」不再弹第二个确认框
  const confirmOpenRef = useRef(false)
  const tableWrapRef = useRef<HTMLDivElement>(null)
  const scanInputRef = useRef<InputRef>(null)
  // 点列头排一次（输入时不会实时重排）；按「编辑后的值」排，和屏幕上看到的一致。
  // 粘贴、保存、校验和「第 N 行」提示都基于排序后的 rows，保证与屏幕上的序号一致。
  const {
    displayItems: rows,
    sortOrderOf,
    onTableChange,
    resetSort,
  } = useSnapshotSort({
    items: draftRows,
    getId: getRowId,
    getValue: (row, field) => {
      const rowId = getRowId(row)
      if (field === 'setBarcode') return edits[rowId]?.setBarcode ?? row.setBarcode
      if (field === 'setRetailPrice') {
        return Object.prototype.hasOwnProperty.call(edits[rowId] ?? {}, 'setRetailPrice')
          ? edits[rowId].setRetailPrice
          : row.setRetailPrice
      }
      return (row as unknown as Record<string, unknown>)[field]
    },
  })

  const loadLatestData = useCallback(async (showErrorMessage = true) => {
    const requestSequence = requestSequenceRef.current + 1
    requestSequenceRef.current = requestSequence
    setLoading(true)
    setReady(false)
    resetSort()
    setLoadError(null)
    setIntegrityError(null)
    setRepairMultiCodeCount(0)

    if (!normalizedProductCode || !normalizedStoreCode) {
      if (requestSequence !== requestSequenceRef.current) return false
      setRows([])
      setBaselineProductType(null)
      setBaselineRows([])
      setProduct(null)
      setCanSwitchMode(false)
      setLoading(false)
      if (showErrorMessage) {
        message.error(t('posAdmin.invoiceDetail.setCodeMaintenanceNeedsStore', '当前进货单缺少分店，无法维护商品多码/套装'))
      }
      return false
    }

    try {
      const [detail, typeOneRows, typeTwoRows] = await Promise.all([
        getStoreProductMaintenanceDetail(normalizedProductCode, normalizedStoreCode),
        loadAllSetCodeRows(normalizedProductCode, normalizedStoreCode, 1),
        loadAllSetCodeRows(normalizedProductCode, normalizedStoreCode, 2),
      ])
      if (requestSequence !== requestSequenceRef.current) return false

      const loadState = resolveProductSetCodeMaintenanceLoadState({
        productType: detail.productType,
        typeOneRows,
        typeTwoRows,
      })

      setProduct(detail)
      setMode(loadState.mode)
      setRows(loadState.rows)
      setBaselineProductType(detail.productType ?? null)
      setBaselineRows(loadState.baselineRows)
      setEdits({})
      setSelectedPasteField(null)
      setCanSwitchMode(loadState.canSwitchMode)
      setRepairMultiCodeCount(loadState.repairMultiCodeCount)
      if (loadState.hasIntegrityError) {
        setIntegrityError(t(
          'posAdmin.invoiceDetail.setCodeTypeMismatch',
          '商品类型与现有条码类型不一致，已停止编辑；请先在商品管理中核对数据。',
        ))
      } else {
        setIntegrityError(null)
      }
      setReady(loadState.ready)
      return loadState.ready
    } catch {
      if (requestSequence !== requestSequenceRef.current) return false
      const errorMessage = t('posAdmin.invoiceDetail.loadSetCodeMaintenanceFailed', '加载商品多码/套装数据失败')
      // 加载失败时清空上一轮数据，避免把旧快照误当成当前商品的可编辑状态。
      setProduct(null)
      setRows([])
      setBaselineProductType(null)
      setBaselineRows([])
      setEdits({})
      setSelectedPasteField(null)
      setCanSwitchMode(false)
      setRepairMultiCodeCount(0)
      setReady(false)
      setLoadError(errorMessage)
      if (showErrorMessage) {
        message.error(errorMessage)
      }
      return false
    } finally {
      if (requestSequence === requestSequenceRef.current) setLoading(false)
    }
  }, [normalizedProductCode, normalizedStoreCode, resetSort, t])

  useEffect(() => {
    if (!open) {
      requestSequenceRef.current += 1
      setProduct(null)
      setRows([])
      setBaselineProductType(null)
      setBaselineRows([])
      setEdits({})
      setSelectedPasteField(null)
      setCanSwitchMode(false)
      setIntegrityError(null)
      setRepairMultiCodeCount(0)
      setReady(false)
      setLoadError(null)
      setLoading(false)
      setScanValue('')
      setHighlightBarcode(undefined)
      return
    }
    setScanValue('')
    setHighlightBarcode(focusBarcode?.trim() || undefined)
    void loadLatestData()
  }, [focusBarcode, loadLatestData, open])

  // 只读或不可编辑时一律不改草稿
  const editable = ready && !loading && !saving && !readOnly

  const readEffectiveBarcode = (row: SetCodeDraftRow) =>
    String(edits[getRowId(row)]?.setBarcode ?? row.setBarcode ?? '')

  const readEffectiveRetail = (row: SetCodeDraftRow) => {
    const edit = edits[getRowId(row)]
    return hasOwnRetailEdit(edit) ? edit.setRetailPrice : row.setRetailPrice
  }

  // 套装进货价分摊预估：本店主商品进货价按启用子项零售价占比拆开，与后端算法一致。
  // 排序键用子项商品编码（后端按它决定尾差归属）；新行保存时才生成编码，按添加顺序排在已有行之后。
  const mainPurchasePrice = product?.storePrice?.purchasePrice ?? null
  const mainRetailPrice = product?.storePrice?.retailPrice ?? null
  const allocationPreview = useMemo(() => {
    if (mode !== 1) return new Map<string, number>()
    return previewSetChildPurchaseAllocation(
      rows.map((row, index) => ({
        key: getRowId(row),
        sortKey: row.setProductCode || `￿${String(index).padStart(6, '0')}`,
        retailPrice: readEffectiveRetail(row),
        isActive: row.isActive !== false,
      })),
      mainPurchasePrice,
    )
  }, [edits, mainPurchasePrice, mode, rows]) // eslint-disable-line react-hooks/exhaustive-deps

  // 与加载时的基线对比，得到未保存的新增 / 删除 / 修改，用于底部提示、关闭确认和保存确认
  const changeSummary = useMemo<SetCodeChangeSummary>(() => summarizeSetCodeChanges(
    baselineRows.map((row) => ({
      id: row.id,
      barcode: String(row.setBarcode ?? ''),
      retailPrice: mode === 1 ? row.setRetailPrice : undefined,
      isActive: row.isActive !== false,
    })),
    rows.map((row) => ({
      id: row.id,
      barcode: readEffectiveBarcode(row),
      retailPrice: mode === 1 ? readEffectiveRetail(row) : undefined,
      isActive: row.isActive !== false,
    })),
  ), [baselineRows, edits, mode, rows]) // eslint-disable-line react-hooks/exhaustive-deps

  const isHighlightedRow = (row: SetCodeDraftRow) => {
    if (!highlightBarcode) return false
    return findBarcodeIndex([readEffectiveBarcode(row)], highlightBarcode) === 0
  }

  // 定位到命中 / 刚扫入的条码所在行
  useEffect(() => {
    if (!ready || !highlightBarcode) return
    const frame = window.requestAnimationFrame(() => {
      tableWrapRef.current
        ?.querySelector(`.${FOCUS_ROW_CLASS}`)
        ?.scrollIntoView({ block: 'nearest' })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [highlightBarcode, ready, rows.length])

  const typeLabel = (type?: number | null) => type === 1
    ? t('posAdmin.setCodeMaintenance.typeSet', '套装')
    : type === 2
      ? t('posAdmin.setCodeMaintenance.typeMulti', '多码')
      : t('posAdmin.setCodeMaintenance.typeNormal', '普通')

  const updateRowEdit = (row: SetCodeDraftRow, patch: SetCodeDraftEdits[string]) => {
    const rowId = getRowId(row)
    if (!rowId) return
    setEdits((current) => ({ ...current, [rowId]: { ...current[rowId], ...patch } }))
  }

  const setRowActive = (row: SetCodeDraftRow, isActive: boolean) => {
    const rowId = getRowId(row)
    if (!rowId || !editable) return
    setRows((current) => current.map((item) => (getRowId(item) === rowId ? { ...item, isActive } : item)))
  }

  const reportPasteResult = (result: SetCodeColumnPasteResult) => {
    if (result.error === 'multiple_columns') {
      message.warning(t('posAdmin.products.pasteMultipleColumns', '一次只能粘贴一列 Excel 数据'))
      return false
    }
    if (result.error === 'missing_target') {
      setSelectedPasteField(null)
      message.warning(t('posAdmin.products.pasteTargetMissing', '粘贴起始行已变化，请重新选择'))
      return false
    }
    if (result.error === 'too_many_rows') {
      message.warning(t('posAdmin.products.pasteTooManyRows', '粘贴后条码行数不能超过 {{max}} 行，本次粘贴未生效', { max: MAX_PASTE_ROWS }))
      return false
    }
    if (result.error === 'duplicate_barcode') {
      message.error(t('posAdmin.products.duplicateBarcodeAtRows', '条码 {{barcode}} 在第 {{rows}} 行重复', {
        barcode: result.duplicateBarcode || '-',
        rows: result.duplicateRowNumbers?.join('、') || '-',
      }))
      return false
    }
    if (result.invalidCount > 0) {
      message.warning(t('posAdmin.products.pasteInvalidRetailPrices', '已跳过 {{count}} 个无效零售价，原值保持不变', { count: result.invalidCount }))
    } else if (result.appliedCount > 0) {
      message.success(t('posAdmin.products.setCodePasteResult', '已粘贴 {{applied}} 个值，跳过 {{blank}} 个空单元格，自动新增 {{added}} 行', {
        applied: result.appliedCount,
        blank: result.skippedBlankCount,
        added: result.addedCount,
      }))
    }
    return true
  }

  const handlePaste = (
    event: ReactClipboardEvent<HTMLElement>,
    field: SetCodePasteField,
    startRowId?: string,
  ) => {
    if (readOnly || !product || !ready || loading || saving || (mode === 2 && field === 'setRetailPrice')) return
    event.preventDefault()
    setSelectedPasteField(field)
    const result = applySetCodeColumnPaste({
      rows,
      edits,
      startRowId,
      field,
      clipboardText: event.clipboardData.getData('text/plain'),
      createRow: (index) => createTemporaryRow(product.productCode, mode, index),
      maxRows: MAX_PASTE_ROWS,
    })
    if (!reportPasteResult(result)) return
    setRows(result.rows as MaintenanceSetCodeDraftRow[])
    setEdits(result.edits)
  }

  const renderPasteHeader = (label: string, field: SetCodePasteField, enabled = true) => {
    if (!enabled || readOnly) return label
    const selected = selectedPasteField === field
    return (
      <button
        type="button"
        aria-pressed={selected}
        aria-label={t('posAdmin.invoiceDetail.selectExcelPasteColumn', '选择 {{column}} Excel 粘贴列', { column: label })}
        disabled={!ready || loading || saving}
        // 点列头文字是选中粘贴列，不能冒泡成排序；排序由列头空白处/箭头触发。
        onClick={(event) => {
          event.stopPropagation()
          setSelectedPasteField(field)
        }}
        onPaste={(event) => handlePaste(event, field)}
        style={{
          appearance: 'none',
          border: `1px solid ${selected ? token.colorPrimaryBorder : 'transparent'}`,
          borderRadius: token.borderRadiusSM,
          background: selected ? token.colorPrimaryBg : 'transparent',
          color: 'inherit',
          cursor: !ready || loading || saving ? 'not-allowed' : 'copy',
          font: 'inherit',
          lineHeight: 'inherit',
          margin: '-2px -6px',
          padding: '2px 6px',
        }}
      >
        {label}
      </button>
    )
  }

  const addRow = () => {
    if (!product || !editable) return
    const row = createTemporaryRow(product.productCode, mode, rows.length)
    setRows((current) => [...current, row])
    setEdits((current) => ({
      ...current,
      [getRowId(row)]: { setBarcode: '', setRetailPrice: row.setRetailPrice },
    }))
  }

  // 扫码枪 / 手输回车添加一行；已存在则定位到那一行，不重复添加
  const handleScanAdd = () => {
    if (!product || !editable) return
    const barcode = normalizeScannedBarcode(scanValue)
    if (!barcode) return
    setScanValue('')
    if (product.barcode && findBarcodeIndex([product.barcode], barcode) === 0) {
      message.warning(t('posAdmin.setCodeMaintenance.scanIsMainBarcode', '这是主商品自己的条码，不用再添加'))
      return
    }
    const existingIndex = findBarcodeIndex(rows.map(readEffectiveBarcode), barcode)
    if (existingIndex >= 0) {
      setHighlightBarcode(barcode)
      message.info(t('posAdmin.setCodeMaintenance.scanDuplicate', '条码 {{barcode}} 已在第 {{row}} 行', {
        barcode,
        row: existingIndex + 1,
      }))
      return
    }
    if (rows.length >= MAX_PASTE_ROWS) {
      message.warning(t('posAdmin.products.pasteTooManyRows', '粘贴后条码行数不能超过 {{max}} 行，本次粘贴未生效', { max: MAX_PASTE_ROWS }))
      return
    }
    const row = createTemporaryRow(product.productCode, mode, rows.length)
    setRows((current) => [...current, row])
    setEdits((current) => ({
      ...current,
      [getRowId(row)]: { setBarcode: barcode, setRetailPrice: row.setRetailPrice },
    }))
    setHighlightBarcode(barcode)
  }

  const deleteRow = (row: SetCodeDraftRow) => {
    const rowId = getRowId(row)
    if (!rowId) return
    setRows((current) => current.filter((item) => getRowId(item) !== rowId))
    setEdits((current) => {
      const next = { ...current }
      delete next[rowId]
      return next
    })
  }

  const applyModeSwitch = (nextMode: ProductCodeMode) => {
    setMode(nextMode)
    setSelectedPasteField(null)
    setRows([])
    setEdits({})
  }

  // 只有服务端没有任何条码时才能切换类型；已添加但未保存的行会被清空，先确认
  const requestModeSwitch = (nextMode: ProductCodeMode) => {
    if (rows.length === 0) {
      applyModeSwitch(nextMode)
      return
    }
    modalApi.confirm({
      title: t('posAdmin.setCodeMaintenance.switchConfirmTitle', '切换为「{{type}}」？', { type: typeLabel(nextMode) }),
      content: t('posAdmin.setCodeMaintenance.switchConfirmContent', '已添加的 {{count}} 行还没保存，切换后会清空。', { count: rows.length }),
      okText: t('posAdmin.setCodeMaintenance.switchConfirmOk', '切换'),
      cancelText: t('common.cancel', '取消'),
      onOk: () => applyModeSwitch(nextMode),
    })
  }

  const closeModal = () => {
    if (saveInFlightRef.current) return
    if (readOnly || changeSummary.total === 0) {
      onClose()
      return
    }
    // 有未保存的修改时先确认，避免误点关闭丢掉整批录入
    modalApi.confirm({
      title: t('posAdmin.setCodeMaintenance.discardTitle', '放弃未保存的修改？'),
      content: t('posAdmin.setCodeMaintenance.discardContent', '还有 {{count}} 处修改没保存，关闭后会丢失。', { count: changeSummary.total }),
      okText: t('posAdmin.setCodeMaintenance.discardOk', '放弃修改'),
      okButtonProps: { danger: true },
      cancelText: t('posAdmin.setCodeMaintenance.keepEditing', '继续编辑'),
      onOk: () => onClose(),
    })
  }

  const describeRow = (row: SetCodeSnapshotRow) => (
    <>
      <Typography.Text code>{row.barcode.trim() || '-'}</Typography.Text>
      {mode === 1 && row.retailPrice != null ? <span>{formatMoney(row.retailPrice)}</span> : null}
      {!row.isActive ? <Tag>{t('posAdmin.setCodeMaintenance.disabled', '停用')}</Tag> : null}
    </>
  )

  const describeModification = (before: SetCodeSnapshotRow, after: SetCodeSnapshotRow) => {
    const parts: string[] = []
    if (before.barcode.trim() !== after.barcode.trim()) {
      parts.push(t('posAdmin.setCodeMaintenance.barcodeChange', '条码 {{from}} → {{to}}', {
        from: before.barcode.trim() || '-',
        to: after.barcode.trim() || '-',
      }))
    }
    if (mode === 1 && formatMoney(before.retailPrice) !== formatMoney(after.retailPrice)) {
      parts.push(t('posAdmin.setCodeMaintenance.retailChange', '零售价 {{from}} → {{to}}', {
        from: formatMoney(before.retailPrice),
        to: formatMoney(after.retailPrice),
      }))
    }
    if (before.isActive !== after.isActive) {
      const label = (active: boolean) => active
        ? t('posAdmin.setCodeMaintenance.enabled', '启用')
        : t('posAdmin.setCodeMaintenance.disabled', '停用')
      parts.push(t('posAdmin.setCodeMaintenance.activeChange', '{{from}} → {{to}}', {
        from: label(before.isActive),
        to: label(after.isActive),
      }))
    }
    return parts.join('；')
  }

  const renderConfirmContent = (typeChanged: boolean) => {
    const lines: { key: string; tag: ReactNode; body: ReactNode }[] = [
      ...changeSummary.added.map((row, index) => ({
        key: `added-${index}`,
        tag: <Tag color="green">{t('posAdmin.setCodeMaintenance.changeAdded', '新增')}</Tag>,
        body: describeRow(row),
      })),
      ...changeSummary.deleted.map((row, index) => ({
        key: `deleted-${index}`,
        tag: <Tag color="red">{t('posAdmin.setCodeMaintenance.changeDeleted', '删除')}</Tag>,
        body: describeRow(row),
      })),
      ...changeSummary.modified.map(({ before, after }, index) => ({
        key: `modified-${index}`,
        tag: <Tag color="blue">{t('posAdmin.setCodeMaintenance.changeModified', '修改')}</Tag>,
        body: (
          <>
            <Typography.Text code>{after.barcode.trim() || '-'}</Typography.Text>
            <span>{describeModification(before, after)}</span>
          </>
        ),
      })),
    ]
    const visibleLines = lines.slice(0, MAX_CONFIRM_LIST_ITEMS)
    return (
      <Space direction="vertical" size={8} style={{ width: '100%', marginTop: 8 }}>
        {typeChanged ? (
          <div>{t('posAdmin.setCodeMaintenance.changeTypeLine', '商品类型：{{from}} → {{to}}', {
            from: typeLabel(baselineProductType),
            to: typeLabel(mode),
          })}</div>
        ) : null}
        {repairMultiCodeCount > 0 ? (
          <div>{t('posAdmin.setCodeMaintenance.changeRepairLine', '{{count}} 条历史多条码将转为套装子项', { count: repairMultiCodeCount })}</div>
        ) : null}
        {visibleLines.length > 0 ? (
          <div style={{ border: `1px solid ${token.colorBorderSecondary}`, borderRadius: token.borderRadius, padding: '4px 10px' }}>
            {visibleLines.map((line) => (
              <div key={line.key} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '4px 0' }}>
                {line.tag}
                {line.body}
              </div>
            ))}
            {lines.length > visibleLines.length ? (
              <div style={{ color: token.colorTextSecondary, padding: '4px 0' }}>
                {t('posAdmin.setCodeMaintenance.changeMore', '另有 {{count}} 项未列出', { count: lines.length - visibleLines.length })}
              </div>
            ) : null}
          </div>
        ) : null}
        <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', columnGap: 12, rowGap: 4 }}>
          <span style={{ color: token.colorTextSecondary }}>{t('posAdmin.setCodeMaintenance.scopeLabel', '生效范围')}</span>
          <span>{t('posAdmin.setCodeMaintenance.scopeValue', '全部启用分店；收银端商品目录同步后生效')}</span>
          {mode === 1 ? (
            <>
              <span style={{ color: token.colorTextSecondary }}>{t('posAdmin.setCodeMaintenance.allocationLabel', '进货价分摊')}</span>
              <span>{t('posAdmin.setCodeMaintenance.allocationValue', '保存后各分店按各自主商品进货价重新分摊')}</span>
            </>
          ) : null}
        </div>
      </Space>
    )
  }

  const handleSave = async () => {
    if (readOnly || !product || !ready || integrityError || loading || saveInFlightRef.current || confirmOpenRef.current || !normalizedStoreCode) return
    const rowsSnapshot = rows.map((row) => ({ ...row }))
    const editsSnapshot: SetCodeDraftEdits = Object.fromEntries(
      Object.entries(edits).map(([rowId, edit]) => [rowId, { ...edit }]),
    )
    const validationRows = mode === 2
      ? rowsSnapshot.map((row) => ({ ...row, setRetailPrice: 0 }))
      : rowsSnapshot
    const validationEdits = mode === 2
      ? Object.fromEntries(validationRows.map((row) => [getRowId(row), { ...editsSnapshot[getRowId(row)], setRetailPrice: 0 }]))
      : editsSnapshot
    const validation = validateSetCodeDrafts(validationRows, validationEdits)
    if (!validation.valid) {
      if (validation.reason === 'barcode_required') {
        message.error(t('posAdmin.products.barcodeRequiredAtRow', '第 {{row}} 行条码不能为空', { row: validation.rowNumbers[0] }))
      } else if (validation.reason === 'retail_price_required') {
        message.error(t('posAdmin.products.retailPriceRequiredAtRow', '第 {{row}} 行零售价不能为空', { row: validation.rowNumbers[0] }))
      } else {
        message.error(t('posAdmin.products.duplicateBarcodeAtRows', '条码 {{barcode}} 在第 {{rows}} 行重复', {
          barcode: validation.barcode || '-',
          rows: validation.rowNumbers.join('、'),
        }))
      }
      return
    }

    if (mode === 1) {
      const zeroPriceRowIndex = rowsSnapshot.findIndex((row) => {
        const edit = editsSnapshot[getRowId(row)]
        const retailPrice = edit && Object.prototype.hasOwnProperty.call(edit, 'setRetailPrice')
          ? edit.setRetailPrice
          : row.setRetailPrice
        return retailPrice !== undefined && retailPrice !== null && retailPrice <= 0
      })
      if (zeroPriceRowIndex >= 0) {
        message.error(t(
          'posAdmin.invoiceDetail.retailPriceMustBePositive',
          '第 {{row}} 行套装零售价必须大于 0',
          { row: zeroPriceRowIndex + 1 },
        ))
        return
      }
    }

    // 套装 ⇄ 多码之间改类型算修改；普通商品没有任何条码时保存没有意义
    const typeChanged = baselineProductType !== mode
      && (baselineProductType === 1 || baselineProductType === 2 || rowsSnapshot.length > 0)
    if (changeSummary.total === 0 && repairMultiCodeCount === 0 && !typeChanged) {
      message.info(t('posAdmin.setCodeMaintenance.nothingToSave', '没有需要保存的修改'))
      return
    }

    // 保存对全部启用分店生效，先列出本次变更让用户确认
    confirmOpenRef.current = true
    const confirmed = await new Promise<boolean>((resolve) => {
      modalApi.confirm({
        title: t('posAdmin.setCodeMaintenance.confirmSaveTitle', '确认保存 {{code}} 的{{type}}？', {
          code: product.itemNumber || product.productCode,
          type: typeLabel(mode),
        }),
        content: renderConfirmContent(typeChanged),
        width: 560,
        okText: t('posAdmin.setCodeMaintenance.confirmSaveOk', '确认保存'),
        cancelText: t('posAdmin.setCodeMaintenance.backToEdit', '返回修改'),
        onOk: () => resolve(true),
        onCancel: () => resolve(false),
      })
    })
    confirmOpenRef.current = false
    if (!confirmed || saveInFlightRef.current) return

    const readEffectiveRow = (row: SetCodeDraftRow) => {
      const edit = editsSnapshot[getRowId(row)] ?? {}
      return {
        barcode: String(edit.setBarcode ?? row.setBarcode ?? '').trim(),
        retailPrice: mode === 1
          ? (Object.prototype.hasOwnProperty.call(edit, 'setRetailPrice') ? edit.setRetailPrice : row.setRetailPrice) ?? undefined
          : undefined,
        isActive: row.isActive !== false,
      }
    }

    const targetItems = rowsSnapshot.map((row) => {
      const effective = readEffectiveRow(row)
      return {
        setCodeId: row.id,
        barcode: effective.barcode,
        retailPrice: effective.retailPrice,
        setType: mode,
        isActive: effective.isActive,
      }
    })
    const expectedSnapshot = targetItems
      .map((item) => [item.barcode, mode === 1 ? item.retailPrice : null, item.isActive])
      .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)))
    const matchesTargetSnapshot = (
      productType: number | null | undefined,
      actualItems: Array<{ barcode?: string | null; retailPrice?: number | null; isActive: boolean }>,
    ) => {
      const actualSnapshot = actualItems
        .map((item) => [
          String(item.barcode ?? '').trim(),
          mode === 1 ? item.retailPrice : null,
          item.isActive,
        ])
        .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)))
      return productType === mode
        && JSON.stringify(actualSnapshot) === JSON.stringify(expectedSnapshot)
    }

    saveInFlightRef.current = true
    setSaving(true)
    try {
      const saved = await saveStoreProductSetCodeSnapshot({
        productCode: product.productCode,
        storeCode: normalizedStoreCode,
        expectedProductType: baselineProductType,
        productType: mode,
        expectedItems: baselineRows.map((row) => ({
          setCodeId: row.id,
          barcode: String(row.setBarcode ?? '').trim(),
          retailPrice: row.sourceSetType === 1 ? row.setRetailPrice : undefined,
          setType: row.sourceSetType,
          isActive: row.isActive !== false,
        })),
        items: targetItems,
      })
      const snapshotMatches = saved.productCode === product.productCode
        && saved.storeCode === normalizedStoreCode
        && matchesTargetSnapshot(saved.productType, saved.items)
      const stateReloaded = await loadLatestData(false)
      if (!snapshotMatches || !stateReloaded) {
        message.warning(t(
          'posAdmin.invoiceDetail.saveSetCodeMaintenanceReadbackFailed',
          '保存请求已完成，但回读校验失败；请刷新后核对。',
        ))
        return
      }
      message.success(t('posAdmin.invoiceDetail.saveSetCodeMaintenanceSuccess', '商品多码/套装已保存'))
      onClose()
      await onSaved?.()
    } catch {
      let readbackConfirmed = false
      try {
        const [verifiedDetail, verifiedRows] = await Promise.all([
          getStoreProductMaintenanceDetail(product.productCode, normalizedStoreCode),
          loadAllSetCodeRows(product.productCode, normalizedStoreCode, mode),
        ])
        readbackConfirmed = matchesTargetSnapshot(
          verifiedDetail.productType,
          verifiedRows.map((row) => ({
            barcode: row.setBarcode,
            retailPrice: row.setRetailPrice,
            isActive: row.isActive !== false,
          })),
        )
      } catch {
        readbackConfirmed = false
      }
      const stateReloaded = await loadLatestData(false)
      if (readbackConfirmed) {
        message.success(t('posAdmin.invoiceDetail.saveSetCodeMaintenanceSuccess', '商品多码/套装已保存'))
        onClose()
        await onSaved?.()
        return
      }
      if (stateReloaded) {
        message.warning(t(
          'posAdmin.invoiceDetail.saveSetCodeMaintenanceUnconfirmed',
          '保存结果未确认；已重新加载最新数据，请核对后再决定是否重试。',
        ))
      } else {
        message.warning(t(
          'posAdmin.invoiceDetail.saveSetCodeMaintenanceUnconfirmedReloadFailed',
          '保存结果未确认，且最新数据加载失败；请先重试加载并核对，再决定是否保存。',
        ))
      }
    } finally {
      saveInFlightRef.current = false
      setSaving(false)
    }
  }

  const renderPurchaseCell = (row: MaintenanceSetCodeDraftRow) => {
    if (mode === 2) {
      return t('posAdmin.invoiceDetail.followMainBarcodePrice', '跟随主条码')
    }
    const estimate = allocationPreview.get(getRowId(row))
    if (estimate != null) {
      const current = row.setPurchasePrice
      const changed = current != null && formatMoney(current) !== formatMoney(estimate)
      return (
        <span>
          {formatMoney(estimate)}
          {changed ? (
            <span style={{ marginLeft: 6, color: token.colorTextTertiary, textDecoration: 'line-through', fontSize: 12 }}>
              {formatMoney(current)}
            </span>
          ) : null}
        </span>
      )
    }
    if (mainPurchasePrice != null && mainPurchasePrice > 0 && row.isActive === false) {
      return <span style={{ color: token.colorTextTertiary }}>{t('posAdmin.setCodeMaintenance.inactiveNotAllocated', '停用不分摊')}</span>
    }
    return row.setPurchasePrice == null
      ? t('posAdmin.invoiceDetail.allocatedAfterSave', '保存后按整组分摊')
      : `$${row.setPurchasePrice.toFixed(2)}`
  }

  const followMainPriceLabel = mainRetailPrice != null
    ? t('posAdmin.setCodeMaintenance.followMainPrice', '跟随主商品 · {{price}}', { price: formatMoney(mainRetailPrice) })
    : t('posAdmin.invoiceDetail.followMainBarcodePrice', '跟随主条码')

  const columns = useMemo<ColumnsType<MaintenanceSetCodeDraftRow>>(() => {
    const allColumns: ColumnsType<MaintenanceSetCodeDraftRow> = [
      {
        title: t('posAdmin.invoiceDetail.seqNo', '序号'),
        width: 60,
        align: 'right',
        render: (_value, _row, index) => index + 1,
      },
      {
        title: renderPasteHeader(
          mode === 1 ? t('posAdmin.products.setBarcodeLabel', '套装条码 *') : t('posAdmin.products.multiCodeBarcodeLabel', '多码条码 *'),
          'setBarcode',
        ),
        dataIndex: 'setBarcode',
        sorter: true,
        sortOrder: sortOrderOf('setBarcode'),
        width: 260,
        render: (_value, row) => {
          const rowId = getRowId(row)
          const value = edits[rowId]?.setBarcode ?? row.setBarcode ?? ''
          return (
            <Space.Compact style={{ width: '100%' }}>
              <Input
                value={value}
                disabled={!ready || saving}
                readOnly={readOnly}
                style={{ flex: 1, background: selectedPasteField === 'setBarcode' ? token.colorPrimaryBg : undefined }}
                placeholder={t('posAdmin.products.inputBarcode', '请输入条码')}
                onPaste={(event) => handlePaste(event, 'setBarcode', rowId)}
                onChange={(event) => updateRowEdit(row, { setBarcode: event.target.value })}
              />
              <Tooltip title={t('common.copy', '复制')}>
                <Button
                  icon={<CopyOutlined />}
                  aria-label={t('common.copyValue', 'Copy {{value}}', { value })}
                  disabled={!value}
                  onClick={() => {
                    void copyTextToClipboard(value, {
                      successMessage: t('common.copySuccess', '复制成功'),
                      failureMessage: t('common.copyFailed', '复制失败'),
                    })
                  }}
                />
              </Tooltip>
            </Space.Compact>
          )
        },
      },
      {
        title: mode === 1 && mainPurchasePrice != null && mainPurchasePrice > 0 ? (
          <Tooltip title={t('posAdmin.setCodeMaintenance.estimatedPurchaseTooltip', '按本店主商品进货价 {{price}} 和启用子项的零售价占比估算；保存后各分店按各自主商品进货价重新分摊', {
            price: formatMoney(mainPurchasePrice),
          })}>
            <span>{t('posAdmin.setCodeMaintenance.estimatedPurchasePrice', '进货价（预估）')}</span>
          </Tooltip>
        ) : t('posAdmin.invoiceDetail.purchasePrice', '进货价'),
        dataIndex: 'setPurchasePrice',
        // 多码模式下进货价是「跟随主条码」文字，没有可排序的值。
        sorter: mode === 1,
        sortOrder: sortOrderOf('setPurchasePrice'),
        width: 150,
        render: (_value, row) => renderPurchaseCell(row),
      },
      {
        title: renderPasteHeader(t('posAdmin.invoiceDetail.retailPrice', '零售价'), 'setRetailPrice', mode === 1),
        dataIndex: 'setRetailPrice',
        sorter: mode === 1,
        sortOrder: sortOrderOf('setRetailPrice'),
        width: 150,
        render: (_value, row) => {
          if (mode === 2) return <span style={{ color: token.colorTextSecondary }}>{followMainPriceLabel}</span>
          const rowId = getRowId(row)
          const value = Object.prototype.hasOwnProperty.call(edits[rowId] ?? {}, 'setRetailPrice')
            ? edits[rowId].setRetailPrice
            : row.setRetailPrice
          return (
            <InputNumber
              value={value}
              min={0.01}
              precision={2}
              prefix="$"
              disabled={!ready || saving}
              readOnly={readOnly}
              style={{ width: '100%', background: selectedPasteField === 'setRetailPrice' ? token.colorPrimaryBg : undefined }}
              onPaste={(event) => handlePaste(event, 'setRetailPrice', rowId)}
              onChange={(nextValue) => updateRowEdit(row, { setRetailPrice: nextValue })}
            />
          )
        },
      },
      {
        title: t('posAdmin.cashierUsers.status', '状态'),
        dataIndex: 'isActive',
        width: 100,
        align: 'center',
        render: (value: boolean | undefined, row) => readOnly ? (
          <Tag color={value === false ? 'red' : 'green'}>
            {value === false ? t('posAdmin.products.disable', '停用') : t('posAdmin.products.enable', '启用')}
          </Tag>
        ) : (
          // 停用的条码收银端扫不到，套装停用的子项不参与进货价分摊
          <Switch
            size="small"
            checked={value !== false}
            disabled={!editable}
            checkedChildren={t('posAdmin.setCodeMaintenance.enabled', '启用')}
            unCheckedChildren={t('posAdmin.setCodeMaintenance.disabled', '停用')}
            onChange={(checked) => setRowActive(row, checked)}
          />
        ),
      },
      {
        title: t('column.action', '操作'),
        width: 90,
        fixed: 'right',
        render: (_value, row) => (
          <Popconfirm title={t('posAdmin.products.confirmDelete', '确认删除？')} onConfirm={() => deleteRow(row)}>
            <Button type="link" danger size="small" disabled={saving}>{t('common.delete', '删除')}</Button>
          </Popconfirm>
        ),
      },
    ]
    // 只读时去掉删除列
    return readOnly ? allColumns.slice(0, -1) : allColumns
  }, [allocationPreview, edits, editable, followMainPriceLabel, loading, mainPurchasePrice, mode, readOnly, ready, rows, saving, selectedPasteField, sortOrderOf, t, token.colorPrimaryBg]) // eslint-disable-line react-hooks/exhaustive-deps

  const isChangingNormalProduct = product != null && product.productType !== 1 && product.productType !== 2

  // ---- 合计行 ----
  const activeRowCount = rows.filter((row) => row.isActive !== false).length
  const retailTotal = mode === 1
    ? rows.reduce((sum, row) => {
      const retail = readEffectiveRetail(row)
      return row.isActive !== false && retail != null && retail > 0 ? sum + Math.round(retail * 100) : sum
    }, 0) / 100
    : 0
  const allocatedTotal = Array.from(allocationPreview.values()).reduce((sum, value) => sum + Math.round(value * 100), 0) / 100

  const dirtyParts = [
    changeSummary.added.length > 0 ? t('posAdmin.setCodeMaintenance.dirtyAdded', '新增 {{count}}', { count: changeSummary.added.length }) : null,
    changeSummary.deleted.length > 0 ? t('posAdmin.setCodeMaintenance.dirtyDeleted', '删除 {{count}}', { count: changeSummary.deleted.length }) : null,
    changeSummary.modified.length > 0 ? t('posAdmin.setCodeMaintenance.dirtyModified', '修改 {{count}}', { count: changeSummary.modified.length }) : null,
  ].filter((part): part is string => Boolean(part))

  const dirtyIndicator = !readOnly && dirtyParts.length > 0 ? (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: token.colorWarningText }}>
      <span style={{ width: 8, height: 8, borderRadius: '50%', background: token.colorWarning, display: 'inline-block' }} />
      {t('posAdmin.setCodeMaintenance.dirtyPrefix', '未保存修改：')}{dirtyParts.join('、')}
    </span>
  ) : null

  const storeLabel = product?.storePrice?.storeName || product?.storePrice?.storeCode || normalizedStoreCode

  return (
    <>
      {modalContextHolder}
      <Modal
        open={open}
        title={(
          <Space size={8}>
            {/* 标题优先显示货号，加载完成前或没有货号时用商品编码 */}
            <span>{t('posAdmin.invoiceDetail.setCodeMaintenanceTitle', '商品多码/套装维护 - {{code}}', { code: product?.itemNumber || normalizedProductCode || '-' })}</span>
            {readOnly ? <Tag>{t('posAdmin.setCodeMaintenance.readOnlyTag', '只读')}</Tag> : null}
          </Space>
        )}
        width={1000}
        destroyOnHidden
        confirmLoading={saving}
        okButtonProps={{ disabled: !ready || loading || Boolean(integrityError) }}
        cancelButtonProps={{ disabled: saving }}
        onCancel={closeModal}
        onOk={() => void handleSave()}
        footer={readOnly
          ? [<Button key="close" onClick={onClose}>{t('posAdmin.setCodeMaintenance.close', '关闭')}</Button>]
          : (originNode) => (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <span>{dirtyIndicator}</span>
              <span>{originNode}</span>
            </div>
          )}
      >
        {/* 命中 / 刚扫入的条码所在行高亮；含固定列的单元格也要盖住背景 */}
        <style>{`.${FOCUS_ROW_CLASS} > td { background: ${token.colorWarningBg} !important; }`}</style>
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          {product ? (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 14,
                padding: 12,
                border: `1px solid ${token.colorBorderSecondary}`,
                borderRadius: token.borderRadiusLG,
                background: token.colorFillQuaternary,
              }}
            >
              {product.productImage ? (
                <Image src={product.productImage} width={56} height={56} style={{ objectFit: 'cover', borderRadius: token.borderRadius }} />
              ) : (
                <div
                  style={{
                    width: 56,
                    height: 56,
                    flex: '0 0 56px',
                    borderRadius: token.borderRadius,
                    background: token.colorFillSecondary,
                    color: token.colorTextTertiary,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 12,
                  }}
                >
                  {t('posAdmin.setCodeMaintenance.noImage', '无图')}
                </div>
              )}
              <div style={{ flex: 1, minWidth: 0 }}>
                <Space size={8} wrap>
                  <Typography.Text strong copyable={product.itemNumber ? { text: product.itemNumber } : false}>
                    {product.itemNumber || product.productCode}
                  </Typography.Text>
                  <Tag color={product.productType === 1 ? 'blue' : product.productType === 2 ? 'purple' : 'default'}>
                    {product.productType === 1 || product.productType === 2
                      ? t('posAdmin.setCodeMaintenance.typeWithCount', '{{type}} · {{count}}', {
                        type: typeLabel(product.productType),
                        count: baselineRows.length,
                      })
                      : typeLabel(product.productType)}
                  </Tag>
                </Space>
                <Typography.Paragraph ellipsis={{ rows: 1, tooltip: product.productName }} style={{ margin: '2px 0 0' }}>
                  {product.productName || '-'}
                </Typography.Paragraph>
                <Space size={16} wrap style={{ color: token.colorTextSecondary, fontSize: 12 }}>
                  <span>{t('posAdmin.setCodeMaintenance.mainBarcode', '主条码')} <Typography.Text code style={{ fontSize: 12 }}>{product.barcode || '-'}</Typography.Text></span>
                  {product.localSupplierName ? (
                    <span>{t('posAdmin.setCodeMaintenance.supplier', '供应商')} {product.localSupplierName}</span>
                  ) : null}
                </Space>
              </div>
              <div style={{ textAlign: 'right', flex: '0 0 auto' }}>
                {storeLabel ? <Tag color="blue" style={{ marginInlineEnd: 0 }}>{storeLabel}</Tag> : null}
                <div style={{ display: 'flex', gap: 20, marginTop: 6 }}>
                  <div>
                    <div style={{ color: token.colorTextSecondary, fontSize: 12 }}>{t('posAdmin.setCodeMaintenance.purchasePrice', '进货价')}</div>
                    <div style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{formatMoney(mainPurchasePrice)}</div>
                  </div>
                  <div>
                    <div style={{ color: token.colorTextSecondary, fontSize: 12 }}>{t('posAdmin.setCodeMaintenance.retailPrice', '零售价')}</div>
                    <div style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{formatMoney(mainRetailPrice)}</div>
                  </div>
                </div>
              </div>
            </div>
          ) : null}

          <Space wrap size={12}>
            <Tooltip
              title={ready && !canSwitchMode && !integrityError && !readOnly
                ? t('posAdmin.setCodeMaintenance.switchLockedHint', '已有条码时不能直接切换类型；如需切换，请先删除全部条码并保存')
                : undefined}
            >
              <Radio.Group
                value={mode}
                buttonStyle="solid"
                disabled={!ready || loading || saving || !canSwitchMode || readOnly}
                onChange={(event) => requestModeSwitch(event.target.value as ProductCodeMode)}
              >
                <Radio.Button value={2}>{t('posAdmin.products.multiBarcodeProduct', '多条码商品')}</Radio.Button>
                <Radio.Button value={1}>{t('posAdmin.products.setProduct', '套装商品')}</Radio.Button>
              </Radio.Group>
            </Tooltip>
            <span style={{ color: token.colorTextSecondary, fontSize: 12 }}>
              {mode === 1
                ? t('posAdmin.setCodeMaintenance.setModeHint', '一个货号拆成多个子项分别扫码销售，子项各有零售价，进货价按零售价占比分摊')
                : t('posAdmin.setCodeMaintenance.multiModeHint', '同一商品的其他条码，扫任一条码都按主商品价格卖')}
            </span>
          </Space>

          {readOnly ? (
            <Alert type="info" showIcon message={t('posAdmin.setCodeMaintenance.readOnlyHint', '只读查看：只有超级管理员可以修改多码 / 套装')} />
          ) : ready && !integrityError ? (
            <Alert
              type="info"
              showIcon
              message={mode === 1
                ? t('posAdmin.setCodeMaintenance.setScopeHint', '条码和子项零售价对全部启用分店生效，进货价按各分店主商品进货价分摊；收银端商品目录同步后即可扫码。')
                : t('posAdmin.setCodeMaintenance.multiScopeHint', '条码对全部启用分店生效；多码不单独定价，各分店按自己的主商品零售价卖；收银端商品目录同步后即可扫码。')}
            />
          ) : null}
          {integrityError ? <Alert type="error" showIcon message={integrityError} /> : null}
          {loadError ? (
            <Alert
              type="error"
              showIcon
              message={loadError}
              action={<Button size="small" onClick={() => void loadLatestData()}>{t('common.retry', '重试')}</Button>}
            />
          ) : null}
          {repairMultiCodeCount > 0 && !integrityError ? (
            <Alert
              type="warning"
              showIcon
              message={t(
                'posAdmin.invoiceDetail.setCodeRepairMultiCodeHint',
                '检测到 {{count}} 条历史多条码子项，已载入套装草稿。请核对或粘贴每行零售价；保存后将统一转换为套装。',
                { count: repairMultiCodeCount },
              )}
            />
          ) : null}
          {isChangingNormalProduct && !integrityError && !readOnly ? (
            <Alert type="info" showIcon message={t('posAdmin.invoiceDetail.normalProductModeChangeHint', '当前为普通商品，保存后将切换为所选商品类型')} />
          ) : null}

          {!readOnly ? (
            <Space wrap>
              <Input
                ref={scanInputRef}
                value={scanValue}
                allowClear
                prefix={<ScanOutlined style={{ color: token.colorPrimary }} />}
                placeholder={mode === 1
                  ? t('posAdmin.setCodeMaintenance.scanSetPlaceholder', '扫码或输入子项条码，回车添加')
                  : t('posAdmin.setCodeMaintenance.scanMultiPlaceholder', '扫码或输入多码条码，回车添加')}
                disabled={!editable}
                style={{ width: 300 }}
                onChange={(event) => setScanValue(event.target.value)}
                onPressEnter={handleScanAdd}
              />
              <Button type="dashed" icon={<PlusOutlined />} disabled={!editable} onClick={addRow}>
                {t('posAdmin.products.addBarcodeBtn', '添加条码')}
              </Button>
              <span style={{ color: token.colorTextSecondary, fontSize: 12 }}>
                {mode === 1
                  ? t('posAdmin.invoiceDetail.setCodePasteHint', '套装商品可点击“套装条码”或“零售价”列头后粘贴 Excel 单列，也可从任意单元格开始')
                  : t('posAdmin.invoiceDetail.multiCodePasteHint', '多条码商品价格跟随主条码；点击“多码条码”列头后可粘贴 Excel 单列')}
              </span>
            </Space>
          ) : null}

          {!loadError ? (
            <div ref={tableWrapRef}>
              <MeasuredTable<MaintenanceSetCodeDraftRow>
                metricId="pos-admin.local-supplier-invoices.invoice-edit.set-code-maintenance"
                rowKey={getRowId}
                loading={loading}
                dataSource={rows}
                onChange={onTableChange}
                showSorterTooltip={false}
                columns={columns}
                pagination={false}
                size="small"
                scroll={{ x: 780, y: 420 }}
                rowClassName={(row) => (isHighlightedRow(row) ? FOCUS_ROW_CLASS : '')}
                locale={{ emptyText: t('posAdmin.invoiceDetail.noSetCodeRows', '暂无多码/套装条码，请添加或直接粘贴 Excel 列') }}
              />
            </div>
          ) : null}

          {ready && rows.length > 0 ? (
            <Space size={20} wrap style={{ color: token.colorTextSecondary, fontSize: 13 }}>
              <span>
                {mode === 1
                  ? t('posAdmin.setCodeMaintenance.summarySet', '共 {{count}} 个子项（启用 {{active}}）', { count: rows.length, active: activeRowCount })
                  : t('posAdmin.setCodeMaintenance.summaryMulti', '共 {{count}} 个条码（启用 {{active}}）', { count: rows.length, active: activeRowCount })}
              </span>
              {mode === 1 ? (
                <span>
                  {t('posAdmin.setCodeMaintenance.summaryRetailTotal', '子项零售价合计 {{total}}', { total: formatMoney(retailTotal) })}
                  {mainRetailPrice != null ? (
                    <span style={{ color: token.colorTextTertiary }}>
                      {'（'}{t('posAdmin.setCodeMaintenance.summaryMainRetail', '主商品零售价 {{price}}', { price: formatMoney(mainRetailPrice) })}{'）'}
                    </span>
                  ) : null}
                </span>
              ) : null}
              {mode === 1 && allocationPreview.size > 0 ? (
                <span style={{ color: token.colorSuccessText }}>
                  <CheckCircleOutlined style={{ marginRight: 4 }} />
                  {t('posAdmin.setCodeMaintenance.summaryPurchaseTotal', '进货价合计 {{total}}，等于主商品进货价', { total: formatMoney(allocatedTotal) })}
                </span>
              ) : null}
            </Space>
          ) : null}
        </Space>
      </Modal>
    </>
  )
}
