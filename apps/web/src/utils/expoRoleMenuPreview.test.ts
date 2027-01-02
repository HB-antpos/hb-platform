import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { CurrentUser } from '../types/auth'
import { P } from '../types/permissions'
import { buildAccess } from './access'
import {
  addExpoMenuPermission,
  buildExpoRoleMenuPreview,
  buildExpoUserMenuPreview,
  removeExpoMenuDirectPermissions,
} from './expoRoleMenuPreview'

function assertEqual<T>(actual: T, expected: T, message: string) {
  if (actual !== expected) {
    throw new Error(`${message}. Expected: ${String(expected)}, received: ${String(actual)}`)
  }
}

function assertArrayEqual<T>(actual: T[], expected: T[], message: string) {
  assertEqual(JSON.stringify(actual), JSON.stringify(expected), message)
}

function buildPreview(permissionCodes: string[]) {
  const user: CurrentUser = {
    userGUID: 'expo-menu-test-user',
    username: 'expo-menu-test',
    email: '',
    permissions: permissionCodes,
    roleNames: [],
    storeNames: [],
  }

  return buildExpoRoleMenuPreview(buildAccess(user))
}

function readWorkspaceSource(relativePath: string) {
  return readFileSync(resolve(process.cwd(), '../..', relativePath), 'utf8')
}

assertEqual(
  buildPreview([P.Attendance.AvailabilitySubmitSelf]).visibleRoutes.some(
    (route) => route.routeName === 'attendance-personal',
  ),
  false,
  '个人考勤入口应与后端 FullAppMenu 一致，只由 Schedule.ViewSelf 授权',
)

assertEqual(
  buildPreview([P.Container.View]).visibleRoutes.some((route) => route.routeName === 'containers'),
  true,
  'Container.View 应显示独立的货柜管理入口',
)
assertEqual(
  buildPreview([P.Container.View]).visibleRoutes.some((route) => route.routeName === 'warehouse'),
  false,
  '货柜管理拆出后，Container.View 不应再连带显示商品和货位管理',
)

assertEqual(
  buildPreview([P.OrderFront.View]).visibleRoutes.some((route) => route.routeName === 'supplier-assistant'),
  true,
  '订货助手入口应与后端 FullAppMenu 一致，由 OrderFront.View 授权',
)
assertEqual(
  buildPreview([P.Orders.Create]).visibleRoutes.some((route) => route.routeName === 'supplier-assistant'),
  false,
  '只有下单权限（没有订货前台权限）不显示订货助手：订货助手接口对非管理员要求 OrderFront.View',
)

const completePreview = buildPreview([
  P.Orders.Create,
  P.Orders.View,
  P.OrderFront.View,
  P.SalesOrders.View,
  P.Warehouse.ManageProducts,
  P.DomesticPurchase.ManageProducts,
  P.LocalPurchase.MobileView,
  P.Inventory.View,
  P.Inventory.Reorder,
  P.Advertisements.View,
  P.Promotions.View,
  P.StoreProducts.View,
  P.StoreProducts.Edit,
  P.StoreProducts.PriceUpdates,
  'Permissions.PosTerminal.SpecialProducts.Manage',
  P.SeasonalProductInsights.View,
  P.InstallmentOrders.View,
  P.StoreVouchers.View,
  'Cash.Overview.View',
  P.PosSettings.View,
  P.PosMessages.View,
  P.Chat.Use,
  P.Attendance.ScheduleViewSelf,
  P.Attendance.ScheduleViewStore,
  'SeasonalCards.Remaining.ViewManagedStore',
  P.Users.View,
  P.PosTerminal.AuditView,
  P.DailyCloseRecords.View,
  P.Roles.View,
  P.EmployeeProfiles.View,
  'EmployeeProfiles.ReviewSensitiveManagedStore',
  P.FaceMatch.Unwelcome.Manage,
  P.FaceMatch.Manage,
  P.DeviceRegistration.View,
  P.Reports.ProductMovementView,
])

