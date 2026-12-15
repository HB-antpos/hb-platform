using BlazorApp.Api.Controllers.React;
using BlazorApp.Api.Services.Attendance;
using BlazorApp.Api.Services.React;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Microsoft.AspNetCore.Authorization;
using Xunit;

namespace BlazorApp.Api.Tests
{
    // 考勤时间规则：全公司默认 + 分店覆盖 + 生效日。排班统一 09:00–17:00，「今天」固定为 2026-05-18（周一）。
    public partial class AttendanceReactServiceTests
    {
        private static readonly DateTime TimingToday = new(2026, 5, 18);

        private AttendanceReactService TimingAdmin() => CreateService("admin-user", "admin", "Admin");

        private Task InsertTimingRuleAsync(string storeCode, DateTime from, int? late = null, int? earlyLeave = null, int? earlyTag = null, int? lateTag = null, int? severe = null) =>
            _db.Insertable(new AttendanceTimingRule
            {
                StoreCode = storeCode,
                EffectiveDate = from,
                LateGraceMinutes = late,
                EarlyLeaveGraceMinutes = earlyLeave,
                EarlyArrivalTagMinutes = earlyTag,
                LateLeaveTagMinutes = lateTag,
                SevereLateMinutes = severe,
            }).ExecuteCommandAsync();

        /// <summary>一天一个排班加上下班卡，从考勤记录接口读回重算后的两个状态。</summary>
        private async Task<(string In, string Out)> RecalculatedStatusAsync(string storeCode, DateTime workDate, string clockIn, string clockOut)
        {
            var guid = $"timing-{storeCode}-{workDate:yyyyMMdd}";
            await SeedScheduleAsync(guid, storeCode, "staff-user", workDate, "Active");
            await _db.Insertable(new[]
            {
                CreateStoredPunchForSchedule($"{guid}-in", guid, storeCode, "staff-user", "ClockIn", workDate.Add(TimeSpan.Parse(clockIn))),
                CreateStoredPunchForSchedule($"{guid}-out", guid, storeCode, "staff-user", "ClockOut", workDate.Add(TimeSpan.Parse(clockOut))),
            }).ExecuteCommandAsync();
            var records = await TimingAdmin().GetAttendanceRecordsAsync(
                new AttendanceScheduleQueryDto { StoreCode = storeCode, FromDate = workDate, ToDate = workDate.AddDays(1), Page = 1, PageSize = 20 });
            // SQLite 按文本比较日期，ToDate 等于当天会漏掉当天的行：多取一天再按排班筛。
            var segment = Assert.Single(records.Data!.Items!.Single(item => item.ScheduleGuid == guid).Segments);
            return (segment.ClockIn!.Status, segment.ClockOut!.Status);
        }

        [Theory]
        [InlineData("08:45", "17:15", "Early", "LateLeave")]
        [InlineData("08:46", "17:14", "Normal", "Normal")]
        [InlineData("09:07", "16:53", "Normal", "Normal")]
        [InlineData("09:08", "16:52", "Late", "EarlyLeave")]
        public async Task 规则_没有任何新规则时_沿用设置表现有宽限和15分钟标签(string clockIn, string clockOut, string expectedIn, string expectedOut)
        {
            await SeedStoreScopeAsync();
            // 线上值可能不是 5：基准必须取设置表里的实际值。
            await _db.Insertable(new AttendanceSettings { LateGraceMinutes = 7, EarlyLeaveGraceMinutes = 7 }).ExecuteCommandAsync();
            SetStoreLocalNow(TimingToday.AddDays(3));

            Assert.Equal((expectedIn, expectedOut), await RecalculatedStatusAsync("BRI", TimingToday, clockIn, clockOut));
        }

