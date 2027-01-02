import type { AccessControl } from '../types/auth'
import { P } from '../types/permissions'

type WebPortalAccess = Pick<
  AccessControl,
  | 'isAdmin'
  | 'onlyOrder'
  | 'canAccessDashboard'
  | 'canAccessOrderFront'
  | 'canViewShopBatchProductSales'
  | 'canManageWarehouse'
  | 'canManageWarehouseOrders'
  | 'canManageStoreOrderImportPriceVariance'
  | 'canViewContainers'
  | 'canViewProductMovementReport'
  | 'canManageLocalPurchase'
  | 'canEditLocalPurchase'
  | 'canManageSystemSettings'
  | 'canViewAppDownloads'
  | 'canManageStoreMailboxes'
  | 'canViewPerformanceBaseline'
  | 'canViewOperationAudits'
  | 'canViewDeviceRegistration'
  | 'canManageSupplierPreorders'
  | 'canOrderSupplierPreorders'
  | 'hasPermission'
>

export const WEB_NO_ACCESS_PATH = '/web-access-denied'

type AdminEntryRule = {
  defaultPath: string
  targetPrefixes: readonly string[]
  canAccess: (access: BackendNavigationAccess) => boolean
}

// 前台货号销量权限只影响订货前台，不参与后台入口判定。
export type BackendNavigationAccess = Omit<WebPortalAccess, 'canAccessOrderFront' | 'onlyOrder' | 'canViewShopBatchProductSales'>

