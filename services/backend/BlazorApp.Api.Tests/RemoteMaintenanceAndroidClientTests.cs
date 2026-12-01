using System.Linq.Expressions;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;
using BlazorApp.Api.Controllers;
using BlazorApp.Api.Data;
using BlazorApp.Api.Services;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models.POSM;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Moq;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 安卓平板 POS 的 RustDesk APK 下发：安卓包单独校验，不影响 Windows 清单；
/// android-client 与 artifacts/rustdesk-android 只认 启用 + POS + AndroidTablet 的设备。
/// 只替换 POSM 设备注册查询边界，就绪校验读真实临时文件。
/// </summary>
public sealed class RemoteMaintenanceAndroidClientTests : IDisposable
{
    private const string Certificate = "ab:cd:ef:01:23:45:67:89:ab:cd:ef:01:23:45:67:89:ab:cd:ef:01:23:45:67:89:ab:cd:ef:01:23:45:67:89";
    private readonly string _root = Path.Combine(Path.GetTempPath(), "rm-android-" + Guid.NewGuid().ToString("N"));
    private readonly byte[] _windowsBytes = [1, 2, 3];
    private readonly byte[] _apkBytes = [0x50, 0x4B, 0x03, 0x04, 9, 8, 7];

    public RemoteMaintenanceAndroidClientTests()
    {
        Directory.CreateDirectory(_root);
        File.WriteAllBytes(Path.Combine(_root, "rustdesk.exe"), _windowsBytes);
        File.WriteAllBytes(Path.Combine(_root, "agent.exe"), _windowsBytes);
        File.WriteAllBytes(Path.Combine(_root, "rustdesk-android.apk"), _apkBytes);
    }

    [Fact]
    public void Manifest_安卓包未配置时Windows清单照常成功且不带安卓项()
    {
        var service = CreateService(android: null);

        var manifest = service.GetManifest();
        var windowsFile = service.GetArtifactFile("rustdesk");

        Assert.True(manifest.Success, manifest.Code);
        Assert.Null(manifest.Data!.RustdeskAndroid);
        Assert.Equal("/api/remote-maintenance/admin/artifacts/rustdesk", manifest.Data.Rustdesk.DownloadUrl);
        Assert.True(windowsFile.Success, windowsFile.Code);
        // 中心全局 JSON 选项与此一致：空的安卓项不出现在输出里，Windows 客户端看到的结构不变。
        var json = JsonSerializer.Serialize(manifest.Data, new JsonSerializerOptions(JsonSerializerDefaults.Web));
        Assert.DoesNotContain("rustdeskAndroid", json, StringComparison.Ordinal);
        // 安卓包没配，安卓下载单独报未就绪。
        Assert.Equal("REMOTE_MAINTENANCE_ANDROID_NOT_READY", service.GetArtifactFile("rustdesk-android").Code);
    }

    [Fact]
    public void Manifest_安卓包配置有误时Windows清单仍成功()
    {
        var android = ReadyAndroid();
        android.PackageName = "com.carriez.flutter_hbb";
        var service = CreateService(android);

        var manifest = service.GetManifest();

        Assert.True(manifest.Success, manifest.Code);
        Assert.Null(manifest.Data!.RustdeskAndroid);
    }

    [Fact]
    public void Manifest_安卓包就绪时带出管理端下载地址()
    {
        var service = CreateService(ReadyAndroid());

        var manifest = service.GetManifest();
        var file = service.GetArtifactFile("rustdesk-android");

        Assert.True(manifest.Success, manifest.Code);
        var android = Assert.IsType<RemoteMaintenanceAndroidArtifactDto>(manifest.Data!.RustdeskAndroid);
        Assert.Equal("/api/remote-maintenance/admin/artifacts/rustdesk-android", android.DownloadUrl);
        Assert.Equal(_apkBytes.Length, android.SizeBytes);
        Assert.True(file.Success, file.Code);
        Assert.Equal("rustdesk-android", file.Data!.Kind);
        Assert.Equal(Path.Combine(_root, "rustdesk-android.apk"), file.Data.Path);
    }