        [Fact]
        public async Task 规则_分店部分覆盖_没设的跟随默认_别的店不受影响_生效日前后各按各的()
        {
            await SeedStoreScopeAsync();
            SetStoreLocalNow(TimingToday.AddDays(10));
            var from = TimingToday.AddDays(2);
            await InsertTimingRuleAsync("", from, 6, 5, 20, 15);
            await InsertTimingRuleAsync("BRI", from, late: 10, lateTag: 30);

            // 生效前一天：仍是老规则（5 / 15）。
            Assert.Equal(("Late", "LateLeave"), await RecalculatedStatusAsync("BRI", from.AddDays(-1), "09:06", "17:15"));
            // 生效当天：迟到 10、晚走 30 用本店的。
            Assert.Equal(("Normal", "Normal"), await RecalculatedStatusAsync("BRI", from, "09:10", "17:29"));
            Assert.Equal(("Late", "LateLeave"), await RecalculatedStatusAsync("BRI", from.AddDays(1), "09:11", "17:30"));
            // 早到没单独设 → 跟随全公司新默认 20；早退跟随 5。
            Assert.Equal(("Normal", "Normal"), await RecalculatedStatusAsync("BRI", from.AddDays(2), "08:41", "16:55"));
            Assert.Equal(("Early", "EarlyLeave"), await RecalculatedStatusAsync("BRI", from.AddDays(3), "08:40", "16:54"));
            // 员工属于 BRI，借调到 OTHER：按 OTHER（全公司默认 6 / 15）判断。
            Assert.Equal(("Late", "LateLeave"), await RecalculatedStatusAsync("OTHER", from.AddDays(4), "09:07", "17:15"));
        }

        [Theory]
        [InlineData("BRI", "09:10", "Normal")]
        [InlineData("BRI", "09:11", "Late")]
        [InlineData("BRI", "08:30", "Early")]
        [InlineData("BRI", "08:31", "Normal")]
        [InlineData("OTHER", "09:06", "Late")]
        [InlineData("OTHER", "08:45", "Early")]
        public async Task 规则_扫码当场判定按打卡店取值_并与事后重算一致(string storeCode, string localTime, string expected)
        {
            await SeedStoreScopeAsync();
            await _db.Insertable(new UserStore
            {
                UserStoreGUID = "staff-store-other",
                UserGUID = "staff-user",
                StoreGUID = "store-other",
                CreatedAt = DateTime.UtcNow,
            }).ExecuteCommandAsync();
            await SeedAttendanceSigningKeyAsync("K-OTHER", "OTHER", "POS-009");
            await InsertTimingRuleAsync("BRI", TimingToday, late: 10, earlyTag: 30);
            await SeedScheduleAsync("timing-scan", storeCode, "staff-user", TimingToday, "Active");
            // Brisbane 店没配时区时默认按悉尼；5 月悉尼与布里斯班同为 UTC+10。
            var now = DateTime.SpecifyKind(TimingToday.Add(TimeSpan.Parse(localTime)).AddHours(-10), DateTimeKind.Utc);
            _timeProvider.SetUtcNow(now);
            var request = CreateQrPunchRequest(now, Guid.NewGuid());
            // 定位校验用的是真实时钟，不跟随测试时钟。
            request.LocationCapturedAtUtc = DateTime.UtcNow;
            if (storeCode == "OTHER")
            {
                request.QrToken = CreateQrToken(now, "OTHER", "POS-009", "K-OTHER");
            }

            var punched = await CreateService("staff-user", "staff", "StoreStaff").PunchAsync(request);

            Assert.True(punched.Success, punched.Message);
            Assert.Equal(expected, (await _db.Queryable<AttendancePunch>().SingleAsync()).Status);
            Assert.Equal(expected, punched.Data!.Status);
            Assert.Equal(expected == "Late" ? 1 : 0, await _db.Queryable<AttendanceApproval>()
                .CountAsync(item => item.SourceType == "Punch" && item.ReviewStatus == "Pending"));
            var records = await TimingAdmin().GetAttendanceRecordsAsync(
                new AttendanceScheduleQueryDto { StoreCode = storeCode, FromDate = TimingToday, ToDate = TimingToday.AddDays(1), Page = 1, PageSize = 20 });
            Assert.Equal(expected, Assert.Single(Assert.Single(records.Data!.Items!).Segments).ClockIn!.Status);
        }

        [Fact]
        public async Task 规则_标签阈值不影响加班候选()
        {
            var schedule = new AttendanceSchedule { ScheduleGuid = "s", WorkDate = TimingToday, StartTime = new(9, 0, 0), EndTime = new(17, 0, 0) };
            var punches = new[]
            {
                CreateStoredPunchForSchedule("in", "s", "BRI", "u", "ClockIn", TimingToday.AddHours(8)),
                CreateStoredPunchForSchedule("out", "s", "BRI", "u", "ClockOut", TimingToday.AddHours(18)),
            };
            AttendanceWorkSessionDto Run(int tag) => AttendanceWorkSessionCalculator.Calculate(
                schedule, punches, 4, TimingToday.AddDays(1), new AttendanceTimingRules(5, 5, tag, tag), 15);

            Assert.Equal("Normal", Run(90).Segments[0].ClockIn!.Status);
            Assert.Equal("Early", Run(15).Segments[0].ClockIn!.Status);
            Assert.Equal(120, Run(90).CandidateOvertimeMinutes);
            Assert.Equal(Run(15).CandidateOvertimeMinutes, Run(90).CandidateOvertimeMinutes);
            await Task.CompletedTask;
        }

