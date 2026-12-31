import { Alert, Avatar, Button, DatePicker, Drawer, Empty, Input, InputNumber, Select, Spin, message } from 'antd'
import dayjs from 'dayjs'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { registerPageMessages } from '../../../i18n/registerPageMessages'
import {
  getAttendanceOvertimeShifts,
  previewAttendanceOvertime,
  saveAttendanceOvertime,
} from '../../../services/attendancePayrollService'
import type { AttendanceOvertimePreviewDto, AttendanceOvertimeShiftDto } from '../../../types/attendancePayroll'
import { avatarColorOf, initialsOf } from '../AttendanceReview/reviewLogic'
import { minutesLabel } from './hoursCellDetailLogic'
import './managerOvertime.css'
import {
  OVERTIME_REASON_MAX,
  buildOvertimeTimeline,
  defaultOvertimeMinutes,
  isAttendanceErrorCode,
  lastClockOut,
  overtimeMaxMinutes,
  overtimeQuickOptions,
  selectableOvertimeShifts,
} from './managerOvertimeLogic'
import messagesEn from './managerOvertimeMessages.en.json'
import messagesZh from './managerOvertimeMessages.zh.json'
import { manualEntryErrorText } from './manualEntryLogic'
import { formatHours } from './payrollLogic'

registerPageMessages({ zh: messagesZh, en: messagesEn })

/** 打开方式：直接给班次（工时格子），或先选班次（考勤审核页）。 */
export type ManagerOvertimeTarget =
  | { mode: 'shift'; shift: AttendanceOvertimeShiftDto; editingGuid?: string }
  | { mode: 'pick'; storeCode?: string; fromDate: string; toDate: string }

interface ManagerOvertimeDrawerProps {
  /** null = 关闭。每次打开都要传新对象，抽屉据此重置填写内容。 */
  target: ManagerOvertimeTarget | null
  storeOptions: readonly { value: string; label: string }[]
  onClose: () => void
  onSaved: () => void
}

const PREVIEW_DEBOUNCE_MS = 400

type PreviewState =
  | { status: 'loading' }
  | { status: 'ok'; minutes: number; data: AttendanceOvertimePreviewDto }
  | { status: 'error'; text: string }

