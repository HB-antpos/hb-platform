import type { AccessControl } from '../types/auth'
import { P } from '../types/permissions'

export type WebMenuPreviewTranslate = (key: string, fallback?: string) => string

interface WebMenuPreviewRoute {
  path: string
  title: string
  accessKey?: keyof AccessControl
  children?: WebMenuPreviewRoute[]
}

export interface WebMenuPreviewNode {
  key: string
  title: string
  path: string
  accessKey?: keyof AccessControl
  permissionCodes: string[]
  visible: boolean
  edit: {
    canAdd: boolean
    canRemove: boolean
    isReadOnly: boolean
    isFixed: boolean
    addPermissionCodes: string[]
    removePermissionCodes: string[]
    reason?: 'group' | 'read-only' | 'fixed'
  }
  children?: WebMenuPreviewNode[]
}

export type WebMenuVisibilityFilter = 'all' | 'visible' | 'hidden'

interface BuildWebRoleMenuPreviewOptions {
  includeHidden?: boolean
  explicitPermissionCodes?: string[]
  readOnly?: boolean
}

const accessKeyPermissionMap: Partial<Record<keyof AccessControl, string[]>> = {
  isAdmin: [],
  canAccessDashboard: [P.Dashboard.View],
  canAccessOrderFront: [P.OrderFront.View],
  canReadStore: [P.Stores.View],
  canViewEmployeeProfiles: [P.EmployeeProfiles.ViewManagedStore],
  canViewSystemLogs: [P.System.ViewLogs],
  canViewPerformanceBaseline: [P.System.ViewPerformanceBaseline],
  canManageScheduledTasks: [P.System.ManageScheduledTasks],
  canManageSystemSettings: [P.System.ManageSettings],
  canViewAppDownloads: [P.System.ViewAppDownloads, P.System.ManageAppDownloads],
  canManageStoreMailboxes: [P.Mail.Manage],
  canReadUserConsole: [P.Users.ViewWebConsole],
  canResetUserPassword: [P.Users.ResetPassword],
  canReadRole: [P.Roles.View],
  canViewDeviceRegistration: [
    P.DeviceRegistration.View,
    P.DeviceRegistration.Manage,
    P.DeviceRegistration.ActivationCodesManage,
    P.DeviceRegistration.MobileActivationCodesManage,
  ],
  canManageDomesticSuppliers: [P.DomesticPurchase.ManageSuppliers],
  canReadProduct: [P.Products.View],
  canManageDomesticPrefixCodes: [P.DomesticPurchase.ManagePrefixCodes],
  canManageDomesticProducts: [P.DomesticPurchase.ManageProducts],
  canManageWarehouseOrders: [P.Warehouse.ManageOrders, P.Warehouse.Manage],
  canManageSupplierPreorders: [P.SupplierPreorder.Manage],
  canOrderSupplierPreorders: [P.SupplierPreorder.Order, P.SupplierPreorder.Manage],
  canManageStoreOrderImportPriceVariance: [P.Warehouse.ManageOrders, P.Warehouse.Manage],
  canViewContainers: [P.Container.View],
  canManageWarehouseProducts: [P.Warehouse.ManageProducts, P.Warehouse.Manage],
  canManageWarehouseCategories: [P.Warehouse.ManageCategories, P.Warehouse.Manage],
  canManageWarehouseLocations: [P.Warehouse.ManageLocations, P.Warehouse.Manage],
  canUseWarehousePacking: [P.Warehouse.Packing, P.Warehouse.Manage, P.Warehouse.ManageOrders],
  canUseStorePacking: [P.StorePacking.Use],
  canViewReports: [P.Reports.View],
  canViewSalesIntelligence: [],
  canViewSalesData: [P.SalesDashboard.SalesDataView],
  canViewSalesDetail: [P.SalesDashboard.SalesDetailView],
  canViewCompactSalesBoard: [P.SalesDashboard.CompactBoardView],
  canViewMonthlyDailySalesDownload: [P.SalesDashboard.MonthlyDailySalesDownloadView],
  canViewHolidaySalesReport: [P.SalesDashboard.HolidaySalesReportView],
  canViewProductMovementReport: [P.SalesDashboard.ProductMovementView],
  canViewBatchProductSalesAnalysis: [P.SalesDashboard.BatchProductSalesView],
  canViewWarehouseProductFlowAnalysis: [P.SalesDashboard.WarehouseFlowView],
  canViewLocalProductSalesAnalysis: [P.SalesDashboard.LocalProductAnalysisView],
  canViewPurchaseAmountDashboard: [P.SalesDashboard.PurchaseAmountView],
  canViewLocalSupplierPurchaseSalesAnalysis: [P.SalesDashboard.LocalSupplierPurchaseSalesView],
  // 合并页任一权限可见；从菜单授予时只补第一个（批量货号销量），移除时两个标签权限一并撤销。
  canViewPurchaseSalesAnalysis: [P.SalesDashboard.BatchProductSalesView, P.SalesDashboard.LocalSupplierPurchaseSalesView],
  canViewProductSalesAnalysis: [P.Reports.ProductMovementView],
  canViewAustralianSuppliers: [P.AustralianSuppliers.View],
  canViewPosProducts: [P.PosProducts.View, P.PosProducts.Manage],
  canManageStoreProducts: [P.StoreProducts.View],
  canManagePricing: [P.PricingStrategy.View],
  canManagePromotions: [P.Promotions.View],
  // 商品陈列图页签：从菜单授予只补 View；Edit / Manage 不是菜单叶子，由角色权限页单独授予。
  canViewPlanogram: [P.Planogram.View],
  canManageAdvertisements: [P.Advertisements.View],
  canViewAttendanceSchedule: [P.Attendance.AdminView, P.Attendance.ScheduleViewStore],
  // 与 access.ts 一致：审核入口只认 Approval.ReviewManagedStore（请假审核也走同一接口）
  canReviewAttendance: [P.Attendance.ApprovalReviewManagedStore],
  // 任一权限可见；从菜单授予时只补第一个（打卡查看＝工时统计），工资需另授 Payroll.View
  canViewAttendanceHours: [P.Attendance.PunchViewManagedStore, P.Attendance.PayrollView],
  canManageStoreOps: [P.Store.ManageOperations],
  canViewStoreCash: [P.Cash.OverviewView],
  canViewStoreInventory: [P.Inventory.View, P.Inventory.Manage],
  canViewStoreReorder: [P.Inventory.Reorder, P.Inventory.Manage],
  canUseStoreAllocation: [P.Warehouse.StoreAllocation],
  // 任一权限可见；从菜单授予时只补第一个（View），移除时 View / Manage 一并撤销。
  canViewPosSettings: [P.PosSettings.View, P.PosSettings.Manage],
  canViewOperationAudits: [P.PosTerminal.AuditView],
  canViewLegacyEmployeeLogs: [P.LegacyEmployeeLogs.View],
  // 合并页任一权限可见；从菜单授予时只补第一个（老收银查看），移除时两个来源权限一并撤销。
  canViewEmployeeOperationLogs: [P.LegacyEmployeeLogs.View, P.PosTerminal.AuditView],
  canViewDailyCloseRecords: [P.DailyCloseRecords.View],
  canViewSeasonalCardStats: [P.SeasonalCards.Remaining.ViewAllStores],
  canManageFaceCameras: [P.FaceCapture.CamerasManage],
  canManageMyobConnections: [P.Myob.ConnectionManage],
  canBindMyobEmployees: [P.Myob.EmployeeBind],
  canPushMyobTimesheet: [P.Myob.TimesheetPush],
  // 任一权限可见：连接与映射 / 员工绑定 / 发薪公司（编辑工资）
  canAccessMyob: [P.Myob.ConnectionManage, P.Myob.EmployeeBind, P.Attendance.PayrollEdit],
  // 工资单页签：任一权限可见；从菜单授予时只补第一个（管辖分店），移除时两个权限码一并撤销。
  canViewMyobPayslips: [P.Myob.PayslipViewManagedStore, P.Myob.PayslipViewAllStores],
  // 全部分店口径单独映射到 ViewAllStores（页内入口开关，不是菜单叶子）。
  canViewAllMyobPayslips: [P.Myob.PayslipViewAllStores],
  // 人脸比对页：任一权限可见；从菜单授予时只补第一个（管理），移除时七个权限码一并撤销。
  canAccessFaceMatch: [
    P.FaceMatch.Manage,
    P.FaceMatch.Settings.Manage,
    P.FaceMatch.Unwelcome.Manage,
    P.FaceMatch.Unwelcome.Approve,
    P.FaceMatch.Unwelcome.Review,
    P.FaceMatch.Unwelcome.Hits.View,
    P.FaceMatch.Unwelcome.Notify,
  ],
  // 分店客流统计页：只认 StoreTraffic.View。
  canViewStoreTraffic: [P.StoreTraffic.View],
  canReadOrder: [P.Orders.View],
  canManageLocalPurchase: [P.LocalPurchase.View, 'LocalInvocie.View'],
  canEditLocalPurchase: [P.LocalPurchase.Edit, 'LocalInvocie.Edit'],
}

