using BlazorApp.Chat;
using BlazorApp.Chat.Attachments;
using BlazorApp.Chat.Auth;
using BlazorApp.Chat.Calls;
using BlazorApp.Chat.Conversations;
using BlazorApp.Chat.Database;
using BlazorApp.Chat.Directory;
using BlazorApp.Chat.Intercom;
using BlazorApp.Chat.MainApi;
using BlazorApp.Chat.Maintenance;
using BlazorApp.Chat.Messages;
using BlazorApp.Chat.Push;
using BlazorApp.Chat.Realtime;
using BlazorApp.Chat.Roster;
using BlazorApp.Chat.Translation;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authorization;
using Microsoft.Extensions.Options;
using Npgsql;

// 员工 App 群聊服务：独立进程、独立 PostgreSQL，只通过内部接口和主后台打交道。
// 部署与运维见 docs/runbooks/chat-service.md。
const string schemaSwitch = "--schema=";
var schemaCommand = args.FirstOrDefault(arg => arg.StartsWith(schemaSwitch, StringComparison.Ordinal))?[schemaSwitch.Length..];

var builder = WebApplication.CreateBuilder(args);
builder.Logging.AddSimpleConsole(options =>
{
    options.SingleLine = true;
    options.UseUtcTimestamp = true;
    options.TimestampFormat = "yyyy-MM-dd'T'HH:mm:ss.fff'Z' ";
    // 请求作用域带完整地址；实时通道的令牌在查询串里，不能进日志。
    options.IncludeScopes = false;
});
builder.Logging.AddFilter("Microsoft.AspNetCore.Hosting.Diagnostics", LogLevel.None);

if (schemaCommand != null)
{
    return await RunSchemaCommandAsync(schemaCommand, builder.Configuration);
}

if (args.Contains(DirectExport.Switch))
{
    return await RunDirectExportAsync(args, builder.Configuration);
}

builder.WebHost.ConfigureKestrel(kestrel =>
{
    kestrel.AddServerHeader = false;
    // 图片、语音和文件直接传到对象存储，这里只收 JSON。
    kestrel.Limits.MaxRequestBodySize = 256 * 1024;
});

builder.Services.AddOptions<ChatOptions>().Bind(builder.Configuration.GetSection(ChatOptions.SectionName)).ValidateOnStart();
builder.Services.AddSingleton<IValidateOptions<ChatOptions>, ChatOptionsValidator>();
builder.Services.AddSingleton(TimeProvider.System);
builder.Services.AddSingleton(services =>
    NpgsqlDataSource.Create(services.GetRequiredService<IOptions<ChatOptions>>().Value.Database.ConnectionString!));
builder.Services.AddSingleton<SchemaMigrator>(services => new SchemaMigrator(services.GetRequiredService<NpgsqlDataSource>()));

// 不跟随跳转：请求里带着服务令牌和员工令牌，不能被带到别的地址。
builder.Services.AddHttpClient<IMainApiClient, MainApiClient>(MainApiClient.Configure)
    .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler
    {
        AllowAutoRedirect = false,
        PooledConnectionLifetime = TimeSpan.FromMinutes(5),
    });
builder.Services.AddHttpClient<IChatObjectStore, CosObjectStore>(client => client.Timeout = TimeSpan.FromSeconds(10))
    .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler
    {
        AllowAutoRedirect = false,
        PooledConnectionLifetime = TimeSpan.FromMinutes(5),
    });
// 自建 LiveKit 的管理接口：建房间、查谁在、请人出去。
builder.Services.AddHttpClient<ICallMedia, LiveKitClient>(client => client.Timeout = TimeSpan.FromSeconds(5))
    .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler
    {
        AllowAutoRedirect = false,
        PooledConnectionLifetime = TimeSpan.FromMinutes(5),
    });
// 叫醒锁屏手机的对讲推送和来电推送直连苹果和谷歌，不经过主后台。
builder.Services.AddHttpClient<ApnsPttClient>(client => client.Timeout = TimeSpan.FromSeconds(10))
    .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler
    {
        AllowAutoRedirect = false,
        // 苹果要求复用连接，不能每条推送都新建；空闲时发心跳保住它。
        PooledConnectionLifetime = TimeSpan.FromMinutes(50),
        KeepAlivePingDelay = TimeSpan.FromSeconds(60),
        KeepAlivePingTimeout = TimeSpan.FromSeconds(10),
        KeepAlivePingPolicy = HttpKeepAlivePingPolicy.Always,
    });
builder.Services.AddHttpClient<FcmClient>(client => client.Timeout = TimeSpan.FromSeconds(10))
    .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler
    {
        AllowAutoRedirect = false,
        PooledConnectionLifetime = TimeSpan.FromMinutes(5),
    });
