using BlazorApp.Chat.Attachments;
using BlazorApp.Chat.Intercom;
using BlazorApp.Chat.MainApi;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;

namespace BlazorApp.Chat.Tests.Infrastructure;

/// <summary>整个服务，主后台换成假的。</summary>
internal sealed class ChatApp(string connectionString, (string Key, string Value)? overrideSetting = null)
    : WebApplicationFactory<Program>
{
    public FakeMainApi MainApi { get; } = new();

    public FakeObjectStore ObjectStore { get; } = new();

    public FakeIntercomWake Wake { get; } = new();

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseSetting("Chat:Database:ConnectionString", connectionString);
        builder.UseSetting("Chat:MainApi:BaseUrl", "http://main.invalid:5002");
        builder.UseSetting("Chat:MainApi:Token", "hbsvc_test");
        if (overrideSetting is { } setting)
        {
            builder.UseSetting(setting.Key, setting.Value);
        }

        builder.ConfigureServices(services =>
        {
            services.RemoveAll<IMainApiClient>();
            services.AddSingleton<IMainApiClient>(MainApi);
            services.RemoveAll<IChatObjectStore>();
            services.AddSingleton<IChatObjectStore>(ObjectStore);
            services.RemoveAll<IIntercomWake>();
            services.AddSingleton<IIntercomWake>(Wake);
        });
    }
}