const webMenuPreviewRoutes: WebMenuPreviewRoute[] = [
  { path: '/dashboard', title: 'menu.dashboard', accessKey: 'canAccessDashboard' },
  {
    path: '/system',
    title: 'menu.system',
    children: [
      { path: '/system/stores', title: 'menu.systemStores', accessKey: 'canReadStore' },
      { path: '/system/pos-settings', title: 'menu.posSettings', accessKey: 'canViewPosSettings' },
      // 合并页：组节点本身不授权，按下面各标签（原页面）逐个授予 / 撤销；RustDesk 远程维护仅管理员，不在预览里。
      {
        path: '/system/devices',
        title: 'menu.groupDevicesRemote',
        children: [
          { path: '/system/device-registration', title: 'menu.deviceRegistration', accessKey: 'canViewDeviceRegistration' },
          { path: '/system/device-agent', title: 'menu.deviceAgent', accessKey: 'canViewDeviceRegistration' },
          { path: '/system/emergency-login-keys', title: 'menu.emergencyLoginKeys', accessKey: 'canManageSystemSettings' },
        ],
      },
      {
        path: '/system/accounts',
        title: 'menu.groupAccounts',
        children: [
          { path: '/system/users', title: 'menu.systemUsers', accessKey: 'canReadUserConsole' },
          { path: '/system/employee-profiles', title: 'menu.systemEmployeeProfiles', accessKey: 'canViewEmployeeProfiles' },
          { path: '/system/roles', title: 'menu.systemRoles', accessKey: 'canReadRole' },
          { path: '/system/permissions', title: 'menu.systemPermissions', accessKey: 'canReadRole' },
          { path: '/system/staff-notifications', title: 'menu.staffNotifications', accessKey: 'canResetUserPassword' },
        ],
      },
      {
        path: '/pos-admin/payroll',
        title: 'menu.attendancePayroll',
        children: [
          { path: '/pos-admin/attendance-payroll', title: 'menu.attendancePayroll', accessKey: 'canViewAttendanceHours' },
          { path: '/pos-admin/payslips', title: 'menu.payslips', accessKey: 'canViewMyobPayslips' },
          { path: '/pos-admin/myob', title: 'menu.myob', accessKey: 'canAccessMyob' },
        ],
      },
      {
        path: '/system/monitoring',
        title: 'menu.groupMonitoring',
        children: [
          { path: '/system/center-logs', title: 'menu.systemCenterLogs', accessKey: 'canViewSystemLogs' },
          { path: '/system/performance-baseline', title: 'menu.performanceBaseline', accessKey: 'canViewPerformanceBaseline' },
          { path: '/system/scheduled-statistics', title: 'menu.scheduledStatistics', accessKey: 'canManageScheduledTasks' },
        ],
      },
      {
        path: '/system/payments-invoices',
        title: 'menu.groupPaymentsInvoices',
        children: [
          { path: '/system/payment-terminal-settings', title: 'menu.paymentTerminalSettings', accessKey: 'canManageSystemSettings' },
          { path: '/system/invoice-email-settings', title: 'menu.invoiceEmailSettings', accessKey: 'canManageSystemSettings' },
        ],
      },
      {
        path: '/system/face-recognition',
        title: 'menu.groupFaceRecognition',
        children: [
          { path: '/system/face-cameras', title: 'menu.faceCameras', accessKey: 'canManageFaceCameras' },
          { path: '/system/face-match', title: 'menu.faceMatch', accessKey: 'canAccessFaceMatch' },
        ],
      },
      { path: '/system/store-mailboxes', title: 'menu.storeMailboxes', accessKey: 'canManageStoreMailboxes' },
      { path: '/system/app-downloads', title: 'menu.appDownloads', accessKey: 'canViewAppDownloads' },
    ],
  },
  {
    path: '/domestic-purchase',
    title: 'menu.domesticPurchase',
    children: [
      { path: '/domestic-purchase/china-suppliers', title: 'menu.chinaSuppliers', accessKey: 'canManageDomesticSuppliers' },
      { path: '/domestic-purchase/domestic-products', title: 'menu.domesticProducts', accessKey: 'canReadProduct' },
      { path: '/domestic-purchase/prefix-code-management', title: 'menu.prefixCodeManagement', accessKey: 'canManageDomesticPrefixCodes' },
      { path: '/domestic-purchase/product-creation', title: 'menu.productCreation', accessKey: 'canManageDomesticProducts' },
      { path: '/domestic-purchase/product-import', title: 'menu.productImport', accessKey: 'canManageDomesticProducts' },
    ],
  },
  {
    path: '/warehouse',
    title: 'menu.warehouse',
    children: [
      { path: '/warehouse/store-orders', title: 'menu.storeOrders', accessKey: 'canManageWarehouseOrders' },
      // 仓库配货：紧跟分店订货，与后端 FullMenu 顺序一致。
      { path: '/warehouse/store-allocation', title: 'menu.storeAllocation', accessKey: 'canUseStoreAllocation' },
      { path: '/warehouse/store-order-import-price-variance', title: 'menu.storeOrderImportPriceVariance', accessKey: 'canManageStoreOrderImportPriceVariance' },
      { path: '/warehouse/packing', title: 'menu.warehousePacking', accessKey: 'canUseWarehousePacking' },
      { path: '/warehouse/containers', title: 'menu.containers', accessKey: 'canViewContainers' },
      { path: '/warehouse/products', title: 'menu.warehouseProducts', accessKey: 'canManageWarehouseProducts' },
      { path: '/warehouse/categories', title: 'menu.categories', accessKey: 'canManageWarehouseCategories' },
      { path: '/warehouse/locations', title: 'menu.warehouseLocations', accessKey: 'canManageWarehouseLocations' },
      { path: '/warehouse/product-grade-management', title: 'menu.productGradeManagement', accessKey: 'canManageWarehouseProducts' },
      // 商品陈列图：菜单在「仓库管理」下（排在最后），地址仍是 /pos-admin/planograms；与 routes.tsx、后端 FullMenu 一致。
      { path: '/pos-admin/planograms', title: 'menu.planogram', accessKey: 'canViewPlanogram' },
    ],
  },
  {
    path: '/seasonal-preorders',
    title: 'menu.seasonalPreorders',
    children: [
      { path: '/supplier-preorder-ordering', title: 'menu.supplierPreorderOrdering', accessKey: 'canOrderSupplierPreorders' },
      { path: '/supplier-preorders', title: 'menu.supplierPreorders', accessKey: 'canManageSupplierPreorders' },
      { path: '/supplier-preorders/orderers', title: 'menu.supplierPreorderOrderers', accessKey: 'canManageSupplierPreorders' },
    ],
  },
  {
    path: '/executive-sales-intelligence',
    title: 'menu.executiveSalesIntelligence',
    accessKey: 'canViewSalesIntelligence',
    children: [
      { path: '/executive-sales-intelligence/overview', title: 'menu.salesData', accessKey: 'canViewSalesData' },
      { path: '/executive-sales-intelligence/sales-detail-v2', title: 'menu.salesDetail', accessKey: 'canViewSalesDetail' },
      { path: '/executive-sales-intelligence/compact-sales-board', title: 'menu.compactSalesBoard', accessKey: 'canViewCompactSalesBoard' },
      { path: '/executive-sales-intelligence/monthly-daily-sales-download', title: 'menu.monthlyDailySalesDownload', accessKey: 'canViewMonthlyDailySalesDownload' },
      { path: '/executive-sales-intelligence/holiday-sales-report', title: 'menu.holidaySalesReport', accessKey: 'canViewHolidaySalesReport' },
      { path: '/executive-sales-intelligence/product-movement-report', title: 'menu.productMovementReport', accessKey: 'canViewProductMovementReport' },
      { path: '/executive-sales-intelligence/warehouse-product-flow-analysis', title: 'menu.warehouseProductFlowAnalysis', accessKey: 'canViewWarehouseProductFlowAnalysis' },
      { path: '/executive-sales-intelligence/purchase-sales-analysis', title: 'menu.purchaseSalesAnalysis', accessKey: 'canViewPurchaseSalesAnalysis' },
      { path: '/executive-sales-intelligence/local-product-sales-analysis', title: 'menu.localProductSalesAnalysis', accessKey: 'canViewLocalProductSalesAnalysis' },
      { path: '/executive-sales-intelligence/purchase-amount-dashboard', title: 'menu.purchaseAmountDashboard', accessKey: 'canViewPurchaseAmountDashboard' },
    ],
  },
  {
    path: '/pos-admin',
    title: 'menu.posAdmin',
    children: [
      { path: '/pos-admin/suppliers', title: 'menu.suppliers', accessKey: 'canViewAustralianSuppliers' },
      {
        path: '/pos-admin/products-pricing',
        title: 'menu.groupProductsPricing',
        children: [
          { path: '/pos-admin/products', title: 'menu.productManagement', accessKey: 'canViewPosProducts' },
          { path: '/pos-admin/store-product-price', title: 'menu.storeProductPrice', accessKey: 'canManageStoreProducts' },
          { path: '/pos-admin/pricing-strategies', title: 'menu.pricingStrategies', accessKey: 'canManagePricing' },
          { path: '/pos-admin/promotions', title: 'menu.promotions', accessKey: 'canManagePromotions' },
        ],
      },
      {
        path: '/pos-admin/settlement-cash',
        title: 'menu.groupSettlementCash',
        children: [
          { path: '/pos-admin/daily-closes', title: 'menu.dailyCloses', accessKey: 'canViewDailyCloseRecords' },
          { path: '/pos-admin/linkly-settlements', title: 'menu.linklySettlements', accessKey: 'isAdmin' },
          { path: '/pos-admin/store-cash', title: 'menu.storeCash', accessKey: 'canViewStoreCash' },
        ],
      },
      { path: '/pos-admin/advertisements', title: 'menu.advertisements', accessKey: 'canManageAdvertisements' },
      {
        path: '/pos-admin/attendance',
        title: 'menu.scheduleAttendance',
        children: [
          { path: '/pos-admin/schedule-attendance', title: 'menu.scheduleAttendance', accessKey: 'canViewAttendanceSchedule' },
          { path: '/pos-admin/attendance-review', title: 'menu.attendanceReview', accessKey: 'canReviewAttendance' },
        ],
      },
      { path: '/pos-admin/operation-logs', title: 'menu.operationLogs', accessKey: 'canViewEmployeeOperationLogs' },
      // 与后端 NavigationService 一致：放在员工操作日志之后。
      { path: '/pos-admin/store-traffic', title: 'menu.storeTraffic', accessKey: 'canViewStoreTraffic' },
      { path: '/pos-admin/seasonal-card-stats', title: 'menu.seasonalCardStats', accessKey: 'canViewSeasonalCardStats' },
      { path: '/pos-admin/sales-orders', title: 'menu.salesOrders', accessKey: 'canReadOrder' },
      { path: '/pos-admin/local-supplier-invoices', title: 'menu.localSupplierInvoices', accessKey: 'canManageLocalPurchase' },
      { path: '/pos-admin/store-inventory', title: 'menu.storeInventory', accessKey: 'canViewStoreInventory' },
      { path: '/pos-admin/store-reorder', title: 'menu.storeReorder', accessKey: 'canViewStoreReorder' },
      { path: '/packing', title: 'menu.storePacking', accessKey: 'canUseStorePacking' },
    ],
  },
]

