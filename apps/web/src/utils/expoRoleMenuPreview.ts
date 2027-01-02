import type { AccessControl } from '../types/auth'
import { P } from '../types/permissions'

// 后端 Permissions.PosTerminal.SpecialProducts.Manage；Web 的 P 常量里没有收银端权限码，这里只为菜单预览单独声明。
const SPECIAL_PRODUCTS_MANAGE = 'Permissions.PosTerminal.SpecialProducts.Manage'

export type ExpoAppMenuTranslate = (key: string, fallback?: string) => string

export interface ExpoAppMenuDefinition {
  routeName: string
  titleKey: string
  icon: string
  permissionCodes: string[]
  order: number
  zhTitle: string
  enTitle: string
  fixed?: boolean
  requireAdmin?: boolean
}

export interface ExpoAppVisibleRoute extends ExpoAppMenuDefinition {
  path: string
  visible: boolean
  anyPermission: boolean
  readOnly: boolean
  locked: boolean
  inherited: boolean
  direct: boolean
  roleSources: string[]
  canAdd: boolean
  canRemove: boolean
  addPermissionCodes: string[]
  removePermissionCodes: string[]
}

export type ExpoAppDisplayTab =
  | {
      type: 'route'
      key: string
      route: ExpoAppVisibleRoute
    }
  | {
      type: 'store'
      key: 'store'
      zhTitle: string
      enTitle: string
      children: ExpoAppVisibleRoute[]
    }

export interface ExpoRoleMenuPreview {
  visibleRoutes: ExpoAppVisibleRoute[]
  allRoutes: ExpoAppVisibleRoute[]
  displayTabs: ExpoAppDisplayTab[]
  storeChildren: ExpoAppVisibleRoute[]
}

export type ExpoMenuVisibilityFilter = 'all' | 'visible' | 'hidden'

interface BuildExpoRoleMenuPreviewOptions {
  explicitPermissionCodes?: string[]
  readOnly?: boolean
}

export interface ExpoMenuInheritedSource {
  roleName: string
  permissionCodes: string[]
}

export interface BuildExpoUserMenuPreviewOptions {
  inheritedPermissionCodes: string[]
  directPermissionCodes: string[]
  assignablePermissionCodes: string[]
  inheritedSources?: ExpoMenuInheritedSource[]
  isSuperAdmin?: boolean
  implicitAllPermissions?: boolean
  readOnly?: boolean
}

export interface ExpoMenuPermissionMutationOptions {
  directPermissionCodes: string[]
  route: ExpoAppVisibleRoute
  assignablePermissionCodes: string[]
}

const MAX_VISIBLE_TABS = 4

const STORE_ROUTE_NAMES = new Set([
  'home',
  'orders',
  'cart',
  'supplier-assistant',
  'product-query',
  'price-updates',
  'product-insights',
  'seasonal-product-insights',
  'local-supplier-invoices',
  'store-inventory',
  'store-reorder',
  'installment-orders',
  'store-vouchers',
  'store-cash',
  'seasonal-cards',
])

const ATTENDANCE_MANAGEMENT_PERMISSION_CODES = [
  P.Attendance.ScheduleViewStore,
  P.Attendance.ScheduleEditManagedStore,
  P.Attendance.AvailabilityViewManagedStore,
  P.Attendance.PunchViewManagedStore,
  P.Attendance.ApprovalViewManagedStore,
  P.Attendance.ApprovalReviewManagedStore,
  P.Attendance.HolidayViewStore,
  P.Attendance.HolidayEditManagedStore,
  P.Attendance.LeaveViewManagedStore,
  P.Attendance.LeaveReviewManagedStore,
  P.Attendance.SettingsEdit,
  P.Attendance.AdminView,
]

interface PermissionAliasGroup {
  canonicalCode: string
  aliasCodes: readonly string[]
  // 单向别名：持有别名码即满足 canonicalCode，反过来不成立（如 Users.View ⊇ Users.ViewStoreStaff，店长只有后者看不到「用户管理」）。
  oneWay?: boolean
}

const PERMISSION_ALIAS_GROUPS: readonly PermissionAliasGroup[] = [
  {
    canonicalCode: P.LocalPurchase.View,
    aliasCodes: ['LocalInvocie.View'],
  },
  {
    canonicalCode: P.Reports.ProductMovementView,
    aliasCodes: [P.Reports.View],
  },
  {
    canonicalCode: P.Warehouse.ManageProducts,
    aliasCodes: [P.Warehouse.Manage],
  },
  {
    canonicalCode: P.Users.ViewStoreStaff,
    aliasCodes: [P.Users.View],
    oneWay: true,
  },
  {
    // 能改库存设置的（Inventory.Manage）自动具备订货推荐的权限，和后端 Permissions 里的隐含关系一致；反过来不成立。
    canonicalCode: P.Inventory.Reorder,
    aliasCodes: [P.Inventory.Manage],
    oneWay: true,
  },
]

const permissionAliasMap = new Map<string, string[]>()

PERMISSION_ALIAS_GROUPS.forEach(({ canonicalCode, aliasCodes, oneWay }) => {
  const equivalentCodes = [canonicalCode, ...aliasCodes]
  // 单向别名只给 canonicalCode 登记：声明 Users.View 的「用户管理」路由不会因此接受 ViewStoreStaff。
  const lookupCodes = oneWay ? [canonicalCode] : equivalentCodes
  lookupCodes.forEach((permissionCode) => {
    permissionAliasMap.set(permissionCode.toLowerCase(), equivalentCodes)
  })
})

