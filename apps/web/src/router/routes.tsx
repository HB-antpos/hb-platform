import {
  AccountBookOutlined,
  AppstoreOutlined,
  BankOutlined,
  BarChartOutlined,
  BuildOutlined,
  CalendarOutlined,
  ControlOutlined,
  DashboardOutlined,
  DatabaseOutlined,
  DollarOutlined,
  DownloadOutlined,
  EnvironmentOutlined,
  FileDoneOutlined,
  FileTextOutlined,
  GiftOutlined,
  InboxOutlined,
  IdcardOutlined,
  KeyOutlined,
  LineChartOutlined,
  LinkOutlined,
  MailOutlined,
  MoneyCollectOutlined,
  NumberOutlined,
  PictureOutlined,
  QrcodeOutlined,
  ReconciliationOutlined,
  SafetyCertificateOutlined,
  ScheduleOutlined,
  SettingOutlined,
  ShopOutlined,
  ShoppingCartOutlined,
  TagsOutlined,
  TeamOutlined,
  TrophyOutlined,
  UserOutlined,
  VideoCameraOutlined,
  WalletOutlined,
} from '@ant-design/icons'
import type { MenuProps } from 'antd'
import { isValidElement, lazy, useEffect } from 'react'
import { matchPath, Navigate, useLocation, useNavigate } from 'react-router-dom'
import i18n from '../i18n'
import {
  ADMIN_PURCHASE_SALES_PATH,
  buildAdminPurchaseSalesTabPath,
} from '../pages/ExecutiveSalesIntelligence/PurchaseSalesAnalysis/tabs'
import NavGroupPage from '../components/NavGroupPage'
import ForbiddenPage from '../pages/Forbidden'
import NotFoundPage from '../pages/NotFound'
import type { AccessControl } from '../types/auth'
import type { NavigationMenuDto } from '../types/auth'
import type { AppRouteItem, AppRouteMeta, NavGroupDefinition, TabItem } from '../types/router'
import { chooseNavigationMenus } from './menuFallback'
import { getNavGroupAccessKeys } from './navGroupLogic'
import { shouldIncludeLocalMenuRoute } from './menuVisibility'

const DashboardPage = lazy(() => import('../pages/Dashboard'))
const PosSettingsPage = lazy(() => import('../pages/System/PosSettings'))
const StoreMailboxesPage = lazy(() => import('../pages/System/StoreMailboxes'))
const DomesticChinaSuppliersPage = lazy(() => import('../pages/DomesticPurchase/ChinaSuppliers'))
const DomesticProductsPage = lazy(() => import('../pages/DomesticPurchase/DomesticProducts'))
const ProductPrefixCodeManagementPage = lazy(() => import('../pages/DomesticPurchase/ProductPrefixCodeManagement'))
const ProductCreationPage = lazy(() => import('../pages/DomesticPurchase/ProductCreation'))
const ProductImportPage = lazy(() => import('../pages/DomesticPurchase/ProductImport'))
const ProductGradeManagementPage = lazy(() => import('../pages/Warehouse/ProductGradeManagement'))
const ExecutiveSalesIntelligencePage = lazy(() => import('../pages/ExecutiveSalesIntelligence'))
const CompactSalesBoardPage = lazy(() => import('../pages/ExecutiveSalesIntelligence/CompactSalesBoard'))
const MonthlyDailySalesDownloadPage = lazy(() => import('../pages/ExecutiveSalesIntelligence/MonthlyDailySalesDownload'))
const HolidaySalesReportPage = lazy(() => import('../pages/ExecutiveSalesIntelligence/HolidaySalesReport'))
const SalesDetailAnalysisPage = lazy(() => import('../pages/ExecutiveSalesIntelligence/SalesDetailAnalysisV2'))
const ProductMovementReportPage = lazy(() => import('../pages/ExecutiveSalesIntelligence/ProductMovementReport'))
const WarehouseProductFlowAnalysisPage = lazy(() => import('../pages/ExecutiveSalesIntelligence/WarehouseProductFlowAnalysis'))
const PurchaseSalesAnalysisPage = lazy(() => import('../pages/ExecutiveSalesIntelligence/PurchaseSalesAnalysis'))
const LocalProductSalesAnalysisPage = lazy(() => import('../pages/ExecutiveSalesIntelligence/LocalProductSalesAnalysis'))
const PurchaseAmountDashboardPage = lazy(() => import('../pages/ExecutiveSalesIntelligence/PurchaseAmountDashboard'))
const PosmSalesOrdersPage = lazy(() => import('../pages/PosmSalesOrders'))
const SupplierPreorderAdminPage = lazy(() => import('../pages/SupplierPreorders/Admin'))
const SupplierPreorderImportPage = lazy(() => import('../pages/SupplierPreorders/Admin/Import'))
const SupplierPreorderFormDetailPage = lazy(() => import('../pages/SupplierPreorders/Admin/FormDetail'))
const SupplierPreorderOrderersPage = lazy(() => import('../pages/SupplierPreorders/Orderers'))
const SupplierPreorderOrderingPage = lazy(() => import('../pages/SupplierPreorders/Ordering'))
const SupplierPreorderOrderFormPage = lazy(() => import('../pages/SupplierPreorders/Ordering/OrderForm'))
const PosAdminCashRegisterUsersPage = lazy(() => import('../pages/PosAdmin/CashRegisterUsers'))
const PosAdminPricingStrategiesPage = lazy(() => import('../pages/PosAdmin/PricingStrategies'))
const PosAdminPromotionsPage = lazy(() => import('../pages/PosAdmin/Promotions'))
// 商品陈列图：商品陈列参数 + 货架与挂钩型号（页面文案与 SVG 预览都随页面懒加载，不进首屏包）。
const PosAdminPlanogramPage = lazy(() => import('../pages/PosAdmin/Planogram'))
// 陈列方案设计器（子页面，不进菜单）：画布 / 拖拽 / 几何引擎独立成块，只在打开某个方案时才加载。
const PosAdminPlanogramDesignerPage = lazy(() => import('../pages/PosAdmin/Planogram/Designer'))
const PosAdminScheduleAttendancePage = lazy(() => import('../pages/PosAdmin/ScheduleAttendance'))
const PosAdminAttendancePayrollPage = lazy(() => import('../pages/PosAdmin/AttendancePayroll'))
const PosAdminMyobPage = lazy(() => import('../pages/PosAdmin/Myob'))
const PosAdminPayslipsPage = lazy(() => import('../pages/PosAdmin/Payslips'))
const PosAdminDeviceRegistrationPage = lazy(() => import('../pages/PosAdmin/DeviceRegistration'))
const PosAdminDeviceAgentPage = lazy(() => import('../pages/PosAdmin/DeviceAgent'))
const PosAdminSupplierManagementPage = lazy(() => import('../pages/PosAdmin/SupplierManagement'))
const PosAdminProductManagementPage = lazy(() => import('../pages/PosAdmin/ProductManagement'))
const PosAdminStoreProductPricePage = lazy(() => import('../pages/PosAdmin/StoreProductPrice'))
const PosAdminAdvertisementsPage = lazy(() => import('../pages/PosAdmin/Advertisements'))
// 员工操作日志合并页：老收银 / 新收银两个来源在页内切换。
const PosAdminEmployeeLogsPage = lazy(() => import('../pages/PosAdmin/EmployeeLogs'))
// 分店客流统计：独立懒加载代码块（只有计数，2026-11-30 从人脸比对页拆出）。
const PosAdminStoreTrafficPage = lazy(() => import('../pages/PosAdmin/StoreTraffic'))
const LinklySettlementsPage = lazy(() => import('../pages/PosAdmin/LinklySettlements'))
const LinklySettlementDetailPage = lazy(() => import('../pages/PosAdmin/LinklySettlementDetail'))
const DailyClosesPage = lazy(() => import('../pages/PosAdmin/DailyCloses'))
// 分店现金管理：多店现金池总览、按日日结、存款与现金支出（页面文案随页面懒加载）。
const PosAdminStoreCashPage = lazy(() => import('../pages/PosAdmin/StoreCash'))
// 节日贺卡分店填报统计（后台只读，页面文案与 exceljs 都随页面懒加载）。
const SeasonalCardStatsPage = lazy(() => import('../pages/PosAdmin/SeasonalCardStats'))
const LocalSupplierInvoicesPage = lazy(() => import('../pages/PosAdmin/LocalSupplierInvoices'))
const StoreInventoryPage = lazy(() => import('../pages/PosAdmin/StoreInventory'))
// 供应商订货推荐：页面文案、exceljs 都随页面懒加载。
const StoreReorderPage = lazy(() => import('../pages/PosAdmin/StoreReorder'))
// 仓库配货：按各店库存给分店配货、生成配货单（页面文案随页面懒加载）。
const StoreAllocationPage = lazy(() => import('../pages/Warehouse/StoreAllocation'))
const PackingPage = lazy(() => import('../pages/Packing'))
const LocalSupplierInvoiceSalesAnalysisPage = lazy(() => import('../pages/PosAdmin/LocalSupplierInvoiceSalesAnalysis'))
const InvoiceEditPage = lazy(() => import('../pages/PosAdmin/LocalSupplierInvoices/InvoiceEdit'))

