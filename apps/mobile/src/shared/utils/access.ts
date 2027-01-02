import type { AccessControl, CurrentUser } from "@/modules/auth/types";

export const PERMISSIONS = {
  DeviceRegistration: {
    View: "DeviceRegistration.View",
    Manage: "DeviceRegistration.Manage",
    ActivationCodesManage: "DeviceRegistration.ActivationCodes.Manage",
    MobileActivationCodesManage: "DeviceRegistration.MobileActivationCodes.Manage",
  },
  System: {
    ManageSettings: "System.ManageSettings",
  },
  PosTerminal: {
    // 后端常量本身带 Permissions. 前缀，与 PosTerminal.* 其余收银权限同一命名空间。
    AuditView: "Permissions.PosTerminal.Audit.View",
    // 特殊商品（收银端特价商品页）：手机「特殊商品分类」维护页要求 Manage；读接口后端按 View 授权。
    SpecialProductsView: "Permissions.PosTerminal.SpecialProducts.View",
    SpecialProductsManage: "Permissions.PosTerminal.SpecialProducts.Manage",
  },
  LegacyEmployeeLogs: {
    View: "LegacyEmployeeLogs.View",
    Review: "LegacyEmployeeLogs.Review",
  },
  // 日结记录：独立顶层权限码，不挂在收银机权限（Permissions.PosTerminal.*）下。
  DailyCloseRecords: {
    View: "DailyCloseRecords.View",
  },
  // 自动价格策略：与 Web /pos-admin/pricing-strategies 同一对权限码；View 可查看与试算，Edit 才能新建 / 修改 / 删除 / 启停。
  PricingStrategy: {
    View: "PricingStrategy.View",
    Edit: "PricingStrategy.Edit",
  },
  // 分店客流统计（只读计数，不含照片与生物信息）：移动端「客流统计」页与后端 /face-match/traffic* 同一权限，
  // 取代已下线的 FaceMatch.Traffic.View（2026-11-30 人脸权限拆分），归「报表」分类。
  StoreTraffic: {
    View: "StoreTraffic.View",
  },
  // 人脸比对（不受欢迎人员名单、命中、门店档案）与摄像机管理：后端 Permissions.FaceMatch.* / FaceCapture.Cameras.Manage，Admin 靠角色放行。
  FaceMatch: {
    // 现在只管员工同意 / 登记照 / 审计（手机上没有这些界面）；门店档案改由 Settings.Manage 负责。
    Manage: "FaceMatch.Manage",
    Settings: {
      Manage: "FaceMatch.Settings.Manage",
    },
    Unwelcome: {
      Manage: "FaceMatch.Unwelcome.Manage",
      Approve: "FaceMatch.Unwelcome.Approve",
      Review: "FaceMatch.Unwelcome.Review",
      // 接收命中通知（推送 + 红色数字），隐含查看命中。
      Notify: "FaceMatch.Unwelcome.Notify",
      Hits: {
        // 只读查看命中列表与详情（现场图 + 名单参考照片），不能复核。
        View: "FaceMatch.Unwelcome.Hits.View",
      },
    },
  },
  FaceCapture: {
    CamerasManage: "FaceCapture.Cameras.Manage",
    // 「抓拍与比对」结果与抓拍图（生物识别信息，每次查看服务端都写审计）。
    ImagesView: "FaceCapture.Images.View",
  },
  // MYOB 工资单（管理者查看）：与 Web「工资单」同一组权限码；查看范围（管辖分店 / 全部分店）由服务端强制，
  // 下载 PDF / 邮件发送另有独立权限，详情接口会回 canDownloadPdf / canSendEmail，客户端据此显示按钮。
  Myob: {
    Payslip: {
      ViewManagedStore: "Myob.Payslip.ViewManagedStore",
      ViewAllStores: "Myob.Payslip.ViewAllStores",
      Download: "Myob.Payslip.Download",
      Email: "Myob.Payslip.Email",
    },
  },
  EmployeeProfiles: {
    View: "EmployeeProfiles.View",
    Edit: "EmployeeProfiles.Edit",
    EditPositionType: "EmployeeProfiles.EditPositionType",
    // 员工个人信息维护（人员管理「资料」页签与人员详情「个人信息」入口）：看 = ViewManagedStore，改非敏感资料 = EditManagedStore。
    // 数据范围（管理员全部分店 / 店长限管理分店、排除本人与受保护角色）由服务端强制，客户端只负责显示。
    ViewManagedStore: "EmployeeProfiles.ViewManagedStore",
    EditManagedStore: "EmployeeProfiles.EditManagedStore",
    // 审核员工拍的本人半身照，看谁还没有头像。
    ReviewAvatarManagedStore: "EmployeeProfiles.ReviewAvatarManagedStore",
  },
  Users: {
    View: "Users.View",
    // 移动端「员工管理」入口专用：只看本店店员 + 本人；Users.View 持有者由后端别名自动满足。
    ViewStoreStaff: "Users.ViewStoreStaff",
    Create: "Users.Create",
    Edit: "Users.Edit",
    ResetPassword: "Users.ResetPassword",
    // 移动端「员工列表」本店店员管理专用权限；店长只授予这三项，不获得 Web 全局用户管理。
    CreateStoreStaff: "Users.CreateStoreStaff",
    EditStoreStaff: "Users.EditStoreStaff",
    ResetStoreStaffPassword: "Users.ResetStoreStaffPassword",
    ManageRoles: "Users.ManageRoles",
    ManageStores: "Users.ManageStores",
    ManagePos: "Users.ManagePosTerminalPermissions",
    ManagePosTerminalPermissions: "Users.ManagePosTerminalPermissions",
    // 给本店店员授予「上班期间的临时权限」；只能授自己本来就有的功能，范围由后端校验。
    GrantTemporaryAccess: "Users.GrantTemporaryAccess",
  },
  CashRegisterUsers: {
    // 移动端「收银用户条码」独立权限：管理（查看/创建/更新/启停）与打印（查看/打印计数）分开授予。
    MobileManage: "CashRegisterUsers.MobileManage",
    MobilePrint: "CashRegisterUsers.MobilePrint",
  },
  SeasonalProductInsights: {
    // 移动端「季节商品查询」独立权限：会展示其他分店库存，不借用商品查询的 StoreProducts.View。
    View: "SeasonalProductInsights.View",
  },
  LocalPurchase: {
    View: "LocalPurchase.View",
    Edit: "LocalPurchase.Edit",
    PushToHq: "LocalPurchase.PushToHq",
  },
  DomesticPurchase: {
    ManageSuppliers: "DomesticPurchase.ManageSuppliers",
    // 查看国内供应商名称：没有它时后端只返回供应商代码（如 HB196），名称 / 店铺号 / 联系人 / 电话都是 null。
    ViewSupplierName: "DomesticPurchase.ViewSupplierName",
  },
  InstallmentOrders: {
    View: "InstallmentOrders.View",
  },
  Advertisements: {
    View: "Advertisements.View",
    Edit: "Advertisements.Edit",
  },
  StoreVouchers: {
    View: "StoreVouchers.View",
  },
  Inventory: {
    View: "Inventory.View",
    Receive: "Inventory.Receive",
    Count: "Inventory.Count",
    Adjust: "Inventory.Adjust",
    Manage: "Inventory.Manage",
    Reorder: "Inventory.Reorder",
  },
  // 现金管理五个码由管理员显式授予，界面按接口返回的 capabilities 控制按钮。
  Cash: {
    OverviewView: "Cash.Overview.View",
    DepositCreate: "Cash.Deposit.Create",
    ExpenseCreate: "Cash.Expense.Create",
    Void: "Cash.Void",
    AllStoresView: "Cash.AllStores.View",
  },
  Promotions: {
    // 促销：看 = View；本店独享促销的新建 / 编辑 / 启停 / 提前结束 / 复制到本店 = Edit（与后端店级接口策略一致）。
    View: "Promotions.View",
    Edit: "Promotions.Edit",
  },
  // 收银端设置下发：View 可看全局 / 门店 / 设备三层设置与设备应用情况；Manage 才能修改并下发（全局层另限管理员，服务端把关）。
  PosSettings: {
    View: "PosSettings.View",
    Manage: "PosSettings.Manage",
  },
  // 收银屏消息：View 看消息记录与每台设备的回执；Send 才能发送、撤回（只能操作自己关联的分店，管理员不限，服务端把关）。
  PosMessages: {
    View: "PosMessages.View",
    Send: "PosMessages.Send",
  },
  StoreProducts: {
    View: "StoreProducts.View",
    Create: "StoreProducts.Create",
    Edit: "StoreProducts.Edit",
    SyncToOtherStores: "StoreProducts.SyncToOtherStores",
    EditName: "StoreProducts.EditName",
    PriceUpdates: "StoreProducts.PriceUpdates",
  },
  StorePacking: {
    // 分店打包：入口由后端菜单控制，这里只用来判断账号有没有正式权限。
    Use: "StorePacking.Use",
    // 重新开箱 / 开托：按钮显不显示看打包范围接口的 canReopen（店长、管理员自动有），这里登记给权限管理用。
    Reopen: "StorePacking.Reopen",
  },
  Warehouse: {
    // 仓库商品管理：Web「价格变更任务」页撤销未完成任务的后端策略就是它，移动端撤销入口沿用同一权限。
    ManageProducts: "Warehouse.ManageProducts",
    // 撤销价格变更任务专用码；后端别名让持有 ManageProducts / Warehouse.Manage 的账号自动具备。
    CancelPriceUpdateTasks: "Warehouse.CancelPriceUpdateTasks",
  },
  Container: {
    View: "Container.View",
    Create: "Container.Create",
    Edit: "Container.Edit",
    Delete: "Container.Delete",
    // 查看完整货柜编号：没有它时后端只返回后 4 位；有它时界面默认仍遮罩，点眼睛按钮才显示完整编号。
    ViewFullNumber: "Container.ViewFullNumber",
  },
  SeasonalCards: {
    Remaining: {
      ViewManagedStore: "SeasonalCards.Remaining.ViewManagedStore",
      SubmitManagedStore: "SeasonalCards.Remaining.SubmitManagedStore",
    },
  },
  Attendance: {
    ScheduleViewSelf: "Attendance.Schedule.ViewSelf",
    ScheduleViewStore: "Attendance.Schedule.ViewStore",
    ScheduleEditManagedStore: "Attendance.Schedule.EditManagedStore",
    AvailabilitySubmitSelf: "Attendance.Availability.SubmitSelf",
    AvailabilityViewManagedStore: "Attendance.Availability.ViewManagedStore",
    PunchSelf: "Attendance.Punch.Self",
    PunchViewManagedStore: "Attendance.Punch.ViewManagedStore",
    PunchAdjustManagedStore: "Attendance.Punch.AdjustManagedStore",
    ApprovalViewManagedStore: "Attendance.Approval.ViewManagedStore",
    ApprovalReviewManagedStore: "Attendance.Approval.ReviewManagedStore",
    // 店长审核本人申请；默认不授予任何角色，生产手动授权（规格 0.1-1）。
    ApprovalReviewSelf: "Attendance.Approval.ReviewSelf",
    HolidayViewStore: "Attendance.Holiday.ViewStore",
    HolidayEditManagedStore: "Attendance.Holiday.EditManagedStore",
    LeaveApplySelf: "Attendance.Leave.ApplySelf",
    LeaveViewManagedStore: "Attendance.Leave.ViewManagedStore",
    LeaveReviewManagedStore: "Attendance.Leave.ReviewManagedStore",
    SettingsEdit: "Attendance.Settings.Edit",
    AdminView: "Attendance.Admin.View",
  },
} as const;

