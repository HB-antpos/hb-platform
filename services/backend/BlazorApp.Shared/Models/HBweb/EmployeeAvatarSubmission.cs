using SqlSugar;

namespace BlazorApp.Shared.Models;

/// <summary>
/// 员工真实头像的一次提交（表由迁移 20261227.001-employee-avatar-submission 创建，不进自动建表清单）。
/// 每人最多一条待审、一条现行；照片是私有对象，只存对象键，不存地址。
/// 只用来给同事认人：不写入、也不读取人脸登记（FaceEnrollment），不提取人脸特征。
/// </summary>
[SugarTable("EmployeeAvatarSubmission")]
public sealed class EmployeeAvatarSubmission
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string Id { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 50)]
    public string UserGUID { get; set; } = string.Empty;

    /// <summary>取值见 <see cref="EmployeeAvatarStatuses"/>。</summary>
    [SugarColumn(IsNullable = false, Length = 20)]
    public string Status { get; set; } = EmployeeAvatarStatuses.Pending;

    /// <summary>3:4 半身图的对象键。照片删掉以后记录还在，用 <see cref="PhotosDeletedAtUtc"/> 判断还有没有图。</summary>
    [SugarColumn(IsNullable = false, Length = 300)]
    public string PhotoKey { get; set; } = string.Empty;

    /// <summary>1:1 头肩小图的对象键。</summary>
    [SugarColumn(IsNullable = false, Length = 300)]
    public string ThumbKey { get; set; } = string.Empty;

    /// <summary>false = 自动检查当时出了故障，没检查就放行了，审核的人要看仔细。</summary>
    [SugarColumn(IsNullable = false)]
    public bool AutoChecked { get; set; }

    /// <summary>自动检查没过、员工连续几次后仍要求交审时，留下没过的原因代码（逗号隔开）。</summary>
    [SugarColumn(IsNullable = true, Length = 300)]
    public string? CheckIssues { get; set; }

    [SugarColumn(IsNullable = false)]
    public DateTime SubmittedAtUtc { get; set; }

    [SugarColumn(IsNullable = true)]
    public DateTime? DecidedAtUtc { get; set; }

    [SugarColumn(IsNullable = true, Length = 50)]
    public string? DecidedByUserGuid { get; set; }

    [SugarColumn(IsNullable = true, Length = 200)]
    public string? DecidedByName { get; set; }

    /// <summary>取值见 <see cref="EmployeeAvatarRejectReasons"/>。</summary>
    [SugarColumn(IsNullable = true, Length = 30)]
    public string? RejectReason { get; set; }

    [SugarColumn(IsNullable = true, Length = 300)]
    public string? RejectNote { get; set; }

    /// <summary>不再是待审或现行的时间（退回、换下、撤回、撤下）；从这时起算多久删照片。</summary>
    [SugarColumn(IsNullable = true)]
    public DateTime? EndedAtUtc { get; set; }

    [SugarColumn(IsNullable = true)]
    public DateTime? PhotosDeletedAtUtc { get; set; }
}

public static class EmployeeAvatarStatuses
{
    public const string Pending = "Pending";

    /// <summary>现行头像，同事看到的就是它。</summary>
    public const string Approved = "Approved";

    public const string Rejected = "Rejected";

    /// <summary>被新的一张换下。</summary>
    public const string Superseded = "Superseded";

    /// <summary>审核前本人撤回。</summary>
    public const string Withdrawn = "Withdrawn";

    /// <summary>通过以后撤下：本人撤下，或离职停用后系统清理。</summary>
    public const string Removed = "Removed";
}

public static class EmployeeAvatarRejectReasons
{
    public const string NotSelf = "NotSelf";
    public const string FaceCovered = "FaceCovered";
    public const string NotHalfBody = "NotHalfBody";
    public const string DarkOrBlurry = "DarkOrBlurry";
    public const string PhotoOfPhoto = "PhotoOfPhoto";
    public const string Other = "Other";

    public static readonly string[] All = [NotSelf, FaceCovered, NotHalfBody, DarkOrBlurry, PhotoOfPhoto, Other];
}