function LegacyInvoiceDetailRedirect() {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  // 页面由标签页保活体系渲染、不在 react-router 的 <Route> 里，useParams 拿不到参数，直接从地址解析；
  // 跳转后外壳还会用新地址再渲染本组件一次，所以只在仍停留在旧地址时跳转，避免被二次带回列表。
  useEffect(() => {
    const id = matchPath('/pos-admin/invoice-detail/:id', pathname)?.params.id
    if (!id) return
    navigate(`/pos-admin/local-supplier-invoices/${encodeURIComponent(id)}`, { replace: true })
  }, [navigate, pathname])
  return null
}

/** 只做跳转的旧地址路由元素类型：不生成页签。 */
const REDIRECT_ELEMENT_TYPES = new Set<unknown>([Navigate, LegacyInvoiceDetailRedirect])

const SystemAppDownloadsPage = lazy(() => import('../pages/System/AppDownloads'))
const SystemRemoteMaintenancePage = lazy(() => import('../pages/System/RemoteMaintenance'))
const SystemCenterLogsPage = lazy(() => import('../pages/System/CenterLogs'))
const SystemPerformanceBaselinePage = lazy(() => import('../pages/System/PerformanceBaseline'))
const EmergencyLoginKeysPage = lazy(() => import('../pages/System/EmergencyLoginKeys'))
// 门店人脸抓拍摄像机管理（页面文案随页面懒加载；会短暂持有一次性摄像机地址，路由不做 keepAlive）。
const FaceCamerasPage = lazy(() => import('../pages/System/FaceCameras'))
const FaceMatchPage = lazy(() => import('../pages/System/FaceMatch'))
const InvoiceEmailSettingsPage = lazy(() => import('../pages/System/InvoiceEmailSettings'))
const PaymentTerminalSettingsPage = lazy(() => import('../pages/System/PaymentTerminalSettings'))
const SystemScheduledStatisticsPage = lazy(() => import('../pages/System/ScheduledStatistics'))
const SystemRolesPage = lazy(() => import('../pages/System/Roles'))
const SystemStoresPage = lazy(() => import('../pages/System/Stores'))
const SystemEmployeeProfilesPage = lazy(() => import('../pages/System/EmployeeProfiles'))
const SystemUsersPage = lazy(() => import('../pages/System/Users'))
const SystemPermissionsPage = lazy(() => import('../pages/System/Permissions'))
const StaffNotificationsPage = lazy(() => import('../pages/System/StaffNotifications'))
const WarehouseCategoriesPage = lazy(() => import('../pages/Warehouse/Categories'))
const ContainerDetailPage = lazy(() => import('../pages/Warehouse/ContainerDetail'))
const ContainerAllocationSalesPage = lazy(() => import('../pages/Warehouse/ContainerAllocationSales'))
const ContainersPage = lazy(() => import('../pages/Warehouse/Containers'))
const WarehouseLocationsPage = lazy(() => import('../pages/Warehouse/Locations'))
const WarehouseProductsPage = lazy(() => import('../pages/Warehouse/Products'))
const RetailPriceChangesPage = lazy(() => import('../pages/Warehouse/RetailPriceChanges'))
const PriceUpdateTasksPage = lazy(() => import('../pages/Warehouse/PriceUpdateTasks'))
const WarehouseProductRecordsPage = lazy(() => import('../pages/Warehouse/ProductRecords'))
const StoreOrderDetailPage = lazy(() => import('../pages/Warehouse/StoreOrders/Detail'))
const StoreOrderInvoicePage = lazy(() => import('../pages/Warehouse/StoreOrders/Invoice'))
const StoreOrderPickingListPage = lazy(() => import('../pages/Warehouse/StoreOrders/PickingList'))
const StoreOrderPickingSlipsPage = lazy(() => import('../pages/Warehouse/StoreOrders/pickingAssignment/PickingSlipsPage'))
const StoreOrdersPage = lazy(() => import('../pages/Warehouse/StoreOrders'))
const StoreOrderImportPriceVariancePage = lazy(() => import('../pages/Warehouse/StoreOrderImportPriceVariance'))
const PreordersPage = lazy(() => import('../pages/Warehouse/Preorders'))
const PreorderActivationDetailPage = lazy(() => import('../pages/Warehouse/Preorders/ActivationDetail'))

export interface ResolvedRoute extends AppRouteItem {
  parentPaths: string[]
  params: Record<string, string>
}

interface LeafEntry {
  route: AppRouteItem
  parentPaths: string[]
}

const iconMap = {
  DashboardOutlined: <DashboardOutlined />,
  AccountBookOutlined: <AccountBookOutlined />,
  AppstoreOutlined: <AppstoreOutlined />,
  BankOutlined: <BankOutlined />,
  BarChartOutlined: <BarChartOutlined />,
  BuildOutlined: <BuildOutlined />,
  CalendarOutlined: <CalendarOutlined />,
  DatabaseOutlined: <DatabaseOutlined />,
  DollarOutlined: <DollarOutlined />,
  DownloadOutlined: <DownloadOutlined />,
  EnvironmentOutlined: <EnvironmentOutlined />,
  FileDoneOutlined: <FileDoneOutlined />,
  FileTextOutlined: <FileTextOutlined />,
  GiftOutlined: <GiftOutlined />,
  InboxOutlined: <InboxOutlined />,
  IdcardOutlined: <IdcardOutlined />,
  LineChartOutlined: <LineChartOutlined />,
  LinkOutlined: <LinkOutlined />,
  MailOutlined: <MailOutlined />,
  UserOutlined: <UserOutlined />,
  TeamOutlined: <TeamOutlined />,
  NumberOutlined: <NumberOutlined />,
  ReconciliationOutlined: <ReconciliationOutlined />,
  SafetyCertificateOutlined: <SafetyCertificateOutlined />,
  ScheduleOutlined: <ScheduleOutlined />,
  SettingOutlined: <SettingOutlined />,
  ShopOutlined: <ShopOutlined />,
  ShoppingCartOutlined: <ShoppingCartOutlined />,
  TagsOutlined: <TagsOutlined />,
  MoneyCollectOutlined: <MoneyCollectOutlined />,
  ControlOutlined: <ControlOutlined />,
  KeyOutlined: <KeyOutlined />,
  PictureOutlined: <PictureOutlined />,
  QrcodeOutlined: <QrcodeOutlined />,
  TrophyOutlined: <TrophyOutlined />,
  VideoCameraOutlined: <VideoCameraOutlined />,
  WalletOutlined: <WalletOutlined />,
}

// ===== 合并页（一个菜单 + 页内标签）=====
// 每个标签仍是原来的页面和路由地址，权限沿用原 accessKey；直接打开菜单地址时落到第一个有权限的标签。
// 同组路由共用一个顶部页签（见 toTabItem），后端 NavigationService 的菜单树须保持同样分组。