const PERMISSION_ALIAS_GROUPS = [
  {
    canonicalCode: PERMISSIONS.LocalPurchase.View,
    aliasCodes: ["LocalInvocie.View"],
  },
  {
    canonicalCode: PERMISSIONS.LocalPurchase.Edit,
    aliasCodes: ["LocalInvocie.Edit"],
  },
  {
    // 历史授权数据可能只存了无前缀写法，两种写法都视为同一权限。
    canonicalCode: PERMISSIONS.PosTerminal.AuditView,
    aliasCodes: ["PosTerminal.Audit.View"],
  },
  {
    canonicalCode: PERMISSIONS.StoreProducts.Create,
    aliasCodes: [
      "StoreProduct.Create",
      "StoreProductManagement.Create",
      "StoreProductMaintenance.Create",
      "StoreProductsManagement.Create",
      "StoreProductsMaintenance.Create",
      "分店商品管理.创建分店商品",
      "创建分店商品",
    ],
  },
] as const;

const ATTENDANCE_PERSONAL_PERMISSIONS = [
  PERMISSIONS.Attendance.ScheduleViewSelf,
  PERMISSIONS.Attendance.AvailabilitySubmitSelf,
  PERMISSIONS.Attendance.PunchSelf,
  PERMISSIONS.Attendance.LeaveApplySelf,
];