const TAB_PATHS: Record<string, string> = {
  home: '/(shell)/home',
  orders: '/(shell)/orders',
  'sales-orders': '/(shell)/sales-orders',
  cart: '/(shell)/cart',
  'supplier-assistant': '/(shell)/supplier-assistant',
  warehouse: '/(shell)/warehouse',
  containers: '/(shell)/containers',
  'container-new-products': '/(shell)/container-new-products',
  'warehouse-picking': '/(shell)/warehouse-picking',
  'warehouse-packing': '/(shell)/warehouse-packing',
  packing: '/(shell)/packing',
  'domestic-purchase': '/(shell)/domestic-purchase',
  'local-supplier-invoices': '/(shell)/local-supplier-invoices',
  'store-inventory': '/(shell)/store-inventory',
  'store-reorder': '/(shell)/store-reorder',
  'installment-orders': '/(shell)/installment-orders',
  advertisements: '/(shell)/advertisements',
  promotions: '/(shell)/promotions',
  reports: '/(shell)/reports',
  'traffic-stats': '/(shell)/traffic-stats',
  'store-vouchers': '/(shell)/store-vouchers',
  'store-cash': '/(shell)/store-cash',
  'pos-settings': '/(shell)/pos-settings',
  'pos-messages': '/(shell)/pos-messages',
  mail: '/(shell)/mail',
  'seasonal-cards': '/(shell)/seasonal-cards',
  'attendance-personal': '/(shell)/attendance-personal',
  chat: '/(shell)/chat',
  'attendance-management': '/(shell)/attendance-management',
  'attendance-hours': '/(shell)/attendance-hours',
  payslips: '/(shell)/payslips',
  'product-query': '/(shell)/product-query',
  'price-updates': '/(shell)/price-updates',
  'pricing-strategies': '/(shell)/pricing-strategies',
  'special-product-categories': '/(shell)/special-product-categories',
  'product-insights': '/(shell)/product-insights',
  'warehouse-product-insights': '/(shell)/warehouse-product-insights',
  'seasonal-product-insights': '/(shell)/seasonal-product-insights',
  users: '/(shell)/users',
  'legacy-employee-logs': '/(shell)/legacy-employee-logs',
  'daily-closes': '/(shell)/daily-closes',
  'user-admin': '/(shell)/user-admin',
  'cash-register-users': '/(shell)/cash-register-users',
  roles: '/(shell)/roles',
  permissions: '/(shell)/permissions',
  'employee-profile': '/(shell)/employee-profile',
  'employee-profile-review': '/(shell)/employee-profile-review',
  'face-hub': '/(shell)/face-hub',
  'face-unwelcome': '/(shell)/face-unwelcome',
  'face-match-settings': '/(shell)/face-match-settings',
  'face-capture-results': '/(shell)/face-capture-results',
  notifications: '/(shell)/notifications',
  'device-management': '/(shell)/device-management',
  'device-agent': '/(shell)/device-agent',
  'app-install': '/(shell)/app-install',
  'app-downloads': '/(shell)/app-downloads',
  'wpf-versions': '/(shell)/wpf-versions',
  settings: '/(shell)/settings',
}

const ROUTE_LABELS: Record<string, Pick<ExpoAppMenuDefinition, 'zhTitle' | 'enTitle'>> = {
  home: { zhTitle: '商品', enTitle: 'Home' },
  orders: { zhTitle: '订单', enTitle: 'Orders' },
  'sales-orders': { zhTitle: '销售订单', enTitle: 'Sales Records' },
  cart: { zhTitle: '购物车', enTitle: 'Cart' },
  'supplier-assistant': { zhTitle: '订货助手', enTitle: 'Ordering assistant' },
  warehouse: { zhTitle: '商品和货位管理', enTitle: 'Products & Locations' },
  containers: { zhTitle: '货柜管理', enTitle: 'Containers' },
  'container-new-products': { zhTitle: 'HB新品', enTitle: 'HB new arrivals' },
  'warehouse-picking': { zhTitle: '订单拣货', enTitle: 'Order picking' },
  'warehouse-packing': { zhTitle: '仓库打包', enTitle: 'Warehouse packing' },
  packing: { zhTitle: '分店打包', enTitle: 'Store packing' },
  'domestic-purchase': { zhTitle: '中国采购', enTitle: 'China Purchase' },
  'local-supplier-invoices': { zhTitle: '澳洲进货', enTitle: 'AU Invoices' },
  'store-inventory': { zhTitle: '库存管理', enTitle: 'Store Stock' },
  'store-reorder': { zhTitle: '订货推荐', enTitle: 'Reorder suggestions' },
  advertisements: { zhTitle: '广告', enTitle: 'Advertisements' },
  promotions: { zhTitle: '促销', enTitle: 'Promotions' },
  reports: { zhTitle: '报表', enTitle: 'Reports' },
  'traffic-stats': { zhTitle: '分店客流', enTitle: 'Store traffic' },
  'installment-orders': { zhTitle: '分期订单', enTitle: 'Lay-bys' },
  'store-vouchers': { zhTitle: '门店代金券', enTitle: 'Vouchers' },
  'store-cash': { zhTitle: '现金', enTitle: 'Cash' },
  'pos-settings': { zhTitle: '收银端设置', enTitle: 'POS Settings' },
  'pos-messages': { zhTitle: '收银屏消息', enTitle: 'POS Screen Messages' },
  mail: { zhTitle: '邮件', enTitle: 'Mail' },
  'seasonal-cards': { zhTitle: '节日贺卡', enTitle: 'Seasonal Cards' },
  'attendance-personal': { zhTitle: '考勤', enTitle: 'Attendance' },
  chat: { zhTitle: '群聊', enTitle: 'Group chat' },
  'attendance-management': { zhTitle: '考勤管理', enTitle: 'Attendance Management' },
  'attendance-hours': { zhTitle: '工时统计', enTitle: 'Staff hours' },
  payslips: { zhTitle: '工资单', enTitle: 'Payslips' },
  'product-query': { zhTitle: '商品维护', enTitle: 'Products' },
  'price-updates': { zhTitle: '价格和标签', enTitle: 'Prices & labels' },
  'pricing-strategies': { zhTitle: '自动价格策略', enTitle: 'Pricing rules' },
  'special-product-categories': { zhTitle: '特殊商品分类', enTitle: 'Special product categories' },
  'product-insights': { zhTitle: '商品进销', enTitle: 'Product Insights' },
  'warehouse-product-insights': { zhTitle: '仓库商品进销', enTitle: 'Warehouse Insights' },
  'seasonal-product-insights': { zhTitle: '季节商品查询', enTitle: 'Seasonal Products' },
  users: { zhTitle: '用户', enTitle: 'Users' },
  'legacy-employee-logs': { zhTitle: '员工操作日志', enTitle: 'Employee Operation Logs' },
  'daily-closes': { zhTitle: '日结记录', enTitle: 'Daily Closes' },
  'user-admin': { zhTitle: '用户管理', enTitle: 'User Management' },
  'cash-register-users': { zhTitle: '收银用户条码', enTitle: 'Cashier Barcodes' },
  roles: { zhTitle: '角色管理', enTitle: 'Role Management' },
  permissions: { zhTitle: '权限管理', enTitle: 'Permission Management' },
  'employee-profile': { zhTitle: '员工', enTitle: 'Employee' },
  'employee-profile-review': { zhTitle: '员工资料审核', enTitle: 'Employee Profile Review' },
  'face-hub': { zhTitle: '人脸比对', enTitle: 'Face match' },
  'face-unwelcome': { zhTitle: '不受欢迎名单', enTitle: 'Unwelcome list' },
  'face-match-settings': { zhTitle: '人脸比对设置', enTitle: 'Face match settings' },
  'face-capture-results': { zhTitle: '抓拍与比对', enTitle: 'Captures & matches' },
  notifications: { zhTitle: '通知', enTitle: 'Notifications' },
  'device-management': { zhTitle: '设备管理', enTitle: 'Devices' },
  'device-agent': { zhTitle: '设备管家', enTitle: 'Device Agent' },
  'app-install': { zhTitle: 'App 安装', enTitle: 'Install app' },
  'app-downloads': { zhTitle: 'App 下载', enTitle: 'App Downloads' },
  'wpf-versions': { zhTitle: 'WPF 版本管理', enTitle: 'WPF Versions' },
  settings: { zhTitle: '设置', enTitle: 'Settings' },
}

