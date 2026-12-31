using BlazorApp.Api.Data;
using BlazorApp.Api.Interfaces;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.Notifications;

/// <summary>
/// 把接收范围展开成用户列表：指定用户、门店成员、全公司权限持有人三者取并集，统一过滤掉停用和已删除的账号。
/// 门店成员按 UserStore 关联计算（不只是主分店）；带权限要求时逐人复用 <see cref="IRoleService.UserHasPermissionAsync"/>，
/// 与接口鉴权同一口径，单店成员规模在几十人以内。全公司权限持有人先用集合查询缩小候选，再逐人用同一口径确认。
/// </summary>
internal sealed class NotificationRecipientResolver(
    SqlSugarContext context,
    IRoleService roleService,
    ILogger<NotificationRecipientResolver> logger
) : INotificationRecipientResolver
{
    private readonly ISqlSugarClient _db = context.Db;

    public async Task<IReadOnlyList<string>> ResolveAsync(
        NotificationAudience audience,
        CancellationToken cancellationToken = default
    )
    {
        var candidates = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        var explicitUserGuids = audience.UserGuids
            .Where(guid => !string.IsNullOrWhiteSpace(guid))
            .Select(guid => guid.Trim())
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();
        if (explicitUserGuids.Count > 0)
        {
            var activeExplicit = await _db.Queryable<User>()
                .Where(user => explicitUserGuids.Contains(user.UserGUID) && user.IsActive && !user.IsDeleted)
                .Select(user => user.UserGUID)
                .ToListAsync(cancellationToken);
            candidates.UnionWith(activeExplicit);
        }

        var storeCode = audience.StoreCode?.Trim();
        if (!string.IsNullOrEmpty(storeCode))
        {
            var storeMembers = await _db.Queryable<UserStore>()
                .InnerJoin<Store>((link, store) => link.StoreGUID == store.StoreGUID)
                .InnerJoin<User>((link, store, user) => link.UserGUID == user.UserGUID)
                .Where((link, store, user) =>
                    store.StoreCode == storeCode
                    && !store.IsDeleted
                    && !link.IsDeleted
                    && user.IsActive
                    && !user.IsDeleted)
                .Select((link, store, user) => user.UserGUID)
                .Distinct()
                .ToListAsync(cancellationToken);

            var permission = audience.RequiredPermission?.Trim();
            foreach (var userGuid in storeMembers)
            {
                if (string.IsNullOrEmpty(permission) || await HasPermissionAsync(userGuid, permission))
                {
                    candidates.Add(userGuid);
                }
            }
        }

        var holderPermission = audience.PermissionHolders?.Trim();
        if (!string.IsNullOrEmpty(holderPermission))
        {
            foreach (var userGuid in await FindPermissionHolderCandidatesAsync(holderPermission, cancellationToken))
            {
                // 先用集合查询缩小范围，再逐人走 UserHasPermissionAsync 定论：口径只认 RoleService 一处，
                // 候选查询即便比实际宽（例如角色已停用），也会在这一步被筛掉。
                if (await HasPermissionAsync(userGuid, holderPermission))
                {
                    candidates.Add(userGuid);
                }
            }
        }

        return candidates.OrderBy(guid => guid, StringComparer.Ordinal).ToList();
    }

    /// <summary>
    /// 全公司可能持有该权限的启用账号：超级管理员角色成员、角色里有该权限（含等价旧码）的成员、直接授权的人。
    /// 只做候选，不做定论（见调用处）。人数是总部管理员加被授权的人，通常十几个。
    /// </summary>
    private async Task<List<string>> FindPermissionHolderCandidatesAsync(
        string permission,
        CancellationToken cancellationToken
    )
    {
        var superAdminRoleNames = Permissions.SuperAdminRoleNames.ToArray();
        var codes = Permissions.GetEquivalentPermissionCodes(permission).Distinct(StringComparer.Ordinal).ToArray();
        var codesLower = codes.Select(code => code.ToLowerInvariant()).Distinct(StringComparer.Ordinal).ToArray();

        var grantedRoleGuids = await _db.Queryable<SysRolePermission>()
            .Where(item => !item.IsDeleted && codes.Contains(item.PermissionCode))
            .Select(item => item.RoleGuid)
            .Distinct()
            .ToListAsync(cancellationToken);
        var superRoleGuids = await _db.Queryable<Role>()
            .Where(role => role.IsActive && !role.IsDeleted && superAdminRoleNames.Contains(role.RoleName))
            .Select(role => role.RoleGUID)
            .ToListAsync(cancellationToken);
        var roleGuids = grantedRoleGuids.Concat(superRoleGuids).Distinct(StringComparer.OrdinalIgnoreCase).ToList();

        var users = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (roleGuids.Count > 0)
        {
            users.UnionWith(await _db.Queryable<UserRole>()
                .Where(link => !link.IsDeleted && roleGuids.Contains(link.RoleGUID))
                .Select(link => link.UserGUID)
                .Distinct()
                .ToListAsync(cancellationToken));
        }

        users.UnionWith(await _db.Queryable<SysUserPermission>()
            .Where(item => !item.IsDeleted && codesLower.Contains(item.PermissionCode.ToLower()))
            .Select(item => item.UserGuid)
            .Distinct()
            .ToListAsync(cancellationToken));

        if (users.Count == 0)
        {
            return [];
        }

        var userGuids = users.ToList();
        return await _db.Queryable<User>()
            .Where(user => userGuids.Contains(user.UserGUID) && user.IsActive && !user.IsDeleted)
            .Select(user => user.UserGUID)
            .ToListAsync(cancellationToken);
    }

    private async Task<bool> HasPermissionAsync(string userGuid, string permission)
    {
        var result = await roleService.UserHasPermissionAsync(userGuid, permission);
        if (!result.Success)
        {
            // 权限查询失败按「不发」处理：宁可漏发，也不把门店消息发给无权限的人。
            logger.LogWarning(
                "通知接收人权限判断失败，跳过该用户: User={UserGuid}, Permission={Permission}, Message={Message}",
                userGuid,
                permission,
                result.Message
            );
            return false;
        }

        return result.Data;
    }
}
