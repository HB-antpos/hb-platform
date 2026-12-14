using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using BlazorApp.Api.Features.Chat;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests
{
    /// <summary>
    /// 会改变「此刻是否在班」的每一处写打卡，都要在事务提交之后通知群聊服务；没提交成功、还没生效的不通知。
    /// </summary>
    public sealed partial class AttendanceReactServiceTests
    {
        // 默认 null：等价于没接群聊服务。
        private IChatPunchChangeNotifier? _chatPunchChangeNotifier;

        [Fact]
        public async Task 打卡变化通知_扫码打卡成功才通知_被拒绝的不通知()
        {
            await SeedStoreScopeAsync();
            await SeedScheduleAsync();
            var probe = UseChatPunchChangeProbe();
            var service = CreateService("staff-user", "staff", "StoreStaff");

            Assert.False((await service.PunchAsync(new AttendancePunchRequestDto())).Success);
            Assert.Empty(probe.Users);

            var punched = await service.PunchAsync(CreatePunchRequest("ClockIn", "2026-05-17T23:00:00Z"));
            Assert.True(punched.Success, punched.Message);
            Assert.Equal(["staff-user"], probe.Users);
        }

        [Fact]
        public async Task 打卡变化通知_补卡待审不通知_审批通过才通知_驳回不通知()
        {
            await SeedStoreScopeAsync();
            await SeedScheduleAsync();
            var probe = UseChatPunchChangeProbe();
            _timeProvider.SetUtcNow(new DateTime(2026, 5, 18, 8, 0, 0, DateTimeKind.Utc));

            // 当前登录人放在异步上下文里，后建的服务会覆盖先建的：每次都先提交申请，再建店长的服务。
            var first = await SubmitAsync();
            var rejected = await CreateService("manager-user", "manager", "StoreManager").RejectAsync(
                first, new ReviewAttendanceApprovalDto { ReviewRemark = "时间不对" });
            Assert.True(rejected.Success, rejected.Message);
            Assert.Empty(probe.Users);

            var second = await SubmitAsync();
            var approved = await CreateService("manager-user", "manager", "StoreManager").ApproveAsync(
                second, new ReviewAttendanceApprovalDto { ReviewRemark = "同意" });
            Assert.True(approved.Success, approved.Message);
            Assert.Equal(["staff-user"], probe.Users);

            async Task<string> SubmitAsync()
            {
                var created = await SubmitPunchAdjustmentAfterPreviewAsync(
                    CreateService("staff-user", "staff", "StoreStaff"),
                    new CreateAttendancePunchAdjustmentDto
                    {
                        StoreCode = "BRI",
                        ScheduleGuid = "schedule-1",
                        PunchType = "ClockIn",
                        RequestedPunchTimeLocal = new DateTime(2026, 5, 18, 9, 0, 0),
                        Reason = "忘记打卡",
                    });
                Assert.True(created.Success, $"{created.ErrorCode}: {created.Message}");
                return (await _db.Queryable<AttendanceApproval>()
                    .FirstAsync(item => item.SourceType == "PunchAdjustment" && item.ReviewStatus == "Pending")).ApprovalGuid;
            }
        }

        [Fact]
        public async Task 打卡变化通知_店长代改直接生效_通知的是员工不是店长()
        {
            await SeedStoreScopeAsync();
            await SeedScheduleAsync();
            var probe = UseChatPunchChangeProbe();
            _timeProvider.SetUtcNow(new DateTime(2026, 5, 18, 8, 0, 0, DateTimeKind.Utc));
            var service = CreateService("manager-user", "manager", "StoreManager");
            var request = new CreateManagedAttendancePunchAdjustmentDto
            {
                UserGuid = "staff-user",
                StoreCode = "BRI",
                ScheduleGuid = "schedule-1",
                PunchType = "ClockIn",
                RequestedPunchTimeUtc = new DateTimeOffset(2026, 5, 17, 23, 0, 0, TimeSpan.Zero),
                Reason = "员工漏打卡",
            };
            request.PreviewRevision = (await service.PreviewManagedPunchAdjustmentAsync(request)).Data!.PreviewRevision;

            var result = await service.CreateManagedPunchAdjustmentAsync(request);

            Assert.True(result.Success, $"{result.ErrorCode}: {result.Message}");
            Assert.Equal(["staff-user"], probe.Users);
        }

        [Fact]
        public async Task 打卡变化通知_手动补录和撤销补录各通知一次()
        {
            await SeedPayrollStoreAsync();
            var probe = UseChatPunchChangeProbe();

            Assert.True((await SaveManualEntryAsync(Manager(), ManualEntryRequest())).Success);
            Assert.Equal(["staff-user"], probe.Users);

            var revoke = await Manager().RevokeManagedManualEntryAsync(new RevokeAttendanceManualEntryDto
            {
                StoreCode = "BRI", UserGuid = "staff-user", WorkDate = ManualEntryWorkDate,
            });
            Assert.True(revoke.Success, $"{revoke.ErrorCode}: {revoke.Message}");
            Assert.Equal(["staff-user", "staff-user"], probe.Users);
        }

        [Fact]
        public async Task 打卡变化通知_午夜自动下班补了卡才通知()
        {
            await SeedStoreScopeAsync();
            await SeedScheduleAsync();
            await _db.Insertable(CreateStoredPunch("night-in", "ClockIn", ReviewRoundWorkDate.AddHours(9))).ExecuteCommandAsync();
            var probe = UseChatPunchChangeProbe();
            _timeProvider.SetUtcNow(new DateTime(2026, 5, 18, 14, 30, 0, DateTimeKind.Utc));
            var service = CreateService("manager-user", "manager", "StoreManager");

            Assert.Equal(1, await service.RunMidnightAutoClockOutAsync());
            Assert.Equal(0, await service.RunMidnightAutoClockOutAsync());

            Assert.Equal(["staff-user"], probe.Users);
        }

        private ChatPunchChangeProbe UseChatPunchChangeProbe()
        {
            var probe = new ChatPunchChangeProbe(_db);
            _chatPunchChangeNotifier = probe;
            return probe;
        }

        /// <summary>记下通知了谁，并确认通知时事务已经提交：提前通知，群聊服务回来查到的还是旧结果。</summary>
        private sealed class ChatPunchChangeProbe(ISqlSugarClient db) : IChatPunchChangeNotifier
        {
            public List<string?> Users { get; } = [];

            public void NotifyPunchChanged(string? userGuid)
            {
                Assert.False(db.Ado.IsAnyTran(), "打卡变化通知必须在事务提交之后发出");
                Users.Add(userGuid);
            }
        }
    }
}