    [Fact]
    public async Task AndroidClient_安卓平板设备成功返回配置与安装包信息()
    {
        var service = CreateService(ReadyAndroid(), deviceSystem: "AndroidTablet");

        var result = await service.GetAndroidClientAsync("HW-TAB-1");

        Assert.True(result.Success, result.Code);
        var data = result.Data!;
        Assert.Equal("hotbargain.vip:21116", data.IdServer);
        Assert.Equal("hotbargain.vip:21117", data.RelayServer);
        Assert.Equal("public-key", data.PublicKey);
        Assert.Equal("1.4.9-hb1", data.Artifact.Version);
        Assert.Equal(1004009L, data.Artifact.VersionCode);
        Assert.Equal("1.4.9", data.Artifact.VersionName);
        Assert.Equal("rustdesk-android.apk", data.Artifact.FileName);
        Assert.Equal(Convert.ToHexString(SHA256.HashData(_apkBytes)).ToLowerInvariant(), data.Artifact.Sha256);
        Assert.Equal(_apkBytes.Length, data.Artifact.SizeBytes);
        Assert.Equal("com.hbweb.rustdesk", data.Artifact.PackageName);
        // 签名证书指纹统一大写、去冒号。
        Assert.Equal(Certificate.Replace(":", string.Empty).ToUpperInvariant(), data.Artifact.SigningCertificateSha256);
        Assert.Equal("/api/remote-maintenance/artifacts/rustdesk-android", data.Artifact.DownloadUrl);

        // 实际输出字段名（camelCase）固定，平板端按它解析。
        using var json = JsonDocument.Parse(JsonSerializer.Serialize(data, new JsonSerializerOptions(JsonSerializerDefaults.Web)));
        Assert.Equal(["idServer", "relayServer", "publicKey", "artifact"], json.RootElement.EnumerateObject().Select(x => x.Name).ToArray());
        Assert.Equal(
            ["version", "versionCode", "versionName", "fileName", "sha256", "sizeBytes", "packageName", "signingCertificateSha256", "downloadUrl"],
            json.RootElement.GetProperty("artifact").EnumerateObject().Select(x => x.Name).ToArray());
    }

    [Theory]
    [InlineData(1, "POS", "Windows")]
    [InlineData(0, "POS", "AndroidTablet")]
    [InlineData(1, "PDA", "AndroidTablet")]
    [InlineData(1, "POS", "Android")]
    public async Task AndroidClient_非启用安卓平板POS设备一律拒绝(int status, string deviceType, string deviceSystem)
    {
        var service = CreateService(ReadyAndroid(), deviceSystem, deviceType, status);

        var result = await service.GetAndroidClientAsync("HW-1");

        Assert.False(result.Success);
        Assert.Equal("REMOTE_MAINTENANCE_DEVICE_DISABLED", result.Code);
    }

    [Fact]
    public async Task AndroidClient_没有设备注册时拒绝()
    {
        var service = CreateService(ReadyAndroid(), registration: null, noRegistration: true);

        var result = await service.GetAndroidClientAsync("HW-UNKNOWN");

        Assert.Equal("REMOTE_MAINTENANCE_DEVICE_DISABLED", result.Code);
    }

    [Theory]
    [InlineData("com.carriez.flutter_hbb")]
    [InlineData("com.hbweb.rustdesk.debug")]
    [InlineData("COM.HBWEB.RUSTDESK")]
    [InlineData("")]
    public async Task AndroidClient_包名不是定制包时视为未就绪(string packageName)
    {
        var android = ReadyAndroid();
        android.PackageName = packageName;
        var service = CreateService(android, deviceSystem: "AndroidTablet");

        var result = await service.GetAndroidClientAsync("HW-TAB-1");

        Assert.Equal("REMOTE_MAINTENANCE_ANDROID_NOT_READY", result.Code);
    }

    [Fact]
    public async Task AndroidClient_哈希不符视为未就绪()
    {
        var android = ReadyAndroid();
        android.Sha256 = Convert.ToHexString(SHA256.HashData(new byte[] { 0xFF }));
        var service = CreateService(android, deviceSystem: "AndroidTablet");

        var result = await service.GetAndroidClientAsync("HW-TAB-1");

        Assert.Equal("REMOTE_MAINTENANCE_ANDROID_NOT_READY", result.Code);
    }