const DEVICES_NAV_GROUP: NavGroupDefinition = {
  path: '/system/devices',
  title: 'menu.groupDevicesRemote',
  icon: 'BuildOutlined',
  tabs: [
    { path: '/system/device-registration', title: 'menu.deviceRegistration', accessKey: 'canViewDeviceRegistration', keepAlive: true, element: <PosAdminDeviceRegistrationPage /> },
    // 设备管家（门店安卓平板）：沿用设备注册的查看权限。与设备管理页一样保活（切走再回来不丢没保存的策略修改）；
    // 开通码明文只活在结果弹窗里，关闭弹窗即清空。
    { path: '/system/device-agent', title: 'menu.deviceAgent', accessKey: 'canViewDeviceRegistration', keepAlive: true, element: <PosAdminDeviceAgentPage /> },
    { path: '/system/emergency-login-keys', title: 'menu.emergencyLoginKeys', accessKey: 'canManageSystemSettings', keepAlive: true, element: <EmergencyLoginKeysPage /> },
    // 离开含临时凭据的页面时卸载，及时清空内存密码与轮询。
    { path: '/system/remote-maintenance', title: 'menu.remoteMaintenance', accessKey: 'isAdmin', keepAlive: false, element: <SystemRemoteMaintenancePage /> },
  ],
}

const ACCOUNTS_NAV_GROUP: NavGroupDefinition = {
  path: '/system/accounts',
  title: 'menu.groupAccounts',
  icon: 'TeamOutlined',
  tabs: [
    { path: '/system/users', title: 'menu.systemUsers', accessKey: 'canReadUserConsole', keepAlive: true, element: <SystemUsersPage /> },
    { path: '/system/employee-profiles', title: 'menu.systemEmployeeProfiles', accessKey: 'canViewEmployeeProfiles', keepAlive: true, element: <SystemEmployeeProfilesPage /> },
    { path: '/system/roles', title: 'menu.systemRoles', accessKey: 'canReadRole', keepAlive: true, element: <SystemRolesPage /> },
    { path: '/system/permissions', title: 'menu.systemPermissions', accessKey: 'canReadRole', keepAlive: true, element: <SystemPermissionsPage /> },
    // 员工通知（模板 + 发送记录）：与「重置密码」同源的权限；模板编辑仅管理员，页面内再判断。
    { path: '/system/staff-notifications', title: 'menu.staffNotifications', accessKey: 'canResetUserPassword', keepAlive: true, element: <StaffNotificationsPage /> },
  ],
}

const MONITORING_NAV_GROUP: NavGroupDefinition = {
  path: '/system/monitoring',
  title: 'menu.groupMonitoring',
  icon: 'FileTextOutlined',
  tabs: [
    { path: '/system/center-logs', title: 'menu.systemCenterLogs', accessKey: 'canViewSystemLogs', keepAlive: true, element: <SystemCenterLogsPage /> },
    { path: '/system/performance-baseline', title: 'menu.performanceBaseline', accessKey: 'canViewPerformanceBaseline', keepAlive: true, element: <SystemPerformanceBaselinePage /> },
    { path: '/system/scheduled-statistics', title: 'menu.scheduledStatistics', accessKey: 'canManageScheduledTasks', keepAlive: true, element: <SystemScheduledStatisticsPage /> },
  ],
}

const PAYMENTS_INVOICES_NAV_GROUP: NavGroupDefinition = {
  path: '/system/payments-invoices',
  title: 'menu.groupPaymentsInvoices',
  icon: 'WalletOutlined',
  tabs: [
    { path: '/system/payment-terminal-settings', title: 'menu.paymentTerminalSettings', accessKey: 'canManageSystemSettings', keepAlive: true, element: <PaymentTerminalSettingsPage /> },
    { path: '/system/invoice-email-settings', title: 'menu.invoiceEmailSettings', accessKey: 'canManageSystemSettings', keepAlive: true, element: <InvoiceEmailSettingsPage /> },
  ],
}

const FACE_RECOGNITION_NAV_GROUP: NavGroupDefinition = {
  path: '/system/face-recognition',
  title: 'menu.groupFaceRecognition',
  icon: 'VideoCameraOutlined',
  tabs: [
    // 新增 / 轮换后页面内存里会短暂持有一次性摄像机地址（含 token）：切走即卸载，保证不会留在缓存页里。
    { path: '/system/face-cameras', title: 'menu.faceCameras', accessKey: 'canManageFaceCameras', keepAlive: false, element: <FaceCamerasPage /> },
    // 页面内存里会短暂持有复核用的抓拍 / 参考照片 objectURL 与登记照预览：切走即卸载，保证 URL 已撤销。
    { path: '/system/face-match', title: 'menu.faceMatch', accessKey: 'canAccessFaceMatch', keepAlive: false, element: <FaceMatchPage /> },
  ],
}

const PRODUCTS_PRICING_NAV_GROUP: NavGroupDefinition = {
  path: '/pos-admin/products-pricing',
  title: 'menu.groupProductsPricing',
  icon: 'AppstoreOutlined',
  tabs: [
    { path: '/pos-admin/products', title: 'menu.productManagement', accessKey: 'canViewPosProducts', keepAlive: true, element: <PosAdminProductManagementPage /> },
    { path: '/pos-admin/store-product-price', title: 'menu.storeProductPrice', accessKey: 'canManageStoreProducts', keepAlive: true, element: <PosAdminStoreProductPricePage /> },
    { path: '/pos-admin/pricing-strategies', title: 'menu.pricingStrategies', accessKey: 'canManagePricing', keepAlive: true, element: <PosAdminPricingStrategiesPage /> },
    { path: '/pos-admin/promotions', title: 'menu.promotions', accessKey: 'canManagePromotions', keepAlive: true, element: <PosAdminPromotionsPage /> },
  ],
}

const SETTLEMENT_CASH_NAV_GROUP: NavGroupDefinition = {
  path: '/pos-admin/settlement-cash',
  title: 'menu.groupSettlementCash',
  icon: 'MoneyCollectOutlined',
  tabs: [
    // 日结记录：列表 + 右侧明细抽屉（抽屉用 ?id=<日结 GUID> 保持，可深链分享）；独立权限 DailyCloseRecords.View。
    { path: '/pos-admin/daily-closes', title: 'menu.dailyCloses', accessKey: 'canViewDailyCloseRecords', keepAlive: true, element: <DailyClosesPage /> },
    { path: '/pos-admin/linkly-settlements', title: 'menu.linklySettlements', accessKey: 'isAdmin', keepAlive: true, element: <LinklySettlementsPage /> },
    { path: '/pos-admin/store-cash', title: 'menu.storeCash', accessKey: 'canViewStoreCash', keepAlive: true, element: <PosAdminStoreCashPage /> },
  ],
}

const SCHEDULE_ATTENDANCE_NAV_GROUP: NavGroupDefinition = {
  path: '/pos-admin/attendance',
  title: 'menu.scheduleAttendance',
  icon: 'CalendarOutlined',
  tabs: [
    // 考勤审核已并入页内「考勤记录」后面的子标签（?tab=review，由页面按 canReviewAttendance 显示）；
    // 只有审核权限的账号也要能进入本页，所以入口权限是「排班查看或审核任一」。
    // 侧栏「排班考勤」菜单仍带待审数角标（见 AdminLayout）。旧地址 /pos-admin/attendance-review 见下方重定向路由。
    {
      path: '/pos-admin/schedule-attendance',
      title: 'menu.scheduleAttendance',
      accessKey: 'canViewAttendanceSchedule',
      anyAccessKeys: ['canViewAttendanceSchedule', 'canReviewAttendance'],
      keepAlive: true,
      element: <PosAdminScheduleAttendancePage />,
    },
  ],
}

const ATTENDANCE_PAYROLL_NAV_GROUP: NavGroupDefinition = {
  path: '/pos-admin/payroll',
  title: 'menu.attendancePayroll',
  icon: 'AccountBookOutlined',
  tabs: [
    // 工时统计（打卡查看权限）/ 工资表 / 个人时薪表（Attendance.Payroll.View），任一可见。
    { path: '/pos-admin/attendance-payroll', title: 'menu.attendancePayroll', accessKey: 'canViewAttendanceHours', keepAlive: true, element: <PosAdminAttendancePayrollPage /> },
    // 工资单（MYOB 历史工资单，只读）：Myob.Payslip.ViewManagedStore / ViewAllStores 任一；含薪资等敏感信息，不保活（离开页签即丢掉内存里的工资数据）。
    { path: '/pos-admin/payslips', title: 'menu.payslips', accessKey: 'canViewMyobPayslips', keepAlive: false, element: <PosAdminPayslipsPage /> },
    // MYOB 对接：连接与映射（Myob.Connection.Manage）/ 员工绑定（Myob.Employee.Bind）/ 发薪公司（Attendance.Payroll.Edit），三者任一可进入，页内按各自权限显示页签。
    // 保活：切到别的顶部页签再回来，保留所选子页签、公司与视图。授权是整页跳到 MYOB 再整页回到 /pos-admin/myob?myob=…，
    // 回来时整个应用重新加载、缓存本来就是空的，不影响读取回跳参数（页面在后台时不处理回跳，见 MyobPage）。
    { path: '/pos-admin/myob', title: 'menu.myob', accessKey: 'canAccessMyob', keepAlive: true, element: <PosAdminMyobPage /> },
  ],
}

