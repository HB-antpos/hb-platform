import type { ColumnsType } from 'antd/es/table'
import { useMemo, useState, type ReactNode } from 'react'

import { MeasuredTable } from '../../../../components/MeasuredTable'
import type { StocktakeCountDetail, StocktakeLine, StocktakeLineResult } from '../../../../types/storeStocktake'
import { momentLabel, sourceLabel } from '../labels'
import { formatMoney, formatQuantity, formatSigned } from '../logic'
import { classNames, EmptyCell, Mark, StockQuantity } from '../StockMarks'
import { emptyText, ProductInfo } from '../tabParts'
import type { Tr } from '../text'
import { otherAreaText, otherAreaWarning } from './logic'

/** 放在箱里的：48 / 2 箱。 */
function BoxCell({ line, t }: { line: StocktakeLine; t: Tr }) {
  if (line.boxQuantity === 0) return <EmptyCell />
  return (
    <>
      {formatQuantity(line.boxQuantity)}
      {line.boxCount > 0 ? <small>{t('detail.cartons', { count: line.boxCount })}</small> : null}
    </>
  )
}

/** 同一个商品在别的区域上次盘到、还没卖掉的：一共几件，下面一个区域一行写清楚怎么来的。 */
function OtherAreasCell({ result, today, t }: { result: StocktakeLineResult; today: string; t: Tr }) {
  if (result.otherAreas.length === 0) return <EmptyCell />
  return (
    <>
      {formatQuantity(result.otherAreaQuantity)}
      {result.otherAreas.map((area) => {
        const warning = otherAreaWarning(area, t)
        return (
          <small key={area.areaGuid}>
            {otherAreaText(area, today, t)}
            {warning ? <span className="store-stocktake-warning">{warning}</span> : null}
          </small>
        )
      })}
    </>
  )
}

/** 盘点那一刻系统里的数。预测的前面带「≈」；实盘、入库累计的写明是哪一种。 */
function SystemCell({ result, today, t, tr }: { result: StocktakeLineResult; today: string; t: Tr; tr: Tr }) {
  const { systemSource: source, systemQuantity: quantity, systemCountedAt: lastCountedAt } = result
  if (source === 'none' || quantity === undefined) return <span className="store-inventory-sub">{t('detail.noSystem')}</span>
  return (
    <>
      <StockQuantity figures={{ source, quantity }} />
      {source === 'predicted' ? null : <small>{sourceLabel({ source, lastCountedAt }, today, tr)}</small>}
    </>
  )
}

/** 实盘比系统多几件、少几件；差得多的标出来，能看金额的再写差多少钱。 */
function DifferenceCell({ result: { difference, differenceAmount, isLarge }, t }: { result: StocktakeLineResult; t: Tr }) {
  if (difference === undefined) return <EmptyCell />
  return (
    <>
      <b className={difference > 0 ? 'store-inventory-positive' : difference < 0 ? 'store-stocktake-short' : undefined}>
        {formatSigned(difference)}
      </b>
      {isLarge ? <> <Mark tone="warning" title={t('detail.largeHint')}>{t('detail.large')}</Mark></> : null}
      {differenceAmount === undefined || difference === 0 ? null : <small>{formatMoney(differenceAmount)}</small>}
    </>
  )
}

/** 盘点单的明细。提交过的按差异从大到小排（接口排好了）；没提交的只有数量，不给系统数。 */
export default function CountLines({ detail: { count, lines }, onlyLarge, today, compact, t, tr }: {
  detail: StocktakeCountDetail
  onlyLarge: boolean
  today: string
  /** 手机上商品那一列收窄 */
  compact: boolean
  t: Tr
  tr: Tr
}) {
  const hasResult = count.totals !== undefined
  const rows = useMemo(() => (onlyLarge ? lines.filter((line) => line.result?.isLarge) : lines), [lines, onlyLarge])
  const [height] = useState(() => Math.max(260, window.innerHeight - 330))

  const columns: ColumnsType<StocktakeLine> = [
    {
      title: tr('stocks.columns.product'),
      key: 'product',
      width: compact ? 220 : 280,
      render: (_, line) => (
        <ProductInfo product={line} tr={tr}>
          {line.isZeroFill ? <> <Mark tone="none">{t('detail.zeroFill')}</Mark></> : null}
          {line.isInvalid ? <span className="store-stocktake-warning">{t('detail.invalid')}</span> : null}
        </ProductInfo>
      ),
    },
    { title: t('detail.columns.shelf'), key: 'shelf', width: 72, align: 'right', render: (_, line) => formatQuantity(line.shelfQuantity) },
    { title: t('detail.columns.boxes'), key: 'boxes', width: 88, align: 'right', render: (_, line) => <BoxCell line={line} t={t} /> },
    ...(hasResult ? resultColumns(today, t, tr) : openColumns(today, t, tr)),
  ]

  return (
    <div className="store-inventory-panel">
      <MeasuredTable<StocktakeLine>
        metricId="pos-admin.store-inventory.stocktake-lines-table"
        className="store-inventory-table"
        size="small"
        rowKey="lineGuid"
        columns={columns}
        dataSource={rows}
        // 一个区域常有两三百个商品，只渲染看得见的。
        virtual={rows.length > 0}
        scroll={{ x: columns.reduce((width, column) => width + Number(column.width), 0), y: height }}
        locale={emptyText(onlyLarge && lines.length > 0 ? t('detail.noLarge') : t('detail.empty'))}
        pagination={false}
        rowClassName={(line) => classNames(line.result?.isLarge && 'store-stocktake-row-large')}
      />
    </div>
  )
}

/** 提交之后才有的几列。 */
function resultColumns(today: string, t: Tr, tr: Tr): ColumnsType<StocktakeLine> {
  const column = (title: string, width: number, align: 'left' | 'right', render: (result: StocktakeLineResult) => ReactNode) => ({
    title,
    key: title,
    width,
    align,
    render: (_: unknown, { result }: StocktakeLine) => (result ? render(result) : <EmptyCell />),
  })
  return [
    column(t('detail.columns.otherAreas'), 210, 'left', (result) => <OtherAreasCell result={result} today={today} t={t} />),
    column(t('detail.columns.counted'), 84, 'right', (result) => <b>{formatQuantity(result.countedQuantity)}</b>),
    column(t('detail.columns.system'), 104, 'right', (result) => <SystemCell result={result} today={today} t={t} tr={tr} />),
    column(t('detail.columns.difference'), 128, 'right', (result) => <DifferenceCell result={result} t={t} />),
    column(t('detail.columns.predicted'), 96, 'right', ({ predictedQuantity: quantity }) =>
      <StockQuantity figures={{ source: 'predicted', quantity }} />),
  ]
}

/** 还没提交的：只写什么时候、谁盘的。 */
function openColumns(today: string, t: Tr, tr: Tr): ColumnsType<StocktakeLine> {
  return [
    {
      title: t('detail.columns.countedAt'),
      key: 'countedAt',
      width: 130,
      render: (_, { countedAt }) => momentLabel(countedAt, today, tr),
    },
    {
      title: t('detail.columns.countedBy'),
      key: 'countedBy',
      width: 150,
      ellipsis: true,
      render: (_, { countedByName }) => countedByName || <EmptyCell />,
    },
  ]
}