    [Theory]
    [InlineData("size")]
    [InlineData("missing-file")]
    [InlineData("version-code")]
    [InlineData("certificate")]
    [InlineData("not-configured")]
    public async Task AndroidClient_清单不完整或文件不符视为未就绪(string defect)
    {
        var android = ReadyAndroid();
        switch (defect)
        {
            case "size": android.SizeBytes += 1; break;
            case "missing-file": android.Path = "absent.apk"; break;
            case "version-code": android.VersionCode = 0; break;
            case "certificate": android.SigningCertificateSha256 = "AB:CD"; break;
        }
        var service = CreateService(defect == "not-configured" ? null : android, deviceSystem: "AndroidTablet");

        var result = await service.GetAndroidClientAsync("HW-TAB-1");

        Assert.Equal("REMOTE_MAINTENANCE_ANDROID_NOT_READY", result.Code);
    }

    [Fact]
    public async Task AndroidClient_功能关闭时返回未启用()
    {
        var service = CreateService(ReadyAndroid(), deviceSystem: "AndroidTablet", enabled: false);

        var result = await service.GetAndroidClientAsync("HW-TAB-1");

        Assert.Equal("REMOTE_MAINTENANCE_DISABLED", result.Code);
    }

    [Theory]
    [InlineData("Windows", "rustdesk-android", false)]
    [InlineData("AndroidTablet", "rustdesk", false)]
    [InlineData("AndroidTablet", "status-agent", false)]
    [InlineData("AndroidTablet", "rustdesk-android", true)]
    [InlineData("Windows", "rustdesk", true)]
    public async Task 设备下载_安卓包只给安卓平板_Windows包只给Windows(string deviceSystem, string kind, bool allowed)
    {
        var service = CreateService(ReadyAndroid(), deviceSystem);

        var result = await service.GetArtifactFileForHardwareAsync(kind, "HW-1");

        Assert.Equal(allowed, result.Success);
        if (!allowed) Assert.Equal("REMOTE_MAINTENANCE_DEVICE_DISABLED", result.Code);
        else Assert.Equal(kind, result.Data!.Kind);
    }

    [Fact]
    public async Task 控制器_安卓包未就绪返回503且带错误码()
    {
        var service = CreateService(android: null, deviceSystem: "AndroidTablet");
        var controller = CreateController(service);

        var response = await controller.AndroidClient(CancellationToken.None);

        var result = Assert.IsType<ObjectResult>(response);
        Assert.Equal(StatusCodes.Status503ServiceUnavailable, result.StatusCode);
        Assert.Contains("REMOTE_MAINTENANCE_ANDROID_NOT_READY", JsonSerializer.Serialize(result.Value), StringComparison.Ordinal);
    }

    [Fact]
    public async Task 控制器_缺内部密钥返回401()
    {
        var controller = CreateController(CreateService(ReadyAndroid(), "AndroidTablet"), internalKey: null);

        var response = await controller.AndroidClient(CancellationToken.None);

        Assert.IsType<UnauthorizedObjectResult>(response);
    }

    [Fact]
    public async Task 控制器_设备下载安卓包使用APK类型并支持Range()
    {
        var controller = CreateController(CreateService(ReadyAndroid(), "AndroidTablet"));

        var response = await controller.DeviceArtifact("rustdesk-android");

        var file = Assert.IsType<PhysicalFileResult>(response);
        Assert.Equal("application/vnd.android.package-archive", file.ContentType);
        Assert.True(file.EnableRangeProcessing);
        Assert.Equal("rustdesk-android.apk", file.FileDownloadName);
        Assert.Equal("no-store", controller.Response.Headers.CacheControl.ToString());
    }

    [Fact]
    public void Compose_安卓安装包变量全部不填时配置照常可读_只有安卓未就绪()
    {
        // 服务器 .env 里一项都没写：绑定不能抛异常（否则整个远程维护配置读不出来），Windows 清单照常。
        var options = BindComposeRemoteMaintenance(new Dictionary<string, string>());

        var service = CreateService(options.AndroidRustdeskArtifact);
        var manifest = service.GetManifest();

        Assert.True(manifest.Success, manifest.Code);
        Assert.Null(manifest.Data!.RustdeskAndroid);
        Assert.Equal("REMOTE_MAINTENANCE_ANDROID_NOT_READY", service.GetArtifactFile("rustdesk-android").Code);
    }

