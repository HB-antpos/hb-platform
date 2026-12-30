import { Alert, Button, Col, Collapse, Form, InputNumber, Row, Tag, Typography, message } from 'antd'
import { useTranslation } from 'react-i18next'
import {
  DEVICE_AGENT_BATTERY_THRESHOLD_KEYS,
  DEVICE_AGENT_MAX_BATTERY_SAMPLE_INTERVAL_MINUTES,
  createDefaultDeviceAgentBatteryThresholds,
} from '../../../services/deviceAgentService'
import type { DeviceAgentBatteryThresholds, DeviceAgentPolicyDocument } from '../../../types/deviceAgent'
import {
  DEVICE_AGENT_BATTERY_THRESHOLD_GROUPS,
  DEVICE_AGENT_BATTERY_THRESHOLD_RANGES,
  DEVICE_AGENT_BATTERY_THRESHOLD_UNITS,
  isDeviceAgentBatteryThresholdsDefault,
} from './batteryPolicyLogic'
import { PolicyMasterSwitch, PolicySection } from './policyFormParts'

const THRESHOLDS_KEY = 'thresholds'

interface BatteryPolicyCardProps {
  /** 「判定阈值」折叠区是否展开：由策略页控制，保存前校验出错的字段在里面时要自动展开。 */
  thresholdsOpen: boolean
  onThresholdsOpenChange: (open: boolean) => void
}

/**
 * 策略页「电池」分类的内容：采样间隔（下发给管家）、电池提醒总开关、判定阈值（只给主后台判定用）三节。
 * 标题在策略页右侧的分类卡片上，这里不再套卡片。
 * 必须放在策略页的 Form 里面：字段路径与策略正文同形，读写、校验、「是否改过」都走策略页那一套。
 */
