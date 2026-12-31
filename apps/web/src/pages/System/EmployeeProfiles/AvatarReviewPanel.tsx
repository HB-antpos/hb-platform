import { ReloadOutlined } from '@ant-design/icons'
import { Alert, Avatar, Button, Drawer, Empty, Image, Input, Modal, Radio, Segmented, Space, Tag, Typography, message } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { MeasuredTable } from '../../../components/MeasuredTable'
import {
  AVATAR_REJECT_REASONS,
  approveAvatar,
  getAvatarReviewSummary,
  getMissingAvatars,
  getPendingAvatars,
  parseUtc,
  rejectAvatar,
  type AvatarMissingItem,
  type AvatarPerson,
  type AvatarRejectReason,
  type AvatarReviewItem,
  type AvatarReviewSummary,
} from '../../../services/employeeAvatarService'
import { RequestError } from '../../../utils/request'
import { createLatestRequestGuard, runLatestGuardedRequest } from '../../../utils/latestRequestGuard'

const NOTE_MAX_LENGTH = 300

interface LoadedData {
  summary: AvatarReviewSummary
  pending: AvatarReviewItem[]
  missing: AvatarMissingItem[]
}

const nameOf = (person: AvatarPerson) => person.fullName || person.displayName || person.username

/** 员工头像审核：看半身照确认是本人，再通过或退回。店长自己的照片只能由管理员审。 */
export default function AvatarReviewPanel({ onPendingCountChange }: { onPendingCountChange: (count: number) => void }) {
  const { t, i18n } = useTranslation()
  const [view, setView] = useState<'pending' | 'missing'>('pending')
  const [data, setData] = useState<LoadedData | null>(null)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [reviewing, setReviewing] = useState<AvatarReviewItem | null>(null)
  // 照片没显示出来就不让通过：没看清就点了等于没审。
  const [photoShown, setPhotoShown] = useState(false)
  const [photoFailed, setPhotoFailed] = useState(false)
  const [rejecting, setRejecting] = useState(false)
  const [reason, setReason] = useState<AvatarRejectReason | null>(null)
  const [note, setNote] = useState('')
  const [deciding, setDeciding] = useState(false)
  const guardRef = useRef(createLatestRequestGuard())

  const formatTime = (value: string) =>
    new Intl.DateTimeFormat(i18n.language, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(parseUtc(value))

  const load = () =>
    runLatestGuardedRequest(
      guardRef.current,
      async (): Promise<LoadedData> => {
        const [summary, pending, missing] = await Promise.all([getAvatarReviewSummary(), getPendingAvatars(), getMissingAvatars()])
        return { summary, pending, missing }
      },
      {
        onStart: () => {
          setLoading(true)
          setFailed(false)
        },
        onSuccess: (result) => {
          setData(result)
          onPendingCountChange(result.pending.length)
        },
        onError: () => setFailed(true),
        onSettled: () => setLoading(false),
      },
    )

  useEffect(() => {
    const guard = guardRef.current
    void load()
    return () => guard.invalidate()
  }, [])

  const openReview = (item: AvatarReviewItem) => {
    setReviewing(item)
    setPhotoShown(false)
    setPhotoFailed(false)
    setReason(null)
    setNote('')
  }

  const closeReview = () => {
    setRejecting(false)
    setReviewing(null)
  }

  const decide = async (action: () => Promise<unknown>, successKey: string) => {
    setDeciding(true)
    try {
      await action()
      message.success(t(successKey))
      closeReview()
      void load()
    } catch (error) {
      // 别人先审了，或本人撤回、换了新的：关掉这张并重新取列表。
      if (error instanceof RequestError && (error.status === 409 || error.status === 404)) {
        message.warning(t('system.employeeProfiles.avatar.conflict'))
        closeReview()
        void load()
      } else {
        message.error(t('system.employeeProfiles.avatar.decideFailed'))
      }
    } finally {
      setDeciding(false)
    }
  }

  const checkTag = (item: AvatarReviewItem) => {
    if (item.checkIssues.length > 0) return <Tag color="orange">{t('system.employeeProfiles.avatar.checkFailed')}</Tag>
    return item.autoChecked
      ? <Tag color="green">{t('system.employeeProfiles.avatar.checkPassed')}</Tag>
      : <Tag>{t('system.employeeProfiles.avatar.notChecked')}</Tag>
  }

  const personColumns: ColumnsType<AvatarPerson> = [
    {
      title: t('system.employeeProfiles.employee'),
      key: 'employee',
      render: (_, person) => (
        <Space direction="vertical" size={0}>
          <Typography.Text strong>{nameOf(person)}</Typography.Text>
          <Typography.Text type="secondary">@{person.username}</Typography.Text>
        </Space>
      ),
    },
    {
      title: t('system.employeeProfiles.avatar.stores'),
      key: 'stores',
      render: (_, person) => person.storeNames.join(', ') || '--',
    },
  ]

  const pendingColumns: ColumnsType<AvatarReviewItem> = [
    {
      title: t('system.employeeProfiles.avatar.photo'),
      key: 'photo',
      width: 80,
      render: (_, item) => <Avatar size={44} src={item.thumbUrl || undefined}>{nameOf(item).charAt(0).toUpperCase()}</Avatar>,
    },
    ...(personColumns as ColumnsType<AvatarReviewItem>),
    { title: t('system.employeeProfiles.avatar.submittedAt'), dataIndex: 'submittedAtUtc', width: 180, render: (value: string) => formatTime(value) },
    { title: t('system.employeeProfiles.avatar.check'), key: 'check', width: 220, render: (_, item) => checkTag(item) },
    {
      title: t('column.action'),
      key: 'action',
      width: 100,
      render: (_, item) => <Button type="link" onClick={() => openReview(item)}>{t('system.employeeProfiles.avatar.review')}</Button>,
    },
  ]

  const missingColumns: ColumnsType<AvatarMissingItem> = [
    ...(personColumns as ColumnsType<AvatarMissingItem>),
    {
      title: t('system.employeeProfiles.avatar.due'),
      dataIndex: 'dueAtUtc',
      width: 280,
      render: (value: string | null | undefined, item) => (
        <Space>
          {value ? formatTime(value) : t('system.employeeProfiles.avatar.noDeadline')}
          {value && parseUtc(value).getTime() < Date.now() ? <Tag color="red">{t('system.employeeProfiles.avatar.overdue')}</Tag> : null}
          {item.lastRejected ? <Tag color="orange">{t('system.employeeProfiles.avatar.lastRejected')}</Tag> : null}
        </Space>
      ),
    },
  ]

  if (data && !data.summary.enabled) {
    return <Empty description={t('system.employeeProfiles.avatar.notOpen')} />
  }

  return (
    <>
      <Space wrap style={{ marginBottom: 16 }}>
        <Segmented
          value={view}
          onChange={setView}
          options={[
            { value: 'pending' as const, label: `${t('system.employeeProfiles.avatar.pending')} ${data?.pending.length ?? ''}` },
            { value: 'missing' as const, label: `${t('system.employeeProfiles.avatar.missing')} ${data?.missing.length ?? ''}` },
          ]}
        />
        <Button icon={<ReloadOutlined />} onClick={() => void load()}>{t('common.refresh')}</Button>
      </Space>

      {failed ? (
        <Alert
          type="error"
          showIcon
          message={t('system.employeeProfiles.avatar.loadFailed')}
          action={<Button size="small" onClick={() => void load()}>{t('common.retry')}</Button>}
          style={{ marginBottom: 16 }}
        />
      ) : null}

      {view === 'pending' ? (
        <MeasuredTable metricId="system.employee-profiles.avatar-review-panel.table-1"
          rowKey="id"
          loading={loading}
          columns={pendingColumns}
          dataSource={data?.pending ?? []}
          locale={{ emptyText: <Empty description={t('system.employeeProfiles.avatar.emptyPending')} /> }}
          scroll={{ x: 880 }}
        />
      ) : (
        <MeasuredTable metricId="system.employee-profiles.avatar-review-panel.table-2"
          rowKey="userGuid"
          loading={loading}
          columns={missingColumns}
          dataSource={data?.missing ?? []}
          locale={{ emptyText: <Empty description={t('system.employeeProfiles.avatar.emptyMissing')} /> }}
          scroll={{ x: 720 }}
        />
      )}

      <Drawer
        width={560}
        destroyOnHidden
        open={reviewing !== null}
        onClose={closeReview}
        title={reviewing ? t('system.employeeProfiles.avatar.drawerTitle', { name: nameOf(reviewing) }) : null}
        extra={
          <Space>
            <Button danger disabled={deciding} onClick={() => setRejecting(true)}>{t('system.employeeProfiles.avatar.reject')}</Button>
            <Button
              type="primary"
              loading={deciding && !rejecting}
              disabled={!photoShown}
              onClick={() => reviewing && void decide(() => approveAvatar(reviewing.id), 'system.employeeProfiles.avatar.approved')}
            >
              {t('system.employeeProfiles.avatar.approve')}
            </Button>
          </Space>
        }
      >
        {reviewing ? (
          <Space direction="vertical" size={16} style={{ width: '100%' }}>
            {photoFailed ? <Alert type="warning" showIcon message={t('system.employeeProfiles.avatar.photoFailed')} /> : null}
            <Space align="start" size={24} wrap>
              <Image
                src={reviewing.photoUrl || undefined}
                alt={nameOf(reviewing)}
                width={270}
                height={360}
                style={{ borderRadius: 8, objectFit: 'cover' }}
                onLoad={() => setPhotoShown(true)}
                onError={() => setPhotoFailed(true)}
              />
              <Space direction="vertical" size={16}>
                <Space direction="vertical">
                  <Typography.Text type="secondary">{t('system.employeeProfiles.avatar.smallPreview')}</Typography.Text>
                  <Avatar size={64} src={reviewing.thumbUrl || undefined} />
                </Space>
                {reviewing.currentPhotoUrl ? (
                  <Space direction="vertical">
                    <Typography.Text type="secondary">{t('system.employeeProfiles.avatar.inUse')}</Typography.Text>
                    <Image src={reviewing.currentPhotoUrl} alt={t('system.employeeProfiles.avatar.inUse')} width={96} height={128} style={{ borderRadius: 8, objectFit: 'cover' }} />
                  </Space>
                ) : null}
                <Space direction="vertical">
                  <Typography.Text type="secondary">{t('system.employeeProfiles.avatar.check')}</Typography.Text>
                  {checkTag(reviewing)}
                </Space>
              </Space>
            </Space>
            <div>
              <Typography.Text strong>{t('system.employeeProfiles.avatar.confirmTitle')}</Typography.Text>
              <ul style={{ margin: '8px 0 0', paddingInlineStart: 20 }}>
                <li>{t('system.employeeProfiles.avatar.confirmSelf')}</li>
                <li>{t('system.employeeProfiles.avatar.confirmRecent')}</li>
                <li>{t('system.employeeProfiles.avatar.confirmOriginal')}</li>
              </ul>
            </div>
          </Space>
        ) : null}
      </Drawer>

      <Modal
        open={rejecting}
        title={t('system.employeeProfiles.avatar.rejectTitle')}
        okText={t('system.employeeProfiles.avatar.rejectSubmit')}
        okButtonProps={{ danger: true, disabled: !reason, loading: deciding }}
        cancelText={t('common.cancel')}
        onCancel={() => setRejecting(false)}
        onOk={() => {
          if (reviewing && reason) {
            void decide(() => rejectAvatar(reviewing.id, reason, note.trim() || undefined), 'system.employeeProfiles.avatar.rejected')
          }
        }}
      >
        <Space direction="vertical" size={16} style={{ width: '100%' }}>
          <Radio.Group value={reason} onChange={(event) => setReason(event.target.value as AvatarRejectReason)}>
            <Space direction="vertical">
              {AVATAR_REJECT_REASONS.map((item) => <Radio key={item} value={item}>{t(`system.employeeProfiles.avatar.reasons.${item}`)}</Radio>)}
            </Space>
          </Radio.Group>
          <Input.TextArea
            rows={3}
            maxLength={NOTE_MAX_LENGTH}
            showCount
            placeholder={t('system.employeeProfiles.avatar.rejectNote')}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </Space>
      </Modal>
    </>
  )
}
