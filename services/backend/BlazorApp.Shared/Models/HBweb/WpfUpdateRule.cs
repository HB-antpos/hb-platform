using SqlSugar;

namespace BlazorApp.Shared.Models.HBweb
{
    /// <summary>
    /// WPF 收银端推送的额外规则：在默认策略（WpfUpdatePolicy）之外，给指定分店或指定机器单独定目标版本。
    /// 表由迁移 20270101.001-wpf-update-rule 创建，不进自动建表清单。
    /// </summary>
    [SugarTable("WpfUpdateRule")]
    public class WpfUpdateRule
    {
        [SugarColumn(IsPrimaryKey = true, IsIdentity = false)]
        public Guid Id { get; set; } = Guid.NewGuid();

        [SugarColumn(Length = 80, IsNullable = false)]
        public string Channel { get; set; } = "production";

        [SugarColumn(Length = 100, IsNullable = false)]
        public string Name { get; set; } = string.Empty;

        [SugarColumn(Length = 80, IsNullable = false)]
        public string TargetVersion { get; set; } = string.Empty;

        [SugarColumn(Length = 80, IsNullable = true)]
        public string? MinimumSupportedVersion { get; set; }

        [SugarColumn(IsNullable = false)]
        public bool ForceUpdate { get; set; }

        /// <summary>只有 stores（指定分店）和 devices（指定机器）两种；「全部机器」只属于默认策略。</summary>
        [SugarColumn(Length = 16, IsNullable = false)]
        public string TargetScope { get; set; } = "stores";

        [SugarColumn(IsNullable = false)]
        public DateTime CreatedAtUtc { get; set; }

        [SugarColumn(Length = 100, IsNullable = false)]
        public string CreatedBy { get; set; } = string.Empty;

        [SugarColumn(IsNullable = false)]
        public DateTime UpdatedAtUtc { get; set; }

        [SugarColumn(Length = 100, IsNullable = false)]
        public string UpdatedBy { get; set; } = string.Empty;
    }

    /// <summary>
    /// 规则指定的一家分店或一台机器。带上 Channel 是为了让数据库唯一索引拦住
    /// 「同一渠道里一家分店 / 一台机器出现在两条规则里」。
    /// </summary>
    [SugarTable("WpfUpdateRuleTarget")]
    public class WpfUpdateRuleTarget
    {
        [SugarColumn(IsPrimaryKey = true, IsIdentity = false)]
        public Guid Id { get; set; } = Guid.NewGuid();

        [SugarColumn(IsNullable = false)]
        public Guid RuleId { get; set; }

        [SugarColumn(Length = 80, IsNullable = false)]
        public string Channel { get; set; } = "production";

        [SugarColumn(Length = 100, IsNullable = true)]
        public string? StoreGuid { get; set; }

        [SugarColumn(IsNullable = true)]
        public int? DeviceRegistrationId { get; set; }

        [SugarColumn(IsNullable = false)]
        public DateTime CreatedAtUtc { get; set; }
    }
}
