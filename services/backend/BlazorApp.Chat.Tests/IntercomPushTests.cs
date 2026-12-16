using System.Buffers.Text;
using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using BlazorApp.Chat.Intercom;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;

namespace BlazorApp.Chat.Tests;

/// <summary>叫醒锁屏手机的两种推送：发给苹果和谷歌的请求长什么样。不连外网。</summary>
public sealed class IntercomPushTests
{
    private const string DeviceToken = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    private static readonly Dictionary<string, string> Data = new() { ["hbIntercom"] = "talk", ["speakerName"] = "Mia" };

    [Fact]
    public async Task 苹果_对讲推送的地址_类型_主题和签名()
    {
        using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var time = new Infrastructure.ManualTimeProvider(DateTimeOffset.UtcNow);
        var handler = new Recorder(_ => new HttpResponseMessage(HttpStatusCode.OK));
        var client = Apns(handler, time, key);

        Assert.True(await client.SendAsync(DeviceToken, sandbox: false, Data, TimeSpan.FromSeconds(30), CancellationToken.None));
        time.Now += TimeSpan.FromMinutes(30);
        Assert.True(await client.SendAsync(DeviceToken, sandbox: true, Data, TimeSpan.FromHours(1), CancellationToken.None));
        time.Now += TimeSpan.FromMinutes(15);
        await client.SendAsync(DeviceToken, sandbox: false, Data, TimeSpan.FromSeconds(30), CancellationToken.None);

        var (talk, closed, later) = (handler.Requests[0], handler.Requests[1], handler.Requests[2]);
        Assert.Equal($"https://api.push.apple.com/3/device/{DeviceToken}", talk.Url);
        Assert.Equal($"https://api.sandbox.push.apple.com/3/device/{DeviceToken}", closed.Url);
        Assert.Equal(new Version(2, 0), talk.Version);
        Assert.Equal(("com.hbweb.expo.voip-ptt", "pushtotalk", "10"), (talk.Headers["apns-topic"], talk.Headers["apns-push-type"], talk.Headers["apns-priority"]));
        // 「有人在说话」送不到就丢；「对讲已关」留一小时。
        Assert.Equal("0", talk.Headers["apns-expiration"]);
        Assert.Equal(time.Now.AddMinutes(-15).AddHours(1).ToUnixTimeSeconds().ToString(), closed.Headers["apns-expiration"]);
        Assert.Equal(("talk", "Mia", JsonValueKind.Object), (
            talk.Body.GetProperty("hbIntercom").GetString(), talk.Body.GetProperty("speakerName").GetString(),
            talk.Body.GetProperty("aps").ValueKind));

        // 签名令牌：苹果用我们的公钥验得过；40 分钟内复用，之后换新的。
        var jwt = talk.Headers["Authorization"]["bearer ".Length..].Split('.');
        Assert.True(key.VerifyData(
            Encoding.ASCII.GetBytes($"{jwt[0]}.{jwt[1]}"), Base64Url.DecodeFromChars(jwt[2]), HashAlgorithmName.SHA256,
            DSASignatureFormat.IeeeP1363FixedFieldConcatenation));
        Assert.Equal(("ES256", "KEY1234567"), (Part(jwt[0], "alg"), Part(jwt[0], "kid")));
        Assert.Equal("TEAM123456", Part(jwt[1], "iss"));
        Assert.Equal(talk.Headers["Authorization"], closed.Headers["Authorization"]);
        Assert.NotEqual(talk.Headers["Authorization"], later.Headers["Authorization"]);
    }

    [Fact]
    public async Task 苹果_来电推送_类型和主题不同_响到什么时候就留到什么时候()
    {
        using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var time = new Infrastructure.ManualTimeProvider(DateTimeOffset.UtcNow);
        var handler = new Recorder(_ => new HttpResponseMessage(HttpStatusCode.OK));

        Assert.True(await Apns(handler, time, key).SendVoipAsync(
            DeviceToken, sandbox: false, new Dictionary<string, string> { ["hbCall"] = "incoming" }, time.Now.AddSeconds(45),
            CancellationToken.None));

        var sent = Assert.Single(handler.Requests);
        Assert.Equal(("com.hbweb.expo.voip", "voip", "10"), (
            sent.Headers["apns-topic"], sent.Headers["apns-push-type"], sent.Headers["apns-priority"]));
        Assert.Equal(time.Now.AddSeconds(45).ToUnixTimeSeconds().ToString(), sent.Headers["apns-expiration"]);
        Assert.Equal("incoming", sent.Body.GetProperty("hbCall").GetString());
    }

