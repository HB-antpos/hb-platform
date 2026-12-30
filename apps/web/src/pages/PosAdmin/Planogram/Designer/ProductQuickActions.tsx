import { DollarOutlined, QuestionCircleOutlined } from '@ant-design/icons'
import { Button, Select, Tooltip, message } from 'antd'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getProductPricing } from '../../../../services/planogramPricingService'
import { createOrUpdateProductGrade, deleteProductGrade } from '../../../../services/productGradeService'
import type { PlanogramGradeLetter, PlanogramProductGrade, ProductSpecListItemDto } from '../../../../types/planogram'
import { GRADE_FILTER_OPTIONS, gradeNameKey } from '../gradeDisplay'
import { formatMoney, planogramErrorText, resolvePlanogramError } from '../planogramLogic'
import { gradeFromSelect, gradeSelectValue, runGradeChange, type GradeChangeServices } from './productActions'
import { useProductActions, type ProductActionsHostValue } from './ProductActionsHost'
import './productActions.css'

interface ProductQuickActionsProps {
  /** 右栏选中的商品；没选中商品时为 undefined，卡片不显示。只认商品，不看它在方案里是怎么放的。 */
  info: ProductSpecListItemDto | undefined
}

// 改等级用的就是「商品等级管理」页的保存 / 删除接口；改回未分级前用陈列图的只读接口查这条记录的 Id
const GRADE_SERVICES: GradeChangeServices = {
  createOrUpdateProductGrade,
  deleteProductGrade,
  getProductPricing: (productCodes) => getProductPricing(productCodes),
}

/** 提示里的「撤销」留多久（秒），和「商品等级管理」页一样。 */
const UNDO_SECONDS = 6

/**
 * 右栏「选中项」下面的「零售价和等级」卡片：零售价旁边是「改价 / 打折」入口，等级就地下拉、选了就保存。
 * 单独一张卡片，不放进「选中项」里面：这两项是商品本身的资料（立即生效、对所有方案都一样），上面那张卡片里的才是方案内容。
 * 能改什么、弹窗开关、改完之后的回写都从 ProductActionsHost 取，右栏只要把选中的商品给进来。
 */
export default function ProductQuickActions({ info }: ProductQuickActionsProps) {
  const host = useProductActions()
  if (!host || !info) return null
  return <ProductActionsCard info={info} host={host} />
}

function ProductActionsCard({ info, host }: { info: ProductSpecListItemDto; host: ProductActionsHostValue }) {
  const { t, i18n } = useTranslation()
  const { access, editPrice, productChanged } = host
  /** 正在保存等级的商品和要改成的值：保存期间下拉先显示新值，并且不能再改。 */
  const [pending, setPending] = useState<{ productCode: string; value: PlanogramProductGrade } | null>(null)
  const savingThis = pending?.productCode === info.productCode
  // 没有相应角色时只显示数值，不放点了也没用的控件（陈列图各处都是这个做法）
  const canEditPricing = access.canChangePrice || access.canChangeDiscount
  const fullAccess = access.canChangePrice && access.canChangeDiscount && access.canChangeGrade
  const gradeName = (grade: PlanogramGradeLetter | null | undefined) => t(gradeNameKey(gradeSelectValue(grade)))

  const fail = (error: unknown) => {
    const resolved = resolvePlanogramError(error)
    message.error(resolved.kind === 'error' ? planogramErrorText(resolved, i18n.language, (key) => t(key)) : t('planogram.designer.productActions.gradeFailed'))
  }

  const undoGrade = async (productCode: string, label: string, previous: PlanogramGradeLetter | null) => {
    try {
      const result = await runGradeChange(GRADE_SERVICES, productCode, previous)
      productChanged(productCode, { grade: result.grade })
      message.success(t('planogram.designer.productActions.gradeUndone', { code: label, grade: gradeName(result.grade) }))
    } catch (error) {
      fail(error)
    }
  }

  const changeGrade = async (value: PlanogramProductGrade) => {
    const previous = info.grade ?? null
    const next = gradeFromSelect(value)
    if (next === previous || pending) return
    const productCode = info.productCode
    const label = info.itemNumber || productCode
    setPending({ productCode, value })
    try {
      const result = await runGradeChange(GRADE_SERVICES, productCode, next)
      productChanged(productCode, { grade: result.grade })
      if (!result.changed) {
        // 改回未分级时发现它已经没有等级记录了（别人刚清掉）：照实说，没有可撤销的
        message.info(t('planogram.designer.productActions.gradeAlreadyNone', { code: label }))
        return
      }
      const key = `planogram-grade-${productCode}`
      message.success({
        key,
        duration: UNDO_SECONDS,
        content: (
          <span>
            {t('planogram.designer.productActions.gradeChanged', { code: label, from: gradeName(previous), to: gradeName(result.grade) })}
            <Button
              type="link"
              size="small"
              className="planogram-inline-link planogram-designer-undo"
              onClick={() => {
                message.destroy(key)
                void undoGrade(productCode, label, previous)
              }}
            >
              {t('planogram.designer.productActions.undo')}
            </Button>
          </span>
        ),
      })
    } catch (error) {
      fail(error)
    } finally {
      setPending(null)
    }
  }

  // 问号里说两件事：这两项改了立即生效（不用保存方案）；自己改不了的，说明要什么角色
  const help = [
    canEditPricing || access.canChangeGrade ? t('planogram.designer.productActions.immediateNote') : '',
    fullAccess ? '' : t('planogram.designer.productActions.roleNote'),
  ].filter(Boolean).join(' ')

  return (
    <section className="planogram-designer-card-box planogram-designer-product-actions" aria-label={t('planogram.designer.productActions.groupLabel')}>
      <h3>
        {t('planogram.designer.productActions.groupLabel')}
        <Tooltip title={help}>
          <QuestionCircleOutlined className="planogram-muted-text" aria-label={help} tabIndex={0} />
        </Tooltip>
      </h3>
      <div className="planogram-designer-field">
        <span className="planogram-designer-field-label">{t('planogram.designer.productActions.retailPrice')}</span>
        <span className="planogram-designer-field-pair">
          <span className="planogram-mono">{formatMoney(info.retailPrice)}</span>
          {canEditPricing ? (
            <Button size="small" icon={<DollarOutlined />} onClick={() => editPrice(info.productCode)}>{t('planogram.designer.productActions.editPrice')}</Button>
          ) : null}
        </span>
      </div>
      <div className="planogram-designer-field">
        <span className="planogram-designer-field-label">{t('planogram.grade.label')}</span>
        {access.canChangeGrade ? (
          <Select<PlanogramProductGrade>
            size="small"
            className="planogram-designer-field-control is-wide"
            value={savingThis && pending ? pending.value : gradeSelectValue(info.grade)}
            loading={savingThis}
            disabled={pending !== null}
            aria-label={t('planogram.grade.label')}
            options={GRADE_FILTER_OPTIONS.map((grade) => ({ value: grade, label: t(gradeNameKey(grade)) }))}
            onChange={(value) => void changeGrade(value)}
          />
        ) : (
          <span className="planogram-designer-field-text">{gradeName(info.grade)}</span>
        )}
      </div>
    </section>
  )
}
