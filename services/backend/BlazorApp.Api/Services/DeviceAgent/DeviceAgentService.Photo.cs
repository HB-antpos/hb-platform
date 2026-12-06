using System.Globalization;
using BlazorApp.Api.Features.Notifications;
using BlazorApp.Api.Models;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Services.DeviceAgent;

/// <summary>
/// 查找设备 · 远程拍照第 1 期（方案 docs/plans/2026-12-06-android-device-agent-remote-photo.md，12-06 用户 7 条全按推荐拍板）：
/// 下 photo 指令（理由必填、每台每 24 小时 3 次、30 分钟有效）、平板上传照片、管理端看 / 下载 / 保全 / 删除、每日清理到期照片，全程写审计流水。
/// 第 2 期（不依赖丢失模式的两项）：照片传回后推送给发起人、拍照审计明细查询（见 DeviceAgentService.PhotoEvents.cs）。
/// 照片字节只在 COS 私有对象里；平板与浏览器都只经主后台存取，不发预签名地址。
/// </summary>
public sealed partial class DeviceAgentService
{
    // ---------------------------------------------------------------- 管理端：下指令

    /// <summary>
    /// 拍照前查一下：能不能拍、24 小时内还剩几次、有没有一条在等、平板现在像不像在门店。
    /// 网络判断只给结论（STORE / AWAY / UNKNOWN），不给坐标与 Wi-Fi 名：下拍照指令的人不一定有看位置的权限。
    /// </summary>
    public async Task<ApiResponse<DeviceAgentPhotoPrecheckDto>> GetPhotoPrecheckAsync(string? deviceId)
    {
        var device = await LoadDeviceAsync(deviceId);
        if (device is null)
        {
            return Fail<DeviceAgentPhotoPrecheckDto>("没有这台设备", DeviceAgentErrorCodes.DeviceNotFound);
        }

        var now = UtcNow;
        var reason = DeviceAgentPhotoRules.UnavailableReason(
            device,
            await LoadFindDevicePolicyAsync(),
            ParseHeartbeat(device.LastHeartbeatJson));
        var (remaining, nextSlot) = await LoadPhotoQuotaAsync(device, now);
        var latest = await db.Queryable<DeviceAgentLocation>()
            .Where(item => !item.IsDeleted && item.DeviceRowId == device.Id)
            .OrderBy(item => item.ReceivedAtUtc, OrderByType.Desc)
            .OrderBy(item => item.Id, OrderByType.Desc)
            .FirstAsync();
        var storeRows = latest is null ? [] : await LoadStoreNetworkRowsAsync(device.StoreCode, now);
        return ApiResponse<DeviceAgentPhotoPrecheckDto>.OK(new DeviceAgentPhotoPrecheckDto
        {
            CanTakePhoto = reason is null,
            UnavailableReason = reason,
            QuotaRemaining = remaining,
            QuotaNextSlotAtUtc = nextSlot,
            CommandPending = await HasPendingPhotoCommandAsync(device, now),
            Network = DeviceAgentPhotoRules.NetworkHint(latest, storeRows, now),
            NetworkObservedAtUtc = latest is null ? null : AsUtc(latest.ReceivedAtUtc),
        });
    }

    /// <summary>
    /// 下一条 photo 指令（前后摄各拍一张）。拦截顺序：设备不存在 → 已吊销 → 不能拍（范围 / 管家没报相机 / 没权限 / 相机停用 / 没镜头）
    /// → 已有一条在等 → 24 小时内已满 3 条 → 理由不合格 → 服务器没配照片存储。拦下的一律不留指令记录。
    /// 指令与 REQUESTED 审计（带理由）在同一个事务里写；写完立即触发唤醒信号。
    /// </summary>
    public async Task<ApiResponse<DeviceAgentDeviceDto>> RequestPhotoCommandAsync(
        string? deviceId,
        DeviceAgentPhotoRequest? request,
        string operatorName,
        string? clientIp = null)
    {
        var device = await LoadDeviceAsync(deviceId);
        if (device is null)
        {
            return Fail<DeviceAgentDeviceDto>("没有这台设备", DeviceAgentErrorCodes.DeviceNotFound);
        }

        if (device.RevokedAtUtc is not null)
        {
            return Fail<DeviceAgentDeviceDto>("这台设备已被吊销，无法下达指令", DeviceAgentErrorCodes.DeviceRevoked);
        }

        var unavailable = DeviceAgentPhotoRules.UnavailableReason(
            device,
            await LoadFindDevicePolicyAsync(),
            ParseHeartbeat(device.LastHeartbeatJson));
        if (unavailable is not null)
        {
            return Fail<DeviceAgentDeviceDto>(
                DeviceAgentPhotoRules.UnavailableMessage(unavailable),
                DeviceAgentErrorCodes.PhotoUnavailable);
        }

        var now = UtcNow;
        if (await HasPendingPhotoCommandAsync(device, now))
        {
            return Fail<DeviceAgentDeviceDto>("已经有一条拍照指令在等这台平板执行", DeviceAgentErrorCodes.CommandPending);
        }

        var (remaining, _) = await LoadPhotoQuotaAsync(device, now);
        if (remaining <= 0)
        {
            return Fail<DeviceAgentDeviceDto>(
                $"这台平板 24 小时内已经拍过 {DeviceAgentPhotoValues.QuotaLimit} 次，请稍后再试",
                DeviceAgentErrorCodes.PhotoQuotaExceeded);
        }

        var (reasonCode, note, problem) = DeviceAgentPhotoRules.ValidateRequest(request);
        if (problem is not null)
        {
            return Fail<DeviceAgentDeviceDto>(problem, DeviceAgentErrorCodes.InvalidRequest);
        }

        if (photoStore is not { IsConfigured: true })
        {
            // 存储没配好时不让平板白拍：照片拍了也没地方放。
            return Fail<DeviceAgentDeviceDto>("服务器没有配置照片存储，暂时不能远程拍照", DeviceAgentErrorCodes.PhotoStorageUnavailable);
        }

        var requestedBy = Truncate(operatorName, 100);
        var commandId = await InsertPhotoCommandAsync(device, requestedBy, requestedBy, clientIp, reasonCode!, note, now);
        // 审计：谁、什么时候、对哪家店哪台平板下了拍照、理由是什么。
        logger.LogWarning(
            "{Operator} 对门店 {StoreCode} 的设备管家设备 {DeviceId} 下达了远程拍照指令 {CommandId}，理由 {ReasonCode}",
            operatorName,
            device.StoreCode,
            device.DeviceId,
            commandId,
            reasonCode);
        return ApiResponse<DeviceAgentDeviceDto>.OK(await ToDtoAsync(device));
    }

