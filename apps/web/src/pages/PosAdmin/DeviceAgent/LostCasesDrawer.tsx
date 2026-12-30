import { ArrowLeftOutlined, ReloadOutlined } from '@ant-design/icons'
import { Alert, Button, Drawer, Empty, Segmented, Select, Space, Typography } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { MeasuredTable } from '../../../components/MeasuredTable'
import { DEVICE_AGENT_DEFAULT_LOST_CASE_DAYS, getDeviceAgentLostCases } from '../../../services/deviceAgentService'
import type { DeviceAgentLostCase } from '../../../types/deviceAgent'
import { DeviceAgentLostTag, EMPTY_VALUE, TwoLine, formatDeviceAgentDateTime } from './cells'
import LostCaseView from './LostCaseView'
import {
  DEVICE_AGENT_LOST_CASE_ERROR_CODES,
  formatDeviceAgentLostFoundReason,
  formatDeviceAgentLostReason,
  localizeDeviceAgentLostErrors,
} from './lostLogic'
import { resolveDeviceAgentErrorMessage } from './logic'

const DRAWER_WIDTH = 'min(1040px, 100vw)'
const TABLE_SCROLL_X = 980
const DAY_OPTIONS = [30, 90, 366]
type LostCaseFilter = 'open' | 'closed' | 'all'

interface LostCasesDrawerProps {
  open: boolean
  storeLabel: (storeCode: string) => string
  canViewLostPin: boolean
  canTakePhoto: boolean
  canViewLocation: boolean
  onClose: () => void
  /** 关掉这个抽屉、打开那台平板的详情。 */
  onOpenDevice: (deviceId: string) => void
  /** 在这里改了案件（已找回、知道了……）：重读设备列表。 */
  onChanged: () => Promise<void>
}

/**
 * 「丢失案件」抽屉：开着的和已结案的案件，点一条看全部内容。只给有 LostMode 权限的人挂载；
 * 内容随抽屉打开才挂载、才请求，关掉即销毁。与设备管家页同一个 chunk，不单独 lazy。
 */
export default function LostCasesDrawer({ open, onClose, ...contentProps }: LostCasesDrawerProps) {
  const { t } = useTranslation()
  return (
    <Drawer open={open} title={t('deviceAgent.lost.cases.title')} width={DRAWER_WIDTH} onClose={onClose} destroyOnHidden>
      <LostCasesContent {...contentProps} />
    </Drawer>
  )
}

