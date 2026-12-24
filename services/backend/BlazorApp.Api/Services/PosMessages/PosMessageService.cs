using BlazorApp.Api.Data;
using BlazorApp.Api.Services.PosApiEntry;
using BlazorApp.Api.Services.StoreCash;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.POSM;
using SqlSugar;

namespace BlazorApp.Api.Services.PosMessages;

/// <summary>
/// 调用者：账号 guid（发送人 / 上传人，确认后的推送按它找人）、登录名（记撤回人）、显示名（收银屏上展示的发送人）、
/// 是否管理员、可操作的分店代码、是否有发送权限（只用来算详情里的 CanRevoke，接口本身的权限由控制器的策略把关）。
/// </summary>
public sealed record PosMessageActor(
    string UserGuid,
    string UserName,
    string DisplayName,
    bool IsAdmin,
    IReadOnlyCollection<string> StoreCodes,
    bool CanSend
)
{
    public bool CanAccessStore(string storeCode) =>
        IsAdmin || StoreCodes.Contains(storeCode, StringComparer.OrdinalIgnoreCase);
}

public interface IPosMessageService
{
    Task<ApiResponse<List<PosMessageStoreDto>>> ListStoresAsync(PosMessageActor actor, CancellationToken cancellationToken);

    Task<ApiResponse<List<PosMessageDeviceDto>>> ListDevicesAsync(
        PosMessageActor actor,
        string? storeCode,
        CancellationToken cancellationToken);

    Task<ApiResponse<PosMessageUploadSignatureDto>> CreateUploadSignatureAsync(
        PosMessageActor actor,
        PosMessageUploadSignatureRequest? request,
        CancellationToken cancellationToken);

    Task<ApiResponse<PosMessageDetailDto>> SendAsync(
        PosMessageActor actor,
        SendPosMessageRequest? request,
        CancellationToken cancellationToken);

    Task<ApiResponse<PosMessageListDto>> ListAsync(
        PosMessageActor actor,
        string? status,
        string? storeCode,
        int page,
        int pageSize,
        CancellationToken cancellationToken);

    Task<ApiResponse<PosMessageDetailDto>> GetAsync(PosMessageActor actor, string? id, CancellationToken cancellationToken);

    Task<ApiResponse<PosMessageDetailDto>> RevokeAsync(PosMessageActor actor, string? id, CancellationToken cancellationToken);
}

/// <summary>
/// 收银屏消息（员工 App 管理侧）：选分店与设备、申请图片直传、发送、列表、详情与每台设备的回执、撤回。
/// 消息与回执在主库，设备清单在 POSM 库，按设备编号内存关联。回执由 POS API 写，这里只读。
/// 分店范围：管理员不限；其余账号只能操作自己关联的分店（先判范围再查库，无权与不存在对调用方表现不同：403 / 404）。
/// 状态不落库，每次按「撤回 → 已完成确认 → 过期 → 显示中」现算（规则见 <see cref="PosMessageRules"/>）。
/// </summary>
public sealed class PosMessageService : IPosMessageService
{
    // SQL Server 单语句参数上限 2100；IN 列表分批查，留足余量。
    private const int LookupChunkSize = 500;
    private const int DefaultPageSize = 20;
    private const int MaxPageSize = 50;

    // 「还没撤回、还没过期」的消息最多活 7 天，数量有限；列表要现算状态，所以整批取出来算，这里只是兜底上限。
    private const int MaxOpenMessages = 2000;

    // 翻页深度兜底：已结束的消息一次最多往回取这么多条参与合并排序。
    private const int MaxEndedWindow = 5000;

    private readonly ISqlSugarClient _mainDb;
    private readonly ISqlSugarClient _posmDb;
    private readonly TencentCloudUploadService _uploadService;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<PosMessageService> _logger;

    public PosMessageService(
        SqlSugarContext mainContext,
        POSMSqlSugarContext posmContext,
        TencentCloudUploadService uploadService,
        TimeProvider timeProvider,
        ILogger<PosMessageService> logger)
        : this(mainContext.Db, posmContext.Db, uploadService, timeProvider, logger) { }

    internal PosMessageService(
        ISqlSugarClient mainDb,
        ISqlSugarClient posmDb,
        TencentCloudUploadService uploadService,
        TimeProvider timeProvider,
        ILogger<PosMessageService> logger)
    {
        _mainDb = mainDb;
        _posmDb = posmDb;
        _uploadService = uploadService;
        _timeProvider = timeProvider;
        _logger = logger;
    }

    private DateTime UtcNow => _timeProvider.GetUtcNow().UtcDateTime;

    // ───────────────────────── 分店与设备 ─────────────────────────

    public async Task<ApiResponse<List<PosMessageStoreDto>>> ListStoresAsync(
        PosMessageActor actor,
        CancellationToken cancellationToken)
    {
        var stores = await _mainDb.Queryable<Store>().Where(item => !item.IsDeleted).ToListAsync(cancellationToken);
        return ApiResponse<List<PosMessageStoreDto>>.OK(
            stores
                .Where(item => actor.CanAccessStore(item.StoreCode))
                .OrderBy(item => item.StoreCode, StringComparer.OrdinalIgnoreCase)
                .Select(item => new PosMessageStoreDto { StoreCode = item.StoreCode, StoreName = item.StoreName })
                .ToList());
    }

