namespace BlazorApp.Shared.DTOs
{
    /// <summary>临时权限此刻的状态；同一个授权一天里会随打卡和闭店来回变化。</summary>
    public static class TemporaryAccessStatuses
    {
        /// <summary>使用中：已打卡上班，门店没闭店。</summary>
        public const string Active = "active";

        /// <summary>今天还没在这家店打卡上班。</summary>
        public const string WaitingClockIn = "waitingClockIn";

        /// <summary>已打卡下班（含午休离店）；当天再打卡上班会自动恢复。</summary>
        public const string ClockedOut = "clockedOut";

        /// <summary>人还没下班，但门店收银机都已日结。</summary>
        public const string StoreClosed = "storeClosed";
    }

    /// <summary>当前用户自己的临时权限（当前用户接口的 temporaryAccess 字段），不混进 permissions。</summary>
    public sealed class TemporaryAccessItemDto
    {
        public string FeatureKey { get; set; } = string.Empty;

        /// <summary>移动端页面路由名，与菜单的 routeName 一致。</summary>
        public string RouteName { get; set; } = string.Empty;
        public string StoreCode { get; set; } = string.Empty;
        public string StoreName { get; set; } = string.Empty;
        public string Status { get; set; } = TemporaryAccessStatuses.WaitingClockIn;

        /// <summary>到期日期（门店本地，含当天），yyyy-MM-dd。</summary>
        public string ExpiresOn { get; set; } = string.Empty;

        /// <summary>今天是最后一天。</summary>
        public bool ExpiresToday { get; set; }
    }

    /// <summary>店长查看某个店员在某家店的临时权限。</summary>
    public sealed class StoreUserTemporaryAccessDto
    {
        /// <summary>服务端总开关；关着时授权不生效，也不能新授。</summary>
        public bool Enabled { get; set; }
        public string StoreCode { get; set; } = string.Empty;

        /// <summary>门店今天的日期，yyyy-MM-dd；选到期日期以它为准，不用手机的日期。</summary>
        public string StoreToday { get; set; } = string.Empty;

        /// <summary>到期日期最晚能选到哪天，yyyy-MM-dd。</summary>
        public string MaxExpiresOn { get; set; } = string.Empty;
        public List<StoreUserTemporaryAccessFeatureDto> Features { get; set; } = new();
    }

    public sealed class StoreUserTemporaryAccessFeatureDto
    {
        public string FeatureKey { get; set; } = string.Empty;

        /// <summary>店员本来就有这个功能的正式权限，不需要临时授权。</summary>
        public bool HasPermanentAccess { get; set; }

        /// <summary>当前操作人能不能授予：只能授予自己本来就有的功能。</summary>
        public bool CanGrant { get; set; }

        /// <summary>没有生效中的授权时为 null。</summary>
        public StoreUserTemporaryAccessGrantDto? Grant { get; set; }
    }

    public sealed class StoreUserTemporaryAccessGrantDto
    {
        public string Status { get; set; } = TemporaryAccessStatuses.WaitingClockIn;
        public string ExpiresOn { get; set; } = string.Empty;
        public bool ExpiresToday { get; set; }
        public string GrantedByName { get; set; } = string.Empty;
        public DateTime GrantedAtUtc { get; set; }
    }

    public sealed class GrantTemporaryAccessRequest
    {
        public string StoreCode { get; set; } = string.Empty;

        /// <summary>到期日期 yyyy-MM-dd（含当天）；不传 = 仅今天。没有「长期有效」这个选项。</summary>
        public string? ExpiresOn { get; set; }
    }
}
