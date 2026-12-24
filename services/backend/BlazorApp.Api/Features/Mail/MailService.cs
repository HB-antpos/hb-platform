using BlazorApp.Api.Data;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Microsoft.Extensions.Options;
using MimeKit;
using SqlSugar;

namespace BlazorApp.Api.Features.Mail;

public interface IMailService
{
    // ── 网页后台（Mail.Manage）：只管接入状态和发信记录，看不到任何邮件内容 ──
    Task<ApiResponse<List<StoreMailAccountAdminDto>>> ListStoreAccountsAsync(CancellationToken ct);
    Task<ApiResponse<StoreMailAccountAdminDto>> UpsertStoreAccountAsync(MailActor actor, StoreMailAccountRequest? request, CancellationToken ct);
    Task<ApiResponse<StoreMailAccountAdminDto>> SetStoreAccountDisabledAsync(MailActor actor, string? id, bool disabled, CancellationToken ct);
    Task<ApiResponse<List<MailSendJobDto>>> ListSendJobsAsync(string? accountId, int page, int pageSize, CancellationToken ct);

    // ── 员工 App ──
    Task<ApiResponse<List<MailAccountDto>>> ListMyAccountsAsync(MailActor actor, CancellationToken ct);
    Task<ApiResponse<MailAccountDto>> ConnectPersonalAsync(MailActor actor, ConnectMailAccountRequest? request, CancellationToken ct);
    Task<ApiResponse<bool>> DisconnectPersonalAsync(MailActor actor, string? accountId, CancellationToken ct);
    Task<ApiResponse<MailAccountDto>> UpdatePreferenceAsync(MailActor actor, string? accountId, MailPreferenceRequest? request, CancellationToken ct);
    Task<ApiResponse<IReadOnlyList<MailFolderDto>>> ListFoldersAsync(MailActor actor, string? accountId, bool includeCustom, CancellationToken ct);
    Task<ApiResponse<MailListDto>> ListAsync(MailActor actor, string? accountId, string? folder, string? search, string? filter, int offset, int limit, CancellationToken ct);
    Task<ApiResponse<MailDetailDto>> GetAsync(MailActor actor, string? accountId, string? folder, string? uid, CancellationToken ct);
    Task<ApiResponse<MailAttachmentContent>> GetAttachmentAsync(MailActor actor, string? accountId, string? folder, string? uid, int index, CancellationToken ct);
    Task<ApiResponse<bool>> SetReadAsync(MailActor actor, string? accountId, string? folder, string? uid, bool read, CancellationToken ct);
    Task<ApiResponse<MailBulkReadResultDto>> SetReadManyAsync(MailActor actor, string? accountId, MailBulkReadRequest? request, CancellationToken ct);
    Task<ApiResponse<bool>> MoveToTrashAsync(MailActor actor, string? accountId, string? folder, string? uid, CancellationToken ct);
    Task<ApiResponse<MailSendResultDto>> SendAsync(MailActor actor, SendMailRequest? request, CancellationToken ct);
}

/// <summary>
/// 员工 App 邮件：账号接入、读信、发信。权限分两层：
/// 1) 接口门禁（控制器策略 Mail.StoreUse / Mail.PersonalUse / Mail.Manage）；
/// 2) 这里再按邮箱归属判断：分店邮箱要「有 Mail.StoreUse 且分店在自己范围内（管理员不限）」；个人邮箱只有本人。
/// 邮箱密码只在内存里解密，登录被拒就把邮箱标成 auth_failed 并停止再试（避免反复输错把 cPanel 的登录保护触发、封掉 IP）。
/// 无权与不存在对调用方一律表现为 404，不泄露别人邮箱是否存在。
/// </summary>
public sealed class MailService : IMailService
{
    private const int MaxPageSize = 50;
    // 批量标已读 / 未读一次最多几封：App 里「全选」只选已经翻出来的信，200 封够用，也免得一条 IMAP 命令过长。
    public const int MaxBulkReadCount = 200;
    // 成功时间最多每 5 分钟写一次库，读信是高频操作，不必每次都更新。
    private static readonly TimeSpan SuccessTouchInterval = TimeSpan.FromMinutes(5);

    private readonly ISqlSugarClient _db;
    private readonly IMailGateway _gateway;
    private readonly IMailPasswordProtector _protector;
    private readonly MailOptions _options;
    private readonly TimeProvider _time;

    public MailService(
        SqlSugarContext context,
        IMailGateway gateway,
        IMailPasswordProtector protector,
        IOptions<MailOptions> options,
        TimeProvider time)
        : this(context.Db, gateway, protector, options, time) { }