assertArrayEqual(
  completePreview.allRoutes.map((route) => route.routeName),
  [
    'home',
    'orders',
    'sales-orders',
    'cart',
    'supplier-assistant',
    'warehouse',
    'containers',
    'container-new-products',
    'warehouse-picking',
    'warehouse-packing',
    'packing',
    'domestic-purchase',
    'local-supplier-invoices',
    'store-inventory',
    'store-reorder',
    'advertisements',
    'promotions',
    'product-query',
    'price-updates',
    'pricing-strategies',
    'special-product-categories',
    'product-insights',
    'warehouse-product-insights',
    'seasonal-product-insights',
    'installment-orders',
    'store-vouchers',
    'store-cash',
    'pos-settings',
    'pos-messages',
    'mail',
    'attendance-personal',
    'chat',
    'attendance-management',
    'attendance-hours',
    'payslips',
    'seasonal-cards',
    'users',
    'legacy-employee-logs',
    'daily-closes',
    'user-admin',
    'cash-register-users',
    'roles',
    'permissions',
    'employee-profile',
    'employee-profile-review',
    'face-hub',
    'face-unwelcome',
    'face-match-settings',
    'face-capture-results',
    'notifications',
    'device-management',
    'device-agent',
    'reports',
    'traffic-stats',
    'app-install',
    'app-downloads',
    'wpf-versions',
    'settings',
  ],
  'HbwebExpo 预览路由应与后端 FullAppMenu 及移动端默认路由保持完整一致',
)

const previewRouteNames = completePreview.allRoutes.map((route) => route.routeName)
const navigationServiceSource = readWorkspaceSource(
  'services/backend/BlazorApp.Api/Services/NavigationService.cs',
)
const fullAppMenuSource = navigationServiceSource.slice(
  navigationServiceSource.indexOf('private static readonly List<AppNavigationDefinition> FullAppMenu'),
  navigationServiceSource.indexOf('private static readonly HashSet<string> DeviceBaseRouteNames'),
)
const backendRouteNames = Array.from(
  fullAppMenuSource.matchAll(/RouteName\s*=\s*"([^"]+)"/g),
  (match) => match[1],
)
assertArrayEqual(
  backendRouteNames,
  previewRouteNames,
  'Web 预览路由顺序应直接匹配 NavigationService.FullAppMenu',
)

const mobileDefaultRouteSource = readWorkspaceSource('apps/mobile/src/modules/navigation/default-route.ts')
const mobileTabPathsSource = mobileDefaultRouteSource.slice(
  mobileDefaultRouteSource.indexOf('export const TAB_PATHS'),
  mobileDefaultRouteSource.indexOf('export const SUPPORTED_TAB_ROUTE_NAMES'),
)
const mobileRouteNames = Array.from(
  mobileTabPathsSource.matchAll(/^\s*(?:"([^"]+)"|'([^']+)'|([a-z][\w-]*)):\s*["']/gm),
  (match) => match[1] ?? match[2] ?? match[3],
).filter((routeName) => routeName !== 'workbench')
assertArrayEqual(
  [...mobileRouteNames].sort(),
  [...previewRouteNames].sort(),
  'Web 预览业务路由集合应匹配移动端 TAB_PATHS，固定工作台不进入权限菜单',
)

assertArrayEqual(
  completePreview.storeChildren.map((route) => route.routeName),
  [
    'home',
    'orders',
    'cart',
    'supplier-assistant',
    'local-supplier-invoices',
    'store-inventory',
    'store-reorder',
    'product-query',
    'price-updates',
    'product-insights',
    'seasonal-product-insights',
    'installment-orders',
    'store-vouchers',
    'store-cash',
    'seasonal-cards',
  ],
  'Web 权限预览的门店业务分组应包含商品进销和节日贺卡',
)

// 手机端工资单：任何登录账号可见（没有查看权限的员工只看绑定到自己的工资单），是固定入口；查看 / 下载 / 邮件权限都不影响入口显示。
const payslipsRoute = buildPreview([]).allRoutes.find((route) => route.routeName === 'payslips')
assertEqual(payslipsRoute?.visible, true, '没有任何权限也应显示工资单入口')
assertEqual(payslipsRoute?.fixed, true, '工资单入口应标记为固定入口')
for (const code of [P.Myob.PayslipViewManagedStore, P.Myob.PayslipViewAllStores, P.Myob.PayslipDownload, P.Myob.PayslipEmail]) {
  assertEqual(
    buildPreview([code]).allRoutes.find((route) => route.routeName === 'payslips')?.visible,
    true,
    `拥有 ${code} 时也应显示工资单入口`,
  )
}

