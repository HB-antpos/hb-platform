// ===================== 引用和命名空间 =====================
using System.Linq;
using System.Security.Claims;
using System.Text; // 字符串编码
using AutoMapper; // AutoMapper映射服务
using BlazorApp.Api.Authentication;
using BlazorApp.Api.Data; // 数据访问层
using BlazorApp.Api.Data.SchemaMigrations;
using BlazorApp.Api.Features.StoreOrders;
using BlazorApp.Api.Filters;
using BlazorApp.Api.Interfaces; // 数据模型
using BlazorApp.Api.Interfaces.React; // React 接口命名空间
using BlazorApp.Api.Mappings; // AutoMapper 映射配置
using BlazorApp.Api.Middleware;
using BlazorApp.Api.Models;
using BlazorApp.Api.Repositories;
using BlazorApp.Api.Repositories.Interfaces;
using BlazorApp.Shared.Security;
using BlazorApp.Api.Services; // 业务服务层
using BlazorApp.Api.Services.Attendance;
using BlazorApp.Api.Services.Background; // 后台定时服务
using BlazorApp.Api.Services.Logging;
using BlazorApp.Api.Services.LocalSupplierCategories;
using BlazorApp.Api.Services.MobileDeviceActivation;
using BlazorApp.Api.Services.OperationAudits;
using BlazorApp.Api.Services.Performance;
using BlazorApp.Api.Services.Pricing; // 自动定价服务
using BlazorApp.Api.Services.RustDeskCompat;
using BlazorApp.Api.Services.React; // React 专用服务层
using BlazorApp.Api.Utils; // Cookie 配置辅助类
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.JwtBearer; // JWT Bearer认证
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.IdentityModel.Tokens; // JWT令牌验证

// ===================== 应用程序入口点 =====================
// 创建WebApplicationBuilder实例，读取命令行参数和配置文件
// 这是ASP.NET Core 6+的新式启动方式，替代了传统的Startup.cs
// 显式数据库模式还承载受目标门禁保护的一次性维护命令，所有模式均禁止启动 HTTP 与后台任务。
var schemaCommand = SchemaCommand.Parse(args);
if (schemaCommand.Mode == SchemaCommandMode.Invalid)
{
    Console.Error.WriteLine($"SCHEMA_COMMAND_INVALID: {schemaCommand.Error}");
    Environment.ExitCode = SchemaExitCodes.ConfigurationError;
    return;
}

var builder = WebApplication.CreateBuilder(args);

MapTencentCloudEnvironmentVariables(builder.Configuration);
// 必须早于任何数据库上下文的创建。
LegacyDatabaseGate.Configure(builder.Configuration);

if (
    schemaCommand.Mode == SchemaCommandMode.Server
    && builder.Configuration.GetValue<bool>("Database:InitializeOnStartup", false)
)
{
    Console.Error.WriteLine(
        "SCHEMA_LEGACY_INITIALIZE_ON_STARTUP_FORBIDDEN: 请关闭 Database:InitializeOnStartup，并改用 --schema=migrate。"
    );
    Environment.ExitCode = SchemaExitCodes.ConfigurationError;
    return;
}

if (schemaCommand.Mode != SchemaCommandMode.Server)
{
    // 显式 schema 命令只构建迁移所需服务，不注册 HTTP、Swagger、HostedService 或后台任务。
    builder.Services.AddHttpContextAccessor();
    builder.Services.AddScoped<
        BlazorApp.Api.Services.ICurrentUserService,
        BlazorApp.Api.Services.CurrentUserService
    >();
    builder.Services.AddScoped<SqlSugarContext>();
    builder.Services.AddScoped<POSMSqlSugarContext>();
    builder.Services.AddScoped<SchemaMigrationCoordinator>();
    builder.Services.AddScoped<RemoteMaintenanceSchemaMigrator>();
    builder.Services.AddScoped<RustDeskClientSchemaMigrator>();
    builder.Services.AddScoped<SalesDetailQueryProjectionMaintenanceRunner>();

    WebApplication schemaApp;
    try
    {
        schemaApp = builder.Build();
    }
    catch (Exception)
    {
        Console.Error.WriteLine("SCHEMA_HOST_BUILD_FAILED");
        Environment.ExitCode = SchemaExitCodes.ConfigurationError;
        return;
    }

    var explicitSchemaResult = schemaCommand.Mode is SchemaCommandMode.RemoteMaintenance or SchemaCommandMode.RemoteMaintenanceCheck
        ? await ExecuteRemoteMaintenanceSchemaOperationAsync(schemaApp.Services, schemaCommand.Mode == SchemaCommandMode.RemoteMaintenanceCheck)
        : schemaCommand.Mode is SchemaCommandMode.RustDeskClient or SchemaCommandMode.RustDeskClientCheck
            ? await ExecuteRustDeskClientSchemaOperationAsync(schemaApp.Services, schemaCommand.Mode == SchemaCommandMode.RustDeskClientCheck)
            : schemaCommand.Mode is SchemaCommandMode.SalesDetailProjectionBackfill or SchemaCommandMode.SalesDetailProjectionCheck
                ? await ExecuteSalesDetailProjectionOperationAsync(
                    schemaApp.Services,
                    schemaCommand.Mode == SchemaCommandMode.SalesDetailProjectionCheck)
                : await ExecuteSchemaOperationAsync(schemaApp.Services, schemaCommand.Mode);
    if (!explicitSchemaResult.Success)
    {
        schemaApp.Logger.LogError(
            "数据库 schema 操作失败。模式={Mode}，诊断码={DiagnosticCode}，退出码={ExitCode}",
            schemaCommand.Mode,
            explicitSchemaResult.DiagnosticCode,
            explicitSchemaResult.ExitCode
        );
    }
    else
    {
        schemaApp.Logger.LogInformation(
            "数据库 schema 操作完成。模式={Mode}，诊断码={DiagnosticCode}",
            schemaCommand.Mode,
            explicitSchemaResult.DiagnosticCode
        );
    }

    Environment.ExitCode = explicitSchemaResult.ExitCode;
    // 关键位置：默认控制台日志由后台线程异步写出，只有释放 host（连带 LoggerFactory）才会排空队列；
    // 不释放直接 return，进程退出时上面的诊断日志可能整条丢失。退出码已先写入，释放不改变其语义。
    await schemaApp.DisposeAsync();
    return;
}

// ===================== 服务注册区域 =====================

// --------------------- 基础Web API服务 ---------------------
// 注册MVC控制器服务，启用基于控制器的API端点
builder
    .Services.AddControllers(options =>
    {
        // 仓库改价后把"已通知几家分店"的汇总写入响应头，供前端提示"已发送到通知列表"。
        options.Filters.Add<BlazorApp.Api.Filters.PriceNotificationHeaderFilter>();
        // 没有「查看国内供应商名称」权限的账号：响应里的国内供应商名称等字段输出为空，且不能按名称搜索。
        options.Filters.Add<BlazorApp.Api.Filters.DomesticSupplierInfoMaskingFilter>();
    })
    .AddJsonOptions(options =>
    {
        // 使用 camelCase 命名策略（前端 JavaScript 标准）
        options.JsonSerializerOptions.PropertyNamingPolicy = System
            .Text
            .Json
            .JsonNamingPolicy
            .CamelCase;
        options.JsonSerializerOptions.ReferenceHandler = System
            .Text
            .Json
            .Serialization
            .ReferenceHandler
            .IgnoreCycles;
        options.JsonSerializerOptions.DefaultIgnoreCondition = System
            .Text
            .Json
            .Serialization
            .JsonIgnoreCondition
            .WhenWritingNull;
    })
    .AddMvcOptions(options =>
    {
        options.Filters.Add<BlazorApp.Api.Filters.ApiExceptionFilter>();
    });

// 注册HttpClient服务，供翻译服务等需要HTTP调用的服务使用
builder.Services.AddHttpClient();

// 注册API终结点浏览器，用于自动发现API端点
// 这是Swagger/OpenAPI文档生成的基础服务
builder.Services.AddEndpointsApiExplorer();

// 注册Swagger生成器服务，用于生成API文档和测试界面
// 仅在开发环境中启用，生产环境建议关闭
builder.Services.AddSwaggerGen(c =>
{
    c.SwaggerDoc(
        "v1",
        new Microsoft.OpenApi.Models.OpenApiInfo
        {
            Title = "HB Platform API",
            Version = "v1",
            Description = "HB Platform多店铺管理系统API文档",
            Contact = new Microsoft.OpenApi.Models.OpenApiContact
            {
                Name = "HB Platform开发团队",
                Email = "dev@hbplatform.com",
            },
        }
    );

    // 配置JWT认证
    c.AddSecurityDefinition(
        "Bearer",
        new Microsoft.OpenApi.Models.OpenApiSecurityScheme
        {
            Description =
                "JWT授权(数据将在请求头中进行传输) 参数结构: \"Authorization: Bearer {token}\" 注意：在Swagger中输入时，格式为 'Bearer ' + 空格 + 令牌值，不要包含大括号{}",
            Name = "Authorization",
            In = Microsoft.OpenApi.Models.ParameterLocation.Header,
            Type = Microsoft.OpenApi.Models.SecuritySchemeType.ApiKey,
            BearerFormat = "JWT",
            Scheme = "Bearer",
        }
    );

    c.AddSecurityRequirement(
        new Microsoft.OpenApi.Models.OpenApiSecurityRequirement
        {
            {
                new Microsoft.OpenApi.Models.OpenApiSecurityScheme
                {
                    Reference = new Microsoft.OpenApi.Models.OpenApiReference
                    {
                        Type = Microsoft.OpenApi.Models.ReferenceType.SecurityScheme,
                        Id = "Bearer",
                    },
                },
                new string[] { }
            },
        }
    );

    // 添加XML注释支持
    var xmlFile = $"{System.Reflection.Assembly.GetExecutingAssembly().GetName().Name}.xml";
    var xmlPath = Path.Combine(AppContext.BaseDirectory, xmlFile);
    if (File.Exists(xmlPath))
    {
        c.IncludeXmlComments(xmlPath);
    }

    c.CustomSchemaIds(type => type.FullName);
    c.ResolveConflictingActions(apiDescriptions => apiDescriptions.First());

    c.OperationFilter<PDAHeaderOperationFilter>();
});

// 获取HttpContext的服务（用于在服务层读取当前用户）
builder.Services.AddHttpContextAccessor();

// 初始化 Cookie 配置辅助类
CookieOptionsHelper.Initialize(builder.Configuration, builder.Environment);

// 注册内存缓存服务
builder.Services.AddMemoryCache();
var dataProtectionKeysPath = builder.Configuration.GetValue<string>("DataProtection:KeysPath");
if (string.IsNullOrWhiteSpace(dataProtectionKeysPath))
{
    dataProtectionKeysPath = Path.Combine("App_Data", "DataProtectionKeys");
}

if (!Path.IsPathRooted(dataProtectionKeysPath))
{
    dataProtectionKeysPath = Path.Combine(builder.Environment.ContentRootPath, dataProtectionKeysPath);
}

Directory.CreateDirectory(dataProtectionKeysPath);
builder.Services
    .AddDataProtection()
    .SetApplicationName(
        builder.Configuration.GetValue<string>("DataProtection:ApplicationName")
        ?? "HB.AdminPlatform"
    )
    // SMTP 密码需要跨重启/部署解密，key ring 必须落在稳定目录，目录本身不提交到 git。
    .PersistKeysToFileSystem(new DirectoryInfo(dataProtectionKeysPath));
// 远程维护 secret 复用主后端持久化 key ring，仅在代码层使用独立 purpose 隔离。
builder.Services.AddSingleton<BlazorApp.Api.Security.RemoteMaintenanceSecretProtector>(sp =>
    BlazorApp.Api.Security.RemoteMaintenanceDataProtection.CreateProtector(
        sp.GetRequiredService<IDataProtectionProvider>()));
// 丢失平板的解锁 PIN 加密存库，同样复用这个 key ring：平板可能离线很久，主后台重启、换版本后都还要解得开。
builder.Services.AddSingleton<BlazorApp.Api.Security.DeviceAgentLostPinProtector>(sp =>
    BlazorApp.Api.Security.DeviceAgentLostPinProtector.Create(sp.GetRequiredService<IDataProtectionProvider>()));

var attendanceQrDataProtectionKeysPath = builder.Configuration.GetValue<string>(
    "AttendanceQrDataProtection:KeysPath");
if (string.IsNullOrWhiteSpace(attendanceQrDataProtectionKeysPath))
{
    // 关键逻辑：生产环境禁止回退到容器内部目录，避免考勤密钥在重建后丢失或与 POS 不一致。
    if (builder.Environment.IsProduction())
    {
        throw new InvalidOperationException(
            "生产环境必须配置 AttendanceQrDataProtection:KeysPath。");
    }

    attendanceQrDataProtectionKeysPath = Path.Combine("App_Data", "AttendanceQrDataProtectionKeys");
}

if (!Path.IsPathRooted(attendanceQrDataProtectionKeysPath))
{
    attendanceQrDataProtectionKeysPath = Path.Combine(
        builder.Environment.ContentRootPath,
        attendanceQrDataProtectionKeysPath);
}

// 关键逻辑：考勤二维码使用专用 key ring，避免 POS 获得全局 Data Protection 密钥。
Directory.CreateDirectory(attendanceQrDataProtectionKeysPath);
var attendanceQrDataProtectionProvider =
    BlazorApp.Api.Security.AttendanceQrKeyDataProtection.CreateProvider(
            attendanceQrDataProtectionKeysPath);
builder.Services.AddSingleton(
    BlazorApp.Api.Security.AttendanceQrKeyDataProtection.CreateProtector(
        attendanceQrDataProtectionProvider));
// 关键逻辑：短时打卡凭证复用考勤专用 key ring，但使用独立 purpose 与签码密钥隔离。
builder.Services.AddSingleton(
    BlazorApp.Api.Security.AttendancePunchAuthorizationDataProtection.CreateProtector(
        attendanceQrDataProtectionProvider));

var linklyCredentialDataProtectionKeysPath = builder.Configuration.GetValue<string>(
    "LinklyCloudCredentialDataProtection:KeysPath");
if (string.IsNullOrWhiteSpace(linklyCredentialDataProtectionKeysPath))
{
    // 关键逻辑：Linkly 终端凭据需被 Admin 与 POS API 共同解密，生产不能落入容器临时目录。
    if (builder.Environment.IsProduction())
    {
        throw new InvalidOperationException(
            "生产环境必须配置 LinklyCloudCredentialDataProtection:KeysPath。");
    }

    // 非生产回落到与 POS API 相同的用户级目录（两个进程内容根不同，各用 App_Data 会让密钥环永远不一致）。
    linklyCredentialDataProtectionKeysPath =
        BlazorApp.Shared.Security.LinklyCloudTerminalCredentialDataProtection.ResolveSharedDevelopmentKeysPath()
        ?? Path.Combine("App_Data", "LinklyCloudCredentialDataProtectionKeys");
}

if (!Path.IsPathRooted(linklyCredentialDataProtectionKeysPath))
{
    linklyCredentialDataProtectionKeysPath = Path.Combine(
        builder.Environment.ContentRootPath,
        linklyCredentialDataProtectionKeysPath);
}

Directory.CreateDirectory(linklyCredentialDataProtectionKeysPath);
var linklyCredentialDataProtectionProvider =
    BlazorApp.Api.Security.LinklyCloudTerminalCredentialDataProtection.CreateProvider(
        linklyCredentialDataProtectionKeysPath);
builder.Services.AddSingleton<ILinklyCloudTerminalCredentialProtector>(
    BlazorApp.Api.Security.LinklyCloudTerminalCredentialDataProtection.CreateProtector(
        linklyCredentialDataProtectionProvider));

builder.Services.Configure<TencentCloudSettings>(builder.Configuration.GetSection("TencentCloud"));
builder.Services.Configure<ApplicationLoggingOptions>(
    builder.Configuration.GetSection("ApplicationLogging")
);
builder.Services.Configure<PerformanceMetricsOptions>(
    builder.Configuration.GetSection("PerformanceMetrics")
);
builder.Services.Configure<SentryReleaseHealthOptions>(
    builder.Configuration.GetSection(SentryReleaseHealthOptions.SectionName)
);
builder.Services.AddSingleton<IApplicationLogQueue, ApplicationLogQueue>();
builder.Services.AddSingleton<ApplicationLogRateLimiter>();
builder.Services.AddSingleton<ILoggerProvider, ApplicationLogLoggerProvider>();
builder.Services.AddHostedService<ApplicationLogBackgroundService>();
builder.Services.AddHostedService<ApplicationLogCleanupService>();
builder.Services.AddHostedService<OperationAuditCleanupBackgroundService>();
builder.Services.AddSingleton<PerformanceMetricBuffer>();
builder.Services.AddSingleton<PerformanceMetricAggregateStore>();
builder.Services.AddSingleton<PerformanceCollectorCoordinator>();
builder.Services.AddSingleton<IPerformanceMetricRecorder>(provider =>
    provider.GetRequiredService<PerformanceMetricBuffer>()
);
builder.Services.AddScoped<PerformanceMetricService>();
builder.Services.AddScoped<PerformanceClientIngestRateLimiter>();
builder.Services.AddHostedService<PerformanceMetricFlushService>();
builder.Services.AddHostedService<AspNetCoreRequestMetricListener>();
builder.Services.AddHostedService<SqlPerformanceAttachmentService>();
builder.Services.AddSingleton<PerformanceOperationalRunQueue>();
builder.Services.AddHostedService<PerformanceOperationalRunWriterService>();
builder.Services.AddHostedService<PerformanceBacklogSamplerService>();
builder.Services.AddHostedService<PerformanceRetentionService>();
builder.Services.AddHttpClient<SentryReleaseHealthClient>();
builder.Services.AddHostedService<SentryReleaseHealthSyncService>();
builder.Services.AddScoped<
    IProductStoreDailyStatisticQueueService,
    ProductStoreDailyStatisticQueueService