    internal MailService(
        ISqlSugarClient db,
        IMailGateway gateway,
        IMailPasswordProtector protector,
        IOptions<MailOptions> options,
        TimeProvider time)
    {
        _db = db;
        _gateway = gateway;
        _protector = protector;
        _options = options.Value;
        _time = time;
    }

    private DateTime UtcNow => _time.GetUtcNow().UtcDateTime;

    // ───────────────────────── 网页后台 ─────────────────────────

    public async Task<ApiResponse<List<StoreMailAccountAdminDto>>> ListStoreAccountsAsync(CancellationToken ct)
    {
        var rows = await _db.Queryable<MailAccount>().Where(a => a.Kind == MailKinds.Store).OrderBy(a => a.StoreCode).ToListAsync(ct);
        return ApiResponse<List<StoreMailAccountAdminDto>>.OK(rows.Select(ToAdminDto).ToList());
    }

    public async Task<ApiResponse<StoreMailAccountAdminDto>> UpsertStoreAccountAsync(
        MailActor actor, StoreMailAccountRequest? request, CancellationToken ct)
    {
        if (!_options.Enabled) return Fail<StoreMailAccountAdminDto>("邮件功能未开启", MailErrorCodes.Disabled);
        var storeCode = request?.StoreCode?.Trim() ?? string.Empty;
        var address = NormalizeAddress(request?.Address);
        var password = request?.Password ?? string.Empty;
        if (storeCode.Length is 0 or > 50 || address is null || password.Length is 0 or > 200)
        {
            return Fail<StoreMailAccountAdminDto>("请填写分店、邮箱地址和密码", MailErrorCodes.InvalidRequest);
        }

        // 分店邮箱是公司的，只收公司后缀；Gmail 只能由本人接成个人邮箱。
        if (!MailServers.IsCompany(_options, address))
        {
            return Fail<StoreMailAccountAdminDto>("分店邮箱只能用公司邮箱", MailErrorCodes.UnsupportedAddress);
        }

        var storeExists = await _db.Queryable<Store>().AnyAsync(s => s.StoreCode == storeCode && !s.IsDeleted, ct);
        if (!storeExists) return Fail<StoreMailAccountAdminDto>("分店不存在", MailErrorCodes.NotFound);

        // 同一个地址可以接到多家分店（几家店共用一个邮箱），网页上填地址时会提醒已经接在哪家店；
        // 员工自己接的个人邮箱和分店邮箱互不影响，这里不查也不透露。
        var existing = await _db.Queryable<MailAccount>().FirstAsync(a => a.StoreCode == storeCode, ct);

        // 先试登录再保存：密码填错的邮箱不会入库。
        var login = await TryLoginAsync(new MailCredentials(address, password), ct);
        if (login is not null) return Fail<StoreMailAccountAdminDto>(login.Value.Message, login.Value.Code);

        var now = UtcNow;
        var account = existing ?? new MailAccount
        {
            Id = Guid.NewGuid().ToString("D"), Kind = MailKinds.Store, StoreCode = storeCode,
            CreatedAtUtc = now, CreatedBy = actor.UserName,
        };
        account.Address = address;
        account.EncryptedPassword = _protector.Protect(password);
        account.Status = MailAccountStatuses.Active;
        account.LastSuccessAtUtc = now;
        account.LastFailureAtUtc = null;
        account.LastFailureReason = null;
        account.UpdatedAtUtc = now;
        account.UpdatedBy = actor.UserName;
        if (existing is null) await _db.Insertable(account).ExecuteCommandAsync(ct);
        else await _db.Updateable(account).ExecuteCommandAsync(ct);
        return ApiResponse<StoreMailAccountAdminDto>.OK(ToAdminDto(account));
    }

    public async Task<ApiResponse<StoreMailAccountAdminDto>> SetStoreAccountDisabledAsync(
        MailActor actor, string? id, bool disabled, CancellationToken ct)
    {
        var account = await _db.Queryable<MailAccount>().FirstAsync(a => a.Id == id && a.Kind == MailKinds.Store, ct);
        if (account is null) return Fail<StoreMailAccountAdminDto>("邮箱不存在", MailErrorCodes.NotFound);
        if (disabled)
        {
            account.Status = MailAccountStatuses.Disabled;
        }
        else if (account.Status == MailAccountStatuses.Disabled)
        {
            // 重新启用：回到正常；若之前是登录被拒，会在下次使用时再次被识别。
            account.Status = MailAccountStatuses.Active;
        }

        account.UpdatedAtUtc = UtcNow;
        account.UpdatedBy = actor.UserName;
        await _db.Updateable(account).ExecuteCommandAsync(ct);
        return ApiResponse<StoreMailAccountAdminDto>.OK(ToAdminDto(account));
    }