export const NAV_GROUPS: NavGroupDefinition[] = [
  DEVICES_NAV_GROUP,
  ACCOUNTS_NAV_GROUP,
  MONITORING_NAV_GROUP,
  PAYMENTS_INVOICES_NAV_GROUP,
  FACE_RECOGNITION_NAV_GROUP,
  PRODUCTS_PRICING_NAV_GROUP,
  SETTLEMENT_CASH_NAV_GROUP,
  SCHEDULE_ATTENDANCE_NAV_GROUP,
  ATTENDANCE_PAYROLL_NAV_GROUP,
]

/** 合并页展开成路由：一个可见菜单项 + 每个标签一条隐藏路由（地址不变），全部渲染同一个合并页外壳。 */
function navGroupRoutes(group: NavGroupDefinition): AppRouteItem[] {
  const element = <NavGroupPage group={group} />
  return [
    {
      path: group.path,
      meta: {
        title: group.title,
        icon: group.icon,
        keepAlive: true,
        anyAccessKeys: getNavGroupAccessKeys(group),
        navGroup: group.path,
      },
      element,
    },
    ...group.tabs.map((tab): AppRouteItem => ({
      path: tab.path,
      meta: {
        title: tab.title,
        hidden: true,
        // 按组缓存外壳；敏感标签由外壳在切走 / 离开时自行卸载（见 NavGroupPage）。
        keepAlive: true,
        // 声明了 anyAccessKeys 的标签以它为准（路由守卫里 accessKey 与 anyAccessKeys 要同时满足，不能两个都写）。
        ...(tab.anyAccessKeys?.length ? { anyAccessKeys: tab.anyAccessKeys } : { accessKey: tab.accessKey }),
        activeMenu: group.path,
        navGroup: group.path,
      },
      element,
    })),
  ]
}

