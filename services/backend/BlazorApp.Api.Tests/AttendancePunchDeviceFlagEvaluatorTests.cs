using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using BlazorApp.Api.Services.Attendance;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Microsoft.Data.Sqlite;
using SqlSugar;
using Xunit;
using Evidence = BlazorApp.Api.Services.Attendance.AttendancePunchDeviceFlagEvaluator.DeviceUsageEvidence;

namespace BlazorApp.Api.Tests
{
    /// <summary>
    /// 打卡「共用设备」标记：打卡当天（门店当地日期）同一台手机上用过 2 个及以上账号才标记，登录或打卡都算「用过」；
    /// 门店登记设备（设备登录）、没有设备 ID、证据不足都不标记。
    /// </summary>
    public sealed class AttendancePunchDeviceFlagEvaluatorTests : IDisposable
    {
        private static readonly DateTime PunchAt = new(2026, 11, 20, 1, 0, 0, DateTimeKind.Utc);
        private static readonly TimeSpan StoreOffset = TimeSpan.FromHours(10);
        private const string Device = "hbmobile-aaa-1111";

        private readonly string _dbPath;
        private readonly SqliteConnection _connection;
        private readonly SqlSugarClient _db;

        public AttendancePunchDeviceFlagEvaluatorTests()
        {
            _dbPath = Path.Combine(Path.GetTempPath(), $"{Guid.NewGuid():N}.db");
            _connection = new SqliteConnection($"Data Source={_dbPath}");
            _connection.Open();
            _db = new SqlSugarClient(new ConnectionConfig
            {
                ConnectionString = _connection.ConnectionString,
                DbType = DbType.Sqlite,
                IsAutoCloseConnection = false,
                InitKeyType = InitKeyType.Attribute,
            });
            _db.CodeFirst.InitTables(typeof(UserLoginDeviceRecord), typeof(AttendancePunch), typeof(User));
        }

        public void Dispose()
        {
            _db.Dispose();
            _connection.Dispose();
            if (File.Exists(_dbPath))
            {
                SqliteTempFileCleanup.DeleteIfExists(_dbPath);
            }
        }

        private static Evidence Login(
            string? userGuid,
            TimeSpan beforePunch,
            string source = "AppLogin",
            string hardwareId = Device) =>
            new(hardwareId, userGuid, source, PunchAt - beforePunch);

        private static Evidence PunchBy(string userGuid, TimeSpan beforePunch) =>
            Login(userGuid, beforePunch, AttendancePunchDeviceFlagEvaluator.PunchSource);

        /// <summary>按布里斯班时区（UTC+10）判断，打卡时刻固定为当地 11:00。</summary>
        private static IReadOnlyList<string>? Find(string? punchUserGuid, string? deviceId, IEnumerable<Evidence> usages) =>
            AttendancePunchDeviceFlagEvaluator.FindSharedAccounts(
                punchUserGuid,
                deviceId,
                PunchAt,
                PunchAt + StoreOffset,
                usages);

        [Fact]
        public void FindSharedAccounts_WhenAnotherAccountLoggedInSameDay_Flags()
        {
            var usages = new[]
            {
                Login("user-a", TimeSpan.FromHours(2)),
                Login("user-b", TimeSpan.FromMinutes(3)),
            };

            Assert.Equal(new[] { "user-b", "user-a" }, Find("user-b", Device, usages));
        }

        [Fact]
        public void FindSharedAccounts_WhenOtherAccountOnlyUsedDeviceOnAnotherDay_IsNotFlagged()
        {
            // 真实案例：同事一个多月前借这台手机登录过一次，之后各用各的手机，不能一直带标记。
            var usages = new[]
            {
                Login("user-a", TimeSpan.FromDays(45)),
                PunchBy("user-a", TimeSpan.FromDays(1)),
                Login("user-b", TimeSpan.FromMinutes(3)),
                PunchBy("user-b", TimeSpan.Zero),
            };

            Assert.Null(Find("user-b", Device, usages));
        }