>();
builder.Services.AddScoped<IProductStoreDailyStatisticExecutor>(provider =>
    provider.GetRequiredService<SalesStatisticsJobService>()
);
builder.Services.AddScoped<HBSalesRecordStatisticsService>();
builder.Services.AddScoped<ScheduledTaskLogService>();
builder.Services.AddScoped<ScheduledTaskRetryService>();
builder.Services.AddScoped<ScheduledTaskRuntimeControlService>();
builder.Services.AddScoped<ScheduledTaskLeaseService>();
builder.Services.AddScoped<SalesCostBackfillService>();
builder.Services.AddHostedService<SalesCostBackfillWorker>();
builder.Services.AddScoped<SalesStatisticsAlignmentService>();
builder.Services.Configure<ScheduledTaskOptions>(
    builder.Configuration.GetSection("ScheduledTasks")
);
builder.Services.AddHostedService<ProductStoreDailyStatisticRecoveryService>();
builder.Services.AddHostedService<SalesStatisticsOrphanRunningStateRecoveryService>();
builder.Services.AddHostedService<ReportReadConnectionWarmupService>();
builder.Services.AddHostedService<ScheduledTaskService>();

// --------------------- CORS配置 ---------------------
// 🌐 配置跨域资源共享策略，支持 Cookie 认证方案
// ⚠️ 重要：AllowCredentials() 必须与 WithOrigins() 一起使用，不能与 AllowAnyOrigin() 一起使用
// 原因：当使用凭据时，必须明确指定允许的源，不能使用通配符 "*"
var configuredCorsOrigins = builder.Configuration.GetSection("Cors:AllowedOrigins").Get<string[]>();
var corsOrigins =
    configuredCorsOrigins?.Length > 0
        ? configuredCorsOrigins
        : new[]
        {
            // 🔧 开发环境默认域名
            "http://localhost:8000", // 前端开发服务器
            "http://localhost:3000", // 备用前端端口
            "http://localhost:5002", // 后端 API 端口
            "https://localhost", // 支持 HTTPS localhost（宝塔面板）
            // 🌐 生产环境域名
            "https://www.dats.com.au",
            "https://www.malmar.com.au",
            "https://www.yatstal.com.au",
            "https://hb-sales-2019-1300114625.cos.ap-singapore.myqcloud.com",
            "https://hotbargain-yw-2023-1300114625.cos.ap-shanghai.myqcloud.com",
            "http://hotbargain.vip",
        };

builder.Services.AddCors(options =>
{
    options.AddPolicy(
        "AllowSpecific",
        policy =>
        {
            // ✅ 配置 CORS 策略
            policy
                .WithOrigins(corsOrigins) // 📍 指定允许的源（域名列表）
                .AllowAnyMethod() // 🔓 允许所有 HTTP 方法（GET, POST, PUT, DELETE 等）
                .AllowAnyHeader() // 🔓 允许所有请求头
                // 跨域场景下浏览器默认读不到自定义响应头，必须显式暴露。
                .WithExposedHeaders(BlazorApp.Api.Filters.PriceNotificationHeaderFilter.HeaderName)
                .AllowCredentials(); // 🍪 允许发送凭据（Cookie、Authorization 头等）
            // ⚠️ 这是 Cookie 认证的关键配置
            // ✅ 前端请求时必须设置 withCredentials: true 或 credentials: 'include'
        }
    );
});

// Mobile 开通、重绑与设备会话交换按可信客户端 IP 独立限流。
builder.Services.AddRateLimiter(MobileDeviceActivationRateLimits.Configure);

// 浏览器扩展一次性授权按父会话限流，匿名兑换按可信客户端 IP 限流。
builder.Services.AddRateLimiter(BrowserExtensionSessionGrantRateLimits.Configure);
builder.Services.AddRateLimiter(RustDeskLoginRateLimits.Configure);
builder.Services.AddRateLimiter(MinorGuardianRateLimits.Configure);
builder.Services.AddRateLimiter(PasswordResetRateLimits.Configure);
// 客人在线小票匿名接口按可信 IP 限流（挡令牌枚举）。
builder.Services.AddRateLimiter(PosReceiptRateLimits.Configure);
builder.Services.AddRateLimiter(PosMessagePhotoRateLimits.Configure);
builder.Services.AddRateLimiter(NetworkDiagnosticsRateLimits.Configure);
builder.Services.AddRateLimiter(BrowserExtensionCaptureRateLimits.Configure);
// 设备管家登记接口不带凭据，按可信客户端 IP 限流（挡开通码穷举）。
builder.Services.AddRateLimiter(BlazorApp.Api.Services.DeviceAgent.DeviceAgentRateLimits.Configure);

// --------------------- JWT认证配置 ---------------------
// 🔐 配置JSON Web Token（JWT）身份验证
// JWT是一种无状态的、基于令牌的认证机制，适合前后端分离架构
// 工作原理：用户登录后获得JWT令牌，后续请求携带此令牌进行身份验证

// 📋 从配置文件（appsettings.json）读取JWT相关设置
// 包括：密钥、签发者、受众、过期时间等配置
var jwtSettings = builder.Configuration.GetSection("Jwt").Get<JwtSettings>();

// 🔑 将JWT密钥字符串转换为字节数组，用于令牌签名和验证
// 使用HMAC-SHA256算法进行签名，确保令牌的完整性和真实性
// ⚠️ 安全警告：生产环境中密钥应足够复杂且定期更换
var key = Encoding.UTF8.GetBytes(jwtSettings!.Key);

// 🏗️ 配置ASP.NET Core认证服务，使用JWT Bearer认证方案
// Bearer认证：客户端在HTTP请求头中携带"Bearer {token}"进行认证
var authenticationBuilder = builder.Services.AddAuthentication(options =>
{
    // 默认认证保持 JWT，service token 只能在显式声明的自动化端点使用，避免越权访问普通 [Authorize]。
    options.DefaultAuthenticateScheme = JwtBearerDefaults.AuthenticationScheme;
    options.DefaultChallengeScheme = JwtBearerDefaults.AuthenticationScheme;
});

authenticationBuilder.AddPolicyScheme(
    ServiceApiTokenAuthenticationDefaults.PolicyScheme,
    "Bearer JWT or Service API Token",
    options =>
    {
        options.ForwardDefaultSelector = context =>
            ServiceApiTokenAuthenticationDefaults.RequestHasServiceApiToken(context.Request)
                ? ServiceApiTokenAuthenticationDefaults.AuthenticationScheme
                : JwtBearerDefaults.AuthenticationScheme;
    }
);
authenticationBuilder.AddScheme<AuthenticationSchemeOptions, ServiceApiTokenAuthenticationHandler>(
    ServiceApiTokenAuthenticationDefaults.AuthenticationScheme,
    ConfigureServiceApiTokenAuthentication
);
authenticationBuilder.AddJwtBearer(options =>
    {
        // 🔧 配置JWT令牌验证参数
        // 这些参数决定了如何验证传入的JWT令牌
        options.TokenValidationParameters = new TokenValidationParameters
        {
            ValidateIssuer = true, // ✅ 验证JWT签发者（iss声明）
            ValidateAudience = true, // ✅ 验证JWT受众（aud声明）
            ValidateLifetime = true, // ✅ 验证JWT有效期（exp和nbf声明）
            ValidateIssuerSigningKey = true, // ✅ 验证JWT签名密钥
            ValidIssuer = jwtSettings.Issuer, // 🏢 设置有效的签发者
            ValidAudience = jwtSettings.Audience, // 👥 设置有效的受众
            IssuerSigningKey = new SymmetricSecurityKey(key), // 🔑 设置用于验证签名的密钥

            // 🔧 以下配置解决角色和用户名声明映射问题
            // 这是授权系统的关键配置，确保JWT中的角色信息能正确映射到ASP.NET Core的授权系统
            RoleClaimType = System.Security.Claims.ClaimTypes.Role, // 🎭 指定角色声明类型，用于[Authorize(Roles="Admin")]
            NameClaimType = System.Security.Claims.ClaimTypes.Name, // 👤 指定用户名声明类型，用于HttpContext.User.Identity.Name
        };

        // 🍪 从 Cookie 中读取 token（支持 Cookie 认证方案）
        options.Events = new JwtBearerEvents
        {
            OnMessageReceived = context =>
            {
                // 优先从 Authorization header 读取 token
                var accessToken = context
                    .Request.Headers["Authorization"]
                    .FirstOrDefault()
                    ?.Split(" ")
                    .Last();

                // 如果 header 中没有 token，尝试从 Cookie 读取
                if (string.IsNullOrEmpty(accessToken))
                {
                    context.Request.Cookies.TryGetValue("access_token", out accessToken);
                }

                // WebSocket 握手无法带 Authorization 头，SignalR 客户端把令牌放在查询串；只对通知通道放开。
                if (
                    string.IsNullOrEmpty(accessToken)
                    && context.Request.Path.StartsWithSegments(
                        BlazorApp.Api.Features.Notifications.NotificationHub.Path
                    )
                )
                {
                    accessToken = context.Request.Query["access_token"].FirstOrDefault();
                }

                // 如果找到 token，设置到 Token 属性
                if (!string.IsNullOrEmpty(accessToken))
                {
                    context.Token = accessToken;
                }

                return Task.CompletedTask;
            },
            OnTokenValidated = async context =>
            {
                var principal = context.Principal;
                var identity = principal?.Identities.FirstOrDefault(identity => identity.IsAuthenticated);
                if (principal == null || identity == null)
                {
                    context.Fail("无效的认证主体");
                    return;
                }

                // 大屏收银 App 的订货助手设备令牌：没有员工身份，每次请求都实时核对设备登记记录。
                // 必须放在取 userGuid 之前，否则会因缺少用户标识被拒，或被下面的 Name 兜底误当成账号。
                var posDeviceValidation = await BlazorApp.Api.Services.React.BrowserExtensionPosDevicePrincipal
                    .ValidateOnTokenValidatedAsync(
                        principal,
                        identity,
                        context.HttpContext.RequestServices
                            .GetRequiredService<BlazorApp.Api.Services.React.IBrowserExtensionPosDeviceDirectory>,
                        context.HttpContext.RequestAborted);
                if (posDeviceValidation == false)
                {
                    context.Fail("POS 设备已停用、绑定已变更或令牌无效");
                    return;
                }

                if (posDeviceValidation == true)
                {
                    return;
                }

                var userGuid =
                    principal.FindFirst(ClaimTypes.NameIdentifier)?.Value
                    ?? principal.FindFirst("userId")?.Value
                    ?? principal.FindFirst("userGuid")?.Value
                    ?? principal.FindFirst("uid")?.Value
                    ?? principal.FindFirst(ClaimTypes.Name)?.Value
                    ?? principal.FindFirst(System.IdentityModel.Tokens.Jwt.JwtRegisteredClaimNames.Sub)?.Value;

                if (string.IsNullOrWhiteSpace(userGuid))
                {
                    context.Fail("令牌缺少用户标识");
                    return;
                }

                var dbContext = context.HttpContext.RequestServices.GetRequiredService<SqlSugarContext>();
                var authSessionValidator = context.HttpContext.RequestServices
                    .GetRequiredService<IAuthSessionValidator>();

                IReadOnlyList<string> activeRoleNames;
                if (string.Equals(
                        principal.FindFirst("token_use")?.Value,
                        MobileDeviceAccountTokenIssuer.TokenUse,
                        StringComparison.Ordinal))
                {
                    var validation = await authSessionValidator.ValidateMobileDeviceAccessAsync(
                        userGuid,
                        principal,
                        context.HttpContext.RequestAborted);
                    if (!validation.IsValid)
                    {
                        context.Fail("用户、设备绑定或登录会话已失效");
                        return;
                    }
                    // 仅复用本次请求认证时的实时门店快照，避免认证后控制器重复查询且不形成跨请求缓存。
                    context.HttpContext.Items[typeof(AuthMobileDeviceValidationResult)] = validation;
                    activeRoleNames = validation.ActiveRoleNames;
                }
                else
                {
                    var sessionId = principal.FindFirst("sessionId")?.Value;
                    var validation = await authSessionValidator.ValidateWebAccessSessionAsync(
                        userGuid,
                        sessionId,
                        context.HttpContext.RequestAborted);

                    if (!validation.IsValid)
                    {
                        context.Fail("登录会话已失效");
                        return;
                    }

                    activeRoleNames = validation.ActiveRoleNames;
                }

                var staleClaims = identity.Claims
                    .Where(claim =>
                        claim.Type == ClaimTypes.Role
                        || claim.Type == "permission"
                    )
                    .ToList();

                foreach (var staleClaim in staleClaims)
                {
                    identity.RemoveClaim(staleClaim);
                }

                foreach (var roleName in activeRoleNames)
                {
                    identity.AddClaim(new System.Security.Claims.Claim(ClaimTypes.Role, roleName));
                }
            },
        };
    });

// 🛡️ 注册动态权限授权服务
builder.Services.AddSingleton<
    Microsoft.AspNetCore.Authorization.IAuthorizationPolicyProvider,
    BlazorApp.Api.Authorization.PermissionPolicyProvider
>();
builder.Services.AddScoped<
    Microsoft.AspNetCore.Authorization.IAuthorizationHandler,
    BlazorApp.Api.Authorization.PermissionAuthorizationHandler
>();

// --------------------- 依赖注入服务注册 ---------------------
// 🏗️ 配置依赖注入容器，注册应用程序所需的各种服务

// 🔑 当前用户服务 - 用于在数据库操作中自动填充审计字段（CreatedBy/UpdatedBy）
builder.Services.AddScoped<
    BlazorApp.Api.Services.ICurrentUserService,
    BlazorApp.Api.Services.CurrentUserService
>();
builder.Services.AddScoped<
    BlazorApp.Api.Interfaces.ICurrentUserManageableStoreScopeService,
    BlazorApp.Api.Services.CurrentUserManageableStoreScopeService
>();
// 仓库经理在门店管理类功能里是否按分配的分店收口（默认 false = 旧口径不限分店），见 StoreScopePolicy。
BlazorApp.Api.Services.StoreScopePolicy.Configure(
    builder.Configuration.GetValue<bool>(BlazorApp.Api.Services.StoreScopePolicy.ConfigurationKey, false)
);

// 📁 数据库上下文服务 - 使用作用域模式（Scoped）
// 说明：将原先的 Singleton 改为 Scoped，避免多个请求并发复用同一底层连接
// 好处：每个 HTTP 请求内共享一个上下文实例，请求结束自动释放，减少"连接未关闭/正在连接"的并发冲突
builder.Services.AddScoped<SqlSugarContext>(); // 主数据库上下文（每请求一个实例）
builder.Services.AddScoped<HqSqlSugarContext>(); // HQ总部数据库上下文（每请求一个实例）
builder.Services.AddScoped<HBSalesSqlSugarContext>(); // HBSales数据库上下文（每请求一个实例）
builder.Services.AddScoped<POSMSqlSugarContext>(); // POSM数据库上下文（每请求一个实例）
builder.Services.AddScoped<SchemaMigrationCoordinator>();
builder.Services.Configure<BlazorApp.Shared.Options.DeviceActivationOptions>(
    builder.Configuration.GetSection(BlazorApp.Shared.Options.DeviceActivationOptions.SectionName));
builder.Services.Configure<BlazorApp.Shared.Options.MobileDeviceActivationOptions>(
    builder.Configuration.GetSection(
        BlazorApp.Shared.Options.MobileDeviceActivationOptions.SectionName
    )
);
builder.Services.AddScoped<HBSalesRecordSqlSugarContext>(); // HBSalesRecord数据库上下文（每请求一个实例）
builder.Services.AddScoped<OperationAuditQueryService>(sp =>
    new OperationAuditQueryService(
        sp.GetRequiredService<POSMSqlSugarContext>().Db,
        sp.GetRequiredService<ICurrentUserManageableStoreScopeService>(),
        sp.GetRequiredService<IHttpContextAccessor>(),
        // 商品图片在 HBweb 主档里。
        sp.GetRequiredService<SqlSugarContext>().Db,
        sp.GetRequiredService<ILogger<OperationAuditQueryService>>(),
        sp.GetRequiredService<Microsoft.Extensions.Caching.Memory.IMemoryCache>()
    )
);
builder.Services.AddScoped<OperationAuditReviewService>(sp =>
    new OperationAuditReviewService(
        sp.GetRequiredService<POSMSqlSugarContext>().Db,
        sp.GetRequiredService<OperationAuditQueryService>(),
        sp.GetRequiredService<BlazorApp.Api.Services.ICurrentUserService>()
    )
);
builder.Services.AddScoped<OperationAuditRetentionService>(sp =>
    new OperationAuditRetentionService(sp.GetRequiredService<POSMSqlSugarContext>().Db)
);
builder.Services.AddScoped<BlazorApp.Api.Features.LegacyEmployeeLogs.LegacyEmployeeLogQueryService>(sp =>
    new BlazorApp.Api.Features.LegacyEmployeeLogs.LegacyEmployeeLogQueryService(
        sp.GetRequiredService<POSMSqlSugarContext>().Db,
        sp.GetRequiredService<ICurrentUserManageableStoreScopeService>(),
        sp.GetRequiredService<ILogger<BlazorApp.Api.Features.LegacyEmployeeLogs.LegacyEmployeeLogQueryService>>(),
        cache: sp.GetRequiredService<Microsoft.Extensions.Caching.Memory.IMemoryCache>()
    )
);
builder.Services.AddScoped<BlazorApp.Api.Features.LegacyEmployeeLogs.LegacyEmployeeLogReviewService>(sp =>
    new BlazorApp.Api.Features.LegacyEmployeeLogs.LegacyEmployeeLogReviewService(
        sp.GetRequiredService<POSMSqlSugarContext>().Db,
        sp.GetRequiredService<ICurrentUserManageableStoreScopeService>(),
        sp.GetRequiredService<BlazorApp.Api.Services.ICurrentUserService>()
    )
);
// 员工操作日志异常扫描（老收银 + 新收银）：默认关闭，迁移执行并观察后在配置 LegacyEmployeeLogRisk:Enabled 打开；
// 新收银部分另受 LegacyEmployeeLogRisk:PosAuditEnabled（默认开）控制。
builder.Services.Configure<BlazorApp.Api.Features.LegacyEmployeeLogs.Risk.LegacyEmployeeLogRiskOptions>(
    builder.Configuration.GetSection(BlazorApp.Api.Features.LegacyEmployeeLogs.Risk.LegacyEmployeeLogRiskOptions.SectionName));
