namespace BlazorApp.Shared.DTOs;

/// <summary>自动检查的结果。没过也不保存照片。</summary>
public sealed class EmployeeAvatarCheckDto
{
    public bool Passed { get; set; }

    /// <summary>false = 检查服务这时不可用，没检查就放行。</summary>
    public bool AutoChecked { get; set; }

    /// <summary>没过的原因代码，客户端翻成文字。</summary>
    public List<string> Issues { get; set; } = [];

    /// <summary>通过时给出裁好的小头像（base64 JPEG），本人提交前先看同事平时看到的样子。</summary>
    public string? ThumbBase64 { get; set; }
}

/// <summary>我的头像现在是什么情况。</summary>
public sealed class EmployeeAvatarMineDto
{
    /// <summary>这项要求对我开放了没有。false 时客户端完全按旧样子显示。</summary>
    public bool Enabled { get; set; }

    /// <summary>None / Pending / Approved / Rejected。Pending 时可能同时还有一张现行头像。</summary>
    public string Status { get; set; } = "None";

    public string? SubmissionId { get; set; }

    /// <summary>补头像的最后期限；为空 = 没有期限。过期只提醒，不限制任何功能。</summary>
    public DateTime? DueAtUtc { get; set; }

    /// <summary>已有现行头像（同事看得到）。</summary>
    public bool HasCurrent { get; set; }

    public string? CurrentThumbUrl { get; set; }
    public string? CurrentPhotoUrl { get; set; }
    public string? PendingPhotoUrl { get; set; }
    public DateTime? SubmittedAtUtc { get; set; }
    public DateTime? DecidedAtUtc { get; set; }
    public string? RejectReason { get; set; }
    public string? RejectNote { get; set; }

    /// <summary>退回的人。</summary>
    public string? DecidedByName { get; set; }
}

public sealed class EmployeeAvatarThumbnailsRequest
{
    public List<string> UserGuids { get; set; } = [];
}

public sealed class EmployeeAvatarThumbnailsDto
{
    /// <summary>对当前用户开放了没有。false 时客户端不用再问。</summary>
    public bool Enabled { get; set; }

    public List<EmployeeAvatarThumbnailDto> Items { get; set; } = [];
}

public sealed class EmployeeAvatarThumbnailDto
{
    public string UserGuid { get; set; } = string.Empty;
    public string Url { get; set; } = string.Empty;
}

public sealed class EmployeeAvatarPhotoDto
{
    /// <summary>没有现行头像时为空。</summary>
    public string? Url { get; set; }
}

public sealed class EmployeeAvatarReviewItemDto
{
    public string Id { get; set; } = string.Empty;
    public string UserGuid { get; set; } = string.Empty;
    public string DisplayName { get; set; } = string.Empty;
    public string? FullName { get; set; }
    public string Username { get; set; } = string.Empty;
    public List<string> StoreNames { get; set; } = [];
    public string Status { get; set; } = string.Empty;
    public DateTime SubmittedAtUtc { get; set; }
    public bool AutoChecked { get; set; }
    public List<string> CheckIssues { get; set; } = [];
    public string? ThumbUrl { get; set; }
    public string? PhotoUrl { get; set; }

    /// <summary>这个人现在用的头像，给审核的人对照；第一次提交时为空。</summary>
    public string? CurrentPhotoUrl { get; set; }
    public DateTime? DecidedAtUtc { get; set; }
    public string? DecidedByName { get; set; }
}

/// <summary>还没有头像、也没有待审照片的人。</summary>
public sealed class EmployeeAvatarMissingDto
{
    public string UserGuid { get; set; } = string.Empty;
    public string DisplayName { get; set; } = string.Empty;
    public string? FullName { get; set; }
    public string Username { get; set; } = string.Empty;
    public List<string> StoreNames { get; set; } = [];
    public DateTime? DueAtUtc { get; set; }

    /// <summary>最近一次是被退回的。</summary>
    public bool LastRejected { get; set; }
}

public sealed class EmployeeAvatarReviewSummaryDto
{
    public bool Enabled { get; set; }
    public int PendingCount { get; set; }
    public int MissingCount { get; set; }
}

public sealed class EmployeeAvatarRejectRequest
{
    public string? Reason { get; set; }
    public string? Note { get; set; }
}
