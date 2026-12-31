using BlazorApp.Api.Services.React;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Xunit;

namespace BlazorApp.Api.Tests
{
    // 漏打卡审核、迟到早退记录、整周补工时。这一周：2026-12-21（周一）~ 12-27；BRI 门店按 UTC+10。
    public partial class AttendanceReactServiceTests
    {
        private static readonly DateTime ReviewWeek = new(2026, 12, 21);

        private Task SeedReviewStoreAsync(EmployeeType? type = EmployeeType.FullTime) => SeedPayrollStoreAsync(type);

        private static DateTime At(DateTime day, string time) => day.Add(TimeSpan.Parse(time));

        private async Task ScanAsync(string scheduleGuid, DateTime day, params string[] times)
        {
            for (var index = 0; index < times.Length; index++)
            {
                await _db.Insertable(CreateStoredPunchForSchedule(
                    $"{scheduleGuid}-{index}", scheduleGuid, "BRI", "staff-user",
                    index % 2 == 0 ? "ClockIn" : "ClockOut", At(day, times[index]))).ExecuteCommandAsync();
            }
        }

        private async Task SeedShiftAsync(string guid, DateTime day, string start = "10:00", string end = "16:00", string store = "BRI")
        {
            await SeedScheduleAsync(guid, store, "staff-user", day, "Active", TimeSpan.Parse(start), TimeSpan.Parse(end));
            // 种子数据按真实时钟写创建 / 更新时间；这里固定成一周前排好的班，结果不随跑测试的日期变化。
            // 用原生 SQL：SqlSugar 更新时会自动把 UpdatedAt 写成真实时间。
            var created = day.AddDays(-7);
            await _db.Ado.ExecuteCommandAsync(
                "UPDATE AttendanceSchedule SET CreatedAt = @created, UpdatedAt = @created WHERE ScheduleGuid = @guid", new { created, guid });
        }

        private async Task ChangeShiftAsync(string guid, Action<AttendanceSchedule> change)
        {
            var schedule = await _db.Queryable<AttendanceSchedule>().SingleAsync(item => item.ScheduleGuid == guid);
            change(schedule);
            await _db.Updateable(schedule).ExecuteCommandAsync();
        }

        /// <summary>像后台任务那样每天零点收尾一次，直到 until 那天零点。</summary>
        private async Task RunDailyCloseAsync(DateTime until)
        {
            for (var day = ReviewWeek.AddDays(1); day <= until; day = day.AddDays(1))
            {
                SetStoreLocalNow(day);
                await Manager().RunDayCloseReconcileAsync();
            }
        }

        private async Task<ApiResponse<AttendancePunchDto>> StaffPunchAsync(string type, DateTime local) =>
            await Staff().PunchAsync(CreatePunchRequest(type, local.AddHours(-10).ToString("yyyy-MM-ddTHH:mm:ssZ")));

        private async Task<AttendancePayrollShiftDto> ReviewShiftAsync(string scheduleGuid) =>
            (await Manager().GetPayrollHoursAsync(new AttendancePayrollQueryDto { StoreCode = "BRI", PeriodStart = ReviewWeek, Weeks = 1 }))
                .Data!.Employees.SelectMany(item => item.Days).SelectMany(item => item.Shifts).Single(item => item.ScheduleGuid == scheduleGuid);

        private Task<AttendanceApproval> ApprovalAsync(string sourceType, string status = "Pending") =>
            _db.Queryable<AttendanceApproval>().SingleAsync(item => item.SourceType == sourceType && item.ReviewStatus == status);

        private async Task<ApiResponse<AttendanceApprovalDto>> ResolveAsync(
            string approvalGuid, string action, string? clockIn = null, string? clockOut = null, string reason = "核对过监控")
        {
            var request = new ResolveAttendanceApprovalDto { Action = action, ClockInTime = clockIn, ClockOutTime = clockOut, Reason = reason };
            if (action != "ExcludeSegment")
            {
                var preview = await Manager().PreviewApprovalResolutionAsync(approvalGuid, request);
                if (!preview.Success)
                {
                    return ApiResponse<AttendanceApprovalDto>.Error(preview.Message, preview.ErrorCode);
                }
                request.PreviewRevision = preview.Data!.PreviewRevision;
            }
            return await Manager().ResolveApprovalAsync(approvalGuid, request);
        }

        /// <summary>原始打卡表的完整内容；任何处理前后都必须一模一样。</summary>
        private async Task<string> PunchTableAsync() =>
            System.Text.Json.JsonSerializer.Serialize(await _db.Queryable<AttendancePunch>().OrderBy(item => item.Id).ToListAsync());

        private async Task<string> LatenessTableAsync() =>
            System.Text.Json.JsonSerializer.Serialize(await _db.Queryable<AttendanceLatenessRecord>().OrderBy(item => item.Id).ToListAsync());

        // ---------------- 下班时间过后才第一次扫码 ----------------

