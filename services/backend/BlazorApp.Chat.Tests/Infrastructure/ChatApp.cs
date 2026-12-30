using BlazorApp.Chat.Attachments;
using BlazorApp.Chat.Calls;
using BlazorApp.Chat.Intercom;
using BlazorApp.Chat.MainApi;
using BlazorApp.Chat.Translation;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;

namespace BlazorApp.Chat.Tests.Infrastructure;

/// <summary>整个服务，主后台换成假的。</summary>
internal sealed class ChatApp(string connectionString, params (string Key, string Value)[] overrideSettings)
    : WebApplicationFactory<Program>
{
    public FakeMainApi MainApi { get; } = new();

    public FakeObjectStore ObjectStore { get; } = new();

    public FakeIntercomWake Wake { get; } = new();

    public FakeCallMedia CallMedia { get; } = new();

    public FakeCallWake CallWake { get; } = new();

    public FakeClaude Claude { get; } = new();

    public LogCollector Logs { get; } = new();

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseSetting("Chat:Database:ConnectionString", connectionString);
        builder.UseSetting("Chat:MainApi:BaseUrl", "http://main.invalid:5002");
        builder.UseSetting("Chat:MainApi:Token", "hbsvc_test");
        builder.UseSetting("Chat:Call:LiveKitUrl", "wss://rtc.invalid");
        builder.UseSetting("Chat:Call:ApiKey", "hb-test");
        builder.UseSetting("Chat:Call:ApiSecret", "0123456789abcdef0123456789abcdef-call");
        foreach (var (key, value) in overrideSettings)
        {
            builder.UseSetting(key, value);
        }

        builder.ConfigureServices(services =>
        {
            services.RemoveAll<IMainApiClient>();
            services.AddSingleton<IMainApiClient>(MainApi);
            services.RemoveAll<IChatObjectStore>();
            services.AddSingleton<IChatObjectStore>(ObjectStore);
            services.RemoveAll<IIntercomWake>();
            services.AddSingleton<IIntercomWake>(Wake);
            services.RemoveAll<ICallMedia>();
            services.AddSingleton<ICallMedia>(CallMedia);
            services.RemoveAll<ICallWake>();
            services.AddSingleton<ICallWake>(CallWake);
            services.AddHttpClient(nameof(ITranslator)).ConfigurePrimaryHttpMessageHandler(() => Claude);
            services.AddSingleton<ILoggerProvider>(Logs);
        });
    }
}
