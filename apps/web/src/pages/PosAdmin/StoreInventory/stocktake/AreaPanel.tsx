import { CheckCircleOutlined, MoreOutlined, PlayCircleOutlined, PlusOutlined } from '@ant-design/icons'
import { Button, Dropdown, message } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useState } from 'react'

import { MeasuredTable } from '../../../../components/MeasuredTable'
import { useIsMobile } from '../../../../hooks/useIsMobile'
import { sortStocktakeAreas, updateStocktakeArea } from '../../../../services/storeStocktakeService'
import type { StocktakeArea } from '../../../../types/storeStocktake'
import { formatDay, formatQuantity, isChangedElsewhere } from '../logic'
import { LinkButton } from '../parts'
import { classNames, EmptyCell } from '../StockMarks'
import { emptyText, TabPanel } from '../tabParts'
import type { Tr } from '../text'
import AreaDialog, { type AreaTask } from './AreaDialog'
import { areaStateOf, movedOrder } from './logic'
import { useStocktakeText, useWeekday } from './text'

/** 最近一周盘的带上星期几，好认是哪天。 */
const WEEKDAY_WITHIN_DAYS = 7

function AreaStateText({ area, today, t }: { area: StocktakeArea; today: string; t: Tr }) {
  const state = areaStateOf(area, today)
  switch (state.kind) {
    case 'inactive':
      return <span className="store-stocktake-state">{t('areas.status.inactive')}</span>
    case 'counting':
      return (
        <span className="store-stocktake-state is-counting">
          <PlayCircleOutlined aria-hidden="true" /> {t('areas.status.counting', { total: formatQuantity(state.lineCount) })}
        </span>
      )
    case 'this-month':
      return (
        <span className="store-stocktake-state is-done">
          <CheckCircleOutlined aria-hidden="true" /> {t('areas.status.thisMonth')}
        </span>
      )
    case 'overdue':
      return <span className="store-stocktake-state is-overdue">{t('areas.status.overdue', { total: formatQuantity(state.days) })}</span>
    case 'earlier':
      return <span className="store-stocktake-state">{t('areas.status.earlier', { count: state.days })}</span>
    case 'never':
      return <span className="store-stocktake-state">{t('areas.status.never')}</span>
  }
}

