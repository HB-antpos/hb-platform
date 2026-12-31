using System.Globalization;
using System.Text.Json;
using BlazorApp.Api.Features.Notifications;
using BlazorApp.Api.Models;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Services.DeviceAgent;

/// <summary>
/// 查找设备 · 丢失模式（方案 docs/plans/2026-12-06-android-device-agent-lost-mode.md，12-06 用户 10 项全按推荐拍板）：
/// 标记丢失 → 平板设 PIN、锁屏、留言、高频定位 → 断网再联系时标红、推送、按条件自动拍照 → 已找回 → 平板确认清掉 PIN 后结案。
/// 案件在主后台说了算：平板只按策略里的 lostMode 行事，「重新联网」「拍不拍」「结不结案」都在这里判定，不依赖平板的时钟。
/// </summary>
public sealed partial class DeviceAgentService
{
    // ---------------------------------------------------------------- 管理端：标记

    /// <summary>标记前查一下：能不能标、能不能设 PIN、最近什么时候联系过、像不像正在门店使用。只给结论，不给坐标与 Wi-Fi 名。</summary>
    public async Task<ApiResponse<DeviceAgentLostPrecheckDto>> GetLostPrecheckAsync(string? deviceId)
    {
        var device = await LoadDeviceAsync(deviceId);
        if (device is null)
        {
            return Fail<DeviceAgentLostPrecheckDto>("没有这台设备", DeviceAgentErrorCodes.DeviceNotFound);
        }

        var now = UtcNow;
        var heartbeat = ParseHeartbeat(device.LastHeartbeatJson);
        var findDevice = await LoadFindDevicePolicyAsync();
        var reason = DeviceAgentLostRules.UnavailableReason(
            device,
            findDevice,
            heartbeat,
            hasOpenCase: await LoadOpenLostCaseAsync(device.Id) is not null);
        var (network, likelyInUse, lastContact) = await LoadLostUsageAsync(device, now);
        return ApiResponse<DeviceAgentLostPrecheckDto>.OK(new DeviceAgentLostPrecheckDto
        {
            CanMarkLost = reason is null,
            UnavailableReason = reason,
            CanSetPin = IsLockResetTokenActive(device.LastHeartbeatJson),
            LastContactAtUtc = AsUtcOrNull(lastContact),
            Network = network,
            LikelyInUse = likelyInUse,
            KioskState = ReadKioskStatus(heartbeat, now)?.State,
            AutoPhotoAvailable = DeviceAgentPhotoRules.IsPhotoInScope(findDevice, device.StoreCode),
            ConfirmCodeSource = DeviceAgentLostRules.ConfirmCode(device).Source,
            Notice = DeviceAgentLostNoticeRules.OrDefault(findDevice?.LostNotice),
        });
    }

    /// <summary>
    /// 标记丢失：建案件、生成 PIN（加密存库）、作废还没执行的「重置锁屏密码」，再叫醒平板。
    /// 拦截顺序：设备不存在 → 已吊销 → 已在丢失中 → 管家不支持 / 不在范围 → 填写不合格 → 自动拍照不在范围。
    /// 设不了 PIN 的平板也允许标：令牌可能过一会儿才生效，定位和留言照样有用。
    /// </summary>
    public async Task<ApiResponse<DeviceAgentLostCaseDto>> MarkLostAsync(
        string? deviceId,
        DeviceAgentMarkLostRequest? request,
        string operatorName,
        string? clientIp = null)
    {
        var device = await LoadDeviceAsync(deviceId);
        if (device is null)
        {
            return Fail<DeviceAgentLostCaseDto>("没有这台设备", DeviceAgentErrorCodes.DeviceNotFound);
        }

        var findDevice = await LoadFindDevicePolicyAsync();
        var unavailable = DeviceAgentLostRules.UnavailableReason(
            device,
            findDevice,
            ParseHeartbeat(device.LastHeartbeatJson),
            hasOpenCase: await LoadOpenLostCaseAsync(device.Id) is not null);
        if (unavailable is not null)
        {
            return Fail<DeviceAgentLostCaseDto>(DeviceAgentLostRules.UnavailableMessage(unavailable), unavailable switch
            {
                DeviceAgentLostValues.UnavailableRevoked => DeviceAgentErrorCodes.DeviceRevoked,
                DeviceAgentLostValues.UnavailableAlreadyLost => DeviceAgentErrorCodes.LostModeActive,
                _ => DeviceAgentErrorCodes.LostModeUnavailable,
            });
        }

        var now = UtcNow;
        var (_, likelyInUse, lastContact) = await LoadLostUsageAsync(device, now);
        var (mark, problem) = DeviceAgentLostRules.ValidateMark(request, device, likelyInUse);
        if (mark is null)
        {
            return Fail<DeviceAgentLostCaseDto>(problem!, DeviceAgentErrorCodes.InvalidRequest);
        }

        if (request!.AutoPhoto && !DeviceAgentPhotoRules.IsPhotoInScope(findDevice, device.StoreCode))
        {
            return Fail<DeviceAgentLostCaseDto>(
                "这台平板不在「远程拍照」的范围内，不能开自动拍照",
                DeviceAgentErrorCodes.LostAutoPhotoUnavailable);
        }

        if (lostPinProtector is null)
        {
            // 生产一定会注入；缺了就不标，免得建出一个设不上 PIN、也看不到 PIN 的案件。
            logger.LogError("没有注入丢失平板 PIN 的加密器，不能标记丢失");
            return Fail<DeviceAgentLostCaseDto>("保存失败，请稍后再试", DeviceAgentErrorCodes.LostSaveFailed);
        }

        var actor = Truncate(operatorName, 100);
        var lostCase = new DeviceAgentLostCase
        {
            DeviceRowId = device.Id,
            DeviceId = device.DeviceId,
            StoreCode = device.StoreCode,
            IsOpen = true,
            Status = DeviceAgentLostValues.StatusOpen,
            ReasonCode = mark.ReasonCode,
            ReasonNote = mark.ReasonNote,
            ContactPhone = mark.ContactPhone,
            Message = mark.Message,
            Rev = 1,
            PinCipher = lostPinProtector.Protect(DeviceAgentLostRules.NewPin()),
            AutoPhoto = request.AutoPhoto,
            AutoPhotoUntilUtc = request.AutoPhoto ? now + DeviceAgentLostValues.AutoPhotoValidFor : null,
            // 关键位置：初值取标记前最后一次联系。本来就离线的平板，标记后第一次联系才会算「重新联网」；
            // 在线的平板取的是唤醒通道的时间（心跳可能是 15 分钟前的），不会一标记就误报。
            LastContactAtUtc = lastContact,
            MarkedBy = actor,
            MarkedAtUtc = now,
            CreatedAt = now,
            CreatedBy = actor,
        };
        var transaction = await db.Ado.UseTranAsync(async () =>
        {
            lostCase.Id = await db.Insertable(lostCase).ExecuteReturnBigIdentityAsync();
            await InsertLostEventAsync(
                lostCase,
                DeviceAgentLostEventTypes.Marked,
                actor,
                clientIp,
                // Web 和员工 App 按这个格式拆开翻译（「代码：说明；自动拍照 72 小时」），改格式要三处一起改。
                $"{lostCase.ReasonCode}{(lostCase.ReasonNote is null ? string.Empty : $"：{lostCase.ReasonNote}")}"
                    + (lostCase.AutoPhoto ? "；自动拍照 72 小时" : string.Empty),
                now);
            // 还在等执行的「重置锁屏密码」会把马上要设的 PIN 清掉，一并作废。
            await CancelPendingCommandsAsync(
                device.Id,
                DeviceAgentCommandTypes.ResetLockPassword,
                requestedBy: null,
                undeliveredOnly: false,
                DeviceAgentLostValues.CancelledByLostMode,
                actor,
                now);
        });
        if (!transaction.IsSuccess)
        {
            // 两个人同时标记：过滤唯一索引只让一个案件写进去，输的那个回「已在丢失中」。
            if (await LoadOpenLostCaseAsync(device.Id) is not null)
            {
                return Fail<DeviceAgentLostCaseDto>("这台平板已经在丢失模式中", DeviceAgentErrorCodes.LostModeActive);
            }

            logger.LogError(transaction.ErrorException, "设备管家设备 {DeviceId} 标记丢失写库失败", device.DeviceId);
            return Fail<DeviceAgentLostCaseDto>("保存失败，请稍后再试", DeviceAgentErrorCodes.LostSaveFailed);
        }

        _commandSignal.Notify(device.Id);
        logger.LogWarning(
            "{Operator} 把门店 {StoreCode} 的设备管家设备 {DeviceId} 标记为丢失（案件 {CaseId}，理由 {ReasonCode}，自动拍照 {AutoPhoto}）",
            operatorName,
            device.StoreCode,
            device.DeviceId,
            lostCase.Id,
            lostCase.ReasonCode,
            lostCase.AutoPhoto);
        return ApiResponse<DeviceAgentLostCaseDto>.OK(ToLostCaseDto<DeviceAgentLostCaseDto>(lostCase, device));
    }

    // ---------------------------------------------------------------- 管理端：看