// 翻译：Claude 官方接口。每次最多等多久由 TranslationService 管，这里只是兜底。
builder.Services.AddHttpClient<ITranslator, ClaudeTranslator>(client => client.Timeout = TimeSpan.FromSeconds(20))
    .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler
    {
        AllowAutoRedirect = false,
        PooledConnectionLifetime = TimeSpan.FromMinutes(5),
    });
builder.Services.AddSingleton<ChatTokenValidator>();

builder.Services.AddAuthentication(ChatAuthenticationHandler.SchemeName)
    .AddScheme<AuthenticationSchemeOptions, ChatAuthenticationHandler>(ChatAuthenticationHandler.SchemeName, null);
// 默认都要登录，公开的接口要显式写 AllowAnonymous。地址写错也先要求登录，不透露有哪些接口。
builder.Services.AddAuthorizationBuilder()
    .SetFallbackPolicy(new AuthorizationPolicyBuilder().RequireAuthenticatedUser().Build());
builder.Services.AddSingleton<IAuthorizationHandler, ActiveChatUserHandler>();

builder.Services.AddSingleton<DirectoryStore>();
builder.Services.AddSingleton<DirectoryQueries>();
builder.Services.AddSingleton<ChatUserProvider>();
builder.Services.AddSingleton<DirectorySyncService>();
builder.Services.AddHostedService(services => services.GetRequiredService<DirectorySyncService>());
builder.Services.AddSingleton<OnlineUsers>();
builder.Services.AddSingleton<RealtimePublisher>();
builder.Services.AddSingleton<PushQueue>();
builder.Services.AddHostedService<PushWorker>();
builder.Services.AddSingleton<AttachmentService>();
builder.Services.AddSingleton<CleanupService>();
builder.Services.AddHostedService(services => services.GetRequiredService<CleanupService>());
builder.Services.AddSingleton<ConversationService>();
builder.Services.AddSingleton<DirectService>();
builder.Services.AddSingleton(services =>
    TranslationGlossary.Load(services.GetRequiredService<IOptions<ChatOptions>>().Value.Translate.GlossaryPath));
builder.Services.AddSingleton<TranslationCache>();
builder.Services.AddSingleton<TranslationService>();
builder.Services.AddSingleton<MessageService>();
builder.Services.AddSingleton<PunchCardService>();
builder.Services.AddSingleton<RosterService>();
builder.Services.AddSingleton<TalkFloor>();
builder.Services.AddSingleton<IIntercomWake, IntercomWake>();
builder.Services.AddSingleton<IntercomService>();
builder.Services.AddHostedService<IntercomMonitor>();
builder.Services.AddSingleton<CallWaiters>();
builder.Services.AddSingleton<ICallWake, CallWake>();
builder.Services.AddSingleton<CallService>();
builder.Services.AddHostedService<CallMonitor>();
// App 只收不发，上行只有握手和心跳，把单条上限压到最小。
builder.Services.AddSignalR(options => options.MaximumReceiveMessageSize = 4 * 1024);
// 请求格式不对时也走下面统一的错误格式，而不是只回一个空的 400。
builder.Services.Configure<RouteHandlerOptions>(options => options.ThrowOnBadRequest = true);

var app = builder.Build();

// 表结构落后就不启动，绝不自动改表。
var schemaVersion = await app.Services.GetRequiredService<SchemaMigrator>().CheckAsync();
app.Logger.LogInformation("群聊服务启动，表结构版本 {SchemaVersion}", schemaVersion);
var chatOptions = app.Services.GetRequiredService<IOptions<ChatOptions>>().Value;
if (!chatOptions.Storage.IsConfigured)
{
    app.Logger.LogWarning("没有配置对象存储（Chat:Storage），图片、语音和文件不可用");
}

if (!chatOptions.Intercom.Apns.IsConfigured || !chatOptions.Intercom.Fcm.IsConfigured)
{
    app.Logger.LogWarning(
        "叫醒推送没配齐（苹果 {Apns}，安卓 {Fcm}）：没配的那种手机锁屏后听不到对讲，也不会响铃",
        chatOptions.Intercom.Apns.IsConfigured ? "已配" : "没配",
        chatOptions.Intercom.Fcm.IsConfigured ? "已配" : "没配");
}

if (string.IsNullOrWhiteSpace(chatOptions.Intercom.InternalKey))
{
    app.Logger.LogWarning("没有配置 Chat:Intercom:InternalKey：收不到主后台的打卡变化通知，下班后最多晚一分钟才关对讲；门店群里也没有打卡卡片");
}

if (!chatOptions.Call.IsEnabled)
{
    app.Logger.LogWarning("视频和语音通话不可用：{Reason}", chatOptions.Call.IsConfigured ? "总开关关着" : "没有配置 Chat:Call");
}

