import { Alert, Button, Descriptions, Input, List, Modal, Radio, Skeleton, Space, Tag, Typography, message } from 'antd'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { getDeviceAgentKioskOverrideHistory, setDeviceAgentKioskOverride } from '../../../services/deviceAgentService'
import type {
  DeviceAgentDevice,
  DeviceAgentKioskOverrideHistoryItem,
  DeviceAgentKioskOverrideMode,
} from '../../../types/deviceAgent'

import { EMPTY_VALUE, formatDeviceAgentDateTime, formatDeviceAgentModel } from './cells'
import {
  DEVICE_AGENT_KIOSK_OVERRIDE_MODES,
  DEVICE_AGENT_KIOSK_OVERRIDE_NOTE_MAX_LENGTH,
  getDeviceAgentErrorCode,
  isDeviceAgentKioskOverrideDirty,
  isDeviceAgentKioskOverrideInactive,
  normalizeDeviceAgentKioskOverrideNote,
  resolveDeviceAgentErrorMessage,
} from './logic'

// 详情抽屉「锁机」一节里的三行：实际生效、本机设置（可改）、最近一次修改与修改记录。
// 抽屉按 deviceId 换一份组件状态（key），换了平板不会串到上一台的草稿和修改记录。

const HINT_STYLE = { display: 'block', fontSize: 12 } as const

/** 实际生效：总部按当前策略 + 本机设置要求这台平板锁不锁，以及依据；本机设了强制但总开关关着时说明暂不起作用。 */
export function KioskOverrideEffective({ device }: { device: DeviceAgentDevice }) {
  const { t } = useTranslation()
  const inactive = isDeviceAgentKioskOverrideInactive(device)
  return (
    <Space direction="vertical" size={4} style={{ width: '100%' }}>
      <Space size={8} wrap>
        <Tag color={device.kioskEffectiveLocked ? 'green' : 'default'} style={{ marginInlineEnd: 0 }}>
          {t(`deviceAgent.kioskOverride.effectiveValue.${device.kioskEffectiveLocked ? 'locked' : 'unlocked'}`)}
        </Tag>
        <Typography.Text type="secondary">
          {t('deviceAgent.kioskOverride.sourceLine', {
            source: t(`deviceAgent.kioskOverride.source.${device.kioskEffectiveSource}`),
          })}
        </Typography.Text>
      </Space>
      {inactive ? (
        <Typography.Text type="warning">
          {t('deviceAgent.kioskOverride.inactive', { mode: t(`deviceAgent.kioskOverride.mode.${device.kioskOverride}`) })}
        </Typography.Text>
      ) : null}
      <Typography.Text type="secondary" style={HINT_STYLE}>{t('deviceAgent.kioskOverride.effectiveHint')}</Typography.Text>
    </Space>
  )
}

interface KioskOverrideEditorProps {
  device: DeviceAgentDevice
  storeLabel: string
  /** 当前账号能不能改（与「生成应答码」同一个权限）；不能就只读显示。 */
  canEdit: boolean
  /** 保存成功后用服务端回的这一行替换列表里的旧行。 */
  onDeviceUpdated: (device: DeviceAgentDevice) => void
  onReloadDevices: () => Promise<void>
}

interface OverrideDraft {
  /** 草稿是基于哪一份已保存的设置起的；设置变了（自己保存成功、或重读到别人改过）草稿就作废。 */
  baseKey: string
  mode: DeviceAgentKioskOverrideMode
  note: string
}

