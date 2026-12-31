using BlazorApp.Shared.DTOs;

namespace BlazorApp.Api.Interfaces;

/// <summary>
/// WPF 更新策略的定向写入、设备身份解析和受限目标选项查询。
/// </summary>
public interface IWpfAppReleaseTargetingService
{
    Task<ApiResponse<WpfUpdatePolicyDto>> SetPolicyAsync(
        WpfUpdatePolicyRequest request,
        string currentUser
    );

    Task<ApiResponse<WpfUpdateCheckResponse>> CheckUpdateAsync(
        string? channel,
        string? currentVersion,
        string? deviceId,
        string? authCode
    );

    /// <summary>额外推送规则列表（按匹配顺序），带每条规则和默认策略命中的机器统计。</summary>
    Task<ApiResponse<WpfUpdateRuleListResponse>> GetRulesAsync(string? channel);

    /// <summary>新增（ruleId 为空）或修改一条额外推送规则。</summary>
    Task<ApiResponse<WpfUpdateRuleDto>> SaveRuleAsync(
        string? channel,
        Guid? ruleId,
        WpfUpdateRuleRequest request,
        string currentUser
    );

    Task<ApiResponse<bool>> DeleteRuleAsync(
        string? channel,
        Guid ruleId,
        bool downgradeConfirmed,
        string currentUser
    );

    /// <summary>只读预览一次保存或删除会让哪些机器升级 / 降级。</summary>
    Task<ApiResponse<WpfUpdateRuleImpactDto>> PreviewRuleImpactAsync(
        string? channel,
        WpfUpdateRuleImpactRequest request
    );

    Task<ApiResponse<WpfUpdateTargetStoreOptionsResponse>> GetStoreOptionsAsync();

    Task<ApiResponse<PagedResult<WpfUpdateTargetDeviceOptionDto>>> GetDeviceOptionsAsync(
        int page,
        int pageSize,
        string? keyword
    );
}