    /// <summary>
    /// 写一条 photo 指令和它的 REQUESTED 审计（同一个事务），再叫醒平板。人工下的和丢失模式自动下的都走这里。
    /// alsoInTransaction：要和指令一起成败的其它写入，参数是指令编号。
    /// </summary>
    private async Task<long> InsertPhotoCommandAsync(
        DeviceAgentDevice device,
        string requestedBy,
        string eventActor,
        string? clientIp,
        string reasonCode,
        string? note,
        DateTime now,
        Func<long, Task>? alsoInTransaction = null)
    {
        long commandId = 0;
        var transaction = await db.Ado.UseTranAsync(async () =>
        {
            commandId = await db.Insertable(new DeviceAgentCommand
            {
                DeviceRowId = device.Id,
                DeviceId = device.DeviceId,
                StoreCode = device.StoreCode,
                CommandType = DeviceAgentCommandTypes.Photo,
                Status = DeviceAgentCommandStatuses.Pending,
                RequestedBy = requestedBy,
                RequestedAtUtc = now,
                ExpiresAtUtc = now.Add(DeviceAgentPhotoValues.CommandValidFor),
                CreatedAt = now,
                CreatedBy = requestedBy,
            }).ExecuteReturnBigIdentityAsync();
            await db.Insertable(new DeviceAgentPhotoEvent
            {
                AtUtc = now,
                EventType = DeviceAgentPhotoValues.EventRequested,
                Actor = eventActor,
                ClientIp = TruncateOrNull(clientIp, 50),
                CommandId = commandId,
                DeviceRowId = device.Id,
                StoreCode = device.StoreCode,
                ReasonCode = reasonCode,
                Detail = note,
            }).ExecuteCommandAsync();
            if (alsoInTransaction is not null)
            {
                await alsoInTransaction(commandId);
            }
        });
        if (!transaction.IsSuccess)
        {
            logger.LogError(transaction.ErrorException, "设备管家设备 {DeviceId} 的拍照指令写库失败", device.DeviceId);
            throw transaction.ErrorException ?? new InvalidOperationException("拍照指令写库失败");
        }

        _commandSignal.Notify(device.Id);
        return commandId;
    }

    // ---------------------------------------------------------------- 平板：上传