/** 本机设置：三选一 + 选填备注 + 保存（保存前确认）。没有权限只读；已吊销的平板不能改。 */
export function KioskOverrideEditor({ device, storeLabel, canEdit, onDeviceUpdated, onReloadDevices }: KioskOverrideEditorProps) {
  const { t } = useTranslation()
  const baseKey = `${device.kioskOverride}|${device.kioskOverrideChangedAtUtc ?? ''}|${device.kioskOverrideNote ?? ''}`
  const [rawDraft, setRawDraft] = useState<OverrideDraft>(() => ({ baseKey, mode: device.kioskOverride, note: '' }))
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  // 关键：不用 effect 同步，直接按 baseKey 判断草稿是否过期，过期就当作没改过（避免旧草稿盖住新内容）。
  const draft = rawDraft.baseKey === baseKey ? rawDraft : { baseKey, mode: device.kioskOverride, note: '' }
  const updateDraft = (change: Partial<Pick<OverrideDraft, 'mode' | 'note'>>) => {
    setRawDraft({ ...draft, ...change, baseKey })
  }
  const revoked = Boolean(device.revokedAtUtc)
  const dirty = isDeviceAgentKioskOverrideDirty(device, draft.mode, draft.note)
  const note = normalizeDeviceAgentKioskOverrideNote(draft.note)
  const policyOff = device.kioskEffectiveSource === 'policyOff'
  const modeText = (mode: DeviceAgentKioskOverrideMode) => t(`deviceAgent.kioskOverride.mode.${mode}`)
  const localizedErrors = useMemo<Record<string, string>>(() => ({
    DEVICE_AGENT_INVALID_REQUEST: t('deviceAgent.kioskOverride.invalidRequest'),
    DEVICE_AGENT_DEVICE_NOT_FOUND: t('deviceAgent.errors.DEVICE_AGENT_DEVICE_NOT_FOUND'),
    DEVICE_AGENT_DEVICE_REVOKED: t('deviceAgent.errors.DEVICE_AGENT_DEVICE_REVOKED'),
    DEVICE_AGENT_KIOSK_OVERRIDE_SAVE_FAILED: t('deviceAgent.errors.DEVICE_AGENT_KIOSK_OVERRIDE_SAVE_FAILED'),
  }), [t])

  const submit = async () => {
    setSaving(true)
    try {
      const updated = await setDeviceAgentKioskOverride(device.deviceId, { mode: draft.mode, note })
      setConfirmOpen(false)
      onDeviceUpdated(updated)
      message.success(t('deviceAgent.kioskOverride.success'))
    } catch (error) {
      console.error('Set device agent kiosk override failed', error)
      setConfirmOpen(false)
      message.error(resolveDeviceAgentErrorMessage(error, t('deviceAgent.kioskOverride.failed'), localizedErrors))
      // 找不到、已吊销多半是页面上的状态旧了：重读一遍，按钮才会跟上。保存失败（可重试）保留草稿，直接再点保存即可。
      const code = getDeviceAgentErrorCode(error)
      if (code === 'DEVICE_AGENT_DEVICE_NOT_FOUND' || code === 'DEVICE_AGENT_DEVICE_REVOKED') {
        void onReloadDevices()
      }
    } finally {
      setSaving(false)
    }
  }

  // 已吊销的平板不会再同步，「多久生效」之类的说明没有意义，不显示。
  const hints = revoked ? null : (
    <>
      <Typography.Text type="secondary" style={HINT_STYLE}>{t('deviceAgent.kioskOverride.timingHint')}</Typography.Text>
      <Typography.Text type="secondary" style={HINT_STYLE}>{t('deviceAgent.kioskOverride.suspendHint')}</Typography.Text>
    </>
  )

  if (!canEdit) {
    return (
      <Space direction="vertical" size={4} style={{ width: '100%' }}>
        <span>{modeText(device.kioskOverride)}</span>
        <Typography.Text type="secondary">{t(`deviceAgent.kioskOverride.modeHint.${device.kioskOverride}`)}</Typography.Text>
        {hints}
      </Space>
    )
  }

  return (
    <Space direction="vertical" size={8} style={{ width: '100%' }}>
      <Radio.Group
        optionType="button"
        buttonStyle="solid"
        size="small"
        value={draft.mode}
        disabled={revoked || saving}
        onChange={(event) => updateDraft({ mode: event.target.value as DeviceAgentKioskOverrideMode })}
        options={DEVICE_AGENT_KIOSK_OVERRIDE_MODES.map((mode) => ({ label: modeText(mode), value: mode }))}
      />
      <Typography.Text type="secondary">{t(`deviceAgent.kioskOverride.modeHint.${draft.mode}`)}</Typography.Text>
      {/* 总开关关着时选强制：先说清楚现在不起作用，免得以为保存了就会锁。 */}
      {policyOff && draft.mode !== 'follow' ? (
        <Typography.Text type="warning">{t('deviceAgent.kioskOverride.draftInactive')}</Typography.Text>
      ) : null}
      {revoked ? (
        <Typography.Text type="warning">{t('deviceAgent.kioskOverride.revokedNote')}</Typography.Text>
      ) : (
        <>
          <Input.TextArea
            value={draft.note}
            onChange={(event) => updateDraft({ note: event.target.value })}
            maxLength={DEVICE_AGENT_KIOSK_OVERRIDE_NOTE_MAX_LENGTH}
            showCount
            autoSize={{ minRows: 2, maxRows: 4 }}
            disabled={saving}
            placeholder={t('deviceAgent.kioskOverride.notePlaceholder')}
            aria-label={t('deviceAgent.kioskOverride.confirmNote')}
          />
          <Space size={8} wrap>
            <Button type="primary" size="small" disabled={!dirty} loading={saving} onClick={() => setConfirmOpen(true)}>
              {t('deviceAgent.kioskOverride.save')}
            </Button>
            {dirty ? (
              <Button size="small" disabled={saving} onClick={() => updateDraft({ mode: device.kioskOverride, note: '' })}>
                {t('deviceAgent.kioskOverride.discard')}
              </Button>
            ) : null}
          </Space>
        </>
      )}
      {hints}

      <Modal
        open={confirmOpen}
        title={t('deviceAgent.kioskOverride.confirmTitle')}
        okText={t('deviceAgent.kioskOverride.save')}
        okButtonProps={{ danger: draft.mode === 'lock' }}
        cancelText={t('common.cancel')}
        confirmLoading={saving}
        onOk={() => void submit()}
        onCancel={() => {
          if (!saving) {
            setConfirmOpen(false)
          }
        }}
        destroyOnHidden
      >
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Descriptions
            size="small"
            column={1}
            items={[
              {
                key: 'device',
                label: t('deviceAgent.kioskOverride.confirmDevice'),
                children: `${storeLabel} · ${device.serialNumber || formatDeviceAgentModel(device)}`,
              },
              {
                key: 'change',
                label: t('deviceAgent.kioskOverride.confirmChange'),
                children: t('deviceAgent.kioskOverride.historyChange', {
                  from: modeText(device.kioskOverride),
                  to: modeText(draft.mode),
                }),
              },
              ...(note
                ? [{
                    key: 'note',
                    label: t('deviceAgent.kioskOverride.confirmNote'),
                    children: <span style={{ overflowWrap: 'anywhere' }}>{note}</span>,
                  }]
                : []),
            ]}
          />
          <span>{t(`deviceAgent.kioskOverride.confirmEffect.${draft.mode}`)}</span>
          {policyOff && draft.mode !== 'follow' ? (
            <Alert type="info" showIcon message={t('deviceAgent.kioskOverride.draftInactive')} />
          ) : null}
          {/* 平板正被应答码解除、或桌面页崩溃自救过：改成强制锁机也不会马上锁上，要等解除到期或策略版本变化。 */}
          {draft.mode === 'lock' && device.kioskState === 'SUSPENDED' ? (
            <Alert type="warning" showIcon message={t('deviceAgent.kioskOverride.confirmSuspended')} />
          ) : null}
          {draft.mode === 'lock' && device.kioskState === 'SELF_RELEASED' ? (
            <Alert type="warning" showIcon message={t('deviceAgent.kioskOverride.confirmSelfReleased')} />
          ) : null}
        </Space>
      </Modal>
    </Space>
  )
}

