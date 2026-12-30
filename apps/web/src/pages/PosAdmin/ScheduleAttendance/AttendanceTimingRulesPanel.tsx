import { PlusOutlined, ReloadOutlined } from '@ant-design/icons'
import { Alert, Button, DatePicker, Form, InputNumber, Modal, Popconfirm, Select, Space, Switch, Tag, Typography, message } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import dayjs, { type Dayjs } from 'dayjs'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { MeasuredTable } from '../../../components/MeasuredTable'
import {
  cancelAttendanceTimingRule,
  getAttendanceTimingRules,
  restoreAttendanceTimingDefault,
  saveAttendanceTimingRule,
} from '../../../services/scheduleAttendanceService'
import type {
  AttendanceTimingRuleScopeDto,
  AttendanceTimingRulesDto,
  AttendanceTimingRuleValues,
  AttendanceTimingRuleVersionDto,
} from '../../../types/scheduleAttendance'
import { normalizeAttendanceUtcText } from './attendanceLocationTrajectoryLogic'
import {
  canRestoreTimingDefault,
  getLaterScheduledDates,
  getScheduledVersions,
  getTimingRuleDraft,
  hasTimingOverride,
  TIMING_RULE_FIELDS,
  TIMING_RULE_MAX_MINUTES,
} from './timingRulesLogic'

const K = 'posAdmin.scheduleAttendance.timingRules'

interface Props {
  storeOptions: { label: string; value: string }[]
}

interface EditorState {
  mode: 'edit' | 'restore'
  /** 空串 = 全公司默认；undefined = 新增分店，待选择。 */
  storeCode?: string
  adding?: boolean
  effectiveDate: string
  values: AttendanceTimingRuleValues
}

