using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using BlazorApp.Api.Controllers.React;
using BlazorApp.Api.Services.React;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Microsoft.AspNetCore.Authorization;
using Xunit;

namespace BlazorApp.Api.Tests
{
    /// <summary>
    /// 分店审核起算日：起算日之前的工作日不再生成系统待审（缺勤、漏下班、打卡异常、补工时），
    /// 保存时把之前还没处理的一并取消，而且之后的对账不会再把它们生成回来。
    /// 夹具沿用缺勤测试：BRI 门店按 Brisbane 算，「今天」是 2026-11-25 周三中午。
    /// </summary>
    public sealed partial class AttendanceReactServiceTests
    {
        private static readonly DateTime ReviewStartDate = new(2026, 11, 23);

        private AttendanceReactService ReviewStartAdmin() => CreateService("admin-user", "admin", "Admin");

        private Task<ApiResponse<AttendanceReviewStartsDto>> SaveReviewStartAsync(DateTime? startDate, params string[] storeCodes) =>
            ReviewStartAdmin().SaveReviewStartAsync(new SaveAttendanceReviewStartDto
            {
                StoreCodes = storeCodes.ToList(),
                StartDate = startDate,
            });

        private async Task<AttendanceApproval> ApprovalBySourceAsync(string sourceType, string sourceGuid) =>
            (await _db.Queryable<AttendanceApproval>()
                .Where(item => item.SourceType == sourceType && item.SourceGuid == sourceGuid)
                .OrderByDescending(item => item.Id)
                .ToListAsync())
            .First();

        private Task<int> PendingCountAsync(string sourceType, string sourceGuid) =>
            _db.Queryable<AttendanceApproval>().CountAsync(item =>
                item.SourceType == sourceType && item.SourceGuid == sourceGuid && item.ReviewStatus == "Pending");

        /// <summary>把所有会生成系统待审的入口都跑一遍：打开审核列表、后台两个任务、打开两周的工时统计。</summary>
        private async Task RunEveryReviewGeneratorAsync()
        {
            await Manager().GetPendingApprovalsAsync(new AttendanceApprovalQueryDto { StoreCode = "BRI" });
            await Manager().RunNoShowDetectionAsync();
            await Manager().RunDayCloseReconcileAsync();
            await Manager().GetPayrollHoursAsync(NoShowWeekQuery(new DateTime(2026, 11, 16)));
            await Manager().GetPayrollHoursAsync(NoShowWeekQuery());
        }

        [Fact]
        public void 起算日判断_没设的分店不拦_之前的拦_当天和之后的不拦_分店代码不分大小写()
        {
            var starts = new Dictionary<string, DateTime>(StringComparer.OrdinalIgnoreCase) { ["BRI"] = ReviewStartDate };

            Assert.True(AttendanceReactService.IsBeforeReviewStart(starts, "BRI", ReviewStartDate.AddDays(-1)));
            Assert.True(AttendanceReactService.IsBeforeReviewStart(starts, "bri", ReviewStartDate.AddDays(-1).AddHours(23)));
            Assert.False(AttendanceReactService.IsBeforeReviewStart(starts, "BRI", ReviewStartDate));
            Assert.False(AttendanceReactService.IsBeforeReviewStart(starts, "BRI", ReviewStartDate.AddDays(1)));
            Assert.False(AttendanceReactService.IsBeforeReviewStart(starts, "OTHER", ReviewStartDate.AddDays(-30)));
        }

