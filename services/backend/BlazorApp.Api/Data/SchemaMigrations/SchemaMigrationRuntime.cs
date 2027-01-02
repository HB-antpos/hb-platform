using BlazorApp.Api.Services.HelpFaq;
using BlazorApp.Api.Services.Logging;
using BlazorApp.Api.Services.Performance;
using BlazorApp.Api.Services.React;
using BlazorApp.Shared.Models.POSM;
using Microsoft.Data.SqlClient;
using Microsoft.Extensions.Logging.Abstractions;
using SqlSugar;

namespace BlazorApp.Api.Data.SchemaMigrations;

internal enum SchemaDatabase
{
    Main,
    Posm,
}

/// <summary>
/// 将数据库 I/O 与迁移步骤隔离，协调器测试可精确验证跨库恢复和账本写入时机。
/// </summary>
internal interface ISchemaMigrationRuntime
{
    void EnsureSupportedProviders();

    Task ValidatePrerequisitesAsync(CancellationToken cancellationToken);

    Task<ISchemaMigrationSession> AcquireMigrationSessionAsync(
        SchemaDatabase database,
        CancellationToken cancellationToken
    );

    Task<bool> IsMigrationAppliedAsync(
        SchemaDatabase database,
        string migrationId,
        CancellationToken cancellationToken
    );

    Task ApplyMainBaselineAsync(CancellationToken cancellationToken);

    Task ApplyBrowserExtensionSessionGrantAsync(CancellationToken cancellationToken);

    Task ApplyContainerDetailQueryIndexesAsync(CancellationToken cancellationToken);

    Task ApplyContainerDetailCollaborationAsync(CancellationToken cancellationToken);

    Task VerifyContainerDetailCollaborationAsync(CancellationToken cancellationToken);

    Task VerifyContainerDetailQueryIndexesAsync(CancellationToken cancellationToken);

    Task ApplyProductHqSyncOutboxAsync(CancellationToken cancellationToken);

    Task VerifyProductHqSyncOutboxAsync(CancellationToken cancellationToken);

    Task ApplyPricingCurveAsync(CancellationToken cancellationToken);

    Task VerifyPricingCurveAsync(CancellationToken cancellationToken);

    Task ApplySalesDetailQueryProjectionAsync(CancellationToken cancellationToken);

    Task ApplySalesDetailQueryMappingUseAsync(CancellationToken cancellationToken);

    Task VerifySalesDetailQueryProjectionAsync(CancellationToken cancellationToken);

    Task ApplyMobileOtaRuntimeTargetsAsync(CancellationToken cancellationToken);

    Task VerifyMobileOtaRuntimeTargetsAsync(CancellationToken cancellationToken);

    Task ApplySalesDetailQueryMonthlyAsync(CancellationToken cancellationToken);

    Task VerifySalesDetailQueryMonthlyAsync(CancellationToken cancellationToken);

    Task ApplyLocalSupplierCategoryAsync(CancellationToken cancellationToken);

    Task VerifyLocalSupplierCategoryAsync(CancellationToken cancellationToken);

    Task ApplyCompactBoardMonthlyAsync(CancellationToken cancellationToken);

    Task VerifyCompactBoardMonthlyAsync(CancellationToken cancellationToken);

    Task ApplyWarehouseOrderPickingAsync(CancellationToken cancellationToken);

    Task VerifyWarehouseOrderPickingAsync(CancellationToken cancellationToken);

    Task ApplyWarehouseOrderPickStockoutAsync(CancellationToken cancellationToken);

    Task VerifyWarehouseOrderPickStockoutAsync(CancellationToken cancellationToken);

    Task ApplyWarehouseOrderPickAssignmentAsync(CancellationToken cancellationToken);

    Task VerifyWarehouseOrderPickAssignmentAsync(CancellationToken cancellationToken);

    Task ApplyAttendanceScheduleMealBreakAsync(CancellationToken cancellationToken);

    Task VerifyAttendanceScheduleMealBreakAsync(CancellationToken cancellationToken);

    Task ApplyAttendanceAvailabilityUnavailableAsync(CancellationToken cancellationToken);

    Task VerifyAttendanceAvailabilityUnavailableAsync(CancellationToken cancellationToken);

    Task ApplyEmployeeProfileSensitiveBirthdayAsync(CancellationToken cancellationToken);

    Task VerifyEmployeeProfileSensitiveBirthdayAsync(CancellationToken cancellationToken);
    Task ApplyUserPasswordChangeRequirementAsync(CancellationToken cancellationToken);

    Task VerifyUserPasswordChangeRequirementAsync(CancellationToken cancellationToken);

    Task ApplyEmployeeMinorComplianceAsync(CancellationToken cancellationToken);

    Task VerifyEmployeeMinorComplianceAsync(CancellationToken cancellationToken);

    Task ApplyUserPasswordResetCodeAsync(CancellationToken cancellationToken);

    Task VerifyUserPasswordResetCodeAsync(CancellationToken cancellationToken);

    Task ApplyUserPasswordResetCodeTargetEmailAsync(CancellationToken cancellationToken);

    Task VerifyUserPasswordResetCodeTargetEmailAsync(CancellationToken cancellationToken);

    Task ApplyMobileAndroidNativeUpdatePolicyAsync(CancellationToken cancellationToken);

    Task VerifyMobileAndroidNativeUpdatePolicyAsync(CancellationToken cancellationToken);

    Task ApplyStoreReceiptProfileReleaseAsync(CancellationToken cancellationToken);

    Task VerifyStoreReceiptProfileReleaseAsync(CancellationToken cancellationToken);

    Task ApplyAttendanceMealBreakAsync(CancellationToken cancellationToken);

    Task VerifyAttendanceMealBreakAsync(CancellationToken cancellationToken);

    Task ApplyStoreCashManagementAsync(CancellationToken cancellationToken);

    Task VerifyStoreCashManagementAsync(CancellationToken cancellationToken);

    Task ApplyStoreReceiptTermsAsync(CancellationToken cancellationToken);

    Task VerifyStoreReceiptTermsAsync(CancellationToken cancellationToken);

    Task ApplySeasonalCardSupplierBatchAsync(CancellationToken cancellationToken);

    Task VerifySeasonalCardSupplierBatchAsync(CancellationToken cancellationToken);

    Task ApplyAdvertisementOrientationAsync(CancellationToken cancellationToken);

    Task VerifyAdvertisementOrientationAsync(CancellationToken cancellationToken);

    Task ApplyAppNotificationAsync(CancellationToken cancellationToken);

    Task VerifyAppNotificationAsync(CancellationToken cancellationToken);

    Task ApplyFaceCaptureAsync(CancellationToken cancellationToken);

    Task VerifyFaceCaptureAsync(CancellationToken cancellationToken);

    Task ApplyFaceMatchAsync(CancellationToken cancellationToken);

    Task VerifyFaceMatchAsync(CancellationToken cancellationToken);

    Task ApplyStorePriceUpdateNoticeAsync(CancellationToken cancellationToken);

    Task VerifyStorePriceUpdateNoticeAsync(CancellationToken cancellationToken);

    Task ApplyContainerNewProductNoticeAsync(CancellationToken cancellationToken);

    Task VerifyContainerNewProductNoticeAsync(CancellationToken cancellationToken);

    Task ApplyAttendanceLocationSampleBatchAsync(CancellationToken cancellationToken);

    Task VerifyAttendanceLocationSampleBatchAsync(CancellationToken cancellationToken);

    Task ApplyFaceTrafficHourlyAsync(CancellationToken cancellationToken);

    Task VerifyFaceTrafficHourlyAsync(CancellationToken cancellationToken);

    Task ApplyFaceUnwelcomeAutoConfirmAsync(CancellationToken cancellationToken);

    Task VerifyFaceUnwelcomeAutoConfirmAsync(CancellationToken cancellationToken);

    Task ApplyAppPushAsync(CancellationToken cancellationToken);

    Task VerifyAppPushAsync(CancellationToken cancellationToken);

    Task ApplyUserLoginRestrictionAsync(CancellationToken cancellationToken);

    Task VerifyUserLoginRestrictionAsync(CancellationToken cancellationToken);

    Task ApplyStorePriceUpdateSettingAsync(CancellationToken cancellationToken);

    Task VerifyStorePriceUpdateSettingAsync(CancellationToken cancellationToken);

    Task ApplyUserNamePartsAsync(CancellationToken cancellationToken);

    Task VerifyUserNamePartsAsync(CancellationToken cancellationToken);

    Task ApplyWarehouseOrderReturnFieldsAsync(CancellationToken cancellationToken);

    Task VerifyWarehouseOrderReturnFieldsAsync(CancellationToken cancellationToken);

    Task ApplySupplierPreorderAsync(CancellationToken cancellationToken);

    Task VerifySupplierPreorderAsync(CancellationToken cancellationToken);

    Task ApplySupplierPreorderHistoryAsync(CancellationToken cancellationToken);

    Task VerifySupplierPreorderHistoryAsync(CancellationToken cancellationToken);

    Task ApplySupplierPreorderItemImageAsync(CancellationToken cancellationToken);

    Task VerifySupplierPreorderItemImageAsync(CancellationToken cancellationToken);

    Task ApplySupplierPreorderRevisionAsync(CancellationToken cancellationToken);

    Task VerifySupplierPreorderRevisionAsync(CancellationToken cancellationToken);

    Task ApplyStorePosApiEntryAsync(CancellationToken cancellationToken);

    Task VerifyStorePosApiEntryAsync(CancellationToken cancellationToken);

    Task ApplyHelpFaqAsync(CancellationToken cancellationToken);

    Task VerifyHelpFaqAsync(CancellationToken cancellationToken);

    Task ApplyAttendanceReviewAutoClockOutAsync(CancellationToken cancellationToken);

    Task VerifyAttendanceReviewAutoClockOutAsync(CancellationToken cancellationToken);

    Task ApplyAttendancePayrollLeaveAsync(CancellationToken cancellationToken);

    Task VerifyAttendancePayrollLeaveAsync(CancellationToken cancellationToken);

    Task ApplyRoleLevelAsync(CancellationToken cancellationToken);

    Task VerifyRoleLevelAsync(CancellationToken cancellationToken);

    Task ApplyPosApiEntryUsageAsync(CancellationToken cancellationToken);

    Task VerifyPosApiEntryUsageAsync(CancellationToken cancellationToken);

    Task ApplyMainApiEntryUsageAsync(CancellationToken cancellationToken);