        [Fact]
        public void FindSharedAccounts_WhenOtherAccountOnlyPunchedSameDay_StillFlags()
        {
            // A 早就登录、会话一直有效，今天没有登录记录，但用这台手机打过卡；随后换 B 的账号打卡：仍要标记。
            var usages = new[]
            {
                Login("user-a", TimeSpan.FromDays(30)),
                PunchBy("user-a", TimeSpan.FromMinutes(5)),
                Login("user-b", TimeSpan.FromMinutes(1)),
                PunchBy("user-b", TimeSpan.Zero),
            };

            Assert.Equal(new[] { "user-b", "user-a" }, Find("user-b", Device, usages));
        }

        [Fact]
        public void FindSharedAccounts_WhenOtherAccountUsedDeviceLaterSameDay_FlagsBothDirections()
        {
            // 同一天先后用同一台手机的两个人都要标记，不分谁先谁后。
            var usages = new[]
            {
                PunchBy("user-b", TimeSpan.Zero),
                PunchBy("user-a", TimeSpan.FromHours(-6)),
            };

            Assert.Equal(new[] { "user-b", "user-a" }, Find("user-b", Device, usages));
        }

        [Theory]
        // 打卡是门店当地 11:00：当天范围是 11 小时前的 00:00 到 13 小时后的 24:00（不含）。
        [InlineData(11 * 60, true)]
        [InlineData((11 * 60) + 1, false)]
        [InlineData((-13 * 60) + 1, true)]
        [InlineData(-13 * 60, false)]
        public void FindSharedAccounts_UsesStoreLocalDayNotUtcDay(int minutesBeforePunch, bool flagged)
        {
            var usages = new[] { Login("user-a", TimeSpan.FromMinutes(minutesBeforePunch)) };

            Assert.Equal(flagged ? 2 : (int?)null, Find("user-b", Device, usages)?.Count);
        }

        [Fact]
        public void FindSharedAccounts_ListsPunchUserFirstThenOthersByLatestUse()
        {
            var usages = new[]
            {
                Login("user-a", TimeSpan.FromHours(2)),
                Login("user-b", TimeSpan.FromHours(9)),
                // 同一账号多次使用只列一次，按最近一次排序；GUID 大小写不同也算同一个账号。
                Login("user-c", TimeSpan.FromHours(8)),
                PunchBy("USER-C", TimeSpan.FromHours(1)),
                Login("USER-B", TimeSpan.FromMinutes(3)),
            };

            Assert.Equal(new[] { "user-b", "user-c", "user-a" }, Find("user-b", Device, usages), StringComparer.OrdinalIgnoreCase);
        }

        [Fact]
        public void FindSharedAccounts_WhenOnlyPunchUserUsedDevice_ReturnsNull()
        {
            var usages = new[]
            {
                Login("user-b", TimeSpan.FromHours(3)),
                PunchBy("USER-B", TimeSpan.Zero),
            };

            Assert.Null(Find("user-b", Device, usages));
        }

        [Fact]
        public void FindSharedAccounts_WhenDeviceIsStoreRegistered_NeverFlags()
        {
            // 设备登录不限当天，很久以前登录过也算：门店登记设备本来就多人共用。
            var usages = new[]
            {
                Login(null, TimeSpan.FromDays(200), "DeviceLogin"),
                Login("user-a", TimeSpan.FromHours(1)),
                Login("user-b", TimeSpan.FromMinutes(3)),
            };

            Assert.Null(Find("user-b", Device, usages));
        }

        [Fact]
        public void FindSharedAccounts_IgnoresOtherDevicesAndComparesHardwareIdCaseInsensitively()
        {
            var usages = new[]
            {
                Login("user-a", TimeSpan.FromHours(3), hardwareId: "hbmobile-other-2222"),
                Login("user-c", TimeSpan.FromHours(3), hardwareId: Device.ToUpperInvariant()),
            };

            Assert.Equal(new[] { "user-b", "user-c" }, Find("user-b", Device, usages));
        }

        [Theory]
        [InlineData(null, "user-b")]
        [InlineData("", "user-b")]
        [InlineData("   ", "user-b")]
        [InlineData(Device, null)]
        [InlineData(Device, "")]
        public void FindSharedAccounts_WithoutDeviceIdOrUser_ReturnsNull(string? deviceId, string? userGuid)
        {
            var usages = new[] { Login("user-a", TimeSpan.FromHours(3)) };

            Assert.Null(Find(userGuid, deviceId, usages));
        }