// 现金入口只认独立的 Cash.Overview.View：没有该权限码不可见，有则可见且紧跟门店代金券。
assertEqual(
  buildPreview([P.StoreVouchers.View]).allRoutes.find((route) => route.routeName === 'store-cash')?.visible,
  false,
  '只有门店代金券权限时不应显示现金入口',
)
assertEqual(
  buildPreview(['Cash.Overview.View']).allRoutes.find((route) => route.routeName === 'store-cash')?.visible,
  true,
  '拥有 Cash.Overview.View 时应显示现金入口',
)

// 季节商品查询使用独立权限：只有「查看分店商品」不应看到入口。
assertEqual(
  buildPreview([P.StoreProducts.View]).allRoutes.find((route) => route.routeName === 'seasonal-product-insights')?.visible,
  false,
  '只有查看分店商品权限时不应显示季节商品查询',
)

// 价格更新使用专用权限：只有「编辑分店商品」不应看到入口。
const editOnlyPreview = buildPreview([P.StoreProducts.View, P.StoreProducts.Edit])
assertEqual(
  editOnlyPreview.allRoutes.find((route) => route.routeName === 'price-updates')?.visible,
  false,
  '仅有 StoreProducts.Edit 时不应显示价格更新入口',
)
assertEqual(
  buildPreview([P.StoreProducts.PriceUpdates]).allRoutes.find((route) => route.routeName === 'price-updates')?.visible,
  true,
  '拥有 StoreProducts.PriceUpdates 时应显示价格更新入口',
)

// 不受欢迎人员名单：三个名单权限任一可见；员工登记 / 门店档案 / 摄像机管理 / 客流统计权限都不能打开它（名单页展示生物识别照片）。
for (const code of [P.FaceMatch.Unwelcome.Manage, P.FaceMatch.Unwelcome.Approve, P.FaceMatch.Unwelcome.Review]) {
  assertEqual(
    buildPreview([code]).allRoutes.find((route) => route.routeName === 'face-unwelcome')?.visible,
    true,
    `拥有 ${code} 时应显示不受欢迎人员名单入口`,
  )
  assertEqual(
    buildPreview([code]).allRoutes.find((route) => route.routeName === 'face-match-settings')?.visible,
    false,
    `仅有 ${code} 时不应显示人脸比对设置入口`,
  )
}
for (const code of [
  P.FaceMatch.Manage,
  P.FaceMatch.Settings.Manage,
  P.FaceMatch.Unwelcome.Hits.View,
  P.FaceMatch.Unwelcome.Notify,
  P.StoreTraffic.View,
  P.FaceCapture.CamerasManage,
  P.FaceCapture.ImagesView,
]) {
  assertEqual(
    buildPreview([code]).allRoutes.find((route) => route.routeName === 'face-unwelcome')?.visible,
    false,
    `仅有 ${code} 时不应显示不受欢迎人员名单入口`,
  )
}
// 人脸比对设置（旧入口）：员工登记、门店档案或摄像机管理任一可见，名单与客流统计权限不能打开它。
for (const code of [P.FaceMatch.Manage, P.FaceMatch.Settings.Manage, P.FaceCapture.CamerasManage]) {
  assertEqual(
    buildPreview([code]).allRoutes.find((route) => route.routeName === 'face-match-settings')?.visible,
    true,
    `拥有 ${code} 时应显示人脸比对设置入口`,
  )
}
for (const code of [P.StoreTraffic.View, P.FaceMatch.Unwelcome.Hits.View, P.FaceMatch.Unwelcome.Notify]) {
  assertEqual(
    buildPreview([code]).allRoutes.find((route) => route.routeName === 'face-match-settings')?.visible,
    false,
    `仅有 ${code} 时不应显示人脸比对设置入口`,
  )
}

