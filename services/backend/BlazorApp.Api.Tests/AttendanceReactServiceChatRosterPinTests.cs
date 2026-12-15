using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using BlazorApp.Api.Features.Chat;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests
{
    /// <summary>
    /// 排班同步到群聊门店群顶上那一行：一周的内容读得对不对、什么时候说「可能变了」。
    /// BRI 店 5 月是 UTC+10；默认排班 09:00–17:00。
    /// </summary>
    public sealed partial class AttendanceReactServiceTests
    {
        private static readonly DateTime RosterWeek = new(2026, 5, 18);

        // 默认 null：等价于没接群聊服务。
        private IChatRosterPinSender? _chatRosterPinSender;

        [Fact]
        public async Task 群聊排班_只含本店这一周已发布的班_请假盖住的不给_整周都请假仍算已发布()
        {
            await SeedStoreScopeAsync();
            _timeProvider.SetUtcNow(new DateTime(2026, 5, 20, 2, 0, 0, DateTimeKind.Utc));
            await SeedScheduleAsync("thu", "BRI", "staff-user", RosterWeek.AddDays(3), "Active", new TimeSpan(9, 0, 0), new TimeSpan(17, 30, 0));
            await SeedScheduleAsync("mon", "BRI", "manager-user", RosterWeek, "Active");
            await SeedScheduleAsync("draft", "BRI", "staff-user", RosterWeek.AddDays(1), "Draft");
            await SeedScheduleAsync("cancelled", "BRI", "staff-user", RosterWeek.AddDays(2), "Cancelled");
            await SeedScheduleAsync("other-store", "OTHER", "staff-user", RosterWeek.AddDays(1), "Active");
            await SeedScheduleAsync("next-week", "BRI", "staff-user", RosterWeek.AddDays(7), "Active");
            var service = CreateService("manager-user", "manager", "StoreManager");

            // 传周中哪一天都按那一周算。
            var week = await service.BuildChatRosterWeekAsync("BRI", RosterWeek.AddDays(2));

            Assert.Equal(("BRI", "2026-05-18", 600, true), (week.StoreCode, week.WeekStart, week.UtcOffsetMinutes, week.Published));
            Assert.Null(week.Actor);
            Assert.Equal(
                [
                    new ChatRosterShift("manager-user", await ChatNameAsync("manager-user"), "2026-05-18", "09:00", "17:00"),
                    new ChatRosterShift("staff-user", await ChatNameAsync("staff-user"), "2026-05-21", "09:00", "17:30"),
                ],
                week.Shifts);

            // 已批准的请假：那天的班直接不出现，不写「请假」。待审的请假不算。
            await InsertRosterLeaveAsync("manager-user", RosterWeek, "Approved");
            await InsertRosterLeaveAsync("staff-user", RosterWeek.AddDays(3), "Pending");
            week = await service.BuildChatRosterWeekAsync("BRI", RosterWeek);
            Assert.Equal(["staff-user"], week.Shifts.Select(shift => shift.UserGuid));

            // 整周的人都请假：内容是空的，但不能说成「店长没发布」。
            await InsertRosterLeaveAsync("staff-user", RosterWeek.AddDays(3), "Approved");
            week = await service.BuildChatRosterWeekAsync("BRI", RosterWeek);
            Assert.Equal((true, 0), (week.Published, week.Shifts.Count));

            // 只有草稿的一周：没发布。
            await SeedScheduleAsync("draft-later", "BRI", "staff-user", RosterWeek.AddDays(14), "Draft");
            week = await service.BuildChatRosterWeekAsync("BRI", RosterWeek.AddDays(14));
            Assert.Equal((false, 0), (week.Published, week.Shifts.Count));
        }

        [Fact]
        public async Task 群聊排班_对账只发近期用过排班的分店_各发本周和下周_按门店当地日期换周()
        {
            await SeedStoreScopeAsync();
            await SeedScheduleAsync("recent", "BRI", "staff-user", RosterWeek, "Active");
            await SeedScheduleAsync("draft-only", "OTHER", "staff-user", RosterWeek, "Draft");
            var service = CreateService("manager-user", "manager", "StoreManager");

            // 周日 13:59 UTC = 布里斯班周日 23:59：还是这一周。
            _timeProvider.SetUtcNow(new DateTime(2026, 5, 24, 13, 59, 0, DateTimeKind.Utc));
            Assert.Equal([("BRI", RosterWeek), ("BRI", RosterWeek.AddDays(7))], await service.ListChatRosterWeeksAsync());

            // 再过一分钟就是当地周一 00:00：换到新的一周。
            _timeProvider.SetUtcNow(new DateTime(2026, 5, 24, 14, 0, 0, DateTimeKind.Utc));
            Assert.Equal([("BRI", RosterWeek.AddDays(7)), ("BRI", RosterWeek.AddDays(14))], await service.ListChatRosterWeeksAsync());

            // 很久没发布过排班的店不再同步，群里那一行过几个小时自己消失。
            _timeProvider.SetUtcNow(new DateTime(2026, 8, 1, 0, 0, 0, DateTimeKind.Utc));
            Assert.Empty(await service.ListChatRosterWeeksAsync());
        }

        [Fact]
        public async Task 群聊排班_发布_修改_删除后各说一声_带是谁改的_挪到别的周两周都说()
        {
            await SeedStoreScopeAsync();
            await SeedScheduleAsync("schedule-1", "BRI", "staff-user", RosterWeek, "Draft");
            var probe = UseChatRosterPinProbe();
            var service = CreateService("admin-user", "admin", "Admin");
            await _db.Insertable(new User { UserGUID = "admin-user", Username = "admin", FullName = " Ada Admin " }).ExecuteCommandAsync();
            var actor = new ChatRosterActor("admin-user", "Ada Admin");

            var published = await service.PublishWeekAsync(new PublishAttendanceWeekDto { StoreCode = "BRI", WeekStartDate = RosterWeek });
            Assert.True(published.Success, $"{published.ErrorCode}: {published.Message}");
            Assert.Equal([("BRI", RosterWeek, actor)], probe.Changes);

            probe.Changes.Clear();
            var moved = await service.UpdateScheduleAsync("schedule-1", new UpdateAttendanceScheduleDto
            {
                WorkDate = RosterWeek.AddDays(9), StartTime = new TimeSpan(10, 0, 0), EndTime = new TimeSpan(17, 0, 0),
            });
            Assert.True(moved.Success, $"{moved.ErrorCode}: {moved.Message}");
            Assert.Equal([("BRI", RosterWeek, actor), ("BRI", RosterWeek.AddDays(7), actor)], probe.Changes);

            probe.Changes.Clear();
            var deleted = await service.DeleteScheduleAsync("schedule-1");
            Assert.True(deleted.Success, $"{deleted.ErrorCode}: {deleted.Message}");
            Assert.Equal([("BRI", RosterWeek.AddDays(7), actor)], probe.Changes);

            probe.Changes.Clear();
            var restored = await service.RestoreScheduleAsync("schedule-1");
            Assert.True(restored.Success, $"{restored.ErrorCode}: {restored.Message}");
            Assert.Equal([("BRI", RosterWeek.AddDays(7), actor)], probe.Changes);
        }

        [Fact]
        public async Task 群聊排班_开关没开或没发成功的操作_什么都不说()
        {
            await SeedStoreScopeAsync();
            await SeedScheduleAsync("schedule-1", "BRI", "staff-user", RosterWeek, "Draft");
            var probe = UseChatRosterPinProbe();

            // 没权限管这家店：发布失败，不能说「变了」。
            var denied = await CreateService("staff-user", "staff", "StoreStaff")
                .PublishWeekAsync(new PublishAttendanceWeekDto { StoreCode = "BRI", WeekStartDate = RosterWeek });
            Assert.False(denied.Success);

            probe.IsEnabled = false;
            var published = await CreateService("admin-user", "admin", "Admin")
                .PublishWeekAsync(new PublishAttendanceWeekDto { StoreCode = "BRI", WeekStartDate = RosterWeek });
            Assert.True(published.Success, $"{published.ErrorCode}: {published.Message}");

            Assert.Empty(probe.Changes);
        }

        private Task InsertRosterLeaveAsync(string userGuid, DateTime date, string status) =>
            _db.Insertable(new AttendanceLeaveRequest
            {
                LeaveGuid = Guid.NewGuid().ToString("N"), StoreCode = "BRI", UserGuid = userGuid, LeaveType = "AnnualLeave",
                StartDate = date, EndDate = date, Status = status, CreatedAt = DateTime.UtcNow,
            }).ExecuteCommandAsync();

        private ChatRosterPinProbe UseChatRosterPinProbe()
        {
            var probe = new ChatRosterPinProbe(_db);
            _chatRosterPinSender = probe;
            return probe;
        }

        private sealed class ChatRosterPinProbe(ISqlSugarClient db) : IChatRosterPinSender
        {
            public bool IsEnabled { get; set; } = true;

            public List<(string StoreCode, DateTime WeekStart, ChatRosterActor? Actor)> Changes { get; } = [];

            public bool IsEnabledFor(string? storeCode) => IsEnabled;

            public void NotifyChanged(string storeCode, DateTime weekStart, ChatRosterActor? actor)
            {
                Assert.False(db.Ado.IsAnyTran(), "必须在事务提交之后说：事务回滚了群里却已经更新，就是假排班");
                Changes.Add((storeCode, weekStart, actor));
            }
        }
    }
}
