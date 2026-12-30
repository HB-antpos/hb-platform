using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using BlazorApp.Api.Features.Chat;
using BlazorApp.Api.Services.Attendance;
using BlazorApp.Api.Services.React;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests
{
    /// <summary>
    /// 打卡后发到门店群的卡片：什么时候发、内容和颜色对不对、什么时候不能发。
    /// BRI 店为 UTC+10，默认排班 2026-05-18 09:00–17:00。
    /// </summary>
    public sealed partial class AttendanceReactServiceTests
    {
        private static readonly DateTime CardDate = new(2026, 5, 18);

        // 默认 null：等价于没接群聊服务。
        private IChatPunchCardSender? _chatPunchCardSender;

        // ---------------- 颜色 ----------------

        [Theory]
        // 迟到宽限 5、严重迟到 15、早退宽限 5。
        [InlineData("ClockIn", "08:40", true, "on_time")]
        [InlineData("ClockIn", "09:05", true, "on_time")]
        [InlineData("ClockIn", "09:06", true, "late")]
        [InlineData("ClockIn", "09:14", true, "late")]
        [InlineData("ClockIn", "09:15", true, "very_late")]
        [InlineData("ClockIn", "11:00", true, "very_late")]
        [InlineData("ClockIn", "13:00", false, "neutral")] // 离店后回来
        [InlineData("ClockOut", "12:30", false, "neutral")] // 没到点，分不清离店还是早退
        [InlineData("ClockOut", "16:54", false, "neutral")]
        [InlineData("ClockOut", "16:55", false, "on_time")]
        [InlineData("ClockOut", "18:20", false, "on_time")]
        public void 卡片颜色_早到准时晚走绿_迟到橘_严重迟到红_其余灰(string type, string time, bool first, string expected)
        {
            var schedule = NoShowSchedule(CardDate, "09:00", "17:00");
            var rules = new AttendanceTimingRules(5, 5, 15, 15, 15);

            Assert.Equal(expected, AttendanceReactService.ResolvePunchCardTone(schedule, type, TimeSpan.Parse(time), rules, first));
            Assert.Equal("neutral", AttendanceReactService.ResolvePunchCardTone(null, type, TimeSpan.Parse(time), rules, first));
        }

        [Fact]
        public void 卡片颜色_宽限设得比严重迟到还长时_宽限内仍算准时()
        {
            var schedule = NoShowSchedule(CardDate, "09:00", "17:00");
            var rules = new AttendanceTimingRules(20, 5, 15, 15, 10);

            string Tone(string time) => AttendanceReactService.ResolvePunchCardTone(schedule, "ClockIn", TimeSpan.Parse(time), rules, true);
            Assert.Equal(("on_time", "very_late"), (Tone("09:20"), Tone("09:21")));
        }

        // ---------------- 扫码打卡 ----------------

        [Fact]
        public async Task 扫码打卡_上班下班各发一张_带排班时间_按本店严重迟到规则上色()
        {
            await SeedStoreScopeAsync();
            await SeedScheduleAsync();
            await InsertTimingRuleAsync("BRI", CardDate, severe: 10);
            var probe = UseChatPunchCardProbe();
            var service = CreateService("staff-user", "staff", "StoreStaff");

            Assert.False((await service.PunchAsync(new AttendancePunchRequestDto())).Success);
            Assert.Empty(probe.Cards);
            Assert.True((await service.PunchAsync(CreatePunchRequest("ClockIn", "2026-05-17T23:10:00Z"))).Success);
            Assert.True((await service.PunchAsync(CreatePunchRequest("ClockOut", "2026-05-18T07:22:00Z"))).Success);

            var punches = await _db.Queryable<AttendancePunch>().OrderBy(item => item.PunchTimeUtc).ToListAsync();
            var name = await ChatNameAsync("staff-user");
            Assert.Equal(
                [
                    new ChatPunchCard($"punch:{punches[0].PunchGuid}", "BRI", "staff-user", name, "clock_in", "very_late", "09:10", null, "09:00", "17:00", CardDate),
                    new ChatPunchCard($"punch:{punches[1].PunchGuid}", "BRI", "staff-user", name, "clock_out", "on_time", "17:22", null, "09:00", "17:00", CardDate),
                ],
                probe.Cards);
        }

        [Fact]
        public async Task 扫码打卡_没排班_灰色且不带排班时间()
        {
            await SeedStoreScopeAsync();
            var probe = UseChatPunchCardProbe();

            var punched = await CreateService("staff-user", "staff", "StoreStaff").PunchAsync(CreatePunchRequest("ClockIn", "2026-05-17T23:30:00Z"));

            Assert.True(punched.Success, punched.Message);
            var card = Assert.Single(probe.Cards);
            Assert.Equal(("clock_in", "neutral", "09:30"), (card.Event, card.Tone, card.Time));
            Assert.Null(card.RosterStart);
            Assert.Null(card.RosterEnd);
        }

        [Fact]
        public async Task 次日凌晨收尾_手动补录_都不发卡片()
        {
            await SeedPayrollStoreAsync();
            var probe = UseChatPunchCardProbe();
            Assert.True((await SaveManualEntryAsync(Manager(), ManualEntryRequest())).Success);

            await SeedScheduleAsync("card-auto", "BRI", "staff-user", CardDate, "Active");
            await _db.Insertable(CreateStoredPunchForSchedule("card-auto-in", "card-auto", "BRI", "staff-user", "ClockIn", CardDate.AddHours(9))).ExecuteCommandAsync();
            SetStoreLocalNow(CardDate.AddDays(1).AddMinutes(30));
            Assert.Equal(1, await Manager().RunDayCloseReconcileAsync());

            Assert.Empty(probe.Cards);
        }

        // ---------------- 用餐 ----------------

        [Fact]
        public async Task 用餐_开始发一张_重复点不再发_结束补一张带起止时间()
        {
            await SeedStoreScopeAsync();
            await SeedScheduleAsync();
            var service = CreateService("staff-user", "staff", "StoreStaff");
            Assert.True((await service.PunchAsync(CreatePunchRequest("ClockIn", MealClockInUtc))).Success);
            var probe = UseChatPunchCardProbe();
            service = CreateService("staff-user", "staff", "StoreStaff");
            var request = new AttendanceMealBreakRequestDto { StoreCode = "BRI" };

            _timeProvider.SetUtcNow(DateTime.Parse(MealBreakStartUtc).ToUniversalTime());
            Assert.True((await service.StartMyMealBreakAsync(request)).Success);
            Assert.True((await service.StartMyMealBreakAsync(request)).Success);
            _timeProvider.SetUtcNow(DateTime.Parse(MealBreakEndUtc).ToUniversalTime());
            Assert.True((await service.EndMyMealBreakAsync(request)).Success);

            var guid = (await _db.Queryable<AttendanceMealBreak>().SingleAsync()).BreakGuid;
            var name = await ChatNameAsync("staff-user");
            Assert.Equal(
                [
                    new ChatPunchCard($"meal-start:{guid}", "BRI", "staff-user", name, "meal_started", Time: "13:00", WorkDate: CardDate),
                    new ChatPunchCard($"meal-end:{guid}", "BRI", "staff-user", name, "meal_ended", Time: "13:00", EndTime: "13:30", WorkDate: CardDate),
                ],
                probe.Cards);
        }

        [Fact]
        public async Task 用餐_昨天忘记结束今天才点_不发()
        {
            await SeedStoreScopeAsync();
            await _db.Insertable(new AttendanceMealBreak
            {
                UserGuid = "staff-user", StoreCode = "BRI", WorkDate = CardDate.AddDays(-1),
                StartUtc = CardDate.AddDays(-1).AddHours(3), CreatedAtUtc = CardDate.AddDays(-1).AddHours(3),
            }).ExecuteCommandAsync();
            SetStoreLocalNow(CardDate.AddHours(9));
            var probe = UseChatPunchCardProbe();

            var ended = await CreateService("staff-user", "staff", "StoreStaff").EndMyMealBreakAsync(new AttendanceMealBreakRequestDto { StoreCode = "BRI" });

            Assert.True(ended.Success, ended.Message);
            Assert.Empty(probe.Cards);
        }

        // ---------------- 未打卡 ----------------

        [Theory]
        [InlineData(5, 15, "09:14", false)]
        [InlineData(5, 15, "09:15", true)]
        [InlineData(5, 15, "09:44", true)]
        [InlineData(5, 15, "09:45", false)] // 过了 30 分钟不再发
        [InlineData(5, 40, "09:39", false)]
        [InlineData(5, 40, "09:40", true)]
        [InlineData(20, 15, "09:19", false)] // 迟到宽限更长时按宽限
        [InlineData(20, 15, "09:20", true)]
        public void 未打卡到点判断_满严重迟到分钟后30分钟以内(int lateGrace, int severe, string now, bool expected) =>
            Assert.Equal(expected, AttendanceReactService.IsNotClockedInDue(
                NoShowSchedule(CardDate, "09:00", "17:00"),
                new AttendanceTimingRules(lateGrace, 5, 15, 15, severe),
                CardDate.Add(TimeSpan.Parse(now))));

        [Fact]
        public void 未打卡到点判断_班已经结束不再发()
        {
            var schedule = NoShowSchedule(CardDate, "09:00", "09:20");
            var rules = new AttendanceTimingRules(5, 5, 15, 15, 15);
            Assert.True(AttendanceReactService.IsNotClockedInDue(schedule, rules, CardDate.Add(new TimeSpan(9, 19, 0))));
            Assert.False(AttendanceReactService.IsNotClockedInDue(schedule, rules, CardDate.Add(new TimeSpan(9, 20, 0))));
        }

        [Fact]
        public async Task 未打卡_到点发一张带排班时间_同一个班每次都用同一个编号()
        {
            var probe = await SeedNotClockedInAsync();

            SetStoreLocalNow(CardDate.Add(new TimeSpan(9, 14, 0)));
            Assert.Equal(0, await Manager().SendNotClockedInCardsAsync());
            SetStoreLocalNow(CardDate.Add(new TimeSpan(9, 15, 0)));
            Assert.Equal(1, await Manager().SendNotClockedInCardsAsync());
            Assert.Equal(1, await Manager().SendNotClockedInCardsAsync());

            var expected = new ChatPunchCard(
                "not-clocked-in:schedule-1", "BRI", "staff-user", await ChatNameAsync("staff-user"), "not_clocked_in",
                RosterStart: "09:00", RosterEnd: "17:00", WorkDate: CardDate);
            Assert.Equal([expected, expected], probe.Cards);
        }

        [Theory]
        [InlineData("已打这个班的上班卡")]
        [InlineData("有还没挂上排班的卡")]
        [InlineData("上一个班还没下班")]
        [InlineData("请假待审")]
        [InlineData("排班已取消")]
        [InlineData("账号已停用")]
        [InlineData("这家店最近没人扫码打卡")]
        [InlineData("开关没开")]
        public async Task 未打卡_这些情况不发(string reason)
        {
            var probe = await SeedNotClockedInAsync();
            switch (reason)
            {
                case "已打这个班的上班卡":
                    await _db.Insertable(CreateStoredPunchForSchedule("p", "schedule-1", "BRI", "staff-user", "ClockIn", CardDate.AddHours(9))).ExecuteCommandAsync();
                    break;
                case "有还没挂上排班的卡":
                    var loose = CreateStoredPunchForSchedule("p", "x", "BRI", "staff-user", "ClockIn", CardDate.AddHours(8));
                    loose.ScheduleGuid = null;
                    await _db.Insertable(loose).ExecuteCommandAsync();
                    break;
                case "上一个班还没下班":
                    await _db.Insertable(CreateStoredPunchForSchedule("p", "early-shift", "BRI", "staff-user", "ClockIn", CardDate.AddHours(6))).ExecuteCommandAsync();
                    break;
                case "请假待审":
                    await _db.Insertable(new AttendanceLeaveRequest
                    {
                        LeaveGuid = "leave", UserGuid = "staff-user", StoreCode = "BRI", LeaveType = "PaidAnnual",
                        StartDate = CardDate, EndDate = CardDate, Status = "Pending", CreatedAt = CardDate,
                    }).ExecuteCommandAsync();
                    break;
                case "排班已取消":
                    await _db.Updateable<AttendanceSchedule>().SetColumns(item => item.Status == "Cancelled").Where(item => item.ScheduleGuid == "schedule-1").ExecuteCommandAsync();
                    break;
                case "账号已停用":
                    await _db.Updateable<User>().SetColumns(item => item.IsActive == false).Where(item => item.UserGUID == "staff-user").ExecuteCommandAsync();
                    break;
                case "这家店最近没人扫码打卡":
                    await _db.Deleteable<AttendancePunch>().Where(item => item.PunchGuid == "app-punch").ExecuteCommandAsync();
                    break;
                case "开关没开":
                    probe.IsEnabled = false;
                    break;
            }
            SetStoreLocalNow(CardDate.Add(new TimeSpan(9, 20, 0)));

            Assert.Equal(0, await Manager().SendNotClockedInCardsAsync());

            Assert.Empty(probe.Cards);
        }

        [Fact]
        public async Task 未打卡_上一个班已经下班_下一个班没来照样发()
        {
            var probe = await SeedNotClockedInAsync();
            await _db.Insertable(new[]
            {
                CreateStoredPunchForSchedule("early-in", "early-shift", "BRI", "staff-user", "ClockIn", CardDate.AddHours(6)),
                CreateStoredPunchForSchedule("early-out", "early-shift", "BRI", "staff-user", "ClockOut", CardDate.AddHours(8)),
            }).ExecuteCommandAsync();
            SetStoreLocalNow(CardDate.Add(new TimeSpan(9, 20, 0)));

            Assert.Equal(1, await Manager().SendNotClockedInCardsAsync());
            Assert.Equal("not-clocked-in:schedule-1", Assert.Single(probe.Cards).Key);
        }

        /// <summary>staff-user 今天 09:00–17:00 有班；这家店昨天有别人扫码打过卡，算在用 App 打卡。</summary>
        private async Task<ChatPunchCardProbe> SeedNotClockedInAsync()
        {
            await SeedPayrollStoreAsync();
            await SeedScheduleAsync();
            var appPunch = CreateStoredPunchForSchedule("app-punch", "other-shift", "BRI", "manager-user", "ClockIn", CardDate.AddDays(-1).AddHours(9));
            appPunch.Source = "PosQr";
            await _db.Insertable(appPunch).ExecuteCommandAsync();
            return UseChatPunchCardProbe();
        }

        private async Task<string> ChatNameAsync(string userGuid)
        {
            var user = await _db.Queryable<User>().FirstAsync(item => item.UserGUID == userGuid);
            return PersonNameFormatter.ChatName(user.Nickname, user.GivenName, user.FamilyName, user.FullName, user.Username);
        }

        private ChatPunchCardProbe UseChatPunchCardProbe()
        {
            var probe = new ChatPunchCardProbe(_db);
            _chatPunchCardSender = probe;
            return probe;
        }

        private sealed class ChatPunchCardProbe(ISqlSugarClient db) : IChatPunchCardSender
        {
            public bool IsEnabled { get; set; } = true;

            public List<ChatPunchCard> Cards { get; } = [];

            public bool TakeResendRequest() => false;

            public void RequestResend()
            {
            }

            public void Send(ChatPunchCard card)
            {
                Assert.False(db.Ado.IsAnyTran(), "卡片必须在事务提交之后发出：事务回滚了群里却已经显示，就是假消息");
                Cards.Add(card);
            }
        }
    }
}