builder.Services.AddHostedService<BlazorApp.Api.Features.LegacyEmployeeLogs.Risk.LegacyEmployeeLogRiskScanWorker>();
builder.Services.AddScoped<ILinklySettlementQueryService, LinklySettlementQueryService>();
builder.Services.AddSingleton<ILinklySettlementAmountParser, LinklySettlementAmountParser>();
builder.Services.AddSingleton<LinklySettlementExcelExporter>();
// 卡付款对账异常只读查询：异常表由 Hbpos.Api 建表并写入（订单同步核对 + 后台对账作业），后台只读。
builder.Services.AddScoped<ICardTenderReconciliationQueryService, CardTenderReconciliationQueryService>();
// 日结记录只读查询：日结在 POSM 库（表由 Hbpos.Api 启动时创建，后台不建表），门店名称与时区在 HBweb 门店表。
builder.Services.AddScoped<BlazorApp.Api.Services.DailyCloses.IDailyCloseQueryService>(sp =>
    new BlazorApp.Api.Services.DailyCloses.DailyCloseQueryService(
        sp.GetRequiredService<POSMSqlSugarContext>().Db,
        sp.GetRequiredService<SqlSugarContext>().Db,
        sp.GetRequiredService<ICurrentUserManageableStoreScopeService>(),
        sp.GetRequiredService<IHttpContextAccessor>(),
        sp.GetRequiredService<ILogger<BlazorApp.Api.Services.DailyCloses.DailyCloseQueryService>>()
    )
);
builder.Services.AddScoped<ApplicationLogService>(sp =>
{
    var context = sp.GetRequiredService<SqlSugarContext>();
    var options = sp.GetRequiredService<Microsoft.Extensions.Options.IOptions<ApplicationLoggingOptions>>();
    var logger = sp.GetRequiredService<ILogger<ApplicationLogService>>();
    var queue = sp.GetRequiredService<IApplicationLogQueue>();
    return new ApplicationLogService(context.Db, options, logger, queue);
});
builder.Services.AddScoped(typeof(IRepository<>), typeof(SqlSugarRepository<>));
builder.Services.AddScoped<IStoreRetailPriceRepository, StoreRetailPriceRepository>();

builder.Services.AddScoped<MigrationScripts>(sp =>
{
    var context = sp.GetRequiredService<SqlSugarContext>();
    var logger = sp.GetRequiredService<ILogger<MigrationScripts>>();
    var loggerFactory = sp.GetRequiredService<ILoggerFactory>();
    var currentUser = sp.GetRequiredService<ICurrentUserService>();
    return new MigrationScripts(context.Db, logger, loggerFactory, currentUser);
});

// PostgreSQL数据库上下文（每请求一个实例）
builder.Services.AddScoped<PostgresSqlSugarContext>(provider =>
{
    var configuration = provider.GetRequiredService<IConfiguration>();
    var connectionString = configuration.GetConnectionString("PostgresConnection")!;
    var logger = provider.GetRequiredService<ILogger<PostgresSqlSugarContext>>();
    return new PostgresSqlSugarContext(connectionString, logger, configuration);
});

// 🔄 数据同步服务
builder.Services.AddScoped<DataSyncService>(); // 数据同步服务
builder.Services.AddScoped<PostgresDataSyncService>(); // PostgreSQL数据同步服务

// --------------------- AutoMapper配置 ---------------------
// 注册AutoMapper服务，自动扫描程序集中所有继承自Profile的类
// AutoMapper可以大大简化数据传输对象和领域模型之间的转换代码
// 例如：UserDto -> User, CreateOrderDto -> Order 等
// 注册AutoMapper服务，自动扫描程序集中所有继承自Profile的类
builder.Services.AddAutoMapper(cfg => { }, typeof(MappingProfile).Assembly);

// 🔧 业务服务层 - 使用作用域模式（Scoped）
// 作用域：每个HTTP请求创建一次实例，请求结束时销毁
// 适合包含状态或需要事务管理的业务服务
builder.Services.AddScoped<IAuthService, AuthService>(); // 认证服务
builder.Services.AddScoped<IAuthSessionValidator, AuthSessionValidator>(); // access token 会话有效性校验
builder.Services.AddScoped<BrowserExtensionSessionGrantService>(); // 网站 Cookie 会话与扩展短期令牌交换
builder.Services.AddScoped<IMobileDeviceActivationService, MobileDeviceActivationService>();
builder.Services.AddScoped<
    IMobileDeviceActivationCodeManagementService,
    MobileDeviceActivationCodeManagementService
>();
builder.Services.AddScoped<IMobileDeviceAccountTokenIssuer, MobileDeviceAccountTokenIssuer>();
builder.Services.AddSingleton<IClientIpResolver, ClientIpResolver>(); // 登录公网 IP 解析
builder.Services.AddScoped<INetworkDiagnosticsProbe, NetworkDiagnosticsProbe>(); // 移动端网络测试：数据库往返耗时
builder.Services.AddScoped<IServiceApiTokenService, ServiceApiTokenService>(); // 后台自动化 service API token
builder.Services.AddScoped<IUserService, UserService>(); // 用户管理服务
builder.Services.AddScoped<
    IUserStorePosTerminalPermissionService,
    UserStorePosTerminalPermissionService
>();
builder.Services.AddScoped<IEmployeeProfileService, EmployeeProfileService>(); // 员工个人信息服务
builder.Services.AddScoped<EmployeeMinorComplianceService>(); // 未成年用工档案、家长签署和 HR 审核
builder.Services.AddScoped<MinorEmploymentReminderService>(); // 经理待办只记录提醒，不阻断排班或打卡
builder.Services.AddScoped<IEmployeeMinorDocumentStore, CosEmployeeMinorDocumentStore>();
builder.Services.Configure<MinorEmploymentOptions>(builder.Configuration.GetSection(MinorEmploymentOptions.SectionName));
builder.Services.AddScoped<IMinorGuardianEmailSender, MinorGuardianEmailSender>(); // 监护人签署链接与验证码邮件，复用发票邮箱的公司 SMTP 账号
builder.Services.Configure<BlazorApp.Api.Services.Sms.SmsOptions>(builder.Configuration.GetSection(BlazorApp.Api.Services.Sms.SmsOptions.SectionName)); // 短信通道配置：总闸默认关，密钥只从服务器 .env 注入
builder.Services.AddHttpClient<BlazorApp.Api.Services.Sms.ISmsGateway, BlazorApp.Api.Services.Sms.ClickSendSmsGateway>(client => client.Timeout = TimeSpan.FromSeconds(15)); // 短信服务商（ClickSend REST），换服务商只改这一行
builder.Services.AddScoped<BlazorApp.Api.Services.Sms.ISmsSender, BlazorApp.Api.Services.Sms.SmsSender>(); // 短信发送：总闸、澳洲手机号规范化、按号与全站限流、发送记录
builder.Services.AddScoped<IAccountPasswordEmailSender, AccountPasswordEmailSender>(); // 员工设置 / 找回密码验证码邮件，同样复用发票邮箱的公司 SMTP 账号
builder.Services.AddScoped<IPasswordResetService, PasswordResetService>(); // 员工邮箱验证码设置 / 找回密码
// 员工通知（后台用模板给员工发邮件 / 短信；首个模板「账号已开通」发放随机密码）：
// 接口只判断和入队，逐人发送由 StaffNotificationBackgroundService 完成。表由迁移 20261106.001-staff-notification 创建，须先执行 --schema=migrate 再部署。
builder.Services.Configure<BlazorApp.Api.Services.StaffNotifications.StaffNotificationOptions>(builder.Configuration.GetSection(BlazorApp.Api.Services.StaffNotifications.StaffNotificationOptions.SectionName)); // 下载链接公开基址，默认生产域名，不配也能用
builder.Services.AddSingleton<BlazorApp.Api.Services.StaffNotifications.StaffNotificationSignal>(); // 入队后叫醒后台任务
builder.Services.AddSingleton<BlazorApp.Api.Services.StaffNotifications.IStaffNotificationSignal>(sp => sp.GetRequiredService<BlazorApp.Api.Services.StaffNotifications.StaffNotificationSignal>());
builder.Services.AddScoped<BlazorApp.Api.Services.StaffNotifications.IStaffNotificationTemplateService, BlazorApp.Api.Services.StaffNotifications.StaffNotificationTemplateService>();
builder.Services.AddScoped<BlazorApp.Api.Services.StaffNotifications.IStaffNotificationLinkProvider, BlazorApp.Api.Services.StaffNotifications.StaffNotificationLinkProvider>();
builder.Services.AddScoped<BlazorApp.Api.Services.StaffNotifications.IStaffNotificationService, BlazorApp.Api.Services.StaffNotifications.StaffNotificationService>();
builder.Services.AddScoped<BlazorApp.Api.Services.StaffNotifications.StaffNotificationDispatcher>();
builder.Services.AddHostedService<BlazorApp.Api.Services.StaffNotifications.StaffNotificationBackgroundService>();
builder.Services.AddSingleton<ILoginAttemptLimiter>(_ => new LoginAttemptLimiter()); // 登录失败限流（进程内计数，必须单例才能跨请求累计；账号 5 次 / IP 100 次 / 15 分钟）
builder.Services.AddScoped<IAccountEmailChangeService, AccountEmailChangeService>(); // 员工绑定 / 更换账号邮箱（验证码发到新邮箱）
builder.Services.AddHttpClient("minor-employment-documents");
builder.Services.AddScoped<EmployeeProfileSensitiveChangeService>();
builder.Services.AddScoped<EmployeeProfileManagedService>(); // 员工个人信息维护（Web / 移动端共用，按分店范围）
builder.Services.AddScoped<EmployeeProfileMediaService>();
// 员工真实头像：现场拍 → 自动检查 → 店长或管理员审核。配置节 EmployeeAvatar，默认关；
// 表由迁移 20261227.001-employee-avatar-submission 创建，须先执行 --schema=migrate 再部署。
builder.Services.Configure<BlazorApp.Api.Features.EmployeeAvatars.EmployeeAvatarOptions>(
    builder.Configuration.GetSection(BlazorApp.Api.Features.EmployeeAvatars.EmployeeAvatarOptions.SectionName)
);
builder.Services.AddHttpClient(
    BlazorApp.Api.Features.EmployeeAvatars.CosEmployeeAvatarStore.HttpClientName,
    client => client.Timeout = TimeSpan.FromSeconds(30)
);
builder.Services.AddSingleton<
    BlazorApp.Api.Features.EmployeeAvatars.IEmployeeAvatarPhotoInspector,
    BlazorApp.Api.Features.EmployeeAvatars.EmployeeAvatarPhotoInspector
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.EmployeeAvatars.IEmployeeAvatarStore,
    BlazorApp.Api.Features.EmployeeAvatars.CosEmployeeAvatarStore
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.EmployeeAvatars.IChatReachChecker,
    BlazorApp.Api.Features.EmployeeAvatars.ChatReachChecker
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.EmployeeAvatars.IEmployeeAvatarNotifier,
    BlazorApp.Api.Features.EmployeeAvatars.EmployeeAvatarNotifier
>();
builder.Services.AddScoped<BlazorApp.Api.Features.EmployeeAvatars.EmployeeAvatarService>();
builder.Services.AddHostedService<BlazorApp.Api.Features.EmployeeAvatars.EmployeeAvatarCleanupBackgroundService>();
builder.Services.AddScoped<EmployeeCashierBarcodeService>();
builder.Services.AddScoped<StoreUserCashierBarcodeService>();
builder.Services.AddHostedService<EmployeeImageUploadCleanupBackgroundService>();
builder.Services.AddScoped<IRoleService, RoleService>(); // 角色管理服务
builder.Services.AddScoped<IStoreService, StoreService>(); // 分店管理服务
builder.Services.AddScoped<StoreSyncService>(); // 分店数据同步服务
builder.Services.AddScoped<BlazorApp.Api.Services.StoreReceiptProfiles.IStoreReceiptProfileService, BlazorApp.Api.Services.StoreReceiptProfiles.StoreReceiptProfileService>(); // 门店小票资料下发（快照 / 设备应用情况）
builder.Services.AddScoped<BlazorApp.Api.Services.StoreLocations.IStoreLocationService, BlazorApp.Api.Services.StoreLocations.StoreLocationService>(); // 分店位置（打卡距离判断用）
builder.Services.AddScoped<BlazorApp.Api.Services.ProductCaseCodes.IProductCaseCodeService, BlazorApp.Api.Services.ProductCaseCodes.ProductCaseCodeService>(); // 外箱箱码的件数（扫箱码时自动填）
builder.Services.AddScoped<BlazorApp.Api.Services.PosApiEntry.IPosApiEntryService, BlazorApp.Api.Services.PosApiEntry.PosApiEntryService>(); // 收银端 POS API 入口按分店设置（首选入口 + 设备实际入口统计）
builder.Services.AddScoped<BlazorApp.Api.Services.PosApiEntry.IPosApiEntryUsageService, BlazorApp.Api.Services.PosApiEntry.PosApiEntryUsageService>(); // 收银端 POS API 入口按日 / 周 / 月用量统计（只读，数据由 Hbpos.Api 写入 PosApiEntryUsageDaily）
// 主 API（Web 后台 + 员工 App）入口用量统计：进程内计数器（单例）+ 每 60 秒批量落库的后台服务 + 只读查询（迁移 20261027.001 建表）。
builder.Services.AddSingleton<BlazorApp.Api.Services.MainApiEntry.MainApiEntryUsageCounter>();
builder.Services.AddScoped<BlazorApp.Api.Services.MainApiEntry.IMainApiEntryUsageWriter, BlazorApp.Api.Services.MainApiEntry.SqlSugarMainApiEntryUsageWriter>();
builder.Services.AddHostedService<BlazorApp.Api.Services.MainApiEntry.MainApiEntryUsageFlushService>();
builder.Services.AddScoped<BlazorApp.Api.Services.MainApiEntry.IMainApiEntryUsageService, BlazorApp.Api.Services.MainApiEntry.MainApiEntryUsageService>();
// MYOB 对接阶段 0（方案 docs/plans/2026-10-27-myob-payroll-integration.md）：OAuth 连接、token 加密与分店映射（迁移 20261027.002 建表）。
builder.Services.Configure<BlazorApp.Api.Services.Myob.MyobOptions>(
    builder.Configuration.GetSection(BlazorApp.Api.Services.Myob.MyobOptions.SectionName));
builder.Services.AddSingleton<BlazorApp.Api.Security.MyobSecretProtector>(sp =>
    BlazorApp.Api.Security.MyobDataProtection.CreateProtector(sp.GetRequiredService<IDataProtectionProvider>()));
builder.Services.AddHttpClient<BlazorApp.Api.Services.Myob.IMyobApiClient, BlazorApp.Api.Services.Myob.MyobApiClient>(
    client => client.Timeout = TimeSpan.FromSeconds(30));