function LostCasesContent({
  storeLabel,
  canViewLostPin,
  canTakePhoto,
  canViewLocation,
  onOpenDevice,
  onChanged,
}: Omit<LostCasesDrawerProps, 'open' | 'onClose'>) {
  const { t } = useTranslation()
  const [filter, setFilter] = useState<LostCaseFilter>('open')
  const [days, setDays] = useState(DEVICE_AGENT_DEFAULT_LOST_CASE_DAYS)
  const [items, setItems] = useState<DeviceAgentLostCase[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [selected, setSelected] = useState<DeviceAgentLostCase | null>(null)
  // 关键并发处理：连着换筛选时只认最后一次请求的结果。
  const requestIdRef = useRef(0)

  const load = useCallback(async () => {
    const requestId = requestIdRef.current + 1
    requestIdRef.current = requestId
    setLoading(true)
    try {
      const loaded = await getDeviceAgentLostCases(filter, days)
      if (requestIdRef.current !== requestId) {
        return
      }
      setItems(loaded)
      setLoadError(null)
    } catch (error) {
      if (requestIdRef.current !== requestId) {
        return
      }
      console.error('Load device agent lost cases failed', error)
      // 失败时不留上一次的结果：换了筛选却还显示旧数据会误导。
      setItems(null)
      setLoadError(resolveDeviceAgentErrorMessage(
        error,
        t('deviceAgent.lost.cases.loadFailed'),
        localizeDeviceAgentLostErrors(DEVICE_AGENT_LOST_CASE_ERROR_CODES, t),
      ))
    } finally {
      if (requestIdRef.current === requestId) {
        setLoading(false)
      }
    }
  }, [days, filter, t])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => () => {
    requestIdRef.current += 1
  }, [])

  const deviceText = (lostCase: DeviceAgentLostCase) => lostCase.serialNumber || lostCase.model || lostCase.deviceId

  if (selected) {
    return (
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        <Space size={[8, 8]} wrap>
          <Button
            size="small"
            icon={<ArrowLeftOutlined />}
            onClick={() => {
              // 案件里可能刚点过「已找回」：回到列表时重读。
              setSelected(null)
              void load()
            }}
          >
            {t('deviceAgent.lost.cases.back')}
          </Button>
          <Typography.Text strong>{`${storeLabel(selected.storeCode)} · ${deviceText(selected)}`}</Typography.Text>
          <Button type="link" size="small" onClick={() => onOpenDevice(selected.deviceId)}>
            {t('deviceAgent.lost.cases.openDevice')}
          </Button>
        </Space>
        <LostCaseView
          key={selected.caseId}
          caseId={selected.caseId}
          deviceText={deviceText(selected)}
          canViewLostPin={canViewLostPin}
          canTakePhoto={canTakePhoto}
          canViewLocation={canViewLocation}
          onChanged={onChanged}
        />
      </Space>
    )
  }

  const columns: ColumnsType<DeviceAgentLostCase> = [
    {
      title: t('deviceAgent.lost.cases.columns.case'),
      key: 'case',
      width: 140,
      render: (_, lostCase) => (
        <Space direction="vertical" size={4}>
          <DeviceAgentLostTag status={lostCase.status} t={t} />
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>{t('deviceAgent.lost.caseNumber', { id: lostCase.caseId })}</Typography.Text>
        </Space>
      ),
    },
    {
      title: t('deviceAgent.lost.cases.columns.device'),
      key: 'device',
      width: 190,
      render: (_, lostCase) => <TwoLine primary={storeLabel(lostCase.storeCode)} secondary={deviceText(lostCase)} />,
    },
    {
      title: t('deviceAgent.lost.fields.reason'),
      key: 'reason',
      width: 190,
      render: (_, lostCase) => (
        <TwoLine primary={formatDeviceAgentLostReason(lostCase.reasonCode, t) ?? EMPTY_VALUE} secondary={lostCase.reasonNote} />
      ),
    },
    {
      title: t('deviceAgent.lost.fields.marked'),
      key: 'marked',
      width: 190,
      render: (_, lostCase) => <TwoLine primary={formatDeviceAgentDateTime(lostCase.markedAtUtc)} secondary={lostCase.markedBy} />,
    },
    {
      title: t('deviceAgent.lost.cases.columns.latest'),
      key: 'latest',
      width: 190,
      // 已结案的看什么时候、因为什么结的；开着的看平板最近一次联系总部。
      render: (_, lostCase) => (lostCase.status === 'CLOSED' ? (
        <TwoLine
          primary={formatDeviceAgentDateTime(lostCase.closedAtUtc)}
          secondary={formatDeviceAgentLostFoundReason(lostCase.foundReason, t)}
        />
      ) : (
        <TwoLine
          primary={formatDeviceAgentDateTime(lostCase.lastContactAtUtc)}
          secondary={lostCase.reconnectUnacknowledged ? t('deviceAgent.lost.cases.unacknowledged') : null}
        />
      )),
    },
    {
      title: t('deviceAgent.columns.actions'),
      key: 'actions',
      width: 80,
      fixed: 'right',
      render: (_, lostCase) => (
        <Button type="link" size="small" onClick={() => setSelected(lostCase)}>{t('deviceAgent.lost.cases.view')}</Button>
      ),
    },
  ]

  return (
    <Space direction="vertical" size={12} style={{ width: '100%' }}>
      <Space size={[8, 8]} wrap>
        <Segmented<LostCaseFilter>
          value={filter}
          onChange={setFilter}
          options={(['open', 'closed', 'all'] as const).map((value) => ({
            value,
            label: t(`deviceAgent.lost.cases.filter.${value}`),
          }))}
        />
        {/* 天数只筛已结案的；看开着的案件时不显示，免得以为开着的也会被筛掉。 */}
        {filter === 'open' ? null : (
          <Select<number>
            value={days}
            onChange={setDays}
            style={{ width: 210 }}
            aria-label={t('deviceAgent.lost.cases.daysLabel')}
            options={DAY_OPTIONS.map((value) => ({ value, label: t(`deviceAgent.lost.cases.daysOptions.${value}`) }))}
          />
        )}
        <Button icon={<ReloadOutlined />} loading={loading} aria-label={t('common.refresh')} onClick={() => void load()} />
      </Space>
      {loadError ? (
        <Alert
          type="error"
          showIcon
          message={loadError}
          action={<Button size="small" loading={loading} onClick={() => void load()}>{t('common.retry')}</Button>}
        />
      ) : (
        <MeasuredTable<DeviceAgentLostCase>
          metricId="pos-admin.device-agent.lost-cases"
          rowKey="caseId"
          size="small"
          tableLayout="fixed"
          loading={loading}
          columns={columns}
          dataSource={items ?? []}
          scroll={{ x: TABLE_SCROLL_X }}
          pagination={{ pageSize: 20, hideOnSinglePage: true, showSizeChanger: false, size: 'small' }}
          locale={{
            emptyText: (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t(`deviceAgent.lost.cases.empty.${filter}`)} />
            ),
          }}
        />
      )}
    </Space>
  )
}
