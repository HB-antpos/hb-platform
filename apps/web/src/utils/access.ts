import type { AccessControl, CurrentUser } from '../types/auth'
import { P } from '../types/permissions'
import { hasBackendNavigationAccess } from './webPortalAccess'

const PERMISSION_ALIAS_GROUPS = [
  {
    canonicalCode: P.LocalPurchase.View,
    aliasCodes: ['LocalInvocie.View'],
  },
  {
    canonicalCode: P.LocalPurchase.Edit,
    aliasCodes: ['LocalInvocie.Edit'],
  },
] as const

const permissionAliasMap = new Map<string, string[]>()

PERMISSION_ALIAS_GROUPS.forEach(({ canonicalCode, aliasCodes }) => {
  const codes = [canonicalCode, ...aliasCodes]
  const uniqueCodes = Array.from(new Set(codes.map((code) => code.toLowerCase())))

  codes.forEach((code) => {
    permissionAliasMap.set(code.toLowerCase(), uniqueCodes)
  })
})

function getEquivalentPermissionCodes(permission: string): string[] {
  const normalizedPermission = permission.toLowerCase()
  return permissionAliasMap.get(normalizedPermission) ?? [normalizedPermission]
}

function createEmptyAccess(): AccessControl {
  const alwaysFalse = () => false

  return {
    isAdmin: false,
    isManager: false,
    isUser: false,
    isWarehouseStaff: false,
    isWarehouseStaffOnly: false,
    isWarehouseManager: false,
    isStoreStaff: false,
    isStoreManager: false,
    isStoreLevelManager: false,
    hasAllStoreScope: false,
    hasWarehouseWideScope: false,
    onlyOrder: false,
    canReadOrder: false,
    canWriteOrder: false,
    canDeleteOrder: false,
    canReadProduct: false,
    canWriteProduct: false,
    canDeleteProduct: false,
    canReadUser: false,
    canReadUserConsole: false,
    canResetUserPassword: false,
    canWriteUser: false,
    canDeleteUser: false,
    canReadRole: false,
    canWriteRole: false,
    canDeleteRole: false,
    canReadStore: false,
    canWriteStore: false,
    canDeleteStore: false,
    canManageWarehouse: false,
    canManageStore: false,
    canViewReports: false,
    canViewSalesIntelligence: false,
    canViewSalesData: false,
    canViewSalesDetail: false,
    canViewCompactSalesBoard: false,
    canViewMonthlyDailySalesDownload: false,
    canViewHolidaySalesReport: false,
    canViewProductMovementReport: false,
    canViewBatchProductSalesAnalysis: false,
    canViewShopBatchProductSales: false,
    canViewWarehouseProductFlowAnalysis: false,
    canViewLocalProductSalesAnalysis: false,
    canViewPurchaseAmountDashboard: false,
    canViewLocalSupplierPurchaseSalesAnalysis: false,
    canViewPurchaseSalesAnalysis: false,
    canViewProductSalesAnalysis: false,
    // 新细粒度权限
    canManageWarehouseProducts: false,
    canManageWarehouseOrders: false,
    canManageStoreOrderImportPriceVariance: false,
    canReturnStoreOrderGoods: false,
    canManageSupplierPreorders: false,
    canOrderSupplierPreorders: false,
    canManageWarehouseCategories: false,
    canManageWarehouseLocations: false,
    canUseWarehousePacking: false,
    canUseStorePacking: false,
    canViewContainers: false,
    canCreateContainer: false,
    canEditContainer: false,
    canDeleteContainer: false,
    canViewFullContainerNumber: false,
    canManageStoreProducts: false,
    canEditStoreProducts: false,
    canCreateStoreProducts: false,
    canManageStoreOps: false,
    canViewStoreCash: false,
    canViewStoreInventory: false,
    canViewStoreReorder: false,
    canUseStoreAllocation: false,
    canViewPosSettings: false,
    canManagePosSettings: false,
    canManageLocalPurchase: false,
    canEditLocalPurchase: false,
    canPushLocalPurchaseToHq: false,
    canManagePricing: false,
    canEditPricing: false,
    canManagePromotions: false,
    canEditPromotions: false,
    canViewPlanogram: false,
    canEditPlanogram: false,
    canManagePlanogram: false,
    canManageAdvertisements: false,
    canEditAdvertisements: false,
    canViewAustralianSuppliers: false,
    canEditAustralianSuppliers: false,
    canManageDomesticSuppliers: false,
    canManageDomesticProducts: false,
    canManageDomesticPrefixCodes: false,
    canViewDomesticSupplierName: false,
    canViewAttendanceSchedule: false,
    canEditAttendanceSchedule: false,
    canViewAttendanceAvailability: false,
    canViewAttendancePunches: false,
    canReviewAttendance: false,
    canViewAttendanceLocationAnomalies: false,
    canViewAttendanceHoliday: false,
    canEditAttendanceHoliday: false,
    canEditAttendanceSettings: false,
    canReviewOwnAttendance: false,
    canViewAttendancePayroll: false,
    canViewAttendanceHours: false,
    canAdjustAttendancePunches: false,
    canEditAttendancePayroll: false,
    canUnlockAttendancePayroll: false,
    canViewEmployeeProfiles: false,
    canEditEmployeeProfiles: false,
    canViewSystemLogs: false,
    canViewPerformanceBaseline: false,
    canViewOperationAudits: false,
    canViewLegacyEmployeeLogs: false,
    canViewEmployeeOperationLogs: false,
    canReviewLegacyEmployeeLogs: false,
    canViewDailyCloseRecords: false,
    canViewSeasonalCardStats: false,
    canManageFaceCameras: false,
    canManageMyobConnections: false,
    canBindMyobEmployees: false,
    canCreateMyobOurSide: false,
    canPushMyobTimesheet: false,
    canAccessMyob: false,
    canViewMyobPayslips: false,
    canViewAllMyobPayslips: false,
    canAccessFaceMatch: false,
    canViewStoreTraffic: false,
    canManageSystemSettings: false,
    canManageScheduledTasks: false,
    canViewAppDownloads: false,
    canManageAppDownloads: false,
    canManageStoreMailboxes: false,
    canViewDeviceRegistration: false,
    canManageDeviceRegistration: false,
    canManageMobileDeviceActivationCodes: false,
    canViewPosProducts: false,
    canManagePosProducts: false,
    canAccessAdminShell: false,
    canAccessDashboard: false,
    canAccessOrderFront: false,
    hasPermission: alwaysFalse,
    hasRole: alwaysFalse,
    onlyRole: alwaysFalse,
    hasAnyRole: alwaysFalse,
    hasAllRoles: alwaysFalse,
    managedStoreCodes: () => null,
    visibleStoreCodes: () => null,
    warehouseStoreCodes: () => null,
  }
}

