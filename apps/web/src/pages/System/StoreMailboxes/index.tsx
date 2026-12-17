import { MailOutlined, ReloadOutlined } from '@ant-design/icons'
import { Alert, Button, Form, Input, Modal, Popconfirm, Space, Tag, Tooltip, Typography, message } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { MeasuredTable } from '../../../components/MeasuredTable'
import PageContainer from '../../../components/PageContainer'
import { registerPageMessages } from '../../../i18n/registerPageMessages'
import {
  listMailSendJobs,
  listStoreMailAccounts,
  saveStoreMailAccount,
  setStoreMailAccountDisabled,
} from '../../../services/mailAdminService'
import { getActiveStores, type StoreOption } from '../../../services/storeService'
import type { MailSendJobDto, StoreMailAccountDto } from '../../../types/mail'

import storeMailboxesMessagesEn from './storeMailboxesMessages.en.json'
import storeMailboxesMessagesZh from './storeMailboxesMessages.zh.json'
import {
  ACCOUNT_STATUS_COLOR,
  SEND_JOB_STATUS_COLOR,
  buildMailboxRows,
  findStoresSharingAddress,
  validateStoreMailboxForm,
} from './storeMailboxesLogic'

// 页面文案随页面代码块懒注册，不进首屏 i18n 包。
registerPageMessages({ zh: storeMailboxesMessagesZh, en: storeMailboxesMessagesEn })

interface FormValues {
  address: string
  password: string
}

const formatTime = (value?: string | null) => (value ? new Date(value).toLocaleString() : '—')

/**
 * 分店邮箱（网页后台）：接入 / 更换 / 停用分店邮箱，看 App 的发信记录。
 * 权限 Mail.Manage 只管接入状态：这里永远看不到邮件内容，也看不到员工的个人工作邮箱；密码只进不出。
 */