builder.Services.AddScoped<BlazorApp.Api.Services.Myob.IMyobTokenProvider, BlazorApp.Api.Services.Myob.MyobTokenProvider>();
builder.Services.AddScoped<BlazorApp.Api.Services.Myob.IMyobConnectionService, BlazorApp.Api.Services.Myob.MyobConnectionService>();
builder.Services.AddScoped<BlazorApp.Api.Services.Myob.IMyobEmployeeDirectory, BlazorApp.Api.Services.Myob.MyobEmployeeDirectory>();
builder.Services.AddScoped<BlazorApp.Api.Services.Myob.IMyobEmployeeBindingService, BlazorApp.Api.Services.Myob.MyobEmployeeBindingService>();
// 「MYOB 有、我方没有」的我方建档：建账号复用门店员工建档服务，再人工绑定这张卡。
builder.Services.AddScoped<BlazorApp.Api.Services.Myob.IMyobEmployeeCreateService, BlazorApp.Api.Services.Myob.MyobEmployeeCreateService>();
// 从 MYOB 同步资料到我方（迁移 20261029.001 建批次表）：银行账户单独拉取与缓存，不拖累员工名册。
builder.Services.AddScoped<BlazorApp.Api.Services.Myob.IMyobEmployeePaymentSource, BlazorApp.Api.Services.Myob.MyobEmployeePaymentSource>();
builder.Services.AddScoped<BlazorApp.Api.Services.Myob.IMyobEmployeeSyncService, BlazorApp.Api.Services.Myob.MyobEmployeeSyncService>();
builder.Services.AddScoped<BlazorApp.Api.Services.Myob.IMyobPayrollEmployerService, BlazorApp.Api.Services.Myob.MyobPayrollEmployerService>();
builder.Services.AddScoped<BlazorApp.Api.Services.Myob.IMyobPayCategoryService, BlazorApp.Api.Services.Myob.MyobPayCategoryService>();
// 商品陈列图（迁移 20261104.001-planogram 建表）：货架 / 挂钩型号、商品陈列参数与陈列方案（批 2），陈列专用图的上传签名。
builder.Services.AddScoped<BlazorApp.Api.Services.Planogram.PlanogramDisplayImageService>();
builder.Services.AddScoped<BlazorApp.Api.Services.Planogram.IPlanogramModelService, BlazorApp.Api.Services.Planogram.PlanogramModelService>();
builder.Services.AddScoped<BlazorApp.Api.Services.Planogram.IProductDisplaySpecService, BlazorApp.Api.Services.Planogram.ProductDisplaySpecService>();
builder.Services.AddScoped<BlazorApp.Api.Services.Planogram.IPlanogramPlanService, BlazorApp.Api.Services.Planogram.PlanogramPlanService>();
// 陈列图价签的附加信息：供货状态（下架 / 断货）与区间销量，只读。
builder.Services.AddScoped<BlazorApp.Api.Services.Planogram.IPlanogramProductInsightService, BlazorApp.Api.Services.Planogram.PlanogramProductInsightService>();
// 陈列图设计器里就地改价 / 打折 / 改等级之前看的定价现状，只读；修改仍走仓库商品、价格任务、商品等级各自的原接口。
builder.Services.AddScoped<BlazorApp.Api.Services.Planogram.IPlanogramProductPricingService, BlazorApp.Api.Services.Planogram.PlanogramProductPricingService>();
// 工资供数：与工资表同一个考勤服务实例（同一请求内共用同一个 DbContext / 缓存）。
builder.Services.AddScoped<BlazorApp.Api.Services.Myob.IAttendancePayrollPushSource>(sp =>
    (BlazorApp.Api.Services.Myob.IAttendancePayrollPushSource)sp.GetRequiredService<IAttendanceReactService>());
builder.Services.AddScoped<BlazorApp.Api.Services.Myob.IMyobTimesheetPreviewService, BlazorApp.Api.Services.Myob.MyobTimesheetPreviewService>();
builder.Services.AddScoped<BlazorApp.Api.Services.Myob.IMyobTimesheetPlanSource>(sp =>
    (BlazorApp.Api.Services.Myob.IMyobTimesheetPlanSource)sp.GetRequiredService<BlazorApp.Api.Services.Myob.IMyobTimesheetPreviewService>()); // 推送与预览共用同一段规划代码
builder.Services.AddScoped<BlazorApp.Api.Services.Myob.IMyobTimesheetPushService, BlazorApp.Api.Services.Myob.MyobTimesheetPushService>(); // Timesheet 推送 / 撤销（总闸默认关）
// 从 MYOB 同步转账时薪到个人时薪表（docs/plans/2026-11-16-myob-hourly-rate-sync.md，无迁移）：
// 时薪属于敏感数据，所以和员工名册分开拉取、分开缓存；写入经 IAttendanceReactService.CreatePayRateAsync，不另写校验。
builder.Services.AddScoped<BlazorApp.Api.Services.Myob.IMyobEmployeeWageSource, BlazorApp.Api.Services.Myob.MyobEmployeeWageSource>();
builder.Services.AddScoped<BlazorApp.Api.Services.Myob.IMyobPayRateSyncService, BlazorApp.Api.Services.Myob.MyobPayRateSyncService>();
builder.Services.AddScoped<BlazorApp.Api.Services.Myob.IMyobPayslipPermissionChecker, BlazorApp.Api.Services.Myob.RoleServicePayslipPermissionChecker>();
builder.Services.AddScoped<BlazorApp.Api.Services.Myob.IMyobPayslipEmailSender, BlazorApp.Api.Services.Myob.MyobPayslipEmailSender>(); // 工资单 PDF 邮件，复用发票邮箱的公司 SMTP 账号
builder.Services.AddScoped<BlazorApp.Api.Services.Myob.IMyobPayslipSyncService, BlazorApp.Api.Services.Myob.MyobPayslipSyncService>(); // 工资单从 MYOB 同步到本地快照表（租约防并发）
builder.Services.AddScoped<BlazorApp.Api.Services.Myob.IMyobPayslipService, BlazorApp.Api.Services.Myob.MyobPayslipService>();
builder.Services.AddHostedService<BlazorApp.Api.Services.Myob.MyobPayslipSyncWorker>(); // 悉尼 0/8/12/15/18/21 点整点自动同步；MYOB 未配置时不启动
builder.Services.AddScoped<SeedDataService>(); // 种子数据初始化服务
builder.Services.AddScoped<IDataInitializationService, DataInitializationService>(); // 数据初始化服务
builder.Services.Configure<InvoiceEmailOptions>(builder.Configuration.GetSection("InvoiceEmail"));
builder.Services.Configure<EasWebhookOptions>(builder.Configuration.GetSection("EasWebhook"));
builder.Services.Configure<MobileAppBuildOptions>(
    builder.Configuration.GetSection(MobileAppBuildOptions.SectionName)
);
builder.Services.Configure<AppUpdatePolicyOptions>(
    builder.Configuration.GetSection("AppUpdatePolicy")
);
builder.Services.Configure<BrowserExtensionOptions>(
    builder.Configuration.GetSection(BrowserExtensionOptions.SectionName)
);
builder.Services.Configure<RemoteMaintenanceOptions>(
    builder.Configuration.GetSection(RemoteMaintenanceOptions.SectionName));
builder.Services.AddScoped<RemoteMaintenanceService>();
// 安卓平板「设备管家」：公司版 RustDesk 安装包直接复用远程维护的配置与就绪校验。
builder.Services.AddScoped<
    BlazorApp.Api.Services.DeviceAgent.IDeviceAgentRustdeskArtifactProvider,
    BlazorApp.Api.Services.DeviceAgent.RemoteMaintenanceRustdeskArtifactProvider
>();
// 管家自己的安装包（给受管平板升级管家用）按 DeviceAgent 配置读；单例是为了让整包 SHA-256 只算一次。
builder.Services.Configure<BlazorApp.Api.Services.DeviceAgent.DeviceAgentOptions>(
    builder.Configuration.GetSection(BlazorApp.Api.Services.DeviceAgent.DeviceAgentOptions.SectionName));
builder.Services.AddSingleton<
    BlazorApp.Api.Services.DeviceAgent.IDeviceAgentSelfArtifactProvider,
    BlazorApp.Api.Services.DeviceAgent.ConfiguredDeviceAgentSelfArtifactProvider
>();
// 查找设备的「有新指令」信号：下指令的请求与平板挂着的长轮询在不同请求作用域里，必须是单例才能互相叫醒。
builder.Services.AddSingleton<BlazorApp.Api.Services.DeviceAgent.DeviceAgentCommandSignal>();
// 查找设备 · 远程拍照：照片只放 COS 私有对象（x-cos-acl: private 参与签名），浏览器与平板都只经主后台存取。
builder.Services.AddHttpClient(BlazorApp.Api.Services.DeviceAgent.CosDeviceAgentPhotoStore.HttpClientName, client =>
    client.Timeout = TimeSpan.FromSeconds(30));
builder.Services.AddScoped<
    BlazorApp.Api.Services.DeviceAgent.IDeviceAgentPhotoStore,
    BlazorApp.Api.Services.DeviceAgent.CosDeviceAgentPhotoStore
>();
builder.Services.AddScoped<BlazorApp.Api.Services.DeviceAgent.IDeviceAgentService>(sp =>
    new BlazorApp.Api.Services.DeviceAgent.DeviceAgentService(
        sp.GetRequiredService<SqlSugarContext>().Db,
        sp.GetRequiredService<BlazorApp.Api.Services.DeviceAgent.IDeviceAgentRustdeskArtifactProvider>(),
        sp.GetRequiredService<BlazorApp.Api.Services.DeviceAgent.IDeviceAgentSelfArtifactProvider>(),
        sp.GetRequiredService<ILogger<BlazorApp.Api.Services.DeviceAgent.DeviceAgentService>>(),
        sp.GetRequiredService<TimeProvider>(),
        sp.GetRequiredService<BlazorApp.Api.Services.DeviceAgent.DeviceAgentCommandSignal>(),
        sp.GetRequiredService<BlazorApp.Api.Services.DeviceAgent.IDeviceAgentPhotoStore>(),
        // 通知发布器（与本服务同一个请求作用域、同一个数据库连接）：远程拍照第 2 期照片传回后推送给下指令的人；电池告警即时推送与悉尼 8 点汇总；
        // 丢失模式的已锁定、重新联网、自动照片。
        sp.GetRequiredService<BlazorApp.Api.Features.Notifications.INotificationPublisher>(),
        sp.GetRequiredService<BlazorApp.Api.Security.DeviceAgentLostPinProtector>(),
        // 自动照片的通知只发给同时能看照片的人，要自己把两批人展开取交集。
        sp.GetRequiredService<BlazorApp.Api.Features.Notifications.INotificationRecipientResolver>(),
        // 收银端登记表在 POSM 库：设备列表拿平板报的收银端 ID 去对登记状态。
        new BlazorApp.Api.Services.DeviceAgent.PosmDeviceAgentCashierRegisterSource(
            sp.GetRequiredService<POSMSqlSugarContext>().Db)
    ));
// 设备管家电池监控每日任务：悉尼 04:10 后重算日汇总、跑长期规则、清理过期样本 / 告警 / 位置；
// 同一拍里接着删收到满 30 天且没保全的远程照片（依赖迁移 20261206.004）；08:00 后发电池汇总通知（依赖迁移 20261206.005 的权限码）。
// 配置节 DeviceAgentBatteryDaily:Enabled 可临时停掉；依赖迁移 20261206.003 的三张表。
builder.Services.AddHostedService<BlazorApp.Api.Services.DeviceAgent.DeviceAgentBatteryDailyWorker>();
builder.Services.AddScoped<RemoteMaintenanceSchemaReadiness>();
builder.Services.AddScoped<IRustDeskCompatService, RustDeskCompatService>();
builder.Services.AddScoped<RustDeskCompatSchemaReadiness>();
builder.Services
    .AddOptions<PosHandheldUpdatePolicyOptions>()
    .Bind(builder.Configuration.GetSection("PosHandheldUpdatePolicy"))
    .ValidateOnStart();
builder.Services.AddSingleton<
    Microsoft.Extensions.Options.IValidateOptions<PosHandheldUpdatePolicyOptions>,
    PosHandheldUpdatePolicyOptionsValidator
>();
builder.Services.AddScoped<IInvoiceEmailSettingsService, InvoiceEmailSettingsService>();
builder.Services.AddScoped<IInvoiceEmailService, InvoiceEmailService>();
builder.Services.AddScoped<PaymentTerminalSettingsService>();
builder.Services.AddScoped<EmergencyLoginGrantService>();
builder.Services.AddScoped<EmergencyLoginKeyManagementService>();
builder.Services.AddHttpClient<TencentCosMobileAppBuildArtifactMirror>()
    .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false });
builder.Services.AddScoped<IMobileAppBuildArtifactMirror>(sp =>
    sp.GetRequiredService<TencentCosMobileAppBuildArtifactMirror>()
);
// 商品图片版本号：HEAD 探测 COS 图片修改时间；禁止跳转，防止白名单域名 302 到内网。
builder.Services.AddHttpClient<ProductImageVersionService>()
    .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false });
builder.Services.AddScoped<IChinaSupplierService, ChinaSupplierService>(); // 国内供应商管理服务
builder.Services.AddScoped<IDomesticSupplierService, DomesticSupplierService>(); // 义乌采购国内供应商服务
builder.Services.AddScoped<IWarehouseCategoryService, WarehouseCategoryService>(); // 仓库分类服务
builder.Services.AddScoped<IProductService, ProductService>(); // 商品服务
builder.Services.AddScoped<IProductStoreSyncService, ProductStoreSyncService>(); // 商品分店同步服务
builder.Services.AddScoped<IWarehouseProductService, WarehouseProductService>(); // 仓库商品服务
builder.Services.AddScoped<ILocationService, LocationService>(); // 位置服务
builder.Services.AddScoped<IProductLocationService, ProductLocationService>(); // 商品位置服务
builder.Services.AddScoped<ICartService, CartService>(); // 购物车服务
builder.Services.AddScoped<IContainerService, ContainerService>(); // 货柜服务（旧版）
builder.Services.AddScoped<IYiwuContainerService, YiwuContainerService>();
builder.Services.AddScoped<ContainerExportService>(); // 义乌货柜服务
builder.Services.AddScoped<ITranslationService, TranslationService>(); // 翻译服务
// 看图生成英文商品名（Claude）：密钥走环境变量 ProductVision__Anthropic__ApiKey；未配置时自动退回文字翻译。
builder.Services.Configure<BlazorApp.Api.Features.ProductDescriptions.ProductImageDescriptionOptions>(
    builder.Configuration.GetSection(BlazorApp.Api.Features.ProductDescriptions.ProductImageDescriptionOptions.SectionName)
);
// 商品图片下载客户端：只连公网地址（每次连接都校验 IP），总时限由服务按配置控制。
builder.Services.AddHttpClient(
        BlazorApp.Api.Features.ProductDescriptions.ProductImageFetcher.HttpClientName,
        client => client.Timeout = TimeSpan.FromSeconds(30)
    )
    .ConfigurePrimaryHttpMessageHandler(BlazorApp.Api.Features.ProductDescriptions.ProductImageFetcher.CreatePrimaryHandler);
builder.Services.AddSingleton<
    BlazorApp.Api.Features.ProductDescriptions.IProductImageFetcher,
    BlazorApp.Api.Features.ProductDescriptions.ProductImageFetcher
>();
builder.Services.AddSingleton<
    BlazorApp.Api.Features.ProductDescriptions.IProductVisionClient,
    BlazorApp.Api.Features.ProductDescriptions.ClaudeProductVisionClient
>();
// 查哪些商品是拆开单卖的套装（英文名只写单件）。
builder.Services.AddScoped<
    BlazorApp.Api.Features.ProductDescriptions.ISeparatelySoldSetLookup,
    BlazorApp.Api.Features.ProductDescriptions.SeparatelySoldSetLookup
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.ProductDescriptions.IProductImageDescriptionService,
    BlazorApp.Api.Features.ProductDescriptions.ProductImageDescriptionService