/** 自带后台入口规则（见 webPortalAccess 的 ADMIN_ENTRY_RULES）的独立页面：从菜单授予时不连带授予工作台。 */
const SELF_ENTRY_MENU_PATHS = new Set(['/pos-admin/store-cash', '/pos-admin/store-inventory', '/pos-admin/store-reorder', '/pos-admin/planograms', '/packing', '/warehouse/packing', '/warehouse/store-allocation', '/system/pos-settings'])

const warehouseStaffVisibleMenuPaths = new Set([
  '/warehouse',
  '/warehouse/store-orders',
  // 仓库打包：仓库员工在总仓装箱用，放在仓库组里。
  '/warehouse/packing',
  // 分店打包：仓库员工一般没有；单独授了 StorePacking.Use 时仍在「收银管理」组下，组里其他页面不对仓库员工开放。
  '/pos-admin',
  '/packing',
])

function isWarehouseStaffNavigationLimited(access: AccessControl) {
  return (
    access.isWarehouseStaff &&
    !access.isAdmin &&
    !access.isWarehouseManager &&
    (access.hasRole('WarehouseStaff') || access.hasRole('仓库员工'))
  )
}

function canAccessRoute(route: WebMenuPreviewRoute, access: AccessControl) {
  const accessKey = route.accessKey
  if (!accessKey) {
    return true
  }
  return access[accessKey] === true
}