    /// <summary>
    /// 平板上传一张照片（每张单独一个请求，≤600 KB）。永久拒收回 PhotoUploadRejected（管家这一张不再重试）；
    /// 存储失败回 PhotoStorageUnavailable（管家下一轮重试）。同一指令同一镜头只收第一张：重传回原来那张的编号，不覆盖。
    /// </summary>
    public async Task<ApiResponse<DeviceAgentPhotoUploadResult>> RecordPhotoUploadAsync(
        DeviceAgentDevice device,
        long commandId,
        string? lens,
        byte[] bytes,
        string? capturedAtHeader,
        string? darkHeader,
        CancellationToken cancellationToken = default)
    {
        if (!DeviceAgentPhotoRules.IsValidLens(lens))
        {
            return Fail<DeviceAgentPhotoUploadResult>("镜头只能是 front 或 back", DeviceAgentErrorCodes.PhotoUploadRejected);
        }

        var command = await db.Queryable<DeviceAgentCommand>()
            .FirstAsync(item => !item.IsDeleted && item.CommandId == commandId && item.DeviceRowId == device.Id);
        if (command is null || command.CommandType != DeviceAgentCommandTypes.Photo)
        {
            return Fail<DeviceAgentPhotoUploadResult>("没有这条拍照指令", DeviceAgentErrorCodes.PhotoUploadRejected);
        }

        var existing = await FindPhotoAsync(commandId, lens!);
        if (existing is not null)
        {
            return ApiResponse<DeviceAgentPhotoUploadResult>.OK(new DeviceAgentPhotoUploadResult(existing.PhotoGuid, Duplicate: true));
        }

        var now = UtcNow;
        if (now - AsUtc(command.RequestedAtUtc) > DeviceAgentPhotoValues.UploadAcceptWindow)
        {
            return Fail<DeviceAgentPhotoUploadResult>("拍照指令已超过 24 小时，不再接收照片", DeviceAgentErrorCodes.PhotoUploadRejected);
        }

        if (bytes.Length == 0 || bytes.Length > DeviceAgentPhotoValues.MaxUploadBytes)
        {
            return Fail<DeviceAgentPhotoUploadResult>("照片大小不对", DeviceAgentErrorCodes.PhotoUploadRejected);
        }

        if (DeviceAgentPhotoRules.ReadJpegSize(bytes) is not var (width, height)
            || width > DeviceAgentPhotoValues.MaxDimension
            || height > DeviceAgentPhotoValues.MaxDimension)
        {
            return Fail<DeviceAgentPhotoUploadResult>("不是合格的 JPEG 照片", DeviceAgentErrorCodes.PhotoUploadRejected);
        }

        if (photoStore is not { IsConfigured: true })
        {
            return Fail<DeviceAgentPhotoUploadResult>("服务器没有配置照片存储", DeviceAgentErrorCodes.PhotoStorageUnavailable);
        }

        var objectKey = DeviceAgentPhotoRules.BuildObjectKey(device.DeviceId, commandId, lens!, now);
        var saved = await photoStore.SaveAsync(objectKey, bytes, cancellationToken);
        if (!saved.Success)
        {
            logger.LogWarning("设备管家设备 {DeviceId} 的照片 {CommandId}/{Lens} 存 COS 失败", device.DeviceId, commandId, lens);
            return Fail<DeviceAgentPhotoUploadResult>("照片保存失败，请稍后重传", DeviceAgentErrorCodes.PhotoStorageUnavailable);
        }

        var isDark = string.Equals(darkHeader?.Trim(), "true", StringComparison.OrdinalIgnoreCase);
        // 丢失模式自动拍的照片入库时就由系统保全：丢失期间和结案后 90 天内都不能按 30 天删（拍板第 9 条）。
        var lostCase = await LoadAutoPhotoCaseAsync(command);
        var row = new DeviceAgentPhoto
        {
            PhotoGuid = Guid.NewGuid(),
            CommandId = commandId,
            DeviceRowId = device.Id,
            DeviceId = device.DeviceId,
            StoreCode = device.StoreCode,
            Lens = lens!,
            CapturedAtUtc = DeviceAgentPhotoRules.ParseCapturedAt(capturedAtHeader?.Trim(), now),
            ReceivedAtUtc = now,
            Width = width,
            Height = height,
            Bytes = bytes.Length,
            Sha256 = DeviceAgentPhotoRules.Sha256Hex(bytes),
            IsDark = isDark,
            ObjectKey = objectKey,
            ExpiresAtUtc = now.AddDays(DeviceAgentPhotoValues.RetentionDays),
            HeldAtUtc = lostCase is null ? null : now,
            HeldBy = lostCase is null ? null : DeviceAgentPhotoValues.SystemActor,
            HoldReason = lostCase is null ? null : LostCaseLabel(lostCase.Id),
            CreatedAt = now,
            CreatedBy = DeviceAgentPhotoValues.DeviceActor,
        };
        try
        {
            row.Id = await db.Insertable(row).ExecuteReturnBigIdentityAsync();
        }
        catch (Exception error) when (error is not OperationCanceledException)
        {
            // 关键位置：两次重传几乎同时到达时，唯一索引 (CommandId, Lens) 只让一行写进去。
            // 输的那一次删掉自己刚存的对象，回赢的那一张；查不到说明是别的写库错误，照常抛出。
            var winner = await FindPhotoAsync(commandId, lens!);
            if (winner is null)
            {
                throw;
            }

            await photoStore.DeleteAsync(objectKey, cancellationToken);
            return ApiResponse<DeviceAgentPhotoUploadResult>.OK(new DeviceAgentPhotoUploadResult(winner.PhotoGuid, Duplicate: true));
        }

        await InsertPhotoEventAsync(
            row,
            DeviceAgentPhotoValues.EventUploaded,
            DeviceAgentPhotoValues.DeviceActor,
            clientIp: null,
            detail: $"{width}x{height} {bytes.Length}B{(isDark ? " dark" : string.Empty)}",
            now);
        if (lostCase is not null)
        {
            await InsertPhotoEventAsync(
                row,
                DeviceAgentPhotoValues.EventHeld,
                DeviceAgentPhotoValues.SystemActor,
                clientIp: null,
                row.HoldReason,
                now);
        }

        logger.LogInformation(
            "设备管家设备 {DeviceId} 上传了远程照片 {CommandId}/{Lens}（{Width}x{Height}，{Bytes} 字节）",
            device.DeviceId,
            commandId,
            lens,
            width,
            height,
            bytes.Length);
        if (lostCase is null)
        {
            await NotifyPhotoUploadedAsync(command, device, now);
        }
        else
        {
            await NotifyLostPhotoUploadedAsync(command, device, lostCase, now);
        }

        return ApiResponse<DeviceAgentPhotoUploadResult>.OK(new DeviceAgentPhotoUploadResult(row.PhotoGuid, Duplicate: false));
    }

