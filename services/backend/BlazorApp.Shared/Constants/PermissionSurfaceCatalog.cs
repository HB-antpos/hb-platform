namespace BlazorApp.Shared.Constants
{
    /// <summary>
    /// 权限的「使用端」：该权限在哪些终端的界面或接口里生效。
    /// 同一个权限码可以同时服务多个终端（例如排班考勤大多数权限后台与移动端共用），所以是位标志。
    /// </summary>
    [Flags]
    public enum PermissionSurface
    {
        None = 0,

        /// <summary>收银端（WPF / 手持 / iPad 收银机）</summary>
        Pos = 1,

        /// <summary>Web 后台</summary>
        Web = 2,

        /// <summary>移动端 App</summary>
        Mobile = 4,
    }

    /// <summary>
    /// 权限码 → 使用端登记表（权威来源）。
    /// 为什么按码登记而不是按分类名推断：「POS 管理 / POS 日结 / POS 审计」等分类里混着后台和 App 页面的权限
    /// （如 PosProducts.*、DailyCloseRecords.View），分类名并不代表终端。
    /// 新增权限码必须在这里登记；PermissionSurfaceCatalogTests 会拦住遗漏。
    /// </summary>
    public static class PermissionSurfaceCatalog
    {
        /// <summary>收银端权限统一前缀：Permissions.PosTerminal.* 只下发给收银机，天然属于收银端。</summary>
        public const string PosTerminalPrefix = "Permissions.PosTerminal.";

        /// <summary>只在 Web 后台生效。</summary>
        private static readonly string[] WebOnlyCodes =
        {
            "Advertisements.Edit",
            "AustralianSuppliers.Edit",
            "Cash.AllStores.View",
            "Cash.Void",
            "Container.Create",
            "Container.Delete",
            "Container.Edit",
            "Dashboard",
            "DeviceRegistration.ActivationCodes.Manage",
            "DeviceRegistration.DeviceAgent.FindDevice",
            "DeviceRegistration.DeviceAgent.LostMode",
            "DeviceRegistration.DeviceAgent.ResetLockPassword",
            "DeviceRegistration.DeviceAgent.TakePhoto",
            "DeviceRegistration.DeviceAgent.ViewLocation",
            "DeviceRegistration.DeviceAgent.ViewLostPin",
            "DeviceRegistration.DeviceAgent.ViewPhoto",
            "DeviceRegistration.Manage",
            "DeviceRegistration.MobileActivationCodes.Manage",
            "DomesticPurchase.View",
            "EmployeeProfiles.EditPositionType",
            "LegacyEmployeeLogs.View",
            "LocalPurchase.Edit",
            "LocalPurchase.PushToHq",
            // 邮件：接入 / 停用分店邮箱、看发信记录只在网页后台；员工 App 不管理邮箱账号。
            "Mail.Manage",
            "Myob.Connection.Manage",
            "Myob.Employee.Bind",
            "Myob.Timesheet.Push",
            "OrderFront.BatchProductSales.View",
            "Orders.Delete",
            "Orders.Edit",
            // 商品陈列图：只有 Web 设计器与 Web 型号 / 商品参数页，手机端暂无入口（二期才做手机端只读查看）。
            "Planogram.Edit",
            "Planogram.Manage",
            "Planogram.View",
            "PosProducts.Manage",
            "PosProducts.View",
            "Prices.Delete",
            "Prices.Modify",
            "Prices.View",
            "PricingStrategy.Edit",
            "Products.Create",
            "Products.Delete",
            "Promotions.Edit",
            "Reports.Export",
            "Roles.Delete",
            "SalesDashboard.BatchProductSales.View",
            "SalesDashboard.CompactBoard.View",
            "SalesDashboard.HolidaySalesReport.View",
            "SalesDashboard.KfcRestockSignal.AllStores",
            "SalesDashboard.KfcRestockSignal.View",
            "SalesDashboard.LocalProductAnalysis.View",
            "SalesDashboard.LocalSupplierPurchaseSales.View",
            "SalesDashboard.MonthlyDailySalesDownload.View",
            "SalesDashboard.ProductMovement.View",
            "SalesDashboard.PurchaseAmount.View",
            "SalesDashboard.SalesData.View",
            "SalesDashboard.SalesDetail.View",
            "SeasonalCards.Remaining.ViewAllStores",
            "SeasonalCards.Tasks.Manage",
            "Store.ManageInfo",
            "StoreProducts.Create",
            "StoreProducts.Edit",
            "Stores.Create",
            "Stores.Delete",
            "Stores.Edit",
            "Stores.Sync",
            "SupplierPreorder.Manage",
            "SupplierPreorder.Order",
            "System.ManageAppDownloads",
            "System.ManagePerformanceBaseline",
            "System.ManageScheduledTasks",
            "System.ViewLogs",
            "System.ViewPerformanceBaseline",
            "Users.Delete",
            "Users.ViewWebConsole",
            "Warehouse.StartPicking",
            // 仓库配货（分店库存第 4 批）：只有 Web「仓库配货」页。
            "Warehouse.StoreAllocation",
            "Warehouse.StoreOrderReturn",
            "Warehouse.View",
        };

        /// <summary>只在移动端 App 生效。</summary>
        private static readonly string[] MobileOnlyCodes =
        {
            "Attendance.Availability.SubmitSelf",
            "Attendance.Leave.ApplySelf",
            "Attendance.Punch.AdjustManagedStore",
            "Attendance.Punch.Self",
            "Attendance.Schedule.ViewSelf",
            "Cash.Deposit.Create",
            "Cash.Expense.Create",
            "Cash.Overview.View",
            "CashRegisterUsers.MobileManage",
            "CashRegisterUsers.MobilePrint",
            "Chat.Admin",
            "Chat.Call",
            "Chat.Intercom",
            "Chat.ManageMembers",
            "Chat.ManageStoreGroup",
            "Chat.Use",
            "Container.MobileNewProductsView",
            "DeviceRegistration.DeviceAgent.BatteryAlert",
            "InstallmentOrders.View",
            "LocalPurchase.MobileView",
            // 邮件：看信、写信只在员工 App。
            "Mail.PersonalUse",
            "Mail.StoreUse",
            "Orders.Create",
            // 收银屏消息：目前只有员工 App 有页面（给门店收银设备发消息、看回执）。
            "PosMessages.Send",
            "PosMessages.View",
            "SalesOrders.View",
            "SeasonalProductInsights.View",
            "StoreProducts.EditName",
            "StoreProducts.PriceUpdates",
            "StoreProducts.SyncToOtherStores",
            "StoreVouchers.View",
            "System.ViewMobileAppInstallLinks",
            "Users.CreateStoreStaff",
            "Users.EditStoreStaff",
            "Users.GrantTemporaryAccess",
            "Users.ResetStoreStaffPassword",
            "Users.ViewStoreStaff",
            "Warehouse.Picking",
        };

        /// <summary>后台与移动端共用同一个权限码。</summary>
        private static readonly string[] WebAndMobileCodes =
        {
            "PosSettings.Manage",
            "PosSettings.View",
            "Advertisements.View",
            "Attendance.Admin.View",
            "Attendance.Approval.ReviewManagedStore",
            "Attendance.Approval.ReviewSelf",
            "Attendance.Approval.ViewManagedStore",
            "Attendance.Availability.ViewManagedStore",
            "Attendance.Holiday.EditManagedStore",
            "Attendance.Holiday.ViewStore",
            "Attendance.Leave.ReviewManagedStore",
            "Attendance.Leave.ViewManagedStore",
            "Attendance.Payroll.Edit",
            "Attendance.Payroll.Unlock",
            "Attendance.Payroll.View",
            "Attendance.Punch.ViewManagedStore",
            "Attendance.Schedule.EditManagedStore",
            "Attendance.Schedule.ViewStore",
            "Attendance.Settings.Edit",
            "AustralianSuppliers.View",
            "Container.View",
            "Container.ViewFullNumber",
            "DailyCloseRecords.View",
            "DeviceRegistration.View",
            "DomesticPurchase.ManagePrefixCodes",
            "DomesticPurchase.ManageProducts",
            "DomesticPurchase.ManageSuppliers",
            "DomesticPurchase.ViewSupplierName",
            "EmployeeProfiles.Edit",
            "EmployeeProfiles.EditManagedStore",
            "EmployeeProfiles.ReviewAvatarManagedStore",
            "EmployeeProfiles.ReviewSensitiveManagedStore",
            "EmployeeProfiles.View",
            "EmployeeProfiles.ViewManagedStore",
            "FaceCapture.Cameras.Manage",
            "FaceCapture.Images.View",
            "FaceMatch.Manage",
            "FaceMatch.Settings.Manage",
            "FaceMatch.Unwelcome.Approve",
            "FaceMatch.Unwelcome.Manage",
            "FaceMatch.Unwelcome.Hits.View",
            "FaceMatch.Unwelcome.Notify",
            "FaceMatch.Unwelcome.Review",
            "LegacyEmployeeLogs.Review",
            "LocalPurchase.View",
            "Myob.Payslip.Download",
            "Myob.Payslip.Email",
            "Myob.Payslip.ViewAllStores",
            "Myob.Payslip.ViewManagedStore",
            "OrderFront",
            "Orders.View",
            "PricingStrategy.View",
            "Products.Edit",
            "Products.View",
            "Promotions.View",
            "Reports.ProductMovement.View",
            "Reports.View",
            "Roles.Create",
            "Roles.Edit",
            "Roles.ManagePermissions",
            "Roles.ManageUsers",
            "Roles.View",
            "SalesDashboard.WarehouseFlow.View",
            "SeasonalCards.Remaining.SubmitManagedStore",
            "SeasonalCards.Remaining.ViewManagedStore",
            "Store.ManageOperations",
            "StoreProducts.View",
            // 分店客流统计：Web /pos-admin/store-traffic 与移动端「分店客流」共用。
            "StoreTraffic.View",
            "Stores.View",
            "System.ManageSettings",
            "System.ViewAppDownloads",
            "Users.Create",
            "Users.Edit",
            "Users.ManagePosTerminalPermissions",
            "Users.ManageRoles",
            "Users.ManageStores",
            "Users.ResetPassword",
            "Users.View",
            "Warehouse.Manage",
            "Warehouse.ManageCategories",
            "Warehouse.ManageLocations",
            "Warehouse.ManageOrders",
            "Warehouse.ManageProducts",
            // 撤销价格变更任务：Web「价格变更任务」页与移动端「价格和标签」共用。
            "Warehouse.CancelPriceUpdateTasks",
            // 扫码打包拆成两个入口：「仓库打包」（Warehouse.Packing）与「分店打包」（StorePacking.Use），移动端与 Web 都有。
            "Warehouse.Packing",
            "StorePacking.Use",
            // 分店打包里的「重新开箱 / 重新开托」，移动端与 Web 都有。
            "StorePacking.Reopen",
            // 分店库存：Web「分店库存」与移动端「库存管理」共用；Manage 在移动端只用来看全部分店，设置只在 Web。
            "Inventory.Manage",
            "Inventory.Receive",
            "Inventory.View",
            // 分店库存第 2 批：盘点、自用损耗和其它出入库，Web 与移动端都有。
            "Inventory.Adjust",
            "Inventory.Count",
            // 订货推荐：Web「供应商订货推荐」与移动端「订货推荐」共用。
            "Inventory.Reorder",
        };

        private static readonly IReadOnlyDictionary<string, PermissionSurface> Registered = BuildRegistry();

        private static Dictionary<string, PermissionSurface> BuildRegistry()
        {
            var registry = new Dictionary<string, PermissionSurface>(StringComparer.OrdinalIgnoreCase);
            foreach (var code in WebOnlyCodes) registry.Add(code, PermissionSurface.Web);
            foreach (var code in MobileOnlyCodes) registry.Add(code, PermissionSurface.Mobile);
            foreach (var code in WebAndMobileCodes)
                registry.Add(code, PermissionSurface.Web | PermissionSurface.Mobile);
            return registry;
        }

        /// <summary>该权限码是否已显式登记（收银端前缀视为已登记）。</summary>
        public static bool IsRegistered(string code) =>
            IsPosTerminalCode(code) || Registered.ContainsKey(code);

        /// <summary>
        /// 解析权限码的使用端。未登记的码（例如管理员在页面里手工新增的权限）默认按后台处理，
        /// 因为手工新增的权限只能出现在后台的权限管理里。
        /// </summary>
        public static PermissionSurface Resolve(string? code)
        {
            if (string.IsNullOrWhiteSpace(code)) return PermissionSurface.Web;
            if (IsPosTerminalCode(code)) return PermissionSurface.Pos;
            return Registered.TryGetValue(code, out var surface) ? surface : PermissionSurface.Web;
        }

        /// <summary>给前端的稳定字符串：pos / web / mobile，顺序固定。</summary>
        public static List<string> ResolveNames(string? code)
        {
            var surface = Resolve(code);
            var names = new List<string>(3);
            if (surface.HasFlag(PermissionSurface.Pos)) names.Add("pos");
            if (surface.HasFlag(PermissionSurface.Web)) names.Add("web");
            if (surface.HasFlag(PermissionSurface.Mobile)) names.Add("mobile");
            return names;
        }

        private static bool IsPosTerminalCode(string code) =>
            code.StartsWith(PosTerminalPrefix, StringComparison.OrdinalIgnoreCase);
    }
}