/** 最近一次修改（谁、什么时候、备注）+ 可展开的修改记录（展开时才请求）。吊销的平板也能看。 */
export function KioskOverrideHistory({ device }: { device: DeviceAgentDevice }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<DeviceAgentKioskOverrideHistoryItem[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // 关键并发处理：连点展开、保存后重读时只认最后一次请求的结果，旧响应不能覆盖新内容。
  const requestIdRef = useRef(0)
  const deviceId = device.deviceId
  const changedAt = device.kioskOverrideChangedAtUtc
  const modeText = (mode: DeviceAgentKioskOverrideMode) => t(`deviceAgent.kioskOverride.mode.${mode}`)

  const load = useCallback(async () => {
    const requestId = requestIdRef.current + 1
    requestIdRef.current = requestId
    setLoading(true)
    try {
      const loaded = await getDeviceAgentKioskOverrideHistory(deviceId)
      if (requestIdRef.current !== requestId) {
        return
      }
      setItems(loaded)
      setError(null)
    } catch (loadError) {
      if (requestIdRef.current !== requestId) {
        return
      }
      console.error('Load device agent kiosk override history failed', loadError)
      setError(resolveDeviceAgentErrorMessage(loadError, t('deviceAgent.kioskOverride.historyLoadFailed'), {
        DEVICE_AGENT_DEVICE_NOT_FOUND: t('deviceAgent.errors.DEVICE_AGENT_DEVICE_NOT_FOUND'),
      }))
    } finally {
      if (requestIdRef.current === requestId) {
        setLoading(false)
      }
    }
  }, [deviceId, t])

  useEffect(() => {
    // 展开时才请求；展开着又保存了一次（最近修改时间变了）就重读，新记录马上出现。
    if (open) {
      void load()
    }
  }, [changedAt, load, open])

  useEffect(() => () => {
    // 抽屉关掉或换了平板：让还在路上的请求作废。
    requestIdRef.current += 1
  }, [deviceId])

  let historyContent: ReactNode = null
  if (open) {
    if (error) {
      historyContent = (
        <Alert
          type="error"
          showIcon
          message={error}
          action={<Button size="small" onClick={() => void load()}>{t('common.retry')}</Button>}
        />
      )
    } else if (!items) {
      historyContent = <Skeleton active title={false} paragraph={{ rows: 2 }} />
    } else if (items.length === 0) {
      historyContent = <Typography.Text type="secondary">{t('deviceAgent.kioskOverride.historyEmpty')}</Typography.Text>
    } else {
      historyContent = (
        <List<DeviceAgentKioskOverrideHistoryItem>
          size="small"
          loading={loading}
          dataSource={items}
          rowKey="id"
          renderItem={(item) => (
            <List.Item style={{ paddingInline: 0 }}>
              <Space direction="vertical" size={2} style={{ width: '100%' }}>
                <Space size={8} wrap>
                  <Typography.Text>
                    {t('deviceAgent.kioskOverride.historyChange', { from: modeText(item.fromMode), to: modeText(item.toMode) })}
                  </Typography.Text>
                  <Typography.Text type="secondary">
                    {`${item.changedBy || EMPTY_VALUE} · ${formatDeviceAgentDateTime(item.changedAtUtc)}`}
                  </Typography.Text>
                  {/* 平板换过门店时才标出当时的门店。 */}
                  {item.storeCode && item.storeCode !== device.storeCode ? (
                    <Typography.Text type="secondary">
                      {t('deviceAgent.kioskOverride.historyStore', { store: item.storeCode })}
                    </Typography.Text>
                  ) : null}
                </Space>
                {item.note ? (
                  <Typography.Text type="secondary" style={{ overflowWrap: 'anywhere' }}>
                    {t('deviceAgent.kioskOverride.noteLine', { note: item.note })}
                  </Typography.Text>
                ) : null}
              </Space>
            </List.Item>
          )}
        />
      )
    }
  }

  return (
    <Space direction="vertical" size={4} style={{ width: '100%' }}>
      {changedAt ? (
        <>
          <Typography.Text>
            {t('deviceAgent.kioskOverride.latestLine', {
              by: device.kioskOverrideChangedBy || EMPTY_VALUE,
              at: formatDeviceAgentDateTime(changedAt),
              mode: modeText(device.kioskOverride),
            })}
          </Typography.Text>
          {device.kioskOverrideNote ? (
            <Typography.Text type="secondary" style={{ overflowWrap: 'anywhere' }}>
              {t('deviceAgent.kioskOverride.noteLine', { note: device.kioskOverrideNote })}
            </Typography.Text>
          ) : null}
        </>
      ) : (
        <Typography.Text type="secondary">{t('deviceAgent.kioskOverride.never')}</Typography.Text>
      )}
      <Button
        type="link"
        size="small"
        style={{ padding: 0, height: 'auto' }}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {t(open ? 'deviceAgent.kioskOverride.hideHistory' : 'deviceAgent.kioskOverride.showHistory')}
      </Button>
      {historyContent}
    </Space>
  )
}