        [Theory]
        [InlineData("15:59", true)]
        [InlineData("16:00", false)]
        [InlineData("16:30", false)]
        public async Task 首次扫码_下班前收卡_下班时间起不收卡并生成缺勤(string time, bool accepted)
        {
            await SeedReviewStoreAsync();
            await SeedShiftAsync("late", ReviewWeek);

            var result = await StaffPunchAsync("ClockIn", At(ReviewWeek, time));

            Assert.Equal(accepted, result.Success);
            Assert.Equal(accepted ? 1 : 0, await _db.Queryable<AttendancePunch>().CountAsync());
            if (accepted)
            {
                return;
            }
            Assert.Equal(AttendanceReactService.ShiftEndedErrorCode, result.ErrorCode);
            var card = await ApprovalAsync("NoShow");
            Assert.Equal(At(ReviewWeek, time).AddHours(-10), card.RejectedScanAtUtc);

            // 再扫一次：还是不收，不重复生成，也不改第一次的时间；当天晚上的对账不会取消它。
            Assert.Equal(AttendanceReactService.ShiftEndedErrorCode, (await StaffPunchAsync("ClockIn", At(ReviewWeek, "17:10"))).ErrorCode);
            await Manager().GetPendingApprovalsAsync(new AttendanceApprovalQueryDto { StoreCode = "BRI" });
            Assert.Equal(At(ReviewWeek, time).AddHours(-10), (await ApprovalAsync("NoShow")).RejectedScanAtUtc);
            Assert.Equal(0, await _db.Queryable<AttendancePunch>().CountAsync());
        }

        [Fact]
        public async Task 首次扫码_同一天两个班_第一个班结束后仍能打第二个班()
        {
            await SeedReviewStoreAsync();
            await SeedShiftAsync("am", ReviewWeek, "08:00", "11:00");
            await SeedShiftAsync("pm", ReviewWeek, "13:00", "17:00");

            var result = await StaffPunchAsync("ClockIn", At(ReviewWeek, "12:55"));

            Assert.True(result.Success, result.Message);
            Assert.Equal("pm", (await _db.Queryable<AttendancePunch>().SingleAsync()).ScheduleGuid);
        }

        [Fact]
        public async Task 首次扫码_同时扫两次_只生成一张缺勤卡()
        {
            await SeedReviewStoreAsync();
            await SeedShiftAsync("late", ReviewWeek);
            var request = CreatePunchRequest("ClockIn", "2026-12-21T06:30:00Z");

            var results = await Task.WhenAll(Staff().PunchAsync(request), Staff().PunchAsync(request));

            Assert.All(results, item => Assert.False(item.Success));
            Assert.Equal(1, await _db.Queryable<AttendanceApproval>().CountAsync(item => item.SourceType == "NoShow"));
        }

        [Theory]
        [InlineData("13:00:00", false)]
        [InlineData("13:00:01", true)]
        public async Task 过了排班一半才第一次扫码_照记上班卡_迟到审核提示可能漏打上班卡(string time, bool hinted)
        {
            await SeedReviewStoreAsync();
            await SeedShiftAsync("half", ReviewWeek);

            Assert.True((await StaffPunchAsync("ClockIn", At(ReviewWeek, time))).Success);

            var pending = await Manager().GetPendingApprovalsAsync(new AttendanceApprovalQueryDto { StoreCode = "BRI" });
            Assert.Equal(hinted, Assert.Single(pending.Data!, item => item.SourceType == "Punch").Punch!.MayHaveMissedClockIn);
        }

        // ---------------- 录入计入工时、不计工时、恢复 ----------------