        [Fact]
        public async Task 规则接口_保存到恢复默认再撤销_历史版本保留_修改人和时间可查()
        {
            await SeedStoreScopeAsync();
            SetStoreLocalNow(TimingToday.AddHours(12));
            var admin = TimingAdmin();

            var saved = await admin.SaveTimingRuleAsync(new SaveAttendanceTimingRuleDto { StoreCode = "BRI", EffectiveDate = TimingToday.AddDays(1), LateGraceMinutes = 10 });
            Assert.True(saved.Success, saved.Message);
            var store = Assert.Single(saved.Data!.Stores);
            // 今天还没生效：当前值仍是默认。
            Assert.Equal(5, store.Current.LateGraceMinutes);
            Assert.Null(store.Overrides.LateGraceMinutes);
            var version = Assert.Single(store.Versions);
            Assert.Equal(("Scheduled", "admin", 10), (version.State, version.CreatedBy, version.LateGraceMinutes));
            Assert.Equal(_timeProvider.GetUtcNow().UtcDateTime, version.CreatedAt);

            // 同一天再改：替换，旧的软删留底。
            await admin.SaveTimingRuleAsync(new SaveAttendanceTimingRuleDto { StoreCode = "BRI", EffectiveDate = TimingToday.AddDays(1), LateGraceMinutes = 12 });
            Assert.Equal(2, await _db.Queryable<AttendanceTimingRule>().CountAsync());
            Assert.Equal(1, await _db.Queryable<AttendanceTimingRule>().CountAsync(item => item.IsDeleted && item.UpdatedBy == "admin"));

            // 第二天已生效；再排一个更晚的改动，然后恢复默认：更晚的待生效一起撤掉。
            SetStoreLocalNow(TimingToday.AddDays(1).AddHours(12));
            await admin.SaveTimingRuleAsync(new SaveAttendanceTimingRuleDto { StoreCode = "BRI", EffectiveDate = TimingToday.AddDays(9), LateGraceMinutes = 20 });
            var restored = await admin.RestoreTimingRuleDefaultAsync(new RestoreAttendanceTimingRuleDto { StoreCode = "BRI", EffectiveDate = TimingToday.AddDays(3) });
            Assert.True(restored.Success, restored.Message);
            store = Assert.Single(restored.Data!.Stores);
            Assert.Equal(12, store.Overrides.LateGraceMinutes);
            Assert.Equal(new[] { "Scheduled", "Current" }, store.Versions.Select(item => item.State));
            Assert.Null(store.Versions[0].LateGraceMinutes);

            // 恢复日之后回到默认；恢复日之前那几天仍按 12 分钟。
            SetStoreLocalNow(TimingToday.AddDays(10));
            Assert.Equal("Normal", (await RecalculatedStatusAsync("BRI", TimingToday.AddDays(2), "09:12", "17:00")).In);
            Assert.Equal("Late", (await RecalculatedStatusAsync("BRI", TimingToday.AddDays(3), "09:12", "17:00")).In);

            // 已生效的撤不掉；待生效的可以。
            // HttpContextAccessor 用 AsyncLocal，上面的辅助方法新建服务后旧实例会丢登录身份，这里重建。
            admin = TimingAdmin();
            var effective = store.Versions[0].RuleGuid;
            Assert.Equal("TIMING_RULE_NOT_CANCELLABLE", (await admin.CancelScheduledTimingRuleAsync(effective)).ErrorCode);
            var planned = await admin.SaveTimingRuleAsync(new SaveAttendanceTimingRuleDto { StoreCode = "BRI", EffectiveDate = TimingToday.AddDays(20), EarlyLeaveGraceMinutes = 0 });
            var plannedGuid = planned.Data!.Stores[0].Versions.Single(item => item.State == "Scheduled").RuleGuid;
            var cancelled = await admin.CancelScheduledTimingRuleAsync(plannedGuid);
            Assert.True(cancelled.Success, cancelled.Message);
            Assert.DoesNotContain(cancelled.Data!.Stores[0].Versions, item => item.State == "Scheduled");
        }