export const appRoutes: AppRouteItem[] = [
  {
    path: '/dashboard',
    meta: {
      title: 'menu.dashboard',
      icon: 'DashboardOutlined',
      affix: true,
      closable: false,
      keepAlive: true,
      accessKey: 'canAccessDashboard',
    },
    element: <DashboardPage />,
  },
  {
    path: '/system',
    meta: {
      title: 'menu.system',
      icon: 'SettingOutlined',
    },
    children: [
      {
        path: '/system/stores',
        meta: {
          title: 'menu.systemStores',
          icon: 'ShopOutlined',
          keepAlive: true,
          accessKey: 'canReadStore',
        },
        element: <SystemStoresPage />,
      },
      {
        // 收银端设置下发：View / Manage 任一可进入；保存按钮在页面内另按 canManagePosSettings 控制。
        path: '/system/pos-settings',
        meta: {
          title: 'menu.posSettings',
          icon: 'ControlOutlined',
          keepAlive: true,
          accessKey: 'canViewPosSettings',
        },
        element: <PosSettingsPage />,
      },
      {
        // 分店邮箱：只管接入状态和发信记录，看不到邮件内容（Mail.Manage）。
        path: '/system/store-mailboxes',
        meta: {
          title: 'menu.storeMailboxes',
          icon: 'MailOutlined',
          keepAlive: true,
          accessKey: 'canManageStoreMailboxes',
        },
        element: <StoreMailboxesPage />,
      },
      ...navGroupRoutes(DEVICES_NAV_GROUP),
      ...navGroupRoutes(ACCOUNTS_NAV_GROUP),
      // 工时与工资（含工资单、MYOB 对接）：菜单在「系统管理」下，地址仍是 /pos-admin/*，旧书签和 MYOB 授权回跳不受影响。
      ...navGroupRoutes(ATTENDANCE_PAYROLL_NAV_GROUP),
      ...navGroupRoutes(MONITORING_NAV_GROUP),
      ...navGroupRoutes(PAYMENTS_INVOICES_NAV_GROUP),
      ...navGroupRoutes(FACE_RECOGNITION_NAV_GROUP),
      {
        path: '/system/app-downloads',
        meta: {
          title: 'menu.appDownloads',
          icon: 'QrcodeOutlined',
          keepAlive: true,
          accessKey: 'canViewAppDownloads',
        },
        element: <SystemAppDownloadsPage />,
      },
      {
        // 旧地址兼容：WPF 版本已并入版本发布中心，书签与历史链接跳到 WPF 终端。
        path: '/system/wpf-versions',
        meta: {
          title: 'menu.appDownloads',
          hidden: true,
          accessKey: 'canViewAppDownloads',
          activeMenu: '/system/app-downloads',
        },
        element: <Navigate replace to="/system/app-downloads?view=wpf" />,
      },
    ],
  },
  {
    path: '/domestic-purchase',
    meta: {
      title: 'menu.domesticPurchase',
      icon: 'ShoppingCartOutlined',
    },
    children: [
      {
        path: '/domestic-purchase/china-suppliers',
        meta: {
          title: 'menu.chinaSuppliers',
          icon: 'BankOutlined',
          keepAlive: true,
          accessKey: 'canManageDomesticSuppliers',
        },
        element: <DomesticChinaSuppliersPage />,
      },
      {
        path: '/domestic-purchase/domestic-products',
        meta: {
          title: 'menu.domesticProducts',
          icon: 'AppstoreOutlined',
          keepAlive: true,
          accessKey: 'canReadProduct',
        },
        element: <DomesticProductsPage />,
      },
      {
        path: '/domestic-purchase/prefix-code-management',
        meta: {
          title: 'menu.prefixCodeManagement',
          icon: 'NumberOutlined',
          keepAlive: true,
          accessKey: 'canManageDomesticPrefixCodes',
        },
        element: <ProductPrefixCodeManagementPage />,
      },
      {
        path: '/domestic-purchase/product-creation',
        meta: {
          title: 'menu.productCreation',
          icon: 'BuildOutlined',
          keepAlive: true,
          accessKey: 'canManageDomesticProducts',
        },
        element: <ProductCreationPage />,
      },
      {
        path: '/domestic-purchase/product-import',
        meta: {
          title: 'menu.productImport',
          icon: 'InboxOutlined',
          keepAlive: true,
          accessKey: 'canManageDomesticProducts',
        },
        element: <ProductImportPage />,
      },
    ],
  },
  {
    path: '/warehouse',
    meta: {
      title: 'menu.warehouse',
      icon: 'DatabaseOutlined',
    },
    children: [
      {
        path: '/warehouse/store-orders',
        meta: {
          title: 'menu.storeOrders',
          icon: 'ReconciliationOutlined',
          keepAlive: true,
          accessKey: 'canManageWarehouseOrders',
        },
        element: <StoreOrdersPage />,
      },
      {
        // 仓库配货跟着分店库存的开关走：一家店都没启用时不显示入口，这件事只有后端菜单知道。
        // 所以这里标 hidden，入口只由后端菜单给；不标的话后端少这一项会让整个菜单退回本地版（menuFallback）。
        path: '/warehouse/store-allocation',
        meta: {
          title: 'menu.storeAllocation',
          icon: 'ShopOutlined',
          hidden: true,
          keepAlive: true,
          accessKey: 'canUseStoreAllocation',
        },
        element: <StoreAllocationPage />,
      },
      {
        path: '/warehouse/preorders',
        meta: {
          title: 'menu.preorders',
          icon: 'GiftOutlined',
          keepAlive: true,
          accessKey: 'canManageWarehouseOrders',
        },
        element: <PreordersPage />,
      },
      {
        path: '/warehouse/preorders/activations/:activationGuid',
        meta: {
          title: 'menu.preorderActivationDetail',
          hidden: true,
          accessKey: 'canManageWarehouseOrders',
          activeMenu: '/warehouse/preorders',
        },
        element: <PreorderActivationDetailPage />,
      },
      {
        path: '/warehouse/store-order-import-price-variance',
        meta: {
          title: 'menu.storeOrderImportPriceVariance',
          icon: 'BarChartOutlined',
          keepAlive: true,
          accessKey: 'canManageStoreOrderImportPriceVariance',
        },
        element: <StoreOrderImportPriceVariancePage />,
      },
      {
        // 仓库打包：总仓扫码装箱 / 组托盘 / 发往分店，页面只显示总仓；与「收银管理 → 分店打包」共用同一个页面组件、分开授权。
        path: '/warehouse/packing',
        meta: {
          title: 'menu.warehousePacking',
          icon: 'InboxOutlined',
          keepAlive: true,
          accessKey: 'canUseWarehousePacking',
        },
        element: <PackingPage side="warehouse" />,
      },
      {
        path: '/warehouse/store-order/detail/:id',
        meta: {
          title: 'menu.storeOrderDetail',
          hidden: true,
          keepAlive: true,
          accessKey: 'canManageWarehouseOrders',
          activeMenu: '/warehouse/store-orders',
          dynamicTitle: () => i18n.t('menu.storeOrderDetail'),
        },
        element: <StoreOrderDetailPage />,
      },
      {
        path: '/warehouse/store-order/picking/:id',
        meta: {
          title: 'menu.pickingList',
          hidden: true,
          keepAlive: true,
          accessKey: 'canManageWarehouseOrders',
          activeMenu: '/warehouse/store-orders',
          dynamicTitle: () => i18n.t('menu.pickingList'),
        },
        element: <StoreOrderPickingListPage />,
      },
      {
        // 分单拣货单（A4 每人一页）：?orders=订单GUID[,…]&segment=段号，由拣货分配卡片与批量分配打开。
        path: '/warehouse/store-order/picking-slips',
        meta: {
          title: 'menu.pickingSlips',
          hidden: true,
          accessKey: 'canManageWarehouseOrders',
          activeMenu: '/warehouse/store-orders',
          dynamicTitle: () => i18n.t('menu.pickingSlips'),
        },
        element: <StoreOrderPickingSlipsPage />,
      },
      {
        path: '/warehouse/store-order/invoice/:id',
        meta: {
          title: 'menu.invoice',
          hidden: true,
          keepAlive: true,
          accessKey: 'canManageWarehouseOrders',
          activeMenu: '/warehouse/store-orders',
          dynamicTitle: () => i18n.t('menu.invoice'),
        },
        element: <StoreOrderInvoicePage />,
      },
      {
        path: '/warehouse/containers',
        meta: {
          title: 'menu.containers',
          icon: 'InboxOutlined',
          keepAlive: true,
          accessKey: 'canViewContainers',
        },
        element: <ContainersPage />,
      },
      {
        path: '/warehouse/container/detail/:containerGuid',
        meta: {
          title: 'menu.containerDetail',
          hidden: true,
          keepAlive: true,
          accessKey: 'canViewContainers',
          activeMenu: '/warehouse/containers',
          dynamicTitle: () => i18n.t('menu.containerDetail'),
        },
        element: <ContainerDetailPage />,
      },
      {
        path: '/warehouse/container/allocation-sales/:containerGuid',
        meta: {
          title: '货柜配销数据',
          hidden: true,
          keepAlive: true,
          accessKey: 'canViewContainers',
          activeMenu: '/warehouse/containers',
          dynamicTitle: () => '货柜配销数据',
        },
        element: <ContainerAllocationSalesPage />,
      },
      {
        path: '/warehouse/products',
        meta: {
          title: 'menu.warehouseProducts',
          icon: 'AppstoreOutlined',
          keepAlive: true,
          accessKey: 'canManageWarehouseProducts',
        },
        element: <WarehouseProductsPage />,
      },
      {
        path: '/warehouse/products/retail-price-changes',
        meta: {
          title: 'warehouse.retailPriceChanges.title',
          hidden: true,
          keepAlive: true,
          accessKey: 'canManageWarehouseProducts',
          activeMenu: '/warehouse/products',
        },
        element: <RetailPriceChangesPage />,
      },
      {
        // 静态路径必须排在 :productCode 动态路由之前，否则会被当成商品编码匹配。
        path: '/warehouse/products/price-update-tasks',
        meta: {
          title: 'warehouse.priceUpdateTasks.title',
          hidden: true,
          keepAlive: true,
          accessKey: 'canManageWarehouseProducts',
          activeMenu: '/warehouse/products',
        },
        element: <PriceUpdateTasksPage />,
      },
      {
        path: '/warehouse/products/:productCode/records',
        meta: {
          title: 'menu.warehouseProductRecords',
          hidden: true,
          keepAlive: true,
          accessKey: 'canManageWarehouseProducts',
          activeMenu: '/warehouse/products',
          dynamicTitle: () => i18n.t('menu.warehouseProductRecords'),
        },
        element: <WarehouseProductRecordsPage />,
      },
      {
        path: '/warehouse/categories',
        meta: {
          title: 'menu.categories',
          icon: 'TagsOutlined',
          keepAlive: true,
          accessKey: 'canManageWarehouseCategories',
        },
        element: <WarehouseCategoriesPage />,
      },
      {
        path: '/warehouse/locations',
        meta: {
          title: 'menu.warehouseLocations',
          icon: 'EnvironmentOutlined',
          keepAlive: true,
          accessKey: 'canManageWarehouseLocations',
        },
        element: <WarehouseLocationsPage />,
      },
      {
        path: '/warehouse/product-grade-management',
        meta: {
          title: 'menu.productGradeManagement',
          icon: 'TrophyOutlined',
          keepAlive: true,
          accessKey: 'canManageWarehouseProducts',
        },
        element: <ProductGradeManagementPage />,
      },
      {
        // 商品陈列图：菜单放在「仓库管理」下（排在最后），地址仍是 /pos-admin/planograms，
        // 书签、已打开的方案页签和设计器地址都不变；菜单挂在哪个分组下只由路由树的父节点决定，和地址前缀无关。
        // Planogram.View 即可进入（Edit / Manage 隐含 View）；页内页签与按钮再按 canEditPlanogram / canManagePlanogram 显隐。
        // 保活：切走再回来保留页签、筛选与分页。仓库员工的受限菜单是写死的白名单，不包含这一项。
        path: '/pos-admin/planograms',
        meta: {
          title: 'menu.planogram',
          icon: 'PictureOutlined',
          keepAlive: true,
          accessKey: 'canViewPlanogram',
        },
        element: <PosAdminPlanogramPage />,
      },
      {
        // 陈列方案设计器：从「商品陈列图」的方案列表「打开」进入，不进菜单；每个方案一个页签（保活缓存键 = 路径），
        // 方案 guid 在页面里经保活路由上下文读取。查看权限即可进入（只读），编辑能力页内再按 canEditPlanogram 控制。
        // 跟着「商品陈列图」挂在「仓库管理」下：打开设计器时展开仓库管理、高亮商品陈列图。
        path: '/pos-admin/planograms/:guid/design',
        meta: {
          title: 'menu.planogramDesigner',
          hidden: true,
          keepAlive: true,
          accessKey: 'canViewPlanogram',
          activeMenu: '/pos-admin/planograms',
          dynamicTitle: () => i18n.t('menu.planogramDesigner'),
        },
        element: <PosAdminPlanogramDesignerPage />,
      },
    ],
  },
  {
    // 供应商节日预订单（KFC / Dats / Brazco 圣诞、万圣节订单表）
    path: '/seasonal-preorders',
    meta: {
      title: 'menu.seasonalPreorders',
      icon: 'GiftOutlined',
    },
    children: [
      {
        path: '/supplier-preorder-ordering',
        meta: { title: 'menu.supplierPreorderOrdering', icon: 'ShoppingCartOutlined', accessKey: 'canOrderSupplierPreorders' },
        element: <SupplierPreorderOrderingPage />,
      },
      {
        path: '/supplier-preorder-ordering/:formGuid',
        meta: { title: 'menu.supplierPreorderOrderForm', hidden: true, accessKey: 'canOrderSupplierPreorders', activeMenu: '/supplier-preorder-ordering' },
        element: <SupplierPreorderOrderFormPage />,
      },
      {
        path: '/supplier-preorders',
        meta: { title: 'menu.supplierPreorders', icon: 'FileExcelOutlined', keepAlive: true, accessKey: 'canManageSupplierPreorders' },
        element: <SupplierPreorderAdminPage />,
      },
      {
        path: '/supplier-preorders/import',
        meta: { title: 'menu.supplierPreorderImport', hidden: true, accessKey: 'canManageSupplierPreorders', activeMenu: '/supplier-preorders' },
        element: <SupplierPreorderImportPage />,
      },
      {
        path: '/supplier-preorders/forms/:formGuid',
        meta: { title: 'menu.supplierPreorderFormDetail', hidden: true, accessKey: 'canManageSupplierPreorders', activeMenu: '/supplier-preorders' },
        element: <SupplierPreorderFormDetailPage />,
      },
      {
        path: '/supplier-preorders/orderers',
        meta: { title: 'menu.supplierPreorderOrderers', icon: 'TeamOutlined', accessKey: 'canManageSupplierPreorders' },
        element: <SupplierPreorderOrderersPage />,
      },
    ],
  },
  {
    path: '/executive-sales-intelligence',
    meta: {
      title: 'menu.executiveSalesIntelligence',
      icon: 'BarChartOutlined',
      accessKey: 'canViewSalesIntelligence',
    },
    children: [
      {
        path: '/executive-sales-intelligence/overview',
        meta: {
          title: 'menu.salesData',
          icon: 'DashboardOutlined',
          keepAlive: true,
          accessKey: 'canViewSalesData',
        },
        element: <ExecutiveSalesIntelligencePage />,
      },
      {
        path: '/executive-sales-intelligence/sales-detail-v2',
        meta: {
          title: 'menu.salesDetail',
          icon: 'FileTextOutlined',
          keepAlive: true,
          accessKey: 'canViewSalesDetail',
        },
        element: <SalesDetailAnalysisPage />,
      },
      {
        path: '/executive-sales-intelligence/compact-sales-board',
        meta: {
          title: 'menu.compactSalesBoard',
          icon: 'BarChartOutlined',
          keepAlive: true,
          accessKey: 'canViewCompactSalesBoard',
        },
        element: <CompactSalesBoardPage />,
      },
      {
        path: '/executive-sales-intelligence/monthly-daily-sales-download',
        meta: {
          title: 'menu.monthlyDailySalesDownload',
          icon: 'DownloadOutlined',
          keepAlive: true,
          accessKey: 'canViewMonthlyDailySalesDownload',
        },
        element: <MonthlyDailySalesDownloadPage />,
      },
      {
        path: '/executive-sales-intelligence/holiday-sales-report',
        meta: {
          title: 'menu.holidaySalesReport',
          icon: 'GiftOutlined',
          keepAlive: true,
          accessKey: 'canViewHolidaySalesReport',
        },
        element: <HolidaySalesReportPage />,
      },
      {
        path: '/executive-sales-intelligence/product-movement-report',
        meta: {
          title: 'menu.productMovementReport',
          icon: 'ReconciliationOutlined',
          keepAlive: true,
          accessKey: 'canViewProductMovementReport',
        },
        element: <ProductMovementReportPage />,
      },
      {
        // 进货销量分析：批量货号销量与分店进货销量分析合为一页两个标签，任一页权限即可进入。
        path: ADMIN_PURCHASE_SALES_PATH,
        meta: {
          title: 'menu.purchaseSalesAnalysis',
          icon: 'BarChartOutlined',
          keepAlive: true,
          accessKey: 'canViewPurchaseSalesAnalysis',
        },
        element: <PurchaseSalesAnalysisPage />,
      },
      {
        // 旧地址兼容：批量货号销量已并入进货销量分析，书签与历史链接跳到对应标签。
        path: '/executive-sales-intelligence/batch-product-sales-analysis',
        meta: {
          title: 'menu.batchProductSalesAnalysis',
          hidden: true,
          accessKey: 'canViewPurchaseSalesAnalysis',
        },
        element: <Navigate replace to={buildAdminPurchaseSalesTabPath('batch')} />,
      },
      {
        path: '/executive-sales-intelligence/warehouse-product-flow-analysis',
        meta: {
          title: 'menu.warehouseProductFlowAnalysis',
          icon: 'BarChartOutlined',
          keepAlive: true,
          accessKey: 'canViewWarehouseProductFlowAnalysis',
        },
        element: <WarehouseProductFlowAnalysisPage />,
      },
      {
        path: '/executive-sales-intelligence/local-product-sales-analysis',
        meta: {
          title: 'menu.localProductSalesAnalysis',
          icon: 'BarChartOutlined',
          keepAlive: true,
          accessKey: 'canViewLocalProductSalesAnalysis',
        },
        element: <LocalProductSalesAnalysisPage />,
      },
      {
        // 旧地址兼容：分店进货销量分析已并入进货销量分析，书签与历史链接跳到对应标签。
        path: '/executive-sales-intelligence/local-supplier-purchase-sales-analysis',
        meta: {
          title: 'menu.localSupplierPurchaseSalesAnalysis',
          hidden: true,
          accessKey: 'canViewPurchaseSalesAnalysis',
        },
        element: <Navigate replace to={buildAdminPurchaseSalesTabPath('store')} />,
      },
      {
        path: '/executive-sales-intelligence/product-sales-analysis',
        meta: {
          title: 'menu.warehouseProductFlowAnalysis',
          hidden: true,
          accessKey: 'canViewWarehouseProductFlowAnalysis',
        },
        element: <Navigate replace to="/executive-sales-intelligence/warehouse-product-flow-analysis" />,
      },
      {
        path: '/executive-sales-intelligence/purchase-amount-dashboard',
        meta: {
          title: 'menu.purchaseAmountDashboard',
          icon: 'DollarOutlined',
          keepAlive: true,
          accessKey: 'canViewPurchaseAmountDashboard',
        },
        element: <PurchaseAmountDashboardPage />,
      },
    ],
  },
  {
    path: '/pos-admin',
    meta: {
      title: 'menu.posAdmin',
      icon: 'WalletOutlined',
    },
    children: [
      {
        path: '/pos-admin/suppliers',
        meta: {
          title: 'menu.suppliers',
          icon: 'ShopOutlined',
          keepAlive: true,
          accessKey: 'canViewAustralianSuppliers',
        },
        element: <PosAdminSupplierManagementPage />,
      },
      ...navGroupRoutes(PRODUCTS_PRICING_NAV_GROUP),
      ...navGroupRoutes(SETTLEMENT_CASH_NAV_GROUP),
      {
        path: '/pos-admin/advertisements',
        meta: {
          title: 'menu.advertisements',
          icon: 'PictureOutlined',
          keepAlive: true,
          accessKey: 'canManageAdvertisements',
        },
        element: <PosAdminAdvertisementsPage />,
      },
      // 排班考勤（含考勤审核）合并为一个侧栏菜单项，标签沿用原地址。
      ...navGroupRoutes(SCHEDULE_ATTENDANCE_NAV_GROUP),
      {
        path: '/pos-admin/cash-register-users',
        meta: {
          title: 'menu.cashRegisterUsers',
          icon: 'UserOutlined',
          // 不在 Web 侧栏显示；路由保留，旧链接与书签仍可直接打开。
          hidden: true,
          keepAlive: true,
          accessKey: 'canManageStoreOps',
        },
        element: <PosAdminCashRegisterUsersPage />,
      },
      {
        path: '/pos-admin/operation-logs',
        meta: {
          title: 'menu.operationLogs',
          icon: 'FileTextOutlined',
          keepAlive: true,
          accessKey: 'canViewEmployeeOperationLogs',
        },
        element: <PosAdminEmployeeLogsPage />,
      },
      {
        // 分店客流统计（StoreTraffic.View）：与后端 NavigationService 一致，放在员工操作日志之后。
        path: '/pos-admin/store-traffic',
        meta: {
          title: 'menu.storeTraffic',
          icon: 'LineChartOutlined',
          keepAlive: true,
          accessKey: 'canViewStoreTraffic',
        },
        element: <PosAdminStoreTrafficPage />,
      },
      {
        // 旧「考勤审核」地址（书签、分享链接、工时页「去审核」）转到排班考勤页内的「考勤审核」子标签。
        path: '/pos-admin/attendance-review',
        meta: {
          title: 'menu.attendanceReview',
          hidden: true,
          accessKey: 'canReviewAttendance',
          activeMenu: '/pos-admin/attendance',
        },
        element: <Navigate to="/pos-admin/schedule-attendance?tab=review" replace />,
      },
      {
        // 旧「老系统操作日志」地址（书签、分享链接）转到合并页的老收银来源。
        path: '/pos-admin/legacy-employee-logs',
        meta: {
          title: 'menu.operationLogs',
          hidden: true,
          accessKey: 'canViewLegacyEmployeeLogs',
          activeMenu: '/pos-admin/operation-logs',
        },
        element: <Navigate to="/pos-admin/operation-logs?source=legacy" replace />,
      },
      {
        path: '/pos-admin/linkly-settlements/:id',
        meta: {
          title: 'menu.linklySettlementDetail',
          hidden: true,
          accessKey: 'isAdmin',
          activeMenu: SETTLEMENT_CASH_NAV_GROUP.path,
          dynamicTitle: () => i18n.t('menu.linklySettlementDetail'),
        },
        element: <LinklySettlementDetailPage />,
      },
      {
        // 节日贺卡分店填报统计：表格 + 单店明细抽屉（抽屉用 ?store=<分店编码> 保持，可深链）；独立权限 SeasonalCards.Remaining.ViewAllStores。
        path: '/pos-admin/seasonal-card-stats',
        meta: {
          title: 'menu.seasonalCardStats',
          icon: 'GiftOutlined',
          keepAlive: true,
          accessKey: 'canViewSeasonalCardStats',
        },
        element: <SeasonalCardStatsPage />,
      },
      {
        path: '/pos-admin/sales-orders',
        meta: {
          title: 'menu.salesOrders',
          icon: 'FileDoneOutlined',
          keepAlive: true,
          accessKey: 'canReadOrder',
        },
        element: <PosmSalesOrdersPage />,
      },
      {
        path: '/pos-admin/local-supplier-invoices',
        meta: {
          title: 'menu.localSupplierInvoices',
          icon: 'ReconciliationOutlined',
          keepAlive: true,
          accessKey: 'canManageLocalPurchase',
        },
        element: <LocalSupplierInvoicesPage />,
      },
      {
        // 分店库存按分店启用：名下一家启用的店都没有时不显示入口，这件事只有后端菜单知道。
        // 所以这里标 hidden，入口只由后端菜单给；不标的话后端少这一项会让整个菜单退回本地版（menuFallback）。
        path: '/pos-admin/store-inventory',
        meta: {
          title: 'menu.storeInventory',
          icon: 'DatabaseOutlined',
          hidden: true,
          keepAlive: true,
          accessKey: 'canViewStoreInventory',
        },
        element: <StoreInventoryPage />,
      },
      {
        // 供应商订货推荐：和分店库存一样跟着分店启用库存走，入口只由后端菜单给（hidden 的原因见上）。
        path: '/pos-admin/store-reorder',
        meta: {
          title: 'menu.storeReorder',
          icon: 'ShoppingCartOutlined',
          hidden: true,
          keepAlive: true,
          accessKey: 'canViewStoreReorder',
        },
        element: <StoreReorderPage />,
      },
      {
        // 分店打包：打包台 / 箱 / 托盘 / 到货签收 / 商品位置 / 存放位置 / 运输公司，一个页面七个标签，只显示账号所属的分店。
        // 放在「收银管理」组里，只认 StorePacking.Use；总仓打包在「仓库管理 → 仓库打包」（/warehouse/packing）。
        path: '/packing',
        meta: {
          title: 'menu.storePacking',
          icon: 'InboxOutlined',
          keepAlive: true,
          accessKey: 'canUseStorePacking',
        },
        element: <PackingPage side="store" />,
      },
      {
        // 旧地址兼容：页面已挪到销售看板，书签与历史链接重定向到新路径。
        path: '/pos-admin/local-supplier-purchase-sales-analysis',
        meta: {
          title: 'menu.localSupplierPurchaseSalesAnalysis',
          hidden: true,
          accessKey: 'canViewPurchaseSalesAnalysis',
        },
        element: <Navigate replace to={buildAdminPurchaseSalesTabPath('store')} />,
      },
      {
        // 旧「查看」页（店长用）已并入进货单明细页：书签与历史链接重定向到同一张单的新地址。
        path: '/pos-admin/invoice-detail/:id',
        meta: {
          title: 'menu.invoiceDetail',
          hidden: true,
          accessKey: 'canManageLocalPurchase',
          activeMenu: '/pos-admin/local-supplier-invoices',
        },
        element: <LegacyInvoiceDetailRedirect />,
      },
      {
        path: '/pos-admin/local-supplier-invoices/:id/sales-analysis',
        meta: {
          title: 'menu.localSupplierInvoiceSalesAnalysis',
          hidden: true,
          keepAlive: true,
          accessKey: 'canManageLocalPurchase',
          activeMenu: '/pos-admin/local-supplier-invoices',
          dynamicTitle: () => i18n.t('menu.localSupplierInvoiceSalesAnalysis', '进货单销量分析'),
        },
        element: <LocalSupplierInvoiceSalesAnalysisPage />,
      },
      {
        // 进货单明细页：编辑权限看到完整工作台，只有查看权限（如店长）看到同一页面的只读视图。
        path: '/pos-admin/local-supplier-invoices/:id',
        meta: {
          title: 'menu.invoiceDetail',
          hidden: true,
          keepAlive: true,
          accessKey: 'canManageLocalPurchase',
          activeMenu: '/pos-admin/local-supplier-invoices',
          dynamicTitle: () => i18n.t('menu.invoiceDetail'),
        },
        element: <InvoiceEditPage />,
      },
    ],
  },
]