function buildAddPermissionCodes(
  route: WebMenuPreviewRoute,
  permissionCodes: string[],
  explicitPermissionCodeSet: Set<string>,
): string[] {
  if (!route.accessKey || !permissionCodes.length) {
    return []
  }

  // 中文注释：菜单添加只补最小可见权限，避免只读入口把角色提升成管理权限。
  const primaryPermissionCode = permissionCodes[0]
  const nextCodes = [primaryPermissionCode]
  // 销售看板的单页权限、现金管理页权限已包含后台入口能力，不连带授予工作台
  // （给店长开现金管理不应顺带开放全公司数据看板）。
  if (route.path !== '/dashboard' && !route.path.startsWith('/executive-sales-intelligence/') &&
    !SELF_ENTRY_MENU_PATHS.has(route.path) &&
    !explicitPermissionCodeSet.has(P.Dashboard.View)) {
    nextCodes.push(P.Dashboard.View)
  }

  return nextCodes
}

function buildPreviewNodes(
  routes: WebMenuPreviewRoute[],
  access: AccessControl,
  t: WebMenuPreviewTranslate,
  options: BuildWebRoleMenuPreviewOptions,
): WebMenuPreviewNode[] {
  const explicitPermissionCodeSet = new Set(options.explicitPermissionCodes ?? [])
  const limitWarehouseStaffNavigation = isWarehouseStaffNavigationLimited(access)

  return routes.flatMap((route) => {
    if (limitWarehouseStaffNavigation && !warehouseStaffVisibleMenuPaths.has(route.path) &&
      route.path !== '/executive-sales-intelligence' && !route.path.startsWith('/executive-sales-intelligence/')) {
      return []
    }

    const children = route.children ? buildPreviewNodes(route.children, access, t, options) : undefined
    const hasChildren = Boolean(children?.length)
    const hasSelfAccess = canAccessRoute(route, access)
    const hasVisibleChildren = Boolean(children?.some((child) => child.visible))
    const visible = route.children ? hasVisibleChildren : hasSelfAccess

    if (!options.includeHidden && !visible) {
      return []
    }

    if (options.includeHidden && !hasSelfAccess && !hasChildren && !route.accessKey) {
      return []
    }

    const permissionCodes = route.accessKey ? getAccessKeyPermissionCodes(route.accessKey) : []
    const addPermissionCodes = buildAddPermissionCodes(route, permissionCodes, explicitPermissionCodeSet)
    const removePermissionCodes = permissionCodes
    const isEditableRoute = permissionCodes.length > 0
    const isReadOnly = Boolean(options.readOnly)

    const node: WebMenuPreviewNode = {
      key: route.path,
      title: t(route.title, route.title),
      path: route.path,
      permissionCodes,
      visible,
      edit: {
        canAdd: !visible && isEditableRoute && !isReadOnly,
        canRemove: hasSelfAccess && isEditableRoute && !isReadOnly,
        isReadOnly,
        isFixed: false,
        addPermissionCodes,
        removePermissionCodes,
        reason: isReadOnly ? 'read-only' : (!isEditableRoute ? 'group' : undefined),
      },
    }
    if (route.accessKey) {
      node.accessKey = route.accessKey
    }
    if (children?.length) {
      node.children = children
    }
    return [node]
  })
}

export function getAccessKeyPermissionCodes(accessKey: keyof AccessControl): string[] {
  return accessKeyPermissionMap[accessKey] ?? []
}

export function buildWebRoleMenuPreview(
  access: AccessControl,
  t: WebMenuPreviewTranslate,
  options: BuildWebRoleMenuPreviewOptions = {},
): WebMenuPreviewNode[] {
  return buildPreviewNodes(webMenuPreviewRoutes, access, t, options)
}

export function filterWebMenuNodesByVisibility(
  nodes: WebMenuPreviewNode[],
  filter: WebMenuVisibilityFilter,
): WebMenuPreviewNode[] {
  if (filter === 'all') {
    return nodes
  }

  const expectedVisible = filter === 'visible'

  return nodes.flatMap((node) => {
    const children = node.children ? filterWebMenuNodesByVisibility(node.children, filter) : undefined
    if (node.visible !== expectedVisible && !children?.length) {
      return []
    }

    const { children: _children, ...nodeWithoutChildren } = node
    const nextNode: WebMenuPreviewNode = { ...nodeWithoutChildren }
    if (children?.length) {
      nextNode.children = children
    }
    return [nextNode]
  })
}
