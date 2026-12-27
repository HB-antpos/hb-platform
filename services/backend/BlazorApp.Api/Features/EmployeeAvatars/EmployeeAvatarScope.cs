using System.Security.Claims;
using BlazorApp.Api.Services;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.EmployeeAvatars;

/// <summary>谁要交头像、谁能审谁。判断只写在这里，接口、通知和名单共用。</summary>
internal static class EmployeeAvatarScope
{
    // 只有订货角色的是分店共用的订货账号，不对应某一个人，不要求交头像。
    private static readonly string[] SharedAccountRoles = ["order", "订货员"];

    /// <summary>审核人。管理员审所有人；店长只审 StoreGuids（自己管理的分店）里的。</summary>
    internal sealed record Reviewer(string UserGuid, bool IsAdmin, string[] StoreGuids);

    /// <summary>这项要求对哪些账号开放：启用、不是共用订货账号；配了试用分店时还要关联其中一家（不管是不是还关联别的店）。</summary>
    internal static ISugarQueryable<User> RequiredUsers(ISqlSugarClient db, EmployeeAvatarOptions options)
    {
        // SqlSugar 表达式里不能直接引用私有静态字段，先取成局部变量。
        var shared = SharedAccountRoles;
        var query = db.Queryable<User>()
            .Where(user => user.IsActive && !user.IsDeleted
                && SqlFunc.Subqueryable<UserRole>()
                    .InnerJoin<Role>((link, role) => link.RoleGUID == role.RoleGUID)
                    .Where((link, role) => link.UserGUID == user.UserGUID && !link.IsDeleted && !role.IsDeleted
                        && !shared.Contains(role.RoleName.ToLower()))
                    .Any());
        var codes = options.ParseStoreCodes();
        return codes.Length == 0
            ? query
            : query.Where(user => SqlFunc.Subqueryable<UserStore>()
                .InnerJoin<Store>((link, store) => link.StoreGUID == store.StoreGUID)
                .Where((link, store) => link.UserGUID == user.UserGUID && !link.IsDeleted && !store.IsDeleted
                    && codes.Contains(store.StoreCode))
                .Any());
    }

    /// <summary>
    /// 只留这个审核人能审的。谁都不能审自己；管理员审其他所有人；
    /// 店长只审自己管理的分店里的普通员工，店长、仓库经理和管理员的照片由管理员审。
    /// </summary>
    internal static ISugarQueryable<User> ReviewableBy(this ISugarQueryable<User> users, Reviewer reviewer)
    {
        var self = reviewer.UserGuid;
        users = users.Where(user => user.UserGUID != self);
        if (reviewer.IsAdmin)
        {
            return users;
        }

        var stores = reviewer.StoreGuids;
        var protectedRoles = EmployeeProfileSensitiveChangeService.ProtectedTargetRoleAliases;
        return users.Where(user =>
            SqlFunc.Subqueryable<UserStore>()
                .Where(link => link.UserGUID == user.UserGUID && !link.IsDeleted && stores.Contains(link.StoreGUID))
                .Any()
            && !SqlFunc.Subqueryable<UserRole>()
                .InnerJoin<Role>((link, role) => link.RoleGUID == role.RoleGUID)
                .Where((link, role) => link.UserGUID == user.UserGUID && !link.IsDeleted && !role.IsDeleted
                    && protectedRoles.Contains(role.RoleName))
                .Any());
    }

    internal static bool HasAnyRole(ClaimsPrincipal? principal, IEnumerable<string> roles) =>
        principal != null && roles.Any(role => principal.Claims.Any(claim =>
            claim.Type is ClaimTypes.Role or "role" && string.Equals(claim.Value, role, StringComparison.OrdinalIgnoreCase)));
}
