using System.Collections.Concurrent;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;

namespace Hbpos.Client.Wpf.Services;

/// <summary>
/// 创建带「建连超时」的 SocketsHttpHandler。
/// 为什么不用 SocketsHttpHandler.ConnectTimeout：实测（线路黑洞：SYN 被丢弃）它超时后抛的是
/// TaskCanceledException（内含 TimeoutException），与 HttpClient.Timeout 触发的异常类型完全相同，
/// 无法区分「建连超时」和「整个请求超时」，入口故障转移就无从判断。
/// 这里自己接管建连：超时时主动抛 SocketException(TimedOut)，SocketsHttpHandler 会把它包装成
/// HttpRequestException(ConnectionError)，故障转移处理器据此稳定识别「连接阶段失败」。
/// </summary>
internal static class ApiHttpHandlerFactory
{
    // 保活探测的节奏：连接静默 30 秒后开始问对端还在不在，每 10 秒问一次，连续 3 次没有回应就判定连接已断（约一分钟）。
    internal const int KeepAliveTimeSeconds = 30;
    internal const int KeepAliveIntervalSeconds = 10;
    internal const int KeepAliveRetryCount = 3;

    private static readonly ConcurrentDictionary<SocketOptionName, byte> UnsupportedKeepAliveOptions = new();

    /// <param name="connectTimeout">建连超时。</param>
    /// <param name="detectBrokenConnections">
    /// 是否让操作系统用保活探测发现「已经断掉却没人通知」的连接。只给请求本身不设超时的客户端（目录同步）打开，
    /// 其它客户端各有自己的请求超时，连接行为保持原样。
    /// </param>
    public static SocketsHttpHandler Create(TimeSpan connectTimeout, bool detectBrokenConnections = false)
    {
        return new SocketsHttpHandler
        {
            // 与 HttpClientFactory 默认处理器保持一致：不使用 Cookie 容器。
            UseCookies = false,
            ConnectCallback = (context, cancellationToken) =>
                ConnectAsync(context.DnsEndPoint, connectTimeout, detectBrokenConnections, cancellationToken)
        };
    }

    internal static async ValueTask<Stream> ConnectAsync(
        DnsEndPoint endPoint,
        TimeSpan connectTimeout,
        bool detectBrokenConnections,
        CancellationToken cancellationToken)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(connectTimeout);

        // 与 SocketsHttpHandler 默认建连方式一致：关闭 Nagle，按 DnsEndPoint 解析并依次尝试各个地址
        // （域名解析的耗时也计入建连超时）。
        var socket = new Socket(SocketType.Stream, ProtocolType.Tcp) { NoDelay = true };
        try
        {
            await socket.ConnectAsync(endPoint, timeout.Token).ConfigureAwait(false);
            if (detectBrokenConnections)
            {
                // 连上之后再设：按域名逐个地址尝试时，底层连接可能被换过，提前设的选项不一定还在。
                EnableKeepAliveProbes(socket);
            }

            return new NetworkStream(socket, ownsSocket: true);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            // 不是调用方取消，而是我们的建连超时到了。
            socket.Dispose();
            throw new SocketException((int)SocketError.TimedOut);
        }
        catch
        {
            socket.Dispose();
            throw;
        }
    }

    /// <summary>
    /// 让操作系统定时探测连接的另一头还在不在。
    /// 要防的情况：请求已经发出、正在等回应时，网络在半路断掉，而两头都没有收到断开的通知。
    /// 这时本机没有数据要发，也就永远发现不了对端已经不在，等回应的读取会一直等下去。
    /// 打开保活后，系统在连接静默时主动发探测包，连续几次没有回应就把连接判为已断，等着的读取随即报错返回。
    /// </summary>
    private static void EnableKeepAliveProbes(Socket socket)
    {
        // 每一项单独设置：老系统可能不支持其中某一项（那一项就沿用系统默认值），
        // 任何一项设不上都不能让这次连接失败——没有探测只是回到原来的行为，连不上才是真的坏事。
        TrySetKeepAliveOption(socket, SocketOptionLevel.Socket, SocketOptionName.KeepAlive, 1);
        TrySetKeepAliveOption(socket, SocketOptionLevel.Tcp, SocketOptionName.TcpKeepAliveTime, KeepAliveTimeSeconds);
        TrySetKeepAliveOption(socket, SocketOptionLevel.Tcp, SocketOptionName.TcpKeepAliveInterval, KeepAliveIntervalSeconds);
        TrySetKeepAliveOption(socket, SocketOptionLevel.Tcp, SocketOptionName.TcpKeepAliveRetryCount, KeepAliveRetryCount);
    }

    private static void TrySetKeepAliveOption(Socket socket, SocketOptionLevel level, SocketOptionName name, int value)
    {
        try
        {
            socket.SetSocketOption(level, name, value);
        }
        catch (Exception ex) when (ex is SocketException or PlatformNotSupportedException or NotSupportedException)
        {
            // 同一项每个进程只记一次：够在日志里确认某台机器上探测有没有生效，又不会每建一条连接就刷一条。
            if (UnsupportedKeepAliveOptions.TryAdd(name, 0))
            {
                ConsoleLog.Write(
                    "ApiEndpoint",
                    $"connection keep-alive option not applied option={name} error={ex.GetType().Name}: {ex.Message}");
            }
        }
    }
}
