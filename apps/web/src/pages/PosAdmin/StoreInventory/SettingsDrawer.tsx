import { Alert, DatePicker, Drawer, Form, InputNumber, message, Modal, Switch, Tag } from 'antd'
import dayjs, { type Dayjs } from 'dayjs'
import { useState } from 'react'

import { saveStoreInventorySetting } from '../../../services/storeInventoryService'
import type { StoreInventorySetting } from '../../../types/storeInventory'
import { formatDay, shiftDay } from './logic'
import { LinkButton } from './parts'
import type { Tr } from './text'

/** 启用日最多往前选几天、自动入库最多等几天，和接口的限制一致。 */
const MAX_ENABLED_DAYS_AGO = 180
const MAX_AUTO_RECEIVE_DAYS = 60
const DATE_FORMAT = 'YYYY-MM-DD'

interface SettingForm {
  isEnabled: boolean
  enabledDate: Dayjs | null
  isNewStoreMode: boolean
  autoReceiveOnSign: boolean
  autoReceiveInvoiceDays: number | null
}

function describe(store: StoreInventorySetting, today: string, tr: Tr): string {
  if (!store.isEnabled) return tr('settings.offNote')
  return [
    tr('settings.enabledSince', { date: formatDay(store.enabledDate, today) }),
    store.isNewStoreMode ? tr('settings.newStoreMode') : null,
    store.autoReceiveOnSign ? tr('settings.onSignNote') : null,
    store.autoReceiveInvoiceDays ? tr('settings.overdueNote', { count: store.autoReceiveInvoiceDays }) : null,
    store.stockDate ? null : tr('settings.calculating'),
  ].filter(Boolean).join(' · ')
}

/** 「库存设置」：哪几家店启用、从哪天开始、要不要自动入库。只有能管库存的账号看得到。 */
export default function SettingsDrawer({ open, stores, today, tr, errorText, onClose, onSaved }: {
  open: boolean
  stores: readonly StoreInventorySetting[]
  today: string
  tr: Tr
  errorText: (error: unknown) => string | null
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const [editing, setEditing] = useState<StoreInventorySetting | null>(null)
  return (
    <Drawer className="store-inventory-drawer" open={open} width={620} title={tr('settings.title')} onClose={onClose}>
      <p className="store-inventory-hint">{tr('settings.hint')}</p>
      <ul className="store-inventory-settings">
        {stores.map((store) => (
          <li key={store.storeCode}>
            <span className="store-inventory-settings-main">
              <span>
                <b>{store.storeCode} {store.storeName}</b>
                <Tag className="store-inventory-tag" color={store.isEnabled ? 'green' : undefined}>
                  {store.isEnabled ? tr('settings.on') : tr('settings.off')}
                </Tag>
              </span>
              <span className="store-inventory-sub">{describe(store, today, tr)}</span>
            </span>
            <LinkButton onClick={() => setEditing(store)}>{tr('settings.edit')}</LinkButton>
          </li>
        ))}
      </ul>
      {editing ? (
        <SettingModal
          key={editing.storeCode}
          store={editing}
          tr={tr}
          errorText={errorText}
          onClose={() => setEditing(null)}
          onSaved={onSaved}
        />
      ) : null}
    </Drawer>
  )
}

function SettingModal({ store, tr, errorText, onClose, onSaved }: {
  store: StoreInventorySetting
  tr: Tr
  errorText: (error: unknown) => string | null
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const [form] = Form.useForm<SettingForm>()
  const [saving, setSaving] = useState(false)
  const isEnabled = Form.useWatch('isEnabled', form) ?? store.isEnabled
  const enabledDate = Form.useWatch('enabledDate', form)
  const isNewStoreMode = Form.useWatch('isNewStoreMode', form) ?? store.isNewStoreMode
  // 启用日、新店模式一变，整家店的库存都要重新算，先说清楚。
  const willRecalculate = isEnabled && (
    !store.isEnabled
    || isNewStoreMode !== store.isNewStoreMode
    || (enabledDate ? enabledDate.format(DATE_FORMAT) !== store.enabledDate : false)
  )

  const save = async (values: SettingForm) => {
    setSaving(true)
    try {
      await saveStoreInventorySetting(store.storeCode, {
        isEnabled: values.isEnabled,
        enabledDate: values.enabledDate?.format(DATE_FORMAT),
        isNewStoreMode: values.isNewStoreMode,
        autoReceiveOnSign: values.autoReceiveOnSign,
        autoReceiveInvoiceDays: values.autoReceiveInvoiceDays ?? null,
      })
      await onSaved()
      message.success(tr('settings.saved', { store: store.storeName }))
      onClose()
    } catch (error) {
      const text = errorText(error)
      if (text) message.error(text)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open
      title={`${store.storeCode} ${store.storeName}`}
      okText={tr('actions.save')}
      cancelText={tr('actions.cancel')}
      confirmLoading={saving}
      maskClosable={false}
      onOk={form.submit}
      onCancel={onClose}
    >
      <Form<SettingForm>
        form={form}
        layout="vertical"
        // 没启用时下面几项藏起来，值要留着一起交。
        preserve
        initialValues={{
          isEnabled: store.isEnabled,
          enabledDate: dayjs(store.enabledDate ?? store.today),
          isNewStoreMode: store.isNewStoreMode,
          autoReceiveOnSign: store.autoReceiveOnSign,
          autoReceiveInvoiceDays: store.autoReceiveInvoiceDays ?? null,
        }}
        onFinish={(values) => void save(values)}
      >
        <Form.Item name="isEnabled" label={tr('settings.enable')} valuePropName="checked" extra={tr('settings.enableHint')}>
          <Switch />
        </Form.Item>
        <div hidden={!isEnabled}>
          <Form.Item
            name="enabledDate"
            label={tr('settings.enabledDate')}
            extra={tr('settings.enabledDateHint')}
            rules={[{ required: isEnabled, message: tr('settings.enabledDateRequired') }]}
          >
            <DatePicker
              allowClear={false}
              format={DATE_FORMAT}
              minDate={dayjs(shiftDay(store.today, -MAX_ENABLED_DAYS_AGO))}
              maxDate={dayjs(store.today)}
            />
          </Form.Item>
          <Form.Item name="isNewStoreMode" label={tr('settings.newStoreMode')} valuePropName="checked" extra={tr('settings.newStoreHint')}>
            <Switch />
          </Form.Item>
          <Form.Item name="autoReceiveOnSign" label={tr('settings.onSign')} valuePropName="checked" extra={tr('settings.onSignHint')}>
            <Switch />
          </Form.Item>
          <Form.Item name="autoReceiveInvoiceDays" label={tr('settings.overdue')} extra={tr('settings.overdueHint')}>
            <InputNumber min={1} max={MAX_AUTO_RECEIVE_DAYS} precision={0} placeholder={tr('settings.overdueOff')} />
          </Form.Item>
        </div>
        {willRecalculate ? <Alert type="info" showIcon message={tr('settings.recalculateHint')} /> : null}
        {store.isEnabled && !isEnabled ? <Alert type="warning" showIcon message={tr('settings.disableHint')} /> : null}
      </Form>
    </Modal>
  )
}
