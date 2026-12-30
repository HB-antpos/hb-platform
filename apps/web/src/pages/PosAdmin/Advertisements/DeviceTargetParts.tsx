import { Select, Space, Tag, Tooltip, Typography } from 'antd'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  AdvertisementDeviceOptionDto,
  AdvertisementDeviceSystem,
} from '../../../types/advertisement'
import {
  MAX_TARGET_DEVICES,
  findDeviceOption,
  groupDeviceOptionsByStore,
  indexDeviceOptions,
  resolveDeviceTargetMode,
} from './deviceTarget'

type TranslateFn = ReturnType<typeof useTranslation>['t']

/** 列表单元格里最多直接列出几台，其余放进悬停提示。 */
const MAX_VISIBLE_DEVICE_CODES = 2

// 文案键写成字面量，便于 pageMessagesContract 测试静态核对键名是否存在。
export function getDeviceSystemLabel(t: TranslateFn, system: AdvertisementDeviceSystem) {
  if (system === 'Windows') return t('posAdmin.advertisements.deviceSystems.windows')
  if (system === 'AndroidTablet') return t('posAdmin.advertisements.deviceSystems.androidTablet')
  return t('posAdmin.advertisements.deviceSystems.ipad')
}

/** 列表「投放设备」列：全部设备 / 设备类型标签 / 指定 N 台 + 设备编号。 */
export function DeviceTargetCell({
  systems,
  codes,
}: {
  systems: AdvertisementDeviceSystem[]
  codes: string[]
}) {
  const { t } = useTranslation()
  const mode = resolveDeviceTargetMode({ targetDeviceSystems: systems, targetDeviceCodes: codes })

  if (mode === 'all') {
    return <Typography.Text type="secondary">{t('posAdmin.advertisements.deviceTargetModes.all')}</Typography.Text>
  }

  if (mode === 'system') {
    return (
      <Space size={[4, 4]} wrap>
        {systems.map((system) => (
          <Tag key={system} color="geekblue" style={{ marginInlineEnd: 0 }}>
            {getDeviceSystemLabel(t, system)}
          </Tag>
        ))}
      </Space>
    )
  }

  const hiddenCount = codes.length - MAX_VISIBLE_DEVICE_CODES
  return (
    <Tooltip title={hiddenCount > 0 ? codes.join(', ') : undefined}>
      <Space direction="vertical" size={2}>
        <Tag color="gold" style={{ marginInlineEnd: 0 }}>
          {t('posAdmin.advertisements.deviceTargetCount', { count: codes.length })}
        </Tag>
        {codes.slice(0, MAX_VISIBLE_DEVICE_CODES).map((code) => (
          <Typography.Text key={code} type="secondary" style={{ fontSize: 12 }}>
            {code}
          </Typography.Text>
        ))}
        {hiddenCount > 0 ? (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            +{hiddenCount}
          </Typography.Text>
        ) : null}
      </Space>
    </Tooltip>
  )
}

/**
 * 「指定单台」多选：按分店分组，可按编号、店名、类型、备注搜索。Form.Item 注入 value / onChange。
 * options 为 null 表示还没加载到（加载中或失败）：此时不能把已选设备标成「已停用」，以免误导管理员删掉。
 */
export function DeviceCodeSelect({
  value,
  onChange,
  options,
  loading,
  formatTime,
}: {
  value?: string[]
  onChange?: (value: string[]) => void
  options: AdvertisementDeviceOptionDto[] | null
  loading: boolean
  formatTime: (value?: string | null) => string
}) {
  const { t } = useTranslation()
  const index = useMemo(() => indexDeviceOptions(options ?? []), [options])
  const groupedOptions = useMemo(
    () =>
      groupDeviceOptionsByStore(options ?? []).map((group) => ({
        label: `${group.storeName}（${group.storeCode}）`,
        options: group.devices.map((device) => ({
          value: device.deviceCode,
          label: device.deviceCode,
          searchText: [
            device.deviceCode,
            group.storeName,
            group.storeCode,
            getDeviceSystemLabel(t, device.deviceSystem),
            device.remarks ?? '',
          ]
            .join(' ')
            .toLowerCase(),
        })),
      })),
    [options, t],
  )

  return (
    <Select<string[]>
      mode="multiple"
      allowClear
      showSearch
      loading={loading}
      value={value}
      onChange={onChange}
      maxCount={MAX_TARGET_DEVICES}
      options={groupedOptions}
      placeholder={t('posAdmin.advertisements.devicesPlaceholder')}
      // 空格分开的每个词都要命中，可以搜「kotara 平板」。分组本身没有 searchText：只按组内设备匹配，没有命中的分组自动隐藏。
      filterOption={(input, option) => {
        const searchText = (option as { searchText?: string } | undefined)?.searchText
        return (
          searchText !== undefined &&
          input.trim().toLowerCase().split(/\s+/).every((word) => searchText.includes(word))
        )
      }}
      labelRender={({ value: code }) => {
        const device = findDeviceOption(index, String(code))
        if (device) return `${device.storeName?.trim() || device.storeCode} · ${device.deviceCode}`
        return options ? t('posAdmin.advertisements.deviceUnavailable', { code }) : String(code)
      }}
      optionRender={(option) => {
        const device = findDeviceOption(index, String(option.value))
        if (!device) return option.label
        return (
          <div>
            <Space size={8}>
              <span>{device.deviceCode}</span>
              <Tag style={{ marginInlineEnd: 0 }}>{getDeviceSystemLabel(t, device.deviceSystem)}</Tag>
            </Space>
            <Typography.Text type="secondary" ellipsis style={{ display: 'block', fontSize: 12 }}>
              {[
                device.remarks?.trim(),
                device.lastHeartbeatAt
                  ? t('posAdmin.advertisements.deviceLastSeen', { time: formatTime(device.lastHeartbeatAt) })
                  : t('posAdmin.advertisements.deviceNeverSeen'),
              ]
                .filter(Boolean)
                .join(' · ')}
            </Typography.Text>
          </div>
        )
      }}
    />
  )
}