>();
builder.Services.AddScoped<IYiwuOrderService, YiwuOrderService>(); // 义乌订单服务
builder.Services.AddScoped<IPostgreSqlService, PostgreSqlService>(); // PostgreSQL数据库服务
builder.Services.AddScoped<IProductPrefixCodeService, ProductPrefixCodeService>(); // 商品前缀管理服务
builder.Services.AddScoped<IDomesticProductService, DomesticProductService>(); // 国内商品管理服务
builder.Services.AddScoped<IDomesticSetProductService, DomesticSetProductService>(); // 套装商品管理服务
builder.Services.AddScoped<ItemBarcodeService>(); // 货号条码生成服务
builder.Services.AddScoped<IDomesticProductCreationService, DomesticProductCreationService>(); // 国内商品货号条码批量创建服务
builder.Services.AddScoped<IDomesticSetTemplateService, DomesticSetTemplateService>(); // 国内套装模板服务
builder.Services.AddScoped<IAutoPricingService, AutoPricingService>(); // 自动定价计算服务
builder.Services.AddScoped<IVersionInfoService, VersionInfoService>(); // 版本管理服务
builder.Services.AddHttpClient<IAppleAppStoreLookupClient, AppleAppStoreLookupClient>(client =>
{
    client.BaseAddress = new Uri("https://itunes.apple.com/");
    client.Timeout = TimeSpan.FromSeconds(10);
});
builder.Services.AddScoped<IIosAppStoreReleaseService>(sp =>
{
    var context = sp.GetRequiredService<SqlSugarContext>();
    return new IosAppStoreReleaseService(
        context.Db,
        sp.GetRequiredService<IAppleAppStoreLookupClient>(),
        sp.GetRequiredService<
            Microsoft.Extensions.Options.IOptions<AppUpdatePolicyOptions>
        >(),
        sp.GetRequiredService<ILogger<IosAppStoreReleaseService>>()
    );
});
builder.Services.AddScoped<INativeAppUpdatePolicyService>(sp =>
{
    var context = sp.GetRequiredService<SqlSugarContext>();
    return new NativeAppUpdatePolicyService(
        context.Db,
        sp.GetRequiredService<ILogger<NativeAppUpdatePolicyService>>()
    );
});
builder.Services.AddScoped<IMobileAndroidNativeUpdatePolicyService>(sp =>
{
    var context = sp.GetRequiredService<SqlSugarContext>();
    // 公开安卓包筛选复用 MobileAppBuildService，与匿名 android-latest 保持同一口径。
    return new MobileAndroidNativeUpdatePolicyService(
        context.Db,
        sp.GetRequiredService<IMobileAppBuildService>(),
        sp.GetRequiredService<ILogger<MobileAndroidNativeUpdatePolicyService>>(),
        sp.GetRequiredService<
            Microsoft.Extensions.Options.IOptions<MobileAppBuildOptions>
        >()
    );
});
builder.Services.AddScoped<IPosIpadAndroidNativeUpdatePolicyService>(sp =>
{
    var context = sp.GetRequiredService<SqlSugarContext>();
    // 安卓 Pad POS 与 Mobile 安卓共用同一套最低构建号逻辑，只换 PolicyKey 与公开包 AppKey（pos-ipad）。
    return new PosIpadAndroidNativeUpdatePolicyService(
        context.Db,
        sp.GetRequiredService<IMobileAppBuildService>(),
        sp.GetRequiredService<ILogger<PosIpadAndroidNativeUpdatePolicyService>>(),
        // 按设备灰度需要读 POSM 的设备注册表。
        sp.GetRequiredService<POSMSqlSugarContext>().Db
    );
});
builder.Services.AddScoped<IAppOtaReleaseService>(sp =>
{
    var context = sp.GetRequiredService<SqlSugarContext>();
    return new AppOtaReleaseService(
        context.Db,
        sp.GetRequiredService<
            Microsoft.Extensions.Options.IOptions<EasWebhookOptions>
        >(),
        sp.GetRequiredService<ILogger<AppOtaReleaseService>>()
    );
});
builder.Services.AddScoped<IMobileOtaPolicyService>(sp =>
{
    var context = sp.GetRequiredService<SqlSugarContext>();
    return new MobileOtaPolicyService(
        context.Db,
        sp.GetRequiredService<ILogger<MobileOtaPolicyService>>()
    );
});
builder.Services.AddScoped<IPosIpadOtaPolicyService>(sp =>
{
    var context = sp.GetRequiredService<SqlSugarContext>();
    return new PosIpadOtaPolicyService(
        context.Db,
        sp.GetRequiredService<ILogger<PosIpadOtaPolicyService>>(),
        // 设备覆盖层需要读 POSM 的设备注册表。
        sp.GetRequiredService<POSMSqlSugarContext>().Db
    );
});
builder.Services.AddScoped<IPosHandheldUpdatePolicyService>(sp =>
{
    var context = sp.GetRequiredService<SqlSugarContext>();
    return new PosHandheldUpdatePolicyService(
        context.Db,
        sp.GetRequiredService<
            Microsoft.Extensions.Options.IOptions<PosHandheldUpdatePolicyOptions>
        >(),
        sp.GetRequiredService<
            Microsoft.Extensions.Options.IOptions<EasWebhookOptions>
        >(),
        sp.GetRequiredService<ILogger<PosHandheldUpdatePolicyService>>()
    );
});
builder.Services.AddScoped<IPosHandheldOtaLegacyBackfillService>(sp =>
{
    var context = sp.GetRequiredService<SqlSugarContext>();
    return new PosHandheldOtaLegacyBackfillService(
        context.Db,
        sp.GetRequiredService<
            Microsoft.Extensions.Options.IOptions<PosHandheldUpdatePolicyOptions>
        >(),
        sp.GetRequiredService<ILogger<PosHandheldOtaLegacyBackfillService>>()
    );
});
builder.Services.AddScoped<MobileAppBuildService>(sp =>
{
    var context = sp.GetRequiredService<SqlSugarContext>();
    var options = sp.GetRequiredService<Microsoft.Extensions.Options.IOptions<EasWebhookOptions>>();
    var logger = sp.GetRequiredService<ILogger<MobileAppBuildService>>();
    return new MobileAppBuildService(context.Db, options, logger);
}); // Expo EAS APK 构建记录服务
builder.Services.AddScoped<IMobileAppBuildService>(sp =>
    sp.GetRequiredService<MobileAppBuildService>()
);
builder.Services.AddScoped<IPosHandheldUpdateDecisionService, PosHandheldUpdateDecisionService>();
builder.Services.AddScoped<IMobileAppBuildMirrorQueue>(sp =>
    sp.GetRequiredService<MobileAppBuildService>()
);
builder.Services.AddHostedService<MobileAppBuildMirrorBackgroundService>();
builder.Services.AddScoped<WpfAppReleaseService>(sp =>
{
    var context = sp.GetRequiredService<SqlSugarContext>();
    var posmContext = sp.GetRequiredService<POSMSqlSugarContext>();
    var uploadService = sp.GetRequiredService<TencentCloudUploadService>();
    var logger = sp.GetRequiredService<ILogger<WpfAppReleaseService>>();
    return new WpfAppReleaseService(context.Db, uploadService, logger, posmContext.Db);
}); // WPF 客户端安装包发布与更新策略服务
builder.Services.AddScoped<IWpfAppReleaseService>(sp =>
    sp.GetRequiredService<WpfAppReleaseService>()
);
builder.Services.AddScoped<IWpfAppReleaseTargetingService, WpfAppReleaseTargetingService>();
builder.Services.AddScoped<INavigationService, NavigationService>(); // 动态导航菜单服务

// React 专用：仅限 Product 与 WarehouseProduct 的商品检测/更新/新建服务
builder.Services.AddScoped<
    BlazorApp.Api.Interfaces.React.IProductWarehouseReactService,
    BlazorApp.Api.Services.React.ProductWarehouseReactService
>();
builder.Services.AddScoped<
    BlazorApp.Api.Interfaces.React.IWarehouseProductChangeHistoryService,
    BlazorApp.Api.Services.React.WarehouseProductChangeHistoryService
>();
// 分店价格更新通知：汇总收集器按请求隔离；任务服务挂在上面的审计收口上，覆盖所有仓库改价入口。
builder.Services.AddScoped<
    BlazorApp.Api.Interfaces.React.IPriceNotificationSummaryAccessor,
    BlazorApp.Api.Services.React.PriceNotificationSummaryAccessor
>();
builder.Services.AddScoped<
    BlazorApp.Api.Interfaces.React.IStorePriceUpdateTaskService,
    BlazorApp.Api.Services.React.StorePriceUpdateTaskService
>();
builder.Services.AddHostedService<BlazorApp.Api.Services.Background.StorePriceUpdateTaskReconcileWorker>();
// 门店价格更新合并推送（N3-a）：后台按门店合并未通知的任务，经通知平台发布；发布在事务之外，不碰任务服务热路径。
// 表由迁移 20261015.001-store-price-notice 创建；配置节 StorePriceUpdateNotifications（Enabled / IntervalMinutes / MergeWindowMinutes）。
builder.Services.AddHostedService<BlazorApp.Api.Services.Background.StorePriceUpdateNotificationWorker>();
// 分店订货端：暂停供货商品的状态查询与“关注恢复订货”。
builder.Services.AddScoped<
    BlazorApp.Api.Features.SupplyNotices.IStoreProductSupplyService,
    BlazorApp.Api.Features.SupplyNotices.StoreProductSupplyService
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.SupplyNotices.IWarehouseProductSupplyNoticeService,
    BlazorApp.Api.Features.SupplyNotices.WarehouseProductSupplyNoticeService
>();
// 仓库 PDA 订单拣货：拣货记录、一起拣、扫员工码确认拣货人（凭证用应用 DataProtection 密钥环签名）。
builder.Services.AddSingleton<BlazorApp.Api.Features.WarehousePicking.WarehousePickerTicketProtector>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.WarehousePicking.IWarehousePickerService,
    BlazorApp.Api.Features.WarehousePicking.WarehousePickerService
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.WarehousePicking.IWarehousePickingService,
    BlazorApp.Api.Features.WarehousePicking.WarehousePickingService
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.WarehousePicking.IWarehousePickingAssignmentService,
    BlazorApp.Api.Features.WarehousePicking.WarehousePickingAssignmentService
>();
// 上班期间临时权限：店长授予，打卡上班后可用，下班或闭店收回（员工 App 的扫码查询、商品进销、季节商品、价格更新、分店打包）。
builder.Services.AddScoped<
    BlazorApp.Api.Features.TemporaryAccess.IStoreClosingStatusReader,
    BlazorApp.Api.Features.TemporaryAccess.StoreClosingStatusReader
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.TemporaryAccess.ITemporaryAccessService,
    BlazorApp.Api.Features.TemporaryAccess.TemporaryAccessService
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.TemporaryAccess.ITemporaryAccessGrantService,
    BlazorApp.Api.Features.TemporaryAccess.TemporaryAccessGrantService
>();
// 独立群聊服务（另一台机器、自己的 PostgreSQL）用的内部接口：确认登录令牌、人员目录、查在班、只推送。
// 只认用途为 chat-service 的服务令牌；权限码由迁移 20261214.001 入库。
builder.Services.AddScoped<BlazorApp.Api.Features.Chat.ChatAccountReader>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.Chat.IChatTokenVerifier,
    BlazorApp.Api.Features.Chat.ChatTokenVerifier
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.Chat.IChatDirectoryService,
    BlazorApp.Api.Features.Chat.ChatDirectoryService
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.Chat.IChatOnShiftService,
    BlazorApp.Api.Features.Chat.ChatOnShiftService
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.Chat.IChatPushService,
    BlazorApp.Api.Features.Chat.ChatPushService
>();
// 打卡变化通知：配置节 ChatService 的 BaseUrl 和 InternalKey 都配了才发，默认不发。
// 总时限 5 秒、不跟随重定向（请求带共享密钥，不能被带到别的地址）。
builder.Services.Configure<BlazorApp.Api.Features.Chat.ChatServiceOptions>(
    builder.Configuration.GetSection(BlazorApp.Api.Features.Chat.ChatServiceOptions.SectionName)
);
builder.Services.AddHttpClient(
        BlazorApp.Api.Features.Chat.ChatPunchChangeNotifier.HttpClientName,
        client => client.Timeout = TimeSpan.FromSeconds(5)
    )
    .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false });
builder.Services.AddSingleton<BlazorApp.Api.Features.Chat.ChatPunchChangeNotifier>();
builder.Services.AddSingleton<BlazorApp.Api.Features.Chat.IChatPunchChangeNotifier>(sp =>
    sp.GetRequiredService<BlazorApp.Api.Features.Chat.ChatPunchChangeNotifier>());
builder.Services.AddHostedService(sp =>
    sp.GetRequiredService<BlazorApp.Api.Features.Chat.ChatPunchChangeNotifier>());
// 打卡卡片：地址和密钥同上，另外要把 ChatService:PunchCardsEnabled 打开才发，默认不发。
builder.Services.AddSingleton<BlazorApp.Api.Features.Chat.ChatPunchCardSender>();
builder.Services.AddSingleton<BlazorApp.Api.Features.Chat.IChatPunchCardSender>(sp =>
    sp.GetRequiredService<BlazorApp.Api.Features.Chat.ChatPunchCardSender>());
builder.Services.AddHostedService(sp =>
    sp.GetRequiredService<BlazorApp.Api.Features.Chat.ChatPunchCardSender>());
builder.Services.AddHostedService<BlazorApp.Api.Services.Background.AttendanceNotClockedInWorker>();
// 排班同步到门店群顶上那一行：地址和密钥同上，另外要把 ChatService:RosterPinEnabled 打开才发，默认不发。
builder.Services.AddSingleton<BlazorApp.Api.Features.Chat.ChatRosterPinSender>();
builder.Services.AddSingleton<BlazorApp.Api.Features.Chat.IChatRosterPinSender>(sp =>
    sp.GetRequiredService<BlazorApp.Api.Features.Chat.ChatRosterPinSender>());
builder.Services.AddHostedService(sp =>
    sp.GetRequiredService<BlazorApp.Api.Features.Chat.ChatRosterPinSender>());
// 扫码打包（分店 + 总仓）：装箱、封箱、组托盘、去向、店间调货发出与扫码签收、商品位置查询（移动端和 Web 共用）。
builder.Services.AddScoped<
    BlazorApp.Api.Features.Packing.IPackingAccessService,
    BlazorApp.Api.Features.Packing.PackingAccessService
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.Packing.IPackingService,
    BlazorApp.Api.Features.Packing.PackingService
>();
// 调货联动分店库存（分店库存第 4 批）：只对启用了库存的分店记流水，没启用的店调货照旧、什么都不写。
builder.Services.AddScoped<
    BlazorApp.Api.Features.Packing.IPackingTransferStock,
    BlazorApp.Api.Features.Packing.PackingTransferStock
>();
// 仓库配货（分店库存第 4 批）：配货矩阵和生成配货单。还没有分店启用库存时入口不显示、接口不开。
// 两张表和权限码由迁移 20270102.003 创建。
builder.Services.AddScoped<
    BlazorApp.Api.Features.StoreAllocation.IStoreAllocationGate,
    BlazorApp.Api.Features.StoreAllocation.StoreAllocationGate
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.StoreAllocation.IStoreAllocationMatrixService,
    BlazorApp.Api.Features.StoreAllocation.StoreAllocationMatrixService
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.StoreAllocation.IStoreAllocationOrderService,
    BlazorApp.Api.Features.StoreAllocation.StoreAllocationOrderService
>();
// 配货矩阵的建议配货量：用订货推荐（第 3 批）的公式、最小订货量和别店好卖，只读。
builder.Services.AddScoped<
    BlazorApp.Api.Features.StoreAllocation.IStoreAllocationSuggestionService,
    BlazorApp.Api.Features.StoreAllocation.StoreAllocationSuggestionService
>();
// 分店库存：按分店启用，没启用的店一切照旧。表由迁移 20270101.002 创建，三个权限码也由它入库。
builder.Services.AddScoped<
    BlazorApp.Api.Features.StoreInventory.IStoreInventoryOnShiftAccess,
    BlazorApp.Api.Features.StoreInventory.StoreInventoryOnShiftAccess
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.StoreInventory.IStoreInventoryAccessService,
    BlazorApp.Api.Features.StoreInventory.StoreInventoryAccessService
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.StoreInventory.IStoreInventoryStockService,
    BlazorApp.Api.Features.StoreInventory.StoreInventoryStockService
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.StoreInventory.IStoreInventoryReceiptQueryService,
    BlazorApp.Api.Features.StoreInventory.StoreInventoryReceiptQueryService
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.StoreInventory.IStoreInventoryReceiptService,
    BlazorApp.Api.Features.StoreInventory.StoreInventoryReceiptService
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.StoreInventory.IStoreInventorySettingsService,
    BlazorApp.Api.Features.StoreInventory.StoreInventorySettingsService
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.StoreInventory.IStoreInventoryMenuGate,
    BlazorApp.Api.Features.StoreInventory.StoreInventoryMenuGate
>();
builder.Services.AddScoped<BlazorApp.Api.Features.StoreInventory.StoreInventoryRefresher>();
builder.Services.AddHostedService<BlazorApp.Api.Services.Background.StoreInventoryWorker>();
// 分店库存第 2 批：盘点、自用损耗和其它出入库、预测校验，以及它们的照片。表由迁移 20270102.001 创建。
builder.Services.AddHttpClient(
    BlazorApp.Api.Features.StoreInventory.CosStoreStockPhotoStore.HttpClientName,
    client => client.Timeout = TimeSpan.FromSeconds(30)
);
builder.Services.AddScoped<
    BlazorApp.Api.Features.StoreInventory.IStoreStockPhotoStore,
    BlazorApp.Api.Features.StoreInventory.CosStoreStockPhotoStore
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.StoreInventory.IStoreStockPhotoService,
    BlazorApp.Api.Features.StoreInventory.StoreStockPhotoService
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.StoreInventory.Stocktake.IStocktakeAreaService,
    BlazorApp.Api.Features.StoreInventory.Stocktake.StocktakeAreaService
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.StoreInventory.Stocktake.IStocktakeCountService,
    BlazorApp.Api.Features.StoreInventory.Stocktake.StocktakeCountService
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.StoreInventory.Stocktake.IStocktakeSubmitService,
    BlazorApp.Api.Features.StoreInventory.Stocktake.StocktakeSubmitService
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.StoreInventory.Stocktake.IStocktakeQueryService,
    BlazorApp.Api.Features.StoreInventory.Stocktake.StocktakeQueryService
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.StoreInventory.Stocktake.IStockForecastCheckService,
    BlazorApp.Api.Features.StoreInventory.Stocktake.StockForecastCheckService
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.StoreInventory.Adjustments.IStockAdjustmentService,
    BlazorApp.Api.Features.StoreInventory.Adjustments.StockAdjustmentService
>();
// 供应商订货推荐（分店库存第 3 批）：只对启用了库存的分店生效。表和权限码 Inventory.Reorder 由迁移 20270102.002 创建。
// 前三个是给别的功能直接调用的：预计日均销量、最小订货量、别店好卖，都不绑定供应商和每天 05:00 那一次运行。
builder.Services.AddScoped<
    BlazorApp.Api.Features.StoreInventory.Reorder.IStoreSalesForecastService,
    BlazorApp.Api.Features.StoreInventory.Reorder.StoreSalesForecastService
>();
builder.Services.AddScoped<BlazorApp.Api.Features.StoreInventory.Reorder.ProductOrderInnerService>();
builder.Services.AddScoped<BlazorApp.Api.Features.StoreInventory.Reorder.IProductOrderInnerService>(sp =>
    sp.GetRequiredService<BlazorApp.Api.Features.StoreInventory.Reorder.ProductOrderInnerService>());
