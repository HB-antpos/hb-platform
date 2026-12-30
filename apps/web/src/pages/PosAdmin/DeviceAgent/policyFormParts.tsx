import { ShopOutlined } from '@ant-design/icons'
import { Form, Radio, Select, Space, Switch, Tag, TimePicker, Typography } from 'antd'
import dayjs, { type Dayjs } from 'dayjs'
import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { DeviceAgentDevice, DeviceAgentPolicy, DeviceAgentPolicyDocument } from '../../../types/deviceAgent'
import { getDeviceAgentAddedStoreCodes, getDeviceAgentScopeCoverage, type DeviceAgentScopeCoverage } from './policyLayoutLogic'

/** 策略页各分类表单共用的数据：当前编辑所基于的那一版、门店选项、受管平板（算覆盖台数）、跳到某个输入框。 */
export interface PolicyFormContextValue {
  /** 表单正在编辑的底稿（不一定是服务器上最新的一版：别人保存了新版本时，要用户自己选择载入）。 */
  policy: DeviceAgentPolicy
  storeOptions: { label: string; value: string }[]
  devices: DeviceAgentDevice[]
  /** 切到字段所在的分类，展开折叠区，再滚到这个输入框。 */
  goToField: (field: readonly string[]) => void
}

export const PolicyFormContext = createContext<PolicyFormContextValue | null>(null)

export function usePolicyFormContext() {
  const value = useContext(PolicyFormContext)
  if (!value) {
    throw new Error('usePolicyFormContext must be used inside PolicyPanel')
  }
  return value
}

// 表单里时间窗存的是「从零点算起的分钟数」（与接口一致），只在时间选择器这一层换成 dayjs。
export const minutesFieldProps = {
  getValueProps: (value: unknown) => ({
    value: typeof value === 'number' ? dayjs().startOf('day').add(value, 'minute') : null,
  }),
  normalize: (value: Dayjs | null) => (value ? value.hour() * 60 + value.minute() : null),
}

/** 分类里的一节：左侧蓝色竖条的小标题。 */
export function PolicySection({ title, extra, children }: { title: ReactNode; extra?: ReactNode; children: ReactNode }) {
  return (
    <section className="da-policy-section">
      <div className="da-policy-section-head">
        <span className="da-policy-section-title">{title}</span>
        {extra}
      </div>
      {children}
    </section>
  )
}

interface MasterSwitchBoxProps {
  label: ReactNode
  hint?: ReactNode
  /** 由 Form.Item 注入：开关状态、改值回调、输入框 id（scrollToField 靠它定位）。 */
  checked?: boolean
  onChange?: (checked: boolean) => void
  id?: string
  disabled?: boolean
}

function MasterSwitchBox({ label, hint, checked, onChange, id, disabled }: MasterSwitchBoxProps) {
  return (
    <div className={`da-policy-master${checked ? ' is-on' : ''}`}>
      <div className="da-policy-master-text">
        <label className="da-policy-master-label" htmlFor={id}>{label}</label>
        {hint ? <div className="da-policy-master-hint">{hint}</div> : null}
      </div>
      {/* disabled 为 undefined 时沿用整张表单的禁用状态（只读账号、保存中）。 */}
      <Switch id={id} checked={checked === true} onChange={onChange} disabled={disabled} />
    </div>
  )
}

/**
 * 每类（或子功能）的总开关：浅底框，说明在左、开关在右。仍是一个普通的 Form.Item，
 * 保存前校验挂到这个字段上的提示（例如「启用锁机前要先启用收银 App 管理」）照常显示在框下面。
 */
export function PolicyMasterSwitch({
  name,
  label,
  hint,
  disabled,
}: {
  name: string[]
  label: ReactNode
  hint?: ReactNode
  disabled?: boolean
}) {
  return (
    <Form.Item name={name} valuePropName="checked" className="da-policy-master-item">
      <MasterSwitchBox label={label} hint={hint} disabled={disabled || undefined} />
    </Form.Item>
  )
}

type ScopeOwner = ['agent'] | ['kiosk'] | ['findDevice'] | ['findDevice', 'photo']

/**
 * 统一的「生效范围」：指定门店 / 全部受管平板 二选一，下面一行写覆盖几家门店、几台平板。
 * 数据结构不变：仍写回这一节的 allStores 与 storeCodes；选「全部」时门店名单只是不显示，内容保留（切回来还在）。
 * 「留空不代表全部门店」的规则也不变，由保存前校验提示。
 */
