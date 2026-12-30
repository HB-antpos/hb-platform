using BlazorApp.Api.Services.React;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Xunit;

namespace BlazorApp.Api.Tests
{
    // 加班由店长主动创建：早到 / 晚走只按排班计工时；创建即生效，按所填时长计薪；每个班次合计最多 4 小时。
    public partial class AttendanceReactServiceTests
    {
        private static readonly DateTime OvertimeDay = new(2026, 10, 14);

        private static async Task<ApiResponse<AttendanceOvertimeRecordDto>> SaveOvertimeAsync(
            AttendanceReactService service, string scheduleGuid, int minutes, string reason = "收货加班", string? replace = null)
        {
            var request = new SaveAttendanceManagerOvertimeDto
            {
                ScheduleGuid = scheduleGuid, Minutes = minutes, Reason = reason, ReplaceApprovalGuid = replace,
            };
            var preview = await service.PreviewManagedOvertimeAsync(request);
            if (!preview.Success)
            {
                return ApiResponse<AttendanceOvertimeRecordDto>.Error(preview.Message, preview.ErrorCode);
            }
            request.PreviewRevision = preview.Data!.PreviewRevision;
            return await service.SaveManagedOvertimeAsync(request);
        }

        private async Task<AttendancePayrollShiftDto> OvertimeShiftAsync(string scheduleGuid) =>
            (await Manager().GetPayrollHoursAsync(PayrollQuery())).Data!.Employees
                .SelectMany(item => item.Days).SelectMany(item => item.Shifts).Single(item => item.ScheduleGuid == scheduleGuid);

        private Task<List<AttendanceApproval>> OvertimeRowsAsync() =>
            _db.Queryable<AttendanceApproval>().Where(item => item.SourceType == "Overtime").OrderBy(item => item.Id).ToListAsync();

        [Fact]
        public async Task 加班_早到晚走不计薪不待审_店长创建后立即按所填时长计薪()
        {
            await SeedPayrollStoreAsync();
            await SeedWorkedScheduleAsync("ot", OvertimeDay, "09:00-17:00", "08:50-17:35");

            var before = await OvertimeShiftAsync("ot");
            Assert.Equal((45, 450, 0), (before.OutsideScheduleMinutes, before.PaidMinutes, before.OvertimeMinutes));
            Assert.Equal((10, 35), (before.EarlyOutsideMinutes, before.LateOutsideMinutes));
            Assert.True(before.SuggestOvertime);
            Assert.True(before.CanCreateOvertime);
            Assert.Empty(await OvertimeRowsAsync());

            var saved = await SaveOvertimeAsync(Manager(), "ot", 37);

            Assert.True(saved.Success, $"{saved.ErrorCode}: {saved.Message}");
            Assert.Equal(("Approved", 37), (saved.Data!.Status, saved.Data.Minutes));
            var row = Assert.Single(await OvertimeRowsAsync());
            Assert.True(row.IsManagerCreated);
            Assert.Equal(("manager-user", "收货加班", false), (row.ReviewerUserGuid, row.ReviewRemark, row.IsSelfReview));
            var after = await OvertimeShiftAsync("ot");
            Assert.Equal((487, 37), (after.PaidMinutes, after.OvertimeMinutes));
            Assert.False(after.SuggestOvertime);
            Assert.Equal("收货加班", Assert.Single(after.Overtimes).Reason);
            // 员工「今日」页口径一致。
            var today = await Staff().GetMyTodayAsync(OvertimeDay, "BRI");
            Assert.Equal(487, Assert.Single(today.Data!.Schedules).PayrollPaidMinutes);
        }

        [Fact]
        public async Task 加班_没有超出排班也能创建_多于打卡只提示_预览与保存一致()
        {
            await SeedPayrollStoreAsync();
            await SeedWorkedScheduleAsync("ot", OvertimeDay, "09:00-17:00", "09:00-17:00");

            var preview = await Manager().PreviewManagedOvertimeAsync(new SaveAttendanceManagerOvertimeDto { ScheduleGuid = "ot", Minutes = 240 });

            Assert.True(preview.Success, preview.Message);
            Assert.True(preview.Data!.ExceedsPunch);
            Assert.False(preview.Data.RequiresApproval);
            Assert.Equal((450, 690, 240), (preview.Data.PaidMinutesBefore, preview.Data.PaidMinutesAfter, preview.Data.MaxMinutes));
            Assert.True((await SaveOvertimeAsync(Manager(), "ot", 240)).Success);
            Assert.Equal(690, (await OvertimeShiftAsync("ot")).PaidMinutes);
        }