/** 迟到 / 严重迟到 / 早退 / 早到 / 晚走规则：全公司默认 + 分店单独设置，按生效日管理。能否修改以后端返回的 canEdit 为准。 */
export default function AttendanceTimingRulesPanel({ storeOptions }: Props) {
  const { t } = useTranslation()
  const [rules, setRules] = useState<AttendanceTimingRulesDto | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [editor, setEditor] = useState<EditorState | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setRules(await getAttendanceTimingRules())
      setLoadFailed(false)
    } catch (error) {
      console.error(error)
      setLoadFailed(true)
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => { void load() }, [load])

  const run = async (action: () => Promise<AttendanceTimingRulesDto>) => {
    setSaving(true)
    try {
      setRules(await action())
      setEditor(null)
      message.success(t('message.saveSuccess'))
    } catch (error) {
      console.error(error)
      // 后端会说明具体原因（生效日过期、别人刚改过等），直接显示。
      message.error(error instanceof Error && error.message ? error.message : t(`${K}.saveFailed`))
    } finally {
      setSaving(false)
    }
  }

  const scopeOf = (storeCode?: string) => (
    storeCode === '' ? rules?.company : rules?.stores.find((item) => item.storeCode === storeCode)
  )
  const storeLabel = (scope: AttendanceTimingRuleScopeDto) => (
    storeOptions.find((item) => item.value === scope.storeCode)?.label ?? scope.storeName ?? scope.storeCode
  )
  const minutes = (value: number | null) => (value === null ? t(`${K}.followDefault`) : t(`${K}.minutes`, { count: value }))
  const describe = (values: AttendanceTimingRuleValues) => (
    hasTimingOverride(values)
      ? TIMING_RULE_FIELDS.filter(({ key }) => values[key] !== null).map(({ key }) => `${t(`${K}.${key}`)} ${minutes(values[key])}`).join(' · ')
      : t(`${K}.allFollowDefault`)
  )
  const openEditor = (storeCode: string | undefined, mode: EditorState['mode'] = 'edit') => {
    if (!rules) return
    const draft = getTimingRuleDraft(scopeOf(storeCode), rules.earliestEffectiveDate)
    setEditor({
      mode,
      storeCode,
      adding: storeCode === undefined,
      ...draft,
      // 恢复默认不沿用待生效那一版的日期，默认越早越好。
      ...(mode === 'restore' ? { effectiveDate: rules.earliestEffectiveDate } : {}),
    })
  }

  const renderScheduled = (scope: AttendanceTimingRuleScopeDto) => getScheduledVersions(scope).map((item) => (
    <div key={item.ruleGuid}>
      <Tag color="orange">{t(`${K}.startsOn`, { date: item.effectiveDate })}</Tag>
      {describe(item)}
      {rules?.canEdit ? (
        <Popconfirm title={t(`${K}.cancelConfirm`)} onConfirm={() => run(() => cancelAttendanceTimingRule(item.ruleGuid))}>
          <Button type="link" size="small" disabled={saving}>{t(`${K}.cancelScheduled`)}</Button>
        </Popconfirm>
      ) : null}
    </div>
  ))

  const historyColumns: ColumnsType<AttendanceTimingRuleVersionDto> = [
    { title: t(`${K}.effectiveDate`), dataIndex: 'effectiveDate', width: 120 },
    { title: t(`${K}.state`), dataIndex: 'state', width: 100, render: (state: string) => t(`${K}.state${state}`) },
    { title: t(`${K}.content`), key: 'content', render: (_, item) => describe(item) },
    { title: t(`${K}.changedBy`), key: 'changedBy', width: 240, render: (_, item) => `${item.createdBy ?? '-'} · ${dayjs(normalizeAttendanceUtcText(item.createdAt)).format('YYYY-MM-DD HH:mm')}` },
  ]
  const renderHistory = (scope: AttendanceTimingRuleScopeDto) => (
    <MeasuredTable metricId="pos-admin.schedule-attendance.timing-rule-history" rowKey="ruleGuid" size="small" pagination={false} columns={historyColumns} dataSource={scope.versions} scroll={{ x: 720 }} />
  )

  const columns: ColumnsType<AttendanceTimingRuleScopeDto> = [
    {
      title: t(`${K}.store`),
      key: 'store',
      width: 180,
      render: (_, scope) => (scope.storeCode === '' ? <strong>{t(`${K}.company`)}</strong> : storeLabel(scope)),
    },
    ...TIMING_RULE_FIELDS.map(({ key }) => ({
      title: t(`${K}.${key}`),
      key,
      width: 120,
      render: (_: unknown, scope: AttendanceTimingRuleScopeDto) => (
        scope.storeCode === '' || scope.overrides[key] !== null
          ? <strong>{minutes(scope.current[key])}</strong>
          // 跟随默认的也写出实际分钟数，不用再去对照第一行。
          : <Typography.Text type="secondary">{t(`${K}.defaultValue`, { count: scope.current[key] ?? 0 })}</Typography.Text>
      ),
    })),
    { title: t(`${K}.scheduled`), key: 'scheduled', width: 320, render: (_, scope) => renderScheduled(scope) },
    ...(rules?.canEdit ? [{
      title: t(`${K}.actions`),
      key: 'actions',
      width: 170,
      render: (_: unknown, scope: AttendanceTimingRuleScopeDto) => (
        <Space size={0} wrap>
          <Button type="link" size="small" onClick={() => openEditor(scope.storeCode)}>{t(`${K}.edit`)}</Button>
          {scope.storeCode !== '' && canRestoreTimingDefault(scope) ? (
            <Button type="link" size="small" onClick={() => openEditor(scope.storeCode, 'restore')}>{t(`${K}.restore`)}</Button>
          ) : null}
        </Space>
      ),
    }] : []),
  ]

  const isCompany = editor?.storeCode === ''
  const laterDates = editor?.mode === 'edit' ? getLaterScheduledDates(scopeOf(editor.storeCode), editor.effectiveDate) : []
  const canSubmit = Boolean(editor && editor.storeCode !== undefined && (
    editor.mode === 'restore'
      || (isCompany ? TIMING_RULE_FIELDS.every(({ key }) => editor.values[key] !== null) : hasTimingOverride(editor.values))
  ))
  const submit = () => {
    if (!editor || editor.storeCode === undefined) return
    const target = { storeCode: editor.storeCode, effectiveDate: editor.effectiveDate }
    void run(() => (editor.mode === 'restore'
      ? restoreAttendanceTimingDefault(target)
      : saveAttendanceTimingRule({ ...target, ...editor.values })))
  }
  const addableStores = storeOptions.filter((option) => !rules?.stores.some((item) => item.storeCode === option.value))

  return (
    <section style={{ marginBottom: 32 }}>
      <Space wrap style={{ marginBottom: 8 }}>
        <Typography.Title level={5} style={{ margin: 0 }}>{t(`${K}.title`)}</Typography.Title>
        <Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>{t('common.refresh')}</Button>
        {rules?.canEdit ? (
          <Button size="small" type="primary" icon={<PlusOutlined />} disabled={!addableStores.length} onClick={() => openEditor(undefined)}>{t(`${K}.addStore`)}</Button>
        ) : null}
      </Space>
      <Typography.Paragraph type="secondary">{t(`${K}.hint`)}{rules && !rules.canEdit ? ` ${t(`${K}.readOnly`)}` : ''}</Typography.Paragraph>
      {loadFailed ? <Alert type="error" showIcon message={t(`${K}.loadFailed`)} style={{ marginBottom: 12 }} /> : null}
      <MeasuredTable
        metricId="pos-admin.schedule-attendance.timing-rules"
        rowKey={(scope) => scope.storeCode || 'company'}
        size="small"
        loading={loading}
        pagination={false}
        columns={columns}
        dataSource={rules ? [rules.company, ...rules.stores] : []}
        scroll={{ x: 1270 }}
        expandable={{ expandedRowRender: renderHistory, rowExpandable: (scope) => scope.versions.length > 0 }}
      />

      <Modal
        open={editor !== null}
        title={editor?.mode === 'restore' ? t(`${K}.restoreTitle`) : isCompany ? t(`${K}.editCompanyTitle`) : t(`${K}.editStoreTitle`)}
        okText={t('common.save')}
        cancelText={t('common.cancel')}
        okButtonProps={{ disabled: !canSubmit }}
        confirmLoading={saving}
        onOk={submit}
        onCancel={() => setEditor(null)}
        destroyOnHidden
      >
        {editor ? (
          <Form layout="vertical">
            {isCompany ? null : (
              <Form.Item label={t(`${K}.store`)} required>
                <Select
                  showSearch
                  optionFilterProp="label"
                  disabled={!editor.adding}
                  value={editor.storeCode}
                  options={editor.adding ? addableStores : storeOptions}
                  onChange={(storeCode: string) => setEditor({ ...editor, storeCode })}
                  placeholder={t(`${K}.selectStore`)}
                />
              </Form.Item>
            )}
            <Form.Item label={t(`${K}.effectiveDate`)} required extra={t(`${K}.effectiveDateHint`)}>
              <DatePicker
                allowClear={false}
                style={{ width: '100%' }}
                value={dayjs(editor.effectiveDate)}
                disabledDate={(date) => Boolean(rules) && date.format('YYYY-MM-DD') < (rules?.earliestEffectiveDate ?? '')}
                onChange={(date: Dayjs | null) => { if (date) setEditor({ ...editor, effectiveDate: date.format('YYYY-MM-DD') }) }}
              />
            </Form.Item>
            {editor.mode === 'restore' ? (
              <Alert type="info" showIcon message={t(`${K}.restoreHint`)} />
            ) : TIMING_RULE_FIELDS.map(({ key, min }) => {
              const value = editor.values[key]
              const companyValue = rules?.company.current[key] ?? min
              const update = (next: number | null) => setEditor({ ...editor, values: { ...editor.values, [key]: next } })
              return (
                <Form.Item key={key} label={t(`${K}.${key}`)} extra={t(`${K}.${key}Hint`)}>
                  <Space wrap>
                    {isCompany ? null : (
                      <Switch
                        aria-label={`${t(`${K}.${key}`)} ${t(`${K}.ownValue`)}`}
                        checked={value !== null}
                        checkedChildren={t(`${K}.ownValue`)}
                        unCheckedChildren={t(`${K}.followDefault`)}
                        onChange={(checked) => update(checked ? companyValue : null)}
                      />
                    )}
                    {isCompany || value !== null ? (
                      <InputNumber
                        aria-label={t(`${K}.${key}`)}
                        min={min}
                        max={TIMING_RULE_MAX_MINUTES}
                        precision={0}
                        value={value}
                        // 分店清空输入框时保留原值：「跟随默认」只能由开关切换，避免误删变成跟随。
                        onChange={(next) => { if (next !== null || isCompany) update(next) }}
                        addonAfter={t(`${K}.minutesUnit`)}
                      />
                    ) : <Typography.Text type="secondary">{t(`${K}.defaultValue`, { count: companyValue })}</Typography.Text>}
                  </Space>
                </Form.Item>
              )
            })}
            {laterDates.length ? <Alert type="warning" showIcon message={t(`${K}.laterScheduled`, { dates: laterDates.join(', ') })} /> : null}
          </Form>
        ) : null}
      </Modal>
    </section>
  )
}