        [Fact]
        public async Task 漏下班_店长录入下班时间_原始打卡不变_恢复后重新待处理()
        {
            await SeedReviewStoreAsync();
            await SeedShiftAsync("open", ReviewWeek);
            await ScanAsync("open", ReviewWeek, "10:00");
            SetStoreLocalNow(ReviewWeek.AddDays(1));
            await Manager().RunDayCloseReconcileAsync();
            var card = await ApprovalAsync("MissingClockOut");
            var punches = await PunchTableAsync();
            var listed = await Manager().GetPendingApprovalsAsync(new AttendanceApprovalQueryDto { StoreCode = "BRI" });
            Assert.Equal("10:00", Assert.Single(listed.Data!, item => item.SourceType == "MissingClockOut").LastClockInTime);

            // 过了一个多星期才处理也可以。
            SetStoreLocalNow(ReviewWeek.AddDays(9).AddHours(12));
            Assert.Equal("WORK_TIME_REQUIRED", (await ResolveAsync(card.ApprovalGuid, "SetWorkTime", clockIn: "10:00")).ErrorCode);
            Assert.Equal("INVALID_WORK_TIME_RANGE", (await ResolveAsync(card.ApprovalGuid, "SetWorkTime", clockOut: "09:00")).ErrorCode);
            Assert.Equal("REASON_REQUIRED", (await ResolveAsync(card.ApprovalGuid, "SetWorkTime", clockOut: "16:00", reason: " ")).ErrorCode);
            var saved = await ResolveAsync(card.ApprovalGuid, "SetWorkTime", clockOut: "16:00");

            Assert.True(saved.Success, $"{saved.ErrorCode}: {saved.Message}");
            Assert.Equal(("Approved", "WorkTimeEdited"), (saved.Data!.ReviewStatus, saved.Data.Resolution));
            var shift = await ReviewShiftAsync("open");
            Assert.Equal(330, shift.PaidMinutes);
            Assert.Equal("10:00", Assert.Single(shift.WorkTime.RawPunches).Time);
            var edit = Assert.Single(shift.WorkTime.Edits);
            Assert.Equal(("ClockOut", "16:00", (string?)null, "核对过监控"), (edit.PunchType, edit.Time, edit.OriginalTime, edit.Reason));
            Assert.True(shift.WorkTime.CanRestore);
            Assert.Equal(punches, await PunchTableAsync());
            Assert.Equal("APPROVAL_ALREADY_REVIEWED", (await ResolveAsync(card.ApprovalGuid, "SetWorkTime", clockOut: "15:00")).ErrorCode);

            var restored = await Manager().RestoreManagedWorkTimeAsync(new RestoreAttendanceWorkTimeDto { ScheduleGuid = "open" });

            Assert.True(restored.Success, $"{restored.ErrorCode}: {restored.Message}");
            shift = await ReviewShiftAsync("open");
            Assert.Equal(0, shift.PaidMinutes);
            Assert.Empty(shift.WorkTime.Edits);
            Assert.NotNull(await ApprovalAsync("MissingClockOut"));
            Assert.Contains("核对过监控", (await ApprovalAsync("MissingClockOut", "Cancelled")).ReviewRemark);
            Assert.Equal(punches, await PunchTableAsync());
            Assert.Equal("NOTHING_TO_RESTORE", (await Manager().RestoreManagedWorkTimeAsync(
                new RestoreAttendanceWorkTimeDto { ScheduleGuid = "open" })).ErrorCode);
        }

        [Fact]
        public async Task 漏下班_这段不计工时_原因必填_可恢复()
        {
            await SeedReviewStoreAsync();
            await SeedShiftAsync("open", ReviewWeek);
            await ScanAsync("open", ReviewWeek, "10:00");
            SetStoreLocalNow(ReviewWeek.AddDays(1));
            await Manager().RunDayCloseReconcileAsync();
            var card = await ApprovalAsync("MissingClockOut");

            Assert.Equal("REASON_REQUIRED", (await ResolveAsync(card.ApprovalGuid, "ExcludeSegment", reason: "")).ErrorCode);
            var saved = await ResolveAsync(card.ApprovalGuid, "ExcludeSegment", reason: "监控看不清");

            Assert.True(saved.Success, $"{saved.ErrorCode}: {saved.Message}");
            Assert.Equal("SegmentExcluded", saved.Data!.Resolution);
            var shift = await ReviewShiftAsync("open");
            Assert.Equal((0, true, "监控看不清", true),
                (shift.PaidMinutes, shift.WorkTime.IsSegmentExcluded, shift.WorkTime.ExcludedReason, shift.WorkTime.CanRestore));
            Assert.True((await Manager().RestoreManagedWorkTimeAsync(new RestoreAttendanceWorkTimeDto { ScheduleGuid = "open" })).Success);
            Assert.NotNull(await ApprovalAsync("MissingClockOut"));
        }

        [Fact]
        public async Task 迟到异常_修改上班时间_审核结案_没改动的时间不算修改()
        {
            await SeedReviewStoreAsync();
            await SeedShiftAsync("half", ReviewWeek);
            Assert.True((await StaffPunchAsync("ClockIn", At(ReviewWeek, "14:20"))).Success);
            Assert.True((await StaffPunchAsync("ClockOut", At(ReviewWeek, "16:00"))).Success);
            var punches = await PunchTableAsync();
            var card = await ApprovalAsync("Punch");

            Assert.Equal("WORK_TIME_UNCHANGED", (await ResolveAsync(card.ApprovalGuid, "SetWorkTime", "14:20", "16:00")).ErrorCode);
            var saved = await ResolveAsync(card.ApprovalGuid, "SetWorkTime", "10:00", "16:00");

            Assert.True(saved.Success, $"{saved.ErrorCode}: {saved.Message}");
            var edit = Assert.Single((await ReviewShiftAsync("half")).WorkTime.Edits);
            Assert.Equal(("ClockIn", "10:00", "14:20"), (edit.PunchType, edit.Time, edit.OriginalTime));
            Assert.Equal(330, (await ReviewShiftAsync("half")).PaidMinutes);
            Assert.Equal(punches, await PunchTableAsync());

            Assert.True((await Manager().RestoreManagedWorkTimeAsync(new RestoreAttendanceWorkTimeDto { ScheduleGuid = "half" })).Success);
            Assert.NotNull(await ApprovalAsync("Punch"));
            Assert.Equal(punches, await PunchTableAsync());
        }

