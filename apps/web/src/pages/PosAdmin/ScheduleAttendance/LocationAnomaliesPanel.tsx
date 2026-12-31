import { Alert, Button, Empty, Modal, Space, Tag, Tooltip, Typography } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import type { Dayjs } from 'dayjs'
import dayjs from 'dayjs'
import { Suspense, lazy, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { MeasuredTable } from '../../../components/MeasuredTable'
import { getAttendanceLocationAnomalies } from '../../../services/storeLocationService'
import type { AttendanceLocationAnomalyDto, AttendanceLocationAnomalyReportDto } from '../../../types/storeLocation'
import {
  LOCATION_ANOMALY_MAX_DAYS,
  distanceParts,
  employeeDisplayName,
  isLocationAnomalyRangeTooLong,
  storeDisplayName,
} from './locationAnomalyLogic'

const StoreLocationMap = lazy(() => import('../../../components/StoreLocationMap'))

interface LocationAnomaliesPanelProps {
  /** undefined = 全部分店。 */
  storeCode?: string
  range: [Dayjs, Dayjs]
  /** 外层工具栏点「刷新」时加一。 */
  refreshKey: number
}

/** 打卡位置异常：只列出来给管理员看，不影响打卡、工时和工资。 */
export default function LocationAnomaliesPanel({ storeCode, range, refreshKey }: LocationAnomaliesPanelProps) {
  const { t } = useTranslation()
  const [report, setReport] = useState<AttendanceLocationAnomalyReportDto | null>(null)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [mapItem, setMapItem] = useState<AttendanceLocationAnomalyDto | null>(null)
  const fromDate = range[0].format('YYYY-MM-DD')
  const toDate = range[1].format('YYYY-MM-DD')
  const rangeTooLong = isLocationAnomalyRangeTooLong(dayjs(toDate).diff(dayjs(fromDate), 'day'))

  useEffect(() => {
    // 换分店或日期后，旧结果不能留在新条件下面，免得看错。
    setReport(null)
    setFailed(false)
    if (rangeTooLong) return
    let stale = false
    setLoading(true)
    getAttendanceLocationAnomalies({ storeCode, fromDate, toDate })
      .then((result) => {
        if (!stale) setReport(result)
      })
      .catch((error) => {
        console.error(error)
        if (!stale) setFailed(true)
      })
      .finally(() => {
        if (!stale) setLoading(false)
      })
    return () => {
      stale = true
      setLoading(false)
    }
  }, [fromDate, rangeTooLong, refreshKey, storeCode, toDate])

  const distanceText = (meters: number) => {
    const { unit, value } = distanceParts(meters)
    return unit === 'meters'
      ? t('posAdmin.scheduleAttendance.locationAnomaly.meters', { value })
      : t('posAdmin.scheduleAttendance.locationAnomaly.kilometers', { value })
  }
  const punchTypeText = (type: string) => (
    type === 'ClockOut'
      ? t('posAdmin.scheduleAttendance.locationAnomaly.clockOut')
      : t('posAdmin.scheduleAttendance.locationAnomaly.clockIn')
  )

  if (rangeTooLong) {
    return (
      <Alert
        type="info"
        showIcon
        message={t('posAdmin.scheduleAttendance.locationAnomaly.rangeTooLong', { days: LOCATION_ANOMALY_MAX_DAYS })}
      />
    )
  }
  if (failed) {
    return <Alert type="error" showIcon message={t('posAdmin.scheduleAttendance.locationAnomaly.loadFailed')} />
  }

  const columns: ColumnsType<AttendanceLocationAnomalyDto> = [
    // 选了单店就不再重复显示分店列，与其它页签一致。
    ...(storeCode ? [] : [{
      title: t('posAdmin.scheduleAttendance.locationAnomaly.store'),
      key: 'store',
      width: 150,
      render: (_: unknown, item: AttendanceLocationAnomalyDto) => storeDisplayName(item),
    }]),
    {
      title: t('posAdmin.scheduleAttendance.locationAnomaly.employee'),
      key: 'employee',
      width: 140,
      render: (_, item) => employeeDisplayName(item),
    },
    {
      title: t('posAdmin.scheduleAttendance.locationAnomaly.punch'),
      key: 'punch',
      width: 215,
      sorter: (a, b) => a.punchTimeLocal.localeCompare(b.punchTimeLocal),
      render: (_, item) => (
        <Space size={8}>
          <Tag bordered={false} color={item.punchType === 'ClockOut' ? 'default' : 'blue'} style={{ marginInlineEnd: 0 }}>
            {punchTypeText(item.punchType)}
          </Tag>
          {dayjs(item.punchTimeLocal).format('YYYY-MM-DD HH:mm')}
        </Space>
      ),
    },
    {
      title: t('posAdmin.scheduleAttendance.locationAnomaly.distance'),
      dataIndex: 'distanceMeters',
      width: 105,
      align: 'right',
      sorter: (a, b) => a.distanceMeters - b.distanceMeters,
      render: (value: number) => <Typography.Text strong>{distanceText(value)}</Typography.Text>,
    },
    {
      title: t('posAdmin.scheduleAttendance.locationAnomaly.accuracy'),
      key: 'accuracy',
      width: 180,
      render: (_, item) => (
        <Space size={8}>
          {typeof item.accuracyMeters === 'number' ? `±${distanceText(Math.round(item.accuracyMeters))}` : '--'}
          {item.isUncertain ? (
            <Tooltip title={t('posAdmin.scheduleAttendance.locationAnomaly.uncertainTip', { meters: report?.thresholdMeters })}>
              <Tag color="gold" style={{ marginInlineEnd: 0 }}>{t('posAdmin.scheduleAttendance.locationAnomaly.uncertain')}</Tag>
            </Tooltip>
          ) : null}
        </Space>
      ),
    },
    {
      title: t('column.action'),
      key: 'action',
      width: 90,
      render: (_, item) => (
        <Button type="link" size="small" style={{ paddingInline: 0 }} onClick={() => setMapItem(item)}>
          {t('posAdmin.scheduleAttendance.locationAnomaly.viewMap')}
        </Button>
      ),
    },
  ]

  const missingStores = report?.storesWithoutLocation ?? []
  // 一笔都没核对过时，不能显示成「没有异常」。
  const emptyText = report && report.checkedCount > 0
    ? t('posAdmin.scheduleAttendance.locationAnomaly.emptyChecked', { count: report.checkedCount, meters: report.thresholdMeters })
    : t('posAdmin.scheduleAttendance.locationAnomaly.emptyUnchecked')

  return (
    <Space direction="vertical" size={12} style={{ width: '100%' }}>
      {report ? (
        <Typography.Text type="secondary">
          {t('posAdmin.scheduleAttendance.locationAnomaly.summary', {
            checked: report.checkedCount,
            meters: report.thresholdMeters,
            count: report.items.length,
          })}
          {report.noLocationCount > 0
            ? t('posAdmin.scheduleAttendance.locationAnomaly.noLocation', { count: report.noLocationCount })
            : null}
        </Typography.Text>
      ) : null}
      {missingStores.length > 0 ? (
        <Alert
          type="warning"
          showIcon
          message={t('posAdmin.scheduleAttendance.locationAnomaly.missingStores', { count: missingStores.length })}
          description={missingStores
            .map((store) => t('posAdmin.scheduleAttendance.locationAnomaly.missingStoreItem', {
              name: storeDisplayName(store),
              count: store.punchCount,
            }))
            .join(t('posAdmin.scheduleAttendance.locationAnomaly.listSeparator'))}
        />
      ) : null}
      <MeasuredTable
        metricId="pos-admin.schedule-attendance.location-anomalies"
        rowKey="punchGuid"
        loading={loading}
        columns={columns}
        dataSource={report?.items ?? []}
        locale={{ emptyText: loading ? ' ' : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyText} /> }}
        pagination={{ defaultPageSize: 20, showSizeChanger: true, hideOnSinglePage: true }}
        scroll={{ x: storeCode ? 730 : 880 }}
        size="small"
      />

      <Modal
        title={mapItem ? t('posAdmin.scheduleAttendance.locationAnomaly.mapTitle', {
          name: employeeDisplayName(mapItem),
          distance: distanceText(mapItem.distanceMeters),
        }) : ''}
        open={Boolean(mapItem)}
        onCancel={() => setMapItem(null)}
        footer={null}
        width={680}
        destroyOnHidden
      >
        {mapItem ? (
          <>
            <Typography.Paragraph type="secondary">
              {storeDisplayName(mapItem)} · {punchTypeText(mapItem.punchType)} · {dayjs(mapItem.punchTimeLocal).format('YYYY-MM-DD HH:mm')}
            </Typography.Paragraph>
            <Suspense fallback={<div style={{ height: 360 }} />}>
              <StoreLocationMap
                store={{ latitude: mapItem.storeLatitude, longitude: mapItem.storeLongitude, label: storeDisplayName(mapItem) }}
                radiusMeters={report?.thresholdMeters ?? 0}
                punch={{
                  latitude: mapItem.punchLatitude,
                  longitude: mapItem.punchLongitude,
                  accuracyMeters: mapItem.accuracyMeters,
                  label: t('posAdmin.scheduleAttendance.locationAnomaly.punchPoint'),
                }}
                ariaLabel={t('posAdmin.scheduleAttendance.locationAnomaly.mapLabel')}
                loadFailedText={t('posAdmin.scheduleAttendance.locationAnomaly.mapLoadFailed')}
                tileLoadFailedText={t('posAdmin.scheduleAttendance.locationAnomaly.tileLoadFailed')}
              />
            </Suspense>
            <Typography.Paragraph type="secondary" style={{ margin: '8px 0 0' }}>
              {t('posAdmin.scheduleAttendance.locationAnomaly.mapLegend', { meters: report?.thresholdMeters })}
            </Typography.Paragraph>
          </>
        ) : null}
      </Modal>
    </Space>
  )
}
