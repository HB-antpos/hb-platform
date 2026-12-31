using System.Globalization;
using BlazorApp.Api.Data;
using BlazorApp.Api.Features.Notifications;
using BlazorApp.Api.Services.StoreCash;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Services.React
{
    internal enum SeasonalCardTaskNoticeKind
    {
        New,
        Reminder,
    }

    /// <summary>一次通知的结果；FailedStoreCodes = 至少有一位店长没通知成功的分店。</summary>
    internal sealed record SeasonalCardTaskNotifyOutcome(
        int NotifiedUserCount,
        int FailedUserCount,
        IReadOnlyCollection<string> FailedStoreCodes,
        IReadOnlyList<SeasonalCardTaskStoreState> StoresWithoutManager
    );

    /// <summary>
    /// 贺卡填报任务的通知：新任务、手动催办、截止前自动提醒。
    /// - 发给没填完的店的店长，一人管几家店合并成一条；正文用英文，只含节日、分店名和截止日期；
    /// - 必须在业务事务提交之后调用；单个人发送失败只记日志，不影响任务，也不影响其他人；
    /// - 防重复靠通知平台的幂等键。
    /// </summary>
    public sealed class SeasonalCardTaskNotifier
    {
        /// <summary>自动提醒：截止前 3 天、前 1 天，门店本地上午 10 点。</summary>
        internal static readonly int[] AutoReminderDaysBefore = [3, 1];
        internal static readonly TimeOnly AutoReminderLocalTime = new(10, 0);

        private const string Creator = "system:seasonal-card-task";

        private readonly ISqlSugarClient _db;
        private readonly INotificationPublisher _publisher;
        private readonly ILogger<SeasonalCardTaskNotifier> _logger;
        private readonly TimeProvider _timeProvider;

        public SeasonalCardTaskNotifier(
            SqlSugarContext context,
            INotificationPublisher publisher,
            ILogger<SeasonalCardTaskNotifier> logger,
            TimeProvider? timeProvider = null
        )
        {
            _db = context.Db;
            _publisher = publisher;
            _logger = logger;
            _timeProvider = timeProvider ?? TimeProvider.System;
        }

        /// <summary>给这些分店的店长发通知。dedupeSuffix 区分「新任务 / 哪一次催办 / 哪一档自动提醒」。</summary>
        internal async Task<SeasonalCardTaskNotifyOutcome> NotifyAsync(
            SeasonalCardTaskState state,
            IReadOnlyCollection<SeasonalCardTaskStoreState> stores,
            SeasonalCardTaskNoticeKind kind,
            string dedupeSuffix,
            CancellationToken cancellationToken = default
        )
        {
            var storesByCode = stores.ToDictionary(item => item.Row.StoreCode, StringComparer.OrdinalIgnoreCase);
            var managers = await SeasonalCardTaskManagers.LoadAsync(_db, storesByCode.Keys);
            var covered = managers.Select(item => item.StoreCode).ToHashSet(StringComparer.OrdinalIgnoreCase);
            var failedStores = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var notified = 0;
            var failed = 0;
            foreach (var person in managers.GroupBy(item => item.UserGuid, StringComparer.OrdinalIgnoreCase))
            {
                cancellationToken.ThrowIfCancellationRequested();
                var mine = person
                    .Select(item => storesByCode[item.StoreCode])
                    .OrderBy(item => item.Row.StoreCode, StringComparer.OrdinalIgnoreCase)
                    .ToList();
                try
                {
                    var published = await _publisher.PublishAsync(
                        BuildRequest(state, mine, person.Key, kind, dedupeSuffix),
                        cancellationToken
                    );
                    if (!published.Deduplicated && published.RecipientCount > 0)
                    {
                        notified++;
                    }
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    failed++;
                    failedStores.UnionWith(mine.Select(item => item.Row.StoreCode));
                    _logger.LogWarning(ex, "贺卡任务通知发送失败，不影响任务: Task={TaskGuid}, User={UserGuid}",
                        state.Task.TaskGuid, person.Key);
                }
            }

            return new SeasonalCardTaskNotifyOutcome(
                notified,
                failed,
                failedStores,
                stores.Where(item => !covered.Contains(item.Row.StoreCode)).ToList()
            );
        }

        /// <summary>
        /// 后台任务定时调用：到了自动提醒的时刻，就给没填完的店发一次。返回提醒到的分店数。
        /// 过了 10 点才轮到（比如服务刚重启）当天内会补发；当天 10 点以后才发送、或已经催办过的店，这一档不再发。
        /// </summary>
        public async Task<int> RunAutoAsync(CancellationToken cancellationToken)
        {
            var now = _timeProvider.GetUtcNow();
            // 先按截止日期粗筛（前后各放宽一天，兼顾各店时区），平时没有临近截止的任务就不再往下查。
            var from = now.UtcDateTime.Date.AddDays(AutoReminderDaysBefore.Min() - 1);
            var to = now.UtcDateTime.Date.AddDays(AutoReminderDaysBefore.Max() + 1);
            var tasks = await _db.Queryable<SeasonalCardTask>()
                .Where(item => item.Status == SeasonalCardTaskStatuses.Active && item.DueDate >= from && item.DueDate <= to)
                .ToListAsync();
            var reminded = 0;
            foreach (var state in await SeasonalCardTaskState.LoadAsync(_db, tasks))
            {
                // 不同时区的店到 10 点的时刻不同，按时刻分组发；时刻写进幂等键，先到点的店不会顶掉后到点的店。
                var dueGroups = state.Stores
                    .Where(item => item.IsActiveStore && !item.IsCompleted)
                    .Select(item => (Store: item, Instant: ResolveAutoInstant(item.Store, state.DueDate, now)))
                    .Where(item => item.Instant != null
                        && item.Store.Row.AddedAtUtc < item.Instant
                        && (item.Store.Row.LastRemindedAtUtc == null || item.Store.Row.LastRemindedAtUtc < item.Instant))
                    .GroupBy(item => item.Instant!.Value, item => item.Store);
                foreach (var group in dueGroups)
                {
                    try
                    {
                        var stores = group.ToList();
                        var outcome = await NotifyAsync(
                            state,
                            stores,
                            SeasonalCardTaskNoticeKind.Reminder,
                            $"auto-{group.Key:yyyyMMddHHmm}",
                            cancellationToken
                        );
                        // 有人没发成功、或现在没有店长的店不记催办时间：下一轮再试，已经收到的人由幂等键挡住不会重发。
                        var done = stores
                            .Except(outcome.StoresWithoutManager)
                            .Where(item => !outcome.FailedStoreCodes.Contains(item.Row.StoreCode))
                            .Select(item => item.Row.StoreCode)
                            .ToList();
                        await MarkRemindedAsync(state.Task.TaskGuid, done, now.UtcDateTime);
                        reminded += done.Count;
                    }
                    catch (Exception ex) when (ex is not OperationCanceledException)
                    {
                        _logger.LogWarning(ex, "贺卡任务自动提醒失败，下一轮重试: Task={TaskGuid}", state.Task.TaskGuid);
                    }
                }
            }

            return reminded;
        }

        internal async Task MarkRemindedAsync(string taskGuid, IReadOnlyCollection<string> storeCodes, DateTime nowUtc)
        {
            if (storeCodes.Count == 0)
            {
                return;
            }

            var codes = storeCodes.ToList();
            await _db.Updateable<SeasonalCardTaskStore>()
                .SetColumns(item => item.LastRemindedAtUtc == nowUtc)
                .Where(item => item.TaskGuid == taskGuid && codes.Contains(item.StoreCode))
                .ExecuteCommandAsync();
        }

        /// <summary>这家店今天是不是自动提醒日、并且已经过了本地 10 点；是则返回那个 10 点对应的 UTC 时刻。</summary>
        internal static DateTime? ResolveAutoInstant(Store? store, DateOnly dueDate, DateTimeOffset utcNow)
        {
            var today = StoreCashClock.GetStoreToday(store, utcNow);
            if (!AutoReminderDaysBefore.Any(days => dueDate.AddDays(-days) == today))
            {
                return null;
            }

            var timeZone = StoreCashClock.FindTimeZone(StoreCashClock.ResolveTimeZoneId(store));
            var instant = TimeZoneInfo.ConvertTimeToUtc(today.ToDateTime(AutoReminderLocalTime, DateTimeKind.Unspecified), timeZone);
            return utcNow.UtcDateTime >= instant ? instant : null;
        }

        internal static NotificationPublishRequest BuildRequest(
            SeasonalCardTaskState state,
            IReadOnlyList<SeasonalCardTaskStoreState> stores,
            string userGuid,
            SeasonalCardTaskNoticeKind kind,
            string dedupeSuffix
        )
        {
            var holiday = HolidayName(state.Task.CardType);
            var names = stores.Count <= 3
                ? string.Join(", ", stores.Select(item => item.StoreName))
                : $"{string.Join(", ", stores.Take(3).Select(item => item.StoreName))} and {stores.Count - 3} more";
            var due = state.DueDate.ToString("ddd d MMM", CultureInfo.InvariantCulture);
            var (title, body) = kind == SeasonalCardTaskNoticeKind.New
                ? ($"{holiday} card count: due {due}",
                    $"{names}: please count the leftover {holiday} {state.Task.SeasonYear} cards. Open Seasonal cards to start.")
                : ($"Reminder: {holiday} card count, due {due}",
                    $"{names}: the {holiday} {state.Task.SeasonYear} card count is not finished yet. Open Seasonal cards to finish it.");
            var data = new Dictionary<string, string>
            {
                ["taskGuid"] = state.Task.TaskGuid,
                ["cardType"] = ((int)state.Task.CardType).ToString(CultureInfo.InvariantCulture),
            };
            var onlyStore = stores.Count == 1 ? stores[0].Row.StoreCode : null;
            if (onlyStore != null)
            {
                data["storeCode"] = onlyStore;
            }

            return new NotificationPublishRequest
            {
                Type = AppNotificationTypes.SeasonalCardTask,
                Title = title.Length > 200 ? title[..200] : title,
                Body = body.Length > 1000 ? body[..1000] : body,
                Audience = NotificationAudience.ForUsers(userGuid),
                Data = data,
                StoreCode = onlyStore,
                DedupeKey = $"seasonal-card-task:{state.Task.TaskGuid}:{userGuid}:{dedupeSuffix}",
                // 窗口关了就不能再填，通知也随之过期（按悉尼零点）。
                ExpiresAtUtc = TimeZoneInfo.ConvertTimeToUtc(
                    StoreCashClock.ToColumn(state.ClosesOn.AddDays(1)),
                    StoreCashClock.FindTimeZone(StoreCashClock.ResolveTimeZoneId(null))
                ),
                CreatedBy = Creator,
            };
        }

        private static string HolidayName(SeasonalCardType cardType) => cardType switch
        {
            SeasonalCardType.Christmas => "Christmas",
            SeasonalCardType.ValentinesDay => "Valentine's Day",
            SeasonalCardType.MothersDay => "Mother's Day",
            SeasonalCardType.Easter => "Easter",
            SeasonalCardType.FathersDay => "Father's Day",
            _ => "Seasonal",
        };
    }
}