const EXPO_APP_MENU_DEFINITIONS: ExpoAppMenuDefinition[] = [
  {
    routeName: 'home',
    titleKey: 'tabs.home',
    icon: 'home',
    permissionCodes: [P.Orders.Create],
    order: 10,
    ...ROUTE_LABELS.home,
  },
  {
    routeName: 'orders',
    titleKey: 'tabs.orders',
    icon: 'clipboard-list',
    permissionCodes: [
      P.OrderFront.View,
      P.Orders.View,
      P.Warehouse.ManageOrders,
      P.Warehouse.Manage,
    ],
    order: 20,
    ...ROUTE_LABELS.orders,
  },
  {
    routeName: 'sales-orders',
    titleKey: 'tabs.salesOrders',
    icon: 'receipt-text-outline',
    // 与后端 FullAppMenu 一致：移动端销售订单查询使用独立权限。
    permissionCodes: [P.SalesOrders.View],
    order: 21,
    ...ROUTE_LABELS['sales-orders'],
  },
  {
    routeName: 'cart',
    titleKey: 'tabs.cart',
    icon: 'cart-outline',
    permissionCodes: [P.Orders.Create],
    order: 30,
    ...ROUTE_LABELS.cart,
  },
  {
    routeName: 'supplier-assistant',
    titleKey: 'tabs.supplierAssistant',
    icon: 'web',
    // 与后端 FullAppMenu 一致：订货助手只认 OrderFront.View（订货助手接口对非管理员同样要求它）。
    permissionCodes: [P.OrderFront.View],
    order: 31,
    ...ROUTE_LABELS['supplier-assistant'],
  },
  {
    routeName: 'warehouse',
    titleKey: 'tabs.warehouse',
    icon: 'warehouse',
    // 与后端 FullAppMenu 一致：货柜管理拆为独立入口后，商品和货位管理只认 Warehouse.ManageProducts。
    permissionCodes: [P.Warehouse.ManageProducts],
    order: 40,
    ...ROUTE_LABELS.warehouse,
  },
  {
    routeName: 'containers',
    titleKey: 'tabs.containers',
    icon: 'archive-outline',
    permissionCodes: [P.Container.View],
    order: 40,
    ...ROUTE_LABELS.containers,
  },
  {
    routeName: 'container-new-products',
    titleKey: 'tabs.containerNewProducts',
    icon: 'package-variant-closed',
    // 与后端 FullAppMenu 一致：只认移动端新品到店专用权限，后端没有为它配置别名。
    permissionCodes: [P.Container.MobileNewProductsView],
    order: 41,
    ...ROUTE_LABELS['container-new-products'],
  },
  {
    routeName: 'warehouse-picking',
    titleKey: 'tabs.warehousePicking',
    icon: 'clipboard-check-outline',
    // 与后端 FullAppMenu 的 AnyPermissions 一致：拣货专用权限，或管理仓库 / 管理仓库订货任一即可见。
    // 不加入 PERMISSION_ALIAS_GROUPS：那里是双向等价，会让只有拣货权限的人在预览里误显示订单等入口。
    permissionCodes: [P.Warehouse.Picking, P.Warehouse.Manage, P.Warehouse.ManageOrders],
    order: 42,
    ...ROUTE_LABELS['warehouse-picking'],
  },
  {
    routeName: 'warehouse-packing',
    titleKey: 'tabs.warehousePacking',
    icon: 'package-variant',
    // 与后端 FullAppMenu 的 AnyPermissions 一致：仓库打包权限，或管理仓库 / 管理仓库订货任一即可见。
    // 同样不加入 PERMISSION_ALIAS_GROUPS（双向等价会让只有打包权限的人误显示订单等入口）。
    permissionCodes: [P.Warehouse.Packing, P.Warehouse.Manage, P.Warehouse.ManageOrders],
    order: 42,
    ...ROUTE_LABELS['warehouse-packing'],
  },
  {
    routeName: 'packing',
    titleKey: 'tabs.packing',
    icon: 'package-variant',
    // 与后端 FullAppMenu 一致：分店打包只认 StorePacking.Use。
    permissionCodes: [P.StorePacking.Use],
    order: 43,
    ...ROUTE_LABELS.packing,
  },
  {
    routeName: 'domestic-purchase',
    titleKey: 'tabs.domesticPurchase',
    icon: 'shopping-outline',
    permissionCodes: [P.DomesticPurchase.ManageProducts],
    order: 45,
    ...ROUTE_LABELS['domestic-purchase'],
  },
  {
    routeName: 'local-supplier-invoices',
    titleKey: 'tabs.localSupplierInvoices',
    icon: 'receipt-text-outline',
    permissionCodes: [P.LocalPurchase.MobileView, P.LocalPurchase.View],
    order: 46,
    ...ROUTE_LABELS['local-supplier-invoices'],
  },
  {
    routeName: 'store-inventory',
    titleKey: 'tabs.storeInventory',
    icon: 'package-variant-closed-check',
    permissionCodes: [P.Inventory.View],
    order: 46,
    ...ROUTE_LABELS['store-inventory'],
  },
  {
    // 订货推荐：和库存管理一样跟着分店启用库存走，这里只按权限预览。
    routeName: 'store-reorder',
    titleKey: 'tabs.storeReorder',
    icon: 'cart-arrow-down',
    permissionCodes: [P.Inventory.Reorder],
    order: 46,
    ...ROUTE_LABELS['store-reorder'],
  },
  {
    routeName: 'advertisements',
    titleKey: 'tabs.advertisements',
    icon: 'image-multiple',
    permissionCodes: [P.Advertisements.View],
    order: 47,
    ...ROUTE_LABELS.advertisements,
  },
  {
    routeName: 'promotions',
    titleKey: 'tabs.promotions',
    icon: 'ticket-percent-outline',
    permissionCodes: [P.Promotions.View],
    order: 48,
    ...ROUTE_LABELS.promotions,
  },
  {
    routeName: 'product-query',
    titleKey: 'tabs.productQuery',
    icon: 'barcode-scan',
    permissionCodes: [P.StoreProducts.View],
    order: 50,
    ...ROUTE_LABELS['product-query'],
  },
  {
    routeName: 'price-updates',
    titleKey: 'tabs.priceUpdates',
    icon: 'tag-arrow-up-outline',
    // 与后端 FullAppMenu 一致：价格更新使用专用权限，不依赖「编辑分店商品」。
    permissionCodes: [P.StoreProducts.PriceUpdates],
    order: 50,
    ...ROUTE_LABELS['price-updates'],
  },
  {
    routeName: 'pricing-strategies',
    titleKey: 'tabs.pricingStrategies',
    icon: 'chart-bell-curve-cumulative',
    // 与后端 FullAppMenu 一致：移动端自动价格策略入口只认 PricingStrategy.View（Edit 只决定页面里能不能改）。
    permissionCodes: [P.PricingStrategy.View],
    order: 50,
    ...ROUTE_LABELS['pricing-strategies'],
  },
  {
    routeName: 'special-product-categories',
    titleKey: 'tabs.specialProductCategories',
    icon: 'shape-outline',
    // 与后端 FullAppMenu 一致：移动端特殊商品分类入口认 PosTerminal.SpecialProducts.Manage（新建 / 改名 / 排序 / 同步都需要它）。
    permissionCodes: [SPECIAL_PRODUCTS_MANAGE],
    order: 50,
    ...ROUTE_LABELS['special-product-categories'],
  },
  {
    routeName: 'product-insights',
    titleKey: 'tabs.productInsights',
    icon: 'chart-timeline-variant',
    permissionCodes: [P.StoreProducts.View],
    order: 50,
    ...ROUTE_LABELS['product-insights'],
  },
  {
    routeName: 'warehouse-product-insights',
    titleKey: 'tabs.warehouseProductInsights',
    icon: 'warehouse',
    // 与后端 FullAppMenu 一致：复用 Web 仓库商品流转分析的授权，两端可见范围保持相同。
    permissionCodes: [P.SalesDashboard.WarehouseFlowView],
    order: 50,
    ...ROUTE_LABELS['warehouse-product-insights'],
  },
  {
    routeName: 'seasonal-product-insights',
    titleKey: 'tabs.seasonalProductInsights',
    icon: 'calendar-star',
    // 与后端 FullAppMenu 一致：独立权限，会展示其他分店库存，不复用 StoreProducts.View。
    permissionCodes: [P.SeasonalProductInsights.View],
    order: 50,
    ...ROUTE_LABELS['seasonal-product-insights'],
  },
  {
    routeName: 'installment-orders',
    titleKey: 'tabs.installmentOrders',
    icon: 'cash-clock',
    permissionCodes: [P.InstallmentOrders.View],
    order: 51,
    ...ROUTE_LABELS['installment-orders'],
  },
  {
    routeName: 'store-vouchers',
    titleKey: 'tabs.storeVouchers',
    icon: 'ticket-percent-outline',
    permissionCodes: [P.StoreVouchers.View],
    order: 52,
    ...ROUTE_LABELS['store-vouchers'],
  },
  {
    routeName: 'store-cash',
    titleKey: 'tabs.storeCash',
    icon: 'bank-transfer',
    // 与后端 FullAppMenu 一致：现金入口只认 Cash.Overview.View。
    permissionCodes: [P.Cash.OverviewView],
    order: 53,
    ...ROUTE_LABELS['store-cash'],
  },
  {
    routeName: 'pos-settings',
    titleKey: 'tabs.posSettings',
    icon: 'tune-variant',
    // 与后端 FullAppMenu 一致：入口只认 PosSettings.View（Manage 只决定页面里能不能改）。
    permissionCodes: [P.PosSettings.View],
    order: 54,
    ...ROUTE_LABELS['pos-settings'],
  },
  {
    routeName: 'pos-messages',
    titleKey: 'tabs.posMessages',
    icon: 'bullhorn-outline',
    // 与后端 FullAppMenu 一致：入口只认 PosMessages.View（Send 只决定页面里能不能发送、撤回）。
    // order 与下一项（attendance-personal）同为 55：排序是稳定的，按书写顺序紧跟在 pos-settings 后面。
    permissionCodes: [P.PosMessages.View],
    order: 55,
    ...ROUTE_LABELS['pos-messages'],
  },
  {
    routeName: 'mail',
    titleKey: 'tabs.mail',
    icon: 'email-outline',
    // 与后端 FullAppMenu 一致：分店邮箱或个人工作邮箱任一权限即可进入；设备会话不显示。
    // order 与前后项同为 55：排序是稳定的，按书写顺序紧跟在 pos-messages 后面。
    permissionCodes: [P.Mail.StoreUse, P.Mail.PersonalUse],
    order: 55,
    ...ROUTE_LABELS.mail,
  },
  {
    routeName: 'attendance-personal',
    titleKey: 'tabs.attendancePersonal',
    icon: 'calendar-clock',
    permissionCodes: [P.Attendance.ScheduleViewSelf],
    order: 55,
    ...ROUTE_LABELS['attendance-personal'],
  },
  {
    routeName: 'chat',
    titleKey: 'tabs.chat',
    icon: 'forum-outline',
    // 与后端 FullAppMenu 一致：入口只认 Chat.Use。
    permissionCodes: [P.Chat.Use],
    order: 55,
    ...ROUTE_LABELS.chat,
  },
  {
    routeName: 'attendance-management',
    titleKey: 'tabs.attendanceManagement',
    icon: 'calendar-clock',
    permissionCodes: ATTENDANCE_MANAGEMENT_PERMISSION_CODES,
    order: 56,
    ...ROUTE_LABELS['attendance-management'],
  },
  {
    routeName: 'attendance-hours',
    titleKey: 'tabs.attendanceHours',
    icon: 'clock-outline',
    permissionCodes: [P.Attendance.PunchViewManagedStore],
    order: 56,
    ...ROUTE_LABELS['attendance-hours'],
  },
  {
    routeName: 'payslips',
    titleKey: 'tabs.payslips',
    icon: 'receipt-text-outline',
    // 与后端 FullAppMenu 一致：手机端「工资单」对任何登录账号可见（没有查看权限的员工只看绑定到自己的工资单），是固定入口；
    // 管辖分店 / 全部分店查看权限只决定能否看他人，下载 PDF / 邮件发送另有独立权限，都不决定入口是否可见。
    permissionCodes: [],
    order: 56,
    fixed: true,
    ...ROUTE_LABELS.payslips,
  },
  {
    routeName: 'seasonal-cards',
    titleKey: 'tabs.seasonalCards',
    icon: 'gift-outline',
    permissionCodes: [
      'SeasonalCards.Remaining.ViewManagedStore',
      'SeasonalCards.Remaining.SubmitManagedStore',
    ],
    order: 56,
    ...ROUTE_LABELS['seasonal-cards'],
  },
  {
    routeName: 'users',
    titleKey: 'tabs.users',
    icon: 'account-group-outline',
    // 与后端 FullAppMenu 一致：「人员管理」合并入口，Users.ViewStoreStaff（Users.View 通过单向别名包含它）
    // 或「资料」页签的 EmployeeProfiles.ViewManagedStore 任一即可见。
    permissionCodes: [P.Users.ViewStoreStaff, P.EmployeeProfiles.ViewManagedStore],
    order: 57,
    ...ROUTE_LABELS.users,
  },
  {
    routeName: 'legacy-employee-logs',
    titleKey: 'tabs.legacyEmployeeLogs',
    icon: 'clipboard-text-clock-outline',
    // 与后端 FullAppMenu 一致：移动端「员工操作日志」页内切换老收银 / 新收银，任一查看权限即可见。
    permissionCodes: [P.LegacyEmployeeLogs.View, P.PosTerminal.AuditView],
    order: 57,
    ...ROUTE_LABELS['legacy-employee-logs'],
  },
  {
    routeName: 'daily-closes',
    titleKey: 'tabs.dailyCloses',
    icon: 'cash-register',
    // 与后端 FullAppMenu 一致：移动端「日结记录」与 Web /pos-admin/daily-closes 共用独立权限码，店长只看自己关联的分店。
    permissionCodes: [P.DailyCloseRecords.View],
    // 与后端 FullAppMenu 里它的 Order（57）一致：声明位置夹在 legacy-employee-logs 与 user-admin 之间，
    // 预览按 order 稳定排序，expoRoleMenuPreview.test 直接读 NavigationService.cs 的声明顺序比对。
    order: 57,
    ...ROUTE_LABELS['daily-closes'],
  },
  {
    routeName: 'user-admin',
    titleKey: 'tabs.userAdmin',
    icon: 'account-cog-outline',
    permissionCodes: [P.Users.View],
    order: 57,
    ...ROUTE_LABELS['user-admin'],
  },
  {
    routeName: 'cash-register-users',
    titleKey: 'tabs.cashRegisterUsers',
    icon: 'barcode',
    // 与后端 FullAppMenu 一致：移动端独立的管理/打印权限任一即可，不复用 Web 的 Store.ManageOperations。
    permissionCodes: [P.CashRegisterUsers.MobileManage, P.CashRegisterUsers.MobilePrint],
    order: 57,
    ...ROUTE_LABELS['cash-register-users'],
  },
  {
    routeName: 'roles',
    titleKey: 'tabs.roles',
    icon: 'shield-account-outline',
    permissionCodes: [P.Roles.View],
    order: 58,
    ...ROUTE_LABELS.roles,
  },
  {
    routeName: 'permissions',
    titleKey: 'tabs.permissions',
    icon: 'key-outline',
    // 与后端 FullAppMenu 一致：权限管理与 Web 后台 /system/permissions 同样只认 Roles.View。
    permissionCodes: [P.Roles.View],
    order: 58,
    ...ROUTE_LABELS.permissions,
  },
  {
    routeName: 'employee-profile',
    titleKey: 'tabs.employeeProfile',
    icon: 'card-account-details-outline',
    permissionCodes: [P.EmployeeProfiles.View],
    order: 58,
    ...ROUTE_LABELS['employee-profile'],
  },
  {
    routeName: 'employee-profile-review',
    titleKey: 'tabs.employeeProfileReview',
    icon: 'account-check-outline',
    permissionCodes: ['EmployeeProfiles.ReviewSensitiveManagedStore'],
    order: 58,
    ...ROUTE_LABELS['employee-profile-review'],
  },
  {
    routeName: 'face-hub',
    titleKey: 'tabs.faceHub',
    icon: 'face-recognition',
    // 与后端 FullAppMenu 一致：「人脸比对」合并入口，八个权限码任一即可见：
    // 抓拍 FaceCapture.Images.View；命中 FaceMatch.Unwelcome.Hits.View / Notify；名单 FaceMatch.Unwelcome.Manage / Approve（条目）、Review（命中复核）；
    // 设置 FaceMatch.Settings.Manage（门店档案）、FaceCapture.Cameras.Manage（摄像头）。FaceMatch.Manage（员工登记）只在 Web 上有页签，不打开移动端入口。
    permissionCodes: [
      P.FaceCapture.ImagesView,
      P.FaceMatch.Unwelcome.Hits.View,
      P.FaceMatch.Unwelcome.Notify,
      P.FaceMatch.Unwelcome.Manage,
      P.FaceMatch.Unwelcome.Approve,
      P.FaceMatch.Unwelcome.Review,
      P.FaceMatch.Settings.Manage,
      P.FaceCapture.CamerasManage,
    ],
    order: 58,
    ...ROUTE_LABELS['face-hub'],
  },
  // 下面三项是合并入口之前的旧入口：为兼容旧版 App 保持原样；新版 App 不再显示它们，待新版普及后再清理。
  {
    routeName: 'face-unwelcome',
    titleKey: 'tabs.faceUnwelcome',
    icon: 'account-cancel-outline',
    // 与后端 FullAppMenu 一致：移动端「不受欢迎人员名单」与 Web /system/face-match 的名单页签共用三个名单权限，任一即可见；不新增权限码。
    permissionCodes: [P.FaceMatch.Unwelcome.Manage, P.FaceMatch.Unwelcome.Approve, P.FaceMatch.Unwelcome.Review],
    order: 58,
    ...ROUTE_LABELS['face-unwelcome'],
  },
  {
    routeName: 'face-match-settings',
    titleKey: 'tabs.faceMatchSettings',
    icon: 'face-recognition',
    // 与后端 FullAppMenu 一致：员工登记（FaceMatch.Manage）、门店档案（FaceMatch.Settings.Manage）或摄像机管理（FaceCapture.Cameras.Manage）任一即可见。
    permissionCodes: [P.FaceMatch.Manage, P.FaceMatch.Settings.Manage, P.FaceCapture.CamerasManage],
    order: 58,
    ...ROUTE_LABELS['face-match-settings'],
  },
  {
    routeName: 'face-capture-results',
    titleKey: 'tabs.faceCaptureResults',
    icon: 'face-recognition',
    // 与后端 FullAppMenu 一致：留存抓拍与比对结果含照片（生物识别信息），只认看图权限 FaceCapture.Images.View，不新增权限码。
    permissionCodes: [P.FaceCapture.ImagesView],
    order: 58,
    ...ROUTE_LABELS['face-capture-results'],
  },
  {
    routeName: 'notifications',
    titleKey: 'tabs.notifications',
    icon: 'bell-outline',
    // 与后端 FullAppMenu 一致：站内通知收件箱，任何登录账号可见（不需要权限）。
    permissionCodes: [],
    order: 59,
    fixed: true,
    ...ROUTE_LABELS.notifications,
  },
  {
    routeName: 'device-management',
    titleKey: 'tabs.deviceManagement',
    icon: 'cellphone-cog',
    permissionCodes: [P.DeviceRegistration.View],
    order: 59,
    ...ROUTE_LABELS['device-management'],
  },
  {
    routeName: 'device-agent',
    titleKey: 'tabs.deviceAgent',
    icon: 'cellphone-lock',
    // 与后端 FullAppMenu 一致：入口只认 DeviceRegistration.View（受管平板列表接口同口径），页内操作再按各自权限。
    permissionCodes: [P.DeviceRegistration.View],
    order: 59,
    ...ROUTE_LABELS['device-agent'],
  },
  {
    routeName: 'reports',
    titleKey: 'tabs.reports',
    icon: 'chart-box-outline',
    permissionCodes: [P.Reports.ProductMovementView],
    order: 59,
    ...ROUTE_LABELS.reports,
  },
  {
    routeName: 'traffic-stats',
    titleKey: 'tabs.trafficStats',
    icon: 'chart-line',
    // 与后端 FullAppMenu 一致：分店客流只有计数，独立权限码 StoreTraffic.View（取代已下线的 FaceMatch.Traffic.View）。
    permissionCodes: [P.StoreTraffic.View],
    order: 59,
    ...ROUTE_LABELS['traffic-stats'],
  },
  {
    routeName: 'app-install',
    titleKey: 'tabs.appInstall',
    icon: 'qrcode',
    permissionCodes: [P.System.ViewMobileAppInstallLinks],
    order: 59,
    ...ROUTE_LABELS['app-install'],
  },
  {
    routeName: 'app-downloads',
    titleKey: 'tabs.appDownloads',
    icon: 'download-outline',
    permissionCodes: [],
    requireAdmin: true,
    order: 59,
    ...ROUTE_LABELS['app-downloads'],
  },
  {
    routeName: 'wpf-versions',
    titleKey: 'tabs.wpfVersions',
    icon: 'microsoft-windows',
    permissionCodes: [],
    requireAdmin: true,
    order: 59,
    ...ROUTE_LABELS['wpf-versions'],
  },
  {
    routeName: 'settings',
    titleKey: 'tabs.settings',
    icon: 'account-circle-outline',
    permissionCodes: [],
    order: 60,
    fixed: true,
    ...ROUTE_LABELS.settings,
  },
]