    /// <summary>
    /// 第 2 期：某条拍照指令的照片入库后推送给下指令的人。同一条指令只推一次（幂等键在发布器里去重，第二张不再推）。
    /// <list type="bullet">
    /// <item>指令表只记了登录名（<c>User.Identity.Name</c> = <c>User.Username</c>），这里按登录名反查账号：
    /// 只认启用、未删除且唯一的一个；查不到或不唯一就不推，不猜人。</item>
    /// <item>正文只给平板编号与门店，不带照片；类型前缀 <c>device-agent.</c> 是推送敏感前缀，锁屏上只显示通用文案。</item>
    /// <item>照片已经存好：推送失败只记日志，绝不能让上传失败（否则管家会重传）；也不跟随请求的取消令牌，
    /// 否则管家断开连接会让这次推送丢掉，而重传会直接回 duplicate、不会再走到这里。</item>
    /// </list>
    /// </summary>
    private async Task NotifyPhotoUploadedAsync(DeviceAgentCommand command, DeviceAgentDevice device, DateTime now)
    {
        if (notificationPublisher is null)
        {
            return;
        }

        try
        {
            if (await FindUniqueActiveUserAsync(command.RequestedBy) is not { } requester)
            {
                return;
            }

            await notificationPublisher.PublishAsync(new NotificationPublishRequest
            {
                Type = AppNotificationTypes.DeviceAgentPhotoUploaded,
                // 与其他业务通知同一约定：标题正文是后端固定的英文，员工 App 中英文界面都原样展示（用词对齐 App 英文界面的 Remote photo）。
                Title = "Remote photo received",
                Body = $"Tablet {DisplayName(device)} (store {device.StoreCode}) has uploaded the remote photo.",
                Audience = NotificationAudience.ForUsers(requester),
                Data = new Dictionary<string, string>
                {
                    ["deviceId"] = device.DeviceId,
                    ["commandId"] = command.CommandId.ToString(CultureInfo.InvariantCulture),
                },
                StoreCode = device.StoreCode,
                DedupeKey = DeviceAgentPhotoValues.PhotoUploadedDedupeKey(command.CommandId),
                ExpiresAtUtc = now.AddDays(DeviceAgentPhotoValues.RetentionDays),
            });
        }
        catch (Exception error)
        {
            logger.LogWarning(error, "远程拍照 {CommandId} 的照片已传回，但推送给发起人失败", command.CommandId);
        }
    }

    // ---------------------------------------------------------------- 管理端：看、保全、删除