        [Fact]
        public async Task 店长补了上班时间_员工之后扫码识别为下班()
        {
            await SeedReviewStoreAsync();
            await SeedShiftAsync("forgot", ReviewWeek);
            SetStoreLocalNow(At(ReviewWeek, "15:00"));
            var request = new CreateManagedAttendancePunchAdjustmentDto
            {
                UserGuid = "staff-user", StoreCode = "BRI", ScheduleGuid = "forgot", PunchType = "ClockIn",
                RequestedPunchTimeUtc = new DateTimeOffset(2026, 12, 21, 0, 0, 0, TimeSpan.Zero), Reason = "忘记打上班卡",
            };
            var preview = await Manager().PreviewManagedPunchAdjustmentAsync(request);
            Assert.True(preview.Success, $"{preview.ErrorCode}: {preview.Message}");
            request.PreviewRevision = preview.Data!.PreviewRevision;
            Assert.True((await Manager().CreateManagedPunchAdjustmentAsync(request)).Success);
            Assert.Equal(0, await _db.Queryable<AttendancePunch>().CountAsync());

            // 16:05 已过下班时间：有计入工时的上班时间，不能当成「整班没打卡」拦下。
            var scan = await StaffPunchAsync("ClockOut", At(ReviewWeek, "16:05"));

            Assert.True(scan.Success, $"{scan.ErrorCode}: {scan.Message}");
            Assert.Equal("ClockOut", (await _db.Queryable<AttendancePunch>().SingleAsync()).PunchType);
            Assert.Equal(330, (await ReviewShiftAsync("forgot")).PaidMinutes);
        }

        [Fact]
        public async Task 次日零点按门店时区判断_悉尼夏令时比布里斯班早一小时()
        {
            await SeedReviewStoreAsync();
            await _db.Updateable<Store>().SetColumns(item => item.TimeZoneId == "Australia/Sydney")
                .Where(item => item.StoreCode == "BRI").ExecuteCommandAsync();
            await SeedShiftAsync("sydney", ReviewWeek);

            // SetStoreLocalNow 按布里斯班时间设时钟：22:59 = 悉尼 23:59，23:00 = 悉尼次日零点。
            SetStoreLocalNow(At(ReviewWeek, "22:59"));
            await Manager().RunNoShowDetectionAsync();
            Assert.Equal(0, await _db.Queryable<AttendanceApproval>().CountAsync());

            SetStoreLocalNow(At(ReviewWeek, "23:00"));
            await Manager().RunNoShowDetectionAsync();
            Assert.Equal("sydney", (await ApprovalAsync("NoShow")).SourceGuid);
        }

        /// <summary>
        /// 改版前的修改会往打卡表插一张修正卡，改版后只记在修改记录里。同一个班两种都有时，每个时间只能算一次。
        /// </summary>
        [Fact]
        public async Task 改版前的修正卡和改版后的录入在同一个班_各算一次_原始打卡只列员工打的()
        {
            await SeedReviewStoreAsync();
            await SeedShiftAsync("mixed", ReviewWeek);
            await ScanAsync("mixed", ReviewWeek, "10:40");
            var legacy = CreateStoredPunchForSchedule("legacy-fix", "mixed", "BRI", "staff-user", "ClockIn", At(ReviewWeek, "10:00"));
            legacy.Source = "ManualAdjustment";
            legacy.SupersedesPunchGuid = "mixed-0";
            legacy.AdjustmentGuid = "legacy-adjustment";
            await _db.Insertable(legacy).ExecuteCommandAsync();
            await _db.Insertable(new AttendancePunchAdjustment
            {
                // 线上有 41 条旧记录没有回写 AppliedPunchGuid，这里照样留空。
                AdjustmentGuid = "legacy-adjustment", OriginalPunchGuid = "mixed-0", ScheduleGuid = "mixed", StoreCode = "BRI",
                UserGuid = "staff-user", PunchType = "ClockIn", Status = "Applied", Reason = "旧的补卡", RequestedByUserGuid = "manager-user",
                RequestedPunchTimeLocal = legacy.PunchTimeLocal, RequestedPunchTimeUtc = legacy.PunchTimeUtc, CreatedAt = ReviewWeek,
            }).ExecuteCommandAsync();
            SetStoreLocalNow(ReviewWeek.AddDays(1));
            await Manager().RunDayCloseReconcileAsync();
            var punches = await PunchTableAsync();

            var saved = await ResolveAsync((await ApprovalAsync("MissingClockOut")).ApprovalGuid, "SetWorkTime", clockOut: "16:00");

            Assert.True(saved.Success, $"{saved.ErrorCode}: {saved.Message}");
            var shift = await ReviewShiftAsync("mixed");
            Assert.Equal(("10:00", "16:00"), (Assert.Single(shift.Segments).Start, shift.Segments[0].End));
            Assert.Equal(330, shift.PaidMinutes);
            Assert.Equal("10:40", Assert.Single(shift.WorkTime.RawPunches).Time);
            Assert.Equal(punches, await PunchTableAsync());
        }

        // ---------------- 缺勤三选一 ----------------