function uniquePermissionCodes(permissionCodes: Iterable<string>): string[] {
  const uniqueCodes: string[] = []
  const normalizedCodes = new Set<string>()

  Array.from(permissionCodes).forEach((permissionCode) => {
    const normalizedCode = permissionCode.toLowerCase()
    if (normalizedCodes.has(normalizedCode)) return
    normalizedCodes.add(normalizedCode)
    uniqueCodes.push(permissionCode)
  })

  return uniqueCodes
}

function getAcceptedPermissionCodes(definition: ExpoAppMenuDefinition): string[] {
  return uniquePermissionCodes(
    [
      ...definition.permissionCodes,
      ...definition.permissionCodes.flatMap(
        (permissionCode) => permissionAliasMap.get(permissionCode.toLowerCase()) ?? [],
      ),
    ],
  )
}

function toNormalizedPermissionSet(permissionCodes: Iterable<string>): Set<string> {
  return new Set(Array.from(permissionCodes, (permissionCode) => permissionCode.toLowerCase()))
}

function includesPermission(permissionCodeSet: ReadonlySet<string>, permissionCode: string): boolean {
  return permissionCodeSet.has(permissionCode.toLowerCase())
}

function hasAnyPermission(
  permissionCodeSet: ReadonlySet<string>,
  permissionCodes: Iterable<string>,
): boolean {
  return Array.from(permissionCodes).some((permissionCode) =>
    includesPermission(permissionCodeSet, permissionCode),
  )
}