        [Theory]
        [InlineData(0)]
        [InlineData(241)]
        public async Task 加班_单条时长超出范围_拒绝(int minutes)
        {
            await SeedPayrollStoreAsync();
            await SeedWorkedScheduleAsync("ot", OvertimeDay, "09:00-17:00", "09:00-17:00");
            Assert.Equal("INVALID_OVERTIME_MINUTES", (await SaveOvertimeAsync(Manager(), "ot", minutes)).ErrorCode);
        }

        [Fact]
        public async Task 加班_同一班次合计不超过240_修改时不重复计自己_旧记录留痕()
        {
            await SeedPayrollStoreAsync();
            await SeedWorkedScheduleAsync("ot", OvertimeDay, "09:00-17:00", "09:00-17:00");
            var first = await SaveOvertimeAsync(Manager(), "ot", 200);
            Assert.Equal("OVERTIME_LIMIT_EXCEEDED", (await SaveOvertimeAsync(Manager(), "ot", 41)).ErrorCode);
            Assert.True((await SaveOvertimeAsync(Manager(), "ot", 40)).Success);

            var changed = await SaveOvertimeAsync(Manager(), "ot", 100, "核对后改少", first.Data!.ApprovalGuid);

            Assert.True(changed.Success, changed.Message);
            Assert.Equal(140, (await OvertimeShiftAsync("ot")).OvertimeMinutes);
            var old = (await OvertimeRowsAsync()).Single(item => item.ApprovalGuid == first.Data.ApprovalGuid);
            Assert.Equal(("Cancelled", 200, "收货加班（已修改为 100 分钟）"), (old.ReviewStatus, old.ApprovedOvertimeMinutes, old.ReviewRemark));
            // 已经改掉的那条不能再改一次。
            Assert.Equal("OVERTIME_NOT_EDITABLE", (await SaveOvertimeAsync(Manager(), "ot", 10, replace: first.Data.ApprovalGuid)).ErrorCode);
        }

        [Fact]
        public async Task 加班_撤销后工时恢复_重复撤销报错()
        {
            await SeedPayrollStoreAsync();
            await SeedWorkedScheduleAsync("ot", OvertimeDay, "09:00-17:00", "09:00-17:30");
            var saved = await SaveOvertimeAsync(Manager(), "ot", 30);
            var request = new RevokeAttendanceManagerOvertimeDto { ApprovalGuid = saved.Data!.ApprovalGuid };

            Assert.True((await Manager().RevokeManagedOvertimeAsync(request)).Success);

            var shift = await OvertimeShiftAsync("ot");
            Assert.Equal((450, true), (shift.PaidMinutes, shift.SuggestOvertime));
            Assert.Equal("OVERTIME_NOT_EDITABLE", (await Manager().RevokeManagedOvertimeAsync(request)).ErrorCode);
        }

        [Fact]
        public async Task 加班_预览后打卡变了_拒绝保存()
        {
            await SeedPayrollStoreAsync();
            await SeedWorkedScheduleAsync("ot", OvertimeDay, "09:00-17:00", "09:00-17:30");
            var request = new SaveAttendanceManagerOvertimeDto { ScheduleGuid = "ot", Minutes = 30, Reason = "收货" };
            request.PreviewRevision = (await Manager().PreviewManagedOvertimeAsync(request)).Data!.PreviewRevision;
            var newOut = OvertimeDay.AddHours(17.25);
            await _db.Updateable<AttendancePunch>()
                .SetColumns(item => item.PunchTimeLocal == newOut)
                .Where(item => item.PunchGuid == "ot-out-0").ExecuteCommandAsync();

            Assert.Equal("OVERTIME_PREVIEW_STALE", (await Manager().SaveManagedOvertimeAsync(request)).ErrorCode);
            Assert.Empty(await OvertimeRowsAsync());
        }

        [Fact]
        public async Task 加班_原因必填_漏下班先补卡_普通员工和别店不能创建()
        {
            await SeedPayrollStoreAsync();
            await SeedWorkedScheduleAsync("ot", OvertimeDay, "09:00-17:00", "09:00-17:30");
            await SeedScheduleAsync("open", "BRI", "staff-user", OvertimeDay.AddDays(1), "Active");
            await _db.Insertable(CreateStoredPunchForSchedule("open-in", "open", "BRI", "staff-user", "ClockIn", OvertimeDay.AddDays(1).AddHours(9))).ExecuteCommandAsync();
            await SeedScheduleAsync("other", "OTHER", "staff-user", OvertimeDay, "Active");

            Assert.Equal("REASON_REQUIRED", (await SaveOvertimeAsync(Manager(), "ot", 30, " ")).ErrorCode);
            Assert.Equal("OVERTIME_SHIFT_INCOMPLETE", (await SaveOvertimeAsync(Manager(), "open", 30)).ErrorCode);
            Assert.False((await SaveOvertimeAsync(Staff(), "ot", 30)).Success);
            Assert.False((await SaveOvertimeAsync(Manager(), "other", 30)).Success);
            Assert.Empty(await OvertimeRowsAsync());
        }

