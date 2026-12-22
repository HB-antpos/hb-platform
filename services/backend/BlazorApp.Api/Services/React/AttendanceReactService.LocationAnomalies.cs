using BlazorApp.Api.Services.Attendance;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Services.React
{
    // partial：打卡位置异常报告。距离在查询时按分店当前坐标现算、不落库：
    // 设置或改正坐标后，历史打卡会按新坐标重新判断，也不用多存一份员工的位置数据。
    public partial class AttendanceReactService
    {
        /// <summary>单次最多查三个月，避免一次读出过多打卡。</summary>
        private const int LocationAnomalyMaxDays = 93;

        public async Task<ApiResponse<AttendanceLocationAnomalyReportDto>> GetLocationAnomaliesAsync(
            AttendanceLocationAnomalyQueryDto query)
        {
            if (query.FromDate is not { } from || query.ToDate is not { } to || to.Date < from.Date)
            {
                return ApiResponse<AttendanceLocationAnomalyReportDto>.Error("请选择有效的日期范围", "INVALID_DATE_RANGE");
            }
            var fromDate = from.Date;
            var toDateExclusive = to.Date.AddDays(1);
            if ((toDateExclusive - fromDate).TotalDays > LocationAnomalyMaxDays)
            {
                return ApiResponse<AttendanceLocationAnomalyReportDto>.Error(
                    $"日期范围最多 {LocationAnomalyMaxDays} 天", "DATE_RANGE_TOO_LONG");
            }

            var storeAccess = await ResolveManagedStoreAccessAsync(query.StoreCode);
            if (!storeAccess.Success)
            {
                return ApiResponse<AttendanceLocationAnomalyReportDto>.Error(storeAccess.Message, storeAccess.ErrorCode);
            }

            var requestedStoreCode = query.StoreCode?.Trim();
            // 店长补录、补卡和系统自动下班不是员工在现场打的，本来就没有定位，不参与判断。
            // 必须是局部变量：SqlSugar 解析查询表达式时读不到 private 字段，会在运行时报错。
            var nonPhysicalPunchSources = new[] { ManualEntryPunchSource, "ManualAdjustment", AutoClockOutSource };
            var punches = await _db.Queryable<AttendancePunch>()
                .Where(item => !item.IsDeleted
                    && item.WorkDate >= fromDate
                    && item.WorkDate < toDateExclusive
                    && !nonPhysicalPunchSources.Contains(item.Source))
                .WhereIF(!string.IsNullOrWhiteSpace(requestedStoreCode), item => item.StoreCode == requestedStoreCode)
                // 管理员的可管分店列表为空，表示不限分店；其他人只看自己管理的分店。
                .WhereIF(string.IsNullOrWhiteSpace(requestedStoreCode) && storeAccess.StoreCodes.Count > 0,
                    item => storeAccess.StoreCodes.Contains(item.StoreCode))
                .Select(item => new
                {
                    item.PunchGuid,
                    item.StoreCode,
                    item.UserGuid,
                    item.WorkDate,
                    item.PunchType,
                    item.PunchTimeLocal,
                    item.LocationLatitude,
                    item.LocationLongitude,
                    item.LocationAccuracyMeters,
                })
                .ToListAsync();

            var report = new AttendanceLocationAnomalyReportDto
            {
                ThresholdMeters = AttendancePunchLocationEvaluator.ThresholdMeters,
            };
            if (punches.Count == 0)
            {
                return ApiResponse<AttendanceLocationAnomalyReportDto>.OK(report);
            }

            var punchStoreCodes = punches.Select(item => item.StoreCode).Distinct().ToList();
            var stores = await _db.Queryable<Store>()
                .Where(item => punchStoreCodes.Contains(item.StoreCode))
                .Select(item => new { item.StoreGUID, item.StoreCode, item.StoreName, item.IsDeleted })
                .ToListAsync();
            var storeGuids = stores.Select(item => item.StoreGUID).ToList();
            var locations = (await _db.Queryable<StoreLocation>()
                    .Where(item => storeGuids.Contains(item.StoreGUID))
                    .ToListAsync())
                .ToDictionary(item => item.StoreGUID, StringComparer.OrdinalIgnoreCase);
            // 同一代码万一有已删除的旧分店，以在用的那家为准。
            var storeByCode = stores
                .OrderBy(item => item.IsDeleted)
                .GroupBy(item => item.StoreCode, StringComparer.OrdinalIgnoreCase)
                .ToDictionary(group => group.Key, group => group.First(), StringComparer.OrdinalIgnoreCase);

            foreach (var group in punches.GroupBy(item => item.StoreCode, StringComparer.OrdinalIgnoreCase))
            {
                var store = storeByCode.GetValueOrDefault(group.Key);
                if (store == null || !locations.TryGetValue(store.StoreGUID, out var location))
                {
                    // 没设置位置就无从判断：单独列出来提醒去设置，不能当成「没有异常」。
                    report.StoresWithoutLocation.Add(new AttendanceStoreWithoutLocationDto
                    {
                        StoreCode = group.Key,
                        StoreName = store?.StoreName,
                        PunchCount = group.Count(),
                    });
                    continue;
                }

                foreach (var punch in group)
                {
                    if (punch.LocationLatitude is not { } latitude || punch.LocationLongitude is not { } longitude)
                    {
                        report.NoLocationCount++;
                        continue;
                    }

                    report.CheckedCount++;
                    var distance = AttendancePunchLocationEvaluator.DistanceMeters(
                        location.Latitude, location.Longitude, latitude, longitude);
                    if (!AttendancePunchLocationEvaluator.IsAnomaly(distance))
                    {
                        continue;
                    }

                    report.Items.Add(new AttendanceLocationAnomalyDto
                    {
                        PunchGuid = punch.PunchGuid,
                        StoreCode = punch.StoreCode,
                        StoreName = store.StoreName,
                        UserGuid = punch.UserGuid,
                        WorkDate = punch.WorkDate,
                        PunchType = punch.PunchType,
                        PunchTimeLocal = punch.PunchTimeLocal,
                        DistanceMeters = (int)Math.Ceiling(distance),
                        AccuracyMeters = punch.LocationAccuracyMeters,
                        IsUncertain = AttendancePunchLocationEvaluator.IsUncertain(distance, punch.LocationAccuracyMeters),
                        PunchLatitude = latitude,
                        PunchLongitude = longitude,
                        StoreLatitude = location.Latitude,
                        StoreLongitude = location.Longitude,
                    });
                }
            }

            report.StoresWithoutLocation = report.StoresWithoutLocation
                .OrderBy(item => item.StoreCode, StringComparer.OrdinalIgnoreCase)
                .ToList();
            report.Items = report.Items.OrderByDescending(item => item.PunchTimeLocal).ToList();
            var names = await ResolveUserDisplayNamesAsync(report.Items.Select(item => (string?)item.UserGuid));
            foreach (var item in report.Items)
            {
                item.EmployeeName = names.GetValueOrDefault(item.UserGuid);
            }
            return ApiResponse<AttendanceLocationAnomalyReportDto>.OK(report);
        }
    }
}