function buildDisplayTabs(visibleRoutes: ExpoAppVisibleRoute[]): ExpoAppDisplayTab[] {
  if (visibleRoutes.length <= MAX_VISIBLE_TABS) {
    return visibleRoutes.map((route) => ({
      type: 'route',
      key: route.routeName,
      route,
    }))
  }

  const storeChildren = visibleRoutes.filter((route) => STORE_ROUTE_NAMES.has(route.routeName))
  if (!storeChildren.length) {
    return visibleRoutes.map((route) => ({
      type: 'route',
      key: route.routeName,
      route,
    }))
  }

  let hasInsertedStore = false
  const tabs: ExpoAppDisplayTab[] = []
  visibleRoutes.forEach((route) => {
    if (!STORE_ROUTE_NAMES.has(route.routeName)) {
      tabs.push({ type: 'route', key: route.routeName, route })
      return
    }
    if (hasInsertedStore) {
      return
    }
    hasInsertedStore = true
    tabs.push({
      type: 'store',
      key: 'store',
      zhTitle: '门店',
      enTitle: 'Store',
      children: storeChildren,
    })
  })
  return tabs
}

function buildExpoRoute(
  definition: ExpoAppMenuDefinition,
  access: AccessControl,
  explicitPermissionCodeSet: Set<string>,
  readOnly: boolean,
): ExpoAppVisibleRoute {
  const anyPermission = definition.permissionCodes.length > 1
  const acceptedPermissionCodes = getAcceptedPermissionCodes(definition)
  const visible = definition.requireAdmin ? access.isAdmin :
    definition.fixed ||
    definition.permissionCodes.length === 0 ||
    acceptedPermissionCodes.some((permissionCode) => access.hasPermission(permissionCode))
  const direct = acceptedPermissionCodes.some((permissionCode) =>
    includesPermission(explicitPermissionCodeSet, permissionCode),
  )
  const locked = Boolean(definition.fixed || definition.requireAdmin || readOnly)

  return {
    ...definition,
    path: TAB_PATHS[definition.routeName],
    visible,
    anyPermission,
    readOnly,
    locked,
    inherited: false,
    direct,
    roleSources: [],
    canAdd: !visible && !locked && definition.permissionCodes.length > 0,
    canRemove: visible && !locked && acceptedPermissionCodes.length > 0,
    addPermissionCodes:
      !visible && definition.permissionCodes.length > 0
        ? [
            definition.permissionCodes.find(
              (permissionCode) => !includesPermission(explicitPermissionCodeSet, permissionCode),
            ) ?? definition.permissionCodes[0],
          ]
        : [],
    removePermissionCodes: acceptedPermissionCodes,
  }
}

