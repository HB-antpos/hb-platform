using System.Diagnostics;

namespace BlazorApp.Api.Data.SchemaMigrations;

internal sealed record SchemaMigrationStep(
    string MigrationId,
    Func<ISchemaMigrationRuntime, CancellationToken, Task> ApplyAsync
);

internal sealed class SchemaMigrationCoordinator
{
    internal const string MainMigrationId = "20260827.001-hbweb-baseline";
    internal const string BrowserExtensionSessionGrantMigrationId =
        "20260830.001-browser-extension-session-grant";
    internal const string ContainerDetailQueryIndexesMigrationId =
        "20260902.001-container-detail-query-indexes";
    internal const string ContainerDetailCollaborationMigrationId =
        "20260903.001-container-detail-collaboration";
    internal const string ProductHqSyncOutboxMigrationId =
        "20260903.001-product-hq-sync-outbox";
    internal const string PricingCurveMigrationId = "20260909.001-pricing-curve";
    internal const string SalesDetailQueryProjectionMigrationId =
        "20260909.002-sales-detail-query-projection";
    internal const string SalesDetailQueryMappingUseMigrationId =
        "20260909.003-sales-detail-query-mapping-use";
    internal const string MobileOtaRuntimeTargetsMigrationId =
        "20260921.001-mobile-ota-runtime-targets";
    internal const string SalesDetailQueryMonthlyMigrationId =
        "20260922.001-sales-detail-query-monthly";
    internal const string LocalSupplierCategoryMigrationId =
        "20260923.001-local-supplier-category";
    internal const string CompactBoardMonthlyMigrationId =
        "20260924.001-compact-board-monthly";
    internal const string WarehouseOrderPickingMigrationId =
        "20260929.001-warehouse-order-picking";
    internal const string WarehouseOrderPickStockoutMigrationId =
        "20260930.001-warehouse-order-pick-stockout";
    internal const string WarehouseOrderPickAssignmentMigrationId =
        "20260930.002-warehouse-order-pick-assignment";
    internal const string AttendanceScheduleMealBreakMigrationId =
        "20261002.002-attendance-schedule-meal-break-count";
    internal const string AttendanceAvailabilityUnavailableMigrationId =
        "20261003.001-attendance-availability-unavailable";
    internal const string EmployeeProfileSensitiveBirthdayMigrationId =
        "20261004.001-employee-profile-sensitive-birthday";
    internal const string UserPasswordChangeRequirementMigrationId =
        "20261004.002-user-password-change-requirement";
    internal const string EmployeeMinorComplianceMigrationId =
        "20261004.003-employee-minor-compliance";
    internal const string UserPasswordResetCodeMigrationId =
        "20261004.004-user-password-reset-code";
    internal const string UserPasswordResetCodeTargetEmailMigrationId =
        "20261005.001-user-password-reset-code-target-email";
    internal const string MobileAndroidNativeUpdatePolicyMigrationId =
        "20261005.002-mobile-android-native-update-policy";
    internal const string StoreReceiptProfileReleaseMigrationId =
        "20261007.001-store-receipt-profile-release";
    internal const string AttendanceMealBreakMigrationId =
        "20261007.002-attendance-meal-break";
    internal const string StoreCashManagementMigrationId =
        "20261008.001-store-cash-management";
    internal const string StoreReceiptTermsMigrationId =
        "20261008.002-store-receipt-terms";
    internal const string SeasonalCardSupplierBatchMigrationId =
        "20261009.001-seasonal-card-supplier-batch";
    internal const string AdvertisementOrientationMigrationId =
        "20261009.002-advertisement-orientation";
    internal const string AppNotificationMigrationId = "20261012.001-app-notification";
    internal const string FaceCaptureMigrationId = "20261013.001-face-capture";
    internal const string FaceMatchMigrationId = "20261014.001-face-match";
    internal const string StorePriceUpdateNoticeMigrationId = "20261015.001-store-price-notice";
    internal const string ContainerNewProductNoticeMigrationId =
        "20261015.002-container-new-product-notice";
    internal const string AttendanceLocationSampleBatchMigrationId =
        "20261015.003-attendance-location-sample-batch";
    internal const string FaceTrafficHourlyMigrationId = "20261016.001-face-traffic-hourly";
    internal const string FaceUnwelcomeAutoConfirmMigrationId =
        "20261016.002-face-unwelcome-auto-confirm";
    internal const string AppPushMigrationId = "20261017.001-app-push";
    internal const string UserLoginRestrictionMigrationId =
        "20261017.002-user-login-restriction";
    internal const string StorePriceUpdateSettingMigrationId =
        "20261017.003-store-price-update-setting";
    internal const string UserNamePartsMigrationId = "20261018.001-user-name-parts";
    internal const string WarehouseOrderReturnFieldsMigrationId =
        "20261021.001-warehouse-order-return-fields";
    internal const string SupplierPreorderMigrationId = "20261023.001-supplier-preorder";
    internal const string SupplierPreorderHistoryMigrationId = "20261023.002-supplier-preorder-history";
    internal const string SupplierPreorderItemImageMigrationId = "20261024.001-supplier-preorder-item-image";
    internal const string SupplierPreorderRevisionMigrationId = "20261024.002-supplier-preorder-revision";
    internal const string StorePosApiEntryMigrationId = "20261024.003-store-pos-api-entry";
    internal const string HelpFaqMigrationId = "20261025.001-help-faq";
    internal const string AttendanceReviewAutoClockOutMigrationId =
        "20261026.001-attendance-review-auto-clock-out";
    internal const string AttendancePayrollLeaveMigrationId =
        "20261026.002-attendance-payroll-leave";
    internal const string RoleLevelMigrationId = "20261026.003-role-level";
    internal const string PosApiEntryUsageMigrationId = "20261026.004-pos-api-entry-usage";
    internal const string MainApiEntryUsageMigrationId = "20261027.001-main-api-entry-usage";
    internal const string MyobConnectionMigrationId = "20261027.002-myob-connection";
    internal const string MyobEmployeeBindingMigrationId = "20261027.003-myob-employee-binding";
    internal const string MyobPayCategoryMigrationId = "20261027.004-myob-pay-category";
    internal const string MyobEmployeeSyncBatchMigrationId = "20261029.001-myob-employee-sync-batch";
    internal const string MyobPayCategoryCasualMigrationId = "20261029.002-myob-pay-category-casual";
    internal const string MyobPayslipMigrationId = "20261029.003-myob-payslip";
    internal const string UserPreferenceMigrationId = "20261029.004-user-preference";
    internal const string MyobPayslipExportMigrationId = "20261029.005-myob-payslip-export";
    internal const string MyobTimesheetPushMigrationId = "20261030.001-myob-timesheet-push";
    internal const string MyobPayCategoryPublicHolidayMigrationId = "20261030.002-myob-pay-category-public-holiday";
    internal const string SmsSendLogMigrationId = "20261030.003-sms-send-log";
    internal const string AttendanceSettingsSingleActiveMigrationId =
        "20261030.004-attendance-settings-single-active";
    internal const string PosReceiptShareLinkMigrationId = "20261030.005-pos-receipt-share-link";
    internal const string PlanogramMigrationId = "20261104.001-planogram";
    internal const string StaffNotificationMigrationId = "20261106.001-staff-notification";
    internal const string StaffNotificationSmsSenderMigrationId = "20261107.001-staff-notification-sms-sender";
    internal const string SupplierPreorderHqAdjustMigrationId = "20261111.001-supplier-preorder-hq-adjust";
    internal const string StoreSpecialProductCategoryMigrationId = "20261111.002-store-special-product-category";
    internal const string PosCashMovementPermissionMigrationId = "20261113.001-pos-cash-movement-permissions";
    internal const string ScanPackingMigrationId = "20261114.001-scan-packing";
    internal const string PickRecordCartonMigrationId = "20261114.002-pick-record-carton";
    internal const string PosSettingsMigrationId = "20261114.003-pos-settings";
    internal const string PackBlankCartonsMigrationId = "20261115.001-pack-blank-cartons";
    internal const string MyobPayslipSnapshotMigrationId = "20261117.001-myob-payslip-snapshot";
    internal const string EmployeeProfileHireDateMigrationId = "20261118.001-employee-profile-hire-date";
    internal const string PosIpadOtaAssignmentMigrationId = "20261119.001-pos-ipad-ota-assignment";
    internal const string AttendancePayCashOverrideMigrationId = "20261120.001-attendance-pay-cash-override";
    internal const string AttendanceOvertimeThresholdMigrationId = "20261120.002-attendance-overtime-threshold";
    internal const string AttendanceNoShowApprovalMigrationId = "20261125.001-attendance-no-show-approval";
    internal const string PosIpadOtaPlatformMigrationId = "20261130.001-pos-ipad-ota-platform";
    internal const string AndroidNativeUpdatePolicyScopeMigrationId =
        "20261202.001-android-native-update-policy-scope";
    internal const string FaceUnwelcomeRenewalMigrationId = "20261203.001-face-unwelcome-renewal";
    internal const string FaceStoreProfileEngineMigrationId = "20261204.001-face-store-profile-engine";
    internal const string DeviceAgentMigrationId = "20261205.001-device-agent";
    internal const string DeviceAgentCommandMigrationId = "20261206.001-device-agent-command";
    internal const string DeviceAgentLocationMigrationId = "20261206.002-device-agent-location";
    internal const string DeviceAgentBatteryMigrationId = "20261206.003-device-agent-battery";
    internal const string DeviceAgentPhotoMigrationId = "20261206.004-device-agent-photo";
    // .005 留给电池监控第 2 期（PR #1642）；本步骤用 .006，两者互不依赖。
    internal const string DeviceAgentKioskOverrideMigrationId = "20261206.006-device-agent-kiosk-override";
    // 电池提醒权限码：号段 .005 早于 .006 登记，但 PR 后合入，按约定追加在迁移链末尾（与 .006 互不依赖，先后都能跑）。
    internal const string DeviceAgentBatteryAlertMigrationId = "20261206.005-device-agent-battery-alert";
    // 依赖 20261206.002 建的位置表（给它加一列）。
    internal const string DeviceAgentLostModeMigrationId = "20261207.001-device-agent-lost-mode";
    internal const string AdvertisementDeviceTargetMigrationId = "20261207.002-advertisement-device-target";
    internal const string TemporaryAccessGrantMigrationId = "20261207.003-temporary-access-grant";
    // 收银屏消息：五张新表 + 两个权限码，要先于 POS API 与主 API 上线。
    internal const string PosScreenMessageMigrationId = "20261209.001-pos-screen-message";
    // 群聊与对讲：只有五个权限码，不建表，不授予任何角色。
    internal const string ChatPermissionMigrationId = "20261214.001-chat-permissions";
    // 扫码打包的箱 / 托盘各加「最新修改人」列，要先于主 API 上线。
    internal const string PackUpdatedByMigrationId = "20261215.001-pack-updated-by";
    // 考勤时间规则（分店覆盖 + 生效日）新表，要先于主 API 上线。
    internal const string AttendanceTimingRuleMigrationId = "20261215.002-attendance-timing-rules";
    // 考勤时间规则加「严重迟到」列，要先于主 API 上线。
    internal const string AttendanceSevereLateMigrationId = "20261215.003-attendance-severe-late";
    // 群聊里的视频和语音通话：只有一个权限码，不建表，不授予任何角色。
    internal const string ChatCallPermissionMigrationId = "20261216.001-chat-call-permission";
    // 员工 App 邮件：三张新表 + 三个权限码，要先于主 API 上线。
    internal const string MailAccountMigrationId = "20261216.002-mail-accounts";
    // 员工 App 邮件：一个人可以接入多个工作邮箱，只重建一个索引，要先于主 API 上线。
    internal const string MailMultiPersonalMigrationId = "20261217.001-mail-multi-personal";
    // 员工 App 邮件：几家分店可以共用一个邮箱地址，只重建一个索引，要先于主 API 上线。
    internal const string MailStoreSharedAddressMigrationId = "20261217.002-mail-store-shared-address";
    // 加班改为店长主动创建：AttendanceApproval 加一列「店长创建」标记，要先于主 API 上线。
    internal const string AttendanceManagerOvertimeMigrationId = "20261222.001-attendance-manager-overtime";
    internal const string StoreLocationMigrationId = "20261222.002-store-location";
    internal const string ProductCaseCodeMigrationId = "20261223.001-product-case-code";
    internal const string FaceHitPhotoAlertMigrationId = "20261224.001-face-hit-photo-alert";
    // 商品陈列图：陈列参数加陈列专用图、裁剪框、图片状态三列，要先于主 API 上线。
    internal const string PlanogramDisplayImageMigrationId = "20261225.001-planogram-display-image";
    // 漏打卡审核改版：补卡记录加五列、审核加三列、新建迟到早退记录表，要先于主 API 上线。
    internal const string AttendanceWorkTimeReviewMigrationId = "20261226.001-attendance-work-time-review";