// 人脸比对合并入口 face-hub：与后端 FullAppMenu 一致的八个权限码任一即可见；
// FaceMatch.Manage（员工登记只在 Web 上有页签）、客流统计权限与无权限都不可见；旧三项保持兼容口径。
const faceHubCodes = [
  P.FaceCapture.ImagesView,
  P.FaceMatch.Unwelcome.Hits.View,
  P.FaceMatch.Unwelcome.Notify,
  P.FaceMatch.Unwelcome.Manage,
  P.FaceMatch.Unwelcome.Approve,
  P.FaceMatch.Unwelcome.Review,
  P.FaceMatch.Settings.Manage,
  P.FaceCapture.CamerasManage,
]
for (const code of faceHubCodes) {
  assertEqual(
    buildPreview([code]).allRoutes.find((route) => route.routeName === 'face-hub')?.visible,
    true,
    `拥有 ${code} 时应显示人脸比对合并入口`,
  )
}
// 分店客流（traffic-stats）：只认 StoreTraffic.View，已下线的 FaceMatch.Traffic.View 与人脸权限都不能打开它。
assertEqual(
  buildPreview([P.StoreTraffic.View]).allRoutes.find((route) => route.routeName === 'traffic-stats')?.visible,
  true,
  '拥有 StoreTraffic.View 时应显示分店客流入口',
)
assertArrayEqual(
  [...(completePreview.allRoutes.find((route) => route.routeName === 'traffic-stats')?.permissionCodes ?? [])],
  [P.StoreTraffic.View],
  '分店客流入口只声明 StoreTraffic.View',
)
for (const code of ['FaceMatch.Traffic.View', P.FaceMatch.Manage, P.FaceCapture.ImagesView]) {
  assertEqual(
    buildPreview([code]).allRoutes.find((route) => route.routeName === 'traffic-stats')?.visible,
    false,
    `仅有 ${code} 时不应显示分店客流入口`,
  )
}
// 员工管理（users）认 Users.ViewStoreStaff，用户管理（user-admin）认 Users.View：
// 店长只有前者只看到员工管理；持有 Users.View 的管理员两个都看到（单向别名）。
const routeVisible = (codes: string[], routeName: string) =>
  buildPreview(codes).allRoutes.find((route) => route.routeName === routeName)?.visible
assertEqual(routeVisible([P.Users.ViewStoreStaff], 'users'), true, '仅有 ViewStoreStaff 应显示员工管理')
assertEqual(routeVisible([P.Users.ViewStoreStaff], 'user-admin'), false, '仅有 ViewStoreStaff 不应显示用户管理')
assertEqual(routeVisible([P.Users.View], 'users'), true, 'Users.View 通过别名包含 ViewStoreStaff，应显示员工管理')
assertEqual(routeVisible([P.Users.View], 'user-admin'), true, 'Users.View 应显示用户管理')
// 订货推荐（store-reorder）认 Inventory.Reorder；能改库存设置的（Inventory.Manage）自动具备，和后端一致（单向别名）。
assertEqual(routeVisible([P.Inventory.Reorder], 'store-reorder'), true, '有 Inventory.Reorder 应显示订货推荐')
assertEqual(routeVisible([P.Inventory.Manage], 'store-reorder'), true, 'Inventory.Manage 隐含 Inventory.Reorder，应显示订货推荐')
assertEqual(routeVisible([P.Inventory.View], 'store-reorder'), false, '只有 Inventory.View 不应显示订货推荐')
assertEqual(routeVisible([P.Inventory.Reorder], 'store-inventory'), false, '只有 Inventory.Reorder 不应显示库存管理')

for (const codes of [[], [P.StoreTraffic.View], ['FaceMatch.Traffic.View'], [P.FaceMatch.Manage], [P.Users.View]]) {
  assertEqual(
    buildPreview(codes).allRoutes.find((route) => route.routeName === 'face-hub')?.visible,
    false,
    `仅有 ${codes.join(',') || '无权限'} 时不应显示人脸比对合并入口`,
  )
}
assertArrayEqual(
  [...(completePreview.allRoutes.find((route) => route.routeName === 'face-hub')?.permissionCodes ?? [])].sort(),
  [...faceHubCodes].sort(),
  '人脸比对合并入口应声明与后端 FullAppMenu 完全一致的八个权限码',
)
assertEqual(
  buildPreview([P.FaceCapture.ImagesView]).allRoutes.find((route) => route.routeName === 'face-capture-results')?.visible,
  true,
  '旧的抓拍与比对入口仍只认看图权限',
)
assertEqual(
  buildPreview([P.FaceCapture.ImagesView]).allRoutes.find((route) => route.routeName === 'face-unwelcome')?.visible,
  false,
  '看图权限不能顺带打开旧的名单入口',
)

const warehouseRoute = completePreview.allRoutes.find((route) => route.routeName === 'warehouse')
assertArrayEqual(
  warehouseRoute?.permissionCodes ?? [],
  [P.Warehouse.ManageProducts],
  '商品和货位管理入口应只声明 Warehouse.ManageProducts',
)
const containersRoute = completePreview.allRoutes.find((route) => route.routeName === 'containers')
assertArrayEqual(containersRoute?.permissionCodes ?? [], [P.Container.View], '货柜管理入口应只声明 Container.View')
assertEqual(containersRoute?.path, '/(shell)/containers', '货柜管理入口应指向移动端 containers 路由')