    Task VerifyMainApiEntryUsageAsync(CancellationToken cancellationToken);

    Task ApplyMyobConnectionAsync(CancellationToken cancellationToken);

    Task VerifyMyobConnectionAsync(CancellationToken cancellationToken);

    Task ApplyMyobEmployeeBindingAsync(CancellationToken cancellationToken);

    Task VerifyMyobEmployeeBindingAsync(CancellationToken cancellationToken);

    Task ApplyMyobPayCategoryAsync(CancellationToken cancellationToken);

    Task VerifyMyobPayCategoryAsync(CancellationToken cancellationToken);

    Task ApplyMyobEmployeeSyncBatchAsync(CancellationToken cancellationToken);

    Task VerifyMyobEmployeeSyncBatchAsync(CancellationToken cancellationToken);

    Task ApplyMyobPayCategoryCasualAsync(CancellationToken cancellationToken);

    Task VerifyMyobPayCategoryCasualAsync(CancellationToken cancellationToken);

    Task ApplyMyobPayCategoryPublicHolidayAsync(CancellationToken cancellationToken);

    Task VerifyMyobPayCategoryPublicHolidayAsync(CancellationToken cancellationToken);

    Task ApplySmsSendLogAsync(CancellationToken cancellationToken);

    Task VerifySmsSendLogAsync(CancellationToken cancellationToken);

    Task ApplyAttendanceSettingsSingleActiveAsync(CancellationToken cancellationToken);

    Task VerifyAttendanceSettingsSingleActiveAsync(CancellationToken cancellationToken);

    Task ApplyPosReceiptShareLinkAsync(CancellationToken cancellationToken);

    Task VerifyPosReceiptShareLinkAsync(CancellationToken cancellationToken);

    Task ApplyPlanogramAsync(CancellationToken cancellationToken);

    Task VerifyPlanogramAsync(CancellationToken cancellationToken);

    Task ApplyStaffNotificationAsync(CancellationToken cancellationToken);

    Task VerifyStaffNotificationAsync(CancellationToken cancellationToken);

    Task ApplyStaffNotificationSmsSenderAsync(CancellationToken cancellationToken);

    Task VerifyStaffNotificationSmsSenderAsync(CancellationToken cancellationToken);

    Task ApplySupplierPreorderHqAdjustAsync(CancellationToken cancellationToken);

    Task VerifySupplierPreorderHqAdjustAsync(CancellationToken cancellationToken);

    Task ApplyStoreSpecialProductCategoryAsync(CancellationToken cancellationToken);

    Task VerifyStoreSpecialProductCategoryAsync(CancellationToken cancellationToken);

    Task ApplyPosCashMovementPermissionAsync(CancellationToken cancellationToken);

    Task VerifyPosCashMovementPermissionAsync(CancellationToken cancellationToken);

    Task ApplyScanPackingAsync(CancellationToken cancellationToken);

    Task VerifyScanPackingAsync(CancellationToken cancellationToken);

    Task ApplyPickRecordCartonAsync(CancellationToken cancellationToken);

    Task VerifyPickRecordCartonAsync(CancellationToken cancellationToken);

    Task ApplyPosSettingsAsync(CancellationToken cancellationToken);

    Task VerifyPosSettingsAsync(CancellationToken cancellationToken);

    Task ApplyPackBlankCartonsAsync(CancellationToken cancellationToken);

    Task VerifyPackBlankCartonsAsync(CancellationToken cancellationToken);

    Task ApplyMyobPayslipSnapshotAsync(CancellationToken cancellationToken);

    Task VerifyMyobPayslipSnapshotAsync(CancellationToken cancellationToken);

    Task ApplyEmployeeProfileHireDateAsync(CancellationToken cancellationToken);

    Task VerifyEmployeeProfileHireDateAsync(CancellationToken cancellationToken);

    Task ApplyPosIpadOtaAssignmentAsync(CancellationToken cancellationToken);

    Task VerifyPosIpadOtaAssignmentAsync(CancellationToken cancellationToken);

    Task ApplyAttendancePayCashOverrideAsync(CancellationToken cancellationToken);

    Task VerifyAttendancePayCashOverrideAsync(CancellationToken cancellationToken);

    Task ApplyAttendanceOvertimeThresholdAsync(CancellationToken cancellationToken);

    Task VerifyAttendanceOvertimeThresholdAsync(CancellationToken cancellationToken);

    Task ApplyAttendanceNoShowApprovalAsync(CancellationToken cancellationToken);

    Task VerifyAttendanceNoShowApprovalAsync(CancellationToken cancellationToken);

    Task ApplyPosIpadOtaPlatformAsync(CancellationToken cancellationToken);

    Task VerifyPosIpadOtaPlatformAsync(CancellationToken cancellationToken);

    Task ApplyAndroidNativeUpdatePolicyScopeAsync(CancellationToken cancellationToken);

    Task VerifyAndroidNativeUpdatePolicyScopeAsync(CancellationToken cancellationToken);

    Task ApplyFaceUnwelcomeRenewalAsync(CancellationToken cancellationToken);

    Task VerifyFaceUnwelcomeRenewalAsync(CancellationToken cancellationToken);

    Task ApplyFaceStoreProfileEngineAsync(CancellationToken cancellationToken);

    Task VerifyFaceStoreProfileEngineAsync(CancellationToken cancellationToken);

    Task ApplyDeviceAgentAsync(CancellationToken cancellationToken);

    Task VerifyDeviceAgentAsync(CancellationToken cancellationToken);

    Task ApplyDeviceAgentCommandAsync(CancellationToken cancellationToken);

    Task VerifyDeviceAgentCommandAsync(CancellationToken cancellationToken);

    Task ApplyDeviceAgentLocationAsync(CancellationToken cancellationToken);

    Task VerifyDeviceAgentLocationAsync(CancellationToken cancellationToken);

    Task ApplyDeviceAgentBatteryAsync(CancellationToken cancellationToken);

    Task VerifyDeviceAgentBatteryAsync(CancellationToken cancellationToken);

    Task ApplyDeviceAgentPhotoAsync(CancellationToken cancellationToken);

    Task VerifyDeviceAgentPhotoAsync(CancellationToken cancellationToken);

    Task ApplyDeviceAgentBatteryAlertAsync(CancellationToken cancellationToken);

    Task VerifyDeviceAgentBatteryAlertAsync(CancellationToken cancellationToken);

    Task ApplyDeviceAgentKioskOverrideAsync(CancellationToken cancellationToken);

    Task VerifyDeviceAgentKioskOverrideAsync(CancellationToken cancellationToken);

    Task ApplyDeviceAgentLostModeAsync(CancellationToken cancellationToken);

    Task VerifyDeviceAgentLostModeAsync(CancellationToken cancellationToken);

    Task ApplyAdvertisementDeviceTargetAsync(CancellationToken cancellationToken);

    Task VerifyAdvertisementDeviceTargetAsync(CancellationToken cancellationToken);

    Task ApplyTemporaryAccessGrantAsync(CancellationToken cancellationToken);

    Task VerifyTemporaryAccessGrantAsync(CancellationToken cancellationToken);

    Task ApplyPosScreenMessageAsync(CancellationToken cancellationToken);

    Task VerifyPosScreenMessageAsync(CancellationToken cancellationToken);

    Task ApplyChatPermissionAsync(CancellationToken cancellationToken);

    Task VerifyChatPermissionAsync(CancellationToken cancellationToken);

    Task ApplyPackUpdatedByAsync(CancellationToken cancellationToken);

    Task VerifyPackUpdatedByAsync(CancellationToken cancellationToken);

    Task ApplyAttendanceTimingRuleAsync(CancellationToken cancellationToken);

    Task VerifyAttendanceTimingRuleAsync(CancellationToken cancellationToken);

    Task ApplyAttendanceSevereLateAsync(CancellationToken cancellationToken);

    Task VerifyAttendanceSevereLateAsync(CancellationToken cancellationToken);

    Task ApplyChatCallPermissionAsync(CancellationToken cancellationToken);

    Task VerifyChatCallPermissionAsync(CancellationToken cancellationToken);

    Task ApplyMailAccountAsync(CancellationToken cancellationToken);

    Task VerifyMailAccountAsync(CancellationToken cancellationToken);

    Task ApplyMailMultiPersonalAsync(CancellationToken cancellationToken);

    Task VerifyMailMultiPersonalAsync(CancellationToken cancellationToken);

    Task ApplyMailStoreSharedAddressAsync(CancellationToken cancellationToken);

    Task VerifyMailStoreSharedAddressAsync(CancellationToken cancellationToken);

    Task ApplyAttendanceManagerOvertimeAsync(CancellationToken cancellationToken);

    Task VerifyAttendanceManagerOvertimeAsync(CancellationToken cancellationToken);

    Task ApplyStoreLocationAsync(CancellationToken cancellationToken);

    Task VerifyStoreLocationAsync(CancellationToken cancellationToken);

    Task ApplyProductCaseCodeAsync(CancellationToken cancellationToken);

    Task VerifyProductCaseCodeAsync(CancellationToken cancellationToken);

    Task ApplyFaceHitPhotoAlertAsync(CancellationToken cancellationToken);

    Task VerifyFaceHitPhotoAlertAsync(CancellationToken cancellationToken);

    Task ApplyPlanogramDisplayImageAsync(CancellationToken cancellationToken);

    Task VerifyPlanogramDisplayImageAsync(CancellationToken cancellationToken);

    Task ApplyAttendanceWorkTimeReviewAsync(CancellationToken cancellationToken);

    Task VerifyAttendanceWorkTimeReviewAsync(CancellationToken cancellationToken);

    Task ApplyEmployeeAvatarSubmissionAsync(CancellationToken cancellationToken);

    Task VerifyEmployeeAvatarSubmissionAsync(CancellationToken cancellationToken);

    Task ApplyPlanogramDecksAsync(CancellationToken cancellationToken);

    Task VerifyPlanogramDecksAsync(CancellationToken cancellationToken);

    Task ApplyAttendanceReviewStartAsync(CancellationToken cancellationToken);

    Task VerifyAttendanceReviewStartAsync(CancellationToken cancellationToken);

    Task ApplyStorePackingReopenPermissionAsync(CancellationToken cancellationToken);

    Task VerifyStorePackingReopenPermissionAsync(CancellationToken cancellationToken);

    Task ApplySeasonalCardCostPriceAsync(CancellationToken cancellationToken);

    Task VerifySeasonalCardCostPriceAsync(CancellationToken cancellationToken);

