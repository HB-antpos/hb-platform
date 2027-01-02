using System.Reflection;
using System.Text.RegularExpressions;
using BlazorApp.Api.Data.SchemaMigrations;
using BlazorApp.Shared.Constants;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 启动 schema 协调器的无数据库契约测试。
///
/// 这些测试刻意不构造 SqlSugarContext，也不连接数据库；它们锁定命令入口、
/// 迁移账本、锁语义和正常启动的只读边界。真正的 SQL Server 幂等性由集成测试覆盖。
/// </summary>
public sealed class SchemaMigrationCoordinatorTests
{
    [Theory]
    [MemberData(nameof(ValidCommands))]
    public void SchemaCommand_只接受无参数和两个精确模式(string[] args, string expectedMode)
    {
        var command = SchemaCommand.Parse(args);

        Assert.Equal(expectedMode, command.Mode.ToString());
    }

    [Theory]
    [MemberData(nameof(InvalidCommands))]
    public void SchemaCommand_未知或重复参数必须拒绝(string[] args)
    {
        var command = SchemaCommand.Parse(args);

        Assert.Equal(SchemaCommandMode.Invalid, command.Mode);
        Assert.False(string.IsNullOrWhiteSpace(command.Error));
    }

    public static IEnumerable<object[]> ValidCommands =>
    [
        [Array.Empty<string>(), "Server"],
        [new[] { "--schema=check" }, "Check"],
        [new[] { "--schema=migrate" }, "Migrate"],
        [new[] { "--schema=sales-detail-projection-backfill" }, "SalesDetailProjectionBackfill"],
        [new[] { "--schema=sales-detail-projection-check" }, "SalesDetailProjectionCheck"],
    ];

    public static IEnumerable<object[]> InvalidCommands =>
    [
        [new[] { "--schema=CHECK" }],
        [new[] { "--Schema=migrate" }],
        [new[] { "--SCHEMA=check" }],
        [new[] { "--schema=unknown" }],
        [new[] { "--schema=check", "--schema=migrate" }],
        [new[] { "--schema=check", "--schema=check" }],
    ];

    [Fact]
    public void SchemaExitCodes_固定且可由部署脚本依赖()
    {
        var values = typeof(SchemaExitCodes)
            .GetFields(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static)
            .Where(field => field.FieldType == typeof(int) && field.IsLiteral)
            .Select(field => (int)field.GetRawConstantValue()!)
            .ToHashSet();

        Assert.Equal(6, values.Count);
        Assert.Contains(0, values);
        Assert.Contains(2, values);
        Assert.Contains(20, values);
        Assert.Contains(22, values);
        Assert.Contains(23, values);
        Assert.Contains(130, values);
    }

    [Fact]
    public void SchemaMigrationStep_必须绑定明确执行器而不是由运行时按ID猜测()
    {
        var stepExecutor = typeof(SchemaMigrationStep).GetProperty("ApplyAsync");
        var runtimeMethods = typeof(ISchemaMigrationRuntime)
            .GetMethods(BindingFlags.Instance | BindingFlags.Public)
            .Select(method => method.Name)
            .ToArray();

        Assert.NotNull(stepExecutor);
        Assert.Contains("ApplyMainBaselineAsync", runtimeMethods);
        Assert.Contains("ApplyBrowserExtensionSessionGrantAsync", runtimeMethods);
        Assert.Contains("ApplyContainerDetailQueryIndexesAsync", runtimeMethods);
        Assert.Contains("VerifyContainerDetailQueryIndexesAsync", runtimeMethods);
        Assert.Contains("ApplyProductHqSyncOutboxAsync", runtimeMethods);
        Assert.Contains("VerifyProductHqSyncOutboxAsync", runtimeMethods);
        Assert.Contains("ApplySalesDetailQueryProjectionAsync", runtimeMethods);
        Assert.Contains("VerifySalesDetailQueryProjectionAsync", runtimeMethods);
        Assert.Contains("ApplyMobileOtaRuntimeTargetsAsync", runtimeMethods);
        Assert.Contains("VerifyMobileOtaRuntimeTargetsAsync", runtimeMethods);
        Assert.Contains("ApplyLocalSupplierCategoryAsync", runtimeMethods);
        Assert.Contains("VerifyLocalSupplierCategoryAsync", runtimeMethods);
        Assert.Contains("ApplyAttendanceScheduleMealBreakAsync", runtimeMethods);
        Assert.Contains("VerifyAttendanceScheduleMealBreakAsync", runtimeMethods);
        Assert.Contains("ApplyAttendanceAvailabilityUnavailableAsync", runtimeMethods);
        Assert.Contains("VerifyAttendanceAvailabilityUnavailableAsync", runtimeMethods);
        Assert.Contains("ApplyEmployeeProfileSensitiveBirthdayAsync", runtimeMethods);
        Assert.Contains("VerifyEmployeeProfileSensitiveBirthdayAsync", runtimeMethods);
        Assert.Contains("ApplyUserPasswordChangeRequirementAsync", runtimeMethods);
        Assert.Contains("VerifyUserPasswordChangeRequirementAsync", runtimeMethods);
        Assert.Contains("ApplyEmployeeMinorComplianceAsync", runtimeMethods);
        Assert.Contains("VerifyEmployeeMinorComplianceAsync", runtimeMethods);
        Assert.Contains("ApplyUserPasswordResetCodeAsync", runtimeMethods);
        Assert.Contains("VerifyUserPasswordResetCodeAsync", runtimeMethods);
        Assert.Contains("ApplyUserPasswordResetCodeTargetEmailAsync", runtimeMethods);
        Assert.Contains("VerifyUserPasswordResetCodeTargetEmailAsync", runtimeMethods);
        Assert.Contains("ApplyMobileAndroidNativeUpdatePolicyAsync", runtimeMethods);
        Assert.Contains("VerifyMobileAndroidNativeUpdatePolicyAsync", runtimeMethods);
        Assert.Contains("ApplyStoreReceiptProfileReleaseAsync", runtimeMethods);
        Assert.Contains("VerifyStoreReceiptProfileReleaseAsync", runtimeMethods);
        Assert.Contains("ApplyAttendanceMealBreakAsync", runtimeMethods);
        Assert.Contains("VerifyAttendanceMealBreakAsync", runtimeMethods);
        Assert.Contains("ApplyStoreCashManagementAsync", runtimeMethods);
        Assert.Contains("VerifyStoreCashManagementAsync", runtimeMethods);
        Assert.Contains("ApplyStoreReceiptTermsAsync", runtimeMethods);
        Assert.Contains("VerifyStoreReceiptTermsAsync", runtimeMethods);
        Assert.Contains("ApplySeasonalCardSupplierBatchAsync", runtimeMethods);
        Assert.Contains("VerifySeasonalCardSupplierBatchAsync", runtimeMethods);
        Assert.Contains("ApplyAdvertisementOrientationAsync", runtimeMethods);
        Assert.Contains("VerifyAdvertisementOrientationAsync", runtimeMethods);
        Assert.Contains("ApplyAppNotificationAsync", runtimeMethods);
        Assert.Contains("VerifyAppNotificationAsync", runtimeMethods);
        Assert.Contains("ApplyFaceCaptureAsync", runtimeMethods);
        Assert.Contains("VerifyFaceCaptureAsync", runtimeMethods);
        Assert.Contains("ApplyFaceMatchAsync", runtimeMethods);
        Assert.Contains("VerifyFaceMatchAsync", runtimeMethods);
        Assert.Contains("ApplyStorePriceUpdateNoticeAsync", runtimeMethods);
        Assert.Contains("VerifyStorePriceUpdateNoticeAsync", runtimeMethods);
        Assert.Contains("ApplyContainerNewProductNoticeAsync", runtimeMethods);
        Assert.Contains("VerifyContainerNewProductNoticeAsync", runtimeMethods);
        Assert.Contains("ApplyAttendanceLocationSampleBatchAsync", runtimeMethods);
        Assert.Contains("VerifyAttendanceLocationSampleBatchAsync", runtimeMethods);
        Assert.Contains("ApplyFaceTrafficHourlyAsync", runtimeMethods);
        Assert.Contains("VerifyFaceTrafficHourlyAsync", runtimeMethods);
        Assert.Contains("ApplyFaceUnwelcomeAutoConfirmAsync", runtimeMethods);
        Assert.Contains("VerifyFaceUnwelcomeAutoConfirmAsync", runtimeMethods);
        Assert.Contains("ApplyFaceUnwelcomeRenewalAsync", runtimeMethods);
        Assert.Contains("VerifyFaceUnwelcomeRenewalAsync", runtimeMethods);
        Assert.Contains("ApplyFaceStoreProfileEngineAsync", runtimeMethods);
        Assert.Contains("VerifyFaceStoreProfileEngineAsync", runtimeMethods);
        Assert.Contains("ApplyDeviceAgentAsync", runtimeMethods);
        Assert.Contains("VerifyDeviceAgentAsync", runtimeMethods);
        Assert.Contains("ApplyDeviceAgentCommandAsync", runtimeMethods);
        Assert.Contains("VerifyDeviceAgentCommandAsync", runtimeMethods);
        Assert.Contains("ApplyDeviceAgentLocationAsync", runtimeMethods);
        Assert.Contains("VerifyDeviceAgentLocationAsync", runtimeMethods);
        Assert.Contains("ApplyDeviceAgentBatteryAsync", runtimeMethods);
        Assert.Contains("VerifyDeviceAgentBatteryAsync", runtimeMethods);
        Assert.Contains("ApplyDeviceAgentPhotoAsync", runtimeMethods);
        Assert.Contains("VerifyDeviceAgentPhotoAsync", runtimeMethods);
        Assert.Contains("ApplyDeviceAgentKioskOverrideAsync", runtimeMethods);
        Assert.Contains("VerifyDeviceAgentKioskOverrideAsync", runtimeMethods);
        Assert.Contains("ApplyDeviceAgentBatteryAlertAsync", runtimeMethods);
        Assert.Contains("VerifyDeviceAgentBatteryAlertAsync", runtimeMethods);
        Assert.Contains("ApplyDeviceAgentLostModeAsync", runtimeMethods);
        Assert.Contains("VerifyDeviceAgentLostModeAsync", runtimeMethods);
        Assert.Contains("ApplyAdvertisementDeviceTargetAsync", runtimeMethods);
        Assert.Contains("VerifyAdvertisementDeviceTargetAsync", runtimeMethods);
        Assert.Contains("ApplyTemporaryAccessGrantAsync", runtimeMethods);
        Assert.Contains("VerifyTemporaryAccessGrantAsync", runtimeMethods);
        Assert.Contains("ApplyPosScreenMessageAsync", runtimeMethods);
        Assert.Contains("VerifyPosScreenMessageAsync", runtimeMethods);
        Assert.Contains("ApplyChatPermissionAsync", runtimeMethods);
        Assert.Contains("VerifyChatPermissionAsync", runtimeMethods);
        Assert.Contains("ApplyPackUpdatedByAsync", runtimeMethods);
        Assert.Contains("VerifyPackUpdatedByAsync", runtimeMethods);
        Assert.Contains("ApplyAttendanceTimingRuleAsync", runtimeMethods);
        Assert.Contains("VerifyAttendanceTimingRuleAsync", runtimeMethods);
        Assert.Contains("ApplyAttendanceSevereLateAsync", runtimeMethods);
        Assert.Contains("VerifyAttendanceSevereLateAsync", runtimeMethods);
        Assert.Contains("ApplyChatCallPermissionAsync", runtimeMethods);
        Assert.Contains("VerifyChatCallPermissionAsync", runtimeMethods);
        Assert.Contains("ApplyMailAccountAsync", runtimeMethods);
        Assert.Contains("VerifyMailAccountAsync", runtimeMethods);
        Assert.Contains("ApplyMailMultiPersonalAsync", runtimeMethods);
        Assert.Contains("VerifyMailMultiPersonalAsync", runtimeMethods);
        Assert.Contains("ApplyMailStoreSharedAddressAsync", runtimeMethods);
        Assert.Contains("VerifyMailStoreSharedAddressAsync", runtimeMethods);
        Assert.Contains("ApplyAttendanceManagerOvertimeAsync", runtimeMethods);
        Assert.Contains("VerifyAttendanceManagerOvertimeAsync", runtimeMethods);
        Assert.Contains("ApplyStoreLocationAsync", runtimeMethods);
        Assert.Contains("VerifyStoreLocationAsync", runtimeMethods);
        Assert.Contains("ApplyProductCaseCodeAsync", runtimeMethods);
        Assert.Contains("VerifyProductCaseCodeAsync", runtimeMethods);
        Assert.Contains("ApplyFaceHitPhotoAlertAsync", runtimeMethods);
        Assert.Contains("VerifyFaceHitPhotoAlertAsync", runtimeMethods);
        Assert.Contains("ApplyPlanogramDisplayImageAsync", runtimeMethods);
        Assert.Contains("VerifyPlanogramDisplayImageAsync", runtimeMethods);
        Assert.Contains("ApplyAttendanceWorkTimeReviewAsync", runtimeMethods);
        Assert.Contains("VerifyAttendanceWorkTimeReviewAsync", runtimeMethods);
        Assert.Contains("ApplyEmployeeAvatarSubmissionAsync", runtimeMethods);
        Assert.Contains("VerifyEmployeeAvatarSubmissionAsync", runtimeMethods);
        Assert.Contains("ApplyPlanogramDecksAsync", runtimeMethods);
        Assert.Contains("VerifyPlanogramDecksAsync", runtimeMethods);
        Assert.Contains("ApplyAttendanceReviewStartAsync", runtimeMethods);
        Assert.Contains("VerifyAttendanceReviewStartAsync", runtimeMethods);
        Assert.Contains("ApplyStorePackingReopenPermissionAsync", runtimeMethods);
        Assert.Contains("VerifyStorePackingReopenPermissionAsync", runtimeMethods);
        Assert.Contains("ApplySeasonalCardCostPriceAsync", runtimeMethods);
        Assert.Contains("VerifySeasonalCardCostPriceAsync", runtimeMethods);
        Assert.Contains("ApplySeasonalCardTaskAsync", runtimeMethods);
        Assert.Contains("VerifySeasonalCardTaskAsync", runtimeMethods);
        Assert.Contains("ApplySeasonalCardTaskSupplierStoreAsync", runtimeMethods);
        Assert.Contains("VerifySeasonalCardTaskSupplierStoreAsync", runtimeMethods);
        Assert.Contains("ApplyPosBalloonInflationItemAsync", runtimeMethods);
        Assert.Contains("VerifyPosBalloonInflationItemAsync", runtimeMethods);
        Assert.Contains("ApplyWpfUpdateRuleAsync", runtimeMethods);
        Assert.Contains("VerifyWpfUpdateRuleAsync", runtimeMethods);
        Assert.Contains("ApplyStoreInventoryAsync", runtimeMethods);
        Assert.Contains("VerifyStoreInventoryAsync", runtimeMethods);
        Assert.Contains("ApplyStoreStocktakeAsync", runtimeMethods);
        Assert.Contains("VerifyStoreStocktakeAsync", runtimeMethods);
        Assert.Contains("ApplyStoreReorderAsync", runtimeMethods);
        Assert.Contains("VerifyStoreReorderAsync", runtimeMethods);
        Assert.Contains("ApplyStoreAllocationAsync", runtimeMethods);
        Assert.Contains("VerifyStoreAllocationAsync", runtimeMethods);
        Assert.Contains("ApplyAppPushAsync", runtimeMethods);
        Assert.Contains("VerifyAppPushAsync", runtimeMethods);
        Assert.Contains("ApplyUserLoginRestrictionAsync", runtimeMethods);
        Assert.Contains("VerifyUserLoginRestrictionAsync", runtimeMethods);
        Assert.Contains("ApplyStorePriceUpdateSettingAsync", runtimeMethods);
        Assert.Contains("VerifyStorePriceUpdateSettingAsync", runtimeMethods);
        Assert.Contains("ApplyUserNamePartsAsync", runtimeMethods);
        Assert.Contains("VerifyUserNamePartsAsync", runtimeMethods);
        Assert.Contains("ApplyWarehouseOrderReturnFieldsAsync", runtimeMethods);
        Assert.Contains("VerifyWarehouseOrderReturnFieldsAsync", runtimeMethods);
        Assert.Contains("ApplySupplierPreorderAsync", runtimeMethods);
        Assert.Contains("VerifySupplierPreorderAsync", runtimeMethods);
        Assert.Contains("ApplySupplierPreorderHistoryAsync", runtimeMethods);
        Assert.Contains("VerifySupplierPreorderHistoryAsync", runtimeMethods);
        Assert.Contains("ApplySupplierPreorderItemImageAsync", runtimeMethods);
        Assert.Contains("VerifySupplierPreorderItemImageAsync", runtimeMethods);
        Assert.Contains("ApplySupplierPreorderRevisionAsync", runtimeMethods);
        Assert.Contains("VerifySupplierPreorderRevisionAsync", runtimeMethods);
        Assert.Contains("ApplyStorePosApiEntryAsync", runtimeMethods);
        Assert.Contains("VerifyStorePosApiEntryAsync", runtimeMethods);
        Assert.Contains("ApplyHelpFaqAsync", runtimeMethods);
        Assert.Contains("VerifyHelpFaqAsync", runtimeMethods);
        Assert.Contains("ApplyAttendanceReviewAutoClockOutAsync", runtimeMethods);
        Assert.Contains("VerifyAttendanceReviewAutoClockOutAsync", runtimeMethods);
        Assert.Contains("ApplyAttendancePayrollLeaveAsync", runtimeMethods);
        Assert.Contains("VerifyAttendancePayrollLeaveAsync", runtimeMethods);
        Assert.Contains("ApplyRoleLevelAsync", runtimeMethods);
        Assert.Contains("VerifyRoleLevelAsync", runtimeMethods);
        Assert.Contains("ApplyPosApiEntryUsageAsync", runtimeMethods);
        Assert.Contains("VerifyPosApiEntryUsageAsync", runtimeMethods);
        Assert.Contains("ApplyMainApiEntryUsageAsync", runtimeMethods);
        Assert.Contains("VerifyMainApiEntryUsageAsync", runtimeMethods);
        Assert.Contains("ApplyMyobConnectionAsync", runtimeMethods);
        Assert.Contains("VerifyMyobConnectionAsync", runtimeMethods);
        Assert.Contains("ApplyMyobEmployeeBindingAsync", runtimeMethods);
        Assert.Contains("VerifyMyobEmployeeBindingAsync", runtimeMethods);
        Assert.Contains("ApplyMyobPayCategoryAsync", runtimeMethods);
        Assert.Contains("VerifyMyobPayCategoryAsync", runtimeMethods);
        Assert.Contains("ApplyMyobEmployeeSyncBatchAsync", runtimeMethods);
        Assert.Contains("VerifyMyobEmployeeSyncBatchAsync", runtimeMethods);
        Assert.Contains("ApplyMyobPayCategoryCasualAsync", runtimeMethods);
        Assert.Contains("VerifyMyobPayCategoryCasualAsync", runtimeMethods);
        Assert.Contains("ApplyMyobPayslipAsync", runtimeMethods);
        Assert.Contains("VerifyMyobPayslipAsync", runtimeMethods);
        Assert.Contains("ApplyUserPreferenceAsync", runtimeMethods);
        Assert.Contains("VerifyUserPreferenceAsync", runtimeMethods);
        Assert.Contains("ApplyMyobPayslipExportAsync", runtimeMethods);
        Assert.Contains("VerifyMyobPayslipExportAsync", runtimeMethods);
        Assert.Contains("ApplyMyobTimesheetPushAsync", runtimeMethods);
        Assert.Contains("VerifyMyobTimesheetPushAsync", runtimeMethods);
        Assert.Contains("ApplyMyobPayCategoryPublicHolidayAsync", runtimeMethods);
        Assert.Contains("VerifyMyobPayCategoryPublicHolidayAsync", runtimeMethods);
        Assert.Contains("ApplySmsSendLogAsync", runtimeMethods);
        Assert.Contains("VerifySmsSendLogAsync", runtimeMethods);
        Assert.Contains("ApplyAttendanceSettingsSingleActiveAsync", runtimeMethods);
        Assert.Contains("VerifyAttendanceSettingsSingleActiveAsync", runtimeMethods);
        Assert.Contains("ApplyPosReceiptShareLinkAsync", runtimeMethods);
        Assert.Contains("VerifyPosReceiptShareLinkAsync", runtimeMethods);
        Assert.Contains("ApplyPlanogramAsync", runtimeMethods);
        Assert.Contains("VerifyPlanogramAsync", runtimeMethods);
        Assert.Contains("ApplyStaffNotificationAsync", runtimeMethods);
        Assert.Contains("VerifyStaffNotificationAsync", runtimeMethods);
        Assert.Contains("ApplyStaffNotificationSmsSenderAsync", runtimeMethods);
        Assert.Contains("VerifyStaffNotificationSmsSenderAsync", runtimeMethods);
        Assert.Contains("ApplySupplierPreorderHqAdjustAsync", runtimeMethods);
        Assert.Contains("VerifySupplierPreorderHqAdjustAsync", runtimeMethods);
        Assert.Contains("ApplyStoreSpecialProductCategoryAsync", runtimeMethods);
        Assert.Contains("VerifyStoreSpecialProductCategoryAsync", runtimeMethods);
        Assert.Contains("ApplyPosCashMovementPermissionAsync", runtimeMethods);
        Assert.Contains("VerifyPosCashMovementPermissionAsync", runtimeMethods);
        Assert.Contains("ApplyScanPackingAsync", runtimeMethods);
        Assert.Contains("VerifyScanPackingAsync", runtimeMethods);
        Assert.Contains("ApplyPickRecordCartonAsync", runtimeMethods);
        Assert.Contains("VerifyPickRecordCartonAsync", runtimeMethods);
        Assert.Contains("ApplyPosSettingsAsync", runtimeMethods);
        Assert.Contains("VerifyPosSettingsAsync", runtimeMethods);
        Assert.Contains("ApplyPackBlankCartonsAsync", runtimeMethods);
        Assert.Contains("VerifyPackBlankCartonsAsync", runtimeMethods);
        Assert.Contains("ApplyMyobPayslipSnapshotAsync", runtimeMethods);
        Assert.Contains("VerifyMyobPayslipSnapshotAsync", runtimeMethods);
        Assert.Contains("ApplyEmployeeProfileHireDateAsync", runtimeMethods);
        Assert.Contains("VerifyEmployeeProfileHireDateAsync", runtimeMethods);
        Assert.Contains("ApplyPosIpadOtaAssignmentAsync", runtimeMethods);
        Assert.Contains("VerifyPosIpadOtaAssignmentAsync", runtimeMethods);
        Assert.Contains("ApplyAttendancePayCashOverrideAsync", runtimeMethods);
        Assert.Contains("VerifyAttendancePayCashOverrideAsync", runtimeMethods);
        Assert.Contains("ApplyPosmBaselineAsync", runtimeMethods);
        Assert.Contains("ApplyMobileDeviceActivationAsync", runtimeMethods);
        Assert.Contains("ApplyLinklyMultiTerminalAsync", runtimeMethods);
        Assert.Contains("VerifyMobileDeviceActivationSchemaAsync", runtimeMethods);
        Assert.Contains("VerifyLinklyMultiTerminalSchemaAsync", runtimeMethods);
        Assert.Contains("ApplyLegacyEmployeeLogRiskAsync", runtimeMethods);
        Assert.Contains("VerifyLegacyEmployeeLogRiskAsync", runtimeMethods);
        Assert.Contains("ApplyPosOperationAuditRiskAsync", runtimeMethods);
        Assert.Contains("VerifyPosOperationAuditRiskAsync", runtimeMethods);
        Assert.Contains("ApplyPosDeviceApiEntryAsync", runtimeMethods);
        Assert.Contains("VerifyPosDeviceApiEntryAsync", runtimeMethods);
        Assert.Contains("ValidatePrerequisitesAsync", runtimeMethods);
        Assert.DoesNotContain("ApplyMigrationAsync", runtimeMethods);
    }

    [Fact]
    public void PosmMigrationSteps_必须包含独立Linkly多终端迁移()
    {
        Assert.Contains(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step =>
                step.MigrationId.Contains(
                    "linkly-multi-terminal",
                    StringComparison.OrdinalIgnoreCase
                )
                && step.MigrationId != SchemaMigrationCoordinator.PosmMigrationId
        );
    }

    [Fact]
    public void DeviceActivation主键签名_必须固定为Clustered主键()
    {
        var sourcePath = Path.Combine(
            FindRepoRoot(),
            "services/backend/BlazorApp.Shared/Models/POSM/DeviceActivationCodeGrant.cs"
        );
        var source = File.ReadAllText(sourcePath);

        Assert.Contains("indexInfo.[type] = 1", source, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Coordinator_迁移账本和SQL_Server会话锁保持固定契约()
    {
        var coordinatorSource = await ReadCoordinatorSourceAsync();
        var runtimeSource = await ReadRuntimeSourceAsync();
        var storeSource = await ReadStoreSourceAsync();
        var linklyApply = ExtractMethod(runtimeSource, "ApplyLinklyMultiTerminalAsync");

        Assert.Contains("HBWebSchemaMigrationHistory", runtimeSource, StringComparison.Ordinal);
        Assert.Contains("HBWebPosmSchemaMigrationHistory", runtimeSource, StringComparison.Ordinal);
        Assert.Contains("MigrationId", storeSource, StringComparison.Ordinal);
        Assert.Contains("AppliedAtUtc", storeSource, StringComparison.Ordinal);
        Assert.Contains("ApplicationVersion", storeSource, StringComparison.Ordinal);

        // lock 必须独立连接、session-owned 且不等待，避免常规启动占用 schema 锁。
        Assert.Contains("sp_getapplock", storeSource, StringComparison.Ordinal);
        Assert.Contains("@LockOwner = N'Session'", storeSource, StringComparison.Ordinal);
        Assert.Contains("@LockTimeout = 0", storeSource, StringComparison.Ordinal);
        Assert.Contains("SqlConnection", storeSource, StringComparison.Ordinal);
        Assert.Contains("SchemaExitCodes.MigrationLockUnavailable", coordinatorSource, StringComparison.Ordinal);
        Assert.True(
            IndexOfRequired(
                linklyApply,
                "PaymentTerminalSettingsSchemaMigrator.EnsureLinklyMultiTerminalAsync"
            ) < IndexOfRequired(linklyApply, "VerifyLinklyMultiTerminalSchemaAsync"),
            "Linkly v2 只能在专用 DDL 与精确签名都通过后由协调器登记。"
        );
    }

    [Fact]
    public async Task Coordinator_两个baseline维持既定顺序且成功后才登记()
    {
        var source = await ReadCoordinatorSourceAsync();
        var runtimeSource = await ReadRuntimeSourceAsync();
        var baseline = ExtractMethod(runtimeSource, "ApplyBaselineAsync");

        var mainLoginSession = IndexOfRequired(baseline, "EnsureLoginSessionSchema()");
        var mainCreateTable = IndexOfRequired(baseline, "CreateTable()");
        var mainStartup = IndexOfRequired(baseline, "StartupSchemaMigrator.EnsureAsync");
        var mainApplicationLog = IndexOfRequired(baseline, "ApplicationLogSchemaMigrator.EnsureAsync");
        var mainPerformance = IndexOfRequired(baseline, "PerformanceBaselineSchemaMigrator.EnsureAsync");
        Assert.True(
            mainLoginSession < mainCreateTable
                && mainCreateTable < mainStartup
                && mainStartup < mainApplicationLog
                && mainApplicationLog < mainPerformance,
            "主库 baseline 必须依次执行 LoginSession、CreateTable、Startup、ApplicationLog 和 Performance 迁移。"
        );
        Assert.Contains("database.Aop.OnError", runtimeSource, StringComparison.Ordinal);
        Assert.Contains("SchemaBaselineSqlFailureException", runtimeSource, StringComparison.Ordinal);
        Assert.Contains("Console.SetOut(TextWriter.Null)", runtimeSource, StringComparison.Ordinal);
        Assert.Contains("Console.SetError(TextWriter.Null)", runtimeSource, StringComparison.Ordinal);

        var installment = IndexOfRequired(baseline, "EnsurePosmAsync");
        var paymentTerminal = IndexOfRequired(baseline, "PaymentTerminalSettingsSchemaMigrator.EnsureAsync");
        var deviceRuntime = IndexOfRequired(baseline, "DeviceRuntimeStatusSchemaMigrator.EnsureAsync");
        var emergencyGrant = IndexOfRequired(baseline, "EmergencyLoginGrantSchemaMigrator.EnsureAsync");
        var emergencyKey = IndexOfRequired(baseline, "EmergencyLoginKeySchemaMigrator.EnsureAsync");
        Assert.True(
            installment < paymentTerminal
                && paymentTerminal < deviceRuntime
                && deviceRuntime < emergencyGrant
                && emergencyGrant < emergencyKey,
            "POSM baseline 必须沿用分期订单、终端设置、设备状态、紧急 Grant、紧急 Key 的顺序。"
        );

        Assert.True(
            IndexOfRequired(source, "RecordAppliedAsync")
                > IndexOfRequired(source, "await migration.ApplyAsync(_runtime, cancellationToken)"),
            "任一 baseline 失败不得提前写迁移账本；登记必须在对应 baseline 成功之后。"
        );

        var migrateMethod = ExtractMethod(source, "MigrateAsync");
        Assert.True(
            IndexOfRequired(migrateMethod, "MigrateMainAsync")
                < IndexOfRequired(migrateMethod, "MigratePosmAsync"),
            "主库成功登记后才开始 POSM；POSM 失败重跑时必须保留并跳过主库记录。"
        );
    }

    [Fact]
    public async Task Coordinator_已应用跳过并支持主库成功后仅重跑POSM()
    {
        var source = await ReadCoordinatorSourceAsync();
        var runMigration = ExtractMethod(source, "RunMigrationAsync");

        Assert.Contains("migrationSession.IsAppliedAsync", runMigration, StringComparison.Ordinal);
        Assert.Contains("SCHEMA_MIGRATION_ALREADY_APPLIED", runMigration, StringComparison.Ordinal);
        Assert.Contains("migration.ApplyAsync", runMigration, StringComparison.Ordinal);
        Assert.Contains("migrationSession.RecordAppliedAsync", runMigration, StringComparison.Ordinal);

        Assert.True(
            IndexOfRequired(runMigration, "SCHEMA_MIGRATION_ALREADY_APPLIED")
                < IndexOfRequired(runMigration, "migration.ApplyAsync"),
            "已有 migration ID 时必须先返回，不能再次执行 baseline。"
        );
        Assert.True(
            IndexOfRequired(source, "MigrateMainAsync")
                < IndexOfRequired(source, "MigratePosmAsync"),
            "主库完成并登记后，POSM 失败重跑必须能跳过主库并继续 POSM。"
        );
    }

    [Fact]
    public async Task MigrateAsync_可追加迁移步骤必须按声明顺序独立记账()
    {
        const string appendedMigrationId = "20260828.002-main-appendable-contract";
        var runtime = new FakeSchemaMigrationRuntime();
        var coordinator = new SchemaMigrationCoordinator(
            runtime,
            NullLogger<SchemaMigrationCoordinator>.Instance,
            [
                new SchemaMigrationStep(
                    SchemaMigrationCoordinator.MainMigrationId,
                    static (migrationRuntime, cancellationToken) =>
                        migrationRuntime.ApplyMainBaselineAsync(cancellationToken)
                ),
                new SchemaMigrationStep(
                    appendedMigrationId,
                    (migrationRuntime, cancellationToken) =>
                        ((FakeSchemaMigrationRuntime)migrationRuntime).ApplyMainAppendAsync(
                            appendedMigrationId,
                            cancellationToken
                        )
                ),
            ],
            [
                new SchemaMigrationStep(
                    SchemaMigrationCoordinator.PosmMigrationId,
                    static (migrationRuntime, cancellationToken) =>
                        migrationRuntime.ApplyPosmBaselineAsync(cancellationToken)
                ),
            ]
        );

        var result = await coordinator.MigrateAsync(CancellationToken.None);

        Assert.True(result.Success);
        Assert.True(
            runtime.Events.IndexOf($"Apply:Main:{SchemaMigrationCoordinator.MainMigrationId}")
                < runtime.Events.IndexOf($"Apply:Main:{appendedMigrationId}")
        );
        Assert.True(
            runtime.Events.IndexOf($"Record:Main:{SchemaMigrationCoordinator.MainMigrationId}")
                < runtime.Events.IndexOf($"Record:Main:{appendedMigrationId}")
        );
        Assert.Equal(1, runtime.Events.Count(entry => entry == "Acquire:Main"));
    }

    [Fact]
    public void Coordinator_迁移ID长度上限160字符可用()
    {
        var migrationId = new string('m', 160);

        var exception = Record.Exception(() =>
            new SchemaMigrationCoordinator(
                new FakeSchemaMigrationRuntime(),
                NullLogger<SchemaMigrationCoordinator>.Instance,
                [new SchemaMigrationStep(migrationId, static (_, _) => Task.CompletedTask)],
                SchemaMigrationCoordinator.PosmMigrationSteps
            )
        );

        Assert.Null(exception);
    }

    [Fact]
    public void Coordinator_迁移ID超过160字符且仅尾部不同时均在数据库IO前拒绝()
    {
        var sharedPrefix = new string('m', 160);
        var runtime = new FakeSchemaMigrationRuntime();

        var exception = Assert.Throws<ArgumentException>(() =>
            new SchemaMigrationCoordinator(
                runtime,
                NullLogger<SchemaMigrationCoordinator>.Instance,
                [
                    new SchemaMigrationStep(
                        $"{sharedPrefix}a",
                        static (_, _) => Task.CompletedTask
                    ),
                    new SchemaMigrationStep(
                        $"{sharedPrefix}b",
                        static (_, _) => Task.CompletedTask
                    ),
                ],
                SchemaMigrationCoordinator.PosmMigrationSteps
            )
        );

        Assert.Contains("160", exception.Message, StringComparison.Ordinal);
        Assert.Empty(runtime.Events);
    }

    [Fact]
    public async Task Coordinator_Check只做账本与精确签名门禁且不执行迁移器()
    {
        var source = await ReadCoordinatorSourceAsync();
        var checkMethod = ExtractMethod(source, "CheckCoreAsync");
        var runtimeSource = await ReadRuntimeSourceAsync();

        Assert.Contains("CheckLedgerAsync", checkMethod, StringComparison.Ordinal);
        Assert.Contains("VerifyContainerDetailQueryIndexesAsync", checkMethod, StringComparison.Ordinal);
        Assert.Contains("VerifyProductHqSyncOutboxAsync", checkMethod, StringComparison.Ordinal);
        Assert.Contains("VerifyDeviceActivationSchemaAsync", checkMethod, StringComparison.Ordinal);
        Assert.Contains("VerifyMobileDeviceActivationSchemaAsync", checkMethod, StringComparison.Ordinal);
        Assert.Contains("VerifyLinklyMultiTerminalSchemaAsync", checkMethod, StringComparison.Ordinal);
        Assert.DoesNotContain("CreateTable", checkMethod, StringComparison.Ordinal);
        Assert.DoesNotContain("StartupSchemaMigrator", checkMethod, StringComparison.Ordinal);
        Assert.DoesNotContain("PaymentTerminalSettingsSchemaMigrator", checkMethod, StringComparison.Ordinal);
        Assert.DoesNotContain("DeviceRuntimeStatusSchemaMigrator", checkMethod, StringComparison.Ordinal);
        Assert.DoesNotContain("EmergencyLogin", checkMethod, StringComparison.Ordinal);
        Assert.DoesNotContain("sp_getapplock", checkMethod, StringComparison.Ordinal);

        // 两个账本查询 + 已登记迁移的精确签名 VerifySql，启动门禁不能重新扫描/写入 schema。
        Assert.Equal(2, CountOccurrences(checkMethod, "CheckLedgerAsync"));
        Assert.Equal(1, CountOccurrences(checkMethod, "VerifyContainerDetailQueryIndexesAsync"));
        Assert.Equal(1, CountOccurrences(checkMethod, "VerifyProductHqSyncOutboxAsync"));
        Assert.Equal(1, CountOccurrences(checkMethod, "VerifyDeviceActivationSchemaAsync"));
        Assert.Equal(1, CountOccurrences(checkMethod, "VerifyMobileDeviceActivationSchemaAsync"));
        Assert.Equal(1, CountOccurrences(checkMethod, "VerifyLinklyMultiTerminalSchemaAsync"));
        Assert.Equal(1, CountOccurrences(checkMethod, "VerifyLocalSupplierCategoryAsync"));
        Assert.Equal(1, CountOccurrences(checkMethod, "VerifyHelpFaqAsync"));
        Assert.Equal(1, CountOccurrences(checkMethod, "VerifyAttendanceLocationSampleBatchAsync"));
        Assert.Equal(1, CountOccurrences(checkMethod, "VerifyLegacyEmployeeLogRiskAsync"));
        Assert.Equal(1, CountOccurrences(checkMethod, "VerifyPosOperationAuditRiskAsync"));
        Assert.Contains("PosOperationAuditRiskSchema.VerifySql", runtimeSource, StringComparison.Ordinal);
        Assert.Contains(
            "exception.Number is >= 51970 and <= 51989",
            runtimeSource,
            StringComparison.Ordinal
        );
        Assert.Contains("LegacyEmployeeLogRiskSchema.VerifySql", runtimeSource, StringComparison.Ordinal);
        Assert.Contains(
            "exception.Number is >= 51950 and <= 51969",
            runtimeSource,
            StringComparison.Ordinal
        );
        Assert.Contains("LocalSupplierCategorySchema.VerifySql", runtimeSource, StringComparison.Ordinal);
        Assert.Contains(
            "exception.Number is >= 51930 and <= 51939",
            runtimeSource,
            StringComparison.Ordinal
        );
        Assert.Contains("HelpFaqSchema.VerifySql", runtimeSource, StringComparison.Ordinal);
        Assert.Contains(
            "exception.Number is >= 54200 and <= 54209",
            runtimeSource,
            StringComparison.Ordinal
        );
        Assert.Contains("AttendanceLocationSampleBatchSchema.VerifySql", runtimeSource, StringComparison.Ordinal);
        Assert.Contains(
            "exception.Number is >= 52900 and <= 52909",
            runtimeSource,
            StringComparison.Ordinal
        );
        Assert.Contains("DeviceActivationCodeSchema.VerifySql", runtimeSource, StringComparison.Ordinal);
        Assert.Contains("MobileDeviceActivationSchema.VerifySql", runtimeSource, StringComparison.Ordinal);
        Assert.Contains(
            "ProductHqSyncOutboxSchemaMigrator.SqlServerVerifySql",
            runtimeSource,
            StringComparison.Ordinal
        );
        Assert.Contains(
            "PaymentTerminalSettingsSchemaMigrator.LinklyMultiTerminalVerifySql",
            runtimeSource,
            StringComparison.Ordinal
        );
        Assert.Contains(
            "exception.Number is >= 51071 and <= 51081",
            runtimeSource,
            StringComparison.Ordinal
        );
        Assert.Contains(
            "exception.Number is >= 51600 and <= 51616",
            runtimeSource,
            StringComparison.Ordinal
        );
    }

    [Fact]
    public async Task MigrateAsync_两个账本已应用时跳过baseline和登记()
    {
        var runtime = new FakeSchemaMigrationRuntime();
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.MainMigrationId);
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.BrowserExtensionSessionGrantMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.ContainerDetailQueryIndexesMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.ContainerDetailCollaborationMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.ProductHqSyncOutboxMigrationId
        );
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.PricingCurveMigrationId);
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.SalesDetailQueryProjectionMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.SalesDetailQueryMappingUseMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.MobileOtaRuntimeTargetsMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.SalesDetailQueryMonthlyMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.LocalSupplierCategoryMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.CompactBoardMonthlyMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.WarehouseOrderPickingMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.WarehouseOrderPickStockoutMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.WarehouseOrderPickAssignmentMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.AttendanceScheduleMealBreakMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.AttendanceAvailabilityUnavailableMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.EmployeeProfileSensitiveBirthdayMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.UserPasswordChangeRequirementMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.EmployeeMinorComplianceMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.UserPasswordResetCodeMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.UserPasswordResetCodeTargetEmailMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.MobileAndroidNativeUpdatePolicyMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.StoreReceiptProfileReleaseMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.AttendanceMealBreakMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.StoreCashManagementMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.StoreReceiptTermsMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.SeasonalCardSupplierBatchMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.AdvertisementOrientationMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.AppNotificationMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.FaceCaptureMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.FaceMatchMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.StorePriceUpdateNoticeMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.ContainerNewProductNoticeMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.AttendanceLocationSampleBatchMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.FaceTrafficHourlyMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.FaceUnwelcomeAutoConfirmMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.AppPushMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.UserLoginRestrictionMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.StorePriceUpdateSettingMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.UserNamePartsMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.WarehouseOrderReturnFieldsMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.SupplierPreorderMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.SupplierPreorderHistoryMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.SupplierPreorderItemImageMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.SupplierPreorderRevisionMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.StorePosApiEntryMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.HelpFaqMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.AttendanceReviewAutoClockOutMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.AttendancePayrollLeaveMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.RoleLevelMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.PosApiEntryUsageMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.MainApiEntryUsageMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.MyobConnectionMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.MyobEmployeeBindingMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.MyobPayCategoryMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.MyobEmployeeSyncBatchMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.MyobPayCategoryCasualMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.MyobPayslipMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.UserPreferenceMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.MyobPayslipExportMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.MyobTimesheetPushMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.MyobPayCategoryPublicHolidayMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.SmsSendLogMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.AttendanceSettingsSingleActiveMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.PosReceiptShareLinkMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.PlanogramMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.StaffNotificationMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.StaffNotificationSmsSenderMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.SupplierPreorderHqAdjustMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.StoreSpecialProductCategoryMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.PosCashMovementPermissionMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.ScanPackingMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.PickRecordCartonMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.PosSettingsMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.PackBlankCartonsMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.MyobPayslipSnapshotMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.EmployeeProfileHireDateMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.PosIpadOtaAssignmentMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.AttendancePayCashOverrideMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.AttendanceOvertimeThresholdMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.AttendanceNoShowApprovalMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.PosIpadOtaPlatformMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.AndroidNativeUpdatePolicyScopeMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.FaceUnwelcomeRenewalMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.FaceStoreProfileEngineMigrationId
        );
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.DeviceAgentMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.DeviceAgentCommandMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.DeviceAgentLocationMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.DeviceAgentBatteryMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.DeviceAgentPhotoMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.DeviceAgentKioskOverrideMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.DeviceAgentBatteryAlertMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.DeviceAgentLostModeMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.AdvertisementDeviceTargetMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.TemporaryAccessGrantMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.PosScreenMessageMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.ChatPermissionMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.PackUpdatedByMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.AttendanceTimingRuleMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.AttendanceSevereLateMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.ChatCallPermissionMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.MailAccountMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.MailMultiPersonalMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.MailStoreSharedAddressMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.AttendanceManagerOvertimeMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.StoreLocationMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.ProductCaseCodeMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.FaceHitPhotoAlertMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.PlanogramDisplayImageMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.AttendanceWorkTimeReviewMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.EmployeeAvatarSubmissionMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.PlanogramDecksMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.AttendanceReviewStartMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.StorePackingReopenPermissionMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.SeasonalCardCostPriceMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.SeasonalCardTaskMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.SeasonalCardTaskSupplierStoreMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.PosBalloonInflationItemMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.WpfUpdateRuleMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.StoreInventoryMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.StoreStocktakeMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.StoreReorderMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.StoreAllocationMigrationId);
        runtime.MarkApplied(SchemaDatabase.Posm, SchemaMigrationCoordinator.PosmMigrationId);
        runtime.MarkApplied(
            SchemaDatabase.Posm,
            SchemaMigrationCoordinator.MobileDeviceActivationMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Posm,
            SchemaMigrationCoordinator.LinklyMultiTerminalMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Posm,
            SchemaMigrationCoordinator.LegacyEmployeeLogRiskMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Posm,
            SchemaMigrationCoordinator.PosOperationAuditRiskMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Posm,
            SchemaMigrationCoordinator.PosDeviceApiEntryMigrationId
        );
        var coordinator = CreateCoordinator(runtime);

        var result = await coordinator.MigrateAsync(CancellationToken.None);

        Assert.True(result.Success);
        Assert.Equal(SchemaExitCodes.Success, result.ExitCode);
        Assert.DoesNotContain(runtime.Events, entry => entry.StartsWith("Apply:", StringComparison.Ordinal));
        Assert.DoesNotContain(runtime.Events, entry => entry.StartsWith("Record:", StringComparison.Ordinal));
        Assert.Equal(2, runtime.Events.Count(entry => entry.StartsWith("Acquire:", StringComparison.Ordinal)));
    }

    [Fact]
    public async Task MigrateAsync_旧投影已登记_仍执行并登记映射证明迁移()
    {
        var runtime = new FakeSchemaMigrationRuntime();
        foreach (var step in SchemaMigrationCoordinator.MainMigrationSteps
                     .Where(step => step.MigrationId != SchemaMigrationCoordinator.SalesDetailQueryMappingUseMigrationId))
            runtime.MarkApplied(SchemaDatabase.Main, step.MigrationId);
        foreach (var step in SchemaMigrationCoordinator.PosmMigrationSteps)
            runtime.MarkApplied(SchemaDatabase.Posm, step.MigrationId);

        var result = await CreateCoordinator(runtime).MigrateAsync(CancellationToken.None);

        Assert.True(result.Success);
        Assert.Contains(
            $"Apply:Main:{SchemaMigrationCoordinator.SalesDetailQueryMappingUseMigrationId}",
            runtime.Events);
        Assert.Contains(
            $"Record:Main:{SchemaMigrationCoordinator.SalesDetailQueryMappingUseMigrationId}",
            runtime.Events);
    }

    [Fact]
    public async Task MigrateAsync_旧主库Baseline已应用_仍执行并记账浏览器扩展Grant迁移()
    {
        var runtime = new FakeSchemaMigrationRuntime();
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.MainMigrationId);
        runtime.MarkApplied(SchemaDatabase.Posm, SchemaMigrationCoordinator.PosmMigrationId);
        runtime.MarkApplied(
            SchemaDatabase.Posm,
            SchemaMigrationCoordinator.MobileDeviceActivationMigrationId
        );

        var result = await CreateCoordinator(runtime).MigrateAsync(CancellationToken.None);

        Assert.True(result.Success);
        Assert.DoesNotContain(
            $"Apply:Main:{SchemaMigrationCoordinator.MainMigrationId}",
            runtime.Events
        );
        Assert.Contains(
            $"Apply:Main:{SchemaMigrationCoordinator.BrowserExtensionSessionGrantMigrationId}",
            runtime.Events
        );
        Assert.Contains(
            $"Record:Main:{SchemaMigrationCoordinator.BrowserExtensionSessionGrantMigrationId}",
            runtime.Events
        );
    }

    [Fact]
    public async Task MigrateAsync_所有既有主库步骤已记账_仍执行并记账货柜协作迁移()
    {
        var runtime = new FakeSchemaMigrationRuntime();
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.MainMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.BrowserExtensionSessionGrantMigrationId);
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.ContainerDetailQueryIndexesMigrationId);
        runtime.MarkApplied(SchemaDatabase.Posm, SchemaMigrationCoordinator.PosmMigrationId);
        runtime.MarkApplied(SchemaDatabase.Posm, SchemaMigrationCoordinator.MobileDeviceActivationMigrationId);

        var result = await CreateCoordinator(runtime).MigrateAsync(CancellationToken.None);

        Assert.True(result.Success);
        Assert.Contains($"Apply:Main:{SchemaMigrationCoordinator.ContainerDetailCollaborationMigrationId}", runtime.Events);
        Assert.Contains($"Record:Main:{SchemaMigrationCoordinator.ContainerDetailCollaborationMigrationId}", runtime.Events);
    }

    [Fact]
    public async Task MigrateAsync_所有既有主库步骤已记账_仍执行并记账ProductHqOutbox迁移()
    {
        var runtime = new FakeSchemaMigrationRuntime();
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.MainMigrationId);
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.BrowserExtensionSessionGrantMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.ContainerDetailQueryIndexesMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.ContainerDetailCollaborationMigrationId
        );
        runtime.MarkApplied(SchemaDatabase.Posm, SchemaMigrationCoordinator.PosmMigrationId);
        runtime.MarkApplied(
            SchemaDatabase.Posm,
            SchemaMigrationCoordinator.MobileDeviceActivationMigrationId
        );

        var result = await CreateCoordinator(runtime).MigrateAsync(CancellationToken.None);

        Assert.True(result.Success);
        Assert.Contains(
            $"Apply:Main:{SchemaMigrationCoordinator.ProductHqSyncOutboxMigrationId}",
            runtime.Events
        );
        Assert.Contains(
            $"Record:Main:{SchemaMigrationCoordinator.ProductHqSyncOutboxMigrationId}",
            runtime.Events
        );
    }

    [Fact]
    public async Task CheckAsync_协作账本已登记但签名缺失_返回稳定不兼容诊断()
    {
        var runtime = new FakeSchemaMigrationRuntime
        {
            ContainerDetailCollaborationVerifyException =
                new ContainerDetailCollaborationSchemaMismatchException(),
        };
        foreach (var step in SchemaMigrationCoordinator.MainMigrationSteps)
            runtime.MarkApplied(SchemaDatabase.Main, step.MigrationId);
        foreach (var step in SchemaMigrationCoordinator.PosmMigrationSteps)
            runtime.MarkApplied(SchemaDatabase.Posm, step.MigrationId);

        var result = await CreateCoordinator(runtime).CheckAsync(CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal(SchemaExitCodes.SchemaNotReady, result.ExitCode);
        Assert.Equal(SchemaDiagnosticCodes.ContainerDetailCollaborationIncompatible, result.DiagnosticCode);
        Assert.Contains("VerifyContainerDetailCollaboration", runtime.Events);
    }

    [Fact]
    public async Task MigrateAsync_旧PosmBaseline已应用_仍执行并记账Mobile设备绑定迁移()
    {
        var runtime = new FakeSchemaMigrationRuntime();
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.MainMigrationId);
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.BrowserExtensionSessionGrantMigrationId
        );
        runtime.MarkApplied(SchemaDatabase.Posm, SchemaMigrationCoordinator.PosmMigrationId);

        var result = await CreateCoordinator(runtime).MigrateAsync(CancellationToken.None);

        Assert.True(result.Success);
        Assert.DoesNotContain(
            $"Apply:Posm:{SchemaMigrationCoordinator.PosmMigrationId}",
            runtime.Events
        );
        Assert.Contains(
            $"Apply:Posm:{SchemaMigrationCoordinator.MobileDeviceActivationMigrationId}",
            runtime.Events
        );
        Assert.Contains(
            $"Record:Posm:{SchemaMigrationCoordinator.MobileDeviceActivationMigrationId}",
            runtime.Events
        );
    }

    [Fact]
    public async Task MigrateAsync_既有Posm步骤已记账_仍执行并记账Linkly多终端迁移()
    {
        var runtime = new FakeSchemaMigrationRuntime();
        foreach (var step in SchemaMigrationCoordinator.MainMigrationSteps)
        {
            runtime.MarkApplied(SchemaDatabase.Main, step.MigrationId);
        }
        runtime.MarkApplied(SchemaDatabase.Posm, SchemaMigrationCoordinator.PosmMigrationId);
        runtime.MarkApplied(
            SchemaDatabase.Posm,
            SchemaMigrationCoordinator.MobileDeviceActivationMigrationId
        );

        var result = await CreateCoordinator(runtime).MigrateAsync(CancellationToken.None);

        Assert.True(result.Success);
        Assert.DoesNotContain(
            $"Apply:Posm:{SchemaMigrationCoordinator.PosmMigrationId}",
            runtime.Events
        );
        Assert.DoesNotContain(
            $"Apply:Posm:{SchemaMigrationCoordinator.MobileDeviceActivationMigrationId}",
            runtime.Events
        );
        Assert.Contains(
            $"Apply:Posm:{SchemaMigrationCoordinator.LinklyMultiTerminalMigrationId}",
            runtime.Events
        );
        Assert.Contains(
            $"Record:Posm:{SchemaMigrationCoordinator.LinklyMultiTerminalMigrationId}",
            runtime.Events
        );
    }

    [Fact]
    public async Task MigrateAsync_Linkly签名失败不得登记新版本()
    {
        var runtime = new FakeSchemaMigrationRuntime
        {
            LinklyVerifyException = new LinklyMultiTerminalSchemaMismatchException(),
        };
        foreach (var step in SchemaMigrationCoordinator.MainMigrationSteps)
        {
            runtime.MarkApplied(SchemaDatabase.Main, step.MigrationId);
        }
        runtime.MarkApplied(SchemaDatabase.Posm, SchemaMigrationCoordinator.PosmMigrationId);
        runtime.MarkApplied(
            SchemaDatabase.Posm,
            SchemaMigrationCoordinator.MobileDeviceActivationMigrationId
        );

        var result = await CreateCoordinator(runtime).MigrateAsync(CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal(SchemaExitCodes.SchemaNotReady, result.ExitCode);
        Assert.Equal(SchemaDiagnosticCodes.LinklyMultiTerminalIncompatible, result.DiagnosticCode);
        Assert.Contains(
            $"Apply:Posm:{SchemaMigrationCoordinator.LinklyMultiTerminalMigrationId}",
            runtime.Events
        );
        Assert.Contains("VerifyLinkly", runtime.Events);
        Assert.DoesNotContain(
            $"Record:Posm:{SchemaMigrationCoordinator.LinklyMultiTerminalMigrationId}",
            runtime.Events
        );
    }

    [Fact]
    public async Task CheckAsync_Linkly账本缺失_保留PosmMissing且跳过签名门禁()
    {
        var runtime = new FakeSchemaMigrationRuntime
        {
            LinklyVerifyException = new LinklyMultiTerminalSchemaMismatchException(),
        };
        foreach (var step in SchemaMigrationCoordinator.MainMigrationSteps)
        {
            runtime.MarkApplied(SchemaDatabase.Main, step.MigrationId);
        }
        runtime.MarkApplied(SchemaDatabase.Posm, SchemaMigrationCoordinator.PosmMigrationId);
        runtime.MarkApplied(
            SchemaDatabase.Posm,
            SchemaMigrationCoordinator.MobileDeviceActivationMigrationId
        );

        var result = await CreateCoordinator(runtime).CheckAsync(CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal(SchemaExitCodes.SchemaNotReady, result.ExitCode);
        Assert.Equal(SchemaDiagnosticCodes.PosmMigrationMissing, result.DiagnosticCode);
        Assert.DoesNotContain("VerifyLinkly", runtime.Events);
    }

    [Fact]
    public async Task CheckAsync_Linkly账本已登记但签名缺失_返回稳定不兼容诊断()
    {
        var runtime = new FakeSchemaMigrationRuntime
        {
            LinklyVerifyException = new LinklyMultiTerminalSchemaMismatchException(),
        };
        foreach (var step in SchemaMigrationCoordinator.MainMigrationSteps)
        {
            runtime.MarkApplied(SchemaDatabase.Main, step.MigrationId);
        }
        foreach (var step in SchemaMigrationCoordinator.PosmMigrationSteps)
        {
            runtime.MarkApplied(SchemaDatabase.Posm, step.MigrationId);
        }

        var result = await CreateCoordinator(runtime).CheckAsync(CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal(SchemaExitCodes.SchemaNotReady, result.ExitCode);
        Assert.Equal(SchemaDiagnosticCodes.LinklyMultiTerminalIncompatible, result.DiagnosticCode);
        Assert.Contains("VerifyLinkly", runtime.Events);
    }

    [Fact]
    public async Task MigrateAsync_baseline失败不得写入该数据库账本()
    {
        var runtime = new FakeSchemaMigrationRuntime();
        runtime.ApplyFailures[SchemaDatabase.Main] = new InvalidOperationException("main failed");

        var result = await CreateCoordinator(runtime).MigrateAsync(CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal(SchemaExitCodes.DatabaseFailure, result.ExitCode);
        Assert.Contains(
            $"Apply:Main:{SchemaMigrationCoordinator.MainMigrationId}",
            runtime.Events
        );
        Assert.DoesNotContain("Record:Main:20260827.001-hbweb-baseline", runtime.Events);
        Assert.DoesNotContain(runtime.Events, entry => entry.StartsWith("Acquire:Posm", StringComparison.Ordinal));
    }

    [Fact]
    public async Task MigrateAsync_POSM中途失败后重跑只继续POSM()
    {
        var runtime = new FakeSchemaMigrationRuntime();
        runtime.ApplyFailures[SchemaDatabase.Posm] = new InvalidOperationException("posm failed");
        var coordinator = CreateCoordinator(runtime);

        var first = await coordinator.MigrateAsync(CancellationToken.None);

        Assert.Equal(SchemaExitCodes.DatabaseFailure, first.ExitCode);
        Assert.Contains("Record:Main:20260827.001-hbweb-baseline", runtime.Events);
        Assert.DoesNotContain("Record:Posm:20260827.001-hbweb-posm-baseline", runtime.Events);

        runtime.ApplyFailures.Remove(SchemaDatabase.Posm);
        runtime.Events.Clear();
        var second = await coordinator.MigrateAsync(CancellationToken.None);

        Assert.True(second.Success);
        Assert.DoesNotContain(
            $"Apply:Main:{SchemaMigrationCoordinator.MainMigrationId}",
            runtime.Events
        );
        Assert.DoesNotContain("Record:Main:20260827.001-hbweb-baseline", runtime.Events);
        Assert.Contains(
            $"Apply:Posm:{SchemaMigrationCoordinator.PosmMigrationId}",
            runtime.Events
        );
        Assert.Contains("Record:Posm:20260827.001-hbweb-posm-baseline", runtime.Events);
    }

    [Fact]
    public async Task MigrateAsync_迁移锁不可用返回23()
    {
        var runtime = new FakeSchemaMigrationRuntime
        {
            AcquireException = new SchemaMigrationLockUnavailableException(-1),
        };

        var result = await CreateCoordinator(runtime).MigrateAsync(CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal(SchemaExitCodes.MigrationLockUnavailable, result.ExitCode);
        Assert.Equal(SchemaDiagnosticCodes.MigrationLockUnavailable, result.DiagnosticCode);
    }

    [Fact]
    public async Task MigrateAsync_数据库异常返回22()
    {
        var runtime = new FakeSchemaMigrationRuntime
        {
            EnsureProvidersException = new InvalidOperationException("database unavailable"),
        };

        var result = await CreateCoordinator(runtime).MigrateAsync(CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal(SchemaExitCodes.DatabaseFailure, result.ExitCode);
        Assert.Equal(SchemaDiagnosticCodes.MigrationFailure, result.DiagnosticCode);
    }

    [Fact]
    public async Task MigrateAsync_取消返回130()
    {
        var runtime = new FakeSchemaMigrationRuntime();
        using var cancellation = new CancellationTokenSource();
        cancellation.Cancel();

        var result = await CreateCoordinator(runtime).MigrateAsync(cancellation.Token);

        Assert.False(result.Success);
        Assert.Equal(SchemaExitCodes.Cancelled, result.ExitCode);
        Assert.Equal(SchemaDiagnosticCodes.Cancelled, result.DiagnosticCode);
    }

    [Fact]
    public async Task CheckAsync_缺少查询索引账本时保留主库Missing且跳过该签名门禁()
    {
        var runtime = new FakeSchemaMigrationRuntime
        {
            ContainerDetailIndexesVerifyException =
                new ContainerDetailQueryIndexSchemaMismatchException(),
        };
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.MainMigrationId);
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.BrowserExtensionSessionGrantMigrationId
        );
        runtime.MarkApplied(SchemaDatabase.Posm, SchemaMigrationCoordinator.PosmMigrationId);
        runtime.MarkApplied(
            SchemaDatabase.Posm,
            SchemaMigrationCoordinator.MobileDeviceActivationMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Posm,
            SchemaMigrationCoordinator.LinklyMultiTerminalMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Posm,
            SchemaMigrationCoordinator.LegacyEmployeeLogRiskMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Posm,
            SchemaMigrationCoordinator.PosOperationAuditRiskMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Posm,
            SchemaMigrationCoordinator.PosDeviceApiEntryMigrationId
        );

        var result = await CreateCoordinator(runtime).CheckAsync(CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal(SchemaExitCodes.SchemaNotReady, result.ExitCode);
        Assert.Equal(SchemaDiagnosticCodes.MainMigrationMissing, result.DiagnosticCode);
        Assert.Equal(
            [
                "EnsureProviders",
                "Preflight",
                "Check:Main:20260827.001-hbweb-baseline",
                "Check:Main:20260830.001-browser-extension-session-grant",
                "Check:Main:20260902.001-container-detail-query-indexes",
                "Check:Main:20260903.001-container-detail-collaboration",
                "Check:Main:20260903.001-product-hq-sync-outbox",
                "Check:Main:20260909.001-pricing-curve",
                "Check:Main:20260909.002-sales-detail-query-projection",
                "Check:Main:20260909.003-sales-detail-query-mapping-use",
                "Check:Main:20260921.001-mobile-ota-runtime-targets",
                "Check:Main:20260922.001-sales-detail-query-monthly",
                "Check:Main:20260923.001-local-supplier-category",
                "Check:Main:20260924.001-compact-board-monthly",
                "Check:Main:20260929.001-warehouse-order-picking",
                "Check:Main:20260930.001-warehouse-order-pick-stockout",
                "Check:Main:20260930.002-warehouse-order-pick-assignment",
                "Check:Main:20261002.002-attendance-schedule-meal-break-count",
                "Check:Main:20261003.001-attendance-availability-unavailable",
                "Check:Main:20261004.001-employee-profile-sensitive-birthday",
                "Check:Main:20261004.002-user-password-change-requirement",
                "Check:Main:20261004.003-employee-minor-compliance",
                "Check:Main:20261004.004-user-password-reset-code",
                "Check:Main:20261005.001-user-password-reset-code-target-email",
                "Check:Main:20261005.002-mobile-android-native-update-policy",
                "Check:Main:20261007.001-store-receipt-profile-release",
                "Check:Main:20261007.002-attendance-meal-break",
                "Check:Main:20261008.001-store-cash-management",
                "Check:Main:20261008.002-store-receipt-terms",
                "Check:Main:20261009.001-seasonal-card-supplier-batch",
                "Check:Main:20261009.002-advertisement-orientation",
                "Check:Main:20261012.001-app-notification",
                "Check:Main:20261013.001-face-capture",
                "Check:Main:20261014.001-face-match",
                "Check:Main:20261015.001-store-price-notice",
                "Check:Main:20261015.002-container-new-product-notice",
                "Check:Main:20261015.003-attendance-location-sample-batch",
                "Check:Main:20261016.001-face-traffic-hourly",
                "Check:Main:20261016.002-face-unwelcome-auto-confirm",
                "Check:Main:20261017.001-app-push",
                "Check:Main:20261017.002-user-login-restriction",
                "Check:Main:20261017.003-store-price-update-setting",
                "Check:Main:20261018.001-user-name-parts",
                "Check:Main:20261021.001-warehouse-order-return-fields",
                "Check:Main:20261023.001-supplier-preorder",
                "Check:Main:20261023.002-supplier-preorder-history",
                "Check:Main:20261024.001-supplier-preorder-item-image",
                "Check:Main:20261024.002-supplier-preorder-revision",
                "Check:Main:20261024.003-store-pos-api-entry",
                "Check:Main:20261025.001-help-faq",
                "Check:Main:20261026.001-attendance-review-auto-clock-out",
                "Check:Main:20261026.002-attendance-payroll-leave",
                "Check:Main:20261026.003-role-level",
                "Check:Main:20261026.004-pos-api-entry-usage",
                "Check:Main:20261027.001-main-api-entry-usage",
                "Check:Main:20261027.002-myob-connection",
                "Check:Main:20261027.003-myob-employee-binding",
                "Check:Main:20261027.004-myob-pay-category",
                "Check:Main:20261029.001-myob-employee-sync-batch",
                "Check:Main:20261029.002-myob-pay-category-casual",
                "Check:Main:20261029.003-myob-payslip",
                "Check:Main:20261029.004-user-preference",
                "Check:Main:20261029.005-myob-payslip-export",
                "Check:Main:20261030.001-myob-timesheet-push",
                "Check:Main:20261030.002-myob-pay-category-public-holiday",
                "Check:Main:20261030.003-sms-send-log",
                "Check:Main:20261030.004-attendance-settings-single-active",
                "Check:Main:20261030.005-pos-receipt-share-link",
                "Check:Main:20261104.001-planogram",
                "Check:Main:20261106.001-staff-notification",
                "Check:Main:20261107.001-staff-notification-sms-sender",
                "Check:Main:20261111.001-supplier-preorder-hq-adjust",
                "Check:Main:20261111.002-store-special-product-category",
                "Check:Main:20261113.001-pos-cash-movement-permissions",
                "Check:Main:20261114.001-scan-packing",
                "Check:Main:20261114.002-pick-record-carton",
                "Check:Main:20261114.003-pos-settings",
                "Check:Main:20261115.001-pack-blank-cartons",
                "Check:Main:20261117.001-myob-payslip-snapshot",
                "Check:Main:20261118.001-employee-profile-hire-date",
                "Check:Main:20261119.001-pos-ipad-ota-assignment",
                "Check:Main:20261120.001-attendance-pay-cash-override",
                "Check:Main:20261120.002-attendance-overtime-threshold",
                "Check:Main:20261125.001-attendance-no-show-approval",
                "Check:Main:20261130.001-pos-ipad-ota-platform",
                "Check:Main:20261202.001-android-native-update-policy-scope",
                "Check:Main:20261203.001-face-unwelcome-renewal",
                "Check:Main:20261204.001-face-store-profile-engine",
                "Check:Main:20261205.001-device-agent",
                "Check:Main:20261206.001-device-agent-command",
                "Check:Main:20261206.002-device-agent-location",
                "Check:Main:20261206.003-device-agent-battery",
                "Check:Main:20261206.004-device-agent-photo",
                "Check:Main:20261206.006-device-agent-kiosk-override",
                "Check:Main:20261206.005-device-agent-battery-alert",
                "Check:Main:20261207.001-device-agent-lost-mode",
                "Check:Main:20261207.002-advertisement-device-target",
                "Check:Main:20261207.003-temporary-access-grant",
                "Check:Main:20261209.001-pos-screen-message",
                "Check:Main:20261214.001-chat-permissions",
                "Check:Main:20261215.001-pack-updated-by",
                "Check:Main:20261215.002-attendance-timing-rules",
                "Check:Main:20261215.003-attendance-severe-late",
                "Check:Main:20261216.001-chat-call-permission",
                "Check:Main:20261216.002-mail-accounts",
                "Check:Main:20261217.001-mail-multi-personal",
                "Check:Main:20261217.002-mail-store-shared-address",
                "Check:Main:20261222.001-attendance-manager-overtime",
                "Check:Main:20261222.002-store-location",
                "Check:Main:20261223.001-product-case-code",
                "Check:Main:20261224.001-face-hit-photo-alert",
                "Check:Main:20261225.001-planogram-display-image",
                "Check:Main:20261226.001-attendance-work-time-review",
                "Check:Main:20261227.001-employee-avatar-submission",
                "Check:Main:20261228.001-planogram-decks",
                "Check:Main:20261228.002-attendance-review-start",
                "Check:Main:20261230.001-store-packing-reopen-permission",
                "Check:Main:20261231.001-seasonal-card-cost-price",
                "Check:Main:20261231.002-seasonal-card-task",
                "Check:Main:20261231.003-seasonal-card-task-supplier-store",
                "Check:Main:20261231.004-pos-balloon-inflation-item",
                "Check:Main:20270101.001-wpf-update-rule",
                "Check:Main:20270101.002-store-inventory",
                "Check:Main:20270102.001-store-stocktake",
                "Check:Main:20270102.002-store-reorder",
                "Check:Main:20270102.003-store-allocation",
                "Check:Posm:20260827.001-hbweb-posm-baseline",
                "Check:Posm:20260831.001-mobile-device-activation",
                "Check:Posm:20260903.001-linkly-multi-terminal",
                "Check:Posm:20261001.001-legacy-employee-log-risk",
                "Check:Posm:20261002.001-pos-operation-audit-risk",
                "Check:Posm:20261024.004-pos-device-api-entry",
                "VerifyLinkly",
                "VerifyLegacyEmployeeLogRisk",
                "VerifyPosOperationAuditRisk",
                "Verify",
                "VerifyMobile",
            ],
            runtime.Events
        );
        Assert.DoesNotContain("VerifyContainerDetailIndexes", runtime.Events);
        Assert.DoesNotContain(runtime.Events, entry => entry.StartsWith("Acquire:", StringComparison.Ordinal));
        Assert.DoesNotContain(runtime.Events, entry => entry.StartsWith("Apply:", StringComparison.Ordinal));
        Assert.DoesNotContain(runtime.Events, entry => entry.StartsWith("Record:", StringComparison.Ordinal));
    }

    [Fact]
    public async Task CheckAsync_Mobile设备绑定签名漂移返回20()
    {
        var runtime = new FakeSchemaMigrationRuntime
        {
            MobileVerifyException = new DeviceActivationSchemaMismatchException(),
        };
        runtime.MarkApplied(SchemaDatabase.Main, SchemaMigrationCoordinator.MainMigrationId);
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.BrowserExtensionSessionGrantMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.ContainerDetailQueryIndexesMigrationId
        );
        runtime.MarkApplied(SchemaDatabase.Posm, SchemaMigrationCoordinator.PosmMigrationId);
        runtime.MarkApplied(
            SchemaDatabase.Posm,
            SchemaMigrationCoordinator.MobileDeviceActivationMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Posm,
            SchemaMigrationCoordinator.LinklyMultiTerminalMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Posm,
            SchemaMigrationCoordinator.LegacyEmployeeLogRiskMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Posm,
            SchemaMigrationCoordinator.PosOperationAuditRiskMigrationId
        );
        runtime.MarkApplied(
            SchemaDatabase.Posm,
            SchemaMigrationCoordinator.PosDeviceApiEntryMigrationId
        );

        var result = await CreateCoordinator(runtime).CheckAsync(CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal(SchemaExitCodes.SchemaNotReady, result.ExitCode);
        Assert.Equal(SchemaDiagnosticCodes.DeviceActivationIncompatible, result.DiagnosticCode);
        Assert.Contains("VerifyMobile", runtime.Events);
    }

    private static SchemaMigrationCoordinator CreateCoordinator(FakeSchemaMigrationRuntime runtime) =>
        new(runtime, NullLogger<SchemaMigrationCoordinator>.Instance);

    private static async Task<string> ReadCoordinatorSourceAsync()
    {
        var sourcePath = SchemaMigrationSourcePath("SchemaMigrationCoordinator.cs");
        Assert.True(File.Exists(sourcePath), $"缺少 schema 协调器源码: {sourcePath}");
        return await File.ReadAllTextAsync(sourcePath);
    }

    private static async Task<string> ReadStoreSourceAsync()
    {
        var sourcePath = SchemaMigrationSourcePath("SqlServerSchemaMigrationStore.cs");
        Assert.True(File.Exists(sourcePath), $"缺少 schema 存储源码: {sourcePath}");
        return await File.ReadAllTextAsync(sourcePath);
    }

    private static async Task<string> ReadRuntimeSourceAsync()
    {
        var sourcePath = SchemaMigrationSourcePath("SchemaMigrationRuntime.cs");
        Assert.True(File.Exists(sourcePath), $"缺少 schema runtime 源码: {sourcePath}");
        return await File.ReadAllTextAsync(sourcePath);
    }

    private static string SchemaMigrationSourcePath(string fileName) =>
        Path.Combine(
            FindRepoRoot(),
            "services/backend/BlazorApp.Api/Data/SchemaMigrations",
            fileName
        );

    private static int IndexOfRequired(string source, string value)
    {
        var index = source.IndexOf(value, StringComparison.Ordinal);
        Assert.True(index >= 0, $"未找到预期迁移契约: {value}");
        return index;
    }

    private static string ExtractMethod(string source, string methodName)
    {
        var match = Regex.Match(
            source,
            $@"\b(?:public|private|internal)\s+(?:async\s+)?Task(?:<[^>]+>)?\s+{Regex.Escape(methodName)}\s*\(",
            RegexOptions.CultureInvariant
        );
        Assert.True(match.Success, $"未找到方法定义: {methodName}");
        var start = match.Index;

        var openBrace = source.IndexOf('{', start);
        Assert.True(openBrace >= 0, $"无法定位方法主体: {methodName}");
        var depth = 0;
        for (var index = openBrace; index < source.Length; index++)
        {
            if (source[index] == '{')
            {
                depth++;
            }
            else if (source[index] == '}' && --depth == 0)
            {
                return source[start..(index + 1)];
            }
        }

        throw new InvalidOperationException($"方法主体未闭合: {methodName}");
    }

    private static int CountOccurrences(string source, string value)
    {
        var count = 0;
        var index = 0;
        while ((index = source.IndexOf(value, index, StringComparison.Ordinal)) >= 0)
        {
            count++;
            index += value.Length;
        }

        return count;
    }

    private static string FindRepoRoot()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory != null)
        {
            var programPath = Path.Combine(
                directory.FullName,
                "services/backend/BlazorApp.Api/Program.cs"
            );
            if (File.Exists(programPath))
            {
                return directory.FullName;
            }

            directory = directory.Parent;
        }

        throw new DirectoryNotFoundException("无法定位 hb-platform 仓库根目录");
    }

    [Fact]
    public async Task CheckAsync_定价曲线签名漂移时阻止启动且不写库()
    {
        var runtime = new FakeSchemaMigrationRuntime { PricingCurveVerifyException = new PricingCurveSchemaMismatchException() };
        foreach (var step in SchemaMigrationCoordinator.MainMigrationSteps) runtime.MarkApplied(SchemaDatabase.Main, step.MigrationId);
        foreach (var step in SchemaMigrationCoordinator.PosmMigrationSteps) runtime.MarkApplied(SchemaDatabase.Posm, step.MigrationId);
        var result = await CreateCoordinator(runtime).CheckAsync(CancellationToken.None);
        Assert.False(result.Success);
        Assert.Equal(SchemaDiagnosticCodes.PricingCurveIncompatible, result.DiagnosticCode);
        Assert.DoesNotContain(runtime.Events, e => e.StartsWith("Apply:") || e.StartsWith("Record:"));
    }

    [Fact]
    public async Task CheckAsync_销售明细投影签名漂移时阻止启动且不写库()
    {
        var runtime = new FakeSchemaMigrationRuntime
        {
            SalesDetailQueryProjectionVerifyException =
                new SalesDetailQueryProjectionSchemaMismatchException(),
        };
        foreach (var step in SchemaMigrationCoordinator.MainMigrationSteps)
            runtime.MarkApplied(SchemaDatabase.Main, step.MigrationId);
        foreach (var step in SchemaMigrationCoordinator.PosmMigrationSteps)
            runtime.MarkApplied(SchemaDatabase.Posm, step.MigrationId);

        var result = await CreateCoordinator(runtime).CheckAsync(CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal(
            SchemaDiagnosticCodes.SalesDetailQueryProjectionIncompatible,
            result.DiagnosticCode
        );
        Assert.DoesNotContain(
            runtime.Events,
            entry => entry.StartsWith("Apply:") || entry.StartsWith("Record:")
        );
    }

    [Fact]
    public async Task CheckAsync_供应商分类签名漂移时阻止启动且不写库()
    {
        var runtime = new FakeSchemaMigrationRuntime
        {
            LocalSupplierCategoryVerifyException = new LocalSupplierCategorySchemaMismatchException(),
        };
        foreach (var step in SchemaMigrationCoordinator.MainMigrationSteps)
            runtime.MarkApplied(SchemaDatabase.Main, step.MigrationId);
        foreach (var step in SchemaMigrationCoordinator.PosmMigrationSteps)
            runtime.MarkApplied(SchemaDatabase.Posm, step.MigrationId);

        var result = await CreateCoordinator(runtime).CheckAsync(CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal(SchemaExitCodes.SchemaNotReady, result.ExitCode);
        Assert.Equal(
            SchemaDiagnosticCodes.LocalSupplierCategoryIncompatible,
            result.DiagnosticCode
        );
        Assert.DoesNotContain(
            runtime.Events,
            entry => entry.StartsWith("Apply:") || entry.StartsWith("Record:")
        );
    }

    [Fact]
    public async Task CheckAsync_班中定位批量上传签名漂移时阻止启动且不写库()
    {
        var runtime = new FakeSchemaMigrationRuntime
        {
            AttendanceLocationSampleBatchVerifyException = new AttendanceLocationSampleBatchSchemaMismatchException(),
        };
        foreach (var step in SchemaMigrationCoordinator.MainMigrationSteps)
            runtime.MarkApplied(SchemaDatabase.Main, step.MigrationId);
        foreach (var step in SchemaMigrationCoordinator.PosmMigrationSteps)
            runtime.MarkApplied(SchemaDatabase.Posm, step.MigrationId);

        var result = await CreateCoordinator(runtime).CheckAsync(CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal(SchemaExitCodes.SchemaNotReady, result.ExitCode);
        Assert.Equal(
            SchemaDiagnosticCodes.AttendanceLocationSampleBatchIncompatible,
            result.DiagnosticCode
        );
        Assert.DoesNotContain(
            runtime.Events,
            entry => entry.StartsWith("Apply:") || entry.StartsWith("Record:")
        );
    }

    [Fact]
    public async Task CheckAsync_班中定位批量上传迁移未登记时优先报主库迁移缺失且不校验签名()
    {
        // 账本里缺这一步（生产尚未执行 --schema=migrate）时，门禁报「迁移缺失」而不是签名漂移，
        // 且不会去校验一个尚未迁移的表结构。
        var runtime = new FakeSchemaMigrationRuntime();
        foreach (var step in SchemaMigrationCoordinator.MainMigrationSteps.Where(step =>
                     step.MigrationId != SchemaMigrationCoordinator.AttendanceLocationSampleBatchMigrationId))
            runtime.MarkApplied(SchemaDatabase.Main, step.MigrationId);
        foreach (var step in SchemaMigrationCoordinator.PosmMigrationSteps)
            runtime.MarkApplied(SchemaDatabase.Posm, step.MigrationId);

        var result = await CreateCoordinator(runtime).CheckAsync(CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal(SchemaDiagnosticCodes.MainMigrationMissing, result.DiagnosticCode);
        Assert.DoesNotContain("VerifyAttendanceLocationSampleBatch", runtime.Events);
    }

    [Fact]
    public async Task MigrateAsync_供应商分类与看板月投影按日期追加在末尾且成功后才登记()
    {
        var runtime = new FakeSchemaMigrationRuntime();
        var coordinator = CreateCoordinator(runtime);

        // 新迁移按日期追加：供应商分类（09-23）、看板月投影（09-24）、订单拣货（09-29），再是拣货货位没货与拣货分配（09-30），
        // 然后是排班用餐次数（10-02）、可上班时间的不能上班类型（10-03）、敏感申请生日列与须改密标记表（10-04），未成年用工合规（10-04），然后是找回密码验证码表（10-04），然后是验证码表的新邮箱列（10-05），然后是 Mobile 安卓原生最低构建号策略表（10-05），然后是门店小票资料下发的两张新表（10-07），然后是考勤用餐休息的两张新表（10-07），然后是分店现金管理的六张新表（10-08），然后是门店小票资料「代金券使用说明 / 分期条款」两列（10-08）、贺卡填报供应商与批次三列（10-09）、客显广告版式三列（10-09），然后是通知平台的两张新表（10-12），然后是人脸抓拍接收的三张新表（10-13），然后是人脸比对的九张新表（10-14），然后是门店价格更新已通知记录表（10-15），然后是新品到店每日推送的两张新表（10-15），然后是班中定位批量上传的两列与过滤唯一索引（10-15），然后是门店分时客流报表表（10-16）与名单命中自动确认阈值列（10-16），然后是 App 系统推送的设备表与发件箱（10-17）、「不允许登录」标记表与价格变更任务页面设置表（10-17），最后是用户姓名拆分的四个新列（10-18）。
        Assert.Equal(
            SchemaMigrationCoordinator.LocalSupplierCategoryMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^114].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.CompactBoardMonthlyMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^113].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.WarehouseOrderPickingMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^112].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.WarehouseOrderPickStockoutMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^111].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.WarehouseOrderPickAssignmentMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^110].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.AttendanceScheduleMealBreakMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^109].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.AttendanceAvailabilityUnavailableMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^108].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.EmployeeProfileSensitiveBirthdayMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^107].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.UserPasswordChangeRequirementMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^106].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.EmployeeMinorComplianceMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^105].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.UserPasswordResetCodeMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^104].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.UserPasswordResetCodeTargetEmailMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^103].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.MobileAndroidNativeUpdatePolicyMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^102].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.StoreReceiptProfileReleaseMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^101].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.AttendanceMealBreakMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^100].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.StoreCashManagementMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^99].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.StoreReceiptTermsMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^98].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.SeasonalCardSupplierBatchMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^97].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.AdvertisementOrientationMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^96].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.AppNotificationMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^95].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.FaceCaptureMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^94].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.FaceMatchMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^93].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.StorePriceUpdateNoticeMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^92].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.ContainerNewProductNoticeMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^91].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.AttendanceLocationSampleBatchMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^90].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.FaceTrafficHourlyMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^89].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.FaceUnwelcomeAutoConfirmMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^88].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.AppPushMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^87].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.UserLoginRestrictionMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^86].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.StorePriceUpdateSettingMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^85].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.UserNamePartsMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^84].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.WarehouseOrderReturnFieldsMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^83].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.SupplierPreorderMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^82].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.SupplierPreorderHistoryMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^81].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.SupplierPreorderItemImageMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^80].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.SupplierPreorderRevisionMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^79].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.StorePosApiEntryMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^78].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.HelpFaqMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^77].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.AttendanceReviewAutoClockOutMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^76].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.AttendancePayrollLeaveMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^75].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.RoleLevelMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^74].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.PosApiEntryUsageMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^73].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.MainApiEntryUsageMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^72].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.MyobConnectionMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^71].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.MyobEmployeeBindingMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^70].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.MyobPayCategoryMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^69].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.MyobEmployeeSyncBatchMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^68].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.MyobPayCategoryCasualMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^67].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.MyobPayslipMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^66].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.UserPreferenceMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^65].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.MyobPayslipExportMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^64].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.MyobTimesheetPushMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^63].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.MyobPayCategoryPublicHolidayMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^62].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.SmsSendLogMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^61].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.AttendanceSettingsSingleActiveMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^60].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.PosReceiptShareLinkMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^59].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.PlanogramMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^58].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.StaffNotificationMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^57].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.StaffNotificationSmsSenderMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^56].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.SupplierPreorderHqAdjustMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^55].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.StoreSpecialProductCategoryMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^54].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.PosCashMovementPermissionMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^53].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.ScanPackingMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^52].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.PickRecordCartonMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^51].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.PosSettingsMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^50].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.PackBlankCartonsMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^49].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.MyobPayslipSnapshotMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^48].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.EmployeeProfileHireDateMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^47].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.PosIpadOtaAssignmentMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^46].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.AttendancePayCashOverrideMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^45].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.AttendanceOvertimeThresholdMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^44].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.AttendanceNoShowApprovalMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^43].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.PosIpadOtaPlatformMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^42].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.AndroidNativeUpdatePolicyScopeMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^41].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.FaceUnwelcomeRenewalMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^40].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.FaceStoreProfileEngineMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^39].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.DeviceAgentMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^38].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.DeviceAgentCommandMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^37].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.DeviceAgentLocationMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^36].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.DeviceAgentBatteryMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^35].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.DeviceAgentPhotoMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^34].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.DeviceAgentKioskOverrideMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^33].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.DeviceAgentBatteryAlertMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^32].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.DeviceAgentLostModeMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^31].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.AdvertisementDeviceTargetMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^30].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.TemporaryAccessGrantMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^29].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.PosScreenMessageMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^28].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.ChatPermissionMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^27].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.PackUpdatedByMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^26].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.AttendanceTimingRuleMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^25].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.AttendanceSevereLateMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^24].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.ChatCallPermissionMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^23].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.MailAccountMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^22].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.MailMultiPersonalMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^21].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.MailStoreSharedAddressMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^20].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.AttendanceManagerOvertimeMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^19].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.StoreLocationMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^18].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.ProductCaseCodeMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^17].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.FaceHitPhotoAlertMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^16].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.PlanogramDisplayImageMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^15].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.AttendanceWorkTimeReviewMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^14].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.EmployeeAvatarSubmissionMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^13].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.PlanogramDecksMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^12].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.AttendanceReviewStartMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^11].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.StorePackingReopenPermissionMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^10].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.SeasonalCardCostPriceMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^9].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.SeasonalCardTaskMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^8].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.SeasonalCardTaskSupplierStoreMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^7].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.PosBalloonInflationItemMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^6].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.WpfUpdateRuleMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^5].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.StoreInventoryMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^4].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.StoreStocktakeMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^3].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.StoreReorderMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^2].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.StoreAllocationMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^1].MigrationId
        );
        Assert.Equal("20261007.001-store-receipt-profile-release", SchemaMigrationCoordinator.StoreReceiptProfileReleaseMigrationId);
        Assert.Equal("20261007.002-attendance-meal-break", SchemaMigrationCoordinator.AttendanceMealBreakMigrationId);
        Assert.Equal("20261008.001-store-cash-management", SchemaMigrationCoordinator.StoreCashManagementMigrationId);
        Assert.Equal("20261008.002-store-receipt-terms", SchemaMigrationCoordinator.StoreReceiptTermsMigrationId);
        Assert.Equal("20261009.001-seasonal-card-supplier-batch", SchemaMigrationCoordinator.SeasonalCardSupplierBatchMigrationId);
        Assert.Equal("20261009.002-advertisement-orientation", SchemaMigrationCoordinator.AdvertisementOrientationMigrationId);
        Assert.Equal("20261012.001-app-notification", SchemaMigrationCoordinator.AppNotificationMigrationId);
        Assert.Equal("20261013.001-face-capture", SchemaMigrationCoordinator.FaceCaptureMigrationId);
        Assert.Equal("20261014.001-face-match", SchemaMigrationCoordinator.FaceMatchMigrationId);
        Assert.Equal("20261015.001-store-price-notice", SchemaMigrationCoordinator.StorePriceUpdateNoticeMigrationId);
        Assert.Equal("20261015.002-container-new-product-notice", SchemaMigrationCoordinator.ContainerNewProductNoticeMigrationId);
        Assert.Equal("20261015.003-attendance-location-sample-batch", SchemaMigrationCoordinator.AttendanceLocationSampleBatchMigrationId);
        Assert.Equal("20261016.001-face-traffic-hourly", SchemaMigrationCoordinator.FaceTrafficHourlyMigrationId);
        Assert.Equal("20261016.002-face-unwelcome-auto-confirm", SchemaMigrationCoordinator.FaceUnwelcomeAutoConfirmMigrationId);
        Assert.Equal("20261017.001-app-push", SchemaMigrationCoordinator.AppPushMigrationId);
        Assert.Equal("20261017.002-user-login-restriction", SchemaMigrationCoordinator.UserLoginRestrictionMigrationId);
        Assert.Equal("20261017.003-store-price-update-setting", SchemaMigrationCoordinator.StorePriceUpdateSettingMigrationId);
        Assert.Equal("20261018.001-user-name-parts", SchemaMigrationCoordinator.UserNamePartsMigrationId);
        Assert.Equal("20261021.001-warehouse-order-return-fields", SchemaMigrationCoordinator.WarehouseOrderReturnFieldsMigrationId);
        Assert.Equal("20261023.001-supplier-preorder", SchemaMigrationCoordinator.SupplierPreorderMigrationId);
        Assert.Equal("20261023.002-supplier-preorder-history", SchemaMigrationCoordinator.SupplierPreorderHistoryMigrationId);
        Assert.Equal("20261024.001-supplier-preorder-item-image", SchemaMigrationCoordinator.SupplierPreorderItemImageMigrationId);
        Assert.Equal("20261024.002-supplier-preorder-revision", SchemaMigrationCoordinator.SupplierPreorderRevisionMigrationId);
        Assert.Equal("20261024.003-store-pos-api-entry", SchemaMigrationCoordinator.StorePosApiEntryMigrationId);
        Assert.Equal("20261025.001-help-faq", SchemaMigrationCoordinator.HelpFaqMigrationId);
        Assert.Equal("20261026.001-attendance-review-auto-clock-out", SchemaMigrationCoordinator.AttendanceReviewAutoClockOutMigrationId);
        Assert.Equal("20261026.002-attendance-payroll-leave", SchemaMigrationCoordinator.AttendancePayrollLeaveMigrationId);
        Assert.Equal("20261026.003-role-level", SchemaMigrationCoordinator.RoleLevelMigrationId);
        Assert.Equal("20261026.004-pos-api-entry-usage", SchemaMigrationCoordinator.PosApiEntryUsageMigrationId);
        Assert.Equal("20261027.001-main-api-entry-usage", SchemaMigrationCoordinator.MainApiEntryUsageMigrationId);
        Assert.Equal("20261027.002-myob-connection", SchemaMigrationCoordinator.MyobConnectionMigrationId);
        Assert.Equal("20261027.003-myob-employee-binding", SchemaMigrationCoordinator.MyobEmployeeBindingMigrationId);
        Assert.Equal("20261027.004-myob-pay-category", SchemaMigrationCoordinator.MyobPayCategoryMigrationId);
        Assert.Equal("20261029.001-myob-employee-sync-batch", SchemaMigrationCoordinator.MyobEmployeeSyncBatchMigrationId);
        Assert.Equal("20261029.002-myob-pay-category-casual", SchemaMigrationCoordinator.MyobPayCategoryCasualMigrationId);
        Assert.Equal("20261029.003-myob-payslip", SchemaMigrationCoordinator.MyobPayslipMigrationId);
        Assert.Equal("20261029.004-user-preference", SchemaMigrationCoordinator.UserPreferenceMigrationId);
        Assert.Equal("20261029.005-myob-payslip-export", SchemaMigrationCoordinator.MyobPayslipExportMigrationId);
        Assert.Equal("20261030.001-myob-timesheet-push", SchemaMigrationCoordinator.MyobTimesheetPushMigrationId);
        Assert.Equal("20261030.002-myob-pay-category-public-holiday", SchemaMigrationCoordinator.MyobPayCategoryPublicHolidayMigrationId);
        Assert.Equal("20261030.003-sms-send-log", SchemaMigrationCoordinator.SmsSendLogMigrationId);
        Assert.Equal("20261030.004-attendance-settings-single-active", SchemaMigrationCoordinator.AttendanceSettingsSingleActiveMigrationId);
        Assert.Equal("20261030.005-pos-receipt-share-link", SchemaMigrationCoordinator.PosReceiptShareLinkMigrationId);
        Assert.Equal("20261104.001-planogram", SchemaMigrationCoordinator.PlanogramMigrationId);
        Assert.Equal("20261106.001-staff-notification", SchemaMigrationCoordinator.StaffNotificationMigrationId);
        Assert.Equal("20261107.001-staff-notification-sms-sender", SchemaMigrationCoordinator.StaffNotificationSmsSenderMigrationId);
        Assert.Equal("20261111.001-supplier-preorder-hq-adjust", SchemaMigrationCoordinator.SupplierPreorderHqAdjustMigrationId);
        Assert.Equal("20261111.002-store-special-product-category", SchemaMigrationCoordinator.StoreSpecialProductCategoryMigrationId);
        Assert.Equal("20261113.001-pos-cash-movement-permissions", SchemaMigrationCoordinator.PosCashMovementPermissionMigrationId);
        Assert.Equal("20261114.001-scan-packing", SchemaMigrationCoordinator.ScanPackingMigrationId);
        Assert.Equal("20261114.002-pick-record-carton", SchemaMigrationCoordinator.PickRecordCartonMigrationId);
        Assert.Equal("20261114.003-pos-settings", SchemaMigrationCoordinator.PosSettingsMigrationId);
        Assert.Equal("20261115.001-pack-blank-cartons", SchemaMigrationCoordinator.PackBlankCartonsMigrationId);
        Assert.Equal("20261117.001-myob-payslip-snapshot", SchemaMigrationCoordinator.MyobPayslipSnapshotMigrationId);
        Assert.Equal("20261118.001-employee-profile-hire-date", SchemaMigrationCoordinator.EmployeeProfileHireDateMigrationId);
        Assert.Equal("20261119.001-pos-ipad-ota-assignment", SchemaMigrationCoordinator.PosIpadOtaAssignmentMigrationId);
        Assert.Equal("20261120.001-attendance-pay-cash-override", SchemaMigrationCoordinator.AttendancePayCashOverrideMigrationId);
        Assert.Equal("20261120.002-attendance-overtime-threshold", SchemaMigrationCoordinator.AttendanceOvertimeThresholdMigrationId);
        Assert.Equal("20261125.001-attendance-no-show-approval", SchemaMigrationCoordinator.AttendanceNoShowApprovalMigrationId);
        Assert.Equal("20261130.001-pos-ipad-ota-platform", SchemaMigrationCoordinator.PosIpadOtaPlatformMigrationId);
        Assert.Equal("20261024.004-pos-device-api-entry", SchemaMigrationCoordinator.PosDeviceApiEntryMigrationId);
        Assert.True((await coordinator.MigrateAsync(CancellationToken.None)).Success);
        foreach (var migrationId in new[]
        {
            SchemaMigrationCoordinator.LocalSupplierCategoryMigrationId,
            SchemaMigrationCoordinator.CompactBoardMonthlyMigrationId,
            SchemaMigrationCoordinator.WarehouseOrderPickingMigrationId,
            SchemaMigrationCoordinator.WarehouseOrderPickStockoutMigrationId,
            SchemaMigrationCoordinator.WarehouseOrderPickAssignmentMigrationId,
            SchemaMigrationCoordinator.AttendanceScheduleMealBreakMigrationId,
            SchemaMigrationCoordinator.AttendanceAvailabilityUnavailableMigrationId,
            SchemaMigrationCoordinator.EmployeeProfileSensitiveBirthdayMigrationId,
            SchemaMigrationCoordinator.UserPasswordChangeRequirementMigrationId,
            SchemaMigrationCoordinator.EmployeeMinorComplianceMigrationId,
            SchemaMigrationCoordinator.UserPasswordResetCodeMigrationId,
            SchemaMigrationCoordinator.UserPasswordResetCodeTargetEmailMigrationId,
            SchemaMigrationCoordinator.MobileAndroidNativeUpdatePolicyMigrationId,
            SchemaMigrationCoordinator.StoreReceiptProfileReleaseMigrationId,
            SchemaMigrationCoordinator.AttendanceMealBreakMigrationId,
            SchemaMigrationCoordinator.StoreCashManagementMigrationId,
            SchemaMigrationCoordinator.StoreReceiptTermsMigrationId,
            SchemaMigrationCoordinator.SeasonalCardSupplierBatchMigrationId,
            SchemaMigrationCoordinator.AdvertisementOrientationMigrationId,
            SchemaMigrationCoordinator.AppNotificationMigrationId,
            SchemaMigrationCoordinator.FaceCaptureMigrationId,
            SchemaMigrationCoordinator.FaceMatchMigrationId,
            SchemaMigrationCoordinator.StorePriceUpdateNoticeMigrationId,
            SchemaMigrationCoordinator.ContainerNewProductNoticeMigrationId,
            SchemaMigrationCoordinator.AttendanceLocationSampleBatchMigrationId,
            SchemaMigrationCoordinator.FaceTrafficHourlyMigrationId,
            SchemaMigrationCoordinator.FaceUnwelcomeAutoConfirmMigrationId,
            SchemaMigrationCoordinator.AppPushMigrationId,
            SchemaMigrationCoordinator.UserLoginRestrictionMigrationId,
            SchemaMigrationCoordinator.StorePriceUpdateSettingMigrationId,
            SchemaMigrationCoordinator.UserNamePartsMigrationId,
            SchemaMigrationCoordinator.WarehouseOrderReturnFieldsMigrationId,
            SchemaMigrationCoordinator.SupplierPreorderMigrationId,
            SchemaMigrationCoordinator.SupplierPreorderHistoryMigrationId,
            SchemaMigrationCoordinator.SupplierPreorderItemImageMigrationId,
            SchemaMigrationCoordinator.SupplierPreorderRevisionMigrationId,
            SchemaMigrationCoordinator.StorePosApiEntryMigrationId,
            SchemaMigrationCoordinator.HelpFaqMigrationId,
            SchemaMigrationCoordinator.AttendanceReviewAutoClockOutMigrationId,
            SchemaMigrationCoordinator.AttendancePayrollLeaveMigrationId,
            SchemaMigrationCoordinator.RoleLevelMigrationId,
            SchemaMigrationCoordinator.PosApiEntryUsageMigrationId,
            SchemaMigrationCoordinator.MainApiEntryUsageMigrationId,
            SchemaMigrationCoordinator.MyobConnectionMigrationId,
            SchemaMigrationCoordinator.MyobEmployeeBindingMigrationId,
            SchemaMigrationCoordinator.MyobPayCategoryMigrationId,
            SchemaMigrationCoordinator.MyobEmployeeSyncBatchMigrationId,
            SchemaMigrationCoordinator.MyobPayCategoryCasualMigrationId,
            SchemaMigrationCoordinator.MyobPayslipMigrationId,
            SchemaMigrationCoordinator.UserPreferenceMigrationId,
            SchemaMigrationCoordinator.MyobPayslipExportMigrationId,
            SchemaMigrationCoordinator.MyobTimesheetPushMigrationId,
            SchemaMigrationCoordinator.MyobPayCategoryPublicHolidayMigrationId,
            SchemaMigrationCoordinator.SmsSendLogMigrationId,
            SchemaMigrationCoordinator.AttendanceSettingsSingleActiveMigrationId,
            SchemaMigrationCoordinator.PosReceiptShareLinkMigrationId,
            SchemaMigrationCoordinator.PlanogramMigrationId,
            SchemaMigrationCoordinator.StaffNotificationMigrationId,
            SchemaMigrationCoordinator.StaffNotificationSmsSenderMigrationId,
            SchemaMigrationCoordinator.SupplierPreorderHqAdjustMigrationId,
            SchemaMigrationCoordinator.StoreSpecialProductCategoryMigrationId,
            SchemaMigrationCoordinator.PosCashMovementPermissionMigrationId,
            SchemaMigrationCoordinator.ScanPackingMigrationId,
            SchemaMigrationCoordinator.PickRecordCartonMigrationId,
            SchemaMigrationCoordinator.PosSettingsMigrationId,
            SchemaMigrationCoordinator.PackBlankCartonsMigrationId,
            SchemaMigrationCoordinator.MyobPayslipSnapshotMigrationId,
            SchemaMigrationCoordinator.EmployeeProfileHireDateMigrationId,
            SchemaMigrationCoordinator.PosIpadOtaAssignmentMigrationId,
            SchemaMigrationCoordinator.AttendancePayCashOverrideMigrationId,
            SchemaMigrationCoordinator.AttendanceOvertimeThresholdMigrationId,
            SchemaMigrationCoordinator.AttendanceNoShowApprovalMigrationId,
            SchemaMigrationCoordinator.PosIpadOtaPlatformMigrationId,
            SchemaMigrationCoordinator.AndroidNativeUpdatePolicyScopeMigrationId,
            SchemaMigrationCoordinator.FaceUnwelcomeRenewalMigrationId,
            SchemaMigrationCoordinator.FaceStoreProfileEngineMigrationId,
            SchemaMigrationCoordinator.DeviceAgentMigrationId,
            SchemaMigrationCoordinator.DeviceAgentCommandMigrationId,
            SchemaMigrationCoordinator.DeviceAgentLocationMigrationId,
            SchemaMigrationCoordinator.DeviceAgentBatteryMigrationId,
            SchemaMigrationCoordinator.DeviceAgentPhotoMigrationId,
            SchemaMigrationCoordinator.DeviceAgentKioskOverrideMigrationId,
            SchemaMigrationCoordinator.DeviceAgentBatteryAlertMigrationId,
            SchemaMigrationCoordinator.DeviceAgentLostModeMigrationId,
            SchemaMigrationCoordinator.AdvertisementDeviceTargetMigrationId,
            SchemaMigrationCoordinator.TemporaryAccessGrantMigrationId,
            SchemaMigrationCoordinator.PosScreenMessageMigrationId,
            SchemaMigrationCoordinator.ChatPermissionMigrationId,
            SchemaMigrationCoordinator.PackUpdatedByMigrationId,
            SchemaMigrationCoordinator.AttendanceTimingRuleMigrationId,
            SchemaMigrationCoordinator.AttendanceSevereLateMigrationId,
            SchemaMigrationCoordinator.ChatCallPermissionMigrationId,
            SchemaMigrationCoordinator.MailAccountMigrationId,
            SchemaMigrationCoordinator.MailMultiPersonalMigrationId,
            SchemaMigrationCoordinator.MailStoreSharedAddressMigrationId,
            SchemaMigrationCoordinator.AttendanceManagerOvertimeMigrationId,
            SchemaMigrationCoordinator.StoreLocationMigrationId,
            SchemaMigrationCoordinator.ProductCaseCodeMigrationId,
            SchemaMigrationCoordinator.FaceHitPhotoAlertMigrationId,
            SchemaMigrationCoordinator.PlanogramDisplayImageMigrationId,
            SchemaMigrationCoordinator.AttendanceWorkTimeReviewMigrationId,
            SchemaMigrationCoordinator.EmployeeAvatarSubmissionMigrationId,
            SchemaMigrationCoordinator.PlanogramDecksMigrationId,
            SchemaMigrationCoordinator.AttendanceReviewStartMigrationId,
            SchemaMigrationCoordinator.StorePackingReopenPermissionMigrationId,
            SchemaMigrationCoordinator.SeasonalCardCostPriceMigrationId,
            SchemaMigrationCoordinator.SeasonalCardTaskMigrationId,
            SchemaMigrationCoordinator.SeasonalCardTaskSupplierStoreMigrationId,
            SchemaMigrationCoordinator.PosBalloonInflationItemMigrationId,
            SchemaMigrationCoordinator.WpfUpdateRuleMigrationId,
            SchemaMigrationCoordinator.StoreInventoryMigrationId,
            SchemaMigrationCoordinator.StoreStocktakeMigrationId,
            SchemaMigrationCoordinator.StoreReorderMigrationId,
            SchemaMigrationCoordinator.StoreAllocationMigrationId,
        })
        {
            var apply = $"Apply:Main:{migrationId}";
            var record = $"Record:Main:{migrationId}";
            Assert.True(runtime.Events.IndexOf(apply) < runtime.Events.IndexOf(record));
        }
        Assert.Contains("VerifyLocalSupplierCategory", runtime.Events);
        // 用餐次数列 Apply 后必须先过签名校验，协调器才登记账本。
        var mealBreakApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.AttendanceScheduleMealBreakMigrationId}");
        var mealBreakVerify = runtime.Events.IndexOf("VerifyAttendanceScheduleMealBreak", mealBreakApply);
        var mealBreakRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.AttendanceScheduleMealBreakMigrationId}");
        Assert.True(mealBreakApply >= 0 && mealBreakApply < mealBreakVerify && mealBreakVerify < mealBreakRecord);
        // 不能上班类型列同样 Apply → 签名校验 → 登记。
        var unavailableApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.AttendanceAvailabilityUnavailableMigrationId}");
        var unavailableVerify = runtime.Events.IndexOf("VerifyAttendanceAvailabilityUnavailable", unavailableApply);
        var unavailableRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.AttendanceAvailabilityUnavailableMigrationId}");
        Assert.True(unavailableApply >= 0 && unavailableApply < unavailableVerify && unavailableVerify < unavailableRecord);
        // 敏感申请生日列同样 Apply → 签名校验 → 登记。
        var birthdayApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.EmployeeProfileSensitiveBirthdayMigrationId}");
        var birthdayVerify = runtime.Events.IndexOf("VerifyEmployeeProfileSensitiveBirthday", birthdayApply);
        var birthdayRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.EmployeeProfileSensitiveBirthdayMigrationId}");
        Assert.True(birthdayApply >= 0 && birthdayApply < birthdayVerify && birthdayVerify < birthdayRecord);
        // 须改密标记表同样 Apply → 签名校验 → 登记。
        var passwordApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.UserPasswordChangeRequirementMigrationId}");
        var passwordVerify = runtime.Events.IndexOf("VerifyUserPasswordChangeRequirement", passwordApply);
        var passwordRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.UserPasswordChangeRequirementMigrationId}");
        Assert.True(passwordApply >= 0 && passwordApply < passwordVerify && passwordVerify < passwordRecord);
        // 未成年用工六张表同样 Apply → 签名校验 → 登记。
        var minorApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.EmployeeMinorComplianceMigrationId}");
        var minorVerify = runtime.Events.IndexOf("VerifyEmployeeMinorCompliance", minorApply);
        var minorRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.EmployeeMinorComplianceMigrationId}");
        Assert.True(minorApply >= 0 && minorApply < minorVerify && minorVerify < minorRecord);
        // 找回密码验证码表同样 Apply → 签名校验 → 登记。
        var resetApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.UserPasswordResetCodeMigrationId}");
        var resetVerify = runtime.Events.IndexOf("VerifyUserPasswordResetCode", resetApply);
        var resetRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.UserPasswordResetCodeMigrationId}");
        Assert.True(resetApply >= 0 && resetApply < resetVerify && resetVerify < resetRecord);
        // 验证码表新邮箱列同样 Apply → 签名校验 → 登记。
        var targetEmailApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.UserPasswordResetCodeTargetEmailMigrationId}");
        var targetEmailVerify = runtime.Events.IndexOf("VerifyUserPasswordResetCodeTargetEmail", targetEmailApply);
        var targetEmailRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.UserPasswordResetCodeTargetEmailMigrationId}");
        Assert.True(targetEmailApply >= 0 && targetEmailApply < targetEmailVerify && targetEmailVerify < targetEmailRecord);
        // 安卓原生最低构建号策略表同样 Apply → 签名校验 → 登记。
        var androidPolicyApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.MobileAndroidNativeUpdatePolicyMigrationId}");
        var androidPolicyVerify = runtime.Events.IndexOf("VerifyMobileAndroidNativeUpdatePolicy", androidPolicyApply);
        var androidPolicyRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.MobileAndroidNativeUpdatePolicyMigrationId}");
        Assert.True(androidPolicyApply >= 0 && androidPolicyApply < androidPolicyVerify && androidPolicyVerify < androidPolicyRecord);
        // 门店小票资料下发两张新表同样 Apply → 签名校验 → 登记。
        var receiptProfileApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.StoreReceiptProfileReleaseMigrationId}");
        var receiptProfileVerify = runtime.Events.IndexOf("VerifyStoreReceiptProfileRelease", receiptProfileApply);
        var receiptProfileRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.StoreReceiptProfileReleaseMigrationId}");
        Assert.True(receiptProfileApply >= 0 && receiptProfileApply < receiptProfileVerify && receiptProfileVerify < receiptProfileRecord);
        // 考勤用餐休息两张新表（10-07）同样 Apply → 签名校验 → 登记。
        var mealBreakTablesApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.AttendanceMealBreakMigrationId}");
        var mealBreakTablesVerify = runtime.Events.IndexOf("VerifyAttendanceMealBreak", mealBreakTablesApply);
        var mealBreakTablesRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.AttendanceMealBreakMigrationId}");
        Assert.True(mealBreakTablesApply >= 0 && mealBreakTablesApply < mealBreakTablesVerify && mealBreakTablesVerify < mealBreakTablesRecord);
        // 分店现金管理六张新表（10-08）同样 Apply → 签名校验 → 登记。
        var storeCashApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.StoreCashManagementMigrationId}");
        var storeCashVerify = runtime.Events.IndexOf("VerifyStoreCashManagement", storeCashApply);
        var storeCashRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.StoreCashManagementMigrationId}");
        Assert.True(storeCashApply >= 0 && storeCashApply < storeCashVerify && storeCashVerify < storeCashRecord);
        // 门店小票资料新增两列（10-08）同样 Apply → 列签名校验 → 登记。
        var receiptTermsApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.StoreReceiptTermsMigrationId}");
        var receiptTermsVerify = runtime.Events.IndexOf("VerifyStoreReceiptTerms", receiptTermsApply);
        var receiptTermsRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.StoreReceiptTermsMigrationId}");
        Assert.True(receiptTermsApply >= 0 && receiptTermsApply < receiptTermsVerify && receiptTermsVerify < receiptTermsRecord);
        // 贺卡填报供应商与批次三列（10-09）同样 Apply → 列与索引签名校验 → 登记。
        var seasonalCardApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.SeasonalCardSupplierBatchMigrationId}");
        var seasonalCardVerify = runtime.Events.IndexOf("VerifySeasonalCardSupplierBatch", seasonalCardApply);
        var seasonalCardRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.SeasonalCardSupplierBatchMigrationId}");
        Assert.True(seasonalCardApply >= 0 && seasonalCardApply < seasonalCardVerify && seasonalCardVerify < seasonalCardRecord);
        // 客显广告版式三列（10-09）同样 Apply → 列与约束签名校验 → 登记。
        var advertisementOrientationApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.AdvertisementOrientationMigrationId}");
        var advertisementOrientationVerify = runtime.Events.IndexOf(
            "VerifyAdvertisementOrientation", advertisementOrientationApply);
        var advertisementOrientationRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.AdvertisementOrientationMigrationId}");
        Assert.True(advertisementOrientationApply >= 0
            && advertisementOrientationApply < advertisementOrientationVerify
            && advertisementOrientationVerify < advertisementOrientationRecord);
        // 通知平台两张新表（10-12）同样 Apply → 列与索引签名校验 → 登记。
        var appNotificationApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.AppNotificationMigrationId}");
        var appNotificationVerify = runtime.Events.IndexOf("VerifyAppNotification", appNotificationApply);
        var appNotificationRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.AppNotificationMigrationId}");
        Assert.True(appNotificationApply >= 0
            && appNotificationApply < appNotificationVerify
            && appNotificationVerify < appNotificationRecord);
        // 人脸抓拍三张新表（10-13）同样 Apply → 列、外键与索引签名校验 → 登记。
        var faceCaptureApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.FaceCaptureMigrationId}");
        var faceCaptureVerify = runtime.Events.IndexOf("VerifyFaceCapture", faceCaptureApply);
        var faceCaptureRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.FaceCaptureMigrationId}");
        Assert.True(faceCaptureApply >= 0
            && faceCaptureApply < faceCaptureVerify
            && faceCaptureVerify < faceCaptureRecord);
        // 人脸比对九张新表（10-14）同样 Apply → 列、主键与索引签名校验 → 登记。
        var faceMatchApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.FaceMatchMigrationId}");
        var faceMatchVerify = runtime.Events.IndexOf("VerifyFaceMatch", faceMatchApply);
        var faceMatchRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.FaceMatchMigrationId}");
        Assert.True(faceMatchApply >= 0
            && faceMatchApply < faceMatchVerify
            && faceMatchVerify < faceMatchRecord);
        // 门店价格更新已通知记录表（10-15）同样 Apply → 列与主键签名校验 → 登记。
        var storePriceNoticeApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.StorePriceUpdateNoticeMigrationId}");
        var storePriceNoticeVerify = runtime.Events.IndexOf("VerifyStorePriceUpdateNotice", storePriceNoticeApply);
        var storePriceNoticeRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.StorePriceUpdateNoticeMigrationId}");
        Assert.True(storePriceNoticeApply >= 0
            && storePriceNoticeApply < storePriceNoticeVerify
            && storePriceNoticeVerify < storePriceNoticeRecord);

        // 新品到店每日推送两张新表（10-15）同样 Apply → 列与主键签名校验 → 登记。
        var containerNewProductNoticeApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.ContainerNewProductNoticeMigrationId}");
        var containerNewProductNoticeVerify = runtime.Events.IndexOf(
            "VerifyContainerNewProductNotice", containerNewProductNoticeApply);
        var containerNewProductNoticeRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.ContainerNewProductNoticeMigrationId}");
        Assert.True(containerNewProductNoticeApply >= 0
            && containerNewProductNoticeApply < containerNewProductNoticeVerify
            && containerNewProductNoticeVerify < containerNewProductNoticeRecord);

        // 班中定位批量上传（10-15）同样 Apply → 两列与过滤唯一索引签名校验 → 登记。
        var locationBatchApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.AttendanceLocationSampleBatchMigrationId}");
        var locationBatchVerify = runtime.Events.IndexOf(
            "VerifyAttendanceLocationSampleBatch", locationBatchApply);
        var locationBatchRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.AttendanceLocationSampleBatchMigrationId}");
        Assert.True(locationBatchApply >= 0
            && locationBatchApply < locationBatchVerify
            && locationBatchVerify < locationBatchRecord);

        // 门店分时客流报表表（10-16）同样 Apply → 列、主键与日期索引签名校验 → 登记。
        var faceTrafficHourlyApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.FaceTrafficHourlyMigrationId}");
        var faceTrafficHourlyVerify = runtime.Events.IndexOf(
            "VerifyFaceTrafficHourly", faceTrafficHourlyApply);
        var faceTrafficHourlyRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.FaceTrafficHourlyMigrationId}");
        Assert.True(faceTrafficHourlyApply >= 0
            && faceTrafficHourlyApply < faceTrafficHourlyVerify
            && faceTrafficHourlyVerify < faceTrafficHourlyRecord);

        // 名单命中自动确认阈值列（10-16）同样 Apply → 类型/精度/可空性签名校验 → 登记。
        var autoConfirmApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.FaceUnwelcomeAutoConfirmMigrationId}");
        var autoConfirmVerify = runtime.Events.IndexOf(
            "VerifyFaceUnwelcomeAutoConfirm", autoConfirmApply);
        var autoConfirmRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.FaceUnwelcomeAutoConfirmMigrationId}");
        Assert.True(autoConfirmApply >= 0
            && autoConfirmApply < autoConfirmVerify
            && autoConfirmVerify < autoConfirmRecord);

        // App 系统推送设备表与发件箱（10-17）同样 Apply → 列、主键、唯一索引与活动令牌过滤条件签名校验 → 登记。
        var appPushApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.AppPushMigrationId}");
        var appPushVerify = runtime.Events.IndexOf("VerifyAppPush", appPushApply);
        var appPushRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.AppPushMigrationId}");
        Assert.True(appPushApply >= 0
            && appPushApply < appPushVerify
            && appPushVerify < appPushRecord);

        // 「不允许登录」标记表（10-17）：Apply → 列与主键签名校验 → 登记。
        var loginRestrictionApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.UserLoginRestrictionMigrationId}");
        var loginRestrictionVerify = runtime.Events.IndexOf("VerifyUserLoginRestriction", loginRestrictionApply);
        var loginRestrictionRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.UserLoginRestrictionMigrationId}");
        Assert.True(loginRestrictionApply >= 0
            && loginRestrictionApply < loginRestrictionVerify
            && loginRestrictionVerify < loginRestrictionRecord);

        // 价格变更任务页面设置表（10-17）：Apply → 列与主键签名校验 → 登记。
        var priceSettingApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.StorePriceUpdateSettingMigrationId}");
        var priceSettingVerify = runtime.Events.IndexOf("VerifyStorePriceUpdateSetting", priceSettingApply);
        var priceSettingRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.StorePriceUpdateSettingMigrationId}");
        Assert.True(priceSettingApply >= 0
            && priceSettingApply < priceSettingVerify
            && priceSettingVerify < priceSettingRecord);

        // 用户姓名拆分四列（10-18）：Apply → 列类型/长度/可空签名校验 → 登记。
        var userNamePartsApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.UserNamePartsMigrationId}");
        var userNamePartsVerify = runtime.Events.IndexOf("VerifyUserNameParts", userNamePartsApply);
        var userNamePartsRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.UserNamePartsMigrationId}");
        Assert.True(userNamePartsApply >= 0
            && userNamePartsApply < userNamePartsVerify
            && userNamePartsVerify < userNamePartsRecord);

        // 分店订单退货三列（10-21）：Apply → 列类型/长度/可空签名校验 → 登记。
        var returnFieldsApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.WarehouseOrderReturnFieldsMigrationId}");
        var returnFieldsVerify = runtime.Events.IndexOf("VerifyWarehouseOrderReturnFields", returnFieldsApply);
        var returnFieldsRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.WarehouseOrderReturnFieldsMigrationId}");
        Assert.True(returnFieldsApply >= 0
            && returnFieldsApply < returnFieldsVerify
            && returnFieldsVerify < returnFieldsRecord);

        // 供应商节日预订单 10 张表（10-23）：Apply → 列签名与唯一索引校验 → 登记。
        var supplierPreorderApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.SupplierPreorderMigrationId}");
        var supplierPreorderVerify = runtime.Events.IndexOf("VerifySupplierPreorder", supplierPreorderApply);
        var supplierPreorderRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.SupplierPreorderMigrationId}");
        Assert.True(supplierPreorderApply >= 0
            && supplierPreorderApply < supplierPreorderVerify
            && supplierPreorderVerify < supplierPreorderRecord);

        // 供应商节日预订单去年历史快照表（10-23）：Apply → 列签名与唯一索引校验 → 登记。
        var supplierPreorderHistoryApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.SupplierPreorderHistoryMigrationId}");
        var supplierPreorderHistoryVerify = runtime.Events.IndexOf("VerifySupplierPreorderHistory", supplierPreorderHistoryApply);
        var supplierPreorderHistoryRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.SupplierPreorderHistoryMigrationId}");
        Assert.True(supplierPreorderHistoryApply >= 0
            && supplierPreorderHistoryApply < supplierPreorderHistoryVerify
            && supplierPreorderHistoryVerify < supplierPreorderHistoryRecord);

        // 供应商节日预订单新品图片转存 5 列（10-24）：Apply → 列签名校验 → 登记。
        var supplierPreorderImageApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.SupplierPreorderItemImageMigrationId}");
        var supplierPreorderImageVerify = runtime.Events.IndexOf("VerifySupplierPreorderItemImage", supplierPreorderImageApply);
        var supplierPreorderImageRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.SupplierPreorderItemImageMigrationId}");
        Assert.True(supplierPreorderImageApply >= 0
            && supplierPreorderImageApply < supplierPreorderImageVerify
            && supplierPreorderImageVerify < supplierPreorderImageRecord);

        // 供应商节日预订单修订版 7 列（10-24）：Apply → 列签名校验 → 登记。
        var supplierPreorderRevisionApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.SupplierPreorderRevisionMigrationId}");
        var supplierPreorderRevisionVerify = runtime.Events.IndexOf("VerifySupplierPreorderRevision", supplierPreorderRevisionApply);
        var supplierPreorderRevisionRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.SupplierPreorderRevisionMigrationId}");
        Assert.True(supplierPreorderRevisionApply >= 0
            && supplierPreorderRevisionApply < supplierPreorderRevisionVerify
            && supplierPreorderRevisionVerify < supplierPreorderRevisionRecord);

        // 分店收银入口首选 3 列 + CHECK 约束（10-24）：Apply → 签名/约束校验 → 登记。
        var storePosApiEntryApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.StorePosApiEntryMigrationId}");
        var storePosApiEntryVerify = runtime.Events.IndexOf("VerifyStorePosApiEntry", storePosApiEntryApply);
        var storePosApiEntryRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.StorePosApiEntryMigrationId}");
        Assert.True(storePosApiEntryApply >= 0
            && storePosApiEntryApply < storePosApiEntryVerify
            && storePosApiEntryVerify < storePosApiEntryRecord);

        // 使用帮助 FAQ 两张表（10-25）：Apply（建表 + 种子）→ 签名校验 → 登记。
        var helpFaqApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.HelpFaqMigrationId}");
        var helpFaqVerify = runtime.Events.IndexOf("VerifyHelpFaq", helpFaqApply);
        var helpFaqRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.HelpFaqMigrationId}");
        Assert.True(helpFaqApply >= 0
            && helpFaqApply < helpFaqVerify
            && helpFaqVerify < helpFaqRecord);

        // 角色等级列（10-26）：Apply（加列 + 回填）→ 签名校验 → 登记。
        var roleLevelApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.RoleLevelMigrationId}");
        var roleLevelVerify = runtime.Events.IndexOf("VerifyRoleLevel", roleLevelApply);
        var roleLevelRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.RoleLevelMigrationId}");
        Assert.True(roleLevelApply >= 0
            && roleLevelApply < roleLevelVerify
            && roleLevelVerify < roleLevelRecord);
        // 收银入口按日用量表（10-25）：Apply（建表）→ 列 / 主键 / CHECK 校验 → 登记。
        var posApiEntryUsageApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.PosApiEntryUsageMigrationId}");
        var posApiEntryUsageVerify = runtime.Events.IndexOf("VerifyPosApiEntryUsage", posApiEntryUsageApply);
        var posApiEntryUsageRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.PosApiEntryUsageMigrationId}");
        Assert.True(posApiEntryUsageApply >= 0
            && posApiEntryUsageApply < posApiEntryUsageVerify
            && posApiEntryUsageVerify < posApiEntryUsageRecord);
        // 主 API 入口按日用量表（10-27）：Apply（建表）→ 列 / 主键 / CHECK 校验 → 登记。
        var mainApiEntryUsageApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.MainApiEntryUsageMigrationId}");
        var mainApiEntryUsageVerify = runtime.Events.IndexOf("VerifyMainApiEntryUsage", mainApiEntryUsageApply);
        var mainApiEntryUsageRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.MainApiEntryUsageMigrationId}");
        Assert.True(mainApiEntryUsageApply >= 0
            && mainApiEntryUsageApply < mainApiEntryUsageVerify
            && mainApiEntryUsageVerify < mainApiEntryUsageRecord);
        // MYOB 连接与分店映射表（10-27）：Apply（建表 + 权限码入库）→ 列 / 主键 / 唯一索引 / CHECK 校验 → 登记。
        var myobConnectionApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.MyobConnectionMigrationId}");
        var myobConnectionVerify = runtime.Events.IndexOf("VerifyMyobConnection", myobConnectionApply);
        var myobConnectionRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.MyobConnectionMigrationId}");
        Assert.True(myobConnectionApply >= 0
            && myobConnectionApply < myobConnectionVerify
            && myobConnectionVerify < myobConnectionRecord);
        // MYOB 员工绑定 / 发薪公司 / 忽略名单三张表（10-27）：Apply → 列 / 主键 / 过滤唯一索引 / CHECK 校验 → 登记。
        var myobBindingApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.MyobEmployeeBindingMigrationId}");
        var myobBindingVerify = runtime.Events.IndexOf("VerifyMyobEmployeeBinding", myobBindingApply);
        var myobBindingRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.MyobEmployeeBindingMigrationId}");
        Assert.True(myobBindingApply >= 0
            && myobBindingApply < myobBindingVerify
            && myobBindingVerify < myobBindingRecord);
        // MYOB 工资类别映射表（10-27）：Apply → 列 / 主键校验 → 登记。
        var myobPayCategoryApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.MyobPayCategoryMigrationId}");
        var myobPayCategoryVerify = runtime.Events.IndexOf("VerifyMyobPayCategory", myobPayCategoryApply);
        var myobPayCategoryRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.MyobPayCategoryMigrationId}");
        Assert.True(myobPayCategoryApply >= 0
            && myobPayCategoryApply < myobPayCategoryVerify
            && myobPayCategoryVerify < myobPayCategoryRecord);
        // MYOB 同步批次撤销快照表（10-29）：Apply → 列 / 主键 / 查询索引校验 → 登记。
        var myobSyncBatchApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.MyobEmployeeSyncBatchMigrationId}");
        var myobSyncBatchVerify = runtime.Events.IndexOf("VerifyMyobEmployeeSyncBatch", myobSyncBatchApply);
        var myobSyncBatchRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.MyobEmployeeSyncBatchMigrationId}");
        Assert.True(myobSyncBatchApply >= 0
            && myobSyncBatchApply < myobSyncBatchVerify
            && myobSyncBatchVerify < myobSyncBatchRecord);
        // 临时工周末类别两列（10-29）：Apply → 列签名校验 → 登记。
        var myobCasualApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.MyobPayCategoryCasualMigrationId}");
        var myobCasualVerify = runtime.Events.IndexOf("VerifyMyobPayCategoryCasual", myobCasualApply);
        var myobCasualRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.MyobPayCategoryCasualMigrationId}");
        Assert.True(myobCasualApply >= 0
            && myobCasualApply < myobCasualVerify
            && myobCasualVerify < myobCasualRecord);
        // MYOB 历史工资单查看记录表 + 两个权限码（10-29）：Apply → 列 / 主键 / 查询索引校验 → 登记。
        var myobPayslipApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.MyobPayslipMigrationId}");
        var myobPayslipVerify = runtime.Events.IndexOf("VerifyMyobPayslip", myobPayslipApply);
        var myobPayslipRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.MyobPayslipMigrationId}");
        Assert.True(myobPayslipApply >= 0
            && myobPayslipApply < myobPayslipVerify
            && myobPayslipVerify < myobPayslipRecord);
        // 员工个人界面偏好表（10-29）：Apply → 列 / 主键签名校验 → 登记。
        var userPreferenceApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.UserPreferenceMigrationId}");
        var userPreferenceVerify = runtime.Events.IndexOf("VerifyUserPreference", userPreferenceApply);
        var userPreferenceRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.UserPreferenceMigrationId}");
        Assert.True(userPreferenceApply >= 0
            && userPreferenceApply < userPreferenceVerify
            && userPreferenceVerify < userPreferenceRecord);
        // MYOB 工资单导出（10-29）：查看记录加 Action / Recipient 列 + 两个权限码：Apply → 列签名校验 → 登记。
        var myobExportApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.MyobPayslipExportMigrationId}");
        var myobExportVerify = runtime.Events.IndexOf("VerifyMyobPayslipExport", myobExportApply);
        var myobExportRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.MyobPayslipExportMigrationId}");
        Assert.True(myobExportApply >= 0
            && myobExportApply < myobExportVerify
            && myobExportVerify < myobExportRecord);
        // MYOB 公共假期类别（10-30）：映射表加两个可空列：Apply → 列签名校验 → 登记。
        var myobHolidayApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.MyobPayCategoryPublicHolidayMigrationId}");
        var myobHolidayVerify = runtime.Events.IndexOf("VerifyMyobPayCategoryPublicHoliday", myobHolidayApply);
        var myobHolidayRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.MyobPayCategoryPublicHolidayMigrationId}");
        Assert.True(myobHolidayApply >= 0
            && myobHolidayApply < myobHolidayVerify
            && myobHolidayVerify < myobHolidayRecord);
        // 短信发送记录表（10-30）：Apply → 列 / 主键 / 索引签名校验 → 登记。
        var smsLogApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.SmsSendLogMigrationId}");
        var smsLogVerify = runtime.Events.IndexOf("VerifySmsSendLog", smsLogApply);
        var smsLogRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.SmsSendLogMigrationId}");
        Assert.True(smsLogApply >= 0
            && smsLogApply < smsLogVerify
            && smsLogVerify < smsLogRecord);
        // 考勤设置唯一约束（10-30）：Apply → 索引定义校验 → 登记。
        var settingsGuardApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.AttendanceSettingsSingleActiveMigrationId}");
        var settingsGuardVerify = runtime.Events.IndexOf("VerifyAttendanceSettingsSingleActive", settingsGuardApply);
        var settingsGuardRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.AttendanceSettingsSingleActiveMigrationId}");
        Assert.True(settingsGuardApply >= 0
            && settingsGuardApply < settingsGuardVerify
            && settingsGuardVerify < settingsGuardRecord);
        // 在线小票分享链接表（10-30）：Apply → 列 / 主键 / 索引签名校验 → 登记。
        var receiptLinkApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.PosReceiptShareLinkMigrationId}");
        var receiptLinkVerify = runtime.Events.IndexOf("VerifyPosReceiptShareLink", receiptLinkApply);
        var receiptLinkRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.PosReceiptShareLinkMigrationId}");
        Assert.True(receiptLinkApply >= 0
            && receiptLinkApply < receiptLinkVerify
            && receiptLinkVerify < receiptLinkRecord);
        // 商品陈列图六张表 + 三个权限码（11-04）：Apply → 列 / 主键 / 索引签名校验 → 登记。
        var planogramApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.PlanogramMigrationId}");
        var planogramVerify = runtime.Events.IndexOf("VerifyPlanogram", planogramApply);
        var planogramRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.PlanogramMigrationId}");
        Assert.True(planogramApply >= 0
            && planogramApply < planogramVerify
            && planogramVerify < planogramRecord);
        // 员工通知三张表（11-06）：Apply → 列 / 主键 / 索引签名校验 → 登记。
        var staffNotificationApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.StaffNotificationMigrationId}");
        var staffNotificationVerify = runtime.Events.IndexOf("VerifyStaffNotification", staffNotificationApply);
        var staffNotificationRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.StaffNotificationMigrationId}");
        Assert.True(staffNotificationApply >= 0
            && staffNotificationApply < staffNotificationVerify
            && staffNotificationVerify < staffNotificationRecord);
        // 员工通知批次表加发件名列（11-07）：Apply → 列签名校验 → 登记。
        var smsSenderApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.StaffNotificationSmsSenderMigrationId}");
        var smsSenderVerify = runtime.Events.IndexOf("VerifyStaffNotificationSmsSender", smsSenderApply);
        var smsSenderRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.StaffNotificationSmsSenderMigrationId}");
        Assert.True(smsSenderApply >= 0
            && smsSenderApply < smsSenderVerify
            && smsSenderVerify < smsSenderRecord);
        // 供应商预订单总部调整标记三列（11-11）：Apply → 列签名校验 → 登记。
        var hqAdjustApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.SupplierPreorderHqAdjustMigrationId}");
        var hqAdjustVerify = runtime.Events.IndexOf("VerifySupplierPreorderHqAdjust", hqAdjustApply);
        var hqAdjustRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.SupplierPreorderHqAdjustMigrationId}");
        Assert.True(hqAdjustApply >= 0
            && hqAdjustApply < hqAdjustVerify
            && hqAdjustVerify < hqAdjustRecord);
        // 分店级特殊商品分类两张表（11-11）：Apply → 列 / 主键 / 索引签名校验 → 登记。
        var specialCategoryApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.StoreSpecialProductCategoryMigrationId}");
        var specialCategoryVerify = runtime.Events.IndexOf("VerifyStoreSpecialProductCategory", specialCategoryApply);
        var specialCategoryRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.StoreSpecialProductCategoryMigrationId}");
        Assert.True(specialCategoryApply >= 0
            && specialCategoryApply < specialCategoryVerify
            && specialCategoryVerify < specialCategoryRecord);
        // 仓库扫码打包六张表（11-13）：Apply → 列 / 主键 / 索引签名校验 → 登记。
        var packingApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.ScanPackingMigrationId}");
        var packingVerify = runtime.Events.IndexOf("VerifyScanPacking", packingApply);
        var packingRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.ScanPackingMigrationId}");
        Assert.True(packingApply >= 0
            && packingApply < packingVerify
            && packingVerify < packingRecord);
        // 拣货记录「所装箱」列（11-14）：Apply → 列签名校验 → 登记，并且排在扫码打包迁移之后。
        var pickCartonApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.PickRecordCartonMigrationId}");
        var pickCartonVerify = runtime.Events.IndexOf("VerifyPickRecordCarton", pickCartonApply);
        var pickCartonRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.PickRecordCartonMigrationId}");
        Assert.True(pickCartonApply >= 0
            && pickCartonApply < pickCartonVerify
            && pickCartonVerify < pickCartonRecord);
        Assert.True(packingRecord < pickCartonApply);
        // 空箱标（11-15）：Apply → 列 / 表 / 索引签名校验 → 登记，并且排在扫码打包迁移之后。
        var blankCartonsApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.PackBlankCartonsMigrationId}");
        var blankCartonsVerify = runtime.Events.IndexOf("VerifyPackBlankCartons", blankCartonsApply);
        var blankCartonsRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.PackBlankCartonsMigrationId}");
        Assert.True(blankCartonsApply >= 0
            && blankCartonsApply < blankCartonsVerify
            && blankCartonsVerify < blankCartonsRecord);
        Assert.True(packingRecord < blankCartonsApply);
        // MYOB 工资单本地快照（11-17）：Apply → 两张表的列 / 主键 / 索引签名校验 → 登记，并且排在 MYOB 工资单查看记录迁移之后。
        var payslipSnapshotApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.MyobPayslipSnapshotMigrationId}");
        var payslipSnapshotVerify = runtime.Events.IndexOf("VerifyMyobPayslipSnapshot", payslipSnapshotApply);
        var payslipSnapshotRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.MyobPayslipSnapshotMigrationId}");
        Assert.True(payslipSnapshotApply >= 0
            && payslipSnapshotApply < payslipSnapshotVerify
            && payslipSnapshotVerify < payslipSnapshotRecord);
        Assert.True(blankCartonsRecord < payslipSnapshotApply);
        // MYOB Timesheet 推送记录表（10-30）：Apply → 列 / 主键 / 索引签名校验 → 登记。
        var timesheetPushApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.MyobTimesheetPushMigrationId}");
        var timesheetPushVerify = runtime.Events.IndexOf("VerifyMyobTimesheetPush", timesheetPushApply);
        var timesheetPushRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.MyobTimesheetPushMigrationId}");
        Assert.True(timesheetPushApply >= 0
            && timesheetPushApply < timesheetPushVerify
            && timesheetPushVerify < timesheetPushRecord);
        // 陈列图方案的层板清单列（12-28）：Apply → 列签名校验 → 登记，并且排在陈列图建表迁移之后（要先有 dbo.Planogram）。
        var planogramDecksApply = runtime.Events.IndexOf(
            $"Apply:Main:{SchemaMigrationCoordinator.PlanogramDecksMigrationId}");
        var planogramDecksVerify = runtime.Events.IndexOf("VerifyPlanogramDecks", planogramDecksApply);
        var planogramDecksRecord = runtime.Events.IndexOf(
            $"Record:Main:{SchemaMigrationCoordinator.PlanogramDecksMigrationId}");
        Assert.True(planogramDecksApply >= 0
            && planogramDecksApply < planogramDecksVerify
            && planogramDecksVerify < planogramDecksRecord);
        Assert.True(planogramRecord < planogramDecksApply);
    }

    [Fact]
    public void MyobTimesheetPushSchema_错误号自成一段_建表幂等_权限入库不授予角色_只在Main迁移链_不改既有表()
    {
        // 54400–54409 为 MYOB Timesheet 推送专用，不得与 54390–54392（工资单导出）冲突。
        foreach (var code in new[] { "54400", "54401", "54402", "54403", "54404", "54405" })
        {
            Assert.Contains($"THROW {code}", MyobTimesheetPushSchema.VerifySql, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", MyobTimesheetPushSchema.ApplySql, StringComparison.Ordinal);
        }

        Assert.Contains("OBJECT_ID(N'dbo.MyobTimesheetPush', N'U') IS NULL", MyobTimesheetPushSchema.ApplySql, StringComparison.Ordinal);
        // 并发保险：同一 (公司文件, 周期) 最多一行 Running 的过滤唯一索引，建表与校验都要有。
        Assert.Contains("CREATE UNIQUE NONCLUSTERED INDEX [UX_MyobTimesheetPush_Running]", MyobTimesheetPushSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("WHERE [Status] = N'Running'", MyobTimesheetPushSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("UX_MyobTimesheetPush_Running", MyobTimesheetPushSchema.VerifySql, StringComparison.Ordinal);
        Assert.Contains("Myob.Timesheet.Push", MyobTimesheetPushSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("WHERE NOT EXISTS", MyobTimesheetPushSchema.ApplySql, StringComparison.Ordinal);
        Assert.DoesNotContain("HbwebSysRolePermissions", MyobTimesheetPushSchema.ApplySql, StringComparison.Ordinal);
        Assert.DoesNotContain("DROP ", MyobTimesheetPushSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("UPDATE ", MyobTimesheetPushSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("DELETE ", MyobTimesheetPushSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("ALTER TABLE", MyobTimesheetPushSchema.ApplySql, StringComparison.OrdinalIgnoreCase);

        Assert.Contains(
            SchemaMigrationCoordinator.MainMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.MyobTimesheetPushMigrationId
        );
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.MyobTimesheetPushMigrationId
        );
    }

    [Fact]
    public void MyobPayslipExportSchema_错误号自成一段_加列与权限入库幂等_只在Main迁移链_不授予角色_不含工资内容列()
    {
        // 54390–54399 为 MYOB 工资单导出专用，不得与 54370–54373（工资单查看记录）、54380–54382（用户偏好）冲突。
        foreach (var code in new[] { "54390", "54391", "54392" })
        {
            Assert.Contains($"THROW {code}", MyobPayslipExportSchema.VerifySql, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", MyobPayslipExportSchema.ApplySql, StringComparison.Ordinal);
        }

        Assert.Contains("COL_LENGTH(N'dbo.MyobPayslipViewLog', N'Action') IS NULL", MyobPayslipExportSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("COL_LENGTH(N'dbo.MyobPayslipViewLog', N'Recipient') IS NULL", MyobPayslipExportSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("Myob.Payslip.Download", MyobPayslipExportSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("Myob.Payslip.Email", MyobPayslipExportSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("WHERE NOT EXISTS", MyobPayslipExportSchema.ApplySql, StringComparison.Ordinal);
        Assert.DoesNotContain("HbwebSysRolePermissions", MyobPayslipExportSchema.ApplySql, StringComparison.Ordinal);
        Assert.DoesNotContain("DROP ", MyobPayslipExportSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("UPDATE ", MyobPayslipExportSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("DELETE ", MyobPayslipExportSchema.ApplySql, StringComparison.OrdinalIgnoreCase);

        Assert.Contains(
            SchemaMigrationCoordinator.MainMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.MyobPayslipExportMigrationId
        );
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.MyobPayslipExportMigrationId
        );
    }

    [Fact]
    public void MyobEmployeeSyncBatchSchema_错误号自成一段_建表幂等_只在Main迁移链_不改既有表()
    {
        // 54360–54369 为 MYOB 同步批次专用，不得与 54340–54345（员工绑定）、54350–54352（工资类别映射）冲突。
        foreach (var code in new[] { "54360", "54361", "54362", "54363" })
        {
            Assert.Contains($"THROW {code}", MyobEmployeeSyncBatchSchema.VerifySql, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", MyobEmployeeSyncBatchSchema.ApplySql, StringComparison.Ordinal);
        }

        Assert.Contains("IF OBJECT_ID(N'dbo.MyobEmployeeSyncBatch', N'U') IS NULL", MyobEmployeeSyncBatchSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[ChangesJson] nvarchar(max) NOT NULL", MyobEmployeeSyncBatchSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[CreatedAt] DESC", MyobEmployeeSyncBatchSchema.ApplySql, StringComparison.Ordinal);
        // nvarchar(max) 的 sys.columns.max_length 为 -1，签名校验必须按它比对。
        Assert.Contains("N'ChangesJson', N'nvarchar', -1, 0", MyobEmployeeSyncBatchSchema.VerifySql, StringComparison.Ordinal);
        // 只建表：不改既有表、不删数据、不写权限表。
        Assert.DoesNotContain("ALTER TABLE", MyobEmployeeSyncBatchSchema.ApplySql, StringComparison.Ordinal);
        Assert.DoesNotContain("DROP ", MyobEmployeeSyncBatchSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("HbwebSysPermissions", MyobEmployeeSyncBatchSchema.ApplySql, StringComparison.Ordinal);

        Assert.Contains(
            SchemaMigrationCoordinator.MainMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.MyobEmployeeSyncBatchMigrationId
        );
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.MyobEmployeeSyncBatchMigrationId
        );
    }

    [Fact]
    public void MyobPayCategoryCasualSchema_只加两个可空列_幂等_只在Main迁移链_不动既有数据()
    {
        // 54353 / 54354 沿用工资类别映射段（54350–54359），不与 54350–54352 冲突。
        foreach (var code in new[] { "54353", "54354" })
        {
            Assert.Contains($"THROW {code}", MyobPayCategoryCasualSchema.VerifySql, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", MyobPayCategoryCasualSchema.ApplySql, StringComparison.Ordinal);
        }

        // 列不存在才加（可重复执行）；两列都可空，旧版主 API 不认识也能照常读写。
        Assert.Contains("COL_LENGTH(N'dbo.MyobPayCategoryMapping', N'SaturdayCasualUid') IS NULL", MyobPayCategoryCasualSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("COL_LENGTH(N'dbo.MyobPayCategoryMapping', N'SundayCasualUid') IS NULL", MyobPayCategoryCasualSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[SaturdayCasualUid] nvarchar(50) NULL", MyobPayCategoryCasualSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[SundayCasualUid] nvarchar(50) NULL", MyobPayCategoryCasualSchema.ApplySql, StringComparison.Ordinal);
        Assert.DoesNotContain("DROP ", MyobPayCategoryCasualSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("UPDATE ", MyobPayCategoryCasualSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("DELETE ", MyobPayCategoryCasualSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("HbwebSysPermissions", MyobPayCategoryCasualSchema.ApplySql, StringComparison.Ordinal);

        Assert.Contains(
            SchemaMigrationCoordinator.MainMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.MyobPayCategoryCasualMigrationId
        );
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.MyobPayCategoryCasualMigrationId
        );
    }

    [Fact]
    public void MyobPayCategoryPublicHolidaySchema_只加两个可空列_幂等_只在Main迁移链_不动既有数据()
    {
        // 54355 / 54356 沿用工资类别映射段（54350–54359），不与 54350–54354 冲突。
        foreach (var code in new[] { "54355", "54356" })
        {
            Assert.Contains($"THROW {code}", MyobPayCategoryPublicHolidaySchema.VerifySql, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", MyobPayCategoryPublicHolidaySchema.ApplySql, StringComparison.Ordinal);
        }

        // 列不存在才加（可重复执行）；两列都可空，旧版主 API 不认识也能照常读写。
        Assert.Contains("COL_LENGTH(N'dbo.MyobPayCategoryMapping', N'PublicHolidayUid') IS NULL", MyobPayCategoryPublicHolidaySchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("COL_LENGTH(N'dbo.MyobPayCategoryMapping', N'PublicHolidayCasualUid') IS NULL", MyobPayCategoryPublicHolidaySchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[PublicHolidayUid] nvarchar(50) NULL", MyobPayCategoryPublicHolidaySchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[PublicHolidayCasualUid] nvarchar(50) NULL", MyobPayCategoryPublicHolidaySchema.ApplySql, StringComparison.Ordinal);
        Assert.DoesNotContain("DROP ", MyobPayCategoryPublicHolidaySchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("UPDATE ", MyobPayCategoryPublicHolidaySchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("DELETE ", MyobPayCategoryPublicHolidaySchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("HbwebSysPermissions", MyobPayCategoryPublicHolidaySchema.ApplySql, StringComparison.Ordinal);

        Assert.Contains(
            SchemaMigrationCoordinator.MainMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.MyobPayCategoryPublicHolidayMigrationId
        );
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.MyobPayCategoryPublicHolidayMigrationId
        );
    }

    [Fact]
    public void SmsSendLogSchema_错误号自成一段_建表幂等_只在Main迁移链_不存号码明文和正文()
    {
        // 54410–54414 自成一段，与 MYOB Timesheet 推送的 54400–54405 不冲突。
        foreach (var code in new[] { "54410", "54411", "54412", "54413", "54414" })
        {
            Assert.Contains($"THROW {code}", SmsSendLogSchema.VerifySql, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", SmsSendLogSchema.ApplySql, StringComparison.Ordinal);
        }

        // 表和索引都是不存在才建（可重复执行）；只新建，不删不改既有数据。
        Assert.Contains("OBJECT_ID(N'dbo.SmsSendLog', N'U') IS NULL", SmsSendLogSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("IX_SmsSendLog_Phone", SmsSendLogSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("IX_SmsSendLog_Created", SmsSendLogSchema.ApplySql, StringComparison.Ordinal);
        Assert.DoesNotContain("DROP ", SmsSendLogSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("UPDATE ", SmsSendLogSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("DELETE ", SmsSendLogSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("HbwebSysPermissions", SmsSendLogSchema.ApplySql, StringComparison.Ordinal);

        // 记录表里没有手机号明文与短信正文的列：只有哈希和打码号码。
        Assert.Contains("[PhoneHash]", SmsSendLogSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[PhoneMask]", SmsSendLogSchema.ApplySql, StringComparison.Ordinal);
        Assert.DoesNotContain("[Phone]", SmsSendLogSchema.ApplySql, StringComparison.Ordinal);
        Assert.DoesNotContain("[Body]", SmsSendLogSchema.ApplySql, StringComparison.Ordinal);
        Assert.DoesNotContain("[Message]", SmsSendLogSchema.ApplySql, StringComparison.Ordinal);

        Assert.Contains(
            SchemaMigrationCoordinator.MainMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.SmsSendLogMigrationId
        );
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.SmsSendLogMigrationId
        );
    }

    [Fact]
    public void AttendanceSettingsSingleActiveSchema_错误号自成一段_只加索引_先查重不删数据_只在Main迁移链()
    {
        // 54420–54423 自成一段：Apply 内 54420/54421，Verify 内 54422/54423，互不混用。
        foreach (var code in new[] { "54420", "54421" })
        {
            Assert.Contains($"THROW {code}", AttendanceSettingsSingleActiveSchema.ApplySql, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", AttendanceSettingsSingleActiveSchema.VerifySql, StringComparison.Ordinal);
        }
        foreach (var code in new[] { "54422", "54423" })
        {
            Assert.Contains($"THROW {code}", AttendanceSettingsSingleActiveSchema.VerifySql, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", AttendanceSettingsSingleActiveSchema.ApplySql, StringComparison.Ordinal);
        }

        // 索引不存在才建（可重复执行），建之前先查重；绝不删除、改写或合并任何设置行。
        Assert.Contains("UX_AttendanceSettings_SingleActive", AttendanceSettingsSingleActiveSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("CREATE UNIQUE NONCLUSTERED INDEX", AttendanceSettingsSingleActiveSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("WHERE [IsDeleted] = 0", AttendanceSettingsSingleActiveSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("> 1", AttendanceSettingsSingleActiveSchema.ApplySql, StringComparison.Ordinal);
        Assert.DoesNotContain("DROP ", AttendanceSettingsSingleActiveSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("UPDATE ", AttendanceSettingsSingleActiveSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("DELETE ", AttendanceSettingsSingleActiveSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("INSERT ", AttendanceSettingsSingleActiveSchema.ApplySql, StringComparison.OrdinalIgnoreCase);

        Assert.Contains(
            SchemaMigrationCoordinator.MainMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.AttendanceSettingsSingleActiveMigrationId
        );
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.AttendanceSettingsSingleActiveMigrationId
        );
    }

    [Fact]
    public void PosReceiptShareLinkSchema_错误号自成一段_建表幂等_只在Main迁移链_不存令牌明文()
    {
        // 54430–54434 自成一段，与考勤设置的 54420–54423 不冲突。
        foreach (var code in new[] { "54430", "54431", "54432", "54433", "54434" })
        {
            Assert.Contains($"THROW {code}", PosReceiptShareLinkSchema.VerifySql, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", PosReceiptShareLinkSchema.ApplySql, StringComparison.Ordinal);
        }

        // 表和索引都是不存在才建（可重复执行）；只新建，不删不改既有数据。
        Assert.Contains("OBJECT_ID(N'dbo.PosReceiptShareLink', N'U') IS NULL", PosReceiptShareLinkSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("UX_PosReceiptShareLink_TokenHash", PosReceiptShareLinkSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("CREATE UNIQUE NONCLUSTERED INDEX", PosReceiptShareLinkSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("IX_PosReceiptShareLink_Order", PosReceiptShareLinkSchema.ApplySql, StringComparison.Ordinal);
        Assert.DoesNotContain("DROP ", PosReceiptShareLinkSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("UPDATE ", PosReceiptShareLinkSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("DELETE ", PosReceiptShareLinkSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("HbwebSysPermissions", PosReceiptShareLinkSchema.ApplySql, StringComparison.Ordinal);

        // 只有令牌哈希列和 DataProtection 密文列，没有令牌明文列。
        Assert.Contains("[TokenHash]", PosReceiptShareLinkSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[TokenProtected]", PosReceiptShareLinkSchema.ApplySql, StringComparison.Ordinal);
        Assert.DoesNotContain("[Token]", PosReceiptShareLinkSchema.ApplySql, StringComparison.Ordinal);

        Assert.Contains(
            SchemaMigrationCoordinator.MainMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.PosReceiptShareLinkMigrationId
        );
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.PosReceiptShareLinkMigrationId
        );
    }

    [Fact]
    public void PlanogramSchema_错误号自成一段_六张表幂等新建_只在Main迁移链_权限码不授予角色()
    {
        // 54440–54444 自成一段，与在线小票的 54430–54434 不冲突；只出现在 VerifySql，不出现在 ApplySql。
        foreach (var code in new[] { "54440", "54441", "54442", "54443", "54444" })
        {
            Assert.Contains($"THROW {code}", PlanogramSchema.VerifySql, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", PlanogramSchema.ApplySql, StringComparison.Ordinal);
        }

        // 七张表都是不存在才建（可重复执行），唯一索引与普通索引同样不存在才建。
        foreach (var table in new[]
                 {
                     "PlanogramShelfModel", "PlanogramHookModel", "ProductDisplaySpec",
                     "Planogram", "PlanogramItem", "PlanogramVersion",
                 })
        {
            Assert.Contains($"OBJECT_ID(N'dbo.{table}', N'U') IS NULL", PlanogramSchema.ApplySql, StringComparison.Ordinal);
            Assert.Contains($"CONSTRAINT [PK_{table}] PRIMARY KEY", PlanogramSchema.ApplySql, StringComparison.Ordinal);
            Assert.Contains($"OBJECT_ID(N'dbo.{table}', N'U') IS NULL", PlanogramSchema.VerifySql, StringComparison.Ordinal);
        }

        foreach (var index in new[]
                 {
                     "UX_PlanogramShelfModel_Code", "UX_PlanogramHookModel_Code", "UX_PlanogramVersion_Plan_Version",
                     "IX_Planogram_ShelfModel", "IX_PlanogramItem_Plan", "IX_PlanogramItem_Product", "IX_PlanogramItem_Hook",
                 })
        {
            Assert.Contains(index, PlanogramSchema.ApplySql, StringComparison.Ordinal);
            Assert.Contains(index, PlanogramSchema.VerifySql, StringComparison.Ordinal);
        }

        // 方案不绑定分店：方案头没有 StoreCode 列；挂钩型号有价签底边高度列（默认 10）。
        Assert.DoesNotContain("[StoreCode]", PlanogramSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[TagBottomAboveArmMm] decimal(6,2) NOT NULL CONSTRAINT [DF_PlanogramHookModel_TagBottomAboveArmMm] DEFAULT (10)",
            PlanogramSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[GapXMm] int NOT NULL CONSTRAINT [DF_Planogram_GapXMm] DEFAULT (10)", PlanogramSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[GapYMm] int NOT NULL CONSTRAINT [DF_Planogram_GapYMm] DEFAULT (10)", PlanogramSchema.ApplySql, StringComparison.Ordinal);

        // 只新建表 + 插入权限：不删不改既有数据，不碰角色权限表（默认不授予任何角色）。
        Assert.DoesNotContain("DROP ", PlanogramSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("UPDATE ", PlanogramSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("DELETE ", PlanogramSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("ALTER ", PlanogramSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("HbwebSysRolePermissions", PlanogramSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[dbo].[HbwebSysPermissions]", PlanogramSchema.ApplySql, StringComparison.Ordinal);
        foreach (var code in new[] { "Planogram.View", "Planogram.Edit", "Planogram.Manage" })
        {
            Assert.Contains($"N'{code}'", PlanogramSchema.ApplySql, StringComparison.Ordinal);
        }

        Assert.Contains(
            SchemaMigrationCoordinator.MainMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.PlanogramMigrationId
        );
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.PlanogramMigrationId
        );
    }

    [Fact]
    public void StaffNotificationSchema_错误号自成一段_三张表幂等新建_只在Main迁移链_不存明文和正文()
    {
        // 54450–54461：只在 VerifySql 里出现，ApplySql 里不能有（建表失败要直接抛真实错误，不能被门禁错误号掩盖）。
        for (var code = 54450; code <= 54461; code++)
        {
            Assert.Contains($"THROW {code}", StaffNotificationSchema.VerifySql, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", StaffNotificationSchema.ApplySql, StringComparison.Ordinal);
        }

        foreach (var table in new[] { "StaffNotificationTemplate", "StaffNotificationBatch", "StaffNotificationRecipient" })
        {
            Assert.Contains($"OBJECT_ID(N'dbo.{table}', N'U') IS NULL", StaffNotificationSchema.ApplySql, StringComparison.Ordinal);
            Assert.Contains($"CONSTRAINT [PK_{table}] PRIMARY KEY", StaffNotificationSchema.ApplySql, StringComparison.Ordinal);
            Assert.Contains($"OBJECT_ID(N'dbo.{table}', N'U') IS NULL", StaffNotificationSchema.VerifySql, StringComparison.Ordinal);
        }

        foreach (var index in new[] { "UX_StaffNotificationTemplate_Key", "IX_StaffNotificationBatch_Created", "IX_StaffNotificationRecipient_Batch" })
        {
            Assert.Contains(index, StaffNotificationSchema.ApplySql, StringComparison.Ordinal);
            Assert.Contains(index, StaffNotificationSchema.VerifySql, StringComparison.Ordinal);
        }
        Assert.Contains("CREATE UNIQUE NONCLUSTERED INDEX [UX_StaffNotificationTemplate_Key]", StaffNotificationSchema.ApplySql, StringComparison.Ordinal);

        // 只建表，不动既有表、不碰权限表；收件人表只存打码号码，不存明文、正文和密码。
        Assert.DoesNotContain("DROP ", StaffNotificationSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("UPDATE ", StaffNotificationSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("DELETE ", StaffNotificationSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("ALTER ", StaffNotificationSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("HbwebSysPermissions", StaffNotificationSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[EmailMask]", StaffNotificationSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[PhoneMask]", StaffNotificationSchema.ApplySql, StringComparison.Ordinal);
        foreach (var forbidden in new[] { "[Email]", "[Phone]", "[Password]", "[Body]", "[PlainText]" })
        {
            Assert.DoesNotContain(forbidden, StaffNotificationSchema.ApplySql, StringComparison.Ordinal);
        }

        Assert.Contains(
            SchemaMigrationCoordinator.MainMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.StaffNotificationMigrationId
        );
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.StaffNotificationMigrationId
        );
    }

    [Fact]
    public void StaffNotificationSmsSenderSchema_错误号接在员工通知之后_只加一个可空列_只在Main迁移链()
    {
        // 54462 批次表缺失（Apply / Verify 都有），54463 列签名不兼容（只在只读门禁里）。
        Assert.Contains("THROW 54462", StaffNotificationSmsSenderSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("THROW 54462", StaffNotificationSmsSenderSchema.VerifySql, StringComparison.Ordinal);
        Assert.Contains("THROW 54463", StaffNotificationSmsSenderSchema.VerifySql, StringComparison.Ordinal);
        Assert.DoesNotContain("THROW 54463", StaffNotificationSmsSenderSchema.ApplySql, StringComparison.Ordinal);

        // 幂等：列已存在就不再加；只加一个可空 nvarchar(32) 列，不动其它列。
        Assert.Contains("COL_LENGTH(N'dbo.StaffNotificationBatch', N'SmsSenderId') IS NULL", StaffNotificationSmsSenderSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("ADD [SmsSenderId] nvarchar(32) NULL", StaffNotificationSmsSenderSchema.ApplySql, StringComparison.Ordinal);
        foreach (var forbidden in new[] { "DROP ", "UPDATE ", "DELETE ", "CREATE TABLE", "ALTER COLUMN" })
        {
            Assert.DoesNotContain(forbidden, StaffNotificationSmsSenderSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        }

        // 只读门禁：nvarchar(32) 的字节长度是 64，且必须可空（历史批次没有值）。
        Assert.Contains("c.[max_length] = 64", StaffNotificationSmsSenderSchema.VerifySql, StringComparison.Ordinal);
        Assert.Contains("c.[is_nullable] = 1", StaffNotificationSmsSenderSchema.VerifySql, StringComparison.Ordinal);

        Assert.Contains(
            SchemaMigrationCoordinator.MainMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.StaffNotificationSmsSenderMigrationId
        );
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.StaffNotificationSmsSenderMigrationId
        );
    }

    [Fact]
    public void SupplierPreorderHqAdjustSchema_错误号接在预订单之后_只加三个可空列_只在Main迁移链()
    {
        // 54010 订货行表缺失（Apply / Verify 都有），54011 列签名不兼容（只在只读门禁里）。
        Assert.Contains("THROW 54010", SupplierPreorderHqAdjustSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("THROW 54010", SupplierPreorderHqAdjustSchema.VerifySql, StringComparison.Ordinal);
        Assert.Contains("THROW 54011", SupplierPreorderHqAdjustSchema.VerifySql, StringComparison.Ordinal);
        Assert.DoesNotContain("THROW 54011", SupplierPreorderHqAdjustSchema.ApplySql, StringComparison.Ordinal);

        // 幂等：三列各自先判断是否存在；只加可空列，不动既有列和数据。
        foreach (var column in new[] { "HqOriginalCartons", "HqAdjustedAtUtc", "HqAdjustedBy" })
        {
            Assert.Contains($"COL_LENGTH(N'dbo.SupplierPreorderStoreOrderLine', N'{column}') IS NULL", SupplierPreorderHqAdjustSchema.ApplySql, StringComparison.Ordinal);
        }

        Assert.Contains("ADD [HqOriginalCartons] int NULL", SupplierPreorderHqAdjustSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("ADD [HqAdjustedAtUtc] datetime2 NULL", SupplierPreorderHqAdjustSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("ADD [HqAdjustedBy] nvarchar(100) NULL", SupplierPreorderHqAdjustSchema.ApplySql, StringComparison.Ordinal);
        foreach (var forbidden in new[] { "DROP ", "UPDATE ", "DELETE ", "CREATE TABLE", "ALTER COLUMN" })
        {
            Assert.DoesNotContain(forbidden, SupplierPreorderHqAdjustSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        }

        // 只读门禁：nvarchar(100) 的字节长度是 200，三列都必须可空。
        Assert.Contains("N'nvarchar', 200, 1", SupplierPreorderHqAdjustSchema.VerifySql, StringComparison.Ordinal);
        Assert.Contains("c.[is_nullable] <> expected.[is_nullable]", SupplierPreorderHqAdjustSchema.VerifySql, StringComparison.Ordinal);

        Assert.Contains(
            SchemaMigrationCoordinator.MainMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.SupplierPreorderHqAdjustMigrationId
        );
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.SupplierPreorderHqAdjustMigrationId
        );
    }

    [Fact]
    public void PackingSchema_错误号自成一段_七张表幂等新建_箱号托盘号位置条码唯一_权限码随迁移入库_只在Main迁移链()
    {
        // 54480–54482 自成一段（紧接分店特殊商品分类的 54470–54474 及其预留段），只出现在 VerifySql。
        foreach (var code in new[] { "54480", "54481", "54482" })
        {
            Assert.Contains($"THROW {code}", PackingSchema.VerifySql, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", PackingSchema.ApplySql, StringComparison.Ordinal);
        }

        // 七张表都是不存在才建（可重复执行），并且都进只读校验。
        foreach (var table in new[]
                 {
                     "PackCarton",
                     "PackCartonItem",
                     "PackPallet",
                     "PackCarrier",
                     "PackLocation",
                     "PackEvent",
                     "PackSequence",
                 })
        {
            Assert.Contains($"OBJECT_ID(N'dbo.{table}', N'U') IS NULL", PackingSchema.ApplySql, StringComparison.Ordinal);
            Assert.Contains($"CONSTRAINT [PK_{table}] PRIMARY KEY", PackingSchema.ApplySql, StringComparison.Ordinal);
            Assert.Contains($"OBJECT_ID(N'dbo.{table}', N'U') IS NULL", PackingSchema.VerifySql, StringComparison.Ordinal);
            Assert.Contains($"OBJECT_ID(N'dbo.{table}') AND [type] = N'PK'", PackingSchema.VerifySql, StringComparison.Ordinal);
        }

        // 箱号、托盘号、位置条码是标签上的条码内容，运输公司名称、同店位置名称供选择：都必须唯一，校验里同样锁定。
        foreach (var index in new[]
                 {
                     "UX_PackCarton_CartonNo",
                     "UX_PackPallet_PalletNo",
                     "UX_PackCarrier_Name",
                     "UX_PackLocation_Owner_Name",
                     "UX_PackLocation_Barcode",
                 })
        {
            Assert.Contains($"CREATE UNIQUE NONCLUSTERED INDEX [{index}]", PackingSchema.ApplySql, StringComparison.Ordinal);
            Assert.Contains($"[name] = N'{index}' AND [is_unique] = 1", PackingSchema.VerifySql, StringComparison.Ordinal);
        }

        // 位置查询按商品找箱的索引。
        Assert.Contains("IX_PackCartonItem_Product", PackingSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("IX_PackCartonItem_Product", PackingSchema.VerifySql, StringComparison.Ordinal);
        Assert.Contains("PRIMARY KEY CLUSTERED ([CartonGUID], [ProductCode])", PackingSchema.ApplySql, StringComparison.Ordinal);

        // 新权限码随迁移幂等入库（启动不跑种子），文案与种子保持一致。
        Assert.Contains("WHERE NOT EXISTS", PackingSchema.ApplySql, StringComparison.Ordinal);
        foreach (var permissionCode in new[]
                 {
                     BlazorApp.Shared.Constants.Permissions.Warehouse.Packing,
                     BlazorApp.Shared.Constants.Permissions.StorePacking.Use,
                 })
        {
            Assert.Contains($"N'{permissionCode}'", PackingSchema.ApplySql, StringComparison.Ordinal);
            var seed = BlazorApp.Shared.Constants.PermissionSeedData.AllPermissions.Single(item => item.Code == permissionCode);
            Assert.Contains($"N'{seed.Name}'", PackingSchema.ApplySql, StringComparison.Ordinal);
            Assert.Contains($"N'{seed.Description}'", PackingSchema.ApplySql, StringComparison.Ordinal);
        }

        // 纯新增：不动既有表，不删不改数据。
        Assert.DoesNotContain("DROP ", PackingSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("UPDATE ", PackingSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("DELETE ", PackingSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("ALTER ", PackingSchema.ApplySql, StringComparison.OrdinalIgnoreCase);

        Assert.Contains(
            SchemaMigrationCoordinator.MainMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.ScanPackingMigrationId
        );
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.ScanPackingMigrationId
        );
    }

    [Fact]
    public void WarehouseOrderPickRecordCartonSchema_只加一个可空列_幂等_错误号紧接扫码打包_只在Main迁移链且排在扫码打包之后()
    {
        // 54483 紧接扫码打包的 54480–54482，只出现在 VerifySql。
        Assert.Contains("THROW 54483", WarehouseOrderPickRecordCartonSchema.VerifySql, StringComparison.Ordinal);
        Assert.DoesNotContain("THROW 54483", WarehouseOrderPickRecordCartonSchema.ApplySql, StringComparison.Ordinal);

        // 幂等：列存在就跳过；只 ADD 一个可空列。
        Assert.Contains(
            "IF COL_LENGTH(N'dbo.WarehouseOrderPickRecord', N'CartonGUID') IS NULL",
            WarehouseOrderPickRecordCartonSchema.ApplySql,
            StringComparison.Ordinal
        );
        Assert.Contains(
            "ADD [CartonGUID] nvarchar(50) NULL",
            WarehouseOrderPickRecordCartonSchema.ApplySql,
            StringComparison.Ordinal
        );
        Assert.Equal(1, CountOccurrences(WarehouseOrderPickRecordCartonSchema.ApplySql, "ALTER TABLE"));
        Assert.DoesNotContain("DROP ", WarehouseOrderPickRecordCartonSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("UPDATE ", WarehouseOrderPickRecordCartonSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("DELETE ", WarehouseOrderPickRecordCartonSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("ALTER COLUMN", WarehouseOrderPickRecordCartonSchema.ApplySql, StringComparison.OrdinalIgnoreCase);

        // 校验：类型 nvarchar、字节长度 100（= nvarchar(50)）、可空。
        Assert.Contains("N'CartonGUID'", WarehouseOrderPickRecordCartonSchema.VerifySql, StringComparison.Ordinal);
        Assert.Contains("ty.[name] = N'nvarchar'", WarehouseOrderPickRecordCartonSchema.VerifySql, StringComparison.Ordinal);
        Assert.Contains("c.[max_length] = 100", WarehouseOrderPickRecordCartonSchema.VerifySql, StringComparison.Ordinal);
        Assert.Contains("c.[is_nullable] = 1", WarehouseOrderPickRecordCartonSchema.VerifySql, StringComparison.Ordinal);

        // 实体列与迁移一致：可空、长度 50。
        var column = typeof(BlazorApp.Shared.Models.WarehouseOrderPickRecord).GetProperty(
            nameof(BlazorApp.Shared.Models.WarehouseOrderPickRecord.CartonGUID)
        )!;
        var attribute = (SqlSugar.SugarColumn)column.GetCustomAttributes(typeof(SqlSugar.SugarColumn), false).Single();
        Assert.True(attribute.IsNullable);
        Assert.Equal(50, attribute.Length);

        var mainIds = SchemaMigrationCoordinator.MainMigrationSteps.Select(step => step.MigrationId).ToList();
        Assert.Contains(SchemaMigrationCoordinator.PickRecordCartonMigrationId, mainIds);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.PickRecordCartonMigrationId
        );
        // 排在拣货建表迁移与扫码打包迁移之后（列依赖已有的拣货记录表）。
        Assert.True(
            mainIds.IndexOf(SchemaMigrationCoordinator.PickRecordCartonMigrationId)
                > mainIds.IndexOf(SchemaMigrationCoordinator.WarehouseOrderPickingMigrationId)
        );
        Assert.True(
            mainIds.IndexOf(SchemaMigrationCoordinator.PickRecordCartonMigrationId)
                > mainIds.IndexOf(SchemaMigrationCoordinator.ScanPackingMigrationId)
        );
    }

    [Fact]
    public void PackBlankCartonsSchema_新批次表加五个可空列_幂等_错误号54484起_只在Main迁移链且排在扫码打包之后()
    {
        // 54484–54486 紧接拣货记录所装箱列的 54483，只出现在 VerifySql。
        foreach (var code in new[] { "54484", "54485", "54486" })
        {
            Assert.Contains($"THROW {code}", PackBlankCartonsSchema.VerifySql, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", PackBlankCartonsSchema.ApplySql, StringComparison.Ordinal);
        }

        // 幂等：表 / 列 / 索引存在就跳过；只新增，不改不删既有列和数据。
        Assert.Contains("IF OBJECT_ID(N'dbo.PackCartonBatch', N'U') IS NULL", PackBlankCartonsSchema.ApplySql, StringComparison.Ordinal);
        foreach (var column in new[] { "BatchGUID", "BatchSeq", "ActivatedAtUtc", "LabelPrintCount", "LabelPrintedAtUtc" })
        {
            Assert.Contains($"COL_LENGTH(N'dbo.PackCarton', N'{column}') IS NULL", PackBlankCartonsSchema.ApplySql, StringComparison.Ordinal);
            Assert.Contains($"N'{column}'", PackBlankCartonsSchema.VerifySql, StringComparison.Ordinal);
        }

        Assert.Contains("CREATE UNIQUE NONCLUSTERED INDEX [UX_PackCartonBatch_ClientRequestId]", PackBlankCartonsSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("CREATE NONCLUSTERED INDEX [IX_PackCarton_Batch]", PackBlankCartonsSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("WHERE [BatchGUID] IS NOT NULL", PackBlankCartonsSchema.ApplySql, StringComparison.Ordinal);
        Assert.DoesNotContain("DROP ", PackBlankCartonsSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("UPDATE ", PackBlankCartonsSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("DELETE ", PackBlankCartonsSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("ALTER COLUMN", PackBlankCartonsSchema.ApplySql, StringComparison.OrdinalIgnoreCase);

        // 实体列与迁移一致：PackCarton 新增的五列都可空。
        foreach (var name in new[]
        {
            nameof(BlazorApp.Shared.Models.PackCarton.BatchGUID),
            nameof(BlazorApp.Shared.Models.PackCarton.BatchSeq),
            nameof(BlazorApp.Shared.Models.PackCarton.ActivatedAtUtc),
            nameof(BlazorApp.Shared.Models.PackCarton.LabelPrintCount),
            nameof(BlazorApp.Shared.Models.PackCarton.LabelPrintedAtUtc),
        })
        {
            var property = typeof(BlazorApp.Shared.Models.PackCarton).GetProperty(name)!;
            var attribute = (SqlSugar.SugarColumn)property.GetCustomAttributes(typeof(SqlSugar.SugarColumn), false).Single();
            Assert.True(attribute.IsNullable, name);
        }

        var mainIds = SchemaMigrationCoordinator.MainMigrationSteps.Select(step => step.MigrationId).ToList();
        Assert.Contains(SchemaMigrationCoordinator.PackBlankCartonsMigrationId, mainIds);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.PackBlankCartonsMigrationId
        );
        Assert.True(
            mainIds.IndexOf(SchemaMigrationCoordinator.PackBlankCartonsMigrationId)
                > mainIds.IndexOf(SchemaMigrationCoordinator.ScanPackingMigrationId)
        );
    }

    [Fact]
    public void EmployeeProfileHireDateSchema_只加一个可空date列_幂等_不含破坏性语句_错误号54600起_只在Main迁移链且排在安卓原生策略作用域迁移之前()
    {
        // 54600 = 员工资料表缺失（Apply 与 Verify 都会抛），54601 = 列签名不兼容（只在 Verify）。
        Assert.Contains("THROW 54600", EmployeeProfileHireDateSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("THROW 54600", EmployeeProfileHireDateSchema.VerifySql, StringComparison.Ordinal);
        Assert.Contains("THROW 54601", EmployeeProfileHireDateSchema.VerifySql, StringComparison.Ordinal);
        Assert.DoesNotContain("THROW 54601", EmployeeProfileHireDateSchema.ApplySql, StringComparison.Ordinal);

        // 幂等：列不存在才加；且只有这一条 ALTER，类型 date、可空，不回填历史数据。
        Assert.Contains("COL_LENGTH(N'dbo.EmployeeProfile', N'HireDate') IS NULL", EmployeeProfileHireDateSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("ADD [HireDate] date NULL", EmployeeProfileHireDateSchema.ApplySql, StringComparison.Ordinal);
        Assert.Equal(1, System.Text.RegularExpressions.Regex.Matches(EmployeeProfileHireDateSchema.ApplySql, "ALTER TABLE").Count);
        foreach (var forbidden in new[] { "DROP ", "UPDATE ", "DELETE ", "TRUNCATE ", "INSERT " })
        {
            Assert.DoesNotContain(forbidden, EmployeeProfileHireDateSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        }

        // 校验锁定类型与可空性
        Assert.Contains("N'HireDate'", EmployeeProfileHireDateSchema.VerifySql, StringComparison.Ordinal);
        Assert.Contains("ty.[name] = N'date'", EmployeeProfileHireDateSchema.VerifySql, StringComparison.Ordinal);
        Assert.Contains("c.[is_nullable] = 1", EmployeeProfileHireDateSchema.VerifySql, StringComparison.Ordinal);

        // 实体上的列与迁移一致：可空 DateTime，库里是 date
        var property = typeof(BlazorApp.Shared.Models.EmployeeProfile).GetProperty("HireDate");
        Assert.NotNull(property);
        Assert.Equal(typeof(DateTime?), property!.PropertyType);

        // 只在 Main 迁移链，排在工资单快照之后（其后还有 iPad OTA 覆盖层迁移）
        var mainIds = SchemaMigrationCoordinator.MainMigrationSteps.Select(step => step.MigrationId).ToList();
        Assert.True(
            mainIds.IndexOf(SchemaMigrationCoordinator.EmployeeProfileHireDateMigrationId)
                > mainIds.IndexOf(SchemaMigrationCoordinator.MyobPayslipSnapshotMigrationId));
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.EmployeeProfileHireDateMigrationId);
    }

    [Fact]
    public void PosIpadOtaAssignmentSchema_新表幂等_CHECK与三个过滤唯一索引_错误号54700至54704_实体不进自动建表_只在Main迁移链()
    {
        // 54700–54704 只出现在 VerifySql；Apply 不抛这些号（建表失败由 SQL Server 自身错误冒泡）。
        foreach (var code in new[] { 54700, 54701, 54702, 54703, 54704 })
        {
            Assert.Contains($"THROW {code}", PosIpadOtaAssignmentSchema.VerifySql, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", PosIpadOtaAssignmentSchema.ApplySql, StringComparison.Ordinal);
        }

        // 幂等建表 + 约束 + 三个过滤唯一索引
        Assert.Contains("OBJECT_ID(N'dbo.PosIpadOtaAssignment', N'U') IS NULL", PosIpadOtaAssignmentSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("CK_PosIpadOtaAssignment_TargetType", PosIpadOtaAssignmentSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("CK_PosIpadOtaAssignment_Target]", PosIpadOtaAssignmentSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("CREATE UNIQUE NONCLUSTERED INDEX [UX_PosIpadOtaAssignment_Store]", PosIpadOtaAssignmentSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("CREATE UNIQUE NONCLUSTERED INDEX [UX_PosIpadOtaAssignment_Device]", PosIpadOtaAssignmentSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("CREATE UNIQUE NONCLUSTERED INDEX [UX_PosIpadOtaAssignment_Environment_PolicyVersion]", PosIpadOtaAssignmentSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("WHERE [Enabled] = 1 AND [IsDeleted] = 0 AND [TargetType] = N'store'", PosIpadOtaAssignmentSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("WHERE [Enabled] = 1 AND [IsDeleted] = 0 AND [TargetType] = N'device'", PosIpadOtaAssignmentSchema.ApplySql, StringComparison.Ordinal);
        foreach (var forbidden in new[] { "DROP ", "UPDATE ", "DELETE ", "TRUNCATE ", "INSERT ", "ALTER " })
        {
            Assert.DoesNotContain(forbidden, PosIpadOtaAssignmentSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        }

        // 实体每个属性都在建表与校验里出现；Platform 由后续迁移 20261130.001-pos-ipad-ota-platform 加列并校验。
        foreach (var property in typeof(BlazorApp.Shared.Models.HBweb.PosIpadOtaAssignment).GetProperties())
        {
            if (property.Name == nameof(BlazorApp.Shared.Models.HBweb.PosIpadOtaAssignment.Platform))
            {
                Assert.Contains("ADD [Platform] nvarchar(16) NOT NULL", PosIpadOtaPlatformSchema.ApplySql, StringComparison.Ordinal);
                Assert.Contains("(N'dbo.PosIpadOtaAssignment', N'Platform', 32, 0)", PosIpadOtaPlatformSchema.VerifySql, StringComparison.Ordinal);
                continue;
            }

            Assert.Contains($"[{property.Name}]", PosIpadOtaAssignmentSchema.ApplySql, StringComparison.Ordinal);
            Assert.Contains($"N'{property.Name}'", PosIpadOtaAssignmentSchema.VerifySql, StringComparison.Ordinal);
        }

        // 建表只由迁移负责：实体不能进 SqlSugarContext 的自动建表清单
        var contextSource = System.IO.File.ReadAllText(
            System.IO.Path.Combine(FindRepoRoot(), "services", "backend", "BlazorApp.Api", "Data", "SqlSugarContext.cs"));
        Assert.DoesNotContain("PosIpadOtaAssignment", contextSource, StringComparison.Ordinal);

        // 只在 Main 迁移链（之后又追加了「手填现金金额」「加班候选门槛」「缺勤待审设置」迁移，所以现在排在倒数第四）
        var mainIds = SchemaMigrationCoordinator.MainMigrationSteps.Select(step => step.MigrationId).ToList();
        Assert.Equal(SchemaMigrationCoordinator.PosIpadOtaAssignmentMigrationId, mainIds[^46]);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.PosIpadOtaAssignmentMigrationId);
    }

    [Fact]
    public void AttendancePayCashOverrideSchema_错误号54800至54803_新表幂等_唯一索引_只建一张表不改既有表_实体不进自动建表_只在Main迁移链且排在安卓原生策略作用域迁移之前()
    {
        // 54801–54803 只出现在 VerifySql；54800 是 Apply 的前置依赖检查（工资周期表必须已存在）。
        Assert.Contains("THROW 54800", AttendancePayCashOverrideSchema.ApplySql, StringComparison.Ordinal);
        Assert.DoesNotContain("THROW 54800", AttendancePayCashOverrideSchema.VerifySql, StringComparison.Ordinal);
        foreach (var code in new[] { 54801, 54802, 54803 })
        {
            Assert.Contains($"THROW {code}", AttendancePayCashOverrideSchema.VerifySql, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", AttendancePayCashOverrideSchema.ApplySql, StringComparison.Ordinal);
        }

        // 幂等建表 + 唯一索引（每人每期每档一条）
        Assert.Contains("OBJECT_ID(N'dbo.AttendancePayPeriodCashOverride', N'U') IS NULL", AttendancePayCashOverrideSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains(
            "CREATE UNIQUE NONCLUSTERED INDEX [UX_AttendancePayPeriodCashOverride_Store_Period_User_Bucket]",
            AttendancePayCashOverrideSchema.ApplySql,
            StringComparison.Ordinal);
        Assert.Contains("([StoreCode], [PeriodStart], [Weeks], [UserGuid], [Bucket])", AttendancePayCashOverrideSchema.ApplySql, StringComparison.Ordinal);

        // 只新建一张表：不得出现删表 / 改数据 / 改既有表（建表本身的 CREATE TABLE 与 CREATE INDEX 除外）。
        foreach (var forbidden in new[] { "DROP ", "UPDATE ", "DELETE ", "TRUNCATE ", "INSERT ", "ALTER " })
        {
            Assert.DoesNotContain(forbidden, AttendancePayCashOverrideSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        }

        // 实体每个属性都在建表里出现，列名也都在校验里出现
        foreach (var property in typeof(BlazorApp.Shared.Models.AttendancePayPeriodCashOverride).GetProperties())
        {
            Assert.Contains($"[{property.Name}]", AttendancePayCashOverrideSchema.ApplySql, StringComparison.Ordinal);
            Assert.Contains($"N'{property.Name}'", AttendancePayCashOverrideSchema.VerifySql, StringComparison.Ordinal);
        }

        // 建表只由迁移负责：实体不能进 SqlSugarContext 的自动建表清单
        var contextSource = System.IO.File.ReadAllText(
            System.IO.Path.Combine(FindRepoRoot(), "services", "backend", "BlazorApp.Api", "Data", "SqlSugarContext.cs"));
        Assert.DoesNotContain("AttendancePayPeriodCashOverride", contextSource, StringComparison.Ordinal);

        // 只在 Main 迁移链，且是最后一步
        var mainIds = SchemaMigrationCoordinator.MainMigrationSteps.Select(step => step.MigrationId).ToList();
        Assert.Equal(SchemaMigrationCoordinator.AttendancePayCashOverrideMigrationId, mainIds[^45]);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.AttendancePayCashOverrideMigrationId);
    }

    [Fact]
    public void AttendanceOvertimeThresholdSchema_错误号54900至54901_只加一列int非空默认15_幂等_无破坏性语句_只在Main迁移链()
    {
        Assert.Contains("THROW 54900", AttendanceOvertimeThresholdSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("THROW 54900", AttendanceOvertimeThresholdSchema.VerifySql, StringComparison.Ordinal);
        Assert.Contains("THROW 54901", AttendanceOvertimeThresholdSchema.VerifySql, StringComparison.Ordinal);
        Assert.DoesNotContain("THROW 54901", AttendanceOvertimeThresholdSchema.ApplySql, StringComparison.Ordinal);

        Assert.Contains("COL_LENGTH(N'dbo.AttendanceSettings', N'OvertimeThresholdMinutes') IS NULL", AttendanceOvertimeThresholdSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("ADD [OvertimeThresholdMinutes] int NOT NULL", AttendanceOvertimeThresholdSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("DEFAULT (15)", AttendanceOvertimeThresholdSchema.ApplySql, StringComparison.Ordinal);
        Assert.Equal(1, System.Text.RegularExpressions.Regex.Matches(AttendanceOvertimeThresholdSchema.ApplySql, "ALTER TABLE").Count);
        foreach (var forbidden in new[] { "DROP ", "DELETE ", "TRUNCATE", "UPDATE " })
        {
            Assert.DoesNotContain(forbidden, AttendanceOvertimeThresholdSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        }
        Assert.Contains("ty.[name] = N'int'", AttendanceOvertimeThresholdSchema.VerifySql, StringComparison.Ordinal);
        Assert.Contains("c.[is_nullable] = 0", AttendanceOvertimeThresholdSchema.VerifySql, StringComparison.Ordinal);

        var mainIds = SchemaMigrationCoordinator.MainMigrationSteps.Select(step => step.MigrationId).ToList();
        Assert.Equal(SchemaMigrationCoordinator.AttendanceOvertimeThresholdMigrationId, mainIds[^44]);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.AttendanceOvertimeThresholdMigrationId);
    }

    [Fact]
    public void AttendanceNoShowApprovalSchema_错误号54910至54911_只加两列非空带默认值_幂等_无破坏性语句_只在Main迁移链且排在安卓原生策略作用域迁移之前()
    {
        Assert.Contains("THROW 54910", AttendanceNoShowApprovalSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("THROW 54910", AttendanceNoShowApprovalSchema.VerifySql, StringComparison.Ordinal);
        Assert.Contains("THROW 54911", AttendanceNoShowApprovalSchema.VerifySql, StringComparison.Ordinal);
        Assert.DoesNotContain("THROW 54911", AttendanceNoShowApprovalSchema.ApplySql, StringComparison.Ordinal);

        Assert.Contains("COL_LENGTH(N'dbo.AttendanceSettings', N'NoShowApprovalEnabled') IS NULL", AttendanceNoShowApprovalSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("ADD [NoShowApprovalEnabled] bit NOT NULL", AttendanceNoShowApprovalSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("COL_LENGTH(N'dbo.AttendanceSettings', N'NoShowGraceMinutes') IS NULL", AttendanceNoShowApprovalSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("ADD [NoShowGraceMinutes] int NOT NULL", AttendanceNoShowApprovalSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("DEFAULT (1)", AttendanceNoShowApprovalSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("DEFAULT (60)", AttendanceNoShowApprovalSchema.ApplySql, StringComparison.Ordinal);
        Assert.Equal(2, System.Text.RegularExpressions.Regex.Matches(AttendanceNoShowApprovalSchema.ApplySql, "ALTER TABLE").Count);
        foreach (var forbidden in new[] { "DROP ", "DELETE ", "TRUNCATE", "UPDATE " })
        {
            Assert.DoesNotContain(forbidden, AttendanceNoShowApprovalSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        }
        Assert.Contains("ty.[name] = N'bit'", AttendanceNoShowApprovalSchema.VerifySql, StringComparison.Ordinal);
        Assert.Contains("ty.[name] = N'int'", AttendanceNoShowApprovalSchema.VerifySql, StringComparison.Ordinal);

        var mainIds = SchemaMigrationCoordinator.MainMigrationSteps.Select(step => step.MigrationId).ToList();
        Assert.Equal(SchemaMigrationCoordinator.AttendanceNoShowApprovalMigrationId, mainIds[^43]);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.AttendanceNoShowApprovalMigrationId);
    }

    [Fact]
    public void PosIpadOtaPlatformSchema_错误号54920至54923_三表加平台列_按平台重建唯一索引_只拆两个旧索引_只在Main迁移链且排在安卓原生策略作用域迁移之前()
    {
        var apply = PosIpadOtaPlatformSchema.ApplySql;
        var verify = PosIpadOtaPlatformSchema.VerifySql;
        Assert.Contains("THROW 54920", apply, StringComparison.Ordinal);
        foreach (var code in new[] { "THROW 54920", "THROW 54921", "THROW 54922", "THROW 54923" })
        {
            Assert.Contains(code, verify, StringComparison.Ordinal);
        }

        // 三张表都加带默认值 ios 的非空 Platform 列，存量行即为 iPad；COL_LENGTH 判断保证幂等。
        foreach (var table in new[] { "PosIpadOtaRelease", "PosIpadOtaRollout", "PosIpadOtaAssignment" })
        {
            Assert.Contains($"COL_LENGTH(N'dbo.{table}', N'Platform') IS NULL", apply, StringComparison.Ordinal);
            Assert.Contains($"CONSTRAINT [DF_{table}_Platform] DEFAULT (N'ios')", apply, StringComparison.Ordinal);
        }
        Assert.Contains("ADD [AndroidUpdateId] nvarchar(120) NULL", apply, StringComparison.Ordinal);
        Assert.Contains("ALTER COLUMN [IosUpdateId] nvarchar(120) NULL", apply, StringComparison.Ordinal);

        // 唯一索引沿用原名重建：基线迁移器按名字「不存在才建」，换名会把旧的单平台索引建回来。
        Assert.Contains("WHERE [IsDeleted] = 0 AND [IosUpdateId] IS NOT NULL", apply, StringComparison.Ordinal);
        Assert.Contains("WHERE [IsDeleted] = 0 AND [AndroidUpdateId] IS NOT NULL", apply, StringComparison.Ordinal);
        Assert.Contains("ON [dbo].[PosIpadOtaRollout]([Environment], [Platform])", apply, StringComparison.Ordinal);
        Assert.Contains("ON [dbo].[PosIpadOtaAssignment]([Environment], [Platform], [StoreGuid])", apply, StringComparison.Ordinal);
        Assert.Contains("CK_PosIpadOtaRelease_PlatformUpdate", apply, StringComparison.Ordinal);
        Assert.Contains("CK_PosIpadOtaRollout_Platform", apply, StringComparison.Ordinal);
        Assert.Contains("CK_PosIpadOtaAssignment_Platform", apply, StringComparison.Ordinal);

        // 唯一破坏性语句是拆三个要重建的旧索引（IosUpdate 可能在两处拆），不删数据、不改其他表。
        var drops = System.Text.RegularExpressions.Regex.Matches(apply, @"DROP INDEX \[(\w+)\]")
            .Select(match => match.Groups[1].Value)
            .Distinct()
            .OrderBy(name => name, StringComparer.Ordinal)
            .ToList();
        Assert.Equal(
            new[]
            {
                "UX_PosIpadOtaAssignment_Store",
                "UX_PosIpadOtaRelease_Environment_IosUpdate",
                "UX_PosIpadOtaRollout_Environment_Active",
            },
            drops
        );
        foreach (var forbidden in new[] { "DROP TABLE", "DROP COLUMN", "DELETE ", "TRUNCATE", "UPDATE " })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }

        var mainIds = SchemaMigrationCoordinator.MainMigrationSteps.Select(step => step.MigrationId).ToList();
        Assert.Equal(SchemaMigrationCoordinator.PosIpadOtaPlatformMigrationId, mainIds[^42]);
        Assert.True(
            mainIds.IndexOf(SchemaMigrationCoordinator.PosIpadOtaAssignmentMigrationId)
                < mainIds.IndexOf(SchemaMigrationCoordinator.PosIpadOtaPlatformMigrationId)
        );
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.PosIpadOtaPlatformMigrationId);
    }

    [Fact]
    public void AndroidNativeUpdatePolicyScopeSchema_错误号51894至51897_只加列与新表_不删数据_只在Main迁移链且晚于策略表迁移_排在名单续期迁移之前()
    {
        var apply = AndroidNativeUpdatePolicyScopeSchema.ApplySql;
        var verify = AndroidNativeUpdatePolicyScopeSchema.VerifySql;
        foreach (var code in new[] { "THROW 51894", "THROW 51895", "THROW 51896", "THROW 51897" })
        {
            Assert.Contains(code, verify, StringComparison.Ordinal);
        }
        // 前置表缺失时迁移自身也要报错，而不是静默建出悬空的目标表。
        Assert.Contains("THROW 51894", apply, StringComparison.Ordinal);

        // 策略表加带默认值 all 的非空作用域列（只改元数据，存量行即为 all），COL_LENGTH 判断保证幂等。
        Assert.Contains("COL_LENGTH(N'dbo.MobileAndroidNativeUpdatePolicy', N'TargetScope') IS NULL", apply, StringComparison.Ordinal);
        Assert.Contains("DEFAULT (N'all')", apply, StringComparison.Ordinal);
        Assert.Contains("CHECK ([TargetScope] IN (N'all', N'stores', N'devices'))", apply, StringComparison.Ordinal);

        // 目标表：门店与设备二选一由 CHECK 保证，按 PolicyId 建过滤索引。
        Assert.Contains("OBJECT_ID(N'dbo.MobileAndroidNativeUpdatePolicyTarget', N'U') IS NULL", apply, StringComparison.Ordinal);
        Assert.Contains("CK_MobileAndroidNativeUpdatePolicyTarget_Target", apply, StringComparison.Ordinal);
        Assert.Contains("IX_MobileAndroidNativeUpdatePolicyTarget_PolicyId", apply, StringComparison.Ordinal);

        // 只新增，不破坏：没有任何删除、截断、改写存量数据的语句，也不动旧策略表的列和索引。
        foreach (var forbidden in new[] { "DROP ", "DELETE FROM", "TRUNCATE", "UPDATE [", "ALTER COLUMN" })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }

        var mainIds = SchemaMigrationCoordinator.MainMigrationSteps.Select(step => step.MigrationId).ToList();
        Assert.Equal("20261202.001-android-native-update-policy-scope", SchemaMigrationCoordinator.AndroidNativeUpdatePolicyScopeMigrationId);
        Assert.Equal(SchemaMigrationCoordinator.AndroidNativeUpdatePolicyScopeMigrationId, mainIds[^41]);
        Assert.True(
            mainIds.IndexOf(SchemaMigrationCoordinator.MobileAndroidNativeUpdatePolicyMigrationId)
                < mainIds.IndexOf(SchemaMigrationCoordinator.AndroidNativeUpdatePolicyScopeMigrationId)
        );
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.AndroidNativeUpdatePolicyScopeMigrationId);
    }

    [Fact]
    public void FaceUnwelcomeRenewalSchema_错误号52840至52841_只加两个可空时间列_幂等_不回填不删数据_只在Main迁移链末尾且晚于人脸比对迁移()
    {
        var apply = FaceUnwelcomeRenewalSchema.ApplySql;
        var verify = FaceUnwelcomeRenewalSchema.VerifySql;
        // 52840 = 名单条目表缺失（Apply 与 Verify 都会抛），52841 = 列签名不兼容（只在 Verify）。
        Assert.Contains("THROW 52840", apply, StringComparison.Ordinal);
        Assert.Contains("THROW 52840", verify, StringComparison.Ordinal);
        Assert.Contains("THROW 52841", verify, StringComparison.Ordinal);
        Assert.DoesNotContain("THROW 52841", apply, StringComparison.Ordinal);

        // 两个可空 datetime2 列，各自用 COL_LENGTH 判断保证重复执行是空操作；可空且无默认值，只改元数据。
        Assert.Contains("COL_LENGTH(N'dbo.FaceUnwelcomeEntry', N'ActivatedAtUtc') IS NULL", apply, StringComparison.Ordinal);
        Assert.Contains("COL_LENGTH(N'dbo.FaceUnwelcomeEntry', N'PersonDeletedAtUtc') IS NULL", apply, StringComparison.Ordinal);
        Assert.Contains("ADD [ActivatedAtUtc] datetime2 NULL", apply, StringComparison.Ordinal);
        Assert.Contains("ADD [PersonDeletedAtUtc] datetime2 NULL", apply, StringComparison.Ordinal);
        Assert.DoesNotContain("NOT NULL", apply, StringComparison.Ordinal);
        Assert.DoesNotContain("DEFAULT", apply, StringComparison.OrdinalIgnoreCase);

        // 只新增，不破坏：不回填、不删除、不改既有列（存量条目的两列保持 NULL，由后台任务在到期时自愈）。
        foreach (var forbidden in new[] { "DROP ", "DELETE FROM", "TRUNCATE", "UPDATE ", "ALTER COLUMN" })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }

        // 只读门禁锁定两列的类型与可空性。
        Assert.Contains("c.[name] IN (N'ActivatedAtUtc', N'PersonDeletedAtUtc')", verify, StringComparison.Ordinal);
        Assert.Contains("ty.[name] = N'datetime2'", verify, StringComparison.Ordinal);
        Assert.Contains("c.[is_nullable] = 1", verify, StringComparison.Ordinal);

        var mainIds = SchemaMigrationCoordinator.MainMigrationSteps.Select(step => step.MigrationId).ToList();
        Assert.Equal("20261203.001-face-unwelcome-renewal", SchemaMigrationCoordinator.FaceUnwelcomeRenewalMigrationId);
        Assert.Equal(SchemaMigrationCoordinator.FaceUnwelcomeRenewalMigrationId, mainIds[^40]);
        Assert.True(
            mainIds.IndexOf(SchemaMigrationCoordinator.FaceMatchMigrationId)
                < mainIds.IndexOf(SchemaMigrationCoordinator.FaceUnwelcomeRenewalMigrationId)
        );
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.FaceUnwelcomeRenewalMigrationId);
    }

    [Fact]
    public void FaceStoreProfileEngineSchema_错误号52850至52851_只加一个带默认值与取值约束的列_幂等_不改现有数据_只在Main迁移链末尾且晚于人脸比对迁移()
    {
        var apply = FaceStoreProfileEngineSchema.ApplySql;
        var verify = FaceStoreProfileEngineSchema.VerifySql;
        // 52850 = 门店档案表缺失（Apply 与 Verify 都会抛），52851 = 列签名不兼容（只在 Verify）。
        Assert.Contains("THROW 52850", apply, StringComparison.Ordinal);
        Assert.Contains("THROW 52850", verify, StringComparison.Ordinal);
        Assert.Contains("THROW 52851", verify, StringComparison.Ordinal);
        Assert.DoesNotContain("THROW 52851", apply, StringComparison.Ordinal);

        // 一个 tinyint NOT NULL 列，默认 0（跟随接收服务配置），只允许 0 / 1 / 2；COL_LENGTH 判断保证重复执行是空操作。
        Assert.Contains("COL_LENGTH(N'dbo.FaceStoreProfile', N'Engine') IS NULL", apply, StringComparison.Ordinal);
        Assert.Contains("[Engine] tinyint NOT NULL", apply, StringComparison.Ordinal);
        Assert.Contains("CONSTRAINT [DF_FaceStoreProfile_Engine] DEFAULT (0)", apply, StringComparison.Ordinal);
        Assert.Contains("CHECK ([Engine] IN (0, 1, 2))", apply, StringComparison.Ordinal);

        // 只新增，不破坏：已有档案行得到默认值 0，行为与迁移前完全一样。
        foreach (var forbidden in new[] { "DROP ", "DELETE FROM", "TRUNCATE", "UPDATE ", "ALTER COLUMN" })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }

        // 只读门禁锁定列的类型与可空性。
        Assert.Contains("c.[name] = N'Engine'", verify, StringComparison.Ordinal);
        Assert.Contains("ty.[name] = N'tinyint'", verify, StringComparison.Ordinal);
        Assert.Contains("c.[is_nullable] = 0", verify, StringComparison.Ordinal);

        // 取值与共享常量一致。
        Assert.Equal(
            (0, 1, 2),
            (BlazorApp.Shared.Models.FaceStoreEngine.Default, BlazorApp.Shared.Models.FaceStoreEngine.Tencent, BlazorApp.Shared.Models.FaceStoreEngine.Local));

        var mainIds = SchemaMigrationCoordinator.MainMigrationSteps.Select(step => step.MigrationId).ToList();
        Assert.Equal("20261204.001-face-store-profile-engine", SchemaMigrationCoordinator.FaceStoreProfileEngineMigrationId);
        Assert.Equal(SchemaMigrationCoordinator.FaceStoreProfileEngineMigrationId, mainIds[^39]);
        Assert.True(
            mainIds.IndexOf(SchemaMigrationCoordinator.FaceMatchMigrationId)
                < mainIds.IndexOf(SchemaMigrationCoordinator.FaceStoreProfileEngineMigrationId)
        );
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.FaceStoreProfileEngineMigrationId);
    }

    [Fact]
    public void DeviceAgentSchema_错误号54930至54932_三张表幂等新建_各有过滤唯一索引_不动现有表_只在Main迁移链末尾()
    {
        var apply = DeviceAgentSchema.ApplySql;
        var verify = DeviceAgentSchema.VerifySql;
        // 54930 = 表缺失，54931 = 列签名不兼容，54932 = 主键或唯一索引不兼容；三个都只在只读门禁里。
        foreach (var code in new[] { "THROW 54930", "THROW 54931", "THROW 54932" })
        {
            Assert.Contains(code, verify, StringComparison.Ordinal);
            Assert.DoesNotContain(code, apply, StringComparison.Ordinal);
        }

        // 三张表都是「不存在才建」，三个唯一索引都是「不存在才建」且只约束未删除的行：重复执行是空操作。
        foreach (var (table, index, column) in new[]
        {
            ("DeviceAgentDevice", "UX_DeviceAgentDevice_DeviceId", "DeviceId"),
            ("DeviceAgentEnrollmentToken", "UX_DeviceAgentEnrollmentToken_TokenHash", "TokenHash"),
            ("DeviceAgentPolicy", "UX_DeviceAgentPolicy_PolicyKey", "PolicyKey"),
        })
        {
            Assert.Contains($"IF OBJECT_ID(N'dbo.{table}', N'U') IS NULL", apply, StringComparison.Ordinal);
            Assert.Contains($"CREATE TABLE [dbo].[{table}]", apply, StringComparison.Ordinal);
            Assert.Contains($"CONSTRAINT [PK_{table}] PRIMARY KEY CLUSTERED ([Id])", apply, StringComparison.Ordinal);
            Assert.Contains($"AND [name] = N'{index}'", apply, StringComparison.Ordinal);
            Assert.Contains(
                $"CREATE UNIQUE NONCLUSTERED INDEX [{index}]\n            ON [dbo].[{table}] ([{column}])\n            WHERE [IsDeleted] = 0;",
                apply.ReplaceLineEndings("\n"),
                StringComparison.Ordinal);
            Assert.Contains($"(N'{table}', N'{index}', N'{column}')", verify, StringComparison.Ordinal);
        }

        // 本机凭据和开通码都只存 SHA-256（64 位十六进制），库里没有任何明文列。
        Assert.Contains("[KeyHash] nvarchar(64) NOT NULL", apply, StringComparison.Ordinal);
        Assert.Contains("[TokenHash] nvarchar(64) NOT NULL", apply, StringComparison.Ordinal);
        Assert.DoesNotContain("[DeviceKey]", apply, StringComparison.Ordinal);
        Assert.DoesNotContain("[Token]", apply, StringComparison.Ordinal);

        // 只新建，不碰任何现有表。
        foreach (var forbidden in new[] { "DROP ", "DELETE FROM", "TRUNCATE", "UPDATE ", "ALTER TABLE", "ALTER COLUMN" })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }

        // 只读门禁里登记的列数与实体属性数一致：实体加了列却忘了改迁移时在这里就红。
        // DeviceAgentDevice 后来由 20261206.006 加的四列归那条迁移的门禁管，这里扣掉，并确认它们没混进本迁移。
        var laterDeviceColumns = new[]
        {
            "KioskOverride", "KioskOverrideNote", "KioskOverrideChangedAtUtc", "KioskOverrideChangedBy",
        };
        foreach (var column in laterDeviceColumns)
        {
            Assert.DoesNotContain($"N'{column}'", verify, StringComparison.Ordinal);
            Assert.Contains($"(N'DeviceAgentDevice', N'{column}', ", DeviceAgentKioskOverrideSchema.VerifySql, StringComparison.Ordinal);
        }

        foreach (var entity in new[]
        {
            typeof(BlazorApp.Api.Models.DeviceAgentDevice),
            typeof(BlazorApp.Api.Models.DeviceAgentEnrollmentToken),
            typeof(BlazorApp.Api.Models.DeviceAgentPolicy),
        })
        {
            var properties = entity.GetProperties().Select(property => property.Name)
                .Where(name => entity != typeof(BlazorApp.Api.Models.DeviceAgentDevice) || !laterDeviceColumns.Contains(name))
                .ToList();
            Assert.Equal(
                properties.Count,
                System.Text.RegularExpressions.Regex.Matches(verify, $@"\(N'{entity.Name}', N'\w+', N'\w+', -?\d+, [01]\)").Count);
            foreach (var property in properties)
            {
                Assert.Contains($"(N'{entity.Name}', N'{property}', ", verify, StringComparison.Ordinal);
            }
        }

        var mainIds = SchemaMigrationCoordinator.MainMigrationSteps.Select(step => step.MigrationId).ToList();
        Assert.Equal("20261205.001-device-agent", SchemaMigrationCoordinator.DeviceAgentMigrationId);
        // 后面还有指令表、位置表两条迁移。
        Assert.Equal(SchemaMigrationCoordinator.DeviceAgentMigrationId, mainIds[^38]);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.DeviceAgentMigrationId);
    }

    [Fact]
    public void DeviceAgentCommandSchema_错误号54933至54935_指令表幂等新建_编号自增_权限码幂等入库_不动现有表_排在Main迁移链末尾()
    {
        var apply = DeviceAgentCommandSchema.ApplySql;
        var verify = DeviceAgentCommandSchema.VerifySql;
        // 54933 = 表缺失，54934 = 列签名不兼容，54935 = 自增主键或索引不兼容；三个都只在只读门禁里。
        foreach (var code in new[] { "THROW 54933", "THROW 54934", "THROW 54935" })
        {
            Assert.Contains(code, verify, StringComparison.Ordinal);
            Assert.DoesNotContain(code, apply, StringComparison.Ordinal);
        }

        Assert.Contains("IF OBJECT_ID(N'dbo.DeviceAgentCommand', N'U') IS NULL", apply, StringComparison.Ordinal);
        Assert.Contains("CREATE TABLE [dbo].[DeviceAgentCommand]", apply, StringComparison.Ordinal);
        // 管家靠「编号只增不减」防重复执行与重放，所以编号必须由数据库自增分配，门禁也要查这一点。
        Assert.Contains("[CommandId] bigint IDENTITY(1,1) NOT NULL", apply, StringComparison.Ordinal);
        Assert.Contains("CONSTRAINT [PK_DeviceAgentCommand] PRIMARY KEY CLUSTERED ([CommandId])", apply, StringComparison.Ordinal);
        Assert.Contains("sys.identity_columns", verify, StringComparison.Ordinal);
        Assert.Contains("AND [name] = N'IX_DeviceAgentCommand_Device'", apply, StringComparison.Ordinal);
        // 非过滤索引：手工用 sqlcmd 执行不需要额外开关。
        Assert.DoesNotContain("WHERE [IsDeleted]", apply, StringComparison.Ordinal);

        // 新权限码随迁移入库，已存在就不再插；权限表不存在（隔离测试库）时跳过。
        Assert.Contains("IF OBJECT_ID(N'[dbo].[HbwebSysPermissions]', N'U') IS NOT NULL", apply, StringComparison.Ordinal);
        Assert.Contains("N'DeviceRegistration.DeviceAgent.ResetLockPassword'", apply, StringComparison.Ordinal);
        Assert.Contains("WHERE NOT EXISTS (", apply, StringComparison.Ordinal);

        // 只新建一张表、插一行权限，不碰任何现有表的结构与数据。
        foreach (var forbidden in new[] { "DROP ", "DELETE FROM", "TRUNCATE", "UPDATE ", "ALTER TABLE", "ALTER COLUMN" })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }

        // 只读门禁里登记的列数与实体属性数一致：实体加了列却忘了改迁移时在这里就红。
        var properties = typeof(BlazorApp.Api.Models.DeviceAgentCommand).GetProperties().Select(property => property.Name).ToList();
        Assert.Equal(
            properties.Count,
            System.Text.RegularExpressions.Regex.Matches(verify, @"\(N'DeviceAgentCommand', N'\w+', N'\w+', -?\d+, [01]\)").Count);
        foreach (var property in properties)
        {
            Assert.Contains($"(N'DeviceAgentCommand', N'{property}', ", verify, StringComparison.Ordinal);
            Assert.Contains($"[{property}] ", apply, StringComparison.Ordinal);
        }

        var mainIds = SchemaMigrationCoordinator.MainMigrationSteps.Select(step => step.MigrationId).ToList();
        Assert.Equal("20261206.001-device-agent-command", SchemaMigrationCoordinator.DeviceAgentCommandMigrationId);
        Assert.Equal(SchemaMigrationCoordinator.DeviceAgentCommandMigrationId, mainIds[^37]);
        // 后面只多了一条位置表的迁移。
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.DeviceAgentCommandMigrationId);
    }

    [Fact]
    public void DeviceAgentLocationSchema_错误号54936至54938_位置表幂等新建_编号自增_两个权限码幂等入库_不动现有表_排在Main迁移链末尾()
    {
        var apply = DeviceAgentLocationSchema.ApplySql;
        var verify = DeviceAgentLocationSchema.VerifySql;
        // 54936 = 表缺失，54937 = 列签名不兼容，54938 = 自增主键或索引不兼容；三个都只在只读门禁里。
        foreach (var code in new[] { "THROW 54936", "THROW 54937", "THROW 54938" })
        {
            Assert.Contains(code, verify, StringComparison.Ordinal);
            Assert.DoesNotContain(code, apply, StringComparison.Ordinal);
        }

        Assert.Contains("IF OBJECT_ID(N'dbo.DeviceAgentLocation', N'U') IS NULL", apply, StringComparison.Ordinal);
        Assert.Contains("CREATE TABLE [dbo].[DeviceAgentLocation]", apply, StringComparison.Ordinal);
        Assert.Contains("[Id] bigint IDENTITY(1,1) NOT NULL", apply, StringComparison.Ordinal);
        Assert.Contains("CONSTRAINT [PK_DeviceAgentLocation] PRIMARY KEY CLUSTERED ([Id])", apply, StringComparison.Ordinal);
        Assert.Contains("sys.identity_columns", verify, StringComparison.Ordinal);
        // 取上一条、按设备查历史、按设备清过期行都走 (DeviceRowId, ReceivedAtUtc)。
        Assert.Contains("AND [name] = N'IX_DeviceAgentLocation_Device'", apply, StringComparison.Ordinal);
        Assert.Contains("ON [dbo].[DeviceAgentLocation] ([DeviceRowId], [ReceivedAtUtc])", apply, StringComparison.Ordinal);
        Assert.DoesNotContain("WHERE [IsDeleted]", apply, StringComparison.Ordinal);

        // 两个新权限码随迁移入库，已存在就不再插；权限表不存在（隔离测试库）时跳过。
        Assert.Contains("IF OBJECT_ID(N'[dbo].[HbwebSysPermissions]', N'U') IS NOT NULL", apply, StringComparison.Ordinal);
        Assert.Contains("N'DeviceRegistration.DeviceAgent.ViewLocation'", apply, StringComparison.Ordinal);
        Assert.Contains("N'DeviceRegistration.DeviceAgent.FindDevice'", apply, StringComparison.Ordinal);
        Assert.Contains("WHERE NOT EXISTS (", apply, StringComparison.Ordinal);

        // 只新建一张表、插两行权限，不碰任何现有表的结构与数据（过期位置由服务按设备清理，不在迁移里）。
        foreach (var forbidden in new[] { "DROP ", "DELETE FROM", "TRUNCATE", "UPDATE ", "ALTER TABLE", "ALTER COLUMN" })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }

        // 只读门禁里登记的列数与实体属性数一致：实体加了列却忘了改迁移时在这里就红。
        // LostCaseId 是后来由 20261207.001 加的，归那条迁移的门禁管，这里扣掉，并确认它没混进本迁移。
        const string laterColumn = nameof(BlazorApp.Api.Models.DeviceAgentLocation.LostCaseId);
        Assert.DoesNotContain(laterColumn, apply, StringComparison.Ordinal);
        Assert.DoesNotContain(laterColumn, verify, StringComparison.Ordinal);
        Assert.Contains($"c.[name] = N'{laterColumn}'", DeviceAgentLostModeSchema.VerifySql, StringComparison.Ordinal);
        var properties = typeof(BlazorApp.Api.Models.DeviceAgentLocation).GetProperties()
            .Select(property => property.Name)
            .Where(name => name != laterColumn)
            .ToList();
        Assert.Equal(
            properties.Count,
            System.Text.RegularExpressions.Regex.Matches(verify, @"\(N'DeviceAgentLocation', N'\w+', N'\w+', -?\d+, [01]\)").Count);
        foreach (var property in properties)
        {
            Assert.Contains($"(N'DeviceAgentLocation', N'{property}', ", verify, StringComparison.Ordinal);
            Assert.Contains($"[{property}] ", apply, StringComparison.Ordinal);
        }

        var mainIds = SchemaMigrationCoordinator.MainMigrationSteps.Select(step => step.MigrationId).ToList();
        Assert.Equal("20261206.002-device-agent-location", SchemaMigrationCoordinator.DeviceAgentLocationMigrationId);
        Assert.Equal(SchemaMigrationCoordinator.DeviceAgentLocationMigrationId, mainIds[^36]);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.DeviceAgentLocationMigrationId);
    }

    [Fact]
    public void DeviceAgentBatterySchema_错误号54940至54948_三张表幂等新建_复合主键兼做去重_不加权限码_不动现有表_排在照片迁移之前()
    {
        var apply = DeviceAgentBatterySchema.ApplySql;
        var verify = DeviceAgentBatterySchema.VerifySql;
        // 54940–54942 样本表、54943–54945 每日汇总表、54946–54948 告警表：缺表 / 列签名 / 键与索引，都只在只读门禁里。
        foreach (var code in Enumerable.Range(54940, 9).Select(number => $"THROW {number}"))
        {
            Assert.Contains(code, verify, StringComparison.Ordinal);
            Assert.DoesNotContain(code, apply, StringComparison.Ordinal);
        }

        // 54949 留给集成测试自检，迁移脚本里不能出现。
        Assert.DoesNotContain("54949", apply + verify, StringComparison.Ordinal);

        foreach (var table in new[] { "DeviceAgentBatterySample", "DeviceAgentBatteryDaily", "DeviceAgentBatteryAlert" })
        {
            Assert.Contains($"IF OBJECT_ID(N'dbo.{table}', N'U') IS NULL", apply, StringComparison.Ordinal);
            Assert.Contains($"CREATE TABLE [dbo].[{table}]", apply, StringComparison.Ordinal);
        }

        // 样本表主键 (DeviceRowId, Seq) 兼做去重；按时间取样本、清过期都走 (DeviceRowId, SampledAtUtc)。
        Assert.Contains("CONSTRAINT [PK_DeviceAgentBatterySample] PRIMARY KEY CLUSTERED ([DeviceRowId], [Seq])", apply, StringComparison.Ordinal);
        Assert.Contains("ON [dbo].[DeviceAgentBatterySample] ([DeviceRowId], [SampledAtUtc])", apply, StringComparison.Ordinal);
        Assert.Contains("CONSTRAINT [PK_DeviceAgentBatteryDaily] PRIMARY KEY CLUSTERED ([DeviceRowId], [StatDate])", apply, StringComparison.Ordinal);
        Assert.Contains("[StatDate] date NOT NULL", apply, StringComparison.Ordinal);
        Assert.Contains("[Id] bigint IDENTITY(1,1) NOT NULL", apply, StringComparison.Ordinal);
        Assert.Contains("ON [dbo].[DeviceAgentBatteryAlert] ([DeviceRowId], [ClosedAtUtc])", apply, StringComparison.Ordinal);
        Assert.Contains("sys.identity_columns", verify, StringComparison.Ordinal);

        // 第 1 期不加权限码（曲线沿用「设备注册 · 看」），只新建三张表，不碰任何现有表的结构与数据。
        Assert.DoesNotContain("HbwebSysPermissions", apply, StringComparison.Ordinal);
        foreach (var forbidden in new[] { "DROP ", "DELETE ", "TRUNCATE", "UPDATE ", "ALTER TABLE", "ALTER COLUMN", "INSERT " })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }

        // 只读门禁登记的列与实体属性一一对应：实体加了列却忘了改迁移时在这里就红。
        foreach (var entity in new[]
        {
            typeof(BlazorApp.Api.Models.DeviceAgentBatterySample),
            typeof(BlazorApp.Api.Models.DeviceAgentBatteryDaily),
            typeof(BlazorApp.Api.Models.DeviceAgentBatteryAlert),
        })
        {
            var properties = entity.GetProperties().Select(property => property.Name).ToList();
            Assert.Equal(
                properties.Count,
                System.Text.RegularExpressions.Regex.Matches(verify, $@"\(N'{entity.Name}', N'\w+', N'\w+', -?\d+, [01]\)").Count);
            foreach (var property in properties)
            {
                Assert.Contains($"(N'{entity.Name}', N'{property}', ", verify, StringComparison.Ordinal);
                Assert.Contains($"[{property}] ", apply, StringComparison.Ordinal);
            }
        }

        var mainIds = SchemaMigrationCoordinator.MainMigrationSteps.Select(step => step.MigrationId).ToList();
        Assert.Equal("20261206.003-device-agent-battery", SchemaMigrationCoordinator.DeviceAgentBatteryMigrationId);
        Assert.Equal(SchemaMigrationCoordinator.DeviceAgentBatteryMigrationId, mainIds[^35]);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.DeviceAgentBatteryMigrationId);
    }

    [Fact]
    public void DeviceAgentPhotoSchema_错误号54950至54955只在只读门禁_两张表幂等新建_唯一索引防重复上传_两个权限码幂等插入_不动现有表_排在Main迁移链末尾()
    {
        var apply = DeviceAgentPhotoSchema.ApplySql;
        var verify = DeviceAgentPhotoSchema.VerifySql;
        // 54950–54952 照片表、54953–54955 审计表：缺表 / 列签名 / 键与索引，都只在只读门禁里。
        foreach (var code in Enumerable.Range(54950, 6).Select(number => $"THROW {number}"))
        {
            Assert.Contains(code, verify, StringComparison.Ordinal);
            Assert.DoesNotContain(code, apply, StringComparison.Ordinal);
        }

        // 54959 留给集成测试自检，迁移脚本里不能出现；54956–54958 预留。
        foreach (var reserved in new[] { "54956", "54957", "54958", "54959" })
        {
            Assert.DoesNotContain(reserved, apply + verify, StringComparison.Ordinal);
        }

        foreach (var table in new[] { "DeviceAgentPhoto", "DeviceAgentPhotoEvent" })
        {
            Assert.Contains($"IF OBJECT_ID(N'dbo.{table}', N'U') IS NULL", apply, StringComparison.Ordinal);
            Assert.Contains($"CREATE TABLE [dbo].[{table}]", apply, StringComparison.Ordinal);
        }

        // 同一指令同一镜头只收一张：唯一索引兜住两次重传同时到达；对外编号 PhotoGuid 也唯一。
        Assert.Contains("CREATE UNIQUE NONCLUSTERED INDEX [UX_DeviceAgentPhoto_Command]", apply, StringComparison.Ordinal);
        Assert.Contains("ON [dbo].[DeviceAgentPhoto] ([CommandId], [Lens])", apply, StringComparison.Ordinal);
        Assert.Contains("CREATE UNIQUE NONCLUSTERED INDEX [UX_DeviceAgentPhoto_PhotoGuid]", apply, StringComparison.Ordinal);
        Assert.Contains("ON [dbo].[DeviceAgentPhotoEvent] ([CommandId], [AtUtc])", apply, StringComparison.Ordinal);
        Assert.Contains("sys.identity_columns", verify, StringComparison.Ordinal);

        // 两个权限码幂等插入（不授任何角色），名称与种子数据一致；除此之外不碰任何现有表的结构与数据。
        Assert.Contains("HbwebSysPermissions", apply, StringComparison.Ordinal);
        Assert.Contains("N'DeviceRegistration.DeviceAgent.TakePhoto', N'远程拍照（受管平板）'", apply, StringComparison.Ordinal);
        Assert.Contains("N'DeviceRegistration.DeviceAgent.ViewPhoto', N'查看受管平板远程照片'", apply, StringComparison.Ordinal);
        Assert.DoesNotContain("RolePermission", apply, StringComparison.OrdinalIgnoreCase);
        foreach (var forbidden in new[] { "DROP ", "DELETE ", "TRUNCATE", "UPDATE ", "ALTER TABLE", "ALTER COLUMN" })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }

        var seeds = BlazorApp.Shared.Constants.PermissionSeedData.AllPermissions
            .Where(item => item.Code is BlazorApp.Shared.Constants.Permissions.DeviceRegistration.DeviceAgent.TakePhoto
                or BlazorApp.Shared.Constants.Permissions.DeviceRegistration.DeviceAgent.ViewPhoto)
            .ToList();
        Assert.Equal(2, seeds.Count);
        foreach (var seed in seeds)
        {
            Assert.Contains($"(N'{seed.Code}', N'{seed.Name}',", apply, StringComparison.Ordinal);
            Assert.Contains($"N'{seed.Description}'", apply, StringComparison.Ordinal);
        }

        // 只读门禁登记的列与实体属性一一对应：实体加了列却忘了改迁移时在这里就红。
        foreach (var entity in new[]
        {
            typeof(BlazorApp.Api.Models.DeviceAgentPhoto),
            typeof(BlazorApp.Api.Models.DeviceAgentPhotoEvent),
        })
        {
            var properties = entity.GetProperties().Select(property => property.Name).ToList();
            Assert.Equal(
                properties.Count,
                System.Text.RegularExpressions.Regex.Matches(verify, $@"\(N'{entity.Name}', N'\w+', N'\w+', -?\d+, [01]\)").Count);
            foreach (var property in properties)
            {
                Assert.Contains($"(N'{entity.Name}', N'{property}', ", verify, StringComparison.Ordinal);
                Assert.Contains($"[{property}] ", apply, StringComparison.Ordinal);
            }
        }

        var mainIds = SchemaMigrationCoordinator.MainMigrationSteps.Select(step => step.MigrationId).ToList();
        Assert.Equal("20261206.004-device-agent-photo", SchemaMigrationCoordinator.DeviceAgentPhotoMigrationId);
        Assert.Equal(SchemaMigrationCoordinator.DeviceAgentPhotoMigrationId, mainIds[^34]);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.DeviceAgentPhotoMigrationId);
    }

    [Fact]
    public void DeviceAgentBatteryAlertSchema_错误号54960_只幂等插入电池提醒权限码_名称描述与种子一致_不建表不改表_排在Main迁移链末尾()
    {
        var apply = DeviceAgentBatteryAlertSchema.ApplySql;
        var verify = DeviceAgentBatteryAlertSchema.VerifySql;

        // 54960 只在只读门禁里；54961 留给集成测试自检。54950–54959 已被远程拍照方案预留，不能用。
        Assert.Contains("THROW 54960", verify, StringComparison.Ordinal);
        Assert.DoesNotContain("THROW 54960", apply, StringComparison.Ordinal);
        Assert.DoesNotContain("54961", apply + verify, StringComparison.Ordinal);
        foreach (var reserved in Enumerable.Range(54950, 10))
        {
            Assert.DoesNotContain(reserved.ToString(System.Globalization.CultureInfo.InvariantCulture), apply + verify, StringComparison.Ordinal);
        }

        // 名称 / 描述必须与种子逐字一致：启动不跑种子，库里的那一行只来自本迁移。
        var seed = Assert.Single(
            BlazorApp.Shared.Constants.PermissionSeedData.AllPermissions,
            item => item.Code == BlazorApp.Shared.Constants.Permissions.DeviceRegistration.DeviceAgent.BatteryAlert);
        Assert.Equal("DeviceRegistration.DeviceAgent.BatteryAlert", seed.Code);
        Assert.Contains($"(N'{seed.Code}', N'{seed.Name}',", apply, StringComparison.Ordinal);
        Assert.Contains($"N'{seed.Description}')", apply, StringComparison.Ordinal);
        Assert.Equal("系统管理", seed.Category);
        Assert.Contains("N'系统管理'", apply, StringComparison.Ordinal);
        Assert.Contains("WHERE NOT EXISTS", apply, StringComparison.Ordinal);
        Assert.Contains($"WHERE [Code] = N'{seed.Code}'", verify, StringComparison.Ordinal);

        // 只插一行权限，不授予任何角色，不建表、不改任何现有表。
        Assert.DoesNotContain("HbwebSysRolePermissions", apply, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("HbwebSysUserPermissions", apply, StringComparison.OrdinalIgnoreCase);
        foreach (var forbidden in new[] { "CREATE TABLE", "DROP ", "DELETE ", "TRUNCATE", "UPDATE ", "ALTER TABLE", "ALTER COLUMN", "CREATE INDEX", "CREATE NONCLUSTERED" })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }

        var mainIds = SchemaMigrationCoordinator.MainMigrationSteps.Select(step => step.MigrationId).ToList();
        Assert.Equal("20261206.005-device-agent-battery-alert", SchemaMigrationCoordinator.DeviceAgentBatteryAlertMigrationId);
        Assert.Equal(SchemaMigrationCoordinator.DeviceAgentBatteryAlertMigrationId, mainIds[^32]);
        // 号段 .005 早于 .006，但 PR 后合入，按约定追加在单台锁机设置之后。
        Assert.Equal(SchemaMigrationCoordinator.DeviceAgentKioskOverrideMigrationId, mainIds[^33]);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.DeviceAgentBatteryAlertMigrationId);
    }

    [Fact]
    public void DeviceAgentKioskOverrideSchema_错误号54970至54973_设备表只加四个可空列_修改记录表幂等新建_不加权限码_不改数据_排在Main迁移链末尾()
    {
        var apply = DeviceAgentKioskOverrideSchema.ApplySql;
        var verify = DeviceAgentKioskOverrideSchema.VerifySql;
        // 54970 缺设备表（Apply 与只读门禁都会报）；54971–54973 记录表缺失 / 列签名 / 键与索引，只在只读门禁里。
        Assert.Contains("THROW 54970", apply, StringComparison.Ordinal);
        foreach (var code in Enumerable.Range(54970, 4).Select(number => $"THROW {number}"))
        {
            Assert.Contains(code, verify, StringComparison.Ordinal);
        }

        foreach (var code in Enumerable.Range(54971, 3).Select(number => $"THROW {number}"))
        {
            Assert.DoesNotContain(code, apply, StringComparison.Ordinal);
        }

        // 四个新列都是 COL_LENGTH 判断后才 ADD 的可空列：重复执行是空操作，存量平板四列为空 = 跟随策略。
        foreach (var (column, type) in new[]
        {
            ("KioskOverride", "nvarchar(10)"),
            ("KioskOverrideNote", "nvarchar(200)"),
            ("KioskOverrideChangedAtUtc", "datetime2"),
            ("KioskOverrideChangedBy", "nvarchar(100)"),
        })
        {
            Assert.Contains($"IF COL_LENGTH(N'dbo.DeviceAgentDevice', N'{column}') IS NULL", apply, StringComparison.Ordinal);
            Assert.Contains($"ALTER TABLE [dbo].[DeviceAgentDevice] ADD [{column}] {type} NULL;", apply, StringComparison.Ordinal);
            Assert.Contains($"(N'DeviceAgentDevice', N'{column}', ", verify, StringComparison.Ordinal);
            Assert.NotNull(typeof(BlazorApp.Api.Models.DeviceAgentDevice).GetProperty(column));
        }

        Assert.Contains("IF OBJECT_ID(N'dbo.DeviceAgentKioskOverrideChange', N'U') IS NULL", apply, StringComparison.Ordinal);
        Assert.Contains("CREATE TABLE [dbo].[DeviceAgentKioskOverrideChange]", apply, StringComparison.Ordinal);
        Assert.Contains("[Id] bigint IDENTITY(1,1) NOT NULL", apply, StringComparison.Ordinal);
        Assert.Contains("CONSTRAINT [PK_DeviceAgentKioskOverrideChange] PRIMARY KEY CLUSTERED ([Id])", apply, StringComparison.Ordinal);
        Assert.Contains("ON [dbo].[DeviceAgentKioskOverrideChange] ([DeviceRowId], [Id])", apply, StringComparison.Ordinal);
        Assert.Contains("sys.identity_columns", verify, StringComparison.Ordinal);

        // 不加权限码（沿用「设备注册」的看 / 管），不改、不删任何现有数据与列。
        Assert.DoesNotContain("HbwebSysPermissions", apply, StringComparison.Ordinal);
        Assert.DoesNotContain("RolePermission", apply, StringComparison.OrdinalIgnoreCase);
        foreach (var forbidden in new[] { "DROP ", "DELETE ", "TRUNCATE", "UPDATE ", "ALTER COLUMN", "INSERT " })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }

        // 只读门禁登记的记录表列与实体属性一一对应：实体加了列却忘了改迁移时在这里就红。
        var entity = typeof(BlazorApp.Api.Models.DeviceAgentKioskOverrideChange);
        var properties = entity.GetProperties().Select(property => property.Name).ToList();
        Assert.Equal(
            properties.Count,
            System.Text.RegularExpressions.Regex.Matches(verify, $@"\(N'{entity.Name}', N'\w+', N'\w+', -?\d+, [01]\)").Count);
        foreach (var property in properties)
        {
            Assert.Contains($"(N'{entity.Name}', N'{property}', ", verify, StringComparison.Ordinal);
            Assert.Contains($"[{property}] ", apply, StringComparison.Ordinal);
        }

        var mainIds = SchemaMigrationCoordinator.MainMigrationSteps.Select(step => step.MigrationId).ToList();
        Assert.Equal("20261206.006-device-agent-kiosk-override", SchemaMigrationCoordinator.DeviceAgentKioskOverrideMigrationId);
        Assert.Equal(SchemaMigrationCoordinator.DeviceAgentKioskOverrideMigrationId, mainIds[^33]);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.DeviceAgentKioskOverrideMigrationId);
    }

    [Fact]
    public void DeviceAgentLostModeSchema_错误号54980至54988_案件表与事件表幂等新建_位置表只加一个可空列_两个权限码幂等入库_不授角色_只在Main迁移链()
    {
        var apply = DeviceAgentLostModeSchema.ApplySql;
        var verify = DeviceAgentLostModeSchema.VerifySql;
        // 54980 缺位置表（Apply 与只读门禁都会报）；54981–54988 只在只读门禁里。54989 留给集成测试自检，脚本里不用。
        Assert.Contains("THROW 54980", apply, StringComparison.Ordinal);
        foreach (var code in Enumerable.Range(54980, 9).Select(number => $"THROW {number}"))
        {
            Assert.Contains(code, verify, StringComparison.Ordinal);
        }

        foreach (var code in Enumerable.Range(54981, 9).Select(number => $"THROW {number}"))
        {
            Assert.DoesNotContain(code, apply, StringComparison.Ordinal);
        }

        Assert.DoesNotContain("54989", verify, StringComparison.Ordinal);

        // 两张表都是「不存在才建」，编号自增。
        foreach (var table in new[] { "DeviceAgentLostCase", "DeviceAgentLostEvent" })
        {
            Assert.Contains($"IF OBJECT_ID(N'dbo.{table}', N'U') IS NULL", apply, StringComparison.Ordinal);
            Assert.Contains($"CREATE TABLE [dbo].[{table}]", apply, StringComparison.Ordinal);
            Assert.Contains($"CONSTRAINT [PK_{table}] PRIMARY KEY CLUSTERED ([Id])", apply, StringComparison.Ordinal);
        }

        // 一台平板最多一个开着的案件：过滤条件少了就会变成「一辈子只能丢一次」，所以只读门禁也核对过滤条件原文。
        var normalizedApply = apply.ReplaceLineEndings("\n");
        Assert.Contains(
            "CREATE UNIQUE NONCLUSTERED INDEX [UX_DeviceAgentLostCase_OpenDevice]\n            ON [dbo].[DeviceAgentLostCase] ([DeviceRowId])\n            WHERE [IsOpen] = 1;",
            normalizedApply,
            StringComparison.Ordinal);
        Assert.Contains("= N'[IsOpen]=1'", verify, StringComparison.Ordinal);
        Assert.Contains("ON [dbo].[DeviceAgentLostEvent] ([CaseId], [AtUtc])", apply, StringComparison.Ordinal);

        // 位置表只加一个可空列，不回填：存量行为空 = 不属于任何案件。
        Assert.Contains("IF COL_LENGTH(N'dbo.DeviceAgentLocation', N'LostCaseId') IS NULL", apply, StringComparison.Ordinal);
        Assert.Contains("ALTER TABLE [dbo].[DeviceAgentLocation] ADD [LostCaseId] bigint NULL;", apply, StringComparison.Ordinal);
        Assert.Contains("ON [dbo].[DeviceAgentLocation] ([LostCaseId], [CapturedAtUtc])", apply, StringComparison.Ordinal);
        Assert.Equal(typeof(long?), typeof(BlazorApp.Api.Models.DeviceAgentLocation).GetProperty("LostCaseId")!.PropertyType);

        // PIN 只有密文列，没有任何明文 PIN 列。
        Assert.Contains("[PinCipher] nvarchar(max) NULL", apply, StringComparison.Ordinal);
        Assert.DoesNotContain("[Pin] ", apply, StringComparison.Ordinal);

        // 两个权限码随迁移入库、不授任何角色；名称与描述和种子逐字一致（生产只靠迁移，测试环境只靠种子）。
        Assert.Contains("WHERE NOT EXISTS (", apply, StringComparison.Ordinal);
        Assert.DoesNotContain("RolePermission", apply, StringComparison.OrdinalIgnoreCase);
        foreach (var code in new[]
        {
            BlazorApp.Shared.Constants.Permissions.DeviceRegistration.DeviceAgent.LostMode,
            BlazorApp.Shared.Constants.Permissions.DeviceRegistration.DeviceAgent.ViewLostPin,
        })
        {
            var seed = Assert.Single(
                BlazorApp.Shared.Constants.PermissionSeedData.AllPermissions,
                item => item.Code == code);
            Assert.Contains($"(N'{code}', N'{seed.Name}',", apply, StringComparison.Ordinal);
            Assert.Contains($"N'{seed.Description}')", apply, StringComparison.Ordinal);
        }

        // 不改、不删任何现有数据与列。
        foreach (var forbidden in new[] { "DROP ", "DELETE ", "TRUNCATE", "UPDATE ", "ALTER COLUMN" })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }

        // 只读门禁登记的列与实体属性一一对应：实体加了列却忘了改迁移时在这里就红。
        foreach (var entity in new[]
        {
            typeof(BlazorApp.Api.Models.DeviceAgentLostCase),
            typeof(BlazorApp.Api.Models.DeviceAgentLostEvent),
        })
        {
            var properties = entity.GetProperties().Select(property => property.Name).ToList();
            Assert.Equal(
                properties.Count,
                System.Text.RegularExpressions.Regex.Matches(verify, $@"\(N'{entity.Name}', N'\w+', N'\w+', -?\d+, [01]\)").Count);
            foreach (var property in properties)
            {
                Assert.Contains($"(N'{entity.Name}', N'{property}', ", verify, StringComparison.Ordinal);
                Assert.Contains($"[{property}] ", apply, StringComparison.Ordinal);
            }
        }

        var mainIds = SchemaMigrationCoordinator.MainMigrationSteps.Select(step => step.MigrationId).ToList();
        Assert.Equal("20261207.001-device-agent-lost-mode", SchemaMigrationCoordinator.DeviceAgentLostModeMigrationId);
        Assert.Equal(SchemaMigrationCoordinator.DeviceAgentLostModeMigrationId, mainIds[^31]);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.DeviceAgentLostModeMigrationId);
    }

    [Fact]
    public void AdvertisementDeviceTargetSchema_错误号54990至54992_只建独立表_不碰广告表_只在Main迁移链()
    {
        var apply = AdvertisementDeviceTargetSchema.ApplySql;
        var verify = AdvertisementDeviceTargetSchema.VerifySql;
        foreach (var code in new[] { "54990", "54991", "54992" })
        {
            Assert.Contains($"THROW {code}", verify, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", apply, StringComparison.Ordinal);
        }

        Assert.Contains("CREATE TABLE [dbo].[AdvertisementDeviceTarget]", apply, StringComparison.Ordinal);
        Assert.Contains("[AdvertisementId] nvarchar(50) NOT NULL", apply, StringComparison.Ordinal);
        Assert.Contains("[TargetDeviceSystems] nvarchar(100) NULL", apply, StringComparison.Ordinal);
        Assert.Contains("[TargetDeviceCodes] nvarchar(4000) NULL", apply, StringComparison.Ordinal);
        // 没有行 = 全部设备：不改广告表、不回填。旧版 POS API 的 InitTables 会删掉广告表上它不认识的列。
        Assert.DoesNotContain("ALTER TABLE", apply, StringComparison.Ordinal);
        Assert.DoesNotContain("INSERT ", apply, StringComparison.Ordinal);
        Assert.DoesNotContain("UPDATE ", apply, StringComparison.Ordinal);

        var mainIds = SchemaMigrationCoordinator.MainMigrationSteps.Select(step => step.MigrationId).ToList();
        Assert.Equal(
            "20261207.002-advertisement-device-target",
            SchemaMigrationCoordinator.AdvertisementDeviceTargetMigrationId);
        Assert.Equal(SchemaMigrationCoordinator.AdvertisementDeviceTargetMigrationId, mainIds[^30]);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.AdvertisementDeviceTargetMigrationId);
    }

    [Fact]
    public void TemporaryAccessGrantSchema_错误号54995至54997_只建一张表_权限码幂等入库且文案与种子一致_不授角色_只在Main迁移链()
    {
        var apply = TemporaryAccessGrantSchema.ApplySql;
        var verify = TemporaryAccessGrantSchema.VerifySql;
        foreach (var code in new[] { "54995", "54996", "54997" })
        {
            Assert.Contains($"THROW {code}", verify, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", apply, StringComparison.Ordinal);
        }

        Assert.Contains("CREATE TABLE [dbo].[TemporaryAccessGrant]", apply, StringComparison.Ordinal);
        // 到期日期必填：没有「长期有效」的临时权限。
        Assert.Contains("[ExpiresOn] date NOT NULL", apply, StringComparison.Ordinal);
        Assert.DoesNotContain("ALTER TABLE", apply, StringComparison.Ordinal);
        Assert.DoesNotContain("UPDATE ", apply, StringComparison.Ordinal);
        Assert.DoesNotContain("HbwebSysRolePermissions", apply, StringComparison.Ordinal);
        var seed = Assert.Single(
            BlazorApp.Shared.Constants.PermissionSeedData.AllPermissions,
            item => item.Code == BlazorApp.Shared.Constants.Permissions.Users.GrantTemporaryAccess);
        foreach (var text in new[] { seed.Code, seed.Name, seed.Category, seed.Description })
        {
            Assert.Contains($"N'{text}'", apply, StringComparison.Ordinal);
        }

        var mainIds = SchemaMigrationCoordinator.MainMigrationSteps.Select(step => step.MigrationId).ToList();
        Assert.Equal("20261207.003-temporary-access-grant", SchemaMigrationCoordinator.TemporaryAccessGrantMigrationId);
        Assert.Equal(SchemaMigrationCoordinator.TemporaryAccessGrantMigrationId, mainIds[^29]);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.TemporaryAccessGrantMigrationId);
    }

    [Fact]
    public void PosScreenMessageSchema_错误号53210至53215_只建五张新表与四个索引_权限码幂等入库且文案与种子一致_不授角色_只在Main迁移链且排在群聊权限码之前()
    {
        var apply = PosScreenMessageSchema.ApplySql;
        var verify = PosScreenMessageSchema.VerifySql;
        foreach (var code in new[] { "53210", "53211", "53212", "53213", "53214", "53215" })
        {
            Assert.Contains($"THROW {code}", verify, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", apply, StringComparison.Ordinal);
        }

        foreach (var table in new[]
                 {
                     "PosScreenMessage", "PosScreenMessageDevice", "PosScreenMessageImage",
                     "PosScreenMessageReceipt", "PosScreenMessageClient",
                 })
        {
            Assert.Contains($"IF OBJECT_ID(N'dbo.{table}', N'U') IS NULL", apply, StringComparison.Ordinal);
            Assert.Contains($"CREATE TABLE [dbo].[{table}]", apply, StringComparison.Ordinal);
            Assert.Contains($"OBJECT_ID(N'dbo.{table}', N'U') IS NULL", verify, StringComparison.Ordinal);
        }

        foreach (var index in new[]
                 {
                     "IX_PosScreenMessage_Store", "UX_PosScreenMessage_ClientRequestId",
                     "IX_PosScreenMessageImage_Message", "IX_PosScreenMessageReceipt_Notify",
                 })
        {
            Assert.Contains(index, apply, StringComparison.Ordinal);
            Assert.Contains(index, verify, StringComparison.Ordinal);
        }

        // 契约里的关键列：正文留 1000（接口限 300）、确认方式二选一、发送幂等键非空时唯一、回执的推送标记可空。
        Assert.Contains("[Body] nvarchar(1000) NOT NULL", apply, StringComparison.Ordinal);
        Assert.Contains("CHECK ([AckMode] IN (N'any', N'each'))", apply, StringComparison.Ordinal);
        Assert.Contains("[ClientRequestId] nvarchar(64) NULL", apply, StringComparison.Ordinal);
        Assert.Contains("WHERE [ClientRequestId] IS NOT NULL", apply, StringComparison.Ordinal);
        Assert.Contains("[DownloadUrl] nvarchar(2000) NULL", apply, StringComparison.Ordinal);
        Assert.Contains("[SenderNotifiedAtUtc] datetime2 NULL", apply, StringComparison.Ordinal);
        Assert.Contains(
            "[MinimizeCount] int NOT NULL CONSTRAINT [DF_PosScreenMessageReceipt_MinimizeCount] DEFAULT (0)",
            apply,
            StringComparison.Ordinal);
        // 过滤唯一索引要求建索引时 QUOTED_IDENTIFIER 为 ON。
        Assert.Contains("SET QUOTED_IDENTIFIER ON;", apply, StringComparison.Ordinal);

        // 只新建表：不改既有表、不删数据、不授予角色。
        foreach (var forbidden in new[] { "ALTER ", "DELETE ", "DROP ", "UPDATE ", "HbwebSysRolePermissions" })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }

        Assert.Contains("WHERE NOT EXISTS", apply, StringComparison.Ordinal);
        foreach (var permission in new[]
                 {
                     BlazorApp.Shared.Constants.Permissions.PosMessages.View,
                     BlazorApp.Shared.Constants.Permissions.PosMessages.Send,
                 })
        {
            var seed = Assert.Single(
                BlazorApp.Shared.Constants.PermissionSeedData.AllPermissions,
                item => item.Code == permission);
            foreach (var text in new[] { seed.Code, seed.Name, seed.Category, seed.Description })
            {
                Assert.Contains($"N'{text}'", apply, StringComparison.Ordinal);
            }

            Assert.Contains($"N'{permission}'", verify, StringComparison.Ordinal);
        }

        var mainIds = SchemaMigrationCoordinator.MainMigrationSteps.Select(step => step.MigrationId).ToList();
        Assert.Equal("20261209.001-pos-screen-message", SchemaMigrationCoordinator.PosScreenMessageMigrationId);
        Assert.Equal(SchemaMigrationCoordinator.PosScreenMessageMigrationId, mainIds[^28]);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.PosScreenMessageMigrationId);
    }

    [Fact]
    public void ChatPermissionSchema_错误号53220_只幂等写五个权限码_文案与种子一致_不授角色_只在Main迁移链()
    {
        var apply = ChatPermissionSchema.ApplySql;
        var verify = ChatPermissionSchema.VerifySql;
        Assert.Contains("THROW 53220", verify, StringComparison.Ordinal);
        Assert.DoesNotContain("THROW 53220", apply, StringComparison.Ordinal);
        Assert.Contains("WHERE NOT EXISTS", apply, StringComparison.Ordinal);
        foreach (var forbidden in new[] { "ALTER ", "CREATE ", "DELETE ", "DROP ", "UPDATE ", "HbwebSysRolePermissions" })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }

        // 新加 Chat.* 权限码时必须同时进种子和迁移，否则生产库里没有这个码，授不了权。后加的码在自己的迁移里。
        var seeds = BlazorApp.Shared.Constants.PermissionSeedData.AllPermissions
            .Where(item => item.Code.StartsWith("Chat.", StringComparison.Ordinal) && item.Code != "Chat.Call")
            .ToList();
        Assert.Equal(5, seeds.Count);
        foreach (var seed in seeds)
        {
            foreach (var text in new[] { seed.Code, seed.Name, seed.Category, seed.Description })
            {
                Assert.Contains($"N'{text}'", apply, StringComparison.Ordinal);
            }

            Assert.Contains($"N'{seed.Code}'", verify, StringComparison.Ordinal);
        }

        Assert.Equal("20261214.001-chat-permissions", SchemaMigrationCoordinator.ChatPermissionMigrationId);
        Assert.Equal(
            SchemaMigrationCoordinator.ChatPermissionMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^27].MigrationId);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.ChatPermissionMigrationId);
    }

    [Fact]
    public void ChatCallPermissionSchema_错误号53222_只幂等写一个权限码_文案与种子一致_不授角色_只在Main迁移链()
    {
        var apply = ChatCallPermissionSchema.ApplySql;
        var verify = ChatCallPermissionSchema.VerifySql;
        Assert.Contains("THROW 53222", verify, StringComparison.Ordinal);
        Assert.DoesNotContain("THROW 53222", apply, StringComparison.Ordinal);
        Assert.Contains("WHERE NOT EXISTS", apply, StringComparison.Ordinal);
        foreach (var forbidden in new[] { "ALTER ", "CREATE ", "DELETE ", "DROP ", "UPDATE ", "HbwebSysRolePermissions" })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }

        var seed = Assert.Single(
            BlazorApp.Shared.Constants.PermissionSeedData.AllPermissions,
            item => item.Code == "Chat.Call");
        foreach (var text in new[] { seed.Code, seed.Name, seed.Category, seed.Description })
        {
            Assert.Contains($"N'{text}'", apply, StringComparison.Ordinal);
        }

        Assert.Contains($"N'{seed.Code}'", verify, StringComparison.Ordinal);
        Assert.Equal("20261216.001-chat-call-permission", SchemaMigrationCoordinator.ChatCallPermissionMigrationId);
        Assert.Equal(
            SchemaMigrationCoordinator.ChatCallPermissionMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^23].MigrationId);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.ChatCallPermissionMigrationId);
    }

    [Fact]
    public void StorePackingReopenPermissionSchema_错误号53310_只幂等写一个权限码_文案与种子一致_不授角色_只在Main迁移链()
    {
        var apply = StorePackingReopenPermissionSchema.ApplySql;
        var verify = StorePackingReopenPermissionSchema.VerifySql;
        Assert.Contains("THROW 53310", verify, StringComparison.Ordinal);
        Assert.DoesNotContain("THROW 53310", apply, StringComparison.Ordinal);
        Assert.Contains("WHERE NOT EXISTS", apply, StringComparison.Ordinal);
        foreach (var forbidden in new[] { "ALTER ", "CREATE ", "DELETE ", "DROP ", "UPDATE ", "HbwebSysRolePermissions" })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }

        var seed = Assert.Single(
            BlazorApp.Shared.Constants.PermissionSeedData.AllPermissions,
            item => item.Code == BlazorApp.Shared.Constants.Permissions.StorePacking.Reopen);
        foreach (var text in new[] { seed.Code, seed.Name, seed.Category, seed.Description })
        {
            Assert.Contains($"N'{text}'", apply, StringComparison.Ordinal);
        }

        Assert.Contains($"N'{seed.Code}'", verify, StringComparison.Ordinal);
        Assert.Equal(
            "20261230.001-store-packing-reopen-permission",
            SchemaMigrationCoordinator.StorePackingReopenPermissionMigrationId);
        Assert.Contains(
            SchemaMigrationCoordinator.MainMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.StorePackingReopenPermissionMigrationId);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.StorePackingReopenPermissionMigrationId);
    }

    [Fact]
    public void MailAccountSchema_错误号53240到53245_三张表_权限码文案与种子一致_不授角色_只在Main迁移链()
    {
        var apply = MailAccountSchema.ApplySql;
        var verify = MailAccountSchema.VerifySql;
        for (var code = 53240; code <= 53245; code++)
        {
            Assert.Contains($"THROW {code}", verify, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", apply, StringComparison.Ordinal);
        }

        // 只新建表、只往权限表插缺的码：不改、不删任何既有数据，也不碰角色授权表。
        foreach (var forbidden in new[] { "ALTER ", "DELETE ", "DROP ", "UPDATE ", "HbwebSysRolePermissions" })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }

        Assert.Contains("WHERE NOT EXISTS", apply, StringComparison.Ordinal);
        Assert.Contains("SET QUOTED_IDENTIFIER ON", apply, StringComparison.Ordinal);
        foreach (var table in new[] { "MailAccount", "MailAccountPreference", "MailSendJob" })
        {
            Assert.Contains($"CREATE TABLE [dbo].[{table}]", apply, StringComparison.Ordinal);
            Assert.Contains($"dbo.{table}", verify, StringComparison.Ordinal);
        }

        var seeds = BlazorApp.Shared.Constants.PermissionSeedData.AllPermissions
            .Where(item => item.Code.StartsWith("Mail.", StringComparison.Ordinal))
            .ToList();
        Assert.Equal(3, seeds.Count);
        foreach (var seed in seeds)
        {
            foreach (var text in new[] { seed.Code, seed.Name, seed.Category, seed.Description })
            {
                Assert.Contains($"N'{text}'", apply, StringComparison.Ordinal);
            }

            Assert.Contains($"N'{seed.Code}'", verify, StringComparison.Ordinal);
        }

        Assert.Equal("20261216.002-mail-accounts", SchemaMigrationCoordinator.MailAccountMigrationId);
        Assert.Equal(
            SchemaMigrationCoordinator.MailAccountMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^22].MigrationId);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.MailAccountMigrationId);
    }

    [Fact]
    public void MailMultiPersonalSchema_错误号53246_只重建一个索引不动数据_只在Main迁移链()
    {
        var apply = MailMultiPersonalSchema.ApplySql;
        var verify = MailMultiPersonalSchema.VerifySql;
        Assert.Contains("THROW 53246", verify, StringComparison.Ordinal);
        Assert.Contains("SET QUOTED_IDENTIFIER ON", apply, StringComparison.Ordinal);
        Assert.Contains("DROP_EXISTING = ON", apply, StringComparison.Ordinal);
        foreach (var forbidden in new[] { "ALTER ", "DELETE ", "DROP INDEX", "DROP TABLE", "UPDATE ", "INSERT " })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }

        Assert.Equal("20261217.001-mail-multi-personal", SchemaMigrationCoordinator.MailMultiPersonalMigrationId);
        Assert.Equal(
            SchemaMigrationCoordinator.MailMultiPersonalMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^21].MigrationId);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.MailMultiPersonalMigrationId);
    }

    [Fact]
    public void MailStoreSharedAddressSchema_错误号53247_只重建一个索引不动数据_只在Main迁移链()
    {
        var apply = MailStoreSharedAddressSchema.ApplySql;
        var verify = MailStoreSharedAddressSchema.VerifySql;
        Assert.Contains("THROW 53247", verify, StringComparison.Ordinal);
        Assert.Contains("SET QUOTED_IDENTIFIER ON", apply, StringComparison.Ordinal);
        Assert.Contains("DROP_EXISTING = ON", apply, StringComparison.Ordinal);
        foreach (var forbidden in new[] { "ALTER ", "DELETE ", "DROP INDEX", "DROP TABLE", "UPDATE ", "INSERT " })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }

        Assert.Equal("20261217.002-mail-store-shared-address", SchemaMigrationCoordinator.MailStoreSharedAddressMigrationId);
        Assert.Equal(
            SchemaMigrationCoordinator.MailStoreSharedAddressMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^20].MigrationId);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.MailStoreSharedAddressMigrationId);
    }

    [Fact]
    public void AttendanceManagerOvertimeSchema_错误号53250_只加一个默认0的列_不改已有数据_只在Main迁移链()
    {
        var apply = AttendanceManagerOvertimeSchema.ApplySql;
        Assert.Contains("THROW 53250", AttendanceManagerOvertimeSchema.VerifySql, StringComparison.Ordinal);
        Assert.Contains("ADD [IsManagerCreated] bit NOT NULL", apply, StringComparison.Ordinal);
        Assert.Contains("DEFAULT (0)", apply, StringComparison.Ordinal);
        // 旧待审由上线步骤核对清单后取消，迁移里绝不改数据。
        foreach (var forbidden in new[] { "THROW ", "INSERT ", "UPDATE ", "DELETE ", "DROP " })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }

        Assert.Equal("20261222.001-attendance-manager-overtime", SchemaMigrationCoordinator.AttendanceManagerOvertimeMigrationId);
        Assert.Equal(
            SchemaMigrationCoordinator.AttendanceManagerOvertimeMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^19].MigrationId);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.AttendanceManagerOvertimeMigrationId);
    }

    [Fact]
    public void StoreLocationSchema_错误号53260段_只建一张空表_不动已有表也不写坐标_只在Main迁移链()
    {
        var apply = StoreLocationSchema.ApplySql;
        foreach (var code in new[] { 53260, 53261, 53262 })
        {
            Assert.Contains($"THROW {code}", StoreLocationSchema.VerifySql, StringComparison.Ordinal);
        }
        Assert.Contains("IF OBJECT_ID(N'dbo.StoreLocation', N'U') IS NULL", apply, StringComparison.Ordinal);
        foreach (var forbidden in new[] { "ALTER TABLE", "INSERT ", "UPDATE ", "DELETE ", "DROP " })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }

        Assert.Equal("20261222.002-store-location", SchemaMigrationCoordinator.StoreLocationMigrationId);
        Assert.Equal(
            SchemaMigrationCoordinator.StoreLocationMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^18].MigrationId);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.StoreLocationMigrationId);
    }

    [Fact]
    public void ProductCaseCodeSchema_错误号53270段_只建一张空表_不动已有表也不写数据_只在Main迁移链()
    {
        var apply = ProductCaseCodeSchema.ApplySql;
        foreach (var code in new[] { 53270, 53271, 53272 })
        {
            Assert.Contains($"THROW {code}", ProductCaseCodeSchema.VerifySql, StringComparison.Ordinal);
        }
        Assert.Contains("IF OBJECT_ID(N'dbo.ProductCaseCode', N'U') IS NULL", apply, StringComparison.Ordinal);
        foreach (var forbidden in new[] { "ALTER TABLE", "INSERT ", "UPDATE ", "DELETE ", "DROP " })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }

        Assert.Equal("20261223.001-product-case-code", SchemaMigrationCoordinator.ProductCaseCodeMigrationId);
        Assert.Equal(
            SchemaMigrationCoordinator.ProductCaseCodeMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^17].MigrationId);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.ProductCaseCodeMigrationId);
    }

    [Fact]
    public void FaceHitPhotoAlertSchema_错误号53280段_只加可空列与默认关的开关_收银屏消息旧表不动_只在Main迁移链()
    {
        var apply = FaceHitPhotoAlertSchema.ApplySql;
        var verify = FaceHitPhotoAlertSchema.VerifySql;
        foreach (var code in new[] { 53280, 53281, 53282, 53283 })
        {
            Assert.Contains($"THROW {code}", verify, StringComparison.Ordinal);
        }

        Assert.Contains("ADD [MergedIntoTaskId] char(32) NULL", apply, StringComparison.Ordinal);
        Assert.Contains("DF_FaceStoreProfile_HitPhotoPhoneEnabled] DEFAULT (0)", apply, StringComparison.Ordinal);
        Assert.Contains("DF_FaceStoreProfile_HitPhotoPosEnabled] DEFAULT (0)", apply, StringComparison.Ordinal);
        // Hbpos.Api 用原生 SQL 读收银屏消息的旧表：这里一列都不能动它们。
        Assert.DoesNotContain("ALTER TABLE [dbo].[PosScreenMessage", apply, StringComparison.Ordinal);
        foreach (var forbidden in new[] { "INSERT ", "UPDATE ", "DELETE ", "DROP " })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }

        Assert.Equal("20261224.001-face-hit-photo-alert", SchemaMigrationCoordinator.FaceHitPhotoAlertMigrationId);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.FaceHitPhotoAlertMigrationId);
    }

    [Fact]
    public void PlanogramDisplayImageSchema_错误号接着陈列图那一段_只给陈列参数加三列_不动已有数据_只在Main迁移链()
    {
        var apply = PlanogramDisplayImageSchema.ApplySql;
        var verify = PlanogramDisplayImageSchema.VerifySql;
        foreach (var code in new[] { 54445, 54446, 54447 })
        {
            Assert.Contains($"THROW {code}", verify, StringComparison.Ordinal);
            // 与建表迁移的 54440～54444 不能撞号，否则看错误号分不清是哪一步。
            Assert.DoesNotContain(code.ToString(), PlanogramSchema.VerifySql, StringComparison.Ordinal);
        }

        foreach (var column in new[] { "DisplayImageUrl", "ImageCropJson", "ImageStatus" })
        {
            Assert.Contains($"COL_LENGTH(N'dbo.ProductDisplaySpec', N'{column}') IS NULL", apply, StringComparison.Ordinal);
            Assert.Contains($"N'{column}'", verify, StringComparison.Ordinal);
        }

        Assert.Contains("ADD [DisplayImageUrl] nvarchar(500) NULL", apply, StringComparison.Ordinal);
        Assert.Contains("ADD [ImageCropJson] nvarchar(2000) NULL", apply, StringComparison.Ordinal);
        // 旧版主 API 的 INSERT 不带这一列，必须有默认值。
        Assert.Contains("[DF_ProductDisplaySpec_ImageStatus] DEFAULT (0)", apply, StringComparison.Ordinal);
        Assert.Equal(3, apply.Split("ALTER TABLE [dbo].[ProductDisplaySpec] ADD").Length - 1);
        foreach (var forbidden in new[] { "INSERT ", "UPDATE ", "DELETE ", "DROP ", "ALTER COLUMN" })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }

        Assert.Equal("20261225.001-planogram-display-image", SchemaMigrationCoordinator.PlanogramDisplayImageMigrationId);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.PlanogramDisplayImageMigrationId);
    }

    [Fact]
    public void AttendanceWorkTimeReviewSchema_错误号53290段_只加列和建空表_不改已有数据_只在Main迁移链()
    {
        var apply = AttendanceWorkTimeReviewSchema.ApplySql;
        var verify = AttendanceWorkTimeReviewSchema.VerifySql;
        foreach (var code in new[] { 53290, 53291, 53292, 53293 })
        {
            Assert.Contains($"THROW {code}", verify, StringComparison.Ordinal);
        }
        // 旧版主 API 的 INSERT 不带这一列，必须有默认值；旧记录默认 0 = 已经插过修正卡，不会被重复合并。
        Assert.Contains("[DF_AttendancePunchAdjustment_IsWorkTimeOnly] DEFAULT (0)", apply, StringComparison.Ordinal);
        Assert.Contains("IF OBJECT_ID(N'dbo.AttendanceLatenessRecord', N'U') IS NULL", apply, StringComparison.Ordinal);
        foreach (var forbidden in new[] { "THROW ", "INSERT ", "UPDATE ", "DELETE ", "DROP ", "ALTER COLUMN" })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }

        Assert.Equal("20261226.001-attendance-work-time-review", SchemaMigrationCoordinator.AttendanceWorkTimeReviewMigrationId);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.AttendanceWorkTimeReviewMigrationId);
    }

    [Fact]
    public void EmployeeAvatarSubmissionSchema_错误号53300段_只建一张表_权限码文案与种子一致_只授StoreManager和店长()
    {
        var apply = EmployeeAvatarSubmissionSchema.ApplySql;
        var verify = EmployeeAvatarSubmissionSchema.VerifySql;
        foreach (var code in new[] { 53300, 53301, 53302, 53303 })
        {
            Assert.Contains($"THROW {code}", verify, StringComparison.Ordinal);
        }
        foreach (var forbidden in new[] { "ALTER ", "UPDATE ", "DELETE ", "DROP ", "FaceEnrollment" })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }

        var seed = BlazorApp.Shared.Constants.PermissionSeedData.AllPermissions
            .Single(item => item.Code == BlazorApp.Shared.Constants.Permissions.EmployeeProfiles.ReviewAvatarManagedStore);
        foreach (var text in new[] { seed.Code, seed.Name, seed.Category, seed.Description })
        {
            Assert.Contains($"N'{text}'", apply, StringComparison.Ordinal);
        }
        Assert.Contains("r.[RoleName] IN (N'StoreManager', N'店长')", apply, StringComparison.Ordinal);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.EmployeeAvatarSubmissionMigrationId);
    }

    [Fact]
    public void PlanogramDecksSchema_错误号用掉陈列图那一段最后两个_只给方案头加一个可空列_不动已有数据_只在Main迁移链()
    {
        var apply = PlanogramDecksSchema.ApplySql;
        var verify = PlanogramDecksSchema.VerifySql;
        foreach (var code in new[] { 54448, 54449 })
        {
            Assert.Contains($"THROW {code}", verify, StringComparison.Ordinal);
            // 与建表迁移的 54440～54444、图片设置迁移的 54445～54447 不能撞号，否则看错误号分不清是哪一步。
            foreach (var other in new[]
                     {
                         PlanogramSchema.ApplySql,
                         PlanogramSchema.VerifySql,
                         PlanogramDisplayImageSchema.ApplySql,
                         PlanogramDisplayImageSchema.VerifySql,
                     })
            {
                Assert.DoesNotContain(code.ToString(), other, StringComparison.Ordinal);
            }
        }

        // 54450 起是员工通知的号段（54450–54463），本迁移一个都不能占用。
        for (var code = 54450; code <= 54463; code++)
        {
            Assert.DoesNotContain(code.ToString(), apply, StringComparison.Ordinal);
            Assert.DoesNotContain(code.ToString(), verify, StringComparison.Ordinal);
        }

        // 前置表缺失在 Apply 和只读门禁里报同一个号；列签名的号只出现在只读门禁里。
        Assert.Contains("THROW 54448", apply, StringComparison.Ordinal);
        Assert.DoesNotContain("54449", apply, StringComparison.Ordinal);

        // 幂等：列已存在就跳过，可重复执行；整段只有这一条 ALTER，可空列不带默认约束。
        Assert.Contains("COL_LENGTH(N'dbo.Planogram', N'DecksJson') IS NULL", apply, StringComparison.Ordinal);
        Assert.Contains("ALTER TABLE [dbo].[Planogram] ADD [DecksJson] nvarchar(max) NULL;", apply, StringComparison.Ordinal);
        Assert.Equal(1, apply.Split("ALTER TABLE").Length - 1);
        foreach (var forbidden in new[] { "INSERT ", "UPDATE ", "DELETE ", "DROP ", "ALTER COLUMN", "DEFAULT", "CONSTRAINT", "NOT NULL" })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }

        // 只读门禁：nvarchar(max) 在 sys.columns.max_length 里是 -1，且必须可空；门禁里不能有任何写库语句。
        Assert.Contains("OBJECT_ID(N'dbo.Planogram', N'U') IS NULL", verify, StringComparison.Ordinal);
        Assert.Contains("(N'DecksJson', N'nvarchar', -1, 1)", verify, StringComparison.Ordinal);
        foreach (var forbidden in new[] { "ALTER ", "CREATE ", "INSERT ", "UPDATE ", "DELETE ", "DROP ", "BEGIN TRAN" })
        {
            Assert.DoesNotContain(forbidden, verify, StringComparison.OrdinalIgnoreCase);
        }

        Assert.Equal("20261228.001-planogram-decks", SchemaMigrationCoordinator.PlanogramDecksMigrationId);
        // 依赖建表迁移：必须排在它后面，否则全新库执行到这一步时还没有 dbo.Planogram。
        var mainIds = SchemaMigrationCoordinator.MainMigrationSteps.Select(step => step.MigrationId).ToList();
        Assert.Contains(SchemaMigrationCoordinator.PlanogramDecksMigrationId, mainIds);
        Assert.True(
            mainIds.IndexOf(SchemaMigrationCoordinator.PlanogramDecksMigrationId)
                > mainIds.IndexOf(SchemaMigrationCoordinator.PlanogramMigrationId));
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.PlanogramDecksMigrationId);
    }

    [Fact]
    public void PackUpdatedBySchema_错误号53221_只给箱和托盘各加一个可空列_补旧数据只按时间完全相等且只补空值_只在Main迁移链()
    {
        var apply = PackUpdatedBySchema.ApplySql;
        var verify = PackUpdatedBySchema.VerifySql;
        Assert.Contains("THROW 53221", verify, StringComparison.Ordinal);
        Assert.DoesNotContain("THROW 53221", apply, StringComparison.Ordinal);
        foreach (var table in new[] { "PackCarton", "PackPallet" })
        {
            Assert.Contains($"COL_LENGTH(N'dbo.{table}', N'UpdatedByName') IS NULL", apply, StringComparison.Ordinal);
            Assert.Contains($"ALTER TABLE [dbo].[{table}] ADD [UpdatedByName] nvarchar(100) NULL", apply, StringComparison.Ordinal);
            Assert.Contains($"N'{table}'", verify, StringComparison.Ordinal);
        }

        foreach (var forbidden in new[] { "DROP ", "DELETE ", "ALTER COLUMN", "INSERT " })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }

        // 补旧数据：两条 UPDATE 都只写修改人这一列、只补空值、只碰建好后改过的行。
        Assert.Equal(2, apply.Split("UPDATE ").Length - 1);
        Assert.Equal(2, apply.Split("SET [UpdatedByName] = source.[Name]").Length - 1);
        foreach (var alias in new[] { "carton", "pallet" })
        {
            Assert.Contains(
                $"WHERE {alias}.[UpdatedByName] IS NULL AND {alias}.[UpdatedAtUtc] <> {alias}.[CreatedAtUtc];",
                apply,
                StringComparison.Ordinal);
            Assert.Contains($"evt.[CreatedAtUtc] = {alias}.[UpdatedAtUtc]", apply, StringComparison.Ordinal);
        }

        Assert.Equal("20261215.001-pack-updated-by", SchemaMigrationCoordinator.PackUpdatedByMigrationId);
        Assert.Equal(
            SchemaMigrationCoordinator.PackUpdatedByMigrationId,
            SchemaMigrationCoordinator.MainMigrationSteps[^26].MigrationId);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.PackUpdatedByMigrationId);
    }

    [Fact]
    public void AttendanceTimingRuleSchema_错误号53230至53231_只建一张空表和过滤唯一索引_不碰现有设置_只在Main迁移链()
    {
        var apply = AttendanceTimingRuleSchema.ApplySql;
        foreach (var code in new[] { "53230", "53231" })
        {
            Assert.Contains($"THROW {code}", AttendanceTimingRuleSchema.VerifySql, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", apply, StringComparison.Ordinal);
        }
        Assert.Contains("IF OBJECT_ID(N'dbo.AttendanceTimingRule', N'U') IS NULL", apply, StringComparison.Ordinal);
        Assert.Contains("WHERE [IsDeleted] = 0", apply, StringComparison.Ordinal);
        // 现有迟到 / 早退值由代码当作基准读取，迁移不写任何数据、不改其他表。
        foreach (var forbidden in new[] { "INSERT ", "UPDATE ", "DELETE ", "DROP ", "ALTER TABLE", "AttendanceSettings" })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }
        Assert.Equal("20261215.002-attendance-timing-rules", SchemaMigrationCoordinator.AttendanceTimingRuleMigrationId);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.AttendanceTimingRuleMigrationId);
    }

    [Fact]
    public void AttendanceReviewStartSchema_错误号53294至53295_只建一张空表和唯一索引_不碰现有待审核_只在Main迁移链()
    {
        var apply = AttendanceReviewStartSchema.ApplySql;
        foreach (var code in new[] { "53294", "53295" })
        {
            Assert.Contains($"THROW {code}", AttendanceReviewStartSchema.VerifySql, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", apply, StringComparison.Ordinal);
            // 紧接漏打卡审核改版的 53290～53293，不能撞号，否则看错误号分不清是哪一步。
            Assert.DoesNotContain($"THROW {code}", AttendanceWorkTimeReviewSchema.VerifySql, StringComparison.Ordinal);
        }
        Assert.Contains("IF OBJECT_ID(N'dbo.AttendanceReviewStart', N'U') IS NULL", apply, StringComparison.Ordinal);
        // 一家分店只有一行（清除是软删、再设是改回来），唯一索引不带过滤条件。
        Assert.Contains("ON [dbo].[AttendanceReviewStart] ([StoreCode]);", apply, StringComparison.Ordinal);
        Assert.Contains("i.[has_filter] = 0", AttendanceReviewStartSchema.VerifySql, StringComparison.Ordinal);
        // 没有行 = 不限制：迁移不写任何数据、不改其他表，已有的待审核原样不动。
        foreach (var forbidden in new[] { "INSERT ", "UPDATE ", "DELETE ", "DROP ", "ALTER TABLE", "AttendanceApproval", "AttendanceSettings" })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }
        Assert.Equal("20261228.002-attendance-review-start", SchemaMigrationCoordinator.AttendanceReviewStartMigrationId);
        Assert.Contains(
            SchemaMigrationCoordinator.MainMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.AttendanceReviewStartMigrationId);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.AttendanceReviewStartMigrationId);
    }

    [Fact]
    public void SeasonalCardCostPriceSchema_错误号53320至53321_只建新表_预填只在建表时做_只在Main迁移链()
    {
        var apply = SeasonalCardCostPriceSchema.ApplySql;
        foreach (var code in new[] { "53320", "53321" })
        {
            Assert.Contains($"THROW {code}", SeasonalCardCostPriceSchema.VerifySql, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", apply, StringComparison.Ordinal);
        }
        // 预填必须夹在建表判断和唯一索引之间：表已存在时不能再写，否则会盖回后台清除过的成本价。
        var createTable = apply.IndexOf("IF OBJECT_ID(N'dbo.SeasonalCardCostPrice', N'U') IS NULL", StringComparison.Ordinal);
        var insert = apply.IndexOf("INSERT INTO [dbo].[SeasonalCardCostPrice]", StringComparison.Ordinal);
        var endOfCreate = apply.IndexOf("    END;", StringComparison.Ordinal);
        Assert.True(createTable >= 0 && createTable < insert && insert < endOfCreate);
        foreach (var forbidden in new[] { "UPDATE ", "DELETE ", "DROP ", "ALTER TABLE", "SeasonalCardRemainingSubmission" })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }
        Assert.Equal("20261231.001-seasonal-card-cost-price", SchemaMigrationCoordinator.SeasonalCardCostPriceMigrationId);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.SeasonalCardCostPriceMigrationId);
    }

    [Fact]
    public void SeasonalCardTaskSchema_错误号53330段_只建三张空表_权限码文案与种子一致_只授WarehouseManager_只在Main迁移链()
    {
        var apply = SeasonalCardTaskSchema.ApplySql;
        var verify = SeasonalCardTaskSchema.VerifySql;
        foreach (var code in new[] { 53330, 53331, 53332, 53333, 53334 })
        {
            Assert.Contains($"THROW {code}", verify, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", apply, StringComparison.Ordinal);
        }

        // 同一年份 + 节日只能有一个进行中的任务，靠带条件的唯一索引兜底并发发送。
        Assert.Contains("ON [dbo].[SeasonalCardTask] ([SeasonYear], [CardType]) WHERE [Status] = N'Active';", apply, StringComparison.Ordinal);
        // 不碰填报数据：完成情况从 SeasonalCardRemainingSubmission 推算，迁移既不改它也不往里写。
        foreach (var forbidden in new[] { "ALTER ", "UPDATE ", "DELETE ", "DROP ", "SeasonalCardRemainingSubmission" })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }

        var seed = BlazorApp.Shared.Constants.PermissionSeedData.AllPermissions
            .Single(item => item.Code == BlazorApp.Shared.Constants.Permissions.SeasonalCards.Tasks.Manage);
        foreach (var text in new[] { seed.Code, seed.Name, seed.Category, seed.Description })
        {
            Assert.Contains($"N'{text}'", apply, StringComparison.Ordinal);
        }
        Assert.Contains("r.[RoleName] = N'WarehouseManager'", apply, StringComparison.Ordinal);

        // 建表只由迁移负责：实体不能进 SqlSugarContext 的自动建表清单。
        var contextSource = System.IO.File.ReadAllText(
            System.IO.Path.Combine(FindRepoRoot(), "services", "backend", "BlazorApp.Api", "Data", "SqlSugarContext.cs"));
        Assert.DoesNotContain("SeasonalCardTask", contextSource, StringComparison.Ordinal);

        Assert.Equal("20261231.002-seasonal-card-task", SchemaMigrationCoordinator.SeasonalCardTaskMigrationId);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.SeasonalCardTaskMigrationId);
    }

    [Fact]
    public void SeasonalCardTaskSupplierStoreSchema_错误号53335_只加一个可空列_不回填_只在Main迁移链且排在任务表之后()
    {
        var apply = SeasonalCardTaskSupplierStoreSchema.ApplySql;
        Assert.Contains("THROW 53335", SeasonalCardTaskSupplierStoreSchema.VerifySql, StringComparison.Ordinal);
        Assert.Contains("ADD [StoreCodes] nvarchar(2000) NULL", apply, StringComparison.Ordinal);
        Assert.Contains("COL_LENGTH(N'dbo.SeasonalCardTaskSupplier', N'StoreCodes') IS NULL", apply, StringComparison.Ordinal);
        foreach (var forbidden in new[] { "THROW ", "INSERT ", "UPDATE ", "DELETE ", "DROP ", "CONSTRAINT" })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }
        Assert.Equal("20261231.003-seasonal-card-task-supplier-store", SchemaMigrationCoordinator.SeasonalCardTaskSupplierStoreMigrationId);
        var mainSteps = SchemaMigrationCoordinator.MainMigrationSteps.Select(step => step.MigrationId).ToList();
        Assert.Equal(
            mainSteps.IndexOf(SchemaMigrationCoordinator.SeasonalCardTaskMigrationId) + 1,
            mainSteps.IndexOf(SchemaMigrationCoordinator.SeasonalCardTaskSupplierStoreMigrationId));
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.SeasonalCardTaskSupplierStoreMigrationId);
    }

    [Fact]
    public void PosBalloonInflationItemSchema_错误号53340段_只建一张空表_不预填不加权限码_只在Main迁移链()
    {
        var apply = PosBalloonInflationItemSchema.ApplySql;
        var verify = PosBalloonInflationItemSchema.VerifySql;
        foreach (var code in new[] { 53340, 53341, 53342 })
        {
            Assert.Contains($"THROW {code}", verify, StringComparison.Ordinal);
        }
        // POS 接口按列名直接读这张表，列名、类型、可空性逐条写死。
        foreach (var column in new[]
        {
            "[ProductCode] nvarchar(50) NOT NULL,",
            "[ItemNumber] nvarchar(50) NULL,",
            "[ProductName] nvarchar(200) NULL,",
            "[IsActive] bit NOT NULL,",
            "[CreatedAtUtc] datetime2 NOT NULL,",
            "[CreatedBy] nvarchar(100) NOT NULL,",
            "[UpdatedAtUtc] datetime2 NOT NULL,",
            "[UpdatedBy] nvarchar(100) NOT NULL,",
            "PRIMARY KEY CLUSTERED ([ProductCode])",
        })
        {
            Assert.Contains(column, apply, StringComparison.Ordinal);
        }
        Assert.Contains("OBJECT_ID(N'dbo.PosBalloonInflationItem', N'U') IS NULL", apply, StringComparison.Ordinal);
        foreach (var forbidden in new[] { "THROW ", "INSERT ", "UPDATE ", "DELETE ", "DROP ", "ALTER ", "HbwebSysPermissions" })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }
        // 实体不进自动建表清单：表只由这条迁移创建。
        var contextSource = System.IO.File.ReadAllText(
            System.IO.Path.Combine(FindRepoRoot(), "services", "backend", "BlazorApp.Api", "Data", "SqlSugarContext.cs"));
        Assert.DoesNotContain("PosBalloonInflationItem", contextSource, StringComparison.Ordinal);

        Assert.Equal("20261231.004-pos-balloon-inflation-item", SchemaMigrationCoordinator.PosBalloonInflationItemMigrationId);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.PosBalloonInflationItemMigrationId);
    }

    [Fact]
    public void WpfUpdateRuleSchema_错误号53350段_只建两张空表_默认策略表一行不动_只在Main迁移链()
    {
        var apply = WpfUpdateRuleSchema.ApplySql;
        var verify = WpfUpdateRuleSchema.VerifySql;
        foreach (var code in new[] { 53350, 53351, 53352, 53353 })
        {
            Assert.Contains($"THROW {code}", verify, StringComparison.Ordinal);
        }
        // 主 API 按列名直接读写这两张表，列名、类型、可空性逐条写死。
        foreach (var column in new[]
        {
            "[Channel] nvarchar(80) NOT NULL,",
            "[Name] nvarchar(100) NOT NULL,",
            "[TargetVersion] nvarchar(80) NOT NULL,",
            "[MinimumSupportedVersion] nvarchar(80) NULL,",
            "[ForceUpdate] bit NOT NULL,",
            "[TargetScope] nvarchar(16) NOT NULL,",
            "[CreatedAtUtc] datetime2 NOT NULL,",
            "[CreatedBy] nvarchar(100) NOT NULL,",
            "[UpdatedAtUtc] datetime2 NOT NULL,",
            "[UpdatedBy] nvarchar(100) NOT NULL,",
            "CONSTRAINT [PK_WpfUpdateRule] PRIMARY KEY CLUSTERED ([Id])",
            "[RuleId] uniqueidentifier NOT NULL,",
            "[StoreGuid] nvarchar(100) NULL,",
            "[DeviceRegistrationId] int NULL,",
            "CONSTRAINT [PK_WpfUpdateRuleTarget] PRIMARY KEY CLUSTERED ([Id])",
            "CONSTRAINT [CK_WpfUpdateRuleTarget_OneTarget] CHECK (",
        })
        {
            Assert.Contains(column, apply, StringComparison.Ordinal);
        }
        // 同一渠道里一家分店 / 一台机器只能属于一条规则：靠两个带过滤条件的唯一索引兜底。
        Assert.Contains(
            "CREATE UNIQUE INDEX [UX_WpfUpdateRuleTarget_Channel_StoreGuid]\n        ON [dbo].[WpfUpdateRuleTarget] ([Channel], [StoreGuid])\n        WHERE [StoreGuid] IS NOT NULL;",
            apply.ReplaceLineEndings("\n"), StringComparison.Ordinal);
        Assert.Contains(
            "CREATE UNIQUE INDEX [UX_WpfUpdateRuleTarget_Channel_Device]\n        ON [dbo].[WpfUpdateRuleTarget] ([Channel], [DeviceRegistrationId])\n        WHERE [DeviceRegistrationId] IS NOT NULL;",
            apply.ReplaceLineEndings("\n"), StringComparison.Ordinal);
        Assert.Contains("OBJECT_ID(N'dbo.WpfUpdateRule', N'U') IS NULL", apply, StringComparison.Ordinal);
        Assert.Contains("OBJECT_ID(N'dbo.WpfUpdateRuleTarget', N'U') IS NULL", apply, StringComparison.Ordinal);
        // 只建新表：不碰默认策略的两张表，不写任何数据，不加权限码。
        foreach (var forbidden in new[]
        {
            "THROW ", "INSERT ", "UPDATE ", "DELETE ", "DROP ", "ALTER ", "HbwebSysPermissions",
            "WpfUpdatePolicy", "WpfAppRelease",
        })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }
        // 实体不进自动建表清单：表只由这条迁移创建。
        var contextSource = System.IO.File.ReadAllText(
            System.IO.Path.Combine(FindRepoRoot(), "services", "backend", "BlazorApp.Api", "Data", "SqlSugarContext.cs"));
        Assert.DoesNotContain("WpfUpdateRule", contextSource, StringComparison.Ordinal);

        Assert.Equal("20270101.001-wpf-update-rule", SchemaMigrationCoordinator.WpfUpdateRuleMigrationId);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.WpfUpdateRuleMigrationId);
    }

    [Fact]
    public void StoreInventorySchema_错误号53360段_只建四张空表和三个权限码_不碰单据商品和销量_只在Main迁移链()
    {
        var apply = StoreInventorySchema.ApplySql.ReplaceLineEndings("\n");
        var verify = StoreInventorySchema.VerifySql;
        foreach (var code in new[] { 53360, 53361, 53362, 53363, 53364, 53365, 53366 })
        {
            Assert.Contains($"THROW {code}", verify, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", apply, StringComparison.Ordinal);
        }
        foreach (var table in new[] { "StoreStock", "StoreStockMovement", "StoreStockSetting", "StoreStockSetChildDailySales" })
        {
            Assert.Contains($"IF OBJECT_ID(N'dbo.{table}', N'U') IS NULL", apply, StringComparison.Ordinal);
            Assert.Contains($"CREATE TABLE [dbo].[{table}] (", apply, StringComparison.Ordinal);
        }
        // 流水按「分店 + 商品」聚集：几家店同时入库各锁各的那一段。两个唯一索引挡住重复入库和重复撤销。
        foreach (var index in new[]
        {
            """
                    CREATE UNIQUE CLUSTERED INDEX [CX_StoreStockMovement_Store_Product]
                        ON [dbo].[StoreStockMovement] ([StoreCode], [ProductCode], [SetCodeId], [EffectiveAt], [MovementGuid]);
            """,
            """
                    CREATE UNIQUE NONCLUSTERED INDEX [UX_StoreStockMovement_ActiveInvoiceLine]
                        ON [dbo].[StoreStockMovement] ([SourceLineGuid], [SetCodeId])
                        WHERE [MovementType] = 1 AND [IsReversed] = 0 AND [IsReversal] = 0;
            """,
            """
                    CREATE UNIQUE NONCLUSTERED INDEX [UX_StoreStockMovement_Reverses]
                        ON [dbo].[StoreStockMovement] ([ReversesMovementGuid])
                        WHERE [ReversesMovementGuid] IS NOT NULL;
            """,
        })
        {
            Assert.Contains(index.ReplaceLineEndings("\n"), apply, StringComparison.Ordinal);
        }
        // 没有分店设置行 = 没有一家店启用。迁移不写设置、不改单据、不动销量，跑完之后现有功能和原来一样。
        foreach (var forbidden in new[]
        {
            "UPDATE ", "DELETE ", "DROP ", "MERGE ", "TRUNCATE ", "INSERT INTO [dbo].[StoreStock",
            "StoreLocalSupplierInvoice", "WareHouseOrder", "ProductStoreDailySalesStatistic", "[Product]",
        })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }
        // 权限码的名称和说明要和种子模板一字不差，否则重跑种子时会互相改来改去。
        foreach (var code in new[] { Permissions.Inventory.View, Permissions.Inventory.Receive, Permissions.Inventory.Manage })
        {
            var seed = Assert.Single(PermissionSeedData.AllPermissions, permission => permission.Code == code);
            Assert.Contains($"(N'{code}', N'{seed.Name}',", apply, StringComparison.Ordinal);
            Assert.Contains($"N'{seed.Description}'", apply, StringComparison.Ordinal);
            Assert.Equal("分店管理", seed.Category);
        }
        // 实体不进自动建表清单：表只由这条迁移创建。
        var contextSource = System.IO.File.ReadAllText(
            System.IO.Path.Combine(FindRepoRoot(), "services", "backend", "BlazorApp.Api", "Data", "SqlSugarContext.cs"));
        Assert.DoesNotContain("StoreStock", contextSource, StringComparison.Ordinal);

        Assert.Equal("20270101.002-store-inventory", SchemaMigrationCoordinator.StoreInventoryMigrationId);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.StoreInventoryMigrationId);
    }

    [Fact]
    public void StoreStocktakeSchema_错误号53370段_只建五张空表加两个可空列和两个权限码_不碰已有数据_只在Main迁移链且排在第1批之后()
    {
        var apply = StoreStocktakeSchema.ApplySql.ReplaceLineEndings("\n");
        var verify = StoreStocktakeSchema.VerifySql;
        foreach (var code in new[] { 53370, 53371, 53372, 53373, 53374, 53375 })
        {
            Assert.Contains($"THROW {code}", verify, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", apply, StringComparison.Ordinal);
        }
        foreach (var table in new[]
        {
            "StoreStockArea", "StoreStockCount", "StoreStockCountLine", "StoreStockCountUnclaimed", "StoreStockAdjustment",
        })
        {
            Assert.Contains($"IF OBJECT_ID(N'dbo.{table}', N'U') IS NULL", apply, StringComparison.Ordinal);
            Assert.Contains($"CREATE TABLE [dbo].[{table}] (", apply, StringComparison.Ordinal);
        }
        // 第 1 批的库存设置表只加两个可空列（空 = 用默认门槛），重跑不重复加。
        foreach (var column in new[] { "CountLargeQuantity", "CountLargeAmount" })
        {
            Assert.Contains(
                $"IF OBJECT_ID(N'dbo.StoreStockSetting', N'U') IS NOT NULL AND COL_LENGTH(N'dbo.StoreStockSetting', N'{column}') IS NULL\n"
                + $"        ALTER TABLE [dbo].[StoreStockSetting] ADD [{column}] decimal(18,2) NULL;",
                apply,
                StringComparison.Ordinal);
        }
        // 一个区域、一个人的单品盘点，同一时间都只有一张进行中的；一张单里一个商品只有一行；重复提交的录入和登记只记一次。
        foreach (var index in new[]
        {
            """
                    CREATE UNIQUE NONCLUSTERED INDEX [UX_StoreStockCount_OpenArea]
                        ON [dbo].[StoreStockCount] ([StoreCode], [AreaGuid])
                        WHERE [Status] = 1 AND [AreaGuid] IS NOT NULL;
            """,
            """
                    CREATE UNIQUE NONCLUSTERED INDEX [UX_StoreStockCount_OpenSingle]
                        ON [dbo].[StoreStockCount] ([StoreCode], [CounterUserGuid])
                        WHERE [Status] = 1 AND [AreaGuid] IS NULL;
            """,
            """
                    CREATE UNIQUE CLUSTERED INDEX [CX_StoreStockCountLine_Count_Product]
                        ON [dbo].[StoreStockCountLine] ([CountGuid], [ProductCode], [SetCodeId]);
            """,
            """
                    CREATE UNIQUE NONCLUSTERED INDEX [UX_StoreStockCountUnclaimed_Count_Entry]
                        ON [dbo].[StoreStockCountUnclaimed] ([CountGuid], [EntryId]);
            """,
            """
                    CREATE UNIQUE NONCLUSTERED INDEX [UX_StoreStockAdjustment_Store_Request]
                        ON [dbo].[StoreStockAdjustment] ([StoreCode], [RequestId], [SetCodeId]);
            """,
        })
        {
            Assert.Contains(index.ReplaceLineEndings("\n"), apply, StringComparison.Ordinal);
        }
        // 迁移不写任何盘点或登记数据、不改库存和流水、不动单据和销量：跑完之后没开库存的店和原来一样。
        foreach (var forbidden in new[]
        {
            "UPDATE ", "DELETE ", "DROP ", "MERGE ", "TRUNCATE ", "INSERT INTO [dbo].[StoreStock",
            "StoreLocalSupplierInvoice", "WareHouseOrder", "ProductStoreDailySalesStatistic", "[Product]", "PackCarton",
        })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }
        // 权限码的名称和说明要和种子模板一字不差，否则重跑种子时会互相改来改去。
        foreach (var code in new[] { Permissions.Inventory.Count, Permissions.Inventory.Adjust })
        {
            var seed = Assert.Single(PermissionSeedData.AllPermissions, permission => permission.Code == code);
            Assert.Contains($"(N'{code}', N'{seed.Name}',", apply, StringComparison.Ordinal);
            Assert.Contains($"N'{seed.Description}'", apply, StringComparison.Ordinal);
            Assert.Equal("分店管理", seed.Category);
        }
        // 店长、订货账号（连同种子模板里的中文别名）各授两个码；仓库经理和店员不在这里授。
        foreach (var role in new[] { "StoreManager", "店长", "Order", "订货员" })
        {
            Assert.Contains($"(N'{role}', N'Inventory.Count'), (N'{role}', N'Inventory.Adjust')", apply, StringComparison.Ordinal);
        }
        Assert.DoesNotContain("WarehouseManager", apply, StringComparison.Ordinal);
        Assert.DoesNotContain("StoreStaff'", apply, StringComparison.Ordinal);

        Assert.Equal("20270102.001-store-stocktake", SchemaMigrationCoordinator.StoreStocktakeMigrationId);
        var steps = SchemaMigrationCoordinator.MainMigrationSteps.Select(step => step.MigrationId).ToList();
        Assert.True(
            steps.IndexOf(SchemaMigrationCoordinator.StoreInventoryMigrationId)
            < steps.IndexOf(SchemaMigrationCoordinator.StoreStocktakeMigrationId));
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.StoreStocktakeMigrationId);
    }

    [Fact]
    public void StoreReorderSchema_错误号53380段_只建八张空表和一个权限码_不碰单据商品销量和库存_只在Main迁移链且排在分店库存之后()
    {
        var apply = StoreReorderSchema.ApplySql.ReplaceLineEndings("\n");
        var verify = StoreReorderSchema.VerifySql;
        foreach (var code in new[] { 53380, 53381, 53382, 53383, 53384 })
        {
            Assert.Contains($"THROW {code}", verify, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", apply, StringComparison.Ordinal);
        }
        var entities = new[]
        {
            typeof(BlazorApp.Shared.Models.StoreReorderSuggestion), typeof(BlazorApp.Shared.Models.StoreReorderRun),
            typeof(BlazorApp.Shared.Models.StoreReorderPlacedOrder), typeof(BlazorApp.Shared.Models.StoreReorderPlacedOrderLine),
            typeof(BlazorApp.Shared.Models.LocalSupplierReorderSetting), typeof(BlazorApp.Shared.Models.StoreReorderOpportunity),
            typeof(BlazorApp.Shared.Models.StoreReorderDismissal), typeof(BlazorApp.Shared.Models.ProductOrderInner),
        };
        // 门禁里的列清单：(表, 列, 类型, 可空)。
        var expectedColumns = Regex.Matches(verify, @"\(N'(\w+)', N'(\w+)', N'(\w+)', \d+, \d+, ([01])\)")
            .Select(match => (Table: match.Groups[1].Value, Column: match.Groups[2].Value, Type: match.Groups[3].Value, Nullable: match.Groups[4].Value == "1"))
            .ToList();
        var nullability = new NullabilityInfoContext();
        foreach (var entity in entities)
        {
            var table = entity.GetCustomAttribute<SqlSugar.SugarTable>()!.TableName;
            Assert.Equal(entity.Name, table);
            Assert.Contains($"IF OBJECT_ID(N'dbo.{table}', N'U') IS NULL", apply, StringComparison.Ordinal);
            Assert.Contains($"CREATE TABLE [dbo].[{table}] (", apply, StringComparison.Ordinal);
            Assert.Contains($"OBJECT_ID(N'dbo.{table}', N'U') IS NULL", verify, StringComparison.Ordinal);

            // 实体的每个属性都要有一列，类型和可空性对得上：实体多了一列而迁移没建，SQLite 的测试看不出来。
            var properties = entity.GetProperties(BindingFlags.Public | BindingFlags.Instance);
            Assert.Equal(
                properties.Select(property => property.Name).Order(StringComparer.Ordinal),
                expectedColumns.Where(column => column.Table == table).Select(column => column.Column).Order(StringComparer.Ordinal));
            foreach (var property in properties)
            {
                var column = Assert.Single(expectedColumns, item => item.Table == table && item.Column == property.Name);
                var clr = Nullable.GetUnderlyingType(property.PropertyType) ?? property.PropertyType;
                var isNullable = property.PropertyType.IsValueType
                    ? Nullable.GetUnderlyingType(property.PropertyType) != null
                    : nullability.Create(property).WriteState == NullabilityState.Nullable;
                Assert.True(column.Nullable == isNullable, $"{table}.{property.Name} 的可空性和迁移不一致");
                string[] types = clr == typeof(string) ? ["nvarchar"]
                    : clr == typeof(int) ? ["int"]
                    : clr == typeof(decimal) ? ["decimal"]
                    : clr == typeof(bool) ? ["bit"]
                    : clr == typeof(DateTime) ? ["date", "datetime2"]
                    : [];
                Assert.True(types.Contains(column.Type), $"{table}.{property.Name} 的类型和迁移不一致");
                // 建表语句里的类型和门禁认的是同一个（date 不能写成 datetime2）。
                Assert.Matches($@"\[{property.Name}\] {column.Type}[ (]", apply);
            }
        }
        Assert.Equal(expectedColumns.Count, entities.Sum(entity => entity.GetProperties(BindingFlags.Public | BindingFlags.Instance).Length));

        // 迁移只建空表、写一个权限码和它的授权：不往订货推荐的表里写东西，不改单据、不动销量、商品和库存。
        // 没有一家店启用库存时这些表一直是空的，现有功能和原来一样。
        foreach (var forbidden in new[]
        {
            "UPDATE ", "DELETE ", "DROP ", "MERGE ", "TRUNCATE ",
            "INSERT INTO [dbo].[StoreReorder", "INSERT INTO [dbo].[ProductOrderInner", "INSERT INTO [dbo].[LocalSupplierReorderSetting",
            "[StoreLocalSupplierInvoice", "[WareHouseOrder]", "[WareHouseOrderLine]", "[ProductStoreDailySalesStatistic", "[Product]", "[StoreStock",
        })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }
        // 权限码的名称和说明要和种子模板一字不差，否则重跑种子时会互相改来改去。
        var seed = Assert.Single(PermissionSeedData.AllPermissions, permission => permission.Code == Permissions.Inventory.Reorder);
        Assert.Contains($"(N'{seed.Code}', N'{seed.Name}',", apply, StringComparison.Ordinal);
        Assert.Contains($"N'{seed.Description}'", apply, StringComparison.Ordinal);
        Assert.Equal("分店管理", seed.Category);
        // 只授给店长和订货账号：店员靠打卡上班，总部靠「管理分店库存」，管理员自动拥有。
        foreach (var role in new[] { "StoreManager", "店长", "Order", "订货员" })
        {
            Assert.Contains($"(N'{role}', N'{Permissions.Inventory.Reorder}')", apply, StringComparison.Ordinal);
        }
        foreach (var role in new[] { "StoreStaff", "店员", "WarehouseManager", "Admin" })
        {
            Assert.DoesNotContain($"N'{role}'", apply, StringComparison.Ordinal);
        }
        // 实体不进自动建表清单：表只由这条迁移创建。
        var contextSource = System.IO.File.ReadAllText(
            System.IO.Path.Combine(FindRepoRoot(), "services", "backend", "BlazorApp.Api", "Data", "SqlSugarContext.cs"));
        foreach (var name in new[] { "StoreReorder", "ProductOrderInner", "LocalSupplierReorderSetting" })
        {
            Assert.DoesNotContain(name, contextSource, StringComparison.Ordinal);
        }

        Assert.Equal("20270102.002-store-reorder", SchemaMigrationCoordinator.StoreReorderMigrationId);
        var mainSteps = SchemaMigrationCoordinator.MainMigrationSteps.Select(step => step.MigrationId).ToList();
        Assert.True(
            mainSteps.IndexOf(SchemaMigrationCoordinator.StoreInventoryMigrationId)
            < mainSteps.IndexOf(SchemaMigrationCoordinator.StoreReorderMigrationId));
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.StoreReorderMigrationId);
    }

    [Fact]
    public void StoreAllocationSchema_错误号53390段_只加两个可空列两张空表和一个权限码_不回填不改存量数据_只在Main迁移链()
    {
        var apply = StoreAllocationSchema.ApplySql.ReplaceLineEndings("\n");
        var verify = StoreAllocationSchema.VerifySql;
        foreach (var code in new[] { 53390, 53391, 53392, 53393, 53394 })
        {
            Assert.Contains($"THROW {code}", verify, StringComparison.Ordinal);
        }
        // 只有「前置表不存在」这一条会出现在执行脚本里，其余错误号只属于只读门禁。
        foreach (var code in new[] { 53391, 53392, 53393, 53394 })
        {
            Assert.DoesNotContain($"THROW {code}", apply, StringComparison.Ordinal);
        }
        // 两个既有表各加一个可空列：可重复执行，不带默认值，不回填。
        Assert.Contains(
            "IF COL_LENGTH(N'dbo.WareHouseOrder', N'SourceType') IS NULL\n        ALTER TABLE [dbo].[WareHouseOrder] ADD [SourceType] int NULL;",
            apply,
            StringComparison.Ordinal);
        Assert.Contains(
            "IF COL_LENGTH(N'dbo.PackCartonItem', N'ChildQuantities') IS NULL\n        ALTER TABLE [dbo].[PackCartonItem] ADD [ChildQuantities] nvarchar(4000) NULL;",
            apply,
            StringComparison.Ordinal);
        foreach (var table in new[] { "StoreAllocationBatch", "StoreAllocationBatchOrder" })
        {
            Assert.Contains($"IF OBJECT_ID(N'dbo.{table}', N'U') IS NULL", apply, StringComparison.Ordinal);
            Assert.Contains($"CREATE TABLE [dbo].[{table}] (", apply, StringComparison.Ordinal);
        }
        // 防重复提交号全表唯一：两个请求同时到时由数据库兜底。
        Assert.Contains(
            "CREATE UNIQUE NONCLUSTERED INDEX [UX_StoreAllocationBatch_ClientRequestId]\n            ON [dbo].[StoreAllocationBatch] ([ClientRequestId]);",
            apply,
            StringComparison.Ordinal);
        // 不改、不删任何存量数据：存量订单和存量箱明细的新列保持为空，老流程和加列前一样。
        foreach (var forbidden in new[]
        {
            "UPDATE ", "DELETE ", "DROP ", "MERGE ", "TRUNCATE ", "DEFAULT", "INSERT INTO [dbo].[WareHouseOrder",
            "INSERT INTO [dbo].[PackCartonItem", "INSERT INTO [dbo].[StoreAllocation", "StoreStock", "[Product]",
        })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }
        // 权限码的名称和说明要和种子模板一字不差，否则重跑种子时会互相改来改去。
        var seed = Assert.Single(PermissionSeedData.AllPermissions, permission => permission.Code == Permissions.Warehouse.StoreAllocation);
        Assert.Contains($"(N'{seed.Code}', N'{seed.Name}',", apply, StringComparison.Ordinal);
        Assert.Contains($"N'{seed.Description}'", apply, StringComparison.Ordinal);
        Assert.Equal("仓库管理", seed.Category);
        Assert.Contains("(N'WarehouseManager', N'Warehouse.StoreAllocation')", apply, StringComparison.Ordinal);

        // 仓库订单在自动建表清单里：来源列必须同时在实体上，否则打开「同步已有表结构」会把它删掉。
        var sourceType = typeof(BlazorApp.Shared.Models.WareHouseOrder)
            .GetProperty(nameof(BlazorApp.Shared.Models.WareHouseOrder.SourceType))!;
        Assert.Equal(typeof(int?), sourceType.PropertyType);
        var childQuantities = typeof(BlazorApp.Shared.Models.PackCartonItem)
            .GetProperty(nameof(BlazorApp.Shared.Models.PackCartonItem.ChildQuantities))!;
        Assert.Equal(typeof(string), childQuantities.PropertyType);
        // 两张新表只由这条迁移创建，实体不进自动建表清单。
        var contextSource = System.IO.File.ReadAllText(
            System.IO.Path.Combine(FindRepoRoot(), "services", "backend", "BlazorApp.Api", "Data", "SqlSugarContext.cs"));
        Assert.DoesNotContain("StoreAllocation", contextSource, StringComparison.Ordinal);
        Assert.Contains("typeof(WareHouseOrder),", contextSource, StringComparison.Ordinal);

        Assert.Equal("20270102.003-store-allocation", SchemaMigrationCoordinator.StoreAllocationMigrationId);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.StoreAllocationMigrationId);
    }

    [Fact]
    public void AttendanceSevereLateSchema_错误号53232_只加一个可空列_不回填不改约束_只在Main迁移链且排在规则表之后()
    {
        var apply = AttendanceSevereLateSchema.ApplySql;
        Assert.Contains("THROW 53232", AttendanceSevereLateSchema.VerifySql, StringComparison.Ordinal);
        Assert.Contains("ADD [SevereLateMinutes] int NULL", apply, StringComparison.Ordinal);
        Assert.Contains("COL_LENGTH(N'dbo.AttendanceTimingRule', N'SevereLateMinutes') IS NULL", apply, StringComparison.Ordinal);
        foreach (var forbidden in new[] { "THROW ", "INSERT ", "UPDATE ", "DELETE ", "DROP ", "CONSTRAINT", "AttendanceSettings" })
        {
            Assert.DoesNotContain(forbidden, apply, StringComparison.OrdinalIgnoreCase);
        }
        Assert.Equal("20261215.003-attendance-severe-late", SchemaMigrationCoordinator.AttendanceSevereLateMigrationId);
        var mainSteps = SchemaMigrationCoordinator.MainMigrationSteps.Select(step => step.MigrationId).ToList();
        Assert.Equal(
            mainSteps.IndexOf(SchemaMigrationCoordinator.AttendanceTimingRuleMigrationId) + 1,
            mainSteps.IndexOf(SchemaMigrationCoordinator.AttendanceSevereLateMigrationId));
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.AttendanceSevereLateMigrationId);
    }

    [Fact]
    public void MyobPayslipSnapshotSchema_错误号54500起_两张表幂等新建_快照唯一键与区间索引_同步状态主键_只在Main迁移链且排在工资单迁移之后()
    {
        // 54500–54504 紧接 POS 设置迁移的 54490–54494，只出现在 VerifySql（54504 在 VerifySql 里出现两次：缺表与结构不兼容）。
        foreach (var code in new[] { "54500", "54501", "54502", "54503", "54504" })
        {
            Assert.Contains($"THROW {code}", MyobPayslipSnapshotSchema.VerifySql, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", MyobPayslipSnapshotSchema.ApplySql, StringComparison.Ordinal);
        }

        // 幂等：表 / 索引存在就跳过；只新建，不改不删既有对象与数据。
        Assert.Contains("OBJECT_ID(N'dbo.MyobPayslipSnapshot', N'U') IS NULL", MyobPayslipSnapshotSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("OBJECT_ID(N'dbo.MyobPayslipSyncState', N'U') IS NULL", MyobPayslipSnapshotSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("CREATE UNIQUE NONCLUSTERED INDEX [UX_MyobPayslipSnapshot_Connection_SlipKey]", MyobPayslipSnapshotSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("CREATE NONCLUSTERED INDEX [IX_MyobPayslipSnapshot_Connection_PaymentDate]", MyobPayslipSnapshotSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[PaymentDate] DESC", MyobPayslipSnapshotSchema.ApplySql, StringComparison.Ordinal);
        Assert.DoesNotContain("DROP ", MyobPayslipSnapshotSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("UPDATE ", MyobPayslipSnapshotSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("DELETE ", MyobPayslipSnapshotSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("ALTER ", MyobPayslipSnapshotSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("HbwebSysRolePermissions", MyobPayslipSnapshotSchema.ApplySql, StringComparison.Ordinal);

        // 实体每一列都出现在建表语句与列签名校验里（防止加了属性忘改迁移）；年薪 / 生日 / 银行 / TFN 类列一律没有。
        foreach (var entity in new[] { typeof(BlazorApp.Api.Models.Myob.MyobPayslipSnapshot), typeof(BlazorApp.Api.Models.Myob.MyobPayslipSyncState) })
        {
            foreach (var property in entity.GetProperties())
            {
                Assert.Contains($"[{property.Name}]", MyobPayslipSnapshotSchema.ApplySql, StringComparison.Ordinal);
                Assert.Contains($"N'{property.Name}'", MyobPayslipSnapshotSchema.VerifySql, StringComparison.Ordinal);
            }
        }

        foreach (var forbidden in new[] { "AnnualSalary", "DateOfBirth", "Birth", "Bsb", "BankAccount", "Tfn" })
        {
            Assert.DoesNotContain(forbidden, MyobPayslipSnapshotSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        }

        var mainIds = SchemaMigrationCoordinator.MainMigrationSteps.Select(step => step.MigrationId).ToList();
        Assert.Contains(SchemaMigrationCoordinator.MyobPayslipSnapshotMigrationId, mainIds);
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.MyobPayslipSnapshotMigrationId
        );
        Assert.True(
            mainIds.IndexOf(SchemaMigrationCoordinator.MyobPayslipSnapshotMigrationId)
                > mainIds.IndexOf(SchemaMigrationCoordinator.MyobPayslipMigrationId)
        );
    }

    [Fact]
    public void StoreSpecialProductCategorySchema_错误号自成一段_两张表幂等新建_全部非过滤索引_只在Main迁移链()
    {
        // 54470–54474 自成一段（与员工通知的 54450–54463 不重叠；54475–54479 预留），只出现在 VerifySql，不出现在 ApplySql。
        foreach (var code in new[] { "54470", "54471", "54472", "54473", "54474" })
        {
            Assert.Contains($"THROW {code}", StoreSpecialProductCategorySchema.VerifySql, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", StoreSpecialProductCategorySchema.ApplySql, StringComparison.Ordinal);
        }

        // 两张表都是不存在才建（可重复执行），主键、索引同样不存在才建。
        foreach (var table in new[] { "StoreSpecialProductCategory", "StoreSpecialProductCategoryItem" })
        {
            Assert.Contains($"OBJECT_ID(N'dbo.{table}', N'U') IS NULL", StoreSpecialProductCategorySchema.ApplySql, StringComparison.Ordinal);
            Assert.Contains($"CONSTRAINT [PK_{table}] PRIMARY KEY", StoreSpecialProductCategorySchema.ApplySql, StringComparison.Ordinal);
            Assert.Contains($"OBJECT_ID(N'dbo.{table}', N'U') IS NULL", StoreSpecialProductCategorySchema.VerifySql, StringComparison.Ordinal);
        }

        // 号段不得与员工通知（54450–54463）重叠：员工通知的任何一个号都不能出现在本迁移 SQL 里。
        for (var code = 54450; code <= 54463; code++)
        {
            Assert.DoesNotContain($"THROW {code}", StoreSpecialProductCategorySchema.ApplySql + StoreSpecialProductCategorySchema.VerifySql, StringComparison.Ordinal);
        }

        Assert.Contains("PRIMARY KEY CLUSTERED ([StoreCode], [ProductCode])", StoreSpecialProductCategorySchema.ApplySql, StringComparison.Ordinal);
        foreach (var index in new[]
                 {
                     "UX_StoreSpecialProductCategory_Store_Name",
                     "IX_StoreSpecialProductCategory_Store_Sort",
                     "IX_StoreSpecialProductCategoryItem_Store_Category_Sort",
                 })
        {
            Assert.Contains(index, StoreSpecialProductCategorySchema.ApplySql, StringComparison.Ordinal);
            Assert.Contains(index, StoreSpecialProductCategorySchema.VerifySql, StringComparison.Ordinal);
        }

        // 同店名称唯一索引；所有索引都是非过滤索引（手工 sqlcmd 执行无需 -I），门禁里也拒绝过滤索引。
        Assert.Contains("CREATE UNIQUE NONCLUSTERED INDEX [UX_StoreSpecialProductCategory_Store_Name]", StoreSpecialProductCategorySchema.ApplySql, StringComparison.Ordinal);
        Assert.DoesNotContain(" WHERE ", StoreSpecialProductCategorySchema.ApplySql.Replace("WHERE [object_id]", string.Empty), StringComparison.Ordinal);
        Assert.Contains("i.[has_filter] = 1", StoreSpecialProductCategorySchema.VerifySql, StringComparison.Ordinal);

        // BaseEntity 审计列：CreatedAt datetime2 NOT NULL，IsDeleted bit 默认 0；颜色 nvarchar(16) 可空。
        Assert.Contains("[CreatedAt] datetime2 NOT NULL", StoreSpecialProductCategorySchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[IsDeleted] bit NOT NULL CONSTRAINT [DF_StoreSpecialProductCategory_IsDeleted] DEFAULT (0)", StoreSpecialProductCategorySchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[Color] nvarchar(16) NULL", StoreSpecialProductCategorySchema.ApplySql, StringComparison.Ordinal);

        // 只新建表：不删不改既有数据，不动权限表（复用 PosTerminal.SpecialProducts.*，不加新权限码）。
        Assert.DoesNotContain("DROP ", StoreSpecialProductCategorySchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("UPDATE ", StoreSpecialProductCategorySchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("DELETE ", StoreSpecialProductCategorySchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("ALTER ", StoreSpecialProductCategorySchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("HbwebSysPermissions", StoreSpecialProductCategorySchema.ApplySql, StringComparison.Ordinal);

        // 收银端设置下发迁移：只新建三张表 + 幂等插入两个权限码，不改既有表、不删数据、不授予角色。
        Assert.Contains("CREATE TABLE [dbo].[PosSettingValue]", PosSettingsSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("CREATE TABLE [dbo].[PosSettingChange]", PosSettingsSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("CREATE TABLE [dbo].[PosSettingAck]", PosSettingsSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("WHERE NOT EXISTS", PosSettingsSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("N'PosSettings.View'", PosSettingsSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("N'PosSettings.Manage'", PosSettingsSchema.ApplySql, StringComparison.Ordinal);
        foreach (var forbidden in new[] { "ALTER ", "DELETE ", "DROP ", "HbwebSysRolePermissions" })
        {
            Assert.DoesNotContain(forbidden, PosSettingsSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        }

        // 收银端现金进出权限迁移只幂等插入三个权限码，不建表、不改表、不删数据、不授予角色。
        Assert.Contains("WHERE NOT EXISTS", PosCashMovementPermissionSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("Permissions.PosTerminal.CashMovement.CashIn", PosCashMovementPermissionSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("Permissions.PosTerminal.CashMovement.CashOut", PosCashMovementPermissionSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("Permissions.PosTerminal.CashMovement.Void", PosCashMovementPermissionSchema.ApplySql, StringComparison.Ordinal);
        foreach (var forbidden in new[] { "CREATE TABLE", "ALTER ", "DELETE ", "DROP ", "HbwebSysRolePermissions" })
        {
            Assert.DoesNotContain(forbidden, PosCashMovementPermissionSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        }

        Assert.Contains(
            SchemaMigrationCoordinator.MainMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.StoreSpecialProductCategoryMigrationId
        );
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.StoreSpecialProductCategoryMigrationId
        );
    }

    [Fact]
    public void UserPreferenceSchema_错误号自成一段_建表幂等_只在Main迁移链_不动既有表()
    {
        foreach (var code in new[] { "54380", "54381", "54382" })
        {
            Assert.Contains($"THROW {code}", UserPreferenceSchema.VerifySql, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", UserPreferenceSchema.ApplySql, StringComparison.Ordinal);
        }

        Assert.Contains("IF OBJECT_ID(N'dbo.UserPreference', N'U') IS NULL", UserPreferenceSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("PRIMARY KEY CLUSTERED ([UserGUID], [PreferenceKey])", UserPreferenceSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[UserGUID] nvarchar(50) NOT NULL", UserPreferenceSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[PreferenceKey] nvarchar(64) NOT NULL", UserPreferenceSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[PreferenceValue] nvarchar(200) NOT NULL", UserPreferenceSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[UpdatedAtUtc] datetime2 NOT NULL", UserPreferenceSchema.ApplySql, StringComparison.Ordinal);
        // 只新建表：不改既有表、不删改数据、不写权限表。
        Assert.DoesNotContain("ALTER TABLE", UserPreferenceSchema.ApplySql, StringComparison.Ordinal);
        Assert.DoesNotContain("DROP ", UserPreferenceSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("UPDATE ", UserPreferenceSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("DELETE ", UserPreferenceSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("HbwebSysPermissions", UserPreferenceSchema.ApplySql, StringComparison.Ordinal);

        Assert.Contains(
            SchemaMigrationCoordinator.MainMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.UserPreferenceMigrationId
        );
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.UserPreferenceMigrationId
        );
    }

    [Fact]
    public void MyobPayslipSchema_错误号自成一段_建表与权限入库幂等_只在Main迁移链_不授予角色_不含工资内容列()
    {
        // 54370–54379 为 MYOB 工资单专用，不得与 54350–54359（工资类别）、54360–54363（同步批次）冲突。
        foreach (var code in new[] { "54370", "54371", "54372", "54373" })
        {
            Assert.Contains($"THROW {code}", MyobPayslipSchema.VerifySql, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", MyobPayslipSchema.ApplySql, StringComparison.Ordinal);
        }

        Assert.Contains("OBJECT_ID(N'dbo.MyobPayslipViewLog', N'U') IS NULL", MyobPayslipSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("IF NOT EXISTS (SELECT 1 FROM sys.indexes", MyobPayslipSchema.ApplySql, StringComparison.Ordinal);
        // 两个新权限码幂等写入、默认不授予任何角色。
        Assert.Contains("Myob.Payslip.ViewManagedStore", MyobPayslipSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("Myob.Payslip.ViewAllStores", MyobPayslipSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("WHERE NOT EXISTS", MyobPayslipSchema.ApplySql, StringComparison.Ordinal);
        Assert.DoesNotContain("HbwebSysRolePermissions", MyobPayslipSchema.ApplySql, StringComparison.Ordinal);
        Assert.DoesNotContain("DROP ", MyobPayslipSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("UPDATE ", MyobPayslipSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("DELETE ", MyobPayslipSchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        // 查看记录只允许这些列：不得出现金额、姓名等工资内容。
        var createStart = MyobPayslipSchema.ApplySql.IndexOf("CREATE TABLE [dbo].[MyobPayslipViewLog]", StringComparison.Ordinal);
        var createEnd = MyobPayslipSchema.ApplySql.IndexOf("CONSTRAINT [PK_MyobPayslipViewLog]", StringComparison.Ordinal);
        Assert.True(createStart >= 0 && createEnd > createStart);
        var createTable = MyobPayslipSchema.ApplySql[createStart..createEnd];
        foreach (var banned in new[] { "Amount", "Gross", "Net", "Name", "Salary", "Bank" })
        {
            Assert.DoesNotContain($"[{banned}", createTable, StringComparison.OrdinalIgnoreCase);
        }

        Assert.Contains(
            SchemaMigrationCoordinator.MainMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.MyobPayslipMigrationId
        );
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.MyobPayslipMigrationId
        );
    }

    [Fact]
    public void MyobPayCategorySchema_错误号自成一段_建表幂等_只在Main迁移链_不新增权限码()
    {
        // 54350–54359 为 MYOB 工资类别映射专用，不得与 54330–54334（连接）、54340–54345（员工绑定）冲突。
        foreach (var code in new[] { "54350", "54351", "54352" })
        {
            Assert.Contains($"THROW {code}", MyobPayCategorySchema.VerifySql, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", MyobPayCategorySchema.ApplySql, StringComparison.Ordinal);
        }

        Assert.Contains("IF OBJECT_ID(N'dbo.MyobPayCategoryMapping', N'U') IS NULL", MyobPayCategorySchema.ApplySql, StringComparison.Ordinal);
        // 只建表：不改既有表、不删数据、不写权限表。
        Assert.DoesNotContain("ALTER TABLE", MyobPayCategorySchema.ApplySql, StringComparison.Ordinal);
        Assert.DoesNotContain("DROP ", MyobPayCategorySchema.ApplySql, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("HbwebSysPermissions", MyobPayCategorySchema.ApplySql, StringComparison.Ordinal);

        Assert.Contains(
            SchemaMigrationCoordinator.MainMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.MyobPayCategoryMigrationId
        );
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.MyobPayCategoryMigrationId
        );
    }

    [Fact]
    public void MyobEmployeeBindingSchema_错误号自成一段_只在Main迁移链()
    {
        // 54340–54349 为 MYOB 员工绑定专用，不得与 54330–54334（MYOB 连接）冲突。
        foreach (var code in new[] { "54340", "54341", "54342", "54343", "54344", "54345" })
        {
            Assert.Contains($"THROW {code}", MyobEmployeeBindingSchema.VerifySql, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", MyobEmployeeBindingSchema.ApplySql, StringComparison.Ordinal);
        }

        Assert.Contains(
            SchemaMigrationCoordinator.MainMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.MyobEmployeeBindingMigrationId
        );
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.MyobEmployeeBindingMigrationId
        );
    }

    [Fact]
    public void MyobConnectionSchema_错误号自成一段_建表幂等且只在Main迁移链()
    {
        // 54330–54339 为 MYOB 对接专用，不得与 54310–54313（考勤工资）、54320–54324（主 API 用量）冲突。
        foreach (var code in new[] { "54330", "54331", "54332", "54333", "54334" })
        {
            Assert.Contains($"THROW {code}", MyobConnectionSchema.VerifySql, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", MyobConnectionSchema.ApplySql, StringComparison.Ordinal);
        }

        Assert.Contains("IF OBJECT_ID(N'dbo.MyobConnection', N'U') IS NULL", MyobConnectionSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("IF OBJECT_ID(N'dbo.MyobStoreMapping', N'U') IS NULL", MyobConnectionSchema.ApplySql, StringComparison.Ordinal);
        // 一个分店只对应一个公司文件、一个公司文件只有一条连接：由主键与唯一索引在库里保证。
        Assert.Contains("PRIMARY KEY CLUSTERED ([StoreCode])", MyobConnectionSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("UX_MyobConnection_BusinessId", MyobConnectionSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[Status] IN (N'Active', N'NeedsReauth', N'Disconnected')", MyobConnectionSchema.ApplySql, StringComparison.Ordinal);
        // 只建表 + 幂等写入权限码，不改任何既有表；权限码不授予任何角色。
        Assert.DoesNotContain("ALTER TABLE", MyobConnectionSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("Myob.Connection.Manage", MyobConnectionSchema.ApplySql, StringComparison.Ordinal);
        Assert.DoesNotContain("HbwebSysRolePermissions", MyobConnectionSchema.ApplySql, StringComparison.Ordinal);

        Assert.Contains(
            SchemaMigrationCoordinator.MainMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.MyobConnectionMigrationId
        );
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.MyobConnectionMigrationId
        );
    }

    [Fact]
    public void MainApiEntryUsageSchema_错误号自成一段_建表幂等且只在Main迁移链()
    {
        // 54320–54329 为主 API 用量表专用，不得与 54300–54303（POS 用量表）、54310–54313（考勤工资）冲突。
        foreach (var code in new[] { "54320", "54321", "54322", "54323", "54324" })
        {
            Assert.Contains($"THROW {code}", MainApiEntryUsageSchema.VerifySql, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", MainApiEntryUsageSchema.ApplySql, StringComparison.Ordinal);
        }

        Assert.Contains("IF OBJECT_ID(N'dbo.MainApiEntryUsageDaily', N'U') IS NULL", MainApiEntryUsageSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("PRIMARY KEY CLUSTERED ([UsageDate], [Entry], [ClientKind])", MainApiEntryUsageSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[Entry] IN (N'edge', N'aws', N'direct', N'unknown')", MainApiEntryUsageSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[ClientKind] IN (N'web', N'app', N'other')", MainApiEntryUsageSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[UpdatedAt] datetime2 NOT NULL", MainApiEntryUsageSchema.ApplySql, StringComparison.Ordinal);
        // 只建表，不改任何既有表。
        Assert.DoesNotContain("ALTER TABLE", MainApiEntryUsageSchema.ApplySql, StringComparison.Ordinal);

        Assert.Contains(
            SchemaMigrationCoordinator.MainMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.MainApiEntryUsageMigrationId
        );
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.MainApiEntryUsageMigrationId
        );
    }

    [Fact]
    public void PosApiEntryUsageSchema_错误号自成一段_建表幂等且只在Main迁移链()
    {
        // 54300–54309 为用量表专用，不得与 HelpFaq（542xx）、分店 / 设备入口（541xx）冲突。
        foreach (var code in new[] { "54300", "54301", "54302", "54303" })
        {
            Assert.Contains($"THROW {code}", PosApiEntryUsageSchema.VerifySql, StringComparison.Ordinal);
            Assert.DoesNotContain($"THROW {code}", PosApiEntryUsageSchema.ApplySql, StringComparison.Ordinal);
        }

        // 建表幂等：先判存在再建；主键 (日期, 分店, 入口)、入口 CHECK 白名单与 4 个计数 / 时间列都要有。
        Assert.Contains("IF OBJECT_ID(N'dbo.PosApiEntryUsageDaily', N'U') IS NULL", PosApiEntryUsageSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("PRIMARY KEY CLUSTERED ([UsageDate], [StoreCode], [Entry])", PosApiEntryUsageSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[Entry] IN (N'edge', N'aws', N'direct', N'unknown')", PosApiEntryUsageSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[UsageDate] date NOT NULL", PosApiEntryUsageSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[RequestCount] bigint NOT NULL", PosApiEntryUsageSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[Status4xxCount] bigint NOT NULL", PosApiEntryUsageSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[Status5xxCount] bigint NOT NULL", PosApiEntryUsageSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[UpdatedAt] datetime2 NOT NULL", PosApiEntryUsageSchema.ApplySql, StringComparison.Ordinal);
        // 只建表，不改任何既有表。
        Assert.DoesNotContain("ALTER TABLE", PosApiEntryUsageSchema.ApplySql, StringComparison.Ordinal);

        Assert.Contains(
            SchemaMigrationCoordinator.MainMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.PosApiEntryUsageMigrationId
        );
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.PosApiEntryUsageMigrationId
        );
    }

    [Fact]
    public async Task CheckAsync_使用帮助FAQ签名漂移时阻止启动且不写库()
    {
        var runtime = new FakeSchemaMigrationRuntime
        {
            HelpFaqVerifyException = new HelpFaqSchemaMismatchException(),
        };
        foreach (var step in SchemaMigrationCoordinator.MainMigrationSteps)
            runtime.MarkApplied(SchemaDatabase.Main, step.MigrationId);
        foreach (var step in SchemaMigrationCoordinator.PosmMigrationSteps)
            runtime.MarkApplied(SchemaDatabase.Posm, step.MigrationId);

        var result = await CreateCoordinator(runtime).CheckAsync(CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal(SchemaExitCodes.SchemaNotReady, result.ExitCode);
        Assert.Equal(SchemaDiagnosticCodes.HelpFaqIncompatible, result.DiagnosticCode);
        Assert.Equal("SCHEMA_HELP_FAQ_INCOMPATIBLE", result.DiagnosticCode);
        Assert.DoesNotContain(
            runtime.Events,
            entry => entry.StartsWith("Apply:") || entry.StartsWith("Record:")
        );
    }

    [Fact]
    public async Task CheckAsync_使用帮助FAQ迁移未登记时优先报主库迁移缺失且不校验签名()
    {
        // 生产尚未执行 --schema=migrate：门禁报「迁移缺失」，不去校验一张尚未建出来的表。
        var runtime = new FakeSchemaMigrationRuntime();
        foreach (var step in SchemaMigrationCoordinator.MainMigrationSteps.Where(step =>
                     step.MigrationId != SchemaMigrationCoordinator.HelpFaqMigrationId))
            runtime.MarkApplied(SchemaDatabase.Main, step.MigrationId);
        foreach (var step in SchemaMigrationCoordinator.PosmMigrationSteps)
            runtime.MarkApplied(SchemaDatabase.Posm, step.MigrationId);

        var result = await CreateCoordinator(runtime).CheckAsync(CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal(SchemaDiagnosticCodes.MainMigrationMissing, result.DiagnosticCode);
        Assert.DoesNotContain("VerifyHelpFaq", runtime.Events);
    }

    [Fact]
    public async Task MigrateAsync_使用帮助FAQ签名不兼容时返回专用诊断码且不登记账本()
    {
        var runtime = new FakeSchemaMigrationRuntime
        {
            HelpFaqVerifyException = new HelpFaqSchemaMismatchException(),
        };

        var result = await CreateCoordinator(runtime).MigrateAsync(CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal(SchemaExitCodes.SchemaNotReady, result.ExitCode);
        Assert.Equal(SchemaDiagnosticCodes.HelpFaqIncompatible, result.DiagnosticCode);
        Assert.DoesNotContain(
            $"Record:Main:{SchemaMigrationCoordinator.HelpFaqMigrationId}",
            runtime.Events
        );
    }

    [Fact]
    public void HelpFaqSchema_错误号自成一段且迁移不挂在启动迁移器下()
    {
        // 54200–54209 为 FAQ 专用，不得与其它 Schema 文件冲突。
        Assert.Contains("THROW 54200", HelpFaqSchema.VerifySql, StringComparison.Ordinal);
        Assert.Contains("THROW 54201", HelpFaqSchema.VerifySql, StringComparison.Ordinal);
        Assert.Contains("THROW 54202", HelpFaqSchema.VerifySql, StringComparison.Ordinal);
        Assert.Contains("THROW 54203", HelpFaqSchema.VerifySql, StringComparison.Ordinal);
        Assert.DoesNotContain("THROW 54200", HelpFaqSchema.ApplySql, StringComparison.Ordinal);

        // 建表 SQL 必须幂等：先判存在再建；Code 全局唯一索引、(Tab, Code) 唯一索引与 DraftJson 列都要有。
        Assert.Contains("IF OBJECT_ID(N'dbo.HelpFaqGroup', N'U') IS NULL", HelpFaqSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("IF OBJECT_ID(N'dbo.HelpFaqQuestion', N'U') IS NULL", HelpFaqSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("UX_HelpFaqQuestion_Code", HelpFaqSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("UX_HelpFaqGroup_Tab_Code", HelpFaqSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[DraftJson] nvarchar(max) NULL", HelpFaqSchema.ApplySql, StringComparison.Ordinal);
        Assert.Contains("[Version] int NOT NULL", HelpFaqSchema.ApplySql, StringComparison.Ordinal);

        // 迁移步骤只在 Main 列表里，且不属于 POSM。
        Assert.Contains(
            SchemaMigrationCoordinator.MainMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.HelpFaqMigrationId
        );
        Assert.DoesNotContain(
            SchemaMigrationCoordinator.PosmMigrationSteps,
            step => step.MigrationId == SchemaMigrationCoordinator.HelpFaqMigrationId
        );
    }

    [Fact]
    public async Task MigrateAsync_设备入口回显迁移追加在POSM末尾且签名通过后才登记()
    {
        var runtime = new FakeSchemaMigrationRuntime();
        var coordinator = CreateCoordinator(runtime);

        // POSM 新迁移按日期追加在新收银审计风险（10-02）之后，是 POSM 链的最后一步。
        Assert.Equal(
            SchemaMigrationCoordinator.PosOperationAuditRiskMigrationId,
            SchemaMigrationCoordinator.PosmMigrationSteps[^2].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.PosDeviceApiEntryMigrationId,
            SchemaMigrationCoordinator.PosmMigrationSteps[^1].MigrationId
        );

        Assert.True((await coordinator.MigrateAsync(CancellationToken.None)).Success);
        var apply = $"Apply:Posm:{SchemaMigrationCoordinator.PosDeviceApiEntryMigrationId}";
        var record = $"Record:Posm:{SchemaMigrationCoordinator.PosDeviceApiEntryMigrationId}";
        var applyIndex = runtime.Events.IndexOf(apply);
        var verifyIndex = runtime.Events.IndexOf("VerifyPosDeviceApiEntry", applyIndex);
        Assert.True(applyIndex >= 0);
        Assert.True(applyIndex < verifyIndex && verifyIndex < runtime.Events.IndexOf(record));

        // 再跑一次：已登记，不再 Apply / Record。
        runtime.Events.Clear();
        Assert.True((await coordinator.MigrateAsync(CancellationToken.None)).Success);
        Assert.DoesNotContain(apply, runtime.Events);
        Assert.DoesNotContain(record, runtime.Events);
    }

    [Fact]
    public async Task MigrateAsync_老系统日志风险迁移追加在POSM末尾且签名通过后才登记()
    {
        var runtime = new FakeSchemaMigrationRuntime();
        var coordinator = CreateCoordinator(runtime);

        // POSM 新迁移按日期追加在 Linkly 多终端（09-03）之后，新收银审计风险（10-02）之前。
        Assert.Equal(
            SchemaMigrationCoordinator.LinklyMultiTerminalMigrationId,
            SchemaMigrationCoordinator.PosmMigrationSteps[^4].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.LegacyEmployeeLogRiskMigrationId,
            SchemaMigrationCoordinator.PosmMigrationSteps[^3].MigrationId
        );

        Assert.True((await coordinator.MigrateAsync(CancellationToken.None)).Success);
        var apply = $"Apply:Posm:{SchemaMigrationCoordinator.LegacyEmployeeLogRiskMigrationId}";
        var record = $"Record:Posm:{SchemaMigrationCoordinator.LegacyEmployeeLogRiskMigrationId}";
        var applyIndex = runtime.Events.IndexOf(apply);
        var verifyIndex = runtime.Events.IndexOf("VerifyLegacyEmployeeLogRisk", applyIndex);
        Assert.True(applyIndex >= 0);
        Assert.True(applyIndex < verifyIndex && verifyIndex < runtime.Events.IndexOf(record));

        runtime.Events.Clear();
        Assert.True((await coordinator.MigrateAsync(CancellationToken.None)).Success);
        Assert.DoesNotContain(apply, runtime.Events);
        Assert.DoesNotContain(record, runtime.Events);
        Assert.Contains("VerifyLegacyEmployeeLogRisk", runtime.Events);
    }

    [Fact]
    public async Task MigrateAsync_老系统日志风险签名失败不得登记新版本()
    {
        var runtime = new FakeSchemaMigrationRuntime
        {
            LegacyEmployeeLogRiskVerifyException = new LegacyEmployeeLogRiskSchemaMismatchException(),
        };
        foreach (var step in SchemaMigrationCoordinator.MainMigrationSteps)
            runtime.MarkApplied(SchemaDatabase.Main, step.MigrationId);
        foreach (var step in SchemaMigrationCoordinator.PosmMigrationSteps
                     .Where(step => step.MigrationId != SchemaMigrationCoordinator.LegacyEmployeeLogRiskMigrationId))
            runtime.MarkApplied(SchemaDatabase.Posm, step.MigrationId);

        var result = await CreateCoordinator(runtime).MigrateAsync(CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal(SchemaExitCodes.SchemaNotReady, result.ExitCode);
        Assert.Equal(SchemaDiagnosticCodes.LegacyEmployeeLogRiskIncompatible, result.DiagnosticCode);
        Assert.Contains(
            $"Apply:Posm:{SchemaMigrationCoordinator.LegacyEmployeeLogRiskMigrationId}",
            runtime.Events
        );
        Assert.Contains("VerifyLegacyEmployeeLogRisk", runtime.Events);
        Assert.DoesNotContain(
            $"Record:Posm:{SchemaMigrationCoordinator.LegacyEmployeeLogRiskMigrationId}",
            runtime.Events
        );
    }

    [Fact]
    public async Task CheckAsync_老系统日志风险账本缺失_保留PosmMissing且跳过签名门禁()
    {
        var runtime = new FakeSchemaMigrationRuntime
        {
            LegacyEmployeeLogRiskVerifyException = new LegacyEmployeeLogRiskSchemaMismatchException(),
        };
        foreach (var step in SchemaMigrationCoordinator.MainMigrationSteps)
            runtime.MarkApplied(SchemaDatabase.Main, step.MigrationId);
        foreach (var step in SchemaMigrationCoordinator.PosmMigrationSteps
                     .Where(step => step.MigrationId != SchemaMigrationCoordinator.LegacyEmployeeLogRiskMigrationId))
            runtime.MarkApplied(SchemaDatabase.Posm, step.MigrationId);

        var result = await CreateCoordinator(runtime).CheckAsync(CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal(SchemaExitCodes.SchemaNotReady, result.ExitCode);
        Assert.Equal(SchemaDiagnosticCodes.PosmMigrationMissing, result.DiagnosticCode);
        Assert.DoesNotContain("VerifyLegacyEmployeeLogRisk", runtime.Events);
    }

    [Fact]
    public async Task CheckAsync_老系统日志风险账本已登记但签名漂移_返回稳定不兼容诊断且不写库()
    {
        var runtime = new FakeSchemaMigrationRuntime
        {
            LegacyEmployeeLogRiskVerifyException = new LegacyEmployeeLogRiskSchemaMismatchException(),
        };
        foreach (var step in SchemaMigrationCoordinator.MainMigrationSteps)
            runtime.MarkApplied(SchemaDatabase.Main, step.MigrationId);
        foreach (var step in SchemaMigrationCoordinator.PosmMigrationSteps)
            runtime.MarkApplied(SchemaDatabase.Posm, step.MigrationId);

        var result = await CreateCoordinator(runtime).CheckAsync(CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal(SchemaExitCodes.SchemaNotReady, result.ExitCode);
        Assert.Equal(SchemaDiagnosticCodes.LegacyEmployeeLogRiskIncompatible, result.DiagnosticCode);
        Assert.Contains("VerifyLegacyEmployeeLogRisk", runtime.Events);
        Assert.DoesNotContain(
            runtime.Events,
            entry => entry.StartsWith("Apply:") || entry.StartsWith("Record:")
        );
    }

    [Fact]
    public async Task MigrateAsync_新收银审计风险迁移追加在POSM末尾且签名通过后才登记()
    {
        var runtime = new FakeSchemaMigrationRuntime();
        var coordinator = CreateCoordinator(runtime);

        // POSM 新迁移按日期追加在老系统日志风险（10-01）之后。
        Assert.Equal(
            SchemaMigrationCoordinator.LegacyEmployeeLogRiskMigrationId,
            SchemaMigrationCoordinator.PosmMigrationSteps[^3].MigrationId
        );
        Assert.Equal(
            SchemaMigrationCoordinator.PosOperationAuditRiskMigrationId,
            SchemaMigrationCoordinator.PosmMigrationSteps[^2].MigrationId
        );

        Assert.True((await coordinator.MigrateAsync(CancellationToken.None)).Success);
        var apply = $"Apply:Posm:{SchemaMigrationCoordinator.PosOperationAuditRiskMigrationId}";
        var record = $"Record:Posm:{SchemaMigrationCoordinator.PosOperationAuditRiskMigrationId}";
        var applyIndex = runtime.Events.IndexOf(apply);
        var verifyIndex = runtime.Events.IndexOf("VerifyPosOperationAuditRisk", applyIndex);
        Assert.True(applyIndex >= 0);
        Assert.True(applyIndex < verifyIndex && verifyIndex < runtime.Events.IndexOf(record));

        runtime.Events.Clear();
        Assert.True((await coordinator.MigrateAsync(CancellationToken.None)).Success);
        Assert.DoesNotContain(apply, runtime.Events);
        Assert.DoesNotContain(record, runtime.Events);
        Assert.Contains("VerifyPosOperationAuditRisk", runtime.Events);
    }

    [Fact]
    public async Task MigrateAsync_新收银审计风险签名失败不得登记新版本()
    {
        var runtime = new FakeSchemaMigrationRuntime
        {
            PosOperationAuditRiskVerifyException = new PosOperationAuditRiskSchemaMismatchException(),
        };
        foreach (var step in SchemaMigrationCoordinator.MainMigrationSteps)
            runtime.MarkApplied(SchemaDatabase.Main, step.MigrationId);
        foreach (var step in SchemaMigrationCoordinator.PosmMigrationSteps
                     .Where(step => step.MigrationId != SchemaMigrationCoordinator.PosOperationAuditRiskMigrationId))
            runtime.MarkApplied(SchemaDatabase.Posm, step.MigrationId);

        var result = await CreateCoordinator(runtime).MigrateAsync(CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal(SchemaExitCodes.SchemaNotReady, result.ExitCode);
        Assert.Equal(SchemaDiagnosticCodes.PosOperationAuditRiskIncompatible, result.DiagnosticCode);
        Assert.Contains(
            $"Apply:Posm:{SchemaMigrationCoordinator.PosOperationAuditRiskMigrationId}",
            runtime.Events
        );
        Assert.Contains("VerifyPosOperationAuditRisk", runtime.Events);
        Assert.DoesNotContain(
            $"Record:Posm:{SchemaMigrationCoordinator.PosOperationAuditRiskMigrationId}",
            runtime.Events
        );
    }

    [Fact]
    public async Task CheckAsync_新收银审计风险账本缺失_保留PosmMissing且跳过签名门禁()
    {
        var runtime = new FakeSchemaMigrationRuntime
        {
            PosOperationAuditRiskVerifyException = new PosOperationAuditRiskSchemaMismatchException(),
        };
        foreach (var step in SchemaMigrationCoordinator.MainMigrationSteps)
            runtime.MarkApplied(SchemaDatabase.Main, step.MigrationId);
        foreach (var step in SchemaMigrationCoordinator.PosmMigrationSteps
                     .Where(step => step.MigrationId != SchemaMigrationCoordinator.PosOperationAuditRiskMigrationId))
            runtime.MarkApplied(SchemaDatabase.Posm, step.MigrationId);

        var result = await CreateCoordinator(runtime).CheckAsync(CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal(SchemaExitCodes.SchemaNotReady, result.ExitCode);
        Assert.Equal(SchemaDiagnosticCodes.PosmMigrationMissing, result.DiagnosticCode);
        Assert.DoesNotContain("VerifyPosOperationAuditRisk", runtime.Events);
    }

    [Fact]
    public async Task CheckAsync_新收银审计风险账本已登记但签名漂移_返回稳定不兼容诊断且不写库()
    {
        var runtime = new FakeSchemaMigrationRuntime
        {
            PosOperationAuditRiskVerifyException = new PosOperationAuditRiskSchemaMismatchException(),
        };
        foreach (var step in SchemaMigrationCoordinator.MainMigrationSteps)
            runtime.MarkApplied(SchemaDatabase.Main, step.MigrationId);
        foreach (var step in SchemaMigrationCoordinator.PosmMigrationSteps)
            runtime.MarkApplied(SchemaDatabase.Posm, step.MigrationId);

        var result = await CreateCoordinator(runtime).CheckAsync(CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal(SchemaExitCodes.SchemaNotReady, result.ExitCode);
        Assert.Equal(SchemaDiagnosticCodes.PosOperationAuditRiskIncompatible, result.DiagnosticCode);
        Assert.Contains("VerifyPosOperationAuditRisk", runtime.Events);
        Assert.DoesNotContain(
            runtime.Events,
            entry => entry.StartsWith("Apply:") || entry.StartsWith("Record:")
        );
    }

    [Fact]
    public async Task MigrateAsync_定价曲线成功后登记且再次执行跳过()
    {
        var runtime = new FakeSchemaMigrationRuntime();
        var coordinator = CreateCoordinator(runtime);
        Assert.True((await coordinator.MigrateAsync(CancellationToken.None)).Success);
        var apply = $"Apply:Main:{SchemaMigrationCoordinator.PricingCurveMigrationId}";
        var record = $"Record:Main:{SchemaMigrationCoordinator.PricingCurveMigrationId}";
        Assert.True(runtime.Events.IndexOf(apply) < runtime.Events.IndexOf(record));
        runtime.Events.Clear();
        Assert.True((await coordinator.MigrateAsync(CancellationToken.None)).Success);
        Assert.DoesNotContain(apply, runtime.Events);
        Assert.DoesNotContain(record, runtime.Events);
        Assert.Contains("VerifyPricingCurve", runtime.Events);
    }

    private sealed class FakeSchemaMigrationRuntime : ISchemaMigrationRuntime
    {
        private readonly HashSet<(SchemaDatabase Database, string MigrationId)> _applied = [];

        public List<string> Events { get; } = [];
        public Dictionary<SchemaDatabase, Exception> ApplyFailures { get; } = [];
        public Exception? EnsureProvidersException { get; init; }
        public Exception? AcquireException { get; init; }
        public Exception? VerifyException { get; init; }
        public Exception? MobileVerifyException { get; init; }
        public Exception? ContainerDetailIndexesVerifyException { get; init; }
        public Exception? ContainerDetailCollaborationVerifyException { get; init; }
        public Exception? PricingCurveVerifyException { get; init; }
        public Exception? SalesDetailQueryProjectionVerifyException { get; init; }
        public Exception? ProductHqOutboxVerifyException { get; init; }
        public Exception? LinklyVerifyException { get; init; }
        public Exception? MobileOtaRuntimeTargetsVerifyException { get; init; }
        public Exception? LocalSupplierCategoryVerifyException { get; init; }
        public Exception? HelpFaqVerifyException { get; init; }
        public Exception? AttendanceLocationSampleBatchVerifyException { get; init; }
        public Exception? LegacyEmployeeLogRiskVerifyException { get; init; }
        public Exception? PosOperationAuditRiskVerifyException { get; init; }

        public void MarkApplied(SchemaDatabase database, string migrationId) =>
            _applied.Add((database, migrationId));

        public void EnsureSupportedProviders()
        {
            Events.Add("EnsureProviders");
            if (EnsureProvidersException is not null)
            {
                throw EnsureProvidersException;
            }
        }

        public Task ValidatePrerequisitesAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("Preflight");
            return Task.CompletedTask;
        }

        public Task<ISchemaMigrationSession> AcquireMigrationSessionAsync(
            SchemaDatabase database,
            CancellationToken cancellationToken
        )
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add($"Acquire:{database}");
            if (AcquireException is not null)
            {
                throw AcquireException;
            }

            return Task.FromResult<ISchemaMigrationSession>(new FakeSchemaMigrationSession(this, database));
        }

        public Task<bool> IsMigrationAppliedAsync(
            SchemaDatabase database,
            string migrationId,
            CancellationToken cancellationToken
        )
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add($"Check:{database}:{migrationId}");
            return Task.FromResult(_applied.Contains((database, migrationId)));
        }

        public Task ApplyMainBaselineAsync(CancellationToken cancellationToken) =>
            ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.MainMigrationId,
                cancellationToken
            );

        public Task ApplyBrowserExtensionSessionGrantAsync(
            CancellationToken cancellationToken
        ) => ApplyAsync(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.BrowserExtensionSessionGrantMigrationId,
            cancellationToken
        );

        public Task ApplyContainerDetailQueryIndexesAsync(
            CancellationToken cancellationToken
        ) => ApplyAsync(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.ContainerDetailQueryIndexesMigrationId,
            cancellationToken
        );

        public Task ApplyContainerDetailCollaborationAsync(
            CancellationToken cancellationToken
        ) => ApplyAsync(
            SchemaDatabase.Main,
            SchemaMigrationCoordinator.ContainerDetailCollaborationMigrationId,
            cancellationToken
        );

        public Task ApplyPricingCurveAsync(CancellationToken cancellationToken) =>
            ApplyAsync(SchemaDatabase.Main, SchemaMigrationCoordinator.PricingCurveMigrationId, cancellationToken);

        public Task VerifyPricingCurveAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyPricingCurve");
            if (PricingCurveVerifyException is not null) throw PricingCurveVerifyException;
            return Task.CompletedTask;
        }

        public Task ApplySalesDetailQueryProjectionAsync(CancellationToken cancellationToken) =>
            ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.SalesDetailQueryProjectionMigrationId,
                cancellationToken
            );

        public Task ApplySalesDetailQueryMappingUseAsync(CancellationToken cancellationToken) =>
            ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.SalesDetailQueryMappingUseMigrationId,
                cancellationToken
            );

        public Task VerifySalesDetailQueryProjectionAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifySalesDetailQueryProjection");
            if (SalesDetailQueryProjectionVerifyException is not null)
                throw SalesDetailQueryProjectionVerifyException;
            return Task.CompletedTask;
        }

        public Task ApplyMobileOtaRuntimeTargetsAsync(CancellationToken cancellationToken) =>
            ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.MobileOtaRuntimeTargetsMigrationId,
                cancellationToken
            );

        public Task ApplySalesDetailQueryMonthlyAsync(CancellationToken cancellationToken) =>
            ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.SalesDetailQueryMonthlyMigrationId,
                cancellationToken
            );

        public Task VerifySalesDetailQueryMonthlyAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifySalesDetailQueryMonthly");
            return Task.CompletedTask;
        }

        public Task ApplyCompactBoardMonthlyAsync(CancellationToken cancellationToken) =>
            ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.CompactBoardMonthlyMigrationId,
                cancellationToken
            );

        public Task VerifyCompactBoardMonthlyAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyCompactBoardMonthly");
            return Task.CompletedTask;
        }

        public Task ApplyWarehouseOrderPickingAsync(CancellationToken cancellationToken) =>
            ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.WarehouseOrderPickingMigrationId,
                cancellationToken
            );

        public Task VerifyWarehouseOrderPickingAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyWarehouseOrderPicking");
            return Task.CompletedTask;
        }

        public Task ApplyWarehouseOrderPickStockoutAsync(CancellationToken cancellationToken) =>
            ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.WarehouseOrderPickStockoutMigrationId,
                cancellationToken
            );

        public Task VerifyWarehouseOrderPickStockoutAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyWarehouseOrderPickStockout");
            return Task.CompletedTask;
        }

        public Task ApplyWarehouseOrderPickAssignmentAsync(CancellationToken cancellationToken) =>
            ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.WarehouseOrderPickAssignmentMigrationId,
                cancellationToken
            );

        public Task VerifyWarehouseOrderPickAssignmentAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyWarehouseOrderPickAssignment");
            return Task.CompletedTask;
        }

        // 与真实实现一致：Apply 之后立即校验签名，校验通过才由协调器登记。
        public async Task ApplyAttendanceScheduleMealBreakAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.AttendanceScheduleMealBreakMigrationId,
                cancellationToken
            );
            await VerifyAttendanceScheduleMealBreakAsync(cancellationToken);
        }

        public Task VerifyAttendanceScheduleMealBreakAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyAttendanceScheduleMealBreak");
            return Task.CompletedTask;
        }

        public async Task ApplyAttendanceAvailabilityUnavailableAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.AttendanceAvailabilityUnavailableMigrationId,
                cancellationToken
            );
            await VerifyAttendanceAvailabilityUnavailableAsync(cancellationToken);
        }

        public Task VerifyAttendanceAvailabilityUnavailableAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyAttendanceAvailabilityUnavailable");
            return Task.CompletedTask;
        }

        public async Task ApplyEmployeeProfileSensitiveBirthdayAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.EmployeeProfileSensitiveBirthdayMigrationId,
                cancellationToken
            );
            await VerifyEmployeeProfileSensitiveBirthdayAsync(cancellationToken);
        }

        public Task VerifyEmployeeProfileSensitiveBirthdayAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyEmployeeProfileSensitiveBirthday");
            return Task.CompletedTask;
        }

        public async Task ApplyUserPasswordChangeRequirementAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.UserPasswordChangeRequirementMigrationId,
                cancellationToken
            );
            await VerifyUserPasswordChangeRequirementAsync(cancellationToken);
        }

        public Task VerifyUserPasswordChangeRequirementAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyUserPasswordChangeRequirement");
            return Task.CompletedTask;
        }

        public async Task ApplyUserPasswordResetCodeAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.UserPasswordResetCodeMigrationId,
                cancellationToken
            );
            await VerifyUserPasswordResetCodeAsync(cancellationToken);
        }

        public Task VerifyUserPasswordResetCodeAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyUserPasswordResetCode");
            return Task.CompletedTask;
        }

        public async Task ApplyUserPasswordResetCodeTargetEmailAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.UserPasswordResetCodeTargetEmailMigrationId,
                cancellationToken
            );
            await VerifyUserPasswordResetCodeTargetEmailAsync(cancellationToken);
        }

        public Task VerifyUserPasswordResetCodeTargetEmailAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyUserPasswordResetCodeTargetEmail");
            return Task.CompletedTask;
        }

        public async Task ApplyMobileAndroidNativeUpdatePolicyAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.MobileAndroidNativeUpdatePolicyMigrationId,
                cancellationToken
            );
            await VerifyMobileAndroidNativeUpdatePolicyAsync(cancellationToken);
        }

        public Task VerifyMobileAndroidNativeUpdatePolicyAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyMobileAndroidNativeUpdatePolicy");
            return Task.CompletedTask;
        }

        public async Task ApplyStoreReceiptProfileReleaseAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.StoreReceiptProfileReleaseMigrationId,
                cancellationToken
            );
            await VerifyStoreReceiptProfileReleaseAsync(cancellationToken);
        }

        public Task VerifyStoreReceiptProfileReleaseAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyStoreReceiptProfileRelease");
            return Task.CompletedTask;
        }

        public async Task ApplyAttendanceMealBreakAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.AttendanceMealBreakMigrationId,
                cancellationToken
            );
            await VerifyAttendanceMealBreakAsync(cancellationToken);
        }

        public Task VerifyAttendanceMealBreakAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyAttendanceMealBreak");
            return Task.CompletedTask;
        }

        public async Task ApplyStoreCashManagementAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.StoreCashManagementMigrationId,
                cancellationToken
            );
            await VerifyStoreCashManagementAsync(cancellationToken);
        }

        public Task VerifyStoreCashManagementAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyStoreCashManagement");
            return Task.CompletedTask;
        }

        public async Task ApplyStoreReceiptTermsAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.StoreReceiptTermsMigrationId,
                cancellationToken
            );
            await VerifyStoreReceiptTermsAsync(cancellationToken);
        }

        public Task VerifyStoreReceiptTermsAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyStoreReceiptTerms");
            return Task.CompletedTask;
        }

        public async Task ApplySeasonalCardSupplierBatchAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.SeasonalCardSupplierBatchMigrationId,
                cancellationToken
            );
            await VerifySeasonalCardSupplierBatchAsync(cancellationToken);
        }

        public Task VerifySeasonalCardSupplierBatchAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifySeasonalCardSupplierBatch");
            return Task.CompletedTask;
        }

        public async Task ApplyAdvertisementOrientationAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.AdvertisementOrientationMigrationId,
                cancellationToken
            );
            await VerifyAdvertisementOrientationAsync(cancellationToken);
        }

        public Task VerifyAdvertisementOrientationAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyAdvertisementOrientation");
            return Task.CompletedTask;
        }

        public async Task ApplyAppNotificationAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.AppNotificationMigrationId,
                cancellationToken
            );
            await VerifyAppNotificationAsync(cancellationToken);
        }

        public Task VerifyAppNotificationAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyAppNotification");
            return Task.CompletedTask;
        }

        public async Task ApplyFaceCaptureAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.FaceCaptureMigrationId,
                cancellationToken
            );
            await VerifyFaceCaptureAsync(cancellationToken);
        }

        public Task VerifyFaceCaptureAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyFaceCapture");
            return Task.CompletedTask;
        }

        public async Task ApplyFaceMatchAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.FaceMatchMigrationId,
                cancellationToken
            );
            await VerifyFaceMatchAsync(cancellationToken);
        }

        public Task VerifyFaceMatchAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyFaceMatch");
            return Task.CompletedTask;
        }

        public async Task ApplyStorePriceUpdateNoticeAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.StorePriceUpdateNoticeMigrationId,
                cancellationToken
            );
            await VerifyStorePriceUpdateNoticeAsync(cancellationToken);
        }

        public Task VerifyStorePriceUpdateNoticeAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyStorePriceUpdateNotice");
            return Task.CompletedTask;
        }

        public async Task ApplyContainerNewProductNoticeAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.ContainerNewProductNoticeMigrationId,
                cancellationToken
            );
            await VerifyContainerNewProductNoticeAsync(cancellationToken);
        }

        public Task VerifyContainerNewProductNoticeAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyContainerNewProductNotice");
            return Task.CompletedTask;
        }

        public async Task ApplyAttendanceLocationSampleBatchAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.AttendanceLocationSampleBatchMigrationId,
                cancellationToken
            );
            await VerifyAttendanceLocationSampleBatchAsync(cancellationToken);
        }

        public Task VerifyAttendanceLocationSampleBatchAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyAttendanceLocationSampleBatch");
            if (AttendanceLocationSampleBatchVerifyException is not null)
            {
                throw AttendanceLocationSampleBatchVerifyException;
            }

            return Task.CompletedTask;
        }

        public async Task ApplyFaceTrafficHourlyAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.FaceTrafficHourlyMigrationId,
                cancellationToken
            );
            await VerifyFaceTrafficHourlyAsync(cancellationToken);
        }

        public Task VerifyFaceTrafficHourlyAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyFaceTrafficHourly");
            return Task.CompletedTask;
        }

        public async Task ApplyFaceUnwelcomeAutoConfirmAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.FaceUnwelcomeAutoConfirmMigrationId,
                cancellationToken
            );
            await VerifyFaceUnwelcomeAutoConfirmAsync(cancellationToken);
        }

        public Task VerifyFaceUnwelcomeAutoConfirmAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyFaceUnwelcomeAutoConfirm");
            return Task.CompletedTask;
        }

        public async Task ApplyAppPushAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.AppPushMigrationId,
                cancellationToken
            );
            await VerifyAppPushAsync(cancellationToken);
        }

        public Task VerifyAppPushAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyAppPush");
            return Task.CompletedTask;
        }

        public async Task ApplyUserLoginRestrictionAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.UserLoginRestrictionMigrationId,
                cancellationToken
            );
            await VerifyUserLoginRestrictionAsync(cancellationToken);
        }

        public Task VerifyUserLoginRestrictionAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyUserLoginRestriction");
            return Task.CompletedTask;
        }

        public async Task ApplyStorePriceUpdateSettingAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.StorePriceUpdateSettingMigrationId,
                cancellationToken
            );
            await VerifyStorePriceUpdateSettingAsync(cancellationToken);
        }

        public Task VerifyStorePriceUpdateSettingAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyStorePriceUpdateSetting");
            return Task.CompletedTask;
        }

        public async Task ApplyUserNamePartsAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.UserNamePartsMigrationId,
                cancellationToken
            );
            await VerifyUserNamePartsAsync(cancellationToken);
        }

        public Task VerifyUserNamePartsAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyUserNameParts");
            return Task.CompletedTask;
        }

        public async Task ApplyWarehouseOrderReturnFieldsAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.WarehouseOrderReturnFieldsMigrationId,
                cancellationToken
            );
            await VerifyWarehouseOrderReturnFieldsAsync(cancellationToken);
        }

        public Task VerifyWarehouseOrderReturnFieldsAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyWarehouseOrderReturnFields");
            return Task.CompletedTask;
        }

        public async Task ApplySupplierPreorderAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.SupplierPreorderMigrationId,
                cancellationToken
            );
            await VerifySupplierPreorderAsync(cancellationToken);
        }

        public Task VerifySupplierPreorderAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifySupplierPreorder");
            return Task.CompletedTask;
        }

        public async Task ApplySupplierPreorderHistoryAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.SupplierPreorderHistoryMigrationId,
                cancellationToken
            );
            await VerifySupplierPreorderHistoryAsync(cancellationToken);
        }

        public Task VerifySupplierPreorderHistoryAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifySupplierPreorderHistory");
            return Task.CompletedTask;
        }

        public async Task ApplySupplierPreorderItemImageAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.SupplierPreorderItemImageMigrationId,
                cancellationToken
            );
            await VerifySupplierPreorderItemImageAsync(cancellationToken);
        }

        public Task VerifySupplierPreorderItemImageAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifySupplierPreorderItemImage");
            return Task.CompletedTask;
        }

        public async Task ApplySupplierPreorderRevisionAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.SupplierPreorderRevisionMigrationId,
                cancellationToken
            );
            await VerifySupplierPreorderRevisionAsync(cancellationToken);
        }

        public Task VerifySupplierPreorderRevisionAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifySupplierPreorderRevision");
            return Task.CompletedTask;
        }

        public async Task ApplyStorePosApiEntryAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.StorePosApiEntryMigrationId,
                cancellationToken
            );
            await VerifyStorePosApiEntryAsync(cancellationToken);
        }

        public Task VerifyStorePosApiEntryAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyStorePosApiEntry");
            return Task.CompletedTask;
        }

        public async Task ApplyRoleLevelAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.RoleLevelMigrationId,
                cancellationToken
            );
            await VerifyRoleLevelAsync(cancellationToken);
        }

        public Task VerifyRoleLevelAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyRoleLevel");
            return Task.CompletedTask;
        }

        public async Task ApplyHelpFaqAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.HelpFaqMigrationId,
                cancellationToken
            );
            await VerifyHelpFaqAsync(cancellationToken);
        }

        public Task VerifyHelpFaqAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyHelpFaq");
            if (HelpFaqVerifyException is not null)
            {
                throw HelpFaqVerifyException;
            }

            return Task.CompletedTask;
        }

        public async Task ApplyAttendanceReviewAutoClockOutAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.AttendanceReviewAutoClockOutMigrationId,
                cancellationToken
            );
            await VerifyAttendanceReviewAutoClockOutAsync(cancellationToken);
        }

        public Task VerifyAttendanceReviewAutoClockOutAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyAttendanceReviewAutoClockOut");
            return Task.CompletedTask;
        }

        public async Task ApplyAttendancePayrollLeaveAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.AttendancePayrollLeaveMigrationId,
                cancellationToken
            );
            await VerifyAttendancePayrollLeaveAsync(cancellationToken);
        }

        public Task VerifyAttendancePayrollLeaveAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyAttendancePayrollLeave");
            return Task.CompletedTask;
        }

        public async Task ApplyPosApiEntryUsageAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.PosApiEntryUsageMigrationId,
                cancellationToken
            );
            await VerifyPosApiEntryUsageAsync(cancellationToken);
        }

        public Task VerifyPosApiEntryUsageAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyPosApiEntryUsage");
            return Task.CompletedTask;
        }

        public async Task ApplyMainApiEntryUsageAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.MainApiEntryUsageMigrationId,
                cancellationToken
            );
            await VerifyMainApiEntryUsageAsync(cancellationToken);
        }

        public Task VerifyMainApiEntryUsageAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyMainApiEntryUsage");
            return Task.CompletedTask;
        }

        public async Task ApplyMyobConnectionAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.MyobConnectionMigrationId,
                cancellationToken
            );
            await VerifyMyobConnectionAsync(cancellationToken);
        }

        public Task VerifyMyobConnectionAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyMyobConnection");
            return Task.CompletedTask;
        }

        public async Task ApplyMyobEmployeeBindingAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.MyobEmployeeBindingMigrationId,
                cancellationToken
            );
            await VerifyMyobEmployeeBindingAsync(cancellationToken);
        }

        public Task VerifyMyobEmployeeBindingAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyMyobEmployeeBinding");
            return Task.CompletedTask;
        }

        public async Task ApplyMyobPayCategoryAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.MyobPayCategoryMigrationId,
                cancellationToken
            );
            await VerifyMyobPayCategoryAsync(cancellationToken);
        }

        public Task VerifyMyobPayCategoryAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyMyobPayCategory");
            return Task.CompletedTask;
        }

        public async Task ApplyMyobEmployeeSyncBatchAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.MyobEmployeeSyncBatchMigrationId,
                cancellationToken
            );
            await VerifyMyobEmployeeSyncBatchAsync(cancellationToken);
        }

        public Task VerifyMyobEmployeeSyncBatchAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyMyobEmployeeSyncBatch");
            return Task.CompletedTask;
        }

        public async Task ApplyMyobPayCategoryCasualAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.MyobPayCategoryCasualMigrationId,
                cancellationToken
            );
            await VerifyMyobPayCategoryCasualAsync(cancellationToken);
        }

        public Task VerifyMyobPayCategoryCasualAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyMyobPayCategoryCasual");
            return Task.CompletedTask;
        }

        public async Task ApplyMyobPayslipAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.MyobPayslipMigrationId,
                cancellationToken
            );
            await VerifyMyobPayslipAsync(cancellationToken);
        }

        public Task VerifyMyobPayslipAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyMyobPayslip");
            return Task.CompletedTask;
        }

        public async Task ApplyUserPreferenceAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.UserPreferenceMigrationId,
                cancellationToken
            );
            await VerifyUserPreferenceAsync(cancellationToken);
        }

        public Task VerifyUserPreferenceAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyUserPreference");
            return Task.CompletedTask;
        }

        public async Task ApplyMyobPayslipExportAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.MyobPayslipExportMigrationId,
                cancellationToken
            );
            await VerifyMyobPayslipExportAsync(cancellationToken);
        }

        public Task VerifyMyobPayslipExportAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyMyobPayslipExport");
            return Task.CompletedTask;
        }

        public async Task ApplyMyobTimesheetPushAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.MyobTimesheetPushMigrationId,
                cancellationToken
            );
            await VerifyMyobTimesheetPushAsync(cancellationToken);
        }

        public Task VerifyMyobTimesheetPushAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyMyobTimesheetPush");
            return Task.CompletedTask;
        }

        public async Task ApplyMyobPayCategoryPublicHolidayAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.MyobPayCategoryPublicHolidayMigrationId,
                cancellationToken
            );
            await VerifyMyobPayCategoryPublicHolidayAsync(cancellationToken);
        }

        public Task VerifyMyobPayCategoryPublicHolidayAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyMyobPayCategoryPublicHoliday");
            return Task.CompletedTask;
        }

        public async Task ApplySmsSendLogAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.SmsSendLogMigrationId,
                cancellationToken
            );
            await VerifySmsSendLogAsync(cancellationToken);
        }

        public Task VerifySmsSendLogAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifySmsSendLog");
            return Task.CompletedTask;
        }

        public async Task ApplyAttendanceSettingsSingleActiveAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.AttendanceSettingsSingleActiveMigrationId,
                cancellationToken
            );
            await VerifyAttendanceSettingsSingleActiveAsync(cancellationToken);
        }

        public Task VerifyAttendanceSettingsSingleActiveAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyAttendanceSettingsSingleActive");
            return Task.CompletedTask;
        }

        public async Task ApplyPosReceiptShareLinkAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.PosReceiptShareLinkMigrationId,
                cancellationToken
            );
            await VerifyPosReceiptShareLinkAsync(cancellationToken);
        }

        public Task VerifyPosReceiptShareLinkAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyPosReceiptShareLink");
            return Task.CompletedTask;
        }

        public async Task ApplyPlanogramAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.PlanogramMigrationId,
                cancellationToken
            );
            await VerifyPlanogramAsync(cancellationToken);
        }

        public Task VerifyPlanogramAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyPlanogram");
            return Task.CompletedTask;
        }

        public async Task ApplyStaffNotificationAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.StaffNotificationMigrationId,
                cancellationToken
            );
            await VerifyStaffNotificationAsync(cancellationToken);
        }

        public Task VerifyStaffNotificationAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyStaffNotification");
            return Task.CompletedTask;
        }

        public async Task ApplyStaffNotificationSmsSenderAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.StaffNotificationSmsSenderMigrationId,
                cancellationToken
            );
            await VerifyStaffNotificationSmsSenderAsync(cancellationToken);
        }

        public Task VerifyStaffNotificationSmsSenderAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyStaffNotificationSmsSender");
            return Task.CompletedTask;
        }

        public async Task ApplySupplierPreorderHqAdjustAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.SupplierPreorderHqAdjustMigrationId,
                cancellationToken
            );
            await VerifySupplierPreorderHqAdjustAsync(cancellationToken);
        }

        public Task VerifySupplierPreorderHqAdjustAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifySupplierPreorderHqAdjust");
            return Task.CompletedTask;
        }

        public async Task ApplyStoreSpecialProductCategoryAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.StoreSpecialProductCategoryMigrationId,
                cancellationToken
            );
            await VerifyStoreSpecialProductCategoryAsync(cancellationToken);
        }

        public Task VerifyStoreSpecialProductCategoryAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyStoreSpecialProductCategory");
            return Task.CompletedTask;
        }

        public async Task ApplyPosCashMovementPermissionAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.PosCashMovementPermissionMigrationId,
                cancellationToken
            );
            await VerifyPosCashMovementPermissionAsync(cancellationToken);
        }

        public Task VerifyPosCashMovementPermissionAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyPosCashMovementPermission");
            return Task.CompletedTask;
        }

        public async Task ApplyScanPackingAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.ScanPackingMigrationId,
                cancellationToken
            );
            await VerifyScanPackingAsync(cancellationToken);
        }

        public Task VerifyScanPackingAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyScanPacking");
            return Task.CompletedTask;
        }

        public async Task ApplyPickRecordCartonAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.PickRecordCartonMigrationId,
                cancellationToken
            );
            await VerifyPickRecordCartonAsync(cancellationToken);
        }

        public Task VerifyPickRecordCartonAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyPickRecordCarton");
            return Task.CompletedTask;
        }

        public async Task ApplyPosSettingsAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.PosSettingsMigrationId,
                cancellationToken
            );
            await VerifyPosSettingsAsync(cancellationToken);
        }

        public Task VerifyPosSettingsAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyPosSettings");
            return Task.CompletedTask;
        }

        public async Task ApplyPackBlankCartonsAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.PackBlankCartonsMigrationId,
                cancellationToken
            );
            await VerifyPackBlankCartonsAsync(cancellationToken);
        }

        public Task VerifyPackBlankCartonsAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyPackBlankCartons");
            return Task.CompletedTask;
        }

        public async Task ApplyMyobPayslipSnapshotAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.MyobPayslipSnapshotMigrationId,
                cancellationToken
            );
            await VerifyMyobPayslipSnapshotAsync(cancellationToken);
        }

        public Task VerifyMyobPayslipSnapshotAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyMyobPayslipSnapshot");
            return Task.CompletedTask;
        }

        public async Task ApplyPosIpadOtaAssignmentAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.PosIpadOtaAssignmentMigrationId,
                cancellationToken
            );
            await VerifyPosIpadOtaAssignmentAsync(cancellationToken);
        }

        public Task VerifyPosIpadOtaAssignmentAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyPosIpadOtaAssignment");
            return Task.CompletedTask;
        }

        public async Task ApplyAttendancePayCashOverrideAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.AttendancePayCashOverrideMigrationId,
                cancellationToken
            );
            await VerifyAttendancePayCashOverrideAsync(cancellationToken);
        }

        public Task VerifyAttendancePayCashOverrideAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyAttendancePayCashOverride");
            return Task.CompletedTask;
        }

        public async Task ApplyAttendanceOvertimeThresholdAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.AttendanceOvertimeThresholdMigrationId,
                cancellationToken
            );
            await VerifyAttendanceOvertimeThresholdAsync(cancellationToken);
        }

        public Task VerifyAttendanceOvertimeThresholdAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyAttendanceOvertimeThreshold");
            return Task.CompletedTask;
        }

        public async Task ApplyAttendanceNoShowApprovalAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.AttendanceNoShowApprovalMigrationId,
                cancellationToken
            );
            await VerifyAttendanceNoShowApprovalAsync(cancellationToken);
        }

        public Task VerifyAttendanceNoShowApprovalAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyAttendanceNoShowApproval");
            return Task.CompletedTask;
        }

        public async Task ApplyPosIpadOtaPlatformAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.PosIpadOtaPlatformMigrationId,
                cancellationToken
            );
            await VerifyPosIpadOtaPlatformAsync(cancellationToken);
        }

        public Task VerifyPosIpadOtaPlatformAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyPosIpadOtaPlatform");
            return Task.CompletedTask;
        }

        public async Task ApplyAndroidNativeUpdatePolicyScopeAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.AndroidNativeUpdatePolicyScopeMigrationId,
                cancellationToken
            );
            await VerifyAndroidNativeUpdatePolicyScopeAsync(cancellationToken);
        }

        public Task VerifyAndroidNativeUpdatePolicyScopeAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyAndroidNativeUpdatePolicyScope");
            return Task.CompletedTask;
        }

        public async Task ApplyFaceUnwelcomeRenewalAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.FaceUnwelcomeRenewalMigrationId,
                cancellationToken
            );
            await VerifyFaceUnwelcomeRenewalAsync(cancellationToken);
        }

        public Task VerifyFaceUnwelcomeRenewalAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyFaceUnwelcomeRenewal");
            return Task.CompletedTask;
        }

        public async Task ApplyFaceStoreProfileEngineAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.FaceStoreProfileEngineMigrationId,
                cancellationToken
            );
            await VerifyFaceStoreProfileEngineAsync(cancellationToken);
        }

        public Task VerifyFaceStoreProfileEngineAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyFaceStoreProfileEngine");
            return Task.CompletedTask;
        }

        public async Task ApplyDeviceAgentAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.DeviceAgentMigrationId,
                cancellationToken
            );
            await VerifyDeviceAgentAsync(cancellationToken);
        }

        public Task VerifyDeviceAgentAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyDeviceAgent");
            return Task.CompletedTask;
        }

        public async Task ApplyDeviceAgentCommandAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.DeviceAgentCommandMigrationId,
                cancellationToken
            );
            await VerifyDeviceAgentCommandAsync(cancellationToken);
        }

        public Task VerifyDeviceAgentCommandAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyDeviceAgentCommand");
            return Task.CompletedTask;
        }

        public async Task ApplyDeviceAgentLocationAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.DeviceAgentLocationMigrationId,
                cancellationToken
            );
            await VerifyDeviceAgentLocationAsync(cancellationToken);
        }

        public Task VerifyDeviceAgentLocationAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyDeviceAgentLocation");
            return Task.CompletedTask;
        }

        public async Task ApplyDeviceAgentBatteryAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.DeviceAgentBatteryMigrationId,
                cancellationToken
            );
            await VerifyDeviceAgentBatteryAsync(cancellationToken);
        }

        public Task VerifyDeviceAgentBatteryAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyDeviceAgentBattery");
            return Task.CompletedTask;
        }

        public async Task ApplyDeviceAgentPhotoAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.DeviceAgentPhotoMigrationId,
                cancellationToken
            );
            await VerifyDeviceAgentPhotoAsync(cancellationToken);
        }

        public Task VerifyDeviceAgentPhotoAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyDeviceAgentPhoto");
            return Task.CompletedTask;
        }

        public async Task ApplyDeviceAgentBatteryAlertAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.DeviceAgentBatteryAlertMigrationId,
                cancellationToken
            );
            await VerifyDeviceAgentBatteryAlertAsync(cancellationToken);
        }

        public Task VerifyDeviceAgentBatteryAlertAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyDeviceAgentBatteryAlert");
            return Task.CompletedTask;
        }

        public async Task ApplyDeviceAgentLostModeAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.DeviceAgentLostModeMigrationId,
                cancellationToken
            );
            await VerifyDeviceAgentLostModeAsync(cancellationToken);
        }

        public Task VerifyDeviceAgentLostModeAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyDeviceAgentLostMode");
            return Task.CompletedTask;
        }

        public async Task ApplyAdvertisementDeviceTargetAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.AdvertisementDeviceTargetMigrationId,
                cancellationToken
            );
            await VerifyAdvertisementDeviceTargetAsync(cancellationToken);
        }

        public Task VerifyAdvertisementDeviceTargetAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyAdvertisementDeviceTarget");
            return Task.CompletedTask;
        }

        public async Task ApplyTemporaryAccessGrantAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.TemporaryAccessGrantMigrationId,
                cancellationToken
            );
            await VerifyTemporaryAccessGrantAsync(cancellationToken);
        }

        public Task VerifyTemporaryAccessGrantAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyTemporaryAccessGrant");
            return Task.CompletedTask;
        }

        public async Task ApplyPosScreenMessageAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.PosScreenMessageMigrationId,
                cancellationToken
            );
            await VerifyPosScreenMessageAsync(cancellationToken);
        }

        public Task VerifyPosScreenMessageAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyPosScreenMessage");
            return Task.CompletedTask;
        }

        public async Task ApplyChatPermissionAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.ChatPermissionMigrationId,
                cancellationToken
            );
            await VerifyChatPermissionAsync(cancellationToken);
        }

        public Task VerifyChatPermissionAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyChatPermission");
            return Task.CompletedTask;
        }

        public async Task ApplyPackUpdatedByAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.PackUpdatedByMigrationId,
                cancellationToken
            );
            await VerifyPackUpdatedByAsync(cancellationToken);
        }

        public Task VerifyPackUpdatedByAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyPackUpdatedBy");
            return Task.CompletedTask;
        }

        public async Task ApplyAttendanceTimingRuleAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.AttendanceTimingRuleMigrationId,
                cancellationToken
            );
            await VerifyAttendanceTimingRuleAsync(cancellationToken);
        }

        public Task VerifyAttendanceTimingRuleAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyAttendanceTimingRule");
            return Task.CompletedTask;
        }

        public async Task ApplyAttendanceSevereLateAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.AttendanceSevereLateMigrationId,
                cancellationToken
            );
            await VerifyAttendanceSevereLateAsync(cancellationToken);
        }

        public Task VerifyAttendanceSevereLateAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyAttendanceSevereLate");
            return Task.CompletedTask;
        }

        public async Task ApplyChatCallPermissionAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.ChatCallPermissionMigrationId,
                cancellationToken
            );
            await VerifyChatCallPermissionAsync(cancellationToken);
        }

        public Task VerifyChatCallPermissionAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyChatCallPermission");
            return Task.CompletedTask;
        }

        public async Task ApplyMailAccountAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.MailAccountMigrationId,
                cancellationToken
            );
            await VerifyMailAccountAsync(cancellationToken);
        }

        public Task VerifyMailAccountAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyMailAccount");
            return Task.CompletedTask;
        }

        public async Task ApplyMailMultiPersonalAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.MailMultiPersonalMigrationId,
                cancellationToken
            );
            await VerifyMailMultiPersonalAsync(cancellationToken);
        }

        public Task VerifyMailMultiPersonalAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyMailMultiPersonal");
            return Task.CompletedTask;
        }

        public async Task ApplyMailStoreSharedAddressAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.MailStoreSharedAddressMigrationId,
                cancellationToken
            );
            await VerifyMailStoreSharedAddressAsync(cancellationToken);
        }

        public Task VerifyMailStoreSharedAddressAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyMailStoreSharedAddress");
            return Task.CompletedTask;
        }

        public async Task ApplyAttendanceManagerOvertimeAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.AttendanceManagerOvertimeMigrationId,
                cancellationToken
            );
            await VerifyAttendanceManagerOvertimeAsync(cancellationToken);
        }

        public Task VerifyAttendanceManagerOvertimeAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyAttendanceManagerOvertime");
            return Task.CompletedTask;
        }

        public async Task ApplyStoreLocationAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.StoreLocationMigrationId,
                cancellationToken
            );
            await VerifyStoreLocationAsync(cancellationToken);
        }

        public Task VerifyStoreLocationAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyStoreLocation");
            return Task.CompletedTask;
        }

        public async Task ApplyProductCaseCodeAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.ProductCaseCodeMigrationId,
                cancellationToken
            );
            await VerifyProductCaseCodeAsync(cancellationToken);
        }

        public Task VerifyProductCaseCodeAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyProductCaseCode");
            return Task.CompletedTask;
        }

        public async Task ApplyFaceHitPhotoAlertAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.FaceHitPhotoAlertMigrationId,
                cancellationToken
            );
            await VerifyFaceHitPhotoAlertAsync(cancellationToken);
        }

        public Task VerifyFaceHitPhotoAlertAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyFaceHitPhotoAlert");
            return Task.CompletedTask;
        }

        public async Task ApplyPlanogramDisplayImageAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.PlanogramDisplayImageMigrationId,
                cancellationToken
            );
            await VerifyPlanogramDisplayImageAsync(cancellationToken);
        }

        public Task VerifyPlanogramDisplayImageAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyPlanogramDisplayImage");
            return Task.CompletedTask;
        }

        public async Task ApplyAttendanceWorkTimeReviewAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.AttendanceWorkTimeReviewMigrationId,
                cancellationToken
            );
            await VerifyAttendanceWorkTimeReviewAsync(cancellationToken);
        }

        public Task VerifyAttendanceWorkTimeReviewAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyAttendanceWorkTimeReview");
            return Task.CompletedTask;
        }

        public async Task ApplyEmployeeAvatarSubmissionAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.EmployeeAvatarSubmissionMigrationId,
                cancellationToken
            );
            await VerifyEmployeeAvatarSubmissionAsync(cancellationToken);
        }

        public Task VerifyEmployeeAvatarSubmissionAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyEmployeeAvatarSubmission");
            return Task.CompletedTask;
        }

        public async Task ApplyPlanogramDecksAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.PlanogramDecksMigrationId,
                cancellationToken
            );
            await VerifyPlanogramDecksAsync(cancellationToken);
        }

        public Task VerifyPlanogramDecksAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyPlanogramDecks");
            return Task.CompletedTask;
        }

        public async Task ApplyAttendanceReviewStartAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.AttendanceReviewStartMigrationId,
                cancellationToken
            );
            await VerifyAttendanceReviewStartAsync(cancellationToken);
        }

        public Task VerifyAttendanceReviewStartAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyAttendanceReviewStart");
            return Task.CompletedTask;
        }

        public async Task ApplyStorePackingReopenPermissionAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.StorePackingReopenPermissionMigrationId,
                cancellationToken
            );
            await VerifyStorePackingReopenPermissionAsync(cancellationToken);
        }

        public Task VerifyStorePackingReopenPermissionAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyStorePackingReopenPermission");
            return Task.CompletedTask;
        }

        public async Task ApplySeasonalCardCostPriceAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.SeasonalCardCostPriceMigrationId,
                cancellationToken
            );
            await VerifySeasonalCardCostPriceAsync(cancellationToken);
        }

        public Task VerifySeasonalCardCostPriceAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifySeasonalCardCostPrice");
            return Task.CompletedTask;
        }

        public async Task ApplySeasonalCardTaskAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.SeasonalCardTaskMigrationId,
                cancellationToken
            );
            await VerifySeasonalCardTaskAsync(cancellationToken);
        }

        public Task VerifySeasonalCardTaskAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifySeasonalCardTask");
            return Task.CompletedTask;
        }

        public async Task ApplySeasonalCardTaskSupplierStoreAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.SeasonalCardTaskSupplierStoreMigrationId,
                cancellationToken
            );
            await VerifySeasonalCardTaskSupplierStoreAsync(cancellationToken);
        }

        public Task VerifySeasonalCardTaskSupplierStoreAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifySeasonalCardTaskSupplierStore");
            return Task.CompletedTask;
        }

        public async Task ApplyPosBalloonInflationItemAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.PosBalloonInflationItemMigrationId,
                cancellationToken
            );
            await VerifyPosBalloonInflationItemAsync(cancellationToken);
        }

        public Task VerifyPosBalloonInflationItemAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyPosBalloonInflationItem");
            return Task.CompletedTask;
        }

        public async Task ApplyWpfUpdateRuleAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.WpfUpdateRuleMigrationId,
                cancellationToken
            );
            await VerifyWpfUpdateRuleAsync(cancellationToken);
        }

        public Task VerifyWpfUpdateRuleAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyWpfUpdateRule");
            return Task.CompletedTask;
        }

        public async Task ApplyStoreInventoryAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.StoreInventoryMigrationId,
                cancellationToken
            );
            await VerifyStoreInventoryAsync(cancellationToken);
        }

        public Task VerifyStoreInventoryAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyStoreInventory");
            return Task.CompletedTask;
        }

        public async Task ApplyStoreStocktakeAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.StoreStocktakeMigrationId,
                cancellationToken
            );
            await VerifyStoreStocktakeAsync(cancellationToken);
        }

        public Task VerifyStoreStocktakeAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyStoreStocktake");
            return Task.CompletedTask;
        }

        public async Task ApplyStoreReorderAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.StoreReorderMigrationId,
                cancellationToken
            );
            await VerifyStoreReorderAsync(cancellationToken);
        }

        public Task VerifyStoreReorderAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyStoreReorder");
            return Task.CompletedTask;
        }

        public async Task ApplyStoreAllocationAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.StoreAllocationMigrationId,
                cancellationToken
            );
            await VerifyStoreAllocationAsync(cancellationToken);
        }

        public Task VerifyStoreAllocationAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyStoreAllocation");
            return Task.CompletedTask;
        }

        public async Task ApplyDeviceAgentKioskOverrideAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.DeviceAgentKioskOverrideMigrationId,
                cancellationToken
            );
            await VerifyDeviceAgentKioskOverrideAsync(cancellationToken);
        }

        public Task VerifyDeviceAgentKioskOverrideAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyDeviceAgentKioskOverride");
            return Task.CompletedTask;
        }

        public async Task ApplyEmployeeProfileHireDateAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.EmployeeProfileHireDateMigrationId,
                cancellationToken
            );
            await VerifyEmployeeProfileHireDateAsync(cancellationToken);
        }

        public Task VerifyEmployeeProfileHireDateAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyEmployeeProfileHireDate");
            return Task.CompletedTask;
        }

        public async Task ApplyPosDeviceApiEntryAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Posm,
                SchemaMigrationCoordinator.PosDeviceApiEntryMigrationId,
                cancellationToken
            );
            await VerifyPosDeviceApiEntryAsync(cancellationToken);
        }

        public Task VerifyPosDeviceApiEntryAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyPosDeviceApiEntry");
            return Task.CompletedTask;
        }

        public async Task ApplyEmployeeMinorComplianceAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.EmployeeMinorComplianceMigrationId,
                cancellationToken
            );
            await VerifyEmployeeMinorComplianceAsync(cancellationToken);
        }

        public Task VerifyEmployeeMinorComplianceAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyEmployeeMinorCompliance");
            return Task.CompletedTask;
        }

        public Task VerifyMobileOtaRuntimeTargetsAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyMobileOtaRuntimeTargets");
            if (MobileOtaRuntimeTargetsVerifyException is not null)
            {
                throw MobileOtaRuntimeTargetsVerifyException;
            }

            return Task.CompletedTask;
        }

        public Task ApplyLocalSupplierCategoryAsync(CancellationToken cancellationToken) =>
            ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.LocalSupplierCategoryMigrationId,
                cancellationToken
            );

        public Task VerifyLocalSupplierCategoryAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyLocalSupplierCategory");
            if (LocalSupplierCategoryVerifyException is not null)
            {
                throw LocalSupplierCategoryVerifyException;
            }

            return Task.CompletedTask;
        }

        public Task ApplyProductHqSyncOutboxAsync(CancellationToken cancellationToken) =>
            ApplyAsync(
                SchemaDatabase.Main,
                SchemaMigrationCoordinator.ProductHqSyncOutboxMigrationId,
                cancellationToken
            );

        public Task VerifyContainerDetailCollaborationAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyContainerDetailCollaboration");
            if (ContainerDetailCollaborationVerifyException is not null)
            {
                throw ContainerDetailCollaborationVerifyException;
            }
            return Task.CompletedTask;
        }

        public Task ApplyPosmBaselineAsync(CancellationToken cancellationToken) =>
            ApplyAsync(
                SchemaDatabase.Posm,
                SchemaMigrationCoordinator.PosmMigrationId,
                cancellationToken
            );

        public Task ApplyMobileDeviceActivationAsync(CancellationToken cancellationToken) =>
            ApplyAsync(
                SchemaDatabase.Posm,
                SchemaMigrationCoordinator.MobileDeviceActivationMigrationId,
                cancellationToken
            );

        public async Task ApplyLinklyMultiTerminalAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Posm,
                SchemaMigrationCoordinator.LinklyMultiTerminalMigrationId,
                cancellationToken
            );
            await VerifyLinklyMultiTerminalSchemaAsync(cancellationToken);
        }

        // 与真实 runtime 一致：建表后立刻核验签名，失败时协调器不得登记账本。
        public async Task ApplyLegacyEmployeeLogRiskAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Posm,
                SchemaMigrationCoordinator.LegacyEmployeeLogRiskMigrationId,
                cancellationToken
            );
            await VerifyLegacyEmployeeLogRiskAsync(cancellationToken);
        }

        public Task VerifyLegacyEmployeeLogRiskAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyLegacyEmployeeLogRisk");
            if (LegacyEmployeeLogRiskVerifyException is not null)
            {
                throw LegacyEmployeeLogRiskVerifyException;
            }

            return Task.CompletedTask;
        }

        // 与真实 runtime 一致：建表后立刻核验签名，失败时协调器不得登记账本。
        public async Task ApplyPosOperationAuditRiskAsync(CancellationToken cancellationToken)
        {
            await ApplyAsync(
                SchemaDatabase.Posm,
                SchemaMigrationCoordinator.PosOperationAuditRiskMigrationId,
                cancellationToken
            );
            await VerifyPosOperationAuditRiskAsync(cancellationToken);
        }

        public Task VerifyPosOperationAuditRiskAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyPosOperationAuditRisk");
            if (PosOperationAuditRiskVerifyException is not null)
            {
                throw PosOperationAuditRiskVerifyException;
            }

            return Task.CompletedTask;
        }

        public Task ApplyMainAppendAsync(
            string migrationId,
            CancellationToken cancellationToken
        ) => ApplyAsync(SchemaDatabase.Main, migrationId, cancellationToken);

        private Task ApplyAsync(
            SchemaDatabase database,
            string migrationId,
            CancellationToken cancellationToken
        )
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add($"Apply:{database}:{migrationId}");
            if (ApplyFailures.TryGetValue(database, out var exception))
            {
                throw exception;
            }

            return Task.CompletedTask;
        }

        public Task VerifyDeviceActivationSchemaAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("Verify");
            if (VerifyException is not null)
            {
                throw VerifyException;
            }

            return Task.CompletedTask;
        }

        public Task VerifyContainerDetailQueryIndexesAsync(
            CancellationToken cancellationToken
        )
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyContainerDetailIndexes");
            if (ContainerDetailIndexesVerifyException is not null)
            {
                throw ContainerDetailIndexesVerifyException;
            }

            return Task.CompletedTask;
        }

        public Task VerifyProductHqSyncOutboxAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyProductHqOutbox");
            if (ProductHqOutboxVerifyException is not null)
            {
                throw ProductHqOutboxVerifyException;
            }

            return Task.CompletedTask;
        }

        public Task VerifyMobileDeviceActivationSchemaAsync(
            CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyMobile");
            if (MobileVerifyException is not null)
            {
                throw MobileVerifyException;
            }

            return Task.CompletedTask;
        }

        public Task VerifyLinklyMultiTerminalSchemaAsync(
            CancellationToken cancellationToken
        )
        {
            cancellationToken.ThrowIfCancellationRequested();
            Events.Add("VerifyLinkly");
            if (LinklyVerifyException is not null)
            {
                throw LinklyVerifyException;
            }

            return Task.CompletedTask;
        }

        private sealed class FakeSchemaMigrationSession(
            FakeSchemaMigrationRuntime runtime,
            SchemaDatabase database
        ) : ISchemaMigrationSession
        {
            public Task EnsureHistoryTableAsync(CancellationToken cancellationToken)
            {
                cancellationToken.ThrowIfCancellationRequested();
                runtime.Events.Add($"EnsureHistory:{database}");
                return Task.CompletedTask;
            }

            public Task<bool> IsAppliedAsync(string migrationId, CancellationToken cancellationToken)
            {
                cancellationToken.ThrowIfCancellationRequested();
                runtime.Events.Add($"SessionCheck:{database}:{migrationId}");
                return Task.FromResult(runtime._applied.Contains((database, migrationId)));
            }

            public Task RecordAppliedAsync(string migrationId, CancellationToken cancellationToken)
            {
                cancellationToken.ThrowIfCancellationRequested();
                runtime.Events.Add($"Record:{database}:{migrationId}");
                runtime._applied.Add((database, migrationId));
                return Task.CompletedTask;
            }

            public ValueTask DisposeAsync() => ValueTask.CompletedTask;
        }
    }
}