    [Fact]
    public async Task 苹果_被拒或没配置都算没发出去_不抛异常()
    {
        using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var rejected = new Recorder(_ => new HttpResponseMessage(HttpStatusCode.Gone) { Content = JsonContent.Create(new { reason = "Unregistered" }) });
        Assert.False(await Apns(rejected, TimeProvider.System, key)
            .SendAsync(DeviceToken, false, Data, TimeSpan.FromSeconds(30), CancellationToken.None));

        var unused = new Recorder(_ => new HttpResponseMessage(HttpStatusCode.OK));
        var notConfigured = new ApnsPttClient(
            new HttpClient(unused), Options.Create(new ChatOptions()), TimeProvider.System, NullLogger<ApnsPttClient>.Instance);
        Assert.False(await notConfigured.SendAsync(DeviceToken, false, Data, TimeSpan.FromSeconds(30), CancellationToken.None));
        Assert.Empty(unused.Requests);
    }

    [Fact]
    public async Task 谷歌_先换访问令牌再发高优先级数据消息_令牌复用()
    {
        using var key = RSA.Create(2048);
        var handler = new Recorder(request => request.RequestUri!.Host == "oauth2.googleapis.com"
            ? new HttpResponseMessage(HttpStatusCode.OK) { Content = JsonContent.Create(new { access_token = "ya29.test", expires_in = 3600 }) }
            : new HttpResponseMessage(HttpStatusCode.OK));
        var client = Fcm(handler, key);

        Assert.True(await client.SendAsync("fcm-device-token", Data, TimeSpan.FromSeconds(30), CancellationToken.None));
        Assert.True(await client.SendAsync("fcm-device-token", Data, TimeSpan.FromHours(1), CancellationToken.None));

        Assert.Equal(
            ["https://oauth2.googleapis.com/token", "https://fcm.googleapis.com/v1/projects/hb-test/messages:send",
             "https://fcm.googleapis.com/v1/projects/hb-test/messages:send"],
            handler.Requests.Select(request => request.Url));
        var assertion = System.Web.HttpUtility.ParseQueryString(handler.Requests[0].Text)["assertion"]!.Split('.');
        Assert.True(key.VerifyData(
            Encoding.ASCII.GetBytes($"{assertion[0]}.{assertion[1]}"), Base64Url.DecodeFromChars(assertion[2]),
            HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1));
        Assert.Equal(("push@hb-test.iam.gserviceaccount.com", "https://www.googleapis.com/auth/firebase.messaging"), (Part(assertion[1], "iss"), Part(assertion[1], "scope")));

        var message = handler.Requests[1].Body.GetProperty("message");
        Assert.Equal("Bearer ya29.test", handler.Requests[1].Headers["Authorization"]);
        Assert.Equal(("fcm-device-token", "HIGH", "30s"), (
            message.GetProperty("token").GetString(), message.GetProperty("android").GetProperty("priority").GetString(),
            message.GetProperty("android").GetProperty("ttl").GetString()));
        Assert.Equal("Mia", message.GetProperty("data").GetProperty("speakerName").GetString());
        // 不带通知栏内容：要由 App 的原生层自己处理，不能让系统直接弹通知。
        Assert.False(message.TryGetProperty("notification", out _));
        Assert.Equal("3600s", handler.Requests[2].Body.GetProperty("message").GetProperty("android").GetProperty("ttl").GetString());
    }

    [Fact]
    public async Task 谷歌_拿不到访问令牌或没配置都算没发出去()
    {
        using var key = RSA.Create(2048);
        var denied = new Recorder(_ => new HttpResponseMessage(HttpStatusCode.Unauthorized));
        Assert.False(await Fcm(denied, key).SendAsync("fcm-device-token", Data, TimeSpan.FromSeconds(30), CancellationToken.None));
        Assert.Single(denied.Requests);

        var unused = new Recorder(_ => new HttpResponseMessage(HttpStatusCode.OK));
        var notConfigured = new FcmClient(
            new HttpClient(unused), Options.Create(new ChatOptions()), TimeProvider.System, NullLogger<FcmClient>.Instance);
        Assert.False(await notConfigured.SendAsync("fcm-device-token", Data, TimeSpan.FromSeconds(30), CancellationToken.None));
        Assert.Empty(unused.Requests);
    }

