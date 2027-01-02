import type { RoleMenuDefinition } from "./role-logic";

type MenuSource = Omit<RoleMenuDefinition, "title"> & { en: string; zh: string };
type MenuRow = [string, string, string, string[], Partial<MenuSource>?];

// 与 NavigationService 的 FullMenu / FullAppMenu 叶节点保持一一对应；父分组由可见叶节点自然决定。
const WEB_MENU: MenuSource[] = ([
  ["/dashboard", "Dashboard", "数据看板", ["Dashboard"]],
  ["/system/stores", "Stores", "分店管理", ["Stores.View"]],
  // 与 NavigationService 一致：Web 用户管理菜单只认 Users.ViewWebConsole，移动端 users（员工管理）用 Users.ViewStoreStaff，user-admin（用户管理）仍用 Users.View。
  ["/system/users", "Users", "用户管理", ["Users.ViewWebConsole"]],
  // Web「员工个人信息维护」页改认独立的 EmployeeProfiles.ViewManagedStore（与手机端「人员管理 > 资料」共用）。
  ["/system/employee-profiles", "Employee profiles", "员工档案", ["EmployeeProfiles.ViewManagedStore"]],
  ["/system/roles", "Roles", "角色管理", ["Roles.View"]],
  ["/system/permissions", "Permissions", "权限管理", ["Roles.View"]],
  ["/system/invoice-email-settings", "Invoice email settings", "发票邮箱设置", ["System.ManageSettings"]],
  ["/system/payment-terminal-settings", "Payment terminal settings", "支付终端设置", ["System.ManageSettings"]],
  ["/system/emergency-login-keys", "Emergency login keys", "紧急登录密钥", ["System.ManageSettings"]],
  ["/system/device-registration", "Device management", "设备管理", ["DeviceRegistration.View"]],
  ["/system/app-downloads", "App downloads", "应用下载", ["System.ViewAppDownloads"]],
  ["/system/wpf-versions", "WPF versions", "WPF 版本", ["System.ViewAppDownloads"]],
  ["/warehouse/store-orders", "Store orders", "分店订货", ["Warehouse.ManageOrders"]],
  ["/warehouse/preorders", "Preorders", "预订单", ["Warehouse.ManageOrders"]],
  ["/warehouse/store-order-import-price-variance", "Import price variance", "导入价格差异", ["Warehouse.ManageOrders"]],
  // 仓库打包（Web「仓库管理」组）：Warehouse.Packing；管理仓库 / 管理仓库订货按后端别名自动具备。
  ["/warehouse/packing", "Warehouse packing", "仓库打包", ["Warehouse.Packing", "Warehouse.Manage", "Warehouse.ManageOrders"]],
  ["/warehouse/containers", "Containers", "货柜管理", ["Container.View"]],
  ["/warehouse/products", "Warehouse products", "仓库商品", ["Warehouse.ManageProducts"]],
  ["/warehouse/categories", "Categories", "分类管理", ["Warehouse.ManageCategories"]],
  ["/warehouse/locations", "Locations", "库位管理", ["Warehouse.ManageLocations"]],
  ["/warehouse/product-grade-management", "Product grades", "商品等级", ["Warehouse.ManageProducts"]],
  // 商品陈列图是 Web「仓库管理」下的独立菜单项（地址仍是 /pos-admin/planograms）；与后端 FullMenu 一致，入口只认 Planogram.View（Edit / Manage 经后端别名自动满足）。
  ["/pos-admin/planograms", "Planograms", "商品陈列图", ["Planogram.View"]],
  ["/domestic-purchase/china-suppliers", "China suppliers", "国内供应商", ["DomesticPurchase.ManageSuppliers"]],
  ["/domestic-purchase/domestic-products", "Domestic products", "国内商品", ["Products.View"]],
  ["/domestic-purchase/prefix-code-management", "Prefix codes", "前缀编码", ["DomesticPurchase.ManagePrefixCodes"]],
  ["/domestic-purchase/product-creation", "Product creation", "商品创建", ["DomesticPurchase.ManageProducts"]],
  ["/domestic-purchase/product-import", "Product import", "商品导入", ["DomesticPurchase.ManageProducts"]],
  ["/executive-sales-intelligence/overview", "Sales overview", "销售概览", ["SalesDashboard.SalesData.View"]],
  ["/executive-sales-intelligence/sales-detail-v2", "Sales detail", "销售明细", ["SalesDashboard.SalesDetail.View"]],
  ["/executive-sales-intelligence/compact-sales-board", "Compact sales board", "销售简报", ["SalesDashboard.CompactBoard.View"]],
  ["/executive-sales-intelligence/monthly-daily-sales-download", "Monthly daily sales download", "月度日销售下载", ["SalesDashboard.MonthlyDailySalesDownload.View"]],
  ["/executive-sales-intelligence/holiday-sales-report", "Holiday sales report", "节日销售报告", ["SalesDashboard.HolidaySalesReport.View"]],
  ["/executive-sales-intelligence/product-movement-report", "Product movement", "商品流动", ["SalesDashboard.ProductMovement.View"]],
  ["/executive-sales-intelligence/warehouse-product-flow-analysis", "Warehouse product flow", "仓库商品流向", ["SalesDashboard.WarehouseFlow.View"]],
  ["/executive-sales-intelligence/local-product-sales-analysis", "Local product sales", "本地商品销售", ["SalesDashboard.LocalProductAnalysis.View"]],
  // 批量货号销量与分店进货销量分析已合并为「进货销量分析」双标签页，任一标签权限即显示入口。
  ["/executive-sales-intelligence/purchase-sales-analysis", "Purchase & sales analysis", "进货销量分析", ["SalesDashboard.BatchProductSales.View", "SalesDashboard.LocalSupplierPurchaseSales.View"]],
  ["/executive-sales-intelligence/purchase-amount-dashboard", "Purchase amount", "采购金额", ["SalesDashboard.PurchaseAmount.View"]],
  ["/pos-admin/suppliers", "Suppliers", "供应商", ["AustralianSuppliers.View"]],
  ["/pos-admin/products", "Product management", "商品管理", ["PosProducts.View"]],
  ["/pos-admin/store-product-price", "Store product prices", "分店商品价格", ["StoreProducts.View"]],
  ["/pos-admin/pricing-strategies", "Pricing strategies", "定价策略", ["PricingStrategy.View"]],
  ["/pos-admin/promotions", "Promotions", "促销管理", ["Promotions.View"]],
  ["/pos-admin/advertisements", "Advertisements", "广告管理", ["Advertisements.View"]],
  ["/pos-admin/cash-register-users", "Cashier barcodes", "收银用户", ["Store.ManageOperations"]],
  ["/pos-admin/operation-logs", "Operation logs", "操作日志", ["Permissions.PosTerminal.Audit.View"]],
  // 与后端 FullMenu 一致：分店客流统计（只有计数）2026-11-30 从人脸比对页挪出，只认 StoreTraffic.View（紧跟操作日志）。
  ["/pos-admin/store-traffic", "Store traffic", "分店客流统计", ["StoreTraffic.View"]],
  ["/pos-admin/linkly-settlements", "Linkly settlements", "Linkly 结算", [], { requireAdmin: true }],
  // 与后端 FullMenu 一致：日结记录只认独立权限码 DailyCloseRecords.View（紧跟 Linkly 结算）。
  ["/pos-admin/daily-closes", "Daily closes", "日结记录", ["DailyCloseRecords.View"]],
  // 分店现金管理（多店现金池、按日日结、存款、现金支出）：与移动端「现金」入口同一个 Cash.Overview.View。
  ["/pos-admin/store-cash", "Cash management", "现金管理", ["Cash.Overview.View"]],
  // 与后端 FullMenu 一致：节日贺卡分店填报统计只认 SeasonalCards.Remaining.ViewAllStores（店长的填报权限不能打开）。
  ["/pos-admin/seasonal-card-stats", "Seasonal card stats", "节日贺卡填报统计", ["SeasonalCards.Remaining.ViewAllStores"]],
  ["/pos-admin/schedule-attendance", "Rosters and attendance", "排班考勤", ["Attendance.Schedule.ViewStore"]],
  // 与后端 FullMenu 一致：MYOB 对接页任一权限可进（页内各页签再按各自权限显示）：连接 / 分店映射、员工绑定、发薪公司。
  ["/pos-admin/myob", "MYOB integration", "MYOB 对接", ["Myob.Connection.Manage", "Myob.Employee.Bind", "Myob.Payslip.ViewManagedStore", "Myob.Payslip.ViewAllStores", "Attendance.Payroll.Edit"]],
  ["/pos-admin/sales-orders", "Sales orders", "销售订单", ["Orders.View"]],
  ["/pos-admin/local-supplier-invoices", "Local supplier invoices", "本地供应商发票", ["LocalPurchase.View"]],
  // 分店库存：凭 Inventory.View；名下没有店启用库存时，后端会把这一项从菜单里去掉。
  ["/pos-admin/store-inventory", "Store stock", "分店库存", ["Inventory.View"]],
  // 分店打包（Web「收银管理」组）：只认 StorePacking.Use；总仓打包在「仓库管理 → 仓库打包」。
  ["/packing", "Store packing", "分店打包", ["StorePacking.Use"]],
] as MenuRow[]).map(toSource("web"));