export default function BatteryPolicyCard({ thresholdsOpen, onThresholdsOpenChange }: BatteryPolicyCardProps) {
  const { t } = useTranslation()
  const form = Form.useFormInstance<DeviceAgentPolicyDocument>()
  // preserve：折叠着时字段也挂在表单上（forceRender），这里照样看得到当前值。
  const thresholds = Form.useWatch(['battery', 'thresholds'], { form, preserve: true }) as
    | Partial<DeviceAgentBatteryThresholds>
    | undefined
  const atDefaults = isDeviceAgentBatteryThresholdsDefault(thresholds)
  const defaults = createDefaultDeviceAgentBatteryThresholds()

  // 只改表单里的 15 项并清掉它们的校验提示；不自动保存，「放弃修改」仍能退回。
  const restoreDefaults = () => {
    const values = createDefaultDeviceAgentBatteryThresholds()
    form.setFields(DEVICE_AGENT_BATTERY_THRESHOLD_KEYS.map((key) => ({
      name: ['battery', 'thresholds', key],
      value: values[key],
      errors: [],
    })))
    message.info(t('deviceAgent.policy.battery.thresholds.restoredDefaults'))
  }

  return (
    <>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
        {t('deviceAgent.policy.battery.agentNote')}
      </Typography.Paragraph>
      {/* 采样间隔：插着电按这个间隔采；没插电至少 15 分钟一次；0 只在每次同步时采一条。管家按这一项排采样闹钟。 */}
      <PolicySection title={t('deviceAgent.policy.sections.sample')}>
        <Form.Item
          name={['battery', 'sampleIntervalMinutes']}
          label={t('deviceAgent.policy.battery.sampleIntervalMinutes')}
          extra={t('deviceAgent.policy.battery.sampleIntervalMinutesHint')}
        >
          <InputNumber min={0} max={DEVICE_AGENT_MAX_BATTERY_SAMPLE_INTERVAL_MINUTES} precision={0} style={{ width: 160 }} />
        </Form.Item>
      </PolicySection>

      {/* 电池提醒：主后台据此决定发不发站内通知与推送；默认开（用户 12-06 定）。 */}
      <PolicySection title={t('deviceAgent.policy.sections.notify')}>
        <PolicyMasterSwitch
          name={['battery', 'notify', 'enabled']}
          label={t('deviceAgent.policy.battery.notify.enabled')}
          hint={t('deviceAgent.policy.battery.notify.enabledHint')}
        />
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message={t('deviceAgent.policy.battery.notify.noticeTitle')}
          description={(
            <ul style={{ margin: 0, paddingInlineStart: 18 }}>
              <li>{t('deviceAgent.policy.battery.notify.noticeRecipients')}</li>
              <li>{t('deviceAgent.policy.battery.notify.noticePush')}</li>
              <li>{t('deviceAgent.policy.battery.notify.noticeDaily')}</li>
              <li>{t('deviceAgent.policy.battery.notify.noticeLowBattery')}</li>
            </ul>
          )}
        />
      </PolicySection>

      <PolicySection title={t('deviceAgent.policy.battery.thresholds.title')}>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
          {t('deviceAgent.policy.battery.thresholds.intro')}
        </Typography.Paragraph>
        {/* forceRender：折叠着也要把 15 个字段挂到表单上，校验、「是否改过」和整段提交才算得到。 */}
        <Collapse
          ghost
          size="small"
          activeKey={thresholdsOpen ? [THRESHOLDS_KEY] : []}
          onChange={(key) => onThresholdsOpenChange((Array.isArray(key) ? key : [key]).includes(THRESHOLDS_KEY))}
          items={[
            {
              key: THRESHOLDS_KEY,
              forceRender: true,
              label: (
                <span>
                  {t('deviceAgent.policy.battery.thresholds.collapseLabel', {
                    count: DEVICE_AGENT_BATTERY_THRESHOLD_KEYS.length,
                    groups: DEVICE_AGENT_BATTERY_THRESHOLD_GROUPS.length,
                  })}
                  {atDefaults ? null : (
                    <Tag color="blue" style={{ marginInlineStart: 8, marginInlineEnd: 0 }}>
                      {t('deviceAgent.policy.battery.thresholds.customized')}
                    </Tag>
                  )}
                </span>
              ),
              children: (
                <>
                  {DEVICE_AGENT_BATTERY_THRESHOLD_GROUPS.map((group) => (
                    <div key={group.key} style={{ marginBottom: 8 }}>
                      {/* 组标题用告警类型的名字，与列表、详情里的告警标签同一个叫法。 */}
                      <Typography.Text strong>{t(`deviceAgent.battery.alertType.${group.alertType}`)}</Typography.Text>
                      <Typography.Paragraph type="secondary" style={{ margin: '2px 0 8px', fontSize: 12 }}>
                        {t(`deviceAgent.policy.battery.thresholds.groups.${group.key}`)}
                      </Typography.Paragraph>
                      <Row gutter={16}>
                        {group.fields.map((key) => {
                          const range = DEVICE_AGENT_BATTERY_THRESHOLD_RANGES[key]
                          return (
                            <Col key={key} xs={24} sm={12} md={8}>
                              <Form.Item
                                name={['battery', 'thresholds', key]}
                                label={t(`deviceAgent.policy.battery.thresholds.fields.${key}`)}
                                extra={t('deviceAgent.policy.battery.thresholds.rangeHint', {
                                  min: range.min,
                                  max: range.max,
                                  recommended: defaults[key],
                                })}
                                style={{ marginBottom: 12 }}
                              >
                                {/* 只限绝对范围；「告警值不低于关注值」这类跨项约束在保存前校验里提示。 */}
                                <InputNumber
                                  min={range.min}
                                  max={range.max}
                                  precision={0}
                                  style={{ width: '100%' }}
                                  addonAfter={t(`deviceAgent.policy.battery.thresholds.units.${DEVICE_AGENT_BATTERY_THRESHOLD_UNITS[key]}`)}
                                />
                              </Form.Item>
                            </Col>
                          )
                        })}
                      </Row>
                    </div>
                  ))}
                  <Typography.Paragraph type="secondary" style={{ marginBottom: 12, fontSize: 12 }}>
                    {t('deviceAgent.policy.battery.thresholds.fixedNote')}
                  </Typography.Paragraph>
                  <Button disabled={atDefaults || undefined} onClick={restoreDefaults}>
                    {t('deviceAgent.policy.battery.thresholds.restoreDefaults')}
                  </Button>
                </>
              ),
            },
          ]}
        />
      </PolicySection>
    </>
  )
}