    [Fact]
    public void 启动检查_对讲的配置要么填对要么不填_错误信息不带密钥()
    {
        using var ec = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        using var rsa = RSA.Create(2048);
        var valid = Valid();
        valid.Intercom = new ChatOptions.IntercomOptions
        {
            InternalKey = new string('k', 32),
            Apns = ApnsOptions(ec),
            Fcm = new ChatOptions.FcmOptions { ServiceAccount = ServiceAccount(rsa) },
        };
        Assert.True(new ChatOptionsValidator().Validate(null, valid).Succeeded);
        Assert.True(new ChatOptionsValidator().Validate(null, Valid()).Succeeded);

        var shortKey = Valid();
        shortKey.Intercom.InternalKey = "too-short";
        var partialApns = Valid();
        partialApns.Intercom.Apns = ApnsOptions(ec);
        partialApns.Intercom.Apns.TeamId = null;
        var wrongKey = Valid();
        wrongKey.Intercom.Apns = ApnsOptions(ec);
        wrongKey.Intercom.Apns.PrivateKey = "c2VjcmV0LW5vdC1hLWtleQ==";
        var badAccount = Valid();
        badAccount.Intercom.Fcm.ServiceAccount = "c2VjcmV0LW5vdC1qc29u";
        foreach (var options in new[] { shortKey, partialApns, wrongKey, badAccount })
        {
            var result = new ChatOptionsValidator().Validate(null, options);
            Assert.True(result.Failed);
            Assert.DoesNotContain("secret", result.FailureMessage);
            Assert.DoesNotContain("too-short", result.FailureMessage);
        }

        static ChatOptions Valid() => new()
        {
            Database = { ConnectionString = "Host=db" },
            MainApi = { BaseUrl = "http://10.0.0.2:5002", Token = "hbsvc_x" },
        };
    }

    private static ChatOptions.ApnsOptions ApnsOptions(ECDsa key) => new()
    {
        KeyId = "KEY1234567",
        TeamId = "TEAM123456",
        BundleId = "com.hbweb.expo",
        // 和部署时一样：.p8 文件整份做 base64。
        PrivateKey = Convert.ToBase64String(Encoding.UTF8.GetBytes(key.ExportPkcs8PrivateKeyPem())),
    };

    private static string ServiceAccount(RSA key) => Convert.ToBase64String(JsonSerializer.SerializeToUtf8Bytes(new
    {
        type = "service_account",
        project_id = "hb-test",
        client_email = "push@hb-test.iam.gserviceaccount.com",
        private_key = key.ExportPkcs8PrivateKeyPem(),
    }));

    private static ApnsPttClient Apns(Recorder handler, TimeProvider time, ECDsa key) => new(
        new HttpClient(handler),
        Options.Create(new ChatOptions { Intercom = { Apns = ApnsOptions(key) } }),
        time,
        NullLogger<ApnsPttClient>.Instance);

    private static FcmClient Fcm(Recorder handler, RSA key) => new(
        new HttpClient(handler),
        Options.Create(new ChatOptions { Intercom = { Fcm = { ServiceAccount = ServiceAccount(key) } } }),
        TimeProvider.System,
        NullLogger<FcmClient>.Instance);

    private static string? Part(string segment, string name) =>
        JsonSerializer.Deserialize<JsonElement>(Base64Url.DecodeFromChars(segment)).GetProperty(name).GetString();

    private sealed record Sent(string Url, Version Version, Dictionary<string, string> Headers, string Text)
    {
        public JsonElement Body => JsonSerializer.Deserialize<JsonElement>(Text);
    }

    /// <summary>不发出去，只记下请求。</summary>
    private sealed class Recorder(Func<HttpRequestMessage, HttpResponseMessage> respond) : HttpMessageHandler
    {
        public List<Sent> Requests { get; } = [];

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Requests.Add(new Sent(
                request.RequestUri!.ToString(),
                request.Version,
                request.Headers.ToDictionary(header => header.Key, header => string.Join(",", header.Value)),
                request.Content == null ? "" : await request.Content.ReadAsStringAsync(cancellationToken)));
            return respond(request);
        }
    }
}