const ATTENDANCE_MANAGEMENT_PERMISSIONS = [
  PERMISSIONS.Attendance.ScheduleViewStore,
  PERMISSIONS.Attendance.ScheduleEditManagedStore,
  PERMISSIONS.Attendance.AvailabilityViewManagedStore,
  PERMISSIONS.Attendance.PunchViewManagedStore,
  PERMISSIONS.Attendance.ApprovalViewManagedStore,
  PERMISSIONS.Attendance.ApprovalReviewManagedStore,
  PERMISSIONS.Attendance.HolidayViewStore,
  PERMISSIONS.Attendance.HolidayEditManagedStore,
  PERMISSIONS.Attendance.LeaveViewManagedStore,
  PERMISSIONS.Attendance.LeaveReviewManagedStore,
  PERMISSIONS.Attendance.SettingsEdit,
  PERMISSIONS.Attendance.AdminView,
];

function resolvePermissionAliases(permission: string) {
  const normalizedPermission = permission.toLowerCase();
  const group = PERMISSION_ALIAS_GROUPS.find(({ canonicalCode, aliasCodes }) =>
    [canonicalCode, ...aliasCodes].some(
      (item) => item.toLowerCase() === normalizedPermission
    )
  );

  return group ? [group.canonicalCode, ...group.aliasCodes] : [permission];
}