const MOBILE_MENU: MenuSource[] = ([
  ["home", "Home", "首页", ["Orders.Create"]],
  ["orders", "Orders", "订单", ["OrderFront", "Orders.View", "Warehouse.ManageOrders", "Warehouse.Manage"]],
  ["sales-orders", "POS orders", "POS 订单", ["SalesOrders.View"]],
  ["cart", "Cart", "购物车", ["Orders.Create"]],
  // 与后端 FullAppMenu 的 supplier-assistant 一致：只认 OrderFront.View（订货助手接口对非管理员同样要求它）。
  ["supplier-assistant", "Ordering assistant", "订货助手", ["OrderFront"]],
  ["warehouse", "Products & locations", "商品和货位管理", ["Warehouse.ManageProducts"]],
  ["containers", "Containers", "货柜管理", ["Container.View"]],
  // 与后端 FullAppMenu 的 AnyPermissions 一致：拣货专用权限，或管理仓库 / 管理仓库订货任一即可见。
  ["warehouse-picking", "Order picking", "订单拣货", ["Warehouse.Picking", "Warehouse.Manage", "Warehouse.ManageOrders"]],
  // 与后端 FullAppMenu 一致：仓库打包认 Warehouse.Packing 或管理仓库 / 管理仓库订货；分店打包只认 StorePacking.Use。
  ["warehouse-packing", "Warehouse packing", "仓库打包", ["Warehouse.Packing", "Warehouse.Manage", "Warehouse.ManageOrders"]],
  ["packing", "Store packing", "分店打包", ["StorePacking.Use"]],
  ["domestic-purchase", "China purchasing", "国内采购", ["DomesticPurchase.ManageProducts"]],
  ["local-supplier-invoices", "Local supplier invoices", "本地供应商发票", ["LocalPurchase.MobileView", "LocalPurchase.View"]],
  // 与后端 FullAppMenu 的 store-inventory 一致：只认 Inventory.View；店员打卡上班后自动出现，不在角色菜单里体现。
  ["store-inventory", "Store stock", "库存管理", ["Inventory.View"]],
  // 与后端 FullAppMenu 的 store-reorder 一致：只认 Inventory.Reorder；店员打卡上班后自动出现，不在角色菜单里体现。
  ["store-reorder", "Reorder suggestions", "订货推荐", ["Inventory.Reorder"]],
  ["advertisements", "Advertisements", "广告", ["Advertisements.View"]],
  ["promotions", "Promotions", "促销", ["Promotions.View"]],
  ["product-query", "Product query", "商品查询", ["StoreProducts.View"]],
  ["seasonal-product-insights", "Seasonal products", "季节商品查询", ["SeasonalProductInsights.View"]],
  // 与后端 FullAppMenu 的 traffic-stats 一致：只认 StoreTraffic.View（只读计数，不含生物信息；取代已下线的 FaceMatch.Traffic.View）。
  ["traffic-stats", "Store traffic", "分店客流", ["StoreTraffic.View"]],
  // 与后端 FullAppMenu 的 pricing-strategies 一致：只认 PricingStrategy.View（Edit 只决定页面里能不能改，不决定入口）。
  ["pricing-strategies", "Pricing rules", "自动价格策略", ["PricingStrategy.View"]],
  // 与后端 FullAppMenu 的 special-product-categories 一致：入口按「管理特殊商品」授权（页面内的读接口另按 View 校验）。
  ["special-product-categories", "Special product categories", "特殊商品分类", ["Permissions.PosTerminal.SpecialProducts.Manage"]],
  ["container-new-products", "HB new arrivals", "HB新品", ["Container.MobileNewProductsView"]],
  ["installment-orders", "Lay-by orders", "分期订单", ["InstallmentOrders.View"]],
  ["store-vouchers", "Store vouchers", "门店代金券", ["StoreVouchers.View"]],
  ["store-cash", "Cash", "现金", ["Cash.Overview.View"]],
  // 与后端 FullAppMenu 的 pos-settings 一致：入口只认 PosSettings.View（Manage 只决定页面里能不能改）。
  ["pos-settings", "POS Settings", "收银端设置", ["PosSettings.View"]],
  // 与后端 FullAppMenu 的 pos-messages 一致：入口只认 PosMessages.View（Send 只决定页面里能不能发送、撤回）。
  ["pos-messages", "POS Screen Messages", "收银屏消息", ["PosMessages.View"]],
  // 与后端 FullAppMenu 的 mail 一致：分店邮箱或个人工作邮箱任一权限即可进入（任一即可，所以两个码都列）。
  ["mail", "Mail", "邮件", ["Mail.StoreUse", "Mail.PersonalUse"]],
  ["attendance-personal", "My attendance", "我的考勤", ["Attendance.Schedule.ViewSelf"]],
  // 与后端 FullAppMenu 的 chat 一致：入口只认 Chat.Use（拉人、管群、对讲各有单独的权限，只决定页面里能做什么）。
  ["chat", "Group chat", "群聊", ["Chat.Use"]],
  ["attendance-management", "Attendance management", "考勤管理", [
    "Attendance.Schedule.ViewStore", "Attendance.Schedule.EditManagedStore", "Attendance.Availability.ViewManagedStore",
    "Attendance.Punch.ViewManagedStore", "Attendance.Approval.ViewManagedStore", "Attendance.Approval.ReviewManagedStore",
    "Attendance.Holiday.ViewStore", "Attendance.Holiday.EditManagedStore", "Attendance.Leave.ViewManagedStore",
    "Attendance.Leave.ReviewManagedStore", "Attendance.Settings.Edit", "Attendance.Admin.View",
  ]],
  // 与后端 FullAppMenu 的 attendance-hours 一致：只认 Attendance.Punch.ViewManagedStore。
  ["attendance-hours", "Staff hours", "工时统计", ["Attendance.Punch.ViewManagedStore"]],
  // 与后端 FullAppMenu 的 payslips 一致：任何登录账号可见（没有查看权限的员工只看绑定到自己的工资单），不能在角色里取消；
  // 管辖分店 / 全部分店查看权限只决定能否看他人，下载、邮件权限只决定页面里的按钮。
  ["payslips", "Payslips", "工资单", [], { fixed: true }],
  ["seasonal-cards", "Seasonal cards", "节庆卡", ["SeasonalCards.Remaining.ViewManagedStore", "SeasonalCards.Remaining.SubmitManagedStore"]],
  // 「人员管理」(users) 是合并后的移动端入口（人员 / 角色 / 权限三个页签），菜单权限仍只认 Users.ViewStoreStaff
  // （Users.View 持有者经后端别名自动满足）。后端 FullAppMenu 仍下发 user-admin / roles / permissions 三项（旧版 App 在用），
  // 新版 App 里它们只剩重定向壳、不再是工作台入口，这里与后端保持一一对应，待旧版普及后随后端一起清理。
  // 新增「资料」页签后，只持有 EmployeeProfiles.ViewManagedStore 的账号也能进入（与后端 FullAppMenu 的 AnyPermissions 一致）。
  ["users", "Staff management", "人员管理", ["Users.ViewStoreStaff", "EmployeeProfiles.ViewManagedStore"]],
  ["user-admin", "User management", "用户管理", ["Users.View"]],
  ["cash-register-users", "Cashier barcodes", "收银用户条码", ["CashRegisterUsers.MobileManage", "CashRegisterUsers.MobilePrint"]],
  ["roles", "Role management", "角色管理", ["Roles.View"]],
  ["permissions", "Permission management", "权限管理", ["Roles.View"]],
  ["employee-profile", "Employee profile", "员工档案", ["EmployeeProfiles.View"]],
  ["employee-profile-review", "Profile review", "档案审核", ["EmployeeProfiles.ReviewSensitiveManagedStore"]],
  // 「人脸比对」合并入口：与后端 FullAppMenu 的 face-hub 一致，持有下面八个码任一即可见（合并的是入口不是权限，页签与区域仍各按各自的码）。
  // FaceMatch.Manage 现在只管员工同意 / 登记照 / 审计，手机上没有这些界面，不再点亮此入口。
  ["face-hub", "Face matching", "人脸比对", [
    "FaceCapture.Images.View", "FaceMatch.Unwelcome.Hits.View", "FaceMatch.Unwelcome.Notify",
    "FaceMatch.Unwelcome.Manage", "FaceMatch.Unwelcome.Approve", "FaceMatch.Unwelcome.Review",
    "FaceMatch.Settings.Manage", "FaceCapture.Cameras.Manage",
  ]],
  // 下面旧三项仅为兼容旧版 App（后端 FullAppMenu 仍下发，新版 App 不显示），待旧版普及更新后与后端一起清理。
  // 与后端 FullAppMenu 的 AnyPermissions 一致：名单管理 / 批准 / 复核任一即可见；不新增权限码。
  ["face-unwelcome", "Unwelcome list", "不受欢迎人员名单", ["FaceMatch.Unwelcome.Manage", "FaceMatch.Unwelcome.Approve", "FaceMatch.Unwelcome.Review"]],
  // 与后端 FullAppMenu 的 AnyPermissions 一致：门店档案管理或摄像机管理任一即可见。
  // 与后端 FullAppMenu 一致：抓拍与比对结果只认 FaceCapture.Images.View（结果里的照片是生物识别信息）。
  ["face-capture-results", "Captures and matches", "抓拍与比对", ["FaceCapture.Images.View"]],
  // 与后端一致：门店档案改认 FaceMatch.Settings.Manage，旧版 App 仍按 FaceMatch.Manage 判断，故两码都列。
  ["face-match-settings", "Face match settings", "人脸比对设置", ["FaceMatch.Manage", "FaceMatch.Settings.Manage", "FaceCapture.Cameras.Manage"]],
  ["device-management", "Device management", "设备管理", ["DeviceRegistration.View"]],
  // 与后端 FullAppMenu 的 device-agent 一致：入口只认 DeviceRegistration.View（列表接口同口径），页内操作再按各自权限。
  ["device-agent", "Device Agent", "设备管家", ["DeviceRegistration.View"]],
  ["reports", "Reports", "报表", ["Reports.ProductMovement.View"]],
  // 与后端 FullAppMenu 的 AnyPermissions 一致：老收银或新收银任一查看权限即可见。
  ["legacy-employee-logs", "Employee operation logs", "员工操作日志", ["LegacyEmployeeLogs.View", "Permissions.PosTerminal.Audit.View"]],
  // 与后端 FullAppMenu 的 daily-closes 一致：只认独立权限码 DailyCloseRecords.View（收银机日结权限与员工操作日志权限都不能打开）。
  ["daily-closes", "Daily closes", "日结记录", ["DailyCloseRecords.View"]],
  ["app-install", "Install app", "App 安装", ["System.ViewMobileAppInstallLinks"]],
  ["app-downloads", "App downloads", "应用下载", ["System.ViewAppDownloads"], { requireAdmin: true }],
  ["wpf-versions", "WPF versions", "WPF 版本", ["System.ViewAppDownloads"], { requireAdmin: true }],
  // 与后端 FullAppMenu 一致：通知收件箱对所有登录账号可见，不需要权限，不能在角色里取消。
  ["notifications", "Notifications", "通知", [], { fixed: true }],
  ["settings", "Settings", "我的", [], { fixed: true }],
] as MenuRow[]).map(toSource("mobile"));

function toSource(platform: "web" | "mobile") {
  return ([key, en, zh, permissionCodes, options = {}]: MenuRow): MenuSource => ({
    key, en, zh, permissionCodes, platform, ...options,
  });
}

export function getRoleMenuDefinitions(language: string): RoleMenuDefinition[] {
  return [...WEB_MENU, ...MOBILE_MENU].map(({ en, zh, ...item }) => ({
    ...item,
    title: language === "zh" ? zh : en,
  }));
}