    [Fact]
    public void Compose_按构建产物填写env后安卓包逐项进容器并就绪()
    {
        var sha = Convert.ToHexString(SHA256.HashData(_apkBytes)).ToLowerInvariant();
        var options = BindComposeRemoteMaintenance(new Dictionary<string, string>
        {
            ["REMOTE_MAINTENANCE_ANDROID_VERSION"] = "1.4.9-hb3",
            ["REMOTE_MAINTENANCE_ANDROID_VERSION_CODE"] = "6703",
            ["REMOTE_MAINTENANCE_ANDROID_VERSION_NAME"] = "1.4.9",
            ["REMOTE_MAINTENANCE_ANDROID_FILE"] = "rustdesk-android.apk",
            ["REMOTE_MAINTENANCE_ANDROID_SHA256"] = sha,
            ["REMOTE_MAINTENANCE_ANDROID_SIZE"] = _apkBytes.Length.ToString(),
            ["REMOTE_MAINTENANCE_ANDROID_PACKAGE_NAME"] = "com.hbweb.rustdesk",
            ["REMOTE_MAINTENANCE_ANDROID_CERT_SHA256"] = Certificate,
        });

        var android = options.AndroidRustdeskArtifact!;
        // 以后给选项类加字段却忘了在 compose 映射，这里会因为仍是默认值而失败。
        var blank = new RemoteMaintenanceAndroidArtifactOptions();
        foreach (var property in typeof(RemoteMaintenanceAndroidArtifactOptions).GetProperties())
            Assert.NotEqual(property.GetValue(blank), property.GetValue(android));
        Assert.Equal("1.4.9-hb3", android.Version);
        Assert.Equal(6703L, android.VersionCode);
        Assert.Equal("1.4.9", android.VersionName);
        Assert.Equal("rustdesk-android.apk", android.FileName);
        Assert.Equal("rustdesk-android.apk", android.Path);
        Assert.Equal(sha, android.Sha256);
        Assert.Equal(_apkBytes.Length, android.SizeBytes);
        Assert.Equal("com.hbweb.rustdesk", android.PackageName);
        Assert.Equal(Certificate, android.SigningCertificateSha256);

        var manifest = CreateService(android).GetManifest();

        Assert.True(manifest.Success, manifest.Code);
        Assert.NotNull(manifest.Data!.RustdeskAndroid);
    }

    /// <summary>
    /// 按 docker compose 的 ${变量:-默认值} 规则（未设置或为空都取默认值）展开主 API compose 里的远程维护环境变量，
    /// 再按 Program.cs 的节名做配置绑定。compose 没有 env_file，只有显式映射的变量才会进容器。
    /// </summary>
    private static RemoteMaintenanceOptions BindComposeRemoteMaintenance(IReadOnlyDictionary<string, string> serverEnv)
    {
        var compose = File.ReadAllText(Path.Combine(FindRepoRoot(), "services/backend/docker-compose.yml"));
        var values = Regex.Matches(compose, @"^\s*- (RemoteMaintenance__\w+)=(.*?)\s*$", RegexOptions.Multiline)
            .ToDictionary(
                line => line.Groups[1].Value.Replace("__", ":"),
                line => (string?)Regex.Replace(line.Groups[2].Value, @"\$\{(\w+):-([^}]*)\}",
                    variable => serverEnv.TryGetValue(variable.Groups[1].Value, out var set) && set.Length > 0
                        ? set
                        : variable.Groups[2].Value));
        return new ConfigurationBuilder().AddInMemoryCollection(values).Build()
            .GetSection(RemoteMaintenanceOptions.SectionName).Get<RemoteMaintenanceOptions>()!;
    }

