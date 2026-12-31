import assert from 'node:assert/strict'
import type { ProductSpecListItemDto } from '../../../../types/planogram'
import type { PlanogramProductPricingItemDto } from '../../../../types/planogramPricing'
import { newerRow } from '../planogramLogic'
import { gradeFromSelect, gradeSelectValue, patchProductRow, productActionAccess, runGradeChange, type GradeChangeServices } from './productActions'

// 设计器里对选中商品的就地操作（纯逻辑）：
// 1) 谁能操作——和三个原接口的角色门禁一字不差；
// 2) 改等级只调「商品等级管理」页用的那两个接口，改回未分级要现查记录 Id 再删；
// 3) 改完之后的商品资料会被设计器采纳（价签、右栏、商品库卡片跟着变）。

// ---------- 1) 谁能操作 ----------
const none = { canChangePrice: false, canChangeDiscount: false, canChangeGrade: false }
const all = { canChangePrice: true, canChangeDiscount: true, canChangeGrade: true }
assert.deepEqual(productActionAccess(['Admin']), all)
assert.deepEqual(productActionAccess(['WarehouseManager']), all)
assert.deepEqual(productActionAccess(['StoreManager', 'WarehouseManager']), all, '有其中一个角色就行')
assert.deepEqual(productActionAccess(['WarehouseStaff']), { canChangePrice: false, canChangeDiscount: true, canChangeGrade: false }, '仓库员工只能改建议折扣（原接口比改价多放行这个角色）')
assert.deepEqual(productActionAccess(['StoreManager']), none, '店长三样都不能改')
assert.deepEqual(productActionAccess([]), none)
assert.deepEqual(productActionAccess(null), none)
assert.deepEqual(productActionAccess(undefined), none)
// 后端按角色名一字不差地比较：中文名、大小写不同、前后带空格的都不算
for (const lookalike of ['admin', 'ADMIN', '管理员', 'Admin ', 'Warehouse Manager', 'warehousemanager', 'SuperAdmin']) {
  assert.deepEqual(productActionAccess([lookalike]), none, `「${lookalike}」不是后端认的角色名`)
}

// ---------- 2) 改等级 ----------
function pricingItem(productCode: string, gradeId: string | null): PlanogramProductPricingItemDto {
  return {
    productCode,
    productRetailPrice: 10,
    hasWarehouseProduct: true,
    warehouseRetailPrice: 10,
    targetRetailPrice: 10,
    suggestedDiscountRate: null,
    grade: gradeId ? 'B' : null,
    gradeId,
    stores: { storeCount: 0, autoPricingStoreCount: 0, specialStoreCount: 0, discountedStoreCount: 0, minRetailPrice: null, maxRetailPrice: null, priceGroups: [], otherPriceStoreCount: 0, discountGroups: [], otherDiscountStoreCount: 0 },
    pendingPriceUpdateStores: 0,
    pendingLabelOnlyStores: 0,
  }
}

/** 记下每一次调用的替身。 */
function fakeServices(items: PlanogramProductPricingItemDto[], failOn?: 'save' | 'delete' | 'lookup') {
  const calls: unknown[][] = []
  const services: GradeChangeServices = {
    createOrUpdateProductGrade: async (input) => {
      calls.push(['save', input])
      if (failOn === 'save') throw new Error('保存失败')
      return { id: 'grade-new' }
    },
    deleteProductGrade: async (id) => {
      calls.push(['delete', id])
      if (failOn === 'delete') throw new Error('删除失败')
      return true
    },
    getProductPricing: async (productCodes) => {
      calls.push(['lookup', productCodes])
      if (failOn === 'lookup') throw new Error('查询失败')
      return { items }
    },
  }
  return { calls, services }
}