    /// <summary>案件列表，新的在前，最多 200 条。status：open（默认，含等平板确认的）/ closed（最近 days 天结案的）/ all。</summary>
    public async Task<ApiResponse<List<DeviceAgentLostCaseDto>>> GetLostCasesAsync(string? status, int? days)
    {
        var wanted = string.IsNullOrWhiteSpace(status) ? "open" : status.Trim().ToLowerInvariant();
        var range = days ?? DeviceAgentLostValues.DefaultListDays;
        if (wanted is not ("open" or "closed" or "all") || range is < 1 or > DeviceAgentLostValues.MaxListDays)
        {
            return Fail<List<DeviceAgentLostCaseDto>>(
                $"status 只能是 open、closed 或 all，天数要在 1 到 {DeviceAgentLostValues.MaxListDays} 之间",
                DeviceAgentErrorCodes.InvalidRequest);
        }

        var includeOpen = wanted is "open" or "all";
        var includeClosed = wanted is "closed" or "all";
        var since = UtcNow.AddDays(-range);
        var cases = await db.Queryable<DeviceAgentLostCase>()
            .Where(item => !item.IsDeleted)
            .WhereIF(includeOpen && !includeClosed, item => item.IsOpen)
            .WhereIF(includeClosed && !includeOpen, item => !item.IsOpen && item.ClosedAtUtc >= since)
            .WhereIF(includeOpen && includeClosed, item => item.IsOpen || item.ClosedAtUtc >= since)
            .OrderBy(item => item.Id, OrderByType.Desc)
            .Take(DeviceAgentLostValues.MaxListItems)
            .ToListAsync();
        var rowIds = cases.Select(item => item.DeviceRowId).Distinct().ToList();
        var devices = rowIds.Count == 0
            ? []
            : (await db.Queryable<DeviceAgentDevice>().Where(item => rowIds.Contains(item.Id)).ToListAsync())
                .ToDictionary(item => item.Id);
        return ApiResponse<List<DeviceAgentLostCaseDto>>.OK(
            cases.Select(item => ToLostCaseDto<DeviceAgentLostCaseDto>(item, devices.GetValueOrDefault(item.DeviceRowId))).ToList());
    }

    public async Task<ApiResponse<DeviceAgentLostCaseDetailDto>> GetLostCaseAsync(long caseId)
    {
        var (lostCase, device) = await LoadLostCaseAsync(caseId);
        if (lostCase is null)
        {
            return Fail<DeviceAgentLostCaseDetailDto>("找不到这个丢失案件", DeviceAgentErrorCodes.LostCaseNotFound);
        }

        var events = await db.Queryable<DeviceAgentLostEvent>()
            .Where(item => item.CaseId == caseId)
            .OrderBy(item => item.Id, OrderByType.Desc)
            .Take(DeviceAgentLostValues.MaxEvents)
            .ToListAsync();
        var report = device is null ? null : DeviceAgentLostRules.ParseReport(ParseHeartbeat(device.LastHeartbeatJson));
        var dto = ToLostCaseDto<DeviceAgentLostCaseDetailDto>(lostCase, device);
        dto.Agent = report is null
            ? null
            : new DeviceAgentLostAgentStatusDto
            {
                State = report.State,
                CaseId = report.CaseId,
                Rev = report.Rev,
                UserUnlocked = report.UserUnlocked,
                PinApplied = report.PinApplied,
                PinError = report.PinError,
                LockInfoApplied = report.LockInfoApplied,
                KeyguardInLockTask = report.KeyguardInLockTask,
                Service = report.Service,
                IntervalSeconds = report.IntervalSeconds,
                Queued = report.Queued,
                OldestQueuedAtUtc = report.OldestQueuedAtUtc,
                LastFixAtUtc = report.LastFixAtUtc,
                PinCleared = report.PinCleared,
                ReportedAtUtc = AsUtcOrNull(device!.LastHeartbeatAtUtc),
            };
        dto.Events = events.Select(item => new DeviceAgentLostEventDto
        {
            Id = item.Id,
            EventType = item.EventType,
            Actor = item.Actor,
            ClientIp = item.ClientIp,
            Detail = item.Detail,
            CommandId = item.CommandId,
            AtUtc = AsUtc(item.AtUtc),
        }).ToList();
        return ApiResponse<DeviceAgentLostCaseDetailDto>.OK(dto);
    }

    /// <summary>丢失期间的轨迹，新的在前，最多 5000 点。按平板取到的时间排：断网后补传的点，收到的时间都挤在一起。</summary>
    public async Task<ApiResponse<DeviceAgentLostLocationsDto>> GetLostCaseLocationsAsync(long caseId)
    {
        var (lostCase, _) = await LoadLostCaseAsync(caseId);
        if (lostCase is null)
        {
            return Fail<DeviceAgentLostLocationsDto>("找不到这个丢失案件", DeviceAgentErrorCodes.LostCaseNotFound);
        }

        var rows = await db.Queryable<DeviceAgentLocation>()
            .Where(item => !item.IsDeleted && item.LostCaseId == caseId)
            .OrderBy(item => SqlFunc.IsNull(item.CapturedAtUtc, item.ReceivedAtUtc), OrderByType.Desc)
            .OrderBy(item => item.Id, OrderByType.Desc)
            .Take(DeviceAgentLostValues.MaxCaseLocations + 1)
            .ToListAsync();
        return ApiResponse<DeviceAgentLostLocationsDto>.OK(new DeviceAgentLostLocationsDto
        {
            CaseId = lostCase.Id,
            DeviceId = lostCase.DeviceId,
            StoreCode = lostCase.StoreCode,
            Items = rows.Take(DeviceAgentLostValues.MaxCaseLocations).Select(ToLocationDto).ToList(),
            Truncated = rows.Count > DeviceAgentLostValues.MaxCaseLocations,
        });
    }

    /// <summary>看解锁 PIN。先写审计再给 PIN：审计没写成就不给看。</summary>
    public async Task<ApiResponse<DeviceAgentLostPinDto>> GetLostCasePinAsync(
        long caseId,
        string operatorName,
        string? clientIp = null)
    {
        var (lostCase, _) = await LoadLostCaseAsync(caseId);
        if (lostCase is null)
        {
            return Fail<DeviceAgentLostPinDto>("找不到这个丢失案件", DeviceAgentErrorCodes.LostCaseNotFound);
        }

        if (TryReadPin(lostCase) is not { } pin)
        {
            return Fail<DeviceAgentLostPinDto>("这个案件的解锁 PIN 已清除或无法读取", DeviceAgentErrorCodes.LostPinUnavailable);
        }

        await InsertLostEventAsync(lostCase, DeviceAgentLostEventTypes.PinViewed, operatorName, clientIp, detail: null, UtcNow);
        logger.LogWarning(
            "{Operator} 查看了丢失案件 {CaseId}（设备管家设备 {DeviceId}）的解锁 PIN",
            operatorName,
            lostCase.Id,
            lostCase.DeviceId);
        return ApiResponse<DeviceAgentLostPinDto>.OK(new DeviceAgentLostPinDto(pin, AsUtcOrNull(lostCase.PinAppliedAtUtc)));
    }

    // ---------------------------------------------------------------- 管理端：改

    /// <summary>改锁屏上的留言和电话，版本加 1，平板据此重设。内容没变就不动。</summary>
    public async Task<ApiResponse<DeviceAgentLostCaseDto>> EditLostCaseAsync(
        long caseId,
        DeviceAgentEditLostCaseRequest? request,
        string operatorName,
        string? clientIp = null)
    {
        var (phone, phoneProblem) = DeviceAgentLostRules.ValidatePhone(request?.ContactPhone);
        var (message, messageProblem) = DeviceAgentLostRules.ValidateMessage(request?.Message);
        if ((phoneProblem ?? messageProblem) is { } problem)
        {
            return Fail<DeviceAgentLostCaseDto>(problem, DeviceAgentErrorCodes.InvalidRequest);
        }

        return await ChangeLostCaseAsync(caseId, operatorName, async (lostCase, actor, now) =>
        {
            if (lostCase.Status != DeviceAgentLostValues.StatusOpen)
            {
                return LostChange.WrongState;
            }

            if (lostCase.ContactPhone == phone && lostCase.Message == message)
            {
                return LostChange.Unchanged;
            }

            var affected = await db.Updateable<DeviceAgentLostCase>()
                .SetColumns(item => new DeviceAgentLostCase
                {
                    ContactPhone = phone!,
                    Message = message!,
                    Rev = item.Rev + 1,
                    UpdatedAt = now,
                    UpdatedBy = actor,
                })
                .Where(item => item.Id == caseId && item.Status == DeviceAgentLostValues.StatusOpen)
                .ExecuteCommandAsync();
            if (affected != 1)
            {
                return LostChange.WrongState;
            }

            await InsertLostEventAsync(
                lostCase,
                DeviceAgentLostEventTypes.Edited,
                actor,
                clientIp,
                // Web 和员工 App 按这个格式拆开翻译，改格式要三处一起改。
                $"电话：{phone}；留言：{message}",
                now);
            return LostChange.SavedAndWake;
        });
    }

    /// <summary>「知道了」：取消重新联网的红标。</summary>
    public Task<ApiResponse<DeviceAgentLostCaseDto>> AcknowledgeLostCaseAsync(
        long caseId,
        string operatorName,
        string? clientIp = null) =>
        ChangeLostCaseAsync(caseId, operatorName, async (lostCase, actor, now) =>
        {
            var affected = await db.Updateable<DeviceAgentLostCase>()
                .SetColumns(item => new DeviceAgentLostCase { ReconnectUnacknowledged = false, UpdatedAt = now, UpdatedBy = actor })
                .Where(item => item.Id == caseId && item.ReconnectUnacknowledged)
                .ExecuteCommandAsync();
            if (affected != 1)
            {
                return LostChange.Unchanged;
            }

            await InsertLostEventAsync(lostCase, DeviceAgentLostEventTypes.Acknowledged, actor, clientIp, detail: null, now);
            return LostChange.Saved;
        });