function createEmptyAccess(): AccessControl {
  const alwaysFalse = () => false;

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
    isWarehouseAccessDelegate: false,
    onlyOrder: false,
    canReadOrder: false,
    canCreateOrder: false,
    canEditOrder: false,
    canWriteOrder: false,
    canDeleteOrder: false,
    canReadProduct: false,
    canWriteProduct: false,
    canDeleteProduct: false,
    canReadUser: false,
    canWriteUser: false,
    canDeleteUser: false,
    canReadRole: false,
    canWriteRole: false,
    canDeleteRole: false,
    canReadStore: false,
    canWriteStore: false,
    canDeleteStore: false,
    canManageWarehouse: false,
    canViewContainers: false,
    canCreateContainer: false,
    canEditContainer: false,
    canDeleteContainer: false,
    canViewFullContainerNumber: false,
    canViewDomesticSupplierName: false,
    canManageStore: false,
    canViewReports: false,
    canViewDeviceRegistration: false,
    canViewLegacyEmployeeLogs: false,
    canViewPosOperationAudits: false,
    canViewDailyCloseRecords: false,
    canReviewLegacyEmployeeLogs: false,
    canManageDeviceRegistration: false,
    canManageDeviceActivationCodes: false,
    canManageMobileDeviceActivationCodes: false,
    canManageEmergencyLoginGrants: false,
    canViewEmployeeProfiles: false,
    canViewAttendancePersonal: false,
    canViewAttendanceManagement: false,
    canReviewAttendance: false,
    canReviewOwnAttendance: false,
    canEditAttendanceHoliday: false,
    canEditAttendanceSettings: false,
    canViewAttendancePunchRecords: false,
    canAdjustAttendancePunch: false,
    canViewLocalPurchase: false,
    canEditLocalPurchase: false,
    canPushLocalPurchaseToHq: false,
    canViewInstallmentOrders: false,
    canViewAdvertisements: false,
    canManageAdvertisements: false,
    canViewStoreVouchers: false,
    canViewSeasonalCardRemaining: false,
    canSubmitSeasonalCardRemaining: false,
    canCreateStoreProducts: false,
    canManageAttendance: false,
    hasPermission: alwaysFalse,
    hasRole: alwaysFalse,
    onlyRole: alwaysFalse,
    hasAnyRole: alwaysFalse,
    hasAllRoles: alwaysFalse,
    assignedStoreCodes: () => null,
    managedStoreCodes: () => null,
  };
}

