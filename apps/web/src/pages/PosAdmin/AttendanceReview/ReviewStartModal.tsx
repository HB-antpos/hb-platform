import { Alert, Button, DatePicker, Modal, Select, Spin, Typography, message } from 'antd'
import type { Dayjs } from 'dayjs'
import dayjs from 'dayjs'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  getAttendanceReviewStarts,
  saveAttendanceReviewStart,
} from '../../../services/scheduleAttendanceService'
import type { AttendanceReviewStartsDto } from '../../../types/scheduleAttendance'
import type { AttendanceStoreOption } from '../AttendancePayroll/useAttendanceStores'

interface ReviewStartModalProps {
  open: boolean
  storeOptions: AttendanceStoreOption[]
  /** 页面当前选中的分店：打开时默认勾上，没选分店就留空让管理员自己选。 */
  defaultStoreCode?: string
  onClose: () => void
  /** 保存成功后回调，页面据此重新加载待审列表和各店角标。 */
  onSaved: () => void
}

/**
 * 分店审核起算日：起算日之前的排班不再生成系统待审核，保存时把之前没处理的一并取消。
 * 能否修改以后端返回的 canEdit 为准（只有 Admin）。
 */
export default function ReviewStartModal({ open, storeOptions, defaultStoreCode, onClose, onSaved }: ReviewStartModalProps) {
  const { t } = useTranslation()
  const [data, setData] = useState<AttendanceReviewStartsDto | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [storeCodes, setStoreCodes] = useState<string[]>([])
  const [date, setDate] = useState<Dayjs | null>(null)

  useEffect(() => {
    if (!open) return undefined
    let cancelled = false
    // 每次打开都重置表单：默认当前分店 + 今天，免得带着上一次的选择误保存
    setStoreCodes(defaultStoreCode ? [defaultStoreCode] : [])
    setDate(dayjs())
    setLoading(true)
    void getAttendanceReviewStarts()
      .then((result) => {
        if (!cancelled) setData(result)
      })
      .catch((error) => {
        if (!cancelled) message.error(error instanceof Error ? error.message : t('attendanceReview.reviewStart.loadFailed'))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const canEdit = data?.canEdit === true
  const storeLabel = (storeCode: string, storeName?: string) => (
    storeOptions.find((option) => option.value === storeCode)?.label ?? [storeCode, storeName].filter(Boolean).join(' ')
  )

  const save = async () => {
    setSaving(true)
    try {
      const result = await saveAttendanceReviewStart({
        storeCodes,
        startDate: date ? date.format('YYYY-MM-DD') : null,
      })
      setData(result)
      message.success(date ? t('attendanceReview.reviewStart.saved', { count: result.cancelledCount }) : t('attendanceReview.reviewStart.cleared'))
      onSaved()
      onClose()
    } catch (error) {
      message.error(error instanceof Error ? error.message : t('attendanceReview.reviewStart.saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      title={t('attendanceReview.reviewStart.title')}
      okText={date ? t('attendanceReview.reviewStart.save') : t('attendanceReview.reviewStart.clear')}
      okButtonProps={{ disabled: !canEdit || !storeCodes.length, loading: saving, danger: !date }}
      onCancel={onClose}
      onOk={() => void save()}
    >
      <Spin spinning={loading}>
        <Typography.Paragraph type="secondary">{t('attendanceReview.reviewStart.intro')}</Typography.Paragraph>
        {data && !canEdit ? <Alert type="info" showIcon className="atr-start-field" message={t('attendanceReview.reviewStart.readOnly')} /> : null}

        <div className="atr-start-field">
          <div className="atr-start-label">
            <span>{t('attendanceReview.reviewStart.stores')}</span>
            <Button
              type="link"
              size="small"
              disabled={!canEdit}
              onClick={() => setStoreCodes(storeOptions.map((option) => option.value))}
            >
              {t('attendanceReview.reviewStart.selectAll')}
            </Button>
          </div>
          <Select
            mode="multiple"
            allowClear
            showSearch
            optionFilterProp="label"
            maxTagCount="responsive"
            style={{ width: '100%' }}
            disabled={!canEdit}
            placeholder={t('attendanceReview.reviewStart.storesPlaceholder')}
            options={storeOptions}
            value={storeCodes}
            onChange={setStoreCodes}
          />
        </div>

        <div className="atr-start-field">
          <div className="atr-start-label"><span>{t('attendanceReview.reviewStart.date')}</span></div>
          <DatePicker style={{ width: '100%' }} disabled={!canEdit} value={date} onChange={setDate} />
          <div className="atr-muted atr-small atr-start-hint">{t('attendanceReview.reviewStart.dateHint')}</div>
        </div>

        <div className="atr-start-label"><span>{t('attendanceReview.reviewStart.current')}</span></div>
        {data?.stores.length ? (
          <ul className="atr-start-list">
            {data.stores.map((store) => (
              <li key={store.storeCode}>
                <span>{storeLabel(store.storeCode, store.storeName)}</span>
                <span className="atr-start-date">{store.startDate}</span>
                <span className="atr-muted atr-small">{store.updatedBy ?? ''}</span>
              </li>
            ))}
          </ul>
        ) : (
          <div className="atr-muted atr-small">{t('attendanceReview.reviewStart.currentEmpty')}</div>
        )}
      </Spin>
    </Modal>
  )
}