function flattenAllRoutes(routes: AppRouteItem[]): AppRouteItem[] {
  return routes.flatMap((route) => {
    if (route.children?.length) {
      return [route, ...flattenAllRoutes(route.children)]
    }
    return [route]
  })
}

function flattenLeafRoutes(routes: AppRouteItem[], parentPaths: string[] = []): LeafEntry[] {
  return routes.flatMap((route) => {
    const currentPaths = [...parentPaths, route.path]
    if (route.children?.length) {
      return flattenLeafRoutes(route.children, currentPaths)
    }
    return [{ route, parentPaths }]
  })
}

const leafEntries = flattenLeafRoutes(appRoutes)
const allRoutes = flattenAllRoutes(appRoutes)
const titleMap = new Map(allRoutes.map((route) => [route.path, route.meta.title]))

function canAccessRoute(meta: AppRouteMeta, access: AccessControl) {
  if (meta.accessKey && access[meta.accessKey] !== true) {
    return false
  }
  if (meta.anyAccessKeys?.length) {
    return meta.anyAccessKeys.some((key) => access[key] === true)
  }
  return true
}

export function resolveRoute(pathname: string) {
  for (const entry of leafEntries) {
    const matched = matchPath({ path: entry.route.path, end: true }, pathname)
    if (matched) {
      return {
        ...entry.route,
        parentPaths: entry.parentPaths,
        params: matched.params as Record<string, string>,
      } satisfies ResolvedRoute
    }
  }
  return null
}