    public async Task<ApiResponse<List<MailSendJobDto>>> ListSendJobsAsync(string? accountId, int page, int pageSize, CancellationToken ct)
    {
        page = Math.Max(1, page);
        pageSize = pageSize is < 1 or > MaxPageSize ? 20 : pageSize;
        var query = _db.Queryable<MailSendJob>();
        if (!string.IsNullOrWhiteSpace(accountId)) query = query.Where(j => j.AccountId == accountId);
        var jobs = await query.OrderByDescending(j => j.CreatedAtUtc).Skip((page - 1) * pageSize).Take(pageSize).ToListAsync(ct);
        var ids = jobs.Select(j => j.AccountId).Distinct().ToList();
        var addresses = ids.Count == 0
            ? new Dictionary<string, string>()
            : (await _db.Queryable<MailAccount>().Where(a => ids.Contains(a.Id)).ToListAsync(ct)).ToDictionary(a => a.Id, a => a.Address);
        return ApiResponse<List<MailSendJobDto>>.OK(jobs.Select(j => new MailSendJobDto(
            j.Id, j.AccountId, addresses.GetValueOrDefault(j.AccountId, string.Empty), j.SenderName, j.ToAddresses,
            j.Subject, j.AttachmentCount, j.Status, j.FailureReason, j.CreatedAtUtc, j.FinishedAtUtc)).ToList());
    }

    // ───────────────────────── 账号（App） ─────────────────────────

    public async Task<ApiResponse<List<MailAccountDto>>> ListMyAccountsAsync(MailActor actor, CancellationToken ct)
    {
        if (!_options.Enabled) return Fail<List<MailAccountDto>>("邮件功能未开启", MailErrorCodes.Disabled);
        var accounts = await LoadAccessibleAccountsAsync(actor, ct);
        var ids = accounts.Select(a => a.Id).ToList();
        var prefs = ids.Count == 0
            ? new List<MailAccountPreference>()
            : await _db.Queryable<MailAccountPreference>().Where(p => ids.Contains(p.AccountId) && p.UserGuid == actor.UserGuid).ToListAsync(ct);
        var storeNames = await LoadStoreNamesAsync(accounts, ct);
        return ApiResponse<List<MailAccountDto>>.OK(accounts
            .OrderBy(a => a.Kind == MailKinds.Personal ? 0 : 1).ThenBy(a => a.StoreCode, StringComparer.OrdinalIgnoreCase)
            .Select(a => ToDto(actor, a, prefs.FirstOrDefault(p => p.AccountId == a.Id), storeNames)).ToList());
    }

    /// <summary>接入个人工作邮箱，一个人可以接多个：地址已经是自己的就更新密码，否则新增一个，不影响已接入的。</summary>
    public async Task<ApiResponse<MailAccountDto>> ConnectPersonalAsync(MailActor actor, ConnectMailAccountRequest? request, CancellationToken ct)
    {
        if (!_options.Enabled) return Fail<MailAccountDto>("邮件功能未开启", MailErrorCodes.Disabled);
        if (!actor.CanUsePersonal || string.IsNullOrEmpty(actor.UserGuid))
        {
            return Fail<MailAccountDto>("没有使用个人工作邮箱的权限", MailErrorCodes.Forbidden);
        }

        var address = NormalizeAddress(request?.Address);
        var password = request?.Password ?? string.Empty;
        if (address is null || password.Length is 0 or > 200)
        {
            return Fail<MailAccountDto>("请填写邮箱地址和密码", MailErrorCodes.InvalidRequest);
        }

        var isGmail = MailServers.IsGmail(address);
        if (!isGmail && !MailServers.IsCompany(_options, address))
        {
            return Fail<MailAccountDto>("只支持公司邮箱和 Gmail", MailErrorCodes.UnsupportedAddress);
        }

        password = MailServers.NormalizePassword(address, password);
        // 位数不对多半是填了平时的 Gmail 密码：Google 一定会拒绝，直接说清楚，也不把它发出去。
        if (isGmail && password.Length != MailServers.GmailAppPasswordLength)
        {
            return Fail<MailAccountDto>("Gmail 要填 16 位应用专用密码，不是平时的登录密码", MailErrorCodes.InvalidRequest);
        }

        // 先找自己名下的这个地址：分店邮箱可以和别的记录共用地址，不能拿到别人的那条当成「已有」。
        var existing = await _db.Queryable<MailAccount>()
            .FirstAsync(a => a.OwnerUserGuid == actor.UserGuid && a.Address == address, ct);
        if (existing is null && await _db.Queryable<MailAccount>().AnyAsync(a => a.Address == address, ct))
        {
            return Fail<MailAccountDto>("这个邮箱已经被接入过了", MailErrorCodes.Conflict);
        }

        var login = await TryLoginAsync(new MailCredentials(address, password), ct);
        if (login is not null) return Fail<MailAccountDto>(login.Value.Message, login.Value.Code);

        var now = UtcNow;
        var account = existing ?? new MailAccount
        {
            Id = Guid.NewGuid().ToString("D"), Kind = MailKinds.Personal, OwnerUserGuid = actor.UserGuid,
            CreatedAtUtc = now, CreatedBy = actor.UserName,
        };
        account.Address = address;
        account.EncryptedPassword = _protector.Protect(password);
        account.Status = MailAccountStatuses.Active;
        account.LastSuccessAtUtc = now;
        account.LastFailureAtUtc = null;
        account.LastFailureReason = null;
        account.UpdatedAtUtc = now;
        account.UpdatedBy = actor.UserName;
        if (existing is null) await _db.Insertable(account).ExecuteCommandAsync(ct);
        else await _db.Updateable(account).ExecuteCommandAsync(ct);
        var pref = await _db.Queryable<MailAccountPreference>().FirstAsync(p => p.AccountId == account.Id && p.UserGuid == actor.UserGuid, ct);
        return ApiResponse<MailAccountDto>.OK(ToDto(actor, account, pref));
    }