        [Fact]
        public async Task 缺勤_录入计入工时_工时生效_恢复后重新待处理()
        {
            var card = await SeedNoShowCardAsync(EmployeeType.FullTime);

            Assert.Equal("WORK_TIME_REQUIRED", (await ResolveAsync(card.ApprovalGuid, "SetWorkTime", clockIn: "10:00")).ErrorCode);
            var saved = await ResolveAsync(card.ApprovalGuid, "SetWorkTime", "10:00", "15:00");

            Assert.True(saved.Success, $"{saved.ErrorCode}: {saved.Message}");
            Assert.Equal("WorkTimeEdited", saved.Data!.Resolution);
            Assert.Equal(300, (await ReviewShiftAsync("absent")).WorkedMinutes);
            Assert.Equal(0, await _db.Queryable<AttendancePunch>().CountAsync());
            // 店长录入的时间不是员工打的卡，不能写成早退。
            await Manager().RunDayCloseReconcileAsync();
            Assert.Equal(0, await _db.Queryable<AttendanceLatenessRecord>().CountAsync());

            Assert.True((await Manager().RestoreManagedWorkTimeAsync(new RestoreAttendanceWorkTimeDto { ScheduleGuid = "absent" })).Success);
            Assert.NotNull(await ApprovalAsync("NoShow"));
        }

        [Fact]
        public async Task 缺勤_转病假_立即计带薪_撤销病假后缺勤重新待处理()
        {
            var card = await SeedNoShowCardAsync(EmployeeType.PartTime);

            var saved = await ResolveAsync(card.ApprovalGuid, "ConvertSickLeave", reason: "有医生证明");

            Assert.True(saved.Success, $"{saved.ErrorCode}: {saved.Message}");
            Assert.Equal("SickLeave", saved.Data!.Resolution);
            var leave = await _db.Queryable<AttendanceLeaveRequest>().SingleAsync();
            Assert.Equal(("Approved", 5.5m), (leave.Status, leave.PaidHours));
            Assert.Equal(0, await _db.Queryable<AttendanceApproval>().CountAsync(item => item.ReviewStatus == "Pending"));

            var revoked = await Manager().RevokeManagedManualLeaveAsync(new RevokeAttendanceManualLeaveDto { StoreCode = "BRI", LeaveGuid = leave.LeaveGuid });
            Assert.True(revoked.Success, $"{revoked.ErrorCode}: {revoked.Message}");
            await Manager().RunNoShowDetectionAsync();
            Assert.NotNull(await ApprovalAsync("NoShow"));
        }

        [Fact]
        public async Task 缺勤_临时员工不能转病假()
        {
            var card = await SeedNoShowCardAsync(EmployeeType.Temporary);
            var listed = await Manager().GetPendingApprovalsAsync(new AttendanceApprovalQueryDto { StoreCode = "BRI" });
            Assert.Equal("Casual", Assert.Single(listed.Data!, item => item.SourceType == "NoShow").EmploymentType);
            Assert.Equal("PAID_LEAVE_NOT_ELIGIBLE", (await ResolveAsync(card.ApprovalGuid, "ConvertSickLeave")).ErrorCode);
        }

        [Fact]
        public async Task 审核录入_预览后打卡变了或没有权限_拒绝保存()
        {
            var card = await SeedNoShowCardAsync(EmployeeType.FullTime);
            var request = new ResolveAttendanceApprovalDto { Action = "SetWorkTime", ClockInTime = "10:00", ClockOutTime = "15:00", Reason = "r" };
            request.PreviewRevision = (await Manager().PreviewApprovalResolutionAsync(card.ApprovalGuid, request)).Data!.PreviewRevision;
            await ChangeShiftAsync("absent", item => item.EndTime = new TimeSpan(14, 0, 0));
            Assert.Equal("RESOLVE_PREVIEW_STALE", (await Manager().ResolveApprovalAsync(card.ApprovalGuid, request)).ErrorCode);

            _deniedPermissions.Add(Permissions.Attendance.Punch.AdjustManagedStore);
            Assert.Equal("FORBIDDEN", (await Manager().PreviewApprovalResolutionAsync(card.ApprovalGuid, request)).ErrorCode);
        }

        private async Task<AttendanceApproval> SeedNoShowCardAsync(EmployeeType type)
        {
            await SeedReviewStoreAsync(type);
            await SeedShiftAsync("absent", ReviewWeek);
            SetStoreLocalNow(ReviewWeek.AddDays(1));
            await Manager().RunNoShowDetectionAsync();
            return await ApprovalAsync("NoShow");
        }

        // ---------------- 迟到早退记录 ----------------

        [Theory]
        [InlineData("10:00:59", 0, false)]
        [InlineData("10:01:00", 1, true)]
        [InlineData("10:10:00", 10, true)]
        [InlineData("10:11:00", 11, false)]
        public void 迟到记录_分界(string time, int minutes, bool minor)
        {
            var schedule = NoShowSchedule(ReviewWeek, "10:00", "16:00");
            var punch = CreateStoredPunchForSchedule("p", "s", "BRI", "staff-user", "ClockIn", At(ReviewWeek, time));

            var records = AttendanceReactService.BuildLatenessRecords(schedule, new[] { punch }, new(10, 10, 15, 15));

            if (minutes == 0)
            {
                Assert.Empty(records);
                return;
            }
            Assert.Equal((minutes, minor, false), (records.Single().Minutes, records.Single().IsMinor, records.Single().IsEarlyLeave));
        }