    internal const string EmployeeAvatarSubmissionMigrationId = "20261227.001-employee-avatar-submission";
    // 商品陈列图：方案头加层板清单一列（DecksJson），要先于主 API 上线。
    internal const string PlanogramDecksMigrationId = "20261228.001-planogram-decks";
    // 分店考勤审核起算日：新建一张空表，要先于主 API 上线。
    internal const string AttendanceReviewStartMigrationId = "20261228.002-attendance-review-start";
    // 分店打包「重新开箱」单独授权：只有一个权限码，不建表，不授予任何角色。
    internal const string StorePackingReopenPermissionMigrationId = "20261230.001-store-packing-reopen-permission";
    // 节日贺卡估算成本价：新建一张表并预填 5 个进价，要先于主 API 上线。
    internal const string SeasonalCardCostPriceMigrationId = "20261231.001-seasonal-card-cost-price";
    // 贺卡填报任务：新建三张空表和一个权限码，要先于主 API 上线。
    internal const string SeasonalCardTaskMigrationId = "20261231.002-seasonal-card-task";
    // 贺卡填报任务的供应商可以只指定给部分分店：加一个可空列，不回填，要先于主 API 上线。
    internal const string SeasonalCardTaskSupplierStoreMigrationId = "20261231.003-seasonal-card-task-supplier-store";
    // 充气商品清单（收银端气球充气预定用）：新建一张空表，要先于主 API 上线。
    internal const string PosBalloonInflationItemMigrationId = "20261231.004-pos-balloon-inflation-item";
    // WPF 收银端推送的额外规则（指定分店 / 指定机器各走各的版本）：新建两张空表，要先于主 API 上线。
    internal const string WpfUpdateRuleMigrationId = "20270101.001-wpf-update-rule";
    // 分店库存第 1 批：新建四张空表和三个权限码，没有分店设置行就没有一家店启用，要先于主 API 上线。
    internal const string StoreInventoryMigrationId = "20270101.002-store-inventory";
    // 分店库存第 2 批（盘点、自用损耗、其它出入库）：新建五张空表、给库存设置表加两个可空列、两个权限码，要先于主 API 上线。
    internal const string StoreStocktakeMigrationId = "20270102.001-store-stocktake";
    // 分店库存第 3 批（供应商订货推荐）：新建八张空表和一个权限码，没有一家店启用库存时任务不跑、入口不出现，要先于主 API 上线。
    internal const string StoreReorderMigrationId = "20270102.002-store-reorder";
    // 分店库存第 4 批（仓库配货和调货）：仓库订单加来源列、打包明细加子项列（都可空、不回填），新建两张空表和一个权限码，要先于主 API 上线。
    internal const string StoreAllocationMigrationId = "20270102.003-store-allocation";
    internal const string PosmMigrationId = "20260827.001-hbweb-posm-baseline";
    internal const string MobileDeviceActivationMigrationId =
        "20260831.001-mobile-device-activation";
    internal const string LinklyMultiTerminalMigrationId =
        "20260903.001-linkly-multi-terminal";
    internal const string LegacyEmployeeLogRiskMigrationId =
        "20261001.001-legacy-employee-log-risk";
    internal const string PosOperationAuditRiskMigrationId =
        "20261002.001-pos-operation-audit-risk";
    internal const string PosDeviceApiEntryMigrationId = "20261024.004-pos-device-api-entry";

