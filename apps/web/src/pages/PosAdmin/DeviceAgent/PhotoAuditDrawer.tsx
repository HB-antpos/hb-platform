import { Alert, Button, Drawer, Empty, Input, Select, Space, Tag, Typography } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { MeasuredTable } from '../../../components/MeasuredTable'
import {
  DEVICE_AGENT_DEFAULT_PHOTO_EVENT_PAGE_SIZE,
  DEVICE_AGENT_PHOTO_EVENT_FILTER_MAX_LENGTH,
  DEVICE_AGENT_PHOTO_EVENT_TYPES,
  getDeviceAgentPhotoEvents,
} from '../../../services/deviceAgentService'
import type { DeviceAgentPhotoEvent, DeviceAgentPhotoEventPage } from '../../../types/deviceAgent'
import type { StoreOption } from '../../../types/deviceRegistration'
import { EMPTY_VALUE, TwoLine, formatDeviceAgentDateTime } from './cells'
import { resolveDeviceAgentErrorMessage } from './logic'
import {
  DEVICE_AGENT_PHOTO_AUDIT_DAY_OPTIONS,
  DEVICE_AGENT_PHOTO_AUDIT_PAGE_SIZES,
  DEVICE_AGENT_PHOTO_EVENT_COLORS,
  createDeviceAgentPhotoAuditFilters,
  formatDeviceAgentPhotoAuditActor,
  formatDeviceAgentPhotoAuditDetail,
  formatDeviceAgentPhotoReasonCode,
  isDeviceAgentPhotoAuditFiltered,
  parseDeviceAgentPhotoAuditCommandId,
  toDeviceAgentPhotoEventQuery,
  type DeviceAgentPhotoAuditFilters,
  type DeviceAgentPhotoAuditOpenOptions,
} from './photoLogic'

// 比设备详情抽屉（默认 1000）高一层：从照片组点「审计」时详情抽屉还开着，审计要盖在它上面。
// rc-drawer 关掉后不移除挂载点，单靠 DOM 先后不可靠（先从工具栏开过审计、再开详情时会被压在下面）。
const AUDIT_DRAWER_Z_INDEX = 1001
// 宽屏放得下 9 列（列宽合计 1210，加抽屉内边距 48）；窄屏抽屉占满屏幕，表格横向滚动。
const AUDIT_DRAWER_WIDTH = 'min(1260px, 100vw)'
const TABLE_SCROLL_X = 1210

export interface PhotoAuditDrawerPreset extends DeviceAgentPhotoAuditOpenOptions {
  /** 每打开一次加一：抽屉里的筛选按这次的预设重来。 */
  key: number
}

interface PhotoAuditDrawerProps {
  open: boolean
  preset: PhotoAuditDrawerPreset
  stores: StoreOption[]
  storeLabel: (storeCode: string) => string
  onClose: () => void
}

/**
 * 拍照审计明细抽屉：只给有 ViewPhoto 权限的人挂载（页面层只挂一份，工具栏按钮与照片组的「审计」共用）。
 * 内容随抽屉打开才挂载、才请求；关掉即销毁。与设备管家页同一个 chunk，不单独 lazy。
 */
export default function PhotoAuditDrawer({ open, preset, stores, storeLabel, onClose }: PhotoAuditDrawerProps) {
  const { t } = useTranslation()
  return (
    <Drawer
      open={open}
      title={t('deviceAgent.photoAudit.title')}
      width={AUDIT_DRAWER_WIDTH}
      zIndex={AUDIT_DRAWER_Z_INDEX}
      onClose={onClose}
      destroyOnHidden
    >
      {/* 按这次打开的预设新建一份筛选和结果（key），不沿用上一次打开时的。 */}
      <PhotoAuditContent key={preset.key} preset={preset} stores={stores} storeLabel={storeLabel} />
    </Drawer>
  )
}

interface PhotoAuditContentProps {
  preset: DeviceAgentPhotoAuditOpenOptions
  stores: StoreOption[]
  storeLabel: (storeCode: string) => string
}