        [Fact]
        public async Task 小迟到_一周两次不标_三次标经常_不生成审核()
        {
            await SeedReviewStoreAsync();
            foreach (var index in new[] { 0, 1, 2 })
            {
                await SeedShiftAsync($"minor{index}", ReviewWeek.AddDays(index));
                await ScanAsync($"minor{index}", ReviewWeek.AddDays(index), "10:03", "16:00");
            }
            var query = new AttendanceLatenessQueryDto { StoreCode = "BRI", FromDate = ReviewWeek, ToDate = ReviewWeek.AddDays(6) };

            SetStoreLocalNow(ReviewWeek.AddDays(2).AddHours(20));
            var two = (await Staff().GetMyLatenessRecordsAsync(query)).Data!;
            Assert.Equal((2, false), (two.Weeks.Single().MinorLateCount, two.Weeks.Single().IsFrequentMinorLate));

            SetStoreLocalNow(ReviewWeek.AddDays(3));
            await Manager().RunDayCloseReconcileAsync();
            var three = (await Manager().GetManagedLatenessRecordsAsync(query)).Data!;
            Assert.Equal((3, 9, true), (three.Weeks.Single().MinorLateCount, three.Weeks.Single().MinorLateMinutes, three.Weeks.Single().IsFrequentMinorLate));
            Assert.All(three.Records, item => Assert.Equal(("ByPunch", false), (item.Outcome, item.IsBackfilled)));
            Assert.Equal(0, await _db.Queryable<AttendanceApproval>().CountAsync());
        }

        [Fact]
        public async Task 迟到记录_修改计入工时_恢复_改排班都不改变()
        {
            await SeedReviewStoreAsync();
            await SeedShiftAsync("half", ReviewWeek);
            Assert.True((await StaffPunchAsync("ClockIn", At(ReviewWeek, "10:40"))).Success);
            Assert.True((await StaffPunchAsync("ClockOut", At(ReviewWeek, "15:30"))).Success);
            SetStoreLocalNow(ReviewWeek.AddDays(1));
            await Manager().RunDayCloseReconcileAsync();
            var records = await LatenessTableAsync();
            Assert.Equal(2, await _db.Queryable<AttendanceLatenessRecord>().CountAsync());

            var card = await _db.Queryable<AttendanceApproval>().FirstAsync(item => item.SourceType == "Punch" && item.SourceGuid != null && item.ReviewStatus == "Pending");
            Assert.True((await ResolveAsync(card.ApprovalGuid, "SetWorkTime", "10:00", "16:00")).Success);
            var query = new AttendanceLatenessQueryDto { StoreCode = "BRI", FromDate = ReviewWeek, ToDate = ReviewWeek };
            Assert.All((await Manager().GetManagedLatenessRecordsAsync(query)).Data!.Records,
                item => Assert.Equal(("Corrected", "核对过监控"), (item.Outcome, item.CorrectionReason)));
            Assert.True((await Manager().RestoreManagedWorkTimeAsync(new RestoreAttendanceWorkTimeDto { ScheduleGuid = "half" })).Success);
            await ChangeShiftAsync("half", item =>
            {
                item.StartTime = new TimeSpan(8, 0, 0);
                item.UpdatedAt = ReviewWeek.AddDays(2);
            });
            await Manager().RunDayCloseReconcileAsync();
            await Manager().GetManagedLatenessRecordsAsync(query);

            Assert.Equal(records, await LatenessTableAsync());
        }

        // ---------------- 整周补工时 ----------------

        [Theory]
        [InlineData(57, false)]
        [InlineData(58, false)]
        [InlineData(59, true)]
        public void 补工时_可用必须多于缺的(int available, bool expected) =>
            Assert.Equal(expected, AttendanceReactService.CanMakeUp(58, available));

        /// <summary>方案里 Mia 的例子：缺 18 + 40 = 58，可用 25 + 22 + 35 = 82（周五晚走 30 已算加班）。</summary>
        private async Task SeedMiaWeekAsync()
        {
            await SeedReviewStoreAsync();
            var days = new[] { (0, "09:35", "16:02"), (1, "10:18", "16:00"), (3, "09:58", "15:20"), (4, "09:38", "16:30"), (5, "09:57", "16:35") };
            foreach (var (offset, clockIn, clockOut) in days)
            {
                await SeedShiftAsync($"mia{offset}", ReviewWeek.AddDays(offset));
                await ScanAsync($"mia{offset}", ReviewWeek.AddDays(offset), clockIn, clockOut);
            }
            SetStoreLocalNow(ReviewWeek.AddDays(6).AddHours(12));
            Assert.True((await SaveOvertimeAsync(Manager(), "mia4", 30)).Success);
        }