// 订单拣货入口与后端 FullAppMenu 的 AnyPermissions 同口径：拣货专用权限或两个仓库管理权限任一即可见。
const warehousePickingRoute = completePreview.allRoutes.find((route) => route.routeName === 'warehouse-picking')
assertArrayEqual(
  warehousePickingRoute?.permissionCodes ?? [],
  [P.Warehouse.Picking, P.Warehouse.Manage, P.Warehouse.ManageOrders],
  '订单拣货入口应声明 Warehouse.Picking / Warehouse.Manage / Warehouse.ManageOrders 任选权限',
)
assertEqual(warehousePickingRoute?.path, '/(shell)/warehouse-picking', '订单拣货入口应指向移动端 warehouse-picking 路由')
for (const permissionCode of [P.Warehouse.Picking, P.Warehouse.Manage, P.Warehouse.ManageOrders]) {
  assertEqual(
    buildPreview([permissionCode]).allRoutes.find((route) => route.routeName === 'warehouse-picking')?.visible,
    true,
    `仅有 ${permissionCode} 时应显示订单拣货入口`,
  )
}
assertEqual(
  buildPreview([P.Orders.View]).allRoutes.find((route) => route.routeName === 'warehouse-picking')?.visible,
  false,
  '只有订单查看权限时不应显示订单拣货入口',
)

// 打包拆成两个入口，与后端 FullAppMenu 同口径：
// 仓库打包 = 仓库打包权限或两个仓库管理权限任一；分店打包只认 StorePacking.Use；两个入口互不放行。
const warehousePackingRoute = completePreview.allRoutes.find((route) => route.routeName === 'warehouse-packing')
assertArrayEqual(
  warehousePackingRoute?.permissionCodes ?? [],
  [P.Warehouse.Packing, P.Warehouse.Manage, P.Warehouse.ManageOrders],
  '仓库打包入口应声明 Warehouse.Packing / Warehouse.Manage / Warehouse.ManageOrders 任选权限',
)
assertEqual(warehousePackingRoute?.path, '/(shell)/warehouse-packing', '仓库打包入口应指向移动端 warehouse-packing 路由')
const packingRoute = completePreview.allRoutes.find((route) => route.routeName === 'packing')
assertArrayEqual(packingRoute?.permissionCodes ?? [], [P.StorePacking.Use], '分店打包入口只认 StorePacking.Use')
assertEqual(packingRoute?.path, '/(shell)/packing', '分店打包入口应指向移动端 packing 路由')
for (const permissionCode of [P.Warehouse.Packing, P.Warehouse.Manage, P.Warehouse.ManageOrders]) {
  assertEqual(routeVisible([permissionCode], 'warehouse-packing'), true, `仅有 ${permissionCode} 时应显示仓库打包入口`)
  assertEqual(routeVisible([permissionCode], 'packing'), false, `仅有 ${permissionCode} 时不应显示分店打包入口`)
}
assertEqual(routeVisible([P.StorePacking.Use], 'packing'), true, '仅有分店打包权限时应显示分店打包入口')
assertEqual(routeVisible([P.StorePacking.Use], 'warehouse-packing'), false, '仅有分店打包权限时不应显示仓库打包入口')
assertEqual(routeVisible([P.Warehouse.Picking], 'packing'), false, '只有拣货权限时不应显示分店打包入口')
assertEqual(routeVisible([P.Warehouse.Picking], 'warehouse-packing'), false, '只有拣货权限时不应显示仓库打包入口')
assertEqual(
  buildPreview([P.StorePacking.Use]).allRoutes.find((route) => route.routeName === 'warehouse-picking')?.visible,
  false,
  '只有分店打包权限时不应连带显示订单拣货入口',
)