    Task ApplySeasonalCardTaskAsync(CancellationToken cancellationToken);

    Task VerifySeasonalCardTaskAsync(CancellationToken cancellationToken);

    Task ApplySeasonalCardTaskSupplierStoreAsync(CancellationToken cancellationToken);

    Task VerifySeasonalCardTaskSupplierStoreAsync(CancellationToken cancellationToken);

    Task ApplyPosBalloonInflationItemAsync(CancellationToken cancellationToken);

    Task VerifyPosBalloonInflationItemAsync(CancellationToken cancellationToken);

    Task ApplyWpfUpdateRuleAsync(CancellationToken cancellationToken);

    Task VerifyWpfUpdateRuleAsync(CancellationToken cancellationToken);

    Task ApplyStoreInventoryAsync(CancellationToken cancellationToken);

    Task VerifyStoreInventoryAsync(CancellationToken cancellationToken);

    Task ApplyStoreStocktakeAsync(CancellationToken cancellationToken);

    Task VerifyStoreStocktakeAsync(CancellationToken cancellationToken);

    Task ApplyStoreReorderAsync(CancellationToken cancellationToken);

    Task VerifyStoreReorderAsync(CancellationToken cancellationToken);

    Task ApplyStoreAllocationAsync(CancellationToken cancellationToken);

    Task VerifyStoreAllocationAsync(CancellationToken cancellationToken);

    Task ApplyMyobPayslipAsync(CancellationToken cancellationToken);

    Task VerifyMyobPayslipAsync(CancellationToken cancellationToken);

    Task ApplyUserPreferenceAsync(CancellationToken cancellationToken);

    Task VerifyUserPreferenceAsync(CancellationToken cancellationToken);

    Task ApplyMyobPayslipExportAsync(CancellationToken cancellationToken);

    Task VerifyMyobPayslipExportAsync(CancellationToken cancellationToken);

    Task ApplyMyobTimesheetPushAsync(CancellationToken cancellationToken);

    Task VerifyMyobTimesheetPushAsync(CancellationToken cancellationToken);

    Task ApplyPosmBaselineAsync(CancellationToken cancellationToken);

    Task ApplyMobileDeviceActivationAsync(CancellationToken cancellationToken);

    Task ApplyLinklyMultiTerminalAsync(CancellationToken cancellationToken);

    Task VerifyDeviceActivationSchemaAsync(CancellationToken cancellationToken);

    Task VerifyMobileDeviceActivationSchemaAsync(CancellationToken cancellationToken);

    Task VerifyLinklyMultiTerminalSchemaAsync(CancellationToken cancellationToken);

    Task ApplyLegacyEmployeeLogRiskAsync(CancellationToken cancellationToken);

    Task VerifyLegacyEmployeeLogRiskAsync(CancellationToken cancellationToken);

    Task ApplyPosOperationAuditRiskAsync(CancellationToken cancellationToken);

    Task VerifyPosOperationAuditRiskAsync(CancellationToken cancellationToken);

    Task ApplyPosDeviceApiEntryAsync(CancellationToken cancellationToken);

    Task VerifyPosDeviceApiEntryAsync(CancellationToken cancellationToken);
}

internal interface ISchemaMigrationSession : IAsyncDisposable
{
    Task EnsureHistoryTableAsync(CancellationToken cancellationToken);

    Task<bool> IsAppliedAsync(string migrationId, CancellationToken cancellationToken);

    Task RecordAppliedAsync(string migrationId, CancellationToken cancellationToken);
}

internal sealed class SchemaProviderNotSupportedException : Exception;

internal sealed class DeviceActivationSchemaMismatchException : Exception;

internal sealed class ContainerDetailQueryIndexSchemaMismatchException : Exception;

internal sealed class ContainerDetailCollaborationSchemaMismatchException : Exception;

internal sealed class ProductHqSyncOutboxSchemaMismatchException : Exception;

internal sealed class PricingCurveSchemaMismatchException : Exception;

internal sealed class SalesDetailQueryProjectionSchemaMismatchException : Exception;

internal sealed class LinklyMultiTerminalSchemaMismatchException : Exception;

internal sealed class MobileOtaRuntimeTargetsSchemaMismatchException : Exception;

internal sealed class LocalSupplierCategorySchemaMismatchException : Exception;

internal sealed class HelpFaqSchemaMismatchException : Exception;

internal sealed class AttendanceLocationSampleBatchSchemaMismatchException : Exception;

internal sealed class LegacyEmployeeLogRiskSchemaMismatchException : Exception;

internal sealed class PosOperationAuditRiskSchemaMismatchException : Exception;

internal sealed class SchemaBaselineSqlFailureException(string stepId) : Exception
{
    public string StepId { get; } = stepId;
}

internal sealed class SqlServerSchemaMigrationRuntime : ISchemaMigrationRuntime
{
    private static readonly SemaphoreSlim SchemaConsoleRedirectLock = new(1, 1);

    internal const string MainHistoryTable = "HBWebSchemaMigrationHistory";
    internal const string PosmHistoryTable = "HBWebPosmSchemaMigrationHistory";

    private const string MainHistoryPrimaryKey = "PK_HBWebSchemaMigrationHistory";
    private const string PosmHistoryPrimaryKey = "PK_HBWebPosmSchemaMigrationHistory";
    private const string MainLockResource = "HBWeb:SchemaMigration:Main";
    private const string PosmLockResource = "HBWeb:SchemaMigration:POSM";

    private readonly SqlSugarContext _mainDbContext;
    private readonly POSMSqlSugarContext _posmDbContext;
    private readonly DatabaseDefinition _mainDatabase;
    private readonly DatabaseDefinition _posmDatabase;
    private readonly int _commandTimeoutSeconds;
    private readonly string _applicationVersion;

    public SqlServerSchemaMigrationRuntime(
        IConfiguration configuration,
        SqlSugarContext mainDbContext,
        POSMSqlSugarContext posmDbContext
    )
    {
        _mainDbContext = mainDbContext;
        _posmDbContext = posmDbContext;
        _mainDatabase = new DatabaseDefinition(
            configuration.GetConnectionString("DefaultConnection") ?? string.Empty,
            MainHistoryTable,
            MainHistoryPrimaryKey,
            MainLockResource
        );
        _posmDatabase = new DatabaseDefinition(
            configuration.GetConnectionString("HBPOSMConnection") ?? string.Empty,
            PosmHistoryTable,
            PosmHistoryPrimaryKey,
            PosmLockResource
        );
        _commandTimeoutSeconds = Math.Clamp(
            configuration.GetValue("Database:CommandTimeoutSeconds", 60),
            1,
            1800
        );
        _applicationVersion = GetApplicationVersion();
    }

    public void EnsureSupportedProviders()
    {
        if (
            string.IsNullOrWhiteSpace(_mainDatabase.ConnectionString)
            || string.IsNullOrWhiteSpace(_posmDatabase.ConnectionString)
            || _mainDbContext.Db.CurrentConnectionConfig.DbType != DbType.SqlServer
            || _posmDbContext.Db.CurrentConnectionConfig.DbType != DbType.SqlServer
        )
        {
            throw new SchemaProviderNotSupportedException();
        }
    }