        [Fact]
        public async Task PopulateAsync_FlagsOnlyPunchesFromDevicesSharedThatDay()
        {
            await InsertLoginAsync(Device, "user-a", PunchAt.AddHours(-2));
            await InsertLoginAsync(Device, "user-b", PunchAt.AddMinutes(-3));
            await InsertLoginAsync("hbmobile-solo-3333", "user-c", PunchAt.AddHours(-2));
            // 已软删除的登录记录不算证据。
            await InsertLoginAsync("hbmobile-solo-3333", "user-d", PunchAt.AddHours(-1), isDeleted: true);
            var shared = Punch("user-b", Device);
            var solo = Punch("user-c", "hbmobile-solo-3333");
            var noDevice = Punch("user-b", null);
            var unknownDevice = Punch("user-b", "hbmobile-never-seen");

            await AttendancePunchDeviceFlagEvaluator.PopulateAsync(
                _db,
                new[] { shared, solo, noDevice, unknownDevice });

            Assert.Equal(2, shared.SharedDeviceAccountCount);
            Assert.Null(solo.SharedDeviceAccountCount);
            Assert.Null(noDevice.SharedDeviceAccountCount);
            Assert.Null(unknownDevice.SharedDeviceAccountCount);
            Assert.Null(solo.SharedDeviceAccounts);
            Assert.Null(noDevice.SharedDeviceAccounts);
            Assert.Null(unknownDevice.SharedDeviceAccounts);
        }

        [Fact]
        public async Task PopulateAsync_FindsColleaguePunchEvenWhenItIsNotInTheList()
        {
            // 店长按员工筛选时，列表里只有 B 的打卡；A 当天用同一台手机打的卡要从表里查出来。
            await InsertPunchAsync("user-a", Device, PunchAt.AddMinutes(-5));
            await InsertPunchAsync("user-b", Device, PunchAt);
            // 已删除的打卡不算证据。
            await InsertPunchAsync("user-c", Device, PunchAt.AddMinutes(-4), isDeleted: true);
            var punch = Punch("user-b", Device);

            await AttendancePunchDeviceFlagEvaluator.PopulateAsync(_db, new[] { punch });

            Assert.Equal(new[] { "user-b", "user-a" }, punch.SharedDeviceAccounts!.Select(item => item.UserGuid));
        }

        [Fact]
        public async Task PopulateAsync_FillsAccountNamesIncludingDeletedUsers()
        {
            await InsertLoginAsync(Device, "user-a", PunchAt.AddHours(-1));
            await InsertLoginAsync(Device, "user-b", PunchAt.AddMinutes(-3));
            await InsertLoginAsync(Device, "user-gone", PunchAt.AddHours(-2));
            await InsertUserAsync("user-b", "leo", "Ming Li", nickname: " Leo ");
            // 没填全名用登录名；已删除的账号也要认得出是谁。
            await InsertUserAsync("user-a", "former-staff", null, isDeleted: true);
            var punch = Punch("user-b", Device);

            await AttendancePunchDeviceFlagEvaluator.PopulateAsync(_db, new[] { punch });

            Assert.Equal(3, punch.SharedDeviceAccountCount);
            Assert.Equal(
                new (string, string?, string?)[] { ("user-b", "Ming Li", "Leo"), ("user-a", "former-staff", null), ("user-gone", null, null) },
                punch.SharedDeviceAccounts!.Select(item => (item.UserGuid, item.EmployeeName, item.EmployeeNickname)));
        }

        [Fact]
        public async Task PopulateAsync_WhenNameLookupFails_KeepsFlagAndAccountCount()
        {
            await InsertLoginAsync(Device, "user-a", PunchAt.AddHours(-1));
            var punch = Punch("user-b", Device);
            _db.Ado.ExecuteCommand("DROP TABLE [User]");

            // 异常由调用方（打卡列表）记日志后忽略；这里确认标记在查姓名之前就已填好。
            await Assert.ThrowsAnyAsync<Exception>(
                () => AttendancePunchDeviceFlagEvaluator.PopulateAsync(_db, new[] { punch }));

            Assert.Equal(2, punch.SharedDeviceAccountCount);
            Assert.Equal(new[] { "user-b", "user-a" }, punch.SharedDeviceAccounts!.Select(item => item.UserGuid));
        }

