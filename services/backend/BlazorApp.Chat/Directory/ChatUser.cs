namespace BlazorApp.Chat.Directory;

/// <summary>人员目录里的一个人。权限判断都集中在这里，接口和服务不各写一套。</summary>
/// <param name="RoleLevel">主后台角色管理里的等级，多个角色取最高。禁言只能禁等级比自己低的人；主后台没给时是 0。</param>
/// <param name="PrimaryStoreCodes">
/// 他管理的全部分店，可能不止一家。主后台存的是 UserStore.IsPrimary，名字叫「主分店」，后台界面上就是「可管理」，店长角色也由它派生。
/// </param>
/// <param name="CanCall">能视频、语音通话，打和接都要有。</param>
public sealed record ChatUser(
    string UserGuid,
    string DisplayName,
    bool IsEnabled,
    bool CanUse,
    bool CanManageMembers,
    bool CanManageStoreGroup,
    bool IsAdmin,
    DateTimeOffset SyncedAt,
    IReadOnlyList<string> StoreCodes,
    IReadOnlyList<string> PrimaryStoreCodes,
    int RoleLevel = 0,
    bool CanCall = false)
{
    /// <summary>私聊对他开放时才有；空 = 现在不能用私聊。由 <see cref="Auth.ActiveChatUserHandler"/> 按配置补上，目录里没有这一项。</summary>
    public DirectScope? DirectScope { get; init; }

    /// <summary>
    /// 主后台的管理员角色。<see cref="IsAdmin"/> 只看 Chat.Admin 这个权限码，后台可以单独授给别人，所以还要看等级：
    /// 主后台里管理员角色至少是 100，其他内置角色最高 80。
    /// </summary>
    public bool IsSuperAdmin => IsAdmin && RoleLevel >= 100;

    /// <summary>店长及以上。别人不能关掉接收他的私聊消息。</summary>
    public bool IsManager => IsAdmin || CanManageMembers;

    /// <summary>店长，不含总部。拉人只限 <see cref="PrimaryStoreCodes"/> 这几家店的人，私聊还能找同群的人。</summary>
    public bool IsStoreManager => CanManageMembers && !IsAdmin;

    /// <summary>能不能管这个门店群（群公告、禁言、撤回别人的消息）：总部都能管，店长只管自己的主分店。</summary>
    public bool CanManageStoreGroupOf(string? storeCode) =>
        IsAdmin || (CanManageStoreGroup && storeCode != null && PrimaryStoreCodes.Contains(storeCode));
}

/// <summary>私聊开放给哪些人。</summary>
/// <param name="StoreCodes">只开放给这几家店的人（试用）；空 = 所有人。</param>
public sealed record DirectScope(IReadOnlyList<string>? StoreCodes);

/// <summary>权限码与主后台 Permissions.Chat 一致。Chat.Intercom 不在目录里，对讲查在班时一起查。</summary>
internal static class ChatPermissionCodes
{
    public const string Use = "Chat.Use";
    public const string ManageMembers = "Chat.ManageMembers";
    public const string ManageStoreGroup = "Chat.ManageStoreGroup";
    public const string Admin = "Chat.Admin";
    public const string Call = "Chat.Call";
}