function buildExpoUserRoute(
  definition: ExpoAppMenuDefinition,
  {
    inheritedPermissionCodeSet,
    directPermissionCodeSet,
    assignablePermissionCodeSet,
    inheritedSources,
    implicitAllPermissions,
    isSuperAdmin,
    readOnly,
  }: {
    inheritedPermissionCodeSet: ReadonlySet<string>
    directPermissionCodeSet: ReadonlySet<string>
    assignablePermissionCodeSet: ReadonlySet<string>
    inheritedSources: ExpoMenuInheritedSource[]
    implicitAllPermissions: boolean
    isSuperAdmin: boolean
    readOnly: boolean
  },
): ExpoAppVisibleRoute {
  const acceptedPermissionCodes = getAcceptedPermissionCodes(definition)
  const inherited = hasAnyPermission(inheritedPermissionCodeSet, acceptedPermissionCodes)
  const direct = hasAnyPermission(directPermissionCodeSet, acceptedPermissionCodes)
  // 管理员页面不能通过直接权限或普通角色的隐式全权限开放。
  const visible = definition.requireAdmin ? isSuperAdmin :
    Boolean(definition.fixed) ||
    definition.permissionCodes.length === 0 ||
    implicitAllPermissions ||
    inherited ||
    direct
  const addPermissionCode = acceptedPermissionCodes.find((permissionCode) =>
    includesPermission(assignablePermissionCodeSet, permissionCode),
  )
  const removablePermissionCodes = acceptedPermissionCodes.filter(
    (permissionCode) =>
      includesPermission(directPermissionCodeSet, permissionCode) &&
      includesPermission(assignablePermissionCodeSet, permissionCode),
  )
  const canAdd = Boolean(!definition.requireAdmin && !visible && !readOnly && addPermissionCode)
  const canRemove = Boolean(!definition.requireAdmin && visible && !readOnly && removablePermissionCodes.length > 0)
  const roleSources = uniquePermissionCodes(
    inheritedSources
      .filter((source) => {
        const sourcePermissionCodeSet = toNormalizedPermissionSet(source.permissionCodes)
        return hasAnyPermission(sourcePermissionCodeSet, acceptedPermissionCodes)
      })
      .map((source) => source.roleName),
  )

  return {
    ...definition,
    path: TAB_PATHS[definition.routeName],
    visible,
    anyPermission: definition.permissionCodes.length > 1,
    readOnly,
    locked: Boolean(definition.fixed || readOnly || (!canAdd && !canRemove)),
    inherited,
    direct,
    roleSources,
    canAdd,
    canRemove,
    addPermissionCodes: canAdd && addPermissionCode ? [addPermissionCode] : [],
    removePermissionCodes: canRemove ? removablePermissionCodes : [],
  }
}