        [Fact]
        public async Task 严重迟到_分店单独设置_没设的跟随默认_加列之前的公司行按15分钟_按生效日换()
        {
            await SeedStoreScopeAsync();
            SetStoreLocalNow(TimingToday.AddHours(12));
            // 加列之前存的公司行：前四项有值、这一项为空。
            await InsertTimingRuleAsync("", TimingToday.AddDays(-3), 6, 5, 15, 15);
            var admin = TimingAdmin();

            var saved = await admin.SaveTimingRuleAsync(new() { StoreCode = "BRI", EffectiveDate = TimingToday.AddDays(1), SevereLateMinutes = 30 });

            Assert.True(saved.Success, saved.Message);
            Assert.Equal(15, saved.Data!.Company.Current.SevereLateMinutes);
            Assert.Equal(30, Assert.Single(Assert.Single(saved.Data.Stores).Versions).SevereLateMinutes);
            var book = new AttendanceTimingRuleBook(new AttendanceSettings(), await _db.Queryable<AttendanceTimingRule>().ToListAsync());
            Assert.Equal(15, book.Resolve("BRI", TimingToday).SevereLateMinutes);
            Assert.Equal((6, 30), (book.Resolve("BRI", TimingToday.AddDays(1)).LateGraceMinutes, book.Resolve("BRI", TimingToday.AddDays(1)).SevereLateMinutes));
            Assert.Equal(15, book.Resolve("OTHER", TimingToday.AddDays(1)).SevereLateMinutes);
        }

        [Fact]
        public async Task 规则接口_改全公司默认只从生效日起算_设置表基准值不动()
        {
            await SeedStoreScopeAsync();
            SetStoreLocalNow(TimingToday.AddHours(12));
            var admin = TimingAdmin();

            var saved = await admin.SaveTimingRuleAsync(new SaveAttendanceTimingRuleDto
            {
                EffectiveDate = TimingToday.AddDays(1), LateGraceMinutes = 0, EarlyLeaveGraceMinutes = 5, EarlyArrivalTagMinutes = 15, LateLeaveTagMinutes = 15,
                SevereLateMinutes = 15,
            });

            Assert.True(saved.Success, saved.Message);
            Assert.Equal(5, (await admin.GetSettingsAsync()).Data!.LateGraceMinutes);
            SetStoreLocalNow(TimingToday.AddDays(5));
            Assert.Equal(0, (await admin.GetSettingsAsync()).Data!.LateGraceMinutes);
            Assert.Equal(5, (await _db.Queryable<AttendanceSettings>().SingleAsync()).LateGraceMinutes);
            Assert.Equal("Normal", (await RecalculatedStatusAsync("BRI", TimingToday, "09:05", "17:00")).In);
            Assert.Equal("Late", (await RecalculatedStatusAsync("BRI", TimingToday.AddDays(1), "09:01", "17:00")).In);
        }

        [Fact]
        public async Task 规则接口_店长只能看自己的店_四种修改都被拒绝()
        {
            await SeedStoreScopeAsync();
            SetStoreLocalNow(TimingToday.AddHours(12));
            await InsertTimingRuleAsync("BRI", TimingToday.AddDays(1), late: 10);
            await InsertTimingRuleAsync("OTHER", TimingToday.AddDays(1), late: 20);
            var manager = CreateService("manager-user", "manager", "StoreManager");

            var view = await manager.GetTimingRulesAsync();
            Assert.True(view.Success, view.Message);
            Assert.False(view.Data!.CanEdit);
            Assert.Equal("BRI", Assert.Single(view.Data.Stores).StoreCode);

            var date = TimingToday.AddDays(2);
            var before = await _db.Queryable<AttendanceTimingRule>().ToListAsync();
            var denied = new[]
            {
                await manager.SaveTimingRuleAsync(new SaveAttendanceTimingRuleDto { StoreCode = "BRI", EffectiveDate = date, LateGraceMinutes = 30 }),
                await manager.SaveTimingRuleAsync(new SaveAttendanceTimingRuleDto
                {
                    EffectiveDate = date, LateGraceMinutes = 30, EarlyLeaveGraceMinutes = 30, EarlyArrivalTagMinutes = 30, LateLeaveTagMinutes = 30,
                    SevereLateMinutes = 30,
                }),
                await manager.RestoreTimingRuleDefaultAsync(new RestoreAttendanceTimingRuleDto { StoreCode = "BRI", EffectiveDate = date }),
                await manager.CancelScheduledTimingRuleAsync(before[0].RuleGuid),
            };
            Assert.All(denied, item => Assert.Equal("ADMIN_REQUIRED", item.ErrorCode));
            Assert.Equal(2, await _db.Queryable<AttendanceTimingRule>().CountAsync(item => !item.IsDeleted));

            // 控制器层同样收紧：三个写接口要求考勤设置编辑权限。
            foreach (var name in new[] { "SaveTimingRule", "RestoreTimingRuleDefault", "CancelScheduledTimingRule" })
            {
                var policy = Assert.Single(typeof(ReactAttendanceController).GetMethod(name)!
                    .GetCustomAttributes(typeof(AuthorizeAttribute), false).Cast<AuthorizeAttribute>()).Policy;
                Assert.Equal(Permissions.Attendance.Settings.Edit, policy);
            }
        }