    public async Task<ApiResponse<bool>> DisconnectPersonalAsync(MailActor actor, string? accountId, CancellationToken ct)
    {
        var account = string.IsNullOrEmpty(actor.UserGuid) || string.IsNullOrWhiteSpace(accountId)
            ? null
            : await _db.Queryable<MailAccount>().FirstAsync(a => a.Id == accountId && a.OwnerUserGuid == actor.UserGuid, ct);
        if (account is null) return ApiResponse<bool>.OK(true); // 幂等：本来就没有；别人的和分店的也当没有，不透露存在
        // 只删自己的这一个邮箱连接（含加密密码）；发信记录保留作审计。邮件本身在邮件服务器上，不受影响。
        await _db.Deleteable<MailAccountPreference>().Where(p => p.AccountId == account.Id).ExecuteCommandAsync(ct);
        await _db.Deleteable<MailAccount>().Where(a => a.Id == account.Id && a.OwnerUserGuid == actor.UserGuid).ExecuteCommandAsync(ct);
        return ApiResponse<bool>.OK(true);
    }

    public async Task<ApiResponse<MailAccountDto>> UpdatePreferenceAsync(
        MailActor actor, string? accountId, MailPreferenceRequest? request, CancellationToken ct)
    {
        var account = await FindAccessibleAsync(actor, accountId, ct);
        if (account is null || request is null) return Fail<MailAccountDto>("邮箱不存在", MailErrorCodes.NotFound);
        var signature = request.Signature?.Trim();
        if (signature is { Length: > 1000 }) return Fail<MailAccountDto>("签名最多 1000 个字符", MailErrorCodes.InvalidRequest);
        var pref = await _db.Queryable<MailAccountPreference>().FirstAsync(p => p.AccountId == account.Id && p.UserGuid == actor.UserGuid, ct);
        var isNew = pref is null;
        pref ??= new MailAccountPreference { AccountId = account.Id, UserGuid = actor.UserGuid, PushEnabled = true };
        if (request.PushEnabled is { } push) pref.PushEnabled = push;
        if (request.Signature is not null) pref.Signature = string.IsNullOrEmpty(signature) ? null : signature;
        pref.UpdatedAtUtc = UtcNow;
        if (isNew) await _db.Insertable(pref).ExecuteCommandAsync(ct);
        else await _db.Updateable(pref).ExecuteCommandAsync(ct);
        return ApiResponse<MailAccountDto>.OK(ToDto(actor, account, pref, await LoadStoreNamesAsync([account], ct)));
    }

    // ───────────────────────── 读信 ─────────────────────────

    /// <summary>includeCustom：新版 App 才要用户自建的文件夹；旧版 App 会把不认识的文件夹当页签排在收件箱前面，所以默认不给。</summary>
    public Task<ApiResponse<IReadOnlyList<MailFolderDto>>> ListFoldersAsync(MailActor actor, string? accountId, bool includeCustom, CancellationToken ct) =>
        UseAccountAsync(actor, accountId, ct, (c, _) => _gateway.ListFoldersAsync(c, includeCustom, ct));

