using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using BlazorApp.Api.Features.Chat;
using BlazorApp.Api.Services.Attendance;
using BlazorApp.Api.Services.React;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Xunit;

namespace BlazorApp.Api.Tests
{
    /// <summary>
    /// 打卡卡片带的「当天全部打卡」：怎么分段、怎么上色、哪些卡不算；以及没发出去的怎么补报。
    /// 店、排班和时间沿用 ChatPunchCardTests：BRI 店 UTC+10，2026-05-18 09:00–17:00。
    /// </summary>
    public sealed partial class AttendanceReactServiceTests
    {
        private static readonly AttendanceTimingRules DayRules = new(10, 10, 15, 15, 15);

        private static AttendancePunch Scan(string? scheduleGuid, string type, string time, string source = "PosQr")
        {
            var punch = CreateStoredPunchForSchedule(Guid.NewGuid().ToString(), "x", "BRI", "staff-user", type, CardDate.Add(TimeSpan.Parse(time)));
            (punch.ScheduleGuid, punch.Source) = (scheduleGuid, source);
            return punch;
        }

        private static AttendanceSchedule Shift(string guid, string start, string end)
        {
            var schedule = NoShowSchedule(CardDate, start, end);
            schedule.ScheduleGuid = guid;
            return schedule;
        }

        /// <summary>写成一行好比对：「09:00-17:00 08:55/on_time>16:00/early」；没有排班写「-」，没扫的写「?」。</summary>
        private static string Shifts(string now, AttendanceSchedule[] schedules, params AttendancePunch[] punches) =>
            Write(AttendanceReactService.BuildPunchShifts(schedules, punches, DayRules, CardDate.Add(TimeSpan.Parse(now))));

        private static string Write(IEnumerable<ChatPunchShift> shifts) => string.Join(" | ", shifts.Select(shift => string.Join(' ', new[]
        {
            shift.RosterStart == null ? "-" : $"{shift.RosterStart}-{shift.RosterEnd}",
        }.Concat(shift.Segments.Select(item => $"{End(item.In, item.InTone)}>{End(item.Out, item.OutTone)}")))));

        private static string End(string? time, string? tone) => time == null ? "?" : $"{time}/{tone}";

        [Theory]
        [InlineData("08:55", "17:30", "08:55/on_time>17:30/on_time")]
        [InlineData("09:10", "16:50", "09:10/on_time>16:50/on_time")] // 10 分钟以内照旧算正常
        [InlineData("09:12", "16:49", "09:12/late>16:49/early")]
        [InlineData("09:15", "12:00", "09:15/very_late>12:00/early")]
        public void 当天打卡_一上一下(string clockIn, string clockOut, string expected) =>
            Assert.Equal($"09:00-17:00 {expected}", Shifts("18:00", [Shift("a", "09:00", "17:00")], Scan("a", "ClockIn", clockIn), Scan("a", "ClockOut", clockOut)));

        [Fact]
        public void 当天打卡_中途离开回来不算迟到_没有排班全是灰色()
        {
            AttendancePunch[] Punches(string? guid) =>
                [Scan(guid, "ClockIn", "09:00"), Scan(guid, "ClockOut", "12:30"), Scan(guid, "ClockIn", "13:05")];

            Assert.Equal("09:00-17:00 09:00/on_time>12:30/early 13:05/neutral>?", Shifts("14:00", [Shift("a", "09:00", "17:00")], Punches("a")));
            Assert.Equal("- 09:00/neutral>12:30/neutral 13:05/neutral>?", Shifts("14:00", [], Punches(null)));
            Assert.Equal("- 09:00/neutral>12:30/neutral 13:05/neutral>?", Shifts("14:00", [], Punches("已经取消的班")));
        }

        [Fact]
        public void 当天打卡_只认自己扫的_店长补的和自动下班的都留空()
        {
            var schedule = Shift("a", "09:00", "17:00");
            Assert.Equal(
                "09:00-17:00 09:00/on_time>?",
                Shifts("23:59", [schedule], Scan("a", "ClockIn", "09:00"), Scan("a", "ClockOut", "17:00", "ManualAdjustment")));
            Assert.Equal(
                "09:00-17:00 ?>17:05/on_time",
                Shifts("18:00", [schedule], Scan("a", "ClockIn", "09:00", "ManualEntry"), Scan("a", "ClockOut", "17:05")));
        }