    private static string FindRepoRoot()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null)
        {
            if (File.Exists(Path.Combine(directory.FullName, "services/backend/BlazorApp.Api/Program.cs")))
                return directory.FullName;
            directory = directory.Parent;
        }

        throw new DirectoryNotFoundException("找不到仓库根目录");
    }

    private RemoteMaintenanceAndroidArtifactOptions ReadyAndroid() => new()
    {
        Version = "1.4.9-hb1", VersionCode = 1004009, VersionName = "1.4.9",
        FileName = "rustdesk-android.apk", Path = "rustdesk-android.apk",
        Sha256 = Convert.ToHexString(SHA256.HashData(_apkBytes)), SizeBytes = _apkBytes.Length,
        PackageName = "com.hbweb.rustdesk", SigningCertificateSha256 = Certificate
    };

    private RemoteMaintenanceService CreateService(
        RemoteMaintenanceAndroidArtifactOptions? android,
        string deviceSystem = "Windows",
        string deviceType = "POS",
        int status = 1,
        bool enabled = true,
        POSM_设备注册信息表? registration = null,
        bool noRegistration = false)
    {
        var windowsArtifact = new RemoteMaintenanceArtifactOptions
        {
            Version = "1.4.9-hb1", FileName = "rustdesk.exe", Path = "rustdesk.exe",
            SizeBytes = _windowsBytes.Length, Sha256 = Convert.ToHexString(SHA256.HashData(_windowsBytes))
        };
        var agentArtifact = new RemoteMaintenanceArtifactOptions
        {
            Version = "2.0.0", FileName = "agent.exe", Path = "agent.exe",
            SizeBytes = _windowsBytes.Length, Sha256 = windowsArtifact.Sha256
        };
        var registrations = new Mock<ISugarQueryable<POSM_设备注册信息表>>(MockBehavior.Strict);
        registrations.Setup(x => x.Where(It.IsAny<Expression<Func<POSM_设备注册信息表, bool>>>())).Returns(registrations.Object);
        registrations.Setup(x => x.OrderByDescending(It.IsAny<Expression<Func<POSM_设备注册信息表, object>>>())).Returns(registrations.Object);
        registrations.Setup(x => x.FirstAsync()).ReturnsAsync(noRegistration ? registration! : new POSM_设备注册信息表
        {
            ID = 3001, 分店代码 = "1042", 系统设备编号 = "POS_1042_3001",
            设备状态 = status, 设备类型 = deviceType, 设备系统 = deviceSystem
        });
        var posm = new Mock<ISqlSugarClient>(MockBehavior.Strict);
        posm.Setup(x => x.Queryable<POSM_设备注册信息表>()).Returns(registrations.Object);
        // 安卓接口与清单不碰主库，主库替身用 Strict 保证没有意外读写。
        var main = new Mock<ISqlSugarClient>(MockBehavior.Strict);
        var context = CreateContext<SqlSugarContext>(main.Object);
        return new RemoteMaintenanceService(context, CreateContext<POSMSqlSugarContext>(posm.Object), null!,
            Options.Create(new RemoteMaintenanceOptions
            {
                Enabled = enabled, PublicKey = "public-key", ArtifactRootPath = _root,
                RustdeskArtifact = windowsArtifact, StatusAgentArtifact = agentArtifact,
                AndroidRustdeskArtifact = android
            }), NullLogger<RemoteMaintenanceService>.Instance,
            new RemoteMaintenanceSchemaReadiness(context, NullLogger<RemoteMaintenanceSchemaReadiness>.Instance));
    }

    private static RemoteMaintenanceController CreateController(RemoteMaintenanceService service, string? internalKey = "inter-key")
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["RemoteMaintenance:InterApiKey"] = "inter-key" })
            .Build();
        var httpContext = new DefaultHttpContext();
        if (internalKey is not null) httpContext.Request.Headers["X-HBPOS-Remote-Maintenance-Key"] = internalKey;
        httpContext.Request.Headers["X-HBPOS-Hardware-Id"] = "HW-TAB-1";
        return new RemoteMaintenanceController(service, configuration)
        {
            ControllerContext = new ControllerContext { HttpContext = httpContext }
        };
    }

    private static T CreateContext<T>(ISqlSugarClient db)
    {
        // 仅替换数据库边界，真实业务方法照常运行。
        var context = (T)RuntimeHelpers.GetUninitializedObject(typeof(T));
        typeof(T).GetField("_db", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(context, db);
        return context;
    }

    public void Dispose()
    {
        try { Directory.Delete(_root, recursive: true); } catch (IOException) { }
    }
}