    /// <summary>一台平板最近几天的拍照指令与照片（新的在前，最多 200 组）。吊销过的平板也能看（找丢失的平板时正需要）。</summary>
    public async Task<ApiResponse<DeviceAgentPhotoListDto>> GetPhotoListAsync(string? deviceId, int? days)
    {
        var range = days ?? DeviceAgentPhotoValues.DefaultListDays;
        if (range is < 1 or > DeviceAgentPhotoValues.MaxListDays)
        {
            return Fail<DeviceAgentPhotoListDto>(
                $"天数要在 1 到 {DeviceAgentPhotoValues.MaxListDays} 之间",
                DeviceAgentErrorCodes.InvalidRequest);
        }

        var device = await LoadDeviceAsync(deviceId);
        if (device is null)
        {
            return Fail<DeviceAgentPhotoListDto>("没有这台设备", DeviceAgentErrorCodes.DeviceNotFound);
        }

        var now = UtcNow;
        var since = now.AddDays(-range);
        var commands = await db.Queryable<DeviceAgentCommand>()
            .Where(item => !item.IsDeleted
                && item.DeviceRowId == device.Id
                && item.CommandType == DeviceAgentCommandTypes.Photo
                && item.RequestedAtUtc >= since)
            .OrderBy(item => item.CommandId, OrderByType.Desc)
            .Take(DeviceAgentPhotoValues.MaxListGroups)
            .ToListAsync();
        var commandIds = commands.Select(item => item.CommandId).ToList();
        var photos = commandIds.Count == 0
            ? []
            : await db.Queryable<DeviceAgentPhoto>()
                .Where(item => !item.IsDeleted && commandIds.Contains(item.CommandId))
                .ToListAsync();
        string[] wantedEvents =
        [
            DeviceAgentPhotoValues.EventRequested,
            DeviceAgentPhotoValues.EventViewed,
            DeviceAgentPhotoValues.EventDownloaded,
            DeviceAgentPhotoValues.EventDeleted,
        ];
        var events = commandIds.Count == 0
            ? []
            : await db.Queryable<DeviceAgentPhotoEvent>()
                .Where(item => commandIds.Contains(item.CommandId) && wantedEvents.Contains(item.EventType))
                .OrderBy(item => item.Id)
                .ToListAsync();
        var manuallyDeleted = events
            .Where(item => item.EventType == DeviceAgentPhotoValues.EventDeleted && item.PhotoId is not null)
            .Select(item => item.PhotoId!.Value)
            .ToHashSet();

        var groups = commands.Select(command =>
        {
            var commandEvents = events.Where(item => item.CommandId == command.CommandId).ToList();
            var requested = commandEvents.FirstOrDefault(item => item.EventType == DeviceAgentPhotoValues.EventRequested);
            var views = commandEvents
                .Where(item => item.EventType is DeviceAgentPhotoValues.EventViewed or DeviceAgentPhotoValues.EventDownloaded)
                .ToList();
            var dto = ToCommandDto(command, now);
            return new DeviceAgentPhotoGroupDto
            {
                CommandId = command.CommandId,
                Status = dto.Status,
                ResultDetail = command.ResultDetail,
                RequestedBy = command.RequestedBy,
                RequestedAtUtc = dto.RequestedAtUtc,
                FinishedAtUtc = dto.FinishedAtUtc,
                ExpiresAtUtc = dto.ExpiresAtUtc,
                StoreCode = command.StoreCode,
                ReasonCode = requested?.ReasonCode,
                ReasonNote = requested?.Detail,
                ViewCount = views.Count,
                Viewers = views.Select(item => item.Actor).Distinct(StringComparer.Ordinal).ToList(),
                Photos = photos
                    .Where(item => item.CommandId == command.CommandId)
                    // 先前摄后后摄，和拍的顺序一致。
                    .OrderBy(item => item.Lens == DeviceAgentPhotoValues.LensFront ? 0 : 1)
                    .Select(item => ToPhotoDto(item, manuallyDeleted.Contains(item.Id)))
                    .ToList(),
            };
        }).ToList();

        return ApiResponse<DeviceAgentPhotoListDto>.OK(new DeviceAgentPhotoListDto
        {
            DeviceId = device.DeviceId,
            StoreCode = device.StoreCode,
            Groups = groups,
        });
    }

    /// <summary>
    /// 取一张照片的字节（主后台从 COS 读出原样回给调用方）。每次成功都记一条 VIEWED（下载记 DOWNLOADED）。
    /// 删掉的、过期的、不存在的一律回 PhotoNotFound。
    /// </summary>
    public async Task<ApiResponse<DeviceAgentPhotoContent>> GetPhotoContentAsync(
        string? photoId,
        bool download,
        string operatorName,
        string? clientIp = null,
        CancellationToken cancellationToken = default)
    {
        var photo = await LoadPhotoByGuidAsync(photoId);
        if (photo is null || photo.PurgedAtUtc is not null)
        {
            return Fail<DeviceAgentPhotoContent>("照片不存在或已删除", DeviceAgentErrorCodes.PhotoNotFound);
        }

        if (photoStore is not { IsConfigured: true })
        {
            return Fail<DeviceAgentPhotoContent>("服务器没有配置照片存储", DeviceAgentErrorCodes.PhotoStorageUnavailable);
        }

        var read = await photoStore.ReadAsync(photo.ObjectKey, cancellationToken);
        if (!read.Success || read.Data is not { Length: > 0 } bytes)
        {
            logger.LogWarning("读取远程照片 {PhotoId} 失败：{Message}", photo.PhotoGuid, read.Message);
            return Fail<DeviceAgentPhotoContent>("照片读取失败，请稍后再试", DeviceAgentErrorCodes.PhotoStorageUnavailable);
        }

        var now = UtcNow;
        await InsertPhotoEventAsync(
            photo,
            download ? DeviceAgentPhotoValues.EventDownloaded : DeviceAgentPhotoValues.EventViewed,
            Truncate(operatorName, 100),
            clientIp,
            detail: null,
            now);
        if (download)
        {
            logger.LogWarning(
                "{Operator} 下载了设备管家设备 {DeviceId} 的远程照片 {CommandId}/{Lens}",
                operatorName,
                photo.DeviceId,
                photo.CommandId,
                photo.Lens);
        }

        return ApiResponse<DeviceAgentPhotoContent>.OK(
            new DeviceAgentPhotoContent(bytes, $"device-{photo.DeviceId}-{photo.CommandId}-{photo.Lens}.jpg"));
    }