        [Fact]
        public void 当天打卡_两个班分两段_后一个班到点没来才写进去()
        {
            AttendanceSchedule[] schedules = [Shift("late", "17:00", "21:00"), Shift("early", "08:00", "12:00")];
            AttendancePunch[] morning = [Scan("early", "ClockIn", "07:58"), Scan("early", "ClockOut", "12:01")];

            Assert.Equal("08:00-12:00 07:58/on_time>12:01/on_time", Shifts("17:14", schedules, morning));
            Assert.Equal("08:00-12:00 07:58/on_time>12:01/on_time | 17:00-21:00", Shifts("17:15", schedules, morning));
            Assert.Equal(
                "08:00-12:00 07:58/on_time>12:01/on_time | 17:00-21:00 16:59/on_time>?",
                Shifts("17:15", schedules, [.. morning, Scan("late", "ClockIn", "16:59")]));
        }

        [Fact]
        public void 当天打卡_两个班连着上只打一次_后一个班不算没来()
        {
            AttendanceSchedule[] schedules = [Shift("a", "09:00", "12:00"), Shift("b", "12:00", "17:00")];

            Assert.Equal("09:00-12:00 09:00/on_time>?", Shifts("12:20", schedules, Scan("a", "ClockIn", "09:00")));
            Assert.Equal(
                "09:00-12:00 09:00/on_time>17:00/on_time",
                Shifts("18:00", schedules, Scan("a", "ClockIn", "09:00"), Scan("a", "ClockOut", "17:00")));
        }

        [Fact]
        public void 当天打卡_整班没来下班后才扫_分两段_班没结束就扫的不算没来()
        {
            AttendanceSchedule[] schedules = [Shift("a", "09:00", "17:00")];

            Assert.Equal("09:00-17:00", Shifts("09:15", schedules));
            Assert.Equal("09:00-17:00 | - 17:30/neutral>?", Shifts("17:31", schedules, Scan(null, "ClockIn", "17:30")));
            Assert.Equal("- 09:30/neutral>?", Shifts("10:00", schedules, Scan(null, "ClockIn", "09:30")));
        }

        [Fact]
        public async Task 填当天内容_打完卡再读_带用餐_两家店各是各的()
        {
            await SeedStoreScopeAsync();
            await SeedScheduleAsync();
            var probe = UseChatPunchCardProbe();
            var service = CreateService("staff-user", "staff", "StoreStaff");
            var request = new AttendanceMealBreakRequestDto { StoreCode = "BRI" };
            Assert.True((await service.PunchAsync(CreatePunchRequest("ClockIn", MealClockInUtc))).Success);
            _timeProvider.SetUtcNow(DateTime.Parse(MealBreakStartUtc).ToUniversalTime());
            Assert.True((await service.StartMyMealBreakAsync(request)).Success);
            await _db.Insertable(CreateStoredPunchForSchedule("other-store", "x", "SYD", "staff-user", "ClockIn", CardDate.AddHours(7))).ExecuteCommandAsync();

            var first = await service.AttachPunchDayAsync(probe.Cards[0]);

            Assert.Equal(probe.Cards[0], first! with { Day = null });
            Assert.Equal(("bri|staff-user|2026-05-18", "2026-05-18", 600), (first.Day!.Key, first.Day.WorkDate, first.Day.UtcOffsetMinutes));
            Assert.StartsWith("09:00-17:00 ", Write(first.Day.Shifts));
            Assert.Equal([new ChatPunchMeal("13:00", null)], first.Day.Meals);

            _timeProvider.SetUtcNow(DateTime.Parse(MealBreakEndUtc).ToUniversalTime());
            Assert.True((await service.EndMyMealBreakAsync(request)).Success);
            // 早上那张现在才发：带的也是现在的内容。
            Assert.Equal([new ChatPunchMeal("13:00", "13:30")], (await service.AttachPunchDayAsync(probe.Cards[0]))!.Day!.Meals);
        }

        [Fact]
        public async Task 填当天内容_未打卡_排队时打了卡或者请了假就不发()
        {
            var probe = await SeedNotClockedInAsync();
            SetStoreLocalNow(CardDate.Add(new TimeSpan(9, 15, 0)));
            Assert.Equal(1, await Manager().SendNotClockedInCardsAsync());
            var card = Assert.Single(probe.Cards);

            Assert.Equal("09:00-17:00", Write((await Manager().AttachPunchDayAsync(card))!.Day!.Shifts));

            await _db.Insertable(Scan("schedule-1", "ClockIn", "09:16")).ExecuteCommandAsync();
            Assert.Null(await Manager().AttachPunchDayAsync(card));

            await _db.Deleteable<AttendancePunch>().Where(item => item.ScheduleGuid == "schedule-1").ExecuteCommandAsync();
            await _db.Insertable(new AttendanceLeaveRequest
            {
                LeaveGuid = "leave", UserGuid = "staff-user", StoreCode = "BRI", LeaveType = "PaidAnnual",
                StartDate = CardDate, EndDate = CardDate, Status = "Approved", CreatedAt = CardDate,
            }).ExecuteCommandAsync();
            Assert.Null(await Manager().AttachPunchDayAsync(card));
        }