builder.Services.AddScoped<BlazorApp.Api.Features.StoreInventory.Reorder.StoreReorderOpportunityFinder>();
builder.Services.AddScoped<BlazorApp.Api.Features.StoreInventory.Reorder.IStoreReorderOpportunityFinder>(sp =>
    sp.GetRequiredService<BlazorApp.Api.Features.StoreInventory.Reorder.StoreReorderOpportunityFinder>());
builder.Services.AddScoped<
    BlazorApp.Api.Features.StoreInventory.Reorder.IStoreReorderAccessService,
    BlazorApp.Api.Features.StoreInventory.Reorder.StoreReorderAccessService
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.StoreInventory.IStoreGatedMenuEntry,
    BlazorApp.Api.Features.StoreInventory.Reorder.StoreReorderMenuEntry
>();
builder.Services.AddSingleton<BlazorApp.Api.Features.StoreInventory.Reorder.StoreReorderRefreshGate>();
builder.Services.AddScoped<BlazorApp.Api.Features.StoreInventory.Reorder.StoreReorderCalculator>();
builder.Services.AddScoped<BlazorApp.Api.Features.StoreInventory.Reorder.StoreReorderSchedule>();
builder.Services.AddScoped<BlazorApp.Api.Features.StoreInventory.Reorder.StoreReorderQueryService>();
builder.Services.AddScoped<BlazorApp.Api.Features.StoreInventory.Reorder.IStoreReorderQueryService>(sp =>
    sp.GetRequiredService<BlazorApp.Api.Features.StoreInventory.Reorder.StoreReorderQueryService>());
builder.Services.AddScoped<
    BlazorApp.Api.Features.StoreInventory.Reorder.IStoreReorderCommandService,
    BlazorApp.Api.Features.StoreInventory.Reorder.StoreReorderCommandService
>();
builder.Services.AddHostedService<BlazorApp.Api.Services.Background.StoreReorderWorker>();
// 通知平台：统一发布入口 + 站内消息收件箱 + SignalR 实时通道（单实例，分组在内存中）。
builder.Services.AddSignalR();
builder.Services.AddSingleton<
    BlazorApp.Api.Features.Notifications.INotificationRealtimeDispatcher,
    BlazorApp.Api.Features.Notifications.SignalRNotificationRealtimeDispatcher
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.Notifications.INotificationRecipientResolver,
    BlazorApp.Api.Features.Notifications.NotificationRecipientResolver
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.Notifications.INotificationPublisher,
    BlazorApp.Api.Features.Notifications.NotificationPublisher
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.Notifications.IPushOnlyNotificationPublisher,
    BlazorApp.Api.Features.Notifications.NotificationPublisher
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.Notifications.INotificationInboxService,
    BlazorApp.Api.Features.Notifications.NotificationInboxService
>();
// App 系统推送（走 Expo 推送服务，表由迁移 20261017.001-app-push 创建）：令牌注册接口始终可用；
// 发件箱写入与后台发送由配置节 Push:Expo:Enabled 控制，默认关闭（关闭时发布器不写发件箱、后台任务不发任何请求）。
// 后台任务同时遵守 ScheduledTasks:Enabled（临时实例不参与）。部署须先执行 --schema=migrate，最后才打开开关。
builder.Services.Configure<BlazorApp.Api.Features.Notifications.ExpoPushOptions>(
    builder.Configuration.GetSection(BlazorApp.Api.Features.Notifications.ExpoPushOptions.SectionName)
);
builder.Services.AddScoped<
    BlazorApp.Api.Features.Notifications.IAppPushDeviceService,
    BlazorApp.Api.Features.Notifications.AppPushDeviceService
>();
// Expo 推送客户端：总时限 30 秒；不跟随重定向（请求带 Authorization，任何跳转都视为异常）；启用 gzip / deflate 解压（Expo 推荐）。
builder.Services.AddHttpClient(
        BlazorApp.Api.Features.Notifications.ExpoPushSender.HttpClientName,
        client => client.Timeout = TimeSpan.FromSeconds(30)
    )
    .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler
    {
        AllowAutoRedirect = false,
        AutomaticDecompression = System.Net.DecompressionMethods.GZip | System.Net.DecompressionMethods.Deflate,
    });
builder.Services.AddScoped<BlazorApp.Api.Features.Notifications.ExpoPushSender>();
builder.Services.AddHostedService<BlazorApp.Api.Features.Notifications.ExpoPushBackgroundService>();
// 新品到店每日推送（门店本地 8 点，表由迁移 20261015.002-container-new-product-notice 创建）：
// 复用「HB new arrivals」列表的无鉴权查询内核（后台没有请求上下文），只发给该店持有 Container.MobileNewProductsView 的人。
// 默认开启；配置节 ContainerNewProductNotifications.Enabled=false 可整体关闭。部署须先执行 --schema=migrate。
builder.Services.Configure<BlazorApp.Api.Services.Background.ContainerNewProductNotificationOptions>(
    builder.Configuration.GetSection(BlazorApp.Api.Services.Background.ContainerNewProductNotificationOptions.SectionName)
);
builder.Services.AddScoped<
    BlazorApp.Api.Services.React.IContainerNewProductsQuery,
    BlazorApp.Api.Services.React.ContainerNewProductsQuery
>();
builder.Services.AddHostedService<BlazorApp.Api.Services.Background.ContainerNewProductNotificationWorker>();
// 人脸抓拍摄像机后台管理（表由迁移 20261013.001-face-capture 创建，人脸接收服务读取）。
builder.Services.AddScoped<
    BlazorApp.Api.Features.FaceCameras.IFaceCameraAdminService,
    BlazorApp.Api.Features.FaceCameras.FaceCameraAdminService
>();
// 人脸抓拍图片查看：专用私有桶（FaceCapture:Cos），服务端用凭据向 COS 取字节后转发，不向浏览器暴露 COS 地址。
// 未配置桶 / 区域是合法状态（接口返回 503）；密钥缺省时回退 TencentCloud:SecretId/SecretKey，桶与区域绝不回退主桶。
builder.Services.Configure<BlazorApp.Api.Features.FaceCameras.FaceCaptureCosOptions>(
    builder.Configuration.GetSection(BlazorApp.Api.Features.FaceCameras.FaceCaptureCosOptions.SectionName)
);
// 读取总时限 15 秒；不跟随重定向（读取只面向固定的 *.myqcloud.com 域名，任何跳转都视为异常）。
builder.Services.AddHttpClient(
        BlazorApp.Api.Features.FaceCameras.CosFaceImageStore.HttpClientName,
        client => client.Timeout = TimeSpan.FromSeconds(15)
    )
    .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false });
builder.Services.AddSingleton<
    BlazorApp.Api.Features.FaceCameras.IFaceImageStore,
    BlazorApp.Api.Features.FaceCameras.CosFaceImageStore
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.FaceCameras.IFaceCaptureImageService,
    BlazorApp.Api.Features.FaceCameras.FaceCaptureImageService
>();
// 门店人脸比对服务（管理端，表由迁移 20261014.001-face-match 创建）。默认全部关闭：
// 没有 FaceMatch:Tencent 地域 / 管理凭据时管理接口返回 503、后台任务空转；没有任何门店档案时一切照旧。
builder.Services.Configure<BlazorApp.Api.Features.FaceMatch.FaceMatchOptions>(
    builder.Configuration.GetSection(BlazorApp.Api.Features.FaceMatch.FaceMatchOptions.SectionName)
);
builder.Services.AddSingleton<
    BlazorApp.Api.Features.FaceMatch.IFaceMatchSettingsProvider,
    BlazorApp.Api.Features.FaceMatch.FaceMatchSettingsProvider
>();
// 腾讯云人脸识别管理客户端与私有 COS 读写：总时限 15 秒，不跟随重定向（只面向固定域名，任何跳转都视为异常）。
builder.Services.AddHttpClient(
        BlazorApp.Api.Features.FaceMatch.TencentFaceLibrary.HttpClientName,
        client => client.Timeout = TimeSpan.FromSeconds(15)
    )
    .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false });
builder.Services.AddHttpClient(
        BlazorApp.Api.Features.FaceMatch.CosFaceMatchObjectStore.HttpClientName,
        client => client.Timeout = TimeSpan.FromSeconds(15)
    )
    .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false });
builder.Services.AddSingleton<
    BlazorApp.Api.Features.FaceMatch.IFaceLibrary,
    BlazorApp.Api.Features.FaceMatch.TencentFaceLibrary
>();
builder.Services.AddSingleton<
    BlazorApp.Api.Features.FaceMatch.IFaceMatchObjectStore,
    BlazorApp.Api.Features.FaceMatch.CosFaceMatchObjectStore
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.FaceMatch.IFaceMatchAudit,
    BlazorApp.Api.Features.FaceMatch.FaceMatchAudit
>();
builder.Services.AddScoped<
    BlazorApp.Api.Features.FaceMatch.IFaceStoreProfileService,
    BlazorApp.Api.Features.FaceMatch.FaceStoreProfileService
>();
// 员工与名单服务同时以具体类型注册：后台维护任务要调用它们的内部补偿方法。
builder.Services.AddScoped<BlazorApp.Api.Features.FaceMatch.FaceStaffService>();
builder.Services.AddScoped<BlazorApp.Api.Features.FaceMatch.IFaceStaffService>(
    sp => sp.GetRequiredService<BlazorApp.Api.Features.FaceMatch.FaceStaffService>()
);
builder.Services.AddScoped<BlazorApp.Api.Features.FaceMatch.FaceUnwelcomeService>();
builder.Services.AddScoped<BlazorApp.Api.Features.FaceMatch.IFaceUnwelcomeService>(
    sp => sp.GetRequiredService<BlazorApp.Api.Features.FaceMatch.FaceUnwelcomeService>()
);
builder.Services.AddScoped<
    BlazorApp.Api.Features.FaceMatch.IFaceTrafficService,
    BlazorApp.Api.Features.FaceMatch.FaceTrafficService
>();
// 「抓拍与比对结果」读取服务：只读，图片经摄像机管理页同一套受保护读取（IFaceCaptureImageService）。
builder.Services.AddScoped<
    BlazorApp.Api.Features.FaceMatch.IFaceCaptureResultService,
    BlazorApp.Api.Features.FaceMatch.FaceCaptureResultService
>();
// 「命中流」读取服务（人脸比对合并入口的「黑名单」视图，以命中任务为主表，红色数字背后的列表）。
builder.Services.AddScoped<
    BlazorApp.Api.Features.FaceMatch.IFaceHitResultService,
    BlazorApp.Api.Features.FaceMatch.FaceHitResultService
>();
// 抓拍 / 命中图缩略图批量读取：一次请求恰好一条审计（capture.thumbnails.view），不逐张记。
builder.Services.AddScoped<
    BlazorApp.Api.Features.FaceMatch.IFaceThumbnailService,
    BlazorApp.Api.Features.FaceMatch.FaceThumbnailService
>();
builder.Services.AddScoped<BlazorApp.Api.Features.FaceMatch.FaceHitAlerts>();
builder.Services.AddScoped<BlazorApp.Api.Features.FaceMatch.FaceMatchMaintenance>();
// 本地人脸特征库同步（docs/plans/2026-12-03-face-match-aws-self-hosted.md）：把名单库 / 员工库定期核对到人脸接收服务本机。
// 没配 FaceMatch:Local:BaseUrl 与 AdminKey 时不发任何请求。请求带签名、不跟随重定向；放一个人要在对端算特征，时限两分钟。
builder.Services.AddHttpClient(
        BlazorApp.Api.Features.FaceMatch.FaceLocalLibraryClient.HttpClientName,
        client => client.Timeout = BlazorApp.Api.Features.FaceMatch.FaceLocalLibraryClient.RequestTimeout
    )
    .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false });
// 同步请求的地址里带人员编号、每分钟一轮：HttpClient 默认的逐请求 Information 日志只留 Warning 及以上（理由见常量注释）。
builder.Logging.AddFilter(
    BlazorApp.Api.Features.FaceMatch.FaceLocalLibraryClient.HttpClientLogCategory,
    LogLevel.Warning
);
builder.Services.AddSingleton<
    BlazorApp.Api.Features.FaceMatch.IFaceLocalLibraryClient,
    BlazorApp.Api.Features.FaceMatch.FaceLocalLibraryClient
>();
builder.Services.AddSingleton<BlazorApp.Api.Features.FaceMatch.FaceLocalLibrarySyncState>();
builder.Services.AddScoped<BlazorApp.Api.Features.FaceMatch.FaceLocalLibrarySync>();
// 门店分时客流投影（FaceTrafficBucket → FaceTrafficHourly，迁移 20261016.001-face-traffic-hourly）：由 FaceMatchBackgroundService 任务⑧每 10 分钟驱动。
builder.Services.AddScoped<BlazorApp.Api.Features.FaceMatch.FaceTrafficHourlyProjector>();
builder.Services.AddScoped<BlazorApp.Api.Features.FaceMatch.FaceHitNotifier>();
builder.Services.AddHostedService<BlazorApp.Api.Features.FaceMatch.FaceMatchBackgroundService>();
builder.Services.AddScoped<
    BlazorApp.Api.Interfaces.React.IWarehouseRetailPriceChangeService,
    BlazorApp.Api.Services.React.WarehouseRetailPriceChangeService
>();
builder.Services.AddSingleton<IWarehouseProductHqSyncJobService, WarehouseProductHqSyncJobService>();
builder.Services.AddSingleton<
    IWarehouseProductBatchUpdateJobService,
    WarehouseProductBatchUpdateJobService
>();
builder.Services.AddScoped<IDeviceRegistrationService, DeviceRegistrationService>(); // POSM设备注册管理服务
builder.Services.AddScoped<MobileAppDeviceStatusService>(sp =>
{
    var context = sp.GetRequiredService<SqlSugarContext>();
    var deviceRegistrationService = sp.GetRequiredService<IDeviceRegistrationService>();
    var logger = sp.GetRequiredService<ILogger<MobileAppDeviceStatusService>>();
    return new MobileAppDeviceStatusService(context.Db, deviceRegistrationService, logger);
}); // Expo App 设备版本与在线快照服务
builder.Services.AddScoped<UserLoginDeviceAuditService>(); // App 登录设备与定位审计
builder.Services.AddScoped<IProductSyncService, ProductSyncService>(); // 货柜商品同步服务（检测、批量创建、批量更新）
builder.Services.AddScoped<IProductIntegrityService, ProductIntegrityService>(); // 商品数据一致性校验与修复服务
builder.Services.AddScoped<IWarehouseProductBatchService, WarehouseProductBatchService>(); // 仓库商品批量管理服务
builder.Services.AddScoped<TencentCloudUploadService>();

// 🚧 已禁用的服务（如需启用请取消注释）
// builder.Services.AddScoped<IHqBranchService, HqBranchService>(); // 总部分支服务

// 💡 服务生命周期说明：
// - Singleton: 应用启动时创建，应用关闭时销毁（适合无状态、线程安全的服务）
// - Scoped: 每个请求创建，请求结束时销毁（适合有状态的业务服务）
// - Transient: 每次注入时创建新实例（适合轻量级、无状态的工具类）

// ===================== React 专用服务注册（与原有服务解耦） =====================
builder.Services.AddScoped<IContainerReactService, ContainerReactService>();
builder.Services.AddScoped<IContainerNewProductsReactService, ContainerNewProductsReactService>();
builder.Services.AddScoped<IContainerDetailCollaborationService, ContainerDetailCollaborationService>();
builder.Services.AddScoped<IContainerAllocationSalesReportService, ContainerAllocationSalesReportService>();
builder.Services.AddScoped<IWarehouseProductRecordQueryService, WarehouseProductRecordQueryService>();
builder.Services.AddScoped<
    IContainerProductCreationExecutorService,
    ContainerProductCreationExecutorService
>();
builder.Services.AddSingleton<IContainerProductCreationJobService, ContainerProductCreationJobService>();
builder.Services.Configure<ContainerHqSyncOptions>(
    builder.Configuration.GetSection("ContainerHqSync")
);
builder.Services.AddScoped<ContainerHqSyncService>();
builder.Services.AddScoped<IContainerHqSyncService, ContainerHqSyncService>();
builder.Services.AddScoped<IDomesticProductReactService, DomesticProductReactService>();
builder.Services.AddScoped<IProductPrefixCodeReactService, ProductPrefixCodeReactService>();
builder.Services.AddScoped<IProductGradeReactService, ProductGradeReactService>();
builder.Services.AddScoped<IDomesticSupplierReactService, DomesticSupplierReactService>();
builder.Services.AddScoped<ILocalSuppliersReactService, LocalSupplierReactService>();
builder.Services.AddScoped<IWarehouseCategoryReactService, WarehouseCategoryReactService>();
builder.Services.AddScoped<IProductCategoryReactService, ProductCategoryReactService>();
builder.Services.AddScoped<IProductReactService, ProductReactService>(); // Product CRUD和批量操作服务
builder.Services.AddSingleton<
    IProductSupplierImageBatchUpdateJobService,
    ProductSupplierImageBatchUpdateJobService