var direct = chatOptions.Direct;
app.Logger.LogInformation(
    "私聊：{State}", !direct.Enabled ? "总开关关着" : string.IsNullOrWhiteSpace(direct.StoreCodes) ? "所有店都开" : $"只开 {direct.StoreCodes}");

var translate = chatOptions.Translate;
app.Logger.LogInformation(
    "翻译：{State}",
    !translate.Enabled ? "总开关关着"
    : !translate.IsConfigured ? "总开关开着，但没有填密钥，用不了"
    : translate.AdminOnly ? $"只给管理员用，模型 {translate.Model}"
    : string.IsNullOrWhiteSpace(translate.StoreCodes) ? $"所有店都开，模型 {translate.Model}"
    : $"只开 {translate.StoreCodes}，模型 {translate.Model}");
foreach (var warning in app.Services.GetRequiredService<TranslationGlossary>().Warnings)
{
    app.Logger.LogWarning("{Warning}", warning);
}

// 没预料到的异常一律 500，细节只进日志。
app.UseExceptionHandler(handler => handler.Run(context =>
    context.Response.WriteAsJsonAsync(ChatResponse.Error(ChatErrorCodes.ServerError, "请求没有成功，请稍后重试"))));
app.UseMiddleware<ChatErrorMiddleware>();
app.UseAuthentication();
app.UseAuthorization();

var root = app.MapGroup("/chat-api");
root.MapGet("/health", HealthEndpoint.HandleAsync).AllowAnonymous();
var activeUser = new AuthorizationPolicyBuilder().RequireAuthenticatedUser().AddRequirements(new ActiveChatUserRequirement()).Build();
ChatEndpoints.Map(root.MapGroup("/v1").RequireAuthorization(activeUser));
// 手机原生层带的是对讲令牌，不是登录令牌：这一组不走登录认证，每个接口自己认。
IntercomEndpoints.MapDevice(root.MapGroup("/v1/intercom/rt").AllowAnonymous());
CallEndpoints.MapDevice(root.MapGroup("/v1/calls/rt").AllowAnonymous());
InternalEndpoints.Map(app);
// 登录令牌到期时由服务端断开，App 用新令牌重连：停用的账号不能靠一条长连接一直挂着。
app.MapHub<ChatHub>($"{ChatHub.PathPrefix}/chat", options => options.CloseOnAuthenticationExpiration = true)
    .RequireAuthorization(activeUser);

app.Run();
return 0;

static async Task<int> RunSchemaCommandAsync(string command, IConfiguration configuration)
{
    var connectionString = configuration[$"{ChatOptions.SectionName}:Database:ConnectionString"];
    if (string.IsNullOrWhiteSpace(connectionString))
    {
        Console.Error.WriteLine("缺少 Chat:Database:ConnectionString。");
        return 2;
    }

    await using var dataSource = NpgsqlDataSource.Create(connectionString);
    var migrator = new SchemaMigrator(dataSource);
    try
    {
        switch (command)
        {
            case "migrate":
                var executed = await migrator.MigrateAsync();
                Console.WriteLine(executed.Count == 0 ? "没有需要执行的迁移。" : $"已执行迁移：{string.Join(", ", executed)}。");
                return 0;
            case "check":
                Console.WriteLine($"表结构版本 {await migrator.CheckAsync()}，与程序一致。");
                return 0;
            default:
                Console.Error.WriteLine("只支持 --schema=migrate 和 --schema=check。");
                return 2;
        }
    }
    catch (Exception ex) when (ex is NpgsqlException or InvalidOperationException)
    {
        Console.Error.WriteLine(ex.Message);
        return 1;
    }
}

/// <summary>调取私聊。不看私聊的总开关：关掉以后也要能处理以前的投诉。</summary>
static async Task<int> RunDirectExportAsync(string[] args, IConfiguration configuration)
{
    var options = configuration.GetSection(ChatOptions.SectionName).Get<ChatOptions>() ?? new ChatOptions();
    if (string.IsNullOrWhiteSpace(options.Database.ConnectionString))
    {
        Console.Error.WriteLine("缺少 Chat:Database:ConnectionString。");
        return 1;
    }

    await using var dataSource = NpgsqlDataSource.Create(options.Database.ConnectionString);
    using var httpClient = new HttpClient();
    try
    {
        var export = new DirectExport(dataSource, new CosObjectStore(httpClient, Options.Create(options), TimeProvider.System), TimeProvider.System);
        return await export.RunAsync(args, Console.Out, Console.Error, CancellationToken.None);
    }
    catch (NpgsqlException ex)
    {
        Console.Error.WriteLine(ex.Message);
        return 1;
    }
}

/// <summary>供 WebApplicationFactory 集成测试引用的入口类型。</summary>
public partial class Program;
