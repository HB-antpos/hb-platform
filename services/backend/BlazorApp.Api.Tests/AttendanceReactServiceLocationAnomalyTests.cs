using System;
using System.Linq;
using System.Reflection;
using System.Threading.Tasks;
using BlazorApp.Api.Controllers.React;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Microsoft.AspNetCore.Authorization;
using Xunit;

namespace BlazorApp.Api.Tests
{
    /// <summary>
    /// 打卡位置异常报告：200 米边界、分店没坐标、打卡没定位、补录不参与、权限范围，以及不影响打卡本身。
    /// 夹具与造数方法共用 AttendanceReactServiceTests。
    /// </summary>
    public sealed partial class AttendanceReactServiceTests
    {
        private const double BriLatitude = -27.4700;
        private const double BriLongitude = 153.0200;
        // 沿经线移动，1 度约 111,195 米（地球半径取 6,371,000 米）。
        private const double MetersPerLatitudeDegree = 111_194.93;
        private static readonly DateTime AnomalyDay = new(2026, 5, 18);

        private static AttendanceLocationAnomalyQueryDto AnomalyQuery(string? storeCode = null) => new()
        {
            StoreCode = storeCode,
            FromDate = AnomalyDay,
            ToDate = AnomalyDay,
        };

        /// <summary>造一张离 Brisbane 分店指定米数的扫码打卡；meters 为 null 表示没有定位。</summary>
        private static AttendancePunch PunchAway(
            string guid, double? meters, string storeCode = "BRI", string punchType = "ClockIn",
            double? accuracy = 10, string source = "PosQr", int hour = 9)
        {
            var punch = CreateStoredPunchForSchedule(
                guid, null!, storeCode, "staff-user", punchType, AnomalyDay.AddHours(hour));
            punch.Source = source;
            if (meters is { } value)
            {
                punch.LocationLatitude = BriLatitude + value / MetersPerLatitudeDegree;
                punch.LocationLongitude = BriLongitude;
                punch.LocationAccuracyMeters = accuracy;
            }
            return punch;
        }

        private async Task SeedAnomalyStoresAsync(params string[] storeGuidsWithLocation)
        {
            await SeedStoreScopeAsync();
            _db.CodeFirst.InitTables(typeof(StoreLocation));
            foreach (var storeGuid in storeGuidsWithLocation)
            {
                await _db.Insertable(new StoreLocation
                {
                    StoreGUID = storeGuid,
                    Latitude = BriLatitude,
                    Longitude = BriLongitude,
                    UpdatedAtUtc = DateTime.UtcNow,
                }).ExecuteCommandAsync();
            }
        }

        [Fact]
        public async Task GetLocationAnomaliesAsync_ReportsOnlyPunchesBeyond200Meters_ForBothClockInAndClockOut()
        {
            await SeedAnomalyStoresAsync("store-bri");
            await _db.Insertable(new[]
            {
                PunchAway("near", 20),
                PunchAway("just-inside", 199.5),
                PunchAway("just-outside", 200.5, hour: 10),
                PunchAway("out-far", 1500, punchType: "ClockOut", hour: 17),
            }).ExecuteCommandAsync();

            var result = await CreateService("admin-user", "admin", "Admin").GetLocationAnomaliesAsync(AnomalyQuery());

            Assert.True(result.Success, result.Message);
            Assert.Equal(200, result.Data!.ThresholdMeters);
            Assert.Equal(4, result.Data.CheckedCount);
            // 最新的在前；上班、下班都查。
            Assert.Equal(new[] { "out-far", "just-outside" }, result.Data.Items.Select(item => item.PunchGuid));
            var edge = result.Data.Items[1];
            // 向上取整：不会出现「报了异常却显示 200 米」。
            Assert.Equal(201, edge.DistanceMeters);
            Assert.True(edge.IsUncertain);
            Assert.False(result.Data.Items[0].IsUncertain);
            Assert.Equal("Brisbane", edge.StoreName);
            Assert.Equal("staff", edge.EmployeeName);
        }

        [Fact]
        public async Task GetLocationAnomaliesAsync_StoreWithoutLocation_IsListedInsteadOfPassingSilently()
        {
            await SeedAnomalyStoresAsync("store-bri");
            await _db.Insertable(new[]
            {
                PunchAway("bri", 500),
                PunchAway("other-1", 90000, "OTHER"),
                PunchAway("other-2", 90000, "OTHER", "ClockOut", hour: 17),
            }).ExecuteCommandAsync();

            var result = await CreateService("admin-user", "admin", "Admin").GetLocationAnomaliesAsync(AnomalyQuery());

            Assert.Equal("bri", Assert.Single(result.Data!.Items).PunchGuid);
            Assert.Equal(1, result.Data.CheckedCount);
            var missing = Assert.Single(result.Data.StoresWithoutLocation);
            Assert.Equal(("OTHER", "Other", 2), (missing.StoreCode, missing.StoreName, missing.PunchCount));
        }

