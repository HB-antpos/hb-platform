using Hbpos.Client.Wpf;
using Hbpos.Client.Wpf.Services;
using Hbpos.Contracts.Linkly;
using Microsoft.Extensions.DependencyInjection;
using System.Net;
using System.Net.Sockets;
using System.Text;

namespace Hbpos.Client.Tests;

public sealed class ServiceRegistrationTimeoutTests
{
    [Fact]
    public void AddHbposClientServices_configures_catalog_http_client_without_hidden_timeout()
    {
        var services = new ServiceCollection();
        services.AddHbposClientServices(new AppStartupOptions([], PreviewMode: true, InitialScreen: null, InitialCulture: null));

        using var provider = services.BuildServiceProvider();
        var factory = provider.GetRequiredService<IHttpClientFactory>();

        Assert.Equal(Timeout.InfiniteTimeSpan, factory.CreateClient(nameof(ICatalogApiClient)).Timeout);
    }

    [Theory]
    [InlineData(nameof(ICatalogApiClient), true)]
    [InlineData(nameof(IOrderSyncApiClient), false)]
    public async Task AddHbposClientServices_detects_broken_connections_only_for_the_catalog_client(
        string clientName,
        bool expectsDetection)
    {
        var services = new ServiceCollection();
        services.AddHbposClientServices(new AppStartupOptions([], PreviewMode: true, InitialScreen: null, InitialCulture: null));
        using var provider = services.BuildServiceProvider();

        // 顺着处理器链走到最底下真正建连接的那一个，记下它建出来的连接有没有打开保活探测。
        var handler = provider.GetRequiredService<IHttpMessageHandlerFactory>().CreateHandler(clientName);
        while (handler is DelegatingHandler delegating)
        {
            handler = delegating.InnerHandler!;
        }

        var connectionHandler = Assert.IsType<SocketsHttpHandler>(handler);
        var openConnection = connectionHandler.ConnectCallback!;
        bool? keepAliveOn = null;
        connectionHandler.ConnectCallback = async (context, cancellationToken) =>
        {
            var stream = await openConnection(context, cancellationToken);
            keepAliveOn = ApiHttpHandlerFactoryTests.IsKeepAliveOn(((NetworkStream)stream).Socket);
            return stream;
        };

        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        var server = Task.Run(async () =>
        {
            using var connection = await listener.AcceptSocketAsync();
            _ = await connection.ReceiveAsync(new byte[4096]);
            await connection.SendAsync(Encoding.ASCII.GetBytes(
                "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok"));
        });
        using var invoker = new HttpMessageInvoker(connectionHandler, disposeHandler: false);
        using var response = await invoker.SendAsync(
            new HttpRequestMessage(HttpMethod.Get, $"http://127.0.0.1:{port}/"),
            CancellationToken.None);
        await server.WaitAsync(AsyncTestWaitSupport.DefaultTimeout);

        // 目录同步的请求不设超时，要靠保活探测发现断掉的连接；订单上传等其它客户端的连接保持原样。
        Assert.Equal(expectsDetection, keepAliveOn);
    }

    [Fact]
    public void AddHbposClientServices_configures_linkly_http_clients_above_business_wait()
    {
        var services = new ServiceCollection();
        services.AddHbposClientServices(new AppStartupOptions([], PreviewMode: true, InitialScreen: null, InitialCulture: null));

        using var provider = services.BuildServiceProvider();
        var factory = provider.GetRequiredService<IHttpClientFactory>();

        Assert.True(LinklyTimeoutConstants.HttpTimeout > LinklyTimeoutConstants.BusinessWait);
        Assert.Equal(LinklyTimeoutConstants.HttpTimeout, factory.CreateClient(nameof(ILinklyCloudApiClient)).Timeout);
        Assert.Equal(LinklyTimeoutConstants.HttpTimeout, factory.CreateClient(nameof(ILinklyBackendTerminalClient)).Timeout);
        Assert.Equal(LinklyTimeoutConstants.HttpTimeout, factory.CreateClient(nameof(ICardTerminalClient)).Timeout);
    }

    [Fact]
    public void AddHbposClientServices_reuses_one_linkly_backend_client_for_terminal_selection_and_payment()
    {
        var services = new ServiceCollection();
        services.AddHbposClientServices(new AppStartupOptions([], PreviewMode: true, InitialScreen: null, InitialCulture: null));

        using var provider = services.BuildServiceProvider();

        Assert.Same(
            provider.GetRequiredService<ILinklyBackendTerminalClient>(),
            provider.GetRequiredService<ILinklyBackendTerminalClient>());
    }
}