export function buildAccess(currentUser?: CurrentUser | null): AccessControl {
  if (!currentUser) {
    return createEmptyAccess();
  }

  const hasRole = (role: string) =>
    currentUser.roleNames?.some(
      (item) => item.toLowerCase() === role.toLowerCase()
    ) ?? false;

  const onlyRole = (role: string) => {
    if (!currentUser.roleNames?.length) {
      return false;
    }
    return hasRole(role) && currentUser.roleNames.length === 1;
  };

  const hasAnyRole = (roles: string[]) => roles.some((role) => hasRole(role));
  const hasAllRoles = (roles: string[]) => roles.every((role) => hasRole(role));

  const isAdmin =
    hasRole("Admin") ||
    hasRole("管理员") ||
    hasRole("SuperAdmin") ||
    hasRole("超级管理员");
  const normalizedPermissions = new Set(
    currentUser.permissions?.map((item) => item.toLowerCase()) ?? []
  );
  const hasPermission = (permission: string) =>
    isAdmin ||
    resolvePermissionAliases(permission).some((item) =>
      normalizedPermissions.has(item.toLowerCase())
    );
  const isWarehouseManager =
    hasRole("WarehouseManager") ||
    hasRole("Warehouse") ||
    hasRole("仓库经理") ||
    hasRole("仓库管理员") ||
    hasRole("WarehouseAdmin");
  const isStoreManager =
    hasRole("StoreManager") || hasRole("店长") || hasRole("经理");
  const isManager = isStoreManager || isWarehouseManager;
  const isUser = hasRole("User") || hasRole("用户");
  const isWarehouseStaff =
    isAdmin || hasRole("WarehouseStaff") || hasRole("仓库员工") || hasRole("WarehouseManager");
  // 纯仓库员工用于专用购物车分流：管理员/仓库经理仍按管理角色能力处理。
  const isWarehouseStaffOnly =
    (hasRole("WarehouseStaff") || hasRole("仓库员工")) && !isAdmin && !isWarehouseManager;
  const isStoreStaff = hasRole("StoreStaff") || hasRole("店铺员工");
  // 关键逻辑：分店口径以后端给出的为准（开关切换后 Web / 手机一起生效）；旧后端没给时按角色回退到旧口径。
  const hasAllStoreScope =
    typeof currentUser.hasAllStoreScope === "boolean"
      ? currentUser.hasAllStoreScope
      : isAdmin || isWarehouseManager;
  const hasWarehouseWideScope =
    typeof currentUser.hasWarehouseWideScope === "boolean"
      ? currentUser.hasWarehouseWideScope
      : isAdmin || isWarehouseManager;
  // 门店级管理者：按分配分店收口的店长；后端口径收口后，仓库经理也算（不再走全局分支）。
  const isStoreLevelManager = !hasAllStoreScope && (isStoreManager || isWarehouseManager);
  const isWarehouseAccessDelegate = !isAdmin && isWarehouseManager && hasAllStoreScope;
  const onlyOrder = onlyRole("Order") || hasRole("订货员");

  const assignedStoreCodes = () => {
    if (hasAllStoreScope) {
      return null;
    }
    if (currentUser.stores?.length) {
      return currentUser.stores.map((item) => item.storeCode).filter(Boolean);
    }
    // 收口后的仓库经理没有分配分店时是「一家都没有」，不能回落成 null（不限分店）。
    return isWarehouseManager ? [] : null;
  };

  const managedStoreCodes = () => {
    if (hasAllStoreScope) {
      return null;
    }
    if (isWarehouseManager && !currentUser.stores?.length) {
      return [];
    }
    if (currentUser.stores?.length) {
      // isPrimary=true 表示可管理分店；false 是已分配但只读范围。
      return currentUser.stores
        .filter((item) => item.isPrimary === true)
        .map((item) => item.storeCode)
        .filter(Boolean);
    }
    return null;
  };

  const canReadUser = hasPermission("Users.View");
  const canWriteUser = hasPermission("Users.Create") || hasPermission("Users.Edit");
  const canDeleteUser = hasPermission("Users.Delete");
  const canReadRole = hasPermission("Roles.View");
  const canWriteRole = hasPermission("Roles.Create") || hasPermission("Roles.Edit");
  const canDeleteRole = hasPermission("Roles.Delete");
  const canReadStore = hasPermission("Stores.View");
  const canWriteStore = hasPermission("Stores.Create") || hasPermission("Stores.Edit");
  const canDeleteStore = hasPermission("Stores.Delete");
  const canManageWarehouse = hasPermission("Warehouse.Manage");
  const canViewContainers = hasPermission(PERMISSIONS.Container.View);
  const canCreateContainer = hasPermission(PERMISSIONS.Container.Create);
  const canEditContainer = hasPermission(PERMISSIONS.Container.Edit);
  const canDeleteContainer = hasPermission(PERMISSIONS.Container.Delete);
  const canViewFullContainerNumber = hasPermission(PERMISSIONS.Container.ViewFullNumber);
  // 管理国内供应商的账号同样视为可看名称，与后端口径一致；管理员由 hasPermission 自动放行。
  const canViewDomesticSupplierName =
    hasPermission(PERMISSIONS.DomesticPurchase.ViewSupplierName) ||
    hasPermission(PERMISSIONS.DomesticPurchase.ManageSuppliers);
  const canManageStore = hasPermission("Stores.Edit") || hasPermission("Warehouse.Manage");

  const canReadOrder = hasPermission("Orders.View");
  // 普通订单建单和明细维护需要显式订单权限，旧 Warehouse.Manage 不再隐式放大。
  const canCreateOrder = hasPermission("Orders.Create");
  const canEditOrder = hasPermission("Orders.Edit");
  const canWriteOrder = canCreateOrder || canEditOrder;
  const canDeleteOrder = hasPermission("Orders.Delete");
  const canReadProduct = hasPermission("Products.View");
  const canWriteProduct = hasPermission("Products.Create") || hasPermission("Products.Edit");
  const canDeleteProduct = hasPermission("Products.Delete");

  const canViewReports = hasPermission("Reports.View");
  const canManageDeviceRegistration = hasPermission(PERMISSIONS.DeviceRegistration.Manage);
  const canManageDeviceActivationCodes = hasPermission(
    PERMISSIONS.DeviceRegistration.ActivationCodesManage
  );
  const canManageMobileDeviceActivationCodes = hasPermission(
    PERMISSIONS.DeviceRegistration.MobileActivationCodesManage
  );
  // 员工操作日志（老收银）：后端还会按可管理分店收口，这里只判断入口与核查权限。
  const canViewLegacyEmployeeLogs = hasPermission(PERMISSIONS.LegacyEmployeeLogs.View);
  const canReviewLegacyEmployeeLogs = hasPermission(PERMISSIONS.LegacyEmployeeLogs.Review);
  // 员工操作日志（新收银）：后端只放行管理员与店长类角色并按可管理分店收口；核查与老收银共用同一权限。
  const canViewPosOperationAudits = hasPermission(PERMISSIONS.PosTerminal.AuditView);
  // 日结记录：只认独立权限码；分店范围由后端收口（管理员全部，店长只看自己关联的分店）。
  const canViewDailyCloseRecords = hasPermission(PERMISSIONS.DailyCloseRecords.View);
  const canViewDeviceRegistration =
    canManageDeviceRegistration ||
    hasPermission(PERMISSIONS.DeviceRegistration.View) ||
    canManageDeviceActivationCodes ||
    canManageMobileDeviceActivationCodes;
  // 紧急登录凭证同时改变设备与系统级安全边界，两个权限缺一不可。
  const canManageEmergencyLoginGrants =
    canManageDeviceRegistration && hasPermission(PERMISSIONS.System.ManageSettings);
  const canViewEmployeeProfiles = hasPermission(PERMISSIONS.EmployeeProfiles.View);
  const canViewAttendancePersonal =
    isAdmin ||
    ATTENDANCE_PERSONAL_PERMISSIONS.some((permission) =>
      hasPermission(permission)
    );
  const canViewAttendanceManagement =
    isAdmin ||
    ATTENDANCE_MANAGEMENT_PERMISSIONS.some((permission) =>
      hasPermission(permission)
    );
  // 与后端口径一致：审批 / 驳回接口只认 Attendance.Approval.ReviewManagedStore（请假审核也走同一接口），
  // 只有「请假审核」或「查看全部考勤」的人看到按钮也会被 403。
  const canReviewAttendance =
    isAdmin || hasPermission(PERMISSIONS.Attendance.ApprovalReviewManagedStore);
  // 只认显式授权（不因管理员角色默认放开），没有时维持「申请人不能审自己」。
  const canReviewOwnAttendance = hasPermission(PERMISSIONS.Attendance.ApprovalReviewSelf);
  const canEditAttendanceHoliday =
    isAdmin || hasPermission(PERMISSIONS.Attendance.HolidayEditManagedStore);
  const canEditAttendanceSettings =
    isAdmin || hasPermission(PERMISSIONS.Attendance.SettingsEdit);
  const canViewAttendancePunchRecords =
    isAdmin || hasPermission(PERMISSIONS.Attendance.PunchViewManagedStore);
  // 代员工补录/修改打卡并直接生效；后端还会校验管理分店与工资周窗口。
  const canAdjustAttendancePunch =
    isAdmin || hasPermission(PERMISSIONS.Attendance.PunchAdjustManagedStore);
  const canViewLocalPurchase = hasPermission(PERMISSIONS.LocalPurchase.View);
  const canEditLocalPurchase = hasPermission(PERMISSIONS.LocalPurchase.Edit);
  const canPushLocalPurchaseToHq = hasPermission(PERMISSIONS.LocalPurchase.PushToHq);
  const canViewInstallmentOrders = hasPermission(PERMISSIONS.InstallmentOrders.View);
  const canViewAdvertisements = hasPermission(PERMISSIONS.Advertisements.View);
  const canManageAdvertisements = hasPermission(PERMISSIONS.Advertisements.Edit);
  const canViewStoreVouchers = hasPermission(PERMISSIONS.StoreVouchers.View);
  const canViewSeasonalCardRemaining = hasPermission(
    PERMISSIONS.SeasonalCards.Remaining.ViewManagedStore
  );
  const canSubmitSeasonalCardRemaining = hasPermission(
    PERMISSIONS.SeasonalCards.Remaining.SubmitManagedStore
  );
  const canCreateStoreProducts =
    hasPermission(PERMISSIONS.StoreProducts.Create);
  const canManageAttendance = canViewAttendanceManagement;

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
    isWarehouseAccessDelegate,
    onlyOrder,
    canReadOrder,
    canCreateOrder,
    canEditOrder,
    canWriteOrder,
    canDeleteOrder,
    canReadProduct,
    canWriteProduct,
    canDeleteProduct,
    canReadUser,
    canWriteUser,
    canDeleteUser,
    canReadRole,
    canWriteRole,
    canDeleteRole,
    canReadStore,
    canWriteStore,
    canDeleteStore,
    canManageWarehouse,
    canViewContainers,
    canCreateContainer,
    canEditContainer,
    canDeleteContainer,
    canViewFullContainerNumber,
    canViewDomesticSupplierName,
    canManageStore,
    canViewReports,
    canViewDeviceRegistration,
    canViewLegacyEmployeeLogs,
    canViewPosOperationAudits,
    canViewDailyCloseRecords,
    canReviewLegacyEmployeeLogs,
    canManageDeviceRegistration,
    canManageDeviceActivationCodes,
    canManageMobileDeviceActivationCodes,
    canManageEmergencyLoginGrants,
    canViewEmployeeProfiles,
    canViewAttendancePersonal,
    canViewAttendanceManagement,
    canReviewAttendance,
    canReviewOwnAttendance,
    canEditAttendanceHoliday,
    canEditAttendanceSettings,
    canViewAttendancePunchRecords,
    canAdjustAttendancePunch,
    canViewLocalPurchase,
    canEditLocalPurchase,
    canPushLocalPurchaseToHq,
    canViewInstallmentOrders,
    canViewAdvertisements,
    canManageAdvertisements,
    canViewStoreVouchers,
    canViewSeasonalCardRemaining,
    canSubmitSeasonalCardRemaining,
    canCreateStoreProducts,
    canManageAttendance,
    hasPermission,
    hasRole,
    onlyRole,
    hasAnyRole,
    hasAllRoles,
    assignedStoreCodes,
    managedStoreCodes,
  };
}