    /// <summary>续期（再开 72 小时）或停止自动拍照。只有标记时勾过的案件能续：没勾过的等于没有人为它确认过。</summary>
    public async Task<ApiResponse<DeviceAgentLostCaseDto>> SetLostAutoPhotoAsync(
        long caseId,
        DeviceAgentLostAutoPhotoRequest? request,
        string operatorName,
        string? clientIp = null)
    {
        var action = request?.Action?.Trim().ToLowerInvariant();
        if (action is not (DeviceAgentLostValues.AutoPhotoActionExtend or DeviceAgentLostValues.AutoPhotoActionStop))
        {
            return Fail<DeviceAgentLostCaseDto>("action 只能是 extend 或 stop", DeviceAgentErrorCodes.InvalidRequest);
        }

        var extend = action == DeviceAgentLostValues.AutoPhotoActionExtend;
        if (extend && request!.Acknowledged != true)
        {
            return Fail<DeviceAgentLostCaseDto>("请确认自动拍照只用于找回这台平板", DeviceAgentErrorCodes.InvalidRequest);
        }

        return await ChangeLostCaseAsync(caseId, operatorName, async (lostCase, actor, now) =>
        {
            if (lostCase.Status != DeviceAgentLostValues.StatusOpen)
            {
                return LostChange.WrongState;
            }

            if (!extend)
            {
                var stopped = await db.Updateable<DeviceAgentLostCase>()
                    .SetColumns(item => new DeviceAgentLostCase { AutoPhoto = false, UpdatedAt = now, UpdatedBy = actor })
                    .Where(item => item.Id == caseId && item.AutoPhoto)
                    .ExecuteCommandAsync();
                if (stopped != 1)
                {
                    return LostChange.Unchanged;
                }

                await CancelAutoPhotoCommandsAsync(lostCase, actor, now);
                await InsertLostEventAsync(lostCase, DeviceAgentLostEventTypes.AutoPhotoStopped, actor, clientIp, detail: null, now);
                return LostChange.Saved;
            }

            var device = await db.Queryable<DeviceAgentDevice>().FirstAsync(item => item.Id == lostCase.DeviceRowId);
            if (lostCase.AutoPhotoUntilUtc is null
                || !DeviceAgentLostRules.TracksLocation(lostCase)
                || device is null
                || !DeviceAgentPhotoRules.IsPhotoInScope(await LoadFindDevicePolicyAsync(), device.StoreCode))
            {
                return LostChange.AutoPhotoUnavailable;
            }

            var until = now + DeviceAgentLostValues.AutoPhotoValidFor;
            var extended = await db.Updateable<DeviceAgentLostCase>()
                .SetColumns(item => new DeviceAgentLostCase
                {
                    AutoPhoto = true,
                    AutoPhotoUntilUtc = until,
                    // 续期之前那次联网不再补拍，等下一次重新联网。
                    AutoPhotoCheckedAtUtc = now,
                    UpdatedAt = now,
                    UpdatedBy = actor,
                })
                .Where(item => item.Id == caseId && item.Status == DeviceAgentLostValues.StatusOpen)
                .ExecuteCommandAsync();
            if (extended != 1)
            {
                return LostChange.WrongState;
            }

            await InsertLostEventAsync(
                lostCase,
                DeviceAgentLostEventTypes.AutoPhotoExtended,
                actor,
                clientIp,
                until.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture),
                now);
            return LostChange.Saved;
        });
    }

    /// <summary>
    /// 已找回 / 误标：案件转成「等平板确认」，策略立刻改发 active=false，平板在线几秒内就解除。
    /// 平板确认过设上 PIN 的，另下一条清密码指令：指令在平板解锁前也能执行，先于策略处理，是双保险。
    /// 结案要等平板在心跳里说 PIN 清掉了（见 <see cref="RecordLostHeartbeatAsync"/>），在那之前 PIN 还能看，离线的平板靠它解锁。
    /// </summary>
    public async Task<ApiResponse<DeviceAgentLostCaseDto>> MarkLostCaseFoundAsync(
        long caseId,
        DeviceAgentLostFoundRequest? request,
        string operatorName,
        string? clientIp = null)
    {
        var reason = request?.ReasonCode?.Trim();
        if (reason is null || !DeviceAgentLostValues.FoundReasonCodes.Contains(reason, StringComparer.Ordinal))
        {
            return Fail<DeviceAgentLostCaseDto>("请选择「已找回」还是「误标」", DeviceAgentErrorCodes.InvalidRequest);
        }

        var note = string.IsNullOrWhiteSpace(request!.Note) ? null : request.Note.Trim();
        if (note is { Length: > DeviceAgentLostValues.MaxNoteLength })
        {
            return Fail<DeviceAgentLostCaseDto>(
                $"说明最多 {DeviceAgentLostValues.MaxNoteLength} 个字",
                DeviceAgentErrorCodes.InvalidRequest);
        }

        return await ChangeLostCaseAsync(caseId, operatorName, async (lostCase, actor, now) =>
        {
            if (lostCase.Status == DeviceAgentLostValues.StatusReleasing)
            {
                // 重复点：已经在等平板确认了，再叫醒一次就行。
                return LostChange.UnchangedButWake;
            }

            var affected = await db.Updateable<DeviceAgentLostCase>()
                .SetColumns(item => new DeviceAgentLostCase
                {
                    Status = DeviceAgentLostValues.StatusReleasing,
                    FoundBy = actor,
                    FoundAtUtc = now,
                    FoundReason = reason,
                    FoundNote = note,
                    ReconnectUnacknowledged = false,
                    UpdatedAt = now,
                    UpdatedBy = actor,
                })
                .Where(item => item.Id == caseId && item.Status == DeviceAgentLostValues.StatusOpen)
                .ExecuteCommandAsync();
            if (affected != 1)
            {
                return LostChange.WrongState;
            }

            await CancelAutoPhotoCommandsAsync(lostCase, actor, now);
            var device = await db.Queryable<DeviceAgentDevice>().FirstAsync(item => item.Id == lostCase.DeviceRowId);
            // 重读：平板可能在我们读案件之后刚确认过 PIN，那样也要下清密码指令。
            var pinApplied = await db.Queryable<DeviceAgentLostCase>()
                .AnyAsync(item => item.Id == caseId && item.PinAppliedAtUtc != null);
            long? commandId = null;
            if (pinApplied && device is { RevokedAtUtc: null })
            {
                commandId = await db.Insertable(new DeviceAgentCommand
                {
                    DeviceRowId = device.Id,
                    DeviceId = device.DeviceId,
                    StoreCode = device.StoreCode,
                    CommandType = DeviceAgentCommandTypes.ResetLockPassword,
                    Status = DeviceAgentCommandStatuses.Pending,
                    RequestedBy = actor,
                    RequestedAtUtc = now,
                    ExpiresAtUtc = now + DeviceAgentLostValues.ReleaseCommandValidFor,
                    CreatedAt = now,
                    CreatedBy = actor,
                }).ExecuteReturnBigIdentityAsync();
            }

            await InsertLostEventAsync(
                lostCase,
                DeviceAgentLostEventTypes.Found,
                actor,
                clientIp,
                note is null ? reason : $"{reason}：{note}",
                now,
                commandId);
            return LostChange.SavedAndWake;
        });
    }

    /// <summary>
    /// 强制结案：不等平板确认。只收「等平板确认」的案件，所以一定先点过「已找回」或「误标」，为什么找回有记录。
    /// 用在平板再也不会回来确认的时候：被吊销了（凭据失效，取不到策略），或刷机后重新登记（设备编号变了）。
    /// <para>
    /// 结案会删掉 PIN，所以要多勾一项；平板还锁着又连不上总部的话，之后没有别的办法解锁。
    /// 只是离线的平板不受影响：没有开着的案件，策略发的就是 active=false，它回来后照样自己解除；
    /// 「已找回」时下的清密码指令也因此不作废（重新标记丢失时才作废，见 <see cref="MarkLostAsync"/>）。
    /// </para>
    /// </summary>
    public async Task<ApiResponse<DeviceAgentLostCaseDto>> ForceCloseLostCaseAsync(
        long caseId,
        DeviceAgentLostForceCloseRequest? request,
        string operatorName,
        string? clientIp = null)
    {
        var note = request?.Note?.Trim();
        if (string.IsNullOrEmpty(note))
        {
            return Fail<DeviceAgentLostCaseDto>("请写明为什么要强制结案", DeviceAgentErrorCodes.InvalidRequest);
        }

        if (note.Length > DeviceAgentLostValues.MaxNoteLength)
        {
            return Fail<DeviceAgentLostCaseDto>(
                $"说明最多 {DeviceAgentLostValues.MaxNoteLength} 个字",
                DeviceAgentErrorCodes.InvalidRequest);
        }

        if (!request!.Acknowledged)
        {
            return Fail<DeviceAgentLostCaseDto>("请确认平板已经解锁，或者不再需要解锁", DeviceAgentErrorCodes.InvalidRequest);
        }

        return await ChangeLostCaseAsync(caseId, operatorName, async (lostCase, actor, now) =>
        {
            if (!await CloseReleasingCaseAsync(caseId, actor, now))
            {
                return LostChange.WrongState;
            }

            await InsertLostEventAsync(lostCase, DeviceAgentLostEventTypes.ForceClosed, actor, clientIp, note, now);
            await InsertPinErasedEventAsync(lostCase, now);
            return LostChange.Saved;
        });
    }

    /// <summary>改案件的结果。</summary>
    private enum LostChange
    {
        Saved,
        SavedAndWake,
        Unchanged,
        UnchangedButWake,
        WrongState,
        AutoPhotoUnavailable,
    }

    /// <summary>
    /// 改案件的公共骨架：找案件 → 已结案的拒绝 → 在一个事务里改案件并写事件 → 需要时叫醒平板 → 回改完的案件。
    /// 每个改动自己用「带状态条件的 UPDATE」防并发，这里不加锁。
    /// </summary>
    private async Task<ApiResponse<DeviceAgentLostCaseDto>> ChangeLostCaseAsync(
        long caseId,
        string operatorName,
        Func<DeviceAgentLostCase, string, DateTime, Task<LostChange>> change)
    {
        var (lostCase, _) = await LoadLostCaseAsync(caseId);
        if (lostCase is null)
        {
            return Fail<DeviceAgentLostCaseDto>("找不到这个丢失案件", DeviceAgentErrorCodes.LostCaseNotFound);
        }

        if (!lostCase.IsOpen)
        {
            return Fail<DeviceAgentLostCaseDto>("案件状态已变，请刷新后再试", DeviceAgentErrorCodes.LostCaseState);
        }

        var outcome = LostChange.Unchanged;
        var transaction = await db.Ado.UseTranAsync(async () =>
            outcome = await change(lostCase, Truncate(operatorName, 100), UtcNow));
        if (!transaction.IsSuccess)
        {
            logger.LogError(transaction.ErrorException, "丢失案件 {CaseId} 写库失败", caseId);
            return Fail<DeviceAgentLostCaseDto>("保存失败，请稍后再试", DeviceAgentErrorCodes.LostSaveFailed);
        }

        switch (outcome)
        {
            case LostChange.WrongState:
                return Fail<DeviceAgentLostCaseDto>("案件状态已变，请刷新后再试", DeviceAgentErrorCodes.LostCaseState);
            case LostChange.AutoPhotoUnavailable:
                return Fail<DeviceAgentLostCaseDto>("这个案件现在不能自动拍照", DeviceAgentErrorCodes.LostAutoPhotoUnavailable);
            case LostChange.SavedAndWake or LostChange.UnchangedButWake:
                _commandSignal.Notify(lostCase.DeviceRowId);
                break;
        }

        var (changed, device) = await LoadLostCaseAsync(caseId);
        if (outcome is LostChange.Saved or LostChange.SavedAndWake)
        {
            logger.LogWarning(
                "{Operator} 改了丢失案件 {CaseId}（设备管家设备 {DeviceId}），现在状态 {Status}",
                operatorName,
                caseId,
                lostCase.DeviceId,
                changed!.Status);
        }

        return ApiResponse<DeviceAgentLostCaseDto>.OK(ToLostCaseDto<DeviceAgentLostCaseDto>(changed!, device));
    }

    // ---------------------------------------------------------------- 平板：策略

    /// <summary>
    /// 下发给平板的丢失模式。只有丢失中（OPEN）才发 active=true；已点「已找回」的发 false，平板据此解除。
    /// PIN 解不开（密钥环丢了）时照样发 active=true、只是不带 PIN：锁不住也比把丢失的平板放开强。
    /// 留言和电话是案件自己的；标题取策略里当前的设置，总部改了标题，正在丢失的平板下一轮同步就换。
    /// </summary>
    private DeviceAgentWireLostMode ToWireLostMode(DeviceAgentLostCase? lostCase, DeviceAgentLostNoticePolicy? notice)
    {
        if (lostCase is not { Status: DeviceAgentLostValues.StatusOpen })
        {
            return DeviceAgentWireLostMode.Inactive;
        }

        var text = DeviceAgentLostNoticeRules.For(notice, lostCase.ReasonCode);
        return new DeviceAgentWireLostMode
        {
            Active = true,
            CaseId = lostCase.Id,
            Rev = lostCase.Rev,
            Message = lostCase.Message,
            Phone = lostCase.ContactPhone,
            TitleEn = text.TitleEn,
            TitleZh = text.TitleZh,
            Pin = lostCase.PinAppliedAtUtc is null ? TryReadPin(lostCase) : null,
            TrackLocation = DeviceAgentLostRules.TracksLocation(lostCase),
            LocationIntervalSeconds = DeviceAgentLostValues.LocationIntervalSeconds,
            LowBatteryIntervalSeconds = DeviceAgentLostValues.LowBatteryIntervalSeconds,
            LowBatteryPercent = DeviceAgentLostValues.LowBatteryPercent,
        };
    }

    private string? TryReadPin(DeviceAgentLostCase lostCase)
    {
        if (string.IsNullOrEmpty(lostCase.PinCipher) || lostPinProtector is null)
        {
            return null;
        }

        try
        {
            return lostPinProtector.Unprotect(lostCase.PinCipher);
        }
        catch (Exception error)
        {
            // 不把密文写进日志。
            logger.LogError(error, "丢失案件 {CaseId} 的解锁 PIN 解密失败", lostCase.Id);
            return null;
        }
    }

    // ---------------------------------------------------------------- 平板：联系与重新联网

    /// <summary>
    /// 平板凭凭据联系了主后台一次（取策略、心跳、唤醒通道、上传丢失位置都算），更新「最近联系」，必要时判「重新联网」和自动拍照。
    /// 只是附带的记录：出错只记日志，不能让平板这次取策略或心跳失败。
    /// previousHeartbeatJson 是这次联系之前的那份心跳，用来看平板当时是不是还没解锁；
    /// userUnlocked 是平板开机后解锁过没有，取策略时不知道，传 null，自动拍照留给下一次知道的联系再判。
    /// </summary>
    private async Task RecordLostContactAsync(
        DeviceAgentDevice device,
        DeviceAgentLostCase lostCase,
        string? previousHeartbeatJson,
        bool? userUnlocked,
        string? clientIp,
        string? wifiBssid,
        DateTime now)
    {
        try
        {
            var lockedBefore = DeviceAgentLostRules.ParseReport(ParseHeartbeat(previousHeartbeatJson))?.UserUnlocked == false;
            if (DeviceAgentLostRules.IsOpenStatus(lostCase)
                && DeviceAgentLostRules.IsReconnect(lostCase.LastContactAtUtc, lockedBefore, now))
            {
                await RecordReconnectAsync(device, lostCase, lockedBefore, now);
            }
            else if (lostCase.LastContactAtUtc is not { } last || now - last >= DeviceAgentLostValues.ContactWriteInterval)
            {
                await db.Updateable<DeviceAgentLostCase>()
                    .SetColumns(item => new DeviceAgentLostCase { LastContactAtUtc = now })
                    .Where(item => item.Id == lostCase.Id && (item.LastContactAtUtc == null || item.LastContactAtUtc < now))
                    .ExecuteCommandAsync();
                lostCase.LastContactAtUtc = now;
            }

            if (userUnlocked is { } unlocked && DeviceAgentLostRules.NeedsAutoPhotoCheck(lostCase))
            {
                await CheckAutoPhotoAsync(device, lostCase, unlocked, clientIp, wifiBssid, now);
            }
        }
        catch (Exception error) when (error is not OperationCanceledException)
        {
            logger.LogError(error, "丢失案件 {CaseId} 记录平板联系失败", lostCase.Id);
        }
    }

    /// <summary>
    /// 记一次「重新联网」：计数、标红、写事件、推送。
    /// 平板联网的一瞬间往往同时来好几个请求（唤醒通道、补传位置、同步），所以用「最近联系仍然是旧的」做条件更新，
    /// 只有改到那一行的请求才算数，不会一次联网记好几次。
    /// </summary>
    private async Task RecordReconnectAsync(
        DeviceAgentDevice device,
        DeviceAgentLostCase lostCase,
        bool lockedBefore,
        DateTime now)
    {
        var offlineSince = lostCase.LastContactAtUtc;
        var cutoff = now - DeviceAgentLostRules.ReconnectThreshold(lockedBefore);
        var claimed = false;
        var transaction = await db.Ado.UseTranAsync(async () =>
        {
            claimed = await db.Updateable<DeviceAgentLostCase>()
                .SetColumns(item => new DeviceAgentLostCase
                {
                    LastContactAtUtc = now,
                    LastReconnectAtUtc = now,
                    ReconnectCount = item.ReconnectCount + 1,
                    ReconnectUnacknowledged = true,
                    UpdatedAt = now,
                    UpdatedBy = DeviceAgentPhotoValues.SystemActor,
                })
                .Where(item => item.Id == lostCase.Id
                    && item.Status == DeviceAgentLostValues.StatusOpen
                    && (item.LastContactAtUtc == null || item.LastContactAtUtc <= cutoff))
                .ExecuteCommandAsync() == 1;
            if (claimed)
            {
                await InsertLostEventAsync(
                    lostCase,
                    DeviceAgentLostEventTypes.Reconnected,
                    DeviceAgentPhotoValues.SystemActor,
                    // 平板的公网 IP 属于位置信息，要「看位置」权限；案件事件只要「丢失模式」就能看，所以这里不记。
                    clientIp: null,
                    offlineSince is { } since
                        ? string.Create(CultureInfo.InvariantCulture, $"OFFLINE_MINUTES:{(long)(now - since).TotalMinutes}")
                        : null,
                    now);
            }
        });
        if (!transaction.IsSuccess)
        {
            throw transaction.ErrorException ?? new InvalidOperationException("重新联网写库失败");
        }

        lostCase.LastContactAtUtc = now;
        if (!claimed)
        {
            // 别的请求先记了。重读一次，好让下面的自动拍照判定看到它写的时间。
            var fresh = await db.Queryable<DeviceAgentLostCase>().FirstAsync(item => item.Id == lostCase.Id);
            lostCase.LastReconnectAtUtc = fresh?.LastReconnectAtUtc;
            lostCase.AutoPhotoCheckedAtUtc = fresh?.AutoPhotoCheckedAtUtc;
            return;
        }

        lostCase.LastReconnectAtUtc = now;
        lostCase.ReconnectCount++;
        lostCase.ReconnectUnacknowledged = true;
        logger.LogWarning(
            "丢失的设备管家设备 {DeviceId}（案件 {CaseId}，门店 {StoreCode}）重新联网",
            device.DeviceId,
            lostCase.Id,
            lostCase.StoreCode);
        await NotifyLostReconnectedAsync(device, lostCase, now);
    }

    // ---------------------------------------------------------------- 自动拍照

    /// <summary>
    /// 这次重新联网要不要自动拍（方案「自动拍照怎么下」）。一次联网只判一次：先用条件更新把这次判定占下来，占到的请求才往下走。
    /// 拍就下一条普通的 photo 指令，不拍就写明原因；没勾自动拍照的案件不会走到这里。
    /// </summary>
    private async Task CheckAutoPhotoAsync(
        DeviceAgentDevice device,
        DeviceAgentLostCase lostCase,
        bool userUnlocked,
        string? clientIp,
        string? wifiBssid,
        DateTime now)
    {
        var claimed = await db.Updateable<DeviceAgentLostCase>()
            .SetColumns(item => new DeviceAgentLostCase { AutoPhotoCheckedAtUtc = now })
            .Where(item => item.Id == lostCase.Id
                && item.Status == DeviceAgentLostValues.StatusOpen
                && item.AutoPhoto
                && item.LastReconnectAtUtc != null
                && (item.AutoPhotoCheckedAtUtc == null || item.AutoPhotoCheckedAtUtc < item.LastReconnectAtUtc))
            .ExecuteCommandAsync();
        lostCase.AutoPhotoCheckedAtUtc = now;
        if (claimed != 1)
        {
            return;
        }

        var skip = await AutoPhotoSkipReasonAsync(device, lostCase, userUnlocked, clientIp, wifiBssid, now);
        if (skip is not null)
        {
            await InsertLostEventAsync(
                lostCase,
                DeviceAgentLostEventTypes.AutoPhotoSkipped,
                DeviceAgentPhotoValues.SystemActor,
                clientIp: null,
                skip,
                now);
            return;
        }

        var commandId = await InsertPhotoCommandAsync(
            device,
            requestedBy: DeviceAgentLostValues.AutoPhotoRequester,
            eventActor: DeviceAgentPhotoValues.SystemActor,
            clientIp: null,
            DeviceAgentLostValues.AutoPhotoReasonCode,
            LostCaseLabel(lostCase.Id),
            now,
            async insertedId =>
            {
                await InsertLostEventAsync(
                    lostCase,
                    DeviceAgentLostEventTypes.AutoPhotoRequested,
                    DeviceAgentPhotoValues.SystemActor,
                    clientIp: null,
                    detail: null,
                    now,
                    insertedId);
                await db.Updateable<DeviceAgentLostCase>()
                    .SetColumns(item => new DeviceAgentLostCase { LastAutoPhotoAtUtc = now })
                    .Where(item => item.Id == lostCase.Id)
                    .ExecuteCommandAsync();
            });
        lostCase.LastAutoPhotoAtUtc = now;
        logger.LogWarning(
            "丢失案件 {CaseId} 的平板 {DeviceId} 重新联网，自动下达拍照指令 {CommandId}",
            lostCase.Id,
            device.DeviceId,
            commandId);
    }

    /// <summary>不拍的原因；要拍返回 null。顺序：过期 → 没解锁 → 这台平板拍不了 → 在门店 → 一小时内拍过 → 有一条在等 → 没配存储。</summary>
    private async Task<string?> AutoPhotoSkipReasonAsync(
        DeviceAgentDevice device,
        DeviceAgentLostCase lostCase,
        bool userUnlocked,
        string? clientIp,
        string? wifiBssid,
        DateTime now)
    {
        if (lostCase.AutoPhotoUntilUtc is not { } until || AsUtc(until) <= AsUtc(now))
        {
            return DeviceAgentLostValues.SkipExpired;
        }

        if (!userUnlocked)
        {
            return DeviceAgentLostValues.SkipNotUnlocked;
        }

        // 策略范围在标记之后可能改过：拍照范围是合规边界，以此刻的策略为准。
        var unavailable = DeviceAgentPhotoRules.UnavailableReason(
            device,
            await LoadFindDevicePolicyAsync(),
            ParseHeartbeat(device.LastHeartbeatJson));
        if (unavailable is not null)
        {
            return DeviceAgentLostValues.SkipUnavailablePrefix + unavailable;
        }

        if (await IsOnStoreNetworkAsync(device, clientIp, wifiBssid, now))
        {
            return DeviceAgentLostValues.SkipInStore;
        }

        var recentSince = now - DeviceAgentLostValues.AutoPhotoMinInterval;
        if (await db.Queryable<DeviceAgentCommand>()
            .AnyAsync(item => !item.IsDeleted
                && item.DeviceRowId == device.Id
                && item.CommandType == DeviceAgentCommandTypes.Photo
                && item.RequestedBy == DeviceAgentLostValues.AutoPhotoRequester
                && item.RequestedAtUtc > recentSince))
        {
            return DeviceAgentLostValues.SkipRecent;
        }

        if (await HasPendingPhotoCommandAsync(device, now))
        {
            return DeviceAgentLostValues.SkipCommandPending;
        }

        return photoStore is { IsConfigured: true } ? null : DeviceAgentLostValues.SkipStorage;
    }

    /// <summary>
    /// 这次联系用的网络是不是门店的：与门店最常见的 Wi-Fi / 公网 IP 一致，或者同店别的平板近 7 天用过这个公网 IP
    /// （门店有两条宽带时，最常见的只有一条）。在店里拍到的多半是上班的员工和顾客，宁可少拍。
    /// </summary>
    private async Task<bool> IsOnStoreNetworkAsync(DeviceAgentDevice device, string? clientIp, string? wifiBssid, DateTime now)
    {
        var current = new DeviceAgentLocation
        {
            ReceivedAtUtc = now,
            ClientIp = TruncateOrNull(clientIp, 50),
            WifiBssid = wifiBssid,
        };
        var storeRows = await LoadStoreNetworkRowsAsync(device.StoreCode, now);
        return DeviceAgentPhotoRules.NetworkHint(current, storeRows, now) == DeviceAgentPhotoValues.NetworkStore
            || (current.ClientIp is not null
                && storeRows.Any(row => row.DeviceRowId != device.Id
                    && string.Equals(row.ClientIp, current.ClientIp, StringComparison.Ordinal)));
    }

    /// <summary>
    /// 这家店所有平板近 7 天的网络记录，用来判断「门店常用网络」。
    /// 关键位置：丢失期间的记录不算。丢失的平板每 2 分钟一条，几小时就能盖过全店的正常记录，把别人家的网络变成「门店网络」。
    /// </summary>
    private Task<List<DeviceAgentLocation>> LoadStoreNetworkRowsAsync(string storeCode, DateTime now)
    {
        var since = now - DeviceAgentPhotoValues.StoreNetworkLookback;
        return db.Queryable<DeviceAgentLocation>()
            .Where(item => !item.IsDeleted
                && item.StoreCode == storeCode
                && item.ReceivedAtUtc >= since
                && item.LostCaseId == null)
            .Select(item => new DeviceAgentLocation
            {
                DeviceRowId = item.DeviceRowId,
                ReceivedAtUtc = item.ReceivedAtUtc,
                WifiBssid = item.WifiBssid,
                ClientIp = item.ClientIp,
            })
            .ToListAsync();
    }

    // ---------------------------------------------------------------- 平板：心跳

    /// <summary>
    /// 处理心跳里的 lostMode 一节：记联系、记 PIN 设上没有、锁了没有、解除确认了没有。
    /// 附带的记录，出错只记日志：下一次心跳会再报同样的状态，自然补上。
    /// </summary>
    private async Task RecordLostHeartbeatAsync(
        DeviceAgentDevice device,
        JsonElement heartbeat,
        DeviceAgentLostCase? lostCase,
        string? previousHeartbeatJson,
        string? clientIp,
        DateTime now)
    {
        if (lostCase is null)
        {
            return;
        }

        var report = DeviceAgentLostRules.ParseReport(heartbeat);
        await RecordLostContactAsync(
            device,
            lostCase,
            previousHeartbeatJson,
            report?.UserUnlocked,
            clientIp,
            DeviceAgentLocationRules.Parse(heartbeat)?.WifiBssid,
            now);
        if (report is null)
        {
            return;
        }

        try
        {
            if (report.State == DeviceAgentLostReport.StateActive && report.CaseId == lostCase.Id)
            {
                await RecordLostProgressAsync(device, lostCase, report, now);
            }
            else if (DeviceAgentLostRules.IsReleaseConfirmed(lostCase, report))
            {
                await CloseLostCaseAsync(device, lostCase, now);
            }
        }
        catch (Exception error) when (error is not OperationCanceledException)
        {
            logger.LogError(error, "丢失案件 {CaseId} 处理平板上报的状态失败", lostCase.Id);
        }
    }

    private async Task RecordLostProgressAsync(
        DeviceAgentDevice device,
        DeviceAgentLostCase lostCase,
        DeviceAgentLostReport report,
        DateTime now)
    {
        const string actor = DeviceAgentPhotoValues.DeviceActor;
        // 已点「已找回」但平板正在清 PIN 时，pinApplied 仍可能是 true；第一次确认照样要记，结案条件靠它。
        if (report.PinApplied == true && lostCase.PinAppliedAtUtc is null)
        {
            var applied = await db.Updateable<DeviceAgentLostCase>()
                .SetColumns(item => new DeviceAgentLostCase { PinAppliedAtUtc = now, UpdatedAt = now, UpdatedBy = actor })
                .Where(item => item.Id == lostCase.Id && item.IsOpen && item.PinAppliedAtUtc == null)
                .ExecuteCommandAsync();
            lostCase.PinAppliedAtUtc = now;
            if (applied == 1)
            {
                await InsertLostEventAsync(lostCase, DeviceAgentLostEventTypes.PinApplied, actor, clientIp: null, detail: null, now);
            }
        }
        else if (report.PinApplied != true && report.PinError is { } pinError)
        {
            // 管家每轮都会重试并报同一个错误，同样的错误只记一条。
            var lastError = await db.Queryable<DeviceAgentLostEvent>()
                .Where(item => item.CaseId == lostCase.Id && item.EventType == DeviceAgentLostEventTypes.PinFailed)
                .OrderBy(item => item.Id, OrderByType.Desc)
                .Select(item => item.Detail)
                .FirstAsync();
            if (!string.Equals(lastError, pinError, StringComparison.Ordinal))
            {
                await InsertLostEventAsync(lostCase, DeviceAgentLostEventTypes.PinFailed, actor, clientIp: null, pinError, now);
            }
        }

        if (report.PinApplied == true && report.LockedAtUtc is not null && lostCase.LockedAtUtc is null)
        {
            var locked = await db.Updateable<DeviceAgentLostCase>()
                .SetColumns(item => new DeviceAgentLostCase { LockedAtUtc = now, UpdatedAt = now, UpdatedBy = actor })
                .Where(item => item.Id == lostCase.Id && item.IsOpen && item.LockedAtUtc == null)
                .ExecuteCommandAsync();
            lostCase.LockedAtUtc = now;
            if (locked == 1)
            {
                await InsertLostEventAsync(lostCase, DeviceAgentLostEventTypes.Locked, actor, clientIp: null, detail: null, now);
                await NotifyLostLockedAsync(device, lostCase, now);
            }
        }
    }

    /// <summary>平板确认解除：结案、清掉 PIN 密文、定下位置和照片留到什么时候，并作废还没执行的清密码指令。</summary>
    private async Task CloseLostCaseAsync(DeviceAgentDevice device, DeviceAgentLostCase lostCase, DateTime now)
    {
        const string actor = DeviceAgentPhotoValues.DeviceActor;
        var closed = false;
        var transaction = await db.Ado.UseTranAsync(async () =>
        {
            closed = await CloseReleasingCaseAsync(lostCase.Id, actor, now);
            if (!closed)
            {
                return;
            }

            await InsertLostEventAsync(lostCase, DeviceAgentLostEventTypes.Released, actor, clientIp: null, detail: null, now);
            await InsertPinErasedEventAsync(lostCase, now);
            await CancelPendingCommandsAsync(
                device.Id,
                DeviceAgentCommandTypes.ResetLockPassword,
                requestedBy: null,
                undeliveredOnly: false,
                DeviceAgentLostValues.CancelledByRelease,
                actor,
                now);
        });
        if (!transaction.IsSuccess)
        {
            throw transaction.ErrorException ?? new InvalidOperationException("丢失案件结案写库失败");
        }

        if (closed)
        {
            logger.LogWarning("设备管家设备 {DeviceId} 确认解除丢失模式，案件 {CaseId} 结案", device.DeviceId, lostCase.Id);
        }
    }

    /// <summary>
    /// 把「等平板确认」的案件结掉：清 PIN 密文、定下位置和照片留到什么时候。平板确认和强制结案都走这里。
    /// 带状态条件，两边同时来只有一边成功；返回这次有没有结成。
    /// </summary>
    private async Task<bool> CloseReleasingCaseAsync(long caseId, string actor, DateTime now) =>
        await db.Updateable<DeviceAgentLostCase>()
            .SetColumns(item => new DeviceAgentLostCase
            {
                Status = DeviceAgentLostValues.StatusClosed,
                IsOpen = false,
                PinCipher = null,
                ReconnectUnacknowledged = false,
                ClosedAtUtc = now,
                RetainUntilUtc = now.AddDays(DeviceAgentLostValues.RetentionDaysAfterClose),
                UpdatedAt = now,
                UpdatedBy = actor,
            })
            .Where(item => item.Id == caseId && item.Status == DeviceAgentLostValues.StatusReleasing)
            .ExecuteCommandAsync() == 1;

    private Task InsertPinErasedEventAsync(DeviceAgentLostCase lostCase, DateTime now) =>
        InsertLostEventAsync(
            lostCase,
            DeviceAgentLostEventTypes.PinErased,
            DeviceAgentPhotoValues.SystemActor,
            clientIp: null,
            detail: null,
            now);

    // ---------------------------------------------------------------- 平板：补传位置

    /// <summary>
    /// 平板批量上传丢失期间的位置（一次最多 100 条，按序号确认）。
    /// <list type="bullet">
    /// <item>案件不存在、不是这台平板的、或「员工未归还」（本来就不该定位）：照样确认收到、让平板停，但不入库。</item>
    /// <item>平板没收到响应会重传：案件上记着已收的最大序号，只写更大的，不会重复。</item>
    /// <item>点了「已找回」甚至结案之后补传上来的照收：那是丢失期间的轨迹。</item>
    /// </list>
    /// </summary>
    public async Task<ApiResponse<DeviceAgentLostLocationsResponse>> RecordLostLocationsAsync(
        DeviceAgentDevice device,
        JsonElement body,
        string? clientIp = null)
    {
        var (caseId, points, maxSeq, problem) = DeviceAgentLostRules.ParseLocations(body);
        if (problem is not null)
        {
            return Fail<DeviceAgentLostLocationsResponse>(problem, DeviceAgentErrorCodes.InvalidRequest);
        }

        var lostCase = await db.Queryable<DeviceAgentLostCase>()
            .FirstAsync(item => !item.IsDeleted && item.Id == caseId && item.DeviceRowId == device.Id);
        if (lostCase is null || !DeviceAgentLostRules.TracksLocation(lostCase))
        {
            logger.LogWarning("设备管家设备 {DeviceId} 给案件 {CaseId} 上传了不该收的位置，已丢弃", device.DeviceId, caseId);
            return ApiResponse<DeviceAgentLostLocationsResponse>.OK(new DeviceAgentLostLocationsResponse(maxSeq, Active: false));
        }

        var now = UtcNow;
        if (lostCase.IsOpen)
        {
            var newestLive = points.Select(item => item.Location).LastOrDefault(item => DeviceAgentLostRules.IsLivePoint(item, now));
            // 定位服务只有开机解锁过才起得来，能上传就说明解锁过。
            await RecordLostContactAsync(
                device,
                lostCase,
                device.LastHeartbeatJson,
                userUnlocked: true,
                clientIp,
                newestLive?.WifiBssid,
                now);
        }

        var ackSeq = await SaveLostLocationsAsync(device, lostCase, points, maxSeq, clientIp, now);
        return ApiResponse<DeviceAgentLostLocationsResponse>.OK(
            new DeviceAgentLostLocationsResponse(ackSeq, Active: DeviceAgentLostRules.IsOpenStatus(lostCase)));
    }

    /// <summary>把比「已收最大序号」大的点写进位置表，返回可以确认到的序号。</summary>
    private async Task<long> SaveLostLocationsAsync(
        DeviceAgentDevice device,
        DeviceAgentLostCase lostCase,
        List<DeviceAgentLostPoint> points,
        long maxSeq,
        string? clientIp,
        DateTime now)
    {
        var known = lostCase.LastLocationSeq;
        if (maxSeq <= known)
        {
            return maxSeq;
        }

        var rows = points
            .Where(item => item.Seq > known)
            .Select(item =>
            {
                // 离线攒下的点不记公网 IP：上传时的 IP 是现在的网络，不是取位置时的。
                var row = DeviceAgentLocationRules.ToRow(
                    device,
                    item.Location,
                    DeviceAgentLostRules.IsLivePoint(item.Location, now) ? clientIp : null,
                    now);
                row.LostCaseId = lostCase.Id;
                return row;
            })
            .ToList();
        var saved = false;
        var transaction = await db.Ado.UseTranAsync(async () =>
        {
            // 关键位置：同一批重传几乎同时到达时，只有「已收序号还是我读到的那个」的一次能改到这一行并写入。
            saved = await db.Updateable<DeviceAgentLostCase>()
                .SetColumns(item => new DeviceAgentLostCase { LastLocationSeq = maxSeq })
                .Where(item => item.Id == lostCase.Id && item.LastLocationSeq == known)
                .ExecuteCommandAsync() == 1;
            if (saved && rows.Count > 0)
            {
                await db.Insertable(rows).ExecuteCommandAsync();
            }
        });
        if (!transaction.IsSuccess)
        {
            logger.LogError(transaction.ErrorException, "丢失案件 {CaseId} 写入位置失败", lostCase.Id);
            throw transaction.ErrorException ?? new InvalidOperationException("丢失位置写库失败");
        }

        if (saved)
        {
            lostCase.LastLocationSeq = maxSeq;
            return maxSeq;
        }

        // 输给了同时到达的另一次：只确认到它写进去的序号，剩下的平板下次再传。
        var current = await db.Queryable<DeviceAgentLostCase>()
            .Where(item => item.Id == lostCase.Id)
            .Select(item => item.LastLocationSeq)
            .FirstAsync();
        return Math.Min(maxSeq, current);
    }

    // ---------------------------------------------------------------- 照片的保全与保留

    /// <summary>自动拍照指令属于哪个案件；不是自动拍的、找不到返回 null。</summary>
    private async Task<DeviceAgentLostCase?> LoadAutoPhotoCaseAsync(DeviceAgentCommand command)
    {
        if (!string.Equals(command.RequestedBy, DeviceAgentLostValues.AutoPhotoRequester, StringComparison.Ordinal))
        {
            return null;
        }

        return await db.Queryable<DeviceAgentLostEvent>()
            .InnerJoin<DeviceAgentLostCase>((item, lostCase) => item.CaseId == lostCase.Id)
            .Where((item, lostCase) => item.CommandId == command.CommandId
                && item.DeviceRowId == command.DeviceRowId
                && item.EventType == DeviceAgentLostEventTypes.AutoPhotoRequested)
            .Select((item, lostCase) => lostCase)
            .FirstAsync();
    }

    /// <summary>
    /// 每日任务：结案满 90 天的案件，解除系统给自动照片加的保全；照片早过了 30 天，接着就会被同一次清理删掉。
    /// 只动系统加的（HeldBy = system）：有人手动保全的（例如要交警方）不动。
    /// </summary>
    private async Task ReleaseExpiredLostPhotoHoldsAsync(DateTime now, CancellationToken cancellationToken)
    {
        var due = await db.Queryable<DeviceAgentPhoto>()
            .InnerJoin<DeviceAgentLostEvent>((photo, item) => photo.CommandId == item.CommandId)
            .InnerJoin<DeviceAgentLostCase>((photo, item, lostCase) => item.CaseId == lostCase.Id)
            .Where((photo, item, lostCase) => !photo.IsDeleted
                && photo.PurgedAtUtc == null
                && photo.HeldAtUtc != null
                && photo.HeldBy == DeviceAgentPhotoValues.SystemActor
                && item.EventType == DeviceAgentLostEventTypes.AutoPhotoRequested
                && lostCase.RetainUntilUtc != null
                && lostCase.RetainUntilUtc <= now)
            .Take(DeviceAgentPhotoValues.MaxPurgePerRun)
            .Select((photo, item, lostCase) => photo)
            .ToListAsync();
        foreach (var photo in due)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var released = await db.Updateable<DeviceAgentPhoto>()
                .SetColumns(item => new DeviceAgentPhoto
                {
                    HeldAtUtc = null,
                    HeldBy = null,
                    HoldReason = null,
                    UpdatedAt = now,
                    UpdatedBy = DeviceAgentPhotoValues.SystemActor,
                })
                .Where(item => item.Id == photo.Id && item.HeldBy == DeviceAgentPhotoValues.SystemActor)
                .ExecuteCommandAsync();
            if (released == 1)
            {
                await InsertPhotoEventAsync(
                    photo,
                    DeviceAgentPhotoValues.EventUnheld,
                    DeviceAgentPhotoValues.SystemActor,
                    clientIp: null,
                    "丢失案件保留期已过",
                    now);
            }
        }
    }

    /// <summary>每日任务：清掉结案满 90 天的案件的位置行。案件和事件本身是审计记录，不清。返回删了几行。</summary>
    private async Task<int> PurgeLostCaseLocationsAsync(DateTime now, CancellationToken cancellationToken)
    {
        var caseIds = await db.Queryable<DeviceAgentLostCase>()
            .Where(item => item.RetainUntilUtc != null && item.RetainUntilUtc <= now)
            .Where(item => SqlFunc.Subqueryable<DeviceAgentLocation>().Where(row => row.LostCaseId == item.Id).Any())
            .Select(item => item.Id)
            .ToListAsync();
        var total = 0;
        foreach (var caseId in caseIds)
        {
            while (true)
            {
                cancellationToken.ThrowIfCancellationRequested();
                // 与 PurgeAsync 同样分批：一个案件可能有几万行，一次删会升级成整表锁。
                var deleted = db.CurrentConnectionConfig.DbType == DbType.SqlServer
                    ? await db.Ado.ExecuteCommandAsync(
                        $"DELETE TOP ({PurgeBatchSize}) FROM [dbo].[DeviceAgentLocation] WHERE [LostCaseId] = @caseId",
                        new SugarParameter("@caseId", caseId))
                    : await db.Deleteable<DeviceAgentLocation>().Where(item => item.LostCaseId == caseId).ExecuteCommandAsync();
                total += deleted;
                if (deleted < PurgeBatchSize)
                {
                    break;
                }
            }
        }

        return total;
    }

    // ---------------------------------------------------------------- 推送（英文文案；三种都是敏感类型，锁屏只显示通用文案）

    private async Task NotifyLostLockedAsync(DeviceAgentDevice device, DeviceAgentLostCase lostCase, DateTime now)
    {
        var marker = await FindUniqueActiveUserAsync(lostCase.MarkedBy);
        if (marker is null)
        {
            return;
        }

        await PublishLostNotificationAsync(lostCase, new NotificationPublishRequest
        {
            Type = AppNotificationTypes.DeviceAgentLostLocked,
            Title = "Lost tablet locked",
            Body = $"Tablet {DisplayName(device)} (store {lostCase.StoreCode}) is now locked with a PIN.",
            Audience = NotificationAudience.ForUsers(marker),
            Data = LostNotificationData(lostCase),
            StoreCode = lostCase.StoreCode,
            DedupeKey = string.Create(CultureInfo.InvariantCulture, $"lost:{lostCase.Id}:locked"),
            CreatedBy = DeviceAgentPhotoValues.DeviceActor,
        }, now);
    }

    /// <summary>重新联网：发给标记人和所有持「丢失模式」权限的人（标记人可能下班了），每个案件每小时最多一条（拍板第 5 条）。</summary>
    private async Task NotifyLostReconnectedAsync(DeviceAgentDevice device, DeviceAgentLostCase lostCase, DateTime now) =>
        await PublishLostNotificationAsync(lostCase, new NotificationPublishRequest
        {
            Type = AppNotificationTypes.DeviceAgentLostReconnected,
            Title = "Lost tablet is back online",
            Body = $"Tablet {DisplayName(device)} (store {lostCase.StoreCode}) is back online. Open Device agent to see where it is.",
            Audience = await LostAudienceAsync(lostCase),
            Priority = AppNotificationPriorities.High,
            Data = LostNotificationData(lostCase),
            StoreCode = lostCase.StoreCode,
            DedupeKey = string.Create(CultureInfo.InvariantCulture, $"lost:{lostCase.Id}:reconnect:{now:yyyyMMddHH}"),
            CreatedBy = DeviceAgentPhotoValues.DeviceActor,
        }, now);

    /// <summary>
    /// 自动拍的照片第一张入库：发给「重新联网」那批人里同时能看照片的。通知平台的收件范围只能取并集，
    /// 所以这里先把两批人各自展开，取交集后按指定用户发；没注入展开器（单测）就不发。
    /// </summary>
    private async Task NotifyLostPhotoUploadedAsync(
        DeviceAgentCommand command,
        DeviceAgentDevice device,
        DeviceAgentLostCase lostCase,
        DateTime now)
    {
        if (notificationPublisher is null || notificationRecipients is null)
        {
            return;
        }

        try
        {
            var audience = await notificationRecipients.ResolveAsync(await LostAudienceAsync(lostCase));
            var viewers = await notificationRecipients.ResolveAsync(
                NotificationAudience.ForPermissionHolders(Permissions.DeviceRegistration.DeviceAgent.ViewPhoto));
            var recipients = audience.Intersect(viewers, StringComparer.OrdinalIgnoreCase).ToArray();
            if (recipients.Length == 0)
            {
                return;
            }

            var data = LostNotificationData(lostCase);
            data["commandId"] = command.CommandId.ToString(CultureInfo.InvariantCulture);
            await PublishLostNotificationAsync(lostCase, new NotificationPublishRequest
            {
                Type = AppNotificationTypes.DeviceAgentLostPhotoUploaded,
                Title = "Photo from a lost tablet",
                Body = $"Tablet {DisplayName(device)} (store {lostCase.StoreCode}) took photos automatically after coming back online.",
                Audience = NotificationAudience.ForUsers(recipients),
                Priority = AppNotificationPriorities.High,
                Data = data,
                StoreCode = lostCase.StoreCode,
                DedupeKey = string.Create(CultureInfo.InvariantCulture, $"lost:{lostCase.Id}:photo:{command.CommandId}"),
                ExpiresAtUtc = now.AddDays(DeviceAgentPhotoValues.RetentionDays),
                CreatedBy = DeviceAgentPhotoValues.DeviceActor,
            }, now);
        }
        catch (Exception error)
        {
            // 照片已经存好：推送失败绝不能让上传失败，否则平板会重传。
            logger.LogWarning(error, "丢失案件 {CaseId} 的照片已传回，但推送失败", lostCase.Id);
        }
    }

    /// <summary>发布通知并记一条 NOTIFIED（写明哪种、几个人）。失败只记日志：案件状态已经写好，推送不能反过来影响它。</summary>
    private async Task PublishLostNotificationAsync(DeviceAgentLostCase lostCase, NotificationPublishRequest request, DateTime now)
    {
        if (notificationPublisher is null)
        {
            return;
        }

        try
        {
            var result = await notificationPublisher.PublishAsync(request);
            if (result.NotificationId is not null && !result.Deduplicated)
            {
                await InsertLostEventAsync(
                    lostCase,
                    DeviceAgentLostEventTypes.Notified,
                    DeviceAgentPhotoValues.SystemActor,
                    clientIp: null,
                    string.Create(CultureInfo.InvariantCulture, $"{request.Type}:{result.RecipientCount}"),
                    now);
            }
        }
        catch (Exception error)
        {
            logger.LogWarning(error, "丢失案件 {CaseId} 的通知 {Type} 发送失败", lostCase.Id, request.Type);
        }
    }

    private async Task<NotificationAudience> LostAudienceAsync(DeviceAgentLostCase lostCase) => new()
    {
        UserGuids = await FindUniqueActiveUserAsync(lostCase.MarkedBy) is { } marker ? [marker] : [],
        PermissionHolders = Permissions.DeviceRegistration.DeviceAgent.LostMode,
    };

    private static Dictionary<string, string> LostNotificationData(DeviceAgentLostCase lostCase) => new()
    {
        ["deviceId"] = lostCase.DeviceId,
        ["caseId"] = lostCase.Id.ToString(CultureInfo.InvariantCulture),
    };

    // ---------------------------------------------------------------- 内部

    /// <summary>这台平板开着的案件（丢失中，或等平板确认解除）；一台最多一个。读库失败照常抛出，绝不能当成「没有案件」。</summary>
    private async Task<DeviceAgentLostCase?> LoadOpenLostCaseAsync(Guid deviceRowId) =>
        await db.Queryable<DeviceAgentLostCase>()
            .FirstAsync(item => !item.IsDeleted && item.DeviceRowId == deviceRowId && item.IsOpen);

    private async Task<(DeviceAgentLostCase? LostCase, DeviceAgentDevice? Device)> LoadLostCaseAsync(long caseId)
    {
        var lostCase = await db.Queryable<DeviceAgentLostCase>().FirstAsync(item => !item.IsDeleted && item.Id == caseId);
        return lostCase is null
            ? (null, null)
            : (lostCase, await db.Queryable<DeviceAgentDevice>().FirstAsync(item => item.Id == lostCase.DeviceRowId));
    }

    /// <summary>平板像不像正在门店使用：在门店网络上、而且 10 分钟内联系过。标记前的预检和标记时的校验用同一份判断。</summary>
    private async Task<(string Network, bool LikelyInUse, DateTime? LastContactAtUtc)> LoadLostUsageAsync(
        DeviceAgentDevice device,
        DateTime now)
    {
        var latest = await db.Queryable<DeviceAgentLocation>()
            .Where(item => !item.IsDeleted && item.DeviceRowId == device.Id)
            .OrderBy(item => item.ReceivedAtUtc, OrderByType.Desc)
            .OrderBy(item => item.Id, OrderByType.Desc)
            .FirstAsync();
        var network = DeviceAgentPhotoRules.NetworkHint(
            latest,
            latest is null ? [] : await LoadStoreNetworkRowsAsync(device.StoreCode, now),
            now);
        var lastWait = _commandSignal.LastContact(device.Id);
        var lastContact = lastWait is not null && (device.LastHeartbeatAtUtc is not { } heartbeatAt || lastWait > heartbeatAt)
            ? lastWait
            : device.LastHeartbeatAtUtc;
        var likelyInUse = network == DeviceAgentPhotoValues.NetworkStore
            && lastContact is { } contactAt
            && now - contactAt <= DeviceAgentLostValues.LikelyInUseWithin;
        return (network, likelyInUse, lastContact);
    }

    /// <summary>作废这台平板还在等执行的某类指令。requestedBy 非空时只作废那个下达人的；undeliveredOnly 时平板已取走的不动。</summary>
    private Task<int> CancelPendingCommandsAsync(
        Guid deviceRowId,
        string commandType,
        string? requestedBy,
        bool undeliveredOnly,
        string detail,
        string actor,
        DateTime now) =>
        db.Updateable<DeviceAgentCommand>()
            .SetColumns(item => new DeviceAgentCommand
            {
                Status = DeviceAgentCommandStatuses.Cancelled,
                ResultDetail = detail,
                FinishedAtUtc = now,
                UpdatedAt = now,
                UpdatedBy = actor,
            })
            .Where(item => !item.IsDeleted
                && item.DeviceRowId == deviceRowId
                && item.CommandType == commandType
                && item.Status == DeviceAgentCommandStatuses.Pending)
            .WhereIF(requestedBy is not null, item => item.RequestedBy == requestedBy)
            .WhereIF(undeliveredOnly, item => item.DeliveredAtUtc == null)
            .ExecuteCommandAsync();

    /// <summary>停止自动拍照或点了已找回：还没送到平板的自动拍照指令一并作废，不再拍。</summary>
    private Task<int> CancelAutoPhotoCommandsAsync(DeviceAgentLostCase lostCase, string actor, DateTime now) =>
        CancelPendingCommandsAsync(
            lostCase.DeviceRowId,
            DeviceAgentCommandTypes.Photo,
            DeviceAgentLostValues.AutoPhotoRequester,
            undeliveredOnly: true,
            DeviceAgentLostValues.CancelledByRelease,
            actor,
            now);

    private Task InsertLostEventAsync(
        DeviceAgentLostCase lostCase,
        string eventType,
        string actor,
        string? clientIp,
        string? detail,
        DateTime now,
        long? commandId = null) =>
        db.Insertable(new DeviceAgentLostEvent
        {
            CaseId = lostCase.Id,
            DeviceRowId = lostCase.DeviceRowId,
            EventType = eventType,
            Actor = Truncate(actor, 100),
            ClientIp = TruncateOrNull(clientIp, 50),
            CommandId = commandId,
            Detail = TruncateOrNull(detail, 400),
            AtUtc = now,
        }).ExecuteCommandAsync();

    /// <summary>案件在照片审计、保全理由里的写法。</summary>
    private static string LostCaseLabel(long caseId) => string.Create(CultureInfo.InvariantCulture, $"丢失案件 #{caseId}");

    /// <summary>这台平板此刻在丢失中、而且要高频定位（「员工未归还」不要）。等平板确认解除的不算。</summary>
    private static bool IsTrackingLostDevice(DeviceAgentLostCase? lostCase) =>
        lostCase is not null && DeviceAgentLostRules.IsOpenStatus(lostCase) && DeviceAgentLostRules.TracksLocation(lostCase);

    private static DateTime? AsUtcOrNull(DateTime? value) => value is { } at ? AsUtc(at) : null;

    private static T ToLostCaseDto<T>(DeviceAgentLostCase lostCase, DeviceAgentDevice? device)
        where T : DeviceAgentLostCaseDto, new() => new()
    {
        CaseId = lostCase.Id,
        DeviceId = lostCase.DeviceId,
        SerialNumber = device?.SerialNumber,
        Model = device?.Model,
        StoreCode = lostCase.StoreCode,
        Status = lostCase.Status,
        ReasonCode = lostCase.ReasonCode,
        ReasonNote = lostCase.ReasonNote,
        ContactPhone = lostCase.ContactPhone,
        Message = lostCase.Message,
        Rev = lostCase.Rev,
        TrackLocation = DeviceAgentLostRules.TracksLocation(lostCase),
        PinAvailable = !string.IsNullOrEmpty(lostCase.PinCipher),
        PinAppliedAtUtc = AsUtcOrNull(lostCase.PinAppliedAtUtc),
        LockedAtUtc = AsUtcOrNull(lostCase.LockedAtUtc),
        AutoPhoto = lostCase.AutoPhoto,
        AutoPhotoUntilUtc = AsUtcOrNull(lostCase.AutoPhotoUntilUtc),
        LastAutoPhotoAtUtc = AsUtcOrNull(lostCase.LastAutoPhotoAtUtc),
        LastContactAtUtc = AsUtcOrNull(lostCase.LastContactAtUtc),
        LastReconnectAtUtc = AsUtcOrNull(lostCase.LastReconnectAtUtc),
        ReconnectCount = lostCase.ReconnectCount,
        ReconnectUnacknowledged = lostCase.ReconnectUnacknowledged,
        MarkedBy = lostCase.MarkedBy,
        MarkedAtUtc = AsUtc(lostCase.MarkedAtUtc),
        FoundBy = lostCase.FoundBy,
        FoundAtUtc = AsUtcOrNull(lostCase.FoundAtUtc),
        FoundReason = lostCase.FoundReason,
        FoundNote = lostCase.FoundNote,
        ClosedAtUtc = AsUtcOrNull(lostCase.ClosedAtUtc),
        RetainUntilUtc = AsUtcOrNull(lostCase.RetainUntilUtc),
    };

    /// <summary>给设备 DTO 补上丢失模式的几项。案件开着时「重置锁屏密码」也一并关掉：它会把 PIN 清掉。</summary>
    private static DeviceAgentDeviceDto WithLostCase(
        DeviceAgentDeviceDto dto,
        DeviceAgentDevice device,
        DeviceAgentFindDevicePolicy? findDevice,
        DeviceAgentLostCase? lostCase)
    {
        var unavailable = DeviceAgentLostRules.UnavailableReason(
            device,
            findDevice,
            dto.LastHeartbeat,
            hasOpenCase: lostCase is not null);
        dto.CanMarkLost = unavailable is null;
        dto.LostUnavailableReason = unavailable;
        if (lostCase is null)
        {
            return dto;
        }

        dto.CanResetLockPassword = false;
        dto.LostCase = new DeviceAgentLostCaseSummaryDto
        {
            CaseId = lostCase.Id,
            Status = lostCase.Status,
            ReasonCode = lostCase.ReasonCode,
            MarkedAtUtc = AsUtc(lostCase.MarkedAtUtc),
            PinAppliedAtUtc = AsUtcOrNull(lostCase.PinAppliedAtUtc),
            LockedAtUtc = AsUtcOrNull(lostCase.LockedAtUtc),
            LastContactAtUtc = AsUtcOrNull(lostCase.LastContactAtUtc),
            LastReconnectAtUtc = AsUtcOrNull(lostCase.LastReconnectAtUtc),
            ReconnectUnacknowledged = lostCase.ReconnectUnacknowledged,
            AutoPhoto = lostCase.AutoPhoto,
            AutoPhotoUntilUtc = AsUtcOrNull(lostCase.AutoPhotoUntilUtc),
        };
        return dto;
    }
}
