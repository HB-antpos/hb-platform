import { Alert, Button, Col, Empty, Form, Radio, Select, Space, Spin, Typography } from 'antd'
import type { FormInstance } from 'antd'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { appUpdatePolicyService } from '../../../services/appUpdatePolicyService'
import type {
  AndroidNativeTargetDevice,
  AppUpdateTargetStoreOption,
  PosIpadOtaTargetDeviceOption,
} from '../../../types/appUpdatePolicy'

import { executeLatestRequestLane, LatestRequestLane } from './appUpdatePolicyRequestLogic'
import {
  formatAndroidNativeTargetDeviceLabel,
  normalizeAndroidNativeTargets,
  type MobileAndroidNativePolicyFormValue,
} from './mobileAndroidNativePolicyLogic'

const DEVICE_PAGE_SIZE = 20
const DEVICE_SEARCH_DEBOUNCE_MS = 300

interface AndroidNativeTargetFieldsProps {
  form: FormInstance<MobileAndroidNativePolicyFormValue>
  canManage: boolean
  /** 策略未启用时范围不可改（停用保存会整体复位为「全部」）。 */
  enabled: boolean
  /** 后端随策略返回的已选设备信息：让已选标签显示设备编号，而不是一串注册 ID。 */
  savedDevices: readonly AndroidNativeTargetDevice[]
  /** 文案命名空间（安卓 Pad POS）。 */
  copyPrefix: string
}

function storeLabel(store: AppUpdateTargetStoreOption) {
  return [store.storeCode, store.storeName].filter(Boolean).join(' · ')
}

function deviceOptionLabel(device: PosIpadOtaTargetDeviceOption) {
  return formatAndroidNativeTargetDeviceLabel({
    systemDeviceNumber: device.systemDeviceNumber,
    storeCode: device.storeCode,
    remarks: device.remarks,
  })
}

/**
 * 安卓 Pad POS 强制安装的投放范围：全部 / 指定分店 / 指定设备。
 * 必须放在策略 Form 内部：字段值（targetScope / targetStoreGuids / targetDeviceRegistrationIds）由外层表单持有，
 * 提交与二次确认共用 normalizeAndroidNativeTargets，保证「看到的就是提交的」。
 */