    /// <summary>保全 / 取消保全：保全的照片不自动删，要交警方时用。已经是目标状态时不重复记审计。</summary>
    public async Task<ApiResponse<DeviceAgentPhotoDto>> SetPhotoHoldAsync(
        string? photoId,
        bool hold,
        DeviceAgentPhotoActionRequest? request,
        string operatorName,
        string? clientIp = null)
    {
        var (reason, problem) = DeviceAgentPhotoRules.ValidateActionReason(request);
        if (problem is not null)
        {
            return Fail<DeviceAgentPhotoDto>(problem, DeviceAgentErrorCodes.InvalidRequest);
        }

        var photo = await LoadPhotoByGuidAsync(photoId);
        if (photo is null || photo.PurgedAtUtc is not null)
        {
            return Fail<DeviceAgentPhotoDto>("照片不存在或已删除", DeviceAgentErrorCodes.PhotoNotFound);
        }

        // 丢失模式由系统保全的照片，人可以再点一次保全接过去：接过去之后，结案满 90 天系统也不会替他取消。
        var takeOver = hold && photo.HeldBy == DeviceAgentPhotoValues.SystemActor;
        if ((photo.HeldAtUtc is not null) == hold && !takeOver)
        {
            return ApiResponse<DeviceAgentPhotoDto>.OK(ToPhotoDto(photo, deletedManually: false));
        }

        var now = UtcNow;
        var actor = Truncate(operatorName, 100);
        photo.HeldAtUtc = hold ? now : null;
        photo.HeldBy = hold ? actor : null;
        photo.HoldReason = hold ? reason : null;
        photo.UpdatedAt = now;
        photo.UpdatedBy = actor;
        // 只在「还没被删」时改：和每日清理并发时，清理先删了就不再保全一张已经不存在的照片。
        var affected = await db.Updateable(photo)
            .UpdateColumns(item => new { item.HeldAtUtc, item.HeldBy, item.HoldReason, item.UpdatedAt, item.UpdatedBy })
            .Where(item => item.Id == photo.Id && item.PurgedAtUtc == null)
            .ExecuteCommandAsync();
        if (affected != 1)
        {
            return Fail<DeviceAgentPhotoDto>("照片不存在或已删除", DeviceAgentErrorCodes.PhotoNotFound);
        }

        await InsertPhotoEventAsync(
            photo,
            hold ? DeviceAgentPhotoValues.EventHeld : DeviceAgentPhotoValues.EventUnheld,
            actor,
            clientIp,
            reason,
            now);
        logger.LogWarning(
            "{Operator} {Action}了设备管家设备 {DeviceId} 的远程照片 {PhotoId}：{Reason}",
            operatorName,
            hold ? "保全" : "取消保全",
            photo.DeviceId,
            photo.PhotoGuid,
            reason);
        return ApiResponse<DeviceAgentPhotoDto>.OK(ToPhotoDto(photo, deletedManually: false));
    }

    /// <summary>手动删除：先删 COS 对象，删成功才记 PurgedAtUtc 与 DELETED。保全中的不能删（先取消保全）。</summary>
    public async Task<ApiResponse<DeviceAgentPhotoDto>> DeletePhotoAsync(
        string? photoId,
        DeviceAgentPhotoActionRequest? request,
        string operatorName,
        string? clientIp = null,
        CancellationToken cancellationToken = default)
    {
        var (reason, problem) = DeviceAgentPhotoRules.ValidateActionReason(request);
        if (problem is not null)
        {
            return Fail<DeviceAgentPhotoDto>(problem, DeviceAgentErrorCodes.InvalidRequest);
        }

        var photo = await LoadPhotoByGuidAsync(photoId);
        if (photo is null || photo.PurgedAtUtc is not null)
        {
            return Fail<DeviceAgentPhotoDto>("照片不存在或已删除", DeviceAgentErrorCodes.PhotoNotFound);
        }

        if (photo.HeldAtUtc is not null)
        {
            return Fail<DeviceAgentPhotoDto>("这张照片在保全中，先取消保全才能删除", DeviceAgentErrorCodes.PhotoHeld);
        }

        if (photoStore is not { IsConfigured: true })
        {
            return Fail<DeviceAgentPhotoDto>("服务器没有配置照片存储", DeviceAgentErrorCodes.PhotoStorageUnavailable);
        }

        var deleted = await photoStore.DeleteAsync(photo.ObjectKey, cancellationToken);
        if (!deleted.Success)
        {
            return Fail<DeviceAgentPhotoDto>("照片删除失败，请稍后再试", DeviceAgentErrorCodes.PhotoStorageUnavailable);
        }

        var now = UtcNow;
        var actor = Truncate(operatorName, 100);
        photo.PurgedAtUtc = now;
        photo.UpdatedAt = now;
        photo.UpdatedBy = actor;
        var affected = await db.Updateable(photo)
            .UpdateColumns(item => new { item.PurgedAtUtc, item.UpdatedAt, item.UpdatedBy })
            .Where(item => item.Id == photo.Id && item.PurgedAtUtc == null)
            .ExecuteCommandAsync();
        if (affected == 1)
        {
            await InsertPhotoEventAsync(photo, DeviceAgentPhotoValues.EventDeleted, actor, clientIp, reason, now);
            logger.LogWarning(
                "{Operator} 删除了设备管家设备 {DeviceId} 的远程照片 {PhotoId}：{Reason}",
                operatorName,
                photo.DeviceId,
                photo.PhotoGuid,
                reason);
        }

        return ApiResponse<DeviceAgentPhotoDto>.OK(ToPhotoDto(photo, deletedManually: true));
    }