/** 左边的区域表：每个区域上次什么时候盘、盘了几个、现在什么状态。点一行，右边只看它的盘点单。 */
export default function AreaPanel({ storeCode, areas: loadedAreas, loading, canEdit, selected, today, active, tr, errorText, onSelect, onChanged }: {
  storeCode: string
  /** 还没取到、取失败了都是空的，这时不能说「还没有区域」 */
  areas: readonly StocktakeArea[] | undefined
  loading: boolean
  canEdit: boolean
  selected?: string
  today: string
  active: boolean
  tr: Tr
  errorText: (error: unknown) => string | null
  onSelect: (areaGuid: string | undefined) => void
  onChanged: () => void
}) {
  const t = useStocktakeText()
  const weekday = useWeekday()
  const isMobile = useIsMobile()
  const areas = loadedAreas ?? []
  const [showInactive, setShowInactive] = useState(false)
  const [dialog, setDialog] = useState<{ task: AreaTask; open: boolean }>({ task: { kind: 'create' }, open: false })
  const [busy, setBusy] = useState(false)
  const inactiveCount = areas.filter((area) => !area.isActive).length
  const activeCount = areas.length - inactiveCount

  const run = async (change: () => Promise<unknown>, done?: string) => {
    setBusy(true)
    try {
      await change()
      if (done) message.success(done)
      onChanged()
    } catch (error) {
      const text = errorText(error)
      if (text) message.error(text)
      if (isChangedElsewhere(error)) onChanged()
    } finally {
      setBusy(false)
    }
  }

  const menuOf = (area: StocktakeArea) => {
    const moveItem = (step: -1 | 1) => {
      const order = movedOrder(areas, area.areaGuid, step)
      return {
        key: step < 0 ? 'up' : 'down',
        label: step < 0 ? t('areas.moveUp') : t('areas.moveDown'),
        disabled: !order,
        onClick: () => void run(() => sortStocktakeAreas(storeCode, order!)),
      }
    }
    const open = (kind: 'rename' | 'deactivate' | 'remove') => () => setDialog({ task: { kind, area }, open: true })
    return [
      { key: 'rename', label: t('areas.rename'), onClick: open('rename') },
      ...(area.isActive
        ? [moveItem(-1), moveItem(1), { key: 'deactivate', label: t('areas.deactivate'), onClick: open('deactivate') }]
        : [{
          key: 'reactivate',
          label: t('areas.reactivate'),
          onClick: () => void run(
            () => updateStocktakeArea(area.areaGuid, { isActive: true }),
            t('areaDialog.reactivated', { area: area.name }),
          ),
        }]),
      // 盘过的删不掉，只会停用；已经停用的就不用再给这一项了。
      ...(area.isActive || !area.lastCountedAt
        ? [{ key: 'remove', label: t('areas.remove'), danger: true, onClick: open('remove') }]
        : []),
    ]
  }

  const columns: ColumnsType<StocktakeArea> = [
    {
      title: t('areas.columns.name'),
      key: 'name',
      render: (_, { areaGuid, name }) => (
        // 点击和整行一样由行来处理；这里是按钮，只为键盘也能选。
        <button type="button" className="store-tab-pick" aria-pressed={areaGuid === selected}>{name}</button>
      ),
    },
    {
      title: t('areas.columns.lastCounted'),
      key: 'lastCounted',
      className: 'store-tab-nowrap',
      render: (_, { lastCountedAt, daysSinceCounted = 0 }) => {
        if (!lastCountedAt) return <EmptyCell />
        const date = formatDay(lastCountedAt, today)
        return daysSinceCounted < WEEKDAY_WITHIN_DAYS ? `${date} ${weekday(lastCountedAt)}` : date
      },
    },
    // 手机上先让状态看得到，商品数去盘点单里看。
    ...(isMobile ? [] : [{
      title: t('areas.columns.products'),
      key: 'products',
      className: 'store-tab-nowrap',
      align: 'right' as const,
      render: (_: unknown, { lastLineCount }: StocktakeArea) =>
        (lastLineCount === undefined ? <EmptyCell /> : formatQuantity(lastLineCount)),
    }]),
    {
      title: t('areas.columns.status'),
      key: 'status',
      className: 'store-tab-nowrap',
      render: (_, area) => <AreaStateText area={area} today={today} t={t} />,
    },
    ...(canEdit ? [{
      title: '',
      key: 'action',
      // 菜单里的点击别算成点了这一行。
      onCell: () => ({ onClick: (event: { stopPropagation: () => void }) => event.stopPropagation(), className: 'store-stocktake-more' }),
      render: (_: unknown, area: StocktakeArea) => (
        <Dropdown trigger={['click']} placement="bottomRight" menu={{ items: menuOf(area) }}>
          <Button type="text" size="small" disabled={busy} icon={<MoreOutlined />} aria-label={t('areas.more', { area: area.name })} />
        </Dropdown>
      ),
    }] : []),
  ]

  return (
    <TabPanel
      title={t('areas.title')}
      note={activeCount > 0 ? t('areas.total', { total: activeCount }) : null}
      extra={canEdit ? (
        <Button size="small" icon={<PlusOutlined />} onClick={() => setDialog({ task: { kind: 'create' }, open: true })}>
          {t('areas.add')}
        </Button>
      ) : null}
    >
      <MeasuredTable<StocktakeArea>
        metricId="pos-admin.store-inventory.stocktake-areas-table"
        className="store-inventory-table store-tab-table store-tab-auto"
        tableLayout="auto"
        size="small"
        rowKey="areaGuid"
        loading={loading}
        columns={columns}
        dataSource={areas.filter((area) => area.isActive || showInactive)}
        scroll={{ x: 320 }}
        locale={loadedAreas ? emptyText(t('areas.empty')) : { emptyText: ' ' }}
        pagination={false}
        rowClassName={({ areaGuid, isActive }) => classNames(
          'store-tab-row-pick',
          areaGuid === selected && 'store-tab-row-selected',
          !isActive && 'store-inventory-row-undone',
        )}
        onRow={({ areaGuid }) => ({ onClick: () => onSelect(areaGuid === selected ? undefined : areaGuid) })}
      />
      {inactiveCount > 0 ? (
        <div className="store-stocktake-inactive">
          <LinkButton aria-expanded={showInactive} onClick={() => setShowInactive(!showInactive)}>
            {showInactive ? t('areas.hideInactive') : t('areas.showInactive', { total: inactiveCount })}
          </LinkButton>
        </div>
      ) : null}
      <AreaDialog
        task={dialog.task}
        open={dialog.open && active}
        storeCode={storeCode}
        tr={tr}
        errorText={errorText}
        onClose={() => setDialog((current) => ({ ...current, open: false }))}
        onChanged={onChanged}
      />
    </TabPanel>
  )
}