        [Fact]
        public async Task PopulateAsync_StoreRegisteredDeviceLoginLongAgo_StillExemptsDevice()
        {
            await InsertLoginAsync(Device, null, PunchAt.AddDays(-200), source: "DeviceLogin");
            await InsertLoginAsync(Device, "user-a", PunchAt.AddHours(-1));
            await InsertLoginAsync(Device, "user-b", PunchAt.AddMinutes(-3));
            var punch = Punch("user-b", Device);

            await AttendancePunchDeviceFlagEvaluator.PopulateAsync(_db, new[] { punch });

            Assert.Null(punch.SharedDeviceAccountCount);
        }

        [Fact]
        public async Task PopulateAsync_JudgesEachPunchByItsOwnDay()
        {
            // A 只在第二天用过这台手机：B 前一天和后一天的打卡不标记，只有当天那条标记。
            await InsertLoginAsync(Device, "user-a", PunchAt.AddDays(1).AddHours(2));
            var before = Punch("user-b", Device, PunchAt);
            var sameDay = Punch("user-b", Device, PunchAt.AddDays(1));
            var after = Punch("user-b", Device, PunchAt.AddDays(2));

            await AttendancePunchDeviceFlagEvaluator.PopulateAsync(_db, new[] { before, sameDay, after });

            Assert.Null(before.SharedDeviceAccountCount);
            Assert.Equal(2, sameDay.SharedDeviceAccountCount);
            Assert.Null(after.SharedDeviceAccountCount);
        }

        [Fact]
        public async Task PopulateAsync_WithNoCandidates_DoesNotQuery()
        {
            // 表都没建也不会报错：没有带设备 ID 的打卡时直接返回，不碰数据库。
            using var emptyDb = new SqlSugarClient(new ConnectionConfig
            {
                ConnectionString = "Data Source=:memory:",
                DbType = DbType.Sqlite,
                IsAutoCloseConnection = true,
                InitKeyType = InitKeyType.Attribute,
            });

            await AttendancePunchDeviceFlagEvaluator.PopulateAsync(emptyDb, new[] { Punch("user-b", null) });
        }

        private static AttendancePunchDto Punch(string userGuid, string? deviceId, DateTime? at = null) => new()
        {
            PunchGuid = Guid.NewGuid().ToString(),
            UserGuid = userGuid,
            DeviceId = deviceId,
            PunchTimeUtc = at ?? PunchAt,
            PunchTimeLocal = (at ?? PunchAt) + StoreOffset,
        };

        private Task<int> InsertPunchAsync(string userGuid, string deviceId, DateTime punchTimeUtc, bool isDeleted = false) =>
            _db.Insertable(new AttendancePunch
            {
                StoreCode = "BRI",
                UserGuid = userGuid,
                DeviceId = deviceId,
                WorkDate = (punchTimeUtc + StoreOffset).Date,
                PunchTimeUtc = punchTimeUtc,
                PunchTimeLocal = punchTimeUtc + StoreOffset,
                IsDeleted = isDeleted,
                CreatedAt = punchTimeUtc,
            }).ExecuteCommandAsync();

        private Task<int> InsertUserAsync(
            string userGuid,
            string username,
            string? fullName,
            string? nickname = null,
            bool isDeleted = false) =>
            _db.Insertable(new User
            {
                UserGUID = userGuid,
                Username = username,
                FullName = fullName,
                Nickname = nickname,
                IsDeleted = isDeleted,
                CreatedAt = PunchAt,
            }).ExecuteCommandAsync();

        private Task<int> InsertLoginAsync(
            string hardwareId,
            string? userGuid,
            DateTime loginAtUtc,
            string source = "AppLogin",
            bool isDeleted = false) =>
            _db.Insertable(new UserLoginDeviceRecord
            {
                HardwareId = hardwareId,
                UserGuid = userGuid,
                LoginSource = source,
                LoginAtUtc = loginAtUtc,
                IsDeleted = isDeleted,
                CreatedAt = loginAtUtc,
            }).ExecuteCommandAsync();
    }
}