    // ---------------------------------------------------------------- 每日清理

    /// <summary>
    /// 到期（收到后 30 天）且没保全的照片：先删 COS 对象，删成功再写 PurgedAtUtc 与 PURGED；删失败的留到第二天再试。
    /// 由 DeviceAgentBatteryDailyWorker 每天悉尼 04:10 后调一次；可重复执行。
    /// </summary>
    public async Task<DeviceAgentPhotoPurgeResult> PurgeExpiredPhotosAsync(CancellationToken cancellationToken)
    {
        var now = UtcNow;
        // 先放开结案满 90 天的案件的自动照片，下面这一次就能把它们删掉。
        await ReleaseExpiredLostPhotoHoldsAsync(now, cancellationToken);
        var due = await db.Queryable<DeviceAgentPhoto>()
            .Where(item => !item.IsDeleted
                && item.PurgedAtUtc == null
                && item.HeldAtUtc == null
                && item.ExpiresAtUtc <= now)
            // 丢失案件还开着：标记之后收到的照片（含人工拍的）到期也不删，结案后再按平时的规则。
            .Where(item => SqlFunc.Subqueryable<DeviceAgentLostCase>()
                .Where(lostCase => lostCase.IsOpen
                    && lostCase.DeviceRowId == item.DeviceRowId
                    && item.ReceivedAtUtc >= lostCase.MarkedAtUtc)
                .NotAny())
            .OrderBy(item => item.ExpiresAtUtc)
            .Take(DeviceAgentPhotoValues.MaxPurgePerRun)
            .ToListAsync();
        if (due.Count == 0)
        {
            return new DeviceAgentPhotoPurgeResult(0, 0);
        }

        if (photoStore is not { IsConfigured: true })
        {
            logger.LogWarning("有 {Count} 张远程照片到期，但服务器没有配置照片存储，删不了 COS 对象", due.Count);
            return new DeviceAgentPhotoPurgeResult(0, due.Count);
        }

        var purged = 0;
        var failed = 0;
        foreach (var photo in due)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var deleted = await photoStore.DeleteAsync(photo.ObjectKey, cancellationToken);
            if (!deleted.Success)
            {
                failed++;
                continue;
            }

            photo.PurgedAtUtc = now;
            photo.UpdatedAt = now;
            photo.UpdatedBy = DeviceAgentPhotoValues.SystemActor;
            // 删对象和这一步之间有人点了保全：对象已经没了，照样记成已删，免得列表里留一张取不到的「保全」照片。
            var affected = await db.Updateable(photo)
                .UpdateColumns(item => new { item.PurgedAtUtc, item.UpdatedAt, item.UpdatedBy })
                .Where(item => item.Id == photo.Id && item.PurgedAtUtc == null)
                .ExecuteCommandAsync();
            if (affected == 1)
            {
                await InsertPhotoEventAsync(
                    photo,
                    DeviceAgentPhotoValues.EventPurged,
                    DeviceAgentPhotoValues.SystemActor,
                    clientIp: null,
                    detail: null,
                    now);
                purged++;
            }
        }

        if (failed > 0)
        {
            logger.LogWarning("远程照片到期清理：{Failed} 张的 COS 对象没删掉，明天再试", failed);
        }