>();
builder.Services.AddSingleton<IProductStoreSyncJobService, ProductStoreSyncJobService>();
builder.Services.AddSingleton<IProductPushToHqJobService, ProductPushToHqJobService>();
builder.Services.AddSingleton<IStorePriceTransferJobService, StorePriceTransferJobService>();
builder.Services.AddScoped<IProductHqSyncService, ProductHqSyncService>(); // 商品HQ解耦同步服务
builder.Services.Configure<ProductHqSyncOutboxOptions>(
    builder.Configuration.GetSection(ProductHqSyncOutboxOptions.SectionName)
);
builder.Services.AddScoped<IProductHqSyncOutboxQueue, ProductHqSyncOutboxQueue>();
builder.Services.AddScoped<IProductMaintenanceHqProjectionWriter, ProductMaintenanceHqProjectionWriter>();
builder.Services.AddScoped<IWarehouseStorePriceHqSyncEnqueuer, WarehouseStorePriceHqSyncEnqueuer>(); // 仓库改价 → HQ outbox 入队
builder.Services.AddScoped<IProductHqSyncOutboxExecutor, ProductMaintenanceHqSyncOutboxExecutor>();
builder.Services.AddHostedService<ProductHqSyncOutboxWorker>();
builder.Services.AddScoped<IWarehouseStorePriceSyncService, WarehouseStorePriceSyncService>();
builder.Services.AddSingleton<IWarehouseStorePriceSyncJobService, WarehouseStorePriceSyncJobService>();
builder.Services.AddScoped<IProductSetCodeReactService, ProductSetCodeReactService>();
builder.Services.Configure<StoreRetailPriceHqSyncOptions>(
    builder.Configuration.GetSection("StoreRetailPriceHqSync")
);
builder.Services.AddScoped<IStoreRetailPriceHqSyncService, StoreRetailPriceHqSyncService>();
builder.Services.AddScoped<IStoreRetailPriceReactService, StoreRetailPriceReactService>();
builder.Services.AddScoped<IStoreProductPriceReactService, StoreProductPriceReactService>();
builder.Services.AddScoped<IStoreMultiCodePricesReactService, StoreMultiCodePricesReactService>();
builder.Services.AddScoped<IStorePriceTransferService, StorePriceTransferService>();
builder.Services.AddScoped<ICashRegisterUserReactService, CashRegisterUserReactService>();
builder.Services.AddScoped<IStoreUserReactService, StoreUserReactService>();
builder.Services.AddScoped<IDataSyncFullService, DataSyncFullService>();
builder.Services.AddScoped<IDataSyncIncrementalService, DataSyncIncrementalService>();
builder.Services.AddScoped<IDataSyncReactService, DataSyncReactService>();
builder.Services.AddScoped<
    BlazorApp.Api.Interfaces.React.IHqContainerReactService,
    BlazorApp.Api.Services.React.HqContainerReactService
>();
builder.Services.AddScoped<
    BlazorApp.Api.Interfaces.React.IHqProductTranslationReactService,
    BlazorApp.Api.Services.React.HqProductTranslationReactService
>();
builder.Services.AddScoped<ILocalSupplierInvoiceHqSyncService, LocalSupplierInvoiceHqSyncService>();
builder.Services.AddScoped<
    ILocalSupplierInvoiceHqProductSyncService,
    LocalSupplierInvoiceHqProductSyncService
>();
builder.Services.AddScoped<ILocalSupplierInvoiceOcrService, NoopLocalSupplierInvoiceOcrService>();
builder.Services.AddScoped<ILocalSupplierInvoiceImportService, LocalSupplierInvoiceImportService>();
builder.Services.AddSingleton<
    ILocalSupplierInvoiceBatchUpdateJobService,
    LocalSupplierInvoiceBatchUpdateJobService
>();
builder.Services.AddScoped<ILocalSupplierInvoicesReactService, LocalSupplierInvoicesReactService>();
builder.Services.AddScoped<IPricingStrategyReactService, PricingStrategyReactService>();
builder.Services.AddScoped<IPromotionReactService, PromotionReactService>();
builder.Services.AddScoped<IAdvertisementReactService, AdvertisementReactService>();
builder.Services.AddSingleton<IStoreOrderSyncJobService, StoreOrderSyncJobService>();
builder.Services.AddSingleton<IStoreOrderInvoiceEmailJobService, StoreOrderInvoiceEmailJobService>();
builder.Services.AddSingleton<IStoreOrderPasteReplaceJobService, StoreOrderPasteReplaceJobService>();
builder.Services.AddScoped<IStoreOrderInvoiceAttachmentService, StoreOrderInvoiceAttachmentService>();
builder.Services.AddScoped<
    IStoreOrderInvoiceEmailTextTranslationService,
    StoreOrderInvoiceEmailTextTranslationService
>();
builder.Services.AddScoped<IStoreOrderHqSyncService, StoreOrderHqSyncService>();
builder.Services.AddScoped<
    IStoreOrderLocationProductLookupService,
    StoreOrderLocationProductLookupService
>();
builder.Services.AddStoreOrderFeatures();
// 商品进销查询作为独立只读模块注册，复用门店权限与日销售数据。
builder.Services.AddScoped<BlazorApp.Api.Features.ProductInsights.StoreProductInsightQueryService>();
builder.Services.AddScoped<BlazorApp.Api.Features.ProductInsights.SeasonalProductInsightQueryService>();
builder.Services.AddScoped<BlazorApp.Api.Features.ProductInsights.IProductBranchSalesService,
    BlazorApp.Api.Features.ProductInsights.ProductBranchSalesService>();
builder.Services.AddSingleton(TimeProvider.System);
builder.Services.AddStoreOrderReactFacade();
builder.Services.AddScoped<IBrowserExtensionAccessService, BrowserExtensionAccessService>();
builder.Services.AddScoped<IBrowserExtensionService, BrowserExtensionService>();
builder.Services.AddScoped<ILocalSupplierCategoryCaptureService, LocalSupplierCategoryCaptureService>();
builder.Services.AddScoped<ILocalSupplierCategoryReactService, LocalSupplierCategoryReactService>();
// 分店级特殊商品分类（手机 App 维护；表由迁移 20261111.002 建立）。
builder.Services.AddScoped<
    BlazorApp.Api.Services.StoreSpecialProductCategories.IStoreSpecialProductCategoryService,
    BlazorApp.Api.Services.StoreSpecialProductCategories.StoreSpecialProductCategoryService
>();
// 使用帮助 FAQ 公开读服务（缓存在共享的 IMemoryCache 里，P2 写操作后调用 Invalidate）。
builder.Services.AddScoped<
    BlazorApp.Api.Services.HelpFaq.IHelpFaqPublicService,
    BlazorApp.Api.Services.HelpFaq.HelpFaqPublicService
>();
builder.Services.AddScoped<PreorderReactService>();
builder.Services.AddScoped<IPreorderReactService>(provider =>
    provider.GetRequiredService<PreorderReactService>()
);
builder.Services.AddScoped<IPreorderGateService>(provider =>
    provider.GetRequiredService<PreorderReactService>()
);
// 供应商节日预订单（KFC / Dats / Brazco 圣诞、万圣节订单表）
builder.Services.AddScoped<BlazorApp.Api.Services.React.SupplierPreorders.ISupplierPreorderService, BlazorApp.Api.Services.React.SupplierPreorders.SupplierPreorderService>();
// 去年历史快照：发布后排队计算、截止前每晚刷新（状态在快照表表头行）
builder.Services.AddHostedService<BlazorApp.Api.Services.React.SupplierPreorders.SupplierPreorderHistoryWorker>();
// 新品图片转存 COS 商品图片桶（状态在商品行的转存列）
builder.Services.AddScoped<BlazorApp.Api.Services.React.SupplierPreorders.ISupplierPreorderImageStore, BlazorApp.Api.Services.React.SupplierPreorders.SupplierPreorderCosImageStore>();
builder.Services.AddHostedService<BlazorApp.Api.Services.React.SupplierPreorders.SupplierPreorderImageWorker>();
builder.Services.AddScoped<IStoreProductMaintenanceReactService, StoreProductMaintenanceReactService>();
// 移动端离线商品目录：索引缓存为进程级单例（每店保留多版本供 delta），服务按请求作用域。
builder.Services.AddSingleton<
    BlazorApp.Api.Services.React.OfflineCatalog.IOfflineCatalogIndexCache,
    BlazorApp.Api.Services.React.OfflineCatalog.OfflineCatalogIndexCache
>();
builder.Services.AddScoped<BlazorApp.Api.Services.React.OfflineCatalog.StoreProductOfflineCatalogService>();
builder.Services.AddScoped<IStoreProductOfflineCatalogService>(sp =>
    sp.GetRequiredService<BlazorApp.Api.Services.React.OfflineCatalog.StoreProductOfflineCatalogService>()
);
// 索引构建在独立 scope 中解析，避免后台构建捕获已释放的 HTTP 请求 DbContext。
builder.Services.AddScoped<IOfflineCatalogIndexBuilder>(sp =>
    sp.GetRequiredService<BlazorApp.Api.Services.React.OfflineCatalog.StoreProductOfflineCatalogService>()
);
builder.Services.AddScoped<StoreAccessContextResolver>();
// 促销海报：扫码查询页生成特价 / 多件价 / 新品 / 清仓海报 PDF（经典、现代两种风格）
builder.Services.AddScoped<BlazorApp.Api.Features.PromoPosters.IPromoPosterService, BlazorApp.Api.Features.PromoPosters.PromoPosterService>();
builder.Services.AddScoped<IAustralianPublicHolidayProvider, AustralianPublicHolidayProvider>();
builder.Services.AddScoped<IAttendancePublicHolidaySyncService, AttendancePublicHolidaySyncService>();
builder.Services.AddScoped<IAttendanceReactService, AttendanceReactService>();
// 考勤日收尾：门店时区过了 00:00 后生成漏下班审核、迟到早退记录、整周补工时；不再补系统下班卡。
// 配置节 AttendanceAutoClockOut（Enabled / IntervalMinutes）。依赖迁移 20261026.001 的新列。
builder.Services.AddHostedService<BlazorApp.Api.Services.Background.AttendanceAutoClockOutWorker>();
// 考勤审批推送（N3-c）：审批人解析按审批接口的真实授权口径，通知器负责提交 / 结果 / 失效撤回；
// 考勤服务以可选依赖持有通知器，只在业务事务提交后调用，推送失败不影响业务结果。
builder.Services.AddScoped<IAttendanceApproverResolver, AttendanceApproverResolver>();
builder.Services.AddScoped<IAttendanceApprovalNotifier, AttendanceApprovalNotifier>();
builder.Services.AddScoped<ISeasonalCardRemainingReactService, SeasonalCardRemainingReactService>();
builder.Services.AddScoped<ISeasonalCardStatsReactService, SeasonalCardStatsReactService>();
// 贺卡填报任务：后台发任务，店长 App 弹窗去填；截止前 3 天、前 1 天自动提醒（SeasonalCards:TaskReminderEnabled 可关）。依赖迁移 20261231.002 的新表。
builder.Services.AddScoped<ISeasonalCardTaskReactService, SeasonalCardTaskReactService>();
builder.Services.AddScoped<SeasonalCardTaskNotifier>();
builder.Services.AddHostedService<BlazorApp.Api.Services.Background.SeasonalCardTaskReminderWorker>();
builder.Services.AddScoped<IPDACartToOrderService, PDACartToOrderService>();
builder.Services.AddScoped<IPDAWarehouseOrderService, PDAWarehouseOrderService>();
builder.Services.AddScoped<IPosmSalesOrderReactService, PosmSalesOrderReactService>();
builder.Services.AddScoped<IInstallmentOrderReactService, InstallmentOrderReactService>();
builder.Services.AddScoped<IStoreVoucherReactService, StoreVoucherReactService>();
builder.Services.AddScoped<IDeviceRegistrationReactService, DeviceRegistrationReactService>();
builder.Services.AddScoped<DeviceActivationCodeManagementService>();
builder.Services.AddScoped<IAttendancePosDeviceStatusProvider, AttendancePosDeviceStatusProvider>();
// 大屏收银 App 内订货助手：设备登记核对 + 设备级扩展令牌签发。
builder.Services.AddScoped<
    BlazorApp.Api.Services.React.IBrowserExtensionPosDeviceDirectory,
    BlazorApp.Api.Services.React.BrowserExtensionPosDeviceDirectory
>();
builder.Services.AddSingleton<
    BlazorApp.Api.Services.React.IBrowserExtensionPosDeviceTokenIssuer,
    BlazorApp.Api.Services.React.BrowserExtensionPosDeviceTokenIssuer
>();
builder.Services.AddScoped<ITaxInvoiceService, TaxInvoiceService>();
// POS 订单在线小票：员工生成分享链接（迁移 20261030.005 建表，须先于本版本上线）、客人免登录只读打开。
builder.Services.Configure<BlazorApp.Api.Features.PosReceipts.PosReceiptOptions>(
    builder.Configuration.GetSection(BlazorApp.Api.Features.PosReceipts.PosReceiptOptions.SectionName));
// 收银机随订单上传登记的顾客小票令牌（客显二维码）：公开小票接口查不到员工链接时回退查它。
builder.Services.AddScoped<BlazorApp.Api.Features.PosReceipts.IPosReceiptDeviceLinkStore, BlazorApp.Api.Features.PosReceipts.PosmReceiptDeviceLinkStore>();
builder.Services.AddScoped<BlazorApp.Api.Features.PosReceipts.IPosOrderCashSettlementStore, BlazorApp.Api.Features.PosReceipts.PosmOrderCashSettlementStore>();
builder.Services.AddScoped<BlazorApp.Api.Features.PosReceipts.IPosReceiptService, BlazorApp.Api.Features.PosReceipts.PosReceiptService>();
builder.Services.AddScoped<ISalesDashboardReactService, SalesDashboardReactService>();
builder.Services.AddScoped<IMonthlyStoreDailySalesReactService, MonthlyStoreDailySalesReactService>();
builder.Services.AddScoped<IHolidaySalesReportReactService, BlazorApp.Api.Services.React.HolidaySalesReport.HolidaySalesReportReactService>();
// 分店现金管理（存银行 / 现金支出 / 现金池）。现金池流入只认日结实点现金：取数口读 POSM_DailyClose
// （收银端日结上传，表由 Hbpos.Api 建立、后台只读）；若需临时停用，换回 NotConnectedCashDailyCloseSource 即可。
builder.Services.AddScoped<BlazorApp.Api.Services.StoreCash.ICashAccessResolver, BlazorApp.Api.Services.StoreCash.CashAccessResolver>();
builder.Services.AddScoped<BlazorApp.Api.Services.StoreCash.ICashDailyCloseSource>(sp =>
    new BlazorApp.Api.Services.StoreCash.PosmCashDailyCloseSource(sp.GetRequiredService<POSMSqlSugarContext>().Db));
builder.Services.AddScoped<BlazorApp.Api.Services.StoreCash.IStoreCashAttachmentService, BlazorApp.Api.Services.StoreCash.StoreCashAttachmentService>();
// 收银端现金存入 / 取出明细（POSM_CashMovement，由 POS API 建表，后台只读）。
builder.Services.AddScoped<BlazorApp.Api.Services.StoreCash.IPosCashMovementSource>(sp =>
    new BlazorApp.Api.Services.StoreCash.PosmCashMovementSource(sp.GetRequiredService<POSMSqlSugarContext>().Db));
builder.Services.AddScoped<BlazorApp.Api.Services.StoreCash.IStoreCashService, BlazorApp.Api.Services.StoreCash.StoreCashService>();
// 收银端设置下发（管理侧）：全局 / 门店 / 设备三层已设置值、修改记录、设备应用情况。
builder.Services.AddScoped<BlazorApp.Api.Services.PosSettings.IPosSettingsService, BlazorApp.Api.Services.PosSettings.PosSettingsService>();
// 充气商品清单（全部门店共用）。表由迁移 20261231.004-pos-balloon-inflation-item 创建。
builder.Services.AddScoped<BlazorApp.Api.Services.PosSettings.IPosBalloonItemService, BlazorApp.Api.Services.PosSettings.PosBalloonItemService>();
// 收银屏消息（员工 App 管理侧）：给门店收银设备发文字 / 图片、看回执、撤回。表由迁移 20261209.001-pos-screen-message 创建。
builder.Services.AddScoped<BlazorApp.Api.Services.PosMessages.IPosMessageService, BlazorApp.Api.Services.PosMessages.PosMessageService>();
// 收银屏消息被确认后推送给发送人：后台扫「已确认、还没通知」的回执，经通知平台发布（事务之外）；没迁移时安静跳过。
// 配置节 PosMessageAckNotifications（Enabled / IntervalSeconds）。
builder.Services.AddScoped<BlazorApp.Api.Services.PosMessages.PosMessageAckNotifier>();
builder.Services.AddHostedService<BlazorApp.Api.Services.PosMessages.PosMessageAckNotificationWorker>();
// 员工 App 邮件：App → 主后台 → 公司邮件服务器（IMAP 收 / SMTP 发），邮件仍留在原邮箱。表由迁移 20261216.002-mail-accounts 创建。
// 配置节 Mail（Enabled / Host / 限额），密码用独立 purpose 的 DataProtection 加密。
builder.Services.Configure<BlazorApp.Api.Features.Mail.MailOptions>(builder.Configuration.GetSection(BlazorApp.Api.Features.Mail.MailOptions.SectionName));
builder.Services.AddSingleton<BlazorApp.Api.Features.Mail.IMailPasswordProtector, BlazorApp.Api.Features.Mail.MailPasswordProtector>();
builder.Services.AddSingleton<BlazorApp.Api.Features.Mail.IMailGateway, BlazorApp.Api.Features.Mail.MailKitGateway>();
builder.Services.AddScoped<BlazorApp.Api.Features.Mail.IMailService, BlazorApp.Api.Features.Mail.MailService>();
// 邮件中英翻译（Claude 官方接口，配置节 Mail:Translation，默认关着）。每次最多等多久由服务自己管，这里的超时只是兜底；
// 次数放内存里，全进程共用一份。
builder.Services.AddSingleton(services => new BlazorApp.Chat.Translation.TranslationLimits(
    services.GetRequiredService<Microsoft.Extensions.Options.IOptions<BlazorApp.Api.Features.Mail.MailOptions>>().Value.Translation.DailyLimit,
    services.GetRequiredService<TimeProvider>()));