export function getCurrentRoute(pathname: string, access: AccessControl) {
  const route = resolveRoute(pathname)
  if (!route) {
    return null
  }

  if (!canAccessRoute(route.meta, access)) {
    return {
      ...route,
      element: <ForbiddenPage />,
    }
  }

  return route
}

export function getCurrentElement(pathname: string, access: AccessControl) {
  return getCurrentRoute(pathname, access)?.element ?? <NotFoundPage />
}

export function getOpenMenuKeys(pathname: string, access: AccessControl) {
  return getCurrentRoute(pathname, access)?.parentPaths ?? []
}

export function getSelectedMenuKeys(pathname: string, access: AccessControl) {
  const route = getCurrentRoute(pathname, access)
  if (!route) {
    return []
  }
  return [route.meta.activeMenu || route.path]
}

function buildMenusInternal(routes: AppRouteItem[], access: AccessControl): MenuProps['items'] {
  return routes
    .map((route) => {
      if (route.meta.hidden) {
        return null
      }

      const hasRouteChildren = Boolean(route.children?.length)
      const children = hasRouteChildren ? buildMenusInternal(route.children!, access) : undefined
      const hasChildren = Boolean(children?.length)
      const hasSelfAccess = canAccessRoute(route.meta, access)

      if (
        !shouldIncludeLocalMenuRoute({
          hasRouteChildren,
          hasVisibleChildren: hasChildren,
          hasSelfAccess,
        })
      ) {
        return null
      }

      return {
        key: route.path,
        icon: route.meta.icon ? iconMap[route.meta.icon as keyof typeof iconMap] : undefined,
        label: i18n.t(route.meta.title),
        children,
      }
    })
    .filter(Boolean) as MenuProps['items']
}