        [Fact]
        public async Task 加班_超出排班不拦提交_提交锁定后不能创建修改撤销()
        {
            await SeedPayrollStoreAsync();
            await SeedWorkedScheduleAsync("ot", OvertimeDay, "09:00-17:00", "09:00-17:30");
            var saved = await SaveOvertimeAsync(Manager(), "ot", 30);
            await _db.Insertable(new AttendancePayPeriod
            {
                PeriodGuid = "locked", StoreCode = "BRI", PeriodStart = PayrollPeriodStart, Weeks = 2, Status = "Submitted",
                CreatedAt = DateTime.UtcNow, UpdatedAt = DateTime.UtcNow,
            }).ExecuteCommandAsync();

            var lockedCode = (await SaveOvertimeAsync(Manager(), "ot", 10)).ErrorCode;
            Assert.Equal("PERIOD_LOCKED", lockedCode);
            Assert.Equal("PERIOD_LOCKED", (await SaveOvertimeAsync(Manager(), "ot", 10, replace: saved.Data!.ApprovalGuid)).ErrorCode);
            Assert.Equal("PERIOD_LOCKED", (await Manager().RevokeManagedOvertimeAsync(new() { ApprovalGuid = saved.Data.ApprovalGuid })).ErrorCode);
            var shifts = await Manager().GetManagedOvertimeShiftsAsync(new() { StoreCode = "BRI", ScheduleGuid = "ot" });
            var shift = Assert.Single(shifts.Data!);
            Assert.True(shift.IsPeriodLocked);
            Assert.False(shift.CanCreateOvertime);
        }

        [Fact]
        public async Task 加班_店长给自己创建_没有本人审核权限进待审_别人批后按申请计薪且原因保留()
        {
            await SeedPayrollStoreAsync();
            await SeedScheduleAsync("mine", "BRI", "manager-user", OvertimeDay, "Active");
            await _db.Insertable(new[]
            {
                CreateStoredPunchForSchedule("mine-in", "mine", "BRI", "manager-user", "ClockIn", OvertimeDay.AddHours(9)),
                CreateStoredPunchForSchedule("mine-out", "mine", "BRI", "manager-user", "ClockOut", OvertimeDay.AddHours(17)),
            }).ExecuteCommandAsync();
            _deniedPermissions.Add(Permissions.Attendance.Approval.ReviewSelf);

            var saved = await SaveOvertimeAsync(Manager(), "mine", 50, "盘点");
            Assert.Equal("Pending", saved.Data!.Status);
            Assert.Equal("OVERTIME_PENDING_EXISTS", (await SaveOvertimeAsync(Manager(), "mine", 5)).ErrorCode);
            Assert.Equal("SELF_REVIEW_FORBIDDEN", (await Manager().ApproveAsync(saved.Data.ApprovalGuid, new())).ErrorCode);
            // 打开审核列表触发对账，待审不能被系统冲掉。
            var pending = await Manager().GetPendingApprovalsAsync(new AttendanceApprovalQueryDto { StoreCode = "BRI" });
            Assert.True(Assert.Single(pending.Data!, item => item.SourceType == "Overtime").IsManagerCreated);

            var approved = await CreateService("admin-user", "admin", "Admin")
                .ApproveAsync(saved.Data.ApprovalGuid, new ReviewAttendanceApprovalDto { ApprovedOvertimeMinutes = 40, ReviewRemark = "少批十分钟" });

            Assert.True(approved.Success, approved.Message);
            var row = Assert.Single(await OvertimeRowsAsync());
            Assert.Equal(("Approved", 40, "盘点（少批十分钟）"), (row.ReviewStatus, row.ApprovedOvertimeMinutes, row.ReviewRemark));
            Assert.Equal(40, (await OvertimeShiftAsync("mine")).OvertimeMinutes);
        }

        [Fact]
        public async Task 加班_有本人审核权限时给自己创建直接生效并标记本人审批()
        {
            await SeedPayrollStoreAsync();
            await SeedScheduleAsync("mine", "BRI", "manager-user", OvertimeDay, "Active");
            await _db.Insertable(new[]
            {
                CreateStoredPunchForSchedule("mine-in", "mine", "BRI", "manager-user", "ClockIn", OvertimeDay.AddHours(9)),
                CreateStoredPunchForSchedule("mine-out", "mine", "BRI", "manager-user", "ClockOut", OvertimeDay.AddHours(17)),
            }).ExecuteCommandAsync();

            Assert.Equal("Approved", (await SaveOvertimeAsync(Manager(), "mine", 50)).Data!.Status);
            Assert.True(Assert.Single(await OvertimeRowsAsync()).IsSelfReview);
        }