builder.Services.AddHttpClient<BlazorApp.Api.Features.Mail.IMailTranslationService, BlazorApp.Api.Features.Mail.MailTranslationService>(
        client => client.Timeout = TimeSpan.FromSeconds(30))
    .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler
    {
        AllowAutoRedirect = false,
        PooledConnectionLifetime = TimeSpan.FromMinutes(5),
    });
// 收银端小额支出 → 后台现金支出（类别 Purchase），每 2 分钟增量同步。
builder.Services.AddHostedService<BlazorApp.Api.Services.StoreCash.PosPaidOutExpenseSyncBackgroundService>();
builder.Services.AddScoped<ISalesDashboardCacheWarmer, SalesDashboardCacheWarmer>();
builder.Services.AddScoped<IProductMovementReportService, ProductMovementReportService>();
builder.Services.AddScoped<IBatchProductSalesAnalysisService, BatchProductSalesAnalysisService>();
builder.Services.AddHostedService<BatchProductSalesDiscountWorker>();
builder.Services.AddHostedService<ProductMovementReportSnapshotWorker>();
// 移动端中国供应商页签默认视图预热：每个实例各自维护内存缓存，无需租约。
builder.Services.AddHostedService<MobileChinaReportCacheWarmupWorker>();
builder.Services.AddHostedService<ProductStoreDailyColumnstoreMaintenanceWorker>();
builder.Services.AddHostedService<SalesDetailMonthlyProjectionWorker>();
builder.Services.AddHostedService<CompactBoardMonthlyProjectionWorker>();
builder.Services.AddScoped<
    IWarehouseProductFlowAnalysisService,
    WarehouseProductFlowAnalysisService
>();
builder.Services.AddScoped<
    ILocalSupplierProductSalesAnalysisService,
    LocalSupplierProductSalesAnalysisService
>();
builder.Services.AddScoped<
    ILocalSupplierInvoiceSalesAnalysisService,
    LocalSupplierInvoiceSalesAnalysisService
>();
builder.Services.AddScoped<ILocalPurchaseDashboardService, LocalPurchaseDashboardService>();
builder.Services.AddScoped<IHolidayProductReactService, HolidayProductReactService>();
builder.Services.AddScoped<IStoreManagerProductReactService, StoreManagerProductReactService>();
builder.Services.AddScoped<ILocationReactService, LocationReactService>();
builder.Services.AddScoped<
    BlazorApp.Api.Interfaces.IStoreOrderCacheWarmer,
    BlazorApp.Api.Cache.StoreOrderCacheWarmer
>();

builder.Services.AddScoped<SalesStatisticsApplicationCoordinator>();
builder.Services.AddScoped<ISalesStatisticsRefreshOperations>(serviceProvider =>
    serviceProvider.GetRequiredService<SalesStatisticsApplicationCoordinator>()
);
builder.Services.AddScoped<ISalesStatisticsRecalculationExecutor>(serviceProvider =>
    serviceProvider.GetRequiredService<SalesStatisticsApplicationCoordinator>()
);
builder.Services.AddScoped<SalesStatisticsJobService>(serviceProvider =>
    new SalesStatisticsJobService(
        serviceProvider.GetRequiredService<SalesStatisticsApplicationCoordinator>(),
        serviceProvider.GetRequiredService<IServiceScopeFactory>()
    )
);
builder.Services.AddScoped<SalesStatisticsAlignmentBackgroundRecalculateService>();

builder.Services.AddSingleton<
    BlazorApp.Api.Interfaces.React.IOrderNumberGenerator,
    BlazorApp.Api.Services.Common.OrderNumberGeneratorService
>();

// ===================== 应用构建与中间件配置 =====================

// 🏗️ 构建WebApplication实例
// 此时所有服务配置完成，开始构建实际的Web应用程序
var app = builder.Build();

var startupSchemaResult = await ExecuteSchemaOperationAsync(
    app.Services,
    SchemaCommandMode.Check
);
if (!startupSchemaResult.Success)
{
    app.Logger.LogError(
        "数据库 schema 操作失败。模式={Mode}，诊断码={DiagnosticCode}，退出码={ExitCode}",
        schemaCommand.Mode,
        startupSchemaResult.DiagnosticCode,
        startupSchemaResult.ExitCode
    );
    Environment.ExitCode = startupSchemaResult.ExitCode;
    // 与显式 schema 分支相同：host 尚未 Run，不会自动释放，须手动释放以排空控制台日志队列，
    // 否则容器启动失败时 docker logs 可能看不到诊断码。
    await app.DisposeAsync();
    return;
}

app.Logger.LogInformation(
    "数据库 schema 操作完成。模式={Mode}，诊断码={DiagnosticCode}",
    schemaCommand.Mode,
    startupSchemaResult.DiagnosticCode
);

// 📋 在应用构建完成后记录实际启用的 CORS 域名，避免在服务注册阶段提前创建容器。
app.Logger.LogInformation("CORS 允许的域名: {Origins}", string.Join(", ", corsOrigins));

// 📝 初始化缓存键日志记录器
using (var scope = app.Services.CreateScope())
{
    var loggerFactory = scope.ServiceProvider.GetRequiredService<ILoggerFactory>();
    var cacheLogger = loggerFactory.CreateLogger("BlazorApp.Api.Cache.SalesDashboardCacheKeys");
    BlazorApp.Api.Cache.SalesDashboardCacheKeys.SetLogger(cacheLogger);

    var storeOrderCacheLogger = loggerFactory.CreateLogger(
        "BlazorApp.Api.Cache.StoreOrderCacheKeys"
    );
    BlazorApp.Api.Cache.StoreOrderCacheKeys.SetLogger(storeOrderCacheLogger);
}

// --------------------- HTTP请求管道配置 ---------------------
// ⚡ 中间件管道按顺序执行，顺序很重要！
// 请求：客户端 → 中间件1 → 中间件2 → ... → 控制器
// 响应：控制器 → ... → 中间件2 → 中间件1 → 客户端

// 📚 开发环境专用：Swagger API文档中间件
if (app.Environment.IsDevelopment())
{
    app.UseSwagger(); // 启用Swagger JSON端点
    app.UseSwaggerUI(); // 启用Swagger UI界面（通常在 /swagger 路径）
    // 🔗 访问地址：http://localhost:5002/swagger
}

// 🔒 HTTPS重定向中间件（当前已禁用）
// 生产环境建议启用HTTPS重定向以提高安全性
// app.UseHttpsRedirection();

// 📊 入口用量统计：放在管线最外层，让限流 429 / 鉴权 401 也计入；只统计 /api/*，只记数，失败不影响响应。
app.UseMiddleware<BlazorApp.Api.Services.MainApiEntry.MainApiEntryUsageMiddleware>();

// 🧾 全局请求管道异常日志，覆盖未进入 MVC Filter 的异常。
app.UseMiddleware<ApplicationExceptionLoggingMiddleware>();

// 🌐 CORS中间件：处理跨域请求
// 必须在认证/授权中间件之前，允许预检请求通过
app.UseCors("AllowSpecific");

// 路由已匹配后关闭显式排除或附件下载端点的内建请求指标。
app.UseMiddleware<PerformanceMetricsEndpointExclusionMiddleware>();

// 🔐 认证中间件：验证JWT令牌，设置HttpContext.User
// 必须在授权中间件之前执行
app.UseAuthentication();

// Mobile 会话交换、匿名开通及浏览器扩展授权的独立限流必须在端点映射前启用。
app.UseRateLimiter();

// 浏览器扩展短期 JWT 只允许访问订货助手 API。
app.UseMiddleware<BrowserExtensionTokenScopeMiddleware>();

// 🛡️ 授权中间件：基于用户身份和角色检查访问权限
// 处理[Authorize]特性标记的控制器和方法
app.UseAuthorization();

// 映射控制器路由（启用API端点）
app.MapControllers();
// 长连接会一直挂到断开，不能计入普通 API 的请求时延指标。
app.MapHub<BlazorApp.Api.Features.Notifications.NotificationHub>(
        BlazorApp.Api.Features.Notifications.NotificationHub.Path
    )
    .DisableHttpMetrics();

// 角色、权限和用户角色只允许通过明确的一次性维护流程初始化；常规启动保持禁用。
// Console.WriteLine("🌱 开始初始化种子数据...");
// var seedDataService = services.GetRequiredService<SeedDataService>();
// await seedDataService.InitializePermissionSeedsAsync();
// await seedDataService.InitializeAsync();
// Console.WriteLine("🔍 检查角色数据...");
// var dataInitService = services.GetRequiredService<IDataInitializationService>();
// await dataInitService.CheckAndInitializeDataAsync();
// 角色、权限及用户角色自动初始化已禁用，保留数据库现有配置。

// ===================== 缓存预热 =====================
var enableStoreOrderWarmUp = builder.Configuration.GetValue<bool>(
    "Cache:EnableStoreOrderWarmUp",
    false
);
if (enableStoreOrderWarmUp)
{
    _ = Task.Run(async () =>
    {
        try
        {
            var cacheWarmUpDelaySeconds = builder.Configuration.GetValue<int>(
                "Cache:StoreOrderWarmUpDelaySeconds",
                30
            );
            await Task.Delay(TimeSpan.FromSeconds(cacheWarmUpDelaySeconds));
            using (var scope = app.Services.CreateScope())
            {
                var cacheWarmer =
                    scope.ServiceProvider.GetRequiredService<BlazorApp.Api.Interfaces.IStoreOrderCacheWarmer>();
                var logger = scope.ServiceProvider.GetRequiredService<ILogger<Program>>();
                logger.LogInformation("开始预热首页商品列表缓存");
                await cacheWarmer.WarmUpHomePageAsync();
                logger.LogInformation("首页商品列表缓存预热完成");
            }
        }
        catch (Exception ex)
        {
            var logger = app.Services.GetRequiredService<ILogger<Program>>();
            logger.LogError(ex, "预热首页商品列表缓存失败，但不影响应用启动");
        }
    });
}

/*

// 🚀 应用启动前的数据库优化
// 创建性能优化索引和统计视图
try
{
    using (var scope = app.Services.CreateScope())
    {
        var context = scope.ServiceProvider.GetRequiredService<SqlSugarContext>();
        await BlazorApp.Api.Data.WarehouseProductIndexCreator.CreateAllIndexesAsync(context.Db);
        await BlazorApp.Api.Data.WarehouseProductIndexCreator.CreateStatisticsViewsAsync(context.Db);
        await BlazorApp.Api.Data.WarehouseProductIndexCreator.AnalyzeDatabasePerformanceAsync(context.Db);
    }
}
catch (Exception ex)
{
    var logger = app.Services.GetRequiredService<ILogger<Program>>();
    logger.LogWarning(ex, "数据库索引创建过程中出现警告，但不影响应用启动");
}
 */
// 启动Web应用
app.Run();

static async Task<SchemaOperationResult> ExecuteSchemaOperationAsync(
    IServiceProvider services,
    SchemaCommandMode mode
)
{
    using var schemaCancellation = new CancellationTokenSource();
    ConsoleCancelEventHandler cancelHandler = (_, eventArgs) =>
    {
        eventArgs.Cancel = true;
        schemaCancellation.Cancel();
    };
    Console.CancelKeyPress += cancelHandler;

    try
    {
        using var scope = services.CreateScope();
        var coordinator = scope.ServiceProvider.GetRequiredService<SchemaMigrationCoordinator>();
        var result = mode == SchemaCommandMode.Migrate
            ? await coordinator.MigrateAsync(schemaCancellation.Token)
            : await coordinator.CheckAsync(schemaCancellation.Token);

        return schemaCancellation.IsCancellationRequested && result.Success
            ? SchemaOperationResult.Failure(
                SchemaExitCodes.Cancelled,
                SchemaDiagnosticCodes.Cancelled
            )
            : result;
    }
    catch (OperationCanceledException)
    {
        return SchemaOperationResult.Failure(
            SchemaExitCodes.Cancelled,
            SchemaDiagnosticCodes.Cancelled
        );
    }
    catch (Exception)
    {
        return SchemaOperationResult.Failure(
            SchemaExitCodes.DatabaseFailure,
            SchemaDiagnosticCodes.DatabaseFailure
        );
    }
    finally
    {
        Console.CancelKeyPress -= cancelHandler;
    }
}

static async Task<SchemaOperationResult> ExecuteSalesDetailProjectionOperationAsync(
    IServiceProvider services,
    bool checkOnly)
{
    using var cancellation = new CancellationTokenSource();
    ConsoleCancelEventHandler cancelHandler = (_, eventArgs) =>
    {
        eventArgs.Cancel = true;
        cancellation.Cancel();
    };
    Console.CancelKeyPress += cancelHandler;
    try
    {
        using var scope = services.CreateScope();
        return await scope.ServiceProvider
            .GetRequiredService<SalesDetailQueryProjectionMaintenanceRunner>()
            .RunAsync(checkOnly, cancellation.Token);
    }
    catch (OperationCanceledException)
    {
        return SchemaOperationResult.Failure(
            SchemaExitCodes.Cancelled,
            SchemaDiagnosticCodes.Cancelled);
    }
    catch (Exception)
    {
        return SchemaOperationResult.Failure(
            SchemaExitCodes.DatabaseFailure,
            SchemaDiagnosticCodes.DatabaseFailure);
    }
    finally
    {
        Console.CancelKeyPress -= cancelHandler;
    }
}

static async Task<SchemaOperationResult> ExecuteRemoteMaintenanceSchemaOperationAsync(
    IServiceProvider services,
    bool checkOnly
)
{
    using var schemaCancellation = new CancellationTokenSource();
    ConsoleCancelEventHandler cancelHandler = (_, eventArgs) =>
    {
        eventArgs.Cancel = true;
        schemaCancellation.Cancel();
    };
    Console.CancelKeyPress += cancelHandler;
    try
    {
        using var scope = services.CreateScope();
        var migrator = scope.ServiceProvider.GetRequiredService<RemoteMaintenanceSchemaMigrator>();
        return checkOnly
            ? await migrator.CheckAsync(schemaCancellation.Token)
            : await migrator.MigrateAsync(schemaCancellation.Token);
    }
    catch (OperationCanceledException)
    {
        return SchemaOperationResult.Failure(SchemaExitCodes.Cancelled, SchemaDiagnosticCodes.Cancelled);
    }
    catch (Exception)
    {
        return SchemaOperationResult.Failure(SchemaExitCodes.DatabaseFailure, SchemaDiagnosticCodes.DatabaseFailure);
    }
    finally
    {
        Console.CancelKeyPress -= cancelHandler;
    }
}

static async Task<SchemaOperationResult> ExecuteRustDeskClientSchemaOperationAsync(
    IServiceProvider services,
    bool checkOnly
)
{
    using var schemaCancellation = new CancellationTokenSource();
    ConsoleCancelEventHandler cancelHandler = (_, eventArgs) =>
    {
        eventArgs.Cancel = true;
        schemaCancellation.Cancel();
    };
    Console.CancelKeyPress += cancelHandler;
    try
    {
        using var scope = services.CreateScope();
        var migrator = scope.ServiceProvider.GetRequiredService<RustDeskClientSchemaMigrator>();
        return checkOnly
            ? await migrator.CheckAsync(schemaCancellation.Token)
            : await migrator.MigrateAsync(schemaCancellation.Token);
    }
    catch (OperationCanceledException)
    {
        return SchemaOperationResult.Failure(SchemaExitCodes.Cancelled, SchemaDiagnosticCodes.Cancelled);
    }
    catch (Exception)
    {
        return SchemaOperationResult.Failure(SchemaExitCodes.DatabaseFailure, SchemaDiagnosticCodes.DatabaseFailure);
    }
    finally
    {
        Console.CancelKeyPress -= cancelHandler;
    }
}

static void ConfigureServiceApiTokenAuthentication(AuthenticationSchemeOptions options)
{
    // service token handler 不需要额外 options，保留显式方法避免链式注册里的 lambda 解析歧义。
}

static void MapTencentCloudEnvironmentVariables(ConfigurationManager configuration)
{
    var envMappings = new Dictionary<string, string>
    {
        ["TENCENT_SECRET_ID"] = "TencentCloud:SecretId",
        ["TENCENT_SECRET_KEY"] = "TencentCloud:SecretKey",
        ["TENCENT_BUCKET_NAME"] = "TencentCloud:BucketName",
        ["TENCENT_REGION"] = "TencentCloud:Region",
        ["TENCENT_IMAGE_BUCKET_NAME"] = "TencentCloud:ImageBucketName",
        ["TENCENT_IMAGE_REGION"] = "TencentCloud:ImageRegion",
    };

    foreach (var (envKey, configKey) in envMappings)
    {
        var value = Environment.GetEnvironmentVariable(envKey);
        if (!string.IsNullOrWhiteSpace(value))
        {
            configuration[configKey] = value;
        }
    }
}