    public Task<ApiResponse<MailListDto>> ListAsync(
        MailActor actor, string? accountId, string? folder, string? search, string? filter, int offset, int limit, CancellationToken ct)
    {
        offset = Math.Max(0, offset);
        limit = limit is < 1 or > MaxPageSize ? 20 : limit;
        // filter 由控制器先和旧参数 unreadOnly 合并好；这里再规整一次，不认识的值当「全部」。
        var normalizedFilter = MailListFilters.Normalize(filter, false);
        return UseAccountAsync(actor, accountId, ct, (c, _) =>
            _gateway.ListAsync(c, FolderKey(folder), search, normalizedFilter, offset, limit, ct));
    }

    public Task<ApiResponse<MailDetailDto>> GetAsync(MailActor actor, string? accountId, string? folder, string? uid, CancellationToken ct) =>
        UseAccountAsync(actor, accountId, ct, (c, _) => _gateway.GetAsync(c, FolderKey(folder), uid ?? string.Empty, true, ct));

    public Task<ApiResponse<MailAttachmentContent>> GetAttachmentAsync(
        MailActor actor, string? accountId, string? folder, string? uid, int index, CancellationToken ct) =>
        UseAccountAsync(actor, accountId, ct, (c, _) =>
            _gateway.GetAttachmentAsync(c, FolderKey(folder), uid ?? string.Empty, index, ct));

    public Task<ApiResponse<bool>> SetReadAsync(MailActor actor, string? accountId, string? folder, string? uid, bool read, CancellationToken ct) =>
        UseAccountAsync(actor, accountId, ct, async (c, _) =>
        {
            await _gateway.SetReadAsync(c, FolderKey(folder), [uid ?? string.Empty], read, ct);
            return true;
        });

    /// <summary>同一个文件夹里的几封信一起标已读 / 未读。编号去重后最多 <see cref="MaxBulkReadCount"/> 封。</summary>
    public Task<ApiResponse<MailBulkReadResultDto>> SetReadManyAsync(
        MailActor actor, string? accountId, MailBulkReadRequest? request, CancellationToken ct)
    {
        var uids = (request?.Uids ?? [])
            .Select(u => u?.Trim() ?? string.Empty)
            .Where(u => u.Length > 0)
            .Distinct(StringComparer.Ordinal)
            .ToList();
        if (uids.Count == 0)
        {
            return Task.FromResult(Fail<MailBulkReadResultDto>("请先选择邮件", MailErrorCodes.InvalidRequest));
        }

        if (uids.Count > MaxBulkReadCount)
        {
            return Task.FromResult(Fail<MailBulkReadResultDto>($"一次最多处理 {MaxBulkReadCount} 封邮件", MailErrorCodes.InvalidRequest));
        }

        var read = request!.Read;
        return UseAccountAsync(actor, accountId, ct, async (c, _) =>
        {
            await _gateway.SetReadAsync(c, FolderKey(request.Folder), uids, read, ct);
            return new MailBulkReadResultDto(uids.Count);
        });
    }

    public Task<ApiResponse<bool>> MoveToTrashAsync(MailActor actor, string? accountId, string? folder, string? uid, CancellationToken ct) =>
        UseAccountAsync(actor, accountId, ct, async (c, _) =>
        {
            await _gateway.MoveToTrashAsync(c, FolderKey(folder), uid ?? string.Empty, ct);
            return true;
        });

    // ───────────────────────── 发信 ─────────────────────────