export function buildAccess(currentUser?: CurrentUser | null): AccessControl {
  if (!currentUser) {
    return createEmptyAccess()
  }

  const hasRole = (role: string) =>
    currentUser.roleNames?.some((item) => item.toLowerCase() === role.toLowerCase()) ?? false

  const isAdmin =
    hasRole('Admin') ||
    hasRole('管理员') ||
    hasRole('SuperAdmin') ||
    hasRole('超级管理员')
  // 与后端 Permissions.WarehouseManagerRoleNames、移动端一致的仓库经理别名。
  const isWarehouseManager =
    hasRole('WarehouseManager') ||
    hasRole('仓库经理') ||
    hasRole('Warehouse') ||
    hasRole('仓库管理员') ||
    hasRole('WarehouseAdmin')
  // 关键逻辑：分店口径以后端给出的为准（开关切换后 Web / 手机一起生效）；旧后端没给时按角色回退到旧口径。
  const hasAllStoreScope =
    typeof currentUser.hasAllStoreScope === 'boolean' ? currentUser.hasAllStoreScope : isAdmin || isWarehouseManager
  const hasWarehouseWideScope =
    typeof currentUser.hasWarehouseWideScope === 'boolean'
      ? currentUser.hasWarehouseWideScope
      : isAdmin || isWarehouseManager
  const currentPermissionSet = new Set((currentUser.permissions ?? []).map((item) => item.toLowerCase()))
  const currentExactPermissionSet = new Set(
    (currentUser.exactPermissions ?? []).map((item) => item.toLowerCase()),
  )

  const hasPermission = (permission: string) => {
    if (isAdmin) return true
    return getEquivalentPermissionCodes(permission).some((code) => currentPermissionSet.has(code))
  }

  const onlyRole = (role: string) => {
    if (!currentUser.roleNames?.length) {
      return false
    }
    return hasRole(role) && currentUser.roleNames.length === 1
  }

  const hasAnyRole = (roles: string[]) => roles.some((role) => hasRole(role))
  const hasAllRoles = (roles: string[]) => roles.every((role) => hasRole(role))

  // --- Role identity flags (backward compat) ---
  const isStoreManager = hasRole('StoreManager') || hasRole('店长') || hasRole('经理')
  const isManager = isStoreManager || isWarehouseManager
  const isUser = hasRole('User') || hasRole('用户')
  const isWarehouseStaff =
    isAdmin ||
    hasRole('WarehouseStaff') ||
    hasRole('仓库员工') ||
    hasRole('WarehouseManager')
  const isWarehouseStaffOnly =
    isWarehouseStaff &&
    !isAdmin &&
    !isWarehouseManager &&
    (hasRole('WarehouseStaff') || hasRole('仓库员工'))
  const isStoreStaff = hasRole('StoreStaff') || hasRole('店铺员工')
  // 门店级管理者：按分配分店收口的店长；后端口径收口后仓库经理也算（不再走全局分支）。
  const isStoreLevelManager = !hasAllStoreScope && (isStoreManager || isWarehouseManager)
  // 仅当全部角色都是订货角色别名时才限制到订货前台，避免影响兼任其他岗位的用户。
  const orderRoleNames = currentUser.roleNames ?? []
  const onlyOrder =
    orderRoleNames.length > 0 &&
    orderRoleNames.every((roleName) => ['order', '订货员'].includes(roleName.toLowerCase()))

  const managedStoreCodes = () => {
    if (hasAllStoreScope) {
      return null
    }
    if (currentUser.stores?.length) {
      return currentUser.stores
        .filter((item) => item.isManageable)
        .map((item) => item.storeCode)
        .filter(Boolean)
    }
    return []
  }

  const visibleStoreCodes = () => {
    if (hasAllStoreScope) {
      return null
    }
    if (currentUser.stores?.length) {
      return currentUser.stores
        .map((item) => item.storeCode)
        .filter(Boolean)
    }
    return []
  }

  // 仓库本职（本地采购、订货等）的可选分店：仓库经理不受门店口径收口影响，仍不限分店；其他人同 managedStoreCodes。
  const warehouseStoreCodes = () => (hasWarehouseWideScope ? null : managedStoreCodes())

  // --- 旧权限（保留兼容）---
  const canReadUser = isAdmin || hasPermission(P.Users.View)
  // Web 后台 /system/users 菜单与页面只认 Users.ViewWebConsole；Users.View 保留给移动端员工列表/用户管理与接口。
  const canReadUserConsole = isAdmin || hasPermission(P.Users.ViewWebConsole)
  // 员工通知（发送、预检、预览、查记录）与重置密码同源，不新增权限码；模板的新建 / 修改仅管理员（页面内用 isAdmin 判断）。
  const canResetUserPassword = isAdmin || hasPermission(P.Users.ResetPassword)
  const canWriteUser = isAdmin || hasPermission(P.Users.Create) || hasPermission(P.Users.Edit)
  const canDeleteUser = isAdmin || hasPermission(P.Users.Delete)
  const canReadRole = isAdmin || hasPermission(P.Roles.View)
  const canWriteRole = isAdmin || hasPermission(P.Roles.Create) || hasPermission(P.Roles.Edit)
  const canDeleteRole = isAdmin || hasPermission(P.Roles.Delete)
  const canReadStore = isAdmin || hasPermission(P.Stores.View)
  const canWriteStore = isAdmin || hasPermission(P.Stores.Create) || hasPermission(P.Stores.Edit)
  const canDeleteStore = isAdmin || hasPermission(P.Stores.Delete)
  const canManageWarehouse = isAdmin || hasPermission(P.Warehouse.Manage)
  const canManageStore = isAdmin || hasPermission(P.Stores.Edit) || hasPermission(P.Warehouse.Manage)

  const canReadOrder = isAdmin || hasPermission(P.Orders.View)
  const canWriteOrder = isAdmin || hasPermission(P.Orders.Create) || hasPermission(P.Orders.Edit)
  const canDeleteOrder = isAdmin || hasPermission(P.Orders.Delete)
  const canReadProduct = isAdmin || hasPermission(P.Products.View)
  const canWriteProduct = isAdmin || hasPermission(P.Products.Create) || hasPermission(P.Products.Edit)
  const canDeleteProduct = isAdmin || hasPermission(P.Products.Delete)

  const canViewReports = isAdmin || hasPermission(P.Reports.View)
  // 销售看板逐页授权，旧报表及进货单权限不能隐式放开其他页面；管理员由 hasPermission 统一放行。
  const canViewSalesData = hasPermission(P.SalesDashboard.SalesDataView)
  const canViewSalesDetail = hasPermission(P.SalesDashboard.SalesDetailView)
  const canViewCompactSalesBoard = hasPermission(P.SalesDashboard.CompactBoardView)
  const canViewMonthlyDailySalesDownload = hasPermission(P.SalesDashboard.MonthlyDailySalesDownloadView)
  const canViewHolidaySalesReport = hasPermission(P.SalesDashboard.HolidaySalesReportView)
  const canViewProductMovementReport = hasPermission(P.SalesDashboard.ProductMovementView)
  const canViewBatchProductSalesAnalysis = hasPermission(P.SalesDashboard.BatchProductSalesView)
  // 订货前台货号销量页只认前台权限码，不与后台销售看板权限互相放行，避免订货员被判定为拥有后台入口。
  const canViewShopBatchProductSales = hasPermission(P.OrderFront.BatchProductSalesView)
  const canViewWarehouseProductFlowAnalysis = hasPermission(P.SalesDashboard.WarehouseFlowView)
  const canViewLocalProductSalesAnalysis = hasPermission(P.SalesDashboard.LocalProductAnalysisView)
  const canViewPurchaseAmountDashboard = hasPermission(P.SalesDashboard.PurchaseAmountView)
  // 分店进货销量分析挪到销售看板后只认本页权限；LocalPurchase.View 不再连带放开它，也不点亮销售看板父菜单。
  const canViewLocalSupplierPurchaseSalesAnalysis = hasPermission(P.SalesDashboard.LocalSupplierPurchaseSalesView)
  // 两页合并为「进货销量分析」双标签页：入口取两者之一，标签仍各自按本页权限显示。
  const canViewPurchaseSalesAnalysis = canViewBatchProductSalesAnalysis || canViewLocalSupplierPurchaseSalesAnalysis
  // 商品销量分析是精确权限契约节点：只读 exactPermissions，不做 Reports.View 别名展开，
  // 字段缺失时非管理员拒绝，超级管理员别名由 isAdmin 兼容放行。
  const canViewProductSalesAnalysis =
    isAdmin || currentExactPermissionSet.has(P.Reports.ProductMovementView.toLowerCase())
  // 父菜单由可见子页决定，不额外要求工作台或报表总权限。
  const canViewSalesIntelligence =
    canViewSalesData || canViewSalesDetail || canViewCompactSalesBoard || canViewMonthlyDailySalesDownload || canViewHolidaySalesReport ||
    canViewProductMovementReport || canViewWarehouseProductFlowAnalysis ||
    canViewLocalProductSalesAnalysis || canViewPurchaseAmountDashboard || canViewBatchProductSalesAnalysis ||
    canViewLocalSupplierPurchaseSalesAnalysis
  // --- 新细粒度权限 ---
  // 仓库
  const canManageWarehouseProducts =
    isAdmin || hasPermission(P.Warehouse.ManageProducts) || hasPermission(P.Warehouse.Manage)
  const canManageWarehouseOrders =
    isAdmin || hasPermission(P.Warehouse.ManageOrders) || hasPermission(P.Warehouse.Manage)
  // 首柜价差异报表暴露全局基准差异和可编辑价格入口，纯 WarehouseStaff 仍只保留分店订货文档入口。
  const canManageStoreOrderImportPriceVariance =
    canManageWarehouseOrders && !isWarehouseStaffOnly
  // 退货（负数发货）单独授权：不继承 Warehouse.Manage / ManageOrders，管理员由 hasPermission 统一放行；
  // 页面里还要同时具备订货管理写权限才会真正放开负数输入。
  const canReturnStoreOrderGoods = hasPermission(P.Warehouse.StoreOrderReturn)
  // 供应商节日预订单：不继承任何仓库权限（管理员由 hasPermission 统一放行）；下单入口持有 Manage 也可进入。
  const canManageSupplierPreorders = hasPermission(P.SupplierPreorder.Manage)
  const canOrderSupplierPreorders = canManageSupplierPreorders || hasPermission(P.SupplierPreorder.Order)
  const canManageWarehouseCategories =
    isAdmin || hasPermission(P.Warehouse.ManageCategories) || hasPermission(P.Warehouse.Manage)
  const canManageWarehouseLocations =
    isAdmin || hasPermission(P.Warehouse.ManageLocations) || hasPermission(P.Warehouse.Manage)
  // 扫码打包拆成两个入口、各自授权：
  // 仓库打包 = Warehouse.Packing，管理仓库 / 管理仓库订货与后端别名同一口径（canManageWarehouseOrders 已含管理员 / ManageOrders / Manage，直接复用，首屏包体预算很紧）；
  // 分店打包 = StorePacking.Use（管理员由 hasPermission 统一放行）。
  const canUseWarehousePacking = canManageWarehouseOrders || hasPermission(P.Warehouse.Packing)
  const canUseStorePacking = hasPermission(P.StorePacking.Use)
  const canViewContainers = isAdmin || hasPermission(P.Container.View)
  const canCreateContainer = isAdmin || hasPermission(P.Container.Create)
  const canEditContainer = isAdmin || hasPermission(P.Container.Edit)
  const canDeleteContainer = isAdmin || hasPermission(P.Container.Delete)
  const canViewFullContainerNumber = isAdmin || hasPermission(P.Container.ViewFullNumber)

  // 分店商品
  const canManageStoreProducts = isAdmin || hasPermission(P.StoreProducts.View)
  const canEditStoreProducts = isAdmin || hasPermission(P.StoreProducts.Edit)
  const canCreateStoreProducts = isAdmin || hasPermission(P.StoreProducts.Create)

  // 分店运营
  const canManageStoreOps = isAdmin || hasPermission(P.Store.ManageOperations)
  // 分店现金管理页只认 Cash.Overview.View（管理员由 hasPermission 统一放行）；可见分店、T2 窗口与按钮由接口裁剪。
  // 父菜单 /pos-admin 不设访问键，由可见子页决定，所以本页权限即可点亮父菜单。
  const canViewStoreCash = hasPermission(P.Cash.OverviewView)
  const canViewStoreInventory = hasPermission(P.Inventory.View) || hasPermission(P.Inventory.Manage)
  const canViewStoreReorder = hasPermission(P.Inventory.Reorder) || hasPermission(P.Inventory.Manage)
  // 仓库配货只认 Warehouse.StoreAllocation（管理员由 hasPermission 统一放行），不继承别的仓库权限。
  const canUseStoreAllocation = hasPermission(P.Warehouse.StoreAllocation)

  // 收银端设置：View / Manage 任一可进入页面；只有 Manage 才能编辑（全局层再由后端限制为管理员）。
  const canManagePosSettings = isAdmin || hasPermission(P.PosSettings.Manage)
  const canViewPosSettings = canManagePosSettings || hasPermission(P.PosSettings.View)

  // 本地进货
  const canManageLocalPurchase = isAdmin || hasPermission(P.LocalPurchase.View)
  const canEditLocalPurchase = isAdmin || hasPermission(P.LocalPurchase.Edit)
  const canPushLocalPurchaseToHq = isAdmin || hasPermission(P.LocalPurchase.PushToHq)

  // 定价策略
  const canManagePricing = isAdmin || hasPermission(P.PricingStrategy.View)
  const canEditPricing = isAdmin || hasPermission(P.PricingStrategy.Edit)

  // 促销
  const canManagePromotions = isAdmin || hasPermission(P.Promotions.View)
  const canEditPromotions = isAdmin || hasPermission(P.Promotions.Edit)

  // 商品陈列图：Manage ⊇ Edit ⊇ View。后端下发的 permissions 已按 PermissionAliases 展开，这里再按同一包含关系推一次，
  // 保证只拿到精确权限码（如角色预览）时行为一致；管理员由 hasPermission 统一放行。
  const canManagePlanogram = hasPermission(P.Planogram.Manage)
  const canEditPlanogram = canManagePlanogram || hasPermission(P.Planogram.Edit)
  const canViewPlanogram = canEditPlanogram || hasPermission(P.Planogram.View)

  // 广告
  const canManageAdvertisements = isAdmin || hasPermission(P.Advertisements.View)
  const canEditAdvertisements = isAdmin || hasPermission(P.Advertisements.Edit)

  // 澳洲供应商
  const canViewAustralianSuppliers = isAdmin || hasPermission(P.AustralianSuppliers.View)
  const canEditAustralianSuppliers = isAdmin || hasPermission(P.AustralianSuppliers.Edit)

  // 国内采购
  const canManageDomesticSuppliers = isAdmin || hasPermission(P.DomesticPurchase.ManageSuppliers)
  const canManageDomesticProducts = isAdmin || hasPermission(P.DomesticPurchase.ManageProducts)
  const canManageDomesticPrefixCodes =
    isAdmin || hasPermission(P.DomesticPurchase.ManagePrefixCodes)
  // 国内供应商名称：管理国内供应商的账号也视为可见
  const canViewDomesticSupplierName =
    canManageDomesticSuppliers || hasPermission(P.DomesticPurchase.ViewSupplierName)

  // 排班考勤
  const canViewAttendanceSchedule =
    isAdmin ||
    hasPermission(P.Attendance.AdminView) ||
    hasPermission(P.Attendance.ScheduleViewStore) ||
    // 与后端权限包含关系一致：能编辑管理分店排班即可查看排班
    hasPermission(P.Attendance.ScheduleEditManagedStore)
  const canEditAttendanceSchedule =
    isAdmin ||
    hasPermission(P.Attendance.AdminView) ||
    hasPermission(P.Attendance.ScheduleEditManagedStore)
  const canViewAttendanceAvailability =
    isAdmin ||
    hasPermission(P.Attendance.AdminView) ||
    hasPermission(P.Attendance.AvailabilityViewManagedStore)
  const canViewAttendancePunches =
    isAdmin ||
    hasPermission(P.Attendance.AdminView) ||
    hasPermission(P.Attendance.PunchViewManagedStore)
  // 与后端口径一致：审批 / 驳回接口只认 Attendance.Approval.ReviewManagedStore（请假审核也走同一接口）。
  const canReviewAttendance = isAdmin || hasPermission(P.Attendance.ApprovalReviewManagedStore)
  // 位置异常报告含员工打卡坐标，只给能查看全部考勤的管理员；与后端 GET attendance/location-anomalies 同口径
  const canViewAttendanceLocationAnomalies = isAdmin || hasPermission(P.Attendance.AdminView)
  // 「公共假期」页签是否显示：后端 GET attendance/holidays 只认 Holiday.ViewStore（别名表里没有 EditManagedStore / Admin.View），
  // 这里与后端严格一致，避免页签显示出来、点进去却 403。
  const canViewAttendanceHoliday = isAdmin || hasPermission(P.Attendance.HolidayViewStore)
  const canEditAttendanceHoliday =
    isAdmin ||
    hasPermission(P.Attendance.AdminView) ||
    hasPermission(P.Attendance.HolidayEditManagedStore)
  const canEditAttendanceSettings = isAdmin || hasPermission(P.Attendance.SettingsEdit)
  // 本人审核、工资三项都是新权限，默认谁都没有；不随 Attendance.Admin.View 自动获得
  const canReviewOwnAttendance = isAdmin || hasPermission(P.Attendance.ApprovalReviewSelf)
  const canEditAttendancePayroll = isAdmin || hasPermission(P.Attendance.PayrollEdit)
  const canUnlockAttendancePayroll = isAdmin || hasPermission(P.Attendance.PayrollUnlock)
  const canViewAttendancePayroll = isAdmin || hasPermission(P.Attendance.PayrollView)
  // 「工时与工资」页：工时统计只要打卡查看权限，工资表 / 时薪表另要 Payroll.View，任一即可进页
  const canViewAttendanceHours = canViewAttendancePunches || canViewAttendancePayroll
  // 店长代员工补卡（审核台填漏下班的实际下班时间）：后端 managed/punch-adjustments 只认这一个权限
  const canAdjustAttendancePunches = isAdmin || hasPermission(P.Attendance.PunchAdjustManagedStore)
  // 员工个人信息维护改认独立的新权限（与手机端共用）；原 EmployeeProfiles.View/Edit 只保留给本人资料与管理员改敏感资料。
  const canViewEmployeeProfiles = isAdmin || hasPermission(P.EmployeeProfiles.ViewManagedStore)
  const canEditEmployeeProfiles = isAdmin || hasPermission(P.EmployeeProfiles.EditManagedStore)
  const canViewSystemLogs = isAdmin || hasPermission(P.System.ViewLogs)
  const canViewPerformanceBaseline =
    isAdmin || hasPermission(P.System.ViewPerformanceBaseline)
  const canViewOperationAudits = isAdmin || hasPermission(P.PosTerminal.AuditView)
  const canViewLegacyEmployeeLogs = isAdmin || hasPermission(P.LegacyEmployeeLogs.View)
  const canReviewLegacyEmployeeLogs = isAdmin || hasPermission(P.LegacyEmployeeLogs.Review)
  // 日结记录只认独立的 DailyCloseRecords.View；收银机上的日结权限与员工操作日志权限都不能打开它。
  const canViewDailyCloseRecords = isAdmin || hasPermission(P.DailyCloseRecords.View)
  // 节日贺卡分店填报统计只认 ViewAllStores；店长的 ViewManagedStore / SubmitManagedStore（移动端填报）不能打开它。
  const canViewSeasonalCardStats = isAdmin || hasPermission(P.SeasonalCards.Remaining.ViewAllStores)
  // 人脸抓拍摄像机管理只认独立权限码（会签发摄像机推送令牌），不挂在系统设置权限下。
  const canManageFaceCameras = isAdmin || hasPermission(P.FaceCapture.CamerasManage)
  const canManageMyobConnections = isAdmin || hasPermission(P.Myob.ConnectionManage)
  const canBindMyobEmployees = isAdmin || hasPermission(P.Myob.EmployeeBind)
  // 「对方没有」里的「我方建档」：后端同时要求员工绑定与建门店员工（Users.Create 隐含 Users.CreateStoreStaff，前端没有这层映射，两个码都认）。
  const canCreateMyobOurSide =
    canBindMyobEmployees && (isAdmin || hasPermission(P.Users.CreateStoreStaff) || hasPermission(P.Users.Create))
  // 推送到 MYOB 只认独立权限码：店长有「编辑工资」能看预览，但不能因此写 MYOB；Admin 角色放行。
  const canPushMyobTimesheet = isAdmin || hasPermission(P.Myob.TimesheetPush)
  // MYOB 对接页入口：三个页签各有独立权限（连接与映射 / 员工绑定 / 发薪公司 = 编辑工资），任一即可进入，页内只显示有权限的页签。
  const canAccessMyob = canManageMyobConnections || canBindMyobEmployees || canEditAttendancePayroll
  // 工资单只认两个独立权限码（含薪资等敏感信息）：编辑工资 / 员工绑定 / 连接管理都不连带；Admin 角色放行。
  const canViewAllMyobPayslips = isAdmin || hasPermission(P.Myob.PayslipViewAllStores)
  const canViewMyobPayslips = canViewAllMyobPayslips || hasPermission(P.Myob.PayslipViewManagedStore)
  // 人脸比对页任一 FaceMatch.* 权限即可进入；各页签（命中 / 档案 / 员工 / 名单 / 复核 / 审计）页内再按后端 config 的权限标志显示。
  // 客流统计已拆成独立页面与独立权限码 StoreTraffic.View，不再是进入本页的理由。
  const canAccessFaceMatch =
    isAdmin ||
    hasPermission(P.FaceMatch.Manage) ||
    hasPermission(P.FaceMatch.Settings.Manage) ||
    hasPermission(P.FaceMatch.Unwelcome.Manage) ||
    hasPermission(P.FaceMatch.Unwelcome.Approve) ||
    hasPermission(P.FaceMatch.Unwelcome.Review) ||
    hasPermission(P.FaceMatch.Unwelcome.Hits.View) ||
    hasPermission(P.FaceMatch.Unwelcome.Notify)
  // 分店客流统计页：只有计数、没有照片，独立权限码（归「报表」），不连带任何人脸比对权限。
  const canViewStoreTraffic = isAdmin || hasPermission(P.StoreTraffic.View)
  // 合并页只要能看其中一个来源即可进入，页内只显示有权限的来源。
  const canViewEmployeeOperationLogs = canViewOperationAudits || canViewLegacyEmployeeLogs
  const canManageScheduledTasks = isAdmin || hasPermission(P.System.ManageScheduledTasks)
  const canManageSystemSettings = isAdmin || hasPermission(P.System.ManageSettings)
  // OTA 登记和回撤命令属于发布管理动作，和只读下载页权限分开控制。
  const canManageAppDownloads = isAdmin || hasPermission(P.System.ManageAppDownloads)
  // 管理权限隐含页面可见性，避免只有发布权限时前端路由仍被错误隐藏。
  const canViewAppDownloads =
    isAdmin || canManageAppDownloads || hasPermission(P.System.ViewAppDownloads)
  // 分店邮箱（网页后台）：只管接入状态和发信记录，看不到邮件内容。
  const canManageStoreMailboxes = isAdmin || hasPermission(P.Mail.Manage)
  const canManageDeviceRegistration = isAdmin || hasPermission(P.DeviceRegistration.Manage)
  const canManageMobileDeviceActivationCodes =
    isAdmin || hasPermission(P.DeviceRegistration.MobileActivationCodesManage)
  const canViewDeviceRegistration =
    canManageDeviceRegistration ||
    canManageMobileDeviceActivationCodes ||
    isAdmin ||
    hasPermission(P.DeviceRegistration.View) ||
    hasPermission(P.DeviceRegistration.ActivationCodesManage)
  const canViewPosProducts =
    isAdmin || hasPermission(P.PosProducts.View) || hasPermission(P.PosProducts.Manage)
  const canManagePosProducts = isAdmin || hasPermission(P.PosProducts.Manage)

  const canAccessDashboard = isAdmin || hasPermission(P.Dashboard.View)
  const canAccessAdminShell =
    !onlyOrder &&
    hasBackendNavigationAccess({
      isAdmin,
      canAccessDashboard,
      canManageWarehouse,
      canManageWarehouseOrders,
      canManageStoreOrderImportPriceVariance,
      canViewContainers,
      canViewProductMovementReport,
      canManageLocalPurchase,
      canEditLocalPurchase,
      canManageSystemSettings,
      canViewAppDownloads,
      canManageStoreMailboxes,
      canViewPerformanceBaseline,
      canViewOperationAudits,
      canViewDeviceRegistration,
      canManageSupplierPreorders,
      canOrderSupplierPreorders,
      hasPermission,
    })
  const canAccessOrderFront =
    isAdmin ||
    hasPermission(P.OrderFront.View) ||
    (isWarehouseStaffOnly && hasPermission(P.Orders.Create))

  return {
    isAdmin,
    isManager,
    isUser,
    isWarehouseStaff,
    isWarehouseStaffOnly,
    isWarehouseManager,
    isStoreStaff,
    isStoreManager,
    isStoreLevelManager,
    hasAllStoreScope,
    hasWarehouseWideScope,
    onlyOrder,
    canReadOrder,
    canWriteOrder,
    canDeleteOrder,
    canReadProduct,
    canWriteProduct,
    canDeleteProduct,
    canReadUser,
    canReadUserConsole,
    canResetUserPassword,
    canWriteUser,
    canDeleteUser,
    canReadRole,
    canWriteRole,
    canDeleteRole,
    canReadStore,
    canWriteStore,
    canDeleteStore,
    canManageWarehouse,
    canManageStore,
    canViewReports,
    canViewSalesIntelligence,
    canViewSalesData,
    canViewSalesDetail,
    canViewCompactSalesBoard,
    canViewMonthlyDailySalesDownload,
    canViewHolidaySalesReport,
    canViewProductMovementReport,
    canViewBatchProductSalesAnalysis,
    canViewShopBatchProductSales,
    canViewWarehouseProductFlowAnalysis,
    canViewLocalProductSalesAnalysis,
    canViewPurchaseAmountDashboard,
    canViewLocalSupplierPurchaseSalesAnalysis,
    canViewPurchaseSalesAnalysis,
    canViewProductSalesAnalysis,
    // 新细粒度
    canManageWarehouseProducts,
    canManageWarehouseOrders,
    canManageStoreOrderImportPriceVariance,
    canReturnStoreOrderGoods,
    canManageSupplierPreorders,
    canOrderSupplierPreorders,
    canManageWarehouseCategories,
    canManageWarehouseLocations,
    canUseWarehousePacking,
    canUseStorePacking,
    canViewContainers,
    canCreateContainer,
    canEditContainer,
    canDeleteContainer,
    canViewFullContainerNumber,
    canManageStoreProducts,
    canEditStoreProducts,
    canCreateStoreProducts,
    canManageStoreOps,
    canViewStoreCash,
    canViewStoreInventory,
    canViewStoreReorder,
    canUseStoreAllocation,
    canViewPosSettings,
    canManagePosSettings,
    canManageLocalPurchase,
    canEditLocalPurchase,
    canPushLocalPurchaseToHq,
    canManagePricing,
    canEditPricing,
    canManagePromotions,
    canEditPromotions,
    canViewPlanogram,
    canEditPlanogram,
    canManagePlanogram,
    canManageAdvertisements,
    canEditAdvertisements,
    canViewAustralianSuppliers,
    canEditAustralianSuppliers,
    canManageDomesticSuppliers,
    canManageDomesticProducts,
    canManageDomesticPrefixCodes,
    canViewDomesticSupplierName,
    canViewAttendanceSchedule,
    canEditAttendanceSchedule,
    canViewAttendanceAvailability,
    canViewAttendancePunches,
    canReviewAttendance,
    canViewAttendanceLocationAnomalies,
    canViewAttendanceHoliday,
    canEditAttendanceHoliday,
    canEditAttendanceSettings,
    canReviewOwnAttendance,
    canViewAttendancePayroll,
    canViewAttendanceHours,
    canAdjustAttendancePunches,
    canEditAttendancePayroll,
    canUnlockAttendancePayroll,
    canViewEmployeeProfiles,
    canEditEmployeeProfiles,
    canViewSystemLogs,
    canViewPerformanceBaseline,
    canViewOperationAudits,
    canViewLegacyEmployeeLogs,
    canViewEmployeeOperationLogs,
    canReviewLegacyEmployeeLogs,
    canViewDailyCloseRecords,
    canViewSeasonalCardStats,
    canManageFaceCameras,
    canManageMyobConnections,
    canBindMyobEmployees,
    canCreateMyobOurSide,
    canPushMyobTimesheet,
    canAccessMyob,
    canViewMyobPayslips,
    canViewAllMyobPayslips,
    canAccessFaceMatch,
    canViewStoreTraffic,
    canManageScheduledTasks,
    canManageSystemSettings,
    canViewAppDownloads,
    canManageAppDownloads,
    canManageStoreMailboxes,
    canViewDeviceRegistration,
    canManageDeviceRegistration,
    canManageMobileDeviceActivationCodes,
    canViewPosProducts,
    canManagePosProducts,
    canAccessAdminShell,
    canAccessDashboard,
    canAccessOrderFront,
    hasPermission,
    hasRole,
    onlyRole,
    hasAnyRole,
    hasAllRoles,
    managedStoreCodes,
    visibleStoreCodes,
    warehouseStoreCodes,
  }
}