// 与后端 NavigationService.HasBackendNavigationAccess 的权限集合保持同一入口语义。
const ADMIN_ENTRY_RULES: readonly AdminEntryRule[] = [
  {
    defaultPath: '/dashboard',
    targetPrefixes: ['/dashboard'],
    canAccess: (access) => access.canAccessDashboard,
  },
  {
    defaultPath: '/warehouse/store-orders',
    targetPrefixes: [
      '/warehouse/store-orders',
      '/warehouse/preorders',
      '/warehouse/store-order',
    ],
    canAccess: (access) => access.canManageWarehouseOrders,
  },
  {
    defaultPath: '/warehouse/store-order-import-price-variance',
    targetPrefixes: ['/warehouse/store-order-import-price-variance'],
    canAccess: (access) => access.canManageStoreOrderImportPriceVariance,
  },
  {
    defaultPath: '/warehouse/store-orders',
    // 旧 Warehouse.Manage 只覆盖其实际派生的仓库业务页，不能绕过价差或货柜叶子权限。
    targetPrefixes: [
      '/warehouse/products',
      '/warehouse/categories',
      '/warehouse/locations',
      '/warehouse/product-grade-management',
    ],
    canAccess: (access) => access.canManageWarehouse,
  },
  {
    defaultPath: '/warehouse/containers',
    targetPrefixes: [
      '/warehouse/containers',
      '/warehouse/container/detail',
      '/warehouse/container/allocation-sales',
    ],
    canAccess: (access) => access.canViewContainers,
  },
  // 每个销售页面独立授权；仅有单页权限时，登录后直接落到该页。
  // 进货销量分析合并了批量货号销量与分店进货销量分析：任一标签权限即可落地，
  // 两个旧地址仍视为本页入口，由路由重定向到对应标签后再按权限选标签。
  ...([
    ['overview', [P.SalesDashboard.SalesDataView]],
    ['sales-detail-v2', [P.SalesDashboard.SalesDetailView]],
    ['compact-sales-board', [P.SalesDashboard.CompactBoardView]],
    ['monthly-daily-sales-download', [P.SalesDashboard.MonthlyDailySalesDownloadView]],
    ['holiday-sales-report', [P.SalesDashboard.HolidaySalesReportView]],
    ['product-movement-report', [P.SalesDashboard.ProductMovementView]],
    [
      'purchase-sales-analysis',
      [P.SalesDashboard.BatchProductSalesView, P.SalesDashboard.LocalSupplierPurchaseSalesView],
      ['batch-product-sales-analysis', 'local-supplier-purchase-sales-analysis'],
    ],
    ['warehouse-product-flow-analysis', [P.SalesDashboard.WarehouseFlowView], ['product-sales-analysis']],
    ['local-product-sales-analysis', [P.SalesDashboard.LocalProductAnalysisView]],
    ['purchase-amount-dashboard', [P.SalesDashboard.PurchaseAmountView]],
  ] as [string, string[], string[]?][]).map(([path, permissions, legacyPaths = []]) => ({
    defaultPath: `/executive-sales-intelligence/${path}`,
    targetPrefixes: [path, ...legacyPaths].map((item) => `/executive-sales-intelligence/${item}`),
    canAccess: (access: BackendNavigationAccess) => permissions.some((permission) => access.hasPermission(permission)),
  })),
  {
    defaultPath: '/pos-admin/local-supplier-invoices',
    targetPrefixes: [
      '/pos-admin/local-supplier-invoices',
      '/pos-admin/invoice-detail',
    ],
    canAccess: (access) => access.canManageLocalPurchase,
  },
  {
    defaultPath: '/system/invoice-email-settings',
    targetPrefixes: [
      '/system/invoice-email-settings',
      '/system/payment-terminal-settings',
      '/system/emergency-login-keys',
      // 合并页菜单地址：打开后落到第一个有权限的标签。
      '/system/payments-invoices',
      '/system/devices',
    ],
    canAccess: (access) => access.canManageSystemSettings,
  },
  {
    defaultPath: '/system/store-mailboxes',
    targetPrefixes: ['/system/store-mailboxes'],
    canAccess: (access) => access.canManageStoreMailboxes,
  },
  {
    defaultPath: '/system/app-downloads',
    targetPrefixes: ['/system/app-downloads', '/system/wpf-versions'],
    canAccess: (access) => access.canViewAppDownloads,
  },
  {
    defaultPath: '/system/device-registration',
    targetPrefixes: ['/system/device-registration', '/system/device-agent', '/system/devices'],
    canAccess: (access) => access.canViewDeviceRegistration,
  },
  {
    // 员工操作日志合并页：新收银或老收银任一查看权限；旧老系统地址重定向到这里。
    defaultPath: '/pos-admin/operation-logs',
    targetPrefixes: ['/pos-admin/operation-logs', '/pos-admin/legacy-employee-logs'],
    canAccess: (access) => access.canViewOperationAudits || access.hasPermission(P.LegacyEmployeeLogs.View),
  },
  {
    // 日结记录：独立权限码，只有它的账号也要能进入后台；放在既有入口之后，组合权限用户继续沿用原默认入口。
    defaultPath: '/pos-admin/daily-closes',
    targetPrefixes: ['/pos-admin/daily-closes', '/pos-admin/settlement-cash'],
    canAccess: (access) => access.hasPermission(P.DailyCloseRecords.View),
  },
  {
    // 供应商节日预订单：只有下单入口或管理权限的账号（店长、采购）也能进后台；放在既有入口之后，组合权限用户沿用原默认入口。
    defaultPath: '/supplier-preorder-ordering',
    targetPrefixes: ['/supplier-preorder-ordering', '/supplier-preorders'],
    canAccess: (access) => access.canOrderSupplierPreorders || access.canManageSupplierPreorders,
  },
  {
    // 分店现金管理：只有 Cash.Overview.View 的店长 / 财务登录后直接落到现金管理页。
    // 放在既有入口之后，已有其他后台权限的组合用户继续沿用原默认入口。
    defaultPath: '/pos-admin/store-cash',
    targetPrefixes: ['/pos-admin/store-cash', '/pos-admin/settlement-cash'],
    canAccess: (access) => access.hasPermission(P.Cash.OverviewView),
  },
  {
    // 节日贺卡分店填报统计：只有 ViewAllStores 的总部账号也要能进入后台；放在既有入口之后，组合权限用户沿用原默认入口。
    defaultPath: '/pos-admin/seasonal-card-stats',
    targetPrefixes: ['/pos-admin/seasonal-card-stats'],
    canAccess: (access) => access.hasPermission(P.SeasonalCards.Remaining.ViewAllStores),
  },
  {
    // 收银端设置：只有 PosSettings.View / Manage 的账号也要能进入后台；放在既有入口之后，组合权限用户沿用原默认入口。
    defaultPath: '/system/pos-settings',
    targetPrefixes: ['/system/pos-settings'],
    canAccess: (access) => access.hasPermission(P.PosSettings.View) || access.hasPermission(P.PosSettings.Manage),
  },
  {
    // 人脸抓拍摄像机管理：只有该独立权限的账号也要能进入后台；放在既有入口之后，组合权限用户沿用原默认入口。
    defaultPath: '/system/face-cameras',
    targetPrefixes: ['/system/face-cameras', '/system/face-recognition'],
    canAccess: (access) => access.hasPermission(P.FaceCapture.CamerasManage),
  },
  {
    // MYOB 对接：只有 Myob.Connection.Manage / Myob.Employee.Bind / 编辑工资 之一的账号也要能进入后台；放在既有入口之后，组合权限用户沿用原默认入口。
    defaultPath: '/pos-admin/myob',
    targetPrefixes: ['/pos-admin/myob', '/pos-admin/payroll'],
    canAccess: (access) =>
      access.hasPermission(P.Myob.ConnectionManage) ||
      access.hasPermission(P.Myob.EmployeeBind) ||
      access.hasPermission(P.Attendance.PayrollEdit),
  },
  {
    // 工资单（「工时与工资」页面的页签）：只有 Myob.Payslip.* 之一的账号也要能进入后台；放在 MYOB 入口之后，组合权限用户沿用原默认入口。
    defaultPath: '/pos-admin/payslips',
    targetPrefixes: ['/pos-admin/payslips', '/pos-admin/payroll'],
    canAccess: (access) =>
      access.hasPermission(P.Myob.PayslipViewManagedStore) || access.hasPermission(P.Myob.PayslipViewAllStores),
  },
  {
    // 商品陈列图（「仓库管理」下的独立菜单项，地址仍是 /pos-admin/planograms）：只有 Planogram.* 之一的账号也要能进入后台；
    // 放在 MYOB / 工资单入口之后，组合权限用户沿用原默认入口。它已不是「商品与价格」合并页的页签，所以不再放行合并页地址。
    // 后端 Permissions 的 Manage ⊇ Edit ⊇ View 在登录时已展开，这里三个码都判一次，只拿到精确码时也不漏。
    defaultPath: '/pos-admin/planograms',
    targetPrefixes: ['/pos-admin/planograms'],
    canAccess: (access) =>
      access.hasPermission(P.Planogram.View) ||
      access.hasPermission(P.Planogram.Edit) ||
      access.hasPermission(P.Planogram.Manage),
  },
  {
    // 人脸比对：只有 FaceMatch.* 权限之一的账号也要能进入后台；放在摄像机管理之后，组合权限用户沿用原默认入口。
    defaultPath: '/system/face-match',
    targetPrefixes: ['/system/face-match', '/system/face-recognition'],
    canAccess: (access) =>
      access.hasPermission(P.FaceMatch.Manage) ||
      access.hasPermission(P.FaceMatch.Settings.Manage) ||
      access.hasPermission(P.FaceMatch.Unwelcome.Manage) ||
      access.hasPermission(P.FaceMatch.Unwelcome.Approve) ||
      access.hasPermission(P.FaceMatch.Unwelcome.Review) ||
      access.hasPermission(P.FaceMatch.Unwelcome.Hits.View) ||
      access.hasPermission(P.FaceMatch.Unwelcome.Notify),
  },
  {
    // 分店客流统计：只有 StoreTraffic.View 的账号（原来靠 FaceMatch.Traffic.View 进人脸比对页看客流）也要能进入后台；
    // 放在人脸比对之后，组合权限用户（例如店长）沿用原默认入口。
    defaultPath: '/pos-admin/store-traffic',
    targetPrefixes: ['/pos-admin/store-traffic'],
    canAccess: (access) => access.hasPermission(P.StoreTraffic.View),
  },
  {
    // 仓库打包：只有 Warehouse.Packing 的账号也要能进入后台；管理仓库 / 管理仓库订货按后端别名自动具备。
    // 放在既有入口之后，组合权限用户沿用原默认入口（例如管理订货仍落到分店订货）。
    defaultPath: '/warehouse/packing',
    targetPrefixes: ['/warehouse/packing'],
    canAccess: (access) => access.hasPermission(P.Warehouse.Packing) || access.canManageWarehouseOrders,
  },
  {
    // 分店打包：只有 StorePacking.Use 的店员也要能进入后台。
    defaultPath: '/packing',
    targetPrefixes: ['/packing'],
    canAccess: (access) => access.hasPermission(P.StorePacking.Use),
  },
  {
    // 放在既有入口之后，组合权限用户继续沿用原默认入口。
    defaultPath: '/system/performance-baseline',
    targetPrefixes: ['/system/performance-baseline', '/system/monitoring'],
    canAccess: (access) => access.canViewPerformanceBaseline,
  },
  {
    // 分店库存：放在最后，已有其他后台入口的账号（店长等）登录后照旧落到原来的页面。
    defaultPath: '/pos-admin/store-inventory',
    targetPrefixes: ['/pos-admin/store-inventory'],
    canAccess: (access) => access.hasPermission(P.Inventory.View) || access.hasPermission(P.Inventory.Manage),
  },
  {
    // 仓库配货：只有 Warehouse.StoreAllocation 的总部账号也要能进入后台；放在最后，已有其他入口的账号登录后照旧落到原来的页面。
    defaultPath: '/warehouse/store-allocation',
    targetPrefixes: ['/warehouse/store-allocation'],
    canAccess: (access) => access.hasPermission(P.Warehouse.StoreAllocation),
  },
  {
    // 供应商订货推荐：同样放在最后，已有其他后台入口的账号登录后照旧落到原来的页面。
    defaultPath: '/pos-admin/store-reorder',
    targetPrefixes: ['/pos-admin/store-reorder'],
    canAccess: (access) => access.hasPermission(P.Inventory.Reorder) || access.hasPermission(P.Inventory.Manage),
  },
]