    public async Task<ApiResponse<MailSendResultDto>> SendAsync(MailActor actor, SendMailRequest? request, CancellationToken ct)
    {
        if (!_options.Enabled) return Fail<MailSendResultDto>("邮件功能未开启", MailErrorCodes.Disabled);
        if (request is null) return Fail<MailSendResultDto>("请求不能为空", MailErrorCodes.InvalidRequest);
        var clientRequestId = request.ClientRequestId?.Trim() ?? string.Empty;
        if (clientRequestId.Length is 0 or > 64) return Fail<MailSendResultDto>("缺少发送标识", MailErrorCodes.InvalidRequest);

        var account = await FindAccessibleAsync(actor, request.AccountId, ct);
        if (account is null) return Fail<MailSendResultDto>("邮箱不存在", MailErrorCodes.NotFound);
        var unusable = CheckUsable<MailSendResultDto>(account);
        if (unusable is not null) return unusable;

        // 幂等：同一个邮箱里同一个发送标识只处理一次，重复提交返回第一次的结果。
        var prior = await _db.Queryable<MailSendJob>().FirstAsync(j => j.AccountId == account.Id && j.ClientRequestId == clientRequestId, ct);
        if (prior is not null) return ApiResponse<MailSendResultDto>.OK(ToResult(prior));

        var parsed = ParseOutgoing(request, account, actor);
        if (parsed.Error is { } error) return Fail<MailSendResultDto>(error, MailErrorCodes.InvalidRequest);

        var since = UtcNow.AddHours(-1);
        var recent = await _db.Queryable<MailSendJob>().CountAsync(j => j.AccountId == account.Id && j.CreatedAtUtc >= since, ct);
        if (recent >= _options.MaxSendsPerHour)
        {
            return Fail<MailSendResultDto>("这个邮箱一小时内发信太多了，请稍后再试", MailErrorCodes.RateLimited);
        }

        var outgoing = parsed.Message!;
        var job = new MailSendJob
        {
            Id = Guid.NewGuid().ToString("D"), AccountId = account.Id, ClientRequestId = clientRequestId,
            SenderUserGuid = actor.UserGuid, SenderName = Truncate(actor.DisplayName, 100),
            ToAddresses = Truncate(string.Join(", ", outgoing.To.Concat(outgoing.Cc)), 2000),
            Subject = Truncate(outgoing.Subject, 500), AttachmentCount = outgoing.Attachments.Count,
            Status = MailSendStatuses.Sending, CreatedAtUtc = UtcNow,
        };
        try
        {
            await _db.Insertable(job).ExecuteCommandAsync(ct);
        }
        catch (Exception)
        {
            // 并发重复提交：唯一索引拦下后到的请求，另一个请求已落库就返回它的结果；否则是别的错误，原样抛出。
            var winner = await _db.Queryable<MailSendJob>().FirstAsync(j => j.AccountId == account.Id && j.ClientRequestId == clientRequestId, ct);
            if (winner is null) throw;
            return ApiResponse<MailSendResultDto>.OK(ToResult(winner));
        }

        try
        {
            var credentials = new MailCredentials(account.Address, _protector.Unprotect(account.EncryptedPassword));
            var outcome = await _gateway.SendAsync(outgoing with { From = credentials }, ct);
            job.Status = MailSendStatuses.Sent;
            job.MessageIdHeader = Truncate(outcome.MessageId, 300);
            job.SentCopySaved = outcome.SentCopySaved;
            job.FinishedAtUtc = UtcNow;
            await _db.Updateable(job).ExecuteCommandAsync(ct);
            await TouchSuccessAsync(account, ct);
            return ApiResponse<MailSendResultDto>.OK(ToResult(job));
        }
        catch (MailGatewayException ex)
        {
            job.Status = MailSendStatuses.Failed;
            job.FailureReason = Truncate(ex.Message, 500);
            job.FinishedAtUtc = UtcNow;
            await _db.Updateable(job).ExecuteCommandAsync(CancellationToken.None);
            if (ex.Kind == MailGatewayFailure.AuthFailed) await MarkAuthFailedAsync(account, ex.Message);
            return MapGatewayFailure<MailSendResultDto>(ex);
        }
    }

    // ───────────────────────── 内部 ─────────────────────────

    /// <summary>通用调用壳：解析可访问的邮箱 → 解密密码 → 调网关 → 把网关失败翻译成统一错误并维护邮箱状态。</summary>
    private async Task<ApiResponse<T>> UseAccountAsync<T>(
        MailActor actor, string? accountId, CancellationToken ct, Func<MailCredentials, MailAccount, Task<T>> action)
    {
        if (!_options.Enabled) return Fail<T>("邮件功能未开启", MailErrorCodes.Disabled);
        var account = await FindAccessibleAsync(actor, accountId, ct);
        if (account is null) return Fail<T>("邮箱不存在", MailErrorCodes.NotFound);
        var unusable = CheckUsable<T>(account);
        if (unusable is not null) return unusable;
        try
        {
            var credentials = new MailCredentials(account.Address, _protector.Unprotect(account.EncryptedPassword));
            var result = await action(credentials, account);
            await TouchSuccessAsync(account, ct);
            return ApiResponse<T>.OK(result);
        }
        catch (MailGatewayException ex)
        {
            if (ex.Kind == MailGatewayFailure.AuthFailed) await MarkAuthFailedAsync(account, ex.Message);
            return MapGatewayFailure<T>(ex);
        }
    }

    private static ApiResponse<T>? CheckUsable<T>(MailAccount account) => account.Status switch
    {
        MailAccountStatuses.Disabled => Fail<T>("这个邮箱已被停用", MailErrorCodes.Forbidden),
        // 登录被拒的邮箱不再自动重试：等人重新输入密码。
        MailAccountStatuses.AuthFailed => Fail<T>("邮箱登录失败，请重新输入密码", MailErrorCodes.AuthFailed),
        _ => null,
    };