    public Task ValidatePrerequisitesAsync(CancellationToken cancellationToken) =>
        SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            PerformanceBaselineSchemaMigrator.ValidateSqlServerSnapshotIsolationSql,
            _commandTimeoutSeconds,
            cancellationToken
        );

    public async Task<ISchemaMigrationSession> AcquireMigrationSessionAsync(
        SchemaDatabase database,
        CancellationToken cancellationToken
    )
    {
        var definition = GetDefinition(database);
        var migrationLock = await SqlServerSchemaMigrationLock.AcquireAsync(
            definition.ConnectionString,
            definition.LockResource,
            _commandTimeoutSeconds,
            cancellationToken
        );
        return new SqlServerSchemaMigrationSession(
            migrationLock,
            definition,
            _applicationVersion,
            _commandTimeoutSeconds
        );
    }

    public Task<bool> IsMigrationAppliedAsync(
        SchemaDatabase database,
        string migrationId,
        CancellationToken cancellationToken
    )
    {
        var definition = GetDefinition(database);
        return SqlServerSchemaMigrationStore.IsAppliedAsync(
            definition.ConnectionString,
            definition.HistoryTable,
            migrationId,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public Task ApplyMainBaselineAsync(CancellationToken cancellationToken) =>
        ApplyBaselineAsync(SchemaDatabase.Main, cancellationToken);

    public Task ApplyBrowserExtensionSessionGrantAsync(
        CancellationToken cancellationToken
    ) => RunStrictBaselineAsync(
        _mainDbContext.Db,
        () => BrowserExtensionSessionGrantSchemaMigrator.EnsureAsync(
            _mainDbContext.Db,
            NullLogger.Instance
        ),
        cancellationToken,
        "main-browser-extension-session-grant"
    );

    public async Task ApplyContainerDetailQueryIndexesAsync(
        CancellationToken cancellationToken
    )
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            ContainerDetailQueryIndexSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 精确签名在记录 migration ledger 前通过，同名错误索引不能被误标为已完成。
        await VerifyContainerDetailQueryIndexesAsync(cancellationToken);
    }

    public async Task ApplyContainerDetailCollaborationAsync(CancellationToken cancellationToken)
    {
        await RunStrictBaselineAsync(
            _mainDbContext.Db,
            () => ContainerDetailCollaborationSchemaMigrator.EnsureAsync(
                _mainDbContext.Db,
                NullLogger.Instance
            ),
            cancellationToken,
            "main-container-detail-collaboration"
        );
        // 成功建表后必须先验证精确签名，协调器才可写入 migration ledger。
        await VerifyContainerDetailCollaborationAsync(cancellationToken);
    }

    public async Task VerifyContainerDetailCollaborationAsync(CancellationToken cancellationToken)
    {
        try
        {
            await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
                _mainDatabase.ConnectionString,
                ContainerDetailCollaborationSchemaMigrator.VerifySql,
                _commandTimeoutSeconds,
                cancellationToken
            );
        }
        catch (SqlException exception) when (exception.Number is >= 51540 and <= 51553)
        {
            throw new ContainerDetailCollaborationSchemaMismatchException();
        }
    }

    public async Task VerifyContainerDetailQueryIndexesAsync(
        CancellationToken cancellationToken
    )
    {
        try
        {
            await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
                _mainDatabase.ConnectionString,
                ContainerDetailQueryIndexSchema.VerifySql,
                _commandTimeoutSeconds,
                cancellationToken
            );
        }
        catch (SqlException exception) when (exception.Number is >= 51530 and <= 51539)
        {
            throw new ContainerDetailQueryIndexSchemaMismatchException();
        }
    }

    public async Task ApplyPricingCurveAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString, PricingCurveSchema.ApplySql,
            _commandTimeoutSeconds, cancellationToken);
        // 签名通过后，协调器才登记迁移成功，防止已有同名错误列被跳过。
        await VerifyPricingCurveAsync(cancellationToken);
    }

    public async Task VerifyPricingCurveAsync(CancellationToken cancellationToken)
    {
        try
        {
            await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
                _mainDatabase.ConnectionString, PricingCurveSchema.VerifySql,
                _commandTimeoutSeconds, cancellationToken);
        }
        catch (SqlException exception) when (exception.Number is 51710 or 51711)
        {
            throw new PricingCurveSchemaMismatchException();
        }
    }

    public async Task ApplySalesDetailQueryProjectionAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString, SalesDetailQueryProjectionSchema.ApplySql,
            _commandTimeoutSeconds, cancellationToken);
        await VerifySalesDetailQueryProjectionAsync(cancellationToken);
    }

    public async Task ApplySalesDetailQueryMappingUseAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString, SalesDetailQueryProjectionSchema.ApplySql,
            _commandTimeoutSeconds, cancellationToken);
        await VerifySalesDetailQueryProjectionAsync(cancellationToken);
    }

    public async Task VerifySalesDetailQueryProjectionAsync(CancellationToken cancellationToken)
    {
        try
        {
            await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
                _mainDatabase.ConnectionString, SalesDetailQueryProjectionSchema.VerifySql,
                _commandTimeoutSeconds, cancellationToken);
        }
        catch (SqlException exception) when (exception.Number is >= 51800 and <= 51802)
        {
            throw new SalesDetailQueryProjectionSchemaMismatchException();
        }
    }

    public async Task ApplySalesDetailQueryMonthlyAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            SalesDetailQueryMonthlySchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        await VerifySalesDetailQueryMonthlyAsync(cancellationToken);
    }

    public async Task VerifySalesDetailQueryMonthlyAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            SalesDetailQueryMonthlySchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyCompactBoardMonthlyAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            CompactBoardMonthlySchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        await VerifyCompactBoardMonthlyAsync(cancellationToken);
    }

    public async Task VerifyCompactBoardMonthlyAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            CompactBoardMonthlySchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyWarehouseOrderPickingAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            WarehouseOrderPickingSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        await VerifyWarehouseOrderPickingAsync(cancellationToken);
    }

    public async Task VerifyWarehouseOrderPickingAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            WarehouseOrderPickingSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyWarehouseOrderPickStockoutAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            WarehouseOrderPickStockoutSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 精确签名通过后协调器才登记账本，已有同名但结构错误的表不会被误标为完成。
        await VerifyWarehouseOrderPickStockoutAsync(cancellationToken);
    }

    public async Task VerifyWarehouseOrderPickStockoutAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            WarehouseOrderPickStockoutSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyWarehouseOrderPickAssignmentAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            WarehouseOrderPickAssignmentSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 精确签名通过后协调器才登记账本，已有同名但结构错误的表不会被误标为完成。
        await VerifyWarehouseOrderPickAssignmentAsync(cancellationToken);
    }

    public async Task VerifyWarehouseOrderPickAssignmentAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            WarehouseOrderPickAssignmentSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyAttendanceScheduleMealBreakAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            AttendanceScheduleMealBreakSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 精确签名通过后协调器才登记账本，已有同名但结构错误的列不会被误标为完成。
        await VerifyAttendanceScheduleMealBreakAsync(cancellationToken);
    }

    public async Task VerifyAttendanceScheduleMealBreakAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            AttendanceScheduleMealBreakSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyAttendanceAvailabilityUnavailableAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            AttendanceAvailabilityUnavailableSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 精确签名通过后协调器才登记账本，已有同名但结构错误的列不会被误标为完成。
        await VerifyAttendanceAvailabilityUnavailableAsync(cancellationToken);
    }

    public async Task VerifyAttendanceAvailabilityUnavailableAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            AttendanceAvailabilityUnavailableSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyEmployeeProfileSensitiveBirthdayAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            EmployeeProfileSensitiveBirthdaySchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 精确签名通过后协调器才登记账本，已有同名但结构错误的列不会被误标为完成。
        await VerifyEmployeeProfileSensitiveBirthdayAsync(cancellationToken);
    }

    public async Task VerifyEmployeeProfileSensitiveBirthdayAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            EmployeeProfileSensitiveBirthdaySchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyUserPasswordChangeRequirementAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            UserPasswordChangeRequirementSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 精确签名通过后协调器才登记账本，已有同名但结构错误的表不会被误标为完成。
        await VerifyUserPasswordChangeRequirementAsync(cancellationToken);
    }

    public async Task VerifyUserPasswordChangeRequirementAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            UserPasswordChangeRequirementSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyEmployeeMinorComplianceAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            EmployeeMinorComplianceSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 六张表与关键列签名校验通过后协调器才登记账本，结构不兼容的同名表不会被误标为完成。
        await VerifyEmployeeMinorComplianceAsync(cancellationToken);
    }

    public async Task VerifyEmployeeMinorComplianceAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            EmployeeMinorComplianceSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyUserPasswordResetCodeAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            UserPasswordResetCodeSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 精确签名通过后协调器才登记账本，已有同名但结构错误的表不会被误标为完成。
        await VerifyUserPasswordResetCodeAsync(cancellationToken);
    }

    public async Task VerifyUserPasswordResetCodeAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            UserPasswordResetCodeSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyUserPasswordResetCodeTargetEmailAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            UserPasswordResetCodeTargetEmailSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 列签名通过后协调器才登记账本。
        await VerifyUserPasswordResetCodeTargetEmailAsync(cancellationToken);
    }

    public async Task VerifyUserPasswordResetCodeTargetEmailAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            UserPasswordResetCodeTargetEmailSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyMobileAndroidNativeUpdatePolicyAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            MobileAndroidNativeUpdatePolicySchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 精确签名通过后协调器才登记账本，已有同名但结构错误的表不会被误标为完成。
        await VerifyMobileAndroidNativeUpdatePolicyAsync(cancellationToken);
    }

    public async Task VerifyMobileAndroidNativeUpdatePolicyAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            MobileAndroidNativeUpdatePolicySchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyStoreReceiptProfileReleaseAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            StoreReceiptProfileReleaseSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 精确签名通过后协调器才登记账本，已有同名但结构错误的表不会被误标为完成。
        await VerifyStoreReceiptProfileReleaseAsync(cancellationToken);
    }

    public async Task VerifyStoreReceiptProfileReleaseAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            StoreReceiptProfileReleaseSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyAttendanceMealBreakAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            AttendanceMealBreakSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 精确签名通过后协调器才登记账本，已有同名但结构错误的表不会被误标为完成。
        await VerifyAttendanceMealBreakAsync(cancellationToken);
    }

    public async Task VerifyAttendanceMealBreakAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            AttendanceMealBreakSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyStoreCashManagementAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            StoreCashManagementSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 精确签名通过后协调器才登记账本，已有同名但结构错误的表不会被误标为完成。
        await VerifyStoreCashManagementAsync(cancellationToken);
    }

    public async Task VerifyStoreCashManagementAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            StoreCashManagementSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyStoreReceiptTermsAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            StoreReceiptTermsSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 列签名通过后协调器才登记账本，已有同名但类型/长度不符的列不会被误标为完成。
        await VerifyStoreReceiptTermsAsync(cancellationToken);
    }

    public async Task VerifyStoreReceiptTermsAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            StoreReceiptTermsSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplySeasonalCardSupplierBatchAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            SeasonalCardSupplierBatchSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 列与索引签名通过后协调器才登记账本，已有同名但类型/长度不符的列不会被误标为完成。
        await VerifySeasonalCardSupplierBatchAsync(cancellationToken);
    }

    public async Task VerifySeasonalCardSupplierBatchAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            SeasonalCardSupplierBatchSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyAdvertisementOrientationAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            AdvertisementOrientationSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 列、默认约束与 CHECK 约束签名通过后协调器才登记账本，同名但定义不符的列不会被误标为完成。
        await VerifyAdvertisementOrientationAsync(cancellationToken);
    }

    public async Task VerifyAdvertisementOrientationAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            AdvertisementOrientationSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyAppNotificationAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            AppNotificationSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 列、主键与索引签名通过后协调器才登记账本，已有同名但结构错误的表不会被误标为完成。
        await VerifyAppNotificationAsync(cancellationToken);
    }

    public async Task VerifyAppNotificationAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            AppNotificationSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyFaceCaptureAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            FaceCaptureSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 人脸抓拍三张表：列、主键、外键与索引签名通过后协调器才登记账本，结构不符的同名表不会被误标为完成。
        await VerifyFaceCaptureAsync(cancellationToken);
    }

    public async Task VerifyFaceCaptureAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            FaceCaptureSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyFaceMatchAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            FaceMatchSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 人脸比对九张表：列、主键与索引签名通过后协调器才登记账本，结构不符的同名表不会被误标为完成。
        await VerifyFaceMatchAsync(cancellationToken);
    }

    public async Task VerifyFaceMatchAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            FaceMatchSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyStorePriceUpdateNoticeAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            StorePriceUpdateNoticeSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 门店价格更新已通知记录表：列与主键签名通过后协调器才登记账本，结构不符的同名表不会被误标为完成。
        await VerifyStorePriceUpdateNoticeAsync(cancellationToken);
    }

    public async Task VerifyStorePriceUpdateNoticeAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            StorePriceUpdateNoticeSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyContainerNewProductNoticeAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            ContainerNewProductNoticeSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 新品到店推送两张表：列与主键签名通过后协调器才登记账本，结构不符的同名表不会被误标为完成。
        await VerifyContainerNewProductNoticeAsync(cancellationToken);
    }

    public async Task VerifyContainerNewProductNoticeAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            ContainerNewProductNoticeSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyAttendanceLocationSampleBatchAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            AttendanceLocationSampleBatchSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 班中定位批量上传：两列与过滤唯一索引签名通过后协调器才登记账本，同名但结构错误的列/索引不会被误标为完成。
        await VerifyAttendanceLocationSampleBatchAsync(cancellationToken);
    }

    public async Task VerifyAttendanceLocationSampleBatchAsync(CancellationToken cancellationToken)
    {
        try
        {
            await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
                _mainDatabase.ConnectionString,
                AttendanceLocationSampleBatchSchema.VerifySql,
                _commandTimeoutSeconds,
                cancellationToken
            );
        }
        catch (SqlException exception) when (exception.Number is >= 52900 and <= 52909)
        {
            throw new AttendanceLocationSampleBatchSchemaMismatchException();
        }
    }

    public async Task ApplyFaceTrafficHourlyAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            FaceTrafficHourlySchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 门店分时客流报表表：列、主键与日期索引签名通过后协调器才登记账本，结构不符的同名表不会被误标为完成。
        await VerifyFaceTrafficHourlyAsync(cancellationToken);
    }

    public async Task VerifyFaceTrafficHourlyAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            FaceTrafficHourlySchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyFaceUnwelcomeAutoConfirmAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            FaceUnwelcomeAutoConfirmSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 名单命中自动确认阈值列：类型 / 精度 / 可空性签名通过后协调器才登记账本。
        await VerifyFaceUnwelcomeAutoConfirmAsync(cancellationToken);
    }

    public async Task VerifyFaceUnwelcomeAutoConfirmAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            FaceUnwelcomeAutoConfirmSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyAppPushAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            AppPushSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // App 推送设备与发件箱：列、主键、唯一索引与活动令牌过滤条件签名通过后协调器才登记账本，结构不符的同名表不会被误标为完成。
        await VerifyAppPushAsync(cancellationToken);
    }

    public async Task VerifyAppPushAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            AppPushSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyUserLoginRestrictionAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            UserLoginRestrictionSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 精确签名通过后协调器才登记账本，已有同名但结构错误的表不会被误标为完成。
        await VerifyUserLoginRestrictionAsync(cancellationToken);
    }

    public async Task VerifyUserLoginRestrictionAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            UserLoginRestrictionSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyStorePriceUpdateSettingAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            StorePriceUpdateSettingSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 精确签名通过后协调器才登记账本，已有同名但结构错误的表不会被误标为完成。
        await VerifyStorePriceUpdateSettingAsync(cancellationToken);
    }

    public async Task VerifyStorePriceUpdateSettingAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            StorePriceUpdateSettingSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyUserNamePartsAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            UserNamePartsSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 精确签名通过后协调器才登记账本，已有同名但类型/长度不符的列不会被误标为完成。
        await VerifyUserNamePartsAsync(cancellationToken);
    }

    public async Task VerifyUserNamePartsAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            UserNamePartsSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyWarehouseOrderReturnFieldsAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            WarehouseOrderReturnFieldsSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 精确签名通过后协调器才登记账本，已有同名但类型/长度不符的列不会被误标为完成。
        await VerifyWarehouseOrderReturnFieldsAsync(cancellationToken);
    }

    public async Task VerifyWarehouseOrderReturnFieldsAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            WarehouseOrderReturnFieldsSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplySupplierPreorderAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            SupplierPreorderSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 10 张表的列签名与唯一索引全部通过后协调器才登记账本。
        await VerifySupplierPreorderAsync(cancellationToken);
    }

    public async Task VerifySupplierPreorderAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            SupplierPreorderSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplySupplierPreorderHistoryAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            SupplierPreorderHistorySchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 历史快照表的列签名与唯一索引通过后协调器才登记账本。
        await VerifySupplierPreorderHistoryAsync(cancellationToken);
    }

    public async Task VerifySupplierPreorderHistoryAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            SupplierPreorderHistorySchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplySupplierPreorderItemImageAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            SupplierPreorderItemImageSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 5 列签名通过后协调器才登记账本。
        await VerifySupplierPreorderItemImageAsync(cancellationToken);
    }

    public async Task VerifySupplierPreorderItemImageAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            SupplierPreorderItemImageSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplySupplierPreorderRevisionAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            SupplierPreorderRevisionSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 7 列签名通过后协调器才登记账本。
        await VerifySupplierPreorderRevisionAsync(cancellationToken);
    }

    public async Task VerifySupplierPreorderRevisionAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            SupplierPreorderRevisionSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyStorePosApiEntryAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            StorePosApiEntrySchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 三列签名与 CHECK 约束通过后协调器才登记账本。
        await VerifyStorePosApiEntryAsync(cancellationToken);
    }

    public async Task VerifyStorePosApiEntryAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            StorePosApiEntrySchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyRoleLevelAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            RoleLevelSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 精确签名通过后协调器才登记账本，已有同名但类型/可空性不符的列不会被误标为完成。
        await VerifyRoleLevelAsync(cancellationToken);
    }

    public async Task VerifyRoleLevelAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            RoleLevelSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyHelpFaqAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            HelpFaqSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 建表后先过精确签名，再灌种子；结构错误的同名表不会被灌入内容或误标为完成。
        await VerifyHelpFaqAsync(cancellationToken);

        // 首次内容来自嵌入资源 help-faq-seed.json：仅当 FAQ 两表都为空时单事务灌入，重复执行直接跳过。
        var plan = HelpFaqSeedImporter.Parse(
            HelpFaqSeedImporter.ReadEmbeddedSeedJson(),
            DateTime.UtcNow
        );
        await HelpFaqSeedSqlWriter.SeedIfEmptyAsync(
            _mainDatabase.ConnectionString,
            plan,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task VerifyHelpFaqAsync(CancellationToken cancellationToken)
    {
        try
        {
            await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
                _mainDatabase.ConnectionString,
                HelpFaqSchema.VerifySql,
                _commandTimeoutSeconds,
                cancellationToken
            );
        }
        catch (SqlException exception) when (exception.Number is >= 54200 and <= 54209)
        {
            throw new HelpFaqSchemaMismatchException();
        }
    }

    public async Task ApplyAttendanceReviewAutoClockOutAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            AttendanceReviewAutoClockOutSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 精确签名通过后协调器才登记账本，已有同名但类型/可空性不符的列不会被误标为完成。
        await VerifyAttendanceReviewAutoClockOutAsync(cancellationToken);
    }

    public async Task VerifyAttendanceReviewAutoClockOutAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            AttendanceReviewAutoClockOutSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyAttendancePayrollLeaveAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            AttendancePayrollLeaveSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 精确签名通过后协调器才登记账本。
        await VerifyAttendancePayrollLeaveAsync(cancellationToken);
    }

    public async Task VerifyAttendancePayrollLeaveAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            AttendancePayrollLeaveSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyPosApiEntryUsageAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            PosApiEntryUsageSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 建表后过精确签名（列 / 主键 / CHECK），通过后协调器才登记账本。
        await VerifyPosApiEntryUsageAsync(cancellationToken);
    }

    public async Task VerifyPosApiEntryUsageAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            PosApiEntryUsageSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyMainApiEntryUsageAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            MainApiEntryUsageSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 建表后过精确签名（列 / 主键 / CHECK），通过后协调器才登记账本。
        await VerifyMainApiEntryUsageAsync(cancellationToken);
    }

    public async Task VerifyMainApiEntryUsageAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            MainApiEntryUsageSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyMyobConnectionAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            MyobConnectionSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 建表后过精确签名（列 / 主键 / 唯一索引 / CHECK），通过后协调器才登记账本。
        await VerifyMyobConnectionAsync(cancellationToken);
    }

    public async Task VerifyMyobConnectionAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            MyobConnectionSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyMyobEmployeeBindingAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            MyobEmployeeBindingSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 建表后过精确签名（列 / 主键 / 两个过滤唯一索引 / CHECK），通过后协调器才登记账本。
        await VerifyMyobEmployeeBindingAsync(cancellationToken);
    }

    public async Task VerifyMyobEmployeeBindingAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            MyobEmployeeBindingSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyMyobPayCategoryAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            MyobPayCategorySchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 建表后过精确签名（列 / 主键），通过后协调器才登记账本。
        await VerifyMyobPayCategoryAsync(cancellationToken);
    }

    public async Task VerifyMyobPayCategoryAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            MyobPayCategorySchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyMyobEmployeeSyncBatchAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            MyobEmployeeSyncBatchSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 建表后过精确签名（列 / 主键 / 查询索引），通过后协调器才登记账本。
        await VerifyMyobEmployeeSyncBatchAsync(cancellationToken);
    }

    public async Task VerifyMyobEmployeeSyncBatchAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            MyobEmployeeSyncBatchSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyMyobPayCategoryCasualAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            MyobPayCategoryCasualSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 加列后过精确签名，通过后协调器才登记账本。
        await VerifyMyobPayCategoryCasualAsync(cancellationToken);
    }

    public async Task VerifyMyobPayCategoryCasualAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            MyobPayCategoryCasualSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyMyobPayCategoryPublicHolidayAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            MyobPayCategoryPublicHolidaySchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 加列后过精确签名，通过后协调器才登记账本。
        await VerifyMyobPayCategoryPublicHolidayAsync(cancellationToken);
    }

    public async Task VerifyMyobPayCategoryPublicHolidayAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            MyobPayCategoryPublicHolidaySchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplySmsSendLogAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            SmsSendLogSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 建表后过精确签名，通过后协调器才登记账本。
        await VerifySmsSendLogAsync(cancellationToken);
    }

    public async Task VerifySmsSendLogAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            SmsSendLogSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyAttendanceSettingsSingleActiveAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            AttendanceSettingsSingleActiveSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 建索引后过精确签名，通过后协调器才登记账本；已有同名但定义不符的索引不会被误标为完成。
        await VerifyAttendanceSettingsSingleActiveAsync(cancellationToken);
    }

    public async Task VerifyAttendanceSettingsSingleActiveAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            AttendanceSettingsSingleActiveSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyPosReceiptShareLinkAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            PosReceiptShareLinkSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 建表后过精确签名，通过后协调器才登记账本。
        await VerifyPosReceiptShareLinkAsync(cancellationToken);
    }

    public async Task VerifyPosReceiptShareLinkAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            PosReceiptShareLinkSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyPlanogramAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            PlanogramSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 建六张表 + 写权限码后过精确签名（列 / 主键 / 唯一索引 / 普通索引），通过后协调器才登记账本。
        await VerifyPlanogramAsync(cancellationToken);
    }

    public async Task VerifyPlanogramAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            PlanogramSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyStaffNotificationAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            StaffNotificationSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 建三张表后过精确签名（列 / 主键 / 唯一索引 / 普通索引），通过后协调器才登记账本。
        await VerifyStaffNotificationAsync(cancellationToken);
    }

    public async Task VerifyStaffNotificationAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            StaffNotificationSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyStaffNotificationSmsSenderAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            StaffNotificationSmsSenderSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 加列后过精确签名（可空 nvarchar(32)），通过后协调器才登记账本。
        await VerifyStaffNotificationSmsSenderAsync(cancellationToken);
    }

    public async Task VerifyStaffNotificationSmsSenderAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            StaffNotificationSmsSenderSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplySupplierPreorderHqAdjustAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            SupplierPreorderHqAdjustSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 3 列签名通过后协调器才登记账本。
        await VerifySupplierPreorderHqAdjustAsync(cancellationToken);
    }

    public async Task VerifySupplierPreorderHqAdjustAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            SupplierPreorderHqAdjustSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyStoreSpecialProductCategoryAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            StoreSpecialProductCategorySchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 两张表的列 / 主键 / 索引签名通过后协调器才登记账本。
        await VerifyStoreSpecialProductCategoryAsync(cancellationToken);
    }

    public async Task VerifyStoreSpecialProductCategoryAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            StoreSpecialProductCategorySchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyPosCashMovementPermissionAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            PosCashMovementPermissionSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 三个权限码确认在库后协调器才登记账本。
        await VerifyPosCashMovementPermissionAsync(cancellationToken);
    }

    public async Task VerifyPosCashMovementPermissionAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            PosCashMovementPermissionSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyScanPackingAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            PackingSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 七张表的列 / 主键 / 索引签名通过后协调器才登记账本。
        await VerifyScanPackingAsync(cancellationToken);
    }

    public async Task VerifyScanPackingAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            PackingSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyPickRecordCartonAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            WarehouseOrderPickRecordCartonSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 新增列的签名（类型 / 长度 / 可空）通过后协调器才登记账本。
        await VerifyPickRecordCartonAsync(cancellationToken);
    }

    public async Task VerifyPickRecordCartonAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            WarehouseOrderPickRecordCartonSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyPosSettingsAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            PosSettingsSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 三张表的列 / 主键 / CHECK 签名与两个权限码确认后协调器才登记账本。
        await VerifyPosSettingsAsync(cancellationToken);
    }

    public async Task VerifyPosSettingsAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            PosSettingsSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyPackBlankCartonsAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            PackBlankCartonsSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 批次表、五个新增列与索引的签名通过后协调器才登记账本。
        await VerifyPackBlankCartonsAsync(cancellationToken);
    }

    public async Task VerifyPackBlankCartonsAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            PackBlankCartonsSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyMyobPayslipSnapshotAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            MyobPayslipSnapshotSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 两张表的列签名、主键与索引通过后协调器才登记账本。
        await VerifyMyobPayslipSnapshotAsync(cancellationToken);
    }

    public async Task VerifyMyobPayslipSnapshotAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            MyobPayslipSnapshotSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyEmployeeProfileHireDateAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            EmployeeProfileHireDateSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 列签名（date、可空）通过后协调器才登记账本，已有同名但类型不对的列不会被误标为完成。
        await VerifyEmployeeProfileHireDateAsync(cancellationToken);
    }

    public async Task VerifyEmployeeProfileHireDateAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            EmployeeProfileHireDateSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyPosIpadOtaAssignmentAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            PosIpadOtaAssignmentSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 列签名、主键、CHECK 与三个过滤唯一索引通过后协调器才登记账本，已有同名但结构不对的表不会被误标为完成。
        await VerifyPosIpadOtaAssignmentAsync(cancellationToken);
    }

    public async Task VerifyPosIpadOtaAssignmentAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            PosIpadOtaAssignmentSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyAttendancePayCashOverrideAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            AttendancePayCashOverrideSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 列签名与唯一索引通过后协调器才登记账本，已有同名但结构不对的表不会被误标为完成。
        await VerifyAttendancePayCashOverrideAsync(cancellationToken);
    }

    public async Task VerifyAttendancePayCashOverrideAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            AttendancePayCashOverrideSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyAttendanceOvertimeThresholdAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            AttendanceOvertimeThresholdSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 列签名通过后协调器才登记账本。
        await VerifyAttendanceOvertimeThresholdAsync(cancellationToken);
    }

    public async Task VerifyAttendanceOvertimeThresholdAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            AttendanceOvertimeThresholdSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyAttendanceNoShowApprovalAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            AttendanceNoShowApprovalSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 列签名通过后协调器才登记账本。
        await VerifyAttendanceNoShowApprovalAsync(cancellationToken);
    }

    public async Task VerifyAttendanceNoShowApprovalAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            AttendanceNoShowApprovalSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyPosIpadOtaPlatformAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            PosIpadOtaPlatformSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 新列、CHECK 与按平台拆开的唯一索引都通过后协调器才登记账本。
        await VerifyPosIpadOtaPlatformAsync(cancellationToken);
    }

    public async Task ApplyAndroidNativeUpdatePolicyScopeAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            AndroidNativeUpdatePolicyScopeSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 新列、CHECK、目标表与索引签名都通过后协调器才登记账本。
        await VerifyAndroidNativeUpdatePolicyScopeAsync(cancellationToken);
    }

    public async Task VerifyAndroidNativeUpdatePolicyScopeAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            AndroidNativeUpdatePolicyScopeSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyFaceUnwelcomeRenewalAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            FaceUnwelcomeRenewalSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 两个新列的类型与可空性都通过后协调器才登记账本。
        await VerifyFaceUnwelcomeRenewalAsync(cancellationToken);
    }

    public async Task VerifyFaceUnwelcomeRenewalAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            FaceUnwelcomeRenewalSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyFaceStoreProfileEngineAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            FaceStoreProfileEngineSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 新列的类型与可空性通过后协调器才登记账本。
        await VerifyFaceStoreProfileEngineAsync(cancellationToken);
    }

    public async Task VerifyFaceStoreProfileEngineAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            FaceStoreProfileEngineSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyDeviceAgentAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            DeviceAgentSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 三张新表的列与索引签名通过后协调器才登记账本。
        await VerifyDeviceAgentAsync(cancellationToken);
    }

    public async Task VerifyDeviceAgentAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            DeviceAgentSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyDeviceAgentCommandAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            DeviceAgentCommandSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 指令表的列、自增主键与索引签名通过后协调器才登记账本。
        await VerifyDeviceAgentCommandAsync(cancellationToken);
    }

    public async Task VerifyDeviceAgentCommandAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            DeviceAgentCommandSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyDeviceAgentLocationAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            DeviceAgentLocationSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 位置表的列、自增主键与索引签名通过后协调器才登记账本。
        await VerifyDeviceAgentLocationAsync(cancellationToken);
    }

    public async Task VerifyDeviceAgentLocationAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            DeviceAgentLocationSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyDeviceAgentBatteryAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            DeviceAgentBatterySchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 三张电池表的列、主键与索引签名都通过后协调器才登记账本。
        await VerifyDeviceAgentBatteryAsync(cancellationToken);
    }

    public async Task VerifyDeviceAgentBatteryAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            DeviceAgentBatterySchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyDeviceAgentPhotoAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            DeviceAgentPhotoSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 照片与审计两张表的列、主键与索引签名都通过后协调器才登记账本。
        await VerifyDeviceAgentPhotoAsync(cancellationToken);
    }

    public async Task VerifyDeviceAgentPhotoAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            DeviceAgentPhotoSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyDeviceAgentBatteryAlertAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            DeviceAgentBatteryAlertSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 权限行确实在库里，协调器才登记账本。
        await VerifyDeviceAgentBatteryAlertAsync(cancellationToken);
    }

    public async Task VerifyDeviceAgentBatteryAlertAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            DeviceAgentBatteryAlertSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyDeviceAgentKioskOverrideAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            DeviceAgentKioskOverrideSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 设备表四个新列与修改记录表的列、主键与索引签名都通过后协调器才登记账本。
        await VerifyDeviceAgentKioskOverrideAsync(cancellationToken);
    }

    public async Task VerifyDeviceAgentKioskOverrideAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            DeviceAgentKioskOverrideSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyDeviceAgentLostModeAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            DeviceAgentLostModeSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 案件表、事件表、位置表新列与过滤索引的签名都通过后协调器才登记账本。
        await VerifyDeviceAgentLostModeAsync(cancellationToken);
    }

    public async Task VerifyDeviceAgentLostModeAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            DeviceAgentLostModeSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyAdvertisementDeviceTargetAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            AdvertisementDeviceTargetSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 表签名通过后协调器才登记账本，同名但定义不符的表不会被误标为完成。
        await VerifyAdvertisementDeviceTargetAsync(cancellationToken);
    }

    public async Task VerifyAdvertisementDeviceTargetAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            AdvertisementDeviceTargetSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyTemporaryAccessGrantAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            TemporaryAccessGrantSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 表签名通过后协调器才登记账本，同名但定义不符的表不会被误标为完成。
        await VerifyTemporaryAccessGrantAsync(cancellationToken);
    }

    public async Task VerifyTemporaryAccessGrantAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            TemporaryAccessGrantSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyPosScreenMessageAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            PosScreenMessageSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 表签名通过后协调器才登记账本，同名但定义不符的表不会被误标为完成。
        await VerifyPosScreenMessageAsync(cancellationToken);
    }

    public async Task VerifyPosScreenMessageAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            PosScreenMessageSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyChatPermissionAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            ChatPermissionSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        await VerifyChatPermissionAsync(cancellationToken);
    }

    public async Task VerifyChatPermissionAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            ChatPermissionSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyPackUpdatedByAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            PackUpdatedBySchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 两张表的列签名通过后协调器才登记账本。
        await VerifyPackUpdatedByAsync(cancellationToken);
    }

    public async Task VerifyPackUpdatedByAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            PackUpdatedBySchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyAttendanceTimingRuleAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            AttendanceTimingRuleSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 表结构与唯一索引通过后协调器才登记账本。
        await VerifyAttendanceTimingRuleAsync(cancellationToken);
    }

    public async Task VerifyAttendanceTimingRuleAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            AttendanceTimingRuleSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyAttendanceSevereLateAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            AttendanceSevereLateSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 新列通过后协调器才登记账本。
        await VerifyAttendanceSevereLateAsync(cancellationToken);
    }

    public async Task VerifyAttendanceSevereLateAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            AttendanceSevereLateSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyAttendanceManagerOvertimeAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            AttendanceManagerOvertimeSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 新列通过后协调器才登记账本。
        await VerifyAttendanceManagerOvertimeAsync(cancellationToken);
    }

    public async Task VerifyAttendanceManagerOvertimeAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            AttendanceManagerOvertimeSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyStoreLocationAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            StoreLocationSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 新表通过校验后协调器才登记账本。
        await VerifyStoreLocationAsync(cancellationToken);
    }

    public async Task VerifyStoreLocationAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            StoreLocationSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyProductCaseCodeAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            ProductCaseCodeSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 新表通过校验后协调器才登记账本。
        await VerifyProductCaseCodeAsync(cancellationToken);
    }

    public async Task VerifyProductCaseCodeAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            ProductCaseCodeSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyFaceHitPhotoAlertAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            FaceHitPhotoAlertSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 新列与新表通过校验后协调器才登记账本。
        await VerifyFaceHitPhotoAlertAsync(cancellationToken);
    }

    public async Task VerifyFaceHitPhotoAlertAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            FaceHitPhotoAlertSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyPlanogramDisplayImageAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            PlanogramDisplayImageSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 新列通过校验后协调器才登记账本。
        await VerifyPlanogramDisplayImageAsync(cancellationToken);
    }

    public async Task VerifyPlanogramDisplayImageAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            PlanogramDisplayImageSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyAttendanceWorkTimeReviewAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            AttendanceWorkTimeReviewSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 新列和新表通过校验后协调器才登记账本。
        await VerifyAttendanceWorkTimeReviewAsync(cancellationToken);
    }

    public async Task VerifyAttendanceWorkTimeReviewAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            AttendanceWorkTimeReviewSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyEmployeeAvatarSubmissionAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            EmployeeAvatarSubmissionSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 新表、索引和权限码通过校验后协调器才登记账本。
        await VerifyEmployeeAvatarSubmissionAsync(cancellationToken);
    }

    public async Task VerifyEmployeeAvatarSubmissionAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            EmployeeAvatarSubmissionSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyPlanogramDecksAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            PlanogramDecksSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 新列通过校验后协调器才登记账本。
        await VerifyPlanogramDecksAsync(cancellationToken);
    }

    public async Task VerifyPlanogramDecksAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            PlanogramDecksSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyAttendanceReviewStartAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            AttendanceReviewStartSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 新表通过校验后协调器才登记账本。
        await VerifyAttendanceReviewStartAsync(cancellationToken);
    }

    public async Task VerifyAttendanceReviewStartAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            AttendanceReviewStartSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyStorePackingReopenPermissionAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            StorePackingReopenPermissionSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        await VerifyStorePackingReopenPermissionAsync(cancellationToken);
    }

    public async Task VerifyStorePackingReopenPermissionAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            StorePackingReopenPermissionSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplySeasonalCardCostPriceAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            SeasonalCardCostPriceSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 新表通过校验后协调器才登记账本。
        await VerifySeasonalCardCostPriceAsync(cancellationToken);
    }

    public async Task VerifySeasonalCardCostPriceAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            SeasonalCardCostPriceSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplySeasonalCardTaskAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            SeasonalCardTaskSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 新表、索引和权限码通过校验后协调器才登记账本。
        await VerifySeasonalCardTaskAsync(cancellationToken);
    }

    public async Task VerifySeasonalCardTaskAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            SeasonalCardTaskSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplySeasonalCardTaskSupplierStoreAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            SeasonalCardTaskSupplierStoreSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 新列通过校验后协调器才登记账本。
        await VerifySeasonalCardTaskSupplierStoreAsync(cancellationToken);
    }

    public async Task VerifySeasonalCardTaskSupplierStoreAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            SeasonalCardTaskSupplierStoreSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyPosBalloonInflationItemAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            PosBalloonInflationItemSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 新表通过校验后协调器才登记账本。
        await VerifyPosBalloonInflationItemAsync(cancellationToken);
    }

    public async Task VerifyPosBalloonInflationItemAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            PosBalloonInflationItemSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyWpfUpdateRuleAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            WpfUpdateRuleSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 两张新表和唯一索引通过校验后协调器才登记账本。
        await VerifyWpfUpdateRuleAsync(cancellationToken);
    }

    public async Task VerifyWpfUpdateRuleAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            WpfUpdateRuleSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyStoreInventoryAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            StoreInventorySchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 四张新表、索引和权限码通过校验后协调器才登记账本。
        await VerifyStoreInventoryAsync(cancellationToken);
    }

    public async Task VerifyStoreInventoryAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            StoreInventorySchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyStoreStocktakeAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            StoreStocktakeSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 五张新表、库存设置表的两个新列、索引和权限码通过校验后协调器才登记账本。
        await VerifyStoreStocktakeAsync(cancellationToken);
    }

    public async Task VerifyStoreStocktakeAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            StoreStocktakeSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyStoreReorderAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            StoreReorderSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 八张新表、索引和权限码通过校验后协调器才登记账本。
        await VerifyStoreReorderAsync(cancellationToken);
    }

    public async Task VerifyStoreReorderAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            StoreReorderSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyStoreAllocationAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            StoreAllocationSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 两个新列、两张新表、索引和权限码通过校验后协调器才登记账本。
        await VerifyStoreAllocationAsync(cancellationToken);
    }

    public async Task VerifyStoreAllocationAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            StoreAllocationSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyChatCallPermissionAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            ChatCallPermissionSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        await VerifyChatCallPermissionAsync(cancellationToken);
    }

    public async Task VerifyChatCallPermissionAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            ChatCallPermissionSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyMailAccountAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            MailAccountSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 表签名通过后协调器才登记账本，同名但定义不符的表不会被误标为完成。
        await VerifyMailAccountAsync(cancellationToken);
    }

    public async Task VerifyMailAccountAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            MailAccountSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyMailMultiPersonalAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            MailMultiPersonalSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        await VerifyMailMultiPersonalAsync(cancellationToken);
    }

    public async Task VerifyMailMultiPersonalAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            MailMultiPersonalSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyMailStoreSharedAddressAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            MailStoreSharedAddressSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        await VerifyMailStoreSharedAddressAsync(cancellationToken);
    }

    public async Task VerifyMailStoreSharedAddressAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            MailStoreSharedAddressSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task VerifyPosIpadOtaPlatformAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            PosIpadOtaPlatformSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyMyobPayslipAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            MyobPayslipSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 建表 + 写权限后过精确签名（列 / 主键 / 查询索引），通过后协调器才登记账本。
        await VerifyMyobPayslipAsync(cancellationToken);
    }

    public async Task VerifyMyobPayslipAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            MyobPayslipSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyUserPreferenceAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            UserPreferenceSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 建表后过精确签名（列 / 主键），通过后协调器才登记账本。
        await VerifyUserPreferenceAsync(cancellationToken);
    }

    public async Task VerifyUserPreferenceAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            UserPreferenceSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyMyobPayslipExportAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            MyobPayslipExportSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 加列 + 写权限后过精确签名，通过后协调器才登记账本。
        await VerifyMyobPayslipExportAsync(cancellationToken);
    }

    public async Task VerifyMyobPayslipExportAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            MyobPayslipExportSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyMyobTimesheetPushAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            MyobTimesheetPushSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 建表 + 写权限后过精确签名，通过后协调器才登记账本。
        await VerifyMyobTimesheetPushAsync(cancellationToken);
    }

    public async Task VerifyMyobTimesheetPushAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _mainDatabase.ConnectionString,
            MyobTimesheetPushSchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    public async Task ApplyMobileOtaRuntimeTargetsAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            MobileOtaRuntimeTargetsSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 先通过精确签名检查，再由协调器登记 migration ledger。
        await VerifyMobileOtaRuntimeTargetsAsync(cancellationToken);
    }

    public async Task VerifyMobileOtaRuntimeTargetsAsync(CancellationToken cancellationToken)
    {
        try
        {
            await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
                _mainDatabase.ConnectionString,
                MobileOtaRuntimeTargetsSchema.VerifySql,
                _commandTimeoutSeconds,
                cancellationToken
            );
        }
        catch (SqlException exception) when (exception.Number is >= 51910 and <= 51912)
        {
            throw new MobileOtaRuntimeTargetsSchemaMismatchException();
        }
    }

    public async Task ApplyLocalSupplierCategoryAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            LocalSupplierCategorySchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 精确签名通过后协调器才登记账本，已有同名但结构错误的表不会被误标为完成。
        await VerifyLocalSupplierCategoryAsync(cancellationToken);
    }

    public async Task VerifyLocalSupplierCategoryAsync(CancellationToken cancellationToken)
    {
        try
        {
            await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
                _mainDatabase.ConnectionString,
                LocalSupplierCategorySchema.VerifySql,
                _commandTimeoutSeconds,
                cancellationToken
            );
        }
        catch (SqlException exception) when (exception.Number is >= 51930 and <= 51939)
        {
            throw new LocalSupplierCategorySchemaMismatchException();
        }
    }

    public async Task ApplyProductHqSyncOutboxAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _mainDatabase.ConnectionString,
            ProductHqSyncOutboxSchemaMigrator.SqlServerApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 只有严格签名通过后，协调器才允许把此步骤写入迁移账本。
        await VerifyProductHqSyncOutboxAsync(cancellationToken);
    }

    public async Task VerifyProductHqSyncOutboxAsync(CancellationToken cancellationToken)
    {
        try
        {
            await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
                _mainDatabase.ConnectionString,
                ProductHqSyncOutboxSchemaMigrator.SqlServerVerifySql,
                _commandTimeoutSeconds,
                cancellationToken
            );
        }
        catch (SqlException exception) when (exception.Number is >= 51071 and <= 51081)
        {
            throw new ProductHqSyncOutboxSchemaMismatchException();
        }
    }

    public async Task ApplyPosmBaselineAsync(CancellationToken cancellationToken)
    {
        await ApplyBaselineAsync(SchemaDatabase.Posm, cancellationToken);
        // 严格签名必须在 coordinator 写入 POSM 账本前通过，不能留到最终 check 才失败。
        await VerifyDeviceActivationSchemaAsync(cancellationToken);
    }

    public Task ApplyMobileDeviceActivationAsync(CancellationToken cancellationToken) =>
        RunStrictBaselineAsync(
            _posmDbContext.Db,
            () => new MobileDeviceActivationSchemaMigrator(_posmDbContext)
                .MigrateAsync(cancellationToken),
            cancellationToken,
            "posm-mobile-device-activation"
        );

    public async Task ApplyLinklyMultiTerminalAsync(CancellationToken cancellationToken)
    {
        await RunStrictBaselineAsync(
            _posmDbContext.Db,
            () => PaymentTerminalSettingsSchemaMigrator.EnsureLinklyMultiTerminalAsync(
                _posmDbContext.Db,
                NullLogger.Instance
            ),
            cancellationToken,
            "posm-linkly-multi-terminal"
        );
        // 只有精确签名通过后，协调器才允许登记这个追加迁移版本。
        await VerifyLinklyMultiTerminalSchemaAsync(cancellationToken);
    }

    internal async Task ApplyBaselineAsync(
        SchemaDatabase database,
        CancellationToken cancellationToken
    )
    {
        if (database == SchemaDatabase.Main)
        {
            await RunStrictBaselineAsync(
                _mainDbContext.Db,
                () =>
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    _mainDbContext.EnsureLoginSessionSchema();
                    return Task.CompletedTask;
                },
                cancellationToken,
                "main-login-session"
            );
            await RunStrictBaselineAsync(
                _mainDbContext.Db,
                () =>
                {
                    _mainDbContext.CreateTable();
                    return Task.CompletedTask;
                },
                cancellationToken,
                "main-create-table"
            );
            await RunStrictBaselineAsync(
                _mainDbContext.Db,
                () => StartupSchemaMigrator.EnsureAsync(
                        _mainDbContext.Db,
                        NullLogger.Instance
                    ),
                cancellationToken,
                "main-startup-migrator"
            );
            await RunStrictBaselineAsync(
                _mainDbContext.Db,
                () => ApplicationLogSchemaMigrator.EnsureAsync(
                        _mainDbContext.Db,
                        NullLogger.Instance
                    ),
                cancellationToken,
                "main-application-log"
            );
            await RunStrictBaselineAsync(
                _mainDbContext.Db,
                () => PerformanceBaselineSchemaMigrator.EnsureAsync(
                        _mainDbContext.Db,
                        NullLogger.Instance
                    ),
                cancellationToken,
                "main-performance-baseline"
            );
            return;
        }

        await RunStrictBaselineAsync(
            _posmDbContext.Db,
            () => StartupSchemaMigrator.EnsurePosmAsync(
                    _posmDbContext.Db,
                    NullLogger.Instance
                ),
            cancellationToken,
            "posm-startup-migrator"
        );
        await RunStrictBaselineAsync(
            _posmDbContext.Db,
            () => PaymentTerminalSettingsSchemaMigrator.EnsureAsync(
                    _posmDbContext.Db,
                    NullLogger.Instance
                ),
            cancellationToken,
            "posm-payment-terminal"
        );
        await RunStrictBaselineAsync(
            _posmDbContext.Db,
            () => DeviceRuntimeStatusSchemaMigrator.EnsureAsync(
                    _posmDbContext.Db,
                    NullLogger.Instance
                ),
            cancellationToken,
            "posm-device-runtime-status"
        );
        await RunStrictBaselineAsync(
            _posmDbContext.Db,
            () => EmergencyLoginGrantSchemaMigrator.EnsureAsync(
                    _posmDbContext.Db,
                    NullLogger.Instance
                ),
            cancellationToken,
            "posm-emergency-login-grant"
        );
        await RunStrictBaselineAsync(
            _posmDbContext.Db,
            () => EmergencyLoginKeySchemaMigrator.EnsureAsync(
                    _posmDbContext.Db,
                    NullLogger.Instance
                ),
            cancellationToken,
            "posm-emergency-login-key"
        );
    }

    public async Task VerifyDeviceActivationSchemaAsync(CancellationToken cancellationToken)
    {
        try
        {
            await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
                _posmDatabase.ConnectionString,
                DeviceActivationCodeSchema.VerifySql,
                _commandTimeoutSeconds,
                cancellationToken
            );
        }
        catch (SqlException exception) when (exception.Number is >= 51100 and <= 51199)
        {
            throw new DeviceActivationSchemaMismatchException();
        }
    }

    public async Task VerifyMobileDeviceActivationSchemaAsync(
        CancellationToken cancellationToken)
    {
        try
        {
            await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
                _posmDatabase.ConnectionString,
                MobileDeviceActivationSchema.VerifySql,
                _commandTimeoutSeconds,
                cancellationToken
            );
        }
        catch (SqlException exception) when (exception.Number is >= 51400 and <= 51499)
        {
            throw new DeviceActivationSchemaMismatchException();
        }
    }

    public async Task VerifyLinklyMultiTerminalSchemaAsync(
        CancellationToken cancellationToken
    )
    {
        try
        {
            await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
                _posmDatabase.ConnectionString,
                PaymentTerminalSettingsSchemaMigrator.LinklyMultiTerminalVerifySql,
                _commandTimeoutSeconds,
                cancellationToken
            );
        }
        catch (SqlException exception) when (exception.Number is >= 51600 and <= 51616)
        {
            throw new LinklyMultiTerminalSchemaMismatchException();
        }
    }

    public async Task ApplyLegacyEmployeeLogRiskAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _posmDatabase.ConnectionString,
            LegacyEmployeeLogRiskSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 精确签名通过后协调器才登记 POSM 账本，已有同名但结构错误的表不会被误标为完成。
        await VerifyLegacyEmployeeLogRiskAsync(cancellationToken);
    }

    public async Task VerifyLegacyEmployeeLogRiskAsync(CancellationToken cancellationToken)
    {
        try
        {
            await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
                _posmDatabase.ConnectionString,
                LegacyEmployeeLogRiskSchema.VerifySql,
                _commandTimeoutSeconds,
                cancellationToken
            );
        }
        catch (SqlException exception) when (exception.Number is >= 51950 and <= 51969)
        {
            throw new LegacyEmployeeLogRiskSchemaMismatchException();
        }
    }

    public async Task ApplyPosOperationAuditRiskAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _posmDatabase.ConnectionString,
            PosOperationAuditRiskSchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 精确签名通过后协调器才登记 POSM 账本，已有同名但结构错误的表不会被误标为完成。
        await VerifyPosOperationAuditRiskAsync(cancellationToken);
    }

    public async Task VerifyPosOperationAuditRiskAsync(CancellationToken cancellationToken)
    {
        try
        {
            await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
                _posmDatabase.ConnectionString,
                PosOperationAuditRiskSchema.VerifySql,
                _commandTimeoutSeconds,
                cancellationToken
            );
        }
        catch (SqlException exception) when (exception.Number is >= 51970 and <= 51989)
        {
            throw new PosOperationAuditRiskSchemaMismatchException();
        }
    }

    public async Task ApplyPosDeviceApiEntryAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteBatchAsync(
            _posmDatabase.ConnectionString,
            PosDeviceApiEntrySchema.ApplySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
        // 两列签名通过后协调器才登记 POSM 账本。
        await VerifyPosDeviceApiEntryAsync(cancellationToken);
    }

    public async Task VerifyPosDeviceApiEntryAsync(CancellationToken cancellationToken)
    {
        await SqlServerSchemaMigrationStore.ExecuteReadOnlyBatchAsync(
            _posmDatabase.ConnectionString,
            PosDeviceApiEntrySchema.VerifySql,
            _commandTimeoutSeconds,
            cancellationToken
        );
    }

    private DatabaseDefinition GetDefinition(SchemaDatabase database) =>
        database == SchemaDatabase.Main ? _mainDatabase : _posmDatabase;

    internal static async Task RunStrictBaselineAsync(
        ISqlSugarClient database,
        Func<Task> baseline,
        CancellationToken cancellationToken,
        string stepId = "baseline"
    )
    {
        await SchemaConsoleRedirectLock.WaitAsync(cancellationToken);
        var previousOut = Console.Out;
        var previousError = Console.Error;
        var sqlFailureDetected = 0;

        try
        {
            // 旧迁移器会吞掉部分 SQL 异常；显式迁移必须把这类失败提升为 baseline 失败。
            database.Aop.OnError = _ => Interlocked.Exchange(ref sqlFailureDetected, 1);

            // 旧迁移器会直接输出原始异常。一次性 schema 进程中统一静音，外层只记安全诊断码。
            Console.SetOut(TextWriter.Null);
            Console.SetError(TextWriter.Null);

            await baseline();
            cancellationToken.ThrowIfCancellationRequested();
            if (Volatile.Read(ref sqlFailureDetected) != 0)
            {
                throw new SchemaBaselineSqlFailureException(stepId);
            }
        }
        catch (OperationCanceledException)
        {
            throw;
        }
        catch (SchemaBaselineSqlFailureException)
        {
            throw;
        }
        catch (Exception)
        {
            // 只保留固定阶段 ID，禁止把连接串、SQL 或原始异常带出一次性迁移进程。
            throw new SchemaBaselineSqlFailureException(stepId);
        }
        finally
        {
            Console.SetOut(previousOut);
            Console.SetError(previousError);
            // 当前两个上下文都没有常驻 OnError；显式迁移结束后恢复为空，避免影响后续只读检查。
            database.Aop.OnError = null;
            SchemaConsoleRedirectLock.Release();
        }
    }

    private static string GetApplicationVersion()
    {
        var version =
            typeof(SchemaMigrationCoordinator).Assembly.GetName().Version?.ToString() ?? "unknown";
        return version.Length <= 64 ? version : version[..64];
    }

    private sealed record DatabaseDefinition(
        string ConnectionString,
        string HistoryTable,
        string HistoryPrimaryKey,
        string LockResource
    );

    private sealed class SqlServerSchemaMigrationSession(
        SqlServerSchemaMigrationLock migrationLock,
        DatabaseDefinition definition,
        string applicationVersion,
        int commandTimeoutSeconds
    ) : ISchemaMigrationSession
    {
        public Task EnsureHistoryTableAsync(CancellationToken cancellationToken) =>
            SqlServerSchemaMigrationStore.EnsureHistoryTableAsync(
                migrationLock.Connection,
                definition.HistoryTable,
                definition.HistoryPrimaryKey,
                commandTimeoutSeconds,
                cancellationToken
            );

        public Task<bool> IsAppliedAsync(
            string migrationId,
            CancellationToken cancellationToken
        ) =>
            SqlServerSchemaMigrationStore.IsAppliedAsync(
                migrationLock.Connection,
                definition.HistoryTable,
                migrationId,
                commandTimeoutSeconds,
                cancellationToken
            );

        public Task RecordAppliedAsync(
            string migrationId,
            CancellationToken cancellationToken
        ) =>
            SqlServerSchemaMigrationStore.RecordAppliedAsync(
                migrationLock.Connection,
                definition.HistoryTable,
                migrationId,
                applicationVersion,
                commandTimeoutSeconds,
                cancellationToken
            );

        public ValueTask DisposeAsync() => migrationLock.DisposeAsync();
    }
}