    public async Task<ApiResponse<List<PosMessageDeviceDto>>> ListDevicesAsync(
        PosMessageActor actor,
        string? storeCode,
        CancellationToken cancellationToken)
    {
        var store = await FindAccessibleStoreAsync(actor, storeCode, cancellationToken);
        if (store.Error is not null)
        {
            return Fail<List<PosMessageDeviceDto>>(store.Error.Value.Message, store.Error.Value.Code);
        }

        var now = UtcNow;
        var devices = await LoadCashierDevicesAsync([store.Store!.StoreCode], cancellationToken);
        var clients = await LoadClientsAsync(devices.Select(DeviceCodeOf).ToList(), cancellationToken);
        return ApiResponse<List<PosMessageDeviceDto>>.OK(
            devices
                .OrderBy(DeviceCodeOf, StringComparer.OrdinalIgnoreCase)
                .Select(device =>
                {
                    var code = DeviceCodeOf(device);
                    clients.TryGetValue(code, out var client);
                    var online = IsOnline(device, now);
                    return new PosMessageDeviceDto
                    {
                        DeviceCode = code,
                        DeviceSystem = PosMessageRules.NormalizeCashierSystem(device.设备系统)!,
                        IsOnline = online,
                        LastHeartbeatAt = DeviceRuntimeTime.AsUtc(device.最后心跳时间),
                        // 登记表里的收银员是最后一次心跳带上来的，设备离线后不再可信，不展示。
                        CurrentCashierName = online ? NullIfBlank(device.当前收银员姓名) : null,
                        AppVersion = NullIfBlank(device.应用版本) ?? NullIfBlank(client?.AppVersion),
                        Supported = IsSupported(client, now),
                    };
                })
                .ToList());
    }

    // ───────────────────────── 图片直传 ─────────────────────────

    public async Task<ApiResponse<PosMessageUploadSignatureDto>> CreateUploadSignatureAsync(
        PosMessageActor actor,
        PosMessageUploadSignatureRequest? request,
        CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(actor.UserGuid))
        {
            return Fail<PosMessageUploadSignatureDto>("当前会话没有用户账号，不能上传图片", PosMessageErrorCodes.Forbidden);
        }

        var contentType = request?.ContentType?.Trim().ToLowerInvariant() ?? string.Empty;
        if (request is null || !PosMessageRules.IsValidImage(contentType, request.SizeBytes))
        {
            return Fail<PosMessageUploadSignatureDto>(
                "仅支持不超过 5 MiB 的 JPEG、PNG 或 WebP 图片",
                PosMessageErrorCodes.ImageInvalid);
        }

        if (request.Width is <= 0 || request.Height is <= 0)
        {
            return Fail<PosMessageUploadSignatureDto>("图片宽高无效", PosMessageErrorCodes.ImageInvalid);
        }

        if (!_uploadService.HasRequiredConfiguration())
        {
            return Fail<PosMessageUploadSignatureDto>("图片上传暂时不可用，请先只发文字", PosMessageErrorCodes.ImageInvalid);
        }

        var now = UtcNow;
        var ticketFloor = now.Subtract(PosMessageRules.UploadTicketLifetime);
        var pendingCount = await Committed<PosScreenMessageImage>()
            .Where(item => item.UploadedBy == actor.UserGuid && item.MessageId == null && item.CreatedAtUtc > ticketFloor)
            .CountAsync(cancellationToken);
        if (pendingCount >= PosMessageRules.MaxPendingUploadsPerUser)
        {
            return Fail<PosMessageUploadSignatureDto>("待发送的图片过多，请稍后再试", PosMessageErrorCodes.ImageInvalid);
        }