        [Fact]
        public async Task 规则接口_拒绝今天及以前的生效日_范围外数值_空内容_不存在的分店()
        {
            await SeedStoreScopeAsync();
            SetStoreLocalNow(TimingToday.AddHours(12));
            var admin = TimingAdmin();
            var tomorrow = TimingToday.AddDays(1);
            async Task ExpectAsync(string code, SaveAttendanceTimingRuleDto request) =>
                Assert.Equal(code, (await admin.SaveTimingRuleAsync(request)).ErrorCode);

            await ExpectAsync("INVALID_EFFECTIVE_DATE", new() { StoreCode = "BRI", EffectiveDate = TimingToday, LateGraceMinutes = 1 });
            await ExpectAsync("INVALID_EFFECTIVE_DATE", new() { StoreCode = "BRI", LateGraceMinutes = 1 });
            await ExpectAsync("INVALID_EFFECTIVE_DATE", new() { StoreCode = "BRI", EffectiveDate = TimingToday.AddYears(3), LateGraceMinutes = 1 });
            await ExpectAsync("INVALID_TIMING_RULE", new() { StoreCode = "BRI", EffectiveDate = tomorrow, LateGraceMinutes = 121 });
            await ExpectAsync("INVALID_TIMING_RULE", new() { StoreCode = "BRI", EffectiveDate = tomorrow, EarlyLeaveGraceMinutes = -1 });
            await ExpectAsync("INVALID_TIMING_RULE", new() { StoreCode = "BRI", EffectiveDate = tomorrow, EarlyArrivalTagMinutes = 0 });
            await ExpectAsync("INVALID_TIMING_RULE", new() { StoreCode = "BRI", EffectiveDate = tomorrow, SevereLateMinutes = 0 });
            await ExpectAsync("INVALID_TIMING_RULE", new() { StoreCode = "BRI", EffectiveDate = tomorrow, SevereLateMinutes = 121 });
            // 加「严重迟到」之前的页面只会带四项：全公司默认缺这一项不给存，免得悄悄变成空。
            await ExpectAsync("TIMING_RULE_REQUIRED", new()
            {
                EffectiveDate = tomorrow, LateGraceMinutes = 5, EarlyLeaveGraceMinutes = 5, EarlyArrivalTagMinutes = 15, LateLeaveTagMinutes = 15,
            });
            await ExpectAsync("TIMING_RULE_REQUIRED", new() { StoreCode = "BRI", EffectiveDate = tomorrow });
            await ExpectAsync("TIMING_RULE_REQUIRED", new() { EffectiveDate = tomorrow, LateGraceMinutes = 1 });
            await ExpectAsync("STORE_NOT_FOUND", new() { StoreCode = "NOPE", EffectiveDate = tomorrow, LateGraceMinutes = 1 });
            Assert.Equal("TIMING_RULE_NOT_FOUND", (await admin.RestoreTimingRuleDefaultAsync(new() { StoreCode = "BRI", EffectiveDate = tomorrow })).ErrorCode);
            Assert.Equal(0, await _db.Queryable<AttendanceTimingRule>().CountAsync());
        }

        [Fact]
        public async Task 考勤设置_旧页面带回相同宽限照常保存_改了宽限则拒绝且其他项也不写()
        {
            await SeedStoreScopeAsync();
            var admin = TimingAdmin();

            Assert.True((await admin.UpdateSettingsAsync(new() { LateGraceMinutes = 5, EarlyLeaveGraceMinutes = 5, NoShowGraceMinutes = 90 })).Success);
            var rejected = await admin.UpdateSettingsAsync(new() { LateGraceMinutes = 6, EarlyLeaveGraceMinutes = 5, NoShowGraceMinutes = 120 });

            Assert.Equal("TIMING_RULES_MOVED", rejected.ErrorCode);
            var row = await _db.Queryable<AttendanceSettings>().SingleAsync();
            Assert.Equal((5, 90), (row.LateGraceMinutes, row.NoShowGraceMinutes));
        }
    }
}
