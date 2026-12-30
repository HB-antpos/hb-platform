namespace BlazorApp.Shared.DTOs
{
    public class AttendanceLocationAnomalyQueryDto
    {
        public string? StoreCode { get; set; }
        /// <summary>工作日期（分店当地），含首尾。</summary>
        public DateTime? FromDate { get; set; }
        public DateTime? ToDate { get; set; }
    }

    /// <summary>打卡位置异常报告：打卡时离分店超过 <see cref="ThresholdMeters"/> 米的扫码打卡。</summary>
    public class AttendanceLocationAnomalyReportDto
    {
        public int ThresholdMeters { get; set; }
        /// <summary>分店有坐标、打卡也有定位，实际比对过的打卡数（含正常的）。</summary>
        public int CheckedCount { get; set; }
        /// <summary>分店有坐标，但打卡没有定位，无法判断的打卡数。</summary>
        public int NoLocationCount { get; set; }
        /// <summary>所选日期内有扫码打卡、但还没设置位置的分店；它们的打卡没有判断。</summary>
        public List<AttendanceStoreWithoutLocationDto> StoresWithoutLocation { get; set; } = new();
        public List<AttendanceLocationAnomalyDto> Items { get; set; } = new();
    }

    public class AttendanceStoreWithoutLocationDto
    {
        public string StoreCode { get; set; } = string.Empty;
        public string? StoreName { get; set; }
        public int PunchCount { get; set; }
    }

    public class AttendanceLocationAnomalyDto
    {
        public string PunchGuid { get; set; } = string.Empty;
        public string StoreCode { get; set; } = string.Empty;
        public string? StoreName { get; set; }
        public string UserGuid { get; set; } = string.Empty;
        public string? EmployeeName { get; set; }
        public DateTime WorkDate { get; set; }
        public string PunchType { get; set; } = string.Empty;
        /// <summary>打卡时刻（分店当地时间）。</summary>
        public DateTime PunchTimeLocal { get; set; }
        /// <summary>离分店的距离（米），向上取整，所以报告里的数一定大于门槛。</summary>
        public int DistanceMeters { get; set; }
        /// <summary>手机自报的定位误差（米）；没上报为 null。</summary>
        public double? AccuracyMeters { get; set; }
        /// <summary>减去定位误差后就不超过门槛：可能只是定位不准，页面标「定位误差大」。</summary>
        public bool IsUncertain { get; set; }
        public double PunchLatitude { get; set; }
        public double PunchLongitude { get; set; }
        public double StoreLatitude { get; set; }
        public double StoreLongitude { get; set; }
    }
}