// 新品到店入口与后端 FullAppMenu 同口径：只认移动端新品到店专用权限，货柜查看权限不会连带显示。
const containerNewProductsRoute = completePreview.allRoutes.find((route) => route.routeName === 'container-new-products')
assertArrayEqual(
  containerNewProductsRoute?.permissionCodes ?? [],
  [P.Container.MobileNewProductsView],
  '新品到店入口应只声明 Container.MobileNewProductsView',
)
assertEqual(
  buildPreview([P.Container.MobileNewProductsView]).allRoutes.find((route) => route.routeName === 'container-new-products')?.visible,
  true,
  '仅有 Container.MobileNewProductsView 时应显示新品到店入口',
)
assertEqual(
  buildPreview([P.Container.View]).allRoutes.find((route) => route.routeName === 'container-new-products')?.visible,
  false,
  '只有货柜查看权限时不应显示新品到店入口',
)

const inheritedAndDirectPreview = buildExpoUserMenuPreview({
  inheritedPermissionCodes: [P.Orders.View],
  directPermissionCodes: [P.Orders.View, P.Orders.Create, 'Unassignable.Direct'],
  assignablePermissionCodes: [P.Orders.View, P.Orders.Create],
  inheritedSources: [
    {
      roleName: 'StoreManager',
      permissionCodes: [P.Orders.View],
    },
  ],
})
const inheritedAndDirectOrders = inheritedAndDirectPreview.allRoutes.find(
  (route) => route.routeName === 'orders',
)

assertEqual(inheritedAndDirectOrders?.visible, true, '角色继承或直接草稿均应实时显示菜单')
assertEqual(inheritedAndDirectOrders?.inherited, true, '菜单应标记角色继承来源')
assertEqual(inheritedAndDirectOrders?.direct, true, '菜单应标记用户直接授权来源')
assertArrayEqual(
  inheritedAndDirectOrders?.roleSources ?? [],
  ['StoreManager'],
  '菜单应汇总满足入口权限的角色来源',
)
assertEqual(
  inheritedAndDirectOrders?.canRemove,
  true,
  '同时具有继承和直接授权时，应允许仅移除直接部分',
)

const directAfterOrdersRemoval = removeExpoMenuDirectPermissions({
  directPermissionCodes: [P.Orders.View, P.Orders.Create, 'Unassignable.Direct'],
  route: inheritedAndDirectOrders!,
  assignablePermissionCodes: [P.Orders.View, P.Orders.Create],
})
assertArrayEqual(
  directAfterOrdersRemoval,
  [P.Orders.Create, 'Unassignable.Direct'],
  '移除菜单只能删除该菜单对应且当前可分配的用户直接权限',
)

const inheritedAfterRemoval = buildExpoUserMenuPreview({
  inheritedPermissionCodes: [P.Orders.View],
  directPermissionCodes: directAfterOrdersRemoval,
  assignablePermissionCodes: [P.Orders.View, P.Orders.Create],
  inheritedSources: [{ roleName: 'StoreManager', permissionCodes: [P.Orders.View] }],
})
const inheritedOrdersAfterRemoval = inheritedAfterRemoval.allRoutes.find(
  (route) => route.routeName === 'orders',
)
assertEqual(inheritedOrdersAfterRemoval?.visible, true, '移除直接部分后，角色继承菜单仍应可见')
assertEqual(inheritedOrdersAfterRemoval?.direct, false, '移除后菜单不应再标记直接授权')
assertEqual(inheritedOrdersAfterRemoval?.locked, true, '仅由角色继承的菜单应锁定')

const restrictedPreview = buildExpoUserMenuPreview({
  inheritedPermissionCodes: [],
  directPermissionCodes: [],
  assignablePermissionCodes: [P.Warehouse.ManageOrders],
})
// 用订单拣货（拣货 / 管理仓库 / 管理仓库订货任选）验证多权限任选入口的候选选择。
const restrictedWarehouse = restrictedPreview.allRoutes.find((route) => route.routeName === 'warehouse-picking')

assertArrayEqual(
  restrictedWarehouse?.addPermissionCodes ?? [],
  [P.Warehouse.ManageOrders],
  '多权限任选入口应按菜单定义顺序选择第一个当前操作者可分配的权限',
)
assertEqual(restrictedWarehouse?.canAdd, true, '具有候选权限的隐藏菜单应允许添加')
assertEqual(
  restrictedPreview.allRoutes.some((route) => route.routeName === 'home'),
  false,
  '受限操作者不应看到其权限目录之外的隐藏菜单定义',
)

assertArrayEqual(
  addExpoMenuPermission({
    directPermissionCodes: [],
    route: restrictedWarehouse!,
    assignablePermissionCodes: [P.Warehouse.ManageOrders],
  }),
  [P.Warehouse.ManageOrders],
  '添加菜单应只把第一个可分配候选权限加入直接权限草稿',
)

