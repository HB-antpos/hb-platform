namespace BlazorApp.Shared.Constants
{
    public sealed record PermissionSeedDefinition(
        string Code,
        string Name,
        string Category,
        string Description
    );

    public sealed record RolePermissionTemplateDefinition(
        string RoleName,
        IReadOnlyList<string> PermissionCodes
    );

    public static class PermissionSeedData
    {
        public static IReadOnlyList<PermissionSeedDefinition> AttendancePermissions { get; } =
            new List<PermissionSeedDefinition>
            {
                // 自助类权限只在移动端「个人考勤」与考勤自助接口生效，Web 排班页不读取这四项。
                new(Permissions.Attendance.Schedule.ViewSelf, "查看自己的排班", "排班考勤", "移动端「个人考勤」- 查看自己的排班"),
                new(Permissions.Attendance.Schedule.ViewStore, "查看相关分店排班", "排班考勤", "Web 页面 /pos-admin/schedule-attendance 与移动端「考勤管理」- 查看相关分店排班"),
                new(Permissions.Attendance.Schedule.EditManagedStore, "编辑管理分店排班", "排班考勤", "Web 页面 /pos-admin/schedule-attendance 与移动端「考勤管理」- 编辑管理分店排班"),
                new(Permissions.Attendance.Availability.SubmitSelf, "上报自己的可上班时间", "排班考勤", "移动端「个人考勤」- 上报自己的可上班时间"),
                new(Permissions.Attendance.Availability.ViewManagedStore, "查看管理分店可上班时间", "排班考勤", "Web 页面 /pos-admin/schedule-attendance 与移动端「考勤管理」- 查看管理分店可上班时间"),
                new(Permissions.Attendance.Punch.Self, "本人打卡", "排班考勤", "移动端「个人考勤」- 本人打卡"),
                new(Permissions.Attendance.Punch.ViewManagedStore, "查看管理分店打卡记录", "排班考勤", "Web 页面 /pos-admin/schedule-attendance 与移动端「考勤管理」- 查看管理分店打卡记录"),
                new(Permissions.Attendance.Punch.AdjustManagedStore, "补卡与修改管理分店打卡", "排班考勤", "移动端「考勤管理」- 为管理分店员工补录或修改打卡并直接生效（可改本周，周一、周二可改上周）；店长本人补卡也需此权限才免审核"),
                new(Permissions.Attendance.Approval.ViewManagedStore, "查看管理分店审核记录", "排班考勤", "Web 页面 /pos-admin/schedule-attendance 与移动端「考勤管理」- 查看管理分店审核记录"),
                new(Permissions.Attendance.Approval.ReviewManagedStore, "审核管理分店考勤", "排班考勤", "Web 页面 /pos-admin/schedule-attendance 与移动端「考勤管理」- 审核管理分店考勤"),
                // 仅注册，不写入任何角色模板：审批类权限在生产手动授权；入库由版本号迁移 20261026.001 幂等完成。
                new(Permissions.Attendance.Approval.ReviewSelf, "审核本人考勤申请", "排班考勤", "Web 页面 /pos-admin/schedule-attendance 与移动端「考勤管理」- 持有者可审核自己提交的考勤申请，审核记录标记「本人审批」"),
                new(Permissions.Attendance.Holiday.ViewStore, "查看分店公共假期", "排班考勤", "Web 页面 /pos-admin/schedule-attendance 与移动端「考勤管理」- 查看分店公共假期"),
                new(Permissions.Attendance.Holiday.EditManagedStore, "编辑管理分店公共假期", "排班考勤", "Web 页面 /pos-admin/schedule-attendance 与移动端「考勤管理」- 编辑管理分店公共假期"),
                new(Permissions.Attendance.Leave.ApplySelf, "本人提交请假申请", "排班考勤", "移动端「个人考勤」- 本人提交请假申请"),
                new(Permissions.Attendance.Leave.ViewManagedStore, "查看管理分店请假申请", "排班考勤", "Web 页面 /pos-admin/schedule-attendance 与移动端「考勤管理」- 查看管理分店请假申请"),
                new(Permissions.Attendance.Leave.ReviewManagedStore, "审核管理分店请假申请", "排班考勤", "Web 页面 /pos-admin/schedule-attendance 与移动端「考勤管理」- 审核管理分店请假申请"),
                new(Permissions.Attendance.Settings.Edit, "编辑考勤设置", "排班考勤", "Web 页面 /pos-admin/schedule-attendance 与移动端「考勤管理」- 编辑考勤设置"),
                // 工资三项仅注册，不写入任何角色模板：默认谁都没有、生产手动授权；入库由版本号迁移 20261026.002 幂等完成。
                new(Permissions.Attendance.Payroll.View, "查看工资表与时薪表", "排班考勤", "Web 页面 /pos-admin/attendance-payroll 与移动端「考勤管理」- 查看工资表、个人时薪表"),
                new(Permissions.Attendance.Payroll.Edit, "编辑时薪、工资备注与提交锁定", "排班考勤", "Web 页面 /pos-admin/attendance-payroll 与移动端「考勤管理」- 新增时薪生效记录、填写工资备注与年假核定工时、提交并锁定发薪周期"),
                new(Permissions.Attendance.Payroll.Unlock, "解锁已提交的发薪周期", "排班考勤", "Web 页面 /pos-admin/attendance-payroll 与移动端「考勤管理」- 解锁已提交的发薪周期（需填写原因，留操作记录）"),
                new(Permissions.Attendance.Admin.View, "查看全部考勤管理", "排班考勤", "Web 页面 /pos-admin/schedule-attendance 与移动端「考勤管理」- 查看全部分店考勤管理"),
            };

        public static IReadOnlyList<PermissionSeedDefinition> SeasonalCardPermissions { get; } =
            new List<PermissionSeedDefinition>
            {
                new(
                    Permissions.SeasonalCards.Remaining.ViewManagedStore,
                    "查看管理分店季节卡剩余",
                    "季节卡片",
                    "移动端「季节卡」- 查看管理分店季节卡剩余上报记录"
                ),
                new(
                    Permissions.SeasonalCards.Remaining.SubmitManagedStore,
                    "提交管理分店季节卡剩余",
                    "季节卡片",
                    "移动端「季节卡」- 提交管理分店季节卡剩余"
                ),
                // 仅注册，不写入角色模板：由管理员在角色管理里授予总部账号；入库由版本号迁移 20261009.001 幂等完成。
                new(
                    Permissions.SeasonalCards.Remaining.ViewAllStores,
                    "查看全部分店季节卡填报统计",
                    "季节卡片",
                    "Web 后台「节日贺卡填报统计」- 查看全部分店的贺卡剩余填报汇总、未填报分店与单店提交历史"
                ),
                // 仅注册，不写入角色模板；入库和授给 WarehouseManager 都由版本号迁移 20261231.002 幂等完成。
                new(
                    Permissions.SeasonalCards.Tasks.Manage,
                    "发送季节卡填报任务",
                    "季节卡片",
                    "Web 后台「节日贺卡填报统计」- 给分店店长发送贺卡填报任务，修改、催办和结束任务"
                ),
            };

        public static IReadOnlyList<PermissionSeedDefinition> SalesDashboardPermissions { get; } =
            new List<PermissionSeedDefinition>
            {
                new(Permissions.SalesDashboard.SalesDataView, "查看销售数据", "销售看板", "Web 页面 /executive-sales-intelligence/overview - 查看营业额、订单、客流及分店销售表现"),
                new(Permissions.SalesDashboard.SalesDetailView, "查看销售明细", "销售看板", "Web 页面 /executive-sales-intelligence/sales-detail-v2 - 按供应商、分店和商品查看销售明细"),
                new(Permissions.SalesDashboard.CompactBoardView, "查看独立销售看板", "销售看板", "Web 页面 /executive-sales-intelligence/compact-sales-board - 查看紧凑布局的分店、供应商和商品销售数据"),
                new(Permissions.SalesDashboard.MonthlyDailySalesDownloadView, "查看月度日销售下载", "销售看板", "Web 页面 /executive-sales-intelligence/monthly-daily-sales-download - 按分店、按日查看并下载某个月的营业额、刷卡和现金"),
                new(Permissions.SalesDashboard.HolidaySalesReportView, "查看节日销售报告", "销售看板", "Web 页面 /executive-sales-intelligence/holiday-sales-report - 查看万圣节 KFC / Brazco 商品的销售、卖断提前天数、滞销与库存，可看全部分店合计或单店"),
                new(Permissions.SalesDashboard.ProductMovementView, "查看商品经营分析", "销售看板", "Web 页面 /executive-sales-intelligence/product-movement-report - 查看商品经营表现和店长动作建议"),
                new(Permissions.SalesDashboard.BatchProductSalesView, "查看批量货号销量", "销售看板", "Web 页面 /executive-sales-intelligence/purchase-sales-analysis「批量货号销量」标签 - 按导入货号查看商品每日销量、分店销量及折扣成交情况"),
                new(Permissions.SalesDashboard.WarehouseFlowView, "查看仓库商品流转分析", "销售看板", "Web 页面 /executive-sales-intelligence/warehouse-product-flow-analysis 与移动端「仓库商品进销」- 查看仓库商品的进货、发货和销售流转"),
                new(Permissions.SalesDashboard.LocalProductAnalysisView, "查看澳洲本地商品分析", "销售看板", "Web 页面 /executive-sales-intelligence/local-product-sales-analysis - 查看澳洲本地商品的进货与销售表现"),
                new(Permissions.SalesDashboard.PurchaseAmountView, "查看进货金额看板", "销售看板", "Web 页面 /executive-sales-intelligence/purchase-amount-dashboard - 查看各分店仓库订单、本地供应商进货金额及营业额"),
                new(Permissions.SalesDashboard.LocalSupplierPurchaseSalesView, "查看分店进货销量分析", "销售看板", "Web 页面 /executive-sales-intelligence/purchase-sales-analysis「分店进货销量分析」标签 - 按分店和供应商查看最近进货、逐日销量图与售出比"),
                new(Permissions.SalesDashboard.KfcRestockSignalView, "查看 KFC 补货信号", "销售看板", "报告页面 /reports/kfc-uncle-bills/ - 查看 Uncle Bills (KFC) 的畅销、预测、库存缺口与进销累计，只能看自己关联的门店"),
                new(Permissions.SalesDashboard.KfcRestockSignalAllStores, "查看 KFC 补货信号全部门店", "销售看板", "报告页面 /reports/kfc-uncle-bills/ - 在「查看 KFC 补货信号」基础上查看全部门店的数据与全链汇总"),
            };

        private static IReadOnlyList<string> AttendanceSelfServicePermissionCodes { get; } =
            new[]
            {
                Permissions.Attendance.Schedule.ViewSelf,
                Permissions.Attendance.Availability.SubmitSelf,
                Permissions.Attendance.Punch.Self,
                Permissions.Attendance.Leave.ApplySelf,
            };

        private static IReadOnlyList<string> StoreManagerAliasPermissionCodes { get; } =
            new[]
            {
                Permissions.PosTerminal.Audit.View,
                Permissions.Users.ViewStoreStaff,
                Permissions.Users.ManagePosTerminalPermissions,
                Permissions.Users.CreateStoreStaff,
                Permissions.Users.EditStoreStaff,
                Permissions.Users.ResetStoreStaffPassword,
                Permissions.EmployeeProfiles.ReviewSensitiveManagedStore,
            };

        // 日结记录查看只授予 StoreManager 与「店长」；「经理」仍用上面的共用别名模板，由管理员按需在角色管理里再授。
        // 与 20261007_AddDailyCloseRecordsPermission.sql 的授予范围保持一致。
        private static IReadOnlyList<string> StoreManagerChineseAliasPermissionCodes { get; } =
            StoreManagerAliasPermissionCodes
                .Append(Permissions.DailyCloseRecords.View)
                // 分店客流统计只有计数，默认给 StoreManager 与「店长」；与 20261130_SplitFacePermissions.sql 授予范围一致。
                .Append(Permissions.StoreTraffic.View)
                // 员工头像审核给 StoreManager 与「店长」；与迁移 20261227.001 的授予范围一致。
                .Append(Permissions.EmployeeProfiles.ReviewAvatarManagedStore)
                // 分店库存的看和入库给 StoreManager 与「店长」；与迁移 20270101.002 的授予范围一致。
                .Append(Permissions.Inventory.View)
                .Append(Permissions.Inventory.Receive)
                // 盘点、自用损耗和其它出入库同样给 StoreManager 与「店长」；与迁移 20270102.001 的授予范围一致。
                .Append(Permissions.Inventory.Count)
                .Append(Permissions.Inventory.Adjust)
                // 订货推荐给 StoreManager 与「店长」；与迁移 20270102.002 的授予范围一致。
                .Append(Permissions.Inventory.Reorder)
                .ToList();

        private static IReadOnlyList<string> StoreManagerPermissionCodes { get; } =
            new[]
            {
                Permissions.Attendance.Schedule.ViewSelf,
                Permissions.Attendance.Schedule.ViewStore,
                Permissions.Attendance.Schedule.EditManagedStore,
                Permissions.Attendance.Availability.SubmitSelf,
                Permissions.Attendance.Availability.ViewManagedStore,
                Permissions.Attendance.Punch.Self,
                Permissions.Attendance.Punch.ViewManagedStore,
                Permissions.Attendance.Approval.ViewManagedStore,
                Permissions.Attendance.Approval.ReviewManagedStore,
                Permissions.Attendance.Holiday.ViewStore,
                Permissions.Attendance.Holiday.EditManagedStore,
                Permissions.Attendance.Leave.ApplySelf,
                Permissions.Attendance.Leave.ViewManagedStore,
                Permissions.Attendance.Leave.ReviewManagedStore,
                Permissions.SeasonalCards.Remaining.ViewManagedStore,
                Permissions.SeasonalCards.Remaining.SubmitManagedStore,
                Permissions.DeviceRegistration.View,
                Permissions.DeviceRegistration.Manage,
                Permissions.PosTerminal.Audit.View,
                Permissions.DailyCloseRecords.View,
                Permissions.Users.ViewStoreStaff,
                Permissions.Users.ManagePosTerminalPermissions,
                Permissions.Users.CreateStoreStaff,
                Permissions.Users.EditStoreStaff,
                Permissions.Users.ResetStoreStaffPassword,
                Permissions.EmployeeProfiles.ReviewSensitiveManagedStore,
                Permissions.EmployeeProfiles.ReviewAvatarManagedStore,
                Permissions.Container.MobileNewProductsView,
                Permissions.StoreTraffic.View,
                Permissions.Inventory.View,
                Permissions.Inventory.Receive,
                Permissions.Inventory.Count,
                Permissions.Inventory.Adjust,
                Permissions.Inventory.Reorder,
            };

        public static IReadOnlyList<string> PosTerminalLineDiscountPermissionCodes { get; } =
            new[]
            {
                Permissions.PosTerminal.Sales.LineManualDiscount,
                Permissions.PosTerminal.Sales.LineQuickDiscount10Percent,
                Permissions.PosTerminal.Sales.LineQuickDiscount20Percent,
                Permissions.PosTerminal.Sales.LineQuickDiscount30Percent,
                Permissions.PosTerminal.Sales.LineQuickDiscount40Percent,
                Permissions.PosTerminal.Sales.LineQuickDiscount50Percent,
            };

        public static IReadOnlyList<string> PosTerminalOrderDiscountPermissionCodes { get; } =
            new[]
            {
                Permissions.PosTerminal.Sales.OrderManualDiscount,
                Permissions.PosTerminal.Sales.OrderQuickDiscount10Percent,
                Permissions.PosTerminal.Sales.OrderQuickDiscount20Percent,
                Permissions.PosTerminal.Sales.OrderQuickDiscount30Percent,
                Permissions.PosTerminal.Sales.OrderQuickDiscount40Percent,
                Permissions.PosTerminal.Sales.OrderQuickDiscount50Percent,
            };

        public static IReadOnlyList<string> PosTerminalBusinessPermissionCodes { get; } =
            new[]
            {
                Permissions.PosTerminal.Sales.View,
                Permissions.PosTerminal.Sales.AddItem,
                Permissions.PosTerminal.Sales.AddOpenItem,
                Permissions.PosTerminal.Sales.RemoveLine,
                Permissions.PosTerminal.Sales.ChangeQuantity,
                Permissions.PosTerminal.Sales.ChangePrice,
                Permissions.PosTerminal.Sales.ClearCart,
                Permissions.PosTerminal.Sales.HoldOrder,
                Permissions.PosTerminal.Sales.RecallOrder,
                Permissions.PosTerminal.Payment.View,
                Permissions.PosTerminal.Payment.TakeCash,
                Permissions.PosTerminal.Payment.TakeCard,
                Permissions.PosTerminal.Payment.TakeVoucher,
                Permissions.PosTerminal.Payment.RemoveTender,
                Permissions.PosTerminal.Payment.Confirm,
                Permissions.PosTerminal.Returns.View,
                Permissions.PosTerminal.Returns.AddReceiptLine,
                Permissions.PosTerminal.Returns.AddNoReceiptItem,
                Permissions.PosTerminal.Returns.Confirm,
                Permissions.PosTerminal.History.View,
                Permissions.PosTerminal.History.Recall,
                Permissions.PosTerminal.History.Reprint,
                Permissions.PosTerminal.DailyClose.View,
                Permissions.PosTerminal.DailyClose.Save,
                Permissions.PosTerminal.DailyClose.Reprint,
                Permissions.PosTerminal.Installments.View,
                Permissions.PosTerminal.Installments.Create,
                Permissions.PosTerminal.Installments.AddRepayment,
                Permissions.PosTerminal.Installments.Cancel,
                Permissions.PosTerminal.Installments.ConfirmPickup,
                Permissions.PosTerminal.Installments.AmendLines,
                Permissions.PosTerminal.CashDrawer.Open,
                Permissions.PosTerminal.CashMovement.CashIn,
                Permissions.PosTerminal.CashMovement.CashOut,
                Permissions.PosTerminal.CashMovement.Void,
                Permissions.PosTerminal.Receipt.PrintLast,
            }
            .Concat(PosTerminalLineDiscountPermissionCodes)
            .Concat(PosTerminalOrderDiscountPermissionCodes)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();

        /// <summary>
        /// 收银端「设置 / 客显 / 特价商品 / 同步」这类不属于销售业务、但店长与仓库管理需要能按店转授给员工的权限。
        /// 只用于「按店 POS 收银权限」页（<c>UserStorePosTerminalPermissionService</c>）；
        /// 刻意不并入 <see cref="PosTerminalBusinessPermissionCodes"/>，因为后者还被账号直接权限委派、复制权限等路径共用，
        /// 那些路径对 POS 系统级权限仍保持「只有管理员能授」。
        /// 不含 Audit.View：员工操作日志是审计入口，不是收银机上的功能开关。
        /// </summary>
        public static IReadOnlyList<string> PosTerminalDelegableSystemPermissionCodes { get; } =
            new[]
            {
                Permissions.PosTerminal.Settings.View,
                Permissions.PosTerminal.Settings.PaymentTerminal,
                Permissions.PosTerminal.Settings.ReceiptPrinter,
                Permissions.PosTerminal.Settings.CatalogDownload,
                Permissions.PosTerminal.Settings.CatalogReset,
                Permissions.PosTerminal.Settings.TestDataReset,
                Permissions.PosTerminal.Settings.DeviceRegistration,
                Permissions.PosTerminal.Settings.AppUpdate,
                Permissions.PosTerminal.CustomerDisplay.Manage,
                Permissions.PosTerminal.SpecialProducts.View,
                Permissions.PosTerminal.SpecialProducts.AddToCart,
                Permissions.PosTerminal.SpecialProducts.Manage,
                Permissions.PosTerminal.System.Sync,
            };

        /// <summary>「按店 POS 收银权限」页对店长 / 仓库管理开放的完整范围 = 业务白名单 + 可转授的系统级权限。</summary>
        public static IReadOnlyList<string> PosTerminalStoreDelegablePermissionCodes { get; } =
            PosTerminalBusinessPermissionCodes
                .Concat(PosTerminalDelegableSystemPermissionCodes)
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();

        public static IReadOnlyList<string> OrderRolePermissionCodes { get; } =
            new[]
            {
                Permissions.OrderFront.View,
                Permissions.Orders.Create,
                Permissions.LocalPurchase.MobileView,
                // 订货账号看本店库存、点入库和撤销；与迁移 20270101.002 的授予范围一致。
                Permissions.Inventory.View,
                Permissions.Inventory.Receive,
                // 订货账号也能盘点、登记自用损耗和其它出入库；与迁移 20270102.001 的授予范围一致。
                Permissions.Inventory.Count,
                Permissions.Inventory.Adjust,
                // 订货账号看订货推荐、标已下单；与迁移 20270102.002 的授予范围一致。
                Permissions.Inventory.Reorder,
            };

        public static IReadOnlySet<string> DeprecatedPermissionCodes { get; } =
            new HashSet<string>(StringComparer.OrdinalIgnoreCase)
            {
                "AustralianSuppliers",
                "LocalInvocie",
                "LocalInvocie.View",
                "LocalInvocie.Create",
                "LocalInvocie.Edit",
                "LocalInvocie.Delete",
                "LocalPurchase",
                "StoreProducts",
                "Promotions",
                "PricingStrategy",
                "ChinaProduct.View",
                "ChinaProduct.Create",
                "ChinaProduct.Edit",
                "ChinaProduct.Delete",
                Permissions.PosTerminal.Sales.LineDiscount,
                Permissions.PosTerminal.Sales.OrderDiscount,
                // 以下权限码从未被任何接口、页面或菜单消费，已从常量与种子中移除，启动时软删历史记录。
                "Prices.View",
                "Prices.Modify",
                "Prices.Delete",
                "Reports.Export",
                "Warehouse.View",
                "DomesticPurchase.View",
                "Store.ManageInfo",
            };

        private static IReadOnlyList<PermissionSeedDefinition> SharedPermissionSeeds { get; } =
            new List<PermissionSeedDefinition>
            {
                new(Permissions.Users.View, "查看用户", "用户管理", "移动端「员工列表」「用户管理」与用户查询接口 - 查看用户列表与详情；Web 后台 /system/users 菜单另由 Users.ViewWebConsole 控制"),
                // 店长主要用移动端管理店员，Web 后台用户管理页单独授权，避免 Users.View 同时点亮两端菜单。
                new(Permissions.Users.ViewWebConsole, "查看 Web 用户管理", "用户管理", "Web 页面 /system/users - 显示并进入 Web 后台用户管理页"),
                new(Permissions.Users.Create, "创建用户", "用户管理", "Web 页面 /system/users - 创建后台用户"),
                new(Permissions.Users.Edit, "编辑用户", "用户管理", "Web 页面 /system/users - 编辑用户基础信息"),
                new(Permissions.Users.Delete, "删除用户", "用户管理", "Web 页面 /system/users - 删除或停用用户"),
                new(Permissions.Users.ManageRoles, "管理用户角色", "用户管理", "Web 页面 /system/users - 分配或移除用户角色"),
                new(Permissions.Users.ManageStores, "管理用户分店", "用户管理", "Web 页面 /system/users - 维护用户关联分店"),
                new(Permissions.Users.ManagePosTerminalPermissions, "管理分店 POS 权限", "用户管理", "Web 页面 /system/users - 按分店维护收银员 POS 终端业务权限"),
                new(Permissions.Users.ResetPassword, "重置密码", "用户管理", "Web 页面 /system/users - 重置用户登录密码"),
                new(Permissions.Users.ViewStoreStaff, "查看本店员工", "用户管理", "移动端「员工管理」- 查看本店店员列表与详情（不含 Web 全局用户管理）"),
                new(Permissions.Users.CreateStoreStaff, "新建本店店员", "用户管理", "移动端「员工列表」- 为本人主分店新建店员账号（不含 Web 全局用户管理）"),
                new(Permissions.Users.EditStoreStaff, "编辑本店店员", "用户管理", "移动端「员工列表」- 编辑、停用本人主分店店员并管理其个人码（不含 Web 全局用户管理）"),
                new(Permissions.Users.ResetStoreStaffPassword, "重置本店店员密码", "用户管理", "移动端「员工列表」- 重置本人主分店店员密码并要求其首次登录改密（不含 Web 全局用户管理）"),
                new(Permissions.Users.GrantTemporaryAccess, "授予店员临时权限", "用户管理", "移动端「人员管理 > 人员详情」- 给所管理分店的店员授予或收回上班期间的临时功能（扫码查询、价格更新、分店打包）"),
                new(Permissions.EmployeeProfiles.View, "查看员工个人信息", "用户管理", "Web 页面 /system/employee-profiles 与移动端「员工资料」- 查看员工个人信息列表与详情"),
                new(Permissions.EmployeeProfiles.Edit, "维护员工个人信息", "用户管理", "移动端「员工资料」编辑本人资料；Web 页面 /system/employee-profiles 后台编辑另需管理员角色 - 维护身份、银行、养老金、地址等资料"),
                new(Permissions.EmployeeProfiles.EditPositionType, "修改职位类型", "用户管理", "个人信息 - 修改全职、兼职、临时工等职位类型，保存时仍需维护员工个人信息权限"),
                new(Permissions.EmployeeProfiles.ReviewSensitiveManagedStore, "审核管理分店员工敏感资料", "用户管理", "移动端员工敏感资料审核 - 审核管理分店内普通员工提交的敏感资料变更"),
                new(Permissions.EmployeeProfiles.ViewManagedStore, "查看员工个人信息（管理分店）", "用户管理", "Web「员工个人信息维护」页面与用户管理「个人信息」页签、移动端「人员管理 > 资料」与人员详情 - 查看管理范围内员工的个人信息（银行 / 公积金 / 证件号脱敏）；管理员全部分店，店长限管理分店"),
                new(Permissions.EmployeeProfiles.EditManagedStore, "维护员工个人信息（管理分店）", "用户管理", "Web 与移动端 - 修改管理范围内员工的手机、性别、地址等非敏感资料（改职位类型另需修改职位类型权限；银行 / 公积金 / 证件 / 生日仍走员工提交审核）"),
                new(Permissions.EmployeeProfiles.ReviewAvatarManagedStore, "审核员工头像（管理分店）", "用户管理", "移动端「人员管理」与 Web 员工个人信息维护 - 审核员工提交的真实头像；管理员审全部，店长限管理分店的普通员工"),
                new(Permissions.Roles.View, "查看角色", "角色管理", "Web 页面 /system/roles、/system/permissions 与移动端「角色」- 查看角色和权限配置"),
                new(Permissions.Roles.Create, "创建角色", "角色管理", "Web 页面 /system/roles - 创建角色"),
                new(Permissions.Roles.Edit, "编辑角色", "角色管理", "Web 页面 /system/roles - 编辑角色基础信息"),
                new(Permissions.Roles.Delete, "删除角色", "角色管理", "Web 页面 /system/roles - 删除角色"),
                new(Permissions.Roles.ManagePermissions, "管理角色权限", "角色管理", "Web 页面 /system/roles 与 /system/permissions - 分配或移除角色权限"),
                new(Permissions.Roles.ManageUsers, "管理角色用户", "角色管理", "Web 页面 /system/roles - 管理角色关联用户"),
                new(Permissions.Stores.View, "查看分店", "分店管理", "Web 页面 /system/stores - 查看分店列表与详情"),
                new(Permissions.Stores.Create, "创建分店", "分店管理", "Web 页面 /system/stores - 创建分店"),
                new(Permissions.Stores.Edit, "编辑分店", "分店管理", "Web 页面 /system/stores - 编辑分店资料"),
                new(Permissions.Stores.Delete, "删除分店", "分店管理", "Web 页面 /system/stores - 删除分店"),
                new(Permissions.Stores.Sync, "同步分店数据", "分店管理", "Web 页面 /system/stores - 同步分店数据"),
                new(Permissions.Products.View, "查看商品", "商品管理", "Web 页面 /domestic-purchase/domestic-products - 查看国内商品"),
                // 商品创建/导入页面由 DomesticPurchase.ManageProducts 控制，这里只守国内商品维护接口。
                new(Permissions.Products.Create, "创建商品", "商品管理", "Web 页面 /domestic-purchase/domestic-products - 新增国内商品"),
                new(Permissions.Products.Edit, "编辑商品", "商品管理", "Web 页面 /domestic-purchase/domestic-products 与 /warehouse/container 明细 - 编辑国内商品、对齐货柜明细国内货号"),
                new(Permissions.Products.Delete, "删除商品", "商品管理", "Web 页面 /domestic-purchase/domestic-products - 删除国内商品"),
                // Orders.* 语义是分店订货单；Orders.View 按历史决策同时守 Web 收银记录页，移动端销售订单另用 SalesOrders.View。
                new(Permissions.Orders.View, "查看订单", "分店订货", "Web 页面 /pos-admin/sales-orders 收银记录与移动端「订货单」- 查看收银记录、分店订货单与到货预告"),
                new(Permissions.Orders.Create, "创建订单", "分店订货", "移动端「首页」「购物车」与浏览器扩展 - 提交分店订货单"),
                new(Permissions.Orders.Edit, "编辑订单", "分店订货", "分店订货接口 - 编辑分店订货单"),
                new(Permissions.Orders.Delete, "删除订单", "分店订货", "分店订货接口 - 删除分店订货单"),
                new(Permissions.SalesOrders.View, "查看销售订单", "分店订货", "移动端「销售订单」- 按分店、日期与订单类型查看销售订单、明细及发票"),
                new(Permissions.InstallmentOrders.View, "查看分期付款订单", "分店财务", "移动端「分期订单」- 查看分店分期付款订单与支付记录"),
                new(Permissions.StoreVouchers.View, "查看分店代金券", "分店财务", "移动端「分店代金券」- 查看分店代金券使用情况与关联订单"),
                // 现金管理五个码仅注册，不写入角色模板：涉及现金流水，由管理员显式授予；入库由版本号迁移 20261008.001 幂等完成。
                new(Permissions.PosSettings.View, "查看收银端设置", "POS 管理", "Web 页面 /system/pos-settings 与员工 App「收银端设置」- 查看全局、门店、设备的收银端设置与设备应用情况"),
                new(Permissions.PosSettings.Manage, "管理收银端设置", "POS 管理", "Web 页面 /system/pos-settings 与员工 App「收银端设置」- 修改全局、门店、设备的收银端设置并下发到收银机"),
                // 收银屏消息两个码仅注册，不写入角色模板；入库由版本号迁移 20261209.001 幂等完成，名称 / 描述须与迁移保持一致。
                new(Permissions.PosMessages.View, "查看收银屏消息", "POS 管理", "员工 App「收银屏消息」- 查看发给门店收银设备的消息和每台设备的回执"),
                new(Permissions.PosMessages.Send, "发送收银屏消息", "POS 管理", "员工 App「收银屏消息」- 给门店收银设备发送、撤回消息"),
                // 群聊五个码仅注册，不写入角色模板；入库由版本号迁移 20261214.001 幂等完成，名称 / 描述须与迁移保持一致。
                new(Permissions.Chat.Use, "使用群聊", "群聊", "员工 App「群聊」- 查看自己所在的群，收发消息"),
                new(Permissions.Chat.ManageMembers, "管理群聊成员", "群聊", "员工 App「群聊」- 在自己所在的群里拉人、移人；店长只能拉自己管理的分店的人"),
                new(Permissions.Chat.ManageStoreGroup, "管理本店门店群", "群聊", "员工 App「群聊」- 管理本店的门店群：发群公告、设置全员禁言、撤回别人的消息"),
                new(Permissions.Chat.Admin, "管理全部群聊", "群聊", "员工 App「群聊」- 建群、解散群，在公告群发言，查看和管理所有群；不能远程听门店对讲"),
                new(Permissions.Chat.Intercom, "使用门店对讲", "群聊", "员工 App「群聊」- 打卡上班后在本店门店群里使用对讲，需同时拥有「使用群聊」"),
                // 通话的码由版本号迁移 20261216.001 入库。
                new(Permissions.Chat.Call, "视频和语音通话", "群聊", "员工 App「群聊」- 和同一个群里的人打视频、语音电话，也能接到别人打来的；双方都要有，需同时拥有「使用群聊」"),
                // 邮件三个码仅注册，不写入角色模板；入库由版本号迁移 20261216.002 幂等完成，名称 / 描述须与迁移保持一致。
                new(Permissions.Mail.StoreUse, "使用分店邮箱", "邮件", "员工 App「邮件」- 查看、回复、发送自己所管分店的分店邮箱；店长只限主分店"),
                new(Permissions.Mail.PersonalUse, "使用个人工作邮箱", "邮件", "员工 App「邮件」- 接入并使用自己的公司工作邮箱，只有本人看得到"),
                new(Permissions.Mail.Manage, "管理分店邮箱", "邮件", "网页后台「分店邮箱」- 接入、停用分店邮箱，查看发信记录；看不到邮件正文和个人邮箱"),
                new(Permissions.Cash.OverviewView, "查看现金管理", "分店财务", "移动端「现金」- 查看分店现金池余额、按日明细、存款与现金支出记录；店长只限自己关联的分店"),
                new(Permissions.Cash.DepositCreate, "登记存银行", "分店财务", "移动端「现金」- 登记现金存银行并上传存单、选择纳入现金池的日结、录入期初现金与盘点"),
                new(Permissions.Cash.ExpenseCreate, "录入现金支出", "分店财务", "移动端「现金」- 录入现金工资、现金购物、T2 与其他现金支出，录入即生效"),
                new(Permissions.Cash.Void, "作废现金记录", "分店财务", "现金管理 - 作废范围内任何存款、现金支出与期初盘点记录；没有该权限的店长只能在 24 小时内作废自己录入的记录"),
                new(Permissions.Cash.AllStoresView, "查看全部分店现金与 T2", "分店财务", "现金管理 - 查看全部分店的现金数据与全部历史 T2，补录不受回溯天数限制；没有该权限的店长只能看自己关联分店最近 14 天的 T2"),
                new(Permissions.Container.View, "查看货柜", "货柜管理", "Web 页面 /warehouse/containers 与移动端「仓库」- 查看货柜列表与明细"),
                new(Permissions.Container.Create, "创建货柜", "货柜管理", "Web 页面 /warehouse/containers - 创建货柜"),
                new(Permissions.Container.Edit, "编辑货柜", "货柜管理", "Web 页面 /warehouse/containers - 编辑货柜"),
                new(Permissions.Container.Delete, "删除货柜", "货柜管理", "Web 页面 /warehouse/containers - 删除货柜"),
                new(Permissions.Container.MobileNewProductsView, "移动端查看新品到店", "货柜管理", "移动端「新品到店」- 查看预计过去 1 周至未来 2 周到店的货柜新品"),
                new(Permissions.Container.ViewFullNumber, "查看完整货柜编号", "货柜管理", "Web 与移动端所有显示货柜编号的页面及导出文件 - 默认只显示后 4 位，有此权限可点按钮查看完整货柜编号"),
                // Warehouse.Manage 是历史总权限：前端把它当作四项仓库管理权限的并集，后端预订/零售价变更/商品记录接口也直接放行。
                new(Permissions.Warehouse.Manage, "管理仓库", "仓库管理", "仓库兼容总权限 - 等价于同时拥有仓库商品、订货、分类、标签四项管理权限，并放行预订、零售价变更、商品记录接口"),
                new(Permissions.Warehouse.ManageProducts, "管理仓库商品", "仓库管理", "Web 页面 /warehouse/products、/warehouse/products/retail-price-changes、/warehouse/products/price-update-tasks、/warehouse/product-grade-management 与移动端「仓库」- 管理仓库商品、零售价变更、建议折扣、分店价格变更任务执行情况和等级"),
                new(Permissions.Warehouse.CancelPriceUpdateTasks, "撤销价格变更任务", "仓库管理", "Web 页面 /warehouse/products/price-update-tasks 与移动端「价格和标签」- 撤销未完成的分店价格变更任务（按商品覆盖所有分店；只取消提醒，不修改任何价格，不可恢复）。持有「管理仓库商品」的账号自动具备"),
                new(Permissions.Warehouse.ManageCategories, "管理仓库分类", "仓库管理", "Web 页面 /warehouse/categories - 管理仓库分类"),
                new(Permissions.Warehouse.ManageLocations, "管理仓库标签", "仓库管理", "Web 页面 /warehouse/locations - 管理仓库标签"),
                new(Permissions.Warehouse.ManageOrders, "管理仓库订货", "仓库管理", "Web 页面 /warehouse/store-orders、/warehouse/preorders、/warehouse/store-order-import-price-variance 与移动端「订货单」- 管理分店订货、预订、配货单和发票"),
                new(Permissions.Warehouse.Picking, "仓库订单拣货", "仓库管理", "移动端「订单拣货」- 扫码拣货、补录缺失的中包数并提交配货数；持有管理仓库或管理仓库订货权限时自动具备"),
                new(Permissions.Warehouse.Packing, "仓库扫码打包", "仓库管理", "移动端与 Web「扫码打包」- 总仓扫码装箱、封箱打印箱标签、组托盘、发往分店并查询商品位置；持有管理仓库或管理仓库订货权限时自动具备"),
                new(Permissions.StorePacking.Use, "分店扫码打包", "分店管理", "移动端与 Web「扫码打包」- 分店扫码装箱、封箱打印箱标签、组托盘、本店存放、店间调货发出与扫码签收、查询商品位置；只能操作自己所属的分店"),
                new(Permissions.StorePacking.Reopen, "分店重新开箱", "分店管理", "移动端与 Web「分店打包」- 把已封箱的箱重新打开增减商品，把已封托的托盘重新打开；箱号、托盘号不变，记下操作人和时间。只能操作自己所属的分店，需同时拥有「分店扫码打包」；店长和管理员自动具备"),
                // 名称 / 描述须与迁移 20270101.002-store-inventory 保持一致。
                new(Permissions.Inventory.View, "查看分店库存", "分店管理", "移动端「库存管理」与 Web「分店库存」- 查看每个商品的当前库存、来源和库存流水；只能看自己所属的分店，不显示进货价和金额"),
                new(Permissions.Inventory.Receive, "分店入库与撤销入库", "分店管理", "移动端「库存管理」与 Web「分店库存」- 供应商进货单和仓库订单入库、逐行改实收、撤销入库；只能操作自己所属的分店，需同时拥有「查看分店库存」"),
                new(Permissions.Inventory.Manage, "管理分店库存", "分店管理", "移动端「库存管理」与 Web「分店库存」- 查看全部分店的库存；在 Web 上按分店启用或关闭库存，设置启用日、新店模式和自动入库规则"),
                // 名称 / 描述须与迁移 20270102.001-store-stocktake 保持一致。
                new(Permissions.Inventory.Count, "分店盘点", "分店管理", "移动端「库存管理」与 Web「分店库存」- 建盘点区域、扫码盘点、提交和作废盘点单；只能操作自己所属的分店，需同时拥有「查看分店库存」"),
                new(Permissions.Inventory.Adjust, "分店自用损耗与其它出入库", "分店管理", "移动端「库存管理」与 Web「分店库存」- 登记和撤销自用、损耗、其它入库和其它出库；只能操作自己所属的分店，需同时拥有「查看分店库存」"),
                // 名称 / 描述须与迁移 20270102.002-store-reorder 保持一致。
                new(Permissions.Inventory.Reorder, "分店订货推荐", "分店管理", "移动端「订货推荐」与 Web「供应商订货推荐」- 查看本店各供应商的订货推荐（含进货价和订货金额）、标记已下单；把别店好卖的商品加入订货或点「不要」；只能操作自己所属的分店。店员打卡上班后自动可用，那时不显示进货价和金额"),
                // 名称 / 描述须与迁移 20270102.003-store-allocation 保持一致。
                new(Permissions.Warehouse.StoreAllocation, "仓库配货", "仓库管理", "Web「仓库配货」- 查看仓库商品在各分店的库存、来源和可卖天数，填配货数量后给每家分店生成一张已提交的仓库订单（来源标「总部配货」）"),
                new(Permissions.Warehouse.StartPicking, "打印配货单开始配货", "仓库管理", "Web 页面 /warehouse/store-order/picking/:id - 仓库员工打印或下载配货单时自动把订单从「已提交」推进到「配货中」；与订单编辑权限分开授权，不会随管理仓库权限自动具备"),
                new(Permissions.Warehouse.StoreOrderReturn, "分店订单退货", "仓库管理", "Web 页面 /warehouse/store-orders 订货单明细 - 用负数发货数量录入退货（退货冲减金额，订单净额为负时开退款单）；默认无人具备，管理员手动授权，不会随管理仓库权限自动具备"),
                new(Permissions.SupplierPreorder.Manage, "管理供应商节日预订单", "仓库管理", "Web 页面 /supplier-preorders 与 /supplier-preorders/orderers - 导入 KFC、Dats、Brazco 等节日订单表，开启参与分店，维护下单人员授权，截止锁定并导出汇总（截止后仍可修改）；默认无人具备，管理员手动授权"),
                new(Permissions.SupplierPreorder.Order, "供应商节日预订单下单", "仓库管理", "Web 页面 /supplier-preorder-ordering - 预订单下单入口；能替哪家店下单只认「下单人员授权」页，不看可管理分店或店长身份；默认无人具备，管理员手动授权"),
                new(Permissions.DomesticPurchase.ManageSuppliers, "管理国内供应商", "国内采购", "Web 页面 /domestic-purchase/china-suppliers - 管理国内供应商"),
                new(Permissions.DomesticPurchase.ManageProducts, "管理国内商品", "国内采购", "Web 页面 /domestic-purchase/product-creation 与 /product-import - 创建和导入商品"),
                new(Permissions.DomesticPurchase.ManagePrefixCodes, "管理前缀码", "国内采购", "Web 页面 /domestic-purchase/prefix-code-management - 管理商品前缀码"),
                // 名称 / 描述须与入库脚本 Data/Migrations/20261105_AddDomesticSupplierNamePermission.sql 保持一致；只写入 WarehouseManager 模板。
                new(Permissions.DomesticPurchase.ViewSupplierName, "查看国内供应商名称", "国内采购", "Web 与移动端所有显示国内供应商的页面及导出文件 - 默认只显示供应商代码（如 HB196），有此权限才显示供应商名称、店铺号、联系人与联系方式"),
                // 销售看板各页已改由 SalesDashboard.* 逐页授权，Reports.View 只剩高管看板的三个聚合接口。
                new(Permissions.Reports.View, "查看报表", "报表", "高管看板接口 - 时段客流、分店日绩效与周绩效层级接口；同时视为 Reports.ProductMovement.View 的别名"),
                // 显示名与 SalesDashboard.ProductMovement.View 区分开，避免角色配置页出现两个同名权限。
                new(Permissions.Reports.ProductMovementView, "查看供应商与分店销售明细", "报表", "Web 页面 /warehouse/products/:code/records 销售分析、移动端「报表」与销售看板供应商/分店销售明细接口 - 查看跨分店供应商与商品销售明细"),
                new(Permissions.StoreProducts.View, "查看分店商品", "分店商品管理", "Web 页面 /pos-admin/store-product-price 与移动端「商品查询」「商品洞察」- 查看分店商品价格"),
                new(Permissions.SeasonalProductInsights.View, "查看季节商品查询", "分店商品管理", "移动端「季节商品查询」- 按货号/条码查看本店与其他分店的累计进货、累计销量和理论存货"),
                new(Permissions.StoreProducts.Create, "创建分店商品", "分店商品管理", "Web 页面 /pos-admin/store-product-price - 创建分店商品价格"),
                new(Permissions.StoreProducts.Edit, "编辑分店商品", "分店商品管理", "Web 页面 /pos-admin/store-product-price - 编辑分店商品价格"),
                new(Permissions.StoreProducts.PriceUpdates, "处理价格更新通知", "分店商品管理", "移动端「价格更新」- 查看本店价格更新与换标签通知，按仓库价更新本店零售价/折扣，打印或标记标签"),
                new(Permissions.StoreProducts.SyncToOtherStores, "同步价格到其它分店", "分店商品管理", "移动端「商品维护」- 把本店零售价/折扣同步到其它可管理分店，被同步分店会收到「待换标签」通知"),
                new(Permissions.StoreProducts.EditName, "修改商品名称", "分店商品管理", "移动端「商品查询」- 修改商品主档的中文名称（全局生效，影响所有分店与 POS 小票/标签，并同步 HQ）；与编辑分店商品价格权限分开授予"),
                new(Permissions.PosProducts.View, "查看 POS 商品管理", "POS 管理", "Web 页面 /pos-admin/products - 查看 POS 商品、分类、套装码、同步和完整性检查入口"),
                new(Permissions.PosProducts.Manage, "管理 POS 商品", "POS 管理", "Web 页面 /pos-admin/products - 编辑 POS 商品、批量改价、同步总部/分店、维护分类/套装码、执行完整性修复"),
                new(Permissions.PosTerminal.Sales.View, "查看销售页", "POS 销售", "收银端销售页 - 进入销售页面"),
                new(Permissions.PosTerminal.Sales.AddItem, "添加扫码商品", "POS 销售", "收银端销售页 - 添加扫码商品按钮"),
                new(Permissions.PosTerminal.Sales.AddOpenItem, "添加开放商品", "POS 销售", "收银端销售页 - 添加开放商品按钮"),
                new(Permissions.PosTerminal.Sales.RemoveLine, "移除销售行", "POS 销售", "收银端销售页 - 移除购物车明细按钮"),
                new(Permissions.PosTerminal.Sales.ChangeQuantity, "修改销售数量", "POS 销售", "收银端销售页 - 修改商品数量按钮"),
                new(Permissions.PosTerminal.Sales.ChangePrice, "修改销售价格", "POS 销售", "收银端销售页 - 修改商品单价按钮"),
                new(Permissions.PosTerminal.Sales.LineManualDiscount, "单行手工折扣", "POS 销售", "收银端销售页 - 单行手工折扣"),
                new(Permissions.PosTerminal.Sales.LineQuickDiscount10Percent, "单行快捷九折", "POS 销售", "收银端销售页 - 单行快捷 10% 折扣"),
                new(Permissions.PosTerminal.Sales.LineQuickDiscount20Percent, "单行快捷八折", "POS 销售", "收银端销售页 - 单行快捷 20% 折扣"),
                new(Permissions.PosTerminal.Sales.LineQuickDiscount30Percent, "单行快捷七折", "POS 销售", "收银端销售页 - 单行快捷 30% 折扣"),
                new(Permissions.PosTerminal.Sales.LineQuickDiscount40Percent, "单行快捷六折", "POS 销售", "收银端销售页 - 单行快捷 40% 折扣"),
                new(Permissions.PosTerminal.Sales.LineQuickDiscount50Percent, "单行快捷五折", "POS 销售", "收银端销售页 - 单行快捷 50% 折扣"),
                new(Permissions.PosTerminal.Sales.OrderManualDiscount, "整单手工折扣", "POS 销售", "收银端销售页 - 整单手工折扣"),
                new(Permissions.PosTerminal.Sales.OrderQuickDiscount10Percent, "整单快捷九折", "POS 销售", "收银端销售页 - 整单快捷 10% 折扣"),
                new(Permissions.PosTerminal.Sales.OrderQuickDiscount20Percent, "整单快捷八折", "POS 销售", "收银端销售页 - 整单快捷 20% 折扣"),
                new(Permissions.PosTerminal.Sales.OrderQuickDiscount30Percent, "整单快捷七折", "POS 销售", "收银端销售页 - 整单快捷 30% 折扣"),
                new(Permissions.PosTerminal.Sales.OrderQuickDiscount40Percent, "整单快捷六折", "POS 销售", "收银端销售页 - 整单快捷 40% 折扣"),
                new(Permissions.PosTerminal.Sales.OrderQuickDiscount50Percent, "整单快捷五折", "POS 销售", "收银端销售页 - 整单快捷 50% 折扣"),
                new(Permissions.PosTerminal.Sales.ClearCart, "清空购物车", "POS 销售", "收银端销售页 - 清空购物车按钮"),
                new(Permissions.PosTerminal.Sales.HoldOrder, "挂起订单", "POS 销售", "收银端销售页 - 挂起订单按钮"),
                new(Permissions.PosTerminal.Sales.RecallOrder, "召回挂单", "POS 销售", "收银端销售页 - 召回挂单按钮"),
                new(Permissions.PosTerminal.Payment.View, "查看收款页", "POS 收款", "收银端收款页 - 进入收款页面"),
                new(Permissions.PosTerminal.Payment.TakeCash, "现金收款", "POS 收款", "收银端收款页 - 现金收款按钮"),
                new(Permissions.PosTerminal.Payment.TakeCard, "刷卡收款", "POS 收款", "收银端收款页 - 刷卡收款按钮"),
                new(Permissions.PosTerminal.Payment.TakeVoucher, "代金券收款", "POS 收款", "收银端收款页 - 代金券收款按钮"),
                new(Permissions.PosTerminal.Payment.RemoveTender, "移除收款", "POS 收款", "收银端收款页 - 移除已录入收款按钮"),
                new(Permissions.PosTerminal.Payment.Confirm, "确认收款", "POS 收款", "收银端收款页 - 确认完成收款按钮"),
                new(Permissions.PosTerminal.Returns.View, "查看退货页", "POS 退货", "收银端退货页 - 进入退货页面"),
                new(Permissions.PosTerminal.Returns.AddReceiptLine, "添加小票退货行", "POS 退货", "收银端退货页 - 添加原小票商品按钮"),
                new(Permissions.PosTerminal.Returns.AddNoReceiptItem, "添加无小票退货商品", "POS 退货", "收银端退货页 - 添加无小票商品按钮"),
                new(Permissions.PosTerminal.Returns.Confirm, "确认退货", "POS 退货", "收银端退货页 - 确认退货按钮"),
                new(Permissions.PosTerminal.SpecialProducts.View, "查看特价商品页", "POS 特价商品", "收银端特价商品页 - 进入特价商品页面"),
                new(Permissions.PosTerminal.SpecialProducts.AddToCart, "添加特价商品到购物车", "POS 特价商品", "收银端特价商品页 - 加入购物车按钮"),
                new(Permissions.PosTerminal.SpecialProducts.Manage, "管理特价商品", "POS 特价商品", "收银端特价商品页 - 管理特价商品按钮"),
                new(Permissions.PosTerminal.History.View, "查看历史订单页", "POS 历史订单", "收银端历史订单页 - 进入历史订单页面"),
                new(Permissions.PosTerminal.History.Recall, "召回历史订单", "POS 历史订单", "收银端历史订单页 - 召回订单按钮"),
                new(Permissions.PosTerminal.History.Reprint, "重打历史订单小票", "POS 历史订单", "收银端历史订单页 - 重打小票按钮"),
                new(Permissions.PosTerminal.DailyClose.View, "查看日结页", "POS 日结", "收银端日结页 - 进入日结页面"),
                new(Permissions.PosTerminal.DailyClose.Save, "保存日结", "POS 日结", "收银端日结页 - 保存日结按钮"),
                new(Permissions.PosTerminal.DailyClose.Reprint, "重打日结小票", "POS 日结", "收银端日结页 - 重打日结小票按钮"),
                new(Permissions.PosTerminal.Installments.View, "查看分期页", "POS 分期", "收银端分期页 - 进入分期页面"),
                new(Permissions.PosTerminal.Installments.Create, "创建分期", "POS 分期", "收银端分期页 - 创建分期按钮"),
                new(Permissions.PosTerminal.Installments.AddRepayment, "添加分期还款", "POS 分期", "收银端分期页 - 添加还款按钮"),
                new(Permissions.PosTerminal.Installments.Cancel, "取消分期", "POS 分期", "收银端分期页 - 取消分期按钮"),
                new(Permissions.PosTerminal.Installments.ConfirmPickup, "确认分期取货", "POS 分期", "收银端分期页 - 确认取货按钮"),
                new(Permissions.PosTerminal.Installments.AmendLines, "修改分期商品列表", "POS 分期", "收银端历史订单 - 分期订单明细修改商品列表按钮"),
                new(Permissions.PosTerminal.Settings.View, "查看设置页", "POS 设置", "收银端设置页 - 进入设置页面"),
                new(Permissions.PosTerminal.Settings.PaymentTerminal, "设置支付终端", "POS 设置", "收银端设置页 - 支付终端设置按钮"),
                new(Permissions.PosTerminal.Settings.ReceiptPrinter, "设置小票打印机", "POS 设置", "收银端设置页 - 小票打印机设置按钮"),
                new(Permissions.PosTerminal.Settings.CatalogDownload, "下载商品目录", "POS 设置", "收银端设置页 - 下载商品目录按钮"),
                new(Permissions.PosTerminal.Settings.CatalogReset, "重置商品目录", "POS 设置", "收银端设置页 - 重置商品目录按钮"),
                new(Permissions.PosTerminal.Settings.TestDataReset, "重置测试数据", "POS 设置", "收银端设置页 - 重置测试数据按钮"),
                new(Permissions.PosTerminal.Settings.DeviceRegistration, "设备注册设置", "POS 设置", "收银端设置页 - 设备注册按钮"),
                new(Permissions.PosTerminal.Settings.AppUpdate, "应用更新设置", "POS 设置", "收银端设置页 - 应用更新按钮"),
                new(Permissions.PosTerminal.CashDrawer.Open, "打开钱箱", "POS 钱箱", "收银端钱箱 - 打开钱箱按钮"),
                new(Permissions.PosTerminal.CashMovement.CashIn, "现金存入", "POS 钱箱", "收银端钱箱 - 现金存入（补零钱、其他存入）"),
                new(Permissions.PosTerminal.CashMovement.CashOut, "现金取出", "POS 钱箱", "收银端钱箱 - 现金取出（交店长 / 入保险柜、小额现金支出）"),
                new(Permissions.PosTerminal.CashMovement.Void, "冲正现金进出", "POS 钱箱", "收银端钱箱 - 冲正本期（未日结）的现金存入 / 取出记录"),
                new(Permissions.PosTerminal.Receipt.PrintLast, "打印上一张小票", "POS 小票", "收银端小票 - 打印上一张小票按钮"),
                new(Permissions.PosTerminal.CustomerDisplay.Manage, "管理客显", "POS 客显", "收银端客显 - 管理客显按钮"),
                new(Permissions.PosTerminal.System.Sync, "同步收银数据", "POS 同步", "收银端同步 - 手动同步按钮"),
                new(Permissions.PosTerminal.Audit.View, "查看员工操作日志", "POS 审计", "收银端操作审计 - Web 页面 /pos-admin/operation-logs 与移动端工作台「员工操作日志」查看管理分店的员工操作记录"),
                // 仅注册权限，不写入角色模板；由管理员显式授予，数据范围仍按当前账号可管理分店收口。
                new(Permissions.LegacyEmployeeLogs.View, "查看老系统操作日志", "POS 审计", "Web 页面 /pos-admin/legacy-employee-logs - 按分店查看旧版收银系统上传的员工操作记录"),
                new(Permissions.LegacyEmployeeLogs.Review, "核查员工操作日志异常", "POS 审计", "Web 页面 /pos-admin/operation-logs 与移动端「员工操作日志」- 对老收银、新收银命中异常规则的操作标记确认正常或需跟进，并可撤销"),
                // 日结记录只读查询；不能挂在 PosTerminal.* 下（会被当作收银机权限下发）。仅授予店长，管理员按需在角色管理里再授。
                new(Permissions.DailyCloseRecords.View, "查看日结记录", "POS 日结", "Web 页面 /pos-admin/daily-closes 与员工 App「日结记录」- 按管理的分店查看 WPF、手持、iPad 的日结记录与现金盘点明细"),
                // 人脸相关权限统一归「人脸比对」分类（2026-11-30 拆分，迁移 20261130_SplitFacePermissions.sql 同步分类、名称与说明）。
                // 都不挂任何角色模板（Admin 角色靠角色放行），由管理员按需授予；名称 / 描述须与迁移保持一致。
                // 人脸抓拍摄像机管理：入库靠 20261013_AddFaceCameraManagePermission.sql。
                new(Permissions.FaceCapture.Cameras.Manage, "管理人脸抓拍摄像机", "人脸比对", "Web 页面 /system/face-cameras - 新增、编辑、停用人脸抓拍摄像机，重新生成 token，查看最近抓拍记录（仅元数据，不含图片）"),
                // 查看人脸抓拍图片：敏感生物识别信息，与上面的管理权限分开授予；入库靠 20261013_AddFaceCaptureImagesViewPermission.sql。
                new(Permissions.FaceCapture.Images.View, "查看人脸抓拍图片", "人脸比对", "Web 页面 /system/face-cameras「最近抓拍」- 查看人脸抓拍的人脸图与背景图（敏感生物识别信息，每次查看都会记审计日志；需同时拥有管理人脸抓拍摄像机权限才能进入该页面）"),
                new(Permissions.FaceMatch.Manage, "管理员工人脸登记", "人脸比对", "Web 页面 /system/face-match - 记录员工同意、登记与撤回员工登记照、查看人脸比对审计（敏感生物识别信息）；门店档案改由「管理人脸比对设置」负责"),
                new(Permissions.FaceMatch.Settings.Manage, "管理人脸比对设置", "人脸比对", "Web 页面 /system/face-match「门店档案」与移动端「人脸比对 → 设置」- 维护门店运行模式、各项开关、命中自动确认阈值、允许拍摄对象、时区与合规记录，执行启用前置检查"),
                new(Permissions.FaceMatch.Unwelcome.Manage, "管理不受欢迎人员名单", "人脸比对", "Web 页面 /system/face-match「不受欢迎人员名单」- 提交、查看、撤回不受欢迎人员名单条目并上传参考照片（敏感生物识别信息）"),
                new(Permissions.FaceMatch.Unwelcome.Approve, "批准不受欢迎人员名单条目", "人脸比对", "Web 页面 /system/face-match「不受欢迎人员名单」- 批准条目入名单；批准人必须不同于提交人，「其他」类别需要两位不同的批准人"),
                new(Permissions.FaceMatch.Unwelcome.Hits.View, "查看不受欢迎命中", "人脸比对", "Web 页面 /system/face-match「命中」与移动端「人脸比对 → 命中」- 只读查看所属分店的命中列表与详情（现场抓拍 + 名单参考照片，不显示姓名与事件细节；敏感生物识别信息，每次看图都会记审计）"),
                new(Permissions.FaceMatch.Unwelcome.Notify, "接收不受欢迎命中通知", "人脸比对", "移动端推送与通知中心 - 所属分店出现疑似命中时接收提醒并显示红色数字；已包含查看不受欢迎命中"),
                new(Permissions.FaceMatch.Unwelcome.Review, "复核不受欢迎命中", "人脸比对", "Web 页面 /system/face-match「复核任务」与移动端命中详情 - 并排查看现场抓拍与参考照片，判断是否为同一个人（敏感生物识别信息，每次查看都会记审计）；已包含查看不受欢迎命中"),
                // 分店客流统计：只有计数，归「报表」；取代已下线的 FaceMatch.Traffic.View。
                new(Permissions.StoreTraffic.View, "查看分店客流统计", "报表", "Web 页面 /pos-admin/store-traffic 与移动端「分店客流」- 查看所属分店的进店人次、员工、估算访客等计数（只有计数，没有任何照片或生物信息）"),
                new(Permissions.Promotions.View, "查看促销", "促销管理", "Web 页面 /pos-admin/promotions 与移动端「促销」- 查看促销活动"),
                // 全局促销的写接口额外要求 Admin 角色，属有意设计；分店促销仅需本权限。
                new(Permissions.Promotions.Edit, "编辑促销", "促销管理", "Web 页面 /pos-admin/promotions - 编辑分店促销；全局促销的新增、修改、删除、启停另需管理员角色"),
                new(Permissions.Advertisements.View, "查看广告素材", "广告管理", "Web 页面 /pos-admin/advertisements 与移动端「广告」- 查看广告素材列表与详情"),
                new(Permissions.Advertisements.Edit, "编辑广告素材", "广告管理", "Web 页面 /pos-admin/advertisements - 新增、编辑、删除、启用与上传广告素材"),
                // 仅注册权限，不写入角色模板；定价策略直接影响分店售价，由管理员显式授予。
                new(Permissions.PricingStrategy.View, "查看定价策略", "定价策略", "Web 页面 /pos-admin/pricing-strategies - 查看与试算自动价格策略"),
                new(Permissions.PricingStrategy.Edit, "编辑定价策略", "定价策略", "Web 页面 /pos-admin/pricing-strategies - 新增、编辑、删除自动价格策略"),
                // 商品陈列图：默认不授予任何角色；入库由迁移 20261104.001-planogram 幂等完成。名称 / 描述须与迁移 ApplySql 保持一致。
                new(Permissions.Planogram.View, "查看商品陈列图", "商品陈列图", "Web 页面 /pos-admin/planograms - 查看陈列方案、商品陈列参数与货架 / 挂钩型号"),
                new(Permissions.Planogram.Edit, "编辑商品陈列图", "商品陈列图", "Web 页面 /pos-admin/planograms - 新建与编辑陈列方案、维护商品陈列参数（包装尺寸、吊孔偏移、每钩挂数）"),
                new(Permissions.Planogram.Manage, "管理商品陈列图", "商品陈列图", "Web 页面 /pos-admin/planograms - 维护货架与挂钩型号、清除商品陈列参数、发布与归档陈列方案"),
                new(Permissions.DeviceRegistration.View, "查看设备注册", "系统管理", "Web 页面 /system/device-registration 与移动端「设备管理」- 查看 POS 设备注册列表与状态"),
                new(Permissions.DeviceRegistration.Manage, "管理设备注册", "系统管理", "Web 页面 /system/device-registration - 审核、维护或管理设备注册"),
                // 仅注册权限，不写入 StoreManager/WarehouseManager 角色模板；手工委派仍受可管理分店范围约束。
                new(Permissions.DeviceRegistration.ActivationCodes.Manage, "管理设备开通码", "系统管理", "Web 页面 /system/device-registration - 为可管理分店创建和撤销一次性 POS 设备开通码"),
                // Mobile 设备绑定可直接继承目标账号权限，必须与 POS 开通码使用独立的高敏权限。
                new(Permissions.DeviceRegistration.MobileActivationCodes.Manage, "管理移动端设备开通码", "系统管理", "Web 页面 /system/device-registration - 为指定账号创建和撤销一次性 Mobile 设备开通码"),
                // 仅注册权限，不写入任何角色模板；入库由迁移 20261206.001-device-agent-command 幂等完成，名称 / 描述须与迁移 ApplySql 保持一致。
                new(Permissions.DeviceRegistration.DeviceAgent.ResetLockPassword, "重置受管平板锁屏密码", "系统管理", "Web 页面 /system/device-agent - 远程清空受管安卓平板的锁屏密码（店员忘记密码时使用）"),
                // 仅注册权限，不写入任何角色模板；入库由迁移 20261206.002-device-agent-location 幂等完成，名称 / 描述须与迁移 ApplySql 保持一致。
                new(Permissions.DeviceRegistration.DeviceAgent.ViewLocation, "查看受管平板位置", "系统管理", "Web 页面 /system/device-agent - 查看受管安卓平板上报的位置、所连 Wi-Fi 与公网 IP（查找设备）"),
                new(Permissions.DeviceRegistration.DeviceAgent.FindDevice, "查找受管平板", "系统管理", "Web 页面 /system/device-agent - 让受管安卓平板立即定位、远程响铃或停止响铃（查找设备）"),
                // 仅注册权限，不写入任何角色模板；入库由迁移 20261206.004-device-agent-photo 幂等完成，名称 / 描述须与迁移 ApplySql 保持一致。
                new(Permissions.DeviceRegistration.DeviceAgent.TakePhoto, "远程拍照（受管平板）", "系统管理", "Web 页面 /system/device-agent - 让受管安卓平板前后摄像头各拍一张照片（查找设备，须填理由，每台每 24 小时最多 3 次）"),
                new(Permissions.DeviceRegistration.DeviceAgent.ViewPhoto, "查看受管平板远程照片", "系统管理", "Web 页面 /system/device-agent - 查看、下载、保全或删除受管安卓平板的远程照片（查找设备）"),
                // 仅注册权限，不写入任何角色模板；入库由迁移 20261207.001-device-agent-lost-mode 幂等完成，名称 / 描述须与迁移 ApplySql 保持一致。
                new(Permissions.DeviceRegistration.DeviceAgent.LostMode, "丢失模式（受管平板）", "系统管理", "Web 页面 /system/device-agent - 把受管安卓平板标记为丢失（锁屏、留言、高频定位）、查看丢失案件、标记已找回"),
                new(Permissions.DeviceRegistration.DeviceAgent.ViewLostPin, "查看丢失平板解锁 PIN", "系统管理", "Web 页面 /system/device-agent - 查看丢失案件的平板解锁 PIN，每次查看都会记录"),
                // 仅注册权限，不写入任何角色模板；入库由迁移 20261206.005-device-agent-battery-alert 幂等完成，名称 / 描述须与迁移 ApplySql 保持一致。
                new(Permissions.DeviceRegistration.DeviceAgent.BatteryAlert, "接收受管平板电池提醒", "系统管理", "移动端推送与通知中心 - 接收受管安卓平板的电池异常每日汇总与告警推送（只发总部，默认不授给任何角色）"),
                new(Permissions.LocalPurchase.View, "查看本地进货", "本地进货管理", "Web 页面 /pos-admin/local-supplier-invoices 与移动端「进货单」- 查看分店进货单"),
                new(Permissions.LocalPurchase.MobileView, "移动端查看澳洲进货", "本地进货管理", "移动端「进货单」- 查看已授权分店的澳洲进货单列表与详情"),
                new(Permissions.LocalPurchase.Edit, "编辑本地进货", "本地进货管理", "Web 页面 /pos-admin/local-supplier-invoices - 新增、编辑、提交和维护分店进货单"),
                new(Permissions.LocalPurchase.PushToHq, "推送本地进货到 HQ", "本地进货管理", "Web 页面 /pos-admin/local-supplier-invoices - 推送本地进货单到 HQ"),
                new(Permissions.AustralianSuppliers.View, "查看澳洲供应商", "澳洲供应商", "Web 页面 /pos-admin/suppliers - 查看澳洲供应商分页列表"),
                new(Permissions.AustralianSuppliers.Edit, "编辑澳洲供应商", "澳洲供应商", "Web 页面 /pos-admin/suppliers - 新增、编辑、启停澳洲供应商并与 HQ 同步"),
                new(Permissions.Store.ManageOperations, "管理分店运营", "分店运营", "Web 页面 /pos-admin/cash-register-users - 管理收银用户条码"),
                new(Permissions.CashRegisterUsers.MobileManage, "移动端管理收银用户条码", "分店运营", "移动端「收银用户条码」- 查看、创建、更新和启停可管理分店的老收银系统员工条码"),
                new(Permissions.CashRegisterUsers.MobilePrint, "移动端打印收银用户条码", "分店运营", "移动端「收银用户条码」- 查看可管理分店的老收银系统员工条码，用蓝牙标签机打印并累计打印次数"),
                new(Permissions.System.ViewLogs, "查看日志", "系统管理", "Web 页面 /system/center-logs - 查看系统中心日志"),
                new(Permissions.System.ManageScheduledTasks, "管理定时任务", "系统管理", "Web 页面 /system/scheduled-statistics - 切换定时任务调度实例和运行开关"),
                new(Permissions.System.ManageSettings, "管理设置", "系统管理", "Web 页面 /system/invoice-email-settings、/system/payment-terminal-settings、/system/emergency-login-keys - 管理发票邮箱、支付终端与紧急登录密钥"),
                // 仅注册权限，不写入角色模板，避免默认扩大 App 下载入口访问面。
                new(Permissions.System.ViewAppDownloads, "查看 App 下载", "系统管理", "Web 页面 /system/app-downloads、/system/wpf-versions（移动端同名入口另需管理员）- 查看 App 下载与 WPF 版本"),
                // MYOB 对接：默认不授予任何角色；入库由版本号迁移 20261027.002 幂等完成。
                new(Permissions.Myob.Connection.Manage, "管理 MYOB 连接", "系统管理", "Web 页面 /pos-admin/myob - 连接 / 断开 MYOB 公司文件、维护分店与公司文件的映射"),
                new(Permissions.Myob.Employee.Bind, "绑定 MYOB 员工", "系统管理", "Web 页面 /pos-admin/myob「员工绑定」页签 - 把我方员工与 MYOB 员工卡配对、解除绑定"),
                // 历史工资单：默认不授予任何角色；入库由迁移 20261029.003-myob-payslip 幂等完成。
                new(Permissions.Myob.Payslip.ViewManagedStore, "查看管辖分店员工工资单", "系统管理", "Web 页面 /pos-admin/myob「工资单」页签 - 查看管辖分店员工在 MYOB 里的历史工资单（只读）"),
                new(Permissions.Myob.Payslip.ViewAllStores, "查看全部分店员工工资单", "系统管理", "Web 页面 /pos-admin/myob「工资单」页签 - 查看全部分店与公司文件的历史工资单，含未绑定员工（只读）"),
                // 工资单导出：默认不授予任何角色；入库由迁移 20261029.005-myob-payslip-export 幂等完成。
                new(Permissions.Myob.Payslip.Download, "下载工资单 PDF", "系统管理", "在 Web「工资单」明细与手机端工资单页下载 MYOB 默认样式的 PDF"),
                new(Permissions.Myob.Payslip.Email, "邮件发送工资单 PDF", "系统管理", "把 MYOB 默认样式工资单 PDF 以邮件发给员工"),
                // Timesheet 推送：默认不授予任何角色；入库由迁移 20261030.001-myob-timesheet-push 幂等完成。
                new(Permissions.Myob.Timesheet.Push, "推送工时到 MYOB", "系统管理", "Web 页面 /pos-admin/myob「推送与对账」页签 - 把工资周期的转账工时推送到 MYOB Timesheet，并可按批次撤销（会写 MYOB 生产数据）"),
                new(Permissions.System.ManageAppDownloads, "管理 App 下载", "系统管理", "系统管理 - 登记 OTA 更新和生成回撤命令"),
                // 仅注册权限，不写入角色模板；由管理员按需授予，只读展示最新正式版安装链接。
                new(Permissions.System.ViewMobileAppInstallLinks, "移动端查看 App 安装二维码", "系统管理", "移动端「App 安装」- 查看 iOS 与 Android 最新正式版本及安装二维码"),
                // 仅注册权限，不写入角色模板；由管理员显式授予查看或冻结基线能力。
                new(Permissions.System.ViewPerformanceBaseline, "查看性能与质量基线", "系统管理", "Web 页面 /system/performance-baseline - 查看性能与质量指标"),
                new(Permissions.System.ManagePerformanceBaseline, "管理性能与质量基线", "系统管理", "Web 页面 /system/performance-baseline - 冻结已满足观察期和覆盖率的基线"),
                new(Permissions.Dashboard.View, "访问后台", "后台管理", "Web 页面 /dashboard - 访问后台工作台"),
                new(Permissions.OrderFront.View, "前台订货", "前台订货", "Web 订货前台与移动端「订货单」- 进入前台订货入口（Order / 订货员角色核心权限）"),
                // 仅注册权限，不写入订货员角色模板；由管理员显式授予后才能在前台查看全部分店销量。
                new(Permissions.OrderFront.BatchProductSalesView, "前台查看货号销量", "前台订货", "Web 订货前台页面 /shop/purchase-sales-analysis「粘贴数据查看」标签 - 按导入货号查看全部分店的销量、每日趋势及折扣成交情况"),
            };

        public static IReadOnlyList<RolePermissionTemplateDefinition> RolePermissionTemplates { get; } =
            new List<RolePermissionTemplateDefinition>
            {
                new("Admin", Array.Empty<string>()),
                new(
                    "WarehouseManager",
                    new[]
                    {
                        Permissions.Stores.View,
                        Permissions.Stores.Create,
                        Permissions.Stores.Edit,
                        Permissions.Stores.Delete,
                        Permissions.Stores.Sync,
                        Permissions.Products.View,
                        Permissions.Products.Create,
                        Permissions.Products.Edit,
                        Permissions.Products.Delete,
                        Permissions.Orders.View,
                        Permissions.Orders.Create,
                        Permissions.Orders.Edit,
                        Permissions.Orders.Delete,
                        Permissions.SalesOrders.View,
                        Permissions.InstallmentOrders.View,
                        Permissions.Container.View,
                        Permissions.Container.Create,
                        Permissions.Container.Edit,
                        Permissions.Container.Delete,
                        Permissions.Container.ViewFullNumber,
                        Permissions.Warehouse.Manage,
                        Permissions.Warehouse.ManageProducts,
                        Permissions.Warehouse.ManageCategories,
                        Permissions.Warehouse.ManageLocations,
                        Permissions.Warehouse.ManageOrders,
                        Permissions.DomesticPurchase.ManageSuppliers,
                        Permissions.DomesticPurchase.ManageProducts,
                        Permissions.DomesticPurchase.ManagePrefixCodes,
                        Permissions.DomesticPurchase.ViewSupplierName,
                        Permissions.Reports.View,
                        // 澳洲供应商接口原按 WarehouseManager 角色放行，改为权限策略后由模板保留原能力。
                        Permissions.AustralianSuppliers.View,
                        Permissions.AustralianSuppliers.Edit,
                        Permissions.Dashboard.View,
                        // 仓库管理可维护任意分店员工的 POS 业务权限；服务层仍限定员工目标和业务白名单。
                        Permissions.Users.ManagePosTerminalPermissions,
                        // 看全部分店库存、按分店启用和设置；与迁移 20270101.002 的授予范围一致。
                        Permissions.Inventory.Manage,
                        // 仓库配货；与迁移 20270102.003 的授予范围一致。
                        Permissions.Warehouse.StoreAllocation,
                    }
                ),
                new(
                    "WarehouseStaff",
                    new[]
                    {
                        Permissions.Warehouse.Manage,
                        Permissions.Warehouse.ManageProducts,
                        Permissions.Warehouse.ManageLocations,
                        // 仓库员工打印配货单时可自动开始配货；这是独立权限，不代表可以编辑订单。
                        Permissions.Warehouse.StartPicking,
                    }
                ),
                new("StoreManager", StoreManagerPermissionCodes),
                // 中文店长别名只补用户查看、POS 权限和本店店员管理，不扩大其他系统管理能力。
                new("店长", StoreManagerChineseAliasPermissionCodes),
                new("经理", StoreManagerAliasPermissionCodes),
                new("Manager", AttendanceSelfServicePermissionCodes),
                new("User", AttendanceSelfServicePermissionCodes),
                new("StoreStaff", AttendanceSelfServicePermissionCodes),
                new("Order", OrderRolePermissionCodes),
                new("订货员", OrderRolePermissionCodes),
            };

        public static IReadOnlyList<PermissionSeedDefinition> AllPermissions { get; } =
            SharedPermissionSeeds
            .Concat(AttendancePermissions)
            .Concat(SeasonalCardPermissions)
            .Concat(SalesDashboardPermissions)
            .GroupBy(seed => seed.Code, StringComparer.OrdinalIgnoreCase)
            .Select(group => group.Last())
            .ToList();
    }
}