    internal static readonly IReadOnlyList<SchemaMigrationStep> MainMigrationSteps =
    [
        new(
            MainMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyMainBaselineAsync(cancellationToken)
        ),
        new(
            BrowserExtensionSessionGrantMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyBrowserExtensionSessionGrantAsync(cancellationToken)
        ),
        new(
            ContainerDetailQueryIndexesMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyContainerDetailQueryIndexesAsync(cancellationToken)
        ),
        new(
            ContainerDetailCollaborationMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyContainerDetailCollaborationAsync(cancellationToken)
        ),
        new(
            ProductHqSyncOutboxMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyProductHqSyncOutboxAsync(cancellationToken)
        ),
        new(
            PricingCurveMigrationId,
            static (runtime, cancellationToken) => runtime.ApplyPricingCurveAsync(cancellationToken)
        ),
        new(
            SalesDetailQueryProjectionMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplySalesDetailQueryProjectionAsync(cancellationToken)
        ),
        new(
            SalesDetailQueryMappingUseMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplySalesDetailQueryMappingUseAsync(cancellationToken)
        ),
        new(
            MobileOtaRuntimeTargetsMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyMobileOtaRuntimeTargetsAsync(cancellationToken)
        ),
        new(
            SalesDetailQueryMonthlyMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplySalesDetailQueryMonthlyAsync(cancellationToken)
        ),
        new(
            LocalSupplierCategoryMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyLocalSupplierCategoryAsync(cancellationToken)
        ),
        new(
            CompactBoardMonthlyMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyCompactBoardMonthlyAsync(cancellationToken)
        ),
        new(
            WarehouseOrderPickingMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyWarehouseOrderPickingAsync(cancellationToken)
        ),
        new(
            WarehouseOrderPickStockoutMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyWarehouseOrderPickStockoutAsync(cancellationToken)
        ),
        new(
            WarehouseOrderPickAssignmentMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyWarehouseOrderPickAssignmentAsync(cancellationToken)
        ),
        new(
            AttendanceScheduleMealBreakMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyAttendanceScheduleMealBreakAsync(cancellationToken)
        ),
        new(
            AttendanceAvailabilityUnavailableMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyAttendanceAvailabilityUnavailableAsync(cancellationToken)
        ),
        new(
            EmployeeProfileSensitiveBirthdayMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyEmployeeProfileSensitiveBirthdayAsync(cancellationToken)
        ),
        new(
            UserPasswordChangeRequirementMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyUserPasswordChangeRequirementAsync(cancellationToken)
        ),
        new(
            EmployeeMinorComplianceMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyEmployeeMinorComplianceAsync(cancellationToken)
        ),
        new(
            UserPasswordResetCodeMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyUserPasswordResetCodeAsync(cancellationToken)
        ),
        new(
            UserPasswordResetCodeTargetEmailMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyUserPasswordResetCodeTargetEmailAsync(cancellationToken)
        ),
        new(
            MobileAndroidNativeUpdatePolicyMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyMobileAndroidNativeUpdatePolicyAsync(cancellationToken)
        ),
        new(
            StoreReceiptProfileReleaseMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyStoreReceiptProfileReleaseAsync(cancellationToken)
        ),
        new(
            AttendanceMealBreakMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyAttendanceMealBreakAsync(cancellationToken)
        ),
        new(
            StoreCashManagementMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyStoreCashManagementAsync(cancellationToken)
        ),
        new(
            StoreReceiptTermsMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyStoreReceiptTermsAsync(cancellationToken)
        ),
        new(
            SeasonalCardSupplierBatchMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplySeasonalCardSupplierBatchAsync(cancellationToken)
        ),
        new(
            AdvertisementOrientationMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyAdvertisementOrientationAsync(cancellationToken)
        ),
        new(
            AppNotificationMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyAppNotificationAsync(cancellationToken)
        ),
        new(
            FaceCaptureMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyFaceCaptureAsync(cancellationToken)
        ),
        new(
            FaceMatchMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyFaceMatchAsync(cancellationToken)
        ),
        new(
            StorePriceUpdateNoticeMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyStorePriceUpdateNoticeAsync(cancellationToken)
        ),
        new(
            ContainerNewProductNoticeMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyContainerNewProductNoticeAsync(cancellationToken)
        ),
        new(
            AttendanceLocationSampleBatchMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyAttendanceLocationSampleBatchAsync(cancellationToken)
        ),
        new(
            FaceTrafficHourlyMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyFaceTrafficHourlyAsync(cancellationToken)
        ),
        new(
            FaceUnwelcomeAutoConfirmMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyFaceUnwelcomeAutoConfirmAsync(cancellationToken)
        ),
        new(
            AppPushMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyAppPushAsync(cancellationToken)
        ),
        new(
            UserLoginRestrictionMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyUserLoginRestrictionAsync(cancellationToken)
        ),
        new(
            StorePriceUpdateSettingMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyStorePriceUpdateSettingAsync(cancellationToken)
        ),
        new(
            UserNamePartsMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyUserNamePartsAsync(cancellationToken)
        ),
        new(
            WarehouseOrderReturnFieldsMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyWarehouseOrderReturnFieldsAsync(cancellationToken)
        ),
        new(
            SupplierPreorderMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplySupplierPreorderAsync(cancellationToken)
        ),
        new(
            SupplierPreorderHistoryMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplySupplierPreorderHistoryAsync(cancellationToken)
        ),
        new(
            SupplierPreorderItemImageMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplySupplierPreorderItemImageAsync(cancellationToken)
        ),
        new(
            SupplierPreorderRevisionMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplySupplierPreorderRevisionAsync(cancellationToken)
        ),
        new(
            StorePosApiEntryMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyStorePosApiEntryAsync(cancellationToken)
        ),
        new(
            HelpFaqMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyHelpFaqAsync(cancellationToken)
        ),
        new(
            AttendanceReviewAutoClockOutMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyAttendanceReviewAutoClockOutAsync(cancellationToken)
        ),
        new(
            AttendancePayrollLeaveMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyAttendancePayrollLeaveAsync(cancellationToken)
        ),
        new(
            RoleLevelMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyRoleLevelAsync(cancellationToken)
        ),
        new(
            PosApiEntryUsageMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyPosApiEntryUsageAsync(cancellationToken)
        ),
        new(
            MainApiEntryUsageMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyMainApiEntryUsageAsync(cancellationToken)
        ),
        new(
            MyobConnectionMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyMyobConnectionAsync(cancellationToken)
        ),
        new(
            MyobEmployeeBindingMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyMyobEmployeeBindingAsync(cancellationToken)
        ),
        new(
            MyobPayCategoryMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyMyobPayCategoryAsync(cancellationToken)
        ),
        new(
            MyobEmployeeSyncBatchMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyMyobEmployeeSyncBatchAsync(cancellationToken)
        ),
        new(
            MyobPayCategoryCasualMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyMyobPayCategoryCasualAsync(cancellationToken)
        ),
        new(
            MyobPayslipMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyMyobPayslipAsync(cancellationToken)
        ),
        new(
            UserPreferenceMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyUserPreferenceAsync(cancellationToken)
        ),
        new(
            MyobPayslipExportMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyMyobPayslipExportAsync(cancellationToken)
        ),
        new(
            MyobTimesheetPushMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyMyobTimesheetPushAsync(cancellationToken)
        ),
        new(
            MyobPayCategoryPublicHolidayMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyMyobPayCategoryPublicHolidayAsync(cancellationToken)
        ),
        new(
            SmsSendLogMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplySmsSendLogAsync(cancellationToken)
        ),
        new(
            AttendanceSettingsSingleActiveMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyAttendanceSettingsSingleActiveAsync(cancellationToken)
        ),
        new(
            PosReceiptShareLinkMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyPosReceiptShareLinkAsync(cancellationToken)
        ),
        new(
            PlanogramMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyPlanogramAsync(cancellationToken)
        ),
        new(
            StaffNotificationMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyStaffNotificationAsync(cancellationToken)
        ),
        new(
            StaffNotificationSmsSenderMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyStaffNotificationSmsSenderAsync(cancellationToken)
        ),
        new(
            SupplierPreorderHqAdjustMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplySupplierPreorderHqAdjustAsync(cancellationToken)
        ),
        new(
            StoreSpecialProductCategoryMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyStoreSpecialProductCategoryAsync(cancellationToken)
        ),
        new(
            PosCashMovementPermissionMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyPosCashMovementPermissionAsync(cancellationToken)
        ),
        new(
            ScanPackingMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyScanPackingAsync(cancellationToken)
        ),
        new(
            PickRecordCartonMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyPickRecordCartonAsync(cancellationToken)
        ),
        new(
            PosSettingsMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyPosSettingsAsync(cancellationToken)
        ),
        new(
            PackBlankCartonsMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyPackBlankCartonsAsync(cancellationToken)
        ),
        new(
            MyobPayslipSnapshotMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyMyobPayslipSnapshotAsync(cancellationToken)
        ),
        new(
            EmployeeProfileHireDateMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyEmployeeProfileHireDateAsync(cancellationToken)
        ),
        new(
            PosIpadOtaAssignmentMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyPosIpadOtaAssignmentAsync(cancellationToken)
        ),
        new(
            AttendancePayCashOverrideMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyAttendancePayCashOverrideAsync(cancellationToken)
        ),
        new(
            AttendanceOvertimeThresholdMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyAttendanceOvertimeThresholdAsync(cancellationToken)
        ),
        new(
            AttendanceNoShowApprovalMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyAttendanceNoShowApprovalAsync(cancellationToken)
        ),
        new(
            PosIpadOtaPlatformMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyPosIpadOtaPlatformAsync(cancellationToken)
        ),
        new(
            AndroidNativeUpdatePolicyScopeMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyAndroidNativeUpdatePolicyScopeAsync(cancellationToken)
        ),
        new(
            FaceUnwelcomeRenewalMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyFaceUnwelcomeRenewalAsync(cancellationToken)
        ),
        new(
            FaceStoreProfileEngineMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyFaceStoreProfileEngineAsync(cancellationToken)
        ),
        new(
            DeviceAgentMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyDeviceAgentAsync(cancellationToken)
        ),
        new(
            DeviceAgentCommandMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyDeviceAgentCommandAsync(cancellationToken)
        ),
        new(
            DeviceAgentLocationMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyDeviceAgentLocationAsync(cancellationToken)
        ),
        new(
            DeviceAgentBatteryMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyDeviceAgentBatteryAsync(cancellationToken)
        ),
        new(
            DeviceAgentPhotoMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyDeviceAgentPhotoAsync(cancellationToken)
        ),
        new(
            DeviceAgentKioskOverrideMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyDeviceAgentKioskOverrideAsync(cancellationToken)
        ),
        new(
            DeviceAgentBatteryAlertMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyDeviceAgentBatteryAlertAsync(cancellationToken)
        ),
        new(
            DeviceAgentLostModeMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyDeviceAgentLostModeAsync(cancellationToken)
        ),
        new(
            AdvertisementDeviceTargetMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyAdvertisementDeviceTargetAsync(cancellationToken)
        ),
        new(
            TemporaryAccessGrantMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyTemporaryAccessGrantAsync(cancellationToken)
        ),
        new(
            PosScreenMessageMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyPosScreenMessageAsync(cancellationToken)
        ),
        new(
            ChatPermissionMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyChatPermissionAsync(cancellationToken)
        ),
        new(
            PackUpdatedByMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyPackUpdatedByAsync(cancellationToken)
        ),
        new(
            AttendanceTimingRuleMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyAttendanceTimingRuleAsync(cancellationToken)
        ),
        new(
            AttendanceSevereLateMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyAttendanceSevereLateAsync(cancellationToken)
        ),
        new(
            ChatCallPermissionMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyChatCallPermissionAsync(cancellationToken)
        ),
        new(
            MailAccountMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyMailAccountAsync(cancellationToken)
        ),
        new(
            MailMultiPersonalMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyMailMultiPersonalAsync(cancellationToken)
        ),
        new(
            MailStoreSharedAddressMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyMailStoreSharedAddressAsync(cancellationToken)
        ),
        new(
            AttendanceManagerOvertimeMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyAttendanceManagerOvertimeAsync(cancellationToken)
        ),
        new(
            StoreLocationMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyStoreLocationAsync(cancellationToken)
        ),
        new(
            ProductCaseCodeMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyProductCaseCodeAsync(cancellationToken)
        ),
        new(
            FaceHitPhotoAlertMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyFaceHitPhotoAlertAsync(cancellationToken)
        ),
        new(
            PlanogramDisplayImageMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyPlanogramDisplayImageAsync(cancellationToken)
        ),
        new(
            AttendanceWorkTimeReviewMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyAttendanceWorkTimeReviewAsync(cancellationToken)
        ),
        new(
            EmployeeAvatarSubmissionMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyEmployeeAvatarSubmissionAsync(cancellationToken)
        ),
        new(
            PlanogramDecksMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyPlanogramDecksAsync(cancellationToken)
        ),
        new(
            AttendanceReviewStartMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyAttendanceReviewStartAsync(cancellationToken)
        ),
        new(
            StorePackingReopenPermissionMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyStorePackingReopenPermissionAsync(cancellationToken)
        ),
        new(
            SeasonalCardCostPriceMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplySeasonalCardCostPriceAsync(cancellationToken)
        ),
        new(
            SeasonalCardTaskMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplySeasonalCardTaskAsync(cancellationToken)
        ),
        new(
            SeasonalCardTaskSupplierStoreMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplySeasonalCardTaskSupplierStoreAsync(cancellationToken)
        ),
        new(
            PosBalloonInflationItemMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyPosBalloonInflationItemAsync(cancellationToken)
        ),
        new(
            WpfUpdateRuleMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyWpfUpdateRuleAsync(cancellationToken)
        ),
        new(
            StoreInventoryMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyStoreInventoryAsync(cancellationToken)
        ),
        new(
            StoreStocktakeMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyStoreStocktakeAsync(cancellationToken)
        ),
        new(
            StoreReorderMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyStoreReorderAsync(cancellationToken)
        ),
        new(
            StoreAllocationMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyStoreAllocationAsync(cancellationToken)
        ),
    ];