function PhotoAuditContent({ preset, stores, storeLabel }: PhotoAuditContentProps) {
  const { t } = useTranslation()
  // draft 是筛选栏上正在填的；applied 是当前结果所用的。下拉框改了立即生效，文本框回车或点「查询」才生效。
  const [draft, setDraft] = useState<DeviceAgentPhotoAuditFilters>(() => createDeviceAgentPhotoAuditFilters(preset))
  const [applied, setApplied] = useState<DeviceAgentPhotoAuditFilters>(draft)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(DEVICE_AGENT_DEFAULT_PHOTO_EVENT_PAGE_SIZE)
  const [result, setResult] = useState<DeviceAgentPhotoEventPage | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  // 关键并发处理：连着改筛选、翻页时只认最后一次请求的结果。
  const requestIdRef = useRef(0)

  const query = useMemo(() => toDeviceAgentPhotoEventQuery(applied, page, pageSize), [applied, page, pageSize])
  const commandIdInvalid = parseDeviceAgentPhotoAuditCommandId(draft.commandId) === 'invalid'

  const load = useCallback(async () => {
    if (!query) {
      return
    }
    const requestId = requestIdRef.current + 1
    requestIdRef.current = requestId
    setLoading(true)
    try {
      const loaded = await getDeviceAgentPhotoEvents(query)
      if (requestIdRef.current !== requestId) {
        return
      }
      setResult(loaded)
      setLoadError(null)
    } catch (error) {
      if (requestIdRef.current !== requestId) {
        return
      }
      console.error('Load device agent photo events failed', error)
      // 失败时不留上一次的结果：换了筛选却还显示旧数据会误导。
      setResult(null)
      setLoadError(resolveDeviceAgentErrorMessage(error, t('deviceAgent.photoAudit.loadFailed'), {
        DEVICE_AGENT_INVALID_REQUEST: t('deviceAgent.errors.DEVICE_AGENT_INVALID_REQUEST'),
      }))
    } finally {
      if (requestIdRef.current === requestId) {
        setLoading(false)
      }
    }
  }, [query, t])

  useEffect(() => {
    void load()
  }, [load])

  // 抽屉关掉（内容卸载）：还在路上的请求作废。
  useEffect(() => () => {
    requestIdRef.current += 1
  }, [])

  /** 让一组筛选生效：指令号格式不对时只更新输入框（显示错误），不发请求；生效了就回到第 1 页。 */
  const applyFilters = (next: DeviceAgentPhotoAuditFilters) => {
    setDraft(next)
    if (parseDeviceAgentPhotoAuditCommandId(next.commandId) === 'invalid') {
      return
    }
    setApplied(next)
    setPage(1)
  }

  const textCell = (value: string | null) => (value
    ? <Typography.Text ellipsis={{ tooltip: value }} style={{ display: 'block' }}>{value}</Typography.Text>
    : <Typography.Text type="secondary">{EMPTY_VALUE}</Typography.Text>)

  const columns: ColumnsType<DeviceAgentPhotoEvent> = [
    {
      title: t('deviceAgent.photoAudit.columns.time'),
      key: 'time',
      width: 160,
      // 本地时间。
      render: (_, event) => formatDeviceAgentDateTime(event.atUtc),
    },
    {
      title: t('deviceAgent.photoAudit.columns.event'),
      key: 'event',
      width: 120,
      render: (_, event) => (
        <Tag color={DEVICE_AGENT_PHOTO_EVENT_COLORS[event.eventType]} style={{ marginInlineEnd: 0 }}>
          {t(`deviceAgent.photoAudit.events.${event.eventType}`)}
        </Tag>
      ),
    },
    {
      title: t('deviceAgent.photoAudit.columns.actor'),
      key: 'actor',
      width: 120,
      render: (_, event) => textCell(formatDeviceAgentPhotoAuditActor(event.actor, t)),
    },
    {
      title: t('deviceAgent.photoAudit.columns.target'),
      key: 'target',
      width: 170,
      render: (_, event) => (
        <TwoLine
          primary={event.storeCode ? storeLabel(event.storeCode) : EMPTY_VALUE}
          // 优先显示序列号（店里这样称呼平板）；没有序列号才显示 32 位设备编号，设备行没了显示提示。
          secondary={event.serialNumber || event.deviceId || t('deviceAgent.photoAudit.deviceMissing')}
        />
      ),
    },
    {
      title: t('deviceAgent.photoAudit.columns.commandId'),
      key: 'commandId',
      width: 90,
      render: (_, event) => event.commandId ?? EMPTY_VALUE,
    },
    {
      title: t('deviceAgent.photoAudit.columns.lens'),
      key: 'lens',
      width: 100,
      render: (_, event) => (event.lens ? t(`deviceAgent.photo.lens.${event.lens}`) : EMPTY_VALUE),
    },
    {
      title: t('deviceAgent.photoAudit.columns.reason'),
      key: 'reason',
      width: 130,
      render: (_, event) => textCell(formatDeviceAgentPhotoReasonCode(event.reasonCode, t)),
    },
    {
      title: t('deviceAgent.photoAudit.columns.detail'),
      key: 'detail',
      width: 200,
      render: (_, event) => {
        const detail = formatDeviceAgentPhotoAuditDetail(event, t)
        // 说明可能是一两百字的理由：最多两行，悬停看全文。
        return detail ? (
          <Typography.Paragraph ellipsis={{ rows: 2, tooltip: detail }} style={{ marginBottom: 0 }}>{detail}</Typography.Paragraph>
        ) : <Typography.Text type="secondary">{EMPTY_VALUE}</Typography.Text>
      },
    },
    {
      title: t('deviceAgent.photoAudit.columns.ip'),
      key: 'ip',
      width: 120,
      render: (_, event) => textCell(event.clientIp),
    },
  ]

  const storeOptions = useMemo(
    () => stores.map((store) => ({ label: `${store.storeCode} / ${store.storeName}`, value: store.storeCode })),
    [stores],
  )

  return (
    <Space direction="vertical" size={12} style={{ width: '100%' }}>
      <Typography.Text type="secondary">{t('deviceAgent.photoAudit.intro')}</Typography.Text>
      <Space wrap size={[8, 8]} align="start">
        <Select<number>
          value={draft.days}
          onChange={(value) => applyFilters({ ...draft, days: value })}
          style={{ width: 140 }}
          aria-label={t('deviceAgent.photoAudit.filters.days')}
          options={DEVICE_AGENT_PHOTO_AUDIT_DAY_OPTIONS.map((value) => ({
            value,
            label: t(`deviceAgent.photoAudit.daysOptions.${value}`),
          }))}
        />
        <Select<string>
          allowClear
          showSearch
          optionFilterProp="label"
          value={draft.storeCode ?? undefined}
          onChange={(value) => applyFilters({ ...draft, storeCode: value ?? null })}
          style={{ width: 200 }}
          placeholder={t('deviceAgent.photoAudit.filters.store')}
          aria-label={t('deviceAgent.photoAudit.filters.store')}
          options={storeOptions}
        />
        <Input
          allowClear
          value={draft.deviceId}
          onChange={(event) => setDraft((current) => ({ ...current, deviceId: event.target.value }))}
          onPressEnter={() => applyFilters(draft)}
          maxLength={DEVICE_AGENT_PHOTO_EVENT_FILTER_MAX_LENGTH.deviceId}
          style={{ width: 180 }}
          placeholder={t('deviceAgent.photoAudit.filters.deviceId')}
          aria-label={t('deviceAgent.photoAudit.filters.deviceId')}
        />
        <Select<string>
          allowClear
          value={draft.eventType ?? undefined}
          onChange={(value) => applyFilters({
            ...draft,
            eventType: DEVICE_AGENT_PHOTO_EVENT_TYPES.find((item) => item === value) ?? null,
          })}
          style={{ width: 160 }}
          placeholder={t('deviceAgent.photoAudit.filters.eventType')}
          aria-label={t('deviceAgent.photoAudit.filters.eventType')}
          options={DEVICE_AGENT_PHOTO_EVENT_TYPES.map((value) => ({
            value,
            label: t(`deviceAgent.photoAudit.events.${value}`),
          }))}
        />
        <Input
          allowClear
          value={draft.actor}
          onChange={(event) => setDraft((current) => ({ ...current, actor: event.target.value }))}
          onPressEnter={() => applyFilters(draft)}
          maxLength={DEVICE_AGENT_PHOTO_EVENT_FILTER_MAX_LENGTH.actor}
          style={{ width: 160 }}
          placeholder={t('deviceAgent.photoAudit.filters.actor')}
          aria-label={t('deviceAgent.photoAudit.filters.actor')}
        />
        <Input
          allowClear
          value={draft.commandId}
          onChange={(event) => setDraft((current) => ({ ...current, commandId: event.target.value }))}
          onPressEnter={() => applyFilters(draft)}
          status={commandIdInvalid ? 'error' : undefined}
          inputMode="numeric"
          maxLength={15}
          style={{ width: 130 }}
          placeholder={t('deviceAgent.photoAudit.filters.commandId')}
          aria-label={t('deviceAgent.photoAudit.filters.commandId')}
          aria-invalid={commandIdInvalid || undefined}
        />
        <Button type="primary" disabled={commandIdInvalid} onClick={() => applyFilters(draft)}>
          {t('common.query')}
        </Button>
        <Button onClick={() => applyFilters(createDeviceAgentPhotoAuditFilters())}>{t('common.reset')}</Button>
      </Space>
      {commandIdInvalid ? (
        <Typography.Text type="danger">{t('deviceAgent.photoAudit.filters.commandIdInvalid')}</Typography.Text>
      ) : null}
      {loadError ? (
        <Alert
          type="error"
          showIcon
          message={loadError}
          action={<Button size="small" loading={loading} onClick={() => void load()}>{t('common.retry')}</Button>}
        />
      ) : (
        <MeasuredTable<DeviceAgentPhotoEvent>
          metricId="pos-admin.device-agent.photo-audit"
          rowKey="id"
          size="small"
          tableLayout="fixed"
          loading={loading}
          columns={columns}
          dataSource={result?.items ?? []}
          scroll={{ x: TABLE_SCROLL_X }}
          pagination={{
            current: page,
            pageSize,
            total: result?.total ?? 0,
            size: 'small',
            showSizeChanger: true,
            pageSizeOptions: DEVICE_AGENT_PHOTO_AUDIT_PAGE_SIZES,
            showTotal: (total) => t('common.totalCount', { count: total }),
            onChange: (nextPage, nextPageSize) => {
              // 改每页条数也算换了查询，回到第 1 页。
              if (nextPageSize !== pageSize) {
                setPageSize(nextPageSize)
                setPage(1)
              } else {
                setPage(nextPage)
              }
            },
          }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={t(
                  isDeviceAgentPhotoAuditFiltered(applied) ? 'deviceAgent.photoAudit.emptyFiltered' : 'deviceAgent.photoAudit.empty',
                  { days: applied.days },
                )}
              />
            ),
          }}
        />
      )}
    </Space>
  )
}
