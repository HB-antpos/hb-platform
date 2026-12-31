namespace BlazorApp.Api.Features.EmployeeAvatars;

/// <summary>员工真实头像（配置节 EmployeeAvatar）。默认全关：关着时谁都看不到新头像，照旧显示字母。</summary>
public sealed class EmployeeAvatarOptions
{
    public const string SectionName = "EmployeeAvatar";

    public bool Enabled { get; set; }

    /// <summary>只对关联了这几家店的账号开放，分店代码用逗号隔开；留空 = 所有人。先开一家店试的时候用。</summary>
    public string? StoreCodes { get; set; }

    /// <summary>
    /// 从什么时候开始算补头像的期限，例如 2027-01-04T00:00:00+11:00；之后才开通的账号从开通那天算。
    /// 不填 = 没有期限，只提示缺头像。
    /// </summary>
    public DateTimeOffset? StartsAt { get; set; }

    public int DeadlineDays { get; set; } = 14;

    public EmployeeAvatarCheckOptions Check { get; set; } = new();

    internal string[] ParseStoreCodes() => (StoreCodes ?? string.Empty)
        .Split([',', ';', ' '], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
}

/// <summary>自动检查的门槛。起步放得比较宽：拿不准的交给店长看，不为难员工。试用时按真实照片再调。</summary>
public sealed class EmployeeAvatarCheckOptions
{
    /// <summary>脸高占照片高度的下限：再小就是离得太远。</summary>
    public double MinFaceHeight { get; set; } = 0.13;

    /// <summary>脸高占照片高度的上限：再大就只剩头，不是半身。</summary>
    public double MaxFaceHeight { get; set; } = 0.55;

    /// <summary>鼻尖偏离两眼正中多少（按两眼间距算）就算侧脸。</summary>
    public double MaxTurn { get; set; } = 0.38;

    /// <summary>头歪多少度算不正。</summary>
    public double MaxTiltDegrees { get; set; } = 22;

    /// <summary>脸上的平均亮度（0–255）。下限按深肤色留足余量，只拦几乎看不清的。</summary>
    public double MinBrightness { get; set; } = 40;

    public double MaxBrightness { get; set; } = 235;

    /// <summary>脸部清晰度（缩到同样大小后拉普拉斯方差），低于它算糊。</summary>
    public double MinSharpness { get; set; } = 12;
}
