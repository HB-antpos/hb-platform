import type { UserStoreDto } from './user'

export interface LoginRequest {
  username: string
  password: string
  passwordFormat?: 'raw' | 'clientSha256'
}

export interface SessionResponse {
  accessTokenExpiry: string
  refreshTokenExpiry: string
}

export interface CurrentUser {
  userGUID: string
  username: string
  email: string
  fullName?: string
  phone?: string
  permissions: string[]
  exactPermissions?: string[]
  roleNames: string[]
  storeNames: string[]
  stores?: UserStoreDto[]
  /**
   * 门店管理类功能是否不限分店（后端 /api/Auth/current 给出；旧后端缺省时按角色回退：管理员或仓库经理）。
   * 后端开关 Access:WarehouseManagerStoreScoped 打开后仓库经理为 false，按分配的分店收口。
   */
  hasAllStoreScope?: boolean
  /** 仓库本职业务（订货 / 发货、本地采购等）是否不限分店：管理员与仓库经理为 true。 */
  hasWarehouseWideScope?: boolean
}

export interface AccessControl {
  isAdmin: boolean
  isManager: boolean
  isUser: boolean
  isWarehouseStaff: boolean
  isWarehouseStaffOnly: boolean
  isWarehouseManager: boolean
  isStoreStaff: boolean
  isStoreManager: boolean
  isStoreLevelManager: boolean
  /** 门店管理类功能是否不限分店（见 CurrentUser.hasAllStoreScope）。 */
  hasAllStoreScope: boolean
  /** 仓库本职业务是否不限分店（见 CurrentUser.hasWarehouseWideScope）。 */
  hasWarehouseWideScope: boolean
  onlyOrder: boolean
  canReadOrder: boolean
  canWriteOrder: boolean
  canDeleteOrder: boolean
  canReadProduct: boolean
  canWriteProduct: boolean
  canDeleteProduct: boolean
  canReadUser: boolean
  canReadUserConsole: boolean
  /** 重置密码 / 发送员工通知（邮件、短信）：Users.ResetPassword；「员工通知」页签与用户管理页「发送通知」入口共用。 */
  canResetUserPassword: boolean
  canWriteUser: boolean
  canDeleteUser: boolean
  canReadRole: boolean
  canWriteRole: boolean
  canDeleteRole: boolean
  canReadStore: boolean
  canWriteStore: boolean
  canDeleteStore: boolean
  // 旧权限（保留兼容）
  canManageWarehouse: boolean
  canManageStore: boolean
  canViewReports: boolean
  canViewSalesIntelligence: boolean
  canViewSalesData: boolean
  canViewSalesDetail: boolean
  canViewCompactSalesBoard: boolean
  canViewMonthlyDailySalesDownload: boolean
  canViewHolidaySalesReport: boolean
  canViewProductMovementReport: boolean
  canViewBatchProductSalesAnalysis: boolean
  // 订货前台「货号销量」页面，独立于后台销售看板权限。
  canViewShopBatchProductSales: boolean
  canViewWarehouseProductFlowAnalysis: boolean
  canViewLocalProductSalesAnalysis: boolean
  canViewPurchaseAmountDashboard: boolean
  canViewLocalSupplierPurchaseSalesAnalysis: boolean
  // 「进货销量分析」合并页入口：批量货号销量或分店进货销量分析任一权限即可进入。
  canViewPurchaseSalesAnalysis: boolean
  canViewProductSalesAnalysis: boolean
  // 新细粒度权限
  canManageWarehouseProducts: boolean
  canManageWarehouseOrders: boolean
  canManageStoreOrderImportPriceVariance: boolean
  /** 分店订货单可录入退货（负数发货）；只认 Warehouse.StoreOrderReturn，无别名。 */
  canReturnStoreOrderGoods: boolean
  /** 供应商节日预订单管理（导入、开启分店、下单人员授权、导出）；只认 SupplierPreorder.Manage。 */
  canManageSupplierPreorders: boolean
  /** 预订单下单入口；SupplierPreorder.Order 或 Manage。能改哪家店由后端按下单人员授权判定。 */
  canOrderSupplierPreorders: boolean
  canManageWarehouseCategories: boolean
  canManageWarehouseLocations: boolean
  /** 仓库打包（/warehouse/packing，只显示总仓）：Warehouse.Packing，管理仓库 / 管理仓库订货按后端别名自动具备。 */
  canUseWarehousePacking: boolean
  /** 分店打包（/packing，只显示账号所属分店）：StorePacking.Use。 */
  canUseStorePacking: boolean
  canViewContainers: boolean
  canCreateContainer: boolean
  canEditContainer: boolean
  canDeleteContainer: boolean
  /** 可点按钮查看完整货柜编号（默认只显示后 4 位） */
  canViewFullContainerNumber: boolean
  canManageStoreProducts: boolean
  canEditStoreProducts: boolean
  canCreateStoreProducts: boolean
  canManageStoreOps: boolean
  /** 分店现金管理页（/pos-admin/store-cash）：只认 Cash.Overview.View。 */
  canViewStoreCash: boolean
  /** 分店库存（/pos-admin/store-inventory，以及别的页面里显示库存）：Inventory.View 或 Manage。哪几家店启用了另看 settings/stores。 */
  canViewStoreInventory: boolean
  /** 供应商订货推荐（/pos-admin/store-reorder）：Inventory.Reorder 或 Manage。哪几家店能看由接口给。 */
  canViewStoreReorder: boolean
  /** 仓库配货（/warehouse/store-allocation）：只认 Warehouse.StoreAllocation。有没有分店启用库存（入口显不显示）由后端菜单决定。 */
  canUseStoreAllocation: boolean
  /** 收银端设置页（/system/pos-settings）：PosSettings.View 或 Manage 任一即可进入。 */
  canViewPosSettings: boolean
  /** 收银端设置的保存按钮与三态控件：只认 PosSettings.Manage。 */
  canManagePosSettings: boolean
  canManageLocalPurchase: boolean
  canEditLocalPurchase: boolean
  canPushLocalPurchaseToHq: boolean
  canManagePricing: boolean
  canEditPricing: boolean
  canManagePromotions: boolean
  canEditPromotions: boolean
  /** 商品陈列图页面（「仓库管理」下的独立菜单项）：Planogram.View（Edit / Manage 隐含查看）。 */
  canViewPlanogram: boolean
  /** 维护商品陈列参数、建改陈列方案：Planogram.Edit（Manage 隐含）。 */
  canEditPlanogram: boolean
  /** 货架 / 挂钩型号维护、删除，发布与归档方案：Planogram.Manage。 */
  canManagePlanogram: boolean
  canManageAdvertisements: boolean
  canEditAdvertisements: boolean
  canViewAustralianSuppliers: boolean
  canEditAustralianSuppliers: boolean
  canManageDomesticSuppliers: boolean
  canManageDomesticProducts: boolean
  canManageDomesticPrefixCodes: boolean
  /** 可查看国内供应商名称（无权限时后端只返回供应商代码） */
  canViewDomesticSupplierName: boolean
  canViewAttendanceSchedule: boolean
  canEditAttendanceSchedule: boolean
  canViewAttendanceAvailability: boolean
  canViewAttendancePunches: boolean
  canReviewAttendance: boolean
  /** 打卡位置异常报告（含员工打卡坐标）：Attendance.Admin.View，店长看不到。 */
  canViewAttendanceLocationAnomalies: boolean
  canViewAttendanceHoliday: boolean
  canEditAttendanceHoliday: boolean
  canEditAttendanceSettings: boolean
  canReviewOwnAttendance: boolean
  canViewAttendancePayroll: boolean
  canViewAttendanceHours: boolean
  canAdjustAttendancePunches: boolean
  canEditAttendancePayroll: boolean
  canUnlockAttendancePayroll: boolean
  /** 员工个人信息维护页 / 用户管理「个人信息」页签：EmployeeProfiles.ViewManagedStore。 */
  canViewEmployeeProfiles: boolean
  /** 修改非敏感资料：EmployeeProfiles.EditManagedStore。 */
  canEditEmployeeProfiles: boolean
  canViewSystemLogs: boolean
  canViewPerformanceBaseline: boolean
  canViewOperationAudits: boolean
  canViewLegacyEmployeeLogs: boolean
  /** 员工操作日志合并页：老收银或新收银任一查看权限即可进入。 */
  canViewEmployeeOperationLogs: boolean
  canReviewLegacyEmployeeLogs: boolean
  /** 日结记录页：独立权限 DailyCloseRecords.View。 */
  canViewDailyCloseRecords: boolean
  /** 节日贺卡分店填报统计页：独立权限 SeasonalCards.Remaining.ViewAllStores。 */
  canViewSeasonalCardStats: boolean
  /** 人脸抓拍摄像机管理页：独立权限 FaceCapture.Cameras.Manage。 */
  canManageFaceCameras: boolean
  /** MYOB 对接页（连接公司文件、分店映射）：独立权限 Myob.Connection.Manage。 */
  canManageMyobConnections: boolean
  /** MYOB 对接页「员工绑定」页签：独立权限 Myob.Employee.Bind。 */
  canBindMyobEmployees: boolean
  /** 「员工绑定 → 对方没有」的「我方建档」：员工绑定 + 建门店员工（Users.CreateStoreStaff 或 Users.Create）。 */
  canCreateMyobOurSide: boolean
  /** 「推送与对账」页签的推送 / 撤销 / 推送记录：独立权限 Myob.Timesheet.Push（会写 MYOB 生产数据；预览仍只需编辑工资）。 */
  canPushMyobTimesheet: boolean
  /** MYOB 对接页入口：连接管理 / 员工绑定 / 编辑工资（发薪公司页签）三者任一；页内各页签再按各自权限显示。 */
  canAccessMyob: boolean
  /** 「工时与工资」页面的「工资单」页签：Myob.Payslip.ViewManagedStore / ViewAllStores 任一（范围由后端按权限与管辖分店裁剪）。 */
  canViewMyobPayslips: boolean
  /** 工资单「全部分店」口径（只认 Myob.Payslip.ViewAllStores）：决定是否显示未归属入口、分店下拉是否不限分店。 */
  canViewAllMyobPayslips: boolean
  /** 人脸比对页：FaceMatch.* 七个权限码任一（页签再按各自权限显示）。 */
  canAccessFaceMatch: boolean
  /** 分店客流统计页（/pos-admin/store-traffic）：只认 StoreTraffic.View（只有计数，没有照片）。 */
  canViewStoreTraffic: boolean
  canManageScheduledTasks: boolean
  canManageSystemSettings: boolean
  canViewAppDownloads: boolean
  canManageAppDownloads: boolean
  canManageStoreMailboxes: boolean
  canViewDeviceRegistration: boolean
  canManageDeviceRegistration: boolean
  canManageMobileDeviceActivationCodes: boolean
  canViewPosProducts: boolean
  canManagePosProducts: boolean
  canAccessAdminShell: boolean
  canAccessDashboard: boolean
  canAccessOrderFront: boolean
  hasPermission: (permission: string) => boolean
  hasRole: (role: string) => boolean
  onlyRole: (role: string) => boolean
  hasAnyRole: (roles: string[]) => boolean
  hasAllRoles: (roles: string[]) => boolean
  managedStoreCodes: () => string[] | null
  visibleStoreCodes: () => string[] | null
  /** 仓库本职（本地采购、订货等）可选分店：仓库经理恒为 null（不限）；其他人同 managedStoreCodes。 */
  warehouseStoreCodes: () => string[] | null
}

export interface NavigationMenuDto {
  path: string
  titleKey: string
  icon: string
  permission?: string
  children?: NavigationMenuDto[]
}