        [Fact]
        public async Task GetLocationAnomaliesAsync_PunchWithoutLocation_IsCounted_AndManualOrSystemPunchesAreIgnored()
        {
            await SeedAnomalyStoresAsync("store-bri");
            await _db.Insertable(new[]
            {
                PunchAway("no-location", null),
                PunchAway("manual-entry", null, source: "ManualEntry"),
                PunchAway("manual-adjustment", null, source: "ManualAdjustment"),
                PunchAway("auto-out", null, punchType: "ClockOut", source: "SystemAutoClockOut"),
            }).ExecuteCommandAsync();
            var deleted = PunchAway("deleted", 9000);
            deleted.IsDeleted = true;
            await _db.Insertable(deleted).ExecuteCommandAsync();

            var result = await CreateService("admin-user", "admin", "Admin").GetLocationAnomaliesAsync(AnomalyQuery());

            Assert.Empty(result.Data!.Items);
            Assert.Equal((0, 1), (result.Data.CheckedCount, result.Data.NoLocationCount));
        }

        [Fact]
        public async Task GetLocationAnomaliesAsync_ChangingStoreLocation_ReevaluatesHistory()
        {
            await SeedAnomalyStoresAsync("store-bri");
            await _db.Insertable(PunchAway("moved", 800)).ExecuteCommandAsync();
            var service = CreateService("admin-user", "admin", "Admin");
            Assert.Single((await service.GetLocationAnomaliesAsync(AnomalyQuery())).Data!.Items);

            // 坐标当初填错、后来改正到打卡处：历史打卡不再算异常。
            await _db.Updateable<StoreLocation>()
                .SetColumns(item => item.Latitude == BriLatitude + 800 / MetersPerLatitudeDegree)
                .Where(item => item.StoreGUID == "store-bri")
                .ExecuteCommandAsync();

            Assert.Empty((await service.GetLocationAnomaliesAsync(AnomalyQuery())).Data!.Items);
        }

        [Fact]
        public async Task GetLocationAnomaliesAsync_NonAdminScope_SeesOnlyManagedStores()
        {
            // 接口本身只放行「查看全部考勤管理」；万一将来把它授给店长，也只能看到自己管理的分店。
            await SeedAnomalyStoresAsync("store-bri", "store-other");
            await _db.Insertable(new[] { PunchAway("bri", 500), PunchAway("other", 500, "OTHER") }).ExecuteCommandAsync();
            var manager = CreateService("manager-user", "manager", "StoreManager");

            var own = await manager.GetLocationAnomaliesAsync(AnomalyQuery());
            var foreign = await manager.GetLocationAnomaliesAsync(AnomalyQuery("OTHER"));
            var staff = await CreateService("staff-user", "staff", "StoreStaff").GetLocationAnomaliesAsync(AnomalyQuery());

            Assert.Equal("bri", Assert.Single(own.Data!.Items).PunchGuid);
            Assert.False(foreign.Success);
            Assert.Equal("FORBIDDEN_STORE", foreign.ErrorCode);
            Assert.False(staff.Success);
        }

        [Fact]
        public void GetLocationAnomalies_EndpointRequiresAttendanceAdminView()
        {
            var policy = typeof(ReactAttendanceController)
                .GetMethod(nameof(ReactAttendanceController.GetLocationAnomalies))!
                .GetCustomAttribute<AuthorizeAttribute>()!.Policy;
            Assert.Equal(Permissions.Attendance.Admin.View, policy);
        }

        [Fact]
        public async Task GetLocationAnomaliesAsync_RejectsMissingReversedOrTooLongRange()
        {
            await SeedAnomalyStoresAsync();
            var service = CreateService("admin-user", "admin", "Admin");

            async Task<string?> CodeAsync(DateTime? from, DateTime? to) =>
                (await service.GetLocationAnomaliesAsync(new() { FromDate = from, ToDate = to })).ErrorCode;

            Assert.Equal("INVALID_DATE_RANGE", await CodeAsync(null, AnomalyDay));
            Assert.Equal("INVALID_DATE_RANGE", await CodeAsync(AnomalyDay, AnomalyDay.AddDays(-1)));
            Assert.Equal("DATE_RANGE_TOO_LONG", await CodeAsync(AnomalyDay, AnomalyDay.AddDays(93)));
            Assert.Null(await CodeAsync(AnomalyDay, AnomalyDay.AddDays(92)));
        }

        [Fact]
        public async Task PunchAsync_FarFromStore_StillSucceedsWithNormalFlow()
        {
            // 用户没有要求拦截：离得再远也照常打卡，只在报告里出现。
            await SeedAnomalyStoresAsync("store-bri");
            var request = CreateQrPunchRequest(TruncateToMilliseconds(DateTime.UtcNow), Guid.NewGuid());
            request.LocationLatitude = BriLatitude + 0.5;
            request.LocationLongitude = BriLongitude;

            var result = await CreateService("staff-user", "staff", "StoreStaff").PunchAsync(request);

            Assert.True(result.Success, $"{result.ErrorCode}: {result.Message}");
            Assert.DoesNotContain(
                await _db.Queryable<AttendanceApproval>().ToListAsync(),
                item => item.SourceType.Contains("Location", StringComparison.OrdinalIgnoreCase));
        }
    }
}
