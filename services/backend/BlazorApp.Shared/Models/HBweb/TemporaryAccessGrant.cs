using SqlSugar;

namespace BlazorApp.Shared.Models
{
    /// <summary>
    /// 店长授给店员的「上班期间临时权限」：一行 = 某人在某店可以临时使用某个功能，直到到期日期。
    /// 有授权不等于现在能用——是否生效由 TemporaryAccessService 按打卡和闭店实时判断，这里只存授权本身。
    /// 收回只写 Revoked*，不删行；改期限 = 收回旧行再新建一行，所以谁在什么时候授过、收过都查得到。
    /// 表只由迁移 20261207.003-temporary-access-grant 建，实体不要加进 SqlSugarContext 的自动建表清单。
    /// </summary>
    [SugarTable("TemporaryAccessGrant")]
    public class TemporaryAccessGrant
    {
        [SugarColumn(IsPrimaryKey = true, Length = 50)]
        public string GrantGuid { get; set; } = string.Empty;

        [SugarColumn(Length = 50)]
        public string UserGuid { get; set; } = string.Empty;

        [SugarColumn(Length = 50)]
        public string StoreCode { get; set; } = string.Empty;

        /// <summary>功能标识，取值见 TemporaryAccessFeatures；清单里没有的标识一律不生效。</summary>
        [SugarColumn(Length = 50)]
        public string FeatureKey { get; set; } = string.Empty;

        /// <summary>授予那天（门店本地日期，时间恒为 0 点）。</summary>
        [SugarColumn(ColumnDataType = "date")]
        public DateTime ValidFrom { get; set; }

        /// <summary>到期日期（门店本地日期，含当天）；「仅今天」时等于 ValidFrom。</summary>
        [SugarColumn(ColumnDataType = "date")]
        public DateTime ExpiresOn { get; set; }

        public DateTime GrantedAtUtc { get; set; }

        [SugarColumn(Length = 50)]
        public string GrantedByUserGuid { get; set; } = string.Empty;

        [SugarColumn(Length = 200)]
        public string GrantedByName { get; set; } = string.Empty;

        [SugarColumn(IsNullable = true)]
        public DateTime? RevokedAtUtc { get; set; }

        [SugarColumn(Length = 50, IsNullable = true)]
        public string? RevokedByUserGuid { get; set; }

        [SugarColumn(Length = 200, IsNullable = true)]
        public string? RevokedByName { get; set; }
    }
}