function buildExpoMenuPreview(allRoutes: ExpoAppVisibleRoute[]): ExpoRoleMenuPreview {
  const visibleRoutes = allRoutes.filter((route) => route.visible)
  const displayTabs = buildDisplayTabs(visibleRoutes)
  const storeTab = displayTabs.find(
    (item): item is Extract<ExpoAppDisplayTab, { type: 'store' }> => item.type === 'store',
  )

  return {
    visibleRoutes,
    allRoutes,
    displayTabs,
    storeChildren: storeTab?.children ?? [],
  }
}

export function buildExpoRoleMenuPreview(
  access: AccessControl,
  _t?: ExpoAppMenuTranslate,
  options: BuildExpoRoleMenuPreviewOptions = {},
): ExpoRoleMenuPreview {
  const explicitPermissionCodeSet = toNormalizedPermissionSet(options.explicitPermissionCodes ?? [])
  const readOnly = Boolean(options.readOnly)
  const allRoutes = EXPO_APP_MENU_DEFINITIONS
    .map((definition) => buildExpoRoute(definition, access, explicitPermissionCodeSet, readOnly))
    .sort((left, right) => left.order - right.order)

  return buildExpoMenuPreview(allRoutes)
}

export function buildExpoUserMenuPreview({
  inheritedPermissionCodes,
  directPermissionCodes,
  assignablePermissionCodes,
  inheritedSources = [],
  isSuperAdmin = false,
  implicitAllPermissions = false,
  readOnly = false,
}: BuildExpoUserMenuPreviewOptions): ExpoRoleMenuPreview {
  const hasImplicitAllPermissions = isSuperAdmin || implicitAllPermissions
  const isReadOnly = readOnly || hasImplicitAllPermissions
  const inheritedPermissionCodeSet = toNormalizedPermissionSet(inheritedPermissionCodes)
  const directPermissionCodeSet = toNormalizedPermissionSet(directPermissionCodes)
  const assignablePermissionCodeSet = toNormalizedPermissionSet(assignablePermissionCodes)

  const allRoutes = EXPO_APP_MENU_DEFINITIONS
    .map((definition) =>
      buildExpoUserRoute(definition, {
        inheritedPermissionCodeSet,
        directPermissionCodeSet,
        assignablePermissionCodeSet,
        inheritedSources,
        implicitAllPermissions: hasImplicitAllPermissions,
        isSuperAdmin,
        readOnly: isReadOnly,
      }),
    )
    // 权限目录是操作者可分配范围的唯一白名单；隐藏且不可分配的入口不应泄露为完整预览。
    .filter(
      (route) =>
        route.visible ||
        Boolean(route.fixed) ||
        hasAnyPermission(assignablePermissionCodeSet, getAcceptedPermissionCodes(route)),
    )
    .sort((left, right) => left.order - right.order)

  return buildExpoMenuPreview(allRoutes)
}

