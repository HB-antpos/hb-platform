using BlazorApp.Api.Data;
using BlazorApp.Api.Services;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.Chat;

/// <summary>
/// 一次查一批账号：能不能用 App、有哪些权限。人员目录和查在班共用，保证两边对「账号是否启用」「有没有权限」说法一致。
/// </summary>
internal sealed class ChatAccountReader(SqlSugarContext context)
{
    /// <summary>IN 列表分块，避免超过数据库的参数上限。</summary>
    internal const int ChunkSize = 500;

    /// <summary>
    /// 能用 App 的账号：启用、没删除、没有被标记「不允许登录」。<paramref name="userGuids"/> 为空时查全部。
    /// </summary>
    public async Task<List<User>> GetEnabledUsersAsync(
        IReadOnlyCollection<string>? userGuids,
        CancellationToken cancellationToken
    )
    {
        if (userGuids == null)
        {
            return await EnabledUsers().ToListAsync(cancellationToken);
        }

        var users = new List<User>();
        foreach (var chunk in userGuids.Chunk(ChunkSize))
        {
            users.AddRange(await EnabledUsers().Where(user => chunk.Contains(user.UserGUID)).ToListAsync(cancellationToken));
        }

        return users;

        ISugarQueryable<User> EnabledUsers() => context.Db.Queryable<User>()
            .Where(user => user.IsActive && !user.IsDeleted)
            .Where(user => SqlFunc.Subqueryable<UserLoginRestriction>()
                .Where(restriction => restriction.UserGUID == user.UserGUID)
                .NotAny())
            // 只取用得上的列，密码哈希等不读出来。
            .Select(user => new User
            {
                UserGUID = user.UserGUID,
                Username = user.Username,
                FullName = user.FullName,
                GivenName = user.GivenName,
                FamilyName = user.FamilyName,
                Nickname = user.Nickname,
            });
    }

    /// <summary>
    /// 这批人各自持有 <paramref name="permissionCodes"/> 里的哪些。口径与 RoleService.UserHasPermissionAsync 一致：
    /// 超级管理员角色全有；直接授权不分大小写；角色授权要求角色启用；等价旧码也算。
    /// 那个方法一次只查一人一码，整份目录要查上千次，所以这里用集合查询重写，由测试逐人比对两边结果。
    /// </summary>
    public async Task<IReadOnlyDictionary<string, IReadOnlyList<string>>> GetPermissionsAsync(
        IReadOnlyCollection<string> userGuids,
        IReadOnlyList<string> permissionCodes,
        CancellationToken cancellationToken
    )
    {
        var superAdminRoleNames = Permissions.SuperAdminRoleNames.ToArray();
        // 等价码 → 要返回的权限码；直接授权不分大小写，所以统一用小写当键。
        var equivalents = permissionCodes
            .SelectMany(code => Permissions.GetEquivalentPermissionCodes(code).Select(item => (Equivalent: item, Code: code)))
            .ToList();
        var exactCodes = equivalents.Select(item => item.Equivalent).Distinct(StringComparer.Ordinal).ToArray();
        var lowerCodes = exactCodes.Select(code => code.ToLowerInvariant()).Distinct(StringComparer.Ordinal).ToArray();

        var granted = new Dictionary<string, HashSet<string>>(StringComparer.OrdinalIgnoreCase);
        foreach (var chunk in userGuids.Chunk(ChunkSize))
        {
            var superAdmins = await context.Db.Queryable<UserRole>()
                .InnerJoin<Role>((link, role) => link.RoleGUID == role.RoleGUID)
                .Where((link, role) =>
                    chunk.Contains(link.UserGUID)
                    && !link.IsDeleted
                    && role.IsActive
                    && !role.IsDeleted
                    && superAdminRoleNames.Contains(role.RoleName))
                .Select((link, role) => link.UserGUID)
                .Distinct()
                .ToListAsync(cancellationToken);
            foreach (var userGuid in superAdmins)
            {
                Add(userGuid, permissionCodes);
            }

            var direct = await context.Db.Queryable<SysUserPermission>()
                .Where(item =>
                    chunk.Contains(item.UserGuid)
                    && !item.IsDeleted
                    && lowerCodes.Contains(item.PermissionCode.ToLower()))
                .Select(item => new GrantRow { UserGuid = item.UserGuid, Code = item.PermissionCode })
                .ToListAsync(cancellationToken);
            foreach (var row in direct)
            {
                Add(row.UserGuid, Resolve(row.Code));
            }

            var viaRole = await context.Db.Queryable<UserRole>()
                .InnerJoin<Role>((link, role) => link.RoleGUID == role.RoleGUID)
                .InnerJoin<SysRolePermission>((link, role, grant) => link.RoleGUID == grant.RoleGuid)
                .Where((link, role, grant) =>
                    chunk.Contains(link.UserGUID)
                    && !link.IsDeleted
                    && role.IsActive
                    && !role.IsDeleted
                    && !grant.IsDeleted
                    && exactCodes.Contains(grant.PermissionCode))
                .Select((link, role, grant) => new GrantRow { UserGuid = link.UserGUID, Code = grant.PermissionCode })
                .ToListAsync(cancellationToken);
            foreach (var row in viaRole)
            {
                Add(row.UserGuid, Resolve(row.Code));
            }
        }

        return granted.ToDictionary(
            pair => pair.Key,
            pair => (IReadOnlyList<string>)permissionCodes.Where(pair.Value.Contains).ToList(),
            StringComparer.OrdinalIgnoreCase
        );

        IEnumerable<string> Resolve(string code) => equivalents
            .Where(item => string.Equals(item.Equivalent, code, StringComparison.OrdinalIgnoreCase))
            .Select(item => item.Code);

        void Add(string userGuid, IEnumerable<string> codes)
        {
            if (!granted.TryGetValue(userGuid, out var set))
            {
                granted[userGuid] = set = new HashSet<string>(StringComparer.Ordinal);
            }

            set.UnionWith(codes);
        }
    }

    /// <summary>
    /// 这批人各自的角色等级。算法直接用账号管理那一套（<see cref="UserAccessMutationSecurity.GetUserLevelsAsync"/>），
    /// 群聊里「谁能禁言谁」和后台「谁能改谁的账号」才不会各说各的。没有有效角色的人不在结果里，按 0 算。
    /// </summary>
    public async Task<IReadOnlyDictionary<string, int>> GetLevelsAsync(IReadOnlyCollection<string> userGuids)
    {
        var levels = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        foreach (var chunk in userGuids.Chunk(ChunkSize))
        {
            foreach (var (userGuid, level) in await UserAccessMutationSecurity.GetUserLevelsAsync(context.Db, chunk))
            {
                levels[userGuid] = level;
            }
        }

        return levels;
    }

    private sealed class GrantRow
    {
        public string UserGuid { get; set; } = string.Empty;

        public string Code { get; set; } = string.Empty;
    }
}