        private async Task<AttendanceWeeklyMakeupDto> MiaMakeupAsync() =>
            Assert.Single((await Manager().GetManagedWeeklyMakeupsAsync(
                new AttendanceWeeklyMakeupQueryDto { StoreCode = "BRI", WeekStart = ReviewWeek })).Data!);

        private async Task ApprovePendingPunchesAsync()
        {
            foreach (var item in await _db.Queryable<AttendanceApproval>()
                .Where(item => item.ReviewStatus == "Pending" && item.SourceType == "Punch").ToListAsync())
            {
                Assert.True((await Manager().ApproveAsync(item.ApprovalGuid, new ReviewAttendanceApprovalDto())).Success);
            }
        }

        [Fact]
        public async Task 补工时_整周合计_周日不生成_周一零点生成_批准后补在迟到早退那几天()
        {
            await SeedMiaWeekAsync();
            await RunDailyCloseAsync(ReviewWeek.AddDays(6));
            Assert.Equal(0, await _db.Queryable<AttendanceApproval>().CountAsync(item => item.SourceType == "WeeklyMakeup"));
            var progress = Assert.Single((await Staff().GetMyWeeklyMakeupsAsync(new AttendanceWeeklyMakeupQueryDto { WeekStart = ReviewWeek })).Data!);
            Assert.Equal(("InProgress", 58, 82), (progress.Status, progress.ShortMinutes, progress.AvailableMinutes));

            SetStoreLocalNow(ReviewWeek.AddDays(7));
            await Manager().RunDayCloseReconcileAsync();
            await Manager().RunDayCloseReconcileAsync();
            var card = await ApprovalAsync("WeeklyMakeup");
            Assert.Equal(58, card.MakeupMinutes);
            await ApprovePendingPunchesAsync();
            var punches = await PunchTableAsync();
            var records = await LatenessTableAsync();

            var approved = await Manager().ApproveAsync(card.ApprovalGuid, new ReviewAttendanceApprovalDto());

            Assert.True(approved.Success, $"{approved.ErrorCode}: {approved.Message}");
            var handled = (await Manager().GetApprovalsAsync(new AttendanceApprovalQueryDto { StoreCode = "BRI" })).Data!;
            Assert.Equal("MakeupApproved", handled.Single(item => item.ApprovalGuid == card.ApprovalGuid).Resolution);
            var makeup = await MiaMakeupAsync();
            Assert.Equal(("Approved", 58), (makeup.Status, makeup.MakeupMinutes));
            Assert.Equal(new[] { 0, 18, 40, 0, 0 }, makeup.Days.Select(item => item.MakeupMinutes).ToArray());
            Assert.Equal(58, makeup.PaidMinutesAfter - makeup.PaidMinutesBefore);
            // 补满后和按排班准时上下班一样；补的不算加班。
            var tuesday = await ReviewShiftAsync("mia1");
            Assert.Equal((330, 18, 0), (tuesday.PaidMinutes, tuesday.MakeupMinutes, tuesday.OvertimeMinutes));
            Assert.Equal(330, (await ReviewShiftAsync("mia3")).PaidMinutes);
            Assert.Equal(360, (await ReviewShiftAsync("mia4")).PaidMinutes);
            Assert.Equal(punches, await PunchTableAsync());
            Assert.Equal(records, await LatenessTableAsync());
            var lateness = (await Manager().GetManagedLatenessRecordsAsync(new AttendanceLatenessQueryDto
            {
                StoreCode = "BRI", FromDate = ReviewWeek, ToDate = ReviewWeek.AddDays(6),
            })).Data!;
            Assert.All(lateness.Records.Where(item => !item.IsMinor), item => Assert.Equal("MadeUp", item.Outcome));
        }

        [Fact]
        public async Task 补工时_批准后又建加班_预览提示失效分钟_保存后退回待审_撤销加班后可再批准()
        {
            await SeedMiaWeekAsync();
            await RunDailyCloseAsync(ReviewWeek.AddDays(7));
            await ApprovePendingPunchesAsync();
            var card = await ApprovalAsync("WeeklyMakeup");
            Assert.True((await Manager().ApproveAsync(card.ApprovalGuid, new ReviewAttendanceApprovalDto())).Success);

            // 82 - 24 = 58，正好相等，也不能补。
            var preview = await Manager().PreviewManagedOvertimeAsync(new SaveAttendanceManagerOvertimeDto { ScheduleGuid = "mia5", Minutes = 24 });
            Assert.Equal(58, preview.Data!.MakeupMinutesLost);
            var overtime = await SaveOvertimeAsync(Manager(), "mia5", 24);
            Assert.True(overtime.Success, overtime.Message);

            Assert.Equal(card.ApprovalGuid, (await ApprovalAsync("WeeklyMakeup")).ApprovalGuid);
            Assert.Equal(0, (await ReviewShiftAsync("mia1")).MakeupMinutes);
            Assert.Equal("MAKEUP_NOT_ENOUGH", (await Manager().ApproveAsync(card.ApprovalGuid, new ReviewAttendanceApprovalDto())).ErrorCode);

            Assert.True((await Manager().RevokeManagedOvertimeAsync(new RevokeAttendanceManagerOvertimeDto { ApprovalGuid = overtime.Data!.ApprovalGuid })).Success);
            Assert.True((await Manager().ApproveAsync(card.ApprovalGuid, new ReviewAttendanceApprovalDto())).Success);
            Assert.Equal(18, (await ReviewShiftAsync("mia1")).MakeupMinutes);
        }

