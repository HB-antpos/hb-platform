import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  buildPasteSubmitItems,
  createPastePreviewItems,
  filterPastePreviewItems,
  formatPastePreviewQuantity,
  parseStoreOrderPasteRows,
  selectPasteCandidate,
  setExistingPastePreviewAction,
  summarizePasteReturnItems,
  type ExistingStoreOrderPasteLine,
  type StoreOrderPastePreviewItem,
} from './pastePreview'
import {
  applyPasteOptimisticRowsToDetail,
  buildPasteOptimisticRows,
  resolvePasteOptimisticPendingAfterJob,
} from './pasteOptimisticRows'
import type { StoreOrderBatchLookupItem, StoreOrderDetail, StoreOrderDetailLine } from '../../../types/storeOrder'

const detailFile = path.resolve(process.cwd(), 'src/pages/Warehouse/StoreOrders/Detail.tsx')
const packageFile = path.resolve(process.cwd(), 'package.json')
const zhLocaleFile = path.resolve(process.cwd(), 'src/i18n/locales/zh.json')
const enLocaleFile = path.resolve(process.cwd(), 'src/i18n/locales/en.json')
const detailSource = readFileSync(detailFile, 'utf8')
const packageSource = readFileSync(packageFile, 'utf8')
const zhLocaleSource = readFileSync(zhLocaleFile, 'utf8')
const enLocaleSource = readFileSync(enLocaleFile, 'utf8')

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message)
  }
}

function assertEqual<T>(actual: T, expected: T, message: string) {
  if (actual !== expected) {
    throw new Error(`${message}. Expected: ${String(expected)}, received: ${String(actual)}`)
  }
}

function assertDeepEqual(actual: unknown, expected: unknown, message: string) {
  const actualJson = JSON.stringify(actual)
  const expectedJson = JSON.stringify(expected)
  if (actualJson !== expectedJson) {
    throw new Error(`${message}. Expected: ${expectedJson}, received: ${actualJson}`)
  }
}

async function runTest(name: string, execute: () => void | Promise<void>): Promise<string | null> {
  try {
    await execute()
    console.log(`ok - ${name}`)
    return null
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    console.error(`not ok - ${name}`)
    console.error(reason)
    return `${name}: ${reason}`
  }
}

const lookupRows: StoreOrderBatchLookupItem[] = [
  {
    lookupCode: 'HB001',
    product: {
      productCode: 'P001',
      itemNumber: 'HB001',
      productName: 'Existing Product',
      minOrderQuantity: 1,
      stockQuantity: 0,
      isInStock: false,
    },
  },
  {
    lookupCode: 'HB002',
    product: {
      productCode: 'P002',
      itemNumber: 'HB002',
      productName: 'New Product',
      minOrderQuantity: 1,
      stockQuantity: 0,
      isInStock: false,
    },
  },
]

const existingLines: ExistingStoreOrderPasteLine[] = [
  {
    productCode: 'P001',
    quantity: 3,
    allocQuantity: 5,
  },
]