    private static ApiResponse<T> MapGatewayFailure<T>(MailGatewayException ex) => ex.Kind switch
    {
        MailGatewayFailure.AuthFailed => Fail<T>("邮箱登录失败，请重新输入密码", MailErrorCodes.AuthFailed),
        MailGatewayFailure.NotFound => Fail<T>(ex.Message, MailErrorCodes.NotFound),
        MailGatewayFailure.Rejected => Fail<T>(ex.Message, MailErrorCodes.InvalidRequest),
        _ => Fail<T>(ex.Message, MailErrorCodes.Unavailable),
    };

    private async Task<(string Message, string Code)?> TryLoginAsync(MailCredentials credentials, CancellationToken ct)
    {
        try
        {
            await _gateway.CheckLoginAsync(credentials, ct);
            return null;
        }
        catch (MailGatewayException ex)
        {
            return ex.Kind == MailGatewayFailure.AuthFailed
                ? ("邮箱地址或密码不对", MailErrorCodes.AuthFailed)
                : (ex.Message, MailErrorCodes.Unavailable);
        }
    }

    private async Task MarkAuthFailedAsync(MailAccount account, string reason)
    {
        account.Status = MailAccountStatuses.AuthFailed;
        account.LastFailureAtUtc = UtcNow;
        account.LastFailureReason = Truncate(reason, 200);
        await _db.Updateable(account).UpdateColumns(a => new { a.Status, a.LastFailureAtUtc, a.LastFailureReason }).ExecuteCommandAsync(CancellationToken.None);
    }

    private async Task TouchSuccessAsync(MailAccount account, CancellationToken ct)
    {
        var now = UtcNow;
        if (account.LastSuccessAtUtc is { } last && now - last < SuccessTouchInterval) return;
        account.LastSuccessAtUtc = now;
        await _db.Updateable(account).UpdateColumns(a => a.LastSuccessAtUtc).ExecuteCommandAsync(ct);
    }

    private async Task<List<MailAccount>> LoadAccessibleAccountsAsync(MailActor actor, CancellationToken ct)
    {
        var result = new List<MailAccount>();
        if (actor.CanUsePersonal && !string.IsNullOrEmpty(actor.UserGuid))
        {
            // 按接入先后排：切换按钮的顺序固定，后接的排在后面。
            result.AddRange(await _db.Queryable<MailAccount>().Where(a => a.OwnerUserGuid == actor.UserGuid)
                .OrderBy(a => a.CreatedAtUtc).OrderBy(a => a.Id).ToListAsync(ct));
        }

        if (actor.CanUseStore)
        {
            var stores = await _db.Queryable<MailAccount>().Where(a => a.Kind == MailKinds.Store).ToListAsync(ct);
            result.AddRange(stores.Where(a => a.StoreCode is not null && actor.CanAccessStore(a.StoreCode)));
        }

        return result;
    }

    /// <summary>分店代码 → 分店名称，一次查完；只查传进来的这几个邮箱的分店。</summary>
    private async Task<IReadOnlyDictionary<string, string>> LoadStoreNamesAsync(IEnumerable<MailAccount> accounts, CancellationToken ct)
    {
        var names = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var codes = accounts.Select(a => a.StoreCode).OfType<string>().Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        if (codes.Count == 0) return names;
        var stores = await _db.Queryable<Store>().Where(s => codes.Contains(s.StoreCode) && !s.IsDeleted).ToListAsync(ct);
        foreach (var store in stores.Where(s => !string.IsNullOrWhiteSpace(s.StoreName))) names.TryAdd(store.StoreCode, store.StoreName.Trim());
        return names;
    }

    private Task<MailAccount?> FindAccessibleAsync(MailActor actor, string? accountId, CancellationToken ct) =>
        FindAccessibleAsync(_db, actor, accountId, ct);