        [Fact]
        public async Task 加班_历史批准仍封顶到打卡候选_旧待审在店长创建时取消()
        {
            await SeedPayrollStoreAsync();
            // 打卡只多 20 分钟（候选 15 分钟），历史上批了 60：仍只计 15，旧周期工时不变。
            await SeedWorkedScheduleAsync("ot", OvertimeDay, "09:00-17:00", "09:00-17:20");
            AttendanceApproval Legacy(string guid, string status, int? approved) => new()
            {
                ApprovalGuid = guid, SourceType = "Overtime", SourceGuid = "ot", StoreCode = "BRI", ApplicantUserGuid = "staff-user",
                ReviewStatus = status, CandidateOvertimeMinutes = 60, ApprovedOvertimeMinutes = approved, CreatedAt = DateTime.UtcNow,
            };
            await _db.Insertable(new[] { Legacy("legacy-approved", "Approved", 60), Legacy("legacy-pending", "Pending", null) }).ExecuteCommandAsync();
            Assert.Equal(15, (await OvertimeShiftAsync("ot")).OvertimeMinutes);

            Assert.True((await SaveOvertimeAsync(Manager(), "ot", 30)).Success);

            Assert.Equal(45, (await OvertimeShiftAsync("ot")).OvertimeMinutes);
            var rows = await OvertimeRowsAsync();
            Assert.Equal("Cancelled", rows.Single(item => item.ApprovalGuid == "legacy-pending").ReviewStatus);
            Assert.Equal("Approved", rows.Single(item => item.ApprovalGuid == "legacy-approved").ReviewStatus);
            Assert.Equal("OVERTIME_NOT_EDITABLE", (await Manager().RevokeManagedOvertimeAsync(new() { ApprovalGuid = "legacy-approved" })).ErrorCode);
        }

        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task 加班_撤销补录或删除排班时一并失效(bool deleteSchedule)
        {
            await SeedPayrollStoreAsync();
            await SeedScheduleAsync("ot", "BRI", "staff-user", OvertimeDay, "Active");
            var manual = await SaveManualEntryAsync(Manager(), ManualEntryRequest("09:00", "17:30", workDate: OvertimeDay));
            Assert.True(manual.Success, manual.Message);
            Assert.True((await SaveOvertimeAsync(Manager(), "ot", 30)).Success);

            var message = deleteSchedule
                ? (await CreateService("admin-user", "admin", "Admin").DeleteScheduleAsync("ot")).Message
                : (await Manager().RevokeManagedManualEntryAsync(new() { StoreCode = "BRI", UserGuid = "staff-user", WorkDate = OvertimeDay })).Message;

            var row = Assert.Single(await OvertimeRowsAsync());
            Assert.True(row.ReviewStatus == "Cancelled", message);
            Assert.StartsWith("收货加班（", row.ReviewRemark);
        }

        [Fact]
        public async Task 加班_班次列表_按员工和日期取_超出不足15分钟不提示但仍可创建()
        {
            await SeedPayrollStoreAsync();
            await SeedWorkedScheduleAsync("big", OvertimeDay, "09:00-17:00", "09:00-17:15");
            await SeedWorkedScheduleAsync("small", OvertimeDay.AddDays(1), "09:00-17:00", "08:56-17:10");

            var shifts = (await Manager().GetManagedOvertimeShiftsAsync(new()
            {
                StoreCode = "BRI", UserGuid = "staff-user", FromDate = OvertimeDay, ToDate = OvertimeDay.AddDays(1),
            })).Data!;

            Assert.Equal(new[] { ("small", 14, false, true), ("big", 15, true, true) },
                shifts.Select(item => (item.ScheduleGuid, item.OutsideScheduleMinutes, item.SuggestOvertime, item.CanCreateOvertime)).ToArray());
            Assert.Equal(new[] { (4, 10), (0, 15) },
                shifts.Select(item => (item.EarlyOutsideMinutes, item.LateOutsideMinutes)).ToArray());
            Assert.Equal("INVALID_DATE_RANGE", (await Manager().GetManagedOvertimeShiftsAsync(new()
            {
                StoreCode = "BRI", FromDate = OvertimeDay.AddDays(-100), ToDate = OvertimeDay,
            })).ErrorCode);
            Assert.False((await Staff().GetManagedOvertimeShiftsAsync(new() { StoreCode = "BRI" })).Success);
        }
    }
}
