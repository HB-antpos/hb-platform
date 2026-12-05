import { Alert, Descriptions, Form, Modal, Select, Space, Typography, message } from 'antd'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { changeDeviceAgentDeviceStore } from '../../../services/deviceAgentService'
import type { DeviceAgentDevice } from '../../../types/deviceAgent'
import type { StoreOption } from '../../../types/deviceRegistration'
import { formatDeviceAgentModel } from './cells'
import { resolveDeviceAgentErrorMessage } from './logic'

interface ChangeStoreFormValues {
  storeCode: string
}

interface ChangeStoreModalProps {
  /** 要改门店的平板；为 null 时弹窗关闭。 */
  device: DeviceAgentDevice | null
  stores: StoreOption[]
  storeLabel: (storeCode: string) => string
  onClose: () => void
  /** 改成功后把服务端返回的这一行交回列表，列表直接替换本地行。 */
  onChanged: (device: DeviceAgentDevice) => void
}

/**
 * 把一台受管平板改到另一家门店。
 * 只改总部这边登记的门店号：凭据不变，平板上不用恢复出厂、也不用重新扫码；
 * 平板下一次取策略起，按新门店算收银 App 试点版本和管家自升级范围。
 */
export default function ChangeStoreModal({ device, stores, storeLabel, onClose, onChanged }: ChangeStoreModalProps) {
  const { t } = useTranslation()
  const [form] = Form.useForm<ChangeStoreFormValues>()
  const [submitting, setSubmitting] = useState(false)

  const currentStoreCode = device?.storeCode
  const storeOptions = useMemo(
    () => stores.map((store) => ({
      label: `${store.storeCode} / ${store.storeName}`,
      value: store.storeCode,
      // 当前门店留在列表里方便对照，但不能选：改成原门店是空操作。
      disabled: store.storeCode === currentStoreCode,
    })),
    [currentStoreCode, stores],
  )
  const localizedErrors = useMemo<Record<string, string>>(() => ({
    DEVICE_AGENT_INVALID_REQUEST: t('deviceAgent.errors.DEVICE_AGENT_INVALID_REQUEST'),
    DEVICE_AGENT_STORE_NOT_FOUND: t('deviceAgent.errors.DEVICE_AGENT_STORE_NOT_FOUND'),
    DEVICE_AGENT_DEVICE_NOT_FOUND: t('deviceAgent.errors.DEVICE_AGENT_DEVICE_NOT_FOUND'),
    DEVICE_AGENT_DEVICE_REVOKED: t('deviceAgent.errors.DEVICE_AGENT_DEVICE_REVOKED'),
  }), [t])
  const storesMissing = stores.length === 0

  const close = () => {
    if (submitting) {
      return
    }
    // 表单实例挂在本组件上，弹窗内容销毁后选过的门店仍会留着；关闭时清掉，下次打开是空的。
    form.resetFields()
    onClose()
  }

  const submit = async (values: ChangeStoreFormValues) => {
    if (!device) {
      return
    }
    setSubmitting(true)
    try {
      const updated = await changeDeviceAgentDeviceStore(device.deviceId, values.storeCode)
      message.success(t('deviceAgent.changeStore.success', { store: storeLabel(updated.storeCode) }))
      form.resetFields()
      onChanged(updated)
    } catch (error) {
      console.error('Change device agent store failed', error)
      message.error(resolveDeviceAgentErrorMessage(error, t('deviceAgent.changeStore.failed'), localizedErrors))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal
      open={Boolean(device)}
      title={t('deviceAgent.changeStore.title')}
      okText={t('deviceAgent.changeStore.ok')}
      cancelText={t('common.cancel')}
      okButtonProps={{ disabled: storesMissing }}
      confirmLoading={submitting}
      onOk={() => form.submit()}
      onCancel={close}
      maskClosable={false}
      destroyOnHidden
    >
      {device ? (
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Descriptions
            size="small"
            column={1}
            items={[
              {
                key: 'device',
                label: t('deviceAgent.changeStore.device'),
                children: device.serialNumber || formatDeviceAgentModel(device),
              },
              {
                key: 'currentStore',
                label: t('deviceAgent.changeStore.currentStore'),
                children: storeLabel(device.storeCode),
              },
            ]}
          />
          {storesMissing ? <Alert type="warning" showIcon message={t('deviceAgent.changeStore.storesUnavailable')} /> : null}
          <Form<ChangeStoreFormValues>
            form={form}
            layout="vertical"
            requiredMark={false}
            onFinish={(values) => void submit(values)}
          >
            <Form.Item
              name="storeCode"
              label={t('deviceAgent.changeStore.newStore')}
              rules={[{ required: true, message: t('deviceAgent.changeStore.newStoreRequired') }]}
              style={{ marginBottom: 0 }}
            >
              <Select
                showSearch
                optionFilterProp="label"
                options={storeOptions}
                disabled={storesMissing}
                placeholder={t('deviceAgent.changeStore.newStorePlaceholder')}
              />
            </Form.Item>
          </Form>
          <Typography.Paragraph style={{ marginBottom: 0 }}>{t('deviceAgent.changeStore.effectNote')}</Typography.Paragraph>
          <Alert type="warning" showIcon message={t('deviceAgent.changeStore.cashierNote')} />
          <Typography.Text type="secondary">{t('deviceAgent.changeStore.tabletNote')}</Typography.Text>
        </Space>
      ) : null}
    </Modal>
  )
}
