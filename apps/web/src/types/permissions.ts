/**
 * Frontend permission constants — mirrors backend BlazorApp.Shared.Constants.Permissions
 * Used by <HasPermission code={P.XXX}> and buildAccess() for permission-driven access control.
 *
 * KEEP IN SYNC with backend Permissions.cs
 */

export const P = {
  Users: {
    View: 'Users.View',
    // Web 后台 /system/users 菜单与页面的独立授权，与移动端复用的 Users.View 分开。
    ViewWebConsole: 'Users.ViewWebConsole',
    Create: 'Users.Create',
    Edit: 'Users.Edit',
    Delete: 'Users.Delete',
    ManageRoles: 'Users.ManageRoles',
    ManageStores: 'Users.ManageStores',
    ManagePosTerminalPermissions: 'Users.ManagePosTerminalPermissions',
    ResetPassword: 'Users.ResetPassword',
    // 移动端「员工列表」本店店员管理专用权限（店长模板授予）；不放行 Web 全局用户管理。
    CreateStoreStaff: 'Users.CreateStoreStaff',
    EditStoreStaff: 'Users.EditStoreStaff',
    ResetStoreStaffPassword: 'Users.ResetStoreStaffPassword',
    ViewStoreStaff: 'Users.ViewStoreStaff',
    // 移动端「人员详情 > 临时权限」：给店员授予上班期间的临时功能，Web 端没有对应页面。
    GrantTemporaryAccess: 'Users.GrantTemporaryAccess',
  },
  Roles: {
    View: 'Roles.View',
    Create: 'Roles.Create',
    Edit: 'Roles.Edit',
    Delete: 'Roles.Delete',
    ManagePermissions: 'Roles.ManagePermissions',
    ManageUsers: 'Roles.ManageUsers',
  },
  Stores: {
    View: 'Stores.View',
    Create: 'Stores.Create',
    Edit: 'Stores.Edit',
    Delete: 'Stores.Delete',
    Sync: 'Stores.Sync',
  },
  Products: {
    View: 'Products.View',
    Create: 'Products.Create',
    Edit: 'Products.Edit',
    Delete: 'Products.Delete',
  },
  Orders: {
    View: 'Orders.View',
    Create: 'Orders.Create',
    Edit: 'Orders.Edit',
    Delete: 'Orders.Delete',
  },
  StorePacking: {
    Use: 'StorePacking.Use',
    // 重新开箱 / 开托：按钮显不显示看 /packing/scope 返回的 canReopen（店长、管理员自动有），这里登记给权限管理用。
    Reopen: 'StorePacking.Reopen',
  },
  // 分店库存：View / Receive 默认给店长和订货账号，只对所属分店有效；Manage 看全部分店、改设置（后端按别名自动有 View，没有入库）。
  // Reorder 是供应商订货推荐，同样默认给店长和订货账号；改订货参数、门槛、排除、最小订货量要 Manage（按别名自动有 Reorder）。
  Inventory: {
    View: 'Inventory.View',
    Receive: 'Inventory.Receive',
    Reorder: 'Inventory.Reorder',
    Manage: 'Inventory.Manage',
  },
  Warehouse: {
    Manage: 'Warehouse.Manage',
    ManageProducts: 'Warehouse.ManageProducts',
    // 撤销未完成的价格变更任务（按商品覆盖所有分店）；后端按别名让 Warehouse.ManageProducts / Warehouse.Manage 持有者自动具备，反向不成立。
    CancelPriceUpdateTasks: 'Warehouse.CancelPriceUpdateTasks',
    ManageCategories: 'Warehouse.ManageCategories',
    ManageLocations: 'Warehouse.ManageLocations',
    ManageOrders: 'Warehouse.ManageOrders',
    // 移动端「订单拣货」专用权限；后端按别名让 Warehouse.Manage / Warehouse.ManageOrders 持有者自动具备，反向不成立。
    Picking: 'Warehouse.Picking',
    Packing: 'Warehouse.Packing',
    // 仓库配货（/warehouse/store-allocation）：按各店库存给分店配货、生成配货单。没有别名：持有 Warehouse.Manage / ManageOrders 不会自动具备。
    StoreAllocation: 'Warehouse.StoreAllocation',
    // 仓库员工打印/下载配货单时自动「开始配货」（已提交 → 配货中）的独立权限；
    // 与订单编辑分开授权，且没有别名：持有 Warehouse.Manage 等宽泛权限不会自动具备，需显式授予。
    StartPicking: 'Warehouse.StartPicking',
    // 在分店订货单里用负数发货录入退货（退货冲减金额，净额为负时开退款单）；
    // 与 Warehouse.StartPicking 一样没有别名：持有 Warehouse.Manage / ManageOrders 不会自动具备，需管理员显式授予。
    StoreOrderReturn: 'Warehouse.StoreOrderReturn',
  },
  // 供应商节日预订单：两码都没有别名，需显式授予。能替哪家店下单另由「下单人员授权」页决定，不靠权限码。
  SupplierPreorder: {
    Manage: 'SupplierPreorder.Manage',
    Order: 'SupplierPreorder.Order',
  },
  Container: {
    View: 'Container.View',
    Create: 'Container.Create',
    Edit: 'Container.Edit',
    Delete: 'Container.Delete',
    // 移动端「新品到店」页面专用权限，与后端 Permissions.Container.MobileNewProductsView 一致。
    MobileNewProductsView: 'Container.MobileNewProductsView',
    // 查看完整货柜编号：没有它时后端只返回后 4 位；有它时界面默认仍遮罩，点眼睛按钮才显示完整编号。
    ViewFullNumber: 'Container.ViewFullNumber',
  },
  SalesOrders: {
    View: 'SalesOrders.View',
  },
  InstallmentOrders: {
    View: 'InstallmentOrders.View',
  },
  StoreVouchers: {
    View: 'StoreVouchers.View',
  },
  // 分店现金管理：Web「现金管理」页与员工 App「现金」入口共用；与后端 Permissions.Cash 一致。
  // 按钮显隐以接口返回的 capabilities / canVoid / canReview 为准，前端只用 OverviewView 决定入口。
  Cash: {
    OverviewView: 'Cash.Overview.View',
    DepositCreate: 'Cash.Deposit.Create',
    ExpenseCreate: 'Cash.Expense.Create',
    Void: 'Cash.Void',
    AllStoresView: 'Cash.AllStores.View',
  },
  // 收银端设置下发（系统菜单「收银端设置」）：Web 与员工 App 共用，与后端 Permissions.PosSettings 一致。
  // View 只读；Manage 才能保存（全局层改动另有后端的管理员限制，前端不自行判断）。
  PosSettings: {
    View: 'PosSettings.View',
    Manage: 'PosSettings.Manage',
  },
  // 收银屏消息（员工 App「收银屏消息」）：与后端 Permissions.PosMessages 一致。
  // View 看消息记录与每台设备的回执；Send 才能发送、撤回。Web 端目前只在「手机端菜单预览」里用到。
  PosMessages: {
    View: 'PosMessages.View',
    Send: 'PosMessages.Send',
  },
  // 群聊（员工 App 底部「群聊」页签）：与后端 Permissions.Chat 一致。Web 端目前只在「手机端菜单预览」里用到。
  Chat: {
    Use: 'Chat.Use',
  },
  // 邮件：与后端 Permissions.Mail 一致。Manage 用于网页后台「分店邮箱」，StoreUse / PersonalUse 用于手机端菜单预览。
  Mail: {
    StoreUse: 'Mail.StoreUse',
    PersonalUse: 'Mail.PersonalUse',
    Manage: 'Mail.Manage',
  },
  DomesticPurchase: {
    ManageSuppliers: 'DomesticPurchase.ManageSuppliers',
    ManageProducts: 'DomesticPurchase.ManageProducts',
    ManagePrefixCodes: 'DomesticPurchase.ManagePrefixCodes',
    ViewSupplierName: 'DomesticPurchase.ViewSupplierName',
  },
  Reports: {
    View: 'Reports.View',
    ProductMovementView: 'Reports.ProductMovement.View',
  },
  SalesDashboard: {
    SalesDataView: 'SalesDashboard.SalesData.View',
    SalesDetailView: 'SalesDashboard.SalesDetail.View',
    CompactBoardView: 'SalesDashboard.CompactBoard.View',
    MonthlyDailySalesDownloadView: 'SalesDashboard.MonthlyDailySalesDownload.View',
    HolidaySalesReportView: 'SalesDashboard.HolidaySalesReport.View',
    ProductMovementView: 'SalesDashboard.ProductMovement.View',
    BatchProductSalesView: 'SalesDashboard.BatchProductSales.View',
    WarehouseFlowView: 'SalesDashboard.WarehouseFlow.View',
    LocalProductAnalysisView: 'SalesDashboard.LocalProductAnalysis.View',
    PurchaseAmountView: 'SalesDashboard.PurchaseAmount.View',
    // 分店进货销量分析已挪到销售看板，按该菜单的逐页授权模式使用独立权限码。
    LocalSupplierPurchaseSalesView: 'SalesDashboard.LocalSupplierPurchaseSales.View',
  },
  System: {
    ViewLogs: 'System.ViewLogs',
    ViewPerformanceBaseline: 'System.ViewPerformanceBaseline',
    ManagePerformanceBaseline: 'System.ManagePerformanceBaseline',
    ManageScheduledTasks: 'System.ManageScheduledTasks',
    ManageSettings: 'System.ManageSettings',
    ViewAppDownloads: 'System.ViewAppDownloads',
    ManageAppDownloads: 'System.ManageAppDownloads',
    ViewMobileAppInstallLinks: 'System.ViewMobileAppInstallLinks',
  },
  DeviceRegistration: {
    View: 'DeviceRegistration.View',
    Manage: 'DeviceRegistration.Manage',
    ActivationCodesManage: 'DeviceRegistration.ActivationCodes.Manage',
    MobileActivationCodesManage: 'DeviceRegistration.MobileActivationCodes.Manage',
    DeviceAgentResetLockPassword: 'DeviceRegistration.DeviceAgent.ResetLockPassword',
    // 查找设备：看位置（地图、坐标、Wi-Fi、公网 IP）与下指令（立即定位、响铃）分成两个权限，都不默认授给任何角色。
    DeviceAgentViewLocation: 'DeviceRegistration.DeviceAgent.ViewLocation',
    DeviceAgentFindDevice: 'DeviceRegistration.DeviceAgent.FindDevice',
    // 远程拍照：下拍照指令与看照片（列表、取图、下载、保全、删除）也分成两个权限，都不默认授给任何角色。
    DeviceAgentTakePhoto: 'DeviceRegistration.DeviceAgent.TakePhoto',
    DeviceAgentViewPhoto: 'DeviceRegistration.DeviceAgent.ViewPhoto',
    // 丢失模式：标记 / 解除 / 看案件，与看解锁 PIN 分成两个权限，都不默认授给任何角色。
    DeviceAgentLostMode: 'DeviceRegistration.DeviceAgent.LostMode',
    DeviceAgentViewLostPin: 'DeviceRegistration.DeviceAgent.ViewLostPin',
  },
  EmployeeProfiles: {
    View: 'EmployeeProfiles.View',
    Edit: 'EmployeeProfiles.Edit',
    EditPositionType: 'EmployeeProfiles.EditPositionType',
    // 员工个人信息维护（Web 页面 / 用户管理「个人信息」页签 / 移动端共用）：管理员全部分店，店长限管理分店。
    ViewManagedStore: 'EmployeeProfiles.ViewManagedStore',
    EditManagedStore: 'EmployeeProfiles.EditManagedStore',
  },
  StoreProducts: {
    View: 'StoreProducts.View',
    Create: 'StoreProducts.Create',
    Edit: 'StoreProducts.Edit',
    // 移动端「商品维护」把本店零售价/折扣同步到其它可管理分店；名称与说明由后端权限种子提供。
    SyncToOtherStores: 'StoreProducts.SyncToOtherStores',
    // 移动端「商品查询」修改商品主档中文名称（全局生效）；名称与说明由后端权限种子提供。
    EditName: 'StoreProducts.EditName',
    PriceUpdates: 'StoreProducts.PriceUpdates',
  },
  Promotions: {
    View: 'Promotions.View',
    Edit: 'Promotions.Edit',
  },
  Advertisements: {
    View: 'Advertisements.View',
    Edit: 'Advertisements.Edit',
  },
  PricingStrategy: {
    View: 'PricingStrategy.View',
    Edit: 'PricingStrategy.Edit',
  },
  // 商品陈列图（「仓库管理」下的独立菜单项）：看方案 / 参数 / 型号、维护商品陈列参数、维护货架与挂钩型号并发布方案；
  // 与后端 Permissions.Planogram.* 一致，后端 PermissionAliases 设 Manage ⊇ Edit ⊇ View（新权限默认不授予任何角色，Admin 靠角色放行）。
  Planogram: {
    View: 'Planogram.View',
    Edit: 'Planogram.Edit',
    Manage: 'Planogram.Manage',
  },
  LocalPurchase: {
    View: 'LocalPurchase.View',
    MobileView: 'LocalPurchase.MobileView',
    Edit: 'LocalPurchase.Edit',
    PushToHq: 'LocalPurchase.PushToHq',
  },
  AustralianSuppliers: {
    View: 'AustralianSuppliers.View',
    Edit: 'AustralianSuppliers.Edit',
  },
  Store: {
    ManageOperations: 'Store.ManageOperations',
  },
  // 移动端「收银用户条码」独立权限；Web 页面仍只认 Store.ManageOperations。
  CashRegisterUsers: {
    MobileManage: 'CashRegisterUsers.MobileManage',
    MobilePrint: 'CashRegisterUsers.MobilePrint',
  },
  // 移动端「季节商品查询」独立权限，Web 端暂无对应页面。
  SeasonalProductInsights: {
    View: 'SeasonalProductInsights.View',
  },
  PosProducts: {
    View: 'PosProducts.View',
    Manage: 'PosProducts.Manage',
  },
  PosTerminal: {
    AuditView: 'Permissions.PosTerminal.Audit.View',
  },
  // 老系统（旧版收银 POSM.EmployeeLogs）操作日志只读页，刻意不用 Permissions.PosTerminal.* 前缀。
  LegacyEmployeeLogs: {
    View: 'LegacyEmployeeLogs.View',
    Review: 'LegacyEmployeeLogs.Review',
  },
  // 日结记录（WPF / 手持 / iPad 上传的日结与现金盘点明细）只读页：独立顶层权限码，
  // 刻意不用 Permissions.PosTerminal.* 前缀（该前缀会被当作收银机权限下发）。
  DailyCloseRecords: {
    View: 'DailyCloseRecords.View',
  },
  // 节日贺卡：后台「分店填报统计」查看全部分店（与后端 Permissions.SeasonalCards.Remaining.ViewAllStores 一致）。
  SeasonalCards: {
    Remaining: {
      ViewAllStores: 'SeasonalCards.Remaining.ViewAllStores',
    },
    // 发送、修改、催办和结束填报任务（与后端 Permissions.SeasonalCards.Tasks.Manage 一致）；只看进度用上面的 ViewAllStores。
    Tasks: {
      Manage: 'SeasonalCards.Tasks.Manage',
    },
  },
  // MYOB 对接（后台菜单「MYOB 对接」）：连接公司文件与分店映射，与后端 Permissions.Myob.Connection.Manage 一致（新权限默认不授予，Admin 靠角色放行）。
  Myob: {
    ConnectionManage: 'Myob.Connection.Manage',
    // 员工绑定页签（把我方员工与 MYOB 员工卡对应起来），与后端 Permissions.Myob.Employee.Bind 一致。
    EmployeeBind: 'Myob.Employee.Bind',
    // 历史工资单（「工时与工资」页面的「工资单」页签，只读）：店长按管辖分店 / 财务与管理员看全部分店，与后端 Permissions.Myob.Payslip.* 一致。
    PayslipViewManagedStore: 'Myob.Payslip.ViewManagedStore',
    PayslipViewAllStores: 'Myob.Payslip.ViewAllStores',
    // 工资单 PDF：下载 / 邮件发送各自独立授权（新权限默认不授予任何角色），与后端 Permissions.Myob.Payslip.Download / Email 一致。
    PayslipDownload: 'Myob.Payslip.Download',
    PayslipEmail: 'Myob.Payslip.Email',
    // Timesheet 推送与撤销（会写 MYOB 生产数据）：新权限默认不授予任何角色（含店长），与后端 Permissions.Myob.Timesheet.Push 一致。
    TimesheetPush: 'Myob.Timesheet.Push',
  },
  // 门店人脸抓拍摄像机管理（系统菜单「人脸抓拍摄像机」）：独立顶层权限码，与后端 Permissions.FaceCapture.Cameras.Manage 一致。
  FaceCapture: {
    CamerasManage: 'FaceCapture.Cameras.Manage',
    // 查看抓拍图片（敏感生物识别信息）：与管理摄像机分开授予；页面是否显示「查看图片」以后端返回的 canViewImages 为准。
    ImagesView: 'FaceCapture.Images.View',
  },
  // 分店客流统计（菜单「分店客流统计」/pos-admin/store-traffic 与移动端「分店客流」）：只有计数、没有照片，归「报表」分类；
  // 2026-11-30 从人脸比对拆出，取代已下线的 FaceMatch.Traffic.View，与后端 Permissions.StoreTraffic.View 一致。
  StoreTraffic: {
    View: 'StoreTraffic.View',
  },
  // 门店人脸比对服务（系统菜单「人脸比对」）：顶层权限码与后端 Permissions.FaceMatch.* 完全一致（Admin 靠角色放行）。
  // Manage = 员工同意 / 登记照 / 审计；Settings.Manage = 门店档案；Unwelcome.Hits.View = 只读看命中；Unwelcome.Notify = 收命中通知（含看命中）。
  FaceMatch: {
    Manage: 'FaceMatch.Manage',
    Settings: {
      Manage: 'FaceMatch.Settings.Manage',
    },
    Unwelcome: {
      Manage: 'FaceMatch.Unwelcome.Manage',
      Approve: 'FaceMatch.Unwelcome.Approve',
      Review: 'FaceMatch.Unwelcome.Review',
      Hits: {
        View: 'FaceMatch.Unwelcome.Hits.View',
      },
      Notify: 'FaceMatch.Unwelcome.Notify',
    },
  },
  Dashboard: {
    View: 'Dashboard',
  },
  OrderFront: {
    View: 'OrderFront',
    // 订货前台「货号销量」页面，独立于后台销售看板权限。
    BatchProductSalesView: 'OrderFront.BatchProductSales.View',
  },
  Attendance: {
    ScheduleViewSelf: 'Attendance.Schedule.ViewSelf',
    ScheduleViewStore: 'Attendance.Schedule.ViewStore',
    ScheduleEditManagedStore: 'Attendance.Schedule.EditManagedStore',
    AvailabilitySubmitSelf: 'Attendance.Availability.SubmitSelf',
    AvailabilityViewManagedStore: 'Attendance.Availability.ViewManagedStore',
    PunchSelf: 'Attendance.Punch.Self',
    PunchViewManagedStore: 'Attendance.Punch.ViewManagedStore',
    PunchAdjustManagedStore: 'Attendance.Punch.AdjustManagedStore',
    ApprovalViewManagedStore: 'Attendance.Approval.ViewManagedStore',
    ApprovalReviewManagedStore: 'Attendance.Approval.ReviewManagedStore',
    // 审核本人申请：默认不授予任何角色，生产手动授权
    ApprovalReviewSelf: 'Attendance.Approval.ReviewSelf',
    HolidayViewStore: 'Attendance.Holiday.ViewStore',
    HolidayEditManagedStore: 'Attendance.Holiday.EditManagedStore',
    LeaveApplySelf: 'Attendance.Leave.ApplySelf',
    LeaveViewManagedStore: 'Attendance.Leave.ViewManagedStore',
    LeaveReviewManagedStore: 'Attendance.Leave.ReviewManagedStore',
    SettingsEdit: 'Attendance.Settings.Edit',
    // 工资：查看工资表 / 时薪表、编辑与提交锁定、解锁已提交周期；默认谁都没有
    PayrollView: 'Attendance.Payroll.View',
    PayrollEdit: 'Attendance.Payroll.Edit',
    PayrollUnlock: 'Attendance.Payroll.Unlock',
    AdminView: 'Attendance.Admin.View',
  },
} as const

/** All permission code values as a flat array */
export const ALL_PERMISSIONS: string[] = Object.values(P).flatMap((group) =>
  Object.values(group),
)
