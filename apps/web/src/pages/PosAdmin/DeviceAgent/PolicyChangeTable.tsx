import { CopyOutlined } from '@ant-design/icons'
import { Button, Space, Tag, Typography, message } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { MeasuredTable } from '../../../components/MeasuredTable'
import {
  diffDeviceAgentPolicyList,
  formatDeviceAgentPolicyChangeLabel,
  formatDeviceAgentPolicyChangeValue,
  formatDeviceAgentPolicyChangesText,
  type DeviceAgentPolicyChange,
  type DeviceAgentPolicyChangeValue,
} from './policyLayoutLogic'

// 名单里没变的项超过这个数就折成「其余 N 项不变」，免得 14 条使用限制把表格撑得很长。
const MAX_PLAIN_ITEMS = 4

interface PolicyChangeTableProps {
  changes: DeviceAgentPolicyChange[]
  formatStore: (storeCode: string) => string
  /** 点分类名跳到对应输入框；不传时分类名只是文字（例如冲突后，表单已换成别人的新版）。 */
  onGoTo?: (change: DeviceAgentPolicyChange) => void
}

/** 名单类的值（试点门店、范围、权限、包名、使用限制……）取出可比较的条目和显示写法。 */
function listItems(value: DeviceAgentPolicyChangeValue, t: (key: string) => string, formatStore: (code: string) => string) {
  switch (value.kind) {
    case 'list':
      return { raw: value.items, label: (item: string) => item }
    case 'options':
      return { raw: value.items, label: (item: string) => t(`${value.labelPrefix}.${item}`) }
    case 'stores':
      return { raw: value.storeCodes, label: formatStore }
    case 'scope':
      return value.allStores ? null : { raw: value.storeCodes, label: formatStore }
    default:
      return null
  }
}

/**
 * 改动摘要表：分类 / 项目 / 原来 / 改成。名单类只标出新增（蓝）和去掉（删除线），没变的照常列出或折叠。
 * 保存确认框、「查看改动」、载入新版前的确认、冲突后列出没存上的改动，四处共用。
 */
export default function PolicyChangeTable({ changes, formatStore, onGoTo }: PolicyChangeTableProps) {
  const { t } = useTranslation()
  const text = (value: DeviceAgentPolicyChangeValue) => formatDeviceAgentPolicyChangeValue(value, t, formatStore)

  const renderBefore = (change: DeviceAgentPolicyChange): ReactNode => {
    const before = listItems(change.before, t, formatStore)
    if (before && listItems(change.after, t, formatStore) && before.raw.length > MAX_PLAIN_ITEMS) {
      return t('deviceAgent.policy.changes.total', { count: before.raw.length })
    }
    return text(change.before)
  }

  const renderAfter = (change: DeviceAgentPolicyChange): ReactNode => {
    const before = listItems(change.before, t, formatStore)
    const after = listItems(change.after, t, formatStore)
    // 一边是「全部」、另一边是名单（或不是名单类）：直接写改后的值。
    if (!before || !after) {
      return text(change.after)
    }
    const { added, removed, kept } = diffDeviceAgentPolicyList(before.raw, after.raw)
    const separator = t('deviceAgent.policy.changes.values.separator')
    return (
      <Space size={[4, 4]} wrap>
        {kept.length > 0 && kept.length <= MAX_PLAIN_ITEMS ? <span>{kept.map(after.label).join(separator)}</span> : null}
        {kept.length > MAX_PLAIN_ITEMS ? (
          <Typography.Text type="secondary">{t('deviceAgent.policy.changes.keptMore', { count: kept.length })}</Typography.Text>
        ) : null}
        {added.map((item) => (
          <Tag key={`+${item}`} color="blue" bordered={false} style={{ marginInlineEnd: 0 }}>
            {t('deviceAgent.policy.changes.addedTag', { name: after.label(item) })}
          </Tag>
        ))}
        {removed.map((item) => (
          <Tag key={`-${item}`} bordered={false} style={{ marginInlineEnd: 0, textDecoration: 'line-through' }}>
            {t('deviceAgent.policy.changes.removedTag', { name: before.label(item) })}
          </Tag>
        ))}
        {kept.length === 0 && added.length === 0 ? text(change.after) : null}
      </Space>
    )
  }

  const columns: ColumnsType<DeviceAgentPolicyChange> = [
    {
      title: t('deviceAgent.policy.changes.columns.category'),
      key: 'category',
      width: 120,
      render: (_, change) => (onGoTo ? (
        <Typography.Link onClick={() => onGoTo(change)}>{t(`deviceAgent.policy.categories.${change.category}`)}</Typography.Link>
      ) : t(`deviceAgent.policy.categories.${change.category}`)),
    },
    {
      title: t('deviceAgent.policy.changes.columns.item'),
      key: 'item',
      render: (_, change) => formatDeviceAgentPolicyChangeLabel(change, t),
    },
    { title: t('deviceAgent.policy.changes.columns.before'), key: 'before', width: '22%', render: (_, change) => renderBefore(change) },
    { title: t('deviceAgent.policy.changes.columns.after'), key: 'after', width: '30%', render: (_, change) => renderAfter(change) },
  ]

  return (
    <MeasuredTable<DeviceAgentPolicyChange>
      metricId="pos-admin.device-agent.policy-changes"
      size="small"
      rowKey="key"
      columns={columns}
      dataSource={changes}
      pagination={false}
      // 改动多时表格自己滚动，不把确认按钮挤出屏幕。
      scroll={changes.length > 8 ? { y: 320 } : undefined}
    />
  )
}

/** 「复制改动清单」按钮：冲突后表单已换成新版，这份清单是重新修改的依据。 */
export function CopyPolicyChangesButton({ changes, formatStore }: { changes: DeviceAgentPolicyChange[]; formatStore: (storeCode: string) => string }) {
  const { t } = useTranslation()
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(formatDeviceAgentPolicyChangesText(changes, t, formatStore))
      message.success(t('deviceAgent.policy.changes.copied'))
    } catch (error) {
      console.error('Copy device agent policy changes failed', error)
      message.error(t('deviceAgent.policy.changes.copyFailed'))
    }
  }
  return (
    <Button icon={<CopyOutlined />} disabled={changes.length === 0} onClick={() => void copy()}>
      {t('deviceAgent.policy.changes.copy')}
    </Button>
  )
}