function matchesRoutePrefix(target: string, prefix: string) {
  return (
    target === prefix ||
    target.startsWith(`${prefix}/`) ||
    target.startsWith(`${prefix}?`) ||
    target.startsWith(`${prefix}#`)
  )
}

export function hasBackendNavigationAccess(access: BackendNavigationAccess) {
  return access.isAdmin || ADMIN_ENTRY_RULES.some((rule) => rule.canAccess(access))
}

export function getDefaultWebPath(access: WebPortalAccess) {
  if (access.onlyOrder) {
    return '/shop'
  }
  const adminEntry = ADMIN_ENTRY_RULES.find((rule) => rule.canAccess(access))
  if (adminEntry) {
    return adminEntry.defaultPath
  }
  if (access.canAccessOrderFront) {
    return '/shop'
  }
  return WEB_NO_ACCESS_PATH
}

export function resolveAuthorizedWebTarget(target: string | null | undefined, access: WebPortalAccess) {
  if (!target || !target.startsWith('/') || target.startsWith('//') || target === '/login') {
    return undefined
  }
  // 旧货号销量地址（现重定向到进货销量分析的「粘贴数据查看」标签）需单独授权；未授权时不保留历史地址，由默认落点（纯订货角色为 /shop）接管。
  if (target.startsWith('/shop/batch-product-sales')) {
    return access.canAccessOrderFront && access.canViewShopBatchProductSales ? target : undefined
  }
  // 纯订货角色不保留任何后台历史地址，只允许回到订货前台及其现有子路由。
  if (access.onlyOrder) {
    return /^\/shop(?:\/|[?#]|$)/.test(target) ? target : '/shop'
  }
  if (target === '/') {
    return target
  }
  if (target === WEB_NO_ACCESS_PATH) {
    return !hasBackendNavigationAccess(access) && !access.canAccessOrderFront ? target : undefined
  }
  if (/^\/shop(?:\/|[?#]|$)/.test(target)) {
    return access.canAccessOrderFront ? target : undefined
  }

  // 编辑页与只读详情共用进货单路径前缀，必须在父级查看权限匹配前单独核验编辑权限。
  if (/^\/pos-admin\/local-supplier-invoices\/[^/?#]+\/?(?:[?#]|$)/.test(target)) {
    return access.canEditLocalPurchase ? target : undefined
  }

  // 后台壳只负责放行入口，具体重定向目标仍按对应叶子权限核验。
  const authorizedRule = ADMIN_ENTRY_RULES.find(
    (rule) =>
      rule.canAccess(access) &&
      rule.targetPrefixes.some((prefix) => matchesRoutePrefix(target, prefix)),
  )
  if (authorizedRule) {
    return target
  }
  return access.isAdmin ? target : undefined
}