export default function AndroidNativeTargetFields({
  form,
  canManage,
  enabled,
  savedDevices,
  copyPrefix,
}: AndroidNativeTargetFieldsProps) {
  const { t } = useTranslation()
  const targetScope = Form.useWatch('targetScope', form) ?? 'all'
  const selectedStoreGuids = Form.useWatch('targetStoreGuids', form)

  // ---- 门店候选：进入页面加载一次（与 iPad 策略同一个接口）----
  const [storeOptions, setStoreOptions] = useState<AppUpdateTargetStoreOption[]>([])
  const [storeLoading, setStoreLoading] = useState(false)
  const [storeFailed, setStoreFailed] = useState(false)
  const storeLaneRef = useRef(new LatestRequestLane())

  const loadStores = useCallback(async () => {
    setStoreLoading(true)
    setStoreFailed(false)
    const result = await executeLatestRequestLane(
      storeLaneRef.current,
      (signal) => appUpdatePolicyService.getPosIpadStoreOptions(signal),
      setStoreOptions,
    )
    if (result.status === 'failed') {
      console.error('Failed to load android native policy store options', result.error)
      setStoreFailed(true)
    }
    if (result.status !== 'stale') {
      setStoreLoading(false)
    }
  }, [])

  useEffect(() => {
    const lane = storeLaneRef.current
    void loadStores()
    return () => lane.invalidate()
  }, [loadStores])

  // 已选但候选里没有的门店（已停用 / 已删除）仍要显示出来并允许取消，不能悄悄消失。
  const mergedStoreOptions = useMemo(() => {
    const known = new Set(storeOptions.map((store) => store.storeGuid.toLowerCase()))
    return [
      ...storeOptions.map((store) => ({ value: store.storeGuid, label: storeLabel(store) })),
      ...(selectedStoreGuids ?? [])
        .filter((guid) => !known.has(guid.toLowerCase()))
        .map((guid) => ({ value: guid, label: guid })),
    ]
  }, [selectedStoreGuids, storeOptions])

  // ---- 设备候选：服务端分页搜索，只列已启用的安卓平板；选「指定设备」时才加载 ----
  const [deviceKeyword, setDeviceKeyword] = useState('')
  const [debouncedKeyword, setDebouncedKeyword] = useState('')
  const [deviceItems, setDeviceItems] = useState<PosIpadOtaTargetDeviceOption[]>([])
  const [devicePage, setDevicePage] = useState(1)
  const [deviceTotal, setDeviceTotal] = useState(0)
  const [deviceLoading, setDeviceLoading] = useState(false)
  const [deviceFailed, setDeviceFailed] = useState(false)
  const deviceLaneRef = useRef(new LatestRequestLane())
  // 搜索结果会随关键字变化；已选设备的标签要跨搜索保留，所以累计记住见过的设备。
  const rememberedLabelsRef = useRef(new Map<number, string>())

  useEffect(() => {
    const timer = window.setTimeout(
      () => setDebouncedKeyword(deviceKeyword.trim()),
      DEVICE_SEARCH_DEBOUNCE_MS,
    )
    return () => window.clearTimeout(timer)
  }, [deviceKeyword])

  const loadDevices = useCallback(async (page: number, append: boolean) => {
    setDeviceLoading(true)
    setDeviceFailed(false)
    const result = await executeLatestRequestLane(
      deviceLaneRef.current,
      (signal) => appUpdatePolicyService.getPosIpadOtaTargetDevices(
        'android',
        { keyword: debouncedKeyword, page, pageSize: DEVICE_PAGE_SIZE },
        signal,
      ),
      (response) => {
        for (const device of response.items) {
          rememberedLabelsRef.current.set(device.deviceRegistrationId, deviceOptionLabel(device))
        }
        setDeviceItems((current) => {
          if (!append) {
            return response.items
          }
          const known = new Set(current.map((item) => item.deviceRegistrationId))
          return [
            ...current,
            ...response.items.filter((item) => !known.has(item.deviceRegistrationId)),
          ]
        })
        setDevicePage(response.page)
        setDeviceTotal(response.total)
      },
    )
    if (result.status === 'failed') {
      console.error('Failed to load android native policy target devices', result.error)
      setDeviceFailed(true)
    }
    if (result.status !== 'stale') {
      setDeviceLoading(false)
    }
  }, [debouncedKeyword])

  useEffect(() => {
    const lane = deviceLaneRef.current
    if (targetScope === 'devices' && canManage) {
      void loadDevices(1, false)
    } else {
      lane.invalidate()
    }
    return () => lane.invalidate()
  }, [canManage, loadDevices, targetScope])

  const hasMoreDevices = deviceItems.length < deviceTotal

  // 下拉只放当前搜索结果：搜「0030」就只看到匹配的设备，不会混进不相关的已选设备。
  const deviceOptions = useMemo(
    () => deviceItems.map((device) => ({
      value: device.deviceRegistrationId,
      label: deviceOptionLabel(device),
    })),
    [deviceItems],
  )

  // 已选设备的标签不依赖下拉选项（labelInValue）：优先用见过的最新设备信息，
  // 其次用后端随策略返回的设备信息，记录已不存在时退回「#注册ID」，仍可取消。
  const savedLabelById = useMemo(
    () => new Map(savedDevices.map((device) => [
      device.deviceRegistrationId,
      formatAndroidNativeTargetDeviceLabel(device),
    ])),
    [savedDevices],
  )
  const labelOfDevice = (id: number) =>
    rememberedLabelsRef.current.get(id) ?? savedLabelById.get(id) ?? `#${id}`

  const scopeLocked = !canManage || !enabled

  return (
    <>
      <Col span={24}>
        <Form.Item
          name="targetScope"
          label={t('system.appDownloads.updatePolicy.targetScope')}
          extra={t(`${copyPrefix}.scopeHelp`)}
        >
          <Radio.Group
            disabled={scopeLocked}
            options={[
              { label: t('system.appDownloads.updatePolicy.targetAll'), value: 'all' },
              { label: t('system.appDownloads.updatePolicy.targetStores'), value: 'stores' },
              { label: t(`${copyPrefix}.targetDevices`), value: 'devices' },
            ]}
          />
        </Form.Item>
      </Col>
      {targetScope === 'stores' ? (
        <Col span={24}>
          {storeFailed ? (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 12 }}
              message={t('system.appDownloads.updatePolicy.storeOptionsLoadFailed')}
              action={(
                <Button size="small" onClick={() => void loadStores()}>
                  {t('system.appDownloads.updatePolicy.retry')}
                </Button>
              )}
            />
          ) : null}
          <Form.Item
            name="targetStoreGuids"
            label={t('system.appDownloads.updatePolicy.selectStores')}
            dependencies={['enabled', 'targetScope']}
            rules={[
              ({ getFieldValue }) => ({
                validator: async (_rule, value?: string[]) => {
                  const targets = normalizeAndroidNativeTargets({
                    targetScope: getFieldValue('targetScope'),
                    targetStoreGuids: value,
                  })
                  if (
                    getFieldValue('enabled')
                    && targets.targetScope === 'stores'
                    && targets.targetStoreGuids.length === 0
                  ) {
                    throw new Error(t(`${copyPrefix}.targetStoresRequired`))
                  }
                },
              }),
            ]}
          >
            <Select
              mode="multiple"
              allowClear
              showSearch
              loading={storeLoading}
              optionFilterProp="label"
              options={mergedStoreOptions}
              disabled={scopeLocked}
              placeholder={t('system.appDownloads.updatePolicy.selectStores')}
            />
          </Form.Item>
        </Col>
      ) : null}
      {targetScope === 'devices' ? (
        <Col span={24}>
          <Form.Item
            name="targetDeviceRegistrationIds"
            label={t(`${copyPrefix}.targetDevices`)}
            dependencies={['enabled', 'targetScope']}
            // 表单里存的仍是注册 ID 数组（提交 / 校验口径不变），只在控件边界转换成 labelInValue。
            getValueProps={(ids?: number[]) => ({
              value: (ids ?? []).map((id) => ({ value: id, label: labelOfDevice(id) })),
            })}
            normalize={(selected?: { value: number }[]) => (selected ?? []).map((item) => item.value)}
            rules={[
              ({ getFieldValue }) => ({
                validator: async (_rule, value?: number[]) => {
                  const targets = normalizeAndroidNativeTargets({
                    targetScope: getFieldValue('targetScope'),
                    targetDeviceRegistrationIds: value,
                  })
                  if (
                    getFieldValue('enabled')
                    && targets.targetScope === 'devices'
                    && targets.targetDeviceRegistrationIds.length === 0
                  ) {
                    throw new Error(t(`${copyPrefix}.targetDevicesRequired`))
                  }
                },
              }),
            ]}
          >
            <Select
              mode="multiple"
              labelInValue
              allowClear
              showSearch
              // 过滤交给服务端，本地不再二次过滤。
              filterOption={false}
              loading={deviceLoading}
              options={deviceOptions}
              disabled={scopeLocked}
              onSearch={setDeviceKeyword}
              placeholder={t(`${copyPrefix}.selectDevices`)}
              notFoundContent={
                deviceLoading
                  ? <Spin size="small" />
                  : deviceFailed
                    ? (
                      <Space direction="vertical" size={4}>
                        <Typography.Text type="danger">
                          {t(`${copyPrefix}.deviceLoadFailed`)}
                        </Typography.Text>
                        <Button size="small" onClick={() => void loadDevices(1, false)}>
                          {t('system.appDownloads.updatePolicy.retry')}
                        </Button>
                      </Space>
                    )
                    : (
                      <Empty
                        image={Empty.PRESENTED_IMAGE_SIMPLE}
                        description={t(`${copyPrefix}.deviceSearchEmpty`)}
                      />
                    )
              }
              popupRender={(menu) => (
                <>
                  {menu}
                  {hasMoreDevices ? (
                    <div style={{ padding: 8, textAlign: 'center' }}>
                      <Button
                        type="link"
                        size="small"
                        loading={deviceLoading}
                        // 阻止 mousedown 抢走 Select 焦点，否则点击「加载更多」会先收起下拉。
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => void loadDevices(devicePage + 1, true)}
                      >
                        {t(`${copyPrefix}.deviceLoadMore`, {
                          loaded: deviceItems.length,
                          total: deviceTotal,
                        })}
                      </Button>
                    </div>
                  ) : null}
                </>
              )}
            />
          </Form.Item>
        </Col>
      ) : null}
    </>
  )
}