// 改成某个等级：只调保存接口一次（没有记录就新建、有就更新，由接口自己判断）
{
  const { calls, services } = fakeServices([])
  assert.deepEqual(await runGradeChange(services, 'P1', 'A'), { grade: 'A', changed: true })
  assert.deepEqual(calls, [['save', { productCode: 'P1', grade: 'A' }]])
}
// 改回未分级：先现查这条等级记录的 Id，再按 Id 删除
{
  const { calls, services } = fakeServices([pricingItem('P0', 'grade-0'), pricingItem('P1', 'grade-1')])
  assert.deepEqual(await runGradeChange(services, 'P1', null), { grade: null, changed: true })
  assert.deepEqual(calls, [['lookup', ['P1']], ['delete', 'grade-1']], '删的是这个商品自己的那条记录')
}
// 改回未分级时发现它已经没有等级记录（别人刚清掉）：不删，也不报错
{
  const { calls, services } = fakeServices([pricingItem('P1', null)])
  assert.deepEqual(await runGradeChange(services, 'P1', null), { grade: null, changed: false })
  assert.deepEqual(calls, [['lookup', ['P1']]])
}
// 商品已经查不到了：同样不删
{
  const { calls, services } = fakeServices([])
  assert.deepEqual(await runGradeChange(services, 'P1', null), { grade: null, changed: false })
  assert.deepEqual(calls, [['lookup', ['P1']]])
}
// 失败原样抛出，由界面提示；查询失败时不会去删
await assert.rejects(runGradeChange(fakeServices([], 'save').services, 'P1', 'C'), /保存失败/)
await assert.rejects(runGradeChange(fakeServices([pricingItem('P1', 'grade-1')], 'delete').services, 'P1', null), /删除失败/)
{
  const { calls, services } = fakeServices([pricingItem('P1', 'grade-1')], 'lookup')
  await assert.rejects(runGradeChange(services, 'P1', null), /查询失败/)
  assert.deepEqual(calls, [['lookup', ['P1']]])
}

// 下拉的值和等级互相转换
assert.equal(gradeSelectValue('B'), 'B')
assert.equal(gradeSelectValue(null), 'none')
assert.equal(gradeSelectValue(undefined), 'none')
assert.equal(gradeFromSelect('D'), 'D')
assert.equal(gradeFromSelect('none'), null)

// ---------- 3) 改完之后设计器会采纳 ----------
const row: ProductSpecListItemDto = {
  productCode: 'P1',
  itemNumber: 'MA187705',
  productName: '挂钩',
  retailPrice: 9.99,
  grade: 'B',
  hasSpec: true,
  spec: null,
  updatedAt: '2026-12-28T01:00:00Z',
} as ProductSpecListItemDto
const repriced = patchProductRow(row, { retailPrice: 12.5 })
assert.equal(repriced.retailPrice, 12.5)
assert.equal(row.retailPrice, 9.99, '不改原对象')
assert.deepEqual({ ...repriced, retailPrice: 9.99 }, row, '其它字段原样保留（含 updatedAt：陈列参数没变）')
const regraded = patchProductRow(row, { grade: null })
assert.equal(regraded.grade, null, '补丁里的 null 是「未分级」，不是「不改」')
assert.equal(regraded.retailPrice, 9.99)
assert.equal(patchProductRow(row, { grade: 'A' }).grade, 'A')
assert.deepEqual(patchProductRow(row, {}), row, '空补丁什么都不改')
// 两个操作先后回来：各自的补丁打在最新的那一行上，互不覆盖
assert.deepEqual(
  [patchProductRow(repriced, { grade: 'D' }).retailPrice, patchProductRow(repriced, { grade: 'D' }).grade],
  [12.5, 'D'],
  '先改价、再改等级：价格还是新价',
)
// 设计器按 updatedAt 判断新旧；这里没动 updatedAt，新行照样被采纳，价签上的数字才会跟着变
assert.equal(newerRow(row, repriced).retailPrice, 12.5, '改价后的行会替换设计器里的旧行')
assert.equal(newerRow(row, regraded).grade, null, '改等级后的行会替换设计器里的旧行')

console.log('productActions.test: ok')