export function PolicyScopeField({
  owner,
  label,
  hint,
  allHint,
  placeholder,
  disabled,
  coverage,
  coverageLabel,
  coverageNotes,
}: {
  owner: ScopeOwner
  label: ReactNode
  hint: ReactNode
  allHint: ReactNode
  placeholder: string
  disabled?: boolean
  /** 不传时按这一节自己的范围算；远程拍照要传「查找设备 ∩ 拍照」的实际范围。 */
  coverage?: DeviceAgentScopeCoverage & { allStores: boolean }
  coverageLabel?: ReactNode
  /** 覆盖行下面的补充说明，每条一行（锁机用来写平板详情里单独设了强制锁机 / 强制不锁的台数）。 */
  coverageNotes?: ReactNode[]
}) {
  const { t } = useTranslation()
  const form = Form.useFormInstance<DeviceAgentPolicyDocument>()
  const { policy, storeOptions, devices } = usePolicyFormContext()
  const allStores = Form.useWatch([...owner, 'allStores'], { form, preserve: true }) === true
  const watchedStores = Form.useWatch([...owner, 'storeCodes'], { form, preserve: true }) as string[] | undefined
  const storeCodes = useMemo(() => watchedStores ?? [], [watchedStores])
  // 已保存的那一节（旧版主后台读回来的策略里可能没有拍照这一节）。
  const saved = owner.length === 1 ? policy.document[owner[0]] : policy.document.findDevice?.photo
  const added = useMemo(() => getDeviceAgentAddedStoreCodes(saved, storeCodes), [saved, storeCodes])
  const shown = coverage ?? { ...getDeviceAgentScopeCoverage({ allStores, storeCodes }, devices), allStores }

  return (
    <Form.Item label={label} extra={allStores ? allHint : hint} className="da-policy-scope-item">
      <div className="da-policy-scope">
        <Form.Item name={[...owner, 'allStores']} noStyle getValueProps={(value) => ({ value: value === true })}>
          <Radio.Group
            optionType="button"
            disabled={disabled || undefined}
            options={[
              { label: t('deviceAgent.policy.scope.stores'), value: false },
              { label: t('deviceAgent.policy.scope.all'), value: true },
            ]}
          />
        </Form.Item>
        {allStores ? null : (
          <Form.Item name={[...owner, 'storeCodes']} style={{ marginBottom: 0 }}>
            <Select
              mode="multiple"
              allowClear
              optionFilterProp="label"
              placeholder={placeholder}
              options={storeOptions}
              disabled={disabled || undefined}
              // 已保存的名单里没有的门店标蓝「新增」，保存前一眼看出范围变大了。
              tagRender={({ label: tagLabel, value, closable, onClose }) => {
                const isAdded = added.has(String(value))
                return (
                  <Tag
                    color={isAdded ? 'blue' : undefined}
                    closable={closable}
                    onClose={onClose}
                    onMouseDown={(event) => {
                      event.preventDefault()
                      event.stopPropagation()
                    }}
                    style={{ marginInlineEnd: 4, marginBlock: 2 }}
                  >
                    {isAdded ? t('deviceAgent.policy.changes.addedTag', { name: tagLabel }) : tagLabel}
                  </Tag>
                )
              }}
            />
          </Form.Item>
        )}
        <Typography.Text type="secondary" className="da-policy-scope-coverage">
          <Space size={6}>
            <ShopOutlined />
            <span>
              {coverageLabel ? <>{coverageLabel} </> : null}
              {t(shown.allStores ? 'deviceAgent.policy.scope.coverageAll' : 'deviceAgent.policy.scope.coverage', {
                stores: shown.stores,
                tablets: shown.tablets,
              })}
            </span>
          </Space>
        </Typography.Text>
        {coverageNotes?.map((note, index) => (
          <Typography.Text key={index} type="secondary" className="da-policy-scope-coverage-note">{note}</Typography.Text>
        ))}
      </div>
    </Form.Item>
  )
}

/** 「只在指定时间段」的起止时间：收银升级、RustDesk 升级、系统更新共用。 */
export function TimeWindowFields({
  base,
  startLabel,
  endLabel,
  hint,
  disabled,
}: {
  base: ['cashier', 'upgradeWindow'] | ['rustdesk', 'upgradeWindow'] | ['systemUpdate']
  startLabel: string
  endLabel: string
  hint: ReactNode
  disabled?: boolean
}) {
  return (
    <>
      <Space size={16} wrap align="start">
        <Form.Item name={[...base, 'startMinutes']} label={startLabel} style={{ marginBottom: 8 }} {...minutesFieldProps}>
          <TimePicker format="HH:mm" minuteStep={5} needConfirm={false} disabled={disabled || undefined} />
        </Form.Item>
        <Form.Item name={[...base, 'endMinutes']} label={endLabel} style={{ marginBottom: 8 }} {...minutesFieldProps}>
          <TimePicker format="HH:mm" minuteStep={5} needConfirm={false} disabled={disabled || undefined} />
        </Form.Item>
      </Space>
      <Typography.Text type="secondary" style={{ display: 'block', marginBottom: 16 }}>{hint}</Typography.Text>
    </>
  )
}
