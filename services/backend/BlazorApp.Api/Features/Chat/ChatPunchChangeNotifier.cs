using System.Net.Http.Json;
using System.Threading.Channels;
using Microsoft.Extensions.Options;

namespace BlazorApp.Api.Features.Chat;

/// <summary>群聊服务的地址和共享密钥（配置节 ChatService）。两项都配了才发通知，默认不发。</summary>
public sealed class ChatServiceOptions
{
    public const string SectionName = "ChatService";

    /// <summary>群聊服务的内网地址，例如 http://10.0.0.5:5005。</summary>
    public string? BaseUrl { get; set; }

    /// <summary>主后台调群聊服务时带的共享密钥，放在请求头 X-Chat-Internal-Key。</summary>
    public string? InternalKey { get; set; }

    /// <summary>
    /// 打卡后往门店群发卡片。默认关：旧版员工 App 不认识这种消息，会显示成「请更新 App」，要等 App 更新发出去以后再打开。
    /// </summary>
    public bool PunchCardsEnabled { get; set; }

    /// <summary>
    /// 把已发布的排班同步到门店群顶上那一行。默认关：要等群聊服务和员工 App 都更新了再开。
    /// 关掉以后不用别的操作：群聊服务 3 小时收不到对账，那一行自己就不显示了。
    /// </summary>
    public bool RosterPinEnabled { get; set; }

    /// <summary>只给这几家店同步排班，分店代码用逗号隔开；留空 = 所有分店。先开一家店试的时候用。</summary>
    public string? RosterPinStoreCodes { get; set; }

    internal bool IsConfigured => !string.IsNullOrWhiteSpace(BaseUrl) && !string.IsNullOrWhiteSpace(InternalKey);
}

/// <summary>
/// 打卡记录变了，告诉群聊服务去重新查这个人是否在班。只传账号编号、不传状态，所以重复、乱序都不会出错。
/// 必须在打卡事务提交之后调用：群聊服务收到后会立刻回来查，提前通知会查到旧结果。
/// </summary>
public interface IChatPunchChangeNotifier
{
    /// <summary>只放进内存队列，立即返回，永远不抛异常、不影响打卡。</summary>
    void NotifyPunchChanged(string? userGuid);
}

/// <summary>
/// 队列加后台发送。发不出去只记日志、不重试：群聊服务每分钟会把开着对讲的人全部重查一遍，漏一条最多晚一两分钟。
/// </summary>
internal sealed class ChatPunchChangeNotifier(
    IHttpClientFactory httpClientFactory,
    IOptionsMonitor<ChatServiceOptions> options,
    ILogger<ChatPunchChangeNotifier> logger
) : BackgroundService, IChatPunchChangeNotifier
{
    internal const string HttpClientName = "chat-service";
    internal const string InternalKeyHeader = "X-Chat-Internal-Key";
    private const int QueueCapacity = 1000;

    // 群聊服务长时间不通时丢最旧的，不让队列无限增长。
    private readonly Channel<string> _queue = Channel.CreateBounded<string>(
        new BoundedChannelOptions(QueueCapacity) { FullMode = BoundedChannelFullMode.DropOldest, SingleReader = true }
    );

    public void NotifyPunchChanged(string? userGuid)
    {
        if (!string.IsNullOrWhiteSpace(userGuid) && options.CurrentValue.IsConfigured)
        {
            _queue.Writer.TryWrite(userGuid.Trim());
        }
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try
        {
            await foreach (var userGuid in _queue.Reader.ReadAllAsync(stoppingToken))
            {
                await SendAsync(userGuid, stoppingToken);
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // 进程正在退出；没发完的由群聊服务每分钟的重查兜住。
        }
    }

    internal async Task SendAsync(string userGuid, CancellationToken cancellationToken)
    {
        var current = options.CurrentValue;
        if (!current.IsConfigured)
        {
            return;
        }

        try
        {
            using var request = new HttpRequestMessage(
                HttpMethod.Post,
                $"{current.BaseUrl!.Trim().TrimEnd('/')}/internal/on-shift-changed"
            )
            {
                Content = JsonContent.Create(new { userGuid }),
            };
            request.Headers.TryAddWithoutValidation(InternalKeyHeader, current.InternalKey!.Trim());
            using var response = await httpClientFactory.CreateClient(HttpClientName).SendAsync(request, cancellationToken);
            if (!response.IsSuccessStatusCode)
            {
                logger.LogWarning(
                    "打卡变化没通知到群聊服务: User={UserGuid}, Status={StatusCode}",
                    userGuid,
                    (int)response.StatusCode);
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            // 只记异常类型：异常内容会带内网地址。
            logger.LogWarning("打卡变化没通知到群聊服务: User={UserGuid}, Error={ErrorType}", userGuid, ex.GetType().Name);
        }
    }
}