    internal static readonly IReadOnlyList<SchemaMigrationStep> PosmMigrationSteps =
    [
        new(
            PosmMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyPosmBaselineAsync(cancellationToken)
        ),
        new(
            MobileDeviceActivationMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyMobileDeviceActivationAsync(cancellationToken)
        ),
        new(
            LinklyMultiTerminalMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyLinklyMultiTerminalAsync(cancellationToken)
        ),
        new(
            LegacyEmployeeLogRiskMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyLegacyEmployeeLogRiskAsync(cancellationToken)
        ),
        new(
            PosOperationAuditRiskMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyPosOperationAuditRiskAsync(cancellationToken)
        ),
        new(
            PosDeviceApiEntryMigrationId,
            static (runtime, cancellationToken) =>
                runtime.ApplyPosDeviceApiEntryAsync(cancellationToken)
        ),
    ];

    private const string MainScope = "Main";
    private const string PosmScope = "POSM";
    private const string DeviceActivationSignatureId = "device-activation-schema-signature";
    private const string MobileDeviceActivationSignatureId =
        "mobile-device-activation-schema-signature";
    private const string ContainerDetailQueryIndexesSignatureId =
        "container-detail-query-indexes-schema-signature";
    private const string ContainerDetailCollaborationSignatureId =
        "container-detail-collaboration-schema-signature";
    private const string ProductHqSyncOutboxSignatureId =
        "product-hq-sync-outbox-schema-signature";
    private const string LinklyMultiTerminalSignatureId =
        "linkly-multi-terminal-schema-signature";
    private const string MobileOtaRuntimeTargetsSignatureId =
        "mobile-ota-runtime-targets-schema-signature";
    private const string LocalSupplierCategorySignatureId =
        "local-supplier-category-schema-signature";
    private const string HelpFaqSignatureId = "help-faq-schema-signature";
    private const string AttendanceLocationSampleBatchSignatureId =
        "attendance-location-sample-batch-schema-signature";
    private const string LegacyEmployeeLogRiskSignatureId =
        "legacy-employee-log-risk-schema-signature";
    private const string PosOperationAuditRiskSignatureId =
        "pos-operation-audit-risk-schema-signature";