export default function ManagerOvertimeDrawer({ target, storeOptions, onClose, onSaved }: ManagerOvertimeDrawerProps) {
  const { t } = useTranslation()
  const [storeCode, setStoreCode] = useState<string>()
  const [range, setRange] = useState<[string, string]>(['', ''])
  const [userGuid, setUserGuid] = useState<string>()
  const [shifts, setShifts] = useState<AttendanceOvertimeShiftDto[]>([])
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string>()
  const [loadVersion, setLoadVersion] = useState(0)
  const [pickedGuid, setPickedGuid] = useState<string>()
  // 有值 = 填写步骤
  const [shift, setShift] = useState<AttendanceOvertimeShiftDto | null>(null)
  const [minutes, setMinutes] = useState(0)
  const [reason, setReason] = useState('')
  const [preview, setPreview] = useState<PreviewState | null>(null)
  const [previewVersion, setPreviewVersion] = useState(0)
  const [saving, setSaving] = useState(false)
  const picking = target?.mode === 'pick'
  const editingGuid = target?.mode === 'shift' ? target.editingGuid : undefined

  const units = { hour: t('managerOvertime.hours'), minute: t('managerOvertime.minutes') }
  const label = (value: number) => minutesLabel(value, units) || `0 ${units.minute}`

  const openForm = (next: AttendanceOvertimeShiftDto, replaceGuid?: string) => {
    setShift(next)
    setMinutes(defaultOvertimeMinutes(next, replaceGuid))
    setReason((next.overtimes.find((item) => item.approvalGuid === replaceGuid)?.reason ?? '').slice(0, OVERTIME_REASON_MAX))
    setPreview(null)
  }

  useEffect(() => {
    if (!target) return
    setPickedGuid(undefined)
    setUserGuid(undefined)
    setShifts([])
    setLoadError(undefined)
    if (target.mode === 'shift') {
      openForm(target.shift, target.editingGuid)
      return
    }
    setShift(null)
    setStoreCode(target.storeCode ?? (storeOptions.length === 1 ? storeOptions[0].value : undefined))
    setRange([target.fromDate, target.toDate])
    // 只在每次打开时重置，分店列表刷新不应清掉正在填的内容
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target])

  // 选班次：一次取全店班次，员工筛选在本地做（员工下拉也由这份数据得出，不需要额外的员工查看权限）
  useEffect(() => {
    if (!picking || !storeCode || !range[0] || !range[1]) return undefined
    let cancelled = false
    setLoading(true)
    setLoadError(undefined)
    getAttendanceOvertimeShifts({ storeCode, fromDate: range[0], toDate: range[1] })
      .then((list) => { if (!cancelled) setShifts(list) })
      .catch((error) => {
        if (cancelled) return
        setShifts([])
        setLoadError(manualEntryErrorText(error, t('managerOvertime.loadFailed')))
      })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [loadVersion, picking, range, storeCode, t])

  const employeeOptions = useMemo(() => {
    const names = new Map(shifts.map((item) => [item.userGuid, item.userName ?? item.userGuid]))
    return [...names].map(([value, name]) => ({ value, label: name })).sort((a, b) => a.label.localeCompare(b.label))
  }, [shifts])
  const visibleShifts = useMemo(() => selectableOvertimeShifts(shifts, userGuid), [shifts, userGuid])
  const picked = visibleShifts.find((item) => item.scheduleGuid === pickedGuid)

  const maxMinutes = shift ? overtimeMaxMinutes(shift, editingGuid) : 0
  const minutesValid = minutes >= 1 && minutes <= maxMinutes

  // 改时长后防抖预览；原因不影响工时，不触发重算
  useEffect(() => {
    if (!target || !shift || !minutesValid) {
      setPreview(null)
      return undefined
    }
    let cancelled = false
    setPreview({ status: 'loading' })
    const timer = window.setTimeout(() => {
      previewAttendanceOvertime({ scheduleGuid: shift.scheduleGuid, minutes, replaceApprovalGuid: editingGuid })
        .then((data) => { if (!cancelled) setPreview({ status: 'ok', minutes, data }) })
        .catch((error) => {
          if (!cancelled) setPreview({ status: 'error', text: manualEntryErrorText(error, t('managerOvertime.previewFailed')) })
        })
    }, PREVIEW_DEBOUNCE_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [editingGuid, minutes, minutesValid, previewVersion, shift, t, target])

  const ready = preview?.status === 'ok' && preview.minutes === minutes ? preview.data : null

  const save = async () => {
    if (!shift || !ready || !reason.trim() || saving) return
    setSaving(true)
    try {
      await saveAttendanceOvertime({
        scheduleGuid: shift.scheduleGuid,
        minutes,
        reason: reason.trim(),
        replaceApprovalGuid: editingGuid,
        previewRevision: ready.previewRevision,
      })
      message.success(t(ready.requiresApproval
        ? 'managerOvertime.submitted'
        : editingGuid ? 'managerOvertime.updated' : 'managerOvertime.created'))
      onSaved()
      onClose()
    } catch (error) {
      if (isAttendanceErrorCode(error, 'OVERTIME_PREVIEW_STALE')) {
        // 打卡或加班在预览后变了：重算一次让店长核对，不自动替他保存
        setPreviewVersion((value) => value + 1)
        message.warning(t('managerOvertime.stale'))
      } else {
        message.error(manualEntryErrorText(error, t('managerOvertime.saveFailed')))
      }
    } finally {
      setSaving(false)
    }
  }

  const renderPicker = () => (
    <>
      <div className="mot-filters">
        {target?.mode === 'pick' && !target.storeCode && storeOptions.length > 1 ? (
          <Select
            showSearch
            optionFilterProp="label"
            aria-label={t('managerOvertime.store')}
            placeholder={t('managerOvertime.storePlaceholder')}
            value={storeCode}
            options={[...storeOptions]}
            onChange={(value) => {
              setStoreCode(value)
              setShifts([])
              setUserGuid(undefined)
              setPickedGuid(undefined)
            }}
          />
        ) : null}
        <Select
          allowClear
          showSearch
          optionFilterProp="label"
          placeholder={t('managerOvertime.allEmployees')}
          value={userGuid}
          options={employeeOptions}
          onChange={(value) => { setUserGuid(value); setPickedGuid(undefined) }}
        />
        <DatePicker.RangePicker
          allowClear={false}
          value={range[0] ? [dayjs(range[0]), dayjs(range[1])] : null}
          onChange={(value) => {
            if (!value?.[0] || !value[1]) return
            setRange([value[0].format('YYYY-MM-DD'), value[1].format('YYYY-MM-DD')])
            setPickedGuid(undefined)
          }}
        />
      </div>
      <div className="mot-muted">{t(userGuid ? 'managerOvertime.pickHintEmployee' : 'managerOvertime.pickHintSuggested')}</div>
      {loadError ? (
        <Alert
          className="mot-alert"
          type="error"
          showIcon
          message={loadError}
          action={<Button size="small" onClick={() => setLoadVersion((value) => value + 1)}>{t('managerOvertime.retry')}</Button>}
        />
      ) : (
        <Spin spinning={loading}>
          <div className="mot-list">
            {visibleShifts.map((item) => {
              const out = lastClockOut(item.segments)
              const existing = item.overtimes.reduce((sum, record) => sum + record.minutes, 0)
              return (
                <button
                  key={item.scheduleGuid}
                  type="button"
                  aria-pressed={item.scheduleGuid === pickedGuid}
                  className={`mot-item${item.scheduleGuid === pickedGuid ? ' is-on' : ''}`}
                  onClick={() => setPickedGuid(item.scheduleGuid)}
                >
                  <span>
                    <span>{shiftTitle(item)}</span>
                    <br />
                    <span className="mot-muted">
                      {out
                        ? t('managerOvertime.shiftLineOut', { start: item.scheduleStart, end: item.scheduleEnd, out })
                        : t('managerOvertime.shiftLine', { start: item.scheduleStart, end: item.scheduleEnd })}
                      {existing > 0 ? ` · ${t('managerOvertime.shiftExisting', { text: label(existing) })}` : ''}
                    </span>
                  </span>
                  {item.outsideScheduleMinutes > 0 ? <b>{label(item.outsideScheduleMinutes)}</b> : null}
                </button>
              )
            })}
            {!loading && storeCode && visibleShifts.length === 0
              ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t(userGuid ? 'managerOvertime.pickEmptyEmployee' : 'managerOvertime.pickEmpty')} />
              : null}
          </div>
        </Spin>
      )}
      <div className="mot-muted">{t('managerOvertime.pickNote')}</div>
    </>
  )

  const shiftTitle = (item: AttendanceOvertimeShiftDto) => t('managerOvertime.shiftTitle', {
    name: item.userName ?? '',
    weekday: t(`managerOvertime.weekday.${dayjs(item.workDate).day()}`),
    date: dayjs(item.workDate).format('MM-DD'),
  })

  const renderForm = (current: AttendanceOvertimeShiftDto) => {
    const timeline = buildOvertimeTimeline(current)
    // 早到、晚走分开写；为 0 的不写
    const outsideParts = ([['early', current.earlyOutsideMinutes], ['late', current.lateOutsideMinutes]] as const)
      .filter(([, value]) => value > 0)
      .map(([kind, value]) => t(`managerOvertime.punched.${kind}`, { text: label(value) }))
    const storeName = storeOptions.find((option) => option.value === current.storeCode)?.label
    const more = ready ? minutes + ready.otherOvertimeMinutes - ready.outsideScheduleMinutes : 0
    return (
      <>
        <div className="mot-person">
          <Avatar size={40} style={{ background: avatarColorOf(current.userName) }}>{initialsOf(current.userName)}</Avatar>
          <div>
            <div className="mot-person-name">{shiftTitle(current)}</div>
            {storeName ? <div className="mot-muted">{storeName}</div> : null}
          </div>
        </div>

        <div className="mot-field">
          <div className="mot-muted">{t('managerOvertime.schedule', { start: current.scheduleStart, end: current.scheduleEnd })}</div>
          {timeline ? (
            <>
              <div className="mot-track"><span className="mot-bar mot-bar-schedule" style={{ left: `${timeline.schedule.left}%`, width: `${timeline.schedule.width}%` }} /></div>
              <div className="mot-muted">
                {t('managerOvertime.actual')} {current.segments.map((segment) => `${segment.start}–${segment.end ?? '?'}`).join(' · ')}
              </div>
              <div className="mot-track">
                {timeline.punches.map((bar, index) => (
                  <span key={index} className={`mot-bar mot-bar-${bar.kind}`} style={{ left: `${bar.left}%`, width: `${bar.width}%` }} />
                ))}
              </div>
              <div className="mot-ticks" aria-hidden="true">
                {timeline.ticks.map((tick) => <span key={tick.left} style={{ left: `${tick.left}%` }}>{tick.label}</span>)}
              </div>
            </>
          ) : null}
          {outsideParts.length > 0 ? <div className="mot-outside">{t('managerOvertime.outside')}<b>{outsideParts.join(' · ')}</b></div> : null}
        </div>

        <div className="mot-field">
          <div className="mot-label">
            {t('managerOvertime.duration')}
            <span className="mot-muted">{t('managerOvertime.durationHint', { text: label(maxMinutes) })}</span>
          </div>
          <div className="mot-duration">
            <InputNumber
              min={0}
              max={Math.floor(maxMinutes / 60)}
              precision={0}
              value={Math.floor(minutes / 60)}
              addonAfter={units.hour}
              aria-label={units.hour}
              disabled={saving}
              onChange={(value) => setMinutes((value ?? 0) * 60 + (minutes % 60))}
            />
            <InputNumber
              min={0}
              max={59}
              precision={0}
              value={minutes % 60}
              addonAfter={units.minute}
              aria-label={units.minute}
              disabled={saving}
              onChange={(value) => setMinutes(Math.floor(minutes / 60) * 60 + (value ?? 0))}
            />
          </div>
          <div className="mot-quick">
            {overtimeQuickOptions(current, maxMinutes).map((option) => (
              <Button
                key={option.kind + option.minutes}
                size="small"
                type={option.minutes === minutes ? 'primary' : 'default'}
                ghost={option.minutes === minutes}
                disabled={saving}
                onClick={() => setMinutes(option.minutes)}
              >
                {option.kind === 'fixed' ? label(option.minutes) : t(`managerOvertime.punched.${option.kind}`, { text: label(option.minutes) })}
              </Button>
            ))}
          </div>
        </div>
        {minutes > maxMinutes ? <Alert className="mot-alert" type="error" showIcon message={t('managerOvertime.overLimit', { text: label(maxMinutes) })} /> : null}
        {ready?.exceedsPunch ? (
          <Alert
            className="mot-alert"
            type="warning"
            showIcon
            message={ready.outsideScheduleMinutes > 0
              ? t('managerOvertime.exceedsPunch', { more: label(more), outside: label(ready.outsideScheduleMinutes) })
              : t('managerOvertime.exceedsNoPunch')}
          />
        ) : null}
        {ready?.makeupMinutesLost ? (
          <Alert className="mot-alert" type="warning" showIcon message={t('managerOvertime.makeupLost', { text: label(ready.makeupMinutesLost) })} />
        ) : null}

        <div className="mot-field">
          <label className="mot-label" htmlFor="manager-overtime-reason">{t('managerOvertime.reason')}</label>
          <Input.TextArea
            id="manager-overtime-reason"
            rows={2}
            maxLength={OVERTIME_REASON_MAX}
            value={reason}
            disabled={saving}
            placeholder={t('managerOvertime.reasonPlaceholder')}
            onChange={(event) => setReason(event.target.value)}
          />
        </div>

        <div className="mot-paid">
          <span>{t('managerOvertime.paid')}</span>
          {ready
            ? <span>{formatHours(ready.paidMinutesBefore / 60, '0')} h → <b>{formatHours(ready.paidMinutesAfter / 60, '0')} h</b></span>
            : preview?.status === 'loading' ? <Spin size="small" /> : <span>{formatHours(current.paidMinutes / 60, '0')} h</span>}
        </div>
        {preview?.status === 'error' ? (
          <Alert
            className="mot-alert"
            type="error"
            showIcon
            message={preview.text}
            action={<Button size="small" onClick={() => setPreviewVersion((value) => value + 1)}>{t('managerOvertime.retry')}</Button>}
          />
        ) : null}
        {ready ? (
          <Alert
            type={ready.requiresApproval ? 'warning' : 'info'}
            showIcon
            message={t(ready.requiresApproval
              ? 'managerOvertime.needsApproval'
              : editingGuid ? 'managerOvertime.effectNowEdit' : 'managerOvertime.effectNow')}
          />
        ) : null}
      </>
    )
  }

  return (
    <Drawer
      open={target !== null}
      width={480}
      title={t(editingGuid ? 'managerOvertime.editTitle' : 'managerOvertime.createTitle')}
      maskClosable={!saving}
      destroyOnHidden
      onClose={onClose}
      footer={(
        <div className="mot-footer">
          {picking && shift
            ? <Button disabled={saving} onClick={() => setShift(null)}>{t('managerOvertime.back')}</Button>
            : <Button disabled={saving} onClick={onClose}>{t('managerOvertime.cancel')}</Button>}
          {shift ? (
            <Button type="primary" loading={saving} disabled={!ready || !reason.trim()} onClick={() => void save()}>
              {editingGuid
                ? t('managerOvertime.save')
                : minutesValid ? t('managerOvertime.create', { text: label(minutes) }) : t('managerOvertime.createEmpty')}
            </Button>
          ) : (
            <Button type="primary" disabled={!picked} onClick={() => { if (picked) openForm(picked) }}>{t('managerOvertime.next')}</Button>
          )}
        </div>
      )}
    >
      {shift ? renderForm(shift) : target?.mode === 'pick' ? renderPicker() : null}
    </Drawer>
  )
}