        [Fact]
        public async Task 填当天内容_没有扫码记录可写时_照旧单独一张()
        {
            await SeedStoreScopeAsync();
            SetStoreLocalNow(CardDate.AddHours(9));
            var card = new ChatPunchCard("meal-start:x", "BRI", "staff-user", "Staff", "meal_started", Time: "09:00", WorkDate: CardDate);

            Assert.Equal(card, await CreateService("staff-user", "staff", "StoreStaff").AttachPunchDayAsync(card));
        }

        private static UpdateAttendanceScheduleDto NewTimes(string start, string end, DateTime? workDate = null) =>
            new() { WorkDate = workDate ?? CardDate, StartTime = TimeSpan.Parse(start), EndTime = TimeSpan.Parse(end) };

        [Fact]
        public async Task 改排班_打过卡的换成新的排班时间_颜色按新排班重算()
        {
            await SeedStoreScopeAsync();
            await SeedScheduleAsync();
            await _db.Insertable(Scan("schedule-1", "ClockIn", "09:12")).ExecuteCommandAsync();
            SetStoreLocalNow(CardDate.Add(new TimeSpan(9, 14, 0)));
            var probe = UseChatPunchCardProbe();
            var admin = CreateService("admin-user", "admin", "Admin");

            var updated = await admin.UpdateScheduleAsync("schedule-1", NewTimes("09:10", "19:00"));

            Assert.True(updated.Success, $"{updated.ErrorCode}: {updated.Message}");
            var card = Assert.Single(probe.Cards);
            Assert.Equal(ChatPunchCard.ForDayUpdate("BRI", "staff-user", CardDate), card);
            var day = (await admin.AttachPunchDayAsync(card))!.Day!;
            Assert.Equal(("bri|staff-user|2026-05-18", "09:10-19:00 09:12/on_time>?"), (day.Key, Write(day.Shifts)));
        }

        [Fact]
        public async Task 改排班_未打卡之后把上班时间改晚_当天内容变空_排着队的未打卡也不发了()
        {
            var probe = await SeedNotClockedInAsync();
            SetStoreLocalNow(CardDate.Add(new TimeSpan(9, 20, 0)));
            Assert.Equal(1, await Manager().SendNotClockedInCardsAsync());
            var notClockedIn = Assert.Single(probe.Cards);
            probe.Cards.Clear();
            var admin = CreateService("admin-user", "admin", "Admin");

            Assert.True((await admin.UpdateScheduleAsync("schedule-1", NewTimes("12:00", "17:00"))).Success);

            Assert.Empty((await admin.AttachPunchDayAsync(Assert.Single(probe.Cards)))!.Day!.Shifts);
            Assert.Null(await admin.AttachPunchDayAsync(notClockedIn));

            // 到了新的时间还没来，照样再报。
            SetStoreLocalNow(CardDate.Add(new TimeSpan(12, 20, 0)));
            Assert.Equal("12:00-17:00", Write((await admin.AttachPunchDayAsync(notClockedIn))!.Day!.Shifts));
        }

        [Fact]
        public async Task 改排班_挪到别的天两天都换_删除_找回_发布也换_以后的日子和没改成的不管()
        {
            await SeedStoreScopeAsync();
            await SeedScheduleAsync();
            await _db.Insertable(Scan("schedule-1", "ClockIn", "09:00")).ExecuteCommandAsync();
            SetStoreLocalNow(CardDate.AddDays(1).AddHours(12));
            var probe = UseChatPunchCardProbe();
            var admin = CreateService("admin-user", "admin", "Admin");

            Assert.True((await admin.UpdateScheduleAsync("schedule-1", NewTimes("09:00", "17:00", CardDate.AddDays(1)))).Success);
            Assert.Equal([CardDate, CardDate.AddDays(1)], TakeDays());
            Assert.True((await admin.DeleteScheduleAsync("schedule-1")).Success);
            Assert.Equal([CardDate.AddDays(1)], TakeDays());
            Assert.True((await admin.RestoreScheduleAsync("schedule-1")).Success);
            Assert.Equal([CardDate.AddDays(1)], TakeDays());

            await SeedScheduleAsync("draft-past", "BRI", "staff-user", CardDate, "Draft");
            await SeedScheduleAsync("draft-future", "BRI", "staff-user", CardDate.AddDays(4), "Draft");
            var publish = new PublishAttendanceWeekDto { StoreCode = "BRI", WeekStartDate = CardDate };
            Assert.True((await admin.PublishWeekAsync(publish)).Success);
            Assert.Equal([CardDate, CardDate.AddDays(1)], TakeDays().Order());
            Assert.True((await admin.PublishWeekAsync(publish)).Success);
            Assert.Empty(TakeDays());

            Assert.True((await admin.UpdateScheduleAsync("draft-future", NewTimes("10:00", "17:00", CardDate.AddDays(4)))).Success);
            Assert.False((await CreateService("staff-user", "staff", "StoreStaff").DeleteScheduleAsync("schedule-1")).Success);
            // 当前登录的人是全局的，上一行换成了店员，要重新换回管理员。
            admin = CreateService("admin-user", "admin", "Admin");
            probe.IsEnabled = false;
            Assert.True((await admin.DeleteScheduleAsync("schedule-1")).Success);
            Assert.Empty(TakeDays());

            List<DateTime> TakeDays()
            {
                Assert.All(probe.Cards, item => Assert.Equal(("BRI", "staff-user", true), (item.StoreCode, item.UserGuid, item.IsDayUpdate)));
                var days = probe.Cards.Select(item => item.WorkDate).ToList();
                probe.Cards.Clear();
                return days;
            }
        }