        return new DeviceAgentPhotoPurgeResult(purged, failed);
    }

    // ---------------------------------------------------------------- 内部

    private async Task<DeviceAgentDevice?> LoadDeviceAsync(string? deviceId)
    {
        var normalizedId = deviceId?.Trim().ToLowerInvariant();
        if (!DeviceAgentCredentials.IsDeviceIdShapeValid(normalizedId))
        {
            return null;
        }

        return await db.Queryable<DeviceAgentDevice>()
            .FirstAsync(item => !item.IsDeleted && item.DeviceId == normalizedId);
    }

    private async Task<DeviceAgentPhoto?> LoadPhotoByGuidAsync(string? photoId)
    {
        if (!Guid.TryParse(photoId?.Trim(), out var guid))
        {
            return null;
        }

        return await db.Queryable<DeviceAgentPhoto>().FirstAsync(item => !item.IsDeleted && item.PhotoGuid == guid);
    }

    private Task<DeviceAgentPhoto?> FindPhotoAsync(long commandId, string lens) =>
        db.Queryable<DeviceAgentPhoto>()
            .FirstAsync(item => !item.IsDeleted && item.CommandId == commandId && item.Lens == lens)!;

    private Task<bool> HasPendingPhotoCommandAsync(DeviceAgentDevice device, DateTime now) =>
        db.Queryable<DeviceAgentCommand>()
            .AnyAsync(item => !item.IsDeleted
                && item.DeviceRowId == device.Id
                && item.CommandType == DeviceAgentCommandTypes.Photo
                && item.Status == DeviceAgentCommandStatuses.Pending
                && item.ExpiresAtUtc > now);

    /// <summary>24 小时内（按下达时间滚动，失败的也算）还剩几次，以及计入的最早一条过窗口的时刻。</summary>
    private async Task<(int Remaining, DateTime? NextSlotAtUtc)> LoadPhotoQuotaAsync(DeviceAgentDevice device, DateTime now)
    {
        var since = now - DeviceAgentPhotoValues.QuotaWindow;
        var counted = await db.Queryable<DeviceAgentCommand>()
            .Where(item => !item.IsDeleted
                && item.DeviceRowId == device.Id
                && item.CommandType == DeviceAgentCommandTypes.Photo
                // 丢失模式自动拍的不占人工的名额（拍板第 6 条），它自己有每小时一次的限制。
                && item.RequestedBy != DeviceAgentLostValues.AutoPhotoRequester
                && item.RequestedAtUtc > since)
            .OrderBy(item => item.RequestedAtUtc)
            .Select(item => item.RequestedAtUtc)
            .ToListAsync();
        var remaining = Math.Max(0, DeviceAgentPhotoValues.QuotaLimit - counted.Count);
        DateTime? nextSlot = counted.Count == 0 ? null : AsUtc(counted[0]) + DeviceAgentPhotoValues.QuotaWindow;
        return (remaining, nextSlot);
    }

    private Task InsertPhotoEventAsync(
        DeviceAgentPhoto photo,
        string eventType,
        string actor,
        string? clientIp,
        string? detail,
        DateTime now) =>
        db.Insertable(new DeviceAgentPhotoEvent
        {
            AtUtc = now,
            EventType = eventType,
            Actor = Truncate(actor, 100),
            ClientIp = TruncateOrNull(clientIp, 50),
            CommandId = photo.CommandId,
            PhotoId = photo.Id,
            DeviceRowId = photo.DeviceRowId,
            StoreCode = photo.StoreCode,
            Detail = TruncateOrNull(detail, 200),
        }).ExecuteCommandAsync();

    private static DeviceAgentPhotoDto ToPhotoDto(DeviceAgentPhoto photo, bool deletedManually) => new()
    {
        PhotoId = photo.PhotoGuid,
        CommandId = photo.CommandId,
        Lens = photo.Lens,
        CapturedAtUtc = photo.CapturedAtUtc is { } capturedAt ? AsUtc(capturedAt) : null,
        ReceivedAtUtc = AsUtc(photo.ReceivedAtUtc),
        Width = photo.Width,
        Height = photo.Height,
        Bytes = photo.Bytes,
        IsDark = photo.IsDark,
        ExpiresAtUtc = AsUtc(photo.ExpiresAtUtc),
        Held = photo.HeldAtUtc is not null,
        HeldBy = photo.HeldBy,
        HeldAtUtc = photo.HeldAtUtc is { } heldAt ? AsUtc(heldAt) : null,
        HoldReason = photo.HoldReason,
        State = DeviceAgentPhotoRules.StateOf(photo, deletedManually),
        RemovedAtUtc = photo.PurgedAtUtc is { } purgedAt ? AsUtc(purgedAt) : null,
    };

    /// <summary>
    /// 按登录名找要推送的人。指令和案件只记了登录名（<c>User.Identity.Name</c> = <c>User.Username</c>）：
    /// 只认启用、未删除且唯一的一个；查不到或不唯一返回 null，不猜人。
    /// </summary>
    private async Task<string?> FindUniqueActiveUserAsync(string? username)
    {
        var name = username?.Trim();
        if (string.IsNullOrEmpty(name))
        {
            return null;
        }

        var userGuids = await db.Queryable<User>()
            .Where(user => user.Username == name && user.IsActive && !user.IsDeleted)
            .Select(user => user.UserGUID)
            .Take(2)
            .ToListAsync();
        if (userGuids.Count == 1)
        {
            return userGuids[0];
        }

        logger.LogInformation("设备管家通知的收件人 {Username} 没有唯一的启用账号（找到 {Count} 个），不推送", name, userGuids.Count);
        return null;
    }

    /// <summary>
    /// 通知正文里怎么称呼一台平板。设备编号是 32 位十六进制，人读不懂：优先写序列号（Web / 员工 App 列表也这样称呼平板），
    /// 没有才退回编号前 8 位。跳转只认 Data 里的完整 deviceId，正文只给人看。
    /// </summary>
    private static string DisplayName(DeviceAgentDevice device) =>
        string.IsNullOrWhiteSpace(device.SerialNumber)
            ? device.DeviceId[..Math.Min(8, device.DeviceId.Length)]
            : device.SerialNumber.Trim();

    private static string Truncate(string value, int maxLength) =>
        value.Length <= maxLength ? value : value[..maxLength];

    private static string? TruncateOrNull(string? value, int maxLength) =>
        string.IsNullOrWhiteSpace(value) ? null : Truncate(value.Trim(), maxLength);
}