        [Fact]
        public async Task 补工时_不补后可重新打开_其他审核没处理完不能批准()
        {
            await SeedMiaWeekAsync();
            await SeedShiftAsync("mia2", ReviewWeek.AddDays(2));
            await ScanAsync("mia2", ReviewWeek.AddDays(2), "10:00");
            await RunDailyCloseAsync(ReviewWeek.AddDays(7));
            var card = await ApprovalAsync("WeeklyMakeup");
            await ApprovePendingPunchesAsync();
            Assert.Equal("MAKEUP_BLOCKED", (await Manager().ApproveAsync(card.ApprovalGuid, new ReviewAttendanceApprovalDto())).ErrorCode);
            Assert.Equal("MissingClockOut", Assert.Single((await MiaMakeupAsync()).Blockers).SourceType);

            var declined = await Manager().RejectAsync(card.ApprovalGuid, new ReviewAttendanceApprovalDto());
            Assert.True(declined.Success, $"{declined.ErrorCode}: {declined.Message}");
            Assert.Equal("Declined", (await MiaMakeupAsync()).Status);
            await Manager().RunDayCloseReconcileAsync();
            Assert.Equal("Declined", (await MiaMakeupAsync()).Status);

            var reopened = await Manager().RestoreManagedWorkTimeAsync(new RestoreAttendanceWorkTimeDto { ApprovalGuid = card.ApprovalGuid });
            Assert.True(reopened.Success, $"{reopened.ErrorCode}: {reopened.Message}");
            Assert.Equal(card.ApprovalGuid, (await ApprovalAsync("WeeklyMakeup")).ApprovalGuid);

            // 录入 15:00 下班又多缺 60 分钟：缺 118、可用 82，不够补，待审自动取消。
            Assert.True((await ResolveAsync((await ApprovalAsync("MissingClockOut")).ApprovalGuid, "SetWorkTime", clockOut: "15:00")).Success);
            Assert.False(await _db.Queryable<AttendanceApproval>().AnyAsync(item => item.SourceType == "WeeklyMakeup" && item.ReviewStatus == "Pending"));
            Assert.Equal("NotEnough", (await MiaMakeupAsync()).Status);
        }

        [Fact]
        public async Task 补工时_跨周和跨店不合计_十四分钟不算()
        {
            await SeedReviewStoreAsync();
            await SeedShiftAsync("late", ReviewWeek.AddDays(5));
            await ScanAsync("late", ReviewWeek.AddDays(5), "10:20", "16:14");
            await SeedShiftAsync("next", ReviewWeek.AddDays(7));
            await ScanAsync("next", ReviewWeek.AddDays(7), "09:00", "16:00");
            await SeedShiftAsync("other", ReviewWeek.AddDays(1), store: "OTHER");
            await _db.Insertable(new[]
            {
                CreateStoredPunchForSchedule("other-in", "other", "OTHER", "staff-user", "ClockIn", At(ReviewWeek.AddDays(1), "09:00")),
                CreateStoredPunchForSchedule("other-out", "other", "OTHER", "staff-user", "ClockOut", At(ReviewWeek.AddDays(1), "16:00")),
            }).ExecuteCommandAsync();
            SetStoreLocalNow(ReviewWeek.AddDays(8));

            await Manager().RunDayCloseReconcileAsync();

            Assert.Equal(0, await _db.Queryable<AttendanceApproval>().CountAsync(item => item.SourceType == "WeeklyMakeup"));
            var week = await MiaMakeupAsync();
            Assert.Equal(("NotEnough", 20, 0), (week.Status, week.ShortMinutes, week.AvailableMinutes));
        }

        [Fact]
        public async Task 提交工时_最后一天没过完不能提交()
        {
            await SeedReviewStoreAsync();
            await SeedShiftAsync("ok", ReviewWeek);
            await ScanAsync("ok", ReviewWeek, "10:00", "16:00");
            var key = new AttendancePayPeriodKeyDto { StoreCode = "BRI", PeriodStart = ReviewWeek, Weeks = 1 };

            SetStoreLocalNow(ReviewWeek.AddDays(6).AddHours(23));
            Assert.Equal("PERIOD_NOT_FINISHED", (await Manager().SubmitPayPeriodAsync(key)).ErrorCode);

            SetStoreLocalNow(ReviewWeek.AddDays(7));
            var submitted = await Manager().SubmitPayPeriodAsync(key);
            Assert.True(submitted.Success, $"{submitted.ErrorCode}: {submitted.Message}");
            Assert.Equal("PERIOD_LOCKED", (await Manager().RestoreManagedWorkTimeAsync(new RestoreAttendanceWorkTimeDto { ScheduleGuid = "ok" })).ErrorCode);
        }
    }
}
