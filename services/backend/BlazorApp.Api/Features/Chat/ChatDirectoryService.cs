using BlazorApp.Api.Data;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Features.Chat;

public interface IChatDirectoryService
{
    Task<ChatDirectoryDto> GetDirectoryAsync(CancellationToken cancellationToken);

    Task<ChatDirectoryUserLookupDto> GetUserAsync(string userGuid, CancellationToken cancellationToken);
}

/// <summary>
/// 群聊服务用的人员目录：能用 App 的账号、姓名、所属分店、四个群聊权限和角色等级，以及启用的分店。
/// 名字给的是显示用的（昵称加姓的首字母，没有昵称用名）；不给手机、邮箱等其他个人信息。目录只用来判断能不能用、选人时按分店筛，不决定谁在哪个群。
/// </summary>
internal sealed class ChatDirectoryService(
    SqlSugarContext context,
    ChatAccountReader accounts,
    TimeProvider timeProvider
) : IChatDirectoryService
{
    /// <summary>放进目录的权限。Chat.Intercom 不在内：目录一小时才整份同步一次，对讲要在查在班时实时判断。</summary>
    internal static readonly string[] DirectoryPermissions =
    [
        Permissions.Chat.Use,
        Permissions.Chat.ManageMembers,
        Permissions.Chat.ManageStoreGroup,
        Permissions.Chat.Admin,
        Permissions.Chat.Call,
    ];

    public async Task<ChatDirectoryDto> GetDirectoryAsync(CancellationToken cancellationToken)
    {
        var stores = await context.Db.Queryable<Store>()
            .Where(store => store.IsActive && !store.IsDeleted)
            .Select(store => new Store { StoreCode = store.StoreCode, StoreName = store.StoreName })
            .ToListAsync(cancellationToken);
        return new ChatDirectoryDto(
            timeProvider.GetUtcNow().UtcDateTime,
            stores
                .OrderBy(store => store.StoreCode, StringComparer.Ordinal)
                .Select(store => new ChatDirectoryStoreDto(store.StoreCode, store.StoreName))
                .ToList(),
            await BuildUsersAsync(null, cancellationToken)
        );
    }

    public async Task<ChatDirectoryUserLookupDto> GetUserAsync(string userGuid, CancellationToken cancellationToken)
    {
        var user = (await BuildUsersAsync([userGuid], cancellationToken)).FirstOrDefault();
        return new ChatDirectoryUserLookupDto(user?.UserGuid ?? userGuid, user != null, user);
    }

    private async Task<List<ChatDirectoryUserDto>> BuildUsersAsync(
        IReadOnlyCollection<string>? userGuids,
        CancellationToken cancellationToken
    )
    {
        var users = await accounts.GetEnabledUsersAsync(userGuids, cancellationToken);
        if (users.Count == 0)
        {
            return [];
        }

        var ids = users.Select(user => user.UserGUID).ToList();
        var storeRows = new List<UserStoreRow>();
        foreach (var chunk in ids.Chunk(ChatAccountReader.ChunkSize))
        {
            storeRows.AddRange(await context.Db.Queryable<UserStore>()
                .InnerJoin<Store>((link, store) => link.StoreGUID == store.StoreGUID)
                .Where((link, store) =>
                    chunk.Contains(link.UserGUID) && !link.IsDeleted && store.IsActive && !store.IsDeleted)
                .Select((link, store) => new UserStoreRow
                {
                    UserGuid = link.UserGUID,
                    StoreCode = store.StoreCode,
                    IsPrimary = link.IsPrimary,
                })
                .ToListAsync(cancellationToken));
        }

        var storesByUser = storeRows.ToLookup(row => row.UserGuid, StringComparer.OrdinalIgnoreCase);
        var permissions = await accounts.GetPermissionsAsync(ids, DirectoryPermissions, cancellationToken);
        var levels = await accounts.GetLevelsAsync(ids);
        return users
            .OrderBy(user => user.UserGUID, StringComparer.Ordinal)
            .Select(user => new ChatDirectoryUserDto(
                user.UserGUID,
                PersonNameFormatter.ChatName(user.Nickname, user.GivenName, user.FamilyName, user.FullName, user.Username),
                storesByUser[user.UserGUID]
                    // 同一家店有重复关联时合并，任意一条是「可管理」就算可管理。
                    .GroupBy(row => row.StoreCode, StringComparer.OrdinalIgnoreCase)
                    .Select(group => new ChatDirectoryUserStoreDto(group.Key, group.Any(row => row.IsPrimary)))
                    .OrderBy(store => store.StoreCode, StringComparer.Ordinal)
                    .ToList(),
                permissions.GetValueOrDefault(user.UserGUID) ?? [],
                levels.GetValueOrDefault(user.UserGUID)
            ))
            .ToList();
    }

    private sealed class UserStoreRow
    {
        public string UserGuid { get; set; } = string.Empty;

        public string StoreCode { get; set; } = string.Empty;

        public bool IsPrimary { get; set; }
    }
}