function isWarehouseStaffNavigationLimited(access: AccessControl) {
  return (
    access.isWarehouseStaff &&
    !access.isAdmin &&
    !access.isWarehouseManager &&
    (access.hasRole('WarehouseStaff') || access.hasRole('仓库员工'))
  )
}

function buildWarehouseStaffMenus(access: AccessControl): MenuProps['items'] {
  const menus: NonNullable<MenuProps['items']> = []
  // 仓库员工侧边栏的仓库组只保留分店订货列表和仓库打包；首柜价差异属于仓库管理员报表，不跟随只读订货入口开放。
  const warehouseChildren: NonNullable<MenuProps['items']> = []
  if (access.canManageWarehouseOrders) {
    warehouseChildren.push({
      key: '/warehouse/store-orders',
      icon: iconMap.ReconciliationOutlined,
      label: i18n.t('menu.storeOrders'),
    })
  }
  if (access.canUseWarehousePacking) {
    warehouseChildren.push({ key: '/warehouse/packing', icon: iconMap.InboxOutlined, label: i18n.t('menu.warehousePacking') })
  }
  if (warehouseChildren.length > 0) {
    menus.push({
      key: '/warehouse',
      icon: iconMap.DatabaseOutlined,
      label: i18n.t('menu.warehouse'),
      children: warehouseChildren,
    })
  }
  if (access.canUseStorePacking) {
    // 分店打包：仓库员工一般没有；单独授了 StorePacking.Use 时仍在「收银管理」组下，组里其他页面不对仓库员工开放。
    menus.push({
      key: '/pos-admin',
      icon: iconMap.WalletOutlined,
      label: i18n.t('menu.posAdmin'),
      children: [{ key: '/packing', icon: iconMap.InboxOutlined, label: i18n.t('menu.storePacking') }],
    })
  }
  return menus
}

export function buildMenus(access: AccessControl, navigationMenu?: NavigationMenuDto[]) {
  const localMenus = isWarehouseStaffNavigationLimited(access)
    ? [
        ...(buildWarehouseStaffMenus(access) ?? []),
        // 显式授权的销售页补充到仓库员工菜单，其他业务仍沿用原有白名单。
        ...(buildMenusInternal(appRoutes.filter(route => route.path === '/executive-sales-intelligence'), access) ?? []),
      ]
    : buildMenusInternal(appRoutes, access)
  if (navigationMenu !== undefined) {
    return chooseNavigationMenus(localMenus, buildMenusFromBackend(navigationMenu))
  }
  return localMenus
}

function buildMenusFromBackend(nodes: NavigationMenuDto[]): MenuProps['items'] {
  return nodes.map((node) => ({
    key: node.path,
    icon: node.icon ? iconMap[node.icon as keyof typeof iconMap] : undefined,
    label: i18n.t(node.titleKey),
    children: node.children?.length ? buildMenusFromBackend(node.children) : undefined,
  }))
}

export function getBreadcrumbItems(pathname: string, access: AccessControl, currentTabTitle?: string) {
  const route = getCurrentRoute(pathname, access)
  if (!route) {
    return [{ title: i18n.t('menu.pageNotFound') }]
  }

  const titles = [...route.parentPaths]
    .map((path) => titleMap.get(path))
    .filter((item): item is string => Boolean(item))
    .map((key) => i18n.t(key))

  // 合并页：面包屑为「父菜单 / 合并页 / 当前标签」；顶部页签标题是合并页名，这里不用它。
  const navGroup = route.meta.navGroup
  if (navGroup) {
    const groupTitleKey = titleMap.get(navGroup)
    const groupTitles = groupTitleKey ? [i18n.t(groupTitleKey)] : []
    // 标签与合并页同名时（排班考勤 / 工时与工资的首个标签）只保留一级，避免面包屑重复。
    const tabTitle = i18n.t(route.meta.title)
    const tabTitles = route.path === navGroup || groupTitles.includes(tabTitle) ? [] : [tabTitle]
    return [...titles, ...groupTitles, ...tabTitles].map((title) => ({ title }))
  }

  const currentTitle = currentTabTitle || route.meta.dynamicTitle?.(route.params) || i18n.t(route.meta.title)
  return [...titles, currentTitle].map((title) => ({ title }))
}

export function toTabItem(pathname: string, access: AccessControl): TabItem | null {
  const route = getCurrentRoute(pathname, access)
  if (!route) {
    return null
  }
  // 旧地址兼容路由只做跳转：不生成页签，否则跳转后会留下一个与目标页同名的多余页签。
  if (isValidElement(route.element) && REDIRECT_ELEMENT_TYPES.has(route.element.type)) {
    return null
  }

  // 合并页：同组各标签共用一个顶部页签（key 为合并页菜单地址），path 跟随当前标签，点页签回到上次停留的标签。
  const navGroup = route.meta.navGroup
  if (navGroup) {
    return {
      key: navGroup,
      path: pathname,
      routePath: navGroup,
      title: i18n.t(titleMap.get(navGroup) ?? route.meta.title),
      closable: true,
      keepAlive: true,
    }
  }

  return {
    key: route.meta.affix ? route.path : pathname,
    path: pathname,
    routePath: route.path,
    title: route.meta.dynamicTitle?.(route.params) || i18n.t(route.meta.title),
    affix: route.meta.affix,
    closable: route.meta.closable !== false,
    keepAlive: route.meta.keepAlive,
  }
}

export function getAffixTabs(): TabItem[] {
  return leafEntries
    .filter((entry) => entry.route.meta.affix)
    .map((entry) => ({
      key: entry.route.path,
      path: entry.route.path,
      routePath: entry.route.path,
      title: i18n.t(entry.route.meta.title),
      affix: true,
      closable: false,
      keepAlive: entry.route.meta.keepAlive,
    }))
}

const navGroupPaths = new Set(NAV_GROUPS.map((group) => group.path))

/**
 * 本地存储里的旧页签归一化，两个方向都要管：
 * - 并入合并页：合并前按单页地址存的页签（如 /system/users）改成所属合并页的 key；
 * - 搬出合并页：页签是按合并页存的（key 是合并页地址），但它记住的地址后来成了独立页面
 *   （商品陈列图从「商品与价格」移到「仓库管理」），改回按自己的地址登记。不改的话，这个页签会顶着合并页的 key
 *   显示独立页面的标题，之后点合并页菜单还会复用它，出现「标题是商品陈列图、内容是商品与价格」的页签。
 *   记住的地址解析不到页面、或者现在只是跳转用的旧地址时不动它。
 * 同 key 只留第一个，避免升级后出现两个指向同一页面的顶部页签。
 */
export function normalizePersistedTabs(tabs: TabItem[]): TabItem[] {
  const seen = new Set<string>()
  const result: TabItem[] = []
  for (const tab of tabs) {
    const route = resolveRoute(tab.path)
    const navGroup = route?.meta.navGroup
    let next = tab
    if (navGroup) {
      next = { ...tab, key: navGroup, routePath: navGroup, title: i18n.t(titleMap.get(navGroup) ?? tab.title), keepAlive: true }
    } else if (
      route &&
      navGroupPaths.has(tab.key) &&
      // 只做跳转的旧地址（如考勤审核旧地址）不单独登记：toTabItem 也不给它生成页签，单独登记会多出一个点了就跳走的页签。
      // 保持原样即可，下次打开所属合并页时 ensureTab 会按 key 复用这个页签并纠正地址。
      !(isValidElement(route.element) && REDIRECT_ELEMENT_TYPES.has(route.element.type))
    ) {
      // 与 toTabItem 给独立页面生成的页签同口径：key 是地址，routePath 是路由模式，标题和保活按路由自己的设置。
      next = {
        ...tab,
        key: tab.path,
        routePath: route.path,
        title: route.meta.dynamicTitle?.(route.params) || i18n.t(route.meta.title),
        keepAlive: route.meta.keepAlive,
      }
    }
    if (seen.has(next.key)) continue
    seen.add(next.key)
    result.push(next)
  }
  return result
}