        var imageId = Guid.NewGuid().ToString("D").ToLowerInvariant();
        var objectKey = PosMessageRules.BuildObjectKey(now, imageId, contentType);
        var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["x-cos-meta-owner"] = actor.UserGuid,
            ["x-cos-meta-kind"] = PosMessageRules.ObjectKind,
            ["x-cos-meta-content-type"] = contentType,
            ["x-cos-meta-file-size"] = request.SizeBytes.ToString(System.Globalization.CultureInfo.InvariantCulture),
            // 消息图片存私有桶，不走广告的公开地址；收银端凭发送时签好的地址下载。
            ["x-cos-acl"] = "private",
        };

        // 先落库再签地址：发送时只认库里有记录、且对象确实传上来的图片。
        await _mainDb.Insertable(new PosScreenMessageImage
        {
            Id = imageId,
            MessageId = null,
            ObjectKey = objectKey,
            ContentType = contentType,
            SizeBytes = request.SizeBytes,
            Width = request.Width,
            Height = request.Height,
            SortOrder = 0,
            UploadedBy = actor.UserGuid,
            CreatedAtUtc = now,
        }).ExecuteCommandAsync(cancellationToken);

        var signature = _uploadService.GetDirectUploadSignature(
            objectKey,
            contentType,
            PosMessageRules.UploadSignatureLifetimeSeconds,
            headers);
        return ApiResponse<PosMessageUploadSignatureDto>.OK(new PosMessageUploadSignatureDto
        {
            ImageId = imageId,
            UploadUrl = signature.Url,
            Method = "PUT",
            Headers = new Dictionary<string, string>(signature.Headers),
            ExpiresAtUtc = now.AddSeconds(PosMessageRules.UploadSignatureLifetimeSeconds),
        });
    }

    // ───────────────────────── 发送 ─────────────────────────

    public async Task<ApiResponse<PosMessageDetailDto>> SendAsync(
        PosMessageActor actor,
        SendPosMessageRequest? request,
        CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(actor.UserGuid))
        {
            return Fail<PosMessageDetailDto>("当前会话没有用户账号，不能发送消息", PosMessageErrorCodes.Forbidden);
        }

        var clientRequestId = request?.ClientRequestId?.Trim();
        if (request is null || !PosMessageRules.IsValidClientRequestId(clientRequestId))
        {
            return Invalid("clientRequestId 无效");
        }

        // 幂等：同一个 clientRequestId 重复提交（网络超时后重试、连点两次）直接返回第一次发出的那条，不再校验其余内容。
        var replay = await TryReplayAsync(actor, clientRequestId!, cancellationToken);
        if (replay is not null)
        {
            return replay;
        }

        var body = request.Body?.Trim() ?? string.Empty;
        var bodyLength = PosMessageRules.CountCharacters(body);
        if (bodyLength is < 1 or > PosMessageRules.MaxBodyLength)
        {
            return Invalid($"消息内容要在 1 到 {PosMessageRules.MaxBodyLength} 个字之间");
        }

        var ackMode = request.AckMode?.Trim();
        if (!PosMessageAckModes.IsValid(ackMode))
        {
            return Invalid("确认方式无效");
        }

        var expiry = request.Expiry?.Trim();
        if (!PosMessageExpiries.IsValid(expiry))
        {
            return Invalid("显示时长无效");
        }

        var imageIds = (request.ImageIds ?? []).Select(item => item?.Trim() ?? string.Empty).ToList();
        if (imageIds.Count > PosMessageRules.MaxImages
            || imageIds.Any(string.IsNullOrEmpty)
            || imageIds.Distinct(StringComparer.Ordinal).Count() != imageIds.Count)
        {
            return Invalid($"图片最多 {PosMessageRules.MaxImages} 张，且同一张不能重复使用");
        }

        var requestedDevices = request.TargetAllDevices
            ? []
            : (request.DeviceCodes ?? [])
                .Select(item => item?.Trim() ?? string.Empty)
                .Where(item => item.Length > 0)
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();
        if (!request.TargetAllDevices && requestedDevices.Count is < 1 or > PosMessageRules.MaxTargetDevices)
        {
            return Invalid($"请选择 1 到 {PosMessageRules.MaxTargetDevices} 台设备");
        }

        var located = await FindAccessibleStoreAsync(actor, request.StoreCode, cancellationToken);
        if (located.Error is not null)
        {
            return Fail<PosMessageDetailDto>(located.Error.Value.Message, located.Error.Value.Code);
        }

        var store = located.Store!;

        // 目标设备必须都是该店的收银设备（已启用的 Windows 收银 / 安卓平板 / iPad）；编号以登记表为准，不用客户端传来的写法。
        var storeDevices = await LoadCashierDevicesAsync([store.StoreCode], cancellationToken);
        var targetCodes = new List<string>();
        if (request.TargetAllDevices)
        {
            if (storeDevices.Count == 0)
            {
                return Invalid("这家分店还没有可以接收消息的收银设备");
            }
        }
        else
        {
            var byCode = storeDevices.ToDictionary(DeviceCodeOf, StringComparer.OrdinalIgnoreCase);
            foreach (var code in requestedDevices)
            {
                if (!byCode.TryGetValue(code, out var device))
                {
                    return Invalid($"设备 {code} 不是这家分店的收银设备");
                }

                targetCodes.Add(DeviceCodeOf(device));
            }
        }

        var now = UtcNow;
        var timeZone = StoreCashClock.FindTimeZone(StoreCashClock.ResolveTimeZoneId(store));
        var expiresAtUtc = PosMessageRules.ComputeExpiresAtUtc(expiry, now, timeZone)!.Value;

        var prepared = await PrepareImagesAsync(actor, imageIds, now, cancellationToken);
        if (prepared.Error is not null)
        {
            return Fail<PosMessageDetailDto>(prepared.Error, PosMessageErrorCodes.ImageInvalid);
        }

        var message = new PosScreenMessage
        {
            Id = Guid.NewGuid().ToString("D").ToLowerInvariant(),
            StoreCode = store.StoreCode,
            TargetAllDevices = request.TargetAllDevices,
            Body = body,
            IsUrgent = request.IsUrgent,
            AckMode = ackMode!,
            ExpiresAtUtc = expiresAtUtc,
            SenderUserId = actor.UserGuid,
            SenderName = Truncate(ResolveSenderName(actor), PosMessageRules.MaxSenderNameLength),
            CreatedAtUtc = now,
            ClientRequestId = clientRequestId,
        };

        // 给收银端的下载地址：有效期 = 消息截止时间 + 1 小时，一次签好存库，POS API 原样下发。
        var downloadSeconds = (int)Math.Ceiling((expiresAtUtc.Add(PosMessageRules.DownloadUrlGrace) - now).TotalSeconds);
        var claims = prepared.Images!
            .Select((image, index) =>
            {
                var signed = _uploadService.GetSignedDownload(image.Row.ObjectKey, downloadSeconds);
                return (image.Row.Id, SortOrder: index, image.Width, image.Height, signed.Url, signed.ExpiresAtUtc);
            })
            .ToList();

        var messageId = message.Id;
        var imageConflict = false;
        await _mainDb.Ado.BeginTranAsync();
        try
        {
            // 先插消息：并发重复提交由 ClientRequestId 的唯一索引裁决，输的一方在下面的 catch 里按重放处理。
            await _mainDb.Insertable(message).ExecuteCommandAsync(cancellationToken);
            if (targetCodes.Count > 0)
            {
                await _mainDb.Insertable(
                        targetCodes
                            .Select(code => new PosScreenMessageDevice { MessageId = messageId, DeviceCode = code })
                            .ToList())
                    .ExecuteCommandAsync(cancellationToken);
            }

            foreach (var claim in claims)
            {
                // 表达式里只用局部变量，避免 SqlSugar 解析嵌套成员访问。
                var imageId = claim.Id;
                var sortOrder = claim.SortOrder;
                int? width = claim.Width;
                int? height = claim.Height;
                var downloadUrl = claim.Url;
                DateTime? downloadUrlExpiresAtUtc = claim.ExpiresAtUtc;
                // 条件更新「还没挂到任何消息上」：同一张图被两条消息同时引用时只有一条能成功。
                var claimed = await _mainDb.Updateable<PosScreenMessageImage>()
                    .SetColumns(item => new PosScreenMessageImage
                    {
                        MessageId = messageId,
                        SortOrder = sortOrder,
                        Width = width,
                        Height = height,
                        DownloadUrl = downloadUrl,
                        DownloadUrlExpiresAtUtc = downloadUrlExpiresAtUtc,
                    })
                    .Where(item => item.Id == imageId && item.MessageId == null)
                    .ExecuteCommandAsync(cancellationToken);
                if (claimed != 1)
                {
                    imageConflict = true;
                    break;
                }
            }

            if (imageConflict)
            {
                await _mainDb.Ado.RollbackTranAsync();
            }
            else
            {
                await _mainDb.Ado.CommitTranAsync();
            }
        }
        catch (Exception error) when (error is not OperationCanceledException)
        {
            await _mainDb.Ado.RollbackTranAsync();

            // 唯一索引冲突 = 同一个 clientRequestId 的另一次提交抢先落库了：返回那一条。别的错误照常抛出。
            var raced = await TryReplayAsync(actor, clientRequestId!, cancellationToken);
            if (raced is not null)
            {
                return raced;
            }

            throw;
        }
        catch
        {
            await _mainDb.Ado.RollbackTranAsync();
            throw;
        }

        if (imageConflict)
        {
            return Fail<PosMessageDetailDto>("图片已被其他消息使用，请重新上传", PosMessageErrorCodes.ImageInvalid);
        }

        _logger.LogInformation(
            "收银屏消息已发送: MessageId={MessageId}, Store={StoreCode}, AllDevices={AllDevices}, Devices={DeviceCount}, Images={ImageCount}, AckMode={AckMode}, ExpiresAtUtc={ExpiresAtUtc:o}",
            message.Id,
            message.StoreCode,
            message.TargetAllDevices,
            targetCodes.Count,
            prepared.Images!.Count,
            message.AckMode,
            message.ExpiresAtUtc);
        return ApiResponse<PosMessageDetailDto>.OK(await BuildDetailAsync(actor, message, cancellationToken));

        static ApiResponse<PosMessageDetailDto> Invalid(string text) =>
            Fail<PosMessageDetailDto>(text, PosMessageErrorCodes.InvalidRequest);
    }

    /// <summary>
    /// 按幂等键找已经发出的消息：是本人发的就返回它的详情；键被别人用过则报错（不泄露别人的消息）；没有返回 null。
    /// </summary>
    private async Task<ApiResponse<PosMessageDetailDto>?> TryReplayAsync(
        PosMessageActor actor,
        string clientRequestId,
        CancellationToken cancellationToken)
    {
        var existing = await Committed<PosScreenMessage>()
            .Where(item => item.ClientRequestId == clientRequestId)
            .FirstAsync(cancellationToken);
        if (existing is null)
        {
            return null;
        }

        if (!string.Equals(existing.SenderUserId, actor.UserGuid, StringComparison.Ordinal))
        {
            return Fail<PosMessageDetailDto>("clientRequestId 已被使用，请重新生成后再发", PosMessageErrorCodes.InvalidRequest);
        }

        return ApiResponse<PosMessageDetailDto>.OK(await BuildDetailAsync(actor, existing, cancellationToken));
    }

    private sealed record PreparedImage(PosScreenMessageImage Row, int Width, int Height);

    /// <summary>
    /// 发送前逐张校验图片：必须是本人申请的、还没用过、没过期；对象确实已经传到私有桶，大小 / 类型 / 上传人与申请时一致，
    /// 内容确实是图片。返回按入参顺序排列的图片与实际宽高；任何一张不合格就整体失败，不发消息。
    /// </summary>
    private async Task<(List<PreparedImage>? Images, string? Error)> PrepareImagesAsync(
        PosMessageActor actor,
        IReadOnlyList<string> imageIds,
        DateTime now,
        CancellationToken cancellationToken)
    {
        var result = new List<PreparedImage>(imageIds.Count);
        if (imageIds.Count == 0)
        {
            return (result, null);
        }

        var ids = imageIds.ToList();
        var rows = await Committed<PosScreenMessageImage>()
            .Where(item => ids.Contains(item.Id))
            .ToListAsync(cancellationToken);
        var byId = rows.ToDictionary(item => item.Id, StringComparer.OrdinalIgnoreCase);
        foreach (var id in imageIds)
        {
            if (!byId.TryGetValue(id, out var row)
                || !string.Equals(row.UploadedBy, actor.UserGuid, StringComparison.Ordinal))
            {
                // 不存在或不是本人上传的，一律按「无效图片」处理，不暴露它是否存在。
                return (null, "图片无效，请重新上传");
            }

            if (row.MessageId is not null)
            {
                return (null, "图片已被其他消息使用，请重新上传");
            }

            if (row.CreatedAtUtc.Add(PosMessageRules.UploadTicketLifetime) <= now)
            {
                return (null, "图片上传已过期，请重新上传");
            }

            var metadata = await _uploadService.GetObjectMetadataAsync(row.ObjectKey, cancellationToken);
            if (!metadata.Success || metadata.Data is null)
            {
                return (null, "图片还没有上传成功，请重新上传");
            }

            if (!PosMessageRules.MatchesMetadata(row, metadata.Data))
            {
                return (null, "图片实际属性与上传申请不一致，请重新上传");
            }

            var content = await _uploadService.DownloadObjectBytesAsync(
                row.ObjectKey,
                (int)StoreCashImageRules.MaximumFileSize,
                cancellationToken);
            var size = content.Success && content.Data is not null && content.Data.LongLength == row.SizeBytes
                ? PosMessageRules.ReadImageSize(content.Data, row.ContentType)
                : null;
            if (size is null)
            {
                return (null, "上传的内容不是有效的图片，请重新上传");
            }

            result.Add(new PreparedImage(row, size.Value.Width, size.Value.Height));
        }

        return (result, null);
    }

    // ───────────────────────── 列表 / 详情 / 撤回 ─────────────────────────

    public async Task<ApiResponse<PosMessageListDto>> ListAsync(
        PosMessageActor actor,
        string? status,
        string? storeCode,
        int page,
        int pageSize,
        CancellationToken cancellationToken)
    {
        var filter = string.IsNullOrWhiteSpace(status) ? null : status.Trim().ToLowerInvariant();
        if (filter is not (null or "active" or "ended"))
        {
            return Fail<PosMessageListDto>("status 只能是 active 或 ended", PosMessageErrorCodes.InvalidRequest);
        }

        var pageNumber = Math.Max(1, page);
        var size = Math.Clamp(pageSize <= 0 ? DefaultPageSize : pageSize, 1, MaxPageSize);
        var empty = new PosMessageListDto { Page = pageNumber, PageSize = size };

        // 分店范围：指定分店时先判权限；不指定时管理员看全部，其余账号只看自己关联的分店。
        List<string>? scopeCodes;
        var storeFilter = storeCode?.Trim();
        if (!string.IsNullOrEmpty(storeFilter))
        {
            if (!actor.CanAccessStore(storeFilter))
            {
                return Fail<PosMessageListDto>("无权查看这家分店的收银屏消息", PosMessageErrorCodes.Forbidden);
            }

            scopeCodes = [storeFilter];
        }
        else if (actor.IsAdmin)
        {
            scopeCodes = null;
        }
        else
        {
            scopeCodes = actor.StoreCodes.ToList();
            if (scopeCodes.Count == 0)
            {
                return ApiResponse<PosMessageListDto>.OK(empty);
            }
        }

        var now = UtcNow;

        // 状态是现算的（取决于回执），不能直接在 SQL 里按状态翻页。做法：
        // 「开着的」（没撤回、没过期）最多活 7 天、数量有限，整批取出现算，分成 active 与「已确认完成」两堆；
        // 「关了的」（已撤回或已过期）一定属于 ended，在 SQL 里计数并按时间倒序取前 page*pageSize 条，再与「已确认完成」合并排序后切页。
        var open = await Scoped(scopeCodes)
            .Where(item => item.RevokedAtUtc == null && item.ExpiresAtUtc > now)
            .OrderByDescending(item => item.CreatedAtUtc)
            .Take(MaxOpenMessages)
            .ToListAsync(cancellationToken);
        var evaluated = await EvaluateAsync(open, now, cancellationToken);

        var candidates = new List<PosScreenMessage>();
        var total = 0;
        if (filter is null or "active")
        {
            var active = open.Where(item => evaluated[item.Id].Status == PosMessageStatuses.Active).ToList();
            candidates.AddRange(active);
            total += active.Count;
        }

        if (filter is null or "ended")
        {
            var openEnded = open.Where(item => evaluated[item.Id].Status != PosMessageStatuses.Active).ToList();
            candidates.AddRange(openEnded);
            total += openEnded.Count;

            total += await Scoped(scopeCodes)
                .Where(item => item.RevokedAtUtc != null || item.ExpiresAtUtc <= now)
                .CountAsync(cancellationToken);
            var closed = await Scoped(scopeCodes)
                .Where(item => item.RevokedAtUtc != null || item.ExpiresAtUtc <= now)
                .OrderByDescending(item => item.CreatedAtUtc)
                .Take(Math.Min(pageNumber * size, MaxEndedWindow))
                .ToListAsync(cancellationToken);
            candidates.AddRange(closed);
        }

        var pageItems = candidates
            .OrderByDescending(item => item.CreatedAtUtc)
            .ThenBy(item => item.Id, StringComparer.Ordinal)
            .Skip((pageNumber - 1) * size)
            .Take(size)
            .ToList();

        // 这一页里「关了的」消息还没算过回执统计，补算。
        var missing = pageItems.Where(item => !evaluated.ContainsKey(item.Id)).ToList();
        foreach (var pair in await EvaluateAsync(missing, now, cancellationToken))
        {
            evaluated[pair.Key] = pair.Value;
        }

        var storeNames = await LoadStoreNamesAsync(pageItems.Select(item => item.StoreCode), cancellationToken);
        var images = await LoadImagesAsync(pageItems.Select(item => item.Id).ToList(), cancellationToken);
        empty.Total = total;
        empty.Items = pageItems
            .Select(item => FillSummary(new PosMessageSummaryDto(), evaluated[item.Id], storeNames, images))
            .ToList();
        return ApiResponse<PosMessageListDto>.OK(empty);
    }

    public async Task<ApiResponse<PosMessageDetailDto>> GetAsync(
        PosMessageActor actor,
        string? id,
        CancellationToken cancellationToken)
    {
        var located = await FindAccessibleMessageAsync(actor, id, cancellationToken);
        return located.Error is not null
            ? Fail<PosMessageDetailDto>(located.Error.Value.Message, located.Error.Value.Code)
            : ApiResponse<PosMessageDetailDto>.OK(await BuildDetailAsync(actor, located.Message!, cancellationToken));
    }

    public async Task<ApiResponse<PosMessageDetailDto>> RevokeAsync(
        PosMessageActor actor,
        string? id,
        CancellationToken cancellationToken)
    {
        var located = await FindAccessibleMessageAsync(actor, id, cancellationToken);
        if (located.Error is not null)
        {
            return Fail<PosMessageDetailDto>(located.Error.Value.Message, located.Error.Value.Code);
        }

        var message = located.Message!;
        if (message.RevokedAtUtc is null)
        {
            var now = UtcNow;
            var status = (await EvaluateAsync([message], now, cancellationToken))[message.Id].Status;
            if (status != PosMessageStatuses.Active)
            {
                // 已确认完成或已过期的消息已经不在任何屏幕上，没有可撤回的了。
                return Fail<PosMessageDetailDto>("这条消息已经结束，不需要撤回", PosMessageErrorCodes.NotRevocable);
            }

            var messageId = message.Id;
            var revokedBy = Truncate(actor.UserName, 100);
            DateTime? revokedAtUtc = now;
            // 条件更新保证幂等：两个人同时撤回只记第一个人，后一个直接读到已撤回的结果。
            await _mainDb.Updateable<PosScreenMessage>()
                .SetColumns(item => new PosScreenMessage { RevokedAtUtc = revokedAtUtc, RevokedBy = revokedBy })
                .Where(item => item.Id == messageId && item.RevokedAtUtc == null)
                .ExecuteCommandAsync(cancellationToken);
            message = await Committed<PosScreenMessage>()
                .Where(item => item.Id == messageId)
                .FirstAsync(cancellationToken);
            _logger.LogInformation(
                "收银屏消息已撤回: MessageId={MessageId}, Store={StoreCode}, By={RevokedBy}",
                messageId,
                message.StoreCode,
                revokedBy);
        }

        // 已经撤回过的再撤回一次：什么都不改，照常返回详情。
        return ApiResponse<PosMessageDetailDto>.OK(await BuildDetailAsync(actor, message, cancellationToken));
    }

    // ───────────────────────── 内部：状态与回执的推导 ─────────────────────────

    private sealed record TargetState(
        string DeviceCode,
        string? DeviceSystem,
        string State,
        PosScreenMessageReceipt? Receipt,
        POSM_设备注册信息表? Device);

    private sealed record Evaluated(
        PosScreenMessage Message,
        IReadOnlyList<TargetState> Targets,
        string Status,
        PosMessageCountsDto Counts);

    /// <summary>
    /// 批量算出每条消息的目标设备、每台的回执状态、消息状态与计数。
    /// 目标设备：指定设备的消息 = 发送时存下的设备；发给全店的消息 = 该店现在的收银设备，再并上已有回执的设备
    /// （设备后来被停用或换店，它当时收到 / 确认过的记录仍然要算进去）。
    /// </summary>
    private async Task<Dictionary<string, Evaluated>> EvaluateAsync(
        IReadOnlyList<PosScreenMessage> messages,
        DateTime now,
        CancellationToken cancellationToken)
    {
        var result = new Dictionary<string, Evaluated>(StringComparer.Ordinal);
        if (messages.Count == 0)
        {
            return result;
        }

        var ids = messages.Select(item => item.Id).ToList();
        var receipts = new List<PosScreenMessageReceipt>();
        foreach (var chunk in ids.Chunk(LookupChunkSize))
        {
            var batch = chunk.ToList();
            receipts.AddRange(await Committed<PosScreenMessageReceipt>()
                .Where(item => batch.Contains(item.MessageId))
                .ToListAsync(cancellationToken));
        }

        var targetRows = new List<PosScreenMessageDevice>();
        foreach (var chunk in messages.Where(item => !item.TargetAllDevices).Select(item => item.Id).Chunk(LookupChunkSize))
        {
            var batch = chunk.ToList();
            targetRows.AddRange(await Committed<PosScreenMessageDevice>()
                .Where(item => batch.Contains(item.MessageId))
                .ToListAsync(cancellationToken));
        }

        var storeDevices = (await LoadCashierDevicesAsync(
                messages.Select(item => item.StoreCode).Distinct(StringComparer.OrdinalIgnoreCase).ToList(),
                cancellationToken))
            .GroupBy(device => device.分店代码!.Trim(), StringComparer.OrdinalIgnoreCase)
            .ToDictionary(
                group => group.Key,
                group => group.ToDictionary(DeviceCodeOf, StringComparer.OrdinalIgnoreCase),
                StringComparer.OrdinalIgnoreCase);
        var receiptsByMessage = receipts.ToLookup(item => item.MessageId, StringComparer.Ordinal);
        var targetsByMessage = targetRows.ToLookup(item => item.MessageId, StringComparer.Ordinal);

        foreach (var message in messages)
        {
            storeDevices.TryGetValue(message.StoreCode, out var devices);
            var receiptByDevice = new Dictionary<string, PosScreenMessageReceipt>(StringComparer.OrdinalIgnoreCase);
            foreach (var receipt in receiptsByMessage[message.Id])
            {
                receiptByDevice[receipt.DeviceCode.Trim()] = receipt;
            }

            var targetCodes = message.TargetAllDevices
                ? (devices?.Keys ?? Enumerable.Empty<string>())
                    .Concat(receiptByDevice.Keys)
                    .Distinct(StringComparer.OrdinalIgnoreCase)
                    .ToList()
                : targetsByMessage[message.Id]
                    .Select(item => item.DeviceCode.Trim())
                    .Distinct(StringComparer.OrdinalIgnoreCase)
                    .ToList();

            var acked = targetCodes.Count(code =>
                receiptByDevice.TryGetValue(code, out var receipt) && receipt.AckedAtUtc is not null);
            var targets = targetCodes
                .OrderBy(code => code, StringComparer.OrdinalIgnoreCase)
                .Select(code =>
                {
                    receiptByDevice.TryGetValue(code, out var receipt);
                    POSM_设备注册信息表? device = null;
                    devices?.TryGetValue(code, out device);
                    return new TargetState(
                        code,
                        PosMessageRules.NormalizeCashierSystem(device?.设备系统 ?? receipt?.DeviceSystem)
                            ?? NullIfBlank(receipt?.DeviceSystem),
                        PosMessageRules.ResolveReceiptState(message.AckMode, receipt, acked > 0),
                        receipt,
                        device);
                })
                .ToList();

            result[message.Id] = new Evaluated(
                message,
                targets,
                PosMessageRules.ResolveStatus(message, targets.Count, acked, now),
                new PosMessageCountsDto
                {
                    Total = targets.Count,
                    Acked = acked,
                    Showing = targets.Count(item => item.State == PosMessageReceiptStates.Showing),
                    Undelivered = targets.Count(item => item.State == PosMessageReceiptStates.Undelivered),
                });
        }

        return result;
    }

    private async Task<PosMessageDetailDto> BuildDetailAsync(
        PosMessageActor actor,
        PosScreenMessage message,
        CancellationToken cancellationToken)
    {
        var now = UtcNow;
        var evaluated = (await EvaluateAsync([message], now, cancellationToken))[message.Id];
        var storeNames = await LoadStoreNamesAsync([message.StoreCode], cancellationToken);
        var images = await LoadImagesAsync([message.Id], cancellationToken);
        var clients = await LoadClientsAsync(evaluated.Targets.Select(item => item.DeviceCode).ToList(), cancellationToken);

        var detail = (PosMessageDetailDto)FillSummary(new PosMessageDetailDto(), evaluated, storeNames, images);
        detail.CanRevoke = actor.CanSend && evaluated.Status == PosMessageStatuses.Active;
        detail.Receipts = evaluated.Targets
            .Select(target =>
            {
                clients.TryGetValue(target.DeviceCode, out var client);
                return new PosMessageReceiptDto
                {
                    DeviceCode = target.DeviceCode,
                    DeviceSystem = target.DeviceSystem,
                    State = target.State,
                    DeliveredAtUtc = DeviceRuntimeTime.AsUtc(target.Receipt?.DeliveredAtUtc),
                    AckedAtUtc = DeviceRuntimeTime.AsUtc(target.Receipt?.AckedAtUtc),
                    AckedByCashierName = NullIfBlank(target.Receipt?.AckedByCashierName),
                    MinimizeCount = target.Receipt?.MinimizeCount ?? 0,
                    // 设备已经不在这家店的收银设备里（停用 / 换店）时按离线展示。
                    IsOnline = target.Device is not null && IsOnline(target.Device, now),
                    LastHeartbeatAt = DeviceRuntimeTime.AsUtc(target.Device?.最后心跳时间),
                    Supported = IsSupported(client, now),
                };
            })
            .ToList();
        return detail;
    }

    private PosMessageSummaryDto FillSummary(
        PosMessageSummaryDto dto,
        Evaluated evaluated,
        IReadOnlyDictionary<string, string> storeNames,
        ILookup<string, PosScreenMessageImage> images)
    {
        var message = evaluated.Message;
        dto.Id = message.Id;
        dto.StoreCode = message.StoreCode;
        dto.StoreName = storeNames.GetValueOrDefault(message.StoreCode) ?? message.StoreCode;
        dto.TargetAllDevices = message.TargetAllDevices;
        dto.DeviceCodes = message.TargetAllDevices ? [] : evaluated.Targets.Select(item => item.DeviceCode).ToList();
        dto.Body = message.Body;
        dto.IsUrgent = message.IsUrgent;
        dto.AckMode = message.AckMode;
        dto.SenderName = message.SenderName;
        dto.CreatedAtUtc = DeviceRuntimeTime.AsUtc(message.CreatedAtUtc);
        dto.ExpiresAtUtc = DeviceRuntimeTime.AsUtc(message.ExpiresAtUtc);
        dto.RevokedAtUtc = DeviceRuntimeTime.AsUtc(message.RevokedAtUtc);
        dto.Status = evaluated.Status;
        dto.Counts = evaluated.Counts;
        dto.Images = images[message.Id]
            .OrderBy(item => item.SortOrder)
            .Select(item => new PosMessageImageDto
            {
                Id = item.Id,
                // 给 App 的地址每次现签、短时效；存在库里的长时效地址只给收银端用，不下发给 App。
                Url = _uploadService.GetSignedDownloadUrl(item.ObjectKey, PosMessageRules.AppImageUrlLifetimeSeconds),
                Width = item.Width,
                Height = item.Height,
            })
            .ToList();
        return dto;
    }

    // ───────────────────────── 内部：取数 ─────────────────────────

    /// <summary>
    /// 读消息 / 目标设备 / 图片 / 回执一律只读已提交的数据。主库连接默认给查询加 WITH (NOLOCK)（脏读），
    /// 对这几张表不行：幂等检查会读到另一个并发请求还没提交、随后被唯一索引拒掉的那一行，把一条不存在的消息当成发送成功返回；
    /// 状态推导也会把还没落库的确认算进去。SqlWith.Null = 不加任何表提示，按连接的隔离级别读。
    /// </summary>
    private ISugarQueryable<T> Committed<T>() => _mainDb.Queryable<T>().With(SqlWith.Null);

    private ISugarQueryable<PosScreenMessage> Scoped(List<string>? storeCodes)
    {
        // 名单比对提醒由系统生成，不是谁发的消息：不进列表，也不计入未处理数。
        var faceHitPrefix = Features.FaceMatch.FaceHitAlerts.ClientRequestIdPrefix;
        var query = Committed<PosScreenMessage>()
            .Where(item => item.ClientRequestId == null || !item.ClientRequestId.StartsWith(faceHitPrefix));
        return storeCodes is null ? query : query.Where(item => storeCodes.Contains(item.StoreCode));
    }

    private async Task<(Store? Store, (string Message, string Code)? Error)> FindAccessibleStoreAsync(
        PosMessageActor actor,
        string? storeCode,
        CancellationToken cancellationToken)
    {
        var code = storeCode?.Trim();
        if (string.IsNullOrEmpty(code))
        {
            return (null, ("请选择分店", PosMessageErrorCodes.InvalidRequest));
        }

        // 先判范围再查库：无权的分店不去探测它是否存在。
        if (!actor.CanAccessStore(code))
        {
            return (null, ("无权操作这家分店的收银屏消息", PosMessageErrorCodes.Forbidden));
        }

        var store = await _mainDb.Queryable<Store>()
            .Where(item => item.StoreCode == code && !item.IsDeleted)
            .FirstAsync(cancellationToken);
        return store is null
            ? (null, ("分店不存在", PosMessageErrorCodes.NotFound))
            : (store, null);
    }

    private async Task<(PosScreenMessage? Message, (string Message, string Code)? Error)> FindAccessibleMessageAsync(
        PosMessageActor actor,
        string? id,
        CancellationToken cancellationToken)
    {
        var messageId = id?.Trim().ToLowerInvariant();
        if (string.IsNullOrEmpty(messageId) || messageId.Length > 36)
        {
            return (null, ("消息不存在", PosMessageErrorCodes.NotFound));
        }

        var message = await Committed<PosScreenMessage>()
            .Where(item => item.Id == messageId)
            .FirstAsync(cancellationToken);
        if (message is null || PosMessageRules.IsFaceHitRequestId(message.ClientRequestId))
        {
            return (null, ("消息不存在", PosMessageErrorCodes.NotFound));
        }

        return actor.CanAccessStore(message.StoreCode)
            ? (message, null)
            : (null, ("无权查看这家分店的收银屏消息", PosMessageErrorCodes.Forbidden));
    }

    /// <summary>这些分店现在的收银设备（已启用的 Windows 收银 / 安卓平板 / iPad；手持机与员工 App 设备不算）。</summary>
    private async Task<List<POSM_设备注册信息表>> LoadCashierDevicesAsync(
        IReadOnlyCollection<string> storeCodes,
        CancellationToken cancellationToken)
    {
        var result = new List<POSM_设备注册信息表>();
        foreach (var chunk in storeCodes.Chunk(LookupChunkSize))
        {
            var codes = chunk.ToList();
            var candidates = await _posmDb.Queryable<POSM_设备注册信息表>()
                .Where(device => device.设备状态 == 1 && codes.Contains(device.分店代码!))
                .ToListAsync(cancellationToken);
            result.AddRange(candidates.Where(device =>
                !string.IsNullOrWhiteSpace(device.系统设备编号)
                && PosMessageRules.IsCashierDevice(device.设备状态, device.设备类型, device.设备系统)));
        }

        return result;
    }

    private async Task<Dictionary<string, PosScreenMessageClient>> LoadClientsAsync(
        IReadOnlyCollection<string> deviceCodes,
        CancellationToken cancellationToken)
    {
        var result = new Dictionary<string, PosScreenMessageClient>(StringComparer.OrdinalIgnoreCase);
        foreach (var chunk in deviceCodes.Distinct(StringComparer.OrdinalIgnoreCase).Chunk(LookupChunkSize))
        {
            var batch = chunk.ToList();
            foreach (var client in await _mainDb.Queryable<PosScreenMessageClient>()
                         .Where(item => batch.Contains(item.DeviceCode))
                         .ToListAsync(cancellationToken))
            {
                result[client.DeviceCode.Trim()] = client;
            }
        }

        return result;
    }

    private async Task<Dictionary<string, string>> LoadStoreNamesAsync(
        IEnumerable<string> storeCodes,
        CancellationToken cancellationToken)
    {
        var codes = storeCodes.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (codes.Count == 0)
        {
            return result;
        }

        // 已删除的分店也要查：历史消息仍然要显示当时的分店名。
        foreach (var store in await _mainDb.Queryable<Store>()
                     .Where(item => codes.Contains(item.StoreCode))
                     .ToListAsync(cancellationToken))
        {
            result[store.StoreCode] = store.StoreName;
        }

        return result;
    }

    private async Task<ILookup<string, PosScreenMessageImage>> LoadImagesAsync(
        IReadOnlyList<string> messageIds,
        CancellationToken cancellationToken)
    {
        var rows = new List<PosScreenMessageImage>();
        foreach (var chunk in messageIds.Chunk(LookupChunkSize))
        {
            var batch = chunk.ToList();
            rows.AddRange(await Committed<PosScreenMessageImage>()
                .Where(item => batch.Contains(item.MessageId!))
                .ToListAsync(cancellationToken));
        }

        return rows.ToLookup(item => item.MessageId!, StringComparer.Ordinal);
    }

    // ───────────────────────── 内部：小工具 ─────────────────────────

    private static string DeviceCodeOf(POSM_设备注册信息表 device) => device.系统设备编号.Trim();

    /// <summary>库里的「是否在线」断电后会一直停在 true，必须连心跳时间一起看，口径与「设备管理」页相同。</summary>
    private static bool IsOnline(POSM_设备注册信息表 device, DateTime now) =>
        PosApiEntryRules.IsOnline(device.是否在线, device.最后心跳时间, now);

    private static bool IsSupported(PosScreenMessageClient? client, DateTime now) =>
        client is not null && client.LastSeenAtUtc >= now.Subtract(PosMessageRules.SupportedWindow);

    private static string ResolveSenderName(PosMessageActor actor) =>
        NullIfBlank(actor.DisplayName) ?? NullIfBlank(actor.UserName) ?? "HQ";

    private static string? NullIfBlank(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();

    private static string Truncate(string value, int maxLength) =>
        value.Length <= maxLength ? value : value[..maxLength];

    private static ApiResponse<T> Fail<T>(string message, string code) => ApiResponse<T>.Error(message, code);
}
