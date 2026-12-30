import { PictureOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons'
import { Alert, Button, Modal, Select, Space, Tag, Tooltip, Typography, message } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { MeasuredTable } from '../../../components/MeasuredTable'
import {
  approveUnwelcomeEntry,
  getUnwelcomeEntries,
  setUnwelcomeDisputeNote,
  withdrawUnwelcomeEntry,
} from '../../../services/faceMatchService'
import type { FaceMatchPage, FaceUnwelcomeEntry } from '../../../types/faceMatch'
import { formatDateTime } from '../FaceCameras/logic'
import {
  DISPUTE_NOTE_MAX_LENGTH,
  ENTRY_STATUS_COLORS,
  ENTRY_STATUS_FILTER_OPTIONS,
  ENTRY_STATUS_LABEL_KEYS,
  INCIDENT_CATEGORY_LABEL_KEYS,
  PAGE_SIZE,
  activationNoticeKeys,
  canViewEntryPhotos,
  canWithdrawEntry,
  collectEntryThumbnailIds,
  describeFaceMatchError,
  formatApprovalProgress,
  isEntryInRenewalGrace,
  planEntryThumbnail,
} from './logic'
import { NUMERIC_STYLE, Pager, StoreSelect, type FaceMatchTabContext } from './shared'
import EntryPhotosModal from './EntryPhotosModal'
import EntryThumbnail from './EntryThumbnail'
import ReasonModal from './ReasonModal'
import RenewEntryModal from './RenewEntryModal'
import UnwelcomeEntryModal from './UnwelcomeEntryModal'
import { useEntryThumbnails } from './useEntryThumbnails'
import { useRemote } from './useRemote'

type EntryAction = { kind: 'withdraw' | 'dispute'; entry: FaceUnwelcomeEntry } | null

/**
 * 不受欢迎人员名单条目页签（Manage / Approve）：条目表、提交、批准（两人）、续期、撤回、申诉备注、到期提醒。
 * 条目里没有姓名与事件细节。照片（敏感生物识别信息）只有两个入口：
 * 1. 首列缩略图：每个条目第 1 张参考照片的 128px 缩略图，一页一次批量请求（服务端一条审计），只为照片还能看的条目取；
 * 2. 「查看照片（N 张）」按钮：点了才挂载弹框按需逐张读取原图（每次读取服务端写审计）。
 * 已到期但参考照片还留着的条目（renewableUntilUtc 有值）显示「可续期至」，照片、续期、撤回仍可用。
 */
export default function UnwelcomeEntriesTab({ context }: { context: FaceMatchTabContext }) {
  const { t } = useTranslation()
  const { config, storeOptions, storeOptionsFailed, writeBlocked } = context
  const { unwelcomeManage } = config.permissions
  const [modal, modalContextHolder] = Modal.useModal()
  const [status, setStatus] = useState<number | undefined>(undefined)
  const [storeCode, setStoreCode] = useState<string | null>(null)
  const [page, setPage] = useState(1)
  const [createOpen, setCreateOpen] = useState(false)
  const [action, setAction] = useState<EntryAction>(null)
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set())
  // 正在看照片的条目：只在点「查看照片」后才有值，弹框随之挂载；关闭即卸载（会话 dispose、撤销 objectURL）。
  const [photoEntry, setPhotoEntry] = useState<FaceUnwelcomeEntry | null>(null)
  // 正在续期的条目：只在点「续期」后才有值，弹框随之挂载。
  const [renewEntry, setRenewEntry] = useState<FaceUnwelcomeEntry | null>(null)

  const loader = useMemo(
    () => (signal: AbortSignal) => getUnwelcomeEntries({ status, storeCode: storeCode ?? undefined, page, pageSize: PAGE_SIZE }, signal),
    [status, storeCode, page],
  )
  const entries = useRemote<FaceMatchPage<FaceUnwelcomeEntry>>(loader)

  // 本页缩略图：只收照片还能看的条目（待批准 / 生效中 / 到期后保留期内，且有照片），一页一批、最多 30 个；
  // 已撤回或保留期已过的条目不请求，直接显示「已删除」占位。
  const items = useMemo(() => entries.data?.items ?? [], [entries.data])
  const thumbnailIds = useMemo(() => collectEntryThumbnailIds(items), [items])
  const thumbnails = useEntryThumbnails(thumbnailIds)

  const describeError = useCallback((error: unknown) => describeFaceMatchError(t, error), [t])
  const uploadBlocked = writeBlocked || !config.objectStoreConfigured

  const setBusy = (entryId: string, busy: boolean) =>
    setBusyIds((current) => {
      const next = new Set(current)
      if (busy) next.add(entryId)
      else next.delete(entryId)
      return next
    })

  // 条目已生效但有要留意的事（腾讯云没收下备份 / 部分照片用不了）：成功提示之外再给一条停留更久的提醒。
  const showActivationNotices = (entry: FaceUnwelcomeEntry) => {
    for (const key of activationNoticeKeys(entry)) void message.warning(t(key), 10)
  }

  // 批准：二次确认；需要多位批准人的条目（非管理员提交的 Other）会提示还需要另一位不同的批准人，管理员一人批准即可生效。
  const approve = (entry: FaceUnwelcomeEntry) => {
    modal.confirm({
      title: t('faceMatch.unwelcome.approve.title'),
      content: entry.approvalsNeeded > 1 ? t('faceMatch.unwelcome.approve.contentTwo', { done: entry.approvalsDone, needed: entry.approvalsNeeded }) : t('faceMatch.unwelcome.approve.content'),
      okText: t('faceMatch.unwelcome.approve.ok'),
      cancelText: t('faceMatch.common.cancel'),
      onOk: async () => {
        setBusy(entry.entryId, true)
        try {
          const approved = await approveUnwelcomeEntry(entry.entryId)
          void message.success(t('faceMatch.unwelcome.approve.done'))
          showActivationNotices(approved)
          entries.reload()
        } catch (error) {
          void message.error(describeError(error))
        } finally {
          setBusy(entry.entryId, false)
        }
      },
    })
  }

  const columns = useMemo<ColumnsType<FaceUnwelcomeEntry>>(
    () => [
      {
        // 缩略图放首列（与「名单命中」列表一致）：一眼对上是哪个人；原图仍从「查看照片」按需看。
        title: t('faceMatch.unwelcome.columns.thumbnail'),
        key: 'thumbnail',
        width: 76,
        render: (_: unknown, record) => <EntryThumbnail plan={planEntryThumbnail(record)} state={thumbnails.get(record.entryId)} />,
      },
      {
        title: t('faceMatch.unwelcome.columns.category'),
        key: 'category',
        width: 190,
        render: (_: unknown, record) => (
          <div>
            <div>{INCIDENT_CATEGORY_LABEL_KEYS[record.incidentCategory] ? t(INCIDENT_CATEGORY_LABEL_KEYS[record.incidentCategory]) : record.incidentCategoryName}</div>
            {record.categoryNote ? (
              <Typography.Text type="secondary" ellipsis style={{ maxWidth: 170 }}>{record.categoryNote}</Typography.Text>
            ) : null}
          </div>
        ),
      },
      { title: t('faceMatch.unwelcome.columns.evidenceRef'), dataIndex: 'evidenceRef', width: 160, ellipsis: true },
      {
        title: t('faceMatch.unwelcome.columns.storeScope'),
        dataIndex: 'storeScope',
        width: 160,
        render: (value: string[]) => (
          <Space size={2} wrap>
            {value.slice(0, 3).map((code) => <Tag key={code} style={{ marginInlineEnd: 0 }}>{code}</Tag>)}
            {value.length > 3 ? <Tooltip title={value.join(', ')}><Tag style={{ marginInlineEnd: 0 }}>+{value.length - 3}</Tag></Tooltip> : null}
          </Space>
        ),
      },
      {
        title: t('faceMatch.common.status'),
        key: 'status',
        width: 180,
        render: (_: unknown, record) => (
          <Space size={4} wrap>
            <Tag color={ENTRY_STATUS_COLORS[record.status] ?? 'default'} style={{ marginInlineEnd: 0 }}>
              {ENTRY_STATUS_LABEL_KEYS[record.status] ? t(ENTRY_STATUS_LABEL_KEYS[record.status]) : record.statusName}
            </Tag>
            {record.expiringSoon ? <Tag color="orange" style={{ marginInlineEnd: 0 }}>{t('faceMatch.unwelcome.expiringSoon', { days: record.daysToExpiry })}</Tag> : null}
            {/* 已到期但参考照片还留着等续期：写明续期截止日（服务端给的 renewableUntilUtc，页面不自己算保留期）。 */}
            {isEntryInRenewalGrace(record) ? (
              <Tooltip title={t('faceMatch.unwelcome.renewableUntilTip')}>
                <Tag color="orange" style={{ marginInlineEnd: 0, ...NUMERIC_STYLE }}>
                  {t('faceMatch.unwelcome.renewableUntil', { date: formatDateTime(record.renewableUntilUtc).slice(0, 10) })}
                </Tag>
              </Tooltip>
            ) : null}
            {/* 状态是生效中，但自建识别服务用不了这组照片：实际认不出这个人，不能只显示「生效中」。 */}
            {record.localPhotosUnusable ? (
              <Tooltip title={t('faceMatch.unwelcome.localPhotosUnusableTip')}>
                <Tag color="red" style={{ marginInlineEnd: 0 }}>{t('faceMatch.unwelcome.localPhotosUnusable')}</Tag>
              </Tooltip>
            ) : null}
            {/* 条目已失效但腾讯云侧人员 / 参考照片还没删干净：提示后台仍在清理（不是已经删除完毕）。 */}
            {record.cleanupPending ? (
              <Tooltip title={t('faceMatch.unwelcome.cleanupPendingTip')}>
                <Tag color="blue" style={{ marginInlineEnd: 0 }}>{t('faceMatch.unwelcome.cleanupPending')}</Tag>
              </Tooltip>
            ) : null}
          </Space>
        ),
      },
      {
        title: t('faceMatch.unwelcome.columns.approvals'),
        key: 'approvals',
        width: 130,
        render: (_: unknown, record) => (
          <Tooltip title={[record.approvedByName, record.secondApprovedByName].filter(Boolean).join(' / ') || undefined}>
            <span style={NUMERIC_STYLE}>{formatApprovalProgress(record)}</span>
          </Tooltip>
        ),
      },
      {
        title: t('faceMatch.unwelcome.columns.expiresAt'),
        dataIndex: 'expiresAtUtc',
        width: 130,
        render: (value: string) => <span style={NUMERIC_STYLE}>{formatDateTime(value).slice(0, 10)}</span>,
      },
      {
        title: t('faceMatch.unwelcome.columns.submitted'),
        key: 'submitted',
        width: 190,
        render: (_: unknown, record) => (
          <div>
            <div>{record.submittedByName}</div>
            <Typography.Text type="secondary" style={NUMERIC_STYLE}>{formatDateTime(record.submittedAtUtc)}</Typography.Text>
          </div>
        ),
      },
      {
        title: t('faceMatch.unwelcome.columns.disputeNote'),
        dataIndex: 'disputeNote',
        width: 180,
        ellipsis: { showTitle: false },
        render: (value: string | null) => (value ? <Tooltip title={value} placement="topLeft"><span>{value}</span></Tooltip> : '-'),
      },
      {
        // 参考照片：批准人批准前最需要看，放在操作列前面；用链接按钮，不比「批准」更突出。
        // 待批准 / 生效中 / 到期后保留期内（照片留着等续期）且有照片才显示。
        title: t('faceMatch.unwelcome.columns.photos'),
        key: 'photos',
        width: 150,
        render: (_: unknown, record) =>
          canViewEntryPhotos(record) ? (
            <Button type="link" size="small" icon={<PictureOutlined />} style={{ paddingInline: 0 }} onClick={() => setPhotoEntry(record)}>
              {t('faceMatch.unwelcome.photos.view', { n: record.photoCount })}
            </Button>
          ) : (
            <Typography.Text type="secondary">-</Typography.Text>
          ),
      },
      {
        title: t('faceMatch.common.actions'),
        key: 'actions',
        width: 260,
        fixed: 'right',
        render: (_: unknown, record) => {
          const busy = busyIds.has(record.entryId)
          return (
            <Space size={0} wrap>
              {record.canApprove && config.permissions.unwelcomeApprove ? (
                <Button type="link" size="small" disabled={busy || writeBlocked} onClick={() => approve(record)}>
                  {t('faceMatch.unwelcome.actions.approve')}
                </Button>
              ) : null}
              {/* 续期：能否续期只认服务端的 canRenew（生效中，或到期后仍在保留期内），再加批准权限标志；页面不按状态推断。 */}
              {record.canRenew && config.permissions.unwelcomeApprove ? (
                <Button type="link" size="small" disabled={busy || writeBlocked} onClick={() => setRenewEntry(record)}>
                  {t('faceMatch.unwelcome.actions.renew')}
                </Button>
              ) : null}
              {unwelcomeManage ? (
                <Button type="link" size="small" disabled={busy || writeBlocked} onClick={() => setAction({ kind: 'dispute', entry: record })}>
                  {t('faceMatch.unwelcome.actions.dispute')}
                </Button>
              ) : null}
              {unwelcomeManage && canWithdrawEntry(record) ? (
                <Button type="link" size="small" danger disabled={busy || writeBlocked} onClick={() => setAction({ kind: 'withdraw', entry: record })}>
                  {t('faceMatch.unwelcome.actions.withdraw')}
                </Button>
              ) : null}
            </Space>
          )
        },
      },
    ],
    // approve 只依赖稳定的 setter 与 modal，随 busyIds / 语言 / 缩略图状态刷新即可。
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, busyIds, writeBlocked, unwelcomeManage, config.permissions.unwelcomeApprove, modal, thumbnails],
  )

  return (
    <Space direction="vertical" size={12} style={{ width: '100%' }}>
      {modalContextHolder}
      <Alert type="info" showIcon message={t('faceMatch.unwelcome.intro')} />
      {!config.objectStoreConfigured ? <Alert type="warning" showIcon message={t('faceMatch.unwelcome.objectStoreMissing')} /> : null}
      <Space wrap style={{ width: '100%', justifyContent: 'space-between' }}>
        <Space wrap>
          <Select
            allowClear
            style={{ width: 160 }}
            placeholder={t('faceMatch.unwelcome.allStatuses')}
            value={status}
            options={ENTRY_STATUS_FILTER_OPTIONS.map((option) => ({ value: option.value, label: t(option.labelKey) }))}
            onChange={(value: number | undefined) => {
              setStatus(value)
              setPage(1)
            }}
          />
          <StoreSelect
            options={storeOptions}
            failed={storeOptionsFailed}
            value={storeCode}
            onChange={(value) => {
              setStoreCode(value)
              setPage(1)
            }}
            placeholder={t('faceMatch.unwelcome.allStores')}
            style={{ width: 220 }}
          />
          <Button icon={<ReloadOutlined />} loading={entries.loading} onClick={entries.reload}>
            {t('faceMatch.common.refresh')}
          </Button>
        </Space>
        {unwelcomeManage ? (
          <Button type="primary" icon={<PlusOutlined />} disabled={uploadBlocked} onClick={() => setCreateOpen(true)}>
            {t('faceMatch.unwelcome.actions.create')}
          </Button>
        ) : null}
      </Space>
      {entries.error ? (
        <Alert type="error" showIcon message={describeFaceMatchError(t, entries.error)} action={<Button size="small" onClick={entries.reload}>{t('faceMatch.common.retry')}</Button>} />
      ) : null}
      <MeasuredTable<FaceUnwelcomeEntry>
        metricId="system.face-match.unwelcome-entries-table-1"
        rowKey="entryId"
        size="small"
        loading={entries.loading && !entries.data}
        dataSource={items}
        columns={columns}
        pagination={false}
        scroll={{ x: 1760 }}
        locale={{ emptyText: t('faceMatch.unwelcome.empty') }}
      />
      <Pager page={page} hasMore={entries.data?.hasMore === true} loading={entries.loading} onChange={setPage} />

      {photoEntry ? <EntryPhotosModal key={photoEntry.entryId} entry={photoEntry} onClose={() => setPhotoEntry(null)} /> : null}
      {createOpen ? <UnwelcomeEntryModal context={context} onCreated={entries.reload} onClose={() => setCreateOpen(false)} /> : null}
      {renewEntry ? (
        <RenewEntryModal
          key={renewEntry.entryId}
          entry={renewEntry}
          describeError={describeError}
          onRenewed={(renewed) => {
            void message.success(t('faceMatch.unwelcome.renew.done'))
            showActivationNotices(renewed)
            entries.reload()
          }}
          onClose={() => setRenewEntry(null)}
        />
      ) : null}
      {action?.kind === 'withdraw' ? (
        <ReasonModal
          title={t('faceMatch.unwelcome.withdraw.title')}
          // 到期后保留期内的条目已经停用：撤回的后果是立即删掉留着的参考照片、之后不能再续期，说法不同。
          description={isEntryInRenewalGrace(action.entry) ? t('faceMatch.unwelcome.withdraw.warningExpired') : t('faceMatch.unwelcome.withdraw.warning')}
          okText={t('faceMatch.unwelcome.withdraw.ok')}
          describeError={describeError}
          onSubmit={async (reason) => {
            await withdrawUnwelcomeEntry(action.entry.entryId, reason)
            void message.success(t('faceMatch.unwelcome.withdraw.done'))
            entries.reload()
          }}
          onClose={() => setAction(null)}
        />
      ) : null}
      {action?.kind === 'dispute' ? (
        <ReasonModal
          title={t('faceMatch.unwelcome.dispute.title')}
          description={t('faceMatch.unwelcome.dispute.description')}
          okText={t('faceMatch.unwelcome.dispute.ok')}
          label={t('faceMatch.unwelcome.dispute.label')}
          describeError={describeError}
          danger={false}
          optional
          maxLength={DISPUTE_NOTE_MAX_LENGTH}
          initialValue={action.entry.disputeNote ?? ''}
          onSubmit={async (note) => {
            await setUnwelcomeDisputeNote(action.entry.entryId, note)
            void message.success(t('faceMatch.unwelcome.dispute.done'))
            entries.reload()
          }}
          onClose={() => setAction(null)}
        />
      ) : null}
    </Space>
  )
}