    private readonly ISchemaMigrationRuntime _runtime;
    private readonly ILogger<SchemaMigrationCoordinator> _logger;
    private readonly IReadOnlyList<SchemaMigrationStep> _mainMigrations;
    private readonly IReadOnlyList<SchemaMigrationStep> _posmMigrations;

    public SchemaMigrationCoordinator(
        IConfiguration configuration,
        SqlSugarContext mainDbContext,
        POSMSqlSugarContext posmDbContext,
        ILogger<SchemaMigrationCoordinator> logger
    )
        : this(
            new SqlServerSchemaMigrationRuntime(
                configuration,
                mainDbContext,
                posmDbContext
            ),
            logger
        )
    { }

    internal SchemaMigrationCoordinator(
        ISchemaMigrationRuntime runtime,
        ILogger<SchemaMigrationCoordinator> logger
    )
        : this(runtime, logger, MainMigrationSteps, PosmMigrationSteps)
    { }

    internal SchemaMigrationCoordinator(
        ISchemaMigrationRuntime runtime,
        ILogger<SchemaMigrationCoordinator> logger,
        IReadOnlyList<SchemaMigrationStep> mainMigrations,
        IReadOnlyList<SchemaMigrationStep> posmMigrations
    )
    {
        _runtime = runtime;
        _logger = logger;
        _mainMigrations = ValidateMigrations(mainMigrations, MainScope);
        _posmMigrations = ValidateMigrations(posmMigrations, PosmScope);
    }