        [Fact]
        public async Task 设起算日_之前的系统待审一并取消_当天之后的和已处理的不动_各入口都不再生成回来()
        {
            await SeedNoShowStoreAsync();
            // 起算日之前：11-20 整班没打卡（缺勤）、11-21 只打了上班卡（漏下班）。
            await SeedScheduleAsync("sched-old-noshow", "BRI", "staff-user", new DateTime(2026, 11, 20), "Active");
            await SeedScheduleAsync("sched-old-open", "BRI", "staff-user", new DateTime(2026, 11, 21), "Active");
            await _db.Insertable(CreateStoredPunchForSchedule(
                "old-open-in", "sched-old-open", "BRI", "staff-user", "ClockIn", new DateTime(2026, 11, 21, 9, 0, 0)))
                .ExecuteCommandAsync();
            // 起算日之后：11-24 整班没打卡，这张缺勤卡要留着。
            await SeedScheduleAsync("sched-new-noshow", "BRI", "staff-user", NoShowWorkDate, "Active");
            await RunEveryReviewGeneratorAsync();
            Assert.Equal(1, await PendingCountAsync(AttendanceReactService.NoShowSourceType, "sched-old-noshow"));
            Assert.Equal(1, await PendingCountAsync("MissingClockOut", "sched-old-open"));
            Assert.Equal(1, await PendingCountAsync(AttendanceReactService.NoShowSourceType, "sched-new-noshow"));

            // 再手工放几张：起算日之前的打卡异常和补工时（要取消）、之前已确认的缺勤（不动）、
            // 起算日那一周的补工时（不动）、别的分店的缺勤（不动）、员工自己提交的改工时申请（不动）。
            await SeedScheduleAsync("sched-old-done", "BRI", "staff-user", new DateTime(2026, 11, 19), "Active");
            await SeedScheduleAsync("sched-other-store", "OTHER", "staff-user", new DateTime(2026, 11, 18), "Active");
            AttendanceApproval Card(string guid, string type, string source, string status = "Pending", string store = "BRI", DateTime? week = null) => new()
            {
                ApprovalGuid = guid,
                SourceType = type,
                SourceGuid = source,
                StoreCode = store,
                ApplicantUserGuid = "staff-user",
                ReviewStatus = status,
                MakeupWeekStart = week,
                MakeupMinutes = week == null ? null : 30,
                CreatedAt = DateTime.UtcNow,
            };
            await _db.Insertable(new[]
            {
                Card("card-old-punch", "Punch", "old-open-in"),
                Card("card-old-makeup", AttendanceReactService.WeeklyMakeupSourceType, "card-old-makeup", week: new DateTime(2026, 11, 16)),
                Card("card-old-done", AttendanceReactService.NoShowSourceType, "sched-old-done", status: "Approved"),
                Card("card-new-makeup", AttendanceReactService.WeeklyMakeupSourceType, "card-new-makeup", week: ReviewStartDate),
                Card("card-other-store", AttendanceReactService.NoShowSourceType, "sched-other-store", store: "OTHER"),
                Card("card-employee-request", "PunchAdjustment", "adjustment-1"),
            }).ExecuteCommandAsync();

            var saved = await SaveReviewStartAsync(ReviewStartDate.AddHours(15), "BRI");

            Assert.True(saved.Success, $"{saved.ErrorCode}: {saved.Message}");
            Assert.Equal(4, saved.Data!.CancelledCount);
            var store = Assert.Single(saved.Data.Stores);
            Assert.Equal(("BRI", "Brisbane", ReviewStartDate, "admin"), (store.StoreCode, store.StoreName, store.StartDate, store.UpdatedBy));
            foreach (var (type, source) in new[]
                     {
                         (AttendanceReactService.NoShowSourceType, "sched-old-noshow"),
                         ("MissingClockOut", "sched-old-open"),
                         ("Punch", "old-open-in"),
                         (AttendanceReactService.WeeklyMakeupSourceType, "card-old-makeup"),
                     })
            {
                var cancelled = await ApprovalBySourceAsync(type, source);
                Assert.Equal("Cancelled", cancelled.ReviewStatus);
                // 取消人记操作的管理员，备注带上起算日，以后能查到是谁、按哪天清的。
                Assert.Equal("admin-user", cancelled.ReviewerUserGuid);
                Assert.Equal("早于分店审核起算日 2026-11-23，待审已取消", cancelled.ReviewRemark);
                Assert.NotNull(cancelled.ReviewedAt);
            }
            Assert.Equal("Approved", (await ApprovalBySourceAsync(AttendanceReactService.NoShowSourceType, "sched-old-done")).ReviewStatus);
            Assert.Equal("Pending", (await ApprovalBySourceAsync(AttendanceReactService.NoShowSourceType, "sched-new-noshow")).ReviewStatus);
            Assert.Equal("Pending", (await ApprovalBySourceAsync(AttendanceReactService.WeeklyMakeupSourceType, "card-new-makeup")).ReviewStatus);
            Assert.Equal("Pending", (await ApprovalBySourceAsync(AttendanceReactService.NoShowSourceType, "sched-other-store")).ReviewStatus);
            Assert.Equal("Pending", (await ApprovalBySourceAsync("PunchAdjustment", "adjustment-1")).ReviewStatus);

            // 系统取消本来不算结案、对账会重新生成；设了起算日之后，哪个入口都不能再把它们生成回来。
            var approvalCount = await _db.Queryable<AttendanceApproval>().CountAsync();
            await RunEveryReviewGeneratorAsync();
            Assert.Equal(0, await PendingCountAsync(AttendanceReactService.NoShowSourceType, "sched-old-noshow"));
            Assert.Equal(0, await PendingCountAsync("MissingClockOut", "sched-old-open"));
            Assert.Equal(0, await PendingCountAsync("Punch", "old-open-in"));
            Assert.Equal(approvalCount, await _db.Queryable<AttendanceApproval>().CountAsync());

            // 起算日当天的班照常生成。
            await SeedScheduleAsync("sched-start-day", "BRI", "staff-user", ReviewStartDate, "Active",
                new TimeSpan(6, 0, 0), new TimeSpan(8, 0, 0));
            await RunEveryReviewGeneratorAsync();
            Assert.Equal(1, await PendingCountAsync(AttendanceReactService.NoShowSourceType, "sched-start-day"));
        }