async function main() {
  const failures: string[] = []

  const parseFailure = await runTest('粘贴解析应把普通空数量按 0 处理并保留其他格式错误异常行', () => {
    const rows = parseStoreOrderPasteRows('HB001\t10\nHB002\t\nHB003\t0\nHB004\t-2\nHB005\tabc\nHB006\t12abc\nHB007\t1.5', {
      itemNumber: 0,
      quantity: 1,
      price: -1,
    })

    assertEqual(rows.length, 7, '解析应保留全部非空货号行')
    assertEqual(rows[0].quantityValid, true, '正数数量应有效')
    assertEqual(rows[1].quantity, 0, '普通模式空数量应按 0 解析')
    assertEqual(rows[1].quantityValid, true, '普通模式空数量应可写入 0')
    assertEqual(rows[2].quantityValid, true, '0 数量应有效')
    assertEqual(rows[3].quantityValid, false, '负数数量应无效')
    assertEqual(rows[4].quantityValid, false, '非数字数量应无效')
    assertEqual(rows[5].quantityValid, false, '带数字前缀的格式错误数量应无效')
    assertEqual(rows[6].quantityValid, false, '小数数量应无效')
  })
  if (parseFailure) failures.push(parseFailure)

  const leadingEmptyColumnFailure = await runTest('粘贴解析应保留 Excel 前置空列以匹配列映射', () => {
    const rows = parseStoreOrderPasteRows('\tHB001\t10', {
      itemNumber: 1,
      quantity: 2,
      price: -1,
    })

    assertEqual(rows.length, 1, '前置空列不应导致整行被跳过')
    assertEqual(rows[0].itemNumber, 'HB001', '货号应按映射读取第二列')
    assertEqual(rows[0].quantity, 10, '数量应按映射读取第三列')
    assertEqual(rows[0].quantityValid, true, '前置空列不应影响数量校验')
  })
  if (leadingEmptyColumnFailure) failures.push(leadingEmptyColumnFailure)

  const missingQuantityZeroFailure = await runTest('普通模式只有货号没有数量列内容时应写入 0 到已有明细', () => {
    const rows = parseStoreOrderPasteRows('HB001', {
      itemNumber: 0,
      quantity: 1,
      price: -1,
    })
    const preview = createPastePreviewItems(rows, lookupRows, existingLines)

    assertEqual(rows.length, 1, '只有货号的行也应被解析')
    assertEqual(rows[0].quantity, 0, '缺失数量列内容应写入 0')
    assertEqual(rows[0].quantityValid, true, '缺失数量应视为有效')
    assertEqual(preview[0].valid, true, '已有明细匹配到商品后应可导入 0')
    assertDeepEqual(
      buildPasteSubmitItems(preview),
      [{ productCode: 'P001', quantity: 0, action: 'replace' }],
      '提交 payload 应使用数量 0',
    )
  })
  if (missingQuantityZeroFailure) failures.push(missingQuantityZeroFailure)

  const disabledQuantityColumnFailure = await runTest('数量列选择无时应默认数量 1 并可导入', () => {
    const rows = parseStoreOrderPasteRows('HB001', {
      itemNumber: 0,
      quantity: -1,
      price: -1,
    })
    const preview = createPastePreviewItems(rows, lookupRows, existingLines)

    assertEqual(rows[0].quantity, 1, '数量列选择无时应默认 1')
    assertEqual(rows[0].quantityValid, true, '数量列选择无应视为有效')
    assertDeepEqual(
      buildPasteSubmitItems(preview),
      [{ productCode: 'P001', quantity: 1, action: 'replace' }],
      '提交 payload 应使用默认数量 1',
    )
  })
  if (disabledQuantityColumnFailure) failures.push(disabledQuantityColumnFailure)

  const newZeroQuantityFailure = await runTest('新商品数量 0 不应进入提交 payload', () => {
    const rows = parseStoreOrderPasteRows('HB002\t0', {
      itemNumber: 0,
      quantity: 1,
      price: -1,
    })
    const preview = createPastePreviewItems(rows, lookupRows, existingLines)

    assertEqual(rows[0].quantity, 0, '显式 0 应按 0 解析')
    assertEqual(rows[0].quantityValid, true, '显式 0 本身是有效数量')
    assertEqual(preview[0].valid, false, '新商品 0 不应导入空明细')
    assertEqual(preview[0].status, 'invalidQuantity', '新商品 0 应提示为不可导入数量')
    assertDeepEqual(buildPasteSubmitItems(preview), [], '新商品 0 不应进入提交 payload')
  })
  if (newZeroQuantityFailure) failures.push(newZeroQuantityFailure)

  const quantityDisplayFailure = await runTest('异常数量预览应展示原始 Excel 单元格值，普通空数量显示 0', () => {
    const rows = parseStoreOrderPasteRows('HB001\tabc\nHB002\t-2\nHB003\t', {
      itemNumber: 0,
      quantity: 1,
      price: -1,
    })
    const preview = createPastePreviewItems(rows, lookupRows, existingLines)

    assertEqual(formatPastePreviewQuantity(preview[0]), 'abc', '非数字异常应展示原始值')
    assertEqual(formatPastePreviewQuantity(preview[1]), '-2', '负数异常应展示原始值')
    assertEqual(formatPastePreviewQuantity(preview[2]), 0, '普通空数量应显示 0')
  })
  if (quantityDisplayFailure) failures.push(quantityDisplayFailure)

  const previewFailure = await runTest('预览应标记新增、已存在、数量异常和未匹配状态', () => {
    const parsedRows = parseStoreOrderPasteRows('HB001\t10\nHB002\t4\nHB003\t-2\nHB404\t7', {
      itemNumber: 0,
      quantity: 1,
      price: -1,
    })
    const preview = createPastePreviewItems(parsedRows, lookupRows, existingLines)

    assertEqual(preview[0].status, 'existing', '已存在商品应标记 existing')
    assertEqual(preview[0].action, 'replace', '已存在商品默认覆盖')
    assertEqual(preview[0].existingQuantity, 3, '已存在商品应带订货数量')
    assertEqual(preview[0].existingAllocQuantity, 5, '已存在商品应带发货数量')
    assertEqual(preview[1].status, 'new', '未在订单中的匹配商品应标记新增')
    assertEqual(preview[2].status, 'invalidQuantity', '数量异常优先展示异常状态')
    assertEqual(preview[3].status, 'unmatched', '未匹配商品应标记 unmatched')
    assertEqual(preview.filter((item) => item.valid).length, 2, '只有新增和已存在有效行可导入')
  })
  if (previewFailure) failures.push(previewFailure)

  const filterFailure = await runTest('预览筛选应支持全部、可导入、异常、未匹配、已存在', () => {
    const parsedRows = parseStoreOrderPasteRows('HB001\t10\nHB002\t4\nHB003\t-2\nHB404\t7', {
      itemNumber: 0,
      quantity: 1,
      price: -1,
    })
    const preview = createPastePreviewItems(parsedRows, lookupRows, existingLines)

    assertEqual(filterPastePreviewItems(preview, 'all').length, 4, '全部筛选应返回所有行')
    assertEqual(filterPastePreviewItems(preview, 'importable').length, 2, '可导入筛选应返回有效行')
    assertEqual(filterPastePreviewItems(preview, 'invalid').length, 1, '异常筛选应返回数量异常行')
    assertEqual(filterPastePreviewItems(preview, 'unmatched').length, 1, '未匹配筛选应返回未匹配行')
    assertEqual(filterPastePreviewItems(preview, 'existing').length, 1, '已存在筛选应返回已存在行')
  })
  if (filterFailure) failures.push(filterFailure)

  const submitFailure = await runTest('提交项应携带逐行动作并过滤异常、未匹配和跳过行', () => {
    const parsedRows = parseStoreOrderPasteRows('HB001\t10\nHB002\t4\nHB003\t0\nHB404\t7', {
      itemNumber: 0,
      quantity: 1,
      price: -1,
    })
    const preview = setExistingPastePreviewAction(
      createPastePreviewItems(parsedRows, lookupRows, existingLines),
      'append',
    ).map((item) => (item.product?.productCode === 'P002' ? { ...item, action: 'skip' as const } : item))

    assertDeepEqual(
      buildPasteSubmitItems(preview),
      [{ productCode: 'P001', quantity: 10, action: 'append' }],
      '提交 payload 应只包含有效且未跳过的行，并保留 action',
    )
  })
  if (submitFailure) failures.push(submitFailure)

  const innerQuantitySubmitFailure = await runTest('inner 模式提交数量应乘商品中包数/最小订货量', () => {
    const parsedRows = parseStoreOrderPasteRows('HB-INNER\t2', {
      itemNumber: 0,
      quantity: 1,
      price: -1,
    })
    const preview = createPastePreviewItems(
      parsedRows,
      [
        {
          lookupCode: 'HB-INNER',
          product: {
            productCode: 'P-INNER',
            itemNumber: 'HB-INNER',
            productName: 'Inner Product',
            minOrderQuantity: 12,
            stockQuantity: 0,
            isInStock: false,
          },
        },
      ],
      [],
    )

    assertDeepEqual(
      buildPasteSubmitItems(preview, { quantityMode: 'inner' }),
      [{ productCode: 'P-INNER', quantity: 24, action: 'replace' }],
      'inner 模式应把 Excel 数量 2 换算成 24 后提交',
    )
    assertDeepEqual(
      buildPasteSubmitItems(preview),
      [{ productCode: 'P-INNER', quantity: 2, action: 'replace' }],
      '默认模式仍应保持原始 Excel 数量',
    )
    assertEqual(formatPastePreviewQuantity(preview[0], 'inner'), 24, 'inner 模式预览应显示最终写入数量')
  })
  if (innerQuantitySubmitFailure) failures.push(innerQuantitySubmitFailure)

  const innerMissingQuantitySubmitFailure = await runTest('inner 模式遇到空数量应先默认 1 再乘商品中包数', () => {
    const parsedRows = parseStoreOrderPasteRows('HB-INNER\t', {
      itemNumber: 0,
      quantity: 1,
      price: -1,
    }, 'inner')
    const preview = createPastePreviewItems(
      parsedRows,
      [
        {
          lookupCode: 'HB-INNER',
          product: {
            productCode: 'P-INNER',
            itemNumber: 'HB-INNER',
            productName: 'Inner Product',
            minOrderQuantity: 12,
            stockQuantity: 0,
            isInStock: false,
          },
        },
      ],
      [],
    )

    assertEqual(parsedRows[0].quantity, 1, '空数量应先按 1 解析')
    assertDeepEqual(
      buildPasteSubmitItems(preview, { quantityMode: 'inner' }),
      [{ productCode: 'P-INNER', quantity: 12, action: 'replace' }],
      'inner 模式应把默认数量 1 换算成 12 后提交',
    )
    assertEqual(formatPastePreviewQuantity(preview[0], 'inner'), 12, 'inner 模式预览应显示默认 1 换算后的最终数量')
  })
  if (innerMissingQuantitySubmitFailure) failures.push(innerMissingQuantitySubmitFailure)

  const innerExplicitZeroFailure = await runTest('inner 模式显式 0 应按 0 保留，不回退默认 1', () => {
    const parsedRows = parseStoreOrderPasteRows('HB001\t0', {
      itemNumber: 0,
      quantity: 1,
      price: -1,
    }, 'inner')
    const preview = createPastePreviewItems(parsedRows, lookupRows, existingLines)

    assertEqual(parsedRows[0].quantity, 0, 'inner 模式显式 0 应保持 0')
    assertDeepEqual(
      buildPasteSubmitItems(preview, { quantityMode: 'inner' }),
      [{ productCode: 'P001', quantity: 0, action: 'replace' }],
      '已有明细显式 0 应提交 0',
    )
    assertEqual(formatPastePreviewQuantity(preview[0], 'inner'), 0, 'inner 显式 0 预览也应显示 0')
  })
  if (innerExplicitZeroFailure) failures.push(innerExplicitZeroFailure)

  const innerQuantityFallbackFailure = await runTest('inner 模式遇到无效中包数应按 1 回退', () => {
    const baseItem: Omit<StoreOrderPastePreviewItem, 'product'> = {
      rowIndex: 0,
      itemNumber: 'HB-FALLBACK',
      quantity: 3,
      quantityValid: true,
      valid: true,
      status: 'new',
      action: 'replace',
    }
    const buildItem = (minOrderQuantity: number | undefined): StoreOrderPastePreviewItem => ({
      ...baseItem,
      product: {
        productCode: `P-FALLBACK-${String(minOrderQuantity)}`,
        itemNumber: 'HB-FALLBACK',
        productName: 'Fallback Product',
        minOrderQuantity: minOrderQuantity as unknown as number,
        stockQuantity: 0,
        isInStock: false,
      },
    })

    const invalidItems = [buildItem(0), buildItem(1), buildItem(undefined), buildItem(Number.NaN)]

    assertDeepEqual(
      buildPasteSubmitItems(invalidItems, { quantityMode: 'inner' }).map((item) => item.quantity),
      [3, 3, 3, 3],
      '0、1、空值和 NaN 都应按 1 回退，避免提交非法数量',
    )
  })
  if (innerQuantityFallbackFailure) failures.push(innerQuantityFallbackFailure)

  const optimisticRowsFailure = await runTest('乐观预览行应按覆盖/追加生成临时订单明细', () => {
    const parsedRows = parseStoreOrderPasteRows('HB001\t10\t1.5\nHB002\t4\t2.5', {
      itemNumber: 0,
      quantity: 1,
      price: 2,
    })
    const preview = setExistingPastePreviewAction(
      createPastePreviewItems(parsedRows, lookupRows, existingLines),
      'append',
    )
    const currentItems: StoreOrderDetailLine[] = [
      {
        detailGUID: 'detail-1',
        productCode: 'P001',
        itemNumber: 'HB001',
        productName: 'Existing Product',
        quantity: 3,
        allocQuantity: 5,
        price: 9,
        amount: 27,
        importPrice: 1,
        importAmount: 5,
        minOrderQuantity: 1,
        isActive: true,
      },
    ]

    const rows = buildPasteOptimisticRows({
      currentItems,
      previewItems: preview,
      targetField: 'allocQuantity',
    })

    assertEqual(rows.length, 2, '当前页行和本次新增有效行都应显示')
    assertEqual(rows[0].detailGUID, 'detail-1', '已有行应保留真实 detailGUID')
    assertEqual(rows[0].quantity, 3, '写入发货数量时不应改已有订货数量')
    assertEqual(rows[0].allocQuantity, 15, '追加动作应基于当前发货数量累加')
    assertEqual(rows[0].importPrice, 1.5, '粘贴价格应临时反映到进货价')
    assertEqual(rows[1].productCode, 'P002', '新增有效行应合成临时明细')
    assertEqual(rows[1].allocQuantity, 4, '新增有效行应写入目标发货数量')
    assert(rows[1].detailGUID.startsWith('optimistic-paste-'), '新增行应使用临时 detailGUID')
  })
  if (optimisticRowsFailure) failures.push(optimisticRowsFailure)

  const optimisticInnerQuantityFailure = await runTest('inner 模式乐观预览数量应和提交数量一致', () => {
    const parsedRows = parseStoreOrderPasteRows('HB-INNER\t2', {
      itemNumber: 0,
      quantity: 1,
      price: -1,
    })
    const preview = createPastePreviewItems(
      parsedRows,
      [
        {
          lookupCode: 'HB-INNER',
          product: {
            productCode: 'P-INNER',
            itemNumber: 'HB-INNER',
            productName: 'Inner Product',
            minOrderQuantity: 12,
            stockQuantity: 0,
            isInStock: false,
          },
        },
      ],
      [],
    )

    const rows = buildPasteOptimisticRows({
      currentItems: [],
      previewItems: preview,
      targetField: 'allocQuantity',
      quantityMode: 'inner',
    })
    const [submitItem] = buildPasteSubmitItems(preview, { quantityMode: 'inner' })

    assertEqual(rows[0].allocQuantity, submitItem.quantity, '乐观发货数量必须和提交 payload 数量一致')
    assertEqual(formatPastePreviewQuantity(preview[0], 'inner'), submitItem.quantity, '预览展示数量也应和提交 payload 一致')
  })
  if (optimisticInnerQuantityFailure) failures.push(optimisticInnerQuantityFailure)

  const optimisticOrderInnerQuantityFailure = await runTest('订货数量按 inner 的预览、提交和乐观行应保持一致', () => {
    const parsedRows = parseStoreOrderPasteRows('HB-INNER\t2', {
      itemNumber: 0,
      quantity: 1,
      price: -1,
    }, 'inner')
    const preview = createPastePreviewItems(
      parsedRows,
      [
        {
          lookupCode: 'HB-INNER',
          product: {
            productCode: 'P-INNER',
            itemNumber: 'HB-INNER',
            productName: 'Inner Product',
            minOrderQuantity: 12,
            stockQuantity: 0,
            isInStock: false,
          },
        },
      ],
      [
        {
          productCode: 'P-INNER',
          quantity: 3,
          allocQuantity: 5,
        },
      ],
    )
    const rows = buildPasteOptimisticRows({
      currentItems: [
        {
          detailGUID: 'detail-inner',
          productCode: 'P-INNER',
          itemNumber: 'HB-INNER',
          productName: 'Inner Product',
          quantity: 3,
          allocQuantity: 5,
          price: 9,
          amount: 27,
          importPrice: 1,
          importAmount: 5,
          minOrderQuantity: 12,
          isActive: true,
        },
      ],
      previewItems: preview,
      targetField: 'quantity',
      quantityMode: 'inner',
    })
    const [submitItem] = buildPasteSubmitItems(preview, { quantityMode: 'inner' })

    assertEqual(submitItem.quantity, 24, '提交订货数量应使用 Excel 数量乘中包数')
    assertEqual(formatPastePreviewQuantity(preview[0], 'inner'), submitItem.quantity, '预览订货数量应和提交 payload 一致')
    assertEqual(rows[0].quantity, submitItem.quantity, '乐观行订货数量应和提交 payload 一致')
    assertEqual(rows[0].allocQuantity, 5, '写入订货数量时不应改发货数量')
  })
  if (optimisticOrderInnerQuantityFailure) failures.push(optimisticOrderInnerQuantityFailure)

  const optimisticDetailTotalsFailure = await runTest('乐观预览只替换表格行不覆盖服务器整单合计', () => {
    const originalDetail: StoreOrderDetail = {
      orderGUID: 'order-1',
      totalAmount: 999,
      totalQuantity: 100,
      totalImportAmount: 888,
      totalVolume: 77,
      totalAllocQuantity: 66,
      totalSKU: 55,
      itemsTotal: 44,
      items: [],
    }
    const optimisticRows: StoreOrderDetailLine[] = [
      {
        detailGUID: 'optimistic-paste-1',
        productCode: 'P001',
        itemNumber: 'HB001',
        productName: 'Preview Product',
        quantity: 1,
        allocQuantity: 2,
        price: 3,
        amount: 6,
        importPrice: 4,
        importAmount: 8,
        minOrderQuantity: 1,
        isActive: true,
      },
    ]

    const nextDetail = applyPasteOptimisticRowsToDetail(originalDetail, optimisticRows)

    assertEqual(nextDetail.items, optimisticRows, '临时预览应替换当前表格行')
    assertEqual(nextDetail.itemsTotal, 44, '远程分页总数应保持服务器真实值')
    assertEqual(nextDetail.totalQuantity, 100, '整单订货数量应保持服务器真实值')
    assertEqual(nextDetail.totalAllocQuantity, 66, '整单发货数量应保持服务器真实值')
    assertEqual(nextDetail.totalImportAmount, 888, '整单金额应保持服务器真实值')
    assertEqual(nextDetail.totalSKU, 55, '整单 SKU 数应保持服务器真实值')
  })
  if (optimisticDetailTotalsFailure) failures.push(optimisticDetailTotalsFailure)

  const optimisticPendingFailure = await runTest('乐观预览 pending 应在成功或失败终态清理', () => {
    const pending = { jobId: 'job-1', orderGUID: 'order-1' }

    assertDeepEqual(
      resolvePasteOptimisticPendingAfterJob(pending, { jobId: 'job-1', status: 'Running' }),
      pending,
      '运行中状态不应清理 pending',
    )
    assertEqual(
      resolvePasteOptimisticPendingAfterJob(pending, { jobId: 'job-1', status: 'Succeeded' }),
      null,
      '成功终态应清理 pending',
    )
    assertEqual(
      resolvePasteOptimisticPendingAfterJob(pending, { jobId: 'job-1', status: 'Failed' }),
      null,
      '失败终态应清理 pending',
    )
    assertDeepEqual(
      resolvePasteOptimisticPendingAfterJob(pending, { jobId: 'job-2', status: 'Succeeded' }),
      pending,
      '其它 job 终态不应清理当前 pending',
    )
  })
  if (optimisticPendingFailure) failures.push(optimisticPendingFailure)

  const detailUiFailure = await runTest('详情页粘贴预览应不分页并提供筛选和批量逐条动作', () => {
    assert(detailSource.includes('buildPasteSubmitItems') && detailSource.includes("from './pastePreview'"), '详情页应复用 pastePreview helper 生成提交项')
    assert(detailSource.includes('pagination={false}'), '粘贴预览表格应关闭分页')
    assert(
      !detailSource.includes('pagination={{ pageSize: 8, hideOnSinglePage: true }}'),
      '粘贴预览表格不应保留每页 8 行分页',
    )
    assert(detailSource.includes("key: 'rowIndex'"), '粘贴预览表格应提供行号列')
    assert(detailSource.includes('record.rowIndex + 1'), '行号列应显示 Excel 原始行号')
    assert(detailSource.includes('pastePreviewFilter'), '详情页应维护粘贴预览筛选状态')
    assert(detailSource.includes('setExistingPastePreviewAction'), '详情页应提供已存在行批量设置动作')
    assert(detailSource.includes('handleChangePastePreviewAction'), '详情页应支持逐行修改动作')
    assert(detailSource.includes("dataIndex: 'action'"), '粘贴预览表格应展示行级操作列')
    assert(detailSource.includes('getStoreOrderDetailFull(detail.orderGUID)'), '解析时应加载整单明细判断已存在商品')
    assert(detailSource.includes('createStoreOrderPasteReplaceJob'), '导入确认应创建后端后台 job')
    assert(detailSource.includes('getStoreOrderPasteReplaceJob'), '导入确认应轮询后端 job 状态')
    assert(detailSource.includes('createStoreOrderPasteReplaceJobPoller'), '详情页应使用独立粘贴导入 poller')
    assert(detailSource.includes('stopPasteReplacePollingRef.current?.()'), '详情页卸载或切换订单时应清理导入轮询')
    assert(detailSource.includes('notification.success'), '导入完成应使用右上角 notification 提示')
    assert(detailSource.includes('buildPasteOptimisticRows'), '导入任务提交成功后应先生成临时预览明细')
    assert(detailSource.includes('pasteOptimisticPending'), '详情页应维护 Excel 粘贴临时预览 pending 状态')
    assert(detailSource.includes('applyPasteOptimisticRowsToDetail'), '临时预览应只替换表格行并保留服务器合计')
    assert(detailSource.includes('isPasteOptimisticPreviewActive'), '临时预览期间应禁用依赖真实明细的编辑入口')
    assert(detailSource.includes('已先显示本次 Excel 预览'), '详情页应展示临时预览友好说明')
    assert(detailSource.includes('resolvePasteOptimisticPendingAfterJob'), '详情页应在任务终态清理临时预览 pending 状态')
  })
  if (detailUiFailure) failures.push(detailUiFailure)

  const innerTargetUiFailure = await runTest('详情页应提供按 inner 写入目标并映射回对应后端字段', () => {
    assert(detailSource.includes("type StoreOrderPasteWriteTarget = StoreOrderPasteTargetField | 'allocQuantityByInner' | 'quantityByInner'"), '详情页应使用本地 UI 写入目标扩展两种 inner 选项')
    assert(detailSource.includes('resolvePasteTargetField(writeTarget: StoreOrderPasteWriteTarget): StoreOrderPasteTargetField'), '详情页应把 UI 写入目标转换成后端目标字段')
    assert(detailSource.includes("writeTarget === 'allocQuantityByInner'\n    ? 'allocQuantity'\n    : writeTarget === 'quantityByInner'\n      ? 'quantity'"), '两种 inner 写入目标应映射为对应后端字段')
    assert(detailSource.includes("writeTarget === 'allocQuantityByInner' || writeTarget === 'quantityByInner' ? 'inner' : 'direct'"), '两种 inner 写入目标应启用提交数量换算')
    assert(detailSource.includes('<Radio value="allocQuantityByInner">'), '弹窗写入目标应展示按 inner 的发货数量选项')
    assert(detailSource.includes('<Radio value="quantityByInner">'), '弹窗写入目标应在现有选项后展示按 inner 的订货数量选项')
    assert(detailSource.includes("t('storeOrders.detail.allocQuantityByInnerHelp')"), '按 inner 选项应有友好说明')
    assert(detailSource.includes("t('storeOrders.detail.orderQuantityByInnerHelp')"), '订货数量按 inner 选项应有独立说明')
  })
  if (innerTargetUiFailure) failures.push(innerTargetUiFailure)

  const defaultQuantityCopyFailure = await runTest('中英文粘贴文案应说明普通空数量写入 0 且 inner 空数量默认 1', () => {
    assert(zhLocaleSource.includes('数量列为空写入 0'), '中文文案应说明普通空数量写入 0')
    assert(zhLocaleSource.includes('数量列为空时按 1 再乘商品中包数'), '中文文案应说明 inner 空数量默认 1 后换算')
    assert(zhLocaleSource.includes('结果写入订货数量'), '中文文案应说明订货数量按 inner 的写入字段')
    assert(enLocaleSource.includes('blank cells in the quantity column write 0'), '英文文案应说明 blank cells write 0')
    assert(enLocaleSource.includes('default to 1 before multiplying'), '英文文案应说明 inner blank cells default to 1 before multiplying')
    assert(enLocaleSource.includes('result is written to order quantity'), '英文文案应说明订货数量按 inner 的写入字段')
  })
  if (defaultQuantityCopyFailure) failures.push(defaultQuantityCopyFailure)

  // ---------- 负数识别为退货 ----------

  const returnMapping = { itemNumber: 0, quantity: 1, price: -1 }

  const returnParseFailure = await runTest('允许负数时，-N / 全角减号 / (N) 解析为退货数量；小数、-0、(0) 仍是异常', () => {
    const rows = parseStoreOrderPasteRows(
      'HB001\t-5\nHB002\t−3\nHB003\t(4)\nHB004\t-1.5\nHB005\t-0\nHB006\t(0)\nHB007\t6',
      returnMapping,
      'direct',
      { allowNegative: true },
    )

    assertDeepEqual(
      rows.map((row) => [row.quantity, row.quantityValid, row.quantityNegative === true]),
      [
        [-5, true, true],
        [-3, true, true],
        [-4, true, true],
        [0, false, false],
        [0, false, false],
        [0, false, false],
        [6, true, false],
      ],
      '负数整数应作为退货数量接受，其余写法保持原来的严格度',
    )
    assert(!('quantityNegative' in rows[6]), '正数行不应多出 quantityNegative 字段')
  })
  if (returnParseFailure) failures.push(returnParseFailure)

  const returnParseDisabledFailure = await runTest('不允许负数时（默认 / 写入订货数量 / 无退货权限），负数仍判异常并标记原因', () => {
    const rows = parseStoreOrderPasteRows('HB001\t-5\nHB002\t(4)', returnMapping)

    assertEqual(rows[0].quantityValid, false, '默认不允许负数')
    assertEqual(rows[0].quantity, 0, '被拒的负数数量按 0 记')
    assertEqual(rows[0].quantityNegative, true, '应标记是负数导致的异常，界面据此说明原因')
    assertEqual(rows[1].quantityValid, false, '括号负数同样判异常')
    const preview = createPastePreviewItems(rows, lookupRows, existingLines)
    assertEqual(preview[0].status, 'invalidQuantity', '预览状态仍是数量异常')
    assert(!preview[0].isReturn, '被拒的负数不是退货行')
    assertEqual(buildPasteSubmitItems(preview).length, 0, '数量异常的行不提交')
  })
  if (returnParseDisabledFailure) failures.push(returnParseDisabledFailure)

  const returnLookupRows: StoreOrderBatchLookupItem[] = ['001', '002', '003', '004'].map((suffix) => ({
    lookupCode: `HB${suffix}`,
    product: {
      productCode: `P${suffix}`,
      itemNumber: `HB${suffix}`,
      productName: `Product ${suffix}`,
      minOrderQuantity: suffix === '002' ? 6 : 1,
      stockQuantity: 0,
      isInStock: false,
    },
  }))
  // P001 本单有订货；P003 订货 0、已发 4（主动配货）；P004 已是退货行；P002 本单没有。
  const returnExistingLines: ExistingStoreOrderPasteLine[] = [
    { productCode: 'P001', quantity: 3, allocQuantity: 5 },
    { productCode: 'P003', quantity: 0, allocQuantity: 4 },
    { productCode: 'P004', quantity: 0, allocQuantity: -2 },
  ]
  const buildReturnPreview = () =>
    createPastePreviewItems(
      parseStoreOrderPasteRows('HB001\t-1\nHB002\t-2\nHB003\t-4\nHB004\t-5\nHB404\t-1', returnMapping, 'direct', {
        allowNegative: true,
      }),
      returnLookupRows,
      returnExistingLines,
    )

  const returnPreviewFailure = await runTest('退货行预览：有订货不可导入、已有正发货默认跳过、已是退货行与新商品默认覆盖', () => {
    const preview = buildReturnPreview()

    assertDeepEqual(
      preview.map((item) => [item.status, item.valid, item.action, item.returnConflict]),
      [
        ['returnConflict', false, 'replace', 'ordered'],
        ['new', true, 'replace', 'none'],
        ['existing', true, 'skip', 'shipped'],
        ['existing', true, 'replace', 'existingReturn'],
        ['unmatched', false, 'replace', 'none'],
      ],
      '退货行的状态、能否导入与默认处理方式',
    )
    assert(preview.every((item) => item.isReturn === true), '负数行都应标记为退货行')
    assertEqual(filterPastePreviewItems(preview, 'return').length, 5, '「退货」筛选列出全部退货行')
    assertDeepEqual(
      filterPastePreviewItems(preview, 'invalid').map((item) => item.itemNumber),
      ['HB001'],
      '退货撞订货归入「异常」筛选',
    )
    assertDeepEqual(
      filterPastePreviewItems(preview, 'importable').map((item) => item.itemNumber),
      ['HB002', 'HB004'],
      '默认跳过的行不算本次可导入',
    )
  })
  if (returnPreviewFailure) failures.push(returnPreviewFailure)

  const returnActionFailure = await runTest('退货行没有「追加」：整批设追加时退货行保持原处理方式，设覆盖 / 跳过照常生效', () => {
    const preview = buildReturnPreview()

    assertDeepEqual(
      setExistingPastePreviewAction(preview, 'append').map((item) => item.action),
      ['replace', 'replace', 'skip', 'replace', 'replace'],
      '追加不应作用到退货行',
    )
    assertDeepEqual(
      setExistingPastePreviewAction(preview, 'replace').map((item) => item.action),
      ['replace', 'replace', 'replace', 'replace', 'replace'],
      '整批覆盖应把已有正发货的行也改成覆盖',
    )
    assertDeepEqual(
      setExistingPastePreviewAction(preview, 'skip').map((item) => item.action),
      ['replace', 'replace', 'skip', 'skip', 'replace'],
      '整批跳过只作用于本单已存在的可导入行',
    )
  })
  if (returnActionFailure) failures.push(returnActionFailure)

  const returnSubmitFailure = await runTest('提交退货行：负数发货 + 固定覆盖 + 整批共用的原因 / 处置 / 备注；正数行不带退货字段', () => {
    const mixedPreview = createPastePreviewItems(
      parseStoreOrderPasteRows('HB002\t-2\nHB003\t7\nHB004\t-5', returnMapping, 'direct', { allowNegative: true }),
      returnLookupRows,
      returnExistingLines,
    )
    const returnInfo = { returnReason: 'damaged' as const, returnDisposition: 1 as const, returnNote: ' pallet 4 ' }

    assertDeepEqual(
      buildPasteSubmitItems(mixedPreview, { returnInfo }),
      [
        { productCode: 'P002', quantity: -2, action: 'replace', returnReason: 'damaged', returnDisposition: 1, returnNote: 'pallet 4' },
        { productCode: 'P003', quantity: 7, action: 'replace' },
        { productCode: 'P004', quantity: -5, action: 'replace', returnReason: 'damaged', returnDisposition: 1, returnNote: 'pallet 4' },
      ],
      '退货行应带退货字段，正数行保持原来的形状',
    )
    assertDeepEqual(summarizePasteReturnItems(mixedPreview), { lineCount: 2, quantity: 7 }, '退货合计只算会导入的退货行')

    // 按中包：数量 × 商品中包数，符号不变。
    assertDeepEqual(
      buildPasteSubmitItems(mixedPreview, { quantityMode: 'inner', returnInfo: { returnReason: 'quality' } })[0],
      { productCode: 'P002', quantity: -12, action: 'replace', returnReason: 'quality' },
      '按中包写入时退货数量同样换算',
    )
    assertDeepEqual(summarizePasteReturnItems(mixedPreview, 'inner'), { lineCount: 2, quantity: 17 }, '退货合计按换算后的件数')
    assertEqual(formatPastePreviewQuantity(mixedPreview[0], 'inner'), -12, '预览数量显示换算后的负数')

    // 默认跳过的「已有正发货」行不提交，也不计入合计；改成覆盖后才算。
    const shippedPreview = buildReturnPreview()
    assertDeepEqual(
      buildPasteSubmitItems(shippedPreview, { returnInfo }).map((item) => item.productCode),
      ['P002', 'P004'],
      '有订货和默认跳过的行都不提交',
    )
    assertDeepEqual(
      summarizePasteReturnItems(setExistingPastePreviewAction(shippedPreview, 'replace')),
      { lineCount: 3, quantity: 11 },
      '改成覆盖后计入退货合计',
    )
  })
  if (returnSubmitFailure) failures.push(returnSubmitFailure)

  const returnOptimisticFailure = await runTest('临时预览行：退货行按设置为 −N 显示并带退货原因，不在原数量上累加', () => {
    const preview = setExistingPastePreviewAction(buildReturnPreview(), 'replace')
    const currentItems = [
      { detailGUID: 'd3', productCode: 'P003', quantity: 0, allocQuantity: 4, price: 2, importPrice: 1.5 },
      { detailGUID: 'd4', productCode: 'P004', quantity: 0, allocQuantity: -2, price: 2, importPrice: 1.5, returnReason: 'other' },
    ] as StoreOrderDetailLine[]

    const rows = buildPasteOptimisticRows({
      currentItems,
      previewItems: preview,
      targetField: 'allocQuantity',
      returnInfo: { returnReason: 'damaged', returnDisposition: 0, returnNote: '' },
    })

    assertDeepEqual(
      rows.map((row) => [row.productCode, row.allocQuantity, row.returnReason, row.importAmount]),
      [
        ['P003', -4, 'damaged', -6],
        ['P004', -5, 'damaged', -7.5],
        ['P002', -2, 'damaged', 0],
      ],
      '退货行应显示为负数发货并带本次选择的原因',
    )
  })
  if (returnOptimisticFailure) failures.push(returnOptimisticFailure)

  const returnUiFailure = await runTest('详情页：负数只在「写入发货数量 + 有退货权限」时放行，有退货行必须先选原因', () => {
    assert(
      detailSource.includes("const pasteAllowNegative = canReturnGoods && pasteApiTargetField === 'allocQuantity'"),
      '负数放行条件应同时看退货权限和写入目标',
    )
    assert(detailSource.includes('allowNegative: pasteAllowNegative,'), '解析时应把放行条件传给粘贴解析')
    assert(detailSource.includes('pasteReturnSummary.lineCount > 0 && !pasteReturnInfo.returnReason'), '有退货行但没选原因时不能导入')
    assert(detailSource.includes("t('warehouseUi.storeOrderDetail.pasteReturn.reasonRequired')"), '缺原因时应给出明确提示')
    assert(detailSource.includes('returnInfo: pasteReturnInfo'), '提交与临时预览都应带上整批共用的退货信息')
    assert(detailSource.includes("record.status === 'returnConflict'"), '预览表格应单独标出退货撞订货的行')
    assert(detailSource.includes('...(record.isReturn'), '退货行的处理方式不应提供「追加」')
  })
  if (returnUiFailure) failures.push(returnUiFailure)

  const buildLocalProduct = (productCode: string, supplier: string) => ({
    productCode,
    itemNumber: '12345',
    productName: `Local ${productCode}`,
    localSupplierName: supplier,
    oemPrice: 6,
    importPrice: 2.5,
    minOrderQuantity: 1,
    stockQuantity: 0,
    isInStock: false,
  })
  const nonWarehouseLookupRows: StoreOrderBatchLookupItem[] = [
    { ...lookupRows[0], isNonWarehouseProduct: false, candidates: null },
    { lookupCode: 'LOCAL-1', product: buildLocalProduct('L1', 'Alpha'), isNonWarehouseProduct: true, candidates: null },
    {
      lookupCode: '12345',
      isNonWarehouseProduct: true,
      candidates: [buildLocalProduct('D1', 'Alpha'), buildLocalProduct('D2', 'Beta')],
    },
  ]

  const nonWarehouseFailure = await runTest('非仓库商品：唯一命中可直接导入并打标记，仓库商品行的形状不变', () => {
    const rows = parseStoreOrderPasteRows('HB001\t2\nlocal-1\t10', { itemNumber: 0, quantity: 1, price: -1 })
    const preview = createPastePreviewItems(rows, nonWarehouseLookupRows, existingLines)

    assert(!('isNonWarehouseProduct' in preview[0]), '仓库商品行不应带非仓库标记')
    assertEqual(preview[1].status, 'new', '非仓库商品唯一命中时应可新增')
    assertEqual(preview[1].isNonWarehouseProduct, true, '非仓库商品应带标记')
    assertDeepEqual(
      filterPastePreviewItems(preview, 'nonWarehouse').map((item) => item.itemNumber),
      ['local-1'],
      '「非仓库商品」筛选只列出非仓库行',
    )
    assertDeepEqual(
      buildPasteSubmitItems(preview).map((item) => item.productCode),
      ['P001', 'L1'],
      '仓库与非仓库商品应一起提交',
    )
    const optimisticRow = buildPasteOptimisticRows({ currentItems: [], previewItems: preview, targetField: 'allocQuantity' })
      .find((line) => line.productCode === 'L1')
    assertEqual(optimisticRow?.importPrice, 2.5, '临时预览行应使用主档进货价')
    assertEqual(optimisticRow?.price, 6, '临时预览行应使用主档零售价')
  })
  if (nonWarehouseFailure) failures.push(nonWarehouseFailure)

  const ambiguousFailure = await runTest('货号重名：选定商品前不能导入，选定后按该商品重新判定且可改选', () => {
    const rows = parseStoreOrderPasteRows('12345\t4\n12345\tabc', { itemNumber: 0, quantity: 1, price: -1 })
    const preview = createPastePreviewItems(rows, nonWarehouseLookupRows, [{ productCode: 'D2', quantity: 0, allocQuantity: 9 }])

    assertEqual(preview[0].status, 'ambiguous', '多个候选时应标为货号重名')
    assertEqual(preview[0].valid, false, '选定前不可导入')
    assertEqual(preview[0].product, undefined, '不能替用户挑商品')
    assertEqual(preview[1].status, 'invalidQuantity', '数量有误的行仍是数量异常')
    assertEqual(preview[1].candidateItems, undefined, '数量有误的行不提供候选')
    assertEqual(buildPasteSubmitItems(preview).length, 0, '选定前不提交')
    assertEqual(filterPastePreviewItems(preview, 'invalid').length, 2, '货号重名归入「异常」筛选')

    const picked = selectPasteCandidate(preview, 0, 'D2')
    assertEqual(picked[0].status, 'existing', '选中的商品已在本单，应按已存在处理')
    assertEqual(picked[0].existingAllocQuantity, 9, '应带出该商品的当前发货数量')
    assertEqual(picked[0].isNonWarehouseProduct, true, '选定后仍是非仓库商品')
    assertDeepEqual(buildPasteSubmitItems(picked).map((item) => [item.productCode, item.quantity]), [['D2', 4]], '选定后可提交')

    const repicked = selectPasteCandidate(picked, 0, 'D1')
    assertEqual(repicked[0].status, 'new', '改选后应重新判定')
    assertEqual(repicked[0].existingAllocQuantity, undefined, '改选后不应残留上一个商品的数量')
    assertEqual(selectPasteCandidate(picked, 0, 'NOPE')[0], picked[0], '候选之外的编码应忽略')
  })
  if (ambiguousFailure) failures.push(ambiguousFailure)

  const packageFailure = await runTest('store-order-detail 测试脚本应接入粘贴预览测试', () => {
    assert(packageSource.includes('src/pages/Warehouse/StoreOrders/pastePreview.test.ts'), 'test:store-order-detail 应运行 pastePreview.test.ts')
    assert(packageSource.includes('src/pages/Warehouse/StoreOrders/pasteReplaceJobPolling.test.ts'), 'test:store-order-detail 应运行 pasteReplaceJobPolling.test.ts')
  })
  if (packageFailure) failures.push(packageFailure)

  if (failures.length > 0) {
    throw new Error(`共有 ${failures.length} 个测试失败\n- ${failures.join('\n- ')}`)
  }

  console.log('pastePreview.test: ok')
}

await main()