    public async Task<SchemaOperationResult> MigrateAsync(CancellationToken cancellationToken)
    {
        try
        {
            _runtime.EnsureSupportedProviders();
            // 数据库级先决条件必须在迁移锁、账本建表或业务 DDL 之前只读验证。
            await _runtime.ValidatePrerequisitesAsync(cancellationToken);
            await MigrateMainAsync(cancellationToken);
            await MigratePosmAsync(cancellationToken);

            var verification = await CheckCoreAsync(cancellationToken);
            return verification.Success
                ? SchemaOperationResult.MigrationSucceeded()
                : verification;
        }
        catch (OperationCanceledException)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.Cancelled,
                SchemaDiagnosticCodes.Cancelled
            );
        }
        catch (SchemaMigrationLockUnavailableException)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.MigrationLockUnavailable,
                SchemaDiagnosticCodes.MigrationLockUnavailable
            );
        }
        catch (DeviceActivationSchemaMismatchException)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.SchemaNotReady,
                SchemaDiagnosticCodes.DeviceActivationIncompatible
            );
        }
        catch (ContainerDetailQueryIndexSchemaMismatchException)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.SchemaNotReady,
                SchemaDiagnosticCodes.ContainerDetailQueryIndexesIncompatible
            );
        }
        catch (ContainerDetailCollaborationSchemaMismatchException)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.SchemaNotReady,
                SchemaDiagnosticCodes.ContainerDetailCollaborationIncompatible
            );
        }
        catch (PricingCurveSchemaMismatchException)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.SchemaNotReady,
                SchemaDiagnosticCodes.PricingCurveIncompatible
            );
        }
        catch (SalesDetailQueryProjectionSchemaMismatchException)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.SchemaNotReady,
                SchemaDiagnosticCodes.SalesDetailQueryProjectionIncompatible
            );
        }
        catch (ProductHqSyncOutboxSchemaMismatchException)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.SchemaNotReady,
                SchemaDiagnosticCodes.MainMigrationMissing
            );
        }
        catch (LinklyMultiTerminalSchemaMismatchException)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.SchemaNotReady,
                SchemaDiagnosticCodes.LinklyMultiTerminalIncompatible
            );
        }
        catch (MobileOtaRuntimeTargetsSchemaMismatchException)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.SchemaNotReady,
                SchemaDiagnosticCodes.MobileOtaRuntimeTargetsIncompatible
            );
        }
        catch (LocalSupplierCategorySchemaMismatchException)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.SchemaNotReady,
                SchemaDiagnosticCodes.LocalSupplierCategoryIncompatible
            );
        }
        catch (HelpFaqSchemaMismatchException)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.SchemaNotReady,
                SchemaDiagnosticCodes.HelpFaqIncompatible
            );
        }
        catch (AttendanceLocationSampleBatchSchemaMismatchException)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.SchemaNotReady,
                SchemaDiagnosticCodes.AttendanceLocationSampleBatchIncompatible
            );
        }
        catch (LegacyEmployeeLogRiskSchemaMismatchException)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.SchemaNotReady,
                SchemaDiagnosticCodes.LegacyEmployeeLogRiskIncompatible
            );
        }
        catch (PosOperationAuditRiskSchemaMismatchException)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.SchemaNotReady,
                SchemaDiagnosticCodes.PosOperationAuditRiskIncompatible
            );
        }
        catch (SchemaProviderNotSupportedException)
        {
            LogResult(
                "All",
                "schema-migrate",
                elapsedMilliseconds: 0,
                "Failed",
                SchemaDiagnosticCodes.ProviderUnsupported
            );
            return SchemaOperationResult.Failure(
                SchemaExitCodes.DatabaseFailure,
                SchemaDiagnosticCodes.ProviderUnsupported
            );
        }
        catch (Exception)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.DatabaseFailure,
                SchemaDiagnosticCodes.MigrationFailure
            );
        }
    }

    public async Task<SchemaOperationResult> CheckAsync(CancellationToken cancellationToken)
    {
        try
        {
            _runtime.EnsureSupportedProviders();
            await _runtime.ValidatePrerequisitesAsync(cancellationToken);
            return await CheckCoreAsync(cancellationToken);
        }
        catch (OperationCanceledException)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.Cancelled,
                SchemaDiagnosticCodes.Cancelled
            );
        }
        catch (DeviceActivationSchemaMismatchException)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.SchemaNotReady,
                SchemaDiagnosticCodes.DeviceActivationIncompatible
            );
        }
        catch (ContainerDetailQueryIndexSchemaMismatchException)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.SchemaNotReady,
                SchemaDiagnosticCodes.ContainerDetailQueryIndexesIncompatible
            );
        }
        catch (ContainerDetailCollaborationSchemaMismatchException)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.SchemaNotReady,
                SchemaDiagnosticCodes.ContainerDetailCollaborationIncompatible
            );
        }
        catch (PricingCurveSchemaMismatchException)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.SchemaNotReady,
                SchemaDiagnosticCodes.PricingCurveIncompatible
            );
        }
        catch (SalesDetailQueryProjectionSchemaMismatchException)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.SchemaNotReady,
                SchemaDiagnosticCodes.SalesDetailQueryProjectionIncompatible
            );
        }
        catch (ProductHqSyncOutboxSchemaMismatchException)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.SchemaNotReady,
                SchemaDiagnosticCodes.MainMigrationMissing
            );
        }
        catch (LinklyMultiTerminalSchemaMismatchException)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.SchemaNotReady,
                SchemaDiagnosticCodes.LinklyMultiTerminalIncompatible
            );
        }
        catch (MobileOtaRuntimeTargetsSchemaMismatchException)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.SchemaNotReady,
                SchemaDiagnosticCodes.MobileOtaRuntimeTargetsIncompatible
            );
        }
        catch (LocalSupplierCategorySchemaMismatchException)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.SchemaNotReady,
                SchemaDiagnosticCodes.LocalSupplierCategoryIncompatible
            );
        }
        catch (HelpFaqSchemaMismatchException)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.SchemaNotReady,
                SchemaDiagnosticCodes.HelpFaqIncompatible
            );
        }
        catch (AttendanceLocationSampleBatchSchemaMismatchException)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.SchemaNotReady,
                SchemaDiagnosticCodes.AttendanceLocationSampleBatchIncompatible
            );
        }
        catch (LegacyEmployeeLogRiskSchemaMismatchException)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.SchemaNotReady,
                SchemaDiagnosticCodes.LegacyEmployeeLogRiskIncompatible
            );
        }
        catch (PosOperationAuditRiskSchemaMismatchException)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.SchemaNotReady,
                SchemaDiagnosticCodes.PosOperationAuditRiskIncompatible
            );
        }
        catch (SchemaProviderNotSupportedException)
        {
            LogResult(
                "All",
                "schema-check",
                elapsedMilliseconds: 0,
                "Failed",
                SchemaDiagnosticCodes.ProviderUnsupported
            );
            return SchemaOperationResult.Failure(
                SchemaExitCodes.DatabaseFailure,
                SchemaDiagnosticCodes.ProviderUnsupported
            );
        }
        catch (Exception)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.DatabaseFailure,
                SchemaDiagnosticCodes.DatabaseFailure
            );
        }
    }

    private async Task MigrateMainAsync(CancellationToken cancellationToken)
    {
        await RunMigrationsAsync(
            SchemaDatabase.Main,
            MainScope,
            _mainMigrations,
            cancellationToken
        );
    }

    private async Task MigratePosmAsync(CancellationToken cancellationToken)
    {
        await RunMigrationsAsync(
            SchemaDatabase.Posm,
            PosmScope,
            _posmMigrations,
            cancellationToken
        );
    }

    private async Task RunMigrationsAsync(
        SchemaDatabase database,
        string databaseScope,
        IReadOnlyList<SchemaMigrationStep> migrations,
        CancellationToken cancellationToken
    )
    {
        await using var migrationSession = await _runtime.AcquireMigrationSessionAsync(
            database,
            cancellationToken
        );
        await migrationSession.EnsureHistoryTableAsync(cancellationToken);

        foreach (var migration in migrations)
        {
            await RunMigrationAsync(
                migrationSession,
                database,
                databaseScope,
                migration,
                cancellationToken
            );
        }
    }

    private async Task RunMigrationAsync(
        ISchemaMigrationSession migrationSession,
        SchemaDatabase database,
        string databaseScope,
        SchemaMigrationStep migration,
        CancellationToken cancellationToken
    )
    {
        var stopwatch = Stopwatch.StartNew();
        try
        {
            if (await migrationSession.IsAppliedAsync(migration.MigrationId, cancellationToken))
            {
                LogResult(
                    databaseScope,
                    migration.MigrationId,
                    stopwatch.ElapsedMilliseconds,
                    "Skipped",
                    "SCHEMA_MIGRATION_ALREADY_APPLIED"
                );
                return;
            }

            // 每个 versioned step 各自管理事务；这里只在该步骤完全成功后登记账本。
            await migration.ApplyAsync(_runtime, cancellationToken);
            cancellationToken.ThrowIfCancellationRequested();
            await migrationSession.RecordAppliedAsync(migration.MigrationId, cancellationToken);

            LogResult(
                databaseScope,
                migration.MigrationId,
                stopwatch.ElapsedMilliseconds,
                "Applied",
                "SCHEMA_MIGRATION_APPLIED"
            );
        }
        catch (Exception exception)
        {
            LogResult(
                databaseScope,
                migration.MigrationId,
                stopwatch.ElapsedMilliseconds,
                "Failed",
                exception switch
                {
                    OperationCanceledException => SchemaDiagnosticCodes.Cancelled,
                    SchemaMigrationLockUnavailableException =>
                        SchemaDiagnosticCodes.MigrationLockUnavailable,
                    _ => SchemaDiagnosticCodes.MigrationFailure,
                }
            );
            throw;
        }
    }

    private async Task<SchemaOperationResult> CheckCoreAsync(CancellationToken cancellationToken)
    {
        // 常规启动门禁只读检查账本，并仅对已登记的查询索引迁移核验精确签名。
        var mainApplied = await CheckLedgerAsync(
            SchemaDatabase.Main,
            MainScope,
            _mainMigrations,
            SchemaDiagnosticCodes.MainMigrationMissing,
            cancellationToken
        );
        var posmApplied = await CheckLedgerAsync(
            SchemaDatabase.Posm,
            PosmScope,
            _posmMigrations,
            SchemaDiagnosticCodes.PosmMigrationMissing,
            cancellationToken
        );
        if (mainApplied)
        {
            // 缺少迁移账本时保留 Missing 诊断；索引不存在并不等于已登记迁移发生签名漂移。
            await VerifyContainerDetailQueryIndexesAsync(cancellationToken);
            await VerifyContainerDetailCollaborationAsync(cancellationToken);
            await VerifyProductHqSyncOutboxAsync(cancellationToken);
            await _runtime.VerifyPricingCurveAsync(cancellationToken);
            await _runtime.VerifySalesDetailQueryProjectionAsync(cancellationToken);
            await VerifyMobileOtaRuntimeTargetsAsync(cancellationToken);
            await VerifyLocalSupplierCategoryAsync(cancellationToken);
            await VerifyHelpFaqAsync(cancellationToken);
            await VerifyAttendanceLocationSampleBatchAsync(cancellationToken);
        }
        if (posmApplied)
        {
            // 新 migration ID 尚未登记时优先返回 POSM Missing；仅在账本齐全后判断结构漂移。
            await VerifyLinklyMultiTerminalSchemaAsync(cancellationToken);
            await VerifyLegacyEmployeeLogRiskAsync(cancellationToken);
            await VerifyPosOperationAuditRiskAsync(cancellationToken);
        }
        await VerifyDeviceActivationSchemaAsync(cancellationToken);
        await VerifyMobileDeviceActivationSchemaAsync(cancellationToken);

        if (!mainApplied)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.SchemaNotReady,
                SchemaDiagnosticCodes.MainMigrationMissing
            );
        }

        if (!posmApplied)
        {
            return SchemaOperationResult.Failure(
                SchemaExitCodes.SchemaNotReady,
                SchemaDiagnosticCodes.PosmMigrationMissing
            );
        }

        return SchemaOperationResult.Ready();
    }

    private async Task VerifyMobileOtaRuntimeTargetsAsync(CancellationToken cancellationToken)
    {
        var stopwatch = Stopwatch.StartNew();
        try
        {
            await _runtime.VerifyMobileOtaRuntimeTargetsAsync(cancellationToken);
            LogResult(
                MainScope,
                MobileOtaRuntimeTargetsSignatureId,
                stopwatch.ElapsedMilliseconds,
                "Ready",
                SchemaDiagnosticCodes.Ready
            );
        }
        catch (Exception exception)
        {
            LogResult(
                MainScope,
                MobileOtaRuntimeTargetsSignatureId,
                stopwatch.ElapsedMilliseconds,
                "Failed",
                exception is OperationCanceledException
                    ? SchemaDiagnosticCodes.Cancelled
                    : SchemaDiagnosticCodes.MobileOtaRuntimeTargetsIncompatible
            );
            throw;
        }
    }

    private async Task VerifyLocalSupplierCategoryAsync(CancellationToken cancellationToken)
    {
        var stopwatch = Stopwatch.StartNew();
        try
        {
            await _runtime.VerifyLocalSupplierCategoryAsync(cancellationToken);
            LogResult(
                MainScope,
                LocalSupplierCategorySignatureId,
                stopwatch.ElapsedMilliseconds,
                "Ready",
                SchemaDiagnosticCodes.Ready
            );
        }
        catch (Exception exception)
        {
            LogResult(
                MainScope,
                LocalSupplierCategorySignatureId,
                stopwatch.ElapsedMilliseconds,
                "Failed",
                exception switch
                {
                    OperationCanceledException => SchemaDiagnosticCodes.Cancelled,
                    LocalSupplierCategorySchemaMismatchException =>
                        SchemaDiagnosticCodes.LocalSupplierCategoryIncompatible,
                    _ => SchemaDiagnosticCodes.DatabaseFailure,
                }
            );
            throw;
        }
    }

    private async Task VerifyHelpFaqAsync(CancellationToken cancellationToken)
    {
        var stopwatch = Stopwatch.StartNew();
        try
        {
            await _runtime.VerifyHelpFaqAsync(cancellationToken);
            LogResult(
                MainScope,
                HelpFaqSignatureId,
                stopwatch.ElapsedMilliseconds,
                "Ready",
                SchemaDiagnosticCodes.Ready
            );
        }
        catch (Exception exception)
        {
            LogResult(
                MainScope,
                HelpFaqSignatureId,
                stopwatch.ElapsedMilliseconds,
                "Failed",
                exception switch
                {
                    OperationCanceledException => SchemaDiagnosticCodes.Cancelled,
                    HelpFaqSchemaMismatchException =>
                        SchemaDiagnosticCodes.HelpFaqIncompatible,
                    _ => SchemaDiagnosticCodes.DatabaseFailure,
                }
            );
            throw;
        }
    }

    private async Task VerifyAttendanceLocationSampleBatchAsync(CancellationToken cancellationToken)
    {
        var stopwatch = Stopwatch.StartNew();
        try
        {
            await _runtime.VerifyAttendanceLocationSampleBatchAsync(cancellationToken);
            LogResult(
                MainScope,
                AttendanceLocationSampleBatchSignatureId,
                stopwatch.ElapsedMilliseconds,
                "Ready",
                SchemaDiagnosticCodes.Ready
            );
        }
        catch (Exception exception)
        {
            LogResult(
                MainScope,
                AttendanceLocationSampleBatchSignatureId,
                stopwatch.ElapsedMilliseconds,
                "Failed",
                exception switch
                {
                    OperationCanceledException => SchemaDiagnosticCodes.Cancelled,
                    AttendanceLocationSampleBatchSchemaMismatchException =>
                        SchemaDiagnosticCodes.AttendanceLocationSampleBatchIncompatible,
                    _ => SchemaDiagnosticCodes.DatabaseFailure,
                }
            );
            throw;
        }
    }

    private async Task<bool> CheckLedgerAsync(
        SchemaDatabase database,
        string databaseScope,
        IReadOnlyList<SchemaMigrationStep> migrations,
        string missingDiagnosticCode,
        CancellationToken cancellationToken
    )
    {
        var allApplied = true;
        foreach (var migration in migrations)
        {
            var stopwatch = Stopwatch.StartNew();
            try
            {
                var applied = await _runtime.IsMigrationAppliedAsync(
                    database,
                    migration.MigrationId,
                    cancellationToken
                );
                LogResult(
                    databaseScope,
                    migration.MigrationId,
                    stopwatch.ElapsedMilliseconds,
                    applied ? "Ready" : "Missing",
                    applied ? SchemaDiagnosticCodes.Ready : missingDiagnosticCode
                );
                allApplied &= applied;
            }
            catch (Exception exception)
            {
                LogResult(
                    databaseScope,
                    migration.MigrationId,
                    stopwatch.ElapsedMilliseconds,
                    "Failed",
                    exception is OperationCanceledException
                        ? SchemaDiagnosticCodes.Cancelled
                        : SchemaDiagnosticCodes.DatabaseFailure
                );
                throw;
            }
        }

        return allApplied;
    }

    private async Task VerifyContainerDetailQueryIndexesAsync(
        CancellationToken cancellationToken
    )
    {
        var stopwatch = Stopwatch.StartNew();
        try
        {
            await _runtime.VerifyContainerDetailQueryIndexesAsync(cancellationToken);
            LogResult(
                MainScope,
                ContainerDetailQueryIndexesSignatureId,
                stopwatch.ElapsedMilliseconds,
                "Ready",
                SchemaDiagnosticCodes.Ready
            );
        }
        catch (Exception exception)
        {
            LogResult(
                MainScope,
                ContainerDetailQueryIndexesSignatureId,
                stopwatch.ElapsedMilliseconds,
                "Failed",
                exception switch
                {
                    OperationCanceledException => SchemaDiagnosticCodes.Cancelled,
                    ContainerDetailQueryIndexSchemaMismatchException =>
                        SchemaDiagnosticCodes.ContainerDetailQueryIndexesIncompatible,
                    _ => SchemaDiagnosticCodes.DatabaseFailure,
                }
            );
            throw;
        }
    }

    private async Task VerifyContainerDetailCollaborationAsync(
        CancellationToken cancellationToken
    )
    {
        var stopwatch = Stopwatch.StartNew();
        try
        {
            await _runtime.VerifyContainerDetailCollaborationAsync(cancellationToken);
            LogResult(
                MainScope,
                ContainerDetailCollaborationSignatureId,
                stopwatch.ElapsedMilliseconds,
                "Ready",
                SchemaDiagnosticCodes.Ready
            );
        }
        catch (Exception exception)
        {
            LogResult(
                MainScope,
                ContainerDetailCollaborationSignatureId,
                stopwatch.ElapsedMilliseconds,
                "Failed",
                exception switch
                {
                    OperationCanceledException => SchemaDiagnosticCodes.Cancelled,
                    ContainerDetailCollaborationSchemaMismatchException =>
                        SchemaDiagnosticCodes.ContainerDetailCollaborationIncompatible,
                    _ => SchemaDiagnosticCodes.DatabaseFailure,
                }
            );
            throw;
        }
    }

    private async Task VerifyProductHqSyncOutboxAsync(CancellationToken cancellationToken)
    {
        var stopwatch = Stopwatch.StartNew();
        try
        {
            await _runtime.VerifyProductHqSyncOutboxAsync(cancellationToken);
            LogResult(
                MainScope,
                ProductHqSyncOutboxSignatureId,
                stopwatch.ElapsedMilliseconds,
                "Ready",
                SchemaDiagnosticCodes.Ready
            );
        }
        catch (Exception exception)
        {
            LogResult(
                MainScope,
                ProductHqSyncOutboxSignatureId,
                stopwatch.ElapsedMilliseconds,
                "Failed",
                exception switch
                {
                    OperationCanceledException => SchemaDiagnosticCodes.Cancelled,
                    ProductHqSyncOutboxSchemaMismatchException =>
                        SchemaDiagnosticCodes.MainMigrationMissing,
                    _ => SchemaDiagnosticCodes.DatabaseFailure,
                }
            );
            throw;
        }
    }

    private async Task VerifyDeviceActivationSchemaAsync(CancellationToken cancellationToken)
    {
        var stopwatch = Stopwatch.StartNew();
        try
        {
            await _runtime.VerifyDeviceActivationSchemaAsync(cancellationToken);
            LogResult(
                PosmScope,
                DeviceActivationSignatureId,
                stopwatch.ElapsedMilliseconds,
                "Ready",
                SchemaDiagnosticCodes.Ready
            );
        }
        catch (Exception exception)
        {
            LogResult(
                PosmScope,
                DeviceActivationSignatureId,
                stopwatch.ElapsedMilliseconds,
                "Failed",
                exception switch
                {
                    OperationCanceledException => SchemaDiagnosticCodes.Cancelled,
                    DeviceActivationSchemaMismatchException =>
                        SchemaDiagnosticCodes.DeviceActivationIncompatible,
                    _ => SchemaDiagnosticCodes.DatabaseFailure,
                }
            );
            throw;
        }
    }

    private async Task VerifyMobileDeviceActivationSchemaAsync(
        CancellationToken cancellationToken)
    {
        var stopwatch = Stopwatch.StartNew();
        try
        {
            await _runtime.VerifyMobileDeviceActivationSchemaAsync(cancellationToken);
            LogResult(
                PosmScope,
                MobileDeviceActivationSignatureId,
                stopwatch.ElapsedMilliseconds,
                "Ready",
                SchemaDiagnosticCodes.Ready
            );
        }
        catch (Exception exception)
        {
            LogResult(
                PosmScope,
                MobileDeviceActivationSignatureId,
                stopwatch.ElapsedMilliseconds,
                "Failed",
                exception switch
                {
                    OperationCanceledException => SchemaDiagnosticCodes.Cancelled,
                    DeviceActivationSchemaMismatchException =>
                        SchemaDiagnosticCodes.DeviceActivationIncompatible,
                    _ => SchemaDiagnosticCodes.DatabaseFailure,
                }
            );
            throw;
        }
    }

    private async Task VerifyLinklyMultiTerminalSchemaAsync(
        CancellationToken cancellationToken
    )
    {
        var stopwatch = Stopwatch.StartNew();
        try
        {
            await _runtime.VerifyLinklyMultiTerminalSchemaAsync(cancellationToken);
            LogResult(
                PosmScope,
                LinklyMultiTerminalSignatureId,
                stopwatch.ElapsedMilliseconds,
                "Ready",
                SchemaDiagnosticCodes.Ready
            );
        }
        catch (Exception exception)
        {
            LogResult(
                PosmScope,
                LinklyMultiTerminalSignatureId,
                stopwatch.ElapsedMilliseconds,
                "Failed",
                exception switch
                {
                    OperationCanceledException => SchemaDiagnosticCodes.Cancelled,
                    LinklyMultiTerminalSchemaMismatchException =>
                        SchemaDiagnosticCodes.LinklyMultiTerminalIncompatible,
                    _ => SchemaDiagnosticCodes.DatabaseFailure,
                }
            );
            throw;
        }
    }

    private async Task VerifyLegacyEmployeeLogRiskAsync(CancellationToken cancellationToken)
    {
        var stopwatch = Stopwatch.StartNew();
        try
        {
            await _runtime.VerifyLegacyEmployeeLogRiskAsync(cancellationToken);
            LogResult(
                PosmScope,
                LegacyEmployeeLogRiskSignatureId,
                stopwatch.ElapsedMilliseconds,
                "Ready",
                SchemaDiagnosticCodes.Ready
            );
        }
        catch (Exception exception)
        {
            LogResult(
                PosmScope,
                LegacyEmployeeLogRiskSignatureId,
                stopwatch.ElapsedMilliseconds,
                "Failed",
                exception switch
                {
                    OperationCanceledException => SchemaDiagnosticCodes.Cancelled,
                    LegacyEmployeeLogRiskSchemaMismatchException =>
                        SchemaDiagnosticCodes.LegacyEmployeeLogRiskIncompatible,
                    _ => SchemaDiagnosticCodes.DatabaseFailure,
                }
            );
            throw;
        }
    }

    private async Task VerifyPosOperationAuditRiskAsync(CancellationToken cancellationToken)
    {
        var stopwatch = Stopwatch.StartNew();
        try
        {
            await _runtime.VerifyPosOperationAuditRiskAsync(cancellationToken);
            LogResult(
                PosmScope,
                PosOperationAuditRiskSignatureId,
                stopwatch.ElapsedMilliseconds,
                "Ready",
                SchemaDiagnosticCodes.Ready
            );
        }
        catch (Exception exception)
        {
            LogResult(
                PosmScope,
                PosOperationAuditRiskSignatureId,
                stopwatch.ElapsedMilliseconds,
                "Failed",
                exception switch
                {
                    OperationCanceledException => SchemaDiagnosticCodes.Cancelled,
                    PosOperationAuditRiskSchemaMismatchException =>
                        SchemaDiagnosticCodes.PosOperationAuditRiskIncompatible,
                    _ => SchemaDiagnosticCodes.DatabaseFailure,
                }
            );
            throw;
        }
    }

    private void LogResult(
        string databaseScope,
        string migrationId,
        long elapsedMilliseconds,
        string result,
        string diagnosticCode
    ) =>
        _logger.LogInformation(
            "Schema operation Scope={DatabaseScope} MigrationId={MigrationId} ElapsedMs={ElapsedMs} Result={Result} DiagnosticCode={DiagnosticCode}",
            databaseScope,
            migrationId,
            elapsedMilliseconds,
            result,
            diagnosticCode
        );

    private static IReadOnlyList<SchemaMigrationStep> ValidateMigrations(
        IReadOnlyList<SchemaMigrationStep> migrations,
        string databaseScope
    )
    {
        if (migrations.Count == 0)
        {
            throw new ArgumentException($"{databaseScope} 迁移步骤不得为空。", nameof(migrations));
        }

        if (
            migrations.Any(migration => string.IsNullOrWhiteSpace(migration.MigrationId))
            || migrations.Any(migration =>
                migration.MigrationId.Length
                    > SqlServerSchemaMigrationStore.MigrationIdMaxLength
            )
            || migrations.Select(migration => migration.MigrationId).Distinct(StringComparer.Ordinal).Count()
                != migrations.Count
        )
        {
            throw new ArgumentException(
                $"{databaseScope} 迁移 ID 必须非空、唯一且不超过 {SqlServerSchemaMigrationStore.MigrationIdMaxLength} 个字符。",
                nameof(migrations)
            );
        }

        return migrations.ToArray();
    }

}