        [Fact]
        public async Task 清除起算日_之前的缺勤在下次对账重新生成_再设时沿用同一行并重新取消()
        {
            await SeedNoShowStoreAsync();
            await SeedScheduleAsync("sched-old-noshow", "BRI", "staff-user", new DateTime(2026, 11, 20), "Active");
            await RunEveryReviewGeneratorAsync();
            Assert.Equal(1, (await SaveReviewStartAsync(ReviewStartDate, "BRI")).Data!.CancelledCount);

            var cleared = await SaveReviewStartAsync(null, "BRI");

            Assert.True(cleared.Success, $"{cleared.ErrorCode}: {cleared.Message}");
            Assert.Empty(cleared.Data!.Stores);
            Assert.Equal(0, cleared.Data.CancelledCount);
            // 清除只是不再拦：已取消的不会自己恢复，要等对账重新生成。
            Assert.Equal(0, await PendingCountAsync(AttendanceReactService.NoShowSourceType, "sched-old-noshow"));
            await RunEveryReviewGeneratorAsync();
            Assert.Equal(1, await PendingCountAsync(AttendanceReactService.NoShowSourceType, "sched-old-noshow"));

            // 再设一次：一家分店始终只有一行（生产上分店代码有唯一索引），重新生成的那张也被取消。
            var again = await SaveReviewStartAsync(ReviewStartDate.AddDays(1), "BRI");
            Assert.Equal(1, again.Data!.CancelledCount);
            var row = Assert.Single(await _db.Queryable<AttendanceReviewStart>().ToListAsync());
            Assert.Equal((false, ReviewStartDate.AddDays(1)), (row.IsDeleted, row.StartDate));
            Assert.Equal(0, await PendingCountAsync(AttendanceReactService.NoShowSourceType, "sched-old-noshow"));
        }

        [Fact]
        public async Task 起算日之前_下班后才第一次扫码照常收卡_不生成缺勤也不生成打卡异常()
        {
            await SeedReviewStoreAsync();
            await SeedShiftAsync("late", ReviewWeek);
            Assert.True((await SaveReviewStartAsync(ReviewWeek.AddDays(1), "BRI")).Success);

            // 不设起算日时这次扫码会被拒并生成缺勤卡；早于起算日不会有卡可处理，所以不能拦。
            var result = await StaffPunchAsync("ClockIn", At(ReviewWeek, "16:30"));

            Assert.True(result.Success, $"{result.ErrorCode}: {result.Message}");
            Assert.Equal(1, await _db.Queryable<AttendancePunch>().CountAsync());
            Assert.Empty(await _db.Queryable<AttendanceApproval>().ToListAsync());
        }

        [Fact]
        public async Task 起算日接口_只有Admin能改_店长能看到自己分店的_分店必填且必须存在()
        {
            await SeedNoShowStoreAsync();

            var denied = await Manager().SaveReviewStartAsync(new SaveAttendanceReviewStartDto
            {
                StoreCodes = new List<string> { "BRI" },
                StartDate = ReviewStartDate,
            });
            Assert.Equal("ADMIN_REQUIRED", denied.ErrorCode);
            Assert.Equal("STORE_REQUIRED", (await SaveReviewStartAsync(ReviewStartDate, " ")).ErrorCode);
            Assert.Equal("STORE_NOT_FOUND", (await SaveReviewStartAsync(ReviewStartDate, "BRI", "NOPE")).ErrorCode);
            Assert.Empty(await _db.Queryable<AttendanceReviewStart>().ToListAsync());

            Assert.True((await SaveReviewStartAsync(ReviewStartDate, "BRI", "OTHER")).Success);
            var managerView = await Manager().GetReviewStartsAsync();
            Assert.True(managerView.Success);
            Assert.False(managerView.Data!.CanEdit);
            // 店长只管 BRI，看不到别的分店的起算日。
            Assert.Equal("BRI", Assert.Single(managerView.Data.Stores).StoreCode);
            var adminView = await ReviewStartAdmin().GetReviewStartsAsync();
            Assert.True(adminView.Data!.CanEdit);
            Assert.Equal(new[] { "BRI", "OTHER" }, adminView.Data.Stores.Select(item => item.StoreCode).ToArray());

            // 控制器层：查看跟着审核列表的权限，修改要求考勤设置编辑权限。
            string? PolicyOf(string name) => Assert.Single(typeof(ReactAttendanceController).GetMethod(name)!
                .GetCustomAttributes(typeof(AuthorizeAttribute), false).Cast<AuthorizeAttribute>()).Policy;
            Assert.Equal(Permissions.Attendance.Approval.ViewManagedStore, PolicyOf("GetReviewStarts"));
            Assert.Equal(Permissions.Attendance.Settings.Edit, PolicyOf("SaveReviewStart"));
        }
    }
}
