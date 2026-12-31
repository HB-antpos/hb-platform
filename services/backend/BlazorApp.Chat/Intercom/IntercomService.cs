using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using System.Threading.RateLimiting;
using BlazorApp.Chat.Conversations;
using BlazorApp.Chat.Database;
using BlazorApp.Chat.Directory;
using BlazorApp.Chat.MainApi;
using BlazorApp.Chat.Messages;
using BlazorApp.Chat.Realtime;
using Npgsql;

namespace BlazorApp.Chat.Intercom;

/// <summary>一次开着的对讲。原生层带着对讲令牌来时，认出的就是它。</summary>
internal sealed record IntercomSession(
    Guid Id, string UserGuid, string DisplayName, string StoreCode, Guid ConversationId, string ClockInPunchGuid, string DeviceId)
{
    /// <summary>管理员或店长没打卡手动开的。它不跟着上班卡关，见 <see cref="IntercomService.ManualPunch"/>。</summary>
    public bool IsManual => ClockInPunchGuid == IntercomService.ManualPunch;
}

/// <summary>
/// 对讲的规则都在这里：打卡上班后才能用，进哪家店的频道由上班卡决定；员工随时自己关、自己开；
/// 下班、日结、换店、停用、收回权限时由服务端关掉。App 里的开关只管显示，能不能听、能不能说以这里为准。
/// 例外：管理员和店长不用打卡，在自己管的门店群里可以手动开（管理员是自己在的所有门店群，店长是主分店的门店群）。
/// 手动开的那一次不跟上班卡走：不再管这家店、被移出群、收回权限、开满 12 小时才关；
/// 之后在同一家店打了上班卡，就改记到那张卡上，和店员一样下班自动关。
/// </summary>
internal sealed class IntercomService(
    NpgsqlDataSource dataSource,
    IMainApiClient mainApi,
    TalkFloor floor,
    RealtimePublisher realtime,
    IIntercomWake wake,
    TimeProvider timeProvider,
    ILogger<IntercomService> logger) : IDisposable
{
    /// <summary>主后台连不上时沿用上次的在班结论，最多这么久，之后全部关闭。</summary>
    public static readonly TimeSpan UnverifiedLimit = TimeSpan.FromMinutes(10);

    /// <summary>
    /// 没打卡手动开的那一次，上班卡一栏记这个值：那一栏不能为空，真的上班卡编号是 GUID，不会撞上。
    /// </summary>
    internal const string ManualPunch = "manual";

    /// <summary>手动开的最多开这么久：没有下班、日结来关它，忘了关不能一直开着。</summary>
    public static readonly TimeSpan ManualLimit = TimeSpan.FromHours(12);

    /// <summary>说话记录和结束的会话保留这么久，用来查「为什么没听到」。</summary>
    public static readonly TimeSpan LogRetention = TimeSpan.FromDays(30);

    /// <summary>分次取声音时，没有新声音最多等这么久再回空响应。要明显小于 Nginx 的 60 秒。</summary>
    private static readonly TimeSpan ListenOnceWait = TimeSpan.FromSeconds(2);

    // 说话时每秒有几个请求带着对讲令牌来，认过的先记 30 秒；对讲一关立刻从这里拿掉。
    private static readonly TimeSpan SessionCacheFor = TimeSpan.FromSeconds(30);
    private readonly ConcurrentDictionary<string, (IntercomSession Session, DateTimeOffset CachedAt)> _sessions = new();

    // 刚结束的会话。认令牌时「查库说有效」和「写进上面的缓存」之间，会话可能正好被关掉；写完再对一下这里，就不会把已关的留在缓存里。
    private readonly ConcurrentDictionary<Guid, DateTimeOffset> _recentlyEnded = new();

    // 每台手机每 10 秒最多抢话 6 次：每次抢话都会给全店发推送、占一份内存，不能让坏掉的 App 连着刷。
    private readonly PartitionedRateLimiter<Guid> _talkLimiter = PartitionedRateLimiter.Create<Guid, Guid>(sessionId =>
        RateLimitPartition.GetSlidingWindowLimiter(sessionId, _ => new SlidingWindowRateLimiterOptions
        {
            PermitLimit = 6,
            Window = TimeSpan.FromSeconds(10),
            SegmentsPerWindow = 5,
        }));

    public void Dispose() => _talkLimiter.Dispose();

    // ------------------------------------------------------------------ App 调用（带登录令牌）

    /// <summary>
    /// 我现在能不能用对讲、在哪家店、开着还是关着。在班但不在这家店门店群里的人，会在这里被临时拉进群：
    /// 打卡通知可能丢，不能让人打了卡却找不到对讲。
    /// </summary>
    public async Task<IntercomState> GetStateAsync(ChatUser user, CancellationToken cancellationToken)
    {
        // 先问主后台再开数据库连接：主后台慢的时候（最多等 5 秒）不能让一堆请求各占着一条连接等。
        var status = await TryQueryOnShiftAsync(user.UserGuid, cancellationToken);
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        if (status == null)
        {
            // 主后台暂时连不上：开着的先照旧，由每分钟的重查决定什么时候关；没开着的只能请他稍后再试。
            var open = await FindActiveSessionAsync(connection, user.UserGuid, cancellationToken) ?? throw Unconfirmed();
            return await BuildStateAsync(
                connection, await ShiftOfAsync(connection, open, cancellationToken), open, shouldPrompt: false, [], cancellationToken);
        }

        var shift = await ResolveShiftAsync(connection, status, cancellationToken);
        var session = await FindActiveSessionAsync(connection, user.UserGuid, cancellationToken);
        if (session != null)
        {
            (session, var reason) = await CheckSessionAsync(connection, session, status, shift, cancellationToken);
            if (reason != null)
            {
                await EndAsync(connection, [session.Id], reason, notifyDevice: true);
                session = null;
            }
        }

        // 在班的那家店：不在门店群里就临时进群；这张上班卡期间被移出群的不拉回，这家店的对讲他用不了。
        var shiftUsable = shift.Available;
        if (shift.Available)
        {
            var membership = await EnsureShiftMemberAsync(connection, user.UserGuid, shift, cancellationToken);
            shiftUsable = membership != Membership.Removed;
            if (!shiftUsable && session is { IsManual: false })
            {
                await EndAsync(connection, [session.Id], IntercomEndReasons.GroupUnavailable, notifyDevice: true);
                session = null;
            }

            if (membership == Membership.Joined)
            {
                realtime.Publish([user.UserGuid], ChatEvents.ConversationChanged, new ConversationEvent(shift.ConversationId!.Value));
            }
        }

        // 我在的其它门店群：能看谁开着对讲；管理员和店长还能不打卡手动开。没有对讲权限的人没有。
        var permitted = status is { AccountEnabled: true, HasIntercomPermission: true };
        if (session is { IsManual: true })
        {
            // 手动开着别的店：「现在这一家」是开着的那家，在班的那家排到其它群里，照样能开。
            var others = await GetOtherGroupsAsync(connection, user.UserGuid, session.ConversationId, cancellationToken);
            return await BuildStateAsync(
                connection, await ShiftOfAsync(connection, session, cancellationToken), session, shouldPrompt: false,
                [.. others.Select(group => shiftUsable && group.ConversationId == shift.ConversationId
                    ? group with { CanOpen = true }
                    : group)],
                cancellationToken);
        }

        if (!shiftUsable)
        {
            return new IntercomState(
                false, shift.Available ? IntercomEndReasons.GroupUnavailable : shift.Reason, null, null, null, false, null, null, false,
                0, null, false,
                permitted ? await GetOtherGroupsAsync(connection, user.UserGuid, null, cancellationToken) : []);
        }

        var asked = (await connection.QueryAsync(
            "SELECT 1 FROM intercom_choice WHERE user_guid = $1 AND clock_in_punch_guid = $2",
            [user.UserGuid, shift.ClockInPunchGuid], reader => reader.GetInt32(0), cancellationToken)).Count > 0;
        return await BuildStateAsync(
            connection, shift, session, shouldPrompt: !asked,
            await GetOtherGroupsAsync(connection, user.UserGuid, shift.ConversationId, cancellationToken), cancellationToken);
    }

    /// <summary>
    /// 开启对讲。同一个账号在别的手机上开着的那一次会被顶掉，在别的店开着的那一次也是：一个账号同时只在一家店的频道里。
    /// 带了群编号而且不是在班的那家店，就是管理员 / 店长手动开：不看打卡，看他管不管这家店、在不在群里。
    /// </summary>
    public async Task<IntercomOpened> OpenAsync(ChatUser user, OpenIntercomRequest request, CancellationToken cancellationToken)
    {
        var deviceId = ChatInput.Required(request.DeviceId, 100, "设备编号");
        if (request.Platform is not ("ios" or "android"))
        {
            throw ChatException.Invalid("手机系统只能是 ios 或 android");
        }

        var status = await QueryOnShiftAsync(user.UserGuid, cancellationToken);
        var now = timeProvider.GetUtcNow();
        var token = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).TrimEnd('=').Replace('+', '-').Replace('/', '_');

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        // 和整份目录同步、拉人移人排队：不能把刚停用的人放进群和频道。
        await DirectoryStore.LockAsync(connection, cancellationToken);
        var shift = await ResolveShiftAsync(connection, status, cancellationToken);
        var byHand = request.ConversationId is { } wanted && !(shift.Available && shift.ConversationId == wanted);
        Membership membership;
        if (byHand)
        {
            var manual = status is { AccountEnabled: true, HasIntercomPermission: true }
                ? await ResolveManualAsync(connection, user.UserGuid, request.ConversationId!.Value, cancellationToken)
                : null;
            shift = manual ?? shift;
            membership = manual == null ? Membership.Removed : Membership.Member;
        }
        else
        {
            membership = shift.Available
                ? await EnsureShiftMemberAsync(connection, user.UserGuid, shift, cancellationToken)
                : Membership.Removed;
        }

        if (membership == Membership.Removed)
        {
            throw new ChatException(
                StatusCodes.Status409Conflict, ChatErrorCodes.IntercomNotAvailable, "现在不能开启对讲，请刷新后再试");
        }

        var joined = membership == Membership.Joined;
        if (!byHand)
        {
            // 手动开的没有上班卡可记。
            await SaveChoiceAsync(connection, user.UserGuid, shift.ClockInPunchGuid!, isOpen: true, now, cancellationToken);
        }

        var replaced = await MarkEndedAsync(
            connection, "user_guid = $1", [user.UserGuid], IntercomEndReasons.Replaced, now, cancellationToken);
        var sessionId = (await connection.QueryAsync(
            """
            INSERT INTO intercom_session
                (user_guid, store_code, conversation_id, clock_in_punch_guid, device_id, platform, token_hash, started_at, verified_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)
            RETURNING id
            """,
            [user.UserGuid, shift.StoreCode, shift.ConversationId, shift.ClockInPunchGuid, deviceId, request.Platform, Hash(token), now],
            reader => reader.GetGuid(0),
            cancellationToken)).Single();
        await transaction.CommitAsync(cancellationToken);

        // 已经提交了，后面的收尾不跟着请求取消：手机这时断开，被顶掉的那台也必须收到通知、令牌必须作废。
        // 同一台手机重开（App 被系统清掉后丢了令牌）不用推送叫自己退出。
        await AfterEndedAsync(
            connection,
            replaced.Select(old => old.DeviceId == deviceId ? old with { Target = null } : old).ToList(),
            IntercomEndReasons.Replaced,
            notifyDevice: true);
        if (joined)
        {
            realtime.Publish([user.UserGuid], ChatEvents.ConversationChanged, new ConversationEvent(shift.ConversationId!.Value));
        }

        // 这个人的其他手机也要知道「已经在别处开了」。
        realtime.Publish([user.UserGuid], ChatEvents.IntercomChanged, new IntercomChangedEvent(null, null));
        await PublishPresenceAsync(connection, shift.ConversationId!.Value, shift.StoreCode!, CancellationToken.None);
        var session = new IntercomSession(
            sessionId, user.UserGuid, user.DisplayName, shift.StoreCode!, shift.ConversationId.Value, shift.ClockInPunchGuid!, deviceId);
        return new IntercomOpened(
            await BuildStateAsync(
                connection, shift, session, shouldPrompt: false,
                await GetOtherGroupsAsync(connection, user.UserGuid, shift.ConversationId, CancellationToken.None),
                CancellationToken.None),
            token);
    }

    /// <summary>
    /// 员工自己关：App 里的开关，或者提示里点「这次不开」（这时没有开着的会话，只记下选择）。
    /// 记在这张上班卡上，同一张卡不再弹提示。
    /// </summary>
    public async Task CloseAsync(ChatUser user, CancellationToken cancellationToken)
    {
        IntercomSession? session;
        await using (var lookup = await dataSource.OpenConnectionAsync(cancellationToken))
        {
            session = await FindActiveSessionAsync(lookup, user.UserGuid, cancellationToken);
        }

        var punchGuid = session is { IsManual: false } ? session.ClockInPunchGuid : null;
        if (punchGuid == null)
        {
            // 「这次不开」，或者关的是没打卡手动开的那一次：问主后台现在是哪张上班卡，记下「这张卡不用再提示」。
            // 问的时候不占数据库连接。没有开着的必须问到（不然这次点击什么都没记下）；有开着的问不到也照样关。
            var status = session == null
                ? await QueryOnShiftAsync(user.UserGuid, cancellationToken)
                : await TryQueryOnShiftAsync(user.UserGuid, cancellationToken);
            punchGuid = status is { OnShift: true } ? status.ClockInPunchGuid : null;
        }

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        if (punchGuid != null)
        {
            await SaveChoiceAsync(connection, user.UserGuid, punchGuid, isOpen: false, timeProvider.GetUtcNow(), cancellationToken);
        }

        if (session != null)
        {
            await EndAsync(connection, [session.Id], IntercomEndReasons.ByUser, notifyDevice: true);
        }

        realtime.Publish([user.UserGuid], ChatEvents.IntercomChanged, new IntercomChangedEvent(null, null));
    }

    /// <summary>
    /// 这家店谁开着对讲，再加上今天在这家店上班但没开的人。主后台连不上时只列得出开着的。
    /// 门店群里有对讲权限的人都能看，不用打卡，也不用自己开着。
    /// </summary>
    /// <param name="conversationId">看哪个门店群的。不带就是在班的那家店；没在班但手动开着的，看开着的那家。</param>
    public async Task<IReadOnlyList<IntercomMember>> GetMembersAsync(
        ChatUser user, Guid? conversationId, CancellationToken cancellationToken)
    {
        var status = await QueryOnShiftAsync(user.UserGuid, cancellationToken);
        Shift shift;
        List<(string UserGuid, string DisplayName, bool IntercomOn)> members;
        // 查完就把连接还回去：下面还要问一次主后台，不能占着连接等。
        await using (var connection = await dataSource.OpenConnectionAsync(cancellationToken))
        {
            shift = await ResolveShiftAsync(connection, status, cancellationToken);
            conversationId ??= await FindActiveSessionAsync(connection, user.UserGuid, cancellationToken) is { IsManual: true } open
                ? open.ConversationId
                : null;
            if (conversationId is { } wanted && !(shift.Available && shift.ConversationId == wanted))
            {
                // 不是在班的那家店：只看这是不是门店群，在不在群里由下面统一查。
                var group = status is { AccountEnabled: true, HasIntercomPermission: true }
                    ? await StoreGroupOfAsync(connection, wanted, cancellationToken)
                    : null;
                shift = group == null
                    ? throw new ChatException(StatusCodes.Status409Conflict, ChatErrorCodes.IntercomNotAvailable, "现在不能使用对讲")
                    : new Shift(true, null, group.StoreCode, group.StoreName, wanted, ManualPunch, null);
            }

            if (!shift.Available || !await IsMemberAsync(connection, shift.ConversationId!.Value, user.UserGuid, cancellationToken))
            {
                throw new ChatException(StatusCodes.Status409Conflict, ChatErrorCodes.IntercomNotAvailable, "现在不能使用对讲");
            }

            members = await connection.QueryAsync(
                """
                SELECT u.user_guid, u.display_name,
                       EXISTS (SELECT 1 FROM intercom_session s
                               WHERE s.user_guid = u.user_guid AND s.store_code = $2 AND s.ended_at IS NULL)
                FROM conversation_member m JOIN chat_user u ON u.user_guid = m.user_guid
                WHERE m.conversation_id = $1 AND m.left_at IS NULL AND u.is_enabled AND u.can_use
                """,
                [shift.ConversationId, shift.StoreCode],
                reader => (UserGuid: reader.GetString(0), DisplayName: reader.GetString(1), IntercomOn: reader.GetBoolean(2)),
                cancellationToken);
        }

        IReadOnlyDictionary<string, MainApiOnShift>? onShift = null;
        try
        {
            onShift = await mainApi.QueryOnShiftAsync(members.Select(member => member.UserGuid).ToList(), cancellationToken);
        }
        catch (MainApiUnavailableException ex)
        {
            logger.LogWarning("查不到谁在班，只列出开着对讲的人：{Reason}", ex.Message);
        }

        var speaking = floor.Speaking(shift.StoreCode!)?.UserGuid;
        return members
            .Where(member => member.IntercomOn
                || (onShift?.GetValueOrDefault(member.UserGuid) is { OnShift: true } other && other.StoreCode == shift.StoreCode))
            .OrderByDescending(member => member.IntercomOn)
            .ThenBy(member => member.DisplayName, StringComparer.CurrentCultureIgnoreCase)
            .ThenBy(member => member.UserGuid, StringComparer.Ordinal)
            .Select(member => new IntercomMember(member.UserGuid, member.DisplayName, member.IntercomOn, member.UserGuid == speaking))
            .ToList();
    }

    // ------------------------------------------------------------------ 手机原生层调用（带对讲令牌）

    /// <summary>认对讲令牌。对讲已经被关时报 401，原生层据此退出频道、撤掉常驻通知。</summary>
    public async Task<IntercomSession> RequireSessionAsync(string? token, CancellationToken cancellationToken)
    {
        if (token is { Length: >= 20 and <= 200 })
        {
            var key = Convert.ToHexString(Hash(token));
            var now = timeProvider.GetUtcNow();
            if (_sessions.TryGetValue(key, out var cached) && now - cached.CachedAt < SessionCacheFor)
            {
                return cached.Session;
            }

            await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
            var session = await FindSessionAsync(connection, "s.token_hash = $1", [Hash(token)], cancellationToken);
            if (session != null)
            {
                _sessions[key] = (session, now);
                if (!_recentlyEnded.ContainsKey(session.Id))
                {
                    return session;
                }
            }

            _sessions.TryRemove(key, out _);
        }

        throw new ChatException(StatusCodes.Status401Unauthorized, ChatErrorCodes.IntercomSessionEnded, "对讲已经关闭");
    }

    /// <summary>登记叫醒这台手机用的推送令牌。苹果每次加入频道都会换一个新的。</summary>
    public async Task SetPushTokenAsync(IntercomSession session, IntercomPushTokenRequest request, CancellationToken cancellationToken)
    {
        var token = ChatInput.Required(request.Token, 4096, "推送令牌");
        var valid = request.Kind switch
        {
            // 苹果的令牌是十六进制；会拼进请求地址，不能带别的字符。
            IntercomPushKinds.ApnsPtt => token.Length is >= 32 and <= 400 && token.All(Uri.IsHexDigit),
            IntercomPushKinds.Fcm => token.Length >= 20 && token.All(ch => char.IsAsciiLetterOrDigit(ch) || ch is '_' or '-' or ':'),
            _ => false,
        };
        if (!valid)
        {
            throw ChatException.Invalid("推送令牌不对");
        }

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await connection.ExecuteAsync(
            "UPDATE intercom_session SET push_kind = $2, push_token = $3, push_sandbox = $4 WHERE id = $1 AND ended_at IS NULL",
            [session.Id, request.Kind, token, request.Sandbox ?? false],
            cancellationToken);
    }

    /// <summary>苹果锁屏上的「离开」、安卓通知上的「关闭对讲」：算员工主动关闭，同一张上班卡不再弹提示。</summary>
    public async Task LeaveAsync(IntercomSession session, CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        // 手里这份可能是缓存的：手动开的那一次后来改记到上班卡上了，以库里的为准。还是手动的就没有上班卡可记。
        var punchGuid = await connection.QuerySingleAsync(
            "SELECT clock_in_punch_guid FROM intercom_session WHERE id = $1", [session.Id], reader => reader.GetString(0),
            cancellationToken);
        if (punchGuid != null && punchGuid != ManualPunch)
        {
            await SaveChoiceAsync(connection, session.UserGuid, punchGuid, isOpen: false, timeProvider.GetUtcNow(), cancellationToken);
        }

        // 是这台手机自己发起的，不用再推送回去叫它退出。
        await EndAsync(connection, [session.Id], IntercomEndReasons.ByUser, notifyDevice: false);
    }

    /// <summary>
    /// 抢话，可以点名只对一个人说。有人在说时报 409，消息里写明是谁。
    /// 点名时仍然占着全店的频道；说话本身只告诉被点名的人，其他人收不到通知也取不到声音。
    /// </summary>
    public async Task<IntercomTalkDto> StartTalkAsync(
        IntercomSession session, StartTalkRequest? request, CancellationToken cancellationToken)
    {
        using (var lease = _talkLimiter.AttemptAcquire(session.Id))
        {
            if (!lease.IsAcquired)
            {
                throw new ChatException(StatusCodes.Status429TooManyRequests, ChatErrorCodes.TooManyRequests, "按得太快了，请稍等几秒");
            }
        }

        var now = timeProvider.GetUtcNow();
        var targetGuid = string.IsNullOrWhiteSpace(request?.ToUserGuid)
            ? request?.ToEveryone == true ? null : floor.ReplyTo(session.StoreCode, session.UserGuid, now)
            : request.ToUserGuid.Trim();

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        // 被禁言时勾了「同时禁止对讲」的人不能说，照样能听。没勾的只禁群里的消息，对讲不受影响。
        var muted = await connection.QueryAsync(
            """
            SELECT 1 FROM conversation_member
            WHERE conversation_id = $1 AND user_guid = $2 AND left_at IS NULL
              AND muted_at IS NOT NULL AND muted_intercom AND (muted_until IS NULL OR muted_until > $3)
            """,
            [session.ConversationId, session.UserGuid, now], reader => reader.GetInt32(0), cancellationToken);
        if (muted.Count > 0)
        {
            throw new ChatException(StatusCodes.Status403Forbidden, ChatErrorCodes.IntercomMuted, "你已被禁言，对讲也不能说");
        }

        var others = await connection.QueryAsync(
            """
            SELECT s.user_guid, s.push_kind, s.push_token, s.push_sandbox, u.display_name,
                   EXISTS (SELECT 1 FROM call_participant p WHERE p.user_guid = s.user_guid AND p.state = 'joined')
            FROM intercom_session s JOIN chat_user u ON u.user_guid = s.user_guid
            WHERE s.store_code = $1 AND s.ended_at IS NULL AND s.id <> $2
            """,
            [session.StoreCode, session.Id],
            reader => new
            {
                UserGuid = reader.GetString(0),
                DisplayName = reader.GetString(4),
                Target = reader.IsDBNull(1) ? null : new IntercomPushTarget(reader.GetString(1), reader.GetString(2), reader.GetBoolean(3)),
                InCall = reader.GetBoolean(5),
            },
            cancellationToken);

        PersonDto? recipient = null;
        if (targetGuid != null)
        {
            others = others.Where(other => string.Equals(other.UserGuid, targetGuid, StringComparison.OrdinalIgnoreCase)).ToList();
            // 找不到人时不能退成对全店说：要私下说的话会被所有人听到。
            recipient = others.Count > 0
                ? new PersonDto(others[0].UserGuid, others[0].DisplayName)
                : throw new ChatException(StatusCodes.Status409Conflict, ChatErrorCodes.IntercomTargetOffline, "对方没开对讲");
            if (others[0].InCall)
            {
                // 要告诉说话的人，不然他以为对方听到了。
                throw new ChatException(
                    StatusCodes.Status409Conflict, ChatErrorCodes.IntercomTargetInCall, $"{others[0].DisplayName} 正在通话，听不到对讲");
            }
        }

        // 正在视频或语音通话的人听不到对讲：不叫醒他，免得抢走通话的声音。
        others = others.Where(other => !other.InCall).ToList();

        var (talk, mine, isNew) = floor.TryStart(
            session.StoreCode, session.ConversationId, session.Id, session.UserGuid, session.DisplayName, recipient, others.Count, now);
        if (!mine)
        {
            throw new ChatException(StatusCodes.Status409Conflict, ChatErrorCodes.IntercomBusy, $"{talk.DisplayName} 正在说话");
        }

        var dto = ToDto(talk);
        if (isNew)
        {
            // App 开着的走实时通道，马上显示「谁在说」；锁屏和后台的靠推送叫醒。两条路都发，手机按说话编号去重。
            realtime.Publish([session.UserGuid, .. others.Select(other => other.UserGuid)], ChatEvents.IntercomTalk, dto);
            wake.TalkStarted(
                others.Where(other => other.Target != null).Select(other => other.Target!).ToList(),
                new IntercomTalkPush(talk.Id, talk.ConversationId, talk.UserGuid, talk.DisplayName, recipient != null, talk.EndsAt));
        }

        return dto;
    }

    /// <summary>说话的人传来的一小段声音。不是他在说（已经松手、超时或被关）时报 409，手机应该停止录音。</summary>
    public async Task<IntercomAudioAccepted> AppendAudioAsync(IntercomSession session, Guid talkId, int seq, byte[] chunk)
    {
        var (result, expected, ended) = floor.Append(talkId, session.Id, seq, chunk, timeProvider.GetUtcNow());
        if (ended != null)
        {
            // 传得太多被当场收回：和松手、超时一样要记录、要告诉听的人。
            await FinishTalksAsync([ended]);
        }

        return result == AppendResult.NotSpeaking
            ? throw new ChatException(StatusCodes.Status409Conflict, ChatErrorCodes.IntercomNotSpeaking, "这次说话已经结束")
            : new IntercomAudioAccepted(expected);
    }

    public async Task StopTalkAsync(IntercomSession session, Guid talkId)
    {
        if (floor.Stop(talkId, session.Id, timeProvider.GetUtcNow()) is { } talk)
        {
            await FinishTalksAsync([talk]);
        }
    }

    /// <summary>要听的那一次说话。只能听自己这家店的，点名说给别人的听不到；说完超过十几秒就没有了。</summary>
    public Talk RequireTalk(IntercomSession session, Guid talkId) =>
        floor.Find(talkId) is { } talk && talk.StoreCode == session.StoreCode && talk.IsVisibleTo(session.UserGuid)
            ? talk
            : throw new ChatException(StatusCodes.Status404NotFound, ChatErrorCodes.IntercomTalkNotFound, "这次说话已经结束");

    public IAsyncEnumerable<byte[]> ListenAsync(IntercomSession session, Talk talk, int fromSeq, CancellationToken cancellationToken) =>
        floor.ReadAsync(talk, fromSeq, session.Id, cancellationToken);

    public Task<(IReadOnlyList<byte[]> Chunks, bool Ended)> ListenOnceAsync(
        IntercomSession session, Talk talk, int fromSeq, CancellationToken cancellationToken) =>
        floor.ReadOnceAsync(talk, fromSeq, session.Id, ListenOnceWait, cancellationToken);

    public IntercomCurrent GetCurrent(IntercomSession session) =>
        new(VisibleTalk(session.StoreCode, session.UserGuid));

    // ------------------------------------------------------------------ 后台：自动关闭

    /// <summary>收回说满 30 秒和断线的。后台每四分之一秒调一次。</summary>
    public async Task SweepTalksAsync(DateTimeOffset now, CancellationToken cancellationToken)
    {
        var (ended, dropped) = floor.Sweep(now);
        if (ended.Count > 0)
        {
            await FinishTalksAsync(ended);
        }

        if (dropped.Count > 0)
        {
            // 被推送叫醒的手机常常说完才来取声音：「几个人听到」等声音丢掉时再补记一次。
            await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
            await connection.ExecuteAsync(
                """
                UPDATE intercom_talk_log log SET heard_count = heard.count
                FROM unnest($1::uuid[], $2::int[]) AS heard (id, count) WHERE log.id = heard.id
                """,
                [dropped.Select(talk => talk.Id).ToArray(), dropped.Select(talk => talk.HeardCount).ToArray()],
                cancellationToken);
        }
    }

    /// <summary>
    /// 把所有开着对讲的人重新查一遍，后台每分钟一次。日结、当天结束、账号停用、收回权限都靠这一层；
    /// 手动开的到点（12 小时）也在这里关。主后台连不上时沿用上次结果，超过 10 分钟没确认过的全部关闭。
    /// </summary>
    public async Task RecheckAllAsync(DateTimeOffset now, CancellationToken cancellationToken)
    {
        foreach (var (id, endedAt) in _recentlyEnded)
        {
            if (now - endedAt > TimeSpan.FromMinutes(2))
            {
                _recentlyEnded.TryRemove(id, out _);
            }
        }

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var sessions = await connection.QueryAsync(
            """
            SELECT s.id, s.user_guid, s.store_code, s.conversation_id, s.clock_in_punch_guid, s.device_id, s.verified_at,
                   s.started_at
            FROM intercom_session s WHERE s.ended_at IS NULL
            """,
            [],
            reader => new
            {
                Session = new IntercomSession(
                    reader.GetGuid(0), reader.GetString(1), "", reader.GetString(2), reader.GetGuid(3), reader.GetString(4),
                    reader.GetString(5)),
                VerifiedAt = reader.GetFieldValue<DateTimeOffset>(6),
                StartedAt = reader.GetFieldValue<DateTimeOffset>(7),
            },
            cancellationToken);
        if (sessions.Count == 0)
        {
            return;
        }

        try
        {
            var statuses = await mainApi.QueryOnShiftAsync(sessions.Select(row => row.Session.UserGuid).ToList(), cancellationToken);
            var verified = new List<Guid>();
            var closing = new Dictionary<string, List<Guid>>(StringComparer.Ordinal);
            foreach (var row in sessions)
            {
                var status = statuses[row.Session.UserGuid];
                var shift = await ResolveShiftAsync(connection, status, cancellationToken);
                var reason = row.Session.IsManual && now - row.StartedAt >= ManualLimit
                    ? IntercomEndReasons.ManualExpired
                    : (await CheckSessionAsync(connection, row.Session, status, shift, cancellationToken)).Reason
                      ?? (await IsMemberAsync(connection, row.Session.ConversationId, row.Session.UserGuid, cancellationToken)
                          ? null
                          : IntercomEndReasons.GroupUnavailable);
                if (reason == null)
                {
                    verified.Add(row.Session.Id);
                }
                else
                {
                    (closing.TryGetValue(reason, out var ids) ? ids : closing[reason] = []).Add(row.Session.Id);
                }
            }

            await connection.ExecuteAsync(
                "UPDATE intercom_session SET verified_at = $2 WHERE id = ANY ($1) AND ended_at IS NULL", [verified.ToArray(), now],
                cancellationToken);
            foreach (var (reason, ids) in closing)
            {
                await EndAsync(connection, ids.ToArray(), reason, notifyDevice: true);
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // 这一轮没查成，不管是主后台连不上还是自己出了错：超过 10 分钟没确认过的都要关，不能因为一直出错就一直开着。
            var stale = sessions.Where(row => now - row.VerifiedAt >= UnverifiedLimit).Select(row => row.Session.Id).ToArray();
            await EndAsync(connection, stale, IntercomEndReasons.Unverified, notifyDevice: true);
            if (ex is not MainApiUnavailableException)
            {
                throw;
            }

            logger.LogWarning("主后台连不上，没法确认谁还在班（{Reason}）；这次关闭 {Count} 人", ex.Message, stale.Length);
        }
    }

    /// <summary>主后台通知「这个人的打卡有变化」：马上重查他一个人，不等每分钟那一轮。</summary>
    /// <returns>主后台这时又连不上就返回 false；由每分钟的重查兜住。</returns>
    public async Task<bool> RecheckUserAsync(string userGuid, CancellationToken cancellationToken)
    {
        if (await TryQueryOnShiftAsync(userGuid, cancellationToken) is not { } status)
        {
            return false;
        }

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        // 主后台各处比账号编号不分大小写，这边的表按原样存。先换成我们存的写法，不然找不到他的会话，也发不到他的 App。
        var known = await connection.QuerySingleAsync(
            "SELECT user_guid FROM chat_user WHERE lower(user_guid) = lower($1) ORDER BY (user_guid = $1) DESC LIMIT 1",
            [userGuid], reader => reader.GetString(0), cancellationToken);
        if (known == null)
        {
            // 不是群聊的用户，没有要做的。
            return true;
        }

        userGuid = known;
        var shift = await ResolveShiftAsync(connection, status, cancellationToken);
        var session = await FindActiveSessionAsync(connection, userGuid, cancellationToken);
        string? reason = null;
        if (session != null)
        {
            // 手动开着的人刚在这家店打了上班卡，这里会把这一次改记到那张卡上。
            (session, reason) = await CheckSessionAsync(connection, session, status, shift, cancellationToken);
        }

        var membership = shift.Available
            ? await EnsureShiftMemberAsync(connection, userGuid, shift, cancellationToken)
            : Membership.Member;
        if (session is { IsManual: false } && membership == Membership.Removed)
        {
            reason ??= IntercomEndReasons.GroupUnavailable;
        }

        if (reason != null)
        {
            await EndAsync(connection, [session!.Id], reason, notifyDevice: true);
        }

        if (membership == Membership.Joined)
        {
            realtime.Publish([userGuid], ChatEvents.ConversationChanged, new ConversationEvent(shift.ConversationId!.Value));
        }

        // App 开着时重新取状态：刚打完上班卡的弹提示，刚打完下班卡的收起对讲。
        realtime.Publish([userGuid], ChatEvents.IntercomChanged, new IntercomChangedEvent(null, null));
        return true;
    }

    /// <summary>
    /// 临时进群的人，到第二天（主后台说「今天还没打过卡」）或账号停用时退出，不发系统消息。后台每十分钟一次。
    /// 午休、下班、日结都不退：当天还要看得到群里的消息。
    /// </summary>
    public async Task ExpireShiftMembersAsync(DateTimeOffset now, CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var members = await connection.QueryAsync(
            "SELECT conversation_id, user_guid FROM conversation_member WHERE joined_via = 'shift' AND left_at IS NULL",
            [],
            reader => new { ConversationId = reader.GetGuid(0), UserGuid = reader.GetString(1) },
            cancellationToken);
        if (members.Count == 0)
        {
            return;
        }

        IReadOnlyDictionary<string, MainApiOnShift> statuses;
        try
        {
            statuses = await mainApi.QueryOnShiftAsync(members.Select(member => member.UserGuid).ToList(), cancellationToken);
        }
        catch (MainApiUnavailableException)
        {
            // 晚十分钟退群没有影响，下一轮再查。
            return;
        }

        var expired = members
            .Where(member => statuses[member.UserGuid] is { AccountEnabled: false } or { OnShift: false, Reason: WaitingClockIn })
            .ToList();
        if (expired.Count == 0)
        {
            return;
        }

        var left = await connection.QueryAsync(
            """
            UPDATE conversation_member m SET left_at = $3
            FROM unnest($1::uuid[], $2::text[]) AS gone (conversation_id, user_guid)
            WHERE m.conversation_id = gone.conversation_id AND m.user_guid = gone.user_guid
              AND m.joined_via = 'shift' AND m.left_at IS NULL
            RETURNING m.conversation_id, m.user_guid
            """,
            [expired.Select(member => member.ConversationId).ToArray(), expired.Select(member => member.UserGuid).ToArray(), now],
            reader => new { ConversationId = reader.GetGuid(0), UserGuid = reader.GetString(1) },
            cancellationToken);
        foreach (var member in left)
        {
            realtime.Publish([member.UserGuid], ChatEvents.ConversationRemoved, new ConversationEvent(member.ConversationId));
        }
    }

    /// <summary>说话记录、结束的会话、旧上班卡的选择，过了保留期就删。返回删掉的行数。</summary>
    public async Task<int> DeleteOldRecordsAsync(CancellationToken cancellationToken)
    {
        var before = timeProvider.GetUtcNow() - LogRetention;
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        return await connection.ExecuteAsync("DELETE FROM intercom_talk_log WHERE started_at < $1", [before], cancellationToken)
            + await connection.ExecuteAsync("DELETE FROM intercom_session WHERE ended_at < $1", [before], cancellationToken)
            + await connection.ExecuteAsync("DELETE FROM intercom_choice WHERE updated_at < $1", [before], cancellationToken);
    }

    // ------------------------------------------------------------------ 内部

    /// <summary>主后台对「今天还没打过卡」的原因代码。</summary>
    private const string WaitingClockIn = "waitingClockIn";

    /// <param name="ClockedInAt">这张上班卡的打卡时间；主后台没给时为空。</param>
    private sealed record Shift(
        bool Available, string? Reason, string? StoreCode, string? StoreName, Guid? ConversationId, string? ClockInPunchGuid,
        DateTimeOffset? ClockedInAt);

    private sealed record StoreGroup(string StoreCode, string StoreName);

    private sealed record EndedSession(
        Guid Id, string UserGuid, string StoreCode, Guid ConversationId, string DeviceId, IntercomPushTarget? Target);

    private enum Membership
    {
        /// <summary>本来就在群里。</summary>
        Member,

        /// <summary>这次刚临时进群。</summary>
        Joined,

        /// <summary>这段上班期间被移出了群，不自动拉回。</summary>
        Removed,
    }

    /// <exception cref="ChatException">主后台连不上（503）。App 稍后重试，不能当成「不在班」。</exception>
    private async Task<MainApiOnShift> QueryOnShiftAsync(string userGuid, CancellationToken cancellationToken) =>
        await TryQueryOnShiftAsync(userGuid, cancellationToken) ?? throw Unconfirmed();

    /// <summary>主后台连不上时返回 null。</summary>
    private async Task<MainApiOnShift?> TryQueryOnShiftAsync(string userGuid, CancellationToken cancellationToken)
    {
        try
        {
            return (await mainApi.QueryOnShiftAsync([userGuid], cancellationToken))[userGuid];
        }
        catch (MainApiUnavailableException ex)
        {
            if (ex.IsRejected)
            {
                // 服务令牌没有「查在班」范围之类的配置问题，重试也没用，要让运维看到。
                logger.LogError("主后台拒绝了在班查询：{Reason}", ex.Message);
            }

            return null;
        }
    }

    private static ChatException Unconfirmed() =>
        new(StatusCodes.Status503ServiceUnavailable, ChatErrorCodes.IntercomUnconfirmed, "暂时无法确认是否在班，请稍后重试");

    /// <summary>在班、有权限、这家店有门店群，三样都满足才能用。没权限排在最前：App 据此整个不显示对讲。</summary>
    private static async Task<Shift> ResolveShiftAsync(
        NpgsqlConnection connection, MainApiOnShift status, CancellationToken cancellationToken)
    {
        if (!status.AccountEnabled)
        {
            return Off("accountDisabled");
        }

        if (!status.HasIntercomPermission)
        {
            return Off(IntercomEndReasons.NoPermission);
        }

        if (!status.OnShift)
        {
            return Off(status.Reason ?? "clockedOut");
        }

        var group = await connection.QuerySingleAsync(
            """
            SELECT c.id, coalesce(st.store_name, c.name)
            FROM conversation c LEFT JOIN chat_store st ON st.store_code = c.store_code
            WHERE c.kind = 'store' AND c.store_code = $1 AND c.dissolved_at IS NULL
            """,
            [status.StoreCode],
            reader => new { Id = reader.GetGuid(0), StoreName = reader.GetString(1) },
            cancellationToken);
        return group == null
            ? Off(IntercomEndReasons.NoStoreGroup)
            : new Shift(
                true, null, status.StoreCode, group.StoreName, group.Id, status.ClockInPunchGuid,
                // 主后台给的是 UTC。不带时区标记时也按 UTC 认，不能按这台机器的时区。
                status.ClockedInAtUtc is { } clockedIn
                    ? new DateTimeOffset(
                        clockedIn.Kind == DateTimeKind.Local ? clockedIn.ToUniversalTime() : DateTime.SpecifyKind(clockedIn, DateTimeKind.Utc))
                    : null);

        static Shift Off(string reason) => new(false, reason, null, null, null, null, null);
    }

    /// <summary>这次开着的对讲还该不该开着。返回 null 表示没问题。</summary>
    private static string? CloseReasonFor(IntercomSession session, Shift shift) =>
        !shift.Available
            ? shift.Reason
            : shift.StoreCode != session.StoreCode
              || !string.Equals(shift.ClockInPunchGuid, session.ClockInPunchGuid, StringComparison.OrdinalIgnoreCase)
                ? IntercomEndReasons.ShiftChanged
                : shift.ConversationId != session.ConversationId
                    ? IntercomEndReasons.GroupUnavailable
                    : null;

    /// <summary>
    /// 开着的这一次还该不该开着。返回关闭原因，没问题时为空。
    /// 打卡开的按上班卡判断（在不在群由调用的地方另查）；手动开的按「还管不管这家店、还在不在群里」判断，
    /// 这时如果他已经在同一家店打了上班卡，就把这一次改记到那张卡上，返回改过的会话。
    /// </summary>
    private async Task<(IntercomSession Session, string? Reason)> CheckSessionAsync(
        NpgsqlConnection connection, IntercomSession session, MainApiOnShift status, Shift shift,
        CancellationToken cancellationToken)
    {
        if (!session.IsManual)
        {
            return (session, CloseReasonFor(session, shift));
        }

        if (!status.AccountEnabled)
        {
            return (session, "accountDisabled");
        }

        if (!status.HasIntercomPermission)
        {
            return (session, IntercomEndReasons.NoPermission);
        }

        if (shift.Available && shift.ConversationId == session.ConversationId)
        {
            await connection.ExecuteAsync(
                "UPDATE intercom_session SET clock_in_punch_guid = $2 WHERE id = $1 AND ended_at IS NULL",
                [session.Id, shift.ClockInPunchGuid], cancellationToken);
            // 这张卡不用再弹「开启对讲」：已经开着了。
            await SaveChoiceAsync(
                connection, session.UserGuid, shift.ClockInPunchGuid!, isOpen: true, timeProvider.GetUtcNow(), cancellationToken);
            return (session with { ClockInPunchGuid = shift.ClockInPunchGuid! }, null);
        }

        // 群解散、被移出群，或者不再管这家店（不是店长了、主分店换了）。
        return await ResolveManualAsync(connection, session.UserGuid, session.ConversationId, cancellationToken) != null
            ? (session, null)
            : (session, await IsMemberAsync(connection, session.ConversationId, session.UserGuid, cancellationToken)
                        && await StoreGroupOfAsync(connection, session.ConversationId, cancellationToken) != null
                ? IntercomEndReasons.NoPermission
                : IntercomEndReasons.GroupUnavailable);
    }

    /// <summary>
    /// 这个人能不能不打卡在这个门店群里手动开对讲：群还在、他在群里、他管这家店。能就返回这家店，不能返回 null。
    /// 有没有对讲权限由主后台告诉我们，调用的地方先查。
    /// </summary>
    private static async Task<Shift?> ResolveManualAsync(
        NpgsqlConnection connection, string userGuid, Guid conversationId, CancellationToken cancellationToken) =>
        await StoreGroupOfAsync(connection, conversationId, cancellationToken) is { } group
        && await IsMemberAsync(connection, conversationId, userGuid, cancellationToken)
        && await CanManageStoreAsync(connection, userGuid, group.StoreCode, cancellationToken)
            ? new Shift(true, null, group.StoreCode, group.StoreName, conversationId, ManualPunch, null)
            : null;

    private static Task<StoreGroup?> StoreGroupOfAsync(
        NpgsqlConnection connection, Guid conversationId, CancellationToken cancellationToken) =>
        connection.QuerySingleAsync(
            """
            SELECT c.store_code, coalesce(st.store_name, c.name)
            FROM conversation c LEFT JOIN chat_store st ON st.store_code = c.store_code
            WHERE c.id = $1 AND c.kind = 'store' AND c.store_code IS NOT NULL AND c.dissolved_at IS NULL
            """,
            [conversationId], reader => new StoreGroup(reader.GetString(0), reader.GetString(1)), cancellationToken);

    /// <summary>
    /// 管这家店门店群的人：总部，或者主分店是这家店的店长。和 <see cref="ChatUser.CanManageStoreGroupOf"/> 是同一条规则，
    /// 这里直接查库里的目录：每分钟重查时手上没有登录的那个人，目录刚同步过的变化也要马上算数。
    /// </summary>
    private static async Task<bool> CanManageStoreAsync(
        NpgsqlConnection connection, string userGuid, string storeCode, CancellationToken cancellationToken) =>
        (await connection.QueryAsync(
            $"""
            SELECT 1 FROM chat_user u
            WHERE u.user_guid = $1 AND u.is_enabled AND u.can_use AND {ManagesStoreSql("$2")}
            """,
            [userGuid, storeCode], reader => reader.GetInt32(0), cancellationToken)).Count > 0;

    /// <param name="storeCode">只能写死在代码里：一个参数占位或一个列名。</param>
    private static string ManagesStoreSql(string storeCode) =>
        $"""
        (u.is_admin OR (u.can_manage_store_group AND EXISTS (
            SELECT 1 FROM chat_user_store us
            WHERE us.user_guid = u.user_guid AND us.store_code = {storeCode} AND us.is_primary)))
        """;

    /// <summary>这个人在的门店群：每家店现在几个人开着对讲、他能不能不打卡手动开。</summary>
    /// <param name="except">不列这一个（已经是「现在这一家」的）。</param>
    private static Task<List<IntercomGroup>> GetOtherGroupsAsync(
        NpgsqlConnection connection, string userGuid, Guid? except, CancellationToken cancellationToken) =>
        connection.QueryAsync(
            $"""
            SELECT c.id, coalesce(st.store_name, c.name),
                   (SELECT count(DISTINCT s.user_guid) FROM intercom_session s
                    WHERE s.store_code = c.store_code AND s.ended_at IS NULL)::int,
                   {ManagesStoreSql("c.store_code")}
            FROM conversation c
            JOIN conversation_member m ON m.conversation_id = c.id AND m.user_guid = $1 AND m.left_at IS NULL
            JOIN chat_user u ON u.user_guid = m.user_guid AND u.is_enabled AND u.can_use
            LEFT JOIN chat_store st ON st.store_code = c.store_code
            WHERE c.kind = 'store' AND c.store_code IS NOT NULL AND c.dissolved_at IS NULL
              AND ($2::uuid IS NULL OR c.id <> $2)
            ORDER BY c.id
            """,
            [userGuid, except],
            reader => new IntercomGroup(reader.GetGuid(0), reader.GetString(1), reader.GetInt32(2), reader.GetBoolean(3)),
            cancellationToken);

    /// <summary>开着的这一次所在的店，拼状态用。</summary>
    private static async Task<Shift> ShiftOfAsync(
        NpgsqlConnection connection, IntercomSession session, CancellationToken cancellationToken) =>
        new(
            true, null, session.StoreCode,
            await connection.QuerySingleAsync(
                "SELECT store_name FROM chat_store WHERE store_code = $1", [session.StoreCode], reader => reader.GetString(0),
                cancellationToken),
            session.ConversationId, session.ClockInPunchGuid, null);

    private static async Task<bool> IsMemberAsync(
        NpgsqlConnection connection, Guid conversationId, string userGuid, CancellationToken cancellationToken) =>
        (await connection.QueryAsync(
            "SELECT 1 FROM conversation_member WHERE conversation_id = $1 AND user_guid = $2 AND left_at IS NULL",
            [conversationId, userGuid], reader => reader.GetInt32(0), cancellationToken)).Count > 0;

    /// <summary>
    /// 在班的人不在这家店的门店群里（借调、还没被拉进群的新员工）就临时进群：只看得到进群之后的消息，不发系统消息。
    /// 例外：打了这张上班卡之后才被移出群的人不自动拉回，不然店长刚把人移走，他一刷新又回来了。换一张上班卡再算。
    /// </summary>
    private async Task<Membership> EnsureShiftMemberAsync(
        NpgsqlConnection connection, string userGuid, Shift shift, CancellationToken cancellationToken)
    {
        var conversationId = shift.ConversationId!.Value;
        var joined = await connection.ExecuteAsync(
            """
            INSERT INTO conversation_member
                (conversation_id, user_guid, joined_via, last_read_seq, visible_after_seq, pinned, joined_at)
            SELECT c.id, u.user_guid, 'shift', c.last_seq, c.last_seq, true, $3
            FROM conversation c, chat_user u
            WHERE c.id = $1 AND u.user_guid = $2 AND u.is_enabled AND u.can_use
            ON CONFLICT (conversation_id, user_guid) DO UPDATE
                SET left_at = NULL, joined_via = 'shift', added_by = NULL, last_read_seq = excluded.last_read_seq,
                    visible_after_seq = excluded.visible_after_seq, joined_at = excluded.joined_at
                WHERE conversation_member.left_at IS NOT NULL
                  AND ($4::timestamptz IS NULL OR conversation_member.left_at < $4)
            """,
            [conversationId, userGuid, timeProvider.GetUtcNow(), shift.ClockedInAt],
            cancellationToken) > 0;
        return joined
            ? Membership.Joined
            : await IsMemberAsync(connection, conversationId, userGuid, cancellationToken) ? Membership.Member : Membership.Removed;
    }

    private static Task SaveChoiceAsync(
        NpgsqlConnection connection, string userGuid, string punchGuid, bool isOpen, DateTimeOffset now,
        CancellationToken cancellationToken) =>
        connection.ExecuteAsync(
            """
            INSERT INTO intercom_choice (user_guid, clock_in_punch_guid, is_open, updated_at) VALUES ($1, $2, $3, $4)
            ON CONFLICT (user_guid, clock_in_punch_guid) DO UPDATE SET is_open = excluded.is_open, updated_at = excluded.updated_at
            """,
            [userGuid, punchGuid, isOpen, now],
            cancellationToken);

    private static Task<IntercomSession?> FindActiveSessionAsync(
        NpgsqlConnection connection, string userGuid, CancellationToken cancellationToken) =>
        FindSessionAsync(connection, "s.user_guid = $1", [userGuid], cancellationToken);

    /// <param name="where">只能写死在代码里，值用 $1 传。</param>
    private static Task<IntercomSession?> FindSessionAsync(
        NpgsqlConnection connection, string where, object?[] args, CancellationToken cancellationToken) =>
        connection.QuerySingleAsync(
            $"""
            SELECT s.id, s.user_guid, u.display_name, s.store_code, s.conversation_id, s.clock_in_punch_guid, s.device_id
            FROM intercom_session s JOIN chat_user u ON u.user_guid = s.user_guid
            WHERE {where} AND s.ended_at IS NULL
            """,
            args,
            reader => new IntercomSession(
                reader.GetGuid(0), reader.GetString(1), reader.GetString(2), reader.GetString(3), reader.GetGuid(4),
                reader.GetString(5), reader.GetString(6)),
            cancellationToken);

    /// <summary>
    /// 关掉这些会话。不跟着请求取消：库里一旦标了结束，作废令牌、收回说话、通知同店这几步必须做完，
    /// 不能因为手机正好断开就留一半。
    /// </summary>
    private async Task EndAsync(NpgsqlConnection connection, Guid[] sessionIds, string reason, bool notifyDevice)
    {
        if (sessionIds.Length > 0)
        {
            var ended = await MarkEndedAsync(
                connection, "id = ANY ($1)", [sessionIds], reason, timeProvider.GetUtcNow(), CancellationToken.None);
            await AfterEndedAsync(connection, ended, reason, notifyDevice);
        }
    }

    /// <summary>把还开着的会话标成结束，并清掉推送令牌。已经结束的不会再动，所以重复关不会重复通知。</summary>
    /// <param name="where">只能写死在代码里，值用 $1 传。</param>
    private static Task<List<EndedSession>> MarkEndedAsync(
        NpgsqlConnection connection, string where, object?[] args, string reason, DateTimeOffset now,
        CancellationToken cancellationToken) =>
        connection.QueryAsync(
            $"""
            UPDATE intercom_session s SET ended_at = $2, end_reason = $3, push_kind = NULL, push_token = NULL
            FROM (SELECT id, push_kind, push_token, push_sandbox FROM intercom_session
                  WHERE {where} AND ended_at IS NULL FOR UPDATE) old
            WHERE s.id = old.id
            RETURNING s.id, s.user_guid, s.store_code, s.conversation_id, s.device_id,
                      old.push_kind, old.push_token, old.push_sandbox
            """,
            [.. args, now, reason],
            reader => new EndedSession(
                reader.GetGuid(0), reader.GetString(1), reader.GetString(2), reader.GetGuid(3), reader.GetString(4),
                reader.IsDBNull(5) ? null : new IntercomPushTarget(reader.GetString(5), reader.GetString(6), reader.GetBoolean(7))),
            cancellationToken);

    /// <summary>会话在库里结束以后：令牌立刻作废、正在说的话收回、通知本人和同店的人。一定要在事务提交以后调。</summary>
    private async Task AfterEndedAsync(
        NpgsqlConnection connection, IReadOnlyList<EndedSession> ended, string reason, bool notifyDevice)
    {
        if (ended.Count == 0)
        {
            return;
        }

        var endedIds = ended.Select(session => session.Id).ToHashSet();
        // 先记「刚结束」再清缓存，顺序不能反：见 RequireSessionAsync。
        foreach (var id in endedIds)
        {
            _recentlyEnded[id] = timeProvider.GetUtcNow();
        }

        foreach (var key in _sessions.Where(entry => endedIds.Contains(entry.Value.Session.Id)).Select(entry => entry.Key).ToList())
        {
            _sessions.TryRemove(key, out _);
        }

        var now = timeProvider.GetUtcNow();
        var interrupted = ended.Select(session => floor.StopSession(session.Id, now)).OfType<Talk>().ToList();
        await FinishTalksAsync(interrupted);

        foreach (var session in ended)
        {
            realtime.Publish([session.UserGuid], ChatEvents.IntercomChanged, new IntercomChangedEvent(session.Id, reason));
            // 锁屏的手机没有实时通道，靠推送叫它退出频道。
            if (notifyDevice && session.Target != null)
            {
                wake.SessionClosed(session.Target, session.Id, reason);
            }
        }

        foreach (var group in ended.GroupBy(session => (session.ConversationId, session.StoreCode)))
        {
            await PublishPresenceAsync(connection, group.Key.ConversationId, group.Key.StoreCode, CancellationToken.None);
        }
    }

    /// <summary>说完以后：记一条「谁说了几秒」，告诉能听到的人。记录写失败不影响对讲。</summary>
    private async Task FinishTalksAsync(IReadOnlyList<Talk> talks)
    {
        if (talks.Count == 0)
        {
            return;
        }

        // 内存里已经结束了，记录和通知不跟着请求取消：不然听的人会一直显示「正在说话」。
        var cancellationToken = CancellationToken.None;
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        foreach (var talk in talks)
        {
            var durationMs = (int)Math.Max(0, (talk.EndedAt!.Value - talk.StartedAt).TotalMilliseconds);
            realtime.Publish(
                talk.Recipient == null
                    ? await GetOpenUsersAsync(connection, talk.StoreCode, cancellationToken)
                    : [talk.UserGuid, talk.Recipient.UserGuid],
                ChatEvents.IntercomTalkEnded,
                new IntercomTalkEndedEvent(talk.ConversationId, talk.Id, talk.EndReason!, durationMs));
            try
            {
                await connection.ExecuteAsync(
                    """
                    INSERT INTO intercom_talk_log
                        (id, store_code, user_guid, started_at, duration_ms, listener_count, heard_count, end_reason)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                    ON CONFLICT (id) DO NOTHING
                    """,
                    [talk.Id, talk.StoreCode, talk.UserGuid, talk.StartedAt, durationMs, talk.Audience, talk.HeardCount, talk.EndReason],
                    cancellationToken);
            }
            catch (NpgsqlException ex)
            {
                logger.LogWarning(ex, "对讲的说话记录没写进去");
            }
        }
    }

    private static Task<List<string>> GetOpenUsersAsync(
        NpgsqlConnection connection, string storeCode, CancellationToken cancellationToken) =>
        connection.QueryAsync(
            "SELECT DISTINCT user_guid FROM intercom_session WHERE store_code = $1 AND ended_at IS NULL",
            [storeCode], reader => reader.GetString(0), cancellationToken);

    /// <summary>群聊列表里「对讲 4 人」的人数，发给群里所有人。</summary>
    private async Task PublishPresenceAsync(
        NpgsqlConnection connection, Guid conversationId, string storeCode, CancellationToken cancellationToken) =>
        realtime.Publish(
            await ConversationAccess.GetActiveMembersAsync(connection, conversationId, cancellationToken),
            ChatEvents.IntercomPresence,
            new IntercomPresenceEvent(conversationId, (await GetOpenUsersAsync(connection, storeCode, cancellationToken)).Count));

    private async Task<IntercomState> BuildStateAsync(
        NpgsqlConnection connection, Shift shift, IntercomSession? session, bool shouldPrompt,
        IReadOnlyList<IntercomGroup> otherGroups, CancellationToken cancellationToken) =>
        new(
            true,
            null,
            shift.StoreCode,
            shift.StoreName,
            shift.ConversationId,
            session != null,
            session?.Id,
            session?.DeviceId,
            shouldPrompt,
            (await GetOpenUsersAsync(connection, shift.StoreCode!, cancellationToken)).Count,
            session == null ? null : VisibleTalk(shift.StoreCode!, session.UserGuid),
            session is { IsManual: true },
            otherGroups);

    /// <summary>这家店正在进行的说话，只给能听到它的人看。</summary>
    private IntercomTalkDto? VisibleTalk(string storeCode, string userGuid) =>
        floor.Speaking(storeCode) is { } talk && talk.IsVisibleTo(userGuid) ? ToDto(talk) : null;

    private static IntercomTalkDto ToDto(Talk talk) =>
        new(talk.Id, talk.ConversationId, new PersonDto(talk.UserGuid, talk.DisplayName), talk.Recipient, talk.StartedAt, talk.EndsAt,
            TalkFloor.MaxChunkBytes);

    private static byte[] Hash(string token) => SHA256.HashData(Encoding.UTF8.GetBytes(token));
}