export default function StoreMailboxesPage() {
  const { t } = useTranslation()
  const [form] = Form.useForm<FormValues>()
  const [stores, setStores] = useState<StoreOption[]>([])
  const [accounts, setAccounts] = useState<StoreMailAccountDto[]>([])
  const [jobs, setJobs] = useState<MailSendJobDto[]>([])
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [editingStore, setEditingStore] = useState<StoreOption | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [storeList, accountList, jobList] = await Promise.all([
        getActiveStores(),
        listStoreMailAccounts(),
        listMailSendJobs({ page: 1, pageSize: 50 }),
      ])
      setStores(storeList)
      setAccounts(accountList)
      setJobs(jobList)
    } catch (error) {
      console.error(error)
      message.error(t('storeMailboxes.loadFailed'))
    } finally {
      setLoading(false)
    }
  }, [t])

  useEffect(() => {
    void load()
  }, [load])

  const rows = useMemo(() => buildMailboxRows(stores, accounts), [stores, accounts])
  // 接入弹窗里边填边查：地址已经接在别的店就提醒（不拦），保存后几家店共用这个邮箱。
  const typedAddress = Form.useWatch('address', form)
  const sharedWith = useMemo(
    () => (editingStore ? findStoresSharingAddress(stores, accounts, typedAddress, editingStore.value) : []),
    [stores, accounts, typedAddress, editingStore],
  )
  const joinStores = (names: string[]) => names.join(t('storeMailboxes.listSeparator'))
  const statusLabel = (status: StoreMailAccountDto['status']) => t(`storeMailboxes.status.${status}`)

  const openEditor = (store: StoreOption, account: StoreMailAccountDto | null) => {
    setEditingStore(store)
    form.setFieldsValue({ address: account?.address ?? '', password: '' })
  }

  const submit = async () => {
    if (!editingStore) return
    const values = form.getFieldsValue()
    const error = validateStoreMailboxForm({ storeCode: editingStore.value, ...values })
    if (error) {
      message.warning(t(`storeMailboxes.validation.${error}`))
      return
    }

    setSaving(true)
    try {
      await saveStoreMailAccount({
        storeCode: editingStore.value,
        address: values.address.trim(),
        password: values.password,
      })
      message.success(t('storeMailboxes.saved'))
      setEditingStore(null)
      form.resetFields()
      await load()
    } catch (err) {
      console.error(err)
      // 后端的提示（密码不对 / 连不上邮件服务器等）已经是中文，直接展示。
      message.error(err instanceof Error && err.message ? err.message : t('storeMailboxes.saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  const toggleDisabled = async (account: StoreMailAccountDto) => {
    try {
      await setStoreMailAccountDisabled(account.id, account.status !== 'disabled')
      await load()
    } catch (err) {
      console.error(err)
      message.error(t('storeMailboxes.actionFailed'))
    }
  }

  const columns: ColumnsType<ReturnType<typeof buildMailboxRows>[number]> = [
    { title: t('storeMailboxes.columns.store'), dataIndex: 'storeName', render: (_, row) => `${row.storeName} (${row.storeCode})` },
    {
      title: t('storeMailboxes.columns.address'),
      render: (_, row) => {
        if (!row.account) return <Typography.Text type="secondary">{t('storeMailboxes.notConnected')}</Typography.Text>
        const others = findStoresSharingAddress(stores, accounts, row.account.address, row.storeCode)
        return (
          <Space size={6}>
            {row.account.address}
            {others.length > 0 ? (
              <Tooltip title={t('storeMailboxes.sharedTooltip', { stores: joinStores(others) })}>
                <Tag color="gold">{t('storeMailboxes.sharedTag')}</Tag>
              </Tooltip>
            ) : null}
          </Space>
        )
      },
    },
    {
      title: t('storeMailboxes.columns.status'),
      render: (_, row) =>
        row.account ? (
          <Space direction="vertical" size={0}>
            <Tag color={ACCOUNT_STATUS_COLOR[row.account.status]}>{statusLabel(row.account.status)}</Tag>
            {row.account.status === 'auth_failed' && row.account.lastFailureReason ? (
              <Typography.Text type="danger" style={{ fontSize: 12 }}>{row.account.lastFailureReason}</Typography.Text>
            ) : null}
          </Space>
        ) : (
          '—'
        ),
    },
    { title: t('storeMailboxes.columns.lastSuccess'), render: (_, row) => formatTime(row.account?.lastSuccessAtUtc) },
    {
      title: t('storeMailboxes.columns.actions'),
      render: (_, row) => (
        <Space>
          <Button size="small" onClick={() => openEditor({ label: row.storeName, value: row.storeCode }, row.account)}>
            {row.account ? t('storeMailboxes.replace') : t('storeMailboxes.connect')}
          </Button>
          {row.account ? (
            <Popconfirm
              title={row.account.status === 'disabled' ? t('storeMailboxes.enableConfirm') : t('storeMailboxes.disableConfirm')}
              onConfirm={() => void toggleDisabled(row.account!)}
            >
              <Button size="small" danger={row.account.status !== 'disabled'}>
                {row.account.status === 'disabled' ? t('storeMailboxes.enable') : t('storeMailboxes.disable')}
              </Button>
            </Popconfirm>
          ) : null}
        </Space>
      ),
    },
  ]

  const jobColumns: ColumnsType<MailSendJobDto> = [
    { title: t('storeMailboxes.jobs.time'), dataIndex: 'createdAtUtc', render: formatTime, width: 170 },
    { title: t('storeMailboxes.jobs.from'), dataIndex: 'address' },
    { title: t('storeMailboxes.jobs.sender'), dataIndex: 'senderName' },
    { title: t('storeMailboxes.jobs.to'), dataIndex: 'toAddresses', ellipsis: true },
    { title: t('storeMailboxes.jobs.subject'), dataIndex: 'subject', ellipsis: true },
    { title: t('storeMailboxes.jobs.attachments'), dataIndex: 'attachmentCount', width: 70 },
    {
      title: t('storeMailboxes.jobs.result'),
      render: (_, job) => (
        <Space direction="vertical" size={0}>
          <Tag color={SEND_JOB_STATUS_COLOR[job.status]}>{t(`storeMailboxes.jobs.status.${job.status}`)}</Tag>
          {job.failureReason ? <Typography.Text type="danger" style={{ fontSize: 12 }}>{job.failureReason}</Typography.Text> : null}
        </Space>
      ),
    },
  ]

  return (
    <PageContainer
      title={t('storeMailboxes.title')}
      subtitle={t('storeMailboxes.subtitle')}
      extra={<Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>{t('storeMailboxes.refresh')}</Button>}
    >
      <Alert
        type="info"
        showIcon
        icon={<MailOutlined />}
        style={{ marginBottom: 16 }}
        message={t('storeMailboxes.privacyNote')}
      />
      <MeasuredTable metricId="system.store-mailboxes.table-1" rowKey="storeCode" size="middle" loading={loading} columns={columns} dataSource={rows} pagination={false} />

      <Typography.Title level={5} style={{ margin: '24px 0 12px' }}>{t('storeMailboxes.jobs.title')}</Typography.Title>
      <MeasuredTable metricId="system.store-mailboxes.table-2" rowKey="id" size="small" loading={loading} columns={jobColumns} dataSource={jobs} pagination={false} />

      <Modal
        open={editingStore !== null}
        title={t('storeMailboxes.editorTitle', { store: editingStore?.label ?? '' })}
        okText={t('storeMailboxes.save')}
        cancelText={t('storeMailboxes.cancel')}
        confirmLoading={saving}
        onOk={() => void submit()}
        onCancel={() => {
          setEditingStore(null)
          form.resetFields()
        }}
        destroyOnClose
      >
        <Form form={form} layout="vertical" autoComplete="off">
          <Form.Item name="address" label={t('storeMailboxes.fields.address')}>
            <Input placeholder="store@hotbargain.com.au" autoComplete="off" />
          </Form.Item>
          {sharedWith.length > 0 ? (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 16 }}
              message={t('storeMailboxes.sharedWarning', { stores: joinStores(sharedWith) })}
            />
          ) : null}
          <Form.Item name="password" label={t('storeMailboxes.fields.password')} extra={t('storeMailboxes.fields.passwordHint')}>
            <Input.Password autoComplete="new-password" />
          </Form.Item>
        </Form>
      </Modal>
    </PageContainer>
  )
}