    /// <summary>这个人能不能用这个邮箱。邮件翻译也用这一份，规则只写一处。</summary>
    internal static async Task<MailAccount?> FindAccessibleAsync(
        ISqlSugarClient db, MailActor actor, string? accountId, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(accountId)) return null;
        var account = await db.Queryable<MailAccount>().FirstAsync(a => a.Id == accountId, ct);
        if (account is null) return null;
        return account.Kind switch
        {
            MailKinds.Personal when actor.CanUsePersonal && account.OwnerUserGuid == actor.UserGuid => account,
            MailKinds.Store when actor.CanUseStore && account.StoreCode is not null && actor.CanAccessStore(account.StoreCode) => account,
            _ => null,
        };
    }

    private (MailOutgoing? Message, string? Error) ParseOutgoing(SendMailRequest request, MailAccount account, MailActor actor)
    {
        static List<string>? ParseList(IEnumerable<string>? raw)
        {
            var result = new List<string>();
            foreach (var item in raw ?? [])
            {
                var address = NormalizeAddress(item);
                if (address is null) return null;
                if (!result.Contains(address, StringComparer.OrdinalIgnoreCase)) result.Add(address);
            }

            return result;
        }

        var to = ParseList(request.To);
        var cc = ParseList(request.Cc);
        if (to is null || cc is null) return (null, "收件人邮箱地址格式不对");
        if (to.Count == 0) return (null, "请填写收件人");
        if (to.Count + cc.Count > _options.MaxRecipients) return (null, $"收件人最多 {_options.MaxRecipients} 个");
        var subject = (request.Subject ?? string.Empty).Trim();
        if (subject.Length > 500) return (null, "主题最多 500 个字符");
        // 主题里不允许换行，避免被拼进邮件头注入额外的头。
        if (subject.Contains('\r') || subject.Contains('\n')) return (null, "主题不能换行");
        var text = request.Text ?? string.Empty;
        if (text.Length > 200_000) return (null, "正文太长了");
        if (subject.Length == 0 && text.Trim().Length == 0) return (null, "主题和正文不能都是空的");

        var attachments = new List<MailAttachmentContent>();
        long total = 0;
        foreach (var item in request.Attachments ?? [])
        {
            byte[] bytes;
            try
            {
                bytes = Convert.FromBase64String(item.ContentBase64 ?? string.Empty);
            }
            catch (FormatException)
            {
                return (null, "附件内容无效");
            }

            total += bytes.Length;
            if (total > _options.MaxAttachmentBytes)
            {
                return (null, $"附件合计不能超过 {_options.MaxAttachmentBytes / 1024 / 1024} MB");
            }

            var fileName = SafeFileName(item.FileName);
            var contentType = ContentType.TryParse(item.ContentType ?? string.Empty, out var parsed) ? parsed.MimeType : "application/octet-stream";
            attachments.Add(new MailAttachmentContent(fileName, contentType, bytes));
        }

        var inReplyTo = request.InReplyToMessageId?.Trim();
        if (inReplyTo is { Length: > 300 } || inReplyTo?.Contains('\n') == true || inReplyTo?.Contains('\r') == true) inReplyTo = null;
        // 个人邮箱用本人姓名作发件人显示名；分店邮箱只显示地址。真正是谁发的记在发信记录里。
        var displayName = account.Kind == MailKinds.Personal ? actor.DisplayName : null;
        return (new MailOutgoing(new MailCredentials(account.Address, string.Empty), displayName, to, cc, subject, text, inReplyTo, attachments), null);
    }

    private static string SafeFileName(string? name)
    {
        var cleaned = new string((name ?? string.Empty).Where(c => !char.IsControl(c) && c is not ('/' or '\\' or ':')).ToArray()).Trim();
        return cleaned.Length is 0 or > 200 ? "attachment" : cleaned;
    }

    /// <summary>邮箱地址规范化：去空白、转小写，格式不对返回 null。</summary>
    internal static string? NormalizeAddress(string? raw)
    {
        var value = raw?.Trim();
        if (string.IsNullOrEmpty(value) || value.Length > 254 || value.Contains(' ') || value.Contains(',') || value.Contains(';')) return null;
        return MailboxAddress.TryParse(value, out var mailbox) && mailbox.Address.Contains('@') && mailbox.Address.Length == value.Length
            ? value.ToLowerInvariant()
            : null;
    }

    private static string FolderKey(string? folder) => MailFolderKeys.Normalize(folder);

    private static string Truncate(string? value, int max) => value is null ? string.Empty : value.Length <= max ? value : value[..max];

    private static MailSendResultDto ToResult(MailSendJob job) => new(job.Id, job.Status, job.SentCopySaved);

    private MailAccountDto ToDto(
        MailActor actor, MailAccount a, MailAccountPreference? pref, IReadOnlyDictionary<string, string>? storeNames = null) => new(
        a.Id, a.Kind, a.StoreCode, a.Address, a.Status, a.LastFailureReason, a.LastSuccessAtUtc,
        pref?.PushEnabled ?? true, pref?.Signature, _options.Translation.IsEnabledFor(actor, a.Address),
        a.StoreCode is { } code ? storeNames?.GetValueOrDefault(code) : null);

    private static StoreMailAccountAdminDto ToAdminDto(MailAccount a) => new(
        a.Id, a.StoreCode ?? string.Empty, a.Address, a.Status, a.LastFailureReason, a.LastSuccessAtUtc,
        a.LastFailureAtUtc, a.UpdatedAtUtc, a.UpdatedBy);

    private static ApiResponse<T> Fail<T>(string message, string code) => ApiResponse<T>.Error(message, code);
}