        [Fact]
        public async Task 补报_最近30分钟的按先后再报一遍_编号和第一次一样()
        {
            await SeedStoreScopeAsync();
            await SeedScheduleAsync();
            var probe = UseChatPunchCardProbe();
            var service = CreateService("staff-user", "staff", "StoreStaff");
            var request = new AttendanceMealBreakRequestDto { StoreCode = "BRI" };
            Assert.True((await service.PunchAsync(CreatePunchRequest("ClockIn", MealClockInUtc))).Success);
            _timeProvider.SetUtcNow(DateTime.Parse(MealBreakStartUtc).ToUniversalTime());
            Assert.True((await service.StartMyMealBreakAsync(request)).Success);
            _timeProvider.SetUtcNow(DateTime.Parse(MealBreakEndUtc).ToUniversalTime());
            Assert.True((await service.EndMyMealBreakAsync(request)).Success);
            await _db.Insertable(Scan("schedule-1", "ClockIn", "13:20", "ManualEntry")).ExecuteCommandAsync();
            var original = probe.Cards.ToList();
            Assert.Equal(3, original.Count);

            // 早上的上班卡超过 30 分钟，店长补的不算：只剩用餐开始和结束。
            probe.Cards.Clear();
            Assert.Equal(2, await service.ResendRecentPunchCardsAsync());
            Assert.Equal(original.Skip(1), probe.Cards);

            probe.IsEnabled = false;
            Assert.Equal(0, await service.ResendRecentPunchCardsAsync());
        }

        [Fact]
        public async Task 补报_上班卡颜色和当时一样_回来的那次不算迟到()
        {
            await SeedStoreScopeAsync();
            await SeedScheduleAsync();
            await _db.Insertable(new[]
            {
                Scan("schedule-1", "ClockIn", "09:00"), Scan("schedule-1", "ClockOut", "11:50"), Scan("schedule-1", "ClockIn", "12:05"),
            }).ExecuteCommandAsync();
            var probe = UseChatPunchCardProbe();
            SetStoreLocalNow(CardDate.Add(new TimeSpan(12, 10, 0)));

            Assert.Equal(2, await Manager().ResendRecentPunchCardsAsync());

            Assert.Equal(
                [("clock_out", "11:50", "neutral", "09:00"), ("clock_in", "12:05", "neutral", "09:00")],
                probe.Cards.Select(item => (item.Event, item.Time, item.Tone, item.RosterStart)));
        }

        [Fact]
        public async Task 补报_打下班卡时顺带结束的用餐_当时没单独发_也不补()
        {
            await SeedStoreScopeAsync();
            await SeedScheduleAsync();
            var out1 = Scan("schedule-1", "ClockOut", "17:00");
            await _db.Insertable(new[] { Scan("schedule-1", "ClockIn", "09:00"), out1 }).ExecuteCommandAsync();
            await _db.Insertable(new AttendanceMealBreak
            {
                UserGuid = "staff-user", StoreCode = "BRI", WorkDate = CardDate, ScheduleGuid = "schedule-1",
                StartUtc = out1.PunchTimeUtc.AddHours(-1), EndUtc = out1.PunchTimeUtc, CreatedAtUtc = out1.PunchTimeUtc.AddHours(-1),
            }).ExecuteCommandAsync();
            var probe = UseChatPunchCardProbe();
            SetStoreLocalNow(CardDate.Add(new TimeSpan(17, 5, 0)));

            Assert.Equal(1, await Manager().ResendRecentPunchCardsAsync());
            Assert.Equal("clock_out", Assert.Single(probe.Cards).Event);
        }
    }
}
