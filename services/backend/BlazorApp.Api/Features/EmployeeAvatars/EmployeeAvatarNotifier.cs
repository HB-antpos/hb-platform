using BlazorApp.Api.Data;
using BlazorApp.Api.Features.Notifications;
using BlazorApp.Api.Interfaces;
using BlazorApp.Api.Services;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.Models;
using Microsoft.Extensions.Options;
using SqlSugar;

namespace BlazorApp.Api.Features.EmployeeAvatars;

/// <summary>头像的通知：交了 → 能审的人，审完 → 本人。都在事务提交后调用，永远不抛异常；文案是英文，不带照片和退回留言。</summary>
public interface IEmployeeAvatarNotifier
{
    Task NotifySubmittedAsync(EmployeeAvatarSubmission submission, User user);

    Task RevokeSubmittedAsync(string submissionId);

    Task NotifyDecidedAsync(EmployeeAvatarSubmission submission, bool approved);
}

internal sealed class EmployeeAvatarNotifier(
    SqlSugarContext context,
    INotificationPublisher publisher,
    IRoleService roleService,
    IOptionsMonitor<EmployeeAvatarOptions> options,
    ILogger<EmployeeAvatarNotifier> logger) : IEmployeeAvatarNotifier
{
    private const string Creator = "system:employee-avatar";
    private readonly ISqlSugarClient _db = context.Db;

    public async Task NotifySubmittedAsync(EmployeeAvatarSubmission submission, User user)
    {
        try
        {
            var reviewers = await FindReviewersAsync(user.UserGUID);
            if (reviewers.Count == 0)
            {
                logger.LogWarning("头像没有可通知的审核人: Submission={Id}", submission.Id);
                return;
            }

            var name = EmployeeAvatarService.DisplayName(user);
            await publisher.PublishAsync(new NotificationPublishRequest
            {
                Type = AppNotificationTypes.AvatarSubmitted,
                Title = "New profile photo to review",
                Body = $"{(name.Length > 80 ? name[..80] : name)} submitted a profile photo.",
                Audience = NotificationAudience.ForUsers([.. reviewers]),
                Data = new Dictionary<string, string> { ["submissionId"] = submission.Id },
                DedupeKey = SubmittedKey(submission.Id),
                CreatedBy = Creator,
            });
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "头像提交通知发布失败，不影响提交: Submission={Id}", submission.Id);
        }
    }

    public async Task RevokeSubmittedAsync(string submissionId)
    {
        try
        {
            await publisher.RevokeAsync(SubmittedKey(submissionId));
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "头像待审通知撤回失败: Submission={Id}", submissionId);
        }
    }

    public async Task NotifyDecidedAsync(EmployeeAvatarSubmission submission, bool approved)
    {
        try
        {
            await publisher.PublishAsync(new NotificationPublishRequest
            {
                Type = AppNotificationTypes.AvatarDecided,
                Title = approved ? "Profile photo approved" : "Profile photo needs a retake",
                Body = approved
                    ? "Your profile photo is now visible to your colleagues."
                    : "Your profile photo was not approved. Open the app to see why and take a new one.",
                Audience = NotificationAudience.ForUsers(submission.UserGUID),
                Data = new Dictionary<string, string> { ["submissionId"] = submission.Id, ["approved"] = approved ? "true" : "false" },
                DedupeKey = $"avatar:decided:{submission.Id}",
                CreatedBy = Creator,
            });
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "头像审核结果通知发布失败，不影响审核: Submission={Id}", submission.Id);
        }
    }

    /// <summary>普通员工 → 他所在分店的店长；店长、仓库经理、管理员，或店里没有能审的店长 → 其他管理员。</summary>
    internal async Task<List<string>> FindReviewersAsync(string userGuid)
    {
        var protectedRoles = EmployeeProfileSensitiveChangeService.ProtectedTargetRoleAliases;
        var isProtected = await _db.Queryable<UserRole>()
            .InnerJoin<Role>((link, role) => link.RoleGUID == role.RoleGUID)
            .Where((link, role) => link.UserGUID == userGuid && !link.IsDeleted && !role.IsDeleted && protectedRoles.Contains(role.RoleName))
            .AnyAsync();
        if (!isProtected)
        {
            var managerRoles = Permissions.StoreManagerRoleNames;
            var managers = await _db.Queryable<UserStore>()
                .InnerJoin<UserStore>((mine, theirs) => mine.StoreGUID == theirs.StoreGUID)
                .InnerJoin<Store>((mine, theirs, shop) => mine.StoreGUID == shop.StoreGUID)
                .InnerJoin<User>((mine, theirs, shop, manager) => theirs.UserGUID == manager.UserGUID)
                .Where((mine, theirs, shop, manager) => mine.UserGUID == userGuid && !mine.IsDeleted
                    && theirs.IsPrimary && !theirs.IsDeleted && !shop.IsDeleted
                    && manager.IsActive && !manager.IsDeleted && manager.UserGUID != userGuid
                    && SqlFunc.Subqueryable<UserRole>()
                        .InnerJoin<Role>((link, role) => link.RoleGUID == role.RoleGUID)
                        .Where((link, role) => link.UserGUID == manager.UserGUID && !link.IsDeleted && !role.IsDeleted
                            && role.IsActive && managerRoles.Contains(role.RoleName))
                        .Any())
                .Select((mine, theirs, shop, manager) => manager.UserGUID)
                .Distinct()
                .ToListAsync();
            // 和 EmployeeAvatarService.ResolveReviewerAsync 一致：试用期间只通知试用范围里的店长。
            managers = managers.Count == 0 ? managers : await EmployeeAvatarScope.RequiredUsers(_db, options.CurrentValue)
                .Where(user => managers.Contains(user.UserGUID)).Select(user => user.UserGUID).ToListAsync();
            var allowed = new List<string>();
            foreach (var manager in managers)
            {
                if (await roleService.UserHasPermissionAsync(manager, Permissions.EmployeeProfiles.ReviewAvatarManagedStore) is { Success: true, Data: true })
                {
                    allowed.Add(manager);
                }
            }

            if (allowed.Count > 0)
            {
                return allowed;
            }
        }

        var adminRoles = Permissions.SuperAdminRoleNames;
        return await _db.Queryable<UserRole>()
            .InnerJoin<Role>((link, role) => link.RoleGUID == role.RoleGUID)
            .InnerJoin<User>((link, role, admin) => link.UserGUID == admin.UserGUID)
            .Where((link, role, admin) => !link.IsDeleted && !role.IsDeleted && role.IsActive && adminRoles.Contains(role.RoleName)
                && admin.IsActive && !admin.IsDeleted && admin.UserGUID != userGuid)
            .Select((link, role, admin) => admin.UserGUID)
            .Distinct()
            .ToListAsync();
    }

    private static string SubmittedKey(string id) => $"avatar:submitted:{id}";
}