const unrestrictedWarehousePreview = buildExpoUserMenuPreview({
  inheritedPermissionCodes: [],
  directPermissionCodes: [],
  assignablePermissionCodes: [P.Warehouse.ManageOrders, P.Warehouse.Picking],
})
const unrestrictedWarehouse = unrestrictedWarehousePreview.allRoutes.find(
  (route) => route.routeName === 'warehouse-picking',
)
assertArrayEqual(
  unrestrictedWarehouse?.addPermissionCodes ?? [],
  [P.Warehouse.Picking],
  '候选白名单顺序不应覆盖菜单定义中的任选权限优先级',
)

assertArrayEqual(
  removeExpoMenuDirectPermissions({
    directPermissionCodes: [P.Warehouse.ManageProducts, 'Unassignable.Direct'],
    route: warehouseRoute!,
    assignablePermissionCodes: [],
  }),
  [P.Warehouse.ManageProducts, 'Unassignable.Direct'],
  '不可分配的既有直接权限不能通过移动端菜单被删除',
)

const settingsRoute = restrictedPreview.allRoutes.find((route) => route.routeName === 'settings')
assertEqual(settingsRoute?.visible, true, '无需权限的固定入口应始终可见')
assertEqual(settingsRoute?.fixed, true, '设置入口应标记为固定入口')
assertEqual(settingsRoute?.locked, true, '固定入口应始终锁定')
assertEqual(settingsRoute?.canAdd, false, '固定入口不应提供添加操作')
assertEqual(settingsRoute?.canRemove, false, '固定入口不应提供移除操作')

const implicitAdminPreview = buildExpoUserMenuPreview({
  inheritedPermissionCodes: [],
  directPermissionCodes: [],
  assignablePermissionCodes: [],
  implicitAllPermissions: true,
})
assertEqual(
  implicitAdminPreview.visibleRoutes.length,
  completePreview.allRoutes.filter((route) => !route.requireAdmin).length,
  '隐式全权限不等同于管理员身份，不能开放版本管理入口',
)
assertEqual(
  implicitAdminPreview.allRoutes.every(
    (route) => route.readOnly && route.locked && !route.canAdd && !route.canRemove,
  ),
  true,
  '隐式全权限菜单应统一只读且不可修改直接权限草稿',
)

const superAdminPreview = buildExpoUserMenuPreview({
  inheritedPermissionCodes: [],
  directPermissionCodes: [],
  assignablePermissionCodes: [],
  isSuperAdmin: true,
})
assertEqual(
  superAdminPreview.visibleRoutes.length,
  completePreview.allRoutes.length,
  '超级管理员标识应独立触发完整移动端菜单',
)
assertEqual(
  superAdminPreview.allRoutes.every(
    (route) => route.readOnly && route.locked && !route.canAdd && !route.canRemove,
  ),
  true,
  '超级管理员菜单应统一只读且不可修改直接权限草稿',
)

const sharedPermissionPreview = buildExpoUserMenuPreview({
  inheritedPermissionCodes: [],
  directPermissionCodes: [P.Orders.Create],
  assignablePermissionCodes: [P.Orders.Create],
})
assertArrayEqual(
  sharedPermissionPreview.visibleRoutes
    .filter((route) => route.routeName === 'home' || route.routeName === 'cart')
    .map((route) => route.routeName),
  ['home', 'cart'],
  '同一直接权限影响的多个菜单应同时刷新为可见',
)

const directAfterSharedRemoval = removeExpoMenuDirectPermissions({
  directPermissionCodes: [P.Orders.Create],
  route: sharedPermissionPreview.allRoutes.find((route) => route.routeName === 'home')!,
  assignablePermissionCodes: [P.Orders.Create],
})
const hiddenAfterSharedRemoval = buildExpoUserMenuPreview({
  inheritedPermissionCodes: [],
  directPermissionCodes: directAfterSharedRemoval,
  assignablePermissionCodes: [P.Orders.Create],
})
assertEqual(
  hiddenAfterSharedRemoval.allRoutes
    .filter((route) => route.routeName === 'home' || route.routeName === 'cart')
    .every((route) => !route.visible),
  true,
  '移除共享直接权限后，所有依赖菜单应同步刷新为隐藏',
)
