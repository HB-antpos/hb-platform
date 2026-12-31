using System.Security.Cryptography;
using System.Text;
using System.Threading.RateLimiting;
using BlazorApp.Chat.Conversations;
using BlazorApp.Chat.Database;
using BlazorApp.Chat.Directory;
using BlazorApp.Chat.Messages;
using BlazorApp.Chat.Push;
using BlazorApp.Chat.Realtime;
using Microsoft.Extensions.Options;
using Npgsql;

namespace BlazorApp.Chat.Calls;

/// <summary>
/// 通话的规则都在这里：谁能打给谁、响多久、谁在哪通电话里、什么时候算结束。声音和画面走 LiveKit，不经过这里。
/// 双方都要有通话权限、在同一个门店群或普通群里，或者两个人有私聊。禁言不影响通话，不看在不在班（用户已定）。群里和私聊里都不留记录。
/// 改通话状态的操作排队执行（<see cref="LockAsync"/>）：同时接、同时挂、同时加人时，人数和结束条件不会算错。
/// </summary>
internal sealed class CallService(
    NpgsqlDataSource dataSource,
    ICallMedia media,
    ICallWake wake,
    CallWaiters waiters,
    ChatUserProvider users,
    RealtimePublisher realtime,
    PushQueue pushQueue,
    IOptions<ChatOptions> options,
    TimeProvider timeProvider,
    ILogger<CallService> logger) : IDisposable
{
    public static readonly TimeSpan RingFor = TimeSpan.FromSeconds(45);

    /// <summary>防止忘了挂断一直跑流量。</summary>
    public static readonly TimeSpan MaxDuration = TimeSpan.FromMinutes(60);

    /// <summary>断线后留这么久给手机自己重连，超过就当他走了。刚接听、还没连上 LiveKit 的也按这个算。</summary>
    public static readonly TimeSpan ReconnectFor = TimeSpan.FromSeconds(30);

    public static readonly TimeSpan RecordRetention = TimeSpan.FromDays(30);

    /// <summary>App 每次打开都会重新登记。这么久没登记过的手机多半已经卸载或者换掉了。</summary>
    public static readonly TimeSpan DeviceRetention = TimeSpan.FromDays(60);

    /// <summary>等来电的一次连接最多挂这么久，要明显小于 Nginx 的 60 秒。</summary>
    public static readonly TimeSpan WaitFor = TimeSpan.FromSeconds(50);

    /// <summary>「试响一次」点了以后过多久响：留出锁屏的时间。</summary>
    public static readonly TimeSpan TestRingDelay = TimeSpan.FromSeconds(10);

    private const int DefaultRecordPageSize = 30;
    private const int MaxRecordPageSize = 100;

    /// <summary>随便取的固定数字，和人员目录、迁移用的不同。</summary>
    private const long CallLockKey = 7_203_110_003;

    private readonly ChatOptions.CallOptions _options = options.Value.Call;

    // 每次打电话都会让别人的手机响：坏掉的 App 不能连着刷，也不能拿来骚扰人。
    private readonly PartitionedRateLimiter<string> _ringLimiter = PartitionedRateLimiter.Create<string, string>(userGuid =>
        RateLimitPartition.GetSlidingWindowLimiter(userGuid, _ => new SlidingWindowRateLimiterOptions
        {
            PermitLimit = 10,
            Window = TimeSpan.FromMinutes(1),
            SegmentsPerWindow = 6,
        }));

    /// <summary>配好了 LiveKit 并且总开关开着。</summary>
    public bool IsEnabled => _options.IsEnabled;

    public int MaxParticipants => _options.MaxParticipants;

    public bool CanCall(ChatUser user) => IsEnabled && user.CanCall;

    public void Dispose() => _ringLimiter.Dispose();

    // ------------------------------------------------------------------ 登记手机（带登录令牌）

    /// <summary>App 登录后、每次打开、推送令牌换了都来登记一次。同一台手机换人登录，就归新的人。</summary>
    public async Task RegisterDeviceAsync(ChatUser user, RegisterCallDeviceRequest request, CancellationToken cancellationToken)
    {
        RequireCanCall(user);
        var deviceId = ChatInput.Required(request.DeviceId, 100, "设备编号");
        if (request.Platform is not ("ios" or "android"))
        {
            throw ChatException.Invalid("手机系统只能是 ios 或 android");
        }

        var pushToken = ChatInput.Optional(request.PushToken, 4096, "推送令牌");
        if (pushToken != null || request.PushKind != null)
        {
            var valid = request.PushKind switch
            {
                // 苹果的令牌是十六进制；会拼进请求地址，不能带别的字符。
                CallPushKinds.ApnsVoip => request.Platform == "ios"
                    && pushToken is { Length: >= 32 and <= 400 } && pushToken.All(Uri.IsHexDigit),
                CallPushKinds.Fcm => request.Platform == "android"
                    && pushToken is { Length: >= 20 } && pushToken.All(ch => char.IsAsciiLetterOrDigit(ch) || ch is '_' or '-' or ':'),
                _ => false,
            };
            if (!valid)
            {
                throw ChatException.Invalid("推送令牌不对");
            }
        }

        var waitToken = ChatInput.Optional(request.WaitToken, 200, "等来电令牌");
        if (waitToken is { Length: < 43 })
        {
            throw ChatException.Invalid("等来电令牌太短");
        }

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        // 重装 App 后设备编号会变、推送令牌可能不变：同一个令牌只留最新登记的那台，不然一次来电推两遍，
        // 换人登录后还会推到别人那里。
        await connection.ExecuteAsync(
            "DELETE FROM call_device WHERE device_id <> $1 AND push_token = $2::text", [deviceId, pushToken], cancellationToken);
        await connection.ExecuteAsync(
            """
            INSERT INTO call_device (device_id, user_guid, platform, push_kind, push_token, push_sandbox, wait_token_hash, updated_at)
            VALUES ($1, $2, $3, $4::text, $5::text, $6, $7::bytea, $8)
            ON CONFLICT (device_id) DO UPDATE SET
                user_guid = excluded.user_guid, platform = excluded.platform, push_kind = excluded.push_kind,
                push_token = excluded.push_token, push_sandbox = excluded.push_sandbox,
                wait_token_hash = excluded.wait_token_hash, updated_at = excluded.updated_at
            """,
            [
                deviceId, user.UserGuid, request.Platform, pushToken == null ? null : request.PushKind, pushToken,
                request.Sandbox ?? false, waitToken == null ? null : Hash(waitToken), timeProvider.GetUtcNow(),
            ],
            cancellationToken);
        await transaction.CommitAsync(cancellationToken);
    }

    /// <summary>退出登录：这台手机不再响。没有通话权限的人也能调：权限收回后退出登录，一样要删干净。</summary>
    public async Task RemoveDeviceAsync(ChatUser user, string deviceId, CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await connection.ExecuteAsync(
            "DELETE FROM call_device WHERE device_id = $1 AND user_guid = $2", [deviceId, user.UserGuid], cancellationToken);
        // 正挂着等来电的连接马上回去，它再来时令牌已经作废。
        waiters.Wake(user.UserGuid);
    }

    /// <summary>「试响一次」：过 10 秒让这台手机响，走和真来电同一条路。</summary>
    public async Task TestRingAsync(ChatUser user, TestRingRequest request, CancellationToken cancellationToken)
    {
        RequireCanCall(user);
        RequireRingPermit(user.UserGuid);
        var deviceId = ChatInput.Required(request.DeviceId, 100, "设备编号");
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var target = (await GetRingTargetsAsync(connection, [user.UserGuid], cancellationToken))
            .SingleOrDefault(device => device.DeviceId == deviceId)
            ?? throw ChatException.Conflict(ChatErrorCodes.CallTargetOutdated, "这台手机还没登记好，请稍后再试");
        // 请求不等它：App 点完马上就要能锁屏。
        _ = TestRingLaterAsync(target);
    }

    private async Task TestRingLaterAsync(RingTarget target)
    {
        await Task.Delay(TestRingDelay, timeProvider);
        if (target.Push != null)
        {
            wake.Test(target.Push);
        }
        else
        {
            waiters.RequestTest(target.UserGuid, target.DeviceId, timeProvider.GetUtcNow() + RingFor);
        }
    }

    // ------------------------------------------------------------------ 打电话、看记录（带登录令牌）

    /// <summary>这个群里除我以外的人，各能不能打。公告群不能打：全公司都在里面，等于谁都能打给谁。</summary>
    public async Task<IReadOnlyList<CallPerson>> GetPeopleAsync(
        ChatUser user, Guid conversationId, CancellationToken cancellationToken)
    {
        RequireCanCall(user);
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await RequireCallableConversationAsync(connection, conversationId, user, cancellationToken);
        return (await QueryTargetsAsync(connection, conversationId, null, cancellationToken))
            .Where(person => person.UserGuid != user.UserGuid)
            .Select(person => new CallPerson(person.UserGuid, person.DisplayName, person.State))
            .ToList();
    }

    /// <summary>
    /// 打给一个或几个人，都同时响。一个能响的都没有时报错并写明原因；只是其中几个响不了，就照常打给其他人。
    /// </summary>
    public async Task<CallJoined> StartAsync(ChatUser user, StartCallRequest request, CancellationToken cancellationToken)
    {
        RequireCanCall(user);
        if (request.Kind is not (CallKinds.Video or CallKinds.Voice))
        {
            throw ChatException.Invalid("通话只能是 video 或 voice");
        }

        var deviceId = ChatInput.Required(request.DeviceId, 100, "设备编号");
        var targetGuids = RequireTargets(request.UserGuids, user.UserGuid, MaxParticipants - 1);
        RequireRingPermit(user.UserGuid);

        var now = timeProvider.GetUtcNow();
        var callId = Guid.NewGuid();
        var effects = new Effects();
        ChatException? refused = null;
        await using (var connection = await dataSource.OpenConnectionAsync(cancellationToken))
        {
            await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
            await LockAsync(connection, cancellationToken);
            await RequireCallableConversationAsync(connection, request.ConversationId, user, cancellationToken);
            await LeaveStaleLegAsync(connection, user.UserGuid, deviceId, now, effects, cancellationToken);

            var targets = await RequireMembersAsync(connection, request.ConversationId, targetGuids, cancellationToken);
            var ringing = targets.Where(target => target.State == CallPersonStates.Available).ToList();
            var busy = targets.Where(target => target.State == CallPersonStates.InCall).ToList();
            if (ringing.Count == 0)
            {
                refused = RefusalOf(busy.Count > 0 ? busy[0] : targets[0], targets.Count == 1);
            }

            if (ringing.Count > 0 || busy.Count > 0)
            {
                // 全都占线的也记一条：对方要看得到「谁打来过」。
                await connection.ExecuteAsync(
                    """
                    INSERT INTO call (id, conversation_id, kind, started_by, started_at, ended_at, end_reason)
                    VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7::text)
                    """,
                    [
                        callId, request.ConversationId, request.Kind, user.UserGuid, now, refused == null ? null : now,
                        refused == null ? null : CallEndReasons.Busy,
                    ],
                    cancellationToken);
                await connection.ExecuteAsync(
                    """
                    INSERT INTO call_participant (call_id, user_guid, state, invited_at, joined_at, left_at, device_id, last_seen_at)
                    VALUES ($1, $2, $3, $4, $4, $5::timestamptz, $6, $4)
                    """,
                    [
                        callId, user.UserGuid, refused == null ? CallStates.Joined : CallStates.Left, now, refused == null ? null : now,
                        deviceId,
                    ],
                    cancellationToken);
                await InviteAsync(connection, callId, user.UserGuid, ringing, busy, now, effects, cancellationToken);
            }

            await transaction.CommitAsync(cancellationToken);
        }

        if (refused != null)
        {
            await FlushAsync(effects);
            throw refused;
        }

        // 房间建好了才让对方响：LiveKit 坏着时马上告诉打的人，不能让别人的手机白响一通。
        try
        {
            await media.CreateRoomAsync(callId, MaxParticipants, cancellationToken);
        }
        catch (Exception ex)
        {
            await using (var connection = await dataSource.OpenConnectionAsync(CancellationToken.None))
            {
                await connection.ExecuteAsync("DELETE FROM call WHERE id = $1", [callId], CancellationToken.None);
            }

            // 这一通已经删掉，不会再响；只剩「替他挂掉的上一通」要通知。
            await FlushAsync(effects);
            if (ex is not CallMediaException)
            {
                throw;
            }

            logger.LogError("通话服务器用不了，这通电话没打出去：{Reason}", ex.Message);
            throw Unavailable();
        }

        await FlushAsync(effects);
        return await BuildJoinedAsync(callId, user.UserGuid, user.DisplayName);
    }

    /// <summary>我现在在哪通电话里（响着或者已经接了）。App 打开、重新连上时来问一次：推送和实时事件都可能丢。</summary>
    public async Task<CallInvite?> GetActiveAsync(string userGuid, CancellationToken cancellationToken)
    {
        if (!_options.IsConfigured)
        {
            return null;
        }

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var callId = await FindActiveCallAsync(connection, userGuid, cancellationToken);
        return callId is { } id && await LoadAsync(connection, id, cancellationToken) is { } call
            ? new CallInvite(ToDto(call), TicketOf(id, userGuid))
            : null;
    }

    /// <summary>从通话记录或未接推送进去。只有被叫过的人能进。</summary>
    public Task<CallJoined> JoinAsync(ChatUser user, Guid callId, AnswerCallRequest request, CancellationToken cancellationToken) =>
        AnswerAsync(new CallLeg(callId, user.UserGuid), request, cancellationToken);

    /// <param name="before">上一页最后一条的开始时间。</param>
    public async Task<CallRecordPage> GetRecordsAsync(
        ChatUser user, bool missedOnly, DateTimeOffset? before, int? limit, CancellationToken cancellationToken)
    {
        var size = Math.Clamp(limit ?? DefaultRecordPageSize, 1, MaxRecordPageSize);
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var rows = await connection.QueryAsync(
            """
            SELECT c.id, c.conversation_id, CASE WHEN conv.kind = 'direct' THEN '' ELSE conv.name END, c.kind, c.started_by, me.state,
                   c.end_reason, c.started_at, c.ended_at,
                   greatest(me.joined_at, c.answered_at), me.left_at, others.guids, others.names, others.active,
                   c.ended_at IS NULL AND me.state NOT IN ('ringing', 'joined')
                       AND conv.dissolved_at IS NULL
                       AND EXISTS (SELECT 1 FROM conversation_member m
                                   WHERE m.conversation_id = c.conversation_id AND m.user_guid = $1 AND m.left_at IS NULL),
                   c.answered_at IS NOT NULL AND me.joined_at IS NOT NULL AND me.state = 'left'
            FROM call_participant me
            JOIN call c ON c.id = me.call_id
            JOIN conversation conv ON conv.id = c.conversation_id
            CROSS JOIN LATERAL (
                SELECT coalesce(array_agg(p.user_guid ORDER BY p.invited_at, u.display_name), '{}') AS guids,
                       coalesce(array_agg(u.display_name ORDER BY p.invited_at, u.display_name), '{}') AS names,
                       count(*) FILTER (WHERE p.state IN ('ringing', 'joined')) AS active
                FROM call_participant p JOIN chat_user u ON u.user_guid = p.user_guid
                WHERE p.call_id = c.id AND p.user_guid <> $1) others
            WHERE me.user_guid = $1 AND (NOT $2 OR me.state IN ('missed', 'busy'))
              -- 还没结束的排最前，只放在第一页；往后翻只翻已经结束的。
              AND ($3::timestamptz IS NULL OR (c.ended_at IS NOT NULL AND c.started_at < $3))
            ORDER BY (c.ended_at IS NULL) DESC, c.started_at DESC, c.id
            LIMIT $4
            """,
            [user.UserGuid, missedOnly, before, size + 1],
            reader =>
            {
                var guids = reader.GetFieldValue<string[]>(11);
                var names = reader.GetFieldValue<string[]>(12);
                // 从「第一次有两个人在通话里」算起：打出去响着的那段不算通话时长。
                var talked = reader.GetBoolean(15)
                    ? (int)(reader.GetFieldValue<DateTimeOffset>(10) - reader.GetFieldValue<DateTimeOffset>(9)).TotalSeconds
                    : 0;
                return new CallRecord(
                    reader.GetGuid(0), reader.GetGuid(1), reader.GetString(2), reader.GetString(3), reader.GetString(4) == user.UserGuid,
                    reader.GetString(5), reader.GetNullableString(6), reader.GetFieldValue<DateTimeOffset>(7),
                    reader.GetNullable<DateTimeOffset>(8), Math.Max(talked, 0),
                    guids.Zip(names, (guid, name) => new PersonDto(guid, name)).ToList(),
                    CanCall(user) && reader.GetBoolean(14) && reader.GetInt64(13) < MaxParticipants);
            },
            cancellationToken);
        return new CallRecordPage(rows.Take(size).ToList(), rows.Count > size);
    }

    // ------------------------------------------------------------------ 这一通电话里的操作（带通话令牌）

    public CallLeg RequireLeg(string? ticket) =>
        (_options.IsConfigured ? CallTicket.Read(_options.ApiSecret!, ticket) : null)
        ?? throw new ChatException(StatusCodes.Status401Unauthorized, ChatErrorCodes.CallEnded, "通话已结束");

    /// <summary>手机响着的时候每隔两秒来问一次：对方挂了、在别的手机上接了、到时间了，都靠它停下来。</summary>
    public async Task<CallDto> GetCurrentAsync(CallLeg leg, CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        return ToDto(await RequireCallAsync(connection, leg, cancellationToken));
    }

    /// <summary>
    /// 接听，或者没接到、已经离开以后再进来。同一台手机重复调返回一样的结果：网络断开时不知道上次成没成功，可以放心再发。
    /// </summary>
    public async Task<CallJoined> AnswerAsync(CallLeg leg, AnswerCallRequest request, CancellationToken cancellationToken)
    {
        var deviceId = ChatInput.Required(request.DeviceId, 100, "设备编号");
        var now = timeProvider.GetUtcNow();
        var effects = new Effects();
        string displayName;
        await using (var connection = await dataSource.OpenConnectionAsync(cancellationToken))
        {
            await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
            await LockAsync(connection, cancellationToken);
            var call = await RequireCallAsync(connection, leg, cancellationToken);
            var mine = call.Legs.Single(row => row.UserGuid == leg.UserGuid);
            displayName = mine.DisplayName;
            if (call.EndedAt != null)
            {
                throw Ended();
            }

            if (mine.State == CallStates.Joined && mine.DeviceId != deviceId)
            {
                throw ChatException.Conflict(ChatErrorCodes.CallAnsweredElsewhere, "已在另一台手机上接听");
            }

            if (!IsEnabled || !await IsEligibleAsync(connection, call.ConversationId, leg.UserGuid, cancellationToken))
            {
                throw ChatException.Forbidden("你现在不能参加这通电话");
            }

            if (mine.State is not (CallStates.Joined or CallStates.Ringing))
            {
                // 没接到、走了以后再进来：要还有位置，而且没在别的通话里。
                if (call.ActiveCount >= MaxParticipants)
                {
                    throw Full();
                }

                await LeaveStaleLegAsync(connection, leg.UserGuid, deviceId, now, effects, cancellationToken);
            }

            await connection.ExecuteAsync(
                """
                UPDATE call_participant
                SET state = 'joined', joined_at = coalesce(joined_at, $3), left_at = NULL, ring_until = NULL, device_id = $4, last_seen_at = $3
                WHERE call_id = $1 AND user_guid = $2
                """,
                [leg.CallId, leg.UserGuid, now, deviceId],
                cancellationToken);
            await connection.ExecuteAsync(
                """
                UPDATE call SET answered_at = $2
                WHERE id = $1 AND answered_at IS NULL
                  AND (SELECT count(*) FROM call_participant WHERE call_id = $1 AND state = 'joined') >= 2
                """,
                [leg.CallId, now],
                cancellationToken);
            effects.Changed.Add(leg.CallId);
            await transaction.CommitAsync(cancellationToken);
        }

        await FlushAsync(effects);
        return await BuildJoinedAsync(leg.CallId, leg.UserGuid, displayName);
    }

    /// <summary>拒接，或者挂断。已经结束的再调也算成功：手机只管挂，不用管服务端是不是先一步结束了。</summary>
    public async Task LeaveAsync(CallLeg leg, CancellationToken cancellationToken)
    {
        var now = timeProvider.GetUtcNow();
        var effects = new Effects();
        await using (var connection = await dataSource.OpenConnectionAsync(cancellationToken))
        {
            await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
            await LockAsync(connection, cancellationToken);
            var call = await RequireCallAsync(connection, leg, cancellationToken);
            if (call.EndedAt == null)
            {
                await RemoveLegsAsync(connection, call, [leg.UserGuid], now, effects, cancellationToken);
            }

            await transaction.CommitAsync(cancellationToken);
        }

        await FlushAsync(effects);
    }

    /// <summary>通话中加人。只能加同一个群里的；没接到、拒接、走了的人可以再叫一次。</summary>
    public async Task<CallDto> InviteAsync(CallLeg leg, InviteToCallRequest request, CancellationToken cancellationToken)
    {
        var targetGuids = RequireTargets(request.UserGuids, leg.UserGuid, MaxParticipants - 1);
        RequireRingPermit(leg.UserGuid);
        var now = timeProvider.GetUtcNow();
        var effects = new Effects();
        ChatException? refused = null;
        await using (var connection = await dataSource.OpenConnectionAsync(cancellationToken))
        {
            await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
            await LockAsync(connection, cancellationToken);
            var call = await RequireCallAsync(connection, leg, cancellationToken);
            if (call.EndedAt != null || call.Legs.Single(row => row.UserGuid == leg.UserGuid).State != CallStates.Joined)
            {
                throw Ended();
            }

            if (!await IsEligibleAsync(connection, call.ConversationId, leg.UserGuid, cancellationToken))
            {
                throw ChatException.Forbidden("你现在不能参加这通电话");
            }

            // 已经在这通电话里的不用再叫：两个人同时加了同一个人。
            var wanted = targetGuids
                .Where(guid => !call.Legs.Any(row => row.UserGuid == guid && row.IsActive))
                .ToArray();
            if (wanted.Length > 0)
            {
                var targets = await RequireMembersAsync(connection, call.ConversationId, wanted, cancellationToken);
                var ringing = targets.Where(target => target.State == CallPersonStates.Available).ToList();
                var busy = targets.Where(target => target.State == CallPersonStates.InCall).ToList();
                if (call.ActiveCount + ringing.Count > MaxParticipants)
                {
                    throw Full();
                }

                if (ringing.Count + busy.Count > 0)
                {
                    await InviteAsync(connection, leg.CallId, leg.UserGuid, ringing, busy, now, effects, cancellationToken);
                }

                if (ringing.Count == 0)
                {
                    refused = RefusalOf(busy.Count > 0 ? busy[0] : targets[0], targets.Count == 1);
                }
            }

            await transaction.CommitAsync(cancellationToken);
        }

        await FlushAsync(effects);
        return refused == null ? await GetCurrentAsync(leg, CancellationToken.None) : throw refused;
    }

    // ------------------------------------------------------------------ 没有谷歌服务的 PDA 等来电

    /// <summary>
    /// 一直等到有来电，最多 50 秒，手机收到空的就马上再来。令牌作废（退出登录、停用、收回权限）时报 401，手机停掉常驻服务。
    /// </summary>
    /// <param name="skipCallId">手机已经知道的那一通，不用再报。</param>
    public async Task<CallWaitResult> WaitAsync(string? token, Guid? skipCallId, CancellationToken cancellationToken)
    {
        var deadline = timeProvider.GetUtcNow() + WaitFor;
        while (true)
        {
            var (userGuid, deviceId) = await RequireWaitingDeviceAsync(token, cancellationToken);
            // 先登记再查：查库那一会儿打来的也不会漏。
            using var waiter = waiters.Register(userGuid);
            if (await GetActiveAsync(userGuid, cancellationToken) is { } active && active.Call.Id != skipCallId
                && active.Call.Participants.Any(person => person.UserGuid == userGuid && person.State == CallStates.Ringing))
            {
                return new CallWaitResult(active, false);
            }

            var now = timeProvider.GetUtcNow();
            if (waiters.TakeTest(deviceId, now))
            {
                return new CallWaitResult(null, true);
            }

            if (now >= deadline)
            {
                return new CallWaitResult(null, false);
            }

            try
            {
                await waiter.Signaled.WaitAsync(deadline - now, timeProvider, cancellationToken);
            }
            catch (TimeoutException)
            {
                return new CallWaitResult(null, false);
            }
        }
    }

    private async Task<(string UserGuid, string DeviceId)> RequireWaitingDeviceAsync(string? token, CancellationToken cancellationToken)
    {
        if (IsEnabled && token is { Length: >= 43 and <= 200 })
        {
            (string UserGuid, string DeviceId)? device;
            await using (var connection = await dataSource.OpenConnectionAsync(cancellationToken))
            {
                var rows = await connection.QueryAsync(
                    "SELECT user_guid, device_id FROM call_device WHERE wait_token_hash = $1", [Hash(token)],
                    reader => (reader.GetString(0), reader.GetString(1)), cancellationToken);
                device = rows.Count == 0 ? null : rows[0];
            }

            // 顺带保持人员目录新鲜：PDA 一直锁着屏，没有别的请求会去主后台核对这个人还在不在职。
            if (device is { } found && await users.GetActiveUserAsync(found.UserGuid, cancellationToken) is { CanCall: true })
            {
                return found;
            }
        }

        throw new ChatException(StatusCodes.Status401Unauthorized, ChatErrorCodes.CallWaitRejected, "这台手机不再等来电");
    }

    // ------------------------------------------------------------------ 后台

    /// <summary>
    /// 每秒一次：响到时间的算没接到；被移出群、停用、收回权限的请出去；打满 60 分钟的结束。
    /// 移人、解散、停用的地方都不用来通知通话，漏不掉。
    /// </summary>
    public async Task SweepAsync(CancellationToken cancellationToken)
    {
        var now = timeProvider.GetUtcNow();
        var effects = new Effects();
        await using (var connection = await dataSource.OpenConnectionAsync(cancellationToken))
        {
            // 平时没人在打电话：先看一眼，不用每秒都占一次锁。
            if ((await connection.QueryAsync(
                "SELECT 1 FROM call WHERE ended_at IS NULL LIMIT 1", [], reader => reader.GetInt32(0), cancellationToken)).Count == 0)
            {
                return;
            }

            await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
            await LockAsync(connection, cancellationToken);
            foreach (var call in await LoadActiveAsync(connection, cancellationToken))
            {
                if (now - call.StartedAt >= MaxDuration)
                {
                    await EndAsync(connection, call, CallEndReasons.TimeLimit, now, effects, cancellationToken);
                    continue;
                }

                var eligible = await QueryEligibleAsync(
                    connection, call.ConversationId, call.Legs.Select(row => row.UserGuid).ToArray(), cancellationToken);
                var gone = call.Legs
                    .Where(row => row.IsActive && (!eligible.Contains(row.UserGuid)
                        || (row.State == CallStates.Ringing && now >= row.RingUntil)))
                    .ToList();
                effects.Kicked.AddRange(gone
                    .Where(row => row.State == CallStates.Joined)
                    .Select(row => (call.Id, row.UserGuid)));
                // 没有要走的人也过一遍：只剩一个人的要结束。
                await RemoveLegsAsync(
                    connection, call, gone.Select(row => row.UserGuid).ToList(), now, effects, cancellationToken, timedOut: true);
            }

            await transaction.CommitAsync(cancellationToken);
        }

        await FlushAsync(effects);
    }

    /// <summary>
    /// 每五秒问一次 LiveKit 谁还连着：App 闪退、手机没电时不会有人来说「我走了」，断开超过 30 秒就当他走了。
    /// LiveKit 这时连不上就什么都不改，等下一轮；真坏了的话，手机那边也连不上，会自己挂断。
    /// </summary>
    public async Task ReconcileAsync(CancellationToken cancellationToken)
    {
        List<CallRow> calls;
        await using (var connection = await dataSource.OpenConnectionAsync(cancellationToken))
        {
            calls = await LoadActiveAsync(connection, cancellationToken);
        }

        foreach (var call in calls)
        {
            IReadOnlyList<string> connected;
            try
            {
                // 问 LiveKit 时不占数据库连接，也不占锁。
                connected = await media.GetConnectedAsync(call.Id, cancellationToken);
            }
            catch (CallMediaException ex)
            {
                logger.LogWarning("问不到谁还在通话里，下一轮再问：{Reason}", ex.Message);
                continue;
            }

            var now = timeProvider.GetUtcNow();
            var effects = new Effects();
            await using (var connection = await dataSource.OpenConnectionAsync(cancellationToken))
            {
                await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
                await LockAsync(connection, cancellationToken);
                await connection.ExecuteAsync(
                    "UPDATE call_participant SET last_seen_at = $3 WHERE call_id = $1 AND state = 'joined' AND user_guid = ANY ($2)",
                    [call.Id, connected.ToArray(), now],
                    cancellationToken);
                if (await LoadAsync(connection, call.Id, cancellationToken) is { EndedAt: null } current)
                {
                    // 请出去的人手里的进房令牌还能用几分钟，又连回来的再请一次。
                    effects.Kicked.AddRange(connected
                        .Where(guid => !current.Legs.Any(row => row.UserGuid == guid && row.State == CallStates.Joined))
                        .Select(guid => (call.Id, guid)));
                    var lost = current.Legs
                        .Where(row => row.State == CallStates.Joined && now - row.LastSeenAt >= ReconnectFor)
                        .Select(row => row.UserGuid)
                        .ToList();
                    if (lost.Count > 0)
                    {
                        await RemoveLegsAsync(connection, current, lost, now, effects, cancellationToken);
                    }
                }

                await transaction.CommitAsync(cancellationToken);
            }

            await FlushAsync(effects);
        }
    }

    /// <summary>每分钟把在通话里的人向主后台核对一遍（本地记录 5 分钟内的不问）：通话中停用账号、收回权限也要生效。</summary>
    public async Task RefreshParticipantsAsync(CancellationToken cancellationToken)
    {
        List<CallRow> calls;
        await using (var connection = await dataSource.OpenConnectionAsync(cancellationToken))
        {
            calls = await LoadActiveAsync(connection, cancellationToken);
        }

        foreach (var userGuid in calls.SelectMany(call => call.Legs).Where(row => row.IsActive).Select(row => row.UserGuid))
        {
            await users.GetActiveUserAsync(userGuid, cancellationToken);
        }
    }

    /// <summary>过了保留期的通话记录和很久没登记过的手机。返回删掉的行数。</summary>
    public async Task<int> DeleteOldRecordsAsync(CancellationToken cancellationToken)
    {
        var now = timeProvider.GetUtcNow();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        return await connection.ExecuteAsync("DELETE FROM call WHERE ended_at < $1", [now - RecordRetention], cancellationToken)
            + await connection.ExecuteAsync("DELETE FROM call_device WHERE updated_at < $1", [now - DeviceRetention], cancellationToken);
    }

    // ------------------------------------------------------------------ 内部：改状态（都要先占锁）

    private sealed record LegRow(
        string UserGuid, string DisplayName, string State, string? InvitedBy, DateTimeOffset? RingUntil, string? DeviceId,
        DateTimeOffset? LastSeenAt)
    {
        public bool IsActive => State is CallStates.Ringing or CallStates.Joined;
    }

    private sealed record CallRow(
        Guid Id, Guid ConversationId, string ConversationName, string Kind, string StartedBy, DateTimeOffset StartedAt,
        DateTimeOffset? AnsweredAt, DateTimeOffset? EndedAt, string? EndReason, bool IsDirect, List<LegRow> Legs)
    {
        public int ActiveCount => Legs.Count(row => row.IsActive);

        public string NameOf(string? userGuid) => Legs.FirstOrDefault(row => row.UserGuid == userGuid)?.DisplayName ?? "";
    }

    private sealed record Target(string UserGuid, string DisplayName, string State);

    private sealed record RingTarget(string UserGuid, string DeviceId, CallPushTarget? Push);

    /// <summary>事务提交以后才能做的事：通知手机、叫醒、请出 LiveKit、发未接推送。</summary>
    private sealed class Effects
    {
        public HashSet<Guid> Changed { get; } = [];

        public List<(Guid CallId, string UserGuid)> Ringing { get; } = [];

        public List<(Guid CallId, string UserGuid)> Kicked { get; } = [];

        public List<(Guid CallId, string UserGuid)> Missed { get; } = [];

        public HashSet<Guid> Ended { get; } = [];
    }

    private static Task LockAsync(NpgsqlConnection connection, CancellationToken cancellationToken) =>
        connection.ExecuteAsync("SELECT pg_advisory_xact_lock($1)", [CallLockKey], cancellationToken);

    /// <summary>叫人。占线的只记一条未接，不响。</summary>
    private static async Task InviteAsync(
        NpgsqlConnection connection, Guid callId, string inviterGuid, IReadOnlyList<Target> ringing, IReadOnlyList<Target> busy,
        DateTimeOffset now, Effects effects, CancellationToken cancellationToken)
    {
        await connection.ExecuteAsync(
            """
            INSERT INTO call_participant (call_id, user_guid, state, invited_by, invited_at, ring_until)
            SELECT $1, guid, state, $4, $5, CASE WHEN state = 'ringing' THEN $6::timestamptz END
            FROM unnest($2::text[], $3::text[]) AS t (guid, state)
            ON CONFLICT (call_id, user_guid) DO UPDATE SET
                state = excluded.state, invited_by = excluded.invited_by, ring_until = excluded.ring_until
            """,
            [
                callId, ringing.Concat(busy).Select(target => target.UserGuid).ToArray(),
                ringing.Select(_ => CallStates.Ringing).Concat(busy.Select(_ => CallStates.Busy)).ToArray(), inviterGuid, now,
                now + RingFor,
            ],
            cancellationToken);
        effects.Changed.Add(callId);
        effects.Ringing.AddRange(ringing.Select(target => (callId, target.UserGuid)));
        effects.Missed.AddRange(busy.Select(target => (callId, target.UserGuid)));
    }

    /// <summary>让这几个人离开，然后看这通电话是不是该结束了。</summary>
    /// <param name="timedOut">还响着的算没接到；不是的话算他自己拒接。</param>
    private static async Task RemoveLegsAsync(
        NpgsqlConnection connection, CallRow call, IReadOnlyCollection<string> userGuids, DateTimeOffset now, Effects effects,
        CancellationToken cancellationToken, bool timedOut = false)
    {
        var leaving = call.Legs.Where(row => row.IsActive && userGuids.Contains(row.UserGuid)).ToList();
        if (leaving.Count > 0)
        {
            string NextState(LegRow row) => row.State == CallStates.Joined
                ? CallStates.Left
                : timedOut ? CallStates.Missed : CallStates.Declined;
            await connection.ExecuteAsync(
                """
                UPDATE call_participant p SET state = t.state, left_at = $4, ring_until = NULL
                FROM unnest($2::text[], $3::text[]) AS t (guid, state) WHERE p.call_id = $1 AND p.user_guid = t.guid
                """,
                [call.Id, leaving.Select(row => row.UserGuid).ToArray(), leaving.Select(NextState).ToArray(), now],
                cancellationToken);
            effects.Changed.Add(call.Id);
            effects.Missed.AddRange(leaving
                .Where(row => NextState(row) == CallStates.Missed)
                .Select(row => (call.Id, row.UserGuid)));
            call = call with
            {
                Legs = call.Legs.Select(row => leaving.Contains(row) ? row with { State = NextState(row), RingUntil = null } : row).ToList(),
            };
        }

        var joined = call.Legs.Count(row => row.State == CallStates.Joined);
        var ringing = call.Legs.Count(row => row.State == CallStates.Ringing);
        if (joined == 0 || (joined == 1 && ringing == 0))
        {
            await EndAsync(connection, call, ReasonOf(call, joined), now, effects, cancellationToken);
        }
    }

    private static string ReasonOf(CallRow call, int joined)
    {
        if (call.AnsweredAt != null)
        {
            return CallEndReasons.Completed;
        }

        if (joined == 0)
        {
            return CallEndReasons.Cancelled;
        }

        var states = call.Legs.Where(row => row.UserGuid != call.StartedBy).Select(row => row.State).ToHashSet();
        return states.Contains(CallStates.Missed)
            ? CallEndReasons.NoAnswer
            : states.Contains(CallStates.Declined) ? CallEndReasons.Declined : CallEndReasons.NoAnswer;
    }

    private static async Task EndAsync(
        NpgsqlConnection connection, CallRow call, string reason, DateTimeOffset now, Effects effects, CancellationToken cancellationToken)
    {
        await connection.ExecuteAsync(
            """
            UPDATE call_participant
            SET state = CASE state WHEN 'ringing' THEN 'missed' ELSE 'left' END, left_at = $2, ring_until = NULL
            WHERE call_id = $1 AND state IN ('ringing', 'joined')
            """,
            [call.Id, now],
            cancellationToken);
        await connection.ExecuteAsync(
            "UPDATE call SET ended_at = $2, end_reason = $3 WHERE id = $1 AND ended_at IS NULL", [call.Id, now, reason], cancellationToken);
        effects.Changed.Add(call.Id);
        effects.Ended.Add(call.Id);
        effects.Missed.AddRange(call.Legs
            .Where(row => row.State == CallStates.Ringing)
            .Select(row => (call.Id, row.UserGuid)));
    }

    /// <summary>
    /// 这个人还挂在别的通话里。是同一台手机的，说明 App 闪退或被系统清掉后重新打开了，先替他挂掉那一通；
    /// 在别的手机上，或者别人正在打给他，就不能再打。
    /// </summary>
    private static async Task LeaveStaleLegAsync(
        NpgsqlConnection connection, string userGuid, string deviceId, DateTimeOffset now, Effects effects,
        CancellationToken cancellationToken)
    {
        if (await FindActiveCallAsync(connection, userGuid, cancellationToken) is not { } callId
            || await LoadAsync(connection, callId, cancellationToken) is not { } call)
        {
            return;
        }

        var mine = call.Legs.Single(row => row.UserGuid == userGuid);
        if (mine.State == CallStates.Ringing || mine.DeviceId != deviceId)
        {
            throw ChatException.Conflict(
                ChatErrorCodes.CallAlreadyInCall, mine.State == CallStates.Ringing ? "有人正在打给你" : "你正在另一台手机上通话");
        }

        await RemoveLegsAsync(connection, call, [userGuid], now, effects, cancellationToken);
    }

    // ------------------------------------------------------------------ 内部：提交以后

    /// <summary>已经提交了，不跟着请求取消：打电话的人这时断网，对方也要照样响、照样停。</summary>
    private async Task FlushAsync(Effects effects)
    {
        if (effects.Changed.Count + effects.Ringing.Count + effects.Missed.Count + effects.Kicked.Count == 0)
        {
            return;
        }

        await using (var connection = await dataSource.OpenConnectionAsync(CancellationToken.None))
        {
            var calls = new Dictionary<Guid, CallRow>();
            foreach (var callId in effects.Changed
                .Concat(effects.Ringing.Select(item => item.CallId)).Concat(effects.Missed.Select(item => item.CallId)).Distinct())
            {
                if (await LoadAsync(connection, callId, CancellationToken.None) is { } call)
                {
                    calls[callId] = call;
                }
            }

            foreach (var callId in effects.Changed.Where(calls.ContainsKey))
            {
                // 拒接、没接到的人也发：他的其他手机要停下来，通话记录要刷新。
                realtime.Publish(
                    calls[callId].Legs.Select(row => row.UserGuid).ToList(), ChatEvents.CallChanged, ToDto(calls[callId]));
            }

            foreach (var group in effects.Ringing.GroupBy(item => item.CallId).Where(group => calls.ContainsKey(group.Key)))
            {
                await RingAsync(connection, calls[group.Key], group.Select(item => item.UserGuid).ToArray());
            }

            foreach (var (callId, userGuid) in effects.Missed.Where(item => calls.ContainsKey(item.CallId)))
            {
                PushMissed(calls[callId], userGuid);
            }
        }

        // 一台服务器连不上不能影响上面的通知，所以放最后。
        foreach (var callId in effects.Ended)
        {
            _ = RunMediaAsync("关闭房间", () => media.DeleteRoomAsync(callId, CancellationToken.None));
        }

        foreach (var (callId, userGuid) in effects.Kicked.Where(item => !effects.Ended.Contains(item.CallId)))
        {
            _ = RunMediaAsync("请出通话", () => media.RemoveAsync(callId, userGuid, CancellationToken.None));
        }
    }

    /// <summary>让这几个人的手机响。三条路都走，手机按通话编号去重：开着 App 的走实时通道，锁屏的靠推送，PDA 靠挂着的连接。</summary>
    private async Task RingAsync(NpgsqlConnection connection, CallRow call, string[] userGuids)
    {
        var dto = ToDto(call);
        var devices = await GetRingTargetsAsync(connection, userGuids, CancellationToken.None);
        foreach (var userGuid in userGuids)
        {
            var ticket = TicketOf(call.Id, userGuid);
            realtime.Publish([userGuid], ChatEvents.CallIncoming, new CallInvite(dto, ticket));
            waiters.Wake(userGuid);

            var mine = call.Legs.Single(row => row.UserGuid == userGuid);
            // 只写现在还在的人，和后面的总人数对得上；没打通、已经走了的不算。
            var others = call.Legs.Where(row => row.IsActive && row.UserGuid != userGuid && row.UserGuid != mine.InvitedBy).ToList();
            wake.Ring(
                devices.Where(device => device.UserGuid == userGuid && device.Push != null).Select(device => device.Push!).ToList(),
                new CallPush(
                    call.Id, ticket, call.Kind, mine.InvitedBy ?? call.StartedBy, call.NameOf(mine.InvitedBy ?? call.StartedBy),
                    call.ConversationName, others.Select(row => row.DisplayName).Take(3).ToList(), call.Legs.Count(row => row.IsActive),
                    mine.RingUntil ?? timeProvider.GetUtcNow() + RingFor));
        }
    }

    /// <summary>未接的普通推送，走主后台。开着免打扰也发：这是只打给他一个人的，不是群消息。</summary>
    private void PushMissed(CallRow call, string userGuid)
    {
        var mine = call.Legs.Single(row => row.UserGuid == userGuid);
        var caller = call.NameOf(mine.InvitedBy ?? call.StartedBy);
        var others = call.Legs
            .Where(row => row.UserGuid != userGuid && row.UserGuid != (mine.InvitedBy ?? call.StartedBy))
            .Select(row => row.DisplayName).ToList();
        pushQueue.EnqueueCustom(
            call.ConversationId, mine.InvitedBy ?? call.StartedBy,
            call.EndedAt == null
                ? $"{caller} 叫你{(others.Count > 0 ? $"和 {string.Join("、", others.Take(3))}{(others.Count > 3 ? " 等人" : "")} " : "")}一起通话。还没结束，点开可以加入。"
                : call.IsDirect ? caller : $"{caller} · {call.ConversationName}",
            [userGuid],
            ignoreMuted: true,
            $"call:{call.Id:N}:{userGuid}",
            call.Kind == CallKinds.Video ? "未接视频通话" : "未接语音通话",
            new Dictionary<string, string> { ["missedCallId"] = call.Id.ToString() });
    }

    private async Task RunMediaAsync(string what, Func<Task> action)
    {
        try
        {
            await action();
        }
        catch (Exception ex)
        {
            // 通话在我们这边已经结束，令牌也发不出新的了；房间空了 LiveKit 会自己清掉。
            logger.LogWarning("LiveKit {What}没成功：{Reason}", what, ex.Message);
        }
    }

    private async Task<CallJoined> BuildJoinedAsync(Guid callId, string userGuid, string displayName)
    {
        await using var connection = await dataSource.OpenConnectionAsync(CancellationToken.None);
        var call = await LoadAsync(connection, callId, CancellationToken.None) ?? throw Ended();
        return new CallJoined(
            ToDto(call), TicketOf(callId, userGuid), media.Url, media.CreateJoinToken(callId, userGuid, displayName));
    }

    // ------------------------------------------------------------------ 内部：查询

    private string TicketOf(Guid callId, string userGuid) => CallTicket.Create(_options.ApiSecret!, callId, userGuid);

    private CallDto ToDto(CallRow call) => new(
        call.Id, call.ConversationId, call.ConversationName, call.Kind, new PersonDto(call.StartedBy, call.NameOf(call.StartedBy)),
        call.StartedAt, call.AnsweredAt, call.StartedAt + MaxDuration, call.Legs.Max(row => row.RingUntil), call.EndedAt, call.EndReason,
        // 私聊里只有两个人，加不了别人；App 看到上限是 2 就不显示「加人」。
        call.IsDirect ? 2 : MaxParticipants,
        call.Legs.Select(row => new CallParticipant(
            row.UserGuid, row.DisplayName, row.State,
            row.InvitedBy == null ? null : new PersonDto(row.InvitedBy, call.NameOf(row.InvitedBy)))).ToList(),
        timeProvider.GetUtcNow());

    private static async Task<CallRow> RequireCallAsync(NpgsqlConnection connection, CallLeg leg, CancellationToken cancellationToken) =>
        await LoadAsync(connection, leg.CallId, cancellationToken) is { } call && call.Legs.Any(row => row.UserGuid == leg.UserGuid)
            ? call
            : throw Ended();

    private static async Task<CallRow?> LoadAsync(NpgsqlConnection connection, Guid callId, CancellationToken cancellationToken) =>
        (await QueryCallsAsync(connection, "c.id = $1", [callId], cancellationToken)).SingleOrDefault();

    private static Task<List<CallRow>> LoadActiveAsync(NpgsqlConnection connection, CancellationToken cancellationToken) =>
        QueryCallsAsync(connection, "c.ended_at IS NULL", [], cancellationToken);

    /// <param name="where">写死的条件，不拼用户输入。</param>
    private static async Task<List<CallRow>> QueryCallsAsync(
        NpgsqlConnection connection, string where, object?[] args, CancellationToken cancellationToken)
    {
        var rows = await connection.QueryAsync(
            $"""
            SELECT c.id, c.conversation_id, CASE WHEN conv.kind = 'direct' THEN '' ELSE conv.name END, c.kind, c.started_by, c.started_at,
                   c.answered_at, c.ended_at, c.end_reason,
                   p.user_guid, u.display_name, p.state, p.invited_by, p.ring_until, p.device_id, p.last_seen_at, conv.kind = 'direct'
            FROM call c
            JOIN conversation conv ON conv.id = c.conversation_id
            JOIN call_participant p ON p.call_id = c.id
            JOIN chat_user u ON u.user_guid = p.user_guid
            WHERE {where}
            ORDER BY c.started_at, c.id, (p.user_guid = c.started_by) DESC, p.invited_at, u.display_name, p.user_guid
            """,
            args,
            reader => new
            {
                Call = new CallRow(
                    reader.GetGuid(0), reader.GetGuid(1), reader.GetString(2), reader.GetString(3), reader.GetString(4),
                    reader.GetFieldValue<DateTimeOffset>(5), reader.GetNullable<DateTimeOffset>(6), reader.GetNullable<DateTimeOffset>(7),
                    reader.GetNullableString(8), reader.GetBoolean(16), []),
                Leg = new LegRow(
                    reader.GetString(9), reader.GetString(10), reader.GetString(11), reader.GetNullableString(12),
                    reader.GetNullable<DateTimeOffset>(13), reader.GetNullableString(14), reader.GetNullable<DateTimeOffset>(15)),
            },
            cancellationToken);
        return rows.GroupBy(row => row.Call.Id)
            .Select(group => group.First().Call with { Legs = group.Select(row => row.Leg).ToList() })
            .ToList();
    }

    private static async Task<Guid?> FindActiveCallAsync(
        NpgsqlConnection connection, string userGuid, CancellationToken cancellationToken)
    {
        var rows = await connection.QueryAsync(
            "SELECT call_id FROM call_participant WHERE user_guid = $1 AND state IN ('ringing', 'joined')", [userGuid],
            reader => reader.GetGuid(0), cancellationToken);
        return rows.Count == 0 ? null : rows[0];
    }

    /// <summary>这些人里还能参加的：在群里、群没解散、账号可用、有通话权限。</summary>
    private static async Task<HashSet<string>> QueryEligibleAsync(
        NpgsqlConnection connection, Guid conversationId, string[] userGuids, CancellationToken cancellationToken) =>
        (await connection.QueryAsync(
            """
            SELECT m.user_guid
            FROM conversation_member m
            JOIN conversation c ON c.id = m.conversation_id AND c.dissolved_at IS NULL
            JOIN chat_user u ON u.user_guid = m.user_guid AND u.is_enabled AND u.can_use AND u.can_call
            WHERE m.conversation_id = $1 AND m.left_at IS NULL AND m.user_guid = ANY ($2)
            """,
            [conversationId, userGuids], reader => reader.GetString(0), cancellationToken)).ToHashSet(StringComparer.Ordinal);

    private static async Task<bool> IsEligibleAsync(
        NpgsqlConnection connection, Guid conversationId, string userGuid, CancellationToken cancellationToken) =>
        (await QueryEligibleAsync(connection, conversationId, [userGuid], cancellationToken)).Count > 0;

    /// <param name="userGuids">只查这几个人；空 = 群里所有人。</param>
    private static Task<List<Target>> QueryTargetsAsync(
        NpgsqlConnection connection, Guid conversationId, string[]? userGuids, CancellationToken cancellationToken) =>
        connection.QueryAsync(
            """
            SELECT u.user_guid, u.display_name, u.can_call,
                   EXISTS (SELECT 1 FROM call_device d WHERE d.user_guid = u.user_guid),
                   EXISTS (SELECT 1 FROM call_participant p WHERE p.user_guid = u.user_guid AND p.state IN ('ringing', 'joined'))
            FROM conversation_member m JOIN chat_user u ON u.user_guid = m.user_guid
            WHERE m.conversation_id = $1 AND m.left_at IS NULL AND u.is_enabled AND u.can_use
              AND ($2::text[] IS NULL OR u.user_guid = ANY ($2))
            ORDER BY u.display_name, u.user_guid
            """,
            [conversationId, userGuids],
            reader => new Target(
                reader.GetString(0), reader.GetString(1),
                !reader.GetBoolean(2)
                    ? CallPersonStates.NoPermission
                    : !reader.GetBoolean(3)
                        ? CallPersonStates.Outdated
                        : reader.GetBoolean(4) ? CallPersonStates.InCall : CallPersonStates.Available),
            cancellationToken);

    private static async Task<List<Target>> RequireMembersAsync(
        NpgsqlConnection connection, Guid conversationId, string[] userGuids, CancellationToken cancellationToken)
    {
        var targets = await QueryTargetsAsync(connection, conversationId, userGuids, cancellationToken);
        return targets.Count == userGuids.Length
            ? targets
            : throw ChatException.Invalid("只能打给同一个群里的人，请刷新后再试");
    }

    private static Task<List<RingTarget>> GetRingTargetsAsync(
        NpgsqlConnection connection, string[] userGuids, CancellationToken cancellationToken) =>
        connection.QueryAsync(
            "SELECT user_guid, device_id, push_kind, push_token, push_sandbox FROM call_device WHERE user_guid = ANY ($1)",
            [userGuids],
            reader => new RingTarget(
                reader.GetString(0), reader.GetString(1),
                reader.IsDBNull(2) ? null : new CallPushTarget(reader.GetString(2), reader.GetString(3), reader.GetBoolean(4))),
            cancellationToken);

    private static async Task RequireCallableConversationAsync(
        NpgsqlConnection connection, Guid conversationId, ChatUser user, CancellationToken cancellationToken)
    {
        var access = await ConversationAccess.LoadAsync(connection, conversationId, user, lockRow: false, cancellationToken);
        access.RequireMember();
        if (access.Kind == ConversationKinds.Announcement)
        {
            throw ChatException.Forbidden("公司公告群里不能打电话");
        }

        // 私聊里发不了消息的人也打不了电话：对方停用、没开通群聊、有一边关掉了接收。
        if (access.Direct?.Block is { } block)
        {
            throw ChatException.Forbidden(DirectState.Describe(block));
        }
    }

    // ------------------------------------------------------------------ 内部：检查和报错

    private void RequireCanCall(ChatUser user)
    {
        if (!IsEnabled)
        {
            throw Unavailable();
        }

        if (!user.CanCall)
        {
            throw ChatException.Forbidden("你没有通话权限");
        }
    }

    private void RequireRingPermit(string userGuid)
    {
        using var lease = _ringLimiter.AttemptAcquire(userGuid);
        if (!lease.IsAcquired)
        {
            throw new ChatException(StatusCodes.Status429TooManyRequests, ChatErrorCodes.TooManyRequests, "打得太频繁了，请稍等一分钟");
        }
    }

    private static string[] RequireTargets(IReadOnlyList<string>? userGuids, string self, int max)
    {
        var targets = ChatInput.UserGuids(userGuids, max).Where(guid => guid != self).ToArray();
        return targets.Length > 0 ? targets : throw ChatException.Invalid("请选择要打给谁");
    }

    private static ChatException RefusalOf(Target target, bool isSingle) => target.State switch
    {
        CallPersonStates.InCall => ChatException.Conflict(
            ChatErrorCodes.CallTargetBusy, isSingle ? "对方正在通话" : "他们都在通话，或者现在打不通"),
        CallPersonStates.Outdated => ChatException.Conflict(
            ChatErrorCodes.CallTargetOutdated, isSingle ? "对方的 App 需要更新" : "他们的 App 需要更新，或者没有通话权限"),
        _ => ChatException.Conflict(ChatErrorCodes.CallTargetNotAllowed, isSingle ? "对方没有通话权限" : "他们没有通话权限，或者 App 需要更新"),
    };

    private static ChatException Unavailable() =>
        new(StatusCodes.Status503ServiceUnavailable, ChatErrorCodes.CallUnavailable, "通话暂时不能用，请稍后再试");

    private static ChatException Ended() => ChatException.Conflict(ChatErrorCodes.CallEnded, "通话已结束");

    private static ChatException Full() => ChatException.Conflict(ChatErrorCodes.CallFull, "人数已满");

    private static byte[] Hash(string token) => SHA256.HashData(Encoding.UTF8.GetBytes(token));
}