export function addExpoMenuPermission({
  directPermissionCodes,
  route,
  assignablePermissionCodes,
}: ExpoMenuPermissionMutationOptions): string[] {
  const currentDirectPermissionCodes = uniquePermissionCodes(directPermissionCodes)
  if (route.visible || route.fixed || route.readOnly) return currentDirectPermissionCodes

  const assignablePermissionCodeSet = toNormalizedPermissionSet(assignablePermissionCodes)
  const addPermissionCode = getAcceptedPermissionCodes(route).find((permissionCode) =>
    includesPermission(assignablePermissionCodeSet, permissionCode),
  )
  if (!addPermissionCode) return currentDirectPermissionCodes

  return uniquePermissionCodes([...currentDirectPermissionCodes, addPermissionCode])
}

export function removeExpoMenuDirectPermissions({
  directPermissionCodes,
  route,
  assignablePermissionCodes,
}: ExpoMenuPermissionMutationOptions): string[] {
  const currentDirectPermissionCodes = uniquePermissionCodes(directPermissionCodes)
  if (!route.visible || route.fixed || route.readOnly) return currentDirectPermissionCodes

  const acceptedPermissionCodeSet = toNormalizedPermissionSet(getAcceptedPermissionCodes(route))
  const assignablePermissionCodeSet = toNormalizedPermissionSet(assignablePermissionCodes)

  return currentDirectPermissionCodes.filter(
    (permissionCode) =>
      !acceptedPermissionCodeSet.has(permissionCode.toLowerCase()) ||
      !assignablePermissionCodeSet.has(permissionCode.toLowerCase()),
  )
}

export function filterExpoRoutesByVisibility(
  routes: ExpoAppVisibleRoute[],
  filter: ExpoMenuVisibilityFilter,
): ExpoAppVisibleRoute[] {
  if (filter === 'visible') {
    return routes.filter((route) => route.visible)
  }
  if (filter === 'hidden') {
    return routes.filter((route) => !route.visible)
  }
  return routes
}
